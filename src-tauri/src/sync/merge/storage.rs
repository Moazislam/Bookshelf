use super::*;
use crate::error::new_id;
use rusqlite::params_from_iter;
use rusqlite::types::{Value as Sql, ValueRef};
use std::path::PathBuf;

pub(super) struct File {
    key: String,
    pub id: String,
    pub path: String,
    pub hash: String,
    pub remote: bool,
}

pub(super) type Files = BTreeMap<String, File>;

pub(super) fn files(conn: &Connection) -> AppResult<Files> {
    Ok(conn
        .prepare_cached("SELECT sync_key,id,path,hash,remote_only FROM documents")?
        .query_map([], |r| Ok((r.get(0)?, File { key: r.get(0)?, id: r.get(1)?, path: r.get(2)?, hash: r.get(3)?, remote: r.get(4)? })))?
        .collect::<Result<_, _>>()?)
}

fn value(row: &rusqlite::Row<'_>, i: usize) -> rusqlite::Result<Value> {
    Ok(match row.get_ref(i)? {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(n) => n.into(),
        ValueRef::Real(n) => n.into(),
        _ => Value::String(row.get(i)?),
    })
}

fn predicate(spec: &Table) -> String {
    match spec.key {
        Key::Document => "sync_key = ?1".into(),
        Key::Event => "sync_id = ?1".into(),
        Key::Queue => "key = ?1".into(),
        Key::Link { left, right, .. } => {
            let first = if left == "document_id" { "(SELECT id FROM documents WHERE sync_key = ?1)" } else { "?1" };
            format!("{left} = {first} AND {right} = ?2")
        }
        _ => "id = ?1".into(),
    }
}

// Only the compiled table specification supplies SQL identifiers.
fn select(spec: &Table) -> String {
    let columns: Vec<_> = spec
        .fields
        .iter()
        .map(|f| f.name())
        .chain(spec.immutable().iter().copied())
        .map(|col| match col {
            "document_id" => "(SELECT sync_key FROM documents WHERE id = t.document_id)",
            "content" => "coalesce(sync_hash,hash),file_size,format,file_name,page_count",
            "position" => "t.progress,p.locator,p.progress,p.updated_at",
            "value" => "(SELECT json_group_array(d.sync_key ORDER BY q.key) FROM json_each(t.value) q JOIN documents d ON d.id = q.value)",
            _ => col,
        })
        .collect();
    let join = if spec.name == "documents" { "LEFT JOIN reading_positions p ON p.document_id = t.id" } else { "" };
    format!("SELECT {} FROM {} t {join} WHERE {}", columns.join(","), spec.name, predicate(spec))
}

fn load_values(conn: &Connection, row: &mut Row, spec: &Table) -> AppResult<()> {
    if spec.fields.is_empty() && spec.immutable().is_empty() {
        return Ok(());
    }
    let mut stmt = conn.prepare_cached(&select(spec))?;
    let mut result = if let Key::Link { .. } = spec.key {
        let (a, b) = split(&row.key)?;
        stmt.query([a, b])?
    } else {
        stmt.query([&row.key])?
    };
    let r = result.next()?.ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    let mut i = 0;
    for f in spec.fields {
        let width = match f.name() {
            "content" => 5,
            "position" => 4,
            _ => 1,
        };
        let v = if width > 1 {
            Value::Array((i..i + width).map(|j| value(r, j)).collect::<Result<_, _>>()?)
        } else if f.name() == "value" {
            serde_json::from_str(&r.get::<_, String>(i)?)?
        } else {
            value(r, i)?
        };
        row.fields.entry(f.name().into()).or_default().value = v;
        i += width;
    }
    for &name in spec.immutable() {
        row.immutable.insert(name.into(), value(r, i)?);
        i += 1;
    }
    Ok(())
}

pub(super) fn read(conn: &Connection, since: i64) -> AppResult<State> {
    let mut state = State::default();
    let mut clocks = conn.prepare_cached(
        "WITH changed AS (SELECT DISTINCT tbl,key FROM sync_clock WHERE seq > ?1)
         SELECT tbl,key,field,clock,origin FROM changed JOIN sync_clock USING(tbl,key)",
    )?;
    let mut result = clocks.query([since])?;
    while let Some(r) = result.next()? {
        let tbl: String = r.get(0)?;
        let key: String = r.get(1)?;
        let field: String = r.get(2)?;
        let stamp = Stamp { clock: r.get(3)?, origin: r.get(4)? };
        let row = state.rows.entry((tbl.clone(), key.clone())).or_insert_with(|| Row { tbl, key, ..Row::default() });
        if field.is_empty() {
            row.presence = stamp;
        } else {
            row.fields.entry(field).or_default().stamp = stamp;
        }
    }
    for row in state.rows.values_mut() {
        if let Some(spec) = table(&row.tbl) {
            load_values(conn, row, spec)?;
        }
    }
    state.deleted = conn
        .prepare_cached("SELECT tbl,key,clock,origin FROM sync_tombstones WHERE seq > ?1")?
        .query_map([since], |r| Ok(((r.get(0)?, r.get(1)?), Stamp { clock: r.get(2)?, origin: r.get(3)? })))?
        .collect::<Result<_, _>>()?;
    state.aliases = conn
        .prepare_cached("SELECT tbl,alias_key,key FROM sync_aliases WHERE seq > ?1")?
        .query_map([since], |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    Ok(state)
}

fn split(key: &str) -> AppResult<(&str, &str)> {
    key.split_once('|').ok_or_else(|| AppError::Invalid("A library link is invalid.".into()))
}

fn sql(v: &Value) -> Sql {
    match v {
        Value::String(s) => Sql::Text(s.clone()),
        Value::Number(n) => n.as_i64().map_or_else(|| Sql::Real(n.as_f64().unwrap_or_default()), Sql::Integer),
        _ => Sql::Null,
    }
}

fn put_document(conn: &Connection, row: &Row, file: &File, new: bool) -> AppResult<()> {
    let Some([digest, size, format, name, pages]) = row.value("content").as_array().map(Vec::as_slice) else {
        return Err(AppError::Invalid("Invalid book details.".into()));
    };
    let Some([progress, locator, position, updated]) = row.value("position").as_array().map(Vec::as_slice) else {
        return Err(AppError::Invalid("Invalid reading position.".into()));
    };
    let hash = if file.remote { sql(digest) } else { Sql::Text(file.hash.clone()) };
    let values = params![
        file.id,
        row.key,
        hash,
        sql(digest),
        sql(size),
        sql(format),
        sql(name),
        sql(pages),
        sql(progress),
        sql(row.value("title")),
        sql(row.value("author")),
        sql(row.value("description")),
        sql(row.value("publisher")),
        sql(row.value("published")),
        sql(row.value("language")),
        sql(row.value("status")),
        sql(row.value("favorite")),
        sql(row.value("added_at")),
        sql(row.value("opened_at")),
        file.path,
    ];
    let statement = if new {
        "INSERT INTO documents (id,sync_key,hash,sync_hash,file_size,format,file_name,page_count,progress,title,author,
            description,publisher,published,language,status,favorite,added_at,opened_at,path,updated_at,remote_only,missing,metadata_ready,text_indexed)
         VALUES (?1,?2,?3,nullif(?4,?3),?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?18,1,1,0,0)"
    } else {
        "UPDATE documents SET sync_key=?2,hash=?3,sync_hash=nullif(?4,?3),file_size=?5,format=?6,file_name=?7,page_count=?8,
            progress=?9,title=?10,author=?11,description=?12,publisher=?13,published=?14,language=?15,status=?16,favorite=?17,
            added_at=?18,opened_at=?19,path=?20 WHERE id=?1"
    };
    conn.prepare_cached(statement)?.execute(values)?;
    if !locator.is_null() {
        conn.prepare_cached(
            "INSERT INTO reading_positions VALUES (?1,?2,?3,?4)
             ON CONFLICT(document_id) DO UPDATE SET locator=?2, progress=?3, updated_at=?4",
        )?
        .execute(params![file.id, sql(locator), sql(position), sql(updated)])?;
    } else if !new {
        conn.prepare_cached("DELETE FROM reading_positions WHERE document_id=?1")?.execute([&file.id])?;
    }
    Ok(())
}

fn put(conn: &Connection, spec: &Table, row: &Row, files: &Files) -> AppResult<()> {
    let document = |key: &str| files.get(key).map(|f| f.id.clone()).ok_or_else(|| AppError::Invalid("A linked book is missing.".into()));
    let mut cols = vec![];
    let mut args = vec![];
    match spec.key {
        Key::Link { left, right, .. } => {
            let (a, b) = split(&row.key)?;
            cols.extend([left, right]);
            args.push(Sql::Text(if left == "document_id" { document(a)? } else { a.to_owned() }));
            args.push(Sql::Text(b.into()));
        }
        Key::Queue => {
            let ids: Vec<_> =
                row.value("value").as_array().into_iter().flatten().filter_map(|v| files.get(v.as_str()?).map(|f| &f.id)).collect();
            conn.execute(
                "INSERT INTO settings VALUES ('library.queue',?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [serde_json::to_string(&ids)?],
            )?;
            return Ok(());
        }
        _ => {
            cols.push(if matches!(spec.key, Key::Event) { "sync_id" } else { "id" });
            args.push(Sql::Text(row.key.clone()));
        }
    }
    let conflict = cols.join(",");
    let mut updates = Vec::new();
    for col in spec.fields.iter().map(|f| f.name()).chain(spec.immutable().iter().copied()) {
        let v = row
            .fields
            .get(col)
            .map(|f| &f.value)
            .or_else(|| row.immutable.get(col))
            .ok_or_else(|| AppError::Invalid("A synced field is missing.".into()))?;
        args.push(
            if col == "document_id"
                && let Some(k) = v.as_str()
            {
                Sql::Text(document(k)?)
            } else {
                sql(v)
            },
        );
        cols.push(col);
        updates.push(format!("{col}=excluded.{col}"));
    }
    let action = if updates.is_empty() { "NOTHING".into() } else { format!("UPDATE SET {}", updates.join(",")) };
    let placeholders = vec!["?"; cols.len()].join(",");
    conn.prepare_cached(&format!(
        "INSERT INTO {} ({}) VALUES ({placeholders}) ON CONFLICT({conflict}) DO {action}",
        spec.name,
        cols.join(",")
    ))?
    .execute(params_from_iter(args))?;
    Ok(())
}

pub(super) fn stamp(conn: &Connection, tbl: &str, key: &str, name: &str, s: &Stamp, seq: &mut i64) -> AppResult<()> {
    advance(seq)?;
    conn.prepare_cached("INSERT OR REPLACE INTO sync_clock VALUES (?1,?2,?3,?4,?5,?6)")?
        .execute(params![tbl, key, name, s.clock, s.origin, *seq])?;
    Ok(())
}

fn track(conn: &Connection, row: &Row, old: Option<&Row>, resend: bool, seq: &mut i64) -> AppResult<()> {
    let mut bump = resend || old.is_none_or(|o| o.presence != row.presence || o.immutable != row.immutable);
    for (name, field) in &row.fields {
        if old.and_then(|o| o.fields.get(name)) == Some(field) && !(resend && row.tbl == "settings") {
            continue;
        }
        if field.stamp == Stamp::default() {
            if old.and_then(|o| o.fields.get(name)).is_some_and(|f| f.stamp != Stamp::default()) {
                conn.prepare_cached("DELETE FROM sync_clock WHERE tbl=?1 AND key=?2 AND field=?3")?
                    .execute(params![row.tbl, row.key, name])?;
            }
            bump = true;
        } else {
            stamp(conn, &row.tbl, &row.key, name, &field.stamp, seq)?;
        }
    }
    if bump
        && (row.tbl != "settings"
            || row.presence != Stamp::default()
            || row.fields.get("value").is_none_or(|v| v.stamp == Stamp::default()))
    {
        stamp(conn, &row.tbl, &row.key, "", &row.presence, seq)?;
    }
    Ok(())
}

fn keep(conn: &Connection, file: &File, library: &Path) -> AppResult<()> {
    let path = PathBuf::from(&file.path);
    if !file.remote
        && (path.starts_with(library)
            || std::fs::canonicalize(&path).ok().zip(std::fs::canonicalize(library).ok()).is_some_and(|(p, dir)| p.starts_with(dir)))
    {
        conn.execute("INSERT OR IGNORE INTO sync_kept_files VALUES (?1)", [&file.path])?;
    }
    Ok(())
}

fn map_files(conn: &Connection, library: &Path, files: Files, after: &State) -> AppResult<Files> {
    let mut result = Files::new();
    let mut remove = vec![];
    for (key, file) in files {
        let target = after.resolve("documents", &key).to_owned();
        if !after.rows.contains_key(&("documents".into(), target.clone())) {
            remove.push((target, file));
        } else if let Some(other) = result.get_mut(&target) {
            // Keep a real local copy even when the smaller key is a placeholder.
            let loser = if other.remote && !file.remote { std::mem::replace(other, file) } else { file };
            remove.push((target, loser));
        } else {
            result.insert(target, file);
        }
    }
    for (target, file) in remove {
        if let Some(winner) = result.get(&target) {
            for tbl in
                ["notes", "bookmarks", "highlights", "reading_sessions", "document_completions", "document_tags", "document_collections"]
            {
                conn.execute(&format!("UPDATE OR IGNORE {tbl} SET document_id=?1 WHERE document_id=?2"), params![winner.id, file.id])?;
            }
        }
        keep(conn, &file, library)?;
        conn.prepare_cached("DELETE FROM documents WHERE id=?1")?.execute([file.id])?;
    }
    Ok(result)
}

// Ordinary field edits need neither file remapping nor uniqueness swaps.
// Identify these edits before acquiring SQLite's writer lock. Fall back to
// the general writer for structural changes and document/tag updates.
pub(super) fn edits<'a>(before: &'a State, after: &'a State, resend: &BTreeSet<Id>) -> Option<Vec<(&'a Row, &'a Row)>> {
    if !resend.is_empty() || before.aliases != after.aliases || before.deleted != after.deleted || before.rows.len() != after.rows.len() {
        return None;
    }
    let mut edits = Vec::new();
    for ((id, old), (new_id, row)) in before.rows.iter().zip(&after.rows) {
        if id != new_id {
            return None;
        }
        if old != row {
            if matches!(row.tbl.as_str(), "documents" | "tags") {
                return None;
            }
            edits.push((old, row));
        }
    }
    Some(edits)
}

pub(super) fn write_edits(conn: &Connection, files: &Files, edits: &[(&Row, &Row)], seq: &mut i64) -> AppResult<()> {
    for &(old, row) in edits {
        if let Some(spec) = table(&row.tbl) {
            put(conn, spec, row, files)?;
        }
        track(conn, row, Some(old), false, seq)?;
    }
    Ok(())
}

pub(super) fn write(
    conn: &Connection,
    library: &Path,
    files: Files,
    before: &State,
    after: &State,
    resend: &BTreeSet<Id>,
    seq: &mut i64,
) -> AppResult<()> {
    for ((tbl, key), target) in &after.aliases {
        if before.aliases.get(&(tbl.clone(), key.clone())) != Some(target) {
            advance(seq)?;
            conn.prepare_cached("INSERT OR REPLACE INTO sync_aliases VALUES (?1,?2,?3,?4)")?.execute(params![tbl, key, target, *seq])?;
        }
    }
    for (tbl, key) in before.deleted.keys().filter(|id| !after.deleted.contains_key(*id)) {
        conn.execute("DELETE FROM sync_tombstones WHERE tbl=?1 AND key=?2", [tbl, key])?;
    }
    for (id, s) in &after.deleted {
        // A user reinsert clears the local tombstone. Forward its history once
        // with the new presence, even if the peer had already seen the delete.
        let revived = after.rows.get(id).is_some_and(|r| before.rows.get(id).is_none_or(|old| old.presence < r.presence));
        if revived || before.deleted.get(id) != Some(s) {
            advance(seq)?;
            conn.prepare_cached("INSERT OR REPLACE INTO sync_tombstones VALUES (?1,?2,?3,?4,?5)")?
                .execute(params![id.0, id.1, s.clock, s.origin, *seq])?;
        }
    }
    // Remove old links while their local document ids are still available.
    for (id, row) in &before.rows {
        if after.rows.contains_key(id) {
            continue;
        }
        conn.prepare_cached("DELETE FROM sync_clock WHERE tbl=?1 AND key=?2")?.execute(params![row.tbl, row.key])?;
        if let Some(spec) = table(&row.tbl)
            && spec.name != "documents"
        {
            let mut stmt = conn.prepare_cached(&format!("DELETE FROM {} WHERE {}", spec.name, predicate(spec)))?;
            if matches!(spec.key, Key::Link { .. }) {
                let (a, b) = split(&row.key)?;
                stmt.execute([a, b])?;
            } else {
                stmt.execute([&row.key])?;
            }
        }
    }
    let mut files = map_files(conn, library, files, after)?;
    // Temporarily release unique values to allow simultaneous swaps.
    for (id, row) in &after.rows {
        if row.tbl == "tags" && before.rows.get(id).is_some_and(|o| o.value("name") != row.value("name")) {
            conn.execute("UPDATE tags SET name=?1 WHERE id=?2", params![new_id(), row.key])?;
        }
        if row.tbl == "documents"
            && let Some(f) = files.get(&row.key)
            && f.remote
            && row.value("content").get(0).and_then(Value::as_str) != Some(f.hash.as_str())
        {
            conn.execute("UPDATE documents SET hash=?1 WHERE id=?2", params![new_id(), f.id])?;
        }
    }
    for row in after.rows.values().filter(|r| r.tbl == "documents") {
        let old = before.rows.get(&("documents".into(), row.key.clone()));
        let new = !files.contains_key(&row.key);
        let file = files.entry(row.key.clone()).or_insert_with(|| File {
            key: row.key.clone(),
            id: new_id(),
            path: library.join(format!(".missing-{}", new_id())).to_string_lossy().into_owned(),
            hash: String::new(),
            remote: true,
        });
        if old != Some(row) || file.key != row.key {
            put_document(conn, row, file, new)?;
        }
    }
    for (id, row) in &after.rows {
        let old = before.rows.get(id);
        if row.tbl != "documents"
            && (old != Some(row) || (row.tbl == "settings" && before.aliases != after.aliases))
            && let Some(spec) = table(&row.tbl)
        {
            put(conn, spec, row, &files)?;
        }
        if old != Some(row) || resend.contains(id) {
            track(conn, row, old, resend.contains(id), seq)?;
        }
    }
    Ok(())
}

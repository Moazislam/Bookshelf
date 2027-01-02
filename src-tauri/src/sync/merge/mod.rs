//! Merge logical rows first so aliases, cascades and unique constraints do not depend on delivery order.

mod reconcile;
mod storage;
mod validate;

use super::schema::{Key, TABLES, Table};
use crate::error::{AppError, AppResult, now_ms};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Clone, Debug, Default, Serialize, Deserialize, Eq, PartialEq, Ord, PartialOrd)]
pub(crate) struct Stamp {
    pub clock: i64,
    pub origin: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub(crate) struct Field {
    pub stamp: Stamp,
    pub value: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub(crate) struct Row {
    pub tbl: String,
    pub key: String,
    pub presence: Stamp,
    pub fields: BTreeMap<String, Field>,
    pub immutable: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Tombstone {
    pub tbl: String,
    pub key: String,
    pub stamp: Stamp,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Alias {
    pub tbl: String,
    pub alias_key: String,
    pub key: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(crate) struct Delta {
    pub protocol: i64,
    pub device_id: String,
    pub epoch: String,
    pub from_seq: i64,
    pub to_seq: i64,
    pub rows: Vec<Row>,
    pub tombstones: Vec<Tombstone>,
    pub aliases: Vec<Alias>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PositionUndo {
    pub document_id: String,
    pub previous_locator: String,
    pub previous_progress: f64,
    pub synced_locator: String,
    pub synced_progress: f64,
    pub from_device_id: String,
    pub updated_at: u64,
}

#[derive(Default, Debug, PartialEq)]
pub(crate) struct Summary {
    pub books_added: Vec<String>,
    pub books_matched: Vec<String>,
    pub books_removed: Vec<String>,
    pub tags_merged: Vec<String>,
    pub changed: bool,
    // The keys above drive reconciliation. Only display strings cross the IPC boundary.
    pub documents: Vec<String>,
    pub added_titles: Vec<String>,
    pub removed_titles: Vec<String>,
    pub merged_names: Vec<String>,
    pub positions_updated: usize,
    pub highlights_changed: usize,
    pub notes_changed: usize,
    pub bookmarks_changed: usize,
    pub books_updated: usize,
    pub position_undos: Vec<PositionUndo>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    Applied(Box<Summary>),
    NeedsConfirmation(usize),
}

#[derive(Default)]
pub(crate) struct Options {
    pub confirm_removals: bool,
}

type Id = (String, String);
type Rows = BTreeMap<Id, Row>;

#[derive(Clone, Default)]
struct State {
    rows: Rows,
    deleted: BTreeMap<Id, Stamp>,
    aliases: BTreeMap<Id, String>,
}

fn table(name: &str) -> Option<&'static Table> {
    TABLES.iter().find(|t| t.name == name && !matches!(t.key, Key::Position))
}

impl Row {
    fn stamps(&self) -> impl Iterator<Item = &Stamp> {
        std::iter::once(&self.presence).chain(self.fields.values().map(|f| &f.stamp))
    }

    fn value(&self, name: &str) -> &Value {
        self.fields.get(name).map_or(&Value::Null, |field| &field.value)
    }
}

pub(crate) fn export(conn: &Connection, since: Option<(&str, i64)>) -> AppResult<Delta> {
    let tx = conn.unchecked_transaction()?;
    let (device_id, epoch, to_seq): (String, String, i64) =
        tx.query_row("SELECT device_id, epoch, seq FROM sync_state", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let from_seq = since.filter(|&(e, s)| e == epoch && (0..=to_seq).contains(&s)).map_or(0, |s| s.1);
    let state = storage::read(&tx, from_seq)?;
    tx.commit()?;
    for row in state.rows.values() {
        validate::check_export(row)?;
    }
    Ok(Delta {
        protocol: 1,
        device_id,
        epoch,
        from_seq,
        to_seq,
        rows: state.rows.into_values().collect(),
        tombstones: state.deleted.into_iter().map(|((tbl, key), stamp)| Tombstone { tbl, key, stamp }).collect(),
        aliases: state.aliases.into_iter().map(|((tbl, alias_key), key)| Alias { tbl, alias_key, key }).collect(),
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Action<'a> {
    Preview,
    Apply,
    Confirm,
    Decided { keys: &'a BTreeSet<String>, keep: bool },
}

#[cfg(test)]
thread_local! {
    pub(crate) static BEFORE_WRITE: std::cell::RefCell<Option<Box<dyn FnMut()>>> = const { std::cell::RefCell::new(None) };
    pub(crate) static WRITE_TIME: std::cell::Cell<std::time::Duration> = const { std::cell::Cell::new(std::time::Duration::ZERO) };
}

pub(crate) fn preview(conn: &mut Connection, delta: &Delta, library_dir: &Path) -> AppResult<Summary> {
    match run(conn.transaction()?, delta, library_dir, Action::Preview)? {
        Outcome::Applied(summary) => Ok(*summary),
        Outcome::NeedsConfirmation(_) => Err(AppError::Invalid("Could not preview the changes.".into())),
    }
}

pub(crate) fn apply(conn: &mut Connection, delta: &Delta, library_dir: &Path, options: Options) -> AppResult<Outcome> {
    let action = if options.confirm_removals { Action::Confirm } else { Action::Apply };
    retry(conn, delta, library_dir, action)
}

pub(crate) fn apply_decision(
    conn: &mut Connection,
    delta: &Delta,
    library_dir: &Path,
    keys: &BTreeSet<String>,
    keep: bool,
) -> AppResult<Outcome> {
    retry(conn, delta, library_dir, Action::Decided { keys, keep })
}

fn retry(conn: &mut Connection, delta: &Delta, library_dir: &Path, action: Action) -> AppResult<Outcome> {
    // A stale WAL snapshot cannot be upgraded. Drop the transaction and redo
    // the join against the app's committed edits, then guarantee progress.
    for _ in 0..3 {
        match run(conn.transaction()?, delta, library_dir, action) {
            Err(AppError::Db(rusqlite::Error::SqliteFailure(e, _))) if e.extended_code == rusqlite::ffi::SQLITE_BUSY_SNAPSHOT => continue,
            result => return result,
        }
    }
    run(conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?, delta, library_dir, action)
}

fn labels(state: &State, keys: &[String], tbl: &str, field: &str) -> Vec<String> {
    keys.iter()
        .filter_map(|key| {
            let key = state.resolve(tbl, key);
            Some(state.rows.get(&(tbl.to_owned(), key.to_owned()))?.value(field).as_str()?.to_owned())
        })
        .take(50)
        .collect()
}

fn run(tx: rusqlite::Transaction<'_>, delta: &Delta, library_dir: &Path, action: Action) -> AppResult<Outcome> {
    let conn = &*tx;
    let (device, clock, seq): (String, i64, i64) =
        conn.query_row("SELECT device_id,clock,seq FROM sync_state", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let mut clock = clock.max(validate::check(delta, &device)?);
    if delta.from_seq > 0
        && !conn.prepare_cached("SELECT 1 FROM sync_cursors WHERE peer_device=?1 AND peer_epoch=?2 AND seq>=?3")?.exists(params![
            delta.device_id,
            delta.epoch,
            delta.from_seq
        ])?
    {
        return Err(AppError::Invalid("The library changed during sync. Sync again.".into()));
    }
    // A field clock alone can make a book appear in read(). Require actual presence
    // before map_files can interpret a missing row as a deletion.
    if conn
        .prepare_cached(
            "SELECT 1 FROM documents d WHERE NOT EXISTS (
                SELECT 1 FROM sync_clock WHERE tbl='documents' AND key=d.sync_key AND field=''
             )",
        )?
        .exists([])?
    {
        return Err(AppError::Invalid("A book is missing its sync history.".into()));
    }
    let mut summary = Summary::default();
    let mut next = seq;
    let mut plan = if delta.rows.is_empty() && delta.tombstones.is_empty() && delta.aliases.is_empty() {
        None
    } else {
        let before = storage::read(conn, 0)?;
        let files = storage::files(conn)?;
        let (mut after, mut resend) = reconcile::join(&before, delta, &files, &mut clock, &mut summary);
        let removed = summary.books_removed.len();
        // Check inside every transaction, including retries against a newer WAL snapshot.
        if let Action::Decided { keys, .. } = action
            && summary.books_removed.iter().any(|key| !keys.contains(key))
        {
            return Ok(Outcome::NeedsConfirmation(removed));
        }
        if matches!(action, Action::Decided { keep: true, .. }) && removed != 0 {
            // Re-run the join with local user edits newer than every incoming
            // stamp. Compare against the original rows when writing the result.
            let mut kept = before.clone();
            reconcile::restamp_books(&mut kept, &summary.books_removed, &device, &mut clock)?;
            summary = Summary::default();
            (after, resend) = reconcile::join(&kept, delta, &files, &mut clock, &mut summary);
            if !summary.books_removed.is_empty() {
                return Err(AppError::Invalid("These books cannot be kept separately because their identities were merged.".into()));
            }
        } else if action == Action::Apply && (removed > 10 || (removed >= 3 && removed > files.len() / 10)) {
            return Ok(Outcome::NeedsConfirmation(removed));
        }
        summary.added_titles = labels(&after, &summary.books_added, "documents", "title");
        summary.removed_titles = labels(&before, &summary.books_removed, "documents", "title");
        summary.merged_names = labels(&after, &summary.tags_merged, "tags", "name");
        collect_activity(&before, &after, &files, &device, &mut summary);
        if action == Action::Preview {
            summary.changed =
                before.rows != after.rows || before.deleted != after.deleted || before.aliases != after.aliases || !resend.is_empty();
        }
        Some((before, files, after, resend))
    };
    if action == Action::Preview {
        return Ok(Outcome::Applied(Box::new(summary)));
    }
    let edits = plan.as_ref().and_then(|(before, _, after, resend)| storage::edits(before, after, resend));
    if let (Some((_, files, _, _)), Some(edits)) = (&plan, &edits) {
        // Only narrow the reload when every change has a known, stable local
        // book. A delete, a reassignment or a global edit invalidates the list.
        summary.documents = edits
            .iter()
            .map(|(_, row)| {
                let key = row.immutable.get("document_id")?.as_str()?;
                Some(files.get(key)?.id.clone())
            })
            .collect::<Option<BTreeSet<_>>>()
            .unwrap_or_default()
            .into_iter()
            .collect();
    }
    // Keep the large snapshots alive until *after* COMMIT. Freeing them while
    // holding the writer lock would also stall edits on the UI connection.
    #[cfg(test)]
    BEFORE_WRITE.with_borrow_mut(|hook| {
        if let Some(f) = hook {
            f();
        }
    });
    #[cfg(test)]
    let started = std::time::Instant::now();
    conn.execute_batch("PRAGMA defer_foreign_keys = ON; UPDATE sync_state SET mode = 'applying';")?;
    conn.execute(
        "INSERT INTO sync_cursors VALUES (?1,?2,?3) ON CONFLICT(peer_device) DO UPDATE SET
         seq = CASE WHEN ?4 = 0 THEN excluded.seq ELSE max(seq, excluded.seq) END,
         peer_epoch = excluded.peer_epoch",
        params![delta.device_id, delta.epoch, delta.to_seq, delta.from_seq],
    )?;
    if let (Some((_, files, _, _)), Some(edits)) = (&plan, edits) {
        storage::write_edits(conn, files, &edits, &mut next)?;
    } else if let Some((before, files, after, resend)) = &mut plan {
        storage::write(conn, library_dir, std::mem::take(files), before, after, resend, &mut next)?;
    }
    conn.execute("UPDATE sync_state SET clock = ?1, seq = ?2, mode = 'user'", params![clock, next])?;
    tx.commit()?;
    #[cfg(test)]
    WRITE_TIME.set(started.elapsed());
    summary.changed = next != seq;
    Ok(Outcome::Applied(Box::new(summary)))
}

fn parse_position_array(val: &Value) -> Option<(String, f64)> {
    let arr = val.as_array()?;
    let locator = arr.get(1)?.as_str()?.to_owned();
    let progress = arr.get(2).and_then(Value::as_f64).or_else(|| arr.first().and_then(Value::as_f64)).unwrap_or(0.0);
    Some((locator, progress))
}

fn collect_activity(before: &State, after: &State, files: &storage::Files, local_device: &str, summary: &mut Summary) {
    let now = u64::try_from(now_ms().max(0)).unwrap_or(0);
    for (id, new_row) in &after.rows {
        let old_row = before.rows.get(id);
        if old_row == Some(new_row) {
            continue;
        }
        match new_row.tbl.as_str() {
            "documents" => {
                if let Some(old) = old_row {
                    let old_pos = old.value("position");
                    let new_pos = new_row.value("position");
                    if old_pos != new_pos {
                        summary.positions_updated += 1;
                        if let Some(pos_field) = new_row.fields.get("position")
                            && !pos_field.stamp.origin.is_empty()
                            && pos_field.stamp.origin != local_device
                            && let (Some((old_loc, old_prog)), Some((new_loc, new_prog))) =
                                (parse_position_array(old_pos), parse_position_array(new_pos))
                            && old_loc != new_loc
                            && let Some(file) = files.get(&new_row.key)
                        {
                            summary.position_undos.push(PositionUndo {
                                document_id: file.id.clone(),
                                previous_locator: old_loc,
                                previous_progress: old_prog,
                                synced_locator: new_loc,
                                synced_progress: new_prog,
                                from_device_id: pos_field.stamp.origin.clone(),
                                updated_at: now,
                            });
                        }
                    }
                    let other_changed = new_row.fields.iter().any(|(k, v)| k != "position" && old.fields.get(k) != Some(v));
                    if other_changed {
                        summary.books_updated += 1;
                    }
                }
            }
            "highlights" => summary.highlights_changed += 1,
            "notes" => summary.notes_changed += 1,
            "bookmarks" => summary.bookmarks_changed += 1,
            _ => {}
        }
    }
    for (id, old_row) in &before.rows {
        if after.rows.contains_key(id) {
            continue;
        }
        match old_row.tbl.as_str() {
            "highlights" => summary.highlights_changed += 1,
            "notes" => summary.notes_changed += 1,
            "bookmarks" => summary.bookmarks_changed += 1,
            _ => {}
        }
    }
}

fn advance(counter: &mut i64) -> AppResult<()> {
    *counter = counter.checked_add(1).ok_or_else(|| AppError::Invalid("The sync history counter is invalid.".into()))?;
    Ok(())
}

pub(crate) fn restamp_all(conn: &mut Connection) -> AppResult<()> {
    let tx = conn.transaction()?;
    let (origin, mut clock, mut seq): (String, i64, i64) =
        tx.query_row("SELECT device_id,clock,seq FROM sync_state", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    clock = clock.max(now_ms());
    let mut rows = storage::read(&tx, 0)?.rows;
    // An empty queue from before migration 006 has no clock yet.
    if tx.query_row("SELECT EXISTS(SELECT 1 FROM settings WHERE key = 'library.queue')", [], |r| r.get::<_, bool>(0))? {
        rows.entry(("settings".into(), "library.queue".into())).or_default();
    }
    for ((tbl, key), _) in rows {
        if let Some(spec) = table(&tbl) {
            for name in std::iter::once("").chain(spec.fields.iter().map(|f| f.name())) {
                advance(&mut clock)?;
                storage::stamp(&tx, &tbl, &key, name, &Stamp { clock, origin: origin.clone() }, &mut seq)?;
            }
        }
    }
    tx.execute("UPDATE sync_state SET clock = ?1, seq = ?2", params![clock, seq])?;
    tx.commit()?;
    Ok(())
}

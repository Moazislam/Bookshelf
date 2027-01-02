use crate::commands::documents::path_in_library;
use crate::database::migrations;
use crate::error::{AppError, AppResult, now_ms};
use crate::filesystem::external;
use crate::filesystem::paths::{is_document_cover, validate_export_path};
use crate::state::AppState;
use crate::sync::service::Controller;
use rusqlite::params;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

pub(crate) const BEFORE_RESTORE: &str = "library.before-restore.db";

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> AppResult<HashMap<String, serde_json::Value>> {
    let conn = state.db.conn();
    let rows: Vec<(String, String)> =
        conn.prepare("SELECT key, value FROM settings")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
    Ok(rows.into_iter().filter_map(|(k, v)| serde_json::from_str(&v).ok().map(|v| (k, v))).collect())
}

#[tauri::command]
pub fn set_setting(state: State<AppState>, key: String, value: serde_json::Value) -> AppResult<()> {
    if key.len() > 100 {
        return Err(AppError::Invalid("Setting key too long".into()));
    }
    if key == "library.folder"
        && let Some(p) = value.as_str()
        && !Path::new(p).is_absolute()
    {
        return Err(AppError::Invalid("Library folder must be an absolute path".into()));
    }
    state.db.conn().execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, serde_json::to_string(&value)?],
    )?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryInfo {
    pub data_dir: String,
    pub database_path: String,
    pub database_size: u64,
    pub covers_size: u64,
    pub schema_version: i64,
}

fn dir_size(p: &Path) -> u64 {
    walkdir::WalkDir::new(p).into_iter().flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum()
}

#[tauri::command]
pub fn library_info(state: State<AppState>) -> AppResult<LibraryInfo> {
    let db_size = ["", "-wal"]
        .iter()
        .filter_map(|s| std::fs::metadata(format!("{}{s}", state.db.path.to_string_lossy())).ok())
        .map(|m| m.len())
        .sum();
    Ok(LibraryInfo {
        data_dir: state.data_dir.to_string_lossy().into_owned(),
        database_path: state.db.path.to_string_lossy().into_owned(),
        database_size: db_size,
        covers_size: dir_size(&state.covers_dir),
        schema_version: migrations::latest_version(),
    })
}

/// Write an export (notes / highlights) to a path the user picked in a save dialog.
#[tauri::command]
pub fn write_export(app: AppHandle, state: State<AppState>, path: String, contents: String) -> AppResult<()> {
    if external::is_uri(&path) {
        // Android save dialogs return a content:// URI the user already chose a name for.
        let local = external::output_target(&path, &state.temp_dir(), "txt")?;
        std::fs::write(&local, contents)?;
        return external::finish_output(&app, &path, &local);
    }
    let p = validate_export_path(&path, &["md", "markdown", "txt", "json", "csv"])?;
    let tmp = p.with_extension("partial");
    std::fs::write(&tmp, contents)?;
    std::fs::rename(&tmp, &p)?;
    Ok(())
}

/// Backup = consistent DB snapshot (VACUUM INTO) + cover thumbnails, zipped.
#[tauri::command]
pub fn create_backup(app: AppHandle, state: State<AppState>, path: String) -> AppResult<u64> {
    let dest = if external::is_uri(&path) {
        external::output_target(&path, &state.temp_dir(), "zip")?
    } else {
        validate_export_path(&path, &["zip"])?
    };
    let size = write_backup(&state, &dest)?;
    external::finish_output(&app, &path, &dest)?;
    Ok(size)
}

pub(crate) fn write_backup(state: &AppState, dest: &Path) -> AppResult<u64> {
    let workspace = tempfile::tempdir_in(&state.data_dir)?;
    let snapshot = workspace.path().join("library.db");
    {
        let conn = state.db.conn();
        conn.execute("VACUUM INTO ?1", [snapshot.to_string_lossy()])?;
    }
    // A restored archive should show its own date. Only mark the live library
    // after the caller has successfully delivered the file to its destination.
    let created_at = now_ms();
    let snapshot_db = rusqlite::Connection::open(&snapshot)?;
    snapshot_db.execute(
        "INSERT INTO settings (key, value) VALUES ('lastBackupAt', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [created_at.to_string()],
    )?;
    // The covers folder may also hold images belonging only to the safety copy.
    let covers = restored_cover_names(&snapshot_db)?;
    drop(snapshot_db);
    // Write beside the destination so a failed export preserves an existing backup.
    let mut file = tempfile::NamedTempFile::new_in(dest.parent().unwrap_or(Path::new(".")))?;
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(file.as_file_mut()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    zip.start_file("library.db", opts)?;
    std::io::copy(&mut std::fs::File::open(&snapshot)?, &mut zip)?;
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for entry in std::fs::read_dir(&state.covers_dir).into_iter().flatten().flatten() {
        let p = entry.path();
        if entry.file_type()?.is_file() && covers.contains(entry.file_name().to_string_lossy().as_ref()) {
            zip.start_file(format!("covers/{}", entry.file_name().to_string_lossy()), stored)?;
            std::io::copy(&mut std::fs::File::open(&p)?, &mut zip)?;
        }
    }
    zip.start_file("manifest.json", opts)?;
    zip.write_all(
        serde_json::json!({ "app": "BookShelf", "schema": migrations::latest_version(), "createdAt": created_at }).to_string().as_bytes(),
    )?;
    zip.finish()?.flush()?;
    file.as_file().sync_all()?;
    file.persist(dest).map_err(|e| e.error)?;
    Ok(std::fs::metadata(dest)?.len())
}

/// Restore a backup in place. The current database is first saved next to it
/// as `library.before-restore.db`, so a restore can always be undone manually.
#[tauri::command(async)]
pub fn restore_backup(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    preview: Option<bool>,
    expected_database: Option<String>,
) -> AppResult<RestoreSummary> {
    let preview = preview.unwrap_or(false);
    let sync = super::sync::controller(&app);
    if external::is_uri(&path) {
        let local = external::stage_input(&app, &path, &state.temp_dir(), false)?;
        let result = inspect_or_restore_with_sync(&sync, &state, &local, preview, expected_database.as_deref());
        let _ = std::fs::remove_file(&local);
        return result;
    }
    let src = validate_export_path(&path, &["zip"])?;
    inspect_or_restore_with_sync(&sync, &state, &src, preview, expected_database.as_deref())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSummary {
    current: i64,
    books: i64,
    highlights: i64,
    notes: i64,
    failed_covers: Vec<String>,
    needs_relink: usize,
    database_hash: String,
}

#[cfg(test)]
pub(crate) fn restore_from(state: &AppState, src: &Path) -> AppResult<RestoreSummary> {
    inspect_or_restore(state, src, false, None)
}

#[cfg(test)]
fn inspect_or_restore(state: &AppState, src: &Path, preview: bool, expected_database: Option<&str>) -> AppResult<RestoreSummary> {
    let sync = Controller::load(state.data_dir.clone(), None);
    inspect_or_restore_with_sync(&sync, state, src, preview, expected_database)
}

pub(crate) fn safety_copy(conn: &rusqlite::Connection, dir: &Path, name: &str) -> AppResult<()> {
    let safety = tempfile::NamedTempFile::new_in(dir)?.into_temp_path();
    conn.execute("VACUUM INTO ?1", [safety.to_string_lossy()])?;
    safety.persist(dir.join(name)).map_err(|e| e.error)?;
    Ok(())
}

pub(crate) fn inspect_or_restore_with_sync(
    sync: &std::sync::Arc<Controller>,
    state: &AppState,
    src: &Path,
    preview: bool,
    expected_database: Option<&str>,
) -> AppResult<RestoreSummary> {
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(std::fs::File::open(src)?))?;
    let workspace = tempfile::tempdir_in(&state.data_dir)?;
    let staged = workspace.path().join("library.db");
    {
        let mut entry = zip.by_name("library.db").map_err(|_| AppError::Invalid("This file is not a BookShelf backup".into()))?;
        let mut output = std::fs::File::create_new(&staged)?;
        std::io::copy(&mut entry, &mut output)?;
        output.sync_all()?;
    }
    // Re-opening a picker URI can return a different file. Check the exact database the user previewed.
    let mut hasher = blake3::Hasher::new();
    std::io::copy(&mut std::fs::File::open(&staged)?, &mut hasher)?;
    let database_hash = hasher.finalize().to_hex().to_string();
    if expected_database.is_some_and(|expected| expected != database_hash) {
        return Err(AppError::Invalid("The backup changed. Preview it again before restoring.".into()));
    }
    // Migrate and validate the isolated copy before replacing any live data.
    let (mut cover_names, mut summary) = {
        let mut check = rusqlite::Connection::open(&staged)?;
        let version: i64 = check.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < 1 {
            return Err(AppError::Invalid("Missing BookShelf database version".into()));
        }
        if version > migrations::latest_version() {
            return Err(AppError::Invalid("This backup was made by a newer version of BookShelf".into()));
        }
        let ok: String = check.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if ok != "ok" {
            return Err(AppError::Invalid("The backup database is damaged".into()));
        }
        migrations::run(&mut check)?;
        // Compare required columns to a clean install, including the search tables.
        let mut expected = rusqlite::Connection::open_in_memory()?;
        migrations::run(&mut expected)?;
        let mut schema = expected.prepare(
            "SELECT m.name, p.name FROM sqlite_schema m, pragma_table_info(m.name) p
             WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'",
        )?;
        let mut columns = schema.query([])?;
        let mut exists = check.prepare_cached("SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)")?;
        while let Some(row) = columns.next()? {
            let columns = [row.get::<_, String>(0)?, row.get(1)?];
            if !exists.query_row(columns, |r| r.get::<_, bool>(0))? {
                return Err(AppError::Invalid("The backup is missing required library data".into()));
            }
        }
        if check.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err(AppError::Invalid("The backup contains broken library references".into()));
        }
        let count = |sql| check.query_row(sql, [], |r| r.get::<_, i64>(0));
        (
            restored_cover_names(&check)?,
            RestoreSummary {
                current: state.db.conn().query_row("SELECT count(*) FROM documents", [], |r| r.get(0))?,
                books: count("SELECT count(*) FROM documents")?,
                highlights: count("SELECT count(*) FROM highlights")?,
                notes: count("SELECT count(*) FROM notes")?,
                failed_covers: Vec::new(),
                needs_relink: 0,
                database_hash,
            },
        )
    };
    if preview {
        return Ok(summary);
    }
    // Decompress and check every owned image before committing the library.
    std::fs::create_dir_all(&state.covers_dir)?;
    let mut images = Vec::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let name = entry.name()?.into_owned();
        if let Some(file) = name.strip_prefix("covers/")
            && entry.is_file()
            && cover_names.remove(file)
        {
            let dest = state.covers_dir.join(file);
            let mut tmp = tempfile::NamedTempFile::new_in(&state.covers_dir)?;
            std::io::copy(&mut entry, tmp.as_file_mut())?;
            images.push((tmp.into_temp_path(), dest));
        }
    }
    summary.failed_covers.extend(cover_names);
    sync.restore(|| {
        let mut conn = state.db.conn();
        // The live library can change between preview and confirmation.
        {
            let mut staged_db = rusqlite::Connection::open(&staged)?;
            summary.needs_relink = detach_reused_paths(&conn, &mut staged_db, &state.library_dir())?;
            // Stage the live identity so the restore commits data and sync state atomically.
            let (device_id, clock): (String, i64) =
                conn.query_row("SELECT device_id, clock FROM sync_state", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
            staged_db.execute("DELETE FROM sync_cursors", [])?;
            staged_db.execute(
                "UPDATE sync_state SET device_id = ?1, epoch = ?2, clock = max(clock, ?3), mode = 'user'",
                params![device_id, crate::error::new_id(), clock],
            )?;
        }
        safety_copy(&conn, &state.data_dir, BEFORE_RESTORE)?;
        conn.restore(rusqlite::MAIN_DB, &staged, None::<fn(rusqlite::backup::Progress)>)?;
        // Foreign key enforcement belongs to the live connection, not the restored file.
        // After the commit, report any incomplete thumbnail writes as a partial success.
        for (tmp, dest) in images {
            if tmp.persist(&dest).is_err() {
                summary.failed_covers.push(dest.file_name().unwrap_or_default().to_string_lossy().into_owned());
            }
        }
        Ok(summary)
    })
}

/// Restore a standalone SQLite database file (such as a pre-merge safety copy) into the live DB.
/// Always saves the current live database as `library.before-restore.db` first.
pub(crate) fn restore_database_file(live_db: &crate::database::Db, data_dir: &Path, backup_path: &Path) -> AppResult<usize> {
    let workspace = tempfile::tempdir_in(data_dir)?;
    let staged = workspace.path().join("library.db");
    std::fs::copy(backup_path, &staged)?;
    {
        let mut check = rusqlite::Connection::open(&staged)?;
        let version: i64 = check.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < 1 {
            return Err(AppError::Invalid("Missing BookShelf database version".into()));
        }
        if version > migrations::latest_version() {
            return Err(AppError::Invalid("This backup was made by a newer version of BookShelf".into()));
        }
        let ok: String = check.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        if ok != "ok" {
            return Err(AppError::Invalid("The saved copy is damaged".into()));
        }
        migrations::run(&mut check)?;
        if check.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err(AppError::Invalid("The saved copy contains broken library references".into()));
        }
    }
    let mut conn = live_db.conn();
    let library_dir = data_dir.join("library");
    let needs_relink = {
        let mut staged_db = rusqlite::Connection::open(&staged)?;
        let needs_relink = detach_reused_paths(&conn, &mut staged_db, &library_dir)?;
        let (device_id, clock): (String, i64) =
            conn.query_row("SELECT device_id, clock FROM sync_state", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
        staged_db.execute("DELETE FROM sync_cursors", [])?;
        staged_db.execute(
            "UPDATE sync_state SET device_id = ?1, epoch = ?2, clock = max(clock, ?3), mode = 'user'",
            params![device_id, crate::error::new_id(), clock],
        )?;
        needs_relink
    };
    safety_copy(&conn, data_dir, BEFORE_RESTORE)?;
    conn.restore(rusqlite::MAIN_DB, &staged, None::<fn(rusqlite::backup::Progress)>)?;
    Ok(needs_relink)
}

// Backups contain paths, not the original documents. A newer book may have
// claimed a filename from the old library. Never let that row open or delete
// the replacement. Keep the original name and hash for automatic relinking.
pub(crate) fn detach_reused_paths(live: &rusqlite::Connection, staged: &mut rusqlite::Connection, library: &Path) -> AppResult<usize> {
    let key = |path: String| {
        #[cfg(windows)]
        let path = path.to_lowercase();
        #[cfg(target_os = "android")]
        let path = path.strip_prefix("/data/data/").map(|p| format!("/data/user/0/{p}")).unwrap_or(path);
        path
    };
    let mut owners = HashMap::<String, HashSet<String>>::new();
    let mut files = live.prepare("SELECT path, hash FROM documents WHERE remote_only = 0")?;
    let mut rows = files.query([])?;
    while let Some(row) = rows.next()? {
        owners.entry(key(row.get(0)?)).or_default().insert(row.get(1)?);
    }
    let tx = staged.transaction()?;
    let mut conflicts = Vec::new();
    {
        let mut files = tx.prepare("SELECT id, path, hash FROM documents WHERE remote_only = 0")?;
        let mut rows = files.query([])?;
        while let Some(row) = rows.next()? {
            let path = key(row.get(1)?);
            let hash: String = row.get(2)?;
            if owners.get(&path).is_some_and(|hashes| !hashes.contains(&hash)) {
                conflicts.push(row.get::<_, String>(0)?);
            }
        }
    }
    for id in &conflicts {
        // No placeholder file is created. A missing path also keeps the file
        // check and the normal same-hash import/relink flow working.
        let absent = library.join(format!(".missing-{}", uuid::Uuid::new_v4()));
        tx.execute("UPDATE documents SET path=?1, missing=1 WHERE id=?2", params![absent.to_string_lossy(), id])?;
    }
    tx.commit()?;
    Ok(conflicts.len())
}

/// Keep canonical cover references owned by their document and return the names for extraction.
pub(crate) fn restored_cover_names(conn: &rusqlite::Connection) -> AppResult<HashSet<String>> {
    let rows: Vec<(String, String)> = conn
        .prepare("SELECT id, cover_path FROM documents WHERE cover_path IS NOT NULL")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let mut cover_names = HashSet::new();
    for (id, cover) in rows {
        if is_document_cover(&id, &cover) {
            cover_names.insert(cover);
        } else {
            conn.execute("UPDATE documents SET cover_path = NULL WHERE id = ?1", [&id])?;
        }
    }
    Ok(cover_names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Db;
    use std::fs;
    use std::sync::Arc;

    #[test]
    fn remote_books_do_not_need_relinking_or_claim_local_paths_on_restore() {
        let live = Db::open_in_memory().unwrap();
        let staged = Db::open_in_memory().unwrap();
        for (db, prefix) in [(&live, "live"), (&staged, "staged")] {
            db.conn()
                .execute(
                    "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at,remote_only) VALUES
                     ('a','one',?1||'a','txt','a','A',1,1,?1='live'),
                     ('b','two',?1||'b','txt','b','B',1,1,?1='staged'),
                     ('c','three',?1||'c','txt','c','C',1,1,0)",
                    [prefix],
                )
                .unwrap();
        }
        let mut staged = staged.conn();
        assert_eq!(detach_reused_paths(&live.conn(), &mut staged, Path::new("library")).unwrap(), 1);
        assert_eq!(staged.query_row("SELECT id FROM documents WHERE missing", [], |r| r.get::<_, String>(0)).unwrap(), "c");
    }

    #[test]
    fn restore_does_not_attach_an_old_book_to_a_reused_managed_path() {
        use crate::commands::documents::{ImportOptions, ImportOutcome, import_one};
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()),
            data_dir: dir.path().to_owned(),
            covers_dir: dir.path().join("covers"),
        };
        fs::create_dir(&state.covers_dir).unwrap();
        fs::create_dir(state.library_dir()).unwrap();
        let path = state.library_dir().join("chapter.txt");
        let archive = dir.path().join("a.zip");
        let import = |p: &Path| import_one(&mut state.db.conn(), &state.covers_dir, p, &ImportOptions { copy_to: None }).unwrap();
        fs::write(&path, "First book").unwrap();
        let ImportOutcome::Imported { id, .. } = import(&path) else { panic!() };
        state.db.conn().execute("INSERT INTO reading_positions VALUES(?1,'c2',0.5,1)", [&id]).unwrap();
        write_backup(&state, &archive).unwrap();
        let preview = inspect_or_restore(&state, &archive, true, None).unwrap();
        state.db.conn().execute("DELETE FROM documents", []).unwrap();
        fs::write(&path, "Different book").unwrap();
        let ImportOutcome::Imported { id: other, .. } = import(&path) else { panic!() };
        let result = inspect_or_restore(&state, &archive, false, Some(&preview.database_hash)).unwrap();
        assert_eq!(result.needs_relink, 1);
        let (stored, missing): (String, bool) =
            state.db.conn().query_row("SELECT path,missing FROM documents WHERE id=?1", [&id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert!(missing && !Path::new(&stored).exists());
        let original = state.library_dir().join("returned.txt");
        fs::write(&original, "First book").unwrap();
        assert!(matches!(import(&original), ImportOutcome::Relinked(key) if key == id));
        assert_eq!(
            state
                .db
                .conn()
                .query_row("SELECT locator FROM reading_positions WHERE document_id=?1", [&id], |r| r.get::<_, String>(0))
                .unwrap(),
            "c2"
        );
        assert_eq!(remove_orphan_library_files(&state).unwrap(), 0);
        assert_eq!(fs::read_to_string(&path).unwrap(), "Different book");
        assert_eq!(
            previous_library(&state).unwrap().unwrap().query_row("SELECT id FROM documents", [], |r| r.get::<_, String>(0)).unwrap(),
            other
        );
    }

    #[test]
    fn restore_reports_a_referenced_cover_absent_from_the_zip() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()),
            data_dir: dir.path().to_owned(),
            covers_dir: dir.path().join("covers"),
        };
        fs::create_dir(&state.covers_dir).unwrap();
        state
            .db
            .conn()
            .execute_batch(
                "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at,cover_path)
            VALUES('book','book.txt','hash','txt','book.txt','Book',1,1,'book.jpg');",
            )
            .unwrap();
        let archive = dir.path().join("book.zip");
        write_backup(&state, &archive).unwrap();
        assert_eq!(restore_from(&state, &archive).unwrap().failed_covers, vec!["book.jpg"]);
    }

    #[test]
    fn backup_round_trip_preserves_reading_and_annotations() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()),
            data_dir: dir.path().to_owned(),
            covers_dir: dir.path().join("covers"),
        };
        fs::create_dir(&state.covers_dir).unwrap();
        state
            .db
            .conn()
            .execute_batch(
                "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
             VALUES('book','book.txt','hash','txt','book.txt','كتاب',1,1);
             INSERT INTO reading_positions VALUES('book','c42',0.5,1);
             INSERT INTO highlights(id,document_id,locator,anchor,text,created_at,updated_at)
             VALUES('mark','book','c42','{}','فصل',1,1);
             INSERT INTO notes(id,document_id,highlight_id,body,created_at,updated_at)
             VALUES('note','book','mark','chapter',1,1);",
            )
            .unwrap();
        let archive = dir.path().join("backup.zip");
        let backup_date =
            || state.db.conn().query_row("SELECT value FROM settings WHERE key = 'lastBackupAt'", [], |r| r.get::<_, String>(0)).unwrap();
        state.db.conn().execute("INSERT OR REPLACE INTO settings VALUES ('lastBackupAt', '1')", []).unwrap();
        let before = now_ms();
        assert!(write_backup(&state, &archive).unwrap() > 0);
        assert_eq!(backup_date(), "1");
        state.db.conn().execute_batch("DELETE FROM notes; DELETE FROM documents;").unwrap();
        let preview = inspect_or_restore(&state, &archive, true, None).unwrap();
        assert_eq!((preview.current, preview.books, preview.highlights, preview.notes), (0, 1, 1, 1));
        assert!(!state.data_dir.join("library.before-restore.db").exists());
        assert!(inspect_or_restore(&state, &archive, false, Some("different")).is_err());
        assert!(!state.data_dir.join("library.before-restore.db").exists());
        let restored = inspect_or_restore(&state, &archive, false, Some(&preview.database_hash)).unwrap();
        assert!(restored.failed_covers.is_empty());
        assert!(backup_date().parse::<i64>().unwrap() >= before);
        assert!(state.data_dir.join("library.before-restore.db").exists());
        let conn = state.db.conn();
        assert_eq!(conn.query_row("PRAGMA foreign_keys", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        let result: String = conn
            .query_row(
                "SELECT d.title || p.locator || h.text || n.body FROM documents d
             JOIN reading_positions p ON d.id=p.document_id JOIN highlights h ON h.document_id=d.id
             JOIN notes n ON n.highlight_id=h.id",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(result, "كتابc42فصلchapter");
    }

    #[test]
    fn three_book_restore_retains_five_book_safety_copy() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()),
            data_dir: dir.path().to_owned(),
            covers_dir: dir.path().join("covers"),
        };
        fs::create_dir(&state.covers_dir).unwrap();
        let library = state.library_dir();
        fs::create_dir(&library).unwrap();
        let archive = dir.path().join("three.zip");
        for i in 1..=5 {
            let path = library.join(format!("{i}.txt"));
            let cover = format!("{i}.jpg");
            fs::write(&path, format!("book {i}")).unwrap();
            fs::write(state.covers_dir.join(&cover), format!("cover {i}")).unwrap();
            let hash = crate::document_processing::hash::file_hash(&path).unwrap();
            state
                .db
                .conn()
                .execute(
                    "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at,cover_path)
                     VALUES(?1,?2,?3,'txt',?1 || '.txt',?1,1,1,?4)",
                    params![i, path.to_string_lossy(), hash, cover],
                )
                .unwrap();
            if i == 3 {
                write_backup(&state, &archive).unwrap();
            }
        }
        state.db.conn().execute_batch("INSERT INTO reading_positions VALUES('5','chapter-8',0.75,1);").unwrap();
        let preview = inspect_or_restore(&state, &archive, true, None).unwrap();
        assert_eq!((preview.current, preview.books), (5, 3));
        inspect_or_restore(&state, &archive, false, Some(&preview.database_hash)).unwrap();
        fs::write(library.join("unused.txt"), "unused").unwrap();
        fs::write(state.covers_dir.join("unused.jpg"), "unused").unwrap();
        assert_eq!(remove_orphan_library_files(&state).unwrap(), 1);
        assert_eq!(remove_orphan_covers(&state).unwrap(), 1);
        let next = dir.path().join("next.zip");
        write_backup(&state, &next).unwrap();
        let zip = zip::ZipArchive::new(fs::File::open(next).unwrap()).unwrap();
        let covers: HashSet<_> = zip.file_names().map(|n| n.unwrap().into_owned()).filter(|n| n.starts_with("covers/")).collect();
        assert_eq!(covers, HashSet::from(["covers/1.jpg".into(), "covers/2.jpg".into(), "covers/3.jpg".into()]));
        for i in 1..=5 {
            assert_eq!(fs::read_to_string(library.join(format!("{i}.txt"))).unwrap(), format!("book {i}"));
            assert_eq!(fs::read_to_string(state.covers_dir.join(format!("{i}.jpg"))).unwrap(), format!("cover {i}"));
        }
        let count = |db: &rusqlite::Connection| db.query_row("SELECT count(*) FROM documents", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count(&state.db.conn()), 3);
        let previous =
            rusqlite::Connection::open_with_flags(dir.path().join("library.before-restore.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .unwrap();
        assert_eq!(count(&previous), 5);
        assert_eq!(
            previous.query_row("SELECT locator FROM reading_positions WHERE document_id='5'", [], |r| r.get::<_, String>(0)).unwrap(),
            "chapter-8"
        );
    }

    #[test]
    fn invalid_schema_leaves_the_live_library_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()),
            data_dir: dir.path().to_owned(),
            covers_dir: dir.path().join("covers"),
        };
        state.db.conn().execute("INSERT INTO settings(key,value) VALUES('sentinel','42')", []).unwrap();
        let wrong = dir.path().join("wrong.db");
        let conn = rusqlite::Connection::open(&wrong).unwrap();
        conn.pragma_update(None, "user_version", migrations::latest_version()).unwrap();
        conn.execute("CREATE TABLE documents(id TEXT, cover_path TEXT)", []).unwrap();
        drop(conn);
        let path = dir.path().join("invalid.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        zip.start_file("library.db", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(&fs::read(wrong).unwrap()).unwrap();
        zip.finish().unwrap();
        assert!(restore_from(&state, &path).is_err());
        assert!(!state.data_dir.join("library.before-restore.db").exists());
        let value: String = state.db.conn().query_row("SELECT value FROM settings WHERE key='sentinel'", [], |r| r.get(0)).unwrap();
        assert_eq!(value, "42");
    }

    #[test]
    fn restore_replaces_owned_cover_links_and_skips_unowned_covers() {
        let dir = tempfile::tempdir().unwrap();
        let covers_dir = dir.path().join("covers");
        fs::create_dir(&covers_dir).unwrap();
        let state = AppState { db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()), data_dir: dir.path().to_owned(), covers_dir };
        let outside = dir.path().join("outside");
        fs::write(&outside, b"outside").unwrap();
        let owned = state.covers_dir.join("owned.jpg");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &owned).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(&outside, &owned).is_err() {
            fs::hard_link(&outside, &owned).unwrap();
        }
        let unowned = state.covers_dir.join("unowned.jpg");
        fs::write(&unowned, b"existing cover").unwrap();

        let backup = Db::open_in_memory().unwrap();
        let snapshot = dir.path().join("snapshot.db");
        {
            let conn = backup.conn();
            conn.execute_batch(
                "INSERT INTO documents (id, path, hash, format, file_name, title, added_at, updated_at, cover_path)
                 VALUES ('owned', '/owned.pdf', 'owned', 'pdf', 'owned.pdf', 'Owned', 0, 0, 'owned.jpg'),
                        ('other', '/other.pdf', 'other', 'pdf', 'other.pdf', 'Other', 0, 0, 'unowned.jpg'),
                        ('empty', '/empty.pdf', 'empty', 'pdf', 'empty.pdf', 'Empty', 0, 0, NULL);",
            )
            .unwrap();
            conn.execute("VACUUM INTO ?1", [snapshot.to_string_lossy()]).unwrap();
        }
        let archive = dir.path().join("backup.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("library.db", options).unwrap();
        zip.write_all(&fs::read(snapshot).unwrap()).unwrap();
        for file in ["owned.jpg", "unowned.jpg", "orphan.jpg", "empty.jpg"] {
            zip.start_file(format!("covers/{file}"), options).unwrap();
            zip.write_all(b"restored cover").unwrap();
        }
        zip.finish().unwrap();

        restore_from(&state, &archive).unwrap();

        assert!(fs::symlink_metadata(&owned).unwrap().is_file());
        assert_eq!(fs::read(owned).unwrap(), b"restored cover");
        assert_eq!(fs::read(outside).unwrap(), b"outside");
        assert_eq!(fs::read(unowned).unwrap(), b"existing cover");
        assert!(!state.covers_dir.join("orphan.jpg").exists());
        assert!(!state.covers_dir.join("empty.jpg").exists());
        assert_eq!(fs::read_dir(&state.covers_dir).unwrap().count(), 2);
        // A directory at the final path allows staging but prevents replacement.
        fs::remove_file(state.covers_dir.join("owned.jpg")).unwrap();
        fs::create_dir(state.covers_dir.join("owned.jpg")).unwrap();
        state.db.conn().execute("DELETE FROM documents", []).unwrap();
        let partial = restore_from(&state, &archive).unwrap();
        assert_eq!(partial.failed_covers, ["owned.jpg"]);
        assert_eq!(state.db.conn().query_row("SELECT count(*) FROM documents", [], |r| r.get::<_, i64>(0)).unwrap(), partial.books);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceReport {
    pub integrity: String,
    pub size_before: u64,
    pub size_after: u64,
    pub orphan_covers_removed: usize,
    pub orphan_files_removed: usize,
}

#[tauri::command]
pub fn run_maintenance(state: State<AppState>) -> AppResult<MaintenanceReport> {
    let size = || std::fs::metadata(&state.db.path).map(|m| m.len()).unwrap_or(0);
    let before = size();
    let conn = state.db.conn();
    let integrity: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    for t in ["doc_text", "documents_fts", "highlights_fts", "notes_fts"] {
        conn.execute(&format!("INSERT INTO {t}({t}) VALUES ('optimize')"), [])?;
    }
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA optimize;")?;
    drop(conn);
    let orphan_covers_removed = remove_orphan_covers(&state)?;
    let orphan_files_removed = remove_orphan_library_files(&state)?;
    Ok(MaintenanceReport { integrity, size_before: before, size_after: size(), orphan_covers_removed, orphan_files_removed })
}

// Restore replaces this file under the live connection lock. Hold that lock
// until cleanup finishes, and never treat an unreadable safety copy as absent.
fn previous_library(state: &AppState) -> AppResult<Option<rusqlite::Connection>> {
    let path = state.data_dir.join(BEFORE_RESTORE);
    if !path.try_exists()? {
        return Ok(None);
    }
    Ok(Some(rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?))
}

fn remove_orphan_covers(state: &AppState) -> AppResult<usize> {
    let mut db = state.db.conn();
    // The sync adapter publishes files under a separate SQLite connection.
    let conn = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let previous = previous_library(state)?;
    let mut known = HashSet::new();
    for db in std::iter::once(&*conn).chain(previous.as_ref()) {
        let mut stmt = db.prepare("SELECT cover_path FROM documents WHERE cover_path IS NOT NULL")?;
        for name in stmt.query_map([], |r| r.get::<_, String>(0))? {
            known.insert(name?);
        }
    }
    let mut removed = 0;
    for entry in std::fs::read_dir(&state.covers_dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !known.contains(&name) && std::fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// Delete stored copies in the app's own library folder (used on mobile) that no
/// document points to any more, e.g. leftovers from an interrupted import.
/// Only that folder is touched; files elsewhere are never deleted.
pub(crate) fn remove_orphan_library_files(state: &AppState) -> AppResult<usize> {
    let dir = state.library_dir();
    let Ok(canonical_dir) = std::fs::canonicalize(&dir) else { return Ok(0) };
    let mut known = HashSet::new();
    {
        let conn = state.db.conn();
        let previous = previous_library(state)?;
        for db in std::iter::once(&*conn).chain(previous.as_ref()) {
            let mut stmt = db.prepare("SELECT path FROM documents")?;
            for path in stmt.query_map([], |r| r.get::<_, String>(0))? {
                if let Ok(path) = std::fs::canonicalize(path?) {
                    known.insert(path);
                }
            }
        }
    }
    sweep_library_files(state, &canonical_dir, &known)
}

fn sweep_library_files(state: &AppState, dir: &Path, known: &HashSet<PathBuf>) -> AppResult<usize> {
    let mut db = state.db.conn();
    let conn = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let previous = previous_library(state)?;
    // Check kept copies under the same lock as the final ownership check.
    let mut kept = HashSet::new();
    for db in std::iter::once(&*conn).chain(previous.as_ref()) {
        if db.table_exists(None, "sync_kept_files")? {
            let mut stmt = db.prepare("SELECT path FROM sync_kept_files")?;
            for path in stmt.query_map([], |r| r.get::<_, String>(0))? {
                let path = PathBuf::from(path?);
                kept.insert(std::fs::canonicalize(&path).unwrap_or(path));
            }
        }
    }
    let mut removed = 0;
    for entry in std::fs::read_dir(dir)?.flatten() {
        let p = entry.path();
        if p.is_file() && !known.contains(&p) && !kept.contains(&p) {
            // The snapshot is a fast path. Recheck both libraries under
            // the same guard as import, relink and restore before unlinking.
            let in_use = std::iter::once(&*conn).chain(previous.as_ref()).any(|db| path_in_library(db, &p).unwrap_or(true));
            if !in_use && std::fs::remove_file(&p).is_ok() {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod library_maintenance_tests {
    use super::*;
    use crate::commands::documents::{ImportOptions, import_one};
    use crate::database::Db;
    use crate::filesystem::paths::reserve_destination;
    use std::sync::{Arc, Barrier};

    #[test]
    fn maintenance_preserves_books_and_covers_when_the_safety_copy_is_unreadable() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open_in_memory().unwrap()),
            data_dir: dir.path().to_path_buf(),
            covers_dir: dir.path().join("covers"),
        };
        std::fs::create_dir(state.library_dir()).unwrap();
        std::fs::create_dir(&state.covers_dir).unwrap();
        let book = state.library_dir().join("book.txt");
        let cover = state.covers_dir.join("book.jpg");
        std::fs::write(&book, "book").unwrap();
        std::fs::write(&cover, "cover").unwrap();
        std::fs::write(state.data_dir.join(BEFORE_RESTORE), "damaged database").unwrap();

        assert!(remove_orphan_library_files(&state).is_err());
        assert!(remove_orphan_covers(&state).is_err());
        assert!(book.is_file());
        assert!(cover.is_file());
    }

    #[test]
    fn maintenance_rechecks_ownership_after_a_published_copy_registers() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open_in_memory().unwrap()),
            data_dir: dir.path().to_path_buf(),
            covers_dir: dir.path().join("covers"),
        };
        let library = state.library_dir();
        std::fs::create_dir_all(&library).unwrap();
        let candidate = library.join("book.txt");
        let known = HashSet::new(); // Snapshot taken before the import reserves a name.
        let started = Barrier::new(2);

        std::thread::scope(|scope| {
            let mut conn = state.db.conn();
            let dest = reserve_destination(&library, "book.txt", |_| false).unwrap();
            let sweep = scope.spawn(|| {
                started.wait();
                sweep_library_files(&state, &library, &known).unwrap()
            });
            started.wait();
            std::fs::write(dest.path(), "registered book").unwrap();
            import_one(&mut conn, &state.covers_dir, dest.path(), &ImportOptions { copy_to: None }).unwrap();
            dest.keep();
            drop(conn);
            assert_eq!(sweep.join().unwrap(), 0);
        });
        assert_eq!(std::fs::read_to_string(candidate).unwrap(), "registered book");
    }

    #[test]
    fn maintenance_keeps_files_when_a_library_path_lookup_fails() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open_in_memory().unwrap()),
            data_dir: dir.path().to_path_buf(),
            covers_dir: dir.path().join("covers"),
        };
        let library = state.library_dir();
        std::fs::create_dir_all(&library).unwrap();
        let candidate = library.join("book.txt");
        std::fs::write(&candidate, "copy").unwrap();
        state
            .db
            .conn()
            .execute(
                "INSERT INTO documents (id, path, hash, format, file_name, title, added_at, updated_at)
             VALUES ('book', ?1, 'hash', 'txt', 'book.txt', 'Book', 1, 1)",
                ["invalid\0path"],
            )
            .unwrap();

        assert_eq!(remove_orphan_library_files(&state).unwrap(), 0);
        assert!(candidate.is_file());
    }
}

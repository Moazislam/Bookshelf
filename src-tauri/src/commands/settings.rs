use crate::commands::documents::path_in_library;
use crate::database::migrations;
use crate::error::{AppError, AppResult, now_ms};
use crate::filesystem::external;
use crate::filesystem::paths::{is_document_cover, validate_export_path};
use crate::state::AppState;
use rusqlite::params;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> AppResult<HashMap<String, serde_json::Value>> {
    let conn = state.db.conn();
    let rows: Vec<(String, String)> = conn
        .prepare("SELECT key, value FROM settings")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    Ok(rows.into_iter().filter_map(|(k, v)| serde_json::from_str(&v).ok().map(|v| (k, v))).collect())
}

#[tauri::command]
pub fn set_setting(state: State<AppState>, key: String, value: serde_json::Value) -> AppResult<()> {
    if key.len() > 100 {
        return Err(AppError::Invalid("Setting key too long".into()));
    }
    if key == "library.folder" {
        if let Some(p) = value.as_str() {
            if !Path::new(p).is_absolute() {
                return Err(AppError::Invalid("Library folder must be an absolute path".into()));
            }
        }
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

fn write_backup(state: &AppState, dest: &Path) -> AppResult<u64> {
    let workspace = tempfile::tempdir_in(&state.data_dir)?;
    let snapshot = workspace.path().join("library.db");
    {
        let conn = state.db.conn();
        conn.execute("VACUUM INTO ?1", [snapshot.to_string_lossy()])?;
    }
    // Write beside the destination so a failed export preserves an existing backup.
    let mut file = tempfile::NamedTempFile::new_in(dest.parent().unwrap_or(Path::new(".")))?;
    let mut zip = zip::ZipWriter::new(std::io::BufWriter::new(file.as_file_mut()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    zip.start_file("library.db", opts)?;
    std::io::copy(&mut std::fs::File::open(&snapshot)?, &mut zip)?;
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for entry in std::fs::read_dir(&state.covers_dir).into_iter().flatten().flatten() {
        let p = entry.path();
        if entry.file_type()?.is_file() {
            zip.start_file(format!("covers/{}", entry.file_name().to_string_lossy()), stored)?;
            std::io::copy(&mut std::fs::File::open(&p)?, &mut zip)?;
        }
    }
    zip.start_file("manifest.json", opts)?;
    zip.write_all(
        serde_json::json!({ "app": "BookShelf", "schema": migrations::latest_version(), "createdAt": now_ms() })
            .to_string()
            .as_bytes(),
    )?;
    zip.finish()?.flush()?;
    file.as_file().sync_all()?;
    file.persist(dest).map_err(|e| e.error)?;
    Ok(std::fs::metadata(dest)?.len())
}

/// Restore a backup in place. The current database is first saved next to it
/// as `library.before-restore.db`, so a restore can always be undone manually.
#[tauri::command]
pub fn restore_backup(app: AppHandle, state: State<AppState>, path: String) -> AppResult<()> {
    if external::is_uri(&path) {
        let local = external::stage_input(&app, &path, &state.temp_dir(), false)?;
        let result = restore_from(&state, &local);
        let _ = std::fs::remove_file(&local);
        return result;
    }
    let src = validate_export_path(&path, &["zip"])?;
    restore_from(&state, &src)
}

fn restore_from(state: &AppState, src: &Path) -> AppResult<()> {
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(std::fs::File::open(src)?))?;
    let workspace = tempfile::tempdir_in(&state.data_dir)?;
    let staged = workspace.path().join("library.db");
    {
        let mut entry = zip
            .by_name("library.db")
            .map_err(|_| AppError::Invalid("This file is not a BookShelf backup".into()))?;
        let mut output = std::fs::File::create_new(&staged)?;
        std::io::copy(&mut entry, &mut output)?;
        output.sync_all()?;
    }
    // Migrate and validate the isolated copy before replacing any live data.
    let cover_names = {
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
        let mut exists = check.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        )?;
        while let Some(row) = columns.next()? {
            let columns = [row.get::<_, String>(0)?, row.get(1)?];
            if !exists.query_row(columns, |r| r.get::<_, bool>(0))? {
                return Err(AppError::Invalid("The backup is missing required library data".into()));
            }
        }
        if check.prepare("PRAGMA foreign_key_check")?.exists([])? {
            return Err(AppError::Invalid("The backup contains broken library references".into()));
        }
        restored_cover_names(&check)?
    };
    // Decompress and check every owned image before committing the library.
    std::fs::create_dir_all(&state.covers_dir)?;
    let mut images = Vec::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let name = entry.name()?.into_owned();
        if let Some(file) = name.strip_prefix("covers/")
            && cover_names.contains(file)
            && entry.is_file()
        {
            let dest = state.covers_dir.join(file);
            let mut tmp = tempfile::NamedTempFile::new_in(&state.covers_dir)?;
            std::io::copy(&mut entry, tmp.as_file_mut())?;
            images.push((tmp.into_temp_path(), dest));
        }
    }
    let mut conn = state.db.conn();
    let safety = tempfile::NamedTempFile::new_in(&state.data_dir)?.into_temp_path();
    conn.execute("VACUUM INTO ?1", [safety.to_string_lossy()])?;
    safety.persist(state.data_dir.join("library.before-restore.db")).map_err(|e| e.error)?;
    conn.restore(rusqlite::MAIN_DB, &staged, None::<fn(rusqlite::backup::Progress)>)?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    for (tmp, dest) in images {
        tmp.persist(dest).map_err(|e| e.error)?;
    }
    Ok(())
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
    fn backup_round_trip_preserves_reading_and_annotations() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState {
            db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()),
            data_dir: dir.path().to_owned(),
            covers_dir: dir.path().join("covers"),
        };
        fs::create_dir(&state.covers_dir).unwrap();
        state.db.conn().execute_batch(
            "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
             VALUES('book','book.txt','hash','txt','book.txt','كتاب',1,1);
             INSERT INTO reading_positions VALUES('book','c42',0.5,1);
             INSERT INTO highlights(id,document_id,locator,anchor,text,created_at,updated_at)
             VALUES('mark','book','c42','{}','فصل',1,1);
             INSERT INTO notes(id,document_id,highlight_id,body,created_at,updated_at)
             VALUES('note','book','mark','chapter',1,1);",
        ).unwrap();
        let archive = dir.path().join("backup.zip");
        assert!(write_backup(&state, &archive).unwrap() > 0);
        state.db.conn().execute_batch("DELETE FROM notes; DELETE FROM documents;").unwrap();
        restore_from(&state, &archive).unwrap();
        let conn = state.db.conn();
        let result: String = conn.query_row(
            "SELECT d.title || p.locator || h.text || n.body FROM documents d
             JOIN reading_positions p ON d.id=p.document_id JOIN highlights h ON h.document_id=d.id
             JOIN notes n ON n.highlight_id=h.id", [], |row| row.get(0),
        ).unwrap();
        assert_eq!(result, "كتابc42فصلchapter");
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
        let state = AppState {
            db: Arc::new(Db::open(&dir.path().join("live.db")).unwrap()),
            data_dir: dir.path().to_owned(),
            covers_dir,
        };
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
    let known: std::collections::HashSet<String> = conn
        .prepare("SELECT cover_path FROM documents WHERE cover_path IS NOT NULL")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    drop(conn);
    let mut removed = 0;
    for entry in std::fs::read_dir(&state.covers_dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !known.contains(&name) && std::fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    let orphan_files_removed = remove_orphan_library_files(&state)?;
    Ok(MaintenanceReport { integrity, size_before: before, size_after: size(), orphan_covers_removed: removed, orphan_files_removed })
}

/// Delete stored copies in the app's own library folder (used on mobile) that no
/// document points to any more, e.g. leftovers from an interrupted import.
/// Only that folder is touched; files elsewhere are never deleted.
pub(crate) fn remove_orphan_library_files(state: &AppState) -> AppResult<usize> {
    let dir = state.library_dir();
    let Ok(canonical_dir) = std::fs::canonicalize(&dir) else { return Ok(0) };
    let known = {
        let conn = state.db.conn();
        let paths: Vec<String> = conn.prepare("SELECT path FROM documents")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
        paths.into_iter().filter_map(|p| std::fs::canonicalize(p).ok()).collect()
    };
    sweep_library_files(state, &canonical_dir, &known)
}

fn sweep_library_files(state: &AppState, dir: &Path, known: &HashSet<PathBuf>) -> AppResult<usize> {
    let mut removed = 0;
    for entry in std::fs::read_dir(dir)?.flatten() {
        let p = entry.path();
        if p.is_file() && !known.contains(&p) {
            // The snapshot is a fast path for known files. Hold the same guard
            // as import and relink while rechecking and unlinking candidates.
            let conn = state.db.conn();
            if !path_in_library(&conn, &p).unwrap_or(true) && std::fs::remove_file(&p).is_ok() {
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
        state.db.conn().execute(
            "INSERT INTO documents (id, path, hash, format, file_name, title, added_at, updated_at)
             VALUES ('book', ?1, 'hash', 'txt', 'book.txt', 'Book', 1, 1)",
            ["invalid\0path"],
        ).unwrap();

        assert_eq!(remove_orphan_library_files(&state).unwrap(), 0);
        assert!(candidate.is_file());
    }
}

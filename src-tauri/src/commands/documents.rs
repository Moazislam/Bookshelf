pub(crate) mod remote;
use crate::document_processing::{self as dp, Format, cover, hash};
use crate::error::{AppError, AppResult, new_id, now_ms};
use crate::filesystem::{external, paths};
use crate::models::{Document, DocumentPatch, OcrLine, TextChunk};
use crate::state::AppState;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};

pub const DOC_SELECT: &str = "SELECT d.id, d.path, d.format, d.file_name, d.title, d.author, d.description,
    d.publisher, d.published, d.language, d.file_size, d.page_count, d.cover_path, d.status, d.favorite,
    d.progress, d.added_at, d.opened_at, d.updated_at, d.missing, d.metadata_ready, d.text_indexed,
    (SELECT group_concat(tag_id) FROM document_tags WHERE document_id = d.id),
    (SELECT group_concat(collection_id) FROM document_collections WHERE document_id = d.id),
    (SELECT count(*) FROM highlights WHERE document_id = d.id),
    (SELECT count(*) FROM notes WHERE document_id = d.id),
    d.text_source, d.hash, d.remote_only
    FROM documents d";

fn split_ids(s: Option<String>) -> Vec<String> {
    s.map(|v| v.split(',').filter(|x| !x.is_empty()).map(String::from).collect()).unwrap_or_default()
}

pub fn row_to_document(r: &Row) -> rusqlite::Result<Document> {
    let id: String = r.get(0)?;
    let has_cover = r.get::<_, Option<String>>(12)?.is_some_and(|name| paths::is_document_cover(&id, &name));
    Ok(Document {
        id,
        path: r.get(1)?,
        format: r.get(2)?,
        file_name: r.get(3)?,
        title: r.get(4)?,
        author: r.get(5)?,
        description: r.get(6)?,
        publisher: r.get(7)?,
        published: r.get(8)?,
        language: r.get(9)?,
        file_size: r.get(10)?,
        page_count: r.get(11)?,
        has_cover,
        status: r.get(13)?,
        favorite: r.get::<_, i64>(14)? != 0,
        progress: r.get(15)?,
        added_at: r.get(16)?,
        opened_at: r.get(17)?,
        updated_at: r.get(18)?,
        missing: r.get::<_, i64>(19)? != 0,
        metadata_ready: r.get::<_, i64>(20)? != 0,
        text_indexed: r.get::<_, i64>(21)? != 0,
        tag_ids: split_ids(r.get(22)?),
        collection_ids: split_ids(r.get(23)?),
        highlight_count: r.get(24)?,
        note_count: r.get(25)?,
        text_source: r.get(26)?,
        content_hash: r.get(27)?,
        remote_only: r.get(28)?,
    })
}

pub fn get_doc(conn: &Connection, id: &str) -> AppResult<Document> {
    conn.query_row(&format!("{DOC_SELECT} WHERE d.id = ?1"), [id], row_to_document)
        .optional()?
        .ok_or_else(|| AppError::NotFound("Document not found".into()))
}

pub(crate) fn require_document_hash(conn: &Connection, id: &str, content_hash: &str) -> AppResult<()> {
    let current: bool =
        conn.query_row("SELECT EXISTS (SELECT 1 FROM documents WHERE id = ?1 AND hash = ?2)", params![id, content_hash], |r| r.get(0))?;
    if !current {
        return Err(AppError::Invalid("The document file changed during processing".into()));
    }
    Ok(())
}

#[derive(Serialize)]
pub struct LibrarySnapshot {
    documents: Vec<Document>,
    collections: Vec<crate::models::Collection>,
    tags: Vec<crate::models::Tag>,
}

// Initial loads use one IPC response. Keep SQLite work off the WebView thread.
#[tauri::command(async)]
pub fn load_library(state: State<AppState>) -> AppResult<LibrarySnapshot> {
    Ok(LibrarySnapshot {
        documents: list_documents(state.clone())?,
        collections: super::collections::list_collections(state.clone())?,
        tags: super::collections::list_tags(state)?,
    })
}

#[tauri::command]
pub fn list_documents(state: State<AppState>) -> AppResult<Vec<Document>> {
    let conn = state.db.conn();
    let mut stmt = conn.prepare(&format!("{DOC_SELECT} ORDER BY d.added_at DESC"))?;
    let docs = stmt.query_map([], row_to_document)?.collect::<Result<Vec<_>, _>>()?;
    Ok(docs)
}

#[tauri::command]
pub fn get_document(state: State<AppState>, id: String) -> AppResult<Document> {
    get_doc(&state.db.conn(), &id)
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub job_id: String,
    pub index: usize,
    pub total: usize,
    pub file_name: String,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportIssue {
    pub file_name: String,
    pub path: String,
    pub message: String,
    pub existing_id: Option<String>,
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub job_id: String,
    pub imported: Vec<String>,
    pub relinked: Vec<String>,
    pub duplicates: Vec<ImportIssue>,
    pub errors: Vec<ImportIssue>,
    /// Imported, but with something worth telling the user (e.g. a corrupt cover image).
    pub warnings: Vec<ImportIssue>,
    /// PDFs that still need metadata/text extraction in the frontend.
    pub pdf_pending: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportJob {
    pub job_id: String,
    pub total: usize,
}

pub enum ImportOutcome {
    Imported { id: String, pdf_pending: bool, warning: Option<String> },
    Relinked(String),
    Duplicate(String),
}

pub struct ImportOptions {
    pub copy_to: Option<PathBuf>,
}

fn reserve_library_destination(conn: &Connection, dir: &Path, name: &str) -> AppResult<paths::ReservedDestination> {
    std::fs::create_dir_all(dir)?;
    let directory = file_identity(dir)?;
    let stored = conn
        .prepare("SELECT path FROM documents")?
        .query_map([], |r| r.get::<_, String>(0).map(PathBuf::from))?
        .collect::<Result<Vec<_>, _>>()?;
    // Missing documents still own their paths. Resolve the parent so a missing
    // file can be recognised even when the library directory has an alias.
    let is_taken = |candidate: &Path| {
        stored.iter().any(|path| {
            #[cfg(windows)]
            let same_name = path
                .file_name()
                .zip(candidate.file_name())
                .is_some_and(|(stored, candidate)| stored.to_string_lossy().to_lowercase() == candidate.to_string_lossy().to_lowercase());
            #[cfg(not(windows))]
            let same_name = path.file_name() == candidate.file_name();

            same_name
                && path.parent().is_some_and(|parent| {
                    parent == dir
                        || directory.as_ref().is_some_and(|directory| file_identity(parent).ok().flatten().as_ref() == Some(directory))
                })
        })
    };
    Ok(paths::reserve_destination(dir, name, is_taken)?)
}

// Publish under the database guard, which stays held through registration.
// Orphan maintenance uses the same guard to check ownership and unlink files.
fn publish_library_input(conn: &Connection, dir: &Path, staged: external::StagedInput) -> AppResult<paths::ReservedDestination> {
    let dest = reserve_library_destination(conn, dir, &staged.name)?;
    staged.move_to(dest.path())?;
    Ok(dest)
}

pub fn import_one(conn: &mut Connection, covers_dir: &Path, raw: &Path, opts: &ImportOptions) -> AppResult<ImportOutcome> {
    let (path, format) = paths::validate_document_path(&raw.to_string_lossy())?;
    let digest = hash::file_hash(&path)?;

    let existing: Option<(String, String, bool)> = conn
        .query_row("SELECT id, path, remote_only FROM documents WHERE hash = ?1", [&digest], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let (relink, remote) = match existing {
        Some((id, _, true)) => (None, Some(id)),
        Some((id, old_path, false)) if Path::new(&old_path).is_file() => return Ok(ImportOutcome::Duplicate(id)),
        Some((id, _, false)) => (Some(id), None),
        None => (None, None),
    };

    // Optional "managed library" mode: copy the file into the library folder first.
    let copy = match &opts.copy_to {
        Some(dir) if !path.starts_with(dir) => {
            let dest = reserve_library_destination(conn, dir, &paths::file_name(&path))?;
            std::fs::copy(&path, dest.path())?;
            Some(dest)
        }
        _ => None,
    };
    let path = copy.as_ref().map_or(path.as_path(), paths::ReservedDestination::path);

    // A missing book retains its ID and annotations, but the chosen copy
    // policy must still apply before the new path is registered.
    if let Some(id) = relink {
        conn.execute(
            "UPDATE documents SET path = ?1, missing = 0, sync_hash = NULL, updated_at = ?2 WHERE id = ?3",
            params![path.to_string_lossy(), now_ms(), id],
        )?;
        if let Some(copy) = copy {
            copy.keep();
        }
        return Ok(ImportOutcome::Relinked(id));
    }

    let meta = std::fs::metadata(path)?;
    let extracted = dp::extract(path, format)?;
    let id = remote.clone().unwrap_or_else(new_id);
    let now = now_ms();
    // A broken cover must not fail the import, but it should not vanish silently either.
    let (cover_file, warning) = match &extracted.cover {
        Some(bytes) => match cover::save_cover(bytes, covers_dir, &id) {
            Ok(p) => (p.file_name().map(|n| n.to_string_lossy().into_owned()), None),
            Err(e) => (None, Some(format!("Cover image could not be processed: {e}"))),
        },
        None => (None, None),
    };
    let title = extracted.title.clone().unwrap_or_else(|| paths::file_stem_title(path));
    let pdf_pending = format == Format::Pdf;

    let mut tx = conn.transaction()?;
    if remote.is_some() {
        crate::sync::with_mode(&mut tx, "derived", |db| {
            remote::attach(db, &id, path, meta.len(), extracted.page_count, cover_file, pdf_pending)
        })?;
    } else {
        tx.execute(
            "INSERT INTO documents (id, path, hash, format, file_name, title, author, description, publisher,
            published, language, file_size, page_count, cover_path, added_at, updated_at, metadata_ready, text_indexed)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15, ?16, ?16)",
            params![
                id,
                path.to_string_lossy(),
                digest,
                format.as_str(),
                paths::file_name(path),
                title,
                extracted.author,
                extracted.description,
                extracted.publisher,
                extracted.published,
                extracted.language,
                meta.len() as i64,
                extracted.page_count,
                cover_file,
                now,
                (!pdf_pending) as i64,
            ],
        )?;
    }
    if !pdf_pending {
        store_imported_text(&tx, &id, &extracted.chunks)?;
    }
    tx.commit()?;
    if let Some(dest) = copy {
        dest.keep();
    }
    Ok(ImportOutcome::Imported { id, pdf_pending, warning })
}

fn store_imported_text(conn: &Connection, id: &str, chunks: &[dp::Chunk]) -> AppResult<()> {
    let mut stmt = conn.prepare("INSERT INTO doc_text (document_id, locator, label, text) VALUES (?1, ?2, ?3, ?4)")?;
    for chunk in chunks {
        stmt.execute(params![id, chunk.locator, chunk.label, chunk.text])?;
    }
    set_text_source(conn, id, None)
}

#[cfg(unix)]
type FileIdentity = (u64, u64);
#[cfg(not(unix))]
type FileIdentity = PathBuf;

fn file_identity(path: &Path) -> std::io::Result<Option<FileIdentity>> {
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(path).map(|meta| (meta.dev(), meta.ino()))
    };
    #[cfg(not(unix))]
    let identity = std::fs::canonicalize(path);

    match identity {
        Ok(identity) => Ok(Some(identity)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// True when any document row points at the same file, including through a
/// link or an alternate spelling. Propagate errors so cleanup can keep the file.
pub fn path_in_library(conn: &Connection, file: &Path) -> AppResult<bool> {
    let Some(target) = file_identity(file)? else {
        return Ok(false);
    };
    let mut stmt = conn.prepare("SELECT path FROM documents")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    for path in rows {
        if file_identity(Path::new(&path?))?.as_ref() == Some(&target) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn read_setting(conn: &Connection, key: &str) -> Option<serde_json::Value> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

#[tauri::command]
pub fn import_paths(
    app: AppHandle,
    state: State<AppState>,
    paths: Vec<String>,
    collection_id: Option<String>,
    copy_on_import: Option<bool>,
) -> AppResult<ImportJob> {
    // Picked files can be plain paths (desktop) or content:// URIs (Android).
    enum Source {
        Path(PathBuf),
        Uri(String),
    }
    let (uris, plain): (Vec<String>, Vec<String>) = paths.into_iter().partition(|p| external::is_uri(p));
    let mut files: Vec<Source> = paths::expand_import_paths(&plain).into_iter().map(Source::Path).collect();
    files.extend(uris.into_iter().map(Source::Uri));

    let job_id = new_id();
    let total = files.len();
    let db = state.db.clone();
    let covers_dir = state.covers_dir.clone();
    let library_dir = state.library_dir();
    let temp_dir = state.temp_dir();
    let log_dir = state.data_dir.clone();
    let job = job_id.clone();

    let opts = if cfg!(mobile) {
        // Mobile apps can only rely on files inside their own storage.
        ImportOptions { copy_to: Some(library_dir.clone()) }
    } else {
        let conn = db.conn();
        let copy = copy_on_import.unwrap_or_else(|| read_setting(&conn, "library.copyOnImport").and_then(|v| v.as_bool()).unwrap_or(false));
        let folder = read_setting(&conn, "library.folder").and_then(|v| v.as_str().map(PathBuf::from));
        ImportOptions { copy_to: if copy { folder.or(Some(library_dir.clone())) } else { None } }
    };

    std::thread::spawn(move || {
        let mut report = ImportReport { job_id: job.clone(), ..Default::default() };
        for (index, source) in files.iter().enumerate() {
            let (file_name, shown_path) = match source {
                Source::Path(p) => (paths::file_name(p), p.to_string_lossy().into_owned()),
                Source::Uri(u) => (external::picked_file_name(&app, u), u.clone()),
            };
            let _ = app.emit("import-progress", ImportProgress { job_id: job.clone(), index, total, file_name: file_name.clone() });
            let issue = |message: String, existing_id: Option<String>| ImportIssue {
                file_name: file_name.clone(),
                path: shown_path.clone(),
                message,
                existing_id,
            };
            let result = match source {
                Source::Path(p) => import_one(&mut db.conn(), &covers_dir, p, &opts),
                Source::Uri(uri) => (|| {
                    let staged = external::copy_input(&app, uri, &temp_dir, true)?;
                    let mut conn = db.conn();
                    let dest = publish_library_input(&conn, &library_dir, staged)?;
                    let result = import_one(&mut conn, &covers_dir, dest.path(), &ImportOptions { copy_to: None });
                    if matches!(result, Ok(ImportOutcome::Imported { .. } | ImportOutcome::Relinked(_)))
                        || path_in_library(&conn, dest.path()).unwrap_or(true)
                    {
                        dest.keep();
                    }
                    result
                })(),
            };
            match result {
                Ok(ImportOutcome::Imported { id, pdf_pending, warning }) => {
                    if pdf_pending {
                        report.pdf_pending.push(id.clone());
                    }
                    if let Some(message) = warning {
                        report.warnings.push(issue(message, Some(id.clone())));
                    }
                    report.imported.push(id);
                }
                Ok(ImportOutcome::Relinked(id)) => report.relinked.push(id),
                Ok(ImportOutcome::Duplicate(id)) => report.duplicates.push(issue("Already in your library".into(), Some(id))),
                Err(e) => {
                    let _ = crate::diagnostics::append(&log_dir, &format!("import {file_name}: {e}"));
                    report.errors.push(issue(e.to_string(), None));
                }
            }
        }
        if let Some(cid) = collection_id {
            let conn = db.conn();
            for id in report.imported.iter().chain(report.relinked.iter()) {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO document_collections (document_id, collection_id, added_at) VALUES (?1, ?2, ?3)",
                    params![id, cid, now_ms()],
                );
            }
        }
        let _ = app.emit("import-complete", report);
    });

    Ok(ImportJob { job_id, total })
}

#[cfg(test)]
mod managed_import_tests {
    use super::*;
    use crate::database::Db;

    #[test]
    fn managed_import_skips_paths_owned_by_missing_documents() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("book.txt");
        let library = dir.path().join("library");
        let options = ImportOptions { copy_to: Some(library.clone()) };
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.conn();

        std::fs::write(&source, "first book").unwrap();
        let ImportOutcome::Imported { id: first, .. } = import_one(&mut conn, dir.path(), &source, &options).unwrap() else {
            panic!("expected the first book to import");
        };
        let missing = library.join("book.txt");
        std::fs::remove_file(&missing).unwrap();
        conn.execute("UPDATE documents SET missing = 1 WHERE id = ?1", [&first]).unwrap();

        std::fs::write(&source, "second book").unwrap();
        let ImportOutcome::Imported { id: second, .. } = import_one(&mut conn, dir.path(), &source, &options).unwrap() else {
            panic!("expected the second book to import");
        };
        assert!(!missing.exists());
        assert!(get_doc(&conn, &first).unwrap().missing);
        let copy = get_doc(&conn, &second).unwrap();
        assert_eq!(copy.file_name, "book (1).txt");
        assert_eq!(std::fs::read_to_string(copy.path).unwrap(), "second book");
    }

    #[test]
    fn managed_reimport_keeps_a_private_copy_after_the_source_is_moved() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("book.txt");
        let library = dir.path().join("library");
        let options = ImportOptions { copy_to: Some(library.clone()) };
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.conn();
        std::fs::write(&source, "first book").unwrap();
        let ImportOutcome::Imported { id, .. } = import_one(&mut conn, dir.path(), &source, &options).unwrap() else { panic!() };
        std::fs::rename(library.join("book.txt"), dir.path().join("previous.txt")).unwrap();
        conn.execute("UPDATE documents SET missing=1 WHERE id=?1", [&id]).unwrap();
        assert!(matches!(import_one(&mut conn, dir.path(), &source, &options).unwrap(), ImportOutcome::Relinked(key) if key == id));
        std::fs::rename(&source, dir.path().join("moved.txt")).unwrap();
        let saved = get_doc(&conn, &id).unwrap();
        assert!(!saved.missing);
        assert!(Path::new(&saved.path).starts_with(&library));
        assert_eq!(std::fs::read_to_string(saved.path).unwrap(), "first book");
        assert_eq!(std::fs::read_dir(&library).unwrap().count(), 1);
    }

    #[test]
    fn managed_import_removes_copies_after_extraction_and_transaction_errors() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("library");
        let options = ImportOptions { copy_to: Some(library.clone()) };
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.conn();

        let invalid_epub = dir.path().join("book.epub");
        std::fs::write(&invalid_epub, "not an EPUB archive").unwrap();
        assert!(matches!(import_one(&mut conn, dir.path(), &invalid_epub, &options), Err(AppError::Zip(_))));
        assert_eq!(std::fs::read_dir(&library).unwrap().count(), 0);
        assert!(invalid_epub.is_file());

        let book = dir.path().join("book.txt");
        std::fs::write(&book, "a valid book").unwrap();
        conn.execute_batch("CREATE TRIGGER fail_import BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'test failure'); END;")
            .unwrap();
        #[cfg(windows)]
        let original_permissions = {
            let original = std::fs::metadata(&book).unwrap().permissions();
            let mut read_only = original.clone();
            read_only.set_readonly(true);
            std::fs::set_permissions(&book, read_only).unwrap();
            original
        };
        let result = import_one(&mut conn, dir.path(), &book, &options);
        #[cfg(windows)]
        std::fs::set_permissions(&book, original_permissions).unwrap();

        assert!(matches!(result, Err(AppError::Db(_))));
        assert_eq!(std::fs::read_dir(&library).unwrap().count(), 0);
        assert_eq!(std::fs::read_to_string(&book).unwrap(), "a valid book");
    }

    #[cfg(unix)]
    #[test]
    fn path_in_library_recognises_hard_links_with_different_names() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("book.txt");
        let alias = dir.path().join("renamed.txt");
        std::fs::write(&source, "book contents").unwrap();
        std::fs::hard_link(&source, &alias).unwrap();
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.conn();
        import_one(&mut conn, dir.path(), &source, &ImportOptions { copy_to: None }).unwrap();

        assert!(path_in_library(&conn, &alias).unwrap());
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfMeta {
    pub title: Option<String>,
    pub author: Option<String>,
    pub description: Option<String>,
    pub published: Option<String>,
    pub page_count: i64,
}

/// Called by the frontend after pdf.js has parsed an imported or relinked PDF.
#[tauri::command]
pub fn finalize_pdf_import(
    state: State<AppState>,
    id: String,
    content_hash: String,
    meta: PdfMeta,
    cover_jpeg: Option<Vec<u8>>,
) -> AppResult<Document> {
    let conn = state.db.conn();
    finalize_pdf_import_inner(&conn, &state.covers_dir, &id, &content_hash, meta, cover_jpeg.as_deref())
}

pub(crate) fn finalize_pdf_import_inner(
    conn: &Connection,
    covers_dir: &Path,
    id: &str,
    content_hash: &str,
    meta: PdfMeta,
    cover_jpeg: Option<&[u8]>,
) -> AppResult<Document> {
    require_document_hash(conn, id, content_hash)?;
    let (title, file_name, cover_path): (String, String, Option<String>) =
        conn.query_row("SELECT title, file_name, cover_path FROM documents WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    // Only replace the title if the user has not edited it (it still equals the filename-derived title).
    let auto_title = paths::file_stem_title(Path::new(&file_name));
    let new_title = match dp::clean_meta(meta.title) {
        Some(t)
            if title == auto_title
                && t.len() > 2
                && !t.to_ascii_lowercase().starts_with("untitled")
                && !t.to_ascii_lowercase().ends_with(".doc") =>
        {
            t
        }
        _ => title,
    };
    // Generated and manually selected covers share a file name. Keep any existing cover.
    let has_cover = cover_path.as_deref().and_then(|name| paths::cover_file(covers_dir, id, name)).is_some();
    let cover_file = cover_jpeg
        .filter(|_| !has_cover)
        .and_then(|bytes| cover::save_cover(bytes, covers_dir, id).ok())
        .and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned()));
    let mut tx = conn.unchecked_transaction()?;
    crate::sync::with_mode(&mut tx, "derived", |conn| {
        // The synced values include empty and default-clock fields. Even a
        // filename-derived title must survive delayed or repeated finalization.
        if conn
            .prepare("SELECT 1 FROM document_cache WHERE document_id=?1 AND key='sync.pdf' AND value=?2")?
            .exists(params![id, content_hash])?
        {
            conn.execute(
                "UPDATE documents SET page_count=?1,cover_path=coalesce(?2,cover_path),metadata_ready=1 WHERE id=?3 AND hash=?4",
                params![meta.page_count, cover_file, id, content_hash],
            )?;
            return Ok(());
        }
        // A user may have deliberately cleared a field or restored the filename as the title.
        conn.execute(
            "WITH edited AS (
                SELECT field FROM sync_clock WHERE tbl = 'documents' AND key = (SELECT sync_key FROM documents WHERE id = ?8) AND clock > 1
             )
             UPDATE documents SET
                title = CASE WHEN 'title' IN edited THEN title ELSE ?1 END,
                author = CASE WHEN 'author' IN edited THEN author ELSE coalesce(author, ?2) END,
                description = CASE WHEN 'description' IN edited THEN description ELSE coalesce(description, ?3) END,
                published = CASE WHEN 'published' IN edited THEN published ELSE coalesce(published, ?4) END,
                page_count = ?5, cover_path = coalesce(?6, cover_path), metadata_ready = 1, updated_at = ?7 WHERE id = ?8",
            params![
                new_title,
                dp::clean_meta(meta.author),
                dp::clean_meta(meta.description),
                dp::clean_meta(meta.published),
                meta.page_count,
                cover_file,
                now_ms(),
                id
            ],
        )?;
        Ok(())
    })?;
    tx.commit()?;
    get_doc(conn, id)
}

/// Records where the indexed text came from. `ocr` marks recognised text;
/// otherwise it is 'native' when any text was stored and 'none' when the
/// document had no text at all (a scanned PDF or a comic, which OCR can fix).
pub fn set_text_source(conn: &Connection, id: &str, ocr: Option<bool>) -> AppResult<()> {
    conn.execute(
        "UPDATE documents SET text_source = CASE
            WHEN NOT EXISTS (SELECT 1 FROM doc_text t WHERE t.document_id = ?1) THEN 'none'
            WHEN ?2 THEN 'ocr' ELSE 'native' END
         WHERE id = ?1",
        params![id, ocr.unwrap_or(false)],
    )?;
    conn.execute(
        "DELETE FROM ocr_lines WHERE document_id = ?1
         AND (SELECT text_source FROM documents WHERE id = ?1) IN ('native', 'none')",
        [id],
    )?;
    Ok(())
}

pub(crate) const OCR_PROGRESS_KEY: &str = "ocr.progress";

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrBatch {
    pub(crate) page_total: u32,
    pub(crate) next: u32,
    pub(crate) found: u32,
    pub(crate) langs: Vec<String>,
}

/// Store extracted text for full-text search. OCR batches also track resume progress.
#[tauri::command]
pub fn index_document_text(
    state: State<AppState>,
    id: String,
    content_hash: String,
    chunks: Vec<TextChunk>,
    reset: bool,
    done: bool,
    ocr: Option<OcrBatch>,
) -> AppResult<()> {
    index_document_text_inner(&mut state.db.conn(), &id, &content_hash, &chunks, reset, done, ocr)
}

fn clear_document_text(conn: &Connection, id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM doc_text WHERE document_id = ?1", [id])?;
    conn.execute("DELETE FROM ocr_lines WHERE document_id = ?1", [id])?;
    Ok(())
}

pub(crate) fn index_document_text_inner(
    conn: &mut Connection,
    id: &str,
    content_hash: &str,
    chunks: &[TextChunk],
    reset: bool,
    done: bool,
    ocr: Option<OcrBatch>,
) -> AppResult<()> {
    let tx = conn.transaction()?;
    require_document_hash(&tx, id, content_hash)?;
    if reset {
        clear_document_text(&tx, id)?;
    } else if ocr.is_some() && !chunks.is_empty() {
        // OCR replaces text page by page, so a re-run that stops part way keeps
        // the old text of every page it has not reached yet. Pages that came
        // back empty are sent too, so their old text is dropped here as well.
        let pages: std::collections::HashSet<&str> = chunks.iter().map(|c| c.locator.as_str()).collect();
        let rows: Vec<(i64, String)> = tx
            .prepare("SELECT rowid, locator FROM doc_text WHERE document_id = ?1")?
            .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        for (rowid, _) in rows.iter().filter(|(_, locator)| pages.contains(locator.as_str())) {
            tx.execute("DELETE FROM doc_text WHERE rowid = ?1", [rowid])?;
        }
    }
    {
        let mut stmt = tx.prepare("INSERT INTO doc_text (document_id, locator, label, text) VALUES (?1, ?2, ?3, ?4)")?;
        for c in chunks.iter().filter(|c| !c.text.trim().is_empty()) {
            stmt.execute(params![id, c.locator, c.label, c.text])?;
        }
    }
    if let Some(batch) = &ocr {
        store_ocr_lines(&tx, id, chunks)?;
        if done {
            tx.execute("DELETE FROM doc_text WHERE document_id = ?1 AND CAST(locator AS INTEGER) > ?2", params![id, batch.page_total])?;
            tx.execute("DELETE FROM ocr_lines WHERE document_id = ?1 AND page > ?2", params![id, batch.page_total])?;
            tx.execute("DELETE FROM document_cache WHERE document_id = ?1 AND key = ?2", params![id, OCR_PROGRESS_KEY])?;
        } else {
            let checkpoint = serde_json::json!({
                "contentHash": content_hash,
                "next": batch.next,
                "found": batch.found,
                "langs": batch.langs,
                "pageTotal": batch.page_total,
            });
            tx.execute(
                "INSERT INTO document_cache (document_id, key, value) VALUES (?1, ?2, ?3)
                 ON CONFLICT(document_id, key) DO UPDATE SET value = excluded.value",
                params![id, OCR_PROGRESS_KEY, checkpoint.to_string()],
            )?;
        }
    }
    if done {
        tx.execute("UPDATE documents SET text_indexed = 1 WHERE id = ?1", [id])?;
        set_text_source(&tx, id, Some(ocr.is_some()))?;
    }
    tx.commit()?;
    Ok(())
}

const MAX_OCR_LINES: usize = 2_000;
const MAX_OCR_LINE_BYTES: usize = 1_024;

fn validated_ocr_line(line: &OcrLine) -> Option<OcrLine> {
    let text = line.text.trim();
    if text.is_empty() || ![line.x, line.y, line.w, line.h].iter().all(|v| v.is_finite()) {
        return None;
    }
    let x = line.x.clamp(0.0, 1.0);
    let y = line.y.clamp(0.0, 1.0);
    let w = (line.x + line.w).clamp(0.0, 1.0) - x;
    let h = (line.y + line.h).clamp(0.0, 1.0) - y;
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let mut end = text.len().min(MAX_OCR_LINE_BYTES);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let conf = if line.conf.is_finite() { line.conf.clamp(0.0, 1.0) } else { 0.0 };
    Some(OcrLine { x, y, w, h, text: text[..end].trim_end().into(), conf })
}

fn store_ocr_lines(conn: &Connection, id: &str, chunks: &[TextChunk]) -> AppResult<()> {
    let mut upsert = conn.prepare(
        "INSERT INTO ocr_lines (document_id, page, lines) VALUES (?1, ?2, ?3)
         ON CONFLICT (document_id, page) DO UPDATE SET lines = excluded.lines",
    )?;
    let mut clear = conn.prepare("DELETE FROM ocr_lines WHERE document_id = ?1 AND page = ?2")?;
    for chunk in chunks {
        let Ok(page) = chunk.locator.parse::<u32>() else { continue };
        if page == 0 {
            continue;
        }
        let lines: Vec<_> = chunk
            .lines
            .as_deref()
            .filter(|_| !chunk.text.trim().is_empty())
            .unwrap_or_default()
            .iter()
            .filter_map(validated_ocr_line)
            .take(MAX_OCR_LINES)
            .collect();
        if lines.is_empty() {
            clear.execute(params![id, page])?;
        } else {
            upsert.execute(params![id, page, serde_json::to_string(&lines)?])?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_ocr_lines(state: State<AppState>, id: String, page: Option<u32>) -> AppResult<Vec<OcrLine>> {
    get_ocr_lines_inner(&state.db.conn(), &id, page)
}

pub fn get_ocr_lines_inner(conn: &Connection, id: &str, page: Option<u32>) -> AppResult<Vec<OcrLine>> {
    let lines: Option<String> = match page {
        Some(page) => conn.query_row("SELECT lines FROM ocr_lines WHERE document_id = ?1 AND page = ?2", params![id, page], |r| r.get(0)),
        // The OCR dialog checks whether any previously recognised page has boxes.
        None => conn.query_row("SELECT lines FROM ocr_lines WHERE document_id = ?1 ORDER BY page LIMIT 1", [id], |r| r.get(0)),
    }
    .optional()?;
    Ok(lines.map(|json| serde_json::from_str(&json)).transpose()?.unwrap_or_default())
}

#[tauri::command]
pub fn get_indexed_pdf_text(state: State<AppState>, id: String) -> AppResult<Vec<(String, String)>> {
    get_indexed_pdf_text_inner(&state.db.conn(), &id)
}

pub fn get_indexed_pdf_text_inner(conn: &Connection, id: &str) -> AppResult<Vec<(String, String)>> {
    // The FTS table has no index on document_id. Read the boxless pages in one pass.
    let mut stmt = conn.prepare(
        "SELECT t.locator, t.text FROM doc_text t WHERE t.document_id = ?1
         AND NOT EXISTS (SELECT 1 FROM ocr_lines o
             WHERE o.document_id = ?1 AND o.page = CAST(t.locator AS INTEGER))",
    )?;
    let pages = stmt.query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<Result<_, _>>()?;
    Ok(pages)
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

const STATUSES: &[&str] = &["unread", "reading", "completed", "on_hold", "abandoned"];

#[tauri::command]
pub fn update_documents(state: State<AppState>, ids: Vec<String>, patch: DocumentPatch) -> AppResult<Vec<Document>> {
    if let Some(s) = &patch.status
        && !STATUSES.contains(&s.as_str())
    {
        return Err(AppError::Invalid(format!("Unknown status {s}")));
    }
    if let Some(t) = &patch.title
        && t.trim().is_empty()
    {
        return Err(AppError::Invalid("Title cannot be empty".into()));
    }
    let mut conn = state.db.conn();
    let tx = conn.transaction()?;
    let now = now_ms();
    let opt = |v: &Option<String>| v.as_ref().map(|s| s.trim().to_string()).map(|s| if s.is_empty() { None } else { Some(s) });
    for id in &ids {
        if let Some(t) = &patch.title {
            tx.execute("UPDATE documents SET title = ?1 WHERE id = ?2", params![t.trim(), id])?;
        }
        for (col, val) in [
            ("author", opt(&patch.author)),
            ("description", opt(&patch.description)),
            ("publisher", opt(&patch.publisher)),
            ("published", opt(&patch.published)),
            ("language", opt(&patch.language)),
        ] {
            if let Some(v) = val {
                tx.execute(&format!("UPDATE documents SET {col} = ?1 WHERE id = ?2"), params![v, id])?;
            }
        }
        if let Some(s) = &patch.status {
            tx.execute("UPDATE documents SET status = ?1 WHERE id = ?2", params![s, id])?;
            if s == "completed" {
                tx.execute("UPDATE documents SET progress = 1 WHERE id = ?1", [id])?;
            }
        }
        if let Some(f) = patch.favorite {
            tx.execute("UPDATE documents SET favorite = ?1 WHERE id = ?2", params![f as i64, id])?;
        }
        tx.execute("UPDATE documents SET updated_at = ?1 WHERE id = ?2", params![now, id])?;
    }
    tx.commit()?;
    ids.iter().map(|id| get_doc(&conn, id)).collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveReport {
    pub removed: usize,
    pub trashed: usize,
    pub failed: Vec<String>,
}

/// Remove documents from the library. Original files are only touched when
/// `delete_files` is explicitly true, and even then go to the recycle bin.
#[tauri::command]
pub fn remove_documents(state: State<AppState>, ids: Vec<String>, delete_files: bool) -> AppResult<RemoveReport> {
    let mut conn = state.db.conn();
    let tx = conn.transaction()?;
    let mut targets = Vec::new();
    for id in &ids {
        let row: Option<(String, Option<String>)> =
            tx.query_row("SELECT path, cover_path FROM documents WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        if let Some((path, cover)) = row {
            tx.execute("DELETE FROM documents WHERE id = ?1", [id])?;
            targets.push((id, path, cover));
        }
    }
    tx.commit()?;
    drop(conn);

    let mut report = RemoveReport { removed: targets.len(), trashed: 0, failed: vec![] };
    for (id, path, cover) in targets {
        if let Some(c) = cover.and_then(|c| paths::cover_file(&state.covers_dir, id, &c)) {
            let _ = std::fs::remove_file(c);
        }
        if delete_files && Path::new(&path).exists() {
            match delete_file(&state, &path) {
                Ok(_) => report.trashed += 1,
                Err(e) => report.failed.push(format!("{path}: {e}")),
            }
        }
    }
    Ok(report)
}

/// Desktop: move to the recycle bin. Mobile has no recycle bin, and the app only
/// owns the copies inside its own storage, so those are deleted outright.
#[cfg(desktop)]
fn delete_file(_state: &AppState, path: &str) -> Result<(), String> {
    trash::delete(path).map_err(|e| e.to_string())
}

#[cfg(mobile)]
fn delete_file(state: &AppState, path: &str) -> Result<(), String> {
    // Canonicalise both sides: Android reaches the app folder as /data/user/0/… and /data/data/….
    let inside = match (std::fs::canonicalize(path), std::fs::canonicalize(&state.data_dir)) {
        (Ok(p), Ok(d)) => p.starts_with(d),
        _ => false,
    };
    if !inside {
        return Err("Only files stored by BookShelf can be deleted".into());
    }
    std::fs::remove_file(path).map_err(|e| e.to_string())
}

fn set_cover_bytes(state: &AppState, id: &str, bytes: &[u8]) -> AppResult<Document> {
    let conn = state.db.conn();
    let file = cover::save_cover(bytes, &state.covers_dir, id)?;
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned());
    conn.execute("UPDATE documents SET cover_path = ?1, updated_at = ?2 WHERE id = ?3", params![name, now_ms(), id])?;
    get_doc(&conn, id)
}

#[tauri::command]
pub fn set_cover_from_file(app: AppHandle, state: State<AppState>, id: String, path: String) -> AppResult<Document> {
    if external::is_uri(&path) {
        // Android: copy the picked image in; the decoder rejects anything that isn't one.
        let local = external::stage_input(&app, &path, &state.temp_dir(), false)?;
        let bytes = std::fs::read(&local);
        let _ = std::fs::remove_file(&local);
        return set_cover_bytes(&state, &id, &bytes?);
    }
    let p = PathBuf::from(&path);
    if !cover::is_image_name(&path) || !p.is_file() {
        return Err(AppError::Invalid("Please choose a JPG, PNG, WebP, GIF or BMP image".into()));
    }
    let bytes = std::fs::read(&p)?;
    set_cover_bytes(&state, &id, &bytes)
}

#[tauri::command]
pub fn set_cover_image(state: State<AppState>, id: String, bytes: Vec<u8>) -> AppResult<Document> {
    set_cover_bytes(&state, &id, &bytes)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelinkResult {
    pub document: Option<Document>,
    pub hash_matches: bool,
}

#[tauri::command]
pub fn relink_document(app: AppHandle, state: State<AppState>, id: String, path: String, force: bool) -> AppResult<RelinkResult> {
    let relink = |conn: &mut Connection, path: &str| {
        let (path, format) = paths::validate_document_path(path)?;
        let digest = hash::file_hash(&path)?;
        relink_with_covers(conn, &state.covers_dir, &id, &path, format, &digest, force)
    };
    if external::is_uri(&path) {
        let staged = external::copy_input(&app, &path, &state.temp_dir(), true)?;
        let mut conn = state.db.conn();
        let dest = publish_library_input(&conn, &state.library_dir(), staged)?;
        let result = relink(&mut conn, &dest.path().to_string_lossy());
        if matches!(result, Ok(RelinkResult { document: Some(_), .. })) || path_in_library(&conn, dest.path()).unwrap_or(true) {
            dest.keep();
        }
        return result;
    }
    relink(&mut state.db.conn(), &path)
}

#[cfg(test)]
pub(crate) fn relink_document_inner(
    conn: &mut Connection,
    id: &str,
    path: &Path,
    format: Format,
    digest: &str,
    force: bool,
) -> AppResult<RelinkResult> {
    relink_with_covers(conn, path.parent().unwrap_or(Path::new(".")), id, path, format, digest, force)
}

fn relink_with_covers(
    conn: &mut Connection,
    covers_dir: &Path,
    id: &str,
    path: &Path,
    format: Format,
    digest: &str,
    force: bool,
) -> AppResult<RelinkResult> {
    let (old_hash, old_format, remote): (String, String, bool) =
        conn.query_row("SELECT hash, format, remote_only FROM documents WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    if old_format != format.as_str() {
        return Err(AppError::Invalid(format!("Expected a .{old_format} file")));
    }
    let matches = old_hash == digest;
    if matches && remote {
        import_one(conn, covers_dir, path, &ImportOptions { copy_to: None })?;
        return Ok(RelinkResult { document: Some(get_doc(conn, id)?), hash_matches: true });
    }
    if !matches && !force {
        return Ok(RelinkResult { document: None, hash_matches: false });
    }
    let extracted = if matches {
        None
    } else {
        let taken: Option<String> = conn.query_row("SELECT id FROM documents WHERE hash = ?1", [digest], |r| r.get(0)).optional()?;
        if taken.is_some() {
            return Err(AppError::Invalid("That file is already in your library as another document".into()));
        }
        Some(dp::extract(path, format)?)
    };
    let file_size = std::fs::metadata(path)?.len() as i64;
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE documents SET path = ?1, hash = ?2, missing = 0, file_size = ?3, updated_at = ?4,
         remote_only = 0, sync_hash = NULL, file_name = ?6 WHERE id = ?5",
        params![path.to_string_lossy(), digest, file_size, now_ms(), id, paths::file_name(path)],
    )?;
    if let Some(extracted) = extracted {
        clear_document_text(&tx, id)?;
        tx.execute("DELETE FROM document_cache WHERE document_id = ?1", [id])?;
        if remote {
            let cover_file =
                extracted.cover.as_ref().and_then(|bytes| cover::save_cover(bytes, covers_dir, id).ok()).map(|p| paths::file_name(&p));
            tx.execute("UPDATE documents SET cover_path=?1 WHERE id=?2", params![cover_file, id])?;
            if format == Format::Pdf {
                remote::mark_pdf(&tx, id)?;
            }
        }
        // PDFs are queued for frontend processing after the relink, just like imports.
        let indexed = format != Format::Pdf;
        tx.execute(
            "UPDATE documents SET page_count = ?1, metadata_ready = ?2, text_indexed = ?2, text_source = NULL WHERE id = ?3",
            params![extracted.page_count, indexed, id],
        )?;
        if indexed {
            store_imported_text(&tx, id, &extracted.chunks)?;
        }
    }
    let document = get_doc(&tx, id)?;
    tx.commit()?;
    Ok(RelinkResult { document: Some(document), hash_matches: matches })
}

/// Re-check local document paths and flag missing files.
#[tauri::command]
pub fn check_missing_files(state: State<AppState>) -> AppResult<usize> {
    check_missing_files_inner(&state)
}

fn check_missing_files_inner(state: &AppState) -> AppResult<usize> {
    let conn = state.db.conn();
    let rows: Vec<(String, String, i64)> = conn
        .prepare("SELECT id, path, missing FROM documents WHERE remote_only = 0")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<_, _>>()?;
    drop(conn);
    let mut missing = 0;
    let mut changes = Vec::new();
    for (id, path, was) in rows {
        let now_missing = !Path::new(&path).is_file();
        if now_missing {
            missing += 1;
        }
        if now_missing as i64 != was {
            changes.push((id, now_missing));
        }
    }
    let conn = state.db.conn();
    for (id, m) in changes {
        conn.execute("UPDATE documents SET missing = ?1 WHERE id = ?2 AND remote_only = 0", params![m as i64, id])?;
    }
    Ok(missing)
}

#[test]
fn missing_file_check_skips_remote_books_and_leaves_their_flags_alone() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState {
        db: std::sync::Arc::new(crate::database::Db::open_in_memory().unwrap()),
        data_dir: dir.path().into(),
        covers_dir: dir.path().join("covers"),
    };
    let absent = dir.path().join("absent.txt");
    let present = dir.path().join("present.txt");
    std::fs::write(&present, "Book").unwrap();
    state
        .db
        .conn()
        .execute(
            "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at,remote_only,missing) VALUES
         ('local',?1,'a','txt','a','Local',1,1,0,0),
         ('remote',?1,'b','txt','b','Remote',1,1,1,1),
         ('other',?2,'c','txt','c','Other',1,1,1,1)",
            params![absent.to_string_lossy(), present.to_string_lossy()],
        )
        .unwrap();
    assert_eq!(check_missing_files_inner(&state).unwrap(), 1);
    let conn = state.db.conn();
    assert!(get_doc(&conn, "local").unwrap().missing);
    assert!(get_doc(&conn, "remote").unwrap().missing);
    assert!(get_doc(&conn, "other").unwrap().missing);
}

#[tauri::command]
pub fn reveal_document(app: AppHandle, state: State<AppState>, id: String) -> AppResult<()> {
    let path: String = state.db.conn().query_row("SELECT path FROM documents WHERE id = ?1", [&id], |r| r.get(0))?;
    if !Path::new(&path).exists() {
        return Err(AppError::NotFound("The file no longer exists at its saved location".into()));
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener().reveal_item_in_dir(&path).map_err(|e| AppError::Other(e.to_string()))
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(AppError::Invalid("Showing files in a folder isn't available on this device".into()))
    }
}

#[tauri::command]
pub fn read_text_document(state: State<AppState>, id: String) -> AppResult<String> {
    let path: String = state.db.conn().query_row("SELECT path FROM documents WHERE id = ?1", [&id], |r| r.get(0))?;
    dp::text::read_text(Path::new(&path))
}

#[tauri::command]
pub fn get_app_data_dir(app: AppHandle) -> AppResult<String> {
    Ok(app.path().app_data_dir().map_err(|e| AppError::Other(e.to_string()))?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn open_sample(state: State<AppState>) -> AppResult<String> {
    add_sample(&state)
}

fn add_sample(state: &AppState) -> AppResult<String> {
    let workspace = tempfile::tempdir_in(&state.data_dir)?;
    let path = workspace.path().join("The Night Library.txt");
    let quote = "At dusk the library grew a second door.";
    std::fs::write(
        &path,
        format!(
            "{quote}\n\nMira was shelving the last atlas when she heard a brass bell. Beyond the new door a little ferry waited, its lantern mirrored in the black water. The ferryman held out his hand for her library card.\n\n‘How long may I borrow the boat?’ she asked.\n\n‘Until the end of this chapter.’\n\nTry it yourself\n\nSelect a sentence and choose a colour. Open Highlights to find it beside the first line. Return to Home and use Add books to bring in a book of your own."
        ),
    )?;
    let mut conn = state.db.conn();
    let destination = reserve_library_destination(&conn, &state.library_dir(), "The Night Library.txt")?;
    std::fs::copy(&path, destination.path())?;
    let outcome = import_one(&mut conn, &state.covers_dir, destination.path(), &ImportOptions { copy_to: None })?;
    if !matches!(outcome, ImportOutcome::Duplicate(_)) {
        destination.keep();
    }
    let id = match outcome {
        ImportOutcome::Imported { id, .. } => id,
        ImportOutcome::Duplicate(id) | ImportOutcome::Relinked(id) => return Ok(id),
    };
    let anchor = serde_json::json!({"kind":"text","start":0,"end":quote.len(),"quote":{"exact":quote,"prefix":"","suffix":""}});
    conn.execute(
        "INSERT INTO highlights(id,document_id,locator,anchor,text,color,sort_key,created_at,updated_at)
        VALUES(?1,?2,'c0',?3,?4,'yellow',0,?5,?5)",
        rusqlite::params![crate::error::new_id(), id, anchor.to_string(), quote, crate::error::now_ms()],
    )?;
    Ok(id)
}

#[test]
fn sample_is_local_and_idempotent() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState {
        data_dir: dir.path().into(),
        covers_dir: dir.path().join("covers"),
        db: std::sync::Arc::new(crate::database::Db::open(&dir.path().join("live.db")).unwrap()),
    };
    let id = add_sample(&state).unwrap();
    assert_eq!(add_sample(&state).unwrap(), id);
    let doc = get_doc(&state.db.conn(), &id).unwrap();
    assert_eq!(doc.highlight_count, 1);
    assert!(std::path::Path::new(&doc.path).is_file());
}

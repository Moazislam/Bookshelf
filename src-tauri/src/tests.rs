//! Integration tests for the data layer: migrations, import/dedupe and the
//! guarantees around never deleting documents implicitly.

use crate::commands::collections::{creates_cycle, delete_collection_inner};
use crate::commands::documents::{
    ImportOptions, ImportOutcome, PdfMeta, finalize_pdf_import_inner, get_doc, get_ocr_lines_inner, import_one, index_document_text_inner,
    relink_document_inner, require_document_hash,
};
use crate::commands::documents::{OCR_PROGRESS_KEY, OcrBatch, get_indexed_pdf_text_inner};
use crate::commands::reading::save_reading_position_inner;
use crate::commands::search::search_inner;
use crate::database::Db;
use crate::document_processing::{Format, extract};
use crate::error::now_ms;
use crate::filesystem::external::sniff_format;
use crate::models::{OcrLine, TextChunk};
use rusqlite::params;
use std::io::Write;

fn write_file(dir: &std::path::Path, name: &str, body: &str) -> std::path::PathBuf {
    let p = dir.join(name);
    std::fs::File::create(&p).unwrap().write_all(body.as_bytes()).unwrap();
    p
}

fn no_copy() -> ImportOptions {
    ImportOptions { copy_to: None }
}

#[test]
fn migrations_apply_and_are_idempotent() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(v, crate::database::migrations::latest_version());
    crate::database::migrations::run(&mut conn).unwrap();
    let fk: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0)).unwrap();
    assert_eq!(fk, 1);
}

fn version_two_db() -> rusqlite::Connection {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
    conn.execute_batch(include_str!("../migrations/001_init.sql")).unwrap();
    conn.execute_batch(include_str!("../migrations/002_text_source.sql")).unwrap();
    conn.pragma_update(None, "user_version", 2).unwrap();
    conn
}

#[test]
fn office_migration_preserves_document_references_and_search() {
    let mut conn = version_two_db();
    seed_doc(&conn, "d1");
    conn.execute_batch(
        "UPDATE documents SET title='Original', text_indexed=1, text_source='ocr', page_count=17 WHERE id='d1';
         INSERT INTO highlights (id, document_id, locator, anchor, text, created_at, updated_at) VALUES ('h1','d1','1','{}','quote',0,0);
         INSERT INTO notes (id, document_id, highlight_id, title, body, created_at, updated_at) VALUES ('n1','d1','h1','t','body',0,0);
         INSERT INTO bookmarks (id, document_id, locator, label, created_at) VALUES ('b1','d1','1','p1',0);
         INSERT INTO tags (id, name) VALUES ('t1','tag');
         INSERT INTO collections (id, name, created_at) VALUES ('c1','collection',0);
         INSERT INTO document_tags VALUES ('d1','t1');
         INSERT INTO document_collections VALUES ('d1','c1',0);
         INSERT INTO note_tags VALUES ('n1','t1');
         INSERT INTO reading_positions VALUES ('d1','1',0.5,0);
         INSERT INTO reading_sessions (document_id, started_at, ended_at) VALUES ('d1',0,1);
         INSERT INTO document_cache VALUES ('d1','toc','[]');
         INSERT INTO doc_text VALUES ('d1','1','Page 1','Searchable text');",
    )
    .unwrap();

    crate::database::migrations::run(&mut conn).unwrap();
    let document = get_doc(&conn, "d1").unwrap();
    assert_eq!(document.text_source.as_deref(), Some("ocr"));
    assert_eq!(document.page_count, Some(17));
    for query in [
        "SELECT count(*) FROM highlights WHERE id='h1' AND document_id='d1'",
        "SELECT count(*) FROM notes WHERE id='n1' AND document_id='d1' AND highlight_id='h1'",
        "SELECT count(*) FROM bookmarks WHERE id='b1' AND document_id='d1'",
        "SELECT count(*) FROM document_tags WHERE document_id='d1' AND tag_id='t1'",
        "SELECT count(*) FROM document_collections WHERE document_id='d1' AND collection_id='c1'",
        "SELECT count(*) FROM note_tags WHERE note_id='n1' AND tag_id='t1'",
        "SELECT count(*) FROM reading_positions WHERE document_id='d1'",
        "SELECT count(*) FROM reading_sessions WHERE document_id='d1'",
        "SELECT count(*) FROM document_cache WHERE document_id='d1'",
        "SELECT count(*) FROM doc_text WHERE document_id='d1' AND doc_text MATCH 'searchable'",
        "SELECT count(*) FROM documents_fts WHERE id='d1' AND documents_fts MATCH 'original'",
    ] {
        assert_eq!(conn.query_row(query, [], |r| r.get::<_, i64>(0)).unwrap(), 1, "{query}");
    }
    for (kind, names) in [
        (
            "index",
            &[
                "idx_documents_added",
                "idx_documents_opened",
                "idx_documents_title",
                "idx_documents_author",
                "idx_documents_status",
                "idx_documents_path",
            ][..],
        ),
        ("trigger", &["documents_ai", "documents_au", "documents_ad"][..]),
    ] {
        for name in names {
            let count: i64 = conn
                .query_row(
                    "SELECT count(*) FROM sqlite_master WHERE tbl_name='documents' AND type=?1 AND name=?2",
                    params![kind, name],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(count, 1, "{name}");
        }
    }
    let insert = "INSERT INTO documents (id, path, hash, format, file_name, title, added_at, updated_at)
                  VALUES (?1, 'C:/x', ?1, ?1, 'x', 'New office file', 0, 0)";
    conn.execute(insert, ["docx"]).unwrap();
    conn.execute(insert, ["pptx"]).unwrap();
    assert!(conn.execute(insert, ["xyz"]).is_err());
    conn.execute("UPDATE documents SET title='Renamed' WHERE id='d1'", []).unwrap();
    let title: String = conn.query_row("SELECT title FROM documents_fts WHERE id='d1'", [], |r| r.get(0)).unwrap();
    assert_eq!(title, "Renamed");
    conn.execute("DELETE FROM documents WHERE id='d1'", []).unwrap();
    for query in [
        "SELECT count(*) FROM doc_text WHERE document_id='d1'",
        "SELECT count(*) FROM documents_fts WHERE id='d1'",
        "SELECT count(*) FROM highlights WHERE document_id='d1'",
    ] {
        assert_eq!(conn.query_row(query, [], |r| r.get::<_, i64>(0)).unwrap(), 0, "{query}");
    }
    let count: i64 = conn.query_row("SELECT count(*) FROM documents_fts WHERE documents_fts MATCH 'office'", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 2);
}

#[test]
fn office_migration_rolls_back_and_restores_foreign_keys_on_violation() {
    let mut conn = version_two_db();
    conn.execute_batch(
        "PRAGMA foreign_keys=OFF;
         INSERT INTO bookmarks (id, document_id, locator, label, created_at) VALUES ('b1','missing','1','p1',0);
         PRAGMA foreign_keys=ON;",
    )
    .unwrap();
    let err = crate::database::migrations::run(&mut conn).unwrap_err();
    assert!(err.to_string().contains("bookmarks to documents"));
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
    let foreign_keys: bool = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0)).unwrap();
    assert_eq!(version, 2);
    assert!(foreign_keys);
    assert!(conn.execute("UPDATE bookmarks SET document_id='still-missing' WHERE id='b1'", []).is_err());
    conn.execute("DELETE FROM bookmarks WHERE id='b1'", []).unwrap();
    crate::database::migrations::run(&mut conn).unwrap();
}

#[test]
fn ocr_lines_migration_preserves_documents_highlights_and_search() {
    let mut conn = version_two_db();
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    conn.execute_batch(include_str!("../migrations/003_office_formats.sql")).unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    conn.pragma_update(None, "user_version", 3).unwrap();

    seed_doc(&conn, "d1");
    conn.execute_batch(
        "UPDATE documents SET title='Original', text_indexed=1, text_source='ocr', page_count=17 WHERE id='d1';
         INSERT INTO doc_text VALUES ('d1','2','Page 2','Searchable text');",
    )
    .unwrap();
    let anchor = r#"{"kind":"pdf","page":2,"rects":[{"x":0.1,"y":0.2,"w":0.3,"h":0.04}]}"#;
    conn.execute(
        "INSERT INTO highlights (id, document_id, locator, anchor, text, created_at, updated_at)
         VALUES ('h1','d1','2',?1,'Searchable quote',0,0)",
        [anchor],
    )
    .unwrap();

    crate::database::migrations::run(&mut conn).unwrap();
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
    assert_eq!(version, crate::database::migrations::latest_version());
    let doc = get_doc(&conn, "d1").unwrap();
    assert_eq!(doc.title, "Original");
    assert_eq!(doc.page_count, Some(17));
    assert!(doc.text_indexed);
    assert_eq!(doc.text_source.as_deref(), Some("ocr"));
    let saved_anchor: String =
        conn.query_row("SELECT anchor FROM highlights WHERE id='h1' AND document_id='d1' AND locator='2'", [], |r| r.get(0)).unwrap();
    assert_eq!(saved_anchor, anchor);
    for query in [
        "SELECT count(*) FROM doc_text WHERE document_id='d1' AND locator='2' AND doc_text MATCH 'searchable'",
        "SELECT count(*) FROM documents_fts WHERE id='d1' AND documents_fts MATCH 'original'",
        "SELECT count(*) FROM highlights_fts WHERE id='h1' AND highlights_fts MATCH 'quote'",
    ] {
        assert_eq!(conn.query_row(query, [], |r| r.get::<_, i64>(0)).unwrap(), 1, "{query}");
    }
    assert!(get_ocr_lines_inner(&conn, "d1", None).unwrap().is_empty());
    assert_eq!(get_indexed_pdf_text_inner(&conn, "d1").unwrap(), vec![("2".into(), "Searchable text".into())]);
}

#[test]
fn large_library_keeps_metadata_search_bounded_and_multilingual() {
    use crate::commands::documents::{DOC_SELECT, row_to_document};
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    conn.execute_batch(
        "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
         INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
         SELECT i, i||'.txt', i, 'txt', i||'.txt',
                CASE WHEN i=9999 THEN 'كتاب الرحلات' ELSE 'Field guide '||i END, i, i FROM n;",
    )
    .unwrap();
    let now = std::time::Instant::now();
    let mut stmt = conn.prepare(&format!("{DOC_SELECT} ORDER BY d.added_at DESC")).unwrap();
    let docs = stmt.query_map([], row_to_document).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
    assert_eq!(docs.len(), 10_000);
    eprintln!("10k library rows: {:?}", now.elapsed());
    let now = std::time::Instant::now();
    assert_eq!(search_inner(&conn, "guide", 20).unwrap().documents.len(), 20);
    let scoped = crate::commands::search::search_filtered(&conn, "guide", 1, Some(vec!["400".into()])).unwrap();
    assert_eq!(scoped.documents[0].id, "400");
    eprintln!("Common title search: {:?}", now.elapsed());
    let result = search_inner(&conn, "الرحلات", 20).unwrap();
    assert_eq!(result.documents.len(), 1);
    assert_eq!(result.documents[0].id, "9999");
}

#[test]
fn import_markdown_and_detect_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let covers = dir.path().join("covers");
    let md = write_file(dir.path(), "notes.md", "# Deep Work\n\nFocus is a superpower.\n");
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();

    let id = match import_one(&mut conn, &covers, &md, &no_copy()).unwrap() {
        ImportOutcome::Imported { id, pdf_pending, .. } => {
            assert!(!pdf_pending);
            id
        }
        _ => panic!("expected import"),
    };
    let doc = get_doc(&conn, &id).unwrap();
    assert_eq!(doc.title, "Deep Work");
    assert_eq!(doc.format, "md");
    assert!(doc.text_indexed);

    // Same content under another name is a duplicate.
    let copy = write_file(dir.path(), "copy.md", "# Deep Work\n\nFocus is a superpower.\n");
    assert!(matches!(import_one(&mut conn, &covers, &copy, &no_copy()).unwrap(), ImportOutcome::Duplicate(d) if d == id));

    // Full-text search finds the body text.
    let results = search_inner(&conn, "superpow", 10).unwrap();
    assert_eq!(results.content.len(), 1);
    assert_eq!(results.content[0].document_id, id);
    assert!(results.content[0].snippet.contains('\u{1}'));
}

#[test]
fn moved_file_is_relinked_on_reimport() {
    let dir = tempfile::tempdir().unwrap();
    let covers = dir.path().join("covers");
    let a = write_file(dir.path(), "a.txt", "hello moved world");
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, .. } = import_one(&mut conn, &covers, &a, &no_copy()).unwrap() else { panic!() };
    let b = dir.path().join("b.txt");
    std::fs::rename(&a, &b).unwrap();
    assert!(matches!(import_one(&mut conn, &covers, &b, &no_copy()).unwrap(), ImportOutcome::Relinked(r) if r == id));
    assert!(get_doc(&conn, &id).unwrap().path.ends_with("b.txt"));
}

fn relink(conn: &mut rusqlite::Connection, id: &str, file: &std::path::Path, force: bool) -> crate::commands::documents::RelinkResult {
    let (path, format) = crate::filesystem::paths::validate_document_path(&file.to_string_lossy()).unwrap();
    let hash = crate::document_processing::hash::file_hash(&path).unwrap();
    relink_document_inner(conn, id, &path, format, &hash, force).unwrap()
}

#[test]
fn forced_pdf_relink_clears_index_but_preserves_reading_state() {
    let dir = tempfile::tempdir().unwrap();
    let pdf = write_file(dir.path(), "original.pdf", "%PDF-1.4 original pages");
    let replacement = write_file(dir.path(), "replacement.pdf", "%PDF-1.4 different pages");
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, .. } = import_one(&mut conn, dir.path(), &pdf, &no_copy()).unwrap() else { panic!() };
    let hash = get_doc(&conn, &id).unwrap().content_hash;
    index_document_text_inner(&mut conn, &id, &hash, &[ocr_chunk(2, "stale OCR text")], true, true, ocr_batch(2, 3, 1)).unwrap();
    for statement in [
        "UPDATE documents SET metadata_ready=1, page_count=9, missing=1 WHERE id=?1",
        "INSERT INTO highlights (id, document_id, locator, anchor, text, created_at, updated_at) VALUES ('h1',?1,'2','{}','quote',0,0)",
        "INSERT INTO notes (id, document_id, highlight_id, body, created_at, updated_at) VALUES ('n1',?1,'h1','note body',0,0)",
        "INSERT INTO bookmarks (id, document_id, locator, label, created_at) VALUES ('b1',?1,'2','Page 2',0)",
        "INSERT INTO reading_positions VALUES (?1,'2',0.5,0)",
        "INSERT INTO document_cache VALUES (?1,'ocr.progress','{\"next\":3}')",
    ] {
        conn.execute(statement, [&id]).unwrap();
    }
    let cover_name = format!("{id}.jpg");
    let existing_cover = write_file(dir.path(), &cover_name, "existing cover");
    conn.execute("UPDATE documents SET cover_path=?1 WHERE id=?2", params![cover_name, id]).unwrap();
    let matching = dir.path().join("moved.pdf");
    std::fs::rename(&pdf, &matching).unwrap();
    let relinked = relink(&mut conn, &id, &matching, false);
    assert!(relinked.hash_matches);
    let matched_doc = relinked.document.unwrap();
    assert_eq!(matched_doc.text_source.as_deref(), Some("ocr"));
    require_document_hash(&conn, &id, &matched_doc.content_hash).unwrap();

    let unconfirmed = relink(&mut conn, &id, &replacement, false);
    assert!(!unconfirmed.hash_matches);
    assert!(unconfirmed.document.is_none());
    assert_eq!(get_ocr_lines_inner(&conn, &id, Some(2)).unwrap(), vec![ocr_line("stale OCR text")]);
    assert_eq!(search_inner(&conn, "stale", 10).unwrap().content.len(), 1);

    let relinked = relink(&mut conn, &id, &replacement, true);
    assert!(!relinked.hash_matches);
    let doc = relinked.document.unwrap();
    assert_eq!(doc.id, id);
    assert!(require_document_hash(&conn, &id, &matched_doc.content_hash).is_err());
    require_document_hash(&conn, &id, &doc.content_hash).unwrap();
    assert!(doc.path.ends_with("replacement.pdf"));
    assert!(!doc.missing);
    assert!(!doc.metadata_ready && !doc.text_indexed);
    assert_eq!(doc.text_source, None);
    assert_eq!(doc.page_count, None);
    assert!(get_ocr_lines_inner(&conn, &id, None).unwrap().is_empty());
    assert!(search_inner(&conn, "stale", 10).unwrap().content.is_empty());
    let cache_count: i64 = conn.query_row("SELECT count(*) FROM document_cache WHERE document_id=?1", [&id], |r| r.get(0)).unwrap();
    assert_eq!(cache_count, 0);
    for query in [
        "SELECT count(*) FROM highlights WHERE id='h1' AND document_id=?1 AND locator='2' AND text='quote'",
        "SELECT count(*) FROM notes WHERE id='n1' AND document_id=?1 AND highlight_id='h1' AND body='note body'",
        "SELECT count(*) FROM bookmarks WHERE id='b1' AND document_id=?1 AND locator='2'",
        "SELECT count(*) FROM reading_positions WHERE document_id=?1 AND locator='2' AND progress=0.5",
    ] {
        assert_eq!(conn.query_row(query, [&id], |r| r.get::<_, i64>(0)).unwrap(), 1, "{query}");
    }

    let mut generated_cover = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut generated_cover).encode(&[0, 0, 0], 1, 1, image::ExtendedColorType::Rgb8).unwrap();
    let meta = || PdfMeta { title: None, author: None, description: None, published: None, page_count: 3 };
    assert!(finalize_pdf_import_inner(&conn, dir.path(), &id, &matched_doc.content_hash, meta(), None).is_err());
    let processed = finalize_pdf_import_inner(&conn, dir.path(), &id, &doc.content_hash, meta(), Some(&generated_cover)).unwrap();
    assert_eq!(processed.page_count, Some(3));
    assert!(processed.metadata_ready);
    assert_eq!(std::fs::read(existing_cover).unwrap(), b"existing cover");
}

#[test]
fn forced_text_relink_reindexes_replacement_contents() {
    let dir = tempfile::tempdir().unwrap();
    let original = write_file(dir.path(), "original.txt", "oldword");
    let replacement = write_file(dir.path(), "replacement.txt", "newword");
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, .. } = import_one(&mut conn, dir.path(), &original, &no_copy()).unwrap() else { panic!() };

    let relinked = relink(&mut conn, &id, &replacement, true);
    let doc = relinked.document.unwrap();
    assert!(doc.metadata_ready && doc.text_indexed);
    assert_eq!(doc.text_source.as_deref(), Some("native"));
    assert!(search_inner(&conn, "oldword", 10).unwrap().content.is_empty());
    let found = search_inner(&conn, "newword", 10).unwrap().content;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].document_id, id);
}

#[test]
fn rejects_unsupported_and_empty_files() {
    let dir = tempfile::tempdir().unwrap();
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let exe = write_file(dir.path(), "x.exe", "MZ");
    assert!(import_one(&mut conn, dir.path(), &exe, &no_copy()).is_err());
    let empty = write_file(dir.path(), "e.txt", "");
    assert!(import_one(&mut conn, dir.path(), &empty, &no_copy()).is_err());
}

#[test]
fn copy_on_import_copies_into_library_folder() {
    let dir = tempfile::tempdir().unwrap();
    let lib = dir.path().join("Library");
    let src = write_file(dir.path(), "book.txt", "some text");
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, .. } =
        import_one(&mut conn, &dir.path().join("covers"), &src, &ImportOptions { copy_to: Some(lib.clone()) }).unwrap()
    else {
        panic!()
    };
    let doc = get_doc(&conn, &id).unwrap();
    assert!(std::path::Path::new(&doc.path).starts_with(&lib));
    assert!(src.exists(), "original must be left untouched");
}

#[test]
fn maintenance_removes_only_unreferenced_stored_copies() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::state::AppState {
        db: std::sync::Arc::new(Db::open_in_memory().unwrap()),
        data_dir: dir.path().to_path_buf(),
        covers_dir: dir.path().join("covers"),
    };
    let lib = state.library_dir();
    std::fs::create_dir_all(&lib).unwrap();
    let used = write_file(&lib, "book (1).txt", "kept, a document points here");
    let orphan = write_file(&lib, "book.txt", "leftover copy");
    let outside = write_file(dir.path(), "elsewhere.txt", "never touched");
    {
        let mut conn = state.db.conn();
        import_one(&mut conn, &state.covers_dir, &used, &no_copy()).unwrap();
    }
    assert_eq!(crate::commands::settings::remove_orphan_library_files(&state).unwrap(), 1);
    assert!(used.exists());
    assert!(!orphan.exists());
    assert!(outside.exists());
}

fn seed_doc(conn: &rusqlite::Connection, id: &str) {
    conn.execute(
        "INSERT INTO documents (id, path, hash, format, file_name, title, added_at, updated_at) VALUES (?1, 'C:/x', ?1, 'pdf', 'x.pdf', 'X', ?2, ?2)",
        params![id, now_ms()],
    )
    .unwrap();
}

#[test]
fn deleting_collection_keeps_documents_and_reparents_children() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    seed_doc(&conn, "d1");
    conn.execute_batch(
        "INSERT INTO collections (id, parent_id, name, created_at) VALUES ('root', NULL, 'Root', 0);
         INSERT INTO collections (id, parent_id, name, created_at) VALUES ('mid', 'root', 'Mid', 0);
         INSERT INTO collections (id, parent_id, name, created_at) VALUES ('leaf', 'mid', 'Leaf', 0);
         INSERT INTO document_collections VALUES ('d1', 'mid', 0);",
    )
    .unwrap();
    assert!(creates_cycle(&conn, "root", "leaf").unwrap());
    assert!(!creates_cycle(&conn, "leaf", "root").unwrap());

    delete_collection_inner(&mut conn, "mid").unwrap();
    let docs: i64 = conn.query_row("SELECT count(*) FROM documents", [], |r| r.get(0)).unwrap();
    assert_eq!(docs, 1);
    let parent: Option<String> = conn.query_row("SELECT parent_id FROM collections WHERE id='leaf'", [], |r| r.get(0)).unwrap();
    assert_eq!(parent.as_deref(), Some("root"));
    let links: i64 = conn.query_row("SELECT count(*) FROM document_collections", [], |r| r.get(0)).unwrap();
    assert_eq!(links, 0);
}

#[test]
fn removing_document_cascades_annotations_but_keeps_notes() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    seed_doc(&conn, "d1");
    conn.execute_batch(
        "INSERT INTO highlights (id, document_id, locator, anchor, text, created_at, updated_at) VALUES ('h1','d1','1','{}','quote',0,0);
         INSERT INTO notes (id, document_id, highlight_id, title, body, created_at, updated_at) VALUES ('n1','d1','h1','t','body',0,0);
         INSERT INTO bookmarks (id, document_id, locator, label, created_at) VALUES ('b1','d1','1','p1',0);",
    )
    .unwrap();
    conn.execute("DELETE FROM documents WHERE id='d1'", []).unwrap();
    let hl: i64 = conn.query_row("SELECT count(*) FROM highlights", [], |r| r.get(0)).unwrap();
    let bm: i64 = conn.query_row("SELECT count(*) FROM bookmarks", [], |r| r.get(0)).unwrap();
    let (doc, hid): (Option<String>, Option<String>) =
        conn.query_row("SELECT document_id, highlight_id FROM notes WHERE id='n1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((hl, bm), (0, 0));
    assert_eq!((doc, hid), (None, None), "notes survive as standalone notes");
}

#[test]
fn stats_activity_has_one_row_per_day() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    seed_doc(&conn, "d1");
    let now = now_ms();
    conn.execute(
        "INSERT INTO reading_sessions (document_id, started_at, ended_at, active_seconds, pages_read) VALUES ('d1', ?1, ?1, 120, 4)",
        [now],
    )
    .unwrap();
    let days = crate::commands::stats::activity(&conn, 7).unwrap();
    assert_eq!(days.len(), 7);
    assert_eq!(days.last().unwrap().seconds, 120);
    let t = crate::commands::stats::totals(&conn);
    assert_eq!((t.pages_read, t.reading_seconds), (4, 120));
}

#[test]
fn scanned_pdf_is_flagged_and_becomes_searchable_after_ocr() {
    let dir = tempfile::tempdir().unwrap();
    let covers = dir.path().join("covers");
    let pdf = write_file(dir.path(), "scan.pdf", "%PDF-1.4 scanned pages only");
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, pdf_pending, .. } = import_one(&mut conn, &covers, &pdf, &no_copy()).unwrap() else { panic!() };
    assert!(pdf_pending);
    assert_eq!(get_doc(&conn, &id).unwrap().text_source, None);

    // pdf.js found no text on any page.
    let hash = get_doc(&conn, &id).unwrap().content_hash;
    index_document_text_inner(&mut conn, &id, &hash, &[], true, true, None).unwrap();
    let doc = get_doc(&conn, &id).unwrap();
    assert!(doc.text_indexed);
    assert_eq!(doc.text_source.as_deref(), Some("none"));

    // OCR results replace the empty index.
    let page = |n: &str, text: &str| TextChunk { locator: n.into(), label: Some(format!("Page {n}")), text: text.into(), lines: None };
    index_document_text_inner(&mut conn, &id, &hash, &[page("1", "The quick brown fox")], true, false, ocr_batch(2, 2, 1)).unwrap();
    index_document_text_inner(&mut conn, &id, &hash, &[page("2", "jumps over the lazy dog")], false, true, ocr_batch(2, 3, 2)).unwrap();
    assert_eq!(get_doc(&conn, &id).unwrap().text_source.as_deref(), Some("ocr"));
    let results = search_inner(&conn, "lazy", 10).unwrap();
    assert_eq!(results.content.len(), 1);
    assert_eq!(results.content[0].locator, "2");

    // Text files get their source at import time.
    let txt = write_file(dir.path(), "a.txt", "plain words");
    let ImportOutcome::Imported { id: tid, .. } = import_one(&mut conn, &covers, &txt, &no_copy()).unwrap() else { panic!() };
    assert_eq!(get_doc(&conn, &tid).unwrap().text_source.as_deref(), Some("native"));
}

fn ocr_line(text: &str) -> OcrLine {
    OcrLine { x: 0.125, y: 0.25, w: 0.5, h: 0.0625, text: text.into(), conf: 0.875 }
}

fn ocr_chunk(page: u32, text: &str) -> TextChunk {
    TextChunk { locator: page.to_string(), label: Some(format!("Page {page}")), text: text.into(), lines: Some(vec![ocr_line(text)]) }
}

fn ocr_batch(page_total: u32, next: u32, found: u32) -> Option<OcrBatch> {
    Some(OcrBatch { page_total, next, found, langs: vec!["eng".into()] })
}

#[test]
fn ocr_lines_round_trip_by_page_and_reset_with_indexed_text() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    seed_doc(&conn, "d1");
    index_document_text_inner(&mut conn, "d1", "d1", &[ocr_chunk(2, "first")], true, false, ocr_batch(4, 3, 1)).unwrap();
    index_document_text_inner(&mut conn, "d1", "d1", &[ocr_chunk(4, "second")], false, true, ocr_batch(4, 5, 2)).unwrap();

    assert!(get_ocr_lines_inner(&conn, "d1", Some(1)).unwrap().is_empty());
    assert_eq!(get_ocr_lines_inner(&conn, "d1", Some(2)).unwrap(), vec![ocr_line("first")]);
    assert_eq!(get_ocr_lines_inner(&conn, "d1", Some(4)).unwrap(), vec![ocr_line("second")]);
    assert_eq!(get_ocr_lines_inner(&conn, "d1", None).unwrap(), vec![ocr_line("first")]);
    assert!(get_indexed_pdf_text_inner(&conn, "d1").unwrap().is_empty());

    index_document_text_inner(&mut conn, "d1", "d1", &[], true, false, ocr_batch(4, 1, 0)).unwrap();
    assert!(get_ocr_lines_inner(&conn, "d1", None).unwrap().is_empty());
    let count: i64 = conn.query_row("SELECT count(*) FROM doc_text WHERE document_id='d1'", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 0);
}

#[test]
fn ocr_lines_are_removed_when_text_source_changes_or_document_is_deleted() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    for id in ["native", "removed"] {
        seed_doc(&conn, id);
        index_document_text_inner(&mut conn, id, id, &[ocr_chunk(1, "OCR text")], true, true, ocr_batch(1, 2, 1)).unwrap();
        assert_eq!(get_ocr_lines_inner(&conn, id, Some(1)).unwrap(), vec![ocr_line("OCR text")]);
    }

    let native = TextChunk { locator: "1".into(), label: None, text: "Native text".into(), lines: None };
    index_document_text_inner(&mut conn, "native", "native", &[native], false, true, None).unwrap();
    assert_eq!(get_doc(&conn, "native").unwrap().text_source.as_deref(), Some("native"));
    assert!(get_ocr_lines_inner(&conn, "native", None).unwrap().is_empty());

    conn.execute("DELETE FROM documents WHERE id='removed'", []).unwrap();
    assert!(get_ocr_lines_inner(&conn, "removed", None).unwrap().is_empty());
}

#[test]
fn ocr_lines_clip_boxes_drop_invalid_lines_and_limit_page_size() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    seed_doc(&conn, "d1");
    let clipped = OcrLine { x: -0.125, y: 0.75, w: 0.875, h: 0.5, conf: 1.25, text: format!("{}é", "a".repeat(1_023)) };
    let mut lines = vec![ocr_line("  "), OcrLine { x: f32::NAN, ..ocr_line("invalid") }, clipped];
    lines.extend((0..2_001).map(|_| ocr_line("more text")));
    let chunk = TextChunk { lines: Some(lines), ..ocr_chunk(1, "Page body") };
    index_document_text_inner(&mut conn, "d1", "d1", &[chunk], true, true, ocr_batch(1, 2, 1)).unwrap();

    let stored = get_ocr_lines_inner(&conn, "d1", Some(1)).unwrap();
    assert_eq!(stored.len(), 2_000);
    assert_eq!(stored[0], OcrLine { x: 0.0, y: 0.75, w: 0.75, h: 0.25, conf: 1.0, text: "a".repeat(1_023) });
    assert_eq!(stored[1], ocr_line("more text"));
}

#[test]
fn old_text_chunk_json_accepts_missing_ocr_lines() {
    let chunk: TextChunk = serde_json::from_str(r#"{"locator":"1","label":"Page 1","text":"Original text"}"#).unwrap();
    assert_eq!(chunk.locator, "1");
    assert_eq!(chunk.text, "Original text");
    assert!(chunk.lines.is_none());
}

#[test]
fn corrupt_cover_is_reported_as_a_warning_not_swallowed() {
    let dir = tempfile::tempdir().unwrap();
    let covers = dir.path().join("covers");
    // Minimal EPUB whose declared cover image is not a real image.
    let epub = dir.path().join("broken-cover.epub");
    {
        let f = std::fs::File::create(&epub).unwrap();
        let mut z = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default();
        z.start_file("mimetype", opts).unwrap();
        z.write_all(b"application/epub+zip").unwrap();
        z.start_file("META-INF/container.xml", opts).unwrap();
        z.write_all(br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#).unwrap();
        z.start_file("OEBPS/content.opf", opts).unwrap();
        z.write_all(br#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Broken &vendor; Cover</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="img" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/></manifest><spine><itemref idref="c1"/></spine></package>"#).unwrap();
        z.start_file("OEBPS/c1.xhtml", opts).unwrap();
        z.write_all(b"<html><body><p>Some real chapter text to index.</p></body></html>").unwrap();
        z.start_file("OEBPS/cover.jpg", opts).unwrap();
        z.write_all(b"this is not a jpeg").unwrap();
        z.finish().unwrap();
    }
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, warning, .. } = import_one(&mut conn, &covers, &epub, &no_copy()).unwrap() else { panic!() };
    let doc = get_doc(&conn, &id).unwrap();
    assert_eq!(doc.title, "Broken &vendor; Cover");
    assert!(!doc.has_cover, "no cover file should be stored for a corrupt image");
    let w = warning.expect("a corrupt cover must surface as a warning");
    assert!(w.contains("Cover image"), "unexpected warning: {w}");
}

fn write_zip(path: &std::path::Path, parts: &[(&str, &[u8])]) {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    for &(name, data) in parts {
        zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap();
}

const OFFICE_CONTENT_TYPES: &[u8] = br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#;
const OFFICE_CORE: &[u8] = br#"
  <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
                     xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">
    <dc:title>  Office   &amp; Books </dc:title><dc:creator> Ada  Reader </dc:creator>
    <dc:description><![CDATA[ Notes about books ]]></dc:description>
    <dcterms:created>2026-02-03T00:00:00Z</dcterms:created><dc:language>en-GB</dc:language>
  </cp:coreProperties>"#;

#[test]
fn docx_indexes_word_paragraphs_and_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("reader.DOCX");
    let document = format!(
        r#"
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
        <w:body>
          <w:p><w:r><w:t>Prelude</w:t><w:tab/><w:t>tab</w:t><w:br/><w:t>break</w:t><w:cr/><w:t>return &vendor;</w:t></w:r></w:p>
          <w:p/>
          <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Inbox {}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
          <w:p><w:pPr><w:pStyle w:val="TITLE"/></w:pPr><w:r><w:t>Terms &amp; Limits</w:t></w:r></w:p>
          <w:p><w:r><w:t>Outer paragraph</w:t><w:drawing><mc:AlternateContent>
            <mc:Choice Requires="w"><w:txbxContent><w:p><w:r><w:t>Box text</w:t></w:r></w:p></w:txbxContent></mc:Choice>
            <mc:Fallback><w:txbxContent><w:p><w:r><w:t>Duplicate fallback</w:t></w:r></w:p></w:txbxContent></mc:Fallback>
          </mc:AlternateContent></w:drawing></w:r></w:p>
          <w:p><w:pPr><w:pStyle w:val="heading 2"/></w:pPr><w:r><w:t>Next chapter</w:t></w:r></w:p>
        </w:body>
      </w:document>"#,
        "a".repeat(2995)
    );
    let mut png = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(1, 1).write_to(&mut png, image::ImageFormat::Png).unwrap();
    write_zip(
        &path,
        &[
            ("[Content_Types].xml", OFFICE_CONTENT_TYPES),
            ("docProps/core.xml", OFFICE_CORE),
            ("docProps/thumbnail.jpeg", b"Corrupt image"),
            ("docProps/thumbnail.png", png.get_ref()),
            ("word/document.xml", document.as_bytes()),
        ],
    );
    assert_eq!(Format::from_path(&path), Some(Format::Docx));
    assert_eq!(sniff_format(&path), Some("docx"));
    let extracted = extract(&path, Format::Docx).unwrap();
    assert_eq!(extracted.title.as_deref(), Some("Office & Books"));
    assert_eq!(extracted.author.as_deref(), Some("Ada Reader"));
    assert_eq!(extracted.description.as_deref(), Some("Notes about books"));
    assert_eq!(extracted.published.as_deref(), Some("2026-02-03T00:00:00Z"));
    assert_eq!(extracted.language.as_deref(), Some("en-GB"));
    assert_eq!(extracted.cover.as_deref(), Some(png.get_ref().as_slice()));
    assert_eq!(extracted.page_count, Some(4));
    let chunks = extracted.chunks;
    assert_eq!(chunks[0].locator, "p0");
    assert_eq!(chunks[0].text, "Prelude\ttab\nbreak\nreturn &vendor;");
    assert_eq!(chunks[1].locator, "p2");
    assert_eq!(chunks[1].label.as_deref(), Some("Section 2"));
    assert_eq!(chunks[2].locator, "p3");
    assert_eq!(chunks[2].label.as_deref(), Some("Terms & Limits"));
    assert_eq!(chunks[2].text, "Terms & Limits\n\nOuter paragraph\n\nBox text");
    assert_eq!(chunks[3].locator, "p6");
    assert_eq!(chunks[3].label.as_deref(), Some("Next chapter"));

    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, pdf_pending, warning } = import_one(&mut conn, dir.path(), &path, &no_copy()).unwrap() else {
        panic!()
    };
    assert!(!pdf_pending);
    assert!(warning.is_none());
    let doc = get_doc(&conn, &id).unwrap();
    assert_eq!(doc.format, "docx");
    assert!(doc.has_cover);
    let hits = search_inner(&conn, "inbox", 10).unwrap().content;
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].locator, "p2");
}

#[test]
fn pptx_indexes_relationship_order_and_speaker_notes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("deck.pptx");
    let presentation = br#"
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst><p:sldId id="257" r:id="rId9"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
      </p:presentation>"#;
    let relationships = br#"
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId2" Target="/ppt/slides/slide1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide"/>
        <Relationship Id="rId9" Target="slides/slide2.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide"/>
      </Relationships>"#;
    let slide_rels = br#"
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId3" Target="../notesSlides/notesSlide7.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide"/>
      </Relationships>"#;
    let slide = |text: &str| {
        format!(
            r#"
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
             xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree><p:sp><p:txBody>{text}</p:txBody></p:sp></p:spTree></p:cSld>
      </p:sld>"#
        )
    };
    let slide_one = slide("<a:p><a:r><a:t>Second in the deck</a:t></a:r></a:p>");
    let slide_two =
        slide("<a:p><a:r><a:t>First</a:t></a:r><a:r><a:t> in the deck</a:t></a:r></a:p><a:p><a:r><a:t>Another paragraph</a:t></a:r></a:p>");
    let notes = br#"
      <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
               xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:fld><a:t>9</a:t></a:fld></a:p></p:txBody></p:sp>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Remember &amp; explain the chart.</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:notes>"#;
    write_zip(
        &path,
        &[
            ("[Content_Types].xml", OFFICE_CONTENT_TYPES),
            ("docProps/core.xml", OFFICE_CORE),
            ("docProps/thumbnail.wmf", b"Ignored metafile"),
            ("ppt/presentation.xml", presentation),
            ("ppt/_rels/presentation.xml.rels", relationships),
            ("ppt/slides/slide1.xml", slide_one.as_bytes()),
            ("ppt/slides/slide2.xml", slide_two.as_bytes()),
            ("ppt/slides/_rels/slide2.xml.rels", slide_rels),
            ("ppt/notesSlides/notesSlide7.xml", notes),
        ],
    );
    assert_eq!(Format::from_path(&path), Some(Format::Pptx));
    let extensionless = dir.path().join("picker-copy");
    std::fs::copy(&path, &extensionless).unwrap();
    assert_eq!(sniff_format(&extensionless), Some("pptx"));
    let comic = dir.path().join("comic");
    write_zip(&comic, &[("001.png", b"comic page")]);
    assert_eq!(sniff_format(&comic), Some("cbz"));

    let extracted = extract(&path, Format::Pptx).unwrap();
    assert_eq!(extracted.title.as_deref(), Some("Office & Books"));
    assert!(extracted.cover.is_none());
    assert_eq!(extracted.page_count, Some(2));
    assert_eq!(extracted.chunks[0].locator, "1");
    assert_eq!(extracted.chunks[0].label.as_deref(), Some("Slide 1"));
    assert_eq!(extracted.chunks[0].text, "First in the deck\nAnother paragraph\n\nNotes:\nRemember & explain the chart.");
    assert_eq!(extracted.chunks[1].locator, "2");
    assert_eq!(extracted.chunks[1].label.as_deref(), Some("Slide 2"));
    assert_eq!(extracted.chunks[1].text, "Second in the deck");
}

#[test]
fn cover_names_must_be_plain_files_inside_the_covers_folder() {
    use crate::filesystem::paths::{cover_file, is_cover_name};
    let dir = tempfile::tempdir().unwrap();
    let covers = dir.path().join("covers");
    std::fs::create_dir_all(&covers).unwrap();
    let outside = write_file(dir.path(), "outside.jpg", "not a cover");
    std::fs::write(covers.join("3f2a-b9.jpg"), "jpeg").unwrap();

    assert!(is_cover_name("0b6e0c7e-8d2a-4a8b-9b1e-2f0c1d2e3f40.jpg"));
    assert_eq!(cover_file(&covers, "3f2a-b9", "3f2a-b9.jpg"), Some(covers.join("3f2a-b9.jpg")));
    assert_eq!(cover_file(&covers, "other", "3f2a-b9.jpg"), None);
    let absolute = outside.to_string_lossy().into_owned();
    for bad in [
        "../outside.jpg",
        "..\\outside.jpg",
        "sub/x.jpg",
        "sub\\x.jpg",
        "..",
        ".jpg",
        "x.png",
        "x.jpg.tmp",
        "C:x.jpg",
        "",
        absolute.as_str(),
        "/etc/passwd",
        r"C:\Windows\win.ini",
        r"\\server\share\x.jpg",
    ] {
        assert!(!is_cover_name(bad), "{bad:?} was accepted");
        assert_eq!(cover_file(&covers, bad.trim_end_matches(".jpg"), bad), None, "{bad:?} was resolved");
    }
    assert_eq!(cover_file(&covers, "missing", "missing.jpg"), None);

    // A symlink inside the folder is not followed, even with a valid name.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, covers.join("link.jpg")).unwrap();
        assert_eq!(cover_file(&covers, "link", "link.jpg"), None);
    }
    // Creating symlinks on Windows needs Developer Mode; skip the check without it.
    #[cfg(windows)]
    if std::os::windows::fs::symlink_file(&outside, covers.join("link.jpg")).is_ok() {
        assert_eq!(cover_file(&covers, "link", "link.jpg"), None);
    }
    assert!(outside.exists());
}

#[test]
fn restore_keeps_only_cover_paths_owned_by_their_documents() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    for id in ["good", "absolute", "parent", "foreign", "none"] {
        seed_doc(&conn, id);
    }
    conn.execute_batch(
        "UPDATE documents SET cover_path = 'good.jpg' WHERE id = 'good';
         UPDATE documents SET cover_path = 'C:\\Users\\me\\important.docx' WHERE id = 'absolute';
         UPDATE documents SET cover_path = '../library.db' WHERE id = 'parent';
         UPDATE documents SET cover_path = 'good.jpg' WHERE id = 'foreign';",
    )
    .unwrap();
    assert_eq!(crate::commands::settings::restored_cover_names(&conn).unwrap(), ["good.jpg".to_string()].into(),);
    let cover =
        |id: &str| -> Option<String> { conn.query_row("SELECT cover_path FROM documents WHERE id = ?1", [id], |r| r.get(0)).unwrap() };
    assert_eq!(cover("good").as_deref(), Some("good.jpg"));
    assert_eq!(cover("absolute"), None);
    assert_eq!(cover("parent"), None);
    assert_eq!(cover("foreign"), None);
    assert_eq!(cover("none"), None);
    assert!(!get_doc(&conn, "absolute").unwrap().has_cover, "falls back to a generated cover");
}

#[test]
fn duplicate_cleanup_spares_files_a_document_points_to() {
    use crate::commands::documents::path_in_library;
    let dir = tempfile::tempdir().unwrap();
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let stored = write_file(dir.path(), "book.txt", "stored by an earlier import");
    let spare = write_file(dir.path(), "book (1).txt", "unused staged copy");
    import_one(&mut conn, &dir.path().join("covers"), &stored, &no_copy()).unwrap();
    assert!(path_in_library(&conn, &stored).unwrap());
    assert!(!path_in_library(&conn, &spare).unwrap());
    assert!(!path_in_library(&conn, &dir.path().join("gone.txt")).unwrap());
    // A relink keeps the old file_name but points the row at a new path.
    let moved = write_file(dir.path(), "renamed.txt", "stored by an earlier import");
    conn.execute("UPDATE documents SET path = ?1", [moved.to_string_lossy()]).unwrap();
    assert!(path_in_library(&conn, &moved).unwrap());
}

#[test]
fn copy_on_import_never_overwrites_a_stored_file() {
    let dir = tempfile::tempdir().unwrap();
    let lib = dir.path().join("lib");
    std::fs::create_dir_all(&lib).unwrap();
    let existing = write_file(&lib, "book.txt", "someone else's stored copy");
    let src_dir = dir.path().join("src");
    std::fs::create_dir_all(&src_dir).unwrap();
    let src = write_file(&src_dir, "book.txt", "a different book");
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let ImportOutcome::Imported { id, .. } =
        import_one(&mut conn, &dir.path().join("covers"), &src, &ImportOptions { copy_to: Some(lib.clone()) }).unwrap()
    else {
        panic!()
    };
    assert_eq!(std::fs::read_to_string(&existing).unwrap(), "someone else's stored copy");
    let doc = get_doc(&conn, &id).unwrap();
    assert_eq!(doc.file_name, "book (1).txt");
    assert_eq!(std::fs::read_to_string(&doc.path).unwrap(), "a different book");
}

#[test]
fn shorter_ocr_rerun_prunes_later_pages_and_clears_progress_only_on_completion() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    seed_doc(&conn, "d1");
    // Words chosen so no query is a prefix of another page's word ("old1x" vs "old10x").
    let old = |n: u32| format!("old{n}x");
    let new = |n: u32| format!("new{n}x");
    // A book OCR'd before, with old text on pages 1-10.
    let pages: Vec<TextChunk> = (1..=10).map(|n| ocr_chunk(n, &old(n))).collect();
    index_document_text_inner(&mut conn, "d1", "d1", &pages, true, true, ocr_batch(10, 11, 10)).unwrap();
    conn.execute("UPDATE documents SET page_count = 10 WHERE id = 'd1'", []).unwrap();

    // The replacement has six pages. Page 3 now reads as blank.
    let batch: Vec<TextChunk> =
        (1..=5).map(|n| if n == 3 { TextChunk { lines: None, ..ocr_chunk(3, "") } } else { ocr_chunk(n, &new(n)) }).collect();
    index_document_text_inner(&mut conn, "d1", "d1", &batch, false, false, ocr_batch(6, 6, 4)).unwrap();

    let hits = |conn: &rusqlite::Connection, q: &str| {
        search_inner(conn, q, 10).unwrap().content.into_iter().map(|c| c.locator).collect::<Vec<_>>()
    };
    for n in 6..=10 {
        assert_eq!(hits(&conn, &old(n)), vec![n.to_string()], "page {n} lost its text");
        assert_eq!(get_ocr_lines_inner(&conn, "d1", Some(n)).unwrap(), vec![ocr_line(&old(n))]);
    }
    for n in [1, 2, 4, 5] {
        assert!(hits(&conn, &old(n)).is_empty(), "page {n} kept stale text");
        assert_eq!(hits(&conn, &new(n)), vec![n.to_string()]);
    }
    assert!(hits(&conn, &old(3)).is_empty());
    assert!(get_ocr_lines_inner(&conn, "d1", Some(3)).unwrap().is_empty());
    let rows: i64 = conn.query_row("SELECT count(*) FROM doc_text WHERE document_id='d1'", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 9);
    assert_eq!(get_doc(&conn, "d1").unwrap().text_source.as_deref(), Some("ocr"));

    let checkpoint = |conn: &rusqlite::Connection| {
        conn.query_row("SELECT value FROM document_cache WHERE document_id = 'd1' AND key = ?1", [OCR_PROGRESS_KEY], |r| {
            r.get::<_, String>(0)
        })
        .ok()
        .map(|value| serde_json::from_str::<serde_json::Value>(&value).unwrap())
    };
    let saved = serde_json::json!({ "contentHash": "d1", "next": 6, "found": 4, "langs": ["eng"], "pageTotal": 6 });
    assert_eq!(checkpoint(&conn), Some(saved.clone()));

    let final_page = [ocr_chunk(6, &new(6))];
    conn.execute_batch(
        "CREATE TRIGGER block_checkpoint_delete BEFORE DELETE ON document_cache
        BEGIN SELECT RAISE(ABORT, 'test checkpoint failure'); END;",
    )
    .unwrap();
    assert!(index_document_text_inner(&mut conn, "d1", "d1", &final_page, false, true, ocr_batch(6, 7, 5)).is_err());
    assert_eq!(checkpoint(&conn), Some(saved));
    assert_eq!(hits(&conn, &old(10)), vec!["10"]);
    assert_eq!(get_ocr_lines_inner(&conn, "d1", Some(6)).unwrap(), vec![ocr_line(&old(6))]);

    conn.execute_batch("DROP TRIGGER block_checkpoint_delete").unwrap();
    assert!(index_document_text_inner(&mut conn, "d1", "wrong hash", &final_page, false, true, ocr_batch(6, 7, 5)).is_err());
    index_document_text_inner(&mut conn, "d1", "d1", &final_page, false, true, ocr_batch(6, 7, 5)).unwrap();
    assert_eq!(checkpoint(&conn), None);
    assert_eq!(hits(&conn, &new(6)), vec!["6"]);
    assert_eq!(get_ocr_lines_inner(&conn, "d1", Some(6)).unwrap(), vec![ocr_line(&new(6))]);
    for n in 7..=10 {
        assert!(hits(&conn, &old(n)).is_empty());
        assert!(get_ocr_lines_inner(&conn, "d1", Some(n)).unwrap().is_empty());
    }
}

#[test]
fn saving_a_position_reports_only_the_change_from_reading_to_completed() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    seed_doc(&conn, "d1");
    let set_status = |conn: &rusqlite::Connection, status: &str| {
        conn.execute("UPDATE documents SET status = ?1 WHERE id = 'd1'", [status]).unwrap();
    };
    let status = |conn: &rusqlite::Connection| {
        conn.query_row("SELECT status FROM documents WHERE id = 'd1'", [], |r| r.get::<_, String>(0)).unwrap()
    };

    set_status(&conn, "reading");
    assert!(!save_reading_position_inner(&mut conn, "d1", "9", 0.9).unwrap());
    assert_eq!(status(&conn), "reading");
    assert!(save_reading_position_inner(&mut conn, "d1", "10", 1.0).unwrap());
    assert_eq!(status(&conn), "completed");

    // Going back and reading the last page again is not a second finish.
    assert!(!save_reading_position_inner(&mut conn, "d1", "9", 0.9).unwrap());
    assert!(!save_reading_position_inner(&mut conn, "d1", "10", 1.0).unwrap());
    // A book put aside stays aside, and one being read again can be finished again.
    set_status(&conn, "on_hold");
    assert!(!save_reading_position_inner(&mut conn, "d1", "10", 1.0).unwrap());
    assert_eq!(status(&conn), "on_hold");
    set_status(&conn, "reading");
    assert!(save_reading_position_inner(&mut conn, "d1", "10", 1.0).unwrap());
}

#[test]
fn daily_stats_include_recorded_completions_and_highlight_creation_dates() {
    let mut conn = version_two_db();
    seed_doc(&conn, "legacy");
    conn.execute("UPDATE documents SET status = 'completed' WHERE id = 'legacy'", []).unwrap();
    crate::database::migrations::run(&mut conn).unwrap();
    seed_doc(&conn, "d1");
    conn.execute_batch(
        "UPDATE documents SET status = 'completed' WHERE id = 'd1';
         UPDATE documents SET status = 'completed', favorite = 1 WHERE id = 'd1';
         UPDATE documents SET status = 'reading' WHERE id = 'd1';
         UPDATE documents SET status = 'completed' WHERE id = 'd1';",
    )
    .unwrap();
    let completion_count: i64 = conn.query_row("SELECT count(*) FROM document_completions", [], |r| r.get(0)).unwrap();
    assert_eq!(completion_count, 2, "only transitions into completed are dated");
    assert_eq!(crate::commands::stats::totals(&conn).completed, 2, "the lifetime tile still counts legacy completions");

    // Give the events stable local dates so their day buckets can be checked
    // regardless of the time of day or the machine's time zone.
    conn.execute_batch(
        "UPDATE document_completions
         SET completed_at = unixepoch(date('now', 'localtime', CASE id WHEN 1 THEN '-8 days' ELSE '-1 day' END) || ' 12:00', 'utc') * 1000;
         INSERT INTO highlights (id, document_id, locator, anchor, text, created_at, updated_at)
         VALUES ('old', 'd1', '1', '{}', 'old highlight',
                 unixepoch(date('now', 'localtime', '-8 days') || ' 12:00', 'utc') * 1000,
                 unixepoch('now') * 1000),
                ('recent', 'd1', '2', '{}', 'new highlight',
                 unixepoch(date('now', 'localtime', '-1 day') || ' 12:00', 'utc') * 1000,
                 unixepoch('now') * 1000);",
    )
    .unwrap();
    let days = crate::commands::stats::activity(&conn, 14).unwrap();
    assert_eq!(days.len(), 14);
    for (index, day) in days.iter().enumerate() {
        let expected = i64::from(index == 5 || index == 12);
        assert_eq!((day.completed, day.highlights), (expected, expected), "{}", day.date);
    }
}

#[test]
fn epub_section_heading_uses_the_saved_cfi_and_omits_unknown_headings() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("book.epub");
    write_zip(
        &path,
        &[
            ("META-INF/container.xml", br#"<container><rootfile full-path="OPS/content.opf"/></container>"#),
            (
                "OPS/content.opf",
                br#"<package><manifest>
            <item id="first" href="first.xhtml" media-type="application/xhtml+xml"/>
            <item id="second" href="text/second.xhtml" media-type="application/xhtml+xml"/>
        </manifest><spine><itemref idref="first"/><itemref idref="second"/></spine></package>"#,
            ),
            ("OPS/first.xhtml", b"<html><body><p>Untitled text.</p></body></html>"),
            ("OPS/text/second.xhtml", b"<html><body><h2>The second chapter</h2></body></html>"),
        ],
    );
    let heading = |locator| crate::document_processing::epub::section_heading(&path, locator).unwrap();
    assert_eq!(heading("epubcfi(/6/4[second]!/4/2:0)").as_deref(), Some("The second chapter"));
    assert_eq!(heading("epubcfi(/6/2!/4/2:0)"), None);
    assert_eq!(heading("epubcfi(/6/8!/4/2:0)"), None);
    assert_eq!(heading("first.xhtml"), None);
}

#[test]
#[ignore = "set BOOKSHELF_OCR_BATCH to the Playwright raster test's ocr-batch.json"]
fn browser_ocr_batch_is_searchable_on_page_three() {
    let path = std::env::var_os("BOOKSHELF_OCR_BATCH").expect("provide the raster test output");
    let mut batch: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let chunks: Vec<TextChunk> = serde_json::from_value(batch["chunks"].take()).unwrap();
    let ocr: OcrBatch = serde_json::from_value(batch["ocr"].take()).unwrap();
    assert_eq!(ocr.page_total, 3);
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    conn.execute_batch("INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at) VALUES('scan','a.pdf','hash','pdf','a.pdf','Scan',1,1)").unwrap();
    index_document_text_inner(&mut conn, "scan", "hash", &[], true, true, None).unwrap();
    assert!(search_inner(&conn, "Lantern", 10).unwrap().content.is_empty());
    index_document_text_inner(&mut conn, "scan", "hash", &chunks, false, true, Some(ocr)).unwrap();
    let hits = search_inner(&conn, "Lantern", 10).unwrap().content;
    assert_eq!(hits.len(), 1);
    assert_eq!((&*hits[0].document_id, &*hits[0].locator), ("scan", "3"));
    assert_eq!(get_doc(&conn, "scan").unwrap().text_source.as_deref(), Some("ocr"));
}

#[test]
fn search_passages_ranks_or_queries_and_scopes_by_document() {
    use crate::commands::search::search_passages_inner;
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    conn.execute_batch(
        "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at,text_indexed,text_source)
         VALUES ('b1','a.pdf','h1','pdf','a.pdf','Whale Tale',1,1,1,'native'),
                ('b2','b.epub','h2','epub','b.epub','Desert Walk',1,1,1,'native');
         INSERT INTO doc_text(document_id,locator,label,text) VALUES
                ('b1','1','Page 1','The harbor was quiet before sunrise.'),
                ('b1','9','Page 9','A giant white whale surfaced beside the wooden boat near the reef.'),
                ('b2','ch1.xhtml','Chapter 1','The desert dunes stretched far beyond the oasis.');",
    )
    .unwrap();

    let all = search_passages_inner(&conn, "Where does the white whale appear?", None, 10).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].document_id, "b1");
    assert_eq!(all[0].locator, "9");

    let scoped = search_passages_inner(&conn, "whale oasis", Some("b2"), 10).unwrap();
    assert_eq!(scoped.len(), 1);
    assert_eq!(scoped[0].document_id, "b2");
    assert_eq!(scoped[0].locator, "ch1.xhtml");
}

#[test]
fn bookmarks_use_library_recency_or_document_reading_order() {
    use crate::commands::annotations::list_bookmarks_inner;
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    conn.execute_batch(
        "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
         VALUES ('a','a.pdf','ha','pdf','a.pdf','A',1,1), ('b','b.pdf','hb','pdf','b.pdf','B',1,1);
         INSERT INTO bookmarks(id,document_id,locator,label,sort_key,created_at)
         VALUES ('first','a','1','One',1,1), ('last','a','9','Nine',9,3), ('other','b','1','One',1,2);",
    )
    .unwrap();
    let ids = |doc| list_bookmarks_inner(&conn, doc).unwrap().into_iter().map(|b| b.id).collect::<Vec<_>>();
    assert_eq!(ids(None), ["last", "other", "first"]);
    assert_eq!(ids(Some("a")), ["first", "last"]);
    assert!(ids(Some("missing")).is_empty());
}

#[test]
fn get_document_text_orders_slices_counts_and_samples_across_formats() {
    use crate::commands::search::get_document_text_inner;
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    conn.execute_batch(
        "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
         VALUES ('pdf1','a.pdf','hp','pdf','a.pdf','PDF Book',1,1),
                ('ep1','b.epub','he','epub','b.epub','EPUB Book',1,1),
                ('dx1','c.docx','hd','docx','c.docx','Word Doc',1,1),
                ('txt1','d.txt','ht','txt','d.txt','Text',1,1);
         UPDATE documents SET page_count = 3 WHERE id = 'ep1';
         UPDATE documents SET page_count = 10 WHERE id = 'pdf1';
         INSERT INTO doc_text VALUES ('txt1','0',NULL,'abc📖 ending');
         -- Insert PDF pages out of order to verify numeric sorting
         INSERT INTO doc_text VALUES ('pdf1','10','Page 10','ten eleven twelve'),
                                     ('pdf1','2','Page 2','two three'),
                                     ('pdf1','1','Page 1','one');
         INSERT INTO doc_text VALUES ('ep1','ch1.xhtml','Ch 1','alpha beta'),
                                     ('ep1','ch2.xhtml','Ch 2','gamma delta epsilon'),
                                     ('ep1','ch3.xhtml','Ch 3','zeta');
         INSERT INTO doc_text VALUES ('dx1','p0','Intro','hello world'),
                                     ('dx1','p5','Body','middle section text'),
                                     ('dx1','p12','End','closing remarks');",
    )
    .unwrap();

    // PDF numeric order + total_words + [1, 10) slice
    let pdf_all = get_document_text_inner(&conn, "pdf1", None, None, false, 32).unwrap();
    assert_eq!(pdf_all.chunks.iter().map(|c| c.locator.as_str()).collect::<Vec<_>>(), vec!["1", "2", "10"]);
    assert_eq!(pdf_all.total_words, 6);
    let pdf_range = get_document_text_inner(&conn, "pdf1", Some("1"), Some("10"), false, 32).unwrap();
    assert_eq!(pdf_range.chunks.iter().map(|c| c.locator.as_str()).collect::<Vec<_>>(), vec!["1", "2"]);
    assert_eq!(pdf_range.slice_words, 3);
    assert_eq!(pdf_range.total_words, 6);

    // A recap stops before the current spine item, which can contain many unread pages.
    let epub_recap = get_document_text_inner(&conn, "ep1", None, Some("epubcfi(/6/4!/4/2)"), false, 32).unwrap();
    assert_eq!(epub_recap.chunks.iter().map(|c| c.locator.as_str()).collect::<Vec<_>>(), vec!["ch1.xhtml"]);
    assert_eq!(epub_recap.slice_words, 2);
    let recap = |id, end| get_document_text_inner(&conn, id, None, Some(end), true, 24);
    assert!(recap("ep1", "ch1.xhtml#intro").unwrap().chunks.is_empty());
    assert!(recap("ep1", "missing.xhtml").is_err());
    assert!(recap("ep1", "epubcfi(/6/10!/4/2)").is_err());
    conn.execute("UPDATE documents SET page_count = 4 WHERE id = 'ep1'", []).unwrap();
    assert!(recap("ep1", "epubcfi(/6/4!/4/2)").is_err());
    assert_eq!(recap("ep1", "ch2.xhtml").unwrap().chunks.len(), 1);

    // Malformed positions and legacy Word scroll fractions must not return the whole book.
    assert!(recap("dx1", "0.400000").is_err());
    assert!(recap("dx1", "p-1").is_err());
    assert!(recap("pdf1", "unknown").is_err());
    assert!(recap("pdf1", "11").is_err());
    assert_eq!(get_document_text_inner(&conn, "pdf1", Some("10"), Some("11"), false, 32).unwrap().chunks.len(), 1);
    conn.execute("UPDATE documents SET page_count = NULL WHERE id = 'pdf1'", []).unwrap();
    assert!(recap("pdf1", "11").is_err());
    assert_eq!(recap("pdf1", "10").unwrap().chunks.len(), 3);
    assert!(recap("txt1", "c?").is_err());
    assert!(recap("txt1", "c-1").is_err());
    assert!(recap("txt1", "c9999999").is_err());
    assert_eq!(recap("pdf1", "2@0.5").unwrap().chunks.len(), 2);
    assert_eq!(recap("dx1", "p7@0").unwrap().chunks.len(), 1);
    assert_eq!(recap("txt1", "c5").unwrap().chunks[0].text, "abc📖");
    assert_eq!(recap("txt1", "c4").unwrap().chunks[0].text, "abc");
    assert!(recap("txt1", "c0").unwrap().chunks.is_empty());

    // EPUB href with fragment range
    let epub_ch2 = get_document_text_inner(&conn, "ep1", Some("ch2.xhtml#top"), Some("ch3.xhtml"), false, 32).unwrap();
    assert_eq!(epub_ch2.chunks.len(), 1);
    assert_eq!(epub_ch2.chunks[0].locator, "ch2.xhtml");

    // DOCX p5@0..p12@0 slice
    let docx_mid = get_document_text_inner(&conn, "dx1", Some("p5@0"), Some("p12@0"), false, 32).unwrap();
    assert_eq!(docx_mid.chunks.len(), 1);
    assert_eq!(docx_mid.chunks[0].locator, "p5");

    // Uniform sampling caps chunks evenly (first and last kept)
    let sampled = get_document_text_inner(&conn, "ep1", None, None, true, 2).unwrap();
    assert!(sampled.truncated);
    assert_eq!(sampled.chunks.iter().map(|c| c.locator.as_str()).collect::<Vec<_>>(), vec!["ch1.xhtml", "ch3.xhtml"]);
}

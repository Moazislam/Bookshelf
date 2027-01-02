mod merge;

use super::with_mode;
use crate::commands::collections::{delete_collection_inner, set_document_tags_inner, set_note_tags_inner};
use crate::commands::documents::{
    ImportOptions, ImportOutcome, OcrBatch, PdfMeta, finalize_pdf_import_inner, get_doc, import_one, index_document_text_inner,
    relink_document_inner,
};
use crate::commands::reading::save_reading_position_inner;
use crate::commands::settings::restore_from;
use crate::database::{Db, migrations};
use crate::document_processing::{Format, hash};
use crate::models::{OcrLine, TextChunk};
use crate::state::AppState;
use rusqlite::{Connection, params};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;

const BOOK: &str = "INSERT INTO documents (id, path, hash, format, file_name, title, added_at, updated_at)
                    VALUES ('d', 'x.pdf', 'book', 'pdf', 'x.pdf', 'X', 10, 20);";

fn number(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn string(conn: &Connection, sql: &str) -> String {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

fn seq(conn: &Connection) -> i64 {
    number(conn, "SELECT seq FROM sync_state")
}

fn clocks(conn: &Connection, table: &str, key: &str) -> Vec<(String, i64)> {
    conn.prepare("SELECT field, clock FROM sync_clock WHERE tbl = ?1 AND key = ?2 ORDER BY field")
        .unwrap()
        .query_map([table, key], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn fields(conn: &Connection, table: &str, key: &str) -> Vec<String> {
    clocks(conn, table, key).into_iter().map(|(field, _)| field).collect()
}

fn import(conn: &mut Connection, path: &Path) -> String {
    let result = import_one(conn, path.parent().unwrap(), path, &ImportOptions { copy_to: None }).unwrap();
    let ImportOutcome::Imported { id, .. } = result else { panic!("Expected a new book") };
    id
}

#[test]
fn import_and_pdf_metadata_respect_user_edits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Original.pdf");
    fs::write(&path, "%PDF-1.4 sample").unwrap();
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let id = import(&mut conn, &path);
    let doc = get_doc(&conn, &id).unwrap();
    let key = &doc.content_hash;
    assert_eq!(fields(&conn, "documents", key), [""]);
    assert_eq!(seq(&conn), 1);
    let finalize = || {
        let meta = PdfMeta {
            title: Some("Embedded title".into()),
            author: Some("Author".into()),
            description: Some("Summary".into()),
            published: Some("1999".into()),
            page_count: 5,
        };
        finalize_pdf_import_inner(&conn, dir.path(), &id, key, meta, None).unwrap()
    };
    assert_eq!(finalize().title, "Embedded title");
    let initial = clocks(&conn, "documents", key);
    assert_eq!(fields(&conn, "documents", key), ["", "author", "description", "published", "title"]);
    assert!(initial[0].1 > 1 && initial[1..].iter().all(|(_, stamp)| *stamp == 1));
    conn.execute("UPDATE documents SET title = ?1, author = NULL, description = NULL, published = NULL", [&doc.title]).unwrap();
    let edited = clocks(&conn, "documents", key);
    assert!(edited.iter().all(|(_, stamp)| *stamp > 1));
    let before = seq(&conn);
    let result = finalize();
    assert_eq!(result.title, doc.title);
    assert!(result.author.is_none() && result.description.is_none() && result.published.is_none());
    assert_eq!(clocks(&conn, "documents", key), edited);
    assert_eq!(seq(&conn), before);
    assert_eq!(string(&conn, "SELECT mode FROM sync_state"), "user");
}

const COLLECTION: &str = "INSERT INTO collections (id, name, created_at) VALUES ('c', 'Shelf', 11);";
const TAG: &str = "INSERT INTO tags (id, name) VALUES ('t', 'Tag');";
const HIGHLIGHT: &str = "INSERT INTO highlights (id, document_id, locator, anchor, text, created_at, updated_at)
                         VALUES ('h', 'd', '1', '{}', 'Quote', 12, 12);";
const NOTE: &str = "INSERT INTO notes (id, created_at, updated_at) VALUES ('n', 13, 13);";
const BOOKMARK: &str = "INSERT INTO bookmarks (id, document_id, locator, label, created_at) VALUES ('b', 'd', '1', 'Page', 14);";
const SESSION: &str = "INSERT INTO reading_sessions (document_id, started_at, ended_at, active_seconds, pages_read)
                       VALUES ('d', 15, 3015, 3, 2);";
const COMPLETION: &str = "INSERT INTO document_completions (document_id, completed_at) VALUES ('d', 16);";
const SHELF_LINK: &str = "INSERT INTO document_collections VALUES ('d', 'c', 17);";
const TAG_LINK: &str = "INSERT INTO document_tags VALUES ('d', 't');";
const NOTE_LINK: &str = "INSERT INTO note_tags VALUES ('n', 't');";

fn seed(conn: &Connection, statements: &[&str]) {
    for statement in statements {
        conn.execute_batch(statement).unwrap();
    }
}

fn tombstones(conn: &Connection) -> Vec<(String, String)> {
    conn.prepare("SELECT tbl, key FROM sync_tombstones ORDER BY seq")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

#[test]
fn editable_rows_track_only_changed_fields_and_revive_after_delete() {
    for (table, key, setup, insert, change, expected) in [
        (
            "documents",
            "book",
            &[][..],
            BOOK,
            "UPDATE documents SET title = 'Y', author = 'A', description = 'D', publisher = 'P', published = '2020',
             language = 'en', status = 'reading', favorite = 1, added_at = 3, opened_at = 4, hash = 'relinked', progress = 0.5",
            &[
                "",
                "added_at",
                "author",
                "content",
                "description",
                "favorite",
                "language",
                "opened_at",
                "position",
                "published",
                "publisher",
                "status",
                "title",
            ][..],
        ),
        (
            "collections",
            "c",
            &["INSERT INTO collections (id, name, created_at) VALUES ('p', 'Parent', 10)"],
            COLLECTION,
            "UPDATE collections SET parent_id = 'p', name = 'Child', description = 'D', icon = 'star', color = 'red', sort_order = 2 WHERE id = 'c'",
            &["", "color", "description", "icon", "name", "parent_id", "sort_order"],
        ),
        ("tags", "t", &[], TAG, "UPDATE tags SET name = 'TAG', color = 'blue'", &["", "color", "name"]),
        (
            "highlights",
            "h",
            &[BOOK],
            HIGHLIGHT,
            "UPDATE highlights SET color = 'green', comment = 'Comment', text = 'New quote', updated_at = 19",
            &["", "color", "comment", "text", "updated_at"],
        ),
        (
            "notes",
            "n",
            &[BOOK, HIGHLIGHT],
            NOTE,
            "UPDATE notes SET document_id = 'd', highlight_id = 'h', title = 'Title', body = 'Text', pinned = 1, updated_at = 21",
            &["", "body", "document_id", "highlight_id", "pinned", "title", "updated_at"],
        ),
        (
            "bookmarks",
            "b",
            &[BOOK],
            BOOKMARK,
            "UPDATE bookmarks SET label = 'Other', description = 'D', locator = '3', sort_key = 1",
            &["", "description", "label", "locator", "sort_key"],
        ),
    ] {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        seed(&conn, setup);
        let start = seq(&conn);
        conn.execute_batch(insert).unwrap();
        assert_eq!(fields(&conn, table, key), [""], "{table}");
        let presence = clocks(&conn, table, key)[0].1;
        conn.execute_batch(change).unwrap();
        assert_eq!(fields(&conn, table, key), expected, "{table}");
        assert_eq!(seq(&conn) - start, expected.len() as i64);
        let changed = clocks(&conn, table, key);
        assert_eq!(changed[0].1, presence);
        assert!(changed[1..].iter().all(|(_, stamp)| *stamp > presence));
        conn.execute_batch(change).unwrap();
        assert_eq!(clocks(&conn, table, key), changed);
        assert_eq!(seq(&conn) - start, expected.len() as i64);
        let id = if table == "documents" { "d" } else { key };
        conn.execute(&format!("DELETE FROM {table} WHERE id = ?1"), [id]).unwrap();
        assert!(clocks(&conn, table, key).is_empty());
        assert_eq!(tombstones(&conn), [(table.into(), key.into())]);
        let removed = number(&conn, "SELECT clock FROM sync_tombstones");
        assert!(changed.iter().all(|(_, stamp)| *stamp < removed));
        assert_eq!(
            number(&conn, "SELECT count(*) FROM sync_tombstones t JOIN sync_state s ON t.origin = s.device_id AND t.seq = s.seq"),
            1
        );
        conn.execute_batch(insert).unwrap();
        assert!(tombstones(&conn).is_empty());
        assert_eq!(fields(&conn, table, key), [""]);
        assert!(clocks(&conn, table, key)[0].1 > removed);
    }
}

#[test]
fn links_use_stable_keys_and_only_track_membership() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    seed(&conn, &[BOOK, COLLECTION, TAG, NOTE, "UPDATE documents SET hash = 'other'"]);
    for (table, key, insert, update) in [
        ("document_collections", "book|c", SHELF_LINK, "UPDATE document_collections SET added_at = 40"),
        ("document_tags", "book|t", TAG_LINK, "UPDATE document_tags SET tag_id = tag_id"),
        ("note_tags", "n|t", NOTE_LINK, "UPDATE note_tags SET note_id = note_id"),
    ] {
        let start = seq(&conn);
        seed(&conn, &[insert, update, update]);
        assert_eq!(seq(&conn), start + 1);
        assert_eq!(fields(&conn, table, key), [""]);
        conn.execute(&format!("DELETE FROM {table}"), []).unwrap();
        assert_eq!(tombstones(&conn), [(table.into(), key.into())]);
        assert!(clocks(&conn, table, key).is_empty());
        let removed = number(&conn, "SELECT clock FROM sync_tombstones");
        conn.execute_batch(insert).unwrap();
        assert!(tombstones(&conn).is_empty());
        assert!(clocks(&conn, table, key)[0].1 > removed);
        assert_eq!(seq(&conn), start + 3);
    }
}

#[test]
fn history_events_have_distinct_ids_and_only_presence() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    conn.execute_batch(BOOK).unwrap();
    for (table, insert, update) in [
        ("reading_sessions", SESSION, "UPDATE reading_sessions SET pages_read = 7"),
        ("document_completions", COMPLETION, "UPDATE document_completions SET completed_at = 12"),
    ] {
        let start = seq(&conn);
        seed(&conn, &[insert, insert, update, update]);
        let first = string(&conn, &format!("SELECT sync_id FROM {table} ORDER BY id LIMIT 1"));
        let second = string(&conn, &format!("SELECT sync_id FROM {table} ORDER BY id DESC LIMIT 1"));
        assert!(!first.is_empty() && !second.is_empty() && first != second);
        assert_eq!(fields(&conn, table, &first), [""]);
        assert_eq!(fields(&conn, table, &second), [""]);
        conn.execute(&format!("DELETE FROM {table}"), []).unwrap();
        assert_eq!(seq(&conn), start + 2);
        assert_eq!(number(&conn, "SELECT count(*) FROM sync_clock"), 1);
        assert!(tombstones(&conn).is_empty());
    }
}

#[test]
fn queue_tracks_only_its_value() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    conn.execute_batch("INSERT INTO settings VALUES ('theme', '1'); UPDATE settings SET value = '2'; DELETE FROM settings;").unwrap();
    assert_eq!(seq(&conn), 0);
    let set = "INSERT INTO settings VALUES ('library.queue', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value";
    conn.execute(set, ["[]"]).unwrap();
    assert_eq!(fields(&conn, "settings", "library.queue"), ["value"]);
    conn.execute(set, ["[1]"]).unwrap();
    conn.execute(set, ["[1]"]).unwrap();
    assert_eq!(seq(&conn), 2);
    conn.execute("DELETE FROM settings", []).unwrap();
    assert_eq!(number(&conn, "SELECT count(*) FROM sync_clock"), 0);
    assert!(tombstones(&conn).is_empty());
}

#[test]
fn position_is_one_document_field_across_both_tables() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    conn.execute_batch(BOOK).unwrap();
    let stamp = |c: &Connection| clocks(c, "documents", "book")[1].1;
    save_reading_position_inner(&mut conn, "d", "1", 0.0).unwrap();
    let first = stamp(&conn);
    save_reading_position_inner(&mut conn, "d", "2", 0.4).unwrap();
    assert_eq!(fields(&conn, "documents", "book"), ["", "position"]);
    assert_eq!(number(&conn, "SELECT count(*) FROM sync_clock"), 2);
    assert!(stamp(&conn) > first);
    let before = seq(&conn);
    save_reading_position_inner(&mut conn, "d", "2", 0.4).unwrap();
    assert_eq!(seq(&conn), before);
    for update in
        ["UPDATE reading_positions SET locator = '3'", "UPDATE reading_positions SET progress = 0.7", "UPDATE documents SET progress = 1"]
    {
        let prev = stamp(&conn);
        conn.execute_batch(update).unwrap();
        assert!(stamp(&conn) > prev);
    }
    conn.execute("DELETE FROM documents", []).unwrap();
    assert_eq!(number(&conn, "SELECT count(*) FROM sync_clock"), 0);
    assert_eq!(tombstones(&conn), [("documents".into(), "book".into())]);
}

#[test]
fn document_delete_covers_children_and_clears_note_references() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    seed(&conn, &[BOOK, COLLECTION, TAG, NOTE, HIGHLIGHT, BOOKMARK, SHELF_LINK, TAG_LINK, NOTE_LINK, SESSION, COMPLETION]);
    conn.execute_batch(
        "UPDATE documents SET hash = 'second';
         INSERT INTO reading_positions VALUES ('d', '2', 0.4, 30);
         UPDATE highlights SET comment = 'Comment';
         UPDATE bookmarks SET label = 'B';
         UPDATE notes SET document_id = 'd', highlight_id = 'h', body = 'Keep';",
    )
    .unwrap();
    let start = seq(&conn);
    conn.execute("DELETE FROM documents", []).unwrap();
    assert_eq!(seq(&conn), start + 1);
    assert_eq!(tombstones(&conn), [("documents".into(), "book".into())]);
    assert_eq!(number(&conn, "SELECT count(*) FROM notes WHERE document_id IS NULL AND highlight_id IS NULL"), 1);
    assert_eq!(fields(&conn, "notes", "n"), ["", "body"]);
    assert_eq!(fields(&conn, "note_tags", "n|t"), [""]);
    assert_eq!(fields(&conn, "collections", "c"), [""]);
    assert_eq!(fields(&conn, "tags", "t"), [""]);
    assert_eq!(number(&conn, "SELECT count(*) FROM sync_clock"), 5);
}

#[test]
fn deleting_either_link_parent_never_tombstones_the_link() {
    for (table, id, links) in [
        ("collections", "c", &["document_collections"][..]),
        ("tags", "t", &["document_tags", "note_tags"]),
        ("notes", "n", &["note_tags"]),
    ] {
        let db = Db::open_in_memory().unwrap();
        let mut conn = db.conn();
        seed(&conn, &[BOOK, COLLECTION, TAG, NOTE, SHELF_LINK, TAG_LINK, NOTE_LINK]);
        let start = seq(&conn);
        if table == "collections" {
            delete_collection_inner(&mut conn, id).unwrap();
        } else {
            conn.execute(&format!("DELETE FROM {table}"), []).unwrap();
        }
        assert_eq!(seq(&conn), start + 1);
        assert_eq!(tombstones(&conn), [(table.into(), id.into())]);
        for link in links {
            assert_eq!(number(&conn, &format!("SELECT count(*) FROM sync_clock WHERE tbl = '{link}'")), 0);
        }
        assert_eq!(number(&conn, "SELECT count(*) FROM sync_clock"), 6 - links.len() as i64);
    }
}

#[test]
fn explicit_nulls_are_edits_but_cascaded_nulls_drop_the_field_clock() {
    let db = Db::open_in_memory().unwrap();
    let conn = db.conn();
    seed(&conn, &[BOOK, COLLECTION, HIGHLIGHT, NOTE]);
    conn.execute_batch(
        "INSERT INTO collections (id, name, created_at) VALUES ('child', 'Child', 1);
         UPDATE collections SET parent_id = 'c' WHERE id = 'child';
         UPDATE notes SET document_id = 'd', highlight_id = 'h';",
    )
    .unwrap();
    let start = seq(&conn);
    conn.execute_batch("UPDATE collections SET parent_id = NULL; UPDATE notes SET document_id = NULL, highlight_id = NULL;").unwrap();
    assert_eq!(seq(&conn), start + 3);
    assert_eq!(fields(&conn, "collections", "child"), ["", "parent_id"]);
    assert_eq!(fields(&conn, "notes", "n"), ["", "document_id", "highlight_id"]);
    conn.execute_batch(
        "UPDATE collections SET parent_id = 'c' WHERE id = 'child';
         UPDATE notes SET document_id = 'd', highlight_id = 'h';
         DELETE FROM collections WHERE id = 'c';
         DELETE FROM highlights;",
    )
    .unwrap();
    assert_eq!(seq(&conn), start + 8);
    assert_eq!(fields(&conn, "collections", "child"), [""]);
    assert_eq!(fields(&conn, "notes", "n"), ["", "document_id"]);
    assert_eq!(tombstones(&conn), [("collections".into(), "c".into()), ("highlights".into(), "h".into())]);
}

#[test]
fn setting_tags_writes_only_the_difference() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    seed(&conn, &[BOOK, NOTE, TAG, "INSERT INTO tags (id, name) VALUES ('u', 'Other')"]);
    for (id, table, prefix) in [("d", "document_tags", "book"), ("n", "note_tags", "n")] {
        let set = if id == "d" { set_document_tags_inner } else { set_note_tags_inner };
        let start = seq(&conn);
        let key = format!("{prefix}|t");
        set(&mut conn, id, &["t".into()]).unwrap();
        let original = clocks(&conn, table, &key);
        set(&mut conn, id, &["t".into()]).unwrap();
        assert_eq!(seq(&conn), start + 1);
        set(&mut conn, id, &["u".into(), "t".into(), "t".into()]).unwrap();
        assert_eq!(seq(&conn), start + 2);
        assert_eq!(clocks(&conn, table, &key), original);
        assert_eq!(fields(&conn, table, &format!("{prefix}|u")), [""]);
        set(&mut conn, id, &["u".into()]).unwrap();
        assert_eq!(seq(&conn), start + 3);
        assert!(clocks(&conn, table, &key).is_empty());
        assert_eq!(tombstones(&conn).last(), Some(&(table.into(), key)));
    }
}

#[test]
fn applying_skips_tracking_and_completion_and_mode_survives_errors_and_rollback() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let mut tx = conn.transaction().unwrap();
    with_mode(&mut tx, "applying", |c| {
        c.execute_batch(BOOK)?;
        c.execute_batch(TAG)?;
        c.execute_batch("UPDATE documents SET status = 'completed'; DELETE FROM tags;")?;
        Ok(())
    })
    .unwrap();
    assert_eq!(string(&tx, "SELECT mode FROM sync_state"), "user");
    assert_eq!(string(&tx, "SELECT status FROM documents"), "completed");
    assert_eq!(number(&tx, "SELECT count(*) FROM document_completions"), 0);
    assert_eq!(seq(&tx), 0);
    assert_eq!(number(&tx, "SELECT count(*) FROM sync_clock"), 0);
    assert!(tombstones(&tx).is_empty());
    let result = with_mode(&mut tx, "derived", |c| {
        c.execute("UPDATE documents SET status = 'invalid'", [])?;
        Ok(())
    });
    assert!(result.is_err());
    assert_eq!(string(&tx, "SELECT mode FROM sync_state"), "user");
    tx.execute_batch("UPDATE documents SET status = 'reading'; UPDATE documents SET status = 'completed';").unwrap();
    assert_eq!(number(&tx, "SELECT count(*) FROM document_completions"), 1);
    assert_eq!(fields(&tx, "document_completions", &string(&tx, "SELECT sync_id FROM document_completions")), [""]);
    tx.rollback().unwrap();
    assert_eq!(string(&conn, "SELECT mode FROM sync_state"), "user");
    assert_eq!(seq(&conn), 0);
}

#[test]
fn future_clock_is_monotonic_and_derived_updates_never_lower_user_clocks() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let mut tx = conn.transaction().unwrap();
    let future = 4_000_000_000_000_i64;
    tx.execute("UPDATE sync_state SET clock = ?1", [future]).unwrap();
    seed(&tx, &[BOOK, "UPDATE documents SET title = 'User'"]);
    assert_eq!(clocks(&tx, "documents", "book"), [("".into(), future + 1), ("title".into(), future + 2)]);
    for author in ["A", "B"] {
        with_mode(&mut tx, "derived", |c| {
            c.execute("UPDATE documents SET title = ?1, author = ?1", [author])?;
            Ok(())
        })
        .unwrap();
    }
    assert_eq!(seq(&tx), 4);
    assert_eq!(clocks(&tx, "documents", "book"), [("".into(), future + 1), ("author".into(), 1), ("title".into(), future + 2)]);
    tx.execute("UPDATE documents SET favorite = 1", []).unwrap();
    assert_eq!(number(&tx, "SELECT clock FROM sync_clock WHERE field = 'favorite'"), future + 3);
    assert_eq!(number(&tx, "SELECT count(*) FROM sync_clock WHERE origin <> (SELECT device_id FROM sync_state)"), 0);
    tx.execute("DELETE FROM documents", []).unwrap();
    assert_eq!(number(&tx, "SELECT clock FROM sync_tombstones"), future + 4);
    with_mode(&mut tx, "derived", |c| {
        c.execute_batch(BOOK)?;
        Ok(())
    })
    .unwrap();
    assert_eq!(clocks(&tx, "documents", "book"), [("".into(), future + 5)]);
    assert!(tombstones(&tx).is_empty());
    tx.commit().unwrap();
}

#[test]
fn relink_keeps_identity_and_reimport_avoids_the_original_key() {
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("original.txt");
    let replacement = dir.path().join("replacement.txt");
    fs::write(&original, "First edition").unwrap();
    fs::write(&replacement, "Second edition").unwrap();
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    let id = import(&mut conn, &original);
    let key = hash::file_hash(&original).unwrap();
    let digest = hash::file_hash(&replacement).unwrap();
    relink_document_inner(&mut conn, &id, &replacement, Format::Txt, &digest, true).unwrap();
    assert_eq!(string(&conn, "SELECT sync_key FROM documents"), key);
    assert_eq!(fields(&conn, "documents", &key), ["", "content"]);
    assert_eq!(seq(&conn), 2);
    assert!(conn.execute("UPDATE documents SET sync_key = hash", []).is_err());
    let other = import(&mut conn, &original);
    let other_key: String =
        conn.query_row("SELECT sync_key FROM documents WHERE id = ?1 AND hash = ?2", params![other, key], |r| r.get(0)).unwrap();
    assert_ne!(key, other_key);
    assert_eq!(fields(&conn, "documents", &other_key), [""]);
    assert_eq!(seq(&conn), 3);
}

#[test]
fn text_ocr_and_local_document_data_do_not_log_changes() {
    let db = Db::open_in_memory().unwrap();
    let mut conn = db.conn();
    conn.execute_batch(BOOK).unwrap();
    let mut chunk = TextChunk { locator: "1".into(), label: None, text: "Native".into(), lines: None };
    index_document_text_inner(&mut conn, "d", "book", std::slice::from_ref(&chunk), true, true, None).unwrap();
    chunk.lines = Some(vec![OcrLine { x: 0.1, y: 0.2, w: 0.3, h: 0.1, text: "Text".into(), conf: 0.9 }]);
    let batch = || Some(OcrBatch { page_total: 1, found: 1, next: 2, langs: vec!["eng".into()] });
    index_document_text_inner(&mut conn, "d", "book", &[chunk], false, false, batch()).unwrap();
    index_document_text_inner(&mut conn, "d", "book", &[], false, true, batch()).unwrap();
    assert_eq!(number(&conn, "SELECT count(*) FROM ocr_lines"), 1);
    assert_eq!(string(&conn, "SELECT text_source FROM documents"), "ocr");
    conn.execute_batch(
        "UPDATE documents SET path = 'other', file_name = 'new.pdf', cover_path = 'cover.jpg', missing = 1,
         metadata_ready = 1, file_size = 999, page_count = 8, updated_at = 100;",
    )
    .unwrap();
    assert_eq!(seq(&conn), 1);
    assert_eq!(fields(&conn, "documents", "book"), [""]);
}

#[test]
fn reopening_skips_unchanged_triggers_and_replaces_an_old_spec() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test.db");
    let open = || Db::open(&path).unwrap();
    let identity = |c: &Connection| string(c, "SELECT device_id || '|' || epoch FROM sync_state");
    let db = open();
    let ids = identity(&db.conn());
    let version = number(&db.conn(), "PRAGMA schema_version");
    drop(db);
    let db = open();
    assert_eq!(number(&db.conn(), "PRAGMA schema_version"), version);
    assert_eq!(number(&db.conn(), "SELECT total_changes()"), 0);
    assert_eq!(identity(&db.conn()), ids);
    db.conn()
        .execute_batch(
            "DROP TRIGGER sync_documents_insert;
         CREATE TRIGGER sync_obsolete AFTER INSERT ON documents BEGIN SELECT 1; END;
         UPDATE sync_state SET trigger_fingerprint = 'old';",
        )
        .unwrap();
    drop(db);
    let db = open();
    let mut conn = db.conn();
    assert!(number(&conn, "PRAGMA schema_version") > version);
    assert_eq!(number(&conn, "SELECT count(*) FROM sqlite_schema WHERE name = 'sync_obsolete'"), 0);
    assert_eq!(identity(&conn), ids);
    conn.execute_batch(BOOK).unwrap();
    assert_eq!(seq(&conn), 1);
    assert!(conn.execute("DELETE FROM sync_state", []).is_err());
    conn.execute("UPDATE sync_state SET epoch = ''", []).unwrap();
    migrations::run(&mut conn).unwrap();
    assert_ne!(identity(&conn), ids);
    assert!(!string(&conn, "SELECT epoch FROM sync_state").is_empty());
    assert_eq!(string(&conn, "SELECT device_id FROM sync_state"), ids.split('|').next().unwrap());
}

#[test]
fn restore_keeps_live_device_and_greater_clock_and_renews_epoch() {
    let dir = tempfile::tempdir().unwrap();
    let live =
        AppState { db: Arc::new(Db::open_in_memory().unwrap()), data_dir: dir.path().to_owned(), covers_dir: dir.path().join("covers") };
    let device = string(&live.db.conn(), "SELECT device_id FROM sync_state");
    let mut epoch = string(&live.db.conn(), "SELECT epoch FROM sync_state");
    let source = dir.path().join("source.db");
    let staged = Db::open(&source).unwrap();
    staged.conn().execute_batch(BOOK).unwrap();
    staged.conn().execute("INSERT INTO sync_cursors VALUES ('peer','old',10)", []).unwrap();
    staged.conn().execute("UPDATE sync_state SET clock = 4000000000000, mode = 'derived'", []).unwrap();
    let archived_epoch = string(&staged.conn(), "SELECT epoch FROM sync_state");
    drop(staged);
    let archive = dir.path().join("backup.zip");
    let mut zip = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
    zip.start_file("library.db", zip::write::SimpleFileOptions::default()).unwrap();
    zip.write_all(&fs::read(source).unwrap()).unwrap();
    zip.finish().unwrap();
    for clock in [100, 5_000_000_000_000_i64] {
        live.db.conn().execute("UPDATE sync_state SET clock = ?1", [clock]).unwrap();
        restore_from(&live, &archive).unwrap();
        let conn = live.db.conn();
        let new_epoch = string(&conn, "SELECT epoch FROM sync_state");
        assert_ne!(epoch, new_epoch);
        assert_ne!(archived_epoch, new_epoch);
        epoch = new_epoch;
        assert_eq!(string(&conn, "SELECT device_id FROM sync_state"), device);
        assert_eq!(number(&conn, "SELECT count(*) FROM sync_cursors"), 0);
        assert_eq!(string(&conn, "SELECT mode FROM sync_state"), "user");
        assert_eq!(number(&conn, "SELECT clock FROM sync_state"), clock.max(4_000_000_000_000));
        conn.execute("UPDATE documents SET title = 'After restore'", []).unwrap();
        assert_eq!(string(&conn, "SELECT origin FROM sync_clock WHERE field = 'title'"), device);
    }
}

fn version_five(path: &Path) {
    let conn = Connection::open(path).unwrap();
    seed(
        &conn,
        &[
            "PRAGMA foreign_keys = OFF;",
            include_str!("../../migrations/001_init.sql"),
            include_str!("../../migrations/002_text_source.sql"),
            include_str!("../../migrations/003_office_formats.sql"),
            include_str!("../../migrations/004_ocr_lines.sql"),
            include_str!("../../migrations/005_document_completions.sql"),
            "PRAGMA foreign_keys = ON; PRAGMA user_version = 5;",
            BOOK,
            COLLECTION,
            TAG,
            HIGHLIGHT,
            NOTE,
            BOOKMARK,
            SESSION,
            SESSION,
            COMPLETION,
            COMPLETION,
            SHELF_LINK,
            TAG_LINK,
            NOTE_LINK,
        ],
    );
    conn.execute_batch(
        "UPDATE documents SET author = 'Author', description = 'D', publisher = 'P', published = '2021',
            language = 'en', status = 'reading', favorite = 1, opened_at = 30, progress = 0.4, metadata_ready = 1;
         INSERT INTO reading_positions VALUES ('d', 'p2', 0.4, 80);
         INSERT INTO documents (id, path, hash, format, file_name, title, added_at, updated_at, progress)
            VALUES ('d2', 'y', 'defaults', 'txt', 'y', 'Y', 12, 22, 0), ('d3', 'z', 'partial', 'txt', 'z', 'Z', 13, 23, 0.6);
         UPDATE highlights SET updated_at = 32;
         UPDATE notes SET updated_at = 33;
         INSERT INTO notes (id, created_at, updated_at) VALUES ('same', 40, 40);
         INSERT INTO highlights (id, document_id, locator, anchor, text, created_at, updated_at)
            VALUES ('same', 'd', '1', '{}', 'Quote', 41, 41);
         INSERT INTO settings VALUES ('library.queue', '[1]'), ('local', '1');",
    )
    .unwrap();
}

#[test]
fn v5_pending_pdf_uses_embedded_title_unless_renamed() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("old.db");
    version_five(&source);
    Connection::open(&source)
        .unwrap()
        .execute_batch(
            "UPDATE documents SET metadata_ready = 0, title = 'x' WHERE id = 'd';
         UPDATE documents SET format = 'pdf', title = 'My title' WHERE id = 'd2';",
        )
        .unwrap();
    let db = Db::open(&source).unwrap();
    let conn = db.conn();
    for (id, key, expected) in [("d", "book", "Embedded title"), ("d2", "defaults", "My title")] {
        assert!(clocks(&conn, "documents", key).contains(&("title".into(), 1)));
        let meta = PdfMeta { title: Some("Embedded title".into()), author: None, description: None, published: None, page_count: 5 };
        assert_eq!(finalize_pdf_import_inner(&conn, dir.path(), id, key, meta, None).unwrap().title, expected);
    }
}

#[test]
fn v5_backfill_preserves_history_defaults_and_deterministic_duplicate_ids() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("old.db");
    let copy = dir.path().join("copy.db");
    version_five(&source);
    fs::copy(&source, &copy).unwrap();
    // The same events can have different local row ids after a database rebuild.
    Connection::open(&copy)
        .unwrap()
        .execute_batch(
            "UPDATE reading_sessions SET id = id + 100;
         UPDATE document_completions SET id = id + 200;
         UPDATE settings SET value = '[]' WHERE key = 'library.queue';",
        )
        .unwrap();
    let db = Db::open(&source).unwrap();
    let other = Db::open(&copy).unwrap();
    let conn = db.conn();
    let second = other.conn();
    assert_ne!(string(&conn, "SELECT device_id FROM sync_state"), string(&second, "SELECT device_id FROM sync_state"));
    assert_eq!(number(&conn, "SELECT count(*) FROM documents WHERE sync_key = hash"), 3);
    assert_eq!(clocks(&conn, "documents", "defaults"), [("".into(), 12), ("title".into(), 22)]);
    assert_eq!(clocks(&conn, "documents", "partial"), [("".into(), 13), ("position".into(), 23), ("title".into(), 23)]);
    assert_eq!(
        clocks(&conn, "documents", "book"),
        [
            ("".into(), 10),
            ("author".into(), 20),
            ("description".into(), 20),
            ("favorite".into(), 20),
            ("language".into(), 20),
            ("opened_at".into(), 30),
            ("position".into(), 80),
            ("published".into(), 20),
            ("publisher".into(), 20),
            ("status".into(), 20),
            ("title".into(), 20),
        ]
    );
    for (table, key, stamp) in [
        ("tags", "t", 1),
        ("collections", "c", 11),
        ("bookmarks", "b", 14),
        ("document_collections", "book|c", 17),
        ("document_tags", "book|t", 1),
        ("note_tags", "n|t", 1),
        ("notes", "same", 40),
        ("highlights", "same", 41),
    ] {
        assert_eq!(clocks(&conn, table, key), [("".into(), stamp)]);
    }
    assert_eq!(fields(&conn, "highlights", "h"), ["", "color", "comment", "text", "updated_at"]);
    assert_eq!(fields(&conn, "notes", "n"), ["", "body", "document_id", "highlight_id", "pinned", "title", "updated_at"]);
    for (table, key, created, updated) in [("notes", "n", 13, 33), ("highlights", "h", 12, 32)] {
        let entries = clocks(&conn, table, key);
        assert_eq!(entries[0].1, created);
        assert!(entries[1..].iter().all(|(_, stamp)| *stamp == updated));
    }
    for (table, stamp) in [("reading_sessions", 15), ("document_completions", 16)] {
        let ids = |c: &Connection| {
            c.prepare(&format!("SELECT sync_id FROM {table} ORDER BY sync_id"))
                .unwrap()
                .query_map([], |r| r.get::<_, String>(0))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        let keys = ids(&conn);
        assert_eq!(keys, ids(&second));
        assert_eq!(keys.len(), 2);
        assert_ne!(keys[0], keys[1]);
        for key in keys {
            assert_eq!(clocks(&conn, table, &key), [("".into(), stamp)]);
        }
    }
    assert_eq!(clocks(&conn, "settings", "library.queue"), [("value".into(), 1)]);
    assert!(clocks(&conn, "settings", "local").is_empty());
    assert!(clocks(&second, "settings", "library.queue").is_empty());
    assert_eq!(number(&conn, "SELECT clock FROM sync_state"), 80);
    assert_eq!(seq(&conn), number(&conn, "SELECT count(*) FROM sync_clock"));
    assert_eq!(seq(&conn), number(&conn, "SELECT count(DISTINCT seq) FROM sync_clock"));
    assert_eq!(number(&conn, "SELECT count(*) FROM sync_clock WHERE origin <> (SELECT device_id FROM sync_state)"), 0);
    conn.execute("UPDATE documents SET title = 'Next' WHERE id = 'd'", []).unwrap();
    assert_eq!(seq(&conn), number(&conn, "SELECT max(seq) FROM sync_clock"));
}

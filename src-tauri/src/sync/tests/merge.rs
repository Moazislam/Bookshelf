use super::*;
use crate::error::{AppError, now_ms};
use crate::sync::merge::*;
use rusqlite::OptionalExtension;
use std::time::Instant;

#[test]
fn detached_reference_cannot_keep_a_deleted_note_or_its_links_alive() {
    let (a, b) = pair();
    let mut b = b.conn();
    seed(&a.conn(), &[BOOK, TAG, NOTE, NOTE_LINK, "UPDATE notes SET document_id='d'"]);
    let mut d = full(&a.conn());
    d.rows.retain(|r| r.tbl != "documents");
    let note = d.rows.iter().find(|r| r.tbl == "notes").unwrap();
    d.tombstones.push(Tombstone { tbl: "notes".into(), key: "n".into(), stamp: note.presence.clone() });
    receive(&mut b, &d);
    assert_eq!(number(&b, "SELECT count(*) FROM notes"), 0);
    assert_eq!(number(&b, "SELECT count(*) FROM note_tags"), 0);
    assert!(!receive(&mut b, &d).changed);
    check(&b);
}

#[test]
fn aliases_collapsing_existing_books_count_towards_confirmation() {
    let (a, b) = pair();
    let mut b = b.conn();
    let mut d = full(&a.conn());
    for key in ["a", "b", "c", "d"] {
        b.execute(
            "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
            VALUES (?1,?1,?1,'txt','book.txt','Book',1,1)",
            [key],
        )
        .unwrap();
        if key != "a" {
            d.aliases.push(Alias { tbl: "documents".into(), alias_key: key.into(), key: "a".into() });
        }
    }
    let before = dump(&b);
    assert_eq!(apply(&mut b, &d, Path::new("library"), Options::default()).unwrap(), Outcome::NeedsConfirmation(3));
    assert!(before == dump(&b));
    receive(&mut b, &d);
    assert_eq!(number(&b, "SELECT count(*) FROM documents"), 1);
    check(&b);
}

#[test]
fn equal_stamp_uses_value_then_reexports_zero_clock_fields() {
    let (a, b) = pair();
    let a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK]);
    let mut d = full(&a);
    receive(&mut b, &d);
    let cursor = seq(&b);
    let epoch = string(&b, "SELECT epoch FROM sync_state");
    d.rows[0].fields.get_mut("author").unwrap().value = "Someone".into();
    d.rows[0].fields.get_mut("title").unwrap().value = "Z".into();
    assert!(receive(&mut b, &d).changed);
    assert_eq!(fields(&b, "documents", "book"), [""]);
    assert_eq!(seq(&b), cursor + 1);
    let forwarded = export(&b, Some((&epoch, cursor))).unwrap();
    assert_eq!(forwarded.rows, d.rows);
    assert!(!receive(&mut b, &full(&a)).changed);
    assert_eq!(seq(&b), cursor + 1);
}

#[test]
fn remote_pdf_is_pending_on_local_import() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("file.pdf");
    fs::write(&path, "%PDF-1.4 pages").unwrap();
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    import(&mut a, &path);
    a.execute("UPDATE documents SET title='Renamed'", []).unwrap();
    send(&a, &mut b);
    let before = seq(&b);
    let result = import_one(&mut b, dir.path(), &path, &ImportOptions { copy_to: None }).unwrap();
    assert!(matches!(result, ImportOutcome::Imported { pdf_pending: true, .. }));
    assert_eq!(
        number(&b, "SELECT count(*) FROM documents WHERE NOT metadata_ready AND NOT text_indexed AND NOT remote_only AND title='Renamed'"),
        1
    );
    assert_eq!(seq(&b), before);
}

#[test]
fn missing_parents_drop_links_and_clear_references_without_stamps() {
    let (a, b) = pair();
    let mut b = b.conn();
    seed(
        &a.conn(),
        &[
            BOOK,
            COLLECTION,
            TAG,
            HIGHLIGHT,
            TAG_LINK,
            NOTE,
            "INSERT INTO collections(id,name,created_at) VALUES ('e','Other',1);
         UPDATE collections SET parent_id='c' WHERE id='e';
         UPDATE notes SET document_id='d',highlight_id='h'",
        ],
    );
    let mut d = full(&a.conn());
    d.rows.retain(|r| r.tbl != "documents" && r.key != "c");
    receive(&mut b, &d);
    assert_eq!(number(&b, "SELECT count(*) FROM highlights"), 0);
    assert_eq!(number(&b, "SELECT count(*) FROM document_tags"), 0);
    assert_eq!(fields(&b, "collections", "e"), [""]);
    assert_eq!(fields(&b, "notes", "n"), [""]);
    check(&b);
    assert!(!receive(&mut b, &d).changed);
}

fn dump(c: &Connection) -> Vec<u8> {
    let mut bytes = vec![];
    let names = c
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    for name in std::iter::once("sqlite_schema".to_owned()).chain(names) {
        let mut stmt = c.prepare(&format!("SELECT * FROM \"{}\"", name.replace('"', "\"\""))).unwrap();
        let n = stmt.column_count();
        let mut rows = stmt.query([]).unwrap();
        writeln!(bytes, "{name}").unwrap();
        while let Some(r) = rows.next().unwrap() {
            for i in 0..n {
                write!(bytes, "{:?}|", r.get_ref(i).unwrap()).unwrap();
            }
            bytes.push(b'\n');
        }
    }
    bytes
}

#[test]
fn refusals_leave_the_entire_database_untouched() {
    let (a, b) = pair();
    seed(&a.conn(), &[BOOK, HIGHLIGHT]);
    let mut b = b.conn();
    seed(&b, &[TAG, NOTE, NOTE_LINK]);
    let before = dump(&b);
    let original = full(&a.conn());
    for case in 0..10 {
        let mut d = original.clone();
        let f = &mut d.rows[0].fields;
        match case {
            0 => d.protocol = 2,
            1 => d.device_id = string(&b, "SELECT device_id FROM sync_state"),
            2 => f.get_mut("title").unwrap().stamp.clock = now_ms() + 86_500_000,
            3 => f.get_mut("status").unwrap().value = "invalid".into(),
            4 => {
                f.insert("path".into(), Field::default());
            }
            5 => f.get_mut("title").unwrap().value = "x".repeat(1024 * 1024 + 1).into(),
            6 => f.get_mut("content").unwrap().value[2] = "html".into(),
            7 => d.rows[1].fields.get_mut("color").unwrap().value = 42.into(),
            8 => d.rows[0].key = "'; DROP TABLE documents; --".into(),
            _ => f.get_mut("favorite").unwrap().value = true.into(),
        }
        let Err(AppError::Invalid(reason)) = apply(&mut b, &d, Path::new("library"), Options::default()) else {
            panic!("Accepted case {case}")
        };
        if case == 2 {
            assert_eq!(reason, "Check the date on the other device.");
        }
        assert!(before == dump(&b), "refusal {case} changed the database");
    }
}

#[test]
fn a_missing_book_presence_clock_blocks_the_merge_even_if_field_clocks_remain() {
    let (a, b) = pair();
    seed(&a.conn(), &[TAG]);
    let delta = full(&a.conn());
    let mut b = b.conn();
    seed(&b, &[BOOK, HIGHLIGHT, "UPDATE documents SET title='Edited'"]);
    for field in ["", "title"] {
        assert_eq!(b.execute("DELETE FROM sync_clock WHERE tbl='documents' AND field=?1", [field]).unwrap(), 1);
        let before = dump(&b);
        let err = apply(&mut b, &delta, Path::new("library"), Options::default()).unwrap_err();
        assert!(matches!(err, AppError::Invalid(_)));
        assert!(before == dump(&b));
    }
}

#[test]
fn incremental_sync_requires_a_matching_cursor_and_replay_cannot_rewind_it() {
    let (a, b) = pair();
    let a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, HIGHLIGHT]);
    let initial = full(&a);
    receive(&mut b, &initial);
    a.execute("UPDATE highlights SET comment='First'", []).unwrap();
    let delta = export(&a, Some((&initial.epoch, initial.to_seq))).unwrap();
    assert!(delta.from_seq > 0);
    for change in ["UPDATE sync_cursors SET seq=seq-1", "UPDATE sync_cursors SET seq=seq+1, peer_epoch='other'", "DELETE FROM sync_cursors"]
    {
        b.execute(change, []).unwrap();
        let before = dump(&b);
        let err = apply(&mut b, &delta, Path::new("library"), Options::default()).unwrap_err();
        assert!(matches!(err, AppError::Invalid(reason) if reason == "The library changed during sync. Sync again."));
        assert!(before == dump(&b));
    }
    receive(&mut b, &initial);
    assert!(receive(&mut b, &delta).changed);
    a.execute("UPDATE highlights SET comment='Second'", []).unwrap();
    assert!(send(&a, &mut b));
    assert!(!receive(&mut b, &delta).changed);
    assert_eq!(number(&b, "SELECT seq FROM sync_cursors"), seq(&a));
    assert_eq!(string(&b, "SELECT comment FROM highlights"), "Second");
}

#[test]
fn ignores_unknown_tables_and_envelope_extensions() {
    let (a, b) = pair();
    seed(&a.conn(), &[BOOK]);
    let mut d = full(&a.conn());
    d.rows.push(Row { tbl: "future".into(), ..Row::default() });
    let mut json = serde_json::to_value(d).unwrap();
    json["extension"] = true.into();
    receive(&mut b.conn(), &serde_json::from_value(json).unwrap());
    assert_eq!(canonical(&a.conn()), canonical(&b.conn()));
}

#[test]
fn failure_mid_apply_rolls_back_books_clocks_and_cursor() {
    let (a, b) = pair();
    seed(&a.conn(), &[BOOK, HIGHLIGHT, COLLECTION]);
    let mut b = b.conn();
    b.execute_batch(
        "CREATE TRIGGER stop BEFORE INSERT ON highlights WHEN EXISTS (SELECT 1 FROM documents)
        AND EXISTS (SELECT 1 FROM sync_cursors) BEGIN SELECT raise(ABORT,'injected'); END;",
    )
    .unwrap();
    let before = dump(&b);
    let err = apply(&mut b, &full(&a.conn()), Path::new("library"), Options::default()).unwrap_err();
    assert!(err.to_string().contains("injected"), "{err}");
    assert!(before == dump(&b));
    check(&b);
}

#[test]
fn preview_confirmation_and_kept_files_survive_the_orphan_sweep() {
    let dir = tempfile::tempdir().unwrap();
    let state =
        AppState { db: Arc::new(Db::open_in_memory().unwrap()), data_dir: dir.path().to_owned(), covers_dir: dir.path().join("covers") };
    let library = state.library_dir();
    fs::create_dir(&library).unwrap();
    let peer = Db::open_in_memory().unwrap();
    {
        let mut c = state.db.conn();
        for i in 0..4 {
            let path = library.join(format!("{i}.txt"));
            fs::write(&path, format!("A book {i}")).unwrap();
            import(&mut c, &path);
        }
        send(&c, &mut peer.conn());
        peer.conn().execute("DELETE FROM documents WHERE file_name<>'3.txt'", []).unwrap();
        let delta = full(&peer.conn());
        let before = dump(&c);
        let proposed = preview(&mut c, &delta, &library).unwrap();
        assert_eq!(proposed.books_removed.len(), 3);
        assert!(before == dump(&c));
        assert_eq!(apply(&mut c, &delta, &library, Options::default()).unwrap(), Outcome::NeedsConfirmation(3));
        assert!(before == dump(&c));
        let outcome = apply(&mut c, &delta, &library, Options { confirm_removals: true }).unwrap();
        assert_eq!(outcome, Outcome::Applied(Box::new(proposed)));
        assert_eq!(number(&c, "SELECT count(*) FROM sync_kept_files"), 3);
        check(&c);
    }
    fs::write(library.join("orphan.txt"), "discard").unwrap();
    assert_eq!(crate::commands::settings::remove_orphan_library_files(&state).unwrap(), 1);
    for i in 0..4 {
        assert_eq!(fs::read_to_string(library.join(format!("{i}.txt"))).unwrap(), format!("A book {i}"));
    }
}

#[test]
fn removal_limit_is_strictly_above_ten_percent_or_ten_books() {
    for (size, deleted, blocked) in [(10, 2, false), (30, 3, false), (100, 10, false), (120, 11, true)] {
        let (a, b) = pair();
        let mut a = a.conn();
        let mut b = b.conn();
        a.execute(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?1)
            INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
            SELECT 'd'||i,'p'||i,'h'||i,'txt','book.txt','Book '||i,i,i FROM n",
            [size],
        )
        .unwrap();
        send(&a, &mut b);
        b.execute("DELETE FROM documents WHERE added_at<=?1", [deleted]).unwrap();
        let result = apply(&mut a, &full(&b), Path::new("library"), Options::default()).unwrap();
        assert_eq!(result == Outcome::NeedsConfirmation(deleted as usize), blocked);
    }
}

#[test]
fn restamp_all_beats_a_newer_delete() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, HIGHLIGHT, NOTE, TAG, TAG_LINK, SESSION, COMPLETION]);
    send(&a, &mut b);
    b.execute("DELETE FROM documents", []).unwrap();
    // Restore preserves the greater live clock.
    a.execute("UPDATE sync_state SET clock=?1", [number(&b, "SELECT clock FROM sync_state")]).unwrap();
    let old = number(&a, "SELECT clock FROM sync_state");
    restamp_all(&mut a).unwrap();
    for row in full(&a).rows {
        assert!(row.presence.clock > old && row.fields.values().all(|f| f.stamp.clock > old));
    }
    send(&a, &mut b);
    assert_eq!(number(&b, "SELECT count(*) FROM highlights"), 1);
    assert_eq!(number(&b, "SELECT count(*) FROM documents"), 1);
    check(&b);
}

fn pair() -> (Db, Db) {
    (Db::open_in_memory().unwrap(), Db::open_in_memory().unwrap())
}

#[test]
fn imported_pdf_metadata_and_long_reading_locations_sync_verbatim() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Original.pdf");
    fs::write(&path, "%PDF-1.4 sample").unwrap();
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    let id = import(&mut a, &path);
    let hash = get_doc(&a, &id).unwrap().content_hash;
    let meta = PdfMeta {
        title: Some("Chapter\0one".into()),
        author: Some("a".repeat(1024 * 1024)),
        description: Some("d".repeat(4 * 1024 * 1024 + 1)),
        published: None,
        page_count: i64::MIN,
    };
    let pdf = finalize_pdf_import_inner(&a, dir.path(), &id, &hash, meta, None).unwrap();
    let locator = "p\0".repeat(512 * 1024);
    save_reading_position_inner(&mut a, &id, &locator, 0.0).unwrap();
    assert!(send(&a, &mut b));
    let book = get_doc(&b, &string(&b, "SELECT id FROM documents")).unwrap();
    assert_eq!(book.title, "Chapter\0one");
    assert_eq!(book.page_count, Some(i64::MIN));
    assert!(book.author == pdf.author && book.description == pdf.description);
    assert!(string(&b, "SELECT locator FROM reading_positions") == locator);
    for name in ["", ".", "..", "dir/part\\book.pdf"] {
        a.execute("UPDATE documents SET hash=hash,file_name=?1", [name]).unwrap();
        assert!(send(&a, &mut b));
        assert_eq!(string(&b, "SELECT file_name FROM documents"), name);
        assert_eq!(string(&b, "SELECT path FROM documents"), book.path);
    }
}

#[test]
fn schema_legal_values_survive_a_round_trip() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, HIGHLIGHT, BOOKMARK, NOTE, TAG, COLLECTION, SESSION, COMPLETION]);
    a.execute_batch(
        "UPDATE documents SET title='',favorite=2,progress=-0.25,opened_at=-1,file_size=0;
         UPDATE collections SET name='',sort_order=-9223372036854775808,icon='',color='';
         UPDATE tags SET name=' ', color='custom';
         UPDATE bookmarks SET label='',locator='',sort_key=-1e200;
         UPDATE reading_sessions SET started_at=-1000,ended_at=0,active_seconds=0,pages_read=9223372036854775807;
         UPDATE document_completions SET completed_at=-1;",
    )
    .unwrap();
    a.execute(
        "UPDATE highlights SET locator=?1, label=NULL, text=?2, color='custom', comment=?3, sort_key=?4",
        params!["l".repeat(70_000), "a\0quote", "a\0comment", -f64::MAX],
    )
    .unwrap();
    a.execute("UPDATE notes SET body=?1, pinned=-1", ["a\0note"]).unwrap();
    a.execute("UPDATE collections SET icon=?1, color=?1", ["i".repeat(4097)]).unwrap();
    a.execute("UPDATE documents SET language=?1", ["x".repeat(257)]).unwrap();
    set_document_tags_inner(&mut a, "d", &["t".into()]).unwrap();
    set_note_tags_inner(&mut a, "n", &["t".into()]).unwrap();
    assert!(send(&a, &mut b));
    assert_eq!(full(&a).rows, full(&b).rows);
    check(&b);
}

#[test]
fn migrated_session_dates_do_not_become_invalid_clocks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    version_five(&path);
    Connection::open(&path)
        .unwrap()
        .execute_batch(
            "INSERT INTO reading_sessions(document_id,started_at,ended_at,active_seconds,pages_read)
             VALUES ('d',-5000,0,5,0),('d',9223372036854770000,9223372036854775000,5,0)",
        )
        .unwrap();
    let a = Db::open(&path).unwrap();
    let b = Db::open_in_memory().unwrap();
    let mut b = b.conn();
    assert!(send(&a.conn(), &mut b));
    assert_eq!(number(&b, "SELECT min(started_at) FROM reading_sessions"), -5000);
    assert_eq!(number(&b, "SELECT max(started_at) FROM reading_sessions"), 9223372036854770000);
    assert_eq!(full(&a.conn()).rows, full(&b).rows);
}

#[test]
fn tag_names_with_nuls_follow_sqlite_nocase_uniqueness() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    a.execute("INSERT INTO tags(id,name) VALUES('a',?1),('b',?2)", ["Tag\0x", "Tag\0xx"]).unwrap();
    b.execute("INSERT INTO tags(id,name) VALUES('c',?1)", ["tag\0y"]).unwrap();
    send(&a, &mut b);
    send(&b, &mut a);
    assert_eq!(number(&b, "SELECT count(*) FROM tags"), 2);
    assert_eq!(canonical(&a), canonical(&b));
}

#[test]
fn full_width_integers_break_equal_stamp_ties_exactly() {
    let (a, b) = pair();
    seed(&a.conn(), &[COLLECTION, "UPDATE collections SET sort_order=9223372036854775806"]);
    let mut delta = full(&a.conn());
    let mut b = b.conn();
    receive(&mut b, &delta);
    delta.rows[0].fields.get_mut("sort_order").unwrap().value = i64::MAX.into();
    assert!(receive(&mut b, &delta).changed);
    assert_eq!(number(&b, "SELECT sort_order FROM collections"), i64::MAX);
    assert!(!receive(&mut b, &full(&a.conn())).changed);
}

#[test]
fn export_names_the_item_that_cannot_sync() {
    let db = Db::open_in_memory().unwrap();
    let c = db.conn();
    seed(&c, &[BOOK, NOTE, HIGHLIGHT]);
    c.execute("UPDATE notes SET body=CAST(zeroblob(16777216) AS TEXT)", []).unwrap();
    assert_eq!(full(&c).rows.len(), 3);
    c.execute("UPDATE notes SET body=body||'x'", []).unwrap();
    assert!(matches!(export(&c, None), Err(AppError::Invalid(s)) if s == "A note is too large to sync."));
    let cursor = seq(&c);
    let epoch = string(&c, "SELECT epoch FROM sync_state");
    c.execute("UPDATE documents SET title=?1", ["é".repeat(524_289)]).unwrap();
    assert!(matches!(export(&c, Some((&epoch, cursor))), Err(AppError::Invalid(s)) if s == "A book is too large to sync."));
    c.execute("UPDATE highlights SET sort_key=?1, comment='Edited'", [f64::INFINITY]).unwrap();
    assert!(matches!(export(&c, Some((&epoch, seq(&c) - 1))), Err(AppError::Invalid(s)) if s.contains("A highlight")));
}

#[test]
fn independent_import_preserves_title_status_progress_and_favourite() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, "UPDATE documents SET title='My book',status='reading',favorite=1"]);
    save_reading_position_inner(&mut a, "d", "page 4", 0.4).unwrap();
    b.execute_batch(&BOOK.replace("'X'", "'zzz'")).unwrap();
    send(&b, &mut a);
    send(&a, &mut b);
    for c in [&*a, &*b] {
        assert_eq!(
            number(
                c,
                "SELECT count(*) FROM documents d JOIN reading_positions p ON d.id=p.document_id
            WHERE title='My book' AND status='reading' AND d.progress=0.4 AND favorite AND p.locator='page 4'"
            ),
            1
        );
    }
}

#[test]
fn one_completion_counts_once_on_both() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, SESSION]);
    send(&a, &mut b);
    a.execute("UPDATE documents SET status='completed'", []).unwrap();
    send(&a, &mut b);
    send(&b, &mut a);
    for c in [&*a, &*b] {
        assert_eq!(number(c, "SELECT count(*) FROM document_completions"), 1);
        assert_eq!(number(c, "SELECT count(*) FROM reading_sessions"), 1);
    }
    assert_eq!(canonical(&a), canonical(&b));
}

#[test]
fn older_delete_loses_and_resends_children_including_highlights() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(
        &a,
        &[
            BOOK,
            COLLECTION,
            TAG,
            NOTE,
            HIGHLIGHT,
            BOOKMARK,
            SHELF_LINK,
            TAG_LINK,
            NOTE_LINK,
            SESSION,
            COMPLETION,
            "UPDATE notes SET document_id='d',highlight_id='h'",
        ],
    );
    send(&a, &mut b);
    b.execute("DELETE FROM documents", []).unwrap();
    a.execute("UPDATE sync_state SET clock=?1", [now_ms() + 5_000]).unwrap();
    a.execute("UPDATE documents SET title='Recent'", []).unwrap();
    send(&b, &mut a);
    send(&a, &mut b);
    assert_eq!(canonical(&a), canonical(&b));
    for c in [&*a, &*b] {
        assert_eq!(number(c, "SELECT count(*) FROM highlights"), 1);
        assert_eq!(number(c, "SELECT count(*) FROM notes WHERE document_id IS NOT NULL AND highlight_id='h'"), 1);
        check(c);
    }
}

#[test]
fn newer_delete_wins_and_detaches_note_without_field_clocks() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, TAG, NOTE, HIGHLIGHT, TAG_LINK, SESSION, COMPLETION, "UPDATE notes SET document_id='d',highlight_id='h'"]);
    send(&a, &mut b);
    a.execute("UPDATE documents SET title='Old'", []).unwrap();
    b.execute("UPDATE sync_state SET clock=?1", [now_ms() + 5_000]).unwrap();
    b.execute("DELETE FROM documents", []).unwrap();
    send(&b, &mut a);
    send(&a, &mut b);
    for c in [&*a, &*b] {
        assert_eq!(number(c, "SELECT count(*) FROM documents"), 0);
        assert_eq!(number(c, "SELECT count(*) FROM notes WHERE document_id IS NULL AND highlight_id IS NULL"), 1);
        assert_eq!(fields(c, "notes", "n"), [""]);
        check(c);
    }
    assert_eq!(canonical(&a), canonical(&b));
}

#[test]
fn same_tag_name_keeps_book_and_note_links_even_after_rename() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, TAG, TAG_LINK]);
    seed(&b, &[NOTE, "INSERT INTO tags(id,name) VALUES('a','TAG'); INSERT INTO note_tags VALUES('n','a');"]);
    assert_eq!(receive(&mut b, &full(&a)).tags_merged, ["t"]);
    a.execute("UPDATE tags SET name='Renamed'", []).unwrap();
    send(&b, &mut a);
    send(&a, &mut b);
    for c in [&*a, &*b] {
        assert_eq!(number(c, "SELECT count(*) FROM tags WHERE id='a' AND name='Renamed'"), 1);
        assert_eq!(number(c, "SELECT count(*) FROM document_tags JOIN note_tags USING(tag_id) WHERE tag_id='a'"), 1);
        check(c);
    }
    assert_eq!(canonical(&a), canonical(&b));
}

#[test]
fn same_hash_merges_books_and_resolves_alias_chains() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, HIGHLIGHT, TAG, TAG_LINK, "UPDATE documents SET title='Mine'"]);
    seed(&b, &[&BOOK.replace("'book'", "'aaa'"), "UPDATE documents SET hash='book', favorite=1", BOOKMARK]);
    send(&a, &mut b);
    let mut d = full(&b);
    d.aliases.push(Alias { tbl: "documents".into(), alias_key: "aaa".into(), key: "0".into() });
    receive(&mut a, &d);
    send(&a, &mut b);
    for c in [&*a, &*b] {
        assert_eq!(number(c, "SELECT count(*) FROM documents WHERE sync_key='0' AND title='Mine' AND favorite=1 AND remote_only=0"), 1);
        assert_eq!(number(c, "SELECT count(*) FROM highlights JOIN bookmarks USING(document_id) JOIN document_tags USING(document_id)"), 1);
        assert_eq!(number(c, "SELECT count(*) FROM sync_aliases WHERE key='0'"), 2);
        check(c);
    }
    assert_eq!(canonical(&a), canonical(&b));
}

#[test]
fn collection_loop_cuts_the_latest_move() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[COLLECTION, "INSERT INTO collections(id,name,created_at) VALUES('e','Other',1)"]);
    send(&a, &mut b);
    a.execute("UPDATE collections SET parent_id='e' WHERE id='c'", []).unwrap();
    b.execute("UPDATE sync_state SET clock=?1", [now_ms() + 5_000]).unwrap();
    b.execute("UPDATE collections SET parent_id='c' WHERE id='e'", []).unwrap();
    let stamp = clocks(&b, "collections", "e")[1].1;
    let origin = string(&b, "SELECT device_id FROM sync_state");
    let ca = full(&a);
    let cb = full(&b);
    receive(&mut a, &cb);
    receive(&mut b, &ca);
    assert_eq!(canonical(&a), canonical(&b));
    assert_eq!(number(&a, "SELECT count(*) FROM collections WHERE id='e' AND parent_id IS NULL"), 1);
    assert_eq!(clocks(&a, "collections", "e")[1].1, stamp + 1);
    assert_eq!(string(&a, "SELECT origin FROM sync_clock WHERE key='e' AND field='parent_id'"), origin);
}

#[test]
fn queue_translates_local_ids_and_drops_missing_books() {
    let (a, b) = pair();
    let a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, r#"INSERT INTO settings VALUES ('library.queue','["missing","d"]')"#]);
    let wire = serde_json::to_string(&full(&a)).unwrap();
    let d: Delta = serde_json::from_str(&wire).unwrap();
    assert_eq!(d.rows.iter().find(|r| r.tbl == "settings").unwrap().fields["value"].value, serde_json::json!(["book"]));
    receive(&mut b, &d);
    let local = string(&b, "SELECT id FROM documents");
    assert_ne!(local, "d");
    assert_eq!(string(&b, "SELECT value FROM settings"), serde_json::to_string(&[local]).unwrap());
    assert_eq!(canonical(&a), canonical(&b));
}

#[test]
fn reimport_after_forwarded_delete_converges_with_the_old_tombstone() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, "DELETE FROM documents"]);
    send(&a, &mut b);
    send(&b, &mut a);
    b.execute_batch(BOOK).unwrap();
    assert!(tombstones(&b).is_empty());
    send(&b, &mut a);
    send(&a, &mut b);
    assert_eq!(canonical(&a), canonical(&b));
    assert!(!send(&b, &mut a));
}

#[test]
fn losing_delete_restores_the_queue_with_the_book() {
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    seed(&a, &[BOOK, r#"INSERT INTO settings VALUES ('library.queue','["d"]')"#]);
    send(&a, &mut b);
    b.execute("DELETE FROM documents", []).unwrap();
    a.execute("UPDATE sync_state SET clock=?1", [now_ms() + 5_000]).unwrap();
    a.execute("UPDATE documents SET title='Newer'", []).unwrap();
    send(&b, &mut a);
    send(&a, &mut b);
    assert_eq!(canonical(&a), canonical(&b));
    assert!(!send(&b, &mut a));
}

#[test]
fn remote_only_then_imported_or_relinked_keeps_annotations_and_is_searchable() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.txt");
    fs::write(&path, "An unmistakable needle").unwrap();
    let a = Db::open_in_memory().unwrap();
    let mut a = a.conn();
    let book = import(&mut a, &path);
    a.execute("UPDATE documents SET title='Selected title',status='reading',progress=0.6", []).unwrap();
    a.execute_batch(&HIGHLIGHT.replace("'d'", &format!("'{book}'"))).unwrap();
    for relink in [false, true] {
        let b = Db::open_in_memory().unwrap();
        let mut b = b.conn();
        apply(&mut b, &full(&a), dir.path(), Options::default()).unwrap();
        let local = string(&b, "SELECT id FROM documents WHERE remote_only AND missing AND NOT metadata_ready AND NOT text_indexed");
        let placeholder = string(&b, "SELECT path FROM documents");
        assert!(placeholder.starts_with(&*dir.path().join(".missing-").to_string_lossy()) && !Path::new(&placeholder).exists());
        let before = seq(&b);
        if relink {
            relink_document_inner(&mut b, &local, &path, Format::Txt, &hash::file_hash(&path).unwrap(), false).unwrap();
        } else {
            assert_eq!(import(&mut b, &path), local);
        }
        assert_eq!(seq(&b), before);
        assert_eq!(
            number(
                &b,
                "SELECT count(*) FROM documents d JOIN highlights h ON d.id=h.document_id
            WHERE title='Selected title' AND progress=0.6 AND status='reading' AND NOT remote_only AND NOT missing AND text_indexed"
            ),
            1
        );
        assert_eq!(crate::commands::search::search_inner(&b, "needle", 10).unwrap().content.len(), 1);
    }
}

#[test]
fn same_hash_relink_exports_the_new_file_name() {
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("z.txt");
    let renamed = dir.path().join("a.txt");
    fs::write(&original, "Identical").unwrap();
    fs::copy(&original, &renamed).unwrap();
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    let id = import(&mut a, &original);
    send(&a, &mut b);
    let before = seq(&a);
    relink_document_inner(&mut a, &id, &renamed, Format::Txt, &hash::file_hash(&renamed).unwrap(), false).unwrap();
    assert_eq!(seq(&a), before + 1);
    assert!(send(&a, &mut b));
    assert_eq!(string(&b, "SELECT file_name FROM documents"), "a.txt");
    assert_eq!(canonical(&a), canonical(&b));
}

#[test]
fn relink_does_not_replace_the_other_devices_local_hash() {
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("first.txt");
    let replacement = dir.path().join("next.txt");
    fs::write(&original, "Old edition").unwrap();
    fs::write(&replacement, "New edition").unwrap();
    let (a, b) = pair();
    let mut a = a.conn();
    let mut b = b.conn();
    let id = import(&mut a, &original);
    let other = import(&mut b, &original);
    let old = hash::file_hash(&original).unwrap();
    let new = hash::file_hash(&replacement).unwrap();
    relink_document_inner(&mut a, &id, &replacement, Format::Txt, &new, true).unwrap();
    send(&a, &mut b);
    assert_eq!(string(&b, "SELECT hash FROM documents"), old);
    assert_eq!(string(&b, "SELECT sync_hash FROM documents"), new);
    send(&b, &mut a);
    assert_eq!(canonical(&a), canonical(&b));
    relink_document_inner(&mut b, &other, &original, Format::Txt, &old, false).unwrap();
    assert_eq!(number(&b, "SELECT sync_hash IS NULL FROM documents"), 1);
    send(&b, &mut a);
    assert_eq!(string(&a, "SELECT sync_hash FROM documents"), old);
}

#[test]
fn second_hand_changes_replay_quietly_and_invalid_cursors_reset() {
    let (a, b) = pair();
    let c = Db::open_in_memory().unwrap();
    let a = a.conn();
    let mut b = b.conn();
    let mut c = c.conn();
    seed(&a, &[BOOK, HIGHLIGHT, "UPDATE documents SET title='News'"]);
    let d = full(&a);
    receive(&mut b, &d);
    let before = seq(&b);
    assert!(!receive(&mut b, &d).changed);
    assert_eq!(seq(&b), before);
    send(&b, &mut c);
    assert_eq!(canonical(&a), canonical(&c));
    assert_eq!(export(&a, Some(("wrong", seq(&a)))).unwrap(), d);
    assert_eq!(export(&a, Some((&d.epoch, seq(&a) + 1))).unwrap(), d);
    assert!(export(&a, Some((&d.epoch, seq(&a)))).unwrap().rows.is_empty());
}

fn full(c: &Connection) -> Delta {
    export(c, None).unwrap()
}

fn receive(c: &mut Connection, d: &Delta) -> Summary {
    let outcome = apply(c, d, Path::new("library"), Options { confirm_removals: true }).unwrap();
    let Outcome::Applied(summary) = outcome else { panic!("Unexpected removal prompt") };
    *summary
}

fn send(a: &Connection, b: &mut Connection) -> bool {
    let device = string(a, "SELECT device_id FROM sync_state");
    let cursor: Option<(String, i64)> = b
        .query_row("SELECT peer_epoch,seq FROM sync_cursors WHERE peer_device=?1", [device], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .unwrap();
    let delta = export(a, cursor.as_ref().map(|(e, s)| (e.as_str(), *s))).unwrap();
    receive(b, &delta).changed
}

fn canonical(c: &Connection) -> Vec<String> {
    let d = full(c);
    d.rows
        .iter()
        .map(|r| format!("{r:?}"))
        .chain(d.tombstones.iter().map(|t| format!("{t:?}")))
        .chain(d.aliases.iter().map(|a| format!("{a:?}")))
        .collect()
}

fn check(c: &Connection) {
    assert_eq!(string(c, "SELECT mode FROM sync_state"), "user");
    assert_eq!(number(c, "SELECT count(*) FROM pragma_foreign_key_check"), 0);
    assert_eq!(number(c,"WITH live(tbl,key) AS (
        SELECT 'documents',sync_key FROM documents UNION ALL SELECT 'tags',id FROM tags
        UNION ALL SELECT 'collections',id FROM collections UNION ALL SELECT 'bookmarks',id FROM bookmarks
        UNION ALL SELECT 'highlights',id FROM highlights UNION ALL SELECT 'notes',id FROM notes
        UNION ALL SELECT 'reading_sessions',sync_id FROM reading_sessions UNION ALL SELECT 'document_completions',sync_id FROM document_completions
        UNION ALL SELECT 'document_tags',d.sync_key||'|'||tag_id FROM document_tags JOIN documents d ON d.id=document_id
        UNION ALL SELECT 'document_collections',d.sync_key||'|'||collection_id FROM document_collections JOIN documents d ON d.id=document_id
        UNION ALL SELECT 'note_tags',note_id||'|'||tag_id FROM note_tags
        UNION ALL SELECT 'settings',key FROM settings WHERE key='library.queue')
        SELECT count(*) FROM sync_clock LEFT JOIN live USING(tbl,key) WHERE live.key IS NULL"),0);
    for tbl in ["reading_sessions", "document_completions"] {
        assert_eq!(number(c, &format!("SELECT count(*)-count(DISTINCT sync_id) FROM {tbl}")), 0);
    }
}

struct Rng(u64);
impl Rng {
    fn next(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((self.0 >> 32) as usize) % n
    }
}

fn setup(c: &Connection, i: usize, clock: i64) {
    c.execute_batch(
        "UPDATE sync_state SET mode='applying'; DELETE FROM documents; DELETE FROM tags; DELETE FROM notes;
        DELETE FROM collections; DELETE FROM settings; DELETE FROM sync_clock; DELETE FROM sync_tombstones;
        DELETE FROM sync_aliases; DELETE FROM sync_cursors; UPDATE sync_state SET mode='user',seq=0;",
    )
    .unwrap();
    c.execute("UPDATE sync_state SET device_id=?1,epoch=?1,clock=?2", params![format!("peer{i}"), clock]).unwrap();
    seed(c, &[BOOK, COLLECTION, "INSERT INTO collections (id,name,created_at) VALUES ('e','Elsewhere',5)"]);
    c.execute("INSERT INTO tags (id,name) VALUES (?1,'Common')", [format!("t{i}")]).unwrap();
    c.execute("INSERT INTO document_tags SELECT 'd',id FROM tags", []).unwrap();
    c.execute(
        "INSERT INTO highlights(id,document_id,locator,anchor,text,created_at,updated_at)
        VALUES (?1,'d','1','{}','Quote',12,12)",
        [format!("h{i}")],
    )
    .unwrap();
    c.execute(
        "INSERT INTO notes(id,document_id,highlight_id,created_at,updated_at) SELECT ?1,'d',id,13,13 FROM highlights",
        [format!("n{i}")],
    )
    .unwrap();
    c.execute("INSERT INTO note_tags SELECT notes.id,tags.id FROM notes,tags", []).unwrap();
    c.execute(
        "INSERT INTO reading_sessions (sync_id,document_id,started_at,ended_at,active_seconds,pages_read)
        VALUES (?1,'d',1,6000,5,1)",
        [format!("s{i}")],
    )
    .unwrap();
}

fn edit(c: &Connection, rng: &mut Rng, i: usize, step: i64) {
    let id = format!("r{i}-{step}");
    let hash = format!("book{}", rng.next(5));
    let key = |table: &str, offset: usize| {
        // Remote-only books have random local UUIDs. Keep the seeded choices reproducible.
        let order = if table == "documents" { "hash" } else { "id" };
        c.query_row(
            &format!("SELECT id FROM {table} ORDER BY {order} LIMIT 1 OFFSET (?1 % max(1,(SELECT count(*) FROM {table})))"),
            [offset as i64],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .unwrap()
        .unwrap_or_default()
    };
    let doc = key("documents", rng.next(11));
    let tag = key("tags", rng.next(7));
    match rng.next(18) {
        0..=2 => c
            .execute(
                "INSERT OR IGNORE INTO documents (id,path,hash,format,file_name,title,added_at,updated_at)
            VALUES (?1,?1,?2,'txt',?1,?1,?3,?3)",
                params![id, hash, step],
            )
            .unwrap(),
        3 | 4 => c.execute("DELETE FROM documents WHERE id=?1", [doc]).unwrap(),
        5 | 6 => c
            .execute("UPDATE OR IGNORE documents SET hash=?1,sync_hash=NULL,remote_only=0,file_name=?1 WHERE id=?2", params![hash, doc])
            .unwrap(),
        7 => c.execute("UPDATE documents SET title=?1,favorite=1-favorite WHERE id=?2", params![id, doc]).unwrap(),
        8 => c.execute("UPDATE documents SET progress=0.7,status='completed' WHERE id=?1", [doc]).unwrap(),
        9 => c.execute("UPDATE OR IGNORE tags SET name=?1 WHERE id=?2", params![hash, tag]).unwrap(),
        10 => c.execute("INSERT OR IGNORE INTO tags(id,name) VALUES (?1,?2)", params![id, hash]).unwrap(),
        11 => c.execute("DELETE FROM tags WHERE id=?1", [tag]).unwrap(),
        12 => c
            .execute(
                "UPDATE collections SET parent_id=CASE WHEN id='c' THEN 'e' ELSE 'c' END WHERE id=?1",
                [if rng.next(2) == 0 { "c" } else { "e" }],
            )
            .unwrap(),
        13 => c
            .execute(
                "INSERT INTO settings SELECT 'library.queue',json_group_array(id) FROM (SELECT id FROM documents ORDER BY hash DESC)
            WHERE 1 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                [],
            )
            .unwrap(),
        14 => c.execute("UPDATE notes SET body=?1,document_id=nullif(?2,'')", params![id, doc]).unwrap(),
        15 => c.execute("UPDATE highlights SET comment=?1 WHERE document_id=?2", params![id, doc]).unwrap(),
        16 => c.execute("DELETE FROM document_tags WHERE document_id=?1", [doc]).unwrap(),
        _ => {
            c.execute("INSERT OR IGNORE INTO document_collections SELECT id,'c',?1 FROM documents WHERE id=?2", params![step, doc]).unwrap()
        }
    };
}

fn exercise(dbs: &[Db; 3], seed: u64) {
    let mut rng = Rng(seed);
    let clock = now_ms() + 60_000;
    for (i, db) in dbs.iter().enumerate() {
        setup(&db.conn(), i, clock);
    }
    let transfer = |a: usize, b: usize| send(&dbs[a].conn(), &mut dbs[b].conn());
    for step in 1..=36 {
        let i = rng.next(3);
        if rng.next(5) == 0 {
            transfer(i, (i + 1 + rng.next(2)) % 3);
        } else {
            edit(&dbs[i].conn(), &mut rng, i, step);
        }
    }
    let mut pairs = [(0, 1), (0, 2), (1, 0), (1, 2), (2, 0), (2, 1)];
    for round in 1..=10 {
        for i in 1..pairs.len() {
            pairs.swap(i, rng.next(i + 1));
        }
        let mut changed = false;
        for (a, b) in pairs {
            changed |= transfer(a, b);
        }
        if !changed {
            break;
        }
        assert!(round < 10, "did not converge");
    }
    let expected = canonical(&dbs[0].conn());
    for db in dbs {
        let c = db.conn();
        check(&c);
        let actual = canonical(&c);
        if actual != expected {
            panic!(
                "missing {:?}, extra {:?}",
                expected.iter().find(|s| !actual.contains(s)),
                actual.iter().find(|s| !expected.contains(s))
            );
        }
    }
}

#[test]
fn randomised_three_device_convergence() {
    let start = Instant::now();
    let seeds = std::env::var("BOOKSHELF_SYNC_SEEDS").ok().and_then(|s| s.parse::<u64>().ok()).unwrap_or(200).max(200);
    let dbs = std::array::from_fn(|_| Db::open_in_memory().unwrap());
    for seed in 0..seeds {
        if let Err(e) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| exercise(&dbs, seed))) {
            eprintln!("Failed sync seed {seed}");
            std::panic::resume_unwind(e);
        }
    }
    eprintln!("{seeds} convergence seeds in {:?}", start.elapsed());
}

#[test]
fn concurrent_app_edit_restarts_the_join_and_survives() {
    for races in [1, 3] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.db");
        let app = Db::open(&path).unwrap();
        let mut worker = Connection::open(&path).unwrap();
        crate::database::configure(&worker).unwrap();
        let other = Db::open_in_memory().unwrap();
        seed(&other.conn(), &[BOOK, HIGHLIGHT]);
        receive(&mut worker, &full(&other.conn()));
        other.conn().execute("UPDATE highlights SET comment='remote'", []).unwrap();
        let mut remaining = races;
        BEFORE_WRITE.with_borrow_mut(|slot| {
            *slot = Some(Box::new(move || {
                if remaining != 0 {
                    app.conn().execute("UPDATE documents SET title=?1", [format!("edit {remaining}")]).unwrap();
                    remaining -= 1;
                }
            }))
        });
        receive(&mut worker, &full(&other.conn()));
        BEFORE_WRITE.take();
        assert_eq!(string(&worker, "SELECT title FROM documents"), "edit 1");
        assert_eq!(string(&worker, "SELECT comment FROM highlights"), "remote");
    }
}

#[test]
#[ignore = "Measures initial sync and one changed highlight in two library sizes"]
fn benchmark_5000_books_50000_annotations() {
    for books in [500, 5000] {
        let dir = tempfile::tempdir().unwrap();
        let a = Db::open_in_memory().unwrap();
        let b = Db::open(&dir.path().join("library.db")).unwrap();
        let a = a.conn();
        let mut b = b.conn();
        a.execute(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?1)
             INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at)
             SELECT 'd'||i,'p'||i,'h'||i,'txt','book.txt','Book '||i,1,1 FROM n",
            [books],
        )
        .unwrap();
        a.execute_batch(
            "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10)
             INSERT INTO highlights(id,document_id,locator,anchor,text,created_at,updated_at)
             SELECT id||'-'||i,id,'1','{}','A passage from the book',1,1 FROM documents,n;",
        )
        .unwrap();
        let initial = full(&a);
        let start = Instant::now();
        receive(&mut b, &initial);
        eprintln!("{books} books and {} annotations, initial apply: {:?}", books * 10, start.elapsed());
        assert_eq!(number(&b, "SELECT count(*) FROM documents"), books);
        assert_eq!(number(&b, "SELECT count(*) FROM highlights"), books * 10);
        let cursor = (initial.epoch, initial.to_seq);
        drop(initial.rows);

        assert_eq!(a.execute("UPDATE highlights SET comment='Edited',updated_at=2 WHERE id='d1-1'", []).unwrap(), 1);
        let start = Instant::now();
        let delta = export(&a, Some((&cursor.0, cursor.1))).unwrap();
        let exported = start.elapsed();
        assert_eq!(delta.from_seq, cursor.1);
        assert_eq!(delta.rows.len(), 1);
        assert_eq!(delta.rows[0].key, "d1-1");
        let start = Instant::now();
        let result = receive(&mut b, &delta);
        let applied = start.elapsed();
        eprintln!(
            "{books} books and {} annotations, one highlight: export {exported:?}, apply {applied:?}, writer lock {:?}",
            books * 10,
            WRITE_TIME.get()
        );
        assert!(result.changed);
        assert_eq!(string(&b, "SELECT comment FROM highlights WHERE id='d1-1'"), "Edited");
    }
}

use super::*;
use crate::commands::documents::{
    ImportOptions, ImportOutcome, PdfMeta, finalize_pdf_import_inner, get_doc, import_one, relink_document_inner,
};
use crate::commands::settings::remove_orphan_library_files;
use crate::document_processing::{Format, hash};
use crate::sync::net::files::FileEngine;
use std::io::{self, Write};
use std::sync::atomic::Ordering;

impl Device {
    fn import(&self, path: &Path) -> String {
        let ImportOutcome::Imported { id, .. } =
            import_one(&mut self.state.db.conn(), &self.state.covers_dir, path, &ImportOptions { copy_to: None }).unwrap()
        else {
            panic!()
        };
        id
    }
    fn book(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.sync.dir.join(name);
        fs::write(&path, bytes).unwrap();
        self.import(&path);
        path
    }
    fn local(&self, name: &str) -> String {
        self.state.db.conn().query_row("SELECT id FROM documents WHERE file_name=?1", [name], |r| r.get(0)).unwrap()
    }
    fn partial(&self, id: &str) -> PathBuf {
        self.sync.dir.join("sync/partial").join(format!("{}.part", get_doc(&self.state.db.conn(), id).unwrap().content_hash))
    }
    fn download(&self, id: &str) -> thread::JoinHandle<AppResult<()>> {
        let c = self.sync.clone();
        let id = id.to_owned();
        thread::spawn(move || c.download_book(&id))
    }
    fn pause(&self) -> (mpsc::Receiver<()>, mpsc::Sender<()>) {
        let (ready, rx) = mpsc::channel();
        let (tx, resume) = mpsc::channel();
        let mut paused = false;
        *lock(&self.sync.running().unwrap().downloads.on_write) = Some(Box::new(move |offset| {
            if offset > 0 && !paused {
                paused = true;
                ready.send(()).unwrap();
                resume.recv_timeout(Duration::from_secs(20)).unwrap();
            }
            Ok(())
        }));
        (rx, tx)
    }
}

fn pdf_pair() -> (Device, Device, String) {
    let a = Device::new();
    let b = Device::new();
    let mut bytes = vec![0; 2 * 1024 * 1024];
    bytes[..8].copy_from_slice(b"%PDF-1.5");
    a.book("file.pdf", &bytes);
    a.book("other.txt", b"a second book");
    a.pair(&b);
    a.approve_both(&b);
    let id = b.local("file.pdf");
    (a, b, id)
}

#[test]
fn cut_then_restart_resumes_and_cleans_partials() {
    let (_a, mut b, id) = pdf_pair();
    let part = b.partial(&id);
    let mut previous = 0;
    for restart in [false, true] {
        let (blocked, go) = b.pause();
        let download = b.download(&id);
        blocked.recv_timeout(Duration::from_secs(10)).unwrap();
        b.sync.running().unwrap().service.cut_files();
        go.send(()).unwrap();
        assert!(download.join().unwrap().is_err());
        let length = fs::metadata(&part).unwrap().len();
        assert!(length > previous && length < 2 * 1024 * 1024);
        previous = length;
        if restart {
            let stale = b.partial(&b.local("other.txt"));
            fs::write(&stale, b"x").unwrap();
            fs::File::options()
                .write(true)
                .open(&stale)
                .unwrap()
                .set_modified(std::time::SystemTime::now() - Duration::from_secs(8 * 86400))
                .unwrap();
            let unknown = part.with_file_name("unknown.part");
            fs::write(&unknown, b"x").unwrap();
            b.sync.shutdown();
            b.sync = Controller::load(b.state.data_dir.clone(), None);
            b.sync.set_active(false);
            b.sync.startup();
            assert!(b.sync.status().enabled);
            assert_eq!(fs::metadata(&part).unwrap().len(), previous);
            assert!(!stale.exists() && !unknown.exists());
        }
    }
    let mut first = true;
    *lock(&b.sync.running().unwrap().downloads.on_write) = Some(Box::new(move |offset| {
        if first {
            assert_eq!(offset, previous);
            first = false;
        }
        Ok(())
    }));
    b.sync.download_book(&id).unwrap();
    assert!(!part.exists());
    assert_eq!(b.count("documents WHERE remote_only=0"), 1);
}

#[test]
fn queue_cancel_disk_full_and_parallel_sync() {
    let (a, b, id) = pdf_pair();
    let other = b.local("other.txt");
    let part = b.partial(&id);
    let running = b.sync.running().unwrap();
    let (blocked, go) = b.pause();
    let first = b.download(&id);
    blocked.recv_timeout(Duration::from_secs(10)).unwrap();
    let next = b.download(&other);
    wait(|| running.downloads.len() == 2);
    b.sync.cancel_download(&other);
    wait(|| next.is_finished());
    assert!(next.join().unwrap().unwrap_err().to_string().contains("canceled"));
    assert!(!b.partial(&other).exists());
    a.state.db.conn().execute("UPDATE documents SET title='Edited' WHERE format='pdf'", []).unwrap();
    b.sync.sync_now(None).unwrap();
    assert_eq!(b.count("documents WHERE title='Edited'"), 1);
    b.sync.cancel_download(&id);
    go.send(()).unwrap();
    assert!(first.join().unwrap().unwrap_err().to_string().contains("canceled"));
    let len = fs::metadata(&part).unwrap().len();
    assert!(len > 0);
    *lock(&running.downloads.on_write) = Some(Box::new(|_| Err(io::ErrorKind::StorageFull.into())));
    assert!(b.sync.download_book(&id).unwrap_err().to_string().contains("free space"));
    assert_eq!(fs::metadata(&part).unwrap().len(), len);
    *lock(&running.downloads.on_write) = None;
    b.sync.download_book(&id).unwrap();
    assert_eq!(b.count("documents WHERE title='Edited' AND remote_only=0"), 1);
}

#[test]
fn deletion_or_relink_during_transfer_wins() {
    let (a, b, id) = pdf_pair();
    let other = b.local("other.txt");
    let path = a.sync.dir.join("other.txt");
    let before = merge::export(&b.state.db.conn(), None).unwrap();
    relink_document_inner(&mut b.state.db.conn(), &other, &path, Format::Txt, &hash::file_hash(&path).unwrap(), false).unwrap();
    assert_eq!(b.count("documents WHERE text_indexed=1 AND remote_only=0"), 1);
    assert_eq!(b.count("doc_text WHERE doc_text MATCH 'second'"), 1);
    assert_eq!(merge::export(&b.state.db.conn(), None).unwrap().to_seq, before.to_seq);
    let part = b.partial(&id);
    let (blocked, go) = b.pause();
    let download = b.download(&id);
    blocked.recv_timeout(Duration::from_secs(10)).unwrap();
    let backup = b.sync.dir.join("library.zip");
    write_backup(&b.state, &backup).unwrap();
    let zip = zip::ZipArchive::new(fs::File::open(&backup).unwrap()).unwrap();
    assert!(zip.file_names().all(|n| !n.unwrap().contains("part")));
    assert_eq!(remove_orphan_library_files(&b.state).unwrap(), 0);
    assert!(part.exists());
    b.state.db.conn().execute("DELETE FROM documents WHERE id=?1", [&id]).unwrap();
    go.send(()).unwrap();
    download.join().unwrap().unwrap();
    assert!(!part.exists());
    assert_eq!(b.count("documents"), 1);
    assert_eq!(remove_orphan_library_files(&b.state).unwrap(), 0);
}

#[test]
fn revoke_transfers_before_registration() {
    for action in ["unpair", "off", "restore", "exit"] {
        let (a, b, id) = pdf_pair();
        let (blocked, go) = b.pause();
        let download = b.download(&id);
        blocked.recv_timeout(Duration::from_secs(10)).unwrap();
        let part = b.partial(&id);
        let len = fs::metadata(&part).unwrap().len();
        match action {
            "unpair" => {
                b.sync.unpair(&a.id()).unwrap();
            }
            "off" => {
                b.sync.set_enabled(false).unwrap();
            }
            "restore" => {
                b.sync.restore(|| Ok(())).unwrap();
            }
            _ => b.sync.shutdown(),
        }
        go.send(()).unwrap();
        assert!(download.join().unwrap().unwrap_err().to_string().contains("canceled"));
        assert_eq!(fs::metadata(part).unwrap().len(), len);
        assert_eq!(b.count("documents WHERE remote_only=1"), 2);
    }
}

#[test]
fn file_slots_are_independent_of_sync_and_wrong_formats_never_publish() {
    let a = Device::new();
    let b = Device::new();
    a.book("bad.pdf", b"just text");
    a.book("bad.txt", b"%PDF-1.5\n");
    a.pair(&b);
    a.approve_both(&b);
    let r = b.sync.running().unwrap();
    let peer = r.service.peers().pop().unwrap();
    let connect = || r.service.file_connection(&peer, None, |_| {});
    let one = connect().unwrap();
    let two = connect().unwrap();
    assert!(matches!(connect(), Err(NetError { code: NetErrorCode::Busy, .. })));
    b.sync.sync_now(None).unwrap();
    drop((one, two));
    for name in ["bad.pdf", "bad.txt"] {
        let id = b.local(name);
        assert!(b.sync.download_book(&id).unwrap_err().to_string().contains("file type"));
    }
    assert_eq!(b.count("documents WHERE remote_only=1"), 2);
    assert!(!b.state.library_dir().exists());
}

fn archive(path: &Path, parts: &[(&str, &[u8])]) {
    let mut z = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for &(name, data) in parts {
        z.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
}

#[test]
fn downloads_all_formats_preserve_history_and_do_not_export_changes() {
    let a = Device::new();
    let b = Device::new();
    a.book("plain.txt", b"Needle in the book");
    a.book("notes.md", b"# Needle\nmarkdown");
    a.book("manual.pdf", b"%PDF-1.4\n%%EOF");
    let mut png = io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(8, 12).write_to(&mut png, image::ImageFormat::Png).unwrap();
    let png = png.into_inner();
    let epub = a.sync.dir.join("novel.epub");
    archive(&epub,&[
        ("META-INF/container.xml",br#"<container><rootfile full-path="content.opf"/></container>"#),
        ("content.opf",br#"<package><manifest><item id="c" href="text.xhtml" media-type="application/xhtml+xml"/><item id="i" href="cover.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="c"/></spine></package>"#),
        ("text.xhtml",b"<p>Needle inside the chapter</p>"),("cover.png",&png)]);
    a.import(&epub);
    let cbz = a.sync.dir.join("comic.cbz");
    archive(&cbz, &[("1.png", &png), ("2.png", &png)]);
    a.import(&cbz);
    let word = a.sync.dir.join("book.docx");
    archive(&word,&[("word/document.xml",br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Needle</w:t></w:r></w:p></w:body></w:document>"#)]);
    a.import(&word);
    let deck = a.sync.dir.join("deck.pptx");
    archive(&deck,&[
        ("ppt/presentation.xml",br#"<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="257" r:id="rId9"/></p:sldIdLst></p:presentation>"#),
        ("ppt/_rels/presentation.xml.rels",br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Target="slides/slide2.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide"/></Relationships>"#),
        ("ppt/slides/slide2.xml",br#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Needle</a:t></a:r></a:p></p:sld>"#)]);
    a.import(&deck);
    a.state
        .db
        .conn()
        .execute_batch(
            "UPDATE documents SET favorite=1,progress=0.42,status='reading',opened_at=123;
        UPDATE documents SET author='Reader',title='../../CON' WHERE format='txt';
        INSERT INTO tags(id,name,color) VALUES ('tag','tag','#123456');
        INSERT INTO document_tags SELECT id,'tag' FROM documents;",
        )
        .unwrap();
    a.pair(&b);
    a.approve_both(&b);
    let dir = b.state.library_dir();
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("Book.txt"), "owned").unwrap();
    let before = merge::export(&b.state.db.conn(), None).unwrap();
    for name in ["plain.txt", "notes.md", "novel.epub", "comic.cbz", "book.docx", "deck.pptx", "manual.pdf"] {
        let id = b.local(name);
        let old = get_doc(&b.state.db.conn(), &id).unwrap();
        assert!(old.remote_only);
        b.sync.download_book(&id).unwrap();
        let doc = get_doc(&b.state.db.conn(), &id).unwrap();
        assert!(!doc.remote_only && !doc.missing);
        let path = Path::new(&doc.path);
        assert_eq!(path.parent(), Some(dir.as_path()));
        assert_eq!(path.extension(), Path::new(name).extension());
        assert_eq!(hash::file_hash(path).unwrap(), old.content_hash);
        assert_eq!(
            (&doc.title, &doc.author, doc.favorite, doc.progress, &doc.status, doc.added_at, doc.opened_at, doc.updated_at, &doc.tag_ids),
            (&old.title, &old.author, old.favorite, old.progress, &old.status, old.added_at, old.opened_at, old.updated_at, &old.tag_ids)
        );
        if name == "plain.txt" {
            assert_eq!(path, dir.join("Book (1).txt"));
        }
        if matches!(name, "comic.cbz" | "novel.epub") {
            assert!(doc.has_cover);
        }
        if name == "manual.pdf" {
            assert!(!doc.text_indexed && !doc.metadata_ready);
            let meta = PdfMeta {
                title: Some("Override".into()),
                author: Some("Override".into()),
                description: Some("Override".into()),
                published: Some("2025".into()),
                page_count: 23,
            };
            let done = finalize_pdf_import_inner(&b.state.db.conn(), &b.state.covers_dir, &id, &doc.content_hash, meta, None).unwrap();
            assert!(done.metadata_ready && !done.text_indexed);
            assert_eq!(done.page_count, Some(23));
            assert_eq!(done.title, "manual");
            assert!(done.author.is_none() && done.description.is_none() && done.published.is_none());
        } else {
            assert!(doc.metadata_ready && doc.text_indexed);
            assert_eq!(doc.page_count, old.page_count);
            if name != "comic.cbz" {
                assert!(
                    b.state
                        .db
                        .conn()
                        .prepare("SELECT 1 FROM doc_text WHERE document_id=?1 AND doc_text MATCH 'Needle'")
                        .unwrap()
                        .exists([&id])
                        .unwrap(),
                    "{name}"
                );
            }
        }
    }
    assert_eq!(fs::read(dir.join("Book.txt")).unwrap(), b"owned");
    let delta = merge::export(&b.state.db.conn(), Some((&before.epoch, before.to_seq))).unwrap();
    assert!(delta.rows.is_empty() && delta.tombstones.is_empty() && delta.aliases.is_empty());
    assert_eq!(delta.to_seq, before.to_seq);
    b.sync.sync_now(None).unwrap();
    assert_eq!(b.count("documents WHERE remote_only=0"), 7);
}

#[test]
fn sender_refuses_unknown_missing_changed_and_unapproved_books() {
    let a = Device::new();
    let b = Device::new();
    let path = a.book("name.txt", b"first");
    a.pair(&b);
    a.approve_both(&b);
    let id = b.local("name.txt");
    let err = || b.sync.download_book(&id).unwrap_err().to_string();
    let hash = hash::file_hash(&path).unwrap();
    let part = b.partial(&id);
    let saved = lock(&a.sync.inner).settings.approved_peers.clone();
    lock(&a.sync.inner).settings.approved_peers.clear();
    assert!(err().contains("paired"));
    lock(&a.sync.inner).settings.approved_peers = saved;
    let saved = std::mem::take(&mut lock(&b.sync.inner).settings.approved_peers);
    assert!(err().contains("No approved device"));
    lock(&b.sync.inner).settings.approved_peers = saved;
    fs::write(&path, "other").unwrap();
    assert!(err().contains("changed"));
    fs::write(&path, "first").unwrap();
    a.state.db.conn().execute("UPDATE documents SET missing=1", []).unwrap();
    assert!(err().contains("does not have"));
    a.state.db.conn().execute("UPDATE documents SET missing=0", []).unwrap();
    for size in [-1, 0, 6, i64::MAX] {
        b.state.db.conn().execute("UPDATE documents SET file_size=?1", [size]).unwrap();
        assert!(err().contains("size"));
    }
    b.state.db.conn().execute("UPDATE documents SET file_size=5", []).unwrap();
    fs::write(&part, "xx").unwrap();
    assert!(err().contains("expected content"));
    assert!(!part.exists());
    a.state.db.conn().execute("DELETE FROM documents WHERE hash=?1", [hash]).unwrap();
    assert!(err().contains("does not have"));
    a.sync.unpair(&b.id()).unwrap();
    assert!(b.sync.download_book(&id).is_err());
    assert_eq!(b.count("documents WHERE remote_only=1"), 1);
}

struct Events(mpsc::Sender<serde_json::Value>);

impl SyncHost for Events {
    fn emit(&self, event: &str, value: serde_json::Value) {
        if event == "sync-download" {
            let _ = self.0.send(value);
        }
    }
}

#[test]
fn phone_only_dials_and_desktop_can_cancel_while_waiting() {
    let phone = Device::new();
    phone.sync.set_enabled(false).unwrap();
    phone.sync.phone.store(true, Ordering::Release);
    phone.sync.set_enabled(true).unwrap();
    assert!(phone.sync.status().port.is_none());
    let mut desk = Device::new();
    let (tx, events) = mpsc::channel();
    desk.sync.shutdown();
    desk.sync = Controller::load(desk.state.data_dir.clone(), Some(Box::new(Events(tx))));
    desk.sync.set_active(false);
    desk.sync.startup();
    phone.book("name.txt", &b"a book on the phone\n".repeat(100_000));
    phone.pair(&desk);
    phone.approve_both(&desk);
    phone.sync.sync_now(None).unwrap();
    let id = desk.local("name.txt");
    let runtime = desk.sync.running().unwrap();
    let peer = runtime.service.peers().pop().unwrap();
    let waiting = || !runtime.adapter.wanted(&peer).is_empty();
    let task = desk.download(&id);
    wait(waiting);
    desk.sync.cancel_download(&id);
    assert!(task.join().unwrap().unwrap_err().to_string().contains("canceled"));
    let stranger = PeerRecord { fingerprint: "other".into(), ..peer.clone() };
    let task = desk.download(&id);
    wait(waiting);
    assert!(runtime.adapter.wanted(&stranger).is_empty());
    phone.sync.sync_now(None).unwrap();
    wait(|| task.is_finished());
    task.join().unwrap().unwrap();
    assert_eq!(desk.count("documents WHERE remote_only=0"), 1);
    let events: Vec<_> = events.try_iter().collect();
    let text = |v: &serde_json::Value, key: &str| v.get(key).unwrap().as_str().unwrap_or_default().to_owned();
    let mut states: Vec<_> = events.iter().map(|e| text(e, "state")).collect();
    states.dedup();
    assert_eq!(states, ["connecting", "canceled", "connecting", "downloading", "checking", "done"]);
    let message = format!("Waiting for {}. Open BookShelf on it.", sanitize_device_name(&peer.name));
    assert_eq!(text(events.first().unwrap(), "message"), message);
    assert!(events.iter().all(|e| text(e, "documentId") == id));
    let done = events.last().unwrap();
    assert_eq!((done["received"].as_u64(), done["total"].as_u64()), (Some(2_000_000), Some(2_000_000)));
}

#[test]
fn decisions_survive_attempts_and_cover_only_previewed_keys() {
    for keep in [false, true] {
        let a = Device::new();
        let b = Device::new();
        a.seed(1, 56);
        a.state.db.conn().execute("UPDATE documents SET title='Same'", []).unwrap();
        a.pair(&b);
        a.sync.sync_now(None).unwrap();
        let running = b.sync.running().unwrap();
        let id = a.id();
        let retry = |state| {
            b.sync.begin(&running, &id, true, false).unwrap();
            assert_eq!(b.peer().state, state);
            b.sync.finish(&running, &id, &Err(NetError::new(NetErrorCode::Timeout, "test"))).unwrap_err();
            assert_eq!(b.peer().state, state);
            assert!(b.sync.preview(&id).is_ok());
        };
        retry(SyncPeerState::FirstMerge);
        b.sync.decide(&id, false).unwrap();
        if a.peer().state == SyncPeerState::FirstMerge {
            a.sync.decide(&b.id(), false).unwrap();
        }
        a.state.db.conn().execute("DELETE FROM documents WHERE hash!='book56'", []).unwrap();
        a.sync.sync_now(None).unwrap();
        retry(SyncPeerState::Removals);
        assert_eq!(b.sync.preview(&id).unwrap().books_removed.len(), 50);
        a.seed(55, 55);
        a.state.db.conn().execute("DELETE FROM documents WHERE hash='book56'", []).unwrap();
        b.sync.decide(&id, keep).unwrap();
        assert_eq!(b.peer().state, SyncPeerState::Removals);
        let preview = b.sync.preview(&id).unwrap();
        assert_eq!(preview.removed_count, 55);
        assert!(preview.removed_keys.contains("book56"));
        assert_eq!(b.count("documents"), 56);
        b.sync.begin(&running, &id, true, false).unwrap();
        b.sync.decide(&id, keep).unwrap();
        assert_eq!(b.count("documents"), if keep { 56 } else { 1 });
    }
}

#[test]
fn position_uses_only_a_real_paired_origin() {
    let a = Device::new();
    let b = Device::new();
    a.seed(1, 1);
    a.pair(&b);
    a.approve_both(&b);
    let name = || a.sync.position_device("book1").unwrap();
    assert_eq!(name(), None);
    b.state.db.conn().execute("UPDATE documents SET progress=0.4", []).unwrap();
    b.sync.sync_now(None).unwrap();
    assert_eq!(name(), Some(a.peer().name));
    a.state.db.conn().execute("UPDATE sync_clock SET clock=1 WHERE field='position'", []).unwrap();
    assert_eq!(name(), None);
    a.state.db.conn().execute("UPDATE documents SET progress=0.7", []).unwrap();
    assert_eq!(name(), None);
    a.state.db.conn().execute("UPDATE sync_clock SET origin=?1 WHERE field='position'", [b.id()]).unwrap();
    a.sync.unpair(&b.id()).unwrap();
    assert_eq!(name(), None);
}

#[test]
fn hostile_requests_and_offers_get_nothing() {
    let a = Device::new();
    let b = Device::new();
    let path = a.book("name.txt", b"first");
    a.pair(&b);
    a.approve_both(&b);
    let running = b.sync.running().unwrap();
    let peer = running.service.peers().pop().unwrap();
    let hash = hash::file_hash(&path).unwrap();
    let ask = |key: &str, hash: &str, offset| loop {
        let book = files::Book { sync_key: key.into(), hash: hash.into() };
        let mut out = Vec::new();
        let result = running.service.file_connection(&peer, None, |_| {}).unwrap().receive(&book, 100, offset, &mut out, |_| {});
        assert!(out.is_empty());
        match result.unwrap_err() {
            files::TransferError::Net(e) if e.code == NetErrorCode::Busy => thread::sleep(Duration::from_millis(10)),
            err => break err,
        }
    };
    for key in ["../../name.txt", &path.to_string_lossy(), "name.txt", "' OR 1=1 --"] {
        assert!(matches!(ask(key, &hash, 0), files::TransferError::NotHere));
    }
    assert!(matches!(ask("", &hash, 0), files::TransferError::Net(_)));
    assert!(matches!(ask(&hash, "../name", 0), files::TransferError::Net(_)));
    assert!(matches!(ask(&hash, &"0".repeat(64), 0), files::TransferError::Changed));
    assert!(matches!(ask(&hash, &hash, 50), files::TransferError::Changed));
    // Nobody asked for this book, so the offer is dropped.
    let link = running.service.file_connection(&peer, None, |_| {}).unwrap();
    assert!(link.offer(running.adapter.as_ref(), files::Book { sync_key: hash.clone(), hash: hash.clone() }).is_err());
    b.sync.download_book(&b.local("name.txt")).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"first");
}

#[test]
fn content_changed_by_a_sync_during_the_transfer_is_reported() {
    let (_a, b, id) = pdf_pair();
    let part = b.partial(&id);
    let (blocked, go) = b.pause();
    let download = b.download(&id);
    blocked.recv_timeout(Duration::from_secs(10)).unwrap();
    b.state.db.conn().execute("UPDATE documents SET hash=?1 WHERE id=?2", ["1".repeat(64), id]).unwrap();
    go.send(()).unwrap();
    assert!(download.join().unwrap().unwrap_err().to_string().contains("changed"));
    assert!(!part.exists());
    assert_eq!(b.count("documents WHERE remote_only=1"), 2);
}

#[test]
fn maintenance_waits_for_a_file_that_is_being_registered() {
    let a = Device::new();
    let b = Device::new();
    let source = a.book("name.txt", b"a book");
    a.pair(&b);
    a.approve_both(&b);
    let id = b.local("name.txt");
    let part = b.partial(&id);
    fs::create_dir_all(part.parent().unwrap()).unwrap();
    fs::copy(&source, &part).unwrap();
    let prepared = crate::commands::documents::remote::prepare(&part, Format::Txt, || true).unwrap();
    let digest = hash::file_hash(&part).unwrap();
    let mut db = open_db(&b.sync.dir).unwrap();
    thread::scope(|scope| {
        let sweep = Mutex::new(None);
        let active = || {
            lock(&sweep).get_or_insert_with(|| scope.spawn(|| remove_orphan_library_files(&b.state).unwrap()));
            thread::sleep(Duration::from_millis(100));
            true
        };
        assert!(prepared.publish(&mut db, &b.sync.dir, &part, &id, &digest, active).unwrap());
        assert_eq!(lock(&sweep).take().unwrap().join().unwrap(), 0);
    });
    assert_eq!(fs::read(get_doc(&b.state.db.conn(), &id).unwrap().path).unwrap(), b"a book");
}

#[test]
fn relinking_a_remote_book_extracts_it_and_keeps_synced_details() {
    let a = Device::new();
    let b = Device::new();
    let mut png = io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(8, 12).write_to(&mut png, image::ImageFormat::Png).unwrap();
    let comic = a.sync.dir.join("comic.cbz");
    archive(&comic, &[("1.png", png.get_ref()), ("2.png", png.get_ref())]);
    a.import(&comic);
    let pdf = a.book("manual.pdf", b"%PDF-1.4\n%%EOF");
    a.pair(&b);
    a.approve_both(&b);
    let before = merge::export(&b.state.db.conn(), None).unwrap().to_seq;
    for (path, format) in [(&comic, Format::Cbz), (&pdf, Format::Pdf)] {
        let id = b.local(path.file_name().unwrap().to_str().unwrap());
        let mut conn = b.state.db.conn();
        // The test helper stores covers beside the file it links.
        relink_document_inner(&mut conn, &id, path, format, &hash::file_hash(path).unwrap(), false).unwrap();
        let doc = get_doc(&conn, &id).unwrap();
        assert!(!doc.remote_only && !doc.missing);
        if format == Format::Cbz {
            assert!(doc.has_cover && doc.page_count == Some(2) && doc.metadata_ready);
        } else {
            assert!(!doc.metadata_ready && !doc.text_indexed);
            let meta = PdfMeta {
                title: Some("Override".into()),
                author: Some("Override".into()),
                description: None,
                published: None,
                page_count: 3,
            };
            let done = finalize_pdf_import_inner(&conn, &b.state.covers_dir, &id, &doc.content_hash, meta, None).unwrap();
            assert_eq!((done.title.as_str(), done.author, done.page_count), ("manual", None, Some(3)));
        }
    }
    assert_eq!(merge::export(&b.state.db.conn(), None).unwrap().to_seq, before);
}

#[test]
fn an_answer_given_while_a_session_ends_is_used_at_once() {
    let a = Device::new();
    let b = Device::new();
    a.seed(1, 8);
    a.pair(&b);
    a.approve_both(&b);
    a.state.db.conn().execute("DELETE FROM documents WHERE id IN ('book1','book2','book3')", []).unwrap();
    a.sync.sync_now(None).unwrap();
    assert_eq!(b.peer().state, SyncPeerState::Removals);
    b.sync.set_active(true);
    let running = b.sync.running().unwrap();
    // Let the sync that follows waking up pass. The next one is a minute away.
    thread::sleep(Duration::from_secs(2));
    assert!(!running.service.sync_in_progress(&a.id()));
    lock(&b.sync.inner).progress.get_mut(&a.id()).unwrap().choice = Some(RemovalChoice::Approve);
    let report = SyncReport {
        peer_device_id: a.id(),
        sent: DirectionOutcome::Applied { changed: false },
        received: DirectionOutcome::NeedsConfirmation { removals: 3 },
        received_error: None,
    };
    b.sync.finish(&running, &a.id(), &Ok(report)).unwrap();
    wait(|| b.count("documents") == 5);
}

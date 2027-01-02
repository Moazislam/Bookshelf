use super::*;
mod phase5;
use crate::commands::settings::{inspect_or_restore_with_sync, write_backup};
use crate::database::Db;
use crate::state::AppState;
use std::{fs, net::TcpStream, thread};

struct Device {
    sync: Arc<Controller>,
    state: AppState,
    _temp: tempfile::TempDir,
}

impl Device {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().to_owned();
        let db = Arc::new(Db::open(&dir.join("library.db")).unwrap());
        let state = AppState { db, data_dir: dir.clone(), covers_dir: dir.join("covers") };
        let sync = Controller::load(dir, None);
        assert!(!sync.status().enabled);
        assert!(sync.running().is_err());
        // Test requests drive the two devices deterministically.
        sync.set_active(false);
        sync.set_enabled(true).unwrap();
        Self { sync, state, _temp: temp }
    }

    fn id(&self) -> String {
        self.sync.running().unwrap().service.device_id().into()
    }

    fn address(&self) -> String {
        format!("127.0.0.1:{}", self.sync.status().port.unwrap())
    }

    fn peer(&self) -> SyncPeer {
        self.sync.status().peers.into_iter().next().unwrap()
    }

    fn count(&self, table: &str) -> i64 {
        self.state.db.conn().query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    fn seed(&self, start: i64, end: i64) {
        for i in start..=end {
            self.state.db.conn().execute(
                "INSERT INTO documents(id,path,hash,format,file_name,title,added_at,updated_at) VALUES (?1,?1,?1,'txt','book.txt',?1,1,1)",
                [format!("book{i}")],
            ).unwrap();
        }
    }

    fn pair(&self, other: &Self) {
        other.sync.open_pairing().unwrap();
        let address = other.address();
        let sync = self.sync.clone();
        let pair = thread::spawn(move || sync.pair_with(&address));
        for device in [self, other] {
            wait(|| device.sync.answer_pairing(true).is_ok());
        }
        assert_eq!(pair.join().unwrap().unwrap().device_id, other.id());
        wait(|| !other.sync.status().pairing_open);
    }

    fn approve_both(&self, other: &Self) {
        self.sync.sync_now(None).unwrap();
        assert_eq!(self.peer().state, SyncPeerState::FirstMerge);
        assert_eq!(other.peer().state, SyncPeerState::FirstMerge);
        self.sync.decide(&other.id(), false).unwrap();
        // Single approval combines both devices when neither would lose books.
        if other.peer().state == SyncPeerState::FirstMerge {
            other.sync.decide(&self.id(), false).unwrap();
        }
        assert!(!self.sync.status().merge_backups.is_empty());
        assert!(!other.sync.status().merge_backups.is_empty());
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        self.sync.shutdown();
    }
}

fn wait(mut ready: impl FnMut() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(start.elapsed() < Duration::from_secs(12), "timed out waiting for sync");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn two_libraries_preview_edit_remove_keep_and_unpair() {
    let a = Device::new();
    let b = Device::new();
    a.seed(1, 8);
    b.seed(9, 9);
    a.state
        .db
        .conn()
        .execute_batch(
            "INSERT INTO highlights(id,document_id,locator,anchor,text,created_at,updated_at)
        VALUES ('h','book4','1','{}','passage',1,1);",
        )
        .unwrap();
    a.pair(&b);
    a.sync.sync_now(None).unwrap();
    assert_eq!(a.count("documents"), 8);
    assert_eq!(b.count("documents"), 1);
    assert_eq!(a.count("sync_cursors"), 0);
    assert_eq!(b.count("sync_cursors"), 0);
    assert_eq!(a.sync.preview(&b.id()).unwrap().books_added, ["book9"]);
    assert_eq!(b.sync.preview(&a.id()).unwrap().added_count, 8);
    a.approve_both(&b);
    assert_eq!(a.count("documents"), 9);
    assert_eq!(b.count("documents"), 9);
    assert!(b.peer().last_sync_at.is_some());
    a.state.db.conn().execute("UPDATE documents SET author='Author' WHERE id='book7'", []).unwrap();
    a.sync.sync_now(Some(&b.id())).unwrap();
    assert_eq!(b.count("documents WHERE author='Author'"), 1);
    b.state.db.conn().execute("UPDATE documents SET title='Edited' WHERE hash='book7'", []).unwrap();
    b.sync.sync_now(None).unwrap();
    assert_eq!(a.count("documents WHERE title='Edited'"), 1);

    a.state.db.conn().execute("DELETE FROM documents WHERE id IN ('book1','book2','book3')", []).unwrap();
    a.sync.sync_now(None).unwrap();
    assert_eq!(b.peer().state, SyncPeerState::Removals);
    assert_eq!(b.peer().removals, 3);
    assert_eq!(b.count("documents"), 9);
    b.sync.decide(&a.id(), false).unwrap();
    assert_eq!(b.count("documents"), 6);
    a.state.db.conn().execute("DELETE FROM documents WHERE id IN ('book4','book5','book6')", []).unwrap();
    a.sync.sync_now(None).unwrap();
    assert_eq!(b.peer().state, SyncPeerState::Removals);
    assert_eq!(a.count("highlights"), 0);
    b.sync.decide(&a.id(), true).unwrap();
    assert_eq!(a.count("documents"), 6);
    assert_eq!(a.count("highlights"), 1);
    assert_eq!(b.count("documents"), 6);
    assert_eq!(b.peer().state, SyncPeerState::Idle);
    assert!(b.sync.decide(&a.id(), true).is_err());
    a.sync.unpair(&b.id()).unwrap();
    assert_eq!(a.count("sync_cursors"), 0);
    assert!(lock(&a.sync.inner).settings.approved_peers.is_empty());
    assert!(a.sync.status().peers.is_empty());
    assert!(b.sync.sync_now(None).is_err());
}

#[test]
fn restore_pauses_both_directions_and_preserves_device_files() {
    let a = Device::new();
    let b = Device::new();
    a.seed(1, 2);
    a.pair(&b);
    a.approve_both(&b);
    let marker = a.sync.dir.join("sync/local-only");
    fs::write(&marker, b"local").unwrap();
    let archive = a.sync.dir.join("backup.zip");
    write_backup(&a.state, &archive).unwrap();
    let zip = zip::ZipArchive::new(fs::File::open(&archive).unwrap()).unwrap();
    assert!(
        zip.file_names().all(|name| name.is_ok_and(|n| matches!(n.as_ref(), "library.db" | "manifest.json") || n.starts_with("covers/")))
    );
    let old = a.sync.running().unwrap();
    let identity = old.service.identity().fingerprint().to_owned();
    let id = a.id();
    for choice in ["merge", "replace"] {
        b.state.db.conn().execute("UPDATE documents SET title='Changed'", []).unwrap();
        b.sync.sync_now(None).unwrap();
        inspect_or_restore_with_sync(&a.sync, &a.state, &archive, false, None).unwrap();
        assert!(a.sync.status().restore_pending);
        assert!(Controller::load(a.sync.dir.clone(), None).status().restore_pending);
        assert_eq!(a.id(), id);
        assert_eq!(a.sync.running().unwrap().service.identity().fingerprint(), identity);
        assert_eq!(fs::read(&marker).unwrap(), b"local");
        assert_eq!(a.peer().device_id, b.id());
        assert!(old.adapter.export(None).is_err());
        assert!(a.sync.sync_now(None).is_err());
        let error = b.sync.running().unwrap().service.sync_with(&id, Some(&a.address())).unwrap_err();
        assert_eq!(error.code, NetErrorCode::Busy);
        assert_eq!(a.count("documents WHERE title='Changed'"), 0);
        assert!(!a.sync.resolve_restore(choice).unwrap().restore_pending);
        a.sync.sync_now(None).unwrap();
        let expected = if choice == "merge" { 2 } else { 0 };
        assert_eq!(a.count("documents WHERE title='Changed'"), expected);
        assert_eq!(b.count("documents WHERE title='Changed'"), expected);
    }
}

#[test]
fn off_closes_port_backoff_resets_and_corrupt_state_is_disabled() {
    let a = Device::new();
    let b = Device::new();
    a.pair(&b);
    a.approve_both(&b);
    let address = b.address();
    let old = b.sync.running().unwrap();
    b.sync.set_enabled(false).unwrap();
    assert!(TcpStream::connect(&address).is_err());
    assert!(old.adapter.export(None).is_err());
    assert!(a.sync.sync_now(None).is_err());
    assert_eq!(a.peer().state, SyncPeerState::Offline);
    let running = a.sync.running().unwrap();
    let id = a.peer().device_id;
    for seconds in [60, 120, 300, 600, 600] {
        let now = Instant::now();
        let deadline = lock(&a.sync.inner).progress.get(&id).unwrap().retry_at.unwrap();
        assert!(deadline > now && deadline <= now + Duration::from_secs(seconds));
        assert!(deadline.duration_since(now).as_secs() >= seconds - 5);
        assert!(a.sync.sync_one(&running, &id, false, false, false).is_err());
    }
    assert!(a.sync.sync_now(None).is_err());
    assert_eq!(lock(&a.sync.inner).progress.get(&id).unwrap().failures, 1);
    b.sync.set_name("  Desk\n ").unwrap();
    b.sync.set_enabled(true).unwrap();
    assert!(!Arc::ptr_eq(&old, &b.sync.running().unwrap()));
    b.sync.sync_now(None).unwrap();
    assert_eq!(a.peer().state, SyncPeerState::Idle);
    assert_eq!(a.peer().name, "Desk");
    b.sync.shutdown();
    let restarted = Controller::load(b.sync.dir.clone(), None);
    restarted.set_active(false);
    restarted.startup();
    assert!(restarted.status().enabled);
    assert_eq!(restarted.status().device_name, "Desk");
    assert_eq!(lock(&restarted.inner).settings.approved_peers.len(), 1);
    restarted.shutdown();
    fs::write(b.sync.dir.join("sync/state.json"), b"{bad").unwrap();
    let damaged = Controller::load(b.sync.dir.clone(), None);
    damaged.startup();
    assert!(!damaged.status().enabled);
    assert!(damaged.running().is_err());
}

#[test]
fn delayed_apply_cannot_cross_revocation() {
    for action in ["off", "unpair", "restore"] {
        let a = Device::new();
        let b = Device::new();
        a.pair(&b);
        a.approve_both(&b);
        let id = b.id();
        b.seed(1, 1);
        let bytes = b.sync.running().unwrap().adapter.export(None).unwrap();
        let old = a.sync.running().unwrap();
        let (ready, held) = mpsc::channel();
        let (release, resume) = mpsc::channel();
        let worker = {
            let old = old.clone();
            let id = id.clone();
            thread::spawn(move || {
                merge::BEFORE_WRITE.with_borrow_mut(|slot| {
                    *slot = Some(Box::new(move || {
                        ready.send(()).unwrap();
                        resume.recv().unwrap();
                    }))
                });
                old.adapter.apply(&id, &bytes).unwrap();
            })
        };
        held.recv_timeout(Duration::from_secs(10)).unwrap();
        let controller = a.sync.clone();
        let revoke_id = id.clone();
        let revoke = thread::spawn(move || match action {
            "off" => {
                controller.set_enabled(false).unwrap();
            }
            "unpair" => {
                controller.unpair(&revoke_id).unwrap();
            }
            _ => {
                controller.restore(|| Ok(())).unwrap();
            }
        });
        thread::sleep(Duration::from_millis(50));
        assert!(!revoke.is_finished());
        release.send(()).unwrap();
        worker.join().unwrap();
        revoke.join().unwrap();
        b.seed(2, 2);
        assert!(old.adapter.apply(&id, &b.sync.running().unwrap().adapter.export(None).unwrap()).is_err());
        assert_eq!(a.count("documents"), 1);
    }
}

#[test]
fn replacing_a_device_and_late_answers_require_fresh_confirmation() {
    let a = Device::new();
    let b = Device::new();
    let running = a.sync.running().unwrap();
    let peer = PeerInfo { device_id: String::new(), name: String::new(), platform: String::new(), fingerprint: String::new() };
    running.pairing.show_code(1, &peer, "");
    a.sync.answer_pairing(true).unwrap();
    running.pairing.show_code(2, &peer, "");
    assert_eq!(running.pairing.wait_for_decision(2, Instant::now()), Decision::Timeout);
    a.sync.answer_pairing(false).unwrap();
    assert_eq!(running.pairing.wait_for_decision(1, Instant::now()), Decision::Reject);
    assert_eq!(running.pairing.wait_for_decision(2, Instant::now()), Decision::Reject);
    a.sync.cancel_pairing();
    a.pair(&b);
    a.approve_both(&b);
    let replacement = Device::new();
    replacement.sync.set_enabled(false).unwrap();
    replacement.state.db.conn().execute("UPDATE sync_state SET device_id=?1", [b.id()]).unwrap();
    replacement.sync.set_enabled(true).unwrap();
    replacement.seed(1, 1);
    a.pair(&replacement);
    assert!(lock(&a.sync.inner).settings.approved_peers.is_empty());
    a.sync.sync_now(None).unwrap();
    assert_eq!(a.peer().state, SyncPeerState::FirstMerge);
    assert_eq!(a.count("documents"), 0);
}

#[test]
fn resume_change_and_background_use_the_scheduler() {
    let a = Device::new();
    let b = Device::new();
    a.pair(&b);
    a.approve_both(&b);
    a.seed(1, 1);
    a.sync.set_active(true);
    wait(|| b.count("documents") == 1);
    a.seed(2, 2);
    wait(|| b.count("documents") == 2);
    a.seed(3, 3);
    a.sync.set_active(false);
    wait(|| b.count("documents") == 3);
}

#[test]
fn preview_exposes_fifty_titles_and_full_counts() {
    let a = Device::new();
    let b = Device::new();
    a.seed(1, 55);
    a.pair(&b);
    a.sync.sync_now(None).unwrap();
    let summary = b.sync.preview(&a.id()).unwrap();
    assert_eq!(summary.added_count, 55);
    assert_eq!(summary.books_added.len(), 50);
    assert!(summary.books_added.iter().all(|t| t.starts_with("book")));
    let json = serde_json::to_value(b.sync.status()).unwrap();
    assert!(json.get("supportsListening").is_some());
    assert!(json.get("restorePending").is_some());
    assert_eq!(json.pointer("/peers/0/state").and_then(serde_json::Value::as_str), Some("firstMerge"));
}

#[test]
fn status_has_plain_ips_and_invalid_input_never_opens_pairing() {
    let device = Device::new();
    assert_eq!(device.sync.status().addresses, ["127.0.0.1"]);
    let result = device.sync.pair_with("[172.28.48.1:47656]:47656");
    assert_eq!(
        result.err().unwrap().to_string(),
        "That address is not valid. Type it as shown on the computer, for example 192.168.1.12:47656."
    );
    assert!(!device.sync.status().pairing_open);
    device.sync.set_enabled(false).unwrap();
    assert!(device.sync.status().addresses.is_empty());
}

#[test]
fn scanning_pairs_both_devices_and_reports_problems_plainly() {
    let pc = Device::new();
    let phone = Device::new();
    let window = pc.sync.open_pairing().unwrap();
    let code = window.code.clone();
    let shown = serde_json::to_value(&window).unwrap();
    assert_eq!(shown["expiresInMs"], 180_000);
    assert!(shown["qr"]["path"].as_str().unwrap().starts_with("M0 0h7"));
    assert!(shown.get("code").is_none(), "the page needs only the picture");

    let problem = |text: &str| serde_json::to_value(phone.sync.pair_with_code(text).unwrap()).unwrap()["problem"].clone();
    assert_eq!(problem("https://example.com"), "invalid");
    assert_eq!(problem(&code.replace("v=1", "v=9")), "version");

    assert_eq!(phone.sync.pair_with_code(&code).unwrap().peer.unwrap().device_id, pc.id());
    wait(|| !pc.sync.status().pairing_open);
    assert_eq!(pc.peer().device_id, phone.id());
    assert_eq!(problem(&code), "expired");
    phone.approve_both(&pc);
}

#[test]
fn single_approval_exchanges_previews_combines_both_and_saves_separate_backups() {
    let pc = Device::new();
    let phone = Device::new();
    phone.sync.set_enabled(false).unwrap();
    phone.sync.phone.store(true, std::sync::atomic::Ordering::Release);
    phone.sync.set_enabled(true).unwrap();

    pc.seed(1, 3);
    phone.seed(3, 4); // book3 is on both; book1..2 only on pc; book4 only on phone
    phone.pair(&pc);
    phone.sync.sync_now(None).unwrap();

    let phone_preview = phone.sync.preview(&pc.id()).unwrap();
    assert_eq!(phone_preview.added_count, 2);
    assert_eq!(phone_preview.books_matched, 1);
    assert_eq!(phone_preview.peer_preview, Some(PreviewCounts { added: 1, matched: 1, removed: 0, tags_merged: 0 }));

    let pc_preview = pc.sync.preview(&phone.id()).unwrap();
    assert_eq!(pc_preview.added_count, 1);
    assert_eq!(pc_preview.books_matched, 1);
    assert_eq!(pc_preview.peer_preview, Some(PreviewCounts { added: 2, matched: 1, removed: 0, tags_merged: 0 }));

    // One approval on the phone combines BOTH devices and saves separate copies.
    phone.sync.decide(&pc.id(), false).unwrap();
    assert_eq!(phone.count("documents"), 4);
    assert_eq!(pc.count("documents"), 4);
    assert_eq!(phone.peer().state, SyncPeerState::Idle);
    assert_eq!(pc.peer().state, SyncPeerState::Idle);
    assert_eq!(phone.sync.status().merge_backups.len(), 1);
    assert_eq!(pc.sync.status().merge_backups.len(), 1);
    assert!(!phone.sync.status().recent_activity.is_empty());
    assert!(!pc.sync.status().recent_activity.is_empty());
}

#[test]
fn single_approval_recovers_after_connection_drop() {
    let pc = Device::new();
    let phone = Device::new();
    pc.seed(1, 2);
    phone.seed(3, 4);
    phone.pair(&pc);
    phone.sync.sync_now(None).unwrap();
    assert_eq!(phone.peer().state, SyncPeerState::FirstMerge);

    // PC goes offline right as the phone approves.
    let pc_id = pc.id();
    pc.sync.set_enabled(false).unwrap();
    assert!(phone.sync.decide(&pc_id, false).is_err());
    assert!(lock(&phone.sync.inner).settings.remote_approve_pending.contains_key(&pc_id));

    // PC comes back on a new ephemeral loopback port and reconnects; phone delivers its saved approval and combines both sides.
    pc.sync.set_enabled(true).unwrap();
    pc.sync.sync_now(None).unwrap();
    assert_eq!(phone.count("documents"), 4);
    assert_eq!(pc.count("documents"), 4);
    assert!(lock(&phone.sync.inner).settings.remote_approve_pending.is_empty());
    assert_eq!(pc.peer().state, SyncPeerState::Idle);
}

#[test]
fn single_approval_never_deletes_books_on_other_device() {
    let pc = Device::new();
    let phone = Device::new();
    pc.seed(1, 2);
    phone.seed(1, 2);
    // Delete book1 on phone with a newer timestamp so merging into PC would remove book1 on PC.
    phone.state.db.conn().execute("DELETE FROM documents WHERE id='book1'", []).unwrap();
    phone.pair(&pc);
    phone.sync.sync_now(None).unwrap();
    assert_eq!(pc.sync.preview(&phone.id()).unwrap().removed_count, 1);

    // Approving on phone must NOT delete book1 on PC.
    phone.sync.decide(&pc.id(), false).unwrap();
    assert_eq!(pc.count("documents"), 2);
    assert_eq!(pc.peer().state, SyncPeerState::FirstMerge);
    assert_eq!(pc.peer().removals, 1);
}

#[test]
fn invalid_combine_copy_keeps_the_live_library_and_sync_running() {
    let pc = Device::new();
    let phone = Device::new();
    pc.seed(1, 2);
    phone.seed(3, 3);
    phone.pair(&pc);
    phone.sync.sync_now(None).unwrap();
    phone.sync.decide(&pc.id(), false).unwrap();
    let backup = lock(&phone.sync.inner).settings.merge_backups[0].clone();
    fs::write(phone.sync.backup_path(&backup.file_name).unwrap(), b"invalid").unwrap();
    assert!(phone.sync.undo_merge(&phone.state.db, &backup.id).is_err());
    assert_eq!(phone.count("documents"), 3);
    assert!(!phone.sync.status().restore_pending);
    assert_eq!(phone.sync.status().peers.len(), 1);
    phone.sync.sync_now(None).unwrap();
}

#[test]
fn undo_merge_restores_copy_saves_current_disconnects_and_allows_repair() {
    let pc = Device::new();
    let phone = Device::new();
    pc.seed(1, 3);
    phone.seed(4, 5);
    phone.pair(&pc);
    phone.sync.sync_now(None).unwrap();
    phone.sync.decide(&pc.id(), false).unwrap();
    assert_eq!(phone.count("documents"), 5);
    assert_eq!(pc.count("documents"), 5);

    // Add an extra book on phone after combine to confirm current library is backed up before undo.
    phone.seed(6, 6);
    assert_eq!(phone.count("documents"), 6);

    let phone_backup = phone.sync.status().merge_backups[0].id.clone();
    let status = phone.sync.undo_merge(&phone.state.db, &phone_backup).unwrap();
    assert_eq!(phone.count("documents"), 2);
    assert!(phone.sync.dir.join(crate::commands::settings::BEFORE_RESTORE).exists());
    assert!(status.peers.is_empty());
    assert!(status.merge_backups.is_empty());
    assert!(!status.restore_pending);

    // PC kept its combined library and can independently undo its own copy.
    assert_eq!(pc.count("documents"), 5);
    let pc_backup = pc.sync.status().merge_backups[0].id.clone();
    pc.sync.undo_merge(&pc.state.db, &pc_backup).unwrap();
    assert_eq!(pc.count("documents"), 3);
    assert!(pc.sync.status().peers.is_empty());

    // Pairing again after undo starts a fresh first merge.
    phone.pair(&pc);
    phone.sync.sync_now(None).unwrap();
    assert_eq!(phone.peer().state, SyncPeerState::FirstMerge);
}

#[test]
fn pending_changes_position_undo_and_send_book_work_end_to_end() {
    let pc = Device::new();
    let phone = Device::new();
    fs::create_dir_all(pc.state.library_dir()).unwrap();
    let book_path = pc.state.library_dir().join("guide.txt");
    let content = b"BookShelf send-to-device verification text.";
    fs::write(&book_path, content).unwrap();
    let hash = blake3::hash(content).to_hex().to_string();
    pc.state
        .db
        .conn()
        .execute(
            "INSERT INTO documents(id,path,hash,format,file_name,file_size,title,added_at,updated_at,remote_only,missing)
             VALUES ('doc-send',?1,?2,'txt','guide.txt',?3,'Field Guide',1,1,0,0)",
            rusqlite::params![book_path.to_string_lossy(), hash, content.len() as i64],
        )
        .unwrap();
    pc.state
        .db
        .conn()
        .execute("INSERT INTO reading_positions(document_id,locator,progress,updated_at) VALUES ('doc-send','c1',0.25,10)", [])
        .unwrap();

    phone.pair(&pc);
    phone.approve_both(&pc);
    assert_eq!(pc.peer().pending_changes, 0);

    // Local edit increments pending_changes until synced.
    pc.state.db.conn().execute("UPDATE documents SET author='A. Reader' WHERE id='doc-send'", []).unwrap();
    assert!(pc.peer().pending_changes >= 1);
    phone.sync.sync_now(None).unwrap();
    assert_eq!(pc.peer().pending_changes, 0);

    // Remote position change records undo information on phone.
    pc.state
        .db
        .conn()
        .execute("UPDATE reading_positions SET locator='c4', progress=0.62, updated_at=999 WHERE document_id='doc-send'", [])
        .unwrap();
    pc.state.db.conn().execute("UPDATE documents SET progress=0.62 WHERE id='doc-send'", []).unwrap();
    phone.sync.sync_now(None).unwrap();
    let phone_doc_id: String =
        phone.state.db.conn().query_row("SELECT id FROM documents WHERE title='Field Guide'", [], |r| r.get(0)).unwrap();
    let info = phone.sync.position_info(&phone_doc_id).unwrap();
    assert_eq!(info.previous_locator.as_deref(), Some("c1"));
    assert_eq!(info.previous_progress, Some(0.25));
    assert_eq!(info.synced_locator.as_deref(), Some("c4"));
    phone.sync.clear_position_undo(&phone_doc_id).unwrap();
    assert!(phone.sync.position_info(&phone_doc_id).unwrap().previous_locator.is_none());

    // Send to device queues on PC and triggers automatic download on phone during sync.
    let remote_before: bool =
        phone.state.db.conn().query_row("SELECT remote_only FROM documents WHERE id=?1", [&phone_doc_id], |r| r.get(0)).unwrap();
    assert!(remote_before);
    pc.sync.send_book("doc-send", &phone.id()).unwrap();
    assert_eq!(pc.peer().pending_sends, 1);
    phone.sync.sync_now(None).unwrap();
    wait(|| {
        phone
            .state
            .db
            .conn()
            .query_row("SELECT remote_only FROM documents WHERE id=?1", [&phone_doc_id], |r| r.get::<_, bool>(0))
            .is_ok_and(|remote| !remote)
    });
    assert_eq!(pc.peer().pending_sends, 0);
}

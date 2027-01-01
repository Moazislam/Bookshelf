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
        other.sync.decide(&self.id(), false).unwrap();
        assert!(self.sync.dir.join(BEFORE_SYNC).exists());
        assert!(other.sync.dir.join(BEFORE_SYNC).exists());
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
        assert!(a.sync.sync_one(&running, &id, false, false).is_err());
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

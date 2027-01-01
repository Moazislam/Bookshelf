//! Device-local sync lifecycle. The lifecycle lock serializes reconfiguration,
//! never network calls. Workers enter the adapter gate before touching SQLite.
mod adapter;
mod downloads;
mod pairing;
mod scheduler;
#[cfg(test)]
mod tests;

use super::{merge, net::*};
use crate::error::{AppError, AppResult};
use adapter::Adapter;
use pairing::Pairing;
pub(crate) use pairing::{CodePairing, PairingWindow};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, Weak, mpsc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
pub(crate) trait SyncHost: Send + Sync {
    fn emit(&self, event: &str, value: serde_json::Value);
    #[cfg(target_os = "android")]
    fn android(&self) -> &tauri::AppHandle;
}

const LISTENS: bool = cfg!(desktop);
const PERMISSION: &str = "Allow local network access to sync with other devices.";
const OFF: &str = "Turn on sync first.";
const RESTORE: &str = "Choose how to sync the restored library first.";
const BEFORE_SYNC: &str = "library.before-sync.db";

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Settings {
    enabled: bool,
    device_name: String,
    // Bind approval to both identifiers, even across a crash during re-pair.
    approved_peers: BTreeMap<String, String>,
    restore_pending: bool,
}

impl Settings {
    fn save(&self, dir: &Path) -> AppResult<()> {
        let folder = dir.join("sync");
        std::fs::create_dir_all(&folder)?;
        super::net::identity::write_atomic(&folder, &folder.join("state.json"), &serde_json::to_vec_pretty(self)?, true)?;
        Ok(())
    }

    fn retain_paired(&mut self, peers: &[PeerRecord]) {
        self.approved_peers.retain(|id, fingerprint| peers.iter().any(|p| p.device_id == *id && p.fingerprint == *fingerprint));
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SyncPeerState {
    #[default]
    Idle,
    Syncing,
    Offline,
    FirstMerge,
    Removals,
    Unpaired,
    Error,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncPeer {
    device_id: String,
    name: String,
    platform: String,
    last_sync_at: Option<u64>,
    state: SyncPeerState,
    message: Option<String>,
    removals: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncStatus {
    enabled: bool,
    supports_listening: bool,
    device_name: String,
    port: Option<u16>,
    addresses: Vec<String>,
    pairing_open: bool,
    restore_pending: bool,
    peers: Vec<SyncPeer>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncPreview {
    #[serde(skip)]
    removed_keys: std::collections::BTreeSet<String>,
    books_added: Vec<String>,
    books_matched: usize,
    books_removed: Vec<String>,
    tags_merged: Vec<String>,
    added_count: usize,
    removed_count: usize,
    tags_merged_count: usize,
}

impl From<merge::Summary> for SyncPreview {
    fn from(s: merge::Summary) -> Self {
        Self {
            added_count: s.books_added.len(),
            removed_count: s.books_removed.len(),
            removed_keys: s.books_removed.into_iter().collect(),
            tags_merged_count: s.tags_merged.len(),
            books_matched: s.books_matched.len(),
            books_added: s.added_titles,
            books_removed: s.removed_titles,
            tags_merged: s.merged_names,
        }
    }
}

#[derive(Serialize)]
pub(crate) struct FoundDevice {
    name: String,
    address: String,
}

#[derive(Clone, Copy, PartialEq)]
enum RemovalChoice {
    Approve,
    Keep,
}

#[derive(Default)]
struct Progress {
    state: SyncPeerState,
    message: Option<String>,
    preview: Option<SyncPreview>,
    removals: usize,
    choice: Option<RemovalChoice>,
    failures: u8,
    retry_at: Option<Instant>,
}

impl Progress {
    fn reset_backoff(&mut self) {
        self.failures = 0;
        self.retry_at = None;
    }

    fn failed(&mut self, code: NetErrorCode, message: &str) {
        let state = match code {
            NetErrorCode::Unreachable | NetErrorCode::Timeout => {
                self.failures = self.failures.saturating_add(1);
                let minutes = match self.failures {
                    1 => 1,
                    2 => 2,
                    3 => 5,
                    _ => 10,
                };
                self.retry_at = Instant::now().checked_add(Duration::from_secs(minutes * 60));
                SyncPeerState::Offline
            }
            NetErrorCode::NotPaired | NetErrorCode::NotFound => SyncPeerState::Unpaired,
            _ => SyncPeerState::Error,
        };
        if self.preview.is_none() {
            self.state = state;
        }
        self.message = Some(message.to_owned());
    }
}

struct Running {
    service: Arc<SyncService>,
    adapter: Arc<Adapter>,
    downloads: downloads::Queue,
    timer: mpsc::Sender<scheduler::Wake>,
    worker: Mutex<Option<JoinHandle<()>>>,
    pairing: Arc<Pairing>,
}

struct Inner {
    settings: Settings,
    running: Option<Arc<Running>>,
    progress: HashMap<String, Progress>,
    active: bool,
    exiting: bool,
}

pub(crate) struct Controller {
    dir: PathBuf,
    app: Option<Box<dyn SyncHost>>,
    lifecycle: Mutex<()>,
    partial: Mutex<()>,
    #[cfg(test)]
    phone: std::sync::atomic::AtomicBool,
    inner: Mutex<Inner>,
}

fn default_name(_app: Option<&dyn SyncHost>) -> String {
    #[cfg(target_os = "android")]
    let name = _app.and_then(|app| crate::android::device_model(app.android()));
    #[cfg(windows)]
    let name = std::env::var("COMPUTERNAME").ok();
    #[cfg(all(not(windows), not(target_os = "android")))]
    let name = std::process::Command::new("/bin/hostname")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .or_else(|| std::env::var("HOSTNAME").ok());
    let name = sanitize_device_name(&name.unwrap_or_default());
    if name.is_empty() { "BookShelf".into() } else { name }
}

fn open_db(dir: &Path) -> AppResult<Connection> {
    let db = Connection::open_with_flags(dir.join("library.db"), OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    crate::database::configure(&db)?;
    Ok(db)
}

impl Controller {
    pub(crate) fn load(dir: PathBuf, app: Option<Box<dyn SyncHost>>) -> Arc<Self> {
        let mut settings: Settings =
            std::fs::read(dir.join("sync/state.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        settings.device_name = sanitize_device_name(&settings.device_name);
        if settings.device_name.is_empty() {
            settings.device_name = default_name(app.as_deref());
            settings.enabled = false;
        }
        Arc::new(Self {
            dir,
            app,
            lifecycle: Mutex::new(()),
            partial: Mutex::new(()),
            #[cfg(test)]
            phone: std::sync::atomic::AtomicBool::new(false),
            inner: Mutex::new(Inner { settings, running: None, progress: HashMap::new(), active: true, exiting: false }),
        })
    }

    fn peers_on_disk(&self) -> AppResult<Vec<PeerRecord>> {
        let dir = self.dir.join("sync");
        if !dir.join("peers.json").try_exists()? {
            return Ok(Vec::new());
        }
        Ok(PeerStore::load_or_create(&dir)?.list())
    }

    fn update(&self, change: impl FnOnce(&mut Settings)) -> AppResult<()> {
        let mut inner = lock(&self.inner);
        let mut next = inner.settings.clone();
        change(&mut next);
        next.save(&self.dir)?;
        inner.settings = next;
        Ok(())
    }

    fn running(&self) -> AppResult<Arc<Running>> {
        lock(&self.inner).running.clone().ok_or_else(|| invalid(OFF))
    }

    pub(crate) fn status(&self) -> SyncStatus {
        let inner = lock(&self.inner);
        let service = inner.running.as_ref().map(|r| &r.service);
        let (port, addresses) = service.map(|s| s.listening_addresses()).unwrap_or_default();
        let peers = service.map_or_else(|| self.peers_on_disk().unwrap_or_default(), |s| s.peers());
        SyncStatus {
            enabled: inner.settings.enabled,
            supports_listening: LISTENS,
            device_name: inner.settings.device_name.clone(),
            port,
            addresses,
            pairing_open: service.is_some_and(|s| s.is_pairing_open()),
            restore_pending: inner.settings.restore_pending,
            peers: peers
                .into_iter()
                .map(|p| {
                    let progress = inner.progress.get(&p.device_id);
                    SyncPeer {
                        device_id: p.device_id,
                        name: sanitize_device_name(&p.name),
                        platform: sanitize_device_name(&p.platform),
                        last_sync_at: p.last_sync_at.map(|t| t.saturating_mul(1000)),
                        state: progress.map_or(SyncPeerState::Idle, |p| p.state),
                        message: progress.and_then(|p| p.message.clone()),
                        removals: progress.map_or(0, |p| p.removals),
                    }
                })
                .collect(),
        }
    }

    fn emit(&self, event: &str, payload: impl Serialize + Clone) {
        if let Some(app) = &self.app
            && let Ok(value) = serde_json::to_value(payload)
        {
            app.emit(event, value);
        }
    }

    fn changed(&self) -> SyncStatus {
        let status = self.status();
        self.emit("sync-status", &status);
        status
    }

    pub(crate) fn startup(self: &Arc<Self>) {
        let _transition = lock(&self.lifecycle);
        let enabled = lock(&self.inner).settings.enabled;
        if enabled && self.start().is_err() {
            lock(&self.inner).settings.enabled = false;
        }
        self.changed();
    }

    fn start(self: &Arc<Self>) -> AppResult<()> {
        let inner = lock(&self.inner);
        if inner.exiting || inner.running.is_some() {
            return Ok(());
        }
        let name = inner.settings.device_name.clone();
        drop(inner);
        let db = open_db(&self.dir)?;
        let id: String = db.query_row("SELECT device_id FROM sync_state", [], |r| r.get(0))?;
        if !lock(&self.inner).settings.restore_pending {
            self.cleanup_downloads(&db);
        }
        let adapter = Arc::new(Adapter::new(Arc::downgrade(self), db));
        let config = SyncServiceConfig::new(self.dir.join("sync"), id, name);
        #[cfg(test)]
        let config = {
            let mut config = config.with_loopback_only(true).with_port(0);
            if self.phone.load(std::sync::atomic::Ordering::Acquire) {
                config.platform = "android".into();
            }
            config
        };
        let listen = LISTENS && config.platform != "android";
        let service = Arc::new(SyncService::new(config, adapter.clone())?);
        let peers = service.peers();
        self.update(|s| {
            s.retain_paired(&peers);
            s.enabled = true;
        })?;
        if listen {
            service.start()?;
        }
        let (timer, receiver) = mpsc::channel();
        let pairing = Arc::new(Pairing::new(Arc::downgrade(self), Arc::downgrade(&service)));
        let running =
            Arc::new(Running { service, adapter, timer, worker: Mutex::new(None), pairing, downloads: downloads::Queue::default() });
        lock(&self.inner).running = Some(running.clone());
        let owner = Arc::downgrade(self);
        let weak = Arc::downgrade(&running);
        let worker = match std::thread::Builder::new().name("bookshelf-sync".into()).spawn(move || scheduler::run(owner, weak, receiver)) {
            Ok(worker) => worker,
            Err(e) => {
                self.stop();
                return Err(e.into());
            }
        };
        *lock(&running.worker) = Some(worker);
        Ok(())
    }

    // Revoke this generation permanently, even if stop detaches a worker.
    fn stop(&self) {
        let Ok(running) = self.running() else { return };
        running.downloads.cancel_all();
        {
            let mut gate = lock(&running.adapter.gate);
            *gate = None;
            running.downloads.cancel_all();
            let mut inner = lock(&self.inner);
            inner.running = None;
            inner.progress.clear();
        }
        let _ = running.timer.send(scheduler::Wake::Stop);
        running.service.stop();
        if let Some(worker) = lock(&running.worker).take() {
            let _ = worker.join();
        }
    }

    pub(crate) fn shutdown(&self) {
        let _transition = lock(&self.lifecycle);
        lock(&self.inner).exiting = true;
        self.stop();
    }

    pub(crate) fn set_enabled(self: &Arc<Self>, on: bool) -> AppResult<SyncStatus> {
        let _transition = lock(&self.lifecycle);
        if on {
            if let Err(e) = self.start() {
                self.stop();
                self.update(|s| s.enabled = false)?;
                return Err(e);
            }
        } else {
            self.stop();
            self.update(|s| s.enabled = false)?;
        }
        Ok(self.changed())
    }

    pub(crate) fn set_name(self: &Arc<Self>, name: &str) -> AppResult<SyncStatus> {
        let name = sanitize_device_name(name);
        if name.is_empty() {
            return Err(invalid("Enter a device name."));
        }
        let _transition = lock(&self.lifecycle);
        self.update(|s| s.device_name = name)?;
        if lock(&self.inner).settings.enabled {
            self.stop();
            if let Err(e) = self.start() {
                self.update(|s| s.enabled = false)?;
                return Err(e);
            }
        }
        Ok(self.changed())
    }

    pub(crate) fn set_active(&self, active: bool) {
        let mut inner = lock(&self.inner);
        if inner.active == active {
            return;
        }
        inner.active = active;
        if let Some(r) = &inner.running {
            let _ = r.timer.send(scheduler::Wake::Active(active));
        }
    }

    pub(crate) fn position_device(&self, id: &str) -> AppResult<Option<String>> {
        use rusqlite::OptionalExtension;
        let origin: Option<String> = open_db(&self.dir)?
            .query_row(
                "SELECT c.origin FROM sync_clock c JOIN documents d ON d.sync_key=c.key
             WHERE d.id=?1 AND c.tbl='documents' AND c.field='position' AND c.clock>1
             AND c.origin<>(SELECT device_id FROM sync_state)",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(origin) = origin else { return Ok(None) };
        Ok(self
            .peers_on_disk()?
            .into_iter()
            .find(|p| p.device_id == origin)
            .map(|p| sanitize_device_name(&p.name))
            .filter(|name| !name.is_empty()))
    }

    pub(crate) fn preview(&self, id: &str) -> AppResult<SyncPreview> {
        lock(&self.inner).progress.get(id).and_then(|p| p.preview.clone()).ok_or_else(|| invalid("Sync first to preview these changes."))
    }

    pub(crate) fn unpair(&self, id: &str) -> AppResult<SyncStatus> {
        let _transition = lock(&self.lifecycle);
        if let Ok(running) = self.running() {
            let gate = lock(&running.adapter.gate);
            let db = gate.as_ref().ok_or_else(|| invalid(OFF))?;
            running.service.unpair(id)?;
            running.downloads.cancel_all();
            db.execute("DELETE FROM sync_cursors WHERE peer_device=?1", [id])?;
        } else {
            PeerStore::load_or_create(&self.dir.join("sync"))?.remove(id)?;
            open_db(&self.dir)?.execute("DELETE FROM sync_cursors WHERE peer_device=?1", [id])?;
        }
        lock(&self.inner).progress.remove(id);
        let empty = self.peers_on_disk()?.is_empty();
        self.update(|s| {
            s.approved_peers.remove(id);
            if empty {
                s.restore_pending = false;
            }
        })?;
        Ok(self.changed())
    }

    pub(crate) fn restore<T>(self: &Arc<Self>, replace: impl FnOnce() -> AppResult<T>) -> AppResult<T> {
        let _transition = lock(&self.lifecycle);
        self.stop();
        let pending = lock(&self.inner).settings.restore_pending;
        // Persist the pause before committing a new library so a crash is safe.
        let result = (|| {
            if !self.peers_on_disk()?.is_empty() {
                self.update(|s| s.restore_pending = true)?;
            }
            replace()
        })();
        if result.is_err() && !pending && lock(&self.inner).settings.restore_pending {
            let _ = self.update(|s| s.restore_pending = false);
        }
        let enabled = lock(&self.inner).settings.enabled;
        if enabled && self.start().is_err() {
            lock(&self.inner).settings.enabled = false;
        }
        self.changed();
        result
    }

    pub(crate) fn resolve_restore(&self, choice: &str) -> AppResult<SyncStatus> {
        let _transition = lock(&self.lifecycle);
        if !lock(&self.inner).settings.restore_pending {
            return Err(invalid("There is no restore to resolve."));
        }
        match choice {
            "replace" => merge::restamp_all(&mut open_db(&self.dir)?)?,
            "merge" => (),
            _ => return Err(invalid("Choose merge or replace.")),
        }
        self.update(|s| s.restore_pending = false)?;
        if let Ok(running) = self.running() {
            let _ = running.timer.send(scheduler::Wake::Sync);
        }
        Ok(self.changed())
    }
}

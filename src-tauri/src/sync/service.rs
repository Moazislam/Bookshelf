//! Device-local sync lifecycle. The lifecycle lock serializes reconfiguration,
//! never network calls. Workers enter the adapter gate before touching SQLite.
mod adapter;
mod downloads;
mod pairing;
mod scheduler;
#[cfg(test)]
mod tests;

use super::{merge, net::*};
use crate::error::{AppError, AppResult, new_id, now_ms};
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
const MERGE_BACKUP_DIR: &str = "sync/backups";
const MERGE_BACKUP_RETENTION_MS: u64 = 7 * 86_400_000;
const MAX_RECENT_ACTIVITY: usize = 25;

pub(super) fn unix_now_ms() -> u64 {
    u64::try_from(now_ms().max(0)).unwrap_or(0)
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct SentCursor {
    epoch: String,
    seq: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct MergeBackupRecord {
    id: String,
    peer_device_id: String,
    peer_name: String,
    created_at: u64,
    file_name: String,
    books_added: usize,
    books_matched: usize,
    books_removed: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MergeBackup {
    pub id: String,
    pub peer_device_id: String,
    pub peer_name: String,
    pub created_at: u64,
    pub books_added: usize,
    pub books_matched: usize,
    pub books_removed: usize,
}

impl From<&MergeBackupRecord> for MergeBackup {
    fn from(r: &MergeBackupRecord) -> Self {
        Self {
            id: r.id.clone(),
            peer_device_id: r.peer_device_id.clone(),
            peer_name: r.peer_name.clone(),
            created_at: r.created_at,
            books_added: r.books_added,
            books_matched: r.books_matched,
            books_removed: r.books_removed,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SyncActivity {
    pub id: String,
    pub timestamp: u64,
    pub peer_device_id: String,
    pub peer_name: String,
    pub direction: String,
    pub summary: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingSend {
    pub document_id: String,
    pub title: String,
    pub sync_key: String,
    pub hash: String,
    pub queued_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PositionInfo {
    pub device: Option<String>,
    pub previous_locator: Option<String>,
    pub previous_progress: Option<f64>,
    pub synced_locator: Option<String>,
    pub synced_progress: Option<f64>,
    pub updated_at: Option<u64>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Settings {
    enabled: bool,
    device_name: String,
    // Bind approval to both identifiers, even across a crash during re-pair.
    approved_peers: BTreeMap<String, String>,
    #[serde(default)]
    remote_approve_pending: BTreeMap<String, String>,
    #[serde(default)]
    last_sent: BTreeMap<String, SentCursor>,
    #[serde(default)]
    merge_backups: Vec<MergeBackupRecord>,
    #[serde(default)]
    recent_activity: Vec<SyncActivity>,
    #[serde(default)]
    previous_positions: BTreeMap<String, merge::PositionUndo>,
    #[serde(default)]
    pending_sends: BTreeMap<String, Vec<PendingSend>>,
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
        let keep = |id: &String, fingerprint: &mut String| peers.iter().any(|p| p.device_id == *id && p.fingerprint == *fingerprint);
        self.approved_peers.retain(keep);
        self.remote_approve_pending.retain(keep);
        self.last_sent.retain(|id, _| peers.iter().any(|p| p.device_id == *id));
        self.pending_sends.retain(|id, _| peers.iter().any(|p| p.device_id == *id));
    }

    fn push_activity(&mut self, entry: SyncActivity) {
        self.recent_activity.insert(0, entry);
        self.recent_activity.truncate(MAX_RECENT_ACTIVITY);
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
    pending_changes: usize,
    manual_sync: bool,
    sync_started_at: Option<u64>,
    awaiting_remote_combine: bool,
    pending_sends: usize,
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
    merge_backups: Vec<MergeBackup>,
    recent_activity: Vec<SyncActivity>,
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
    peer_preview: Option<PreviewCounts>,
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
            peer_preview: None,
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
    peer_preview: Option<PreviewCounts>,
    removals: usize,
    choice: Option<RemovalChoice>,
    manual_sync: bool,
    sync_started_at: Option<u64>,
    awaiting_remote_combine: bool,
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
            NetErrorCode::Unreachable | NetErrorCode::Timeout | NetErrorCode::Busy => {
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
        self.manual_sync = false;
        self.sync_started_at = None;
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

    fn backup_path(&self, file_name: &str) -> Option<PathBuf> {
        if file_name.is_empty() || file_name.contains(['/', '\\']) || file_name == "." || file_name == ".." || !file_name.ends_with(".db") {
            return None;
        }
        Some(self.dir.join(MERGE_BACKUP_DIR).join(file_name))
    }

    fn valid_merge_backups(&self, backups: &[MergeBackupRecord]) -> Vec<MergeBackup> {
        let now = unix_now_ms();
        backups
            .iter()
            .filter(|b| {
                now.saturating_sub(b.created_at) <= MERGE_BACKUP_RETENTION_MS
                    && self.backup_path(&b.file_name).is_some_and(|p| std::fs::symlink_metadata(&p).is_ok_and(|m| m.is_file()))
            })
            .map(MergeBackup::from)
            .collect()
    }

    fn prune_merge_backups(&self) {
        let now = unix_now_ms();
        let mut stale_files = Vec::new();
        let _ = self.update(|s| {
            s.merge_backups.retain(|b| {
                let expired = now.saturating_sub(b.created_at) > MERGE_BACKUP_RETENTION_MS;
                let exists = self.backup_path(&b.file_name).is_some_and(|p| p.exists());
                if expired || !exists {
                    stale_files.push(b.file_name.clone());
                    false
                } else {
                    true
                }
            });
        });
        for name in stale_files {
            if let Some(path) = self.backup_path(&name) {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    pub(super) fn save_merge_backup(
        &self,
        db: &Connection,
        peer_id: &str,
        peer_name: &str,
        books_added: usize,
        books_matched: usize,
        books_removed: usize,
    ) -> AppResult<MergeBackup> {
        let backups_dir = self.dir.join(MERGE_BACKUP_DIR);
        std::fs::create_dir_all(&backups_dir)?;
        let id = new_id();
        let short = id.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect::<String>();
        let created_at = unix_now_ms();
        let file_name = format!("before-merge-{created_at}-{short}.db");
        crate::commands::settings::safety_copy(db, &backups_dir, &file_name)?;
        let record = MergeBackupRecord {
            id,
            peer_device_id: peer_id.into(),
            peer_name: sanitize_device_name(peer_name),
            created_at,
            file_name,
            books_added,
            books_matched,
            books_removed,
        };
        let public = MergeBackup::from(&record);
        self.update(|s| {
            s.merge_backups.insert(0, record);
        })?;
        Ok(public)
    }

    fn count_pending_changes(&self, approved_ids: &[String], last_sent: &BTreeMap<String, SentCursor>) -> HashMap<String, usize> {
        let mut counts = HashMap::new();
        if approved_ids.is_empty() {
            return counts;
        }
        let Ok(db) = open_db(&self.dir) else { return counts };
        let Ok((cur_epoch, cur_seq)) =
            db.query_row("SELECT epoch, seq FROM sync_state", [], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        else {
            return counts;
        };
        for id in approved_ids {
            let count = match last_sent.get(id) {
                Some(sent) if sent.epoch == cur_epoch && cur_seq <= sent.seq => 0,
                Some(sent) if sent.epoch == cur_epoch => db
                    .query_row(
                        "SELECT COUNT(*) FROM (
                            SELECT tbl, key FROM sync_clock WHERE seq > ?1
                            UNION
                            SELECT tbl, key FROM sync_tombstones WHERE seq > ?1
                        )",
                        [sent.seq],
                        |r| r.get::<_, i64>(0),
                    )
                    .ok()
                    .and_then(|n| usize::try_from(n).ok())
                    .unwrap_or(0),
                _ => db
                    .query_row(
                        "SELECT COUNT(*) FROM (
                            SELECT tbl, key FROM sync_clock WHERE clock > 1
                            UNION
                            SELECT tbl, key FROM sync_tombstones
                        )",
                        [],
                        |r| r.get::<_, i64>(0),
                    )
                    .ok()
                    .and_then(|n| usize::try_from(n).ok())
                    .unwrap_or(0),
            };
            counts.insert(id.clone(), count);
        }
        counts
    }

    pub(crate) fn status(&self) -> SyncStatus {
        let (
            enabled,
            device_name,
            port,
            addresses,
            pairing_open,
            restore_pending,
            raw_peers,
            merge_backups,
            recent_activity,
            approved_ids,
            last_sent,
        ) = {
            let inner = lock(&self.inner);
            let service = inner.running.as_ref().map(|r| &r.service);
            let (port, addresses) = service.map(|s| s.listening_addresses()).unwrap_or_default();
            let peers = service.map_or_else(|| self.peers_on_disk().unwrap_or_default(), |s| s.peers());
            let approved_ids: Vec<String> = peers
                .iter()
                .filter(|p| inner.settings.approved_peers.get(&p.device_id) == Some(&p.fingerprint))
                .map(|p| p.device_id.clone())
                .collect();
            let raw_peers: Vec<_> = peers
                .into_iter()
                .map(|p| {
                    let progress = inner.progress.get(&p.device_id);
                    let sends = inner.settings.pending_sends.get(&p.device_id).map_or(0, Vec::len);
                    SyncPeer {
                        device_id: p.device_id,
                        name: sanitize_device_name(&p.name),
                        platform: sanitize_device_name(&p.platform),
                        last_sync_at: p.last_sync_at.map(|t| t.saturating_mul(1000)),
                        state: progress.map_or(SyncPeerState::Idle, |pr| pr.state),
                        message: progress.and_then(|pr| pr.message.clone()),
                        removals: progress.map_or(0, |pr| pr.removals),
                        pending_changes: 0,
                        manual_sync: progress.is_some_and(|pr| pr.manual_sync),
                        sync_started_at: progress.and_then(|pr| pr.sync_started_at),
                        awaiting_remote_combine: progress.is_some_and(|pr| pr.awaiting_remote_combine),
                        pending_sends: sends,
                    }
                })
                .collect();
            (
                inner.settings.enabled,
                inner.settings.device_name.clone(),
                port,
                addresses,
                service.is_some_and(|s| s.is_pairing_open()),
                inner.settings.restore_pending,
                raw_peers,
                self.valid_merge_backups(&inner.settings.merge_backups),
                inner.settings.recent_activity.clone(),
                approved_ids,
                inner.settings.last_sent.clone(),
            )
        };
        let pending_map = if enabled { self.count_pending_changes(&approved_ids, &last_sent) } else { HashMap::new() };
        let peers = raw_peers
            .into_iter()
            .map(|mut p| {
                p.pending_changes = pending_map.get(&p.device_id).copied().unwrap_or(0);
                p
            })
            .collect();
        SyncStatus {
            enabled,
            supports_listening: LISTENS,
            device_name,
            port,
            addresses,
            pairing_open,
            restore_pending,
            peers,
            merge_backups,
            recent_activity,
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
        self.prune_merge_backups();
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

    pub(crate) fn position_info(&self, id: &str) -> AppResult<PositionInfo> {
        let device = self.position_device(id)?;
        let undo = lock(&self.inner).settings.previous_positions.get(id).cloned();
        let Some(undo) = undo else {
            return Ok(PositionInfo {
                device,
                previous_locator: None,
                previous_progress: None,
                synced_locator: None,
                synced_progress: None,
                updated_at: None,
            });
        };
        let resolved_device = device.or_else(|| {
            self.peers_on_disk()
                .ok()?
                .into_iter()
                .find(|p| p.device_id == undo.from_device_id)
                .map(|p| sanitize_device_name(&p.name))
                .filter(|n| !n.is_empty())
        });
        Ok(PositionInfo {
            device: resolved_device,
            previous_locator: Some(undo.previous_locator),
            previous_progress: Some(undo.previous_progress),
            synced_locator: Some(undo.synced_locator),
            synced_progress: Some(undo.synced_progress),
            updated_at: Some(undo.updated_at),
        })
    }

    pub(crate) fn clear_position_undo(&self, id: &str) -> AppResult<()> {
        let present = lock(&self.inner).settings.previous_positions.contains_key(id);
        if present {
            self.update(|s| {
                s.previous_positions.remove(id);
            })?;
        }
        Ok(())
    }

    pub(crate) fn preview(&self, id: &str) -> AppResult<SyncPreview> {
        let inner = lock(&self.inner);
        let p = inner.progress.get(id).ok_or_else(|| invalid("Sync first to preview these changes."))?;
        let mut preview = p.preview.clone().ok_or_else(|| invalid("Sync first to preview these changes."))?;
        if preview.peer_preview.is_none() {
            preview.peer_preview = p.peer_preview.clone();
        }
        Ok(preview)
    }

    pub(crate) fn send_book(&self, document_id: &str, device_id: &str) -> AppResult<SyncStatus> {
        let running = self.running()?;
        if lock(&self.inner).settings.restore_pending {
            return Err(invalid(RESTORE));
        }
        let peer = running
            .service
            .peers()
            .into_iter()
            .find(|p| p.device_id == device_id)
            .ok_or_else(|| invalid(NetErrorCode::NotPaired.user_message()))?;
        if !adapter::approved(self, &peer) {
            return Err(invalid("Combine libraries with this device before sending books."));
        }
        let (title, sync_key, hash): (String, String, String) = {
            let gate = lock(&running.adapter.gate);
            let db = gate.as_ref().ok_or_else(|| invalid(OFF))?;
            use rusqlite::OptionalExtension;
            db.query_row("SELECT title, sync_key, hash FROM documents WHERE id=?1 AND remote_only=0 AND missing=0", [document_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?
            .ok_or_else(|| invalid("This book's file is not on this device."))?
        };
        let book = files::Book { sync_key: sync_key.clone(), hash: hash.clone() };
        if !book.valid() {
            return Err(invalid("This book cannot be sent right now."));
        }
        let send = PendingSend {
            document_id: document_id.into(),
            title,
            sync_key: sync_key.clone(),
            hash: hash.clone(),
            queued_at: unix_now_ms(),
        };
        self.update(|s| {
            let list = s.pending_sends.entry(device_id.into()).or_default();
            if !list.iter().any(|item| item.sync_key == sync_key && item.hash == hash) {
                list.push(send);
            }
        })?;
        // If the peer can be dialed directly (desktop-to-desktop), kick off a sync now.
        if peer.platform != "android" || peer.last_address.is_some() {
            let _ = running.timer.send(scheduler::Wake::Sync);
        }
        Ok(self.changed())
    }

    pub(crate) fn undo_merge(self: &Arc<Self>, live_db: &crate::database::Db, backup_id: &str) -> AppResult<SyncStatus> {
        let _transition = lock(&self.lifecycle);
        let backup = {
            let inner = lock(&self.inner);
            inner
                .settings
                .merge_backups
                .iter()
                .find(|b| b.id == backup_id)
                .cloned()
                .ok_or_else(|| invalid("That pre-combine copy is no longer available."))?
        };
        if unix_now_ms().saturating_sub(backup.created_at) > MERGE_BACKUP_RETENTION_MS {
            self.prune_merge_backups();
            return Err(invalid("That pre-combine copy is older than 7 days and can no longer be restored."));
        }
        let path = self
            .backup_path(&backup.file_name)
            .filter(|p| std::fs::symlink_metadata(p).is_ok_and(|m| m.is_file()))
            .ok_or_else(|| invalid("That pre-combine copy could not be found on this device."))?;

        self.restore_locked(
            || crate::commands::settings::restore_database_file(live_db, &self.dir, &path),
            || {
                // Disconnect the paired device so the undone combine cannot return automatically.
                let peer_store = PeerStore::load_or_create(&self.dir.join("sync"))?;
                let _ = peer_store.remove(&backup.peer_device_id)?;
                let remaining_peers = peer_store.list();

                let peer_name = backup.peer_name.clone();
                self.update(|s| {
                    s.approved_peers.remove(&backup.peer_device_id);
                    s.remote_approve_pending.remove(&backup.peer_device_id);
                    s.merge_backups.retain(|b| b.id != backup_id);
                    s.restore_pending = !remaining_peers.is_empty();
                    s.push_activity(SyncActivity {
                        id: new_id(),
                        timestamp: unix_now_ms(),
                        peer_device_id: backup.peer_device_id.clone(),
                        peer_name: peer_name.clone(),
                        direction: "undone".into(),
                        summary: format!("Undid combining libraries with {peer_name}"),
                    });
                })?;

                let _ = std::fs::remove_file(&path);
                Ok(())
            },
        )?;
        self.emit("sync-applied", serde_json::json!({ "documents": Vec::<String>::new() }));
        Ok(self.changed())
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
            s.remote_approve_pending.remove(id);
            s.last_sent.remove(id);
            s.pending_sends.remove(id);
            if empty {
                s.restore_pending = false;
            }
        })?;
        Ok(self.changed())
    }

    pub(crate) fn restore<T>(self: &Arc<Self>, replace: impl FnOnce() -> AppResult<T>) -> AppResult<T> {
        let _transition = lock(&self.lifecycle);
        self.restore_locked(replace, || Ok(()))
    }

    // Caller holds lifecycle. Always restart after a failed validation. Once the
    // database has changed, keep peers paused if post-restore cleanup fails.
    fn restore_locked<T>(self: &Arc<Self>, replace: impl FnOnce() -> AppResult<T>, after: impl FnOnce() -> AppResult<()>) -> AppResult<T> {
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
        let result = result.and_then(|value| {
            self.update(|s| {
                s.previous_positions.clear();
                s.last_sent.clear();
                s.pending_sends.clear();
                s.remote_approve_pending.clear();
            })?;
            after()?;
            Ok(value)
        });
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

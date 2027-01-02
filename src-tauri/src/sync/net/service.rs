use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rustls::ServerConfig;

use super::discovery::{
    DEFAULT_PORT, DiscoveredDevice, LocalAddresses, MdnsAdvertiser, addresses_for_cancel, browse_pairable_cancel, is_allowed_peer_ip,
    local_addresses, resolve_cancel,
};
use super::error::{NetError, NetErrorCode, NetResult};
use super::frame::{Hello, Intent, Limits};
use super::identity::{Identity, sanitize_device_name, validate_device_id};
use super::invite::{Invite, Secret};
use super::pairing::{
    PairRequest, PairingGate, PairingUi, read_secret, run_client_code, run_client_pairing, run_server_code, run_server_pairing,
};
use super::peers::{PeerRecord, PeerStore};
use super::session::{SyncEngine, SyncReport, run_client_sync, run_server_sync};
use super::tls::{AcceptedConnection, accept_connection, build_server_config, connect_pairing, connect_sync, fill_random};

const MAX_OPEN_CONNECTIONS: usize = 8;
const MAX_HANDSHAKING_PER_ADDR: usize = 2;

/// Configuration for `SyncService`.
#[derive(Debug, Clone)]
pub struct SyncServiceConfig {
    pub data_dir: PathBuf,
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub port: u16,
    /// When true, binds only `127.0.0.1` and disables mDNS completely (required for tests).
    pub loopback_only: bool,
    pub limits: Limits,
}

impl SyncServiceConfig {
    pub fn new(data_dir: impl Into<PathBuf>, device_id: impl Into<String>, device_name: impl Into<String>) -> Self {
        Self {
            data_dir: data_dir.into(),
            device_id: device_id.into(),
            device_name: sanitize_device_name(&device_name.into()),
            platform: std::env::consts::OS.to_string(),
            port: DEFAULT_PORT,
            loopback_only: false,
            limits: Limits::default(),
        }
    }

    #[cfg(test)]
    pub fn with_loopback_only(mut self, loopback_only: bool) -> Self {
        self.loopback_only = loopback_only;
        self
    }

    #[cfg(test)]
    pub fn with_port(mut self, port: u16) -> Self {
        self.port = port;
        self
    }

    #[cfg(test)]
    pub fn with_limits(mut self, limits: Limits) -> Self {
        self.limits = limits;
        self
    }
}

enum Registration<'a> {
    Incoming(IpAddr, &'a TcpStream),
    Pair(&'a str),
    Device(&'a str),
    Browse,
}

struct TrackedConn {
    handshaking_from: Option<IpAddr>,
    pending_pair: Option<String>,
    incoming: bool,
    file: bool,
    device_id: Option<String>,
    fingerprint: Option<String>,
    cancel: Arc<AtomicBool>,
    stream: Option<TcpStream>,
}

impl TrackedConn {
    fn belongs_to(&self, device: &str, removed: Option<&PeerRecord>) -> bool {
        if self.device_id.as_deref() == Some(device) {
            return true;
        }
        let Some(old) = removed else { return false };
        if let Some(fp) = &self.fingerprint {
            return fp == &old.fingerprint;
        }
        // Before authentication a re-pair only has a destination. Never use
        // an address as proof of identity or to authorize a connection.
        let (Some(target), Some(saved)) = (&self.pending_pair, &old.last_address) else { return false };
        target == saved || self.stream.as_ref().and_then(|s| s.peer_addr().ok()).is_some_and(|a| a.to_string() == *saved)
    }

    fn close(&self) {
        self.cancel.store(true, Ordering::Release);
        if let Some(stream) = &self.stream {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }
}

#[derive(Default)]
struct ConnectionTracker {
    conns: Mutex<HashMap<u64, TrackedConn>>,
}

impl ConnectionTracker {
    fn register(self: &Arc<Self>, kind: Registration<'_>) -> NetResult<ConnGuard> {
        let (incoming, device, pending_pair) = match kind {
            Registration::Incoming(ip, stream) => (Some((ip, stream)), None, None),
            Registration::Device(id) => (None, Some(id), None),
            Registration::Pair(addr) => (None, None, Some(addr.trim().to_owned())),
            Registration::Browse => (None, None, None),
        };
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let mut entries = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((ip, _)) = incoming
            && (entries.values().filter(|c| c.incoming).count() >= MAX_OPEN_CONNECTIONS
                || entries.values().filter(|c| c.handshaking_from == Some(ip)).count() >= MAX_HANDSHAKING_PER_ADDR)
        {
            return Err(NetError::new(NetErrorCode::Busy, "connection limit reached"));
        }
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let cancel = Arc::new(AtomicBool::new(false));
        entries.insert(
            id,
            TrackedConn {
                handshaking_from: incoming.map(|(ip, _)| ip),
                pending_pair,
                incoming: incoming.is_some(),
                file: false,
                device_id: device.map(str::to_owned),
                fingerprint: None,
                cancel: cancel.clone(),
                stream: incoming.map(|(_, tcp)| clone_socket(tcp)).transpose()?,
            },
        );
        Ok(ConnGuard { tracker: self.clone(), id, cancel })
    }

    fn close_matching(&self, matches: impl Fn(u64, &TrackedConn) -> bool) {
        let entries = self.conns.lock().unwrap_or_else(|e| e.into_inner());
        for (&id, conn) in entries.iter() {
            if matches(id, conn) {
                conn.close();
            }
        }
    }
}

fn clone_socket(tcp: &TcpStream) -> NetResult<TcpStream> {
    tcp.try_clone().map_err(|_| NetError::new(NetErrorCode::Unreachable, "could not track connection"))
}

pub(crate) struct ConnGuard {
    tracker: Arc<ConnectionTracker>,
    pub id: u64,
    cancel: Arc<AtomicBool>,
}

impl ConnGuard {
    #[cfg(test)]
    pub fn for_test() -> Self {
        Arc::new(ConnectionTracker::default()).register(Registration::Browse).unwrap()
    }

    fn file_slot(&self) -> NetResult<()> {
        let mut entries = self.tracker.conns.lock().unwrap_or_else(|e| e.into_inner());
        self.check()?;
        if entries.values().filter(|c| c.file).count() >= 2 {
            return Err(NetError::new(NetErrorCode::Busy, "file slots full"));
        }
        if let Some(entry) = entries.get_mut(&self.id) {
            entry.file = true;
        }
        Ok(())
    }

    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        self.cancel.clone()
    }

    pub fn check(&self) -> NetResult<()> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(NetError::new(NetErrorCode::Unreachable, "operation canceled"));
        }
        Ok(())
    }

    pub fn attach(&self, tcp: &TcpStream) -> NetResult<()> {
        let mut entries = self.tracker.conns.lock().unwrap_or_else(|e| e.into_inner());
        self.check()?;
        if let Some(entry) = entries.get_mut(&self.id) {
            entry.stream = Some(clone_socket(tcp)?);
        }
        Ok(())
    }

    fn detach(&self) {
        let mut entries = self.tracker.conns.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = entries.get_mut(&self.id) {
            entry.stream = None;
        }
    }

    pub fn identify(&self, device: Option<&str>, fingerprint: &str) {
        let mut entries = self.tracker.conns.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = entries.get_mut(&self.id) {
            entry.pending_pair = None;
            entry.device_id = device.map(str::to_owned);
            entry.fingerprint = Some(fingerprint.to_owned());
        }
    }

    /// A paired device, or one that has answered everything asked of it so far.
    /// Until then its address keeps the small limit on unproven connections.
    pub fn proven(&self) {
        if let Some(entry) = self.tracker.conns.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&self.id) {
            entry.handshaking_from = None;
        }
    }

    pub fn close_replaced(&self, old: &PeerRecord) {
        self.tracker.close_matching(|id, c| {
            id != self.id
                && (c.fingerprint.as_deref() == Some(&old.fingerprint)
                    || (c.fingerprint.is_none() && c.device_id.as_deref() == Some(&old.device_id)))
        });
    }

    fn wait_before_retry(&self) -> NetResult<()> {
        let mut random = [0; 4];
        fill_random(&mut random)?;
        let delay = 200 + u64::from(u32::from_be_bytes(random) % 1001);
        let until = Instant::now() + Duration::from_millis(delay);
        while Instant::now() < until {
            self.check()?;
            thread::sleep(until.saturating_duration_since(Instant::now()).min(Duration::from_millis(50)));
        }
        self.check()
    }
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.tracker.conns.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

struct ActiveSyncs {
    in_flight: Mutex<HashSet<String>>,
}

impl ActiveSyncs {
    fn new() -> Self {
        Self { in_flight: Mutex::new(HashSet::new()) }
    }

    fn try_acquire(self: &Arc<Self>, peer_device_id: &str) -> Option<ActiveSyncGuard> {
        let mut guard = self.in_flight.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.insert(peer_device_id.to_string()) {
            return None;
        }
        Some(ActiveSyncGuard { active: Arc::clone(self), peer_device_id: peer_device_id.to_string() })
    }
}

struct ActiveSyncGuard {
    active: Arc<ActiveSyncs>,
    peer_device_id: String,
}

impl Drop for ActiveSyncGuard {
    fn drop(&mut self) {
        let mut guard = self.active.in_flight.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(&self.peer_device_id);
    }
}

struct RunningState {
    addresses: Arc<Mutex<LocalAddresses>>,
    port: u16,
    stop_flag: Arc<AtomicBool>,
    accept_thread: JoinHandle<Vec<JoinHandle<()>>>,
}

/// Top-level local-network sync and pairing service.
///
/// Owns the TCP listener, TLS configuration, pairing window, and optional mDNS advertisement.
/// Does not listen until `start()` is called.
pub struct SyncService {
    config: SyncServiceConfig,
    identity: Arc<Identity>,
    peers: Arc<PeerStore>,
    engine: Arc<dyn SyncEngine>,
    pairing_gate: Arc<PairingGate>,
    tracker: Arc<ConnectionTracker>,
    active_syncs: Arc<ActiveSyncs>,
    runtime: Mutex<Option<RunningState>>,
    // A fresh instance can act as a client without ever starting a listener.
    stopped: AtomicBool,
    transition: Mutex<()>,
}

impl SyncService {
    /// Initializes identity and peer store from `config.data_dir` without starting the listener.
    pub fn new(config: SyncServiceConfig, engine: Arc<dyn SyncEngine>) -> NetResult<Self> {
        if !validate_device_id(&config.device_id) {
            return Err(NetError::new(NetErrorCode::Storage, "invalid local device id"));
        }
        let identity = Arc::new(Identity::load_or_create(&config.data_dir)?);
        let peers = Arc::new(PeerStore::load_or_create(&config.data_dir)?);

        Ok(Self {
            config,
            identity,
            peers,
            engine,
            pairing_gate: Arc::new(PairingGate::default()),
            tracker: Arc::new(ConnectionTracker::default()),
            active_syncs: Arc::new(ActiveSyncs::new()),
            runtime: Mutex::new(None),
            stopped: AtomicBool::new(false),
            transition: Mutex::new(()),
        })
    }

    pub(crate) fn listening_addresses(&self) -> (Option<u16>, Vec<String>) {
        let runtime = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        let Some(state) = runtime.as_ref() else { return (None, Vec::new()) };
        if cfg!(test) || self.config.loopback_only {
            return (Some(state.port), vec!["127.0.0.1".into()]);
        }
        let local = state.addresses.lock().unwrap_or_else(|e| e.into_inner());
        (Some(state.port), local.usable.iter().map(ToString::to_string).collect())
    }

    /// Starts the TCP listener and (unless `loopback_only` is set) mDNS advertisement.
    /// Returns the bound listening port.
    pub fn start(&self) -> NetResult<u16> {
        let _transition = self.transition.lock().unwrap_or_else(|e| e.into_inner());
        let mut runtime = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(state) = runtime.as_ref() {
            return Ok(state.port);
        }

        let listener = bind_listener(self.config.loopback_only, self.config.port)?;
        let bound_port =
            listener.local_addr().map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to read bound listener port"))?.port();
        listener.set_nonblocking(true).map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to configure nonblocking listener"))?;

        let server_config = build_server_config(&self.identity, Arc::clone(&self.peers), Arc::clone(&self.pairing_gate))?;

        let stop_flag = Arc::new(AtomicBool::new(false));
        let server = Arc::new(ServerContext {
            server_config,
            identity: self.identity.clone(),
            peers: self.peers.clone(),
            engine: self.engine.clone(),
            pairing_gate: self.pairing_gate.clone(),
            tracker: self.tracker.clone(),
            active_syncs: self.active_syncs.clone(),
            hello: self.hello(Some(bound_port)),
            limits: self.config.limits.clone(),
        });
        let mdns_port = (!self.config.loopback_only).then_some(bound_port);
        let addresses = Arc::new(Mutex::new(if mdns_port.is_some() { local_addresses() } else { LocalAddresses::default() }));
        let cache = addresses.clone();
        let stop = stop_flag.clone();
        let accept_thread = thread::Builder::new()
            .name("bookshelf-sync-accept".to_string())
            .spawn(move || run_accept_loop(listener, server, stop, mdns_port, cache))
            .map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to spawn sync listener thread"))?;
        *runtime = Some(RunningState { addresses, port: bound_port, stop_flag, accept_thread });
        self.stopped.store(false, Ordering::Release);
        Ok(bound_port)
    }

    /// Close sockets after the last accept. A worker still in the merge engine
    /// at the shared deadline finishes detached with its transport canceled.
    pub fn stop(&self) {
        let _transition = self.transition.lock().unwrap_or_else(|e| e.into_inner());
        let started = Instant::now();
        let state = {
            let mut runtime = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            self.stopped.store(true, Ordering::Release);
            runtime.take()
        };
        let mut workers = Vec::new();
        if let Some(state) = state {
            state.stop_flag.store(true, Ordering::Release);
            state.accept_thread.thread().unpark();
            workers = state.accept_thread.join().unwrap_or_default();
        }
        self.pairing_gate.close();
        self.tracker.close_matching(|_, _| true);
        let deadline = started + Duration::from_millis(1950);
        while !workers.is_empty() {
            reap_finished_workers(&mut workers);
            if workers.is_empty() || Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        #[cfg(test)]
        eprintln!("stop_us={}", started.elapsed().as_micros());
    }

    fn hello(&self, port: Option<u16>) -> Hello {
        Hello::new(self.config.device_id.clone(), &self.config.device_name, &self.config.platform, port)
    }

    fn outgoing(&self, kind: Registration<'_>) -> NetResult<ConnGuard> {
        // Registration and stop's transition are ordered by the runtime lock.
        let _runtime = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        if self.stopped.load(Ordering::Acquire) {
            return Err(NetError::new(NetErrorCode::Unreachable, "sync service stopped"));
        }
        self.tracker.register(kind)
    }

    pub fn is_running(&self) -> bool {
        let runtime = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        runtime.is_some()
    }

    pub fn port(&self) -> Option<u16> {
        let runtime = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        runtime.as_ref().map(|s| s.port)
    }

    #[cfg(test)]
    pub fn device_id(&self) -> &str {
        &self.config.device_id
    }

    pub fn identity(&self) -> &Identity {
        &self.identity
    }

    pub fn peers(&self) -> Vec<PeerRecord> {
        self.peers.list()
    }

    /// Opens the server pairing window (3 minutes / 5 failed attempts by default)
    /// and advertises the device name over mDNS while open. Accepts either the
    /// returned QR invite or a 6-digit comparison, whichever a phone starts.
    pub fn open_pairing(&self, ui: Arc<dyn PairingUi>) -> NetResult<Invite> {
        let runtime = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        let Some(state) = runtime.as_ref() else {
            return Err(NetError::new(NetErrorCode::Unreachable, "sync service is not running"));
        };
        let secret = Secret::random()?;
        let addresses = if cfg!(test) || self.config.loopback_only {
            vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]
        } else {
            state.addresses.lock().unwrap_or_else(|e| e.into_inner()).usable.clone()
        };
        let invite = Invite::new(&self.config.device_name, &addresses, state.port, self.identity.fingerprint_bytes(), secret.clone());
        self.pairing_gate.open(ui, self.config.limits.pairing_window, self.config.limits.pairing_max_failures, secret);
        state.accept_thread.thread().unpark();
        Ok(invite)
    }

    /// Close the window and cancel the current incoming or outgoing attempt.
    pub fn close_pairing(&self) {
        self.pairing_gate.close();
        if let Some(state) = self.runtime.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            state.accept_thread.thread().unpark();
        }
    }

    pub fn pairing_window(&self) -> Duration {
        self.config.limits.pairing_window
    }

    #[cfg(test)]
    pub(crate) fn pairing_busy(&self) -> bool {
        self.pairing_gate.is_busy()
    }

    pub fn is_pairing_open(&self) -> bool {
        self.pairing_gate.is_open()
    }

    /// Connects to `address` as pairing client (A), displays the comparison code via `ui`,
    /// and stores the peer if both users accept.
    pub fn pair_with(&self, address: &str, ui: Arc<dyn PairingUi>) -> NetResult<PeerRecord> {
        let op = self.outgoing(Registration::Pair(address))?;
        let attempt = self.pairing_gate.begin(&op, PairRequest::Outgoing(ui))?;
        let result = self.pair_attempt(address, &op, &attempt);
        let ui = attempt.ui.clone();
        drop(attempt);
        ui.ended(op.id, &result);
        result
    }

    fn pair_attempt(&self, address: &str, op: &ConnGuard, attempt: &super::pairing::PairingAttempt<'_>) -> NetResult<PeerRecord> {
        let addrs = resolve_cancel(address, &op.cancel)?;
        let mut last = NetError::new(NetErrorCode::Unreachable, "no candidate addresses");
        for addr in addrs {
            op.check()?;
            let deadline = Instant::now() + self.config.limits.handshake_and_hello;
            match connect_pairing(addr, &self.identity, self.config.limits.clone(), op, deadline, None) {
                Ok(mut conn) => {
                    let result = run_client_pairing(&mut conn, &self.hello(self.port()), addr, &self.peers, attempt, deadline);
                    if result.is_err() {
                        conn.close_gracefully();
                    }
                    return result;
                }
                Err(err) if err.code == NetErrorCode::Unreachable => {
                    op.detach();
                    last = err;
                }
                Err(err) => return Err(err),
            }
        }
        Err(last)
    }

    /// Pairs with the computer whose QR code this phone scanned. Scanning it is the confirmation.
    pub fn pair_with_code(&self, invite: &Invite, ui: Arc<dyn PairingUi>) -> NetResult<PeerRecord> {
        let first = invite.addresses.first().map(ToString::to_string).unwrap_or_default();
        let op = self.outgoing(Registration::Pair(&first))?;
        let attempt = self.pairing_gate.begin(&op, PairRequest::Outgoing(ui))?;
        let result = self.code_attempt(invite, &op, &attempt);
        let ui = attempt.ui.clone();
        drop(attempt);
        ui.ended(op.id, &result);
        result
    }

    fn code_attempt(&self, invite: &Invite, op: &ConnGuard, attempt: &super::pairing::PairingAttempt<'_>) -> NetResult<PeerRecord> {
        for &addr in &invite.addresses {
            op.check()?;
            let limits = self.config.limits.clone();
            let deadline = Instant::now() + limits.handshake_and_hello;
            // Another device may hold this address now. The pinned certificate
            // turns it away before anything secret is sent, so try the next one.
            let Ok(mut conn) = connect_pairing(addr, &self.identity, limits, op, deadline, Some(&invite.fingerprint)) else {
                op.detach();
                continue;
            };
            let result = run_client_code(&mut conn, &invite.secret, &self.hello(self.port()), addr, &self.peers, attempt, deadline)
                .map_err(|e| {
                    // The right computer answered but its window has closed.
                    if e.code == NetErrorCode::PairingClosed && op.check().is_ok() {
                        return NetError::new(NetErrorCode::CodeExpired, e.detail);
                    }
                    e
                });
            if result.is_err() {
                conn.close_gracefully();
            }
            return result;
        }
        op.check()?;
        Err(NetError::new(NetErrorCode::Unreachable, "no scanned address answered"))
    }

    /// A final backgrounding attempt uses only the last numeric address,
    /// without waiting for discovery, name resolution or collision retries.
    pub(crate) fn sync_quick(&self, id: &str) -> NetResult<SyncReport> {
        let op = self.outgoing(Registration::Device(id))?;
        let peer = self.peers.find_by_device_id(id).ok_or_else(|| NetError::new(NetErrorCode::NotFound, "unknown peer"))?;
        let addr = peer
            .last_address
            .as_deref()
            .and_then(|a| a.parse::<SocketAddr>().ok())
            .filter(|addr| is_allowed_peer_ip(addr.ip()))
            .ok_or_else(|| NetError::new(NetErrorCode::Unreachable, "no saved local address"))?;
        op.identify(Some(id), &peer.fingerprint);
        let _slot = self.active_syncs.try_acquire(id).ok_or_else(|| NetError::new(NetErrorCode::Busy, "sync in progress"))?;
        self.sync_once(&peer, &[addr], &op)
    }

    /// Try discovered, saved and typed addresses, in that order.
    pub fn sync_with(&self, peer_device_id: &str, typed_address: Option<&str>) -> NetResult<SyncReport> {
        let op = self.outgoing(Registration::Device(peer_device_id))?;
        let peer = self
            .peers
            .find_by_device_id(peer_device_id)
            .ok_or_else(|| NetError::new(NetErrorCode::NotFound, "peer is not in paired devices list"))?;
        op.identify(Some(peer_device_id), &peer.fingerprint);
        let mut candidates = None;
        for retry in 0..=3 {
            op.check()?;
            let result = if let Some(_slot) = self.active_syncs.try_acquire(peer_device_id) {
                let addresses = candidates.get_or_insert_with(|| self.lookup(&peer, typed_address, &op));
                self.sync_once(&peer, addresses, &op)
            } else {
                let busy = NetError::new(NetErrorCode::Busy, "sync already in progress for this device");
                // A second local caller has no slot to release.
                if retry == 0 {
                    return Err(busy);
                }
                Err(busy)
            };
            if retry == 3 || !matches!(&result, Err(e) if e.code == NetErrorCode::Busy) {
                return result;
            }
            // Both peers may have dialed at once. Let incoming sync win while waiting.
            op.detach();
            op.wait_before_retry()?;
        }
        Err(NetError::new(NetErrorCode::Busy, "peer still busy"))
    }

    pub(crate) fn sync_in_progress(&self, device: &str) -> bool {
        self.active_syncs.in_flight.lock().unwrap_or_else(|e| e.into_inner()).contains(device)
    }

    fn sync_once(&self, peer: &PeerRecord, candidates: &[SocketAddr], op: &ConnGuard) -> NetResult<SyncReport> {
        let mut last = NetError::new(NetErrorCode::Unreachable, "no known address for peer");
        for &addr in candidates {
            op.check()?;
            let deadline = Instant::now() + self.config.limits.handshake_and_hello;
            match connect_sync(addr, &self.identity, peer.clone(), self.config.limits.clone(), op, deadline) {
                Ok(mut conn) => {
                    let res = run_client_sync(&mut conn, &self.hello(self.port()), &self.peers, self.engine.as_ref(), deadline, addr);
                    if res.is_err() {
                        conn.close_gracefully();
                    }
                    return res;
                }
                Err(err) if err.code == NetErrorCode::Unreachable => {
                    op.detach();
                    last = err;
                }
                Err(err) => return Err(err),
            }
        }
        Err(last)
    }

    pub(crate) fn file_connection(
        &self,
        peer: &PeerRecord,
        address: Option<SocketAddr>,
        bind: impl FnOnce(Arc<AtomicBool>),
    ) -> NetResult<super::files::Link> {
        let op = self.outgoing(Registration::Device(&peer.device_id))?;
        op.identify(Some(&peer.device_id), &peer.fingerprint);
        op.file_slot()?;
        bind(op.cancel_flag());
        op.check()?;
        super::session::ensure_still_paired(&self.peers, peer)?;
        if !self.engine.files().is_some_and(|files| files.allowed(peer)) {
            return Err(NetError::new(NetErrorCode::NotPaired, "file access denied"));
        }
        let candidates = address.map(|a| vec![a]).unwrap_or_else(|| self.lookup(peer, None, &op));
        let mut last = NetError::new(NetErrorCode::Unreachable, "no address");
        for addr in candidates {
            op.check()?;
            let deadline = Instant::now() + self.config.limits.handshake_and_hello;
            match connect_sync(addr, &self.identity, peer.clone(), self.config.limits.clone(), &op, deadline) {
                Ok(mut conn) => {
                    conn.read_hello(deadline)?;
                    super::session::ensure_still_paired(&self.peers, peer)?;
                    conn.write_control_json(
                        super::frame::MSG_HELLO,
                        &super::frame::ClientHello { intent: super::frame::Intent::File, hello: self.hello(self.port()) },
                        deadline,
                    )?;
                    return Ok(super::files::Link::new(conn, op));
                }
                Err(err) if matches!(err.code, NetErrorCode::Unreachable | NetErrorCode::Timeout) => {
                    op.detach();
                    last = err;
                }
                Err(err) => return Err(err),
            }
        }
        Err(last)
    }

    #[cfg(test)]
    pub(crate) fn cut_files(&self) {
        self.tracker.close_matching(|_, conn| conn.file);
    }

    pub fn unpair(&self, peer_device_id: &str) -> NetResult<bool> {
        self.pairing_gate.unpair(&self.peers, peer_device_id, |old| {
            self.tracker.close_matching(|_, c| c.belongs_to(peer_device_id, old));
        })
    }

    pub fn browse_pairable(&self) -> Vec<DiscoveredDevice> {
        let Ok(op) = self.outgoing(Registration::Browse) else { return Vec::new() };
        if self.config.loopback_only {
            return Vec::new();
        }
        let _lock = self.engine.discovery_guard();
        browse_pairable_cancel(self.config.limits.mdns_browse_timeout, &op.cancel)
    }

    #[cfg(test)]
    pub fn addresses_for(&self, peer: &PeerRecord, typed_address: Option<&str>) -> Vec<SocketAddr> {
        let Ok(op) = self.outgoing(Registration::Device(&peer.device_id)) else { return Vec::new() };
        op.identify(Some(&peer.device_id), &peer.fingerprint);
        self.lookup(peer, typed_address, &op)
    }

    fn lookup(&self, peer: &PeerRecord, typed: Option<&str>, op: &ConnGuard) -> Vec<SocketAddr> {
        let _lock = self.engine.discovery_guard();
        addresses_for_cancel(peer, typed, !self.config.loopback_only, self.config.limits.mdns_browse_timeout, &op.cancel)
    }
}

impl Drop for SyncService {
    fn drop(&mut self) {
        self.stop();
    }
}

struct ServerContext {
    server_config: Arc<ServerConfig>,
    identity: Arc<Identity>,
    peers: Arc<PeerStore>,
    engine: Arc<dyn SyncEngine>,
    pairing_gate: Arc<PairingGate>,
    tracker: Arc<ConnectionTracker>,
    active_syncs: Arc<ActiveSyncs>,
    hello: Hello,
    limits: Limits,
}

fn bind_listener(loopback_only: bool, preferred_port: u16) -> NetResult<TcpListener> {
    let ip = if loopback_only { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
    if preferred_port == 0 {
        return TcpListener::bind((ip, 0)).map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to bind sync listener"));
    }
    match TcpListener::bind((ip, preferred_port)) {
        Ok(listener) => Ok(listener),
        Err(_) => TcpListener::bind((ip, 0)).map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to bind fallback sync listener")),
    }
}

fn run_advertiser(port: u16, server: Arc<ServerContext>, stopped: Arc<AtomicBool>, cache: Arc<Mutex<LocalAddresses>>) {
    let mut local = cache.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut advertiser = None;
    let mut check = Instant::now() + Duration::from_secs(10);
    let mut rotate = Instant::now();
    while !stopped.load(Ordering::Acquire) {
        if Instant::now() >= check {
            let next = local_addresses();
            if next != local || advertiser.is_none() {
                local = next;
                *cache.lock().unwrap_or_else(|e| e.into_inner()) = local.clone();
                rotate = Instant::now();
            }
            check = Instant::now() + Duration::from_secs(10);
        }
        // mdns-sd caches unsolicited records for the lifetime of the daemon.
        if Instant::now() >= rotate {
            drop(advertiser.take());
            advertiser = MdnsAdvertiser::start(port, server.identity.short_id(), &local);
            rotate = Instant::now() + Duration::from_secs(3600);
        }
        if let Some(adv) = advertiser.as_mut() {
            adv.refresh(server.pairing_gate.window_generation().is_some().then_some(server.hello.name.as_str()));
        }
        thread::park_timeout(Duration::from_millis(100));
    }
}

fn run_accept_loop(
    listener: TcpListener,
    ctx: Arc<ServerContext>,
    stop: Arc<AtomicBool>,
    mdns_port: Option<u16>,
    cache: Arc<Mutex<LocalAddresses>>,
) -> Vec<JoinHandle<()>> {
    let mut workers = Vec::new();
    if let Some(port) = mdns_port {
        // Keep adapter enumeration and daemon restarts off the accept path.
        let server = ctx.clone();
        let stopped = stop.clone();
        if let Ok(worker) = thread::Builder::new().name("bookshelf-mdns".into()).spawn(move || {
            run_advertiser(port, server, stopped, cache);
        }) {
            workers.push(worker);
        } else {
            log::warn!("failed to start mDNS worker");
        }
    }
    while !stop.load(Ordering::Acquire) {
        reap_finished_workers(&mut workers);
        let Ok((stream, remote)) = listener.accept() else {
            thread::park_timeout(Duration::from_millis(100));
            continue;
        };
        if !is_allowed_peer_ip(remote.ip()) {
            continue;
        }
        let Ok(op) = ctx.tracker.register(Registration::Incoming(remote.ip(), &stream)) else {
            continue;
        };
        let ctx = ctx.clone();
        let generation = ctx.pairing_gate.window_generation();
        if let Ok(handle) = thread::Builder::new().name("bookshelf-sync-conn".to_string()).spawn(move || {
            handle_incoming_connection(&ctx, stream, remote, op, generation);
        }) {
            workers.push(handle);
        } else {
            log::warn!("failed to spawn sync worker thread");
        }
    }
    workers
}

fn reap_finished_workers(workers: &mut Vec<JoinHandle<()>>) {
    let mut pending = Vec::new();
    for worker in workers.drain(..) {
        if worker.is_finished() {
            let _ = worker.join();
        } else {
            pending.push(worker);
        }
    }
    *workers = pending;
}

fn handle_incoming_connection(ctx: &ServerContext, stream: TcpStream, remote: SocketAddr, op: ConnGuard, generation: Option<u64>) {
    let Ok(accepted) = accept_connection(stream, ctx.server_config.clone(), &ctx.identity, &ctx.peers, &ctx.hello, ctx.limits.clone(), &op)
    else {
        return;
    };
    match accepted {
        AcceptedConnection::File(mut conn) => {
            let Some(files) = ctx.engine.files().filter(|f| f.allowed(conn.peer())) else {
                conn.send_error_best_effort(NetErrorCode::NotPaired);
                conn.close_gracefully();
                return;
            };
            if op.file_slot().is_err() {
                conn.send_error_best_effort(NetErrorCode::Busy);
                conn.close_gracefully();
                return;
            }
            let _ = super::files::incoming(super::files::Link::new(conn, op), files);
        }
        AcceptedConnection::Sync(mut conn, hello) => {
            let peer = conn.peer();
            let Some(_slot) = ctx.active_syncs.try_acquire(&peer.device_id) else {
                conn.send_error_best_effort(NetErrorCode::Busy);
                conn.close_gracefully();
                return;
            };
            let peer = peer.clone();
            if let Err(e) = ctx.engine.incoming(&peer) {
                conn.send_error_best_effort(e.code);
                conn.close_gracefully();
                return;
            }
            let _ = ctx.peers.update_name(&peer, &hello.name);
            if let Some(port) = hello.listen_port.filter(|&p| p != 0) {
                let addr = SocketAddr::new(remote.ip(), port);
                let _ = ctx.peers.update_last_address(&peer.device_id, &peer.fingerprint, addr.to_string());
            }
            let result = run_server_sync(&mut conn, &ctx.peers, ctx.engine.as_ref());
            ctx.engine.incoming_finished(&peer, &result);
            if result.is_err() {
                conn.close_gracefully();
            }
        }
        AcceptedConnection::Pair(mut conn, hellos) => {
            let offered = match hellos.intent {
                Intent::Code => match read_secret(&mut conn) {
                    Ok(secret) => Some(secret),
                    Err(_) => return conn.close_gracefully(),
                },
                _ => None,
            };
            op.proven();
            let attempt = match ctx.pairing_gate.begin(&op, PairRequest::Incoming { generation, by_code: offered.is_some() }) {
                Ok(a) => a,
                Err(err) => {
                    conn.send_error_best_effort(err.code);
                    conn.close_gracefully();
                    return;
                }
            };
            let result = match offered {
                Some(secret) => run_server_code(&mut conn, &ctx.hello, remote, &ctx.peers, &attempt, hellos.client, &secret),
                None => run_server_pairing(&mut conn, &ctx.hello, remote, &ctx.peers, &attempt, hellos),
            };
            let ui = attempt.ui.clone();
            drop(attempt);
            ui.ended(op.id, &result);
            if result.is_err() {
                conn.close_gracefully();
            }
        }
    }
}

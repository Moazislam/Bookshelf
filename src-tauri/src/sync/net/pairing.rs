use std::net::SocketAddr;
use std::ops::{Deref, DerefMut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rustls::{ClientConnection, ConnectionCommon, ServerConnection, SideData};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::error::{NetError, NetErrorCode, NetResult};
use super::frame::{Hello, Intent, MSG_PAIR_COMMIT, MSG_PAIR_CONFIRM, MSG_PAIR_DONE, MSG_PAIR_NONCE_A, MSG_PAIR_NONCE_B, MSG_PAIR_SECRET};
use super::identity::{decode_hex_32, encode_hex};
use super::invite::Secret;
use super::peers::{PeerRecord, PeerStore, unix_now};
use super::service::ConnGuard;
use super::tls::{PairingConnection, PairingHellos, PeerPoll, ct_eq, fill_random};

const COMMIT_LABEL: &[u8] = b"bookshelf-pair-commit-v1";
const CODE_LABEL: &[u8] = b"bookshelf-pair-code-v1";

/// Peer identity details presented to the user during pairing confirmation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeerInfo {
    pub device_id: String,
    pub name: String,
    pub platform: String,
    pub fingerprint: String,
}

/// Local user's response to the pairing comparison code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Accept,
    Reject,
    Timeout,
}

/// Keep decisions keyed by attempt_id. A late response must never be reused
/// for a new code. Return Timeout when a polling slice ends without a decision.
pub trait PairingUi: Send + Sync {
    fn ended(&self, _attempt_id: u64, _result: &NetResult<PeerRecord>) {}
    fn show_code(&self, attempt_id: u64, peer: &PeerInfo, code: &str);
    fn wait_for_decision(&self, attempt_id: u64, deadline: Instant) -> Decision;
}

struct Window {
    ui: Arc<dyn PairingUi>,
    expires: Instant,
    remaining: u32,
    /// Shown in the QR code. Taken by the first phone that sends it back.
    secret: Option<Secret>,
}

#[derive(Default)]
struct GateState {
    generation: u64,
    window: Option<Window>,
    active: Option<(u64, Arc<AtomicBool>)>,
}

impl GateState {
    fn close(&mut self) {
        self.window = None;
        if let Some((_, cancel)) = self.active.take() {
            cancel.store(true, Ordering::Release);
        }
    }

    fn refresh(&mut self) {
        if self.window.as_ref().is_some_and(|w| w.remaining == 0 || Instant::now() >= w.expires) {
            self.close();
        }
    }
}

#[derive(Default)]
pub(crate) struct PairingGate {
    inner: Mutex<GateState>,
}

impl std::fmt::Debug for PairingGate {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PairingGate").finish_non_exhaustive()
    }
}

impl PairingGate {
    pub fn open(&self, ui: Arc<dyn PairingUi>, duration: Duration, max_failures: u32, secret: Secret) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.close();
        state.generation = state.generation.wrapping_add(1);
        state.window = Some(Window { ui, expires: Instant::now() + duration, remaining: max_failures.max(1), secret: Some(secret) });
    }

    pub fn close(&self) {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).close();
    }

    pub fn window_generation(&self) -> Option<u64> {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.refresh();
        state.window.as_ref().map(|_| state.generation)
    }

    #[cfg(test)]
    pub fn is_busy(&self) -> bool {
        self.inner.lock().unwrap().active.is_some()
    }

    pub fn is_open(&self) -> bool {
        self.window_generation().is_some()
    }

    pub fn begin<'a>(&'a self, op: &'a ConnGuard, request: PairRequest) -> NetResult<PairingAttempt<'a>> {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.refresh();
        op.check()?;
        let (ui, counted) = match request {
            PairRequest::Incoming { generation, by_code } => {
                let window = state
                    .window
                    .as_ref()
                    .filter(|_| generation == Some(state.generation))
                    .ok_or_else(|| NetError::new(NetErrorCode::PairingClosed, "pairing window closed"))?;
                // A 6-digit code needs the failure limit. Guessing 128 bits is hopeless, so
                // counting those would only let a stranger close the window.
                (window.ui.clone(), !by_code)
            }
            PairRequest::Outgoing(ui) => (ui, false),
        };
        if state.active.is_some() {
            return Err(NetError::new(NetErrorCode::Busy, "pairing already in progress"));
        }
        state.active = Some((op.id, op.cancel_flag()));
        Ok(PairingAttempt { gate: self, op, generation: state.generation, counted, ui })
    }

    pub fn unpair(&self, peers: &PeerStore, device_id: &str, close: impl FnOnce(Option<&PeerRecord>)) -> NetResult<bool> {
        // Serialize revocation with the final check and write on both pairing paths.
        let _state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let removed = peers.remove(device_id)?;
        close(removed.as_ref());
        Ok(removed.is_some())
    }
}

pub(crate) enum PairRequest {
    Incoming { generation: Option<u64>, by_code: bool },
    Outgoing(Arc<dyn PairingUi>),
}

pub(crate) struct PairingAttempt<'a> {
    gate: &'a PairingGate,
    op: &'a ConnGuard,
    generation: u64,
    /// A failure uses up one of the window's tries.
    counted: bool,
    pub(super) ui: Arc<dyn PairingUi>,
}

impl PairingAttempt<'_> {
    fn current(&self, state: &GateState) -> bool {
        self.generation == state.generation && state.active.as_ref().is_some_and(|(id, _)| *id == self.op.id)
    }

    /// Spends the QR code's secret. It works once, and only while its window is open.
    fn redeem(&self, offered: &Secret) -> NetResult<()> {
        let mut state = self.gate.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.refresh();
        let current = self.current(&state);
        state
            .window
            .as_mut()
            .filter(|_| current)
            .and_then(|w| w.secret.take_if(|secret| secret.matches(offered)))
            .map(|_| ())
            .ok_or_else(|| NetError::new(NetErrorCode::CodeExpired, "pairing code not accepted"))
    }

    pub(crate) fn store(&self, peers: &PeerStore, record: PeerRecord) -> NetResult<PeerRecord> {
        let mut state = self.gate.inner.lock().unwrap_or_else(|e| e.into_inner());
        state.refresh();
        if !self.current(&state) || self.op.check().is_err() {
            return Err(NetError::new(NetErrorCode::PairingClosed, "pairing was canceled"));
        }
        for old in peers.replace(record.clone())? {
            self.op.close_replaced(&old);
        }
        // Keep the slot through Done so close_pairing can interrupt that wait too.
        state.window = None;
        Ok(record)
    }
}

impl Drop for PairingAttempt<'_> {
    fn drop(&mut self) {
        let mut state = self.gate.inner.lock().unwrap_or_else(|e| e.into_inner());
        if self.current(&state) {
            state.active = None;
            if self.counted
                && let Some(window) = state.window.as_mut()
            {
                window.remaining = window.remaining.saturating_sub(1);
            }
            state.refresh();
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PairCommitMsg {
    pub commit: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PairNonceMsg {
    pub nonce: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PairConfirmMsg {
    pub accepted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct PairDoneMsg {}

#[derive(Serialize, Deserialize)]
pub(crate) struct PairSecretMsg {
    pub secret: String,
}

/// SHA-256 over an ASCII domain-separation label followed by each field with a big-endian u32 length prefix.
fn hash_labeled(label: &[u8], fields: &[&[u8]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(label);
    for field in fields {
        let len_u32 = u32::try_from(field.len()).unwrap_or(u32::MAX);
        hasher.update(len_u32.to_be_bytes());
        hasher.update(field);
    }
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    out
}

/// Computes `H("bookshelf-pair-commit-v1", fpA, fpB, Nb)`.
pub(crate) fn compute_commit(fp_a: &[u8; 32], fp_b: &[u8; 32], nb: &[u8; 32]) -> [u8; 32] {
    hash_labeled(COMMIT_LABEL, &[fp_a, fp_b, nb])
}

/// Computes the 6-digit zero-padded numeric comparison code:
/// `H("bookshelf-pair-code-v1", fpA, fpB, Na, Nb, helloA_raw, helloB_raw)` -> first 8 bytes BE u64 % 1_000_000.
pub(crate) fn compute_code(
    fp_a: &[u8; 32],
    fp_b: &[u8; 32],
    na: &[u8; 32],
    nb: &[u8; 32],
    hello_a_raw: &[u8],
    hello_b_raw: &[u8],
) -> String {
    let digest = hash_labeled(CODE_LABEL, &[fp_a, fp_b, na, nb, hello_a_raw, hello_b_raw]);
    let mut first_eight = [0u8; 8];
    if let Some(prefix) = digest.get(..8) {
        first_eight.copy_from_slice(prefix);
    }
    let code_num = u64::from_be_bytes(first_eight) % 1_000_000;
    format!("{code_num:06}")
}

/// Runs the server (B) side of the numeric-comparison pairing protocol.
pub(crate) fn run_server_pairing(
    conn: &mut PairingConnection<ServerConnection>,
    local_hello: &Hello,
    peer_remote_addr: SocketAddr,
    peers: &PeerStore,
    attempt: &PairingAttempt<'_>,
    hellos: PairingHellos,
) -> NetResult<PeerRecord> {
    let pairing_deadline = Instant::now() + conn.limits().pairing_total;
    let PairingHellos { client: hello_a, client_raw: hello_a_raw, server_raw: hello_b_raw, .. } = hellos;
    refuse_self(conn, &hello_a, local_hello)?;

    let fp_a = *conn.peer_fp();
    let fp_b = *conn.local_fp();

    // Step 2: B picks random 32-byte Nb and sends commit = H("bookshelf-pair-commit-v1", fpA, fpB, Nb).
    let mut nb = [0u8; 32];
    fill_random(&mut nb)?;
    let commit = compute_commit(&fp_a, &fp_b, &nb);
    conn.write_pairing_json(MSG_PAIR_COMMIT, &PairCommitMsg { commit: encode_hex(&commit) }, pairing_deadline)?;

    // Step 3: Receive Na BEFORE revealing Nb.
    let na_bytes = conn.read_pairing_message(MSG_PAIR_NONCE_A, pairing_deadline)?;
    let na_msg: PairNonceMsg =
        serde_json::from_slice(&na_bytes).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed pairing nonce A"))?;
    let na = decode_hex_32(&na_msg.nonce).ok_or_else(|| NetError::new(NetErrorCode::Protocol, "invalid pairing nonce A length"))?;

    // Step 4: Reveal Nb only after receiving Na.
    conn.write_pairing_json(MSG_PAIR_NONCE_B, &PairNonceMsg { nonce: encode_hex(&nb) }, pairing_deadline)?;

    // Step 5: Compute code and show to user.
    let code = compute_code(&fp_a, &fp_b, &na, &nb, &hello_a_raw, &hello_b_raw);
    let peer_fp_hex = conn.peer_fp_hex().to_string();
    let peer_info = PeerInfo {
        device_id: hello_a.device_id.clone(),
        name: hello_a.name.clone(),
        platform: hello_a.platform.clone(),
        fingerprint: peer_fp_hex.clone(),
    };
    attempt.ui.show_code(attempt.op.id, &peer_info, &code);

    // Step 6: Mutual confirmation while watching for peer reject/disconnect or window close.
    confirm_and_finish(conn, attempt, pairing_deadline, || {
        let last_address = hello_a.listen_port.filter(|&p| p != 0).map(|port| SocketAddr::new(peer_remote_addr.ip(), port).to_string());
        let record = PeerRecord {
            device_id: hello_a.device_id.clone(),
            name: hello_a.name.clone(),
            platform: hello_a.platform,
            fingerprint: peer_fp_hex,
            paired_at: unix_now(),
            last_address,
            last_sync_at: None,
        };
        attempt.store(peers, record)
    })
}

/// Runs the client (A) side of the numeric-comparison pairing protocol.
pub(crate) fn run_client_pairing(
    conn: &mut PairingConnection<ClientConnection>,
    local_hello: &Hello,
    connected_addr: SocketAddr,
    peers: &PeerStore,
    attempt: &PairingAttempt<'_>,
    hello_deadline: Instant,
) -> NetResult<PeerRecord> {
    let pairing_deadline = Instant::now() + conn.limits().pairing_total;

    // Step 0: Refuse self-pairing by fingerprint immediately.
    if ct_eq(conn.local_fp(), conn.peer_fp()) {
        conn.send_error_best_effort(NetErrorCode::Protocol);
        return Err(NetError::new(NetErrorCode::Protocol, "refused to pair with own certificate"));
    }

    // Step 1: Exchange Hello (client reads server's Hello first, then sends its own).
    let (hello_b, hello_b_raw) = conn.read_hello(hello_deadline)?;
    if hello_b.device_id == local_hello.device_id {
        conn.send_error_best_effort(NetErrorCode::Protocol);
        return Err(NetError::new(NetErrorCode::Protocol, "refused to pair with own device_id"));
    }
    attempt.op.identify(Some(&hello_b.device_id), conn.peer_fp_hex());
    attempt.op.check()?;
    let hello_a_raw = conn.write_hello(Intent::Pair, local_hello, hello_deadline)?;

    let fp_a = *conn.local_fp();
    let fp_b = *conn.peer_fp();

    // Step 2: Receive B's commitment.
    let commit_bytes = conn.read_pairing_message(MSG_PAIR_COMMIT, pairing_deadline)?;
    let commit_msg: PairCommitMsg =
        serde_json::from_slice(&commit_bytes).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed pairing commit"))?;
    let commit = decode_hex_32(&commit_msg.commit).ok_or_else(|| NetError::new(NetErrorCode::Protocol, "invalid pairing commit length"))?;

    // Step 3: Pick random 32-byte Na and send it.
    let mut na = [0u8; 32];
    fill_random(&mut na)?;
    conn.write_pairing_json(MSG_PAIR_NONCE_A, &PairNonceMsg { nonce: encode_hex(&na) }, pairing_deadline)?;

    // Step 4: Receive Nb and verify the commitment in constant time.
    let nb_bytes = conn.read_pairing_message(MSG_PAIR_NONCE_B, pairing_deadline)?;
    let nb_msg: PairNonceMsg =
        serde_json::from_slice(&nb_bytes).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed pairing nonce B"))?;
    let nb = decode_hex_32(&nb_msg.nonce).ok_or_else(|| NetError::new(NetErrorCode::Protocol, "invalid pairing nonce B length"))?;

    let expected_commit = compute_commit(&fp_a, &fp_b, &nb);
    if !ct_eq(&expected_commit, &commit) {
        conn.send_error_best_effort(NetErrorCode::Protocol);
        return Err(NetError::new(NetErrorCode::Protocol, "pairing commitment verification failed"));
    }

    // Step 5: Compute code and show to user.
    let code = compute_code(&fp_a, &fp_b, &na, &nb, &hello_a_raw, &hello_b_raw);
    let peer_fp_hex = conn.peer_fp_hex().to_string();
    let peer_info = PeerInfo {
        device_id: hello_b.device_id.clone(),
        name: hello_b.name.clone(),
        platform: hello_b.platform.clone(),
        fingerprint: peer_fp_hex.clone(),
    };
    attempt.ui.show_code(attempt.op.id, &peer_info, &code);

    // Step 6: Mutual confirmation while watching for peer reject/disconnect.
    confirm_and_finish(conn, attempt, pairing_deadline, || {
        let record = PeerRecord {
            device_id: hello_b.device_id.clone(),
            name: hello_b.name.clone(),
            platform: hello_b.platform,
            fingerprint: peer_fp_hex,
            paired_at: unix_now(),
            last_address: hello_b.listen_port.filter(|&p| p != 0).map(|_| connected_addr.to_string()),
            last_sync_at: None,
        };
        attempt.store(peers, record)
    })
}

/// Coordinates Step 6: waits for local user decision in short slices while polling the peer
/// so rejection, disconnect, or window closure is noticed well within 1 second.
fn confirm_and_finish<C, S, FStore>(
    conn: &mut PairingConnection<C>,
    attempt: &PairingAttempt<'_>,
    deadline: Instant,
    store_peer: FStore,
) -> NetResult<PeerRecord>
where
    C: DerefMut + Deref<Target = ConnectionCommon<S>>,
    S: SideData,
    FStore: FnOnce() -> NetResult<PeerRecord>,
{
    let mut peer_accepted: Option<bool> = None;
    let slice_len = conn.limits().io_poll_interval.min(Duration::from_millis(200));

    let local_decision = loop {
        if conn.is_cancelled() {
            return Err(NetError::new(NetErrorCode::PairingClosed, "pairing window was closed"));
        }

        let now = Instant::now();
        if now >= deadline {
            break Decision::Timeout;
        }

        // Poll peer socket before blocking on the next UI slice.
        let poll_timeout = Duration::from_millis(30).min(deadline.saturating_duration_since(now));
        match conn.poll_peer(poll_timeout)? {
            PeerPoll::Closed => {
                return Err(NetError::new(NetErrorCode::CodeRejected, "peer disconnected during confirmation"));
            }
            PeerPoll::Readable => {
                if peer_accepted.is_none() {
                    let body = conn.read_pairing_message(MSG_PAIR_CONFIRM, deadline)?;
                    let confirm: PairConfirmMsg =
                        serde_json::from_slice(&body).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed pairing confirm"))?;
                    if !confirm.accepted {
                        return Err(NetError::new(NetErrorCode::CodeRejected, "peer rejected pairing code"));
                    }
                    peer_accepted = Some(true);
                } else {
                    // Peer should not send Done before receiving our Confirm.
                    conn.send_error_best_effort(NetErrorCode::Protocol);
                    return Err(NetError::new(NetErrorCode::Protocol, "unexpected message before local confirmation"));
                }
            }
            PeerPoll::Pending => {}
        }

        let ui_deadline = (Instant::now() + slice_len).min(deadline);
        match attempt.ui.wait_for_decision(attempt.op.id, ui_deadline) {
            Decision::Accept => break Decision::Accept,
            Decision::Reject => break Decision::Reject,
            Decision::Timeout => {
                if Instant::now() >= deadline {
                    break Decision::Timeout;
                }
            }
        }
    };

    match local_decision {
        Decision::Reject => {
            let _ = conn.write_pairing_json(MSG_PAIR_CONFIRM, &PairConfirmMsg { accepted: false }, Instant::now() + Duration::from_secs(2));
            return Err(NetError::new(NetErrorCode::CodeRejected, "local user rejected pairing code"));
        }
        Decision::Timeout => {
            let _ = conn.write_pairing_json(MSG_PAIR_CONFIRM, &PairConfirmMsg { accepted: false }, Instant::now() + Duration::from_secs(2));
            return Err(NetError::new(NetErrorCode::Timeout, "pairing confirmation timed out"));
        }
        Decision::Accept => {}
    }

    // Send our acceptance and ensure we also receive acceptance from the peer.
    conn.write_pairing_json(MSG_PAIR_CONFIRM, &PairConfirmMsg { accepted: true }, deadline)?;

    if peer_accepted.is_none() {
        let body = conn.read_pairing_message(MSG_PAIR_CONFIRM, deadline)?;
        let confirm: PairConfirmMsg =
            serde_json::from_slice(&body).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed pairing confirm"))?;
        if !confirm.accepted {
            return Err(NetError::new(NetErrorCode::CodeRejected, "peer rejected pairing code"));
        }
    }

    // Store peer ONLY now that both sides accepted.
    let record = match store_peer() {
        Ok(rec) => rec,
        Err(err) => {
            conn.send_error_best_effort(err.code);
            return Err(err);
        }
    };

    // Exchange Done messages on a best-effort basis; the peer is already stored, so return Ok(record).
    let done_deadline = deadline.min(Instant::now() + Duration::from_secs(10));
    if conn.write_pairing_json(MSG_PAIR_DONE, &PairDoneMsg {}, done_deadline).is_ok() {
        let _ = conn.read_pairing_message(MSG_PAIR_DONE, done_deadline);
    }
    conn.close_gracefully();

    Ok(record)
}

fn refuse_self<C, S>(conn: &mut PairingConnection<C>, peer: &Hello, local: &Hello) -> NetResult<()>
where
    C: DerefMut + Deref<Target = ConnectionCommon<S>>,
    S: SideData,
{
    let detail = if ct_eq(conn.local_fp(), conn.peer_fp()) {
        "refused to pair with own certificate"
    } else if peer.device_id == local.device_id {
        "refused to pair with own device_id"
    } else {
        return Ok(());
    };
    conn.send_error_best_effort(NetErrorCode::Protocol);
    Err(NetError::new(NetErrorCode::Protocol, detail))
}

fn record(hello: Hello, fingerprint: &str, last_address: Option<SocketAddr>) -> PeerRecord {
    PeerRecord {
        device_id: hello.device_id,
        name: hello.name,
        platform: hello.platform,
        fingerprint: fingerprint.to_owned(),
        paired_at: unix_now(),
        last_address: last_address.map(|a| a.to_string()),
        last_sync_at: None,
    }
}

/// Reads the scanned secret before taking the pairing slot, so a silent
/// connection can neither hold the slot nor use up an attempt.
pub(crate) fn read_secret(conn: &mut PairingConnection<ServerConnection>) -> NetResult<Secret> {
    let deadline = Instant::now() + conn.limits().handshake_and_hello;
    let body = conn.read_pairing_message(MSG_PAIR_SECRET, deadline)?;
    serde_json::from_slice::<PairSecretMsg>(&body)
        .ok()
        .and_then(|msg| Secret::decode(&msg.secret))
        .ok_or_else(|| NetError::new(NetErrorCode::Protocol, "malformed pairing secret"))
}

/// Computer side of QR pairing. The secret proves the phone saw this screen.
pub(crate) fn run_server_code(
    conn: &mut PairingConnection<ServerConnection>,
    local_hello: &Hello,
    remote: SocketAddr,
    peers: &PeerStore,
    attempt: &PairingAttempt<'_>,
    hello: Hello,
    offered: &Secret,
) -> NetResult<PeerRecord> {
    refuse_self(conn, &hello, local_hello)?;
    let last_address = hello.listen_port.filter(|&p| p != 0).map(|port| SocketAddr::new(remote.ip(), port));
    let peer = record(hello, conn.peer_fp_hex(), last_address);
    let stored = attempt.redeem(offered).and_then(|()| attempt.store(peers, peer)).inspect_err(|e| conn.send_error_best_effort(e.code))?;
    let deadline = Instant::now() + conn.limits().handshake_and_hello;
    if conn.write_pairing_json(MSG_PAIR_DONE, &PairDoneMsg {}, deadline).is_ok() {
        let _ = conn.read_pairing_message(MSG_PAIR_DONE, deadline);
    }
    conn.close_gracefully();
    Ok(stored)
}

/// Phone side of QR pairing. The connection is already pinned to the scanned
/// fingerprint, so the secret can only reach the computer that showed it.
pub(crate) fn run_client_code(
    conn: &mut PairingConnection<ClientConnection>,
    secret: &Secret,
    local_hello: &Hello,
    connected: SocketAddr,
    peers: &PeerStore,
    attempt: &PairingAttempt<'_>,
    deadline: Instant,
) -> NetResult<PeerRecord> {
    let (hello, _) = conn.read_hello(deadline)?;
    refuse_self(conn, &hello, local_hello)?;
    attempt.op.identify(Some(&hello.device_id), conn.peer_fp_hex());
    attempt.op.check()?;
    conn.write_hello(Intent::Code, local_hello, deadline)?;
    conn.write_pairing_json(MSG_PAIR_SECRET, &PairSecretMsg { secret: secret.encode() }, deadline)?;
    // The computer saves this phone first, then says so.
    conn.read_pairing_message(MSG_PAIR_DONE, deadline)?;
    let last_address = hello.listen_port.filter(|&p| p != 0).map(|_| connected);
    let stored = attempt.store(peers, record(hello, conn.peer_fp_hex(), last_address))?;
    let _ = conn.write_pairing_json(MSG_PAIR_DONE, &PairDoneMsg {}, deadline);
    conn.close_gracefully();
    Ok(stored)
}

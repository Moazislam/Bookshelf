use std::time::Instant;

use rustls::{ClientConnection, ServerConnection};
use serde::{Deserialize, Serialize};

use crate::error::AppResult;

use super::error::{NetError, NetErrorCode, NetResult};
use super::files::{Book, FileEngine};
use super::frame::{Hello, MSG_SYNC_APPLY_RESULT, MSG_SYNC_START};
use super::peers::{PeerRecord, PeerStore, unix_now};
use super::tls::SyncConnection;

/// Sync position tracking what changes we already have from a peer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cursor {
    pub epoch: String,
    pub seq: i64,
}

/// Local outcome of applying an incoming sync delta.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApplyOutcome {
    Applied { changed: bool },
    NeedsConfirmation { removals: u64 },
}

/// Boundary to the merge engine; transport deals only in opaque delta bytes.
pub trait SyncEngine: Send + Sync {
    fn files(&self) -> Option<&dyn FileEngine> {
        None
    }
    /// Called after authentication, before either side can send a delta.
    fn incoming(&self, _peer: &PeerRecord) -> NetResult<()> {
        Ok(())
    }
    fn incoming_finished(&self, _peer: &PeerRecord, _result: &NetResult<SyncReport>) {}
    /// Android requires a Wi-Fi multicast lock only while browsing.
    fn discovery_guard(&self) -> Option<Box<dyn Send>> {
        None
    }
    fn cursor(&self, peer_device_id: &str) -> AppResult<Option<Cursor>>;
    fn export(&self, since: Option<&Cursor>) -> AppResult<Vec<u8>>;
    fn apply(&self, peer_device_id: &str, delta: &[u8]) -> AppResult<ApplyOutcome>;
}

/// Outcome for one sync direction (either sent to peer or received locally).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum DirectionOutcome {
    Applied { changed: bool },
    NeedsConfirmation { removals: u64 },
    Failed { code: NetErrorCode },
}

/// Result of a bidirectional sync session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncReport {
    pub peer_device_id: String,
    /// Result of applying our exported delta on the remote peer.
    pub sent: DirectionOutcome,
    /// Result of applying the remote peer's delta on this device.
    pub received: DirectionOutcome,
    /// Local error text when applying the remote peer's delta failed on this device.
    /// Never sent to the peer and never logged.
    pub received_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncStartMsg {
    cursor: Option<Cursor>,
    // Older peers ignore this field and keep their original message sequence.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    wanted: Vec<Book>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncApplyResultMsg {
    outcome: DirectionOutcome,
}

pub(crate) fn ensure_still_paired(peers: &PeerStore, expected: &PeerRecord) -> NetResult<()> {
    match peers.find_by_device_id(&expected.device_id) {
        Some(current) if current.fingerprint == expected.fingerprint => Ok(()),
        _ => Err(NetError::new(NetErrorCode::NotPaired, "peer is no longer paired")),
    }
}

fn apply_local_delta(
    engine: &dyn SyncEngine,
    peers: &PeerStore,
    peer: &PeerRecord,
    delta: &[u8],
) -> NetResult<(DirectionOutcome, Option<String>)> {
    ensure_still_paired(peers, peer)?;
    match engine.apply(&peer.device_id, delta) {
        Ok(ApplyOutcome::Applied { changed }) => Ok((DirectionOutcome::Applied { changed }, None)),
        Ok(ApplyOutcome::NeedsConfirmation { removals }) => Ok((DirectionOutcome::NeedsConfirmation { removals }, None)),
        // Send only a fixed code to the peer; keep the local sentence in SyncReport::received_error.
        Err(err) => Ok((DirectionOutcome::Failed { code: NetErrorCode::ApplyFailed }, Some(err.to_string()))),
    }
}

/// Runs the client side of a sync session on an already-authenticated `SyncConnection`.
pub(crate) fn run_client_sync(
    conn: &mut SyncConnection<ClientConnection>,
    local_hello: &Hello,
    peers: &PeerStore,
    engine: &dyn SyncEngine,
    hello_deadline: Instant,
    connected_addr: std::net::SocketAddr,
) -> NetResult<SyncReport> {
    let peer = conn.peer().clone();
    let control_timeout = conn.limits().handshake_and_hello;
    let apply_wait = conn.limits().apply_wait;

    // Exchange Hello: client reads server Hello first to surface TLS 1.3 cert alerts cleanly.
    let peer_hello = conn.read_hello(hello_deadline)?;
    ensure_still_paired(peers, &peer)?;
    conn.write_hello(local_hello, hello_deadline)?;
    let _ = peers.update_name(&peer, &peer_hello.name);

    // Step 1: Exchange Start { cursor }.
    ensure_still_paired(peers, &peer)?;
    let local_cursor = engine.cursor(&peer.device_id).map_err(|err| {
        conn.send_error_best_effort(NetErrorCode::Storage);
        NetError::new(NetErrorCode::Storage, err.to_string())
    })?;
    conn.write_control_json(MSG_SYNC_START, &SyncStartMsg { cursor: local_cursor, wanted: vec![] }, Instant::now() + control_timeout)?;

    let server_start_bytes = conn.read_control_message(MSG_SYNC_START, Instant::now() + control_timeout)?;
    let server_start: SyncStartMsg = serde_json::from_slice(&server_start_bytes)
        .map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed sync start from server"))?;

    // Step 2: Export BEFORE applying anything.
    ensure_still_paired(peers, &peer)?;
    let client_delta = engine.export(server_start.cursor.as_ref()).map_err(|err| {
        conn.send_error_best_effort(NetErrorCode::Storage);
        NetError::new(NetErrorCode::Storage, err.to_string())
    })?;

    // Step 3: Send client delta, then wait for server's apply result.
    ensure_still_paired(peers, &peer)?;
    conn.write_delta(&client_delta)?;

    let server_result_bytes = conn.read_control_message(MSG_SYNC_APPLY_RESULT, Instant::now() + apply_wait)?;
    let server_result: SyncApplyResultMsg = serde_json::from_slice(&server_result_bytes)
        .map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed apply result from server"))?;
    let sent_outcome = server_result.outcome;

    // Step 4: Receive server delta completely (never call apply on partial data).
    let server_delta = conn.read_delta()?;

    // Step 5: Check still paired immediately before apply, then apply and send result.
    let (received_outcome, received_error) = match apply_local_delta(engine, peers, &peer, &server_delta) {
        Ok(res) => res,
        Err(err) => {
            conn.send_error_best_effort(err.code);
            return Err(err);
        }
    };
    conn.write_control_json(
        MSG_SYNC_APPLY_RESULT,
        &SyncApplyResultMsg { outcome: received_outcome.clone() },
        Instant::now() + control_timeout,
    )?;

    if matches!(sent_outcome, DirectionOutcome::Applied { .. }) && matches!(received_outcome, DirectionOutcome::Applied { .. }) {
        let _ = peers.update_last_sync(&peer.device_id, &peer.fingerprint, unix_now());
    }
    if peer_hello.listen_port.is_some_and(|port| port != 0) {
        let _ = peers.update_last_address(&peer.device_id, &peer.fingerprint, connected_addr.to_string());
    }
    conn.close_gracefully();
    if !server_start.wanted.is_empty()
        && server_start.wanted.len() <= 20
        && let Some(files) = engine.files()
    {
        files.fulfill(&peer, connected_addr, server_start.wanted);
    }

    Ok(SyncReport { peer_device_id: peer.device_id, sent: sent_outcome, received: received_outcome, received_error })
}

/// Runs the server side of a sync session after Hello has been exchanged and validated.
pub(crate) fn run_server_sync(
    conn: &mut SyncConnection<ServerConnection>,
    peers: &PeerStore,
    engine: &dyn SyncEngine,
) -> NetResult<SyncReport> {
    let peer = conn.peer().clone();
    let control_timeout = conn.limits().handshake_and_hello;
    let apply_wait = conn.limits().apply_wait;

    // Step 1: Receive client Start { cursor }, then send server Start { cursor }.
    let client_start_bytes = conn.read_control_message(MSG_SYNC_START, Instant::now() + control_timeout)?;
    let client_start: SyncStartMsg = serde_json::from_slice(&client_start_bytes)
        .map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed sync start from client"))?;

    ensure_still_paired(peers, &peer)?;
    let local_cursor = engine.cursor(&peer.device_id).map_err(|err| {
        conn.send_error_best_effort(NetErrorCode::Storage);
        NetError::new(NetErrorCode::Storage, err.to_string())
    })?;
    let mut wanted = engine.files().map(|f| f.wanted(&peer)).unwrap_or_default();
    wanted.truncate(20);
    conn.write_control_json(MSG_SYNC_START, &SyncStartMsg { cursor: local_cursor, wanted }, Instant::now() + control_timeout)?;

    // Step 2: Export BEFORE receiving or applying the client's delta.
    ensure_still_paired(peers, &peer)?;
    let server_delta = engine.export(client_start.cursor.as_ref()).map_err(|err| {
        conn.send_error_best_effort(NetErrorCode::Storage);
        NetError::new(NetErrorCode::Storage, err.to_string())
    })?;

    // Step 3: Receive client delta completely (never call apply on partial data).
    let client_delta = conn.read_delta()?;

    // Step 4: Check still paired immediately before apply, apply, and report outcome.
    let (received_outcome, received_error) = match apply_local_delta(engine, peers, &peer, &client_delta) {
        Ok(res) => res,
        Err(err) => {
            conn.send_error_best_effort(err.code);
            return Err(err);
        }
    };
    conn.write_control_json(
        MSG_SYNC_APPLY_RESULT,
        &SyncApplyResultMsg { outcome: received_outcome.clone() },
        Instant::now() + control_timeout,
    )?;

    // Step 5: Send server delta regardless of whether incoming apply failed or needed confirmation.
    ensure_still_paired(peers, &peer)?;
    conn.write_delta(&server_delta)?;

    // Step 6: Wait for client's apply result.
    let client_result_bytes = conn.read_control_message(MSG_SYNC_APPLY_RESULT, Instant::now() + apply_wait)?;
    let client_result: SyncApplyResultMsg = serde_json::from_slice(&client_result_bytes)
        .map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed apply result from client"))?;
    let sent_outcome = client_result.outcome;

    if matches!(sent_outcome, DirectionOutcome::Applied { .. }) && matches!(received_outcome, DirectionOutcome::Applied { .. }) {
        let _ = peers.update_last_sync(&peer.device_id, &peer.fingerprint, unix_now());
    }
    conn.close_gracefully();

    Ok(SyncReport { peer_device_id: peer.device_id, sent: sent_outcome, received: received_outcome, received_error })
}

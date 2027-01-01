use std::io::{Read, Write};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::error::{NetError, NetErrorCode, NetResult, map_tls_io_error};
use super::identity::{sanitize_device_name, validate_device_id};

/// Protocol version spoken by this implementation.
pub const PROTOCOL_VERSION: u32 = 1;

/// Maximum payload length for a single length-prefixed frame (256 KiB).
pub const MAX_FRAME_LEN: usize = 256 * 1024;

/// Maximum assembled body length for control messages (64 KiB).
pub const MAX_CONTROL_MSG_LEN: usize = 64 * 1024;

/// Maximum assembled body length for a sync delta (128 MiB).
pub const MAX_DELTA_MSG_LEN: usize = 128 * 1024 * 1024;

/// Maximum assembled body length for pairing messages (4 KiB).
pub const MAX_PAIRING_MSG_LEN: usize = 4 * 1024;

/// Per-frame header inside the frame payload: 1-byte kind + 1-byte more-follows flag.
pub(crate) const FRAME_HEADER_LEN: usize = 2;
pub(crate) const FLAG_FINAL: u8 = 0;
pub(crate) const FLAG_MORE_FOLLOWS: u8 = 1;

// Wire message kinds.
pub(crate) const MSG_HELLO: u8 = 0x01;
pub(crate) const MSG_UNSUPPORTED: u8 = 0x02;
pub(crate) const MSG_ERROR: u8 = 0x03;

pub(crate) const MSG_PAIR_COMMIT: u8 = 0x10;
pub(crate) const MSG_PAIR_NONCE_A: u8 = 0x11;
pub(crate) const MSG_PAIR_NONCE_B: u8 = 0x12;
pub(crate) const MSG_PAIR_CONFIRM: u8 = 0x13;
pub(crate) const MSG_PAIR_DONE: u8 = 0x14;
pub(crate) const MSG_PAIR_SECRET: u8 = 0x15;

pub(crate) const MSG_SYNC_START: u8 = 0x20;
pub(crate) const MSG_SYNC_DELTA: u8 = 0x21;
pub(crate) const MSG_SYNC_APPLY_RESULT: u8 = 0x22;
pub(crate) const MSG_FILE_OPEN: u8 = 0x30;
pub(crate) const MSG_FILE_REPLY: u8 = 0x31;
pub(crate) const MSG_FILE_DATA: u8 = 0x32;

/// Configurable timeouts, throughput floors, and size limits.
#[derive(Debug, Clone)]
pub struct Limits {
    /// Maximum time spent establishing a single TCP connection (default: 3 s), capped by `handshake_and_hello`.
    pub connect_timeout: Duration,
    /// Overall deadline for TLS handshake + Hello exchange (default: 10 s).
    pub handshake_and_hello: Duration,
    /// Overall deadline for a single pairing session including user confirmation (default: 120 s).
    pub pairing_total: Duration,
    /// Duration the server pairing window stays open (default: 180 s / 3 min).
    pub pairing_window: Duration,
    /// Maximum failed pairing attempts before closing the window (default: 5).
    pub pairing_max_failures: u32,
    /// Grace period before enforcing minimum delta transfer throughput (default: 30 s).
    pub delta_grace_period: Duration,
    /// Minimum average delta throughput after the grace period in bytes/sec (default: 32 KiB/s).
    pub delta_min_bytes_per_sec: u64,
    /// Maximum wait for the peer to finish applying a delta (default: 300 s / 5 min).
    pub apply_wait: Duration,
    /// Maximum single frame payload bytes (default: 256 KiB).
    pub max_frame_bytes: usize,
    /// Maximum control message body bytes (default: 64 KiB).
    pub max_control_bytes: usize,
    /// Maximum delta body bytes (default: 128 MiB).
    pub max_delta_bytes: usize,
    /// Maximum pairing message body bytes (default: 4 KiB).
    pub max_pairing_bytes: usize,
    /// Short socket read/write poll slice for noticing cancellation and deadlines (default: 200 ms).
    pub io_poll_interval: Duration,
    /// Maximum time spent browsing mDNS (default: 3 s).
    pub mdns_browse_timeout: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            connect_timeout: Duration::from_secs(3),
            handshake_and_hello: Duration::from_secs(10),
            pairing_total: Duration::from_secs(120),
            pairing_window: Duration::from_secs(180),
            pairing_max_failures: 5,
            delta_grace_period: Duration::from_secs(30),
            delta_min_bytes_per_sec: 32 * 1024,
            apply_wait: Duration::from_secs(300),
            max_frame_bytes: MAX_FRAME_LEN,
            max_control_bytes: MAX_CONTROL_MSG_LEN,
            max_delta_bytes: MAX_DELTA_MSG_LEN,
            max_pairing_bytes: MAX_PAIRING_MSG_LEN,
            io_poll_interval: Duration::from_millis(200),
            mdns_browse_timeout: Duration::from_secs(3),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Intent {
    /// Both people compare a 6-digit code.
    Pair,
    /// The phone scanned the computer's QR code.
    Code,
    Sync,
    File,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct ClientHello {
    pub intent: Intent,
    #[serde(flatten)]
    pub hello: Hello,
}

/// First message exchanged in both directions on every connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hello {
    pub protocol: u32,
    pub device_id: String,
    pub name: String,
    pub platform: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listen_port: Option<u16>,
}

impl Hello {
    pub fn new(device_id: String, name: &str, platform: &str, listen_port: Option<u16>) -> Self {
        Self {
            protocol: PROTOCOL_VERSION,
            device_id,
            name: sanitize_device_name(name),
            platform: sanitize_device_name(platform),
            listen_port,
        }
    }

    /// Validates protocol version and `device_id`, and sanitizes display strings.
    pub fn validate_and_clean(mut self) -> NetResult<Self> {
        if self.protocol != PROTOCOL_VERSION {
            return Err(NetError::new(NetErrorCode::WrongVersion, "unsupported sync protocol version"));
        }
        if !validate_device_id(&self.device_id) {
            return Err(NetError::new(NetErrorCode::Protocol, "invalid peer device_id in hello"));
        }
        self.name = sanitize_device_name(&self.name);
        self.platform = sanitize_device_name(&self.platform);
        Ok(self)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct UnsupportedPayload {
    pub kind: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ErrorPayload {
    pub code: NetErrorCode,
}

/// A fully reassembled wire message (one kind byte plus raw body bytes).
#[derive(Debug, Clone)]
pub(crate) struct WireMessage {
    pub kind: u8,
    pub body: Vec<u8>,
}

/// Returns true if `kind` is one of the message kinds defined by protocol v1.
pub(crate) fn is_known_kind(kind: u8) -> bool {
    matches!(
        kind,
        MSG_HELLO
            | MSG_UNSUPPORTED
            | MSG_ERROR
            | MSG_PAIR_COMMIT
            | MSG_PAIR_NONCE_A
            | MSG_PAIR_NONCE_B
            | MSG_PAIR_CONFIRM
            | MSG_PAIR_DONE
            | MSG_PAIR_SECRET
            | MSG_SYNC_START
            | MSG_SYNC_DELTA
            | MSG_SYNC_APPLY_RESULT
            | MSG_FILE_OPEN
            | MSG_FILE_REPLY
            | MSG_FILE_DATA
    )
}

/// Returns true if `kind` belongs to the pairing protocol.
pub(crate) fn is_pairing_kind(kind: u8) -> bool {
    matches!(kind, MSG_PAIR_COMMIT | MSG_PAIR_NONCE_A | MSG_PAIR_NONCE_B | MSG_PAIR_CONFIRM | MSG_PAIR_DONE | MSG_PAIR_SECRET)
}

/// Only payload delivered to the application can extend a delta deadline.
#[derive(Clone, Copy)]
pub(crate) struct ReadBudget<'a> {
    limits: &'a Limits,
    pub deadline: Instant,
    delta_start: Option<Instant>,
    pairing: bool,
}

impl<'a> ReadBudget<'a> {
    pub fn control(limits: &'a Limits, deadline: Instant, pairing: bool) -> Self {
        Self { limits, deadline, delta_start: None, pairing }
    }

    pub fn delta(limits: &'a Limits) -> Self {
        let start = Instant::now();
        Self { limits, deadline: start + limits.delta_grace_period, delta_start: Some(start), pairing: false }
    }

    fn body_limit(&self, kind: u8) -> usize {
        if self.pairing || is_pairing_kind(kind) {
            self.limits.max_pairing_bytes
        } else if kind == MSG_SYNC_DELTA && self.delta_start.is_some() {
            self.limits.max_delta_bytes
        } else {
            self.limits.max_control_bytes
        }
    }

    pub(crate) fn progress_deadline(&self, payload: u64) -> Instant {
        let Some(start) = self.delta_start else { return self.deadline };
        let stall = Instant::now() + self.limits.delta_grace_period;
        let rate = self.limits.delta_min_bytes_per_sec;
        if rate == 0 {
            return stall;
        }
        let credit = Duration::from_nanos(payload.saturating_mul(1_000_000_000) / rate);
        (start + credit).max(self.deadline).min(stall)
    }
}

pub(crate) fn write_message_with_io(
    stream: &mut impl Write,
    kind: u8,
    body: &[u8],
    max_frame_bytes: usize,
    pairing: bool,
) -> NetResult<()> {
    let max_chunk = max_frame_bytes.saturating_sub(FRAME_HEADER_LEN);
    if max_chunk == 0 {
        return Err(NetError::new(NetErrorCode::Protocol, "invalid max frame size"));
    }
    let map_err = |e| map_tls_io_error(e, pairing);
    let mut rest = body;
    loop {
        let (chunk, tail) = rest
            .split_at_checked(rest.len().min(max_chunk))
            .ok_or_else(|| NetError::new(NetErrorCode::Protocol, "invalid frame bounds"))?;
        let len = u32::try_from(chunk.len().saturating_add(FRAME_HEADER_LEN))
            .map_err(|_| NetError::new(NetErrorCode::Protocol, "frame length exceeds u32"))?;
        let [a, b, c, d] = len.to_be_bytes();
        let more = if tail.is_empty() { FLAG_FINAL } else { FLAG_MORE_FOLLOWS };
        stream.write_all(&[a, b, c, d, kind, more]).map_err(map_err)?;
        stream.write_all(chunk).map_err(map_err)?;
        if tail.is_empty() {
            return stream.flush().map_err(map_err);
        }
        rest = tail;
    }
}

/// Grow the buffer only as bytes arrive. The first kind fixes the limit for all frames.
pub(crate) fn read_message_with_io<S: Read>(
    stream: &mut S,
    budget: ReadBudget<'_>,
    mut set_deadline: impl FnMut(&mut S, Instant),
) -> NetResult<WireMessage> {
    let map_err = |e| map_tls_io_error(e, budget.pairing);
    let mut expected = None;
    let mut body = Vec::new();
    let mut scratch = [0u8; 16 * 1024];
    set_deadline(stream, budget.deadline);
    loop {
        let mut len_buf = [0; 4];
        stream.read_exact(&mut len_buf).map_err(map_err)?;
        let len = u32::from_be_bytes(len_buf) as usize;
        if len < FRAME_HEADER_LEN || len > budget.limits.max_frame_bytes {
            return Err(NetError::new(NetErrorCode::Protocol, "frame length outside allowed bounds"));
        }
        let mut header = [0; FRAME_HEADER_LEN];
        stream.read_exact(&mut header).map_err(map_err)?;
        let [kind, more] = header;
        if more != FLAG_FINAL && more != FLAG_MORE_FOLLOWS {
            return Err(NetError::new(NetErrorCode::Protocol, "invalid frame continuation marker"));
        }
        if kind != *expected.get_or_insert(kind) {
            return Err(NetError::new(NetErrorCode::Protocol, "mismatched kind across multi-frame message"));
        }
        let mut remaining = len.saturating_sub(FRAME_HEADER_LEN);
        if more == FLAG_MORE_FOLLOWS && remaining == 0 {
            return Err(NetError::new(NetErrorCode::Protocol, "non-final frame with empty body"));
        }
        if body.len().saturating_add(remaining) > budget.body_limit(kind) {
            return Err(NetError::new(NetErrorCode::Protocol, "message exceeds maximum allowed size"));
        }
        while remaining > 0 {
            let count = remaining.min(scratch.len());
            let buf = scratch.get_mut(..count).ok_or_else(|| NetError::new(NetErrorCode::Protocol, "invalid frame bounds"))?;
            let n = stream.read(buf).map_err(map_err)?;
            if n == 0 {
                return Err(NetError::new(NetErrorCode::Unreachable, "connection closed mid-frame"));
            }
            let bytes = buf.get(..n).ok_or_else(|| NetError::new(NetErrorCode::Protocol, "invalid read size"))?;
            body.extend_from_slice(bytes);
            remaining = remaining.saturating_sub(n);
            if kind == MSG_SYNC_DELTA && budget.delta_start.is_some() {
                set_deadline(stream, budget.progress_deadline(body.len() as u64));
            }
        }
        if more == FLAG_FINAL {
            return Ok(WireMessage { kind, body });
        }
    }
}

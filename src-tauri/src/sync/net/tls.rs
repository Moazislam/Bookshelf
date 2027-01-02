use std::io::{self, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream};
use std::ops::{Deref, DerefMut};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{ClientConfig, ClientConnection, Resumption};
use rustls::crypto::{CryptoProvider, WebPkiSupportedAlgorithms};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::server::{NoServerSessionStorage, ParsedCertificate, ServerConfig, ServerConnection};
use rustls::{CertificateError, ConnectionCommon, DigitallySignedStruct, DistinguishedName, SideData, SignatureScheme, StreamOwned};
use serde::Serialize;

use super::error::{NetError, NetErrorCode, NetResult, is_retryable_timeout, map_rustls_error, map_tls_io_error};
use super::frame::{
    ClientHello, ErrorPayload, Hello, Intent, Limits, MSG_ERROR, MSG_HELLO, MSG_SYNC_DELTA, MSG_UNSUPPORTED, ReadBudget,
    UnsupportedPayload, WireMessage, is_known_kind, read_message_with_io, write_message_with_io,
};
use super::identity::{Identity, encode_hex, sha256_bytes, sha256_fingerprint};
use super::pairing::PairingGate;
use super::peers::{PeerRecord, PeerStore};
use super::service::ConnGuard;

/// Returns the explicit `ring`-backed `CryptoProvider` (never installs or reads a process default).
#[allow(deprecated)]
pub(crate) fn ring_provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// Fills `buf` with cryptographically secure random bytes from the `ring` provider.
pub(crate) fn fill_random(buf: &mut [u8]) -> NetResult<()> {
    ring_provider().secure_random.fill(buf).map_err(|_| NetError::new(NetErrorCode::Protocol, "cryptographic random generator failed"))
}

/// Constant-time byte-slice comparison for fingerprints and commitments.
pub(crate) fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Server-side client certificate verifier:
/// - Paired fingerprints in `PeerStore` are accepted.
/// - Unknown fingerprints are accepted ONLY while the pairing window is open.
/// - Client certificate is always mandatory and handshake signatures are cryptographically verified.
#[derive(Debug)]
struct SyncClientCertVerifier {
    peers: Arc<PeerStore>,
    pairing_gate: Arc<PairingGate>,
    supported_algs: WebPkiSupportedAlgorithms,
}

impl ClientCertVerifier for SyncClientCertVerifier {
    fn offer_client_auth(&self) -> bool {
        true
    }

    fn client_auth_mandatory(&self) -> bool {
        true
    }

    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        // Empty hints ask the client to always present its self-signed certificate.
        &[]
    }

    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        let _ = ParsedCertificate::try_from(end_entity)?;
        let fp = sha256_fingerprint(end_entity.as_ref());

        if self.peers.find_by_fingerprint(&fp).is_some() || self.pairing_gate.is_open() {
            Ok(ClientCertVerified::assertion())
        } else {
            Err(rustls::Error::InvalidCertificate(CertificateError::UnknownIssuer))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.supported_algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.supported_algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.supported_algs.supported_schemes()
    }
}

/// Client verifier for paired sync connections: accepts ONLY one pinned server fingerprint.
#[derive(Debug)]
struct PinnedServerCertVerifier {
    expected_fingerprint: String,
    supported_algs: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for PinnedServerCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let _ = ParsedCertificate::try_from(end_entity)?;
        let fp = sha256_fingerprint(end_entity.as_ref());
        if ct_eq(fp.as_bytes(), self.expected_fingerprint.as_bytes()) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(rustls::Error::InvalidCertificate(CertificateError::UnknownIssuer))
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.supported_algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.supported_algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.supported_algs.supported_schemes()
    }
}

/// Client verifier exclusively for pairing: accepts any valid X.509 cert because the
/// fingerprint is authenticated by the out-of-band numeric comparison code.
#[derive(Debug)]
struct PairingServerCertVerifier {
    supported_algs: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for PairingServerCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let _ = ParsedCertificate::try_from(end_entity)?;
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.supported_algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.supported_algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.supported_algs.supported_schemes()
    }
}

/// Builds a TLS 1.3-only `ServerConfig` with mutual auth, explicit `ring` provider, and no resumption.
pub(crate) fn build_server_config(
    identity: &Identity,
    peers: Arc<PeerStore>,
    pairing_gate: Arc<PairingGate>,
) -> NetResult<Arc<ServerConfig>> {
    let provider = ring_provider();
    let verifier = Arc::new(SyncClientCertVerifier { peers, pairing_gate, supported_algs: provider.signature_verification_algorithms });

    let mut config = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| NetError::new(NetErrorCode::Protocol, "failed to configure TLS 1.3 server"))?
        .with_client_cert_verifier(verifier)
        .with_single_cert(vec![identity.cert_der().clone()], identity.key_der())
        .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to configure server certificate"))?;

    // Disable resumption completely so an unpaired device can never bypass certificate verification.
    config.send_tls13_tickets = 0;
    config.max_tls13_tickets = 0;
    config.session_storage = Arc::new(NoServerSessionStorage {});

    Ok(Arc::new(config))
}

/// Builds a TLS 1.3-only `ClientConfig` pinned to a single expected peer fingerprint, no resumption.
pub(crate) fn build_pinned_client_config(identity: &Identity, expected_fingerprint: &str) -> NetResult<Arc<ClientConfig>> {
    let provider = ring_provider();
    let verifier = Arc::new(PinnedServerCertVerifier {
        expected_fingerprint: expected_fingerprint.to_string(),
        supported_algs: provider.signature_verification_algorithms,
    });

    let mut config = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| NetError::new(NetErrorCode::Protocol, "failed to configure TLS 1.3 client"))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(vec![identity.cert_der().clone()], identity.key_der())
        .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to configure client certificate"))?;

    config.resumption = Resumption::disabled();
    Ok(Arc::new(config))
}

/// Private helper: only `connect_pairing` may construct a pairing client config.
fn build_pairing_client_config(identity: &Identity) -> NetResult<Arc<ClientConfig>> {
    let provider = ring_provider();
    let verifier = Arc::new(PairingServerCertVerifier { supported_algs: provider.signature_verification_algorithms });

    let mut config = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| NetError::new(NetErrorCode::Protocol, "failed to configure TLS 1.3 pairing client"))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(vec![identity.cert_der().clone()], identity.key_der())
        .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to configure pairing client certificate"))?;

    config.resumption = Resumption::disabled();
    Ok(Arc::new(config))
}

/// Result of polling the peer socket without discarding partial TLS records.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PeerPoll {
    Readable,
    Pending,
    Closed,
}

/// rustls may perform many reads for one record. Enforce the budget at the
/// actual socket, including while it is assembling an incomplete record.
struct DeadlineSocket {
    tcp: TcpStream,
    cancel: Arc<AtomicBool>,
    deadline: Instant,
}

impl DeadlineSocket {
    fn check(&self) -> io::Result<()> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        if Instant::now() >= self.deadline {
            return Err(io::ErrorKind::TimedOut.into());
        }
        Ok(())
    }

    fn poll<T>(&mut self, mut action: impl FnMut(&mut TcpStream) -> io::Result<T>) -> io::Result<T> {
        loop {
            self.check()?;
            match action(&mut self.tcp) {
                Err(e) if is_retryable_timeout(&e) => continue,
                result => return result,
            }
        }
    }
}

impl Read for DeadlineSocket {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.poll(|tcp| tcp.read(buf))
    }
}

impl Write for DeadlineSocket {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.poll(|tcp| tcp.write(buf))
    }

    fn flush(&mut self) -> io::Result<()> {
        self.poll(Write::flush)
    }
}

struct TlsTransport<C> {
    stream: StreamOwned<C, DeadlineSocket>,
    is_pairing: bool,
    limits: Limits,
}

impl<C, S> TlsTransport<C>
where
    C: DerefMut + Deref<Target = ConnectionCommon<S>>,
    S: SideData,
{
    fn handshake(conn: C, tcp: TcpStream, cancel: Arc<AtomicBool>, is_pairing: bool, limits: Limits, deadline: Instant) -> NetResult<Self> {
        let _ = tcp.set_nodelay(true);
        let poll = limits.io_poll_interval.clamp(Duration::from_millis(1), Duration::from_millis(200));
        // Accepted sockets inherit the listener's nonblocking mode on Windows.
        tcp.set_nonblocking(false)
            .and_then(|_| tcp.set_read_timeout(Some(poll)))
            .and_then(|_| tcp.set_write_timeout(Some(poll)))
            .map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to set socket timeouts"))?;
        let mut stream = StreamOwned::new(conn, DeadlineSocket { tcp, cancel, deadline });
        // Alerts before authentication can come from any host at a stale address.
        while stream.conn.is_handshaking() {
            stream
                .conn
                .complete_io(&mut stream.sock)
                .map_err(|_| NetError::new(NetErrorCode::Unreachable, "TLS handshake did not complete"))?;
        }
        Ok(Self { stream, is_pairing, limits })
    }

    pub(crate) fn peer_leaf_cert_der(&self) -> NetResult<Vec<u8>> {
        let Some(certs) = self.stream.conn.peer_certificates() else {
            return Err(NetError::new(NetErrorCode::Protocol, "peer presented no certificate"));
        };
        let Some(leaf) = certs.first() else {
            return Err(NetError::new(NetErrorCode::Protocol, "peer certificate chain is empty"));
        };
        Ok(leaf.as_ref().to_vec())
    }

    fn is_cancelled(&self) -> bool {
        self.stream.sock.cancel.load(Ordering::Acquire)
    }

    fn write_message(&mut self, kind: u8, body: &[u8], deadline: Instant) -> NetResult<()> {
        self.stream.sock.deadline = deadline;
        write_message_with_io(&mut self.stream, kind, body, self.limits.max_frame_bytes, self.is_pairing)
    }

    pub(crate) fn write_json<T: Serialize>(&mut self, kind: u8, value: &T, deadline: Instant) -> NetResult<Vec<u8>> {
        let bytes = serde_json::to_vec(value).map_err(|_| NetError::new(NetErrorCode::Protocol, "failed to encode control message"))?;
        self.write_message(kind, &bytes, deadline)?;
        Ok(bytes)
    }

    pub(crate) fn send_error_best_effort(&mut self, code: NetErrorCode) {
        let deadline = Instant::now() + Duration::from_secs(2);
        let _ = self.write_json(MSG_ERROR, &ErrorPayload { code }, deadline);
    }

    fn read_control(&mut self, deadline: Instant, reply_unsupported: bool) -> NetResult<WireMessage> {
        let limits = self.limits.clone();
        self.read_message(ReadBudget::control(&limits, deadline, self.is_pairing), reply_unsupported)
    }

    fn read_message(&mut self, budget: ReadBudget<'_>, reply_unsupported: bool) -> NetResult<WireMessage> {
        loop {
            let msg = read_message_with_io(&mut self.stream, budget, |s, deadline| s.sock.deadline = deadline)?;
            if msg.kind == MSG_ERROR {
                let payload: ErrorPayload = serde_json::from_slice(&msg.body)
                    .map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed error message from peer"))?;
                return Err(NetError::new(payload.code, "remote peer reported error"));
            }

            if !is_known_kind(msg.kind) {
                if reply_unsupported {
                    let reply_deadline = budget.deadline;
                    self.write_json(MSG_UNSUPPORTED, &UnsupportedPayload { kind: msg.kind }, reply_deadline)?;
                    continue;
                }
                return Err(NetError::new(NetErrorCode::Protocol, "unexpected unknown message kind"));
            }

            return Ok(msg);
        }
    }

    /// Checks whether plaintext from the peer is ready or the peer closed/alerted,
    /// without consuming or discarding any framing bytes.
    pub(crate) fn poll_peer(&mut self, timeout: Duration) -> NetResult<PeerPoll> {
        if self.is_cancelled() {
            return Err(NetError::new(NetErrorCode::PairingClosed, "pairing canceled"));
        }

        let state = self.stream.conn.process_new_packets().map_err(|e| map_rustls_error(&e, self.is_pairing))?;
        if state.plaintext_bytes_to_read() > 0 {
            return Ok(PeerPoll::Readable);
        }
        if state.peer_has_closed() {
            return Ok(PeerPoll::Closed);
        }

        self.stream.sock.deadline = Instant::now() + timeout;
        match self.stream.conn.read_tls(&mut self.stream.sock) {
            Ok(0) => Ok(PeerPoll::Closed),
            Ok(_) => {
                let next_state = self.stream.conn.process_new_packets().map_err(|e| map_rustls_error(&e, self.is_pairing))?;
                if next_state.plaintext_bytes_to_read() > 0 {
                    Ok(PeerPoll::Readable)
                } else if next_state.peer_has_closed() {
                    Ok(PeerPoll::Closed)
                } else {
                    Ok(PeerPoll::Pending)
                }
            }
            Err(err) if is_retryable_timeout(&err) => Ok(PeerPoll::Pending),
            Err(err) => Err(map_tls_io_error(err, self.is_pairing)),
        }
    }

    #[cfg(test)]
    pub(crate) fn write_raw_tls_bytes(&mut self, raw: &[u8]) -> std::io::Result<()> {
        self.stream.write_all(raw)?;
        self.stream.flush()
    }

    pub(crate) fn close_gracefully(&mut self) {
        self.stream.conn.send_close_notify();
        self.stream.sock.deadline = Instant::now() + Duration::from_millis(200);
        let _ = self.stream.flush();
        // Confirms can cross in flight. Dropping a socket with the other
        // Confirm unread can reset it on Windows and erase our rejection.
        // Keep the read half open through the same short shutdown deadline.
        if self.stream.sock.tcp.shutdown(Shutdown::Write).is_ok() {
            let mut discard = [0; 1024];
            while let Ok(1..) = self.stream.sock.read(&mut discard) {}
        }
    }
}

/// Connection restricted by type to the pairing protocol.
///
/// Has no sync methods and cannot be converted into a `SyncConnection`.
pub(crate) struct PairingConnection<C> {
    transport: TlsTransport<C>,
    local_fp: [u8; 32],
    peer_fp: [u8; 32],
    peer_fp_hex: String,
}

impl<C, S> PairingConnection<C>
where
    C: DerefMut + Deref<Target = ConnectionCommon<S>>,
    S: SideData,
{
    pub(crate) fn local_fp(&self) -> &[u8; 32] {
        &self.local_fp
    }

    pub(crate) fn peer_fp(&self) -> &[u8; 32] {
        &self.peer_fp
    }

    pub(crate) fn peer_fp_hex(&self) -> &str {
        &self.peer_fp_hex
    }

    pub(crate) fn limits(&self) -> &Limits {
        &self.transport.limits
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.transport.is_cancelled()
    }

    #[cfg(test)]
    pub(crate) fn write_raw_message(&mut self, kind: u8, body: &[u8], deadline: Instant) -> NetResult<()> {
        self.transport.write_message(kind, body, deadline)
    }

    pub(crate) fn write_hello(&mut self, intent: Intent, hello: &Hello, deadline: Instant) -> NetResult<Vec<u8>> {
        self.transport.write_json(MSG_HELLO, &ClientHello { intent, hello: hello.clone() }, deadline)
    }

    pub(crate) fn read_hello(&mut self, deadline: Instant) -> NetResult<(Hello, Vec<u8>)> {
        let msg = self.transport.read_control(deadline, true)?;
        if msg.kind != MSG_HELLO {
            self.transport.send_error_best_effort(NetErrorCode::Protocol);
            return Err(NetError::new(NetErrorCode::Protocol, "expected hello on pairing connection"));
        }
        let hello: Hello =
            serde_json::from_slice(&msg.body).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed hello payload"))?;
        match hello.validate_and_clean() {
            Ok(cleaned) => Ok((cleaned, msg.body)),
            Err(err) => {
                self.transport.send_error_best_effort(err.code);
                Err(err)
            }
        }
    }

    pub(crate) fn write_pairing_json<T: Serialize>(&mut self, kind: u8, value: &T, deadline: Instant) -> NetResult<()> {
        let _ = self.transport.write_json(kind, value, deadline)?;
        Ok(())
    }

    pub(crate) fn read_pairing_message(&mut self, expected_kind: u8, deadline: Instant) -> NetResult<Vec<u8>> {
        let msg = self.transport.read_control(deadline, true)?;
        if msg.kind != expected_kind {
            self.transport.send_error_best_effort(NetErrorCode::Protocol);
            return Err(NetError::new(NetErrorCode::Protocol, "unexpected message kind during pairing"));
        }
        Ok(msg.body)
    }

    pub(crate) fn poll_peer(&mut self, timeout: Duration) -> NetResult<PeerPoll> {
        self.transport.poll_peer(timeout)
    }

    pub(crate) fn send_error_best_effort(&mut self, code: NetErrorCode) {
        self.transport.send_error_best_effort(code);
    }

    pub(crate) fn close_gracefully(&mut self) {
        self.transport.close_gracefully();
    }
}

/// Connection restricted by type to paired peers for sync operations.
///
/// Can only be created after verifying the peer's fingerprint against `PeerStore` (server)
/// or against a single pinned peer fingerprint (client).
pub(crate) struct SyncConnection<C> {
    transport: TlsTransport<C>,
    peer: PeerRecord,
}

impl<C, S> SyncConnection<C>
where
    C: DerefMut + Deref<Target = ConnectionCommon<S>>,
    S: SideData,
{
    pub(crate) fn peer(&self) -> &PeerRecord {
        &self.peer
    }

    pub(crate) fn limits(&self) -> &Limits {
        &self.transport.limits
    }

    pub(crate) fn write_hello(&mut self, hello: &Hello, deadline: Instant) -> NetResult<()> {
        self.transport.write_json(MSG_HELLO, &ClientHello { intent: Intent::Sync, hello: hello.clone() }, deadline)?;
        Ok(())
    }

    pub(crate) fn read_hello(&mut self, deadline: Instant) -> NetResult<Hello> {
        let msg = self.transport.read_control(deadline, true)?;
        if msg.kind != MSG_HELLO {
            self.transport.send_error_best_effort(NetErrorCode::Protocol);
            return Err(NetError::new(NetErrorCode::Protocol, "expected hello message"));
        }
        let hello: Hello =
            serde_json::from_slice(&msg.body).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed hello payload"))?;
        match hello.validate_and_clean() {
            Ok(cleaned) => {
                if cleaned.device_id != self.peer.device_id {
                    self.transport.send_error_best_effort(NetErrorCode::NotPaired);
                    return Err(NetError::new(NetErrorCode::NotPaired, "peer device_id did not match paired record"));
                }
                Ok(cleaned)
            }
            Err(err) => {
                self.transport.send_error_best_effort(err.code);
                Err(err)
            }
        }
    }

    pub(crate) fn write_control_json<T: Serialize>(&mut self, kind: u8, value: &T, deadline: Instant) -> NetResult<()> {
        let _ = self.transport.write_json(kind, value, deadline)?;
        Ok(())
    }

    pub(crate) fn read_control_message(&mut self, expected_kind: u8, deadline: Instant) -> NetResult<Vec<u8>> {
        let msg = self.transport.read_control(deadline, true)?;
        if msg.kind != expected_kind {
            self.transport.send_error_best_effort(NetErrorCode::Protocol);
            return Err(NetError::new(NetErrorCode::Protocol, "unexpected sync control message kind"));
        }
        Ok(msg.body)
    }

    pub(crate) fn write_delta(&mut self, delta: &[u8]) -> NetResult<()> {
        if delta.len() > self.transport.limits.max_delta_bytes {
            return Err(NetError::new(NetErrorCode::Protocol, "outgoing delta exceeds size limit"));
        }
        // Compute a generous send deadline consistent with the minimum throughput floor.
        let min_rate = self.transport.limits.delta_min_bytes_per_sec.max(1);
        let transfer_secs = (delta.len() as u64).saturating_div(min_rate).saturating_add(1);
        let deadline = Instant::now() + self.transport.limits.delta_grace_period + Duration::from_secs(transfer_secs);
        self.transport.write_message(MSG_SYNC_DELTA, delta, deadline)
    }

    pub(crate) fn read_delta(&mut self) -> NetResult<Vec<u8>> {
        let limits = self.transport.limits.clone();
        let msg = self.transport.read_message(ReadBudget::delta(&limits), true)?;
        if msg.kind != MSG_SYNC_DELTA {
            self.transport.send_error_best_effort(NetErrorCode::Protocol);
            return Err(NetError::new(NetErrorCode::Protocol, "expected delta message"));
        }
        Ok(msg.body)
    }

    pub(crate) fn send_error_best_effort(&mut self, code: NetErrorCode) {
        self.transport.send_error_best_effort(code);
    }

    pub(crate) fn write_raw_message(&mut self, kind: u8, body: &[u8], deadline: Instant) -> NetResult<()> {
        self.transport.write_message(kind, body, deadline)
    }

    #[cfg(test)]
    pub(crate) fn read_any_message(&mut self, deadline: Instant) -> NetResult<WireMessage> {
        self.transport.read_control(deadline, false)
    }

    #[cfg(test)]
    pub(crate) fn write_raw_tls_bytes(&mut self, raw: &[u8]) -> std::io::Result<()> {
        self.transport.write_raw_tls_bytes(raw)
    }

    pub(crate) fn close_gracefully(&mut self) {
        self.transport.close_gracefully();
    }
}

pub(crate) struct PairingHellos {
    pub intent: Intent,
    pub client: Hello,
    pub client_raw: Vec<u8>,
    pub server_raw: Vec<u8>,
}

pub(crate) enum AcceptedConnection {
    Sync(SyncConnection<ServerConnection>, Hello),
    File(SyncConnection<ServerConnection>),
    Pair(PairingConnection<ServerConnection>, PairingHellos),
}

/// Send the server Hello first so TLS 1.3 certificate alerts surface before
/// clients write. Only a validated client Hello can select a protocol.
pub(crate) fn accept_connection(
    tcp: TcpStream,
    server_config: Arc<ServerConfig>,
    identity: &Identity,
    peers: &PeerStore,
    local: &Hello,
    limits: Limits,
    op: &ConnGuard,
) -> NetResult<AcceptedConnection> {
    let deadline = Instant::now() + limits.handshake_and_hello;
    let conn =
        ServerConnection::new(server_config).map_err(|_| NetError::new(NetErrorCode::Protocol, "failed to create TLS server session"))?;
    let mut transport = TlsTransport::handshake(conn, tcp, op.cancel_flag(), false, limits, deadline)?;
    let der = transport.peer_leaf_cert_der()?;
    let fp = sha256_fingerprint(&der);
    op.identify(None, &fp);
    let server_raw = transport.write_json(MSG_HELLO, local, deadline)?;
    let msg = transport.read_control(deadline, true)?;
    let parsed = parse_client_hello(&msg, &transport.limits);
    let (intent, hello) = match parsed {
        Ok(pair) => pair,
        Err(e) => {
            transport.send_error_best_effort(e.code);
            transport.close_gracefully();
            return Err(e);
        }
    };
    op.identify(Some(&hello.device_id), &fp);
    match intent {
        Intent::Pair | Intent::Code => {
            transport.is_pairing = true;
            let conn =
                PairingConnection { transport, local_fp: identity.fingerprint_bytes(), peer_fp: sha256_bytes(&der), peer_fp_hex: fp };
            Ok(AcceptedConnection::Pair(conn, PairingHellos { intent, client: hello, client_raw: msg.body, server_raw }))
        }
        Intent::Sync | Intent::File => {
            let Some(peer) = peers.find_by_fingerprint(&fp).filter(|p| p.device_id == hello.device_id) else {
                transport.send_error_best_effort(NetErrorCode::NotPaired);
                transport.close_gracefully();
                return Err(NetError::new(NetErrorCode::NotPaired, "client identity is not paired"));
            };
            op.proven();
            let conn = SyncConnection { transport, peer };
            if matches!(intent, Intent::File) { Ok(AcceptedConnection::File(conn)) } else { Ok(AcceptedConnection::Sync(conn, hello)) }
        }
    }
}

fn parse_client_hello(msg: &WireMessage, limits: &Limits) -> NetResult<(Intent, Hello)> {
    if msg.kind != MSG_HELLO {
        return Err(NetError::new(NetErrorCode::Protocol, "expected client hello"));
    }
    let client: ClientHello =
        serde_json::from_slice(&msg.body).map_err(|_| NetError::new(NetErrorCode::Protocol, "malformed client hello"))?;
    if matches!(client.intent, Intent::Pair | Intent::Code) && msg.body.len() > limits.max_pairing_bytes {
        return Err(NetError::new(NetErrorCode::Protocol, "pairing hello too large"));
    }
    Ok((client.intent, client.hello.validate_and_clean()?))
}

pub(crate) fn connect_pairing(
    addr: SocketAddr,
    identity: &Identity,
    limits: Limits,
    op: &ConnGuard,
    deadline: Instant,
    scanned: Option<&[u8; 32]>,
) -> NetResult<PairingConnection<ClientConnection>> {
    // A scanned code already proves which computer this is, so accept no other.
    let config = match scanned {
        Some(fingerprint) => build_pinned_client_config(identity, &encode_hex(fingerprint))?,
        None => build_pairing_client_config(identity)?,
    };
    let transport = connect_client(addr, config, limits, op, deadline, true)?;
    let der = transport.peer_leaf_cert_der()?;
    let peer_fp_hex = sha256_fingerprint(&der);
    op.identify(None, &peer_fp_hex);
    Ok(PairingConnection { transport, local_fp: identity.fingerprint_bytes(), peer_fp: sha256_bytes(&der), peer_fp_hex })
}

pub(crate) fn connect_sync(
    addr: SocketAddr,
    identity: &Identity,
    peer: PeerRecord,
    limits: Limits,
    op: &ConnGuard,
    deadline: Instant,
) -> NetResult<SyncConnection<ClientConnection>> {
    let config = build_pinned_client_config(identity, &peer.fingerprint)?;
    let transport = connect_client(addr, config, limits, op, deadline, false)?;
    Ok(SyncConnection { transport, peer })
}

fn connect_client(
    addr: SocketAddr,
    config: Arc<ClientConfig>,
    limits: Limits,
    op: &ConnGuard,
    deadline: Instant,
    pairing: bool,
) -> NetResult<TlsTransport<ClientConnection>> {
    let tcp = connect_tcp(addr, limits.connect_timeout, deadline, op)?;
    let server_name =
        ServerName::try_from("bookshelf.local").map_err(|_| NetError::new(NetErrorCode::Protocol, "invalid static server name"))?;
    let conn =
        ClientConnection::new(config, server_name).map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to create TLS client"))?;
    TlsTransport::handshake(conn, tcp, op.cancel_flag(), pairing, limits, deadline)
}

fn connect_tcp(addr: SocketAddr, connect_timeout: Duration, deadline: Instant, op: &ConnGuard) -> NetResult<TcpStream> {
    let until = deadline.min(Instant::now() + connect_timeout);
    loop {
        op.check()?;
        let remaining = until.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(NetError::new(NetErrorCode::Unreachable, "TCP connect timed out"));
        }
        // std exposes no socket until connect_timeout returns. Bound each wait
        // so cancellation also works while the address is unresponsive.
        match TcpStream::connect_timeout(&addr, remaining.min(Duration::from_millis(500))) {
            Ok(tcp) => {
                op.attach(&tcp)?;
                return Ok(tcp);
            }
            Err(e) if is_retryable_timeout(&e) => continue,
            Err(_) => return Err(NetError::new(NetErrorCode::Unreachable, "could not establish TCP connection")),
        }
    }
}

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::ParsedCertificate;
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{
    ClientConfig, ClientConnection, DigitallySignedStruct, DistinguishedName, HandshakeKind, ServerConfig, ServerConnection,
    SignatureScheme, StreamOwned,
};
use tempfile::TempDir;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

use super::discovery::{DEFAULT_PORT, addresses_for, is_allowed_peer_ip, parse_typed_address, resolve_typed_address};
use super::error::NetErrorCode;
use super::frame::{
    ErrorPayload, FLAG_FINAL, FLAG_MORE_FOLLOWS, Hello, Intent, Limits, MSG_ERROR, MSG_HELLO, MSG_PAIR_COMMIT, MSG_PAIR_CONFIRM,
    MSG_PAIR_NONCE_A, MSG_PAIR_NONCE_B, MSG_SYNC_APPLY_RESULT, MSG_SYNC_DELTA, MSG_SYNC_START, MSG_UNSUPPORTED, PROTOCOL_VERSION,
    ReadBudget, UnsupportedPayload, read_message_with_io, write_message_with_io,
};
use super::identity::{Identity, encode_hex, sanitize_device_name, sha256_bytes, validate_device_id};
use super::invite::{Invite, Secret};
use super::pairing::{Decision, PairCommitMsg, PairNonceMsg, PairRequest, PairingGate, PairingUi, PeerInfo, compute_commit};
use super::peers::{PeerRecord, PeerStore};
use super::service::{ConnGuard, SyncService, SyncServiceConfig};
use super::session::{ApplyOutcome, Cursor, DirectionOutcome, SyncEngine};
use super::tls::{connect_pairing, connect_sync, ring_provider};

fn test_limits() -> Limits {
    Limits {
        handshake_and_hello: Duration::from_secs(3),
        pairing_total: Duration::from_secs(6),
        pairing_window: Duration::from_secs(10),
        pairing_max_failures: 5,
        delta_grace_period: Duration::from_secs(2),
        delta_min_bytes_per_sec: 32 * 1024,
        apply_wait: Duration::from_secs(5),
        io_poll_interval: Duration::from_millis(50),
        mdns_browse_timeout: Duration::from_millis(100),
        ..Limits::default()
    }
}

struct RecordingUi {
    decision: Mutex<Option<Decision>>,
    cvar: Condvar,
    shown: Mutex<Vec<(PeerInfo, String)>>,
    code_ready: Condvar,
}

impl RecordingUi {
    fn fixed(decision: Decision) -> Arc<Self> {
        Arc::new(Self {
            decision: Mutex::new(Some(decision)),
            cvar: Condvar::new(),
            shown: Mutex::new(Vec::new()),
            code_ready: Condvar::new(),
        })
    }

    fn deferred() -> Arc<Self> {
        Arc::new(Self { decision: Mutex::new(None), cvar: Condvar::new(), shown: Mutex::new(Vec::new()), code_ready: Condvar::new() })
    }

    fn last_code(&self) -> Option<String> {
        self.shown.lock().unwrap().last().map(|(_, code)| code.clone())
    }

    fn wait_for_code(&self, timeout: Duration) -> Option<String> {
        let deadline = Instant::now() + timeout;
        let mut guard = self.shown.lock().unwrap();
        while guard.is_empty() {
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            let (g, _) = self.code_ready.wait_timeout(guard, deadline - now).unwrap();
            guard = g;
        }
        guard.last().map(|(_, code)| code.clone())
    }
}

impl PairingUi for RecordingUi {
    fn show_code(&self, _attempt_id: u64, peer: &PeerInfo, code: &str) {
        let mut guard = self.shown.lock().unwrap();
        guard.push((peer.clone(), code.to_string()));
        self.code_ready.notify_all();
    }

    fn wait_for_decision(&self, _attempt_id: u64, deadline: Instant) -> Decision {
        let mut guard = self.decision.lock().unwrap();
        loop {
            if let Some(d) = *guard {
                return d;
            }
            let now = Instant::now();
            if now >= deadline {
                return Decision::Timeout;
            }
            let (g, _) = self.cvar.wait_timeout(guard, deadline - now).unwrap();
            guard = g;
        }
    }
}

#[derive(Default)]
struct MockEngineState {
    cursors: HashMap<String, Option<Cursor>>,
    export_delta: Vec<u8>,
    seen_since: Vec<Option<Cursor>>,
    applied: Vec<(String, Vec<u8>)>,
    events: Vec<&'static str>,
    apply_behavior: ApplyBehavior,
    cursor_error: Option<String>,
    export_error: Option<String>,
}

#[derive(Clone, Default)]
enum ApplyBehavior {
    #[default]
    Changed,
    Unchanged,
    NeedsConfirmation(u64),
    Fail(String),
}

struct MockSyncEngine {
    state: Mutex<MockEngineState>,
    apply_gate: Option<Arc<(Mutex<bool>, Condvar)>>,
    apply_entered: Option<Arc<(Mutex<bool>, Condvar)>>,
}

impl MockSyncEngine {
    fn new(export_delta: Vec<u8>) -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(MockEngineState { export_delta, ..Default::default() }), apply_gate: None, apply_entered: None })
    }

    fn with_behavior(export_delta: Vec<u8>, behavior: ApplyBehavior) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(MockEngineState { export_delta, apply_behavior: behavior, ..Default::default() }),
            apply_gate: None,
            apply_entered: None,
        })
    }

    fn with_blocking_apply(export_delta: Vec<u8>, entered: Arc<(Mutex<bool>, Condvar)>, gate: Arc<(Mutex<bool>, Condvar)>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(MockEngineState { export_delta, ..Default::default() }),
            apply_gate: Some(gate),
            apply_entered: Some(entered),
        })
    }

    fn set_cursor(&self, peer_id: &str, cursor: Option<Cursor>) {
        self.state.lock().unwrap().cursors.insert(peer_id.to_string(), cursor);
    }

    fn set_cursor_error(&self, msg: Option<String>) {
        self.state.lock().unwrap().cursor_error = msg;
    }

    fn set_export_error(&self, msg: Option<String>) {
        self.state.lock().unwrap().export_error = msg;
    }

    fn applied_count(&self) -> usize {
        self.state.lock().unwrap().applied.len()
    }

    fn events(&self) -> Vec<&'static str> {
        self.state.lock().unwrap().events.clone()
    }
}

impl SyncEngine for MockSyncEngine {
    fn cursor(&self, peer_device_id: &str) -> AppResult<Option<Cursor>> {
        let mut st = self.state.lock().unwrap();
        st.events.push("cursor");
        if let Some(msg) = &st.cursor_error {
            return Err(AppError::Other(msg.clone()));
        }
        Ok(st.cursors.get(peer_device_id).cloned().flatten())
    }

    fn export(&self, since: Option<&Cursor>) -> AppResult<Vec<u8>> {
        let mut st = self.state.lock().unwrap();
        st.events.push("export");
        st.seen_since.push(since.cloned());
        if let Some(msg) = &st.export_error {
            return Err(AppError::Other(msg.clone()));
        }
        Ok(st.export_delta.clone())
    }

    fn apply(&self, peer_device_id: &str, delta: &[u8]) -> AppResult<ApplyOutcome> {
        if let Some(entered) = &self.apply_entered {
            let (lock, cvar) = &**entered;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }
        if let Some(gate) = &self.apply_gate {
            let (lock, cvar) = &**gate;
            let mut released = lock.lock().unwrap();
            while !*released {
                let (g, _) = cvar.wait_timeout(released, Duration::from_secs(5)).unwrap();
                released = g;
                if !*released {
                    break;
                }
            }
        }
        let mut st = self.state.lock().unwrap();
        st.events.push("apply");
        st.applied.push((peer_device_id.to_string(), delta.to_vec()));
        match &st.apply_behavior {
            ApplyBehavior::Changed => Ok(ApplyOutcome::Applied { changed: true }),
            ApplyBehavior::Unchanged => Ok(ApplyOutcome::Applied { changed: false }),
            ApplyBehavior::NeedsConfirmation(n) => Ok(ApplyOutcome::NeedsConfirmation { removals: *n }),
            ApplyBehavior::Fail(msg) => Err(AppError::Other(msg.clone())),
        }
    }
}

fn make_service_with_id(dir: &TempDir, device_id: &str, name: &str, limits: Limits, engine: Arc<dyn SyncEngine>) -> SyncService {
    let cfg = SyncServiceConfig::new(dir.path(), device_id, name).with_loopback_only(true).with_port(0).with_limits(limits);
    SyncService::new(cfg, engine).unwrap()
}

fn make_service(dir: &TempDir, name: &str, limits: Limits, engine: Arc<dyn SyncEngine>) -> SyncService {
    make_service_with_id(dir, &Uuid::new_v4().to_string(), name, limits, engine)
}

fn pair_services(client: &SyncService, server: &SyncService) -> (String, String) {
    let port = server.port().expect("server must be started");
    let server_ui = RecordingUi::fixed(Decision::Accept);
    let client_ui = RecordingUi::fixed(Decision::Accept);
    server.open_pairing(server_ui.clone()).unwrap();
    let addr = format!("127.0.0.1:{port}");
    client.pair_with(&addr, client_ui.clone()).unwrap();
    // Wait briefly for server to finish storing peer and closing window.
    let deadline = Instant::now() + Duration::from_secs(2);
    while server.peers().is_empty() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    let c_code = client_ui.last_code().unwrap();
    let s_code = server_ui.last_code().unwrap();
    (c_code, s_code)
}

#[test]
fn pairing_succeeds_and_both_sides_show_same_code() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "Alice Phone", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "Bob Laptop", test_limits(), MockSyncEngine::new(vec![]));
    b.start().unwrap();

    let (code_a, code_b) = pair_services(&a, &b);
    assert_eq!(code_a.len(), 6);
    assert!(code_a.bytes().all(|ch| ch.is_ascii_digit()));
    assert_eq!(code_a, code_b);

    let a_peers = a.peers();
    let b_peers = b.peers();
    assert_eq!(a_peers.len(), 1);
    assert_eq!(b_peers.len(), 1);
    assert_eq!(a_peers[0].device_id, b.device_id());
    assert_eq!(a_peers[0].fingerprint, b.identity().fingerprint());
    assert!(a_peers[0].last_address.is_some());
    assert_eq!(b_peers[0].device_id, a.device_id());
    assert_eq!(b_peers[0].fingerprint, a.identity().fingerprint());
    // Client A was not listening, so server B must not invent DEFAULT_PORT for it.
    assert!(b_peers[0].last_address.is_none());
    assert!(!b.is_pairing_open());

    b.stop();
}

#[test]
fn pairing_rejected_by_client_or_server_stores_nothing() {
    // Client rejects
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "A", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "B", test_limits(), MockSyncEngine::new(vec![]));
    let port = b.start().unwrap();

    let server_ui = RecordingUi::fixed(Decision::Accept);
    let client_ui = RecordingUi::fixed(Decision::Reject);
    b.open_pairing(server_ui).unwrap();

    let err = a.pair_with(&format!("127.0.0.1:{port}"), client_ui).unwrap_err();
    assert_eq!(err.code, NetErrorCode::CodeRejected);
    thread::sleep(Duration::from_millis(80));
    assert!(a.peers().is_empty());
    assert!(b.peers().is_empty());

    // Server rejects while client waits: client must notice within ~1 s.
    let server_ui = RecordingUi::fixed(Decision::Reject);
    let client_ui = RecordingUi::deferred();
    b.open_pairing(server_ui).unwrap();

    let started = Instant::now();
    let err = a.pair_with(&format!("127.0.0.1:{port}"), client_ui).unwrap_err();
    assert_eq!(err.code, NetErrorCode::CodeRejected);
    assert!(started.elapsed() < Duration::from_secs(2), "client took too long to notice rejection");
    assert!(a.peers().is_empty());
    assert!(b.peers().is_empty());

    b.stop();
}

/// Test-only verifier accepting any cert (for rogue server and MITM tests only).
#[derive(Debug)]
struct TestAcceptAnyCert {
    algs: rustls::crypto::WebPkiSupportedAlgorithms,
}

impl ClientCertVerifier for TestAcceptAnyCert {
    fn offer_client_auth(&self) -> bool {
        true
    }
    fn client_auth_mandatory(&self) -> bool {
        true
    }
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        let _ = ParsedCertificate::try_from(end_entity)?;
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.algs)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.algs)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

impl ServerCertVerifier for TestAcceptAnyCert {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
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
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.algs)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.algs)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

fn test_permissive_server_config(id: &Identity) -> Arc<ServerConfig> {
    let provider = ring_provider();
    let verifier = Arc::new(TestAcceptAnyCert { algs: provider.signature_verification_algorithms });
    let mut cfg = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .unwrap()
        .with_client_cert_verifier(verifier)
        .with_single_cert(vec![id.cert_der().clone()], id.key_der())
        .unwrap();
    cfg.send_tls13_tickets = 0;
    cfg.session_storage = Arc::new(rustls::server::NoServerSessionStorage {});
    Arc::new(cfg)
}

fn test_permissive_client_config(id: &Identity) -> Arc<ClientConfig> {
    let provider = ring_provider();
    let verifier = Arc::new(TestAcceptAnyCert { algs: provider.signature_verification_algorithms });
    let mut cfg = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_client_auth_cert(vec![id.cert_der().clone()], id.key_der())
        .unwrap();
    cfg.resumption = rustls::client::Resumption::disabled();
    Arc::new(cfg)
}

fn test_write_wire<C, S>(stream: &mut StreamOwned<C, TcpStream>, kind: u8, body: &[u8])
where
    C: std::ops::DerefMut + std::ops::Deref<Target = rustls::ConnectionCommon<S>>,
    S: rustls::SideData,
{
    stream.sock.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
    write_message_with_io(stream, kind, body, 256 * 1024, false).unwrap();
}

fn test_read_wire<C, S>(stream: &mut StreamOwned<C, TcpStream>) -> (u8, Vec<u8>)
where
    C: std::ops::DerefMut + std::ops::Deref<Target = rustls::ConnectionCommon<S>>,
    S: rustls::SideData,
{
    stream.sock.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
    let limits = test_limits();
    let budget = ReadBudget::control(&limits, Instant::now() + Duration::from_secs(3), false);
    let msg = read_message_with_io(stream, budget, |_, _| {}).unwrap();
    (msg.kind, msg.body)
}

#[test]
fn pairing_wrong_nb_is_refused() {
    let dir_a = TempDir::new().unwrap();
    let a = make_service(&dir_a, "Client", test_limits(), MockSyncEngine::new(vec![]));

    let rogue_id = Identity::generate_new().unwrap();
    let rogue_cfg = test_permissive_server_config(&rogue_id);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();

    let server_thread = thread::spawn(move || {
        let (tcp, _) = listener.accept().unwrap();
        let conn = ServerConnection::new(rogue_cfg).unwrap();
        let mut tls = StreamOwned::new(conn, tcp);
        while tls.conn.is_handshaking() {
            tls.conn.complete_io(&mut tls.sock).unwrap();
        }
        let fp_a = sha256_bytes(tls.conn.peer_certificates().unwrap()[0].as_ref());
        let fp_b = rogue_id.fingerprint_bytes();

        let hello = Hello::new("rogue-server-id".to_string(), "Rogue", "linux", Some(port));
        test_write_wire(&mut tls, MSG_HELLO, &serde_json::to_vec(&hello).unwrap());
        let (k, _) = test_read_wire(&mut tls);
        assert_eq!(k, MSG_HELLO);

        let nb_real = [0x11u8; 32];
        let commit = compute_commit(&fp_a, &fp_b, &nb_real);
        let commit_body = serde_json::to_vec(&PairCommitMsg { commit: encode_hex(&commit) }).unwrap();
        test_write_wire(&mut tls, MSG_PAIR_COMMIT, &commit_body);

        let (k, _) = test_read_wire(&mut tls);
        assert_eq!(k, MSG_PAIR_NONCE_A);

        // Reveal a WRONG Nb that does not match the commitment!
        let mut nb_wrong = nb_real;
        nb_wrong[0] ^= 0xff;
        let nb_body = serde_json::to_vec(&PairNonceMsg { nonce: encode_hex(&nb_wrong) }).unwrap();
        test_write_wire(&mut tls, MSG_PAIR_NONCE_B, &nb_body);
        // Keep socket open until client reads Nb and responds/closes.
        let _ = tls.sock.set_read_timeout(Some(Duration::from_secs(2)));
        let mut drain = [0u8; 64];
        let _ = tls.read(&mut drain);
    });

    let ui = RecordingUi::fixed(Decision::Accept);
    let err = a.pair_with(&format!("127.0.0.1:{port}"), ui).unwrap_err();
    assert_eq!(err.code, NetErrorCode::Protocol);
    assert!(a.peers().is_empty());
    server_thread.join().unwrap();
}

#[test]
fn pairing_mitm_with_own_certs_gives_two_different_codes() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "Alice", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "Bob", test_limits(), MockSyncEngine::new(vec![]));
    let b_port = b.start().unwrap();

    let b_ui = RecordingUi::fixed(Decision::Reject);
    let a_ui = RecordingUi::fixed(Decision::Reject);
    b.open_pairing(b_ui.clone()).unwrap();

    // MITM listens on its own port with its own certificate M.
    let mitm_id = Identity::generate_new().unwrap();
    let mitm_srv_cfg = test_permissive_server_config(&mitm_id);
    let mitm_cli_cfg = test_permissive_client_config(&mitm_id);
    let mitm_listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mitm_port = mitm_listener.local_addr().unwrap().port();

    let mitm_thread = thread::spawn(move || {
        let (tcp_a, _) = mitm_listener.accept().unwrap();
        let mut tls_a = StreamOwned::new(ServerConnection::new(mitm_srv_cfg).unwrap(), tcp_a);
        while tls_a.conn.is_handshaking() {
            tls_a.conn.complete_io(&mut tls_a.sock).unwrap();
        }
        let fp_a = sha256_bytes(tls_a.conn.peer_certificates().unwrap()[0].as_ref());
        let fp_m = mitm_id.fingerprint_bytes();

        let tcp_b = TcpStream::connect(("127.0.0.1", b_port)).unwrap();
        let sni = ServerName::try_from("bookshelf.local").unwrap();
        let mut tls_b = StreamOwned::new(ClientConnection::new(mitm_cli_cfg, sni).unwrap(), tcp_b);
        while tls_b.conn.is_handshaking() {
            tls_b.conn.complete_io(&mut tls_b.sock).unwrap();
        }

        // Relay Hello B -> A and Hello A -> B verbatim.
        let (k, hello_b) = test_read_wire(&mut tls_b);
        assert_eq!(k, MSG_HELLO);
        test_write_wire(&mut tls_a, MSG_HELLO, &hello_b);
        let (k, hello_a) = test_read_wire(&mut tls_a);
        assert_eq!(k, MSG_HELLO);
        test_write_wire(&mut tls_b, MSG_HELLO, &hello_a);

        // Read commit from B, send attacker's Na to B to learn Nb.
        let (k, _commit_b) = test_read_wire(&mut tls_b);
        assert_eq!(k, MSG_PAIR_COMMIT);
        let na_attacker = [0x42u8; 32];
        test_write_wire(&mut tls_b, MSG_PAIR_NONCE_A, &serde_json::to_vec(&PairNonceMsg { nonce: encode_hex(&na_attacker) }).unwrap());
        let (k, nb_bytes) = test_read_wire(&mut tls_b);
        assert_eq!(k, MSG_PAIR_NONCE_B);
        let nb_msg: PairNonceMsg = serde_json::from_slice(&nb_bytes).unwrap();
        let nb = super::identity::decode_hex_32(&nb_msg.nonce).unwrap();

        // Forge a valid commit for A using (fpA, fpM, Nb) so A reaches code display!
        let commit_for_a = compute_commit(&fp_a, &fp_m, &nb);
        test_write_wire(&mut tls_a, MSG_PAIR_COMMIT, &serde_json::to_vec(&PairCommitMsg { commit: encode_hex(&commit_for_a) }).unwrap());
        let (k, _na_from_a) = test_read_wire(&mut tls_a);
        assert_eq!(k, MSG_PAIR_NONCE_A);
        test_write_wire(&mut tls_a, MSG_PAIR_NONCE_B, &nb_bytes);
        // Keep sockets open until client A finishes reading Nb and rejecting.
        let _ = tls_a.sock.set_read_timeout(Some(Duration::from_secs(2)));
        let mut drain = [0u8; 64];
        let _ = tls_a.read(&mut drain);
    });

    let _ = a.pair_with(&format!("127.0.0.1:{mitm_port}"), a_ui.clone());
    mitm_thread.join().unwrap();

    let code_a = a_ui.wait_for_code(Duration::from_secs(2)).expect("A should show code");
    let code_b = b_ui.wait_for_code(Duration::from_secs(2)).expect("B should show code");
    assert_ne!(code_a, code_b, "MITM must cause A and B to display different codes");
    assert!(a.peers().is_empty());
    assert!(b.peers().is_empty());

    b.stop();
}

#[test]
fn pairing_with_yourself_is_refused() {
    let dir = TempDir::new().unwrap();
    let svc = make_service(&dir, "Self", test_limits(), MockSyncEngine::new(vec![]));
    let port = svc.start().unwrap();
    svc.open_pairing(RecordingUi::fixed(Decision::Accept)).unwrap();

    let err = svc.pair_with(&format!("127.0.0.1:{port}"), RecordingUi::fixed(Decision::Accept)).unwrap_err();
    assert_eq!(err.code, NetErrorCode::Protocol);
    assert!(svc.peers().is_empty());
    svc.stop();
}

#[test]
fn unknown_client_fails_in_handshake_when_window_closed() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "Stranger", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "Host", test_limits(), MockSyncEngine::new(vec![]));
    let port = b.start().unwrap();

    // An unknown certificate must get a TLS alert, before any Hello or application error.
    let mut tls = raw_client(port, test_permissive_client_config(a.identity()));
    let err = tls.read(&mut [0; 1]).unwrap_err();
    assert!(matches!(
        err.get_ref().and_then(|e| e.downcast_ref::<rustls::Error>()),
        Some(rustls::Error::AlertReceived(rustls::AlertDescription::UnknownCA))
    ));
    let err = a.pair_with(&format!("127.0.0.1:{port}"), RecordingUi::fixed(Decision::Accept)).unwrap_err();
    assert_eq!(err.code, NetErrorCode::PairingClosed);
    assert!(a.peers().is_empty());
    assert!(b.peers().is_empty());
    b.stop();
}

#[test]
fn unpaired_client_sending_sync_during_pairing_window_reaches_nothing() {
    let dir_b = TempDir::new().unwrap();
    let engine_b = MockSyncEngine::new(b"secret-server-data".to_vec());
    let b = make_service(&dir_b, "Host", test_limits(), engine_b.clone());
    let port = b.start().unwrap();
    b.open_pairing(RecordingUi::fixed(Decision::Accept)).unwrap();

    let rogue_id = Identity::generate_new().unwrap();
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    let mut conn =
        connect_pairing(addr, &rogue_id, test_limits(), &ConnGuard::for_test(), Instant::now() + Duration::from_secs(3), None).unwrap();

    // Exchange Hello, then try to send a SyncStart message on the unpaired connection.
    let (_hello_b, _) = conn.read_hello(Instant::now() + Duration::from_secs(2)).unwrap();
    let hello_a = Hello::new("attacker-id".to_string(), "Attacker", "linux", None);
    let _ = conn.write_hello(Intent::Pair, &hello_a, Instant::now() + Duration::from_secs(2)).unwrap();
    let _ = conn.read_pairing_message(MSG_PAIR_COMMIT, Instant::now() + Duration::from_secs(2)).unwrap();
    let _ = conn.write_raw_message(MSG_SYNC_START, b"{\"cursor\":null}", Instant::now() + Duration::from_secs(2));

    // After intent=pair any sync message is a protocol error.
    let res = conn.read_pairing_message(MSG_PAIR_NONCE_B, Instant::now() + Duration::from_secs(2));
    assert_eq!(res.unwrap_err().code, NetErrorCode::Protocol);
    assert!(engine_b.events().is_empty(), "SyncEngine must never be touched by an unpaired peer");
    assert_eq!(engine_b.applied_count(), 0);
    b.stop();
}

#[test]
fn pairing_window_closes_after_success_five_failures_and_timeout() {
    // 1. Closes after 5 failures
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "A", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "B", test_limits(), MockSyncEngine::new(vec![]));
    let port = b.start().unwrap();
    b.open_pairing(RecordingUi::fixed(Decision::Reject)).unwrap();

    for attempt in 0..5 {
        let err = a.pair_with(&format!("127.0.0.1:{port}"), RecordingUi::fixed(Decision::Accept)).unwrap_err();
        assert_eq!(err.code, NetErrorCode::CodeRejected, "attempt {attempt} should fail with CodeRejected, got {}", err.detail);
        // Let server finish accounting the failure before the next attempt.
        thread::sleep(Duration::from_millis(40));
    }
    assert!(!b.is_pairing_open(), "window must close after 5 failures");
    let err = a.pair_with(&format!("127.0.0.1:{port}"), RecordingUi::fixed(Decision::Accept)).unwrap_err();
    assert_eq!(err.code, NetErrorCode::PairingClosed);
    b.stop();

    // 2. Closes after timeout
    let dir_c = TempDir::new().unwrap();
    let mut short_limits = test_limits();
    short_limits.pairing_window = Duration::from_millis(120);
    let c = make_service(&dir_c, "C", short_limits, MockSyncEngine::new(vec![]));
    let port_c = c.start().unwrap();
    c.open_pairing(RecordingUi::fixed(Decision::Accept)).unwrap();
    assert!(c.is_pairing_open());
    thread::sleep(Duration::from_millis(200));
    assert!(!c.is_pairing_open(), "window must close after timeout");
    let err = a.pair_with(&format!("127.0.0.1:{port_c}"), RecordingUi::fixed(Decision::Accept)).unwrap_err();
    assert_eq!(err.code, NetErrorCode::PairingClosed);
    c.stop();
}

#[test]
fn pairing_second_concurrent_gets_busy_and_close_cancels_waiting_pairing() {
    let dir_a1 = TempDir::new().unwrap();
    let dir_a2 = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a1 = Arc::new(make_service(&dir_a1, "A1", test_limits(), MockSyncEngine::new(vec![])));
    let a2 = make_service(&dir_a2, "A2", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "B", test_limits(), MockSyncEngine::new(vec![]));
    let port = b.start().unwrap();

    let server_ui = RecordingUi::deferred();
    b.open_pairing(server_ui.clone()).unwrap();

    let a1_ui = RecordingUi::deferred();
    let a1_clone = Arc::clone(&a1);
    let a1_ui_clone = a1_ui.clone();
    let addr = format!("127.0.0.1:{port}");
    let addr_clone = addr.clone();
    let t1 = thread::spawn(move || a1_clone.pair_with(&addr_clone, a1_ui_clone));

    // Wait until A1 reaches code display (pairing in progress).
    assert!(a1_ui.wait_for_code(Duration::from_secs(2)).is_some());

    // Second pairing attempt gets Busy.
    let err2 = a2.pair_with(&addr, RecordingUi::fixed(Decision::Accept)).unwrap_err();
    assert_eq!(err2.code, NetErrorCode::Busy);

    // Closing the pairing window cancels the waiting A1 pairing quickly.
    let cancel_start = Instant::now();
    b.close_pairing();
    let res1 = t1.join().unwrap();
    assert!(res1.is_err());
    assert!(cancel_start.elapsed() < Duration::from_secs(2));

    b.stop();
}

#[test]
fn sync_passes_both_deltas_cursors_and_exports_before_applying() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let engine_a = MockSyncEngine::new(b"delta-from-A".to_vec());
    let engine_b = MockSyncEngine::new(b"delta-from-B".to_vec());
    let a = make_service(&dir_a, "A", test_limits(), engine_a.clone());
    let b = make_service(&dir_b, "B", test_limits(), engine_b.clone());
    b.start().unwrap();

    pair_services(&a, &b);

    let cursor_a_has_from_b = Cursor { epoch: "ep-b".into(), seq: 7 };
    let cursor_b_has_from_a = Cursor { epoch: "ep-a".into(), seq: 12 };
    engine_a.set_cursor(b.device_id(), Some(cursor_a_has_from_b.clone()));
    engine_b.set_cursor(a.device_id(), Some(cursor_b_has_from_a.clone()));

    let report = a.sync_with(b.device_id(), None).unwrap();
    assert_eq!(report.peer_device_id, b.device_id());
    assert_eq!(report.sent, DirectionOutcome::Applied { changed: true });
    assert_eq!(report.received, DirectionOutcome::Applied { changed: true });
    assert!(report.received_error.is_none());

    // Verify both sides exported BEFORE applying anything, and passed the right cursors.
    let st_a = engine_a.state.lock().unwrap();
    let st_b = engine_b.state.lock().unwrap();
    assert_eq!(st_a.events, vec!["cursor", "export", "apply"]);
    assert_eq!(st_b.events, vec!["cursor", "export", "apply"]);
    assert_eq!(st_a.seen_since, vec![Some(cursor_b_has_from_a)]);
    assert_eq!(st_b.seen_since, vec![Some(cursor_a_has_from_b)]);
    assert_eq!(st_a.applied, vec![(b.device_id().to_string(), b"delta-from-B".to_vec())]);
    assert_eq!(st_b.applied, vec![(a.device_id().to_string(), b"delta-from-A".to_vec())]);
    drop(st_a);
    drop(st_b);

    assert!(a.peers()[0].last_sync_at.is_some());
    assert!(a.peers()[0].last_address.is_some());
    // Client A has no listen_port, so server B leaves last_address unchanged (None).
    assert!(b.peers()[0].last_address.is_none());
    b.stop();
}

#[test]
fn sync_empty_delta() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let engine_a = MockSyncEngine::with_behavior(vec![], ApplyBehavior::Unchanged);
    let engine_b = MockSyncEngine::with_behavior(vec![], ApplyBehavior::Unchanged);
    let a = make_service(&dir_a, "A", test_limits(), engine_a.clone());
    let b = make_service(&dir_b, "B", test_limits(), engine_b.clone());
    b.start().unwrap();
    pair_services(&a, &b);

    let report = a.sync_with(b.device_id(), None).unwrap();
    assert_eq!(report.sent, DirectionOutcome::Applied { changed: false });
    assert_eq!(report.received, DirectionOutcome::Applied { changed: false });
    assert!(report.received_error.is_none());
    assert_eq!(engine_a.state.lock().unwrap().applied[0].1, Vec::<u8>::new());
    assert_eq!(engine_b.state.lock().unwrap().applied[0].1, Vec::<u8>::new());
    b.stop();
}

#[test]
fn sync_three_mib_delta() {
    let size: usize = 3 * 1024 * 1024;
    let delta_a: Vec<u8> = (0..size).map(|i: usize| ((i.wrapping_mul(31)) & 0xff) as u8).collect();
    let delta_b: Vec<u8> = (0..size).map(|i: usize| ((i.wrapping_mul(17) ^ 0x5a) & 0xff) as u8).collect();

    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let engine_a = MockSyncEngine::new(delta_a.clone());
    let engine_b = MockSyncEngine::new(delta_b.clone());
    let a = make_service(&dir_a, "A", test_limits(), engine_a.clone());
    let b = make_service(&dir_b, "B", test_limits(), engine_b.clone());
    b.start().unwrap();
    pair_services(&a, &b);

    let report = a.sync_with(b.device_id(), None).unwrap();
    assert_eq!(report.sent, DirectionOutcome::Applied { changed: true });
    assert_eq!(report.received, DirectionOutcome::Applied { changed: true });
    assert_eq!(engine_a.state.lock().unwrap().applied[0].1, delta_b);
    assert_eq!(engine_b.state.lock().unwrap().applied[0].1, delta_a);
    b.stop();
}

#[test]
fn sync_needs_confirmation_and_apply_error_on_one_side_only() {
    // 1. Server returns NeedsConfirmation, client still receives and applies server's delta.
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let engine_a = MockSyncEngine::with_behavior(b"a-data".to_vec(), ApplyBehavior::Changed);
    let engine_b = MockSyncEngine::with_behavior(b"b-data".to_vec(), ApplyBehavior::NeedsConfirmation(19));
    let a = make_service(&dir_a, "A", test_limits(), engine_a.clone());
    let b = make_service(&dir_b, "B", test_limits(), engine_b.clone());
    b.start().unwrap();
    pair_services(&a, &b);

    let report = a.sync_with(b.device_id(), None).unwrap();
    assert_eq!(report.sent, DirectionOutcome::NeedsConfirmation { removals: 19 });
    assert_eq!(report.received, DirectionOutcome::Applied { changed: true });
    assert!(report.received_error.is_none());
    assert_eq!(engine_a.state.lock().unwrap().applied[0].1, b"b-data");
    // last_sync_at must only update when BOTH directions were Applied.
    assert!(a.peers()[0].last_sync_at.is_none());
    b.stop();

    // 2. Server apply fails -> reported as ApplyFailed; local apply fails -> received_error carries sentence.
    let dir_c = TempDir::new().unwrap();
    let dir_d = TempDir::new().unwrap();
    let engine_c = MockSyncEngine::with_behavior(b"c-data".to_vec(), ApplyBehavior::Fail("Check the date on the other device.".into()));
    let engine_d = MockSyncEngine::with_behavior(b"d-data".to_vec(), ApplyBehavior::Fail("C:\\Users\\Alice\\books.db locked".into()));
    let c = make_service(&dir_c, "C", test_limits(), engine_c.clone());
    let d = make_service(&dir_d, "D", test_limits(), engine_d);
    d.start().unwrap();
    pair_services(&c, &d);

    let report = c.sync_with(d.device_id(), None).unwrap();
    assert_eq!(report.sent, DirectionOutcome::Failed { code: NetErrorCode::ApplyFailed });
    assert_eq!(NetErrorCode::ApplyFailed.user_message(), "The other device could not save the changes.");
    assert_eq!(report.received, DirectionOutcome::Failed { code: NetErrorCode::ApplyFailed });
    assert_eq!(report.received_error.as_deref(), Some("Check the date on the other device."));
    assert_eq!(engine_c.state.lock().unwrap().applied[0].1, b"d-data");
    assert!(c.peers()[0].last_sync_at.is_none());

    // 3. Local cursor and export errors carry their text in NetError.detail.
    engine_c.set_cursor_error(Some("cursor disk error".into()));
    let err_cursor = c.sync_with(d.device_id(), None).unwrap_err();
    assert_eq!(err_cursor.code, NetErrorCode::Storage);
    assert_eq!(err_cursor.detail, "cursor disk error");

    engine_c.set_cursor_error(None);
    engine_c.set_export_error(Some("export disk error".into()));
    let err_export = c.sync_with(d.device_id(), None).unwrap_err();
    assert_eq!(err_export.code, NetErrorCode::Storage);
    assert_eq!(err_export.detail, "export disk error");

    d.stop();
}

#[test]
fn sync_connection_cut_mid_delta_never_calls_apply() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let engine_a = MockSyncEngine::new(vec![]);
    let engine_b = MockSyncEngine::new(b"server-delta".to_vec());
    let a = make_service(&dir_a, "A", test_limits(), engine_a);
    let b = make_service(&dir_b, "B", test_limits(), engine_b.clone());
    let port = b.start().unwrap();
    pair_services(&a, &b);

    let peer_b = a.peers()[0].clone();
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    let mut conn =
        connect_sync(addr, a.identity(), peer_b, test_limits(), &ConnGuard::for_test(), Instant::now() + Duration::from_secs(3)).unwrap();

    let dl = Instant::now() + Duration::from_secs(3);
    let _ = conn.read_hello(dl).unwrap();
    conn.write_hello(&Hello::new(a.device_id().to_string(), "A", "linux", None), dl).unwrap();
    conn.write_raw_message(MSG_SYNC_START, b"{\"cursor\":null}", dl).unwrap();
    let _ = conn.read_control_message(MSG_SYNC_START, dl).unwrap();

    // Send an incomplete multi-frame delta (FLAG_MORE_FOLLOWS = 1) and drop the connection immediately!
    let partial_payload = b"partial-delta-chunk";
    let frame_len = (2 + partial_payload.len()) as u32;
    let mut raw_frame = Vec::new();
    raw_frame.extend_from_slice(&frame_len.to_be_bytes());
    raw_frame.push(MSG_SYNC_DELTA);
    raw_frame.push(FLAG_MORE_FOLLOWS);
    raw_frame.extend_from_slice(partial_payload);
    conn.write_raw_tls_bytes(&raw_frame).unwrap();
    drop(conn);

    thread::sleep(Duration::from_millis(150));
    assert_eq!(engine_b.applied_count(), 0, "apply must NEVER be called with a partial delta");
    b.stop();
}

#[test]
fn unpair_makes_old_peer_get_not_paired_and_closes_open_connection() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let engine_a = MockSyncEngine::new(b"hi".to_vec());
    let engine_b = MockSyncEngine::with_blocking_apply(b"hello".to_vec(), entered.clone(), gate.clone());

    let a = Arc::new(make_service(&dir_a, "A", test_limits(), engine_a));
    let b = make_service(&dir_b, "B", test_limits(), engine_b);
    b.start().unwrap();
    pair_services(&a, &b);

    // Start an active sync that pauses inside server apply, then unpair from server -> closes open connection.
    let a_clone = Arc::clone(&a);
    let b_id = b.device_id().to_string();
    let t = thread::spawn(move || a_clone.sync_with(&b_id, None));

    let (lock, cvar) = &*entered;
    let mut started = lock.lock().unwrap();
    while !*started {
        let (g, _) = cvar.wait_timeout(started, Duration::from_secs(2)).unwrap();
        started = g;
    }
    drop(started);

    assert!(b.unpair(a.device_id()).unwrap());
    // Release apply gate so worker thread can finish cleanly.
    {
        let (glock, gcvar) = &*gate;
        *glock.lock().unwrap() = true;
        gcvar.notify_all();
    }
    let active_res = t.join().unwrap();
    assert!(active_res.is_err(), "active sync should terminate after unpair");

    // Subsequent sync attempt from A must get NotPaired with the exact user sentence.
    let err = a.sync_with(b.device_id(), None).unwrap_err();
    assert_eq!(err.code, NetErrorCode::NotPaired);
    assert_eq!(err.user_message(), "This device is no longer paired. Pair it again.");
    b.stop();
}

#[test]
fn peer_with_right_device_id_but_different_certificate_is_refused() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "A", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "B", test_limits(), MockSyncEngine::new(vec![]));
    let port_b = b.start().unwrap();
    pair_services(&a, &b);

    // 1. Client side: replace B's fingerprint in a fresh client PeerStore while keeping B's device_id.
    // A local pin mismatch must report Unreachable (so sync_with can try other addresses), not NotPaired.
    let dir_c = TempDir::new().unwrap();
    let fake_cert_id = Identity::generate_new().unwrap();
    let store_c = PeerStore::load_or_create(dir_c.path()).unwrap();
    store_c
        .add(PeerRecord {
            device_id: b.device_id().to_string(),
            name: "B".into(),
            platform: String::new(),
            fingerprint: fake_cert_id.fingerprint().to_string(),
            paired_at: 1,
            last_address: Some(format!("127.0.0.1:{port_b}")),
            last_sync_at: None,
        })
        .unwrap();
    let c = make_service(&dir_c, "C", test_limits(), MockSyncEngine::new(vec![]));
    let err = c.sync_with(b.device_id(), None).unwrap_err();
    assert_eq!(err.code, NetErrorCode::Unreachable);

    // 2. Server side: pair another device D with B, then have D connect and spoof A's device_id in Hello.
    let dir_d = TempDir::new().unwrap();
    let d = make_service(&dir_d, "D", test_limits(), MockSyncEngine::new(vec![]));
    pair_services(&d, &b);

    let b_rec_for_d = d.peers()[0].clone();
    let addr: SocketAddr = format!("127.0.0.1:{port_b}").parse().unwrap();
    let mut conn =
        connect_sync(addr, d.identity(), b_rec_for_d, test_limits(), &ConnGuard::for_test(), Instant::now() + Duration::from_secs(3))
            .unwrap();
    let dl = Instant::now() + Duration::from_secs(3);
    let _ = conn.read_hello(dl).unwrap();
    // Spoof A's device_id using D's certificate.
    conn.write_hello(&Hello::new(a.device_id().to_string(), "Spoof", "linux", None), dl).unwrap();
    let err = conn.read_control_message(MSG_SYNC_START, dl).unwrap_err();
    assert_eq!(err.code, NetErrorCode::NotPaired);

    b.stop();
}

fn raw_client(port: u16, config: Arc<ClientConfig>) -> StreamOwned<ClientConnection, TcpStream> {
    let tcp = TcpStream::connect(("127.0.0.1", port)).unwrap();
    tcp.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
    tcp.set_write_timeout(Some(Duration::from_secs(3))).unwrap();
    let sni = ServerName::try_from("bookshelf.local").unwrap();
    StreamOwned::new(ClientConnection::new(config, sni).unwrap(), tcp)
}

#[test]
fn no_tls_session_resumption() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "A", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&dir_b, "B", test_limits(), MockSyncEngine::new(vec![]));
    let port = b.start().unwrap();
    pair_services(&a, &b);

    // Deliberately give this test client a shared, working session cache so
    // accidental server tickets would be consumed and reused on connection two.
    let mut cfg = super::tls::build_pinned_client_config(a.identity(), b.identity().fingerprint()).unwrap();
    Arc::make_mut(&mut cfg).resumption = rustls::client::Resumption::in_memory_sessions(8);
    for attempt in 1..=2 {
        let mut tls = raw_client(port, cfg.clone());
        assert_eq!(test_read_wire(&mut tls).0, MSG_HELLO);
        assert_eq!(tls.conn.handshake_kind(), Some(HandshakeKind::Full), "connection {attempt}");
        tls.conn.send_close_notify();
        tls.flush().unwrap();
    }

    b.stop();
}

fn assert_server_ends_trickle(mut observer: TcpStream, mut writer: impl Write + Send + 'static) {
    use std::io::ErrorKind;
    let started = Instant::now();
    observer.set_read_timeout(Some(Duration::from_millis(1200))).unwrap();
    observer.set_nodelay(true).unwrap();
    let sender = thread::spawn(move || {
        let mut n = 0;
        while started.elapsed() < Duration::from_secs(2) {
            if writer.write_all(b" ").is_err() {
                break;
            }
            n += 1;
            thread::sleep(Duration::from_millis(10));
        }
        n
    });
    loop {
        match observer.read(&mut [0; 512]) {
            Ok(0) => break,
            Ok(_) => continue, // drain TLS close_notify, if present
            Err(e) if matches!(e.kind(), ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted) => break,
            Err(e) => panic!("server did not close the connection: {e}"),
        }
    }
    let elapsed = started.elapsed();
    assert!(sender.join().unwrap() >= 10, "server rejected the record instead of timing it out");
    assert!((Duration::from_millis(250)..Duration::from_millis(850)).contains(&elapsed), "server closed after {elapsed:?}");
}

#[test]
fn hostile_inputs_oversized_frame_message_garbage_and_slow_sender_no_panic() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let mut limits = test_limits();
    limits.handshake_and_hello = Duration::from_millis(500);
    limits.delta_grace_period = Duration::from_millis(250);
    limits.delta_min_bytes_per_sec = 64 * 1024;
    limits.io_poll_interval = Duration::from_millis(40);

    let a = make_service(&dir_a, "A", limits.clone(), MockSyncEngine::new(b"ok".to_vec()));
    let b = make_service(&dir_b, "B", limits.clone(), MockSyncEngine::new(b"ok".to_vec()));
    let port = b.start().unwrap();
    pair_services(&a, &b);

    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    let peer_b = a.peers()[0].clone();

    // 1. Garbage non-TLS bytes
    {
        let mut raw = TcpStream::connect(addr).unwrap();
        let _ = raw.write_all(&[0xde, 0xad, 0xbe, 0xef, 0x00, 0xff, 0x13, 0x37]);
        let _ = raw.flush();
        let _ = raw.set_read_timeout(Some(Duration::from_millis(500)));
        let mut buf = [0u8; 64];
        let _ = raw.read(&mut buf);
    }

    // 2. Oversized frame length (> 256 KiB)
    {
        let mut conn = connect_sync(
            addr,
            a.identity(),
            peer_b.clone(),
            limits.clone(),
            &ConnGuard::for_test(),
            Instant::now() + Duration::from_secs(2),
        )
        .unwrap();
        let _ = conn.read_hello(Instant::now() + Duration::from_secs(2)).unwrap();
        let huge_len = (256 * 1024 + 100) as u32;
        let _ = conn.write_raw_tls_bytes(&huge_len.to_be_bytes());
        let res = conn.read_control_message(MSG_SYNC_START, Instant::now() + Duration::from_secs(2));
        assert!(res.is_err());
    }

    // 3. Oversized control message (> 64 KiB across multiple valid frames)
    {
        let mut conn = connect_sync(
            addr,
            a.identity(),
            peer_b.clone(),
            limits.clone(),
            &ConnGuard::for_test(),
            Instant::now() + Duration::from_secs(2),
        )
        .unwrap();
        let _ = conn.read_hello(Instant::now() + Duration::from_secs(2)).unwrap();
        let chunk = vec![b'x'; 20 * 1024];
        for i in 0..4 {
            let mut frame = Vec::new();
            frame.extend_from_slice(&((chunk.len() + 2) as u32).to_be_bytes());
            frame.push(MSG_HELLO);
            frame.push(if i < 3 { FLAG_MORE_FOLLOWS } else { FLAG_FINAL });
            frame.extend_from_slice(&chunk);
            if conn.write_raw_tls_bytes(&frame).is_err() {
                break;
            }
        }
        let res = conn.read_control_message(MSG_SYNC_START, Instant::now() + Duration::from_secs(2));
        assert!(res.is_err());
    }

    // 4. Observe EOF/reset from the server, never accept a local read timeout.
    // Continuously send faster than the 40ms poll interval, without a complete record.
    let mut handshake = TcpStream::connect(addr).unwrap();
    handshake.write_all(&[22, 3, 1, 0x10, 0]).unwrap();
    assert_server_ends_trickle(handshake.try_clone().unwrap(), handshake);

    for partial_record in [true, false] {
        let mut tls = raw_client(port, test_permissive_client_config(a.identity()));
        assert_eq!(test_read_wire(&mut tls).0, MSG_HELLO);
        let observer = tls.sock.try_clone().unwrap();
        if partial_record {
            tls.sock.write_all(&[23, 3, 3, 0x10, 0]).unwrap();
            assert_server_ends_trickle(observer, tls.sock);
        } else {
            tls.write_all(&[0, 0, 4, 0, MSG_HELLO, FLAG_FINAL]).unwrap();
            assert_server_ends_trickle(observer, tls);
        }
    }

    // 5. Non-final frame with an empty body is a Protocol error (prevents infinite empty continuation frames).
    {
        let empty_non_final = [0u8, 0, 0, 2, MSG_HELLO, FLAG_MORE_FOLLOWS];
        let mut slice: &[u8] = &empty_non_final;
        let budget = ReadBudget::control(&limits, Instant::now() + Duration::from_secs(2), false);
        let err = read_message_with_io(&mut slice, budget, |_, _| {}).unwrap_err();
        assert_eq!(err.code, NetErrorCode::Protocol);

        let mut conn =
            connect_sync(addr, a.identity(), peer_b, limits.clone(), &ConnGuard::for_test(), Instant::now() + Duration::from_secs(2))
                .unwrap();
        let _ = conn.read_hello(Instant::now() + Duration::from_secs(2)).unwrap();
        let _ = conn.write_raw_tls_bytes(&empty_non_final);
        let res = conn.read_control_message(MSG_SYNC_START, Instant::now() + Duration::from_secs(2));
        assert!(res.is_err());
    }

    // Server must still be completely healthy and able to sync!
    let report = a.sync_with(b.device_id(), None).unwrap();
    assert_eq!(report.sent, DirectionOutcome::Applied { changed: true });
    b.stop();
}

#[test]
fn unknown_message_kind_gets_unsupported_and_connection_stays_usable() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let a = make_service(&dir_a, "A", test_limits(), MockSyncEngine::new(b"a".to_vec()));
    let b = make_service(&dir_b, "B", test_limits(), MockSyncEngine::new(b"b".to_vec()));
    let port = b.start().unwrap();
    pair_services(&a, &b);

    let peer_b = a.peers()[0].clone();
    let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
    let mut conn =
        connect_sync(addr, a.identity(), peer_b, test_limits(), &ConnGuard::for_test(), Instant::now() + Duration::from_secs(3)).unwrap();

    let dl = Instant::now() + Duration::from_secs(3);
    let _ = conn.read_hello(dl).unwrap();
    conn.write_hello(&Hello::new(a.device_id().to_string(), "A", "linux", None), dl).unwrap();

    // Send a future unknown message kind (e.g., 0x99 for file transfer).
    conn.write_raw_message(0x99, b"{\"file_id\":1}", dl).unwrap();
    let reply = conn.read_any_message(dl).unwrap();
    assert_eq!(reply.kind, MSG_UNSUPPORTED);
    let unsup: UnsupportedPayload = serde_json::from_slice(&reply.body).unwrap();
    assert_eq!(unsup.kind, 0x99);

    // The connection must remain usable: complete a normal sync exchange on the SAME connection!
    conn.write_raw_message(MSG_SYNC_START, b"{\"cursor\":null,\"future_field\":42}", dl).unwrap();
    let start = conn.read_control_message(MSG_SYNC_START, dl).unwrap();
    assert!(!start.is_empty());
    conn.write_delta(b"from-raw-client").unwrap();
    let apply_res = conn.read_control_message(MSG_SYNC_APPLY_RESULT, dl).unwrap();
    assert!(!apply_res.is_empty());
    let server_delta = conn.read_delta().unwrap();
    assert_eq!(server_delta, b"b");
    conn.close_gracefully();

    b.stop();
}

#[test]
fn hello_names_cleaned_device_id_validated_and_wrong_version_message() {
    assert_eq!(sanitize_device_name("  Alice's Phone  "), "Alice's Phone");
    assert_eq!(sanitize_device_name("My\x00\x07\n\r\tPhone\x7f"), "MyPhone");
    assert_eq!(sanitize_device_name("Book\u{202E}flehs\u{202C}\u{2066}\u{2069}\u{200F}"), "Bookflehs");
    let long = "a".repeat(100);
    assert_eq!(sanitize_device_name(&long).chars().count(), 64);
    let emoji_long = "é".repeat(80);
    assert_eq!(sanitize_device_name(&emoji_long).chars().count(), 64);

    assert!(validate_device_id("abc-123-XYZ"));
    assert!(validate_device_id(&"a".repeat(64)));
    assert!(!validate_device_id(""));
    assert!(!validate_device_id(&"a".repeat(65)));
    assert!(!validate_device_id("bad_underscore"));
    assert!(!validate_device_id("bad space"));
    assert!(!validate_device_id("../etc/passwd"));

    // Unknown JSON fields ignored
    let raw = r#"{"protocol":1,"device_id":"dev-1","name":"  My\u202EDev  ","platform":"android","future":true}"#;
    let parsed: Hello = serde_json::from_str(raw).unwrap();
    let cleaned = parsed.validate_and_clean().unwrap();
    assert_eq!(cleaned.name, "MyDev");
    assert_eq!(cleaned.protocol, PROTOCOL_VERSION);

    // Wrong protocol number returns exact user sentence
    let wrong = Hello { protocol: 2, device_id: "dev-1".into(), name: "Dev".into(), platform: "linux".into(), listen_port: None };
    let err = wrong.validate_and_clean().unwrap_err();
    assert_eq!(err.code, NetErrorCode::WrongVersion);
    assert_eq!(err.user_message(), "Update BookShelf on both devices to sync.");
}

#[test]
fn second_concurrent_sync_gets_busy() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let gate = Arc::new((Mutex::new(false), Condvar::new()));

    let a = Arc::new(make_service(&dir_a, "A", test_limits(), MockSyncEngine::new(b"a".to_vec())));
    let b = make_service(&dir_b, "B", test_limits(), MockSyncEngine::with_blocking_apply(b"b".to_vec(), entered.clone(), gate.clone()));
    let port_b = b.start().unwrap();
    pair_services(&a, &b);

    let a_clone = Arc::clone(&a);
    let b_id = b.device_id().to_string();
    let t1 = thread::spawn(move || a_clone.sync_with(&b_id, None));

    // Wait until sync 1 is inside server apply.
    let (elock, ecvar) = &*entered;
    let mut is_in = elock.lock().unwrap();
    while !*is_in {
        let (g, _) = ecvar.wait_timeout(is_in, Duration::from_secs(2)).unwrap();
        is_in = g;
    }
    drop(is_in);

    // Local second sync_with on A gets Busy immediately.
    let err_local = a.sync_with(b.device_id(), None).unwrap_err();
    assert_eq!(err_local.code, NetErrorCode::Busy);

    // Second connection hitting server B directly with A's identity ALSO gets Busy from B!
    let peer_b = a.peers()[0].clone();
    let addr: SocketAddr = format!("127.0.0.1:{port_b}").parse().unwrap();
    let mut conn2 =
        connect_sync(addr, a.identity(), peer_b, test_limits(), &ConnGuard::for_test(), Instant::now() + Duration::from_secs(2)).unwrap();
    let dl = Instant::now() + Duration::from_secs(2);
    let _ = conn2.read_hello(dl).unwrap();
    conn2.write_hello(&Hello::new(a.device_id().to_string(), "A", "linux", None), dl).unwrap();
    let err_server = conn2.read_control_message(MSG_SYNC_START, dl).unwrap_err();
    assert_eq!(err_server.code, NetErrorCode::Busy);

    // Release sync 1 and confirm it completes cleanly.
    {
        let (glock, gcvar) = &*gate;
        *glock.lock().unwrap() = true;
        gcvar.notify_all();
    }
    assert!(t1.join().unwrap().is_ok());
    b.stop();
}

#[test]
fn stop_while_connection_open_returns_within_two_seconds() {
    let dir = TempDir::new().unwrap();
    let svc = make_service(&dir, "Host", test_limits(), MockSyncEngine::new(vec![]));
    assert!(!svc.is_running());
    assert!(svc.port().is_none());

    let port = svc.start().unwrap();
    assert!(svc.is_running());
    assert_eq!(svc.port(), Some(port));

    // Open two stalled TCP connections that never send anything.
    let _s1 = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let _s2 = TcpStream::connect(("127.0.0.1", port)).unwrap();
    thread::sleep(Duration::from_millis(150));

    let started = Instant::now();
    svc.stop();
    let elapsed = started.elapsed();
    assert!(elapsed < Duration::from_secs(2), "stop() took {:?}", elapsed);
    assert!(!svc.is_running());
    assert!(svc.port().is_none());
}

#[test]
fn identity_survives_reload_redacts_debug_and_rejects_damaged_file() {
    let dir = TempDir::new().unwrap();
    let id1 = Identity::load_or_create(dir.path()).unwrap();
    let id2 = Identity::load_or_create(dir.path()).unwrap();
    assert_eq!(id1.fingerprint(), id2.fingerprint());
    assert_eq!(id1.fingerprint().len(), 64);
    assert_eq!(id1.short_id().len(), 16);

    // Private key bytes must never appear in Debug output, and identity.json must not store device_id.
    let raw_file = fs::read_to_string(dir.path().join("identity.json")).unwrap();
    let parsed_json: serde_json::Value = serde_json::from_str(&raw_file).unwrap();
    assert!(parsed_json.get("device_id").is_none());
    let key_hex = parsed_json["key_der_hex"].as_str().unwrap();
    let dbg_str = format!("{id1:?}");
    assert!(dbg_str.contains("[REDACTED]"));
    assert!(!dbg_str.contains(key_hex));

    // Damaged file returns a plain-English error and is NOT overwritten!
    let damaged = b"{not valid json";
    fs::write(dir.path().join("identity.json"), damaged).unwrap();
    let err = Identity::load_or_create(dir.path()).unwrap_err();
    assert_eq!(err.code, NetErrorCode::Storage);
    assert!(!err.user_message().is_empty());
    assert_eq!(fs::read(dir.path().join("identity.json")).unwrap(), damaged);

    // SyncService::new validates caller-supplied device_id and returns Storage error if invalid.
    let bad_dir = TempDir::new().unwrap();
    let bad_cfg = SyncServiceConfig::new(bad_dir.path(), "invalid_id!", "Bad").with_loopback_only(true);
    let err = SyncService::new(bad_cfg, MockSyncEngine::new(vec![])).err().unwrap();
    assert_eq!(err.code, NetErrorCode::Storage);
}

#[test]
fn sync_stale_last_address_pointing_to_other_service_falls_back_to_typed_address() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let dir_other = TempDir::new().unwrap();

    let a_id = Uuid::new_v4().to_string();
    let engine_a = MockSyncEngine::new(b"from-a".to_vec());
    let engine_b = MockSyncEngine::new(b"from-b".to_vec());
    let a = make_service_with_id(&dir_a, &a_id, "A", test_limits(), engine_a.clone());
    let b = make_service(&dir_b, "B", test_limits(), engine_b.clone());
    let other = make_service(&dir_other, "Other", test_limits(), MockSyncEngine::new(vec![]));

    let port_b = b.start().unwrap();
    let port_other = other.start().unwrap();
    pair_services(&a, &b);
    drop(a);

    // Simulate DHCP reassignment: point A's last_address for B at a different running BookShelf service.
    let store_a = PeerStore::load_or_create(dir_a.path()).unwrap();
    store_a.update_last_address(b.device_id(), b.identity().fingerprint(), format!("127.0.0.1:{port_other}")).unwrap();

    let a = make_service_with_id(&dir_a, &a_id, "A", test_limits(), engine_a.clone());

    // Without a typed address, hitting the wrong device must return Unreachable (not NotPaired).
    let err = a.sync_with(b.device_id(), None).unwrap_err();
    assert_eq!(err.code, NetErrorCode::Unreachable);

    // With the typed address pointing to the right service, sync_with moves past the stale last_address and succeeds.
    let expected_addr = format!("127.0.0.1:{port_b}");
    let report = a.sync_with(b.device_id(), Some(&expected_addr)).unwrap();
    assert_eq!(report.sent, DirectionOutcome::Applied { changed: true });
    assert_eq!(report.received, DirectionOutcome::Applied { changed: true });
    assert_eq!(a.peers()[0].last_address.as_deref(), Some(expected_addr.as_str()));

    b.stop();
    other.stop();
}

#[test]
fn unpaired_sync_during_pairing_window_does_not_disturb_pairing() {
    let dir_a = TempDir::new().unwrap();
    let dir_b = TempDir::new().unwrap();
    let dir_c = TempDir::new().unwrap();

    let a = make_service(&dir_a, "OldPhone", test_limits(), MockSyncEngine::new(b"a".to_vec()));
    let b = make_service(&dir_b, "Laptop", test_limits(), MockSyncEngine::new(b"b".to_vec()));
    let c = make_service(&dir_c, "NewPhone", test_limits(), MockSyncEngine::new(b"c".to_vec()));
    let port_b = b.start().unwrap();

    pair_services(&a, &b);
    assert!(b.unpair(a.device_id()).unwrap());

    // Open the pairing window on B (default failure budget is 5).
    let server_ui = RecordingUi::fixed(Decision::Accept);
    b.open_pairing(server_ui.clone()).unwrap();

    // Six automatic sync attempts from the unpaired phone must all report NotPaired
    // without exhausting the 5-failure budget or holding the pairing slot.
    for attempt in 0..6 {
        let err = a.sync_with(b.device_id(), None).unwrap_err();
        assert_eq!(err.code, NetErrorCode::NotPaired, "unpaired sync attempt {attempt} must report NotPaired");
    }
    assert!(b.is_pairing_open(), "pairing window must remain open after unpaired sync attempts");

    // A real pairing on the same open window still succeeds.
    let client_ui = RecordingUi::fixed(Decision::Accept);
    let rec = c.pair_with(&format!("127.0.0.1:{port_b}"), client_ui.clone()).unwrap();
    assert_eq!(rec.device_id, b.device_id());

    let deadline = Instant::now() + Duration::from_secs(2);
    while b.peers().is_empty() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(b.peers().len(), 1);
    assert_eq!(b.peers()[0].device_id, c.device_id());
    assert_eq!(client_ui.last_code(), server_ui.last_code());
    assert!(!b.is_pairing_open());

    b.stop();
}

#[test]
fn address_parsing_and_private_ip_tables() {
    // Table of typed address cases: (input, expected Ok((host, port)) or Err)
    let parse_cases: &[(&str, Option<(&str, u16)>)] = &[
        ("192.168.1.10", Some(("192.168.1.10", DEFAULT_PORT))),
        ("192.168.1.10:5000", Some(("192.168.1.10", 5000))),
        ("  10.0.0.2:47656  ", Some(("10.0.0.2", 47656))),
        ("my-laptop.local", Some(("my-laptop.local", DEFAULT_PORT))),
        ("my-laptop.local:12345", Some(("my-laptop.local", 12345))),
        ("[::1]:47656", Some(("::1", 47656))),
        ("[fd12:3456::1]:9000", Some(("fd12:3456::1", 9000))),
        ("[fe80::1]", Some(("fe80::1", DEFAULT_PORT))),
        ("::1", Some(("::1", DEFAULT_PORT))),
        ("", None),
        ("   ", None),
        ("192.168.1.10:0", None),
        ("192.168.1.10:70000", None),
        ("192.168.1.10:abc", None),
        ("[::1:47656", None),
        ("[not-v6]:47656", None),
        ("[::1]extra", None),
        ("http://192.168.1.10", None),
        ("user@192.168.1.10", None),
        ("-badhost:47656", None),
        ("bad..host", None),
    ];

    for &(input, expected) in parse_cases {
        let got = parse_typed_address(input).ok();
        let want = expected.map(|(h, p)| (h.to_string(), p));
        assert_eq!(got, want, "parse_typed_address({input:?})");
    }

    // Table of private/local IP checks
    let ip_cases: &[(&str, bool)] = &[
        // Allowed IPv4
        ("10.0.0.1", true),
        ("10.255.255.254", true),
        ("172.16.0.1", true),
        ("172.31.255.254", true),
        ("192.168.0.1", true),
        ("192.168.255.254", true),
        ("127.0.0.1", true),
        ("169.254.1.1", true),
        ("100.64.0.0", true),
        ("100.127.255.255", true),
        // Disallowed IPv4
        ("8.8.8.8", false),
        ("1.1.1.1", false),
        ("172.15.255.255", false),
        ("172.32.0.0", false),
        ("100.63.255.255", false),
        ("100.128.0.0", false),
        ("0.0.0.0", false),
        ("224.0.0.1", false),
        ("255.255.255.255", false),
        // Allowed IPv6
        ("::1", true),
        ("fe80::1", true),
        ("febf::1", true),
        ("fc00::1", true),
        ("fd12:3456:789a::1", true),
        // IPv4-mapped IPv6
        ("::ffff:192.168.1.5", true),
        ("::ffff:127.0.0.1", true),
        ("::ffff:10.0.0.9", true),
        ("::ffff:169.254.10.20", true),
        ("::ffff:100.64.1.1", true),
        ("::ffff:8.8.8.8", false),
        ("::ffff:100.128.0.1", false),
        // Disallowed IPv6
        ("::", false),
        ("2001:4860:4860::8888", false),
        ("ff02::1", false),
    ];

    for &(ip_str, expected) in ip_cases {
        let ip: IpAddr = ip_str.parse().unwrap();
        assert_eq!(is_allowed_peer_ip(ip), expected, "is_allowed_peer_ip({ip_str})");
    }

    // Disallowed public IP rejected by resolve_typed_address
    assert!(resolve_typed_address("8.8.8.8:47656").is_err());

    // addresses_for ordering, deduplication, and cap (without mDNS)
    let peer = PeerRecord {
        device_id: "p1".into(),
        name: "Peer".into(),
        platform: String::new(),
        fingerprint: "a".repeat(64),
        paired_at: 1,
        last_address: Some("192.168.1.20:47656".into()),
        last_sync_at: None,
    };
    let addrs = addresses_for(&peer, Some("192.168.1.20:47656"), false, Duration::from_millis(50));
    assert_eq!(addrs, vec![SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20)), 47656)]);

    let addrs2 = addresses_for(&peer, Some("[fd00::1]:47656"), false, Duration::from_millis(50));
    assert_eq!(
        addrs2,
        vec![
            SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20)), 47656),
            SocketAddr::new(IpAddr::V6("fd00::1".parse::<Ipv6Addr>().unwrap()), 47656),
        ]
    );
}

fn address(service: &SyncService) -> String {
    format!("127.0.0.1:{}", service.port().unwrap())
}

fn wait_until(mut condition: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(3);
    while !condition() {
        assert!(Instant::now() < end, "timed out waiting for test condition");
        thread::sleep(Duration::from_millis(5));
    }
}

fn release(gate: &Arc<(Mutex<bool>, Condvar)>) {
    *gate.0.lock().unwrap() = true;
    gate.1.notify_all();
}

fn loopback_record(device_id: &str, identity: &Identity, addr: SocketAddr) -> PeerRecord {
    PeerRecord {
        device_id: device_id.into(),
        fingerprint: identity.fingerprint().to_owned(),
        name: "Peer".into(),
        platform: "linux".into(),
        paired_at: 1,
        last_address: Some(addr.to_string()),
        last_sync_at: None,
    }
}

#[test]
fn pairing_slot_covers_both_directions_and_cancel_after_accept() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let a = Arc::new(make_service(&da, "A", test_limits(), MockSyncEngine::new(vec![])));
    let b = make_service(&db, "B", test_limits(), MockSyncEngine::new(vec![]));
    a.start().unwrap();
    a.open_pairing(RecordingUi::deferred()).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let target = listener.local_addr().unwrap().to_string();
    let client = a.clone();
    let outgoing = thread::spawn(move || client.pair_with(&target, RecordingUi::fixed(Decision::Accept)));
    let id = Identity::generate_new().unwrap();
    let mut tls = StreamOwned::new(ServerConnection::new(test_permissive_server_config(&id)).unwrap(), listener.accept().unwrap().0);
    test_write_wire(&mut tls, MSG_HELLO, &serde_json::to_vec(&Hello::new("server".into(), "Server", "linux", None)).unwrap());
    assert_eq!(test_read_wire(&mut tls).0, MSG_HELLO);
    let nb = [7; 32];
    let commit = compute_commit(&a.identity().fingerprint_bytes(), &id.fingerprint_bytes(), &nb);
    test_write_wire(&mut tls, MSG_PAIR_COMMIT, &serde_json::to_vec(&PairCommitMsg { commit: encode_hex(&commit) }).unwrap());
    assert_eq!(test_read_wire(&mut tls).0, MSG_PAIR_NONCE_A);
    test_write_wire(&mut tls, MSG_PAIR_NONCE_B, &serde_json::to_vec(&PairNonceMsg { nonce: encode_hex(&nb) }).unwrap());
    let (kind, body) = test_read_wire(&mut tls);
    assert_eq!(kind, MSG_PAIR_CONFIRM);
    assert!(serde_json::from_slice::<super::pairing::PairConfirmMsg>(&body).unwrap().accepted);

    // Even while waiting for the remote confirmation, no second dial or inbound attempt is allowed.
    assert_eq!(a.pair_with("bad address", RecordingUi::deferred()).unwrap_err().code, NetErrorCode::Busy);
    assert_eq!(b.pair_with(&address(&a), RecordingUi::deferred()).unwrap_err().code, NetErrorCode::Busy);
    let started = Instant::now();
    a.close_pairing();
    assert!(outgoing.join().unwrap().is_err());
    assert!(started.elapsed() < Duration::from_secs(1));
    assert!(a.peers().is_empty());
    assert!(!a.is_pairing_open());
}

#[derive(Default)]
struct AttemptUi {
    shown: Mutex<Vec<u64>>,
    decisions: Mutex<HashMap<u64, Decision>>,
    polled: Mutex<Vec<u64>>,
}

impl PairingUi for AttemptUi {
    fn show_code(&self, id: u64, _: &PeerInfo, _: &str) {
        self.shown.lock().unwrap().push(id);
    }
    fn wait_for_decision(&self, id: u64, _: Instant) -> Decision {
        self.polled.lock().unwrap().push(id);
        self.decisions.lock().unwrap().remove(&id).unwrap_or(Decision::Timeout)
    }
}

#[test]
fn late_ui_decision_cannot_confirm_a_new_attempt() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let a = Arc::new(make_service(&da, "A", test_limits(), MockSyncEngine::new(vec![])));
    let b = make_service(&db, "B", test_limits(), MockSyncEngine::new(vec![]));
    b.start().unwrap();
    let ui = Arc::new(AttemptUi::default());
    let dial = || {
        b.open_pairing(RecordingUi::fixed(Decision::Accept)).unwrap();
        let (a, ui, addr) = (a.clone(), ui.clone(), address(&b));
        thread::spawn(move || a.pair_with(&addr, ui))
    };
    let first = dial();
    wait_until(|| !ui.polled.lock().unwrap().is_empty());
    let old = ui.shown.lock().unwrap()[0];
    a.close_pairing();
    assert!(first.join().unwrap().is_err());
    ui.decisions.lock().unwrap().insert(old, Decision::Accept);
    let second = dial();
    wait_until(|| ui.shown.lock().unwrap().len() == 2);
    let current = ui.shown.lock().unwrap()[1];
    assert_ne!(old, current);
    wait_until(|| ui.polled.lock().unwrap().contains(&current));
    ui.decisions.lock().unwrap().insert(current, Decision::Reject);
    assert_eq!(second.join().unwrap().unwrap_err().code, NetErrorCode::CodeRejected);
    assert!(ui.decisions.lock().unwrap().contains_key(&old));
    assert!(a.peers().is_empty() && b.peers().is_empty());
}

#[test]
fn old_window_cannot_store_release_or_charge_a_new_window() {
    let dir = TempDir::new().unwrap();
    let peers = PeerStore::load_or_create(dir.path()).unwrap();
    let gate = PairingGate::default();
    let open = || gate.open(RecordingUi::deferred(), Duration::from_secs(5), 1, Secret::random().unwrap());
    open();
    let old_generation = gate.window_generation();
    let old_op = ConnGuard::for_test();
    let old = gate.begin(&old_op, PairRequest::Incoming { generation: old_generation, by_code: false }).unwrap();
    gate.close();
    open();
    let current = gate.window_generation();
    assert_ne!(current, old_generation);
    let op = ConnGuard::for_test();
    assert_eq!(
        gate.begin(&op, PairRequest::Incoming { generation: old_generation, by_code: false }).err().unwrap().code,
        NetErrorCode::PairingClosed
    );
    let active = gate.begin(&op, PairRequest::Incoming { generation: current, by_code: false }).unwrap();
    let record = loopback_record("peer", &Identity::generate_new().unwrap(), "127.0.0.1:1234".parse().unwrap());
    assert_eq!(old.store(&peers, record.clone()).unwrap_err().code, NetErrorCode::PairingClosed);
    drop(old);
    assert!(peers.list().is_empty());
    assert!(gate.is_open());
    let third = ConnGuard::for_test();
    assert_eq!(gate.begin(&third, PairRequest::Incoming { generation: current, by_code: false }).err().unwrap().code, NetErrorCode::Busy);
    active.store(&peers, record.clone()).unwrap();
    assert!(!gate.is_open());
    assert_eq!(peers.list(), vec![record]);
}

#[test]
fn replacement_disconnects_old_sync_and_rejects_stale_metadata() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let dc = TempDir::new().unwrap();
    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let a = Arc::new(make_service_with_id(&da, "phone", "A", test_limits(), MockSyncEngine::new(vec![])));
    let engine = MockSyncEngine::with_blocking_apply(vec![2], entered.clone(), gate.clone());
    let b = make_service(&db, "B", test_limits(), engine.clone());
    let c = make_service_with_id(&dc, "phone", "C", test_limits(), MockSyncEngine::new(vec![]));
    b.start().unwrap();
    pair_services(&a, &b);
    let old = b.peers()[0].clone();
    let (client, target) = (a.clone(), b.device_id().to_string());
    let active = thread::spawn(move || client.sync_with(&target, None));
    wait_until(|| *entered.0.lock().unwrap());
    pair_services(&c, &b);
    wait_until(|| active.is_finished());
    assert!(active.join().unwrap().is_err());
    assert_eq!(engine.applied_count(), 0);
    release(&gate);
    wait_until(|| engine.applied_count() == 1);
    let new = b.peers()[0].clone();
    assert_eq!(new.fingerprint, c.identity().fingerprint());
    assert_eq!(new.platform, std::env::consts::OS);
    assert_eq!(c.peers()[0].platform, std::env::consts::OS);
    let store = PeerStore::load_or_create(db.path()).unwrap();
    assert!(!store.update_last_address("phone", &old.fingerprint, "127.0.0.1:1".into()).unwrap());
    assert!(!store.update_last_sync("phone", &old.fingerprint, 42).unwrap());
    assert_eq!(store.list(), vec![new.clone()]);
    let mut legacy = serde_json::to_value(&new).unwrap();
    legacy.as_object_mut().unwrap().remove("platform");
    assert_eq!(serde_json::from_value::<PeerRecord>(legacy).unwrap().platform, "");
}

#[test]
fn same_fingerprint_with_changed_id_closes_previous_connection() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let a = make_service_with_id(&da, "original", "A", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&db, "B", test_limits(), MockSyncEngine::new(vec![]));
    let port = b.start().unwrap();
    pair_services(&a, &b);
    let mut open = raw_client(port, test_permissive_client_config(a.identity()));
    assert_eq!(test_read_wire(&mut open).0, MSG_HELLO);
    let renamed = make_service_with_id(&da, "changed", "A", test_limits(), MockSyncEngine::new(vec![]));
    pair_services(&renamed, &b);
    open.sock.set_read_timeout(Some(Duration::from_millis(700))).unwrap();
    assert_remote_close(&mut open.sock);
    assert_eq!(b.peers().len(), 1);
    assert_eq!(b.peers()[0].device_id, "changed");
}

fn assert_remote_close(socket: &mut TcpStream) {
    use std::io::ErrorKind;
    match socket.read(&mut [0; 1]) {
        Ok(0) => (),
        Err(e) if matches!(e.kind(), ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted) => (),
        other => panic!("expected socket shutdown, got {other:?}"),
    }
}

#[test]
fn stop_unpair_and_close_interrupt_outgoing_handshakes() {
    for action in ["stop-pair", "close", "stop-sync", "unpair", "unpair-pair"] {
        let dir = TempDir::new().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let record = loopback_record("peer", &Identity::generate_new().unwrap(), addr);
        PeerStore::load_or_create(dir.path()).unwrap().add(record.clone()).unwrap();
        let a = Arc::new(make_service(&dir, "A", test_limits(), MockSyncEngine::new(vec![])));
        let client = a.clone();
        let worker = thread::spawn(move || {
            if matches!(action, "stop-pair" | "close" | "unpair-pair") {
                client.pair_with(&addr.to_string(), RecordingUi::deferred()).map(|_| ())
            } else {
                client.sync_with("peer", None).map(|_| ())
            }
        });
        let (mut tcp, _) = listener.accept().unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut header = [0; 5];
        tcp.read_exact(&mut header).unwrap();
        assert_eq!(header[0], 22);
        let mut body = vec![0; u16::from_be_bytes([header[3], header[4]]) as usize];
        tcp.read_exact(&mut body).unwrap();
        let now = Instant::now();
        match action {
            "unpair" | "unpair-pair" => assert!(a.unpair("peer").unwrap()),
            "close" => a.close_pairing(),
            _ => a.stop(),
        }
        assert!(worker.join().unwrap().is_err());
        assert_remote_close(&mut tcp);
        assert!(now.elapsed() < Duration::from_secs(1), "{action} did not interrupt handshake");
        if action.starts_with("stop") {
            assert_eq!(a.pair_with("bad address", RecordingUi::deferred()).unwrap_err().code, NetErrorCode::Unreachable);
            assert_eq!(a.sync_with("missing", None).unwrap_err().code, NetErrorCode::Unreachable);
            assert!(a.addresses_for(&record, None).is_empty());
            assert!(a.browse_pairable().is_empty());
            a.start().unwrap();
            assert_eq!(a.addresses_for(&record, None), vec![addr]);
        }
    }
}

#[test]
fn stop_detaches_blocked_apply_and_worker_sends_nothing_afterwards() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let receiver = MockSyncEngine::new(vec![1]);
    let blocked = MockSyncEngine::with_blocking_apply(vec![2], entered.clone(), gate.clone());
    let a = Arc::new(make_service(&da, "A", test_limits(), receiver.clone()));
    let b = make_service(&db, "B", test_limits(), blocked.clone());
    b.start().unwrap();
    pair_services(&a, &b);
    let (client, id) = (a.clone(), b.device_id().to_owned());
    let t = thread::spawn(move || client.sync_with(&id, None));
    wait_until(|| *entered.0.lock().unwrap());
    let start = Instant::now();
    b.stop();
    let elapsed = start.elapsed();
    assert!(elapsed < Duration::from_millis(2100), "stop took {elapsed:?}");
    assert_eq!(blocked.applied_count(), 0);
    assert!(t.join().unwrap().is_err());
    release(&gate);
    wait_until(|| blocked.applied_count() == 1);
    assert_eq!(receiver.applied_count(), 0);
    assert!(b.peers()[0].last_sync_at.is_none());
}

#[test]
fn unauthenticated_alert_and_garbage_are_unreachable_and_fall_back() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let a = make_service_with_id(&da, "client", "A", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&db, "B", test_limits(), MockSyncEngine::new(vec![]));
    b.start().unwrap();
    pair_services(&a, &b);
    drop(a);
    for bytes in [[21, 3, 3, 0, 2, 2, 48], [0xff, 0xff, 0xff, 0, 2, 0, 0]] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let store = PeerStore::load_or_create(da.path()).unwrap();
        store.update_last_address(b.device_id(), b.identity().fingerprint(), addr.to_string()).unwrap();
        let server = thread::spawn(move || {
            for _ in 0..2 {
                let (mut tcp, _) = listener.accept().unwrap();
                tcp.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                assert!(tcp.read(&mut [0; 4096]).unwrap() > 0);
                tcp.write_all(&bytes).unwrap();
                let _ = tcp.read(&mut [0; 64]);
            }
        });
        let a = make_service_with_id(&da, "client", "A", test_limits(), MockSyncEngine::new(vec![]));
        assert_eq!(a.sync_with(b.device_id(), None).unwrap_err().code, NetErrorCode::Unreachable);
        assert!(a.sync_with(b.device_id(), Some(&address(&b))).is_ok());
        server.join().unwrap();
    }
}

#[test]
fn bounded_discovery_reserves_saved_and_typed_addresses() {
    use super::discovery::{MAX_ADDRESSES, collect_address, merge_addresses};
    let addr = |port| SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut found = Vec::new();
    for port in 1..=1000 {
        collect_address(&mut found, SocketAddr::from((Ipv6Addr::LOCALHOST, port)));
        collect_address(&mut found, addr(port));
        collect_address(&mut found, addr(port));
        assert!(found.len() <= MAX_ADDRESSES);
    }
    assert_eq!(found, (1..=8).map(addr).collect::<Vec<_>>());
    let merged = merge_addresses(found.clone(), vec![addr(80)], vec![addr(90)]);
    assert_eq!(merged, [1, 2, 3, 4, 5, 6, 80, 90].map(addr));
    assert_eq!(merge_addresses(found.clone(), vec![addr(1)], vec![addr(90)]), [2, 3, 4, 5, 6, 7, 1, 90].map(addr));
    assert_eq!(merge_addresses(vec![], found, vec![addr(90)]), [1, 2, 3, 4, 5, 6, 7, 90].map(addr));
}

#[test]
fn one_sided_unpair_allows_pairing_again_in_both_directions() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let a = make_service(&da, "A", test_limits(), MockSyncEngine::new(vec![]));
    let b = make_service(&db, "B", test_limits(), MockSyncEngine::new(vec![]));
    a.start().unwrap();
    b.start().unwrap();
    pair_services(&a, &b);
    for (client, server) in [(&a, &b), (&b, &a)] {
        assert!(a.unpair(b.device_id()).unwrap());
        assert_eq!(client.pair_with(&address(server), RecordingUi::deferred()).unwrap_err().code, NetErrorCode::PairingClosed);
        let (left, right) = pair_services(client, server);
        assert_eq!(left, right);
        assert_eq!(a.peers().len(), 1);
        assert_eq!(b.peers().len(), 1);
        assert!(client.sync_with(server.device_id(), None).is_ok());
    }
}

#[test]
fn invalid_hello_intent_never_takes_the_slot_or_charges_a_failure() {
    let dir = TempDir::new().unwrap();
    let limits = Limits { pairing_max_failures: 1, ..test_limits() };
    let b = make_service(&dir, "B", limits, MockSyncEngine::new(vec![]));
    let port = b.start().unwrap();
    b.open_pairing(RecordingUi::deferred()).unwrap();
    let client = Identity::generate_new().unwrap();
    let config = test_permissive_client_config(&client);
    let mut pending = raw_client(port, config.clone());
    assert_eq!(test_read_wire(&mut pending).0, MSG_HELLO);
    for intent in [None, Some("invalid")] {
        let mut tls = raw_client(port, config.clone());
        assert_eq!(test_read_wire(&mut tls).0, MSG_HELLO);
        let mut hello = serde_json::to_value(Hello::new("id".into(), "name", "linux", None)).unwrap();
        if let Some(value) = intent {
            hello["intent"] = value.into();
        }
        test_write_wire(&mut tls, MSG_HELLO, &serde_json::to_vec(&hello).unwrap());
        let (kind, body) = test_read_wire(&mut tls);
        assert_eq!(kind, MSG_ERROR);
        assert_eq!(serde_json::from_slice::<ErrorPayload>(&body).unwrap().code, NetErrorCode::Protocol);
        assert!(b.is_pairing_open());
    }
    let da = TempDir::new().unwrap();
    let a = make_service(&da, "A", test_limits(), MockSyncEngine::new(vec![]));
    b.open_pairing(RecordingUi::fixed(Decision::Accept)).unwrap();
    let hello = serde_json::json!({"protocol":1,"device_id":"id","name":"old","platform":"linux","intent":"pair"});
    test_write_wire(&mut pending, MSG_HELLO, &serde_json::to_vec(&hello).unwrap());
    let (kind, body) = test_read_wire(&mut pending);
    assert_eq!(kind, MSG_ERROR);
    assert_eq!(serde_json::from_slice::<ErrorPayload>(&body).unwrap().code, NetErrorCode::PairingClosed);
    a.pair_with(&address(&b), RecordingUi::fixed(Decision::Accept)).unwrap();
}

#[test]
fn busy_releases_slot_for_reverse_sync_then_retries() {
    let da = TempDir::new().unwrap();
    let db = TempDir::new().unwrap();
    let engine = MockSyncEngine::new(vec![]);
    let a = Arc::new(make_service(&da, "A", test_limits(), engine.clone()));
    let b = make_service(&db, "B", test_limits(), MockSyncEngine::new(vec![]));
    a.start().unwrap();
    let port = b.start().unwrap();
    pair_services(&a, &b);
    // Hold B's incoming slot with a real session until the other client receives Busy.
    let mut held = raw_client(port, test_permissive_client_config(a.identity()));
    assert_eq!(test_read_wire(&mut held).0, MSG_HELLO);
    let hello = serde_json::json!({"protocol":1,"device_id":a.device_id(),"name":"A","platform":"linux","intent":"sync"});
    test_write_wire(&mut held, MSG_HELLO, &serde_json::to_vec(&hello).unwrap());
    test_write_wire(&mut held, MSG_SYNC_START, br#"{"cursor":null}"#);
    assert_eq!(test_read_wire(&mut held).0, MSG_SYNC_START);
    let (client, id) = (a.clone(), b.device_id().to_string());
    let now = Instant::now();
    let t = thread::spawn(move || client.sync_with(&id, None));
    wait_until(|| !engine.events().is_empty());
    wait_until(|| !a.sync_in_progress(b.device_id()));
    assert!(!t.is_finished());
    drop(held);
    wait_until(|| !b.sync_in_progress(a.device_id()));
    b.sync_with(a.device_id(), None).unwrap();
    t.join().unwrap().unwrap();
    assert!(now.elapsed() >= Duration::from_millis(200));
    assert_eq!(engine.applied_count(), 2);
}

#[test]
fn busy_retries_are_limited_to_three_and_wait_is_cancellable() {
    for cancel in [false, true] {
        let dir = TempDir::new().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let server = Identity::generate_new().unwrap();
        let cfg = test_permissive_server_config(&server);
        let peer = loopback_record("peer", &server, listener.local_addr().unwrap());
        PeerStore::load_or_create(dir.path()).unwrap().add(peer).unwrap();
        let a = Arc::new(make_service(&dir, "A", test_limits(), MockSyncEngine::new(vec![])));
        let client = a.clone();
        let (tx, rx) = mpsc::channel();
        let t = thread::spawn(move || tx.send(client.sync_with("peer", None)).unwrap());
        listener.set_nonblocking(true).unwrap();
        let mut count = 0;
        let start = Instant::now();
        let result = loop {
            if let Ok(res) = rx.try_recv() {
                break res;
            }
            assert!(start.elapsed() < Duration::from_secs(8));
            let Ok((tcp, _)) = listener.accept() else {
                thread::sleep(Duration::from_millis(5));
                continue;
            };
            tcp.set_nonblocking(false).unwrap();
            count += 1;
            assert!(count <= 4);
            let mut tls = StreamOwned::new(ServerConnection::new(cfg.clone()).unwrap(), tcp);
            test_write_wire(&mut tls, MSG_HELLO, &serde_json::to_vec(&Hello::new("peer".into(), "B", "linux", None)).unwrap());
            assert_eq!(test_read_wire(&mut tls).0, MSG_HELLO);
            assert_eq!(test_read_wire(&mut tls).0, MSG_SYNC_START);
            test_write_wire(&mut tls, MSG_ERROR, &serde_json::to_vec(&ErrorPayload { code: NetErrorCode::Busy }).unwrap());
            if cancel {
                wait_until(|| !a.sync_in_progress("peer"));
                a.stop();
                break rx.recv_timeout(Duration::from_millis(500)).unwrap();
            }
        };
        t.join().unwrap();
        if cancel {
            assert_eq!(count, 1);
            assert_eq!(result.unwrap_err().code, NetErrorCode::Unreachable);
        } else {
            assert_eq!(count, 4);
            assert_eq!(result.unwrap_err().code, NetErrorCode::Busy);
            assert!(start.elapsed() >= Duration::from_millis(600));
        }
    }
}

#[test]
fn delta_budget_limits_first_kind_and_credits_only_payload() {
    let limits = Limits {
        max_pairing_bytes: 4,
        max_control_bytes: 8,
        max_delta_bytes: 150,
        delta_grace_period: Duration::from_millis(400),
        delta_min_bytes_per_sec: 1000,
        ..test_limits()
    };
    for (kind, len, allowed) in [
        (MSG_SYNC_DELTA, 150, true),
        (MSG_SYNC_DELTA, 151, false),
        (MSG_SYNC_START, 9, false),
        (MSG_ERROR, 9, false),
        (0x99, 9, false),
        (MSG_PAIR_NONCE_A, 5, false),
        (0x99, 8, true),
    ] {
        let mut bytes = Vec::new();
        write_message_with_io(&mut bytes, kind, &vec![0; len], 5, false).unwrap();
        let res = read_message_with_io(&mut bytes.as_slice(), ReadBudget::delta(&limits), |_, _| {});
        if allowed {
            assert_eq!(res.unwrap().body.len(), len);
        } else {
            assert_eq!(res.unwrap_err().code, NetErrorCode::Protocol);
        }
    }
    // 100 one-byte payloads, 600 bytes of headers. Crediting the headers would
    // extend the deadline beyond the initial 400ms grace even at 1,000 B/s.
    let mut bytes = Vec::new();
    write_message_with_io(&mut bytes, MSG_SYNC_DELTA, &[0; 100], 3, false).unwrap();
    assert_eq!(bytes.len(), 700);
    let budget = ReadBudget::delta(&limits);
    let mut deadlines = Vec::new();
    let msg = read_message_with_io(&mut bytes.as_slice(), budget, |_, d| deadlines.push(d)).unwrap();
    assert_eq!(msg.body.len(), 100);
    assert_eq!(deadlines.len(), 101);
    assert!(deadlines.iter().all(|&d| d == budget.deadline));
}

#[test]
fn revoked_peer_gets_neither_client_hello_nor_exported_delta() {
    struct RevokingEngine<'a>(&'a PeerStore);
    impl SyncEngine for RevokingEngine<'_> {
        fn cursor(&self, _: &str) -> AppResult<Option<Cursor>> {
            Ok(None)
        }
        fn export(&self, _: Option<&Cursor>) -> AppResult<Vec<u8>> {
            assert!(self.0.remove("peer").unwrap().is_some());
            Ok(vec![1, 2, 3])
        }
        fn apply(&self, _: &str, _: &[u8]) -> AppResult<ApplyOutcome> {
            panic!("a revoked session cannot apply")
        }
    }
    for revoke_before_hello in [true, false] {
        let dir = TempDir::new().unwrap();
        let peers = PeerStore::load_or_create(dir.path()).unwrap();
        let server = Identity::generate_new().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let record = loopback_record("peer", &server, addr);
        peers.add(record.clone()).unwrap();
        let t = thread::spawn(move || {
            let (tcp, _) = listener.accept().unwrap();
            let mut tls = StreamOwned::new(ServerConnection::new(test_permissive_server_config(&server)).unwrap(), tcp);
            test_write_wire(&mut tls, MSG_HELLO, &serde_json::to_vec(&Hello::new("peer".into(), "B", "linux", None)).unwrap());
            if !revoke_before_hello {
                assert_eq!(test_read_wire(&mut tls).0, MSG_HELLO);
                assert_eq!(test_read_wire(&mut tls).0, MSG_SYNC_START);
                test_write_wire(&mut tls, MSG_SYNC_START, br#"{"cursor":null}"#);
            }
            tls.sock.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            assert_eq!(tls.read(&mut [0; 1]).unwrap(), 0, "received data after revocation");
        });
        let deadline = Instant::now() + Duration::from_secs(3);
        let op = ConnGuard::for_test();
        let mut conn = connect_sync(addr, &Identity::generate_new().unwrap(), record, test_limits(), &op, deadline).unwrap();
        if revoke_before_hello {
            peers.remove("peer").unwrap();
        }
        let hello = Hello::new("client".into(), "A", "linux", None);
        let err = super::session::run_client_sync(&mut conn, &hello, &peers, &RevokingEngine(&peers), deadline, addr).unwrap_err();
        assert_eq!(err.code, NetErrorCode::NotPaired);
        conn.close_gracefully();
        t.join().unwrap();
    }
}

fn code_pair() -> (TempDir, TempDir, SyncService, SyncService) {
    let (pc_dir, phone_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let pc = make_service(&pc_dir, "Home PC", test_limits(), MockSyncEngine::new(vec![]));
    let phone = make_service(&phone_dir, "My Phone", test_limits(), MockSyncEngine::new(vec![]));
    pc.start().unwrap();
    (pc_dir, phone_dir, pc, phone)
}

#[test]
fn scanned_code_pairs_once_without_showing_a_comparison_code() {
    let (_a, _b, pc, phone) = code_pair();
    let ui = RecordingUi::deferred();
    let invite = Invite::parse(&pc.open_pairing(ui.clone()).unwrap().encode()).unwrap();
    let record = phone.pair_with_code(&invite, ui.clone()).unwrap();
    assert_eq!((record.device_id.as_str(), record.name.as_str()), (pc.device_id(), "Home PC"));
    wait_until(|| !pc.is_pairing_open());
    assert_eq!(pc.peers()[0].fingerprint, phone.identity().fingerprint());
    assert!(ui.last_code().is_none());

    // Nobody else can use the same code, not even while a new window is open.
    let other_dir = TempDir::new().unwrap();
    let other = make_service(&other_dir, "Stranger", test_limits(), MockSyncEngine::new(vec![]));
    assert_eq!(other.pair_with_code(&invite, ui.clone()).unwrap_err().code, NetErrorCode::CodeExpired);
    pc.open_pairing(ui.clone()).unwrap();
    assert_eq!(other.pair_with_code(&invite, ui).unwrap_err().code, NetErrorCode::CodeExpired);
    assert_eq!(pc.peers().len(), 1);
    assert!(other.peers().is_empty());
}

#[test]
fn wrong_secrets_never_pair_and_cannot_close_the_window() {
    let (_a, _b, pc, phone) = code_pair();
    let ui = RecordingUi::deferred();
    let good = pc.open_pairing(ui.clone()).unwrap();
    let wrong = Invite { secret: Secret::random().unwrap(), ..good.clone() };
    for _ in 0..6 {
        assert_eq!(phone.pair_with_code(&wrong, ui.clone()).unwrap_err().code, NetErrorCode::CodeExpired);
        wait_until(|| !pc.pairing_busy());
    }
    assert!(pc.peers().is_empty() && phone.peers().is_empty());
    phone.pair_with_code(&good, ui).unwrap();
}

#[test]
fn silent_scanners_cannot_take_every_connection() {
    let (_a, _b, pc, _phone) = code_pair();
    let invite = pc.open_pairing(RecordingUi::deferred()).unwrap();
    let dir = TempDir::new().unwrap();
    let id = Identity::load_or_create(dir.path()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    let silent = || -> super::error::NetResult<_> {
        let mut conn =
            connect_pairing(invite.addresses[0], &id, test_limits(), &ConnGuard::for_test(), deadline, Some(&invite.fingerprint))?;
        conn.read_hello(deadline)?;
        conn.write_hello(Intent::Code, &Hello::new(Uuid::new_v4().to_string(), "Silent", "android", None), deadline)?;
        Ok(conn)
    };
    let _held = (silent().unwrap(), silent().unwrap());
    thread::sleep(Duration::from_millis(100));
    assert!(silent().is_err(), "a third unproven connection from one address is refused");
}

#[test]
fn a_code_dies_with_its_window() {
    let (_a, _b, pc, phone) = code_pair();
    let ui = RecordingUi::deferred();
    let invite = pc.open_pairing(ui.clone()).unwrap();
    pc.close_pairing();
    assert_eq!(phone.pair_with_code(&invite, ui.clone()).unwrap_err().code, NetErrorCode::CodeExpired);
    let renewed = pc.open_pairing(ui.clone()).unwrap();
    assert_ne!(renewed.encode(), invite.encode());
    phone.pair_with_code(&renewed, ui).unwrap();
}

#[test]
fn a_different_computer_at_the_address_never_gets_the_secret() {
    let (_a, _b, pc, phone) = code_pair();
    let ui = RecordingUi::deferred();
    let (impostor_dir, real_dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let real = make_service(&real_dir, "Real PC", test_limits(), MockSyncEngine::new(vec![]));
    let impostor = make_service(&impostor_dir, "Impostor", test_limits(), MockSyncEngine::new(vec![]));
    impostor.start().unwrap();
    impostor.open_pairing(ui.clone()).unwrap();
    let addr = |s: &SyncService| address(s).parse().unwrap();

    let mut invite = pc.open_pairing(ui.clone()).unwrap();
    invite.fingerprint = real.identity().fingerprint_bytes();
    assert_eq!(phone.pair_with_code(&invite, ui.clone()).unwrap_err().code, NetErrorCode::Unreachable);
    assert!(pc.peers().is_empty() && phone.peers().is_empty());

    // A stale address is skipped and the right computer behind it still pairs.
    let mut invite = pc.open_pairing(ui.clone()).unwrap();
    invite.addresses = vec![addr(&impostor), addr(&pc)];
    assert_eq!(phone.pair_with_code(&invite, ui).unwrap().device_id, pc.device_id());
    assert!(impostor.peers().is_empty());
}

#[test]
fn a_silent_scanner_holds_no_slot_and_both_ways_work_in_one_window() {
    let (_a, _b, pc, phone) = code_pair();
    let ui = RecordingUi::fixed(Decision::Accept);
    let invite = pc.open_pairing(ui.clone()).unwrap();

    let idle_dir = TempDir::new().unwrap();
    let idle_id = Identity::load_or_create(idle_dir.path()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut idle =
        connect_pairing(invite.addresses[0], &idle_id, test_limits(), &ConnGuard::for_test(), deadline, Some(&invite.fingerprint)).unwrap();
    idle.read_hello(deadline).unwrap();
    idle.write_hello(Intent::Code, &Hello::new(Uuid::new_v4().to_string(), "Idle", "android", None), deadline).unwrap();
    thread::sleep(Duration::from_millis(200));
    assert!(!pc.pairing_busy());
    assert!(pc.is_pairing_open());

    // The same window also takes a phone that found the computer by name.
    phone.pair_with(&address(&pc), ui).unwrap();
    wait_until(|| pc.peers().len() == 1);
}

#[test]
fn scanning_your_own_code_is_refused() {
    let (_a, _b, pc, _phone) = code_pair();
    let ui = RecordingUi::deferred();
    let invite = pc.open_pairing(ui.clone()).unwrap();
    assert!(pc.pair_with_code(&invite, ui).is_err());
    assert!(pc.peers().is_empty());
}

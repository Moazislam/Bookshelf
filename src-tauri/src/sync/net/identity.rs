use std::fmt;
use std::fmt::Write as _;
use std::fs;
use std::io::{self, Write};
use std::path::Path;

use rcgen::{CertificateParams, DistinguishedName as RcgenDn, DnType, KeyPair, PKCS_ECDSA_P256_SHA256};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use rustls::server::ParsedCertificate;
use rustls::sign::CertifiedKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use super::error::{NetError, NetErrorCode, NetResult};
use super::tls::ring_provider;

const IDENTITY_FILE: &str = "identity.json";

#[derive(Serialize, Deserialize)]
struct StoredIdentity {
    cert_der_hex: String,
    key_der_hex: String,
}

/// Persistent local device identity backed by a self-signed ECDSA P-256 certificate.
pub struct Identity {
    cert_der: CertificateDer<'static>,
    key_der: PrivateKeyDer<'static>,
    fingerprint: String,
    fingerprint_bytes: [u8; 32],
}

impl Clone for Identity {
    fn clone(&self) -> Self {
        Self {
            cert_der: self.cert_der.clone(),
            key_der: self.key_der.clone_key(),
            fingerprint: self.fingerprint.clone(),
            fingerprint_bytes: self.fingerprint_bytes,
        }
    }
}

impl fmt::Debug for Identity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Never include private key bytes in Debug output.
        f.debug_struct("Identity").field("fingerprint", &self.fingerprint).field("key_der", &"[REDACTED]").finish()
    }
}

impl Identity {
    /// Loads `<dir>/identity.json`, or creates and atomically persists a new identity if missing.
    ///
    /// A damaged or unreadable file returns an error and is never silently overwritten,
    /// because replacing the key would break every existing pairing.
    pub fn load_or_create(dir: &Path) -> NetResult<Self> {
        fs::create_dir_all(dir).map_err(|_| NetError::new(NetErrorCode::Storage, "failed to create identity directory"))?;
        let path = dir.join(IDENTITY_FILE);

        match fs::read(&path) {
            Ok(bytes) => Self::from_stored_bytes(&bytes),
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                let identity = Self::generate_new()?;
                let stored = StoredIdentity {
                    cert_der_hex: encode_hex(identity.cert_der.as_ref()),
                    key_der_hex: encode_hex(identity.key_der.secret_der()),
                };
                let json = serde_json::to_vec_pretty(&stored)
                    .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to serialize sync identity"))?;

                match write_atomic_noclobber(dir, &path, &json, true) {
                    Ok(()) => Ok(identity),
                    Err(WriteAtomicError::AlreadyExists) => {
                        // Another thread created the file concurrently; load the persisted identity.
                        let bytes =
                            fs::read(&path).map_err(|_| NetError::new(NetErrorCode::Storage, "sync identity file could not be read"))?;
                        Self::from_stored_bytes(&bytes)
                    }
                    Err(WriteAtomicError::Failed(err)) => Err(err),
                }
            }
            Err(_) => Err(NetError::new(NetErrorCode::Storage, "sync identity file could not be read")),
        }
    }

    /// Generates a fresh in-memory identity without touching disk.
    pub(crate) fn generate_new() -> NetResult<Self> {
        let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)
            .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to generate P-256 key pair"))?;

        // Certificate carries no personal or host name.
        let mut params = CertificateParams::new(vec!["bookshelf.local".to_string()])
            .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to build certificate parameters"))?;
        let mut dn = RcgenDn::new();
        dn.push(DnType::CommonName, "BookShelf");
        params.distinguished_name = dn;

        let cert =
            params.self_signed(&key_pair).map_err(|_| NetError::new(NetErrorCode::Storage, "failed to self-sign device certificate"))?;

        let cert_der: CertificateDer<'static> = cert.into();
        let key_der = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_pair.serialize_der()));

        Self::from_parts(cert_der, key_der)
    }

    fn from_stored_bytes(bytes: &[u8]) -> NetResult<Self> {
        let stored: StoredIdentity = serde_json::from_slice(bytes)
            .map_err(|_| NetError::new(NetErrorCode::Storage, "sync identity file is damaged and cannot be parsed"))?;

        let cert_bytes = decode_hex(&stored.cert_der_hex)
            .ok_or_else(|| NetError::new(NetErrorCode::Storage, "sync identity file contains damaged certificate data"))?;
        let key_bytes = decode_hex(&stored.key_der_hex)
            .ok_or_else(|| NetError::new(NetErrorCode::Storage, "sync identity file contains damaged key data"))?;

        let cert_der = CertificateDer::from(cert_bytes);
        let key_der = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_bytes));

        Self::from_parts(cert_der, key_der)
    }

    fn from_parts(cert_der: CertificateDer<'static>, key_der: PrivateKeyDer<'static>) -> NetResult<Self> {
        // Validate X.509 structure and confirm the private key matches the certificate.
        let _ = ParsedCertificate::try_from(&cert_der)
            .map_err(|_| NetError::new(NetErrorCode::Storage, "sync identity certificate is damaged"))?;
        let provider = ring_provider();
        let _ = CertifiedKey::from_der(vec![cert_der.clone()], key_der.clone_key(), &provider)
            .map_err(|_| NetError::new(NetErrorCode::Storage, "sync identity key does not match certificate"))?;

        let fingerprint_bytes = sha256_bytes(cert_der.as_ref());
        let fingerprint = encode_hex(&fingerprint_bytes);

        Ok(Self { cert_der, key_der, fingerprint, fingerprint_bytes })
    }

    /// Lowercase 64-character hex SHA-256 fingerprint of the certificate DER.
    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    /// Raw 32-byte SHA-256 digest of the certificate DER.
    pub fn fingerprint_bytes(&self) -> [u8; 32] {
        self.fingerprint_bytes
    }

    /// First 16 lowercase hex characters of the certificate fingerprint (used in mDNS TXT).
    pub fn short_id(&self) -> &str {
        self.fingerprint().get(..16).unwrap_or(self.fingerprint())
    }

    pub fn cert_der(&self) -> &CertificateDer<'static> {
        &self.cert_der
    }

    pub(crate) fn key_der(&self) -> PrivateKeyDer<'static> {
        self.key_der.clone_key()
    }
}

/// Computes the raw 32-byte SHA-256 digest of a byte slice.
pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(data);
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    out
}

/// Computes the lowercase 64-character hex SHA-256 fingerprint of a certificate DER.
pub fn sha256_fingerprint(cert_der: &[u8]) -> String {
    encode_hex(&sha256_bytes(cert_der))
}

/// Validates that a `device_id` is 1 to 64 ASCII characters in `[0-9a-zA-Z-]`.
pub fn validate_device_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Trims a device name, removes control and bidirectional-override characters, and caps it at 64 chars.
pub fn sanitize_device_name(raw: &str) -> String {
    let filtered: String = raw.chars().filter(|&ch| !ch.is_control() && !is_bidi_control(ch)).collect();
    let trimmed = filtered.trim();
    let capped: String = trimmed.chars().take(64).collect();
    capped.trim_end().to_string()
}

fn is_bidi_control(ch: char) -> bool {
    matches!(ch, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
}

pub(crate) fn encode_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().saturating_mul(2));
    for &b in bytes {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub(crate) fn decode_hex(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    let (pairs, remainder) = bytes.as_chunks::<2>();
    if !remainder.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(pairs.len());
    for &[high, low] in pairs {
        let hi = hex_nibble(high)?;
        let lo = hex_nibble(low)?;
        out.push((hi << 4) | lo);
    }
    Some(out)
}

pub(crate) fn decode_hex_32(input: &str) -> Option<[u8; 32]> {
    let vec = decode_hex(input)?;
    if vec.len() != 32 {
        return None;
    }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&vec);
    Some(arr)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

enum WriteAtomicError {
    AlreadyExists,
    Failed(NetError),
}

fn write_temp_file(dir: &Path, bytes: &[u8], mode_0600: bool) -> NetResult<NamedTempFile> {
    let mut tmp = NamedTempFile::new_in(dir).map_err(|_| NetError::new(NetErrorCode::Storage, "failed to create temporary file"))?;

    #[cfg(unix)]
    if mode_0600 {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to set private file permissions"))?;
    }
    #[cfg(not(unix))]
    let _ = mode_0600;

    tmp.write_all(bytes)
        .and_then(|()| tmp.as_file().sync_all())
        .map_err(|_| NetError::new(NetErrorCode::Storage, "failed to write temporary file"))?;
    Ok(tmp)
}

fn write_atomic_noclobber(dir: &Path, path: &Path, bytes: &[u8], mode_0600: bool) -> Result<(), WriteAtomicError> {
    let tmp = write_temp_file(dir, bytes, mode_0600).map_err(WriteAtomicError::Failed)?;
    match tmp.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => Err(WriteAtomicError::AlreadyExists),
        Err(_) => Err(WriteAtomicError::Failed(NetError::new(NetErrorCode::Storage, "failed to persist identity file"))),
    }
}

/// Atomically writes `bytes` to `path` via a temporary file in `dir`.
pub(crate) fn write_atomic(dir: &Path, path: &Path, bytes: &[u8], mode_0600: bool) -> NetResult<()> {
    let tmp = write_temp_file(dir, bytes, mode_0600)?;
    tmp.persist(path).map_err(|_| NetError::new(NetErrorCode::Storage, "failed to atomically replace storage file"))?;
    Ok(())
}

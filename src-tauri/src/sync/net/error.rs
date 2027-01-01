use std::fmt;
use std::io;

use rustls::AlertDescription;
use serde::{Deserialize, Serialize};

use crate::error::AppError;

/// Fixed error codes shared across the network layer and sent over the wire.
/// Wire errors carry only this code so local paths or internal details never leak.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum NetErrorCode {
    NotFound,
    Unreachable,
    NotPaired,
    PairingClosed,
    CodeRejected,
    CodeExpired,
    Busy,
    WrongVersion,
    Timeout,
    Protocol,
    Storage,
    ApplyFailed,
}

impl NetErrorCode {
    /// Returns a single plain-English sentence safe to show to the user.
    pub fn user_message(self) -> &'static str {
        match self {
            Self::NotFound => "The requested device was not found.",
            Self::Unreachable => "Could not reach the other device on the local network.",
            Self::NotPaired => "This device is no longer paired. Pair it again.",
            Self::PairingClosed => "The other device is not currently open for pairing.",
            Self::CodeRejected => "Pairing was canceled because the code was not confirmed.",
            Self::CodeExpired => "That code was already used or has expired. Scan the new one on your computer.",
            Self::Busy => "The other device is busy. Try again in a moment.",
            Self::WrongVersion => "Update BookShelf on both devices to sync.",
            Self::Timeout => "The connection timed out before finishing.",
            Self::Protocol => "The sync connection failed because of an unexpected message.",
            Self::Storage => "Could not read or save sync data because the storage file is damaged or inaccessible.",
            Self::ApplyFailed => "The other device could not save the changes.",
        }
    }
}

/// Network and pairing error with a fixed code and diagnostic detail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetError {
    pub code: NetErrorCode,
    pub detail: String,
}

impl NetError {
    pub fn new(code: NetErrorCode, detail: impl Into<String>) -> Self {
        Self { code, detail: detail.into() }
    }

    /// Plain-English message for display to the user.
    pub fn user_message(&self) -> &'static str {
        self.code.user_message()
    }
}

impl fmt::Display for NetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.user_message())
    }
}

impl std::error::Error for NetError {}

impl From<NetError> for AppError {
    fn from(err: NetError) -> Self {
        AppError::Other(err.to_string())
    }
}

pub type NetResult<T> = Result<T, NetError>;

/// Maps a TLS/TCP I/O error into a `NetError`, recognizing certificate rejection alerts.
///
/// In TLS 1.3 the client finishes its handshake before the server verifies the client certificate,
/// so a rejection alert may arrive on the first application read after the handshake.
pub(crate) fn map_tls_io_error(err: io::Error, is_pairing: bool) -> NetError {
    if let Some(tls_err) = err.get_ref().and_then(|e| e.downcast_ref::<rustls::Error>()) {
        return map_rustls_error(tls_err, is_pairing);
    }

    match err.kind() {
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => NetError::new(NetErrorCode::Timeout, "network operation timed out"),
        io::ErrorKind::ConnectionRefused
        | io::ErrorKind::HostUnreachable
        | io::ErrorKind::NetworkUnreachable
        | io::ErrorKind::AddrNotAvailable => NetError::new(NetErrorCode::Unreachable, "could not connect to peer"),
        io::ErrorKind::UnexpectedEof | io::ErrorKind::ConnectionReset | io::ErrorKind::ConnectionAborted | io::ErrorKind::BrokenPipe => {
            NetError::new(NetErrorCode::Unreachable, "connection closed by peer")
        }
        _ => NetError::new(NetErrorCode::Protocol, "transport I/O failed"),
    }
}

/// Maps a `rustls::Error` into a `NetError`.
pub(crate) fn map_rustls_error(err: &rustls::Error, is_pairing: bool) -> NetError {
    match err {
        rustls::Error::AlertReceived(
            AlertDescription::UnknownCA
            | AlertDescription::AccessDenied
            | AlertDescription::CertificateUnknown
            | AlertDescription::BadCertificate
            | AlertDescription::CertificateRequired
            | AlertDescription::CertificateRevoked,
        ) => {
            if is_pairing {
                NetError::new(NetErrorCode::PairingClosed, "peer rejected pairing connection")
            } else {
                NetError::new(NetErrorCode::NotPaired, "peer rejected client certificate")
            }
        }
        rustls::Error::InvalidCertificate(_) | rustls::Error::NoCertificatesPresented => {
            if is_pairing {
                NetError::new(NetErrorCode::Protocol, "invalid peer certificate during pairing")
            } else {
                NetError::new(NetErrorCode::Unreachable, "device at address presented a different certificate")
            }
        }
        _ => NetError::new(NetErrorCode::Protocol, "TLS handshake or record error"),
    }
}

pub(crate) fn is_retryable_timeout(err: &io::Error) -> bool {
    matches!(err.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted)
}

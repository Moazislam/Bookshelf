pub mod discovery;
pub mod error;
pub(crate) mod files;
pub mod frame;
pub mod identity;
pub mod invite;
pub mod pairing;
pub mod peers;
pub mod service;
pub mod session;
pub mod tls;

#[cfg(test)]
mod tests;

pub use error::{NetError, NetErrorCode, NetResult};
pub use identity::sanitize_device_name;
pub use invite::Invite;
pub use pairing::{Decision, PairingUi, PeerInfo};
pub use peers::{PeerRecord, PeerStore};
pub use service::{SyncService, SyncServiceConfig};
pub use session::{ApplyOutcome, Cursor, DirectionOutcome, PreviewCounts, SyncEngine, SyncReport};

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::error::{NetError, NetErrorCode, NetResult};
use super::identity::write_atomic;

const PEERS_FILE: &str = "peers.json";

/// Metadata for one paired remote device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerRecord {
    pub device_id: String,
    pub name: String,
    #[serde(default)]
    pub platform: String,
    pub fingerprint: String,
    pub paired_at: u64,
    pub last_address: Option<String>,
    pub last_sync_at: Option<u64>,
}

/// Thread-safe persistent store of paired devices (`<dir>/peers.json`).
///
/// Every mutation writes atomically to disk before updating in-memory state.
#[derive(Debug)]
pub struct PeerStore {
    dir: PathBuf,
    path: PathBuf,
    peers: Mutex<Vec<PeerRecord>>,
}

impl PeerStore {
    /// Loads `<dir>/peers.json` if present, or initializes an empty store.
    pub fn load_or_create(dir: &Path) -> NetResult<Self> {
        fs::create_dir_all(dir).map_err(|_| NetError::new(NetErrorCode::Storage, "failed to create peer store directory"))?;
        let path = dir.join(PEERS_FILE);

        let peers = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<Vec<PeerRecord>>(&bytes)
                .map_err(|_| NetError::new(NetErrorCode::Storage, "paired devices file is damaged and cannot be parsed"))?,
            Err(err) if err.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(_) => return Err(NetError::new(NetErrorCode::Storage, "paired devices file could not be read")),
        };

        Ok(Self { dir: dir.to_path_buf(), path, peers: Mutex::new(peers) })
    }

    pub fn list(&self) -> Vec<PeerRecord> {
        let guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone()
    }

    pub fn find_by_fingerprint(&self, fingerprint: &str) -> Option<PeerRecord> {
        let guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        guard.iter().find(|p| p.fingerprint == fingerprint).cloned()
    }

    pub fn find_by_device_id(&self, device_id: &str) -> Option<PeerRecord> {
        let guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        guard.iter().find(|p| p.device_id == device_id).cloned()
    }

    /// Replace records that share either identifier.
    #[cfg(test)]
    pub fn add(&self, peer: PeerRecord) -> NetResult<()> {
        self.replace(peer).map(|_| ())
    }

    pub(crate) fn replace(&self, peer: PeerRecord) -> NetResult<Vec<PeerRecord>> {
        let mut guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        let (replaced, mut next): (Vec<_>, Vec<_>) =
            guard.iter().cloned().partition(|old| old.device_id == peer.device_id || old.fingerprint == peer.fingerprint);
        next.push(peer);
        self.persist(&next)?;
        *guard = next;
        Ok(replaced)
    }

    /// Refresh the display name from the authenticated Hello. Never replace
    /// an identity or bring back a peer removed while the session was opening.
    pub(super) fn update_name(&self, peer: &PeerRecord, name: &str) -> NetResult<()> {
        if peer.name == name {
            return Ok(());
        }
        let mut guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();
        let Some(slot) = next.iter_mut().find(|p| p.device_id == peer.device_id && p.fingerprint == peer.fingerprint) else {
            return Ok(());
        };
        slot.name = name.to_owned();
        self.persist(&next)?;
        *guard = next;
        Ok(())
    }

    /// Updates `last_address` for an existing peer. Returns `Ok(false)` if not present.
    pub fn update_last_address(&self, device_id: &str, fingerprint: &str, address: String) -> NetResult<bool> {
        let mut guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();
        let Some(slot) = next.iter_mut().find(|existing| existing.device_id == device_id && existing.fingerprint == fingerprint) else {
            return Ok(false);
        };
        if slot.last_address.as_deref() == Some(address.as_str()) {
            return Ok(true);
        }
        slot.last_address = Some(address);
        self.persist(&next)?;
        *guard = next;
        Ok(true)
    }

    /// Updates `last_sync_at` for an existing peer. Returns `Ok(false)` if not present.
    pub fn update_last_sync(&self, device_id: &str, fingerprint: &str, timestamp: u64) -> NetResult<bool> {
        let mut guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();
        let Some(slot) = next.iter_mut().find(|existing| existing.device_id == device_id && existing.fingerprint == fingerprint) else {
            return Ok(false);
        };
        slot.last_sync_at = Some(timestamp);
        self.persist(&next)?;
        *guard = next;
        Ok(true)
    }

    /// Removes a peer by `device_id`, returning the removed record if it existed.
    pub fn remove(&self, device_id: &str) -> NetResult<Option<PeerRecord>> {
        let mut guard = self.peers.lock().unwrap_or_else(|e| e.into_inner());
        let Some(pos) = guard.iter().position(|existing| existing.device_id == device_id) else {
            return Ok(None);
        };
        let mut next = guard.clone();
        let removed = next.remove(pos);
        self.persist(&next)?;
        *guard = next;
        Ok(Some(removed))
    }

    fn persist(&self, records: &[PeerRecord]) -> NetResult<()> {
        let json =
            serde_json::to_vec_pretty(records).map_err(|_| NetError::new(NetErrorCode::Storage, "failed to serialize paired devices"))?;
        write_atomic(&self.dir, &self.path, &json, false)
    }
}

pub(crate) fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

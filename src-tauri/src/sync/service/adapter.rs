use super::*;
use rusqlite::OptionalExtension;

pub(super) struct Adapter {
    owner: Weak<Controller>,
    // None means permanently closed. A worker that outlived stop cannot
    // accidentally use the connection from a subsequent start.
    pub(super) gate: Mutex<Option<Connection>>,
}

impl Adapter {
    pub(super) fn new(owner: Weak<Controller>, db: Connection) -> Self {
        Self { owner, gate: Mutex::new(Some(db)) }
    }

    pub(super) fn owner(&self) -> AppResult<Arc<Controller>> {
        let owner = self.owner.upgrade().ok_or_else(|| invalid(OFF))?;
        if lock(&owner.inner).settings.restore_pending {
            return Err(invalid(RESTORE));
        }
        Ok(owner)
    }

    pub(super) fn sequence(&self) -> Option<i64> {
        let gate = self.gate.try_lock().ok()?;
        gate.as_ref()?.query_row("SELECT seq FROM sync_state", [], |r| r.get(0)).ok()
    }
}

impl SyncEngine for Adapter {
    fn files(&self) -> Option<&dyn files::FileEngine> {
        Some(self)
    }
    #[cfg(target_os = "android")]
    fn discovery_guard(&self) -> Option<Box<dyn Send>> {
        let owner = self.owner.upgrade()?;
        crate::android::multicast(owner.app.as_ref()?.android()).map(|guard| Box::new(guard) as Box<dyn Send>)
    }

    fn incoming(&self, peer: &PeerRecord) -> NetResult<()> {
        let busy = || NetError::new(NetErrorCode::Busy, "sync paused");
        let owner = self.owner().map_err(|_| busy())?;
        let running = owner.running().map_err(|_| busy())?;
        if !std::ptr::eq(self, running.adapter.as_ref()) {
            return Err(busy());
        }
        owner.begin(&running, &peer.device_id, true)?;
        Ok(())
    }

    fn incoming_finished(&self, peer: &PeerRecord, result: &NetResult<SyncReport>) {
        if let Some(owner) = self.owner.upgrade()
            && let Ok(running) = owner.running()
            && std::ptr::eq(self, running.adapter.as_ref())
        {
            let _ = owner.finish(&running, &peer.device_id, result);
        }
    }

    fn cursor(&self, peer: &str) -> AppResult<Option<Cursor>> {
        let gate = lock(&self.gate);
        let db = gate.as_ref().ok_or_else(|| invalid(OFF))?;
        let owner = self.owner()?;
        let running = owner.running()?;
        let record = paired(&running, peer)?;
        if !approved(&owner, &record) {
            return Ok(None);
        }
        Ok(db
            .query_row("SELECT peer_epoch,seq FROM sync_cursors WHERE peer_device=?1", [peer], |r| {
                Ok(Cursor { epoch: r.get(0)?, seq: r.get(1)? })
            })
            .optional()?)
    }

    fn export(&self, since: Option<&Cursor>) -> AppResult<Vec<u8>> {
        let gate = lock(&self.gate);
        let db = gate.as_ref().ok_or_else(|| invalid(OFF))?;
        self.owner()?;
        let delta = merge::export(db, since.map(|c| (c.epoch.as_str(), c.seq)))?;
        Ok(serde_json::to_vec(&delta)?)
    }

    fn apply(&self, id: &str, bytes: &[u8]) -> AppResult<ApplyOutcome> {
        let mut gate = lock(&self.gate);
        let db = gate.as_mut().ok_or_else(|| invalid(OFF))?;
        let owner = self.owner()?;
        let running = owner.running()?;
        let record = paired(&running, id)?;
        let delta: merge::Delta = serde_json::from_slice(bytes)?;
        if delta.device_id != id {
            return Err(invalid("This change came from a different device."));
        }
        let library = owner.dir.join("library");
        let first = !approved(&owner, &record);
        let decision = lock(&owner.inner).progress.get(id).and_then(|p| Some((p.choice?, p.preview.as_ref()?.removed_keys.clone())));
        let removals = if first {
            None
        } else {
            let outcome = match decision {
                Some((choice, keys)) => merge::apply_decision(db, &delta, &library, &keys, choice == RemovalChoice::Keep)?,
                None => merge::apply(db, &delta, &library, merge::Options::default())?,
            };
            match outcome {
                merge::Outcome::Applied(summary) => {
                    lock(&owner.inner).progress.remove(id);
                    if summary.changed {
                        // Aliases, links and deletes can affect several local IDs.
                        owner.emit("sync-applied", serde_json::json!({ "documents": summary.documents }));
                    }
                    return Ok(ApplyOutcome::Applied { changed: summary.changed });
                }
                merge::Outcome::NeedsConfirmation(n) => Some(n),
            }
        };
        let preview = merge::preview(db, &delta, &library)?;
        let n = removals.unwrap_or(preview.books_removed.len());
        lock(&owner.inner).progress.insert(
            id.into(),
            Progress {
                state: if first { SyncPeerState::FirstMerge } else { SyncPeerState::Removals },
                removals: n,
                preview: Some(preview.into()),
                ..Progress::default()
            },
        );
        owner.changed();
        Ok(ApplyOutcome::NeedsConfirmation { removals: u64::try_from(n).unwrap_or(u64::MAX) })
    }
}

fn paired(running: &Running, id: &str) -> AppResult<PeerRecord> {
    running.service.peers().into_iter().find(|p| p.device_id == id).ok_or_else(|| invalid(NetErrorCode::NotPaired.user_message()))
}

pub(super) fn approved(owner: &Controller, peer: &PeerRecord) -> bool {
    lock(&owner.inner).settings.approved_peers.get(&peer.device_id) == Some(&peer.fingerprint)
}

impl Controller {
    pub(crate) fn decide(&self, id: &str, keep: bool) -> AppResult<SyncStatus> {
        let running = {
            let _transition = lock(&self.lifecycle);
            let running = self.running()?;
            let mut gate = lock(&running.adapter.gate);
            let db = gate.as_mut().ok_or_else(|| invalid(OFF))?;
            let record = paired(&running, id)?;
            let state = lock(&self.inner).progress.get(id).map(|p| p.state);
            match state {
                Some(SyncPeerState::FirstMerge) if !keep => {
                    crate::commands::settings::safety_copy(db, &self.dir, BEFORE_SYNC)?;
                    db.execute("DELETE FROM sync_cursors WHERE peer_device=?1", [id])?;
                    self.update(|s| {
                        s.approved_peers.insert(id.into(), record.fingerprint);
                    })?;
                    lock(&self.inner).progress.entry(id.into()).or_default().choice = Some(RemovalChoice::Approve);
                }
                Some(SyncPeerState::Removals) if approved(self, &record) => {
                    let mut inner = lock(&self.inner);
                    let p = inner.progress.entry(id.into()).or_default();
                    p.choice = Some(if keep { RemovalChoice::Keep } else { RemovalChoice::Approve });
                }
                _ => return Err(invalid("There is no decision waiting for this device.")),
            }
            drop(gate);
            if record.platform == "android" && record.last_address.is_none() {
                // A phone can only initiate. Consume its decision when it next connects.
                return Ok(self.changed());
            }
            running
        };
        // An in-flight session will consume the choice under the gate.
        if running.service.sync_in_progress(id) {
            return Ok(self.changed());
        }
        if let Err(e) = self.sync_one(&running, id, true, false) {
            // The other device dialed first. Its session takes the choice.
            return if running.service.sync_in_progress(id) { Ok(self.changed()) } else { Err(e) };
        }
        // Both deltas were exported before applying. Send the new stamps now.
        if keep && self.preview(id).is_err() {
            self.sync_one(&running, id, true, false)?;
        }
        Ok(self.status())
    }
}

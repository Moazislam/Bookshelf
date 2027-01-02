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

fn plural(n: usize, one: &str, many: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {many}") }
}

fn format_activity_summary(summary: &merge::Summary, first_merge: bool) -> Option<String> {
    if first_merge {
        let mut parts = Vec::new();
        if !summary.books_added.is_empty() {
            parts.push(format!("{} added", plural(summary.books_added.len(), "book", "books")));
        }
        if !summary.books_matched.is_empty() {
            parts.push(format!("{} on both", plural(summary.books_matched.len(), "book", "books")));
        }
        if !summary.books_removed.is_empty() {
            parts.push(format!("{} removed", plural(summary.books_removed.len(), "book", "books")));
        }
        return Some(if parts.is_empty() { "Combined libraries".into() } else { format!("Combined libraries: {}", parts.join(", ")) });
    }
    if !summary.changed {
        return None;
    }
    let mut parts = Vec::new();
    if !summary.books_added.is_empty() {
        parts.push(format!("{} added", plural(summary.books_added.len(), "book", "books")));
    }
    if !summary.books_removed.is_empty() {
        parts.push(format!("{} removed", plural(summary.books_removed.len(), "book", "books")));
    }
    if summary.positions_updated > 0 {
        parts.push(if summary.positions_updated == 1 {
            "reading progress updated".into()
        } else {
            format!("{} reading positions updated", summary.positions_updated)
        });
    }
    if summary.highlights_changed > 0 {
        parts.push(format!("{} updated", plural(summary.highlights_changed, "highlight", "highlights")));
    }
    if summary.notes_changed > 0 {
        parts.push(format!("{} updated", plural(summary.notes_changed, "note", "notes")));
    }
    if summary.bookmarks_changed > 0 {
        parts.push(format!("{} updated", plural(summary.bookmarks_changed, "bookmark", "bookmarks")));
    }
    if summary.books_updated > 0 && summary.books_added.is_empty() {
        parts.push(format!("{} updated", plural(summary.books_updated, "book", "books")));
    }
    if !summary.tags_merged.is_empty() {
        parts.push(format!("{} combined", plural(summary.tags_merged.len(), "tag", "tags")));
    }
    if parts.is_empty() {
        return Some("Library updated".into());
    }
    let joined = parts.join(", ");
    let mut chars = joined.chars();
    let Some(first) = chars.next() else { return None };
    Some(format!("{}{}", first.to_uppercase(), chars.as_str()))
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
        owner.begin(&running, &peer.device_id, true, false)?;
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
        self.apply_with_approval(id, bytes, false)
    }

    fn pending_first_merge_approval(&self, peer_device_id: &str) -> bool {
        let Ok(owner) = self.owner() else { return false };
        let Ok(running) = owner.running() else { return false };
        let Ok(record) = paired(&running, peer_device_id) else { return false };
        lock(&owner.inner).settings.remote_approve_pending.get(peer_device_id) == Some(&record.fingerprint)
    }

    fn last_preview_counts(&self, peer_device_id: &str) -> Option<PreviewCounts> {
        let owner = self.owner().ok()?;
        let inner = lock(&owner.inner);
        let preview = inner.progress.get(peer_device_id)?.preview.as_ref()?;
        Some(PreviewCounts {
            added: preview.added_count,
            matched: preview.books_matched,
            removed: preview.removed_count,
            tags_merged: preview.tags_merged_count,
        })
    }

    fn record_peer_preview(&self, peer_device_id: &str, counts: PreviewCounts) {
        let Ok(owner) = self.owner() else { return };
        let mut inner = lock(&owner.inner);
        let entry = inner.progress.entry(peer_device_id.into()).or_default();
        entry.peer_preview = Some(counts.clone());
        if let Some(preview) = entry.preview.as_mut() {
            preview.peer_preview = Some(counts);
        }
    }

    fn on_sent_applied(&self, peer_device_id: &str, exported_delta: &[u8], sent_approval: bool, sent_pushed: &[files::Book]) {
        let Ok(owner) = self.owner() else { return };
        let Ok(running) = owner.running() else { return };
        let peer_name = running
            .service
            .peers()
            .into_iter()
            .find(|p| p.device_id == peer_device_id)
            .map(|p| sanitize_device_name(&p.name))
            .unwrap_or_default();
        let sent_cursor = serde_json::from_slice::<merge::Delta>(exported_delta).ok().map(|d| SentCursor { epoch: d.epoch, seq: d.to_seq });
        let mut delivered_titles = Vec::new();
        let _ = owner.update(|s| {
            if sent_approval {
                s.remote_approve_pending.remove(peer_device_id);
            }
            if let Some(cursor) = sent_cursor {
                s.last_sent.insert(peer_device_id.into(), cursor);
            }
            if !sent_pushed.is_empty()
                && let Some(list) = s.pending_sends.get_mut(peer_device_id)
            {
                list.retain(|item| {
                    let matched = sent_pushed.iter().any(|b| b.sync_key == item.sync_key && b.hash == item.hash);
                    if matched {
                        delivered_titles.push(item.title.clone());
                    }
                    !matched
                });
                if list.is_empty() {
                    s.pending_sends.remove(peer_device_id);
                }
            }
            for title in delivered_titles {
                s.push_activity(SyncActivity {
                    id: new_id(),
                    timestamp: unix_now_ms(),
                    peer_device_id: peer_device_id.into(),
                    peer_name: peer_name.clone(),
                    direction: "sent".into(),
                    summary: format!("Sent \"{title}\""),
                });
            }
        });
        if sent_approval {
            if let Some(p) = lock(&owner.inner).progress.get_mut(peer_device_id) {
                p.awaiting_remote_combine = false;
            }
        }
    }

    fn on_sent_needs_confirmation(&self, peer_device_id: &str, removals: u64, sent_approval: bool) {
        let Ok(owner) = self.owner() else { return };
        // If the remote side would lose books, it must confirm locally rather than via remote approval.
        if sent_approval && removals > 0 {
            let _ = owner.update(|s| {
                s.remote_approve_pending.remove(peer_device_id);
            });
            if let Some(p) = lock(&owner.inner).progress.get_mut(peer_device_id) {
                p.awaiting_remote_combine = false;
            }
        }
    }

    fn pushed_books(&self, peer: &PeerRecord) -> Vec<files::Book> {
        let Ok(owner) = self.owner() else { return Vec::new() };
        if !approved(&owner, peer) {
            return Vec::new();
        }
        lock(&owner.inner)
            .settings
            .pending_sends
            .get(&peer.device_id)
            .into_iter()
            .flatten()
            .map(|item| files::Book { sync_key: item.sync_key.clone(), hash: item.hash.clone() })
            .filter(files::Book::valid)
            .take(20)
            .collect()
    }

    fn receive_pushed_books(&self, peer: &PeerRecord, books: Vec<files::Book>) {
        let Ok(owner) = self.owner() else { return };
        if !approved(&owner, peer) {
            return;
        }
        let doc_ids: Vec<String> = {
            let gate = lock(&self.gate);
            let Some(db) = gate.as_ref() else { return };
            books
                .iter()
                .filter_map(|book| {
                    db.query_row(
                        "SELECT id FROM documents WHERE sync_key=?1 AND hash=?2 AND remote_only=1",
                        rusqlite::params![book.sync_key, book.hash],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .ok()
                    .flatten()
                })
                .collect()
        };
        if doc_ids.is_empty() {
            return;
        }
        let _ = std::thread::Builder::new().name("bookshelf-receive-pushed".into()).spawn(move || {
            for id in doc_ids {
                let _ = owner.download_book(&id);
            }
        });
    }

    fn apply_with_approval(&self, id: &str, bytes: &[u8], remote_approved: bool) -> AppResult<ApplyOutcome> {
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
        let mut first = !approved(&owner, &record);
        let mut remote_completed_backup: Option<MergeBackup> = None;

        // Remote approval can complete the first combine automatically ONLY when nothing would be removed here.
        if first && remote_approved {
            let preview = merge::preview(db, &delta, &library)?;
            if preview.books_removed.is_empty() {
                let backup = owner.save_merge_backup(
                    db,
                    id,
                    &record.name,
                    preview.books_added.len(),
                    preview.books_matched.len(),
                    preview.books_removed.len(),
                )?;
                db.execute("DELETE FROM sync_cursors WHERE peer_device=?1", [id])?;
                owner.update(|s| {
                    s.approved_peers.insert(id.into(), record.fingerprint.clone());
                })?;
                remote_completed_backup = Some(backup);
                first = false;
            }
        }

        let decision = lock(&owner.inner).progress.get(id).and_then(|p| Some((p.choice?, p.preview.as_ref()?.removed_keys.clone())));
        let is_local_first_combine = remote_completed_backup.is_none()
            && lock(&owner.inner).progress.get(id).is_some_and(|p| p.preview.is_some() && p.choice == Some(RemovalChoice::Approve));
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
                    let peer_name = sanitize_device_name(&record.name);
                    let first_merge = remote_completed_backup.is_some() || is_local_first_combine;
                    let activity_summary = format_activity_summary(&summary, first_merge);
                    if !summary.position_undos.is_empty() || activity_summary.is_some() {
                        let _ = owner.update(|s| {
                            for undo in &summary.position_undos {
                                s.previous_positions.insert(undo.document_id.clone(), undo.clone());
                            }
                            if let Some(text) = activity_summary {
                                s.push_activity(SyncActivity {
                                    id: new_id(),
                                    timestamp: unix_now_ms(),
                                    peer_device_id: id.into(),
                                    peer_name: peer_name.clone(),
                                    direction: if first_merge { "combined".into() } else { "received".into() },
                                    summary: text,
                                });
                            }
                        });
                    }
                    if let Some(backup) = remote_completed_backup {
                        owner.emit(
                            "sync-merge-completed",
                            serde_json::json!({
                                "backupId": backup.id,
                                "peerDeviceId": id,
                                "peerName": peer_name,
                                "booksAdded": summary.books_added.len(),
                                "booksMatched": summary.books_matched.len(),
                                "booksRemoved": summary.books_removed.len(),
                            }),
                        );
                    }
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
        let mut sync_preview: SyncPreview = preview.into();
        let existing_peer_preview = lock(&owner.inner).progress.get(id).and_then(|p| p.peer_preview.clone());
        sync_preview.peer_preview = existing_peer_preview.clone();
        lock(&owner.inner).progress.insert(
            id.into(),
            Progress {
                state: if first { SyncPeerState::FirstMerge } else { SyncPeerState::Removals },
                removals: n,
                preview: Some(sync_preview),
                peer_preview: existing_peer_preview,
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
            let (state, preview_snapshot) = {
                let inner = lock(&self.inner);
                let p = inner.progress.get(id);
                (p.map(|p| p.state), p.and_then(|p| p.preview.clone()))
            };
            match state {
                Some(SyncPeerState::FirstMerge) if !keep => {
                    let (added, matched, removed) =
                        preview_snapshot.as_ref().map_or((0, 0, 0), |p| (p.added_count, p.books_matched, p.removed_count));
                    self.save_merge_backup(db, id, &record.name, added, matched, removed)?;
                    db.execute("DELETE FROM sync_cursors WHERE peer_device=?1", [id])?;
                    self.update(|s| {
                        s.approved_peers.insert(id.into(), record.fingerprint.clone());
                        s.remote_approve_pending.insert(id.into(), record.fingerprint.clone());
                    })?;
                    let mut inner = lock(&self.inner);
                    let entry = inner.progress.entry(id.into()).or_default();
                    entry.choice = Some(RemovalChoice::Approve);
                    if record.platform == "android" && record.last_address.is_none() {
                        // Don't leave the PC showing "Sync needs you" while waiting for the phone's next check.
                        entry.state = SyncPeerState::Syncing;
                        entry.manual_sync = true;
                        entry.sync_started_at = Some(unix_now_ms());
                        entry.awaiting_remote_combine = true;
                        entry.message = Some(format!("Finishing with {}…", sanitize_device_name(&record.name)));
                    }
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
        if let Err(e) = self.sync_one(&running, id, true, false, true) {
            // The other device dialed first. Its session takes the choice.
            return if running.service.sync_in_progress(id) { Ok(self.changed()) } else { Err(e) };
        }
        // Both deltas were exported before applying. Send the new stamps now.
        if keep && self.preview(id).is_err() {
            self.sync_one(&running, id, true, false, true)?;
        }
        Ok(self.status())
    }
}

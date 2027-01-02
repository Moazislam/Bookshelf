use super::*;
use std::sync::mpsc::{Receiver, RecvTimeoutError};

pub(super) enum Wake {
    Active(bool),
    Sync,
    Stop,
}

pub(super) fn run(owner: Weak<Controller>, weak: Weak<Running>, receiver: Receiver<Wake>) {
    let Some(running) = weak.upgrade() else { return };
    let mut active = owner.upgrade().is_some_and(|o| lock(&o.inner).active);
    let mut last = running.adapter.sequence();
    let mut changed = None;
    let mut periodic = Instant::now();
    let mut pairing = false;
    loop {
        let wake = if active {
            match receiver.recv_timeout(periodic.saturating_duration_since(Instant::now()).min(Duration::from_secs(1))) {
                Ok(w) => Some(w),
                Err(RecvTimeoutError::Timeout) => None,
                Err(_) => return,
            }
        } else {
            receiver.recv().ok()
        };
        let Some(owner) = owner.upgrade() else { return };
        let mut reset = false;
        let mut quick = false;
        match wake {
            Some(Wake::Stop) => return,
            Some(Wake::Active(on)) => {
                active = on;
                reset = on;
                quick = !on;
            }
            Some(Wake::Sync) if !active => continue,
            Some(Wake::Sync) => reset = true,
            None if !active => return,
            None => {}
        }
        let open = running.service.is_pairing_open();
        if pairing != open {
            pairing = open;
            owner.changed();
        }
        if let Some(seq) = running.adapter.sequence()
            && last.replace(seq) != Some(seq)
        {
            changed = Some(Instant::now());
        }
        let now = Instant::now();
        let due = reset || (active && now >= periodic) || changed.is_some_and(|t| quick || t.elapsed() >= Duration::from_secs(5));
        if due {
            periodic = now + Duration::from_secs(60);
            changed = None;
        }
        // A 60-second retry starts at failure, often several seconds after
        // the previous periodic tick. Don't defer it to the next minute.
        let should_sync = |p: &Progress| {
            if p.state == SyncPeerState::Syncing {
                return false;
            }
            if reset {
                return true;
            }
            if p.preview.is_some() && p.choice.is_none() {
                return false;
            }
            p.retry_at.map_or(due, |at| active && at <= now)
        };
        {
            let inner = lock(&owner.inner);
            if inner.settings.restore_pending || (!due && !inner.progress.values().any(should_sync)) {
                continue;
            }
        }
        for peer in running.service.peers() {
            // Android does not listen. A failed outbound attempt must not
            // consume a decision waiting for the phone's next connection.
            if peer.platform == "android" && peer.last_address.is_none() {
                continue;
            }
            if lock(&owner.inner).progress.get(&peer.device_id).map_or(due, should_sync) {
                let _ = owner.sync_one(&running, &peer.device_id, reset, quick, false);
            }
        }
    }
}

impl Controller {
    pub(super) fn begin(&self, running: &Arc<Running>, id: &str, reset: bool, manual: bool) -> NetResult<()> {
        let mut inner = lock(&self.inner);
        if inner.settings.restore_pending || !inner.running.as_ref().is_some_and(|r| Arc::ptr_eq(r, running)) {
            return Err(NetError::new(NetErrorCode::Busy, "sync paused"));
        }
        let p = inner.progress.entry(id.into()).or_default();
        if reset {
            p.reset_backoff();
        }
        if p.preview.is_none() {
            p.state = SyncPeerState::Syncing;
        }
        p.manual_sync = manual;
        p.sync_started_at = Some(unix_now_ms());
        p.message = None;
        drop(inner);
        self.changed();
        Ok(())
    }

    pub(super) fn finish(&self, running: &Arc<Running>, id: &str, result: &NetResult<SyncReport>) -> AppResult<()> {
        let mut inner = lock(&self.inner);
        if !inner.running.as_ref().is_some_and(|r| Arc::ptr_eq(r, running)) {
            return Err(invalid(OFF));
        }
        let p = inner.progress.entry(id.into()).or_default();
        let code = match result {
            Err(e) => Some(e.code),
            Ok(report) => match (&report.received, &report.sent) {
                (DirectionOutcome::Failed { code }, _) | (_, DirectionOutcome::Failed { code }) => Some(*code),
                _ => None,
            },
        };
        p.retry_at = None;
        p.manual_sync = false;
        p.sync_started_at = None;
        let outcome = if let Some(code) = code {
            let message = if code == NetErrorCode::ApplyFailed && result.as_ref().is_ok_and(|r| r.received_error.is_some()) {
                "Could not save the changes on this device."
            } else {
                code.user_message()
            };
            p.failed(code, message);
            Err(invalid(message))
        } else {
            p.reset_backoff();
            if p.state == SyncPeerState::Syncing {
                p.state = SyncPeerState::Idle;
                p.awaiting_remote_combine = false;
            }
            if result.as_ref().is_ok_and(|r| matches!(r.sent, DirectionOutcome::NeedsConfirmation { removals } if removals > 0)) {
                p.message = Some("Confirm the removals on the other device.".into());
            } else if result.as_ref().is_ok_and(|r| matches!(r.sent, DirectionOutcome::NeedsConfirmation { .. })) {
                p.message = Some("Confirm the changes on the other device.".into());
            }
            if p.preview.is_some() && p.choice.is_some() {
                // The answer came after this session had applied its delta.
                let _ = running.timer.send(Wake::Sync);
            }
            Ok(())
        };
        drop(inner);
        self.changed();
        outcome
    }

    pub(super) fn sync_one(&self, running: &Arc<Running>, id: &str, reset: bool, quick: bool, manual: bool) -> AppResult<()> {
        self.begin(running, id, reset, manual)?;
        if !self.allowed() {
            {
                let mut inner = lock(&self.inner);
                let p = inner.progress.entry(id.into()).or_default();
                p.failed(NetErrorCode::Unreachable, PERMISSION);
            }
            self.changed();
            return Err(invalid(PERMISSION));
        }
        let result = if quick { running.service.sync_quick(id) } else { running.service.sync_with(id, None) };
        self.finish(running, id, &result)
    }

    pub(crate) fn sync_now(&self, id: Option<&str>) -> AppResult<SyncStatus> {
        let running = self.running()?;
        if lock(&self.inner).settings.restore_pending {
            return Err(invalid(RESTORE));
        }
        let mut error = None;
        let mut found = false;
        for peer in running.service.peers().into_iter().filter(|p| id.is_none_or(|s| p.device_id == s)) {
            found = true;
            if peer.platform == "android" && peer.last_address.is_none() {
                let message = "Open BookShelf on the Android device and sync from there.";
                let mut inner = lock(&self.inner);
                let p = inner.progress.entry(peer.device_id).or_default();
                p.reset_backoff();
                p.message = Some(message.into());
                if p.preview.is_none() {
                    p.state = SyncPeerState::Offline;
                }
                drop(inner);
                self.changed();
                error.get_or_insert(invalid(message));
                continue;
            }
            if let Err(e) = self.sync_one(&running, &peer.device_id, true, false, true) {
                error.get_or_insert(e);
            }
        }
        if !found && id.is_some() {
            return Err(invalid(NetErrorCode::NotFound.user_message()));
        }
        if let Some(e) = error {
            return Err(e);
        }
        Ok(self.status())
    }
}

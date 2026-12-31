use super::*;
use std::sync::Condvar;

#[derive(Default)]
struct Slot {
    attempt: Option<u64>,
    answer: Option<(u64, Decision)>,
}

pub(super) struct Pairing {
    owner: Weak<Controller>,
    service: Weak<SyncService>,
    slot: Mutex<Slot>,
    ready: Condvar,
}

impl Pairing {
    pub(super) fn new(owner: Weak<Controller>, service: Weak<SyncService>) -> Self {
        Self { owner, service, slot: Mutex::default(), ready: Condvar::new() }
    }

    fn answer(&self, accept: bool) -> AppResult<()> {
        let mut slot = lock(&self.slot);
        let attempt = slot.attempt.ok_or_else(|| invalid("The pairing code has expired."))?;
        slot.answer = Some((attempt, if accept { Decision::Accept } else { Decision::Reject }));
        self.ready.notify_all();
        Ok(())
    }

    fn finish(&self, id: u64, result: &NetResult<PeerRecord>) {
        let mut slot = lock(&self.slot);
        if slot.attempt.is_some() && Some(id) != slot.attempt {
            return;
        }
        *slot = Slot::default();
        self.ready.notify_all();
        drop(slot);
        let (Some(owner), Some(service)) = (self.owner.upgrade(), self.service.upgrade()) else { return };
        let Ok(running) = owner.running() else { return };
        if !Arc::ptr_eq(&service, &running.service) {
            return;
        }
        if let Ok(peer) = result {
            let peers = service.peers();
            let _ = owner.update(|s| s.retain_paired(&peers));
            lock(&owner.inner).progress.remove(&peer.device_id);
        }
        owner.emit(
            "sync-pairing-ended",
            serde_json::json!({
                "paired": result.is_ok(), "message": result.as_ref().err().map(NetError::user_message)
            }),
        );
        owner.changed();
    }
}

impl PairingUi for Pairing {
    fn show_code(&self, attempt_id: u64, peer: &PeerInfo, code: &str) {
        *lock(&self.slot) = Slot { attempt: Some(attempt_id), answer: None };
        if let Some(owner) = self.owner.upgrade() {
            owner.emit(
                "sync-pairing",
                serde_json::json!({
                    "code": code, "deviceName": peer.name, "platform": peer.platform
                }),
            );
        }
    }

    fn wait_for_decision(&self, attempt_id: u64, deadline: Instant) -> Decision {
        let (mut slot, _) = self
            .ready
            .wait_timeout_while(lock(&self.slot), deadline.saturating_duration_since(Instant::now()), |s| {
                s.attempt == Some(attempt_id) && s.answer.is_none()
            })
            .unwrap_or_else(|e| e.into_inner());
        if slot.attempt != Some(attempt_id) {
            return Decision::Reject;
        }
        slot.answer.take().filter(|(id, _)| *id == attempt_id).map_or(Decision::Timeout, |(_, answer)| answer)
    }

    fn ended(&self, id: u64, result: &NetResult<PeerRecord>) {
        self.finish(id, result);
    }
}

impl Controller {
    pub(crate) fn request_permission(&self) -> &'static str {
        #[cfg(target_os = "android")]
        return self.app.as_ref().map_or("denied", |app| crate::android::network_permission(app.android(), true));
        #[cfg(not(target_os = "android"))]
        "granted"
    }

    pub(super) fn allowed(&self) -> bool {
        #[cfg(target_os = "android")]
        return self.app.as_ref().is_some_and(|app| crate::android::network_permission(app.android(), false) == "granted");
        #[cfg(not(target_os = "android"))]
        true
    }

    pub(crate) fn find(&self) -> AppResult<Vec<FoundDevice>> {
        let running = self.running()?;
        if !self.allowed() {
            return Err(invalid(PERMISSION));
        }
        let local = running.service.identity().short_id();
        Ok(running
            .service
            .browse_pairable()
            .into_iter()
            .filter(|d| d.short_id != local)
            .filter_map(|d| {
                let addr = d.addresses.iter().find(|a| a.is_ipv4()).or_else(|| d.addresses.first())?;
                Some(FoundDevice { name: d.name, address: addr.to_string() })
            })
            .collect())
    }

    pub(crate) fn open_pairing(&self) -> AppResult<()> {
        let running = self.running()?;
        if !running.service.is_running() {
            return Err(invalid("Open pairing on a desktop."));
        }
        running.service.open_pairing(running.pairing.clone())?;
        self.changed();
        Ok(())
    }

    pub(crate) fn cancel_pairing(&self) {
        if let Ok(running) = self.running() {
            running.service.close_pairing();
            *lock(&running.pairing.slot) = Slot::default();
            running.pairing.ready.notify_all();
            self.changed();
        }
    }

    pub(crate) fn answer_pairing(&self, accept: bool) -> AppResult<()> {
        self.running()?.pairing.answer(accept)
    }

    pub(crate) fn pair_with(&self, address: &str) -> AppResult<SyncPeer> {
        let running = self.running()?;
        if !self.allowed() {
            return Err(invalid(PERMISSION));
        }
        discovery::parse_typed_address(address)
            .map_err(|_| invalid("That address is not valid. Type it as shown on the computer, for example 192.168.1.12:47656."))?;
        let record = running.service.pair_with(address, running.pairing.clone())?;
        let _ = running.timer.send(scheduler::Wake::Sync);
        self.status()
            .peers
            .into_iter()
            .find(|p| p.device_id == record.device_id)
            .ok_or_else(|| invalid(NetErrorCode::NotPaired.user_message()))
    }
}

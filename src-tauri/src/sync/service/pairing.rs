use super::*;
use std::net::{IpAddr, SocketAddr};
use std::sync::Condvar;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairingWindow {
    /// Absent while this computer has no usable network address.
    qr: Option<Qr>,
    #[cfg(test)]
    #[serde(skip)]
    pub(super) code: String,
    expires_in_ms: u64,
}

/// A drawn QR code: an SVG path of dark squares on a `size` by `size` grid.
#[derive(Clone, Serialize)]
struct Qr {
    size: i32,
    path: String,
}

fn draw(text: &str) -> Option<Qr> {
    use std::fmt::Write;
    let code = qrcodegen::QrCode::encode_text(text, qrcodegen::QrCodeEcc::Medium).ok()?;
    let size = code.size();
    let mut path = String::new();
    for y in 0..size {
        let mut x = 0;
        while x < size {
            let start = x;
            while x < size && code.get_module(x, y) {
                x += 1;
            }
            if x > start {
                let _ = write!(path, "M{start} {y}h{0}v1h-{0}z", x - start);
            }
            x += 1;
        }
    }
    Some(Qr { size, path })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CodeProblem {
    Invalid,
    Version,
    Permission,
    Expired,
    Busy,
    Offline,
    DifferentNetwork,
    Unreachable,
    Other,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodePairing {
    pub(super) peer: Option<SyncPeer>,
    pub(super) problem: Option<CodeProblem>,
    computer: String,
}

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
                "paired": result.is_ok(),
                "deviceId": result.as_ref().ok().map(|peer| &peer.device_id),
                "message": result.as_ref().err().map(NetError::user_message)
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

    pub(crate) fn open_pairing(&self) -> AppResult<PairingWindow> {
        let running = self.running()?;
        if !running.service.is_running() {
            return Err(invalid("Open pairing on a desktop."));
        }
        let invite = running.service.open_pairing(running.pairing.clone())?;
        self.changed();
        Ok(PairingWindow {
            qr: if invite.addresses.is_empty() { None } else { draw(&invite.encode()) },
            #[cfg(test)]
            code: invite.encode(),
            expires_in_ms: running.service.pairing_window().as_millis() as u64,
        })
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
        self.paired(&running, &record)
    }

    fn paired(&self, running: &Running, record: &PeerRecord) -> AppResult<SyncPeer> {
        let _ = running.timer.send(scheduler::Wake::Sync);
        self.status()
            .peers
            .into_iter()
            .find(|p| p.device_id == record.device_id)
            .ok_or_else(|| invalid(NetErrorCode::NotPaired.user_message()))
    }

    /// Pairs with the computer whose code the scanner read. `problem` says what
    /// went wrong only as far as it is known; the interface words it.
    pub(crate) fn pair_with_code(&self, code: &str) -> AppResult<CodePairing> {
        let running = self.running()?;
        let fail = |problem, name: &str| Ok(CodePairing { peer: None, problem: Some(problem), computer: name.to_owned() });
        // Without the permission Android reports the same timeout as a computer that is off.
        if !self.allowed() {
            return fail(CodeProblem::Permission, "");
        }
        let invite = match Invite::parse(code) {
            Ok(invite) => invite,
            Err(e) if e.code == NetErrorCode::WrongVersion => return fail(CodeProblem::Version, ""),
            Err(_) => return fail(CodeProblem::Invalid, ""),
        };
        match running.service.pair_with_code(&invite, running.pairing.clone()) {
            Ok(record) => Ok(CodePairing { peer: Some(self.paired(&running, &record)?), problem: None, computer: record.name }),
            Err(e) => fail(
                match e.code {
                    NetErrorCode::CodeExpired => CodeProblem::Expired,
                    NetErrorCode::WrongVersion => CodeProblem::Version,
                    NetErrorCode::Busy => CodeProblem::Busy,
                    NetErrorCode::Unreachable => network_problem(&discovery::local_addresses().usable, &invite.addresses),
                    _ => CodeProblem::Other,
                },
                &invite.name,
            ),
        }
    }
}

/// Home networks almost always use one /24, so a different one is a hint, not proof.
fn network_problem(local: &[IpAddr], remote: &[SocketAddr]) -> CodeProblem {
    let subnet = |ip: IpAddr| match ip {
        IpAddr::V4(ip) => Some([ip.octets()[0], ip.octets()[1], ip.octets()[2]]),
        IpAddr::V6(_) => None,
    };
    if local.is_empty() {
        CodeProblem::Offline
    } else if remote.iter().any(|r| local.iter().any(|l| subnet(*l).is_some() && subnet(*l) == subnet(r.ip()))) {
        CodeProblem::Unreachable
    } else {
        CodeProblem::DifferentNetwork
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draws_every_dark_square_once() {
        let qr = draw("bookshelf://pair?v=1").unwrap();
        let code = qrcodegen::QrCode::encode_text("bookshelf://pair?v=1", qrcodegen::QrCodeEcc::Medium).unwrap();
        let dark = (0..qr.size).flat_map(|y| (0..qr.size).map(move |x| (x, y))).filter(|&(x, y)| code.get_module(x, y)).count();
        let drawn: usize = qr.path.split('M').skip(1).map(|run| run.split(['h', 'v']).nth(1).unwrap().parse::<usize>().unwrap()).sum();
        assert_eq!(drawn, dark);
    }

    #[test]
    fn network_problem_only_hints_at_what_addresses_show() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        let pc = ["192.168.1.12:47656".parse().unwrap()];
        assert_eq!(network_problem(&[], &pc), CodeProblem::Offline);
        assert_eq!(network_problem(&[ip("192.168.1.40")], &pc), CodeProblem::Unreachable);
        assert_eq!(network_problem(&[ip("10.0.0.4")], &pc), CodeProblem::DifferentNetwork);
    }
}

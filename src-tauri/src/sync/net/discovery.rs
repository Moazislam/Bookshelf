use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::thread;
use std::time::{Duration, Instant};

use if_addrs::{IfAddr, Interface};
use mdns_sd::{IfKind, RecvTimeoutError, ServiceDaemon, ServiceEvent, ServiceInfo, instance_name_unescaped};

use super::error::{NetError, NetErrorCode, NetResult};
use super::identity::{encode_hex, sanitize_device_name};
use super::peers::PeerRecord;
use super::tls::fill_random;

/// mDNS service type advertised by BookShelf devices on the local network.
pub const MDNS_SERVICE_TYPE: &str = "_bookshelf._tcp.local.";

/// Default TCP listening port for BookShelf device sync.
pub const DEFAULT_PORT: u16 = 47656;

/// Maximum candidate addresses returned by `addresses_for`.
pub const MAX_ADDRESSES: usize = 8;

const MAX_DISCOVERED_DEVICES: usize = 64;

/// A BookShelf device discovered over mDNS whose pairing window is currently open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredDevice {
    pub name: String,
    pub short_id: String,
    pub addresses: Vec<SocketAddr>,
}

/// Returns true iff `ip` is in a local/private range allowed for peer sync:
/// RFC 1918 private, loopback, link-local, IPv6 unique-local (`fc00::/7`),
/// or CGNAT (`100.64.0.0/10`), including IPv4-mapped IPv6 addresses.
pub fn is_allowed_peer_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_allowed_ipv4(v4),
        IpAddr::V6(v6) => is_allowed_ipv6(v6),
    }
}

fn is_allowed_ipv4(v4: Ipv4Addr) -> bool {
    if v4.is_private() || v4.is_loopback() || v4.is_link_local() {
        return true;
    }
    let [first, second, _, _] = v4.octets();
    // 100.64.0.0/10 (RFC 6598 shared address space)
    first == 100 && (second & 0b1100_0000) == 64
}

fn is_allowed_ipv6(v6: Ipv6Addr) -> bool {
    if let Some(v4) = v6.to_ipv4_mapped() {
        return is_allowed_ipv4(v4);
    }
    if v6.is_loopback() {
        return true;
    }
    let [seg0, ..] = v6.segments();
    let is_link_local = (seg0 & 0xffc0) == 0xfe80;
    let is_unique_local = (seg0 & 0xfe00) == 0xfc00;
    is_link_local || is_unique_local
}

/// Parses a user-typed address (`host`, `host:port`, `[v6]`, `[v6]:port`, or bare IPv6)
/// using `DEFAULT_PORT` (47656) when no port is given.
pub fn parse_typed_address(input: &str) -> NetResult<(String, u16)> {
    let s = input.trim();
    if s.is_empty() || s.len() > 265 {
        return Err(NetError::new(NetErrorCode::Protocol, "invalid peer address"));
    }
    if s.chars().any(|c| c.is_control() || c.is_whitespace() || c == '/' || c == '@') {
        return Err(NetError::new(NetErrorCode::Protocol, "invalid character in peer address"));
    }

    // Bracketed IPv6: [v6] or [v6]:port
    if let Some(rest_after_open) = s.strip_prefix('[') {
        let Some(close_idx) = rest_after_open.find(']') else {
            return Err(NetError::new(NetErrorCode::Protocol, "missing closing bracket in IPv6 address"));
        };
        let host = rest_after_open.get(..close_idx).unwrap_or("");
        let after = rest_after_open.get(close_idx.saturating_add(1)..).unwrap_or("");
        if host.parse::<Ipv6Addr>().is_err() {
            return Err(NetError::new(NetErrorCode::Protocol, "invalid IPv6 address"));
        }
        let port = if after.is_empty() {
            DEFAULT_PORT
        } else if let Some(port_str) = after.strip_prefix(':') {
            parse_port(port_str)?
        } else {
            return Err(NetError::new(NetErrorCode::Protocol, "unexpected suffix after IPv6 address"));
        };
        return Ok((host.to_string(), port));
    }

    // Bare IPv6 address without port (contains more than one ':')
    let colon_count = s.bytes().filter(|&b| b == b':').count();
    if colon_count > 1 {
        if s.parse::<Ipv6Addr>().is_ok() {
            return Ok((s.to_string(), DEFAULT_PORT));
        }
        return Err(NetError::new(NetErrorCode::Protocol, "invalid IPv6 address"));
    }

    // host:port or host
    let (host, port) = if let Some((h, p)) = s.split_once(':') { (h, parse_port(p)?) } else { (s, DEFAULT_PORT) };

    if !is_valid_host(host) {
        return Err(NetError::new(NetErrorCode::Protocol, "invalid host in peer address"));
    }
    Ok((host.to_string(), port))
}

fn parse_port(port_str: &str) -> NetResult<u16> {
    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err(NetError::new(NetErrorCode::Protocol, "invalid port number"));
    }
    let port: u16 = port_str.parse().map_err(|_| NetError::new(NetErrorCode::Protocol, "port out of range"))?;
    if port == 0 {
        return Err(NetError::new(NetErrorCode::Protocol, "port must be nonzero"));
    }
    Ok(port)
}

fn is_valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    if host.parse::<Ipv4Addr>().is_ok() {
        return true;
    }
    // Reject bracket characters in non-bracketed hosts.
    if host.contains('[') || host.contains(']') {
        return false;
    }
    let trimmed = host.strip_suffix('.').unwrap_or(host);
    if trimmed.is_empty() {
        return false;
    }
    for label in trimmed.split('.') {
        if label.is_empty() || label.len() > 63 {
            return false;
        }
        if label.starts_with('-') || label.ends_with('-') {
            return false;
        }
        if !label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return false;
        }
    }
    true
}

/// Parses and resolves a typed address into allowed local `SocketAddr`s, preferring IPv4.
pub fn resolve_typed_address(input: &str) -> NetResult<Vec<SocketAddr>> {
    let (host, port) = parse_typed_address(input)?;
    if let Ok(ip) = host.parse::<IpAddr>() {
        if !is_allowed_peer_ip(ip) {
            return Err(NetError::new(NetErrorCode::Unreachable, "address is outside allowed local networks"));
        }
        return Ok(vec![SocketAddr::new(ip, port)]);
    }

    let iter =
        (host.as_str(), port).to_socket_addrs().map_err(|_| NetError::new(NetErrorCode::Unreachable, "failed to resolve peer host"))?;
    let mut addrs = Vec::new();
    for addr in iter {
        collect_address(&mut addrs, addr);
    }
    if addrs.is_empty() {
        return Err(NetError::new(NetErrorCode::Unreachable, "no allowed local addresses resolved for host"));
    }
    Ok(addrs)
}

const POLL: Duration = Duration::from_millis(100);

/// The system resolver has no cancellation API. Only the blocking lookup may
/// outlive the caller. A late answer is discarded and cannot initiate a dial.
pub(crate) fn resolve_cancel(input: &str, cancel: &AtomicBool) -> NetResult<Vec<SocketAddr>> {
    if cancel.load(Ordering::Acquire) {
        return Err(NetError::new(NetErrorCode::Unreachable, "lookup canceled"));
    }
    let (host, _) = parse_typed_address(input)?;
    if host.parse::<IpAddr>().is_ok() {
        return resolve_typed_address(input);
    }
    let (tx, rx) = mpsc::sync_channel(1);
    let owned = input.to_owned();
    thread::Builder::new()
        .name("bookshelf-resolve".into())
        .spawn(move || {
            let _ = tx.send(resolve_typed_address(&owned));
        })
        .map_err(|_| NetError::new(NetErrorCode::Unreachable, "could not start resolver"))?;
    while !cancel.load(Ordering::Acquire) {
        match rx.recv_timeout(POLL) {
            Ok(result) => return result,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    Err(NetError::new(NetErrorCode::Unreachable, "lookup canceled"))
}

#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct LocalAddresses {
    pub usable: Vec<IpAddr>,
    excluded: Vec<IpAddr>,
    // A dock can take over the same IP on a different interface index.
    indexes: Vec<(IpAddr, Option<u32>)>,
}

fn default_route() -> Option<Ipv4Addr> {
    // UDP connect selects a source address without sending a packet.
    let socket = std::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) => Some(ip),
        _ => None,
    }
}

pub(crate) fn local_addresses() -> LocalAddresses {
    select_addresses(&if_addrs::get_if_addrs().unwrap_or_default(), default_route())
}

fn select_addresses(interfaces: &[Interface], route: Option<Ipv4Addr>) -> LocalAddresses {
    let eligible = |iface: &Interface| {
        iface.is_oper_up() && !iface.is_p2p() && !iface.is_loopback() && !iface.is_link_local() && is_allowed_peer_ip(iface.ip())
    };
    let primary = interfaces.iter().find_map(|iface| match &iface.addr {
        IfAddr::V4(addr) if Some(addr.ip) == route && eligible(iface) => Some(addr),
        _ => None,
    });
    let mut result = LocalAddresses::default();
    let mut enabled_indexes = std::collections::HashSet::new();
    for iface in interfaces {
        let IfAddr::V4(addr) = &iface.addr else { continue };
        result.indexes.push((iface.ip(), iface.index));
        let preferred = primary.is_some_and(|p| p.ip == addr.ip);
        let overlaps = primary.is_some_and(|p| {
            let mask = p.netmask & addr.netmask;
            (p.ip & mask) == (addr.ip & mask)
        });
        if eligible(iface) && (preferred || (!overlaps && !iface.name.starts_with("vEthernet"))) {
            result.usable.push(iface.ip());
            enabled_indexes.extend(iface.index);
        }
    }
    result.usable.sort_by_key(|ip| (Some(*ip) != primary.map(|p| IpAddr::V4(p.ip)), *ip));
    result.usable.dedup();
    result.indexes.sort();
    // Disabling one alias would disable every IPv4 address on its interface.
    // Explicit service records below still omit the rejected aliases.
    for &(ip, index) in &result.indexes {
        if !result.usable.contains(&ip) && !index.is_some_and(|idx| enabled_indexes.contains(&idx)) {
            result.excluded.push(ip);
        }
    }
    result.excluded.dedup();
    result
}

/// Active mDNS advertiser held by `SyncService` when mDNS is enabled.
///
/// The device name is advertised ONLY while the pairing window is open; otherwise a random
/// instance name and random host label are used so nothing personal is broadcast.
pub(crate) struct MdnsAdvertiser {
    daemon: ServiceDaemon,
    addresses: Vec<IpAddr>,
    current_fullname: Option<String>,
    port: u16,
    short_id: String,
    host_name: String,
    pairing: bool,
}

impl MdnsAdvertiser {
    /// Starts mDNS advertising in idle mode (random instance name).
    /// Returns `None` on failure because mDNS errors are never fatal.
    pub(crate) fn start(port: u16, short_id: &str, local: &LocalAddresses) -> Option<Self> {
        if local.usable.is_empty() {
            return None;
        }
        let daemon = match ServiceDaemon::new() {
            Ok(d) => d,
            Err(_) => {
                log::warn!("mDNS daemon could not start; continuing without mDNS");
                return None;
            }
        };

        // Addr resolves to an index for just one address family. The listener is IPv4-only.
        let mut disabled = vec![IfKind::IPv6];
        disabled.extend(local.excluded.iter().copied().map(IfKind::Addr));
        if daemon.disable_interface(disabled).is_err() {
            shutdown_daemon(&daemon);
            return None;
        }
        let host_label = random_label("bs");
        let host_name = format!("{host_label}.local.");
        let mut adv = Self {
            daemon,
            addresses: local.usable.clone(),
            current_fullname: None,
            port,
            short_id: short_id.to_string(),
            host_name,
            pairing: false,
        };
        adv.set_pairing_closed();
        Some(adv)
    }

    pub fn refresh(&mut self, name: Option<&str>) {
        if self.pairing == name.is_some() {
            return;
        }
        self.pairing = name.is_some();
        match name {
            Some(n) => self.set_pairing_open(n),
            None => self.set_pairing_closed(),
        }
    }

    /// Advertises the sanitized device name and `pair=1` while the pairing window is open.
    pub(crate) fn set_pairing_open(&mut self, device_name: &str) {
        self.unregister_current();
        let cleaned = sanitize_device_name(device_name);
        let instance = truncate_utf8_bytes(if cleaned.is_empty() { "BookShelf" } else { &cleaned }, 60);
        let short_id = self.short_id.clone();
        let props = [("v", "1"), ("id", short_id.as_str()), ("pair", "1")];
        self.register_instance(&instance, &props);
    }

    /// Replaces any pairing advertisement with a random instance name and no device name.
    pub(crate) fn set_pairing_closed(&mut self) {
        self.unregister_current();
        let instance = random_label("bs");
        let short_id = self.short_id.clone();
        let props = [("v", "1"), ("id", short_id.as_str())];
        self.register_instance(&instance, &props);
    }

    fn register_instance(&mut self, instance_name: &str, props: &[(&str, &str)]) {
        let Ok(info) = ServiceInfo::new(MDNS_SERVICE_TYPE, instance_name, &self.host_name, self.addresses.as_slice(), self.port, props)
        else {
            log::warn!("failed to construct mDNS service record");
            return;
        };
        let fullname = info.get_fullname().to_string();
        if self.daemon.register(info).is_ok() {
            self.current_fullname = Some(fullname);
        } else {
            log::warn!("failed to register mDNS service");
        }
    }

    fn unregister_current(&mut self) {
        if let Some(fullname) = self.current_fullname.take() {
            let _ = self.daemon.unregister(&fullname);
        }
    }
}

impl Drop for MdnsAdvertiser {
    fn drop(&mut self) {
        self.unregister_current();
        let _ = self.daemon.shutdown();
    }
}

/// Browses the local network via mDNS for devices currently advertising an open pairing window.
/// Never fails fatally: returns an empty list if mDNS is unavailable.
pub(crate) fn browse_pairable_cancel(timeout: Duration, cancel: &AtomicBool) -> Vec<DiscoveredDevice> {
    let Ok(daemon) = ServiceDaemon::new() else {
        log::warn!("mDNS unavailable while browsing for pairable devices");
        return Vec::new();
    };
    let Ok(receiver) = daemon.browse(MDNS_SERVICE_TYPE) else {
        shutdown_daemon(&daemon);
        return Vec::new();
    };

    let deadline = Instant::now() + timeout;
    let mut devices: BTreeMap<String, DiscoveredDevice> = BTreeMap::new();

    loop {
        let now = Instant::now();
        if cancel.load(Ordering::Acquire) || now >= deadline || devices.len() >= MAX_DISCOVERED_DEVICES {
            break;
        }
        let wait = deadline.saturating_duration_since(now);
        match receiver.recv_timeout(wait.min(POLL)) {
            Ok(ServiceEvent::ServiceResolved(resolved)) => {
                if resolved.get_property_val_str("v") != Some("1") {
                    continue;
                }
                if resolved.get_property_val_str("pair") != Some("1") {
                    continue;
                }
                let Some(id_raw) = resolved.get_property_val_str("id") else {
                    continue;
                };
                if !is_valid_short_id(id_raw) {
                    continue;
                }
                let port = resolved.get_port();
                if port == 0 {
                    continue;
                }

                let mut addrs = Vec::new();
                for scoped in resolved.get_addresses() {
                    collect_address(&mut addrs, SocketAddr::new(scoped.to_ip_addr(), port));
                }
                if addrs.is_empty() {
                    continue;
                }

                let raw_name = instance_name_unescaped(resolved.get_fullname());
                let name = sanitize_device_name(&raw_name);
                let short_id = id_raw.to_ascii_lowercase();

                devices.insert(short_id.clone(), DiscoveredDevice { name, short_id, addresses: addrs });
            }
            Ok(_) => {}
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    let _ = daemon.stop_browse(MDNS_SERVICE_TYPE);
    shutdown_daemon(&daemon);
    if cancel.load(Ordering::Acquire) { Vec::new() } else { devices.into_values().collect() }
}

/// Returns candidate addresses for `peer` in priority order:
/// 1. mDNS matches by `id` (at most `mdns_timeout`, skipped when `mdns_enabled` is false),
/// 2. `peer.last_address`,
/// 3. `typed_address`.
///
/// Prefers IPv4 within each source, filters to allowed local networks, drops duplicates,
/// and caps the result at 8 addresses. mDNS errors are ignored.
#[cfg(test)]
pub fn addresses_for(peer: &PeerRecord, typed_address: Option<&str>, mdns_enabled: bool, mdns_timeout: Duration) -> Vec<SocketAddr> {
    addresses_for_cancel(peer, typed_address, mdns_enabled, mdns_timeout, &AtomicBool::new(false))
}

pub(crate) fn addresses_for_cancel(
    peer: &PeerRecord,
    typed: Option<&str>,
    mdns_enabled: bool,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Vec<SocketAddr> {
    let short_id = peer.fingerprint.get(..16).unwrap_or("");
    let mdns = if mdns_enabled && is_valid_short_id(short_id) && !cancel.load(Ordering::Acquire) {
        browse_for_short_id(short_id, timeout, cancel)
    } else {
        Vec::new()
    };
    let lookup = |address: Option<&str>| {
        address.filter(|_| !cancel.load(Ordering::Acquire)).and_then(|s| resolve_cancel(s, cancel).ok()).unwrap_or_default()
    };
    let saved = lookup(peer.last_address.as_deref());
    let typed = lookup(typed);
    if cancel.load(Ordering::Acquire) { Vec::new() } else { merge_addresses(mdns, saved, typed) }
}

pub(crate) fn merge_addresses(mut mdns: Vec<SocketAddr>, mut saved: Vec<SocketAddr>, typed: Vec<SocketAddr>) -> Vec<SocketAddr> {
    // Even a saved hostname with many answers must leave room for a typed address.
    if !typed.is_empty() && !typed.iter().any(|a| saved.contains(a)) {
        saved.truncate(MAX_ADDRESSES.saturating_sub(1));
    }
    extend_unique_capped(&mut saved, typed);
    mdns.retain(|a| !saved.contains(a));
    mdns.truncate(MAX_ADDRESSES.saturating_sub(saved.len()));
    mdns.extend(saved);
    mdns
}

fn browse_for_short_id(target_short_id: &str, timeout: Duration, cancel: &AtomicBool) -> Vec<SocketAddr> {
    let Ok(daemon) = ServiceDaemon::new() else {
        return Vec::new();
    };
    let Ok(receiver) = daemon.browse(MDNS_SERVICE_TYPE) else {
        shutdown_daemon(&daemon);
        return Vec::new();
    };

    let deadline = Instant::now() + timeout;
    let mut settle_deadline: Option<Instant> = None;
    let mut found = Vec::new();

    loop {
        let now = Instant::now();
        let active_deadline = match settle_deadline {
            Some(sd) => sd.min(deadline),
            None => deadline,
        };
        if cancel.load(Ordering::Acquire) || now >= active_deadline {
            break;
        }
        let wait = active_deadline.saturating_duration_since(now);
        match receiver.recv_timeout(wait.min(POLL)) {
            Ok(ServiceEvent::ServiceResolved(resolved)) => {
                if resolved.get_property_val_str("v") != Some("1") {
                    continue;
                }
                let Some(id_raw) = resolved.get_property_val_str("id") else {
                    continue;
                };
                if !id_raw.eq_ignore_ascii_case(target_short_id) {
                    continue;
                }
                let port = resolved.get_port();
                if port == 0 {
                    continue;
                }
                let mut added_v4 = false;
                for scoped in resolved.get_addresses() {
                    let ip = scoped.to_ip_addr();
                    if is_allowed_peer_ip(ip) {
                        if ip.is_ipv4() {
                            added_v4 = true;
                        }
                        collect_address(&mut found, SocketAddr::new(ip, port));
                    }
                }
                if added_v4 && settle_deadline.is_none() {
                    settle_deadline = Some(Instant::now() + Duration::from_millis(200));
                }
            }
            Ok(_) => {}
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    let _ = daemon.stop_browse(MDNS_SERVICE_TYPE);
    shutdown_daemon(&daemon);
    found
}

fn shutdown_daemon(daemon: &ServiceDaemon) {
    if let Ok(rx) = daemon.shutdown() {
        let _ = rx.recv_timeout(Duration::from_millis(300));
    }
}

fn is_valid_short_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn priority(sa: &SocketAddr) -> u8 {
    match sa.ip() {
        IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_link_local() => 0,
        IpAddr::V4(v4) if !v4.is_loopback() => 1,
        IpAddr::V4(_) => 2,
        IpAddr::V6(v6) if !v6.is_loopback() => 3,
        IpAddr::V6(_) => 4,
    }
}

pub(crate) fn collect_address(addrs: &mut Vec<SocketAddr>, addr: SocketAddr) {
    if !is_allowed_peer_ip(addr.ip()) || addrs.contains(&addr) {
        return;
    }
    if addrs.len() >= MAX_ADDRESSES {
        if addrs.last().is_some_and(|last| priority(last) <= priority(&addr)) {
            return;
        }
        addrs.pop();
    }
    addrs.push(addr);
    addrs.sort_by_key(priority);
}

fn extend_unique_capped(dest: &mut Vec<SocketAddr>, incoming: Vec<SocketAddr>) {
    for addr in incoming {
        if dest.len() >= MAX_ADDRESSES {
            break;
        }
        if !dest.contains(&addr) {
            dest.push(addr);
        }
    }
}

fn random_label(prefix: &str) -> String {
    let mut bytes = [0u8; 6];
    if fill_random(&mut bytes).is_err() {
        // Fallback label if RNG fails; still reveals no device name.
        return format!("{prefix}-000000000000");
    }
    format!("{prefix}-{}", encode_hex(&bytes))
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        if out.len().saturating_add(ch.len_utf8()) > max_bytes {
            break;
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod address_tests {
    use super::*;
    use if_addrs::{IfOperStatus, Ifv4Addr};

    fn adapter(name: &str, ip: Ipv4Addr, prefixlen: u8) -> Interface {
        Interface {
            name: name.into(),
            index: None,
            oper_status: IfOperStatus::Up,
            is_p2p: false,
            #[cfg(windows)]
            adapter_name: name.into(),
            addr: IfAddr::V4(Ifv4Addr { ip, prefixlen, netmask: (u32::MAX << (32 - prefixlen)).into(), broadcast: None }),
        }
    }

    #[test]
    fn rejected_alias_does_not_disable_the_primary_interface() {
        let wifi = Ipv4Addr::new(192, 168, 1, 3);
        let mut adapters = [adapter("Wi-Fi", wifi, 24), adapter("Wi-Fi", Ipv4Addr::new(169, 254, 1, 1), 16)];
        for iface in &mut adapters {
            iface.index = Some(7);
        }
        let selected = select_addresses(&adapters, Some(wifi));
        assert_eq!(selected.usable, [wifi]);
        assert!(selected.excluded.is_empty());
    }

    #[test]
    fn route_filters_overlapping_and_virtual_adapters() {
        let wifi = Ipv4Addr::new(192, 168, 1, 3);
        let ethernet = Ipv4Addr::new(192, 168, 1, 2);
        let hyper = Ipv4Addr::new(172, 28, 48, 1);
        let vpn = Ipv4Addr::new(10, 0, 0, 5);
        let mut adapters =
            vec![adapter("Ethernet 2", ethernet, 24), adapter("vEthernet (WSL (Hyper-V firewall))", hyper, 20), adapter("Wi-Fi", wifi, 24)];
        let selected = select_addresses(&adapters, Some(wifi));
        assert_eq!(selected.usable, [wifi]);
        assert_eq!(selected.excluded, [hyper, ethernet]);
        assert_eq!(select_addresses(&adapters, Some(hyper)).usable, [hyper, ethernet, wifi]);
        assert_eq!(select_addresses(&adapters, None).usable, [ethernet, wifi]);
        adapters.push(adapter("VPN", vpn, 24));
        let mut down = adapter("Down", Ipv4Addr::new(10, 1, 1, 1), 24);
        down.oper_status = IfOperStatus::Down;
        let mut tunnel = adapter("Tunnel", Ipv4Addr::new(10, 2, 1, 1), 24);
        tunnel.is_p2p = true;
        adapters.extend([down, tunnel]);
        assert_eq!(select_addresses(&adapters, Some(wifi)).usable, [wifi, vpn]);
        assert_eq!(select_addresses(&adapters, Some(Ipv4Addr::new(10, 1, 1, 1))).usable, [vpn, ethernet, wifi]);
    }
}

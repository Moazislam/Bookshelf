//! What the pairing QR code says: who the computer is, where to find it, and a
//! one-time secret that only someone who can see its screen has.
//! Never log, save or put any of this in diagnostics.
use std::net::{IpAddr, SocketAddr};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};

use super::discovery::is_allowed_peer_ip;
use super::error::{NetError, NetErrorCode, NetResult};
use super::identity::sanitize_device_name;
use super::tls::{ct_eq, fill_random};

/// Not a registered link, so nothing outside BookShelf's own scanner can start pairing.
const PREFIX: &str = "bookshelf://pair?";
const VERSION: &str = "1";
const MAX_LEN: usize = 512;
const MAX_ADDRESSES: usize = 3;
const MAX_NAME_CHARS: usize = 24;

#[derive(Clone, PartialEq, Eq)]
pub struct Secret([u8; 16]);

impl Secret {
    pub(crate) fn random() -> NetResult<Self> {
        let mut bytes = [0; 16];
        fill_random(&mut bytes)?;
        Ok(Self(bytes))
    }

    pub(crate) fn encode(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.0)
    }

    pub(crate) fn decode(text: &str) -> Option<Self> {
        Some(Self(URL_SAFE_NO_PAD.decode(text).ok()?.try_into().ok()?))
    }

    pub(crate) fn matches(&self, other: &Self) -> bool {
        ct_eq(&self.0, &other.0)
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(..)")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invite {
    pub name: String,
    pub addresses: Vec<SocketAddr>,
    pub(crate) fingerprint: [u8; 32],
    pub(crate) secret: Secret,
}

impl Invite {
    pub(crate) fn new(name: &str, addresses: &[IpAddr], port: u16, fingerprint: [u8; 32], secret: Secret) -> Self {
        Self {
            name: name.chars().take(MAX_NAME_CHARS).collect(),
            addresses: addresses.iter().take(MAX_ADDRESSES).map(|ip| SocketAddr::new(*ip, port)).collect(),
            fingerprint,
            secret,
        }
    }

    pub fn encode(&self) -> String {
        let addresses: Vec<String> = self.addresses.iter().map(ToString::to_string).collect();
        format!(
            "{PREFIX}v={VERSION}&n={}&a={}&f={}&s={}",
            utf8_percent_encode(&self.name, NON_ALPHANUMERIC),
            addresses.join(","),
            URL_SAFE_NO_PAD.encode(self.fingerprint),
            self.secret.encode(),
        )
    }

    pub fn parse(text: &str) -> NetResult<Self> {
        let bad = || NetError::new(NetErrorCode::Protocol, "not a valid pairing code");
        let query = text.trim().strip_prefix(PREFIX).filter(|q| q.len() <= MAX_LEN).ok_or_else(bad)?;
        let field = |key: &str| {
            let mut values = query.split('&').filter_map(|part| part.split_once('=')).filter(|(k, _)| *k == key).map(|(_, v)| v);
            // A repeated field could be read differently by another parser.
            values.next().filter(|_| values.next().is_none())
        };
        if field("v").ok_or_else(bad)? != VERSION {
            return Err(NetError::new(NetErrorCode::WrongVersion, "unsupported pairing code version"));
        }
        let addresses = field("a")
            .ok_or_else(bad)?
            .split(',')
            .map(|a| a.parse::<SocketAddr>().ok().filter(|a| a.port() != 0 && is_allowed_peer_ip(a.ip())))
            .collect::<Option<Vec<_>>>()
            .filter(|a| a.len() <= MAX_ADDRESSES)
            .ok_or_else(bad)?;
        let fingerprint = URL_SAFE_NO_PAD.decode(field("f").ok_or_else(bad)?).ok().and_then(|f| f.try_into().ok()).ok_or_else(bad)?;
        let secret = field("s").and_then(Secret::decode).ok_or_else(bad)?;
        let name = percent_decode_str(field("n").ok_or_else(bad)?).decode_utf8().map_err(|_| bad())?;
        Ok(Self { name: sanitize_device_name(&name), addresses, fingerprint, secret })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn invite() -> Invite {
        Invite::new("Zoë's PC & more", &["192.168.1.12".parse().unwrap()], 47656, [7; 32], Secret([9; 16]))
    }

    #[test]
    fn round_trips_and_hides_the_secret() {
        let invite = invite();
        assert_eq!(Invite::parse(&invite.encode()).unwrap(), invite);
        assert!(format!("{invite:?}").contains("secret: Secret(..)"), "the secret must not reach a log through Debug");
    }

    #[test]
    fn stays_small_enough_to_scan() {
        let ips = ["192.168.100.112", "172.16.100.112", "10.100.100.112", "10.1.1.1"].map(|ip| ip.parse().unwrap());
        let invite = Invite::new(&"A".repeat(60), &ips, 47656, [255; 32], Secret([255; 16]));
        assert_eq!(invite.addresses.len(), 3);
        assert!(invite.encode().len() < 200);
    }

    #[test]
    fn refuses_malformed_foreign_and_public_codes() {
        let good = invite().encode();
        let bad = [
            String::new(),
            "https://example.com/?v=1".into(),
            good.replace("192.168.1.12", "8.8.8.8"),
            good.replace("192.168.1.12:47656", "192.168.1.12:0"),
            good.replace("192.168.1.12:47656", "pc.example.com:47656"),
            good.replace("192.168.1.12:47656", "10.0.0.1:1,10.0.0.2:1,10.0.0.3:1,10.0.0.4:1"),
            good.replace("&s=", "&x="),
            format!("{good}&s=AAAAAAAAAAAAAAAAAAAAAA"),
            good[..good.len() - 2].into(),
            format!("{good}{}", "A".repeat(600)),
        ];
        for text in bad {
            assert_eq!(Invite::parse(&text).unwrap_err().code, NetErrorCode::Protocol, "{text}");
        }
        assert_eq!(Invite::parse(&good.replace("v=1", "v=2")).unwrap_err().code, NetErrorCode::WrongVersion);
    }
}

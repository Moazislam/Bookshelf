//! A file has its own tracked TLS connection. For a reverse transfer the phone
//! first offers a book. The receiver still chooses the key, hash and offset.
use super::frame::*;
use super::service::ConnGuard;
use super::tls::SyncConnection;
use super::{NetError, NetErrorCode, NetResult, PeerRecord};
use rustls::{ConnectionCommon, SideData};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::SocketAddr;
use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::time::Instant;

// One control-sized payload per message, including on 32-bit clients.
const BLOCK: usize = MAX_CONTROL_MSG_LEN;
pub(crate) const MAX_BOOK_BYTES: u64 = 4 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Book {
    pub sync_key: String,
    pub hash: String,
}

impl Book {
    pub fn valid(&self) -> bool {
        !self.sync_key.is_empty() && self.sync_key.len() <= 256 && self.hash.len() == 64 && self.hash.bytes().all(|b| b.is_ascii_hexdigit())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Open {
    Request {
        #[serde(flatten)]
        book: Book,
        offset: u64,
    },
    Offer {
        #[serde(flatten)]
        book: Book,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Reply {
    Ready { size: u64, hash: String },
    NotHere,
    Changed,
}

pub(crate) trait FileEngine: Send + Sync {
    fn allowed(&self, peer: &PeerRecord) -> bool;
    fn source(&self, peer: &PeerRecord, key: &str) -> Option<(PathBuf, String)>;
    fn wanted(&self, peer: &PeerRecord) -> Vec<Book>;
    fn fulfill(&self, peer: &PeerRecord, addr: SocketAddr, books: Vec<Book>);
    fn offered(&self, book: Book, link: Link);
}

fn protocol() -> NetError {
    NetError::new(NetErrorCode::Protocol, "invalid file message")
}

// Box the two rustls connection types so an incoming offer can be handed
// directly to the waiting download, including its socket cancellation guard.
trait Channel: Send {
    fn write(&mut self, kind: u8, bytes: &[u8], deadline: Instant) -> NetResult<()>;
    fn read(&mut self, kind: u8, deadline: Instant) -> NetResult<Vec<u8>>;
}

impl<C, S> Channel for SyncConnection<C>
where
    C: DerefMut + Deref<Target = ConnectionCommon<S>> + Send,
    S: SideData,
{
    fn write(&mut self, kind: u8, bytes: &[u8], deadline: Instant) -> NetResult<()> {
        self.write_raw_message(kind, bytes, deadline)
    }
    fn read(&mut self, kind: u8, deadline: Instant) -> NetResult<Vec<u8>> {
        self.read_control_message(kind, deadline)
    }
}

pub(crate) struct Link {
    channel: Box<dyn Channel>,
    pub peer: PeerRecord,
    pub guard: ConnGuard,
    limits: Limits,
}

impl Link {
    pub(super) fn new<C, S>(conn: SyncConnection<C>, guard: ConnGuard) -> Self
    where
        C: DerefMut + Deref<Target = ConnectionCommon<S>> + Send + 'static,
        S: SideData,
    {
        Self { peer: conn.peer().clone(), limits: conn.limits().clone(), channel: Box::new(conn), guard }
    }
    fn write(&mut self, kind: u8, msg: &impl Serialize) -> NetResult<()> {
        let bytes = serde_json::to_vec(msg).map_err(|_| protocol())?;
        self.channel.write(kind, &bytes, Instant::now() + self.limits.handshake_and_hello)
    }
    fn read<T: DeserializeOwned>(&mut self, kind: u8) -> NetResult<T> {
        let wait = if kind == MSG_FILE_REPLY { self.limits.apply_wait } else { self.limits.handshake_and_hello };
        let bytes = self.channel.read(kind, Instant::now() + wait)?;
        serde_json::from_slice(&bytes).map_err(|_| protocol())
    }

    pub fn offer(mut self, files: &dyn FileEngine, book: Book) -> NetResult<()> {
        self.write(MSG_FILE_OPEN, &Open::Offer { book: book.clone() })?;
        match self.read(MSG_FILE_OPEN)? {
            Open::Request { book: requested, offset } if requested == book => self.send(files, book, offset),
            _ => Err(protocol()),
        }
    }

    fn send(mut self, files: &dyn FileEngine, book: Book, offset: u64) -> NetResult<()> {
        if !book.valid() {
            return Err(protocol());
        }
        let Some((path, hash)) = files.source(&self.peer, &book.sync_key) else {
            return self.write(MSG_FILE_REPLY, &Reply::NotHere);
        };
        if hash != book.hash {
            return self.write(MSG_FILE_REPLY, &Reply::Changed);
        }
        let Ok(mut file) = File::open(&path) else { return self.write(MSG_FILE_REPLY, &Reply::NotHere) };
        let meta = file.metadata().map_err(|_| protocol())?;
        let size = meta.len();
        if !meta.is_file() || !(1..=MAX_BOOK_BYTES).contains(&size) || offset > size {
            return self.write(MSG_FILE_REPLY, &Reply::Changed);
        }
        // Hash the open handle, then seek on that same handle. Do not reopen
        // a path which might have been replaced while we were checking it.
        let deadline = Instant::now() + self.limits.apply_wait;
        let actual = digest(&mut file, size, || self.guard.check().is_ok() && Instant::now() < deadline);
        self.guard.check()?;
        if actual.as_deref() != Some(&hash) || files.source(&self.peer, &book.sync_key) != Some((path, hash.clone())) {
            return self.write(MSG_FILE_REPLY, &Reply::Changed);
        }
        file.seek(SeekFrom::Start(offset)).map_err(|_| protocol())?;
        self.write(MSG_FILE_REPLY, &Reply::Ready { size, hash })?;
        let mut buf = vec![0; BLOCK.min(self.limits.max_control_bytes)];
        let budget = ReadBudget::delta(&self.limits);
        let mut sent = 0;
        while sent < size - offset {
            self.guard.check()?;
            let count = (size - offset - sent).min(buf.len() as u64) as usize;
            let part = buf.get_mut(..count).filter(|b| !b.is_empty()).ok_or_else(protocol)?;
            file.read_exact(part).map_err(|_| protocol())?;
            self.channel.write(MSG_FILE_DATA, part, budget.progress_deadline(sent))?;
            sent += count as u64;
        }
        Ok(())
    }

    pub fn receive(
        mut self,
        book: &Book,
        size: u64,
        offset: u64,
        out: &mut impl Write,
        mut progress: impl FnMut(u64),
    ) -> Result<(), TransferError> {
        if offset > size || !(1..=MAX_BOOK_BYTES).contains(&size) {
            return Err(TransferError::Invalid);
        }
        self.write(MSG_FILE_OPEN, &Open::Request { book: book.clone(), offset })?;
        match self.read(MSG_FILE_REPLY)? {
            Reply::Ready { size: actual, hash } if actual == size && hash == book.hash => (),
            Reply::NotHere => return Err(TransferError::NotHere),
            Reply::Changed => return Err(TransferError::Changed),
            _ => return Err(TransferError::Invalid),
        }
        let budget = ReadBudget::delta(&self.limits);
        let mut received = offset;
        while received < size {
            self.guard.check()?;
            let bytes = self.channel.read(MSG_FILE_DATA, budget.progress_deadline(received - offset))?;
            if bytes.is_empty() || bytes.len() as u64 > size - received {
                return Err(TransferError::Invalid);
            }
            self.guard.check()?;
            out.write_all(&bytes).map_err(TransferError::Write)?;
            received += bytes.len() as u64;
            progress(received);
        }
        out.flush().map_err(TransferError::Write)?;
        Ok(())
    }
}

#[derive(Debug)]
pub(crate) enum TransferError {
    Net(NetError),
    NotHere,
    Changed,
    Invalid,
    Write(std::io::Error),
}
impl From<NetError> for TransferError {
    fn from(err: NetError) -> Self {
        Self::Net(err)
    }
}

pub(super) fn incoming(mut link: Link, files: &dyn FileEngine) -> NetResult<()> {
    match link.read(MSG_FILE_OPEN)? {
        Open::Request { book, offset } => link.send(files, book, offset),
        Open::Offer { book } if book.valid() => {
            files.offered(book, link);
            Ok(())
        }
        _ => Err(protocol()),
    }
}

pub(crate) fn digest(file: &mut File, len: u64, active: impl Fn() -> bool) -> Option<String> {
    let mut hash = blake3::Hasher::new();
    let mut buf = vec![0; BLOCK];
    let mut remaining = len;
    while remaining > 0 {
        if !active() {
            return None;
        }
        let n = file.read(&mut buf).ok()?;
        if n == 0 || n as u64 > remaining {
            return None;
        }
        hash.update(buf.get(..n)?);
        remaining -= n as u64;
    }
    (file.metadata().ok()?.len() == len).then(|| hash.finalize().to_hex().to_string())
}

#[cfg(test)]
mod phase5 {
    use super::*;
    use std::collections::VecDeque;

    const HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

    fn link(channel: impl Channel + 'static) -> Link {
        let peer = PeerRecord {
            device_id: "peer".into(),
            name: "name".into(),
            platform: String::new(),
            fingerprint: String::new(),
            paired_at: 0,
            last_address: None,
            last_sync_at: None,
        };
        Link { channel: Box::new(channel), guard: ConnGuard::for_test(), limits: Limits::default(), peer }
    }

    fn book() -> Book {
        Book { sync_key: "key".into(), hash: HASH.into() }
    }

    fn ready(size: u64, hash: &str) -> (u8, Vec<u8>) {
        (MSG_FILE_REPLY, serde_json::to_vec(&Reply::Ready { size, hash: hash.into() }).unwrap())
    }

    #[test]
    fn generated_large_file_is_consumed_one_block_at_a_time() {
        const SIZE: u64 = 128 * 1024 * 1024;
        struct Generated;
        impl Channel for Generated {
            fn write(&mut self, kind: u8, _: &[u8], _: Instant) -> NetResult<()> {
                assert_eq!(kind, MSG_FILE_OPEN);
                Ok(())
            }
            fn read(&mut self, kind: u8, _: Instant) -> NetResult<Vec<u8>> {
                if kind == MSG_FILE_REPLY {
                    return Ok(ready(SIZE, HASH).1);
                }
                assert_eq!(kind, MSG_FILE_DATA);
                Ok(vec![0; BLOCK])
            }
        }
        let mut previous = 0;
        link(Generated)
            .receive(&book(), SIZE, 0, &mut std::io::sink(), |received| {
                assert_eq!(received - previous, BLOCK as u64);
                previous = received;
            })
            .unwrap();
        assert_eq!(previous, SIZE);
    }

    #[test]
    fn hostile_sender_cannot_change_the_size_or_send_too_much() {
        struct Script(VecDeque<(u8, Vec<u8>)>);
        impl Channel for Script {
            fn write(&mut self, _: u8, _: &[u8], _: Instant) -> NetResult<()> {
                Ok(())
            }
            fn read(&mut self, kind: u8, _: Instant) -> NetResult<Vec<u8>> {
                let (sent, bytes) = self.0.pop_front().ok_or_else(protocol)?;
                if sent == kind { Ok(bytes) } else { Err(protocol()) }
            }
        }
        let data = |n| (MSG_FILE_DATA, vec![1; n]);
        for (script, written) in [
            (vec![ready(u64::MAX, HASH), data(9)], 0),
            (vec![ready(5, HASH), data(5)], 0),
            (vec![ready(10, &"1".repeat(64)), data(10)], 0),
            (vec![(MSG_FILE_REPLY, b"{\"kind\":\"ready\",\"size\":-1}".to_vec())], 0),
            (vec![(MSG_FILE_REPLY, vec![0xff; 99])], 0),
            (vec![ready(10, HASH), data(0)], 0),
            (vec![ready(10, HASH), data(11)], 0),
            (vec![ready(10, HASH), data(6), data(6)], 6),
            (vec![ready(10, HASH), data(6), ready(10, HASH)], 6),
        ] {
            let mut out = Vec::new();
            assert!(link(Script(script.into())).receive(&book(), 10, 0, &mut out, |_| {}).is_err());
            assert_eq!(out.len(), written);
        }
        for hash in ["", "../../../../library.db", &"g".repeat(64)] {
            assert!(!Book { sync_key: "key".into(), hash: hash.into() }.valid());
        }
    }
}

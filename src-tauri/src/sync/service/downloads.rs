use super::*;
use crate::commands::documents::remote;
use crate::document_processing::Format;
use files::{Book, FileEngine, Link, MAX_BOOK_BYTES, TransferError};
use rusqlite::OptionalExtension;
use std::collections::{HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::net::SocketAddr;
use std::sync::Condvar;
use std::sync::atomic::{AtomicBool, Ordering};

const CANCELED: &str = "The download was canceled.";
const STORAGE: &str = "Could not save the book on this device.";
const FULL: &str = "There is not enough free space for this book.";
const CHANGED: &str = "The book changed on the other device. Sync again.";
const INVALID: &str = "The book has an invalid size or file type.";
const NOT_HERE: &str = "The other device does not have this book.";
const UNAVAILABLE: &str = "No approved device is available for this book.";
const WAIT: Duration = Duration::from_secs(600);
const TICK: Duration = Duration::from_millis(200);

fn storage(err: io::Error) -> AppError {
    invalid(if matches!(err.kind(), io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded) { FULL } else { STORAGE })
}

#[cfg(unix)]
fn available(dir: &Path) -> Option<u64> {
    let stat = rustix::fs::statvfs(dir).ok()?;
    Some(stat.f_bavail.saturating_mul(stat.f_frsize))
}

#[cfg(windows)]
fn available(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<_> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: wide is NUL-terminated, free is writable, other outputs are optional.
    let ok = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut())
    };
    (ok != 0).then_some(free)
}

struct Wanted {
    book: Book,
    peers: Vec<PeerRecord>,
    tx: mpsc::SyncSender<Link>,
}

impl Wanted {
    fn includes(&self, peer: &PeerRecord) -> bool {
        self.peers.iter().any(|p| p.device_id == peer.device_id && p.fingerprint == peer.fingerprint)
    }
}

#[derive(Default)]
struct Job {
    id: String,
    canceled: AtomicBool,
    transport: Mutex<Option<Arc<AtomicBool>>>,
    wanted: Mutex<Option<Wanted>>,
    last: Mutex<Option<(Instant, &'static str)>>,
    counts: Mutex<(u64, u64)>,
}

impl Job {
    fn active(&self) -> bool {
        !self.canceled.load(Ordering::Acquire)
    }
    fn check(&self) -> AppResult<()> {
        if self.active() { Ok(()) } else { Err(invalid(CANCELED)) }
    }
    fn cancel(&self) {
        self.canceled.store(true, Ordering::Release);
        if let Some(flag) = lock(&self.transport).as_ref() {
            flag.store(true, Ordering::Release);
        }
    }
    fn bind(&self, flag: Arc<AtomicBool>) {
        let mut current = lock(&self.transport);
        if !self.active() {
            flag.store(true, Ordering::Release);
        }
        *current = Some(flag);
    }
    fn event(&self, owner: &Controller, state: &'static str, message: Option<&str>) {
        let mut last = lock(&self.last);
        // Only repeated progress is throttled. A new state is always shown.
        if message.is_none() && last.is_some_and(|(at, shown)| shown == state && at.elapsed() < TICK) {
            return;
        }
        *last = Some((Instant::now(), state));
        drop(last);
        let (received, total) = *lock(&self.counts);
        owner.emit(
            "sync-download",
            serde_json::json!({"documentId":self.id,"state":state,"received":received,"total":total,"message":message}),
        );
    }
}

#[cfg(test)]
type WriteHook = Box<dyn FnMut(u64) -> io::Result<()> + Send>;

#[derive(Default)]
pub(super) struct Queue {
    jobs: Mutex<VecDeque<Arc<Job>>>,
    wake: Condvar,
    #[cfg(test)]
    pub(super) on_write: Mutex<Option<WriteHook>>,
}

impl Queue {
    pub(super) fn cancel_all(&self) {
        for job in lock(&self.jobs).iter() {
            job.cancel();
        }
        self.wake.notify_all();
    }
    fn first(&self) -> Option<Arc<Job>> {
        lock(&self.jobs).front().cloned()
    }
    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        lock(&self.jobs).len()
    }
}

impl Adapter {
    fn file_runtime(&self, peer: &PeerRecord) -> Option<Arc<Running>> {
        let owner = self.owner().ok()?;
        let running = owner.running().ok()?;
        (std::ptr::eq(self, running.adapter.as_ref())
            && adapter::approved(&owner, peer)
            && running.service.peers().iter().any(|p| p.device_id == peer.device_id && p.fingerprint == peer.fingerprint))
        .then_some(running)
    }
}

impl FileEngine for Adapter {
    fn allowed(&self, peer: &PeerRecord) -> bool {
        self.file_runtime(peer).is_some()
    }
    fn source(&self, peer: &PeerRecord, key: &str) -> Option<(PathBuf, String)> {
        let gate = lock(&self.gate);
        self.file_runtime(peer)?;
        gate.as_ref()?
            .query_row("SELECT path,hash FROM documents WHERE sync_key=?1 AND remote_only=0 AND missing=0", [key], |r| {
                Ok((PathBuf::from(r.get::<_, String>(0)?), r.get(1)?))
            })
            .ok()
    }
    fn wanted(&self, peer: &PeerRecord) -> Vec<Book> {
        let Some(job) = self.file_runtime(peer).and_then(|r| r.downloads.first()) else { return vec![] };
        lock(&job.wanted).as_ref().filter(|w| job.active() && w.includes(peer)).map(|w| w.book.clone()).into_iter().collect()
    }
    fn fulfill(&self, peer: &PeerRecord, addr: SocketAddr, books: Vec<Book>) {
        let Some(running) = self.file_runtime(peer) else { return };
        let peer = peer.clone();
        let _ = std::thread::Builder::new().name("bookshelf-send".into()).spawn(move || {
            for book in books.into_iter().filter(Book::valid).take(20) {
                if let Ok(link) = running.service.file_connection(&peer, Some(addr), |_| {}) {
                    let _ = link.offer(running.adapter.as_ref(), book);
                }
            }
        });
    }
    fn offered(&self, book: Book, link: Link) {
        let Some(job) = self.file_runtime(&link.peer).and_then(|r| r.downloads.first()) else { return };
        if let Some(w) = lock(&job.wanted).as_ref()
            && job.active()
            && w.book == book
            && w.includes(&link.peer)
        {
            let _ = w.tx.try_send(link);
        }
    }
}

struct Target {
    book: Book,
    size: u64,
    format: Format,
    path: PathBuf,
}

impl Controller {
    pub(super) fn cleanup_downloads(&self, db: &Connection) {
        let _partial = lock(&self.partial);
        let dir = self.dir.join("sync/partial");
        if fs::symlink_metadata(&dir).is_ok_and(|m| !m.is_dir()) {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else { return };
        let Ok(mut stmt) = db.prepare("SELECT hash FROM documents WHERE remote_only=1") else { return };
        let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else { return };
        let Ok(known) = rows.collect::<Result<HashSet<_>, _>>() else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|ext| ext != "part") || !entry.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let stale = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > Duration::from_secs(7 * 86400));
            if stale || !path.file_stem().and_then(|s| s.to_str()).is_some_and(|s| known.contains(s)) {
                let _ = fs::remove_file(path);
            }
        }
    }
    pub(crate) fn cancel_download(&self, id: &str) {
        if let Ok(r) = self.running() {
            for job in lock(&r.downloads.jobs).iter().filter(|j| j.id == id) {
                job.cancel();
            }
            r.downloads.wake.notify_all();
        }
    }
    pub(crate) fn download_book(&self, id: &str) -> AppResult<()> {
        let running = self.running()?;
        let queue = &running.downloads;
        let job = Arc::new(Job { id: id.into(), ..Job::default() });
        {
            let gate = lock(&running.adapter.gate);
            gate.as_ref().ok_or_else(|| invalid(OFF))?;
            running.adapter.owner()?;
            let mut jobs = lock(&queue.jobs);
            if jobs.iter().any(|j| j.id == id && j.active()) {
                return Err(invalid("This book is already downloading."));
            }
            jobs.push_back(job.clone());
        }
        let mut jobs = lock(&queue.jobs);
        while job.active() && !jobs.front().is_some_and(|j| Arc::ptr_eq(j, &job)) {
            jobs = queue.wake.wait(jobs).unwrap_or_else(|e| e.into_inner());
        }
        drop(jobs);
        let result = job.check().and_then(|_| self.run_download(&running, &job));
        let result = match result {
            Ok(()) => {
                job.event(self, "done", None);
                Ok(())
            }
            Err(err) => {
                let canceled = !job.active();
                let message = if canceled {
                    CANCELED.into()
                } else {
                    match err {
                        AppError::Invalid(s) => s,
                        AppError::Io(e) => storage(e).to_string(),
                        AppError::Db(rusqlite::Error::SqliteFailure(e, _)) if e.code == rusqlite::ErrorCode::DiskFull => FULL.into(),
                        _ => STORAGE.into(),
                    }
                };
                job.event(self, if canceled { "canceled" } else { "failed" }, Some(&message));
                Err(invalid(&message))
            }
        };
        lock(&queue.jobs).retain(|j| !Arc::ptr_eq(j, &job));
        queue.wake.notify_all();
        result
    }

    fn target(&self, running: &Running, id: &str) -> AppResult<Option<Target>> {
        let gate = lock(&running.adapter.gate);
        let db = gate.as_ref().ok_or_else(|| invalid(OFF))?;
        let Some((book, size, format)) = db
            .query_row("SELECT sync_key,hash,file_size,format FROM documents WHERE id=?1 AND remote_only=1", [id], |r| {
                Ok((Book { sync_key: r.get(0)?, hash: r.get(1)? }, r.get::<_, i64>(2)?, r.get::<_, String>(3)?))
            })
            .optional()?
        else {
            return Ok(None);
        };
        let size = u64::try_from(size).map_err(|_| invalid(INVALID))?;
        if !book.valid() || !(1..=MAX_BOOK_BYTES).contains(&size) {
            return Err(invalid(INVALID));
        }
        let format =
            Format::from_path(Path::new(&format!("book.{format}"))).filter(|f| f.as_str() == format).ok_or_else(|| invalid(INVALID))?;
        let path = self.dir.join("sync/partial").join(format!("{}.part", book.hash));
        Ok(Some(Target { book, size, format, path }))
    }

    fn run_download(&self, running: &Running, job: &Job) -> AppResult<()> {
        if !self.allowed() {
            return Err(invalid(PERMISSION));
        }
        let Some(target) = self.target(running, &job.id)? else { return Ok(()) };
        let mut peers: Vec<_> = running.service.peers().into_iter().filter(|p| adapter::approved(self, p)).collect();
        peers.sort_by_key(|p| std::cmp::Reverse(p.last_sync_at));
        if peers.is_empty() {
            return Err(invalid(UNAVAILABLE));
        }
        let (mut output, offset) = {
            let _partial = lock(&self.partial);
            job.check()?;
            let dir = self.dir.join("sync/partial");
            fs::create_dir_all(&dir)?;
            if !fs::symlink_metadata(&dir)?.is_dir() || fs::symlink_metadata(&target.path).is_ok_and(|m| !m.is_file()) {
                return Err(invalid(STORAGE));
            }
            // Longer than the book: damaged here, so start again.
            if fs::metadata(&target.path).is_ok_and(|m| m.len() > target.size) {
                fs::remove_file(&target.path)?;
            }
            let file = OpenOptions::new().create(true).append(true).open(&target.path)?;
            let offset = file.metadata()?.len();
            if available(&dir).ok_or_else(|| invalid(STORAGE))? < target.size - offset {
                return Err(invalid(FULL));
            }
            (file, offset)
        };
        *lock(&job.counts) = (offset, target.size);
        let mut transfer = Transfer { owner: self, job, running, target: &target, output: &mut output };
        let peer = transfer.fetch(peers)?;
        drop(output);
        job.check()?;
        job.event(self, "checking", None);
        let actual = files::digest(&mut File::open(&target.path)?, target.size, || job.active());
        job.check()?;
        if actual.as_ref() != Some(&target.book.hash) {
            let _partial = lock(&self.partial);
            job.check()?;
            fs::remove_file(&target.path)?;
            return Err(invalid("The downloaded book did not match its expected content."));
        }
        let prepared = match remote::prepare(&target.path, target.format, || job.active()) {
            Ok(prepared) => prepared,
            Err(AppError::Io(e)) => return Err(storage(e)),
            Err(_) => {
                let _partial = lock(&self.partial);
                job.check()?;
                // These are the right bytes, but they will never open. Do not keep them.
                fs::remove_file(&target.path)?;
                return Err(invalid(INVALID));
            }
        };
        job.check()?;
        let mut gate = lock(&running.adapter.gate);
        let db = gate.as_mut().ok_or_else(|| invalid(OFF))?;
        job.check()?;
        if !running.adapter.allowed(&peer) {
            return Err(invalid(UNAVAILABLE));
        }
        if !prepared.publish(db, &self.dir, &target.path, &job.id, &target.book.hash, || job.active())? {
            let _ = fs::remove_file(&target.path);
            // Deleted, or here in another way: nothing to report. Still remote:
            // a sync gave the book different content while this one arrived.
            if db.prepare("SELECT 1 FROM documents WHERE id=?1 AND remote_only=1")?.exists([&job.id])? {
                return Err(invalid(CHANGED));
            }
        } else {
            self.emit("sync-applied", serde_json::json!({"documents":[job.id]}));
        }
        Ok(())
    }
}

struct Transfer<'a> {
    owner: &'a Controller,
    running: &'a Running,
    job: &'a Job,
    target: &'a Target,
    output: &'a mut File,
}

impl Write for Transfer<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        #[cfg(test)]
        if let Some(hook) = lock(&self.running.downloads.on_write).as_mut() {
            hook(self.output.metadata()?.len())?;
        }
        // Exclude writes by a detached generation during restart cleanup.
        let _partial = lock(&self.owner.partial);
        if !self.job.active() {
            return Err(io::ErrorKind::ConnectionAborted.into());
        }
        self.output.write(bytes)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.output.sync_data()
    }
}

impl Transfer<'_> {
    fn attempt(&mut self, link: Link) -> AppResult<Result<PeerRecord, &'static str>> {
        let peer = link.peer.clone();
        let job = self.job;
        job.bind(link.guard.cancel_flag());
        job.check()?;
        let offset = self.output.metadata()?.len();
        let owner = self.owner;
        let total = self.target.size;
        let book = self.target.book.clone();
        let result = link.receive(&book, total, offset, self, |received| {
            *lock(&job.counts) = (received, total);
            job.event(owner, "downloading", None);
        });
        job.check()?;
        Ok(match result {
            Ok(()) => Ok(peer),
            Err(TransferError::Write(e)) => return Err(storage(e)),
            // Another device may still have a proper copy.
            Err(TransferError::Invalid) => Err(INVALID),
            Err(TransferError::Net(e)) => Err(e.user_message()),
            Err(TransferError::NotHere) => Err(NOT_HERE),
            Err(TransferError::Changed) => Err(CHANGED),
        })
    }

    fn fetch(&mut self, peers: Vec<PeerRecord>) -> AppResult<PeerRecord> {
        let mut phones = vec![];
        let mut last = UNAVAILABLE;
        for peer in peers {
            self.job.check()?;
            if matches!(peer.platform.as_str(), "android" | "ios") && peer.last_address.is_none() {
                phones.push(peer);
                continue;
            }
            self.job.event(self.owner, "connecting", None);
            match self.running.service.file_connection(&peer, None, |flag| self.job.bind(flag)) {
                Ok(link) => match self.attempt(link)? {
                    Ok(peer) => return Ok(peer),
                    Err(reason) => last = reason,
                },
                Err(e) => last = e.user_message(),
            }
        }
        if phones.is_empty() || self.running.service.port().is_none() {
            return Err(invalid(last));
        }
        let (tx, rx) = mpsc::sync_channel(1);
        let deadline = Instant::now() + WAIT;
        while let Some(first) = phones.first() {
            let message = format!("Waiting for {}. Open BookShelf on it.", sanitize_device_name(&first.name));
            *lock(&self.job.wanted) = Some(Wanted { book: self.target.book.clone(), peers: phones.clone(), tx: tx.clone() });
            self.job.event(self.owner, "connecting", Some(&message));
            let link = loop {
                self.job.check()?;
                if Instant::now() >= deadline {
                    return Err(invalid("The device did not connect in time. Open BookShelf on it and try again."));
                }
                if let Ok(link) = rx.recv_timeout(Duration::from_millis(100))
                    && phones.iter().any(|p| p.device_id == link.peer.device_id)
                {
                    break link;
                }
            };
            *lock(&self.job.wanted) = None;
            phones.retain(|p| p.device_id != link.peer.device_id);
            match self.attempt(link)? {
                Ok(peer) => return Ok(peer),
                Err(reason) => last = reason,
            }
        }
        Err(invalid(last))
    }
}

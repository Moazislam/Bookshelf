use crate::error::{AppError, AppResult};
use flate2::read::MultiGzDecoder;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const LOCK_NAME: &str = ".lock";
/// Guards against gzip bombs. Dictionary packs are built to stay under 80 MiB installed.
const MAX_UNPACKED: u64 = 128 * 1024 * 1024;

#[derive(Clone, Copy)]
pub struct ModelFile {
    pub id: &'static str,
    pub url: &'static str,
    /// For gzip files, `sha256` and `size` describe the compressed download.
    pub sha256: &'static str,
    pub size: u64,
    pub gzip: bool,
}

fn sibling(dir: &Path, file: &ModelFile, suffix: &str) -> PathBuf {
    dir.join(format!("{}.{suffix}", file.id))
}

fn partial_path(dir: &Path, file: &ModelFile) -> PathBuf {
    sibling(dir, file, "part")
}

pub(crate) fn installed(dir: &Path, files: &[ModelFile]) -> bool {
    files.iter().all(|file| file_present(dir, file))
}

fn file_present(dir: &Path, file: &ModelFile) -> bool {
    let Ok(meta) = fs::metadata(dir.join(file.id)) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    if file.gzip {
        let Ok(sidecar) = fs::read_to_string(sibling(dir, file, "sha256")) else {
            return false;
        };
        let mut fields = sidecar.split_ascii_whitespace();
        return matches!(
            (fields.next(), fields.next(), fields.next()),
            (Some(hash), Some(len), None)
                if hash.eq_ignore_ascii_case(file.sha256) && len.parse::<u64>() == Ok(meta.len())
        );
    }
    meta.len() == file.size
}

fn hash_file(path: &Path) -> io::Result<Sha256> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(hash)
}

fn hash_matches(hash: Sha256, file: &ModelFile) -> bool {
    format!("{:x}", hash.finalize()).eq_ignore_ascii_case(file.sha256)
}

fn hash_mismatch(file: &ModelFile) -> AppError {
    AppError::Other(format!("SHA-256 mismatch for file {}", file.id))
}

fn content_range_matches(range: &str, offset: u64, size: u64) -> bool {
    let Some((unit, range)) = range.split_once(' ') else {
        return false;
    };
    let Some((bounds, total)) = range.split_once('/') else {
        return false;
    };
    let Some((start, end)) = bounds.split_once('-') else {
        return false;
    };
    unit.eq_ignore_ascii_case("bytes")
        && [(start, offset), (end, size - 1), (total, size)]
            .into_iter()
            .all(|(value, expected)| value.bytes().all(|byte| byte.is_ascii_digit()) && value.parse::<u64>() == Ok(expected))
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn open_lock_file(path: &Path) -> io::Result<File> {
    OpenOptions::new().write(true).create(true).truncate(false).open(path)
}

// Keep this lock in the parent and hold it while opening or removing a pack's lock.
// Otherwise an opener could acquire the old handle after the pack lock was replaced.
fn lock_parent(dir: &Path) -> io::Result<File> {
    let lock = open_lock_file(&dir.with_file_name(".downloads.lock"))?;
    lock.lock()?;
    Ok(lock)
}

fn try_lock_directory(dir: &Path) -> AppResult<File> {
    let lock = open_lock_file(&dir.join(LOCK_NAME))?;
    match lock.try_lock() {
        Ok(()) => Ok(lock),
        Err(TryLockError::WouldBlock) => Err(AppError::Other("Another BookShelf window is already downloading these files".into())),
        Err(TryLockError::Error(err)) => Err(err.into()),
    }
}

pub(crate) fn delete_files(dir: &Path, files: &[ModelFile]) -> AppResult<()> {
    if !dir.try_exists()? {
        return Ok(());
    }
    let lock = {
        let _parent_lock = lock_parent(dir)?;
        if !dir.try_exists()? {
            return Ok(());
        }
        try_lock_directory(dir)?
    };
    for file in files {
        remove_if_present(&dir.join(file.id))?;
        for suffix in ["part", "unpack", "sha256"] {
            remove_if_present(&sibling(dir, file, suffix))?;
        }
    }
    for entry in fs::read_dir(dir)? {
        if entry?.file_name() != LOCK_NAME {
            return Ok(());
        }
    }
    let _parent_lock = lock_parent(dir)?;
    remove_if_present(&dir.join(LOCK_NAME))?;
    drop(lock);
    let _ = fs::remove_dir(dir);
    Ok(())
}

/// Writes model files shipped inside the app (checked against the manifest when the app was built)
/// unless a complete copy is already there. Returns whether anything was written.
pub(crate) fn install_embedded(dir: &Path, files: &[(ModelFile, &[u8])]) -> AppResult<bool> {
    if files.iter().all(|(file, _)| file_present(dir, file)) {
        return Ok(false);
    }
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)?;
    }
    let _lock = {
        let _parent_lock = lock_parent(dir)?;
        fs::create_dir_all(dir)?;
        try_lock_directory(dir)?
    };
    for (file, bytes) in files {
        if file_present(dir, file) {
            continue;
        }
        if file.gzip || bytes.len() as u64 != file.size {
            return Err(AppError::Other(format!("The built-in model file {} is damaged", file.id)));
        }
        let partial = partial_path(dir, file);
        fs::write(&partial, bytes)?;
        fs::rename(&partial, dir.join(file.id))?;
    }
    Ok(true)
}

pub(crate) fn download_files(dir: &Path, files: &[ModelFile], mut progress: impl FnMut(u64, u64)) -> AppResult<()> {
    if let Some(parent) = dir.parent() {
        fs::create_dir_all(parent)?;
    }
    let _lock = {
        let _parent_lock = lock_parent(dir)?;
        fs::create_dir_all(dir)?;
        try_lock_directory(dir)?
    };
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_secs(180)))
        .build()
        .into();
    let total: u64 = files.iter().map(|file| file.size).sum();
    let mut completed = 0;
    for file in files {
        download_file(&agent, dir, file, |received| progress(completed + received, total))?;
        completed += file.size;
    }
    Ok(())
}

fn download_file(agent: &ureq::Agent, dir: &Path, file: &ModelFile, mut progress: impl FnMut(u64)) -> AppResult<()> {
    let destination = dir.join(file.id);
    let partial = partial_path(dir, file);
    if file_present(dir, file) && (file.gzip || hash_matches(hash_file(&destination)?, file)) {
        if file.gzip {
            remove_if_present(&partial)?;
        }
        progress(file.size);
        return Ok(());
    }
    remove_if_present(&destination)?;
    remove_if_present(&sibling(dir, file, "sha256"))?;

    let mut received = match fs::metadata(&partial) {
        Ok(meta) => meta.len(),
        Err(err) if err.kind() == io::ErrorKind::NotFound => 0,
        Err(err) => return Err(err.into()),
    };
    if received == file.size && partial.is_file() {
        if !hash_matches(hash_file(&partial)?, file) {
            remove_if_present(&partial)?;
            return Err(hash_mismatch(file));
        }
        finalise(dir, file)?;
        progress(file.size);
        return Ok(());
    }
    if received > file.size {
        remove_if_present(&partial)?;
        received = 0;
    }

    let mut retried = false;
    let mut response = loop {
        let mut request = agent.get(file.url).header("Accept-Encoding", "identity");
        if received > 0 {
            request = request.header("Range", format!("bytes={received}-"));
        }
        let response = request
            .config()
            .http_status_as_error(false)
            .build()
            .call()
            .map_err(|err| AppError::Other(format!("Could not download file {}: {err}", file.id)))?;

        match response.status().as_u16() {
            200 => {
                received = 0;
                break response;
            }
            206 if received > 0
                && response
                    .headers()
                    .get("content-range")
                    .and_then(|value| value.to_str().ok())
                    .is_some_and(|range| content_range_matches(range, received, file.size)) =>
            {
                break response;
            }
            206 | 416 if !retried => {
                remove_if_present(&partial)?;
                received = 0;
                retried = true;
            }
            status => {
                return Err(AppError::Other(format!("Unexpected download status {status} for file {}", file.id)));
            }
        }
    };

    let mut hash = if received > 0 { hash_file(&partial)? } else { Sha256::new() };
    let mut output = OpenOptions::new().create(true).write(true).append(received > 0).truncate(received == 0).open(&partial)?;
    let mut body = response.body_mut().as_reader();
    let mut buffer = [0; 64 * 1024];
    let mut last_progress = Instant::now();
    progress(received);
    loop {
        let n = body.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        received += n as u64;
        if received > file.size {
            drop(output);
            remove_if_present(&partial)?;
            return Err(AppError::Other(format!("Download exceeds the expected size of file {}", file.id)));
        }
        hash.update(&buffer[..n]);
        output.write_all(&buffer[..n])?;
        if last_progress.elapsed() >= PROGRESS_INTERVAL && received < file.size {
            progress(received);
            last_progress = Instant::now();
        }
    }

    // A short transfer can resume. A complete file with the wrong digest cannot.
    if received != file.size {
        return Err(AppError::Other(format!("Incomplete download of file {}", file.id)));
    }
    if !hash_matches(hash, file) {
        drop(output);
        remove_if_present(&partial)?;
        return Err(hash_mismatch(file));
    }
    output.sync_all()?;
    drop(output);
    finalise(dir, file)?;
    progress(received);
    Ok(())
}

/// Moves a verified `.part` into place, unpacking it first for gzip files.
fn finalise(dir: &Path, file: &ModelFile) -> AppResult<()> {
    let partial = partial_path(dir, file);
    let destination = dir.join(file.id);
    if !file.gzip {
        fs::rename(&partial, &destination)?;
        return Ok(());
    }
    let unpacked = sibling(dir, file, "unpack");
    let written = match unpack_gzip(&partial, &unpacked, MAX_UNPACKED) {
        Ok(written) => written,
        Err(err) => {
            let _ = remove_if_present(&unpacked);
            let err = match err {
                UnpackError::Data(err) => {
                    remove_if_present(&partial)?;
                    err
                }
                UnpackError::Io(err) => err,
            };
            return Err(AppError::Other(format!("Could not unpack file {}: {err}", file.id)));
        }
    };
    fs::rename(&unpacked, &destination)?;
    fs::write(sibling(dir, file, "sha256"), format!("{} {written}", file.sha256))?;
    remove_if_present(&partial)?;
    Ok(())
}

#[derive(Debug)]
enum UnpackError {
    Data(io::Error),
    Io(io::Error),
}

impl From<io::Error> for UnpackError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

fn unpack_gzip(source: &Path, target: &Path, limit: u64) -> Result<u64, UnpackError> {
    let mut decoder = MultiGzDecoder::new(File::open(source)?).take(limit + 1);
    let mut output = File::create(target)?;
    let mut buffer = [0; 64 * 1024];
    let mut written = 0;
    loop {
        let n = match decoder.read(&mut buffer) {
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            // flate2 reports malformed gzip and premature EOF as these errors.
            Err(err)
                if err.raw_os_error().is_none()
                    && matches!(err.kind(), io::ErrorKind::InvalidInput | io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof) =>
            {
                return Err(UnpackError::Data(err));
            }
            result => result?,
        };
        if n == 0 {
            break;
        }
        written += n as u64;
        if written > limit {
            return Err(UnpackError::Data(io::Error::new(io::ErrorKind::InvalidData, "unpacked size exceeds the limit")));
        }
        output.write_all(&buffer[..n])?;
    }
    output.sync_all()?;
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    fn local_server(response: impl Into<Vec<u8>>, required_header: Option<&'static str>) -> (String, std::thread::JoinHandle<()>) {
        local_server_sequence([(response.into(), required_header)])
    }

    fn local_server_sequence<const N: usize>(responses: [(Vec<u8>, Option<&'static str>); N]) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            for (response, required_range) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let headers: Vec<_> = BufReader::new(&stream).lines().map(Result::unwrap).take_while(|line| !line.is_empty()).collect();
                let range = headers.iter().find(|line| line.split_once(':').is_some_and(|(name, _)| name.eq_ignore_ascii_case("range")));
                match required_range {
                    Some(header) => {
                        assert!(range.is_some_and(|line| line.eq_ignore_ascii_case(header)));
                    }
                    None => assert!(range.is_none(), "{headers:?}"),
                }
                stream.write_all(&response).unwrap();
            }
        });
        (url, handle)
    }

    fn test_agent() -> ureq::Agent {
        ureq::Agent::config_builder().proxy(None).timeout_global(Some(Duration::from_secs(5))).build().into()
    }

    fn hello_file(url: String) -> ModelFile {
        ModelFile {
            id: "model",
            url: url.leak(),
            sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
            size: 5,
            gzip: false,
        }
    }

    #[test]
    fn download_holds_the_directory_lock_against_download_and_delete() {
        let parent = tempfile::tempdir().unwrap();
        let dir = parent.path().join("pack");
        fs::create_dir(&dir).unwrap();
        let file = hello_file(String::new());
        let files = [file];
        let partial = partial_path(&dir, &file);
        fs::write(&partial, b"hello").unwrap();

        let held = open_lock_file(&dir.join(LOCK_NAME)).unwrap();
        held.try_lock().unwrap();
        let busy = "Another BookShelf window is already downloading these files";
        assert_eq!(download_files(&dir, &files, |_, _| {}).unwrap_err().to_string(), busy);
        assert_eq!(delete_files(&dir, &files).unwrap_err().to_string(), busy);
        assert_eq!(fs::read(&partial).unwrap(), b"hello");
        assert!(!installed(&dir, &files));
        drop(held);

        download_files(&dir, &files, |_, _| {
            assert_eq!(delete_files(&dir, &files).unwrap_err().to_string(), busy);
        })
        .unwrap();
        assert!(installed(&dir, &files));
        assert!(dir.join(LOCK_NAME).is_file());

        let other = dir.join("other");
        fs::write(&other, b"unrelated").unwrap();
        delete_files(&dir, &files).unwrap();
        assert!(!installed(&dir, &files));
        assert_eq!(fs::read(&other).unwrap(), b"unrelated");
        assert!(dir.join(LOCK_NAME).is_file());
        fs::remove_file(other).unwrap();
        delete_files(&dir, &files).unwrap();
        assert!(!dir.join(LOCK_NAME).exists());
    }

    #[test]
    fn embedded_files_are_written_once_and_damaged_ones_rejected() {
        let parent = tempfile::tempdir().unwrap();
        let dir = parent.path().join("pack");
        let file = hello_file(String::new());
        assert!(install_embedded(&dir, &[(file, b"hello")]).unwrap());
        assert!(installed(&dir, &[file]));
        assert!(!partial_path(&dir, &file).exists());
        // A complete copy is left alone.
        assert!(!install_embedded(&dir, &[(file, b"hello")]).unwrap());

        fs::remove_file(dir.join(file.id)).unwrap();
        let damaged = install_embedded(&dir, &[(file, b"hell")]).unwrap_err();
        assert_eq!(damaged.to_string(), "The built-in model file model is damaged");
        assert!(!installed(&dir, &[file]));
    }

    #[test]
    fn wrong_hash_does_not_leave_a_model_or_partial() {
        let dir = tempfile::tempdir().unwrap();
        let (url, server) = local_server("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello", None);
        let file = ModelFile {
            id: "model",
            url: url.leak(),
            sha256: "0000000000000000000000000000000000000000000000000000000000000000",
            size: 5,
            gzip: false,
        };
        let err = download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap_err();
        assert!(err.to_string().contains("SHA-256 mismatch"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        server.join().unwrap();
    }

    #[test]
    fn resumes_and_hashes_partial_content() {
        let dir = tempfile::tempdir().unwrap();
        let (url, server) = local_server(
            "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 2-4/5\r\n\r\nllo",
            Some("Range: bytes=2-"),
        );
        let file = hello_file(url);
        let partial = partial_path(dir.path(), &file);
        fs::write(&partial, b"he").unwrap();
        let mut observed = Vec::new();
        download_file(&test_agent(), dir.path(), &file, |received| observed.push(received)).unwrap();
        assert_eq!(observed, [2, 5]);
        assert_eq!(fs::read(dir.path().join(file.id)).unwrap(), b"hello");
        assert!(!partial.exists());
        server.join().unwrap();
    }

    #[test]
    fn restarts_after_a_rejected_range() {
        let invalid_responses = [
            "HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 3-4/5\r\nContent-Length: 2\r\n\r\nlo",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 2-3/5\r\nContent-Length: 2\r\n\r\nll",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 2-4/6\r\nContent-Length: 3\r\n\r\nllo",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes +2-4/5\r\nContent-Length: 3\r\n\r\nllo",
            "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\n\r\nllo",
        ];
        for response in invalid_responses {
            let dir = tempfile::tempdir().unwrap();
            let (url, server) = local_server_sequence([(response.into(), Some("Range: bytes=2-")), (http_ok(b"hello"), None)]);
            let file = hello_file(url);
            let partial = partial_path(dir.path(), &file);
            fs::write(&partial, b"xx").unwrap();
            let mut observed = Vec::new();
            download_file(&test_agent(), dir.path(), &file, |received| {
                observed.push(received);
            })
            .unwrap();
            assert_eq!(observed, [0, 5]);
            assert_eq!(fs::read(dir.path().join(file.id)).unwrap(), b"hello");
            assert!(!partial.exists());
            server.join().unwrap();
        }
    }

    #[test]
    fn rejects_a_second_bad_range_response() {
        let dir = tempfile::tempdir().unwrap();
        let (url, server) = local_server_sequence([
            ("HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".into(), Some("Range: bytes=2-")),
            ("HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\n\r\nllo".into(), None),
        ]);
        let file = hello_file(url);
        let partial = partial_path(dir.path(), &file);
        fs::write(&partial, b"he").unwrap();
        let err = download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap_err();
        assert!(err.to_string().contains("Unexpected download status 206"));
        assert!(!partial.exists());
        server.join().unwrap();
    }

    #[test]
    fn restarts_when_the_server_ignores_range() {
        let dir = tempfile::tempdir().unwrap();
        let (url, server) = local_server(http_ok(b"hello"), Some("Range: bytes=2-"));
        let file = hello_file(url);
        fs::write(partial_path(dir.path(), &file), b"xx").unwrap();
        download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap();
        assert_eq!(fs::read(dir.path().join(file.id)).unwrap(), b"hello");
        server.join().unwrap();
    }

    fn gzip_bytes(data: &[u8]) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(data).unwrap();
        encoder.finish().unwrap()
    }

    fn gzip_file(url: String, compressed: &[u8]) -> ModelFile {
        ModelFile {
            id: "model.bin",
            url: url.leak(),
            sha256: format!("{:x}", Sha256::digest(compressed)).leak(),
            size: compressed.len() as u64,
            gzip: true,
        }
    }

    fn http_ok(body: &[u8]) -> Vec<u8> {
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len());
        [head.as_bytes(), body].concat()
    }

    #[test]
    fn downloads_and_unpacks_concatenated_gzip_members() {
        let parent = tempfile::tempdir().unwrap();
        let dir = parent.path().join("pack");
        fs::create_dir(&dir).unwrap();
        let compressed = [gzip_bytes(b"unpacked "), gzip_bytes(b"model bytes")].concat();
        let (url, server) = local_server(http_ok(&compressed), None);
        let file = gzip_file(url, &compressed);
        let mut observed = Vec::new();
        download_file(&test_agent(), &dir, &file, |received| observed.push(received)).unwrap();
        assert_eq!(observed.last(), Some(&file.size));
        assert_eq!(fs::read(dir.join("model.bin")).unwrap(), b"unpacked model bytes");
        assert_eq!(fs::read_to_string(dir.join("model.bin.sha256")).unwrap(), format!("{} 20", file.sha256));
        assert!(installed(&dir, &[file]));
        for suffix in ["part", "unpack"] {
            assert!(!sibling(&dir, &file, suffix).exists());
        }

        delete_files(&dir, &[file]).unwrap();
        assert!(!dir.exists());
        server.join().unwrap();
    }

    #[test]
    fn gzip_installation_requires_the_pinned_hash_and_full_length() {
        let dir = tempfile::tempdir().unwrap();
        let compressed = gzip_bytes(b"data");
        let file = gzip_file(String::new(), &compressed);
        let destination = dir.path().join(file.id);
        let sidecar = sibling(dir.path(), &file, "sha256");
        fs::write(&destination, b"data").unwrap();
        assert!(!installed(dir.path(), &[file]));
        fs::write(&sidecar, format!("{} 4", "0".repeat(64))).unwrap();
        assert!(!installed(dir.path(), &[file]));
        fs::write(&sidecar, file.sha256).unwrap();
        assert!(!installed(dir.path(), &[file]));

        fs::write(partial_path(dir.path(), &file), compressed).unwrap();
        download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap();
        assert!(installed(dir.path(), &[file]));

        fs::write(destination, b"dat").unwrap();
        assert!(!installed(dir.path(), &[file]));
    }

    #[test]
    fn installed_gzip_removes_a_stale_partial() {
        let dir = tempfile::tempdir().unwrap();
        let compressed = gzip_bytes(b"data");
        let file = gzip_file(String::new(), &compressed);
        let partial = partial_path(dir.path(), &file);
        fs::write(&partial, &compressed).unwrap();
        download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap();

        fs::write(&partial, &compressed).unwrap();
        download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap();
        assert!(installed(dir.path(), &[file]));
        assert!(!partial.exists());
    }

    #[test]
    fn gzip_hash_mismatch_removes_the_partial() {
        let dir = tempfile::tempdir().unwrap();
        let compressed = gzip_bytes(b"data");
        let (url, server) = local_server(http_ok(&compressed), None);
        let mut file = gzip_file(url, &compressed);
        file.sha256 = "0000000000000000000000000000000000000000000000000000000000000000";
        let err = download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap_err();
        assert!(err.to_string().contains("SHA-256 mismatch"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        server.join().unwrap();
    }

    #[test]
    fn unpack_rejects_an_oversized_stream() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("in.gz");
        let compressed = [gzip_bytes(&[7; 500]), gzip_bytes(&[8; 500])].concat();
        fs::write(&source, compressed).unwrap();
        let target = dir.path().join("out");
        assert!(unpack_gzip(&source, &target, 999).is_err());
        unpack_gzip(&source, &target, 1000).unwrap();
        assert_eq!(fs::metadata(&target).unwrap().len(), 1000);
    }

    #[test]
    fn unpack_io_error_keeps_the_verified_partial_for_retry() {
        let dir = tempfile::tempdir().unwrap();
        let compressed = gzip_bytes(b"data");
        let file = gzip_file(String::new(), &compressed);
        let partial = partial_path(dir.path(), &file);
        fs::write(&partial, &compressed).unwrap();
        let unpacked = sibling(dir.path(), &file, "unpack");
        fs::create_dir(&unpacked).unwrap();

        let err = download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap_err();
        assert!(err.to_string().contains("Could not unpack"));
        assert!(!installed(dir.path(), &[file]));
        assert_eq!(fs::read(&partial).unwrap(), compressed);

        fs::remove_dir(unpacked).unwrap();
        download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap();
        assert!(installed(dir.path(), &[file]));
        assert_eq!(fs::read(dir.path().join(file.id)).unwrap(), b"data");
        assert!(!partial.exists());
    }

    #[test]
    fn corrupt_gzip_removes_the_verified_partial() {
        let dir = tempfile::tempdir().unwrap();
        let mut truncated = gzip_bytes(b"data");
        truncated.pop();
        let file = gzip_file(String::new(), &truncated);
        fs::write(partial_path(dir.path(), &file), truncated).unwrap();
        let err = download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap_err();
        assert!(err.to_string().contains("Could not unpack"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn oversized_gzip_leaves_no_files_after_download() {
        let dir = tempfile::tempdir().unwrap();
        let compressed = gzip_bytes(&vec![0; (MAX_UNPACKED + 1) as usize]);
        let (url, server) = local_server(http_ok(&compressed), None);
        let file = gzip_file(url, &compressed);
        let err = download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap_err();
        assert!(err.to_string().contains("Could not unpack"));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        server.join().unwrap();
    }
}

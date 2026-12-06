use crate::error::{AppError, AppResult};
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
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
        // The unpacked size is not pinned, so the sidecar records which download produced the file.
        return fs::read_to_string(sibling(dir, file, "sha256"))
            .is_ok_and(|hash| hash.trim().eq_ignore_ascii_case(file.sha256));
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

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(crate) fn delete_files(dir: &Path, files: &[ModelFile]) -> AppResult<()> {
    for file in files {
        remove_if_present(&dir.join(file.id))?;
        for suffix in ["part", "unpack", "sha256"] {
            remove_if_present(&sibling(dir, file, suffix))?;
        }
    }
    Ok(())
}

pub(crate) fn download_files(
    dir: &Path,
    files: &[ModelFile],
    mut progress: impl FnMut(u64, u64),
) -> AppResult<()> {
    fs::create_dir_all(dir)?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_secs(180)))
        .build()
        .into();
    let total: u64 = files.iter().map(|file| file.size).sum();
    let mut completed = 0;
    for file in files {
        download_file(&agent, dir, file, |received| {
            progress(completed + received, total)
        })?;
        completed += file.size;
    }
    Ok(())
}

fn download_file(
    agent: &ureq::Agent,
    dir: &Path,
    file: &ModelFile,
    mut progress: impl FnMut(u64),
) -> AppResult<()> {
    let destination = dir.join(file.id);
    let partial = partial_path(dir, file);
    if file_present(dir, file) && (file.gzip || hash_matches(hash_file(&destination)?, file)) {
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

    let mut request = agent.get(file.url).header("Accept-Encoding", "identity");
    if received > 0 {
        request = request.header("Range", format!("bytes={received}-"));
    }
    let mut response = request.call().map_err(|err| {
        AppError::Other(format!("Could not download file {}: {err}", file.id))
    })?;

    match response.status().as_u16() {
        200 => received = 0,
        206 if received > 0 => {
            let expected = format!("bytes {received}-{}/{}", file.size - 1, file.size);
            let range = response
                .headers()
                .get("content-range")
                .and_then(|value| value.to_str().ok());
            if range != Some(expected.as_str()) {
                return Err(AppError::Other(format!(
                    "Invalid download range for file {}",
                    file.id
                )));
            }
        }
        status => {
            return Err(AppError::Other(format!(
                "Unexpected download status {status} for file {}",
                file.id
            )));
        }
    }

    let mut hash = if received > 0 {
        hash_file(&partial)?
    } else {
        Sha256::new()
    };
    let mut output = OpenOptions::new()
        .create(true)
        .write(true)
        .append(received > 0)
        .truncate(received == 0)
        .open(&partial)?;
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
            return Err(AppError::Other(format!(
                "Download exceeds the expected size of file {}",
                file.id
            )));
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
        return Err(AppError::Other(format!(
            "Incomplete download of file {}",
            file.id
        )));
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
    let result = unpack_gzip(&partial, &unpacked, MAX_UNPACKED).map_err(|err| {
        AppError::Other(format!("Could not unpack file {}: {err}", file.id))
    });
    if let Err(err) = result {
        // The digest matched, so retrying the same bytes cannot help.
        remove_if_present(&unpacked)?;
        remove_if_present(&partial)?;
        return Err(err);
    }
    fs::rename(&unpacked, &destination)?;
    fs::write(sibling(dir, file, "sha256"), file.sha256)?;
    remove_if_present(&partial)?;
    Ok(())
}

fn unpack_gzip(source: &Path, target: &Path, limit: u64) -> io::Result<()> {
    let mut output = File::create(target)?;
    let written = io::copy(
        &mut GzDecoder::new(File::open(source)?).take(limit + 1),
        &mut output,
    )?;
    if written > limit {
        return Err(io::Error::other("unpacked size exceeds the limit"));
    }
    output.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    fn local_server(
        response: impl Into<Vec<u8>> + Send + 'static,
        required_header: Option<&'static str>,
    ) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let headers: Vec<_> = BufReader::new(&stream)
                .lines()
                .map(Result::unwrap)
                .take_while(|line| !line.is_empty())
                .collect();
            if let Some(header) = required_header {
                assert!(
                    headers.iter().any(|line| line.eq_ignore_ascii_case(header)),
                    "{headers:?}"
                );
            }
            stream.write_all(&response.into()).unwrap();
        });
        (url, handle)
    }

    fn test_agent() -> ureq::Agent {
        ureq::Agent::config_builder()
            .proxy(None)
            .timeout_global(Some(Duration::from_secs(5)))
            .build()
            .into()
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
        let file = ModelFile {
            id: "model",
            url: url.leak(),
            sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
            size: 5,
            gzip: false,
        };
        let partial = partial_path(dir.path(), &file);
        fs::write(&partial, b"he").unwrap();
        let mut observed = Vec::new();
        download_file(&test_agent(), dir.path(), &file, |received| {
            observed.push(received)
        })
        .unwrap();
        assert_eq!(observed, [2, 5]);
        assert_eq!(fs::read(dir.path().join(file.id)).unwrap(), b"hello");
        assert!(!partial.exists());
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
    fn downloads_and_unpacks_a_gzip_file() {
        let dir = tempfile::tempdir().unwrap();
        let compressed = gzip_bytes(b"unpacked model bytes");
        let (url, server) = local_server(http_ok(&compressed), None);
        let file = gzip_file(url, &compressed);
        let mut observed = Vec::new();
        download_file(&test_agent(), dir.path(), &file, |received| observed.push(received)).unwrap();
        assert_eq!(observed.last(), Some(&file.size));
        assert_eq!(fs::read(dir.path().join("model.bin")).unwrap(), b"unpacked model bytes");
        assert_eq!(fs::read_to_string(dir.path().join("model.bin.sha256")).unwrap(), file.sha256);
        assert!(installed(dir.path(), &[file]));
        for suffix in ["part", "unpack"] {
            assert!(!sibling(dir.path(), &file, suffix).exists());
        }

        // Already installed: no request is made, so the (finished) server is not needed.
        download_file(&test_agent(), dir.path(), &file, |_| {}).unwrap();
        delete_files(dir.path(), &[file]).unwrap();
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
        server.join().unwrap();
    }

    #[test]
    fn gzip_file_with_stale_sidecar_is_not_installed() {
        let dir = tempfile::tempdir().unwrap();
        let file = gzip_file("http://unused.invalid/".into(), b"x");
        fs::write(dir.path().join(file.id), b"data").unwrap();
        assert!(!installed(dir.path(), &[file]));
        fs::write(sibling(dir.path(), &file, "sha256"), "0".repeat(64)).unwrap();
        assert!(!installed(dir.path(), &[file]));
        fs::write(sibling(dir.path(), &file, "sha256"), file.sha256).unwrap();
        assert!(installed(dir.path(), &[file]));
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
        fs::write(&source, gzip_bytes(&[7; 1000])).unwrap();
        let target = dir.path().join("out");
        assert!(unpack_gzip(&source, &target, 999).is_err());
        unpack_gzip(&source, &target, 1000).unwrap();
        assert_eq!(fs::metadata(&target).unwrap().len(), 1000);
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

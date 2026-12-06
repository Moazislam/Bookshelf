use super::models::{ModelFile, ModelPack};
use crate::error::{AppError, AppResult};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

fn partial_path(dir: &Path, file: &ModelFile) -> PathBuf {
    dir.join(format!("{}.part", file.id))
}

pub(crate) fn installed(dir: &Path, pack: &ModelPack) -> bool {
    pack.files.iter().all(|file| file_present(dir, file))
}

fn file_present(dir: &Path, file: &ModelFile) -> bool {
    fs::metadata(dir.join(file.id)).is_ok_and(|meta| meta.is_file() && meta.len() == file.size)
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
    AppError::Other(format!("SHA-256 mismatch for OCR file {}", file.id))
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

pub(crate) fn delete_pack(dir: &Path, pack: &ModelPack) -> AppResult<()> {
    for file in pack.files {
        remove_if_present(&dir.join(file.id))?;
        remove_if_present(&partial_path(dir, file))?;
    }
    Ok(())
}

pub(crate) fn download_pack(
    dir: &Path,
    pack: &ModelPack,
    mut progress: impl FnMut(u64, u64),
) -> AppResult<()> {
    fs::create_dir_all(dir)?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_secs(180)))
        .build()
        .into();
    let total: u64 = pack.files.iter().map(|file| file.size).sum();
    let mut completed = 0;
    for file in pack.files {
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
    if file_present(dir, file) && hash_matches(hash_file(&destination)?, file) {
        progress(file.size);
        return Ok(());
    }
    remove_if_present(&destination)?;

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
        fs::rename(&partial, &destination)?;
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
        AppError::Other(format!("Could not download OCR file {}: {err}", file.id))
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
                    "Invalid download range for OCR file {}",
                    file.id
                )));
            }
        }
        status => {
            return Err(AppError::Other(format!(
                "Unexpected download status {status} for OCR file {}",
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
                "Download exceeds the expected size of OCR file {}",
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
            "Incomplete download of OCR file {}",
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
    fs::rename(&partial, &destination)?;
    progress(received);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    fn local_server(
        response: &'static str,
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
            stream.write_all(response.as_bytes()).unwrap();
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
}

use crate::error::{AppResult, now_ms};
use crate::filesystem::{external, paths::validate_export_path};
use crate::state::AppState;
use std::{fs, io::Write, path::Path, sync::Mutex, time::Instant};
use tauri::{AppHandle, State};

const LIMIT: u64 = 512 * 1024;
const CURRENT: &str = "bookshelf.log";
const PREVIOUS: &str = "bookshelf.previous.log";
static LOCK: Mutex<()> = Mutex::new(());

pub fn append(dir: &Path, message: &str) -> std::io::Result<()> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = dir.join(CURRENT);
    let line: String = message.chars().take(1024).map(|c| if c.is_control() { ' ' } else { c }).collect();
    let line = format!("{} {line}\n", now_ms());
    if fs::metadata(&path).is_ok_and(|m| m.len() + line.len() as u64 > LIMIT) {
        fs::rename(&path, dir.join(PREVIOUS))?;
    }
    fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(line.as_bytes())
}

#[tauri::command]
pub fn log_event(state: State<AppState>, message: String) -> AppResult<()> {
    Ok(append(&state.data_dir, &message)?)
}

#[tauri::command]
pub fn library_painted(state: State<AppState>, started: State<Mutex<Option<Instant>>>) -> AppResult<()> {
    record_first_paint(&state.data_dir, &started)
}

fn record_first_paint(dir: &Path, started: &Mutex<Option<Instant>>) -> AppResult<()> {
    // A WebView reload (for example after a restore) keeps the native app alive.
    let Some(started) = started.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return Ok(());
    };
    let message = format!("BookShelf {} library first paint {} ms", env!("CARGO_PKG_VERSION"), started.elapsed().as_millis());
    #[cfg(debug_assertions)]
    eprintln!("{message}");
    Ok(append(dir, &message)?)
}

#[test]
fn webview_reload_does_not_record_uptime_as_startup() {
    let dir = tempfile::tempdir().unwrap();
    let started = Mutex::new(Some(Instant::now()));
    record_first_paint(dir.path(), &started).unwrap();
    record_first_paint(dir.path(), &started).unwrap();
    let log = fs::read_to_string(dir.path().join(CURRENT)).unwrap();
    assert_eq!(log.matches("library first paint").count(), 1);
}

#[tauri::command]
pub fn save_diagnostics(app: AppHandle, state: State<AppState>, path: String) -> AppResult<()> {
    let dest = if external::is_uri(&path) {
        external::output_target(&path, &state.temp_dir(), "zip")?
    } else {
        validate_export_path(&path, &["zip"])?
    };
    write_diagnostics(&state.data_dir, &dest)?;
    external::finish_output(&app, &path, &dest)
}

fn write_diagnostics(dir: &Path, dest: &Path) -> AppResult<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(dest.parent().unwrap_or(Path::new(".")))?;
    {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut zip = zip::ZipWriter::new(tmp.as_file_mut());
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("version.txt", opts)?;
        zip.write_all(env!("CARGO_PKG_VERSION").as_bytes())?;
        for name in [PREVIOUS, CURRENT] {
            let source = dir.join(name);
            if source.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
                zip.start_file(name, opts)?;
                std::io::copy(&mut fs::File::open(source)?, &mut zip)?;
            }
        }
        zip.finish()?;
    }
    tmp.persist(dest).map_err(|e| e.error)?;
    Ok(())
}

#[test]
fn rolls_log_and_keeps_events_on_one_line() {
    let dir = tempfile::tempdir().unwrap();
    for _ in 0..2 {
        fs::write(dir.path().join(CURRENT), vec![0; LIMIT as usize]).unwrap();
        append(dir.path(), "restore\nfailed").unwrap();
    }
    assert_eq!(fs::metadata(dir.path().join(PREVIOUS)).unwrap().len(), LIMIT);
    assert!(fs::read_to_string(dir.path().join(CURRENT)).unwrap().ends_with("restore failed\n"));
}

#[test]
fn exported_zip_contains_only_version_and_logs() {
    use std::io::Read;
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(dir.join("library.db"), "private").unwrap();
    fs::write(dir.join(PREVIOUS), "import failed").unwrap();
    append(dir, "restore failed").unwrap();
    let dest = dir.join("report.zip");
    write_diagnostics(dir, &dest).unwrap();
    let mut zip = zip::ZipArchive::new(fs::File::open(dest).unwrap()).unwrap();
    assert_eq!(zip.len(), 3);
    for (name, expected) in [("version.txt", env!("CARGO_PKG_VERSION")), (CURRENT, "restore failed"), (PREVIOUS, "import failed")] {
        let mut contents = String::new();
        zip.by_name(name).unwrap().read_to_string(&mut contents).unwrap();
        assert!(contents.contains(expected));
    }
}

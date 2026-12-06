use crate::downloads::{ModelFile, delete_files, download_files, installed};
use crate::error::{AppError, AppResult};
use crate::languages::{LanguagePack, PACKS, PackKind, pack};
use crate::state::AppState;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

/// One download at a time, like the OCR models.
static DOWNLOADS: Mutex<()> = Mutex::new(());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageStatus {
    id: &'static str,
    kind: PackKind,
    label: &'static str,
    size_bytes: u64,
    installed: bool,
}

#[derive(Clone, Serialize)]
struct Progress {
    pack: &'static str,
    received: u64,
    total: u64,
}

fn pack_dir(app: &AppHandle, pack: &LanguagePack) -> PathBuf {
    let folder = match pack.kind {
        PackKind::Translation => "lang-models",
        PackKind::Dictionary => "dictionaries",
    };
    app.state::<AppState>().data_dir.join(folder).join(pack.id)
}

fn find(id: &str) -> AppResult<&'static LanguagePack> {
    pack(id).ok_or_else(|| AppError::Invalid(format!("Unknown language pack {id}")))
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| AppError::Other(format!("Language worker stopped: {err}")))?
}

fn lock() -> AppResult<std::sync::MutexGuard<'static, ()>> {
    DOWNLOADS
        .lock()
        .map_err(|_| AppError::Other("Language download lock failed".into()))
}

#[tauri::command]
pub async fn language_status(app: AppHandle) -> AppResult<Vec<LanguageStatus>> {
    blocking(move || {
        Ok(PACKS
            .iter()
            .map(|pack| LanguageStatus {
                id: pack.id,
                kind: pack.kind,
                label: pack.label,
                size_bytes: pack.files.iter().map(|file: &ModelFile| file.size).sum(),
                installed: installed(&pack_dir(&app, pack), pack.files),
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn language_download(app: AppHandle, id: String) -> AppResult<()> {
    let pack = find(&id)?;
    blocking(move || {
        let _guard = lock()?;
        // A cached read-only connection would block replacing the file on Windows.
        crate::dictionary::close(pack.id);
        download_files(&pack_dir(&app, pack), pack.files, |received, total| {
            let _ = app.emit(
                "language-pack-progress",
                Progress {
                    pack: pack.id,
                    received,
                    total,
                },
            );
        })
    })
    .await
}

#[tauri::command]
pub async fn language_delete(app: AppHandle, id: String) -> AppResult<()> {
    let pack = find(&id)?;
    blocking(move || {
        let _guard = lock()?;
        crate::dictionary::close(pack.id);
        let dir = pack_dir(&app, pack);
        delete_files(&dir, pack.files)?;
        // Only removes the folder once it is empty.
        let _ = std::fs::remove_dir(dir);
        Ok(())
    })
    .await
}

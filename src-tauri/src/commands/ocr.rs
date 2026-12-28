use crate::commands::documents::{get_doc, require_document_hash};
use crate::document_processing::cbz;
use crate::error::{AppError, AppResult};
pub use crate::models::OcrLine;
use crate::state::AppState;
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, State, ipc::Request};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStatus {
    supported: bool,
    /// Why `supported` is false, for the log. The app hides its OCR entry points when this is false.
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    installed_packs: Vec<&'static str>,
    packs: Vec<PackStatus>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PackStatus {
    id: &'static str,
    size_bytes: u64,
    installed: bool,
    /// Shipped inside the app: always installed and cannot be deleted.
    bundled: bool,
}

#[derive(Serialize)]
pub struct OcrPage {
    pub text: String,
    pub lines: Vec<OcrLine>,
}

#[cfg(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64"))))]
use native::{delete, download, recognise_cbz, recognise_image, status};
#[cfg(not(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64")))))]
use unsupported::{delete, download, recognise_cbz, recognise_image, status};

/// Writes the model pack built into release builds to the models folder in the background, so the
/// first OCR job (including automatic OCR after an import) can start without a download.
pub fn preload_bundled_models(app: &AppHandle) {
    #[cfg(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64"))))]
    native::preload(app.clone());
    #[cfg(not(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64")))))]
    let _ = app;
}

#[tauri::command]
pub async fn ocr_status(app: AppHandle) -> AppResult<OcrStatus> {
    status(app).await
}

#[tauri::command]
pub async fn ocr_download_models(app: AppHandle, pack: String) -> AppResult<()> {
    download(app, pack).await
}

#[tauri::command]
pub async fn ocr_delete_models(app: AppHandle, pack: String) -> AppResult<()> {
    delete(app, pack).await
}

#[tauri::command]
pub async fn ocr_recognise_image(app: AppHandle, request: Request<'_>) -> AppResult<OcrPage> {
    recognise_image(app, request).await
}

#[tauri::command]
pub async fn ocr_recognise_cbz(app: AppHandle, id: String, page: u32, langs: Vec<String>) -> AppResult<OcrPage> {
    recognise_cbz(app, id, page, langs).await
}

#[tauri::command]
pub async fn ocr_cbz_page_count(state: State<'_, AppState>, id: String, content_hash: String) -> AppResult<usize> {
    let db = state.db.clone();
    blocking(move || {
        let doc = {
            let conn = db.conn();
            require_document_hash(&conn, &id, &content_hash)?;
            get_doc(&conn, &id)?
        };
        if doc.format != "cbz" {
            return Err(AppError::Invalid("This document is not a comic archive".into()));
        }
        let archive = cbz::open(Path::new(&doc.path))?;
        Ok(cbz::page_names(&archive).len())
    })
    .await
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|err| AppError::Other(format!("OCR worker stopped: {err}")))?
}

#[cfg(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64"))))]
mod native {
    use super::*;
    use crate::downloads::{delete_files, download_files, install_embedded, installed};
    use crate::ocr::engine::{recognition_packs, unsupported_reason};
    use crate::ocr::models::{BUNDLED_FILES, BUNDLED_PACKS, ModelPack, PACKS};
    use crate::state::OcrState;
    use std::io::Cursor;
    use std::path::PathBuf;
    use tauri::{Emitter, Manager, ipc::InvokeBody};

    const MAX_IMAGE_BYTES: usize = 128 * 1024 * 1024;

    /// The page image. Desktop IPC delivers a `Uint8Array` as raw bytes, but Android's
    /// postMessage IPC serialises it as a JSON array of numbers, so accept both.
    pub(super) fn image_body(body: &InvokeBody) -> AppResult<Vec<u8>> {
        match body {
            InvokeBody::Raw(bytes) => Ok(bytes.clone()),
            InvokeBody::Json(value) => {
                serde_json::from_value(value.clone()).map_err(|_| AppError::Invalid("An OCR image must be a byte array".into()))
            }
        }
    }

    #[derive(Clone, Serialize)]
    struct ModelProgress {
        pack: &'static str,
        received: u64,
        total: u64,
    }

    fn models_dir(app: &AppHandle) -> PathBuf {
        app.state::<AppState>().data_dir.join("ocr-models")
    }

    fn model_pack(id: &str) -> AppResult<&'static ModelPack> {
        PACKS.iter().find(|pack| pack.id == id).ok_or_else(|| AppError::Invalid(format!("Unknown OCR pack {id}")))
    }

    /// Copies the built-in pack into the models folder if it is missing (first launch, or after the
    /// folder was cleared). Holds the same lock as downloads and deletes.
    fn install_bundled(app: &AppHandle) {
        if BUNDLED_FILES.is_empty() {
            return;
        }
        let result = app.state::<OcrState>().lock_models().and_then(|_guard| install_embedded(&models_dir(app), BUNDLED_FILES));
        if let Err(err) = result {
            log::warn!("Could not install the built-in OCR models: {err}");
        }
    }

    pub(super) fn preload(app: AppHandle) {
        if BUNDLED_FILES.is_empty() {
            return;
        }
        std::thread::spawn(move || install_bundled(&app));
    }

    pub(super) async fn status(app: AppHandle) -> AppResult<OcrStatus> {
        blocking(move || {
            // On Android this opens libonnxruntime.so, so it runs off the async runtime too.
            if let Some(reason) = unsupported_reason() {
                return Ok(OcrStatus { supported: false, reason: Some(reason), installed_packs: Vec::new(), packs: Vec::new() });
            }
            install_bundled(&app);
            let dir = models_dir(&app);
            let packs: Vec<_> = PACKS
                .iter()
                .map(|pack| PackStatus {
                    id: pack.id,
                    size_bytes: pack.files.iter().map(|file| file.size).sum(),
                    installed: installed(&dir, pack.files),
                    bundled: BUNDLED_PACKS.contains(&pack.id),
                })
                .collect();
            let installed_packs = packs.iter().filter(|pack| pack.installed).map(|pack| pack.id).collect();
            Ok(OcrStatus { supported: true, reason: None, installed_packs, packs })
        })
        .await
    }

    pub(super) async fn download(app: AppHandle, id: String) -> AppResult<()> {
        let pack = model_pack(&id)?;
        blocking(move || {
            let state = app.state::<OcrState>();
            let _guard = state.lock_models()?;
            download_files(&models_dir(&app), pack.files, |received, total| {
                let _ = app.emit("ocr-model-progress", ModelProgress { pack: pack.id, received, total });
            })
        })
        .await
    }

    pub(super) async fn delete(app: AppHandle, id: String) -> AppResult<()> {
        let pack = model_pack(&id)?;
        if BUNDLED_PACKS.contains(&pack.id) {
            return Err(AppError::Invalid("The built-in text recognition model cannot be deleted".into()));
        }
        blocking(move || {
            let state = app.state::<OcrState>();
            let _guard = state.lock_models()?;
            let mut engine = state.lock_engine()?;
            if engine.as_ref().is_some_and(|cached| pack.id == "core" || cached.packs.contains(&pack.id)) {
                *engine = None;
            }
            delete_files(&models_dir(&app), pack.files)
        })
        .await
    }

    pub(super) async fn recognise_image(app: AppHandle, request: Request<'_>) -> AppResult<OcrPage> {
        let bytes = image_body(request.body())?;
        if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
            return Err(AppError::Invalid("Invalid OCR image size".into()));
        }
        let langs = request
            .headers()
            .get("x-ocr-languages")
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| AppError::Invalid("Missing OCR languages".into()))?;
        let langs: Vec<_> = langs.split(',').map(str::trim).map(str::to_owned).collect();
        let packs = recognition_packs(&langs)?;
        blocking(move || recognise(&app, &packs, bytes)).await
    }

    pub(super) async fn recognise_cbz(app: AppHandle, id: String, page: u32, langs: Vec<String>) -> AppResult<OcrPage> {
        let packs = recognition_packs(&langs)?;
        blocking(move || {
            let doc = get_doc(&app.state::<AppState>().db.conn(), &id)?;
            if doc.format != "cbz" {
                return Err(AppError::Invalid("This document is not a comic archive".into()));
            }
            let (_, bytes) = cbz::read_page(Path::new(&doc.path), page as usize)?;
            recognise(&app, &packs, bytes)
        })
        .await
    }

    fn recognise(app: &AppHandle, packs: &[&'static str], bytes: Vec<u8>) -> AppResult<OcrPage> {
        let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(16_384);
        limits.max_image_height = Some(16_384);
        limits.max_alloc = Some(MAX_IMAGE_BYTES as u64);
        reader.limits(limits);
        let image = reader.decode()?;
        app.state::<OcrState>().recognise(&models_dir(app), packs, image)
    }
}

#[cfg(not(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64")))))]
mod unsupported {
    use super::*;

    fn unavailable() -> AppError {
        AppError::Other("Enhanced text recognition is unsupported on this build".into())
    }

    pub(super) async fn status(_: AppHandle) -> AppResult<OcrStatus> {
        Ok(OcrStatus {
            supported: false,
            reason: Some("This build does not include enhanced text recognition".into()),
            installed_packs: Vec::new(),
            packs: Vec::new(),
        })
    }

    pub(super) async fn download(_: AppHandle, _: String) -> AppResult<()> {
        Err(unavailable())
    }

    pub(super) async fn delete(_: AppHandle, _: String) -> AppResult<()> {
        Err(unavailable())
    }

    pub(super) async fn recognise_image(_: AppHandle, _: Request<'_>) -> AppResult<OcrPage> {
        Err(unavailable())
    }

    pub(super) async fn recognise_cbz(_: AppHandle, _: String, _: u32, _: Vec<String>) -> AppResult<OcrPage> {
        Err(unavailable())
    }
}

#[cfg(all(test, feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64"))))]
mod tests {
    use super::native::image_body;
    use tauri::ipc::InvokeBody;

    #[test]
    fn image_body_accepts_raw_and_json_bytes() {
        assert_eq!(image_body(&InvokeBody::Raw(vec![137, 80, 78])).unwrap(), vec![137, 80, 78]);
        let json = InvokeBody::Json(serde_json::json!([137, 80, 78]));
        assert_eq!(image_body(&json).unwrap(), vec![137, 80, 78]);
        assert!(image_body(&InvokeBody::Json(serde_json::json!({ "a": 1 }))).is_err());
        assert!(image_body(&InvokeBody::Json(serde_json::json!([300]))).is_err());
    }
}

use crate::database::Db;
use std::path::PathBuf;
use std::sync::Arc;

pub struct AppState {
    pub db: Arc<Db>,
    pub data_dir: PathBuf,
    pub covers_dir: PathBuf,
}

impl AppState {
    /// Where imported files are kept when they are copied into app storage
    /// (always on mobile, where picked files are only reachable through URIs).
    pub fn library_dir(&self) -> PathBuf {
        self.data_dir.join("library")
    }

    /// Scratch space for files on their way in or out of app storage.
    pub fn temp_dir(&self) -> PathBuf {
        self.data_dir.join("tmp")
    }
}

#[cfg(all(
    feature = "native-ocr",
    any(desktop, target_os = "android"),
    not(all(target_os = "macos", target_arch = "x86_64"))
))]
mod native_ocr {
    use crate::commands::ocr::OcrPage;
    use crate::error::{AppError, AppResult};
    use crate::ocr::engine::{CachedEngine, Engine};
    use std::path::Path;
    use std::sync::{Arc, Mutex, MutexGuard};
    use std::time::{Duration, Instant};

    // Phones have less memory to spare, so idle ONNX sessions are freed sooner there.
    #[cfg(target_os = "android")]
    const ENGINE_IDLE: Duration = Duration::from_secs(60);
    #[cfg(not(target_os = "android"))]
    const ENGINE_IDLE: Duration = Duration::from_secs(120);

    pub(crate) struct OcrState {
        models: Mutex<()>,
        engine: Arc<Mutex<Option<CachedEngine>>>,
    }

    impl Default for OcrState {
        fn default() -> Self {
            let state = Self {
                models: Mutex::new(()),
                engine: Arc::new(Mutex::new(None)),
            };
            let cache = Arc::downgrade(&state.engine);
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_secs(10));
                    let Some(cache) = cache.upgrade() else { break };
                    if let Ok(mut engine) = cache.try_lock()
                        && engine
                            .as_ref()
                            .is_some_and(|cached| cached.last_used.elapsed() >= ENGINE_IDLE)
                    {
                        *engine = None;
                    }
                }
            });
            state
        }
    }

    impl OcrState {
        pub(crate) fn lock_models(&self) -> AppResult<MutexGuard<'_, ()>> {
            self.models
                .lock()
                .map_err(|_| AppError::Other("OCR model lock failed".into()))
        }

        pub(crate) fn lock_engine(&self) -> AppResult<MutexGuard<'_, Option<CachedEngine>>> {
            self.engine
                .lock()
                .map_err(|_| AppError::Other("OCR engine lock failed".into()))
        }

        pub(crate) fn recognise(
            &self,
            dir: &Path,
            packs: &[&'static str],
            image: image::DynamicImage,
        ) -> AppResult<OcrPage> {
            let mut cache = self.lock_engine()?;
            if !cache.as_ref().is_some_and(|cached| cached.packs == packs) {
                *cache = Some(CachedEngine {
                    packs: packs.to_vec(),
                    engine: Engine::new(dir, packs)?,
                    last_used: Instant::now(),
                });
            }
            let cached = cache.as_mut().unwrap();
            let result = cached.engine.recognise(image);
            cached.last_used = Instant::now();
            result
        }
    }
}

#[cfg(all(
    feature = "native-ocr",
    any(desktop, target_os = "android"),
    not(all(target_os = "macos", target_arch = "x86_64"))
))]
pub(crate) use native_ocr::OcrState;

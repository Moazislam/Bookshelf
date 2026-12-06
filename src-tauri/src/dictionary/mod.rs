//! Offline dictionary: installed packs are opened read-only, one cached connection per language.

pub mod lookup;
#[allow(dead_code)] // the pack builder includes this file too and uses more of it than the app
pub mod normalize;

use crate::error::{AppError, AppResult};
use crate::languages::{PackKind, pack};
use crate::state::AppState;
use lookup::Entry;
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

type Cache = Mutex<HashMap<String, Arc<Mutex<Connection>>>>;
static CONNECTIONS: std::sync::OnceLock<Cache> = std::sync::OnceLock::new();

fn cache() -> &'static Cache {
    CONNECTIONS.get_or_init(Default::default)
}

/// The language a dictionary pack id (`dict-de`) covers.
pub fn pack_lang(pack_id: &str) -> Option<&str> {
    pack_id.strip_prefix("dict-")
}

/// Drops the cached connection for a pack so its file can be replaced or deleted. Windows cannot
/// delete an open file. Does nothing for a pack that is not a dictionary.
pub fn close(pack_id: &str) {
    if let Some(lang) = pack_lang(pack_id)
        && let Ok(mut map) = cache().lock()
    {
        map.remove(lang);
    }
}

fn connection(app: &AppHandle, lang: &str) -> AppResult<Arc<Mutex<Connection>>> {
    let mut map = cache().lock().map_err(|_| AppError::Other("Dictionary lock failed".into()))?;
    if let Some(conn) = map.get(lang) {
        return Ok(conn.clone());
    }
    let id = format!("dict-{lang}");
    let pack = pack(&id)
        .filter(|pack| pack.kind == PackKind::Dictionary)
        .ok_or_else(|| AppError::NotFound(format!("There is no offline dictionary for language {lang} yet.")))?;
    let dir: PathBuf = app.state::<AppState>().data_dir.join("dictionaries").join(pack.id);
    if !crate::downloads::installed(&dir, pack.files) {
        return Err(AppError::NotFound(format!("The {} dictionary is not installed.", pack.label)));
    }
    let file = pack.files.first().ok_or_else(|| AppError::Other("Dictionary pack has no file".into()))?;
    let conn = Arc::new(Mutex::new(lookup::open_pack(&dir.join(file.id))?));
    map.insert(lang.to_owned(), conn.clone());
    Ok(conn)
}

#[tauri::command]
pub async fn dictionary_lookup(app: AppHandle, lang: String, word: String) -> AppResult<Vec<Entry>> {
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection(&app, &lang)?;
        let conn = conn.lock().map_err(|_| AppError::Other("Dictionary lock failed".into()))?;
        lookup::lookup(&conn, &lang, &word)
    })
    .await
    .map_err(|err| AppError::Other(format!("Dictionary worker stopped: {err}")))?
}

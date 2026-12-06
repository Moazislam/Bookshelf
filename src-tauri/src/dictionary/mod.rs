//! Offline dictionary: installed packs are opened read-only, one cached connection per language.

pub mod lookup;
#[allow(dead_code)] // the pack builder includes this file too and uses more of it than the app
pub mod normalize;

use crate::error::{AppError, AppResult};
use crate::languages::{LanguagePack, PackKind, pack};
use crate::state::AppState;
use lookup::Entry;
use rusqlite::Connection;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{AppHandle, Manager};

type PackConnection = Arc<Mutex<Option<Connection>>>;
type Cache = Mutex<HashMap<&'static str, PackConnection>>;
static CONNECTIONS: LazyLock<Cache> = LazyLock::new(Default::default);

fn with_pack_connection<T>(
    pack_id: &'static str,
    work: impl FnOnce(&mut Option<Connection>) -> AppResult<T>,
) -> AppResult<T> {
    let slot = {
        let mut map = CONNECTIONS.lock().map_err(|_| AppError::Other("Dictionary lock failed".into()))?;
        map.entry(pack_id).or_default().clone()
    };
    let mut conn = slot.lock().map_err(|_| AppError::Other("Dictionary lock failed".into()))?;
    work(&mut conn)
}

/// Close the cache entry and let pack file changes finish before another lookup opens it.
pub(crate) fn with_closed_pack<T>(pack: &LanguagePack, work: impl FnOnce() -> AppResult<T>) -> AppResult<T> {
    if pack.kind != PackKind::Dictionary {
        return work();
    }
    with_pack_connection(pack.id, |conn| {
        *conn = None;
        work()
    })
}

fn open_connection(app: &AppHandle, pack: &LanguagePack) -> AppResult<Connection> {
    let dir = app.state::<AppState>().data_dir.join("dictionaries").join(pack.id);
    if !crate::downloads::installed(&dir, pack.files) {
        return Err(AppError::NotFound(format!("The {} dictionary is not installed.", pack.label)));
    }
    let file = pack.files.first().ok_or_else(|| AppError::Other("Dictionary pack has no file".into()))?;
    lookup::open_pack(&dir.join(file.id))
}

#[tauri::command]
pub async fn dictionary_lookup(app: AppHandle, lang: String, word: String) -> AppResult<Vec<Entry>> {
    tauri::async_runtime::spawn_blocking(move || {
        let pack = pack(&format!("dict-{lang}"))
            .filter(|pack| pack.kind == PackKind::Dictionary)
            .ok_or_else(|| AppError::NotFound(format!("There is no offline dictionary for language {lang} yet.")))?;
        with_pack_connection(pack.id, |conn| {
            let conn = match conn {
                Some(conn) => conn,
                None => conn.insert(open_connection(&app, pack)?),
            };
            lookup::lookup(conn, &lang, &word)
        })
    })
    .await
    .map_err(|err| AppError::Other(format!("Dictionary worker stopped: {err}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::TryLockError;

    #[test]
    fn pack_changes_close_the_connection_and_keep_lookup_locked_out() {
        const PACK: LanguagePack = LanguagePack {
            id: "dict-test",
            kind: PackKind::Dictionary,
            label: "Test dictionary",
            files: &[],
        };
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("dictionary.sqlite");
        with_pack_connection(PACK.id, |conn| {
            *conn = Some(Connection::open(&path)?);
            Ok(())
        })
        .unwrap();
        let slot = CONNECTIONS.lock().unwrap()[PACK.id].clone();

        with_closed_pack(&PACK, || {
            assert!(matches!(slot.try_lock(), Err(TryLockError::WouldBlock)));
            std::fs::remove_file(&path)?;
            Ok(())
        })
        .unwrap();

        assert!(slot.lock().unwrap().is_none());
        assert!(!path.exists());
    }
}

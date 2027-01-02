use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::sync::service::{
    CodePairing, Controller, FoundDevice, PairingWindow, PositionInfo, SyncHost, SyncPeer, SyncPreview, SyncStatus,
};
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};

impl SyncHost for AppHandle {
    fn emit(&self, event: &str, value: serde_json::Value) {
        let _ = Emitter::emit(self, event, value);
    }
    #[cfg(target_os = "android")]
    fn android(&self) -> &AppHandle {
        self
    }
}

pub(crate) type SyncSlot = OnceLock<Arc<Controller>>;

pub(crate) fn controller(app: &AppHandle) -> Arc<Controller> {
    app.state::<SyncSlot>().get_or_init(|| Controller::load(app.state::<AppState>().data_dir.clone(), Some(Box::new(app.clone())))).clone()
}

async fn blocking<T: Send + 'static>(app: AppHandle, work: impl FnOnce(Arc<Controller>) -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(move || work(controller(&app)))
        .await
        .map_err(|_| AppError::Other("The sync worker stopped.".into()))?
}

#[tauri::command]
pub(crate) async fn sync_status(app: AppHandle) -> AppResult<SyncStatus> {
    blocking(app, move |c| Ok(c.status())).await
}

#[tauri::command]
pub(crate) async fn sync_set_enabled(app: AppHandle, on: bool) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.set_enabled(on)).await
}

#[tauri::command]
pub(crate) async fn sync_set_device_name(app: AppHandle, name: String) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.set_name(&name)).await
}

#[tauri::command]
pub(crate) async fn sync_set_active(app: AppHandle, active: bool) -> AppResult<()> {
    blocking(app, move |c| {
        c.set_active(active);
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_open_pairing(app: AppHandle) -> AppResult<PairingWindow> {
    blocking(app, move |c| c.open_pairing()).await
}

#[tauri::command]
pub(crate) async fn sync_cancel_pairing(app: AppHandle) -> AppResult<()> {
    blocking(app, move |c| {
        c.cancel_pairing();
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn sync_find_devices(app: AppHandle) -> AppResult<Vec<FoundDevice>> {
    blocking(app, move |c| c.find()).await
}

#[tauri::command]
pub(crate) async fn sync_pair_with(app: AppHandle, address: String) -> AppResult<SyncPeer> {
    blocking(app, move |c| c.pair_with(&address)).await
}

#[tauri::command]
pub(crate) async fn sync_pair_with_code(app: AppHandle, code: String) -> AppResult<CodePairing> {
    blocking(app, move |c| c.pair_with_code(&code)).await
}

/// True only when Windows has a rule that blocks this copy of BookShelf.
#[tauri::command]
pub(crate) async fn sync_firewall_blocked(app: AppHandle) -> AppResult<bool> {
    #[cfg(windows)]
    return blocking(app, move |_| Ok(crate::sync::firewall::blocked())).await;
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(false)
    }
}

#[tauri::command]
pub(crate) async fn sync_allow_firewall(app: AppHandle) -> AppResult<()> {
    #[cfg(windows)]
    return blocking(app, move |_| crate::sync::firewall::allow()).await;
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn sync_answer_pairing(app: AppHandle, accept: bool) -> AppResult<()> {
    blocking(app, move |c| c.answer_pairing(accept)).await
}

#[tauri::command]
pub(crate) async fn sync_now(app: AppHandle, device_id: Option<String>) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.sync_now(device_id.as_deref())).await
}

#[tauri::command]
pub(crate) async fn sync_preview(app: AppHandle, device_id: String) -> AppResult<SyncPreview> {
    blocking(app, move |c| c.preview(&device_id)).await
}

#[tauri::command]
pub(crate) async fn sync_approve(app: AppHandle, device_id: String) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.decide(&device_id, false)).await
}

#[tauri::command]
pub(crate) async fn sync_keep_books(app: AppHandle, device_id: String) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.decide(&device_id, true)).await
}

#[tauri::command]
pub(crate) async fn sync_unpair(app: AppHandle, device_id: String) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.unpair(&device_id)).await
}

#[tauri::command]
pub(crate) async fn sync_resolve_restore(app: AppHandle, choice: String) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.resolve_restore(&choice)).await
}

#[tauri::command]
pub(crate) async fn sync_request_permission(app: AppHandle) -> AppResult<&'static str> {
    blocking(app, move |c| Ok(c.request_permission())).await
}

#[tauri::command]
pub(crate) async fn sync_position_device(app: AppHandle, document_id: String) -> AppResult<Option<String>> {
    blocking(app, move |c| c.position_device(&document_id)).await
}

#[tauri::command]
pub(crate) async fn sync_position_info(app: AppHandle, document_id: String) -> AppResult<PositionInfo> {
    blocking(app, move |c| c.position_info(&document_id)).await
}

#[tauri::command]
pub(crate) async fn sync_clear_position_undo(app: AppHandle, document_id: String) -> AppResult<()> {
    blocking(app, move |c| c.clear_position_undo(&document_id)).await
}

#[tauri::command]
pub(crate) async fn sync_undo_merge(app: AppHandle, state: State<'_, AppState>, backup_id: String) -> AppResult<SyncStatus> {
    let db = state.db.clone();
    blocking(app, move |c| c.undo_merge(&db, &backup_id)).await
}

#[tauri::command]
pub(crate) async fn sync_send_book(app: AppHandle, document_id: String, device_id: String) -> AppResult<SyncStatus> {
    blocking(app, move |c| c.send_book(&document_id, &device_id)).await
}

#[tauri::command]
pub(crate) async fn sync_download_book(app: AppHandle, document_id: String) -> AppResult<()> {
    blocking(app, move |c| c.download_book(&document_id)).await
}

#[tauri::command]
pub(crate) async fn sync_cancel_download(app: AppHandle, document_id: String) -> AppResult<()> {
    blocking(app, move |c| {
        c.cancel_download(&document_id);
        Ok(())
    })
    .await
}

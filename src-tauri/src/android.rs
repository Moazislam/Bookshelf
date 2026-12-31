//! Android-only helpers backed by Kotlin code in the generated Android project.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Emitter, Listener, Manager, Runtime};

struct Android<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("bookshelf-android")
        .setup(|app, api| {
            let handle = api.register_android_plugin("app.bookshelf.desktop", "DisplayNamePlugin")?;
            app.manage(Android(handle.clone()));
            start_bridge(app.clone(), handle);
            Ok(())
        })
        .build()
}

#[derive(Deserialize)]
#[serde(tag = "command", rename_all = "camelCase")]
enum Request {
    TakePendingIntents { id: u64 },
    SetSystemBars { args: SystemBars },
    SetImmersive { args: Toggle },
    SetKeepScreenOn { args: Toggle },
    SetVolumeKeys { args: Toggle },
    Haptic { args: Haptic },
    BackgroundTask,
    // Update commands can take minutes (download) or wait on the user (install
    // permission), so they run off the ordered worker and reply by request id.
    AppInfo { id: u64 },
    DownloadApk { id: u64, args: DownloadApk },
    InstallApk { id: u64, args: InstallApk },
    ListUpdates { id: u64 },
    DeleteUpdates { id: u64, args: DeleteUpdates },
    TtsVoices { id: u64 },
    TtsSpeak { id: u64, args: SpeechRequest },
    TtsStop { id: u64, args: StopSpeech },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpeechRequest {
    utterance_id: String,
    text: String,
    voice_id: Option<String>,
    lang: Option<String>,
    rate: f32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StopSpeech {
    utterance_id: String,
}

#[derive(Deserialize, Serialize)]
struct DownloadApk {
    url: String,
    sha256: String,
    #[serde(rename = "fileName")]
    file_name: String,
}

#[derive(Deserialize, Serialize)]
struct InstallApk {
    path: String,
}

#[derive(Deserialize, Serialize)]
struct DeleteUpdates {
    files: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SystemBars {
    status_color: String,
    nav_color: String,
    light_icons: bool,
}

#[derive(Deserialize, Serialize)]
struct Toggle {
    on: bool,
}

#[derive(Deserialize, Serialize)]
struct Haptic {
    kind: HapticKind,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum HapticKind {
    Tick,
    LongPress,
}

#[derive(Deserialize)]
struct PendingIntents {
    batches: Vec<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum AndroidEvent {
    Intents,
    VolumeKey { direction: Direction },
    UpdateProgress { downloaded: u64, total: Option<u64> },
    TtsProgress { id: String, status: SpeechStatus, message: Option<String> },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum SpeechStatus {
    Start,
    End,
    Error,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Next,
    Prev,
}

fn start_bridge<R: Runtime>(app: AppHandle<R>, handle: PluginHandle<R>) {
    let (send, requests) = std::sync::mpsc::channel();
    app.listen("bookshelf-android://request", move |event| match serde_json::from_str::<Request>(event.payload()) {
        Ok(request) => {
            if send.send(request).is_err() {
                log::warn!("BookShelf Android bridge has stopped");
            }
        }
        Err(error) => log::warn!("Invalid BookShelf Android request: {error}"),
    });

    let event_app = app.clone();
    let events: Channel = Channel::new(move |body: InvokeResponseBody| match body.deserialize::<AndroidEvent>()? {
        AndroidEvent::Intents => event_app.emit("bookshelf-android://intents", ()),
        AndroidEvent::VolumeKey { direction } => event_app.emit("bookshelf-android://volume-key", json!({ "direction": direction })),
        AndroidEvent::UpdateProgress { downloaded, total } => {
            event_app.emit("bookshelf-android://update-progress", json!({ "downloaded": downloaded, "total": total }))
        }
        AndroidEvent::TtsProgress { id, status, message } => {
            let mut progress = json!({ "id": id, "type": status });
            if let Some(message) = message {
                progress["message"] = json!(message);
            }
            event_app.emit("bookshelf-android://tts-progress", progress)
        }
    });

    // Native commands resolve on the Android UI thread. Handle requests in order
    // on a worker so a fast reader exit cannot overtake an earlier enable command.
    std::thread::spawn(move || {
        if let Err(error) = handle.run_mobile_plugin::<Value>("connectEvents", json!({ "events": events })) {
            log::warn!("Could not connect BookShelf Android events: {error}");
        }
        // Speech engine initialization can wait on another Android app. Keep
        // speech requests ordered on their own worker so reader actions stay responsive.
        let (send_speech, speech_requests) = std::sync::mpsc::channel::<(u64, &'static str, Value)>();
        let speech_app = app.clone();
        let speech_handle = handle.clone();
        std::thread::spawn(move || {
            for (id, command, args) in speech_requests {
                reply_to_call(&speech_app, &speech_handle, "bookshelf-android://tts-reply", id, command, args);
            }
        });
        for request in requests {
            if let Some((id, command, args)) = update_call(&request) {
                spawn_update_call(app.clone(), handle.clone(), id, command, args);
                continue;
            }
            if let Some(call) = speech_call(&request) {
                if send_speech.send(call).is_err() {
                    log::warn!("BookShelf Android speech bridge has stopped");
                }
                continue;
            }
            if let Err(error) = handle_request(&app, &handle, request) {
                log::warn!("BookShelf Android request failed: {error}");
            }
        }
    });
}

fn handle_request<R: Runtime>(app: &AppHandle<R>, handle: &PluginHandle<R>, request: Request) -> Result<(), PluginInvokeError> {
    let (command, args) = match request {
        Request::TakePendingIntents { id } => {
            let reply = match handle.run_mobile_plugin::<PendingIntents>("takePendingIntents", ()) {
                Ok(pending) => json!({ "id": id, "batches": pending.batches }),
                Err(error) => json!({ "id": id, "batches": [], "error": error.to_string() }),
            };
            if let Err(error) = app.emit("bookshelf-android://pending-intents", reply) {
                log::warn!("Could not deliver pending Android files: {error}");
            }
            return Ok(());
        }
        Request::SetSystemBars { args } => ("setSystemBars", json!(args)),
        Request::SetImmersive { args } => ("setImmersive", json!(args)),
        Request::SetKeepScreenOn { args } => ("setKeepScreenOn", json!(args)),
        Request::SetVolumeKeys { args } => ("setVolumeKeys", json!(args)),
        Request::Haptic { args } => ("haptic", json!(args)),
        Request::BackgroundTask => ("backgroundTask", json!({})),
        // Handled on the bridge before this function runs.
        Request::AppInfo { .. }
        | Request::DownloadApk { .. }
        | Request::InstallApk { .. }
        | Request::ListUpdates { .. }
        | Request::DeleteUpdates { .. }
        | Request::TtsVoices { .. }
        | Request::TtsSpeak { .. }
        | Request::TtsStop { .. } => return Ok(()),
    };
    handle.run_mobile_plugin::<Value>(command, args)?;
    Ok(())
}

fn speech_call(request: &Request) -> Option<(u64, &'static str, Value)> {
    Some(match request {
        Request::TtsVoices { id } => (*id, "ttsVoices", json!({})),
        Request::TtsSpeak { id, args } => (*id, "ttsSpeak", json!(args)),
        Request::TtsStop { id, args } => (*id, "ttsStop", json!(args)),
        _ => return None,
    })
}

fn update_call(request: &Request) -> Option<(u64, &'static str, Value)> {
    Some(match request {
        Request::AppInfo { id } => (*id, "appInfo", json!({})),
        Request::DownloadApk { id, args } => (*id, "downloadApk", json!(args)),
        Request::InstallApk { id, args } => (*id, "installApk", json!(args)),
        Request::ListUpdates { id } => (*id, "listUpdates", json!({})),
        Request::DeleteUpdates { id, args } => (*id, "deleteUpdates", json!(args)),
        _ => return None,
    })
}

fn spawn_update_call<R: Runtime>(app: AppHandle<R>, handle: PluginHandle<R>, id: u64, command: &'static str, args: Value) {
    std::thread::spawn(move || {
        reply_to_call(&app, &handle, "bookshelf-android://reply", id, command, args);
    });
}

fn reply_to_call<R: Runtime>(app: &AppHandle<R>, handle: &PluginHandle<R>, event: &str, id: u64, command: &str, args: Value) {
    let reply = match handle.run_mobile_plugin::<Value>(command, args) {
        Ok(value) => json!({ "id": id, "value": value }),
        Err(error) => json!({ "id": id, "error": error.to_string() }),
    };
    if let Err(error) = app.emit(event, reply) {
        log::warn!("Could not deliver the Android {command} result: {error}");
    }
}

#[derive(Serialize)]
struct Args<'a> {
    uri: &'a str,
}

#[derive(Deserialize)]
struct Reply {
    name: Option<String>,
}

/// The real file name behind a `content://` URI, if the provider knows it.
pub fn display_name<R: Runtime>(app: &AppHandle<R>, uri: &str) -> Option<String> {
    let android = app.try_state::<Android<R>>()?;
    let reply: Reply = android.0.run_mobile_plugin("getDisplayName", Args { uri }).ok()?;
    reply.name.filter(|n| !n.trim().is_empty())
}

/// Keep Android's provider descriptor attached until the last byte is written.
pub fn save_export<R: Runtime>(app: &AppHandle<R>, uri: &str, local: &std::path::Path) -> crate::error::AppResult<()> {
    use crate::error::AppError;
    let name = local.file_name().and_then(|s| s.to_str()).ok_or_else(|| AppError::Invalid("Missing export name".into()))?;
    let android = app.state::<Android<R>>();
    android
        .0
        .run_mobile_plugin::<Value>("saveExport", json!({ "uri": uri, "name": name }))
        .map_err(|e| AppError::Other(format!("Could not save the selected file: {e}")))?;
    Ok(())
}

pub(crate) fn device_model(app: &AppHandle) -> Option<String> {
    let android = app.try_state::<Android<tauri::Wry>>()?;
    let reply = android.0.run_mobile_plugin::<Value>("deviceModel", ()).ok()?;
    Some(reply.get("model")?.as_str()?.to_owned())
}

pub(crate) fn network_permission(app: &AppHandle, request: bool) -> &'static str {
    let android = app.state::<Android<tauri::Wry>>();
    let result = android.0.run_mobile_plugin::<Value>("localNetworkPermission", json!({ "on": request }));
    match result.as_ref().ok().and_then(|r| r.get("status")).and_then(Value::as_str) {
        Some("granted") => "granted",
        Some("blocked") => "blocked",
        _ => "denied",
    }
}

pub(crate) struct Multicast(PluginHandle<tauri::Wry>);

pub(crate) fn multicast(app: &AppHandle) -> Option<Multicast> {
    let android = app.try_state::<Android<tauri::Wry>>()?;
    android.0.run_mobile_plugin::<Value>("discoveryMulticast", json!({ "on": true })).ok()?;
    Some(Multicast(android.0.clone()))
}

impl Drop for Multicast {
    fn drop(&mut self) {
        let _ = self.0.run_mobile_plugin::<Value>("discoveryMulticast", json!({ "on": false }));
    }
}

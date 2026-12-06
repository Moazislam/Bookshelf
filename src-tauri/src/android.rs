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
            let handle =
                api.register_android_plugin("app.bookshelf.desktop", "DisplayNamePlugin")?;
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
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Next,
    Prev,
}

fn start_bridge<R: Runtime>(app: AppHandle<R>, handle: PluginHandle<R>) {
    let (send, requests) = std::sync::mpsc::channel();
    app.listen(
        "bookshelf-android://request",
        move |event| match serde_json::from_str::<Request>(event.payload()) {
            Ok(request) => {
                if send.send(request).is_err() {
                    log::warn!("BookShelf Android bridge has stopped");
                }
            }
            Err(error) => log::warn!("Invalid BookShelf Android request: {error}"),
        },
    );

    let event_app = app.clone();
    let events: Channel =
        Channel::new(
            move |body: InvokeResponseBody| match body.deserialize::<AndroidEvent>()? {
                AndroidEvent::Intents => event_app.emit("bookshelf-android://intents", ()),
                AndroidEvent::VolumeKey { direction } => event_app.emit(
                    "bookshelf-android://volume-key",
                    json!({ "direction": direction }),
                ),
            },
        );

    // Native commands resolve on the Android UI thread. Handle requests in order
    // on a worker so a fast reader exit cannot overtake an earlier enable command.
    std::thread::spawn(move || {
        if let Err(error) =
            handle.run_mobile_plugin::<Value>("connectEvents", json!({ "events": events }))
        {
            log::warn!("Could not connect BookShelf Android events: {error}");
        }
        for request in requests {
            if let Err(error) = handle_request(&app, &handle, request) {
                log::warn!("BookShelf Android request failed: {error}");
            }
        }
    });
}

fn handle_request<R: Runtime>(
    app: &AppHandle<R>,
    handle: &PluginHandle<R>,
    request: Request,
) -> Result<(), PluginInvokeError> {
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
    };
    handle.run_mobile_plugin::<Value>(command, args)?;
    Ok(())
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
    let reply: Reply = android
        .0
        .run_mobile_plugin("getDisplayName", Args { uri })
        .ok()?;
    reply.name.filter(|n| !n.trim().is_empty())
}

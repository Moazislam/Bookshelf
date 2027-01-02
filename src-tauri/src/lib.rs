#[cfg(target_os = "android")]
mod android;
mod commands;
mod database;
mod diagnostics;
mod dictionary;
mod document_processing;
mod downloads;
mod error;
mod filesystem;
mod languages;
mod models;
#[cfg(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64"))))]
mod ocr;
mod state;
mod sync;

#[cfg(test)]
mod tests;

use commands::{
    annotations, collections, documents, languages as language_commands, ocr as ocr_commands, reading, search, settings, stats,
    sync as sync_commands,
};
use database::Db;
use state::AppState;
use std::sync::Arc;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let started = std::time::Instant::now();
    let builder = tauri::Builder::default()
        .manage(std::sync::Mutex::new(Some(started)))
        .manage(sync_commands::SyncSlot::new())
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let app = webview.app_handle().clone();
                tauri::async_runtime::spawn_blocking(move || sync_commands::controller(&app).startup());
            }
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());
    #[cfg(desktop)]
    let builder = builder
        .plugin(
            // Leave decorations to the config: on Windows the app draws its own title bar, and a
            // state saved by an older version would otherwise bring the native one back.
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::all() & !tauri_plugin_window_state::StateFlags::DECORATIONS)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android::init());
    #[cfg(all(feature = "native-ocr", any(desktop, target_os = "android"), not(all(target_os = "macos", target_arch = "x86_64"))))]
    let builder = builder.manage(state::OcrState::default());

    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            // Leftovers from an interrupted import or export.
            let _ = std::fs::remove_dir_all(data_dir.join("tmp"));
            let covers_dir = data_dir.join("covers");
            std::fs::create_dir_all(&covers_dir)?;
            // Clean up temporary files left behind by an interrupted run.
            for entry in std::fs::read_dir(&covers_dir)?.flatten() {
                if entry.path().extension().is_some_and(|e| e == "tmp") {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
            let db = Db::open(&data_dir.join("library.db")).map_err(|e| format!("Could not open the library database: {e}"))?;
            app.manage(AppState { db: Arc::new(db), data_dir, covers_dir });
            commands::ocr::preload_bundled_models(app.handle());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("bookfile", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            std::thread::spawn(move || {
                let state = app.state::<AppState>();
                responder.respond(filesystem::protocol::handle(&state, &request));
            });
        })
        .invoke_handler(tauri::generate_handler![
            documents::load_library,
            documents::list_documents,
            documents::get_document,
            documents::import_paths,
            documents::finalize_pdf_import,
            documents::index_document_text,
            documents::get_ocr_lines,
            documents::get_indexed_pdf_text,
            documents::update_documents,
            documents::remove_documents,
            documents::set_cover_from_file,
            documents::set_cover_image,
            documents::relink_document,
            documents::check_missing_files,
            documents::reveal_document,
            documents::read_text_document,
            diagnostics::log_event,
            diagnostics::save_diagnostics,
            diagnostics::library_painted,
            documents::open_sample,
            documents::get_app_data_dir,
            language_commands::language_status,
            language_commands::language_download,
            language_commands::language_delete,
            dictionary::dictionary_lookup,
            ocr_commands::ocr_status,
            ocr_commands::ocr_download_models,
            ocr_commands::ocr_delete_models,
            ocr_commands::ocr_recognise_image,
            ocr_commands::ocr_recognise_cbz,
            ocr_commands::ocr_cbz_page_count,
            collections::list_collections,
            collections::create_collection,
            collections::update_collection,
            collections::delete_collection,
            collections::set_document_collections,
            collections::add_documents_to_collection,
            collections::remove_documents_from_collection,
            collections::list_tags,
            collections::create_tag,
            collections::update_tag,
            collections::delete_tag,
            collections::set_document_tags,
            collections::add_tag_to_documents,
            collections::set_note_tags,
            annotations::list_highlights,
            annotations::create_highlight,
            annotations::update_highlight,
            annotations::delete_highlight,
            annotations::list_bookmarks,
            annotations::create_bookmark,
            annotations::update_bookmark,
            annotations::delete_bookmark,
            annotations::list_notes,
            annotations::create_note,
            annotations::update_note,
            annotations::delete_note,
            reading::get_reading_position,
            reading::save_reading_position,
            reading::mark_document_opened,
            reading::record_reading_session,
            reading::cache_get,
            reading::cache_set,
            search::search,
            search::search_in_document,
            search::search_passages,
            search::get_document_text,
            stats::get_stats,
            stats::reading_history,
            stats::get_resume_details,
            settings::get_settings,
            settings::set_setting,
            settings::library_info,
            settings::write_export,
            settings::create_backup,
            settings::restore_backup,
            settings::run_maintenance,
            sync_commands::sync_status,
            sync_commands::sync_set_enabled,
            sync_commands::sync_set_device_name,
            sync_commands::sync_set_active,
            sync_commands::sync_open_pairing,
            sync_commands::sync_cancel_pairing,
            sync_commands::sync_find_devices,
            sync_commands::sync_pair_with,
            sync_commands::sync_pair_with_code,
            sync_commands::sync_firewall_blocked,
            sync_commands::sync_allow_firewall,
            sync_commands::sync_answer_pairing,
            sync_commands::sync_now,
            sync_commands::sync_preview,
            sync_commands::sync_approve,
            sync_commands::sync_keep_books,
            sync_commands::sync_unpair,
            sync_commands::sync_resolve_restore,
            sync_commands::sync_request_permission,
            sync_commands::sync_position_device,
            sync_commands::sync_position_info,
            sync_commands::sync_clear_position_undo,
            sync_commands::sync_undo_merge,
            sync_commands::sync_send_book,
            sync_commands::sync_download_book,
            sync_commands::sync_cancel_download,
        ])
        .build(tauri::generate_context!())
        .expect("error while building BookShelf")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event
                && let Some(sync) = app.state::<sync_commands::SyncSlot>().get()
            {
                sync.shutdown();
            }
        });
}

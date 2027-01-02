# BookShelf: complete project reference

This document describes the whole BookShelf project as of version **0.4.0**: what the app does, how it is built, how data is stored, how releases ship, and where each piece lives in the repository. It complements the user-facing [README](../README.md).

---

## 1. What BookShelf is

BookShelf is a **local-first personal digital library and reader**. It imports, organises and reads PDFs, EPUBs, comic archives (CBZ), Word documents (.docx), PowerPoint presentations (.pptx), plain text and Markdown. It has no account, no cloud sync and no telemetry. Libraries stay local. Optional device sync exchanges reading data between paired devices on the same Wi-Fi. Opening a remote book, requesting a download or sending a book also copies the file.

| Item | Value |
| --- | --- |
| Product name | BookShelf |
| Version | 0.4.0 (`package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`) |
| App identifier | `app.bookshelf.desktop` (desktop and Android) |
| Licence | MIT (`LICENSE`), with third-party notices in `THIRD_PARTY_NOTICES.md` |
| Repository | `github.com/Moazislam/Bookshelf` |
| Platforms shipped in 0.4.0 | Windows x64 (NSIS installer), macOS Intel (`.dmg`/`.app`, runs on Apple Silicon through Rosetta), Android arm64 (`.apk`) |
| Platforms paused | Linux (OCR runtime needs glibc 2.38) and macOS Apple Silicon (fails at "Build installers" in CI) |
| Stack | Tauri 2 (Rust backend) + React 19 / TypeScript / Vite 8 / Tailwind CSS v4 frontend |
| Size | ~333 tracked files; ~23,000 lines of TS/TSX/CSS, ~9,900 lines of Rust |

### Release history (git tags)

`v0.1.0` → `v0.2.0` → `v0.3.0` → `v0.3.1` → `dict-v1` (dictionary packs) → `v0.4.0`. The first commit is dated 2026-11-18.

---

## 2. Features

### 2.1 Library

- **Import** by drag and drop, file picker, whole folder (recursive), "Open with" or Share on Android. Progress is reported per file.
- **Duplicate detection by content hash** (BLAKE3 of the file bytes). Re-importing a known file is skipped. If the stored file has disappeared, the new location **relinks** the existing document instead.
- **Moved file detection**: on start-up `check_missing_files` flags documents whose file is gone (`missing = 1`). A document can be relinked manually (`relink_document`, with a `force` option for content that changed).
- **Metadata and covers** are extracted automatically (EPUB OPF, Office core properties, CBZ first image, PDF via pdf.js) and are editable. Covers are resized to at most 480×720 and stored as thumbnails.
- **Views**: Default view (grid or list) and Bookshelf view, virtualised with `@tanstack/react-virtual` for thousands of documents.
- **Shelves (tabs)**: Books (PDF, EPUB, CBZ), Documents (DOCX, TXT, MD), Presentations (PPTX).
- **Sorts**: recently added, recently opened, title, author, reading progress, file size.
- **Statuses**: unread, reading, completed, on hold, abandoned. Plus favorites.
- **Nested collections** (with icon, colour, description, sort order, cycle protection) and **tags** (case-insensitive unique names, colours).
- **Bulk actions** over selections (status, favorite, collections, tags, removal).
- **Safe removal**: originals are never modified. On desktop, removing a document deletes files only on explicit request, and then via the Recycle Bin (`trash` crate). On Android the app's own stored copy is deleted.
- **Optional managed library folder**: with `library.folder` set and `library.copyOnImport` on, imports are copied into that folder first.

### 2.2 Reading engines (one adapter per format, `src/features/reading/engines/`)

| Format | Engine | Highlights |
| --- | --- | --- |
| PDF | `PdfEngine.tsx` + `pdf/*` on **pdf.js** (`pdfjs-dist` 6.5) with range streaming | Continuous or single-page layout, two-page spreads (cover page alone, right-to-left), zoom/fit-width/fit-page (pinch and Ctrl+wheel), rotation, thumbnails, outline, text selection, find bar with highlighted matches, navigation history (back/forward), printing, bitmap cache and render queue, dark-mode invert or "smart" dark pages, OCR text layer for scanned pages |
| EPUB | `EpubEngine.tsx` on **epub.js** | Light/sepia/dark themes, font family (Literata, serif, sans, publisher), size 70–200 %, line spacing 1.2–2.4, margins 0–4, left/justified, paginated or scrolled flow |
| TXT / MD | `TextEngine.tsx` | Typographic reader; Markdown rendered with `marked` and sanitised with DOMPurify |
| CBZ | `ComicEngine.tsx` | Single page or spread, fit width/height/both; pages served one at a time by the backend |
| DOCX | `DocxEngine.tsx` on **docx-preview**, rendered in a **sandboxed iframe** | Pages fit to reader width, heading navigation, full-text search, highlights |
| PPTX | `PptxEngine.tsx` + `pptx/*` on **pptx-glimpse** | Single-slide or scrolling layout, thumbnails, searchable speaker notes, full-screen presentation |

Shared reader features:

- **Exact position memory** for every format (`reading_positions`, debounced writes in `position.ts`).
- **Left panel**: Contents, Pages (thumbnails), Bookmarks, Search. **Right panel**: Highlights, Notes, Info.
- **Page scrubber** with hover previews; page-turn animation (slide, fade, none); auto-hide chrome option.
- **Touch**: swipe paging (`useSwipePaging`), long-press selection (`useTouchSelection`), tap centre for immersive mode on phones.
- **Reader tour** shown once per install (`app.readerTourSeen`).

### 2.3 Annotations and notes

- **Highlights** in 5 named colours (yellow, green, blue, purple, red) plus custom colours from a colour wheel (`reading.customHighlightColors`), each with an optional comment.
  - PDF anchors: normalised page rectangles + text quote.
  - EPUB anchors: CFI.
  - Word and text anchors: character offsets + quote.
  - Stored with a `sort_key` that follows reading order.
- **Bookmarks** with label and description.
- **Notes workspace** (`pages/Notes`): Markdown editor built on **Tiptap 3** (links, task lists, placeholder, Markdown in/out), autosave, pinning, tags, notes linked to a document and/or highlight.
- **Export**: all notes to one Markdown file; all highlights as Markdown grouped by document or as JSON (`features/annotations/export.ts`).

### 2.4 Search

- **Global search palette** (Ctrl+K, `cmdk`) over SQLite **FTS5** indexes:
  - documents: title, author, description, plus tag and collection names (LIKE match);
  - full text of every document (`doc_text`), with snippets;
  - highlights (text + comment);
  - notes (title + body).
- User input is turned into a safe FTS5 query: up to 12 tokens, each quoted and prefix-matched (`fts_query`). Tokeniser: `unicode61 remove_diacritics 2`.
- **In-document search** (`search_in_document`) and the PDF find bar, which also searches OCR'd scanned pages.

### 2.5 OCR (text recognition for scanned books)

Scanned PDFs and image-only comics become searchable and highlightable. Recognition runs fully on device.

- **Enhanced engine: PaddleOCR PP-OCRv5 (mobile)** through the Rust crate `oar-ocr` on ONNX Runtime (`ort`). Available on Windows, Linux, Apple Silicon macOS and Android arm64/x86_64. Not on Intel macOS (no ONNX Runtime build). Requires AVX2 on x86_64.
  - Model packs are downloaded once from pinned Hugging Face / GitHub revisions with SHA-256 checks (`src-tauri/src/ocr/models.rs`):
    - `core`: detection + recognition + dictionary, used for English and Simplified Chinese (~21 MB);
    - `latin`: French, German, Spanish, Portuguese, Italian, Turkish;
    - `cyrillic`: Russian;
    - `arabic`: Arabic, Urdu, Persian (with Unicode bidi reordering of results);
    - `korean`, `devanagari`: defined but not mapped to an app language yet.
  - The ONNX session is cached and freed after 120 s idle (60 s on Android).
  - On Android, `libonnxruntime.so` comes from Microsoft's `onnxruntime-android` 1.31.1 AAR and is loaded dynamically.
- **PaddleOCR is the only engine.** Release builds (Windows installer, Android APK) ship the `core` pack inside the app: they are built with the cargo feature `bundled-ocr-models` after `pnpm ocr-models` fetches and hash-checks the files into `src-tauri/resources/ocr-models/` (gitignored). At startup the app writes the pack into its `ocr-models` folder in the background, so English and Chinese OCR work offline from the first launch; Settings lists it as "Built in" and it cannot be deleted. Other packs download on first use. Dev and test builds leave the feature off and download `core` like any other pack.
- OCR is unavailable on Intel macOS, iOS, devices where ONNX Runtime fails to load, and the web build. There, the OCR entry points are hidden and automatic OCR after import is skipped.
- Only the 12 languages with a Paddle pack mapping are offered (`PADDLE_PACKS` in `src/services/ocrLanguages.ts`): English, Simplified Chinese, French, German, Spanish, Portuguese, Italian, Russian, Turkish, Arabic, Urdu and Persian.
- The old "Standard (Tesseract)" engine and its jsDelivr language downloads were removed on 2026-12-17. A one-time cleanup deletes the old Tesseract language cache from IndexedDB.
- Results are stored as one FTS chunk per page plus line geometry (`ocr_lines` table: up to 2,000 lines per page, 1 KB per line) for the selectable OCR text layer (`ocrTextLayer.ts`).
- Jobs save progress after every batch and **resume after restart** (`resumeInterruptedOcr`).

### 2.6 Language tools (offline)

- **Define card** (`features/dictionary/DefineCard.tsx`): offline dictionary lookup for English, German, French and Arabic headwords with English glosses. Packs come from the `dict-v1` GitHub release (see §8):
  - `dict-en` ~34 MB, `dict-de` ~9.2 MB, `dict-fr` ~6.9 MB, `dict-ar` ~10.5 MB (gzipped).
  - The lookup normalises the tapped token (case and accent folding, French elision, Arabic clitics, English possessive, German compound fallback) and returns up to 5 entries with up to 3 senses each.
- **Offline translation** (`features/translate/`): Mozilla's **Bergamot** translator (WebAssembly, vendored from Firefox, MPL-2.0) in a web worker, with Firefox Translations models downloaded on demand from Mozilla's Remote Settings CDN:
  - English ↔ German, English ↔ French, English ↔ Arabic (each pack ~73 MB: two models, two shortlists, vocab);
  - other pairs pivot through English;
  - source language detection (`detectLanguage.ts`); per-book language choice remembered in `translate.books`.
- Packs are managed in **Settings → Languages** (`language_status`, `language_download`, `language_delete`). Downloads resume, verify SHA-256, guard against gzip bombs (128 MiB cap) and lock against concurrent downloads (`src-tauri/src/downloads.rs`).

### 2.7 Read aloud

- Sentence-by-sentence text-to-speech with the current sentence kept in view (`features/readAloud/`).
- Windows uses the Web Speech API (`speechSynthesis`). Android uses the system TTS engine through the Kotlin bridge.
- Rates 0.75×, 1×, 1.25×, 1.5×, 2×; voices remembered per language (`readAloud.voices`).

### 2.8 Insights

- **Dashboard** with configurable sections: continue reading, recently added, collections, activity, stats.
- **History** of reading sessions, paged.
- **Statistics**: totals, daily activity with zero-days filled in (bars, or a calendar with one square per day for the year), added per month, by format, by status, by collection, reading streak.
- Everything comes from **measured sessions only**: time counts while the window is visible and the user interacted in the last two minutes, and a page counts as read after a few seconds on screen (`features/reading/session.ts`). Sessions flush periodically and on exit.

### 2.9 Appearance and comfort

- Theme mode: System, Light, Dark.
- Light palettes: Paper, Snow, Sepia, Sage. Dark palettes: Charcoal, Midnight, True black (OLED), Mocha.
- Accents: ember, ink, moss, plum, slate. Density: comfortable or compact. UI font: Inter or system.
- Reading theme Auto follows the app theme.
- The theme is applied before first paint from `localStorage` (inline script in `index.html`).
- **Eye comfort**: a warm blue-light filter (warmth 0–100) and dimming (0–60) over the whole window, toggled with Ctrl+Shift+E or scheduled (default 21:00–07:00, wrapping past midnight).
- Windows has a custom title bar (`decorations: false` in `tauri.windows.conf.json`, `WindowControls.tsx`).
- Reduced-motion aware (`useReducedMotion`).

### 2.10 Data management

- **Backup** (.zip): a consistent database snapshot (`VACUUM INTO`), cover thumbnails and `manifest.json` (`app`, `schema`, `createdAt`). Document files are not included.
- **Restore**: validates the schema version (refuses newer backups) and `PRAGMA integrity_check`. Before restoring, it saves the live database as `library.before-restore.db`, then runs migrations and restores only covers owned by restored documents.
- **Maintenance**: integrity check, FTS `optimize`, WAL checkpoint, `VACUUM`, `PRAGMA optimize`, removal of orphan covers and orphan stored copies in the app's library folder.
- **Configurable keyboard shortcuts**.

### 2.11 Guided tour

An optional first-run tour (`features/tour/`): Add your books, Your library, Search everything, Notes and highlights, Supported formats, Make it yours. A reader tour covers Contents and navigation, Display settings, Highlight and annotate, Zoom (PDF). The state is stored in `app.tourState` (`new` / `skipped` / `done`).

### 2.12 Updates

- **Desktop**: the app checks the GitHub Releases API 5 s after start-up, at most every 6 h, and every 24 h while running. **Install** uses the Tauri updater plugin with minisign-signed artifacts from `latest.json` (Windows installs in passive mode, macOS/Linux ask to restart). Linux `.deb`/`.rpm` users are sent to the release page.
- **Android**: downloads `BookShelf_v<version>_android.apk`, verifies the SHA-256 digest from the GitHub asset, checks that the APK is a newer `versionCode` signed with the same key, and hands it to the system installer (`REQUEST_INSTALL_PACKAGES`). Debug builds and releases without a digest open the release page instead.
- 0.3.x users must install 0.4.0 manually once; in-app updates start from 0.4.0.
- Setting `app.checkUpdates` turns checking on or off.

### 2.13 Android-specific behaviour

- Bottom tab navigation and quick import on phones.
- "Open with" and Share (single and multiple) for every supported MIME type and file extension. Sending one book opens it in the reader.
- Imported files are **copied into app storage** (`<data>/library/`) because `content://` access can expire.
- Immersive reading, keep-screen-on, volume-key page turns, haptics, coloured system bars, predictive back (`enableOnBackInvokedCallback`), back-button handling (`useBackHandler`).
- Not available on phones: Show in folder, folder import, drag and drop.
- Min SDK 24, target/compile SDK 37. Android TV (leanback) is declared optional.

---

## 3. Default keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Search | Ctrl+K |
| Import | Ctrl+O |
| Toggle sidebar | Ctrl+B |
| Toggle theme | Ctrl+Shift+L |
| Toggle eye comfort | Ctrl+Shift+E |
| Reader left panel | Ctrl+[ |
| Reader right panel | Ctrl+] |
| Find in document | Ctrl+F |
| Bookmark | Ctrl+D |
| Full screen | F11 |
| Zoom in / out | Ctrl+= / Ctrl+- |

---

## 4. Architecture

```
┌────────────────────────── WebView (React 19 + TS) ──────────────────────────┐
│ pages/ · components/ · features/ · stores/ (Zustand)                        │
│ services/api.ts  ← the only place that calls Tauri invoke()                 │
│ pdf.js · epub.js · docx-preview · pptx-glimpse · Bergamot                   │
└──────────────┬─────────────────────────────────────────────┬────────────────┘
               │ IPC commands (JSON / raw bytes)             │ bookfile:// protocol
┌──────────────▼─────────────────────────────────────────────▼────────────────┐
│ Rust (Tauri 2)  src-tauri/src                                                │
│ commands/ · database/ (SQLite WAL + migrations) · document_processing/      │
│ filesystem/ (path validation, protocol, content:// staging) · ocr/          │
│ dictionary/ · languages.rs · downloads.rs · android.rs (Kotlin bridge)      │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Security model

- The frontend has **no filesystem permission**. Documents, comic pages, covers and translation model files are served by id through the custom async URI scheme `bookfile://` (`src-tauri/src/filesystem/protocol.rs`). On Windows it appears as `http://bookfile.localhost/...`.
  - `bookfile://localhost/doc/<id>`: the whole document, with HTTP **Range** support (pdf.js streaming)
  - `bookfile://localhost/cbz/<id>/<index>`: one comic page image
  - `bookfile://localhost/cover/<id>`: the cover thumbnail
  - `bookfile://localhost/model/<pack>/<file>`: a downloaded translation model
- **Capabilities** (`src-tauri/capabilities/`):
  - `default.json` (desktop): core, fullscreen, destroy, dialog open/save/ask/confirm/message, window-state, updater, process restart, opener for `https://`, `http://`, `mailto:`, `tel:` URLs only.
  - `mobile.json` (Android/iOS): the same without window management, updater or process.
  - `windows-titlebar.json` (Windows): dragging, minimise, maximise, close for the custom title bar.
- `tauri-plugin-fs` is registered only so Rust can read and write Android `content://` URIs. The UI gets no fs permissions.
- **CSP**: `default-src 'self'`; images, frames and media from `bookfile:`; `connect-src` adds `api.github.com` (update checks); `script-src 'self' 'wasm-unsafe-eval' blob:`.
- Export and backup paths are validated by extension (`validate_export_path`). Document paths are canonicalised and validated by format.
- Word documents render in a sandboxed iframe. Markdown is sanitised with DOMPurify.
- Many backend commands that act on a file (`finalize_pdf_import`, `index_document_text`, OCR, `cache_set`) take a `content_hash` and refuse to act if the document changed underneath.

### 4.2 Start-up sequence

**Rust (`lib.rs`):**
1. Register plugins: opener, dialog, fs. On desktop also window-state (all flags except decorations), updater and process. On Android the `bookshelf-android` plugin. With native OCR, `OcrState`.
2. Create the app data dir. Delete `tmp/` leftovers and `covers/*.tmp`.
3. Open `library.db` (WAL, `synchronous=NORMAL`, foreign keys on, 5 s busy timeout) and run migrations.
4. Register the `bookfile` protocol (each request handled on its own thread) and the 70 IPC commands.

**Frontend (`App.tsx`):**
1. Load settings, start the update checker, load the library.
2. Start desktop import listeners (drag and drop) and Android intent listeners.
3. Resume pending PDF processing and interrupted OCR.
4. Check for missing files.

### 4.3 Import pipeline

1. `import_paths` expands folders and splits plain paths from `content://` URIs. It runs as a job and emits progress events.
2. For each file, `import_one`:
   - validates the path and format, then hashes the file (BLAKE3);
   - skips duplicates, or relinks when the old path is gone;
   - copies into the managed folder or app storage if configured (on Android it always stages);
   - extracts metadata, cover and text (`document_processing/`):
     - `epub.rs`: OPF metadata and spine text (tolerant HTML→text in `html.rs`);
     - `cbz.rs`: natural-sorted page list and first image as cover;
     - `ooxml.rs`: DOCX/PPTX core properties and text (Strict OOXML namespaces included);
     - `text.rs`: encoding detection and ~3,000-char chunks;
   - inserts the document and its text chunks in one transaction.
3. **PDFs** are inserted with `metadata_ready = 0` and finished in the frontend: `services/pdfProcessing.ts` runs pdf.js in a background queue (yielding between pages) to extract metadata, a JPEG cover and per-page text. It calls `finalize_pdf_import` and `index_document_text`. The queue resumes after a restart.
4. `text_source` records where searchable text came from: `native`, `ocr` or `none`. A document with `none` is offered OCR.

### 4.4 Rust backend modules (`src-tauri/src/`)

| Module | Responsibility |
| --- | --- |
| `lib.rs`, `main.rs` | App builder, plugins, setup, protocol, command registration |
| `state.rs` | `AppState` (db, data dir, covers dir, `library_dir()`, `temp_dir()`), `OcrState` with idle eviction |
| `error.rs` | `AppError` (Db, Io, Zip, Image, Json, NotFound, Invalid, Other) serialised as a string; `now_ms()`, `new_id()` (UUID v4) |
| `models.rs` | Serde DTOs: Document, DocumentPatch, Collection, Tag, Highlight, Bookmark, Note, ReadingPosition, TextChunk, OcrLine |
| `database/` | Single mutex-guarded connection; migration runner on `PRAGMA user_version` (rebuild migrations suspend foreign keys and run `foreign_key_check`) |
| `commands/documents.rs` | Listing, import, PDF finalisation, text indexing, OCR line storage, patching, removal, covers, relink, missing check, reveal, read text |
| `commands/collections.rs` | Collections (nested, cycle check) and tags for documents and notes |
| `commands/annotations.rs` | Highlights, bookmarks, notes CRUD |
| `commands/reading.rs` | Positions, opened timestamp, sessions, per-document cache (`document_cache`) |
| `commands/search.rs` | Global and in-document FTS search with snippet markers `\u{1}`/`\u{2}` |
| `commands/stats.rs` | Totals, daily activity, buckets, streak, history |
| `commands/settings.rs` | Key/value settings (JSON values), library info, exports, backup, restore, maintenance |
| `commands/ocr.rs` | OCR status, model download/delete, recognise image or CBZ page, CBZ page count |
| `commands/languages.rs` | Translation and dictionary pack status, download, delete |
| `document_processing/` | Format detection, MIME types, hashing, covers, EPUB/CBZ/OOXML/HTML/text extraction, zip helpers |
| `filesystem/` | Path validation, import path expansion, destination reservation, `bookfile://` handler, `content://` staging in and out |
| `ocr/` | PaddleOCR engine on oar-ocr/ONNX Runtime, model manifest, language→pack map |
| `dictionary/` | Read-only pack connections cached per language, lookup, normalisation (shared with `tools/dictpack`) |
| `languages.rs` | The manifest of translation and dictionary packs (URLs, SHA-256, sizes) |
| `downloads.rs` | Shared resumable, verified, locked downloader with progress events and gzip support |
| `android.rs` | Event bridge to the Kotlin `DisplayNamePlugin`: pending intents, system bars, immersive, keep-screen-on, volume keys, haptics, background task, APK update calls, TTS |
| `tests.rs` | Data-layer integration tests |

### 4.5 IPC commands (70)

- **Documents (16)**: `list_documents`, `get_document`, `import_paths`, `finalize_pdf_import`, `index_document_text`, `get_ocr_lines`, `get_indexed_pdf_text`, `update_documents`, `remove_documents`, `set_cover_from_file`, `set_cover_image`, `relink_document`, `check_missing_files`, `reveal_document`, `read_text_document`, `get_app_data_dir`
- **Languages and dictionary (4)**: `language_status`, `language_download`, `language_delete`, `dictionary_lookup`
- **OCR (6)**: `ocr_status`, `ocr_download_models`, `ocr_delete_models`, `ocr_recognise_image`, `ocr_recognise_cbz`, `ocr_cbz_page_count`
- **Collections and tags (14)**: `list_collections`, `create_collection`, `update_collection`, `delete_collection`, `set_document_collections`, `add_documents_to_collection`, `remove_documents_from_collection`, `list_tags`, `create_tag`, `update_tag`, `delete_tag`, `set_document_tags`, `add_tag_to_documents`, `set_note_tags`
- **Annotations (12)**: `list_/create_/update_/delete_` × highlight, bookmark, note
- **Reading (6)**: `get_reading_position`, `save_reading_position`, `mark_document_opened`, `record_reading_session`, `cache_get`, `cache_set`
- **Search (2)**: `search`, `search_in_document`
- **Stats (2)**: `get_stats`, `reading_history`
- **Settings and data (7)**: `get_settings`, `set_setting`, `library_info`, `write_export`, `create_backup`, `restore_backup`, `run_maintenance`

### 4.6 Frontend layout (`src/`)

| Path | Contents |
| --- | --- |
| `main.tsx`, `App.tsx` | Entry, hash router, toaster, global dialogs, start-up work |
| `pages/` | Dashboard, Library (+ Reading, Favorites), Collections (+ detail), Notes, History, Statistics, Settings, Reader |
| `components/layout/` | AppShell, Sidebar, TopBar, BottomNav (phones), WindowControls, EyeComfort, RouteError |
| `components/library/` | LibraryView, DocumentCard, DocumentCover, DocumentMenu, DocumentDialogs, CollectionDialog, TagPicker |
| `components/notes/`, `components/search/` | NoteEditor (Tiptap), SearchPalette (cmdk) |
| `components/ui/` | Radix/shadcn-style primitives, Sheet (phone bottom sheets), motion helpers |
| `features/reading/` | Reader store, session tracking, position saving, panels, popovers, page scrubber, colour wheel, swipe and touch selection, engines |
| `features/documents/` | Import pipeline, document actions |
| `features/annotations/` | Export |
| `features/ocr/` | OCR dialog |
| `features/assistant/` | Offline English Q&A, cited passages, chapter recaps and reading-time estimates |
| `features/dictionary/`, `features/translate/`, `features/readAloud/`, `features/tour/` | Define card, translation, TTS, guided tour |
| `services/` | `api.ts` (typed invoke wrappers), `pdf.ts`, `pdfProcessing.ts`, `ocr.ts`, `ocrLanguages.ts`, `updates.ts`, `androidSystem.ts` |
| `stores/` | Zustand stores: library, settings, ui, updates, languages |
| `hooks/`, `lib/`, `utils/`, `types/` | Back handler, reduced motion, language helpers, formatting and labels, shared types |
| `styles/` | `globals.css` (Tailwind v4, themes and palettes), `pdf.css` |

**Routes** (hash router): `/` dashboard, `/library`, `/reading`, `/favorites`, `/collections`, `/collections/:id`, `/notes`, `/assistant`, `/history`, `/stats`, `/settings`, `/read/:id` (full-screen reader outside the shell). Unknown paths redirect to `/`.

### 4.7 Settings keys

Settings live in the `settings` table as JSON values, with defaults in `src/stores/settings.ts`:

- **appearance.\***: theme (`system`), accent (`ember`), density (`comfortable`), uiFont (`inter`), lightPalette (`paper`), darkPalette (`charcoal`)
- **comfort.\***: enabled (off), warmth 45, dim 0, schedule `manual`, from `21:00`, to `07:00`
- **reading.\***: pdfZoom `fit-width`, pdfLayout `continuous`, pdfSpread off, pdfCoverPage on, pdfRightToLeft off, pdfDarkInvert off, pdfDarkMode `invert`, font `literata`, fontSize 100, lineHeight 1.65, align `left`, margins 2, theme `auto`, epubFlow `paginated`, comicFit `height`, comicSpread off, pptxLayout `single`, pageTurn `slide`, autoHideChrome off, keepScreenOn (on for mobile), volumeKeys off, customHighlightColors `[]`
- **readAloud.\***: rate 1, voices `{}`
- **library.\***: folder null, copyOnImport off, extractText on, view, sort, shelf
- **ocr.\***: languages
- **translate.\***: books, lastTo
- **dashboard.sections**, **shortcuts**, **profile.name**, **app.checkUpdates**, **app.tourState**, **app.readerTourSeen**

Some values are also kept in `localStorage` for first paint (`bookshelf.theme`, `bookshelf.palettes`, `bookshelf.accent`) and for the update checker (`bookshelf.update.lastCheck`, `.lastSuccess`, `.latest`, `.dismissed`).

---

## 5. Data storage

### 5.1 Location

App data folder (`%APPDATA%\app.bookshelf.desktop` on Windows; the platform equivalent elsewhere):

| Path | Contents |
| --- | --- |
| `library.db` (+ `-wal`, `-shm`) | The SQLite database |
| `covers/` | Cover thumbnails (`.tmp` leftovers removed at start-up) |
| `library/` | Copies of imported files (always on Android) |
| `tmp/` | Scratch space for staging, cleared at start-up |
| `ocr-models/` | PaddleOCR model files |
| language pack folders | Translation models and dictionary packs (`.part` partial downloads, `.sha256` sidecars, `.lock`) |
| `library.before-restore.db` | Safety copy written before a restore |

OCR models live in `ocr-models/`. Only the one-time cleanup touches the WebView's IndexedDB, removing the old Tesseract language cache. All timestamps are Unix epoch **milliseconds**.

### 5.2 Schema (current version 4, `src-tauri/migrations/`)

Migrations are append-only and tracked with `PRAGMA user_version`.

| # | File | Change |
| --- | --- | --- |
| 1 | `001_init.sql` | Full initial schema |
| 2 | `002_text_source.sql` | `documents.text_source` (`native` / `ocr` / `none`), backfilled |
| 3 | `003_office_formats.sql` | Table rebuild to allow `docx` and `pptx` in the format CHECK (runs with foreign keys suspended) |
| 4 | `004_ocr_lines.sql` | `ocr_lines(document_id, page, lines JSON)` |

**Tables:**

- `documents`: id, path, hash (UNIQUE), format (`pdf`, `epub`, `txt`, `md`, `cbz`, `docx`, `pptx`), file_name, title, author, description, publisher, published, language, file_size, page_count, cover_path, status, favorite, progress, added_at, opened_at, updated_at, missing, metadata_ready, text_indexed, text_source. Indexed on added, opened, title, author (NOCASE), status, path.
- `collections` (self-referencing `parent_id`, `ON DELETE SET NULL`) and `document_collections` (cascading links; deleting a collection never deletes documents).
- `tags` (UNIQUE NOCASE name), `document_tags`, `note_tags`.
- `highlights`: locator, label, anchor JSON, text, color, comment, sort_key.
- `notes`: optional document_id and highlight_id (`ON DELETE SET NULL`, so notes survive their document), title, body, pinned.
- `bookmarks`, `reading_positions`, `reading_sessions` (started/ended, active_seconds, pages_read).
- `settings` (key/value), `document_cache` (per-document cached data such as EPUB locations and TOC).
- `ocr_lines`.

**FTS5 virtual tables**, all with `unicode61 remove_diacritics 2`: `doc_text` (document full text by locator), `documents_fts`, `highlights_fts`, `notes_fts`. Triggers keep them in sync on insert, update and delete, and deleting a document removes its `doc_text` rows.

---

## 6. Dependencies

### 6.1 Frontend (`package.json`)

- **Framework**: React 19, React Router 7 (hash router), Zustand 5
- **UI**: Tailwind CSS 4, Radix (context menu, dialog, dropdown, popover, tooltip), class-variance-authority, clsx, tailwind-merge, lucide-react, sonner (toasts), cmdk, @tanstack/react-virtual
- **Fonts**: Inter, Literata, Source Serif 4 (Fontsource variable)
- **Readers**: pdfjs-dist 6.5, epubjs 0.3, docx-preview 0.4, pptx-glimpse 5.3.1 + @pptx-glimpse/document 0.16.0
- **Notes**: Tiptap 3 (starter kit, link, placeholder, task list/item, markdown), marked, DOMPurify
- **OCR**: no JS OCR library. Recognition runs in Rust. `idb-keyval` remains only for the one-time cleanup of the old Tesseract cache
- **Tauri**: @tauri-apps/api 2 and plugins dialog, opener, process, updater, window-state
- **Dev**: TypeScript ~6.0, Vite 8, @vitejs/plugin-react 6, Vitest 5, jsdom 31, @tauri-apps/cli 2.12
- **Package manager**: pnpm 10. Node 22.12+.

### 6.2 Rust (`src-tauri/Cargo.toml`, edition 2024)

- tauri 2, tauri-plugin-opener, -dialog, -fs; desktop only: -window-state, -updater 2.14, -process 2.4, `trash` 5
- rusqlite 0.37 (bundled SQLite, serde_json, backup), blake3, sha2, zip 2 (deflate), quick-xml 0.37, image 0.25 (jpeg, png, gif, webp, bmp), walkdir, uuid, thiserror 2, percent-encoding, log, ureq 3 (rustls), flate2, unicode-normalization
- OCR feature `native-ocr` (default on): oar-ocr 0.11.2 and unicode-bidi; on Android also `ort =2.0.0-rc.15` with `load-dynamic`
- Release profile: `codegen-units = 1`, `lto = true`, `opt-level = 3`, `panic = "abort"`, `strip = true`

### 6.3 Runtime assets

`scripts/copy-pdfjs-assets.mjs` runs before `dev` and `build` and copies into `public/` (ignored by git):

- `public/pdfjs/`: pdf.js `cmaps`, `standard_fonts` (Liberation Sans, GPLv2 with font exception), `wasm` decoders, and `THIRD_PARTY_NOTICES.md`

---

## 7. Development

### 7.1 Prerequisites

Node 22.12+, pnpm, stable Rust (MSVC toolchain on Windows), WebView2 (preinstalled on Windows 11). Linux additionally needs `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`.

### 7.2 Commands

| Command | What it does |
| --- | --- |
| `pnpm install` | Install dependencies |
| `pnpm tauri dev` | Desktop app with hot reload (Vite on port 1420, HMR 1421 for device hosts) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm test` | Vitest (threads pool) |
| `cd src-tauri && cargo test` | Rust tests |
| `pnpm tauri build` | Installer for the current OS into `src-tauri/target/release/bundle/` |
| `pnpm android:dev` | Run on an emulator or phone |
| `pnpm android:build --target aarch64` | ARM64 APK into `src-tauri/gen/android/app/build/outputs/apk/` |

Vite config: `@` alias to `src/`, target ES2022, ES-module workers, `src-tauri/` excluded from watching. TypeScript is strict, with `noUnusedLocals` and `noUnusedParameters`.

### 7.3 Android project

`src-tauri/gen/android/` is committed. Notable parts:

- `MainActivity.kt`: collects files from VIEW, SEND and SEND_MULTIPLE intents, dispatches volume keys, draws system bar colours.
- `DisplayNamePlugin.kt`: resolves `content://` display names, TTS, immersive mode, keep-screen-on, haptics, background task, and the APK download, verification and install flow.
- `build.gradle.kts`: compile/target SDK 37, min SDK 24, the ONNX Runtime AAR (only `libonnxruntime.so` is extracted), native libraries compressed in the APK (34 MB stored, about 13 MB deflated).
- `AndroidManifest.xml`: INTERNET and REQUEST_INSTALL_PACKAGES permissions, a TTS service query, a FileProvider, and intent filters for every format by MIME type and by extension.

Android environment setup (Android Studio SDK, NDK, `JAVA_HOME`, `ANDROID_HOME`, `NDK_HOME`, four Rust Android targets) is described in the README.

### 7.4 Tests

- **Frontend**: 29 Vitest files, ~159 test cases. They cover read-aloud (language, playback, sentences, bar), PDF helpers (find matches, history, rotation, selection quote, spread layout, zoom math, OCR text layer, find hook), reader layout, page scrubber, colour wheel, swipe paging, reader cards, DOCX engine, read-aloud sources, tour steps and hook, translation (detection, translator), dictionary language, shared language helper, OCR service, update checker and update flow.
- **Rust**: ~92 `#[test]` functions in the app. `tests.rs` covers migrations, import/dedupe/relink, cascades and never deleting documents implicitly, search, stats and Office imports. Module tests cover downloads, dictionary normalisation and lookup against fixture packs (`src-tauri/tests/fixtures/dict-*-v1.sqlite.gz`), OCR manifest consistency, protocol, `content://` handling, backup/restore cover ownership and maintenance races.
- **dictpack**: 13 end-to-end tests in `tools/dictpack/tests/e2e.rs`.

---

## 8. Dictionary pack builder (`tools/dictpack/`)

A standalone Rust crate (its own workspace, never part of the app build) that builds the offline dictionary packs from **Kaikki's raw English Wiktionary extract** (`raw-wiktextract-data.jsonl.gz`, about 3 GB).

- Outputs `dict-<lang>-v1.sqlite.gz` for `en`, `de`, `fr`, `ar` plus `manifest.json` (schema version, normalise version, build date, source URL/SHA-256/bytes/licence, and per-pack entry count, compressed and installed sizes and hashes).
- Stages output and publishes it atomically only after validation and size checks.
- Pack schema v1 (`tools/dictpack/SCHEMA.md`): `meta`, `source`, `entry` (headword, pos, ipa), `sense` (up to 3 glosses), `lookup` (key, entry, kind, rank). The packs are written with `VACUUM INTO` and checked with `integrity_check` and `foreign_key_check`.
- Normalisation code is shared with the app through `#[path]` (`src-tauri/src/dictionary/normalize.rs`, `NORMALIZE_VERSION = 1`).
- Licence of the data: CC BY-SA 4.0 (Wiktionary contributors, via wiktextract and Kaikki).

---

## 9. CI/CD (`.github/workflows/`)

### 9.1 `build.yml`

Runs on pushes to `main`, `v*` tags, pull requests and manual dispatch. Concurrent runs per ref are cancelled.

1. **check** (Ubuntu 24.04): for tags, requires `TAURI_SIGNING_PRIVATE_KEY`; then pnpm install, `pnpm typecheck`, `cargo test`.
2. **build** (matrix, needs check):
   - Windows (`--bundles nsis`) and macOS Intel (`--target x86_64-apple-darwin --bundles app,dmg`).
   - Apple Silicon and Linux entries are commented out, with instructions to restore them.
   - When the signing key exists, `createUpdaterArtifacts` is switched on and `latest.json` is produced.
   - `tauri-action` creates a **draft** release named `BookShelf vX.Y.Z` on tags. Tag builds run one job at a time so `latest.json` merges correctly.
   - Installers and `.sig` files are uploaded as workflow artifacts.
3. **android** (Ubuntu 22.04, JDK 17, needs build): builds an aarch64 APK. With the keystore secrets it signs with `zipalign` + `apksigner` as `BookShelf_<tag>_android.apk`; otherwise it produces a debug APK. On tags the APK is attached to the draft release.
4. **verify-release** (tags only): checks that the release is a draft and that `latest.json` has a URL and signature for `windows-x86_64` and `darwin-x86_64`.

**Secrets:** `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.

**Release procedure:** bump `version` in `src-tauri/tauri.conf.json` and `package.json` (and `Cargo.toml`), push a `vX.Y.Z` tag, review the draft release, then publish it.

### 9.2 `dictpacks.yml`

Manual dispatch (optional pinned `source_sha256`) or `dict-v*` tags. Runs `cargo test --release` for the builder, streams the Kaikki download through `tee` into a FIFO for hashing and into `dictpack`, checks that the download hash matches the manifest (and the pin, if given), and uploads the packs. On tags it publishes a release that is **never marked latest**, so the app's updater ignores it. Actions are pinned to commit SHAs.

### 9.3 Code signing

Installers are **not** code-signed. Users see SmartScreen on Windows; on macOS they right-click → Open, or run `xattr -cr /Applications/BookShelf.app`. Updater artifacts **are** signed with a minisign key whose public half is in `tauri.conf.json` (`plugins.updater.pubkey`). The endpoint is `https://github.com/Moazislam/Bookshelf/releases/latest/download/latest.json`.

---

## 10. Third-party components and licences

| Component | Where | Licence |
| --- | --- | --- |
| Bergamot translator (WASM + JS glue, Firefox v0.6.0, rev `1de4a085…`) | `src/features/translate/vendor/` (unmodified) | MPL-2.0 |
| Firefox Translations models | Downloaded on demand from Mozilla's CDN | MPL-2.0 |
| Liberation Sans 1.07.4 (pdf.js standard fonts) | Copied into `public/pdfjs/standard_fonts` | GPLv2 with font exception (written source offer in `THIRD_PARTY_NOTICES.md`) |
| PaddleOCR PP-OCRv5 ONNX models and dictionaries | `core` pack built into release builds; other packs downloaded on demand, pinned revisions | Apache-2.0 (upstream) |
| Wiktionary-derived dictionary packs | `dict-v1` release | CC BY-SA 4.0 |
| npm and Cargo dependencies | `pnpm-lock.yaml`, `src-tauri/Cargo.lock` | Their own licences |

---

## 11. Known limitations and open items (0.4.0)

- **Linux builds are paused.** The prebuilt ONNX Runtime needs glibc 2.38 and GCC 13's libstdc++, so a build on Ubuntu 24.04 would not run on 22.04. Linux can still be built from source.
- **The Apple Silicon build is paused** after failing at "Build installers". The Intel build runs on Apple Silicon through Rosetta, but Intel macOS has no ONNX Runtime build, so the Intel build has no OCR at all.
- **Installers are unsigned** (SmartScreen and Gatekeeper warnings).
- `TODO(release)` notes in `languages.rs` and `ocr/models.rs`: mirror the translation models and OCR models to BookShelf's own GitHub releases instead of the upstream CDNs.
- The Korean and Devanagari OCR packs are defined but not wired to an app language.
- Offline translation covers only English ↔ German, French and Arabic (other pairs pivot through English). Dictionaries cover en, de, fr and ar headwords with English glosses only.
- Read aloud is implemented for Windows (Web Speech) and Android (system TTS). Other platforms report it as unsupported.
- Enhanced OCR needs AVX2 on x86_64 CPUs.
- Backups contain library data and covers, **not** the document files themselves.

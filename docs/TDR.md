# BookShelf: Technical Decision Record

| | |
| --- | --- |
| **Status** | Draft for review. Decisions 1–10 describe shipped code; section 5 lists decisions still open. |
| **Date** | 2026-12-10 |
| **Version covered** | 0.6.0 (commit `1cf4728`, database schema 5) |
| **Owner** | Moaz |

This record explains why BookShelf is built the way it is, what each choice costs, and what would justify changing it. For a full description of features, modules and commands, see [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md), which still describes 0.4.0.

**How to read the reasons.** Each decision is marked **Recorded** when the reason appears in a commit message, code comment or plan. It is marked **Inferred** when the reason was worked out from the code while writing this record. Alternatives are a comparison made for this record unless a source is named. Please correct any inferred reason that is wrong.

---

## 1. Summary

BookShelf is a local-first library and reader for PDF, EPUB, CBZ, DOCX, PPTX, TXT and Markdown. It runs on Windows, macOS and Android from one codebase: a React interface in the system WebView, with a Rust backend (Tauri 2) that owns the files and a SQLite database.

The architecture suits a single-user, offline app, and nothing found here calls for a redesign. Four gaps should be closed first:

1. **Android may back the library up to the user's Google account**, because the manifest never turns Auto Backup off. That conflicts with the "no cloud" promise.
2. **Imports and maintenance can freeze the window**, because slow work holds the only database connection while other commands wait for it on the main thread.
3. **CI never runs the 301 frontend tests.**
4. **OCR and translation models depend on other organisations' servers.** If a pinned file is removed, new downloads stop working.

Section 4 has the evidence and proposed fix for each.

## 2. Context and constraints

| Constraint | Effect on the design |
| --- | --- |
| No account, cloud or telemetry | Everything must work on the device. Network use is limited to downloads the user starts and update checks, which can be turned off. |
| The user's files are theirs | Originals are never modified. Removing a book deletes its file only on request, through the Recycle Bin on desktop. |
| Book files are untrusted input | The interface can't read the disk, and document content must not run scripts. |
| Desktop and phone from one codebase | Platform differences sit behind conditional compilation and a small Kotlin plugin. |
| MIT licence, distributed as binaries | GPL components are avoided. Planned features have already rejected Piper (GPL-3.0) for this reason. |
| Very small team, no server budget | GitHub hosts the code, CI, releases, updates and dictionary packs. |

## 3. Decisions

### Decision 1: Tauri 2 with a React interface

**Inferred.** Use Tauri 2: Rust for files, data and native work, and React 19 with TypeScript in the system WebView.

**Why.** Mature readers for these formats already exist in JavaScript (pdf.js, epub.js, docx-preview, pptx-glimpse). Rust gives safe file handling and direct access to SQLite and ONNX Runtime. Tauri also builds for Android.

| Alternative | Why not |
| --- | --- |
| Electron | Ships its own browser, so downloads are larger, and has no Android target. |
| Flutter | One renderer on every platform, but EPUB, DOCX and PPTX support would need to be found or written. |
| Native app per platform | Best platform fit, at two or three times the work. |

**Cost.** Each platform has a different WebView, so behaviour varies. Android's has no speech synthesis, for example, so Read aloud needed a native bridge.

**Revisit if** WebView differences start to take more time than features.

### Decision 2: The interface has no filesystem access

**Recorded** in [`protocol.rs`](../src-tauri/src/filesystem/protocol.rs) and [`default.json`](../src-tauri/capabilities/default.json). The interface asks for a document by id through a custom `bookfile://` protocol, and Rust looks up the path in the database.

**Why.** A malicious book that managed to run code in the interface still couldn't name an arbitrary file to read. The protocol supports range requests, so a large PDF opens without being read in full.

**Alternative.** Tauri's file-system plugin with a scoped folder is less code, but books can live anywhere on disk, so the scope would have to be very wide.

**Cost.** Every new kind of file needs its own route. Requests without a range load the whole file into memory. This affects EPUB, DOCX and PPTX; PDFs over 6 MB are streamed.

### Decision 3: One SQLite database, one connection

**Recorded** in [`database/mod.rs`](../src-tauri/src/database/mod.rs). All library data lives in `library.db` in WAL mode, behind a single mutex-guarded connection. Migrations are append-only and tracked with `PRAGMA user_version`.

**Why.** One connection keeps writes in order with no conflict handling. One file makes backup and restore simple.

| Alternative | Why not |
| --- | --- |
| Connection pool, or a separate read connection | Reads could continue during writes, which WAL supports. More complex, but now worth considering (see risk R2). |
| IndexedDB in the WebView | Weaker queries, no FTS5, and storage controlled by the WebView. |

**Cost.** Any slow operation that holds the connection blocks everything else.

**Revisit now** for reads. Keeping a single writer is still right.

### Decision 4: Full-text search with SQLite FTS5

**Inferred.** Document text, metadata, highlights and notes are indexed in four FTS5 tables. Triggers keep metadata, highlights and notes in sync. User input is split into at most 12 quoted prefix terms, so it can't break the query syntax.

**Why.** Search works offline, adds no dependency, and stays in the same transaction as the data.

| Alternative | Why not |
| --- | --- |
| Tantivy | Faster on very large collections, but a second data store to keep in sync and back up. |
| Embedding search | Finds paraphrases, but needs a model download and far more processing. |

**Cost.** The `unicode61` tokeniser doesn't split Chinese text into words. A Chinese query matches only from the start of an unbroken run of characters, which weakens search in Chinese books even though OCR supports them.

**Revisit if** Chinese, Japanese or Korean books become a priority. FTS5's `trigram` tokeniser is the first thing to try.

### Decision 5: Identify books by content hash and leave files in place

**Recorded** in the initial commit (`c9b3d05`) and the Android commit (`5c1c2ba`). Each file is identified by its BLAKE3 hash. On desktop, files stay where they are unless the user turns on a managed folder. On Android, they are always copied into app storage.

**Why.** Duplicates are caught whatever the file is called, and a moved book can be relinked without losing its highlights. Android's access to a picked file can expire, so a copy is the only reliable option there.

**Alternative.** Always copying into a managed library, as Calibre does, avoids missing files but doubles disk use on desktop.

**Cost.** Desktop books can go missing when the user moves them. Editing a file outside BookShelf changes its hash. To stop a background job from writing old results to a changed file, import, indexing and OCR commands also check the hash.

### Decision 6: One reading engine per format, behind a shared interface

**Inferred.** Each format has its own engine, and all of them implement `ReaderEngine` in [`store.ts`](../src/features/reading/store.ts). Only navigation and bookmarking are required. Zoom, find, print, rotation and read aloud are optional.

**Why.** The formats differ too much for one renderer: PDFs have fixed pages, EPUBs reflow, and comics are images. Optional methods let the toolbar show only what a format supports.

**Alternative.** Converting everything to PDF or HTML at import would need one engine, but would lose fidelity and EPUB reflow.

**Cost.** Highlights are anchored differently per format: page rectangles for PDF, CFI for EPUB, and character offsets for text and Word. Features that work on the text must be built for each engine. epub.js is the dependency to watch, since it is still on a 0.3 release.

### Decision 7: Isolate document content

**Recorded** for Word in commit `68fdc58`; **inferred** for the rest. Word documents and EPUBs render in sandboxed frames without script permission. Markdown is cleaned with DOMPurify. pdf.js runs with `eval` disabled. A content security policy limits where the app can connect.

**Why.** Books come from anywhere. docx-preview writes values from the document into CSS, so a hostile file could otherwise restyle the app.

**Cost.** Selection, keyboard, touch and find all have to be passed across the frame boundary. The frames keep `allow-same-origin` for this, so **scripts must never be allowed in them**: the two permissions together would defeat the sandbox.

### Decision 8: Two OCR engines, chosen automatically

**Recorded** in commits `2bcf97f`, `dc87159` and `bb1064d`. PaddleOCR (PP-OCRv5 on ONNX Runtime, in Rust) was used when the device supported it and the language models were installed. Otherwise Tesseract ran in a web worker, with English built in.

**Superseded on 2026-12-17.** The Tesseract fallback was removed, so PaddleOCR is now the only engine. The reason was a single engine and a Paddle-only product decision. Model packs download on first use. Update the same day: release builds now ship the `core` pack (English and Chinese, ~21 MB) inside the app (cargo feature `bundled-ocr-models`), so OCR works offline from the first launch; the other packs still download on first use. OCR is unavailable on Intel macOS, iOS, devices where ONNX Runtime fails to load, and the web build. Only the 12 languages with a Paddle pack mapping are offered. The "Standard (Tesseract)" setting and its jsDelivr language downloads are gone, and a one-time cleanup removes the old Tesseract cache from IndexedDB.

| Option | Strength | Weakness |
| --- | --- | --- |
| Tesseract only | Runs everywhere, small | The original engine; PaddleOCR was added as the "Enhanced" option |
| PaddleOCR only | One engine to maintain | No Intel Mac build, needs AVX2 on x86-64, nothing works before a download |
| **Both (chosen, until 2026-12-17)** | Every device has working OCR | Two engines, two model formats, two download paths |
| **PaddleOCR only (chosen 2026-12-17)** | One engine, one model format | No OCR on Intel macOS, iOS or the web build; needs a download first |
| Cloud OCR | No models on the device | Breaks the privacy promise |

**Cost.** This decision has had the largest side effect in the project: ONNX Runtime needs glibc 2.38, which is why Linux releases are paused.

**Revisit when** deciding what to do about Linux (section 5).

### Decision 9: Download language tools on demand and run them locally

**Recorded** in commits `4d499d2`, `c5a42cb`, `d8e758b` and `3cbceff`. Translation uses Mozilla's Bergamot engine in WebAssembly. Dictionaries are SQLite packs built from Wiktionary by [`tools/dictpack`](../tools/dictpack). A shared Rust downloader resumes interrupted downloads and checks each file against a SHA-256 hash compiled into the app.

**Why.** The installer stays small, users download only the languages they need, and selected text never leaves the device.

**Alternative.** Cloud translation covers more languages with better quality, but sends the user's reading to a third party.

**Cost.** A translation pack is about 73 MB, and only German, French and Arabic are paired with English. Updating a model requires an app release. The Tesseract languages, which the interface fetched from jsDelivr and checked only for a gzip header, were removed on 2026-12-17 along with the Tesseract engine.

### Decision 10: Distribute and update through GitHub Releases

**Recorded** in commits `3453436`, `2ad43ff` and `ca0b9f8`. Pushing a version tag builds a draft release, which is published by hand. Desktop updates are signed with a minisign key. Android updates must match GitHub's SHA-256 digest, have a higher version code, and be signed with the same key as the installed app.

| Alternative | Why not |
| --- | --- |
| Microsoft Store and Google Play | Trusted installs and automatic updates, but each release goes through store review, and Play restricts apps that install their own updates. |
| Own update server | Full control, but something to run and pay for. |

**Cost.** Installers aren't code-signed, so Windows and macOS warn on first launch. Losing the update key would stop installed desktop copies from updating, and losing the Android key would force users to uninstall first. Both need an offline backup.

## 4. Risks and gaps

These come from reading the code. R1 and R2 have not been reproduced on a device.

| # | Risk | Evidence | Proposed fix | Priority |
| --- | --- | --- | --- | --- |
| R1 | **Library data may leave an Android device.** Auto Backup is on by default and can copy app data of up to 25 MB to the user's Google account. | [`AndroidManifest.xml`](../src-tauri/gen/android/app/src/main/AndroidManifest.xml) sets neither `allowBackup` nor extraction rules. | Set `android:allowBackup="false"` and add `dataExtractionRules` for Android 12+. If the backup is wanted, make it a documented choice. | High |
| R2 | **The window can freeze during imports, backup and maintenance.** Tauri runs non-async commands on the main thread. | `import_paths` holds the connection while `import_one` hashes, copies and extracts each file. `create_backup`, `restore_backup` and `run_maintenance` are non-async. | Hash, copy and extract before taking the lock. Make the three slow commands async. Then consider a read-only connection. | High |
| R3 | **Frontend regressions can ship.** | [`build.yml`](../.github/workflows/build.yml) runs `pnpm typecheck` and `cargo test`, but not `pnpm test`. All 301 tests in 41 files passed locally on 2026-12-10 in 11 seconds. | Add `pnpm test` to the `check` job. | High, one line |
| R4 | **Model downloads can break without warning.** Hashes prevent tampering but not removal. | `TODO(release)` in [`languages.rs`](../src-tauri/src/languages.rs) and [`ocr/models.rs`](../src-tauri/src/ocr/models.rs). Files come from Mozilla, Hugging Face and GitHub. | Mirror the pinned files to a BookShelf release, as already done for dictionaries. | Medium |
| R5 | **A backup doesn't contain the books.** On Android the only copy BookShelf can open is in app storage, which uninstalling deletes. | `create_backup` saves the database and covers only. Settings says so, but there is no way to include the files. | Add an "Include book files" option, most importantly on Android. | Medium |
| R6 | ~~**Tesseract language files aren't verified by hash.**~~ Closed 2026-12-17: Tesseract was removed. | Not applicable. | None. | Closed |
| R7 | **Platform coverage has shrunk.** Linux and Apple Silicon builds are paused; Apple Silicon Macs run the Intel build without OCR, since Tesseract was removed on 2026-12-17. | Comments in `build.yml`. | See section 5. | Medium |

Accessibility problems are covered separately in [UI_UX_REVIEW.md](UI_UX_REVIEW.md).

## 5. Open decisions

| Decision | Options | Recommendation |
| --- | --- | --- |
| **Linux releases** | (a) Build without PaddleOCR using the `native-ocr` feature flag. (b) Require glibc 2.38. (c) Load ONNX Runtime at run time, as on Android. | **Revisit.** (a) was the recommendation while Tesseract covered Linux. Tesseract was removed on 2026-12-17, so (a) now leaves Linux with no OCR. Consider (c) first. |
| **Apple Silicon build** | Fix the failing "Build installers" step, or stay on Rosetta. | **Fix it.** The cause isn't recorded, so start with the CI log. It would also bring PaddleOCR to those Macs. |
| **Code signing** | Stay unsigned, or pay for Windows and Apple certificates. | Decide based on how many users give up at the warning. Apple is the stronger case, because its workaround needs a right-click or a terminal command. |
| **Neural voices and audiobook export** | Planned: Kokoro-82M on the existing ONNX Runtime, exporting Opus. | Do the one-day spike in the plan first. Pronunciation quality and the Android Opus build are unproven. |
| **Built-in assistant** | TypeScript rules and calculators use the read-only search_passages and get_document_text commands. | Works offline without model downloads. Readers can follow citations to the source text. |
| **Local AI assistant** | Planned: Gemma 3 through llama.cpp. | Do this after neural voices. It adds a second native runtime and a model licence that users must accept. |
| **Review, goals, free books, Kindle import** | Four independent features. | Lowest technical risk of the three plans. Free books adds new network destinations, so the privacy wording needs updating with it. |

Neural voices would inherit Decision 8's platform limits. Settle Linux and Apple Silicon before starting it.

## 6. Action items

- [ ] R3: add `pnpm test` to the CI `check` job
- [ ] R1: decide on Android Auto Backup and set it explicitly in the manifest
- [ ] R2: move file work out of the database lock, and make backup, restore and maintenance async
- [ ] R4: mirror OCR and translation models to a BookShelf release
- [ ] R5: add an option to include book files in backups
- [ ] Confirm that both signing keys have an offline backup
- [ ] Decide on Linux and Apple Silicon builds
- [ ] Confirm or correct the reasons marked **Inferred** (Decisions 1, 4, 6 and part of 7)
- [ ] Update PROJECT_OVERVIEW.md from 0.4.0 to 0.6.0

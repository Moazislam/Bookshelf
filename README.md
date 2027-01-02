# BookShelf

**One place to read and keep the books and documents you already own.**

[![Installer downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FMoazislam%2FBookshelf%2Fbadges%2Ftotal.json)](https://github.com/Moazislam/Bookshelf/releases)
[![Android downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FMoazislam%2FBookshelf%2Fbadges%2Fandroid.json)](https://github.com/Moazislam/Bookshelf/releases)
[![Windows downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FMoazislam%2FBookshelf%2Fbadges%2Fwindows.json)](https://github.com/Moazislam/Bookshelf/releases)
[![macOS downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FMoazislam%2FBookshelf%2Fbadges%2Fmacos.json)](https://github.com/Moazislam/Bookshelf/releases)
[![Linux downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FMoazislam%2FBookshelf%2Fbadges%2Flinux.json)](https://github.com/Moazislam/Bookshelf/releases)

BookShelf is a free, open-source library and reader for Windows, macOS and Android. Add your PDFs, EPUBs, comics, Word documents, presentations and text files, then read them all in one app that remembers your place in each. Your highlights, notes and reading time stay together, and you can search everything at once.

It works without an account or a cloud service. Your library stays on your device, and your original files are never modified. BookShelf goes online only to check for updates, which you can turn off, and to download updates, language packs or text-recognition models when you need them.

**[Download the latest release](https://github.com/Moazislam/Bookshelf/releases/latest)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/shelf-dark.png">
  <img src="docs/screenshots/shelf.png" alt="The Bookshelf view: books shown as coloured spines on two wooden shelves">
</picture>

## Why BookShelf

- **Every format in one place:** PDF, EPUB, CBZ, DOCX, PPTX, Markdown and plain text.
- **A library that feels like one:** browse covers, a list, or spines on a wooden shelf. Organise with collections, tags and favorites.
- **Made for reading:** eight colour themes, a warm eye-comfort filter, adjustable type and read aloud.
- **Keep what matters:** highlight in any colour, write linked notes and export both.
- **Find anything:** search titles, notes, highlights and the full text of your books. On supported devices, scanned pages become searchable too.
- **See your reading:** line up what to read next, and look back at a year of reading day by day.

## Screenshots

| Home | Reader |
| --- | --- |
| ![Home, with the current book, progress and the reading queue](docs/screenshots/dashboard.png) | ![A chapter in the reader with yellow and green highlights and a table of contents](docs/screenshots/reader.png) |
| **Library** | **Statistics** |
| ![The library as a grid of book covers](docs/screenshots/library.png) | ![A year of reading time, with one square per day](docs/screenshots/statistics.png) |

### On Android

<p>
  <img src="docs/screenshots/phone-home.png" width="32%" alt="Home on a phone, with the current book and the floating navigation dock">
  <img src="docs/screenshots/phone-shelf.png" width="32%" alt="The Bookshelf view on a phone">
  <img src="docs/screenshots/phone-reader.png" width="32%" alt="Reading a highlighted chapter on a phone">
</p>

The screenshots show BookShelf 0.9.0 with a sample library.

## Download

| Platform | Get | Good to know |
| --- | --- | --- |
| **Windows** | `x64-setup.exe` | 64-bit Windows |
| **macOS** | `x64.dmg` | Intel build. Runs on Apple Silicon Macs through Rosetta. Text recognition for scans isn't available in this build. |
| **Android** | `android.apk` | Android 7 or later on a 64-bit ARM phone or tablet |
| **Linux** | Build from source | Ready-made builds are paused since 0.4.0 |

All files are on the [latest release](https://github.com/Moazislam/Bookshelf/releases/latest) page. The first launch may show a security warning, because the desktop installers aren't code-signed. See [how to open them](#unsigned-builds).

## Features

- **Library**
  - Import by drag & drop, file picker or a whole folder, with progress and duplicate detection by content hash. Moved files are relinked automatically.
  - Metadata and covers are extracted automatically, and you can edit both.
  - Default view (grid or list) and Bookshelf view (virtualised for thousands of documents), plus filters, sorting and bulk actions.
  - Statuses, favorites, nested collections and tags.
- **Reading**
  - **PDF:** pdf.js with range-streaming. Continuous or single-page view, zoom/fit, thumbnails, outline and text selection.
  - **EPUB:** epub.js with themes (light/sepia/dark), font, size, spacing, margins, alignment, and paginated or scrolled flow.
  - **TXT/MD:** a typographic reader.
  - **CBZ:** single page or spread, with fit modes.
  - **Word (.docx)** fits pages to the reader width and supports heading navigation, full-text search and highlights.
  - **PowerPoint (.pptx)** supports single-slide and scrolling layouts, with thumbnails, searchable speaker notes and full-screen presentation.
  - Every format remembers its exact position.
- **Reading queue** — Choose books on Home and drag them into order, by mouse or touch. Finished books drop out of the queue, and the reader offers the next one when you reach the end. Search results can be narrowed by book, format, collection, tag and result type.
- **Getting started** — Open the optional sample from the welcome card, try a highlight and find it again in the reader. The tour is available from Settings > Help.
- **Translation and offline dictionary** — Select text in a book or open Translate & dictionary in the reader. Download the required packs on first use or in Settings > Library. Installed packs work offline.
- **Read aloud** — Use the headphones button or Reader controls on supported books. Offline speech requires an installed device voice.
- **Annotations** support preset and custom colours with comments. Filter highlights by book and colour. Export highlights as JSON to merge them into another library containing the same book files.
  - PDF highlights use normalised page rects plus a text quote, EPUB highlights use a CFI, and Word and text highlights use offsets plus a quote.
  - Bookmarks, and a Markdown notes workspace with autosave, tags, highlight-linked notes and Markdown export.
- **Search:** SQLite FTS5 across titles, authors, tags, collections, notes, highlights and the full text of every document. Ctrl+K opens it.
- **OCR:** scanned PDFs and comics whose pages are only images become searchable and highlightable. Recognition runs fully on your device.
  - Recognition uses PaddleOCR on Windows, Linux, Apple-silicon Macs and Android phones (64-bit ARM). English and Chinese recognition is built into the app and works offline from the first launch. Other scripts download once on first use (about 8 MB each) and then work offline; on a phone, the download size is shown first and Wi-Fi is recommended.
  - Where PaddleOCR can't run (Intel Macs, iOS), OCR is hidden.
- **Insights** include 7, 30, 90 and 365 day ranges, a dashboard, reading history and statistics, all computed from measured reading sessions (active, visible time only).
- **Themes:** four light themes (Paper, Snow, Sepia, Sage) and four dark ones (Charcoal, Midnight, True black, Mocha), plus five accent colours. Light, Dark or System mode picks which theme is active, and book pages follow the theme when the reading theme is set to Auto.
- **Eye comfort:** a warm blue-light filter with adjustable warmth and screen dimming that covers the whole window, including book pages. Turn it on from the eye icon or with Ctrl+Shift+E, or schedule it (e.g. 21:00–07:00).
- **Data** — Settings > Data & backup saves the database and covers to a ZIP. Preserve original book files separately. Android system backups are disabled. On desktop you can choose a private folder for weekly backups while the app is open. Check the preview before replacing a library. Settings > Help can save a local diagnostic ZIP for review.
- **Device sync** — Choose Sync with phone on your computer and scan its code with BookShelf on your phone to keep book details, reading progress, highlights, notes, tags, collections and reading sessions in step with no account and no server. Both devices save a copy before combining libraries. For seven days, you can undo the combine on either device in Settings > Devices. Opening a book stored on another device downloads it. You can also queue downloads or send a book to a paired device. The camera is used only to read that code, and you can pick the computer from a list instead. Both devices need to be on the same Wi-Fi with BookShelf open, and two phones cannot sync directly yet.
- **Accessibility** — Adjust interface text size and layout direction in Appearance. PDF zoom and margin trimming affect pages only.

See the [release checklist](docs/RELEASE_CHECKS.md) before preparing a build.

Original files are never modified. On desktop, removing a document only deletes files when you explicitly ask, and even then they go to the Recycle Bin.

## Development

Development requires Node 22.12+, pnpm, Rust (stable, MSVC on Windows), and WebView2 (preinstalled on Windows 11).

```bash
pnpm install
pnpm tauri dev        # run the desktop app with hot reload
```

```bash
pnpm typecheck        # TypeScript
cd src-tauri && cargo test   # Rust: migrations, import/dedupe, cascades, search, stats
```

## Build an installer

```bash
pnpm tauri build
```

This builds the installer for the system you're on:

| Platform | Output (in `src-tauri/target/release/bundle/`) |
| --- | --- |
| Windows | `nsis/BookShelf_<version>_x64-setup.exe` |
| macOS | `dmg/BookShelf_<version>_<arch>.dmg` and `macos/BookShelf.app` |
| Linux | `deb/*.deb`, `appimage/*.AppImage`, `rpm/*.rpm` |

Linux needs the WebKitGTK build dependencies first. On Debian/Ubuntu:
`sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`.

### Automatic builds for every platform (GitHub Actions)

`.github/workflows/build.yml` runs on every push to `main` and on pull requests:

1. Type-checks the frontend and runs the Rust tests.
2. Builds installers on Windows and macOS (Intel). The Linux and Apple Silicon builds are switched off for now.
3. Uploads them as downloadable artifacts on the workflow run (Actions tab → run → *Artifacts*).

To publish a release, bump `version` in `src-tauri/tauri.conf.json` and `package.json`, then push a tag:

```bash
git tag v0.2.0
git push origin v0.2.0
```

The workflow creates a **draft** GitHub Release with every installer attached. Review it and click *Publish*.

### Unsigned builds

The installers are not code-signed, so the first launch shows a warning:

- **Windows:** SmartScreen → *More info* → *Run anyway*.
- **macOS:** right-click the app → *Open*. If macOS says the app is damaged, run `xattr -cr /Applications/BookShelf.app`.
- **Linux:** no warning. Make the AppImage executable with `chmod +x`.
- **Android:** download the `.apk` on your phone and open it. Android asks you to allow installs from your browser or file manager the first time.

## Updates

Desktop installs support in-app updates starting with BookShelf 0.4.0. If you use 0.3.x, download and install 0.4.0 manually once. To install a newer release, choose **Install** in the notification or **Install update** in **Settings → Updates**.

Linux AppImage installs update in place. On `.deb` and `.rpm` installs, the update notification links to the GitHub release page for a manual download.

Android release builds also update in-app. **Install** downloads `BookShelf_v<version>_android.apk` from the GitHub release, checks its SHA-256 digest, and hands it to Android's installer. The new APK is signed with the same key, so your library and reading positions are kept. The first time, Android asks you to allow BookShelf to install updates. You only need to do this once. Debug builds and releases without an APK digest open the release page instead.

### Sign desktop updates

Generate a signing key once and keep a secure backup of the private key and its password.

```bash
pnpm tauri signer generate -w ~/.tauri/bookshelf-updater.key
```

Copy the contents of `bookshelf-updater.key.pub` into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`, replacing `REPLACE_WITH_UPDATER_PUBLIC_KEY`. In GitHub, add these repository secrets under **Settings → Secrets and variables → Actions**.

- `TAURI_SIGNING_PRIVATE_KEY` contains the contents of `bookshelf-updater.key`.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` contains the password if you set one.

`pnpm tauri build` makes a local installer without an updater signing key. For signed local updater artifacts, set `bundle.createUpdaterArtifacts` to `true` in a `--config` override and supply the signing key.
Tagged CI builds require the key and verify that the draft release's `latest.json` contains signed entries for Windows NSIS and macOS Intel.

### Test an update locally

1. Generate a separate temporary keypair, for example with `pnpm tauri signer generate -w ~/.tauri/bookshelf-updater-test.key`. Set `TAURI_SIGNING_PRIVATE_KEY` to the absolute path to the temporary private key and set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to its password.
2. In a local JSON override for debug builds, set `bundle.createUpdaterArtifacts` to `true`, `version` to `0.4.0`, `plugins.updater.pubkey` to the temporary public key contents, and `plugins.updater.endpoints` to `["http://localhost:8765/latest.json"]`. Give both builds the same test-only `productName` and `identifier` to isolate them from your regular BookShelf installation.
3. Run `pnpm tauri build --debug --config <override-path> --bundles <nsis|app|appimage>` using the bundle for your platform. Install the baseline NSIS bundle, or copy the baseline macOS `.app` or AppImage to a writable directory outside the build output. Then change the override's `version` to `0.4.1` and run the build again with the same key and app identity.
4. In a test directory, copy the new `.exe`, `.app.tar.gz`, or `.AppImage`. Create `latest.json` with `version` set to `0.4.1` and a `platforms` entry for your machine (for example `windows-x86_64`, `darwin-aarch64`, or `linux-x86_64`). Set that entry's `url` to the local artifact URL and its `signature` to the contents of the matching `.sig` file. Run `python -m http.server 8765 --bind localhost` in that directory. See the [Tauri manifest format](https://v2.tauri.app/plugin/updater/#static-json-file).
5. Open the baseline app's WebView inspector and run the following to simulate GitHub having announced the new version. The startup throttle lets BookShelf use the cached notification while the native updater fetches your local manifest.

   ```js
   localStorage.setItem("bookshelf.update.latest", JSON.stringify({
     version: "0.4.1",
     url: "https://github.com/Moazislam/Bookshelf/releases/tag/v0.4.1",
     description: "Local update test",
   }));
   localStorage.setItem("bookshelf.update.lastCheck", String(Date.now()));
   localStorage.removeItem("bookshelf.update.dismissed");
   location.reload();
   ```

6. Choose **Install update** in **Settings → Updates** and check the download toast. Windows closes for the passive installer. On macOS or Linux, click **Restart to finish**. Verify that **Settings → Updates** shows `0.4.1` after launch.

### Test an Android update on an emulator

1. Create a throwaway keystore: `keytool -genkeypair -keystore test.jks -alias test -keyalg RSA -keysize 2048 -validity 10000`. Point the release signing config (the `ANDROID_KEYSTORE_*` values) at it.
2. Build version N (for example `0.4.0` in `src-tauri/tauri.conf.json`) with `pnpm tauri android build --apk --target aarch64` and install it with `adb install`. Import a book and read a few pages.
3. Bump the version to N+1 and build again with the same keystore. Copy that APK to a folder named `BookShelf_v<N+1>_android.apk`, run `python -m http.server 8765` there and expose it over HTTPS (for example `cloudflared tunnel --url http://localhost:8765`). Android blocks plain HTTP in release builds.
4. Rebuild version N with `VITE_BOOKSHELF_TEST_RELEASE` set to a fake release payload, then reinstall it. The variable is read at build time and replaces the GitHub API response; leave it unset for real releases.

   ```json
   {"tag_name":"v<N+1>","html_url":"https://github.com/Moazislam/Bookshelf/releases/tag/v<N+1>","body":"Test","assets":[{"name":"BookShelf_v<N+1>_android.apk","browser_download_url":"https://<tunnel-host>/BookShelf_v<N+1>_android.apk","digest":"sha256:<output of sha256sum>"}]}
   ```

5. Open **Settings → Updates**, check for updates, and choose **Install update**. Allow the install permission when asked, then confirm Android's installer. After it restarts, the version is N+1 and the book and reading position are still there.

## Android

The same app runs on Android with bottom tabs and quick import on phones. Use **Open with → BookShelf** or share files from another app to add them to your library. When you send one book, BookShelf opens it in the reader.

Tap the center of a page on a phone to toggle immersive reading. Swipe to turn pages in paginated EPUBs, comics, single-slide presentations and single-page PDFs. In **Settings → Reading**, you can keep the screen awake while reading and opt in to page turns with the volume buttons.

BookShelf copies each imported file into its own storage so it stays readable if access to the original expires. Removing a book deletes the stored copy. *Show in folder*, folder import and drag & drop aren't available on phones.

### Set up Android development (one time)

1. Install [Android Studio](https://developer.android.com/studio). In **Settings → Languages & Frameworks → Android SDK**, install:
   - on the *SDK Platforms* tab, the latest Android version
   - on the *SDK Tools* tab, **Android SDK Build-Tools**, **NDK (Side by side)**, **Android SDK Command-line Tools** and **Android SDK Platform-Tools**
2. Point the tools at it. On Windows (PowerShell), then restart your terminal:
   ```powershell
   [Environment]::SetEnvironmentVariable("JAVA_HOME", "C:\Program Files\Android\Android Studio\jbr", "User")
   [Environment]::SetEnvironmentVariable("ANDROID_HOME", "$env:LOCALAPPDATA\Android\Sdk", "User")
   $ndk = Get-ChildItem "$env:LOCALAPPDATA\Android\Sdk\ndk" | Sort-Object Name | Select-Object -Last 1
   [Environment]::SetEnvironmentVariable("NDK_HOME", $ndk.FullName, "User")
   ```
3. Add the Rust targets for Android: `rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`.
4. In Android Studio's **Device Manager**, create a virtual phone (for example a Pixel with a recent Android version). Or plug in your own phone with [USB debugging](https://developer.android.com/studio/debug/dev-options) turned on.
5. Generate the Android project once: `pnpm tauri android init`. This creates `src-tauri/gen/android`; commit it.

### Run and build

```bash
pnpm android:dev                     # runs on the emulator or connected phone, with hot reload
pnpm android:build --target aarch64  # builds an ARM64 APK in src-tauri/gen/android/app/build/outputs/apk/
```

Use `--target aarch64` for most physical Android devices. Without `--target`, Tauri builds all four ABIs into a larger universal APK. Use `--target x86_64` for an x86-64 emulator.

In CI, the `android` job builds an APK for every push and attaches it to tagged releases. Without signing secrets it's a debug build, which installs fine for testing. For a release-signed APK, create a keystore once and **keep it safe**: you need the same key for every future update.

```bash
keytool -genkey -v -keystore bookshelf-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias bookshelf
```

Then add these repository secrets (Settings → Secrets and variables → Actions):
- `ANDROID_KEYSTORE_BASE64`: the keystore file, base64-encoded
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS` (here, `bookshelf`)
- `ANDROID_KEY_PASSWORD`

## Architecture

```
src/                      React + TypeScript (Vite, Tailwind v4, Radix/shadcn-style UI, Zustand)
  components/             ui primitives, layout shell, library, notes, search
  features/reading/       reader store, session tracking, popovers, panels
    engines/              PdfEngine, EpubEngine, TextEngine, ComicEngine (one adapter per format)
  features/documents/     import pipeline + document actions
  pages/                  Dashboard, Library, Collections, Notes, History, Statistics, Settings, Reader
  services/api.ts         typed wrappers for every Rust command (the only place that calls invoke)
src-tauri/
  migrations/             numbered SQL migrations (PRAGMA user_version)
  src/database/           connection (WAL, foreign keys) + migration runner
  src/commands/           documents, collections/tags, annotations/notes, reading, search, stats, settings/backup
  src/document_processing/ EPUB/CBZ/text metadata + text extraction, hashing, cover thumbnails
  src/filesystem/         path validation, bookfile:// protocol (by document id, HTTP Range support)
```

The frontend has no direct filesystem access. Documents are served by id through the `bookfile://` protocol, and the capabilities only allow dialogs and window state. PDF metadata, covers and text are extracted by pdf.js in a background queue that resumes after restarts.

Data lives in the app data folder (`%APPDATA%\app.bookshelf.desktop`): `library.db` and `covers/`.

## License

[MIT](LICENSE)

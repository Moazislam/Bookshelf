# BookShelf Android release review

Current review target (13 December 2026) is 0.7.0 at local tag 2b0b20b. Historical observations below were recorded on the 0.6.0 working tree based on 1cf4728 and require a new device pass. The design review covers the shared UI and Android-specific interactions. These principles guide design decisions. They do not certify usability or production reliability.

## Design decisions and acceptance checks

| Heuristic | Change or existing behavior retained | Check |
|---|---|---|
| Aesthetic-usability | Compact resume card, consistent accent and typographic fallback covers | Compare missing covers and long book titles in light and dark mode. |
| Proximity | Place the date range inside Reading activity | Switching periods leaves lifetime totals identifiable. |
| Von Restorff | Give the first-book action priority until a library exists | No floating action covers content. |
| Zeigarnik | Flush note drafts and reading progress when backgrounded | Switch away during an edit and reopen after process death. |
| Tesler | Reuse the picker filename and existing indexing jobs | Import works without asking for metadata. |
| Prägnanz | Use a selected tab background alongside the icon and label | Identify the current destination without relying on hue. |
| Serial position | Keep Home and More at the ends and Settings in the secondary list | Verify navigation in both layout directions. |
| Progressive disclosure | Remove repeated tabs from More and hide inactive empty-shelf controls | Filters appear when there is material to filter. |
| Common region | Separate the highlight palette from other selection actions | Swatches remain grouped with Highlight. |
| Goal-gradient | Show a real job count and filename with indeterminate single-file progress | Avoid invented percentages and check completion before the command returns. |
| Similarity | Distinguish the desktop import menu from the direct Add books action | Equivalent direct buttons open the picker. |
| Recognition over recall | Label Settings, feedback and highlighting | Every settings section can be found without guessing a search term. |
| Pareto | Prioritize reading, finding, adding and organizing | Check actual frequency during beta before reordering tabs. |
| Occam | Remove duplicated import controls and repeated drawer destinations | Keep existing collection and note shortcuts available. |
| Parkinson | Keep the submit action above the keyboard | Create a collection without an extra keyboard dismissal. |
| Uniform connectedness | Keep the activity ranges visually connected and separate from summary metrics | Changing a range affects only the adjacent chart. |
| Active user | Shared first-book guidance and inline error recovery | Start without a tour, cancel, then import. |
| Cognitive load | Show the book, progress and next action together | Check compact layouts and long titles. |
| Default effect | Respect existing reading preferences and reduced motion | Check fresh profiles, upgrades and system accessibility preferences. |
| Peak-end | Offer retry and library navigation after opening failures | Test file relocation, unsupported files and recovery in each engine. |

## Release checks

- Run `pnpm typecheck`, `pnpm test`, `pnpm build` and the Rust suite. The Windows local Rust fallback is `cargo test --manifest-path src-tauri/Cargo.toml --offline --no-default-features --lib`. Run the default-feature suite in CI.
- Build an ARM64 release with the project signing identity. Confirm signature, version upgrade and rollback procedure using a disposable profile. Keep debug APKs out of release assets.
- Check fresh install and upgrade on a physical lower-memory phone and tablet. Exercise native picker cancel, single import, duplicates, batch failure, interrupted import, offline mode and low storage. Check every advertised format plus OCR, language downloads and read aloud.
- Back up a disposable library and restore it in isolation. Compare progress, notes, bookmarks, tags, highlights, covers and search index. Backups contain the database and covers. Preserve original documents separately.
- Check TalkBack order, visible keyboard focus, large text, mixed Arabic and English, portrait and landscape, reduced motion and system back. Test resume after OS process death.
- Measure release cold and warm startup, first readable page, indexed search, scrolling frame time, memory and battery on real hardware. Compare with the proposed targets. Record device, library size, document sizes and percentile distributions. Track crash-free sessions in a consented beta.
- Review network and update behavior, user data handling, external document access, dependency risks, distribution channel permissions and privacy disclosures before publication.

## Local verification on 12 December 2026

- TypeScript, Vite production frontend build and 309 Vitest checks passed. These include the keyboard interactions in both directions, reader recovery, the failed-load state, first-book progress, picker cancellation and events arriving before native command completion.
- 92 Rust tests passed on Windows without default features. Coverage includes migration rollback, failed managed imports, a rejected incompatible backup and restoration of a disposable book with its highlight, related note and position. The suite includes mixed-script XML character references in EPUB metadata.
- A Windows in-memory debug run loaded 10,000 synthetic metadata rows in 163 ms and found a common title in 86 ms with results capped at 20. Arabic title lookup also passed. These timings exclude IPC, rendering and document content search.
- In the disposable Android API 37 emulator, a canceled picker left the empty Library unchanged. Selecting a PDF produced one library item. The small file completed before a screenshot of the in-progress state could be taken. A later install retained the disposable library data. Tested the keyboard-visible collection action, all seven Settings choices, right-to-left layout, PDF selection and highlight creation. Verified visible TalkBack focus on the filter and Sort using keyboard navigation. Speech output remains unverified.
- The emulator used x86_64 and debug signing. Under build load, the emulator displayed a System UI timeout once and a cold launch took more than two seconds. Measure release performance separately on a physical phone. Gradle warned about deprecated build options. The candidate branch uses GitHub Actions for signing without publishing a release.
- The manifest requests network and package installation permissions for supported online features and direct updates. Check the intended distribution channel before shipping. No final privacy, security or store review is claimed.
- An earlier local APK passed Android signature verification with debug signing and contained arm64-v8a and x86_64 libraries. The emulator displayed full bottom tab labels at 140% system font scale. After backgrounding on page 2 of the test PDF, force-stopping the app and launching again, Home displayed 33% progress. Continue reopened page 2.
- Home now shows a loading placeholder until the library is ready. The main frontend chunk fell from 2,685,195 bytes to about 445 KB. The entry and its static preloads total about 769 KB before compression. The reader, PDF processing, activity chart and secondary routes load on demand. These sizes measure bundled JavaScript, not elapsed startup time.
- Used separate English image-only PDFs on the isolated emulator. Standard OCR made “kingfisher” searchable on page 1. With the English enhanced model downloaded and PaddleOCR selected, “butterfly” returned page 1 of the second document. This checks indexing and retrieval. It does not establish OCR accuracy on other scripts or confirm the absence of internal fallback.
- A debug launch immediately after an emulator upgrade terminated in native code with a destroyed mutex error. The next launch succeeded. A later upgrade and three force-stopped launches did not reproduce the crash. The Continue button became visible after roughly 11–12 seconds on the debug emulator with screenshot polling. A wall-clock improvement is unproven. Recheck repeated upgrades and cold starts on ARM64 hardware before publication.

- Rechecked after the database and document dependency updates. Enhanced English OCR on a new scan made “woodpecker” searchable on page 1 after process restart. An EPUB displayed its mixed Arabic and English title, ampersand, author and chapter. At 320 dp the format badge overlapped the generated cover author, so the badge moved to the status row and the narrow resume card uses a compact horizontal layout.

## Android startup and Home layout follow-up

- Tested five force-stopped launches per build on the same API 37 x86_64 debug emulator with seven disposable documents. Timed from the Android activity launch request to the animation frame after the Home Continue button appeared in the DOM. Median time fell from 6.59 s on 79c4087 to 4.84 s after moving initial reads ahead of React mount, batching library data and removing hidden desktop UI on phones. The ranges were 6.17–11.77 s and 4.19–6.23 s. This measures interface readiness with WebView debugging attached. It excludes cover completion and is not a physical phone benchmark.
- Checked that the activity chart bundle stayed unloaded on launch and rendered after scrolling. Home and Library float Add books over the scrolling content, 16 dp above the tabs. Both lists have 88 dp of end padding so the last item can scroll clear of the button. Test both directions, large text and the expanded and compact states when changing the Home layout.

- Changing the system font size previously recreated the activity and could cause Back from a PDF to exit BookShelf. Verified on API 37 that switching between 100% and 140% text and changing display density kept the same WebView active. The Home heading resized from 35 to 49 CSS pixels, the open PDF resized to the new width and Back returned to Home.

## Security review on 12 December 2026

- Reviewed the merged release manifest, mobile capabilities, update path and document rendering. The manifest disables backup and cleartext traffic. The launcher is exported. The update provider is private and limited to its cache directory. Mobile web content has no direct filesystem capability. EPUB scripting is disabled and Markdown output is sanitized.
- The Android updater checks HTTPS redirects, download integrity, package identity, increasing version and the signing certificate before handing off to Android. Recheck the upgrade path using an older signed build and an actual signed update with a higher version code before distribution.
- After updating DOMPurify and the EPUB XML dependency, pnpm reported zero production advisories, down from 16. Updated the Rust database, ZIP, XML, JSON, URL and cookie dependencies. Buffered archive reads check actual expanded size in addition to the declared entry size.
- OSV matched eight of 706 public Cargo.lock entries across all platforms. The ARM64 Android normal dependency tree contains two of them, unmaintained ttf-parser and the build-time paste macro. Track upstream replacements. Linux also brings in glib 0.18.5 (RUSTSEC-2024-0429) and unmaintained proc-macro-error, zbus_names, zvariant and zvariant_derive. Address the desktop GTK dependency before a Linux release. Chrono also has a maintenance advisory in the lockfile.
- This is a code, configuration and dependency review. It excludes a full assessment of bundled native binaries, external services and physical device behavior. The candidate workflow verifies the APK signature, package ID, debug flag, ZIP alignment and ARM64 ELF load alignment. Signing happens in GitHub Actions. No release tag is needed for this branch.

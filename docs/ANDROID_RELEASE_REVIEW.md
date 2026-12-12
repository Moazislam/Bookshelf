# BookShelf Android release review

Target 0.6.0 working tree based on 1cf4728. The design review covers the shared UI and Android-specific interactions. These principles guide design decisions. They do not certify usability or production reliability.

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
- 91 Rust tests passed on Windows without default features. Coverage includes migration rollback, failed managed imports, a rejected incompatible backup and restoration of a disposable book with its highlight, related note and position. The Android debug build included native OCR. OCR behavior was not exercised.
- A Windows in-memory debug run loaded 10,000 synthetic metadata rows in 163 ms and found a common title in 86 ms with results capped at 20. Arabic title lookup also passed. These timings exclude IPC, rendering and document content search.
- In the disposable Android API 37 emulator, a canceled picker left the empty Library unchanged. Selecting a PDF produced one library item. The small file completed before a screenshot of the in-progress state could be taken. A later install retained the disposable library data. Tested the keyboard-visible collection action, all seven Settings choices, right-to-left layout, PDF selection and highlight creation. Verified visible TalkBack focus on the filter and Sort using keyboard navigation. Speech output remains unverified.
- The emulator used x86_64 and debug signing. Under build load, the emulator displayed a System UI timeout once and a cold launch took more than two seconds. Measure release performance separately on a physical phone. Gradle warned about deprecated build options. The updated CI YAML parsed locally. No remote release workflow was triggered.
- The manifest requests network and package installation permissions for supported online features and direct updates. Check the intended distribution channel before shipping. No final privacy, security or store review is claimed.
- The final APK passed Android signature verification with debug signing and contained arm64-v8a and x86_64 libraries. The emulator displayed full bottom tab labels at 140% system font scale. After backgrounding on page 2 of the test PDF, force-stopping the app and launching again, Home displayed 33% progress. Continue reopened page 2.
- During startup the debug build can show a transient zero count while the library loads. Check startup and the first usable screen on physical devices before release.

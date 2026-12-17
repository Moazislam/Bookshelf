# Release checks

1. Start with a clean candidate checkout. Run `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm test`, `pnpm coverage`, `pnpm lint`, `pnpm format:check`, `pnpm e2e` and `pnpm build`. In src-tauri run `cargo test --locked`, `cargo fmt --check` and `cargo clippy -- -D warnings`.
2. Compare README features, reader menus and What's New. Check package.json, tauri.conf.json, Cargo.toml and release notes against the proposed version. Run `pnpm release:check vX.Y.Z` with the actual version. Review the generated draft body against the versioned Markdown file.
3. Regenerate the four documentation images with `CAPTURE_BOOKSHELF=1 pnpm e2e`, inspect test-results and compare to the desktop app before replacing screenshots. Use the same dimensions and theme.
4. With release approval, check installer names and publisher signatures for Windows, macOS and Android. Check updater signatures and latest.json entries. Verify the Android upgrade over the previous version with the same key. No unsigned installer qualifies as publisher verified.
5. Record date, commit, OS, hardware, installer digest, startup milliseconds and result per pass. Compare median of five cold starts on the same machine and library. Run `node scripts/check-startup.mjs 100,103,105,108,110 101,104,108,112,119` with actual baseline and candidate milliseconds from the diagnostic log. The example numbers are synthetic. Investigate a regression over 20% before release.

## Candidate matrix

- Clean Windows and macOS installations. Import five books, read and highlight, search, back up, restore and reopen.
- Real Android phone. Check the 390px layout, large text, all reader tabs, PDF crop, pinch, rotation, reopening, backup and restore. Use only disposable data.
- RTL. Check mixed-script labels, highlight dates, sidebar and dialogs.
- 500 books. Test scrolling, search, range switching and totals for more than twelve collections.
- Network disabled. Read, search, annotate, translate with installed packs and check graceful update failure.
- Mixed import. Verify added, duplicate and failed rows, retry and counts.
- Restore. Use a corrupt ZIP and unwritable covers, inspect safety copy, progress and annotations. Retain original files separately.

## Replaying local evidence

Use a disposable library. The browser tests mock native IPC and can run with a blank profile. Set PLAYWRIGHT_CHANNEL to msedge for Edge. Optionally set BOOKSHELF_EN_DE to the installed en-de directory to exercise the real translation worker. The fixture only serves the three English-to-German model files. Run `pnpm e2e`.

The raster test writes ocr-batch.json below test-results. Before starting another browser run, set BOOKSHELF_OCR_BATCH to its absolute path. From src-tauri run `cargo test --locked --lib tests::browser_ocr_batch_is_searchable_on_page_three -- --ignored --exact`. This checks that the OCR chunks produce a single page-three hit in a fresh SQLite database. The CI check job also replays that batch.

For the separate native OCR engine test, set BOOKSHELF_OCR_MODELS to the installed core pack directory. Run `cargo test --locked --lib recognises_rendered_text -- --ignored --nocapture`. Check the console for skipped inference before recording success. With both inputs available, run `cargo test --locked --lib -- --include-ignored`.

For the archive parser smoke test, run `python src-tauri/fuzz/seed.py` and `cargo run --manifest-path src-tauri/fuzz/Cargo.toml --locked --example smoke` from the project root. The Linux fuzzing workflow is a separate release check.

## Android emulator replay

Use an isolated, disposable AVD. Start with a previous debug build and known test data. Disable networking in the guest. Run `pnpm tauri android build --debug --apk --target x86_64 --ci` on the host. Record the APK digest and use `adb -s SERIAL install -r APK` with a matching debug key. Stop on a key mismatch. Never uninstall over a library to work around it.

Follow the [Android evidence](ANDROID_EMULATOR_CHECKS.md) for the upgrade, backup and diagnostics checks. Use a separate backup filename each run. After finishing migrations and imports, run `node scripts/check-emulator-startup.mjs SERIAL` with the actual emulator serial. This force-stops the debug app five times. Compare series only under equivalent conditions. A debug emulator run does not establish signed upgrade compatibility or physical phone performance.

For [P8](P8_STARTUP.md), save the exact reference debug APK before rebuilding. Use a disposable AVD with the same graphics mode, CPU count, offline data and display size throughout. Let Android settle after boot and install. Record any ANR separately. After dismissing onboarding, collect five force-stopped launches for the reference, two groups of five for the candidate and another five for the reference. Exclude the first launch following each install. Keep the original baseline and compare the two adjacent pairs as well. Record all series, including failures. Stop build and test jobs during measurements. A high variance warrants a physical phone check.

For the [post-install investigation](POST_INSTALL_CHECKS.md), leave BookShelf in front on the disposable AVD. Run `node scripts/check-emulator-startup.mjs SERIAL --replace` for a component launch or use `--replace-launcher` for MAIN with the launcher category. Both modes reinstall the local universal debug APK in place. They check a fresh library paint, process continuity and foreground focus 15 seconds later. They report the APK digest, activity event names and recent exit reasons. A PACKAGE UPDATED record for the old PID is expected. Investigate any EXIT_SELF, crash or ANR for the new PID before repeating. Do not accept the activity launch status alone.

To isolate the lifecycle race, open the library on a disposable emulator and run `node scripts/check-emulator-startup.mjs SERIAL --recreate`. It deliberately replaces the current Android task, which discards unsaved UI state. Use a debug app with WebView inspection enabled. The check requires an activity destruction event, the same foreground app PID, one responsive app WebView and unchanged book IDs through native IPC. It removes its temporary ADB port mapping.

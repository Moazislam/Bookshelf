# P8 startup investigation

Local debug tests, 13 December 2026, working tree based on 2b0b20b. [Checkpoint 13](POST_INSTALL_CHECKS.md#p8-cold-starts) has the prior failures. Retained the 7426 ms reference median, 20% gate (8911.2 ms), native start clock and two animation frames. Each measured series uses five process cold starts. Exclude the in-place upgrade, migrations, dialogs, package installs and lifecycle probes from steady-state measurements.

## Reproduction and change

- Preserved checkpoint 13 APK SHA-256 f22c29258177f00ac8784e3961f034ead20c4f25099d614270642325ff3e5e10. After boot and migration on emulator-5570 it measured 8981, 9862, 9154, 11225, 5755 ms. Median 9154 ms exceeded the threshold. The last launch showed 21 janky frames in 29 via dumpsys gfxinfo. One WebView frame took 1792 ms with no long script reported. Another took 3623 ms with a 10 ms idle callback. A load stall can delay the native IPC response and the screen update.
- Graphify traced App and load_library to the settings and snapshot reads. In src/main.tsx the original Android mount could render temporary dashboard skeletons before both native results arrived. The candidate uses the existing static launch view for up to 250 ms while the two reads overlap. On timeout the shell opens even with a stuck read. src/App.tsx schedules the original double animation frame after mount and read completion, skips failed loads and guards against duplicate StrictMode effects. No database, Android lifecycle or timer threshold changes.
- Built via pnpm tauri android build --debug --apk --target x86_64 --ci. Candidate SHA-256 6c3221a2d1a0057dd979deaf80547eec83f98f1b84be4e0d64b73f9fd957f995. Both APKs contain only the x86_64 BookShelf library. Only that file, which embeds the Vite assets, differed by ZIP entry CRC. The two incremental containers measure 273468787 and 273472075 bytes. This controls for the previous packaging size discrepancy.
- Three targeted Edge tests passed with Android user agent and mocked Tauri IPC. The fast case never mounted the skeleton. Delayed IPC mounted a usable shell without a paint record, then displayed book links before reporting readiness. Failed IPC produced an alert and no paint record. Four Vitest fake-clock tests passed for immediate, 249/250 ms, desktop and preview behavior. The first coverage rerun before adding these tests missed the branch floor by 0.02 percentage points.

## Matched replay

The original disposable guest was closed between sessions. Windows reserved ports 5519 through 5618. Relaunched BookShelf_API37 read-only on emulator-5620, Android 17, WHPX, SwiftShader, two vCPUs, no snapshot, no audio, airplane mode, 780 by 1688 at 320 dpi. The emulator increased requested memory from 3072 to 4096 MiB. The original 0.3.1 database migrated from schema 4 to 5. All ordered library checks retained SHA-256 afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff and integrity_check returned ok.

System UI stopped responding during boot. Android also recorded a focus timeout for BookShelf PID 3730 on the initial checkpoint 13 upgrade. That launch eventually logged 30629 ms. Several system applications had already timed out. After dismissing the system dialog and restarting System UI inside the disposable guest, waited for it to settle and dismissed What's New. No build, coverage or browser jobs ran during measurement. Sampled /proc/pressure/io before starting groups. Each group below used node scripts/check-emulator-startup.mjs emulator-5620 --cold. The APK was installed in place and opened once before measuring on each switch. Consecutive groups for the same APK use force-stop without reinstalling.

| APK in order | Milliseconds | Median | vs 7426 ms |
|---|---|---:|---:|
| Control f22c2925 | 3699, 5133, 5315, 4914, 9264 | 5133 | Pass |
| Candidate 6c3221a2 | 8178, 7871, 5012, 4941, 4989 | 5012 | -32.5% |
| Candidate 6c3221a2 | 8561, 5027, 7823, 7330, 7628 | 7628 | +2.7% |
| Control f22c2925 | 7337, 2715, 7997, 5156, 8032 | 7337 | Pass |

**Emulator P8 gate passed twice.** The nearest groups in the two orders differ by -2.4% and +4.0% from their controls. The second candidate series was 48.6% slower than the first control. Comparing those two nonadjacent groups alone fails the same threshold. The control itself moved from 5133 to 7337 ms. Neither the application change nor emulator load alone explains all of the variation. Do not infer a consistent speedup. The final sample of the first candidate series still had 16 janky frames in 16 in Android gfxinfo. Keep a target-hardware measurement and frame profile in the release matrix.

Replay the primary comparisons with the unchanged script. Both commands returned 0.

```sh
node scripts/check-startup.mjs 5141,7649,4683,7426,7859 8178,7871,5012,4941,4989
node scripts/check-startup.mjs 5141,7649,4683,7426,7859 8561,5027,7823,7330,7628
```

## Lifecycle and UI

- On the final candidate install, node scripts/check-emulator-startup.mjs emulator-5620 --replace-launcher triggered the actual overlap. Android reported PACKAGE UPDATED for PID 8245, CLEAR_TASK, two creates at 23:36:14.910 and 23:36:15.313 and outgoing destruction at 23:36:16.349. PID 8455 recorded a 9263 ms first paint and retained focus 15 seconds later. No new BookShelf ANR appeared in the observed event buffer.
- The --recreate probe passed with the same foreground PID, a single responsive WebView and identical book IDs. A new VIEW intent for MediaStore document 24 with flags 0x10008001 opened links-sample page 6 of 6. All five documents remained. The selected data checksum was unchanged.
- After returning to Home, a WebView mutation observer on reload saw the launch element at 54 ms and book links at 327 ms with no intermediate loading skeleton. Reload and activity recreation both retained the single original 9263 ms event. This reload is a functional observation, excluded from cold timings.
- Android showed no active default network while WebView initially reported navigator.onLine true. With the WebView also set offline through Playwright, Check for updates showed the offline reason and retained the previous successful check time. Restored the WebView setting, removed the inspection forwarding and shut down the disposable guest.
- UI Laws Audit and visual inspection at 390 by 844. [Stalled read](evidence/startup/pending.png) preserves navigation and a clear loading state. [Ready dashboard](evidence/startup/ready.png) shows the Continue action and reading progress. These are Edge fixtures. The [Android screenshot](evidence/startup/android.png) from the candidate matches the existing layout and exposes the same Continue action. The floating Add books button can partially overlap the Pages read value at this scroll position. That pre-existing layout limitation remains outside the timing change.

## Local checks at checkpoint 14

- TypeScript, ESLint, Prettier, version 0.7.0 notes, the production frontend within the debug Android build, script syntax and diff whitespace checks passed. The Android build used the local toolchain and generated a debug APK only.
- pnpm coverage passed 337 tests in 51 files. Statements 28.25%, branches 22.53%, functions 21.61%, lines 30.22%. No threshold changed. The full Edge suite passed 21 of 21, including offline raster OCR and the local German pack. Vite still reported mixed dynamic and static imports. The router still warned about the hydration fallback.
- cargo fmt --check passed. With local OCR models and the new Edge batch, cargo test --locked --offline --lib -- --include-ignored passed 106 tests with zero ignored. Confirmed recognises_rendered_text, browser_ocr_batch_is_searchable_on_page_three and webview_reload_does_not_record_uptime_as_startup. Used a disposable target with debug symbols and incremental compilation disabled to save space. Removed that output and two November incremental caches. No user libraries were edited.
- The archive smoke example passed four seeds and 80 truncated variants. The standalone harness warned that section_heading was unused. Only a stopped docker-desktop WSL distribution was present. Linux sanitizer campaigns and hosted workflows were not run. Clippy, the arm64 Kotlin compile and the isolated Windows native run are earlier checkpoint evidence. The P8 implementation changed frontend startup only.
- Self-review checked the Android-only deadline, slow and rejected read behavior, the two-frame event, duplicate notifications, desktop mount and five-book consistency. Local links and all 42 unique IDs verified. SHA-256 prefixes for this working copy are 00a49da9ff8bffd1 (src/main.tsx), 4274711684f89a6c (src/App.tsx), b7f06508b45be3e7 (src/main.test.ts), 66b63cd44a700e6d (e2e/fixture.ts) and 4dfc6bdc522a2be2 (e2e/journeys.spec.ts). No physical-device, signed-build or publication claim.

## Checkpoint 15 follow-up

The [Add books retest](ADD_BOOKS_CHECKS.md) covers the repaired weekly figures, 4701 ms cold median, foreground reinstall and forced activity replacement on the 14 December debug build. The screenshots and measurements above describe checkpoint 14.

# Checkpoint 10 follow-up

13 December 2026, local tree at 2b0b20b with uncommitted checklist changes. Debug builds only. See [the first emulator pass](ANDROID_EMULATOR_CHECKS.md) for the original event, screenshots and library comparison.

## Unexpected exit

The original Android exit record said EXIT_SELF with status 0. The original process log did not identify a cause. The original events buffer was discarded with the disposable guest. A fresh run below reproduced the exit and isolated the failing sequence. An exit status alone cannot distinguish the app deliberately closing from teardown of the last window.

Graphify's MainActivity query led to the activity lifecycle and speech plugin. Checked these against the current Kotlin, frontend and locked Rust sources.

- MainActivity collects file intents before calling its superclass and onNewIntent. The speech plugin releases speech resources at destruction. The App.tsx close handler returns early on mobile.
- Generated WryActivity.onDestroy forwards to Rust. In tao 0.37.2, android/ndk_glue.rs ignores destruction for configuration changes and sends Destroyed otherwise. In tauri-runtime-wry 2.12.5, the final window's destruction requests exit. The Android event loop can exit successfully. This is a possible path, not proof of what happened to PID 7218.

## Controlled replay

BookShelf_API37, Android 17 CE2A.260420.051.A3, x86_64, WHPX, 3072 MiB, two cores, software graphics, 390 × 844 CSS pixels, airplane mode. Read-only AVD, no snapshot, no audio. The starting 0.3.1 library had five books, four positions and four highlights. The APK matched the final checkpoint 10 SHA-256 beginning f68a9cc0.

1. Started 0.3.1 with MAIN and LAUNCHER. Replaced it in place and immediately ran the component launch from checkpoint 10. Android logged killDueToPackageUpdate for PID 1793, created a new MAIN activity and delivered the extra launch to the existing task. The launch command returned success before pidof found a process. PID 3526 subsequently gained focus and recorded first paint after 19903 ms. A System UI unresponsive dialog was present during the upgrade and was dismissed with Wait. No BookShelf ANR was reported. Schema advanced from 4 to 5, integrity_check returned ok and the ordered library checksum matched the original afe771e5…e0ff. Excluded the upgrade from timings.
2. After dismissing What's New, five cold starts on the same library recorded 17424, 11879, 4457, 5140 and 2679 ms. Median 5140 ms. Compared with 5141, 7649, 4683, 7426 and 7859 ms from the previous build using check-startup.mjs. The 20% threshold passed. This is a noisy debug-emulator comparison. The guest was still settling after boot.
3. Ran the new --replace check with BookShelf in front. Android replaced PID 4526, PID 4697 reached first paint at 8592 ms and was still in front 15 seconds later. The old PID had reason PACKAGE UPDATED. There was no second process exit.

## Picker size investigation

On the checkpoint 10 APK, created a backup in Android Downloads. Both the filesystem and MediaStore reported 218160 bytes. The picker showed 0 B twice, including after closing and reopening. The previous write path opened an Android provider descriptor using tauri-plugin-fs 2.7.1, whose Kotlin bridge detaches the descriptor before Rust writes. The new Android content URI path keeps the provider stream open through the copy and close. Other paths keep their previous handling.

## Reproduction and fix

On APK d59e3ef28f6d233acb3142fd02e197810d99d8e226a1503eabae10f5300bb338 with the new export path, --replace-launcher failed before first paint. System and event logs identified this sequence on 13 December, Cairo time.

| Time | Evidence |
|---|---|
| 19:06:10.275 | Android terminated PID 4697 for the package update. |
| 19:06:16.267 | Shell started MAIN with LAUNCHER. PID 5267 hosted the new activity. |
| 19:06:23.355 | CorePackageUpdate logged package update completion. |
| 19:06:23.459 | Window manager finished the first activity with clear-task-all. System UI started the replacement with flag 0x8000. |
| 19:06:28.194 | Second activity resumed in the same PID. |
| 19:06:30.044 | First activity ran onDestroy. |
| 19:06:33.311 | PID 5267 exited, EXIT_SELF status 0. This record also contained a non-user-perceptible ANR entry of 18322 ms. |

After reopening, the new ZIP contained 218162 bytes. The same picker showed 218 kB alongside 0 B for the old ZIP. Restoring from the new file preserved the full tested checksum, integrity and manifest timestamp 1797181698028.

To separate lifecycle failure from installation and the slow launch, issued `am start -W -f 0x10008000 -n app.bookshelf.desktop/.MainActivity` with BookShelf already in front. Android created and resumed the replacement activity, destroyed the outgoing activity at 19:08:55.063 and lost PID 5476 at 19:08:55.337. EXIT_SELF status 0, no ANR. The failure therefore also occurred without a package change or ANR. The exact original PID 7218 sequence cannot be reconstructed.

MainActivity now passes the outgoing Wry activity ID only to a matching live task being replaced by CLEAR_TASK. The older activity follows the recreation path for native teardown. Ordinary destruction still reaches the default runtime behavior. The fix depends on the generated WryActivity recreation key and the Tao/Wry treatment of isChangingConfigurations. Recheck these when upgrading either dependency.

Intermediate APK ebc78854e8ee17ee10367fffc4da3d6f0bc7daaa57744139943b5304b7414117 passed the launcher reinstall. The forced replacement retained PID 5956, focus, five books and the original checksum. The old WebView target remained visible to debugging with unresponsive IPC. Added explicit disposal of that outgoing view after handoff and a --recreate test checking one working view and unchanged document IDs.

## Final APK

SHA-256 `f22c29258177f00ac8784e3961f034ead20c4f25099d614270642325ff3e5e10`, x86_64 library only. Built from the working tree with `pnpm tauri android build --debug --apk --target x86_64 --ci`. The intermediate Kotlin-only experiment used the previous compiled native library. This final build includes the Rust and frontend builds. The offline arm64 debug Kotlin compile also passed. No physical phone or signed artifact was used.

- The launcher reinstall replaced PID 5956 with 6373. The latter logged 11084 ms and stayed in front 15 seconds after first paint. Only one activity was created in this particular install.
- Ran `node scripts/check-emulator-startup.mjs emulator-5570 --recreate`. Android logged clear-task-all at 19:16:39.128 and destruction at 19:16:42.962. PID 6373 retained focus with one responsive WebView. A native list_documents call returned the same book IDs.
- To exercise the earlier timing, force-stopped the debug app, issued MAIN with LAUNCHER without waiting for completion, then after 1.7 seconds issued `am start -W -f 0x10008000 -n app.bookshelf.desktop/.MainActivity`. Android logged clear-task-all at 19:17:21.563. PID 6670 reported two creates, at 19:17:21.789 and 19:17:22.286, and the old destroy at 19:17:23.519. It reached first paint at 17128 ms under concurrent build load. The one live WebView displayed all five books. SQLite integrity passed and the five-book checksum matched the pre-upgrade comparison. The unpatched process had died on this sequence.
- The same process retained five visible book targets at 844 by 390 with guest font scale 1.25 and on returning to 390 by 844. This used explicit emulator display sizes. The rotation lock alone did not rotate the overridden WebView. Check physical rotation on a phone. Android Save diagnostic file returned to the same foreground PID with version.txt and bookshelf.log in the ZIP.
- Opened the existing links-sample PDF via an Android VIEW intent with a MediaStore URI, read grant and flags 0x10008001. Android logged clear-task-all at 19:25:14.078, creation at 19:25:14.250 and outgoing destruction at 19:25:15.179. PID 8596 retained one WebView, showed links-sample at page 6 of 6 and returned five documents through native IPC. SQLite integrity passed. The selected checksum still matched the pre-upgrade value. This was a shell-issued explicit intent on the disposable emulator.
- The tests cover a specific overlapping-activity failure. They cannot rule out other causes of an exit. Keep physical upgrade, view recreation, external file intents, and installer signing in the release matrix.

## P8 cold starts

**Checkpoint 13 result.** See [checkpoint 14](P8_STARTUP.md) for the subsequent fix and retest. Both final APK series exceeded the 20% limit for the five-book library. Measured in milliseconds on the same offline AVD configuration. The upgrade, foreground replacement and overlapping launches are excluded.

| Debug APK and conditions | Five cold starts in order | Median | Change from baseline |
|---|---|---:|---:|
| Earlier baseline from checkpoint 10 | 5141, 7649, 4683, 7426, 7859 | 7426 | Reference |
| f68a9cc0 before the new fixes | 17424, 11879, 4457, 5140, 2679 | 5140 | Passed with high variance |
| f22c2925 with process and focus checks | 13303, 14725, 9577, 12619, 11492 | 12619 | +69.9% |
| f22c2925 with the original lighter polling | 12076, 6003, 13039, 7133, 11393 | 11393 | +53.4% |

Ran `node scripts/check-emulator-startup.mjs emulator-5570 --cold`. All five launches recorded distinct events and retained foreground focus. Removing the additional process and focus probes for a second series did not bring the median within tolerance. Both comparisons below returned exit code 1.

```sh
node scripts/check-startup.mjs 5141,7649,4683,7426,7859 13303,14725,9577,12619,11492
node scripts/check-startup.mjs 5141,7649,4683,7426,7859 12076,6003,13039,7133,11393
```

PID 8596 recorded 48, 100 and 196 skipped frames. The WebView measured first contentful paint at 384 ms and loadEventEnd at 556 ms after navigation began. The 11393 ms BookShelf event measured from Rust startup through initial library loading, two animation frames and the return to native code. WebView content may include a placeholder. The two clocks and milestones differ. Warm concurrent get_settings and load_library calls took 7, 6 and 6 ms. These observations cannot identify the slow cold-start stage.

The final incremental APK was 273468787 bytes compared with 148953247 bytes previously. Its compressed entries totaled about 149 MB, with a large gap before libonnxruntime.so. The packaging difference and emulator load are possible confounders. There is no evidence yet attributing the slowdown to a particular change. The reference APK was no longer available for an interleaved comparison. Repeat with freshly packaged reference and candidate builds on an idle host and identical data. Profile frame scheduling and native IPC, then confirm timing on target hardware before clearing P8.

## Isolated Windows run

Native Windows 11 debug executable SHA-256 9CEEFBE8B12673E3077BCF7AEE15C1E70B264B1AE8A81C38BC825F9141688F5D. Built an ignored scratch copy from the app sources and Cargo.lock with the existing production frontend, tauri/custom-protocol, rlib only, a distinct executable name and app identifier app.bookshelf.localcheck. The updater endpoint pointed at loopback. The initial standard debug build exhausted disk space while building extra libraries. Only regenerable Cargo artifacts were removed. No installer or publisher verification was performed.

- F1 and U8. WebView2 started with zero documents at 1360 by 860 CSS pixels. Opening The Night Library displayed the [seeded highlight](evidence/windows/sample.png) in 4265 ms after the automated click. Welcome stayed dismissed after reload. This does not measure a human onboarding session.
- F4 and U11. Sent the Tauri drag-drop event with a synthetic file and a folder into the native app. Both selections were copied into the isolated library. This exercises the drop handler and real importer but bypasses the Explorer drag gesture. Long Windows path prefixes initially hid both filenames. The revised [Edge capture](evidence/windows/mixed-import-edge.png) shows wrapping paths and the copy option. The regression checks both full paths, labelled removal controls and the submitted paths.
- D2 and F2. Via native IPC created a highlight, linked note, bookmark, reading position and cover. Saved a 33982-byte backup with three books. Imported two more and set the fifth position to c5 at 70%. Invalid ZIP preview failed without replacement. Held the test cover open read-only, previewed three over five and restored using the returned database hash. Exactly one failed cover was reported. SQLite read-only integrity checks passed on both databases. Safety copy retained five books and the fifth position. Live library retained three, including Harbor at c7 and 37.5%, its beacon highlight, linked note and bookmark.
- Renamed only the synthetic managed Harbor copy. Reimporting its original file relinked the same ID without duplicating the book. After closing and reopening the executable, all four annotation and position checks still passed. A scoped search for beacon found one text result and one highlight.
- U10. Tab focused Skip to books, Enter reached Open Orchard. The WebView2 accessibility tree exposed the skip, add and three book buttons with names. A spoken screen-reader walkthrough remains open.

## Local gate rerun

- Production frontend build, ESLint, Prettier, Rust formatting, Clippy with warnings denied and git diff whitespace checks passed. Vite reported mixed static and dynamic imports. Gradle reported existing deprecations.
- 333 frontend tests in 50 files passed with coverage enabled. Statement, branch, function and line percentages were 28.17, 22.44, 21.55 and 30.14. All four floors passed. Branch coverage sits exactly at its floor.
- All 18 Edge journeys passed, including the local translation pack, mixed paths and offline raster OCR. All 106 Rust library tests passed with both OCR inputs supplied and no ignored tests.
- The only WSL distribution was a stopped docker-desktop instance. No Docker daemon was available. The scheduled Linux fuzz runs remain unverified. The earlier archive smoke run did not use sanitizer instrumentation.
- Testing used a disposable Android session and an isolated Windows app identity. The Windows test profile contains synthetic data. Its debug process was closed. Removed the temporary WebView port mapping and shut down the read-only AVD. No release build, remote modification, push or publication was performed.

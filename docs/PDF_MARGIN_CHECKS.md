# Checkpoint 17 · PDF margins

15 December 2026 on Windows 11, working tree based on `2b0b20b`. This follows the [two-page check at checkpoint 16](READER_CHECKS.md). [E1 in the tracker](RELEASE_TRACKER.md) covers the same per-book setting.

## Reproduction

The checkpoint 16 detector measured the canvases in the reader. In single-page mode that could mean just one page. In continuous mode the reader also removes distant pages to limit memory. On Android, Far17 had only page 1 mounted. Detect margins saved **18%**. On page 24, the black rectangle reached both cut edges. The source has 6% white space per side on that page, so the reader cut away 12% of the original width on each side.

## Change

Detect margins now opens a private PDF.js document on demand. It renders one page at a time into a reusable 400 by 500 canvas, measures both sides and retains the smallest usable margin. It leaves a two-percentage-point gutter, skips blank pages, caps the result at 20% per side and stops early at zero. An all-blank document gives zero. Each page is cleaned up independently of the visible reader.

Cancel, a manual change and leaving the controls stop the scan. File read or render errors discard the partial result. The reader checks the PDF identity and the current library record before applying the result. Existing settings, including manual trims, stay in place until the reader chooses a new value or runs detection again. No schema change is needed.

The measurement is a raster estimate. Fine or pale marks can be missed. Detection does a second local read and PDF.js can reserve memory proportional to the PDF size even with range requests. Test representative large scans on a low-memory phone. Use the slider to restore the full page at zero.

## Android setup

Used the disposable read-only BookShelf_API37 emulator with snapshots disabled, Android 17 x86_64, software graphics and airplane mode. Android reported no active default network. The guest used 780 by 1688 pixels at density 320. The system UI, launcher and background services reported boot timeouts during the cold native build. Waited for System UI and dismissed the unresponsive launcher. These runs do not measure P8 or a foreground replacement.

Installed the [checkpoint 16 debug APK](READER_CHECKS.md) over 0.3.1 with the app stopped. SQLite integrity passed before and after. The selected field checksum for five documents, four highlights, four positions, zero bookmarks and zero notes remained `afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff`.

Pushed four synthetic PDFs to the guest, checked their SHA-256 digests and used native `import_paths` with copying enabled. Each page is 400 by 500 units. Far17 has a centred 240-unit black rectangle on the first 23 pages and a 352-unit rectangle on page 24. Long17 ends with a 320-unit rectangle on page 450. Edge17 has full-width ink on page 25. Raster17 is a 9,605,427-byte PDF with 12 uncompressed 800 by 1000 grayscale images. It exceeds the 6 MiB range transport threshold and narrows from 20% white space to 6% on the last page.

## Offline results

Built with `pnpm tauri android build --debug --apk --target x86_64 --ci`. Installed the debug APK with SHA-256 `205f2302eb98b59d1e42b59e2ed309848c6d2e5097f42ef5e84bbda9237914fe`. It contained only the x86_64 BookShelf native library. SHA-256 of both `index-DlDVlxdF.js` and `Reader-B9_yUAM2.js` served by the installed WebView matched the local build. SQLite integrity passed. The selected checksum across nine books, four highlights and five reading positions was `ac0530d589f98db2ff6c8dd016b6dd90bc2f749d9e3144696d433ac43209efe0` before and after the upgrade.

Used Playwright over the emulator's debug WebView to operate Display settings, observe the progress indicator and inspect mounted page numbers. Read saved trims through native `get_settings`. Captures below are Android screenshots. In each scan the reader had only page 1 mounted at the start and finish.

| Book | Result | Evidence |
| --- | --- | --- |
| Far17 | Upgrade retained 18%. Detect margins progressed from 0 to 24, saved 4% and stayed on page 1. | [Old setting](evidence/margins17/before.png) and [new setting](evidence/margins17/after.png) |
| Far17, page 24 | Manually visited after detection. At y=800 the white page occupied x=47 through 730 in both screenshots. The dark rectangle went from x=47 through 730 to x=62 through 716. That leaves 15 and 14 pixels of visible clearance. | [Clipped](evidence/margins17/clipped.png) and [clear](evidence/margins17/clear.png) |
| Raster17 | Scanned 12 of 12 and saved 4% over the range transport. | [Image-only PDF](evidence/margins17/raster.png) |
| Edge17 | Changed a manual 10% to zero when page 25 had no safe margin. | [Zero trim](evidence/margins17/edge.png) |
| Long17 | Cancel stopped at 54 of 450. The saved 11% remained. Retry reported every page through 450 and saved 8%. | [Initial RTL progress](evidence/margins17/progress.png) and [cancellation](evidence/margins17/cancel.png) |

## UI Laws Audit

Checked visibility of progress, target size, error recovery, reading direction and retention of user choices. At 390 by 844 CSS pixels the default Detect margins button measured 116 by 44. With RTL and 125% text, Cancel measured 81 by 55 with a 10-pixel gap from progress. Document width stayed at 390. The first RTL capture showed the full stop at the start of the final help line. Applied automatic direction to the help paragraph, matching the status and progress text. The surrounding controls retain their RTL layout.

## Final Android retest

The only further app change was the direction of the English help text. Rebuilt and installed the x86_64 debug APK, SHA-256 `1344caa03ee0ae872e2688df2d27788e66141e9368c13630ad66c53ea2e07687`. Both `index-Ct9llUjL.js` and `Reader-Doxss4p-.js` fetched inside the installed app matched the SHA-256 digests of the build files. The nine-book checksum with eight positions remained `f733f5b9b08eb66459f96fa59f25a405b95a74ccd8a035344661dcb66977bf1f` across the install.

- [Corrected RTL layout](evidence/margins17/fixed-rtl.png) shows the English sentence ending correctly at 125%. The WebView reported RTL for the layout and LTR for the paragraph. Cancel at 35 of 450 retained 8%.
- Repeated Far17 at 18% from page 1. [The result was 4%](evidence/margins17/rtl-trim.png) after 24 pages with only page 1 mounted. [Reopening after a force-stop](evidence/margins17/cold.png) showed page 1 and 4%. Native settings retained Far17 4%, Long17 8%, Raster17 4% and Edge17 0%.
- Before and after force-stop and after reopening, SQLite reported integrity OK, nine books, four highlights and eight positions. The selected checksum was `c9267958f147bece1ec0a4fc301d92bb82dca47e186bdb2c2836656ffe9390a6`. Excluding the four synthetic books and their positions reproduced the original five-book checksum. The checksum covers document IDs, hashes and progress, position locators and progress, highlight IDs, document IDs, locators, text and anchors, and note IDs and bodies. It excludes settings, which were checked separately.
- The available Android event log had no BookShelf crash or ANR. This was an offline debug emulator check. No physical phone or signed release was tested.

## Local checks

- `pnpm coverage --maxWorkers=2` passed 359 tests in 54 files. V8 coverage was 29.48% statements, 23.48% branches, 22.48% functions and 31.56% lines. The tests include aborting pending reads, ignoring late results, a failed render, all-blank pages, manual edits and a library relink. The first type check found an incomplete mock. Using Vitest's partial mock type fixed it.
- `pnpm e2e` in Edge with mocked IPC passed all 32 journeys. The 24-page case checked keyboard activation, selection, position, the absence of page 24 from the reader DOM, persisted trim and English help direction in RTL. Another journey stalled the scan request, canceled it, returned HTTP 503 on retry, then succeeded. The previous manual setting survived both interruptions. The suite also covered single and double columns at phone width. React Router logged its existing hydration fallback warning.
- `cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored --nocapture` passed 106 tests with zero ignored. Both the installed native model and the browser batch replay ran. The two full Edge runs produced the same OCR batch SHA-256, `a49f8d3654a45e69bdf33490381a279f938cd460f7ab27ea80b5732eb49ab9f8`.
- TypeScript, lint, Prettier, release-note validation for v0.7.0, rustfmt, offline Clippy with warnings denied, diff whitespace check and the Android debug build passed. Vite retained the existing mixed static and dynamic import warnings.

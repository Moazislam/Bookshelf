# Integrated reader and import checks

## Checkpoint 25 · Integrated frontend

16 December 2026. Windows, branch `codex/android-release-candidate`, working tree based on `2b0b20b`. Continue from the [42-item tracker](RELEASE_TRACKER.md). [Checkpoint 24](RECOVERY_CHECKS.md#p8-on-the-combined-build) failed P8. Keep that failure separate from later measurements.

### Earlier integration and handoff

- The first Edge pass went 45/45. The 1024 by 768 reader used 15% side trim and a zoomed page. Back returned to page 1 at 80 px and Forward to page 3 at 240 px. Changing the trim to 10% at fixed zoom kept the same full-page point centered. The queue retained the position of a hidden completed book after a visible reorder. The first three automatic OCR tests failed because the PDF mock lacked parsePdfDate. Correcting that fixture led to 5/5 focused OCR tests and 379/379 frontend tests. No failures in PdfEngine.tsx, margins.ts, ReadingQueue.tsx or queueOrder.ts.
- During a subsequent browser pass the import recovery test measured the desktop Add books action at y=52 immediately after resizing to phone width. The captured phone layout already showed the floating action at the bottom. The test now waits for mobile navigation and the original 56 px action, then checks end clearance while the layout settles. No change to the floating control or 88 px bottom clearance.
- Claude's handoff covered OCR pack removal and selection, wake lock cleanup, comment persistence, duplicate highlight taps, saving and deleting documents, reader search and notifications, collection labels, Turkish search offsets, EPUB flow and position restoration, and touch paging. The handoff reported 387 frontend and 45 Edge passes. The paged EPUB change targets left-to-right reflowable books. Vertical and right-to-left layouts retain their previous behavior. Statistics intentionally lists only collections with reading time.
- Local coverage rerun passed 387 tests across 60 files. Statements 30.25%, branches 24.37%, functions 23.37%, lines 32.35%. Automatic OCR tested removal of the sole selected optional pack, a selection with installed and removed packs, and an empty selection with no optional packs. The tests invoke the import queue with mocked PDF, storage and OCR worker boundaries. English is bundled. A separate sparse scan in Edge exercises actual offline OCR.
- The pre-shadow EPUB engine matched the handoff SHA-256 prefix 628decd385e0. The first bundle predated the page-edge shadow. Use a rebuilt APK for shadow verification. The earlier debug APK dd4d4ecc was retained for control measurements when the previous test scratch folder was no longer available.

## Checkpoint 26 · A second page turn during EPUB restoration

A new browser test uses an in-memory EPUB with two chapters, saves its position through simulated IPC and reloads the reader at 390 by 844. It checks the opened column and the first page turns. A separate touch test watches a page move with the finger, the shadow appear and clear, and exactly one page turn on release.

Two focused checks passed before the full run exposed an intermittent failure in **returning to a saved position opens the same page**. After reopening page four, one Left press landed on page two. That run passed 46 other tests, including PDF history and centering, all four small-screen Add books checks, import retry, queue order and actual offline OCR. A second failure concerned a temporary test file removed mid-run. That test was outside the persistent suite.

The [instrumented reproduction](evidence/integrated25/restore-trace.txt) caught a transient jump even though that run's key press came after recovery. At 3,532 ms the overlay had closed on page four at x=1074. At 3,615 ms the reader displayed the stored chapter location again, landing at x=716. At 3,704 ms it corrected back to x=1074. Each column was 358 px wide. A reader turning back in the intervening window cancelled the correction and turned from page three.

The chapter hook styles the opening content. EpubEngine now skips the redundant display when readiness changes with the very same styling. Changes in typography can still repaginate the chapter. The stronger test passed three consecutive times with immediate Left and Right and both saved positions checked. Edge logged a ResizeObserver notification during the investigation. This evidence is limited to the browser. Source SHA-256 prefixes were `58972dbc846b` for EpubEngine.tsx, `0b9ac218a46d` for epub-position.spec.ts and `f2605fbdeadc` for epubSlide.ts.

### Android inputs and upgrade

The original Playwright output directory was later cleaned by another test run. Subsequent working files are isolated under the Git-ignored BookShelf-verification.local/run25 directory. The first rebuilt pre-shadow APK replaced the unavailable dd4d4ecc as the comparison build. The intermediate shadow APK 56aaf365 was superseded before verification. Use the exact digests below.

- Control 2dfc3930170113b0ec6dafda4052ae52c148a95bda564dae5bacfec3f79d8306 includes the earlier EPUB paging implementation.
- Candidate 32f7604fee771ce52d5e95a22ac4c68afb924ae3789dcecc6081737583fd9cb7 includes the revised EPUB restore, fixed-zoom PDF change and full-height shadow. Built with `pnpm tauri android build --debug --apk --target x86_64 --ci`. A 259-file snapshot of TS, TSX, CSS, Rust and the export plugin matched across the candidate build.
- The read-only API 37 emulator-5620 started from 0.3.1, 780 by 1688 at density 320. Android services including System UI and Phone reported timeouts during guest startup. Selected Wait in the System UI dialog. Airplane mode was on and Android reported no default network before installing the comparison build.
- Upgrading to the control retained the five-book digest `afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff` across schema 4 to 5 with four positions, four highlights and no notes or bookmarks. Android's launch command timed out after 16,112 ms. PID 4529 painted at 35,449 ms and responded to the release-notes dismissal. The browser and build activity during setup, high guest I/O pressure and migration make that start unsuitable for a steady-state median. This was a visible delay. No BookShelf crash or ANR was present in the event log check.

## Checkpoint 27 · Five-book startup and PDF history

### P8

The [timing log and comparison results](evidence/integrated25/startup.txt) use the original `scripts/check-emulator-startup.mjs` and `scripts/check-startup.mjs`. The unchanged gate compares the median of five force-stopped starts to 7426 ms and fails above 8911.2 ms. Browsers and builds ended before measurement. All series started with guest I/O pressure below 5% on the ten-second measure. Package installation and first migration launches are logged separately above.

| Debug build | Median | Versus original | Versus control |
|---|---:|---:|---:|
| 2dfc3930 control | 8106 ms | +9.2% | |
| 32f7604f first | 5651 ms | -23.9% | -30.3% |
| 32f7604f repeat | 8513 ms | +14.6% | +5.0% |

All 15 measured launches kept the foreground window. No new BookShelf timeout or crash was found in the event checks. Integrity and selected digest matched before and after each series. Both candidate groups passed the gate. Their medians differ by 2862 ms, so these tests establish no consistent speedup or cause for the earlier regression. The [previous failed median](RECOVERY_CHECKS.md#p8-on-the-combined-build), the slow post-install launch above and the earlier input timeout remain relevant for physical testing.

### Android PDF checks

On API 37 x86_64, candidate 32f7604f, the installed index and reader bundles matched local SHA-256 prefixes 64b2d873a93f and d0616b23e458. Imported a synthetic four-page ruler through native IPC and used the WebView reader controls. Screenshots came from the emulator. [Measurements](evidence/integrated25/positions.jsonl) are in CSS pixels.

- With 15% side trim, zoomed to a 933.328 px full page. Panned [page one](evidence/integrated25/one.png) to x=80, jumped to [page three](evidence/integrated25/three.png) and panned to x=240. [Back](evidence/integrated25/back.png) restored page one at 80. [Forward](evidence/integrated25/forward.png) restored page three at 240. The P1 and P3 labels and numbered rulers agree with the measurements.
- Separately, [changed trim to 10%](evidence/integrated25/fixed.png) on page three at fixed zoom. The scroll offset increased to 286.5 px while the full-page left edge moved from -356 to -355.828 px. The same point stayed centered to within 0.2 px. This run predates any change to revealing search matches in trimmed margins.

## Checkpoint 28 · EPUB swipes and cold reopen

Used the offline Android 17 API 37 x86_64 emulator, candidate 32f7604f. The synthetic two-chapter Ferry Log EPUB is reflowable, left-to-right and paginated. Slide motion was enabled. Used WebView touch input through the debug connection and a separate Android input swipe. The [measured offsets, shadow opacity and visible entry numbers](evidence/integrated25/epub.jsonl) accompany the screenshots. All page numbers below are chapter-relative columns, starting at one.

- The 358 px page followed a [130 px left drag](evidence/integrated25/left-drag.png) and [130 px right drag](evidence/integrated25/right-drag.png). The moving edge had a full-height gradient at opacity 1 in both directions. On release the transform and shadow cleared and the chapter moved exactly one column. A [slow 35 px drag](evidence/integrated25/cancel.png) returned to the second column at x=358.
- On [page four](evidence/integrated25/fourth.png), the saved locator was `epubcfi(/6/2!/4/24/1:0)`. After force-stop, process 7818 was replaced by 8249. SQLite integrity passed and the same seven books, four highlights, six positions and selected digest 51df8af7448cc9f0f0694e7d447e6e81070601716dd62c46f62f807bb93d081b remained. The locator and one-third progress matched. [Reopening the book](evidence/integrated25/restored.png) returned to x=1074 with Entries 11 through 14. Left went to [page three](evidence/integrated25/previous.png) at x=716. Right returned to x=1074. The browser test additionally exercises immediate navigation at readiness.
- From page five, swiping left opened the [next chapter](evidence/integrated25/newchapter.png) at x=0. Swiping right returned to the [last page of the prior chapter](evidence/integrated25/oldchapter.png) at x=1432. Both changes cleared the shadow. [Android input swipe](evidence/integrated25/native.png) from (166,852) to (500,852) over 350 ms went back to page four and restored the same locator.
- These checks cover function and captured visual states. Physical gesture feel, frame pacing, vertical text and right-to-left books remain unverified. No physical phone was used.

## Checkpoint 29 · Recovery and tag checks

### Locate a missing file

Canceling the system file picker returns null and was already handled. A rejected picker promise escaped the action before it could tell the reader what happened. The recovery action now catches that rejection, reports the error and leaves the missing book alone. The two focused tests in src/features/documents/actions.test.ts use mocked dialog results. Cancellation passed before and after. The rejected-open test failed before the fix and passed afterward. Both assert that no relink write occurred.

### Document menu tags

Graphify located DocumentMenu and the library refresh path. In the phone sheet, two taps before a completed write could save Travel alone instead of Fiction and Travel. The native API replaces the tag list. The menu now processes taps in order and retrieves the committed tags for each write. It refreshes documents and tags instead of writing the visible document back over a pending collection removal. This uses the current API without changing stored data formats.

The original overlapping-tap test failed. The corrected code passed three focused tests with a simulated API, covering rapid selection, a rejected write followed by a successful write and a failed refresh after a committed write. Scoped lint and formatting passed. The tests exercise the menu and writes. They do not simulate two independent devices editing the same library.

### Original reproduction

Earlier APK 32f7604f recorded a hidden Needle match in a 15% margin. Its text extended from x=-42.47 to -14.43 while the clipped area started at 23.5. Checkpoint 31 records the same case after the correction.

## Checkpoint 30 · Combined frontend and PDF handoff

On 16 December, the primary frontend run passed 392 tests in 62 files with two workers. V8 measured 30.63% statements, 24.62% branches, 24.10% functions and 32.75% lines. All four floors passed. No failures involved PdfEngine.tsx, margins.ts, ReadingQueue.tsx or queueOrder.ts. The source comparison before and after the run found just a test fixture change. DocumentMenu.test.tsx now supplies a complete typed document after a separate typecheck flagged its partial cast. Production files were unchanged during the run.

The PDF handoff matched the SHA-256 prefixes c75aba8fc0b1 (PdfEngine.tsx), 91ebd21c24ab (PdfPage.tsx), dfeb9a544748 (usePdfFindHighlights.ts) and f78f723e471e (pdf-margin-find.spec.ts). The change temporarily shows both margins when a positioned match crosses a trimmed edge. It uses the active match and leaves the stored percentage alone. Claude reported the two focused Edge cases at 390 and 1440 pixels passing twice and failing without the correction. Separate emulator evidence follows in the next checkpoint.

## Checkpoint 31 · Android search and rapid tags

16 December, BookShelf_API37, Android 17 x86_64, airplane mode, disposable guest. The local debug APK SHA-256 was 22f061dc2832fde1b10b717a98c3dc64c86ab1aa77a01ac017efd351862d3cd0. The WebView served the exact index and Reader files built locally (SHA-256 prefixes b905a0c8f06e and e50f5cc8d09b). This bundle predates subsequent RTL keyboard, swipe, dialog focus and reflow changes.

- Upgraded in place. SQLite integrity returned ok. Eight documents, four highlights and seven positions retained the same selected digest b24f8b182f7dcf9eefb035153305d32d10da67ca9f0de63050af9ebbddfa440b before installation, after launch and after the checks below. No BookShelf crash or ANR appeared in the guest event log. The single upgrade launch measured 10,743 ms during Rust compilation. Skipped frames appeared in logcat. This was outside the matched five-launch P8 runs.
- Used the native WebView and Android screenshots with a synthetic four-page PDF (SHA-256 3c80302fd9c83592e7ee75f9c763beec6e2ead677adfadf16fb6886c2bca91ca). In the [previous build](evidence/integrated25/hidden.png) search reported 1 of 2 but clipped the entire first match. After upgrading, the [first match](evidence/integrated25/revealed.png) appeared at x=28.63, width 19.62 on a 342 px full page. The [second match](evidence/integrated25/normal.png) appeared at x=163.72, width 56.07 with the 488.57 px page cropped to 342 px. [Previous](evidence/integrated25/again.png) restored the same visible margin match. [Closing search](evidence/integrated25/trimmed.png) removed the highlight and reapplied clipping. SQLite still held 15% trim for this book.
- On Ferry Log, dispatched two tag button clicks 0.4 ms apart through the emulator WebView. The [phone sheet](evidence/integrated25/tagged.png) showed two separate check marks. Both buttons reported pressed and exactly one native document contained both IDs. Repeating both clicks cleared the two selections and neither ID remained attached. These were programmatic button events. No physical finger timing was measured.
- Visual review confirmed that the active match cleared the search toolbar and both checked rows remained readable. At fit width the synthetic margin word is only 7 CSS pixels high. Visibility does not guarantee comfortable reading without zooming.

### Native suite

The first clean Windows compilation stopped in aws-lc-sys with MSVC C1056 while updating two object timestamps. No tests had run. Retrying from cache with two jobs passed all 110 Rust library tests, zero ignored, including recognition with the installed OCR pack and ingestion of the offline raster batch with SHA-256 a49f8d3654a45e69bdf33490381a279f938cd460f7ab27ea80b5732eb49ab9f8. Ran cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored. No compiler flags in the project or application dependencies changed.

## Checkpoint 32 · Text reflow and reader controls

### Baseline on APK 22f061dc

Imported a plain text file and a synthetic Word document with the same 100 numbered paragraphs in the offline Android app. Used the same 714 CSS pixel reading viewport for both. Set Entry 048 at 5 px below the top. Opened Display settings and changed this book's font size from 100% to 140%. Measured the first visible entry in the real text layer and captured the Android screen after the panel closed.

| Format | Before | After | Result |
|---|---|---|---|
| TXT | [Entry 048](evidence/integrated25/txtBefore100.png) | [Entry 025](evidence/integrated25/txtBefore140.png) at 12 px | Failed. Scroll stayed at 7,031 px while content height grew from 14,930 to 29,175 px. |
| DOCX | [Entry 048](evidence/integrated25/docBefore100.png) | [Entry 057](evidence/integrated25/docBefore140.png) at 39 px | Failed. The preceding paragraph was partly visible. Progress still showed 63% as the scroll position moved from 1,288 to 3,135.5 px. |

The 100% settings were restored before upgrading. The offline library then had ten books, four highlights and nine positions. SQLite integrity returned ok. Selected content digest f33b90988a5dcb8c88b14691b17b18b05732a6a43e5b5a666627889ba1f0a22b.

### Recheck on APK 874db0f9

The x86_64 debug APK SHA-256 was 874db0f9d5ab0d5704b6ee147b698c433e38877ba373f673264b4a9491691b73. The installed index and Reader assets matched local SHA-256 prefixes de0068a2380c and 14aeed296c70. All 13 reader and focus files matched Claude's handoff, including TextEngine.tsx 84bdf56f9a11, DocxEngine.tsx 1170fa988bb5 and domText.ts 4d9b56bf8384. The corrected engines track the visible text during reflow. The offset helper resolves character boundaries between text nodes.

| Format | At 100% | At 140% | Scroll position |
|---|---|---|---|
| TXT | [Entry 048 at 5 px](evidence/integrated25/txtAfter100.png) | [Entry 048 at 5 px](evidence/integrated25/txtAfter140.png) | 7,031 to 13,732.5 px |
| DOCX | [Entry 048 at 5 px](evidence/integrated25/docAfter100.png) | [Entry 048 at 5 px](evidence/integrated25/docAfter140.png) | 1,288 to 2,666 px |

The visible passage stayed in place. The displayed proportions changed with the new layout, from 49% to 48% for TXT and 63% to 54% for DOCX. Both font settings were returned to 100%. These checks do not cover every font, a complex Word layout or physical rotation.

### Arabic paging and keyboard focus

- A synthetic EPUB used Arabic text and right-to-left page progression. Its temporary source was missing after the upgrade. The direct import returned a missing-file error. Restaging that file and importing it again succeeded. This was a test setup correction, not an Activity Retry test.
- In the native WebView the [first page](evidence/integrated25/rtlFirst.png) showed paragraphs 01 to 05 at x=0. [Left Arrow](evidence/integrated25/rtlLeftKey.png) advanced to x=-358 and Right Arrow returned to zero. The keys were sent over the WebView automation connection. The keyboard behavior follows the book direction.
- Android input at 780 by 1688 advanced to x=-358 with a [right swipe](evidence/integrated25/rtlSwipeClean.png) from (166,852) to (500,852). A [left-edge tap](evidence/integrated25/rtlTapClean.png) at (87,821) advanced to x=-716, showing paragraphs 11 through 16. A right-edge tap at (693,821) went back to -358 and a [left swipe](evidence/integrated25/rtlBackSwipeClean.png) returned to zero. The same sequence passed again after WebView reload. No left-to-right shadow appeared. A transient page counter can cover some text while visible.
- Escape after Edit details returned focus to the Open Ferry Log button once the sheet was gone. After removing the synthetic Arabic EPUB, the first library book received focus. All ten previous IDs matched. Integrity, counts and the selected digest above matched before installation, after upgrade and at the end. No BookShelf crash or ANR appeared in the event log. The debug forwarding port was removed and the disposable guest closed.
- This ten-book post-install first paint was 17,205 ms. The current window remained focused. This is an individual observation and uses a different library from the five-book P8 gate.

## Checkpoint 33 · Combined verification

The [local results and test names](evidence/integrated25/verification.txt) record the integrated checks after the final reader handoff. The manifest covered 266 TypeScript, TSX, CSS and Rust files under src, e2e and src-tauri/src plus DisplayNamePlugin.kt. All hashes matched before the final debug build and after the browser suite. This is a source comparison, not a signed build manifest.

- Frontend coverage passed 408 tests in 65 files. Statements 32.86%, branches 26.59%, functions 26.08% and lines 34.99%. TypeScript, ESLint, Prettier, release-note validation for v0.7.0, Rust formatting and diff whitespace checks passed. The Android build ran tsc and Vite on the final inputs.
- The final native library run passed 110 tests including the two OCR checks. The subsequent full Edge run generated the same page-three raster OCR batch by SHA-256. No native source changed between those checks.
- Edge with mocked Tauri IPC passed all 49 cases in 2.9 minutes with one worker. No frontend or Edge failures involved PdfEngine.tsx, margins.ts, ReadingQueue.tsx or queueOrder.ts. The browser checked the hidden search result at both 1440 and 390 pixels, horizontal history and centering, unmounted pages, cropped highlights, queue persistence, offline translation and backup opt-out.

### Earlier Edge failure on this snapshot

The first full run passed 48 of 49. **Returning to a saved position opens the same page** failed at e2e/epub-position.spec.ts line 100 before the first turn. The initial heading The Glass Tide did not appear in ten seconds. The 390 by 844 screenshot had one solid color. In a traced reproduction the first of three attempts failed at initial load. The trace had 69 HTTP 200 responses, a WebSocket upgrade and 37 unfinished requests. There were no HTTP 404s. The next two attempts on that server passed. This was a different failure from the incorrect saved-page turn at checkpoint 26.

A fresh server excluding local scratch folders from file watching passed the traced test. The temporary Rust build cache with 8,467 entries was then moved under the already excluded src-tauri/target directory. The complete run passed using the normal project configuration with unchanged timeouts and assertions. The evidence is consistent with slow first module loading. It cannot isolate the precise cause. For future temporary native outputs use src-tauri/target/verification-run25. Avoid starting Vite during native compilation.

The browser log still contains a React Router hydration warning and one ResizeObserver loop notification during EPUB testing. These were visible in the passing run. Neither is treated as a verified fix. No physical device or hosted job was used.

## Checkpoint 34 · Final startup and activity replacement

16 December 2026. [Timing, event and integrity log](evidence/integrated25/final-startup.txt). Used APK 874db0f9 on a fresh read-only BookShelf_API37 instance, x86_64, 780 by 1688, density 320, airplane mode and no active default network. All builds and the browser suite had ended. The existing 0.3.1 library upgraded from schema 4 to 5. SQLite integrity passed. Five documents, four highlights, four reading positions and the selected digest afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff matched throughout.

- The emulator logged System UI and Google Play services timeouts during boot. Selected Wait on the System UI prompt. The upgrade launch reached library first paint at 38,712 ms with high guest I/O pressure. This slow launch is a risk, even though no BookShelf timeout or crash appeared in the guest event log. The ten-book launch in checkpoint 32 was also slow.
- Once ten-second guest I/O pressure fell below 5%, the same cold-start script recorded 3,322, 4,711, 4,659, 4,692 and 7,796 ms. All five kept focus. The median of **4,692 ms** passed the original 7,426 ms baseline plus 20% (8,911.2 ms). The comparison script exited 0. An emulator series cannot establish physical responsiveness. Retain earlier failures and check input delay on hardware.
- Foreground launcher reinstall replaced PID 4819 with 5094, reached first paint at 8,181 ms and retained focus 15 seconds later. A separate forced activity replacement preserved PID 5094, one responsive WebView and the original book IDs. The last integrity check passed. No debug forwards remained. The disposable guest was shut down.

### Resume after checkpoint 34

See [release readiness](RELEASE_READINESS.md#resume-in-this-order). The next acceptance evidence needs real hardware, native desktop interaction, external runners or approval. Preserve the current working tree and its untracked tests. For any new source edits compare against the recorded inputs before reusing results. Do not distribute this debug build or use live library data for destructive checks.

## Checkpoint 35 · Welcome and gesture regressions

On 16 December 2026 all ten changes since checkpoint 34 matched the final handoff hashes. Opening The Night Library from Welcome now starts the reader tour. Skip leaves the sample unopened. RTL EPUBs still turn without Slide by user choice. Paged PDF spreads use their reading direction for swipes. During Slide one additional turn can wait until the animation ends.

### Focused Edge evidence

- Extended the Welcome journey and taught the simulated settings service to remember readerTourSeen. Verified the sample highlight, first coach step, Skip tour, saved state and reload. A separate Skip journey verifies the skipped state and absence of an imported sample. Both passed.
- The new EPUB case dispatched an arrow while an outbound slide was running. It landed on column two from column zero. From the last page it reached the second page of the next chapter, then returned across the boundary. The shadow cleared. The earlier one-page drag and restoration tests are retained.
- The first focused pass was 3/4. **Changing direction reverses both swipes only for spreads** failed on the first return swipe. The trace changed from the reader URL to about:blank and the page field disappeared. Setting overscroll-behavior-x alone reproduced the failure. That experiment was reverted.
- In PdfEngine.tsx, fitted pages in single layout now reserve horizontal gestures for the reader using touch-action pan-y. Pages wider than the viewport keep native panning. With that change the focused test passed six turns using the actual settings panel and touch input. The test also zooms in and checks that a drag scrolls horizontally while staying on page one. The initial APK 23405d94 predates this correction and was excluded from acceptance testing.

## Checkpoint 36 · Integrated reader snapshot

The corrected x86_64 debug APK SHA-256 is 3daa80d859f64dd9ffa0186307dcd8cdfbea9fd320f89405a62cff862e722aed. The [input manifest](evidence/reader35/inputs.txt) covers 267 files in the same scope as checkpoint 33. Its SHA-256 is f48150c979f30cd94851581a315264f1277546198410a1c39bd1ff84ccd4a1cc. Compared with the build manifest (6ab41f1dce2c69e46ee4c40b354edfb92abf70251d1ea56edce16f7a1ea77350), the only change was the gesture trigger in e2e/epub-position.spec.ts. No app code changed after the build.

- All 417 frontend tests passed in 66 files. V8 recorded 33.88% statements, 27.45% branches, 26.79% functions and 36.11% lines. TypeScript, ESLint, Prettier, local version notes, Rust formatting and whitespace checks passed. Native library code is unchanged from the 110-test run at checkpoint 31. The debug build compiled the Android target.
- The first integrated Edge run passed 51 of 52. The page field stayed available through PDF turns, zoomed panning and the existing history and margin checks. Welcome and Skip both passed. In the new queued-turn case, the initial edge tap worked but the second one at the last column showed no running animation. The browser trace showed the input was dispatched after ten fast keyboard turns. It did not establish why the tap missed. The test now makes an explicit touch drag, verifies the shadow before release and still requires an arrow during the running slide. Three consecutive focused runs passed, including forward and reverse chapter transitions.

## Checkpoint 37 · Android tour, PDF swipes and rapid EPUB turns

16 December 2026, offline BookShelf_API37 emulator, 780 by 1688 at density 320. APK 3daa80d8 served index and Reader assets matching local SHA-256 prefixes 550f8191ca8f and 9c439ba9a9ef. The [five cold launches](evidence/reader35/startup35.txt) kept focus. Median 5,644 ms passed the 8,911.2 ms limit. The separate 0.3.1 upgrade took 19,781 ms to first paint. System UI and Google services had reported timeouts before installation. Five books, four highlights and four positions retained digest afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff. No BookShelf timeout or crash was seen.

### First run and sample

The upgraded library showed no Welcome. With the app stopped on a read-only emulator copy, the synthetic database and its SQLite sidecars were set aside for two empty-library trials. The [Welcome screen](evidence/reader35/welcome35.png) showed the Android backup warning and both actions above navigation. [Skip](evidence/reader35/skipped35.png) persisted skipped, with zero books and no coach after reload. On the other empty library Open The Night Library added one sample and started [Contents and navigation](evidence/reader35/tour35.png). Next reached [Display settings](evidence/reader35/coach352.png) and [Highlight and annotate](evidence/reader35/coach353.png). Done persisted readerTourSeen. [Reload](evidence/reader35/done35.png) retained the first-line highlight without repeating the tour. The five-book database was then put back. Integrity and the original digest matched again.

### PDF direction and zoom

Used Android input swipes between x=190 and x=590 at y=780 for 220 ms each. With single layout, spread enabled and separate cover off, a left swipe advanced [1 and 2 to 3 and 4](evidence/reader35/ltr353.png) and right returned. With right-to-left spreads, right advanced to [4 and 3](evidence/reader35/rtl353.png) in physical left-to-right order and left returned. With spreads off, left advanced to [page 2](evidence/reader35/solo352.png) and right returned. On page 1, zooming beyond the viewport changed touch-action from pan-y to pan-x pan-y. A left swipe went from [zero horizontal offset](evidence/reader35/panStart35.png) to [191.5 px](evidence/reader35/panEnd35.png) on the same page.

### Moving EPUB frame

A WebView tap followed by a key during the 300 ms Slide advanced two columns, crossed forward from Outbound column 4 to Return column 1, and crossed backward from Return column 0 to Outbound column 3. No shadow remained. A second physical-coordinate tap during Slide instead [returned to the starting column](evidence/reader35/lost35.png). The finger stayed at screen x=345. The iframe moved from 16 to -261, changing its local x from 329 to 606. No click followed. The hook interpreted 277 px of chapter movement as a reverse swipe.

Two isolated regressions failed before the correction. The hook now measures horizontal finger movement using screen coordinates for gestures begun during a slide and accepts a short edge tap on touchend, using the original position. It still excludes links and active selections. Both tests passed along with the 13 existing focused checks. The test also checks that a subsequent click cannot duplicate the turn. The app update interrupted the first rebuild. Recheck on the new APK before accepting the correction.

## Checkpoint 38 · Reversed tap corrected, fast input gap found

17 December 2026. Recovered the pre-update working tree with all 267 input hashes unchanged. The completed intermediate APK SHA-256 was a908bedba54eacd476a75ad92d678d34256e6402fc04c194700aea186f8f8313. Its installed index and Reader assets matched local SHA-256 prefixes eb5a90adfe8f and a3f5b23bab99. Frontend passed 419/419. Edge passed 51/52 including the queued turn. The PDF test sent the first swipe immediately after Escape, while the settings overlay was still exiting in the preceding trace snapshot. Waiting for the PDF viewport to own the touch point gave three consecutive focused passes with the same assertions. No PDF app code changed.

### Five-book replay

The [startup log](evidence/reader35/startup37.txt) covers a fresh, offline, read-only API 37 guest. There were Android system service stalls before installation. After pressure subsided the upgrade from 0.3.1 reached first paint in 7,011 ms. Five starts kept focus, with median 7,308 ms against the 8,911.2 ms limit. The five-book integrity check and selected digest matched. This is the last matched timing run, before the subsequent change to when the reader starts an edge turn.

### Touch measurements

The [WebView measurements](evidence/reader35/gestures37.jsonl) record each input as time, type, client x, screen x, iframe left, active animation time and duration, and scroll offset. Values are in milliseconds and CSS pixels. Inputs were dispatched through the emulator's WebView debugging connection. The app read real fixture files using native IPC.

- A rapid pair from [Return column 0](evidence/reader35/return37.png) reached [column 2](evidence/reader35/drift37.png). During the second touch screen x stayed at 345. Client x moved from 329 to 645 and frame left moved from 16 to -300. No click followed. The earlier build had turned backward. The opposite pair also moved exactly two columns.
- Two rapid taps from Outbound column 4 reached [Return column 1](evidence/reader35/next37.png). Two from Return column 0 reached [Outbound column 3](evidence/reader35/revChapter37.png). No shadow or offset was left after settling.
- The separate revFlick37 case moved only one column. The second touch began before the first click's zero-delay timer started Slide. A unit test reproduced the dropped tap. EPUB edge clicks now start their turn immediately. The delayed PDF double-tap path and center controls are unchanged. All 16 focused tests passed after the correction.

## Checkpoint 39 · Integrated reader verification

17 December 2026. The [267 source and test hashes](evidence/reader35/inputs39.txt) cover TypeScript, TSX, CSS, Rust application source and DisplayNamePlugin.kt. The [verification record](evidence/reader35/verification39.txt) includes the manifest and APK digests, local checks, coverage and all 52 Edge test names. The debug APK targets x86_64. Concurrent build and coverage attempts stopped under memory pressure. Both completed separately with the emulator closed.

- TypeScript, ESLint, Prettier, rustfmt, versioned notes and whitespace checks passed. Vitest passed 420 tests across 66 files. All four coverage floors passed.
- Edge passed 52/52 in one run using mocked Tauri IPC, including opening the sample versus Skip, PDF swipes and queued EPUB turns across chapters. No failures involved PdfEngine.tsx, margins.ts, ReadingQueue.tsx or queueOrder.ts. The Vite output still contained hydration warnings and two ResizeObserver loop errors about undelivered notifications during the EPUB tests. The log points to the Vite client and does not identify which observer triggered them. Both events are retained in the verification record.
- The OCR batch SHA-256 matched the prior native handoff. The Android build compiled the app for the emulator. The most recent full Rust result remains 110/110 at [checkpoint 33](#checkpoint-33--combined-verification). These reader changes did not require a Rust source edit.

### Offline upgrade and startup

On the disposable API 37 emulator, Android System UI stalled during boot before installation. After choosing Wait, the launcher resumed. First paint on upgrading 0.3.1 to 0.7.0 took 14,010 ms. The separate [five cold starts](evidence/reader35/startup39.txt) measured 8,003, 6,172, 2,885, 5,210 and 5,515 ms. The 5,515 ms median passed the 8,911.2 ms gate against the original 7,426 ms baseline. No BookShelf crash or ANR appeared in Android events. Do not infer phone performance from the emulator.

The database migrated from schema 4 to 5. Integrity passed. The selected checksum covers book IDs, hashes, progress, positions, highlight text and anchors, and notes. It matched before install, after upgrade, after the five starts and again after excluding just the three synthetic imports. The final library had eight books, four highlights and seven positions. The guest had no active default network. The installed index and Reader hashes matched the local build. The temporary port forward was removed and the guest closed.

### Reader input and visual checks

The [rapid gesture log](evidence/reader35/rapid39.jsonl) uses the event fields from checkpoint 38. These were synthetic touch events dispatched inside Android WebView. Columns are zero-based.

- From Outbound column 2, a left-edge tap immediately followed by a rightward flick reached column 0. This had stopped at column 1 on the previous build. The opposite pair returned to column 2. Two quick taps reached column 4. The next two crossed into [Return column 1](evidence/reader35/next38.png).
- From Return column 0, the second press stayed at screen x=345 while the frame moved from 16 to −300. It ended 117 ms into the 300 ms Slide. The pair reached [column 2](evidence/reader35/drift38.png). The reverse pair returned to column 0. Two more crossed to [Outbound column 3](evidence/reader35/prev38.png). Reopening restored that column and entries 11–14. No residual transform or page shadow was visible.
- One second press measured 302 ms and produced no extra turn. The existing tap rule requires less than 300 ms. Preserved this distinction from a hold. The 122, 158 and 152 ms stationary presses each produced the intended extra turn.
- The [position log](evidence/reader35/positions39.jsonl) includes the Arabic EPUB. ArrowLeft advanced, ArrowRight returned. An Android right swipe and left-edge tap reached [column −2](evidence/reader35/rtlTap38.png), then a right-edge tap and left swipe returned to zero. A DOM observer saw no Slide shadow during these turns.
- With the cover paired, the [PDF spread log](evidence/reader35/pdf39.jsonl) records scroll offset, available horizontal scroll, touch action and each page's left coordinate. Android swipes left then right moved 1 → 3 → 1 in [left-to-right order](evidence/reader35/ltrPdf38.png). Right then left made the same trip in [right-to-left order](evidence/reader35/rtlPdf38.png). Screenshots show the expected page order, with no clipping at either side. Single-page and zoomed panning were exercised on the earlier emulator build in checkpoint 37 and in the final Edge suite.
- The Welcome tour and Skip paths ran in the final Edge suite and on the [earlier offline guest](#first-run-and-sample). The last two Android input snapshots differed only in useSwipePaging.ts and its tests.

All 267 recorded input hashes still matched after the emulator checks. Start the next pass with the [remaining gates](RELEASE_READINESS.md#resume-in-this-order). No physical phone, publisher signing, remote changes or release.

## Checkpoint 40 · EPUB position after resizing

17 December 2026. A focused investigation of the two ResizeObserver messages found a separate position regression. The [diagnostic and focused checks](evidence/reader35/reflow40.txt) include the measurements before correction and the browser messages afterward.

### Notification timing

One message was already present in the earlier 49-journey pass. In a local Edge trace of the three EPUB journeys at 390 by 844, the two Vite notifications followed pagehide output for the first and third tests. The diagnostic captured no matching window error in a live reader. No handler cancelled errors or changed the observer. After 1,050 ms the visible entries and horizontal offsets still matched the end of all three original journeys. The two gesture tests retained their last columns, 12 and 1. The restored location remained at column 3. The ordering is consistent with teardown, but logging can be asynchronous and the trace does not identify the responsible observer. Notifications still occurred after the fix. A causal link to the drift was not established.

### Saved passage

A new width round trip on the restored page exposed a failure. At 390 px the saved CFI ended in /18/1:107. At 460 px the page containing that passage began earlier, at /14/1:165. Saving that earlier start caused the return to 390 px to land on column 2 instead of 3, with no overlap in the visible entry labels. The extra assertion failed before correction.

EpubEngine now retains the passage while it is inside the resized page and ignores intermediate pages during restoration. A deliberate turn invalidates that target. The change is scoped to paginated reflow outside RTL. The existing saved-position test now waits through the save delay at 460 px, checks the original CFI, restores 390 px and checks both column 3 and the next deliberate turn back to column 2. Focused Edge passed 3/3 and Vitest passed 20/20. Formatting, ESLint and type checking passed. The [source hashes](evidence/reader35/inputs40.txt) differ from checkpoint 39 only in EpubEngine.tsx and e2e/epub-position.spec.ts. The replacement x86_64 debug APK SHA-256 is 77c674836a574950b92184c58243b507f35f806f8d26b5213055d010777222a1.

### Android follow-up required

The [intermediate APK log](evidence/reader35/native40.txt) shows the offline guest upgrade, then the same synthetic Harbor Log as in Edge. APK 77c67483 passed 420/420 frontend and 52/52 Edge, including the resize assertion. On Android API 37, saved column 3 began at character 223 of the paragraph. Reload showed [the same text](evidence/reader35/before40.png) but remapped the position to character 217. After widening to 460 px and narrowing to 390 px the reader retained 217 and landed on [column 2](evidence/reader35/narrow40.png). The preceding word fell on the prior page. Preserve the saved passage at initial reopen as well as during resize. Repeat on a fresh emulator before carrying forward this check.

## Checkpoint 41 · EPUB reopen and reflow

17 December 2026. The [final inputs](evidence/reader35/inputs41.txt) differ from checkpoint 40 in EpubEngine.tsx and e2e/epub-position.spec.ts. The reader now keeps the saved passage on initial display as well as resize. A deliberate turn releases the saved target. The browser test now reloads after the width cycle and checks that the same location survives the write delay before the next turn.

### Offline Android replay

The [installation log and native measurements](evidence/reader35/native41.txt) are from debug APK f70b55e9, API 37 x86_64. The installed index and Reader assets matched local hashes. Android System UI and the launcher stalled during boot. The launcher prompt returned while BookShelf was starting. First paint after upgrading the five-book library took 33,880 ms. This individual upgrade timing is separate from the checkpoint 39 P8 series. No BookShelf ANR or crash appeared in Android events. Database integrity passed and the original checksum matched before upgrade, after upgrade and after importing the additional book.

The same synthetic EPUB was opened through the native import path in airplane mode. The checks used WebView keyboard input, Android display overrides and the app's stored position. Columns are zero-based.

| Step | Column | Saved offset | Visible entries |
|---|---:|---:|---|
| [390 px before reload](evidence/reader35/saved41.png) | 3 | 223 | 7–9 |
| 390 px after WebView reload | 3 | 223 | 7–9 |
| [460 px](evidence/reader35/wide41.png) | 2 | 223 | 5–8 |
| [390 px again](evidence/reader35/restored41.png) | 3 | 223 | 7–9 |
| [Close and reopen the book](evidence/reader35/reopen41.png) | 3 | 223 | 7–9 |
| [Next turn](evidence/reader35/next41.png) | 4 | New locator at entry 10 | 10–12 |

Visual inspection confirmed the same opening line after returning to 390 px and reopening. There was no residual slide transform or page shadow. This covers a WebView reload and closing and reopening the book in the running app. Physical rotation and process death were outside this replay. The port forward was removed and the emulator closed.

### Final integrated results

The [build and test record](evidence/reader35/verification41.txt) shows 420/420 frontend tests in 66 files and all 52 Edge journeys, including the new reload and reflow assertions. TypeScript and the frontend build passed in the x86_64 debug build. ESLint and Prettier passed on both modified files. The final OCR batch matched the earlier Rust handoff by SHA-256. Full Rust results remain the 110 tests at checkpoint 33. All 267 input hashes matched after the runs.

Three ResizeObserver messages still appeared in the Edge output, along with React Router hydration warnings. The [focused diagnostic](#notification-timing) found no active-reader position change associated with these messages. The originating observer remains unidentified. A separate read-only review reported that an immediate second touch can cancel a pending center-tap controls toggle. That interaction was not reproduced in this check. No controls change was made.

Continue with the [hardware, hosted and signing checks](RELEASE_READINESS.md#resume-in-this-order). No push, publication or release.

## Checkpoint 42 · EPUB observer cleanup

17 December 2026. Before editing, all 267 files matched checkpoint 41 and Claude reported no pending edits. The [updated inputs](evidence/observer42/inputs42.txt) differ only in EpubEngine.tsx and e2e/epub-position.spec.ts.

### Attribution

The two observer messages investigated in checkpoint 40 were consistent with a top-level window losing a still-observed chapter iframe. The new trace isolated that condition. In epub.js 0.3.93, Contents.resizeObservers constructs the observer in the parent window but observes the HTML root of the about:srcdoc chapter. Edge delivered the initial sizes 2148 × 719 and 4654 × 719, then stopped delivering changes. The parent registered separate observers for the header, footer, reader panel and scrubber. The Vite client at line 370 forwards the window error. Its stack alone cannot identify the observer.

The isolated fixture recorded registrations, frame ownership, callback deliveries, disconnections, page lifecycle and browser errors in same-origin storage. The [selected lifecycle records](evidence/observer42/lifecycle.jsonl) use milliseconds from each case start in time, and document-relative milliseconds in t. IDs restart on reload. The base case includes all registration sites. Other instrumented cases retain the chapter registration and deliveries. Native controls did not wrap ResizeObserver. No case cancelled an error.

| Edge comparison | Result |
|---|---|
| Normal navigation to Library, then close | React unmounted the reader and disconnected the chapter observer. No notification. |
| Reload then close with all observers active | Reload restored the saved page. A single trusted parent-window error followed the final pagehide by 32 ms. |
| Disconnect the four reader controls only on non-persisted pagehide | Only the chapter root remained observed. Same error at 33 ms. |
| Disconnect only the chapter root on non-persisted pagehide | No notification. |
| Unmodified native observer and no disconnect intervention | Same error at 34 ms. |

These were five independent diagnostic cases. The event followed tab closure, with no recurring callbacks or observed reading disruption during active use. Two preliminary diagnostic setups did not complete because the collection tab slowed the reader and a Back navigation left the fixture. The completed comparison opened the collector only after closing the reader and exercised route unmount separately. The existing suite kept its timeouts and assertions.

### Correction

The new persistent test closes an open EPUB, verifies a real non-persisted pagehide and reads the browser error from the same test origin after the tab is gone. It failed on the old engine with the exact undelivered-notifications error. The reader now calls the public Contents.destroy method for displayed chapters on non-persisted pagehide, before their frames disappear. The listener is removed on normal unmount. The change leaves existing position saves and resumable pages alone. It does not filter browser errors or change the observer implementation.

Four post-fix diagnostic cases passed with zero notifications. Normal unmount and unmodified native observers both passed. The instrumented reload and close each recorded disconnection at pagehide. A synthetic persisted pagehide and pageshow pair retained the observer, accepted a turn and restored that page on reload. A real back-forward cache eviction was not tested.

### Integrated checks and Android WebView

The [final verification record](evidence/observer42/verification.txt) contains the failing close assertion, the diagnostic counts and all 53 passing Edge journeys. The full log went from three ResizeObserver errors at checkpoint 41 to zero. There were no unhandled errors. React Router HydrateFallback warnings remain. All 420 frontend tests passed and coverage stayed above the four floors. TypeScript, ESLint and Prettier passed for the affected code. The debug build ran tsc and Vite. The OCR batch matched the previous native handoff. The last complete Rust run remains checkpoint 33.

The [offline API 37 emulator log](evidence/observer42/android.txt) records the in-place upgrade to x86_64 debug APK 0b7641d8. The installed reader and index assets matched the local build. System UI stalled before installation. The upgrade first paint was 9,134 ms. This was a single upgrade, separate from the checkpoint 39 cold-start series.

In the Android WebView two reloads produced non-persisted pagehide events with no window errors in the observed intervals. Column 3 retained character 223 and entries 7–9 [before](evidence/observer42/saved42.png) and [after reload](evidence/observer42/restored42.png). The next turn advanced to column 4. Returning to Library and [reopening](evidence/observer42/reopen42.png) restored entries 10–12 with no pagehide or error on the in-app route change. Database integrity passed. The original five-book checksum still matched after excluding the single synthetic import. No BookShelf crash or ANR appeared in Android events. The port forward was removed and the emulator closed.

Edge exercised tab closure. The emulator exercised WebView reload and navigation. Neither establishes physical-device behavior. All 267 input hashes matched at the end. Continue with the [remaining verification gates](RELEASE_READINESS.md#resume-in-this-order).

## Checkpoint 43 · Cold route loading

17 December 2026. The only change since checkpoint 42 at handoff was Claude's App.tsx, SHA-256 prefix 0c306331711c. All nine lazy shell routes and the standalone reader now use a loading status while their code arrives. The dashboard, route errors and unknown-path redirect are unchanged. The [267 final input hashes](evidence/startup43/inputs43.txt) differ from checkpoint 42 in App.tsx and the new cases in e2e/journeys.spec.ts.

### Loading feedback

Two persistent Edge checks at 390 × 844 explicitly blocked the requested module and verified the loading status was in the viewport. The [Library capture](evidence/startup43/cold-Library.png) showed Search, navigation and the original floating button. The [Reader capture](evidence/startup43/cold-Reader.png) showed a spinner. The status disappeared once each request was released. The first case found an operable book control and the second found the sample highlight. Both monitored the real console without filtering any browser messages out of the test run.

The [full verification record](evidence/startup43/verification.txt) includes 420 Vitest passes, 55 Edge passes and no HydrateFallback, ResizeObserver or unhandled errors. There had been 48 hydration messages on the prior input. ESLint and Prettier passed for both files. The x86_64 debug APK 94b7379f built with TypeScript and Vite. The OCR batch matched the previous native handoff. The last full Rust suite remains checkpoint 33, with 110 passes.

A separate Edge probe opened the test EPUB. One center tap and three more immediately followed by a second contact and cancellation toggled the header off, on, off and on. The page stayed at column 0. This covers those measured intervals, not every possible ordering of a timer and touch. No gesture change was made.

## Checkpoint 44 · Startup and Android navigation

17 December 2026. The [offline upgrade and P8 records](evidence/startup43/startup43.txt) cover APK 94b7379f on a read-only API 37 x86_64 emulator. First paint on upgrade took 9,901 ms. Five separate cold starts measured 9,043, 7,960, 5,542, 4,696 and 4,897 ms. The median passed at 5,542 ms versus the original 7,426 ms baseline and 8,911.2 ms limit. Each retained focus. Two in-place reinstalls retained focus for 15 seconds after paint. Forced activity recreation kept one responsive WebView and the same library IDs. The original selected digest matched throughout.

The [WebView measurements](evidence/startup43/android43.txt) show a loading indicator at 470 ms on [Library](evidence/startup43/library43.png), followed by book controls at 572 ms. On Reader, the indicator appeared at 300 ms and the chapter frame at 1,034 ms. No HydrateFallback or ResizeObserver events appeared. Four center taps toggled reader controls with no page movement even when a second contact followed the click by 14–20 ms. [Reload](evidence/startup43/restored43.png) kept entries 7–9 at character 223 and [ordinary exit and reopen](evidence/startup43/return43.png) kept entries 10–12 after the next turn.

### Native callback during forced reload

A separate forced Reader reload produced a runCallback error before the replacement document's Tauri bridge was ready. The earlier position write had completed by pagehide. Visibility then changed to hidden and the outgoing reader submitted the same position again. In an isolated synthetic comparison, keeping visibility reported as visible after non-persisted pagehide removed that extra write and the TypeError on both controls. The unmodified middle run repeated both. All three kept the saved location and still reported a late callback warning. That warning was not attributed to a specific command. Ordinary Back and reopen did not trigger either symptom.

The focused test on the original listener logic reproduced two saves. Reading position now skips the late visibility save only after a successful beforeunload save, when the document was discarded and the location is unchanged. The first test revision checked invocation before the promise had settled. The corrected test waits through completion and checks for a second invocation. Twelve focused tests passed including retry, missing beforeunload, later turns, pending writes, cached pages, backgrounding and the updater. Recheck a fresh build with an unmodified WebView before accepting the change.

## Checkpoint 45 · Verified reader save and startup

17 December 2026. [Build and test results](evidence/startup43/verification45.txt) and [268 input hashes](evidence/startup43/inputs45.txt) identify the corrected build. Frontend passed 427 tests in 67 files. All 55 Edge journeys passed with mocked native calls. No HydrateFallback, ResizeObserver or unhandled errors were recorded there. The TypeScript and Vite build and Android x86_64 debug build passed. The last full Rust run remains checkpoint 33 with 110 tests. Native source was unchanged.

### Five-book startup and offline upgrade

[Android timings, asset hashes and lifecycle records](evidence/startup43/startup45.txt) cover API 37 in airplane mode. The launcher crashed and system components stalled before installation on this emulator. After recovery the upgrade from 0.3.1 to APK 98d8e70f took 16,553 ms to first paint under high guest pressure. That upgrade measurement is separate from P8.

The five cold starts took 7,267, 2,784, 4,880, 2,418 and 5,523 ms. Median 4,880 ms passed the unchanged limit of 8,911.2 ms, 34.3% below the original 7,426 ms baseline. All five retained focus. This single emulator series cannot establish a phone speedup. A launcher reinstall retained foreground focus for 15 seconds after paint. Forced activity replacement kept one responsive WebView and the same book IDs. The installed index and Reader scripts matched the local build byte for byte.

### Hydration and reading progress

The [Library](evidence/startup43/library45.png) showed loading at 355 ms and book controls at 452 ms. Reader showed loading at 296 ms and a chapter frame at 806 ms. The indicators cleared in both routes. A [saved passage](evidence/startup43/saved45.png) reopened at [the same character](evidence/startup43/restored45.png) in column 3, entries 7–9, offset 223. Two traced reloads with normal visibility each registered one position command before pagehide and none after it. Neither produced the earlier runCallback exception. No hydration or ResizeObserver messages appeared.

The next turn advanced exactly one column. [Back and reopen](evidence/startup43/return45.png) retained entries 10–12 with no exception or late callback warning. Android Home advanced the database write time and kept the locator. [Returning to the reader](evidence/startup43/resume45.png) preserved the passage and cleared the turn effect. The selected original five-book checksum matched after excluding only the new synthetic EPUB and its position. No BookShelf crash or ANR appeared in the checked events. The temporary forwarding and disposable emulator were closed.

A Tauri callback-not-found warning persisted on forced WebView reload in both Library and Reader. Two additional registration traces could not match its ID to a command in the outgoing page. Neither lost progress or produced an exception. Leave the warning visible. If it appears during ordinary navigation, capture native callback timing across the document change. A signed upgrade, physical input latency, genuine back-forward cache restoration and phone startup remain unverified.

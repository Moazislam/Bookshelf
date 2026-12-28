# Search, annotation imports and recovery

16 December 2026, Windows 11, local changes based on `2b0b20b`. [Checklist](RELEASE_TRACKER.md) and [release status](RELEASE_READINESS.md). Tests use synthetic libraries.

## Checkpoint 19 · Search and annotation imports

### E3 and U10 · UI Laws Audit

Graphify connected SearchPalette, SearchResults and the Rust search command. The search palette offers book, format, collection, tag and result type. The browser fixture uses mocked Tauri IPC.

**High priority for keyboard use.** With six results for “the”, selecting The Night Library gave one result. Enter on Clear filters selected that book and opened the reader. The command palette handled the key before the button's default action. Stopped key events inside the filter controls from reaching the command list. The regression now restores all six hits and stays in Library.

**High priority for short screens.** At 125% text in RTL the result count read “shown 6”. Filters filled the search sheet at 640 by 360 and 390 by 420. The Documents heading was visible but the first title was below the fold. Programmatic clicks scrolled it into view. The first layout adjustment still showed only 26.5% of the first row at 640 by 360. Phone filters now expand on demand, display the number applied and keep Clear filters available with an active filter. The count has its own text direction. The list retains independent scrolling. Desktop filters remain visible.

| Edge viewport | Before | After |
|---|---|---|
| 640 by 360 | [Landscape](evidence/recovery19/before-640.png) | [Title and author visible](evidence/recovery19/after-640.png) |
| 390 by 420 | [Short](evidence/recovery19/before-390.png) | [First title visible](evidence/recovery19/after-390.png) |
| 320 by 568 | [Narrow](evidence/recovery19/before-320.png) | [More results visible](evidence/recovery19/after-320.png) |

All four focused Edge tests in `e2e/search-filters.spec.ts` passed. Each small layout checks the first row is at least half visible, selects a book, collapses the filters, resets them and opens a result. No changes to the original Add books button or 88 px end clearance.

### E2 · Annotation import

Four regressions failed against the previous importer. Exported text selections can keep whitespace around the anchor quote. A PDF selection can introduce line breaks or include multiple pages while the saved quote covers only the first page. Different comments and PDF ranges could also be dropped as duplicates.

The importer now tolerates surrounding text whitespace, compares PDF quotes without whitespace and accepts a nonempty prefix only when rectangles extend to another page. It checks all PDF rectangles and nonblank comments when matching existing highlights. Legacy rectangles without a page use the anchor page. A hash takes precedence over an older document ID. Exact repeats are skipped. Independently reselecting a passage can produce a different PDF rectangle and another record. No database migration or export format change.

All 11 focused import and PDF selection tests passed with the mock annotation API. TypeScript, targeted lint and Prettier passed. These cases include mismatched quotes, invalid ranges, legacy IDs, repeated imports and two comments on one selection.

### D7 · Release notes

A review suggested that older highlights might leak into the current body check. The split in `scripts/check-release.mjs` takes only the first version segment. `node scripts/check-release.mjs v0.7.0` passed. No workflow edit or remote operation was needed.

## Checkpoint 20 · D1, D2 and F2

### Backup and maintenance

The previous database in `library.before-restore.db` can still own books and covers outside the restored library. Optimise database had checked only the live rows. Maintenance now consults both databases. An unreadable safety database prevents cleanup. The cleanup check runs under the live database lock so another restore cannot switch the safety copy during deletion. A new ZIP includes only owned cover names from its own snapshot.

The Rust three-over-five restore test now uses five real files and five covers. Maintenance retained all five of each, removed a spare file and spare cover, and the next ZIP included exactly covers 1 through 3. The recovery copy retained the fifth reading position. A deliberately damaged safety database blocked both cleanup operations and retained both files.

### Reused filenames and missing covers

Before the fix two new Rust tests failed. An old snapshot linked the first book to a new book with the same pathname. A referenced but absent cover returned an empty failure list.

Under the live connection lock, restore compares the staged paths and hashes to live library records before replacement. If a path now belongs to different content, the staged row keeps its original ID, display filename and hash, receives a unique missing path and is marked missing. No placeholder file is written. The restore summary reports how many books need relinking. Reimporting the original content reconnects it by hash. This comparison uses recorded paths and content hashes. It cannot identify every external change to files that was never registered in the library.

The second test now reports the absent book.jpg alongside any covers that could not be written. A cover problem still permits database recovery. The safety copy remains a single previous database. Users must continue keeping original documents separately.

### Native test evidence

The first focused run had 7 passes and the two expected failures. Fixed a test compile error by unwrapping the ZIP 9 filename results. The full offline Rust library run on Windows passed all 109 tests, zero ignored, with installed OCR models and the checkpoint 18 browser OCR batch. Rust formatting and diff whitespace checks passed. The native case changed the file owner after preview and verified the old ID and position after relink. The replacement retained its bytes and its record in the safety database.

## Checkpoint 21 · Restore warnings and offline Android checks

### UI Laws Audit

**High priority for error prevention.** On a 1024 by 360 desktop window, the [original dialog](evidence/recovery19/hidden.png) showed Cancel and Restore but hid the entire warning, including both book counts and the safety copy. The width check failed on the visually hidden description. Confirmation dialogs now keep their descriptions with the actions in the scrollable body on desktop. The [retest](evidence/recovery19/warning.png) shows all text and both buttons. Cancel returned to Settings. Counts now use the singular for one book, highlight or note.

The first phone test targeted a hidden desktop navigation button. The corrected test uses Settings search. In the [390 by 844 fixture](evidence/recovery19/result.png), a successful restore with a conflicting path and an unavailable cover reports both issues and explains reimport. Reload remained visible. These are Edge screenshots using mocked IPC. All 44 Edge journeys passed in one run after correction.

### Native Android run

Used a read-only, no-snapshot BookShelf_API37 guest with software graphics, no audio and airplane mode. Android reported no default network. Display override was 780 by 1688 at 320 dpi, 390 by 844 CSS pixels. System UI and other Android services timed out during boot under concurrent builds. Waited for Android and dismissed the System UI dialog with Wait. No P8 comparison was attempted.

Installed the first x86_64 debug APK, SHA-256 `15e0c977a2ae7b1b053b24d5e4042172e30ed95605351dce23ae1bc2e8228158`, over 0.3.1 using install -r. The index and reader asset hashes served by WebView matched the local build. After the app opened, schema 4 had migrated to 5 and SQLite integrity was OK. The [selected checksum](PDF_MARGIN_CHECKS.md) for five books, four highlights and four positions stayed `afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff`.

- **E2.** Imported synthetic CP19.txt, assigned a collection, tag, note and 50% reading position. Supplied JSON through the Android WebView file input. The two rows contained the same selection with trailing whitespace in the quote, a valid hash, an older ID and distinct comments. A third entry had no matching book. First pass gave 2 added, 0 duplicates, 1 skipped. A repeat gave 0 added, 2 duplicates, 1 skipped. Both comments remained in SQLite. This bypassed the Android file chooser.
- **D1, D2 and F2.** Created a 219,503-byte ZIP through native IPC and previewed six books, six highlights and one note. Replaced only the disposable CP19 book with a different text under the identical managed name. Confirmed restore using the first preview hash. Restore returned one book needing relink. Check missing files left that book disconnected. Optimise database removed zero stored books or covers. The recovery database kept the replacement's ID and original managed path. Its 35 bytes matched the second source exactly. Both databases passed integrity checks.
- **F4 follow-up.** Reimporting the first book by hash retained its original ID, both comments and the c0 position at 0.5. The recorded path pointed to the source despite requesting a managed copy. This exposed an early return in path-based reimport. The separate Android picker path already stages its input privately.
- **E3.** In the installed app, the query Orchid returned one passage, two highlights and one note. [Five simultaneous filters](evidence/recovery19/android-filters.png) selected two highlights. The note filter selected one note. A conflicting format returned zero. Switching back to Text selected one passage. [Clear filters](evidence/recovery19/android-reset.png) restored four results. The WebView used native search and SQLite.

## Checkpoint 22 · Managed relinking and validation

Path-based reimport now checks for a live duplicate first, then honours the requested copy setting for a missing book. It keeps the copy only after updating the record. Existing no-copy handling remains available. The new Rust test moves the source away after reimport and reads the private copy.

- The final x86_64 debug APK SHA-256 is `50f6cd81fdd2c4e948c78a54893815a0d655e121562b407eb564771dad16202e`. Installed in place on the six-book library, with the same selected checksum `61c3d03fc22a2fa22c92235cab4349c2848da2e393d726f2276260d99dc5663f` before and after. The installed index and Reader bundles matched the local files. No publisher key or physical device was used.
- In the offline guest, moved the synthetic original, detected it as missing, and reimported from its new path with copying enabled. The original kept its ID and hash. BookShelf registered library/CP19 (1).txt while library/CP19.txt still held the replacement. Moved the source again. The managed book remained readable, zero books were missing, its note and both comments persisted and reading progress was c0 at 50%. Maintenance removed no books or covers. SQLite integrity passed in both libraries. The selected checksum matched after restart and after five more cold starts. Paths are checked separately from this checksum.
- Used a separate two-page synthetic PDF. Supplied a cross-page JSON highlight with a first-page quote and two page rectangles, plus a deliberately mismatched selection. The first import added one and skipped the mismatch. The second counted a duplicate and again rejected the mismatch. SQLite returned both rectangles. Reviewed the yellow marks on [page one](evidence/recovery19/two-1.png) and [page two](evidence/recovery19/two-2.png). Seven documents, seven highlights, one note and six reading positions remained. Closed the guest.

### P8 follow-up

On the first force-stop and restart after relinking, Android issued a [focus timeout](evidence/recovery19/anr.png) for BookShelf PID 5367 at 03:36:37 after 5,001 ms. The process survived and logged first paint at 13,471 ms. The [main thread sample](evidence/recovery19/main-thread.txt) shows WebView.onDraw calling the emulator's Vulkan extension query and waiting for a graphics pipe read. This is a sampled stack, insufficient to explain the entire delay. Wait returned to the responsive dashboard. The event differs from the previous process exit.

With builds stopped, [five additional six-book launches](evidence/recovery19/six-book.txt) retained foreground focus and distinct processes with a median of 8,593 ms. No further BookShelf ANR or crash appeared during this session. The six-book series is excluded from the five-book gate. Check cold start and input responsiveness on hardware.

### Local checks

- `pnpm coverage --maxWorkers=2` passed all 365 tests in 54 files. Statements 29.47%, branches 23.71%, functions 22.53%, lines 31.56%. TypeScript, ESLint, Prettier, release notes, Rust formatting and diff whitespace passed.
- All 44 Edge journeys passed with the installed German pack. The final OCR batch had SHA-256 `a49f8d3654a45e69bdf33490381a279f938cd460f7ab27ea80b5732eb49ab9f8`. `cargo test --locked --offline --manifest-path src-tauri/Cargo.toml --lib -- --include-ignored` with that batch and the installed OCR pack passed all 110 library tests. Clippy with warnings denied passed. Both debug builds ran the production frontend build. Vite warned about mixed imports and React Router warned about the hydration fallback.
- **C4.** Ran only the local workflow's reporting and required-credential condition snippets in Git Bash with fake true and false inputs. The expected ON/OFF messages appeared. Both false checks failed with exit 1 and both true checks passed. The Node step changed only createUpdaterArtifacts in a scratch configuration. The actual configuration stayed byte-identical. The manifest checker accepted two fake platform records and rejected each of a missing macOS platform, blank Windows URL and empty macOS signature. This tests conditional logic and required fields only. No real keys, signature verification, installer, hosted workflow or publication were involved.

## Checkpoint 23 · Matched five-book P8 replay

16 December 2026, Windows 11, offline BookShelf_API37 emulator-5620. Fresh disposable guest at 780 by 1688, density 320. Retained the [checkpoint 14 method and original threshold](P8_STARTUP.md). The control is the earlier local x86_64 debug build with SHA-256 `6c3221a2d1a0057dd979deaf80547eec83f98f1b84be4e0d64b73f9fd957f995`. The comparison build is checkpoint 22 above. APK packaging and sizes differ. These measurements cover those two builds only.

During guest startup Android reported timeouts in System UI and several other services before BookShelf launched. Selected Wait. The first control start after upgrading 0.3.1 recorded 32,231 ms while guest I/O pressure was high. That delay matters to a user. As in checkpoint 14, the migration, first opens after installation and dialogs are separate from the force-stop series. Dismissed What's New, removed the debugging port and waited for the 10-second guest I/O pressure average to fall below 5% before each series. No Codex builds or browser suites ran during these series.

Ran `node scripts/check-emulator-startup.mjs emulator-5620 --cold` four times. The unchanged `node scripts/check-startup.mjs` compares medians against 7426 ms and fails above 8911.2 ms. See [all launch times, process IDs, selected checksums and exit codes](evidence/recovery19/paired.txt).

| Run in order | Median | Compared with original | Compared with adjacent control |
|---|---:|---:|---:|
| Checkpoint 14 control A | 7318 ms | Pass | |
| Checkpoint 22 A | 5790 ms | -22.0% | -20.9% |
| Checkpoint 22 B | 5303 ms | -28.6% | +16.1% |
| Checkpoint 14 control B | 4567 ms | Pass | |

The selected library digest stayed `afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff` from schema 4 to 5 and before and after each series. Five books, four highlights, four positions, zero notes and zero bookmarks. SQLite integrity passed. Each series required distinct processes, fresh paint events and foreground retention. No BookShelf timeout or crash appeared in the event checks on this guest. The six-book timeout remains an open concern. The spread between individual launches precludes a consistent speedup claim. Check startup, missed frames and input latency on a physical phone.

## Checkpoint 24 · Retry, PDF history, reading queue and exports

### U1 and F3 · Import retry

A quick second press could submit the same failed file twice. If a retry failed, both the old and new failures could be left in Activity. Each row now accepts one retry at a time. When a new report arrives or submission fails, only the originating row is replaced. A zero-file response unlocks the original row. The handler retains the collection and copy choice even when the completion event arrives before the job ID.

- All eight importer tests passed, including rapid activation, early completion, unrelated reports, same-name files at different paths, a failed submission with an Android display name and a retry after a zero-file response.
- In the 390 by 844 Edge fixture, two consecutive clicks on the same button produced one new request. The updated failure message and one Retry button remained. [Visual check](evidence/recovery19/phone-retry.png) shows the error, filename and action together. The toast above the sheet repeats the error without blocking the button. Browser IPC was mocked.

### E1 and E4 · Reader and queue

The parallel PDF fix converts both saved horizontal offsets to full-page coordinates. The queue fix preserves the positions of hidden items and prunes absent IDs on the next queue edit. Three focused Edge journeys passed. At 15% trim, after zooming and panning, Back returned to page 1 at 80 px and Forward returned to page 3 at 240 px within 2 px. With one book completed, moving a different title retained the hidden book at the front of the stored queue. When marked eligible again it reappeared as the next book.

### D1 and P2 · Android provider compatibility

The installed SDK source for ContentResolver.openOutputStream notes that providers may leave previous bytes when opening in w mode. BookShelf first requests wt. If the provider rejects the open with a mode or file error, the new fallback permits w only when a read descriptor reports zero bytes. A positive, null or unknown size, a denied permission, a null stream or a copy or close error cannot trigger another write. The [local mode checks](evidence/recovery19/ExportModes.kt) exercise the same compiled stream selection function with simulated provider results.

All 17 JVM simulations passed against the compiled universalDebug classes. Compiled the check using the Android Studio Kotlin compiler with the classes directory as the classpath and friend path. Ran app.bookshelf.desktop.ExportModesKt with those classes, the test JAR and kotlin-stdlib. No third-party provider was exercised.

- Built with `pnpm tauri android build --debug --apk --target x86_64 --ci`. APK SHA-256 `21eaecc1f12c04bf5b60824f2c0faae751ccab7c3eee8e64637f1c9145dbfdff`, x86_64 BookShelf library only. Installed over the checkpoint 14 control on the same offline emulator. The served index and Reader bundles matched the local files by SHA-256. PID 8508 stayed foreground after returning from [Android Downloads](evidence/recovery19/picker24.png). [Backup success and date](evidence/recovery19/dated24.png) appeared in Settings.
- Both MediaStore and the file reported **218,160 bytes**. The ZIP SHA-256 was `3dee12f6f9f7375767896eafaab5ee55967fdf43a4cc9700c30e63323b36e33a`. CRC checks passed for the database, four covers and manifest. The archived lastBackupAt matched createdAt 1797386334020. The live setting changed to 1797386336948 after delivery.
- A text comparison of numeric output from two SQLite clients differed. Compared typed rows from the archive and a consistent read-only snapshot using one SQLite client. All five book IDs, hashes and progress values, four reading positions, four highlights with text and anchors, empty notes and bookmarks matched exactly. Both databases passed integrity checks. The archive had zero foreign-key errors. The original five-book digest was unchanged.

### P8 on the combined build

The [five cold starts](evidence/recovery19/end24.txt) of 21eaecc1 on the same guest after the backup check measured 14,994, 25,650, 10,278, 19,657 and 7,128 ms. All retained foreground focus, used distinct processes and passed the data checks. The 14,994 ms median failed the unchanged gate against 7,426 ms (+101.9%, comparison exit 1). No new BookShelf timeout appeared in the event checks. The emulator had been running during the preceding build and coverage run. Both ended before measurement. This series warrants a fresh guest comparison. It cannot isolate a cause or establish how the app performs on a phone. Closed the guest after removing the temporary port.

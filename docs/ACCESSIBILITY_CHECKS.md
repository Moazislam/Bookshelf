# Checkpoint 18 · Keyboard, speech and backups

15 December 2026. Windows 11, working tree based on `2b0b20b`. See the [42-item tracker](RELEASE_TRACKER.md) and [remaining release checks](RELEASE_READINESS.md). The original Add books button and its 88-pixel end clearance are unchanged.

## U10, U11 and F4

In Edge, Tab reached Skip to books and Enter focused a library book. Enter opened the reader. Activating Back returned to the right library, but keyboard focus was on the document body. In a second reproduction, a simulated Tauri drop opened Add books in the reader after leaving the library.

Graphify identified the relationship between AppShell, DocumentCover and LibraryView. Source inspection showed that history retained scroll position and the transition source. The keyboard route now also remembers the activated book ID. Back restores focus without scrolling and waits for the virtualized row if necessary. User interaction or focus elsewhere cancels the wait. Ordinary touch taps and desktop pointer clicks do not schedule this restoration.

The desktop drop listener now ignores events after cleanup and unregisters even if setup resolves late. The Add books dialog remembers the original control across path additions and returns focus after cancel or submission if the control is still connected and no other element has taken focus.

- [Nine isolated Edge checks](evidence/access18/desktop.txt) covered LTR and 125% RTL roving navigation in both directions, keyboard Back with normal and reduced motion, pointer Back, mixed dropped paths and the listener after navigation. In grid and list, 100 extra test records put the book several thousand pixels down the list. It became visible and focused again after Back.
- Permanent tests in `e2e/journeys.spec.ts` exercise a non-first book in both views, pointer return, the reader rejecting a late drop, and focus after cancel and keyboard submission. The list test now waits for initial data and confirms the view switch before opening a book. Desktop drops use the Tauri event mock. An actual Explorer gesture and Windows screen-reader speech remain open.

## Offline Android speech

Started the disposable read-only BookShelf_API37 guest with snapshots disabled, Android 17 x86_64, software graphics and audio output. Disabled the host microphone through the emulator console. Set airplane mode and checked that Android had no active default network. Upgraded 0.3.1 in place to the [checkpoint 17 debug APK](PDF_MARGIN_CHECKS.md). The five-document checksum stayed `afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff` through that check.

The launcher, System UI, system process and other Android services timed out during boot and installation. Dismissed the guest dialogs and restarted BookShelf. This setup and the concurrent checks are unsuitable for P8 comparisons.

Enabled the installed TalkBack 17.0.0.889642762 service inside the guest. Android reported spoken feedback and touch exploration enabled. Keyboard input injected through the Android shell did not reliably move speech focus. Used WebView keyboard input and listened to recordings of the guest audio. On checkpoint 17, TalkBack announced [Skip to books and Open field-notes](evidence/access18/skip.wav) in Library. It announced [Close, button](evidence/access18/explore.wav), then [PDF, EPUB, Comic and Word](evidence/access18/filters.wav) as buttons in that order on the Filters sheet. Some subsequent key presses interrupted the activation hints. The mono 16 kHz excerpts have 29 and 28 dB gain respectively applied to the saved audio. No host volume change. These checks do not establish physical speaker quality or human gesture behavior.

### Keyboard and TalkBack take different paths

The first checkpoint 18 APK, SHA-256 `c809db7a2981b4a7fab3b299006f589ac26411f5f35cb408c1a24c4130119455`, restored the keyboard target twice on Android. [The returned title](evidence/access18/return.png) was visibly focused at x=18, y=375 in a 390 by 844 CSS pixel viewport. The green outline around the WebView is distinct from the keyboard outline on the title. [Filters sheet speech](evidence/access18/sheet18.wav) and [emulated touchscreen swipes](evidence/access18/swipe.wav) confirmed the offline voice was active. The latter announced Skip to books, Search your library and Main in order. The first recording uses 26 dB gain and the second 24 dB.

Keyboard focus alone did not establish spoken navigation. From a freshly loaded Library, a TalkBack swipe and double-tap reached [Open field-notes](evidence/access18/fresh18.wav). A second double-tap opened that book. Android system Back returned to Library, but the active element was the page body and TalkBack announced [Banner, navigation](evidence/access18/back18.wav). Both excerpts have 25 dB gain.

An event trace showed that WebView sent a trusted mouse click with detail 1 on the focused title. Keyboard activation normally has detail 0. Reproduced this failure in Edge before changing the mobile activation check. The new test verifies both the focused mouse path and a normal touch tap. Mobile mouse clicks on a focused title now restore focus, including clicks from a connected mouse. Desktop pointer clicks and ordinary touchscreen taps do not request restoration.

The guest opened field-notes while testing, changing its reading position. The selected checksum after this interaction was `260f3ae69984d409327db87b61b775b341c95752356c1c2fd4985cb8b6087c41`. Compared the same fields as [checkpoint 17](PDF_MARGIN_CHECKS.md) before and after in-place installs. The five books, four highlights, four positions, zero notes and zero bookmarks survived the first install with that exact checksum.

### Final APK and UI Laws Audit

On the final APK, one right swipe and a double-tap reached [Skip to books and Open field-notes](evidence/access18/activate.wav). A second double-tap opened that document. Android Back restored the same title and TalkBack announced [Open field-notes, button, double tap to activate](evidence/access18/finalback.wav). A follow-up recording captured only gesture sounds. A repeat with a one-second lead-in confirmed that the next swipe reached [Unknown author and the reverse swipe returned to Open field-notes](evidence/access18/recheck.wav). All three clips are guest audio amplified by 25 dB. The active button's book ID matched the reader route. The [green TalkBack outline](evidence/access18/finalback.png) enclosed the title at x=18, y=375 with a width of 169 and height of 17.875 CSS pixels. This preserves the user's place without requiring another search. The floating Add books button can cover part of an intermediate cover while scrolling. It remained clear of the focused title. No strip, new padding or change to the original 88 px end clearance was added.

The guest remained offline with no default network. The selected checksum and SQLite integrity still matched after returning to Library. No BookShelf crash or ANR appeared in the available Android event log. This was a debug emulator test with an emulated touchscreen, an Android Back key event and real TalkBack output. Physical phone operation is still open.

## E1 and visual review

The 390 by 844 Edge fixture uses a synthetic PDF and mocked persistence. Selected “Lantern” in the text layer and applied a yellow highlight using the reader toolbar. Compared the text range and displayed highlight in CSS pixels, with a tolerance below three pixels for each coordinate and dimension. The mark covered the word [before detection](evidence/access18/before.png), [at 20% trim](evidence/access18/trimmed.png), [after reload](evidence/access18/reopened.png) and [after zoom to 110%](evidence/access18/zoomed.png). Clicking the zoomed text opened the saved highlight controls. This complements the [whole-PDF margin checks](PDF_MARGIN_CHECKS.md).

## D1 and D7

The desktop backup fixture requested one dated ZIP immediately after selecting a private folder. Reload on day six did not repeat the request. With backups disabled, reload on day eight made no new request. This checks scheduling and IPC arguments. Earlier native ZIP checks remain separate.

When an archive was delivered but the settings write failed, a focused test reproduced two ZIP requests in two consecutive scheduler checks. BookShelf now remembers the successful delivery in memory and warns that the date will be unavailable after restart. A failed archive write still leaves the previous date intact and permits retry. All four backup unit tests passed. If the database remains unwritable a future launch may back up again.

Ran `scripts/check-release.mjs v0.7.0` with a temporary local output file. The emitted body matched the trimmed versioned notes byte for byte, 1,256 bytes, SHA-256 `65ce8dede71d258446052c4de21b8c98a67f6a20f16ac00555c536b8d31dba3d`. A missing version and malformed tag each exited 1 without appending a body. This created no hosted draft. The local v0.7.0 tag still points to the base commit.

## Final local checks

- Passed 360 frontend tests in 54 files with V8 coverage. TypeScript, ESLint, Prettier, release notes, rustfmt and whitespace checks passed.
- All 38 Edge journeys passed in 3.6 minutes with mocked Tauri IPC. This includes both mobile activation paths, the focused desktop title, drop listener cleanup, PDF margins and the installed German model. React Router still emitted the hydration fallback warning.
- All 106 Rust library tests passed with zero ignored, including recognition using the installed OCR pack and replay into SQLite. The final browser run produced the same sparse PDF OCR batch as the replay input, SHA-256 `a49f8d3654a45e69bdf33490381a279f938cd460f7ab27ea80b5732eb49ab9f8`.
- Built with `pnpm tauri android build --debug --apk --target x86_64 --ci`. Final APK SHA-256 `88e7dc203de50eabdc9f85dc9fc4716c29bea1b083d91dfe4654e5cc2771acb8`. The only BookShelf native library in the APK was x86_64. The installed WebView served `index-B1fdXkPj.js` and `Reader-BqsyRZES.js` with SHA-256 hashes matching the local build. The in-place install retained schema 5, SQLite integrity, all counts and the post-reading checksum above.

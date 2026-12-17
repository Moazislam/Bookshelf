# Add books on phones

Checkpoint 15, 14 December 2026. The [previous Android capture](evidence/startup/android.png) shows the floating Add books action covering the Pages read value. The original 88 px of end-of-list clearance lets the last item scroll above the action, but does not protect figures farther up the page.

## UI Laws Audit

- **Visibility.** On phones the weekly figures now sit at the leading edge of each tile. The comparison can wrap below them. This leaves room for the floating label as text scales. The first narrow RTL trial left only about 3 px beside a label and obscured comparison text. After adjusting wrapping, all four Edge layouts passed the 8 px minimum gap. See [default text](evidence/add-books/home-edge.png) and [320 px with 125% text](evidence/add-books/narrow.png).
- **Touch targets and consistency.** Kept the original floating control and its scroll animation. The scrolling area meets the navigation bar. There is no extra strip or padding. At intermediate scroll positions other content can still pass underneath, as seen in the [RTL Library fixture](evidence/add-books/library-rtl-edge.png). Scroll the row above the button to reach it.
- **Short screens.** At 640 by 360 with large text the sticky Library toolbar intercepted a book tap. On phones below 36 rem of viewport height the toolbar now scrolls with the books. The previously blocked book passed the Playwright trial click. See the [short-screen fixture](evidence/add-books/short.png).
- **Context.** The floating control hides while Filters or bulk selection is open and returns on dismissal. Opening Filters leaves the list height unchanged.

## Offline Android verification

Android 17 API 37, disposable BookShelf_API37 x86_64 emulator, airplane mode, 390 by 844 CSS px. Built with `pnpm tauri android build --debug --apk --target x86_64 --ci`. The first rebuild ran out of space. Cleared five old generated Rust incremental build caches and retried successfully. Debug APK SHA-256 `6bb3acbd5c2b2a71ec9970166623e7d998d80fff465cecc5e8339b479870bffb`. The running WebView loaded `index-bZMor1pl.js`.

| WebView capture | Expanded button in CSS px | Smallest horizontal gap to weekly text | Library at end |
|---|---|---|---|
| [Default LTR](evidence/add-books/home.png) | 140.42 by 56 | 95 px | [Last item clear](evidence/add-books/library-end.png) |
| [125% RTL](evidence/add-books/rtl.png) | 161.52 by 56 | 40 px | [Last item clear](evidence/add-books/library-rtl-end.png) |

Measured text ranges alongside the expanded action after scrolling back up to Pages read. Gaps are rounded down. In both modes there was one hittable button, 16 px from the trailing edge and 16 px above navigation. It contracted to 56 by 56 on downward scroll. Home and Library kept 88 px of end clearance. At the end of Home the content finished about 16 px above the compact button. Activating Add books opened Android DocumentsUI. Back returned to BookShelf without importing. Restored the default appearance after the RTL check.

## Startup and library integrity

- `node scripts/check-emulator-startup.mjs emulator-5620 --replace-launcher` replaced the running interim build. PID 3839 was replaced by 4236. Android logged CLEAR_TASK. First paint took 9412 ms and BookShelf retained focus and the same new PID for 15 seconds after paint. This install timing is separate from the cold series.
- `--cold` measured 4808, 4701, 3007, 8190 and 2602 ms. `node scripts/check-startup.mjs 5141,7649,4683,7426,7859 4808,4701,3007,8190,2602` passed the original 20% limit. The median was 4701 ms against 7426 ms. See [P8](P8_STARTUP.md) for emulator variance. These results do not establish physical phone performance.
- A separate `--recreate` retained PID 5149, one responsive WebView and identical book IDs. Android logged System UI and Google Play services timeouts at guest boot. No BookShelf ANR or crash was found in the available events.
- Before replacement and after UI and lifecycle checks, SQLite schema 5 reported integrity `ok`, five books, four highlights, four reading positions, zero notes and zero bookmarks. The checksum of selected document, reading position, highlight and note fields stayed `afe771e5478097f72b0dd103d6ac278b03c363df64ee555516e5dc620c68e0ff`. Removed debugging forwards and closed the disposable emulator.

## Local checks

- All 27 Edge journeys passed with mocked IPC, including the optional German pack and offline OCR. Six new cases in `e2e/journeys.spec.ts` cover 390 px default and 125% RTL, 320 px RTL, 640 px default, a short Library and overlay visibility. The layout cases align the expanded button with Pages read and check the text of all three weekly tiles.
- `pnpm coverage` passed 337 tests in 51 files. Statements 28.25%, branches 22.53%, functions 21.61%, lines 30.22%. The original floors passed. TypeScript, lint, formatting, versioned notes, production frontend, rustfmt and whitespace checks passed. Vite reported mixed static and dynamic imports. React Router warned about its hydration fallback.
- No Rust code changed for this fix. [Checkpoint 14](P8_STARTUP.md#local-checks-at-checkpoint-14) covers 106 Rust tests and four parser seeds with 80 truncations. Physical hardware, signed builds and hosted checks remain open in the [release report](RELEASE_READINESS.md).

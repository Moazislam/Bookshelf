# BookShelf UI/UX review

Reviewed on 2026-12-09 against BookShelf 0.6.0, using Apple's Human Interface Guidelines (pages pulled from developer.apple.com) as the reference.

**Scope.** Source in `src/`, the computed contrast of every colour token in [`src/styles/globals.css`](../src/styles/globals.css), and live screenshots of the installed build (Dashboard, Library, Settings, Reader, search palette) in dark Charcoal with the Plum accent. Light mode was judged from the token values, not from screenshots.

**What applies where.** The Windows build gets the general principles plus the accessibility, colour, type, layout and writing foundations. Apple's platform conventions (menu bar, ⌘ shortcuts, Settings window) apply only to the macOS build. Android gets the foundations and the mobile size rules.

Citations name the guideline page and heading, for example `accessibility.md › Vision`. Points with no citation are marked as judgment.

---

## Summary

BookShelf is a calm, well-built reader. It handles RTL, reduced motion, phone and desktop layouts, Undo for removals, Esc-to-close and a command palette with care. The thing people will remember is the shelf of real covers with the "Good evening, Moaz" greeting above it. That is the right place for the app's personality to live.

**Rating: Critical issues.** This is because of the accessibility floor, not the overall design. Three token-level failures (focus ring, tertiary text, a few undersized controls) each need only a small CSS change. Beyond that, the main problems are too many entry points for the same actions and a template-looking light theme.

---

## Critical

### 1. The keyboard focus ring is nearly invisible

- **What:** `--ring` is the accent at 45% opacity. It measures **1.86:1** on Paper (`#f7f5f0`), **1.90:1** on a white surface and **2.55:1** for Plum on Charcoal. A focus indicator needs 3:1, so people who navigate by keyboard can't see where they are.
- **Why:** `accessibility.md › Mobility` says to support Full Keyboard Access. `accessibility.md › Vision` asks for enough contrast between "foreground text and icons" and the background.
- **Fix:** In `globals.css`, set `:focus-visible { outline: 2px solid var(--accent); }`. The solid terracotta reaches 4.44:1 on Paper and Plum reaches 7.76:1 on Charcoal. Keep the 45% mix for the soft `focus:ring-3` halo on fields.

### 2. Tertiary text (`text-subtle`) fails contrast in every theme

- **What:** `--fg-subtle` is used **133 times** for text: sidebar counts, the "Collections" heading, timestamps, menu labels, the search-field label and placeholders. Most of it is 11 to 12 px.

  | Theme | on bg | on surface | on sidebar |
  | --- | --- | --- | --- |
  | Paper | 2.76 | 3.01 | 2.57 |
  | Snow | 2.61 | 2.80 | 2.49 |
  | Sepia | 2.77 | 3.02 | 2.60 |
  | Sage | 2.62 | 2.88 | 2.49 |
  | Charcoal | 3.48 | 3.17 | 3.35 |
  | Midnight | 3.80 | 3.37 | 3.63 |
  | True black | 3.51 | 3.23 | 3.41 |
  | Mocha | 3.65 | 3.30 | 3.57 |

  For comparison, `--fg-muted` passes everywhere (5.15 to 7.24:1).
- **Why:** `accessibility.md › Vision` sets 4.5:1 for text "Up to 17 pts".
- **Fix:** On cream, three text levels can't all pass: the lightest passing value, `#706a62` (4.57:1 on the Paper sidebar), is almost the same as `--fg-muted` (`#6c675f`). So:
  - Use two text levels for text (`fg` and `muted`). Swap `text-subtle` for `text-muted` wherever it colours words.
  - Keep `--fg-subtle` for icons, borders and disabled states only.
  - In dark themes, `--fg-subtle: #8f8b84` reaches 4.90:1 on the Charcoal surface and 4.61:1 on `--surface-2`, and still reads as different from muted (`#a19d95`).

### 3. Some controls are smaller than the minimum

- **What:**
  - Desktop: the collection-tree chevron is **16×16** (`size-4`, `src/components/layout/Sidebar.tsx:104`), below the 20 pt desktop minimum.
  - Phone: the highlight colour filters are **20×20** (`src/features/reading/ReaderPanels.tsx:455`) and `Switch` (`src/components/ui/index.tsx`) is **20×36** with no `max-md:` enlargement. Both are below the 28 pt mobile minimum.
- **Why:** `accessibility.md › Mobility`: desktop default 28×28, minimum 20×20; mobile default 44×44, minimum 28×28.
- **Fix:** Give these the same `max-md:size-11` treatment the other controls already have. On desktop, make the chevron `size-5` with a negative margin so the row doesn't shift. Make the whole Settings row toggle its switch, so the row becomes the target.

---

## Improvements

### High

**Input boundaries and the off switch almost disappear in light mode.**
- **What:** The field border `#e5e0d6` on white is 1.32:1 (dark: `#2b2b31` on `#1e1e22`, 1.18:1). The off-switch track `--border-strong` (`#d6cfc2`) against its white knob is 1.55:1.
- **Why:** `accessibility.md › Vision` asks for contrast on text and icons. Applying a 3:1 floor to control edges is my judgment, based on WCAG's non-text contrast rule (1.4.11).
- **Fix:** Use an off track of about `#8f897f` (3.47:1 against white). Give fields a stronger border or a `--surface-2` fill so they don't rely on `shadow-sm` alone.

**macOS: the Mac build has no real menu bar.**
- **What:** Tauri adds only its default menu. Import, Search, Toggle Sidebar, Settings and every reader command are reachable only from inside the window.
- **Why:** `the-menu-bar.md › Best practices`: "Support the default system-defined menus". `designing-for-macos.md › Best practices`: use the menu bar for "all the commands" people need. `settings.md › Desktop (macOS)`: put a Settings item in the App menu, opened with ⌘,.
- **Fix:** Build a `Menu` in `src-tauri/src/lib.rs`:
  - BookShelf › Settings… (⌘,)
  - File › Import Files…, Import Folder…, New Note
  - View › Show Sidebar, Find, Zoom In / Out, Enter Full Screen
  - Go › Dashboard, Library, Notes, Collections

  Each item emits an event that the existing `useShortcut` handlers already respond to.

**macOS: the app shows "Ctrl" to Mac users.**
- **What:** The `Kbd` hint in the search field reads Ctrl K, and every tooltip says Ctrl+B, Ctrl+D and so on, though `matchesShortcut` already accepts ⌘ (`src/hooks/index.ts`). Some defaults in `DEFAULT_SHORTCUTS` (`src/stores/settings.ts`) also clash on the Mac: Ctrl+[ and Ctrl+] are Back and Forward there, F11 is the system's Show Desktop key, and full screen is ⌃⌘F.
- **Why:** `the-menu-bar.md › Best practices`: support the standard keyboard shortcuts people already know.
- **Fix:** Show ⌘ (and ⌥, ⇧) on macOS when formatting shortcuts, and remap those three keys on the Mac.

**One action has five entry points and four names.**
- **What:** Adding documents appears as:
  - Sidebar: **Import Documents** (filled accent, on every screen)
  - Top bar: a **+** button labelled "Add books"
  - Dashboard: **Add books** (filled accent)
  - Command palette: **Import documents…**
  - Menus: **Import files…**

  On the Dashboard, three filled accent buttons (Import Documents, Add books, Continue) compete for attention.
- **Why:** `writing.md`: one name per action through the whole flow. `branding.md › Best practices`: use the accent "intentionally for primary actions or status indicators."
- **Fix:** Call it **Add Books** (or **Import**) everywhere. Make the sidebar button the secondary style, or remove it and keep the top-bar **+** and the empty-state call to action. That leaves Continue as the one accent-filled button on the Dashboard.

### Medium

**There's an in-app theme switch, and Eye Comfort duplicates a system feature.**
- **What:** The top bar has a Light/Dark/System menu and an Eye Comfort toggle, and the reader toolbar repeats both. The default is System, which is good.
- **Why:** `dark-mode.md › Best practices`: "Avoid offering an app-specific appearance setting." `settings.md › Best practices`: don't rebuild systemwide options, and Eye Comfort is Windows Night light or macOS Night Shift again.
- **Fix:** Take both out of the top bar and leave them in Settings. Reading themes (Sepia, True Black) are part of reading, so they belong in the reader's Aa panel.

**The reader toolbar is crowded.**
- **What:** It holds 12 controls. Several glyphs are unclear without the tooltip (headphones, T, eye-slash, moon).
- **Why:** `toolbars.md › Best practices`: "Choose items deliberately to avoid overcrowding," and add a More menu for less important actions.
- **Fix:** Keep Back, Contents, Find, Read Aloud, Aa, Bookmark and the right panel. Move rotate, eye comfort, theme and full screen into a More (…) menu.

**The sidebar overlaps itself.**
- **What:** It has 8 top-level items. Currently Reading and Favorites are filters of My Library. Dashboard already shows "This week", "At a glance" and reading activity, which repeat Statistics and Reading History. Collections is both a nav item and a section header below it.
- **Why:** `sidebars.md › Best practices` suggests letting people customise the sidebar and grouping hierarchy with disclosure controls.
- **Fix:** Library (with Reading and Favorites as saved filters or tabs), Notes, Collections (the tree only), and Insights (History plus Statistics).

**Settings and the update badge sit at the bottom of the sidebar.**
- **What:** An available update is shown only as a 6 px accent dot on the gear icon.
- **Why:** `sidebars.md › Desktop (macOS)`: "Avoid putting critical information or actions at the bottom of a sidebar." `feedback.md › Best practices`: make all feedback accessible.
- **Fix:** Show updates as a labelled pill or a one-line banner in the top bar.

**Highlight filters are told apart by colour alone.**
- **What:** All + 5 dots have aria-labels but no visible names or tooltips. Red and green are a classic colour-blind pair.
- **Why:** `accessibility.md › Vision`: "Convey information with more than color alone."
- **Fix:** Add tooltips and per-colour counts. Optionally let people name colours ("Yellow · Key idea").

**Capitalisation is mixed on the same screens.**
- **What:** "Import Documents", "Currently Reading", "Notes & Highlights" and "Reading History" (title case) appear next to "Add books", "New note", "See all", "Keyboard shortcuts" and "Data & backup" (sentence case).
- **Why:** The skill's writing rule says to use one convention per screen; mixing them on one screen is a finding.
- **Fix:** Pick one style. For an app that also ships on Windows and Android, sentence case everywhere is the simplest choice that stays consistent.

### Low

- On phones the reader subtitle drops to **10 px** (`src/pages/Reader/index.tsx:867`), below the 11 pt mobile minimum (`typography.md › Ensuring legibility`).
- Collection document counts in the sidebar appear only on hover (`opacity-0 group-hover:opacity-100`).
- Imported metadata leaves stray characters, for example "Andy Weir;" in the reader header. Trim trailing separators when importing.

---

## Craft notes

**High: the light theme is a common template.** Warm cream (`#f7f5f0`), a serif (Source Serif 4) and a terracotta accent (`#b5562f`) is one of the most common generated-UI looks. Paper suits a reader, so the reason is real, but the execution is the stock one. The serif also leaks into chrome: dialog titles, empty-state titles, the drop overlay, the avatar initial and the wordmark.

- Keep paper. Keep the serif for page titles, the greeting and reading content.
- Return dialog titles and empty states to Inter.
- Choose a default accent drawn from books themselves, such as bookcloth blue or ink, or keep terracotta but use it only for progress and the primary button. The existing Ink and Plum options already look less generic than the default.

**The signature is right, so protect it.** The cover grid, the generated covers with format labels, and the Continue hero are the identity. Rather than giving the chrome more colour, let it recede further.

**One accessory to remove:** the six-tile "At a glance" row on the Dashboard. It repeats Statistics, and it shows a row of zeros to new readers.

---

## What works

Keep these through the next iteration:

- Semantic colour tokens, with every palette's `--fg-muted` passing (5.15 to 7.24:1).
- Reduced motion handled everywhere, including view transitions, PDF zoom and Sonner toasts.
- Full mirroring for RTL (`--inline-sign`, logical properties, `bdi` around mixed-direction text).
- A user text-size setting (90 to 125%) that also scales pixel-sized utilities.
- Phone layouts that grow controls to 44 px (`max-md:size-11`, `max-md:min-h-11`).
- Removal with **Undo** in a toast instead of a confirmation dialog (`src/features/undoRemoval.ts`).
- Empty states that tell you what to do next, for example "Select text in the document to highlight it."
- A command palette that combines navigation and actions.
- Native window chrome on macOS, with Windows-11-style caption buttons only on Windows.
- Default theme set to System.

---

## Platform notes

- **Windows:** the own-drawn title bar and caption buttons are well done. Apple's menu bar and ⌘ findings don't apply here; the contrast and target-size findings do.
- **macOS:** add the native menu, show ⌘ in shortcut hints, and open Settings with ⌘, from the App menu.
- **Android:** the bottom tabs plus a **More** drawer is the pattern `tab-bars.md › Best practices` advises against ("Avoid overflow tabs"). Material accepts a modal navigation drawer, so this is fine if Android deliberately follows Material, but record it as a choice. Text at 13 px is well under the 17 pt mobile default. Consider a phone-only base of 15 to 16 px for list rows.

---

## Suggested order of work

1. **Accessibility:** solid focus ring; two-level text colours with the passing dark `--fg-subtle`; larger chevron, highlight filter and switch targets; field and switch boundaries.
2. **Conventions:** macOS menu bar, ⌘ shortcut labels and Mac key remaps; move the theme and Eye Comfort toggles out of the top bar.
3. **Structure and copy:** one name and fewer entry points for adding books; a slimmer sidebar; one capitalisation style; visible update status.
4. **Craft:** serif only for display and reading; reconsider the default accent; drop the "At a glance" row.
5. **Polish:** phone reader subtitle size, hover-only counts, metadata cleanup.

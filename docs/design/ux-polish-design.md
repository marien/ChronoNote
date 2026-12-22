# UX polish: design document (December 2026)

**Status: approved by Marien on 2026-12-22 and built the same week, all five batches in one round (§556-§561).** All 21 proposals of the review were decided; the choices are
in section 1. This document is written for the session that builds it: it holds the exact values, the files, the
tests and the order. Do not re-ask the decisions in section 1.

- Review page with screenshots of the app before the change: [`ux-review-2026-12/index.html`](ux-review-2026-12/index.html)
  (measured on v0.40.5).
- Icon and logo drawings: [`ux-review-2026-12/icon-drawings.mjs`](ux-review-2026-12/icon-drawings.mjs), seen at real
  size in [`icon-drawings.png`](ux-review-2026-12/icon-drawings.png) (enlarged three times).
- Line numbers below are from commit `bda62720`; search for the selector if they have moved.

## 1. Decisions

| Id | Decision |
|---|---|
| L1 | App icon **B**: today's calendar page with a check, as a solid blue shape. This replaces §416's "white on black without colour". |
| L2 | One brand blue for app, icon and website. |
| T1 | **Cascadia Code everywhere**, so also in the note. Lines in the note become about 7 % wider; that is accepted. |
| T2 | No Arial: every control uses the app's fonts. No joined arrows in key labels. |
| T3 | Text sizes 12, 13, 14 and 20 only; weights regular and semibold only. |
| K1 | Undefined style names repaired, with a check in `npm run verify`. |
| K2 | One accent blue. |
| K3 | Readable `!` lines and amber in light; visible switches in both themes; lighter dimming in light. |
| C1 | Three kinds of button: main, standard, quiet. |
| C2 | **Windows order:** the action left, Cancel last on the right; Cancel is the blue default when the action loses something. |
| C3 | One selected row everywhere: grey with a blue bar at the left. |
| C4 | Choices get a neutral raised segment; filters are outlined pills with a check when on. |
| C5 | One focus ring, at normal strength; the box around the first Settings tab goes. |
| C6 | One header and one group heading for panes and dialogs. |
| C7 | New icons (search, calendar, week review, history, print, Zen, export); sentence case; "Sync Review" becomes "Calendar changes". |
| S1 | Settings in five tabs: General, Editor, Peek, Notes & sync, About. |
| S2 | Zero counts hidden in the status bar ("open" always stays); every click target at least 24 px high. |
| S3 | **Section titles semibold** in the note. |
| P1 | Phone controls at least 44 px to touch, list rows 48 px. |
| P2 | One bottom sheet: handle, title, cross; no Close footer. |
| P3 | No desktop leftovers on the phone. |

### Details filled in while writing this document

Marien approved the proposals above, not these finer points. They follow from the proposals; mention them in the
report of the batch that builds them, so Marien can object.

1. In **grayscale** mode the accent stays neutral (text colour on background colour), as it is today. Blue would add a
   hue to a mode that exists to have none.
2. The app icon is one drawing in one blue (`#0a74c2`) on every background. On the blue plate that phones need, it is
   reversed: a white page with a blue check.
3. Only `===` titles become semibold; `---` sub-section titles stay regular, so the two levels differ.
4. The conflict dialogs (`ConflictModal`, `SyncConflictsModal`, `DroppedNotesModal`) have no Cancel and keep their order.
5. Buttons in a dialog's footer are as wide as their label (at least 88 px) and stand at the right. On a phone they
   share the full width.

### Must not change

- Glyph and pill colours (§328), with the one exception in K3 (`--glyph-emphasis-color` in light).
- Width and line height of anything in the note: a pill or glyph keeps its width in `ch`, a line keeps its height.
- Row look of §433 beyond C3 (semibold selected line, day band), Peek's behaviour, the website's text, fonts and layout.
- What Enter and Esc do in every dialog.

## 2. Before starting

- **Wait for the reliability release** (branch `feat/reliability-core`). It touches the status bar, the save dialogs and
  the web app shell too. Start from `main` after it is merged, in an own worktree.
- One branch and one pull request per batch (section 9). Batches 1 and 2 go into the first beta, because T1 moves the
  text in every note.
- `css-literals`, `test-guard` and `tokens-page` guard this area. The literal counts must go **down**: lower the baseline
  with `node scripts/css-literals.mjs --update`, never by hand upwards. Regenerate `docs/design/tokens.html` with
  `node scripts/tokens-page.mjs`. Where a test asserts the old look, change the assertion, don't delete the test.

## 3. Foundations: colour (K1, K2, K3)

### 3.1 New tokens in `src/styles/01-tokens.css`

| Token | Dark | Light | Grayscale | For |
|---|---|---|---|---|
| `--accent-fill` | `#0a74c2` | `#0a6fc2` | `var(--text)` | main button, switch that is on, selected calendar day |
| `--on-accent` | `#ffffff` | `#ffffff` | `var(--bg)` | text on `--accent-fill` (4.9:1 and 5.2:1) |
| `--accent` | `#4cb2ff` | `#0a6fc2` | `var(--text)` | links, active tab line, slider, selection bar, pill outline |
| `--edge-control` | `#8a8a8a` | `#767676` | same | outline of a switch that is off (at least 3:1 on every surface) |
| `--surface-hover` | `color-mix(in srgb, var(--text) 8%, transparent)` | same | same | hover background, on any surface |
| `--row-selected` | `var(--surface-raised)` | same | same | selected row (C3) |
| `--scrim` | `rgba(0, 0, 0, 0.5)` | `rgba(0, 0, 0, 0.3)` | same | dimming behind dialogs and sheets |
| `--type-list` | `13px` | same | same | T3 |

The colour-mode values go in the `[data-color-mode="color"]` blocks (dark, light by system, light by choice: three
places), the grayscale values in `:root`. Define `--accent` once per block and remove `--tab-active-border`; its users
take `--accent`.

**`--selected-bg` / `--selected-fg`** mean two things today: accent and selected row. Go through every use: filled
accent becomes `--accent-fill` / `--on-accent`, a selected row becomes `--row-selected`, the current find match
(`.cm-searchMatch-selected`) becomes `--accent-fill` / `--on-accent`. Then delete both names.

### 3.2 Undefined names (K1)

| Undefined | Becomes |
|---|---|
| `--surface-hover`, `--accent` | defined above; drop the fallbacks |
| `--accent-fg` | `--on-accent` (with `--accent-fill` as its background, `03-editor.css:59`) |
| `--primary-accent` | `--accent` |
| `--text-primary` / `--text-secondary`, `--text-muted` | `--text` / `--muted` |
| `--surface-active`, `--surface-secondary`, `--bg-surface-elevated`, `--bg-hover` | `--surface-raised` |
| `--surface-sunken`, `--surface-input` | `--surface-canvas` |
| `--border-subtle` | `--edge-soft` |
| `--warn` / `--state-danger` | `--state-warn` / `--state-error` |
| `--type-ui` | `--type-list` |
| `--surface-base` | `transparent` (`04-status-bar.css:68`) |
| `--top-bar-height` | the literal `40px` it falls back to today (`08-toast-settings.css:4`) |

New guard `scripts/css-vars.mjs`, a step in `scripts/verify.mjs` and in the CI job that runs `css-literals`: every
`var(--x)` in `src/**/*.{css,svelte,ts}` must be defined in CSS, set through `style:--x` / `style="--x: …"` or
`setProperty("--x")`. A fallback does not excuse an undefined name, except for an allowlist of names that are only
sometimes set. Vitest cases: defined, undefined, undefined with fallback, set from Svelte, set from TypeScript, name
in a comment.

### 3.3 Readable colours (K3)

- Light, both blocks: `--glyph-emphasis-color` `#f08c00` becomes `#9a5b00`; `--state-warn` `#b5771f` becomes `#9a5b00`
  (5.4:1 on white, 4.9:1 on the chrome).
- Switch (`.toggle-switch-track`, `08-toast-settings.css:233`): off is a transparent track with a 1 px
  `--edge-control` outline and a thumb in `--edge-control`; on is `--accent-fill` with an `--on-accent` thumb. Size stays
  30 x 16. In `forced-colors`, on uses `Highlight`.
- `.overlay` and the phone's tab sheet use `--scrim`.
- Sliders (`AppearancePanel.svelte:362, 425`): `accent-color: var(--accent)`.

## 4. Foundations: text (T1, T2, T3, S3)

### 4.1 Font of the note (T1)

CodeMirror sets `font-family: monospace` on `.cm-scroller`, inside the `.cm-editor` that carries our `--font`.

1. **First check the installed app.** The review measured this in Chromium, not in WebView2. Read the real font over CDP
   (`CSS.getPlatformFontsForNode`) in a native test run. If the app already shows Cascadia, only the browser changes.
2. Add `.cm-editor .cm-scroller { font-family: var(--font); }` in `03-editor.css`, beside the existing rule.
3. **Switch joined characters off**, or `=>`, `==`, `!=` and `www` join in the raw text and the caret appears to jump:
   `:root { font-variant-ligatures: none; }`. Check that buttons and inputs inherit it. This also fixes the arrows in
   Shortcuts (T2).
4. Measure again what was tuned by eye against a font: the double rule (`.cm-setext-rule`, `51% ± 0.09em`), glyph
   boxes, the forward arrow, due pills, `actionTreeLines.ts`, the wrap indent, Peek's strip.
5. Phones and machines without Cascadia keep falling back as today. No font file is added.

### 4.2 Controls (T2)

In `01-tokens.css`, beside the reset: `button, input, select, textarea { font-family: inherit; }`. Then remove the
`font-family: var(--font-ui)` lines this makes redundant. Fields that hold note text (find, folder path, the raw
conflict view) keep `--font-mono`. Known cases: More menu, search, palette and Actions inputs, date box, week numbers,
phone title and subtitle, navigation labels, tab sheet and More sheet titles.

### 4.3 Sizes and weights (T3)

| Today | Becomes | Examples |
|---|---|---|
| 10, 10.5, 11, 11.5, 12, 12.5 | `--type-caption` (12) | week numbers, navigation labels, `?`, TODAY tag, counts, Peek labels |
| 13, and `.band` (12.5) | `--type-list` (13; 14 on the phone) | lists, tabs, chips, menus |
| 14, 15 | `--type-body` (14) | body text, buttons, `.modal-title`, phone title |
| 20 | `--type-subtitle` (20) | confirm dialog title, calendar's empty page |

- Exempt: drawn symbols that only happen to be characters (`.accessory-btn.token-btn`, the date picker's arrows, glyph
  sizes in the note) and the note's own font size setting. Give each a comment.
- Badges with a 10 px number (`.mobile-nav-badge`, `.mobile-tab-count`, the title bar's) go to 12 px in an 18 px badge.
- Weights 700, 800 and `bold` become 600. Weight 500 becomes 600 for a title or selected item, otherwise 400. The
  `--glyph-*-weight` tokens of the note stay.
- Peek has little room: check `peek-bar-layout.spec.ts` in Dutch and German at 100, 125 and 150 %.
- Lower the `fontSizes` baseline to the exempt cases, so a new literal size fails.

### 4.4 Section titles (S3)

`setextRule.ts` already finds the `===` rows. Add a line decoration `cm-section-title` on the line above one, also
when the caret is on the title or the underline (otherwise the weight flickers while editing). CSS:
`.cm-line.cm-section-title { font-weight: 600; }`. Only when the line above is a real title by the grammar's own rule
(`isTitleUnderline` and the title test that Section History uses). Test: the title's width and the line's height are
equal with and without the class, with a `(topic)`, an `@name` and an occurrence hint in it, at 100, 125 and 150 %.

## 5. Shared parts

### 5.1 Buttons (C1)

One set of classes in `06-modals.css`:

| Class | Look |
|---|---|
| `.btn` | 32 px high, padding 0 14, radius 4, `--surface-raised`, 1 px `--edge-strong`, 14 px |
| `.btn.main` | `--accent-fill` / `--on-accent`, 600, no border; hover `color-mix(in srgb, var(--accent-fill) 88%, black)` |
| `.btn.quiet` | no background or border until hover (`--surface-hover`) |
| `.icon-btn` | icons only, 28 x 28, quiet |

- Replace `.btn-primary`, `.dialog-btn(.accent)`, `.settings-btn(.primary/.quiet)`, `.find-action-btn`,
  `.telemetry-btn`, `.conflict-view-btn`, `.drawer-action-btn`, `.person-show-older-btn` and every `.icon-btn` that has
  a text label.
- At most one `.main` per dialog or pane. History's take-over bar shows one button per destination: the first is
  `.main`, the others standard.
- Peek's own small buttons and the title bar keep their size; they only take the new colours.

### 5.2 Order in dialogs (C2)

Change the order in the markup, not with CSS, so Tab follows what you see.

| Dialog | New order (left to right) | Blue and focused |
|---|---|---|
| Rename | Rename in N notes, Cancel | Rename is blue; focus stays in the field |
| Calendar changes | Sync, Cancel | Sync |
| Versions | Restore, Close | Restore is blue; focus as today |
| OneDrive folder | Select, Cancel | as today |
| Close with open actions (`SafetyModal`) | Close anyway, Cancel | **Cancel** |
| Unsaved scratchpads | Discard and quit / switch, Cancel | **Cancel** |
| Export, Move notes | unchanged, already right | unchanged |
| Conflict, Sync conflicts, Dropped notes | unchanged | unchanged |

Test per dialog: button order, which one has focus, and that Enter and Esc do what they did.

### 5.3 Selected row (C3)

- `.modal-item.selected`, `.action-row.selected`, the history list, week review, person view, `.onedrive-folder-row` and
  the suggestions list: background `--row-selected`, text unchanged, first line 600, and a bar
  `box-shadow: inset 3px 0 0 var(--accent)`. In `forced-colors` the bar becomes a `Highlight` outline.
- Delete the block that recolours glyphs and pills on a selected row (`06-modals.css:518-592`, from U5's F4), and
  `!important` where nothing needs it any more.
- Context menus have no selected state: hover and focus use `--surface-hover`.

### 5.4 Choices and filters (C4)

- `.segmented` (one choice of several): track `--surface-canvas`, 1 px `--edge-soft`, 2 px padding, radius 6; the selected
  segment `--surface-raised` with `--text` and 600, the others `--muted`; no dividers. Light: track `--surface-raised`,
  selected segment white with a 1 px `--edge-strong`. In `forced-colors` the selected one is `Highlight`.
- Filter pill (on or off): radius 999, 1 px `--edge-strong`, `--muted`; on: 1 px `--accent`, `--text`, and a check in
  front. Keep `aria-pressed`.
- Check the narrow docked Actions pane in Dutch and German: the check makes the pill about 16 px wider.

### 5.5 Focus ring (C5)

- `01-tokens.css`: change `:is(…):focus-visible` to `:where(…):focus-visible`, and add `.btn` and `.segmented-option` to the
  list. `#top-bar` and `#status-bar` inside `:is()` gave the whole rule the strength of an id.
- After that, a component's own `box-shadow` can win from the ring. Fix those one by one; delete the copies
  (`.btn-primary:focus-visible`, `.dialog-btn:focus-visible`, the second `.segmented-option:focus-visible`).
- Test what is drawn, not the class: open Settings and read the first tab's computed `box-shadow` (none), press Tab and
  read it again (the ring). Then Tab through every dialog and check that each focused control has a visible ring that is
  not cut off by its container.

### 5.6 Headers and headings (C6)

- New component `PaneHeader.svelte` for every pane, dialog and sheet with a title: 44 px high, icon 16 in `--muted`, title
  14 px 600, optional count, then icon buttons (own actions, `?`, close). Used by Actions, Section history, Week review,
  Person, Shortcuts, Settings, About, Calendar changes, Versions, Rename and the conflict lists.
- **Actions** gets the title "Actions" with its icon; Copy, `?` and close stay in the header; the filter box moves to the
  row below, above the scope row. Opening Actions still puts the caret in the filter box. This costs one row of list; on
  a narrow docked pane that is accepted.
- **Search and the palette** keep the input as their header, at the same 44 px.
- Week review's arrows become plain `.icon-btn`.
- `.modal-group-header` takes the look of `.band`: 13 px 600, `--text`, sentence case, no `text-transform`. Use one class
  for both. `MODAL_HEADER_ROW_HEIGHT` (29, `virtualList.ts`) must match the drawn height.

### 5.7 Icons and wording (C7)

Copy the drawings from `icon-drawings.mjs` to `src/lib/icons/paths.ts`. `date-note`, `search` and `section-history` are
replaced; `week-review`, `print`, `zen` and `export` are new names, used in the More menu, the pane headers and the
palette instead of `actions`, `tab-scratch`, `maximize` and `external`. Set the whole set's stroke to 1.5 and compare
it at 100 % and 125 %; if the remaining icons look thin next to text, redraw those on the same grid rather than going
back to 1.75.

New wording. Dutch is given here where it changes; the other five languages need the renamed titles translated and get
an open check for a native speaker.

| Key | English | Dutch |
|---|---|---|
| `calendarSyncReview.title`, `.ariaLabel` | Calendar changes | Agendawijzigingen |
| `settings.tabs.notesAndSync` | Notes & sync | (same) |
| `settings.oneDrive.sectionLabel`, `syncHealth.title` | OneDrive sync | OneDrive-synchronisatie |
| `settings.oneDrive.connectMicrosoftAccount` | Connect Microsoft account | (same) |
| `settings.oneDrive.safariTip.label` | Safari tip: | (same) |
| `settings.notesLocation.sectionLabel` | Notes location | (same) |
| `shortcuts.modal.title` | Shortcuts & symbols | (same) |
| `shortcuts.modal.tab.glyphs` | Symbols | (same) |
| `actionDrawer.footer.forwardToToday` | Forward to today | (same) |
| `commandPalette.line.set*` | Set line/selection to open, done, deferred, won't do, to discuss, discussed, not discussed | … instellen op open, voltooid, doorgeschoven, vervallen, te bespreken, besproken, niet besproken |
| `statusBar.allActionsTooltip` | Show all actions | Alle acties tonen |
| `unsavedScratchpads.title` | Unsaved scratchpads | Niet-opgeslagen kladblokken |
| `unsavedScratchpads.confirmDiscardQuit` / `Switch` | Discard and quit / Discard and switch | Weggooien en afsluiten / Weggooien en wisselen |
| `migrateNotes.title`, `.ariaLabel` | Move notes to OneDrive | (same) |
| `migrateNotes.body.afterCount`, `.keepSeparate` | browser storage (lower case) | (same) |
| `syncConflicts.tab.thisDevice` | This device | Dit apparaat |
| `syncHealth.syncNowLabel` | Sync now | (same) |
| `syncHealth.openSettingsButton` | Open settings | (same) |
| `oneDrivePicker.rootBreadcrumb` | OneDrive root | (same) |
| `oneDrivePicker.title`, `.ariaLabel` | Select OneDrive notes folder / Select OneDrive folder | (same) |
| `mobileTabDrawer.newScratchpad` | New scratchpad | Nieuw kladblok |
| `mobileTabDrawer.openDateNote` | Open date note | (same) |

`error.oneDriveNoPendingSession` quotes the connect button: keep the two equal. Labels built from a count are functions
with an argument and were not in this scan: look through those too. The example "Weekly Sync" is a meeting name and
stays. "Settings" as the name of the window keeps its capital in a sentence.

## 6. Desktop screens

### 6.1 Settings (S1)

| Tab (`value`) | Holds |
|---|---|
| General (`general`) | theme, pure black, language, dates in tabs and lists, show status bar, what opens at start |
| Editor (`editor`) | font size, line spacing, text width, spell check and its languages, glyph colours, hint after section titles, your name in minutes |
| Peek (`peek`) | today's Peek group; desktop only |
| Notes & sync (`calendar`) | the rest of today's tab: OneDrive, notes location, calendar, phone companion, data |
| About (`about`) | unchanged |

- Split `AppearancePanel.svelte` into `GeneralPanel`, `EditorPanel` and `PeekPanel`. The default is `general`. Keep the
  value `calendar`, because `settingsInitialTab` and `openSettingsOnNotesFolder` use it.
- A tab with one group shows no group heading. "Your name in minutes" gets the group "Minutes".
- A description is one line at 125 % in Dutch. Move the rest to the guide and end the line with "More in the guide".
- Dutch: Algemeen, Editor, Peek, Notities & sync, Over.
- Five tabs must fit at every width in every language (`settings-wide-fonts.spec.ts`); on a phone the strip may scroll
  sideways.
- Update the paths in `website/guide.html` (lines 180, 316, 450, 463), `docs/spec.md` (268, 343, 394, 410-418, 577, 967,
  1030), `README.md:37` and in the interface texts that name a tab.

### 6.2 Status bar (S2)

- `#stat-forwarded` and `#stat-closed` only render above zero, as `#stat-due` already does. `#stat-open` always renders.
- Every button in the bar fills the bar's height, with a minimum of 24 x 24: counts, folder, conflicts, `?`. The bar
  itself must not grow (measure it before and after).
- Also at least 24 high on desktop: week review's arrows and "from earlier weeks", segmented controls, history's date
  chips.

## 7. Phone and web app

"Phone" is the existing rule: `(pointer: coarse)` and at most 600 px wide.

### 7.1 Touch (P1)

| Control | Today | Becomes |
|---|---|---|
| List rows in Actions and week review | 36 | 48: `ACTION_ITEM_ROW_HEIGHT_MOBILE` in `virtualList.ts` and the CSS together |
| Segments and filter pills | 22 / 32 | 44 to touch, drawn 36 |
| Month arrows, week arrows | 22 x 22, 26 x 20 | 48 x 48 |
| Days in the calendar | 32 | cells 44 high and a seventh of the width, circle drawn 36 |
| Settings tabs | 31 | 48 |
| Close and other header buttons | 26-38 | 48 to touch |
| Accessory bar | 44 x 40 | 44 x 44 |

Use an invisible `::after` for the larger area where the drawn shape stays small, and make sure neighbouring areas do
not overlap. The calendar sheet must still fit without scrolling at 360 x 640. New test in `mobile-ergonomics.spec.ts`:
on every phone screen, each visible control's touch area is at least 44 px high, and no two overlap.

### 7.2 Sheets (P2)

Handle, `PaneHeader` with title and cross, content; radius 16 at the top (keep the one value); `--scrim`, no blur.
Settings, Shortcuts and About lose their Close footer. `MobileTabDrawer` uses this sheet with normal 48 px rows, the
C3 selection for the active tab, and its two buttons as standard `.btn`. Swiping down (`sheetSwipe.ts`) and the
Android back button keep working.

### 7.3 Leftovers (P3)

- Hide "Show status bar" on the phone.
- The menu item reads "Symbols" on the phone and opens that tab. As soon as a key with Ctrl or Cmd has been pressed in
  this session, there is a keyboard: then it reads "Shortcuts & symbols" and opens on the shortcuts.
- `webapp-src/public/manifest.webmanifest`: `background_color` and `theme_color` `#252526`, equal to the dark bars and to
  `webapp-src/index.html`.

## 8. Logo and website (L1, L2)

- Build `logoB()` into `appIconGeometry.ts`: `appIconInner`, `appIconSvg` and `appIconPlateSvg` keep their names. Constants
  become `APP_ICON_BLUE` (`#0a74c2`) and `APP_ICON_MARK` (`#ffffff`). The plate is blue with the reversed drawing (page
  white, rule and check blue) at 0.6. Update `appIconGeometry.test.ts`: whole-pixel edges up to 64 px, no keyline.
- Look at every size of the .ico enlarged before committing (16, 20, 24, 30, 32, 36, 40, 48, 64), on `#202020` and on
  `#eef1f5`. The blue is 3.3:1 on the dark taskbar and 4.3:1 on the light one.
- Run `node scripts/build-icons.mjs` (desktop, web app, favicons, header logo, master) and
  `node scripts/build-og-image.mjs`. Change the title text of the master drawing; its file
  name (`icon-A-master.svg`) stays, because older changelog entries link to it.
- Check that the dev build's marker (§458) is still easy to tell apart from the released icon.
- Website (`website/style.css:207`): `.btn.primary` becomes `--blue` with `--on-blue`, hover 12 % darker. Nothing else
  changes there. The app's screens drawn on the site follow the new look where they show it.
- Windows caches icons: after installing, an old icon on the taskbar is not a bug until the shortcut is renewed. An
  installed web app updates its icon in its own time.

## 9. Batches

| Batch | Holds | Release |
|---|---|---|
| 1. Repairs | T1, T2, K1 with its guard, C5 | beta 1 |
| 2. Foundations | T3, K2, K3, S3 | beta 1 |
| 3. Shared parts and desktop | C1-C4, C6, C7, S1, S2 | beta 2 |
| 4. Phone | P1-P3 | beta 2 |
| 5. Logo and site | L1, L2 | beta 3, then the monthly stable |

Per batch:

1. `npm run verify`, then the full Playwright suite, and the layout specs with Windows fonts
   (`E2E_WINDOWS_LAYOUT=1`). Batches 1, 2 and 5 also `npm run test:native`.
2. Take the gallery before and after (`VISUAL_GALLERY=1`, `tests/e2e/visual-gallery.spec.ts`) in Marien's setup (dark,
   Dutch, 125 %), light, and phone. Look at every pair, also in grayscale and pure black.
3. One changelog entry per decision group, with a line under `docs/open-checks.md` for what Marien has to see. T1, C2, S3
   and L1 each get their own line: they change something Marien uses all day.
4. Update `docs/spec.md` and `website/guide.html` where they describe what changed.

## 10. Done when

- No text in the interface renders in Arial, and the note and panes render in the same font (checked with the platform
  font over CDP on each gallery screen).
- `css-vars` passes; `css-literals` holds only the exempt sizes.
- Every dialog follows the table in 5.2, and has at most one main button.
- axe finds no contrast error in light or dark on any gallery screen.
- Every phone control is at least 44 px to touch; every desktop control at least 24 px.
- The nine icon sizes have been looked at on both backgrounds.

## 11. Seen, not decided

Found in the review but not put to Marien. Don't build them along; raise them if a batch comes across them.

- `--text-tertiary` on `--surface-raised` is 3.9:1 in dark and 3.7:1 in light; `--state-error` in dark is 4.0:1 on dialogs
  and 3.5:1 on raised surfaces. If axe reports these in section 10, `#a3a3a3` / `#666666` and `#e8857d` pass.
- The phone's Actions list shows ISO dates while the title says "Today".
- A real phone, the installed web app and Mica on the desktop were not part of the review.

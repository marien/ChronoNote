# Design notes

## UX polish (December 2026)

**[`ux-polish-design.md`](ux-polish-design.md)** — approved 2026-12-22, not built: one set of fonts, sizes, colours,
buttons, selected rows, headers and phone sheets for the whole app, Settings in five tabs, and a solid blue app icon.
All 21 decisions with exact values, files, tests and five batches; to be built after the reliability release. The
review it came from, with screenshots: [`ux-review-2026-12/index.html`](ux-review-2026-12/index.html).

## One index of all notes (R1)

**[`notes-index-design.md`](notes-index-design.md)** — in progress (started 2026-11-15 by Fable, finished by Opus):
one store of per-note entries (`NoteEntry`, derived facets remembered per entry) with a single rule for laying open
tabs over the disk text, loaded lazily, replacing the views that each read and split every note themselves. Six
migration slices S1-S6 that change no behaviour; the open points are in its section 8.

## Mobile companion through OneDrive (outbox and inbox)

**[`mobile-companion-design.md`](mobile-companion-design.md)** — decided 2026-10-29 (Marien's answers in §13):
preparing meetings on a restricted corporate device that allows Microsoft's own apps, with a Power App and without
an app registration. The app reads the notes and
`.agenda.json` through flows (display only); ChronoNote's `.chrononote-mobile/outbox.json` holds only an index of
earlier meeting occurrences and request results, written at start, after inbox runs, at day change and when the
window's meetings change (new section titles, agenda changes), never for an ordinary edit. The app writes proposals
(add a line, change a state) to `inbox.json`; ChronoNote applies what still fits and holds conflicts for review. One
writer per file; desktop only; phased.

## Due dates on actions (feature review B2)

**[`due-dates-design.md`](due-dates-design.md)** — approved 2026-10-23: an optional `by:YYYY-MM-DD` in an
action line (typed as `by:fri`, `by:tomorrow`, `by:+3`, rewritten to the full date when the caret leaves the line),
drawn as a pill that turns amber on the day and red once late; a "By due date" view in the Action Drawer and an
"N overdue" item in the status bar across all notes. No storage change, no notifications. Build plan in three slices.

## Refactoring review (October 2026)

**[`refactoring-review-oct16-2026.md`](refactoring-review-oct16-2026.md)** — approved 2026-10-16:
review of an external agent's 8 refactoring tasks against the code. Phase A: remove dead OneDrive
error codes, one derived sync-status store, a shared Vite version helper. Phase B: one storage
conformance case table run against `storage.rs`, the mock and the web backend. Release-in-CI decided
against for now (stays local); command-registration split, async theme load and a CodeMirror adapter rewrite dropped.

## Agenda: Notification pip, ad-hoc calls, silent empty-note sync, and startup tab preference

**[`agenda-pip-adhoc-startup-spec.md`](agenda-pip-adhoc-startup-spec.md)** — pitched 2026-10-01:
specifies four integrated enhancements for calendar workflow and startup ergonomics:
1. **Notification Pip on Sync Button**: Visual monoline badge dot on the calendar sync button (and More popover) when `.agenda.json` has new, removed, or reordered meetings relative to the active note.
2. **Ad-Hoc Calls**: Non-calendar Setext sections starting with `'` (or `’`) that are ignored during agenda reconciliation and preserved in place in the section stream.
3. **Empty Note Silent Auto-Sync**: Automatically populates meetings and focuses the cursor on line 3 when opening a blank daily note with calendar sync enabled.
4. **Startup Tab Preference**: User setting allowing the first launch of the day to either always open Today (default) or restore the last opened note unless Today already has notes or meetings.

## Date Picker: Container model & agenda indicator redesign

**[`datepicker-bounding-box-spec.md`](datepicker-bounding-box-spec.md)** — approved 2026-09-30:
replaces the date picker's legacy 3px completion dots and addresses Gestalt proximity ambiguity
when displaying external calendar commitments (`.agenda.json`). Establishes a 4-tier Container Model
calibrated along an intuitive intensity sequence ($\mathbf{D} \to \mathbf{C} \to \mathbf{A} \to \mathbf{B}$):
- **State D (Empty)**: flat, no box (`35%` opacity muted text).
- **State C (Agenda Only)**: dashed bounding box (an unfilled placeholder/reservation slot waiting to be drafted).
- **State A (Notes Settled)**: solid neutral chip (`var(--surface-raised)`), indicating note is physically recorded.
- **State B (Open Actions)**: neutral chip with an accent border (`1.5px solid var(--state-warn)` in Color, red in Legacy, crisp solid white in Grayscale), making open actions the strongest priority without overwhelming background fills.
Includes full theme parity across Color, Legacy, Grayscale, and Pure Black OLED, with accessible ARIA labeling and single-pass batch date loading.
Interactive prototype: [`datepicker-first-principles-proposals.html`](datepicker-first-principles-proposals.html).

## Action Drawer: Mobile portrait layout & ergonomics

**[`action-drawer-mobile-design.md`](action-drawer-mobile-design.md)** — pitched 2026-09-27:
reclaims horizontal reading space in `ActionDrawerModal` on mobile portrait viewports
(360px–420px). Hides zero-utility line numbers (`.item-tag`) and non-collapsible section
breadcrumbs (`.item-breadcrumb`), expanding available action text from ~100px (~12 chars)
to ~320px–350px (~45 chars). Evaluates and decisively rejects horizontal scrollbars on
touch due to vertical momentum scroll-trapping and tap-to-jump latency. Outlines single-line
truncation vs. 48px touch-target two-line wrapping.

## Multilanguage support (English, Dutch, German)

**[`i18n-roadmap.md`](i18n-roadmap.md)** — pitched 2026-09-25: English/
Dutch/German UI translation for the desktop app and web app, following
the system language by default with a Settings override
(`LanguageMode`, mirroring the existing `ThemeMode` pattern exactly).
Hand-rolled TypeScript dictionaries (no new runtime dependency),
compile-time-enforced completeness via `satisfies Dictionary`, and
`Intl.DateTimeFormat` for month/weekday names instead of translated
arrays. Keyboard shortcuts are unaffected by design — they're already
keyed by physical `KeyboardEvent.code`, not by displayed label. The
marketing website and Rust-originated error strings are explicitly out
of scope for this pass.

**Phase 1 foundation implemented, 2026-09-26 (§219 in
`docs/CHANGELOG.md`)** — the full plumbing and the `src/lib/i18n/`
mechanism, proven end to end through the new Language control in
Settings. The large mechanical sweep across the rest of the app's
strings hasn't started; `nl.ts`/`de.ts` need native/fluent review before
release. Also fixed along the way: Playwright never pinned a browser
locale, so the exact same spec could render in a different language in
CI than on a contributor's own machine — now pinned to `en-US`.

## Section History: browse occurrences in context, carry lines forward

**[`section-history-browse-and-carry-forward-roadmap.md`](section-history-browse-and-carry-forward-roadmap.md)**
— pitched and **implemented 2026-09-24 (§211)**: replaces the drawer's flat,
de-contextualized action list with full glyph-rendered occurrence browsing
(every occurrence gets the old "Previous occurrence" pane's treatment, not
just the nearest one), plus selecting one or more lines to carry them
forward — to today, the next occurrence, or wherever the drawer was opened
from — by reusing (and generalizing) `commitCopyForward` (#66).

## Merged title bar + top bar

**[`titlebar-merge-roadmap.md`](titlebar-merge-roadmap.md)** — pitched
2026-09-13: replace the native OS title bar and the app's own `#top-bar`
with one merged bar (app icon, tabs, then custom minimize/maximize/close),
Notepad-style. The notes folder name moves to the status bar. Four key
decisions confirmed up front (one merged row; accept losing Windows 11's
Snap-Layouts hover flyout; folder name in the status bar's left zone,
lowest priority; keep "ChronoNote - `<folder>`" as the OS-level taskbar
title). Desktop-only — the demo and web app keep today's plain top bar.

**Implemented (2026-09-13, §154 in `docs/CHANGELOG.md`)** — held out of
a release until Marien has tested the real native-window behavior
(dragging, edge-resizing, the visual shadow/rounded-corners question)
firsthand; nothing here is reachable from the automated test suite.

## 0.7 maturity roadmap

**[`maturity-0.7-roadmap.md`](maturity-0.7-roadmap.md)** — the plan for the
maturity release: a full UX/UI consistency review (findings A–L), the
iconography direction, and design specs for two proposed features (GitHub
update check; Microsoft 365 calendar import). Pitched 2026‑09‑11.

**Implemented and released, 2026-09-11 to 2026-09-15.** The UX/UI review
and icon set shipped as v0.7.0 (§127); the GitHub update check as v0.7.1
(§128). The Microsoft 365 calendar import sketched here was superseded
by a completely different design before it shipped — see the next entry.

**[`icon-system-0.7.html`](icon-system-0.7.html)** — the icon proposals
that go with it: three directions (A Ruled / B Cell / C Marks) for one
monoline SVG set replacing the emoji toolbar and modal headers, shown at
real render sizes in both glyph colour modes. Open in a browser. Distinct
from `icon-proposals.html` below, which is the older *app‑icon* study.

## Calendar sync

**[`m365-calendar-import-roadmap.md`](m365-calendar-import-roadmap.md)** —
pitched 2026-09-14: a Microsoft 365 calendar import via Entra OAuth2+PKCE
and Microsoft Graph. The reconciliation mechanism (§2.4 — title-matched
sections, reordered/created/removed-or-flagged, no sidecar file or ID) was
worked out directly with Marien and is the genuinely novel, load-bearing
part of the design.

**Superseded, 2026-09-15 (§162 in `docs/CHANGELOG.md`)** — the OAuth side
was fully built and beta-tested, then hit a real, unresolvable blocker
(the org's Entra admin consent requirement) and was parked. Marien then
asked for a completely different event source: a `.agenda.json` file in
the notes folder, kept up to date by an external process, with no OAuth,
no network call, and no Settings connection state at all. The
reconciliation engine described here carried over unchanged — only
§2.1–§2.3's "where do the events come from" layer was replaced. Shipped
as part of v0.9.0. The OAuth implementation itself never merged to
`main`; it lived and died on the `m365-reconciliation-engine` branch.

## App icon

The shipped icon (`src-tauri/icons/*`) through v0.4.x is a stock white clock on
the accent tile — generic, says nothing about notes or actions.

**[`icon-proposals.html`](icon-proposals.html)** — three directions, pitched
2026-09-08, each drawn from the app's own vocabulary and shown in both glyph
colour modes at Windows icon sizes. Open the file in a browser.

- **A — checkbox clock.** The `☐` open-action glyph with clock hands inside it.
- **B — the day's list.** A dated note card under its `===` rule, `☐` / `»` rows.
- **C — forward mark.** Just `»` (deferred) over a cursor tick.

Shared principle: the icon themes the way the app's glyphs do — neutral tile
always, mark is ink in grayscale mode / hue in colour mode. The OS icon is
static (regenerated with `npx tauri icon <master>`), so it ships as one
variant; only an in-app inline-SVG icon can follow the runtime setting.

### Decision (2026-09-08)

Ship **concept A** (checkbox + clock hands) as the OS icon, landing in
**v0.5.0** (§96).

### Redrawn (2026-09-11, v0.7.x)

Per the 0.7 iconography pass (`maturity-0.7-roadmap.md`, "the app icon
rejoins the family"), the OS icon is no longer its own unrelated mark —
it's now the same **dated page under its rule** the in-app "Open date
note" toolbar button uses (`src/lib/icons/paths.ts`, `"date-note"`), so
the taskbar icon and the toolbar button read as one thing.
[`icon-A-master.svg`](icon-A-master.svg) is still the 1024&nbsp;px master
(same file, redrawn in place — the checkbox-clock mark it used to hold is
still visible in git history) — a white knockout on the same accent tile
as before, only the mark itself changed. To regenerate the icon set:

```
npx tauri icon docs/design/icon-A-master.svg
```

That rewrites `src-tauri/icons/{32x32,128x128,128x128@2x}.png` and `icon.ico`.

### Untiled, pixel-fitted (2026-10-23, §416)

The tile is gone: a dark page with a white outline, rule, pins and check, inside a
thin dark keyline, so it fills the frame and reads on dark and light taskbars alike.
The geometry now lives in code, `src/lib/appIconGeometry.ts`, with whole-pixel
drawings for 16-64 px; `icon-A-master.svg` is generated from it. Regenerate every
icon file (desktop, web app, website and demo favicons) with:

```
node scripts/build-icons.mjs
```

Not `npx tauri icon`: it scales one master down and loses the pixel fitting.
If a neutral-tile / in-app themed variant is wanted too, the geometry is in
`icon-proposals.html` (concept A, grayscale + colour cells) — that file
documents the *pre-0.7* mark and is kept for history, not current.

## Web app

**[`webapp-roadmap.md`](webapp-roadmap.md)** — pitched 2026-09-12: a browser-storage
tier using IndexedDB as the third backend target (`WebBackend`, `main-webapp.ts`).
Allows testing and using ChronoNote directly from a browser without installation,
with manual export/import to bridge to the desktop app. Shipped as part of v0.8.0.

## Android app & OneDrive sync

**[`android-onedrive-roadmap.md`](android-onedrive-roadmap.md)** — pitched 2026-09-17:
a fourth target, bringing the same Svelte 5 + CodeMirror 6 frontend to Android via
Tauri 2 Mobile. Uses Microsoft Graph API for offline-first OneDrive cloud sync with
SHA-256 CAS conflict protection, paired with mobile touch ergonomics (Mobile Accessory Bar,
expanded 40px touch targets, scratchpad draft persistence, and a mobile tab drawer).
Includes multi-agent architectural invariants and contributor guidelines.

**Superseded, 2026-09-23** — the Android app itself was dropped in favor of
the PWA-installable web app, which already covers phone use with an
independent OneDrive engine (`webapp-roadmap.md`, §7.3 in `docs/spec.md`).
The mobile touch ergonomics (Mobile Accessory Bar, expanded touch targets,
mobile tab drawer) carried over unchanged, since they were always plain
Svelte components gated on `pointer: coarse`, not Android-specific.

## UI & UX refinements (v0.12 roadmap)

**[`ui-ux-refinements-v0.12-roadmap.md`](ui-ux-refinements-v0.12-roadmap.md)** — pitched 2026-09-20:
consolidated UI & UX design specifications for ChronoNote v0.12 compared to baseline v0.11.1.
Specifies dynamic fuzzy-search match highlighting in the Command Palette (`Ctrl/Cmd+K`), line-level editor
actions aligned with the #73 direct action state model, palette note data export, gentle visual muting for
resolved action lines (`.cm-line-resolved`), redesigned non-italic topic pills (`.glyph-topic`) with zero-shift
adaptive parentheses hiding, cross-platform distraction-free Zen Mode (desktop native fullscreen, web CSS transitions,
and mobile accessory bar preservation), full-screen drag-and-drop import for browser storage, comprehensive
modal dialog system modernization (4 standardized sizing tiers, responsive mobile overlay & sheet transitions,
universal touch close affordance `✕`, responsive multi-column layout reflow for History/Shortcuts/Conflicts, and
interactive palette legend filter chips), cross-platform UX polish (dynamic floating toast, Fitts's law hit-target expansion,
and dark mode surface luminance), calendar date completion heatmap (green/amber/muted dots), cross-file search
3-line context expansion & in-editor jump pulse, cloud sync health & telemetry popover dashboard, and canvas
typography sliders with pure black OLED dark mode.
Reviewed 2026-09-20: see the roadmap's §13 (corrections already applied, plus the decisions still open
before any implementation; recommended split into three releases).

**[`ui-ux-refinements-v0.12-mockup.html`](ui-ux-refinements-v0.12-mockup.html)** — companion
standalone interactive HTML mockup demonstrating the proposed v0.12 design system: monoline SVG icons,
resolved line muting, redesigned topic pills with interactive parentheses reveal, dynamic match highlighting,
Zen mode, drag-and-drop overlay, interactive calendar completion heatmap popover, anchored OneDrive sync
telemetry dashboard, dynamic editor typography sliders, pure black OLED mode, and an interactive Modal Dialog Studio
allowing live testing of modal size tiers, universal touch close headers, and mobile viewport responsive transformations.
Open in a browser.



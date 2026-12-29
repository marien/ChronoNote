# Open checks

Things that are built and tested automatically, but still need a person (or a later event) to confirm them. One list
instead of a "Not checked yet" note at the end of each chat (§411). An item leaves this list when it is confirmed (it
then gets a line in its CHANGELOG section) or found broken (it then becomes a fix). Newest first.

`npm run seen-check` keeps this list and the changelog's `**Seen by Marien:**` lines in step (from §479 on).

| Since | What to check | Where / how | Section |
|---|---|---|---|
| 2026-12-29 | 0.41.0 after the stable: on a phone (keyboard, sheets, long-press, symbols bar on one row) and in the installed web app on a laptop and a phone (cache `chrononote-webapp-shell-0.41.0`) | a phone and the installed web app | none (after-release check for the stable) |
| 2026-12-23 | On the phone: the text in the week review's rows is in the middle, and Settings has no hints about a tooltip or a right-click | the web app after the release with §564 | §564 |
| 2026-12-22 | **K2**: blue for what is chosen, red only for open actions: does it feel right in daily use, dark and light? | a build with §556, desktop and phone | §556 |
| 2026-12-22 | **T1**: the note is in Cascadia Code, lines about 7 % wider: pleasant to read, and tables still line up | a build with §556, desktop | §556 |
| 2026-12-22 | **S3**: section titles in the note are semibold, and nothing jumps while typing one | a build with §556, desktop | §556 |
| 2026-12-22 | **C2**: the action comes first and Cancel last in every dialog (Rename everywhere, Calendar changes, Earlier versions, closing with open actions): no wrong clicks out of habit? | a build with §557, desktop | §557 |
| 2026-12-22 | **S1**: you find each setting in the five tabs, and the Actions pane is fine with a title and one row less | a build with §558, desktop | §558 |
| 2026-12-22 | On the phone: everything is easy to tap, the calendar and due-date sheets fit, More says "Symbols" | the web app after the release with §559 | §559 |
| 2026-12-22 | **L1**: the blue icon on the taskbar, in the title bar, the Start menu and on the phone (Windows can show the old one until the shortcut is pinned again) | a build with §561; phone after the stable | §561 |
| 2026-12-22 | New and shortened strings of §557-§559 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (only the translations wait) |
| 2026-12-22 | The blue main button on the website | chrononote.mariendegelder.nl, after the stable | §560 |
| 2026-12-22 | About offers "Go back to version …"; Go back… and Go back now close ChronoNote and it reopens as that version, with the notes and settings as they were; then update again | after updating to a build with §555, desktop | §555 |
| 2026-12-22 | New strings of §555 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (only the translations wait) |
| 2026-12-22 | Put a file `2026-12-01-LAPTOP.txt` (an existing day, some other text) in the notes folder: the status bar shows a conflict copy, the window compares it with the note, Move to trash removes it | a build with §554, desktop | §554 |
| 2026-12-22 | New string of §554 ("… changed again meanwhile", and the lead of the conflict copies window) in German, French, Polish, Spanish and Italian needs a native speaker's look | `src/lib/i18n/locales/` | none (only the translations wait) |
| 2026-12-22 | A minute after the start: Settings → Notes & sync → Backup says today, your number of notes and "checked"; choose a second folder, the `.zip` is in it and opens in Explorer | a build with §551, desktop | §551 |
| 2026-12-22 | Restore: delete a note's file in Explorer, open Restore…, the note is there as Missing and ticked, Restore brings it back | a build with §551, desktop | §551 |
| 2026-12-22 | About → Health shows green lines with your own figures; the status bar shows nothing extra, or "N conflict copies" when `.chrononote-conflicts` has files; Show, Put over and Move to trash do what they say | a build with §552, desktop and web app | §552 |
| 2026-12-22 | New strings of §551-§552 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (only the translations wait) |
| 2026-12-22 | On the phone: update the web app, switch to airplane mode, open it: the notes are there | the web app after the release with §547 | §547 |
| 2026-12-22 | Ordinary days without a "Failed to save note" that stays; the red mark goes away by itself when OneDrive held a file for a moment | a build with §548, desktop | §548 |
| 2026-12-22 | Make a note's file read-only in Explorer, type in it, close ChronoNote: it asks "Not Saved Yet"; Close anyway, undo read-only, start: the text is back in the note | a build with §549, desktop | §549 |
| 2026-12-22 | Against the real OneDrive: a note created on the phone while the laptop creates the same day arrives with both texts; delete a note in OneDrive: it is in the phone's trash | the web app after the release with §550 | §550 |
| 2026-12-22 | New strings of §549-§550 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (only the translations wait) |
| 2026-12-21 | Paste from Word a list with `1.`, `1.1.` and indented `-` items: numbers, sub-numbers and indentation come along (#314); paste a link from a mail or web page: it arrives as `text (url)` (#320) | a build with §546, desktop or web app | §546 |
| 2026-12-05 | Docked Peek on the laptop screen stays docked when the docking station is connected (also after sleep) and disconnected again; unplugging the strip's own screen still floats it (#301) | work laptop with the dock, a build with §540; Copy diagnostics if not | §540 |
| 2026-12-08 | `1.) ` numbered items: Enter continues `2.) `, Tab / Shift+Tab nest and un-nest, a `1.)` list keeps its own numbering next to a `1.` list | v0.40.3, desktop or web app | §542 |
| 2026-12-08 | `-> ` draws a narrow arrow `→` in the same width as `=> `'s `➔`; `-> @name` and `-> # ` act like the `=>` forms (Actions view, Enter) | v0.40.3, desktop or web app | §543 |
| 2026-11-15 | New strings of §481-§486 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (the entries are seen; only the translations wait) |
| 2026-11-16 | New strings of §493-§498 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (the entries are seen; only the translations wait) |
| 2026-11-20 | New strings of §528-§529 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (only the translations wait) |

# Open checks

Things that are built and tested automatically, but still need a person (or a later event) to confirm them. One list
instead of a "Not checked yet" note at the end of each chat (§411). An item leaves this list when it is confirmed (it
then gets a line in its CHANGELOG section) or found broken (it then becomes a fix). Newest first.

`npm run seen-check` keeps this list and the changelog's `**Seen by Marien:**` lines in step (from §479 on).

| Since | What to check | Where / how | Section |
|---|---|---|---|
| 2026-12-05 | Docked Peek on the laptop screen stays docked when the docking station is connected (also after sleep) and disconnected again; unplugging the strip's own screen still floats it (#301) | work laptop with the dock, a build with §540; Copy diagnostics if not | §540 |
| 2026-11-15 | New strings of §481-§486 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (the entries are seen; only the translations wait) |
| 2026-11-16 | New strings of §493-§498 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (the entries are seen; only the translations wait) |
| 2026-11-20 | New strings of §528-§529 in German, French, Polish, Spanish and Italian need a native speaker's look | `src/lib/i18n/locales/` | none (only the translations wait) |

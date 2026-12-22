# Backup and health: design

Recommendations 4 and 5 of the resilience review (2026-12-22, both accepted). Desktop app only, unless it says
otherwise. Status: **approved by Marien on 2026-12-22 and built (§551, §552).**

## 1. Daily backup

**What happens, without any setup.** Once a day, a minute after the first start or at the day change, ChronoNote writes
all notes into one backup file in its own data folder on the computer, outside the notes folder and OneDrive. It then
reads the file back and compares every note with the original. Only a backup that passed counts as one.

- **In it:** all `YYYY-MM-DD.txt` files, `.chrononote-searches.txt` and `.chrononote-conflicts/`. Not in it: earlier
  versions and trash (they have their own 30 days), and settings.
- **Kept:** the last 30 days, then the newest of each month for 12 months, then the newest of each year for good. An
  unchanged day makes no new file. Five years of notes is about 2.5 MB per file, so about 120 MB at most.
- **Format:** a plain `.zip`, so Windows opens it without ChronoNote.
- **A second place (optional):** a folder you choose, for example a USB stick or a network drive. If it is not there,
  the backup is still made on the computer and the second copy follows when it is back.
- **Unreadable notes** never disappear quietly: the backup names them, keeps the older backups that still have them, and
  does not clean up any backup while a note is unreadable.

**Settings → Notes & Sync**

```
Backup
Last backup: today 08:14, 1,253 notes, checked
Also keep a copy in:  D:\ChronoNote backup            [Browse…] [Remove]
[Back up now]   [Restore…]
```

**Restore…** shows the backups by date. Pick one and it lists only the notes that differ from now:

| Note | Now | In the backup of 14 Dec | |
| :--- | :--- | :--- | :--- |
| 2026-12-03 | missing | 41 lines | restored by default |
| 2026-12-09 | 12 lines | 30 lines | tick to restore; the text of now is kept as an earlier version |
| 2026-12-15 | 8 lines | not in this backup | stays as it is |

Nothing newer is replaced without a tick, and a restore never deletes a note. "Compare" opens the same side-by-side view
as Earlier versions.

## 2. Health

**About → Health** (also in the command palette). One line per subject, green when there is nothing to do:

```
Notes           1,253 notes, all readable
Saving          no failed saves in the last 30 days, slowest 38 ms
Conflict copies 2 waiting                                            [Show]
Backup          today 08:14, checked                                 [Back up now]
Calendar        read today 08:13
```

In the web app: Sync (last one, waiting uploads, conflicts) instead of Backup and Calendar, and whether the browser
promised to keep the storage.

- **Conflict copies → Show** lists them with the day and first line: compare with the note, put lines over, or move the
  copy to the trash. Today they sit in a hidden folder without any list.
- **The status bar stays empty** unless something needs you: a note that cannot be read, no checked backup for 3 days,
  or a conflict copy. Then one item appears, and a click opens Health.
- **Private:** figures stay on the device, hold no note text, and are included only when you choose Copy diagnostics.

## 3. Decisions

| | Choice | Proposed |
| :--- | :--- | :--- |
| D1 | Backup on by default | yes, on the computer itself; the second place only when chosen |
| D2 | Conflict copies in the status bar | yes, while there is at least one |
| D3 | Restore works per note or for all notes | both, in the one list above |

## 4. Building it

1. Rust `storage/backup.rs`: write, verify, clean up, list, compare, restore; tests with damaged and half-written files,
   a full disk, an unreadable note and a missing second folder. The `zip` crate needs a version without open advisories
   (RUSTSEC-2026-0367..0369 concern zip 4.x); if there is none, notes are stored uncompressed in a zip written by a
   small own writer, since the format for that is simple.
2. Settings and Restore window, 7 languages.
3. `read_all_notes_at` returns the notes it could not read instead of only logging them; counters for saves.
4. Health page, conflict copies list, status bar item.

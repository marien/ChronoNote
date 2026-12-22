/** §551 / §552: mirrors `storage/backup.rs` and `storage/conflicts.rs`, with the backups held as plain notes. */
import type { MockBackend } from "../../mockBackend";
import type { CommandArgs, CommandReturn } from "../../../tauriCommands";
import type { BackupDifference, BackupStatus } from "../../../generated/tauri-types";
import { firstLineOf, freeTrashTime, isListedSyncedCopy, noteOfConflictCopy, noteOfSyncedCopy } from "../../../conflictCopyName";
import { formatISO } from "../../../date";
import { normalizeNoteText } from "../../../noteText";

export const NO_BACKUP: BackupStatus = {
  checkedMs: null,
  sinceMs: null,
  noteCount: 0,
  unreadable: [],
  error: null,
  secondMs: null,
  secondError: null,
};

const pathOf = (savedMs: number) => `/data/backups/${savedMs}.zip`;
const lineCount = (text: string) => (text.trimEnd() === "" ? 0 : text.trimEnd().split("\n").length);

export function runBackup(backend: MockBackend, { force }: CommandArgs<"run_backup">): CommandReturn<"run_backup"> {
  const now = Date.now();
  const s = { ...backend.backupStatus, sinceMs: backend.backupStatus.sinceMs ?? now };
  const isToday = (ms: number | null) => ms !== null && formatISO(new Date(ms)) === formatISO(new Date(now));
  if (force || s.error !== null || !isToday(s.checkedMs)) {
    const files = backend.listFiles();
    if (files.length === 0 && backend.backups.length > 0) {
      s.error = "folder-empty";
    } else {
      s.error = null;
      s.checkedMs = now;
      s.noteCount = files.length;
      s.unreadable = [...backend.unreadable];
      const notes = Object.fromEntries(
        files.filter((f) => !backend.unreadable.includes(f)).map((f) => [f, backend.dir().notes.get(f) ?? ""]),
      );
      const newest = [...backend.backups].sort((a, b) => b.savedMs - a.savedMs)[0];
      if (files.length > 0 && JSON.stringify(newest?.notes) !== JSON.stringify(notes)) {
        backend.backups.push({ savedMs: now, notes });
      }
    }
  }
  s.secondMs = backend.backupSecondDir ? now : null;
  s.secondError = null;
  backend.backupStatus = s;
  return s;
}

export function listBackups(backend: MockBackend): CommandReturn<"list_backups"> {
  return [...backend.backups]
    .sort((a, b) => b.savedMs - a.savedMs)
    .map(({ savedMs, notes }) => ({
      path: pathOf(savedMs),
      savedMs,
      sizeBytes: Object.values(notes).join("").length,
      secondOnly: false,
    }));
}

function notesIn(backend: MockBackend, path: string): Record<string, string> {
  const found = backend.backups.find((b) => pathOf(b.savedMs) === path);
  if (!found) throw new Error(`mock: no backup at ${path}`);
  return found.notes;
}

export function compareBackup(
  backend: MockBackend,
  { path }: CommandArgs<"compare_backup">,
): CommandReturn<"compare_backup"> {
  const then = notesIn(backend, path);
  const now = backend.dir().notes;
  const differences: BackupDifference[] = [];
  for (const filename of Object.keys(then).sort().reverse()) {
    const text = normalizeNoteText(then[filename]);
    const linesThen = lineCount(text);
    if (backend.unreadable.includes(filename)) {
      differences.push({ filename, kind: "unreadable", linesNow: 0, linesThen });
      continue;
    }
    const raw = now.get(filename);
    if (raw === undefined) {
      if (text.trim() !== "") differences.push({ filename, kind: "missing", linesNow: 0, linesThen });
      continue;
    }
    const current = normalizeNoteText(raw);
    if (current.trimEnd() !== text.trimEnd()) {
      differences.push({ filename, kind: "different", linesNow: lineCount(current), linesThen });
    }
  }
  const onlyNow = backend.listFiles().filter((f) => !(f in then)).length;
  return { noteCount: Object.keys(then).length, differences, onlyNow };
}

export function readBackupNote(
  backend: MockBackend,
  { path, filename }: CommandArgs<"read_backup_note">,
): CommandReturn<"read_backup_note"> {
  const text = notesIn(backend, path)[filename];
  if (text === undefined) throw new Error(`${filename} is not in this backup`);
  return normalizeNoteText(text);
}

export function restoreFromBackup(
  backend: MockBackend,
  { path, filenames }: CommandArgs<"restore_from_backup">,
): CommandReturn<"restore_from_backup"> {
  const then = notesIn(backend, path);
  const restored: string[] = [];
  const failed: string[] = [];
  for (const filename of filenames) {
    if (!(filename in then)) {
      failed.push(filename);
      continue;
    }
    const current = backend.dir().notes.get(filename);
    if (current?.trim() && !backend.unreadable.includes(filename)) backend.keepVersion(filename, current);
    backend.unreadable = backend.unreadable.filter((f) => f !== filename);
    backend.dir().notes.set(filename, normalizeNoteText(then[filename]));
    restored.push(filename);
  }
  return { restored, failed };
}

export function checkNotes(backend: MockBackend): CommandReturn<"check_notes"> {
  return {
    noteCount: backend.listFiles().length,
    unreadable: [...backend.unreadable],
    agendaMs: backend.agendaJson === undefined ? null : Date.now(),
  };
}

export function listConflictCopies(backend: MockBackend): CommandReturn<"list_conflict_copies"> {
  return [...backend.dir().conflictCopies, ...[...backend.dir().notes].filter(([name]) => isListedSyncedCopy(name, (note) => backend.dir().notes.has(note)))]
    .flatMap(([name, text]) => {
      const filename = noteOfConflictCopy(name);
      return filename ? [{ name, filename, savedMs: Date.now(), firstLine: firstLineOf(text) }] : [];
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Where a copy is: the app's own folder, or the notes folder itself. */
function placeOf(backend: MockBackend, name: string): Map<string, string> {
  const { conflictCopies, notes } = backend.dir();
  return !conflictCopies.has(name) && noteOfSyncedCopy(name) ? notes : conflictCopies;
}

export function readConflictCopy(
  backend: MockBackend,
  { name }: CommandArgs<"read_conflict_copy">,
): CommandReturn<"read_conflict_copy"> {
  const text = noteOfConflictCopy(name) ? placeOf(backend, name).get(name) : undefined;
  if (text === undefined) throw new Error(`Conflict copy not found: ${name}`);
  return normalizeNoteText(text);
}

export function trashConflictCopy(
  backend: MockBackend,
  { name }: CommandArgs<"trash_conflict_copy">,
): CommandReturn<"trash_conflict_copy"> {
  const filename = noteOfConflictCopy(name);
  const place = placeOf(backend, name);
  const content = place.get(name);
  if (!filename || content === undefined) throw new Error(`Conflict copy not found: ${name}`);
  place.delete(name);
  const deletedMs = freeTrashTime(filename, backend.trash.map((x) => ({ ...x, filename: x.originalFilename })), Date.now());
  const stamp = new Date(deletedMs).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  backend.trash.push({ name: `${stamp}_${filename}`, originalFilename: filename, deletedMs, preview: firstLineOf(content), content });
}

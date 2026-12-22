/** §552: the names in `.chrononote-conflicts/`: `2026-09-07-143022.txt` is a copy of `2026-09-07.txt`. */
import { isValidNoteFilename } from "./noteFilename";

/** The note a copy belongs to, or null when the name is not one ChronoNote gave. Mirrors `note_of` in `conflicts.rs`. */
export function noteOfConflictCopy(name: string): string | null {
  if (!/^[A-Za-z0-9._-]+\.txt$/.test(name) || name.includes("..") || name.length > 128) return null;
  const filename = `${name.slice(0, 10)}.txt`;
  return isValidNoteFilename(filename) ? filename : null;
}

/** `2026-09-07-LAPTOP.txt` in the notes folder itself: made by the OneDrive program when a note changed on two computers,
 * with the name of the computer whose version it is (§554). Mirrors `synced_copy_of` in `conflicts.rs`, which also knows
 * this computer's own name. */
export function noteOfSyncedCopy(name: string): string | null {
  return /^.{10}-[A-Z0-9-]*[A-Z][A-Z0-9-]*\.txt$/.test(name) ? noteOfConflictCopy(name) : null;
}

/** Which of these files in the notes folder are listed as second files. Without the day's own note only a name like the
 * ones Windows gives computers: `2026-09-07-TODO.txt` is somebody's own file. Mirrors `list_conflict_copies_at`. */
export function isListedSyncedCopy(name: string, exists: (note: string) => boolean): boolean {
  const note = noteOfSyncedCopy(name);
  return note !== null && (exists(note) || /^.{11}(?=.*\d.*\.txt$).{6,}\.txt$/.test(name));
}

/** A free name for a copy of `filename` made now. */
export function freeConflictCopyName(filename: string, taken: (name: string) => boolean, now = new Date()): string {
  for (let at = now.getTime(); ; at += 1000) {
    const d = new Date(at);
    const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
    const name = `${filename.replace(/\.txt$/, "")}-${time}.txt`;
    if (!taken(name)) return name;
  }
}

/** The trash names its items by the second: moves `ms` on until no item of the same note has that second. */
export function freeTrashTime(filename: string, items: { filename: string; deletedMs: number }[], ms: number): number {
  const second = (x: number) => Math.floor(x / 1000);
  while (items.some((i) => i.filename === filename && second(i.deletedMs) === second(ms))) ms += 1000;
  return ms;
}

export function firstLineOf(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return Array.from(line.trim()).slice(0, 80).join("");
}

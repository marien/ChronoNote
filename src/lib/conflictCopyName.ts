/** §552: the names in `.chrononote-conflicts/`: `2026-09-07-143022.txt` is a copy of `2026-09-07.txt`. */
import { isValidNoteFilename } from "./noteFilename";

/** The note a copy belongs to, or null when the name is not one ChronoNote gave. Mirrors `note_of` in `conflicts.rs`. */
export function noteOfConflictCopy(name: string): string | null {
  if (!/^[A-Za-z0-9._-]+\.txt$/.test(name) || name.includes("..") || name.length > 128) return null;
  const filename = `${name.slice(0, 10)}.txt`;
  return isValidNoteFilename(filename) ? filename : null;
}

export function firstLineOf(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return Array.from(line.trim()).slice(0, 80).join("");
}

/** §549: note text that could not be saved, kept on this computer itself: outside the notes folder (which may be the
 * very thing that refuses the save) and outside OneDrive. Read back at the next start (`putBackUnsavedNotes`). */
import * as api from "./tauriApi";
import { logWarn } from "./appLog";
import { isValidNoteFilename } from "./noteFilename";

export interface UnsavedNote {
  filename: string;
  content: string;
  /** The hash of the file version this text was typed on; `null` when unknown. */
  baseline: string | null;
}

const NOTHING = "[]";
/** What the file holds as far as this session knows. */
let current = NOTHING;
/** The newest text given: a write that had to wait stores this one, not an older one over it (§554). */
let newest = NOTHING;
let last: Promise<boolean> = Promise.resolve(true);

/** True while the file holds text, so there is something to bring up to date. */
export function hasRecoveryText(): boolean {
  return current !== NOTHING;
}

/** Makes the file hold exactly these notes. Resolves to false when it could not be written. Writes run in order; `now`:
 * without waiting for the one before, for a page that is about to close (§554). */
export function keepForRecovery(notes: UnsavedNote[], { now = false } = {}): Promise<boolean> {
  const raw = JSON.stringify(notes);
  if (raw === current) return last;
  current = newest = raw;
  const before = last;
  const write = async () => {
    const text = newest;
    try {
      await api.writeUnsavedNotes(text);
      return true;
    } catch (e) {
      if (current === text) current = `failed ${text}`; // so the next call tries again
      logWarn(`Could not keep unsaved text for recovery: ${e}`);
      return false;
    }
  };
  last = now ? Promise.all([write(), before]).then(([stored]) => stored) : before.then(write);
  return last;
}

/** After a switch to another notes folder: its own file is another one. The old folder's file stays as it is. */
export function forgetRecoveryFile(): void {
  current = NOTHING;
}

/** The notes the last session left behind. Anything unreadable counts as nothing. */
export async function readRecoveryFile(): Promise<UnsavedNote[]> {
  try {
    const raw = await api.readUnsavedNotes();
    if (!raw) return [];
    current = raw;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((n: Partial<UnsavedNote> | null) =>
      n && typeof n.filename === "string" && isValidNoteFilename(n.filename) && typeof n.content === "string"
        ? [{ filename: n.filename, content: n.content, baseline: typeof n.baseline === "string" ? n.baseline : null }]
        : [],
    );
  } catch (e) {
    logWarn(`Could not read the text kept for recovery: ${e}`);
    return [];
  }
}

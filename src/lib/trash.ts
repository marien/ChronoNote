import { writable, get } from "svelte/store";
import type { TrashItem } from "./generated/tauri-types";
import { listTrash, restoreFromTrash } from "./tauriApi";
import { showToast } from "./stores";
import { invalidateDiskNotesCache } from "./persistence";
import { ensureLoaded } from "./notesIndex";
import { openOrCreateDatedFile } from "./tabs";
import { openConflictCopies } from "./conflictCopies";
import { isValidNoteFilename } from "./noteFilename";
import { t } from "./i18n";

export const trashItems = writable<TrashItem[]>([]);

export async function loadTrash(): Promise<void> {
  try {
    const items = await listTrash();
    trashItems.set(items);
  } catch (err) {
    console.error("Failed to load trash:", err);
    trashItems.set([]);
  }
}

export async function restoreTrashItem(name: string): Promise<void> {
  try {
    const filename = await restoreFromTrash(name);
    if (!isValidNoteFilename(filename)) {
      // The note has text again: the old text became a conflict copy, to compare and put lines over (§552).
      await openConflictCopies();
      showToast(get(t)("toast.trash.noteExists", { filename: `${filename.slice(0, 10)}.txt` }));
      return;
    }
    showToast(get(t)("toast.trash.restored", { filename }));
    invalidateDiskNotesCache();
    await ensureLoaded();
    const dateStr = filename.replace(/\.txt$/, "");
    await openOrCreateDatedFile(dateStr);
    await loadTrash();
  } catch (err: unknown) {
    console.error("Failed to restore note from trash:", err);
  }
}

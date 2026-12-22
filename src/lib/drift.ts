/** §94: external-modification detection. When a note file changes on disk
 * outside ChronoNote (another editor, a cloud-sync client), the tab
 * showing it is stale. On every tab-activate and every time the window
 * regains focus, the *active* tab's on-disk hash is compared to the
 * "clean" baseline recorded at its last load or save:
 *
 *   - hash unchanged           → nothing (Case A)
 *   - changed, no local edits  → silent reload + a toast (Case B)
 *   - changed, with local edits → the conflict prompt (Case C)
 *
 * The baseline hashes live in `stores.ts` (`markTabClean` / friends);
 * `boot.ts` wires the two triggers. */
import { get } from "svelte/store";
import * as api from "./tauriApi";
import { freeConflictCopyName } from "./conflictCopyName";
import { refreshConflictCopies } from "./conflictCopies";
import {
  activeTabId,
  conflictInfo,
  editorApi,
  getTabCleanHash,
  markTabClean,
  clearTabCleanHash,
  conflictCopies,
  modal,
  showToast,
  tabs,
} from "./stores";
import {
  cancelScheduledSave,
  invalidateDiskNotesCache,
  isKeptAsCopy,
  markKeptAsCopy,
  scheduleCloudPush,
  scheduleSave,
} from "./persistence";
import { ensureLoaded } from "./notesIndex";
import { EMPTY_CONTENT_HASH, sha256Hex } from "./hash";
import { t } from "./i18n";

// Re-exported: callers (and the controller facade) have always imported it from here.
export { sha256Hex };

/** Replace a tab's content with what's on disk and re-baseline it. Pushes
 * into the live editor when it's the active tab. */
export function applyContent(tabId: string, content: string, hash: string | null) {
  const list = get(tabs);
  const idx = list.findIndex((t) => t.id === tabId);
  if (idx === -1) return;
  const next = [...list];
  next[idx] = { ...next[idx], content };
  tabs.set(next);
  if (hash) markTabClean(tabId, hash);
  if (tabId === get(activeTabId) && editorApi) editorApi.setContent(content, { outside: true });
}

let checkInFlight = false;
let recheckQueued = false;

/** The current active *non-scratchpad* tab plus its recorded clean-hash
 * baseline, or `null` when there's nothing to check (no active tab, a
 * scratchpad, a conflict prompt already open, or no baseline yet). Read
 * fresh — never held across an `await`, since the store can change under
 * us while an IPC is in flight. */
function driftTarget(): { id: string; filename: string; content: string; clean: string } | null {
  // §549: nor while ChronoNote asks about unsaved text; replacing that question would leave it without an answer.
  if (get(modal) === "conflict" || get(modal) === "unsavedNotes") return null;
  const id = get(activeTabId);
  const tab = get(tabs).find((t) => t.id === id);
  if (!tab || tab.isScratchpad) return null;
  const clean = getTabCleanHash(id);
  if (!clean) return null;
  return { id, filename: tab.filename, content: tab.content, clean };
}

/** The core of the drift check — run for the active tab on the triggers
 * `boot.ts` wires. Cheap no-op for scratchpads, tabs with no baseline
 * yet, and the common "nothing changed" case (one `get_file_metadata`
 * IPC). Re-entrant calls are coalesced into one follow-up run so a burst
 * of tab switches still checks whatever tab you land on; every store read
 * is re-taken after each `await` so a mid-check edit or tab switch can't
 * cause a stale decision. */
export async function checkActiveTabForDrift(): Promise<void> {
  if (checkInFlight) {
    recheckQueued = true;
    return;
  }
  const start = driftTarget();
  if (!start) return;

  checkInFlight = true;
  try {
    let diskHash: string | null;
    try {
      diskHash = (await api.getFileMetadata(start.filename)).contentHash;
    } catch {
      return; // transient read failure — the next trigger retries
    }

    // Re-validate against the *current* store state, not the snapshot we
    // took before the IPC.
    const now = driftTarget();
    if (!now || now.id !== start.id || now.clean !== start.clean) return;

    if (diskHash === now.clean) return; // Case A — disk matches our baseline

    // A tab for a note that never existed carries the empty-content baseline;
    // the file still not existing is "nothing changed", not a deletion.
    if (diskHash === null && now.clean === EMPTY_CONTENT_HASH) return;

    if (diskHash === null) {
      // File deleted on disk. Either way — local edits or not — keep the
      // tab's content. Without edits: drop the baseline so it acts like a fresh
      // unsaved note, and let the next save re-create the file. With edits (§549):
      // that save is planned now, for a file that must still not exist.
      const edited = (await sha256Hex(now.content)) !== now.clean;
      const after = driftTarget();
      if (!after || after.id !== now.id || after.clean !== now.clean) return;
      if (edited || after.content !== now.content) {
        markTabClean(now.id, EMPTY_CONTENT_HASH);
        const tab = get(tabs).find((x) => x.id === now.id);
        if (tab) scheduleSave(tab);
      } else {
        clearTabCleanHash(now.id);
      }
      showToast(get(t)("toast.drift.deletedOnDisk", { filename: now.filename }));
      return;
    }

    const mine = await sha256Hex(now.content);
    const after = driftTarget();
    // Bail if anything moved while we hashed: a different tab, a landed
    // save (new baseline), or an edit since we read `now.content`.
    if (!after || after.id !== now.id || after.clean !== now.clean || after.content !== now.content) return;

    if (mine === now.clean) {
      // Case B — no local edits, disk moved. Silent reload.
      const { content } = await api.readNoteWithMetadata(now.filename);
      if (driftTarget()?.id !== now.id) return;
      applyContent(now.id, content ?? "", diskHash);
      showToast(get(t)("toast.drift.reloadedChanged", { filename: now.filename }));
      return;
    }

    // Case C — local edits AND an external change. Freeze this tab's
    // autosave so it can't overwrite the disk version while the user
    // decides, then ask.
    cancelScheduledSave(now.id);
    const { content } = await api.readNoteWithMetadata(now.filename);
    if (driftTarget()?.id !== now.id) return;
    conflictInfo.set({ tabId: now.id, filename: now.filename, diskContent: content ?? "", diskHash });
    modal.set("conflict");
  } finally {
    checkInFlight = false;
    if (recheckQueued) {
      recheckQueued = false;
      void checkActiveTabForDrift();
    }
  }
}

// --- Conflict-prompt resolvers (ConflictModal buttons) ----------------

function endConflict() {
  conflictInfo.set(null);
  modal.set("none");
}

export async function resolveConflictKeepDisk(): Promise<void> {
  const c = get(conflictInfo);
  endConflict();
  if (!c) return;
  applyContent(c.tabId, c.diskContent, c.diskHash);
  showToast(get(t)("toast.drift.reloadedFromDisk", { filename: c.filename }));
}

export async function resolveConflictKeepMine(): Promise<void> {
  const c = get(conflictInfo);
  endConflict();
  if (!c) return;
  const tab = get(tabs).find((t) => t.id === c.tabId);
  if (!tab) return;
  try {
    // Compare-and-swap on the hash we showed the user, so a *third*
    // change since then re-opens the prompt instead of being clobbered.
    const meta = await api.writeNote(c.filename, tab.content, c.diskHash, { keepVersion: true });
    markTabClean(c.tabId, meta.contentHash);
    invalidateDiskNotesCache();
    scheduleCloudPush();
    void ensureLoaded();
    showToast(get(t)("toast.drift.keptYourVersion", { filename: c.filename }));
  } catch {
    showToast(get(t)("toast.drift.changedAgain", { filename: c.filename }));
    await checkActiveTabForDrift();
  }
}

/** Names given in this session. Writing a copy replaces one of the same name, and the names only count seconds. */
const givenNames = new Set<string>();

function conflictCopyName(filename: string): string {
  const there = new Set(get(conflictCopies).map((c) => c.name));
  const name = freeConflictCopyName(filename, (n) => givenNames.has(n) || there.has(n));
  givenNames.add(name);
  return name;
}

/** Saves `content` as a conflict copy for `filename` and shows a toast. Resolves to false when that failed. */
export async function saveConflictCopy(filename: string, content: string): Promise<boolean> {
  const name = conflictCopyName(filename);
  try {
    await api.writeConflictCopy(name, content);
    void refreshConflictCopies();
    showToast(get(t)("toast.drift.savedAs", { name }));
    return true;
  } catch {
    showToast(get(t)("toast.drift.couldntSaveCopy", undefined));
    return false;
  }
}

/** A guarded write of an open tab was refused because the file changed on disk. */
export async function handleWriteConflict(filename: string): Promise<void> {
  const tab = get(tabs).find((t) => !t.isScratchpad && t.filename === filename);
  if (!tab) return;
  cancelScheduledSave(tab.id);
  if (tab.id === get(activeTabId)) {
    await checkActiveTabForDrift(); // shows the conflict dialog (Case C) or reloads (Case B)
    return;
  }
  // Not on screen: keep the user's text as a conflict copy so nothing is lost. The drift check
  // sorts out the tab itself when it is next activated.
  if (!isKeptAsCopy(tab) && (await saveConflictCopy(filename, tab.content))) markKeptAsCopy(tab.id, tab.content);
}

export async function resolveConflictSaveCopy(): Promise<void> {
  const c = get(conflictInfo);
  endConflict();
  if (!c) return;
  const tab = get(tabs).find((t) => t.id === c.tabId);
  if (!tab) return;
  const name = conflictCopyName(c.filename);
  try {
    await api.writeConflictCopy(name, tab.content);
    void refreshConflictCopies();
    invalidateDiskNotesCache();
    scheduleCloudPush();
    void ensureLoaded();
    showToast(get(t)("toast.drift.savedAs", { name }));
  } catch {
    showToast(get(t)("toast.drift.couldntSaveCopy", undefined));
    return;
  }
  applyContent(c.tabId, c.diskContent, c.diskHash);
}

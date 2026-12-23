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
  conflictCopies,
  modal,
  showToast,
  tabs,
} from "./stores";
import {
  cancelScheduledSave,
  forgetFailedUpTo,
  holdUnsaved,
  invalidateDiskNotesCache,
  isKeptAsCopy,
  isOwnFailedWrite,
  isTextOfDeletedFile,
  markFileDeleted,
  markKeptAsCopy,
  scheduleCloudPush,
  scheduleSave,
  settleTab,
  tabReloaded,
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
  tabReloaded(next[idx]); // an earlier save of this tab that failed or still waits no longer matters (§554)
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

function scheduleTab(tabId: string): void {
  const tab = get(tabs).find((x) => x.id === tabId);
  if (tab) scheduleSave(tab);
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

    if (diskHash === now.clean) {
      // Case A — disk matches our baseline. Text that was refused because of another version in between, and is in a
      // conflict copy since, can go into its file after all (§554).
      const tab = get(tabs).find((x) => x.id === now.id);
      if (tab && isKeptAsCopy(tab)) {
        settleTab(tab);
        scheduleSave(tab);
      } else if (tab && isTextOfDeletedFile(tab)) {
        applyContent(tab.id, "", diskHash); // the deleted note is back, and empty (§563)
      }
      return;
    }

    // A tab for a note that never existed carries the empty-content baseline;
    // the file still not existing is "nothing changed", not a deletion.
    if (diskHash === null && now.clean === EMPTY_CONTENT_HASH) return;

    if (diskHash === null) {
      // File deleted on disk. Either way — local edits or not — keep the
      // tab's content, as a note that has no file yet: the next save re-creates it, unless it is back by then (§554;
      // without any baseline that save would overwrite it). With edits (§549) that save is planned now.
      const edited = (await sha256Hex(now.content)) !== now.clean;
      const after = driftTarget();
      if (!after || after.id !== now.id || after.clean !== now.clean) return;
      markTabClean(now.id, EMPTY_CONTENT_HASH);
      if (edited || after.content !== now.content) scheduleTab(now.id);
      else markFileDeleted(now);
      showToast(get(t)("toast.drift.deletedOnDisk", { filename: now.filename }));
      return;
    }

    const own = await isOwnFailedWrite(now.filename, diskHash);
    if (driftTarget()?.id !== now.id || driftTarget()?.clean !== now.clean) return;
    if (own) {
      // Our own save, reported as failed, is what the file has now (§554): what was typed since goes on top of it.
      markTabClean(now.id, diskHash);
      scheduleTab(now.id);
      await forgetFailedUpTo(now.filename, diskHash);
      return;
    }

    const mine = await sha256Hex(now.content);
    const after = driftTarget();
    // Bail if anything moved while we hashed: a different tab, a landed
    // save (new baseline), or an edit since we read `now.content`.
    if (!after || after.id !== now.id || after.clean !== now.clean || after.content !== now.content) return;

    if (mine === diskHash) {
      // The file has exactly this text, mostly from a save that lands right now: there is nothing to choose (§565).
      const tab = get(tabs).find((x) => x.id === now.id);
      markTabClean(now.id, diskHash);
      if (tab) settleTab(tab);
      return;
    }

    if (mine === now.clean || isTextOfDeletedFile(now)) {
      // Case B — no local edits, disk moved. Silent reload.
      const { content } = await api.readNoteWithMetadata(now.filename);
      const still = driftTarget();
      if (still?.id !== now.id) return;
      if (still.content !== now.content || still.clean !== now.clean) {
        recheckQueued = true; // typed in or saved during the read (§554): decide again, with that text
        return;
      }
      applyContent(now.id, content ?? "", diskHash);
      showToast(get(t)("toast.drift.reloadedChanged", { filename: now.filename }));
      return;
    }

    // Case C — local edits AND an external change. Freeze this tab's
    // autosave so it can't overwrite the disk version while the user
    // decides, then ask.
    const held = holdUnsaved(now.id); // no save planned and no question yet: a page closed now would lose it (§563)
    cancelScheduledSave(now.id);
    const content = await api.readNoteWithMetadata(now.filename).then((r) => r.content, () => undefined);
    const still = driftTarget();
    if (content === undefined || still?.id !== now.id || still.clean !== now.clean) {
      // No question on screen, so the save it stopped is still needed (§554). Another baseline: a save of this tab
      // landed during the read, so the file has our own text and there is nothing to ask.
      scheduleTab(now.id);
      held.release(true);
      if (still) recheckQueued = true;
      return;
    }
    conflictInfo.set({ tabId: now.id, filename: now.filename, diskContent: content ?? "", diskHash });
    held.release(true);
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

/** Resolves to false when the file did not take the text. */
export async function resolveConflictKeepMine(): Promise<boolean> {
  const c = get(conflictInfo);
  const held = c && holdUnsaved(c.tabId); // before the dialog goes: until it is stored this text exists nowhere else
  endConflict();
  if (!c || !held) return false;
  const tab = get(tabs).find((t) => t.id === c.tabId);
  if (!tab) {
    held.release(true);
    return false;
  }
  try {
    // Compare-and-swap on the hash we showed the user, so a *third*
    // change since then re-opens the prompt instead of being clobbered.
    const hash = await api.writeNote(c.filename, tab.content, c.diskHash, { keepVersion: true }).then(
      (meta) => meta.contentHash,
      async (e) => {
        // Reported as failed, but it is what the file holds: no need to ask again (§554).
        const now = await api.readNoteWithMetadata(c.filename);
        if (now.content !== tab.content) throw e;
        return now.metadata.contentHash;
      },
    );
    markTabClean(c.tabId, hash);
    settleTab(tab);
    held.release(true);
    invalidateDiskNotesCache();
    scheduleCloudPush();
    void ensureLoaded();
    showToast(get(t)("toast.drift.keptYourVersion", { filename: c.filename }));
    return true;
  } catch {
    held.release(false);
    showToast(get(t)("toast.drift.changedAgain", { filename: c.filename }));
    scheduleTab(c.tabId); // still not in the file, also when the disk refused it: the question comes back (§554)
    await checkActiveTabForDrift();
    return false;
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
    // Neither: the file could not be read, is back to what it was, or "keep mine" landed just now. The save that was
    // cancelled above is still needed then (§565).
    const now = get(tabs).find((x) => x.id === tab.id);
    const asked = get(modal) === "conflict" || get(modal) === "unsavedNotes";
    if (now && !asked && (await sha256Hex(now.content)) !== getTabCleanHash(tab.id)) scheduleTab(tab.id);
    return;
  }
  // Not on screen: keep the user's text as a conflict copy so nothing is lost. The drift check
  // sorts out the tab itself when it is next activated.
  if (!isKeptAsCopy(tab) && (await saveConflictCopy(filename, tab.content))) markKeptAsCopy(tab.id, tab.content);
}

export async function resolveConflictSaveCopy(): Promise<void> {
  const c = get(conflictInfo);
  const held = c && holdUnsaved(c.tabId);
  endConflict();
  if (!c || !held) return;
  const text = () => get(tabs).find((t) => t.id === c.tabId)?.content;
  // Once more when typing went on during that (§554): the tab gets the file's text below.
  for (let kept: string | undefined; text() !== kept; ) {
    const mine = text();
    if (mine === undefined) return held.release(true);
    if (!(await saveConflictCopy(c.filename, mine))) {
      held.release(false);
      scheduleTab(c.tabId); // refused, as the file is still another version: the question comes back
      return;
    }
    kept = mine;
  }
  held.release(true);
  cancelScheduledSave(c.tabId);
  invalidateDiskNotesCache();
  scheduleCloudPush();
  void ensureLoaded();
  applyContent(c.tabId, c.diskContent, c.diskHash);
}

/** Notes-directory switching (§39). Treated as project/scope switching:
 * everything currently loaded (open tabs, the search / action / history
 * caches) is scoped to the old directory and goes stale the moment
 * `notesDir` changes, so a confirmed switch does a full workspace reset
 * rather than just repointing config. The one thing the gate protects is
 * unpromoted scratchpad content — the only state that would actually be
 * destroyed, since everything else is already saved to the old folder.
 * Split out of `controller.ts` in the v0.5.0 refactor. */
import { get } from "svelte/store";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import * as api from "./tauriApi";
import {
  actionSnapshot,
  activeTabId,
  calendarSyncEnabled,
  clearAllEditorViewState,
  clearAllTabCleanHashes,
  conflictInfo,
  historyDestinations,
  historyOccurrences,
  historyOpenedFromTabId,
  historyTargetHeader,
  modal,
  notesDir,
  pendingNotesDirSwitch,
  recentNotesDirs,
  scratchpadGateContext,
  searchResultsStore,
  showToast,
  tabs,
  unsavedScratchpadNames,
} from "./stores";
import { flushScratchpadDrafts, forgetUnsavedNotes } from "./persistence";
import { forgetRecoveryFile } from "./recoveryFile";
import { confirmNothingUnsaved } from "./unsavedGate";
import { clearDiskLayer } from "./notesIndex/diskLayer";
import { restoreOrBootstrapTabs } from "./boot";
import { createScratchpadWith, isUnsavedScratchpad } from "./tabs";
import { refreshAgendaFileExists } from "./calendarSyncActions";
import { t } from "./i18n";

/** Shared by the Browse dialog and by picking a recent folder directly
 * (§39) — both need the same unsaved-scratchpad safety gate before a
 * full workspace reset. */
async function switchNotesDirectoryWithSafetyCheck(path: string) {
  const unresolved = get(tabs).filter(isUnsavedScratchpad);
  if (unresolved.length > 0) {
    pendingNotesDirSwitch.set(path);
    unsavedScratchpadNames.set(unresolved.map((t) => t.filename));
    scratchpadGateContext.set("switch");
    modal.set("unsavedScratchpads");
    return;
  }
  await performDirectorySwitch(path);
}

export async function pickAndSwitchNotesDirectory() {
  const current = get(notesDir);
  const picked = await openFolderDialog({ directory: true, defaultPath: current || undefined });
  if (!picked || Array.isArray(picked)) return;
  await switchNotesDirectoryWithSafetyCheck(picked);
}

/** Settings' recent-folders list (§39) — same safety flow as Browse, just
 * skipping the native dialog since the path is already known. */
export async function switchToRecentDirectory(path: string) {
  await switchNotesDirectoryWithSafetyCheck(path);
}

export function cancelDirectorySwitch() {
  pendingNotesDirSwitch.set(null);
  unsavedScratchpadNames.set([]);
  scratchpadGateContext.set(null);
  modal.set("settings");
}

export async function confirmDiscardAndSwitch() {
  const path = get(pendingNotesDirSwitch);
  pendingNotesDirSwitch.set(null);
  unsavedScratchpadNames.set([]);
  scratchpadGateContext.set(null);
  if (path) await performDirectorySwitch(path);
}

/** Web app, while pointing at a new OneDrive folder: close every open note and
 * show an empty scratchpad, so nothing from the old workspace can be written into
 * the new one and it's plain that a switch is under way. Callers flush pending
 * saves first (while the old workspace is still the active one); the notes of the
 * new folder are opened by `performDirectorySwitch` once its first sync is done. */
export function beginFolderSwitch(folderName: string): FolderSwitchPad {
  modal.set("none");
  conflictInfo.set(null);
  // Notes belong to the old workspace and close; scratchpads with something in them
  // don't belong to any folder, so they stay (their drafts are what gets restored).
  tabs.set(get(tabs).filter((t) => t.isScratchpad && t.content.trim().length > 0));
  activeTabId.set("");
  clearAllEditorViewState();
  clearAllTabCleanHashes();
  const initial = folderSwitchNote(folderName);
  const pad = createScratchpadWith(initial);
  return { id: pad.id, initial };
}

/** What the scratchpad shown during a folder switch says. */
export function folderSwitchNote(folderName: string): string {
  return get(t)("directory.folderSwitchNote", { folderName });
}

export interface FolderSwitchPad {
  id: string;
  initial: string;
}

/** Second half of a folder switch, once its first sync has finished: open the
 * folder's own notes, and drop the scratchpad unless the user wrote in it. */
export async function finishFolderSwitch(path: string, pad: FolderSwitchPad) {
  const current = get(tabs).find((t) => t.id === pad.id);
  if (current && current.content === pad.initial) {
    tabs.update((list) => list.filter((t) => t.id !== pad.id));
  }
  // Scratchpads live on as drafts across the switch (`performDirectorySwitch` restores
  // them from there) - so write the drafts now, without the greeting if it was left alone.
  flushScratchpadDrafts();
  await performDirectorySwitch(path);
}

/** `asked`: the caller made sure of unsaved text already, while the old notes were still the active ones. */
export async function performDirectorySwitch(path: string, asked = false) {
  // Wait for every pending save: Rust resolves the notes folder per command, so a save landing
  // after set_notes_dir would be written into the new folder.
  if (!asked && !(await confirmNothingUnsaved("switch"))) return;
  const goOnSaving = forgetUnsavedNotes(); // before the switch: a retry during it could land in the new folder
  let cfg;
  try {
    cfg = await api.setNotesDir(path);
  } catch (e) {
    goOnSaving();
    throw e;
  }
  forgetRecoveryFile();
  notesDir.set(cfg.notesDir);
  recentNotesDirs.set(cfg.recentNotesDirs);

  clearDiskLayer();
  actionSnapshot.set([]);
  historyOccurrences.set([]);
  historyDestinations.set([]);
  historyOpenedFromTabId.set("");
  historyTargetHeader.set("");
  searchResultsStore.set([]);
  conflictInfo.set(null);
  tabs.set([]);
  activeTabId.set("");
  clearAllEditorViewState();
  clearAllTabCleanHashes();

  await restoreOrBootstrapTabs();
  // `.agenda.json` lives in the notes folder itself — a switch can move
  // from a folder that has one to one that doesn't (or vice versa).
  if (get(calendarSyncEnabled)) void refreshAgendaFileExists();
  modal.set("none");
  showToast(get(t)("toast.directory.switched", { path }));
}

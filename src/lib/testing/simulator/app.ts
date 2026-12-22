/** §553: the real app as one simulated device runs it, from its start-up to its saving and syncing. Bundled by
 * `scripts/simulate.mjs` and started once per device, so every device has its own stores and timers. Only the parts
 * you see are left out: the editor and the windows. */
import { get } from "svelte/store";
import { initApp } from "../../boot";
import { checkActiveTabForDrift, resolveConflictKeepDisk, resolveConflictKeepMine, resolveConflictSaveCopy } from "../../drift";
import { hasUnsavedNotes, updateActiveTabContent, updateNoteOnDisk } from "../../persistence";
import * as api from "../../tauriApi";
import * as stores from "../../stores";
import { openSyncConflicts, resolveHeldRemovals, resolveSyncConflict } from "../../syncConflicts";
import { syncOneDriveNow } from "../../oneDriveSync";
import { closeTab, openOrCreateDatedFile, reopenLastClosedTab, switchTab } from "../../tabs";
import { leaveUnsaved, retryUnsaved, stayWithUnsaved } from "../../unsavedGate";
import { installWebBackend } from "../../webapp/webBackend";
import { installMockTauri } from "../mockBackend";

export const app = {
  get,
  api,
  stores,
  initApp,
  checkActiveTabForDrift,
  resolveConflictKeepDisk,
  resolveConflictKeepMine,
  resolveConflictSaveCopy,
  hasUnsavedNotes,
  updateActiveTabContent,
  updateNoteOnDisk,
  openSyncConflicts,
  resolveHeldRemovals,
  resolveSyncConflict,
  syncOneDriveNow,
  closeTab,
  openOrCreateDatedFile,
  reopenLastClosedTab,
  switchTab,
  leaveUnsaved,
  retryUnsaved,
  stayWithUnsaved,
  installWebBackend,
  installMockTauri,
};
export type SimApp = typeof app;

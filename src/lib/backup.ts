/** §551: the daily backup on the desktop, seen from the frontend: when it runs, the second folder, and restoring. The
 * work itself is in `storage/backup.rs`. */
import { get } from "svelte/store";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import * as api from "./tauriApi";
import { logWarn } from "./appLog";
import { setBackupSecondDir } from "./boot/settings";
import { applyContent, saveConflictCopy } from "./drift";
import type { BackupStatus } from "./generated/tauri-types";
import { t } from "./i18n";
import { ensureLoaded } from "./notesIndex";
import { cancelScheduledSave, flushAllPendingSaves, invalidateDiskNotesCache, settleTab } from "./persistence";
import {
  backendKind,
  backupRunning,
  backupSecondDir,
  backupStatus,
  conflictInfo,
  modal,
  notesDir,
  showToast,
  tabs,
} from "./stores";

/** The run in progress. A second caller waits for it; Rust would queue it anyway. */
let running: { dir: string; done: Promise<BackupStatus | null> } | null = null;

/** `force` false: only when today has no backup yet, or the second folder still waits for its copy. */
export async function runBackup(force: boolean): Promise<BackupStatus | null> {
  if (get(backendKind) !== "desktop") return null;
  while (running) {
    const { dir: itsDir, done } = running;
    const status = await done;
    if (!force && itsDir === get(notesDir)) return status;
  }
  backupRunning.set(true);
  const dir = get(notesDir);
  const done = (async () => {
    try {
      await flushAllPendingSaves().catch(() => {}); // so today's typing is in it
      const status = await api.runBackup(force);
      if (get(notesDir) === dir) backupStatus.set(status); // else: about the folder just left
      return status;
    } catch (e) {
      logWarn(`backup failed: ${e}`);
      return null;
    } finally {
      running = null;
      backupRunning.set(false);
    }
  })();
  running = { dir, done };
  return done;
}

export async function backUpNow(): Promise<void> {
  const status = await runBackup(true);
  const ok = status !== null && status.error === null && status.secondError === null;
  showToast(get(t)(ok ? "toast.backup.done" : "toast.backup.failed", undefined));
}

export async function refreshBackupStatus(): Promise<void> {
  if (get(backendKind) !== "desktop") return;
  try {
    backupStatus.set(await api.backupStatus());
  } catch (e) {
    logWarn(`backup status not read: ${e}`);
  }
}

export async function pickBackupSecondDir(): Promise<void> {
  const picked = await openFolderDialog({ directory: true, defaultPath: get(backupSecondDir) || undefined });
  if (!picked || Array.isArray(picked)) return;
  await setBackupSecondDir(picked);
  await runBackup(true); // the copies go there at once, and a folder that refuses shows it now
}

export async function removeBackupSecondDir(): Promise<void> {
  await setBackupSecondDir("");
  await runBackup(false);
}

/** Puts the restored text in an open tab. Typing went on meanwhile? Then that text becomes a conflict copy first; when
 * that fails the tab keeps it, and its next save asks which of the two to keep. */
async function showRestored(tabId: string, filename: string, before: string | undefined): Promise<void> {
  const { content, metadata } = await api.readNoteWithMetadata(filename);
  const text = () => get(tabs).find((x) => x.id === tabId)?.content ?? "";
  for (let kept = before; text() !== kept && text() !== (content ?? "") && text().trim() !== ""; ) {
    const typed = text();
    if (!(await saveConflictCopy(filename, typed))) return;
    kept = typed; // and once more if typing went on during that
  }
  const tab = get(tabs).find((x) => x.id === tabId);
  if (!tab) return;
  cancelScheduledSave(tabId);
  applyContent(tabId, content ?? "", metadata.contentHash);
  settleTab(tab);
  if (get(conflictInfo)?.tabId === tabId) {
    conflictInfo.set(null);
    if (get(modal) === "conflict") modal.set("none");
  }
}

/** Restores the chosen notes and shows them in the tabs that are open. Text that is only in a tab (its save was
 * refused) becomes a conflict copy first; where that fails too, the note is left alone. */
export async function restoreNotes(path: string, filenames: string[]): Promise<void> {
  await flushAllPendingSaves().catch(() => {});
  const chosen: string[] = [];
  /** Tab -> its text when it was looked at; what differs later was typed during the restore. */
  const seen = new Map<string, string>();
  let failed = 0;
  for (const filename of filenames) {
    const tab = get(tabs).find((x) => !x.isScratchpad && x.filename === filename);
    if (tab) {
      const onDisk = await api.readNote(filename).catch(() => null);
      if (tab.content.trim() !== "" && tab.content !== onDisk && !(await saveConflictCopy(filename, tab.content))) {
        failed++;
        continue;
      }
      cancelScheduledSave(tab.id);
      seen.set(tab.id, tab.content);
    }
    chosen.push(filename);
  }

  let restored: string[] = [];
  try {
    const result = await api.restoreFromBackup(path, chosen);
    restored = result.restored;
    failed += result.failed.length;
  } catch (e) {
    logWarn(`restore failed: ${e}`);
    failed += chosen.length;
  }

  for (const filename of restored) {
    const tab = get(tabs).find((x) => !x.isScratchpad && x.filename === filename);
    if (!tab) continue;
    await showRestored(tab.id, filename, seen.get(tab.id)).catch((e) => logWarn(`${filename} not shown: ${e}`));
  }
  invalidateDiskNotesCache();
  void ensureLoaded();
  if (get(modal) === "restoreBackup") modal.set("none");
  showToast(
    failed > 0
      ? get(t)("toast.backup.restoreFailed", { count: failed })
      : get(t)("toast.backup.restored", { count: restored.length }),
  );
}

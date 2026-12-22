/** §552: the quiet health check. Everything the Health page (About) shows, what of it needs the user (the status bar's
 * one item), and the clockwork behind it: the day's backup a minute after the start, then looked at every hour. */
import { derived, get, writable } from "svelte/store";
import * as api from "./tauriApi";
import { logWarn } from "./appLog";
import { refreshBackupStatus, runBackup } from "./backup";
import { refreshConflictCopies } from "./conflictCopies";
import type { BackupStatus, NotesCheck } from "./generated/tauri-types";
import { formatISO } from "./date";
import { locale } from "./i18n";
import { openAbout } from "./menu";
import { friendlyDayLabel } from "./noteDateLabel";
import { backendKind, backupStatus, conflictCopies, currentDateISO, notesDir } from "./stores";

const FIRST_RUN_MS = 60_000;
const EVERY_MS = 60 * 60 * 1000;
const BACKUP_TOO_OLD_MS = 3 * 24 * 60 * 60 * 1000;

export const notesCheck = writable<NotesCheck | null>(null);
/** Whether this session's first backup run is over. Until then an old backup only means the computer was off. */
const backupTried = writable(false);
/** Set when Health was asked for by name: the section scrolls itself into view and takes the focus. */
export const healthRequested = writable(false);

export function openHealth(): void {
  healthRequested.set(true);
  openAbout();
}

export async function checkNotes(): Promise<void> {
  if (get(backendKind) === "demo") return;
  const dir = get(notesDir);
  try {
    const result = await api.checkNotes();
    if (get(notesDir) === dir) notesCheck.set(result);
  } catch (e) {
    logWarn(`notes check failed: ${e}`);
    if (get(notesDir) === dir) notesCheck.set(null);
  }
}

/** All of it, for the open page. */
export async function refreshHealth(): Promise<void> {
  await Promise.all([checkNotes(), refreshBackupStatus(), refreshConflictCopies()]);
}

export function isBackupTooOld(status: BackupStatus | null, now = Date.now()): boolean {
  const since = status?.checkedMs ?? status?.sinceMs ?? null;
  return since !== null && now - since > BACKUP_TOO_OLD_MS;
}

export interface HealthNeeds {
  unreadable: number;
  backupTooOld: boolean;
  copies: number;
}

export const healthNeeds = derived(
  [notesCheck, backupStatus, backupTried, conflictCopies],
  ([$check, $backup, $tried, $copies]): HealthNeeds => ({
    unreadable: ($check?.unreadable ?? $backup?.unreadable ?? []).length,
    backupTooOld: $tried && isBackupTooOld($backup),
    copies: $copies.length,
  }),
);

/** "Today 08:14", "Wed 9 Dec 08:14". */
export const whenLabel = derived([friendlyDayLabel, locale], ([$day, $locale]) => {
  const time = new Intl.DateTimeFormat($locale, { hour: "2-digit", minute: "2-digit" });
  return (ms: number): string => `${$day(formatISO(new Date(ms)))} ${time.format(ms)}`;
});

async function dailyRun(): Promise<void> {
  await runBackup(false);
  backupTried.set(true);
  await refreshConflictCopies();
}

let wired = false;
export function wireHealth(): void {
  if (wired || get(backendKind) === "demo") return;
  wired = true;
  void refreshConflictCopies();
  let first = true;
  let start: ReturnType<typeof setTimeout> | undefined;
  const soon = (ms: number) => {
    clearTimeout(start);
    start = setTimeout(() => void dailyRun().then(checkNotes), ms);
  };
  // Another folder has its own notes, backups and copies.
  notesDir.subscribe(() => {
    if (!first) {
      notesCheck.set(null);
      backupStatus.set(null);
      backupTried.set(false);
      conflictCopies.set([]);
      void refreshConflictCopies();
    }
    soon(FIRST_RUN_MS);
  });
  currentDateISO.subscribe(() => {
    if (!first) soon(FIRST_RUN_MS);
  });
  first = false;
  setInterval(() => void dailyRun(), EVERY_MS);
  // The OneDrive program can add one of its own while ChronoNote is in the background (§554).
  if (get(backendKind) === "desktop") window.addEventListener("focus", () => void refreshConflictCopies());
}

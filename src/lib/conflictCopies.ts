/** §552: the copies ChronoNote kept when a note changed in two places (`.chrononote-conflicts/`): what there is, putting
 * lines over into the note, and moving a copy to the trash. */
import { get } from "svelte/store";
import * as api from "./tauriApi";
import { logWarn } from "./appLog";
import { t } from "./i18n";
import { diffLines } from "./lineDiff";
import { flushAllPendingSaves, updateNoteOnDisk, writeTabContentAndWait } from "./persistence";
import { backendKind, conflictCopies, modal, showToast, tabs } from "./stores";

export async function refreshConflictCopies(): Promise<void> {
  if (get(backendKind) === "demo") return;
  try {
    conflictCopies.set((await api.listConflictCopies()) ?? []);
  } catch (e) {
    logWarn(`conflict copies not listed: ${e}`);
  }
}

export async function openConflictCopies(): Promise<void> {
  await refreshConflictCopies();
  modal.set("conflictCopies");
}

/** The note as it is now, open or not. */
export async function currentNoteText(filename: string): Promise<string> {
  const tab = get(tabs).find((x) => !x.isScratchpad && x.filename === filename);
  return tab ? tab.content : ((await api.readNote(filename)) ?? "");
}

/** `note` with the run of lines around line `index` of `copy` that the note lacks, placed after the line both have in
 * front of it. The note's own lines all stay. */
export function putLinesOver(copy: string, note: string, index: number): string {
  const { left, right } = diffLines(copy, note);
  if (!left[index]?.changed) return note;
  let from = index;
  while (from > 0 && left[from - 1].changed) from--;
  let to = index + 1;
  while (to < left.length && left[to].changed) to++;

  // The n-th shared line of the copy is the n-th shared line of the note.
  let shared = left.slice(0, from).filter((r) => !r.changed).length;
  let at = 0;
  while (shared > 0 && at < right.length) if (!right[at++].changed) shared--;

  const lines = right.map((r) => r.text);
  lines.splice(at, 0, ...left.slice(from, to).map((r) => r.text));
  return lines.join("\n") + (note.endsWith("\n") ? "\n" : "");
}

/** Resolves to the note's new text, or null when it could not be saved. */
export async function putOver(filename: string, copyText: string, index: number): Promise<string | null> {
  try {
    await flushAllPendingSaves().catch(() => {});
    const tab = get(tabs).find((x) => !x.isScratchpad && x.filename === filename);
    if (!tab) {
      return await updateNoteOnDisk(filename, (now) => putLinesOver(copyText, now, index), { keepVersion: true });
    }
    const next = putLinesOver(copyText, tab.content, index);
    if (next !== tab.content) await writeTabContentAndWait(tab.id, next, tab.content, { keepVersion: true });
    return next;
  } catch (e) {
    logWarn(`putting lines over into ${filename} failed: ${e}`);
    showToast(get(t)("toast.persistence.failedToSaveNote", undefined));
    return null;
  }
}

export async function trashCopy(name: string): Promise<void> {
  try {
    await api.trashConflictCopy(name);
    showToast(get(t)("toast.conflictCopies.trashed", undefined));
  } catch (e) {
    logWarn(`conflict copy not moved to the trash: ${e}`);
    showToast(get(t)("toast.conflictCopies.trashFailed", undefined));
  }
  await refreshConflictCopies();
}

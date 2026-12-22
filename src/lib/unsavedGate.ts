/** §549: before the window closes, an update installs or the notes folder changes, everything must be in its file. When
 * something isn't and can't be, `UnsavedNotesModal` asks what to do. */
import { get, writable } from "svelte/store";
import { conflictInfo, modal, type ModalKind } from "./stores";
import { checkActiveTabForDrift } from "./drift";
import { activeTabNeedsChoice, saveEverything } from "./persistence";
import { saveTextFile } from "./exportNotes";
import type { UnsavedNote } from "./recoveryFile";

export type LeaveReason = "close" | "update" | "goBack" | "switch";

export interface UnsavedGate {
  reason: LeaveReason;
  notes: UnsavedNote[];
  /** The text is in the recovery file and comes back at the next start. */
  kept: boolean;
  /** How often "Try again" did not help; each one is announced. */
  retries: number;
}

export const unsavedGate = writable<UnsavedGate | null>(null);
let answer: ((go: boolean) => void) | null = null;
let modalBefore: ModalKind = "none";

/** True when it is safe to go on, or when the user says to go on anyway. */
export async function confirmNothingUnsaved(reason: LeaveReason): Promise<boolean> {
  if (get(unsavedGate)) {
    if (get(modal) === "unsavedNotes") return false; // the question is on screen already
    settle(false); // another dialog took its place: ask anew
  }
  const { left, kept } = await saveEverything();
  if (left.length === 0) return true;
  if (get(unsavedGate)) return false;
  modalBefore = get(modal);
  unsavedGate.set({ reason, notes: left, kept, retries: 0 });
  modal.set("unsavedNotes");
  return new Promise((resolve) => (answer = resolve));
}

function finish(go: boolean): void {
  // The conflict dialog, if it was open, still needs its answer.
  modal.set(modalBefore === "conflict" && !get(conflictInfo) ? "none" : modalBefore);
  settle(go);
}

function settle(go: boolean): void {
  unsavedGate.set(null);
  const resolve = answer;
  answer = null;
  resolve?.(go);
}

export async function retryUnsaved(): Promise<void> {
  const { left, kept } = await saveEverything();
  if (!get(unsavedGate)) return; // answered meanwhile
  if (left.length === 0) finish(true);
  else if (activeTabNeedsChoice()) {
    // Trying again cannot help: the file has another version now. Stay, and let the user choose.
    finish(false);
    await checkActiveTabForDrift();
  } else unsavedGate.update((g) => g && { ...g, notes: left, kept, retries: g.retries + 1 });
}

/** Saves the text as one file where the user chooses. The question stays open: the notes themselves are still not saved. */
export async function saveUnsavedCopy(): Promise<void> {
  const notes = get(unsavedGate)?.notes ?? [];
  if (notes.length === 0) return;
  const name = (n: UnsavedNote) => n.filename.replace(/\.txt$/, "");
  const text = notes.length === 1 ? notes[0].content : notes.map((n) => `${name(n)}\n\n${n.content}`).join("\n\n");
  await saveTextFile(`chrononote-${name(notes[0])}.md`, text, "md");
}

export function leaveUnsaved(): void {
  finish(true);
}

export function stayWithUnsaved(): void {
  finish(false);
}

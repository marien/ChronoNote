/** Everything that writes note content to disk and keeps the "all notes"
 * read-cache honest. Split out of `controller.ts` in the v0.5.0 refactor;
 * `controller.ts` re-exports it. Depends only on `./stores`, `./tauriApi`
 * and types — no cycle back to `controller.ts`. */
import { ChangeSet, Text } from "@codemirror/state";
import { get } from "svelte/store";
import * as api from "./tauriApi";
import { recordSave } from "./saveFigures";
import { editorChanges } from "./editor/editorChanges";
import {
  backendKind,
  editorApi,
  activeTabId,
  conflictInfo,
  getTabCleanHash,
  markTabClean,
  notesChangedBySync,
  oneDriveAccount,
  saveState,
  showToast,
  tabs,
  type SaveState,
} from "./stores";
import type { NoteTab } from "./types";
import { registerSyncHooks, syncOneDriveNow } from "./oneDriveSync";
import { EMPTY_CONTENT_HASH, sha256Hex } from "./hash";
import { t } from "./i18n";
import { notesIndex } from "./notesIndex";
import { hasRecoveryText, keepForRecovery, readRecoveryFile, type UnsavedNote } from "./recoveryFile";
import {
  addPrefetched,
  diskEpoch,
  ensureLoaded,
  invalidateDiskLayer,
  isDiskLoaded,
  removeDiskNote,
  setDiskNote,
  whenDiskReadSettled,
} from "./notesIndex/diskLayer";

/** How a write protects against overwriting a version it hasn't seen. */
export type WriteGuard =
  | { kind: "tabBaseline" } // the open tab's clean hash, read right before the write
  | { kind: "hash"; hash: string } // a hash the caller read itself
  // A tab being closed: its clean hash is gone by the time the write runs, so the baseline travels with the write.
  // A save of the same file still running at close lands after that baseline was taken; its hash wins, and is filled in
  // here. Not on a `retry`: by then the chain can hold the save of a tab that was opened on the file since.
  // `tabId`: the closed tab, to tell its own running saves from a line put in the file by something else (§563).
  | { kind: "closing"; baseline: string | undefined; retry?: boolean; tabId?: string }
  | { kind: "none" };

/** Writes to one filename run in order, so each reads its expected hash after the previous one landed. */
const writeChains = new Map<string, Promise<unknown>>();
/** The hash of the last write that succeeded in a filename's current chain, and the tab it came from. A write whose tab
 * was closed while it waited has no clean hash to read; this is what the file holds by then (unless someone else changed
 * it). Only for text of that same tab: any other text was not typed on top of it and would silently replace it (§563). */
const chainHashes = new Map<string, { hash: string; tabId: string | undefined }>();

function ownChainHash(filename: string, tabId: string | undefined): string | undefined {
  const last = chainHashes.get(filename);
  return last && tabId !== undefined && last.tabId === tabId ? last.hash : undefined;
}

/** Set from boot.ts (persistence can't import drift.ts: drift imports persistence). */
let onWriteConflict: ((filename: string) => Promise<void>) | null = null;
export function setWriteConflictHandler(fn: ((filename: string) => Promise<void>) | null) {
  onWriteConflict = fn;
}

// --- Debounced autosave on typing, immediate on deliberate actions ---

const SAVE_DELAY_MS = 400;
/** §548: typing without a pause still reaches the disk this often. */
const MAX_SAVE_WAIT_MS = 5000;
/** §548: waits before a failed save is tried again; the last one repeats. */
const RETRY_DELAYS_MS = [2000, 5000, 15_000, 60_000];

/** One timer per tab: the autosave after typing, or the retry of a failed save. Being in here is what makes
 * `flushAllPendingSaves` (closing, updating, switching folders) write the tab now. */
const saveTimers: Record<string, ReturnType<typeof setTimeout>> = {};
/** When the text now waiting for its autosave was first changed. */
const waitingSince = new Map<string, number>();
/** Failed saves in a row, per tab. */
const saveFailures = new Map<string, number>();

function startSaveTimer(tabId: string, delayMs: number): void {
  clearTimeout(saveTimers[tabId]);
  saveTimers[tabId] = setTimeout(() => {
    delete saveTimers[tabId];
    void persistTab(tabId);
  }, delayMs);
}

/** `failures`: how often in a row, 1 or more. */
function retryDelay(failures: number): number {
  return RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1];
}

/** A failed save is tried again by itself. New typing has its own, earlier timer: leave that one alone. */
function scheduleRetry(tabId: string): void {
  const failures = (saveFailures.get(tabId) ?? 0) + 1;
  saveFailures.set(tabId, failures);
  if (!(tabId in saveTimers)) startSaveTimer(tabId, retryDelay(failures));
}

// --- §549: text that is not in its file yet -----------------------------

/** What happens to text whose file changed meanwhile. Resolves to false when that could not be stored either. */
type ConflictKeeper = (filename: string, content: string) => Promise<boolean | void>;

/** The text of a closed tab, until it is in its file (or kept as a conflict copy). */
interface ClosedNote extends UnsavedNote {
  onConflict: ConflictKeeper;
  /** The tab it was typed in. */
  tabId?: string;
  /** Of the save that is running. */
  guard?: { tabId?: string };
  /** Refused by its file, and not in a conflict copy yet (§563). */
  refused?: boolean;
  /** A tab shows and saves this text now. */
  adopted?: boolean;
  /** From an earlier session: the file's text at that point is kept as an earlier version. */
  recovered: boolean;
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
}
const closedNotes = new Set<ClosedNote>();

/** Open tabs whose save was refused because the file has a newer version, with the baseline it was refused on: once the
 * tab gets another baseline (reloaded, or the user chose), the refusal is settled. `copy`: that text is safe in a
 * conflict copy. */
const refused = new Map<string, { baseline: string | undefined; copy?: string }>();

function refusal(tab: NoteTab): "none" | "open" | "copied" {
  const r = refused.get(tab.id);
  if (!r || r.baseline !== getTabCleanHash(tab.id)) return "none";
  return r.copy === tab.content ? "copied" : "open";
}

/** The tab was given the text its file has now: whatever was open about its earlier text is settled. */
export function settleTab(tab: NoteTab): void {
  textOfDeletedFile.delete(tab.id);
  refused.delete(tab.id);
  failedFilenames.delete(tab.filename);
  failedWrites.delete(tab.filename);
  recomputeSaveState();
}

/** How often a tab was given the text of its file. A save that was already waiting then has the text from before it, and
 * would be written on top of the version the tab has just taken over (§563). */
const reloads = new Map<string, number>();

export function tabReloaded(tab: NoteTab): void {
  reloads.set(tab.id, (reloads.get(tab.id) ?? 0) + 1);
  settleTab(tab);
}

/** Tabs whose file was deleted on disk, with the text it had. Unchanged since: nothing to save, and when the file is
 * back the tab just reloads (§554). */
const textOfDeletedFile = new Map<string, string>();

export function markFileDeleted(tab: { id: string; content: string }): void {
  textOfDeletedFile.set(tab.id, tab.content);
}

export function isTextOfDeletedFile(tab: { id: string; content: string }): boolean {
  return getTabCleanHash(tab.id) === EMPTY_CONTENT_HASH && textOfDeletedFile.get(tab.id) === tab.content;
}

/** The refused text of this tab is stored as a conflict copy. */
export function markKeptAsCopy(tabId: string, content: string): void {
  const r = refused.get(tabId);
  if (r) r.copy = content;
}

/** True when saving this tab again would only make another conflict copy of the same text. */
export function isKeptAsCopy(tab: NoteTab): boolean {
  return refusal(tab) === "copied";
}

/** True when the note on screen can only be saved after the user chose between two versions. */
export function activeTabNeedsChoice(): boolean {
  const tab = get(tabs).find((x) => x.id === get(activeTabId));
  return !!tab && refusal(tab) === "open";
}

/** Tabs whose text is in no other list for a moment: just before the conflict dialog shows, and while the user's choice
 * in it is being stored. Until `release` it counts as unsaved, so it stays in the recovery file (§563). */
const beingStored = new Set<string>();

export function holdUnsaved(tabId: string): { release: (stored: boolean) => void } {
  beingStored.add(tabId);
  return {
    release(stored) {
      beingStored.delete(tabId);
      const tab = get(tabs).find((x) => x.id === tabId);
      if (!stored && tab) {
        failedFilenames.add(tab.filename); // until its next save lands
        recomputeSaveState();
        void updateRecovery();
      } else updateRecoverySoon();
    },
  };
}

/** Text the disk refused, or that waits for the user's choice between two versions. */
function unsavedNotes(): UnsavedNote[] {
  const waiting = get(conflictInfo)?.tabId;
  const open = get(tabs)
    .filter((x) => !x.isScratchpad && (failedFilenames.has(x.filename) || x.id === waiting || beingStored.has(x.id) || refusal(x) === "open"))
    .map((x) => ({ filename: x.filename, content: x.content, baseline: getTabCleanHash(x.id) ?? null }));
  const closed = [...closedNotes]
    .filter((c) => c.failures > 0 || c.recovered || c.refused || failedFilenames.has(c.filename))
    .map(({ filename, content, baseline }) => ({ filename, content, baseline }));
  // Closed empty after its save had failed: until its file is gone, the old text can still come back (§566).
  const deleting = [...deletions]
    .filter((d) => failedFilenames.has(d.filename))
    .map(({ filename, content, baseline }) => ({ filename, content, baseline }));
  return [...open, ...closed, ...deleting];
}

let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
function updateRecovery(): Promise<boolean> {
  clearTimeout(recoveryTimer);
  recoveryTimer = undefined;
  return keepForRecovery(unsavedNotes());
}
/** §554: a page that is closed gets no time for a save, which takes a few steps. The recovery text of the web app is
 * stored at once, so everything still on its way goes there too; the next start puts it back when the save didn't land. */
export function keepPendingForRecovery(): void {
  const onTheWay = get(tabs)
    .filter((x) => !x.isScratchpad && (pendingSaveTabIds.has(x.id) || inFlightFilenames.has(x.filename)))
    .map((x) => ({ filename: x.filename, content: x.content, baseline: getTabCleanHash(x.id) ?? null }));
  const closed = [...closedNotes].map(({ filename, content, baseline }) => ({ filename, content, baseline }));
  const all = [...onTheWay, ...closed, ...[...deletions].map(({ filename, content, baseline }) => ({ filename, content, baseline })), ...unsavedNotes()];
  const notes = all.filter((n, i) => all.findIndex((x) => x.filename === n.filename && x.content === n.content) === i);
  if (notes.length > 0) void keepForRecovery(notes, { now: true });
}

/** Typing on, saving and closing change what is unsaved; nothing to do while nothing is. */
function updateRecoverySoon(): void {
  if (hasRecoveryText() && recoveryTimer === undefined) recoveryTimer = setTimeout(() => void updateRecovery(), 500);
}

/** One attempt to store a closed note, or the one already running. Never rejects. */
function saveClosed(note: ClosedNote): Promise<void> {
  note.running ??= trackWrite(saveClosedNote(note)).finally(() => (note.running = undefined));
  return note.running;
}

/** Before a note is opened: a save from an earlier close of it gets its chance first, so the file is read after it. */
export async function settleClosedNote(filename: string): Promise<void> {
  // Closed empty, and its file is being deleted (§563): when that fails, the empty text is the one to show.
  await Promise.allSettled([...deletions].filter((d) => d.filename === filename).map((d) => d.done));
  for (const note of [...closedNotes]) if (note.filename === filename) await saveClosed(note);
}

export function hasClosedNote(filename: string): boolean {
  return [...closedNotes, ...deletions].some((n) => n.filename === filename);
}

/** A note is open again while its text from before still isn't in the file: the tab shows that text and saves it. Also
 * when a save of it is running just now (§563): that one belongs to the tab from here on, which saves after it. */
export function adoptClosedNote(tabId: string): void {
  const tab = get(tabs).find((x) => x.id === tabId && !x.isScratchpad);
  const note = tab && [...closedNotes].filter((n) => n.filename === tab.filename).at(-1);
  if (!note) return;
  clearTimeout(note.timer);
  closedNotes.delete(note);
  note.adopted = true;
  if (note.guard) note.guard.tabId = tabId;
  if (note.baseline) markTabClean(tabId, note.baseline);
  // Still not in its file, so it stays in the recovery file until this tab's save has landed (§554).
  if (note.failures > 0 || note.recovered) failedFilenames.add(note.filename);
  setTabText(tabId, note.content);
  const now = get(tabs).find((x) => x.id === tabId);
  if (now) scheduleSave(now);
}

/** One attempt to store a closed note; a failure plans the next one. */
async function saveClosedNote(note: ClosedNote): Promise<void> {
  clearTimeout(note.timer);
  if (!closedNotes.has(note)) return; // its folder is no longer the open one
  const { filename, content } = note;
  let failed = false;
  const guard: WriteGuard = { kind: "closing", baseline: note.baseline ?? undefined, retry: note.failures > 0, tabId: note.tabId };
  note.guard = guard;
  try {
    // Behind a save that is still running, this one queues at once: it needs the hash that save leaves (§554).
    const held = writeChains.has(filename) ? null : ((await landedAfterAll(filename)) ?? note.baseline);
    if (held && !writeChains.has(filename) && (await sha256Hex(content)) === held) {
      failedFilenames.delete(filename); // it is what the file holds
      recomputeSaveState();
      return;
    }
    await (note.recovered
      ? writeNoteAndInvalidateCache(filename, content, guard, { keepVersion: true })
      : writeNoteAndInvalidateCache(filename, content, guard));
  } catch (e) {
    if (note.adopted) return; // the tab's own save goes on with it, and asks when there is another version
    if (isWriteConflictError(e)) {
      note.refused = true;
      // The text the tab was opened with, and a line was put in the file since: nothing of the user's to keep (§563).
      if (!note.recovered && (await sha256Hex(content)) === guard.baseline) {
        invalidateDiskLayer();
        return;
      }
      // A retry can find its own text there: the earlier write did land, only its answer was lost.
      failed = !(note.failures > 0 && (await holds(filename, content))) && (await note.onConflict(filename, content)) === false;
    } else {
      failed = true;
      if (note.failures === 0) showToast(get(t)("toast.persistence.failedToSaveNote", undefined));
    }
  } finally {
    // Forgotten while this ran (another folder was opened): a retry would write into that folder.
    if (failed && closedNotes.has(note)) {
      note.failures++;
      note.baseline = guard.baseline ?? null;
      note.timer = setTimeout(() => void saveClosed(note), retryDelay(note.failures));
      void updateRecovery();
    } else {
      closedNotes.delete(note);
      updateRecoverySoon();
    }
  }
}

async function holds(filename: string, content: string): Promise<boolean> {
  try {
    return ((await api.readNote(filename)) ?? "") === content; // a cleared note whose file is gone is done too
  } catch {
    return false;
  }
}

/** Counts `p` as a write in flight until it settles, so closing the app waits for it. */
function trackWrite(p: Promise<void>): Promise<void> {
  const tracked: Promise<void> = p.finally(() => inFlightWrites.delete(tracked));
  inFlightWrites.add(tracked);
  return tracked;
}

/** At start, before the tabs are read: text the last session could not save goes into its file. If the file changed
 * since, `onConflict` keeps the text next to it. Returns the notes that were put back. */
export async function putBackUnsavedNotes(onConflict: ConflictKeeper): Promise<string[]> {
  const putBack: string[] = [];
  const left = await readRecoveryFile();
  // All of them count as unsaved from here on, so a crash halfway loses nothing.
  const notes = left.map((n): ClosedNote => {
    // Without a known version, only a file that doesn't exist (or is empty) may be written.
    return { ...n, baseline: n.baseline ?? EMPTY_CONTENT_HASH, onConflict, recovered: true, failures: 0 };
  });
  for (const note of notes) closedNotes.add(note);
  for (const note of notes) {
    if (await holds(note.filename, note.content)) {
      closedNotes.delete(note);
      continue;
    }
    let copied = false;
    note.onConflict = async (filename, content) => {
      copied = true;
      return onConflict(filename, content);
    };
    await saveClosed(note);
    if (!copied && !closedNotes.has(note)) putBack.push(note.filename);
  }
  if (left.length > 0) await updateRecovery();
  return putBack;
}

/** Saves everything that can be saved and names the notes whose text is still not in their file (§549): the disk
 * refuses it, or the file changed and the user has not chosen a version yet. They are in the recovery file when
 * `kept` is true. */
export async function saveEverything(): Promise<{ left: UnsavedNote[]; kept: boolean }> {
  // Again when a new save was planned meanwhile: typing, or a note whose file turned out to be deleted.
  let kept = true;
  for (let round = 0; round < 5; round++) {
    await flushAllPendingSaves();
    for (const tab of get(tabs)) {
      // Not merely "no save planned": compare with what the file held, so no path that forgot to save goes unnoticed.
      if (tab.isScratchpad || tab.id === get(conflictInfo)?.tabId) continue;
      if (!getTabCleanHash(tab.id)) continue;
      if (isTextOfDeletedFile(tab)) continue;
      const same = await matchesDisk(tab);
      // Typed on during that check: its answer is about older text, and the newer one can be the save that failed (§554).
      if (get(tabs).find((x) => x.id === tab.id)?.content !== tab.content) continue;
      if (same) failedFilenames.delete(tab.filename); // a failed write from elsewhere, not this text
      else await persistTab(tab.id);
    }
    await Promise.allSettled([...inFlightWrites]);
    kept = await updateRecovery(); // before the question below: typing can go on during this too (§554)
    // A retry that waits is no reason for another round; text typed since the last try is, also in a note that failed.
    const planned = Object.keys(saveTimers).some((id) => waitingSince.has(id) || !saveFailures.has(id));
    if (inFlightWrites.size === 0 && !planned) break;
  }
  return { left: unsavedNotes(), kept };
}

/** True when closing the page now would leave text behind (the web app asks the browser to warn). */
export function hasUnsavedNotes(): boolean {
  return unsavedNotes().length > 0;
}

/** At a switch to another notes folder: what is left of the old one stays in that folder's own recovery file, and no
 * save of it may run any more. Returns how to go on after all, for when the switch fails. */
export function forgetUnsavedNotes(): () => void {
  const closed = [...closedNotes];
  const failed = [...failedFilenames];
  const planned = Object.keys(saveTimers);
  const deleting = [...deletions];
  deletions.clear();
  clearTimeout(recoveryTimer);
  recoveryTimer = undefined;
  for (const note of closedNotes) clearTimeout(note.timer);
  closedNotes.clear();
  refused.clear();
  for (const id of Object.keys(saveTimers)) cancelScheduledSave(id);
  failedFilenames.clear();
  failedWrites.clear();
  saveFailures.clear();
  return () => {
    for (const name of failed) failedFilenames.add(name);
    for (const note of deleting) deletions.add(note);
    for (const note of closed) {
      closedNotes.add(note);
      void saveClosed(note);
    }
    for (const tab of get(tabs)) if (planned.includes(tab.id)) scheduleSave(tab);
  };
}

// --- §100/§102: ambient save-state, derived from the *active* tab -------
//
// `saveState` describes the tab the user is looking at, so a background
// write for another tab can't stomp it, a genuine failure isn't masked
// by a later unrelated success, and a §94 conflict cancelling the
// pending write doesn't leave it stuck on "saving".

/** Tab ids with a debounced write queued (or just fired, pre-dispatch). */
const pendingSaveTabIds = new Set<string>();
/** Filenames with an `api.writeNote` promise in flight. */
const inFlightFilenames = new Set<string>();
/** Filenames whose last write *failed*; cleared by the next success. */
const failedFilenames = new Set<string>();

export function recomputeSaveState() {
  const t = get(tabs).find((x) => x.id === get(activeTabId));
  let next: SaveState;
  if (!t || t.isScratchpad) next = "idle";
  else if (failedFilenames.has(t.filename)) next = "error";
  else if (pendingSaveTabIds.has(t.id) || inFlightFilenames.has(t.filename)) next = "saving";
  else next = "saved";
  saveState.set(next);
}

/** Every disk write currently in flight (`api.writeNote` promise not yet
 * settled). `flushAllPendingSaves` awaits these so the app-close barrier
 * (§93) can guarantee nothing typed is still on its way to disk when the
 * window is destroyed. */
const inFlightWrites = new Set<Promise<unknown>>();

let scratchpadDraftTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleScratchpadDraftSave() {
  if (scratchpadDraftTimer) clearTimeout(scratchpadDraftTimer);
  scratchpadDraftTimer = setTimeout(() => {
    scratchpadDraftTimer = null;
    flushScratchpadDrafts();
  }, 400);
}

export function flushScratchpadDrafts() {
  const currentTabs = get(tabs);
  const drafts: Record<string, string> = {};
  for (const t of currentTabs) {
    if (t.isScratchpad && t.content.trim().length > 0) {
      drafts[t.filename] = t.content;
    }
  }
  api.saveScratchpadDrafts(drafts).catch(() => {});
}

let cloudPushTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleCloudPush() {
  if (get(backendKind) !== "web") return;
  if (!get(oneDriveAccount)) return;
  if (cloudPushTimer) clearTimeout(cloudPushTimer);
  cloudPushTimer = setTimeout(() => {
    cloudPushTimer = null;
    void syncOneDriveNow();
  }, 2000);
}

/** Queue a disk write for `tab` 400ms out, replacing any pending write
 * for the same tab. Scratchpads never touch disk, but save local drafts. */
export function scheduleSave(tab: NoteTab) {
  if (tab.isScratchpad) {
    scheduleScratchpadDraftSave();
    return;
  }
  pendingSaveTabIds.add(tab.id); // §100: reads as "Saving…" until the write lands
  recomputeSaveState();
  const since = waitingSince.get(tab.id) ?? Date.now();
  waitingSince.set(tab.id, since);
  startSaveTimer(tab.id, Math.max(0, Math.min(SAVE_DELAY_MS, since + MAX_SAVE_WAIT_MS - Date.now())));
}

/** True when the tab's text is byte-for-byte what the file held when it was
 * last loaded or written (the §94 clean baseline). Writing it would change
 * nothing but the file's timestamp — which a cloud-sync client treats as an
 * edit — and, if the file has changed on disk since (another device synced a
 * newer version in), would overwrite that newer version with this stale
 * text. With no baseline yet the answer is "don't know", i.e. write. */
async function matchesDisk(tab: NoteTab): Promise<boolean> {
  // §554: an earlier save that was reported as failed may be what the file holds now.
  const landed = await landedAfterAll(tab.filename);
  // Remember it: with the older version kept as "what the file holds", undoing the edit would look like no change.
  if (landed && get(tabs).some((x) => x.id === tab.id)) {
    markTabClean(tab.id, landed);
    await forgetFailedUpTo(tab.filename, landed);
  }
  const clean = landed ?? getTabCleanHash(tab.id);
  const same = !!clean && (await sha256Hex(tab.content)) === clean;
  const failed = failedWrites.get(tab.filename);
  if (!same || landed || !failed) return same;
  // The edit of a failed save was undone. The file decides whether that save is over (§565): kept on the list, it would
  // make the same text written by another device look like our own. While the file can't be read, nobody knows.
  const hash = await api.getFileMetadata(tab.filename).then((m) => m.contentHash, () => undefined);
  if (hash === undefined || (hash && (await isOwnFailedWrite(tab.filename, hash)))) return false;
  if (failedWrites.get(tab.filename) === failed) failedWrites.delete(tab.filename);
  return true;
}

/** The saves on their way, each with the tab it is for. */
const runningWrites = new Set<() => string | undefined>();

/** `matchesDisk`, but never while a save of this tab is on its way (§563): the file is about to hold that text, so going
 * back to the text from before it is a change that has to be saved too. */
async function nothingToSave(tab: NoteTab): Promise<boolean> {
  const saving = () => [...runningWrites].some((of) => of() === tab.id);
  const before = saving();
  return (await matchesDisk(tab)) && !before && !saving();
}

/** Write a tab's note to disk unless it's unchanged (see `matchesDisk`).
 * Reads the latest tab content from store at execution time to avoid stale
 * closure overwrites. Registered as in flight for the whole check-and-write,
 * so the app-close barrier (§93) still waits for it. */
function persistTab(tabId: string): Promise<void> {
  waitingSince.delete(tabId);
  // Only the first failure in a row shows a message; the retries keep the mark on the tab.
  const isRetry = saveFailures.has(tabId);
  const p: Promise<void> = (async () => {
    let tab = get(tabs).find((t) => t.id === tabId);
    if (!tab || tab.isScratchpad) {
      pendingSaveTabIds.delete(tabId);
      saveFailures.delete(tabId);
      recomputeSaveState();
      return;
    }
    let unchanged = await nothingToSave(tab);
    // Typed on during that check: the newer text, or this save could land after a later one and undo it (§563).
    for (let now = get(tabs).find((x) => x.id === tabId); now && now.content !== tab.content; ) {
      tab = now;
      unchanged = await nothingToSave(tab);
      now = get(tabs).find((x) => x.id === tabId);
    }
    // Settled either way from here: the "Saving…" mark goes now, and a real
    // write moves the filename into `inFlightFilenames` synchronously, so
    // there's no "saved" flicker in between. Not when more was typed during the check: that text still waits (§554).
    if (!(tabId in saveTimers)) pendingSaveTabIds.delete(tabId);
    // Closed meanwhile: the close saved it (`persistClosingTab`), with the right guard.
    // The same text is in a conflict copy already: saving again would only make another one. And a note that was deleted
    // elsewhere only comes back when it was typed in (§554), not because its tab was left.
    if (unchanged || isKeptAsCopy(tab) || isTextOfDeletedFile(tab) || !get(tabs).some((x) => x.id === tabId)) {
      // The text is what the file holds, or held when it was deleted: nothing left to save.
      if (unchanged || isTextOfDeletedFile(tab)) failedFilenames.delete(tab.filename);
      saveFailures.delete(tabId);
      updateRecoverySoon();
      recomputeSaveState();
      return;
    }
    await writeNoteAndInvalidateCache(tab.filename, tab.content, { kind: "tabBaseline" });
  })()
    .catch((e) => {
      if (!isWriteConflictError(e) && !isRetry) showToast(get(t)("toast.persistence.failedToSaveNote", undefined));
    })
    .finally(() => inFlightWrites.delete(p));
  inFlightWrites.add(p);
  return p;
}

/** Cancel any pending debounced write for `tabId` and write its current
 * content now — called before switching away from or closing a tab so no
 * keystroke is lost. */
export function flushSave(tabId: string) {
  const timer = saveTimers[tabId];
  if (timer) {
    clearTimeout(timer);
    delete saveTimers[tabId];
  }
  const tab = get(tabs).find((t) => t.id === tabId);
  if (tab && !tab.isScratchpad) {
    void persistTab(tabId);
  } else {
    pendingSaveTabIds.delete(tabId);
    recomputeSaveState();
  }
}

/** Drop a tab's pending debounced write *without* writing it — used while
 * a §94 conflict prompt is open for that tab, so a stale autosave can't
 * clobber the disk version out from under the user's decision. */
export function cancelScheduledSave(tabId: string) {
  const timer = saveTimers[tabId];
  if (timer) {
    clearTimeout(timer);
    delete saveTimers[tabId];
  }
  waitingSince.delete(tabId);
  saveFailures.delete(tabId);
  pendingSaveTabIds.delete(tabId);
  recomputeSaveState();
}

/** App-close barrier (§93): fire every debounced write immediately, then
 * wait for those plus anything already mid-flight to finish. Resolves
 * once each of them has been tried. Never rejects (individual write failures
 * already surface a toast); `saveEverything` tells what is left after it. */
export async function flushAllPendingSaves(): Promise<void> {
  flushScratchpadDrafts();
  for (const tabId of Object.keys(saveTimers)) flushSave(tabId);
  for (const note of closedNotes) if (note.failures > 0) void saveClosed(note);
  await Promise.allSettled([...inFlightWrites]);
}

// --- The "all notes" disk read-cache (§38) ---

/** The expensive part of "all notes" is the disk read — the merge with
 * currently-open tabs' live (possibly unsaved) content below is cheap and
 * always re-run, so a cached disk layer can't go stale with respect to
 * anything actually open right now. The disk layer itself (its "needs a
 * fresh read" state, the read in flight) lives in `notesIndex/diskLayer.ts`;
 * it is invalidated by `writeNoteAndInvalidateCache()` and on a directory
 * switch. (§38 — this used to unconditionally re-read every file on every
 * single Action Drawer / Search / Date-picker / History open.) */

/** Force the next `ensureLoaded()` to re-read from disk. */
export function invalidateDiskNotesCache() {
  invalidateDiskLayer();
}

/** §451: a sync wrote or deleted these notes in local storage. Re-reads just those into the disk layer so
 * `notesIndex` (and views built on it, like the status bar's due item or Actions view) catches up without a
 * full read. If the disk layer was never read, the next full read sees them anyway; if it was invalidated
 * while the index already holds a previous full read, read it all again. */
export async function updateNotesInCache(filenames: string[]): Promise<void> {
  await whenDiskReadSettled();
  if (isDiskLoaded() && filenames.length > 0) {
    const read = await Promise.all(
      filenames.map(async (fn) => {
        try {
          return [fn, await api.readNote(fn)] as const;
        } catch {
          return [fn, undefined] as const; // not a note the cache holds (or a transient read error): leave it
        }
      }),
    );
    if (isDiskLoaded()) {
      for (const [fn, content] of read) {
        if (content === null) removeDiskNote(fn);
        else if (content !== undefined) setDiskNote(fn, content);
      }
    }
  }
  if (!isDiskLoaded() && get(notesIndex).loaded) await ensureLoaded();
  if (filenames.length > 0) notesChangedBySync.update((n) => n + 1);
}

// A conflict waiting for the user's choice is unsaved text too; typing on while a save fails changes what to keep.
conflictInfo.subscribe((c) => (c ? void updateRecovery() : updateRecoverySoon()));
tabs.subscribe(updateRecoverySoon);

registerSyncHooks({
  flushPendingSaves: flushAllPendingSaves,
  invalidateCache: invalidateDiskNotesCache,
  notesChanged: updateNotesInCache,
});

/** A fast, small-batch alternative to `ensureLoaded()` — reads just
 * the given filenames (the date picker's currently visible ~42-cell
 * month grid, typically) via individual `readNote` calls in parallel,
 * so a handful of days' dots/bold show immediately instead of waiting
 * on `ensureLoaded()`'s full read of however much history lives
 * in the notes folder (only slow the very first time anything asks for
 * it each session — the disk layer is cached after that). Skips
 * anything the index already has an entry for or belonging to an open,
 * non-scratchpad tab. */
export async function prefetchNotesForDates(filenames: string[]): Promise<void> {
  const known = get(notesIndex).entries;
  const openNames = new Set(get(tabs).filter((t) => !t.isScratchpad).map((t) => t.filename));
  const toFetch = filenames.filter((fn) => !known.has(fn) && !openNames.has(fn));
  if (toFetch.length === 0) return;
  // The notes index takes what was read only if no folder switch, invalidation or full read happened meanwhile.
  const epoch = diskEpoch();
  const fetched = await Promise.all(toFetch.map(async (fn) => [fn, await api.readNote(fn)] as const));
  if (diskEpoch() !== epoch) return;
  for (const [fn, content] of fetched) {
    if (content !== null) addPrefetched(fn, content);
  }
}

/** All disk writes should go through this rather than calling
 * `api.writeNote()` directly, so the disk-read cache above knows when it
 * might be stale. Skips invalidation when the written filename already
 * has an open, non-scratchpad tab — that case is always correctly
 * reflected by `notesIndex`'s live-tab overlay regardless of
 * the disk layer's staleness, so ordinary autosave (the overwhelming
 * majority of writes) doesn't pay for a refetch. Only a write for a
 * filename with *no* open tab — `promoteScratchpad`'s brand-new today
 * file, `forwardActionToToday`'s no-open-tab fallback — actually needs to
 * invalidate. */
export function writeNoteAndInvalidateCache(
  filename: string,
  content: string,
  guard: WriteGuard = { kind: "none" },
  options?: { keepVersion?: boolean },
): Promise<void> {
  const hasOpenTab = get(tabs).some((t) => !t.isScratchpad && t.filename === filename);
  if (!hasOpenTab) invalidateDiskLayer();
  return writeNoteRaw(filename, content, guard, options);
}

/** Read-change-write for a note with no open tab, guarded by the hash read with it.
 * Retries twice if the file changed in between. Returns the text that was written; when `change` returns the
 * text of an existing file unchanged, nothing is written (a rewrite would only touch the file for the sync client).
 * `options.keepVersion` keeps the previous text as an earlier version (§6.6). */
export async function updateNoteOnDisk(
  filename: string,
  change: (current: string) => string,
  options?: { keepVersion?: boolean },
): Promise<string> {
  if (hasClosedNote(filename)) {
    // Text from its last close still waits for the disk (§554): first that, or the change would go into older text.
    await settleClosedNote(filename);
    if (hasClosedNote(filename)) throw new Error(`${filename}: earlier text is not saved yet`);
  }
  for (let attempt = 1; ; attempt++) {
    const { content, metadata } = await api.readNoteWithMetadata(filename);
    const next = change(content ?? "");
    // Nothing to change, also for a file that doesn't exist: no write (and no empty file created).
    if ((content ?? "") === next) return next;
    // A file that doesn't exist yet matches the empty-content hash, so creating it is guarded too:
    // if another device creates it in between, the write is refused and retried.
    const guard: WriteGuard = { kind: "hash", hash: metadata.contentHash ?? EMPTY_CONTENT_HASH };
    try {
      await writeNoteAndInvalidateCache(filename, next, guard, options);
      return next;
    } catch (e) {
      if (!isWriteConflictError(e) || attempt >= 3) throw e;
    }
  }
}

/** True for the error `write_note` / `delete_note` return when the file on disk is no longer
 * the version the caller expected (Rust: `CONFLICT_ERROR_PREFIX`; the TS backends throw the same text). */
export function isWriteConflictError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("conflict: note changed on disk");
}

/** #63: deletes the file of a dated tab that closes empty. `expectedHash` is the tab's clean
 * baseline: if the file changed on disk since (synced in from another device), the backend
 * refuses and the file is kept. Any other failure: the emptied text is saved like that of any closed tab, until it lands,
 * so the old text doesn't come back (§554). Caches are updated only once the outcome is known. Closing the app and
 * switching folders wait for it, like for any save. */
export function deleteNoteAndInvalidateCache(filename: string, expectedHash: string, tabId: string | undefined): Promise<void> {
  const emptied: Deletion = { filename, content: "", baseline: expectedHash };
  deletions.add(emptied);
  emptied.done = trackWrite(deleteEmptiedNote(emptied, expectedHash, tabId));
  return emptied.done;
}

async function deleteEmptiedNote(emptied: Deletion, expectedHash: string, tabId: string | undefined): Promise<void> {
  const { filename } = emptied;
  try {
    // Behind a save that is still running (§565): from this same tab, that one is what the file holds by then.
    const running = writeChains.get(filename);
    if (running) {
      const landed = await running.then(() => ownChainHash(filename, tabId), () => undefined);
      if (!deletions.has(emptied)) return; // another folder was opened meanwhile
      if (landed) emptied.baseline = expectedHash = landed;
    }
    if (failedWrites.has(filename)) emptied.baseline = (await landedAfterAll(filename)) ?? expectedHash;
    await deleteEmptied(emptied, emptied.baseline ?? expectedHash, tabId);
  } finally {
    deletions.delete(emptied);
    updateRecoverySoon();
  }
}

/** Notes that closed empty and whose file is being deleted. */
interface Deletion extends UnsavedNote {
  done?: Promise<void>;
}
const deletions = new Set<Deletion>();

function deleteEmptied(emptied: Deletion, expectedHash: string, tabId: string | undefined): Promise<void> {
  const { filename } = emptied;
  return api.deleteNote(filename, expectedHash).then(
    () => {
      failedWrites.delete(filename);
      failedFilenames.delete(filename); // or the note would count as unsaved once it is opened again (§566)
      removeDiskNote(filename);
      scheduleCloudPush();
    },
    (err) => {
      if (isWriteConflictError(err)) {
        // The newer file stays and the cleared text is given up: nothing here waits for the disk any more (§569).
        failedWrites.delete(filename);
        failedFilenames.delete(filename);
        invalidateDiskLayer(); // the file has content we haven't read
        showToast(get(t)("toast.persistence.keptChangedNote", { filename }));
      } else if (deletions.has(emptied)) { // not when another folder was opened meanwhile: that would write there
        persistClosingTab(filename, "", expectedHash, async () => {
          invalidateDiskLayer();
          showToast(get(t)("toast.persistence.keptChangedNote", { filename }));
        }, tabId);
      }
    },
  );
}

/** #46: a tab is about to close with content that may not yet be reflected
 * in the disk-read cache above. `writeNoteAndInvalidateCache` deliberately
 * skips invalidating while a tab is open — relying on the live-tab overlay
 * in `notesIndex` instead — but `closeTab()` flushes the save
 * *before* removing the tab from the `tabs` store, so at that exact moment
 * `hasOpenTab` is still `true` and no invalidation happens. The live
 * overlay then disappears the instant the tab is actually gone, and
 * nothing was ever left to correct the cache: a resolved action's dot
 * could keep showing on the date picker (or a stale line in the Action
 * Drawer / Search "All Files" / Section History) indefinitely, until some
 * unrelated write happened to invalidate the whole cache.
 *
 * Patches the cached entry directly with the tab's own last content,
 * rather than invalidating the whole cache (§38's expensive-full-reread
 * concern) — that content is exactly what `flushSave` is writing (or just
 * wrote) to disk. Before the first read `raw` of the disk layer is left
 * alone (the first real read after that will be correct regardless), but
 * the notes index already knows the text. */
export function noteClosingWithContent(filename: string, content: string): void {
  setDiskNote(filename, content);
}

/** §554: the last texts whose write was reported as failed, per note. Such a write can have reached the file after all
 * (another program holds it right after the rename). When the file then holds one of these, that is this app's own
 * text and not somebody else's change. */
const failedWrites = new Map<string, string[]>();

export async function isOwnFailedWrite(filename: string, hash: string): Promise<boolean> {
  for (const text of failedWrites.get(filename) ?? []) if ((await sha256Hex(text)) === hash) return true;
  return false;
}

/** The file turned out to hold the failed write with this hash, and its tab goes on from there. That one and those before
 * it are settled: when the file has one of those texts again later, somebody else made it so (§565). */
export async function forgetFailedUpTo(filename: string, hash: string): Promise<void> {
  // A refusal from before it is settled too (§566): the tab can get the baseline it was about once more.
  const tab = get(tabs).find((x) => !x.isScratchpad && x.filename === filename);
  if (tab) refused.delete(tab.id);
  for (const text of failedWrites.get(filename) ?? []) {
    if ((await sha256Hex(text)) !== hash) continue;
    const now = failedWrites.get(filename) ?? [];
    const left = now.slice(now.indexOf(text) + 1);
    if (left.length > 0) failedWrites.set(filename, left);
    else failedWrites.delete(filename);
    return;
  }
}

/** The hash of the file when it holds the text of a write that was reported as failed. */
async function landedAfterAll(filename: string): Promise<string | undefined> {
  if (!failedWrites.has(filename)) return undefined;
  const hash = await api.getFileMetadata(filename).then((m) => m.contentHash, () => null);
  // Not when a save landed during this check (§563): the file has that newer text now.
  return hash && (await isOwnFailedWrite(filename, hash)) && failedWrites.has(filename) ? hash : undefined;
}

function writeNoteRaw(
  filename: string,
  content: string,
  guard: WriteGuard,
  options?: { keepVersion?: boolean },
): Promise<void> {
  const previous = writeChains.get(filename) ?? Promise.resolve();
  const tabNow = guard.kind === "tabBaseline" ? get(tabs).find((t) => !t.isScratchpad && t.filename === filename) : undefined;
  const baselineNow = tabNow ? getTabCleanHash(tabNow.id) : undefined;
  const reloadsNow = tabNow && reloads.get(tabNow.id);
  let outdated = false;
  const p = previous
    .catch(() => {})
    .then(() => (failedWrites.has(filename) && guard.kind !== "hash" ? landedAfterAll(filename) : undefined))
    .then((landed) => {
      outdated = !!tabNow && reloads.get(tabNow.id) !== reloadsNow;
      if (outdated) return undefined;
      let expected: string | undefined;
      if (guard.kind === "hash") expected = guard.hash;
      else if (guard.kind === "closing") {
        if (!guard.retry) guard.baseline = ownChainHash(filename, guard.tabId) ?? guard.baseline;
        expected = guard.baseline;
      }
      else if (guard.kind === "tabBaseline") {
        const tab = get(tabs).find((t) => !t.isScratchpad && t.filename === filename);
        // Closed while this write waited: never unguarded, use what the chain or the tab last knew.
        expected = tab ? getTabCleanHash(tab.id) : (ownChainHash(filename, tabNow?.id) ?? baselineNow);
      }
      if (landed) expected = landed;
      const started = performance.now();
      const write = options
        ? api.writeNote(filename, content, expected, options)
        : api.writeNote(filename, content, expected);
      return write.then((meta) => {
        recordSave({ ms: performance.now() - started });
        return meta;
      });
    });
  const from = () => (guard.kind === "closing" ? guard.tabId : tabNow?.id);
  runningWrites.add(from);
  inFlightWrites.add(p);
  inFlightFilenames.add(filename);
  recomputeSaveState();
  const done = p.then(
    (meta) => {
      runningWrites.delete(from);
      inFlightWrites.delete(p);
      inFlightFilenames.delete(filename);
      if (outdated) return recomputeSaveState();
      failedFilenames.delete(filename); // only now: during a retry the text is still not in the file
      failedWrites.delete(filename);
      recomputeSaveState();
      if (meta?.contentHash) chainHashes.set(filename, { hash: meta.contentHash, tabId: from() });
      // §94: the disk now matches this content; re-baseline the tab. Not for a closed tab's save: a tab open on the
      // same file now was read before it landed, and its text is not this content.
      const tab = get(tabs).find((t) => !t.isScratchpad && t.filename === filename);
      // Nor for a line put in a note that was not open: a tab opened during that write has the text from before it, and
      // with this hash its next save would silently overwrite the line (§554).
      if (tab && (tab.id === from() || tab.content === content)) {
        markTabClean(tab.id, meta?.contentHash);
        // Settled for good (§563): a later save can bring the file back to the very text the refusal was about.
        refused.delete(tab.id);
      }
      if (tab) saveFailures.delete(tab.id);
      updateRecoverySoon();
      scheduleCloudPush();
    },
    async (err) => {
      runningWrites.delete(from);
      inFlightWrites.delete(p);
      inFlightFilenames.delete(filename);
      if (isWriteConflictError(err)) {
        // Not a disk failure: the file changed under us. The handler opens the conflict dialog
        // (active tab) or keeps the text as a conflict copy (background tab).
        failedFilenames.delete(filename);
        recomputeSaveState();
        if (guard.kind === "tabBaseline") {
          const tab = get(tabs).find((x) => !x.isScratchpad && x.filename === filename);
          // §554: "Keep mine" stored this very text while this save was on its way: nothing is refused.
          const stored = !!tab && (await sha256Hex(tab.content)) === getTabCleanHash(tab.id);
          if (tab && !stored && refusal(tab) === "none") refused.set(tab.id, { baseline: getTabCleanHash(tab.id) });
          if (onWriteConflict && !(stored && tab.id !== get(activeTabId))) await onWriteConflict(filename);
          void updateRecovery();
        }
      } else {
        if (!failedFilenames.has(filename)) recordSave("failed"); // once, not for every retry
        // Not for a line put in another note: its caller says it failed, and there is no text here that still waits.
        // Marking the note made it "not saved" for good once it was opened (§554).
        if (guard.kind !== "hash") {
          failedFilenames.add(filename);
          // Nor here: a text in a tab was not typed on top of that line, so its save may not replace it.
          failedWrites.set(filename, [...(failedWrites.get(filename) ?? []).filter((x) => x !== content), content].slice(-5));
        }
        recomputeSaveState();
        const failedTab = get(tabs).find((x) => !x.isScratchpad && x.filename === filename);
        if (failedTab && guard.kind === "tabBaseline") {
          scheduleRetry(failedTab.id);
          void updateRecovery();
        }
      }
      throw err; // callers still see the failure
    },
  );
  writeChains.set(filename, done);
  void done
    .catch(() => {})
    .finally(() => {
      if (writeChains.get(filename) === done) {
        writeChains.delete(filename);
        chainHashes.delete(filename);
      }
    });
  return done;
}

/** Saves a tab that is being closed (its store entry is gone by the time the write runs). Registered as in flight at
 * once, like `persistTab`, so quitting right after a close still waits for it. A refused write hands the text to
 * `onConflict`, which keeps it as a conflict copy. A failed one is tried again until it lands (§549). */
export function persistClosingTab(
  filename: string,
  content: string,
  baseline: string | undefined,
  onConflict: ConflictKeeper,
  tabId: string | undefined,
): void {
  const note: ClosedNote = { filename, content, baseline: baseline ?? null, onConflict, tabId, recovered: false, failures: 0 };
  closedNotes.add(note);
  void saveClosed(note);
}

// --- Editing ---

export function updateActiveTabContent(newContent: string) {
  const list = get(tabs);
  const idx = list.findIndex((t) => t.id === get(activeTabId));
  if (idx === -1) return;
  const updated = { ...list[idx], content: newContent };
  const next = [...list];
  next[idx] = updated;
  tabs.set(next);
  scheduleSave(updated);
}

/** Set a tab's content, persist it, and — if it's the active tab — push
 * the new text into the live editor. Returns the new tab list (the
 * caller does the `tabs.set`). Used by every path that rewrites a note
 * from outside the editor: the Action Drawer, section import, the
 * copy/paste-forward defer. */
export function writeTabContent(
  tabId: string,
  newContent: string,
  list: NoteTab[],
  options?: { keepVersion?: boolean },
): NoteTab[] {
  cancelScheduledSave(tabId);
  const idx = list.findIndex((t) => t.id === tabId);
  if (idx === -1) return list;
  const next = [...list];
  next[idx] = { ...next[idx], content: newContent };
  if (!next[idx].isScratchpad) {
    writeNoteAndInvalidateCache(next[idx].filename, newContent, { kind: "tabBaseline" }, options).catch((e) => {
      if (!isWriteConflictError(e)) showToast(get(t)("toast.persistence.failedToSaveNote", undefined));
    });
  }
  if (tabId === get(activeTabId) && editorApi) editorApi.setContent(newContent);
  return next;
}

function setTabText(tabId: string, content: string): void {
  tabs.set(get(tabs).map((x) => (x.id === tabId ? { ...x, content } : x)));
  if (tabId === get(activeTabId) && editorApi) editorApi.setContent(content, { outside: true });
}

/** `writeTabContent` for a change the user did not make by typing (F1: a meeting added from the calendar): the same
 * save, but the text goes in as an outside change, so it is not an undo step and the caret stays on its text.
 * Sets the `tabs` store itself. */
export function applyOutsideTabContent(tabId: string, newContent: string, options?: { keepVersion?: boolean }): void {
  cancelScheduledSave(tabId);
  const tab = get(tabs).find((x) => x.id === tabId);
  if (!tab) return;
  setTabText(tabId, newContent);
  if (!tab.isScratchpad) {
    writeNoteAndInvalidateCache(tab.filename, newContent, { kind: "tabBaseline" }, options).catch((e) => {
      if (!isWriteConflictError(e)) showToast(get(t)("toast.persistence.failedToSaveNote", undefined));
    });
  }
}

/** `writeTabContent` for a caller that must know the text reached the disk (the phone companion reports changes as
 * applied). Awaits the write; when it fails, the phone's change is removed while keeping any user edits made
 * meanwhile, and the error is thrown. A write refused because the file changed on disk is not an error here:
 * the tab keeps the change and the usual conflict dialog decides between the versions. */
export async function writeTabContentAndWait(
  tabId: string,
  newContent: string,
  restoreTo: string,
  options?: { keepVersion?: boolean; alreadyAppliedInEditor?: boolean },
): Promise<void> {
  cancelScheduledSave(tabId);
  const tab = get(tabs).find((x) => x.id === tabId && !x.isScratchpad);
  if (!tab) throw new Error("the tab was closed");
  if (!options?.alreadyAppliedInEditor) {
    setTabText(tabId, newContent);
  }
  const writeOpts = options?.keepVersion !== undefined ? { keepVersion: options.keepVersion } : undefined;
  try {
    await writeNoteAndInvalidateCache(tab.filename, newContent, { kind: "tabBaseline" }, writeOpts);
  } catch (e) {
    if (isWriteConflictError(e)) return;
    const current = get(tabs).find((x) => x.id === tabId)?.content;
    if (current !== undefined) {
      let restored = restoreTo;
      if (current !== newContent) {
        // Invert only the phone's diff and map it through whatever the user typed meanwhile.
        const phone = ChangeSet.of(editorChanges(restoreTo, newContent), restoreTo.length);
        const user = ChangeSet.of(editorChanges(newContent, current), newContent.length);
        const undo = phone.invert(Text.of(restoreTo.split("\n")));
        restored = undo.map(user).apply(Text.of(current.split("\n"))).toString();
      }
      setTabText(tabId, restored);
    }
    throw e;
  }
}

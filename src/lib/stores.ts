/** Every piece of app state the UI binds to lives here — the Svelte
 * stores plus the two non-store singletons (`editorApi`, the per-tab
 * editor-view-state map). `controller.ts` re-exports all of it
 * (`export * from "./stores"`) and holds the *behaviour* that reads and
 * writes it, so components can keep importing either `./stores` or
 * `./controller`. Split out of `controller.ts` in the v0.5.0 refactor so
 * that file is about what happens, not what exists. */
import { derived, get, writable, type Readable } from "svelte/store";
import {
  closeOverlay,
  isOpen,
  modalFromStack,
  openOverlay,
  overlays,
  type NonModalOverlayKind,
} from "./overlays";
import { todayISO } from "./date";
import type { LineKind } from "./lineKind";
import type { LineSectionRole } from "./tokens";
import type {
  ActionSnapshotItem,
  ColorMode,
  HistoryDestination,
  LanguageMode,
  NoteTab,
  RenameTarget,
  SearchResultItem,
  SectionOccurrence,
  StartupTabMode,
  SyncHealth,
  ThemeMode,
} from "./types";
import type { SyncConflict } from "./tauriCommands";
import type { BackupStatus, ConflictCopy, TabLabelStyle } from "./generated/tauri-types";

export type ModalKind =
  | "none"
  | "date"
  | "actions"
  | "history"
  | "search"
  | "safety"
  | "settings"
  | "shortcuts"
  | "about"
  | "unsavedScratchpads"
  // §549: text that could not be saved, asked about before closing, updating or switching folders.
  | "unsavedNotes"
  | "conflict"
  | "commandPalette"
  // #56: the top bar's collapsed-action overflow popover — same
  // anchored-popover shape as "date", not a centred `.overlay` card.
  | "topBarMore"
  // Calendar sync (v0.9.0) review step, after "Sync calendar for this day".
  | "syncReview"
  // OneDrive sync: notes whose local and cloud versions couldn't be
  // merged automatically, waiting on the user's choice.
  | "syncConflicts"
  // §550: many notes disappeared from OneDrive at once; remove them here too?
  | "heldRemovals"
  | "phoneChanges"
  // A dropped YYYY-MM-DD.txt that differs from the note already there: the user picks what to keep.
  | "droppedNotes"
  // Earlier versions of a note (Proposal B2).
  | "versions"
  // §551 / §552.
  | "restoreBackup"
  | "conflictCopies"
  | "weekReview"
  | "person"
  | "rename";

export const tabs = writable<NoteTab[]>([]);
export const activeTabId = writable<string>("");
export interface BackStackEntry {
  filename: string;
  lineIdx: number;
}
export const backStack = writable<BackStackEntry[]>([]);
export const forwardStack = writable<BackStackEntry[]>([]);
export const navToastVisible = writable<boolean>(false);
/** #72: today's date, kept live via `boot.ts`'s `wireDateRollover()` — a
 * plain `todayISO()` call inside a template expression (as the top bar's
 * past/today/future tab colouring used to do) only ever re-evaluates when
 * *something else* Svelte is already watching changes, which usually
 * isn't true across a midnight rollover (nothing else about the UI
 * necessarily changes right then). Reading `$currentDateISO` instead
 * makes "today changed" a real reactive dependency, so tab colours (and
 * anything else date-relative) actually refresh at midnight instead of
 * waiting for an unrelated re-render (switching tabs, resizing, typing)
 * to happen to pick up the new date. */
export const currentDateISO = writable<string>(todayISO());
export const notesDir = writable<string>("");
/** Up to 5 previously-used notes folders, most-recent-first — spec §39.
 * Maintained server-side (Rust) in `set_notes_dir`; this store just
 * mirrors whatever `AppConfig` last reported. */
export const recentNotesDirs = writable<string[]>([]);
export const colorMode = writable<ColorMode>("color");
/** #48: light / dark / system — independent of `colorMode` above (the
 * glyph palette). Mirrors `AppConfig.themeMode`; `applyThemeModeToDom()`
 * (`boot.ts`) reflects it onto `<html data-theme>` for `app.css`. */
export const themeMode = writable<ThemeMode>("system");
/** i18n roadmap: UI display language override. Mirrors
 * `AppConfig.languageMode`. `"system"` means "no override" — `./i18n`'s
 * `locale` store resolves the actual display language from the
 * browser/webview's own reported language in that case. */
export const languageMode = writable<LanguageMode>("system");
/** Soft word-wrap in the editor (§80). Mirrors `AppConfig.wordWrap`;
 * `EditorPane` subscribes to it and reconfigures a CodeMirror compartment
 * live, so toggling takes effect without a remount. Off by default. */
export const wordWrap = writable<boolean>(false);
/** Spell check in the editor (D2). Mirrors `AppConfig.spellCheck`;
 * `EditorPane` subscribes to it and reconfigures a CodeMirror compartment
 * live. Off by default. */
export const spellCheck = writable<boolean>(false);
/** Spell check languages override (L1). Mirrors AppConfig.spellLanguages.
 * null = not chosen yet (use default). */
export const spellLanguages = writable<string[] | null>(null);
/** §99: cap the editor text column to a ~720px reading measure. Mirrors
 * `AppConfig.readableLineLength`; `EditorPane` reads it (with `wordWrap`)
 * to toggle a max-width wrapper live. On by default, but only visible
 * when `wordWrap` is also on. */
export const readableLineLength = writable<boolean>(true);
/** §v0.12.2: user-configurable editor canvas font size in pixels (12–18). Defaults to 13. */
export const fontSize = writable<number>(13);
/** §v0.12.2: user-configurable editor line height ratio (1.30–1.80). Defaults to 1.6. */
export const lineHeight = writable<number>(1.6);
/** §v0.12.2: pure black (#000000) OLED canvas mode toggle. Layered on dark theme. */
export const pureBlack = writable<boolean>(false);
/** Startup tab preference on the first launch of the day ("today" | "smart_last_active"). */
export const startupTabMode = writable<StartupTabMode>("today");
/** Show status bar setting (on by default). Mirrors AppConfig.statusBarVisible. */
export const statusBarVisible = writable<boolean>(true);
/** How dated tabs are labelled in the tab strip. Mirrors AppConfig.tabLabelStyle. */
export const tabLabelStyle = writable<TabLabelStyle>("iso");
/** History pane width share of the window (0.18 - 0.60). Mirrors AppConfig.historyPaneShare. */
export const historyPaneShare = writable<number>(0.30);
/** Actions pane width share of the window (0.18 - 0.60). Mirrors AppConfig.actionsPaneShare. */
export const actionsPaneShare = writable<number>(0.30);
/** §v0.12.2: distraction-free Zen mode canvas. */
export const isZenMode = writable<boolean>(false);

export const syncHealth = writable<SyncHealth | null>(null);

/** Dropped notes whose name already exists with different text, waiting on the user
 * (`DroppedNotesModal`). Held in memory only: nothing is written until a choice is made. */
export interface DroppedNoteConflict {
  name: string;
  existing: string;
  dropped: string;
}
export const droppedConflicts = writable<DroppedNoteConflict[]>([]);
export const syncHealthPopoverOpen = overlayFlag("syncHealth");

/** Whether the top bar should show icon+label (true) or icon-only (false) —
 * driven by the OS window being maximized or fullscreen. */
export const chromeExpanded = writable<boolean>(false);

/** Action Drawer's "Only Open" toggle (§44), remembered across drawer
 * opens/closes for the rest of the session rather than resetting to a
 * fixed default every time — in-memory only, like `chromeExpanded` above,
 * not persisted to disk. Defaults to on at launch. */
export const actionDrawerShowOnlyOpen = writable<boolean>(true);
export const actionDrawerDueView = writable<boolean>(false);
/** Action Drawer groups the user collapsed (`collapseKey`): session only, never persisted. Replace the set on
 *  change so subscribers notice. */
export const actionDrawerCollapsed = writable<Set<string>>(new Set());
export const actionDrawerScopeRequest = writable<"open" | "other" | "all" | null>(null);
export const actionDrawerFilterRequest = writable<string | null>(null);
export const weekReviewYear = writable<number>(0);
export const weekReviewWeek = writable<number>(0);
export const weekReviewShowDone = writable<boolean>(false);
export const personViewName = writable<string | null>(null);
export const renameModalTarget = writable<RenameTarget | null>(null);


export const toastMessage = writable<string>("");
export const toastAction = writable<(() => void) | null>(null);
export const statusPos = writable<{ line: number; col: number }>({ line: 1, col: 1 });
/** #37/#38: the current editor selection, for the status-bar left zone —
 * `null` when nothing is selected (a bare caret). `lines` counts the
 * document lines the selection touches (1 for an in-line selection). */
export const statusSelection = writable<{ lines: number } | null>(null);
export const statusCounts = writable<{ open: number; closed: number; forwarded: number }>({
  open: 0,
  closed: 0,
  forwarded: 0,
});
/** Word count of the active tab's content — status-bar left zone (§100).
 * Kept in sync by `boot.ts`'s active-status subscription, same as
 * `statusCounts`. */
export const statusWordCount = writable<number>(0);

/** §100: ambient autosave state for the status-bar centre zone.
 *   `idle`   nothing written this session / scratchpad
 *   `saving` a disk write is in flight
 *   `saved`  the last disk write succeeded
 *   `error`  the last disk write failed (a toast also fired)
 * Driven by `persistence.ts`. Distinct from the per-tab drift baseline
 * (§94) — this is only about *our* writes reaching disk. */
export type SaveState = "idle" | "saving" | "saved" | "error";
export const saveState = writable<SaveState>("idle");

/** §108: the non-modal in-document find bar (Ctrl/Cmd+F). `findOpen` toggles
 * the floating widget docked top-right of the editor; `findMatch` mirrors
 * "N of M" as the editor reports it. The editor stays fully live while
 * this is open — it's not a modal. */
export const findOpen = overlayFlag("find");
export const findReplaceOpen = writable<boolean>(false);
export const findMatch = writable<{ current: number; total: number }>({ current: 0, total: 0 });

/** The overlay stack (`overlays.ts`) is the source of truth for what is open;
 * `modal` and the four boolean flags below are views of it with the old
 * writable API (`$modal`, `modal.set(k)`, `get(modal)`), so no reader or writer
 * had to change. Only one modal is open at a time, as before: `set` replaces
 * the modal entry (if any) and leaves find / drawer / popover entries alone. */
const NON_MODAL_KINDS: ReadonlySet<string> = new Set(["find", "mobileTabs", "folderPicker", "syncHealth"]);
function setModal(k: ModalKind): void {
  overlays.update((s) => {
    const rest = s.filter((o) => NON_MODAL_KINDS.has(o.kind));
    // Keep the non-modal entries' relative order; the modal goes on top.
    return k === "none" ? rest : [...rest, { kind: k, dismissable: k !== "conflict" }];
  });
}
export const modal = {
  subscribe: modalFromStack.subscribe,
  set: setModal,
  update(fn: (k: ModalKind) => ModalKind): void {
    setModal(fn(get(modalFromStack)));
  },
};
/** #71: which Settings tab to land on when Settings is opened next —
 * read once by `SettingsModal.svelte` as its initial `activeSettingsTab`
 * (falling back to the usual "appearance" default when unset), then
 * cleared, so an ordinary Settings open right after still starts on the
 * first tab as always. Set by `openSettingsOnNotesFolder` (the status
 * bar's folder icon/name, §71) — a generic "which tab" store rather than
 * a single-purpose boolean, in case a future entry point needs the same
 * mechanism for a different tab. */
export const settingsInitialTab = writable<string | null>(null);
/** §v0.12.2: file import preview passed from drag-and-drop into SettingsModal. */
export const pendingImportPreview = writable<{ bundle: any; noteCount: number } | null>(null);
/** Populated once at startup (`initApp`) for the About drawer — read live
 * from Tauri rather than hardcoded, so it can't drift from whatever
 * version is actually running. Empty string until then. */
export const appVersion = writable<string>("");

/** Which of the three entry points booted this frontend — set explicitly
 * by each `main*.ts` (never inferred from which backend engine happens to
 * be installed, since the mock backend itself powers *two* of these:
 * `main.ts`'s dev-only `?mock` branch pretends to be `"desktop"` for
 * Playwright, while `main-demo.ts` uses the exact same `MockBackend`
 * engine but declares `"demo"`). Defaults to `"desktop"`, correct for
 * both the real Tauri build and that dev/test mock path. Gates the UI
 * differences the web-app design doc calls for: `"web"` hides the Notes
 * Location and Updates settings sections and shows the browser-storage
 * status-bar badge; anything other than `"demo"` shows the Data
 * (export/import) section. */
export const backendKind = writable<"desktop" | "demo" | "web">("desktop");
/** §458: a debug build of the desktop app (`tauri dev` or `tauri build --debug`): the top bar shows a DEV badge, the
 * Peek bar an orange stripe, and the window title "ChronoNote (dev)". Set once in `main.ts`; never in a release build. */
export const devBuild = writable(false);

/** Form-factor detection: whether the current viewport or device is
 * touch/mobile-oriented (< 600px or pointer: coarse). Drives the Mobile
 * Accessory Bar and compact header with the Tab Drawer. Set for real in
 * `App.svelte`'s `pointer: coarse` media-query listener on mount. */
export const isMobile = writable<boolean>(false);
export const editorFocused = writable(false);
export const currentLineKind = writable<LineKind>("plain");

/** A boolean view of one non-modal overlay kind, with a writable's API. */
function overlayFlag(kind: NonModalOverlayKind): Readable<boolean> & {
  set(v: boolean): void;
  update(fn: (v: boolean) => boolean): void;
} {
  const open = isOpen(kind);
  const set = (v: boolean): void => (v ? openOverlay({ kind, dismissable: true }) : closeOverlay(kind));
  return { subscribe: open.subscribe, set, update: (fn) => set(fn(get(open))) };
}

/** Whether the mobile tab drawer (bottom sheet) is currently open. */
export const mobileTabDrawerOpen = overlayFlag("mobileTabs");

/** Connected Microsoft account info for OneDrive sync. */
export const oneDriveAccount = writable<{ email: string; displayName: string } | null>(null);

/** Chosen notes folder in OneDrive. */
export const oneDriveFolder = writable<{ folderId: string; folderPath: string } | null>(null);

/** Whether the OneDrive folder picker is open outside Settings - right after a web
 * sign-in with no folder chosen yet, or from the status bar's "Choose a folder". */
export const oneDriveFolderPickerOpen = overlayFlag("folderPicker");

/** OneDrive synchronization status. */
export const oneDriveSyncStatus = writable<"idle" | "syncing" | "offline" | "error">("idle");
/** Notes the OneDrive sync engine is holding back because the phone and
 * cloud versions diverged in a way it couldn't merge (see `syncConflicts.ts`). */
export const syncConflicts = writable<SyncConflict[]>([]);
/** True while a OneDrive sync is running (see `oneDriveSync.ts`) — drives the
 * spinner in the status bar and the disabled "Sync now" button. */
export const oneDriveSyncing = writable(false);

/** Web only: true from the moment the page redirects to Microsoft's
 * sign-in page until the `?code=` it comes back with has been exchanged
 * (see `boot.ts`'s `initOneDriveSync`) — the real outcome arrives only
 * after a full page reload, possibly with the Settings modal not even
 * open anymore, so this can't just be local state there. Always stays
 * `false` on desktop, which already blocks until it has a real result. */
export const oneDriveConnecting = writable<boolean>(false);
/** The last sync said the stored OneDrive sign-in has expired (see `signInExpired.ts`). The notes
 * on this device are untouched; Settings and the cloud popover offer "Sign in again". Cleared by
 * a successful sync or a new sign-in. */
export const oneDriveSignInExpired = writable<boolean>(false);

/** The one OneDrive sync state the UI shows (the status-bar cloud button and the sync health popover
 * both read this, so they cannot disagree). Precedence: an expired sign-in first (nothing can sync until
 * the user signs in again), then a running sync, then the engine's last reported status. */
export type OneDriveSyncState = "signInExpired" | "syncing" | "offline" | "error" | "idle";

export function oneDriveSyncStateOf(
  signInExpired: boolean,
  syncing: boolean,
  status: "idle" | "syncing" | "offline" | "error",
): OneDriveSyncState {
  if (signInExpired) return "signInExpired";
  if (syncing || status === "syncing") return "syncing";
  return status;
}

export const oneDriveSyncState: Readable<OneDriveSyncState> = derived(
  [oneDriveSignInExpired, oneDriveSyncing, oneDriveSyncStatus],
  ([expired, syncing, status]) => oneDriveSyncStateOf(expired, syncing, status),
);

/** §update-check: whether ChronoNote silently checks github.com for a
 * newer release on launch. Mirrors `AppConfig.autoCheckUpdates` — on by
 * default (disclosed + toggleable in Settings). */
export const autoCheckUpdates = writable<boolean>(true);

/** §F1: whether ChronoNote checks the early-updates channel for newer releases.
 * Mirrors `AppConfig.earlyUpdates` — off by default. */
export const earlyUpdates = writable<boolean>(false);

/** Calendar sync's "Sync calendar for this day" button is opt-in — hidden
 * from the top bar/More actions/command palette entirely until turned on
 * in Settings. Mirrors `AppConfig.calendarSyncEnabled`, off by default. */
export const calendarSyncEnabled = writable<boolean>(false);
/** Whether Calendar sync adds new meetings automatically. Mirrors `AppConfig.calendarAutoAdd`, on by default. */
export const calendarAutoAdd = writable<boolean>(true);
/** User's name used as the owner of their own actions when copying a meeting as minutes. Mirrors `AppConfig.minutesName`. */
export const minutesName = writable<string>("");
/** §551: the folder that gets a second copy of every backup, "" for none. Mirrors `AppConfig.backupSecondDir`. */
export const backupSecondDir = writable<string>("");
export const backupStatus = writable<BackupStatus | null>(null);
export const backupRunning = writable(false);
/** §552: what is in `.chrononote-conflicts/`. */
export const conflictCopies = writable<ConflictCopy[]>([]);
/** Meeting titles automatically added per date (`YYYY-MM-DD`), mirrored from `TabSession.autoAddedMeetings`. */
export const autoAddedMeetings = writable<Record<string, string[]>>({});
/** Whether `.agenda.json` currently exists in the notes folder — drives
 * graying out the sync button rather than hiding it (that's what
 * `calendarSyncEnabled` is for). Refreshed at boot, on window focus, and
 * after switching notes folders (`calendarSyncActions.ts::refreshAgendaFileExists`)
 * — never polled continuously, since the file is expected to change only
 * while ChronoNote is unfocused (an external process wrote it). */
export const agendaFileExists = writable<boolean>(false);
/** Whether the active tab's note content differs from external calendar meetings
 * in `.agenda.json` (new, removed, or reordered meetings). Drives the notification pip
 * on the calendar-sync button and MoreActionsModal. */
export const calendarSyncHasDiff = writable<boolean>(false);
/**
 *   `idle`       nothing checked yet this session
 *   `checking`   a check is in flight
 *   `upToDate`   the last check found no newer release
 *   `available`  a newer release exists — `updateAvailableVersion` is set
 *   `downloading` the user clicked "Download & install"
 *   `ready`      downloaded and installed; a restart finishes it
 *   `error`      the last check or download/install failed — see
 *                `updateErrorMessage`
 * Driven by `updates.ts`, read by the About drawer and the status-bar
 * launch-time banner. */
export type UpdateStatus = "idle" | "checking" | "upToDate" | "available" | "downloading" | "ready" | "error";
export const updateStatus = writable<UpdateStatus>("idle");
export const updateAvailableVersion = writable<string | null>(null);
export const updateReleaseNotes = writable<string | null>(null);
/** Unix ms of the last update check that completed (found an update or not), for About's "Checked 3 minutes ago". */
export const updateLastChecked = writable<number | null>(null);
export const updateDownloadProgress = writable<{ doneBytes: number; totalBytes: number } | null>(null);
export const updateErrorMessage = writable<string | null>(null);
/** Whether the error in `updateErrorMessage` came from the check or from the
 * download/install - the install failing wants a different message and a
 * "download it from GitHub instead" way out. */
export const updateErrorDuring = writable<"check" | "install">("check");
/** §555: the version this computer ran before the one running now; null when unknown or not older. */
export const previousVersion = writable<string | null>(null);
/** The update is downloaded and the installer is being started. */
export const updateInstalling = writable(false);

/** #50: set on boot when the running version differs from `AppConfig.lastSeenVersion` (after an in-place update): the
 * version just updated *to*, for the info bar's "Updated to vX.Y.Z — What's new". `null` otherwise. §415: the version is
 * recorded as seen only when the notice is clicked or closed (`menu.ts`), so it survives reloads until then. */
export const justUpdatedToVersion = writable<string | null>(null);

/** #w1-infobar: session-only set of dismissed InfoBar keys (e.g. `update:${version}`, `conflicts:${count}`). */
export const dismissedInfoBars = writable<Set<string>>(new Set());

export const pendingCloseTabId = writable<string | null>(null);
export const pendingBatchCloseTabIds = writable<string[]>([]);
export const safetyMessage = writable<string>("");
export const pendingNotesDirSwitch = writable<string | null>(null);
export const unsavedScratchpadNames = writable<string[]>([]);
/** Which flow raised the unsaved-scratchpads gate: a notes-folder switch
 * (§39) or an app quit (§93 close barrier). `null` when the gate isn't
 * up. Drives the modal's wording and which resolve handlers its buttons
 * call. */
export const scratchpadGateContext = writable<"switch" | "close" | null>(null);

/** #66: "copy to next occurrence" couldn't find a target via search, so
 * the date picker is reused to ask for one — this is what's waiting to
 * be resolved once a date is picked (`commitDatePick` in `tabs.ts`
 * checks this before falling back to its normal "jump to this date"
 * behavior). `closeAllModals()` clears it too, so cancelling the picker
 * (Escape, outside click) abandons the copy rather than leaving it to
 * hijack some later, unrelated use of the same picker. */
export interface CopyForwardPending {
  /** The source note's filename — not necessarily an open tab (2026-09-24:
   * a Section History take-over's source is often a note you're only
   * browsing, not one you have open). */
  sourceFilename: string;
  fromLine: number;
  toLine: number;
  /** The matching-normalized section title being searched for. */
  targetHeader: string;
  /** What a brand-new section's header should read, if the picked date's
   * note doesn't have one yet — the source note's own header text (no
   * calendar title is available in this fallback path). */
  newSectionHeaderText: string;
}
export const copyForwardPending = writable<CopyForwardPending | null>(null);

export interface DueDatePending {
  tabId: string;
  lineIdx: number;
  partFrom: number;
  anchor: { left: number; top: number; bottom: number };
}
export const dueDatePending = writable<DueDatePending | null>(null);

/** §451: counts syncs that changed notes in local storage, so a view holding its own snapshot of all notes (the
 * Actions view on Other notes / All files) can rebuild it. */
export const notesChangedBySync = writable(0);
export const actionSnapshot = writable<ActionSnapshotItem[]>([]);
/** One entry per dated note that has the section at all — past, today, and
 * future, whether or not it has any content — so Section History's
 * occurrence list can show (and let you browse into) every occurrence the
 * same way. 2026-09-24 redesign: this is now the drawer's only data model —
 * see docs/design/section-history-browse-and-carry-forward-roadmap.md. */
export const historyOccurrences = writable<SectionOccurrence[]>([]);
/** #62: whether `openMeetingHistory()`'s disk read is still in flight —
 * the drawer opens immediately rather than waiting for it, so it needs
 * something to show meanwhile. Almost always false in practice once
 * `boot.ts`'s background cache warm has had a chance to finish; this is
 * the fallback for whenever it hasn't (a very fast keypress, or a large
 * notes folder). */
export const historyLoading = writable<boolean>(false);
export const historyTargetHeader = writable<string>("");
/** The tab History was opened from — a snapshot taken once at open time,
 * since where a "take it over" can land (`historyDestinations` below) is
 * fixed for the whole drawer session, not re-decided per occurrence
 * browsed. */
export const historyOpenedFromTabId = writable<string>("");
/** Where a take-over can land, computed once when the drawer opens (see
 * `HistoryDestination`'s own doc comment in `types.ts`) — one entry
 * (`"here"`) when the opened-from note is today/future/a scratchpad, or
 * one or two (`"today"`, always; `"next"` when a next occurrence exists)
 * when it's in the past. Empty only transiently, while `historyLoading`. */
export const historyDestinations = writable<HistoryDestination[]>([]);
export const searchResultsStore = writable<SearchResultItem[]>([]);
/** #z1-history-pane: tracked window width and whether Section History is docked side-by-side. */
export const windowWidth = writable<number>(typeof window !== "undefined" ? window.innerWidth : 1200);
export const historyDocked = writable<boolean>(false);

/** Calendar sync review — the state of one pending "Sync from a list…" (or
 * the file-based "Sync calendar for this day") review, from submit to
 * confirm. `null` when no review is in progress. */
export type CalendarSyncRemovalChoice = "flag" | "discard" | "move";

export interface CalendarSyncRemoval {
  header: string;
  lines: string[];
  choice: CalendarSyncRemovalChoice;
  /** Only used when `choice === "move"`; an ISO date string. */
  moveDate: string;
}

export interface CalendarSyncNewItem {
  title: string;
  checked: boolean;
}

export interface CalendarSyncReviewState {
  tabId: string;
  originalContent: string;
  agendaTitles: string[];
  /** #78: titles of the day's cancelled/declined/forwarded meetings (see `computeCalendarSync`). */
  removedTitles: string[];
  /** §446: meeting starts by title, so ad-hoc calls are placed by their time (see `computeCalendarSync`). */
  agendaStarts: Record<string, string>;
  newItems: CalendarSyncNewItem[];
  reorderedTitles: string[];
  removedEmpty: string[];
  removals: CalendarSyncRemoval[];
}

export const calendarSyncReview = writable<CalendarSyncReviewState | null>(null);

export function getActiveTabId(): string {
  return get(activeTabId);
}

/** Dismiss whatever modal is open. A one-liner over the `modal` store,
 * but called from nearly every component and behaviour module, so it
 * lives next to the store rather than in any one feature file. */
export function closeAllModals() {
  modal.set("none");
  // #66: a copy-forward waiting on a picked date is abandoned, not
  // resolved, if the picker closes any other way (Escape, outside click).
  copyForwardPending.set(null);
  dueDatePending.set(null);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** Flash a transient message in the status bar; auto-clears after 2.4s. */
/** Messages longer than this don't fit the status bar's one-line message slot: they are shown
 * in a wrapping toast instead (`App.svelte`), and stay up long enough to read. */
export const LONG_TOAST_CHARS = 60;

export interface ToastOptions {
  action?: () => void;
  durationMs?: number;
}

export function showToast(msg: string, options?: ToastOptions | (() => void)) {
  const action = typeof options === "function" ? options : options?.action;
  const durationMs = typeof options === "function" ? undefined : options?.durationMs;
  // §415: the "Updated to vX" notice lives in the info bar now, not in this message slot: a message no longer clears it.
  toastMessage.set(msg);
  toastAction.set(action ?? null);
  if (toastTimer) clearTimeout(toastTimer);
  const ms = durationMs ?? (msg.length > LONG_TOAST_CHARS ? Math.min(12000, 3000 + msg.length * 60) : 2400);
  toastTimer = setTimeout(() => {
    toastMessage.set("");
    toastAction.set(null);
  }, ms);
}

export function dismissToast() {
  if (toastTimer) clearTimeout(toastTimer);
  toastMessage.set("");
  toastAction.set(null);
}

export function runToastAction() {
  const action = get(toastAction);
  dismissToast();
  action?.();
}

export function setStatusPosition(line: number, col: number) {
  statusPos.set({ line, col });
}

export function setStatusSelection(sel: { lines: number } | null) {
  statusSelection.set(sel);
}

export interface EditorApi {
  getContent: () => string;
  setContent: (text: string, options?: { outside?: boolean }) => void;
  insertAtCursor: (text: string) => void;
  jumpToLine: (lineIdx: number) => void;
  getCursorLineIdx: () => number;
  /** #66: the current selection, extended to whole lines (a bare caret
   * counts as just its own line) — `text` is exactly those lines
   * verbatim, `fromLine`/`toLine` are 0-based and inclusive. */
  getSelection: () => { text: string; fromLine: number; toLine: number };
  focus: () => void;
  /** Scrolls the caret into view (the layout changed height under it, e.g. the
   * on-screen keyboard opened). */
  scrollCaretIntoView?: () => void;
  /** §108: in-document find, driven by the floating `FindBar`. */
  find: {
    setQuery: (q: string) => void;
    setReplace?: (text: string) => void;
    setOptions?: (opts: { caseSensitive?: boolean; wholeWord?: boolean }) => void;
    next: () => void;
    prev: () => void;
    replace?: () => void;
    replaceAll?: () => number;
    clear: () => void;
  };
  applyToken?: (token: "#" | "v" | ">" | "x" | "-" | "=>" | "!" | "o" | "." | ",") => void;
  indent?: (dedent?: boolean) => void;
  undo?: () => void;
  redo?: () => void;
  getSelectionRange?: () => { anchor: number; head: number };
  setSelectionRange?: (range: { anchor: number; head: number }) => void;
  closeCurrentOpenAction?: () => boolean;
  reopenCurrentDoneAction?: () => boolean;
  convertCurrentLineToSection?: () => boolean;
  setActionStateOnSelection?: (symbol: "#" | "v" | ">" | "x", col?: number) => boolean;
  setTopicStateOnSelection?: (symbol: "o" | "." | ",", col?: number) => boolean;
  jumpAdjacentOpenAction?: (direction: 1 | -1) => boolean;
  pulseLine?: (lineIdx: number) => void;
  /** Programmatically replace lines fromLineIdx to toLineIdx (0-based inclusive) with text in one transaction. */
  replaceLines?: (fromLineIdx: number, toLineIdx: number, text: string) => void;
  /** Programmatically replace multiple individual lines in one transaction (one undo step). */
  applyLineEdits?: (edits: { lineIdx: number; text: string }[]) => void;
  /** Programmatically replace range [from, to] with text in one transaction. */
  replaceRange?: (from: number, to: number, text: string) => void;
  getView?: () => any;
}


/** The single live editor's imperative handle, or `null` between mounts.
 * `EditorPane` registers/clears it; everything else reaches the editor
 * through this. A plain module-level binding rather than a store — its
 * consumers call methods on it imperatively, they don't react to it. */
export let editorApi: EditorApi | null = null;
export function registerEditorApi(next: EditorApi | null) {
  editorApi = next;
}

/** Remembers each tab's cursor/selection and scroll position across
 * switches, so returning to a tab resumes exactly where you left off
 * instead of dropping you at the top with the cursor at (1,1) — every tab
 * switch fully remounts CodeMirror (see the `{#key}` block in App.svelte
 * and `EditorPane.svelte`'s `onDestroy`/`onMount`), which would otherwise
 * lose both. Keyed by tab id, in-memory only — not persisted to disk or
 * restored across app restarts, since this is about switching tabs
 * within a running session, not session restore (a separate, existing
 * mechanism). Cleared when a tab actually closes, in `closeTab()`, so
 * entries can't accumulate for tabs that no longer exist. */
export interface EditorViewState {
  selectionJSON: unknown;
  // A CodeMirror `StateEffect` from `view.scrollSnapshot()` (typed `unknown`
  // here so this module doesn't need to depend on `@codemirror/state` —
  // `EditorPane.svelte` is the only thing that creates or consumes it).
  // Anchored to a specific line/block rather than a raw pixel offset, so
  // it stays correct even if line heights shift slightly between saving
  // and restoring.
  scrollEffect: unknown;
  // §86 (#9): the CodeMirror history field, serialized via
  // `state.toJSON({ history: historyField })`. Restored on the next
  // remount of this tab *only* when `docAtSave` still equals the tab's
  // current content — an edit made to the tab while it was inactive (an
  // action-drawer change, or its own `# ` lines deferred by a paste in
  // another tab) shifts the change positions the saved history encodes,
  // so in that case the tab gets a fresh undo baseline instead. `unknown`
  // for the same module-boundary reason as `scrollEffect`.
  historyJSON?: unknown;
  docAtSave?: string;
}
const editorViewStateByTabId = new Map<string, EditorViewState>();
export function saveEditorViewState(tabId: string, state: EditorViewState) {
  editorViewStateByTabId.set(tabId, state);
}
export function getEditorViewState(tabId: string): EditorViewState | undefined {
  return editorViewStateByTabId.get(tabId);
}
export function clearEditorViewState(tabId: string) {
  editorViewStateByTabId.delete(tabId);
}
/** Wipe every tab's saved editor state — used on a notes-directory switch,
 * where the whole tab set is torn down and rebuilt. */
export function clearAllEditorViewState() {
  editorViewStateByTabId.clear();
}

/** §94: per-tab SHA-256 of the note's disk content as of the last load or
 * successful save — the "clean" baseline the drift check compares the
 * current on-disk hash against. Keyed by tab id, in-memory only (like the
 * editor-view-state map above), and cleared when a tab closes or on a
 * directory switch. A tab with no entry (a scratchpad, or a note whose
 * initial load predates this being recorded) simply never triggers a
 * drift prompt. */
const cleanHashByTabId = new Map<string, string>();
export function markTabClean(tabId: string, hash: string | null | undefined) {
  if (hash) cleanHashByTabId.set(tabId, hash);
}
export function getTabCleanHash(tabId: string): string | undefined {
  return cleanHashByTabId.get(tabId);
}
export function clearTabCleanHash(tabId: string) {
  cleanHashByTabId.delete(tabId);
}
export function clearAllTabCleanHashes() {
  cleanHashByTabId.clear();
}

/** §94: the conflict currently awaiting the user's decision, or `null`.
 * Set when the drift check finds the active tab both dirty *and* changed
 * on disk; drives `ConflictModal`. */
/** §550: notes of a large removal in OneDrive that waits for the user (web app). */
export const heldRemovals = writable<string[]>([]);

export const conflictInfo = writable<{
  tabId: string;
  filename: string;
  diskContent: string;
  diskHash: string;
} | null>(null);

/** B5: right-click editor context menu position and line content under caret. */
/** The line menu: where it opens, the line's text and its place in the note (section title, inside a section, or
 * above the first one), which decides what the menu offers. */
export interface EditorContextMenuState {
  x: number;
  y: number;
  line: string;
  role: LineSectionRole;
  isSectionTitle?: boolean;
  col?: number;
  inSection?: boolean;
  misspelled?: { word: string; from: number; to: number } | null;
}

export const editorContextMenu = writable<EditorContextMenuState | null>(null);

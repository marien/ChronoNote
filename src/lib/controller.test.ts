// @vitest-environment jsdom
import { EMPTY_CONTENT_HASH, loadBaseline } from "./hash";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { get } from "svelte/store";
import type { NoteTab } from "./types";
import { todayISO } from "./date";
import { getOnboardingTemplate } from "./onboardingTemplate";
import { SIGN_IN_EXPIRED_MESSAGE } from "./signInExpired";

/** Every mock function lives here, outside the `vi.mock` factories, so
 * `beforeEach` can reset them directly without depending on the factory
 * being re-invoked. */
const apiMock = {
  cleanUpVersionsAndTrash: vi.fn().mockResolvedValue(undefined),
  checkUpdate: vi.fn((early: boolean) => updaterMock.check(early).then((r: { version: string; body?: string | null } | null) => (r ? { version: r.version, body: r.body ?? null } : null))),
  getConfig: vi.fn(),
  setNotesDir: vi.fn(),
  setColorMode: vi.fn(),
  setThemeMode: vi.fn(),
  setLastSeenVersion: vi.fn(),
  setOnboardingCompleted: vi.fn(),
  setWordWrap: vi.fn(),
  setSpellCheck: vi.fn(),
  setReadableLineLength: vi.fn(),
  setAutoCheckUpdates: vi.fn(),
  listNoteFiles: vi.fn(),
  readNote: vi.fn(),
  writeNote: vi.fn(),
  deleteNote: vi.fn(),
  readNoteWithMetadata: vi.fn(),
  getFileMetadata: vi.fn(),
  writeConflictCopy: vi.fn(),
  readAllNotes: vi.fn(),
  readTabSession: vi.fn(),
  writeTabSession: vi.fn(),
  pathExists: vi.fn(),
  getAppVersion: vi.fn(),
  openExternalUrl: vi.fn(),
  readAgendaForDate: vi.fn(),
  readAgendaRemovedForDate: vi.fn(),
  readAgendaAfter: vi.fn(),
  saveScratchpadDrafts: vi.fn(),
  loadScratchpadDrafts: vi.fn(),
  oneDriveLogin: vi.fn(),
  oneDriveLogout: vi.fn(),
  oneDriveGetAccount: vi.fn(),
  oneDriveListFolders: vi.fn(),
  oneDriveCreateFolder: vi.fn(),
  oneDriveSetFolder: vi.fn(),
  oneDriveGetFolder: vi.fn(),
  oneDriveExchangeCode: vi.fn(),
  oneDriveSyncNow: vi.fn(),
  oneDriveGetSyncStatus: vi.fn(),
};

const NO_META = { exists: false, contentHash: null, sizeBytes: null, modifiedMs: null };
/** `read_note_with_metadata` mock result for a note whose content is `c`
 * (`null` = the file doesn't exist). */
const withMeta = (c: string | null) => ({
  content: c,
  metadata: c === null ? NO_META : { exists: true, contentHash: `h:${c}`, sizeBytes: c.length, modifiedMs: 0 },
});

vi.mock("./tauriApi", () => apiMock);

const tauriWindowMock = {
  setTitle: vi.fn(),
  isFullscreen: vi.fn(),
  isMaximized: vi.fn(),
  onResized: vi.fn(),
  onCloseRequested: vi.fn(),
  onFocusChanged: vi.fn(),
  destroy: vi.fn(),
  minimize: vi.fn(),
  isMinimized: vi.fn().mockResolvedValue(false),
  unminimize: vi.fn(),
  setFocus: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
};
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => tauriWindowMock,
}));

const dialogMock = { open: vi.fn() };
vi.mock("@tauri-apps/plugin-dialog", () => dialogMock);

// §update-check: `boot.ts` may fire a launch-time check (gated on
// `AppConfig.autoCheckUpdates`); mocked here so no test that calls
// `initApp()` reaches the real plugin (no `window.__TAURI_INTERNALS__`
// exists under Vitest/jsdom).
const updaterMock = { check: vi.fn() };
vi.mock("@tauri-apps/plugin-updater", () => updaterMock);
const processMock = { relaunch: vi.fn() };
vi.mock("@tauri-apps/plugin-process", () => processMock);

/** `controller.ts` keeps a few pieces of state as plain module-level
 * variables (the closed-tab history, the "last copied action" for the
 * paste-forward feature, the disk-notes cache) with no exported reset —
 * by design, nothing outside the module needs one in the real app, where
 * it only ever loads once. `vi.resetModules()` + a fresh dynamic import
 * before every test sidesteps that entirely: each test gets its own,
 * fully independent module instance, so those hidden singletons can
 * never leak between tests regardless of import order. */
let controller: typeof import("./controller");
let notesIndexMod: typeof import("./notesIndex");
let diskLayerMod: typeof import("./notesIndex/diskLayer");

function tab(overrides: Partial<NoteTab> = {}): NoteTab {
  return { id: `tab-${Math.random()}`, filename: "2026-09-01.txt", isScratchpad: false, content: "", ...overrides };
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  apiMock.readNote.mockResolvedValue(null);
  apiMock.readNoteWithMetadata.mockResolvedValue({ content: null, metadata: NO_META });
  apiMock.getFileMetadata.mockResolvedValue(NO_META);
  apiMock.writeConflictCopy.mockResolvedValue("/notes/.chrononote-conflicts/copy.txt");
  apiMock.readAllNotes.mockResolvedValue([]);
  apiMock.listNoteFiles.mockResolvedValue([]);
  apiMock.readTabSession.mockResolvedValue(null);
  apiMock.writeNote.mockResolvedValue({ exists: true, contentHash: "hash", sizeBytes: 0, modifiedMs: 0 });
  apiMock.deleteNote.mockResolvedValue(undefined);
  apiMock.writeTabSession.mockResolvedValue(undefined);
  apiMock.setLastSeenVersion.mockResolvedValue({} as never);
  apiMock.setOnboardingCompleted.mockResolvedValue({} as never);
  apiMock.openExternalUrl.mockResolvedValue(undefined);
  apiMock.readAgendaForDate.mockResolvedValue([]);
  apiMock.readAgendaRemovedForDate.mockResolvedValue([]);
  apiMock.readAgendaAfter.mockResolvedValue([]);
  apiMock.saveScratchpadDrafts.mockResolvedValue(undefined);
  apiMock.loadScratchpadDrafts.mockResolvedValue({});
  apiMock.oneDriveGetSyncStatus.mockResolvedValue("idle");
  // Off by default here (unlike the real Rust default) so the launch-time
  // update check in `initApp()` stays inert for every test that doesn't
  // explicitly opt in — `updaterMock.check` still resolves `null` as a
  // second line of defense for any test that does.
  apiMock.getConfig.mockResolvedValue({
    notesDir: "/notes",
    colorMode: "grayscale",
    wordWrap: false,
    readableLineLength: false,
    recentNotesDirs: [],
    autoCheckUpdates: false,
    onboardingCompleted: true,
  });
  apiMock.setNotesDir.mockResolvedValue({
    notesDir: "/new",
    colorMode: "grayscale",
    wordWrap: false,
    readableLineLength: false,
    recentNotesDirs: [],
    autoCheckUpdates: false,
  });
  updaterMock.check.mockResolvedValue(null);
  processMock.relaunch.mockResolvedValue(undefined);
  apiMock.getAppVersion.mockResolvedValue("0.0.0-test");
  tauriWindowMock.setTitle.mockResolvedValue(undefined);
  tauriWindowMock.isFullscreen.mockResolvedValue(false);
  tauriWindowMock.isMaximized.mockResolvedValue(false);
  tauriWindowMock.onResized.mockResolvedValue(undefined);
  tauriWindowMock.onCloseRequested.mockResolvedValue(() => {});
  tauriWindowMock.onFocusChanged.mockResolvedValue(() => {});
  tauriWindowMock.destroy.mockResolvedValue(undefined);
  controller = await import("./controller");
  notesIndexMod = await import("./notesIndex");
  diskLayerMod = await import("./notesIndex/diskLayer");
});

describe("sortedTabsForDisplay", () => {
  it("sorts dated tabs chronologically and puts scratchpads last", () => {
    const list = [
      tab({ id: "b", filename: "2026-09-05.txt" }),
      tab({ id: "s1", filename: "Scratchpad 1", isScratchpad: true }),
      tab({ id: "a", filename: "2026-09-01.txt" }),
    ];
    expect(controller.sortedTabsForDisplay(list).map((t) => t.id)).toEqual(["a", "b", "s1"]);
  });

  it("does not mutate the input array", () => {
    const list = [tab({ id: "b", filename: "2026-09-05.txt" }), tab({ id: "a", filename: "2026-09-01.txt" })];
    const copy = [...list];
    controller.sortedTabsForDisplay(list);
    expect(list).toEqual(copy);
  });
});

describe("sortFilenamesByRecency", () => {
  it("orders most-recent-first", () => {
    expect(controller.sortFilenamesByRecency(["2026-09-01.txt", "2026-09-05.txt", "2026-08-20.txt"])).toEqual([
      "2026-09-05.txt",
      "2026-09-01.txt",
      "2026-08-20.txt",
    ]);
  });
});

describe("tab lifecycle", () => {
  it("createScratchpad numbers scratchpads sequentially and activates the new one", () => {
    controller.createScratchpad();
    controller.createScratchpad();
    const list = get(controller.tabs);
    expect(list.map((t) => t.filename)).toEqual(["Scratchpad 1", "Scratchpad 2"]);
    expect(get(controller.activeTabId)).toBe(list[1].id);
  });

  it("#61: gives every tab a unique id even when created within the same millisecond", () => {
    // The original bug: ids were a bare `tab-${Date.now()}` — two tabs
    // created faster than the clock's resolution (trivially reproduced by
    // freezing it, as a fast click or a coarse OS timer can in practice)
    // got the *identical* id. `{#each displayTabs as tab (tab.id)}` in
    // TopBar.svelte keys on this id, so a collision collapses every tab
    // after the first duplicate into one shared DOM node — under-rendering
    // the tab strip and feeding `settleLayout` a wrong width for as long
    // as those tabs stay open.
    vi.setSystemTime(new Date(2026, 8, 14));
    for (let i = 0; i < 5; i++) controller.createScratchpad();
    const ids = get(controller.tabs).map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    vi.useRealTimers();
  });

  it("cycleTab wraps around in both directions", () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-01.txt" }), tab({ id: "b", filename: "2026-09-02.txt" })]);
    controller.activeTabId.set("a");
    controller.cycleTab(1);
    expect(get(controller.activeTabId)).toBe("b");
    controller.cycleTab(1);
    expect(get(controller.activeTabId)).toBe("a"); // wrapped forward
    controller.cycleTab(-1);
    expect(get(controller.activeTabId)).toBe("b"); // wrapped backward
  });

  it("requestTabClose closes immediately when there's nothing to protect", () => {
    controller.tabs.set([tab({ id: "a", content: "just notes" })]);
    controller.activeTabId.set("a");
    controller.requestTabClose("a");
    // Closing the only tab always leaves a fresh scratchpad behind.
    const list = get(controller.tabs);
    expect(list).toHaveLength(1);
    expect(list[0].isScratchpad).toBe(true);
    expect(get(controller.modal)).toBe("none");
  });

  it("requestTabClose blocks on an unresolved open action, via the safety modal", () => {
    controller.tabs.set([tab({ id: "a", content: "# still open" })]);
    controller.requestTabClose("a");
    expect(get(controller.modal)).toBe("safety");
    expect(get(controller.safetyMessage)).toMatch(/has 1 open action/);
    // The tab is untouched until the user actually confirms.
    expect(get(controller.tabs)).toHaveLength(1);
  });

  // #76: unresolved open actions only warrant the warning once they're due.
  it("requestTabClose warns for a note dated today", () => {
    controller.tabs.set([tab({ id: "a", filename: `${todayISO()}.txt`, content: "# due today" })]);
    controller.requestTabClose("a");
    expect(get(controller.modal)).toBe("safety");
  });

  it("requestTabClose closes a future-dated note with open actions silently (#76)", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2099-12-31.txt", content: "# plan this\n# and this" }),
      tab({ id: "b", filename: "2026-09-02.txt" }),
    ]);
    controller.requestTabClose("a");
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.tabs).map((t) => t.id)).toEqual(["b"]);
  });

  it("requestTabClose still warns for a scratchpad with open actions (no date to judge by)", () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, filename: "Scratchpad 1", content: "# todo" })]);
    controller.requestTabClose("a");
    expect(get(controller.modal)).toBe("safety");
    expect(get(controller.safetyMessage)).toMatch(/has 1 open action/);
  });

  it("requestTabClose blocks on a non-empty scratchpad (content would be lost forever)", () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, content: "unsaved idea" })]);
    controller.requestTabClose("a");
    expect(get(controller.modal)).toBe("safety");
    expect(get(controller.safetyMessage)).toMatch(/scratchpad/);
  });

  it("requestTabClose does not block an empty scratchpad", () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, content: "   " })]);
    controller.requestTabClose("a");
    expect(get(controller.modal)).toBe("none");
  });

  it("confirmSafetyClose actually closes the pending tab", () => {
    controller.tabs.set([tab({ id: "a", content: "# open" }), tab({ id: "b", filename: "2026-09-02.txt" })]);
    controller.requestTabClose("a");
    controller.confirmSafetyClose();
    expect(get(controller.tabs).map((t) => t.id)).toEqual(["b"]);
    expect(get(controller.modal)).toBe("none");
  });

  it("cancelSafetyClose leaves the tab open", () => {
    controller.tabs.set([tab({ id: "a", content: "# open" })]);
    controller.requestTabClose("a");
    controller.cancelSafetyClose();
    expect(get(controller.tabs)).toHaveLength(1);
    expect(get(controller.modal)).toBe("none");
  });

  it("closing the active tab activates a sensible neighbor in display order", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-01.txt" }),
      tab({ id: "b", filename: "2026-09-02.txt" }),
      tab({ id: "c", filename: "2026-09-03.txt" }),
    ]);
    controller.activeTabId.set("b");
    controller.closeTab("b");
    expect(get(controller.activeTabId)).toBe("a");
  });

  it("reopenLastClosedTab restores a scratchpad's content verbatim", () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, filename: "Scratchpad 1", content: "important idea" })]);
    controller.closeTab("a");
    // Closing the only open tab always leaves a fresh, empty scratchpad
    // behind (see the "never left with zero tabs" case below) — reopening
    // adds the restored one alongside it, rather than replacing it.
    expect(get(controller.tabs)).toHaveLength(1);
    controller.reopenLastClosedTab();
    const list = get(controller.tabs);
    expect(list).toHaveLength(2);
    expect(list.some((t) => t.isScratchpad && t.content === "important idea")).toBe(true);
  });

  it("closing the only open tab never leaves zero tabs — a fresh scratchpad takes its place", () => {
    controller.tabs.set([tab({ id: "a", content: "# only tab" })]);
    controller.closeTab("a");
    const list = get(controller.tabs);
    expect(list).toHaveLength(1);
    expect(list[0].isScratchpad).toBe(true);
    expect(get(controller.activeTabId)).toBe(list[0].id);
  });

  it("reopenLastClosedTab re-reads a dated file from disk rather than trusting the cached snapshot", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-01.txt", content: "stale cached content" })]);
    controller.closeTab("a");
    apiMock.readNoteWithMetadata.mockResolvedValue(withMeta("fresh content from disk"));
    await controller.reopenLastClosedTab();
    const list = get(controller.tabs);
    expect(list.some((t) => t.filename === "2026-09-01.txt" && t.content === "fresh content from disk")).toBe(true);
  });

  it("reopenLastClosedTab is a no-op with nothing to reopen", () => {
    expect(() => controller.reopenLastClosedTab()).not.toThrow();
  });

  it("closeOtherTabs closes all other tabs and focuses the target tab", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-01.txt", content: "done" }),
      tab({ id: "b", filename: "2026-09-02.txt", content: "done" }),
      tab({ id: "c", filename: "2026-09-03.txt", content: "done" }),
    ]);
    controller.activeTabId.set("a");
    controller.closeOtherTabs("b");
    const remaining = get(controller.tabs);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe("b");
    expect(get(controller.activeTabId)).toBe("b");
  });

  it("closeOtherTabs triggers safety modal when closing tabs with due open actions", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2020-01-01.txt", content: "# open action" }),
      tab({ id: "b", filename: "2026-09-02.txt", content: "done" }),
    ]);
    controller.activeTabId.set("b");
    controller.closeOtherTabs("b");
    expect(get(controller.modal)).toBe("safety");
    expect(get(controller.pendingBatchCloseTabIds)).toEqual(["a"]);
    controller.confirmSafetyClose();
    expect(get(controller.tabs)).toHaveLength(1);
    expect(get(controller.tabs)[0].id).toBe("b");
  });

  it("closeTabsToTheRight closes only tabs to the right in display order", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-01.txt", content: "done" }),
      tab({ id: "b", filename: "2026-09-02.txt", content: "done" }),
      tab({ id: "c", filename: "2026-09-03.txt", content: "done" }),
    ]);
    controller.activeTabId.set("a");
    controller.closeTabsToTheRight("b");
    const remaining = get(controller.tabs);
    expect(remaining.map((t) => t.id)).toEqual(["a", "b"]);
    expect(get(controller.activeTabId)).toBe("a");
  });

  it("closeTabsWithNoOpenActions closes only tabs where open count is 0", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-01.txt", content: "# pending action" }),
      tab({ id: "b", filename: "2026-09-02.txt", content: "v completed action" }),
      tab({ id: "c", filename: "2026-09-03.txt", content: "just plain prose" }),
    ]);
    controller.activeTabId.set("b");
    controller.closeTabsWithNoOpenActions();
    const remaining = get(controller.tabs);
    expect(remaining.map((t) => t.id)).toEqual(["a"]);
    expect(get(controller.activeTabId)).toBe("a");
  });

  it("closeTabsWithNoOpenActions triggers safety modal when closing a non-empty scratchpad without open actions", () => {
    controller.tabs.set([
      tab({ id: "s1", isScratchpad: true, filename: "Scratchpad 1", content: "unsaved notes" }),
      tab({ id: "a", filename: "2026-09-01.txt", content: "# open action" }),
    ]);
    controller.activeTabId.set("s1");
    controller.closeTabsWithNoOpenActions();
    expect(get(controller.modal)).toBe("safety");
    expect(get(controller.pendingBatchCloseTabIds)).toEqual(["s1"]);
    controller.confirmSafetyClose();
    expect(get(controller.tabs)).toHaveLength(1);
    expect(get(controller.tabs)[0].id).toBe("a");
  });

  it("renameScratchpad updates filename and flushes drafts", () => {
    controller.tabs.set([
      tab({ id: "s1", isScratchpad: true, filename: "Scratchpad 1", content: "ideas" }),
    ]);
    controller.renameScratchpad("s1", "Project Brainstorm");
    const current = get(controller.tabs);
    expect(current[0].filename).toBe("Project Brainstorm");
    expect(apiMock.saveScratchpadDrafts).toHaveBeenCalledWith({
      "Project Brainstorm": "ideas",
    });
  });

  it("duplicateTab duplicates tab content into a new scratchpad", () => {
    controller.tabs.set([
      tab({ id: "t1", filename: "2026-09-01.txt", content: "important notes" }),
    ]);
    controller.duplicateTab("t1");
    const current = get(controller.tabs);
    expect(current).toHaveLength(2);
    const scratch = current.find((t) => t.isScratchpad);
    expect(scratch).toBeDefined();
    expect(scratch?.content).toBe("important notes");
  });

  it("#46: closing a tab right after resolving its last action updates the all-notes cache, not just disk", async () => {
    // Populate the disk-read cache *while the action is still open* —
    // mirrors opening the date picker (or Action Drawer "All Files") once
    // before resolving anything.
    apiMock.readAllNotes.mockResolvedValue([["2026-09-11.txt", "# open action"]]);
    controller.tabs.set([tab({ id: "a", filename: "2026-09-11.txt", content: "# open action" })]);
    controller.activeTabId.set("a");
    await controller.ensureLoaded();
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-09-11.txt"]).toBe("# open action");

    // Resolve it, then close the tab — while it was open,
    // `writeNoteAndInvalidateCache` alone wouldn't touch the cache (the
    // live-tab overlay was covering for it); closing is the moment that
    // overlay disappears.
    controller.tabs.set([tab({ id: "a", filename: "2026-09-11.txt", content: "v open action" })]);
    controller.closeTab("a");

    // Without #46's fix, this would still read the stale "# open action"
    // — the disk-cache entry from the first read, now with no live tab
    // left to override it (a date-picker dot, or an Action-Drawer/Search/
    // Section-History row, that never clears).
    await controller.ensureLoaded();
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-09-11.txt"]).toBe("v open action");
  });

  it("#46: a closed scratchpad's content never touches the all-notes cache (it was never on disk)", async () => {
    apiMock.readAllNotes.mockResolvedValue([]);
    controller.tabs.set([tab({ id: "a", isScratchpad: true, filename: "Scratchpad 1", content: "# an idea" })]);
    await controller.ensureLoaded();
    controller.closeTab("a");
    await controller.ensureLoaded();
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["Scratchpad 1"]).toBeUndefined();
  });

  it("#63: closing a dated tab with empty content deletes its file instead of saving it", () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-11.txt", content: "" })]);
    controller.markTabClean("a", "h-a");
    controller.closeTab("a");
    expect(apiMock.deleteNote).toHaveBeenCalledWith("2026-09-11.txt", "h-a");
    expect(apiMock.writeNote).not.toHaveBeenCalled();
  });

  it("#63: also deletes when the content is whitespace-only, not just the literal empty string", () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-11.txt", content: "   \n  " })]);
    controller.markTabClean("a", "h-a");
    controller.closeTab("a");
    expect(apiMock.deleteNote).toHaveBeenCalledWith("2026-09-11.txt", "h-a");
  });

  it("#63: also deletes a note that previously had real content, now fully cleared (Marien's confirmed scope)", () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-11.txt", content: "" })]);
    // No distinction is made between "always empty" and "had content,
    // then cleared" — simplest behavior, confirmed with Marien rather
    // than assumed.
    controller.markTabClean("a", "h-a");
    controller.closeTab("a");
    expect(apiMock.deleteNote).toHaveBeenCalledWith("2026-09-11.txt", "h-a");
  });

  it("#63: a pending debounced autosave for an emptied tab is cancelled, not flushed, on close", () => {
    vi.useFakeTimers();
    controller.tabs.set([tab({ id: "a", filename: "2026-09-11.txt", content: "something" })]);
    controller.activeTabId.set("a");
    controller.markTabClean("a", "h-a");
    controller.updateActiveTabContent(""); // schedules a debounced save of ""
    controller.closeTab("a");
    vi.advanceTimersByTime(1000); // past the 400ms debounce, if it were still pending
    expect(apiMock.writeNote).not.toHaveBeenCalled();
    expect(apiMock.deleteNote).toHaveBeenCalledWith("2026-09-11.txt", "h-a");
    vi.useRealTimers();
  });

  it("review A: an empty tab with no clean baseline leaves the file alone", () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-11.txt", content: "" })]);
    controller.closeTab("a");
    expect(apiMock.deleteNote).not.toHaveBeenCalled();
  });

  it("#63: never deletes a non-empty dated tab's file, or touches a scratchpad's (never on disk anyway)", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-11.txt", content: "real content" }),
      tab({ id: "b", isScratchpad: true, filename: "Scratchpad 1", content: "" }),
    ]);
    controller.closeTab("a");
    controller.closeTab("b");
    expect(apiMock.deleteNote).not.toHaveBeenCalled();
  });

  it("#62: two concurrent ensureLoaded() calls on a cold cache only read disk once", async () => {
    let resolveRead!: (v: [string, string][]) => void;
    apiMock.readAllNotes.mockReturnValue(new Promise((resolve) => (resolveRead = resolve)));

    // Mirrors boot.ts's background warm racing a fast drawer-open before it
    // resolves — without the in-flight dedup, each sees the cache as still
    // null and fires its own disk read.
    const first = controller.ensureLoaded();
    const second = controller.ensureLoaded();
    resolveRead([["2026-09-11.txt", "hello"]]);
    await Promise.all([first, second]);

    expect(apiMock.readAllNotes).toHaveBeenCalledTimes(1);
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-09-11.txt"]).toBe("hello");
  });
});

describe("prefetchNotesForDates (date-picker perf)", () => {
  it("fetches missing filenames individually and merges them into the cache", async () => {
    apiMock.readNote.mockImplementation(async (fn: string) => (fn === "2026-01-05.txt" ? "# open" : null));
    await controller.prefetchNotesForDates(["2026-01-05.txt", "2026-01-06.txt"]);
    expect(apiMock.readNote).toHaveBeenCalledWith("2026-01-05.txt");
    expect(apiMock.readNote).toHaveBeenCalledWith("2026-01-06.txt");
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-01-05.txt"]).toBe("# open");
    // A missing file (readNote resolves null) never gets a cache entry.
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-01-06.txt"]).toBeUndefined();
  });

  it("skips a filename already in the cache — nothing left to gain re-reading it", async () => {
    diskLayerMod.seedDiskNotesForTest({ "2026-01-05.txt": "already cached" });
    await controller.prefetchNotesForDates(["2026-01-05.txt"]);
    expect(apiMock.readNote).not.toHaveBeenCalled();
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-01-05.txt"]).toBe("already cached");
  });

  it("uses an open tab's live content instead of reading it from disk", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-01-05.txt", content: "unsaved edit" })]);
    await controller.prefetchNotesForDates(["2026-01-05.txt"]);
    expect(apiMock.readNote).not.toHaveBeenCalledWith("2026-01-05.txt");
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-01-05.txt"]).toBe("unsaved edit");
  });

  it("never uses a scratchpad's content — it isn't a dated filename to begin with", async () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, filename: "Scratchpad 1", content: "an idea" })]);
    apiMock.readNote.mockResolvedValue("on-disk content");
    await controller.prefetchNotesForDates(["2026-01-05.txt"]);
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-01-05.txt"]).toBe("on-disk content");
    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["Scratchpad 1"]).toBeUndefined();
  });
});

describe("updateActiveTabContent", () => {
  it("updates the active tab's content in place", () => {
    controller.tabs.set([tab({ id: "a", content: "old" })]);
    controller.activeTabId.set("a");
    controller.updateActiveTabContent("new");
    expect(get(controller.tabs)[0].content).toBe("new");
    controller.cancelScheduledSave("a");
  });

  it("writeTabContent cancels pending debounced save and prevents stale snapshot overwrite", async () => {
    controller.tabs.set([tab({ id: "cancel-tab", filename: "2026-09-20.txt", content: "start" })]);
    controller.activeTabId.set("cancel-tab");
    controller.updateActiveTabContent("typed content");
    expect(apiMock.writeNote).not.toHaveBeenCalled();

    // An external action (e.g. Action Drawer or paste deferral) updates the tab immediately
    const currentTabs = get(controller.tabs);
    controller.tabs.set(controller.writeTabContent("cancel-tab", "action updated content", currentTabs));
    // The write is queued behind earlier writes to the file, so it starts a microtask later.
    await vi.waitFor(() =>
      expect(apiMock.writeNote).toHaveBeenCalledWith("2026-09-20.txt", "action updated content", undefined),
    );
    apiMock.writeNote.mockClear();

    // Wait past the 400ms debounce timer: it should NOT overwrite with "typed content"
    await new Promise((r) => setTimeout(r, 450));
    expect(apiMock.writeNote).not.toHaveBeenCalled();
  });
});

describe("deleteNoteAndInvalidateCache", () => {
  it("removes the deleted note from the notes index once the backend confirms", async () => {
    diskLayerMod.seedDiskNotesForTest({
      "2026-09-01.txt": "content to delete",
      "2026-09-02.txt": "keep this",
    });

    await controller.deleteNoteAndInvalidateCache("2026-09-01.txt", "h0", "t");

    const cache = notesIndexMod.noteTexts(get(notesIndexMod.notesIndex));
    expect(cache["2026-09-01.txt"]).toBeUndefined();
    expect(cache["2026-09-02.txt"]).toBe("keep this");
    expect(apiMock.deleteNote).toHaveBeenCalledWith("2026-09-01.txt", "h0");
  });

  it("keeps the cache entry and shows a message when the file changed on disk", async () => {
    diskLayerMod.seedDiskNotesForTest({ "2026-09-01.txt": "content" });
    apiMock.deleteNote.mockRejectedValueOnce("conflict: note changed on disk: 2026-09-01.txt");

    await controller.deleteNoteAndInvalidateCache("2026-09-01.txt", "h0", "t");

    expect(notesIndexMod.noteTexts(get(notesIndexMod.notesIndex))["2026-09-01.txt"]).toBe("content");
    expect(get(controller.toastMessage)).toContain("changed on disk");
  });
});

describe("guarded writes", () => {
  it("autosave passes the tab's clean hash", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-01.txt", content: "v0" })]);
    controller.activeTabId.set("a");
    controller.markTabClean("a", "h0");
    controller.updateActiveTabContent("v1");
    await controller.flushAllPendingSaves();
    expect(apiMock.writeNote).toHaveBeenCalledWith("2026-09-01.txt", "v1", "h0");
  });

  it("two quick writes run in order; the second expects the hash the first wrote", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-01.txt", content: "v0" })]);
    controller.activeTabId.set("a");
    controller.markTabClean("a", "h0");
    apiMock.writeNote
      .mockResolvedValueOnce({ exists: true, contentHash: "h1", sizeBytes: 2, modifiedMs: 1 })
      .mockResolvedValueOnce({ exists: true, contentHash: "h2", sizeBytes: 2, modifiedMs: 2 });
    controller.tabs.set(controller.writeTabContent("a", "v1", get(controller.tabs)));
    controller.tabs.set(controller.writeTabContent("a", "v2", get(controller.tabs)));
    await vi.waitFor(() => expect(apiMock.writeNote).toHaveBeenCalledTimes(2));
    expect(apiMock.writeNote.mock.calls[0]).toEqual(["2026-09-01.txt", "v1", "h0"]);
    expect(apiMock.writeNote.mock.calls[1]).toEqual(["2026-09-01.txt", "v2", "h1"]);
  });

  it("a refused write calls the conflict handler and shows no save-failed message", async () => {
    const handler = vi.fn(async () => {});
    controller.setWriteConflictHandler(handler);
    controller.tabs.set([tab({ id: "a", filename: "2026-09-01.txt", content: "v0" })]);
    controller.activeTabId.set("a");
    controller.markTabClean("a", "h0");
    apiMock.writeNote.mockRejectedValueOnce("conflict: note changed on disk: 2026-09-01.txt");
    controller.updateActiveTabContent("v1");
    await controller.flushAllPendingSaves();
    expect(handler).toHaveBeenCalledWith("2026-09-01.txt");
    expect(get(controller.toastMessage)).not.toMatch(/failed to save/i);
    controller.setWriteConflictHandler(null);
  });
});

describe("flushAllPendingSaves (§93 exit barrier)", () => {
  it("writes a tab's debounced content immediately instead of waiting out the 400ms", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-01.txt", content: "start" })]);
    controller.activeTabId.set("a");
    controller.updateActiveTabContent("typed just now"); // schedules a 400ms save
    expect(apiMock.writeNote).not.toHaveBeenCalled();

    await controller.flushAllPendingSaves();

    expect(apiMock.writeNote).toHaveBeenCalledWith("2026-09-01.txt", "typed just now", undefined);
  });

  it("resolves cleanly when nothing is pending", async () => {
    await expect(controller.flushAllPendingSaves()).resolves.toBeUndefined();
  });

  it("never rejects even if a write fails", async () => {
    apiMock.writeNote.mockRejectedValueOnce(new Error("disk full"));
    controller.tabs.set([tab({ id: "a", filename: "2026-09-02.txt", content: "x" })]);
    controller.activeTabId.set("a");
    controller.updateActiveTabContent("more");
    await expect(controller.flushAllPendingSaves()).resolves.toBeUndefined();
  });
});

describe("saveState (§100 / §102 — derived from the active tab)", () => {
  it("goes saving → saved around a successful write, and to error on failure", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-03.txt", content: "start" })]);
    controller.activeTabId.set("a");

    controller.updateActiveTabContent("edited"); // schedules a save
    expect(get(controller.saveState)).toBe("saving");
    await controller.flushAllPendingSaves();
    expect(get(controller.saveState)).toBe("saved");

    apiMock.writeNote.mockRejectedValueOnce(new Error("disk full"));
    controller.updateActiveTabContent("edited again");
    await controller.flushAllPendingSaves();
    expect(get(controller.saveState)).toBe("error");
  });

  it("a §94 conflict cancelling the pending write doesn't leave it stuck on 'saving'", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-04.txt", content: "x" })]);
    controller.activeTabId.set("a");
    controller.updateActiveTabContent("typing");
    expect(get(controller.saveState)).toBe("saving");
    controller.cancelScheduledSave("a");
    expect(get(controller.saveState)).toBe("saved");
  });

  it("a failed write for one note isn't masked by a concurrent success on another", async () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-05.txt", content: "a" }),
      tab({ id: "b", filename: "2026-09-06.txt", content: "b" }),
    ]);
    controller.activeTabId.set("a");
    apiMock.writeNote.mockImplementation(async (filename: string) => {
      if (filename === "2026-09-05.txt") throw new Error("denied");
      return { exists: true, contentHash: "h", sizeBytes: 0, modifiedMs: 0 };
    });
    // both notes get a write; A fails, B succeeds
    controller.tabs.set(controller.writeTabContent("a", "a-edit", get(controller.tabs)));
    controller.tabs.set(controller.writeTabContent("b", "b-edit", get(controller.tabs)));
    await controller.flushAllPendingSaves();
    // active tab is A → still shows the failure
    expect(get(controller.saveState)).toBe("error");
    // switch to B → it saved fine (in the app the activeTabId subscription
    // re-derives this; here we call it directly)
    controller.activeTabId.set("b");
    controller.recomputeSaveState();
    expect(get(controller.saveState)).toBe("saved");
    apiMock.writeNote.mockResolvedValue({ exists: true, contentHash: "h", sizeBytes: 0, modifiedMs: 0 });
  });

  it("a scratchpad reads as 'idle' (memory only)", () => {
    controller.tabs.set([tab({ id: "s", isScratchpad: true, filename: "Scratchpad 1", content: "note" })]);
    controller.activeTabId.set("s");
    controller.recomputeSaveState();
    expect(get(controller.saveState)).toBe("idle");
  });
});

describe("historyTakeOverLines: 'Whole line' vs 'As agenda'", () => {
  const src = [". budget", ", skipped", "o still open", "v done", "> deferred", "x won't do", "# open", "some prose"];

  it("Whole line: deferred items come back open (> -> #, , -> o); a discussed topic and everything else stay as they were", () => {
    expect(controller.historyTakeOverLines(src, "whole")).toEqual([
      ". budget", // discussed: dealt with, copied as it is
      "o skipped",
      "o still open",
      "v done",
      "# deferred",
      "x won't do",
      "# open",
      "some prose",
    ]);
  });

  it("As agenda: the same, plus every agenda topic is open (a discussed one too)", () => {
    expect(controller.historyTakeOverLines(src, "agenda")).toEqual([
      "o budget", // the one difference from Whole line
      "o skipped",
      "o still open",
      "v done",
      "# deferred", // actions are handled exactly as in Whole line
      "x won't do",
      "# open",
      "some prose",
    ]);
    // Indented topics too.
    expect(controller.historyTakeOverLines(["  . nested"], "agenda")).toEqual(["  o nested"]);
  });
});

describe("historyTakeOverLines (2026-09-24 redesign, decision #3)", () => {
  it("re-adopts a deferred line as a fresh open one, leaves other states verbatim", () => {
    expect(controller.historyTakeOverLines(["> chase the vendor"], "whole")).toEqual(["# chase the vendor"]);
    expect(controller.historyTakeOverLines(["# already open"], "whole")).toEqual(["# already open"]);
    expect(controller.historyTakeOverLines(["v done"], "whole")).toEqual(["v done"]);
    expect(controller.historyTakeOverLines(["x won't do"], "whole")).toEqual(["x won't do"]);
  });

  it("applies the re-adoption per line across a multi-line take-over", () => {
    expect(controller.historyTakeOverLines(["> first", "plain", "> second"], "whole")).toEqual([
      "# first",
      "plain",
      "# second",
    ]);
  });

  it("action-only mode extracts just the action, still re-adopting a deferred one", () => {
    expect(controller.historyTakeOverLines(["Talked to Sam => # follow up"], "action-only")).toEqual(["# follow up"]);
    expect(controller.historyTakeOverLines(["Talked to Sam => > follow up"], "action-only")).toEqual(["# follow up"]);
  });

  it("action-only mode falls back to the whole line when there's nothing to extract", () => {
    expect(controller.historyTakeOverLines(["# a plain action, no arrow"], "action-only")).toEqual([
      "# a plain action, no arrow",
    ]);
  });
});

describe("historyActionOnlyText (§4 of the design doc)", () => {
  const f = (line: string) => controller.historyActionOnlyText(line);
  it("a prose lead-in with a trailing action → just the action", () => {
    expect(f("Talked to Sam => # follow up")).toBe("# follow up");
    expect(f("Talked to Sam -> # follow up")).toBe("# follow up");
  });
  it("no '=> ' at all → null", () => {
    expect(f("# renew the cert")).toBeNull();
  });
  it("'=> ' with nothing before it → null (nothing to strip)", () => {
    expect(f("=> # a task")).toBeNull();
  });
  it("a plain follow-up with no action state → null", () => {
    expect(f("chatted => let's regroup")).toBeNull();
  });
});

describe("occurrenceHeat (2026-09-25 redesign: occurrence strip dots)", () => {
  const occ = (lines: string[]) => ({ filename: "2026-09-05.txt", date: "2026-09-05", lines, startLineIdx: 2 });
  it("at least one open action → pending", () => {
    expect(controller.occurrenceHeat(occ(["# an open item", "v a done one"]))).toBe("pending");
  });
  it("only closed/deferred actions → done", () => {
    expect(controller.occurrenceHeat(occ(["v a done item", "> deferred elsewhere"]))).toBe("done");
  });
  it("real content, no actions at all → log", () => {
    expect(controller.occurrenceHeat(occ(["just some prose, no actions"]))).toBe("log");
  });
  it("no content at all → null (genuinely empty)", () => {
    expect(controller.occurrenceHeat(occ([]))).toBeNull();
    expect(controller.occurrenceHeat(occ([""]))).toBeNull();
  });
});

describe("checkActiveTabForDrift (§94)", () => {
  const FILE = "2026-09-01.txt";
  async function openTabAt(content: string) {
    const hash = await controller.sha256Hex(content);
    controller.tabs.set([tab({ id: "a", filename: FILE, content })]);
    controller.activeTabId.set("a");
    controller.markTabClean("a", hash); // baseline: disk matched `content`
    return hash;
  }
  const metaFor = async (content: string | null) => ({
    exists: content !== null,
    contentHash: content === null ? null : await controller.sha256Hex(content),
    sizeBytes: 0,
    modifiedMs: 0,
  });

  it("Case A: no-op when the disk hash still matches the baseline", async () => {
    await openTabAt("same on both");
    apiMock.getFileMetadata.mockResolvedValue(await metaFor("same on both"));
    await controller.checkActiveTabForDrift();
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.tabs)[0].content).toBe("same on both");
  });

  it("Case B: silent reload when disk changed but there are no local edits", async () => {
    await openTabAt("v1");
    apiMock.getFileMetadata.mockResolvedValue(await metaFor("v2 from elsewhere"));
    apiMock.readNoteWithMetadata.mockResolvedValue({
      content: "v2 from elsewhere",
      metadata: await metaFor("v2 from elsewhere"),
    });
    await controller.checkActiveTabForDrift();
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.tabs)[0].content).toBe("v2 from elsewhere");
  });

  it("Case C: opens the conflict prompt when disk changed AND there are local edits", async () => {
    await openTabAt("v1");
    // local edit — content no longer matches the baseline
    controller.tabs.update((list) => list.map((t) => ({ ...t, content: "v1 + my edit" })));
    apiMock.getFileMetadata.mockResolvedValue(await metaFor("v2 external"));
    apiMock.readNoteWithMetadata.mockResolvedValue({
      content: "v2 external",
      metadata: await metaFor("v2 external"),
    });
    await controller.checkActiveTabForDrift();
    expect(get(controller.modal)).toBe("conflict");
    expect(get(controller.conflictInfo)?.diskContent).toBe("v2 external");
  });

  describe("a tab opened for a note that doesn't exist yet", () => {
    async function openMissing() {
      controller.tabs.set([tab({ id: "a", filename: FILE, content: "" })]);
      controller.activeTabId.set("a");
      controller.markTabClean("a", loadBaseline(await metaFor(null)));
    }

    it("stays put while the file still doesn't exist (not a 'deleted on disk')", async () => {
      await openMissing();
      apiMock.getFileMetadata.mockResolvedValue(await metaFor(null));
      await controller.checkActiveTabForDrift();
      expect(get(controller.modal)).toBe("none");
      expect(get(controller.tabs)[0].content).toBe("");
    });

    it("silently loads a version that synced in from another device before any edit", async () => {
      await openMissing();
      apiMock.getFileMetadata.mockResolvedValue(await metaFor("written on the phone"));
      apiMock.readNoteWithMetadata.mockResolvedValue({
        content: "written on the phone",
        metadata: await metaFor("written on the phone"),
      });
      await controller.checkActiveTabForDrift();
      expect(get(controller.tabs)[0].content).toBe("written on the phone");
    });

    it("asks instead of overwriting when there are local edits and the file appeared", async () => {
      await openMissing();
      controller.tabs.update((list) => list.map((t) => ({ ...t, content: "typed here" })));
      apiMock.getFileMetadata.mockResolvedValue(await metaFor("written on the phone"));
      apiMock.readNoteWithMetadata.mockResolvedValue({
        content: "written on the phone",
        metadata: await metaFor("written on the phone"),
      });
      await controller.checkActiveTabForDrift();
      expect(get(controller.modal)).toBe("conflict");
    });
  });

  it("Case C then 'keep my version' writes with a compare-and-swap hash and schedules cloud push", async () => {
    controller.backendKind.set("web");
    controller.oneDriveAccount.set({ email: "user@example.com", displayName: "User" });
    controller.oneDriveFolder.set({ folderId: "f1", folderPath: "/Notes" });
    apiMock.oneDriveSyncNow.mockResolvedValue({ success: true });

    await openTabAt("v1");
    controller.tabs.update((list) => list.map((t) => ({ ...t, content: "mine" })));
    const externalHash = (await metaFor("external")).contentHash;
    apiMock.getFileMetadata.mockResolvedValue(await metaFor("external"));
    apiMock.readNoteWithMetadata.mockResolvedValue({ content: "external", metadata: await metaFor("external") });
    await controller.checkActiveTabForDrift();

    await controller.resolveConflictKeepMine();
    expect(apiMock.writeNote).toHaveBeenCalledWith(FILE, "mine", externalHash, { keepVersion: true });
    expect(get(controller.modal)).toBe("none");

    await new Promise((r) => setTimeout(r, 2050));
    expect(apiMock.oneDriveSyncNow).toHaveBeenCalled();
  });

  it("a deleted-on-disk file drops the baseline without a prompt", async () => {
    await openTabAt("still here in memory");
    apiMock.getFileMetadata.mockResolvedValue(await metaFor(null));
    await controller.checkActiveTabForDrift();
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.tabs)[0].content).toBe("still here in memory");
  });
});

describe("buildActionSnapshotOpenTabs", () => {
  it("includes every action state, not just open (§69)", () => {
    controller.tabs.set([
      tab({
        id: "a",
        filename: "2026-09-01.txt",
        content: ["Standup", "=======", "# open one", "v done one", "> deferred one", "x wontdo one"].join("\n"),
      }),
    ]);
    const snapshot = controller.buildActionSnapshotOpenTabs();
    expect(snapshot).toHaveLength(4);
    expect(snapshot.every((item) => item.header === "Standup")).toBe(true);
  });

  it("includes a consequence-action and a delegated line", () => {
    controller.tabs.set([
      tab({ id: "a", content: "Talked to Sam => # follow up\nTalked to Alice => @bob" }),
    ]);
    expect(controller.buildActionSnapshotOpenTabs()).toHaveLength(2);
  });

  it("excludes a plain follow-up with no action state and no delegate", () => {
    controller.tabs.set([tab({ id: "a", content: "Talked to Sam => let's regroup" })]);
    expect(controller.buildActionSnapshotOpenTabs()).toHaveLength(0);
  });

  it("orders open tabs most-recent-first", () => {
    controller.tabs.set([
      tab({ id: "old", filename: "2026-09-01.txt", content: "# a" }),
      tab({ id: "new", filename: "2026-09-05.txt", content: "# b" }),
    ]);
    const snapshot = controller.buildActionSnapshotOpenTabs();
    expect(snapshot.map((i) => i.filename)).toEqual(["2026-09-05.txt", "2026-09-01.txt"]);
  });
});

describe("toggleActionLine / forwardActionToToday", () => {
  it("cycles the line's action symbol in place", () => {
    controller.tabs.set([tab({ id: "a", content: "# do the thing" })]);
    controller.toggleActionLine("a", 0);
    expect(get(controller.tabs)[0].content).toBe("v do the thing");
  });

  it("does nothing for a line with no action symbol", () => {
    controller.tabs.set([tab({ id: "a", content: "plain text" })]);
    controller.toggleActionLine("a", 0);
    expect(get(controller.tabs)[0].content).toBe("plain text");
  });

  it("cycles backwards when given direction -1 (§145)", () => {
    controller.tabs.set([tab({ id: "a", content: "# do the thing" })]);
    controller.toggleActionLine("a", 0, -1);
    expect(get(controller.tabs)[0].content).toBe("x do the thing");
  });

  // §423 review findings: a drawer row only ever changes its own symbol.
  it("a delegated step row changes nothing, not its parent's symbol", async () => {
    controller.tabs.set([tab({ id: "a", content: "# task => @bob ask" })]);
    const step = controller.buildActionSnapshotOpenTabs().find((i) => i.kind === "step")!;
    await controller.toggleActionLineItem(step);
    expect(get(controller.tabs)[0].content).toBe("# task => @bob ask");
  });

  it("a step row cycles its own symbol", async () => {
    controller.tabs.set([tab({ id: "a", content: "# task => # one => # two" })]);
    const two = controller.buildActionSnapshotOpenTabs().find((i) => i.stepIndex === 2)!;
    await controller.toggleActionLineItem(two);
    expect(get(controller.tabs)[0].content).toBe("# task => # one => v two");
  });

  it("a line not split into rows cycles the symbol the row shows (its first consequence)", async () => {
    controller.tabs.set([tab({ id: "a", content: ". topic => # first => v second" })]);
    const [item] = controller.buildActionSnapshotOpenTabs();
    expect(item.whole).toBe(true);
    await controller.toggleActionLineItem(item);
    expect(get(controller.tabs)[0].content).toBe(". topic => v first => v second");
  });

  it("forwards an open action to today, marking the source deferred", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "# call the client" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "existing note" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.forwardActionToToday("src", 0);
    const list = get(controller.tabs);
    expect(list.find((t) => t.id === "src")!.content).toBe("> call the client (>2026-09-15)");
    expect(list.find((t) => t.id === "today")!.content).toBe("# call the client (<2026-08-01)\nexisting note");
    vi.useRealTimers();
  });

  it("forwards an action from under a section, including the source section in the from-link", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "Standup\n=======\n# call the client" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "existing note" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.forwardActionToToday("src", 2);
    const list = get(controller.tabs);
    expect(list.find((t) => t.id === "src")!.content).toBe("Standup\n=======\n> call the client (>2026-09-15)");
    expect(list.find((t) => t.id === "today")!.content).toBe("# call the client (<2026-08-01#Standup)\nexisting note");
    vi.useRealTimers();
  });

  it("forward with no today tab writes to disk guarded by the hash read with it", async () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-08-01.txt", content: "# task" })]);
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readNoteWithMetadata.mockResolvedValue(withMeta("old\n"));
    controller.forwardActionToToday("src", 0);
    await vi.waitFor(() => expect(apiMock.writeNote).toHaveBeenCalledWith("2026-09-15.txt", "# task (<2026-08-01)\nold\n", "h:old\n"));
    vi.useRealTimers();
  });

  it("forward with no today tab restores the source and toasts when the write fails", async () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-08-01.txt", content: "# task" })]);
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.writeNote.mockImplementation((filename: string) =>
      filename === "2026-09-15.txt" ? Promise.reject("disk full") : Promise.resolve({ exists: true, contentHash: "hash", sizeBytes: 0, modifiedMs: 0 }),
    );
    controller.forwardActionToToday("src", 0);
    await vi.waitFor(() => expect(get(controller.toastMessage)).toMatch(/couldn't add the task/i));
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("# task");
    vi.useRealTimers();
  });
});

describe("updateNoteOnDisk", () => {
  it("re-reads and retries once when the file changed between the read and the write", async () => {
    apiMock.readNoteWithMetadata.mockResolvedValue(withMeta("x"));
    apiMock.writeNote
      .mockRejectedValueOnce("conflict: note changed on disk: x")
      .mockResolvedValue({ exists: true, contentHash: "hash", sizeBytes: 0, modifiedMs: 0 });
    const { updateNoteOnDisk } = await import("./persistence");
    await expect(updateNoteOnDisk("2026-09-15.txt", (c) => c + "!")).resolves.toBe("x!");
    expect(apiMock.readNoteWithMetadata).toHaveBeenCalledTimes(2);
    expect(apiMock.writeNote).toHaveBeenCalledTimes(2);
  });
});

describe("recordCopiedAction / handlePasteIntoTab (§64)", () => {
  it("defers the original when pasted into today's note", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "before\n# do the thing\nafter" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# do the thing", "src");
    controller.handlePasteIntoTab("today");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "before\n> do the thing (>2026-09-15)\nafter",
    );
    vi.useRealTimers();
  });

  it("a copy of part of a line is deferred without a (>…) link, which would land mid-line", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "before\n# do the thing today\nafter" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# do the thing", "src", 7);
    controller.handlePasteIntoTab("today");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("before\n> do the thing today\nafter");
    vi.useRealTimers();
  });

  it("does not defer when what is pasted is not what was copied in ChronoNote (copied elsewhere in between)", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "before\n# do the thing\nafter" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# do the thing", "src");
    controller.handlePasteIntoTab("today", "something copied in another application");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("before\n# do the thing\nafter");
    // ... and the stale copy is gone: pasting the real text later does not defer either
    controller.handlePasteIntoTab("today", "# do the thing");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("before\n# do the thing\nafter");
    vi.useRealTimers();
  });

  it("still defers when the pasted text is the copied text (other line endings, trailing newline)", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "# first\nplain\n# second" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# first\nplain\n# second", "src");
    controller.handlePasteIntoTab("today", "# first\r\nplain\r\n# second\r\n");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "> first (>2026-09-15)\nplain\n> second (>2026-09-15)",
    );
    vi.useRealTimers();
  });

  it("defers the exact occurrence when duplicate identical action lines exist in the source tab", () => {
    const srcContent = "Section 1\n=========\n# Buy milk\n\nSection 2\n=========\n# Buy milk";
    const secondOffset = srcContent.lastIndexOf("# Buy milk");
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: srcContent }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    // User copies the SECOND occurrence
    controller.recordCopiedAction("# Buy milk", "src", secondOffset);
    controller.handlePasteIntoTab("today", "# Buy milk");
    const updated = get(controller.tabs).find((t) => t.id === "src")!.content;
    expect(updated).toBe(
      "Section 1\n=========\n# Buy milk\n\nSection 2\n=========\n> Buy milk (>2026-09-15)",
    );

    // Undoing in the target tab restores the SECOND occurrence
    controller.onEditorUndo("today", "# Buy milk", "");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(srcContent);

    // Redoing in the target tab defers the SECOND occurrence again
    controller.onEditorRedo("today", "", "# Buy milk");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Section 1\n=========\n# Buy milk\n\nSection 2\n=========\n> Buy milk (>2026-09-15)",
    );
    vi.useRealTimers();
  });

  it("clearing copied action on cut prevents any stale paste-forward deferral", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "# keep me open" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# keep me open", "src");
    // User cuts something (clearing copied action)
    controller.recordCopiedAction("", "src");
    controller.handlePasteIntoTab("today", "# keep me open");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("# keep me open");
    vi.useRealTimers();
  });

  it("defers every open action in a multi-line copy, not just the first (§64)", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "# first\nplain\n# second" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# first\nplain\n# second", "src");
    controller.handlePasteIntoTab("today");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "> first (>2026-09-15)\nplain\n> second (>2026-09-15)",
    );
    vi.useRealTimers();
  });

  it("#67: also defers an open consequence-action (`=> #`), not just a leading `# `", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "Talked to Sam => # follow up\nplain\n# also this" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("Talked to Sam => # follow up\nplain\n# also this", "src");
    controller.handlePasteIntoTab("today");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Talked to Sam => > follow up (>2026-09-15)\nplain\n> also this (>2026-09-15)",
    );
    vi.useRealTimers();
  });

  it("#67: a copy that carries only an open consequence-action still records (no leading `# ` needed)", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "Talked to Sam => # follow up" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("Talked to Sam => # follow up", "src");
    controller.handlePasteIntoTab("today");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Talked to Sam => > follow up (>2026-09-15)",
    );
    vi.useRealTimers();
  });

  it("does not defer when pasted into an earlier-dated note (§49: today-or-later only)", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-10.txt", content: "# do the thing" }),
      tab({ id: "earlier", filename: "2026-08-01.txt", content: "" }),
    ]);
    controller.recordCopiedAction("# do the thing", "src");
    controller.handlePasteIntoTab("earlier");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("# do the thing");
  });

  it("does not defer when pasted into a scratchpad", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "# do the thing" }),
      tab({ id: "scratch", isScratchpad: true, filename: "Scratchpad 1", content: "" }),
    ]);
    controller.recordCopiedAction("# do the thing", "src");
    controller.handlePasteIntoTab("scratch");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("# do the thing");
  });

  it("does not defer when pasted back into its own source tab", () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-09-15.txt", content: "# do the thing" })]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# do the thing", "src");
    controller.handlePasteIntoTab("src");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("# do the thing");
    vi.useRealTimers();
  });

  it("ignores a paste when the copied text no longer exists in the source (edited since copy)", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "# something else now" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# do the thing", "src");
    controller.handlePasteIntoTab("today");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("# something else now");
    vi.useRealTimers();
  });

  it("does nothing without a prior copy", () => {
    controller.tabs.set([tab({ id: "a", content: "# do the thing" })]);
    expect(() => controller.handlePasteIntoTab("a")).not.toThrow();
    expect(get(controller.tabs)[0].content).toBe("# do the thing");
  });

  it("a later copy of a non-action line clears the stale record — no wrong-tab defer (§82 / #8)", () => {
    controller.tabs.set([
      tab({ id: "old", filename: "2026-08-01.txt", content: "# forward me\n# and me" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "some notes here" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));

    // Copy an open-action block in the old tab (e.g. to paste into another app).
    controller.recordCopiedAction("# forward me\n# and me", "old");
    // Then copy a plain line in today's tab and paste it into today.
    controller.recordCopiedAction("some notes here", "today");
    controller.handlePasteIntoTab("today");

    // The old tab's actions are untouched — the plain copy replaced the record.
    expect(get(controller.tabs).find((t) => t.id === "old")!.content).toBe("# forward me\n# and me");
    vi.useRealTimers();
  });

  it("a later copy of a different open action replaces the record (defers the new one, not the old)", () => {
    controller.tabs.set([
      tab({ id: "old", filename: "2026-08-01.txt", content: "# old task" }),
      tab({ id: "recent", filename: "2026-09-14.txt", content: "# recent task" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));

    controller.recordCopiedAction("# old task", "old");
    controller.recordCopiedAction("# recent task", "recent");
    controller.handlePasteIntoTab("today");

    expect(get(controller.tabs).find((t) => t.id === "old")!.content).toBe("# old task");
    expect(get(controller.tabs).find((t) => t.id === "recent")!.content).toBe("> recent task (>2026-09-15)");
    vi.useRealTimers();
  });

  it("appends (>…) on source with target section and returns (<…) with source section", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "Standup\n=======\n# call vendor" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "Planning\n========\n" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# call vendor", "src", 16);
    const fromText = controller.handlePasteIntoTab("today", "# call vendor", { targetLineIdx: 2 });
    vi.useRealTimers();

    expect(fromText).toEqual([" (<2026-08-01#Standup)"]);
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Standup\n=======\n> call vendor (>2026-09-15#Planning)",
    );
  });

  it("replaces existing (>…) on the source without doubling and undo restores it exactly", () => {
    const original = "Standup\n=======\n# call vendor (>2026-08-10#Sync)";
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: original }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# call vendor (>2026-08-10#Sync)", "src");
    const fromText = controller.handlePasteIntoTab("today");
    vi.useRealTimers();

    expect(fromText).toEqual([" (<2026-08-01#Standup)"]);
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Standup\n=======\n> call vendor (>2026-09-15)",
    );

    controller.onEditorUndo("today", "# call vendor (<2026-08-01#Standup)", "");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(original);
  });

  it("a multi-line copy across sections: each line gets the section it was in, plain lines get nothing", async () => {
    const { rewritePasted } = await import("./editor/pasteOverEmptyMarker");
    const content = "Standup\n=======\n# one\n\nBudget\n======\n# two\nnote";
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    const copied = "# one\n\nBudget\n======\n# two\nnote";
    controller.recordCopiedAction(copied, "src", content.indexOf("# one"));
    const fromText = controller.handlePasteIntoTab("today", copied);
    vi.useRealTimers();

    expect(fromText![0]).toBe(" (<2026-08-01#Standup)");
    expect(fromText![4]).toBe(" (<2026-08-01#Budget)");
    expect(rewritePasted(copied, fromText!)).toBe(
      "# one (<2026-08-01#Standup)\n\nBudget\n======\n# two (<2026-08-01#Budget)\nnote",
    );
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Standup\n=======\n> one (>2026-09-15)\n\nBudget\n======\n> two (>2026-09-15)\nnote",
    );
  });

  it("an action forwarded a second time: the middle day keeps its (<…) and gains a (>…); the new copy comes from the middle day", async () => {
    const { rewritePasted } = await import("./editor/pasteOverEmptyMarker");
    // Day 2 holds the copy that came from day 1.
    const day2 = "Sync\n====\n# call vendor (<2026-08-01#Standup)";
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-10.txt", content: day2 }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "Planning\n========\n" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    const copied = "# call vendor (<2026-08-01#Standup)";
    controller.recordCopiedAction(copied, "src", day2.indexOf("# call"));
    const fromText = controller.handlePasteIntoTab("today", copied, { targetLineIdx: 2 });
    vi.useRealTimers();

    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Sync\n====\n> call vendor (<2026-08-01#Standup) (>2026-09-15#Planning)",
    );
    expect(rewritePasted(copied, fromText!)).toBe("# call vendor (<2026-08-10#Sync)");
  });

  it("withToLink / withFromLink replace vs keep rules", () => {
    // withToLink replaces trailing (>…), keeping any (<…)
    expect(controller.withToLink("> task", "(>2026-10-15#Planning)")).toBe("> task (>2026-10-15#Planning)");
    expect(controller.withToLink("> task (>2026-10-10#Old)", "(>2026-10-15#Planning)")).toBe("> task (>2026-10-15#Planning)");
    expect(controller.withToLink("> task (<2026-10-05#Start)", "(>2026-10-15#Planning)")).toBe("> task (<2026-10-05#Start) (>2026-10-15#Planning)");
    expect(controller.withToLink("> task (<2026-10-05#Start) (>2026-10-10#Old)", "(>2026-10-15#Planning)")).toBe("> task (<2026-10-05#Start) (>2026-10-15#Planning)");

    // withFromLink replaces all trailing links
    expect(controller.withFromLink("# task", "(<2026-10-05#Start)")).toBe("# task (<2026-10-05#Start)");
    expect(controller.withFromLink("# task (<2026-10-01#Older)", "(<2026-10-05#Start)")).toBe("# task (<2026-10-05#Start)");
    expect(controller.withFromLink("# task (>2026-10-01#Next)", "(<2026-10-05#Start)")).toBe("# task (<2026-10-05#Start)");
    expect(controller.withFromLink("# task (<2026-10-01#Older) (>2026-10-03#Next)", "(<2026-10-05#Start)")).toBe("# task (<2026-10-05#Start)");
  });

  it("pasting an open topic forwards it to skipped (', ') without any links, while open actions get links", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "Weekly\n======\no topic\n# action" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "Notes\n=====\n" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    const copied = "o topic\n# action";
    controller.recordCopiedAction(copied, "src", 14);
    const fromText = controller.handlePasteIntoTab("today", copied);
    vi.useRealTimers();

    expect(fromText).toEqual(["", " (<2026-08-01#Weekly)"]);
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Weekly\n======\n, topic\n> action (>2026-09-15#Notes)",
    );
  });
});

describe("paste-forward undo link (§86 / #9)", () => {
  const srcContent = "notes\n# do the thing\nmore notes";

  function seedAndPaste() {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: srcContent }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# do the thing", "src");
    controller.handlePasteIntoTab("today");
    vi.useRealTimers();
  }
  const src = () => get(controller.tabs).find((t) => t.id === "src")!.content;

  it("records a link on a successful paste-forward and clears it otherwise", () => {
    seedAndPaste();
    expect(controller._pasteDeferLinkForTest()).toMatchObject({
      targetTabId: "today",
      sourceTabId: "src",
      openBlock: "# do the thing",
      deferredBlock: "> do the thing (>2026-09-15)",
      reverted: false,
    });
  });

  it("undoing the paste in the target tab flips the source's `> ` back to `# `", () => {
    seedAndPaste();
    expect(src()).toBe("notes\n> do the thing (>2026-09-15)\nmore notes");
    // The undo that removes the pasted block from the target.
    controller.onEditorUndo("today", "# do the thing", "");
    expect(src()).toBe(srcContent);
    expect(controller._pasteDeferLinkForTest()!.reverted).toBe(true);
  });

  it("redoing the paste re-defers the source", () => {
    seedAndPaste();
    controller.onEditorUndo("today", "# do the thing", "");
    controller.onEditorRedo("today", "", "# do the thing");
    expect(src()).toBe("notes\n> do the thing (>2026-09-15)\nmore notes");
    expect(controller._pasteDeferLinkForTest()!.reverted).toBe(false);
  });

  it("only the undo step that removes the pasted block fires — earlier undos are ignored", () => {
    seedAndPaste();
    // Undo of some edit made after the paste: the block is still there before and after.
    controller.onEditorUndo("today", "# do the thing\ntyped extra", "# do the thing");
    expect(src()).toBe("notes\n> do the thing (>2026-09-15)\nmore notes"); // still deferred
    expect(controller._pasteDeferLinkForTest()!.reverted).toBe(false);
  });

  it("ignores an undo in a different tab", () => {
    seedAndPaste();
    controller.onEditorUndo("src", "# do the thing", "");
    expect(src()).toBe("notes\n> do the thing (>2026-09-15)\nmore notes");
  });

  it("drops the link (no revert) when the source's `> ` block was since hand-edited away", () => {
    seedAndPaste();
    controller.tabs.set(
      get(controller.tabs).map((t) => (t.id === "src" ? { ...t, content: "notes\nx do the thing\nmore notes" } : t)),
    );
    controller.onEditorUndo("today", "# do the thing", "");
    expect(src()).toBe("notes\nx do the thing\nmore notes"); // untouched
    expect(controller._pasteDeferLinkForTest()).toBeNull();
  });

  it("clears the link when either linked tab closes", () => {
    seedAndPaste();
    controller.closeTab("src");
    expect(controller._pasteDeferLinkForTest()).toBeNull();
  });

  it("defers every open action in a multi-line forward and restores them all on undo", () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-08-01.txt", content: "# one\nplain\n# two" }),
      tab({ id: "today", filename: "2026-09-15.txt", content: "" }),
    ]);
    vi.setSystemTime(new Date(2026, 8, 15));
    controller.recordCopiedAction("# one\nplain\n# two", "src");
    controller.handlePasteIntoTab("today");
    vi.useRealTimers();
    expect(src()).toBe("> one (>2026-09-15)\nplain\n> two (>2026-09-15)");
    controller.onEditorUndo("today", "# one\nplain\n# two", "");
    expect(src()).toBe("# one\nplain\n# two");
  });
});

describe("runSearch", () => {
  it("finds a case-insensitive match across open tabs", () => {
    controller.tabs.set([tab({ id: "a", content: "Talk to BOB about the roadmap" })]);
    controller.runSearch("bob");
    expect(get(controller.searchResultsStore)).toHaveLength(1);
  });

  it("clears results for an empty query", () => {
    controller.tabs.set([tab({ id: "a", content: "Talk to Bob" })]);
    controller.runSearch("bob");
    controller.runSearch("   ");
    expect(get(controller.searchResultsStore)).toHaveLength(0);
  });

  it("searches across all files when scope is 'all'", async () => {
    controller.tabs.set([]);
    apiMock.readAllNotes.mockResolvedValue([["2026-08-01.txt", "an old note about Bob"]]);
    await controller.ensureLoaded();
    controller.runSearch("bob", "all");
    expect(get(controller.searchResultsStore)).toHaveLength(1);
  });
});

describe("openMeetingHistory (2026-09-24 redesign: browse occurrences, no more flat list)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the drawer on the target header and remembers which tab it was opened from", async () => {
    vi.setSystemTime(new Date(2026, 8, 12)); // "today" = 2026-09-12
    controller.tabs.set([tab({ id: "active", filename: "2026-09-10.txt", content: "Weekly Sync\n====\nsome note" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 2,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    apiMock.readAllNotes.mockResolvedValue([
      ["2026-09-01.txt", "Weekly Sync\n====\nTalked to Sam => # follow up with him"],
    ]);
    await controller.openMeetingHistory();
    expect(get(controller.modal)).toBe("history");
    expect(get(controller.historyTargetHeader)).toBe("Weekly Sync");
    expect(get(controller.historyOpenedFromTabId)).toBe("active");
  });

  it("shows a toast and does not open when the cursor isn't inside a named section", async () => {
    controller.tabs.set([tab({ id: "active", content: "no header here" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 0,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    await controller.openMeetingHistory();
    expect(get(controller.modal)).not.toBe("history");
    expect(get(controller.toastMessage)).toMatch(/not on or inside a named section/);
  });

  it("#62: opens the drawer immediately and flags historyLoading, rather than waiting for the disk read first", async () => {
    vi.setSystemTime(new Date(2026, 8, 12)); // "today" = 2026-09-12
    controller.tabs.set([tab({ id: "active", filename: "2026-09-10.txt", content: "Sync\n====\nnotes" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 2,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    let resolveRead!: (v: [string, string][]) => void;
    apiMock.readAllNotes.mockReturnValue(new Promise((resolve) => (resolveRead = resolve)));

    const opening = controller.openMeetingHistory();
    // The drawer is open and flagged as loading before the read resolves —
    // this is the exact fix for #62 ("it takes a bit of time for the
    // drawer to open"): the modal no longer waits on the read at all.
    await Promise.resolve(); // let the synchronous prefix of openMeetingHistory run
    expect(get(controller.modal)).toBe("history");
    expect(get(controller.historyLoading)).toBe(true);
    expect(get(controller.historyOccurrences)).toEqual([]);

    resolveRead([["2026-09-05.txt", "Sync\n====\n# an older action"]]);
    await opening;
    expect(get(controller.historyLoading)).toBe(false);
    // The active tab's own occurrence, plus the seeded older one.
    expect(get(controller.historyOccurrences).map((o) => o.filename).sort()).toEqual([
      "2026-09-05.txt",
      "2026-09-10.txt",
    ]);
  });

  it("builds one occurrence per dated file with the section — including empty ones and future dates", async () => {
    vi.setSystemTime(new Date(2026, 8, 12)); // "today" = 2026-09-12
    controller.tabs.set([tab({ id: "active", filename: "2026-09-10.txt", content: "Sync\n====\ntoday, nothing yet" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 2,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    apiMock.readAllNotes.mockResolvedValue([
      ["2026-09-15.txt", "Sync\n====\n# a future action already on the books"], // future
      ["2026-09-10.txt", "Sync\n====\ntoday, nothing yet"], // the active tab, no actions
      ["2026-09-05.txt", "Sync\n====\n# an older action"],
    ]);
    await controller.openMeetingHistory();

    const occurrences = get(controller.historyOccurrences);
    // Chronological, oldest first (newest at the right end of the
    // occurrence strip), future included, and every dated occurrence
    // present even when it has no content at all.
    expect(occurrences.map((o) => o.filename)).toEqual(["2026-09-05.txt", "2026-09-10.txt", "2026-09-15.txt"]);
    expect(occurrences[0].lines).toEqual(["# an older action"]);
    expect(occurrences[1].lines).toEqual(["today, nothing yet"]);
    expect(occurrences[2].lines).toEqual(["# a future action already on the books"]);
  });

  it("opened from today or later: the only destination is 'here', the opened-from tab itself", async () => {
    vi.setSystemTime(new Date(2026, 8, 10)); // "today" = 2026-09-10, same as the active tab
    controller.tabs.set([tab({ id: "active", filename: "2026-09-10.txt", content: "Sync\n====\nnotes" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 2,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    apiMock.readAllNotes.mockResolvedValue([["2026-09-10.txt", "Sync\n====\nnotes"]]);
    await controller.openMeetingHistory();
    expect(get(controller.historyDestinations)).toEqual([{ kind: "here", tabId: "active", label: "Add to today" }]);
  });

  it("opened from a past note with a next occurrence on disk: 'Today' and 'Next occurrence'", async () => {
    vi.setSystemTime(new Date(2026, 8, 12)); // "today" = 2026-09-12
    controller.tabs.set([tab({ id: "active", filename: "2026-09-05.txt", content: "Sync\n====\nold notes" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 2,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    apiMock.readAllNotes.mockResolvedValue([
      ["2026-09-05.txt", "Sync\n====\nold notes"],
      ["2026-09-20.txt", "Sync\n====\n"], // the next occurrence already on disk
    ]);
    await controller.openMeetingHistory();
    const destinations = get(controller.historyDestinations);
    expect(destinations).toHaveLength(2);
    expect(destinations[0]).toEqual({ kind: "today", date: "2026-09-12", headerText: "Sync", label: "Add to today" });
    expect(destinations[1]).toMatchObject({ kind: "next", date: "2026-09-20" });
  });

  it("opened from a past note with no next occurrence anywhere: 'Today' alone", async () => {
    vi.setSystemTime(new Date(2026, 8, 12)); // "today" = 2026-09-12
    controller.tabs.set([tab({ id: "active", filename: "2026-09-05.txt", content: "Sync\n====\nold notes" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 2,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    apiMock.readAllNotes.mockResolvedValue([["2026-09-05.txt", "Sync\n====\nold notes"]]);
    await controller.openMeetingHistory();
    expect(get(controller.historyDestinations)).toEqual([
      { kind: "today", date: "2026-09-12", headerText: "Sync", label: "Add to today" },
    ]);
  });

  it("opened from a scratchpad: treated like today/later — 'here' is the only destination", async () => {
    vi.setSystemTime(new Date(2026, 8, 12));
    controller.tabs.set([tab({ id: "active", isScratchpad: true, filename: "Scratchpad 1", content: "Sync\n====\nnotes" })]);
    controller.activeTabId.set("active");
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => 2,
      getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
    apiMock.readAllNotes.mockResolvedValue([]);
    await controller.openMeetingHistory();
    expect(get(controller.historyDestinations)).toEqual([
      { kind: "here", tabId: "active", label: 'Add to "Scratchpad 1"' },
    ]);
  });
});

describe("findNextSectionOccurrenceOnDisk (#66)", () => {
  const sources = {
    "2026-09-01.txt": "Weekly Sync\n====\nolder occurrence",
    "2026-09-08.txt": "Weekly Sync - 2026-09-08\n====\n# renew the cert",
    "2026-09-10.txt": "Weekly Sync\n====\n",
    "2026-09-15.txt": "Standup\n====\nunrelated",
  };

  it("returns the earliest matching file strictly after the anchor", () => {
    const next = controller.findNextSectionOccurrenceOnDisk(sources, "Weekly Sync", "2026-09-01.txt");
    expect(next).not.toBeNull();
    expect(next!.filename).toBe("2026-09-08.txt");
  });

  it("counts an empty (but present) section as a valid next occurrence, unlike findPreviousSectionOccurrence", () => {
    const next = controller.findNextSectionOccurrenceOnDisk(sources, "Weekly Sync", "2026-09-08.txt");
    expect(next!.filename).toBe("2026-09-10.txt");
  });

  it("returns null when no later file has the section at all", () => {
    expect(controller.findNextSectionOccurrenceOnDisk(sources, "Nonexistent Section", "2026-09-01.txt")).toBeNull();
    expect(controller.findNextSectionOccurrenceOnDisk(sources, "Weekly Sync", "2026-09-10.txt")).toBeNull();
  });
});

describe("copySelectionToNextOccurrence (#66)", () => {
  function selectFrom(text: string, fromLine: number, toLine: number) {
    controller.registerEditorApi({
      getContent: () => "",
      setContent: () => {},
      insertAtCursor: () => {},
      jumpToLine: () => {},
      getCursorLineIdx: () => fromLine,
      getSelection: () => ({ text, fromLine, toLine }),
      focus: () => {},
      find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
    });
  }

  afterEach(() => {
    controller.calendarSyncEnabled.set(false);
  });

  it("disk-leading (calendar off): finds the next occurrence on disk, copies verbatim, defers the source", async () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n# renew the cert" }),
      tab({ id: "future", filename: "2026-09-08.txt", content: "Weekly Sync\n====\n- prior notes" }),
    ]);
    controller.activeTabId.set("src");
    selectFrom("# renew the cert", 2, 2);

    await controller.copySelectionToNextOccurrence();

    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Weekly Sync\n====\n> renew the cert (>2026-09-08#Weekly Sync)",
    );
    expect(get(controller.tabs).find((t) => t.id === "future")!.content).toBe(
      "Weekly Sync\n====\n- prior notes\n\n# renew the cert (<2026-09-01#Weekly Sync)",
    );
    expect(apiMock.readAgendaAfter).not.toHaveBeenCalled();
  });

  it("calendar-leading (enabled + available): searches .agenda.json instead of disk, using the calendar's own title for a new section", async () => {
    controller.calendarSyncEnabled.set(true);
    controller.agendaFileExists.set(true);
    controller.tabs.set([tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n# renew the cert" })]);
    controller.activeTabId.set("src");
    selectFrom("# renew the cert", 2, 2);
    apiMock.readAgendaAfter.mockResolvedValue([
      ["2026-09-03", "Unrelated Meeting"],
      ["2026-09-08", "Weekly Sync"],
    ]);

    await controller.copySelectionToNextOccurrence();

    expect(apiMock.readAgendaAfter).toHaveBeenCalledWith("2026-09-01");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Weekly Sync\n====\n> renew the cert (>2026-09-08#Weekly Sync)",
    );
    // No open tab and nothing on disk for 2026-09-08.txt — written straight
    // to disk as a brand-new section, underlined to the header's own length.
    expect(apiMock.writeNote).toHaveBeenCalledWith(
      "2026-09-08.txt",
      "Weekly Sync\n===========\n# renew the cert (<2026-09-01#Weekly Sync)\n",
      EMPTY_CONTENT_HASH, // a new file: its creation is guarded as empty content
    );
    controller.agendaFileExists.set(false);
  });

  it("a real Rust-style agenda match still finds the on-disk file instead of always creating a new section", async () => {
    controller.calendarSyncEnabled.set(true);
    controller.agendaFileExists.set(true);
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n# renew the cert" }),
      tab({ id: "future", filename: "2026-09-08.txt", content: "Weekly Sync\n====\n- prior notes" }),
    ]);
    controller.activeTabId.set("src");
    selectFrom("# renew the cert", 2, 2);
    apiMock.readAgendaAfter.mockResolvedValue([["2026-09-08", "Weekly Sync"]]);

    await controller.copySelectionToNextOccurrence();

    expect(get(controller.tabs).find((t) => t.id === "future")!.content).toBe(
      "Weekly Sync\n====\n- prior notes\n\n# renew the cert (<2026-09-01#Weekly Sync)",
    );
    controller.agendaFileExists.set(false);
  });

  it("nothing found (either leading source) prompts for a date instead of silently doing nothing", async () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n# renew the cert" })]);
    controller.activeTabId.set("src");
    selectFrom("# renew the cert", 2, 2);

    await controller.copySelectionToNextOccurrence();

    expect(get(controller.modal)).toBe("date");
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe("Weekly Sync\n====\n# renew the cert"); // untouched
  });

  it("resolveCopyForwardPending completes the copy once a date is picked, creating the file if needed", async () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n# renew the cert" })]);
    controller.activeTabId.set("src");
    selectFrom("# renew the cert", 2, 2);
    await controller.copySelectionToNextOccurrence();
    expect(get(controller.modal)).toBe("date");

    await controller.resolveCopyForwardPending("2026-09-20");

    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Weekly Sync\n====\n> renew the cert (>2026-09-20#Weekly Sync)",
    );
    expect(apiMock.writeNote).toHaveBeenCalledWith(
      "2026-09-20.txt",
      "Weekly Sync\n===========\n# renew the cert (<2026-09-01#Weekly Sync)\n",
      EMPTY_CONTENT_HASH, // a new file: its creation is guarded as empty content
    );
  });

  it("closeAllModals abandons a pending copy instead of leaving it to resolve later", async () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n# renew the cert" })]);
    controller.activeTabId.set("src");
    selectFrom("# renew the cert", 2, 2);
    await controller.copySelectionToNextOccurrence();
    expect(get(controller.modal)).toBe("date");

    controller.closeAllModals();
    await controller.resolveCopyForwardPending("2026-09-20"); // should now be a no-op

    expect(apiMock.writeNote).not.toHaveBeenCalled();
  });

  it("also defers a consequence-action within the copied selection (#67)", async () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\nTalked to Sam => # follow up" }),
      tab({ id: "future", filename: "2026-09-08.txt", content: "Weekly Sync\n====\n" }),
    ]);
    controller.activeTabId.set("src");
    selectFrom("Talked to Sam => # follow up", 2, 2);

    await controller.copySelectionToNextOccurrence();

    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Weekly Sync\n====\nTalked to Sam => > follow up (>2026-09-08#Weekly Sync)",
    );
    expect(get(controller.tabs).find((t) => t.id === "future")!.content).toBe(
      "Weekly Sync\n====\nTalked to Sam => # follow up (<2026-09-01#Weekly Sync)",
    );
  });

  it("multi-line selection copies and defers every open action within it, not just the first", async () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n# first\nplain\n# second" }),
      tab({ id: "future", filename: "2026-09-08.txt", content: "Weekly Sync\n====\n" }),
    ]);
    controller.activeTabId.set("src");
    selectFrom("# first\nplain\n# second", 2, 4);

    await controller.copySelectionToNextOccurrence();

    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Weekly Sync\n====\n> first (>2026-09-08#Weekly Sync)\nplain\n> second (>2026-09-08#Weekly Sync)",
    );
    expect(get(controller.tabs).find((t) => t.id === "future")!.content).toBe(
      "Weekly Sync\n====\n# first (<2026-09-01#Weekly Sync)\nplain\n# second (<2026-09-01#Weekly Sync)",
    );
  });

  it("copying an open topic defers it without links", async () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\no a topic" }),
      tab({ id: "future", filename: "2026-09-08.txt", content: "Weekly Sync\n====\n" }),
    ]);
    controller.activeTabId.set("src");
    selectFrom("o a topic", 2, 2);

    await controller.copySelectionToNextOccurrence();

    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Weekly Sync\n====\n, a topic",
    );
    expect(get(controller.tabs).find((t) => t.id === "future")!.content).toBe(
      "Weekly Sync\n====\no a topic",
    );
  });

  it("shows a toast and does nothing when the selection is empty", async () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-09-01.txt", content: "Weekly Sync\n====\n" })]);
    controller.activeTabId.set("src");
    selectFrom("   ", 2, 2);
    await controller.copySelectionToNextOccurrence();
    expect(get(controller.toastMessage)).toMatch(/nothing to copy/i);
  });

  it("shows a toast and does nothing when not inside a named section", async () => {
    controller.tabs.set([tab({ id: "src", filename: "2026-09-01.txt", content: "no header here" })]);
    controller.activeTabId.set("src");
    selectFrom("no header here", 0, 0);
    await controller.copySelectionToNextOccurrence();
    expect(get(controller.toastMessage)).toMatch(/isn.t inside a named section/i);
  });

  it("is not available in a scratchpad", async () => {
    controller.tabs.set([tab({ id: "src", isScratchpad: true, filename: "Scratchpad 1", content: "# a task" })]);
    controller.activeTabId.set("src");
    selectFrom("# a task", 0, 0);
    await controller.copySelectionToNextOccurrence();
    expect(get(controller.toastMessage)).toMatch(/scratchpad/i);
  });
});

describe("carryHistorySelectionForward (2026-09-24 redesign, Section History take-over)", () => {
  it("'here': inserts into the given open tab and defers the source, which is a different open tab", async () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-01.txt", content: "Sync\n====\n# renew the cert" }),
      tab({ id: "here", filename: "2026-09-10.txt", content: "Sync\n====\n- prior notes" }),
    ]);
    await controller.carryHistorySelectionForward(
      "2026-09-01.txt",
      2,
      2,
      "sync",
      { kind: "here", tabId: "here" },
      ["# renew the cert"],
    );
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Sync\n====\n> renew the cert (>2026-09-10#sync)",
    );
    expect(get(controller.tabs).find((t) => t.id === "here")!.content).toBe(
      "Sync\n====\n- prior notes\n\n# renew the cert (<2026-09-01#Sync)",
    );
  });

  it("'today'/'next': writes straight to disk when the source isn't an open tab at all", async () => {
    controller.tabs.set([]); // the browsed occurrence isn't open as a tab
    apiMock.readNoteWithMetadata.mockImplementation(async (filename: string) =>
      withMeta(filename === "2026-08-01.txt" ? "Sync\n====\n# an old action" : null),
    );
    await controller.carryHistorySelectionForward(
      "2026-08-01.txt",
      2,
      2,
      "sync",
      { kind: "today", date: "2026-09-12", headerText: "Sync" },
      ["# an old action"],
    );
    expect(apiMock.writeNote).toHaveBeenCalledWith(
      "2026-08-01.txt",
      "Sync\n====\n> an old action (>2026-09-12#Sync)",
      "h:Sync\n====\n# an old action",
    );
    expect(apiMock.writeNote).toHaveBeenCalledWith(
      "2026-09-12.txt",
      "Sync\n====\n# an old action (<2026-08-01#Sync)\n",
      EMPTY_CONTENT_HASH,
    );
  });

  it("uses insertLinesOverride (e.g. 'action only') instead of the verbatim source lines", async () => {
    controller.tabs.set([
      tab({ id: "src", filename: "2026-09-01.txt", content: "Sync\n====\nTalked to Sam => # follow up" }),
      tab({ id: "here", filename: "2026-09-10.txt", content: "Sync\n====\n" }),
    ]);
    await controller.carryHistorySelectionForward(
      "2026-09-01.txt",
      2,
      2,
      "sync",
      { kind: "here", tabId: "here" },
      controller.historyTakeOverLines(["Talked to Sam => # follow up"], "action-only"),
    );
    // The source's whole line is what gets deferred (still has the prose)...
    expect(get(controller.tabs).find((t) => t.id === "src")!.content).toBe(
      "Sync\n====\nTalked to Sam => > follow up (>2026-09-10#sync)",
    );
    // ...but only the extracted action lands in the target.
    expect(get(controller.tabs).find((t) => t.id === "here")!.content).toBe(
      "Sync\n====\n# follow up (<2026-09-01#Sync)",
    );
  });

  // 2026-09-26: a real bug, found in chat — opened from a past note,
  // browsing *today's own* occurrence while "Today" is offered as a
  // destination writes source and target to the very same file. Two
  // independent read-modify-writes (defer the source; insert into the
  // target) would each start from the same pre-edit content and race to
  // write it back — whichever finished last would silently discard the
  // other's edit. Confirmed as the exact reported symptom before the fix:
  // the insertion never landed, only the source's own deferred-line edit
  // did.
  it("target and source are the same open tab: one combined edit, not a clobber", async () => {
    controller.tabs.set([tab({ id: "today", filename: "2026-09-12.txt", content: "Sync\n====\n# renew the cert" })]);
    await controller.carryHistorySelectionForward(
      "2026-09-12.txt",
      2,
      2,
      "sync",
      { kind: "today", date: "2026-09-12", headerText: "Sync" },
      ["# renew the cert"],
    );
    expect(get(controller.tabs).find((t) => t.id === "today")!.content).toBe(
      "Sync\n====\n> renew the cert (>2026-09-12#sync)\n\n# renew the cert (<2026-09-12#Sync)",
    );
  });

  it("target and source are the same file, neither open as a tab: a single write, not two", async () => {
    controller.tabs.set([]);
    apiMock.readNoteWithMetadata.mockImplementation(async (filename: string) =>
      withMeta(filename === "2026-08-01.txt" ? "Sync\n====\n# an old action" : null),
    );
    await controller.carryHistorySelectionForward(
      "2026-08-01.txt",
      2,
      2,
      "sync",
      { kind: "next", date: "2026-08-01", headerText: "Sync" },
      ["# an old action"],
    );
    expect(apiMock.writeNote).toHaveBeenCalledTimes(1);
    expect(apiMock.writeNote).toHaveBeenCalledWith(
      "2026-08-01.txt",
      "Sync\n====\n> an old action (>2026-08-01#sync)\n\n# an old action (<2026-08-01#Sync)",
      "h:Sync\n====\n# an old action",
    );
  });

  it("source not open, different target: a conflict on the source write keeps the copy and warns", async () => {
    controller.tabs.set([]);
    apiMock.readNoteWithMetadata.mockImplementation(async (filename: string) =>
      withMeta(filename === "2026-08-01.txt" ? "Sync\n====\n# an old action" : null),
    );
    apiMock.writeNote.mockImplementation(async (filename: string) => {
      if (filename === "2026-08-01.txt") throw new Error("conflict: note changed on disk: 2026-08-01.txt");
    });
    await controller.carryHistorySelectionForward(
      "2026-08-01.txt",
      2,
      2,
      "sync",
      { kind: "today", date: "2026-09-12", headerText: "Sync" },
      ["# an old action"],
    );
    expect(apiMock.writeNote).toHaveBeenCalledWith(
      "2026-09-12.txt",
      "Sync\n====\n# an old action (<2026-08-01#Sync)\n",
      EMPTY_CONTENT_HASH,
    );
    expect(get(controller.toastMessage)).toMatch(/changed on disk, so its items were not marked/);
  });

  it("source not open, same file: a conflict on the combined write says nothing was copied", async () => {
    controller.tabs.set([]);
    apiMock.readNoteWithMetadata.mockImplementation(async (filename: string) =>
      withMeta(filename === "2026-08-01.txt" ? "Sync\n====\n# an old action" : null),
    );
    apiMock.writeNote.mockRejectedValue(new Error("conflict: note changed on disk: 2026-08-01.txt"));
    await controller.carryHistorySelectionForward(
      "2026-08-01.txt",
      2,
      2,
      "sync",
      { kind: "next", date: "2026-08-01", headerText: "Sync" },
      ["# an old action"],
    );
    expect(get(controller.toastMessage)).toMatch(/nothing was copied/);
  });
});

describe("calendarSyncActions (.agenda.json)", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date(2026, 8, 14)); // "today" = 2026-09-14
    controller.calendarSyncEnabled.set(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    controller.calendarSyncEnabled.set(false);
  });

  it("gates on a dated tab whose date is today or later", () => {
    controller.tabs.set([
      tab({ id: "past", filename: "2026-09-13.txt" }),
      tab({ id: "today", filename: "2026-09-14.txt" }),
      tab({ id: "future", filename: "2026-09-15.txt" }),
      tab({ id: "scratch", isScratchpad: true, filename: "Scratchpad 1" }),
    ]);
    controller.activeTabId.set("past");
    expect(controller.canSyncCalendarForActiveTab()).toBe(false);
    controller.activeTabId.set("today");
    expect(controller.canSyncCalendarForActiveTab()).toBe(true);
    controller.activeTabId.set("future");
    expect(controller.canSyncCalendarForActiveTab()).toBe(true);
    controller.activeTabId.set("scratch");
    expect(controller.canSyncCalendarForActiveTab()).toBe(false);
  });

  it("no-ops (never reads the file) when the setting is turned off", async () => {
    controller.calendarSyncEnabled.set(false);
    controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt" })]);
    controller.activeTabId.set("a");
    await controller.syncCalendarFromFile();
    expect(apiMock.readAgendaForDate).not.toHaveBeenCalled();
    expect(get(controller.modal)).toBe("none");
  });

  it("reads the agenda file for the tab's date and opens the review step", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt", content: "Standup\n=======\nnotes\n" })]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockResolvedValue(["Standup", "Design Review"]);
    await controller.syncCalendarFromFile();
    expect(get(controller.modal)).toBe("syncReview");
    const review = get(controller.calendarSyncReview)!;
    expect(review.newItems).toEqual([{ title: "Design Review", checked: true }]);
    expect(review.removedEmpty).toEqual([]);
    expect(review.removals).toEqual([]);
  });

  it("confirm applies kept/new/removed-empty sections and drops an unchecked new item", async () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-14.txt", content: "Standup\n=======\nnotes\n\n1:1 with Priya\n==============\n" }),
    ]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockResolvedValue(["Standup", "Design Review"]);
    await controller.syncCalendarFromFile();
    controller.toggleSyncNewItem(0); // uncheck "Design Review"
    await controller.confirmCalendarSync();
    expect(get(controller.tabs)[0].content).toBe("Standup\n=======\nnotes\n");
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.calendarSyncReview)).toBe(null);
  });

  it("confirm flags a removed-with-content section with [CANCELED] by default", async () => {
    controller.tabs.set([
      tab({
        id: "a",
        filename: "2026-09-14.txt",
        content: "Standup\n=======\nnotes\n\n1:1 with Priya\n==============\nAsked about the roadmap\n",
      }),
    ]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockResolvedValue(["Standup"]);
    await controller.syncCalendarFromFile();
    await controller.confirmCalendarSync();
    expect(get(controller.tabs)[0].content).toBe(
      "Standup\n=======\nnotes\n\n\n[CANCELED] 1:1 with Priya\n=========================\nAsked about the roadmap\n",
    );
  });

  it("confirm discards a removed-with-content section when chosen", async () => {
    controller.tabs.set([
      tab({
        id: "a",
        filename: "2026-09-14.txt",
        content: "Standup\n=======\nnotes\n\n1:1 with Priya\n==============\nAsked about the roadmap\n",
      }),
    ]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockResolvedValue(["Standup"]);
    await controller.syncCalendarFromFile();
    controller.setSyncRemovalChoice(0, "discard");
    await controller.confirmCalendarSync();
    expect(get(controller.tabs)[0].content).toBe("Standup\n=======\nnotes\n");
  });

  it("confirm moves a removed-with-content section to another open tab", async () => {
    controller.tabs.set([
      tab({
        id: "a",
        filename: "2026-09-14.txt",
        content: "Standup\n=======\nnotes\n\n1:1 with Priya\n==============\nAsked about the roadmap\n",
      }),
      tab({ id: "b", filename: "2026-09-15.txt", content: "" }),
    ]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockResolvedValue(["Standup"]);
    await controller.syncCalendarFromFile();
    controller.setSyncRemovalChoice(0, "move");
    controller.setSyncRemovalMoveDate(0, "2026-09-15");
    await controller.confirmCalendarSync();
    expect(get(controller.tabs).find((t) => t.id === "a")!.content).toBe("Standup\n=======\nnotes\n");
    expect(get(controller.tabs).find((t) => t.id === "b")!.content).toBe(
      "1:1 with Priya\n==============\nAsked about the roadmap\n",
    );
  });

  it("confirm moves a removed-with-content section to a day with no open tab, via disk", async () => {
    controller.tabs.set([
      tab({
        id: "a",
        filename: "2026-09-14.txt",
        content: "Standup\n=======\nnotes\n\n1:1 with Priya\n==============\nAsked about the roadmap\n",
      }),
    ]);
    controller.activeTabId.set("a");
    apiMock.readNoteWithMetadata.mockResolvedValue(withMeta("Existing note\n=============\n"));
    apiMock.readAgendaForDate.mockResolvedValue(["Standup"]);
    await controller.syncCalendarFromFile();
    controller.setSyncRemovalChoice(0, "move");
    controller.setSyncRemovalMoveDate(0, "2026-09-20");
    await controller.confirmCalendarSync();
    expect(apiMock.readNoteWithMetadata).toHaveBeenCalledWith("2026-09-20.txt");
    expect(apiMock.writeNote).toHaveBeenCalledWith(
      "2026-09-20.txt",
      "Existing note\n=============\n\n\n1:1 with Priya\n==============\nAsked about the roadmap\n",
      "h:Existing note\n=============\n",
    );
  });

  it("toasts instead of opening a review when the agenda file has no meetings that day", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt" })]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockResolvedValue([]);
    await controller.syncCalendarFromFile();
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.toastMessage)).toBe("No meetings on 2026-09-14.");
  });

  it("toasts the error message when the read fails", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt" })]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockRejectedValue(new Error("Couldn't read the calendar."));
    await controller.syncCalendarFromFile();
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.toastMessage)).toBe("Couldn't read the calendar.");
  });

  it("unchecking a new item still excludes it when the agenda title has stray whitespace", async () => {
    // Real bug report: a title with trailing whitespace (plausible from a
    // real calendar export) made unchecking it a no-op — `newItems` held
    // the trimmed title (`computeCalendarSync` trims internally) while
    // `review.agendaTitles` kept the raw, untrimmed one, so
    // `confirmCalendarSync`'s exact-string exclusion match silently never
    // fired. `openCalendarSyncReview` now trims/filters once at the
    // source so both always agree.
    controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt", content: "" })]);
    controller.activeTabId.set("a");
    apiMock.readAgendaForDate.mockResolvedValue(["Standup ", "Design Review"]); // trailing space
    await controller.syncCalendarFromFile();
    controller.toggleSyncNewItem(0); // uncheck "Standup"
    await controller.confirmCalendarSync();
    expect(get(controller.tabs)[0].content).not.toContain("Standup");
    expect(get(controller.tabs)[0].content).toContain("Design Review");
  });

  it("no-ops on a gated tab (a date before today)", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-13.txt" })]); // yesterday
    controller.activeTabId.set("a");
    await controller.syncCalendarFromFile();
    expect(apiMock.readAgendaForDate).not.toHaveBeenCalled();
    expect(get(controller.modal)).toBe("none");
  });

  describe("calendarSyncHasDiff & checkCalendarSyncDiff (notification pip)", () => {
    it("detects diff when external agenda has new meetings", async () => {
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);
      controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt", content: "Standup\n=======\nnotes\n" })]);
      controller.activeTabId.set("a");
      apiMock.readAgendaForDate.mockResolvedValue(["Standup", "Design Review"]);
      apiMock.readAgendaRemovedForDate.mockResolvedValue([]);

      await controller.checkCalendarSyncDiff();
      expect(get(controller.calendarSyncHasDiff)).toBe(true);
    });

    it("reports no diff when tab content is already in sync with agenda", async () => {
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);
      controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt", content: "Standup\n=======\nnotes\n" })]);
      controller.activeTabId.set("a");
      apiMock.readAgendaForDate.mockResolvedValue(["Standup"]);
      apiMock.readAgendaRemovedForDate.mockResolvedValue([]);

      await controller.checkCalendarSyncDiff();
      expect(get(controller.calendarSyncHasDiff)).toBe(false);
    });

    it("does not report diff if the only difference is an ad-hoc call (ad-hoc isolation)", async () => {
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);
      controller.tabs.set([
        tab({
          id: "a",
          filename: "2026-09-14.txt",
          content: "Standup\n=======\nnotes\n\n\n'Quick sync with Dave\n=====================\ncall notes\n",
        }),
      ]);
      controller.activeTabId.set("a");
      apiMock.readAgendaForDate.mockResolvedValue(["Standup"]);
      apiMock.readAgendaRemovedForDate.mockResolvedValue([]);

      await controller.checkCalendarSyncDiff();
      expect(get(controller.calendarSyncHasDiff)).toBe(false);
    });

    it("stays false when calendar sync is disabled or agenda file does not exist", async () => {
      controller.calendarSyncEnabled.set(false);
      controller.agendaFileExists.set(true);
      controller.tabs.set([tab({ id: "a", filename: "2026-09-14.txt", content: "" })]);
      controller.activeTabId.set("a");
      apiMock.readAgendaForDate.mockResolvedValue(["Standup"]);

      await controller.checkCalendarSyncDiff();
      expect(get(controller.calendarSyncHasDiff)).toBe(false);
    });
  });

  describe("maybeSilentSyncEmptyNote (silent sync on empty note)", () => {
    it("silently synchronizes empty note on open and focuses first meeting section", async () => {
      vi.setSystemTime(new Date(2026, 8, 14)); // 2026-09-14
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);

      let jumpedLine = -1;
      let focused = false;
      controller.registerEditorApi({
        getContent: () => "",
        setContent: () => {},
        insertAtCursor: () => {},
        jumpToLine: (line) => {
          jumpedLine = line;
        },
        getCursorLineIdx: () => 0,
        getSelection: () => ({ text: "", fromLine: 0, toLine: 0 }),
        focus: () => {
          focused = true;
        },
        find: { setQuery: () => {}, next: () => {}, prev: () => {}, clear: () => {} },
      });

      const emptyTab = tab({ id: "t1", filename: "2026-09-14.txt", content: "" });
      controller.tabs.set([emptyTab]);
      controller.activeTabId.set("t1");

      apiMock.readAgendaForDate.mockResolvedValue(["Daily Standup", "Planning"]);

      const synced = await controller.maybeSilentSyncEmptyNote(emptyTab);
      expect(synced).toBe(true);

      const updated = get(controller.tabs).find((t) => t.id === "t1")!;
      expect(updated.content).toContain("Daily Standup\n=============");
      expect(updated.content).toContain("Planning\n========");
      expect(apiMock.writeNote).toHaveBeenCalledWith("2026-09-14.txt", updated.content, undefined);

      await new Promise((r) => setTimeout(r, 50));
      expect(jumpedLine).toBe(2);
      expect(focused).toBe(true);
    });

    it("does not trigger when note already has content", async () => {
      vi.setSystemTime(new Date(2026, 8, 14));
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);

      const filledTab = tab({ id: "t2", filename: "2026-09-14.txt", content: "Already written" });
      controller.tabs.set([filledTab]);
      controller.activeTabId.set("t2");
      apiMock.readAgendaForDate.mockResolvedValue(["Daily Standup"]);

      const synced = await controller.maybeSilentSyncEmptyNote(filledTab);
      expect(synced).toBe(false);
      expect(get(controller.tabs).find((t) => t.id === "t2")!.content).toBe("Already written");
    });

    it("does not trigger for past dated notes", async () => {
      vi.setSystemTime(new Date(2026, 8, 14));
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);

      const pastTab = tab({ id: "t3", filename: "2026-09-10.txt", content: "" });
      controller.tabs.set([pastTab]);
      controller.activeTabId.set("t3");
      apiMock.readAgendaForDate.mockResolvedValue(["Old Standup"]);

      const synced = await controller.maybeSilentSyncEmptyNote(pastTab);
      expect(synced).toBe(false);
    });

    it("does not trigger when agenda has no meetings", async () => {
      vi.setSystemTime(new Date(2026, 8, 14));
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);

      const emptyTab = tab({ id: "t4", filename: "2026-09-14.txt", content: "" });
      controller.tabs.set([emptyTab]);
      controller.activeTabId.set("t4");
      apiMock.readAgendaForDate.mockResolvedValue([]);

      const synced = await controller.maybeSilentSyncEmptyNote(emptyTab);
      expect(synced).toBe(false);
    });

    it("does not trigger when calendar sync is disabled", async () => {
      vi.setSystemTime(new Date(2026, 8, 14));
      controller.calendarSyncEnabled.set(false);
      controller.agendaFileExists.set(true);

      const emptyTab = tab({ id: "t5", filename: "2026-09-14.txt", content: "" });
      controller.tabs.set([emptyTab]);
      controller.activeTabId.set("t5");
      apiMock.readAgendaForDate.mockResolvedValue(["Daily Standup"]);

      const synced = await controller.maybeSilentSyncEmptyNote(emptyTab);
      expect(synced).toBe(false);
    });

    it("whenSilentSyncSettled awaits the in-flight sync promise and clears afterwards", async () => {
      vi.setSystemTime(new Date(2026, 8, 14));
      controller.calendarSyncEnabled.set(true);
      controller.agendaFileExists.set(true);

      const emptyTab = tab({ id: "t-wait", filename: "2026-09-14.txt", content: "" });
      controller.tabs.set([emptyTab]);
      controller.activeTabId.set("t-wait");

      let resolveAgenda!: (val: string[]) => void;
      apiMock.readAgendaForDate.mockReturnValue(
        new Promise<string[]>((res) => {
          resolveAgenda = res;
        })
      );

      // Trigger silent sync in the background
      const syncPromise = controller.maybeSilentSyncEmptyNote(emptyTab);

      // A parallel caller awaits whenSilentSyncSettled
      let settled = false;
      const waiter = controller.whenSilentSyncSettled("t-wait").then((res) => {
        settled = true;
        return res;
      });

      expect(settled).toBe(false);
      resolveAgenda(["Morning Standup"]);

      const result = await waiter;
      expect(result).toBe(true);
      expect(settled).toBe(true);
      await syncPromise;

      // Afterwards, whenSilentSyncSettled resolves immediately false for idle tab
      expect(await controller.whenSilentSyncSettled("t-wait")).toBe(false);
    });
  });
});

describe("directory switching", () => {
  it("switches directly when there's no unresolved scratchpad content", async () => {
    controller.tabs.set([tab({ id: "a", content: "saved note" })]);
    apiMock.setNotesDir.mockResolvedValue({
      notesDir: "/new-folder",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: true,
      recentNotesDirs: [],
    });
    await controller.switchToRecentDirectory("/new-folder");
    expect(get(controller.notesDir)).toBe("/new-folder");
    expect(get(controller.modal)).toBe("none");
  });

  it("waits for pending note saves before switching folders", async () => {
    controller.tabs.set([tab({ id: "a", filename: "2026-09-01.txt", content: "start" })]);
    controller.activeTabId.set("a");
    controller.updateActiveTabContent("typed just now");
    let releaseWrite!: () => void;
    apiMock.writeNote.mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseWrite = () => resolve({ exists: true, contentHash: "h", sizeBytes: 1, modifiedMs: 1 });
      }),
    );
    apiMock.setNotesDir.mockResolvedValue({
      notesDir: "/new-folder", colorMode: "grayscale", wordWrap: false, readableLineLength: true, recentNotesDirs: [],
    });
    const switching = controller.switchToRecentDirectory("/new-folder");
    await vi.waitFor(() => expect(apiMock.writeNote).toHaveBeenCalled());
    expect(apiMock.setNotesDir).not.toHaveBeenCalled();
    releaseWrite();
    await switching;
    expect(apiMock.setNotesDir).toHaveBeenCalledWith("/new-folder");
  });

  it("blocks with the unsaved-scratchpads gate when a scratchpad has real content", async () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, filename: "Scratchpad 1", content: "unsaved idea" })]);
    await controller.switchToRecentDirectory("/new-folder");
    expect(get(controller.modal)).toBe("unsavedScratchpads");
    expect(get(controller.unsavedScratchpadNames)).toEqual(["Scratchpad 1"]);
    expect(apiMock.setNotesDir).not.toHaveBeenCalled();
  });

  it("cancelDirectorySwitch backs out without switching", async () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, content: "unsaved idea" })]);
    await controller.switchToRecentDirectory("/new-folder");
    controller.cancelDirectorySwitch();
    expect(get(controller.modal)).toBe("settings");
    expect(apiMock.setNotesDir).not.toHaveBeenCalled();
  });

  it("confirmDiscardAndSwitch proceeds despite the unsaved scratchpad", async () => {
    controller.tabs.set([tab({ id: "a", isScratchpad: true, content: "unsaved idea" })]);
    apiMock.setNotesDir.mockResolvedValue({
      notesDir: "/new-folder",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: true,
      recentNotesDirs: [],
    });
    await controller.switchToRecentDirectory("/new-folder");
    await controller.confirmDiscardAndSwitch();
    expect(apiMock.setNotesDir).toHaveBeenCalledWith("/new-folder");
    expect(get(controller.notesDir)).toBe("/new-folder");
  });
});

describe("initApp", () => {
  it("loads config and always includes today's tab", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "color",
      wordWrap: true,
      readableLineLength: false,
      recentNotesDirs: ["/old"],
    });
    vi.setSystemTime(new Date(2026, 8, 15));
    await controller.initApp();
    expect(get(controller.notesDir)).toBe("/notes");
    expect(get(controller.colorMode)).toBe("color");
    expect(get(controller.wordWrap)).toBe(true);
    expect(get(controller.readableLineLength)).toBe(false);
    expect(get(controller.recentNotesDirs)).toEqual(["/old"]);
    expect(get(controller.tabs).some((t) => t.filename === "2026-09-15.txt")).toBe(true);
    vi.useRealTimers();
  });

  it("restores the previously active tab on a same-day reopen, falling back to today if it no longer exists", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue({
      openTabs: ["2026-09-14.txt"],
      activeTab: "2026-09-14.txt",
      lastOpenedDate: "2026-09-15", // already opened today — restore my last tab
    });
    apiMock.readNoteWithMetadata.mockImplementation(async (filename: string) =>
      withMeta(filename === "2026-09-14.txt" ? "yesterday's note" : null),
    );
    await controller.initApp();
    const active = get(controller.tabs).find((t) => t.id === get(controller.activeTabId));
    expect(active?.filename).toBe("2026-09-14.txt");
    vi.useRealTimers();
  });

  it("#23: forces today's tab active on the first open of a new day", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue({
      openTabs: ["2026-09-14.txt"],
      activeTab: "2026-09-14.txt",
      lastOpenedDate: "2026-09-14", // last opened yesterday
    });
    apiMock.readNoteWithMetadata.mockImplementation(async (filename: string) =>
      withMeta(filename === "2026-09-14.txt" ? "yesterday's note" : ""),
    );
    await controller.initApp();
    const active = get(controller.tabs).find((t) => t.id === get(controller.activeTabId));
    expect(active?.filename).toBe("2026-09-15.txt");
    // yesterday's tab is still restored, just not active
    expect(get(controller.tabs).some((t) => t.filename === "2026-09-14.txt")).toBe(true);
    vi.useRealTimers();
  });

  it("an unreadable restored note is skipped with a toast instead of stopping startup", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue({
      openTabs: ["2026-09-02.txt"],
      activeTab: "2026-09-02.txt",
      lastOpenedDate: "2026-09-15",
    });
    apiMock.readNoteWithMetadata.mockImplementation(async (filename: string) => {
      if (filename === "2026-09-02.txt") throw new Error("locked");
      return withMeta("");
    });
    const toasts: string[] = [];
    const unsub = controller.toastMessage.subscribe((m) => toasts.push(m));
    await expect(controller.initApp()).resolves.toBeUndefined();
    const names = get(controller.tabs).map((t) => t.filename);
    expect(names).not.toContain("2026-09-02.txt");
    expect(names).toContain("2026-09-15.txt");
    unsub();
    // Later toasts (e.g. a drift check) may replace it, so look at everything shown.
    expect(toasts.some((m) => m.includes("2026-09-02.txt"))).toBe(true);
    vi.useRealTimers();
  });

  it("#23: forces today's tab active on the very first launch after install", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue(null);
    await controller.initApp();
    const active = get(controller.tabs).find((t) => t.id === get(controller.activeTabId));
    expect(active?.filename).toBe("2026-09-15.txt");
    vi.useRealTimers();
  });

  it("#23: stamps the session with today's date on boot", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue(null);
    await controller.initApp();
    await vi.waitFor(() =>
      expect(apiMock.writeTabSession).toHaveBeenCalledWith(expect.anything(), expect.anything(), "2026-09-15", {}),
    );
    vi.useRealTimers();
  });

  it("silently skips a session tab whose file was deleted", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue({ openTabs: ["2026-09-10.txt"], activeTab: "2026-09-10.txt" });
    apiMock.readNoteWithMetadata.mockResolvedValue(withMeta(null)); // file no longer exists
    await controller.initApp();
    expect(get(controller.tabs).some((t) => t.filename === "2026-09-10.txt")).toBe(false);
    // Falls back to today since the previously-active tab couldn't be restored.
    const active = get(controller.tabs).find((t) => t.id === get(controller.activeTabId));
    expect(active?.filename).toBe("2026-09-15.txt");
    vi.useRealTimers();
  });

  it("§100: keeps the status word count in sync with the active tab", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue(null);
    apiMock.readNoteWithMetadata.mockResolvedValue(withMeta("one two three"));
    await controller.initApp();
    expect(get(controller.statusWordCount)).toBe(3);

    controller.updateActiveTabContent("now there are five whole words");
    expect(get(controller.statusWordCount)).toBe(6);

    controller.updateActiveTabContent("   ");
    expect(get(controller.statusWordCount)).toBe(0);
    vi.useRealTimers();
  });

  it("#62: warms the all-notes cache in the background without waiting for it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue(null);
    // Never resolves — if `initApp()` awaited this, the test itself would
    // hang/time out. It doesn't: `initApp()` resolving at all, well before
    // this promise ever does, is the assertion.
    apiMock.readAllNotes.mockReturnValue(new Promise(() => {}));
    await controller.initApp();
    expect(get(controller.tabs).length).toBeGreaterThan(0); // boot completed normally
    // The warm is deferred past app-ready so it can't compete with the editor's first paint
    // (a big OneDrive folder made it the dominant startup cost): not yet at the moment boot ends...
    expect(apiMock.readAllNotes).not.toHaveBeenCalled();
    // ...but still kicked off shortly after.
    await vi.advanceTimersByTimeAsync(2000);
    expect(apiMock.readAllNotes).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("#72: currentDateISO refreshes on its own interval, catching a midnight rollover while the window stays open", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 15, 23, 59, 50));
    apiMock.readTabSession.mockResolvedValue(null);
    await controller.initApp();
    expect(get(controller.currentDateISO)).toBe("2026-09-15");

    vi.setSystemTime(new Date(2026, 8, 16, 0, 0, 5)); // rolled over to the next day
    vi.advanceTimersByTime(30_000);
    expect(get(controller.currentDateISO)).toBe("2026-09-16");
    vi.useRealTimers();
  });

  it("#72: currentDateISO also refreshes the instant the window regains focus, without waiting for the interval", async () => {
    vi.setSystemTime(new Date(2026, 8, 15));
    apiMock.readTabSession.mockResolvedValue(null);
    await controller.initApp();
    expect(get(controller.currentDateISO)).toBe("2026-09-15");

    vi.setSystemTime(new Date(2026, 8, 16));
    const onFocusChanged = tauriWindowMock.onFocusChanged.mock.calls[0][0];
    onFocusChanged({ payload: true });
    expect(get(controller.currentDateISO)).toBe("2026-09-16");
    vi.useRealTimers();
  });
});

describe("modal open/close helpers", () => {
  it.each([
    ["openDatePicker", "date"],
    ["openActionDrawer", "actions"],
    ["openCrossTabSearch", "search"],
    ["openSettings", "settings"],
    ["openShortcutsHelp", "shortcuts"],
    ["openGlyphLegend", "shortcuts"], // §110: folded into the combined drawer
    ["openAbout", "settings"], // §Z2: desktop redirects to Settings (About tab)
  ] as const)("%s sets modal to %s", (fn, expected) => {
    (controller as any)[fn]();
    expect(get(controller.modal)).toBe(expected);
  });

  it("openAbout sets modal to about on mobile (§Z2)", () => {
    controller.isMobile.set(true);
    controller.openAbout();
    expect(get(controller.modal)).toBe("about");
    controller.isMobile.set(false);
  });

  it("closeAllModals resets to none", () => {
    controller.modal.set("settings");
    controller.closeAllModals();
    expect(get(controller.modal)).toBe("none");
  });

  it("openProjectLink opens the project URL externally", () => {
    controller.openProjectLink();
    expect(apiMock.openExternalUrl).toHaveBeenCalledWith(controller.PROJECT_URL);
  });

  it("openWebsiteLink opens the marketing site externally (§follow-up)", () => {
    controller.openWebsiteLink();
    expect(apiMock.openExternalUrl).toHaveBeenCalledWith(controller.WEBSITE_URL);
  });
});

describe("setColorMode", () => {
  it("updates the store, the DOM dataset, and persists via the API", async () => {
    await controller.setColorMode("color");
    expect(get(controller.colorMode)).toBe("color");
    expect(document.documentElement.dataset.colorMode).toBe("color");
    expect(apiMock.setColorMode).toHaveBeenCalledWith("color");
  });

});

describe("setWordWrap (§80)", () => {
  it("updates the store and persists via the API", async () => {
    await controller.setWordWrap(true);
    expect(get(controller.wordWrap)).toBe(true);
    expect(apiMock.setWordWrap).toHaveBeenCalledWith(true);

    await controller.setWordWrap(false);
    expect(get(controller.wordWrap)).toBe(false);
    expect(apiMock.setWordWrap).toHaveBeenLastCalledWith(false);
  });
});

describe("setSpellCheck (D2)", () => {
  it("updates the store and persists via the API", async () => {
    await controller.setSpellCheck(true);
    expect(get(controller.spellCheck)).toBe(true);
    expect(apiMock.setSpellCheck).toHaveBeenCalledWith(true);

    await controller.setSpellCheck(false);
    expect(get(controller.spellCheck)).toBe(false);
    expect(apiMock.setSpellCheck).toHaveBeenLastCalledWith(false);
  });
});

describe("setReadableLineLength (§99 / §110)", () => {
  it("updates the store and persists via the API", async () => {
    await controller.setReadableLineLength(false);
    expect(get(controller.readableLineLength)).toBe(false);
    expect(apiMock.setReadableLineLength).toHaveBeenCalledWith(false);

    await controller.setReadableLineLength(true);
    expect(get(controller.readableLineLength)).toBe(true);
    expect(apiMock.setReadableLineLength).toHaveBeenLastCalledWith(true);
  });

  it("§110: turning it on force-enables word wrap", async () => {
    controller.wordWrap.set(false);
    await controller.setReadableLineLength(true);
    expect(get(controller.wordWrap)).toBe(true);
    expect(apiMock.setWordWrap).toHaveBeenCalledWith(true);

    // turning it back off leaves wrap where it is (user owns it again)
    await controller.setReadableLineLength(false);
    expect(get(controller.wordWrap)).toBe(true);
  });
});

describe("setThemeMode (#48)", () => {
  it("updates the store, reflects it onto the DOM, and persists via the API", async () => {
    await controller.setThemeMode("light");
    expect(get(controller.themeMode)).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(apiMock.setThemeMode).toHaveBeenCalledWith("light");

    await controller.setThemeMode("dark");
    expect(get(controller.themeMode)).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(apiMock.setThemeMode).toHaveBeenLastCalledWith("dark");

    await controller.setThemeMode("system");
    expect(get(controller.themeMode)).toBe("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(apiMock.setThemeMode).toHaveBeenLastCalledWith("system");
  });
});

describe("setAutoCheckUpdates (§update-check)", () => {
  it("updates the store and persists via the API", async () => {
    await controller.setAutoCheckUpdates(false);
    expect(get(controller.autoCheckUpdates)).toBe(false);
    expect(apiMock.setAutoCheckUpdates).toHaveBeenCalledWith(false);

    await controller.setAutoCheckUpdates(true);
    expect(get(controller.autoCheckUpdates)).toBe(true);
    expect(apiMock.setAutoCheckUpdates).toHaveBeenLastCalledWith(true);
  });
});

describe("folderNameFromPath (§merged-titlebar)", () => {
  it("returns the last path segment, either separator", () => {
    expect(controller.folderNameFromPath("C:\\Users\\marien\\Notes")).toBe("Notes");
    expect(controller.folderNameFromPath("/home/marien/notes")).toBe("notes");
  });

  it("falls back to the whole string when there's no separator", () => {
    expect(controller.folderNameFromPath("Notes")).toBe("Notes");
  });

  it("tolerates a trailing slash", () => {
    expect(controller.folderNameFromPath("/home/marien/notes/")).toBe("notes");
  });
});

describe("windowChrome (§merged-titlebar)", () => {
  it("minimizeWindow calls the window's minimize()", async () => {
    await controller.minimizeWindow();
    expect(tauriWindowMock.minimize).toHaveBeenCalledTimes(1);
  });

  it("toggleMaximizeWindow calls the window's toggleMaximize()", async () => {
    await controller.toggleMaximizeWindow();
    expect(tauriWindowMock.toggleMaximize).toHaveBeenCalledTimes(1);
  });

  it("closeWindow calls .close(), not .destroy() — routes through the same exit barrier a native close button already did", async () => {
    await controller.closeWindow();
    expect(tauriWindowMock.close).toHaveBeenCalledTimes(1);
    expect(tauriWindowMock.destroy).not.toHaveBeenCalled();
  });
});

describe("initApp — launch-time update check (§update-check)", () => {
  it("checks on boot when the config has it enabled", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: true,
    });
    await controller.initApp();
    // initApp fires the check without awaiting it — give its promise a
    // tick to run before asserting.
    await Promise.resolve();
    await Promise.resolve();
    expect(updaterMock.check).toHaveBeenCalledTimes(1);
    expect(get(controller.autoCheckUpdates)).toBe(true);
  });

  it("never checks on boot when the config has it disabled", async () => {
    // The shared beforeEach config already has autoCheckUpdates: false.
    await controller.initApp();
    await Promise.resolve();
    await Promise.resolve();
    expect(updaterMock.check).not.toHaveBeenCalled();
    expect(get(controller.autoCheckUpdates)).toBe(false);
  });
});

describe("initApp — first launch after an update (#50)", () => {
  it("shows the notice when the running version differs from lastSeenVersion, and does not mark it seen yet (§415)", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      lastSeenVersion: "0.7.4",
    });
    apiMock.getAppVersion.mockResolvedValue("0.7.5");
    await controller.initApp();
    expect(get(controller.justUpdatedToVersion)).toBe("0.7.5");
    // §415: only clicking or closing the notice records it (a reload before that, e.g. an OneDrive sign-in, shows it again).
    expect(apiMock.setLastSeenVersion).not.toHaveBeenCalled();
  });

  it("shows nothing on a fresh install — lastSeenVersion omitted", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      lastSeenVersion: null,
    });
    apiMock.getAppVersion.mockResolvedValue("0.7.5");
    await controller.initApp();
    expect(get(controller.justUpdatedToVersion)).toBe(null);
    // Still recorded, so the *next* real update has something to compare against.
    expect(apiMock.setLastSeenVersion).toHaveBeenCalledWith("0.7.5");
  });

  it("shows nothing, and doesn't re-persist, when lastSeenVersion already matches", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      lastSeenVersion: "0.7.5",
    });
    apiMock.getAppVersion.mockResolvedValue("0.7.5");
    await controller.initApp();
    expect(get(controller.justUpdatedToVersion)).toBe(null);
    expect(apiMock.setLastSeenVersion).not.toHaveBeenCalled();
  });
});

describe("initApp — first-time installation onboarding (§onboarding)", () => {
  it("seeds today's note with the onboarding template and marks onboarding completed when 0 notes exist", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      onboardingCompleted: false,
    });
    apiMock.listNoteFiles.mockResolvedValue([]);
    const todayFile = `${todayISO()}.txt`;

    await controller.initApp();

    expect(apiMock.writeNote).toHaveBeenCalledWith(
      todayFile,
      expect.stringContaining("Welcome to ChronoNote"),
    );
    expect(apiMock.setOnboardingCompleted).toHaveBeenCalledWith(true);
  });

  it("skips onboarding note generation and marks completed if existing notes are present", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      onboardingCompleted: false,
    });
    apiMock.listNoteFiles.mockResolvedValue(["2026-09-01.txt"]);

    await controller.initApp();

    expect(apiMock.writeNote).not.toHaveBeenCalled();
    expect(apiMock.setOnboardingCompleted).toHaveBeenCalledWith(true);
  });

  it("skips onboarding note generation and marks completed if upgrading from an earlier version (lastSeenVersion set)", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      lastSeenVersion: "0.17.1",
      onboardingCompleted: false,
    });
    apiMock.listNoteFiles.mockResolvedValue([]);

    await controller.initApp();

    expect(apiMock.writeNote).not.toHaveBeenCalled();
    expect(apiMock.setOnboardingCompleted).toHaveBeenCalledWith(true);
  });

  it("on the web backend the welcome is a scratchpad draft, never a dated file (no race with a later OneDrive sync)", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      onboardingCompleted: false,
    });
    apiMock.listNoteFiles.mockResolvedValue([]);
    controller.backendKind.set("web");
    try {
      await controller.initApp();
    } finally {
      controller.backendKind.set("desktop");
    }

    expect(apiMock.writeNote).not.toHaveBeenCalled();
    expect(apiMock.saveScratchpadDrafts).toHaveBeenCalledWith({
      Welcome: expect.stringContaining("Welcome to ChronoNote"),
    });
    expect(apiMock.setOnboardingCompleted).toHaveBeenCalledWith(true);
  });

  it("the untouched welcome scratchpad closes without a warning; an edited one still asks", () => {
    const template = getOnboardingTemplate("en");
    controller.tabs.set([tab({ id: "w", filename: "Welcome", isScratchpad: true, content: template })]);
    controller.requestTabClose("w");
    expect(get(controller.modal)).toBe("none");
    expect(get(controller.tabs).some((t) => t.id === "w")).toBe(false);

    controller.tabs.set([tab({ id: "w2", filename: "Welcome", isScratchpad: true, content: template + "my note" })]);
    controller.requestTabClose("w2");
    expect(get(controller.modal)).toBe("safety");
    controller.cancelSafetyClose();
  });

  it("does not mark onboarding completed if writeNote fails", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      lastSeenVersion: null,
      onboardingCompleted: false,
    });
    apiMock.listNoteFiles.mockResolvedValue([]);
    apiMock.writeNote.mockRejectedValueOnce(new Error("disk write error"));

    await controller.initApp();

    expect(apiMock.writeNote).toHaveBeenCalled();
    expect(apiMock.setOnboardingCompleted).not.toHaveBeenCalled();
  });

  it("does nothing when onboardingCompleted is already true", async () => {
    apiMock.getConfig.mockResolvedValue({
      notesDir: "/notes",
      colorMode: "grayscale",
      wordWrap: false,
      readableLineLength: false,
      recentNotesDirs: [],
      autoCheckUpdates: false,
      onboardingCompleted: true,
    });
    apiMock.listNoteFiles.mockResolvedValue([]);

    await controller.initApp();

    expect(apiMock.writeNote).not.toHaveBeenCalled();
    expect(apiMock.setOnboardingCompleted).not.toHaveBeenCalled();
  });
});

describe("openJustUpdatedReleaseNotes (#50, §follow-up: opens the releases list, not one tag)", () => {
  it("opens the releases list (so a version gap doesn't need per-tag navigation), and dismisses the banner", async () => {
    controller.justUpdatedToVersion.set("0.7.5");
    controller.openJustUpdatedReleaseNotes();
    expect(apiMock.openExternalUrl).toHaveBeenCalledWith(expect.stringContaining("/releases"));
    expect(apiMock.openExternalUrl).not.toHaveBeenCalledWith(expect.stringContaining("/releases/tag/"));
    expect(get(controller.justUpdatedToVersion)).toBe(null);
    expect(apiMock.setLastSeenVersion).toHaveBeenCalledWith("0.7.5"); // §415: seen now
  });

  it("closing the notice marks the version seen without opening anything (§415)", () => {
    controller.justUpdatedToVersion.set("0.7.5");
    controller.dismissJustUpdatedNotice();
    expect(get(controller.justUpdatedToVersion)).toBe(null);
    expect(apiMock.setLastSeenVersion).toHaveBeenCalledWith("0.7.5");
    expect(apiMock.openExternalUrl).not.toHaveBeenCalled();
  });

  it("a status message no longer clears the notice: it lives in the info bar now (§415)", () => {
    controller.justUpdatedToVersion.set("0.7.5");
    controller.showToast("Saved.");
    expect(get(controller.justUpdatedToVersion)).toBe("0.7.5");
    expect(get(controller.toastMessage)).toBe("Saved.");
  });

  it("does nothing (no external call) when there's nothing to show", () => {
    controller.justUpdatedToVersion.set(null);
    controller.openJustUpdatedReleaseNotes();
    expect(apiMock.openExternalUrl).not.toHaveBeenCalled();
  });
});

describe("dismissJustUpdatedNotice", () => {
  it("dismisses the notice without opening external releases URL", () => {
    controller.justUpdatedToVersion.set("0.16.0");
    controller.dismissJustUpdatedNotice();
    expect(get(controller.justUpdatedToVersion)).toBe(null);
    expect(apiMock.openExternalUrl).not.toHaveBeenCalled();
  });
});

describe("openReleasesPage (§update-check follow-up)", () => {
  it("opens the repo's releases list, not a specific tag", () => {
    controller.openReleasesPage();
    expect(apiMock.openExternalUrl).toHaveBeenCalledWith("https://github.com/marien/ChronoNote/releases");
  });
});

describe("beginFolderSwitch", () => {
  it("closes every open note and shows one empty scratchpad, with no baselines left over", () => {
    controller.tabs.set([
      tab({ id: "a", filename: "2026-09-01.txt", content: "old folder note" }),
      tab({ id: "b", filename: "2026-09-02.txt", content: "another" }),
    ]);
    controller.activeTabId.set("a");
    controller.markTabClean("a", "hash-a");
    controller.modal.set("settings");

    const pad = controller.beginFolderSwitch("Notes");

    const list = get(controller.tabs);
    expect(list).toHaveLength(1);
    expect(list[0].isScratchpad).toBe(true);
    expect(list[0].content).toBe(pad.initial);
    expect(list[0].content).toContain("While I sync Notes");
    expect(get(controller.activeTabId)).toBe(list[0].id);
    expect(controller.getTabCleanHash("a")).toBeUndefined();
    expect(get(controller.modal)).toBe("none");
  });

  describe("finishFolderSwitch", () => {
    // The app keeps scratchpads across a switch as drafts: what gets saved is what comes back.
    function persistDrafts() {
      let saved: Record<string, string> = {};
      apiMock.saveScratchpadDrafts.mockImplementation(async (d: Record<string, string>) => {
        saved = d;
      });
      apiMock.loadScratchpadDrafts.mockImplementation(async () => saved);
    }

    it("closes the scratchpad if it was left alone, and opens today's note", async () => {
      persistDrafts();
      const pad = controller.beginFolderSwitch("Notes");
      controller.flushScratchpadDrafts(); // e.g. the sync's own save-everything step
      await controller.finishFolderSwitch("/Notes", pad);
      const list = get(controller.tabs);
      expect(list.some((t) => t.isScratchpad)).toBe(false);
      expect(list.some((t) => t.filename.endsWith(".txt"))).toBe(true);
    });

    it("keeps the scratchpad next to today's note if the user wrote in it", async () => {
      persistDrafts();
      const pad = controller.beginFolderSwitch("Notes");
      controller.tabs.update((l) => l.map((t) => (t.id === pad.id ? { ...t, content: pad.initial + "my own thought" } : t)));
      await controller.finishFolderSwitch("/Notes", pad);
      const list = get(controller.tabs);
      expect(list.filter((t) => t.isScratchpad)).toHaveLength(1);
      expect(list.find((t) => t.isScratchpad)?.content).toContain("my own thought");
      expect(list.some((t) => !t.isScratchpad)).toBe(true);
    });

    it("does not lose a scratchpad the user already had open before the switch", async () => {
      persistDrafts();
      controller.tabs.set([tab({ id: "s", filename: "Scratchpad 1", isScratchpad: true, content: "my earlier draft" })]);
      controller.activeTabId.set("s");
      const pad = controller.beginFolderSwitch("Notes");
      controller.flushScratchpadDrafts();
      await controller.finishFolderSwitch("/Notes", pad);
      const pads = get(controller.tabs).filter((t) => t.isScratchpad);
      expect(pads.map((t) => t.content)).toEqual(["my earlier draft"]);
    });
  });

  describe("OneDrive sync sign-in expired handling", () => {
    beforeEach(() => {
      controller.oneDriveFolder.set({ folderId: "f1", folderPath: "/Notes" });
      controller.oneDriveSignInExpired.set(false);
      controller.toastMessage.set("");
    });

    it("sets oneDriveSignInExpired on transition, shows no toast (the info bar is the message) and brings back a dismissed bar", async () => {
      controller.dismissedInfoBars.set(new Set(["signin-expired", "conflicts:2"]));
      apiMock.oneDriveSyncNow.mockResolvedValueOnce({
        success: false,
        message: { code: "other", detail: SIGN_IN_EXPIRED_MESSAGE },
      });

      await controller.syncOneDriveNow();

      expect(get(controller.oneDriveSignInExpired)).toBe(true);
      expect(get(controller.toastMessage)).toBe("");
      expect([...get(controller.dismissedInfoBars)]).toEqual(["conflicts:2"]);
    });

    it("does not re-trigger toast on subsequent background sync if already expired", async () => {
      controller.oneDriveSignInExpired.set(true);
      controller.toastMessage.set("");

      apiMock.oneDriveSyncNow.mockResolvedValueOnce({
        success: false,
        message: { code: "other", detail: SIGN_IN_EXPIRED_MESSAGE },
      });

      await controller.syncOneDriveNow();

      expect(get(controller.oneDriveSignInExpired)).toBe(true);
      expect(get(controller.toastMessage)).toBe("");
    });

    it("clears oneDriveSignInExpired on successful sync", async () => {
      controller.oneDriveSignInExpired.set(true);

      apiMock.oneDriveSyncNow.mockResolvedValueOnce({
        success: true,
      });

      await controller.syncOneDriveNow();

      expect(get(controller.oneDriveSignInExpired)).toBe(false);
    });
  });

  describe("promoteScratchpad", () => {
    it("promotes scratchpad into today note and appends to in-memory today tab content", async () => {
      const today = todayISO() + ".txt";
      apiMock.readNote.mockResolvedValue("disk content that is stale");
      controller.tabs.set([
        tab({ id: "today-tab", filename: today, content: "memory content", isScratchpad: false }),
        tab({ id: "scratch-tab", filename: "Scratchpad 1", content: "# Scratch action", isScratchpad: true }),
      ]);
      controller.activeTabId.set("scratch-tab");

      await controller.promoteScratchpad("scratch-tab");

      const expectedMerged = "memory content\n\n\n# Scratch action\n";
      expect(apiMock.writeNote).toHaveBeenCalledWith(today, expectedMerged, undefined);
      const tabs = get(controller.tabs);
      expect(tabs.length).toBe(1);
      expect(tabs[0].id).toBe("today-tab");
      expect(tabs[0].content).toBe(expectedMerged);
      expect(get(controller.activeTabId)).toBe("today-tab");
    });

    it("cancels pending scheduled save on open today tab before promoting", async () => {
      const today = todayISO() + ".txt";
      controller.tabs.set([
        tab({ id: "today-tab-debounce", filename: today, content: "memory typed", isScratchpad: false }),
        tab({ id: "scratch-tab-debounce", filename: "Scratchpad 1", content: "scratch notes", isScratchpad: true }),
      ]);
      controller.activeTabId.set("today-tab-debounce");
      controller.updateActiveTabContent("memory typed"); // schedules debounced save

      apiMock.writeNote.mockClear();
      await controller.promoteScratchpad("scratch-tab-debounce");

      const expectedMerged = "memory typed\n\n\nscratch notes\n";
      expect(apiMock.writeNote).toHaveBeenCalledWith(today, expectedMerged, undefined);
      apiMock.writeNote.mockClear();

      // Wait past the 400ms debounce: it should not re-save "memory typed"
      await new Promise((r) => setTimeout(r, 450));
      expect(apiMock.writeNote).not.toHaveBeenCalled();
    });
  });

  describe("handleDroppedNotes & resolveDroppedNote", () => {
    it("protects unsaved open tab content when a conflicting note file is dropped", async () => {
      apiMock.readNote.mockResolvedValue("disk text");
      controller.tabs.set([
        tab({ id: "t-drop", filename: "2026-09-01.txt", content: "live memory unsaved edits", isScratchpad: false }),
      ]);
      controller.activeTabId.set("t-drop");

      const mockFile = {
        name: "2026-09-01.txt",
        text: vi.fn().mockResolvedValue("dropped incoming text"),
      } as unknown as File;

      await controller.handleDroppedNotes([mockFile]);

      // Shouldn't overwrite disk directly
      expect(apiMock.writeNote).not.toHaveBeenCalled();
      const conflicts = get(controller.droppedConflicts);
      expect(conflicts.length).toBe(1);
      expect(conflicts[0].name).toBe("2026-09-01.txt");
      expect(conflicts[0].existing).toBe("live memory unsaved edits");
      expect(conflicts[0].dropped).toBe("dropped incoming text");
      expect(get(controller.modal)).toBe("droppedNotes");
    });

    it("resolving dropped note with replace updates in-memory tab and cancels pending save", async () => {
      controller.tabs.set([
        tab({ id: "t-resolve", filename: "2026-09-01.txt", content: "live edits", isScratchpad: false }),
      ]);
      controller.activeTabId.set("t-resolve");
      controller.updateActiveTabContent("live edits"); // schedules debounced save

      controller.droppedConflicts.set([
        { name: "2026-09-01.txt", existing: "live edits", dropped: "new dropped content" },
      ]);
      controller.modal.set("droppedNotes");

      apiMock.writeNote.mockClear();
      await controller.resolveDroppedNote("2026-09-01.txt", "replace");

      expect(apiMock.writeNote).toHaveBeenCalledWith("2026-09-01.txt", "new dropped content", undefined);
      expect(get(controller.tabs)[0].content).toBe("new dropped content");
      expect(get(controller.modal)).toBe("none");

      apiMock.writeNote.mockClear();
      // Debounce timer shouldn't fire with old content
      await new Promise((r) => setTimeout(r, 450));
      expect(apiMock.writeNote).not.toHaveBeenCalled();
    });
  });
});

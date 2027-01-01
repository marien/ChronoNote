// @ts-expect-error node:crypto has no type definitions in browser tsconfig
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { activeTabNeedsChoice, adoptClosedNote, hasClosedNote, settleClosedNote, deleteNoteAndInvalidateCache, flushAllPendingSaves, forgetUnsavedNotes, hasUnsavedNotes, keepPendingForRecovery, updateNoteOnDisk, persistClosingTab, putBackUnsavedNotes, saveEverything, setWriteConflictHandler, updateActiveTabContent } from "./persistence";
import { forgetRecoveryFile, keepForRecovery } from "./recoveryFile";
import { confirmNothingUnsaved, leaveUnsaved, retryUnsaved, stayWithUnsaved, unsavedGate } from "./unsavedGate";
import { applyContent, checkActiveTabForDrift, handleWriteConflict, resolveConflictKeepDisk, resolveConflictKeepMine } from "./drift";
import { sha256Hex } from "./hash";
import { activeTabId, conflictInfo, getTabCleanHash, markTabClean, modal, saveState, tabs, toastMessage } from "./stores";
import { MockBackend } from "./testing/mockBackend";
import type { FileMetadata } from "./types";

let backend: MockBackend;
const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    writeNote: vi.fn((filename: string, content: string, expectedHash?: string | null) =>
      backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null }) as Promise<FileMetadata>),
    getFileMetadata: vi.fn((filename: string) => backend.invoke("get_file_metadata", { filename })),
    readNoteWithMetadata: vi.fn((filename: string) => backend.invoke("read_note_with_metadata", { filename })),
    readNote: vi.fn((filename: string) => backend.invoke("read_note", { filename }) as Promise<string | null>),
    readUnsavedNotes: vi.fn(() => backend.invoke("read_unsaved_notes", {}) as Promise<string | null>),
    writeUnsavedNotes: vi.fn((content: string) => backend.invoke("write_unsaved_notes", { content }) as Promise<void>),
    appendLog: vi.fn().mockResolvedValue(undefined),
    readAllNotes: vi.fn(),
    deleteNote: vi.fn(),
    saveScratchpadDrafts: vi.fn().mockResolvedValue(undefined),
  },
}));
vi.mock("./tauriApi", () => apiMock);
// The real digest answers from another thread, which fake timers do not wait for.
vi.spyOn(crypto.subtle, "digest").mockImplementation(async (_algorithm, data) =>
  new Uint8Array(createHash("sha256").update(new Uint8Array(data as ArrayBuffer)).digest()).buffer);

const FILE = "2026-12-01.txt";
const onDisk = () => backend.invoke("read_note", { filename: FILE }) as Promise<string>;

describe("saves that fail or keep being postponed (§548)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    apiMock.getFileMetadata.mockReset(); // also a slow answer that an earlier test planned and did not use
    conflictInfo.set(null);
    tabs.set([]);
    forgetUnsavedNotes();
    forgetRecoveryFile();
    toastMessage.set("");
    backend = new MockBackend({ notes: {} });
    const meta = (await backend.invoke("write_note", { filename: FILE, content: "start\n", expectedHash: null })) as FileMetadata;
    tabs.set([{ id: "t", filename: FILE, content: "start\n", isScratchpad: false }]);
    activeTabId.set("t");
    markTabClean("t", meta.contentHash!);
  });
  afterEach(() => {
    vi.useRealTimers();
    modal.set("none");
  });

  it("a save that failed once is tried again when the app closes", async () => {
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("start\nimportant\n");
    await vi.waitFor(() => expect(get(saveState)).toBe("error"), { timeout: 3000 });
    await flushAllPendingSaves(); // what the close barrier runs before destroying the window
    expect(await onDisk()).toBe("start\nimportant\n");
  });

  it("a save that failed once is tried again by itself within a minute", async () => {
    vi.useFakeTimers();
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("start\nimportant\n");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await onDisk()).toBe("start\nimportant\n");
  });

  it("a note cleared elsewhere stays clear, also when this app once cleared it in a save that seemed to fail (§565)", async () => {
    vi.useFakeTimers();
    const landsButFails = () =>
      apiMock.writeNote.mockImplementationOnce(async (filename: string, content: string, expectedHash?: string | null) => {
        await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null });
        throw new Error("locked by another program");
      });
    landsButFails();
    updateActiveTabContent("");
    await vi.advanceTimersByTimeAsync(60_000);
    landsButFails();
    updateActiveTabContent("typed here\n");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await onDisk()).toBe("typed here\n");
    backend.setNote(FILE, "");
    await checkActiveTabForDrift();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await onDisk()).toBe("");
    expect(get(tabs)[0].content).toBe("");
  });

  it("a note cleared elsewhere stays clear after a failed clearing here that was undone (§565)", async () => {
    vi.useFakeTimers();
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("");
    await vi.advanceTimersByTimeAsync(500);
    updateActiveTabContent("start\n");
    await vi.advanceTimersByTimeAsync(60_000);
    backend.setNote(FILE, "");
    await checkActiveTabForDrift();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await onDisk()).toBe("");
  });

  it("an undone edit is saved when its failed save had landed, also while the file can't be read for a moment (§565)", async () => {
    vi.useFakeTimers();
    apiMock.writeNote.mockImplementationOnce(async (filename: string, content: string, expectedHash?: string | null) => {
      await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null });
      throw new Error("locked by another program");
    });
    updateActiveTabContent("");
    await vi.advanceTimersByTimeAsync(500);
    apiMock.getFileMetadata.mockRejectedValueOnce(new Error("locked")).mockRejectedValueOnce(new Error("locked"));
    updateActiveTabContent("start\n");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await onDisk()).toBe("start\n");
  });

  it("a failed save that was undone is no longer 'not saved' once the file is deleted elsewhere (§565)", async () => {
    vi.useFakeTimers();
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("start\nmore\n");
    await vi.advanceTimersByTimeAsync(500);
    updateActiveTabContent("start\n");
    await backend.invoke("delete_note", { filename: FILE, expectedHash: null });
    await checkActiveTabForDrift();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hasUnsavedNotes()).toBe(false);
  });

  it.each(["can't be read for a moment", "is back to what it was"])("a refused save is tried again when the file %s (§565)", async (how) => {
    vi.useFakeTimers();
    setWriteConflictHandler(handleWriteConflict);
    try {
      if (how.startsWith("can't")) apiMock.getFileMetadata.mockRejectedValueOnce(new Error("locked"));
      apiMock.writeNote.mockRejectedValueOnce(new Error(`conflict: note changed on disk: ${FILE}`));
      updateActiveTabContent("start\ntyped\n");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await onDisk()).toBe("start\ntyped\n");
      expect(hasUnsavedNotes()).toBe(false);
    } finally {
      setWriteConflictHandler(null);
    }
  });

  it("a note cleared and closed while its save is running is deleted after it (§565)", async () => {
    vi.useFakeTimers();
    apiMock.deleteNote.mockImplementation((filename: string, expectedHash: string) => backend.invoke("delete_note", { filename, expectedHash }));
    apiMock.writeNote.mockImplementationOnce(async (filename: string, content: string, expectedHash?: string | null) => {
      const meta = (await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null })) as FileMetadata;
      await new Promise((r) => setTimeout(r, 300)); // in the file, but the answer is still on its way
      return meta;
    });
    const baseline = getTabCleanHash("t")!;
    updateActiveTabContent("start\nmore\n");
    await vi.advanceTimersByTimeAsync(500);
    tabs.set([]);
    void deleteNoteAndInvalidateCache(FILE, baseline, "t");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await onDisk()).toBeNull();
    apiMock.deleteNote.mockReset();
  });

  it("30 seconds of typing without a 400 ms pause reaches the disk on the way", async () => {
    vi.useFakeTimers();
    let text = "start\n";
    for (let i = 0; i < 150; i++) {
      text += "x";
      updateActiveTabContent(text);
      await vi.advanceTimersByTimeAsync(200);
    }
    // At most 5 seconds of typing may be missing from the file at any moment.
    expect((await onDisk()).length).toBeGreaterThanOrEqual(text.length - 26);
  });

  it("waits longer after each failure, shows one message, and clears the mark once saved", async () => {
    vi.useFakeTimers();
    const shown: string[] = [];
    const stop = toastMessage.subscribe((m) => m && shown.push(m));
    for (let i = 0; i < 3; i++) apiMock.writeNote.mockRejectedValueOnce(new Error("locked"));
    updateActiveTabContent("start\nimportant\n");
    await vi.advanceTimersByTimeAsync(400);
    expect(apiMock.writeNote).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(apiMock.writeNote).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4900);
    expect(apiMock.writeNote).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(apiMock.writeNote).toHaveBeenCalledTimes(3);
    expect(get(saveState)).toBe("error");
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(() => expect(get(saveState)).toBe("saved"));
    expect(await onDisk()).toBe("start\nimportant\n");
    expect(shown).toHaveLength(1);
    stop();
  });

  const kept = async () => JSON.parse((await backend.invoke("read_unsaved_notes", {})) as string | null ?? "[]");
  const locked = () => new Error("locked by another program");
  /** What a new start of the app has: nothing in memory, only the files. */
  const restart = () => {
    tabs.set([]);
    forgetUnsavedNotes();
    forgetRecoveryFile();
  };

  it("keeps unsaved text in the recovery file until it is saved", async () => {
    vi.useFakeTimers();
    apiMock.writeNote.mockRejectedValueOnce(locked());
    const baseline = await sha256Hex("start\n");
    updateActiveTabContent("start\nimportant\n");
    await vi.advanceTimersByTimeAsync(450);
    expect(await kept()).toEqual([{ filename: FILE, content: "start\nimportant\n", baseline }]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await onDisk()).toBe("start\nimportant\n");
    expect(await kept()).toEqual([]);
  });

  it("puts the text back at the next start when the file did not change", async () => {
    apiMock.writeNote.mockRejectedValue(locked());
    updateActiveTabContent("start\nimportant\n");
    await saveEverything();
    apiMock.writeNote.mockReset().mockImplementation((filename, content, expectedHash) =>
      backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null }) as Promise<FileMetadata>);
    restart();
    const onConflict = vi.fn();
    expect(await putBackUnsavedNotes(onConflict)).toEqual([FILE]);
    expect(await onDisk()).toBe("start\nimportant\n");
    expect(onConflict).not.toHaveBeenCalled();
    expect(await kept()).toEqual([]);
  });

  it("keeps the text next to the file when the file changed since, and keeps it for later when that fails too", async () => {
    const note = { filename: FILE, content: "start\nmine\n", baseline: await sha256Hex("start\n") };
    await backend.invoke("write_unsaved_notes", { content: JSON.stringify([note]) });
    await backend.invoke("write_note", { filename: FILE, content: "start\ntheirs\n", expectedHash: null });
    restart();
    const onConflict = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    expect(await putBackUnsavedNotes(onConflict)).toEqual([]);
    expect(onConflict).toHaveBeenCalledWith(FILE, "start\nmine\n");
    expect(await onDisk()).toBe("start\ntheirs\n");
    expect(await kept()).toEqual([note]);
    await flushAllPendingSaves(); // the next attempt
    expect(onConflict).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () => expect(await kept()).toEqual([]), { timeout: 2000 });
  });

  it("never overwrites an existing note with text of an unknown version", async () => {
    await backend.invoke("write_unsaved_notes", { content: JSON.stringify([{ filename: FILE, content: "old\n" }]) });
    restart();
    const onConflict = vi.fn().mockResolvedValue(true);
    await putBackUnsavedNotes(onConflict);
    expect(await onDisk()).toBe("start\n");
    expect(onConflict).toHaveBeenCalledWith(FILE, "old\n");
  });

  it.each(["not json", "{}", '[null, 3, {"filename":"../x.txt","content":"a"}, {"filename":"2026-12-01.txt"}]'])(
    "a damaged recovery file (%s) is no reason not to start",
    async (raw) => {
      await backend.invoke("write_unsaved_notes", { content: raw });
      restart();
      expect(await putBackUnsavedNotes(vi.fn())).toEqual([]);
      expect(await onDisk()).toBe("start\n");
    },
  );

  it("a closed tab whose save fails is tried again until it lands", async () => {
    vi.useFakeTimers();
    apiMock.writeNote.mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked());
    tabs.set([]);
    persistClosingTab(FILE, "start\nclosed\n", await sha256Hex("start\n"), vi.fn(), "t");
    await vi.advanceTimersByTimeAsync(100);
    expect((await kept())[0].content).toBe("start\nclosed\n");
    await vi.advanceTimersByTimeAsync(8000);
    expect(await onDisk()).toBe("start\nclosed\n");
    expect(await kept()).toEqual([]);
  });

  it("choosing the file's version settles a save that failed before (§554)", async () => {
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("start\nmine\n");
    await vi.waitFor(() => expect(get(saveState)).toBe("error"), { timeout: 3000 });
    expect(hasUnsavedNotes()).toBe(true);
    conflictInfo.set({ tabId: "t", filename: FILE, diskContent: "start\n", diskHash: await sha256Hex("start\n") });
    await resolveConflictKeepDisk();
    expect(hasUnsavedNotes()).toBe(false);
  });

  it("a save that landed but was reported as failed is not taken for somebody else's change (§554)", async () => {
    apiMock.writeNote.mockImplementationOnce(async (filename, content, expectedHash) => {
      await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null });
      throw new Error("used by another process");
    });
    updateActiveTabContent("start\nmine\n");
    await vi.waitFor(() => expect(get(saveState)).toBe("error"), { timeout: 3000 });
    updateActiveTabContent("start\nmine\nmore\n");
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("start\nmine\nmore\n");
    expect(get(modal)).toBe("none");
  });

  it("a line is not put in a note whose own text still waits for the disk (§554)", async () => {
    for (let i = 0; i < 2; i++) apiMock.writeNote.mockRejectedValueOnce(new Error("used by another process"));
    tabs.set([]);
    persistClosingTab(FILE, "older text\n", await sha256Hex("start\n"), async () => true, "t");
    await vi.waitFor(() => expect(apiMock.writeNote).toHaveBeenCalled());
    // Refused before anything is written, as older text of the note still waits for the disk.
    await expect(updateNoteOnDisk(FILE, (now) => `${now}moved here\n`)).rejects.toThrow("earlier text is not saved yet");
  });

  it("closing the page right after typing keeps the text for the next start (§554)", async () => {
    updateActiveTabContent("start\njust typed\n");
    keepPendingForRecovery();
    await vi.waitFor(() => expect(apiMock.writeUnsavedNotes).toHaveBeenCalled());
    const kept = JSON.parse((await backend.invoke("read_unsaved_notes", {})) as string);
    expect(kept).toEqual([{ filename: FILE, content: "start\njust typed\n", baseline: await sha256Hex("start\n") }]);
  });

  it("an emptied note whose file could not be deleted does not come back (§554)", async () => {
    apiMock.deleteNote.mockRejectedValueOnce(new Error("locked by another program"));
    tabs.set([]);
    await deleteNoteAndInvalidateCache(FILE, await sha256Hex("start\n"), "t");
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("");
  });

  it("closing the app waits for the deletion of an emptied note, and names it when that fails (§554)", async () => {
    let refuse!: (e: Error) => void;
    apiMock.deleteNote.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    const hash = await sha256Hex("start\n");
    tabs.set([]);
    void deleteNoteAndInvalidateCache(FILE, hash, "t");
    const all = saveEverything();
    setTimeout(() => refuse(new Error("locked by another program")), 20);
    expect((await all).left).toEqual([{ filename: FILE, content: "", baseline: hash }]);
  });

  it("a deletion that fails after another folder was opened writes nothing there (§554)", async () => {
    let refuse!: (e: Error) => void;
    apiMock.deleteNote.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    tabs.set([]);
    const deleting = deleteNoteAndInvalidateCache(FILE, await sha256Hex("start\n"), "t");
    forgetUnsavedNotes();
    refuse(new Error("locked by another program"));
    await deleting;
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("start\n");
  });

  it("closing a tab behind a running retry stores the newest text, without a conflict copy (§554)", async () => {
    const onConflict = vi.fn(async () => true);
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("start\ntwo\n");
    await flushAllPendingSaves();
    let landed!: () => void;
    apiMock.writeNote.mockImplementationOnce(async (filename, content, expectedHash) => {
      await new Promise<void>((r) => (landed = r));
      return (await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null })) as FileMetadata;
    });
    const retry = flushAllPendingSaves();
    await vi.waitFor(() => expect(apiMock.writeNote).toHaveBeenCalledTimes(2));
    apiMock.getFileMetadata.mockImplementationOnce(async (filename) => {
      await new Promise((r) => setTimeout(r, 60));
      return backend.invoke("get_file_metadata", { filename });
    });
    tabs.set([]);
    persistClosingTab(FILE, "start\ntwo\nthree\n", await sha256Hex("start\n"), onConflict, "t");
    setTimeout(landed, 10); // during the look at the file, if there is one
    await retry;
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("start\ntwo\nthree\n");
    expect(onConflict).not.toHaveBeenCalled();
  });

  it("a recovery text that had to wait does not replace a newer one (§554)", async () => {
    const answers: (() => void)[] = [];
    const stored: string[] = [];
    apiMock.writeUnsavedNotes.mockImplementation((content) => new Promise((r) => answers.push(() => (stored.push(content), r()))));
    const note = (content: string) => [{ filename: FILE, content, baseline: null }];
    void keepForRecovery(note("1"));
    void keepForRecovery(note("2"));
    void keepForRecovery(note("3"), { now: true });
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r));
      for (const answer of answers.splice(0)) answer();
    }
    apiMock.writeUnsavedNotes.mockImplementation((content) => backend.invoke("write_unsaved_notes", { content }) as Promise<void>);
    expect(stored.at(-1)).toContain('"3"');
  });

  it("a cleared note whose file is gone already leaves no empty conflict copy at the next start (§554)", async () => {
    backend.deleteNote(FILE);
    await backend.invoke("write_unsaved_notes", { content: JSON.stringify([{ filename: FILE, content: "", baseline: await sha256Hex("start\n") }]) });
    const onConflict = vi.fn(async () => true);
    await putBackUnsavedNotes(onConflict);
    expect(onConflict).not.toHaveBeenCalled();
    expect(hasUnsavedNotes()).toBe(false);
  });

  it("a tab opened while a line is put in its note keeps its own baseline (§554)", async () => {
    tabs.set([]);
    apiMock.writeNote.mockImplementationOnce(async (filename, content, expectedHash) => {
      tabs.set([{ id: "new", filename: FILE, content: "start\n", isScratchpad: false }]);
      markTabClean("new", await sha256Hex("start\n"));
      return (await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null })) as FileMetadata;
    });
    await updateNoteOnDisk(FILE, (now) => `${now}moved here\n`);
    expect(await onDisk()).toBe("start\nmoved here\n");
    expect(getTabCleanHash("new")).toBe(await sha256Hex("start\n"));
  });

  const recoveryTexts = async () => {
    const raw = (await backend.invoke("read_unsaved_notes", {})) as string | null;
    return (JSON.parse(raw ?? "[]") as { content: string }[]).map((n) => n.content);
  };

  it("a save that waited on a slow disk does not undo a later one (§563)", async () => {
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("start\none\n");
    await flushAllPendingSaves();
    let look!: () => void;
    apiMock.getFileMetadata.mockImplementationOnce(async (filename) => {
      await new Promise<void>((r) => (look = r));
      return backend.invoke("get_file_metadata", { filename });
    });
    updateActiveTabContent("start\none\ntwo\n");
    const first = flushAllPendingSaves();
    await vi.waitFor(() => expect(look).toBeDefined());
    updateActiveTabContent("start\none\ntwo\nthree\n");
    const second = flushAllPendingSaves();
    await vi.waitFor(async () => expect(await onDisk()).toBe("start\none\ntwo\nthree\n"));
    look();
    await Promise.all([first, second]);
    expect(await onDisk()).toBe("start\none\ntwo\nthree\n");
  });

  it.each([
    ["nothing was typed in it", "start\n", 0],
    ["something was typed in it", "start\ntyped\n", 1],
  ])("a tab opened and closed while a line is put in its note does not remove that line: %s (§563)", async (_what, text, copies) => {
    tabs.set([]);
    const onConflict = vi.fn(async () => true);
    const baseline = await sha256Hex("start\n");
    apiMock.writeNote.mockImplementationOnce(async (filename, content, expectedHash) => {
      persistClosingTab(FILE, text, baseline, onConflict, "opened-meanwhile");
      await new Promise((r) => setTimeout(r, 20));
      return (await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null })) as FileMetadata;
    });
    await updateNoteOnDisk(FILE, (now) => `${now}moved here\n`);
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("start\nmoved here\n");
    expect(onConflict).toHaveBeenCalledTimes(copies);
  });

  it("a note opened again while its last save is being retried shows and saves that text (§563)", async () => {
    const onConflict = vi.fn(async () => true);
    const baseline = await sha256Hex("start\n");
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    tabs.set([]);
    persistClosingTab(FILE, "start\nkept\n", baseline, onConflict, "t");
    await vi.waitFor(() => expect(hasUnsavedNotes()).toBe(true));
    let refuse!: (e: Error) => void;
    apiMock.writeNote.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    const retry = flushAllPendingSaves();
    await vi.waitFor(() => expect(refuse).toBeDefined());
    tabs.set([{ id: "again", filename: FILE, content: "start\n", isScratchpad: false }]);
    activeTabId.set("again");
    markTabClean("again", baseline);
    adoptClosedNote("again");
    expect(get(tabs)[0].content).toBe("start\nkept\n");
    updateActiveTabContent("start\nkept\nmore\n");
    refuse(new Error("locked by another program"));
    await retry;
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("start\nkept\nmore\n");
    expect(onConflict).not.toHaveBeenCalled();
  });

  it("a cleared note opened again while its file is being deleted shows the empty text when that fails (§563)", async () => {
    let refuse!: (e: Error) => void;
    apiMock.deleteNote.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    const baseline = await sha256Hex("start\n");
    tabs.set([]);
    void deleteNoteAndInvalidateCache(FILE, baseline, "t");
    expect(hasClosedNote(FILE)).toBe(true);
    const settled = settleClosedNote(FILE); // what opening the note waits for
    await vi.waitFor(() => expect(refuse).toBeDefined());
    refuse(new Error("locked by another program"));
    await settled;
    tabs.set([{ id: "again", filename: FILE, content: "start\n", isScratchpad: false }]);
    activeTabId.set("again");
    markTabClean("again", baseline);
    adoptClosedNote("again");
    expect(get(tabs)[0].content).toBe("");
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("");
  });

  it("an edit undone while its save is on its way is saved too (§563)", async () => {
    let land!: () => void;
    apiMock.writeNote.mockImplementationOnce(async (filename, content, expectedHash) => {
      await new Promise<void>((r) => (land = r));
      return (await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null })) as FileMetadata;
    });
    updateActiveTabContent("start\nx\n");
    const first = flushAllPendingSaves();
    await vi.waitFor(() => expect(land).toBeDefined());
    updateActiveTabContent("start\n");
    const second = flushAllPendingSaves();
    await new Promise((r) => setTimeout(r, 20));
    land();
    await Promise.all([first, second]);
    expect(await onDisk()).toBe("start\n");
  });

  it("a closed note refused by its file stays in the recovery file until its conflict copy is written (§563)", async () => {
    await backend.invoke("write_note", { filename: FILE, content: "elsewhere\n", expectedHash: null });
    let copied!: (ok: boolean) => void;
    tabs.set([]);
    persistClosingTab(FILE, "start\ntyped\n", await sha256Hex("start\n"), () => new Promise((r) => (copied = r)), "t");
    await vi.waitFor(() => expect(copied).toBeDefined());
    expect(hasUnsavedNotes()).toBe(true);
    copied(true);
    await flushAllPendingSaves();
    expect(hasUnsavedNotes()).toBe(false);
  });

  it("a refusal is over once a save landed, also when the file is back to the text it was about (§563)", async () => {
    const start = await sha256Hex("start\n");
    apiMock.writeNote.mockRejectedValueOnce(new Error("conflict: note changed on disk: " + FILE));
    updateActiveTabContent("start\ntyped\n");
    await flushAllPendingSaves().catch(() => {});
    expect(activeTabNeedsChoice()).toBe(true);
    updateActiveTabContent("start\ntyped on\n");
    await flushAllPendingSaves();
    expect(await onDisk()).toBe("start\ntyped on\n");
    updateActiveTabContent("start\n");
    await flushAllPendingSaves();
    expect(getTabCleanHash("t")).toBe(start);
    expect(activeTabNeedsChoice()).toBe(false);
    expect(hasUnsavedNotes()).toBe(false);
  });

  it("a refusal is over when a save landed that was reported as failed, also back at the text it was about (§566)", async () => {
    const start = await sha256Hex("start\n");
    const landsButFails = () =>
      apiMock.writeNote.mockImplementationOnce(async (filename, content, expectedHash) => {
        await backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null });
        throw new Error("locked by another program");
      });
    apiMock.writeNote.mockRejectedValueOnce(new Error("conflict: note changed on disk: " + FILE));
    updateActiveTabContent("start\ntyped\n");
    await flushAllPendingSaves();
    expect(activeTabNeedsChoice()).toBe(true);
    for (const text of ["start\ntyped on\n", "start\n"]) {
      landsButFails();
      updateActiveTabContent(text);
      await flushAllPendingSaves();
      await flushAllPendingSaves(); // the retry finds it in the file
      expect(await onDisk()).toBe(text);
    }
    expect(getTabCleanHash("t")).toBe(start);
    expect(activeTabNeedsChoice()).toBe(false);
    expect(hasUnsavedNotes()).toBe(false);
  });

  it("a note cleared while the disk refuses it stays in the recovery file while its file is being deleted (§566)", async () => {
    vi.useFakeTimers();
    const recovery = () => backend.invoke("read_unsaved_notes", {}) as Promise<string | null>;
    apiMock.writeNote.mockRejectedValueOnce(new Error("disk full"));
    updateActiveTabContent("");
    await vi.advanceTimersByTimeAsync(500);
    expect(await recovery()).toContain(FILE);
    let deleted!: () => void;
    apiMock.deleteNote.mockReturnValueOnce(new Promise<void>((r) => (deleted = r)));
    const baseline = getTabCleanHash("t")!;
    tabs.set([]);
    const done = deleteNoteAndInvalidateCache(FILE, baseline, "t");
    await vi.advanceTimersByTimeAsync(2000);
    expect(await recovery()).toContain(FILE);
    expect(hasUnsavedNotes()).toBe(true);
    deleted();
    await done;
    await vi.advanceTimersByTimeAsync(2000);
    expect((await recovery()) ?? "").not.toContain(FILE);
    tabs.set([{ id: "again", filename: FILE, content: "", isScratchpad: false }]);
    expect(hasUnsavedNotes()).toBe(false);
  });

  it("a note cleared while the disk refuses it is not unsaved any more once the newer file was kept (§569)", async () => {
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("");
    await flushAllPendingSaves().catch(() => {});
    expect(hasUnsavedNotes()).toBe(true);
    const baseline = getTabCleanHash("t")!;
    await backend.invoke("write_note", { filename: FILE, content: "elsewhere\n", expectedHash: null });
    apiMock.deleteNote.mockImplementationOnce((filename: string, expectedHash: string) => backend.invoke("delete_note", { filename, expectedHash }));
    tabs.set([]);
    await deleteNoteAndInvalidateCache(FILE, baseline, "t");
    expect(await onDisk()).toBe("elsewhere\n");
    tabs.set([{ id: "again", filename: FILE, content: "elsewhere\n", isScratchpad: false }]);
    expect(hasUnsavedNotes()).toBe(false);
  });

  it("a retry that is about to start does not overwrite the version the tab has just taken over (§563)", async () => {
    apiMock.writeNote.mockRejectedValueOnce(new Error("locked by another program"));
    updateActiveTabContent("start\nold\n");
    await vi.waitFor(() => expect(get(saveState)).toBe("error"), { timeout: 3000 });
    const meta = (await backend.invoke("write_note", { filename: FILE, content: "start\nelsewhere\n", expectedHash: null })) as FileMetadata;
    let answer!: () => void;
    apiMock.getFileMetadata.mockClear();
    // Asked before the save, and once more in it: that last answer is slow.
    apiMock.getFileMetadata.mockResolvedValueOnce(meta).mockReturnValueOnce(new Promise((r) => (answer = () => r(meta))));
    const retry = flushAllPendingSaves();
    await vi.waitFor(() => expect(apiMock.getFileMetadata).toHaveBeenCalledTimes(2));
    applyContent("t", "start\nelsewhere\n", meta.contentHash!); // "Save a copy", or "Use the other version"
    answer();
    await retry;
    expect(await onDisk()).toBe("start\nelsewhere\n");
    expect(getTabCleanHash("t")).toBe(meta.contentHash);
    expect(get(saveState)).not.toBe("error");
  });

  it("typed text is kept when the page closes while the changed file is being read (§563)", async () => {
    await backend.invoke("write_note", { filename: FILE, content: "elsewhere\n", expectedHash: null });
    let read!: () => void;
    apiMock.readNoteWithMetadata.mockImplementationOnce(async (filename) => {
      await new Promise<void>((r) => (read = r));
      return backend.invoke("read_note_with_metadata", { filename });
    });
    updateActiveTabContent("start\ntyped\n");
    const check = checkActiveTabForDrift();
    await vi.waitFor(() => expect(read).toBeDefined());
    keepPendingForRecovery();
    expect(await recoveryTexts()).toEqual(["start\ntyped\n"]);
    read();
    await check;
    expect(get(modal)).toBe("conflict");
  });

  it("'Keep mine' that the disk refuses leaves the text in the recovery file (§563)", async () => {
    await backend.invoke("write_note", { filename: FILE, content: "elsewhere\n", expectedHash: null });
    updateActiveTabContent("start\ntyped\n");
    await checkActiveTabForDrift();
    await vi.waitFor(async () => expect(await recoveryTexts()).toEqual(["start\ntyped\n"]));
    let refuse!: (e: Error) => void;
    apiMock.writeNote.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    const choice = resolveConflictKeepMine();
    await vi.waitFor(() => expect(refuse).toBeDefined());
    await new Promise((r) => setTimeout(r, 600)); // the recovery file follows after half a second
    expect(await recoveryTexts()).toEqual(["start\ntyped\n"]);
    refuse(new Error("locked by another program"));
    await choice;
    await new Promise((r) => setTimeout(r, 600));
    expect(await recoveryTexts()).toEqual(["start\ntyped\n"]);
  });

  describe("the question before leaving", () => {
    it("is not asked when everything is saved", async () => {
      updateActiveTabContent("start\nx\n");
      expect(await confirmNothingUnsaved("close")).toBe(true);
      expect(await onDisk()).toBe("start\nx\n");
      expect(get(unsavedGate)).toBeNull();
    });

    it("saves a changed tab even when no save was planned for it", async () => {
      tabs.set([{ id: "t", filename: FILE, content: "start\nforgotten\n", isScratchpad: false }]);
      expect(await confirmNothingUnsaved("close")).toBe(true);
      expect(await onDisk()).toBe("start\nforgotten\n");
    });

    it("stays open until a retry works, and then goes on", async () => {
      apiMock.writeNote.mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked());
      updateActiveTabContent("start\nx\n");
      const go = confirmNothingUnsaved("close");
      await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
      expect(get(unsavedGate)).toMatchObject({ reason: "close", kept: true, notes: [{ filename: FILE, content: "start\nx\n" }] });
      expect(await confirmNothingUnsaved("close")).toBe(false); // a second click on the X
      for (let i = 0; i < 4 && get(unsavedGate); i++) await retryUnsaved();
      expect(await go).toBe(true);
      expect(get(modal)).toBe("none");
      expect(await onDisk()).toBe("start\nx\n");
    });

    it("says so when the text could not be kept on this device either", async () => {
      apiMock.writeNote.mockRejectedValue(locked());
      apiMock.writeUnsavedNotes.mockRejectedValue(new Error("disk full"));
      updateActiveTabContent("start\nx\n");
      const go = confirmNothingUnsaved("update");
      await vi.waitFor(() => expect(get(unsavedGate)?.kept).toBe(false));
      stayWithUnsaved();
      expect(await go).toBe(false);
      expect(get(tabs)[0].content).toBe("start\nx\n");
      apiMock.writeUnsavedNotes.mockReset().mockImplementation((content) => backend.invoke("write_unsaved_notes", { content }) as Promise<void>);
      apiMock.writeNote.mockReset().mockImplementation((filename, content, expectedHash) =>
        backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null }) as Promise<FileMetadata>);
    });

    it("counts a conflict that is still open, and leaves its dialog open on Cancel", async () => {
      tabs.set([{ id: "t", filename: FILE, content: "start\nmine\n", isScratchpad: false }]);
      conflictInfo.set({ tabId: "t", filename: FILE, diskContent: "other\n", diskHash: "h" });
      modal.set("conflict");
      const first = confirmNothingUnsaved("close");
      await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
      stayWithUnsaved();
      expect(await first).toBe(false);
      expect(get(modal)).toBe("conflict");
      const second = confirmNothingUnsaved("close");
      await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
      leaveUnsaved();
      expect(await second).toBe(true);
      expect((await kept())[0].content).toBe("start\nmine\n");
    });
  });
});

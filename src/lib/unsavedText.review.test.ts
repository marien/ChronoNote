/** §549: the cases an independent review found in which text could still be lost, doubled or overwritten. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { MockBackend } from "./testing/mockBackend";
import type { FileMetadata } from "./types";

let backend: MockBackend;
const { apiMock } = vi.hoisted(() => ({
  apiMock: {
    writeNote: vi.fn(),
    readNoteWithMetadata: vi.fn(),
    readNote: vi.fn(),
    getFileMetadata: vi.fn(),
    writeConflictCopy: vi.fn(),
    readUnsavedNotes: vi.fn(),
    writeUnsavedNotes: vi.fn(),
    appendLog: vi.fn(),
    readAllNotes: vi.fn(),
    saveScratchpadDrafts: vi.fn(),
  },
}));
vi.mock("./tauriApi", () => apiMock);

import { checkActiveTabForDrift, handleWriteConflict } from "./drift";
import { sha256Hex } from "./hash";
import { adoptClosedNote, flushAllPendingSaves, forgetUnsavedNotes, persistClosingTab, putBackUnsavedNotes, saveEverything, setWriteConflictHandler, updateActiveTabContent, updateNoteOnDisk } from "./persistence";
import { forgetRecoveryFile } from "./recoveryFile";
import { activeTabId, conflictInfo, markTabClean, modal, tabs } from "./stores";
import { openOrCreateDatedFile } from "./tabs";
import { confirmNothingUnsaved, retryUnsaved, stayWithUnsaved, unsavedGate } from "./unsavedGate";

const FILE = "2026-12-01.txt";
const OTHER = "2026-12-02.txt";
const locked = () => new Error("locked by another program");
const onDisk = (filename = FILE) => backend.invoke("read_note", { filename }) as Promise<string | null>;
const changeOutside = (content: string, filename = FILE) =>
  backend.invoke("write_note", { filename, content, expectedHash: null }) as Promise<FileMetadata>;
let copies: string[];
let kept: string[];

beforeEach(async () => {
  backend = new MockBackend({ notes: {} });
  copies = [];
  kept = [];
  apiMock.writeNote.mockReset().mockImplementation((filename: string, content: string, expectedHash?: string) =>
    backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null }));
  apiMock.readNoteWithMetadata.mockReset().mockImplementation((filename: string) => backend.invoke("read_note_with_metadata", { filename }));
  apiMock.readNote.mockReset().mockImplementation((filename: string) => backend.invoke("read_note", { filename }));
  apiMock.getFileMetadata.mockReset().mockImplementation((filename: string) => backend.invoke("get_file_metadata", { filename }));
  apiMock.writeConflictCopy.mockReset().mockImplementation(async (_name: string, content: string) => void copies.push(content));
  apiMock.writeUnsavedNotes.mockReset().mockImplementation(async (raw: string) => void kept.push(raw));
  apiMock.readUnsavedNotes.mockReset().mockResolvedValue(null);
  apiMock.appendLog.mockResolvedValue(undefined);
  apiMock.saveScratchpadDrafts.mockResolvedValue(undefined);
  tabs.set([]);
  conflictInfo.set(null);
  unsavedGate.set(null);
  modal.set("none");
  forgetUnsavedNotes();
  forgetRecoveryFile();
  setWriteConflictHandler(handleWriteConflict);
  const a = await changeOutside("start\n");
  const b = await changeOutside("other\n", OTHER);
  tabs.set([
    { id: "a", filename: FILE, content: "start\n", isScratchpad: false },
    { id: "b", filename: OTHER, content: "other\n", isScratchpad: false },
  ]);
  activeTabId.set("a");
  markTabClean("a", a.contentHash!);
  markTabClean("b", b.contentHash!);
});
afterEach(() => {
  vi.useRealTimers();
  setWriteConflictHandler(null);
});

describe("a note whose file was deleted elsewhere", () => {
  it("is written again when the user had typed in it", async () => {
    updateActiveTabContent("start\nmine\n");
    await backend.invoke("delete_note", { filename: FILE });
    await checkActiveTabForDrift();
    expect((await saveEverything()).left).toEqual([]);
    expect(await onDisk()).toBe("start\nmine\n");
  });

  it("also when the save itself finds out", async () => {
    await backend.invoke("delete_note", { filename: FILE });
    updateActiveTabContent("start\nmine\n");
    expect((await saveEverything()).left).toEqual([]);
    expect(await onDisk()).toBe("start\nmine\n");
  });

  it("stays deleted when nothing was typed", async () => {
    await backend.invoke("delete_note", { filename: FILE });
    await checkActiveTabForDrift();
    expect((await saveEverything()).left).toEqual([]);
    expect(await onDisk()).toBeNull();
  });
});

describe("a closed note that could not be saved", () => {
  const closeWhileLocked = async () => {
    apiMock.writeNote.mockRejectedValueOnce(locked());
    tabs.set(get(tabs).filter((x) => x.id !== "a"));
    persistClosingTab(FILE, "start\nfirst\n", await sha256Hex("start\n"), async (_f, c) => void copies.push(c), "t");
    await vi.waitFor(() => expect(kept.at(-1)).toContain("first"));
  };

  it("shows its text when it is opened again", async () => {
    await closeWhileLocked();
    await openOrCreateDatedFile("2026-12-01");
    expect(get(tabs).find((x) => x.filename === FILE)?.content).toBe("start\nfirst\n");
    expect((await saveEverything()).left).toEqual([]);
    expect(await onDisk()).toBe("start\nfirst\n");
    expect(copies).toEqual([]);
  });

  it("from an earlier session shows its text while the file is still locked", async () => {
    apiMock.readUnsavedNotes.mockResolvedValue(
      JSON.stringify([{ filename: FILE, content: "start\nyesterday\n", baseline: await sha256Hex("start\n") }]),
    );
    apiMock.writeNote.mockRejectedValueOnce(locked());
    expect(await putBackUnsavedNotes(async (_f, c) => void copies.push(c))).toEqual([]);
    adoptClosedNote("a");
    expect(get(tabs).find((x) => x.id === "a")?.content).toBe("start\nyesterday\n");
    expect((await saveEverything()).left).toEqual([]);
    expect(await onDisk()).toBe("start\nyesterday\n");
    expect(copies).toEqual([]);
  });

  it("is not tried again after another folder was opened, also when an attempt was running", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let fail!: () => void;
    apiMock.writeNote.mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(locked()))));
    tabs.set([]);
    persistClosingTab(FILE, "start\nfirst\n", undefined, async (_f, c) => void copies.push(c), "t");
    await vi.waitFor(() => expect(fail).toBeDefined());
    forgetUnsavedNotes();
    fail();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(apiMock.writeNote).toHaveBeenCalledTimes(1);
  });

  it("is saved after all when opening the other folder failed", async () => {
    await closeWhileLocked();
    forgetUnsavedNotes()();
    await vi.waitFor(async () => expect(await onDisk()).toBe("start\nfirst\n"));
  });

  it("never replaces what another tab wrote since", async () => {
    await closeWhileLocked();
    tabs.update((l) => [...l, { id: "c", filename: FILE, content: "start\n", isScratchpad: false }]);
    activeTabId.set("c");
    markTabClean("c", await sha256Hex("start\n"));
    updateActiveTabContent("start\nsecond\n");
    await flushAllPendingSaves();
    // Whichever of the two lands first: the other is a conflict copy, or waits for the user's choice.
    if ((await onDisk()) === "start\nsecond\n") {
      expect(copies).toEqual(["start\nfirst\n"]);
    } else {
      expect(await onDisk()).toBe("start\nfirst\n");
      expect(get(modal)).toBe("conflict");
      expect(get(tabs).find((x) => x.id === "c")?.content).toBe("start\nsecond\n");
    }
  });
});

describe("text the file's newer version refused", () => {
  const typeInBackground = async () => {
    await changeOutside("laptop\n", OTHER);
    tabs.update((l) => l.map((x) => (x.id === "b" ? { ...x, content: "other\nmine\n" } : x)));
  };

  it("is kept as one conflict copy, however often everything is saved", async () => {
    await typeInBackground();
    expect((await saveEverything()).left).toEqual([]);
    expect((await saveEverything()).left).toEqual([]);
    expect(copies).toEqual(["other\nmine\n"]);
    expect(await onDisk(OTHER)).toBe("laptop\n");
  });

  it("counts as unsaved while the conflict copy fails too", async () => {
    await typeInBackground();
    apiMock.writeConflictCopy.mockRejectedValueOnce(new Error("disk full"));
    const { left } = await saveEverything();
    expect(left.map((n) => n.content)).toEqual(["other\nmine\n"]);
    expect(kept.at(-1)).toContain("mine");
    expect((await saveEverything()).left).toEqual([]);
    expect(copies).toEqual(["other\nmine\n"]);
  });

  it("counts as unsaved when the open note cannot be compared with its file", async () => {
    await changeOutside("laptop\n");
    apiMock.getFileMetadata.mockRejectedValue(locked());
    updateActiveTabContent("start\nmine\n");
    expect((await saveEverything()).left.map((n) => n.content)).toEqual(["start\nmine\n"]);
  });
});

it("the recovery file keeps the text while a retry is running", async () => {
  apiMock.writeNote.mockRejectedValueOnce(locked());
  updateActiveTabContent("start\nmine\n");
  await flushAllPendingSaves();
  await vi.waitFor(() => expect(kept.at(-1)).toContain("mine"));
  let finish!: () => void;
  apiMock.writeNote.mockImplementationOnce(() => new Promise((_, reject) => (finish = () => reject(locked()))));
  const retry = flushAllPendingSaves();
  await vi.waitFor(() => expect(finish).toBeDefined());
  updateActiveTabContent("start\nmine too\n");
  await new Promise((r) => setTimeout(r, 700));
  expect(kept.at(-1)).toContain("mine too");
  finish();
  await retry;
});

it("a failed write from elsewhere does not make an unchanged open note count as unsaved", async () => {
  tabs.set([]);
  apiMock.writeNote.mockRejectedValueOnce(locked());
  await expect(updateNoteOnDisk(FILE, (c) => `${c}moved here\n`)).rejects.toThrow("locked");
  await openOrCreateDatedFile("2026-12-01");
  expect((await saveEverything()).left).toEqual([]);
});

describe("the question before leaving", () => {
  const ask = async () => {
    apiMock.writeNote.mockRejectedValue(locked());
    updateActiveTabContent("start\nmine\n");
    const go = confirmNothingUnsaved("close");
    await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
    return go;
  };

  it("is not replaced by the conflict dialog when the window gets focus", async () => {
    const go = ask();
    await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
    await changeOutside("laptop\n");
    await checkActiveTabForDrift();
    expect(get(modal)).toBe("unsavedNotes");
    stayWithUnsaved();
    expect(await go).toBe(false);
  });

  it("gives way to the choice between two versions when a retry finds the file changed", async () => {
    const go = ask();
    await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
    await changeOutside("laptop\n");
    apiMock.writeNote.mockReset().mockImplementation((filename: string, content: string, expectedHash?: string) =>
      backend.invoke("write_note", { filename, content, expectedHash: expectedHash ?? null }));
    await retryUnsaved();
    expect(await go).toBe(false);
    expect(get(unsavedGate)).toBeNull();
    expect(get(modal)).toBe("conflict");
  });

  it("can be asked again after another dialog took its place", async () => {
    const first = ask();
    await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
    modal.set("none");
    const second = confirmNothingUnsaved("close");
    expect(await first).toBe(false);
    await vi.waitFor(() => expect(get(modal)).toBe("unsavedNotes"));
    stayWithUnsaved();
    expect(await second).toBe(false);
  });
});

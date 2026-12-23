import { beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { openSyncConflicts } from "./syncConflicts";
import { modal, syncConflicts } from "./stores";

vi.mock("./tauriApi", () => ({}));
vi.mock("./drift", () => ({ checkActiveTabForDrift: vi.fn() }));
vi.mock("./persistence", () => ({ flushAllPendingSaves: vi.fn(), updateNotesInCache: vi.fn() }));
let duringRefresh = () => {};
vi.mock("./oneDriveSync", () => ({
  refreshSyncConflicts: vi.fn(async () => duringRefresh()),
  syncOneDriveNow: vi.fn(),
  whenSyncDone: vi.fn(),
}));

describe("opening the sync conflicts", () => {
  beforeEach(() => {
    duringRefresh = () => {};
    modal.set("none");
    syncConflicts.set([{ name: "2026-12-01.txt", local: "here\n", remote: "there\n" }]);
  });

  it("shows them", async () => {
    await openSyncConflicts();
    expect(get(modal)).toBe("syncConflicts");
  });

  it.each(["conflict", "unsavedNotes"] as const)("does not cover the question '%s' that came up meanwhile (§565)", async (question) => {
    duringRefresh = () => modal.set(question);
    await openSyncConflicts();
    expect(get(modal)).toBe(question);
  });
});

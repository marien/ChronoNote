// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { MockBackend } from "./testing/mockBackend";
import type { CommandArgs, TauriCommand } from "./tauriCommands";

let backend: MockBackend;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: TauriCommand, args: CommandArgs<TauriCommand>) => backend.invoke(cmd, args),
}));

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 22, 9).getTime();
const FILE = "2026-12-21.txt";

async function load() {
  vi.resetModules();
  const stores = await import("./stores");
  stores.backendKind.set("desktop");
  stores.notesDir.set("/notes");
  return { stores, health: await import("./health"), backup: await import("./backup") };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("the quiet health check (§552)", () => {
  it("makes the day's backup a minute after the start, and once a day", async () => {
    backend = new MockBackend({ notes: { [FILE]: "text\n" } });
    const { stores, health } = await load();
    health.wireHealth();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(backend.backups).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(backend.backups).toHaveLength(1);
    expect(get(stores.backupStatus)?.noteCount).toBe(1);

    await backend.invoke("write_note", { filename: FILE, content: "more\n" });
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(backend.backups).toHaveLength(1); // still the same day
    await vi.advanceTimersByTimeAsync(DAY);
    expect(backend.backups).toHaveLength(2);
  });

  it("asks for attention only for an old backup it could not renew itself", async () => {
    backend = new MockBackend({
      notes: { [FILE]: "text\n" },
      backupStatus: { checkedMs: NOW - 5 * DAY, sinceMs: NOW - 90 * DAY },
    });
    const { stores, health, backup } = await load();
    await backup.refreshBackupStatus();
    expect(health.isBackupTooOld(get(stores.backupStatus))).toBe(true);
    expect(get(health.healthNeeds).backupTooOld).toBe(false); // the computer was off; not tried yet

    vi.spyOn(backend, "invoke").mockImplementation(async (cmd) =>
      cmd === "run_backup"
        ? { ...backend.backupStatus, error: "folder-missing" }
        : cmd === "list_conflict_copies"
          ? []
          : { noteCount: 0, unreadable: [], agendaMs: null },
    );
    health.wireHealth();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(get(health.healthNeeds).backupTooOld).toBe(true);
  });

  it("counts a backup that never worked from the day it was first tried", async () => {
    const { health } = await load();
    const never = { ...backend.backupStatus, checkedMs: null };
    expect(health.isBackupTooOld({ ...never, sinceMs: NOW - DAY }, NOW)).toBe(false);
    expect(health.isBackupTooOld({ ...never, sinceMs: NOW - 4 * DAY }, NOW)).toBe(true);
    expect(health.isBackupTooOld(null, NOW)).toBe(false);
  });

  it("another notes folder starts clean", async () => {
    backend = new MockBackend({
      notes: { [FILE]: "text\n" },
      unreadable: [FILE],
      conflictCopies: { "2026-12-21-101500.txt": "other\n" },
    });
    const { stores, health } = await load();
    health.wireHealth();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(get(health.healthNeeds)).toEqual({ unreadable: 1, backupTooOld: false, copies: 1 });
    await backend.invoke("set_notes_dir", { path: "/other" });
    stores.notesDir.set("/other");
    await vi.advanceTimersByTimeAsync(0);
    expect(get(health.healthNeeds)).toEqual({ unreadable: 0, backupTooOld: false, copies: 0 });
  });
});

describe("restoring notes (§551)", () => {
  const at = NOW - DAY;
  const path = `/data/backups/${at}.zip`;

  it("shows the restored text in an open tab and keeps text that was only there", async () => {
    backend = new MockBackend({ notes: { [FILE]: "now\n" }, backups: [{ savedMs: at, notes: { [FILE]: "then\n" } }] });
    const { stores, backup } = await load();
    stores.tabs.set([{ id: "t", filename: FILE, content: "only in the tab\n", isScratchpad: false }]);
    await backup.restoreNotes(path, [FILE]);
    expect(get(stores.tabs)[0].content).toBe("then\n");
    expect(await backend.invoke("read_note", { filename: FILE })).toBe("then\n");
    const copies = await backend.invoke("list_conflict_copies", {});
    expect(JSON.stringify(copies)).toContain("only in the tab");
    expect(get(stores.toastMessage)).toBe("1 note restored");
  });

  it("text typed while the restore runs becomes a conflict copy, and the open question about the tab is over", async () => {
    backend = new MockBackend({ notes: { [FILE]: "now\n" }, backups: [{ savedMs: at, notes: { [FILE]: "then\n" } }] });
    const { stores, backup } = await load();
    stores.tabs.set([{ id: "t", filename: FILE, content: "now\n", isScratchpad: false }]);
    const real = backend.invoke.bind(backend);
    vi.spyOn(backend, "invoke").mockImplementation(async (cmd, args) => {
      const result = await real(cmd, args);
      if (cmd === "restore_from_backup") {
        stores.tabs.update((list) => list.map((x) => ({ ...x, content: "now\ntyped\n" })));
        stores.conflictInfo.set({ tabId: "t", filename: FILE, diskContent: "then\n", diskHash: "x" });
        stores.modal.set("conflict");
      }
      return result;
    });
    await backup.restoreNotes(path, [FILE]);
    expect(get(stores.tabs)[0].content).toBe("then\n");
    const [copy] = await backend.invoke("list_conflict_copies", {}) as { name: string }[];
    expect(await backend.invoke("read_conflict_copy", { name: copy.name })).toBe("now\ntyped\n");
    expect(get(stores.conflictInfo)).toBeNull();
    expect(get(stores.modal)).toBe("none");
  });

  it("a run for the folder just left does not stand in for the new folder's own", async () => {
    backend = new MockBackend({ notes: { [FILE]: "text\n" } });
    const { stores, backup } = await load();
    const dirs: string[] = [];
    const real = backend.invoke.bind(backend);
    vi.spyOn(backend, "invoke").mockImplementation(async (cmd, args) => {
      if (cmd === "run_backup") dirs.push(get(stores.notesDir));
      return real(cmd, args);
    });
    const first = backup.runBackup(false);
    stores.notesDir.set("/other");
    await Promise.all([first, backup.runBackup(false)]);
    expect(dirs).toHaveLength(2);
  });

  it("leaves a note alone when its tab's text cannot be kept", async () => {
    backend = new MockBackend({ notes: { [FILE]: "now\n" }, backups: [{ savedMs: at, notes: { [FILE]: "then\n" } }] });
    const { stores, backup } = await load();
    stores.tabs.set([{ id: "t", filename: FILE, content: "only in the tab\n", isScratchpad: false }]);
    const real = backend.invoke.bind(backend);
    vi.spyOn(backend, "invoke").mockImplementation(async (cmd, args) => {
      if (cmd === "write_conflict_copy") throw new Error("disk full");
      return real(cmd, args);
    });
    await backup.restoreNotes(path, [FILE]);
    expect(get(stores.tabs)[0].content).toBe("only in the tab\n");
    expect(await real("read_note", { filename: FILE })).toBe("now\n");
    expect(get(stores.toastMessage)).toBe("1 note could not be restored");
  });
});

// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { get } from "svelte/store";

const updaterMock = { check: vi.fn() };
vi.mock("@tauri-apps/plugin-updater", () => updaterMock);
// The check is Rust `check_update` via tauriApi; tests keep `updaterMock.check` as the source of what it finds.
vi.mock("./tauriApi", () => ({
  installUpdate: (early: boolean, previous: string | null, onEvent: unknown) => coreMock.invoke("install_update", { early, previous, onEvent }),
  checkUpdate: (early: boolean) => updaterMock.check(early).then((r: { version: string; body?: string | null } | null) => (r ? { version: r.version, body: r.body ?? null } : null)) }));

const processMock = { relaunch: vi.fn() };
vi.mock("@tauri-apps/plugin-process", () => processMock);

// The install itself is Rust's `install_update`, driven over a Channel.
class FakeChannel {
  onmessage: (e: unknown) => void = () => {};
}
const coreMock = { Channel: FakeChannel, invoke: vi.fn() };
vi.mock("@tauri-apps/api/core", () => coreMock);
const gateMock = vi.hoisted(() => ({ confirmNothingUnsaved: vi.fn().mockResolvedValue(true) }));
vi.mock("./unsavedGate", () => gateMock);

let updates: typeof import("./updates");
let stores: typeof import("./stores");

type FakeUpdate = {
  version: string;
  currentVersion: string;
  body?: string;
  close: () => Promise<void>;
  downloadAndInstall: (onEvent: (e: unknown) => void) => Promise<void>;
};

function fakeUpdate(overrides: Partial<FakeUpdate> = {}): FakeUpdate {
  return {
    version: "9.9.9",
    currentVersion: "0.7.0",
    body: "Mock release notes.",
    close: vi.fn().mockResolvedValue(undefined),
    downloadAndInstall: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  updates = await import("./updates");
  stores = await import("./stores");
});

describe("going back to the previous version (§555)", () => {
  beforeEach(() => localStorage.clear());
  const before = () => get(stores.previousVersion);

  it("compares versions, a beta before its release", () => {
    for (const [a, b] of [["0.40.5", "0.41.0-1"], ["0.41.0-1", "0.41.0-2"], ["0.41.0-2", "0.41.0"], ["0.9.9", "0.10.0"]]) {
      expect(updates.isOlderVersion(a, b), `${a} < ${b}`).toBe(true);
      expect(updates.isOlderVersion(b, a), `${b} < ${a}`).toBe(false);
    }
    expect(updates.isOlderVersion("0.41.0", "0.41.0")).toBe(false);
    expect(updates.isOlderVersion("odd", "0.41.0")).toBe(false);
  });

  it("knows the version before this one, from the first start on", () => {
    updates.rememberVersion("0.41.0-1", "0.40.5");
    expect(before()).toBe("0.40.5");
    updates.rememberVersion("0.41.0-1", "0.41.0-1"); // the next start: the notice was seen meanwhile
    expect(before()).toBe("0.40.5");
    updates.rememberVersion("0.41.0", "0.41.0-1");
    expect(before()).toBe("0.41.0-1");
  });

  it("offers nothing on a fresh install, nor after going back", () => {
    updates.rememberVersion("0.41.0", null);
    expect(before()).toBeNull();
    updates.rememberVersion("0.42.0", null);
    updates.rememberVersion("0.41.0", null);
    expect(before()).toBeNull();
  });

  it("at the first start prefers the version that raised its window, and offers no old beta", () => {
    localStorage.setItem("chrononote.raisedAfterUpdate", "0.40.5");
    updates.rememberVersion("0.41.0", "0.39.0"); // the notice of 0.40.5 was never clicked
    expect(before()).toBe("0.40.5");
    localStorage.clear();
    updates.rememberVersion("0.41.0", "0.40.0-2");
    expect(before()).toBeNull();
  });

  it("after going back, the next update offers that version, not the one that was left", async () => {
    updates.rememberVersion("0.41.0", "0.40.5");
    await updates.goBackToPreviousVersion();
    updates.rememberVersion("0.41.1", "0.40.5"); // 0.40.5 itself keeps no track
    expect(before()).toBe("0.40.5");
  });

  it("a check that answers late does not hide the running install, and nothing installs beside it", async () => {
    stores.previousVersion.set("0.40.5");
    let answer!: (v: unknown) => void;
    updaterMock.check.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const check = updates.checkForUpdates();
    let finish!: () => void;
    coreMock.invoke.mockReturnValueOnce(new Promise<void>((r) => (finish = r)));
    const going = updates.goBackToPreviousVersion();
    answer(fakeUpdate());
    await check;
    expect(get(stores.updateStatus)).toBe("downloading");
    stores.updateAvailableVersion.set("9.9.9");
    await updates.downloadAndInstallUpdate();
    expect(coreMock.invoke).toHaveBeenCalledTimes(1);
    finish();
    await going;
    expect(gateMock.confirmNothingUnsaved).toHaveBeenCalledWith("goBack");
  });

  it("asks for exactly that version, and Try again does so once more", async () => {
    stores.previousVersion.set("0.40.5");
    stores.updateAvailableVersion.set("9.9.9");
    coreMock.invoke.mockRejectedValueOnce(new Error("no connection"));
    await updates.goBackToPreviousVersion();
    expect(get(stores.updateErrorDuring)).toBe("install");
    coreMock.invoke.mockResolvedValueOnce(undefined);
    await updates.retryInstall();
    expect(coreMock.invoke.mock.calls.map(([, args]) => args.previous)).toEqual(["0.40.5", "0.40.5"]);
  });

  it("does nothing while text is unsaved and the user stays", async () => {
    stores.previousVersion.set("0.40.5");
    gateMock.confirmNothingUnsaved.mockResolvedValueOnce(false);
    await updates.goBackToPreviousVersion();
    expect(coreMock.invoke).not.toHaveBeenCalled();
    expect(get(stores.updateStatus)).toBe("idle");
  });
});

describe("checkForUpdates", () => {
  it("no update available -> upToDate, clears any previous version/notes", async () => {
    updaterMock.check.mockResolvedValue(null);
    await updates.checkForUpdates();
    expect(get(stores.updateStatus)).toBe("upToDate");
    expect(get(stores.updateAvailableVersion)).toBeNull();
    expect(get(stores.updateReleaseNotes)).toBeNull();
  });

  it("an update available -> available, with its version and notes", async () => {
    updaterMock.check.mockResolvedValue(fakeUpdate());
    await updates.checkForUpdates();
    expect(get(stores.updateStatus)).toBe("available");
    expect(get(stores.updateAvailableVersion)).toBe("9.9.9");
    expect(get(stores.updateReleaseNotes)).toBe("Mock release notes.");
  });

  it("a failed check lands on 'error' with a message rather than throwing", async () => {
    updaterMock.check.mockRejectedValue(new Error("network down"));
    await expect(updates.checkForUpdates()).resolves.toBeUndefined();
    expect(get(stores.updateStatus)).toBe("error");
    expect(get(stores.updateErrorMessage)).toBe("network down");
  });
});

describe("checkForUpdatesOnLaunch (§update-check: the quiet boot-time check)", () => {
  it("sets updateStatus to available without surfacing a launch toast", async () => {
    updaterMock.check.mockResolvedValue(fakeUpdate());
    await updates.checkForUpdatesOnLaunch();
    expect(get(stores.updateStatus)).toBe("available");
    expect(get(stores.toastMessage)).toBe("");
  });

  it("stays silent when already up to date", async () => {
    updaterMock.check.mockResolvedValue(null);
    await updates.checkForUpdatesOnLaunch();
    expect(get(stores.toastMessage)).toBe("");
  });

  it("stays silent when the check fails — never interrupts startup", async () => {
    updaterMock.check.mockRejectedValue(new Error("offline"));
    await updates.checkForUpdatesOnLaunch();
    expect(get(stores.toastMessage)).toBe("");
    expect(get(stores.updateStatus)).toBe("error");
  });
});

describe("downloadAndInstallUpdate", () => {
  it("is a no-op without a pending update from an earlier check", async () => {
    await updates.downloadAndInstallUpdate();
    expect(get(stores.updateStatus)).toBe("idle");
  });

  async function withPendingUpdate() {
    updaterMock.check.mockResolvedValue(fakeUpdate());
    await updates.checkForUpdates();
  }

  it("tracks progress from the install command's events and lands on 'ready'", async () => {
    coreMock.invoke.mockImplementation(async (_cmd: string, args: { onEvent: FakeChannel }) => {
      args.onEvent.onmessage({ event: "started", data: { contentLength: 100 } });
      args.onEvent.onmessage({ event: "progress", data: { chunkLength: 60 } });
      args.onEvent.onmessage({ event: "progress", data: { chunkLength: 40 } });
      args.onEvent.onmessage({ event: "finished" });
      args.onEvent.onmessage({ event: "launching" });
    });
    await withPendingUpdate();
    await updates.downloadAndInstallUpdate();
    expect(coreMock.invoke).toHaveBeenCalledWith("install_update", expect.anything());
    expect(get(stores.updateStatus)).toBe("ready");
    expect(get(stores.updateDownloadProgress)).toEqual({ doneBytes: 100, totalBytes: 100 });
    expect(get(stores.updateInstalling)).toBe(false);
  });

  it("a failed install lands on 'error', marked as an install error, with the reason", async () => {
    coreMock.invoke.mockRejectedValue("couldn't start the installer: Access is denied. (os error 5)");
    await withPendingUpdate();
    await updates.downloadAndInstallUpdate();
    expect(get(stores.updateStatus)).toBe("error");
    expect(get(stores.updateErrorDuring)).toBe("install");
    expect(get(stores.updateErrorMessage)).toContain("Access is denied");
  });

  it("a Windows policy block (Smart App Control / WDAC, error 4551) is explained, with the raw reason kept", async () => {
    const raw = "couldn't start the installer: Dit bestand is geblokkeerd door een beleid voor toepassingsbeheer. (os error 4551)";
    coreMock.invoke.mockRejectedValue(raw);
    await withPendingUpdate();
    await updates.downloadAndInstallUpdate();
    expect(get(stores.updateStatus)).toBe("error");
    expect(get(stores.updateErrorDuring)).toBe("install");
    const message = get(stores.updateErrorMessage)!;
    expect(message).toMatch(/^Windows blocked the installer\./);
    expect(message).toContain("Smart App Control");
    expect(message).toContain("(os error 4551)"); // the raw reason is still there, after the explanation
  });

  it("isBlockedByPolicy: exactly the policy-block codes, nothing that merely starts with the same digits", () => {
    expect(updates.isBlockedByPolicy("x (os error 4551)")).toBe(true);
    expect(updates.isBlockedByPolicy("x (os error 1260)")).toBe(true);
    expect(updates.isBlockedByPolicy("Access is denied. (os error 5)")).toBe(false);
    expect(updates.isBlockedByPolicy("(os error 45510)")).toBe(false);
    expect(updates.isBlockedByPolicy("")).toBe(false);
  });

  it("a new check clears the install-error marker", async () => {
    coreMock.invoke.mockRejectedValue("nope");
    await withPendingUpdate();
    await updates.downloadAndInstallUpdate();
    expect(get(stores.updateErrorDuring)).toBe("install");
    updaterMock.check.mockResolvedValue(null);
    await updates.checkForUpdates();
    expect(get(stores.updateErrorDuring)).toBe("check");
  });

  it("gives up if the installer is launched but the app is still here a minute later", async () => {
    vi.useFakeTimers();
    try {
      coreMock.invoke.mockImplementation(
        (_cmd: string, args: { onEvent: FakeChannel }) =>
          new Promise<void>(() => {
            args.onEvent.onmessage({ event: "launching" }); // ...and then nothing, ever
          }),
      );
      await withPendingUpdate();
      const run = updates.downloadAndInstallUpdate();
      await vi.advanceTimersByTimeAsync(60_000);
      await run;
      expect(get(stores.updateStatus)).toBe("error");
      expect(get(stores.updateErrorDuring)).toBe("install");
      expect(get(stores.updateErrorMessage)).toMatch(/didn't start within a minute/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("restartToFinishUpdate", () => {
  it("calls the process plugin's relaunch", async () => {
    processMock.relaunch.mockResolvedValue(undefined);
    await updates.restartToFinishUpdate();
    expect(processMock.relaunch).toHaveBeenCalledTimes(1);
  });
});

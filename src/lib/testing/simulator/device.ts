/** §553: one simulated device: its storage, which stays, and the app on it, which can be closed, killed and started. */
// @ts-expect-error the app has no Node types; this file only runs in Node
import { createHash } from "node:crypto";
import type { MockBackend } from "../mockBackend";
import { memoryDb, type MemoryDb } from "../memoryIdb";
import type { Prng } from "../prng";
import type { NoteTab } from "../../types";
import type { SimApp } from "./app";
import type { Owner, SimClock, Timers } from "./clock";
import { FOLDER_ID, graphFetch, type Network, type SimDrive } from "./drive";
import { FolderSync } from "./folderSync";
import { marksIn } from "./ledger";

/** Starts the bundled app with these as its global names. */
export type AppLoader = (globals: Record<string, unknown>) => SimApp;

export interface World {
  clock: SimClock;
  drive: SimDrive;
  rng: Prng;
  load: AppLoader;
  log: (line: string) => void;
  /** The note has two versions: a save or deletion was refused for it, or a save was never heard of. */
  refused: (note: string) => void;
  /** The app closed its own window. */
  closed: (device: string) => void;
}

type FakeGlobal = EventTarget & Record<string, unknown>;

const NOTES_DIR = "/notes";
/** Reading these again and again tells nothing about a failure. */
const SAFE_WRITES = new Set(["append_log", "peek_log", "write_unsaved_notes"]);
const DISK_WRITES = /^(write_|delete_|save_|restore_|update_|trash_)/;

const nothing = () => {};

function fakeElement() {
  return {
    dataset: {},
    classList: { toggle: nothing, add: nothing, remove: nothing, contains: () => false },
    style: { setProperty: nothing, removeProperty: nothing },
    setAttribute: nothing,
    removeAttribute: nothing,
  };
}

function storage(items = new Map<string, string>(), keeps = true) {
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void (keeps && items.set(k, String(v))),
    removeItem: (k: string) => void items.delete(k),
  };
}

export class Device {
  readonly network: Network = { online: true, failBefore: 0, loseAnswer: 0, maxLatencyMs: 300, sent: new Map() };
  /** Share of the writes to this device's own storage that go wrong. */
  diskTrouble = 0;
  /** How far this device's clock is off. */
  clockError = 0;
  app: SimApp | null = null;
  /** The app is shown and has the focus. */
  inFront = false;

  private owner: Owner = { alive: false };
  private window: FakeGlobal | null = null;
  private document: FakeGlobal | null = null;
  private desktop: MockBackend | null = null;
  private readonly web: MemoryDb["stores"] | null;
  private readonly local = new Map<string, string>();
  private folderSync: FolderSync | null = null;
  /** Web: notes deleted here that a sync has not dealt with yet, with the OneDrive version this device knew. */
  private readonly deletedHere = new Map<string, number>();
  /** Desktop: notes whose file holds a save the app has not heard of: the disk reported it as failed, or the answer is
   * still on its way. */
  private readonly storedUnheard = new Set<string>();

  constructor(
    private world: World,
    readonly name: string,
    readonly kind: "desktop" | "web",
  ) {
    this.web = kind === "web" ? memoryDb().stores : null;
    if (this.web) {
      const never = Number.MAX_SAFE_INTEGER;
      const account = { email: "user@example.com", displayName: "User" };
      const folder = { folderId: FOLDER_ID, folderPath: "/Notes" };
      this.web.meta.set("onedrive_auth", { accessToken: "token", refreshToken: "refresh", expiresAt: never, account });
      this.web.meta.set("onedrive_folder", folder);
      this.web.meta.set("onedrive_last_folder", folder);
      this.web.meta.set("active_workspace", "onedrive");
    }
  }

  // --- starting and stopping ---

  private now(): number {
    return this.world.clock.now + this.clockError;
  }

  private globals(timers: Timers): Record<string, unknown> {
    const { rng } = this.world;
    const now = () => this.now();
    const started = this.world.clock.now;
    const SimDate = class extends Date {
      constructor(...args: [] | [number]) {
        if (args.length === 0) super(now());
        else super(...args);
      }
      static now() {
        return now();
      }
    };
    const document = Object.assign(new EventTarget(), {
      documentElement: fakeElement(),
      body: fakeElement(),
      visibilityState: "visible",
      title: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    });
    const math = Object.create(Math, { random: { value: () => rng.next() } });
    const held = new Set<string>();
    const navigator = {
      onLine: true,
      language: "en",
      languages: ["en"],
      userAgent: "simulator",
      locks: {
        request: async (name: string, _options: unknown, work: (lock: object | null) => Promise<unknown>) => {
          if (held.has(name)) return work(null);
          held.add(name);
          try {
            return await work({ name });
          } finally {
            held.delete(name);
          }
        },
      },
    };
    const location = { origin: "https://app.example", pathname: "/", search: "", hash: "", href: "https://app.example/" };
    const indexedDB = {
      open: () => {
        const req: { result?: IDBDatabase; onsuccess?: () => void } = {};
        const { db } = memoryDb({
          stores: this.web ?? undefined,
          later: (fn) => void timers.setTimeout(fn, 0),
          failWrite: () => (rng.chance(this.diskTrouble) ? new Error("QuotaExceededError") : undefined),
        });
        timers.setTimeout(() => {
          req.result = db;
          req.onsuccess?.();
        });
        return req;
      },
    };
    const names = {
      ...timers,
      requestAnimationFrame: (fn: (t: number) => void) => timers.setTimeout(() => fn(now()), 16),
      cancelAnimationFrame: timers.clearTimeout,
      performance: { now: () => this.world.clock.now - started, mark: nothing, measure: nothing },
      Date: SimDate,
      Math: math,
      crypto: {
        subtle: {
          digest: (_: string, data: Uint8Array) => {
            const hash = createHash("sha256").update(data).digest();
            return Promise.resolve(new Uint8Array(hash).buffer);
          },
        },
        randomUUID: () => `id-${Math.floor(rng.next() * 1e12)}`,
      },
      fetch: graphFetch(this.world.drive, this.network, timers, rng, () => this.diskTrouble > 0),
      localStorage: storage(this.local),
      sessionStorage: storage(new Map(), false),
      indexedDB,
      document,
      navigator,
      location,
      history: { replaceState: nothing, pushState: nothing, state: null },
      matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing }),
      console: { log: nothing, info: nothing, debug: nothing, warn: nothing, error: nothing },
    };
    const window = Object.assign(new EventTarget(), names) as unknown as FakeGlobal;
    this.window = window;
    this.document = document as unknown as FakeGlobal;
    return { ...names, window, globalThis: window, self: window };
  }

  /** Starts the app. Resolves to false when it could not start (today's note could not be read). */
  async start(): Promise<boolean> {
    const { clock, load } = this.world;
    this.owner = { alive: true };
    const timers = clock.timersFor(this.owner);
    const app = load(this.globals(timers));
    this.app = app;
    if (this.kind === "web") {
      app.stores.backendKind.set("web");
      app.installWebBackend("0.0.0");
    } else {
      const before = this.desktop;
      const backend = app.installMockTauri({ notesDir: NOTES_DIR, autoCheckUpdates: false, onboardingCompleted: true });
      if (before) {
        backend.dirs = before.dirs;
        backend.trash = before.trash;
        backend.scratchpadDrafts = before.scratchpadDrafts;
      }
      this.desktop = backend;
      if (!this.folderSync) this.connectFolder();
    }
    this.slowDownCalls(timers);
    let outcome: "ready" | "failed" | null = null;
    app.initApp().then(
      () => (outcome = "ready"),
      () => (outcome = "failed"),
    );
    this.inFront = true;
    for (let i = 0; i < 60 && outcome === null; i++) await clock.run(500);
    if (outcome === "ready") return true;
    this.stop();
    return false;
  }

  private connectFolder(): void {
    const { clock, drive, rng } = this.world;
    const files = this.desktop!.dir().notes;
    const timers = clock.timersFor({ alive: true });
    this.folderSync = new FolderSync(files, drive, this.network, timers, rng, this.name.toUpperCase(), this.world.log);
  }

  /** Every call to the backend takes a moment, and may go wrong while the disk has trouble. */
  private slowDownCalls(timers: Timers): void {
    const { rng } = this.world;
    const internals = this.window!.__TAURI_INTERNALS__ as { invoke: (cmd: string, args: unknown) => Promise<unknown> };
    const invoke = internals.invoke;
    const wait = (ms: number) => new Promise<void>((r) => timers.setTimeout(() => r(), ms));
    internals.invoke = async (cmd, args) => {
      if (cmd === "plugin:window|destroy") {
        this.stop();
        this.world.closed(this.name); // nobody types in a window in its last tenth of a second
        return new Promise(nothing);
      }
      // localStorage: done before the browser can stop the page.
      if (this.kind === "web" && cmd === "write_unsaved_notes") return invoke(cmd, args);
      await wait(rng.int(0, this.diskTrouble > 0 ? 400 : 15));
      const canFail = this.kind === "desktop" && this.diskTrouble > 0 && DISK_WRITES.test(cmd) && !SAFE_WRITES.has(cmd);
      const { filename, content } = args as { filename?: string; content?: string };
      try {
        if (canFail && rng.chance(this.diskTrouble)) {
          if (rng.chance(0.3)) {
            await invoke(cmd, args); // stored, but reported as failed; or refused, for a changed file
            if (cmd === "write_note") this.storedUnheard.add(filename!);
          }
          throw new Error("The process cannot access the file because it is being used by another process. (os error 32)");
        }
        const result = await invoke(cmd, args);
        if (this.web) this.noteDeletions(cmd, filename, result);
        else if (cmd === "write_note") this.storedUnheard.add(filename!);
        if (cmd === "write_note") this.world.log(`  ${this.name} stores ${filename}: ${marksIn(content!).join(" ")}`);
        else if (cmd === "onedrive_sync_now") this.world.log(`  ${this.name} sync: ${JSON.stringify(result)}`);
        else if (/^(write_conflict|delete_)/.test(cmd)) this.world.log(`  ${this.name} ${cmd} ${JSON.stringify(args)}`);
        await wait(rng.int(0, 5));
        // The app looks what the file holds after a failed save, so reading tells it too.
        if (cmd === "write_note" || cmd === "read_note") this.storedUnheard.delete(filename!);
        return result;
      } catch (e) {
        this.world.log(`  ${this.name} ${cmd} ${filename ?? ""} refused: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
        if (filename && String(e).includes("conflict: note changed")) this.world.refused(filename);
        throw e;
      }
    };
  }

  /** A sync brings a note back that was deleted here: right when its text in OneDrive is newer than what this device knew
   * (the changed text wins), not when only its version tag is (§563). */
  private noteDeletions(cmd: string, filename: string | undefined, result: unknown): void {
    if (cmd === "delete_note" && filename) {
      const cache = this.web!.meta.get("onedrive_cache") as { files: Record<string, { etag: string }> } | undefined;
      const seq = /,(\d+)"$/.exec(cache?.files[filename]?.etag ?? "")?.[1];
      if (seq) this.deletedHere.set(filename, Number(seq));
    } else if (cmd === "write_note" && filename) this.deletedHere.delete(filename);
    else if (cmd === "onedrive_sync_now") {
      for (const name of (result as { changedFiles?: string[] }).changedFiles ?? []) {
        const known = this.deletedHere.get(name);
        const item = this.world.drive.byName(name);
        if (known !== undefined && item && item.storedAt > known) this.world.drive.deletedAndChanged(name);
        this.deletedHere.delete(name);
      }
    }
  }

  startDiskTrouble(share: number): void {
    this.diskTrouble = share;
    // What was sent just before may still have to be stored, and now can't be (§569).
    if (share > 0) this.forgetSent();
  }

  private forgetSent(): void {
    for (const note of this.network.sent.keys()) this.world.drive.answerLost(note);
  }

  /** Stopped at once: no timer, answer or callback of this app runs any more. */
  stop(): void {
    this.forgetSent();
    this.network.sent.clear();
    // Its text is still in the recovery file as not saved. When another device removes a line of it meanwhile, the file
    // is as it was before that save, and the next start puts the line back: rather one too many than one too few (§574).
    for (const note of this.storedUnheard) this.world.refused(note);
    this.storedUnheard.clear();
    this.owner.alive = false;
    this.app = null;
    this.inFront = false;
  }

  // --- what the window tells the app ---

  setInFront(inFront: boolean): void {
    this.inFront = inFront;
    this.document!.visibilityState = inFront ? "visible" : "hidden";
    this.document!.dispatchEvent(new Event("visibilitychange"));
    if (this.kind === "desktop") this.desktop!.emitEvent(inFront ? "tauri://focus" : "tauri://blur");
    if (inFront) this.window!.dispatchEvent(new Event("focus"));
  }

  setOnline(online: boolean): void {
    this.network.online = online;
    if (online) this.window?.dispatchEvent(new Event("online"));
  }

  /** The close button of the desktop app. */
  askToClose(): void {
    this.desktop!.emitEvent("tauri://close-requested");
  }

  // --- what it shows and stores ---

  read<T>(store: { subscribe: (run: (value: T) => void) => () => void }): T {
    return this.app!.get(store);
  }

  tabs(): NoteTab[] {
    return this.read(this.app!.stores.tabs).filter((t) => !t.isScratchpad);
  }

  activeTab(): NoteTab | undefined {
    const id = this.read(this.app!.stores.activeTabId);
    return this.tabs().find((t) => t.id === id);
  }

  /** The note files on this device. */
  notes(): Map<string, string> {
    if (this.web) return new Map([...this.web.notes_cloud].map(([name, note]) => [name, note.content as string]));
    return this.desktop ? this.desktop.dir().notes : new Map();
  }

  /** The conflict copies as the app lists and opens them. */
  async copies(): Promise<{ note: string; text: string }[]> {
    const api = this.app!.api;
    const list = await api.listConflictCopies();
    return Promise.all(list.map(async (c) => ({ note: c.filename, text: await api.readConflictCopy(c.name) })));
  }

  trash(): { note: string; text: string }[] {
    if (this.web) {
      const trash = (this.web.meta.get("trash") ?? []) as { filename: string; content: string }[];
      return trash.map((t) => ({ note: t.filename, text: t.content }));
    }
    return (this.desktop?.trash ?? []).map((t) => ({ note: t.originalFilename, text: t.content }));
  }

  /** Earlier versions: a line that is only here is lost for a user who does not know to look. */
  versions(): string[] {
    if (this.web) {
      return [...this.web.meta].filter(([k]) => k.startsWith("versions:")).flatMap(([, v]) => (v as { content: string }[]).map((x) => x.content));
    }
    return this.desktop ? [...this.desktop.dir().versions.values()].flat().map((v) => v.content) : [];
  }

  isFolderSettled(): boolean {
    return this.folderSync?.isSettled() ?? true;
  }
}

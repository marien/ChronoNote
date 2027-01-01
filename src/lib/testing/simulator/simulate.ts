/** §553: one simulated day: a random set of devices, a random person using them, and everything that can go wrong in
 * between. The number of the day decides all of it, so the same number always gives the same day. */
import { isValidNoteFilename } from "../../noteFilename";
import { Prng } from "../prng";
import type { SimApp } from "./app";
import { SimClock } from "./clock";
import { Device, type AppLoader, type World } from "./device";
import { SimDrive } from "./drive";
import { Ledger, marksIn } from "./ledger";

export interface DayResult {
  problems: string[];
  log: string[];
}

const APP_GLOBALS = [
  "window", "globalThis", "self", "document", "navigator", "location", "history", "matchMedia", "console",
  "localStorage", "sessionStorage", "indexedDB", "fetch", "crypto", "performance", "Date", "Math",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame",
];

/** Turns the bundled app into something that starts it once per call, each time with its own globals. */
export function appLoader(code: string): AppLoader {
  const make = new Function(...APP_GLOBALS, `${code}\nreturn ChronoNoteSim.app;`);
  return (globals) => make(...APP_GLOBALS.map((name) => globals[name])) as SimApp;
}

const START = Date.parse("2026-12-22T09:00:00Z");
const DAYS = ["2026-12-21", "2026-12-22", "2026-12-23"];
const WORDS = ["call the plumber", "budget", "ask @anna", "agenda", "> report", "v done", "# minutes", "(garden) seeds"];
/** Typing reaches the disk within about five seconds, or the recovery file when the disk refuses it (§548, §549). */
const SAVED_WITHIN_MS = 8000;

class Day {
  readonly log: string[] = [];
  readonly problems: string[] = [];
  private readonly rng: Prng;
  private readonly clock = new SimClock(START);
  private readonly ledger = new Ledger();
  private readonly drive = new SimDrive((s) => this.note(s), (note) => this.lostAnswer(note), (note) => this.ledger.hadTwoVersions.add(note));
  private readonly devices: Device[] = [];
  private readonly world: World;

  constructor(day: number, load: AppLoader) {
    this.rng = new Prng(day);
    this.world = { clock: this.clock, drive: this.drive, rng: this.rng, load, log: (s) => this.note(s), refused: (note) => this.ledger.hadTwoVersions.add(note), closed: (name) => this.ledger.killed(name, this.clock.awake - 100) };
  }

  private note(text: string): void {
    this.log.push(`${new Date(this.clock.now).toISOString().slice(5, 23)} ${text}`);
  }

  async run(): Promise<void> {
    const { rng, drive, ledger } = this;
    for (const day of DAYS) {
      const lines = Array.from({ length: rng.int(0, 5) }, () => `${rng.pick(WORDS)} ${ledger.newLine()}`);
      if (lines.length > 0) drive.put(`${day}.txt`, `${lines.join("\n")}\n`, null);
    }
    const kinds = rng.pick([["web"], ["desktop"], ["desktop", "web"], ["desktop", "web"], ["desktop", "desktop"], ["web", "web"], ["desktop", "desktop", "web"]] as const);
    kinds.forEach((kind, i) => this.devices.push(new Device(this.world, `${kind}${i + 1}`, kind)));
    for (const d of this.devices) {
      d.network.maxLatencyMs = rng.pick([50, 300, 3000]);
      await this.start(d);
    }
    await this.clock.run(15_000);

    for (let i = rng.int(20, 80); i > 0; i--) {
      await this.step(rng.pick(this.devices));
      await this.clock.run(this.pause());
    }
    await this.settle();
    await this.check();
  }

  private lostAnswer(note: string): void {
    // From when that text can have been typed: an upload follows within seconds, a slow one within a minute.
    if (!this.ledger.answerLost.has(note)) this.ledger.answerLost.set(note, this.clock.awake - 60_000);
  }

  private pause(): number {
    const r = this.rng.next();
    if (r < 0.35) return this.rng.int(20, 500);
    if (r < 0.75) return this.rng.int(500, 5000);
    if (r < 0.97) return this.rng.int(5000, 60_000);
    return this.rng.int(60_000, 600_000);
  }

  private async start(d: Device): Promise<void> {
    const ok = await d.start();
    this.note(`${d.name}: app ${ok ? "started" : "could not start"}`);
  }

  private stop(d: Device, how: string, unsavedMs: number): void {
    d.stop();
    this.ledger.killed(d.name, this.clock.awake - unsavedMs);
    this.note(`${d.name}: ${how}`);
  }

  // --- what happens ---

  private async step(d: Device): Promise<void> {
    const { rng } = this;
    if (rng.chance(0.12)) return this.mishap(d);
    if (!d.app) return rng.chance(0.6) ? this.start(d) : undefined;
    if (!d.inFront) {
      if (rng.chance(0.7)) {
        this.note(`${d.name}: comes to the front`);
        d.setInFront(true);
      }
      return;
    }
    if (d.read(d.app.stores.modal) !== "none") return this.answer(d);
    if (d.read(d.app.stores.syncConflicts).length > 0 && rng.chance(0.4)) {
      this.note(`${d.name}: opens the sync conflicts`);
      return void d.app.openSyncConflicts();
    }
    if (d.read(d.app.stores.heldRemovals).length > 0 && rng.chance(0.4)) {
      const remove = rng.chance(0.5);
      this.note(`${d.name}: notes gone from OneDrive: ${remove ? "to the trash" : "put back"}`);
      return void d.app.resolveHeldRemovals(d.read(d.app.stores.heldRemovals), remove);
    }
    const r = rng.next();
    if (r < 0.62) return this.type(d);
    if (r < 0.78) return this.changeTab(d);
    if (r < 0.84) return this.addElsewhere(d);
    if (r < 0.88) {
      this.note(`${d.name}: sync now`);
      return void d.app.syncOneDriveNow();
    }
    if (r < 0.95) {
      this.note(`${d.name}: goes to the background`);
      return d.setInFront(false);
    }
    return this.close(d);
  }

  private mishap(d: Device): void {
    const { rng } = this;
    const r = rng.next();
    if (r < 0.2) {
      if (d.app) this.stop(d, "KILLED", SAVED_WITHIN_MS);
    } else if (r < 0.4) {
      d.setOnline(!d.network.online);
      this.note(`${d.name}: ${d.network.online ? "online" : "offline"}`);
    } else if (r < 0.6) {
      d.network.failBefore = rng.pick([0, 0, 0.1, 0.4]);
      d.network.loseAnswer = rng.pick([0, 0, 0.1, 0.4]);
      this.note(`${d.name}: network fails ${d.network.failBefore}, loses answers ${d.network.loseAnswer}`);
    } else if (r < 0.75) {
      d.startDiskTrouble(rng.pick([0, 0, 0.3, 1]));
      this.note(`${d.name}: disk trouble ${d.diskTrouble}`);
    } else if (r < 0.83) {
      d.clockError = rng.pick([0, -3_600_000, 3_600_000, -86_400_000, 90_000]);
      this.note(`${d.name}: clock off by ${d.clockError / 1000} s`);
    } else if (r < 0.9) {
      const hours = rng.pick([1, 8, 24]);
      this.note(`all devices sleep ${hours} h`);
      this.clock.sleep(hours * 3_600_000);
    } else if (r < 0.95) {
      this.note("OneDrive expires the old change links");
      this.drive.expireLinks();
    } else {
      const day = rng.pick(DAYS);
      this.note(`OneDrive gives ${day} a new version tag`);
      this.drive.touch(`${day}.txt`);
    }
  }

  // --- what the user does ---

  private type(d: Device): void {
    const { rng, ledger } = this;
    const tab = d.activeTab();
    if (!tab) return this.changeTab(d);
    const lines = tab.content.split("\n");
    const marked = lines.flatMap((line, i) => (marksIn(line).length === 1 ? [i] : []));
    const removed: string[] = [];
    const added: string[] = [];
    let what: string;
    const r = rng.next();
    if (marked.length > 0 && r < 0.25) {
      const i = rng.pick(marked);
      const old = marksIn(lines[i])[0];
      const next = ledger.nextVersion(old);
      lines[i] = lines[i].replace(old, next);
      removed.push(old);
      added.push(next);
      what = `changes ${old} to ${next}`;
    } else if (marked.length > 0 && r < 0.35) {
      const i = rng.pick(marked);
      removed.push(marksIn(lines[i])[0]);
      lines.splice(i, 1);
      what = `deletes ${removed[0]}`;
    } else if (marked.length > 0 && r < 0.38) {
      removed.push(...marksIn(tab.content));
      lines.splice(0);
      what = "clears the note";
    } else {
      const mark = ledger.newLine();
      // Now and then with an empty line above it (§565): those are what makes a merge hard.
      const spaced = rng.chance(0.15);
      lines.splice(rng.int(0, lines.length), 0, ...(spaced ? [""] : []), `${rng.pick(WORDS)} ${mark}`);
      added.push(mark);
      what = `types ${mark}${spaced ? " under an empty line" : ""}`;
    }
    ledger.changed(d.name, this.clock.awake, removed, added);
    this.note(`${d.name}: ${what} in ${tab.filename.slice(0, 10)}`);
    d.app!.updateActiveTabContent(lines.join("\n"));
  }

  private changeTab(d: Device): void {
    const { rng } = this;
    const app = d.app!;
    const tab = d.activeTab();
    if (tab && rng.chance(0.3)) {
      this.note(`${d.name}: closes tab ${tab.filename.slice(0, 10)}`);
      app.closeTab(tab.id);
      return;
    }
    const day = rng.pick(DAYS);
    this.note(`${d.name}: opens ${day}`);
    app.openOrCreateDatedFile(day).catch(() => this.note(`${d.name}: ${day} could not be opened`));
  }

  /** A line put in a note that isn't open, as moving an action to another day does. */
  private addElsewhere(d: Device): void {
    const open = new Set(d.tabs().map((t) => t.filename));
    const day = DAYS.find((x) => !open.has(`${x}.txt`));
    if (!day) return;
    const mark = this.ledger.newLine();
    this.ledger.unsure(mark);
    this.note(`${d.name}: puts ${mark} in ${day}, which is not open`);
    d.app!
      .updateNoteOnDisk(`${day}.txt`, (now) => `${now && !now.endsWith("\n") ? `${now}\n` : now}${mark}\n`)
      .then(
        () => this.ledger.sure(mark),
        () => this.note(`${d.name}: ${mark} was refused`),
      );
  }

  private close(d: Device): void {
    this.note(`${d.name}: closes the app`);
    if (d.kind === "desktop") return d.askToClose();
    d.setInFront(false);
    // A browser gives a page that is going away no time: nothing that needs a timer or an answer still happens.
    this.stop(d, "page closed", 0);
  }

  /** A question of the app is on screen. */
  private answer(d: Device): void {
    const { rng, ledger } = this;
    const app = d.app!;
    const modal = d.read(app.stores.modal);
    if (modal === "conflict") {
      const info = d.read(app.stores.conflictInfo);
      const mine = d.tabs().find((t) => t.id === info?.tabId)?.content;
      if (!info || mine === undefined) return app.stores.modal.set("none");
      ledger.hadTwoVersions.add(info.filename);
      const choice = rng.pick(["disk", "mine", "copy"]);
      this.note(`${d.name}: conflict in ${info.filename.slice(0, 10)}: ${choice}`);
      if (choice === "copy") return void app.resolveConflictSaveCopy();
      if (choice === "disk") {
        ledger.chose(mine, info.diskContent);
        return void app.resolveConflictKeepDisk();
      }
      const takeBack = ledger.chose(info.diskContent, mine);
      return void app.resolveConflictKeepMine().then((applied) => {
        if (!applied && d.notes().get(info.filename) !== mine) takeBack(); // or stored, but reported as failed
      });
    }
    if (modal === "syncConflicts") {
      const conflict = d.read(app.stores.syncConflicts)[0];
      if (!conflict) return app.stores.modal.set("none");
      const { name, local, remote } = conflict;
      ledger.hadTwoVersions.add(name);
      const choice = rng.pick(["mine", "theirs", "both"] as const);
      this.note(`${d.name}: sync conflict in ${name.slice(0, 10)}: ${choice}`);
      let takeBack = () => {};
      if (choice === "mine") takeBack = ledger.chose(remote, local);
      else if (choice === "theirs") takeBack = ledger.chose(local, remote);
      else ledger.joined.add(name);
      return void app.resolveSyncConflict(name, choice).then((applied) => applied || takeBack());
    }
    if (modal === "unsavedNotes") {
      const choice = rng.pick(["retry", "stay", "leave"]);
      this.note(`${d.name}: unsaved notes: ${choice}`);
      if (choice === "retry") return void app.retryUnsaved();
      if (choice === "stay") return app.stayWithUnsaved();
      return app.leaveUnsaved();
    }
    this.note(`${d.name}: closes ${modal}`);
    app.stores.modal.set("none");
  }

  // --- the end of the day ---

  /** Everything works again: does it all come together? App calls are never awaited here: they need the clock to run. */
  private async settle(): Promise<void> {
    this.note("--- everything works again ---");
    for (const d of this.devices) {
      d.diskTrouble = 0;
      Object.assign(d.network, { failBefore: 0, loseAnswer: 0, maxLatencyMs: 50 });
      d.setOnline(true);
    }
    let quiet = 0;
    for (let round = 0; round < 60; round++) {
      for (const d of this.devices) {
        if (!d.app) await this.start(d);
        if (!d.app) continue;
        d.setInFront(true);
        if (d.read(d.app.stores.modal) !== "none") this.answer(d);
        else if (d.read(d.app.stores.syncConflicts).length > 0) void d.app.openSyncConflicts();
        else if (d.read(d.app.stores.heldRemovals).length > 0) void d.app.resolveHeldRemovals(d.read(d.app.stores.heldRemovals), false);
        else if (round % 4 === 1) {
          // Look at every open note: a tab in the background only notices a changed file when it is opened.
          for (const t of d.tabs()) {
            d.app.switchTab(t.id);
            await this.clock.run(500);
            if (d.read(d.app.stores.modal) !== "none") break;
          }
        }
      }
      await this.clock.run(20_000);
      quiet = this.differences().length === 0 ? quiet + 1 : 0;
      if (quiet === 6) return;
    }
    this.problems.push(`not the same everywhere: ${this.differences().join(", ")}`);
    for (const d of this.devices) {
      for (const [name, text] of d.notes()) this.log.push(`${name} on ${d.name}: ${JSON.stringify(text)}`);
      if (d.app) for (const t of d.tabs()) this.log.push(`${t.filename} open on ${d.name}: ${JSON.stringify(t.content)}`);
    }
  }

  private differences(): string[] {
    const files = this.drive.files().filter((f) => isValidNoteFilename(f.name));
    const text = new Map(files.map((f) => [f.name, f.content]));
    const out: string[] = [];
    for (const d of this.devices) {
      if (!d.app) {
        out.push(`${d.name} does not start`);
        continue;
      }
      const modal = d.read(d.app.stores.modal);
      if (modal !== "none") out.push(`${d.name} shows ${modal}`);
      if (d.app.hasUnsavedNotes()) out.push(`${d.name} has unsaved notes`);
      if (!d.isFolderSettled()) out.push(`the folder of ${d.name}`);
      const here = d.notes();
      for (const name of new Set([...text.keys(), ...here.keys()])) {
        if (!isValidNoteFilename(name)) continue;
        // An empty note that never had text stays on its own device.
        if ((here.get(name) ?? "") !== (text.get(name) ?? "")) out.push(`${name} on ${d.name}`);
      }
      // The open text of a note that was deleted elsewhere stays on screen on purpose.
      for (const t of d.tabs()) if (here.has(t.filename) && t.content !== here.get(t.filename)) out.push(`the open ${t.filename} on ${d.name}`);
    }
    return out;
  }

  private async check(): Promise<void> {
    const { ledger, problems } = this;
    const notes = this.drive.files().filter((f) => isValidNoteFilename(f.name));
    const others = this.drive.files().filter((f) => !isValidNoteFilename(f.name));
    // A note in the trash is no second version: clearing and closing one puts it there. A conflict copy is.
    const aside = this.devices.flatMap((d) => d.trash());
    for (const d of this.devices) {
      if (!d.app) continue;
      let copies: typeof aside | null = null;
      void d.copies().then((c) => (copies = c));
      for (let i = 0; i < 20 && !copies; i++) await this.clock.run(1000);
      for (const c of (copies ?? []) as typeof aside) ledger.hadTwoVersions.add(c.note);
      if (copies) aside.push(...(copies as typeof aside));
      else problems.push(`the conflict copies of ${d.name} can't be opened`);
    }
    for (const f of others) ledger.hadTwoVersions.add(`${f.name.slice(0, 10)}.txt`);

    const visible = [...notes.map((f) => f.content), ...aside.map((a) => a.text), ...this.devices.flatMap((d) => [...d.notes()].filter(([n]) => isValidNoteFilename(n)).map(([, t]) => t))];
    const missing = ledger.missingFrom(visible);
    const inOthers = new Set(others.flatMap((f) => marksIn(f.content)));
    const inVersions = new Set(this.devices.flatMap((d) => d.versions().flatMap(marksIn)));
    for (const m of missing) {
      if (inOthers.has(m)) problems.push(`${m} is only in a file the app does not show`);
      else problems.push(`${m} is LOST${inVersions.has(m) ? " (only in an earlier version)" : ""}`);
    }
    for (const f of notes) {
      for (const m of ledger.doubledIn(f.name, f.content)) problems.push(`${m} is twice in ${f.name}`);
      for (const m of ledger.returnedIn(f.name, f.content)) problems.push(`${m} came back in ${f.name}`);
    }
    for (const f of notes) this.log.push(`${f.name} in the end:\n${f.content}`);
  }
}

export async function simulate(day: number, load: AppLoader): Promise<DayResult> {
  const run = new Day(day, load);
  try {
    await run.run();
  } catch (e) {
    run.problems.push(`stopped by an error: ${e instanceof Error ? (e.stack ?? e.message) : JSON.stringify(e)}`);
  }
  return { problems: run.problems, log: run.log };
}

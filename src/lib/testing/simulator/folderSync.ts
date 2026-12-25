/** §553: the OneDrive program on a computer, which keeps the notes folder of the desktop app equal to OneDrive. Like the
 * real one it knows nothing about lines: when a file changed on both sides, OneDrive's version keeps the name and the
 * one from this computer goes next to it, with the computer's name added. */
import type { Prng } from "../prng";
import type { Timers } from "./clock";
import type { Network, SimDrive } from "./drive";
import { marksIn } from "./ledger";

const isSynced = (name: string) => !name.startsWith(".");

export class FolderSync {
  /** What both sides had after the last sync. */
  private known = new Map<string, { id: string; etag: string; content: string }>();
  private busy = false;

  constructor(
    private files: Map<string, string>,
    private drive: SimDrive,
    private network: Network,
    private timers: Timers,
    private rng: Prng,
    private computer: string,
    private log: (line: string) => void,
  ) {
    timers.setInterval(() => void this.sync(), 7000);
  }

  private wait(): Promise<void> {
    return new Promise((r) => this.timers.setTimeout(() => r(), this.rng.int(1, this.network.maxLatencyMs)));
  }

  isSettled(): boolean {
    const there = this.drive.files().filter((f) => isSynced(f.name));
    const here = [...this.files].filter(([n]) => isSynced(n));
    return here.length === there.length && there.every((f) => this.files.get(f.name) === f.content);
  }

  async sync(): Promise<void> {
    if (this.busy || !this.network.online) return;
    this.busy = true;
    try {
      const names = new Set([...this.files.keys(), ...this.known.keys(), ...this.drive.files().map((f) => f.name)]);
      for (const name of [...names].sort()) {
        if (!isSynced(name) || !this.network.online) continue;
        if (this.rng.chance(this.network.failBefore)) continue;
        await this.syncFile(name);
      }
    } finally {
      this.busy = false;
    }
  }

  private async syncFile(name: string): Promise<void> {
    const known = this.known.get(name);
    const remote = this.drive.byName(name);
    const local = this.files.get(name);
    const localChanged = local !== known?.content;
    const remoteChanged = remote?.etag !== known?.etag;
    if (!localChanged && !remoteChanged) return;

    if (remote && local === remote.content) {
      this.known.set(name, { id: remote.id, etag: remote.etag, content: local });
      return;
    }
    // Deleted here, and there only the version tag is new: OneDrive tells that apart from a new text (its cTag), so the
    // deletion goes through (§563).
    if (local === undefined && known && remote && remoteChanged && remote.id === known.id && remote.content === known.content) {
      this.known.set(name, { ...known, etag: remote.etag });
      return this.syncFile(name);
    }
    if (!remoteChanged || (!remote && localChanged && local !== undefined)) {
      await this.wait(); // on its way up
      if (!this.network.online) return;
      if (local === undefined) {
        if (known && this.drive.delete(known.id, known.etag) !== "changed") this.known.delete(name);
        return;
      }
      // Changed here while it was deleted elsewhere: the change wins, also when it brought back an earlier text (§567).
      if (!remote && known) this.drive.deletedAndChanged(name);
      const res = this.drive.put(name, local, remote ? known!.etag : null);
      if (res.type === "stored") this.known.set(name, { id: res.item.id, etag: res.item.etag, content: local });
      return;
    }
    await this.wait(); // on its way down
    if (this.files.get(name) !== local || this.drive.byName(name)?.etag !== remote?.etag) return; // next round
    if (!remote) {
      this.files.delete(name);
      this.log(`  OneDrive on ${this.computer} removes ${name}`);
      this.known.delete(name);
      return;
    }
    if (localChanged && local !== undefined) {
      let copy = name.replace(/\.txt$/, `-${this.computer}.txt`);
      for (let i = 2; this.files.has(copy); i++) copy = name.replace(/\.txt$/, `-${this.computer}-${i}.txt`);
      this.files.set(copy, local);
      this.log(`  OneDrive on ${this.computer} makes ${copy}: ${marksIn(local).join(" ")}`);
    }
    if (local === undefined && known && known.content !== remote.content) this.drive.deletedAndChanged(name);
    this.files.set(name, remote.content);
    this.log(`  OneDrive on ${this.computer} brings ${name}: ${marksIn(remote.content).join(" ")}`);
    this.known.set(name, { id: remote.id, etag: remote.etag, content: remote.content });
  }
}

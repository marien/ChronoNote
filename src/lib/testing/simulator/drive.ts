/** §553: OneDrive in the failure simulator: the files, their versions, and the Graph calls the web app makes. */
import type { Prng } from "../prng";
import type { Timers } from "./clock";
import { marksIn } from "./ledger";

export interface DriveItem {
  id: string;
  name: string;
  etag: string;
  content: string;
  deleted: boolean;
  /** Position in the list of changes; the delta query returns everything after a position. */
  seq: number;
  /** The position at which its text was last stored; a new tag alone does not count. */
  storedAt: number;
}

export type PutResult = { type: "stored"; item: DriveItem } | { type: "exists" } | { type: "changed" };

export class SimDrive {
  private items = new Map<string, DriveItem>();
  private seq = 0;
  private nextId = 1;
  /** Delta links from before this position have expired (Graph answers 410). */
  private oldestLink = 0;
  /** Every text a note ever had here. */
  private texts = new Map<string, Set<string>>();

  constructor(
    private log: (line: string) => void = () => {},
    readonly answerLost: (note: string) => void = () => {},
    /** A note was deleted on one device and changed on another. The changed text wins, so deleted lines come back. */
    readonly deletedAndChanged: (note: string) => void = () => {},
  ) {}

  byName(name: string): DriveItem | undefined {
    return [...this.items.values()].find((i) => !i.deleted && i.name === name);
  }

  files(): DriveItem[] {
    return [...this.items.values()].filter((i) => !i.deleted);
  }

  /** `etag` null: the file must be new. */
  put(name: string, content: string, etag: string | null): PutResult {
    const now = this.byName(name);
    if (etag === null ? now : now?.etag !== etag) return { type: now && etag === null ? "exists" : "changed" };
    const id = now?.id ?? `item${this.nextId++}`;
    const item = { id, name, content, deleted: false, seq: ++this.seq, storedAt: this.seq, etag: `"{${id}},${this.seq}"` };
    // An old text put back is no change: a device that wrote a deleted note again.
    const texts = this.texts.get(name) ?? new Set<string>();
    if (!now && texts.size > 0 && !texts.has(content)) this.deletedAndChanged(name);
    this.texts.set(name, texts.add(content));
    this.items.set(id, item);
    this.log(`  OneDrive stores ${name} (${this.seq}): ${marksIn(content).join(" ")}`);
    return { type: "stored", item };
  }

  delete(id: string, etag: string | null): "deleted" | "changed" | "missing" {
    const item = this.items.get(id);
    if (!item || item.deleted) return "missing";
    if (etag !== null && item.etag !== etag) {
      if (Number(/,(\d+)"$/.exec(etag)?.[1]) < item.storedAt) this.deletedAndChanged(item.name);
      return "changed";
    }
    this.items.set(id, { ...item, deleted: true, seq: ++this.seq });
    this.log(`  OneDrive deletes ${item.name}`);
    return "deleted";
  }

  /** OneDrive sometimes gives a file a new version tag without its text having changed. */
  touch(name: string): void {
    const item = this.byName(name);
    if (item) this.items.set(item.id, { ...item, seq: ++this.seq, etag: `"{${item.id}},${this.seq}"` });
  }

  expireLinks(): void {
    this.oldestLink = this.seq;
  }

  changesSince(since: number): { changes: DriveItem[]; upTo: number } | "expired" {
    if (since > 0 && since < this.oldestLink) return "expired";
    const changes = [...this.items.values()].filter((i) => i.seq > since && (since > 0 || !i.deleted));
    return { changes: changes.sort((a, b) => a.seq - b.seq), upTo: this.seq };
  }

  get(id: string): DriveItem | undefined {
    const item = this.items.get(id);
    return item?.deleted ? undefined : item;
  }
}

/** How well a device reaches OneDrive. */
export interface Network {
  online: boolean;
  /** Share of the calls that fail before OneDrive did anything. */
  failBefore: number;
  /** Share of the calls that OneDrive carries out, but whose answer never arrives. */
  loseAnswer: number;
  maxLatencyMs: number;
  /** Notes sent a moment ago, with how often: an app that stops now does not remember that OneDrive has them. */
  sent: Map<string, number>;
}

const GRAPH = "https://graph.microsoft.com/v1.0/me/drive/items/";
export const FOLDER_ID = "notes-folder";

/** What the web app gets for `fetch`: the Graph calls of `oneDriveClient.ts`, over a network that may fail. */
/** `forgets`: the device may not be able to store the answer. */
export function graphFetch(drive: SimDrive, network: Network, timers: Timers, rng: Prng, forgets: () => boolean) {
  const wait = (ms: number) => new Promise<void>((r) => timers.setTimeout(() => r(), ms));

  const answer = (url: string, method: string, headers: Record<string, string>, body: string): Response => {
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    const etag = headers["If-Match"] ?? null;
    if (!url.startsWith(GRAPH)) return json({ error: url }, 404);
    const rest = url.slice(GRAPH.length);

    if (rest.startsWith(`${FOLDER_ID}/delta`)) {
      const [, since = "0", listed = "0"] = /token=(\d+)-(\d+)/.exec(rest) ?? [];
      const found = drive.changesSince(Number(since));
      if (found === "expired") return json({ error: "resyncRequired" }, 410);
      // The next page goes on after the last change listed: a file that changes in between comes later, not never.
      const page = 5;
      const left = found.changes.filter((i) => i.seq > Number(listed)).sort((a, b) => a.seq - b.seq);
      const now = left.slice(0, page);
      const value = now.map((i) =>
        i.deleted
          ? { id: i.id, deleted: { state: "deleted" }, ...(rng.chance(0.5) ? { name: i.name } : {}) }
          : { id: i.id, name: i.name, file: {}, eTag: i.etag },
      );
      const link = (token: string) => `${GRAPH}${FOLDER_ID}/delta?token=${token}`;
      return json({
        value: [{ id: FOLDER_ID, name: "Notes", folder: {} }, ...value],
        ...(left.length > page
          ? { "@odata.nextLink": link(`${since}-${now[page - 1].seq}`) }
          : { "@odata.deltaLink": link(`${found.upTo}-0`) }),
      });
    }

    const upload = new RegExp(`^${FOLDER_ID}:/([^:]+):/content`).exec(rest);
    if (upload && method === "PUT") {
      const isNew = rest.includes("conflictBehavior=fail");
      const res = drive.put(decodeURIComponent(upload[1]), body, isNew ? null : etag);
      if (res.type === "exists") return json({ error: "nameAlreadyExists" }, 409);
      if (res.type === "changed") return json({ error: "resourceModified" }, 412);
      return json({ id: res.item.id, eTag: res.item.etag });
    }

    const id = decodeURIComponent(rest.split("/")[0]);
    if (method === "DELETE") {
      const res = drive.delete(id, etag);
      return res === "changed" ? json({}, 412) : new Response(null, { status: res === "missing" ? 404 : 204 });
    }
    const item = drive.get(id);
    return item ? new Response(item.content) : json({ error: "itemNotFound" }, 404);
  };

  return async (url: string, init: RequestInit = {}): Promise<Response> => {
    await wait(rng.int(1, network.maxLatencyMs));
    if (!network.online) throw new TypeError("Failed to fetch");
    if (rng.chance(network.failBefore)) {
      if (rng.chance(0.5)) throw new TypeError("Failed to fetch");
      return new Response("busy", { status: rng.pick([429, 500, 503]) });
    }
    const res = answer(String(url), init.method ?? "GET", { ...(init.headers as Record<string, string>) }, String(init.body ?? ""));
    const note = init.method === "PUT" ? /\d{4}-\d\d-\d\d\.txt/.exec(decodeURIComponent(String(url)))?.[0] : undefined;
    const count = (by: number) => note && network.sent.set(note, (network.sent.get(note) ?? 0) + by);
    count(1);
    await wait(rng.int(1, network.maxLatencyMs));
    // Only this upload: another one of the same note can be on its way by then (§567).
    if (note) timers.setTimeout(() => count(-1) && !network.sent.get(note) && network.sent.delete(note), 5000);
    if (note && forgets()) drive.answerLost(note);
    if (!network.online || rng.chance(network.loseAnswer)) {
      if (note) drive.answerLost(note);
      throw new TypeError("Failed to fetch");
    }
    return res;
  };
}

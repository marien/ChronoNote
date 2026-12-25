// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { computeSha256Hex, WebOneDriveSyncEngine } from "./webOneDriveSync";
import type { OneDriveClient } from "./oneDriveClient";
import { IDB_META_KEYS } from "./idb";
import { memoryDb, type MemoryDb } from "../testing/idbStub";

const A = "2026-12-01.txt";
const B = "2026-12-02.txt";

/** Private parts of the engine the tests replace. */
interface Internals {
  getValidAccessToken(): Promise<string>;
  saveCache(): Promise<void>;
}
const signIn = (engine: WebOneDriveSyncEngine) =>
  vi.spyOn(engine as unknown as Internals, "getValidAccessToken").mockResolvedValue("tok");

/** A small stand-in for OneDrive: files with etags, a delta that returns what changed since the link. */
class FakeDrive {
  files = new Map<string, { id: string; etag: string; content: string; seq: number }>();
  seq = 0;
  /** Ids the next listing reports as deleted. */
  gone: string[] = [];
  failDownloads = new Set<string>();
  loseUploadAnswer = new Set<string>();
  put(name: string, content: string) {
    this.seq++;
    this.files.set(name, { id: `id-${name}`, etag: `e${this.seq}`, content, seq: this.seq });
  }
  client(): OneDriveClient {
    return {
      getFolderDelta: async (_t: string, _f: string, link?: string) => {
        const since = link ? Number(link) : 0;
        return {
          changes: [
            ...[...this.files].filter(([, f]) => f.seq > since).map(([name, f]) => ({ id: f.id, name, etag: f.etag, isDeleted: false })),
            ...this.gone.splice(0).map((id) => ({ id, isDeleted: true })),
          ],
          deltaLink: String(this.seq),
        };
      },
      downloadFileContent: async (_t: string, id: string) => {
        const [name, f] = [...this.files].find(([, x]) => x.id === id)!;
        if (this.failDownloads.has(name)) throw new TypeError("Failed to fetch");
        return f.content;
      },
      uploadFileContent: async (_t: string, _f: string, name: string, content: string, etag?: string) => {
        const cur = this.files.get(name);
        if (etag == null ? cur : cur?.etag !== etag) return { type: "conflict" };
        this.put(name, content);
        if (this.loseUploadAnswer.has(name)) throw new TypeError("Failed to fetch");
        return { type: "success", id: `id-${name}`, etag: this.files.get(name)!.etag };
      },
      deleteItem: vi.fn().mockResolvedValue("deleted"),
    } as unknown as OneDriveClient;
  }
}

describe("a OneDrive sync that is interrupted (§550)", () => {
  let drive: FakeDrive;
  let mem: MemoryDb;
  let engine: WebOneDriveSyncEngine;
  const local = (n: string) => mem.stores.notes_cloud.get(n)?.content as string;
  const type = async (n: string, content: string) =>
    mem.stores.notes_cloud.set(n, { content, contentHash: await computeSha256Hex(content), modifiedMs: 1 });

  beforeEach(async () => {
    drive = new FakeDrive();
    mem = memoryDb();
    engine = new WebOneDriveSyncEngine(async () => mem.db, drive.client());
    signIn(engine);
    await engine.setFolder({ folderId: "f", folderPath: "/N" });
    drive.put(A, "one\n");
    drive.put(B, "x\n");
    expect((await engine.syncNow()).success).toBe(true);
    expect(local(A)).toBe("one\n");
  });

  it("control: both sides add a line, no interruption", async () => {
    await type(A, "one\nphone\n");
    drive.put(A, "one\nlaptop\n");
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe("one\nlaptop\nphone\n");
    expect(drive.files.get(A)!.content).toBe("one\nlaptop\nphone\n");
  });

  it("a refused upload does not count as sent: the same line typed on the other device stays (§554)", async () => {
    await type(A, "one\n- call Jan\n");
    // Another device is just ahead: this upload is refused.
    drive.files.set(A, { ...drive.files.get(A)!, etag: "newer" });
    await engine.syncNow();
    await type(A, "zero\none\n");
    drive.put(A, "one\n- call Jan\n");
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe("zero\none\n- call Jan\n");
  });

  it.each([
    ["only its version tag changed: it is deleted there too", "one\n", undefined],
    ["its text changed: it comes back with that text", "one\nlaptop\n", "one\nlaptop\n"],
  ])("a note deleted here while in OneDrive %s (§554)", async (_what, there, after) => {
    const c = drive.client();
    c.deleteItem = async (_token, id, etag) => {
      const [name, f] = [...drive.files].find(([, x]) => x.id === id)!;
      if (f.etag !== etag) return "changed";
      drive.files.delete(name);
      return "deleted";
    };
    engine = new WebOneDriveSyncEngine(async () => mem.db, c);
    signIn(engine);
    drive.put(A, there);
    await engine.recordLocalDelete(A);
    mem.stores.notes_cloud.delete(A);
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe(after);
    expect(drive.files.get(A)?.content).toBe(after);
  });

  it("a note deleted here while a sync is running does not come back with its old text (§563)", async () => {
    drive.put(A, "one\n"); // a new version tag, the same text
    const c = drive.client();
    const list = c.getFolderDelta;
    let first = true;
    c.getFolderDelta = async (...a: Parameters<typeof list>) => {
      if (first) {
        first = false;
        await engine.recordLocalDelete(A);
        mem.stores.notes_cloud.delete(A);
      }
      return list(...a);
    };
    c.deleteItem = async (_token, id, etag) => {
      const found = [...drive.files].find(([, x]) => x.id === id);
      if (!found) return "deleted";
      if (found[1].etag !== etag) return "changed";
      drive.files.delete(found[0]);
      return "deleted";
    };
    engine = new WebOneDriveSyncEngine(async () => mem.db, c);
    signIn(engine);
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBeUndefined();
    expect(drive.files.has(A)).toBe(false);
  });

  it("a deletion that fails on the network is sent at the next sync, and does not bring the note back (§554)", async () => {
    const c = drive.client();
    c.deleteItem = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    engine = new WebOneDriveSyncEngine(async () => mem.db, c);
    signIn(engine);
    drive.put(A, "one\n"); // a new version tag, the same text
    await engine.recordLocalDelete(A);
    mem.stores.notes_cloud.delete(A);
    await engine.syncNow();
    expect(local(A)).toBeUndefined();
    c.deleteItem = async (_token, id, etag) => {
      const [name, f] = [...drive.files].find(([, x]) => x.id === id)!;
      if (f.etag !== etag) return "changed";
      drive.files.delete(name);
      return "deleted";
    };
    await engine.syncNow();
    expect(local(A)).toBeUndefined();
    expect(drive.files.has(A)).toBe(false);
  });

  it("connection drops after A merged, while B downloads; then sync again", async () => {
    await type(A, "one\nphone\n");
    drive.put(A, "one\nlaptop\n");
    drive.put(B, "x\ny\n");
    drive.failDownloads.add(B);
    expect((await engine.syncNow()).success).toBe(false);
    drive.failDownloads.clear();
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe("one\nlaptop\nphone\n");
  });

  it("a note that could not be stored is not remembered as synced", async () => {
    await type(A, "one\nphone\n");
    drive.put(A, "one\nlaptop\n");
    // The disk is full for the first group of notes, and has room again right after.
    const real = mem.db.transaction.bind(mem.db);
    let full = true;
    mem.db.transaction = ((names: string[], mode?: IDBTransactionMode) => {
      const t = real(names, mode);
      if (mode !== "readwrite" || ![names].flat().includes("notes_cloud") || !full) return t;
      const open = t.objectStore.bind(t);
      t.objectStore = (name) => {
        const store = open(name);
        const put = store.put.bind(store);
        store.put = (value, key) => {
          if (key === IDB_META_KEYS.ONEDRIVE_BASES && full) {
            full = false;
            throw new Error("QuotaExceededError");
          }
          return put(value, key);
        };
        return store;
      };
      return t;
    }) as typeof mem.db.transaction;
    expect((await engine.syncNow()).success).toBe(false);
    expect(full).toBe(false);
    await engine.syncNow();
    await engine.syncNow();
    expect(drive.files.get(A)!.content).toBe("one\nlaptop\nphone\n");
    expect(local(A)).toBe("one\nlaptop\nphone\n");
  });

  it("the upload arrives but its answer is lost; user types one more line; sync again", async () => {
    await type(A, "one\ntwo\n");
    drive.loseUploadAnswer.add(A);
    expect((await engine.syncNow()).success).toBe(false);
    drive.loseUploadAnswer.clear();
    await type(A, "one\ntwo\nthree\n");
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe("one\ntwo\nthree\n");
  });

  it("the upload arrives without an answer, and another device adds a line before the next sync (§554)", async () => {
    await type(A, "one\nphone\n");
    drive.loseUploadAnswer.add(A);
    expect((await engine.syncNow()).success).toBe(false);
    drive.loseUploadAnswer.clear();
    drive.put(A, "one\nlaptop\nphone\n");
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe("one\nlaptop\nphone\n");
    expect(drive.files.get(A)!.content).toBe("one\nlaptop\nphone\n");
  });

  it.each(["mine", "both"] as const)("'%s' reaches OneDrive when the note is back at the text last synced (§565)", async (choice) => {
    await engine.syncNow();
    await type(A, "mine\n");
    drive.put(A, "theirs\n");
    await engine.syncNow();
    expect(await engine.listConflicts()).toHaveLength(1);
    await type(A, "one\n"); // the edit undone while the question waits
    expect(await engine.resolveConflict(A, choice)).toBe(true);
    await engine.syncNow();
    expect(drive.files.get(A)?.content).toBe(local(A));
    expect(local(A)).toContain("one\n");
  });

  it("a note cleared elsewhere after a choice stays clear, also when it was once cleared here (§565)", async () => {
    await engine.syncNow();
    const c = drive.client();
    const send = c.uploadFileContent;
    c.uploadFileContent = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockImplementation(send);
    engine = new WebOneDriveSyncEngine(async () => mem.db, c);
    signIn(engine);
    await type(A, "");
    await engine.syncNow(); // never arrived
    drive.put(A, "theirs\n");
    await engine.syncNow();
    expect(await engine.resolveConflict(A, "theirs")).toBe(true);
    await engine.syncNow();
    drive.put(A, "");
    await engine.syncNow();
    await engine.syncNow();
    expect(drive.files.get(A)?.content).toBe("");
    expect(local(A)).toBe("");
  });

  it("a note deleted here does not come back with a text that was sent from here (§565)", async () => {
    await engine.syncNow();
    const c = drive.client();
    c.deleteItem = async (_token, id, etag) => {
      const found = [...drive.files].find(([, x]) => x.id === id);
      if (found && found[1].etag !== etag) return "changed";
      if (found) drive.files.delete(found[0]);
      return "deleted";
    };
    engine = new WebOneDriveSyncEngine(async () => mem.db, c);
    signIn(engine);
    drive.loseUploadAnswer.add(A);
    await type(A, "one\ntwo\n");
    await engine.syncNow();
    drive.loseUploadAnswer.clear();
    await engine.recordLocalDelete(A);
    mem.stores.notes_cloud.delete(A);
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBeUndefined();
    expect(drive.files.has(A)).toBe(false);
  });

  it("a sync conflict ends when the note is deleted in OneDrive: the text here goes back up (§554)", async () => {
    await type(A, "mine\n");
    drive.put(A, "theirs\n");
    await engine.syncNow();
    expect((await engine.listConflicts()).map((c) => c.name)).toEqual([A]);
    drive.files.delete(A);
    drive.gone = [`id-${A}`];
    await engine.syncNow();
    expect(await engine.listConflicts()).toEqual([]);
    expect(drive.files.get(A)?.content).toBe("mine\n");
  });

  it.each([
    ["reported by its id alone", false],
    ["missing from a full listing", true],
  ])("a question about a note new on both sides ends when OneDrive has it no more, %s (§567)", async (_what, full) => {
    const C = "2026-12-03.txt";
    await type(C, "here\n");
    drive.put(C, "there\n");
    await engine.syncNow();
    expect((await engine.listConflicts()).map((c) => c.name)).toEqual([C]);
    if (!full) drive.gone.push(drive.files.get(C)!.id);
    drive.files.delete(C);
    if (full) await engine.setFolder({ folderId: "f", folderPath: "/N" }); // forgets the link
    await engine.syncNow();
    expect(await engine.listConflicts()).toEqual([]);
    expect(local(C)).toBe("here\n");
    expect(drive.files.get(C)?.content).toBe("here\n");
  });

  it("a cleared note stays empty when OneDrive only gives it a new version tag (§554)", async () => {
    await type(A, "");
    drive.put(A, "one\n");
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A) ?? "").toBe("");
    expect(drive.files.get(A)?.content ?? "").toBe("");
  });

  it("app killed after an upload, before the bookkeeping is saved; user types on; sync again", async () => {
    await type(A, "one\ntwo\n");
    const save = vi.spyOn(engine as unknown as Internals, "saveCache").mockImplementation(() => new Promise(() => {}));
    void engine.syncNow();
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    engine = new WebOneDriveSyncEngine(async () => mem.db, drive.client());
    signIn(engine);
    await type(A, "one\ntwo\nthree\n");
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe("one\ntwo\nthree\n");
  });

  it("the laptop creates today's note between this device's listing and its upload", async () => {
    const T = "2026-12-22.txt";
    await type(T, "phone note\n");
    const c = drive.client();
    const orig = c.getFolderDelta;
    c.getFolderDelta = async (...a: Parameters<typeof orig>) => { const r = await orig(...a); if (!drive.files.has(T)) drive.put(T, "laptop note\n"); return r; };
    engine = new WebOneDriveSyncEngine(async () => mem.db, c);
    signIn(engine);
    await engine.syncNow();
    await engine.syncNow();
    await engine.syncNow();
    expect(drive.files.get(T)!.content).toBe("laptop note\nphone note\n");
    expect(local(T)).toBe("laptop note\nphone note\n");
  });

  /** The app starts again: only what the database holds is left. */
  const restart = (client = drive.client()) => {
    engine = new WebOneDriveSyncEngine(async () => mem.db, client);
    signIn(engine);
  };

  it("a changed line, sent without an answer and changed again, is no conflict", async () => {
    await type(A, "one b\n");
    drive.loseUploadAnswer.add(A);
    await engine.syncNow();
    drive.loseUploadAnswer.clear();
    restart();
    await type(A, "one b c\n");
    await engine.syncNow();
    expect(await engine.listConflicts()).toEqual([]);
    expect(drive.files.get(A)!.content).toBe("one b c\n");
  });

  it("another folder is only opened once every note of this one is in OneDrive", async () => {
    await type(A, "one\nphone\n");
    const c = drive.client();
    const upload = c.uploadFileContent;
    c.uploadFileContent = async (...a: Parameters<typeof upload>) => {
      if (drive.files.get(A)!.content === "one\n") drive.put(A, "one\nlaptop\n"); // changed there just before
      return upload(...a);
    };
    engine = new WebOneDriveSyncEngine(async () => mem.db, c);
    signIn(engine);
    expect((await engine.prepareFolderSwitch("other")).ready).toBe(true);
    expect(drive.files.get(A)!.content).toBe("one\nlaptop\nphone\n");
  });

  it("text typed while the sync is busy is never replaced, and the other change still arrives", async () => {
    drive.put(A, "one\nlaptop\n");
    const c = drive.client();
    const down = c.downloadFileContent;
    c.downloadFileContent = async (...a: Parameters<typeof down>) => {
      const r = await down(...a);
      if (local(A) === "one\n") setTimeout(() => void type(A, "one\nphone\n"), 0);
      await new Promise((ok) => setTimeout(ok, 5));
      return r;
    };
    restart(c);
    await engine.syncNow();
    expect(local(A)).toContain("phone");
    await engine.syncNow();
    await engine.syncNow();
    expect(local(A)).toBe("one\nlaptop\nphone\n");
    expect(drive.files.get(A)!.content).toBe("one\nlaptop\nphone\n");
  });

  it("a note deleted during a sync is still deleted in OneDrive by the next one", async () => {
    await engine.recordLocalDelete(B);
    mem.stores.notes_cloud.delete(B);
    const c = drive.client();
    const deleted: string[] = [];
    c.deleteItem = async (_token, id) => {
      deleted.push(id);
      if (deleted.length === 1) {
        await engine.recordLocalDelete(A);
        mem.stores.notes_cloud.delete(A);
      }
      return "deleted";
    };
    restart(c);
    await engine.syncNow();
    await engine.syncNow();
    expect(deleted).toEqual([`id-${B}`, `id-${A}`]);
  });

  it("a few notes gone from OneDrive go to the trash here", async () => {
    delete mem.stores.meta.get(IDB_META_KEYS.ONEDRIVE_CACHE).deltaLink;
    drive.files.clear();
    await engine.syncNow();
    expect(local(A)).toBeUndefined();
    expect(mem.stores.meta.get("trash").map((x: { filename: string; content: string }) => [x.filename, x.content])).toEqual([[A, "one\n"], [B, "x\n"]]);
    expect(await engine.listHeldRemovals()).toEqual([]);
  });

  describe("a large removal in OneDrive", () => {
    const names = Array.from({ length: 12 }, (_, i) => `2026-11-${String(i + 10)}.txt`);
    beforeEach(async () => {
      for (const n of names) drive.put(n, `${n}\n`);
      await engine.syncNow();
      delete mem.stores.meta.get(IDB_META_KEYS.ONEDRIVE_CACHE).deltaLink;
      for (const n of names) drive.files.delete(n);
      await engine.syncNow();
    });

    it("is held: the notes stay, are not uploaded again, and are named", async () => {
      expect(await engine.listHeldRemovals()).toEqual(names);
      expect(local(names[0])).toBe(`${names[0]}\n`);
      await engine.syncNow();
      expect(drive.files.has(names[0])).toBe(false);
      expect(await engine.listHeldRemovals()).toEqual(names);
    });

    it("blocks choosing another folder until it is decided", async () => {
      const before = mem.stores.notes_cloud.size;
      expect((await engine.prepareFolderSwitch("other")).ready).toBe(false);
      expect(mem.stores.notes_cloud.size).toBe(before);
    });

    it("moves them to the trash on request, except one that was edited since", async () => {
      await type(names[0], "edited\n");
      await engine.resolveHeldRemovals(true);
      expect(local(names[0])).toBe("edited\n");
      expect(local(names[1])).toBeUndefined();
      expect(mem.stores.meta.get("trash")).toHaveLength(11);
      await engine.syncNow();
      expect(drive.files.get(names[0])!.content).toBe("edited\n");
      expect(await engine.listHeldRemovals()).toEqual([]);
    });

    it("puts them back in OneDrive when they are kept", async () => {
      await engine.resolveHeldRemovals(false);
      await engine.syncNow();
      expect(names.every((n) => drive.files.get(n)?.content === `${n}\n`)).toBe(true);
    });

    it("lets go by itself when they are back in OneDrive", async () => {
      for (const n of names) drive.put(n, `${n}\n`);
      await engine.syncNow();
      expect(await engine.listHeldRemovals()).toEqual([]);
    });
  });
});

import { vi } from "vitest";

const STORES = ["notes", "notes_browser", "notes_cloud", "notes_archive", "conflicts", "meta"];

export interface MemoryDb {
  db: IDBDatabase;
  stores: Record<string, Map<string, any>>;
}

/** An in-memory stand-in for the parts of IndexedDB `idb.ts` uses, with the behaviour the app relies on (§550):
 * values are copies; writes become visible to others only when their transaction completes, all of them or none; an
 * aborted transaction leaves nothing; write transactions run one after another. */
export function memoryDb(): MemoryDb {
  const stores: Record<string, Map<string, any>> = Object.fromEntries(STORES.map((s) => [s, new Map()]));
  let lastWriter: Promise<void> = Promise.resolve();

  const transaction = (names: string | string[], mode: IDBTransactionMode = "readonly") => {
    const writes: { store: string; key: string | null; value?: unknown; deleted?: boolean }[] = [];
    const view = (store: string): Map<string, any> => {
      const m = new Map(stores[store] ?? new Map());
      for (const w of writes) {
        if (w.store !== store) continue;
        if (w.key === null) m.clear();
        else if (w.deleted) m.delete(w.key);
        else m.set(w.key, w.value);
      }
      return m;
    };
    let pending = 0;
    let done = false;
    let free!: () => void;
    const mine = new Promise<void>((r) => (free = r));
    const start = mode === "readwrite" ? lastWriter : Promise.resolve();
    if (mode === "readwrite") lastWriter = lastWriter.then(() => mine);

    const t: any = {
      objectStore: (name: string) => {
        if (![names].flat().includes(name)) throw new Error(`store ${name} is not part of this transaction`);
        const request = (run: () => unknown) => {
          if (done) throw new Error("the transaction has finished");
          const req: any = {};
          pending++;
          void start.then(() =>
            setTimeout(() => {
              if (done) return;
              req.result = run();
              req.onsuccess?.();
              pending--;
              finishWhenIdle();
            }, 0),
          );
          return req;
        };
        const write = (w: { key: string | null; value?: unknown; deleted?: boolean }) => {
          if (mode !== "readwrite") throw new Error("a read-only transaction cannot write");
          return request(() => void writes.push({ store: name, ...w }));
        };
        return {
          get: (key: string) => request(() => structuredClone(view(name).get(key))),
          getAllKeys: () => request(() => [...view(name).keys()]),
          getAll: () => request(() => structuredClone([...view(name).values()])),
          put: (value: unknown, key: string) => write({ key, value: structuredClone(value) }),
          delete: (key: string) => write({ key, deleted: true }),
          clear: () => write({ key: null }),
        };
      },
      abort: () => {
        if (done) return;
        done = true;
        free();
        setTimeout(() => t.onabort?.(), 0);
      },
    };
    const finishWhenIdle = () => {
      // As in a browser: code that ran in the request's callback may still add requests.
      setTimeout(() => {
        if (done || pending > 0) return;
        done = true;
        for (const name of new Set(writes.map((w) => w.store))) {
          const next = view(name);
          stores[name] ??= new Map();
          stores[name].clear();
          for (const [k, v] of next) stores[name].set(k, v);
        }
        free();
        t.oncomplete?.();
      }, 0);
    };
    return t;
  };

  const db = { objectStoreNames: { contains: (s: string) => s in stores }, transaction } as unknown as IDBDatabase;
  return { db, stores };
}

export function installIdbStub(): Record<string, Map<string, any>> {
  const { db, stores } = memoryDb();
  vi.stubGlobal("indexedDB", {
    open: () => {
      const req: any = {};
      setTimeout(() => {
        req.result = db;
        req.onsuccess?.();
      }, 0);
      return req;
    },
  });
  return stores;
}

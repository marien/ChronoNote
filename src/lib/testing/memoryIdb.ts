const STORES = ["notes", "notes_browser", "notes_cloud", "notes_archive", "conflicts", "meta"];

type Store = Map<string, any>;

export interface MemoryDb {
  db: IDBDatabase;
  stores: Record<string, Store>;
}

export interface MemoryDbOptions {
  /** Go on with what an earlier database held (the app was started again). */
  stores?: MemoryDb["stores"];
  /** Runs a request's callback; the failure simulator uses the timers of the device, so killing it stops the database. */
  later?: (fn: () => void) => void;
  /** Asked when a transaction is about to be stored: an error here means the disk refused it. */
  failWrite?: () => Error | undefined;
}

/** An in-memory stand-in for the parts of IndexedDB `idb.ts` uses, with the behaviour the app relies on (§550):
 * values are copies; writes become visible to others only when their transaction completes, all of them or none; an
 * aborted transaction leaves nothing; write transactions run one after another. */
export function memoryDb(options: MemoryDbOptions = {}): MemoryDb {
  const stores: Record<string, Store> = options.stores ?? Object.fromEntries(STORES.map((s) => [s, new Map()]));
  const later = options.later ?? ((fn: () => void) => void setTimeout(fn, 0));
  let lastWriter: Promise<void> = Promise.resolve();

  const transaction = (names: string | string[], mode: IDBTransactionMode = "readonly") => {
    const writes: { store: string; key: string | null; value?: unknown; deleted?: boolean }[] = [];
    const view = (store: string): Store => {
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
            later(() => {
              if (done) return;
              req.result = run();
              req.onsuccess?.();
              pending--;
              finishWhenIdle();
            }),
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
        later(() => t.onabort?.());
      },
    };
    const finishWhenIdle = () => {
      // As in a browser: code that ran in the request's callback may still add requests.
      later(() => {
        if (done || pending > 0) return;
        done = true;
        const failure = writes.length > 0 ? options.failWrite?.() : undefined;
        if (failure) {
          free();
          t.error = failure;
          t.onabort?.();
          return;
        }
        for (const name of new Set(writes.map((w) => w.store))) {
          const next = view(name);
          stores[name] ??= new Map();
          stores[name].clear();
          for (const [k, v] of next) stores[name].set(k, v);
        }
        free();
        t.oncomplete?.();
      });
    };
    return t;
  };

  const db = { objectStoreNames: { contains: (s: string) => s in stores }, transaction } as unknown as IDBDatabase;
  return { db, stores };
}

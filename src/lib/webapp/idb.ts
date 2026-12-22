/** Tiny promise wrapper around the callback-based `IndexedDB` API — just
 * enough for `webBackend.ts`'s three object stores (`notes`, `config`,
 * `session`), all addressed by an explicit out-of-line key (no
 * `keyPath`). Not a general-purpose IDB library; kept deliberately small
 * rather than pulling in a dependency for what amounts to a handful of
 * get/put/delete calls. */

export const IDB_STORES = {
  NOTES: "notes",
  NOTES_BROWSER: "notes_browser",
  NOTES_CLOUD: "notes_cloud",
  NOTES_ARCHIVE: "notes_archive",
  CONFLICTS: "conflicts",
  META: "meta",
} as const;

export const IDB_META_KEYS = {
  CONFIG: "config",
  SESSION: "session",
  SESSION_BROWSER: "session_browser",
  SESSION_CLOUD: "session_cloud",
  ACTIVE_WORKSPACE: "active_workspace",
  SCRATCHPAD_DRAFTS: "scratchpad_drafts",
  ONEDRIVE_AUTH: "onedrive_auth",
  ONEDRIVE_FOLDER: "onedrive_folder",
  ONEDRIVE_LAST_FOLDER: "onedrive_last_folder",
  ONEDRIVE_CACHE: "onedrive_cache",
  ONEDRIVE_BASES: "onedrive_bases",
  ONEDRIVE_TOMBSTONES: "onedrive_tombstones",
  ONEDRIVE_ADVANCED: "onedrive_advanced",
  ONEDRIVE_STATUS: "onedrive_status",
  ONEDRIVE_TEXT_FORMAT: "onedrive_text_format",
  TRASH: "trash",
} as const;

export function openDb(name: string, version: number, storeNames: string[]): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of storeNames) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB open failed: ${name}`));
  });
}

function tx(db: IDBDatabase, store: string, mode: IDBTransactionMode): IDBObjectStore {
  return db.transaction(store, mode).objectStore(store);
}

export function idbGet<T>(db: IDBDatabase, store: string, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const req = tx(db, store, "readonly").get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB get failed: ${store}/${String(key)}`));
  });
}

export interface IdbWriter {
  get<T>(store: string, key: IDBValidKey): Promise<T | undefined>;
  put(store: string, key: IDBValidKey, value: unknown): Promise<void>;
  delete(store: string, key: IDBValidKey): Promise<void>;
  clear(store: string): Promise<void>;
}

/** Runs `work` in one write transaction over `stores`: everything it writes is stored, or nothing is, also when the
 * browser stops halfway (§550). Resolves once the data is on disk (`strict`; a request's own `success` comes earlier,
 * before the transaction can still fail). `work` may only wait for the writer's own calls: IndexedDB ends the
 * transaction as soon as nothing in it is running. */
export function idbTransaction<T>(db: IDBDatabase, stores: string[], work: (w: IdbWriter) => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, "readwrite", { durability: "strict" });
    let result: T;
    let failure: unknown;
    const done = <R>(req: IDBRequest): Promise<R> =>
      new Promise((ok, fail) => {
        req.onsuccess = () => ok(req.result as R);
        req.onerror = () => fail(req.error);
      });
    t.oncomplete = () => (failure === undefined ? resolve(result) : reject(failure));
    t.onabort = () => reject(failure ?? t.error ?? new Error(`IndexedDB write failed: ${stores.join(", ")}`));
    work({
      get: (store, key) => done(t.objectStore(store).get(key)),
      put: (store, key, value) => done(t.objectStore(store).put(value, key)),
      delete: (store, key) => done(t.objectStore(store).delete(key)),
      clear: (store) => done(t.objectStore(store).clear()),
    }).then(
      (r) => (result = r),
      (e) => {
        failure = e ?? new Error("IndexedDB write failed");
        try {
          t.abort();
        } catch {
          reject(failure); // already over
        }
      },
    );
  });
}

export function idbPut(db: IDBDatabase, store: string, key: IDBValidKey, value: unknown): Promise<void> {
  return idbTransaction(db, [store], (w) => w.put(store, key, value));
}

export function idbDelete(db: IDBDatabase, store: string, key: IDBValidKey): Promise<void> {
  return idbTransaction(db, [store], (w) => w.delete(store, key));
}

export function idbGetAllKeys(db: IDBDatabase, store: string): Promise<IDBValidKey[]> {
  return new Promise((resolve, reject) => {
    const req = tx(db, store, "readonly").getAllKeys();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB getAllKeys failed: ${store}`));
  });
}

export function idbGetAllEntries<T>(db: IDBDatabase, store: string): Promise<[IDBValidKey, T][]> {
  return new Promise((resolve, reject) => {
    const s = tx(db, store, "readonly");
    const keysReq = s.getAllKeys();
    const valuesReq = s.getAll();
    let keys: IDBValidKey[] | null = null;
    let values: T[] | null = null;
    const settle = () => {
      if (keys && values) resolve(keys.map((k, i) => [k, values![i]]));
    };
    keysReq.onsuccess = () => {
      keys = keysReq.result;
      settle();
    };
    valuesReq.onsuccess = () => {
      values = valuesReq.result as T[];
      settle();
    };
    keysReq.onerror = () => reject(keysReq.error ?? new Error(`IndexedDB getAllKeys failed: ${store}`));
    valuesReq.onerror = () => reject(valuesReq.error ?? new Error(`IndexedDB getAll failed: ${store}`));
  });
}

export function idbClear(db: IDBDatabase, store: string): Promise<void> {
  return idbTransaction(db, [store], (w) => w.clear(store));
}

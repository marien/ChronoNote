import { vi } from "vitest";
import { memoryDb } from "./memoryIdb";

export { memoryDb, type MemoryDb } from "./memoryIdb";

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

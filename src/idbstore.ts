/**
 * Saves the cache's libraries in IndexedDB, one record per library. IndexedDB is per device and
 * outside the vault, so a vault synced between devices doesn't carry (or fight over) the copy.
 */
import type { CacheStore, LibraryRecord } from "./zoterocache.ts";

const STORE = "libraries";

export function idbStore(name: string): CacheStore & { close(): void } {
  let db: Promise<IDBDatabase> | null = null;
  let closed = false;
  const open = (): Promise<IDBDatabase> => {
    if (closed) return Promise.reject(new Error("Zite's cache is closed"));
    db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("Could not open Zite's cache"));
    });
    return db;
  };
  const run = async <T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const tx = (await open()).transaction(STORE, mode);
    const req = op(tx.objectStore(STORE));
    return new Promise<T>((resolve, reject) => {
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("Zite's cache could not be saved"));
    });
  };
  return {
    load: () => run("readonly", (s) => s.getAll() as IDBRequest<LibraryRecord[]>),
    save: async (record) => {
      await run("readwrite", (s) => s.put(record, record.id));
    },
    remove: async (id) => {
      await run("readwrite", (s) => s.delete(id));
    },
    close: () => {
      closed = true;
      void db?.then((d) => d.close(), () => {});
      db = null;
    },
  };
}

// navigator.storage (Storage Standard), minimal answers. estimate(): usage = IndexedDB's SQLite pages + localStorage's
// entries (UTF-16 bytes, as browsers count them) + the Origin Private File System's files; quota: a nominal 1 GiB (nothing enforces it but localStorage's 5 MB
// and a full disk, which aborts an IndexedDB transaction with QuotaExceededError). persist() / persisted(): true, an
// app's own storage is not evicted by the system as a browser's best-effort site data can be. getDirectory(): the
// Origin Private File System (opfs.js, loaded on first use).
import { run } from "./idb/backend.js";

const QUOTA = 2 ** 30;

export class StorageManager {
  estimate() {
    return Promise.resolve().then(() => {
      let usage = 0;
      try { usage += run([["SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()"]])[0][0][0]; } catch {}
      const local = globalThis.localStorage;
      for (let i = 0; i < local.length; i++) { const k = local.key(i); usage += 2 * (k.length + local.getItem(k).length); }
      usage += require("./opfs.js").usage();
      return { usage, quota: QUOTA };
    });
  }
  getDirectory() { return require("./opfs.js").getDirectory(); }
  persist() { return Promise.resolve(true); }
  persisted() { return Promise.resolve(true); }
  get [Symbol.toStringTag]() { return "StorageManager"; }
}

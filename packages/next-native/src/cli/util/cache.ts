import fs from 'node:fs';
import path from 'node:path';

const DAY = 86_400_000;
/** `NN_CACHE_MAX_MB`, or 1024 when it is unset or not a number of MB (a NaN cap, from "1G", would empty the cache). */
const capMB = (v = '') => {
  const mb = Number(v);
  return v.trim() && Number.isFinite(mb) && mb >= 0 ? mb : 1024;
};

/**
 * Keeps a shared build cache (`~/.next-native/cache/ios`, `…/android`) under `NN_CACHE_MAX_MB` (default 1024 per
 * directory): at most once a day, deletes its least recently used top-level entries until it fits. The build scripts
 * touch an entry when they reuse it, so an entry's newest mtime is its last use. Entries used within the last day are
 * never deleted (another build may be using them), so the cap can be exceeded for a day. Everything in the cache can be
 * rebuilt or downloaded again. Never throws; returns the deleted names.
 */
export function pruneCache(dir: string, maxBytes = capMB(process.env.NN_CACHE_MAX_MB) * 1e6, now = Date.now()): string[] {
  const stamp = path.join(dir, '.pruned');
  const deleted: string[] = [];
  const walk = (p: string): { bytes: number; last: number } => {
    try {
      const st = fs.lstatSync(p);
      const r = { bytes: st.size, last: st.mtimeMs };
      if (st.isDirectory()) for (const c of fs.readdirSync(p)) {
        const s = walk(path.join(p, c));
        r.bytes += s.bytes;
        r.last = Math.max(r.last, s.last);
      }
      return r;
    } catch {
      return { bytes: 0, last: now }; // renamed or removed by a running build: in use
    }
  };
  try {
    if (now - (fs.statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0) < DAY) return deleted;
    fs.writeFileSync(stamp, '');
    const entries = fs.readdirSync(dir).filter((n) => n !== '.pruned').map((name) => ({ name, ...walk(path.join(dir, name)) }));
    let total = entries.reduce((s, e) => s + e.bytes, 0);
    for (const e of entries.sort((a, b) => a.last - b.last)) {
      if (total <= maxBytes || e.last > now - DAY) break;
      fs.rmSync(path.join(dir, e.name), { recursive: true, force: true });
      total -= e.bytes;
      deleted.push(e.name);
    }
  } catch {} // a cache that cannot be pruned still works
  return deleted;
}

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Recursively lists files under `dir` (sorted, absolute), skipping dot-dirs and node_modules. */
export function listFiles(dir: string, keep: (file: string) => boolean = () => true): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || /(^|\/)(node_modules|\.[^/]+)\//.test(path.relative(dir, full))) continue;
    if (keep(full)) out.push(full);
  }
  return out.sort();
}

/**
 * Hashes file paths (relative to `base`) and contents plus extra strings. Stable across
 * checkouts: absolute locations do not enter the hash.
 */
export function hashInputs(files: string[], base: string, extra: string[] = []): string {
  const h = createHash('sha256');
  for (const file of [...files].sort()) {
    h.update(path.relative(base, file)).update('\0').update(fs.readFileSync(file)).update('\0');
  }
  for (const s of extra) h.update(s).update('\0');
  return h.digest('hex').slice(0, 16);
}

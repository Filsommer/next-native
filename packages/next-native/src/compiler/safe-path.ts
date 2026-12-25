// Files named by URLs (an app's or a remote sheet's CSS) and unpacked archives stay inside their folder (review-2 #11).
import fs from 'node:fs';
import path from 'node:path';

const inside = (root: string, p: string) => p === root || p.startsWith(root + path.sep);

/**
 * `rel` (a URL's path, decoded once by the caller; a leading `/` is the root's) as a file below `root`. Throws when it
 * leaves `root` through `..`. Symlinks inside `root` are followed: the folder's owner put them there (a developer's
 * `public/`, a build output linked from elsewhere); a URL cannot.
 */
export function within(root: string, rel: string): string {
  const r = path.resolve(root);
  const file = path.resolve(r, `.${path.sep}${rel}`);
  if (!inside(r, file)) throw new Error(`${rel}: outside ${root}`);
  return file;
}

/** Throws when a symlink below `root` (an unpacked archive) points out of it: an absolute target, `..`, or another link. */
export function assertNoEscapingLinks(root: string): void {
  const real = fs.realpathSync(root);
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[]) {
    if (!e.isSymbolicLink()) continue;
    const link = path.join(e.parentPath, e.name);
    const target = fs.readlinkSync(link);
    let to: string;
    try { to = fs.realpathSync(link); } catch { to = path.resolve(fs.realpathSync(e.parentPath), target); } // (dangling)
    if (!inside(real, to)) throw new Error(`${path.relative(root, link)} links out of the archive (→ ${target})`);
  }
}

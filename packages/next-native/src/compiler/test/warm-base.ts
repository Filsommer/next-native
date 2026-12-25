// warm-base.ts: the merge base's compiler for bundle.test.ts's warm guard (test/warm-cost.ts runs it beside this tree's).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** `repo`'s merge base with `ref` and its packages/next-native (src, modules, package.json, tailwind.css) in the temp
 *  dir, once per commit and repo (merge-checks runs npm test with the default TMPDIR: worktrees share it), beside links
 *  to the repo's node_modules and packages/next-native/node_modules (its imports resolve there, lightningcss from the
 *  package's own); the links are checked on each call. null without git (an archive copy). */
export function basePackage(repo: string, ref: string): { base: string; dir: string } | null {
  let base: string;
  try {
    base = execFileSync('git', ['-C', repo, 'merge-base', 'HEAD', ref], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
  const links = ['node_modules', 'packages/next-native/node_modules'].filter((l) => fs.existsSync(path.join(repo, l)));
  const dir = path.join(os.tmpdir(), `nn-warm-base-${base.slice(0, 12)}-${createHash('sha256').update(repo).digest('hex').slice(0, 8)}`);
  const current = () => links.every((l) => { try { return fs.readlinkSync(path.join(dir, l)) === path.join(repo, l); } catch { return false; } });
  if (!fs.existsSync(path.join(dir, 'packages/next-native/src/compiler/index.ts')) || !current()) {
    const tmp = fs.mkdtempSync(`${dir}-`);
    execFileSync('/bin/sh', ['-c', 'git -C "$0" archive "$1" packages/next-native/src packages/next-native/modules packages/next-native/package.json packages/next-native/tailwind.css | tar -x -C "$2"', repo, base, tmp]);
    for (const l of links) fs.symlinkSync(path.join(repo, l), path.join(tmp, l));
    fs.rmSync(dir, { recursive: true, force: true });
    try { fs.renameSync(tmp, dir); } catch { fs.rmSync(tmp, { recursive: true, force: true }); } // another test run made it
  }
  return { base, dir: path.join(dir, 'packages/next-native') };
}

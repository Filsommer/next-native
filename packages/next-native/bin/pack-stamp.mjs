// `npm pack` / `npm publish` (package.json prepack): writes stamp.json, the identity of this build of the package (its
// commit and the time it was packed). Every tarball before the npm release is 0.1.0, so the CLI tells two of them apart
// by it (src/cli/version.ts: what an app's outputs were made with, a tarball against node_modules). postpack removes it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const git = (...args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};
const commit = git('rev-parse', '--short=9', 'HEAD');
const stamp = {
  commit,
  // uncommitted changes in the package: the commit alone does not name its contents
  ...(commit && git('status', '--porcelain', '--', '.') ? { dirty: true } : {}),
  packed: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
};
fs.writeFileSync(new URL('../stamp.json', import.meta.url), `${JSON.stringify(stamp)}\n`);

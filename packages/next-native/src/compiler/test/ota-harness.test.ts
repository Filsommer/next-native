// The OTA harness's deployments (variant.sh): every deployment's patches still apply, in order, to
// the example app they change. A change to examples/shop or that moves a patch's context (android-shop-compat's
// data-testid on the Shop's Add to cart) made `variant.sh build c/d/g` fail on MAIN, so neither platform's scenario
// corpus could be built (the android-ota post-merge skeptics). Applied to a throwaway index (`git apply --cached`): the
// working tree is never touched. Skipped outside a git checkout of the repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const README = path.join(REPO, 'bench/ota/README.md');
const inRepo = (() => {
  try { return fs.existsSync(README) && execFileSync('git', ['-C', REPO, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' }).trim() === 'true'; }
  catch { return false; }
})();

/** `variant.sh build <name> <deploymentId|-> <patch…>` lines of the README: [name, patches]. */
function deployments(): [string, string[]][] {
  const lines = fs.readFileSync(README, 'utf8').split('\n').filter((l) => /^(NN_OTA_APP=\S+ )?bench\/ota\/variant\.sh build /.test(l));
  return lines.map((l) => { const [name, , ...patches] = l.replace(/^.*variant\.sh build /, '').trim().split(/\s+/); return [name, patches]; });
}

test('the OTA harness: every deployment\'s patches apply in order to the app as it is (bench/ota/README.md)', { skip: !inRepo && 'not a git checkout' }, () => {
  const list = deployments();
  assert.ok(list.length >= 19, `the README lists the Shop's 13 and the demo's 6 deployments (${list.length})`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ota-patches-'));
  const failed: string[] = [];
  try {
    for (const [name, patches] of list) {
      const env = { ...process.env, GIT_INDEX_FILE: path.join(dir, `index-${name}`) };
      execFileSync('git', ['-C', REPO, 'read-tree', 'HEAD'], { env });
      for (const p of patches) {
        try {
          execFileSync('git', ['-C', REPO, 'apply', '--cached', `bench/ota/${p}.patch`], { env, stdio: ['ignore', 'ignore', 'pipe'] });
        } catch (e) {
          failed.push(`${name}: ${p}.patch after ${patches.slice(0, patches.indexOf(p)).join(', ') || 'nothing'}: ${String((e as { stderr?: Buffer }).stderr ?? e).trim().split('\n')[0]}`);
          break;
        }
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(failed, []);
});

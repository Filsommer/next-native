// sec-cli-devserver (review-2 medium, android/scripts/js-engines.mjs): two builds preparing the Hermes inputs at once
// (two `dev android` sessions, a build beside a dev session) shared one unpack directory: the second build removed and
// re-unpacked it while the first was done and compiling against it. The archives here are the machine's own pinned
// downloads (skipped without them: nothing is downloaded).
// Run: node --experimental-strip-types --no-warnings src/cli/test/hermes-cache-race.test.ts
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureHermes } from '../../../android/scripts/js-engines.mjs';

const android = path.join(os.homedir(), '.next-native/cache/android');
const cached = fs.existsSync(android) ? fs.readdirSync(android).filter((d) => d.startsWith('hermes-')).map((d) => path.join(android, d))[0] : undefined;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-hcr-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const exec = (cmd: string, args: string[]) => new Promise<void>((resolve, reject) =>
  spawn(cmd, args, { stdio: 'ignore' }).once('exit', (c) => (c ? reject(new Error(`${cmd} ${c}`)) : resolve())));

test('a second build preparing Hermes does not take the first one\'s unpacked files away', { skip: !cached && 'no Hermes downloads in ~/.next-native/cache' }, async () => {
  const root = path.join(tmp, path.basename(cached!));
  fs.mkdirSync(root);
  for (const f of fs.readdirSync(cached!)) if (/\.(aar|tgz|jar)$/.test(f)) fs.cpSync(path.join(cached!, f), path.join(root, f));
  fs.cpSync(path.join(cached!, 'jsi'), path.join(root, 'jsi'), { recursive: true });
  let firstDone = false;
  const first = ensureHermes(tmp, exec, 'release').then((h: { lib(abi: string): { hermesvm: string } }) => { firstDone = true; return h; });
  // the second starts while the first unpacks, and is slower
  const second = (async () => { await delay(50); return ensureHermes(tmp, async (c: string, a: string[]) => { await delay(400); await exec(c, a); }, 'release'); })();
  const h = await first;
  assert.ok(firstDone);
  const lib = h.lib('arm64-v8a').hermesvm;
  const seen = fs.existsSync(lib);
  await second;
  assert.ok(seen, `the first build's ${path.relative(tmp, lib)} was gone when it returned (the second build was unpacking over it)`);
});

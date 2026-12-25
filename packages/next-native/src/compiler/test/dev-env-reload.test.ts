// vela-dev-loop: an .env save in `next-native dev`. next dev loads the file again and its client code gets the new
// NEXT_PUBLIC_* value; the islands inlined the session start's (clientEnv, when the engine starts) until dev was
// restarted. Now a change of what they inline builds them again with it; a change client code does not inline
// (a server-only variable) builds nothing. And the lost-save check's wait (lostAfter): 5 s only near a patch that grew
// the module graph (Rolldown's known miss), 30 s otherwise (a busy Mac's patch took 13 s; the full build started at
// 5 s reloaded the islands and lost their state).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/dev-env-reload.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { lostAfter } from '../islands-dev.ts';
import { watchSequence, within } from './within.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-der-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('dev: an .env save that changes a NEXT_PUBLIC_ value builds the islands again with it', async (t) => {
  watchSequence(t);
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'project-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"der","private":true}\n');
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/a.tsx'), '"use client";\nexport default function A() { return <b>{process.env.NEXT_PUBLIC_DER_VALUE ?? "unset"}</b>; }\n');
  fs.writeFileSync(path.join(dir, '.env.local'), 'NEXT_PUBLIC_DER_VALUE=der-one\nDER_SERVER_ONLY=a\n');
  const outFile = path.join(dir, '.next-native', 'islands.js');
  let rebuilt: (r: { ok: boolean; error?: string }) => void = () => {};
  let envChanged: (names: string[]) => void = () => {};
  let bundles = 0, changes = 0;
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true,
    onRebuild: (r) => { bundles++; rebuilt(r); }, onEnvChange: (names) => { changes++; envChanged(names); } });
  const next = <T,>(set: (f: (v: T) => void) => void) => new Promise<T>((resolve) => set(resolve));
  const bundle = () => fs.readFileSync(outFile, 'utf8');
  try {
    assert.ok(w.ok, w.error);
    assert.ok(bundle().includes('der-one'), 'the first bundle inlines the .env value');

    // the value changed: a new bundle with it
    const names = next<string[]>((f) => (envChanged = f));
    const r = next<{ ok: boolean; error?: string }>((f) => (rebuilt = f));
    fs.writeFileSync(path.join(dir, '.env.local'), 'NEXT_PUBLIC_DER_VALUE=der-two\nDER_SERVER_ONLY=a\n');
    assert.deepEqual(await within(names, 60, 'no env change after the .env save'), ['NEXT_PUBLIC_DER_VALUE']);
    const built = await within(r, 180, 'no bundle after the .env save');
    assert.ok(built.ok, built.error);
    assert.ok(bundle().includes('der-two') && !bundle().includes('der-one'), 'the new bundle inlines the new value');

    // a variable client code does not inline: nothing to build
    const before = { bundles, changes };
    fs.writeFileSync(path.join(dir, '.env.local'), 'NEXT_PUBLIC_DER_VALUE=der-two\nDER_SERVER_ONLY=b\n');
    await new Promise((res) => setTimeout(res, 3000));
    await within(w.latest!(), 60, 'the engine did not settle');
    assert.deepEqual({ bundles, changes }, before, 'a server-only variable builds nothing');
  } finally {
    await within(w.close!(), 60, 'the watcher did not close');
  }
});

test('dev: a save unreported for 5 s counts as missed only near a patch that grew the graph', () => {
  assert.equal(lostAfter(100_000, 99_000), 5000, 'saved 1 s after a graph-growing patch');
  assert.equal(lostAfter(100_000, 102_000), 5000, 'the growing patch came 2 s after the save');
  assert.equal(lostAfter(100_000, 0), 30_000, 'no growing patch this session');
  assert.equal(lostAfter(100_000, 60_000), 30_000, 'the last one was 40 s before');
});

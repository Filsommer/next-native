// react-compiler-pool: a cold build's misses compile on the pool's threads (react-compiler.ts); a save's miss or two while no
// thread is alive (a Fast Refresh save more than IDLE_MS after the last compile) compiles on the calling thread: a new thread
// loads Babel and the plugin first, and a save's patch took 240-300 ms instead of 40-60 ms (edge-cold-dev-build skeptic).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/react-compiler-pool.test.ts
import assert from 'node:assert/strict';
import diagnostics from 'node:diagnostics_channel';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { reactCompiler } from '../react-compiler.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-rcp-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('React Compiler: the misses of a save compile on this thread, a burst on the pool', async (t) => {
  if (os.availableParallelism() < 3) return t.skip('a pool of one thread at most here');
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'));
  fs.writeFileSync(path.join(tmp, 'package.json'), '{ "name": "rcp", "private": true }\n');
  fs.writeFileSync(path.join(tmp, 'next-native.config.json'), '{ "reactCompiler": true }\n');
  let started = 0;
  const count = () => started++;
  diagnostics.subscribe('worker_threads', count);
  t.after(() => diagnostics.unsubscribe('worker_threads', count));
  const plugin = reactCompiler(tmp, 'dev', false) as unknown as {
    buildStart(): Promise<void>; transform: { handler(code: string, id: string): Promise<{ code: string } | null> } };
  await plugin.buildStart();
  const component = (n: number) => `"use client";\nexport default function C${n}({ a }: { a: string }) { return <b>{a + ${n}}</b>; }\n`;
  const compiled = (out: { code: string } | null) => Boolean(out?.code.includes('react/compiler-runtime'));

  // a save: one miss, no thread alive; a second right after it (a save of two modules)
  assert.ok(compiled(await plugin.transform.handler(component(1), path.join(tmp, 'app/c1.tsx'))));
  assert.ok(compiled(await plugin.transform.handler(component(2), path.join(tmp, 'app/c2.tsx'))));
  assert.equal(started, 0, 'no thread started for a save');
  // a cold build: many misses at once
  const outs = await Promise.all([3, 4, 5, 6, 7, 8].map((n) => plugin.transform.handler(component(n), path.join(tmp, `app/c${n}.tsx`))));
  assert.ok(outs.every(compiled));
  assert.ok(started > 0, 'a burst of misses goes to the pool');
});

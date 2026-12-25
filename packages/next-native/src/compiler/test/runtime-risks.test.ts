import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bundle } from './runtime-risks/build.ts';

for (const mode of ['production', 'development']) {
  test(`${mode}: parked page collection and provider Promise interop`, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-risks-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'stress.cjs');
    await bundle(file, mode, true);
    // V8's background optimizer can hold weak samples across all three forced collections.
    // Keep optimization enabled but finish each compilation synchronously in this fixture.
    const output = execFileSync(process.execPath, ['--expose-gc', '--no-concurrent-recompilation', file], { encoding: 'utf8', timeout: 30000 });
    assert.match(output, /runtime risks passed/);
  });
}

// devicemotion / deviceorientation (src/runtime/web/motion.js) in JavaScriptCore over a fake native: Chrome's flow
// (Android: events at once, rounding, Euler angles, the 0.1° threshold, sensors stop with the last listener) and
// Safari's (iOS: requestPermission needs a user gesture, nothing starts before "granted").
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/motion.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-motion-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function bundle() {
  const outFile = path.join(tmp, 'fixtures.js');
  if (fs.existsSync(outFile)) return outFile;
  const r = await buildIslands({ projectDir: FIXTURES, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  return outFile;
}

for (const platform of ['android', 'ios']) {
  test(`motion events as ${platform === 'ios' ? 'Safari' : 'Chrome'} fires them (fake ${platform} native)`, async () => {
    const file = await bundle();
    const scenario = path.join(tmp, `motion-${platform}.js`);
    fs.writeFileSync(scenario, `globalThis.__fakeGate = ${platform === 'ios'};\n` + fs.readFileSync(new URL('./jsc/motion.js', import.meta.url), 'utf8'));
    const r = runScenario(file, scenario, { NN_WEB_STORAGE: path.join(tmp, `storage-${platform}`) });
    assert.ok(r.ok, r.output);
    assert.doesNotMatch(r.output, /FAIL/);
    assert.match(r.output, platform === 'ios' ? /PASS iOS: requestPermission outside a gesture: NotAllowedError/ : /PASS 90° about z: alpha 90/);
  });
}

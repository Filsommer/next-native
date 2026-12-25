// exact-rules (item 6): the curated package lists stay overrides with the versions they were verified with;
// `next-native check` warns when the app's installed version is outside (verified.ts).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/verified.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DOM_OPTIONAL } from '../dom.ts';
import { browserPackage } from '../instrumentation.ts';
import { inRange, VERIFIED, verifiedRangeWarnings } from '../verified.ts';

test('ranges: >=a <b, prereleases by their version', () => {
  assert.equal(inRange('1.396.2', '>=1.396.2 <2'), true);
  assert.equal(inRange('1.457.12', '>=1.396.2 <2'), true);
  assert.equal(inRange('2.0.0', '>=1.396.2 <2'), false);
  assert.equal(inRange('1.300.0', '>=1.396.2 <2'), false);
  assert.equal(inRange('0.27.20', '>=0.26.28 <0.28'), true);
  for (const { range } of Object.values(VERIFIED)) assert.doesNotThrow(() => inRange('1.0.0', range), range);
});

test('every versioned entry is one its list names', () => {
  const sdk = browserPackage();
  for (const [name, { rule }] of Object.entries(VERIFIED)) {
    if (rule.includes('BROWSER_SDKS')) assert.ok(sdk(`/a/node_modules/${name}/dist/index.js`), `${name}: BROWSER_SDKS`);
    if (rule.includes('DOM_OPTIONAL')) assert.ok(DOM_OPTIONAL.test(name), `${name}: DOM_OPTIONAL`);
  }
});

test('next-native check warns for a curated package outside the verified versions (fails on MAIN: no such warning)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-verified-'));
  try {
    const install = (name: string, version: string) => {
      fs.mkdirSync(path.join(dir, 'node_modules', name), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
    };
    install('posthog-js', '1.400.0');
    install('react-hook-form', '8.0.0');
    install('left-pad', '1.3.0');
    const app = path.join(dir, 'apps/web');
    fs.mkdirSync(app, { recursive: true }); // (a workspace: packages hoisted to the root)
    const warnings = verifiedRangeWarnings(app);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.match(warnings[0], /^react-hook-form 8\.0\.0 is outside the versions next-native verified \(>=7\.62\.0 <8\): natively it takes its no-DOM path \(dom\.ts/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// exact-rules fix (the skeptic's 2.2; fails before: the range started at 7.71.1): the corpus's shadcn/ui v4 installs
// react-hook-form 7.62.0 and runs its forms natively; check does not warn on it
test('react-hook-form 7.62.0 (the corpus\'s shadcn/ui v4) is in the verified range: no warning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-verified-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules/react-hook-form'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/react-hook-form/package.json'), JSON.stringify({ name: 'react-hook-form', version: '7.62.0' }));
    assert.deepEqual(verifiedRangeWarnings(dir), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

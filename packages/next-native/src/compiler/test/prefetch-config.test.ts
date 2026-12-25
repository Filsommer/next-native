// next-native.config.json `prefetch` (tab-prepare-switch): links prefetch by default as next/link does, tabs are made
// ahead only when the app opts in; the manifest carries the setting only when it is not the default.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prefetchPolicy, readConfig } from '../index.ts';

test('prefetchPolicy: defaults links on, tabs off; each field on its own; a wrong shape warns and keeps the defaults', () => {
  const warnings: string[] = [];
  const warn = (m: string) => { warnings.push(m); };
  assert.deepEqual(prefetchPolicy(undefined, warn), { links: true, tabs: false }, 'unset: as next/link on the web, no tab made ahead');
  assert.deepEqual(prefetchPolicy({ tabs: true }, warn), { links: true, tabs: true });
  assert.deepEqual(prefetchPolicy({ links: false }, warn), { links: false, tabs: false });
  assert.deepEqual(prefetchPolicy({ links: false, tabs: true }, warn), { links: false, tabs: true }, 'tabs do not depend on links');
  assert.deepEqual(warnings, []);
  assert.deepEqual(prefetchPolicy(false, warn), { links: true, tabs: false });
  assert.deepEqual(prefetchPolicy({ tabs: 'yes', link: false }, warn), { links: true, tabs: false });
  assert.equal(warnings.length, 3, warnings.join('\n'));
  assert.match(warnings[0], /prefetch: false is not an object/);
  assert.match(warnings[1], /prefetch\.tabs: "yes" is not true or false/);
  assert.match(warnings[2], /prefetch\.link: unknown field/);
});

test('readConfig: prefetch read from the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-prefetch-config-'));
  try {
    assert.deepEqual(readConfig(dir).prefetch, { links: true, tabs: false });
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ prefetch: { tabs: true } }));
    assert.deepEqual(readConfig(dir).prefetch, { links: true, tabs: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

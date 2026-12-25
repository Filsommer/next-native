// next-native.config.json `presentation` (SPEC §10.1): web-faithful by default, the system presentations opt-in.
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import { presentationDefaults, readConfig } from '../config.ts';

test('virtualList distinguishes explicit auto from missing legacy config and warns on invalid values', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nn-list-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(readConfig(dir).virtualList, undefined);
  for (const virtualList of ['auto', 'on', 'off', true]) {
    writeFileSync(join(dir, 'next-native.config.json'), JSON.stringify({ virtualList }));
    assert.equal(readConfig(dir).virtualList, virtualList === true ? undefined : virtualList);
  }
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /virtualList/);
});

test('presentation: one value for every overlay, or per overlay; system is a value; unknown ones are reported', () => {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  assert.deepEqual(presentationDefaults(undefined, warn), {}, 'unset: the defaults (the app\'s markup)');
  assert.deepEqual(presentationDefaults('system', warn),
    { popover: 'system', dialog: 'system', drawer: 'system', tooltip: 'system' }, 'app-wide');
  assert.deepEqual(presentationDefaults('auto', warn), {}, 'auto is the default');
  assert.deepEqual(presentationDefaults({ menu: 'system', dialog: 'inline', tooltip: 'none' }, warn), { dialog: 'inline', tooltip: 'none' });
  assert.deepEqual(presentationDefaults({ select: 'menu', menu: 'sheet' }, warn), {});
  assert.deepEqual(presentationDefaults('menu', warn), {});
  assert.equal(warnings.length, 3);
  for (const warning of warnings) assert.match(warning, /Native Select/);
  warnings.length = 0;
  assert.deepEqual(presentationDefaults('native', warn), {});
  assert.deepEqual(presentationDefaults({ sheet: 'system', menu: 'uimenu' }, warn), {});
  assert.equal(warnings.length, 3, warnings.join('\n'));
  assert.match(warnings[0], /presentation: unknown presentation "native"/);
});

// The demo's /base-ui-lab and the Shop are labs/benchmarks of the system presentations (the lab's texts, SheetsTests
// testBaseUILab, BigScreenTests testBookPosture, the Shop's overlay marks and Expo twin): both opt in app-wide.
test('presentation: the demo and the Shop opt in to the system presentations', () => {
  for (const app of ['apps/demo', 'examples/shop']) {
    if (!existsSync(new URL(`../../../../../${app}/`, import.meta.url))) continue; //: not in the public export
    const config = JSON.parse(readFileSync(new URL(`../../../../../${app}/next-native.config.json`, import.meta.url), 'utf8'));
    assert.equal(config.presentation, 'system', `${app}/next-native.config.json "presentation"`);
  }
});

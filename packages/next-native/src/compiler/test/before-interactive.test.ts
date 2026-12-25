// next-conformance-6: next/script beforeInteractive scripts run in the islands' JS context as Next's app-bootstrap
// loadScriptsInSequence runs them in Chrome 157 (runtime/islands.js `beforeInteractive`; scenarios
// jsc/before-interactive*.js). Fails on MAIN (nothing ran) and on the branch's first cut (a failed load, a non-JS type,
// a mismatched integrity all ran on).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-before-interactive-'));
const outFile = path.join(tmp, 'fixtures.js');
const devFile = path.join(tmp, 'fixtures.dev.js');
before(async () => {
  for (const [file, mode] of [[outFile, 'release'], [devFile, 'dev']] as const) {
    const r = await buildIslands({ projectDir: FIXTURES, outFile: file, mode });
    assert.ok(r.ok, r.error);
  }
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

for (const [name, file] of [
  ['inline and src scripts run in order before the first island renders; a mismatched integrity stops the rest', 'before-interactive.js'],
  ['a src that fails to load stops every later script', 'before-interactive-failed-load.js'],
  ['leaving a document while its src loads isolates the next boot and allows a retry', 'before-interactive-navigation.js'],
  ['a committed server-only document retires the previous script, including after a Back preview', 'before-interactive-server-document.js'],
  ['a src whose type is not JavaScript never runs and stops the rest', 'before-interactive-typed-src.js'],
  // inline-scripts-and-roots: the server markup's own inline scripts (the docs' theme script), before these
  ['inline <script>s in the server markup run first, once per document (head, body)', 'inline-scripts.js'],
  // runtime-script-ui fix: one document's repeated scripts each run; only another document skips what ran
  ['a document\'s repeated scripts each run; another document skips what ran', 'inline-scripts-repeated.js'],
  // and on a page without islands: the native side starts JS and calls __nnBoot (NNHeadItem.runsScripts)
  ['a page without islands runs them too (__nnBoot), once per document', 'inline-scripts-no-islands.js'],
  // edge-blockers-8-12: `document.location` is the window's Location (DataDome's tags.js threw without it)
  ['a script reads document.location, URL and domain', 'before-interactive-location.js'],
]) {
  test(`next/script beforeInteractive: ${name}`, () => {
    const s = runScenario(outFile, file, { NN_WEB_STORAGE: path.join(tmp, 'storage-' + file) });
    assert.ok(s.ok, s.output);
  });
}

// edge-blockers-8-12 (Edge blocker 10): React's dev build checks that a component that suspended on use() calls use()
// again when it renders after the load
test('next/script beforeInteractive (dev): the island that waited for a src calls use() again, no React error', () => {
  const s = runScenario(devFile, 'before-interactive-use.js', { NN_WEB_STORAGE: path.join(tmp, 'storage-use') });
  assert.ok(s.ok, s.output);
});

test('next/script beforeInteractive (dev): a navigation can interrupt a pending script', () => {
  const s = runScenario(devFile, 'before-interactive-navigation.js', { NN_WEB_STORAGE: path.join(tmp, 'storage-interrupt') });
  assert.ok(s.ok, s.output);
});


test('next/script beforeInteractive (dev): a navigation without client components can interrupt a pending script', () => {
  const s = runScenario(devFile, 'before-interactive-server-document.js', { NN_WEB_STORAGE: path.join(tmp, 'storage-server-interrupt') });
  assert.ok(s.ok, s.output);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webMime } from '../dev/companion.ts';

test('web assets keep strict module and streaming WASM types', () => {
  for (const worker of ['maplibre-gl-worker-xyz.mjs', 'pdf.worker.min-CIqJB0yW.mjs', 'worker.js'])
    assert.equal(webMime('web/assets/' + worker), 'text/javascript');
  assert.equal(webMime('web/assets/parser.wasm'), 'application/wasm');
  assert.equal(webMime('web/assets/file.mjs.bin'), 'application/octet-stream');
});

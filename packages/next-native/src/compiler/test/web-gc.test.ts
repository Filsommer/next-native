// Web APIs of the islands runtime that rely on garbage collection, in Node with stub natives (the JavaScriptCore
// harness cannot force a collection).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/web-gc.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;

test('fetch: a response whose body is never read is released, in JS and native', async () => {
  const aborted: number[] = [];
  const g = globalThis as Record<string, unknown>;
  g.__nnWeb = {
    fetch(id: number, _method: string, url: string) {
      setTimeout(() => (g.__nnWebFetchHead as (...a: unknown[]) => void)(id, 200, url, false, []));
    },
    fetchAbort: (id: number) => aborted.push(id),
    fetchRead() {},
    utf8Encode: (s: string) => new TextEncoder().encode(s),
    utf8Decode: (b: Uint8Array) => new TextDecoder().decode(b),
  };
  const { fetch } = await import('../../runtime/web/fetch.js');
  // status-only checks, as `if (!r.ok) throw …` code and sendBeacon do
  for (let i = 0; i < 50; i++) assert.ok((await fetch('https://example.test/a', { method: 'POST', body: 'x' })).ok);
  for (let i = 0; i < 20 && aborted.length < 49; i++) {
    gc();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(aborted.length >= 49, `native dropped ${aborted.length} of 50 unread responses`);
});

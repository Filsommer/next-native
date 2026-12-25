// Shared-JS halves of twin divergences found by twin-parity-code-read: the web
// runtime in Node with stub natives answering as each twin does.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/twin-parity-web.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

const g = globalThis as Record<string, unknown>;
const IOS = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_4 like Mac OS X) AppleWebKit/605.1.15', platform: 'iPhone', languages: ['en-US'], hardwareConcurrency: 6 };
const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro) AppleWebKit/537.36 Chrome/157.0.0.0 Mobile Safari/537.36', platform: 'Linux armv8l', languages: ['en-US'], hardwareConcurrency: 8 };

test('navigator.vendor: Safari\'s on iOS, Chrome\'s on Android (libraries sniff it for Safari)', async () => {
  const seen: string[] = [];
  for (const [info, want] of [[IOS, 'Apple Computer, Inc.'], [ANDROID, 'Google Inc.']] as const) {
    g.__nnWeb = { navigatorInfo: () => JSON.stringify(info) };
    const { Navigator } = await import(`../../runtime/web/navigator.js?${info.platform}`);
    seen.push(new Navigator().vendor);
    assert.equal(seen.at(-1), want, info.platform);
  }
});

test('fetch: HttpURLConnection\'s x-android-* bookkeeping headers and Set-Cookie never reach JS', async () => {
  g.__nnWeb = {
    fetch(id: number, _method: string, url: string) {
      setTimeout(() => (g.__nnWebFetchHead as (...a: unknown[]) => void)(id, 200, url, false, [
        'Content-Type', 'text/plain', 'X-Android-Sent-Millis', '1', 'X-Android-Received-Millis', '2',
        'X-Android-Response-Source', 'NETWORK 200', 'X-Android-Selected-Protocol', 'http/1.1', 'Set-Cookie', 'a=1', 'X-Custom', 'y']));
    },
    fetchAbort() {}, fetchRead() {},
    utf8Encode: (s: string) => new TextEncoder().encode(s),
    utf8Decode: (b: Uint8Array) => new TextDecoder().decode(b),
  };
  const { fetch } = await import('../../runtime/web/fetch.js');
  const r = await fetch('https://example.test/h', { method: 'HEAD' });
  assert.deepEqual([...r.headers.keys()], ['content-type', 'x-custom']);
});

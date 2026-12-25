// @next-native/core/platform/server (modules/platform/server.ts, docs/guides/web-and-app.md): the app's X-Next-Native
// header read from every kind of header source, the values the runtimes send (iOS NNRuntime.appHeader, Android
// NNRuntime.appHeader), spoofed / malformed values, and varyOnNative.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NATIVE_HEADER, isNativeRequest, nativeRequestInfo, parseNativeHeader, requestPlatform, varyOnNative } from '../../../modules/platform/server.ts';

const IOS = 'ios; app=1.2.0; build=42; os=26.4';
const ANDROID = 'android; app=1.2.0; build=42; os=16';

test('platform/server: the runtimes\' header values parse', () => {
  assert.deepEqual(parseNativeHeader(IOS), { platform: 'ios', app: '1.2.0', build: '42', os: '26.4' });
  assert.deepEqual(parseNativeHeader(ANDROID), { platform: 'android', app: '1.2.0', build: '42', os: '16' });
  // a build number that is not one integer (CFBundleVersion "1.2.3"), an OS patch version, extra spaces, case, keys added later
  assert.deepEqual(parseNativeHeader('iOS;app=2.0;build=1.2.3;os=27.0.1; abi=1'), { platform: 'ios', app: '2.0', build: '1.2.3', os: '27.0.1' });
  // missing values: null, the platform still known
  assert.deepEqual(parseNativeHeader('android'), { platform: 'android', app: null, build: null, os: null });
});

test('platform/server: anything else is web', () => {
  for (const v of [null, undefined, '', 'web', 'macos; app=1', 'iosx; app=1', 'NextNative', 'x'.repeat(300)]) {
    assert.equal(parseNativeHeader(v), null, String(v));
  }
  // values outside the token set (log injection, markup) are dropped, the platform kept
  assert.deepEqual(parseNativeHeader('ios; app=1.0\r\nX-Evil: 1; build=<b>; os=' + '9'.repeat(40)), { platform: 'ios', app: null, build: null, os: null });
});

test('platform/server: every header source', () => {
  const sources = [
    new Headers({ 'X-Next-Native': IOS }), // await headers() is a (read-only) Headers
    new Request('https://example.com/', { headers: { 'x-next-native': IOS } }), // a route handler's / proxy's request
    { headers: { 'x-next-native': IOS, host: 'example.com' } }, // Node's IncomingMessage
    { headers: { 'x-next-native': [IOS] } },
    { 'X-Next-Native': IOS }, // a plain record, any case
  ];
  for (const s of sources) {
    assert.equal(isNativeRequest(s), true);
    assert.equal(requestPlatform(s), 'ios');
    assert.equal(nativeRequestInfo(s)?.app, '1.2.0');
  }
  for (const s of [new Headers(), new Request('https://example.com/'), { headers: {} }, {}, null, undefined]) {
    assert.equal(isNativeRequest(s), false);
    assert.equal(requestPlatform(s), 'web');
  }
  assert.equal(NATIVE_HEADER, 'x-next-native');
});

test('platform/server: varyOnNative adds the header to Vary once', () => {
  const r = new Response('x', { headers: { vary: 'rsc, next-router-state-tree' } });
  assert.equal(varyOnNative(r), r);
  assert.equal(r.headers.get('vary'), 'rsc, next-router-state-tree, X-Next-Native');
  varyOnNative(r);
  assert.equal(r.headers.get('vary'), 'rsc, next-router-state-tree, X-Next-Native');
  assert.equal(varyOnNative(new Response('x')).headers.get('vary'), 'X-Next-Native');
  assert.equal(varyOnNative(new Response('x', { headers: { vary: '*' } })).headers.get('vary'), '*');
});

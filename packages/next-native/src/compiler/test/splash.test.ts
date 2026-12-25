// next-native/splash (SPEC §4.13): a Splash.Root the root layout renders is a native builtin (the module map and the
// islands registry never make it an island); its islands twin (parts.native.tsx) is not.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/splash.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rendersNatively } from '../client-modules.ts';
import { SPLASH_PARTS } from '../module-map.ts';

test('server-rendered Splash.Root is a native builtin, never an island', () => {
  for (const key of ['[project]/packages/next-native/src/splash/parts.tsx', '[project]/node_modules/@next-native/core/src/splash/parts.tsx', '[@nextNative]/src/splash/parts.tsx',
    // the installed package ships the compiled parts.js (bin/pack.mjs)
    '[project]/node_modules/@next-native/core/src/splash/parts.js']) {
    assert.ok(SPLASH_PARTS.test(key) && rendersNatively(key), key);
  }
  assert.ok(!rendersNatively('[project]/packages/next-native/src/splash/parts.native.tsx'));
  assert.ok(!SPLASH_PARTS.test('[project]/app/splash/parts.tsx'));
});

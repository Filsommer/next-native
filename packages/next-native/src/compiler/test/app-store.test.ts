// @next-native/core/app-store (modules/app-store): the web build (a browser
// has no store prompt nor system settings; a next-native web island calls the native AppStore module), the islands
// build's calls, and what an Android release links for requestReview (Play In-App Review only when the bundle calls
// it: compiler/native-use.ts `review`, cli/android/play-review.ts). The native modules run on a simulator / emulator
// (the report's §3).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/app-store.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { nativeUse } from '../native-use.ts';
import { linksPlayReview, PLAY_REVIEW_ARTIFACTS, PLAY_REVIEW_KOTLIN, playReviewPackage } from '../../cli/android/play-review.ts';

const g = globalThis as unknown as Record<string, unknown>;
const web = await import('../../../modules/app-store/index.web.ts');
const native = await import('../../../modules/app-store/index.native.ts');

test('app-store web: requestReview resolves false, storeUrl null, openSettings rejects E_UNAVAILABLE (browser and server)', async () => {
  for (const win of [{}, undefined]) {
    if (win) g.window = win;
    try {
      assert.equal(await web.requestReview(), false);
      assert.equal(await web.storeUrl(), null);
      await assert.rejects(web.openSettings(), (e: Error & { code?: string }) => e.code === 'E_UNAVAILABLE' && /system settings/.test(e.message));
    } finally {
      delete g.window;
    }
  }
});

test('app-store: a web island and the islands bundle call the native AppStore module', async () => {
  for (const [impl, install] of [[web, (b: unknown) => { g.window = { __nnModules: b }; }], [native, (b: unknown) => { g.__nnModules = b; }]] as const) {
    const calls: string[][] = [];
    const answers: Record<string, unknown> = { requestReview: true, storeUrl: 'https://apps.apple.com/app/id123', openSettings: null };
    install({ call: async (m: string, f: string, ...a: string[]) => { calls.push([m, f, ...a]); return answers[f]; } });
    try {
      assert.equal(await impl.requestReview(), true);
      assert.equal(await impl.storeUrl(), 'https://apps.apple.com/app/id123');
      assert.equal(await impl.openSettings(), undefined);
      answers.requestReview = false;
      answers.storeUrl = null;
      assert.equal(await impl.requestReview(), false);
      assert.equal(await impl.storeUrl(), null);
      assert.deepEqual(calls.map((c) => c.join('.')), ['AppStore.requestReview', 'AppStore.storeUrl', 'AppStore.openSettings', 'AppStore.requestReview', 'AppStore.storeUrl']);
    } finally {
      delete g.window;
      delete g.__nnModules;
    }
  }
  // a native failure keeps its code
  g.__nnModules = { call: async () => { throw Object.assign(new Error('the Settings app did not open'), { code: 'E_OPEN' }); } };
  try {
    await assert.rejects(native.openSettings(), (e: Error & { code?: string }) => e.code === 'E_OPEN');
  } finally {
    delete g.__nnModules;
  }
});

test('an Android release links Play In-App Review only when its bundle calls requestReview; debug shells never', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-app-store-'));
  const bundle = path.join(dir, 'bundle');
  const use = (js: string) => {
    fs.mkdirSync(path.join(bundle, 'islands'), { recursive: true });
    fs.writeFileSync(path.join(bundle, 'islands/x.js'), js);
    return nativeUse(dir, bundle);
  };
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    // minified as the islands bundle has it: each export its own method name
    const review = use('const c=e=>globalThis.__nnModules.call(`AppStore`,e),r=async()=>await c(`requestReview`)===!0,o=async()=>{await c("openSettings")}');
    assert.ok(review.calls('AppStore') && review.review);
    const settings = use('const c=e=>globalThis.__nnModules.call("AppStore",e),o=async()=>{await c("openSettings")}');
    assert.ok(settings.calls('AppStore') && !settings.review, 'openSettings / storeUrl alone: no Play library');
    assert.ok(!use('jsx("p",{children:"requestReview"})').review, 'the word without the module');
    assert.equal(linksPlayReview('release', review), true);
    assert.equal(linksPlayReview('release', settings), false);
    assert.equal(linksPlayReview('release', undefined), true, 'no bundle read: every module, as native-use.ts');
    assert.equal(linksPlayReview('debug', review), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const pkg = playReviewPackage();
  assert.equal(pkg.android.maven.length, 23);
  assert.equal(new Set(PLAY_REVIEW_ARTIFACTS.map(([n]) => n)).size, 23, 'one file per name');
  assert.ok(pkg.android.maven.every((a) => /^https:\/\/dl\.google\.com\//.test(a.url ?? '') && /^[0-9a-f]{64}$/.test(a.sha256) && a.url!.endsWith(`/${a.name}`)));
  assert.ok(fs.existsSync(pkg.android.proguard!) && PLAY_REVIEW_KOTLIN.every((f) => fs.existsSync(f)));
  assert.match(fs.readFileSync(pkg.android.proguard!, 'utf8'), /-keep class dev\.nextnative\.modules\.appstore\.NNPlayReview \{ public <init>\(\); \}/);
  // the glue is no module of its own: Android discovery reads modules/<name>/android/*.kt, not play/
  assert.doesNotMatch(fs.readFileSync(PLAY_REVIEW_KOTLIN[0], 'utf8'), /NNModule\b/);
});

test('Play In-App Review pins the files @next-native/push pins (an app with both links each once)', () => {
  const push = JSON.parse(fs.readFileSync(new URL('../../../../push/native/android/artifacts.json', import.meta.url), 'utf8')) as { url: string; sha256: string }[];
  const pushed = new Map(push.map((a) => [path.basename(a.url), a.sha256]));
  const own = PLAY_REVIEW_ARTIFACTS.filter(([n]) => !pushed.has(n)).map(([n]) => n);
  assert.deepEqual(own, ['review-2.0.2.aar', 'core-common-2.0.4.aar']);
  for (const [n, , sha] of PLAY_REVIEW_ARTIFACTS) if (pushed.has(n)) assert.equal(sha, pushed.get(n), n);
});

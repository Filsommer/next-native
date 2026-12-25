// antigravity-security, the Android runtime's findings whose code
// needs a device to run: the source's shape, as security.test.ts F4 / F5 check it. The behaviour of the pure parts is
// android/tests/kotlin/OriginTests.kt (H6, M5, M17) and android/tests/host-dom/JniGuards.kt (H10).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const src = (f: string) => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8');
const K = 'android/runtime/kotlin/dev/nextnative/';

test('H6: a picker app\'s answer is read only as another app\'s content:// URI (files picker and the camera\'s library)', () => {
  const pickers = src(`${K}forms/NNPickers.kt`);
  const getContent = pickers.split('Intent(Intent.ACTION_GET_CONTENT)')[1]?.split('if (!started)')[0] ?? '';
  assert.match(getContent, /uris\.retainAll \{ NNFileProvider\.foreignDocument\(activity, it\) \}/);
  assert.match(pickers, /val fileName = dev\.nextnative\.model\.NNOrigin\.pickedFileName\(/);
  const camera = src('modules/camera/android/CameraModule.kt').split('private fun pick(')[1]?.split('private fun finish(')[0] ?? '';
  assert.match(camera, /\?\.takeIf \{ NNFileProvider\.foreignDocument\(context\.context, it\) \}/);
  assert.match(src(`${K}runtime/NNFileProvider.kt`), /resolveContentProvider\(a, PackageManager\.MATCH_DISABLED_COMPONENTS\)/);
});

test('M5: media sources by scheme in any case; the fallback plays http(s) and data: only', () => {
  const media = src(`${K}render/NNMedia.kt`);
  assert.doesNotMatch(media, /url\.startsWith\("(file|asset|blob):"\)/);
  assert.match(media, /if \(scheme != "http" && scheme != "https" && scheme != "data"\) throw java\.io\.FileNotFoundException/);
});

test('M8: the exported activity takes the benches\' A/B extras only in builds with diagnostics', () => {
  const main = src(`${K}runtime/MainActivity.kt`);
  const at = main.indexOf('if (NNDiagnostics.ON) {\n            if (intent?.getBooleanExtra("NNPrefetch"');
  const gated = at < 0 ? undefined : main.slice(at, main.indexOf('\n        }\n', at));
  assert.ok(gated, 'the A/B block is inside `if (NNDiagnostics.ON)`');
  for (const extra of ['NNSegmentNavigation', 'NNPrefetchBytes', 'NNViewTransitions', 'NNVTBack']) assert.ok(gated.includes(`"${extra}"`), extra);
  for (const extra of ['NNPrefetch', 'NNSegmentNavigation', 'NNPrefetchBytes', 'NNViewTransitions', 'NNVTBack', 'NNVirtualization']) {
    const reads = main.split('\n').filter((l) => l.includes(`Extra("${extra}"`));
    assert.ok(reads.length > 0, extra);
    for (const l of reads) assert.ok(gated.includes(l.trim()) || l.includes('NNDiagnostics.ON &&'), `${extra} read outside the gate: ${l.trim()}`);
  }
});

test('M17: release logs keep no URL query (NNNavigator.view, NNUniversalLinks, NNImages)', () => {
  const view = src(`${K}app/NNNavigator.kt`).split('private fun view(a: Activity, url: String)')[1]?.split('\n    }\n')[0] ?? '';
  assert.match(view, /Log\.w\(TAG, "cannot open \$\{dev\.nextnative\.model\.NNOrigin\.redacted\(url\)\}/);
  const links = src(`${K}app/NNUniversalLinks.kt`);
  assert.doesNotMatch(links, /Log\.w\([^)]*\$url/);
  const images = src(`${K}render/NNImages.kt`);
  assert.doesNotMatch(images, /Log\.w\("next-native", "image \$source/);
  assert.equal(images.split('NNOrigin.redacted("image $source').length - 1, 3);
});

test('L6: system sign-in opens https authorize URLs only; links never hand content: / intent: to another app', () => {
  const openFor = src(`${K}app/NNSystemSignIn.kt`).split('fun openFor(')[1]?.split('\n    }\n')[0] ?? '';
  assert.match(openFor, /if \(!url\.startsWith\("https:\/\/", ignoreCase = true\)\) return null/);
  assert.match(src(`${K}app/NNNavigator.kt`), /setOf\("javascript", "data", "blob", "about", "file", "content", "intent"\)\) return/);
});

test('M11: nn_js_host.c: no FindClass per upcall, no allocation inside GetStringCritical, zs_put\'s doubling ends', () => {
  const host = src('android/runtime/js/nn_js_host.c');
  const args = host.split('static jobjectArray java_args(')[1]?.split('\n}\n')[0] ?? '';
  assert.doesNotMatch(args, /FindClass/);
  const utf8 = host.split('static char* utf8_of(')[1]?.split('\n}\n')[0] ?? '';
  assert.ok(utf8.indexOf('malloc(') < utf8.indexOf('GetStringCritical('), 'malloc before the critical section');
  assert.match(host, /while \(cap < need\) cap = cap > SIZE_MAX \/ 2 \? need : cap \* 2;/);
});

test('L9: NN_CANVAS_LIGHT / NN_CANVAS_DARK are aapt2 colours, never markup in values/*.xml', async () => {
  const { colorsXml } = await import('../../../android/scripts/build-direct.mjs');
  assert.equal(typeof colorsXml, 'function');
  assert.match(colorsXml('#FFFFFFFF', '#000')['values/nn_colors.xml'], /<color name="nn_canvas">#FFFFFFFF<\/color>/);
  for (const bad of ['#FFF</color><string name="x">y</string><color name="z">#FFF', 'red', '#12345', '', '#GGGGGG']) {
    assert.throws(() => colorsXml(bad, '#000'), /is not a #rrggbb colour/, bad);
  }
});

test('web island file inputs use the system picker and reject private or stale results', () => {
  const chrome = src(`${K}js/NNGeolocation.kt`).split('override fun onShowFileChooser(')[1]?.split('override fun ')[0] ?? '';
  assert.match(chrome, /!NNWebIslands\.admits\(view\)/);
  assert.match(chrome, /NNActivityResults\.start\(params\.createIntent\(\)\)/);
  assert.match(chrome, /NNWebIslands\.admits\(view\).*FileChooserParams\.parseResult/);
  assert.match(chrome, /filter \{ NNFileProvider\.foreignDocument\(view\.context, it\) \}/);
  assert.match(chrome, /callback\.onReceiveValue\(.*takeIf/);
});

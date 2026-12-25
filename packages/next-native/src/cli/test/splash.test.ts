// The splash screen (src/cli/splash.ts, SPEC §4.12): manifest + config → what both shells build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { themesXml } from '../../../android/scripts/build-direct.mjs';
import type { Project } from '../project.ts';
import { imageSizeOf } from '../util/png.ts';
import { macOnly, solidPng } from './host.ts';
import { cssColor, manifestIcon, resolveSplash, runtimeSettings, usesSplashRoot, writeAndroidSplash, writeIosSplash, type SplashConfig } from '../splash.ts';

/** An app dir with public/logo.png (w × h px), a static app/manifest.json and next-native.config.json's `splash`. */
function app(o: { manifest?: Record<string, unknown> | null; splash?: SplashConfig; w?: number; h?: number } = {}): Project {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-splash-'));
  fs.mkdirSync(path.join(dir, 'public'));
  fs.mkdirSync(path.join(dir, 'app'));
  const png = path.join(dir, 'public/logo.png');
  fs.writeFileSync(png, solidPng(o.w ?? 360, o.h ?? 360));
  if (o.manifest !== null) {
    fs.writeFileSync(path.join(dir, 'app/manifest.json'), JSON.stringify(o.manifest ?? {
      name: 'X', background_color: 'white', icons: [{ src: '/small.png', sizes: '48x48' }, { src: '/logo.png', sizes: '512x512', purpose: 'any' }, { src: '/m.png', sizes: '1024x1024', purpose: 'maskable' }],
    }));
  }
  const config = { name: 'X', ios: { bundleId: 'x', teamId: null, minIOS: '17.0' }, serverUrl: null, initialRoute: '/', splash: o.splash };
  return { dir, config, appName: 'X', out: path.join(dir, '.next-native') };
}

test('cssColor: any CSS colour as #RRGGBBAA', () => {
  assert.equal(cssColor('white'), '#FFFFFFFF');
  assert.equal(cssColor('#abc'), '#AABBCCFF');
  assert.equal(cssColor('rgb(10 20 30 / 50%)'), '#0A141E80');
  assert.equal(cssColor('oklch(70% 0.1 200)'), '#40B1B7FF');
  assert.equal(cssColor('nope'), null);
  assert.equal(cssColor('red;}a{color:blue'), null);
});

test('resolveSplash: nothing configured and no manifest → nothing (the shells build as before)', () => {
  const s = resolveSplash(app({ manifest: null }), () => {});
  assert.equal(s.background, null);
  assert.equal(s.image, null);
  assert.equal(s.overlay, false);
  assert.equal(runtimeSettings(s), null);
  assert.deepEqual(writeIosSplash(s, path.join(os.tmpdir(), `nn-splash-ios-${process.pid}`)), { plist: '<key>UILaunchScreen</key><dict/>', xcassets: null, files: null });
  assert.equal(writeAndroidSplash(s, path.join(os.tmpdir(), `nn-splash-and-${process.pid}`)), null);
});

test('resolveSplash: the manifest is the default (background_color, the largest "any" raster icon)', () => {
  const p = app();
  assert.equal(manifestIcon(p.dir, JSON.parse(fs.readFileSync(path.join(p.dir, 'app/manifest.json'), 'utf8'))), path.join(p.dir, 'public/logo.png'));
  const s = resolveSplash(p, () => {});
  assert.deepEqual(s.background, { light: '#FFFFFFFF', dark: '#FFFFFFFF' });
  assert.equal(s.image?.light, path.join(p.dir, 'public/logo.png'));
  assert.equal(s.image?.width, 120);
  assert.equal(s.until, 'first-frame');
  assert.equal(s.overlay, false);
});

test('the manifest\'s theme_color is the app\'s accent (the update UIs): opaque #RRGGBB, Info.plist NNAccentColor, Android nn_accent, alone too', () => {
  const p = app({ manifest: { name: 'X', theme_color: 'rgb(232 89 12 / 50%)' } });
  const s = resolveSplash(p, () => {});
  assert.equal(s.accent, '#E8590C');
  assert.equal(s.background, null);
  assert.deepEqual(writeIosSplash(s, path.join(p.out, 'ios/splash')), { plist: '<key>UILaunchScreen</key><dict/><key>NNAccentColor</key><string>#E8590C</string>', xcassets: null, files: null });
  const dir = writeAndroidSplash(s, path.join(p.out, 'android/splash'))!;
  assert.match(fs.readFileSync(path.join(dir, 'values/nn_accent.xml'), 'utf8'), /<color name="nn_accent">#FFE8590C<\/color>/);
  assert.equal(resolveSplash(app({ manifest: { theme_color: 'nope' } }), () => {}).accent, null);
});

test('resolveSplash: config overrides, dark variants, image aspect, an intro makes an overlay (fade by default)', () => {
  const warnings: string[] = [];
  const p = app({ w: 400, h: 200, splash: { backgroundColor: { light: '#fff', dark: '#000' }, imageWidth: 100, animation: 'public/logo.png', until: 'content' } });
  const s = resolveSplash(p, (m) => warnings.push(m));
  assert.deepEqual(s.background, { light: '#FFFFFFFF', dark: '#000000FF' });
  assert.deepEqual([s.image?.width, s.image?.height], [100, 50]);
  assert.equal(s.animation?.kind, 'image');
  assert.equal(s.exit, 'fade');
  assert.equal(s.overlay, true);
  assert.deepEqual(runtimeSettings(s), { until: 'content', timeout: 3000, exit: 'fade', imageWidth: 100, imageHeight: 50, animation: 'image', animationWidth: 100 });
  assert.deepEqual(warnings, []);
  const more: string[] = []; // (deepEqual narrowed `warnings` to [])
  const bad = resolveSplash(app({ splash: { until: 'later' as unknown as 'content', animation: 'nope.json', timeout: -1 } }), (m) => more.push(m));
  assert.equal(bad.until, 'first-frame');
  assert.equal(bad.animation, null);
  assert.equal(more.length, 3);
});

test('writeIosSplash: an asset catalog (colour + @3x image, dark variants) and the Info.plist entries', { skip: macOnly }, () => {
  const p = app({ splash: { backgroundColor: { light: '#F5F3FF', dark: '#0B0B1A' }, image: { light: 'public/logo.png', dark: 'public/logo.png' }, exit: 'zoom' } });
  const s = resolveSplash(p, () => {});
  const w = writeIosSplash(s, path.join(p.out, 'ios/splash'));
  assert.match(w.plist, /^<key>UILaunchScreen<\/key><dict><key>UIColorName<\/key><string>NNSplashBackground<\/string><key>UIImageName<\/key><string>NNSplashImage<\/string><\/dict>/);
  assert.match(w.plist, /<key>NNSplash<\/key><dict><key>until<\/key><string>first-frame<\/string>.*<key>exit<\/key><string>zoom<\/string>/);
  const colors = JSON.parse(fs.readFileSync(path.join(w.xcassets!, 'NNSplashBackground.colorset/Contents.json'), 'utf8')).colors;
  assert.equal(colors[1].appearances[0].value, 'dark');
  assert.equal(colors[1].color.components.blue, '0.102');
  const images = JSON.parse(fs.readFileSync(path.join(w.xcassets!, 'NNSplashImage.imageset/Contents.json'), 'utf8')).images;
  assert.equal(images.length, 1, 'the same file for both: no dark variant');
  // 120 pt at @3x
  assert.match(execFileSync('sips', ['-g', 'pixelWidth', path.join(w.xcassets!, 'NNSplashImage.imageset', images[0].filename)], { encoding: 'utf8' }), /pixelWidth: 360/);
});

test('writeAndroidSplash: colours, the icon at its dp size in Android 12\'s 288 dp box, the API 29–30 window, the settings; themesXml reads them', () => {
  const p = app({ splash: { backgroundColor: { light: '#F5F3FF', dark: '#0B0B1A' }, imageWidth: 96, until: 'content', android: { brandingImage: 'public/logo.png' } } });
  const s = resolveSplash(p, () => {});
  const dir = writeAndroidSplash(s, path.join(p.out, 'android/splash'))!;
  const read = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');
  assert.match(read('values/nn_splash.xml'), /<color name="nn_splash_background">#FFF5F3FF<\/color>/);
  assert.match(read('values/nn_splash.xml'), /<string name="nn_splash" translatable="false">until=content;timeout=3000;exit=none;imageWidth=96;imageHeight=96<\/string>/);
  assert.match(read('values-night/nn_splash_colors.xml'), /#FF0B0B1A/);
  assert.match(read('drawable/nn_splash_icon.xml'), /android:insetLeft="33\.333%"/); // (1 − 96/288) / 2
  assert.match(read('drawable/nn_splash_window.xml'), /android:width="96dp" android:height="96dp" android:gravity="center"/);
  assert.match(read('drawable/nn_splash_branding.xml'), /android:width="80dp" android:height="80dp"/);
  assert.ok(fs.existsSync(path.join(dir, 'drawable-nodpi/nn_splash_image.png')));
  const themes = themesXml(dir) as Record<string, string>;
  assert.match(themes['values/themes.xml'], /windowBackground">@drawable\/nn_splash_window/);
  assert.match(themes['values/themes.xml'], /windowSplashScreenBackground">@color\/nn_splash_background/);
  assert.match(themes['values/themes.xml'], /windowSplashScreenAnimatedIcon">@drawable\/nn_splash_icon/);
  assert.match(themes['values/themes.xml'], /windowSplashScreenBrandingImage">@drawable\/nn_splash_branding/);
  assert.match(themes['values-night-v31/themes.xml'], /windowBackground">@color\/nn_canvas/);
  assert.match(themes['values-night-v31/themes.xml'], /windowLightStatusBar">false/);
  // no splash: today's theme (the canvas colour, the launcher icon)
  const plain = themesXml(null) as Record<string, string>;
  assert.deepEqual(Object.keys(plain), ['values/themes.xml', 'values-night/themes.xml']);
  assert.match(plain['values/themes.xml'], /windowSplashScreenBackground">@color\/nn_canvas/);
  assert.doesNotMatch(plain['values/themes.xml'], /AnimatedIcon/);
});

// launch-splash-hold: a splash colour dark in both appearances (Edge's manifest #0d0d0d) gets light status bar text on
// the launch screen and light system bar icons on Android's, in light mode too; one that follows the appearance keeps
// the default (dark text in light mode, light in dark)
test('a dark splash: light status bar on the launch screen (iOS UIStatusBarStyle, Android windowLightStatusBar)', { skip: macOnly }, () => {
  const p = app({ splash: { backgroundColor: '#0d0d0d', imageWidth: 96 } });
  const s = resolveSplash(p, () => {});
  assert.match(writeIosSplash(s, path.join(p.out, 'ios/splash')).plist, /<key>UIStatusBarStyle<\/key><string>UIStatusBarStyleLightContent<\/string>/);
  const themes = themesXml(writeAndroidSplash(s, path.join(p.out, 'android/splash'))) as Record<string, string>;
  for (const f of ['values/themes.xml', 'values-night/themes.xml']) {
    assert.match(themes[f], /windowLightStatusBar">false/, f);
    assert.match(themes[f], /windowLightNavigationBar">false/, f);
  }
  const light = resolveSplash(app({ splash: { backgroundColor: '#ffffff', imageWidth: 96 } }), () => {});
  assert.match(writeIosSplash(light, path.join(p.out, 'ios/splash-light')).plist, /UIStatusBarStyleDarkContent/);
  assert.match((themesXml(writeAndroidSplash(light, path.join(p.out, 'android/splash-light'))) as Record<string, string>)['values-night/themes.xml'], /windowLightStatusBar">true/);
  const follows = resolveSplash(app({ splash: { backgroundColor: { light: '#F5F3FF', dark: '#0B0B1A' }, imageWidth: 96 } }), () => {});
  assert.doesNotMatch(writeIosSplash(follows, path.join(p.out, 'ios/splash-follows')).plist, /UIStatusBarStyle/);
});

// the skeptic's seam: an app with a <Splash.Root> and no overlay config had no nn_splash, so
// Android made its overlay at the first mount (no logo) and the system splash cross-faded onto it
test('writeAndroidSplash: an app rendering <Splash.Root> (its module map) gets root=1, the overlay from onCreate; iOS does not need it', () => {
  const p = app({ splash: { backgroundColor: '#F5F3FF', imageWidth: 100 } });
  const s = resolveSplash(p, () => {});
  assert.equal(s.overlay, false);
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-splash-bundle-'));
  assert.equal(usesSplashRoot(bundle), false); // no module map
  fs.writeFileSync(path.join(bundle, 'module-map.json'), JSON.stringify({ 1: { path: 'x', builtin: 'next/link', internal: null } }));
  assert.equal(usesSplashRoot(bundle), false);
  fs.writeFileSync(path.join(bundle, 'module-map.json'), JSON.stringify({ 1: { path: 'x', builtin: 'next/link', internal: null }, 2: { path: '[@nextNative]/src/splash/parts.tsx', builtin: 'next-native/splash', internal: null } }));
  assert.equal(usesSplashRoot(bundle), true);
  const dir = writeAndroidSplash(s, path.join(p.out, 'android/splash'), usesSplashRoot(bundle))!;
  // the Splash.Root's own default exit (fade) unless its exit prop says otherwise
  assert.match(fs.readFileSync(path.join(dir, 'values/nn_splash.xml'), 'utf8'), /<string name="nn_splash" translatable="false">until=first-frame;timeout=3000;exit=fade;root=1;imageWidth=100;imageHeight=100<\/string>/);
  assert.equal(runtimeSettings(s), null); // iOS: no NNSplash (the root is lifted before the first frame commits)
  // with an overlay configured too, its exit stays the fallback
  assert.deepEqual(runtimeSettings(resolveSplash(app({ splash: { until: 'content', exit: 'zoom' } }), () => {}), true), { until: 'content', timeout: 3000, exit: 'zoom', root: 1, imageWidth: 120, imageHeight: 120 });
});

test('imageSize from the header, no sips: PNG, GIF, JPEG (SOF after APP0), WebP VP8 / VP8L / VP8X; others null', () => {
  const riff = (kind: string, body: number[]) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.from(kind), Buffer.alloc(4), Buffer.from(body), Buffer.alloc(8)]);
  const vp8l = Buffer.alloc(4);
  vp8l.writeUInt32LE((300 - 1) | ((200 - 1) << 14));
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Array(14).fill(0), 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, 0x01, 0x2c, 0x03, ...Array(12).fill(0)]);
  const cases: [Buffer, { width: number; height: number } | null][] = [
    [solidPng(300, 200), { width: 300, height: 200 }],
    [Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x2c, 0x01, 0xc8, 0x00]), Buffer.alloc(8)]), { width: 300, height: 200 }],
    [jpeg, { width: 300, height: 200 }],
    [riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x2c, 0x01, 0xc8, 0x00]), { width: 300, height: 200 }],
    [riff('VP8L', [0x2f, ...vp8l]), { width: 300, height: 200 }],
    [riff('VP8X', [0, 0, 0, 0, 0x2b, 0x01, 0x00, 0xc7, 0x00, 0x00]), { width: 300, height: 200 }],
    [Buffer.from('....ftypheic........'), null],
  ];
  for (const [b, want] of cases) assert.deepEqual(imageSizeOf(b), want);
  // resolveSplash reads it (the image's height from its aspect) on any host
  const p = app({ w: 300, h: 200, splash: { image: 'public/logo.png', imageWidth: 150 } });
  assert.deepEqual([resolveSplash(p, () => {}).image?.width, resolveSplash(p, () => {}).image?.height], [150, 100]);
});

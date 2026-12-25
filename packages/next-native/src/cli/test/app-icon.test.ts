// The installed app's icon and name (src/cli/app-icon.ts, SPEC §4.8): Next's icon file conventions and the Web App
// Manifest → the iOS AppIcon set (compiled by actool, as the simulator build compiles it) and Android's adaptive icon.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { androidIconImage, appIconInputs, appLabel, DEV_BADGE_ANDROID, DEV_BADGE_SCRIPT, devBadge, IOS_ICON_PLIST, resolveAppIcons, writeAndroidAppIcon, writeIosAppIcon } from '../app-icon.ts';
import { loadProject, type Project } from '../project.ts';
import { compileAssetCatalog } from '../splash.ts';
import { decodePng, encodePng, imageSizeOf } from '../util/png.ts';
import { macOnly, solidPng } from './host.ts';

/** An n × n PNG of one colour. */
function png(file: string, n: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, solidPng(n, n, [40, 120, 200, 255]));
}

/** An app dir with the given files (PNGs by name) and manifest; next-native.config.json with `config` (no name unless given). */
function app(files: string[], manifest: Record<string, unknown> | null, config: Record<string, unknown> = {}): Project {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-app-icon-'));
  for (const f of files) png(path.join(dir, f), f.includes('apple') ? 180 : 512);
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  if (manifest) fs.writeFileSync(path.join(dir, 'app/manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ ios: { bundleId: 'x' }, ...config }));
  return loadProject(dir);
}

const MANIFEST = {
  name: 'Scheme Icons Probe App', short_name: 'SchemeIcons',
  icons: [{ src: '/m-192.png', sizes: '192x192' }, { src: '/m-512.png', sizes: '512x512', purpose: 'any' }, { src: '/k.png', sizes: '512x512', purpose: 'maskable' }],
};
const rel = (p: Project, f: string | undefined) => f && path.relative(p.dir, f);

test('resolveAppIcons: iOS as Mobile Safari (apple-icon, manifest, icon), Android as Chrome (maskable, any, icon, apple-icon)', () => {
  const all = app(['app/icon.png', 'app/apple-icon.png', 'public/m-192.png', 'public/m-512.png', 'public/k.png'], MANIFEST);
  const i = resolveAppIcons(all, () => {});
  assert.equal(rel(all, i.ios?.file), 'app/apple-icon.png');
  assert.equal(rel(all, i.android?.file), 'public/k.png');
  assert.equal(i.android?.maskable, true);
  // no apple-icon: the manifest's largest any icon; no maskable one: the same for Android
  const noApple = app(['app/icon.png', 'public/m-192.png', 'public/m-512.png'], { icons: MANIFEST.icons.slice(0, 2) });
  const j = resolveAppIcons(noApple, () => {});
  assert.equal(rel(noApple, j.ios?.file), 'public/m-512.png');
  assert.equal(rel(noApple, j.android?.file), 'public/m-512.png');
  assert.equal(j.android?.maskable, false);
  // no manifest: Next's icon files (numbered: the lexically first; src/app too)
  const files = app(['src/app/icon2.png', 'src/app/icon1.png'], null);
  const k = resolveAppIcons(files, () => {});
  assert.equal(rel(files, k.ios?.file), 'src/app/icon1.png');
  assert.equal(rel(files, k.android?.file), 'src/app/icon1.png');
  // only an apple-icon: Android takes it too; nothing at all: the placeholder (null)
  const apple = app(['app/apple-icon.png'], null);
  assert.equal(rel(apple, resolveAppIcons(apple, () => {}).android?.file), 'app/apple-icon.png');
  assert.deepEqual(resolveAppIcons(app([], null), () => {}), { ios: null, android: null });
  assert.equal(appIconInputs({ ios: null, android: null }).files.length, 0);
});

test('resolveAppIcons: next-native.config.json icon overrides (one, or per platform); a missing file warns and falls back', () => {
  const p = app(['app/icon.png', 'assets/brand.png', 'assets/droid.png'], null, { icon: { ios: 'assets/brand.png', android: 'assets/droid.png' } });
  const i = resolveAppIcons(p, () => {});
  assert.deepEqual([rel(p, i.ios?.file), rel(p, i.android?.file)], ['assets/brand.png', 'assets/droid.png']);
  const warnings: string[] = [];
  const q = app(['app/icon.png'], null, { icon: 'assets/nope.png' });
  assert.equal(rel(q, resolveAppIcons(q, (m) => warnings.push(m)).ios?.file), 'app/icon.png');
  assert.match(warnings.join('\n'), /icon: assets\/nope\.png does not exist/);
  assert.throws(() => app([], null, { icon: 3 }), /"icon" must be an image path/);
});

test('appLabel: the config name, else the manifest short_name, else its name, else "Next Native"', () => {
  assert.equal(appLabel(app([], MANIFEST)), 'SchemeIcons');
  assert.equal(appLabel(app([], { name: 'Only Name' })), 'Only Name');
  assert.equal(appLabel(app([], MANIFEST, { name: 'Configured' })), 'Configured');
  assert.equal(appLabel(app([], null)), 'Next Native');
  // the executable keeps the config's name (the label alone comes from the manifest)
  assert.equal(app([], MANIFEST).appName, 'NextNative');
});

test('writeIosAppIcon: an opaque 1024 px AppIcon set that actool compiles into the app\'s icon (Assets.car + loose files)', { skip: macOnly }, () => {
  const p = app(['app/apple-icon.png'], null);
  const icon = resolveAppIcons(p, () => {}).ios!;
  const cat = path.join(p.out, 'Splash.xcassets');
  writeIosAppIcon(icon, cat);
  const set = path.join(cat, 'AppIcon.appiconset');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(set, 'Contents.json'), 'utf8')).images,
    [{ idiom: 'universal', platform: 'ios', size: '1024x1024', filename: 'icon-1024.png' }]);
  const info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'hasAlpha', path.join(set, 'icon-1024.png')], { encoding: 'utf8' });
  assert.match(info, /pixelWidth: 1024/);
  assert.match(info, /hasAlpha: no/);
  const out = path.join(p.out, 'res');
  compileAssetCatalog(cat, out, 'sim', '17.0');
  const made = fs.readdirSync(out);
  assert.ok(made.includes('Assets.car') && made.includes('AppIcon60x60@2x.png'), `actool output: ${made.join(', ')}`);
  assert.match(execFileSync('xcrun', ['assetutil', '--info', path.join(out, 'Assets.car')], { encoding: 'utf8' }), /"Name" : "AppIcon"/);
  assert.match(IOS_ICON_PLIST, /<key>CFBundleIconName<\/key><string>AppIcon<\/string>/);
});

test('writeAndroidAppIcon: an adaptive ic_launcher over the template\'s (maskable full bleed, any other on white)', () => {
  const p = app(['public/m-512.png', 'public/k.png'], MANIFEST);
  const dir = path.join(p.out, 'android-icon');
  const maskable = resolveAppIcons(p, () => {}).android!;
  assert.equal(writeAndroidAppIcon(maskable, dir), dir);
  const xml = fs.readFileSync(path.join(dir, 'mipmap-anydpi-v26/ic_launcher.xml'), 'utf8');
  assert.match(xml, /<foreground android:drawable="@drawable\/nn_app_icon_foreground" \/>/);
  assert.doesNotMatch(xml, /monochrome/);
  assert.match(fs.readFileSync(path.join(dir, 'drawable/nn_app_icon_foreground.xml'), 'utf8'), /android:insetLeft="8\.333%"/);
  assert.equal(imageSizeOf(fs.readFileSync(path.join(dir, 'drawable-nodpi/nn_app_icon.png')))?.width, 432);
  writeAndroidAppIcon({ ...maskable, maskable: false }, dir);
  assert.match(fs.readFileSync(path.join(dir, 'drawable/nn_app_icon_foreground.xml'), 'utf8'), /android:insetLeft="26\.667%"/);
  assert.equal(writeAndroidAppIcon(null, dir), null);
  assert.equal(fs.existsSync(dir), false);
});

test('appLabel of a debug build (the dev client): "<name> Dev", devAppName names it, false keeps the release name', () => {
  assert.equal(appLabel(app([], null, { name: 'Halo' }), 'debug'), 'Halo Dev');
  assert.equal(appLabel(app([], null, { name: 'Halo' }), 'release'), 'Halo');
  assert.equal(appLabel(app([], MANIFEST), 'debug'), 'SchemeIcons Dev');
  assert.equal(appLabel(app([], null, { name: 'Halo', devAppName: 'Halo (dev)' }), 'debug'), 'Halo (dev)');
  assert.equal(appLabel(app([], null, { name: 'Halo', devAppName: 'Halo (dev)' }), 'release'), 'Halo');
  assert.equal(appLabel(app([], null, { name: 'Halo', devAppName: false }), 'debug'), 'Halo');
  const p = app([], null, { devIconBadge: false });
  assert.deepEqual([devBadge(p, 'debug'), devBadge(app([], null), 'debug'), devBadge(app([], null), 'release')], [false, true, false]);
  assert.throws(() => app([], null, { devAppName: '' }), /"devAppName" must be a name/);
  assert.throws(() => app([], null, { devIconBadge: 'no' }), /"devIconBadge" must be true or false/);
});

/** A PNG's pixels: (x, y from the top left) → R, G, B, A (an 8-bit RGB(A) PNG decoded here, else through sips' BMP, once:
 *  bottom-up rows, BGR(A)). */
function pixels(file: string): (x: number, y: number) => number[] {
  const d = decodePng(fs.readFileSync(file));
  if (d) return (x, y) => { const at = (y * d.width + x) * d.channels; return [d.data[at], d.data[at + 1], d.data[at + 2], d.channels === 4 ? d.data[at + 3] : 255]; };
  const bmp = `${file}.bmp`;
  execFileSync('sips', ['-s', 'format', 'bmp', file, '--out', bmp], { stdio: 'ignore' });
  const b = fs.readFileSync(bmp), w = b.readInt32LE(18), h = b.readInt32LE(22), bytes = b.readUInt16LE(28) / 8;
  const stride = Math.ceil((w * bytes) / 4) * 4;
  return (x, y) => {
    const at = b.readUInt32LE(10) + (h > 0 ? h - 1 - y : y) * stride + x * bytes;
    return [b[at + 2], b[at + 1], b[at], bytes === 4 ? b[at + 3] : 255];
  };
}

test('writeIosAppIcon with the DEV badge: a dark pill with white type at the icon\'s bottom, opaque; without an icon on white', { skip: macOnly }, () => {
  const p = app(['app/apple-icon.png'], null);
  const icon = resolveAppIcons(p, () => {}).ios!;
  const plain = path.join(p.out, 'plain.xcassets'), dev = path.join(p.out, 'dev.xcassets');
  writeIosAppIcon(icon, plain);
  assert.equal(writeIosAppIcon(icon, dev, true), true);
  const file = (cat: string) => path.join(cat, 'AppIcon.appiconset/icon-1024.png');
  assert.match(execFileSync('sips', ['-g', 'pixelWidth', '-g', 'hasAlpha', file(dev)], { encoding: 'utf8' }), /pixelWidth: 1024[\s\S]*hasAlpha: no/);
  // the pill: x 256…768, y 748…942 (the left cap at x 300); the icon elsewhere as it was
  const at = pixels(file(dev));
  assert.ok(at(300, 845).slice(0, 3).every((c) => c < 60), `pill ${at(300, 845)}`);
  assert.deepEqual(at(512, 100), pixels(file(plain))(512, 100));
  const row = Array.from({ length: 260 }, (_, i) => at(380 + i, 845)[0]);
  assert.ok(row.some((c) => c > 220), 'white type in the pill');
  // no icon: the badge on white (an icon set all the same); nothing to draw: no set
  assert.equal(writeIosAppIcon(null, path.join(p.out, 'none.xcassets'), true), true);
  assert.deepEqual(pixels(file(path.join(p.out, 'none.xcassets')))(512, 100), [255, 255, 255, 255]);
  assert.equal(writeIosAppIcon(null, path.join(p.out, 'nothing.xcassets')), false);
});

test('writeAndroidAppIcon with the DEV badge: a layer over the foreground (the icon\'s or the placeholder\'s), inside the 66 dp safe circle', () => {
  const p = app(['public/m-512.png', 'public/k.png'], MANIFEST);
  const dir = path.join(p.out, 'android-icon');
  assert.equal(writeAndroidAppIcon(resolveAppIcons(p, () => {}).android, dir, true), dir);
  assert.match(fs.readFileSync(path.join(dir, 'mipmap-anydpi-v26/ic_launcher.xml'), 'utf8'), /<foreground android:drawable="@drawable\/nn_dev_foreground" \/>/);
  const layers = fs.readFileSync(path.join(dir, 'drawable/nn_dev_foreground.xml'), 'utf8');
  assert.match(layers, /<item android:drawable="@drawable\/nn_app_icon_foreground" \/>\n {2}<item android:drawable="@drawable\/nn_dev_badge" \/>/);
  // every drawn pixel of the 432 px (108 dp) layer within 33 dp (132 px) of its centre: no launcher mask cuts the pill
  const badge = pixels(path.join(dir, 'drawable-nodpi/nn_dev_badge.png'));
  for (let y = 0; y < 432; y += 2) for (let x = 0; x < 432; x += 2) {
    if (badge(x, y)[3] > 0) assert.ok(Math.hypot(x - 216, y - 216) <= 132, `drawn at ${x},${y}`);
  }
  assert.equal(badge(150, 294)[3], 255);
  // no icon: the template's placeholder (its background, foreground and monochrome) under the badge
  writeAndroidAppIcon(null, dir, true);
  const xml = fs.readFileSync(path.join(dir, 'mipmap-anydpi-v26/ic_launcher.xml'), 'utf8');
  assert.match(xml, /@color\/nn_icon_background[\s\S]*@drawable\/nn_dev_foreground[\s\S]*<monochrome android:drawable="@drawable\/nn_icon_foreground" \/>/);
  assert.match(fs.readFileSync(path.join(dir, 'drawable/nn_dev_foreground.xml'), 'utf8'), /@drawable\/nn_icon_foreground/);
});

test('appLabel of a benchmark / harness release build: "<name> (bench)" (NN_BENCH, the probes kept, a bench block); debug builds stay "Dev"', () => {
  const p = app([], null, { name: 'Halo Next' });
  const saved = { NN_BENCH: process.env.NN_BENCH, NN_DIAGNOSTICS: process.env.NN_DIAGNOSTICS, NN_TEST_HOOKS: process.env.NN_TEST_HOOKS };
  try {
    for (const k of Object.keys(saved)) delete process.env[k];
    assert.equal(appLabel(p, 'release'), 'Halo Next');
    for (const k of Object.keys(saved)) {
      process.env[k] = '1';
      assert.deepEqual([appLabel(p, 'release'), appLabel(p, 'debug')], ['Halo Next (bench)', 'Halo Next Dev'], k);
      delete process.env[k];
    }
    assert.equal(appLabel(app([], null, { name: 'Next Shop', bench: { screens: {} } }), 'release'), 'Next Shop (bench)');
    // a test build's name stays as given (scripts/test-build.py)
    assert.equal(appLabel(app([], null, { name: 'Shop (test: phone session)', bench: { screens: {} } }), 'release'), 'Shop (test: phone session)');
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('the Android icon off macOS (Linux, Windows): an RGBA PNG scaled down in JS, colour weighted by alpha; JPEG / WebP as they are', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-android-icon-'));
  try {
    // 1024 px: the left half transparent black, the right half opaque red: the edge column is red (no dark fringe)
    const data = Buffer.alloc(1024 * 1024 * 4);
    for (let y = 0; y < 1024; y++) for (let x = 512; x < 1024; x++) data.set([255, 0, 0, 255], (y * 1024 + x) * 4);
    fs.writeFileSync(path.join(dir, 'icon.png'), encodePng({ width: 1024, height: 1024, channels: 4, data }));
    const out = androidIconImage(path.join(dir, 'icon.png'), path.join(dir, 'res'), 432, 'linux');
    assert.equal(path.basename(out), 'nn_app_icon.png');
    const d = decodePng(fs.readFileSync(out))!;
    assert.deepEqual([d.width, d.height], [432, 432]);
    const at = (x: number) => [...d.data.subarray((100 * 432 + x) * 4, (100 * 432 + x) * 4 + 4)];
    assert.deepEqual(at(0), [0, 0, 0, 0]);
    assert.deepEqual(at(431), [255, 0, 0, 255]);
    for (let x = 210; x < 222; x++) assert.ok(at(x)[3] === 0 || at(x)[0] === 255, `edge pixel ${x}: ${at(x)}`);
    // a JPEG keeps its bytes and its extension (aapt2 takes .jpg / .webp drawables); a HEIC is refused with the reason
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x00, 0x02, 0x00, 0x03, ...Array(12).fill(0)]);
    fs.writeFileSync(path.join(dir, 'icon.jpg'), jpeg);
    const jpg = androidIconImage(path.join(dir, 'icon.jpg'), path.join(dir, 'res2'), 432, 'linux');
    assert.deepEqual([path.basename(jpg), fs.readFileSync(jpg).equals(jpeg)], ['nn_app_icon.jpg', true]);
    fs.writeFileSync(path.join(dir, 'icon.heic'), Buffer.from('....ftypheic........'));
    assert.throws(() => androidIconImage(path.join(dir, 'icon.heic'), path.join(dir, 'res3'), 432, 'linux'), /not a PNG, JPEG or WebP/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('off macOS an icon the JS path cannot read (Next\'s app/icon.svg / icon.ico) warns and keeps the template icon (no throw)', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const warn = console.warn, warned: string[] = [];
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
  try {
    for (const name of ['icon.svg', 'icon.ico']) {
      const p = app([], null);
      fs.writeFileSync(path.join(p.dir, 'app', name), name.endsWith('svg') ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>' : Buffer.from([0, 0, 1, 0, 1, 0, 16, 16]));
      const icon = resolveAppIcons(p, () => {}).android!;
      assert.equal(icon.from, `app/${name}`);
      const dir = path.join(p.out, 'android-icon');
      assert.equal(writeAndroidAppIcon(icon, dir), null, `${name}: no icon res (the template's ic_launcher)`);
      assert.equal(fs.existsSync(dir), false);
      // a debug build: the DEV badge over the template's placeholder, as with no icon
      assert.equal(writeAndroidAppIcon(icon, dir, true), dir);
      assert.match(fs.readFileSync(path.join(dir, 'drawable/nn_dev_foreground.xml'), 'utf8'), /@drawable\/nn_icon_foreground/);
      assert.equal(fs.existsSync(path.join(dir, 'drawable/nn_app_icon_foreground.xml')), false);
      assert.deepEqual(fs.readdirSync(path.join(dir, 'drawable-nodpi')), ['nn_dev_badge.png']);
    }
    assert.equal(warned.filter((w) => /app\/icon\.(svg|ico).*template icon.*PNG, JPEG or WebP/.test(w)).length, 4, warned.join('\n'));
  } finally {
    Object.defineProperty(process, 'platform', platform);
    console.warn = warn;
  }
});

test('dev-badge-android.png (the Android DEV layer off macOS) is what dev-badge.swift draws', { skip: macOnly }, () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-badge-')), 'badge.png');
  execFileSync('xcrun', ['swift', DEV_BADGE_SCRIPT, out, '432', 'android'], { stdio: ['ignore', 'ignore', 'pipe'] });
  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(DEV_BADGE_ANDROID)), 'regenerate: xcrun swift src/cli/dev-badge.swift src/cli/dev-badge-android.png 432 android');
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
});

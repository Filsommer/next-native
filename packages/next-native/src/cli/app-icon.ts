// The installed app's icon and name (SPEC §4.8), from what the Next app already has for the web: Next's `app/icon.*` /
// `app/apple-icon.*` file conventions (or their generated `icon.tsx` routes, read from `next build`'s output) and the
// Web App Manifest's `icons` / `short_name` / `name`, with next-native.config.json `icon` / `name` overriding them.
// Each platform takes what its browser puts on the home screen: iOS as Mobile Safari (the apple-touch-icon, else the
// manifest's), Android as Chrome installs a web app (the manifest's maskable icon, else its icon, else the page's).
// iOS gets an `AppIcon` set in the splash's asset catalog (actool), Android an adaptive `ic_launcher` over the template's.
// Nothing found: the shells keep next-native's placeholder (Android) / no icon (iOS), as before.
// Debug builds (the dev client: `dev`, `run` without --release, `build --debug`) are "<name> Dev" with a DEV badge on the
// icon, so they are told apart from the release app on the home screen (`devAppName`, `devIconBadge` opt out).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nextDir } from '../compiler/next-config.ts';
import { readWebManifest } from '../compiler/web-manifest.ts';
import type { Project } from './project.ts';
import { log } from './util/log.ts';
import { imageSizeOf, scalePng } from './util/png.ts';

/** next-native.config.json `icon`: one image for both, or one per platform (PNG, JPEG, WebP, ICO, SVG; square). */
export type IconConfig = string | { ios?: string; android?: string };

export interface AppIcon {
  file: string;
  /** A manifest icon with `purpose` maskable (its safe zone is the middle 80 %): Android shows it full bleed. */
  maskable: boolean;
  /** Where it came from (the build's log line): `app/apple-icon.png`, `manifest`, `config`… */
  from: string;
}

const RASTER = /\.(png|jpe?g|webp|ico|svg)$/i;

/** Next's root-segment icon files (`icon.png`, `icon1.png`… : the lexically first, as Next orders numbered icons), else
 *  the generated route's output (`icon.tsx` prerendered by `next build`: `.next/server/app/icon.body`). */
function conventionIcon(p: Project, base: 'icon' | 'apple-icon'): AppIcon | null {
  const exts = base === 'icon' ? ['ico', 'jpg', 'jpeg', 'png', 'svg'] : ['jpg', 'jpeg', 'png'];
  for (const dir of ['app', 'src/app']) {
    const abs = path.join(p.dir, dir);
    if (!fs.existsSync(abs)) continue;
    const re = new RegExp(`^${base}(\\d*)\\.(${exts.join('|')})$`);
    const hit = fs.readdirSync(abs).filter((f) => re.test(f)).sort()[0];
    if (hit) return { file: path.join(abs, hit), maskable: false, from: `${dir}/${hit}` };
  }
  const body = path.join(nextDir(p.dir), 'server', 'app', `${base}.body`);
  if (fs.existsSync(body)) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(nextDir(p.dir), 'server', 'app', `${base}.meta`), 'utf8')) as { headers?: Record<string, string> };
      if (/^image\/(png|jpeg|webp)/.test(meta.headers?.['content-type'] ?? '')) return { file: body, maskable: false, from: `app/${base} (generated)` };
    } catch {}
  }
  return null;
}

/** The manifest's largest raster icon of a purpose (`src` from public/, else app/: Next serves both at the root). */
function manifestIcon(p: Project, manifest: Record<string, unknown> | null, purpose: 'any' | 'maskable'): AppIcon | null {
  const icons = Array.isArray(manifest?.icons) ? (manifest!.icons as Record<string, unknown>[]) : [];
  const size = (i: Record<string, unknown>) => Math.max(0, ...String(i.sizes ?? '').split(/\s+/).map((s) => Number(s.split('x')[0]) || 0));
  const fit = icons.filter((i) => typeof i.src === 'string' && RASTER.test((i.src as string).split(/[?#]/)[0])
    && String(i.purpose ?? 'any').split(/\s+/).includes(purpose));
  for (const icon of fit.sort((a, b) => size(b) - size(a))) {
    const rel = (icon.src as string).replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0].replace(/^\/+/, '');
    if (!rel || rel.includes('..')) continue;
    for (const dir of ['public', 'app', 'src/app']) {
      const file = path.join(p.dir, dir, rel);
      if (fs.existsSync(file)) return { file, maskable: purpose === 'maskable', from: `manifest ${purpose === 'maskable' ? 'maskable ' : ''}icon ${icon.src}` };
    }
  }
  return null;
}

/** Each platform's icon: the config's, else iOS apple-icon → manifest → icon; Android manifest maskable → manifest →
 *  icon → apple-icon. A config path that does not exist warns and falls back. */
export function resolveAppIcons(p: Project, warn: (m: string) => void = (m) => console.warn(m)): { ios: AppIcon | null; android: AppIcon | null } {
  const c = (p.config as { icon?: IconConfig }).icon;
  const configured = (platform: 'ios' | 'android'): AppIcon | null => {
    const rel = typeof c === 'string' ? c : c?.[platform];
    if (!rel) return null;
    const file = path.resolve(p.dir, rel);
    if (fs.existsSync(file) && RASTER.test(file)) return { file, maskable: false, from: 'next-native.config.json icon' };
    warn(`icon: ${rel} ${fs.existsSync(file) ? 'is not a PNG, JPEG, WebP, ICO or SVG image' : 'does not exist'}`);
    return null;
  };
  const manifest = readWebManifest(p.dir);
  const icon = conventionIcon(p, 'icon'), apple = conventionIcon(p, 'apple-icon'), any = manifestIcon(p, manifest, 'any');
  return {
    ios: configured('ios') ?? apple ?? any ?? icon,
    android: configured('android') ?? manifestIcon(p, manifest, 'maskable') ?? any ?? icon ?? apple,
  };
}

/** The name under the icon: next-native.config.json `name`, else the manifest's `short_name` (what Chrome puts under an
 *  installed web app's icon), else its `name`, else "Next Native". A debug build's is `devAppName`, else "<name> Dev"
 *  (`devAppName: false`: the same name); a release build of our benchmarks and harnesses "<name> (bench)": NN_BENCH=1
 *  (`next-native bench`, the bench scripts: the name only), or the probes kept (NN_DIAGNOSTICS / NN_TEST_HOOKS, `bench`). */
export function appLabel(p: Project, config: 'debug' | 'release' = 'release'): string {
  const dev = config === 'debug' ? p.config.devAppName : undefined;
  if (typeof dev === 'string') return dev;
  let name = p.config.name;
  if (p.named === false) {
    const m = readWebManifest(p.dir);
    name = [m?.short_name, m?.name].find((v): v is string => typeof v === 'string' && !!v.trim())?.trim() ?? name;
  }
  if (config === 'debug') return dev === false ? name : `${name} Dev`;
  const bench = ['NN_BENCH', 'NN_DIAGNOSTICS', 'NN_TEST_HOOKS'].some((k) => process.env[k] === '1') || !!p.config.bench;
  // a test build's name ("<App> (test: <plain words>)", scripts/test-build.py) is the whole name: the Shop's `bench`
  // block made the phone kit's "Shop (test: phone session) (bench)" (phone-session-2026-12)
  return bench && !/ \(test: [^()]+\)$/.test(name) ? `${name} (bench)` : name;
}

/** Whether a build's icon gets the DEV badge: debug builds, unless `devIconBadge: false`. */
export const devBadge = (p: Project, config: 'debug' | 'release'): boolean => config === 'debug' && p.config.devIconBadge !== false;

/** The badge's drawing script (its own hash input). */
export const DEV_BADGE_SCRIPT = fileURLToPath(new URL('dev-badge.swift', import.meta.url));
/** `xcrun swift dev-badge.swift dev-badge-android.png 432 android`: the Android layer for hosts without Xcode (a macOS
 *  test checks it is what the script draws). */
export const DEV_BADGE_ANDROID = fileURLToPath(new URL('dev-badge-android.png', import.meta.url));

/** dev-badge.swift: `out` as the icon `src` (iOS; none: white) with the DEV pill, or (android) a transparent 108 dp layer
 *  with only the pill. A failure (no Xcode toolchain) warns and leaves the icon without it. */
function devBadgeImage(out: string, px: number, kind: 'ios' | 'android', src?: string): boolean {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // Android's layer is the same picture for every app: off macOS (no CoreText) the one the script drew, committed
  if (kind === 'android' && px === LAYER_PX && process.platform !== 'darwin') {
    fs.copyFileSync(DEV_BADGE_ANDROID, out);
    return true;
  }
  try {
    execFileSync('xcrun', ['swift', DEV_BADGE_SCRIPT, out, String(px), kind, ...(src ? [src] : [])], { stdio: ['ignore', 'ignore', 'pipe'] });
    return true;
  } catch (e) {
    log.warn(`icon: the DEV badge was not drawn (${String((e as { stderr?: Buffer }).stderr ?? e).trim().split('\n')[0]})`);
    return false;
  }
}

/** What the native builds hash: the icons' files and how each is used. */
export function appIconInputs(icons: { ios: AppIcon | null; android: AppIcon | null }): { files: string[]; key: string } {
  return {
    files: [icons.ios?.file, icons.android?.file].filter((f): f is string => !!f),
    key: `icon=${icons.ios ? 'ios' : ''}${icons.android ? `,android${icons.android.maskable ? '-maskable' : ''}` : ''}`,
  };
}

/** `src` as a square PNG `px` wide at `out`, flattened onto white when `opaque` (an iOS app icon has no alpha: a JPEG
 *  pass drops it, as an Xcode-made icon would have none). */
function png(src: string, out: string, px: number, opaque: boolean): void {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.tmp.${opaque ? 'jpg' : 'png'}`;
  execFileSync('sips', ['-s', 'format', opaque ? 'jpeg' : 'png', ...(opaque ? ['-s', 'formatOptions', 'best'] : []), '-z', String(px), String(px), src, '--out', tmp], { stdio: 'ignore' });
  if (opaque) execFileSync('sips', ['-s', 'format', 'png', tmp, '--out', out], { stdio: 'ignore' });
  else fs.renameSync(tmp, out);
  fs.rmSync(tmp, { force: true });
}

/** The adaptive icon's picture as `nn_app_icon.<ext>` in `dir`, `px` wide: sips on macOS; elsewhere an 8-bit RGB(A) PNG
 *  scaled down in JS (util/png.ts), other PNGs, JPEG and WebP as they are (the inset drawable scales it to the layer). */
export function androidIconImage(src: string, dir: string, px: number, platform: string = process.platform): string {
  fs.mkdirSync(dir, { recursive: true });
  if (platform === 'darwin') {
    png(src, path.join(dir, 'nn_app_icon.png'), px, false);
    return path.join(dir, 'nn_app_icon.png');
  }
  const data = fs.readFileSync(src);
  const ext = data.readUInt32BE(0) === 0x89504e47 ? '.png' : data[0] === 0xff && data[1] === 0xd8 ? '.jpg'
    : data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP' ? '.webp' : null;
  if (!ext || !imageSizeOf(data)) throw new Error(`icon: ${src} is not a PNG, JPEG or WebP (other formats need macOS's sips)`);
  const out = path.join(dir, `nn_app_icon${ext}`);
  fs.writeFileSync(out, ext === '.png' ? scalePng(data, px) : data);
  return out;
}

// ---- iOS ---------------------------------------------------------------------------------------------------------

/** Info.plist: the icon actool compiles into the catalog (Assets.car) and its loose 60/76 pt files. */
export const IOS_ICON_PLIST = '<key>CFBundleIcons</key><dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconFiles</key><array><string>AppIcon60x60</string></array><key>CFBundleIconName</key><string>AppIcon</string></dict></dict>'
  + '<key>CFBundleIcons~ipad</key><dict><key>CFBundlePrimaryIcon</key><dict><key>CFBundleIconFiles</key><array><string>AppIcon60x60</string><string>AppIcon76x76</string></array><key>CFBundleIconName</key><string>AppIcon</string></dict></dict>';

/** `AppIcon.appiconset` (one 1024 px universal image, opaque) in the asset catalog `xcassets` (created when missing),
 *  with the DEV badge when `badge` (no icon: the badge on white). False: nothing to write (no icon, no badge drawn). */
export function writeIosAppIcon(icon: AppIcon | null, xcassets: string, badge = false): boolean {
  const set = path.join(xcassets, 'AppIcon.appiconset'), file = path.join(set, 'icon-1024.png');
  if (icon) png(icon.file, file, 1024, true);
  if (!(badge && devBadgeImage(file, 1024, 'ios', icon ? file : undefined)) && !icon) return false;
  if (!fs.existsSync(path.join(xcassets, 'Contents.json'))) fs.writeFileSync(path.join(xcassets, 'Contents.json'), JSON.stringify({ info: { author: 'next-native', version: 1 } }, null, 2));
  fs.writeFileSync(path.join(set, 'Contents.json'), JSON.stringify({ info: { author: 'next-native', version: 1 },
    images: [{ idiom: 'universal', platform: 'ios', size: '1024x1024', filename: 'icon-1024.png' }] }, null, 2));
  return true;
}

// ---- Android -----------------------------------------------------------------------------------------------------

/** px of the adaptive icon's 108 dp layers at xxxhdpi (the drawable is nodpi: scaled down on other densities). */
const LAYER_PX = 432;

/**
 * The launcher icon's res directory (overlaid on the template's `mipmap-anydpi-v26/ic_launcher.xml`): an adaptive icon
 * of the image. A maskable icon fills the layer so its safe zone (the middle 80 %) covers the 72 dp the launcher shows;
 * any other icon sits on white at the size the launcher gives a legacy icon (Launcher3 wrapToAdaptiveIcon: 0.7 of the
 * visible 72 dp of 108 dp layers… 46.7 %), which is how Chrome's installed web apps of non-maskable icons look.
 */
export function writeAndroidAppIcon(icon: AppIcon | null, dir: string, badge = false): string | null {
  fs.rmSync(dir, { recursive: true, force: true });
  // off macOS (no sips) the picture must be a PNG, JPEG or WebP: Next's app/icon.svg / icon.ico keep the template's icon
  if (icon) {
    try {
      androidIconImage(icon.file, path.join(dir, 'drawable-nodpi'), LAYER_PX);
    } catch (e) {
      if (process.platform === 'darwin') throw e;
      log.warn(`icon: ${icon.from}: the Android app keeps the template icon (off macOS the icon needs to be a PNG, JPEG or WebP: convert it, or point next-native.config.json "icon" at one)`);
      fs.rmSync(dir, { recursive: true, force: true });
      icon = null;
    }
  }
  // badge: the DEV pill as a layer over the foreground (the icon's, else the template's placeholder)
  badge &&= devBadgeImage(path.join(dir, 'drawable-nodpi', 'nn_dev_badge.png'), LAYER_PX, 'android');
  if (!icon && !badge) return null;
  const head = '<?xml version="1.0" encoding="utf-8"?>\n<!-- generated by next-native (src/cli/app-icon.ts) -->\n';
  const ns = 'xmlns:android="http://schemas.android.com/apk/res/android"';
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), head + text);
  };
  let foreground = '@drawable/nn_icon_foreground'; // the template's
  if (icon) {
    // maskable: its 80 % safe zone = the 72 dp shown (90 dp of 108); else 0.7 × 72 dp
    const inset = icon.maskable ? (1 - 90 / 108) / 2 : (1 - (0.7 * 72) / 108) / 2;
    const pct = `${(inset * 100).toFixed(3)}%`;
    put('drawable/nn_app_icon_foreground.xml', `<inset ${ns} android:drawable="@drawable/nn_app_icon"\n    android:insetLeft="${pct}" android:insetRight="${pct}" android:insetTop="${pct}" android:insetBottom="${pct}" />\n`);
    foreground = '@drawable/nn_app_icon_foreground';
  }
  if (badge) {
    put('drawable/nn_dev_foreground.xml', `<layer-list ${ns}>\n  <item android:drawable="${foreground}" />\n  <item android:drawable="@drawable/nn_dev_badge" />\n</layer-list>\n`);
  }
  // no monochrome layer for a picture: a themed icon of it is a silhouette of its square (the placeholder keeps its own)
  put('mipmap-anydpi-v26/ic_launcher.xml', `<adaptive-icon ${ns}>\n  <background android:drawable="${icon ? '@android:color/white' : '@color/nn_icon_background'}" />\n`
    + `  <foreground android:drawable="${badge ? '@drawable/nn_dev_foreground' : foreground}" />\n${icon ? '' : '  <monochrome android:drawable="@drawable/nn_icon_foreground" />\n'}</adaptive-icon>\n`);
  return dir;
}

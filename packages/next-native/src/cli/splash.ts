// The native splash screen (SPEC §4.12): what the OS shows while the app starts, from the app's Web App Manifest
// (`background_color` and its `icons`, what Chrome makes an installed web app's splash of) with next-native.config.json
// `splash` overriding it. iOS gets its launch screen (Info.plist `UILaunchScreen`: an asset catalog colour and image with
// dark variants), Android its SplashScreen theme (API 31+) and a window background of the same (API 29–30). An app
// that wants more than the OS draws (`until: "content"`, an `animation`, an `exit`) gets a native overlay that continues
// the launch screen from the first frame (ios/Runtime/App/NNSplash.swift, android …/app/NNSplash.kt); so does an app
// whose root layout renders `<Splash.Root>` (@next-native/core/splash). Nothing configured and no manifest: the shells are
// built as before (a launch screen of the canvas colour; Android's of the canvas colour with the launcher icon).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { transform } from 'lightningcss';
import { readWebManifest } from '../compiler/web-manifest.ts';
import type { Project } from './project.ts';
import { imageSizeOf } from './util/png.ts';

/** next-native.config.json `splash` (README "Splash screen"). Paths are relative to the app. */
export interface SplashConfig {
  /** The logo in the middle (PNG, JPEG, WebP): one, or one per appearance. Default: the manifest's largest icon;
   *  false: none. */
  image?: string | { light: string; dark?: string } | false;
  /** Its width in points (iOS) / dp (Android); the height follows the image. Default 120. */
  imageWidth?: number;
  /** Any CSS colour, or one per appearance. Default: the manifest's `background_color` (both appearances). */
  backgroundColor?: string | { light: string; dark?: string };
  /** `first-frame` (default): the page's first frame ends the splash (it is the prerendered page). `content`: the
   *  splash stays until the launch route's content is complete (a dynamic home), `timeout` at most. */
  until?: 'first-frame' | 'content';
  /** ms (default 3000): the longest `until: "content"` holds the page (it shows its loading state then). */
  timeout?: number;
  /** An intro played over the first frame, its first frame the launch screen's: a Lottie JSON, an animated image
   *  (WebP, PNG/APNG, GIF) or a short muted video (mp4, mov). */
  animation?: string;
  /** The animation's width in points/dp (default: imageWidth), or "full": the whole screen (aspect fill). */
  animationWidth?: number | 'full';
  /** How the splash leaves: `none` (default without an animation), `fade` (default after one), `zoom`. */
  exit?: 'none' | 'fade' | 'zoom';
  android?: {
    /** Android 12+'s animated splash icon: an AnimatedVectorDrawable XML (aapt:attr inline), up to ~1 s. */
    animatedIcon?: string;
    /** Its duration in ms (Android 12L needs it; default 1000). */
    animatedIconDuration?: number;
    /** Android 12+'s branding image at the bottom (200 × 80 dp at most). */
    brandingImage?: string;
  };
}

export type SplashAnimationKind = 'lottie' | 'image' | 'video';
export interface Appearance<T> { light: T; dark: T }

/** The resolved splash: absolute paths, colours as #RRGGBBAA. */
export interface Splash {
  /** null: nothing configured (the shells keep their canvas-coloured launch screen). */
  background: Appearance<string> | null;
  image: { light: string; dark: string | null; width: number; height: number } | null;
  until: 'first-frame' | 'content';
  timeout: number;
  exit: 'none' | 'fade' | 'zoom';
  animation: { file: string; kind: SplashAnimationKind; width: number | 'full' } | null;
  android: { animatedIcon: string | null; animatedIconDuration: number; brandingImage: { file: string; width: number; height: number } | null };
  /** The runtime draws an overlay over the first frame (else the OS's launch screen is all there is). */
  overlay: boolean;
  /** The app's own colour, `#RRGGBB`: the manifest's `theme_color` (opaque), null without one. Not the splash's: the
   *  built-in update UIs' accent (Info.plist `NNAccentColor`, Android's `nn_accent` colour; iOS NNAppAccent, Android's
   *  twin), carried here because it comes from the same manifest into the same shell inputs. */
  accent: string | null;
}

export const DEFAULT_IMAGE_WIDTH = 120;
export const DEFAULT_TIMEOUT = 3000;
/** dp: Android 12+'s splash icon box (an icon without a background), masked to a 192 dp circle in its middle. */
export const ICON_BOX = 288;
const KINDS: Record<string, SplashAnimationKind> = { '.json': 'lottie', '.webp': 'image', '.png': 'image', '.apng': 'image',
  '.gif': 'image', '.mp4': 'video', '.mov': 'video', '.m4v': 'video' };

/** A CSS colour as #RRGGBBAA (lightningcss lowers it to sRGB hex), or null when it is not one. */
export function cssColor(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || /[;{}]/.test(value)) return null;
  try {
    const css = transform({ filename: 'c.css', code: Buffer.from(`a{color:${value}}`), minify: true, targets: { safari: 9 << 16 } }).code.toString();
    const rgba = /color:rgba\((\d+),(\d+),(\d+),(\.?[\d.]+)\)[;}]/.exec(css);
    if (rgba) return `#${[rgba[1], rgba[2], rgba[3]].map((c) => Number(c).toString(16).padStart(2, '0')).join('')}${Math.round(Number(rgba[4]) * 255).toString(16).padStart(2, '0')}`.toUpperCase();
    const hex = /color:#([0-9a-f]{3,8})[;}]/i.exec(css)?.[1];
    if (!hex || ![3, 4, 6, 8].includes(hex.length)) return null;
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
    return `#${(full.length === 6 ? `${full}ff` : full).toUpperCase()}`;
  } catch {
    return null;
  }
}

/** Pixel size of an image file: PNG, JPEG, WebP and GIF from the header (any host); other formats (HEIC…) through sips (macOS). */
export function imageSize(file: string): { width: number; height: number } {
  const size = imageSizeOf(fs.readFileSync(file));
  if (size) return size;
  if (process.platform !== 'darwin') throw new Error(`splash: cannot read the size of ${file} (PNG, JPEG, WebP or GIF here; other formats need macOS's sips)`);
  const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file], { encoding: 'utf8' });
  const w = Number(/pixelWidth: (\d+)/.exec(out)?.[1]), h = Number(/pixelHeight: (\d+)/.exec(out)?.[1]);
  if (!w || !h) throw new Error(`splash: cannot read the size of ${file}`);
  return { width: w, height: h };
}

/** A manifest icon `src` ("/icons/512.png") as a file: public/, else app/ (Next's `app/icon.png` file convention). */
function iconFile(projectDir: string, src: string): string | null {
  const rel = src.replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0].replace(/^\/+/, '');
  if (!rel || rel.includes('..')) return null;
  for (const dir of ['public', 'app', 'src/app']) {
    const file = path.join(projectDir, dir, rel);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/** The manifest icon Chrome would put on a splash: the largest raster icon for any purpose (maskable icons only when
 *  there is nothing else: their safe zone pads the logo). */
export function manifestIcon(projectDir: string, manifest: Record<string, unknown> | null): string | null {
  const icons = Array.isArray(manifest?.icons) ? (manifest!.icons as Record<string, unknown>[]) : [];
  const size = (i: Record<string, unknown>) => Math.max(0, ...String(i.sizes ?? '').split(/\s+/).map((s) => Number(s.split('x')[0]) || 0));
  const raster = icons.filter((i) => typeof i.src === 'string' && /\.(png|jpe?g|webp)(\?|#|$)/i.test(i.src as string));
  const any = raster.filter((i) => String(i.purpose ?? 'any').split(/\s+/).includes('any'));
  for (const icon of (any.length ? any : raster).sort((a, b) => size(b) - size(a))) {
    const file = iconFile(projectDir, icon.src as string);
    if (file) return file;
  }
  return null;
}

/** next-native.config.json `splash` + the Web App Manifest → the splash both shells build. Problems warn and fall back. */
export function resolveSplash(p: Project, warn: (m: string) => void = (m) => console.warn(m)): Splash {
  const c: SplashConfig = p.config.splash ?? {};
  const manifest = readWebManifest(p.dir);
  const file = (rel: unknown, what: string): string | null => {
    if (typeof rel !== 'string' || !rel) return null;
    const abs = path.resolve(p.dir, rel);
    if (fs.existsSync(abs)) return abs;
    warn(`splash.${what}: ${rel} does not exist`);
    return null;
  };
  const pair = <T>(v: unknown, map: (x: unknown) => T | null): Appearance<T | null> => {
    if (v && typeof v === 'object') return { light: map((v as { light?: unknown }).light), dark: map((v as { dark?: unknown }).dark ?? (v as { light?: unknown }).light) };
    const one = map(v);
    return { light: one, dark: one };
  };

  const bgSource = c.backgroundColor ?? manifest?.background_color;
  const bg = pair(bgSource, (v) => {
    const color = cssColor(v);
    if (v !== undefined && !color) warn(`splash backgroundColor ${JSON.stringify(v)}: not a CSS colour`);
    return color;
  });
  const background = bg.light ? { light: bg.light, dark: bg.dark ?? bg.light } : null;

  let image: Splash['image'] = null;
  if (c.image !== false) {
    const files = c.image !== undefined ? pair(c.image, (v) => file(v, 'image')) : { light: manifestIcon(p.dir, manifest), dark: null };
    if (files.light) {
      const width = positive(c.imageWidth, DEFAULT_IMAGE_WIDTH, 'imageWidth', warn);
      const px = imageSize(files.light);
      image = { light: files.light, dark: files.dark && files.dark !== files.light ? files.dark : null, width, height: Math.round((width * px.height) / px.width) };
      if (Math.hypot(image.width, image.height) > 192 * 1.25) warn(`splash image ${width}×${image.height} pt: Android 12+ shows the splash icon in a 192 dp circle (its corners are cut beyond it)`);
    }
  }

  let animation: Splash['animation'] = null;
  const anim = file(c.animation, 'animation');
  if (anim) {
    const kind = KINDS[path.extname(anim).toLowerCase()];
    if (!kind) warn(`splash.animation ${c.animation}: not a Lottie JSON, an animated image (WebP, PNG, GIF) or a video (mp4, mov)`);
    else {
      const width = c.animationWidth === 'full' ? 'full' : positive(c.animationWidth, image?.width ?? DEFAULT_IMAGE_WIDTH, 'animationWidth', warn);
      animation = { file: anim, kind, width };
    }
  }

  const until = c.until === 'content' ? 'content' : 'first-frame';
  if (c.until !== undefined && c.until !== until) warn(`splash.until ${JSON.stringify(c.until)}: "first-frame" or "content"; using first-frame`);
  const exits = ['none', 'fade', 'zoom'] as const;
  const exit = exits.includes(c.exit as never) ? c.exit! : animation ? 'fade' : 'none';
  if (c.exit !== undefined && c.exit !== exit) warn(`splash.exit ${JSON.stringify(c.exit)}: "none", "fade" or "zoom"`);
  const a = c.android ?? {};
  const branding = file(a.brandingImage, 'android.brandingImage');
  const brandingPx = branding ? imageSize(branding) : null;
  // 200 × 80 dp at most (Android's branding image), the image's aspect kept
  const brandScale = brandingPx ? Math.min(200 / brandingPx.width, 80 / brandingPx.height) : 0;
  return {
    background,
    image,
    until,
    timeout: positive(c.timeout, DEFAULT_TIMEOUT, 'timeout', warn),
    exit,
    animation,
    android: {
      animatedIcon: file(a.animatedIcon, 'android.animatedIcon'),
      animatedIconDuration: positive(a.animatedIconDuration, 1000, 'android.animatedIconDuration', warn),
      brandingImage: branding && brandingPx
        ? { file: branding, width: Math.round(brandingPx.width * brandScale), height: Math.round(brandingPx.height * brandScale) } : null,
    },
    overlay: until === 'content' || animation !== null || exit !== 'none',
    accent: cssColor(manifest?.theme_color)?.slice(0, 7) ?? null,
  };
}

function positive(v: unknown, fallback: number, what: string, warn: (m: string) => void): number {
  if (v === undefined) return fallback;
  if (typeof v === 'number' && v > 0 && Number.isFinite(v)) return v;
  warn(`splash.${what} ${JSON.stringify(v)}: a positive number; using ${fallback}`);
  return fallback;
}

/** What the native builds hash: the splash's files and its resolved settings. */
export function splashInputs(s: Splash): { files: string[]; key: string } {
  const files = [s.image?.light, s.image?.dark, s.animation?.file, s.android.animatedIcon, s.android.brandingImage?.file].filter((f): f is string => !!f);
  return { files, key: JSON.stringify({ ...s, image: s.image && { ...s.image, light: 0, dark: 0 }, animation: s.animation && { ...s.animation, file: path.extname(s.animation.file) } }) };
}

/** The compiled bundle's module map has @next-native/core/splash: the app renders `<Splash.Root>`. */
export function usesSplashRoot(bundleDir: string | null): boolean {
  if (!bundleDir) return false;
  try {
    const map = JSON.parse(fs.readFileSync(path.join(bundleDir, 'module-map.json'), 'utf8')) as Record<string, { builtin?: string | null }>;
    return Object.values(map).some((m) => m.builtin === 'next-native/splash');
  } catch {
    return false;
  }
}

/** The runtime's settings (Info.plist `NNSplash`, Android's `nn_splash` string): only for an overlay. `root`: the app
 *  renders `<Splash.Root>` (Android: its overlay is made in onCreate, so the system splash hands over to the same picture;
 *  iOS lifts the root before its first frame commits, the launch screen's end). A root alone: its exit's default. */
export function runtimeSettings(s: Splash, root = false): Record<string, string | number> | null {
  if (!s.overlay && !root) return null;
  return {
    until: s.until,
    timeout: s.timeout,
    exit: s.overlay ? s.exit : 'fade',
    ...(root ? { root: 1 } : {}),
    ...(s.image ? { imageWidth: s.image.width, imageHeight: s.image.height } : {}),
    ...(s.animation ? { animation: s.animation.kind, animationWidth: s.animation.width === 'full' ? 0 : s.animation.width } : {}),
  };
}

// ---- iOS ---------------------------------------------------------------------------------------------------------

const rgba = (hex: string) => {
  const n = (i: number) => (parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255).toFixed(3);
  return { red: n(0), green: n(1), blue: n(2), alpha: n(3) };
};
const DARK = [{ appearance: 'luminosity', value: 'dark' }];

/**
 * The launch screen's asset catalog (`NNSplashBackground` colour, `NNSplashImage` at @3x of `imageWidth` points, dark
 * variants) in `dir/Splash.xcassets`, and the files the app gets (`dir/files`: the animation as `nn-splash.<ext>`).
 * Returns the Info.plist entries: `UILaunchScreen` and, for an overlay, `NNSplash`.
 */
export function writeIosSplash(s: Splash, dir: string): { plist: string; xcassets: string | null; files: string | null } {
  fs.rmSync(dir, { recursive: true, force: true });
  const accent = s.accent ? `<key>NNAccentColor</key><string>${s.accent}</string>` : '';
  if (!s.background && !s.image && !s.overlay) return { plist: `<key>UILaunchScreen</key><dict/>${accent}`, xcassets: null, files: null };
  const cat = path.join(dir, 'Splash.xcassets');
  const json = (rel: string, v: unknown) => {
    fs.mkdirSync(path.join(cat, rel), { recursive: true });
    fs.writeFileSync(path.join(cat, rel, 'Contents.json'), JSON.stringify(v, null, 2));
  };
  json('', { info: { author: 'next-native', version: 1 } });
  let launch = '';
  if (s.background) {
    const color = (hex: string) => ({ 'color-space': 'srgb', components: rgba(hex) });
    json('NNSplashBackground.colorset', { info: { author: 'next-native', version: 1 }, colors: [
      { idiom: 'universal', color: color(s.background.light) },
      { idiom: 'universal', appearances: DARK, color: color(s.background.dark) },
    ] });
    launch += '<key>UIColorName</key><string>NNSplashBackground</string>';
  }
  if (s.image) {
    const images: Record<string, unknown>[] = [];
    for (const [variant, src] of [['light', s.image.light], ['dark', s.image.dark]] as const) {
      if (!src) continue;
      const name = `splash-${variant}@3x.png`;
      fs.mkdirSync(path.join(cat, 'NNSplashImage.imageset'), { recursive: true });
      // @3x of the point size: one file, scaled down on 2x screens (exact on 3x phones)
      execFileSync('sips', ['-s', 'format', 'png', '--resampleWidth', String(Math.round(s.image.width * 3)), src, '--out',
        path.join(cat, 'NNSplashImage.imageset', name)], { stdio: 'ignore' });
      images.push({ idiom: 'universal', scale: '3x', filename: name, ...(variant === 'dark' ? { appearances: DARK } : {}) });
    }
    json('NNSplashImage.imageset', { info: { author: 'next-native', version: 1 }, images });
    launch += '<key>UIImageName</key><string>NNSplashImage</string>';
  }
  let files: string | null = null;
  if (s.animation) {
    files = path.join(dir, 'files');
    fs.mkdirSync(files, { recursive: true });
    fs.copyFileSync(s.animation.file, path.join(files, `nn-splash${path.extname(s.animation.file).toLowerCase()}`));
  }
  const settings = runtimeSettings(s);
  const dict = settings ? `<key>NNSplash</key><dict>${Object.entries(settings).map(([k, v]) =>
    typeof v === 'number' ? `<key>${k}</key><real>${v}</real>` : `<key>${k}</key><string>${v}</string>`).join('')}${
    s.animation ? `<key>file</key><string>nn-splash${path.extname(s.animation.file).toLowerCase()}</string>` : ''}</dict>` : '';
  return { plist: `<key>UILaunchScreen</key><dict>${launch}</dict>${dict}${statusBar(s)}${accent}`, xcassets: cat, files };
}

/** WCAG 2 relative luminance of `#rrggbb[aa]`: below 0.179 white text contrasts more than black. */
export function isDarkColor(hex: string): boolean {
  const lin = (i: number) => { const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(0) + 0.7152 * lin(1) + 0.0722 * lin(2) < 0.179;
}

/** The launch screen's status bar, readable on a splash colour that is dark (or light) in both appearances (Edge's
 *  #0d0d0d on a light-mode phone: light text); one that follows the appearance keeps the default. The runtime's splash
 *  overlay keeps it after the launch screen (NNSplash.statusBarStyle). */
function statusBar(s: Splash): string {
  if (!s.background) return '';
  const light = isDarkColor(s.background.light), dark = isDarkColor(s.background.dark);
  if (light !== dark) return '';
  return `<key>UIStatusBarStyle</key><string>${light ? 'UIStatusBarStyleLightContent' : 'UIStatusBarStyleDarkContent'}</string>`;
}

/** actool: the catalog → `out/Assets.car` (build-direct.sh copies `out` into the app). */
export function compileAssetCatalog(xcassets: string | string[], out: string, platform: 'sim' | 'device', minIOS: string): void {
  fs.mkdirSync(out, { recursive: true });
  // the app's icon (app-icon.ts writeIosAppIcon): actool makes the icon's loose files (Info.plist CFBundleIcons) too
  const icon = [xcassets].flat().some((c) => fs.existsSync(path.join(c, 'AppIcon.appiconset'))) ? ['--app-icon', 'AppIcon'] : [];
  execFileSync('xcrun', ['actool', ...[xcassets].flat(), ...icon, '--compile', out, '--platform', platform === 'sim' ? 'iphonesimulator' : 'iphoneos',
    '--minimum-deployment-target', minIOS, '--target-device', 'iphone', '--target-device', 'ipad', '--output-format', 'human-readable-text',
    '--output-partial-info-plist', path.join(out, '..', 'actool-partial.plist')], { stdio: 'pipe' });
  fs.rmSync(path.join(out, '..', 'actool-partial.plist'), { force: true });
}

// ---- Android -----------------------------------------------------------------------------------------------------

/**
 * Android's splash resources in `dir` (a res directory build-direct.mjs overlays; its themes read what is there):
 * `nn_splash_background` (values/, values-night/), `drawable/nn_splash_icon.xml` (the image in Android's 288 dp icon
 * box, or the animated icon), `drawable/nn_splash_window.xml` (API 29–30's window background), the branding image,
 * `raw/nn_splash_animation.<ext>` and the runtime's `nn_splash` settings.
 */
export function writeAndroidSplash(s: Splash, dir: string, root = false): string | null {
  fs.rmSync(dir, { recursive: true, force: true });
  if (!s.background && !s.image && !s.overlay && !root && !s.android.animatedIcon && !s.android.brandingImage && !s.accent) return null;
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const copy = (src: string, rel: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(src, path.join(dir, rel));
  };
  const head = '<?xml version="1.0" encoding="utf-8"?>\n<!-- generated by next-native (src/cli/splash.ts) -->\n';
  const argb = (hex: string) => `#${hex.slice(7, 9)}${hex.slice(1, 7)}`;
  const values: string[] = [];
  if (s.background) {
    values.push(`  <color name="nn_splash_background">${argb(s.background.light)}</color>`);
    put('values-night/nn_splash_colors.xml', `${head}<resources>\n  <color name="nn_splash_background">${argb(s.background.dark)}</color>\n</resources>\n`);
  }
  if (s.accent) put('values/nn_accent.xml', `${head}<resources>\n  <color name="nn_accent">#FF${s.accent.slice(1)}</color>\n</resources>\n`);
  const settings = runtimeSettings(s, root);
  if (settings) values.push(`  <string name="nn_splash" translatable="false">${Object.entries(settings).map(([k, v]) => `${k}=${v}`).join(';')}</string>`);
  if (values.length) put('values/nn_splash.xml', `${head}<resources>\n${values.join('\n')}\n</resources>\n`);
  const ns = 'xmlns:android="http://schemas.android.com/apk/res/android"';
  if (s.image) {
    const ext = (f: string) => (/\.jpe?g$/i.test(f) ? '.jpg' : path.extname(f).toLowerCase());
    copy(s.image.light, `drawable-nodpi/nn_splash_image${ext(s.image.light)}`);
    if (s.image.dark) copy(s.image.dark, `drawable-night-nodpi/nn_splash_image${ext(s.image.dark)}`);
    const logo = `<item android:width="${s.image.width}dp" android:height="${s.image.height}dp" android:gravity="center" android:drawable="@drawable/nn_splash_image" />`;
    // Android 12+ shows the icon drawable 288 dp wide (drawn into smaller bounds and scaled up: fixed dp sizes in it come
    // out 1.8× too big), masked to a 192 dp circle: fractional insets give the image its dp size whatever the bounds
    if (!s.android.animatedIcon) {
      const inset = (dp: number) => `${Math.max(0, ((1 - dp / ICON_BOX) / 2) * 100).toFixed(3)}%`;
      put('drawable/nn_splash_icon.xml', `${head}<inset ${ns} android:drawable="@drawable/nn_splash_image"\n    android:insetLeft="${inset(s.image.width)}" android:insetRight="${inset(s.image.width)}" android:insetTop="${inset(s.image.height)}" android:insetBottom="${inset(s.image.height)}" />\n`);
    }
    put('drawable/nn_splash_window.xml', `${head}<layer-list ${ns}>\n  <item android:drawable="@color/${s.background ? 'nn_splash_background' : 'nn_canvas'}" />\n  ${logo}\n</layer-list>\n`);
  }
  if (s.android.animatedIcon) copy(s.android.animatedIcon, 'drawable/nn_splash_icon.xml');
  if (s.android.brandingImage) {
    const b = s.android.brandingImage;
    copy(b.file, `drawable-nodpi/nn_splash_branding_image${path.extname(b.file).toLowerCase()}`);
    put('drawable/nn_splash_branding.xml', `${head}<layer-list ${ns}>\n  <item android:width="${b.width}dp" android:height="${b.height}dp" android:gravity="center" android:drawable="@drawable/nn_splash_branding_image" />\n</layer-list>\n`);
  }
  if (s.android.animatedIcon) put('values/nn_splash_duration.xml', `${head}<resources>\n  <integer name="nn_splash_icon_duration">${Math.round(s.android.animatedIconDuration)}</integer>\n</resources>\n`);
  if (s.animation) copy(s.animation.file, `raw/nn_splash_animation${path.extname(s.animation.file).toLowerCase()}`);
  return dir;
}

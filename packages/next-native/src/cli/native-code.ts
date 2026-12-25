// The app's own native code per platform (SPEC §4.9), for `next-native check` and `doctor`: the modules and overrides the
// builds discover (the compiler's discoverNative / discoverNativeAndroid, as ios/ and android/native-inputs.ts use them),
// and the files they compile in without registering.
import path from 'node:path';
import { loadCompiler } from './compiler.ts';
import { manifestFragment, mergeManifests } from '../compiler/native-packages.ts';
import { androidPackageArtifacts, nativePackageLines, nativePackages } from './native-packages.ts';
import fs from 'node:fs';
import { pkgDir, readConfigFile } from './project.ts';
import { DEFAULT_BUNDLE_ID } from '../compiler/config.ts';
import { targetLines } from '../compiler/extension-targets.ts';

export interface NativeCode {
  ios: { modules: string[]; overrides: string[]; tabBar?: string };
  android: { modules: string[]; overrides: string[]; tabBar?: string };
  /** `<name>.ios.swift` / `<name>.android.kt` files that are compiled in but replace nothing, with why */
  unregistered: string[];
  /** packages with native code (direct dependencies with a "next-native" field): one line each, what they bring */
  packages: string[];
  /** extension targets (native/{ios,android}/targets): one line per platform, none without targets */
  targets: string[];
}

/** The app's own file: inside the app's folder and not the package's (an installed next-native is in
 *  <app>/node_modules/@next-native/core, so its built-in modules, Camera, are inside the app's folder too). */
export function ownFile(dir: string, f: string): boolean {
  const inside = (root: string) => { const r = path.relative(root, f); return !r.startsWith('..') && !path.isAbsolute(r); };
  return inside(dir) && !inside(pkgDir) && !f.split(path.sep).includes('node_modules');
}

export async function nativeCode(dir: string): Promise<NativeCode> {
  const c = await loadCompiler();
  const [ios, android] = await Promise.all([c.discoverNative(dir), c.discoverNativeAndroid(dir)]);
  const pkgs = nativePackages(dir);
  androidPackageArtifacts(pkgs); // two builds of one Maven artifact: the Android build would stop (doctor fails)
  // a manifest fragment that does not parse, or two that conflict: the Android build would stop (doctor fails with its message)
  mergeManifests(pkgs.filter((k) => k.android.manifest).map((k) => ({ pkg: k.name, ...manifestFragment(k.name, k.android.manifest!, 'app.id') })));
  const inside = (root: string | null, f: string) => !!root && !path.relative(root, f).startsWith('..');
  const byPackage = (mods: { name: string; file: string }[], root: (k: (typeof pkgs)[number]) => string | null) =>
    Object.fromEntries(pkgs.map((k) => [k.name, mods.filter((m) => inside(root(k), m.file)).map((m) => m.name)]));
  const own = (f: string) => ownFile(dir, f) && !pkgs.some((k) => !k.app && inside(k.dir, f)); // a package's: listed with it
  const rel = (f: string) => path.relative(dir, f);
  const registered = new Set([...ios.overrides.map((o) => o.file), ...android.overrides.map((o) => o.file)]);
  const unregistered = [
    ...ios.swiftFiles.filter((f) => f.endsWith('.ios.swift') && !registered.has(f))
      .map((f) => `${rel(f)}: no type conforming to NNSwiftUIComponent / NNUIKitComponent, or no client component beside it`),
    ...android.overrideFiles.filter((f) => !registered.has(f))
      .map((f) => `${rel(f)}: no View class implementing NNViewComponent, or no client component beside it`),
  ];
  return {
    ios: { modules: ios.modules.filter((m) => own(m.file)).map((m) => m.name), overrides: ios.overrides.map((o) => `${rel(o.file)} (${o.kind === 'swiftui' ? 'SwiftUI' : 'UIKit'})`), ...(ios.tabBar && { tabBar: `${ios.tabBar.swiftType} (${rel(ios.tabBar.file)})` }) },
    android: { modules: android.modules.filter((m) => own(m.file)).map((m) => m.name), overrides: android.overrides.map((o) => rel(o.file)), ...(android.tabBar && { tabBar: `${android.tabBar.kotlinType.split('.').pop()} (${rel(android.tabBar.file)})` }) },
    unregistered,
    packages: nativePackageLines(pkgs, { ios: byPackage(ios.modules, (k) => k.ios.sources), android: byPackage(android.modules, (k) => k.android.sources) }),
    targets: appTargetLines(dir),
  };
}

/** The extension targets' lines (a wrong target.json throws: the builds would stop with the same message). */
function appTargetLines(dir: string): string[] {
  const file = path.join(dir, 'next-native.config.json');
  const c = fs.existsSync(file) ? readConfigFile(file, () => {}) : {};
  const bundleId = c.ios?.bundleId ?? DEFAULT_BUNDLE_ID;
  return targetLines(dir, bundleId, c.android?.applicationId ?? bundleId) ?? [];
}

/** One line per platform ("iOS: modules Demo; overrides app/x.ios.swift (SwiftUI)") and one per package with native
 *  code, or null when the app has none. */
export function nativeCodeLines(n: NativeCode): string[] | null {
  const line = (name: string, p: NativeCode['ios']) =>
    `${name}: ${p.modules.length ? `modules ${p.modules.join(', ')}` : 'no modules'}; ${p.overrides.length ? `overrides ${p.overrides.join(', ')}` : 'no overrides'}${p.tabBar ? `; tab bar hook ${p.tabBar}` : ''}`;
  if (!n.ios.tabBar && !n.android.tabBar && !n.ios.modules.length && !n.ios.overrides.length && !n.android.modules.length && !n.android.overrides.length && !n.unregistered.length && !n.packages.length && !n.targets.length) return null;
  return [line('iOS', n.ios), line('Android', n.android), ...n.packages.map((l) => `package ${l}`), ...n.targets];
}

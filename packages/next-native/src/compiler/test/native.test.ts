// discoverNative + generateRegistration (SPEC §4.9).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/native.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverNative, discoverNativeAndroid, generateAndroidRegistration, generateRegistration, nativeUse } from '../index.ts';
import { packChunks } from '../web-islands.ts';

const DEMO = fileURLToPath(new URL('../../../../../apps/demo/', import.meta.url));
// Tests over the working repository's demo apps skip where those are absent (the public export: scripts/public-export).
const NO_DEMO = !fs.existsSync(DEMO) && 'apps/demo is not here';

test('finds the demo override beside its client component', { skip: NO_DEMO }, async () => {
  const d = await discoverNative(DEMO);
  const file = path.join(DEMO, 'app/components/platform-badge.ios.swift');
  assert.deepEqual(d.overrides.sort((a, b) => a.modulePath.localeCompare(b.modulePath)), [
    { modulePath: '[project]/apps/demo/app/components/native-counter.tsx', swiftType: 'NativeCounter', kind: 'swiftui', file: path.join(DEMO, 'app/components/native-counter.ios.swift') },
    { modulePath: '[project]/apps/demo/app/components/platform-badge.tsx', swiftType: 'PlatformBadge', kind: 'swiftui', file },
  ]);
  assert.ok(d.swiftFiles.includes(file));
});

test('user modules, UIKit overrides and the generated Swift', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-'));
  const write = (rel: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), src);
  };
  write('native/ios/haptics/HapticsModule.swift', 'public final class HapticsModule: NSObject, NNModule {\n  static let moduleName = "Haptics"\n}\n');
  write('native/ios/Helpers.swift', 'struct Helper {}\n');
  write('app/chart.tsx', '"use client";\nexport default function Chart() { return null; }\n');
  write('app/chart.ios.swift', 'final class Chart: UIView, NNUIKitComponent {\n}\n');
  write('app/orphan.ios.swift', 'struct Orphan: NNSwiftUIComponent {}\n'); // no sibling .tsx: ignored
  try {
    const d = await discoverNative(dir);
    const haptics = d.modules.find((m) => m.swiftType === 'HapticsModule');
    assert.equal(haptics?.name, 'Haptics');
    assert.deepEqual(d.overrides.map((o) => [o.modulePath, o.swiftType, o.kind]), [['[project]/app/chart.tsx', 'Chart', 'uikit']]);
    assert.ok(d.swiftFiles.includes(path.join(dir, 'native/ios/Helpers.swift')), 'helper sources are compiled too');
    const swift = generateRegistration(d);
    assert.match(swift, /@_silgen_name\("nn_app_modules"\) public func nnAppModules\(\) -> \[NNModule\.Type\] \{ \[.*HapticsModule\.self.*\] \}/);
    assert.match(swift, /"\[project\]\/app\/chart\.tsx": \.uikit\(Chart\.self\),/);
    // no module with app hooks: NNAppDelegate gets no remote-notification callbacks (MAIN's delegate)
    assert.deepEqual(d.appHooks, []);
    assert.doesNotMatch(swift, /didRegisterForRemoteNotifications|extension NNAppDelegate|import UIKit/);
    // hooks in the declaration or in an extension: the forwarders, once
    write('native/ios/push/PushModule.swift', 'final class PushModule: NSObject, NNModule, NNAppHooks {\n}\n');
    write('native/ios/other/OtherModule.swift', 'final class OtherModule: NSObject, NNModule {\n}\nextension OtherModule: NNAppHooks {\n}\n');
    write('native/ios/Unrelated.swift', 'struct NotAModule: NNAppHooks {}\n'); // not a module: never called, no forwarders for it
    const h = await discoverNative(dir);
    assert.deepEqual(h.appHooks?.sort(), ['OtherModule', 'PushModule']);
    const hooked = generateRegistration(h);
    assert.match(hooked, /^\/\/ Generated[^\n]*\n\nimport UIKit\n/);
    assert.equal(hooked.match(/extension NNAppDelegate \{/g)?.length, 1);
    assert.match(hooked, /@objc\(application:didRegisterForRemoteNotificationsWithDeviceToken:\)\n {4}func application\(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data\) \{\n {8}nnAppHooksDidRegister\(deviceToken: deviceToken\)/);
    assert.match(hooked, /didFailToRegisterForRemoteNotificationsWithError error: Error\)/);
    fs.rmSync(path.join(dir, 'native/ios/push'), { recursive: true });
    fs.rmSync(path.join(dir, 'native/ios/other'), { recursive: true });
    assert.deepEqual((await discoverNative(dir)).appHooks, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('several Swift modules in one file: each its own moduleName', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-'));
  fs.mkdirSync(path.join(dir, 'native/ios'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'native/ios/Pair.swift'), [
    'final class AModule: NSObject, NNModule {', '  static let moduleName = "Alpha"', '  init(context: NNModuleContext) {}', '}',
    'struct Helper { static let moduleName = "NotAModule" }',
    'final class BModule: NNModule {', '  init(context: NNModuleContext) {}', '}',
    'extension BModule {', '  static var moduleName: String { "Beta" }', '}',
    'final class CameraRollModule: NNModule {', '  init(context: NNModuleContext) {}', '}', // no name: the type's minus "Module"
  ].join('\n'));
  try {
    const d = await discoverNative(dir);
    const own = d.modules.filter((m) => m.file.startsWith(dir)).map((m) => [m.swiftType, m.name]);
    assert.deepEqual(own, [['AModule', 'Alpha'], ['BModule', 'Beta'], ['CameraRollModule', 'CameraRoll']]); // MAIN: Alpha, Alpha, Alpha
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Swift module\'s moduleName past its nested types (and class funcs), not a nested type\'s', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-'));
  fs.mkdirSync(path.join(dir, 'native/ios'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'native/ios/Pay.swift'), [
    'final class PayModule: NNModule {', '  private enum Keys { static let token = "t" }',
    '  class func helper() -> String { "{" } // a brace in a string: "}"', '  static let moduleName = "acme-pay"',
    '  init(context: NNModuleContext) {}', '}',
    'final class ShopModule: NNModule {', '  struct Config { static let moduleName = "NotShop" }', '  init(context: NNModuleContext) {}', '}',
  ].join('\n'));
  try {
    const d = await discoverNative(dir);
    const own = d.modules.filter((m) => m.file.startsWith(dir)).map((m) => [m.swiftType, m.name]);
    assert.deepEqual(own, [['PayModule', 'acme-pay'], ['ShopModule', 'Shop']]); // before the fix: Pay, NotShop
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('empty registration compiles to empty literals (and the app\'s main: the runtime is the module NNRuntime)', () => {
  assert.equal(generateRegistration({ modules: [], overrides: [], swiftFiles: [] }), `// Generated by next-native (src/compiler/native.ts). Do not edit.

@_silgen_name("nn_app_modules") public func nnAppModules() -> [NNModule.Type] { [] }
@_silgen_name("nn_app_overrides") public func nnAppOverrides() -> [String: NNOverrideFactory] {
    [:]
}
// The app's code on the system tab bar (NNTabBarCustomizing), or none.
@_silgen_name("nn_app_tab_bar") public func nnAppTabBar() -> NNTabBarCustomizing.Type? { nil }

@main enum NNGeneratedMain {
    static func main() { nnRunApp() }
}
`);
  // the symbol names ios/Link/NNAppLink.swift declares
  const link = fs.readFileSync(new URL('../../../ios/Link/NNAppLink.swift', import.meta.url), 'utf8');
  for (const name of ['nn_app_modules', 'nn_app_overrides', 'nn_app_tab_bar']) assert.ok(link.includes(`@_silgen_name("${name}")`), name);
});

test('the app\'s tab bar hook (NNTabBarCustomizing): registered on both platforms, two are an error, none changes nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-tabbar-hook-'));
  const write = (f: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
  write('package.json', '{"name": "x"}');
  try {
    const none = [generateRegistration(await discoverNative(dir)), generateAndroidRegistration(await discoverNativeAndroid(dir))];
    assert.match(none[0], /nnAppTabBar\(\) -> NNTabBarCustomizing\.Type\? \{ nil \}/);
    assert.doesNotMatch(none[1], /TabBar/);
    write('native/ios/Bar.swift', 'import UIKit\n\n@MainActor final class Bar: NSObject, NNTabBarCustomizing {\n  func configure(_ c: UITabBarController, context: NNTabBarContext) {}\n}\n');
    write('native/android/Bar.kt', 'package acme.app\n\nclass Bar : NNTabBarCustomizing {\n  override fun configure(bar: NNTabBar, reason: NNTabBar.Reason) {}\n}\n');
    const ios = await discoverNative(dir);
    assert.deepEqual(ios.tabBar, { swiftType: 'Bar', file: path.join(dir, 'native/ios/Bar.swift') });
    assert.match(generateRegistration(ios), /@_silgen_name\("nn_app_tab_bar"\) public func nnAppTabBar\(\) -> NNTabBarCustomizing\.Type\? \{ Bar\.self \}/);
    const android = await discoverNativeAndroid(dir);
    assert.equal(android.tabBar?.kotlinType, 'acme.app.Bar');
    assert.match(generateAndroidRegistration(android), /object NNGeneratedTabBar \{\n {4}fun create\(\): dev\.nextnative\.modules\.NNTabBarCustomizing = acme\.app\.Bar\(\)\n\}/);
    write('native/ios/Other.swift', 'final class Other {}\nextension Other: NNTabBarCustomizing {\n}\n');
    write('native/android/Other.kt', 'class Other : NNTabBarCustomizing\n');
    await assert.rejects(discoverNative(dir), /two types conform to NNTabBarCustomizing .*Bar\.swift.*Other\.swift/);
    await assert.rejects(discoverNativeAndroid(dir), /two types conform to NNTabBarCustomizing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Android: the demo module and override beside its client component', { skip: NO_DEMO }, async () => {
  const d = await discoverNativeAndroid(DEMO);
  assert.deepEqual(d.overrides, [
    { modulePath: '[project]/apps/demo/app/components/native-counter.tsx', kotlinType: 'app.demo.NativeCounter', file: path.join(DEMO, 'app/components/native-counter.android.kt') },
    { modulePath: '[project]/apps/demo/app/components/platform-badge.tsx', kotlinType: 'app.demo.PlatformBadge', file: path.join(DEMO, 'app/components/platform-badge.android.kt') },
  ]);
  assert.ok(d.modules.some((m) => m.name === 'Demo' && m.kotlinType === 'app.demo.DemoModule'));
  assert.match(generateAndroidRegistration(d),
    /"\[project\]\/apps\/demo\/app\/components\/platform-badge\.tsx" to dev\.nextnative\.modules\.NNOverrides\.component \{ c, p -> app\.demo\.PlatformBadge\(c, p\) \},/);
});

test('Android: the framework AppStore, AppleSignIn, Camera, Image and SecureStore modules, user modules, overrides and NNGenerated.kt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-android-'));
  const write = (rel: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), src);
  };
  write('native/android/haptics/HapticsModule.kt',
    'package app.haptics\n\nclass HapticsModule(\n    private val context: NNModuleContext,\n) : NNModule {\n    companion object { const val moduleName = "Haptics" }\n}\n');
  write('native/android/Helpers.kt', 'package app\n\nclass Helper : Any() {\n}\n');
  // two modules in one file: each its own companion's name, a class without a body too
  write('native/android/Pair.kt', 'package app\n\nclass AModule(c: NNModuleContext) : NNModule {\n  companion object { const val moduleName = "Alpha" }\n}\n' +
    'class BetaModule(c: NNModuleContext) : NNModule\n');
  write('app/chart.tsx', '"use client";\nexport default function Chart() { return null; }\n');
  write('app/chart.android.kt', 'package app.ui\n\nclass Chart(context: Context, props: NNProps) :\n    FrameLayout(ContextThemeWrapper(context, 0)),\n    NNViewComponent {\n}\n');
  write('app/orphan.android.kt', 'package app.ui\n\nclass Orphan(context: Context, props: NNProps) : View(context), NNViewComponent\n'); // no sibling
  write('app/util.tsx', '"use client";\nexport default function Util() { return null; }\n');
  write('app/util.android.kt', 'package app.ui\n\nobject Util\n'); // no NNViewComponent: compiled in only
  try {
    const d = await discoverNativeAndroid(dir);
    // Discovery sorts absolute source paths. TMPDIR can sort on either side of the framework.
    const modules = d.modules.map((m) => [m.name, m.kotlinType]);
    assert.deepEqual(modules.sort(), [
      ['Alpha', 'app.AModule'],
      ['AppStore', 'dev.nextnative.modules.appstore.AppStoreModule'],
      ['AppleSignIn', 'dev.nextnative.modules.applesignin.AppleSignInModule'],
      ['Beta', 'app.BetaModule'],
      ['Camera', 'dev.nextnative.modules.camera.CameraModule'],
      ['Haptics', 'app.haptics.HapticsModule'],
      ['Image', 'dev.nextnative.modules.image.ImageModule'],
      ['SecureStore', 'dev.nextnative.modules.securestore.SecureStoreModule'],
    ]);
    assert.deepEqual(d.overrides.map((o) => [o.modulePath, o.kotlinType]), [['[project]/app/chart.tsx', 'app.ui.Chart']]);
    assert.equal(d.overrideFiles.length, 3);
    for (const f of ['app/chart.android.kt', 'app/orphan.android.kt', 'app/util.android.kt']) assert.ok(d.kotlinFiles.includes(path.join(dir, f)), f);
    assert.ok(d.kotlinFiles.includes(path.join(dir, 'native/android/Helpers.kt')), 'helper sources are compiled too');
    const kt = generateAndroidRegistration(d);
    assert.match(kt, /^package dev\.nextnative\.generated$/m);
    assert.match(kt, /"Camera" to \{ c -> dev\.nextnative\.modules\.camera\.CameraModule\(c\) \},/);
    assert.match(kt, /"Haptics" to \{ c -> app\.haptics\.HapticsModule\(c\) \},/);
    assert.match(kt, /const val NATIVE_HASH = "[0-9a-f]{16}"/);
    assert.match(kt, /"native\/android\/Helpers\.kt",/);
    assert.match(kt, /"\[project\]\/app\/chart\.tsx" to dev\.nextnative\.modules\.NNOverrides\.component \{ c, p -> app\.ui\.Chart\(c, p\) \},/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a module or override declared with attributes on its line (@objc, @MainActor, @Keep) is found on both platforms', async () => {
  // error-dx-audit: `@objc final class Greeter: NSObject, NNModule` registered nothing, silently (doctor: "none")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-attr-'));
  const write = (rel: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), src);
  };
  write('native/ios/Greeter.swift', '@objc final class GreeterModule: NSObject, NNModule {\n  static let moduleName = "Greeter"\n}\n'
    + '@MainActor @objc(Pinger) public final class PingerModule: NSObject, NNModule {}\n@available(iOS 17, *) final class TiltModule: NSObject, NNModule {}\n');
  write('app/card.tsx', '"use client";\nexport default function Card() { return null; }\n');
  write('app/card.ios.swift', '@MainActor struct Card: NNSwiftUIComponent {}\n');
  write('native/android/Greeter.kt', '@Keep class GreeterModule(context: NNModuleContext) : NNModule {\n  companion object { const val moduleName = "Greeter" }\n}\n');
  write('app/card.android.kt', '@Suppress("unused") class Card(context: Context) : View(context), NNViewComponent {\n}\n');
  try {
    const ios = await discoverNative(dir);
    assert.deepEqual(ios.modules.filter((m) => m.file.startsWith(dir)).map((m) => m.name).sort(), ['Greeter', 'Pinger', 'Tilt']);
    assert.deepEqual(ios.overrides.map((o) => o.swiftType), ['Card']);
    const android = await discoverNativeAndroid(dir);
    assert.deepEqual(android.modules.filter((m) => m.file.startsWith(dir)).map((m) => m.name), ['Greeter']);
    assert.deepEqual(android.overrides.map((o) => o.kotlinType), ['Card']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a release build compiles in the framework modules its client code calls, and the camera only when something opens it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-use-'));
  const write = (rel: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), src);
  };
  const bundle = path.join(dir, 'bundle');
  const use = async (js: string) => {
    write('bundle/islands/x.js', js);
    const u = nativeUse(dir, bundle);
    return { camera: u.camera, ios: (await discoverNative(dir, u)).modules.map((m) => m.name), android: (await discoverNativeAndroid(dir, u)).modules.map((m) => m.name) };
  };
  try {
    write('package.json', '{}');
    write('app/page.tsx', 'export default () => <p>no camera</p>;\n');
    write('bundle/manifest.json', '{}');
    // what the minifier makes of it: a Camera icon or label is not the module
    assert.deepEqual(await use('r("Camera",[["path",{d:"M0"}]]);jsx("p",{children:"Camera"});x.addEventListener("a",f,{capture:!0});o={type:"fire"}'), { camera: false, ios: [], android: [] });
    assert.deepEqual(await use('globalThis.__nnModules.call(`SecureStore`,e,...t);g.call("Image","resize",u)'),
      { camera: false, ios: ['Image', 'SecureStore'], android: ['Image', 'SecureStore'] });
    assert.deepEqual(await use("(0,n.callNative)('Camera','takePhoto',{})"), { camera: true, ios: ['Camera'], android: ['Camera'] });
    // a file input's `capture`, or a web view's file menu
    for (const js of ['jsx(`input`,{ref:e,type:`file`,capture:`environment`})', 'i.type="file"', 'i.setAttribute("type","file")', 'jsx("iframe",{src:u})'])
      assert.deepEqual(await use(js), { camera: true, ios: [], android: [] }, js);
    assert.equal((await use('')).camera, false);
    write('app/upload.tsx', 'export const Upload = () => <input type="file" accept="image/*" capture />;\n'); // a server component's markup
    assert.equal((await use('')).camera, true);
    fs.rmSync(path.join(dir, 'app/upload.tsx'));
    // a web island's chunk: release keeps it in web/islands.pack only (packChunks)
    const packed = async (js: string) => {
      write('bundle/web/islands/i0.js', js);
      packChunks(path.join(bundle, 'web'), ['i0.js']);
      assert.ok(!fs.existsSync(path.join(bundle, 'web/islands')));
      return use('');
    };
    assert.deepEqual(await packed('async function s(e){return await r().call(`SecureStore`,`getItem`,e)}'), { camera: false, ios: ['SecureStore'], android: ['SecureStore'] });
    assert.deepEqual(await packed('const u=()=>jsx(`input`,{type:`file`,accept:`image/*`})'), { camera: true, ios: [], android: [] });
    assert.deepEqual(await packed('const u=()=>jsx(`p`,{children:`SecureStore`})'), { camera: false, ios: [], android: [] });
    write('native/ios/Scan.swift', 'import AVFoundation\nlet s = AVCaptureSession()\n'); // the app's own camera code
    assert.equal((await use('')).camera, true);
    // dev and debug builds: everything
    assert.deepEqual((await discoverNative(dir)).modules.map((m) => m.name), ['AppStore', 'AppleSignIn', 'Camera', 'Image', 'SecureStore']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NNGenerated.kt: a `$` in a module name or a path stays a character (Kotlin string templates; antigravity-security M13)', () => {
  const kt = generateAndroidRegistration({ projectDir: '/p', modules: [{ name: 'Pay$Kit', kotlinType: 'app.PayModule', file: '/p/native/android/Pay.kt' }], appHooks: [],
    overrides: [{ modulePath: '[project]/app/${x}/chart.tsx', kotlinType: 'app.ui.Chart', file: '/p/app/${x}/chart.android.kt' }], overrideFiles: ['/p/app/${x}/chart.android.kt'], kotlinFiles: [] });
  assert.match(kt, /"Pay\\\$Kit" to \{ c -> app\.PayModule\(c\) \},/);
  assert.match(kt, /"\[project\]\/app\/\\\$\{x\}\/chart\.tsx" to /);
  assert.match(kt, /"app\/\\\$\{x\}\/chart\.android\.kt",/);
  assert.doesNotMatch(kt.replace(/\\\$/g, ''), /\$/, 'an unescaped $ in a string literal');
});

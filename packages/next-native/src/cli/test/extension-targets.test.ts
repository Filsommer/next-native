// Native extension targets (src/compiler/extension-targets.ts, src/cli/ios/extension-targets.ts,
// src/cli/android/extension-targets.ts): native/{ios,android}/targets/<name>/target.json, checked; the iOS targets'
// Info.plist, entitlements and Xcode targets; the Android targets' manifest elements; the SharedData module only for
// apps with targets. Run: node --experimental-strip-types --no-warnings --test src/cli/test/extension-targets.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { renderManifest } from '../../../android/scripts/build-direct.mjs';
import { androidTargets, iosAppGroup, iosTargets, targetLines } from '../../compiler/extension-targets.ts';
import { discoverNative, discoverNativeAndroid } from '../../compiler/native.ts';
import { mergeManifests } from '../../compiler/native-packages.ts';
import { androidTargetFragments, targetManifest } from '../android/extension-targets.ts';
import { appTargetPlist, targetEntitlements, targetInfoPlist, targetSources } from '../ios/extension-targets.ts';
import { pbxproj, type XcodeProjectSpec } from '../ios/xcodeproj.ts';
import { iosPackageKeys } from '../native-packages.ts';
import type { NNConfig, Project } from '../project.ts';

function withApp(body: (dir: string, write: (rel: string, text: string) => void) => Promise<void> | void) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-targets-')));
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write('package.json', JSON.stringify({ name: 'web' }));
  return Promise.resolve(body(dir, write)).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}
const project = (dir: string): Project => ({ dir, appName: 'App', out: path.join(dir, '.next-native'),
  config: { name: 'My App', ios: { bundleId: 'dev.x', teamId: null, minIOS: '17.0' }, serverUrl: null, initialRoute: '/', version: '2.1', build: 7 } as NNConfig });

const WIDGET = '@main struct W: WidgetBundle { var body: some Widget { V() } }\n';

test('iOS targets: defaults (module, bundle id suffix, the App Group), the built-in share extension, Info.plist and entitlements', () => withApp((dir, write) => {
  write('native/ios/targets/widget/target.json', '{"kind": "widget"}');
  write('native/ios/targets/widget/W.swift', WIDGET);
  write('native/ios/targets/share-in/target.json', '{"kind": "share", "route": "/share", "displayName": "Send to X"}');
  const [share, widget] = iosTargets(dir);
  assert.equal(widget.module, 'WidgetExtension');
  assert.equal(widget.bundleIdSuffix, 'widget');
  assert.equal(widget.principalClass, null);
  assert.equal(share.module, 'ShareInExtension');
  assert.equal(share.principalClass, 'ShareInExtension.NNShareViewController');
  assert.deepEqual(targetSources(share).map((f) => path.basename(f)), ['NNSharedData.swift', 'NNShareViewController.swift']);
  assert.deepEqual(targetSources(widget).map((f) => path.basename(f)), ['W.swift', 'NNSharedData.swift']);
  assert.equal(iosAppGroup([share, widget], 'dev.x'), 'group.dev.x');

  const p = project(dir);
  const plist = targetInfoPlist(p, share, 'sim');
  for (const want of ['<key>CFBundleIdentifier</key><string>dev.x.share-in</string>', '<key>CFBundlePackageType</key><string>XPC!</string>',
    '<key>CFBundleShortVersionString</key><string>2.1</string>', '<key>CFBundleVersion</key><string>7</string>',
    '<key>NSExtensionPointIdentifier</key><string>com.apple.share-services</string>', '<key>NSExtensionPrincipalClass</key><string>ShareInExtension.NNShareViewController</string>',
    '<key>NSExtensionActivationSupportsWebURLWithMaxCount</key><integer>1</integer>', '<key>NNShareRoute</key><string>/share</string>',
    '<key>NNAppScheme</key><string>nn-dev.x</string>', '<key>NNAppGroup</key><string>group.dev.x</string>', '<key>CFBundleDisplayName</key><string>Send to X</string>',
    '<string>iPhoneSimulator</string>']) assert.ok(plist.includes(want), want);
  assert.match(targetInfoPlist(p, widget, 'device'), /com\.apple\.widgetkit-extension<\/string>.*<string>iPhoneOS<\/string>|<string>iPhoneOS<\/string>[\s\S]*widgetkit/);
  assert.ok(!targetInfoPlist(p, widget, 'sim').includes('NSExtensionPrincipalClass'));
  assert.deepEqual(targetEntitlements(widget, 'group.dev.x'), { 'com.apple.security.application-groups': ['group.dev.x'] });
  // the app gets the group too: entitlement and Info.plist NNAppGroup (SharedDataModule's suite)
  assert.deepEqual(iosPackageKeys(p).entitlements, { 'com.apple.security.application-groups': ['group.dev.x'] });
  assert.equal(appTargetPlist(p), '<key>NNAppGroup</key><string>group.dev.x</string>');
}));

test('iOS targets: target.json mistakes name the file', () => withApp((dir, write) => {
  const t = (json: string, swift = true) => {
    fs.rmSync(path.join(dir, 'native'), { recursive: true, force: true });
    write('native/ios/targets/x/target.json', json);
    if (swift) write('native/ios/targets/x/X.swift', WIDGET);
    return () => iosTargets(dir);
  };
  assert.throws(t('{"kind": "clip"}'), /native\/ios\/targets\/x\/target\.json: "kind" must be one of widget, share, notification-service/);
  assert.throws(t('{"kind": "widget", "colour": 1}'), /unknown field colour/);
  assert.throws(t('{"kind": "share"}', false), /needs a "route"/);
  assert.throws(t('{"kind": "share", "route": "share?x"}', false), /"route" must be a path/);
  assert.throws(t('{"kind": "widget"}', false), /no Swift files/);
  assert.throws(t('{"kind": "widget", "principalClass": "X"}'), /is the Swift @main type/);
  assert.throws(t('{"kind": "notification-service"}'), /needs a "principalClass"/);
  assert.throws(t('{"kind": "widget", "appGroup": "shared"}'), /"appGroup" must be/);
  // the built-in share extension hands the route to the app through the App Group: without one it would say "Sent to" and open nothing
  assert.throws(t('{"kind": "share", "route": "/share", "appGroup": false}', false), /the built-in share extension needs the App Group/);
  assert.throws(t('{"kind": "share", "route": "/share", "principalClass": "NNShareViewController", "appGroup": false}', false), /the built-in share extension needs the App Group/);
  assert.doesNotThrow(t('{"kind": "share", "principalClass": "MyShare", "appGroup": false}'));
  assert.throws(t('not json'), /not JSON/);
  fs.rmSync(path.join(dir, 'native'), { recursive: true, force: true });
  write('native/ios/targets/a/target.json', '{"kind": "widget", "appGroup": "group.one"}');
  write('native/ios/targets/a/A.swift', WIDGET);
  write('native/ios/targets/b/target.json', '{"kind": "widget", "appGroup": "group.two", "bundleIdSuffix": "a"}');
  write('native/ios/targets/b/B.swift', WIDGET);
  assert.throws(() => iosTargets(dir), /a and b have the same bundle id suffix "a"/);
  write('native/ios/targets/b/target.json', '{"kind": "widget", "appGroup": "group.two"}');
  assert.throws(() => iosTargets(dir), /one App Group per app/);
  // a notification service extension: its own principal class, in its module
  fs.rmSync(path.join(dir, 'native'), { recursive: true, force: true });
  write('native/ios/targets/rich/target.json', '{"kind": "notification-service", "principalClass": "NotificationService", "appGroup": false}');
  write('native/ios/targets/rich/N.swift', 'final class NotificationService: UNNotificationServiceExtension {}\n');
  const [rich] = iosTargets(dir);
  assert.equal(rich.principalClass, 'RichExtension.NotificationService');
  assert.equal(iosAppGroup([rich], 'dev.x'), null);
  assert.deepEqual(targetEntitlements(rich, null), {});
}));

test('the Xcode project: an extension target each, embedded and depended on; without targets the same project as with none', () => withApp((dir, write) => {
  write('native/ios/targets/widget/target.json', '{"kind": "widget"}');
  write('native/ios/targets/widget/W.swift', WIDGET);
  const spec: XcodeProjectSpec = { name: 'App', bundleId: 'dev.x', teamId: 'TEAM', minIOS: '17.0', runtimeDir: dir, yogaRoot: dir, extraSwift: [], bundleDir: null, infoPlist: '/x/Info.plist' };
  const plain = pbxproj(spec);
  assert.equal(pbxproj({ ...spec, extensions: [] }), plain);
  const withExt = pbxproj({ ...spec, extensions: [{ name: 'WidgetExtension', bundleId: 'dev.x.widget', dir: path.join(dir, 'native/ios/targets/widget'),
    extraSwift: ['/pkg/ios/Targets/NNSharedData.swift'], infoPlist: '/x/Info-device.plist', entitlements: '/x/target.entitlements', minIOS: '17.0' }] });
  for (const want of ['productType = "com.apple.product-type.app-extension"', 'path = "WidgetExtension.appex"', 'dstSubfolderSpec = 13',
    'name = "Embed Foundation Extensions"', 'PRODUCT_BUNDLE_IDENTIFIER = dev.x.widget;', 'CODE_SIGN_ENTITLEMENTS = "/x/target.entitlements";',
    'DEVELOPMENT_TEAM = TEAM;', 'membershipExceptions = ("target.json", );', 'isa = PBXTargetDependency', 'name = "NNSharedData.swift"']) assert.ok(withExt.includes(want), want);
  // the app's ids are the same as without the target (ids of the targets come after)
  const ids = (t: string) => [...t.matchAll(/\b(NN[0-9A-F]{22})\b/g)].map((m) => m[1]);
  assert.deepEqual(ids(withExt).filter((i) => ids(plain).includes(i)).slice(0, 5), ids(plain).slice(0, 5));
  assert.match(withExt, /targets = \(NN\w+, NN\w+, NN\w+, \);/); // the app, the runtime (NNRuntime: from source) and the widget
}));

// without targets: the bytes the project had before the targets, as sha256 of pbxproj() for three specs
// ( prints them from any commit's xcodeproj.ts); since
// ios-prebuilt-runtime the runtime is a target of its own (NNRuntime), so these are that commit's bytes, with the app linking it by
// -force_load of the runtime where it is built since the halo-store-build-4 fix (NN_RUNTIME_DIR_$(DEPLOYMENT_LOCATION): an
// archive could not find the $(BUILT_PRODUCTS_DIR) path; -all_load in between loaded every static archive)
test('the Xcode project without targets: the same bytes as before the targets (stored pre-merge hashes)', async () => {
  const { createHash } = await import('node:crypto');
  const base: XcodeProjectSpec = { name: 'App', bundleId: 'dev.x', teamId: 'TEAM', minIOS: '17.0', runtimeDir: '/rt', yogaRoot: '/yoga', extraSwift: [], bundleDir: null, infoPlist: '/x/Info.plist' };
  const specs: Record<string, [XcodeProjectSpec, string]> = {
    plain: [base, '865f2935051a8119d4abc1f3c4c1590801d139140c6698dfd84fba901eb31bf0'],
    noTeam: [{ ...base, teamId: null, bundleDir: '/b/nn' }, '0f3469094a7fe987438cd9f19e0ed9a7aa6fdedf5168f071129881d9f32ae8a5'],
    full: [{ ...base, extraSwift: ['/a/A.swift', '/a/B.swift'], bundleDir: '/b/nn', appIdentity: '/x/id.bin', runtimeExclude: ['README.md'],
      resources: ['/r/Splash.xcassets', '/r/s.json'], entitlements: '/x/app.entitlements', frameworks: [{ path: '/f/A.xcframework', embed: true }, { path: '/f/B.xcframework', embed: false }],
      ldflags: ['-lz'], swiftIncludes: ['/inc'], diagnostics: true }, 'f1c4de952304d7738419cad639476ddfda8b93a5cec6419a14c102fd60f1cb00'],
  };
  for (const [k, [spec, want]] of Object.entries(specs)) {
    assert.equal(createHash('sha256').update(pbxproj(spec)).digest('hex'), want, k);
    assert.equal(createHash('sha256').update(pbxproj({ ...spec, extensions: [] })).digest('hex'), want, `${k}, extensions: []`);
  }
});

test('the SharedData module and the targets\' Swift: compiled into the app only as they should', () => withApp(async (dir, write) => {
  write('native/ios/Mine.swift', 'final class MineModule: NSObject, NNModule { static let moduleName = "Mine" }\n');
  write('native/android/Mine.kt', 'package app\nclass MineModule(c: dev.nextnative.modules.NNModuleContext) : NNModule\n');
  const names = async () => [(await discoverNative(dir)).modules.map((m) => m.name), (await discoverNativeAndroid(dir)).modules.map((m) => m.name)];
  let [ios, android] = await names();
  assert.ok(!ios.includes('SharedData') && !android.includes('SharedData'), 'no targets: no SharedData');
  assert.ok(ios.includes('Mine') && android.includes('Mine'));
  write('native/ios/targets/widget/target.json', '{"kind": "widget"}');
  write('native/ios/targets/widget/W.swift', WIDGET + 'final class NotAppModule: NSObject, NNModule {}\n');
  const d = await discoverNative(dir);
  assert.ok(d.modules.some((m) => m.name === 'SharedData'), 'iOS targets: SharedData on iOS');
  assert.ok(!d.swiftFiles.some((f) => f.includes(`${path.sep}targets${path.sep}`)), 'a target\'s Swift is not the app\'s');
  [ios, android] = await names();
  assert.ok(!android.includes('SharedData'), 'no Android targets: none on Android');
  write('native/android/targets/share/target.json', '{"kind": "share", "route": "/share"}');
  [, android] = await names();
  assert.ok(android.includes('SharedData'));
}));

const PROVIDER = 'package app.demo.widget\n\nimport android.appwidget.AppWidgetProvider\n\nclass DemoWidget : AppWidgetProvider() {\n}\n';
const INFO = '<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android" android:initialLayout="@layout/w" />';

test('Android targets: a widget\'s provider and info found, a share target\'s alias after the activity with its route', () => withApp((dir, write) => {
  write('native/android/targets/widget/target.json', '{"kind": "widget", "label": "Counter & co"}');
  write('native/android/targets/widget/DemoWidget.kt', PROVIDER);
  write('native/android/targets/widget/res/xml/demo_info.xml', INFO);
  write('native/android/targets/widget/res/layout/w.xml', '<LinearLayout />');
  write('native/android/targets/share/target.json', '{"kind": "share", "route": "/share", "mimeTypes": ["text/plain", "image/*"]}');
  const [share, widget] = androidTargets(dir);
  assert.equal(widget.provider, 'app.demo.widget.DemoWidget');
  assert.equal(widget.info, 'demo_info');
  assert.equal(widget.res, path.join(dir, 'native/android/targets/widget/res'));
  const p = project(dir);
  assert.match(targetManifest(p, widget), /<receiver android:name="app\.demo\.widget\.DemoWidget" android:label="Counter &amp; co" android:exported="false">[\s\S]*APPWIDGET_UPDATE[\s\S]*android:resource="@xml\/demo_info"/);
  assert.match(targetManifest(p, share), /<activity-alias android:name="dev\.nextnative\.share\.Share" android:targetActivity="dev\.nextnative\.runtime\.MainActivity" android:label="My App"/);
  const merged = mergeManifests(androidTargetFragments(p));
  const manifest = renderManifest({ applicationId: 'dev.x', label: 'X', activity: 'dev.nextnative.runtime.MainActivity', config: 'release', permissions: [], manifestApplication: merged.application });
  const activityEnd = manifest.indexOf('</activity>');
  assert.ok(manifest.indexOf('<activity-alias') > activityEnd, 'the alias after its activity');
  assert.ok(manifest.indexOf('<receiver') < activityEnd, 'the receiver with the other children');
  for (const want of ['<action android:name="android.intent.action.SEND" />', '<data android:mimeType="image/*" />',
    '<meta-data android:name="dev.nextnative.share.route" android:value="/share" />']) assert.ok(manifest.includes(want), want);
  assert.deepEqual(targetLines(dir, 'dev.x', 'dev.x'), ['iOS targets: none', 'Android targets: share (share → /share), widget (widget app.demo.widget.DemoWidget) (in dev.x)']);
}));

test('Android targets: target.json mistakes name the file', () => withApp((dir, write) => {
  const t = (json: string, files: Record<string, string> = {}) => {
    fs.rmSync(path.join(dir, 'native'), { recursive: true, force: true });
    write('native/android/targets/w/target.json', json);
    for (const [f, text] of Object.entries(files)) write(`native/android/targets/w/${f}`, text);
    return () => androidTargets(dir);
  };
  assert.throws(t('{"kind": "widget"}'), /native\/android\/targets\/w\/target\.json: no Kotlin class extending AppWidgetProvider/);
  assert.throws(t('{"kind": "widget"}', { 'W.kt': PROVIDER }), /no res\/xml\/<name>\.xml with an <appwidget-provider>/);
  assert.throws(t('{"kind": "widget"}', { 'W.kt': PROVIDER, 'V.kt': PROVIDER.replace('DemoWidget', 'Other') }), /several AppWidgetProvider classes \(app\.demo\.widget\.DemoWidget, app\.demo\.widget\.Other\)/);
  assert.throws(t('{"kind": "widget", "info": "nope"}', { 'W.kt': PROVIDER, 'res/xml/a.xml': INFO }), /"info": res\/xml\/nope\.xml/);
  assert.throws(t('{"kind": "share"}'), /needs a "route"/);
  assert.throws(t('{"kind": "share", "route": "/s", "mimeTypes": ["text"]}'), /"mimeTypes" must be a list/);
  assert.throws(t('{"kind": "widget", "route": "/s"}', { 'W.kt': PROVIDER, 'res/xml/a.xml': INFO }), /"route" and "mimeTypes" are for kind "share"/);
  assert.doesNotThrow(t('{"kind": "widget", "provider": "x.Named", "info": "@xml/a"}', { 'res/xml/a.xml': INFO }));
}));

test("dev: a target's target.json, res/ and the targets' helpers are native inputs", async () => {
  const { isNativeInput, isAndroidNativeInput } = await import('../dev/native-watch.ts');
  for (const f of ['native/ios/targets/share/target.json', 'native/ios/targets/widget/W.swift', 'packages/next-native/ios/Targets/NNSharedData.swift']) assert.ok(isNativeInput(f), f);
  for (const f of ['native/android/targets/share/target.json', 'native/android/targets/widget/res/xml/info.xml']) assert.ok(isAndroidNativeInput(f), f);
  assert.ok(!isNativeInput('app/extension-targets/page.tsx'));
});

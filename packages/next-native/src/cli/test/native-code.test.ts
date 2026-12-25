// The app's native code as `check` and `doctor` report it (src/cli/native-code.ts), per platform (SPEC §4.9).
// Run: node --experimental-strip-types --no-warnings --test src/cli/test/native-code.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { nativeCode, nativeCodeLines, ownFile } from '../native-code.ts';
import { pkgDir } from '../project.ts';

test('modules and overrides per platform, and the files that replace nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-code-'));
  const write = (rel: string, src: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), src);
  };
  write('native/ios/Echo.swift', 'final class EchoModule: NSObject, NNModule {\n  static let moduleName = "Echo"\n}\n');
  write('native/android/Echo.kt', 'package app\n\nclass EchoModule(c: NNModuleContext) : NNModule {\n  companion object { const val moduleName = "Echo" }\n}\n');
  write('app/badge.tsx', '"use client";\nexport default function Badge() { return null; }\n');
  write('app/badge.ios.swift', 'struct Badge: NNSwiftUIComponent {}\n');
  write('app/badge.android.kt', 'package app\n\nclass Badge(context: Context, props: NNProps) : TextView(context), NNViewComponent\n');
  write('app/chart.tsx', '"use client";\nexport default function Chart() { return null; }\n');
  write('app/chart.android.kt', 'package app\n\nclass Chart(context: Context) : View(context)\n'); // not an NNViewComponent
  try {
    const n = await nativeCode(dir);
    assert.deepEqual(n.ios, { modules: ['Echo'], overrides: ['app/badge.ios.swift (SwiftUI)'] });
    assert.deepEqual(n.android, { modules: ['Echo'], overrides: ['app/badge.android.kt'] }); // the framework's Camera is not the app's
    assert.equal(n.unregistered.length, 1);
    assert.match(n.unregistered[0], /^app\/chart\.android\.kt: no View class implementing NNViewComponent/);
    assert.deepEqual(nativeCodeLines(n), ['iOS: modules Echo; overrides app/badge.ios.swift (SwiftUI)', 'Android: modules Echo; overrides app/badge.android.kt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an installed package's built-in modules are not the app's (node_modules/@next-native/core is inside the app dir)", () => {
  // npm install puts the package at <app>/node_modules/@next-native/core: its modules/camera is inside the app's folder
  const app = path.dirname(pkgDir.replace(/\/$/, ''));
  assert.equal(ownFile(app, path.join(pkgDir, 'modules/camera/android/CameraModule.kt')), false);
  assert.equal(ownFile(app, path.join(app, 'native/android/Echo.kt')), true);
  assert.equal(ownFile(pkgDir, path.join(os.tmpdir(), 'x/native/ios/Echo.swift')), false); // outside the app
});

test('an app without native code has no lines', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-code-'));
  try {
    assert.equal(nativeCodeLines(await nativeCode(dir)), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dev: a Kotlin or Swift compile error as file:line lines for the CLI and the dev overlay', async () => {
  const { compileErrors: kotlinErrors } = await import('../dev/native-watch.ts');
  const out = 'kotlinc (build server) exited with 1\n' +
    '/app/native/android/Demo.kt:12:5: error: unresolved reference \'nope\'.\n' +
    'e: file:///app/app/badge.android.kt:3:1: error: expecting a top level declaration\n' +
    '/repo/packages/next-native/android/runtime/kotlin/X.kt:1:1: error: other\nwarning: something\n';
  assert.equal(kotlinErrors(out, '/app'), "native/android/Demo.kt:12:5: error: unresolved reference 'nope'.\n" +
    'app/badge.android.kt:3:1: error: expecting a top level declaration\n/repo/packages/next-native/android/runtime/kotlin/X.kt:1:1: error: other');
  assert.equal(kotlinErrors('d8 failed', '/app'), null);
  // swiftc's source box under the error (and not the warnings around it); kotlinc's line + caret
  const swift = '/app/native/ios/Greeter.swift:9:9: error: expected \')\' in expression list\n' +
    ' 8 |         case "greet": promise.resolve("Hello"\n    |                                      `- note: to match this opening \'(\'\n' +
    ' 9 |         default: promise.reject("E", "x")\n    |         `- error: expected \')\' in expression list\n10 |         }\n\n' +
    '/app/native/ios/Shouter.swift:3:49: warning: conformance of \'ShouterModule\' crosses into main actor-isolated code\n 3 | @MainActor final class\n';
  assert.equal(kotlinErrors(swift, '/app'), 'native/ios/Greeter.swift:9:9: error: expected \')\' in expression list\n' +
    ' 8 |         case "greet": promise.resolve("Hello"\n    |                                      `- note: to match this opening \'(\'\n' +
    ' 9 |         default: promise.reject("E", "x")\n    |         `- error: expected \')\' in expression list\n10 |         }');
  const kotlin = 'kotlinc /app/.next-native/android/generated/NNGenerated.kt /app/native/android/Greeter.kt -cp /sdk/android.jar\n' +
    'native/android/Greeter.kt:11:9: error: syntax error: Expecting \')\'.\n        else -> promise.reject("E", "x")\n        ^^^^\n' +
    'native/android/Greeter.kt:12:1: error: other\nnative/android/Greeter.kt:13:1: error: third\n';
  assert.equal(kotlinErrors(kotlin, '/app'), 'native/android/Greeter.kt:11:9: error: syntax error: Expecting \')\'.\n' +
    '        else -> promise.reject("E", "x")\n        ^^^^\nnative/android/Greeter.kt:12:1: error: other\nnative/android/Greeter.kt:13:1: error: third');
});

test('build: a native build that fails in the compiler stops with its errors only (no script or kotlinc command line)', async () => {
  const { nativeBuildError, NativeCompileError } = await import('../dev/native-watch.ts');
  const { CommandError } = await import('../util/exec.ts');
  const { UserError } = await import('../util/log.ts');
  const failed = (stdout: string) => new CommandError('bash', ['/pkg/ios/scripts/build-direct.sh'], { code: 1, stdout, stderr: '' });
  const e = nativeBuildError(failed("/app/native/ios/Demo.swift:23:21: error: cannot find 'argz' in scope\n"), '/app', 'Swift');
  assert.ok(e instanceof NativeCompileError && e instanceof UserError); // main.ts: no stack, no doctor hint, exit 1
  assert.equal((e as Error).message, "Swift compile error\nnative/ios/Demo.swift:23:21: error: cannot find 'argz' in scope");
  const link = failed('Undefined symbols for architecture arm64:\nld: symbol(s) not found');
  assert.equal(nativeBuildError(link, '/app', 'Swift'), link); // no compiler diagnostics: the tool's own output, as before
});

test('dev: a rebuild back to the running build after a compile error clears the devices\' Build error', async () => {
  const { compileFailure, compileFixed } = await import('../dev/native-watch.ts');
  const sent: unknown[] = [];
  const hub = { broadcast: (m: unknown) => (sent.push(m), 1) } as unknown as Parameters<typeof compileFixed>[2];
  const failed = { last: false };
  assert.equal(compileFixed(true, failed, hub, 'x'), true); // unchanged, nothing failed: silent, as before
  assert.deepEqual(sent, []);
  compileFailure(new Error("/app/native/ios/A.swift:1:1: error: nope"), '/app', 'Swift', hub, failed);
  assert.deepEqual(sent.pop(), { type: 'islands-error', message: 'Swift compile error (the app runs its last build)\nnative/ios/A.swift:1:1: error: nope' });
  compileFailure(new Error('/app/native/ios/A.swift:1:1: error: nope\n 1 | let a =\n   |        `- error: nope\n'), '/app', 'Swift', hub, failed);
  assert.deepEqual(sent.pop(), { type: 'islands-error', message: 'Swift compile error (the app runs its last build)\nnative/ios/A.swift:1:1: error: nope' }); // no source box on the overlay
  const log = console.log;
  console.log = () => {};
  try { assert.equal(compileFixed(true, failed, hub, 'native/ios/A.swift'), true); } finally { console.log = log; }
  assert.deepEqual(sent, [{ type: 'islands' }]); // the overlay's Build error goes, as after an islands build recovers
  assert.equal(compileFixed(false, failed, hub, 'x'), false); // a changed shell: install + relaunch
});

test('dev: NN_WATCH_POLLING=1 sees a native file rewritten in place without file system events', async () => {
  const { watchNative } = await import('../dev/native-watch.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-poll-'));
  fs.mkdirSync(path.join(dir, 'native/ios'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules/x'), { recursive: true });
  const file = path.join(dir, 'native/ios/A.swift');
  fs.writeFileSync(file, 'let a = 1\n');
  const before = process.env.NN_WATCH_POLLING;
  process.env.NN_WATCH_POLLING = '1';
  let stop = () => {};
  try {
    const seen = new Promise<string[]>((resolve) => { stop = watchNative([dir], resolve); });
    fs.writeFileSync(path.join(dir, 'node_modules/x/B.swift'), 'x'); // ignored
    fs.writeFileSync(file, 'let a = 22\n'); // in place: a size change, as an editor's save
    assert.deepEqual(await seen, [file]);
  } finally {
    stop();
    if (before === undefined) delete process.env.NN_WATCH_POLLING; else process.env.NN_WATCH_POLLING = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an app path with spaces: swiftc and kotlinc errors are still file:line lines (real compiler output)', async () => {
  const { compileErrors } = await import('../dev/native-watch.ts');
  const app = '/tmp/skep edx';
  // swiftc 6.4 -typecheck on '/tmp/skep edx/native/ios/A.swift'
  const swift = `${app}/native/ios/A.swift:3:1: error: expected expression in list of expressions\n1 | let a: Int = "x"\n2 | foo(\n3 | \n` +
    '  | `- error: expected expression in list of expressions\n\n' +
    `${app}/native/ios/A.swift:1:14: error: cannot convert value of type 'String' to specified type 'Int'\n1 | let a: Int = "x"\n` +
    "  |              `- error: cannot convert value of type 'String' to specified type 'Int'\n2 | foo(\n3 | \n\n" +
    `${app}/native/ios/A.swift:2:1: error: cannot find 'foo' in scope\n1 | let a: Int = "x"\n2 | foo(\n  | \`- error: cannot find 'foo' in scope\n3 | \n`;
  const heads = compileErrors(swift, app)?.split('\n').filter((l) => /^native/.test(l));
  assert.deepEqual(heads, ['native/ios/A.swift:3:1: error: expected expression in list of expressions',
    "native/ios/A.swift:1:14: error: cannot convert value of type 'String' to specified type 'Int'", "native/ios/A.swift:2:1: error: cannot find 'foo' in scope"]);
  // kotlinc 2.x on an absolute spaced path (the build passes app-relative ones: the same with a spaced folder inside)
  const kotlin = `${app}/native/android/A.kt:1:16: error: return type mismatch: expected 'Int', actual 'String'.\nfun f(): Int = "x"\n               ^^^\n` +
    "native/my views/B.kt:2:1: error: other\n";
  assert.equal(compileErrors(kotlin, app), "native/android/A.kt:1:16: error: return type mismatch: expected 'Int', actual 'String'.\n" +
    'fun f(): Int = "x"\n               ^^^\nnative/my views/B.kt:2:1: error: other');
});

test('dev: NN_WATCH_POLLING=1 survives folders that go away (or cannot be read) during a scan', async () => {
  const { watchNative } = await import('../dev/native-watch.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-native-poll-'));
  fs.mkdirSync(path.join(dir, 'native/ios/gone'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'native/ios/locked'), { recursive: true });
  const file = path.join(dir, 'native/ios/A.swift');
  fs.writeFileSync(file, 'let a = 1\n');
  const before = process.env.NN_WATCH_POLLING;
  const { readdirSync, statSync } = fs;
  const fail = (code: string, p: unknown) => Object.assign(new Error(`${code}: scandir '${p}'`), { code });
  // as a folder (or file) removed between its parent's listing and its own: ENOENT; one without permission: EACCES
  (fs as { readdirSync: unknown }).readdirSync = (p: string, o: unknown) =>
    p.endsWith('/gone') ? (() => { throw fail('ENOENT', p); })() : p.endsWith('/locked') ? (() => { throw fail('EACCES', p); })() : readdirSync(p, o as never);
  process.env.NN_WATCH_POLLING = '1';
  let stop = () => {};
  try {
    fs.writeFileSync(path.join(dir, 'native/ios/B.swift'), '');
    (fs as { statSync: unknown }).statSync = (p: string, o: unknown) => (p.endsWith('B.swift') ? (() => { throw fail('EACCES', p); })() : statSync(p, o as never));
    const seen = new Promise<string[]>((resolve) => { stop = watchNative([dir], resolve); });
    fs.writeFileSync(file, 'let a = 22\n');
    assert.deepEqual(await seen, [file]);
  } finally {
    stop();
    Object.assign(fs, { readdirSync, statSync });
    if (before === undefined) delete process.env.NN_WATCH_POLLING; else process.env.NN_WATCH_POLLING = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dev: vendored Swift and Kotlin saves reach their native watchers from the app root', async (t) => {
  const { watchNative, isNativeInput, isAndroidNativeInput } = await import('../dev/native-watch.ts');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-vendored-watch-')));
  const before = process.env.NN_WATCH_POLLING;
  if (process.platform === 'darwin') delete process.env.NN_WATCH_POLLING;
  else process.env.NN_WATCH_POLLING = '1';
  t.after(() => {
    if (before === undefined) delete process.env.NN_WATCH_POLLING;
    else process.env.NN_WATCH_POLLING = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const vendor = path.join(dir, 'vendor/next-native');
  const swift = path.join(vendor, 'ios/Runtime/Forms/NNPhotoPicker.swift');
  const kotlin = path.join(vendor, 'android/runtime/kotlin/dev/nextnative/forms/NNPickers.kt');
  const ignored = path.join(vendor, 'node_modules/ignore.swift');
  for (const f of [swift, kotlin, ignored, path.join(vendor, 'VENDORED.json')]) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, '{}');
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ios: string[] = [], android: string[] = [];
  const stopIos = watchNative([dir], (files) => ios.push(...files), 80, isNativeInput);
  const stopAndroid = watchNative([dir], (files) => android.push(...files), 80, isAndroidNativeInput);
  try {
    for (const file of [swift, kotlin, ignored]) fs.appendFileSync(file, '\n// edit');
    t.mock.timers.tick(1000); // verify without relying on OS callbacks
    t.mock.timers.tick(80);
    assert.deepEqual({ ios, android }, { ios: [swift], android: [kotlin] });
  } finally {
    stopIos();
    stopAndroid();
  }
});

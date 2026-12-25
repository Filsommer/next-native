// The iOS runtime as its own module (ios-prebuilt-runtime): the prebuilt runtime is used only when everything it was built
// from matches, a damaged one never; the Xcode project links it as is, or builds its own NNRuntime target from source.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prebuiltArtifact } from '../../../android/scripts/build-direct.mjs';
import { chooseRuntime, fixedRuntimeRoot, PREBUILT_FORMAT, runtimeSourceFiles, runtimeSourceKey, toolchainIdentity, verifyFiles, type PrebuiltManifest, type RuntimeWanted } from '../ios/runtime.ts';
import { pbxproj, type XcodeProjectSpec } from '../ios/xcodeproj.ts';
import { pkgDir } from '../project.ts';
import { run } from '../util/exec.ts';
import { log } from '../util/log.ts';
import { nativeBuildOutput } from '../util/progress.ts';
import { macOnly } from './host.ts';

const sha = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex');

test('simulator builds preserve spaces in the Clang prefix map and hint only on runtime cache misses, including upgrades', { skip: macOnly }, async (t) => {
  // make-prebuilt.ts stages debug sources under TMPDIR, which may contain spaces.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-runtime progress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['scripts', 'Runtime', 'Vendor/yoga/yoga', 'Link']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const script = path.join(dir, 'scripts/build-runtime.sh');
  fs.copyFileSync(path.join(pkgDir, 'ios/scripts/build-runtime.sh'), script);
  fs.writeFileSync(path.join(dir, 'Link/NNAppLink.swift'), '');
  fs.writeFileSync(path.join(dir, 'Vendor/yoga/yoga/test.cpp'), '');
  const source = path.join(dir, 'Runtime/Test.swift');
  fs.writeFileSync(source, 'struct Original {}');
  // Exercise the real key, lookup and publication. Only the toolchain is fake.
  fs.writeFileSync(path.join(dir, 'xcrun'), `#!/bin/bash
if [ "$3" = clang++ ]; then printf '%s\\n' "$@" > "$NN_CACHE_DIR/clang.args"; fi
while [ "$#" -gt 0 ]; do
  if [ "$1" = -o ]; then touch "$2"; exit; fi
  shift
done
`, { mode: 0o755 });
  const cache = path.join(dir, 'cache');
  const lines: string[] = [];
  t.mock.method(log, 'step', (msg: string) => lines.push(msg));
  const build = async (cached: boolean) => {
    lines.length = 0;
    const { stdout } = await run('bash', [script], {
      env: { PATH: dir + ':' + process.env.PATH, NN_CACHE_DIR: cache, NN_BUILD_PROGRESS: '1' },
      onLine: nativeBuildOutput('iOS simulator', 'debug'),
    });
    assert.equal(JSON.parse(stdout.replace(/^NN_RUNTIME_RESULT /, '')).cached, cached);
    assert.deepEqual(lines, cached ? [] : ['iOS simulator · The first build of this runtime can take a few minutes.']);
  };
  await build(false);
  const clangArgs = fs.readFileSync(path.join(cache, 'clang.args'), 'utf8').trimEnd().split('\n');
  assert.deepEqual(clangArgs.filter(arg => arg.startsWith('-ffile-prefix-map=')),
    [`-ffile-prefix-map=${fs.realpathSync(dir)}=/next-native/ios`]);
  await build(true);
  fs.writeFileSync(source, 'struct Updated {}');
  await build(false);
  await build(true);
  fs.rmSync(cache, { recursive: true });
  await build(false);
});

test('the runtime\'s source key: its Swift but main.swift, ios/Link, Yoga and build-runtime.sh, by content', () => {
  const files = runtimeSourceFiles().map((f) => path.relative(path.join(pkgDir, 'ios'), f));
  assert.ok(files.includes('Link/NNAppLink.swift') && files.includes('scripts/build-runtime.sh'));
  assert.ok(files.some((f) => f.startsWith('Vendor/yoga/yoga/')) && files.some((f) => f.startsWith('Runtime/DOM/')));
  assert.ok(!files.includes('Runtime/App/main.swift'), 'the single-module entry is not the module\'s');
  assert.ok(!files.some((f) => f.startsWith('Runtime/') && !f.endsWith('.swift')), 'Runtime/README.md is not an input');
  // a copy of ios/ elsewhere: the same key; one byte more in a source: another
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-rtkey-'));
  try {
    for (const f of runtimeSourceFiles()) {
      const to = path.join(copy, path.relative(path.join(pkgDir, 'ios'), f));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(f, to);
    }
    assert.equal(runtimeSourceKey(copy), runtimeSourceKey());
    fs.appendFileSync(path.join(copy, 'Link/NNAppLink.swift'), '\n');
    assert.notEqual(runtimeSourceKey(copy), runtimeSourceKey());
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test('chooseRuntime: the prebuilt runtime only when sources, Xcode, flags and deployment target fit, and every file checks out', { skip: macOnly }, async () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-prebuilt-'));
  const dir = path.join(top, 'ios'); // NN_PREBUILT_DIR's iOS half
  const prev = { NN_PREBUILT: process.env.NN_PREBUILT, NN_PREBUILT_DIR: process.env.NN_PREBUILT_DIR, TOOLCHAINS: process.env.TOOLCHAINS };
  delete process.env.NN_PREBUILT;
  delete process.env.NN_PREBUILT_DIR;
  delete process.env.TOOLCHAINS;
  try {
    const xcf = path.join(dir, 'NNRuntime.xcframework');
    const files: Record<string, string> = {};
    for (const f of ['Info.plist', 'ios-arm64/NNRuntime.framework/NNRuntime', 'ios-arm64-simulator/NNRuntime.framework/NNRuntime']) {
      fs.mkdirSync(path.dirname(path.join(xcf, f)), { recursive: true });
      fs.writeFileSync(path.join(xcf, f), f);
      files[f] = sha(f);
    }
    const tc = await toolchainIdentity();
    const manifest: PrebuiltManifest = { format: PREBUILT_FORMAT, sources: runtimeSourceKey(), xcode: tc.xcode, swift: tc.swift, minIOS: '17.0',
      variants: [{ xcframework: 'NNRuntime.xcframework', config: 'release', noCamera: false, diagnostics: false, testHooks: false, files }] };
    const write = (m: PrebuiltManifest) => fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    write(manifest);
    const want: RuntimeWanted = { config: 'release', platform: 'sim', minIOS: '17.0', noCamera: false, diagnostics: false, testHooks: false };
    assert.deepEqual(await chooseRuntime(want), { kind: 'source', reason: 'no prebuilt runtime' }, 'none named');
    const sim = await chooseRuntime(want, { dir: top });
    assert.deepEqual(sim, { kind: 'prebuilt', xcframework: xcf, framework: path.join(xcf, 'ios-arm64-simulator/NNRuntime.framework'), dir });
    assert.equal((await chooseRuntime({ ...want, platform: 'device', minIOS: '26.0' }, { dir: top })).kind, 'prebuilt', 'a higher app target links it');
    const reason = async (w: Partial<RuntimeWanted>, m: Partial<PrebuiltManifest> = {}) => {
      write({ ...manifest, ...m });
      const r = await chooseRuntime({ ...want, ...w }, { dir: top });
      write(manifest);
      return r.kind === 'source' ? r.reason : 'prebuilt';
    };
    assert.match(await reason({ config: 'debug' }), /no prebuilt runtime for debug/);
    assert.match(await reason({ noCamera: true }), /no camera/);
    assert.match(await reason({ diagnostics: true }), /diagnostics/);
    assert.match(await reason({ testHooks: true }), /test hooks/);
    assert.match(await reason({ minIOS: '16.4' }), /below the prebuilt runtime's 17\.0/);
    assert.match(await reason({}, { xcode: '00A000' }), /prebuilt for Xcode 00A000/);
    assert.equal(await reason({}, { swift: 'Apple Swift version 1.0' }), 'prebuilt', 'the Xcode build pins swiftc: its version line is for people');
    process.env.TOOLCHAINS = 'swift';
    assert.match(await reason({}), /TOOLCHAINS=swift picks another Swift/);
    delete process.env.TOOLCHAINS;
    assert.match(await reason({}, { sources: 'other' }), /sources differ/);
    assert.match(await reason({}, { format: 99 }), /format 99/);
    process.env.NN_PREBUILT = '0';
    assert.deepEqual(await chooseRuntime(want, { dir: top }), { kind: 'source', reason: 'NN_PREBUILT=0' });
    delete process.env.NN_PREBUILT;
    // damaged, altered or added files: never linked
    fs.appendFileSync(path.join(xcf, 'ios-arm64/NNRuntime.framework/NNRuntime'), 'x');
    assert.match(await reason({}), /ios-arm64\/NNRuntime\.framework\/NNRuntime does not match its sha256/);
    fs.writeFileSync(path.join(xcf, 'ios-arm64/NNRuntime.framework/NNRuntime'), 'ios-arm64/NNRuntime.framework/NNRuntime');
    fs.writeFileSync(path.join(xcf, 'ios-arm64/NNRuntime.framework/extra'), '');
    assert.match(await reason({}), /unexpected file ios-arm64\/NNRuntime\.framework\/extra/);
    fs.rmSync(path.join(xcf, 'ios-arm64/NNRuntime.framework/extra'));
    // nor an entry that is not a file, nor a file where listFiles does not look (the skeptic's three)
    fs.symlinkSync('/etc/hosts', path.join(xcf, 'ios-arm64/NNRuntime.framework/module.modulemap'));
    assert.match(await reason({}), /unexpected entry ios-arm64\/NNRuntime\.framework\/module\.modulemap \(not a file\)/);
    fs.rmSync(path.join(xcf, 'ios-arm64/NNRuntime.framework/module.modulemap'));
    fs.symlinkSync('ios-arm64', path.join(xcf, 'ios-arm64-maccatalyst'));
    assert.match(await reason({}), /unexpected entry ios-arm64-maccatalyst/);
    fs.rmSync(path.join(xcf, 'ios-arm64-maccatalyst'));
    for (const f of ['.x/added', 'ios-arm64/node_modules/added', 'ios-arm64/.hidden']) {
      fs.mkdirSync(path.dirname(path.join(xcf, f)), { recursive: true });
      fs.writeFileSync(path.join(xcf, f), '');
      assert.match(await reason({}), new RegExp(`unexpected file ${f.replace(/\./g, '\\.')}`), f);
      fs.rmSync(path.join(xcf, f));
    }
    assert.equal(await reason({}), 'prebuilt', 'empty folders left over are not files');
    fs.rmSync(path.join(xcf, 'Info.plist'));
    assert.equal(verifyFiles(xcf, files), 'missing Info.plist');
  } finally {
    Object.assign(process.env, Object.fromEntries(Object.entries(prev).filter(([, v]) => v !== undefined)));
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('NN_PREBUILT_DIR serves iOS and Android at once: <dir>/ios and <dir>/android', { skip: macOnly }, async () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-prebuilt-both-'));
  const prev = { NN_PREBUILT: process.env.NN_PREBUILT, TOOLCHAINS: process.env.TOOLCHAINS };
  delete process.env.NN_PREBUILT;
  delete process.env.TOOLCHAINS;
  try {
    // what make-prebuilt.ts and build-prebuilt.mjs write into the same <out>
    const xcf = path.join(top, 'ios/NNRuntime.xcframework');
    fs.mkdirSync(path.join(xcf, 'ios-arm64/NNRuntime.framework'), { recursive: true });
    fs.writeFileSync(path.join(xcf, 'ios-arm64/NNRuntime.framework/NNRuntime'), 'a');
    const tc = await toolchainIdentity();
    fs.writeFileSync(path.join(top, 'ios/manifest.json'), JSON.stringify({ format: PREBUILT_FORMAT, sources: runtimeSourceKey(), xcode: tc.xcode, swift: tc.swift, minIOS: '17.0',
      variants: [{ xcframework: 'NNRuntime.xcframework', config: 'release', noCamera: false, diagnostics: false, testHooks: false,
        files: { 'ios-arm64/NNRuntime.framework/NNRuntime': sha('a') } }] } satisfies PrebuiltManifest));
    fs.mkdirSync(path.join(top, 'android'));
    fs.writeFileSync(path.join(top, 'android/libnn-k1-arm64-v8a.so'), 'so');
    fs.writeFileSync(path.join(top, 'android/manifest.json'), JSON.stringify({ format: 'prebuilt-1', built: { ndk: '27.1' },
      artifacts: [{ name: 'libnn-arm64-v8a', key: 'k1', file: 'libnn-k1-arm64-v8a.so', sha256: sha('so'), built: { ndk: '27.1' } }] }));
    const ios = await chooseRuntime({ config: 'release', platform: 'device', minIOS: '17.0', noCamera: false, diagnostics: false, testHooks: false }, { dir: top });
    assert.equal(ios.kind, 'prebuilt', ios.kind === 'source' ? ios.reason : '');
    assert.equal(prebuiltArtifact('libnn-arm64-v8a', 'k1', { dir: top }), path.join(top, 'android/libnn-k1-arm64-v8a.so'));
  } finally {
    Object.assign(process.env, Object.fromEntries(Object.entries(prev).filter(([, v]) => v !== undefined)));
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('fixedRuntimeRoot: a link of this user\'s per checkout, /private/tmp/nn-runtime-<sources key>-<checkout>, one length for all', { skip: macOnly }, () => {
  const ios = path.join(pkgDir, 'ios');
  const link = fixedRuntimeRoot(ios);
  assert.match(link ?? '', new RegExp(`^/private/tmp/nn-runtime-${runtimeSourceKey(ios).slice(0, 16)}-[0-9a-f]{8}$`));
  assert.equal(fs.readlinkSync(link!), ios);
  // another checkout of the same sources: a link of its own (building both at once re-points neither), the same length
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-rtfixed-'));
  let other: string | null = null;
  try {
    for (const f of runtimeSourceFiles()) {
      const to = path.join(copy, path.relative(ios, f));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(f, to);
    }
    other = fixedRuntimeRoot(copy);
    assert.ok(other && other !== link);
    assert.equal(other.length, link!.length);
    assert.equal(fs.readlinkSync(other), copy);
    assert.equal(fs.readlinkSync(link!), ios);
    assert.equal(fixedRuntimeRoot(ios), link);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
    if (other) fs.rmSync(other, { force: true });
  }
});

test('pbxproj: a prebuilt runtime is linked as is (no runtime target, no runtime sources); from source it is a static framework target', () => {
  const spec: XcodeProjectSpec = { name: 'App', bundleId: 'dev.x', teamId: null, minIOS: '17.0', runtimeDir: '/p/ios/Runtime', yogaRoot: '/p/ios/Vendor/yoga',
    extraSwift: ['/a/NNGenerated.swift'], bundleDir: null, infoPlist: '/x/Info.plist' };
  const ids = (t: string) => [...t.matchAll(/\b(NN[0-9A-F]{22})\b/g)].map((m) => m[1]);
  const source = pbxproj(spec);
  assert.equal(source, pbxproj({ ...spec, runtime: { linkFile: '/p/ios/Link/NNAppLink.swift' } }), 'the default: from source, ios/Link beside Runtime');
  for (const want of ['name = NNRuntime;', 'productType = "com.apple.product-type.framework";', 'MACH_O_TYPE = staticlib;',
    'path = "/p/ios/Link/NNAppLink.swift"', 'membershipExceptions = ("App/main.swift", ', 'STRIP_INSTALLED_PRODUCT = NO;',
    'OTHER_SWIFT_FLAGS = ("-file-prefix-map", "/p/ios=/next-native/ios", "-Xfrontend", "-no-clang-module-breadcrumbs", "$(inherited)");', 'path = "/p/ios/Runtime"']) assert.ok(source.includes(want), want);
  assert.equal(source.match(/-file-prefix-map/g)?.length, 1, 'mapped in Release only');
  assert.ok(ids(source).every((i) => source.includes(`${i} `)), 'every referenced id is defined');
  const prebuilt = pbxproj({ ...spec, runtime: { xcframework: '/n/NNRuntime.xcframework' } });
  for (const gone of ['name = NNRuntime;', 'path = "/p/ios/Runtime"', 'NNAppLink.swift', 'fileSystemSynchronizedGroups', 'PBXTargetDependency']) assert.ok(!prebuilt.includes(gone), gone);
  assert.match(prebuilt, /lastKnownFileType = wrapper\.xcframework; name = "NNRuntime\.xcframework"; path = "\/n\/NNRuntime\.xcframework"/);
  assert.ok(!prebuilt.includes('Embed Frameworks'), 'static: linked, not embedded');
  assert.ok(ids(prebuilt).every((i) => prebuilt.includes(`${i} `)), 'every referenced id is defined');
  assert.ok(!source.includes('GENERATE_MASTER_OBJECT_FILE'), 'not prelinked: ld -r would leave the dSYM a debug map to the builder\'s objects');
  for (const t of [source, prebuilt]) {
    assert.ok(t.includes('OTHER_SWIFT_FLAGS = ("-parse-as-library", "-Xfrontend", "-import-module", "-Xfrontend", NNRuntime, "$(inherited)");'));
    // every runtime object, and only the runtime's: -all_load also loaded packages' unused static members (an Objective-C
    // class there calling an unlinked framework failed the link; halo-store-build-4 fix, scripts/ldflags-check.mjs)
    assert.ok(!t.includes('-all_load'), 'no -all_load');
  }
  // an archive (`build ios --archive`, DEPLOYMENT_LOCATION YES) builds the SKIP_INSTALL runtime target into
  // UninstalledProducts, a symlink in BUILT_PRODUCTS_DIR: the force-loaded path is where the product is ("Build input file
  // cannot be found" with $(BUILT_PRODUCTS_DIR), halo-store-build-4); a prebuilt .xcframework is processed into BUILT_PRODUCTS_DIR
  assert.ok(source.includes('OTHER_LDFLAGS = ("-lc++", "-force_load", "$(NN_RUNTIME_DIR_$(DEPLOYMENT_LOCATION))/NNRuntime.framework/NNRuntime");'), 'source: force-loaded where it is built');
  assert.ok(source.includes('NN_RUNTIME_DIR_NO = "$(BUILT_PRODUCTS_DIR)";') && source.includes('NN_RUNTIME_DIR_YES = "$(UNINSTALLED_PRODUCTS_DIR)/$(PLATFORM_NAME)";'));
  assert.ok(prebuilt.includes('OTHER_LDFLAGS = ("-lc++", "-force_load", "$(BUILT_PRODUCTS_DIR)/NNRuntime.framework/NNRuntime");'), 'prebuilt: force-loaded');
  assert.ok(!prebuilt.includes('NN_RUNTIME_DIR'));
  const none = pbxproj({ ...spec, runtime: 'none' });
  assert.ok(!none.includes('NNRuntime') && !none.includes('fileSystemSynchronizedGroups'), 'doctor\'s probe: no runtime');
});

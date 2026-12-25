// Builds the prebuilt iOS runtime (src/cli/ios/runtime.ts) into <out>/ios (<out>: NN_PREBUILT_DIR; Android's half goes to
// <out>/android, android/scripts/build-prebuilt.mjs): one NNRuntime.xcframework per variant (release, no
// test hooks; `camera` / `nocam`: with and without the camera, diagnostics stripped, an app's release; `camera-diag` /
// `nocam-diag`: the bench / trace probes kept, a bench build's) and manifest.json. Each slice is what a build from
// source makes on this Mac: the simulator's by build-runtime.sh (build-direct.sh's flags), the device's by Xcode from
// the generated project's NNRuntime target (xcodeproj.ts: the Release settings an app's device build uses). Both compile
// from the fixed path an app's build uses (runtime.ts fixedRuntimeRoot), so the objects do not depend on this checkout's.
//
//   node packages/next-native/ios/scripts/make-prebuilt.ts <out dir> [--variants camera,nocam,camera-diag,nocam-diag,debug-sim]
// debug-sim is opt-in. dev ios uses one debug simulator runtime with the camera and diagnostics compiled in.
//
// Not part of an app's build: run by whoever packs the package, with the Xcode the prebuilt runtime is for.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pbxproj } from '../../src/cli/ios/xcodeproj.ts';
import { fixedRuntimeRoot, prebuiltTree, PREBUILT_FORMAT, runtimeSourceKey, toolchainIdentity, type PrebuiltManifest, type PrebuiltVariant } from '../../src/cli/ios/runtime.ts';
import { listFiles } from '../../src/cli/util/hash.ts';

const ios = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN_IOS = '17.0';
const args = process.argv.slice(2);
const vi = args.indexOf('--variants');
const wanted = (vi >= 0 ? args.splice(vi, 2)[1] : 'camera,nocam').split(',');
if (args.length !== 1) throw new Error('usage: make-prebuilt.ts <out dir> [--variants camera,nocam,camera-diag,nocam-diag,debug-sim]');
const out = path.join(path.resolve(args[0]), 'ios');
// Xcode records both its working directory and Yoga's real path. TMPDIR and the checkout may be under a home.
// Keep the 88-byte rc.5 work path length too: debug #filePath literals can affect generated instructions.
const sources = runtimeSourceKey(ios);
const work = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), `next-native-ios-runtime-xcframework-${sources}-`));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));
const src = path.join(work, 'debug-src');
for (const dir of ['Runtime', 'Vendor/yoga', 'Link', 'scripts/build-runtime.sh']) {
  fs.cpSync(path.join(ios, dir), path.join(src, dir), { recursive: true });
}
const root = fixedRuntimeRoot(src);
if (!root) throw new Error('Cannot create a fixed-length iOS runtime source link');
process.on('exit', () => fs.rmSync(root, { force: true }));
const run = promisify(execFile);
const sh = async (cmd: string, argv: string[], env: Record<string, string> = {}) => {
  const r = await run(cmd, argv, { cwd: work, env: { ...process.env, TMPDIR: work, ...env }, maxBuffer: 1 << 30 }).catch((e) => { process.stderr.write(`${e.stdout ?? ''}${e.stderr ?? ''}`); throw e; });
  return r.stdout;
};
const t0 = Date.now();
const times: Record<string, number> = {};

fs.mkdirSync(out, { recursive: true });
// the variants at once (each slice's swiftc is mostly one thread)
const variants: PrebuiltVariant[] = await Promise.all(wanted.map(async (v): Promise<PrebuiltVariant> => {
  const debug = v === 'debug-sim';
  if (!debug && !/^(camera|nocam)(-diag)?$/.test(v)) throw new Error(`unknown variant ${v}`);
  const noCamera = v.startsWith('nocam'), diagnostics = debug || v.endsWith('-diag');
  const name = debug ? 'NNRuntime-debug.xcframework' : `NNRuntime${noCamera ? '-nocamera' : ''}${diagnostics ? '-diagnostics' : ''}.xcframework`;
  // simulator: build-runtime.sh as build-direct.sh runs it
  let t = Date.now();
  const sim = path.join(work, `sim-${v}`);
  const simEnv: Record<string, string> = { NN_PLATFORM: 'sim', NN_CONFIG: debug ? 'debug' : 'release', NN_MIN_IOS: MIN_IOS, NN_RUNTIME_OUT: sim, NN_CACHE_DIR: path.join(work, 'cache'),
    NN_NO_CAMERA: noCamera ? '1' : '', NN_DIAGNOSTICS: diagnostics ? '1' : '', NN_TEST_HOOKS: '' };
  await sh('bash', [path.join(debug ? src : ios, 'scripts/build-runtime.sh')], simEnv);
  times[`sim-${v}`] = Date.now() - t;
  const bundle = async (device?: string): Promise<PrebuiltVariant> => {
    const dest = path.join(out, name);
    fs.rmSync(dest, { recursive: true, force: true });
    // Binary .swiftmodule only. runtime.ts checks the Xcode build before fetching or linking it.
    await sh('xcodebuild', ['-create-xcframework', '-allow-internal-distribution', '-framework', path.join(sim, 'NNRuntime.framework'),
      ...(device ? ['-framework', device] : []), '-output', dest]);
    const tree = prebuiltTree(dest);
    if (tree.other) throw new Error(`${dest}: ${tree.other} is not a file (runtime.ts verifyFiles would refuse it)`);
    const files: Record<string, string> = {};
    for (const f of tree.files) files[f] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dest, f))).digest('hex');
    return { xcframework: name, config: debug ? 'debug' : 'release', noCamera, diagnostics, testHooks: false, files,
      slices: device ? undefined : ['sim'] };
  };
  if (debug) return bundle();
  // device: Xcode builds the NNRuntime target of an app project's source fallback
  t = Date.now();
  const proj = path.join(work, `xc-${v}`);
  fs.mkdirSync(path.join(proj, 'NNPrebuilt.xcodeproj'), { recursive: true });
  const infoPlist = path.join(proj, 'Info.plist');
  fs.writeFileSync(infoPlist, '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict/></plist>\n');
  fs.writeFileSync(path.join(proj, 'NNPrebuilt.xcodeproj/project.pbxproj'), pbxproj({
    name: 'NNPrebuilt', bundleId: 'dev.nextnative.prebuilt', teamId: null, minIOS: MIN_IOS, runtimeDir: path.join(root, 'Runtime'),
    yogaRoot: path.join(root, 'Vendor/yoga'), runtime: { linkFile: path.join(root, 'Link/NNAppLink.swift') }, extraSwift: [], bundleDir: null, infoPlist,
    runtimeExclude: listFiles(path.join(ios, 'Runtime')).filter((f) => !f.endsWith('.swift')).map((f) => path.relative(path.join(ios, 'Runtime'), f)),
    diagnostics, noCamera,
  }));
  await sh('xcodebuild', ['-project', path.join(proj, 'NNPrebuilt.xcodeproj'), '-target', 'NNRuntime', '-configuration', 'Release', '-sdk', 'iphoneos',
    `SYMROOT=${path.join(proj, 'build')}`, `OBJROOT=${path.join(proj, 'obj')}`, 'CODE_SIGNING_ALLOWED=NO', 'build'], { NN_TEST_HOOKS: '' });
  const device = path.join(proj, 'build/Release-iphoneos/NNRuntime.framework');
  // the key build-direct.sh caches an app's binary by (build-runtime.sh writes its own)
  const key = crypto.createHash('sha256').update(fs.readFileSync(path.join(device, 'NNRuntime'))).digest('hex').slice(0, 16);
  await sh('/usr/libexec/PlistBuddy', ['-c', `Add :NNRuntimeKey string xcode-${key}`, path.join(device, 'Info.plist')]);
  times[`device-${v}`] = Date.now() - t;
  // the ABI digest is Xcode's, for library evolution; this module has none (a .swiftmodule only loads in the compiler
  // that wrote it: runtime.ts checks the Xcode), hence -allow-internal-distribution
  fs.rmSync(path.join(device, 'Modules/NNRuntime.swiftmodule/arm64-apple-ios.abi.json'), { force: true });
  return bundle(device);
}));
const tc = await toolchainIdentity();
const manifest: PrebuiltManifest = { format: PREBUILT_FORMAT, sources, xcode: tc.xcode, swift: tc.swift, minIOS: MIN_IOS, variants };
fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`NN_PREBUILT_RESULT ${JSON.stringify({ out, ms: Date.now() - t0, steps: times })}`);

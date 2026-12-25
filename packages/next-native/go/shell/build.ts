// Builds Next Native Go's shell: the framework's debug shell of no app, with every
// framework module, that starts on Go's home (NN_GO_SHELL: Info.plist NNGo / the manifest's dev.nextnative.go).
//   node --experimental-strip-types go/shell/build.ts ios-sim | ios-device <udid> | android
// prints the .app / .apk path last. A test build renames it first (scripts/test-build.py config … dev.nextnative.kit.go).
// NN_GO_SHOWCASE=<address>: the Showcase tab's session (go/showcase/scripts/host.sh prints it; Go's tab can change it).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCompiler } from '../../src/cli/compiler.ts';
import { loadProject } from '../../src/cli/project.ts';

process.env.NN_GO_SHELL = '1';
const [target, udid] = process.argv.slice(2);
const p = loadProject(path.dirname(fileURLToPath(import.meta.url)));
if (target === 'ios-sim' || target === 'ios-device') {
  const { generateRegistration } = await import('../../src/cli/ios/native-inputs.ts');
  const { buildShell } = await import('../../src/cli/ios/shell-build.ts');
  const extraSwift = await generateRegistration(p, await loadCompiler());
  const r = await buildShell(p, { config: 'debug', platform: target === 'ios-sim' ? 'sim' : 'device', deviceUdid: udid, bundleDir: null, extraSwift, hashBundle: false, verbose: !!process.env.VERBOSE });
  console.log(r.app);
} else if (target === 'android') {
  const { generateAndroidRegistration } = await import('../../src/cli/android/native-inputs.ts');
  const { buildAndroidShell } = await import('../../src/cli/android/build.ts');
  const extraKotlin = await generateAndroidRegistration(p);
  const apk = path.join(p.out, 'android', 'build', 'go', `${p.appName}-arm64-v8a.apk`);
  fs.mkdirSync(path.dirname(apk), { recursive: true });
  const r = await buildAndroidShell(p, { config: 'debug', bundleDir: null, hashBundle: false, aab: false, verbose: !!process.env.VERBOSE, extraKotlin,
    env: { NN_HERMES_VARIANT: 'debugOptimized', NN_JS_BYTECODE: '0' }, apk });
  console.log(r.apk ?? apk);
} else {
  console.error('usage: build.ts ios-sim | ios-device <udid> | android');
  process.exit(2);
}

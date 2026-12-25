// What a developer (or their agent) sees when the setup is wrong: each message true,
// specific, with the fix, no stack, exit code 1. Host only: Xcode and the Android SDK are stubs on PATH / a fake HOME.
// Run: node --experimental-strip-types --no-warnings --test src/cli/test/error-dx.test.ts
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { linkStatus, nextAppProblem, versionAdvice, oldNameNotice, setUpApp } from '../link.ts';
import { nextErrorHint } from '../dev/next-errors.ts';
import { readConfigFile } from '../project.ts';
import { iosHostProblem } from '../ios/simctl.ts';
import { androidGapsCheck, x86ToolsProblem } from '../commands/doctor.ts';
import { macOnly } from './host.ts';

const bin = path.resolve(import.meta.dirname, '../../../bin/next-native.mjs');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-errdx-')));
const write = (dir: string, rel: string, text: string, mode?: number) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text, { mode });
};
/** A Next app shape the CLI accepts without installing Next: package.json, app/, a resolvable next/package.json. */
const fakeApp = (dir: string, version = '16.4.6') => {
  write(dir, 'package.json', JSON.stringify({ name: 'a', dependencies: { next: version, react: '19.3.1' } }));
  write(dir, 'app/page.tsx', 'export default function P() { return null; }\n');
  write(dir, 'node_modules/next/package.json', JSON.stringify({ name: 'next', version }));
  write(dir, 'node_modules/react/package.json', JSON.stringify({ name: 'react', version: '19.3.1' }));
  return dir;
};
/** Command Line Tools only: what macOS answers without Xcode (xcrun finds nothing; xcode-select points at the CLT). */
const noXcodePath = (dir: string) => {
  const stubs = path.join(dir, 'stubs');
  write(stubs, 'xcrun', '#!/bin/sh\necho "xcrun: error: unable to find utility \\"$2\\", not a developer tool or in PATH" >&2\nexit 72\n', 0o755);
  write(stubs, 'xcode-select', '#!/bin/sh\necho /Library/Developer/CommandLineTools\n', 0o755);
  write(stubs, 'xcodebuild', "#!/bin/sh\necho \"xcode-select: error: tool 'xcodebuild' requires Xcode, but active developer directory '/Library/Developer/CommandLineTools' is a command line tools instance\" >&2\nexit 1\n", 0o755);
  return `${stubs}:${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin`;
};
const cli = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, NO_COLOR: '1', ...env } });

test('a typo in a command or a flag: one error line naming the likely one, exit 1, no usage dump', () => {
  const dir = tmp();
  try {
    const cmd = cli(dir, ['devv', 'ios']);
    assert.equal(cmd.status, 1);
    assert.equal(cmd.stdout, '');
    assert.match(cmd.stderr, /unknown command "devv": did you mean dev\?/);
    const flag = cli(dir, ['build', 'ios', '--relase']);
    assert.equal(flag.status, 1);
    assert.match(flag.stderr, /unknown option --relase for build: did you mean --release\?/);
    assert.doesNotMatch(flag.stderr, /positional argument/); // node:util's boilerplate
    const devFlag = cli(dir, ['dev', 'ios', '--sims', 'x']);
    assert.match(devFlag.stderr, /unknown option --sims for dev: did you mean --sim\?/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('doctor requires a value for --app before looking for a project', () => {
  const dir = tmp();
  try {
    for (const flags of [['--app'], ['--app='], ['--app', '--verbose']]) {
      const r = cli(dir, ['doctor', ...flags]);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /--app requires an app directory or package name/);
      assert.doesNotMatch(r.stderr, /undefined/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a checkout can print its version and validate a link target before npm ci', () => {
  const dir = tmp();
  try {
    const pkg = path.dirname(path.dirname(bin));
    for (const file of ['package.json', 'bin', 'src/cli', 'src/compiler']) {
      fs.cpSync(path.join(pkg, file), path.join(dir, file), {
        recursive: true, filter: (src) => !['test', 'test-fixtures', 'node_modules'].includes(path.basename(src)),
      });
    }
    const run = (arg: string) => spawnSync(process.execPath, [path.join(dir, 'bin/next-native.mjs'), arg], { cwd: dir, encoding: 'utf8' });
    const version = run('--version');
    assert.equal(version.status, 0, version.stderr);
    assert.match(version.stdout, /\(a checkout\)/);
    const link = run('link');
    assert.equal(link.status, 1);
    assert.match(link.stderr, /not a Next.js app/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--version / -v prints the version and exits 0; --help names @next-native/core (not npm install next-native)', () => {
  const dir = tmp();
  try {
    for (const flag of ['--version', '-v']) {
      const r = cli(dir, [flag]);
      assert.equal(r.status, 0, `${flag} stderr: ${r.stderr}`);
      assert.match(r.stdout, /^\d+\.\d+\.\d+/);
    }
    const help = cli(dir, ['--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /after npm install @next-native\/core:/);
    assert.doesNotMatch(help.stdout, /npm install next-native\b/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Node older than 22.6 (Next 16 runs on 20.9+): the version line, not "node: bad option"', { skip: !fs.existsSync(path.join(os.homedir(), '.nvm/versions/node/v20.10.0/bin/node')) && 'no Node 20 in ~/.nvm' }, () => {
  const node20 = path.join(os.homedir(), '.nvm/versions/node/v20.10.0/bin/node');
  // as npx runs it: the bin through its shebang, with that Node first on PATH
  const r = spawnSync(bin, ['doctor'], { encoding: 'utf8', env: { ...process.env, PATH: `${path.dirname(node20)}:/usr/bin:/bin` } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /next-native: Node 22\.13\+ for a source checkout.*v20\.10\.0.*nvm install 24.*reinstall/);
  assert.doesNotMatch(r.stderr, /bad option/);
});

test('init lists changes and platform commands, with release and agent instructions under --verbose', () => {
  // Inside the workspace lockfile so init sees an installed package and never invokes npm.
  const app = fakeApp(fs.mkdtempSync(path.resolve(import.meta.dirname, '../../../../../.nn-init-')));
  try {
    assert.equal(linkStatus(app).needed, false);
    write(app, 'app/globals.css', '@import "tailwindcss";\n');
    write(app, 'next.config.ts', 'export default {};\n');
    const init = cli(app, ['init']);
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /wrapped next.config.ts.*\.gitignore.*app\/globals.css.*AGENTS.md.*\.claude\/skills.*\.agents\/skills/s);
    assert.match(init.stdout, /\n  npx next-native doctor\n(?:  npx next-native dev ios\n)?  npx next-native dev android\n/);
    assert.match(init.stdout, /init --verbose/);
    assert.doesNotMatch(init.stdout, /release build|commit AGENTS|Claude Code|.{80}/);
    const again = cli(app, ['init']);
    assert.match(again.stdout, /already set up/);
    assert.doesNotMatch(again.stdout, /›/);
    const verbose = cli(app, ['init', '--verbose']);
    assert.match(verbose.stdout, /before a release build: next-native.config.json.*commit AGENTS.md/s);
    assert.doesNotMatch(cli(app, ['init', '--verbose', '--no-agents']).stdout, /commit AGENTS/);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

function doctorStubs(app: string, devicectl: string) {
  const stubs = path.join(app, 'stubs');
  const stub = (name: string, script: string) => write(stubs, name, '#!/bin/sh\n' + script + '\n', 0o755);
  stub('xcode-select', 'echo /Xcode');
  stub('xcrun', `case "$1" in
    --find) echo "$PWD/stubs/simctl" ;;
    devicectl) ${devicectl} ;;
    swiftc) echo 'Swift version 6.2' ;;
    --sdk) echo 26.1 ;;
  esac`);
  stub('simctl', `touch simulator
    echo '{"devices":{},"runtimes":[{"platform":"iOS","version":"26.1","isAvailable":true}]}'`);
  stub('security', 'echo called >> identity');
  stub('defaults', 'exit 0');
  stub('simslim', 'exit 0');
  stub('platform-tools/adb', 'touch android; echo "List of devices attached"');
  return { ...process.env, PATH: stubs + ':/usr/bin:/bin', HOME: app, NN_HOME: app, ANDROID_HOME: stubs, NO_COLOR: '1' };
}

test('doctor streams before Xcode returns, starts independent probes together and preserves row order', { skip: macOnly }, async () => {
  const root = tmp();
  try {
    // doctorStubs makes the app HOME, where inferredRoot ignores lockfiles. Bound the fixture before it reaches a host workspace.
    write(root, 'package-lock.json', '{}');
    const app = fakeApp(path.join(root, 'app'));
    const env = doctorStubs(app, `touch phone; echo '{"result":{"devices":[]}}' > "$4"`);
    // Xcode only completes once the reader saw progress AND the other tools ran.
    write(app, 'stubs/xcodebuild', `#!/bin/sh
    if [ "$1" = -version ]; then
      while [ ! -f released ] || [ ! -f simulator ] || [ ! -f phone ] || [ ! -f android ] || [ ! -f identity ]; do sleep .05; done
      echo 'Xcode 26.1'
    fi`, 0o755);
    const child = spawn(process.execPath, [bin, 'doctor', '--no-signing-probe'], { cwd: app, env, timeout: 30_000 });
    let text = '', errors = '';
    child.stderr.on('data', (data) => { errors += data; });
    child.stdout.setEncoding('utf8').on('data', (data) => {
      text += data;
      if (text.includes('Checking Xcode…') && !fs.existsSync(path.join(app, 'released'))) write(app, 'released', '');
    });
    const [code] = await once(child, 'close');
    assert.match(text, /^Next Native doctor\n✓ Node +v[^\n]+\n› Checking Xcode…\n✓ Xcode /);
    assert.match(text, /✓ iOS Simulator .*✓ Project .*· iOS devices .*Android toolchain .*Android devices .*Signing identity .*Xcode accounts /s);
    assert.equal(fs.readFileSync(path.join(app, 'identity'), 'utf8'), 'called\n');
    assert.doesNotMatch(text, /\x1b|logs --follow|timed out/);
    assert.match(text, /Start a dev session\n  npx next-native dev ios\n  npx next-native dev android\n.*--verbose/);
    assert.match(text, /^✗ next-native link +package\.json does not declare next-native/m);
    assert.equal(code, 1, errors);
    const verbose = cli(app, ['doctor', '--no-signing-probe', '--verbose'], env);
    assert.match(verbose.stdout, /To upgrade next-native.*dev ios --device android --device.*logs --follow/s);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor keeps a connected iPhone for signing checks when lockState times out', { skip: macOnly }, () => {
  // Inside the workspace so the missing Xcode account is the only failure.
  const app = fakeApp(fs.mkdtempSync(path.resolve(import.meta.dirname, '../../../../../.nn-doctor-')));
  try {
    write(app, 'next-native.config.json', '{}');
    const phone = { identifier: 'test', hardwareProperties: { reality: 'physical', platform: 'iOS' },
      connectionProperties: { tunnelState: 'connected' } };
    const env = doctorStubs(app, `case "$5 $6 $7" in
      "list devices ") echo '${JSON.stringify({ result: { devices: [phone] } })}' > "$4" ;;
      "device info lockState") sleep 11; echo '{"result":{"passcodeRequired":false}}' > "$4" ;;
    esac`);
    write(app, 'stubs/xcodebuild', '#!/bin/sh\necho "Xcode 26.1"\n', 0o755);
    const r = cli(app, ['doctor', '--no-signing-probe'], env);
    assert.match(r.stdout, /! iOS devices +.*timed out after 10 s/, r.stderr);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^✗ Xcode accounts +none$/m);
    assert.equal(r.stdout.match(/^✗ /gm)?.length, 1);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('no Xcode (Command Line Tools only): dev ios stops before next dev with the fix; doctor says so once', { skip: macOnly }, () => {
  const dir = fakeApp(tmp());
  try {
    const t0 = Date.now();
    const r = cli(dir, ['dev', 'ios', '--port', '5279'], { PATH: noXcodePath(dir), HOME: dir, NN_HOME: path.join(dir, '.nn') });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /iOS builds need Xcode 26 or 27, and the selected developer folder is the Command Line Tools \(\/Library\/Developer\/CommandLineTools\)/);
    assert.match(r.stderr, /sudo xcode-select -s \/Applications\/Xcode\.app/);
    assert.doesNotMatch(r.stdout + r.stderr, /\[next\]|exited with 72/); // next dev never started; no raw xcrun line
    assert.ok(Date.now() - t0 < 30_000);
    const d = cli(dir, ['doctor', '--no-signing-probe'], { PATH: noXcodePath(dir), HOME: dir, NN_HOME: path.join(dir, '.nn') });
    assert.equal(d.status, 1);
    assert.match(d.stdout, /✗ Xcode +not installed or not selected \(xcode-select -p: \/Library\/Developer\/CommandLineTools\)/);
    assert.match(d.stdout, /✗ iOS Simulator +needs Xcode \(above\)/);
    assert.doesNotMatch(d.stdout, /xcodebuild not found|exited with 72|install an iOS simulator runtime/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Linux / Windows: dev ios and build ios stop at once (iOS builds need macOS); doctor checks the Android side only', { skip: !macOnly && 'on Linux / Windows' }, () => {
  const dir = fakeApp(tmp());
  try {
    const env = { HOME: dir, NN_HOME: path.join(dir, '.nn') };
    for (const args of [['dev', 'ios', '--port', '5279'], ['build', 'ios', '--skip-next-build']]) {
      const r = cli(dir, args, env);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /iOS builds need macOS with Xcode 26 or 27; this is (Linux|Windows): build and run Android here/, args.join(' '));
      assert.doesNotMatch(r.stdout + r.stderr, /\[next\]|ENOENT|spawn /);
    }
    const d = cli(dir, ['doctor'], env);
    assert.match(d.stdout, /· iOS +iOS builds need macOS/);
    assert.match(d.stdout, /Android toolchain/);
    assert.doesNotMatch(d.stdout + d.stderr, /Xcode accounts|Signing identity|iOS Simulator|simslim|ENOENT/);
    assert.match(d.stdout, /npx next-native dev android/);
    assert.doesNotMatch(d.stdout, /npx next-native dev ios/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('x86ToolsProblem: arm64 Linux runs aapt2 and names why it cannot (no Rosetta / qemu-user); other hosts are not asked', async () => {
  const dir = tmp();
  try {
    write(dir, 'bad-aapt2', '#!/bin/sh\necho "cannot execute binary file: Exec format error" >&2\nexit 126\n', 0o755);
    write(dir, 'good-aapt2', '#!/bin/sh\necho "Android Asset Packaging Tool (aapt) 2.20"\n', 0o755);
    assert.match((await x86ToolsProblem(path.join(dir, 'bad-aapt2'), { platform: 'linux', arch: 'arm64' }))!, /^aapt2 \(x86_64\) does not run on this arm64 host \(cannot execute binary file: Exec format error\)$/);
    assert.equal(await x86ToolsProblem(path.join(dir, 'good-aapt2'), { platform: 'linux', arch: 'arm64' }), null);
    assert.equal(await x86ToolsProblem(path.join(dir, 'bad-aapt2'), { platform: 'linux', arch: 'x64' }), null);
    assert.equal(await x86ToolsProblem(path.join(dir, 'bad-aapt2'), { platform: 'darwin', arch: 'arm64' }), null);
    assert.equal(await x86ToolsProblem(null, { platform: 'linux', arch: 'arm64' }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('iosHostProblem: null on macOS, the reason and the way on with Android elsewhere', () => {
  assert.equal(iosHostProblem('darwin'), null);
  assert.match(iosHostProblem('linux')!, /^iOS builds need macOS with Xcode 26 or 27; this is Linux: build and run Android here \(next-native dev android, build android\), iOS on a Mac$/);
  assert.match(iosHostProblem('win32')!, /this is Windows/);
});

test('no Android SDK: dev android and build android stop at once with what is missing, no compile-JVM noise', () => {
  const dir = fakeApp(tmp());
  try {
    const env = { HOME: dir, NN_HOME: path.join(dir, '.nn'), ANDROID_HOME: '', ANDROID_SDK_ROOT: '' };
    for (const args of [['dev', 'android', '--port', '5279'], ['build', 'android', '--skip-next-build']]) {
      const r = cli(dir, args, env);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /Android toolchain incomplete, missing: sdk, platform, buildTools, ndk.*next-native doctor lists what it finds/);
      assert.doesNotMatch(r.stdout + r.stderr, /\[next\]|compile JVM|build-direct\.mjs exited|"data" argument/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('<command> --help prints the usage and runs nothing (init --help wrapped next.config)', () => {
  const app = fakeApp(tmp());
  try {
    write(app, 'next.config.ts', 'export default {};\n');
    const before = fs.readdirSync(app).sort();
    for (const args of [['init', '--help'], ['link', '-h'], ['dev', 'ios', '--help'], ['build', 'ios', '--help'], ['push', '--help']]) {
      const r = cli(app, args);
      assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
      assert.match(r.stdout, /init {9}\[--no-agents\]/, args.join(' '));
    }
    assert.deepEqual(fs.readdirSync(app).sort(), before); // no AGENTS.md, .claude, .gitignore written
    assert.equal(fs.readFileSync(path.join(app, 'next.config.ts'), 'utf8'), 'export default {};\n');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('init / check / dev in a folder that is not a Next App Router app: refused with the reason, nothing written', () => {
  const dir = tmp();
  try {
    write(dir, 'package.json', JSON.stringify({ name: 'vite-app', dependencies: { react: '19.3.1' } }));
    const r = cli(dir, ['init']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /init: .* is not a Next\.js app \(its package\.json has no "next" dependency\): run it in the Next\.js app's folder/);
    assert.deepEqual(fs.readdirSync(dir), ['package.json']); // no next.config.ts, AGENTS.md, .gitignore, .claude
    assert.match(nextAppProblem(path.join(dir, 'nope')) ?? '', /has no package\.json/);
    // the Pages Router: wrapped in withNextNative its web build failed in the publish step (ENOENT …/src/app)
    const pages = fakeApp(tmp());
    fs.rmSync(path.join(pages, 'app'), { recursive: true });
    write(pages, 'pages/index.tsx', 'export default function P() { return null; }\n');
    write(pages, 'next.config.ts', 'export default {};\n');
    const p = cli(pages, ['init']);
    assert.equal(p.status, 1);
    assert.match(p.stderr, /has no app\/ folder: next-native renders App Router apps \(app\/ or src\/app\/\); the Pages Router \(pages\/\) is not supported/);
    assert.equal(fs.readFileSync(path.join(pages, 'next.config.ts'), 'utf8'), 'export default {};\n');
    fs.rmSync(pages, { recursive: true, force: true });
    // installed: "next" must resolve (check runs the app's own Tailwind and PostCSS)
    const bare = tmp();
    write(bare, 'package.json', JSON.stringify({ dependencies: { next: '16.4.3' } }));
    write(bare, 'app/page.tsx', '');
    write(bare, 'pnpm-lock.yaml', '');
    assert.match(nextAppProblem(bare, { installed: true }) ?? '', /has no installed dependencies \("next" does not resolve from it\): run pnpm install first/);
    fs.rmSync(bare, { recursive: true, force: true });
    // the package under its own name (`npm install @next-native/core`, a tarball) and under the old alias: both set up,
    // each with the name its imports resolve (package-name.ts)
    const scoped = fakeApp(tmp());
    for (const name of ['@next-native/core', 'next-native']) {
      write(scoped, 'package.json', JSON.stringify({ name: 'a', dependencies: { next: '16.4.6', react: '19.3.1', [name]: 'file:../pkg/next-native-core-0.1.0.tgz' } }));
      assert.equal(nextAppProblem(scoped), null);
      write(scoped, 'next.config.ts', 'export default {};\n');
      setUpApp(scoped, { agents: false });
      assert.equal(fs.readFileSync(path.join(scoped, 'next.config.ts'), 'utf8'), `import { withNextNative } from "${name}/next";\nexport default withNextNative({});\n`);
    }
    assert.match(oldNameNotice(scoped)!, /old name, "next-native" \(deprecated\): npm uninstall next-native && npm install @next-native\/core@file:\.\.\/pkg\/next-native-core-0\.1\.0\.tgz, then change the imports/);
    write(scoped, 'package.json', JSON.stringify({ dependencies: { next: '16.4.6', 'next-native': 'npm:@next-native/core@^0.1.0' } }));
    assert.match(oldNameNotice(scoped)!, /npm install @next-native\/core@\^0\.1\.0, then/);
    write(scoped, 'package.json', JSON.stringify({ dependencies: { next: '16.4.6', '@next-native/core': '^0.1.0' } }));
    assert.equal(oldNameNotice(scoped), null);
    assert.match(nextErrorHint("Module not found: Can't resolve 'next-native/haptics'")!, /next-native\/haptics is the old name: import @next-native\/core\/haptics/);
    fs.rmSync(scoped, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('next-native.config.json: a syntax error names the file, wrong types stop, unknown fields warn with the likely one', () => {
  const dir = tmp();
  const file = path.join(dir, 'next-native.config.json');
  const read = (text: string) => {
    fs.writeFileSync(file, text);
    const warnings: string[] = [];
    try {
      readConfigFile(file, (m) => warnings.push(m));
      return { warnings };
    } catch (e) {
      return { error: (e as Error).message, warnings };
    }
  };
  try {
    assert.match(read('{\n  "name": "Acme",\n}\n').error ?? '', /next-native\.config\.json: .*\(line 3 column 1\).*no trailing commas/);
    // Windows PowerShell 5.1's Set-Content -Encoding utf8 (and older Notepad) starts the file with a byte order mark
    assert.deepEqual(read('\uFEFF{\n  "name": "Acme"\n}\n'), { warnings: [] });
    assert.match(read('{ "ios": "com.acme.app" }').error ?? '', /"ios" must be an object, e\.g\. "ios": \{ "bundleId": "com\.acme\.app" \}/);
    assert.match(read('{ "initialRoute": "home" }').error ?? '', /"initialRoute" must be a path starting with \/ \("\/home"\)/);
    assert.match(read('{ "serverUrl": "acme.com" }').error ?? '', /"serverUrl" must be an http\(s\) origin \("https:\/\/acme\.com"\)/);
    assert.equal(read('{ "serverUrl": null, "initialRoute": "/", "$schema": "x" }').error, undefined);
    // ids that become paths, plist values and build flags (antigravity-security L3)
    assert.match(read('{ "ios": { "bundleId": "../../x" } }').error ?? '', /"ios\.bundleId" must be/);
    assert.match(read('{ "ios": { "bundleId": "com.acme.app", "teamId": "AB\\"CD" } }').error ?? '', /"ios\.teamId" must be/);
    assert.match(read('{ "ios": { "bundleId": "com.acme.app", "minIOS": "17; rm" } }').error ?? '', /"ios\.minIOS" must be/);
    assert.equal(read('{ "ios": { "bundleId": "com.acme.my-app", "teamId": "ABCDE12345", "minIOS": "17.0" } }').error, undefined);
    assert.equal(read('{ "ios": { "bundleId": "com.acme.app", "teamId": null } }').error, undefined);
    const typos = read('{ "bundleId": "com.acme.app", "permision": {}, "android": { "applicationID": "x" } }');
    assert.equal(typos.error, undefined);
    assert.deepEqual(typos.warnings.map((w) => w.replace(/^.*?: unknown field /, '')), [
      '"bundleId": did you mean "ios.bundleId"? (ignored; README, next-native.config.json)',
      '"permision": did you mean "permissions"? (ignored; README, next-native.config.json)',
      '"android.applicationID": did you mean "android.applicationId"? (ignored; README, next-native.config.json)',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('versionAdvice: a Next above the range gets both fixes, Next 15 Next\'s codemod (doctor, init, build and dev print it)', () => {
  const dir = fakeApp(tmp(), '17.0.0');
  try {
    assert.equal(versionAdvice(dir), 'next 17.0.0 (next-native supports >=16.4.5 <16.6): update next-native (npm install @next-native/core@latest) or install a supported Next (npm install next@~16.5.0)');
    write(dir, 'node_modules/next/package.json', JSON.stringify({ name: 'next', version: '15.5.4' }));
    // a major upgrade: Next's codemod, without its Cache Components adoption (cold-dropin-oss-apps: saas-starter, novel)
    assert.equal(versionAdvice(dir), 'next 15.5.4 (next-native supports >=16.4.5 <16.6): upgrade with Next\'s codemod, npx @next/codemod@latest upgrade 16.5 --skip-adoption (it upgrades react and react-dom too; README: An existing app)');
    write(dir, 'node_modules/react/package.json', JSON.stringify({ name: 'react', version: '18.2.0' }));
    write(dir, 'pnpm-lock.yaml', '');
    assert.equal(versionAdvice(dir), 'next 15.5.4 (next-native supports >=16.4.5 <16.6), react 18.2.0 (next-native needs ≥ 19.3): upgrade with Next\'s codemod, pnpm dlx @next/codemod@latest upgrade 16.5 --skip-adoption (it upgrades react and react-dom too; README: An existing app)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("next build after a Node change: Turbopack's build cache is cleared as dev's is (a cached require() failure outlived the Node fix)", async () => {
  const { clearDevCacheOnNodeChange } = await import('../link.ts');
  const dir = tmp();
  try {
    const cache = path.join(dir, '.next/cache/turbopack');
    fs.mkdirSync(cache, { recursive: true });
    assert.equal(clearDevCacheOnNodeChange(dir, 'v22.9.0', 'build'), 'unknown', 'a cache of unknown origin goes');
    fs.mkdirSync(cache, { recursive: true });
    assert.equal(clearDevCacheOnNodeChange(dir, 'v22.9.0', 'build'), null, 'same Node: kept');
    assert.ok(fs.existsSync(cache));
    assert.equal(clearDevCacheOnNodeChange(dir, 'v24.18.0', 'build'), 'v22.9.0');
    assert.ok(!fs.existsSync(cache));
    assert.ok(fs.existsSync(path.join(dir, '.next-native/build/node-version')) && !fs.existsSync(path.join(dir, '.next-native/dev/node-version')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('init on a CommonJS next.config it cannot wrap: the fix in require / module.exports form', async () => {
  const { setUpApp } = await import('../link.ts');
  const dir = fakeApp(tmp());
  try {
    // (a literal written inside a plugin call is wrapped itself since racketshop-trial: a config built by a function is not)
    write(dir, 'next.config.js', 'const defineConfig = (f) => f();\nmodule.exports = defineConfig(() => ({ reactStrictMode: true }));\n');
    assert.throws(() => setUpApp(dir, { agents: false }), /const \{ withNextNative \} = require\("@next-native\/core\/next"\); module\.exports = withNextNative\(nextConfig\)/);
    write(dir, 'next.config.js', 'const withSentryConfig = (c, o) => c;\nmodule.exports = withSentryConfig({ reactStrictMode: true }, { silent: true });\n');
    setUpApp(dir, { agents: false });
    assert.equal(fs.readFileSync(path.join(dir, 'next.config.js'), 'utf8'), 'const { withNextNative } = require("@next-native/core/next");\n'
      + 'const withSentryConfig = (c, o) => c;\nmodule.exports = withSentryConfig(withNextNative({ reactStrictMode: true }), { silent: true });\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("next-native.config.json: every field the skill's config reference shows (and signIn) is known: no warning", () => {
  const doc = fs.readFileSync(path.resolve(import.meta.dirname, '../../../skill/next-native/references/cli-and-config.md'), 'utf8');
  const block = /## `next-native\.config\.json`[\s\S]*?```jsonc\n([\s\S]*?)```/.exec(doc)?.[1] ?? '';
  const keys = [...block.matchAll(/^ {2}"(\w+)":/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 10, `found the reference's fields: ${keys.join(', ')}`);
  const dir = tmp();
  try {
    const file = path.join(dir, 'next-native.config.json');
    const config: Record<string, unknown> = Object.fromEntries([...keys, 'signIn', '$schema'].map((k) => [k, {}]));
    Object.assign(config, { name: 'Acme', devAppName: 'Acme Dev', devIconBadge: true, version: '1.0', build: 1, serverUrl: 'https://acme.com', initialRoute: '/', ios: { bundleId: 'a', teamId: null, minIOS: '17.0' },
      android: { applicationId: 'a', minSdk: 29, versionCode: 1, versionName: '1.0', cleartextHosts: [] } });
    fs.writeFileSync(file, JSON.stringify(config));
    const warnings: string[] = [];
    readConfigFile(file, (m) => warnings.push(m));
    assert.deepEqual(warnings, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a workspace app whose "next" is declared at the workspace root (resolves from it): accepted, not "not a Next.js app"', () => {
  const root = tmp();
  try {
    // the root declares next (hoisted node_modules); the app's own package.json does not (a probe)
    write(root, 'package.json', JSON.stringify({ name: 'root', private: true, workspaces: ['apps/*'], dependencies: { next: '16.4.3', react: '19.3.1' } }));
    write(root, 'node_modules/next/package.json', JSON.stringify({ name: 'next', version: '16.4.3' }));
    write(root, 'node_modules/react/package.json', JSON.stringify({ name: 'react', version: '19.3.1' }));
    const app = path.join(root, 'apps/web');
    write(app, 'package.json', JSON.stringify({ name: 'web' }));
    write(app, 'app/page.tsx', 'export default function P() { return null; }\n');
    assert.equal(nextAppProblem(app), null);
    assert.equal(nextAppProblem(app, { installed: true }), null);
    // past the gate (it runs first): build stops later on the stub next package, not at "is not a Next.js app"
    const r = cli(app, ['build', 'ios', '--bundle-only', '--skip-next-build']);
    assert.match(r.stderr, /^error /m);
    assert.doesNotMatch(r.stderr, /not a Next\.js app|has no installed dependencies/);
    // the root itself has no app/: still refused (the wrong folder)
    assert.match(nextAppProblem(root) ?? '', /has no app\/ folder/);
    // the in-repo harness app: next comes from the repo root's node_modules
    const wpt = path.resolve(import.meta.dirname, '../../../../../bench/wpt/app');
    if (fs.existsSync(path.join(wpt, 'package.json'))) assert.equal(nextAppProblem(wpt, { installed: true }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a simulator that cannot boot or run: simctl\'s own text, then the fix (Components for a runtime, else erase / another --sim)', async () => {
  const { bootFailure, simNotFound } = await import('../ios/simctl.ts');
  // a device whose data folder is unreadable (error-dx-dev-on-device, a real simctl boot)
  const perm = 'An error was encountered processing the command (domain=NSCocoaErrorDomain, code=513):\nYou don’t have permission to save the file “Library” in the folder “data”.';
  const m = bootFailure('77C3', perm, '/h/.next-native/devices');
  assert.match(m, /^simulator 77C3 did not boot: simctl boot says:\nAn error was encountered .*\nYou don’t have permission/);
  assert.match(m, /Fix: xcrun simctl --set "\/h\/\.next-native\/devices" erase 77C3 resets it .* --sim <udid> \(xcrun simctl --set "\/h\/\.next-native\/devices" list devices available\)$/);
  assert.match(bootFailure('A1', 'Unable to boot: the iOS 14.3 simulator runtime is not supported on this host'), /Fix: its iOS runtime is missing or not supported here: Xcode ▸ Settings ▸ Components/);

  // --sim naming an unavailable device: why (simctl's availabilityError), not "not found"
  const unavailable = { udid: 'A24F', name: 'iPhone 12 Pro', state: 'Shutdown', isAvailable: false, runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-14-3',
    availabilityError: 'The iOS 14.3 simulator runtime is not supported on hosts after macOS 13.3.99.' };
  assert.equal(simNotFound('A24F', [unavailable]), 'simulator A24F (iPhone 12 Pro, iOS 14.3) is unavailable: The iOS 14.3 simulator runtime is not supported on hosts after macOS 13.3.99. '
    + 'Pass another with --sim <udid> (xcrun simctl list devices available) or drop --sim (Xcode ▸ Settings ▸ Components installs current runtimes)');
  // a working watchOS (any non-iOS) simulator: not "unavailable" (error-dx-dev-on-device-skeptic)
  const watch = { udid: 'E805', name: 'Apple Watch Series 11 (46mm)', state: 'Shutdown', isAvailable: true, runtime: 'com.apple.CoreSimulator.SimRuntime.watchOS-26-4' };
  assert.equal(simNotFound('E805', [watch]), 'simulator E805 (Apple Watch Series 11 (46mm), watchOS 26.4) is not an iOS simulator: next-native runs on iPhone and iPad simulators. '
    + 'Pass one with --sim <udid> (xcrun simctl list devices available iOS) or drop --sim');
  assert.equal(simNotFound('NOPE', [unavailable]), 'simulator NOPE not found: xcrun simctl list devices available lists the ones --sim takes (or drop --sim)');
});

test('androidGapsCheck: bundletool alone is only for build android --aab (info, its own fix); other gaps warn with the SDK fix', () => {
  const only = androidGapsCheck(['bundletool'], ['build-tools 36.0.0', 'NDK 27.1.12297006'], 'kotlinc hint', 'win32');
  assert.equal(only.status, 'info');
  assert.equal(only.detail, 'build-tools 36.0.0, NDK 27.1.12297006; no bundletool (only for build android --aab)');
  assert.match(only.fix!, /^bundletool comes from Google Maven via Gradle, or NN_BUNDLETOOL_CP=/);
  const more = androidGapsCheck(['NDK', 'bundletool'], [], 'kotlinc hint', 'win32');
  assert.equal(more.status, 'warn');
  assert.match(more.fix!, /android sdk install build-tools\/36\.0\.0 platforms\/android-36 ndk\/27\.1\.12297006/);
  assert.match(more.fix!, /#android-on-windows/);
});

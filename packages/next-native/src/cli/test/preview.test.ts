import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { logcatLine, osLogLine, preview, previewProject, withNextNativeProblem } from '../commands/preview.ts';
import { loadProject } from '../project.ts';

const bin = path.resolve(import.meta.dirname, '../../../bin/next-native.mjs');

function app(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-preview-'));
  for (const [f, s] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), s);
  return dir;
}

test('preview: its own ids, name, outputs and server; next-native.config.json untouched', () => {
  const config = JSON.stringify({ name: 'NN Try', ios: { bundleId: 'dev.x.try' }, android: { cleartextHosts: ['10.0.2.2'] }, serverUrl: 'https://x.dev' });
  const dir = app({ 'next-native.config.json': config, 'next.config.ts': 'export default {}' });
  const p = loadProject(dir);
  const pp = previewProject(p, 'http://localhost:3030');
  assert.equal(pp.config.ios.bundleId, 'dev.x.try.preview');
  assert.equal(pp.config.android?.applicationId, 'dev.x.try.preview'); // falls back to ios.bundleId, as androidConfig
  assert.equal(pp.config.name, 'NN Try (preview)');
  assert.equal(pp.appName, 'NNTryPreview');
  assert.equal(pp.out, path.join(dir, '.next-native', 'preview')); // the release bundle of `build` stays as it was
  assert.equal(pp.config.serverUrl, 'http://localhost:3030');
  assert.deepEqual(pp.config.android?.cleartextHosts, ['10.0.2.2', 'localhost']); // Android blocks cleartext otherwise
  assert.equal(previewProject(p, 'http://192.168.1.20:3030').config.android?.cleartextHosts?.at(-1), '192.168.1.20');
  assert.equal(p.config.ios.bundleId, 'dev.x.try');
  assert.equal(fs.readFileSync(path.join(dir, 'next-native.config.json'), 'utf8'), config);
});

test('preview: stops with the one-line fix when next.config lacks withNextNative', () => {
  const bare = app({ 'next.config.mjs': 'export default { reactStrictMode: true };\n' });
  const problem = withNextNativeProblem(bare)!;
  assert.match(problem, /next\.config\.mjs is not wrapped in withNextNative/);
  assert.match(problem, /import \{ withNextNative \} from "@next-native\/core\/next" and export default withNextNative\(<your config>\)/);
  assert.match(problem, / link, which does it for you/);
  assert.equal(withNextNativeProblem(app({ 'next.config.ts': 'import { withNextNative } from "@next-native/core/next";\nexport default withNextNative({});\n' })), null);
  // the CLI stops before building anything
  assert.throws(() => execFileSync(process.execPath, [bin, 'preview', 'ios'], { cwd: bare, stdio: 'pipe' }),
    (e: { status: number; stderr: Buffer }) => e.status === 1 && /not wrapped in withNextNative/.test(String(e.stderr)));
});

test('preview: usage lists it; logcat lines kept are the runtime\'s and errors', () => {
  assert.match(execFileSync(process.execPath, [bin, '--help'], { encoding: 'utf8' }), /preview ios\|android/);
  assert.equal(logcatLine('I/next-native-js: hello'), '[next-native-js] hello');
  assert.equal(logcatLine('E/AndroidRuntime: FATAL EXCEPTION: main'), '[AndroidRuntime E] FATAL EXCEPTION: main');
  assert.equal(logcatLine('W/NNBench : slow'), '[NNBench W] slow');
  assert.equal(logcatLine('I/ActivityThread: something'), null);
  assert.equal(logcatLine('E/MESA    : Failed to open rendernode: No such file or directory'), null); // the emulator's
  assert.equal(logcatLine('--------- beginning of main'), null);
  // iOS simulator: `log stream --style compact` of the app's dev.nextnative* subsystems (lines seen on iOS 27.0)
  assert.equal(osLogLine('2026-11-07 22:12:31.020 Df PVTryPreview[31214:181fd51f] [dev.nextnative:js] pv-check: counter mounted'), '[js] pv-check: counter mounted');
  assert.equal(osLogLine('2026-11-07 22:12:31.020 E  PVTryPreview[31214:181fd51f] [dev.nextnative:js] pv-check: an error line'), '[js error] pv-check: an error line');
  assert.equal(osLogLine('2026-11-07 22:12:30.987 Df PVTryPreview[31214:181fd51f] [dev.nextnative.bench:launch] NNBench processStartToContentMs=591.3'), '[bench:launch] NNBench processStartToContentMs=591.3');
  assert.equal(osLogLine('Filtering the log data using "process == \\"PVTryPreview\\""'), null);
});

test('doctor: the Preview line, with the fix when next.config lacks withNextNative', async () => {
  const { previewCheck } = await import('../commands/doctor.ts');
  const ok = previewCheck(app({ 'next.config.ts': 'import { withNextNative } from "@next-native/core/next";\nexport default withNextNative({});\n' }));
  assert.equal(ok.status, 'ok');
  assert.match(ok.detail, /next-native preview ios\|android/);
  const bare = previewCheck(app({ 'next.config.ts': 'export default {};\n' }));
  assert.equal(bare.status, 'info');
  assert.match(bare.fix!, /^Fix: in next\.config\.ts, import \{ withNextNative \}/);
});

test('preview iPhone host: a bare --device accepts --host and validates it before building', async () => {
  await assert.rejects(preview(['ios', '--device', '--host', 'http://mini.local']), /--host needs/);
  await assert.rejects(preview(['android', '--device', '--host', 'mini.local']), /--host requires ios --device/);
});

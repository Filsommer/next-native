import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeBuildError } from '../dev/native-watch.ts';
import { CommandError, run, withCommandTimeout } from '../util/exec.ts';
import { log } from '../util/log.ts';
import { nativeBuildOutput, withProgress } from '../util/progress.ts';
import { Timeline } from '../util/timeline.ts';

test('release steps announce work, keep long builds visible and stop on success or failure', async (t) => {
  const lines: string[] = [];
  t.mock.method(log, 'step', (line: string) => lines.push(line));
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const tl = new Timeline({ progress: true });
  await new Timeline().stage('bundle', async () => {});
  await tl.step('load compiler', async () => {});
  await tl.stage('next build', async () => {});
  await tl.stage('bundle', async () => {});
  await tl.stage('bundle (android)', async () => {});
  assert.deepEqual(lines, ['next build', 'bundle', 'bundle (android)']);
  await assert.rejects(withProgress('building iOS runtime and app', async () => {
    t.mock.timers.tick(20_000);
    t.mock.timers.tick(20_000);
    throw new Error('compiler failed');
  }, 'first compile can take several minutes'), /compiler failed/);
  t.mock.timers.tick(40_000);
  assert.deepEqual(lines.slice(3), [
    'building iOS runtime and app · first compile can take several minutes',
    'building iOS runtime and app · 20 s elapsed', 'building iOS runtime and app · 40 s elapsed',
  ]);
});

test('a runtime compile leaves one hint per build, including in verbose mode', (t) => {
  const steps: string[] = [], output: string[] = [];
  t.mock.method(log, 'step', (line: string) => steps.push(line));
  t.mock.method(log, 'child', (prefix: string, line: string) => output.push(prefix + ' ' + line));
  const android = nativeBuildOutput('Android', 'debug')!;
  const device = nativeBuildOutput('iOS device', 'debug', true)!;
  const sim = nativeBuildOutput('iOS simulator', 'debug')!;
  const app = "SwiftCompile normal arm64 App.swift (in target 'App' from project 'App')";
  const plan = "SwiftDriver NNRuntime normal arm64 (in target 'NNRuntime' from project 'App')";
  device(plan);
  device(app);
  sim('NN_BUILD_RESULT {"cached":{"runtime":true}}');
  assert.deepEqual(steps, []);
  android('NN_RUNTIME_COMPILE'); // native and Kotlin in parallel
  android('NN_RUNTIME_COMPILE');
  const swift = "SwiftCompile normal arm64 A.swift (in target 'NNRuntime' from project 'App')";
  const cpp = "CompileC foo.o foo.cpp (in target 'NNRuntime' from project 'App')";
  device(swift);
  device(cpp);
  assert.deepEqual(steps, ['Android', 'iOS device'].map((target) => target + ' · The first build of this runtime can take a few minutes.'));
  assert.deepEqual(output, [plan, app, swift, cpp].map((line) => '[xcodebuild] ' + line));
});

for (const target of ['iOS simulator', 'Android'] as const) {
  for (const verbose of [false, true]) {
    test(`${target} C++ failure keeps the diagnostic without progress markers (verbose=${verbose})`, async (t) => {
      const hints: string[] = [], output: string[] = [];
      t.mock.method(log, 'step', (line: string) => hints.push(line));
      t.mock.method(log, 'child', (_prefix: string, line: string) => output.push(line));
      const diagnostic = 'Yoga.cpp:1:2: error: deliberate fixture';
      const build = run(process.execPath, ['-'], {
        input: `console.error('NN_RUNTIME_COMPILE');
          process.stderr.write('NN_RUNTIME_COMPILE\\r\\n${diagnostic}');
          process.exitCode = 1;`,
        onLine: nativeBuildOutput(target, 'debug', verbose),
      });
      await assert.rejects(build, (e) => {
        assert.ok(e instanceof CommandError);
        const error = nativeBuildError(e, '/app', target === 'Android' ? 'Kotlin' : 'Swift');
        assert.ok(error instanceof Error);
        assert.match(error.message, /Yoga\.cpp:1:2: error: deliberate fixture/);
        assert.doesNotMatch(error.message, /NN_RUNTIME_COMPILE/);
        assert.equal(e.result.stderr, diagnostic);
        return true;
      });
      assert.equal(hints.length, 1);
      assert.deepEqual(output, verbose ? [diagnostic] : []);
    });
  }
}

test('ordinary line callbacks preserve both streams, including blank lines and unterminated output', async () => {
  const stdout = 'one\r\n\nlast', stderr = 'NN_RUNTIME_COMPILE\n';
  const result = await run(process.execPath, ['-'], {
    input: `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)});`,
    onLine: (_line, stream) => stream === 'stderr',
  });
  assert.deepEqual(result, { stdout, stderr, code: 0 });
});

test('probe deadline stops a hung command even when the caller ignores errors, without cancelling another probe', async () => {
  const hung = withCommandTimeout(100, () => run(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']).catch(() => null));
  const other = withCommandTimeout(10_000, () => run(process.execPath, ['-e', 'setTimeout(() => console.log("done"), 200)']));
  await assert.rejects(hung, /timed out/);
  assert.equal((await other).stdout.trim(), 'done');
});

test('a timed-out probe stops the worker started by a package manager shim', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-probe-'));
  try {
    // Advance the deadline only after the worker starts, even on a busy host.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const probe = withCommandTimeout(10_000, () => run('/bin/sh', ['-c',
      '(echo started; sleep 0.3; echo finished > marker) & wait',
    ], { cwd: dir, onLine: (line) => { if (line === 'started') t.mock.timers.tick(10_000); } }));
    await assert.rejects(probe, /timed out after 10 s/);
    await delay(600);
    assert.equal(fs.existsSync(path.join(dir, 'marker')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

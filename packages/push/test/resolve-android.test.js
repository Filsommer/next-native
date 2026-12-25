import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Run a private copy so even a failed check cannot overwrite the pinned artifacts.
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-resolve-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cwd, 'scripts/resolve-android'), { recursive: true });
  fs.copyFileSync(new URL('../scripts/resolve-android/resolve.mjs', import.meta.url), path.join(cwd, 'scripts/resolve-android/resolve.mjs'));
  fs.mkdirSync(path.join(cwd, 'native/android'), { recursive: true });
  const out = path.join(cwd, 'native/android/artifacts.json');
  fs.writeFileSync(out, 'previous');
  fs.writeFileSync(path.join(cwd, 'a file.jar'), 'abc');
  const run = (text) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    child.execFileSync = () => ${JSON.stringify(text)};
    syncBuiltinESMExports();
    process.env.GRADLE = 'stub.exe';
    globalThis.fetch = async () => new Response('abc');
    await import('./scripts/resolve-android/resolve.mjs');
  `], { cwd, encoding: 'utf8' });
  return { out, run };
}

test('Gradle CRLF and LF output resolve the same artifact', (t) => {
  const { out, run } = fixture(t);
  for (const eol of ['\r\n', '\n']) {
    const r = run('ART com.example:lib:1 a file.jar' + eol);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), [{
      url: 'https://repo1.maven.org/maven2/com/example/lib/1/lib-1.jar',
      sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    }]);
  }
});

test('empty Gradle resolution fails and leaves the manifest alone', (t) => {
  const { out, run } = fixture(t);
  const r = run('ART org.jetbrains.kotlin:kotlin-stdlib:1 ignored.jar\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no artifacts/i);
  assert.equal(fs.readFileSync(out, 'utf8'), 'previous');
});

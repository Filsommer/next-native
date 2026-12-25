// juno-gap-tooling (public-env-at-islands-build): `NEXT_PUBLIC_X=1 next build`, then `next-native build --skip-next-build`
// without it. withNextNative's publish step runs inside next build with its environment and records the values next
// build inlined (`publish --record-env`, next-config.ts recordBuildEnv); the islands of a later native build take them.
// MAIN: nothing recorded, the islands kept `process.env.NEXT_PUBLIC_X` as a run-time read (undefined) while the web had "1".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { clientEnv, recordedEnvNote } from '../../compiler/next-config.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-build-env-'));
fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the public env values next build inlined: recorded by withNextNative inside next build, taken by later native builds', async () => {
  const { withNextNative } = (await import('../../next.cjs')).default;
  const dist = path.join(dir, '.next');
  fs.mkdirSync(dist, { recursive: true });
  const config = withNextNative({});
  const saved = { ...process.env };
  process.chdir(dir);
  try {
    // as next build: its environment, the build id withNextNative generates, then the hook after the compile
    process.env.NEXT_PUBLIC_RGT_API = 'https://api.example.com';
    process.env.NEXT_PUBLIC_RGT_BOTH = 'same';
    const id = await config.generateBuildId();
    // (the publish proper fails here: no build output; the record comes first)
    await config.compiler.runAfterProductionCompile({ projectDir: dir, distDir: '.next' }).catch(() => {});
    fs.writeFileSync(path.join(dist, 'BUILD_ID'), id);
  } finally {
    process.chdir(saved.PWD ?? '/');
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  assert.ok(fs.existsSync(path.join(dist, 'next-native-env.json')), 'recorded by the publish step');

  // `next-native build --skip-next-build` in another environment: next build's values
  process.env.NEXT_PUBLIC_RGT_BOTH = 'same';
  process.env.NEXT_PUBLIC_RGT_LOCAL = 'only here';
  try {
    const env = await clientEnv(dir, 'release');
    assert.equal(env['process.env.NEXT_PUBLIC_RGT_API'], '"https://api.example.com"');
    assert.equal(env['process.env.NEXT_PUBLIC_RGT_BOTH'], '"same"');
    assert.equal(env['process.env.NEXT_PUBLIC_RGT_LOCAL'], undefined, 'not in the web\'s build either');
    assert.equal(env['process.env.__NEXT_STRICT_MODE_APP'], 'true', 'Next\'s own entries stay');
    assert.equal(await recordedEnvNote(dir), 'NEXT_PUBLIC_RGT_API, NEXT_PUBLIC_RGT_LOCAL: the client components take the values next build inlined (.next/next-native-env.json), not this environment\'s');
    assert.equal((await clientEnv(dir, 'dev'))['process.env.NEXT_PUBLIC_RGT_API'], undefined, 'dev: next dev\'s own environment');

    // another build's record (a next build without withNextNative and cleanDistDir: false): this environment's values
    fs.writeFileSync(path.join(dist, 'BUILD_ID'), 'another-build');
    const other = await clientEnv(dir, 'release');
    assert.equal(other['process.env.NEXT_PUBLIC_RGT_API'], undefined);
    assert.equal(other['process.env.NEXT_PUBLIC_RGT_LOCAL'], '"only here"');
    assert.equal(await recordedEnvNote(dir), null);
  } finally {
    delete process.env.NEXT_PUBLIC_RGT_BOTH;
    delete process.env.NEXT_PUBLIC_RGT_LOCAL;
  }
});

test('publish uses the compile-time next.config env before BUILD_ID exists, including for both native bundles', async () => {
  const { withNextNative } = (await import('../../next.cjs')).default;
  const { recordedBuildEnv } = await import('../../compiler/next-config.ts');
  const app = fs.mkdtempSync(path.join(dir, 'computed-'));
  const dist = path.join(app, '.next');
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"computed"}');
  const saved = process.env.__NN_BUILD_ID;
  try {
    const config = withNextNative({ env: { BUILT_AT: 'compile-time' }, compiler: { define: { 'process.env.FLAVOR': 'original' } } });
    const id = await config.generateBuildId();
    // The publish subprocess reloads the config. The real app computes BUILT_AT with new Date().
    fs.writeFileSync(path.join(app, 'next.config.js'), "module.exports = { env: { BUILT_AT: 'later' } }");
    await config.compiler.runAfterProductionCompile({ projectDir: app, distDir: '.next' }).catch(() => {});
    const recorded = JSON.parse(fs.readFileSync(path.join(dist, 'next-native-env.json'), 'utf8'));
    assert.equal(recorded.env['process.env.BUILT_AT'], '"compile-time"');
    assert.equal(recorded.env['process.env.FLAVOR'], '"original"');
    assert.equal(recordedBuildEnv(app)?.['process.env.BUILT_AT'], '"compile-time"');
    delete process.env.__NN_BUILD_ID;
    assert.equal(recordedBuildEnv(app), null);
    fs.writeFileSync(path.join(dist, 'BUILD_ID'), id);
    assert.equal((await clientEnv(app, 'release'))['process.env.BUILT_AT'], '"compile-time"');
  } finally {
    if (saved === undefined) delete process.env.__NN_BUILD_ID;
    else process.env.__NN_BUILD_ID = saved;
  }
});

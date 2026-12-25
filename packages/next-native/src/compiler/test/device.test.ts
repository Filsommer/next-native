import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { device, useDevice } from '../../../modules/platform/index.ts';
import { nativeRequestInfo, requestDevice } from '../../../modules/platform/server.ts';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

test('browsers and request hints, including old binaries and inconsistent values', () => {
  assert.deepEqual(useDevice(), { kind: 'web' });
  assert.equal(useDevice(), device);
  assert.deepEqual(requestDevice({ 'user-agent': 'iPad' }), device);
  const read = (v: string) => requestDevice(new Headers({ 'X-Next-Native': v }));
  assert.deepEqual(read('ios; os=27'), { kind: 'unknown' });
  assert.deepEqual(read('ios; kind=desktop'), { kind: 'desktop' });
  assert.deepEqual(read('android; kind=phone; posture=open'), { kind: 'phone' });
  assert.deepEqual(read('android; kind=tablet; model=iphone-duo'), { kind: 'tablet' });
  assert.deepEqual(read('ios; kind=<script>'), { kind: 'unknown' });
  assert.deepEqual(read('android; kind=foldable; model=iphone-duo; posture=bad'), { kind: 'foldable' });
  assert.deepEqual(read('android; kind=foldable; posture=partially-open'), { kind: 'foldable', posture: 'partially-open' });
  const duo = { headers: { 'X-Next-Native': 'ios; app=1; kind=foldable; model=iphone-duo; posture=closed' } };
  assert.deepEqual(requestDevice(duo), { kind: 'foldable', model: 'iphone-duo', posture: 'closed' });
  assert.deepEqual(nativeRequestInfo(duo), { platform: 'ios', app: '1', build: null, os: null });
});

test('native snapshots follow the hinge without a resize', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-device-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"probe","private":true}');
  fs.writeFileSync(path.join(dir, 'app/probe.tsx'), `"use client";
    import { device, useDevice } from "@next-native/core/platform";
    export default function Probe() {
      const current = useDevice();
      return <p data-testid="out">{current.kind + "/" + current.posture + "/" + device.posture}</p>;
    }`);
  const outFile = path.join(dir, 'islands.js');
  const result = await buildIslands({ projectDir: dir, moduleRoot: fs.realpathSync(dir), outFile, mode: 'release' });
  await result.close?.();
  assert.ok(result.ok, result.error);
  const s = runScenario(outFile, 'device.js');
  assert.ok(s.ok, s.output);
});

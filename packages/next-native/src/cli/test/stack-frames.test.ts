// Next's code frames for islands errors in the dev shells: the dev bundle
// carries a source map (Rolldown's, the refresh transform's line kept), and the companion answers Next's overlay
// for frames in it with the app's file, line, column and Next's own code frame; only next dev's page may ask.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { watchIslands } from '../../compiler/islands-dev.ts';
import { buildWebIslands } from '../../compiler/web-islands.ts';
import { refusal } from '../dev/companion.ts';
import { StackFrames } from '../dev/stack-frames.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const strip = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

test('stack frames: an islands bundle frame maps to the app file with Next\'s code frame; others go to next dev', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-frames-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"frames","private":true}');
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/page.tsx'), 'import Crash from "./crash";\nexport default function Page() { return <Crash n={1} />; }\n');
  fs.writeFileSync(path.join(dir, 'app/crash.tsx'), '"use client";\n\nexport default function Crash({ n }: { n: number }) {\n  const total = n * 2;\n  throw new Error("boom " + total);\n}\n');
  const outFile = path.join(dir, '.next-native/islands.js');
  const r = await watchIslands({ projectDir: dir, outFile, mode: 'dev', watch: true });
  try {
    assert.ok(r.ok, r.error);
    assert.ok(fs.existsSync(outFile + '.map'), 'the dev bundle has its source map');
    // (a comment line: React's Flight client, in every dev bundle, has the word in its code)
    assert.doesNotMatch(fs.readFileSync(outFile, 'utf8'), /^\s*\/\/# sourceMappingURL=/m, 'hidden: the bundle does not name it');
    // where JavaScriptCore / Hermes report the throw: `new Error(` in the bundle
    const lines = fs.readFileSync(outFile, 'utf8').split('\n');
    const line1 = lines.findIndex((l) => l.includes('new Error("boom "')) + 1;
    const column1 = lines[line1 - 1].indexOf('new Error') + 1;
    assert.ok(line1 > 0);

    const asked: string[] = [];
    const frames = new StackFrames({ projectDir: dir, islandsFile: outFile, nextOrigin: 'http://next.invalid' });
    (frames as unknown as { fromNext(r: { frames: { file: string }[] }): Promise<unknown[]> }).fromNext = async (req) => {
      asked.push(...req.frames.map((f) => f.file));
      return req.frames.map(() => ({ status: 'fulfilled', value: { originalStackFrame: null, originalCodeFrame: null } }));
    };
    const answer = await frames.resolve(JSON.stringify({ isServer: false, frames: [
      { file: 'next-native://islands.js', methodName: 'Crash', line1, column1, arguments: [] },
      { file: 'http://localhost:3000/_next/static/chunks/x.js', methodName: 'x', line1: 1, column1: 1 },
      { file: 'next-native://hot-update-1.js', methodName: 'y', line1: 1, column1: 1 },
      { file: 'InternalBytecode.js', methodName: 'step', line1: 1, column1: 40105 },
      // the bundle's bytecode compiled on Windows names it plainly (islands-bytecode.ts)
      { file: 'islands.js', methodName: 'Crash', line1, column1, arguments: [] },
    ] })) as { status: string; value: { originalStackFrame: { file: string; line1: number; column1: number; ignored: boolean } | null; originalCodeFrame: string | null } }[];
    const [ours, theirs, patch, engine, win] = answer;
    assert.deepEqual(asked, ['http://localhost:3000/_next/static/chunks/x.js'], 'only frames outside the bundle go to next dev');
    assert.equal(theirs.status, 'fulfilled');
    assert.deepEqual({ ...ours.value.originalStackFrame, arguments: undefined },
      { arguments: undefined, file: 'app/crash.tsx', line1: 5, column1: 9, ignored: false, methodName: 'Crash' });
    assert.match(strip(ours.value.originalCodeFrame ?? ''), /> 5 \|\s+throw new Error\("boom " \+ total\);\n\s+\|\s+\^/, 'Next\'s code frame at the throw');
    assert.deepEqual({ ...win.value.originalStackFrame, arguments: undefined }, { ...ours.value.originalStackFrame, arguments: undefined, file: 'app/crash.tsx' });
    assert.equal(patch.value.originalStackFrame?.ignored, true, 'an unknown patch: the frame stays, ignored');
    assert.equal(engine.value.originalStackFrame?.ignored, true, 'Hermes\'s own frames are ignore-listed');
    assert.equal(frames.addPatch(undefined), 'next-native://hot-update-1.js', 'each patch has its own name');
  } finally {
    await (r as { close?: () => Promise<void> }).close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stack frames: a web island page\'s frame (next-native://web/islands.js, as its dev page names it) maps through the dev web islands map', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-frames-web-')));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"frames-web","private":true}');
  fs.mkdirSync(path.join(dir, 'app'));
  const file = path.join(dir, 'app/widget.tsx');
  fs.writeFileSync(file, '"use client";\n"use web";\n\nexport default function Widget({ n }: { n: number }) {\n  const total = n * 3;\n  throw new Error("web boom " + total);\n}\n');
  const islandsFile = path.join(dir, '.next-native/islands.js');
  try {
    // where the companion builds the page (companion.ts webDir)
    await buildWebIslands({ projectDir: dir, outDir: path.join(dir, '.next-native/web-islands'), mode: 'dev', css: '', env: {}, moduleRoot: dir,
      modules: [{ key: '[project]/app/widget.tsx', file, reason: 'use web', why: 'use web' }] });
    const page = path.join(dir, '.next-native/web-islands/web/islands.js');
    assert.ok(fs.existsSync(page + '.map') && !fs.readFileSync(page, 'utf8').includes('sourceMappingURL'), 'the dev page has a hidden source map');
    const lines = fs.readFileSync(page, 'utf8').split('\n');
    const line1 = lines.findIndex((l) => l.includes('new Error("web boom "')) + 1;
    const column1 = lines[line1 - 1].indexOf('new Error') + 1;
    assert.ok(line1 > 0);
    const frames = new StackFrames({ projectDir: dir, islandsFile, nextOrigin: 'http://next.invalid' });
    (frames as unknown as { fromNext(): Promise<unknown[]> }).fromNext = async () => assert.fail('no frame of the page goes to next dev');
    const answer = await frames.resolve(JSON.stringify({ isServer: false, frames: [{ file: 'next-native://web/islands.js', methodName: 'Widget', line1, column1, arguments: [] }] })) as { value: { originalStackFrame: { file: string; line1: number; ignored: boolean }; originalCodeFrame: string | null } }[];
    for (const a of answer) {
      assert.deepEqual([a.value.originalStackFrame.file, a.value.originalStackFrame.line1, a.value.originalStackFrame.ignored], ['app/widget.tsx', 6, false]);
      assert.match(strip(a.value.originalCodeFrame ?? ''), /> 6 \|\s+throw new Error\("web boom " \+ total\);/, 'Next\'s code frame at the throw');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stack frames: only next dev\'s page (this host, next\'s port) may POST them cross-origin', () => {
  const req = (origin: string, site = 'same-site', method = 'POST') =>
    ({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3101', origin, 'sec-fetch-site': site }, method }) as unknown as http.IncomingMessage;
  const frames = new URL('/__nn/stack-frames', 'http://companion');
  assert.equal(refusal(req('http://localhost:3000'), frames, undefined, 3000), null);
  assert.match(refusal(req('http://localhost:4000'), frames, undefined, 3000)!, /cross-site|not allowed/);
  assert.match(refusal(req('https://evil.example', 'cross-site'), frames, undefined, 3000)!, /cross-site/);
  assert.match(refusal(req('http://localhost:3000'), new URL('/__nn/agent/tap', 'http://companion'), undefined, 3000)!, /cross-site/);
  assert.match(refusal(req('http://localhost:3000', 'same-site', 'GET'), frames, undefined, 3000)!, /cross-site/);
});

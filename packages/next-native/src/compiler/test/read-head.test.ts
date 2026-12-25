// contrarian-review-merge-2 / js (outside track 9 A): a directive after a long license banner. readHead read the first
// 2,048 bytes only, so a "use client" / "use web" / "use server" behind a longer leading comment was missed: the client
// component was not scanned, a web island rendered natively, and a "use server" module's own code (its imports, its
// secrets) went into the islands bundle instead of the server-reference stub.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/read-head.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { hasUseClient, hasUseWeb, readHead } from '../client-modules.ts';
import { serverActions } from '../server-actions.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-read-head-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const write = (name: string, text: string) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };

// an Apache-2.0-style banner, 3.2 KB: a block comment that ends after byte 2,048
const BLOCK = '/*\n' + ' * Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except\n'.repeat(32) + ' */\n';
// the same as line comments
const LINES = '// Copyright (c) Example Corp. All rights reserved. Licensed under the MIT license, see LICENSE.\n'.repeat(32);

test('a directive after a leading comment longer than 2 KiB is read', () => {
  assert.ok(BLOCK.length > 3000 && LINES.length > 3000);
  assert.equal(hasUseClient(write('block-client.tsx', `${BLOCK}'use client';\nexport default function A() { return null; }\n`)), true);
  assert.equal(hasUseClient(write('lines-client.tsx', `${LINES}"use client"\nexport const B = () => null;\n`)), true);
  assert.equal(hasUseWeb(write('block-web.tsx', `${BLOCK}\n\n'use strict';\n'use web';\nexport default function W() { return null; }\n`)), true);
  // a BOM before the banner
  assert.equal(hasUseClient(write('bom.tsx', `﻿${LINES}'use client'\nexport {};\n`)), true);
});

test('a "use server" module behind a long banner becomes the server-reference stub', () => {
  const file = write('actions.ts', `${BLOCK}'use server';\nimport { secret } from './db';\nexport async function save(x: string) { return secret + x; }\n`);
  const { load } = serverActions({ projectDir: dir, mode: 'dev', runtime: '/runtime/actions.js', moduleRoot: dir }) as unknown as { load: (id: string) => string | null };
  const stub = load(file);
  assert.ok(stub, 'the module was bundled as written (its imports and code), not stubbed');
  assert.doesNotMatch(stub!, /secret/);
  assert.match(stub!, /save/);
});

test('the prologue still ends at the first statement; short files and small heads are unchanged', () => {
  // code before the directive: not a directive (also when the code comes after a long banner)
  assert.equal(hasUseClient(write('late.tsx', `${BLOCK}import x from 'y';\n'use client';\n`)), false);
  assert.equal(hasUseClient(write('late2.tsx', `const a = 1;\n${LINES}'use client';\n`)), false);
  // a long file whose prologue ends early is read as the first 2,048 bytes only
  const long = `'use client';\n${'export const v = 1;\n'.repeat(400)}`;
  assert.equal(readHead(write('long.tsx', long)).length, 2048);
  assert.equal(hasUseClient(path.join(dir, 'long.tsx')), true);
  // a short file: all of it
  assert.equal(readHead(write('short.tsx', `'use client';\n`)), `'use client';\n`);
});

// router-details: DOM details that client code reads, in JavaScriptCore with the real
// islands bundle. Each fails on MAIN.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-rd-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function bundle(name: string, files: Record<string, string>): Promise<string> {
  const dir = fs.mkdtempSync(path.join(tmp, name + '-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const keys = Object.keys(files).filter((f) => f.startsWith('app/'));
  files['.next/server/app/page_client-reference-manifest.js'] = 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n' +
    `globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{${keys.map((k, i) => `"[project]/${k}":{"id":"${i + 1}"}`).join(',')}}};`;
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  return outFile;
}

// (f) element.id: Chrome's id attribute, not the runtime's instance number (MAIN: `document.activeElement.id` → 5)
test('element.id in client code is the id attribute (handlers, refs, setting it)', async () => {
  const out = await bundle('element-id', {
    'app/ids.tsx': `"use client";
import { useRef, useState } from "react";
export default function Ids() {
  const [last, setLast] = useState("none");
  const input = useRef<HTMLInputElement>(null), plain = useRef<HTMLParagraphElement>(null);
  (globalThis as any).__ids = { get input() { return input.current; }, get plain() { return plain.current; }, byId: (id: string) => document.getElementById(id), qRenamed: () => document.querySelector("#renamed") };
  return <div>
    <input id="name" ref={input} onClick={(e) => setLast((e.target as HTMLElement).id + "/" + e.currentTarget.id)} />
    <p ref={plain}>{"clicked " + last}</p>
  </div>;
}
`,
  });
  const s = runScenario(out, 'element-id.js');
  assert.ok(s.ok, s.output);
});

// slot-child-refs: a ref cloned onto server children through asChild (Radix's Slot,
// Ark, Base UI's render) points at the JS nn-slot; it stands for the one server element the slot shows (native:
// NNFormsBridge resolves the slot's ops to it; JS: its tagName / nodeName, dom-element.js tagOf). In JavaScriptCore
// with the real islands bundle.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-scr-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  // Radix's Slot in short: the child cloned with the part's props and the ref
  'app/trigger.tsx': `"use client";
import { Children, cloneElement, isValidElement, useLayoutEffect, useRef, useState } from "react";
export default function Trigger({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [v, setV] = useState("");
  useLayoutEffect(() => setV(ref.current!.tagName + "/" + ref.current!.nodeName + " text " + ref.current!.textContent), []);
  const only = Children.only(children);
  return <section>{isValidElement(only) ? cloneElement(only as React.ReactElement<any>, { ref, "data-state": "closed" }) : null}<p>{"tag " + v}</p></section>;
}
`,
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/trigger.tsx":{"id":"1"}}};',
};

test('a ref cloned onto server children (asChild) has the server element\'s tag name', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'a native island');
  const s = runScenario(outFile, 'slot-child-refs.js');
  assert.ok(s.ok, s.output);
});

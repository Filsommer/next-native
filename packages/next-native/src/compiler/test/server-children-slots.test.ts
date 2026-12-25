// server-children-slots: native passes a client component's server children as one slot per React child when two or
// more render something (NNIslandScreen: `[{"$nnSlot": id, key}, …]`), and islands.js revives each as a keyed `nn-slot`:
// a wrapper's Children.toArray / count see each child, in order, with the server's key (MAIN: one slot, count 1; the
// big-lists lab's /ll/dnd/server drew its 100 rows in one row). In JavaScriptCore with the real islands bundle.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/server-children-slots.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-scs-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  // a wrapper that orders, counts and wraps its children one by one (a Reorder wrapper over server rows)
  'app/order.tsx': `"use client";
import { Children } from "react";
export default function Order({ children }: { children: React.ReactNode }) {
  const nodes = Children.toArray(children);
  return <ul data-count={Children.count(children)}>{nodes.slice().reverse().map((n, i) => <li key={i} data-key={(n as React.ReactElement).key}>{n}</li>)}</ul>;
}
`,
  // a wrapper that renders its children as they come, and a stateful island nested in them (counts its mounts)
  'app/shell.tsx': `"use client";
export default function Shell({ children }: { children: React.ReactNode }) { return <section>{children}</section>; }
`,
  'app/probe.tsx': `"use client";
import { useState } from "react";
export default function Probe() {
  const [n] = useState(() => ((globalThis as any).__probeMounts = ((globalThis as any).__probeMounts || 0) + 1));
  return <i data-mount={n} />;
}
`,
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/order.tsx":{"id":"1"},"[project]/app/shell.tsx":{"id":"2"},"[project]/app/probe.tsx":{"id":"3"}}};',
};

test('server children as a slot per React child: Children.toArray sees each, in order, keyed', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'server-children-slots.js');
  assert.ok(s.ok, s.output);
});

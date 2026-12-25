// corpus-gaps-8: client islands a Server Component passes as children into a client
// component (a slot's islands, portalled by runtime/islands.js) are inside that component's element in the node tree,
// as in the DOM: querySelectorAll / children from above, closest() / parentElement from below (dom-element.js
// slotPortal), and the slot's text is its server children's (textContent: slotText). In JavaScriptCore with the real islands bundle.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-cg8-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const FILES: Record<string, string> = {
  'app/list.tsx': `"use client";
import { useLayoutEffect, useRef, useState } from "react";
export default function List({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState("");
  useLayoutEffect(() => {
    const items = ref.current!.querySelectorAll("[data-item]");
    setFound("found " + items.length + " first " + (items[0] ? items[0].getAttribute("data-item") : "-")
      + " children " + ref.current!.children.length);
  }, []);
  return <div id="list" ref={ref}>{children}<p>{found}</p></div>;
}
`,
  'app/item.tsx': `"use client";
import { useLayoutEffect, useRef, useState } from "react";
export default function Item({ n }: { n: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [inList, setInList] = useState(false);
  useLayoutEffect(() => setInList(!!ref.current!.closest("#list")), []);
  return <span data-item={String(n)} ref={ref}>{"item " + n + (inList ? " in list" : " outside")}</span>;
}
`,
  'app/label.tsx': `"use client";
import { useLayoutEffect, useRef, useState } from "react";
export default function Label({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [v, setV] = useState("");
  useLayoutEffect(() => setV(ref.current!.textContent!), []);
  return <section><div ref={ref}>{children}</div><p>{"value " + JSON.stringify(v)}</p></section>;
}
`,
  '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{'
    + '"[project]/app/list.tsx":{"id":"1"},"[project]/app/item.tsx":{"id":"2"},"[project]/app/label.tsx":{"id":"3"}}};',
};

test('a slot\'s client islands are inside the client element that renders the slot (querySelectorAll, closest); its text is its server children\'s', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'both are native islands');
  const s = runScenario(outFile, 'slot-dom.js');
  assert.ok(s.ok, s.output);
});

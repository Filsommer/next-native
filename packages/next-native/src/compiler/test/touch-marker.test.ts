// juno-gap-long-press-drag (skeptic's sk-marker.test.ts): a touchmove listener re-added after a re-render that changed the
// element's React handler set while it was detached (a dnd library adds it at touchstart, removes it at touchend) reaches
// native again: onTouchMove and the onTouchMoveActive marker (host-config.js commitUpdate forgets forms.js d.sent's names)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sk-marker-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const ISLAND = `"use client";
import { useEffect, useRef, useState } from "react";
export default function Row() {
  const row = useRef(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    let f = null;
    globalThis.__add = () => { f = (e) => e.preventDefault(); row.current.addEventListener("touchmove", f, { passive: false }); };
    globalThis.__remove = () => { row.current.removeEventListener("touchmove", f); };
    globalThis.__toggle = () => setOn((v) => !v);
  }, []);
  return <div ref={row} onTouchStart={() => {}} onClick={on ? () => {} : undefined}>row</div>;
}
`;
const SCENARIO = `
function row() { return nn.find(-1, function (n) { return n.tag === "div"; }); }
function has(k) { return (row().props.$events || []).indexOf(k) >= 0; }
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, "[project]/app/row.tsx", "default", "{}", 1); } },
  { name: "first drag: the listener is added at touchstart", run: function () { __add(); nn.check(has("onTouchMoveActive") && has("onTouchMove"), "1st add " + JSON.stringify(row().props.$events)); } },
  { name: "its end: removed", run: function () { __remove(); } },
  { name: "second drag without a re-render of the handler set", run: function () { __add(); nn.check(has("onTouchMoveActive") && has("onTouchMove"), "2nd add " + JSON.stringify(row().props.$events)); __remove(); } },
  { name: "a re-render changes the handler set (onClick appears) while no listener is attached", run: function () { __toggle(); } },
  { name: "after it", run: function () { nn.check(true, "after re-render " + JSON.stringify(row().props.$events)); } },
  { name: "third drag: the listener is added again", run: function () { __add(); nn.check(has("onTouchMove"), "3rd add onTouchMove " + JSON.stringify(row().props.$events)); nn.check(has("onTouchMoveActive"), "3rd add onTouchMoveActive " + JSON.stringify(row().props.$events)); } },
];
`;
test('a re-added touchmove listener after a handler-set re-render reaches native', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/row.tsx'), ISLAND);
  fs.writeFileSync(path.join(dir, 'scenario.js'), SCENARIO);
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, path.join(dir, 'scenario.js'));
  console.log(s.output);
  assert.ok(s.ok, s.output);
});

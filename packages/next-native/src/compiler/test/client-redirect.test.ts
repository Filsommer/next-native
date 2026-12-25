// redirect() in a client component's render (sibling-page-remount's fix): Next's error with its digest (no error.tsx or
// global-error.js takes it: MAIN threw an Error without one, and global-error.js showed over the screen, every layout's
// state lost), the island empty until its navigation ended, then its segment anew, as Next's RedirectBoundary; a Server
// Action's redirect error the same at once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildIslands } from '../islands.ts';
import { runScenario } from './jsc.ts';

const REPO = path.resolve(import.meta.dirname, '../../../../..');

test("a client component's redirect(): Next's digest, its segment anew once the navigation ended", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-client-redirect-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'app/page.tsx': `"use client";
import { Component, useEffect, useState } from "react";
import { redirect, permanentRedirect } from "next/navigation";
export function Go() {
  const [go, set] = useState(false);
  useEffect(() => { (globalThis as any).__mounts = ((globalThis as any).__mounts || 0) + 1; }, []);
  if (go) redirect("/v/a?x=7");
  return <button onClick={() => set(true)}>client redirect</button>;
}
export function Action() {
  const [go, set] = useState(false);
  if (go) throw Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/v/b;303;", handled: true });
  return <button onClick={() => set(true)}>action</button>;
}
export function Count() {
  const [n, set] = useState(0);
  return <button onClick={() => set(n + 1)}>{"n" + n}</button>;
}
export function Always() { permanentRedirect("/login"); }
export class Catcher extends Component<any, any> {
  state = { e: null as any };
  static getDerivedStateFromError(e: any) { return { e }; }
  render() { return this.state.e ? <p>{"app caught " + this.state.e.digest}</p> : this.props.children; }
}
`,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  const s = runScenario(outFile, 'client-redirect.js');
  assert.ok(s.ok, s.output);
});

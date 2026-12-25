// unknown-event-prop-warning: the event-prop warnings in the real islands
// bundle, in JavaScriptCore. A dev build loads dev/event-props.js and prints React DOM's warning for an on… prop that is
// no React event and next-native's for a React event native never fires; a release build carries neither the check nor
// its call (zero cost: host-config.js's call sits behind process.env.NODE_ENV, the module is a dev-only import).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-evp-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// the div is Card's child: the warnings name its owner, Gallery, as Chrome's owner stack does (not the tree parent)
const GALLERY = `"use client";
function Card({ children }: { children: React.ReactNode }) { return <section>{children}</section>; }
export default function Gallery() {
  const go = () => {};
  // @ts-expect-error: not React DOM props
  return <Card><div onSwipe={go} onclick={go} onDragStart={go} onClick={go}><my-el onSwipe={go} />photos</div></Card>;
}
`;

async function bundle(mode: 'dev' | 'release'): Promise<string> {
  const dir = fs.mkdtempSync(path.join(tmp, mode + '-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = { 'app/gallery.tsx': GALLERY,
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\n'
      + 'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/gallery.tsx":{"id":"1"}}};' };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode });
  assert.ok(r.ok, r.error);
  fs.writeFileSync(path.join(dir, 'expect.js'), `globalThis.__nnExpectDev = ${mode === 'dev'};\n`);
  return outFile;
}

test('dev bundles warn for onSwipe / onclick (React DOM\'s texts) and onDragStart (never fires); release bundles carry no check', async () => {
  for (const mode of ['dev', 'release'] as const) {
    const out = await bundle(mode);
    const code = fs.readFileSync(out, 'utf8');
    if (mode === 'release') {
      assert.doesNotMatch(code, /__nnCheckEventProps|Unknown event handler property|never runs natively|clipboard events|ondblclick/, 'release: neither the check, its call, nor the tables it reads (NEVER_FIRED, POSSIBLE_EVENT_NAMES: pure)');
    } else {
      assert.match(code, /Unknown event handler property/, 'dev: the check is in');
    }
    const s = runScenario(out, path.join(path.dirname(out), 'expect.js'), 'event-props.js');
    assert.ok(s.ok, `${mode}: ${s.output}`);
  }
});

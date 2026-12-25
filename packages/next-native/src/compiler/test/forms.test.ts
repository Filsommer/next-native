// Forms and Server Actions in the islands bundle: "use server" stubs (manifest ids in release, names in dev), the
// Flight client only when the app has actions, and the runtime in JavaScriptCore (test/jsc/forms.js).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/forms.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { exportNames, readServerReferences, serverReferenceStub } from '../server-actions.ts';
import { bundleText, runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const APP = fileURLToPath(new URL('./forms/app/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-forms-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// what `next build` writes for test/forms/app/actions.ts (ids as in jsc/forms.js)
const manifest = {
  node: {
    ['60' + 'a'.repeat(40)]: { workers: {}, filename: 'app/actions.ts', exportedName: 'save' },
    ['40' + 'b'.repeat(40)]: { workers: {}, filename: 'app/actions.ts', exportedName: 'like' },
    ['60' + 'c'.repeat(40)]: { workers: {}, filename: 'app/actions.ts', exportedName: 'stamp' },
  },
  edge: {},
};

/** A project with the forms app (optionally without its actions), resolving packages from the repo. */
function project(o: { actions: boolean }): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.mkdirSync(path.join(dir, 'app'));
  fs.mkdirSync(path.join(dir, '.next/server'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.next/server/server-reference-manifest.json'), JSON.stringify(manifest));
  if (o.actions) for (const f of fs.readdirSync(APP)) fs.copyFileSync(path.join(APP, f), path.join(dir, 'app', f));
  else fs.writeFileSync(path.join(dir, 'app/form.tsx'), '"use client";\nexport default () => <form><input name="q" /></form>;\n');
  return dir;
}

test('"use server" modules: export names, stubs, manifest', () => {
  assert.deepEqual(exportNames('"use server";\nexport async function a(x: number) {}\nexport const b = async () => 1;\nconst c = 1;\nexport { c as d };\nexport default async function () {}\n', 'x.ts'),
    ['a', 'b', 'd', 'default']);
  const key = '[project]/app/actions.ts';
  assert.equal(serverReferenceStub(key, ['save', 'default'], { [`${key}#save`]: 'ID' }, '/rt/actions.js'),
    'import { createServerReference } from "/rt/actions.js";\nexport const save = /* @__PURE__ */ createServerReference("ID");\nexport default /* @__PURE__ */ createServerReference("[project]/app/actions.ts#default");');
  const dir = project({ actions: true });
  assert.equal(readServerReferences(dir, 'release')[`${key}#like`], '40' + 'b'.repeat(40));
  assert.deepEqual(readServerReferences(dir, 'dev'), {});
});

for (const mode of ['release', 'dev'] as const) {
  test(`forms and Server Actions in JavaScriptCore (${mode})`, async () => {
    const dir = project({ actions: true });
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    const code = bundleText(outFile);
    if (mode === 'release') assert.ok(code.includes('60' + 'a'.repeat(40)) && !code.includes('actions.ts#save'), 'release stubs carry the manifest ids');
    else assert.ok(code.includes('[project]/app/actions.ts#save'), 'dev stubs name the action');
    const s = runScenario(outFile, 'forms.js');
    console.log(`forms ${mode}: ${r.bytes} B; JSC eval ${s.timings.eval} ms`);
    assert.ok(s.ok, s.output);
  });
}

test('the Flight client is only bundled when the app has server actions', async () => {
  const sizes = await Promise.all([true, false].map(async (actions) => {
    const dir = project({ actions });
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(r.ok, r.error);
    const code = bundleText(outFile);
    assert.equal(code.includes('__nnServerDone'), actions);
    assert.ok(code.includes('__nnSubmitForm'), 'forms runtime always included');
    return r.bytes;
  }));
  console.log(`release islands.js with server actions ${sizes[0]} B, without ${sizes[1]} B`);
});

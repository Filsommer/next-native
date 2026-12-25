// ai-sdk-chat-video: a `typeof document !== "undefined"` test that guards only the
// page's lifecycle (`document.addEventListener("visibilitychange", …)`, `visibilityState`) holds in an island, as
// document-lite has those (runtime/web/document.js): @ai-sdk/react's useChat registers its listener and resumes a reply
// whose connection dropped when the app is visible again (MAIN: the islands' define folded the registration away). A
// guard around other DOM code still folds away (its no-DOM path; no web island).
// Run: node --experimental-strip-types --no-warnings src/compiler/test/document-lifecycle-guards.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { bundleText } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dlg-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('a typeof-document guard around lifecycle listeners holds in an island; one around DOM code folds away', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  const files: Record<string, string> = {
    'package.json': '{"name":"lifecycle-lab","private":true}',
    // @ai-sdk/react's registerAutomaticResume shape, a minified form, and a guard around real DOM code
    'app/resume.ts': '"use client";\nexport function register(cb: () => void) {\n' +
      '  if (typeof document !== "undefined") { document.addEventListener("visibilitychange", cb); return "LIFECYCLE_ON " + document.visibilityState; }\n' +
      '  return "LIFECYCLE_OFF";\n}\n' +
      'export const minified = (cb: () => void) => "undefined"!=typeof document&&(document.removeEventListener("visibilitychange",cb),"MIN_ON");\n' +
      'export const rect = () => typeof document !== "undefined" ? "DOM_GUARDED" + document.body.getBoundingClientRect().top : "NO_DOM";\n',
    'app/chat.tsx': '"use client";\nimport { useEffect, useState } from "react";\nimport { register, minified, rect } from "./resume";\n' +
      'export default function C() {\n  const [s, setS] = useState("");\n  useEffect(() => { setS(register(() => {}) + String(minified(() => {})) + rect()); }, []);\n  return <p>{s}</p>;\n}\n',
  };
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), [], 'no web island');
  const code = bundleText(outFile);
  assert.ok(code.includes('LIFECYCLE_ON') && code.includes('visibilitychange'), 'the lifecycle listener is registered natively');
  assert.ok(code.includes('MIN_ON'), 'the minified guard holds too');
  assert.ok(!code.includes('DOM_GUARDED') && code.includes('NO_DOM'), 'a guard around other DOM code keeps its no-DOM path');
});

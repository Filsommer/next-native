// corpus-resweep-7: a split module's web-only export may import a library that makes a DOMParser when it loads
// (hast-util-from-html-isomorphic's browser build: `const parser = new DOMParser()` at module scope, under rehype-katex
// and @streamdown/math). The split proxy keeps the module's other exports native, so natively the module, and the
// library with it, loads: without a DOMParser global it threw ReferenceError, and every native module importing it
// failed to load (chatbot's chat shell: "This page couldn't load" once components/chat/messages.tsx turned native in
// ui-sdk-native-gaps, e6759c7c). Natively a bare DOMParser constructs; parsing throws a clear "needs a DOM" error
// (unguarded parsing code is a web island by the DOM scan, as before; guarded code keeps its no-DOM path: below).
// MAIN: the mount threw "Can't find variable: DOMParser".
// Run: node --experimental-strip-types --no-warnings src/compiler/test/domparser-at-load.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dpl-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(files: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries({ 'package.json': '{"name":"dpl-lab","private":true}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}

const FILES = {
  // hast-util-from-html-isomorphic/lib/browser.js, reduced
  'lib/from-html.js': `const parser = new DOMParser();
export function fromHtml(value) { return parser.parseFromString(value, "text/html").body.textContent; }
`,
  // components/ai-elements/message.tsx, reduced: a module-scope plugins object, one export rendering through it
  'components/message.tsx': `"use client";
import { fromHtml } from "../lib/from-html";
const plugins = { html: fromHtml };
export function Message({ children }) { return <div>{children}</div>; }
export function MessageResponse({ html }) { return <p>{plugins.html(html)}</p>; }
`,
  'app/chat.tsx': `"use client";
import { Message } from "../components/message";
export default function Chat() { return <Message><p data-testid="out">hello</p></Message>; }
`,
};

const SCENARIO = `
var CHAT = "[project]/app/chat.tsx [app-client] (ecmascript)";
function find(id) { return nn.find(-1, function (x) { return x.props["data-testid"] === id; }); }
globalThis.__scenario = [
  { name: "mount the native module that imports the split one", run: function () { __nnMountIsland(-1, CHAT, "default", "{}"); } },
  { name: "it renders", run: function () {
    var n = find("out");
    nn.check(n && nn.text(n) === "hello", "rendered: " + (n ? nn.text(n) : "(none)"));
  } },
  { name: "a parse natively throws an error that names the fix", run: function () {
    var p = new __nnDOMParser(), m = ""; // (the islands build's name for a bare DOMParser: compiler dom.ts STAND_INS)
    try { p.parseFromString("<b>x</b>", "text/html"); m = "(parsed)"; } catch (e) { m = String(e.message); }
    nn.check(/DOMParser/.test(m) && /use web/.test(m), "parseFromString: " + m);
  } },
];
`;

test('a split module whose web-only export loads a module-scope DOMParser: its native exports load and render', async () => {
  const dir = project(FILES);
  const outFile = path.join(dir, 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  await r.close?.();
  assert.ok(r.ok, r.error);
  // the case is the split: MessageResponse a web island, Message native
  const message = r.web.find((m) => m.key === '[project]/components/message.tsx');
  assert.deepEqual(message?.exports, ['MessageResponse'], JSON.stringify(r.web));
  const scenario = path.join(dir, 'scenario.js');
  fs.writeFileSync(scenario, SCENARIO);
  const s = runScenario(outFile, scenario);
  assert.ok(s.ok, s.output);
});


// corpus-resweep-7 fix (skeptic): a native page's library that feature-tests for DOMParser keeps its no-DOM path, as
// before the stand-in: the islands build folds `typeof DOMParser` and keeps the stand-in off the global object
// (`window.DOMParser`). Before the fix each took the parse path and threw "needs a DOM". (`"DOMParser" in window` is
// a web island by the DOM scan, on MAIN as well.)
const GUARDED: Record<string, string> = {
  'typeof DOMParser': `export const strip = (h) => typeof DOMParser !== "undefined" ? new DOMParser().parseFromString(h, "text/html").body.textContent : h.replace(/<[^>]+>/g, "");`,
  'window.DOMParser': `export const strip = (h) => typeof window !== "undefined" && window.DOMParser ? new window.DOMParser().parseFromString(h, "text/html").body.textContent : h.replace(/<[^>]+>/g, "");`,
  'globalThis.DOMParser': `export const strip = (h) => globalThis.DOMParser ? new globalThis.DOMParser().parseFromString(h, "text/html").body.textContent : h.replace(/<[^>]+>/g, "");`,
  'module-level HAS': `const HAS = typeof DOMParser === "function";\nexport const strip = (h) => HAS ? new DOMParser().parseFromString(h, "text/html").body.textContent : h.replace(/<[^>]+>/g, "");`,
  'typeof window.DOMParser': `export const strip = (h) => typeof window.DOMParser === "function" ? new window.DOMParser().parseFromString(h, "text/html").body.textContent : h.replace(/<[^>]+>/g, "");`,
};
const GUARDED_SCENARIO = `
var PAGE = "[project]/app/page.tsx [app-client] (ecmascript)";
globalThis.__scenario = [
  { name: "mount", run: function () { __nnMountIsland(-1, PAGE, "default", "{}"); } },
  { name: "the no-DOM path rendered", run: function () {
    var n = nn.find(-1, function (x) { return x.props["data-testid"] === "out"; });
    nn.check(n && nn.text(n) === "hello", "rendered: " + (n ? nn.text(n) : "(none)"));
  } },
];
`;
for (const [shape, lib] of Object.entries(GUARDED)) {
  test(`a native page whose library feature-tests DOMParser (${shape}) takes its no-DOM path`, async () => {
    const dir = project({
      'lib/strip.js': lib + '\n',
      'app/page.tsx': `"use client";\nimport { strip } from "../lib/strip";\nexport default function Page() { return <p data-testid="out">{strip("<b>hello</b>")}</p>; }\n`,
    });
    const outFile = path.join(dir, 'islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    await r.close?.();
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, [], 'the page stays native');
    const scenario = path.join(dir, 'scenario.js');
    fs.writeFileSync(scenario, GUARDED_SCENARIO);
    const s = runScenario(outFile, scenario);
    assert.ok(s.ok, s.output);
  });
}

test('a native page whose library parses unguarded is a web island (the DOM scan reads the rename back)', async () => {
  const dir = project({
    'lib/strip.js': `export const strip = (h) => new DOMParser().parseFromString(h, "text/html").body.textContent;\n`,
    'app/page.tsx': `"use client";\nimport { strip } from "../lib/strip";\nexport default function Page() { return <p>{strip("<b>hello</b>")}</p>; }\n`,
  });
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'islands.js'), mode: 'release' });
  await r.close?.();
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/page.tsx'], JSON.stringify(r.web));
});

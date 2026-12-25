// Two of the top 80 client libraries that broke, as stand-ins with their shape:
// (1) a top-level await below a client component (@react-pdf/renderer's yoga-layout): the islands bundle (CommonJS
//     chunks) failed the whole build; now that component is a web island (a release web island is an ES module script);
// (2) Stripe Elements (@stripe/react-stripe-js + @stripe/stripe-js): no DOM use the scan saw (Stripe.js is a script
//     loadStripe adds at run time, its document uses behind `typeof window`; each field an iframe Stripe.js mounts), so
//     the field rendered natively as an empty box; now the packages are a DOM use and Elements is a web island.
// The real packages: ( popular-libs).
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/broken-libs.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runScenario } from './jsc.ts';
import { buildIslands } from '../index.ts';
import { watchWebIslands } from '../web-islands.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-broken-libs-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(tmp, 'project-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  for (const [file, src] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), src);
  }
  return dir;
}
const pkg = (name: string, extra: object = {}) => JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.js', ...extra });

test('a top-level await below a client component: the build works, that component is a web island, the others stay native', async () => {
  const dir = tempProject({
    // yoga-layout's shape: `const Yoga = wrapAssembly(await loadYoga());`
    'vendor/node_modules/tla-layout/package.json': pkg('tla-layout'),
    'vendor/node_modules/tla-layout/index.js': 'const load = () => Promise.resolve({ v: 3 });\nconst Yoga = await load();\nexport default Yoga;\nexport const version = Yoga.v;\n',
    'app/pdf.tsx': '"use client";\nimport { version } from "../vendor/node_modules/tla-layout";\nexport default function Pdf() { return <p>layout {version}</p>; }\n',
    // an app's own client module with a top-level await (the manifest's `!0`)
    'app/label.tsx': '"use client";\nconst label = await Promise.resolve("ready");\nexport default function Label() { return <p>{label}</p>; }\n',
    'app/plain.tsx': '"use client";\nimport { useState } from "react";\nexport default function Plain() { const [n, setN] = useState(0); return <button onClick={() => setN(n + 1)}>{n}</button>; }\n',
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const r = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/label.tsx', '[project]/app/pdf.tsx']);
  for (const m of r.web) assert.match(m.why, /top-level await/, m.why);
  const js = [outFile, ...(r.chunks ?? []).map((c) => path.join(dir, 'out', c.file))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/await load\(\)|await Promise\.resolve\("ready"\)/.test(js), 'neither top-level await is in the native bundle');
  assert.ok(r.modules.includes('[project]/app/plain.tsx'), 'plain.tsx is a native island');
});

test('dev: the top-level await module is a web island too (the dev engine\'s classic script cannot hold one), and its page is an ES module', async () => {
  const dir = tempProject({
    'app/label.tsx': '"use client";\nconst label = await Promise.resolve("ready");\nexport default function Label() { return <p>{label}</p>; }\n',
    'app/plain.tsx': '"use client";\nexport default function Plain() { return <p>plain</p>; }\n',
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true });
  let page: { close(): Promise<void> } | undefined;
  try {
    assert.ok(w.ok, w.error);
    assert.deepEqual(w.web.map((m) => [m.key, m.why]), [['[project]/app/label.tsx', 'auto: app/label.tsx uses top-level await']]);
    assert.ok(!fs.readFileSync(outFile, 'utf8').includes('await Promise.resolve("ready")'), 'not in the dev engine\'s bundle');
    const first = new Promise<{ ok: boolean; error?: string }>((resolve) => {
      page = watchWebIslands({ projectDir: dir, outDir: path.join(dir, 'web-out'), mode: 'dev', modules: w.web, css: '' }, resolve);
    });
    const r = await first;
    assert.ok(r.ok, r.error);
    assert.match(fs.readFileSync(path.join(dir, 'web-out/web/index.html'), 'utf8'), /<script type="module" src="islands.js">/);
    assert.ok(fs.readFileSync(path.join(dir, 'web-out/web/islands.js'), 'utf8').includes('await Promise.resolve("ready")'), 'the page runs it');
  } finally {
    await page?.close();
    await w.close?.();
  }
});

const STRIPE = {
  // @stripe/stripe-js's shape: loadStripe adds the js.stripe.com script, its DOM uses behind `typeof window`
  'vendor/node_modules/@stripe/stripe-js/package.json': pkg('@stripe/stripe-js', { main: 'dist/index.mjs' }),
  'vendor/node_modules/@stripe/stripe-js/dist/index.mjs': `const V3 = "https://js.stripe.com/v3";
let promise = null;
const loadScript = () => {
  if (promise) return promise;
  promise = new Promise((resolve, reject) => {
    if (typeof window === "undefined" || typeof document === "undefined") { resolve(null); return; }
    if (window.Stripe) { resolve(window.Stripe); return; }
    const script = document.createElement("script");
    script.src = V3;
    script.addEventListener("load", () => (window.Stripe ? resolve(window.Stripe) : reject(new Error("Stripe.js not available"))));
    (document.head || document.body).appendChild(script);
  });
  return promise;
};
export const loadStripe = (...args) => loadScript().then((Stripe) => (Stripe ? Stripe(...args) : null));
`,
  // @stripe/react-stripe-js's shape: Elements holds the stripe object, each field a <div ref> Stripe.js mounts into
  'vendor/node_modules/@stripe/react-stripe-js/package.json': pkg('@stripe/react-stripe-js', { main: 'dist/react-stripe.esm.mjs' }),
  'vendor/node_modules/@stripe/react-stripe-js/dist/react-stripe.esm.mjs': `import { createContext, createElement, useContext, useEffect, useRef, useState } from "react";
const Ctx = createContext(null);
export function Elements({ stripe, children }) {
  const [elements, setElements] = useState(null);
  useEffect(() => { Promise.resolve(stripe).then((s) => s && setElements(s.elements())); }, [stripe]);
  return createElement(Ctx.Provider, { value: elements }, children);
}
const createElementComponent = (type) => function StripeElement(props) {
  const elements = useContext(Ctx);
  const domNode = useRef(null);
  useEffect(() => { if (elements && domNode.current) elements.create(type, props.options).mount(domNode.current); }, [elements]);
  return createElement("div", { ref: domNode, className: props.className });
};
export const CardElement = createElementComponent("card");
export const PaymentElement = createElementComponent("payment");
export const useElements = () => useContext(Ctx);
`,
  'app/checkout.tsx': `"use client";
import { Elements, CardElement } from "../vendor/node_modules/@stripe/react-stripe-js";
import { loadStripe } from "../vendor/node_modules/@stripe/stripe-js";
const stripePromise = loadStripe("pk_test_TYooMQauvdEDq54NiTphI7jx");
export default function Checkout() { return <div><Elements stripe={stripePromise}><CardElement /></Elements></div>; }
`,
  'app/total.tsx': '"use client";\nexport default function Total({ cents }: { cents: number }) { return <p>{(cents / 100).toFixed(2)}</p>; }\n',
};

test('dev: the DOM scan\'s CommonJS one-shot builds print no import.meta warning (EMPTY_IMPORT_META) for client modules', async () => {
  const dir = tempProject({
    'app/meta.tsx': '"use client";\nconst where = import.meta.url, mode = import.meta.env?.MODE;\nexport default function Meta() { return <p>{where}{mode}</p>; }\n',
  });
  const outFile = path.join(dir, 'out', 'islands.js');
  const printed: string[] = [];
  const warn = console.warn, log = console.log, write = process.stderr.write;
  console.warn = (...a: unknown[]) => { printed.push(a.map(String).join(' ')); };
  console.log = (...a: unknown[]) => { printed.push(a.map(String).join(' ')); };
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => { printed.push(String(chunk)); return (write as (...x: unknown[]) => boolean).call(process.stderr, chunk, ...rest); }) as typeof process.stderr.write;
  let w: Awaited<ReturnType<typeof buildIslands>> | undefined;
  try {
    w = await buildIslands({ projectDir: dir, outFile, mode: 'dev', watch: true });
  } finally {
    console.warn = warn; console.log = log; process.stderr.write = write;
    await w?.close?.();
  }
  assert.ok(w.ok, w.error);
  assert.deepEqual(printed.filter((t) => /EMPTY_IMPORT_META|import\.meta may not be/.test(t)), []);
});

test('Stripe Elements is a web island (natively Stripe.js never loads and the card field is an empty box)', async () => {
  const dir = tempProject(STRIPE);
  const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out', 'islands.js'), mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/checkout.tsx']);
  assert.match(r.web[0].why, /Stripe/, r.web[0].why);
});

test('the bundled Oniguruma WASM engine needs a browser on both platforms', async () => {
  const dir = tempProject({
    'vendor/node_modules/@shikijs/engine-oniguruma/dist/wasm-inlined.mjs': 'export default () => WebAssembly.instantiate(bytes);',
    'app/code.tsx': '"use client"; import engine from "../vendor/node_modules/@shikijs/engine-oniguruma/dist/wasm-inlined.mjs"; export default function Code() { return <button onClick={engine}>Go</button>; }',
  });
  for (const platform of ['ios', 'android'] as const) {
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, platform, 'islands.js'), mode: 'release', platform });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map(m => m.key), ['[project]/app/code.tsx']);
  }
});

// A minimal replacement has no BlobProvider. A compatible one must still keep its own viewer.
const viewer = 'export const PDFViewer = () => "app-owned-viewer";';
const pdfAliases: Record<string, Record<string, string>> = {
  turbopack: {
    'next.config.mjs': 'export default { turbopack: { resolveAlias: { "@react-pdf/renderer": { browser: "./viewer.js" } } } };',
    'viewer.js': viewer,
  },
  paths: {
    'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@react-pdf/*': ['./custom/*'] } } }),
    'custom/renderer.js': viewer + 'export const BlobProvider = () => null; export default { PDFViewer };',
  },
  npm: {
    'app/node_modules/@react-pdf/renderer/package.json': pkg('custom-renderer'),
    'app/node_modules/@react-pdf/renderer/index.js': viewer,
  },
};

for (const mode of ['dev', 'release'] as const) {
  for (const [alias, files] of Object.entries(pdfAliases)) {
    test(`${mode}: Android keeps the app's ${alias} alias for @react-pdf/renderer`, async () => {
      const dir = tempProject({
        ...files,
        'app/pdf.jsx': 'import { PDFViewer } from "@react-pdf/renderer"; export default () => <PDFViewer />;',
      });
      const { buildWebIslands, readPack } = await import('../web-islands.ts');
      const outDir = path.join(dir, 'out'), web = path.join(outDir, 'web');
      await buildWebIslands({ projectDir: dir, outDir, mode, platform: 'android', css: '',
        modules: [{ key: 'pdf', file: path.join(dir, 'app/pdf.jsx'), reason: 'auto', why: 'test' }] });
      const source = mode === 'dev' ? fs.readFileSync(path.join(web, 'islands.js'), 'utf8')
        : Buffer.concat([...readPack(web).values()]).toString();
      assert.ok(source.includes('app-owned-viewer'));
      assert.ok(!source.includes('Zoom in'));
      for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs', 'pdf.LICENSE.txt']) {
        assert.ok(!fs.existsSync(path.join(web, 'assets', name)));
      }
    });
  }

  test(`${mode}: Android ships local PDF.js only with the renderer's viewer`, async () => {
    const dir = tempProject({
      'app/pdf.jsx': 'import { PDFViewer as Ticket } from "@react-pdf/renderer"; export default () => <Ticket />;',
      'app/doc.jsx': 'import { Document } from "@react-pdf/renderer"; export default () => <Document />;',
      'app/node_modules/@react-pdf/renderer/package.json': pkg('@react-pdf/renderer', { browser: './browser.js' }),
      'app/node_modules/@react-pdf/renderer/index.js': 'throw Error("server renderer");',
      'app/node_modules/@react-pdf/renderer/browser.js': `
        export const PDFViewer = () => "original-viewer", Document = () => "document-only";
        export const BlobProvider = ({children}) => children({});
        export default { PDFViewer };
      `,
    });
    const { buildWebIslands, readPack } = await import('../web-islands.ts');
    for (const platform of ['ios', 'android'] as const) {
      for (const key of ['pdf', 'doc']) {
        const outDir = path.join(dir, platform), web = path.join(outDir, 'web');
        await buildWebIslands({ projectDir: dir, outDir, mode, platform, css: '',
          modules: [{ key, file: path.join(dir, 'app', key + '.jsx'), reason: 'auto', why: 'test' }] });
        const source = mode === 'dev' ? fs.readFileSync(path.join(web, 'islands.js'), 'utf8')
          : Buffer.concat([...readPack(web).values()]).toString();
        const used = key === 'pdf' && platform === 'android';
        assert.equal(source.includes('Zoom in'), used);
        if (!used) assert.ok(source.includes(key === 'pdf' ? 'original-viewer' : 'document-only'));
        for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs', 'pdf.LICENSE.txt']) {
          const asset = path.join(web, 'assets', name);
          assert.equal(fs.existsSync(asset), used);
          if (used) assert.ok(fs.statSync(asset).size > 1000);
        }
      }
    }
  });

  test(`${mode}: reject only Firebase Auth's GAPI iframe loader on iOS`, async () => {
    const dir = tempProject({
      'app/auth.jsx': 'export { login as default } from "@firebase/auth";',
      'app/node_modules/@firebase/auth/index.js': [
        'function _createError(code) { return new Error(code); }',
        'const _loadJS = url => window.load(url), _gapiScriptUrl = () => "https://apis.google.com/js/api.js";',
        'export function login(cbName) {',
        '  _loadJS("https://www.google.com/recaptcha/api.js");',
        '  return _loadJS(`${_gapiScriptUrl()}?onload=${cbName}`).catch(window.report);',
        '}',
      ].join('\n'),
    });
    const { buildWebIslands, readPack } = await import('../web-islands.ts');
    for (const platform of ['ios', 'android'] as const) {
      const outDir = path.join(dir, platform), web = path.join(outDir, 'web');
      await buildWebIslands({ projectDir: dir, outDir, mode, platform, css: '',
        modules: [{ key: 'auth', file: path.join(dir, 'app/auth.jsx'), reason: 'auto', why: 'test' }] });
      const source = mode === 'dev' ? fs.readFileSync(path.join(web, 'islands.js'), 'utf8')
        : Buffer.concat([...readPack(web).values()]).toString();
      assert.equal(source.includes('operation-not-supported-in-this-environment'), platform === 'ios');
      assert.equal(source.includes('apis.google.com/js/api.js'), platform === 'android');
      assert.ok(source.includes('www.google.com/recaptcha/api.js'));
      assert.ok(source.includes('window.report'));
    }
  });
}

for (const mode of ['dev', 'release'] as const) {
  test(`${mode}: only unguarded DataTransfer constructors need a browser`, async () => {
    const button = (body: string) => `"use client"; export default function Drop() { return <button onClick={() => { ${body} }}>Drop</button>; }`;
    const dir = tempProject({
      'app/drop.jsx': button('send(new DataTransfer());'),
      'app/global.jsx': button('send(new globalThis.DataTransfer());'),
      'app/window.jsx': button('send(new window.DataTransfer());'),
      'app/self.jsx': button('send(new self["DataTransfer"]());'),
      'app/mixed.jsx': button('if (typeof DataTransfer !== "undefined") send(new DataTransfer()); send(new DataTransfer());'),
      'app/pick.jsx': '"use client"; export default function Pick() { return <input type="file" onClick={() => typeof DataTransfer !== "undefined" && send(new DataTransfer())} />; }',
      'app/guard.jsx': button('if (!window.DataTransfer) return; send(new window.DataTransfer());'),
      'app/present.jsx': button('if ("DataTransfer" in self) send(new self.DataTransfer());'),
      'app/local.jsx': button('const window = getLocal(); send(new window.DataTransfer());'),
    });
    const r = await buildIslands({ projectDir: dir, outFile: path.join(dir, 'out/islands.js'), mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map(m => m.key).sort(), ['drop', 'global', 'mixed', 'self', 'window'].map(k => `[project]/app/${k}.jsx`));
  });

  async function mount(files: Record<string, string>) {
    const dir = tempProject({ ...files, 'scenario.js': 'globalThis.__scenario = [{ name: "mount", run() { __nnMountIsland(-1, "[project]/app/page.jsx", "default", "{}", 1); } }];' });
    const outFile = path.join(dir, 'out/islands.js');
    const r = await buildIslands({ projectDir: dir, outFile, mode });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, []);
    return runScenario(outFile, path.join(dir, 'scenario.js')).output;
  }

  test(`${mode}: pointer detection respects shadowed flags and window`, async () => {
    const output = await mount({ 'app/page.jsx': `"use client";
      const browser = typeof window !== 'undefined' && window.document && window.document.createElement;
      function real() { return browser && 'onpointerdown' in window; }
      function local(browser) { return browser && 'onpointerdown' in window; }
      function other(window) { return browser && 'onpointerdown' in window; }
      export default function Page() { console.warn("POINTER " + [real(), local(false), !!other({PointerEvent: 1})]); return null; }` });
    assert.match(output, /POINTER true,false,false/, output);
  });

  test(`${mode}: pointer probe source in a string remains literal`, async () => {
    const output = await mount({ 'app/page.jsx': `"use client";
      const browser = typeof document !== "undefined";
      export default function Page() { console.warn("return browser && 'onpointerdown' in window;"); return null; }` });
    assert.match(output, /return browser && 'onpointerdown' in window;/, output);
  });

  test(`${mode}: FileSaver require is callable and matches default and named imports`, async () => {
    const output = await mount({
      'app/node_modules/file-saver/package.json': pkg('file-saver', { main: 'dist/FileSaver.min.js', type: 'commonjs' }),
      'app/node_modules/file-saver/dist/FileSaver.min.js': 'throw Error("unshimmed");',
      'app/page.jsx': `"use client";
        import saveAs, { saveAs as named } from "file-saver";
        const save = require("file-saver");
        export default function Page() {
          save(new Blob(["ticket"]), "ticket.txt");
          console.warn("SAVED " + (save === saveAs && save === named && save === save.saveAs));
          return null;
        }`,
    });
    assert.match(output, /SAVED true/, output);
  });
}

async function hotkeyFixture() {
  const { androidHotkeys } = await import('../web-islands.ts');
  const source = `function useHotkeys(callback, memoisedOptions, keys = 'k') {
    const _keys = keys;
    let triggered = false;
    const listener = (event, up) => {
      if (up && triggered) return;
      callback(event);
      if (!up) triggered = true;
    };
    const handleKeyDown = (event) => {
      if (event.code && memoisedOptions?.keydown !== false && !memoisedOptions?.keyup) listener(event);
    };
    const handleKeyUp = (event) => {
      triggered = false;
      if (memoisedOptions?.keyup) listener(event, true);
    };
    return [handleKeyDown, handleKeyUp];
  }`;
  const run = new Function(androidHotkeys(source) + ';return useHotkeys')();
  const field = {}, ime = { target: field, isTrusted: true, keyCode: 229, code: '', key: 'Unidentified', timeStamp: 3 };
  const k = { ...ime, code: 'KeyK', key: 'k', keyCode: 75, timeStamp: 6 };
  const a = { ...k, code: 'KeyA', key: 'a', keyCode: 65 };
  return { run, ime, k, a, androidHotkeys };
}

test('Android hotkeys recover the physical release after a 229 pair, never typed text', async () => {
  const { run, ime, k, androidHotkeys } = await hotkeyFixture();
  const calls: unknown[] = [];
  const [down, up] = run((e: unknown) => calls.push(e));
  down(ime); up(ime);
  assert.deepEqual(calls, [], 'Gboard alone');
  up(k); up(k);
  assert.deepEqual(calls, [k], 'real coded keyup, once');
  down(k); up(k);
  assert.deepEqual(calls, [k, k], 'normal keydown is not repeated');
  for (const change of [{ isComposing: true }, { target: {} }, { code: '' }, { isTrusted: false }, { timeStamp: 5000 }]) {
    down(ime); up(ime); up({ ...k, ...change });
  }
  down({ ...ime, isComposing: true }); up(ime); up(k);
  assert.equal(calls.length, 2);
  for (const options of [{ keyup: true }, { keydown: false }, { keydown: true }]) {
    const seen: unknown[] = [];
    const [press, release] = run((e: unknown) => seen.push(e), options);
    press(ime); release(k);
    assert.deepEqual(seen, options.keyup ? [k] : []);
  }
  for (const keys of ['*', 'a>k']) {
    const [press, release] = run(() => assert.fail(keys), undefined, keys);
    press(ime); release(k);
  }
  assert.equal(androidHotkeys('const handleKeyDown = (event) => {};'), 'const handleKeyDown = (event) => {};');
});

test('Android hotkeys never recover a coded Ctrl+K as plain K while A is down', async () => {
  const { run, ime, k, a } = await hotkeyFixture();
  const ctrl = { ...ime, code: 'ControlLeft', key: 'Control', keyCode: 17 };
  const calls: string[] = [];
  const [down, up] = run((e: typeof k & { ctrlKey?: boolean }) => {
    if (e.key !== 'Control') calls.push((e.ctrlKey ? 'ctrl+' : '') + e.key);
  }, undefined, 'ctrl+k,k,a');
  down({ ...ctrl, ctrlKey: true }); down({ ...k, ctrlKey: true });
  up(ctrl);
  down(ime); up(ime); // A's 229 pair
  up(k); up(a);
  assert.deepEqual(calls, ['ctrl+k', 'a']);
});

test('Android hotkeys recover both overlapping 229 presses in reverse release order', async () => {
  const { run, ime, k, a } = await hotkeyFixture();
  const calls: string[] = [];
  const [down, up] = run((e: typeof k) => calls.push(e.key), undefined, 'k,a');
  down(ime); up(ime); // K
  down(ime); up(ime); // A
  up(a); up(k); up(k);
  assert.deepEqual(calls, ['a', 'k']);
});

test('Android hotkeys recover an earlier 229 press while a coded key is held', async () => {
  const { run, ime, k, a } = await hotkeyFixture();
  const calls: string[] = [];
  const [down, up] = run((e: typeof k) => calls.push(e.key), undefined, 'k,a');
  down(ime); up(ime); // K
  down(a); up(k); up(a);
  assert.deepEqual(calls, ['a', 'k']);
});

test('Android hotkeys expire individual 229 presses and keep coded releases separate', async () => {
  const { run, ime, k, a } = await hotkeyFixture();
  const calls: string[] = [];
  const [down, up] = run((e: typeof k) => calls.push(e.key), undefined, 'k,a');
  a.timeStamp = 1050;
  down(ime); up(ime);
  down({ ...ime, timeStamp: 950 }); up({ ...ime, timeStamp: 951 });
  down(a); up(a);
  up({ ...k, timeStamp: 1100 }); up({ ...a, timeStamp: 1101 });
  assert.deepEqual(calls, ['a', 'k']);
});

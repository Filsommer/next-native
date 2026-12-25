// sec-island-bridge (external security review, JS runtime findings):
// what a link, a location change, a form, a next/script src, structuredClone, a multipart body and an island's CSS can
// reach. Each runtime file is loaded as the other runtime tests do (its source with stub imports, or the ES module
// itself with stub natives); Node's own structuredClone / undici's FormData serialization and headless Chrome are the
// oracles where a browser decides.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { blockJavascriptURL } from '../../runtime/shims/next-navigation.js';

const RUNTIME = new URL('../../runtime/', import.meta.url);
const read = (file: string) => fs.readFileSync(new URL(file, RUNTIME), 'utf8');
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A runtime file's source as a function of its imports (stubs by name), returning its default export. */
function loadSource(file: string, deps: Record<string, unknown>) {
  const source = read(file);
  const name = /^export default function (\w+)/m.exec(source)![1];
  const body = source
    .replace(/^import [\s\S]*? from .*$/gm, '')
    .replace(/^export (default )?(function|const|class) /gm, '$2 ') + `\nreturn ${name};`;
  return new Function(...Object.keys(deps), body)(...Object.values(deps));
}

/** Calls `f` with console.error captured. */
function quietly<T>(f: () => T): { result?: T; errors: string[]; threw?: Error } {
  const errors: string[] = [], error = console.error;
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')); };
  try { return { result: f(), errors }; } catch (e) { return { errors, threw: e as Error }; } finally { console.error = error; }
}

// ---- 1. shims/next-link.js (native islands) ---------------------------------------------------------------------

function nativeLink() {
  const calls: unknown[][] = [];
  const router = {
    // the real router's guard (shims/next-navigation.js navigate): a javascript: URL throws there
    push: (href: string) => { blockJavascriptURL(href); calls.push(['push', href]); },
    replace: (href: string) => { blockJavascriptURL(href); calls.push(['replace', href]); },
  };
  const el = (type: unknown, props: Record<string, unknown>, ...children: unknown[]) => ({ type, props: { ...props, children } });
  const Link = loadSource('shims/next-link.js', {
    Children: { only: (c: unknown) => c }, cloneElement: (c: Any, p: Any) => ({ ...c, props: { ...c.props, ...p } }),
    createContext: () => ({ Provider: 'Provider' }), createElement: el, startTransition: (f: () => void) => f(),
    useContext: () => null, useOptimistic: (v: unknown) => [v, () => {}], useSyncExternalStore: () => false,
    MountContext: {}, withBasePath: (s: string) => s, nativeNavigation: () => 1, useRouter: () => router, blockJavascriptURL,
  });
  (globalThis as Any).__nn = { openURL: (u: string) => calls.push(['openURL', u]) };
  (globalThis as Any).location = { origin: 'https://app.example', href: 'https://app.example/' };
  const click = (props: Record<string, unknown>) => {
    const a = Link(props).props.children[0];
    let prevented = false;
    const out = quietly(() => a.props.onClick({ isDefaultPrevented: () => false, preventDefault: () => { prevented = true; } }));
    return { ...out, calls, prevented };
  };
  return click;
}

test('1. native next/link: a javascript: href throws as Next\'s router does, a data:/file:/vbscript: one is never handed to the OS', () => {
  for (const href of ['javascript:alert(1)', ' JaVa\tscript:alert(1)', '\u0001javascript:alert(1)']) {
    for (const target of [undefined, '_blank']) {
      const r = nativeLink()({ href, target, children: 'x' });
      assert.match(String(r.threw?.message), /Next\.js has blocked a javascript: URL as a security precaution\./, `${JSON.stringify(href)} target=${target}`);
      assert.deepEqual(r.calls, [], `${JSON.stringify(href)} target=${target}: no navigation, no openURL`);
    }
  }
  for (const href of ['data:text/html,<script>alert(1)</script>', 'file:///etc/hosts', 'vbscript:msgbox(1)', ' DA\nTA:text/html,x']) {
    const r = nativeLink()({ href, children: 'x' });
    assert.deepEqual(r.calls, [], `${JSON.stringify(href)}: not opened`);
    assert.equal(r.errors.length, 1, `${JSON.stringify(href)}: logged`);
  }
  // unchanged: another origin or a scheme such as mailto: leaves the app, the app's own URL navigates in-app
  assert.deepEqual(nativeLink()({ href: 'mailto:a@b.c', children: 'x' }).calls, [['openURL', 'mailto:a@b.c']]);
  assert.deepEqual(nativeLink()({ href: 'https://other.example/x', children: 'x' }).calls, [['openURL', 'https://other.example/x']]);
  assert.deepEqual(nativeLink()({ href: '/about', target: '_blank', children: 'x' }).calls, [['openURL', '/about']]);
  assert.deepEqual(nativeLink()({ href: 'https://app.example/a', children: 'x' }).calls, [['push', 'https://app.example/a']]);
  assert.deepEqual(nativeLink()({ href: '/about', children: 'x' }).calls, [['push', '/about']]);
});

// ---- 2. web/location.js -----------------------------------------------------------------------------------------

test('2. location.assign / replace / href: javascript:, data:, vbscript: and file: neither navigate nor reach openURL', async () => {
  const calls: unknown[][] = [];
  (globalThis as Any).__nnWeb = { origin: () => 'http://localhost:3000', navigate: (...a: unknown[]) => calls.push(['navigate', ...a]), sameDocument: () => {}, historyLength: () => 1 };
  (globalThis as Any).__nn = { openURL: (u: string) => calls.push(['openURL', u]) };
  const { location } = await import('../../runtime/web/location.js');
  const go = (how: string, url: string) => { calls.length = 0; const r = quietly(() => (how === 'href' ? (location.href = url) : (location as Any)[how](url))); return { ...r, calls: [...calls] }; };
  for (const url of ['javascript:alert(1)', ' JaVa\tscript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'file:///etc/passwd']) {
    for (const how of ['assign', 'replace', 'href']) {
      const r = go(how, url);
      assert.deepEqual(r.calls, [], `${how} ${JSON.stringify(url)}: no native call`);
      assert.equal(r.threw, undefined, 'no exception (a browser does not throw either)');
      assert.equal(r.errors.length, 1, 'logged');
    }
  }
  assert.deepEqual(go('assign', 'mailto:a@b.c').calls, [['openURL', 'mailto:a@b.c']]);
  assert.deepEqual(go('assign', 'https://example.com/').calls, [['openURL', 'https://example.com/']]);
  assert.deepEqual(go('assign', '/about').calls, [['navigate', '/about', false]]);
});

// ---- 3. shims/next-form.js --------------------------------------------------------------------------------------

test('3. next/form: a javascript: formAction never navigates (the unanchored check is Next\'s own; misses reach the router\'s block)', () => {
  const calls: unknown[][] = [];
  const router = { push: (h: string) => { blockJavascriptURL(h); calls.push(['push', h]); }, replace: (h: string) => { blockJavascriptURL(h); calls.push(['replace', h]); } };
  class FormData { constructor() {} *[Symbol.iterator]() { yield ['q', 'x']; } }
  (globalThis as Any).location = { href: 'https://app.example/', origin: 'https://app.example' };
  const Form = loadSource('shims/next-form.js', {
    createElement: (type: string, props: Any) => ({ type, props }), runtime: {}, withBasePath: (s: string) => s,
    withoutBasePath: (s: string) => s, useRouter: () => router, FormData,
  });
  const submit = (formAction: string) => {
    calls.length = 0;
    let prevented = false;
    const form = Form({ action: '/search' });
    const r = quietly(() => form.props.onSubmit({ nativeEvent: { submitter: { props: { formAction } } }, currentTarget: {}, preventDefault: () => { prevented = true; } }));
    return { ...r, prevented, calls: [...calls] };
  };
  // the URL parser strips a tab inside the scheme: Next's regex misses it, the router's isJavaScriptURLString does not
  const tab = submit('JaVa\tscript:alert(1)');
  assert.deepEqual(tab.calls, []);
  assert.match(String(tab.threw?.message), /Next\.js has blocked a javascript: URL/);
  // matched anywhere (Next's form-shared.js hasReactClientActionAttributes: /\s*javascript:/i): left to the default
  for (const a of ['\u0001javascript:alert(1)', '  javascript:alert(1)', 'x-javascript:foo']) {
    const r = submit(a);
    assert.deepEqual([r.calls, r.prevented, r.threw], [[], false, undefined], JSON.stringify(a));
  }
  assert.deepEqual(submit('/other').calls, [['push', '/other?q=x']], 'a plain formAction still navigates');
});

// ---- 4. webview/next-link.js (web islands) ----------------------------------------------------------------------

function webLink(pageHref: string) {
  const calls: unknown[][] = [];
  const router = { push: (...a: unknown[]) => calls.push(['push', ...a]), replace: (...a: unknown[]) => calls.push(['replace', ...a]), prefetch: (...a: unknown[]) => calls.push(['prefetch', ...a]) };
  (globalThis as Any).IntersectionObserver = undefined; // (prefetch at once)
  const u = new URL(pageHref);
  // the page's own location: WebKit names nn-web://app's origin as URL does ("null"), Android's page is https
  const page = { href: pageHref, origin: u.origin, protocol: u.protocol, host: u.host };
  const Link = loadSource('webview/next-link.js', { createElement: (tag: string, props: Any) => ({ tag, props }), useRouter: () => router, location: page });
  return (props: Record<string, unknown>) => {
    calls.length = 0;
    const a = Link(props);
    a.props.ref({ tag: 'a' });
    let prevented = false;
    a.props.onClick({ defaultPrevented: false, button: 0, preventDefault: () => { prevented = true; } });
    return { calls: [...calls], prevented };
  };
}

test('4. web island next/link: mailto:, tel:, javascript: and data: are not the app\'s own (nn-web://app\'s opaque origin)', () => {
  for (const page of ['nn-web://app/__nn/web/index.html', 'https://appassets.androidplatform.net/__nn/web/index.html']) {
    const click = webLink(page);
    for (const href of ['mailto:a@b.c', 'tel:+15555550100', 'sms:1', 'https://other.example/x']) {
      assert.deepEqual(click({ href }), { calls: [], prevented: false }, `${page}: ${href} stays the browser's (the shell's policy)`);
    }
    for (const href of ['javascript:alert(1)', ' JaVa\tscript:alert(1)', 'data:text/html,x']) {
      assert.deepEqual(click({ href }), { calls: [], prevented: true }, `${page}: ${JSON.stringify(href)} blocked`);
    }
    assert.deepEqual(click({ href: '/studio' }), { calls: [['prefetch', '/studio', { kind: 'auto', $nnLink: true }], ['push', '/studio', { scroll: true, transitionTypes: undefined }]], prevented: true }, `${page}: an app path`);
  }
});

// ---- 5. shims/next-script.js ------------------------------------------------------------------------------------

test('5. next/script src: runs with the native bridge, so no file: script and no http: one from an https app (mixed content)', async () => {
  const { fetchScript, evaluate } = await import('../../runtime/shims/next-script.js');
  const fetched: string[] = [];
  const g = globalThis as Any;
  const saved = { fetch: g.fetch, location: g.location };
  g.fetch = (u: string) => { fetched.push(String(u)); return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new TextEncoder().encode('globalThis.__ran = typeof __nn').buffer) }); };
  try {
    // what a script reaches: the islands' global object, native bridge included (as Next's Script gives a page's)
    g.__nnDocument = { currentScript: null };
    g.__nn = { openURL() {} };
    evaluate(await fetchScript('https://cdn.other.example/x.js'), null, 'probe');
    assert.equal(g.__ran, 'object', 'a third-party src runs in the islands\' global scope (by design: analytics)');

    g.location = { href: 'https://app.example/', protocol: 'https:' };
    fetched.length = 0;
    for (const src of ['http://cdn.example/x.js', 'file:///var/mobile/x.js', 'FILE:///x.js']) {
      await assert.rejects(fetchScript(src), /blocked/, src);
    }
    assert.deepEqual(fetched, [], 'nothing fetched');
    for (const src of ['https://cdn.example/x.js', '/js/x.js', 'data:text/javascript,1']) await fetchScript(src);
    assert.deepEqual(fetched, ['https://cdn.example/x.js', '/js/x.js', 'data:text/javascript,1']);
    g.location = { href: 'http://localhost:3000/', protocol: 'http:' };
    await fetchScript('http://cdn.example/dev.js');
    assert.equal(fetched.at(-1), 'http://cdn.example/dev.js', 'an http app (dev server) still loads an http src');
  } finally {
    Object.assign(g, saved);
  }
});

// ---- 6. web/clone.js --------------------------------------------------------------------------------------------

test('6. structuredClone: an own "__proto__" key stays an own property, as V8\'s structuredClone keeps it', async () => {
  const { structuredClone: mine } = await import('../../runtime/web/clone.js');
  const array: Any = [1];
  Object.defineProperty(array, '__proto__', { value: { polluted: 1 }, enumerable: true, writable: true, configurable: true });
  for (const value of [JSON.parse('{"__proto__": {"polluted": 1}, "a": 2}'), array, new Map([['k', JSON.parse('{"__proto__": {"polluted": 1}}')]])]) {
    const shape = (c: Any) => {
      const o = c instanceof Map ? c.get('k') : c;
      return { own: Object.hasOwn(o, '__proto__'), proto: Object.getPrototypeOf(o) === (Array.isArray(o) ? Array.prototype : Object.prototype), polluted: o.polluted, keys: Object.keys(o) };
    };
    assert.deepEqual(shape(mine(value)), shape(structuredClone(value)));
  }
});

// ---- 7. web/fetch.js multipart ----------------------------------------------------------------------------------

test('7. multipart/form-data: CR/LF in a name, filename or type injects no header or part (undici as the oracle)', async () => {
  const g = globalThis as Any;
  const node = { FormData: g.FormData, File: g.File, Blob: g.Blob, Response: g.Response };
  const nodeBody = await (async () => {
    const fd = new node.FormData();
    fd.append('na"me\r\nX-Evil: 1', 'v');
    fd.append('f', new node.File(['hi'], 'a"b\r\nX-Inj: 1.txt', { type: 'text/plain\r\nX-Injected: yes' }));
    return new node.Response(fd).text();
  })();
  try {
    g.__nnWeb = { utf8Encode: (s: string) => new TextEncoder().encode(s), utf8Decode: (b: Uint8Array) => new TextDecoder().decode(b) };
    const blob = await import('../../runtime/web/blob.js');
    g.Blob = blob.Blob;
    delete g.File;
    delete g.FormData;
    await import('../../runtime/web/form-data.js?multipart' as string); // (a fresh instance: it defines FormData / File on a global without them)
    const { Response } = await import('../../runtime/web/fetch.js');
    const fd = new g.FormData();
    fd.append('na"me\r\nX-Evil: 1', 'v');
    fd.append('f', new g.File(['hi'], 'a"b\r\nX-Inj: 1.txt', { type: 'text/plain\r\nX-Injected: yes' }));
    const late = new g.File(['yo'], 'g.txt', { type: 'text/plain' });
    late.type = 'text/plain\r\nX-Assigned: yes'; // (a browser's Blob.type is read-only; web/blob.js's is a data property)
    fd.append('g', late);
    const mine = await new Response(fd).text();
    const parts = (body: string) => body.split(/--+[\w-]+\r\n|--+[\w-]+--\r?\n?/).filter(Boolean);
    assert.deepEqual(parts(mine).slice(0, 2), parts(nodeBody), 'names and filenames escaped as undici / Chrome do');
    assert.ok(!/^X-/m.test(mine), `no injected header line:\n${mine}`);
    assert.match(parts(mine)[2], /^Content-Disposition: form-data; name="g"; filename="g.txt"\r\nContent-Type: application\/octet-stream\r\n\r\nyo\r\n$/);
  } finally {
    Object.assign(g, node);
  }
});

// ---- 8. webview/island.js CSS -----------------------------------------------------------------------------------

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('8. web island: an ancestor\'s custom property cannot break out of the #nn-island reset rule (headless Chrome)', { skip: !fs.existsSync(CHROME) && 'no Chrome' }, () => {
  const src = read('webview/island.js');
  const ancestors = src.slice(src.indexOf('function ancestors('), src.indexOf('\nfunction Committed'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sec-css-'));
  try {
    // a property name with escapes: `--a:0}body{display:none}#z{--b` once unescaped (getComputedStyle's names are);
    // and legitimate values the reset has to carry over verbatim
    const page = `<!doctype html><html><head><style>body{--y:url("a;}b") var(--z, calc(1px + 2px)) "q\\"}"}</style></head><body><script>${ancestors}
const c = document.createElement("div"); c.id = "nn-island";
ancestors(c, [{ tag: "div", attrs: { style: ${JSON.stringify('--a\\:0\\}body\\{display\\:none\\}\\#z\\{--b: red; --x: blue; --y: green')} } }]);
const own = getComputedStyle(c), base = getComputedStyle(document.body);
document.body.dataset.out = JSON.stringify({ display: base.display, x: own.getPropertyValue("--x"), y: own.getPropertyValue("--y"), baseY: base.getPropertyValue("--y"),
  evil: own.getPropertyValue("--a:0}body{display:none}#z{--b"), rules: document.styleSheets.length });
</script></body></html>`;
    fs.writeFileSync(path.join(dir, 'page.html'), page);
    // (Chrome's exit status is not the page's: it can exit non-zero after dumping the DOM, under load)
    const r = spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${path.join(dir, 'profile')}`,
      '--dump-dom', 'file://' + path.join(dir, 'page.html')], { encoding: 'utf8', timeout: 120_000 });
    const got = /data-out="([^"]*)"/.exec(r.stdout ?? '');
    assert.ok(got, `Chrome dumped no result (status ${r.status}, ${r.error ?? ''}):\n${String(r.stderr).slice(-2000)}`);
    const out = JSON.parse(got[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.equal(out.display, 'block', 'the page\'s body is not restyled from the island\'s ancestors');
    assert.deepEqual([out.x, out.evil, out.y], ['', '', out.baseY], 'every custom property the ancestors set is reset to the body\'s (none: initial)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('8b. web island: `html:has(…)` rules match through the page\'s mirrors of the app\'s elements, inert (headless Chrome)', { skip: !fs.existsSync(CHROME) && 'no Chrome' }, () => {
  // racketshop-followups: `html:has([data-launch-sequence]) [data-site-nav] .text-cork-black { color: #fff }` left the
  // menu island's burger dark on the home page's dark bar: the island page's <html> holds no launch hero
  const src = read('webview/island.js');
  const rootHas = src.slice(src.indexOf('let mirrors = null;'), src.indexOf('\n// The island\'s ancestors'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-sec-roothas-'));
  try {
    const page = `<!doctype html><html><head><style>html:has([data-launch-sequence]) [data-site-nav] .b{color:rgb(255,255,255)}</style></head>
<body><nav data-site-nav><span class="b" id="b">menu</span></nav><script>${rootHas}
const color = () => getComputedStyle(document.getElementById("b")).color, out = { before: color() };
rootHas([{ tag: "section", attrs: { "data-launch-sequence": "", class: "hero" } }]);
out.with = color();
rootHas([{ tag: "img", attrs: { src: "http://127.0.0.1:9/x.png", onerror: "document.title='ran'", "data-launch-sequence": "" } }]);
const img = document.querySelector("nn-root-has img");
out.inert = [img.getAttribute("src"), img.getAttribute("onerror"), img.hasAttribute("data-launch-sequence")];
rootHas([]);
out.after = color();
out.inBody = document.body.querySelectorAll("[data-launch-sequence]").length;
document.body.dataset.out = JSON.stringify(out);
</script></body></html>`;
    fs.writeFileSync(path.join(dir, 'page.html'), page);
    const r = spawnSync(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${path.join(dir, 'profile')}`,
      '--dump-dom', 'file://' + path.join(dir, 'page.html')], { encoding: 'utf8', timeout: 120_000 });
    const got = /data-out="([^"]*)"/.exec(r.stdout ?? '');
    assert.ok(got, `Chrome dumped no result (status ${r.status}, ${r.error ?? ''}):\n${String(r.stderr).slice(-2000)}`);
    const out = JSON.parse(got[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    assert.deepEqual([out.before, out.with, out.after], ['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'rgb(0, 0, 0)'], 'the rule matches while the app\'s document has the element');
    assert.deepEqual(out.inert, [null, null, true], 'a mirror loads and runs nothing');
    assert.equal(out.inBody, 0, 'the mirrors are outside the body');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 9. native → island page calls: bound to the island page's document (the skeptic's /race) --------------------

/** island.js's `bridge()` (page ↔ native) in a fake window: its source, cut out of the module. */
function islandBridge(win: Any) {
  const source = read('webview/island.js');
  const start = source.indexOf('function bridge() {');
  const end = source.indexOf('\n}\n', start) + 3;
  return new Function('window', 'addEventListener', source.slice(start, end) + '\nreturn bridge();')(win, win.addEventListener);
}

test('9. native → page calls go over a channel of the island page\'s document, never a script evaluated in the web view', async () => {
  // native sources: no call into an island page evaluates a script (it would run in whatever document the web view
  // shows by then: a form's answer that committed meanwhile got SecureStore replies on MAIN), but into a page of content
  // from before the channel (a `legacy page`: its ready has no `calls`); agents' DEBUG reads aside
  const source = (f: string) => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/^\s*(\/\/|\*|\/\*\*).*$/gm, '');
  const evaluating = (code: string, re: RegExp) => code.split('\n').filter((l) => re.test(l) && !l.includes('// legacy page'));
  const call = /static func call\([\s\S]*?\n {4}\}/.exec(source('ios/Runtime/WebIslands/NNWebKit.swift'))![0];
  assert.doesNotMatch(call, /evaluate/, 'iOS NNWebKit.call evaluates a script');
  const send = /func send\([\s\S]*?\n {4}\}/.exec(source('ios/Runtime/WebIslands/NNWebIslands.swift'))?.[0] ?? '';
  assert.deepEqual(evaluating(send, /evaluate/), [], 'iOS NNWebIslands.send evaluates a script');
  assert.match(send, /outbox/, 'iOS NNWebIslands.send does not queue for the page\'s pull');
  for (const f of ['NNWebIslands.kt', 'NNWebIslandView.kt']) {
    const kt = source(`android/runtime/kotlin/dev/nextnative/web/${f}`);
    assert.deepEqual(evaluating(kt, /evaluateJavascript\(/), [], `Android ${f} evaluates a script in an island page`);
  }

  // Android: the calls come on the port the shell posted to this document
  const listeners: Any[] = [];
  const android: Any = { addEventListener: (t: string, f: Any) => t === 'message' && listeners.push(f) };
  const post = islandBridge(android);
  assert.equal(typeof post.listen, 'function', 'the page takes no calls from a channel of its own');
  const sent: string[] = [];
  const port: Any = { postMessage: (m: string) => sent.push(m) };
  const got: unknown[] = [];
  post({ type: 'ready' }); // waits for the port
  listeners.forEach((f) => f({ data: 'nn', source: null, ports: [port] }));
  assert.deepEqual(sent.map((m) => JSON.parse(m).type), ['ready']);
  port.onmessage({ data: JSON.stringify(['__nnWebIsland.reply', [7, true, '"v"']]) }); // before listen: kept
  post.listen((c: unknown) => got.push(c));
  port.onmessage({ data: JSON.stringify(['__nnWebIsland.cookies', ['a=1', 0], 3]) });
  assert.deepEqual(got, [['__nnWebIsland.reply', [7, true, '"v"']], ['__nnWebIsland.cookies', ['a=1', 0], 3]]);

  // iOS: one pull at a time, answered with the calls (JSON); null ends the pulls (the document is being replaced)
  const pulls: Any[] = [];
  const nn: unknown[] = [];
  const ios: Any = {
    addEventListener: () => {},
    webkit: { messageHandlers: {
      nn: { postMessage: (m: unknown) => nn.push(m) },
      nnPull: { postMessage: (m: Any) => { assert.equal(m.type, 'pull'); return new Promise((resolve) => pulls.push(resolve)); } },
    } },
  };
  const iosPost = islandBridge(ios);
  const iosGot: unknown[] = [];
  iosPost({ type: 'ready' });
  assert.deepEqual(nn, [{ type: 'ready' }]);
  iosPost.listen((c: unknown) => iosGot.push(c));
  assert.equal(pulls.length, 1);
  pulls[0](JSON.stringify([['__nnWebIsland.update', ['{}']], ['__nnWebIsland.reply', [1, true, '1']]]));
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(iosGot, [['__nnWebIsland.update', ['{}']], ['__nnWebIsland.reply', [1, true, '1']]]);
  assert.equal(pulls.length, 2, 'the next pull goes once the calls came');
  pulls[1](null);
  await new Promise((r) => setTimeout(r));
  assert.equal(pulls.length, 2, 'null: no more pulls');
});

// ---- contrarian-review-merge sec: track 6's runtime JS fixes ---------

test('structuredClone of an Error: a cause that is the error itself stays a cycle; a name that is an Object.prototype key clones as Error (V8 as the oracle)', async () => {
  const { structuredClone: mine } = await import('../../runtime/web/clone.js');
  const loop: Any = new Error('loop');
  loop.cause = loop;
  const c = mine(loop); // MAIN: RangeError (Maximum call stack size exceeded)
  // Node 20's structuredClone cannot deserialize a cyclic Error. Check the
  // identity of both ends of the cloned cycle directly on every host.
  assert.notEqual(c, loop);
  assert.equal(c.cause, c);
  assert.equal(c.message, 'loop');
  for (const name of ['toString', 'constructor', 'hasOwnProperty', 'RangeError']) {
    const e = new Error('m');
    e.name = name;
    // MAIN: toString / hasOwnProperty threw "Ctor is not a constructor", constructor gave a String object
    const shape = (x: Any) => [Object.prototype.toString.call(x), x instanceof Error, x.name, x.message];
    assert.deepEqual(shape(mine(e)), shape(structuredClone(e)), name);
  }
});

// The attestation object comes from the platform authenticator (iOS ASAuthorization; Android's Credential Manager, which
// may be a third-party password manager): a CBOR array header of 2^32 - 1 items with nothing after it made MAIN's parser
// read past the end as zeros until the engine's array limit (node: 1.1-1.5 GB, 15-33 s, then caught). Run in a 64 MB heap:
// MAIN dies there, the bounds checks refuse it at once. A real Ed25519 registration still gives its key.
test('getPublicKey over a truncated CBOR array of 2^32 - 1 items stays in a 64 MB heap; a real attestation still parses', () => {
  const script = `
    const g = globalThis;
    g.location = { hostname: 'pk.example' };
    let att;
    g.__nnWeb = { webauthn: (kind, json, id) => { if (kind === 'create') queueMicrotask(() => g.__nnWebResolve(id, null,
      JSON.stringify({ id: 'Bw', rawId: 'Bw', response: { clientDataJSON: 'e30', attestationObject: att } }))); return true; } };
    const m = await import(${JSON.stringify(new URL('web/credentials.js', RUNTIME).href)});
    const key = async (a) => { att = a; const c = await m.credentials().create({ publicKey: { rp: { name: 'x' }, user: { id: new Uint8Array([1]), name: 'a', displayName: 'a' }, challenge: new Uint8Array([1]), pubKeyCredParams: [] } }); const k = c.response.getPublicKey(); return k && Buffer.from(k).toString('hex'); };
    const deep = Buffer.from([...Array(20000).fill(0x81), 0]).toString('base64url');
    console.log(JSON.stringify([await key('mv____8'), await key(deep), await key('o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVhisMjqYDr2pGfcasBrV73go-7lfhH5Hyabbz0ntH-a145FAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQekAQEDJyAGIVggyLx4MkLXbSgFrL1hoyxcC7WAbXDIdU1pWW9XixSkLPE')]));`;
  const r = spawnSync(process.execPath, ['--max-old-space-size=64', '--no-warnings', '--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr.slice(-400));
  assert.deepEqual(JSON.parse(r.stdout), [null, null, '302a300506032b6570032100c8bc783242d76d2805acbd61a32c5c0bb5806d70c8754d69596f578b14a42cf1']);
});

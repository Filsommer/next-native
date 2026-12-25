// Web APIs for islands (src/runtime/web + ios/Runtime/JS/Web) in JavaScriptCore: every API against the real natives
// and a local HTTP server (test/jsc/web-server.mjs), localStorage across two JS contexts, and the demo's /web-apis
// island running SWR, zod, zustand and nanoid.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/web.test.ts
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands } from '../index.ts';
import { runScenario } from './jsc.ts';

const DEMO = fileURLToPath(new URL('../../../../../apps/demo/', import.meta.url));
// Tests over the working repository's demo apps skip where those are absent (the public export: scripts/public-export).
const NO_DEMO = !fs.existsSync(DEMO) && 'apps/demo is not here';
const FIXTURES = fileURLToPath(new URL('../test-fixtures/', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-web-'));
let server: ChildProcess;
let origin: string;

before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL('./jsc/web-server.mjs', import.meta.url))], { stdio: ['ignore', 'pipe', 'inherit'] });
  origin = await new Promise((resolve) => {
    server.stdout!.on('data', (d) => {
      const port = /PORT (\d+)/.exec(String(d))?.[1];
      if (port) resolve(`http://127.0.0.1:${port}`);
    });
  });
});
after(() => {
  server.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Release builds are split: the web APIs evaluate from their own chunks. */
async function bundle(projectDir: string, name: string, mode: 'release' | 'dev' = 'dev') {
  const outFile = path.join(tmp, mode, name);
  const r = await buildIslands({ projectDir, outFile, mode });
  assert.ok(r.ok, r.error);
  return outFile;
}

for (const mode of ['dev', 'release'] as const) {
  test(`web APIs in JavaScriptCore (${mode})`, async () => {
    const s = runScenario(await bundle(FIXTURES, 'fixtures.js', mode), 'web.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, `storage-a-${mode}`) });
    console.log(`web.js ${mode}: ${s.pass} checks; JSC eval ${s.timings.eval} ms`);
    assert.ok(s.ok, s.output);
  });
}

test('MessageChannel, EventSource and WebSocket over the real natives (Chrome 157\'s event logs)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'realtime.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-rt') });
  assert.ok(s.ok, s.output);
});

test('a fetch body quiet for 61.5 s completes over the real natives (no idle timeout, as Chrome 157; fetch-idle-timeout)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'idle-fetch.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-idle'), NN_DRAIN_MS: '72000' });
  assert.ok(s.ok, s.output);
});

test('a fetch body cut mid-stream fails with TypeError "network error" over the real natives (Chrome 157; ai-sdk-chat-video)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'cut-fetch.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-cut'), NN_DRAIN_MS: '10000' });
  assert.ok(s.ok, s.output);
});

test('a fetch body nobody reads stops at 1 MiB buffered natively, and still reads whole (stability-native ios §10)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'fetch-backpressure.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-bp'), NN_DRAIN_MS: '60000' });
  assert.ok(s.ok, s.output);
});

test('a throw in a TransformStream transform errors the pipeThrough reader (Streams §6.4; ai-sdk-chat-video)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'transform-throw.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-ts'), NN_DRAIN_MS: '4000' });
  assert.ok(s.ok, s.output);
});

// edge-datadome-native-fetch: a page script's window.fetch sees what Chrome's one window sends through fetch (client
// components' fetch, the runtime's own route / Server Action requests: NNPageFetch), not XHR
for (const mode of ['dev', 'release'] as const) {
  test(`a page script's window.fetch wraps the runtime's own requests, not XHR (${mode})`, async () => {
    const s = runScenario(await bundle(FIXTURES, 'fixtures.js', mode), 'page-fetch-hook.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, `storage-pf-${mode}`) });
    assert.ok(s.ok, s.output);
  });
}
// Test a script's native fetch wrapper with a local server and a simulated frame message in both bundle modes.
for (const mode of ['dev', 'release'] as const) {
  test(`a script's challenge box in <body> shows natively and its frame's message replays the request (${mode})`, async () => {
    const s = runScenario(await bundle(FIXTURES, 'fixtures.js', mode), 'body-markup.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, `storage-bm-${mode}`) });
    assert.ok(s.ok, s.output);
  });
}
test('the runtime\'s own requests reach the server once whatever a page fetch wrapper does: another URL, a retry, a late call', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'page-fetch-rewrite.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-pfr') });
  assert.ok(s.ok, s.output);
});

test('ResizeObserver, IntersectionObserver and element geometry over native layout', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'observers.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-o') });
  assert.ok(s.ok, s.output);
});

test('the window\'s scroll position: scrollY, the root\'s scrollTop, scrollTo/scrollBy, scroll/scrollend once per frame before rAF', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'window-scroll.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-s') });
  assert.ok(s.ok, s.output);
});

test('window.screen and screen.orientation: type / angle, lock() per page resolved after the turn, AbortError, unlock(), change and orientationchange', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'screen-orientation.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-so') });
  assert.ok(s.ok, s.output);
});

test('navigator.geolocation and navigator.permissions over a fake location service (Chrome 157\'s behaviour)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'geolocation.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-g') });
  assert.ok(s.ok, s.output);
});

test('navigator.contacts (the Contact Picker API) over a fake picker (the spec and Chrome 157 on Android)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'contacts.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-c') });
  assert.ok(s.ok, s.output);
});

test('navigator.wakeLock (the Screen Wake Lock API) over a fake platform lock (the spec\'s steps, Chrome 157\'s messages)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'wake-lock.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-w') });
  assert.ok(s.ok, s.output);
});

test('BarcodeDetector and createImageBitmap over a fake decoder (Chrome 158\'s checks, messages and DetectedBarcode)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'barcode.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-b') });
  assert.ok(s.ok, s.output);
});

test('navigator.credentials (WebAuthn: passkeys) over a fake authenticator with a real software registration / assertion', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'webauthn.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-w') });
  assert.ok(s.ok, s.output);
});

test('getUserMedia({ audio }) + MediaRecorder over a fake recorder (Chrome 158\'s errors and event order; the clip a Blob over the file)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'media-recorder.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-mr') });
  assert.ok(s.ok, s.output);
});

test('Web Audio\'s level-meter subset (AudioContext, MediaStreamAudioSourceNode, AnalyserNode) over a fake capture: Chrome 158\'s analyser values for the same samples', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'web-audio-chrome.js', 'web-audio.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-wa') });
  assert.ok(s.ok, s.output);
});

test('document.head and document.title over the page\'s head (inert natively; Chrome 157\'s answers)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'document-head.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-h') });
  assert.ok(s.ok, s.output);
});

test('native modules\' events (NNModuleEvents.emit) as CustomEvents on window', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'module-events.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-m') });
  assert.ok(s.ok, s.output);
});

test('window events and localStorage across a web island page and native (island-window-events)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'window-events.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-we') });
  assert.ok(s.ok, s.output);
});

test('web-host edges vs Chrome 157: timers outside long, a text/plain stream as it comes, credentials omit, no "=v" cookie (JS-22, JS-1, JS-19, JS-13)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'web-host-edges.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-e') });
  assert.ok(s.ok, s.output);
});

test('localStorage persists across JS contexts', async () => {
  const file = await bundle(FIXTURES, 'fixtures.js');
  const env = { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-b') };
  const runs = [runScenario(file, 'web-storage.js', env), runScenario(file, 'web-storage.js', env)];
  assert.ok(runs.every((r) => r.ok), runs.map((r) => r.output).join('\n'));
  assert.match(runs[0].output, /PASS previous run: none/);
  assert.match(runs[1].output, /PASS previous run: 1 \(é ✓\)/);
});

for (const mode of ['dev', 'release'] as const) {
  test(`the /web-apis demo island (${mode}): SWR + zod, zustand persist + nanoid, matchMedia, rAF, AbortController`, { skip: NO_DEMO }, async () => {
    const s = runScenario(await bundle(DEMO, 'demo.js', mode), 'web-demo.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, `storage-c-${mode}`) });
    assert.ok(s.ok, s.output);
  });
}

test('web island call arguments: UI SDK OTP sends the code and a snapshot of change details', async () => {
  const { callArgs } = await import('../../runtime/webview/args.js');
  const event = new Event('input');
  const details = { reason: 'input-change', source: 'keyboard', event, cancel() {}, get canceled() { return false; } };
  assert.deepEqual(callArgs(['1234', details]), ['1234', {
    reason: 'input-change', source: 'keyboard', canceled: false, event: { type: 'input', target: {} },
  }]);
  assert.throws(() => callArgs(['1234', { cancel() {} }]), TypeError);
  assert.throws(() => callArgs(['1234', { ...details, arbitrary() {} }]), TypeError);
});

test('web island call arguments: events cross as their type and target values, invalid arguments reject the call', async () => {
  const { callArgs } = await import('../../runtime/webview/args.js');
  const win: Record<string, unknown> = {};
  win.window = win;
  const input = { value: '123456', name: 'otp', ownerDocument: { defaultView: win } };
  // input-otp's onBlur(e) through react-hook-form: a React event holds the window (a cycle for JSON)
  const blur = { type: 'blur', target: input, currentTarget: input, view: win, nativeEvent: { type: 'blur' } };
  assert.deepEqual(callArgs([blur, 'x', null]), [{ type: 'blur', target: { value: '123456', name: 'otp' } }, 'x', null]);
  assert.throws(() => callArgs([blur, 'x', () => 1]), /function cannot cross/);
  const cyc: Record<string, unknown> = {};
  cyc.self = cyc;
  assert.throws(() => callArgs([cyc, 2]), TypeError);
  assert.throws(() => callArgs([{ nested: [() => 5] }]), TypeError);
  assert.deepEqual(callArgs([0, false, '', { n: 1 }]), [0, false, '', { n: 1 }]);
});

test('a redirect to another origin: credentials same-origin sends and keeps no cookie there, include does, Authorization dropped (Fetch, Chrome 157; review-2)', async () => {
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'redirect-credentials.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-rc') });
  assert.ok(s.ok, s.output);
});

// web-share-files: navigator.share / canShare with files answer as Chrome on Android does to the same cases
// (jsc/share-probe.js; jsc/share-chrome.json recorded): a
// share that brings Chrome's sheet up ("pending") is shared by the harness's sheet ("resolved"), with the files NNShareFiles
// staged under their (base) names and bytes.
test('navigator.share / canShare with files answer as Chrome on Android; the shared files staged by name', async () => {
  const chrome = JSON.parse(fs.readFileSync(new URL('./jsc/share-chrome.json', import.meta.url), 'utf8'));
  const s = runScenario(await bundle(FIXTURES, 'fixtures.js', 'release'), 'share-probe.js', 'share.js', { NN_WEB_ORIGIN: origin, NN_WEB_STORAGE: path.join(tmp, 'storage-s') });
  assert.ok(s.ok, s.output);
  const line = s.output.split('\n').find((l) => l.includes('SHARE {'))!;
  const got = JSON.parse(line.slice(line.indexOf('SHARE ') + 6));
  const diff = chrome.cases.map((c: { code: string; out: string }, i: number) => {
    const ours = got.out[i] === 'resolved' ? 'pending' : got.out[i];
    return ours === c.out ? null : `${i} ${c.code}: ${got.out[i]} (Chrome ${c.out})`;
  }).filter(Boolean);
  assert.deepEqual(diff, []);
  const shared = (code: string) => got.calls[chrome.cases.findIndex((c: { code: string }) => c.code === code)];
  assert.deepEqual(shared("navigator.share({ files: [png(), pdf()], title: 'T', text: 't', url: '/x' })"),
    [`share text=t title=T url=${origin}/x file=0/photo.png:PNG file=1/doc.pdf:%PDF`]);
  assert.deepEqual(shared("navigator.share({ files: [F(['x'], 'dir/a.png', 'image/png')] })"), ['share file=0/a.png:x']);
  assert.deepEqual(shared("navigator.share({ files: [F(['c'], 'clip.webm', 'video/webm'), F(['a'], 'note.txt', 'text/plain')] })"),
    ['share file=0/clip.webm:c file=1/note.txt:a']);
  assert.deepEqual(shared("(navigator.share({ text: 'a' }), navigator.share({ text: 'b' }))"), ['share text=a']);
  // a tap's submit / change reaching JS alone (no tap listener) shares; a script's click() / requestSubmit() does not
  assert.deepEqual(shared("navigator.share({ text: 'from a submit' })"), ['share text=from a submit']);
  assert.deepEqual(shared("navigator.share({ text: 'from a change' })"), ['share text=from a change']);
  assert.deepEqual(shared("navigator.share({ text: 'after click()' })"), []);
  assert.deepEqual(shared("navigator.share({ text: 'from requestSubmit()' })"), []);
});

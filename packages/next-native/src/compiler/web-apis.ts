// Web API modules a release app's islands carry only when its code names them (islands-web-api-pruning; lean-audit
// rank 5). runtime/web/index.js installs every Web API as a lazily evaluated global, and a split build emits each
// lazily required runtime module as its own chunk: every app shipped IndexedDB, OPFS, WebSocket… whether or not
// anything used them. Here, once the bundle is rendered, a chunk of one of these APIs whose names no bundled module's
// code holds (the app, its packages, the runtime's shims: everything but runtime/web itself) becomes a stub that throws
// an error naming the API and the fix on first use: never a silent `undefined`. The code of the server markup's scripts
// counts too (serverScriptCode: a server component's inline <script> or next/script runs natively without being
// bundled). The scan is textual and conservative: a name in a string keeps the API (`addEventListener("devicemotion")`,
// Dexie's `indexedDB`); comments count nowhere (the rendered code has none); only a name that comes from data
// (`globalThis[name]`, name a prop or a fetched value) reaches the stub. Never pruned: fetch, URL, streams, storage,
// events, timers, location and the rest of runtime/web.
import fs from 'node:fs';
import path from 'node:path';
import type { OutputBundle, RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import { appSources, hasUseClient, hasUseWeb } from './client-modules.ts';

export interface PrunableWebApi {
  /** what `islands.webApis` in next-native.config.json names to keep it */
  api: string;
  /** runtime/web/… module (its own chunk in a split build) */
  file: string;
  /** a bundled module whose rendered code matches this uses the API (the globals index.js installs for it, and the
   *  property / event / permission names that load it: navigator.geolocation, "devicemotion", storage.estimate()) */
  names: RegExp;
  /** what the stub's message lists as the names it looked for */
  shown: string;
}

export const PRUNABLE_WEB_APIS: PrunableWebApi[] = [
  { api: 'IndexedDB', file: 'web/indexeddb.js', names: /[iI]ndexedDB|\bIDB[A-Z]|\bDOMStringList\b/, shown: 'indexedDB, IDBKeyRange, IDB…' },
  // estimate(): navigator.storage counts the Origin Private File System's files
  { api: 'OPFS', file: 'web/opfs.js', names: /\bgetDirectory\b|\bFileSystem\w*(Handle|Stream)\b|\bestimate\b/, shown: 'navigator.storage.getDirectory, FileSystemFileHandle…' },
  { api: 'WebSocket', file: 'web/websocket.js', names: /WebSocket|\bCloseEvent\b/, shown: 'WebSocket, CloseEvent' },
  { api: 'EventSource', file: 'web/event-source.js', names: /EventSource/, shown: 'EventSource' },
  { api: 'BroadcastChannel', file: 'web/broadcast.js', names: /BroadcastChannel/, shown: 'BroadcastChannel' },
  // navigator.geolocation, Geolocation…, permissions.query({ name: "geolocation" })
  { api: 'geolocation', file: 'web/geolocation.js', names: /geolocation/i, shown: 'navigator.geolocation, GeolocationPosition…, a "geolocation" permission' },
  // DeviceMotionEvent, DeviceOrientationEvent, "devicemotion" / "deviceorientation" listeners, window.ondevicemotion
  { api: 'DeviceMotion', file: 'web/motion.js', names: /devicemotion|deviceorientation/i, shown: 'DeviceMotionEvent, DeviceOrientationEvent, "devicemotion" / "deviceorientation" events' },
  // navigator.contacts, ContactsManager (a name in a string or a route keeps it: the scan is textual)
  { api: 'contacts', file: 'web/contacts.js', names: /\bcontacts\b|ContactsManager/, shown: 'navigator.contacts, ContactsManager' },
  // BarcodeDetector, and createImageBitmap / ImageBitmap (its portable source for a picked photo: barcode.js; Dexie reads
  // globalThis.ImageBitmap); the Android decoder joins a release only for code naming BarcodeDetector (BARCODE_MARK)
  { api: 'BarcodeDetector', file: 'web/barcode.js', names: /BarcodeDetector|ImageBitmap/, shown: 'BarcodeDetector, createImageBitmap, ImageBitmap' },
  // navigator.wakeLock, WakeLock, WakeLockSentinel (the Screen Wake Lock API)
  { api: 'WakeLock', file: 'web/wake-lock.js', names: /[wW]akeLock/, shown: 'navigator.wakeLock, WakeLockSentinel' },
  // navigator.credentials (WebAuthn: passkeys), PublicKeyCredential, Authenticator…Response; `credentials` alone is fetch's
  // option (every app has it), so: any `.credentials` read but an assignment (a ternary's `x ? navigator.credentials :`
  // and a `=== undefined` guard are reads), `credentials` destructured from navigator (`let{credentials:e}=navigator`),
  // `"credentials" in navigator`
  { api: 'credentials', file: 'web/credentials.js', names: /PublicKeyCredential|\bAuthenticator(Attestation|Assertion)?Response\b|\bCredential(sContainer)?\b|\.credentials\b(?!\s*=(?!=))|\bcredentials\b[^{}]*\}\s*=\s*(?:[\w$]+\.)*navigator\b|["'`]credentials["'`]\s*in\s*(?:[\w$]+\.)*navigator\b/, shown: 'navigator.credentials, PublicKeyCredential, AuthenticatorAttestationResponse' },
  // navigator.mediaDevices.getUserMedia, MediaRecorder, MediaStream…, BlobEvent
  { api: 'MediaRecorder', file: 'web/media-recorder.js', names: /[mM]ediaDevices|getUserMedia|MediaRecorder|MediaStream|BlobEvent/, shown: 'navigator.mediaDevices, MediaRecorder, MediaStream, BlobEvent' },
  // AudioContext, AnalyserNode… (a level meter on getUserMedia's stream): only for code that feeds a microphone stream
  // into a graph (webAudioMark: else the globals stay undefined)
  { api: 'WebAudio', file: 'web/web-audio.js', names: /createMediaStreamSource|MediaStreamAudioSourceNode/, shown: 'createMediaStreamSource, MediaStreamAudioSourceNode' },
  // run-time stylesheets (ui-sdk-native-gaps): a `<style>` a script makes (document-lite requires the CSS reader when one
  // is connected); with the converter's selector analysis it is the largest of these chunks
  // (and a `<style>` an island renders: `jsx("style", …)`, shadcn's ChartStyle; recharts-native)
  { api: 'RuntimeStylesheets', file: 'web/sheets.js', names: /createElement\(\s*["'`]style["'`]\s*[,)]|\bjsxs?(?:DEV)?\)?\(\s*["'`]style["'`]\s*,/, shown: 'document.createElement("style"), <style> in JSX or experimental.inlineCss' },
];

/** web/barcode.js' decoderMark (native-use.ts: an Android release links ZXing where its chunk holds it) */
export const BARCODE_MARK = 'nn-barcode:decoder';

/** `islands.webApis`: "all" keeps every API; a list keeps those named (by `api`, any case). */
export function keptWebApis(raw: unknown, warn: (m: string) => void = (m) => console.warn(m)): Set<string> {
  const all = new Set(PRUNABLE_WEB_APIS.map((a) => a.api));
  if (raw === undefined) return new Set();
  if (raw === 'all') return all;
  const byLower = new Map(PRUNABLE_WEB_APIS.map((a) => [a.api.toLowerCase(), a.api]));
  const kept = new Set<string>();
  for (const name of Array.isArray(raw) ? raw : [raw]) {
    const api = typeof name === 'string' ? byLower.get(name.toLowerCase()) : undefined;
    if (api) kept.add(api);
    else warn(`next-native.config.json islands.webApis: unknown Web API ${JSON.stringify(name)} ("all" or a list of: ${[...all].join(', ')})`);
  }
  return kept;
}

/** The code of a pruned API's chunk: its exports throw on every read (index.js reads one per global access). */
export function stubCode(api: PrunableWebApi): string {
  const message = `next-native: ${api.api} is not in this app's islands bundle: no bundled code names it (${api.shown}), `
    + `so the release build left it out. If the app reaches it through a computed name, keep it: "islands": { "webApis": ["${api.api}"] } `
    + 'in next-native.config.json.';
  return `module.exports = new Proxy({}, { get() { throw new ReferenceError(${JSON.stringify(message)}); } });`;
}

/**
 * Split builds: the chunks of PRUNABLE_WEB_APIS no bundled module names become stubs (`wrap`: the chunk's code around a
 * body, as the build's banner and footer wrap it). A chunk another kept chunk imports stays. `left` collects the APIs
 * left out; `serverCode` is serverScriptCode's.
 */
export function webApiPruning(runtimeDir: string, kept: Set<string>, wrap: (body: string) => string, left: string[], serverCode = ''): RolldownPlugin {
  const own = path.join(runtimeDir, 'web') + path.sep;
  return {
    name: 'nn-web-api-pruning',
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
      const code: string[] = [];
      for (const c of chunks) for (const [id, m] of Object.entries(c.modules)) if (!id.startsWith(own) && m.code) code.push(m.code);
      const text = code.join('\n') + '\n' + serverCode;
      const stubbed = new Map<string, PrunableWebApi>();
      for (const api of PRUNABLE_WEB_APIS) {
        if (kept.has(api.api) || api.names.test(text)) continue;
        const chunk = chunks.find((c) => c.isEntry && c.facadeModuleId === path.join(runtimeDir, api.file));
        if (chunk) stubbed.set(chunk.fileName, api);
      }
      // (one pass: web-audio.js imports media-recorder.js, whose names it holds itself: createMediaStreamSource)
      for (const c of chunks) if (!stubbed.has(c.fileName)) for (const i of c.imports) stubbed.delete(i);
      for (const [file, api] of stubbed) {
        (bundle[file] as { code: string }).code = wrap(stubCode(api));
        left.push(api.api);
      }
      // the barcode chunk kept for ImageBitmap alone (Dexie): its mark off, no ZXing in an Android release (+160 KiB)
      const barcode = chunks.find((c) => c.isEntry && c.facadeModuleId === path.join(runtimeDir, 'web/barcode.js'));
      if (barcode && !stubbed.has(barcode.fileName) && !kept.has('BarcodeDetector') && !/BarcodeDetector/.test(text)) {
        barcode.code = barcode.code.replaceAll(BARCODE_MARK, 'nn-barcode:none');
      }
    },
  };
}

/** The code of a bundle's modules but runtime/web's own (comments out: the rendered code has none). */
function appCode(bundle: OutputBundle, own: string): string {
  const code: string[] = [];
  for (const c of Object.values(bundle)) if (c.type === 'chunk') for (const [id, m] of Object.entries(c.modules)) if (!id.startsWith(own) && m.code) code.push(m.code);
  return code.join('\n');
}

/**
 * Web Audio's level-meter subset (runtime/web/web-audio.js: AudioContext, AnalyserNode, MediaStreamAudioSourceNode)
 * installs its globals only in apps whose bundled code feeds a microphone stream into a graph (names
 * createMediaStreamSource / MediaStreamAudioSourceNode, or `islands.webApis` keeps "WebAudio"): elsewhere index.js'
 * mark becomes "none" and `typeof AudioContext` stays "undefined", as before the subset, so a playback library that
 * feature-tests it (howler, use-sound: they need createGain / decodeAudioData, which the subset lacks) still falls back
 * to <audio>. Every build mode (dev's single bundle too).
 */
export const WEB_AUDIO_MARK = 'nn-web-audio:keep';
export function webAudioMark(runtimeDir: string, kept: Set<string>, serverCode = ''): RolldownPlugin {
  const own = path.join(runtimeDir, 'web') + path.sep;
  const api = PRUNABLE_WEB_APIS.find((a) => a.api === 'WebAudio')!;
  return {
    name: 'nn-web-audio-mark',
    generateBundle(_, bundle) {
      if (kept.has(api.api) || api.names.test(appCode(bundle, own) + '\n' + serverCode)) return;
      for (const c of Object.values(bundle)) if (c.type === 'chunk' && c.code.includes(WEB_AUDIO_MARK)) c.code = c.code.replaceAll(WEB_AUDIO_MARK, 'nn-web-audio:none');
    },
  };
}

const RENDERS_SCRIPT = /<(?:script|style)[\s/>]|from\s*['"]next\/script['"]/;
const IMPORT = /(?:from|import)\s*\(?\s*['"]((?:\.{1,2}|@|~)\/[^'"]+)['"]/g;
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

/**
 * The code (comments out) of the app files whose server markup carries scripts or styles, and of the app files they import: a
 * server component's inline <script> or next/script runs natively in the islands' JS context, its text in the page,
 * not in the islands bundle (a theme script's text is often a constant in a file beside it). Not seen: a script whose
 * text comes from a package or a file two imports away, and a `src` script's code (fetched at run time).
 */
export function serverScriptCode(projectDir: string): string {
  const files = appSources(projectDir);
  const known = new Set(files);
  const read = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  const resolve = (from: string, spec: string) => {
    const bases = spec.startsWith('.') ? [path.resolve(path.dirname(from), spec)]
      : ['', 'src'].map((d) => path.join(projectDir, d, spec.slice(2))); // "@/…", "~/…": the tsconfig paths apps use
    for (const b of bases) for (const e of EXTENSIONS) if (known.has(b + e)) return b + e;
    return undefined;
  };
  const picked = new Set<string>();
  for (const f of files) {
    if (hasUseClient(f) || hasUseWeb(f)) continue; // (bundled, or a web island's: its scripts run in the WebView)
    const code = read(f);
    if (!RENDERS_SCRIPT.test(code)) continue;
    picked.add(f);
    for (const m of code.matchAll(IMPORT)) { const i = resolve(f, m[1]); if (i) picked.add(i); }
  }
  return [...picked].map((f) => {
    const code = read(f);
    const { comments } = parseSync(path.basename(f).replace(/\.[cm]?js$/, '.jsx'), code);
    let out = '', at = 0;
    for (const c of comments) { out += code.slice(at, c.start); at = c.end; }
    return out + code.slice(at);
  }).join('\n');
}

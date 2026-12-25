// `next-native check`: the platform gaps a real app port met (the RecoTravels port's FRAMEWORK-GAPS.md, scored in
//) that neither the DOM scan nor the style converter sees, each from the app's source:
//   * browser APIs the islands runtime does not have (the Navigation API beyond traversals; PerformanceObserver is defined
//     since instrumentation-browser-globals and observes nothing):
//     in the app's native files (not in a branch `@next-native/core/platform`'s isNative rules out), and unguarded in the
//     packages its native client code bundles (a library that takes the browser path behind a document-lite test and
//     then calls one throws: LIMITS, typeof-document-libraries-fix c15); the microphone (native components and web
//     islands record since microphone-native-recorder / microphone-recording) when the app declares no
//     `permissions.microphone` (the platform refuses it then), and the camera (getUserMedia with video) always;
//     contacts in web islands only (native components have the Contact Picker since contact-picker; the WebViews do not);
//   * `beforeunload` (no back swipe / Back asks natively), name autocomplete tokens (iOS: no word predictions), AVIF pictures above
//     4096 px on a side (Android draws none), and a web island's module that builds a file's URL from a template
//     against a variable holding `import.meta.url` (not shipped with the web islands; Turbopack ships it).
//   (PullToRefresh inside an overflow box left with pull-to-refresh-overflow-box: that box gets the control.)
// Each rule names its LIMITS row; a rule leaves with its gap.
import fs from 'node:fs';
import path from 'node:path';
import { ResolverFactory } from 'rolldown/experimental';
import { parseSync } from 'rolldown/utils';
import type { CheckFinding } from './check.ts';
import { nativeVariant } from './client-modules.ts';
import { isPlatformImport, PLATFORM_IMPORT } from './package-name.ts';

const posix = (p: string) => p.split(path.sep).join('/');
const lineAt = (text: string, index: number) => { let n = 1; for (let i = text.indexOf('\n'); i >= 0 && i < index; i = text.indexOf('\n', i + 1)) n++; return n; };
type Node = { type: string; start: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';

/** Browser APIs the islands runtime lacks (measured: juno-gaps-triage `/apis`, juno-gap-intercept-back, typeof-document-libraries-fix). */
export const MISSING_APIS: { name: string; re: RegExp; use?: RegExp; guard: RegExp; guardedWorks?: boolean; webOnly?: boolean; status?: 'partial'; what: string; consequence: string; fix: string; source: string }[] = [
  // (native client components have it: the system picker; a web island's WebView has none)
  { name: 'contacts', webOnly: true, use: /\.\s*contacts\s*\.\s*select\s*\(/, re: /\bnavigator\b[^;\n]{0,160}?\??\.\s*contacts(?![\w$])|['"]contacts['"]\s+in\s+navigator\b/,
    guard: /['"]contacts['"]\s+in\s+navigator\b|typeof\s+navigator\s*\??\.\s*contacts\b|\?\.\s*contacts\b/,
    what: 'contacts in a web island (navigator.contacts, the Contact Picker API)',
    consequence: 'undefined in the web islands\' WebViews (WKWebView, Android WebView): a feature test answers no, select() throws; no contact is read',
    fix: 'call navigator.contacts.select() from a native client component ("use client"): there it opens the system\'s contact picker on both platforms',
    source: 'docs/LIMITS.md (contacts)' },
  // (natively since navigation-api-back-guard: `navigate` events for traversals, the edit page's question before back
  // leaves it; the rest of the API is flagged)
  { name: 'navigation', status: 'partial',
    re: /\b(?:window|globalThis|self)(?:\s*|[^;\n]{0,120}?\)\s*)\??\.\s*navigation\s*\??\.\s*(?:navigate|entries|traverseTo|reload|updateCurrentEntry|transition|activation|canGoForward)(?![\w$])/,
    guard: /['"]navigation['"]\s+in\s+(?:window|globalThis|self)\b|typeof\s+(?:window\.|globalThis\.|self\.)?navigation\b|\b(?:window|globalThis|self)\s*\.\s*navigation\s*\?\./,
    what: 'the Navigation API beyond back / forward (navigation.navigate(), entries(), …)',
    consequence: 'natively `window.navigation` has the `navigate` event for traversals only (cancelable: an edit page asks before the iOS back swipe / Android Back / router.back() leaves it), `currentEntry.url`, `canGoBack`, `back()` / `forward()`; navigate(), entries(), traverseTo(), reload(), updateCurrentEntry(), transition, activation and canGoForward are undefined (a call throws a TypeError) and pushes fire no `navigate` event',
    fix: 'navigate with next/navigation (router.push / replace / refresh); a `navigate` listener for traversals works as on the web',
    source: 'docs/LIMITS.md (back interception)' },
];

const ROUTE = /(?:^|\/)(?:route|middleware|proxy|instrumentation)\.[cm]?[jt]s$|(?:^|\/)app\/api\//;

// The microphone: native client components (web/media-recorder.js:) and web
// islands' WebViews record only when the app declares it (`permissions.microphone`:
// the usage text, RECORD_AUDIO); without it both twins refuse getUserMedia (NotAllowedError), as the camera always.
const MICROPHONE: { name: string; re: RegExp; source: string; webOnly?: boolean; guardedWorks?: boolean; guard?: RegExp; what?: string; consequence?: string; fix?: string } = { name: 'microphone', re: /(?<![\w$])mediaDevices(?![\w$])|(?<![\w$.])MediaRecorder(?![\w$])|(?<![\w$])getUserMedia(?![\w$])/,
  source: 'docs/LIMITS.md (microphone)' };
const MIC_FIX = 'add "permissions": {"microphone": "<why the app records>"} to next-native.config.json (iOS shows it in its prompt), then rebuild the app';
const NATIVE_MICROPHONE = {
  what: 'microphone (navigator.mediaDevices, MediaRecorder)',
  consequence: 'the app declares no microphone: getUserMedia rejects with NotAllowedError (iOS: no NSMicrophoneUsageDescription, Android: no RECORD_AUDIO); nothing records',
  fix: MIC_FIX,
};
// what the native recorder does differently (LIMITS: microphone) in a native file that records, once the app declares
// the microphone: a WebM / Ogg type (no such encoder: NotSupportedError at the constructor), a start(timeslice) (one
// dataavailable at stop(), no live chunks) and Web Audio beyond a level meter (ScriptProcessor, gain, worklets…);
// the skeptic's checkapp is all three
const RECORDER_GAPS: [RegExp, string, RegExp?][] = [
  [/['"`]audio\/(?:webm|ogg)\b/, 'a WebM / Ogg mimeType throws NotSupportedError (AAC in MP4 only: isTypeSupported("audio/mp4"))'],
  [/\.start\s*\(\s*(?:\d|[A-Za-z_$][\w$.]*\s*\))/, 'start(timeslice) gives no live chunks (one dataavailable at stop())'],
  // (an AudioContext level meter works natively: web-audio.js; the rest of Web Audio not)
  [/\.(?:createScriptProcessor|createGain|createOscillator|createBiquadFilter|createBufferSource|createDynamicsCompressor|decodeAudioData)\s*\(|\baudioWorklet\b|\bOfflineAudioContext\b/,
    'Web Audio natively is the level-meter subset (AudioContext, createMediaStreamSource, AnalyserNode): createScriptProcessor / createGain / audioWorklet… are not there (TypeError)'],
];
const recorderGaps = (code: string) => /(?<![\w$.])MediaRecorder(?![\w$])/.test(code)
  ? RECORDER_GAPS.filter(([re, , guard]) => re.test(code) && !guard?.test(code)).map(([, text]) => text) : [];
const NATIVE_RECORDER = {
  what: 'native recorder (MediaRecorder: WebM / Ogg, timeslice chunks, Web Audio beyond a meter)',
  fix: 'choose the type with MediaRecorder.isTypeSupported("audio/mp4"), use the one clip at stop(), read levels with an AnalyserNode (getFloatTimeDomainData / getByteFrequencyData); or record in a "use web" island, where all of it works',
};
const NATIVE_CAMERA = {
  what: 'camera (getUserMedia with video)',
  consequence: 'no camera stream natively: getUserMedia with video rejects with NotAllowedError (also with audio: true and with permissions.microphone)',
  fix: 'photos: <input type="file" accept="image/*" capture> or @next-native/core/camera; a live stream (scanners): a native module (README: Custom native code)',
};
const WEB_MICROPHONE = {
  what: 'microphone in a web island (navigator.mediaDevices, MediaRecorder)',
  consequence: 'the app declares no microphone: the web islands\' getUserMedia rejects with NotAllowedError (iOS: no NSMicrophoneUsageDescription, Android: no RECORD_AUDIO); nothing records',
  fix: MIC_FIX,
};

// the camera stays refused in islands whatever the app declares (no NSCameraUsageDescription / CAMERA, no camera
// grant in the WebViews' permission handlers): a request with `video` (alone or with `audio`) rejects with
// NotAllowedError on both twins, so its finding never offers the key
const WEB_CAMERA = {
  what: 'camera in a web island (getUserMedia with video)',
  consequence: 'both twins refuse the web islands\' camera (NotAllowedError, also with audio: true and with permissions.microphone): no live camera stream',
  fix: 'photos: <input type="file" accept="image/*" capture> or @next-native/core/camera; a live stream (scanners): a native module (README: Custom native code)',
};
// a `video` constraint that is not false (`{ video: true }`, `{ video: { facingMode } }`, `{ video }`)
const CAMERA = /\bvideo\s*:(?!\s*false\b)|[{,]\s*video\s*[,}]|\bfacingMode\b/;

const micDeclared = (dir: string) => {
  try {
    const m = (JSON.parse(fs.readFileSync(path.join(dir, 'next-native.config.json'), 'utf8').replace(/^\uFEFF/, '')) as { permissions?: { microphone?: unknown } }).permissions?.microphone;
    return typeof m === 'string' && !!m.trim();
  } catch { return false; }
};

/** App files that use a missing API: natively (one finding per API, every file a place), contacts in files web islands
 *  run (`web`, minus files natively replaced by a .native variant), and the microphone without its key / the camera in
 *  either. */
export function missingApiFindings(dir: string, sources: Map<string, string>, web: Set<string>): CheckFinding[] {
  const out = new Map<string, CheckFinding>();
  const webMic = !micDeclared(dir);
  for (const [file, code] of sources) {
    const rel = posix(path.relative(dir, file));
    if (ROUTE.test(rel) || !/\.[cm]?[jt]sx?$/.test(file)) continue;
    const island = web.has(file);
    if (island && nativeVariant(file)) continue;
    let dead: [number, number][] | undefined;
    const camera = /(?<![\w$])getUserMedia\s*\(/.test(code) && CAMERA.test(code);
    const gaps = island || camera || webMic ? [] : recorderGaps(code);
    for (const api of [...MISSING_APIS, MICROPHONE]) {
      const mic = api === MICROPHONE;
      if (mic ? !webMic && !camera && !gaps.length : island ? !api.webOnly : api.webOnly) continue;
      // (a tested PerformanceObserver just answers "no timings"; a missing contacts is a missing feature)
      if (api.guardedWorks && api.guard?.test(code)) continue;
      // the first use outside a branch `isNative` rules out (natively; a web island runs the web's branch)
      dead ??= island ? [] : nativeDeadRanges(file, code);
      const m = [...code.matchAll(new RegExp(api.re.source, 'g'))].find((x) => !dead!.some(([s, e]) => x.index >= s && x.index < e));
      if (!m) continue;
      const at = { file: rel, line: lineAt(code, m.index) };
      const key = (mic && camera ? 'camera' : api.name) + (island ? ' web' : '');
      const known = out.get(key);
      if (known) { (known.more ??= []).push(at); continue; }
      const { what = '', consequence = '', fix = '' } = !mic ? api : island ? (camera ? WEB_CAMERA : WEB_MICROPHONE) : camera ? NATIVE_CAMERA
        : gaps.length ? { ...NATIVE_RECORDER, consequence: gaps.join('; ') } : NATIVE_MICROPHONE;
      out.set(key, { ...at, area: 'dom', status: (mic && !camera) || (api as { status?: string }).status ? 'partial' : 'unsupported', source: api.source, what, consequence, fix });
    }
  }
  return [...out.values()];
}

/** Source ranges natively dead by `@next-native/core/platform`'s build-time constants (`isNative` true, `platform` never
 *  "web"): the branch `if (!isNative)`, `isNative ? … : …`, `!isNative && …` rules out, and what follows
 *  `if (isNative) return …;` in its block (but hoisted function declarations). The DOM scan reads them so too
 *  (dom.ts scanModule); names shadowing the import are not followed here. */
export function nativeDeadRanges(file: string, code: string): [number, number][] {
  if (!PLATFORM_IMPORT.test(code)) return [];
  const parsed = parseSync(path.basename(file).replace(/\.[cm]?js$/, '.jsx'), code);
  if (parsed.errors.length) return [];
  const program = parsed.program as unknown as Node;
  const constants = new Map<string, 'isNative' | 'platform'>();
  for (const s of program.body as Node[]) {
    if (s.type !== 'ImportDeclaration' || !isPlatformImport((s.source as Node).value) || s.importKind === 'type') continue;
    for (const sp of s.specifiers as Node[]) {
      const imported = sp.type === 'ImportDefaultSpecifier' ? 'platform' : (sp.imported as Node | undefined)?.name;
      if ((imported === 'isNative' || imported === 'platform') && sp.importKind !== 'type') constants.set((sp.local as Node).name as string, imported);
    }
  }
  if (!constants.size) return [];
  const unwrap = (e: unknown): unknown => isNode(e) && (e.type === 'ParenthesizedExpression' || e.type === 'TSAsExpression' || e.type === 'TSNonNullExpression') ? unwrap(e.expression) : e;
  const value = (e: unknown): boolean | undefined => {
    const x = unwrap(e);
    if (!isNode(x)) return undefined;
    if (x.type === 'Identifier') return constants.get(x.name as string) === 'isNative' ? true : undefined;
    if (x.type === 'UnaryExpression' && x.operator === '!') { const v = value(x.argument); return v === undefined ? undefined : !v; }
    if (x.type === 'BinaryExpression' && /^[!=]==?$/.test(x.operator as string)) {
      const [c, lit] = isNode(x.left) && x.left.type === 'Literal' ? [x.right, x.left] : [x.left, x.right];
      const k = isNode(c) && c.type === 'Identifier' ? constants.get(c.name as string) : undefined, v = isNode(lit) && lit.type === 'Literal' ? lit.value : undefined;
      const eq = k === 'isNative' && typeof v === 'boolean' ? v : k === 'platform' && v === 'web' ? false : undefined;
      return eq === undefined ? undefined : (x.operator as string).startsWith('!') ? !eq : eq;
    }
    if (x.type === 'LogicalExpression' && (x.operator === '&&' || x.operator === '||')) {
      const l = value(x.left);
      return l === undefined ? undefined : l === (x.operator === '||') ? l : value(x.right);
    }
    return undefined;
  };
  const exits = (s: unknown): boolean => isNode(s) && (s.type === 'ReturnStatement' || s.type === 'ThrowStatement'
    || (s.type === 'BlockStatement' && exits((s.body as Node[]).at(-1))));
  const dead: [number, number][] = [];
  const skip = (n: unknown) => { if (isNode(n)) dead.push([n.start, n.end as number]); };
  const visit = (n: Node) => {
    if (n.type === 'IfStatement' || n.type === 'ConditionalExpression') { const v = value(n.test); if (v !== undefined) skip(v ? n.alternate : n.consequent); }
    if (n.type === 'LogicalExpression' && (n.operator === '&&' || n.operator === '||') && value(n.left) === (n.operator === '||')) skip(n.right);
    for (const k in n) {
      const v = n[k];
      if (!Array.isArray(v)) { if (isNode(v)) visit(v); continue; }
      let exited = false;
      for (const c of v) {
        if (!isNode(c)) continue;
        if (exited && c.type !== 'FunctionDeclaration') { skip(c); continue; }
        visit(c);
        if (c.type === 'IfStatement' && !c.alternate && value(c.test) === true && exits(c.consequent)) exited = true;
      }
    }
  };
  visit(program);
  return dead;
}

/** A package module of the native client bundle (its rendered code) that calls a missing API without testing for it
 *  (a call, not a name: a syntax highlighter's grammar lists them in strings). */
export function unguardedPackageApis(code: string): typeof MISSING_APIS {
  return MISSING_APIS.filter((api) => !api.webOnly && api.use && api.use.test(code) && !api.guard.test(code));
}

// --- JSX and literals -----------------------------------------------------------------------------------------------

const HINT = /autoComplete|\.avif\b|backdrop-blur|backdrop-filter|backdropFilter|addEventListener\s*\(\s*['"]beforeunload|onbeforeunload/;
const NAME_TOKENS = new Set(['given-name', 'family-name']); // measured (LIMITS; the port's D005), not yet the other name tokens

const jsxName = (n: unknown): string | null => (!isNode(n) ? null : n.type === 'JSXIdentifier' ? n.name as string
  : n.type === 'JSXMemberExpression' ? [jsxName(n.object), jsxName(n.property)].every(Boolean) ? `${jsxName(n.object)}.${jsxName(n.property)}` : null : null);
const attrValue = (a: Node): unknown => {
  const v = a.value;
  if (v == null) return true;
  const e = isNode(v) && v.type === 'JSXExpressionContainer' ? v.expression : v;
  return isNode(e) && e.type === 'Literal' ? e.value : isNode(e) && e.type === 'TemplateLiteral' && (e.expressions as Node[]).length === 0
    ? (e.quasis as Node[]).map((q) => String((q.value as { cooked?: string }).cooked ?? '')).join('') : undefined;
};
/** The literal parts of a className (`"a b"`, `cn("a", cond && "b")`): enough to see an overflow class. */
const classText = (a: Node | undefined): string => {
  if (!a) return '';
  const parts: string[] = [];
  const walk = (n: unknown) => {
    if (!isNode(n)) return;
    if (n.type === 'Literal' && typeof n.value === 'string') parts.push(n.value);
    if (n.type === 'TemplateElement') parts.push(String((n.value as { cooked?: string }).cooked ?? ''));
    for (const k in n) { const v = n[k]; if (Array.isArray(v)) v.forEach(walk); else if (k !== 'type' && isNode(v)) walk(v); }
  };
  walk(a.value);
  return parts.join(' ');
};

/** AVIF `ispe` (image spatial extents) of a file: its width and height, or null. */
export function avifSize(file: string): { width: number; height: number } | null {
  let buf: Buffer;
  try { buf = fs.readFileSync(file); } catch { return null; }
  const i = buf.indexOf('ispe');
  return i < 0 || i + 16 > buf.length ? null : { width: buf.readUInt32BE(i + 8), height: buf.readUInt32BE(i + 12) };
}

// files whose JSX the server draws into a PNG (next/og's ImageResponse): no text natively
const IMAGE_ROUTE = /(?:^|\/)(?:opengraph-image|twitter-image|icon|apple-icon)\d*\.[cm]?[jt]sx?$/;
const BEFOREUNLOAD = { area: 'dom', what: 'beforeunload listener', status: 'partial',
  consequence: 'never fires natively (no reload, no tab to close), and nothing asks before the iOS back swipe / Android Back leaves the page: unsaved edits are lost silently',
  fix: 'ask from your own back button; keep drafts as the user types (the design, the user decides v0)',
  source: 'docs/LIMITS.md (back interception)' } as const;

/** `rendered`: the files whose strings can reach the screen (JSX files, the modules native islands bundle): AVIF
 *  is looked for there only (not in API routes' or server helpers' prompts and logs, `console.*` arguments, the
 *  images next/og draws). `optimizer`: next/image asks Next's optimizer (the default loader), which answers a big AVIF
 *  with a sized WebP / AVIF as the Accept header allows (Android's asks WebP:). */
export function platformFindings(dir: string, sources: Map<string, string>, web: Set<string>, all: boolean, rendered: (file: string) => boolean, optimizer = true): CheckFinding[] {
  const findings: CheckFinding[] = [];
  // one finding per kind: the first use, every other file's first use in `more`
  const byKind = new Map<string, CheckFinding>();
  const add = (kind: string, f: CheckFinding) => {
    const known = byKind.get(kind);
    if (!known) { byKind.set(kind, f); findings.push(f); return; }
    if (known.file !== f.file && !known.more?.some((m) => m.file === f.file)) (known.more ??= []).push({ file: f.file, line: f.line });
  };
  for (const [file, code] of sources) {
    const rel = posix(path.relative(dir, file));
    if (web.has(file) || ROUTE.test(rel) || !/\.[cm]?[jt]sx?$/.test(file) || !HINT.test(code)) continue;
    const parsed = parseSync(file.replace(/\.js$/, '.jsx'), code);
    if (parsed.errors.length) continue;
    const at = (n: Node) => ({ file: rel, line: lineAt(code, n.start) });
    const images = new Set<string>(); // local names of next/image's <Image>
    const served = new Set<Node>(); // `src` attributes of an <Image> the optimizer serves
    let inServed = 0;
    const shown = rendered(file) && !IMAGE_ROUTE.test(rel);
    const dead = nativeDeadRanges(file, code);
    const literal = (n: Node, text: string) => {
      if (!shown) return;
      const avif = inServed ? null : /(?:^|[\s,(])((?:https?:)?\/[^\s,'"()]*\.avif)(?:\?[^\s,]*)?(?:\s|,|$)/i.exec(text);
      if (avif) {
        const local = avif[1].startsWith('/') && !avif[1].startsWith('//') ? path.join(dir, 'public', avif[1]) : null;
        const size = local ? avifSize(local) : null;
        if (local && (!size || (size.width <= 4096 && size.height <= 4096))) return;
        add(`avif ${avif[1]}`, { ...at(n), area: 'html', what: `AVIF picture ${avif[1]}${size ? ` (${size.width} × ${size.height})` : ''}`, status: size ? 'unsupported' : 'partial',
          consequence: size ? 'Android draws nothing: its AVIF decoder fails above 4096 px on either side (iOS and Chrome draw it)'
            : 'Android draws nothing if the file is larger than 4096 px on either side (its AVIF decoder fails; a CDN that negotiates the format is asked again for WebP / JPEG, a .avif file is not)',
          fix: 'serve AVIF up to 4096 px on each side (a sized srcset, Next\'s <Image>), or WebP / JPEG for bigger files',
          source: 'docs/LIMITS.md (AVIF on Android)' });
      }
    };
    const visit = (n: Node) => {
      if (dead.some(([s, e]) => n.start >= s && n.start < e)) return; // natively dead (`if (!isNative)`)
      // (a log draws nothing: `console.log("✅ saved")`)
      if (n.type === 'CallExpression' && isNode(n.callee) && n.callee.type === 'MemberExpression' && isNode(n.callee.object) && n.callee.object.name === 'console') return;
      if (served.has(n)) { inServed++; for (const k in n) { const v = n[k]; if (isNode(v)) visit(v); } inServed--; return; }
      if (n.type === 'ImportDeclaration' && /^next\/(?:legacy\/)?image$/.test(String((n.source as Node).value))) {
        for (const sp of n.specifiers as Node[]) if (sp.type === 'ImportDefaultSpecifier' && isNode(sp.local)) images.add(sp.local.name as string);
      }
      if (n.type === 'JSXText') literal(n, String(n.value));
      if (n.type === 'Literal' && typeof n.value === 'string') literal(n, n.value);
      if (n.type === 'TemplateElement') literal(n, String((n.value as { cooked?: string }).cooked ?? ''));
      if (n.type === 'CallExpression' && isNode(n.callee) && n.callee.type === 'MemberExpression' && isNode(n.callee.property) && n.callee.property.name === 'addEventListener'
        && isNode((n.arguments as Node[])[0]) && (n.arguments as Node[])[0].value === 'beforeunload') add('beforeunload', { ...at(n), ...BEFOREUNLOAD });
      // `window.onbeforeunload = …` (not its reset to null)
      if (n.type === 'AssignmentExpression' && isNode(n.left) && (n.left.type === 'MemberExpression' ? isNode(n.left.property) && n.left.property.name === 'onbeforeunload'
        : n.left.name === 'onbeforeunload') && !(isNode(n.right) && (n.right.type === 'Literal' ? n.right.value === null : n.right.name === 'undefined'))) add('beforeunload', { ...at(n), ...BEFOREUNLOAD });
      if (n.type === 'JSXElement') {
        const open = n.openingElement as Node;
        const tag = jsxName(open.name) ?? '';
        const attrs = (open.attributes as Node[]).filter((a) => a.type === 'JSXAttribute' && isNode(a.name) && a.name.type === 'JSXIdentifier');
        const attr = (k: string) => attrs.find((a) => (a.name as Node).name === k);
        // next/image's src, unless unoptimized or given its own loader
        const src = attr('src');
        if (src && optimizer && images.has(tag) && !attr('loader') && !(attr('unoptimized') && attrValue(attr('unoptimized')!) !== false)) served.add(src);
        const complete = attr('autoComplete');
        const token = complete ? String(attrValue(complete) ?? '').trim().split(/\s+/).pop() ?? '' : '';
        if (NAME_TOKENS.has(token) && /^(?:input|[A-Z])/.test(tag)) {
          add('autoComplete', { ...at(complete!), area: 'html', what: `autoComplete="${token}"`, status: 'partial',
            consequence: 'iOS shows UIKit\'s name AutoFill bar for the field (contacts suggestions) and no word predictions while typing, as a native field with that content type does; Mobile Safari offers predictions',
            fix: 'leave autoComplete off where word predictions matter more than AutoFill',
            source: 'docs/LIMITS.md (autoComplete name tokens)' });
        }
        if (all && /(?:^|\s)(?:[\w-]+:)*backdrop-blur(?:-[\w[\]./]+)?(?:\s|$)/.test(classText(attr('className')))) {
          add('glass', { ...at(n), area: 'css', what: 'backdrop-blur', status: 'supported',
            consequence: 'a CSS blur natively, as in Chrome; iOS 26+\'s Liquid Glass is opt-in: `native-glass` beside it (Android and older iOS keep the blur)',
            fix: '', source: '(native-glass), docs/LIMITS.md (Liquid Glass)' });
        }
        for (const c of n.children as Node[]) visit(c);
        visit(open);
        return;
      }
      for (const k in n) {
        const v = n[k];
        if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c); } else if (isNode(v)) visit(v);
      }
    };
    visit(parsed.program as unknown as Node);
  }
  return findings;
}

// --- web islands' packages ------------------------------------------------------------------------------------------

const META_VAR = /\b(?:const|let|var)\s+([\w$]+)\s*=\s*import\.meta\.url\b/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The package a module file belongs to (`node_modules/@scope/name/…`, the innermost), or null for an app file. */
const packageOf = (file: string) => /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/(?:(?!node_modules\/).)*$/.exec(posix(file))?.[1] ?? null;
const SPECIFIERS = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"]([^'"\n]+)['"]/g;
const REQUIRES = /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g;

/** What a browser bundle takes from a module: its value imports (not `import type`, nor `import { type A }` alone),
 *  re-exports, `import("<literal>")`, a CommonJS file's `require("<literal>")`; nothing of a "use server" module (the
 *  client gets references to its actions). The regex's specifiers when it does not parse. `varUrl`: where it builds a
 *  URL from a template against a variable holding `import.meta.url` (code, not a comment or a string:
 *  `let e = import.meta.url; … new URL(`./${name}`, e)`, maplibre-gl 6's worker lookup), -1 if nowhere: the one
 *  `new URL` form Turbopack ships and the web islands build does not (web-islands.ts metaVarBases). */
function readModule(file: string, code: string): { specifiers: string[]; varUrl: number } {
  const { module: m, program, errors } = parseSync(path.basename(file).replace(/\.[cm]?js$/, '.jsx'), code);
  if (errors.length) return { specifiers: [...code.matchAll(SPECIFIERS)].map((x) => x[1]), varUrl: -1 };
  const metas = new Set(m.importMetas.map((x) => x.start));
  const varUrl = [...code.matchAll(META_VAR)].filter((x) => metas.has(x.index + x[0].lastIndexOf('import.meta')))
    .map((x) => code.search(new RegExp(`new\\s+URL\\s*\\(\\s*\`[^\`]*\\$\\{[^\`]*\`\\s*,\\s*${escapeRe(x[1])}\\s*\\)`))).find((i) => i >= 0) ?? -1;
  if ((program.body as unknown as Node[]).some((s) => s.directive === 'use server')) return { specifiers: [], varUrl };
  return { varUrl, specifiers: [
    ...m.staticImports.filter((i) => !i.entries.length || i.entries.some((e) => !e.isType)).map((i) => i.moduleRequest.value),
    ...m.staticExports.flatMap((e) => e.entries.flatMap((x) => x.moduleRequest && !x.isType ? [x.moduleRequest.value] : [])),
    ...m.dynamicImports.flatMap((d) => /^(['"`])([^'"`$]+)\1$/.exec(code.slice(d.moduleRequest.start, d.moduleRequest.end))?.[2] ?? []),
    ...(m.hasModuleSyntax ? [] : [...code.matchAll(REQUIRES)].map((x) => x[1])),
  ] };
}

/** The modules of a web island's graph (packages by name, app files by path) that build a file's URL from a template
 *  against a variable holding `import.meta.url` (readModule's varUrl), each with the island file's import that leads
 *  there: through the app's own modules (`lib/make-map.ts`) and other packages (`react-map-gl/maplibre` →
 *  maplibre-gl), resolved as a browser bundler does; the island file itself at the URL's line. Quiet where an app
 *  module of the island hands the library its file (maplibregl.setWorkerUrl, pdf.js' workerSrc). */
export function webIslandPackageFindings(dir: string, sources: Map<string, string>, web: Set<string>): CheckFinding[] {
  const findings: CheckFinding[] = [];
  if (!web.size) return findings;
  const tsconfig = path.join(dir, 'tsconfig.json');
  const resolver = new ResolverFactory({ conditionNames: ['browser', 'import', 'module', 'default'], mainFields: ['browser', 'module', 'main'],
    extensions: ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs'], ...(fs.existsSync(tsconfig) ? { tsconfig: { configFile: tsconfig, references: 'auto' as const } } : {}) });
  const modules = new Map<string, { deps: string[]; varUrl: number; hands: boolean }>();
  const read = (file: string) => {
    let m = modules.get(file);
    if (m) return m;
    let code = sources.get(file);
    if (code === undefined) { try { code = fs.readFileSync(file, 'utf8'); } catch { code = ''; } }
    const parsed = readModule(file, code);
    const deps = parsed.specifiers.flatMap((x) => { const r = resolver.sync(path.dirname(file), x).path; return r && /\.[cm]?[jt]sx?$/.test(r) ? [r] : []; });
    const pkg = packageOf(file) !== null;
    m = { deps, varUrl: parsed.varUrl, hands: !pkg && /\b(?:setWorkerUrl|workerSrc|workerUrl|WORKER_URL)\b/.test(code) };
    modules.set(file, m);
    return m;
  };
  const found = new Map<string, CheckFinding>();
  for (const island of web) {
    const code = sources.get(island);
    if (!code) continue;
    // each of the island file's own imports, and what it reaches (the island's other imports and web islands not again)
    const reached = new Map<string, { line: number }>();
    const seen = new Set<string>([island]);
    const self = read(island);
    let hands = self.hands;
    if (self.varUrl >= 0) reached.set(posix(path.relative(dir, island)), { line: lineAt(code, self.varUrl) });
    const own = new Set(readModule(island, code).specifiers);
    for (const m of code.matchAll(SPECIFIERS)) {
      if (!own.has(m[1])) continue;
      const start = resolver.sync(path.dirname(island), m[1]).path;
      if (!start || !/\.[cm]?[jt]sx?$/.test(start)) continue;
      const queue = [start];
      for (const f of queue) {
        if (seen.has(f) || (f !== start && web.has(f)) || seen.size > 5000) continue;
        seen.add(f);
        const mod = read(f);
        hands ||= mod.hands;
        const pkg = mod.varUrl >= 0 ? packageOf(f) ?? posix(path.relative(dir, f)) : null;
        if (pkg && !reached.has(pkg)) reached.set(pkg, { line: lineAt(code, m.index) });
        queue.push(...mod.deps);
      }
    }
    if (hands) continue;
    const rel = posix(path.relative(dir, island));
    for (const [pkg, { line }] of reached) {
      const known = found.get(pkg);
      if (known) { (known.more ??= []).push({ file: rel, line }); continue; }
      const f: CheckFinding = { file: rel, line, area: 'library', what: `${pkg} in a web island (a file's URL from a template and a variable holding import.meta.url)`,
        status: 'partial', consequence: 'Next\'s bundler ships the files such a URL can name (`new URL(`./${name}`, base)`, base = import.meta.url); the web islands ship them only for `new URL(<literal or template>, import.meta.url)` or a literal against the variable, so the worker / wasm does not load there (maplibre-gl 6\'s own lookup fails in Chrome too: give it setWorkerUrl)',
        fix: 'build the URL against import.meta.url itself (`new URL(`./${name}`, import.meta.url)`), or hand the library its file: `maplibregl.setWorkerUrl(new URL(\'maplibre-gl/dist/maplibre-gl-worker.mjs\', import.meta.url).href)`',
        source: 'docs/LIMITS.md (web islands: import.meta.url)' };
      found.set(pkg, f);
      findings.push(f);
    }
  }
  return findings;
}

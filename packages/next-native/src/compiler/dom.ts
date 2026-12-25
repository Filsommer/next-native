// Which client components need a browser DOM (SPEC §12). Every module of the islands graph is scanned (its AST) for
// DOM globals (`document`, `ResizeObserver`…), DOM-node APIs called on refs (`getBoundingClientRect`, `ownerDocument`…)
// and react-dom APIs the native shim cannot provide (`createPortal`, `react-dom/client`). A global the module also
// tests for (`typeof document`, `window.document && …`, `if (window.ResizeObserver)`) counts as guarded: SSR-safe code
// takes its no-DOM path in an island too (`typeof document` is "undefined" there). A bare `document` in a test
// (`if (document)`, `document?.x`) is a use: an undeclared global throws there. Each DOM-dependent module is reported with its import chain from a client component; the island
// that falls back to a web island is the deepest app module with "use client" on that chain.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import { bindings, type Node as BindingNode } from './bindings.ts';
import { styleTextCalls } from './style-text.ts';
import { moduleRules } from './module-rules.ts';
import { isNativeCopy, moduleKey } from './client-modules.ts';
import { expandedExports, exportReach, hostlessEffects, summarize, withoutRanges, type ModuleSummary } from './dom-exports.ts';
import { exportNames } from './server-actions.ts';
import { LITE, PARTIAL } from '../runtime/web/document-members.js';
import type { DomConfig } from './config.ts';
import { isPlatformImport } from './package-name.ts';

/** What one module uses: `apis` need a DOM, `guarded` are globals it checks with `typeof` first, `events` are used
 *  only inside inline event handlers (`onClick={(e) => e.currentTarget.parentElement?.querySelector("input")?.focus()}`). */
export interface DomUse { apis: string[]; guarded: string[]; events?: string[]; at?: Record<string, number[]>; eager?: number[];
  /** a CommonJS module whose exports only exist with a `document` (cjsNeedsDocument): the build has its stub */
  folded?: boolean }

/** A DOM-dependent module reached from an island. Paths are project-relative, packages by name. */
export interface DomFinding {
  /** registry key of the island that falls back ("[project]/app/chart.tsx") */
  boundary: string;
  /** client component → … → `module`; package files collapse to the package name */
  chain: string[];
  module: string;
  apis: string[];
  /** the boundary's exports that need a DOM (dom-exports.ts), when only some do: the others stay native */
  exports?: string[];
}

/** Filled by the scan plugin during a build: each module's DOM uses and imports; with `exports` (the build whose findings
 *  decide the web islands; not the rebuild with their proxies, nor the dev engine), for the modules that can reach a DOM
 *  use what dom-exports.ts follows: their top-level structure, where their uses are (`at`: api → top-level statements)
 *  and what their specifiers resolved to. */
export interface DomScan {
  uses: Map<string, DomUse>; graph: Map<string, string[]>; summaries: Map<string, ModuleSummary>; at: Map<string, Record<string, number[]>>;
  resolved: Map<string, Map<string, string>>; exports: boolean;
  /** the bindings a summarized module renders as JSX element types (`Button`, `motion.div`): islands.ts webTags */
  jsx: Map<string, string[]>;
  /** modules with effects of components that render no element of their own (dom-exports.ts hostlessEffects): their
   *  summary and DOM uses (`at`) without those effects, what domFindings' render reach reads */
  render: Map<string, ModuleSummary>; renderAt: Map<string, Record<string, number[]>>;
  /** set by domFindings: module → the DOM uses only such effects reach; their effects are guarded natively
   *  (islands.ts effectGuards, runtime/effect-guard.js) */
  guarded: Map<string, string[]>;
  hints: Map<string, { reason: string; fix: string }>;
}
export const newScan = (exports = false): DomScan => ({ uses: new Map(), graph: new Map(), summaries: new Map(), at: new Map(), resolved: new Map(), exports, jsx: new Map(),
  render: new Map(), renderAt: new Map(), guarded: new Map(), hints: new Map() });

// an element's type in JSX (`<Button`, `<motion.div`: a capital or a member chain; not a generic's `useState<T>`, whose
// `<` follows a name) or compiled (`jsx(Button, …)`, `_jsxs(motion.div, …)`, `createElement(X, …)`)
const JSX_TYPE = /(?:(?<![\w$)\].])<\s*([A-Z][\w$]*(?:\.[A-Za-z_$][\w$]*)*|[a-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)(?=[\s/>])|\b(?:_?jsxs?|_?jsxDEV|createElement)\(\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*[,)])/g;
/** The identifiers (and member chains) a module renders as element types. */
export const jsxTypes = (code: string) => [...new Set([...code.matchAll(JSX_TYPE)].map((m) => m[1] ?? m[2]))];

// (ResizeObserver, IntersectionObserver, a ref's geometry — getBoundingClientRect, client/offset/scroll sizes,
// scrollIntoView —, getComputedStyle of an element and `new Image()` preloading are web APIs islands have:
// web/observers.js, forms.js, web/computed-style.js, web/image.js; so is getComputedStyle of <html> / <body>: the
// shown page's root, with its custom properties; and MutationObserver on the islands' elements and document-lite:
// web/mutation-observer.js)
// (Worker / SharedWorker: no workers in the native JS runtime; a web island's WebView has them: web-realtime-apis)
export const DOM_GLOBALS = new Set(['document', 'Element', 'Node', 'NodeList', 'ShadowRoot',
  'CanvasRenderingContext2D', 'OffscreenCanvas', 'Path2D', 'DOMParser', 'DOMRect',
  'DOMMatrix', 'DOMMatrixReadOnly', 'customElements', 'getSelection', 'FontFace', 'Worker', 'SharedWorker', 'DataTransfer']);
const ELEMENT_CLASS = /^(HTML|SVG)\w*Element$/;
// members only DOM nodes (or react-dom) have; read on a ref they mean the component expects a DOM element
// (querySelector/All, closest and appendChild of an element the island rendered are host instance members: forms.js;
// `document.querySelector(All)` of any selector is document-lite's: web/document-members.js)
// (`ownerDocument` / `getRootNode()` are document-lite, its `defaultView` the window with the DOM classes, `offsetParent`
// a host instance member: dom-element.js, forms.js, web/document.js; what is read on the document they return, or on a
// name bound once to one, is checked as `document.x` is: OWNER_CHAIN, docReads)
// (`setPointerCapture`: the capture calls are island members (dom-element.js); since touch-action (2026-11-16) a touch on
// a box whose `touch-action` rules out the pan keeps its pointer events to the lift, as in Chrome, where a capture
// slider needs `touch-action: none` too (ndlm-skeptic's ref slider stopped at the slop before it: native 2 %, Chrome
// 76 %); ui-sdk-native-gaps took it off this list: UI SDK's slider / rating on both twins)
// (`getElementById`: natively only document-lite has it, whatever object names it: `doc.getElementById(id)` of a
// document passed in, UI SDK's writeStyle; a DocumentFragment or ShadowRoot that would have it needs a DOM use to exist)
// (`getElementsByClassName`: a live collection of a host instance's descendants, forms.js; recharts-native. Elements
// have `getElementsByTagName` too, but it stays here: snippets call it on a document held in a name (Clarity's
// `l.getElementsByTagName("script")[0].parentNode.insertBefore(…)`), which document-lite cannot serve)
export const DOM_MEMBERS = new Set([
  'getContext', 'getElementsByTagName',
  'createElementNS', 'createTextNode', 'insertAdjacentHTML', 'innerHTML',
  'attachShadow', 'contentWindow', 'createPortal', 'findDOMNode']);
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self']);
const SOURCE_FILE = /\.(tsx|jsx)$/; // component modules
/** `document.x` that islands have without a DOM, for every use (runtime/web/document-members.js, the table document-lite
 *  is checked against; the islands bundle rewrites them) */
export const DOCUMENT_MEMBERS: readonly string[] = LITE.document;
/** What islands have on the document a node's `ownerDocument` / `getRootNode()` returns (document-lite): its members, and
 *  `body` (an element whose own members the scan does not follow there); `x.ownerDocument.createElement("div")` is a
 *  use of `document.createElement` */
// (`host`: a ShadowRoot's, read after a shadow-root test (`isShadowRoot(root) ? root.host : null`, react-aria, Base UI's
// tabbable); a document has none: undefined, as in Chrome)
const OWNER_CHAIN = new Set([...DOCUMENT_MEMBERS, 'body', 'host', 'styleSheets', 'createTextNode']);
/** DOM interface objects document-lite's `defaultView` has (`win.HTMLElement` for instanceof): its other DOM globals
 *  (`win.getSelection`) are uses as `window.getSelection` is */
const VIEW_CLASS = /^(?:(?:HTML|SVG)\w*Element|Element|Node|Text|Document|DocumentFragment|ShadowRoot|CharacterData|document)$/;
/** What document-lite's `document.head` has: its elements, read-only (adding to it needs a DOM; a run-time `<style>` goes in) */
const HEAD_MEMBERS = new Set(LITE.head);
/** `Node.<constant>` (node types, DOCUMENT_POSITION_* of compareDocumentPosition): numbers in the islands bundle
 *  (islands.ts defines them), no DOM use */
export const NODE_CONSTANTS: Record<string, number> = { ELEMENT_NODE: 1, ATTRIBUTE_NODE: 2, TEXT_NODE: 3, CDATA_SECTION_NODE: 4,
  PROCESSING_INSTRUCTION_NODE: 7, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_TYPE_NODE: 10, DOCUMENT_FRAGMENT_NODE: 11,
  DOCUMENT_POSITION_DISCONNECTED: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_CONTAINS: 8,
  DOCUMENT_POSITION_CONTAINED_BY: 16, DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC: 32 };
/** The DOM interface objects islands have as globals (runtime/web/index.js, forms.js domClass: `x instanceof
 *  getWindow(x).Node` where getWindow falls back to the global); the islands build folds `typeof <name>` to "undefined"
 *  as it does `typeof document`, so feature tests keep their no-DOM path */
export const DOM_INTERFACES = ['Node', 'Element', 'Text', 'Document', 'HTMLElement', 'SVGElement', 'SVGSVGElement', 'HTMLHtmlElement', 'HTMLBodyElement',
  'HTMLDivElement', 'HTMLAnchorElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLImageElement',
  'HTMLIFrameElement'];
/** element classes whose `prototype` islands' globals give (runtime forms.js domClass: the island elements' prototype):
 *  only these; `HTMLDialogElement.prototype` & co. are unknown globals natively (ui-sdk-real-core-fix) */
const PROTO_CLASSES = new Set(DOM_INTERFACES);
/** `document.x` islands have in one form only, rewritten by the islands build where written so (downloadLinks):
 *  `document.createElement("a")`, `document.body.appendChild(x)` / `.removeChild(x)` (a download link), a measuring
 *  `createElement("span" | "div")` and d3's transform-reading `createElementNS(SVG, "g")` (liteElement), a run-time
 *  `<style>`'s text node (`createTextNode`, styleTextCalls) */
const DOCUMENT_FORMS = ['createElement', 'createElementNS', 'createTextNode', 'styleSheets', 'body'];
/** a member document-lite does not have at all (web/document.js: LITE and PARTIAL are all it has; dom.test checks both) */
const LITE_MEMBERS = new Set([...LITE.document, ...PARTIAL.document]);
const LITE_LACKS = (member: string) => !LITE_MEMBERS.has(member) && !(member in Object.prototype);
/** What document-lite's measuring `<span>` / `<div>` has (runtime/web/document.js measureElement), and its SVG `<g>`
 *  (svgTransformElement). */
const MEASURE_MEMBERS = new Set(['style', 'textContent', 'innerText', 'innerHTML', 'setAttribute', 'getAttribute', 'hasAttribute', 'removeAttribute',
  'id', 'className', 'dataset', 'getBoundingClientRect', 'getClientRects', 'offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight', 'scrollWidth',
  'scrollHeight', 'remove', 'parentNode', 'parentElement', 'isConnected', 'ownerDocument', 'nodeType', 'tagName', 'localName', 'nodeName']);
const SVG_G_MEMBERS = new Set(['setAttribute', 'getAttribute', 'removeAttribute', 'transform']);
/** What document-lite's `<canvas>` has (runtime/web/document.js contextlessCanvas): no 2D context (getContext gives
 *  null, as a browser's canvas does for a context it cannot make), so it only counts where the code checks for that. */
const CANVAS_MEMBERS = new Set(['width', 'height', 'style', 'getContext', 'toBlob', 'toDataURL', 'setAttribute', 'getAttribute', 'removeAttribute', 'remove']);
/** Whether the element a `document.createElement("span" | "div")` (`svg`: `createElementNS(SVG, "g")`) call makes is one
 *  document-lite has: bound to a name (`el = …`, `const el = …`) that the enclosing function `scope` (its text) uses
 *  only through that element's members and passes to nothing but `document.body.appendChild` / `.removeChild`; a
 *  measuring element sets its text and reads its geometry (recharts' getStringSize), the `<g>` reads its
 *  `transform.baseVal` (d3-interpolate). A portal's container, a node put elsewhere, stays a DOM use. */
function liteElement(parent: Node | null, key: string, scope: string, svg: boolean | 'canvas'): boolean {
  const bound = parent?.type === 'VariableDeclarator' && key === 'init' ? name(parent.id)
    : parent?.type === 'AssignmentExpression' && key === 'right' && parent.operator === '=' ? name(parent.left) : null;
  if (!bound) return false;
  const id = bound.replace(/\$/g, '\\$');
  const members = [...scope.matchAll(new RegExp(`(?<![\\w$.])${id}\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))].map((m) => m[1]);
  if (!members.every((m) => (svg === 'canvas' ? CANVAS_MEMBERS : svg ? SVG_G_MEMBERS : MEASURE_MEMBERS).has(m))) return false;
  const passed = scope.match(new RegExp(`[(,]\\s*${id}\\s*[,)]`, 'g'))?.length ?? 0;
  const toBody = scope.match(new RegExp(`(?:document|__nnDocument)\\.body\\.(?:appendChild|removeChild)\\(\\s*${id}\\s*\\)`, 'g'))?.length ?? 0;
  if (passed !== toBody || new RegExp(`(?<![\\w$.])(?:return\\s+${id}\\b|[\\w$]+\\s*=\\s*${id}\\s*[;,\\n)])`).test(scope)) return false;
  if (svg === 'canvas') {
    // each context it asks for is bound to a name whose first use is a null test that throws or rejects
    // (`if (!ctx) { reject(new Error(…)); return; }`: streamdown's PNG export), so natively the code fails as written
    // for a canvas without a 2D context; a fallback (`if (!ctx) return 0`, `if (ctx) {…}`, `ctx?.`) would be a wrong
    // answer, a test after a use a TypeError, a context used on the spot (`c.getContext("2d").fillRect(…)`) one too
    const asked = [...scope.matchAll(new RegExp(`(?<![\\w$.])${id}\\s*\\.\\s*getContext\\s*\\(`, 'g'))].length;
    const ctxs = [...scope.matchAll(new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]*)\\s*=\\s*${id}\\s*\\.\\s*getContext\\s*\\([^)]*\\)\\s*[;,]?`, 'g'))];
    return asked > 0 && ctxs.length === asked && ctxs.every((m) => failsWithout(scope.slice(m.index + m[0].length), m[1].replace(/\$/g, '\\$')));
  }
  if (svg) return new RegExp(`(?<![\\w$.])${id}\\s*\\.\\s*transform\\s*\\.\\s*baseVal\\b`).test(scope);
  return new RegExp(`(?<![\\w$.])${id}\\s*\\.\\s*(?:textContent|innerText|innerHTML)\\s*=(?!=)`).test(scope)
    && members.some((m) => /^(?:getBoundingClientRect|getClientRects|offset|client|scroll)/.test(m));
}
/** Whether the first use of `c` in `rest` (the code after its binding) is `if (!c)` / `if (c == null)` (`=== null`,
 *  `== undefined`, `=== undefined`) whose branch throws, or hands an Error to a function (`reject(new Error(…))`, not
 *  `console.error`) and returns */
function failsWithout(rest: string, c: string): boolean {
  const first = new RegExp(`(?<![\\w$.])${c}(?![\\w$])`).exec(rest);
  const test = new RegExp(`if\\s*\\(\\s*(?:!\\s*${c}|${c}\\s*(?:===?\\s*null|===?\\s*undefined|==\\s*void 0|===\\s*void 0))\\s*\\)\\s*`).exec(rest);
  if (!first || !test || first.index < test.index || first.index > test.index + test[0].length) return false;
  const at = test.index + test[0].length;
  let end = at;
  if (rest[at] === '{') for (let depth = 0; end < rest.length; end++) {
    if (rest[end] === '{') depth++;
    else if (rest[end] === '}' && --depth === 0) break;
  }
  else end = rest.slice(at).search(/[;\n}]|$/) + at;
  const branch = rest.slice(at, end + 1);
  return /(?<![\w$.])throw\b/.test(branch)
    || (/(?<![\w$.])[\w$]+\s*\(\s*new\s+\w*Error\b|\breject\s*\(/.test(branch) && /(?<![\w$.])return\b/.test(branch));
}
/** What document-lite's `document.documentElement` (and `document.scrollingElement`, the same) has: the theme's class
 *  and attributes, the page's scroll position and sizes, and its own event listeners on every event's path
 *  (runtime/web/document.js, web/window.js) */
const ROOT_MEMBERS = new Set(LITE.documentElement);
const ROOTS = ['documentElement', 'scrollingElement'];
/** What document-lite's `document.body` has besides a download link's appendChild/removeChild (runtime/web/document.js) */
const BODY_MEMBERS = /^(id|classList|className|style|scrollTop|scrollLeft|setAttribute|getAttribute|removeAttribute|hasAttribute|toggleAttribute|dataset|addEventListener|removeEventListener|dispatchEvent)$/;
/** Its members as the islands build rewrites them (downloadLinks), optional chains too (`document.body?.classList`, as
 *  the scan reads them: Edge's theme sync threw natively, dom-scan-matches-lite) */
const BODY_REWRITE = /(?<!#)\b(?:window\.)?document\??\.body(\??\.)(id|classList|className|style|scrollTop|scrollLeft|setAttribute|getAttribute|removeAttribute|hasAttribute|toggleAttribute|dataset|innerHTML|outerHTML|addEventListener|removeEventListener|dispatchEvent)\b/g;
/** Reading `innerHTML` / `outerHTML`: native serializes the element's tree (an island's element, a page element,
 *  document-lite's <html> / <body> / <head>: forms.js, web/document.js, DOM/NNHTMLSerializer); writing markup into one
 *  (`=`, `+=`; `outerHTML` at all) still needs a DOM (`el.innerHTML = "1,234"` without markup excepted: textOnlyHTML) */
const HTML_READS = new Set(['innerHTML', 'outerHTML']);
const htmlWrite = (parent: Node | null, key: string, patterns?: WeakSet<Node>) => (parent?.type === 'AssignmentExpression' && key === 'left')
  || parent?.type === 'UpdateExpression'
  // a destructuring target (`[el.innerHTML] = a`, `({ h: el.innerHTML } = o)`, `[el.innerHTML = d] = a`, `...el.innerHTML`)
  // and a for-in / for-of head (`for (el.innerHTML of list)`) write it too
  || parent?.type === 'ArrayPattern' || parent?.type === 'RestElement' || (parent?.type === 'AssignmentPattern' && key === 'left')
  || ((parent?.type === 'ForOfStatement' || parent?.type === 'ForInStatement') && key === 'left')
  || (parent?.type === 'Property' && key === 'value' && !!patterns?.has(parent));
// packages that check for a DOM in ways the scan cannot follow and take their no-DOM path in islands (as in React
// Native): react-hook-form (`isWeb`, from typeof window/document), Sentry (`WINDOW.HTMLElement`, try/catch probes),
// posthog-js (`globalThis.document` read into a variable and null-checked); and packages whose DOM uses their React
// components never reach (run natively on both platforms): react-transition-group
// (findDOMNode only without nodeRef, gone from React 19's react-dom; ownerDocument in a dev propTypes validator),
// prism-react-renderer and react-syntax-highlighter (Prism's highlightElement innerHTML: they render tokens with React);
// jszip and localforage (the bundled `immediate` microtask polyfill calls `createTextNode` where a MutationObserver
// exists, which islands have: it is evaluated only without a native Promise, lie's polyfill path): run natively (axios is not here: 1.x takes its
// browser path natively, axiosBrowserEnv, and needs no DOM there; §8). @simplewebauthn/browser (Better Auth's passkey
// plugin, passkey apps): its one DOM read, `document.querySelectorAll("input[autocomplete$='webauthn']")`, is
// startAuthentication's autofill path, after browserSupportsWebAuthnAutofill(), which is false natively (no conditional
// mediation): it throws first, as in a browser without autofill. The versions verified (this
// list, LAYOUT_GAPS, FUNCTION_GAPS): verified.ts, `next-native check` warns outside them (exact-rules).
export const DOM_OPTIONAL = /^(react-hook-form|posthog-js|@sentry\/[\w-]+|react-transition-group|prism-react-renderer|react-syntax-highlighter|refractor|jszip|localforage|@simplewebauthn\/browser)$/;
// DOM uses a review of the module found native-safe (ui-sdk-native-gaps): what document-lite answers as the code needs,
// or what only an option the library's docs never set reaches (natively that option then fails with an error naming
// the DOM use). UI SDK (@ui-sdk/core, through its renderer every part reaches every module):
//   lists/listbox-parts.js, trigger-menu/trigger-menu-parts.js: `createDocumentFragment` only for an Empty part's
//     `stash` prop.
const REVIEWED_USES: [RegExp, string[]][] = [
  [/[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/](foundation[\\/]lists[\\/]listbox-parts|components[\\/]trigger-menu[\\/]trigger-menu-parts)\.js$/, ['document.createDocumentFragment']],
];
// UI SDK's popups on the real @ui-sdk/core (ui-sdk-real-core's trial: NN_UI_SDK_SHIMS=0, the shims off): platform.js
// portals into `document.body` only without the top layer (islands' elements have the Popover API: HTMLElement.prototype.showPopover); position.js makes a Range only for an anchor with
// `display: contents`; frame-guards.js
// makes its focus guards only when an <iframe> inside a trapping popup takes focus (iframes are web islands
// natively); popup.js / sheet-pointer.js read the document's selection (document-lite's: none) to restore a caret
// and on a mouse drag of a sheet; listbox-search.js makes `<mark>`s only for a searchable list's highlights;
// sheet-scroll-snap.js makes its snap markers only for a popup presented as a bottom sheet on a coarse pointer (natively
// that fails, naming createElement: shadcn's Drawer / Sheet keep their shims).
const REAL_CORE_USES: [RegExp, string[]][] = [
  [/[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/]foundation[\\/]platform[\\/]platform\.js$/, ['document.body']],
  [/[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/]foundation[\\/]platform[\\/]position\.js$/, ['document.createRange']],
  [/[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/]foundation[\\/](popups[\\/](frame-guards|sheet-scroll-snap)|lists[\\/]listbox-search)\.js$/, ['document.createElement']],
  [/[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/]foundation[\\/]popups[\\/](popup|sheet-pointer)\.js$/, ['document.getSelection']],
];
// packages whose islands would run natively but lay out wrongly there, kept web islands with the reason (the dev
// panel's `why`) until the native layout gap is closed
// (file, a marker of its code for the scan's prefilter, the reason)
// (none now: react-day-picker's table in a `w-fit` root lays out natively since native-calendar-tables)
// And packages whose DOM members islands now have (npm-dom-lite-members) but whose main interaction still needs what
// native does not do: zag-js machines (@ark-ui/react, park-ui) act on a trigger's click only in their `focused` state, which
// a tap reaches in Chrome (it focuses a tapped button) but not natively (taps do not focus: NNFocus).
const LAYOUT_GAPS: [RegExp, string, string][] = [
  [/[\\/]node_modules[\\/]@zag-js[\\/]react[\\/]dist[\\/]machine\.m?js$/, 'useMachine', 'a zag-js machine (its click handling waits for the focus a tap gives a button in Chrome; native taps do not focus)'],
  // react-colorful (the demo's color field): the same, and its pickers are drags; re-resizable (full-calendar's event
  // resize): its handle is a drag. Native ends a touch's pointer events at the slop (SPEC §14 ⬜)
  [/[\\/]node_modules[\\/]react-colorful[\\/]/, 'colorful', 'a stylesheet inserted at run time (a <style> element) and pickers that are drags past the touch slop'],
  [/[\\/]node_modules[\\/]re-resizable[\\/]/, 'Resizable', 'a resize handle that is a drag past the touch slop'],
  // react-virtuoso: natively it renders every item (its range jumps from the first item to all of them although its
  // reads of the item and the viewport, 24 and 400 px, are Chrome's), so 64+ of them become native's own virtual list
  // (npm-dom-lite-members §3; virtual-lists-on-demand §5: unbuilt rows now measure right, the jump remains)
  [/[\\/]node_modules[\\/]react-virtuoso[\\/]/, 'virtuoso', 'a range that renders every item natively (virtual-lists-on-demand §5)'],
  // UI SDK (ui-sdk-native-gaps): native since run-time <style> and MutationObserver, but its slider's thumbs sit off
  // their values and its rating's stars (a ::before gradient with a var() direction under a var() SVG mask) draw nothing
  [/[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/]components[\\/]slider[\\/]slider\.js$/, 'createSliderController', 'a slider whose thumbs natively sit off their values (UI SDK)'],
  [/[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/]components[\\/]rating[\\/]rating\.js$/, 'createRatingController', 'rating stars drawn by a ::before gradient under an SVG mask, which native does not draw (UI SDK)'],
  // Stripe (broken-libs-fix): Stripe.js is a script loadStripe adds from js.stripe.com at run time (its DOM uses are behind
  // `typeof window` checks, so they read as guarded) and every Elements field (<CardElement>, <PaymentElement>…) is a
  // cross-origin iframe it mounts into the <div> react-stripe-js renders. Natively loadStripe gives null and the field
  // stays an empty box, with no error: the whole packages are a DOM use, so Elements and its fields share one web island.
  [/[\\/]node_modules[\\/]@stripe[\\/]react-stripe-js[\\/]dist[\\/]/, 'Stripe', 'Stripe Elements (Stripe.js mounts each field as a cross-origin iframe from js.stripe.com)'],
  [/[\\/]node_modules[\\/]@stripe[\\/]stripe-js[\\/]dist[\\/]/, 'stripe', 'Stripe.js (a script from js.stripe.com, which only a browser loads)'],
];
// Functions of a package whose main interaction needs what native does not deliver (file, the function, the reason): a
// module keeping one after tree-shaking needs a DOM, the package's other exports stay native (the use is the function's
// top-level statement: dom-exports.ts). floating-ui's useDismiss closes on a press outside, a `pointerdown` listener on
// the node's document: document / window listeners get no pointer, click or key event natively (ndlm-skeptic: popovers
// stay open; its web island closes them).
const FUNCTION_GAPS: [RegExp, string, string][] = [
  [/[\\/]node_modules[\\/]react-hotkeys-hook[\\/]/, 'useHotkeys', 'useHotkeys needs document keyboard events (only keys typed inside this WebView reach it)'],
  [/[\\/]node_modules[\\/]@floating-ui[\\/]react[\\/]dist[\\/]/, 'useDismiss', 'useDismiss (an outside press: document listeners get no pointer events natively)'],
];
export const REACT_DOM_UNSUPPORTED = new Set(['createPortal', 'findDOMNode', 'render', 'hydrate', 'unmountComponentAtNode']);
const REACT_DOM_ENTRIES = new Set(['react-dom/client', 'react-dom/server', 'react-dom/test-utils']);
// Embla in islands is the native carousel (runtime/shims/embla.js): these plugins run on it (auto-scroll is a shim of its
// own); the others drive Embla's engine (fade, wheel gestures…): their package's modules count as a DOM use, so the
// island importing one is a web island (domScan's buildEnd)
export const EMBLA_NATIVE = new Set(['embla-carousel', 'embla-carousel-react', 'embla-carousel-autoplay', 'embla-carousel-auto-scroll', 'embla-carousel-class-names', 'embla-carousel-reactive-utils']);
export const EMBLA_ENGINE_USE = "Embla's engine (no native carousel)";
/** Whether `id` is a module of an Embla plugin that drives Embla's engine. */
export function emblaEnginePlugin(id: string): boolean {
  const m = /[\\/]node_modules[\\/](embla-carousel-[\w-]+)[\\/](?!.*node_modules[\\/])/.exec(id);
  return !!m && !EMBLA_NATIVE.has(m[1]);
}
const HINT = new RegExp(`\\b(${[...DOM_GLOBALS, ...DOM_MEMBERS, 'animate', 'outerHTML', 'ownerDocument', 'getRootNode', 'defaultView', '__nnDocument'].join('|')}|(HTML|SVG)\\w*Element)\\b|react-dom`);
const SCAN_HINT = new RegExp(`${HINT.source}|${[...LAYOUT_GAPS, ...FUNCTION_GAPS].map(([, marker]) => marker).join('|')}`);
const STUB = '\0nn-dom:';

type Node = { type: string; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
const name = (n: unknown) => (isNode(n) && n.type === 'Identifier' ? (n.name as string) : null);
const isDomGlobal = (s: string | null): s is string => s !== null && (DOM_GLOBALS.has(s) || ELEMENT_CLASS.test(s));
/** `undefined`, `void 0` */
const undef = (n: unknown) => isNode(n) && (name(n) === 'undefined' || (n.type === 'UnaryExpression' && n.operator === 'void'));
const isNull = (n: unknown) => isNode(n) && n.type === 'Literal' && n.value === null && n.raw === 'null';
/** `document.getElementsByTagName("script")` (a string or a template without expressions, any case) */
const scriptsCall = (call: Node) => {
  const a = (call.arguments as Node[])[0];
  const text = a && (a.type === 'Literal' || a.type === 'StringLiteral') ? a.value
    : a?.type === 'TemplateLiteral' && !(a.expressions as Node[]).length ? ((a.quasis as Node[])[0].value as { cooked: string }).cooked : null;
  return typeof text === 'string' && text.toLowerCase() === 'script';
};
/** `x === null` / `x !== null` (either order): x, else null */
const strictNull = (n: unknown) => isNode(n) && n.type === 'BinaryExpression' && /^[!=]==$/.test(n.operator as string)
  ? (isNull(n.left) ? n.right : isNull(n.right) ? n.left : null) : null;
/** `x.ownerDocument` (`x?.ownerDocument`) or `x.getRootNode()`: document-lite in islands */
const ownerChain = (n: unknown): boolean => {
  let o = n;
  while (isNode(o) && (o.type === 'ChainExpression' || o.type === 'ParenthesizedExpression')) o = o.expression;
  if (isNode(o) && o.type === 'MemberExpression' && !o.computed && name(o.property) === 'ownerDocument') return true;
  // `el.getRootNode()`, and a library's own `getRootNode()` (zag-js' scope: `props.getRootNode?.() ?? document`)
  if (!isNode(o) || o.type !== 'CallExpression' || !isNode(o.callee)) return false;
  let c: unknown = o.callee;
  while (isNode(c) && (c.type === 'ChainExpression' || c.type === 'ParenthesizedExpression')) c = c.expression;
  return name(c) === 'getRootNode' || (isNode(c) && c.type === 'MemberExpression' && !c.computed && name(c.property) === 'getRootNode');
};
/** Whether an expression provably evaluates to a string without "<" (or a number, or null), which `innerHTML = x`
 *  parses into one text node: string and template literals without "<" (their expressions text-only too), numbers
 *  (arithmetic other than `+`, unary `-` / `+`, `Math.*()` calls), concatenations and conditionals of such. What depends
 *  on run time (countup.js' `el.innerHTML = this.formattingFn(v)`, whose prefix / suffix options may hold markup) is not. */
export const textOnlyHTML = (n: unknown): boolean => {
  if (!isNode(n)) return false;
  switch (n.type) {
    case 'Literal': return typeof n.value === 'number' || n.value === null || (typeof n.value === 'string' && !n.value.includes('<'));
    case 'TemplateLiteral':
      return (n.quasis as Node[]).every((q) => !String((q.value as { cooked?: string }).cooked ?? '<').includes('<'))
        && (n.expressions as Node[]).every(textOnlyHTML);
    case 'ParenthesizedExpression': return textOnlyHTML(n.expression);
    case 'UnaryExpression': return n.operator === '-' || n.operator === '+';
    case 'BinaryExpression':
      return n.operator === '+' ? textOnlyHTML(n.left) && textOnlyHTML(n.right) : ['-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>'].includes(n.operator as string);
    case 'ConditionalExpression': return textOnlyHTML(n.consequent) && textOnlyHTML(n.alternate);
    case 'CallExpression': {
      const c = n.callee;
      return isNode(c) && c.type === 'MemberExpression' && !c.computed && name(c.object) === 'Math';
    }
    default: return false;
  }
};
/** The identifier a member chain starts from (`document` for `document.documentElement.classList`). */
const rootName = (n: unknown): string | null => {
  let o = n;
  while (isNode(o) && o.type === 'MemberExpression') o = o.object;
  return name(o);
};

/** `(x)`, `x?.y` (its chain), `x!`, `x as T`: the expression itself */
const unwrap = (n: unknown): unknown => {
  let o = n;
  while (isNode(o) && /^(ChainExpression|ParenthesizedExpression|TSAsExpression|TSNonNullExpression|TSSatisfiesExpression)$/.test(o.type)) o = o.expression;
  return o;
};
/** The native list contains only runtime sheets. Recognize the owner search
 *  itself, never a separate inventory read in the same function. The indexed
 *  form can cache the length, list and current sheet in local variables. */
function ownerSearch(fn: Node, read: Node): boolean {
  const block = (n: Node) => n.type === 'BlockStatement' ? n.body as Node[] : [n];
  const decls = (n?: Node) => n?.type === 'VariableDeclaration' ? n.declarations as Node[] : [];
  const statements = block(fn.body as Node);
  for (const [i, loop] of statements.entries()) {
    if (loop.type !== 'ForOfStatement' && loop.type !== 'ForStatement') continue;
    const body = block(loop.body as Node);
    const check = body.at(-1);
    if (check?.type !== 'IfStatement' || check.alternate || !isNode(check.test) || check.test.operator !== '===') continue;
    const owner = check.test.left, result = block(check.consequent as Node)[0];
    if (!isNode(owner) || staticMemberKey(owner) !== 'ownerNode' || !name(check.test.right) || result?.type !== 'ReturnStatement') continue;
    if (loop.type === 'ForOfStatement') {
      const item = name(decls(loop.left as Node)[0]?.id);
      if (body.length === 1 && read === loop.right && item && name(owner.object) === item && name(result.argument) === item) return true;
      continue;
    }
    const [index, size] = decls(loop.init as Node);
    const key = name(index?.id);
    if (!key || !isNode(index.init) || index.init.value !== 0 || !isNode(loop.test) || loop.test.operator !== '<'
      || name(loop.test.left) !== key || !isNode(loop.update) || loop.update.operator !== '++' || name(loop.update.argument) !== key) continue;
    const length = size && name(size.id) === name(loop.test.right) ? size.init : loop.test.right;
    if (!isNode(length) || staticMemberKey(length) !== 'length') continue;
    const indexed = (n: unknown): n is Node => isNode(n) && n.type === 'MemberExpression' && !!n.computed && name(n.property) === key;
    if (indexed(owner.object) && indexed(result.argument)) {
      const lists = [length.object, owner.object.object, result.argument.object];
      if (body.length === 1 && lists.includes(read) && lists.every((v) => isNode(v) && staticMemberKey(v) === 'styleSheets'
        && name(v.object) && name(v.object) === name(read.object))) return true;
      continue;
    }
    // A cached list can come from the tag's root with a document fallback.
    const [list] = decls(statements[i - 1]), [sheet] = decls(body[0]);
    const id = name(list?.id), item = name(sheet?.id);
    if (body.length !== 2 || !id || !item || name(length.object) !== id || !indexed(sheet.init) || name(sheet.init.object) !== id
      || name(owner.object) !== item || name(result.argument) !== item) continue;
    const init = list.init, access = sheet.init;
    const fallback = (v: unknown): boolean => {
      const x = unwrap(v);
      if (x === read) return true;
      if (!isNode(x)) return false;
      if (x.type === 'LogicalExpression') return fallback(x.left) || fallback(x.right);
      // Transpiled nullish coalescing: null !== (tmp = root.styleSheets)
      // && void 0 !== tmp ? tmp : document.styleSheets
      if (x.type === 'ConditionalExpression') return fallback(x.test) || fallback(x.consequent) || fallback(x.alternate);
      if (x.type === 'BinaryExpression' && x.operator === '!==') return fallback(x.left) || fallback(x.right);
      return x.type === 'AssignmentExpression' && x.right === read;
    };
    if (!fallback(init)) continue;
    // Do not admit additional uses of the alias (including a later inventory read).
    const otherUse = (v: unknown): boolean => Array.isArray(v) ? v.some(otherUse) : isNode(v) &&
      (name(v) === id ? v !== list.id && v !== length.object && v !== access.object : Object.values(v).some(otherUse));
    if (!otherUse(fn.body)) return true;
  }
  return false;
}

function animationMethod(expr: unknown): Node | null {
  const member = unwrap(expr);
  return isNode(member) && member.type === 'MemberExpression' && staticMemberKey(member) === 'animate' ? member : null;
}

/** The ref in a direct `ref.current!.animate` access, including a feature test of the method. */
function animationRef(expr: unknown): string | null {
  const ref = unwrap(animationMethod(expr)?.object);
  return isNode(ref) && ref.type === 'MemberExpression' && staticMemberKey(ref) === 'current' ? name(unwrap(ref.object)) : null;
}

/** Whether taking this branch requires the tested feature to exist. */
function testsFeature(expr: unknown, positive: boolean, matches: (value: unknown) => boolean): boolean {
  const e = unwrap(expr);
  if (!isNode(e)) return false;
  if (e.type === 'UnaryExpression' && e.operator === '!') return testsFeature(e.argument, !positive, matches);
  if (e.type === 'LogicalExpression' && e.operator === (positive ? '&&' : '||'))
    return testsFeature(e.left, positive, matches) || testsFeature(e.right, positive, matches);
  if (e.type === 'BinaryExpression' && /^[!=]==?$/.test(e.operator as string)) {
    const reverse = isNode(e.left) && (e.left.type === 'Literal' || undef(e.left));
    const value = unwrap(reverse ? e.right : e.left), literal = reverse ? e.left : e.right;
    const equal = positive === (e.operator === '==' || e.operator === '===');
    if (isNode(value) && value.type === 'UnaryExpression' && value.operator === 'typeof' && isNode(literal)
      && literal.value === (equal ? 'function' : 'undefined')) return matches(value.argument);
    if (!equal && (undef(literal) || (isNull(literal) && (e.operator as string).length === 2))) return matches(value);
  }
  return positive && matches(e);
}

/** What a function returns: an arrow's expression body, else its `return` arguments (not those of nested functions). */
const returnsOf = (fn: Node): unknown[] => {
  if (!isNode(fn.body) || fn.body.type !== 'BlockStatement') return [fn.body];
  const out: unknown[] = [];
  const walk = (n: Node) => {
    if (n.type === 'ReturnStatement') { if (n.argument) out.push(n.argument); return; }
    if (/Function|Class/.test(n.type)) return;
    for (const k in n) { const v = n[k]; if (Array.isArray(v)) { for (const c of v) if (isNode(c)) walk(c); } else if (isNode(v) && k !== 'type') walk(v); }
  };
  walk(fn.body);
  return out;
};
/** `createPortal(x, target(…))` whose container is what the module's own function `target` returns: its `document.body`
 *  returns (`return t ?? document.body`, through `?:` / `??` / `||`) go to `body` (streamdown's portal target). */
function portalBodies(program: Node, body: (n: unknown) => void) {
  const fns = new Map<string, Node>();
  for (const st of program.body as Node[]) {
    const d = st.type === 'ExportNamedDeclaration' && isNode(st.declaration) ? st.declaration : st;
    if (d.type === 'FunctionDeclaration' && name(d.id)) fns.set(name(d.id)!, d);
    if (d.type === 'VariableDeclaration') for (const v of d.declarations as Node[]) if (name(v.id) && isNode(v.init) && /Function/.test(v.init.type)) fns.set(name(v.id)!, v.init);
  }
  const returned = (e: unknown): void => {
    const x = unwrap(e);
    if (!isNode(x)) return;
    if (x.type === 'ConditionalExpression') { returned(x.consequent); returned(x.alternate); } else if (x.type === 'LogicalExpression' && x.operator !== '&&') { returned(x.left); returned(x.right); } else body(x);
  };
  const walk = (n: Node) => {
    if (n.type === 'CallExpression') {
      const c = unwrap(n.callee) as Node, last = c.type === 'SequenceExpression' ? (c.expressions as Node[]).at(-1) : c;
      const into = unwrap((n.arguments as Node[])[1]) as Node | undefined;
      const fn = into?.type === 'CallExpression' ? fns.get(name(into.callee) ?? '') : undefined;
      if (fn && (name(last) ?? (isNode(last) && last.type === 'MemberExpression' ? name(last.property) : null)) === 'createPortal') for (const r of returnsOf(fn)) returned(r);
    }
    for (const k in n) { const v = n[k]; if (Array.isArray(v)) { for (const c of v) if (isNode(c)) walk(c); } else if (isNode(v) && k !== 'type') walk(v); }
  };
  walk(program);
}
/** Members whose call adds to or removes from <body>: document-lite's <body> only takes a download link, from
 *  `document.body.appendChild(a)` as written (downloadLinks); elsewhere they are no-ops natively */
const BODY_ADDS = /^(appendChild|removeChild|insertBefore|append|prepend|replaceChildren|insertAdjacentElement|insertAdjacentHTML)$/;
/** What document-lite's <body> has (runtime/web/document-members.js: BODY_MEMBERS, the page's geometry, inert tree
 *  members) and reads of its markup; others throw there */
const BODY_LITE = new Set([...LITE.body, ...HTML_READS]);
/** `<a node's document>.body.x`: a member document-lite's <body> has not, or one adding to it (BODY_ADDS) */
const bodyUse = (parent: Node | null, key: string) => {
  const m = parent?.type === 'MemberExpression' && key === 'object' && !parent.computed ? name(parent.property) : null;
  return m !== null && (BODY_ADDS.test(m) || !BODY_LITE.has(m)) ? m : null;
};

/**
 * A CommonJS / UMD module whose every `module.exports` / `exports` use sits under a `typeof document` test: lottie-web's
 * `typeof document !== "undefined" && (function (global, factory) { module.exports = factory() … })(…)`. The islands'
 * define folds that test to false, so the module would have no exports at all (an importer's `import lottie from
 * "lottie-web"` failed the build: MISSING_EXPORT); domScan makes it a DOM use with a stub instead (npm-package-build-bugs).
 */
export function cjsNeedsDocument(code: string, file: string): boolean {
  if (!/\btypeof\s+document\b/.test(code) || !/\b(module\.exports|exports)\b/.test(code)) return false;
  const parsed = parseSync(file.replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  if (parsed.errors.length) return false;
  const body = (parsed.program as unknown as { body: Node[] }).body;
  if (body.some((st) => /^(Import|Export)/.test(st.type))) return false; // ESM: its exports are not under a test
  const bare = (n: Node): Node => (n.type === 'ParenthesizedExpression' ? bare(n.expression as Node) : n);
  const conjuncts = (n: Node): Node[] => {
    const b = bare(n);
    return b.type === 'LogicalExpression' && b.operator === '&&' ? [...conjuncts(b.left as Node), ...conjuncts(b.right as Node)] : [b];
  };
  const testsDocument = (n: Node) => {
    if (n.type !== 'BinaryExpression' || !['!==', '!='].includes(n.operator as string)) return false;
    const [a, b] = [bare(n.left as Node), bare(n.right as Node)];
    const isTypeof = (x: Node) => x.type === 'UnaryExpression' && x.operator === 'typeof' && name(bare(x.argument as Node)) === 'document';
    const isUndef = (x: Node) => x.type === 'Literal' && x.value === 'undefined';
    return (isTypeof(a) && isUndef(b)) || (isTypeof(b) && isUndef(a));
  };
  const cjs = (n: Node) => /\b(module\.exports|exports)\b/.test(code.slice(n.start as number, n.end as number));
  let guarded = 0;
  for (const st of body) {
    if (!cjs(st)) continue;
    const test = st.type === 'ExpressionStatement' ? conjuncts(st.expression as Node).slice(0, -1)
      : st.type === 'IfStatement' && !(st.alternate && cjs(st.alternate as Node)) ? conjuncts(st.test as Node) : [];
    if (!test.some(testsDocument)) return false;
    guarded++;
  }
  return guarded > 0;
}

/** The DOM APIs a module's source uses, or null when it uses none; `statements`: with the top-level statements each
 *  use is in (`at`). */
/** Where a bare `document` value sits (`bare` of scanModule): the islands build writes `__nnDocument` there. */
export type BareDocument = { start: number; end: number; shorthand: boolean };
/** A bare `document` where it is a value kept or fallen back to (`node?.ownerDocument ?? document`, `function f(doc =
 *  document)`, `getDocument: () => document`, an argument, an initializer, a returned value). */
const valuePosition = (parent: Node, key: string) => (parent.type === 'AssignmentPattern' && key === 'right')
  || (parent.type === 'LogicalExpression' && key === 'right' && (parent.operator === '??' || parent.operator === '||'))
  || (parent.type === 'ReturnStatement' && key === 'argument') || (parent.type === 'ArrowFunctionExpression' && key === 'body')
  || (parent.type === 'VariableDeclarator' && key === 'init') || (parent.type === 'Property' && key === 'value')
  || (/^(Call|New)Expression$/.test(parent.type) && key === 'arguments')
  || (parent.type === 'ConditionalExpression' && key !== 'test') || (parent.type === 'AssignmentExpression' && key === 'right')
  // an array element (UI SDK's `[[document, ["scroll", …]], [window, ["resize"]]]` listener table), an identity
  // comparison (`(el.ownerDocument ?? document) === document`: a node's ownerDocument is document-lite natively)
  || (parent.type === 'ArrayExpression' && key === 'elements')
  || (parent.type === 'BinaryExpression' && /^[!=]==?$/.test(parent.operator as string));

/** `bare`: filled with the bare `document` values (valuePosition, not in a test) instead of counting them as uses: the
 *  islands build makes them document-lite (domScan); none when the module binds the name itself. */
export function scanModule(code: string, file: string, statements = false, bare?: BareDocument[]): DomUse | null {
  return scanDom(code, file, { statements, bare });
}

function scanDom(code: string, file: string, { statements, bare, bundled }: {
  statements?: boolean; bare?: BareDocument[]; bundled?: boolean;
}): DomUse | null {
  if (emblaEnginePlugin(file)) return { apis: [EMBLA_ENGINE_USE], guarded: [] }; // its code has no DOM use of its own
  // Helmet 3 ships both dispatchers. React 19 renders elements itself. Only the legacy writer
  // copies a script's HTML into a DOM node. Keep scanning all other writes and older releases.
  const helmet19 = /[\\/]node_modules[\\/]react-helmet-async[\\/]lib[\\/]index(?:\.esm)?\.js$/.test(file)
    && code.includes('isReact19 = major >= 19') && code.includes('createElement(React19Dispatcher,');
  const gap = LAYOUT_GAPS.find(([re]) => re.test(file));
  if (gap) return { apis: [gap[2]], guarded: [] };
  const fnGaps = FUNCTION_GAPS.filter(([re, fn]) => re.test(file) && code.includes(fn));
  if (!HINT.test(code) && !fnGaps.length) return null;
  const parsed = parseSync(file.replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  if (parsed.errors.length) return null;
  const declared = new Set<string>();
  // globals the module tests for: `typeof x`, and `window.x` in a test (`window.x?.y`, `window.x && …`, `if (window.x)`,
  // `!window.x`, `window.x ? :`). A bare `x` in those positions is no guard: an undeclared global throws there.
  const checked = new Set<string>();
  // document members the module tests for that document-lite lacks (`typeof document.elementsFromPoint !== "function"`:
  // Edge's row-hover-actions): their uses are guarded. The build writes the test on document-lite (`typeof
  // __nnDocument.x`, the bare rewrite): "undefined" there, so natively the code takes a browser's path without the
  // member. Members document-lite has (whole or in part) keep their own rules: the test would answer "function" there.
  const checkedApis = new Set<string>();
  const tests = new WeakSet<Node>(); // nodes in such a test position
  const typeofs = new WeakSet<Node>(); // operands of `typeof`
  const protoTests = new WeakSet<Node>(); // `X` of `typeof X.prototype.m` / `"m" in X.prototype` (X an element class)
  const pairedNull = new WeakSet<Node>(); // `(_a = x) === null` paired with `_a === void 0`
  const patternProperties = new WeakSet<Node>(); // properties of destructuring patterns: their values are bindings
  const textCalls = code.includes('createElement') && /createTextNode|\.sheet\b/.test(code)
    ? styleTextCalls(parsed.program as unknown as BindingNode) : undefined;
  const anchors = new WeakSet<Node>(); // `document.createElement("a" | "style")` callees: document-lite makes download links and run-time sheets
  const bodyCalls = new WeakSet<Node>(); // `document.body.appendChild(x)` / `.removeChild(x)`: `document.body` and its callee
  const liteCanvases = new Map<Node, Set<string>>(); // function -> the names it binds to document-lite's canvas (liteElement)
  // `document.<member>` the build writes as document-lite's (`__nnDocument.<member>`, the bare rewrite): `document.body` read as
  // a value its <body> answers, compared (`e.target !== document.body`) or returned as a portal's container by the module's
  // own function (`createPortal(x, target(portal))`, `target` returning `t ?? document.body`); a checked canvas's createElement
  const written = new WeakSet<Node>();
  const liteBody = (b: unknown) => {
    if (isNode(b) && b.type === 'MemberExpression' && !b.computed && name(b.property) === 'body' && ['document', '__nnDocument'].includes(name(b.object) ?? '')) {
      bodyCalls.add(b); written.add(b);
    }
  };
  // document-lite members that are only lite in one form (document-members.js PARTIAL): createElement("a"), body.appendChild/removeChild
  // (`getElementsByTagName("script")`: no scripts natively, so the loader snippet's `[0].parentNode` stays a DOM use)
  const scriptLists = new WeakSet<Node>(); // the callee of such a call
  const lite = (member: string, n: Node) => (member === 'createElement' || member === 'createElementNS' || member === 'createTextNode' || member === 'styleSheets' ? anchors.has(n)
    : member === 'body' ? bodyCalls.has(n) : member === 'getElementsByTagName' ? !scriptLists.has(n) : true);
  const handlers = new WeakSet<Node>(); // functions written as an `on*` prop (JSX attribute or, compiled, a property)
  // api -> its global (null: a member or import, nothing to test for); each use noted with its top-level statement
  let statement = -1;
  const at = new Map<string, Set<number>>();
  const eager = new Set<number>();
  let visiting = true;
  class Uses extends Map<string, string | null> {
    set(api: string, global: string | null) {
      if (statements && visiting && statement >= 0 && !fnStack.length) eager.add(statement);
      if (statement >= 0) { const s = at.get(api); if (s) s.add(statement); else at.set(api, new Set([statement])); }
      return super.set(api, global);
    }
  }
  const events = new Uses(); // uses inside those
  let inHandler = 0;
  const handler = (key: unknown, value: unknown) => {
    const k = isNode(key) && (key.type === 'Identifier' || key.type === 'JSXIdentifier') ? key.name as string : '';
    if (/^on[A-Z]/.test(k) && isNode(value) && /^(Arrow)?Function/.test(value.type)) handlers.add(value);
  };
  const allUses = new Uses();
  const bareUses: Uses[] = []; // where each bare value would have been counted (a module binding `document` counts them)
  // names bound to document-lite's <html> (`const root = document.documentElement; root.classList.add("dark")`), and
  // how often each name is bound at all: a name also bound to anything else (a parameter, another value) is no alias
  const rootBound = new Map<string, string | null>(); // name -> the global it came from
  const bindings = new Map<string, number>();
  const isRootChain = (n: unknown) => isNode(n) && n.type === 'MemberExpression' && !n.computed && ROOTS.includes(name(n.property) ?? '')
    && (['document', '__nnDocument'].includes(name(n.object) ?? '')
      || (isNode(n.object) && n.object.type === 'MemberExpression' && name(n.object.property) === 'document' && GLOBAL_OBJECTS.has(name(n.object.object) ?? '')));
  const rootAlias = (n: unknown) => { const id = name(n); return id !== null && rootBound.has(id) && bindings.get(id) === 1 ? id : null; };
  // documents and windows held in names (`const doc = el.ownerDocument`, `function f(doc = document)`, `const root =
  // container || document`, `const win = getWindow(el)` of a module's own `function getWindow(n) { return
  // n?.ownerDocument?.defaultView || window; }`): a name bound once is checked as the direct chain is (docReads, after the
  // module is read); `inits`: a name's value or default, `fns`: function declarations
  const inits = new Map<string, unknown>();
  const fns = new Map<string, Node>();
  const kinds = new Map<string, 'document' | 'window' | null>();
  const docKind = (e: unknown, loose = false, seen = new Set<string>()): 'document' | 'window' | null => {
    const x = unwrap(e);
    if (!isNode(x)) return null;
    if (ownerChain(x)) return 'document';
    // `key`: the name, or `f()` for what the module's own function f returns
    const named = (id: string, key: string, of: () => 'document' | 'window' | null) => {
      if (seen.has(key) || (!loose && bindings.get(id) !== 1)) return null;
      if (!loose && kinds.has(key)) return kinds.get(key)!;
      seen.add(key);
      const k = of();
      if (!loose) kinds.set(key, k);
      return k;
    };
    switch (x.type) {
      case 'Identifier': {
        const id = x.name as string;
        if ((id === 'document' && !declared.has(id)) || id === '__nnDocument') return 'document';
        if (GLOBAL_OBJECTS.has(id) && !declared.has(id)) return 'window';
        return inits.has(id) ? named(id, id, () => docKind(inits.get(id), loose, seen)) : null;
      }
      case 'MemberExpression':
        if (x.computed) return null;
        if (name(x.property) === 'defaultView') return 'window';
        return name(x.property) === 'document' && docKind(x.object, loose, seen) === 'window' ? 'document' : null;
      case 'LogicalExpression': return x.operator === '&&' ? docKind(x.right, loose, seen) : docKind(x.left, loose, seen) ?? docKind(x.right, loose, seen);
      case 'ConditionalExpression': return docKind(x.consequent, loose, seen) ?? docKind(x.alternate, loose, seen);
      case 'AssignmentExpression': return docKind(x.right, loose, seen);
      case 'CallExpression': {
        const f = name(x.callee);
        const fn = f === null ? null : fns.get(f) ?? inits.get(f);
        if (!isNode(fn) || !/Function/.test(fn.type)) return null;
        return named(f!, `${f}()`, () => { for (const r of returnsOf(fn)) { const k = docKind(r, loose, seen); if (k) return k; } return null; });
      }
    }
    return null;
  };
  const docNames = new Set<string>(); // names bound to what reads as a document or window where they are bound
  // [the object, member, its node, the node's parent, its key there, in an event handler, statement]
  const docReads: [Node, string, Node, Node | null, string, boolean, number][] = [];
  // functions of FUNCTION_GAPS this module has (`useDismiss`, or renamed by the bundler: `useDismiss$1`)
  const fnGap = (id: string | null) => (id === null ? undefined : fnGaps.find(([, fn]) => id.replace(/\$\d+$/, '') === fn));
  // the functions around the node being visited, and the names each binds itself (its parameters and declarations): a
  // name a function binds shadows the global only in that function (pusher-js binds `var document` in its JSONP code and
  // reads the global `document.body` at evaluation elsewhere); names bound at the module's top level shadow all its uses
  const fnStack: Node[] = [];
  const localNames = new WeakMap<Node, Set<string>>();
  // An effect calling Element.animate fails after commit, too late to retry it in a browser. Match
  // only refs attached to an intrinsic JSX tag. A custom component or an animation library can
  // expose an unrelated animate(). Resolve both sides in the function that binds the ref.
  const hostRefs = new Map<Node, Set<string>>();
  const animationCalls: [Node, string, boolean, number][] = [];
  const refScope = (id: string) => fnStack.findLast(f => localNames.get(f)?.has(id));
  const declaredTop = new Set<string>();
  const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
  const hasAnimation = code.includes('animate');
  const hasTransfer = code.includes('DataTransfer');
  const guardPath: Node[] | null = (!bundled && hasAnimation) || hasTransfer ? [] : null;
  let scope: ReturnType<typeof documentBindings> | undefined;
  const transferRoot = (expr: unknown) => {
    const e = unwrap(expr);
    if (!isNode(e)) return null;
    if (name(e) === 'DataTransfer') return e;
    const obj = unwrap(e.object);
    return e.type === 'MemberExpression' && staticMemberKey(e) === 'DataTransfer' && isNode(obj)
      && GLOBAL_OBJECTS.has(name(obj) ?? '') ? obj : null;
  };
  // Only a test that controls this call can protect it. A sibling effect (or even the
  // next statement after a guarded call) can still call the missing method unconditionally.
  const guardedCall = (call: Node, matches: (value: unknown) => boolean) => {
    if (!guardPath) return false;
    for (let i = guardPath.length - 1; i >= 0; i--) {
      const n = guardPath[i], child = guardPath[i + 1] ?? call;
      if (FUNCTION.test(n.type)) break;
      if ((n.type === 'IfStatement' || n.type === 'ConditionalExpression') && child !== n.test
        && testsFeature(n.test, child === n.consequent, matches)) return true;
      if (n.type === 'LogicalExpression' && child === n.right && n.operator !== '??'
        && testsFeature(n.left, n.operator === '&&', matches)) return true;
      if (n.type === 'BlockStatement') for (const prior of n.body as Node[]) {
        if (prior === child) break;
        if (prior.type === 'IfStatement' && exits(prior.consequent) && testsFeature(prior.test, false, matches)) return true;
      }
    }
    return false;
  };

  const visit = (n: Node, parent: Node | null, key: string) => {
    // Parentheses do not change a document read or the location of the identifier for writeBare.
    if (n.type === 'ParenthesizedExpression' && name(unwrap(n)) === 'document') {
      visit(n.expression as Node, parent, key);
      return;
    }
    if (n.type.startsWith('TS')) {
      // types are erased; only the expression of `x as T`, `x!`, `x satisfies T` runs
      if (isNode(n.expression)) visit(n.expression, n, 'expression');
      return;
    }
    const test = (child: unknown) => { if (isNode(child)) tests.add(child); };
    if (n.type === 'JSXAttribute' && isNode(n.name) && n.name.name === 'ref' && isNode(n.value)
      && parent?.type === 'JSXOpeningElement' && isNode(parent.name) && parent.name.type === 'JSXIdentifier'
      && /^[a-z]/.test(String(parent.name.name))) {
      const id = name(unwrap(n.value.expression)), scope = id && refScope(id);
      if (id && scope) {
        if (!hostRefs.has(scope)) hostRefs.set(scope, new Set());
        hostRefs.get(scope)!.add(id);
      }
    }
    if (n.type === 'JSXAttribute') handler(n.name, isNode(n.value) ? n.value.expression : null);
    if (n.type === 'Property') handler(n.key, n.value);
    // A scripted drop needs a browser even in a handler. A feature test elsewhere
    // in the module cannot protect an independent constructor.
    if (hasTransfer && parent?.type === 'NewExpression' && key === 'callee') {
      const root = transferRoot(n);
      if (root) {
        if (!scope) { scope = documentBindings(); scope.indexParents(program); }
        const { bindingScope } = scope;
        if (!bindingScope(root) && !guardedCall(parent, value => {
          if (isNode(value) && value.operator === 'in' && (value.left as Node).value === 'DataTransfer')
            return GLOBAL_OBJECTS.has(name(value.right) ?? '') && !bindingScope(value.right as Node);
          const ref = transferRoot(value);
          // A bare undeclared name throws unless read through typeof.
          return !!ref && !bindingScope(ref) && (name(ref) !== 'DataTransfer' || typeofs.has(ref));
        })) allUses.set('new DataTransfer', null);
        return;
      }
    }
    const uses = inHandler ? events : allUses;
    if (n.type === 'MemberExpression' && n.optional) test(n.object);
    // `a && b && c` is `(a && b) && c`: an operand chain in a test position tests each operand
    if (n.type === 'LogicalExpression') { test(n.left); if (tests.has(n)) test(n.right); }
    // tsc / Babel's pair `(_a = x) === null || _a === void 0` (`!== null && … !== void 0`): its null half tests x too
    if (n.type === 'LogicalExpression' && isNode(n.right) && n.right.type === 'BinaryExpression' && /^[!=]==$/.test(n.right.operator as string)) {
      let x = strictNull(n.left);
      while (isNode(x) && x.type === 'ParenthesizedExpression') x = x.expression;
      const temp = isNode(x) && x.type === 'AssignmentExpression' ? name(x.left) : name(x);
      if (temp !== null && ((undef(n.right.left) && name(n.right.right) === temp) || (undef(n.right.right) && name(n.right.left) === temp))) pairedNull.add(n.left as Node);
    }
    if (n.type === 'ConditionalExpression' || n.type === 'IfStatement') test(n.test);
    // A throwing absence branch is a requirement, not an SSR fallback.
    if (n.type === 'IfStatement' && isNode(n.test) && n.test.type === 'BinaryExpression' && /^===?$/.test(String(n.test.operator))) {
      const [a, b] = [n.test.left, n.test.right] as Node[];
      const operand = a.value === 'undefined' ? b : b.value === 'undefined' ? a : null;
      const branch = n.consequent as Node;
      const first = branch.type === 'BlockStatement' ? (branch.body as Node[])[0] : branch;
      if (first?.type === 'ThrowStatement' && operand?.type === 'UnaryExpression' && operand.operator === 'typeof' && name(operand.argument) === 'document'
        && !fnStack.some(f => localNames.get(f)?.has('document'))) uses.set(REQUIRES_DOCUMENT, 'document');
    }
    // `globalThis?.document ? a : b` (Radix's useLayoutEffect): the test is the chain's member; `Boolean(x)` tests x
    if ((n.type === 'ChainExpression' || n.type === 'ParenthesizedExpression') && tests.has(n)) test(n.expression);
    if (n.type === 'CallExpression' && name(n.callee) === 'Boolean' && tests.has(n)) test((n.arguments as Node[])[0]);
    if (n.type === 'UnaryExpression' && (n.operator === '!' || n.operator === 'typeof')) test(n.argument);
    if (n.type === 'UnaryExpression' && n.operator === 'typeof' && isNode(n.argument)) typeofs.add(n.argument);
    // a feature test of an element class's prototype (`typeof HTMLElement.prototype.showPopover`, `"inert" in
    // HTMLElement.prototype`: UI SDK's top-layer test): islands' element classes have their elements' prototype (forms.js domClass)
    const proto = n.type === 'UnaryExpression' && n.operator === 'typeof' && isNode(n.argument) && n.argument.type === 'MemberExpression' ? n.argument.object as Node
      : n.type === 'BinaryExpression' && n.operator === 'in' ? n.right as Node : null;
    if (proto?.type === 'MemberExpression' && !proto.computed && name(proto.property) === 'prototype' && PROTO_CLASSES.has(name(proto.object) ?? '')) protoTests.add(proto.object as Node);
    // `x?.y` lowered by tsc / Babel / terser: `null == (r = globalThis.document) ? void 0 : r.visibilityState`,
    // `(_a = window.document) === null || _a === void 0 ? …` (use-debounce): a loose comparison with null / undefined tests
    // x; a strict one only with undefined (an absent global is undefined: `x !== null` alone guards nothing) or in the pair
    if (n.type === 'BinaryExpression' && /^[!=]==?$/.test(n.operator as string)) {
      const nullish = (m: unknown) => undef(m) || (isNull(m) && ((n.operator as string).length === 2 || pairedNull.has(n)));
      if (nullish(n.left)) test(n.right); else if (nullish(n.right)) test(n.left);
    }
    // `e.target !== document.body` (a focus trap's keydown listener): an identity test against document-lite's <body>
    if (n.type === 'BinaryExpression' && /^[!=]==?$/.test(n.operator as string)) for (const side of [n.left, n.right]) liteBody(unwrap(side));
    // `typeof maybe(() => window.document.createElement)` (Apollo's canUseDOM): a helper called with a thunk inside a
    // typeof is a feature test (the helper catches what the thunk throws, the result is only typed): the thunk's member
    // chain is tested, as each link of `typeof window.document !== "undefined" && …` is
    if (n.type === 'UnaryExpression' && n.operator === 'typeof') {
      const c = unwrap(n.argument);
      if (isNode(c) && c.type === 'CallExpression') {
        for (const a of c.arguments as Node[]) {
          if (a.type !== 'ArrowFunctionExpression' || (a.params as Node[]).length || (isNode(a.body) && a.body.type === 'BlockStatement')) continue;
          for (let m = unwrap(a.body); isNode(m) && m.type === 'MemberExpression' && !m.computed; m = unwrap(m.object)) test(m);
        }
      }
    }
    if (n.type === 'AssignmentExpression' && n.operator === '=' && tests.has(n)) test(n.right);
    if (n.type === 'CallExpression' && isNode(n.callee) && scriptsCall(n)) scriptLists.add(n.callee);
    if (n.type === 'ObjectPattern') for (const p of n.properties as Node[]) patternProperties.add(p);
    if (n.type === 'AssignmentExpression' && name(n.left)) reassigned.add(name(n.left)!);
    // `document.body.classList` / `.className`: document-lite's <body> classes (themes); `.style`: a scroll lock
    // (`document.body.style.overflow = "hidden"` under a modal: the native page stops taking pans, web/document.js);
    // `.scrollTop` / `.scrollLeft`: 0, as Chrome's in standards mode (the root scrolls); its attributes (`setAttribute`,
    // `dataset`: react-remove-scroll's `body[data-scroll-locked]`) restyle the native <body>
    if (n.type === 'MemberExpression' && !n.computed && (BODY_MEMBERS.test(name(n.property) ?? '') || (HTML_READS.has(name(n.property) ?? '') && !htmlWrite(parent, key, patternProperties))) && isNode(n.object)
      && n.object.type === 'MemberExpression' && !n.object.computed && name(n.object.property) === 'body'
      && ['document', '__nnDocument'].includes(name(n.object.object) ?? '')) { bodyCalls.add(n); bodyCalls.add(n.object); }
    switch (n.type) {
      case 'Identifier': {
        const id = n.name as string;
        const binding = (parent?.type === 'VariableDeclarator' && key === 'id') || /Function|Class/.test(parent?.type ?? '') && key === 'id'
          || parent?.type === 'CatchClause' || key === 'params' || parent?.type?.startsWith('Import')
          // destructuring: `const [Element, set] = …`, `function Box({ as: Element = "div", ...rest })`
          || parent?.type === 'ArrayPattern' || parent?.type === 'RestElement' || (parent?.type === 'AssignmentPattern' && key === 'left')
          || (parent !== null && patternProperties.has(parent) && key === 'value');
        if (binding) {
          declared.add(id);
          // a function's own name binds where the function is declared (an expression's: inside it, as good as outside)
          const scope = fnStack.at(FUNCTION.test(parent?.type ?? '') && key === 'id' ? -2 : -1);
          if (scope) { const names = localNames.get(scope); if (names) names.add(id); else localNames.set(scope, new Set([id])); } else declaredTop.add(id);
          bindings.set(id, (bindings.get(id) ?? 0) + 1);
          const init = parent?.type === 'VariableDeclarator' && key === 'id' ? parent.init : parent?.type === 'AssignmentPattern' && key === 'left' ? parent.right : undefined;
          if (init) { inits.set(id, init); if (docKind(init, true)) docNames.add(id); }
          if (/Function/.test(parent?.type ?? '') && key === 'id') fns.set(id, parent!);
          if (/Function/.test(parent?.type ?? '') && key === 'id' || (isNode(init) && /Function/.test(init.type))) { const g = fnGap(id); if (g) allUses.set(g[2], null); }
          if (parent?.type === 'VariableDeclarator' && key === 'id' && isRootChain(parent.init)) {
            rootBound.set(id, name((parent.init as Node).object) === '__nnDocument' ? null : 'document');
          }
        }
        const property = (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed)
          || (/Property|MethodDefinition/.test(parent?.type ?? '') && key === 'key' && !parent!.computed);
        if (binding || property || !isDomGlobal(id)) break;
        if (fnStack.some((f) => localNames.get(f)?.has(id))) break; // a local binding of the name (bound before this use)
        if (typeofs.has(n)) checked.add(id);
        else if (protoTests.has(n)) break;
        else {
          const member = parent?.type === 'MemberExpression' && key === 'object'
            ? !parent.computed ? name(parent.property) : id === 'document' ? guardKey(parent) : null
            : null;
          if (id === 'document' && member && (DOCUMENT_MEMBERS.includes(member) || DOCUMENT_FORMS.includes(member)) && lite(member, parent!)) {
            // (a `document.body` compared or returned as a portal's container, a checked canvas: the build writes document-lite's there)
            if (bare && written.has(parent!)) bare.push({ start: n.start as number, end: n.end as number, shorthand: false });
            break;
          }
          if (id === 'Node' && member && member in NODE_CONSTANTS) break;
          if (id === 'document' && member && parent && typeofs.has(parent) && LITE_LACKS(member)) {
            checkedApis.add(`document.${member}`);
            if (bare) bare.push({ start: n.start as number, end: n.end as number, shorthand: false });
            break;
          }
          if (bare && id === 'document' && !member && parent && !tests.has(n) && valuePosition(parent, key)) {
            bare.push({ start: n.start as number, end: n.end as number, shorthand: parent.type === 'Property' && !!parent.shorthand });
            bareUses.push(uses);
            break;
          }
          uses.set(member ? `${id}.${member}` : id, id);
        }
        break;
      }
      case 'MemberExpression': {
        const prop = staticMemberKey(n);
        const object = name(n.object);
        // Only run-time sheets have owner nodes here. A browser-wide inventory
        // (e.g. reading the build CSS through styleSheets[0]) still needs a DOM.
        if (prop === 'styleSheets') {
          const fn = fnStack.at(-1);
          if (fn && ownerSearch(fn, n)) {
            anchors.add(n);
            written.add(n);
          }
        }
        const o = unwrap(n.object);
        // The required-call transform wraps the receiver. Keep the original node
        // for alias and lexical scope checks after tree shaking, including inlined aliases.
        const receiver = bundled && isNode(o) && o.type === 'CallExpression' && name(o.callee) === '__nnDOMCall'
          ? unwrap((o.arguments as Node[])[0]) : o;
        if (prop && isNode(receiver) && (receiver !== o || (receiver.type === 'Identifier' && docNames.has(receiver.name as string))
          || (receiver.type === 'CallExpression' && name(receiver.callee) !== null && name(receiver.callee) !== 'getRootNode')))
          docReads.push([receiver, prop, n, parent, key, inHandler > 0, statement]);
        if (object === '__nnDocument' && prop) {
          // A local alias can be inlined after the bundle's defines ran. Check the actual runtime surface then too.
          if (typeofs.has(n) && LITE_LACKS(prop)) checkedApis.add(`document.${prop}`);
          else if (LITE_LACKS(prop) || !lite(prop, n)) uses.set(`document.${prop}`, null);
        } else if (!n.computed) {
          if (prop && GLOBAL_OBJECTS.has(object ?? '') && isDomGlobal(prop)) {
            // `window.document.cookie`: the islands build writes it as document-lite's member (islands.ts DOCUMENT_LITE)
            // After bundling, an inlined alias may look identical but never went through the define.
            if (!bundled && prop === 'document' && parent?.type === 'MemberExpression' && key === 'object' && !parent.computed && !parent.optional
              && DOCUMENT_MEMBERS.includes(name(parent.property) ?? '') && lite(name(parent.property)!, parent)) break;
            if (tests.has(n)) checked.add(prop);
            else if (prop === 'customElements' && parent?.type === 'MemberExpression' && key === 'object'
              && staticMemberKey(parent) === 'define') uses.set('window.customElements.define', prop);
            else uses.set(`window.${prop}`, prop);
          } else if (prop === 'getContext' && parent?.type === 'CallExpression' && key === 'callee' && (!(parent.arguments as Node[]).length
            || (object !== null && liteCanvases.get(fnStack.findLast((f) => localNames.get(f)?.has(object)) as Node)?.has(object)))) {
            // (and document-lite's canvas's: one bound by the function that binds the name)
            // a canvas's getContext takes its kind ("2d"); TanStack Table's cell.getContext() is no DOM
          } else if (bodyCalls.has(n)) {
            // document.body.appendChild(link): document-lite's body (as written: downloadLinks); a node's document's
            // `body.appendChild(x)` is a no-op natively
            const add = prop === 'body' && ownerChain(n.object) && bodyUse(parent, key);
            if (add) uses.set(`document.body.${add}`, null);
          } else if (prop && isNode(n.object) && n.object.type === 'MemberExpression' && !n.object.computed && name(n.object.property) === 'head'
            && ['document', '__nnDocument'].includes(name(n.object.object) ?? '')) {
            // `document.head.querySelector("meta[name=…]")`: document-lite's head (its elements, read-only); adding to it needs a DOM
            if (!HEAD_MEMBERS.has(prop) && !(HTML_READS.has(prop) && !htmlWrite(parent, key, patternProperties))) uses.set(`document.head.${prop}`, name(n.object.object) === 'document' ? 'document' : null);
          } else if (prop && isNode(n.object) && n.object.type === 'MemberExpression' && !n.object.computed
            && ROOTS.includes(name(n.object.property) ?? '') && ['document', '__nnDocument'].includes(name(n.object.object) ?? '')) {
            // `document.documentElement.classList`: document-lite's <html> (themes, the page's scroll position); its other
            // geometry or its children (`getBoundingClientRect`, `appendChild`) need a DOM
            if (!ROOT_MEMBERS.has(prop) && !(HTML_READS.has(prop) && !htmlWrite(parent, key, patternProperties))) uses.set(`document.${name(n.object.property)}.${prop}`, name(n.object.object) === 'document' ? 'document' : null);
          } else if (prop && rootAlias(n.object)) {
            // an alias of document.documentElement: document-lite's <html> as above (decided once the module is read)
            rootUses.push([rootAlias(n.object)!, HTML_READS.has(prop) && htmlWrite(parent, key, patternProperties) ? `${prop}=` : prop, inHandler > 0, statement]);
          } else if (prop && ownerChain(n.object)) {
            // `el.ownerDocument.createElement(…)`, `el.getRootNode().querySelector(…)`: the document's member, as `document.x`
            // (its `body` is a value there: document-lite's <body>, with the page's geometry)
            if (!((OWNER_CHAIN.has(prop) || prop === 'createElement') && (prop === 'body' || lite(prop, n)))) uses.set(`document.${prop}`, null);
            const add = prop === 'body' && bodyUse(parent, key);
            if (add) uses.set(`document.body.${add}`, null);
          } else if (prop && isDomGlobal(prop) && !VIEW_CLASS.test(prop) && isNode(n.object) && n.object.type === 'MemberExpression'
            && !n.object.computed && name(n.object.property) === 'defaultView') {
            // `doc.defaultView.getSelection`: the window's DOM global (guarded in a test, as `window.x` is)
            if (tests.has(n)) checked.add(prop); else uses.set(`window.${prop}`, prop);
          } else if (prop && HTML_READS.has(prop) && !htmlWrite(parent, key, patternProperties)) {
            // reading `el.innerHTML` / `el.outerHTML`: native serializes the element (forms.js, DOM/NNHTMLSerializer)
          } else if (helmet19 && prop === 'innerHTML' && parent?.type === 'AssignmentExpression'
            && code.slice(parent.start as number, parent.end as number) === 'newElement.innerHTML = tag.innerHTML') {
            // updateTags in the legacy dispatcher
          } else if (prop === 'outerHTML') {
            uses.set('.outerHTML', null); // replacing the element needs a DOM
          } else if (prop === 'innerHTML' && parent?.type === 'AssignmentExpression' && key === 'left' && parent.operator === '='
            && textOnlyHTML(parent.right)) {
            // `el.innerHTML = "1,234"`: a string that provably holds no markup is the element's text in islands (forms.js)
          } else if (prop && DOM_MEMBERS.has(prop) && !isDomGlobal(object)
            // (`window.document.getElementsByTagName`: the global document's member, document-lite's: DOCUMENT_LITE)
            && !(DOCUMENT_MEMBERS.includes(prop) && isNode(n.object) && n.object.type === 'MemberExpression' && !n.object.computed
              && name(n.object.property) === 'document' && GLOBAL_OBJECTS.has(name(n.object.object) ?? ''))) {
            // `document.documentElement.classList` runs only where `document` does: the root global's use (guarded
            // with it); on anything else (a ref's `.current`) the member alone means a DOM node. document.x: the global's use.
            const root = rootName(n.object);
            if (isDomGlobal(root)) uses.set(`${root}….${prop}`, root);
            else if (object !== null) ownMembers.push([object, prop, inHandler > 0, statement]); // (decided once the module is read)
            else uses.set(`.${prop}`, null);
          }
        }
        break;
      }
      case 'ExportSpecifier':
        return; // names, not uses
      case 'ImportDeclaration': {
        const source = (n.source as { value: string }).value;
        if (REACT_DOM_ENTRIES.has(source)) uses.set(source, null);
        if (source === 'react-dom') {
          for (const s of n.specifiers as Node[]) {
            const imported = name(s.imported);
            if (imported && REACT_DOM_UNSUPPORTED.has(imported)) uses.set(`react-dom ${imported}`, null);
          }
        }
        break;
      }
      case 'CallExpression': {
        const arg = (n.arguments as Node[])[0];
        const callee = n.callee as Node;
        // Parentheses and erased assertions can sit between the method and its call.
        if (hasAnimation && !n.optional) {
          // The rendered scan can only retain a source finding. JSX is gone and the
          // safety net may have wrapped the receiver in __nnDOMCall.
          if (bundled) {
            if (animationMethod(callee)) uses.set('.animate', null);
          } else {
            const id = animationRef(callee), scope = id && refScope(id);
            if (id && scope && !guardedCall(n, value => animationRef(value) === id)) animationCalls.push([scope, id, inHandler > 0, statement]);
          }
        }
        const selector = arg?.type === 'Literal' ? arg.value
          : arg?.type === 'TemplateLiteral' && !(arg.expressions as Node[]).length ? (arg.quasis as { value: { cooked: string } }[])[0].value.cooked : null;
        // `document.createElement("a")` (a download link) and `("style")` (a run-time stylesheet: document-lite applies its
        // rules natively, runtime/web/sheets.js; ui-sdk-native-gaps)
        if (callee.type === 'MemberExpression' && name(callee.property) === 'createElement' && (selector === 'a' || (selector === 'style' && textCalls !== null))) anchors.add(callee);
        // a `<span>` / `<div>` that measures text, d3's `<g>` that reads a transform (liteElement; runtime/web/document.js)
        const fn = fnStack.at(-1), scope = fn ? code.slice(fn.start as number, fn.end as number) : code;
        if (callee.type === 'MemberExpression' && name(callee.property) === 'createElement' && (selector === 'span' || selector === 'div')
          && liteElement(parent, key, scope, false)) anchors.add(callee);
        const second = (n.arguments as Node[])[1];
        // a text node that goes into a run-time <style> (`style.appendChild(document.createTextNode(css))`: style-inject,
        // vaul's and sileo's __insertCSS; styleTextCalls): document-lite's <style> takes it, and its later text
        if (callee.type === 'MemberExpression' && name(callee.property) === 'createTextNode' && textCalls?.has(n.start as number)) { anchors.add(callee); written.add(callee); }
        if (callee.type === 'MemberExpression' && name(callee.property) === 'createElementNS' && selector === 'http://www.w3.org/2000/svg'
          && second?.type === 'Literal' && second.value === 'g' && liteElement(parent, key, scope, true)) anchors.add(callee);
        // a `<canvas>` whose code checks it got a 2D context: document-lite's has none (its getContext() calls are then its own)
        if (callee.type === 'MemberExpression' && name(callee.property) === 'createElement' && selector === 'canvas' && fn && liteElement(parent, key, scope, 'canvas')) {
          anchors.add(callee); written.add(callee);
          const names = liteCanvases.get(fn);
          const bound = name(parent?.type === 'VariableDeclarator' ? parent.id : (parent as Node).left)!;
          if (names) names.add(bound); else liteCanvases.set(fn, new Set([bound]));
        }
        if (callee.type === 'MemberExpression' && /^(appendChild|removeChild)$/.test(name(callee.property) ?? '') && isNode(callee.object)
          && callee.object.type === 'MemberExpression' && name(callee.object.property) === 'body') { bodyCalls.add(callee); bodyCalls.add(callee.object); }
        if (name(n.callee) === 'require' && arg?.type === 'Literal' && REACT_DOM_ENTRIES.has(arg.value as string)) uses.set(arg.value as string, null);
        // createPortal(x, document.body) (`ReactDOM.createPortal`, compiled `(0, _reactDom.createPortal)`): the page's <body>
        // natively (react-dom shim, host-config.js portalContainer: TARGET ":body")
        const bare = callee.type === 'ParenthesizedExpression' ? callee.expression as Node : callee;
        const portal = bare.type === 'SequenceExpression' ? (bare.expressions as Node[]).at(-1) : bare;
        const into = (n.arguments as Node[])[1];
        if ((name(portal) ?? (isNode(portal) && portal.type === 'MemberExpression' ? name(portal.property) : null)) === 'createPortal'
          && into?.type === 'MemberExpression' && !into.computed && name(into.property) === 'body') bodyCalls.add(into);
        // getComputedStyle(document.body): document-lite's <body> (web/computed-style.js: the page's, with its custom properties)
        const gcs = name(callee) ?? (callee.type === 'MemberExpression' && GLOBAL_OBJECTS.has(name(callee.object) ?? '') ? name(callee.property) : null);
        if (gcs === 'getComputedStyle' && !declared.has(gcs) && arg?.type === 'MemberExpression' && !arg.computed && name(arg.property) === 'body') bodyCalls.add(arg);
        break;
      }
    }
    if (handlers.has(n)) inHandler++;
    const fn = FUNCTION.test(n.type);
    if (fn) fnStack.push(n);
    guardPath?.push(n);
    const dead = deadBranch(n);
    for (const k in n) {
      if (k === 'type' || k === 'start' || k === 'end' || k === dead) continue;
      const v = n[k];
      if (Array.isArray(v)) {
        // after `if (isNative) return …;` only hoisted function declarations still run (called from the return or before)
        let exited = false;
        for (const c of v) if (isNode(c) && (!exited || c.type === 'FunctionDeclaration')) {
          visit(c, n, k);
          if (c.type === 'IfStatement' && !c.alternate && native(c.test) === true && exits(c.consequent)) exited = true;
        }
      } else if (isNode(v)) visit(v, n, k);
    }
    guardPath?.pop();
    if (fn) fnStack.pop();
    if (handlers.has(n)) inHandler--;
  };
  const rootUses: [string, string, boolean, number][] = []; // [alias, member, in an event handler, statement]
  const ownMembers: [string, string, boolean, number][] = []; // [object's name, member, in an event handler, statement]
  const reassigned = new Set<string>(); // names assigned to (`a = other`)
  const program = parsed.program as unknown as Node;
  // `@next-native/core/platform`'s build-time constants (README "Logic"): natively `isNative` is true and `platform` is never
  // "web", so code a test of them rules out never runs there (`if (!isNative) { canvas… }`, `isNative ? null : …`,
  // `if (isNative) return …;` and what follows, `platform === "web" && …`): no use, as `typeof document`'s dead branch
  // (the islands bundle drops it once minified). `platform === "ios"` is live on one platform: still read.
  const constants = new Map<string, 'isNative' | 'platform'>();
  for (const s of program.body as Node[]) {
    if (s.type !== 'ImportDeclaration' || !isPlatformImport((s.source as { value: string }).value) || s.importKind === 'type') continue;
    for (const sp of s.specifiers as Node[]) {
      const imported = sp.type === 'ImportDefaultSpecifier' ? 'platform' : name(sp.imported);
      if ((imported === 'isNative' || imported === 'platform') && sp.importKind !== 'type') constants.set(name(sp.local)!, imported);
    }
  }
  const constant = (e: unknown) => { const id = name(e); return id === null || fnStack.some((f) => localNames.get(f)?.has(id)) ? undefined : constants.get(id); };
  // the test's value natively, when the constants decide it
  const native = (e: unknown): boolean | undefined => {
    const x = unwrap(e);
    if (!constants.size || !isNode(x)) return undefined;
    if (x.type === 'Identifier') return constant(x) === 'isNative' ? true : undefined;
    if (x.type === 'UnaryExpression' && x.operator === '!') { const v = native(x.argument); return v === undefined ? undefined : !v; }
    if (x.type === 'BinaryExpression' && /^[!=]==?$/.test(x.operator as string)) {
      const [c, lit] = isNode(x.left) && x.left.type === 'Literal' ? [x.right, x.left] : [x.left, x.right];
      const k = constant(c), v = isNode(lit) && lit.type === 'Literal' ? lit.value : undefined;
      const eq = k === 'isNative' && typeof v === 'boolean' ? v : k === 'platform' && v === 'web' ? false : undefined;
      return eq === undefined ? undefined : (x.operator as string).startsWith('!') ? !eq : eq;
    }
    if (x.type === 'LogicalExpression' && (x.operator === '&&' || x.operator === '||')) {
      const l = native(x.left);
      return l === undefined ? undefined : l === (x.operator === '||') ? l : native(x.right);
    }
    return undefined;
  };
  // the child key of `n` that never runs natively
  const deadBranch = (n: Node) => {
    if (!constants.size) return null;
    if (n.type === 'IfStatement' || n.type === 'ConditionalExpression') { const v = native(n.test); return v === undefined ? null : v ? 'alternate' : 'consequent'; }
    if (n.type === 'LogicalExpression' && (n.operator === '&&' || n.operator === '||')) return native(n.left) === (n.operator === '||') ? 'right' : null;
    return null;
  };
  const exits = (s: unknown): boolean => isNode(s) && (s.type === 'ReturnStatement' || s.type === 'ThrowStatement'
    || (s.type === 'BlockStatement' && exits((s.body as Node[]).at(-1))));
  if (/\bcreatePortal\b/.test(code)) portalBodies(program, liteBody);
  (program.body as Node[]).forEach((n, i) => { statement = i; visit(n, program, 'body'); });
  visiting = false;
  for (const [scope, id, handled, i] of animationCalls) {
    if (!hostRefs.get(scope)?.has(id)) continue;
    statement = i;
    (handled ? events : allUses).set('.animate', null);
  }
  // members read on a document or window held in a name bound once (or returned by the module's own function): as on the
  // direct chain (`doc.createElement("span")` is `document.createElement`, `win.getSelection` `window.getSelection`)
  for (const [o, prop, n, parent, key, handled, i] of docReads) {
    let kind = docKind(o);
    // A catch parameter or another function can reuse an alias. Resolve just this read in its lexical scope.
    if (!kind && o.type === 'Identifier' && LITE_LACKS(prop)) {
      if (!scope) { scope = documentBindings(); scope.indexParents(program); }
      if (scope.documentAlias(o)) kind = 'document';
    }
    if (!kind) continue;
    const uses = handled ? events : allUses;
    statement = i;
    if (kind === 'document') {
      if (!((OWNER_CHAIN.has(prop) || prop === 'createElement') && (prop === 'body' || lite(prop, n)))) uses.set(`document.${prop}`, null);
      const add = prop === 'body' && bodyUse(parent, key);
      if (add) uses.set(`document.body.${add}`, null);
    } else if (isDomGlobal(prop) && !VIEW_CLASS.test(prop)) {
      if (tests.has(n)) checked.add(prop); else uses.set(`window.${prop}`, prop);
    }
  }
  // a member of the module's own object literal named like a DOM member (parse5's tree adapter: `const defaultTreeAdapter =
  // { createTextNode(value) {…}, … }`, called as `defaultTreeAdapter.createTextNode(text)`): its method, no DOM node's
  for (const [object, prop, handled, i] of ownMembers) {
    const init = unwrap(inits.get(object));
    const own = bindings.get(object) === 1 && !reassigned.has(object) && isNode(init) && init.type === 'ObjectExpression'
      && (init.properties as Node[]).some((p) => p.type === 'Property' && !p.computed && (name(p.key) ?? (p.key as { value?: unknown }).value) === prop);
    if (own) continue;
    statement = i;
    (handled ? events : allUses).set(`.${prop}`, null);
  }
  // a name bound twice (or to something else as well) was no alias: its ROOT_MEMBERS uses (`el.classList`) are a DOM
  // node's after all, as without the alias rule
  for (const [alias, prop, handled, i] of rootUses) {
    const uses = handled ? events : allUses;
    statement = i;
    if (bindings.get(alias) !== 1) { if (DOM_MEMBERS.has(prop) || /HTML=$/.test(prop)) uses.set(`.${prop.replace(/=$/, '')}`, null); }
    else if (!ROOT_MEMBERS.has(prop) && !HTML_READS.has(prop)) uses.set(`document.documentElement.${prop.replace(/=$/, '')}`, rootBound.get(alias)!);
  }

  // a module's own `document` is no global: its values stay as they are (shadowed below, as before)
  if (bare?.length && declaredTop.has('document')) { for (const u of bareUses) u.set('document', 'document'); bare.length = 0; }
  const apis: string[] = [];
  const guarded: string[] = [];
  // a module's own binding of the name shadows a bare use, never `window.x` (Radix Avatar exports `var Image = AvatarImage`
  // beside `new window.Image()`)
  const shadowed = (api: string, global: string | null) => global !== null && declaredTop.has(global) && !/^(window|globalThis|self)\./.test(api);
  for (const [api, global] of allUses) {
    if (shadowed(api, global)) continue;
    (api !== REQUIRES_DOCUMENT && ((global !== null && checked.has(global)) || checkedApis.has(api)) ? guarded : apis).push(api);
  }
  const handled = [...events].filter(([api, global]) => !allUses.has(api) && !shadowed(api, global) && !(global !== null && checked.has(global)) && !checkedApis.has(api)).map(([api]) => api);
  if (!apis.length && !guarded.length && !handled.length) return null;
  const where = statements ? { eager: [...eager], at: Object.fromEntries([...apis, ...handled].map((api) => [api, [...at.get(api) ?? []]])) } : {};
  return { apis: apis.sort(), guarded: guarded.sort(), ...(handled.length ? { events: handled.sort() } : {}), ...where };
}

/** A module's uses read again from its rendered code (tree-shaken, the build's defines applied: islands.ts
 *  withDomFallback). What tree-shaking dropped, and what only ran under a `typeof document` the define folded away, is
 *  gone there; but scope hoisting also turned the module's imports into free names, so an import named like a DOM
 *  global reads as one (tiptap's and slate's own `Node`: `Node.create`, `Node.isText`). The rendered code can only lose
 *  uses its source had: one the source (`source`, its transform-time scan) did not have is such a name. What runs only
 *  behind a call of a function the fold reduced to `return false` is dead there as well (foldedGuardsDead). */
/**
 * A module's scan results by its code (each a pure function of code and file): a module the process has scanned once is
 * not parsed again, whatever build reads it next (islands-dev.ts' scan of a new client module's graph, after the whole
 * graph's; the dev engine's builds; a release build's second pass with the web island proxies). Package files are keyed
 * by their code as the build transforms it too (a patched node_modules file is new code). `scanCacheStats`: for tests.
 */
const scanCache = new Map<string, unknown>();
const SCAN_CACHE_MAX = 50_000;
export const scanCacheStats = { hits: 0, misses: 0 };
export { cached as cachedDomScan };
function cached<T>(kind: string, code: string, file: string, run: () => T): T {
  const key = `${kind}\0${file}\0${createHash('sha1').update(code).digest('base64')}`;
  if (scanCache.has(key)) {
    scanCacheStats.hits++;
    return scanCache.get(key) as T;
  }
  scanCacheStats.misses++;
  const value = run();
  if (scanCache.size >= SCAN_CACHE_MAX) scanCache.clear();
  scanCache.set(key, value);
  return value;
}

/** Rendered code with what a folded guard makes dead blanked out (same offsets). The build's define folds `typeof
 *  document`, so a feature test `function supported() { if (typeof document === "undefined") return false; … }` is
 *  `function supported() { return false; }` in the rendered code; the test is gone, but what it guards still sits behind
 *  the call: `if (!supported()) return; document.documentElement.requestFullscreen()` (Edge's AppShell, whose keyboard
 *  hook calls a fullscreen toggle). A call of the module's own function whose body is only a falsy `return` is `false`
 *  in a test (`if`, `&&` / `||`, `?:`, `!`); what that test never runs is blanked: an `if`'s branch, the statements
 *  after an `if` whose branch always returns or throws, the other operand. A use with no such call on its path stays
 *  one (a copy handler beside an SSR-safe `typeof document` initial value). */
export function foldedGuardsDead(code: string, file: string): string {
  if (!/\breturn\s*(false|null|void 0|undefined|0|""|'')\s*;?\s*\}|=>\s*\(?\s*(false|null|void 0|undefined)\b/.test(code)) return code;
  const parsed = parseSync(file.replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  if (parsed.errors.length) return code;
  const program = parsed.program as unknown as Node;
  const falsy = (n: unknown) => { const x = unwrap(n); return undef(x) || (isNode(x) && x.type === 'Literal' && !x.value && x.raw !== undefined); };
  const folded = new Set<string>();
  const declared = new Map<string, number>();
  for (const st of program.body as Node[]) {
    const decls = st.type === 'FunctionDeclaration' ? [[st.id, st]] : st.type === 'VariableDeclaration' ? (st.declarations as Node[]).map((d) => [d.id, d.init]) : [];
    for (const [id, fn] of decls) {
      const n = name(id);
      if (n === null) continue;
      declared.set(n, (declared.get(n) ?? 0) + 1);
      if (!isNode(fn) || !/Function/.test(fn.type) || fn.async || fn.generator) continue;
      const body = fn.body as Node;
      const only = body.type === 'BlockStatement' ? (body.body as Node[]) : null;
      if (only ? only.length === 1 && only[0].type === 'ReturnStatement' && falsy(only[0].argument) : falsy(body)) folded.add(n);
    }
  }
  for (const n of folded) if (declared.get(n) !== 1) folded.delete(n);
  if (!folded.size) return code;
  // a test's value when the folded functions return false: true, false or undefined (not known)
  const value = (n: unknown): boolean | undefined => {
    const x = unwrap(n);
    if (!isNode(x)) return undefined;
    if (x.type === 'CallExpression' && folded.has(name(x.callee) ?? '')) return false;
    if (x.type === 'UnaryExpression' && x.operator === '!') { const v = value(x.argument); return v === undefined ? undefined : !v; }
    if (x.type === 'LogicalExpression' && (x.operator === '&&' || x.operator === '||')) {
      const l = value(x.left);
      if (l === undefined) return x.operator === '&&' && value(x.right) === false ? false : x.operator === '||' && value(x.right) === true ? true : undefined;
      return (x.operator === '&&') === l ? value(x.right) : l;
    }
    return undefined;
  };
  const exits = (n: unknown): boolean => isNode(n) && (n.type === 'ReturnStatement' || n.type === 'ThrowStatement'
    || (n.type === 'BlockStatement' && (n.body as Node[]).some((c) => exits(c))));
  const dead: [number, number, string][] = []; // [start, end, what stands there]
  const statement = (n: unknown) => { if (isNode(n)) dead.push([n.start as number, n.end as number, '{}']); };
  const expression = (n: unknown) => { if (isNode(n)) dead.push([n.start as number, n.end as number, '0']); };
  const walk = (n: Node) => {
    if (n.type === 'BlockStatement' || n.type === 'Program') {
      const body = n.body as Node[];
      for (let i = 0; i < body.length; i++) {
        const st = body[i];
        if (st.type === 'IfStatement' && value(st.test) === true && exits(st.consequent)) {
          walk(st);
          for (const rest of body.slice(i + 1)) if (rest.type !== 'FunctionDeclaration') statement(rest); else walk(rest);
          return;
        }
        walk(st);
      }
      return;
    }
    if (n.type === 'IfStatement' || n.type === 'ConditionalExpression') {
      const v = value(n.test);
      const yes = n.consequent, no = n.alternate;
      const blank = n.type === 'IfStatement' ? statement : expression;
      walk(n.test as Node);
      if (v === false) blank(yes); else if (isNode(yes)) walk(yes);
      if (v === true) blank(no); else if (isNode(no)) walk(no);
      return;
    }
    if (n.type === 'LogicalExpression' && (n.operator === '&&' || n.operator === '||')) {
      const l = value(n.left);
      walk(n.left as Node);
      if (l === (n.operator === '||')) expression(n.right); else walk(n.right as Node);
      return;
    }
    for (const k in n) {
      if (k === 'type') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (isNode(c)) walk(c); } else if (isNode(v)) walk(v);
    }
  };
  walk(program);
  if (!dead.length) return code;
  // (offsets are UTF-16 code units, as the parser's)
  let out = '';
  let at = 0;
  for (const [start, end, fill] of dead.sort((a, b) => a[0] - b[0])) {
    if (start < at) continue;
    out += code.slice(at, start) + fill + code.slice(start + fill.length, end).replace(/[^\n]/g, ' ');
    at = end;
  }
  return out + code.slice(at);
}

const REQUIRES_DOCUMENT = 'document (throws if absent)';
export function scanRendered(code: string, file: string, source: DomUse): DomUse | null {
  if (source.folded) return source; // its rendered code is the stub
  // (release: a bare `document` is rendered as `__nnNoDocument`, islands.ts NO_DOCUMENT, and the stand-ins' renames
  // `typeof __nnNoDOMParser` / `new __nnDOMParser()`, dom.ts STAND_INS: read here as written)
  let rendered = code.includes('__nnNoDocument') ? code.replace(/\b__nnNoDocument\b/g, 'document') : code;
  if (rendered.includes('DOMParser')) rendered = rendered.replace(STAND_IN_NAME, '$1');
  const use = cached('r', rendered, file, () => scanDom(foldedGuardsDead(rendered, file), file, { bundled: true })) ?? { apis: [], guarded: [] };
  const had = new Set([...source.apis, ...source.guarded, ...source.events ?? []]);
  const keep = (a: string) => had.has(a);
  const out: DomUse = { apis: use.apis.filter(keep), guarded: use.guarded.filter(keep) };
  // a name bound to <body> that the minifier inlined (`const b = document.body; b.addEventListener(…)` rendered as
  // `__nnNoDocument.body.addEventListener(…)`) reads as document-lite's <body> here, but downloadLinks wrote those forms
  // as __nnDocument on the source, so it still reads the throwing __nnNoDocument: the source's use stands
  // (client-first-frame-fix: the island failed after it was shown and drew nothing)
  if (/\b__nnNoDocument\??\.body\b/.test(code) && !out.apis.includes('document.body') && !out.guarded.includes('document.body')) {
    if (source.apis.includes('document.body')) out.apis.push('document.body');
    else if (source.guarded.includes('document.body')) out.guarded.push('document.body');
  }
  if (source.apis.includes(REQUIRES_DOCUMENT) && !out.apis.includes(REQUIRES_DOCUMENT) && /\bthrow\b/.test(code))
    out.apis.push(REQUIRES_DOCUMENT);
  const events = use.events?.filter(keep);
  if (events?.length) out.events = events;
  return out.apis.length || out.guarded.length || events?.length ? out : null;
}

/** The finding of a module with a top-level await (yoga-layout's, under @react-pdf/renderer): the native islands bundle
 *  (CommonJS chunks / an IIFE) cannot hold one, a release web island (an ES module script) can. */
export const TOP_LEVEL_AWAIT = 'top-level await';

/** The modules an islands build error says have a top-level await its output format cannot hold (Rolldown's
 *  UNSUPPORTED_FEATURE, one per module). */
export function topLevelAwaitIds(e: unknown): string[] {
  const errors = (e as { errors?: { code?: string; id?: string; message?: string }[] } | null)?.errors ?? [];
  return errors.filter((x) => x.code === 'UNSUPPORTED_FEATURE' && x.id && /top-level await/i.test(x.message ?? '')).map((x) => x.id!);
}

/** `ids` (topLevelAwaitIds of an earlier try) become a stub that throws when used, noted as a TOP_LEVEL_AWAIT use, so
 *  domFindings makes their importing client component a web island and the islands bundle builds (withDomFallback).
 *  Before domScan. */
export function topLevelAwaitStubs(scan: DomScan, ids: Set<string>): RolldownPlugin {
  return {
    name: 'nn-top-level-await',
    transform: {
      filter: { code: /\bawait\b/ },
      handler(_code, id) {
        if (!ids.has(id)) return null;
        scan.uses.set(id, { apis: [TOP_LEVEL_AWAIT], guarded: [], folded: true });
        const what = JSON.stringify(`next-native: ${displayId(process.cwd(), id)} has a top-level await, which native islands cannot run; render this component in a web island ("use web")`);
        return { code: `const missing = () => { throw new Error(${what}); };\n`
          + 'module.exports = new Proxy({}, { get: (_, k) => (k === "__esModule" || k === "then" || typeof k === "symbol" ? undefined : missing()) });\n' };
      },
    },
  };
}

/**
 * Scans every module of an islands build (`exclude`: the runtime's own modules) and records the module graph.
 * `react-dom/client` & co. resolve to stubs that throw: the importing module is reported instead of failing the build.
 */
export function domScan(scan: DomScan, exclude: (id: string, explicit: boolean) => boolean, isWeb: (id: string) => boolean = () => false, forceWeb?: (id: string) => boolean): RolldownPlugin {
  return {
    name: 'nn-dom-scan',
    resolveId: (source) => (REACT_DOM_ENTRIES.has(source) ? STUB + source : null),
    load(id) {
      if (!id.startsWith(STUB)) return null;
      const entry = id.slice(STUB.length);
      return `const missing = () => { throw new Error(${JSON.stringify(`next-native: ${entry} needs a DOM; render this component in a web island ("use web")`)}); };\n`
        + 'export const createRoot = missing, hydrateRoot = missing, renderToString = missing, act = missing;\n'
        + 'export default { createRoot, hydrateRoot, renderToString, act };';
    },
    transform: {
      filter: { code: SCAN_HINT },
      handler(code, id) {
        if (id.startsWith('\0') || exclude(id, false)) return null;
        const { use, out } = cached('t', code, id, () => {
          if (cjsNeedsDocument(code, id.replace(/\?.*$/, ''))) {
            const what = JSON.stringify(`next-native: ${displayId(process.cwd(), id)} needs a DOM (its exports exist only with a document); render this component in a web island ("use web")`);
            return { use: { apis: ['document'], guarded: [], folded: true } as DomUse, out: `const missing = () => { throw new Error(${what}); };\n`
              + 'module.exports = new Proxy({}, { get: (_, k) => (k === "__esModule" || k === "then" || typeof k === "symbol" ? undefined : missing()) });\n' };
          }
          const bare: BareDocument[] = [];
          const use = scanModule(code, id.replace(/\?.*$/, ''), false, bare);
          return { use, out: bare.length ? writeBare(code, bare) : null };
        });
        if (use) scan.uses.set(id, use);
        return out === null ? null : { code: out };
      },
    },
    async buildEnd(error) {
      if (error) return;
      const importers = new Map<string, string[]>();
      for (const id of this.getModuleIds()) {
        const info = this.getModuleInfo(id);
        if (!info) continue;
        // Shiki's bundled engine always instantiates WASM. Leave its explicit JS engine alone.
        if (/[\\/]@shikijs[\\/]engine-oniguruma[\\/]dist[\\/]wasm-inlined\.mjs$/.test(id))
          scan.uses.set(id, { apis: ['WebAssembly (bundled Oniguruma engine)'], guarded: [], folded: true });
        if (emblaEnginePlugin(id)) scan.uses.set(id, scanModule('', id)!); // (the transform's code filter skipped it)
        // (a web island module's native copy, which its proxy loads when native code calls one of its functions: what that
        // copy uses runs only then, so it makes no importer of the proxy a web island)
        scan.graph.set(id, [...info.importedIds, ...info.dynamicallyImportedIds].filter((dep) => !isNativeCopy(dep)));
        for (const dep of scan.graph.get(id)!) { const at = importers.get(dep); if (at) at.push(id); else importers.set(dep, [id]); }
      }
      if (!scan.exports) return;
      // dom-exports.ts follows exports through the modules that import a DOM-using one: their structure (from the code
      // as the build transformed it: imports after barrels.ts, Server Actions as stubs), statements and resolutions
      const withImporters = (ids: Iterable<string>) => {
        const reached = new Set(ids);
        for (const id of reached) for (const imp of importers.get(id) ?? []) reached.add(imp);
        return reached;
      };
      // Browser-bound SDKs skip DOM detection. Keep their import edges when they lead to an explicit
      // web rule, without counting their own uses of the bound document as DOM requirements.
      const reaching = withImporters(scan.uses.keys());
      const explicit = forceWeb && withImporters([...scan.graph.keys()].filter(forceWeb));
      if (explicit) for (const id of explicit) reaching.add(id);
      // and the modules that render a web island ("use web", dom.web): what they pass into it (islands.ts webTags), also
      // through app components that pass what they are given on to one (islands.ts forwarding)
      const into = new Set([...importers.keys()].filter(isWeb));
      for (const id of into) {
        for (const imp of importers.get(id) ?? []) {
          reaching.add(imp);
          if (!into.has(imp) && !imp.includes(`${path.sep}node_modules${path.sep}`) && PASSES.test(this.getModuleInfo(imp)?.code ?? '')) into.add(imp);
        }
      }
      const summarizeAll = (ids: string[]) => Promise.all(ids.filter((id) => !id.startsWith('\0') && !exclude(id, !!explicit?.has(id))).map(async (id) => {
        const code = this.getModuleInfo(id)?.code;
        if (code == null) return;
        const file = id.replace(/\?.*$/, '');
        const summary = cached('s', code, file, () => summarize(code, file));
        scan.summaries.set(id, summary);
        scan.jsx.set(id, cached('j', code, file, () => jsxTypes(code)));
        if (scan.uses.has(id)) {
          const use = cached('statements', code, file, () => scanModule(code, file, true));
          if (use?.at) scan.at.set(id, use.at);
          // An effect-only import still evaluates its variable initializers. Keep
          // deferred function bodies out of the module's eager statements.
          if (use?.eager?.length) scan.summaries.set(id, { ...summary, effects: [...new Set([...summary.effects, ...use.eager])] });
        }
        const effects = cached('h', code, file, () => hostlessEffects(code, file));
        if (effects.length) {
          const rendered = withoutRanges(code, effects);
          let render = cached('s', rendered, file, () => summarize(rendered, file));
          if (render.stmts.length === summary.stmts.length && !render.opaque) {
            // what only the effects import still loads natively and its module code runs there (mixpanel-browser's
            // document.addEventListener at import): evaluated with the module, as a side-effect import is
            const refs = (x: ModuleSummary) => new Set(x.stmts.flatMap((st) => [...st.refs].map((r) => r.split('.')[0])));
            const before = refs(summary), now = refs(render);
            const loads = [...summary.imports].filter(([local]) => before.has(local) && !now.has(local)).map(([, [spec]]) => spec);
            if (loads.length) render = { ...render, evals: [...new Set([...render.evals, ...loads])] };
            scan.render.set(id, render);
            if (scan.uses.has(id)) scan.renderAt.set(id, cached('a', rendered, file, () => scanModule(rendered, file, true)?.at) ?? {});
          }
        }
        const specs = new Set([...[...summary.imports.values()].map((i) => i[0]), ...[...summary.exports.values()].filter((e) => typeof e !== 'string').map((e) => (e as [string, string])[0]),
          ...summary.stars, ...summary.evals, ...summary.stmts.flatMap((st) => st.dyn)]);
        const resolved = new Map<string, string>();
        await Promise.all([...specs].map(async (spec) => { const r = await this.resolve(spec, id); if (r && !r.external) resolved.set(spec, r.id); }));
        scan.resolved.set(id, resolved);
      }));
      await summarizeAll([...reaching]);
      // and the modules an app module's `export *` brings names from (`export * from "react-leaflet"` in a client file, a
      // components/ui barrel a web island's importer imports): dom-exports.ts expandedExports
      const nm = `${path.sep}node_modules${path.sep}`;
      const done = new Set<string>();
      let more = [...new Set([...reaching].flatMap((id) => [id, ...scan.graph.get(id) ?? []]))]
        .filter((id) => !id.includes(nm) && STAR.test(this.getModuleInfo(id)?.code ?? ''));
      while (more.length) {
        await summarizeAll(more.filter((id) => !scan.summaries.has(id)));
        for (const id of more) done.add(id);
        more = [...new Set(more.flatMap((id) => (scan.summaries.get(id)?.stars ?? []).map((spec) => scan.resolved.get(id)?.get(spec) ?? '')))]
          .filter((t) => t && !done.has(t) && this.getModuleInfo(t)?.code != null);
      }
    },
  };
}

export const STAR = /\bexport\s*\*\s*from\b/;
/** A module that can pass what it is given on: it names `children`, spreads props into an element, or re-exports (a
 *  components barrel). Its importers' elements may reach a web island it renders (islands.ts forwarding). */
export const PASSES = /\bchildren\b|\{\s*\.\.\.[\w$]+\s*\}|\bexport\s*(\*|\{[^}]*\})\s*from\b/;

/** The names a module's `export *`s bring as the scan saw them (dom-exports.ts expandedExports; the module's own too):
 *  [] without stars; a star whose names are not known (a UMD bundle) brings none (the web island proxy passes them
 *  through: islands.ts webProxies). */
export const starNames = (scan: DomScan, id: string) => (scan.summaries.get(id)?.stars.length
  ? expandedExports(id, (m) => scan.summaries.get(m) ?? null, (m, spec) => scan.resolved.get(m)?.get(spec) ?? null, true) ?? [] : []);

/** "app/x.tsx" for project files, "chart.js/dist/chart.js" for packages. */
export function displayId(root: string, id: string): string {
  if (id.startsWith(STUB)) return id.slice(STUB.length);
  const nm = id.lastIndexOf(`${path.sep}node_modules${path.sep}`);
  if (nm >= 0) return id.slice(nm + 14).split(path.sep).join('/');
  return path.relative(root, id).split(path.sep).join('/');
}

/** The package of a node_modules path ("@scope/name"), or null for project files. */
function packageOf(root: string, id: string): string | null {
  if (!id.includes(`${path.sep}node_modules${path.sep}`)) return null;
  const parts = displayId(root, id).split('/');
  return parts.slice(0, parts[0].startsWith('@') ? 2 : 1).join('/');
}

/** A config entry ("app/x.tsx", "chart.js") names this module. */
export function matchesEntry(root: string, entry: string, id: string): boolean {
  const pkg = packageOf(root, id);
  return pkg !== null ? entry === pkg || displayId(root, id).startsWith(entry + '/') : displayId(root, id) === entry.replace(/^\.\//, '');
}

const EMPTY: ModuleSummary = summarize('', 'empty.js');
const EXPLICIT_WEB = { ...summarize('void 0;', 'forced.js'), opaque: true };
export const WEB_RULE = 'next-native.config.json dom.web';

/**
 * The DOM-dependent modules each island reaches, with the island that should fall back to the web for them. `registry`
 * files are the islands bundle's client modules. Config `native` entries silence modules; package entries of `web`
 * count as DOM-dependent whatever the scan found. Boundaries are registry keys, relative to `keys` (the module root,
 * next-config.ts); paths for people and config entries are relative to the project.
 */
export function domFindings(scan: DomScan, registry: { key: string; file: string }[], projectDir: string, config: DomConfig,
  keys = fs.realpathSync(projectDir)): DomFinding[] {
  const root = fs.realpathSync(projectDir);
  const dom = new Map<string, string[]>();
  const web = moduleRules(root, config.web);
  const native = moduleRules(root, config.native);
  const forced = new Set<string>();
  const realCore = process.env.NN_UI_SDK_SHIMS === '0';
  for (const id of scan.graph.keys()) {
    const rule = web(id);
    // App files named directly are already proxied. A linked package can live outside node_modules.
    if (!isNativeCopy(id) && rule && (packageOf(root, id) || !matchesEntry(root, rule, id))) {
      forced.add(id);
      dom.set(id, [WEB_RULE]);
      continue;
    }
    if (native(id) || DOM_OPTIONAL.test(packageOf(root, id) ?? '')) continue;
    // an app's own event handler that touches the DOM (focusing the input next to an addon) keeps its island native:
    // the handler degrades natively, a WebView would lose the island's React context. Libraries' handlers count.
    const use = scan.uses.get(id);
    const lite = [...REVIEWED_USES, ...(realCore ? REAL_CORE_USES : [])].filter(([re]) => re.test(id)).flatMap(([, apis]) => apis);
    const apis = [...use?.apis ?? [], ...(id.includes(`${path.sep}node_modules${path.sep}`) ? use?.events ?? [] : [])].filter((api) => !lite.includes(api));
    if (apis.length) dom.set(id, apis);
  }
  scan.guarded = new Map();
  if (!dom.size) return [];
  // Which exports of a module reach a DOM use (dom-exports.ts); an export it cannot follow counts as one.
  // modules that reach no DOM use, the runtime and React: nothing to follow; modules outside the build: unknown
  // Treat an explicitly selected package as an opaque DOM dependency even at module evaluation. This also
  // covers effects of hostless providers, side-effect-only imports and SDKs excluded from automatic analysis.
  const summary = (id: string) => forced.has(id) ? EXPLICIT_WEB : scan.summaries.get(id) ?? (scan.graph.has(id) || id.startsWith('\0') ? EMPTY : null);
  const domAt = (render: boolean) => (id: string, i: number) => {
    const apis = dom.get(id);
    if (!apis) return false;
    const at = scan.at.get(id), ra = render ? scan.renderAt.get(id) : undefined;
    // (a use only in such effects: in `at`, not in `renderAt`)
    return i < 0 || !at || apis.some((api) => !at[api] || (ra ? ra[api] ?? [] : at[api]).includes(i));
  };
  const resolve = (id: string, spec: string) => scan.resolved.get(id)?.get(spec) ?? null, deps = (id: string) => scan.graph.get(id) ?? [];
  // what decides: the reach without the effects of components that render no element of their own (dom-exports.ts
  // hostlessEffects); a module whose export reaches a DOM use only through them is guarded instead
  const render = (id: string) => forced.has(id) ? EXPLICIT_WEB : scan.render.get(id) ?? summary(id);
  const reach = exportReach(render, resolve, deps, domAt(true));
  if (scan.render.size) {
    const full = exportReach(summary, resolve, deps, domAt(false));
    for (const id of scan.render.keys()) {
      if (native(id)) continue;
      for (const name of scan.summaries.get(id)?.exports.keys() ?? []) {
        const r = reach(id, name) === null ? full(id, name) : null;
        if (!r || r.unknown) continue;
        // the uses of the statement it reached (dom-lib's measure(), not the module's every use)
        const last = r.chain.at(-1)!, at = scan.at.get(last), apis = dom.get(last) ?? [];
        const hit = r.stmt !== undefined && at ? apis.filter((api) => at[api]?.includes(r.stmt!)) : [];
        scan.guarded.set(id, [...new Set([...scan.guarded.get(id) ?? [], ...hit.length ? hit : apis])].sort());
      }
    }
  }
  const exportNamesOf = new Map<string, string[]>();
  // (and the names its `export *`s bring: `export * from "react-leaflet"`, Next's wrapper for a package without "use
  // client", in its star form; a CommonJS package's as dom-exports.ts cjsExports lists them)
  const namesOf = (id: string) => exportNamesOf.get(id)
    ?? exportNamesOf.set(id, [...new Set([...exportNames(fs.readFileSync(id, 'utf8'), id), ...starNames(scan, id)])]).get(id)!;
  const component = (n: string) => n === 'default' || /^[A-Z]\w*[a-z]\w*$/.test(n);
  // Where a web island starts: at the app component that uses the DOM, where it is rendered (island-boundary-at-use).
  // An app component file (.tsx / .jsx, not a package's) whose components reach a DOM use is a web island of those
  // exports: rendered, each is its WebIsland, wherever the element is made (web-proxy.js matches the type by value); its
  // other exports are its real values, and its own code is evaluated inside its proxy's try (islands.ts webProxies). So
  // a search for what needs a DOM stops at such a component and at such a module's evaluation (exportReach `absorb`): a
  // store, a widget manifest or a page that only imports, references or lazily loads the chart widget stays native.
  // A DOM part that is no component (a hook, a helper drawing on a canvas) is no web island: what calls it needs the
  // DOM, so the search goes on through it to the component that does. The web island is as small as can be (a time zone
  // select, not the whole form around it: a web island has none of the native islands' React context), of the module
  // only those exports (shadcn's TooltipProvider stays native beside its TooltipContent, a button.tsx's buttonVariants
  // beside its Button). A registry module (a client file the server renders) that is no app component file and reaches a
  // DOM use (a package's client module, a "use client" .ts) is a web island as a whole.
  // A DOM use at import time, in a top-level statement of an app module that is no declaration (`customElements.define(…)`,
  // `document.addEventListener(…)`), would throw where native code evaluates the module. Such a module gets the same
  // proxy (its own code evaluated inside the proxy's try; where that throws, its exports are web island proxies, and
  // the warning names it), so its evaluation needs no DOM either: what imports it stays native. Not what reads or calls
  // one of its exports that is no web island where rendered (any export of a .ts, a component file's `zoom` or `TAG`):
  // natively that value is only there when the evaluation did not throw, so the reference needs the evaluation's DOM
  // and its referrer is the web island, as before (island-boundary-at-use fix). (A use in a declaration's initializer,
  // `const c = document.createElement("canvas")`, is followed as the declaration is: through what references it.)
  const app = (id: string) => !id.includes(`${path.sep}node_modules${path.sep}`) && !id.startsWith('\0');
  const atLoad = new Set([...dom].filter(([id, apis]) => {
    const s = scan.summaries.get(id), at = scan.at.get(id);
    // A module whose sole product is custom-element registration has no export to proxy.
    // Its importer needs the DOM where it renders the tag, including a lazy import in an effect.
    if (s && !s.exports.size && !s.stars.length
      && (apis.includes('customElements.define') || apis.includes('window.customElements.define'))) return false;
    return app(id) && s && !s.opaque && at && apis.some((api) => at[api]?.some((i) => s.effects.includes(i)));
  }).map(([id]) => id));
  const appComponent = (id: string) => !forced.has(id) && app(id) && SOURCE_FILE.test(id);
  const rendered = new Map<string, boolean>();
  const absorb = (id: string, name: string | null, own = false) => own && atLoad.has(id) ? false
    : appComponent(id) && (name !== null ? component(name)
      : rendered.get(id) ?? rendered.set(id, [...scan.summaries.get(id)?.exports.keys() ?? []].some(component)).get(id)!)
    || (name === null && atLoad.has(id));
  const atUse = exportReach(render, resolve, deps, domAt(true), true, absorb);
  // Which exports of a module reach the DOM uses of one module (`target`), for the findings: a chart importing d3's math
  // beside a tooltip that portals into <body> reaches the tooltip's use, not d3-interpolate's parseSvg (never called),
  // which the module graph reaches too (chartlib-native)
  const reachTo = new Map<string, ReturnType<typeof exportReach>>();
  const reachesUse = (target: string, id: string, name: string) => {
    let r = reachTo.get(target);
    if (!r) reachTo.set(target, (r = exportReach(render, resolve, deps, (m, i) => m === target && domAt(true)(m, i), true, absorb)));
    return r(id, name) !== null;
  };
  // the modules of the islands graph, each with an importer on a path from a registry module (findings' chains)
  const from = new Map<string, string | null>();
  const starts = new Set<string>();
  for (const r of registry) {
    const start = fs.realpathSync(r.file);
    if (scan.graph.has(start)) { starts.add(start); from.set(start, null); } // (else replaced by a web island proxy)
  }
  for (const id of from.keys()) for (const next of deps(id)) if (!from.has(next)) from.set(next, id);
  const out: DomFinding[] = [];
  for (const id of from.keys()) {
    const start = starts.has(id), componentFile = appComponent(id), load = atLoad.has(id);
    if (!(start || componentFile || load) || !(scan.summaries.has(id) || dom.has(id))) continue;
    const prefix: string[] = [];
    for (let at: string | null = id; at !== null; at = from.get(at)!) prefix.unshift(at);
    if (load && !start && !componentFile) { // (as a whole: its evaluation)
      out.push({ boundary: moduleKey(keys, id), chain: collapse(root, prefix), module: displayId(root, id), apis: dom.get(id)! });
      continue;
    }
    // (a package's module whose exports are not known: as a whole, where the module graph reaches a DOM use)
    const names = scan.summaries.has(id) ? namesOf(id) : [];
    // (a registry module's exports whatever their names, as before: `export function A()`; below it, components)
    const needs = names.filter((n) => (start || !componentFile || component(n)) && atUse(id, n) !== null);
    if (names.length && !needs.length) continue;
    const whole = !componentFile || needs.length === names.length;
    // the DOM-using modules it reaches through those exports
    const via = new Map<string, string | null>([[id, null]]);
    for (const m of via.keys()) {
      const apis = dom.get(m);
      const exports = apis ? needs.filter((n) => reachesUse(m, id, n)) : [];
      if (apis && (forced.has(m) || !native(id)) && (!names.length || exports.length)) {
        const tail: string[] = [];
        for (let at = m; at !== id; at = via.get(at)!) tail.unshift(at);
        out.push({ boundary: moduleKey(keys, id), chain: collapse(root, [...prefix, ...tail]), module: displayId(root, m), apis, ...(whole ? {} : { exports }) });
      }
      for (const next of deps(m)) if (!via.has(next)) via.set(next, m);
    }
  }
  return out.sort((a, b) => a.boundary.localeCompare(b.boundary) || a.module.localeCompare(b.module));
}

/** Display ids along a path, consecutive files of one package collapsed into its name. */
function collapse(root: string, ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const label = packageOf(root, id) ?? displayId(root, id);
    if (out.at(-1) !== label) out.push(label);
  }
  return out;
}

/** One line per finding: `app/chart.tsx → chart.js uses document.createElement, ResizeObserver`. */
export function describeFinding(f: DomFinding): string {
  // from the module that falls back (a file below the client module that imports it, with or without "use client"):
  // the web island is that module, not its importer
  const at = f.chain.findIndex((c) => f.boundary.endsWith('/' + c));
  const chain = at > 0 ? f.chain.slice(at) : f.chain;
  return `${chain.join(' → ')} uses ${f.apis.slice(0, 4).join(', ')}${f.apis.length > 4 ? ` (+${f.apis.length - 4})` : ''}`
    + (at > 0 ? ` (imported by ${f.chain[at - 1]})` : '');
}

/** The islands build's rewrite of the download-link forms and <body>'s classes to document-lite (runtime/web/document.js),
 *  where they are written: `document.createElement("a")`, `("style")` (a run-time sheet) and `("span" | "div")` (a measuring
 *  element), `document.createElementNS(SVG, "g")` (a transform reader; also `window.` / `globalThis.`
 *  / `self.document`, as the scan reads them), `document.body.appendChild/removeChild(`, `document.body.classList`
 *  / `.className` / `.style` / `.scrollTop` / `.scrollLeft` / its attributes / its listeners (BODY_MEMBERS), `getComputedStyle(document.body, …)`,
 *  `createPortal(x, document.body)`. Other uses of `document.body` and
 *  `document.createElement` stay DOM uses (the scan reports them). A class's private `#document` is not the global: never
 *  rewritten (`this.#__nnDocument` is an undeclared private name: pdf.js failed the whole islands build). */
export function downloadLinks(): RolldownPlugin {
  return {
    name: 'nn-download-links',
    transform: {
      filter: { code: { include: /document\??\.(createElement\(\s*["'`](?:a|style|span|div)["'`]\s*\)|createElementNS\(\s*["'`]http:\/\/www\.w3\.org\/2000\/svg["'`]\s*,\s*["'`]g["'`]\s*\)|body\s*[,)]|body\??\.(appendChild\(|removeChild\(|classList\b|className\b|style\b|scrollTop\b|scrollLeft\b|setAttribute\b|getAttribute\b|removeAttribute\b|hasAttribute\b|toggleAttribute\b|dataset\b|innerHTML\b|outerHTML\b|addEventListener\b|removeEventListener\b|dispatchEvent\b))/ } },
      handler: (code) => ({
        code: code
          .replace(/(?<![\w$.#])(?:(?:window|globalThis|self)\.)?document\.createElement\(\s*(["'`])(a|style|span|div)\1\s*\)/g, '__nnDocument.createElement("$2")')
          .replace(/(?<![\w$.#])(?:(?:window|globalThis|self)\.)?document\.createElementNS\(\s*(["'`])http:\/\/www\.w3\.org\/2000\/svg\1\s*,\s*(["'`])g\2\s*\)/g, '__nnDocument.createElementNS("http://www.w3.org/2000/svg", "g")')
          .replace(/(?<!#)\b(?:window\.)?document\.body\.(appendChild|removeChild)\(/g, '__nnDocument.body.$1(')
          .replace(BODY_REWRITE, '__nnDocument.body$1$2')
          // getComputedStyle(document.body[, pseudo]): document-lite's <body> (the scan passes it as such, with any arguments)
          .replace(/\bgetComputedStyle\(\s*(?:window\.)?document\.body\s*(?=[,)])/g, 'getComputedStyle(__nnDocument.body')
          // createPortal(x, document.body): document-lite's <body>, the page's (an argument's `document.body` in a module that
          // portals: the scan passes only createPortal's container, other calls given it stay DOM uses)
          .replace(/\bcreatePortal\b/.test(code) ? /(?<![\w$.#])(?:window\.)?document\.body(?=\s*[,)])/g : /$^/, '__nnDocument.body'),
      }),
    },
  };
}

// `x instanceof HTMLElement` (Element, Node, SVGElement, HTMLInputElement…) asks whether x is a DOM node; in a native
// island the elements it renders are (their host instances have the Element members: forms.js), nothing else is. The
// islands build tests against `__nnDomClass("HTMLElement")` (prelude.js, forms.js) instead of a ReferenceError (vaul's
// cleanup, a provider's `e.target instanceof HTMLElement` keydown guard, shadcn's message scroller keeping its content's
// element children). Runs before the scan, which then sees no DOM global there. A module's own binding of that name is
// left alone.
const DOM_CLASS = '(?:HTML|SVG)\\w*Element|Element|Node|Text|Document|ShadowRoot';
const INSTANCEOF = new RegExp(`\\binstanceof\\s+(?:(?:window|globalThis|self)\\s*\\.\\s*)?(?:${DOM_CLASS})\\b`);
const IS_DOM_CLASS = new RegExp(`^(?:${DOM_CLASS})$`);
export function domInstanceofChecks(): RolldownPlugin {
  return {
    name: 'nn-dom-instanceof',
    transform: {
      filter: { code: { include: INSTANCEOF } },
      handler(code, id) {
        const parsed = parseSync(id.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
        if (parsed.errors.length) return null;
        const declared = new Set<string>();
        const checks: { start: number; end: number; cls: string }[] = [];
        const visit = (n: Node, parent: Node | null, key: string) => {
          if (n.type === 'Identifier' && ((parent?.type === 'VariableDeclarator' && key === 'id') || (/Function|Class/.test(parent?.type ?? '') && key === 'id')
            || key === 'params' || parent?.type?.startsWith('Import') || parent?.type === 'ArrayPattern' || parent?.type === 'RestElement'
            || parent?.type === 'CatchClause' || (parent?.type === 'AssignmentPattern' && key === 'left') || (parent?.type === 'Property' && key === 'value'))) {
            declared.add(n.name as string);
          }
          if (n.type === 'BinaryExpression' && n.operator === 'instanceof' && isNode(n.right)) {
            const r = n.right;
            const cls = r.type === 'Identifier' ? name(r)
              : r.type === 'MemberExpression' && !r.computed && GLOBAL_OBJECTS.has(name(r.object) ?? '') ? name(r.property) : null;
            if (cls && IS_DOM_CLASS.test(cls)) checks.push({ start: r.start as number, end: r.end as number, cls });
          }
          for (const k in n) {
            if (k === 'type' || k === 'start' || k === 'end') continue;
            const v = n[k];
            if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c, n, k); } else if (isNode(v)) visit(v, n, k);
          }
        };
        visit(parsed.program as unknown as Node, null, '');
        const global = checks.filter((c) => !declared.has(c.cls)).sort((a, b) => b.start - a.start);
        if (!global.length) return null;
        let out = code;
        for (const c of global) out = out.slice(0, c.start) + `__nnDomClass(${JSON.stringify(c.cls)})` + out.slice(c.end);
        return { code: out };
      },
    },
  };
}

/** Bare `document` values written as document-lite (`__nnDocument`): the DOM scan's own pass finds them (scanModule's
 *  `bare`: a value kept or fallen back to, not a test of it, not `typeof document`, not `document.x`; none in a module that
 *  binds the name) and domScan rewrites them, so the islands build parses each module once. */
export function writeBare(code: string, bare: BareDocument[]): string {
  let out = code;
  for (const c of [...bare].sort((x, y) => y.start - x.start)) out = out.slice(0, c.start) + (c.shorthand ? 'document: __nnDocument' : '__nnDocument') + out.slice(c.end);
  return out;
}
/** The same rewrite alone (tests). */
export function bareDocuments() {
  return { transform: { handler(code: string, id: string) { const bare: BareDocument[] = []; scanModule(code, id, false, bare); return bare.length ? { code: writeBare(code, bare) } : null; } } };
}

/** "Am I in a browser?" probes that hold in an island (typeof-document-libraries). The islands bundle's define makes
 *  `typeof document` "undefined" (and the global has no `document`, so `typeof window.document` is too): DOM code behind
 *  such a test takes its no-DOM path and leaves the build, which keeps components native. But islands run on the
 *  client, with a window and document-lite (runtime/web/document.js), and libraries guard those members too: @supabase/ssr's
 *  cookie storage read nothing back (`getAll` compiled to `return []`: a signed-in app sent no token and went back to its
 *  sign-in screen), supabase-js never redirected for OAuth (`if (isBrowser()) location.assign(url)`), @ai-sdk/react's
 *  useChat never listened for visibilitychange (ai-sdk-chat-video). Two forms take their browser answer (`true` /
 *  `false` in place of the probe; DOM code anywhere else keeps its no-DOM path):
 *  - a test whose guarded code uses `document` only through GUARD_MEMBERS and has nothing else the DOM scan counts
 *    (uses(): with what its names are bound to in the module): `if (P) …` / `P ? … : …` / `P && …` (also inside an
 *    `&&` chain: `typeof window !== "undefined" && P`), and the negated `if (N) return …; <guarded>` (also `if (N) {
 *    …; return; }`), `if (N) … else <guarded>`, `N ? … : <guarded>`, `N || <guarded>`; not one whose value is kept in a
 *    name (kept()). What the module does not show stays unseen (an imported helper, a method of a parameter, a global
 *    the runtime lacks that the scan does not count: LIMITS). P / N: `typeof document`, `typeof
 *    window.document` (globalThis, self) against "undefined" (`!==` / `!=` / `===` / `==`, either order) or minified
 *    against "u" (`typeof document < "u"`);
 *  - a probe function: one whose result is only an `&&` chain of such tests for `window`, `document` and `navigator`
 *    (supabase-js' `isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined'`, @supabase/ssr's
 *    with `typeof window.document`): its callers live elsewhere, and the DOM they guard is in the build either way
 *    (a call is no constant), where the scan judges it as written.
 *  GUARD_MEMBERS are the document-lite members whose use the scan never counts and that hand nothing on to DOM code:
 *  not `head` / `documentElement` / `body` / queries (what is done with the element they return can be DOM use). */
const GUARD_MEMBERS = new Set(['addEventListener', 'removeEventListener', 'visibilityState', 'hidden', 'cookie', 'title',
  'activeElement', 'hasFocus', 'fullscreenElement', 'fullscreenEnabled', 'exitFullscreen', 'defaultView']);
// The bundle defines these same members for both dot and string-literal access. Keep dynamic keys conservative.
function staticMemberKey(n: Node): string | null {
  const prop = n.property as Node;
  if (!n.computed) return name(prop);
  if (prop.type === 'Literal' && typeof prop.value === 'string') return prop.value;
  if (prop.type === 'TemplateLiteral' && !(prop.expressions as Node[]).length)
    return (prop.quasis as { value: { cooked: string | null } }[])[0].value.cooked;
  return null;
}
function guardKey(n: Node): string | null {
  const key = staticMemberKey(n);
  return key && GUARD_MEMBERS.has(key) ? key : null;
}
const GLOBAL_OBJECT = /^(?:window|globalThis|self)$/;
/** What a native island's global object has (the islands runtime: src/runtime/web/index.js's globals, web/window.js, the
 *  engine's built-ins; env-probe-shapes.test.ts checks the list against an islands build in JavaScriptCore, both ways),
 *  and navigator's members (web/navigator.js). Guarded code that reads any other global, `window.<x>` (self, globalThis,
 *  parent, top, frames) or `navigator.<x>` keeps the no-DOM answer: Chrome's path would throw natively (`new Audio()`,
 *  `window.parent.print`, `navigator.connection.saveData`: env-probe-sweep-fix). Not the engine names Hermes may
 *  lack (WebAssembly, Float16Array, Iterator, FinalizationRegistry, Atomics); `__nn…` is the runtime's own; `require`,
 *  `module`, `exports`, `arguments`, `global` (the islands' define) are a module's. */
export const ISLAND_GLOBALS = new Set(`AbortController AbortSignal AggregateError AnimationEvent Array ArrayBuffer AuthenticatorAssertionResponse AuthenticatorAttestationResponse AuthenticatorResponse BarcodeDetector BigInt BigInt64Array
  BigUint64Array Blob BlobEvent Boolean BroadcastChannel CSS ClipboardEvent CloseEvent CompositionEvent CompressionStream ContactsManager Credential CredentialsContainer Crypto CustomEvent DOMException
  DOMStringList DataView Date DecompressionStream DeviceMotionEvent DeviceMotionEventAcceleration DeviceMotionEventRotationRate
  DeviceOrientationEvent Document DragEvent Element Error ErrorEvent EvalError Event EventSource EventTarget File FileList FileReader
  FileSystemDirectoryHandle FileSystemFileHandle FileSystemHandle FileSystemWritableFileStream Float32Array Float64Array FocusEvent FormData
  Function Geolocation GeolocationCoordinates GeolocationPosition GeolocationPositionError HTMLAnchorElement HTMLBodyElement HTMLButtonElement
  HTMLDivElement HTMLElement HTMLHtmlElement HTMLIFrameElement HTMLImageElement HTMLInputElement HTMLSelectElement HTMLTextAreaElement
  HashChangeEvent Headers History IDBCursor IDBCursorWithValue IDBDatabase IDBFactory IDBIndex IDBKeyRange IDBObjectStore IDBOpenDBRequest
  IDBRecord IDBRequest IDBTransaction IDBVersionChangeEvent Image ImageBitmap Infinity InputEvent Int16Array Int32Array Int8Array IntersectionObserver Intl
  JSON KeyboardEvent Location Map Math MediaDevices MediaQueryList MediaRecorder MediaStream MediaStreamTrack MessageChannel MessageEvent MessagePort MouseEvent MutationObserver MutationRecord NaN NavigateEvent Navigation NavigationDestination Navigator Node NodeFilter Number
  Object PageTransitionEvent PerformanceObserver PermissionStatus Permissions PointerEvent PopStateEvent ProgressEvent Promise PromiseRejectionEvent Proxy PublicKeyCredential
  RangeError ReadableStream ReferenceError Reflect RegExp Request ResizeObserver Response SVGElement SVGSVGElement Screen ScreenOrientation Set Storage StorageEvent
  StorageManager String SubmitEvent SubtleCrypto Symbol SyntaxError Text TextDecoder TextDecoderStream TextEncoder TextEncoderStream TextTrack
  ToggleEvent Touch TouchEvent TouchList TransformStream TransitionEvent TypeError UIEvent URIError URL URLSearchParams Uint16Array Uint32Array
  Uint8Array Uint8ClampedArray VTTCue WakeLock WakeLockSentinel WeakMap WeakRef WeakSet WebSocket WheelEvent Window WritableStream XMLHttpRequest XMLHttpRequestEventTarget
  XMLHttpRequestUpload addEventListener alert atob btoa cancelAnimationFrame cancelIdleCallback clearImmediate clearInterval clearTimeout
  closed confirm console createImageBitmap crypto decodeURI decodeURIComponent devicePixelRatio dispatchEvent encodeURI encodeURIComponent escape eval fetch
  frameElement frames getComputedStyle globalThis history indexedDB innerHeight innerWidth isFinite isNaN isSecureContext length localStorage
  location matchMedia name navigation navigator next nn ondevicemotion ondeviceorientation onerror onrejectionhandled ontouchcancel ontouchend
  ontouchmove ontouchstart onunhandledrejection open opener origin outerHeight outerWidth pageXOffset pageYOffset parent parseFloat parseInt
  performance postMessage process prompt queueMicrotask removeEventListener reportError requestAnimationFrame requestIdleCallback screen scroll scrollBy
  scrollTo scrollX scrollY self sessionStorage setImmediate setInterval setTimeout structuredClone top undefined unescape viewport
  visualViewport window`.split(/\s+/));
/** What a native island has only as a stand-in (corpus-resweep-7), not as a global: the islands build turns a bare
 *  `<name>` into `__nn<name>` and `typeof <name>` into `typeof __nnNo<name>` (no such global: "undefined"), and the global
 *  object has none, so a feature test (`typeof DOMParser`, `window.DOMParser`) keeps its no-DOM path (islands.ts
 *  DOCUMENT_LITE). DOMParser constructs, so a library that makes one when it loads (hast-util-from-html-isomorphic) loads
 *  natively, and a parse throws the "needs a DOM" error (runtime/web/dom-parser.js). */
export const STAND_INS = ['DOMParser'];
const STAND_IN_NAME = new RegExp(`\\b__nn(?:No)?(${STAND_INS.join('|')})\\b`, 'g');
export const NAVIGATOR_MEMBERS = new Set(`appCodeName appName appVersion canShare clipboard constructor contacts cookieEnabled credentials devicePosture
  geolocation hardwareConcurrency language languages maxTouchPoints mediaDevices onLine permissions platform product sendBeacon share storage userAgent
  vendor vibrate wakeLock webdriver`.split(/\s+/));
const MODULE_NAMES = new Set(['require', 'module', 'exports', 'arguments', 'global']);
const islandGlobal = (s: string) => ISLAND_GLOBALS.has(s) || MODULE_NAMES.has(s) || s.startsWith('__nn');
/** the global object as guarded code reaches it (`window`, `self`, `parent`, `window.top` …: one object in an island) */
const WINDOW_NAMES = new Set(['window', 'self', 'globalThis', 'parent', 'top', 'frames']);
/** members whose value is an element or a document (aria-hidden's `target.ownerDocument.body`): DOM wherever they are read */
const DOM_HANDLES = new Set(['ownerDocument', 'body', 'documentElement', 'head']);
type Probe = { node: Node; defined: boolean; what: 'document' | 'other' };
const unparen = (n: Node | undefined): Node | undefined => (n?.type === 'ParenthesizedExpression' ? unparen(n.expression as Node) : n);

/** A per-parse scope index for document probes and ambiguous local names in the DOM scan. */
function documentBindings() {
  /** every node's parent (a symbol key: the AST walks read string keys only), for scope lookups */
  const PARENT = Symbol('parent');
  const parentOf = (n: Node) => (n as unknown as { [PARENT]?: Node })[PARENT];
  const scopes = new WeakMap<Node, Map<string, Node | null>>();
  const patternNames = (p: Node | undefined, out: string[] = []): string[] => {
    if (!p) return out;
    if (p.type === 'Identifier') out.push(p.name as string);
    else if (p.type === 'AssignmentPattern') patternNames(p.left as Node, out);
    else if (p.type === 'RestElement') patternNames(p.argument as Node, out);
    else if (p.type === 'ArrayPattern') for (const e of p.elements as Node[]) patternNames(e ?? undefined, out);
    else if (p.type === 'ObjectPattern') for (const e of p.properties as Node[]) patternNames(e.type === 'RestElement' ? e : e.value as Node, out);
    return out;
  };
  /** the names a scope node binds: a function's or class's own node, a single-name declarator's initializer, else null
   *  (parameters, patterns, imports: values the module does not show) */
  const bindings = (scope: Node): Map<string, Node | null> | null => {
    let m = scopes.get(scope);
    if (m) return m;
    const fn = /Function/.test(scope.type);
    if (!fn && !['BlockStatement', 'Program', 'StaticBlock', 'SwitchStatement', 'CatchClause', 'ForStatement', 'ForInStatement', 'ForOfStatement', 'ClassExpression'].includes(scope.type)) return null;
    m = new Map();
    const add = (st: Node | undefined, vars: boolean) => {
      if (!st) return;
      if (/^Export(Named|Default)Declaration$/.test(st.type)) return add(st.declaration as Node, vars);
      if ((st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration') && (st.id as Node)?.name) m!.set((st.id as Node).name as string, st);
      else if (st.type === 'VariableDeclaration' && (!vars || st.kind === 'var'))
        for (const d of st.declarations as Node[]) {
          const names = patternNames(d.id as Node);
          for (const nm of names) m!.set(nm, (d.id as Node).type === 'Identifier' ? unparen(d.init as Node) ?? null : null);
        }
      else if (st.type === 'ImportDeclaration') for (const sp of st.specifiers as Node[]) m!.set((sp.local as Node).name as string, null);
    };
    // `var` anywhere in a function (or the module) body, not inside nested functions
    const hoist = (n: Node) => {
      if (n !== scope && /Function/.test(n.type)) return;
      if (n.type === 'VariableDeclaration' && n.kind === 'var') add(n, true);
      for (const k of Object.keys(n)) {
        if (k === 'type' || k === 'start' || k === 'end') continue;
        const v = n[k];
        if (Array.isArray(v)) { for (const c of v) if (c && typeof c === 'object' && 'type' in c) hoist(c as Node); }
        else if (v && typeof v === 'object' && 'type' in (v as object)) hoist(v as Node);
      }
    };
    if (fn) {
      for (const p of scope.params as Node[]) for (const nm of patternNames(p)) m.set(nm, null);
      if (scope.type === 'FunctionExpression' && (scope.id as Node)?.name) m.set((scope.id as Node).name as string, scope);
      hoist(scope);
    } else if (scope.type === 'CatchClause') for (const nm of patternNames(scope.param as Node)) m.set(nm, null);
    else if (/^For/.test(scope.type)) add((scope.init ?? scope.left) as Node, false);
    else if (scope.type === 'ClassExpression') { if ((scope.id as Node)?.name) m.set((scope.id as Node).name as string, scope); }
    else {
      const list = scope.type === 'SwitchStatement' ? (scope.cases as Node[]).flatMap((c) => c.consequent as Node[]) : scope.body as Node[];
      for (const st of list) add(st, false);
      if (scope.type === 'Program') hoist(scope);
    }
    scopes.set(scope, m);
    return m;
  };
  const bindingScope = (id: Node): Node | undefined => {
    for (let p = parentOf(id); p; p = parentOf(p)) {
      if (bindings(p)?.has(id.name as string)) return p;
    }
    return undefined;
  };
  /** what a name refers to where it is used: the nearest scope that binds it (undefined: a global) */
  const binding = (id: Node): Node | null | undefined => {
    const scope = bindingScope(id);
    return scope && bindings(scope)!.get(id.name as string);
  };
  const indexParents = (n: Node) => {
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c === 'object' && 'type' in c) { (c as { [PARENT]?: Node })[PARENT] = n; indexParents(c as Node); } }
      else if (v && typeof v === 'object' && 'type' in (v as object)) { (v as { [PARENT]?: Node })[PARENT] = n; indexParents(v as Node); }
    }
  };
  const isDocumentRef = (n: Node | undefined) => n?.type === 'Identifier' ? n.name === 'document' && binding(n) === undefined
    : n?.type === 'MemberExpression' && !n.computed && (n.property as Node)?.name === 'document'
      && (n.object as Node)?.type === 'Identifier' && GLOBAL_OBJECT.test((n.object as Node).name as string)
      && binding(n.object as Node) === undefined;
  const documentAlias = (value: Node | undefined): Node | null => {
    let obj = value;
    let seen: Set<Node> | undefined;
    while (obj?.type === 'Identifier') {
      obj = binding(obj) ?? undefined;
      if (!obj) break;
      if (isDocumentRef(obj) || (name(obj) === '__nnDocument' && binding(obj) === undefined)) return obj;
      if (obj.type !== 'Identifier' || seen?.has(obj)) break;
      (seen ??= new Set()).add(obj);
    }
    return null;
  };
  return { indexParents, parentOf, binding, bindingScope, isDocumentRef, documentAlias };
}

/** `typeof document` tests documentLiteGuards left folded for no DOM reason (env-probe-sweep): their value leaves what it
 *  can judge (exported, passed on, kept in a value later tested elsewhere), so natively they read "no DOM" where Chrome's
 *  path may have worked. Module id → lines; every islands build fills it (check lists them, dev prints them once). */
export const unjudgedProbes = new Map<string, number[]>();
export function documentLiteGuards(notice?: (id: string, lines: number[]) => void, skip: (id: string) => boolean = () => false): RolldownPlugin {
  const { indexParents, parentOf, binding, bindingScope, isDocumentRef, documentAlias } = documentBindings();
  const lit = (n: Node | undefined) => (n?.type === 'Literal' || n?.type === 'StringLiteral') && typeof n.value === 'string' ? n.value as string : null;
  // also a name bound to a string literal (SWR: `const STR_UNDEFINED = 'undefined'; … typeof document != STR_UNDEFINED`)
  const str = (n: Node | undefined) => lit(n) ?? (n?.type === 'Identifier' && parentOf(n) ? lit(binding(n) ?? undefined) : null);
  /** `typeof X` compared with "undefined" / "u": whether it tests X as defined, and what X is */
  const probe = (raw: Node | undefined): Probe | null => typeofProbe(raw) ?? keptProbe(raw);
  /** a test of a name bound to a probe chain (SWR's module-level `const isDocumentDefined = typeof document !=
   *  STR_UNDEFINED`, react-hook-form's `isWeb`): each such test is judged as a probe there (the name's value, exported
   *  or passed on, keeps the no-DOM answer); `!name` tests it as undefined */
  let code = '';
  let keptInits = new Set<Node>();
  const keptProbe = (raw: Node | undefined): Probe | null => {
    let n = unparen(raw), defined = true;
    if (n?.type === 'UnaryExpression' && n.operator === '!') { n = unparen(n.argument as Node); defined = false; }
    if (n?.type !== 'Identifier' || !parentOf(n)) return null;
    const init = binding(n);
    const decl = init && parentOf(init), kind = decl && parentOf(decl)?.kind;
    if (!init || decl?.type !== 'VariableDeclarator' || (decl.id as Node)?.name !== n.name) return null;
    if (kind !== 'const' && new RegExp(`(?<![\\w$.])${(n.name as string).replace(/\$/g, '\\$')}\\s*(?:[-+*/|&]?=(?!=)|\\+\\+|--)`).test(code.slice(decl.end as number))) return null;
    const ps = chain(init, '&&').map(typeofProbe);
    if (!ps.every((x) => x?.defined) || !ps.some((x) => x!.what === 'document')) return null;
    keptInits.add(init);
    return { node: unparen(raw)!, defined, what: 'document' };
  };
  const typeofProbe = (raw: Node | undefined): Probe | null => {
    const n = unparen(raw);
    if (n?.type !== 'BinaryExpression') return null;
    const l = unparen(n.left as Node), r = unparen(n.right as Node);
    const typeOf = (x: Node | undefined) => (x?.type === 'UnaryExpression' && x.operator === 'typeof' ? unparen(x.argument as Node) : undefined);
    const [arg, lit, flipped] = typeOf(l) ? [typeOf(l), str(r), false] : typeOf(r) ? [typeOf(r), str(l), true] : [undefined, null, false];
    if (!arg || !lit) return null;
    const op = n.operator as string;
    let defined: boolean;
    if (lit === 'undefined' && /^[!=]==?$/.test(op)) defined = op.startsWith('!');
    else if (lit === 'u' && (op === '<' || op === '>')) defined = (op === '<') !== flipped;
    else return null;
    if (isDocumentRef(arg)) return { node: n, defined, what: 'document' };
    const other = arg.type === 'Identifier' && /^(?:window|navigator|globalThis|self)$/.test(arg.name as string);
    return other ? { node: n, defined, what: 'other' } : null;
  };
  /** the operands of a `&&` (or `||`) chain */
  const chain = (raw: Node | undefined, op: '&&' | '||'): Node[] => {
    const n = unparen(raw);
    return n?.type === 'LogicalExpression' && n.operator === op ? [...chain(n.left as Node, op), ...chain(n.right as Node, op)] : n ? [n] : [];
  };
  /** how `nodes` use `document` (or `window.document`; other probes aside): only as `.<GUARD_MEMBERS>` ('lite'), not at
   *  all ('none'), otherwise ('dom'); with what the names they use are bound to in the module, followed by scope (its
   *  functions, classes and initializers; not parameters or imports): Headless UI's onDocumentReady guards
   *  `document.addEventListener("DOMContentLoaded", check); check()`, and `check` reads `document.readyState` (the
   *  corpus' starter-blog). 'lite' code is then scanned as the DOM scan reads a module (scanModule): anything it counts
   *  (`new DOMParser`, `window.getSelection()`, `el.ownerDocument.createElement`) makes it 'dom'. */
  /** the global object as code reaches it: `window`, `self`, `parent` … not bound in the module, `window.top` */
  const windowRef = (raw: Node | undefined): boolean => {
    const n = unparen(raw);
    if (n?.type === 'Identifier') return WINDOW_NAMES.has(n.name as string) && !!parentOf(n) && binding(n) === undefined;
    return n?.type === 'MemberExpression' && !n.computed && WINDOW_NAMES.has((n.property as Node).name as string) && windowRef(n.object as Node);
  };
  const navigatorRef = (raw: Node | undefined): boolean => {
    const n = unparen(raw);
    if (n?.type === 'Identifier') return n.name === 'navigator' && !!parentOf(n) && binding(n) === undefined;
    return n?.type === 'MemberExpression' && !n.computed && (n.property as Node).name === 'navigator' && windowRef(n.object as Node);
  };
  const memberName = (n: Node) => (!n.computed ? (n.property as Node).name as string : lit(n.property as Node));
  // A direct global member has a bundle define. Only a bare 'document' initializer is rewritten by writeBare.
  // Follow local names in their declaring scope. A cycle does not identify a document.
  const documentMember = (n: Node, onPortal?: (doc: Node, callee: Node) => void): 'lite' | 'dom' | null => {
    if (n.type !== 'MemberExpression') return null;
    const obj = unparen(n.object as Node);
    // The portal shim accepts the page body. Keep other uses of the element guarded, including a
    // same-named local function or a callback parameter shadowing React DOM's export.
    if (obj?.type === 'Identifier' && isDocumentRef(obj) && !n.computed && name(n.property) === 'body') {
      const call = parentOf(n);
      if (call?.type === 'CallExpression' && (call.arguments as Node[])[1] === n) {
        const callee = unparen(call.callee as Node);
        const member = callee?.type === 'MemberExpression' && memberName(callee) === 'createPortal';
        const ref = member ? unparen(callee.object as Node) : callee;
        const scope = ref?.type === 'Identifier' && bindingScope(ref);
        if (scope && scope.type === 'Program' && (scope.body as Node[]).some(st => st.type === 'ImportDeclaration'
          && st.importKind !== 'type' && lit(st.source as Node) === 'react-dom' && (st.specifiers as Node[]).some(sp =>
            sp.importKind !== 'type' && name(sp.local) === name(ref) && (member ? sp.type === 'ImportNamespaceSpecifier' : name(sp.imported) === 'createPortal')))) {
          // Rewrite the same global we resolved here. Comments and parentheses can defeat downloadLinks.
          onPortal?.(obj, callee!);
          return 'lite';
        }
      }
    }
    if (isDocumentRef(obj)) return guardKey(n) ? 'lite' : 'dom';
    const target = documentAlias(obj);
    if (target) return target.type === 'Identifier' && guardKey(n) ? 'lite' : 'dom';
    return null;
  };
  /** 'bare': guarded code that passes without using `document` at all (Base UI's refs) */
  const uses = (nodes: (Node | undefined)[], id: string, code: string, onPortal: (doc: Node) => void): 'lite' | 'bare' | 'none' | 'dom' => {
    const portals = new Set<Node>();
    let lite = 0, other = false;
    const followed = new Set<Node>();
    // names the code feature-tests (`typeof attachEvent === "function" && attachEvent(…)`, `typeof window.X`): used only
    // where present (engine.io-client's unload hook)
    const tested = new Set<string>();
    // and the code's own globals (`if (window.__TSR_ROUTER_CONTEXT__) …; window.__TSR_ROUTER_CONTEXT__ = ctx`: TanStack Router)
    for (const n of nodes) if (n) for (const m of code.slice(n.start as number, n.end as number).matchAll(/(?<![\w$.])(?:window|self|globalThis)\s*\.\s*([\w$]+)\s*=(?!=)/g)) tested.add(m[1]);
    const visit = (x: Node, parent: Node | null, key: string) => {
      if (other) return;
      const feature = parent?.type === 'UnaryExpression' && parent.operator === 'typeof';
      if (feature) { const t = unparen(x); const nm = t?.type === 'Identifier' ? t.name : t?.type === 'MemberExpression' && !t.computed ? (t.property as Node).name : null; if (nm) tested.add(nm as string); }
      if (x.type === 'Identifier' && !(parent?.type === 'MemberExpression' && key === 'property' && !parent.computed)
        && !(/^(Property|MethodDefinition|PropertyDefinition|AccessorProperty)$/.test(parent?.type ?? '') && key === 'key' && !parent!.computed && !parent!.shorthand)
        && !/^(LabeledStatement|BreakStatement|ContinueStatement|MetaProperty|ExportSpecifier)$/.test(parent?.type ?? '') && parentOf(x)) {
        const f = binding(x);
        // a global islands lack (`new Audio()`): Chrome's path throws natively (a `typeof X` feature test does not)
        if (f === undefined && !feature && !islandGlobal(x.name as string) && x.name !== 'document' && !tested.has(x.name as string)) { other = true; return; }
        // (a name bound to `document` itself: read at its declarator, document-lite there)
        if (f && !followed.has(f) && !nodes.includes(f) && !isDocumentRef(f)) { followed.add(f); visit(f, null, ''); }
      }
      const member = documentMember(x, (doc, callee) => { portals.add(callee); onPortal(doc); });
      if (member) {
        if (member === 'lite') lite++; else other = true;
        return;
      }
      if (isDocumentRef(x) && !(x.type === 'Identifier' && ((parent?.type === 'MemberExpression' && key === 'property' && !parent.computed)
        || (parent?.type === 'Property' && key === 'key' && !parent.computed)))) {
        if (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') return;
        // a bare `document` value (`const target = document`) is document-lite in the islands build (writeBare)
        if (x.type === 'Identifier' && parent && valuePosition(parent, key)) lite++; else other = true;
        return;
      }
      if (x.type === 'MemberExpression' && !feature) {
        const m = memberName(x);
        // an element or a document handed on (`target.ownerDocument.body`), a window or navigator member islands lack
        // (`window.parent.print`, `navigator.connection`; assigning a new global is fine)
        if (m !== null && !x.computed && DOM_HANDLES.has(m)) { other = true; return; }
        // an element class's prototype patched through a window value (React Aria's focus tracking, whose window and
        // document come from an imported helper: `windowObject.HTMLElement.prototype.focus`)
        const of = unparen(x.object as Node);
        if (m === 'prototype' && of?.type === 'MemberExpression' && /^(?:HTML|SVG)?Element$/.test(memberName(of) ?? '')) { other = true; return; }
        const assigned = parent?.type === 'AssignmentExpression' && key === 'left';
        if (windowRef(x.object as Node) && !assigned && (m === null || !(islandGlobal(m) || m === 'document' || tested.has(m)))) { other = true; return; }
        if (navigatorRef(x.object as Node) && (m === null || !(NAVIGATOR_MEMBERS.has(m) || tested.has(m)))) { other = true; return; }
      }
      for (const k of Object.keys(x)) {
        if (k === 'type' || k === 'start' || k === 'end') continue;
        const v = x[k];
        if (Array.isArray(v)) { for (const c of v) if (c && typeof c === 'object' && 'type' in c) visit(c as Node, x, k); }
        else if (v && typeof v === 'object' && 'type' in (v as object)) visit(v as Node, x, k);
      }
    };
    for (const n of nodes) if (n) visit(n, null, '');
    if (other) return 'dom';
    if (!nodes.some((n) => n)) return 'none';
    // the guarded code and what it follows, as one generator body (await / yield / return parse there): a parse error
    // (super, a label outside) counts as DOM
    const text = [...nodes, ...followed].filter((n): n is Node => !!n && n.type !== 'ImportDeclaration').map((raw) => {
      const n = /^Export(Named|Default)Declaration$/.test(raw.type) && raw.declaration ? raw.declaration as Node : raw;
      // This second scan sees no import declarations. Normalize only the calls whose
      // bindings we proved above, leaving the actual source and shadowed calls alone.
      const start = n.start as number;
      let src = code.slice(start, n.end as number);
      for (const p of [...portals].sort((a, b) => Number(b.start) - Number(a.start))) {
        if (Number(p.start) >= start && Number(p.end) <= Number(n.end))
          src = src.slice(0, Number(p.start) - start) + 'createPortal' + src.slice(Number(p.end) - start);
      }
      return /Statement$|Declaration$/.test(n.type) ? src : `(${src});`;
    }).join('\n');
    const file = id.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx');
    // `globalThis.document.<member>` is document-lite's in the islands build (its define) as `document.<member>` is
    const wrapped = `async function* __nnGuarded() {\n${text.replace(/(?<![.\w$])(?:window|globalThis|self)\s*\.\s*document\b/g, 'document')}\n}`;
    if (parseSync(file, wrapped).errors.length) return 'dom';
    const scan = scanModule(wrapped, file, false, []);
    return scan && (scan.apis.length || scan.events?.length) ? 'dom' : lite ? 'lite' : 'bare';
  };
  /** `if (N) return;` / `if (N) { …; return; }` */
  const exits = (n: Node | undefined): boolean => {
    const s = n?.type === 'BlockStatement' ? (n.body as Node[]).at(-1) : n;
    return s?.type === 'ReturnStatement' || s?.type === 'ThrowStatement';
  };
  /** a probe function's result: the `&&` chain of positive probes it returns (with a document one), else null */
  const probeResult = (f: Node): Probe[] | null => {
    const body = f.body as Node;
    const result = f.type === 'ArrowFunctionExpression' && f.expression ? body
      : body?.type === 'BlockStatement' && (body.body as Node[]).length === 1 && (body.body as Node[])[0].type === 'ReturnStatement'
        ? (body.body as Node[])[0].argument as Node : undefined;
    if (!result) return null;
    const probes = chain(result, '&&').map(probe);
    return probes.every((p) => p && p.defined) && probes.some((p) => p!.what === 'document') ? probes.filter((p) => p!.what === 'document') as Probe[] : null;
  };
  const analyze = (source: string, id: string) => {
    code = source;
    const parsed = parseSync(id.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
    if (parsed.errors.length) return null;
    indexParents(parsed.program as unknown as Node);
    // a probe holds when every code it guards passes (one guard around other DOM code vetoes it: `if (P && x)` guards
    // both x and the consequent)
    const hold = new Map<number, Probe>(), veto = new Set<number>(), domVeto = new Set<number>(), bare = new Set<number>(), seen: Node[] = [];
    const portalReads: [number, Node][] = [];
    keptInits = new Set();
    const take = (ps: Probe[]) => { for (const p of ps) hold.set(p.node.start as number, p); };
    // (a probe's guarded code includes the chain operands after it: `if (P && document.cookie) …`)
    const guarded = (test: Node | undefined, defined: boolean, body: (Node | undefined)[]) => {
      const ops = chain(test, defined ? '&&' : '||');
      ops.forEach((op, i) => {
        const p = probe(op);
        if (!p || p.what !== 'document' || p.defined !== defined) return;
        const use = uses([...ops.slice(i + 1), ...body], id, code, doc => portalReads.push([p.node.start as number, doc]));
        if (use === 'lite' || use === 'bare') take([p]); else if (use === 'dom') { veto.add(p.node.start as number); domVeto.add(p.node.start as number); }
        if (use === 'bare') bare.add(p.node.start as number);
      });
    };
    // a test whose value is kept in a name (`const canCookie = P && typeof document.cookie === "string"`, `x = P ? a : b`)
    // stays folded: later tests of the name can guard other DOM code
    const kept = (n: Node) => {
      let x = n;
      for (let p = parentOf(x); p; x = p, p = parentOf(p)) {
        if (p.type === 'ParenthesizedExpression' || p.type === 'LogicalExpression' || (p.type === 'ConditionalExpression' && p.test !== x)
          || (p.type === 'UnaryExpression' && p.operator === '!')) continue;
        return (p.type === 'VariableDeclarator' && p.init === x) || (p.type === 'AssignmentExpression' && p.right === x && (p.left as Node).type === 'Identifier');
      }
      return false;
    };
    // a value kept in a name that is a document-lite member's value once the probe holds (SWR's `const visibilityState
    // = isDocumentDefined && document.visibilityState`): what later tests of the name see is Chrome's value, not a test
    const liteValue = (n: Node) => {
      const ops = n.type === 'LogicalExpression' && n.operator === '&&' ? chain(n, '&&') : [];
      const i = ops.findIndex((op) => probe(op)?.what === 'document');
      return i >= 0 && i < ops.length - 1 && ops.slice(i + 1).every((op) => documentMember(unparen(op)!) === 'lite');
    };
    const keptTest = (test: Node) => { for (const op of [...chain(test, '&&'), ...chain(test, '||')]) { const p = probe(op); if (p?.what === 'document') veto.add(p.node.start as number); } };
    // an effect selector isoLayoutEffects' patterns do not take (react-stately's `P || React >= 19 ?
    // (useInsertionEffect ?? useLayoutEffect) : () => {}`): the browser's effect, as isoLayoutEffects answers
    const EFFECT_NAME = /\buse(?:Layout|Insertion)Effect\b/;
    const selector = (n: Node) => {
      if (n.type !== 'ConditionalExpression') return null;
      const text = (x: Node) => code.slice(x.start as number, x.end as number);
      if (!EFFECT_NAME.test(text(n.consequent as Node)) || EFFECT_NAME.test(text(n.alternate as Node))) return null;
      const ps = chain(n.test as Node, '||').map(probe).filter((p): p is Probe => p?.what === 'document' && p.defined);
      return ps.length ? ps : null;
    };
    const visit = (n: Node, parent: Node | null, key: string) => {
      if (typeofProbe(n)?.what === 'document') seen.push(n);
      const effects = selector(n);
      if (effects) take(effects);
      else if ((n.type === 'ConditionalExpression' || n.type === 'LogicalExpression') && kept(n) && !liteValue(n)) keptTest(n.type === 'ConditionalExpression' ? n.test as Node : n);
      if (n.type === 'IfStatement' || n.type === 'ConditionalExpression') {
        guarded(n.test as Node, true, [n.consequent as Node]);
        if (n.alternate) guarded(n.test as Node, false, [n.alternate as Node]);
      } else if (n.type === 'LogicalExpression' && (n.operator === '&&' || n.operator === '||')
        && !(parent?.type === 'LogicalExpression' && parent.operator === n.operator && key === 'left')) {
        // the whole chain, from its top: each probe guards the operands after it
        const ops = chain(n, n.operator as '&&' | '||');
        ops.forEach((op, i) => { if (i < ops.length - 1) guarded(op, n.operator === '&&', ops.slice(i + 1)); });
      } else if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration') {
        const ps = probeResult(n);
        if (ps) take(ps);
      }
      // `if (N) return …;` then the rest of the block
      const list = n.type === 'BlockStatement' || n.type === 'Program' || n.type === 'StaticBlock' ? n.body as Node[]
        : n.type === 'SwitchCase' ? n.consequent as Node[] : null;
      if (list) list.forEach((s, i) => { if (s.type === 'IfStatement' && !s.alternate && exits(s.consequent as Node)) guarded(s.test as Node, false, list.slice(i + 1)); });
      for (const k of Object.keys(n)) {
        if (k === 'type' || k === 'start' || k === 'end') continue;
        const v = n[k];
        if (Array.isArray(v)) { for (const c of v) if (c && typeof c === 'object' && 'type' in c) visit(c as Node, n, k); }
        else if (v && typeof v === 'object' && 'type' in (v as object)) visit(v as Node, n, k);
      }
    };
    visit(parsed.program as unknown as Node, null, '');
    // where a test around DOM code stays folded, a test whose code uses no `document` keeps the no-DOM answer too: it
    // may read what the first one never set up (`links = document.querySelectorAll(…)` / `links.length`)
    if (domVeto.size) for (const st of bare) { veto.add(st); domVeto.add(st); }
    const held = [...hold].filter(([start]) => !veto.has(start));
    // folded for no DOM reason: not held, not around DOM, not the initializer of a name whose tests were judged
    const inKept = (n: Node) => [...keptInits].some((k) => (n.start as number) >= (k.start as number) && (n.end as number) <= (k.end as number));
    // nor a name's initializer whose every use isoLayoutEffects answered (floating-ui's `var isClient = typeof document
    // !== 'undefined'`, read only by `isClient ? useLayoutEffect : noop`): the name is read nowhere else
    const unread = (n: Node) => {
      const d = parentOf(n);
      const nm = d?.type === 'VariableDeclarator' && d.init === n && (d.id as Node).type === 'Identifier' ? (d.id as Node).name as string : null;
      return nm !== null && code.match(new RegExp(`(?<![\\w$.])${nm.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'))!.length === 1;
    };
    const unjudged = seen.filter((n) => !held.some(([st]) => st === n.start) && !domVeto.has(n.start as number) && !inKept(n) && !unread(n))
      .map((n) => code.slice(0, n.start as number).split('\n').length);
    // Keep offsets only. A cached probe must not retain the module's syntax tree.
    const edits = held.map(([start, p]) => ({ start, end: p.node.end as number, value: String(p.defined) }));
    // Several guards can reach the same portal. Edit it once, only for a guard that survived the DOM veto.
    const targets = new Set<Node>();
    for (const [start, doc] of portalReads) if (hold.has(start) && !veto.has(start)) targets.add(doc);
    for (const doc of targets) edits.push({ start: doc.start as number, end: doc.end as number, value: '__nnDocument' });
    edits.sort((a, b) => b.start - a.start);
    return { edits, unjudged };
  };
  return {
    name: 'nn-document-lite-guards',
    transform: {
      filter: { code: { include: /typeof\s*\(?\s*(?:(?:window|globalThis|self)\s*\.\s*)?document\b/ } },
      handler(source, id) {
        if (skip(id)) return null; // instrumentation-client's modules: a browser document (instrumentation.ts)
        const result = cached('document-probes', source, id, () => analyze(source, id));
        if (!result) return null;
        // The build's reporter and the public diagnostics map both receive fresh data on a cache hit.
        const { edits, unjudged } = result;
        if (unjudged.length) {
          const lines = [...unjudged];
          unjudgedProbes.set(id, lines);
          notice?.(id, lines);
        } else unjudgedProbes.delete(id);
        if (!edits.length) return null;
        let out = source;
        for (const { start, end, value } of edits) out = out.slice(0, start) + value + out.slice(end);
        return { code: out, map: null };
      },
    },
  };
}


/** axios 1.x takes its browser path natively, as in Chrome: its `platform.hasBrowserEnv` (`typeof window !== 'undefined' &&
 *  typeof document !== 'undefined'`) and `cookies.read`'s own `typeof document` test were false once the islands build folds
 *  `typeof document`, so a FormData post kept axios' application/x-www-form-urlencoded on a multipart body and no POST
 *  carried X-XSRF-TOKEN from the XSRF-TOKEN cookie (Laravel Sanctum, breeze-next). What that path uses islands have: the
 *  fetch-backed XMLHttpRequest (which sets the multipart boundary), document-lite's `cookie`, the page's `location`
 *  (`document.baseURI` in isURLSameOrigin: the page URL, as without a `<base>`). Not axios 0.x: its isURLSameOrigin parses
 *  URLs with `document.createElement("a")` (left to the DOM scan). */
/** `typeof document` in a module that creates a `<style>` element (style-inject: `if (css && typeof document !==
 *  "undefined") { … document.createElement("style") … }`) is the browser's answer ("object"): its sheet code stays in the
 *  rendered code wherever tree-shaking keeps it, and the scan judges what it does there: a run-time `<style>` is
 *  document-lite's, including text the scan can follow to the sheet. Folded to "undefined", the guarded sheet vanished and react-type-animation ran
 *  natively without its cursor (npm-sample-2-fix). After isoLayoutEffects and documentLiteGuards, which read the
 *  module's own `typeof document` tests. */
const STYLE_ELEMENT = /\.createElement\(\s*["'`]style["'`]\s*\)/;
// Some browser builds initialize their style cache as a context default,
// guarded by the element interface instead of document. The runtime has
// HTMLElement, but ordinary probes must still take the no-DOM path. Recognize
// only the inline keyed factory default. The factory still goes through the
// DOM scan, including any unsupported document operations it imports.
function sheetProbes(code: string, file: string): string {
  const factory = STYLE_ELEMENT.test(code) && /!\s*document\b/.test(code);
  if (!factory && (!code.includes('createContext') || !code.includes('HTMLElement'))) return code;
  const parsed = parseSync(file.replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  if (parsed.errors.length) return code;
  const { indexParents, parentOf, binding } = documentBindings();
  const program = parsed.program as unknown as Node;
  indexParents(program);
  const edits: [Node, string][] = [];
  const visit = (n: Node) => {
    // A style factory may also guard its return with a bare document check.
    if (factory && n.type === 'IfStatement' && isNode(n.test) && n.test.operator === '!' && name(n.test.argument) === 'document'
      && binding(n.test.argument as Node) === undefined && isNode(n.consequent) && n.consequent.type === 'ReturnStatement'
      && isNull(n.consequent.argument)) {
      let fn = parentOf(n);
      while (fn && !/Function/.test(fn.type)) fn = parentOf(fn);
      if (fn && STYLE_ELEMENT.test(code.slice(fn.start as number, fn.end as number))) edits.push([n.test, 'false']);
    }
    if (n.type === 'CallExpression' && isNode(n.callee) && (name(n.callee) ?? name(n.callee.property)) === 'createContext') {
      const arg = (n.arguments as Node[])[0];
      if (arg?.type === 'ConditionalExpression' && isNull(arg.alternate)) {
        const test = arg.test as Node, yes = arg.consequent as Node, left = test.left as Node;
        const options = yes.type === 'CallExpression' && (yes.arguments as Node[])[0];
        if (test.type === 'BinaryExpression' && ['!==', '!='].includes(String(test.operator))
          && left.type === 'UnaryExpression' && left.operator === 'typeof' && name(left.argument) === 'HTMLElement'
          && binding(left.argument as Node) === undefined && (test.right as Node).value === 'undefined'
          && options && options.type === 'ObjectExpression' && (options.properties as Node[]).some((p) => name(p.key) === 'key')) edits.push([test, 'true']);
      }
    }
    for (const k in n) {
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c); } else if (isNode(v)) visit(v);
    }
  };
  visit(program);
  for (const [e, value] of edits.reverse()) code = code.slice(0, e.start as number) + value + code.slice(e.end as number);
  return code;
}
export function runtimeSheetGuards(): RolldownPlugin {
  return {
    name: 'nn-runtime-sheet-guards',
    transform: {
      filter: { code: { include: new RegExp(STYLE_ELEMENT.source + '|typeof\\s+HTMLElement\\b') } },
      handler(code, id) {
        let out = sheetProbes(code, id.replace(/\?.*$/, ''));
        if (STYLE_ELEMENT.test(out)) out = out.replace(/\btypeof\s+document\b(?!\s*[.[$\w])/g, '"object"');
        return out === code ? null : { code: out, map: null };
      },
    },
  };
}

/** `document.createTextNode(` of a run-time `<style>` that runs while its module loads (vaul's `__insertCSS("…")`,
 *  style-inject's `styleInject(css)`, react-type-animation's top-level `!function(e){…}(css)`) written as document-lite's
 *  text node, after the scan. Even a module with other DOM uses can still be in the native bundle (a native island taking a plain part of a file that imports it: shadcn's
 *  drawer.tsx DrawerHeader beside vaul's Drawer), where its body threw on the missing `document` at load: every island of
 *  the app was blank. A render-time use outside a style element still needs a DOM. */
const TEXT_NODE = /(?<![\w$.])(?:(?:window|globalThis|self)\.)?document\.createTextNode\(/;
export function runtimeSheetText(): RolldownPlugin {
  const isTextNodeCall = (n: Node) => {
    if (n.type !== 'CallExpression' || !isNode(n.callee) || n.callee.type !== 'MemberExpression' || n.callee.computed
      || name(n.callee.property) !== 'createTextNode') return false;
    const o = n.callee.object as Node;
    return name(o) === 'document' || (o.type === 'MemberExpression' && !o.computed && name(o.property) === 'document' && GLOBAL_OBJECTS.has(name(o.object) ?? ''));
  };
  return {
    name: 'nn-runtime-sheet-text',
    transform: {
      filter: { code: { include: STYLE_ELEMENT } },
      handler(code, id) {
        if (!TEXT_NODE.test(code)) return null;
        const parsed = parseSync(id.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
        if (parsed.errors.length) return null;
        // what the module's body runs as it loads: functions it calls by name, functions it calls in place (an IIFE)
        const called = new Set<string>(), inPlace = new Set<Node>();
        const loadCalls = (e: Node | undefined): void => {
          if (!e) return;
          if (e.type === 'UnaryExpression' || e.type === 'AwaitExpression') return loadCalls(e.argument as Node);
          if (e.type === 'SequenceExpression') return (e.expressions as Node[]).forEach(loadCalls);
          if (e.type === 'ParenthesizedExpression') return loadCalls(e.expression as Node);
          if (e.type !== 'CallExpression') return;
          const c = e.callee as Node;
          if (name(c)) called.add(name(c)!);
          else if (/Function/.test(c.type)) inPlace.add(c);
          else if (c.type === 'ParenthesizedExpression' && /Function/.test((c.expression as Node).type)) inPlace.add(c.expression as Node);
        };
        for (const st of parsed.program.body as unknown as Node[]) if (st.type === 'ExpressionStatement') loadCalls(st.expression as Node);
        const at: { start: number; end: number }[] = [];
        const visit = (n: Node, fn: Node | null, fnName: string | null) => {
          if (/Function/.test(n.type)) { fnName = name(n.id) ?? null; fn = n; }
          if (n.type === 'VariableDeclarator' && isNode(n.init) && /Function/.test(n.init.type)) {
            visit(n.init, n.init, name(n.id)); return;
          }
          if (isTextNodeCall(n) && (fn === null || inPlace.has(fn) || (fnName !== null && called.has(fnName)))) {
            at.push({ start: (n.callee as Node).start as number, end: (n.callee as Node).end as number });
          }
          for (const k in n) {
            if (k === 'type' || k === 'start' || k === 'end') continue;
            const v = n[k];
            if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c, fn, fnName); } else if (isNode(v)) visit(v, fn, fnName);
          }
        };
        visit(parsed.program as unknown as Node, null, null);
        if (!at.length) return null;
        let out = code;
        for (const c of at.sort((a, b) => b.start - a.start)) out = out.slice(0, c.start) + '__nnDocument.createTextNode' + out.slice(c.end);
        return { code: out };
      },
    },
  };
}

/** recharts' `Global.isSsr` (`!(typeof window !== 'undefined' && window.document && Boolean(window.document.createElement) &&
 *  window.setTimeout)`) reads true in an island, whose global has no `document`: no animation, every tick shown however
 *  they overlap, no word wrap of a `width`-bound label, no text measured. Its DOM uses are document-lite's (a measuring
 *  `<span>`, tick labels' getElementsByClassName / getComputedStyle / getBoundingClientRect, elementFromPoint), so
 *  natively it takes the browser's answer, as in Chrome (recharts-native). */
export function rechartsBrowser(): RolldownPlugin {
  return {
    name: 'nn-recharts-browser',
    transform: {
      filter: { id: /[\\/]node_modules[\\/]recharts[\\/](?:es6|lib)[\\/]util[\\/]Global\.js$/, code: { include: /parseIsSsrByDefault\s*=|isSsr\s*:\s*!\(/ } },
      // (recharts 3: `parseIsSsrByDefault = () => !(…)`; 2: `isSsr: !(…)`)
      handler: (code) => ({ code: code.replace(/(parseIsSsrByDefault\s*=\s*(?:\(\)\s*=>|function\s*\(\)\s*\{\s*return)|isSsr\s*:)\s*!\(/, '$1 false && !('), map: null }),
    },
  };
}

const AXIOS = /^(.*[\\/]node_modules[\\/]axios)[\\/]/;
const axiosMajor = new Map<string, number>();
export function axiosBrowserEnv(): RolldownPlugin {
  return {
    name: 'nn-axios-browser-env',
    transform: {
      filter: { id: AXIOS, code: { include: /typeof\s+document|document\.baseURI/ } },
      handler(code, id) {
        const root = AXIOS.exec(id)![1];
        if (!axiosMajor.has(root)) {
          try { axiosMajor.set(root, parseInt(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, 10)); } catch { axiosMajor.set(root, 0); }
        }
        if (!(axiosMajor.get(root)! >= 1)) return null;
        return { code: code.replace(/\btypeof\s+document\b/g, '"object"').replace(/\bdocument\.baseURI\b/g, 'location.href'), map: null };
      },
    },
  };
}

/** `typeof document !== 'undefined' ? React.useLayoutEffect : noop` (Base UI's useIsoLayoutEffect; minified as
 *  `"undefined"!=typeof document?r.useLayoutEffect:…`): the islands bundle defines `typeof document` as "undefined"
 *  (guarded DOM code folds away), which turned these layout effects into no-ops, but React runs them natively as it does
 *  in a browser (base-ui-docs' InstallationBlock never adopted its provider's package manager: corpus-gaps-7). */
// `typeof document` tested as defined (`!== 'undefined'`, minified `< "u"`, either order) or as undefined (`=== 'undefined'`,
// `> "u"`: react-virtuoso's `typeof document > "u" ? useEffect : useLayoutEffect`): the effect React runs in a browser is
// the layout effect, whichever arm of the ternary names it
const Q = `["']`;
// the probe spellings (env-probe-sweep: the corpus' and ~450 packages' layout-effect selectors): `typeof document`, `typeof
// window.document` (globalThis, self: zag-js / Ark UI), the bare `globalThis?.document` / `Boolean(…)` of Radix,
// @sentry/react and HeroUI; and the effect as bundlers write a namespace import's member (`(0, $x$react).useLayoutEffect`:
// react-aria / react-stately, whose layout effects were no-ops natively)
const DOC = `(?:(?:window|globalThis|self)\\s*\\.\\s*)?document`;
// (the global object itself, not another object's `window` / `$window`; the `)` only with its `Boolean(`)
const GLOBAL_DOC = `(?<![\\w$.])(?:window|globalThis|self)\\s*\\??\\.\\s*document(?![\\w$.]|\\s*\\?\\.)`;
const DOC_TRUTHY = `(?:(?<![\\w$.])Boolean\\(\\s*${GLOBAL_DOC}\\s*\\)|${GLOBAL_DOC})`;
const DEFINED = `(?:typeof\\s+${DOC}\\s*(?:!==?\\s*${Q}undefined${Q}|<\\s*${Q}u${Q})|${Q}undefined${Q}\\s*!==?\\s*typeof\\s+${DOC}|${Q}u${Q}\\s*>\\s*typeof\\s+${DOC})`;
const UNDEFINED = `(?:typeof\\s+${DOC}\\s*(?:===?\\s*${Q}undefined${Q}|>\\s*${Q}u${Q})|${Q}undefined${Q}\\s*===?\\s*typeof\\s+${DOC}|${Q}u${Q}\\s*<\\s*typeof\\s+${DOC})`;
const EFFECT = `(?:\\(0,\\s*[\\w$]+\\)\\.|(?:[\\w$]+\\.)*)useLayoutEffect`;
const ISO_LAYOUT = new RegExp(`(?:${DEFINED}|${DOC_TRUTHY})\\s*\\?\\s*(?<eff>${EFFECT})\\s*:`, 'g');
const ISO_LAYOUT_NEG = new RegExp(`${UNDEFINED}\\s*\\?\\s*(?<other>(?:[\\w$]+\\.)*[\\w$]+)\\s*:\\s*(?<eff>${EFFECT})(?![\\w$.])`, 'g');
// `typeof document !== "undefined" ? window : null` (TanStack Virtual's useWindowVirtualizer: its scroll element; `?
// window.scrollY : 0` its first offset): islands have the window's scroll position, sizes, scrollTo and scroll / resize
// events (web/window.js), so the browser's arm is kept, as Chrome takes it (folded, the window list rendered nothing). The
// window there is document-lite's `defaultView` (the global's members, `document` = document-lite): virtual-core reads
// `"document" in el ? el.document.documentElement.scrollHeight`, which the global's `document` throws on. Also
// `window.visualViewport` (react-aria's overlay position and scroll lock, vaul: `P ? window.visualViewport : null`,
// `P && window.visualViewport`): islands have it, with the keyboard's cover (web/window.js)
const WINDOW_VALUE = new RegExp(`${DEFINED}\\s*\\?\\s*(?<win>window(?:\\.(?:scrollY|scrollX|pageYOffset|pageXOffset|innerWidth|innerHeight|visualViewport))?)\\s*:`, 'g');
const VIEWPORT_CHAIN = new RegExp(`${DEFINED}(?=\\s*&&\\s*window\\.visualViewport(?![\\w$.]|\\s*\\?\\.))`, 'g');
// a name kept from such a test, or from React's canUseDOM chain (`typeof window !== "undefined" && typeof window.document
// !== "undefined" && typeof window.document.createElement !== "undefined"`, `!!(… && window.document && …)`: @dnd-kit,
// Apollo Client), that picks the effect
const U = `!==?\\s*${Q}undefined${Q}`;
const CAN_USE_DOM = `(?:!!\\s*\\(\\s*)?typeof\\s+window\\s*${U}\\s*&&\\s*(?:typeof\\s+window\\.document\\s*${U}|window\\.document)\\s*&&\\s*(?:typeof\\s+window\\.document\\.createElement\\s*${U}|window\\.document\\.createElement)(?:\\s*\\))?`;
const ISO_FLAG = new RegExp(`(?:var|let|const)\\s+(?<id>[\\w$]+)\\s*=\\s*(?:${DEFINED}|${DOC_TRUTHY}|${CAN_USE_DOM})\\s*[;,\\n]`, 'g');
// @use-gesture/core gates element input on a DOM flag. Native implements pointer
// events and capture. Only change the return expression using that exact binding.
const DOM_FLAG_INIT = new RegExp(`^(?:${DEFINED}|${DOC_TRUTHY}|${CAN_USE_DOM})$`);
function pointerProbes(code: string, file: string): string {
  if (!code.includes('onpointerdown')) return code;
  const flags = new Set(Array.from(code.matchAll(ISO_FLAG), m => m.groups!.id));
  if (!flags.size) return code;
  const parsed = parseSync(file.replace(/\?.*$/, '').replace(/\.[cm]?js$/, '.jsx'), code);
  if (parsed.errors.length) return code;
  const candidates: BindingNode[] = [], globals: BindingNode[] = [];
  const names = new Set(['window', 'self', 'globalThis', 'document', 'Boolean']);
  const { resolve, assigns } = bindings(parsed.program as unknown as BindingNode, new Set([...flags, ...names]), n => {
    const e = n.argument as BindingNode, test = e?.right as BindingNode;
    if (n.type === 'ReturnStatement' && e?.type === 'LogicalExpression' && e.operator === '&&' && flags.has(name(e.left) ?? '')
      && test.type === 'BinaryExpression' && test.operator === 'in' && (test.left as Node).value === 'onpointerdown'
      && name(test.right) === 'window') candidates.push(e);
  }, id => { if (names.has(id.name as string)) globals.push(id); });
  for (const e of candidates.reverse()) {
    const flag = resolve(e.left as BindingNode), init = flag?.init;
    if (!init || !DOM_FLAG_INIT.test(code.slice(init.start, init.end)) || resolve((e.right as BindingNode).right as BindingNode)
      || assigns.some(id => resolve(id) === flag)
      || globals.some(id => init.start <= id.start && id.end <= init.end && resolve(id))) continue;
    code = code.slice(0, e.start) + '"PointerEvent" in window' + code.slice(e.end);
  }
  return code;
}

export function isoLayoutEffects(): RolldownPlugin {
  return {
    name: 'nn-iso-layout-effect',
    transform: {
      filter: { code: { include: /typeof\s+(?:(?:window|globalThis|self)\s*\.\s*)?document|(?:window|globalThis|self)\s*\??\.\s*document/ } },
      handler(code, id) {
        let out = pointerProbes(code, id).replace(VIEWPORT_CHAIN, 'true').replace(ISO_LAYOUT, (...m) => `true ? ${m.at(-1).eff} :`).replace(WINDOW_VALUE, (...m) => `true ? ${m.at(-1).win.replace(/^window/, '__nnDocument.defaultView')} :`)
          .replace(ISO_LAYOUT_NEG, (...m) => `false ? ${m.at(-1).other} : ${m.at(-1).eff}`);
        // the test kept in a name first (floating-ui: `var isClient = typeof document !== 'undefined'; … var index =
        // isClient ? useLayoutEffect : noop`): the same, where that name picks the effect
        for (const { groups: { id } } of out.matchAll(ISO_FLAG) as Iterable<RegExpMatchArray & { groups: { id: string } }>) {
          out = out.replace(new RegExp(`(?<![\\w$.])${id.replace(/\$/g, '\\$')}\\s*\\?\\s*(${EFFECT})\\s*:`, 'g'), (_m, effect) => `true ? ${effect} :`);
        }
        return out === code ? null : { code: out, map: null };
      },
    },
  };
}

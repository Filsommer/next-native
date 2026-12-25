// Context ids (both islands bundles, SPEC §12 "React context in web islands"): every `createContext(…)` call of a
// module, `React.createContext(…)` and `(0, x.createContext)(…)` included, becomes
// `(globalThis.__nnCtx || …)(createContext(…), "<file>:<n>")`: the file relative to the project and the call's
// ordinal in it. The native islands bundle and the web islands page compile the same file to the same id, so a
// context a native island provides can be given to the web page's copy of it (runtime/contexts.js). A call that runs
// more than once (a helper's `createContext`, Radix's createContextScope) has no single context: contexts.js marks
// its id ambiguous and it is not bridged. React's own packages and the runtime's modules are left alone.
import fs from 'node:fs';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';
import { bindings, type Node } from './bindings.ts';

const SKIP = /[\\/]node_modules[\\/](react|react-dom|react-reconciler|scheduler)[\\/]|(?:[\\/]next-native|[\\/]@next-native[\\/]core)[\\/](src|dist)[\\/]runtime[\\/]/;

const isCreateContext = (callee: Node | undefined, names: Set<string>): boolean => {
  if (!callee) return false;
  if (callee.type === 'Identifier') return names.has(callee.name as string);
  if (callee.type === 'MemberExpression' && !callee.computed) return (callee.property as Node).type === 'Identifier' && (callee.property as Node).name === 'createContext';
  if (callee.type === 'ParenthesizedExpression') return isCreateContext(callee.expression as Node, names);
  if (callee.type === 'SequenceExpression') { const e = callee.expressions as Node[]; return isCreateContext(e[e.length - 1], names); }
  return false;
};

/** The calls' spans in source order: `createContext`, a local name React's createContext is imported as (a minified
 *  library's `import { createContext as e } from "react"`), `X.createContext`. */
export function createContextCalls(code: string, lang: 'js' | 'jsx' | 'ts' | 'tsx'): [number, number][] {
  const calls: [number, number][] = [];
  const program = parseAst(code, { lang });
  const names = new Set(['createContext']);
  for (const node of program.body as unknown as Node[]) {
    if (node.type !== 'ImportDeclaration' || (node.source as { value?: unknown }).value !== 'react') continue;
    for (const sp of (node.specifiers ?? []) as Node[]) {
      const imported = sp.imported as Node | undefined;
      if (sp.type === 'ImportSpecifier' && imported && (imported.name ?? imported.value) === 'createContext') names.add((sp.local as Node).name as string);
    }
  }
  (function walk(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    const node = n as Node;
    if (node.type === 'CallExpression' && isCreateContext(node.callee as Node, names)) calls.push([node.start, node.end]);
    for (const k in node) if (k !== 'type' && k !== 'start' && k !== 'end') walk(node[k]);
  })(program.body);
  return calls.sort((a, b) => a[0] - b[0]);
}

/** `code` with each call wrapped; null when it has none. */
export function tagContexts(code: string, id: string, lang: 'js' | 'jsx' | 'ts' | 'tsx'): string | null {
  const calls = createContextCalls(code, lang);
  if (!calls.length) return null;
  let out = '', at = 0;
  calls.forEach(([start, end], i) => {
    // nested calls (a context created in another's default value) do not happen; keep the outer one only
    if (start < at) return;
    out += code.slice(at, start) + '(globalThis.__nnCtx||(c=>c))(' + code.slice(start, end) + ',' + JSON.stringify(`${id}:${i}`) + ')';
    at = end;
  });
  return out + code.slice(at);
}

// Store ids (dom-scan-matches-lite fix): a zustand store a project module makes (`create(…)`, `create<T>()(…)`,
// `createStore(…)` imported from "zustand" / "zustand/vanilla") is one store on the web, read and written by every
// component; natively each JS context (native islands, each web island page) evaluates the module and has its own copy.
// The call becomes `(globalThis.__nnStore || …)(create(…), "<file>:s<n>")` in both bundles, and runtime/stores.js keeps
// the copies' plain state in step (Edge: the native AuthProvider ended the session probe in its copy, the web island
// login page waited on its own for good). Packages' stores are left alone: theirs are per instance (a flow canvas's).
const ZUSTAND = new Set(['zustand', 'zustand/vanilla']);
const STORE_SKIP = /[\\/]node_modules[\\/]/;

/** Spans of the zustand store calls a module makes, in source order. */
export function storeCalls(code: string, lang: 'js' | 'jsx' | 'ts' | 'tsx'): [number, number][] {
  const program = parseAst(code, { lang });
  const imports = new Map<string, Node>();
  for (const node of program.body as unknown as Node[]) {
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type' || !ZUSTAND.has((node.source as { value?: string }).value ?? '')) continue;
    for (const sp of (node.specifiers ?? []) as Node[]) {
      if (sp.importKind === 'type') continue;
      const imported = sp.imported as Node | undefined;
      const name = sp.type === 'ImportDefaultSpecifier' ? 'create' : imported && (imported.name ?? imported.value);
      if (name === 'create' || name === 'createStore') imports.set((sp.local as Node).name as string, sp.local as Node);
    }
  }
  if (!imports.size) return [];
  const candidates: Node[] = [];
  const { resolve } = bindings(program as unknown as Node, new Set(imports.keys()), (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee as Node;
    if (callee.type === 'Identifier' && imports.has(callee.name as string)) candidates.push(node);
  });
  const calls: [number, number][] = [];
  for (const call of candidates.sort((a, b) => a.start - b.start)) {
    // The outermost store call owns its span. A shadowing function owns no span.
    if (call.start < (calls.at(-1)?.[1] ?? 0)) continue;
    const callee = call.callee as Node;
    if (resolve(callee)?.local === imports.get(callee.name as string)) calls.push([call.start, call.end]);
  }
  return calls;
}

/** `code` with each store call wrapped; null when it has none. */
export function tagStores(code: string, id: string, lang: 'js' | 'jsx' | 'ts' | 'tsx'): string | null {
  const calls = storeCalls(code, lang);
  if (!calls.length) return null;
  let out = '', at = 0;
  calls.forEach(([start, end], i) => {
    out += code.slice(at, start) + '(globalThis.__nnStore||(s=>s))(' + code.slice(start, end) + ',' + JSON.stringify(`${id}:s${i}`) + ')';
    at = end;
  });
  return out + code.slice(at);
}

// The web islands page: React's useContext and use(context) report each read to the page's runtime first
// (webview/island.js `__nnCtxRead`), which tells native the contexts its island needs.
const REACT_INDEX = /[\\/]node_modules[\\/]react[\\/]index\.js$/;
const READS = `
;(function (R) {
  var useContext = R.useContext, use = R.use, CONTEXT = Symbol.for("react.context");
  R.useContext = function (c) { var r = globalThis.__nnCtxRead; if (r) r(c); return useContext(c); };
  if (use) R.use = function (x) { var r = globalThis.__nnCtxRead; if (r && x && x.$$typeof === CONTEXT) r(x); return use(x); };
})(module.exports);
`;

/** `reads`: the web islands page (READS). */
export function contextIds(projectDir: string, reads = false): RolldownPlugin {
  let root = projectDir; // module ids are real paths (a symlinked temp dir, pnpm's store)
  try { root = fs.realpathSync(projectDir); } catch {}
  return {
    name: 'nn-context-ids',
    transform: {
      filter: { id: { include: /\.(tsx?|[cm]?jsx?)$/, exclude: /^\0/ }, code: { include: /createContext|cjs\/react\.|zustand/ } },
      handler(code, id) {
        if (reads && REACT_INDEX.test(id)) return { code: code + READS, map: null };
        if (SKIP.test(id)) return null;
        const lang = /\.tsx$/.test(id) ? 'tsx' : /\.[cm]?ts$/.test(id) ? 'ts' : 'jsx'; // (JSX in .js, as Next)
        const rel = path.relative(root, id).split(path.sep).join('/');
        let out: string | null = null;
        try {
          if (code.includes('createContext')) out = tagContexts(code, rel, lang);
        } catch {} // not parsable as this language here (an earlier transform's output): no ids, as before
        try {
          if (code.includes('zustand') && !STORE_SKIP.test(id)) out = tagStores(out ?? code, rel, lang) ?? out;
        } catch {}
        return out == null ? null : { code: out, map: null };
      },
    },
  };
}

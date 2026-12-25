// `next-native check`'s push hint: the layouts where `data-native-push="screen"` fits.
// A push between two pages under the same layout slides the page inside the layout by default (the layout stays still,
// Next's layout state trivially kept). `data-native-push="screen"` on an element of the layout (iOS, layout-push-variants)
// makes such a push a whole-screen UINavigationController push that draws the layout again on the new screen (one React
// tree: the layout is not rendered again, its state kept). That reads right when the layout's markup around {children}
// scrolls with the page (a large title, a back link, an intro) and holds nothing a user changes: suggested for a layout
//   * with in-flow markup of its own beside {children} (a layout drawing nothing pushes whole screens already:
//     NNSegmentTransition.showsOnly),
//   * with no sticky / fixed box in it, the components it renders, or an outer layout (a still bar is what the slide is
//     for); a TabBar is not one (the tabs' stacks keep it), nor a box hidden at phone width (`hidden`, `native:hidden`),
//   * with that markup above / below {children}, not beside it (a `flex` row, a grid of columns: a sidebar, where pushes
//     slide within the content column),
//   * with no client state of its own: no client component it renders (followed through the app's files) calling
//     useState / useReducer / useRef / useActionState / useOptimistic, no <input> / <textarea> / <select> / <video> /
//     <audio>, no web island. Such a layout is listed as kept: a whole-screen push shows the same instance on the new
//     screen (what was typed or playing appears on both screens, the one that leaves as a still picture),
//   * with at least two pages below it (or a dynamic segment): else no push stays under it,
//   * not opted in already (its own or an outer layout's `data-native-push`).
// From the source alone: a package's client component (a UI kit's input), a component that wraps {children} and draws
// markup of its own, and global CSS classes that make a box sticky are not seen; the dev inspector / agent tree judge
// the rendered screen instead (iOS Inspector/NNPushHint.swift).
import fs from 'node:fs';
import path from 'node:path';
import { parseSync } from 'rolldown/utils';
import { resolveAppImport } from './check-dropin.ts';
import { readPaths } from './tsconfig-paths.ts';
import { isUseWebSource } from './client-modules.ts';

export interface PushScreenHint {
  /** project-relative layout file, `/`-separated */
  file: string;
  /** the line of the element to mark (the outermost element around {children}) */
  line: number;
  /** that element, `<main>` */
  element: string;
  /** true: add `data-native-push="screen"`; false: kept as the in-layout slide (`reason` says why) */
  suggest: boolean;
  reason: string;
}

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string';
const posix = (p: string) => p.split(path.sep).join('/');
const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;
const LAYOUT = /^(?:src\/)?app\/(?:(.*)\/)?layout\.[jt]sx?$/;
const PAGE = /(?:^|\/)page\.[jt]sx?$/;
const STATE_HOOK = /\b(?:React\.)?(use(?:State|Reducer|Ref|ActionState|Optimistic|FormState))\s*(?:<[^>()]*>)?\s*\(/;
const STATEFUL_TAGS = new Set(['input', 'textarea', 'select', 'video', 'audio']);
const TAB_BAR = /^@next-native\/core\/tab-bar$|^next-native\/tab-bar$/;
const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*['"]use client['"]/;

function walk(n: Node, f: (n: Node, parents: Node[]) => boolean | void, parents: Node[] = []): void {
  if (f(n, parents) === false) return;
  parents.push(n);
  for (const k in n) {
    const v = n[k];
    if (Array.isArray(v)) { for (const c of v) if (isNode(c)) walk(c, f, parents); } else if (isNode(v)) walk(v, f, parents);
  }
  parents.pop();
}

const jsxName = (n: Node): string => {
  const name = (n.openingElement as Node | undefined)?.name as Node | undefined;
  if (!name) return '';
  if (name.type === 'JSXIdentifier') return name.name as string;
  if (name.type === 'JSXMemberExpression') return `${jsxName({ openingElement: { name: name.object } } as unknown as Node)}.${(name.property as Node).name as string}`;
  if (name.type === 'JSXNamespacedName') return `${(name.namespace as Node).name}:${(name.name as Node).name}`;
  return '';
};
const attrs = (n: Node) => (((n.openingElement as Node | undefined)?.attributes as Node[] | undefined) ?? [])
  .filter((a) => a.type === 'JSXAttribute') as Node[];
const attrName = (a: Node) => ((a.name as Node).type === 'JSXIdentifier' ? (a.name as Node).name as string : '');
const isChildren = (e: unknown) => isNode(e) && ((e.type === 'Identifier' && e.name === 'children')
  || (e.type === 'MemberExpression' && isNode(e.property) && e.property.name === 'children'));

/** Every string a className / class expression can hold (`cn("a", x && "b")`, template quasis). */
function classStrings(v: unknown): string[] {
  const out: string[] = [];
  if (!isNode(v)) return out;
  walk(v, (n) => {
    if (n.type === 'Literal' && typeof n.value === 'string') out.push(n.value);
    if (n.type === 'TemplateElement') out.push(String((n.value as { cooked?: string; raw?: string }).cooked ?? (n.value as { raw: string }).raw));
    if (n.type === 'JSXText') out.push(String(n.value));
  });
  return out;
}

/** A box iOS does not show at phone width: `hidden` (a breakpoint may bring it back on a big screen), `native:hidden`. */
const hiddenClass = (strings: string[]) => strings.join(' ').split(/\s+/).some((t) => /^!?(?:(?:native|ios):)?hidden$/.test(t));
const classOf = (n: Node) => { const a = attrs(n).find((x) => attrName(x) === 'className' || attrName(x) === 'class'); const v = a?.value as Node | null | undefined; return classStrings(v?.type === 'JSXExpressionContainer' ? v.expression : v); };
// elements that draw nothing in the page
const NOT_DRAWN = new Set(['head', 'script', 'style', 'link', 'meta', 'title', 'noscript', 'template']);

/** A box that lays its children side by side: `flex` / `inline-flex` without `flex-col`, a grid with columns. */
function rowClass(strings: string[]): boolean {
  const t = strings.join(' ').split(/\s+/).map((x) => x.replace(/^!/, ''));
  const flex = t.some((x) => /^(?:inline-)?flex$/.test(x)) && !t.some((x) => /^flex-col(?:-reverse)?$/.test(x));
  return flex || t.some((x) => /(?:^|:)grid-cols-(?:[2-9]|1\d|\[)/.test(x));
}

/** `sticky` / `fixed` as iOS draws it (an `android:` / `web:` variant is not iOS'), unless the box is hidden at phone width. */
function stickyClass(strings: string[]): string | null {
  const tokens = strings.join(' ').split(/\s+/).filter(Boolean);
  if (hiddenClass(strings)) return null;
  for (const t of tokens) {
    const parts = t.replace(/^!/, '').split(':');
    const last = parts.pop()!.replace(/^!/, '');
    if ((last === 'sticky' || last === 'fixed') && !parts.some((p) => p === 'android' || p === 'web')) return t;
  }
  return null;
}

interface Parsed {
  code: string;
  ast: Node | null;
  /** local name → the import (`name`: the imported name, `default`, `*`) */
  imports: Map<string, { spec: string; name: string }>;
  css: string[];
  client: boolean;
  /** top-level declarations by local name; exports by exported name (a local name, or the declaration itself) */
  decls: Map<string, Node>;
  exports: Map<string, string | Node>;
  /** `export { X } from './x'` / `export { default as X } from`: exported name → the source and its name there */
  reexports: Map<string, { spec: string; name: string }>;
  /** `export * from './x'` */
  stars: string[];
}
/** A component: its file and declaration (null: the whole file, when it is not found). */
type Unit = { file: string; node: Node | null };
type Found = { sticky?: string; state?: string };

/** The hint for each layout of the app that has pages to push between (see the file's comment). */
export function pushScreenHints(dir: string, sources: Map<string, string>, web: Set<string>): PushScreenHint[] {
  const rel = (f: string) => posix(path.relative(dir, f));
  const paths = readPaths(path.join(dir, 'tsconfig.json')) ?? readPaths(path.join(dir, 'jsconfig.json'));
  const cache = new Map<string, Parsed>();
  const parse = (file: string): Parsed => {
    let p = cache.get(file);
    if (p) return p;
    const code = sources.get(file) ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
    const r = /\.[cm]?[jt]sx?$/.test(file) ? parseSync(path.basename(file).replace(/\.[cm]?js$/, '.jsx'), code) : null;
    const ast = r && !r.errors.length ? r.program as unknown as Node : null;
    const imports = new Map<string, { spec: string; name: string }>(), css: string[] = [];
    const decls = new Map<string, Node>(), exports = new Map<string, string | Node>();
    const reexports = new Map<string, { spec: string; name: string }>(), stars: string[] = [];
    const nameOf = (n: Node) => String(n.name ?? n.value);
    const declare = (d: Node) => {
      if (d.type === 'VariableDeclaration') for (const v of d.declarations as Node[]) { if ((v.id as Node).type === 'Identifier') decls.set((v.id as Node).name as string, v); }
      else if (isNode(d.id) && (d.id as Node).type === 'Identifier') decls.set((d.id as Node).name as string, d);
    };
    for (const st of (ast?.body as Node[] | undefined) ?? []) {
      if (st.type === 'ImportDeclaration' && st.importKind !== 'type') {
        const spec = String((st.source as Node).value);
        if (/\.(?:css|scss|sass)$/.test(spec)) css.push(spec);
        for (const sp of st.specifiers as Node[]) {
          imports.set((sp.local as Node).name as string, { spec, name: sp.type === 'ImportDefaultSpecifier' ? 'default'
            : sp.type === 'ImportNamespaceSpecifier' ? '*' : String((sp.imported as Node).name ?? (sp.imported as Node).value) });
        }
        continue;
      }
      if (st.type === 'ExportAllDeclaration' && st.exportKind !== 'type') {
        const spec = String((st.source as Node).value);
        if (isNode(st.exported)) reexports.set(nameOf(st.exported as Node), { spec, name: '*' }); else stars.push(spec);
        continue;
      }
      if (st.type === 'ExportNamedDeclaration' && isNode(st.source) && st.exportKind !== 'type') {
        for (const sp of st.specifiers as Node[]) reexports.set(nameOf(sp.exported as Node), { spec: String((st.source as Node).value), name: nameOf(sp.local as Node) });
        continue;
      }
      const d = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration as Node | null : st;
      if (isNode(d)) declare(d);
      if (st.type === 'ExportDefaultDeclaration') {
        const x = st.declaration as Node;
        exports.set('default', x.type === 'Identifier' ? x.name as string : isNode(x.id) ? (x.id as Node).name as string : x);
      } else if (st.type === 'ExportNamedDeclaration' && !st.source) {
        for (const sp of st.specifiers as Node[]) exports.set(String((sp.exported as Node).name ?? (sp.exported as Node).value), String((sp.local as Node).name ?? (sp.local as Node).value));
        const x = st.declaration as Node | null;
        if (x?.type === 'VariableDeclaration') for (const v of x.declarations as Node[]) { if ((v.id as Node).type === 'Identifier') exports.set((v.id as Node).name as string, (v.id as Node).name as string); }
        else if (isNode(x?.id)) exports.set((x!.id as Node).name as string, (x!.id as Node).name as string);
      }
    }
    p = { code, ast, imports, css, client: USE_CLIENT.test(code), decls, exports, reexports, stars };
    cache.set(file, p);
    return p;
  };
  // .native variants are what native imports (islands.ts nativeVariants)
  const native = (f: string) => { const v = f.replace(/\.([cm]?[jt]sx?)$/, '.native.$1'); return fs.existsSync(v) ? v : f; };
  /** the declaration of an export of a file (`memo(Frame)`, `forwardRef(Frame)`: the call, Frame is reached through it),
   *  through a barrel's `export { X } from`, `export *` and `import { X } …; export { X }` */
  const exported = (file: string, name: string, hops = 0): Unit => {
    const p = parse(file);
    const e = p.exports.get(name);
    const follow = (spec: string, there: string): Unit | null => {
      const t = hops < 8 ? resolveAppImport(dir, file, spec, paths) : null;
      return t && /\.[cm]?[jt]sx?$/.test(t) ? exported(native(t), there, hops + 1) : null;
    };
    const imp = typeof e === 'string' && !p.decls.has(e) ? p.imports.get(e) : undefined;
    const re = e === undefined ? p.reexports.get(name) : imp;
    if (re && re.name !== '*') { const u = follow(re.spec, re.name); if (u) return u; }
    if (e === undefined && !re) for (const spec of p.stars) { const u = follow(spec, name); if (u?.node) return u; }
    return { file, node: (typeof e === 'string' ? p.decls.get(e) : e) ?? null };
  };
  /** the component a JSX element of `file` renders: an app unit, 'tabbar', or null (a package's, or not found) */
  const unitOf = (file: string, el: Node): Unit | 'tabbar' | null => {
    const [local, member] = jsxName(el).split('.');
    const p = parse(file);
    const imp = p.imports.get(local);
    if (!imp) { const d = p.decls.get(local); return d ? { file, node: d } : null; }
    if (TAB_BAR.test(imp.spec)) return 'tabbar';
    const target = resolveAppImport(dir, file, imp.spec, paths);
    if (!target || !/\.[cm]?[jt]sx?$/.test(target)) return null;
    const t = native(target);
    return imp.name === '*' ? exported(t, member ?? 'default') : exported(t, imp.name);
  };
  const nodeOf = (u: Unit) => u.node ?? parse(u.file).ast;
  /** `const Shell = memo(Frame)` / `forwardRef(Frame)`: Frame's declaration too */
  const wrapped = (u: Unit): Unit[] => {
    const init = u.node?.type === 'VariableDeclarator' ? u.node.init as Node | null : null;
    if (init?.type !== 'CallExpression') return [];
    return (init.arguments as Node[]).flatMap((a) => { const d = a.type === 'Identifier' ? parse(u.file).decls.get(a.name as string) : undefined; return d ? [{ file: u.file, node: d }] : []; });
  };
  /** whether a JSX node beside {children} draws something natively (a hidden box, a <head>, a tab bar, a slot prop, a
   *  component of the app that renders null or only hidden boxes do not) */
  const draws = (file: string, n: Node, seen: Set<string>): boolean => {
    if (n.type === 'JSXText') return !!String(n.value).trim();
    if (n.type === 'JSXExpressionContainer') {
      const e = n.expression as Node;
      return e.type !== 'JSXEmptyExpression' && !(e.type === 'Identifier' && propNames(file).has(e.name as string)) && !(e.type === 'Literal' && (e.value === null || e.value === ''));
    }
    if (n.type === 'JSXFragment') return ((n.children as Node[]) ?? []).some((c) => draws(file, c, seen));
    if (n.type !== 'JSXElement') return true;
    const name = jsxName(n);
    if (/^[a-z]/.test(name)) return !NOT_DRAWN.has(name) && !hiddenClass(classOf(n));
    const u = unitOf(file, n);
    if (u === 'tabbar') return false; // the tabs' stacks keep the bar (UIKit's, or yours below the stack)
    const node = u && nodeOf(u);
    if (!u || !node) return true; // a package's component: assume it draws
    const key = `${u.file}#${node.start}`;
    if (seen.has(key)) return false;
    seen.add(key);
    // the outermost JSX of the component: what it can return
    const roots: Node[] = [];
    for (const w of [node, ...wrapped(u).map((x) => x.node!)]) walk(w, (x) => { if (x.type === 'JSXElement' || x.type === 'JSXFragment') { roots.push(x); return false; } });
    return roots.some((r) => draws(u.file, r, seen));
  };
  const props = new Map<string, Set<string>>();
  /** the names the file's functions take from their props (`{ children, modal }`): slots, not markup of their own */
  const propNames = (file: string) => {
    let out = props.get(file);
    if (out) return out;
    out = new Set<string>();
    const p = parse(file);
    if (p.ast) walk(p.ast, (n) => {
      if (!/Function/.test(n.type)) return;
      for (const prm of (n.params as Node[] | undefined) ?? []) if (prm.type === 'ObjectPattern') for (const pr of prm.properties as Node[]) if (isNode(pr.value) && (pr.value as Node).type === 'Identifier') out!.add((pr.value as Node).name as string);
    });
    props.set(file, out);
    return out;
  };
  /** what a component and the app components it renders hold: a sticky / fixed box, client state (with where) */
  // `inClient`: rendered inside a "use client" component, so a client module even without the directive of its own
  const scan = (u: Unit, found: Found, seen: Set<string>, state: boolean, inClient = false): void => {
    const p = parse(u.file);
    const node = nodeOf(u);
    if (!node) return;
    const client = inClient || p.client;
    const key = `${u.file}#${node.start}${client ? 'c' : ''}`;
    if (seen.has(key) || seen.size > 60) return;
    seen.add(key);
    const at = (n: Node | number) => `${rel(u.file)}:${lineAt(p.code, typeof n === 'number' ? n : n.start)}`;
    if (web.has(u.file) || isUseWebSource(p.code)) { if (state) found.state ??= `a web island (${rel(u.file)})`; return; }
    if (state && client) {
      const code = p.code.slice(node.start, node.end);
      const m = STATE_HOOK.exec(code);
      if (m) found.state ??= `${m[1]} (${at(node.start + m.index)})`;
      // the app's own hooks it calls (`useDraft()` from lib/): theirs count as its own
      for (const h of code.matchAll(/\b(use[A-Z]\w*)\s*\(/g)) {
        const imp = p.imports.get(h[1]);
        const r = imp && resolveAppImport(dir, u.file, imp.spec, paths);
        // through a barrel: the file that declares it
        const t = r && (imp.name !== '*' && /\.[cm]?[jt]sx?$/.test(r) ? exported(r, imp.name).file : r);
        const tm = t && STATE_HOOK.exec(parse(t).code);
        if (tm) found.state ??= `${tm[1]} in ${h[1]} (${rel(t!)}:${lineAt(parse(t!).code, tm.index)})`;
      }
    }
    if (!found.sticky) for (const spec of p.css) {
      const f = spec.startsWith('.') ? path.resolve(path.dirname(u.file), spec) : null;
      const css = f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
      const m = /position\s*:\s*(sticky|fixed)/.exec(css);
      if (m) found.sticky = `position: ${m[1]} (${rel(f!)}:${lineAt(css, m.index)})`;
    }
    walk(node, (n) => {
      if (n.type !== 'JSXElement') return;
      const name = jsxName(n);
      if (/^[a-z]/.test(name)) {
        if (state && STATEFUL_TAGS.has(name)) found.state ??= `<${name}> (${at(n)})`;
        if (!found.sticky) {
          for (const a of attrs(n)) {
            const k = attrName(a);
            const v = a.value as Node | null;
            const expr = v?.type === 'JSXExpressionContainer' ? v.expression : v;
            const cls = (k === 'className' || k === 'class') ? stickyClass(classStrings(expr)) : null;
            if (cls) found.sticky = `<${name} className="… ${cls} …"> (${at(n)})`;
            if (k === 'style' && isNode(expr) && expr.type === 'ObjectExpression') {
              for (const prop of expr.properties as Node[]) {
                const key = isNode(prop.key) ? (prop.key as Node).name ?? (prop.key as Node).value : null;
                const val = isNode(prop.value) ? (prop.value as Node).value : null;
                if (key === 'position' && (val === 'sticky' || val === 'fixed')) found.sticky = `<${name} style={{ position: "${val}" }}> (${at(n)})`;
              }
            }
          }
        }
        return;
      }
      const c = unitOf(u.file, n);
      if (c === 'tabbar') return false; // the tabs' stacks keep the bar
      if (c) scan(c, found, seen, state, client);
    });
    for (const w of wrapped(u)) scan(w, found, seen, state, client);
  };

  const files = [...sources.keys()].map((f) => ({ f, r: rel(f) }));
  const layouts = files.flatMap(({ f, r }) => { const m = LAYOUT.exec(r); return m ? [{ file: f, rel: r, dir: path.posix.dirname(r) }] : []; });
  const byDir = new Map(layouts.map((l) => [l.dir, l]));
  const hints: PushScreenHint[] = [];
  for (const l of layouts) {
    // pages a push can go between under it (a dynamic segment: as many as its params); parallel slots' pages aside
    const pages = files.filter(({ r }) => PAGE.test(r) && r.startsWith(l.dir + '/') && !/\/@[^/]+\//.test(r.slice(l.dir.length)));
    if (pages.length < 2 && !pages.some(({ r }) => /\/\[/.test(r.slice(l.dir.length)))) continue;
    const p = parse(l.file);
    if (!p.ast) continue;
    // already chosen: its own data-native-push (either value), or an outer layout's "screen" (it covers the pushes below)
    const outer: typeof layouts = [];
    for (let d = l.dir; d.includes('/');) { d = path.posix.dirname(d); const o = byDir.get(d); if (o) outer.push(o); }
    if (/\bdata-(?:native|nn)-push\b/.test(p.code) || outer.some((o) => /\bdata-(?:native|nn)-push\s*=\s*["'{`]*screen/.test(parse(o.file).code))) continue;
    // the elements around {children}, outermost first
    let around: Node[] | null = null;
    walk(p.ast, (n, parents) => {
      if (around) return false;
      if ((n.type === 'JSXExpressionContainer' && isChildren(n.expression))
        || (n.type === 'JSXElement' && attrs(n).some((a) => attrName(a) === 'children' && isNode(a.value) && isChildren((a.value as Node).expression)))) {
        around = [...parents.filter((x) => x.type === 'JSXElement' || x.type === 'JSXFragment'), ...(n.type === 'JSXElement' ? [n] : [])];
        if (n.type === 'JSXExpressionContainer') around.push(n);
        return false;
      }
    });
    const chain: Node[] = around ?? [];
    if (chain.length < 2) continue;
    // its own markup beside {children}: what each element on the way holds besides the next one
    const beside: string[] = [];
    const row: Node[] = [];
    for (let i = 0; i < chain.length - 1; i++) {
      for (const c of (chain[i].children as Node[] | undefined) ?? []) {
        if (c === chain[i + 1] || !draws(l.file, c, new Set())) continue;
        if (chain[i].type === 'JSXElement' && rowClass(classOf(chain[i])) && !row.includes(chain[i])) row.push(chain[i]);
        beside.push(c.type === 'JSXElement' ? (/^[a-z]/.test(jsxName(c)) ? `<${jsxName(c)}>` : jsxName(c)) : c.type === 'JSXText' ? 'text' : 'an expression');
      }
    }
    if (!beside.length) continue;
    // markup beside {children} in a row (a sidebar, a rail: `flex` without `flex-col`, a grid of columns): pushes slide
    // within the content column there (iOS ipad-split-column-slide), not a whole-screen look
    if (row.length) continue;
    const host = chain.find((n) => n.type === 'JSXElement' && /^[a-z]/.test(jsxName(n)) && jsxName(n) !== 'html');
    const element = host ? `<${jsxName(host)}>` : 'an element around {children}';
    const line = lineAt(p.code, (host ?? chain[0]).start);
    const own: Found = {};
    scan(exported(l.file, 'default'), own, new Set(), true);
    const outerBar = (): string | undefined => { for (const o of outer) { const f: Found = {}; scan(exported(o.file, 'default'), f, new Set(), false); if (f.sticky) return f.sticky; } };
    if (own.sticky || outerBar()) continue; // not in flow: the slide keeps the bar still
    const state = own.state;
    const names = [...new Set(beside)].slice(0, 4).join(', ');
    hints.push(state
      ? { file: l.rel, line, element, suggest: false,
        reason: `kept as the in-layout slide: it holds client state, ${state}; a whole-screen push would draw that same instance on the new screen too (what was typed or playing shows on both screens, the one leaving as a still picture during the swipe)` }
      : { file: l.rel, line, element, suggest: true,
        reason: `its markup around {children} (${names}) scrolls with the page, no sticky / fixed bar, no client state of its own` });
  }
  return hints.sort((a, b) => Number(b.suggest) - Number(a.suggest) || a.file.localeCompare(b.file));
}

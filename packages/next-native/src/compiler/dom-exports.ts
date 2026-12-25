// Which exports of a module need a DOM (SPEC §12): the DOM scan (dom.ts) finds DOM uses per module and follows the
// module graph, so a module is a web island as a whole: shadcn's tooltip.tsx, whose TooltipContent is positioned by
// @floating-ui/dom, made the TooltipProvider beside it one too, and a root layout's provider became a web island around
// every page (which drops the server-rendered page it wraps). This follows what each export uses instead: the top-level
// statements its declaration references, through imports (namespace members `TooltipPrimitive.Provider` by name) into
// the modules that define them, until a statement with a DOM use. Radix's TooltipProvider reaches React and context
// helpers only; TooltipContent reaches the popper. A module's exports that reach no DOM stay native.
//
// What runs when a module is evaluated counts for all its exports: statements other than declarations (and
// `X.displayName = …`-style assignments, which belong to X), side-effect imports, and every statement of a CommonJS
// module. A dynamic `import("x")` or `require("x")` in a statement references all of module x (next/dynamic's and
// React.lazy's loaders: the lazily loaded editor is what the export renders); one whose specifier is not a string the
// build cannot have bundled either, as the module-level scan. An import this cannot follow (a specifier the build did not resolve, a binding the module does not export) is
// "unknown", which callers treat as a DOM use: the analysis only ever removes web islands the module-level scan found.
import { parseSync } from 'rolldown/utils';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
const ident = (n: unknown) => (isNode(n) && (n.type === 'Identifier' || n.type === 'JSXIdentifier') ? (n.name as string) : null);
const exportName = (n: unknown) => (isNode(n) ? ((n.name ?? n.value) as string) : '');

/** `dyn`: specifiers of the statement's `import("x")` / `require("x")` */
interface Statement { refs: Set<string>; dyn: string[] }
/** A module's top-level structure. `opaque`: CommonJS or unparsable, followed as a whole. */
export interface ModuleSummary {
  opaque: boolean;
  /** a CommonJS module's export names (`cjsExports`; its re-exported modules are `stars`); absent: not known */
  cjs?: string[];
  /** local binding → [specifier, imported name ("*": the namespace), the import statement] */
  imports: Map<string, [string, string, number]>;
  /** exported name → a local binding, or [specifier, name] re-exported */
  exports: Map<string, string | [string, string]>;
  stars: string[];
  stmts: Statement[];
  /** local binding → the statements that declare it or assign to it (`X.displayName = …`) */
  decls: Map<string, number[]>;
  /** statements evaluated with the module (and side-effect imports' specifiers) */
  effects: number[];
  evals: string[];
}

const DEFAULT_LOCAL = '\0default';
// (`exports.X = …`: no `\b` after the `=`, which a space follows; `exports["X"] = …` and `Object.defineProperty(exports,
// "X", …)` without an `__esModule` flag: such modules read as ES modules without exports)
const CJS = /\bmodule\.exports\b|\bexports(\.[\w$]+|\[[^\]]+\])\s*=(?!=)|\b__esModule\b|\bObject\.defineProperty\(\s*exports\b/;

/** Binding names of a declaration pattern (`const { a, b: [c] } = …`). */
function patternNames(p: unknown, out: string[] = []): string[] {
  if (!isNode(p)) return out;
  if (p.type === 'Identifier') out.push(p.name as string);
  else if (p.type === 'ObjectPattern') for (const q of p.properties as Node[]) patternNames(q.type === 'RestElement' ? q.argument : q.value, out);
  else if (p.type === 'ArrayPattern') for (const q of p.elements as Node[]) patternNames(q, out);
  else if (p.type === 'RestElement') patternNames(p.argument, out);
  else if (p.type === 'AssignmentPattern') patternNames(p.left, out);
  return out;
}

/** A string literal's value (or a template literal's without expressions). */
const literal = (n: unknown) => !isNode(n) ? null : n.type === 'Literal' && typeof n.value === 'string' ? n.value
  : n.type === 'TemplateLiteral' && !(n.expressions as Node[]).length ? ((n.quasis as Node[])[0].value as { cooked: string }).cooked : null;

/** The identifiers a statement references; members of namespace imports as `ns.member`; `import("x")`/`require("x")`
 *  specifiers in `dyn`. Types are skipped. */
function references(n: Node, namespaces: Set<string>, out: Set<string>, dyn: string[]) {
  const visit = (node: Node, parent: Node | null, key: string) => {
    const spec = node.type === 'ImportExpression' ? literal(node.source)
      : node.type === 'CallExpression' && ident(node.callee) === 'require' && (node.arguments as Node[]).length === 1 ? literal((node.arguments as Node[])[0]) : null;
    if (spec !== null && !dyn.includes(spec)) dyn.push(spec);
    if (node.type.startsWith('TS')) {
      // types are erased; only the expression of `x as T`, `x!`, `x satisfies T`, an enum's members run
      if (isNode(node.expression)) visit(node.expression, node, 'expression');
      if (node.type === 'TSEnumDeclaration' || node.type === 'TSEnumBody') for (const m of (node.members ?? (node.body as Node | undefined)?.members ?? []) as Node[]) visit(m, node, 'members');
      if (node.type === 'TSEnumMember' && isNode(node.initializer)) visit(node.initializer, node, 'initializer');
      return;
    }
    if ((node.type === 'MemberExpression' || node.type === 'JSXMemberExpression') && !node.computed) {
      const ns = ident(node.object);
      if (ns && namespaces.has(ns)) { out.add(`${ns}.${exportName(node.property)}`); return; }
    }
    if (node.type === 'Identifier' || node.type === 'JSXIdentifier') {
      const property = (parent?.type === 'MemberExpression' || parent?.type === 'JSXMemberExpression') && key === 'property' && !parent.computed;
      const objectKey = /^(Property|MethodDefinition|PropertyDefinition)$/.test(parent?.type ?? '') && key === 'key' && !parent!.computed;
      const attribute = parent?.type === 'JSXAttribute' && key === 'name';
      if (!property && !objectKey && !attribute) out.add(node.name as string);
      return;
    }
    for (const k in node) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = node[k];
      if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c, node, k); } else if (isNode(v)) visit(v, node, k);
    }
  };
  visit(n, null, '');
}

/**
 * A CommonJS module's export names, as Node's cjs-module-lexer finds them, and the modules it re-exports as a whole:
 * `exports.X = …` (`exports.a = exports.b = void 0`), `Object.defineProperty(exports, "X", …)` (Babel, tsc),
 * `module.exports = { X, …require("y") }` (esbuild's `0 && (module.exports = { X })` too), `module.exports =
 * require("y")`, `__exportStar(require("y"), exports)` (tsc) and Babel's `Object.keys(_y).forEach(…)` over `var _y =
 * require("y")`. Null when it finds none (a UMD or webpack bundle: `module.exports = factory()`).
 */
function cjsExports(body: Node[]): { names: string[]; stars: string[] } | null {
  const names = new Set<string>(), stars: string[] = [], required = new Map<string, string>();
  const unparen = (n: unknown): unknown => (isNode(n) && n.type === 'ParenthesizedExpression' ? unparen(n.expression) : n);
  const args = (n: unknown) => (isNode(n) && n.type === 'CallExpression' ? n.arguments as Node[] : null);
  // `require("y")`, or Babel's `_interopRequireWildcard(require("y"))`
  const req = (n: unknown): string | null => {
    const a = args(n = unparen(n));
    if (!a || a.length < 1) return null;
    const callee = ident((n as Node).callee);
    return callee === 'require' && a.length === 1 ? literal(a[0]) : callee && /^_*interopRequire/.test(callee) ? req(a[0]) : null;
  };
  const isExports = (n: unknown): boolean => ident(n = unparen(n)) === 'exports'
    || (isNode(n) && n.type === 'MemberExpression' && !n.computed && ident(n.object) === 'module' && exportName(n.property) === 'exports');
  const visit = (e: unknown) => {
    e = unparen(e);
    if (!isNode(e)) return;
    if (e.type === 'SequenceExpression') for (const x of e.expressions as Node[]) visit(x);
    else if (e.type === 'LogicalExpression') { visit(e.left); visit(e.right); } // esbuild's `0 && (module.exports = { … })`
    else if (e.type === 'AssignmentExpression' && isNode(e.left) && e.left.type === 'MemberExpression') {
      const l = e.left, r = unparen(e.right);
      if (isExports(l.object)) { const k = l.computed ? literal(l.property) : exportName(l.property); if (k) names.add(k); }
      else if (isExports(l) && isNode(r) && r.type === 'ObjectExpression') {
        for (const p of r.properties as Node[]) {
          if (p.type === 'SpreadElement') { const y = req(p.argument); if (y) stars.push(y); }
          else if (!p.computed) names.add(exportName(p.key));
        }
      } else if (isExports(l)) { const y = req(r); if (y) stars.push(y); }
      visit(r);
    } else if (e.type === 'CallExpression' && isNode(e.callee)) {
      const a = e.arguments as Node[], c = e.callee;
      const fn = c.type === 'MemberExpression' ? exportName(c.property) : ident(c);
      if (c.type === 'MemberExpression' && ident(c.object) === 'Object' && fn === 'defineProperty' && isExports(a[0])) {
        const k = literal(a[1]);
        if (k) names.add(k);
      } else if (fn && /^_*export(Star)?$/.test(fn) && req(a[0])) stars.push(req(a[0])!);
      else if (fn === 'forEach' && c.type === 'MemberExpression' && isNode(c.object)) { // Object.keys(_y).forEach(…)
        const o = c.object, k = args(o);
        const y = k && isNode(o.callee) && o.callee.type === 'MemberExpression' && ident(o.callee.object) === 'Object' && exportName(o.callee.property) === 'keys'
          ? required.get(ident(k[0]) ?? '') : undefined;
        if (y) stars.push(y);
      }
    }
  };
  const statement = (n: Node) => {
    if (n.type === 'ExpressionStatement') visit(n.expression);
    else if (n.type === 'VariableDeclaration') for (const d of n.declarations as Node[]) { const y = req(d.init), v = ident(d.id); if (y && v) required.set(v, y); }
    // `if (process.env.NODE_ENV === "production") module.exports = require("./x.production.js"); else …`
    else if (n.type === 'IfStatement') { for (const b of [n.consequent, n.alternate]) if (isNode(b)) statement(b); }
    else if (n.type === 'BlockStatement') for (const b of n.body as Node[]) statement(b);
  };
  for (const n of body) statement(n);
  names.delete('__esModule');
  return names.size || stars.length ? { names: [...names], stars: [...new Set(stars)] } : null;
}

/** The top-level structure of a module's code (as the islands build transformed it). */
export function summarize(code: string, file: string): ModuleSummary {
  const s: ModuleSummary = { opaque: false, imports: new Map(), exports: new Map(), stars: [], stmts: [], decls: new Map(), effects: [], evals: [] };
  const parsed = parseSync(file.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  const body = parsed.program.body as unknown as Node[];
  if (parsed.errors.length) return { ...s, opaque: true };
  const esm = body.some((n) => /^(Import|Export)/.test(n.type));
  if (!esm && CJS.test(code)) {
    s.opaque = true;
    const cjs = cjsExports(body);
    if (cjs) { s.cjs = cjs.names; s.stars.push(...cjs.stars); }
  }
  const namespaces = new Set<string>();
  for (const n of body) {
    if (n.type !== 'ImportDeclaration') continue;
    for (const sp of n.specifiers as Node[]) if (sp.type === 'ImportNamespaceSpecifier') namespaces.add(ident(sp.local)!);
  }
  const declare = (name: string, i: number) => { const at = s.decls.get(name); if (at) at.push(i); else s.decls.set(name, [i]); };
  body.forEach((n, i) => {
    const refs = new Set<string>();
    const dyn: string[] = [];
    s.stmts.push({ refs, dyn });
    const source = (n.source as { value?: string } | null | undefined)?.value;
    if (n.type === 'ImportDeclaration') {
      if (n.importKind === 'type') return;
      const specifiers = (n.specifiers as Node[]).filter((sp) => sp.importKind !== 'type');
      if (!(n.specifiers as Node[]).length) s.evals.push(source!);
      for (const sp of specifiers) {
        s.imports.set(ident(sp.local)!, [source!, sp.type === 'ImportNamespaceSpecifier' ? '*' : sp.type === 'ImportDefaultSpecifier' ? 'default' : exportName(sp.imported), i]);
      }
      return;
    }
    if (n.type === 'ExportAllDeclaration') {
      if (n.exportKind === 'type') return;
      if (n.exported) s.exports.set(exportName(n.exported), [source!, '*']);
      else s.stars.push(source!);
      return;
    }
    let decl: Node | null = n;
    if (n.type === 'ExportNamedDeclaration') {
      if (n.exportKind === 'type') return;
      for (const sp of n.specifiers as Node[]) {
        if (sp.exportKind === 'type') continue;
        s.exports.set(exportName(sp.exported), source ? [source, exportName(sp.local)] : exportName(sp.local));
      }
      decl = (n.declaration as Node | null) ?? null;
      if (!decl) return;
    } else if (n.type === 'ExportDefaultDeclaration') {
      decl = n.declaration as Node;
      const name = /Function|Class/.test(decl.type) && ident(decl.id) ? ident(decl.id)! : decl.type === 'Identifier' ? decl.name as string : DEFAULT_LOCAL;
      s.exports.set('default', name);
      if (decl.type === 'Identifier') return;
      if (name === DEFAULT_LOCAL) { declare(DEFAULT_LOCAL, i); references(decl, namespaces, refs, dyn); return; }
    }
    if (decl.type.startsWith('TS') && decl.type !== 'TSEnumDeclaration') return; // types, interfaces, `declare`
    const names = decl.type === 'VariableDeclaration' ? (decl.declarations as Node[]).flatMap((d) => patternNames(d.id))
      : ident(decl.id) ? [ident(decl.id)!] : [];
    if (n.type === 'ExportNamedDeclaration') for (const name of names) s.exports.set(name, name);
    references(decl, namespaces, refs, dyn);
    if (names.length) { for (const name of names) declare(name, i); return; }
    if (decl.type === 'ExpressionStatement' && decl.directive) return; // "use client"
    // `X.displayName = …`, `X.y.z = …`, `Object.assign(X, …)`, `Object.defineProperty(X, …)`: part of X
    const e = decl.type === 'ExpressionStatement' ? decl.expression as Node : null;
    let target: string | null = null;
    if (e?.type === 'AssignmentExpression' && isNode(e.left) && e.left.type === 'MemberExpression') {
      let o: unknown = e.left;
      while (isNode(o) && o.type === 'MemberExpression') o = o.object;
      target = ident(o);
    } else if (e?.type === 'CallExpression' && isNode(e.callee) && e.callee.type === 'MemberExpression' && ident(e.callee.object) === 'Object'
      && /^(assign|defineProperty|defineProperties)$/.test(ident(e.callee.property) ?? '')) {
      target = ident((e.arguments as Node[])[0]);
    }
    if (target && !s.imports.has(target)) declare(target, i);
    else s.effects.push(i);
  });
  return s;
}

/**
 * Module `id`'s export names with its `export *`s expanded, as ES modules do (a star brings no `default`; its own
 * names win; a CommonJS module's are `cjsExports`'), or null when a star leads to a module whose names are not known:
 * CommonJS that `cjsExports` cannot list, unparsable, not summarized (the empty summary given for modules known to need
 * no DOM) or not resolved; `partial`: the names of the stars that are known. `summary` / `resolve` as `exportReach`'s.
 */
export function expandedExports(id: string, summary: (id: string) => ModuleSummary | null, resolve: (id: string, spec: string) => string | null,
  partial = false, seen = new Set<string>([id])): string[] | null {
  const s = summary(id);
  if (!s || !s.stmts.length || (s.opaque && !s.cjs)) return null;
  const names = new Set(s.cjs ?? s.exports.keys());
  for (const spec of s.stars) {
    const t = resolve(id, spec);
    if (!t && partial) continue;
    if (!t) return null;
    if (seen.has(t)) continue; // a cycle, or a module two stars reach
    seen.add(t);
    const more = expandedExports(t, summary, resolve, partial, seen);
    if (!more && partial) continue;
    if (!more) return null;
    for (const n of more) if (n !== 'default') names.add(n);
  }
  return [...names];
}

/** A path to a DOM use: module ids from the export's module to the one with the use; `unknown`: it could not be followed. */
export type Reach = { chain: string[]; unknown?: string; /** the statement with the use (not for opaque modules) */ stmt?: number } | null;

/**
 * `reach(id, name)`: the first DOM use export `name` of module `id` reaches, or null. `summary(id)` is the module's
 * structure (`summarize`; null: not in the build; an empty one for modules known to need no DOM), `resolve(id,
 * specifier)` the module the build resolved an import to, `deps(id)` every module it imports (CommonJS: its `require`s), `domAt(id, i)` whether
 * statement i of the module has a DOM use (every statement of `opaque` modules is asked with i = -1).
 * `any`: the caller only asks whether the result is null; a search then stops at an item an earlier search reached a
 * result from (its chain is not the shortest one, nor its use the first).
 * `absorb(id, name)`: an export where a search stops (`name` null: a module's evaluation, but the searched one's), as at
 * a module with no DOM use: an app component that is its own web island where it is rendered (dom.ts domFindings), so
 * what references it needs no DOM for it. All of such a module (`import("x")`) is its evaluation and its exports, each
 * as asked. `own`: the evaluation is reached from one of the module's own exports (an export where the search did not
 * stop: a value read or called, which natively is only there when the evaluation is); not from an export of such a
 * module's `import()` namespace (`n` items: which one is read is not known, mostly the component a lazy loader renders).
 */
export function exportReach(summary: (id: string) => ModuleSummary | null, resolve: (id: string, spec: string) => string | null,
  deps: (id: string) => string[], domAt: (id: string, i: number) => boolean, any = false, absorb?: (id: string, name: string | null, own?: boolean) => boolean) {
  const memo = new Map<string, Reach>();
  // items a finished search explored without reaching a DOM use (nor anything unknown): every item reachable from them
  // was explored too, so no later search finds one through them (Edge: 20 s of a dev build walking the same graph again
  // for each export)
  const dead = new Set<string>();
  // (`any`) items a search's result was reached from: any search reaching one has a result too (an item's reach does not
  // depend on how it was reached). Edge: 20 s of a dev build, the same graph walked again for each boundary's export
  const alive = new Set<string>();
  const stars = new Map<string, string[] | null>();
  const starNames = (id: string) => (stars.has(id) ? stars.get(id)! : stars.set(id, expandedExports(id, summary, resolve)).get(id)!);
  return (id: string, name: string): Reach => {
    const key = id + '\n' + name;
    if (memo.has(key)) return memo.get(key)!;
    // breadth first over items: `e` an export, `s` a statement, `m` a module's evaluation, `a` all of a module, `n` an
    // export of an absorbed module's namespace (as `e`)
    const parent = new Map<string, string | null>();
    const queue: string[] = [];
    let last: string | null = null; // the item the result was found at
    const push = (item: string, from: string | null) => {
      if (parent.has(item) || dead.has(item)) return;
      if (absorb && from !== null && item[0] !== 's' && item[0] !== 'a') {
        const nl = item.lastIndexOf('\n'), at = item.slice(2, nl);
        if (item[0] !== 'm' ? absorb(at, item.slice(nl + 1)) : at !== id && absorb(at, null, from.startsWith(`e:${at}\n`))) return;
      }
      parent.set(item, from);
      if (alive.has(item)) result ??= found(item);
      else queue.push(item);
    };
    const chainTo = (item: string | null) => {
      const ids: string[] = [];
      for (let at = item; at !== null; at = parent.get(at) ?? null) {
        const m = at.slice(2, at.lastIndexOf('\n'));
        if (ids[0] !== m) ids.unshift(m);
      }
      return ids;
    };
    const found = (item: string, unknown?: string): Reach => ((last = item), { chain: chainTo(item), ...(unknown ? { unknown } : {}) });
    let result: Reach = null;
    push(`e:${id}\n${name}`, null);
    for (let q = 0; q < queue.length && !result; q++) {
      const item = queue[q];
      const kind = item[0];
      const nl = item.lastIndexOf('\n');
      const at = item.slice(2, nl);
      const arg = item.slice(nl + 1);
      const s = summary(at);
      if (!s) { result = found(item, `${at} is not in the build`); break; }
      const target = (spec: string) => resolve(at, spec);
      const follow = (spec: string, imported: string) => {
        const t = target(spec);
        if (!t) { result = found(item, `${spec} (from ${at}) was not resolved`); return; }
        push(imported === '*' ? `a:${t}\n` : `e:${t}\n${imported}`, item);
      };
      const local = (ref: string) => {
        const dot = ref.indexOf('.');
        const imp = s.imports.get(dot > 0 ? ref.slice(0, dot) : ref);
        if (imp) {
          push(`s:${at}\n${imp[2]}`, item); // the import itself (`import { createPortal } from "react-dom"`)
          follow(imp[0], dot > 0 && imp[1] === '*' ? ref.slice(dot + 1) : imp[1]);
        } else for (const i of s.decls.get(ref) ?? []) push(`s:${at}\n${i}`, item);
      };
      if (!s.stmts.length) continue; // empty, or a module known to need no DOM (the runtime, React)
      if (s.opaque && kind !== 'a') { push(`a:${at}\n`, item); continue; }
      if (kind === 'e' || kind === 'n') {
        push(`m:${at}\n`, item);
        const e = s.exports.get(arg);
        if (typeof e === 'string') local(e);
        else if (e) follow(e[0], e[1]);
        else if (s.stars.length) {
          // the star that brings the name (`export * from "./a"; export * from "./b"`); one whose names are not known (a
          // module known to need no DOM, at any depth: expandedExports) is followed as before
          const from = s.stars.filter((star) => {
            const t = target(star);
            const names = t ? starNames(t) : null;
            return !names || names.includes(arg);
          });
          if (!from.length) result = found(item, `${at} has no export ${arg}`);
          for (const star of from) follow(star, arg);
        }
        else result = found(item, `${at} has no export ${arg}`);
      } else if (kind === 's') {
        if (domAt(at, +arg)) { result = { ...found(item)!, stmt: +arg }; break; }
        for (const ref of s.stmts[+arg].refs) local(ref);
        for (const spec of s.stmts[+arg].dyn) follow(spec, '*');
      } else if (kind === 'm') {
        for (const i of s.effects) push(`s:${at}\n${i}`, item);
        for (const spec of s.evals) { const t = target(spec); if (t) push(`m:${t}\n`, item); }
      } else {
        if (s.opaque) {
          if (domAt(at, -1)) { result = found(item); break; }
          for (const t of deps(at)) push(`a:${t}\n`, item);
          continue;
        }
        if (absorb?.(at, null)) {
          push(`m:${at}\n`, item);
          for (const name of [...s.exports.keys(), ...starNames(at) ?? []]) push(`n:${at}\n${name}`, item);
          if (!starNames(at)) for (const star of s.stars) follow(star, '*');
          continue;
        }
        s.stmts.forEach((_, i) => push(`s:${at}\n${i}`, item));
        for (const e of s.exports.values()) if (typeof e !== 'string') follow(e[0], e[1]);
        for (const star of s.stars) follow(star, '*');
      }
    }
    if (result === null) for (const item of parent.keys()) dead.add(item);
    else if (any) for (let at = last as string | null; at !== null; at = parent.get(at) ?? null) alive.add(at); // (set in found)
    memo.set(key, result);
    return result;
  };
}

// Effects of components that render no element of their own (vela-trial-gaps): a root layout's analytics provider
// (Clarity's snippet, PostHog's) returns its children and touches the DOM only in an effect. As a web island it took
// the whole app with it (its server children inside one WebView); natively it renders its children and its effect runs
// against what islands have, skipped where it throws (runtime/effect-guard.js). So the DOM uses and the references of
// such effects do not make the component's export reach a DOM use (domFindings' render reach); a component that renders
// an element (a chart drawing its <canvas> in an effect) keeps them.
const EFFECT_HOOK = /^use(?:Layout|Insertion)?Effect$/;
const ELEMENT_CALL = /^_?(?:jsxs?|jsxDEV|createElement)$/;
const FUNCTION = /^(?:Arrow)?Function(?:Expression|Declaration)$/;
function walk(n: unknown, f: (n: Node) => boolean | void) {
  if (!isNode(n) || f(n) === false) return;
  for (const k in n) {
    if (k === 'type' || k === 'start' || k === 'end') continue;
    const v = n[k];
    if (Array.isArray(v)) { for (const c of v) walk(c, f); } else walk(v, f);
  }
}
/** `useEffect`, `React.useEffect`, `(0, react.useEffect)` → "useEffect" */
const calleeName = (c: unknown): string | null => !isNode(c) ? null : c.type === 'Identifier' ? c.name as string
  : c.type === 'MemberExpression' && !c.computed ? exportName(c.property)
  : c.type === 'SequenceExpression' ? calleeName((c.expressions as Node[]).at(-1)) : c.type === 'ParenthesizedExpression' ? calleeName(c.expression) : null;
/** The component function of a top-level declaration: `function Name`, `const Name = (…) =>`, `memo(…)` / `forwardRef(…)`. */
function componentFns(stmt: Node): Node[] {
  const d = /^Export(Named|Default)Declaration$/.test(stmt.type) ? stmt.declaration as Node | null : stmt;
  if (!isNode(d)) return [];
  const fn = (n: unknown): Node | null => !isNode(n) ? null : FUNCTION.test(n.type) ? n
    : n.type === 'CallExpression' ? fn((n.arguments as Node[])[0]) : /^(Parenthesized|TSAs|TSSatisfies)Expression$/.test(n.type) ? fn(n.expression) : null;
  const capital = (id: unknown) => /^[A-Z]/.test(ident(id) ?? '');
  if (d.type === 'FunctionDeclaration') return capital(d.id) || (stmt.type === 'ExportDefaultDeclaration' && !d.id) ? [d] : [];
  if (d.type === 'VariableDeclaration') return (d.declarations as Node[]).flatMap((v) => (capital(v.id) && fn(v.init) ? [fn(v.init)!] : []));
  return [];
}
/** An element of the component's own: `<div`, `jsx("div", …)`, `createElement("svg")` (a component, `<Ctx.Provider`, is none);
 *  or a `ref` handed to what it renders (`<Card ref>`, `<Tag ref>` with `as: Tag = "div"`, a local `<Canvas ref>`): the
 *  element is a wrapper's or a variable tag's, and an effect draws into it (vela-trial-gaps skeptic). */
function rendersElement(fn: Node): boolean {
  let found = false;
  walk(fn, (n) => {
    if (found) return false;
    // (not in its effects: `document.createElement("script")` there is the snippet's, not a rendered element)
    if (n.type === 'CallExpression' && EFFECT_HOOK.test(calleeName(n.callee) ?? '')) return false;
    if (n.type === 'JSXOpeningElement') {
      const t = n.name as Node;
      if (t.type !== 'JSXMemberExpression' && !/^[A-Z]/.test(t.type === 'JSXIdentifier' ? t.name as string : 'x')) found = true;
      else if ((n.attributes as Node[]).some((a) => a.type === 'JSXAttribute' && (a.name as Node).name === 'ref')) found = true;
    } else if (n.type === 'CallExpression' && ELEMENT_CALL.test(calleeName(n.callee) ?? '')) {
      const [type, props] = n.arguments as Node[];
      if (literal(type) !== null || (isNode(props) && props.type === 'ObjectExpression'
        && (props.properties as Node[]).some((p) => p.type === 'Property' && (ident(p.key) ?? literal(p.key)) === 'ref'))) found = true;
    }
  });
  return found;
}

/** Source ranges of the effect callbacks of a module's top-level components that render no element of their own: the
 *  function given to useEffect / useLayoutEffect / useInsertionEffect, or bound to the name given (React Compiler's
 *  `t0 = () => {…}; useEffect(t0, t1)`), in the component or at the module's top level (React Compiler hoists an effect
 *  that captures nothing: `useEffect(_temp, t0)` … `function _temp() {…}`; Edge's scroll-reveal component became a web
 *  island that never saw the page: edge-island-ref-props-fix), the latter only when nothing else in the module names it. */
export function hostlessEffects(code: string, file: string): [number, number][] {
  if (!/use(?:Layout|Insertion)?Effect/.test(code)) return [];
  const parsed = parseSync(file.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  if (parsed.errors.length) return [];
  const out: [number, number][] = [];
  const hoisted = new Map<string, number>(); // a name an effect hook took that its component does not bind → how often
  for (const stmt of parsed.program.body as unknown as Node[]) {
    for (const fn of componentFns(stmt)) {
      if (rendersElement(fn)) continue;
      const names = new Map<string, number>();
      walk(fn, (n) => {
        if (n.type !== 'CallExpression' || !EFFECT_HOOK.test(calleeName(n.callee) ?? '')) return;
        const a = (n.arguments as Node[])[0];
        if (isNode(a) && FUNCTION.test(a.type)) { out.push([a.start, a.end]); return false; }
        if (ident(a)) names.set(ident(a)!, (names.get(ident(a)!) ?? 0) + 1);
      });
      const bound = new Set<string>();
      if (names.size) walk(fn, (n) => {
        const [id, v] = n.type === 'AssignmentExpression' ? [n.left, n.right] : n.type === 'VariableDeclarator' ? [n.id, n.init] : [null, null];
        if (ident(id) && names.has(ident(id)!)) bound.add(ident(id)!);
        if (ident(id) && names.has(ident(id)!) && isNode(v) && FUNCTION.test(v.type)) { out.push([v.start, v.end]); return false; }
      });
      for (const [name, k] of names) if (!bound.has(name)) hoisted.set(name, (hoisted.get(name) ?? 0) + k);
    }
  }
  if (hoisted.size) {
    // the module's other references of the name (its declaration's own name is one, the effect hooks' arguments the rest)
    const refs = new Map<string, number>();
    walk(parsed.program, (n) => { if (n.type === 'Identifier' && hoisted.has(n.name as string)) refs.set(n.name as string, (refs.get(n.name as string) ?? 0) + 1); });
    for (const stmt of parsed.program.body as unknown as Node[]) {
      const decl = stmt.type === 'ExportNamedDeclaration' && isNode(stmt.declaration) ? stmt.declaration as Node : stmt;
      const found: [string, Node][] = decl.type === 'FunctionDeclaration' && ident(decl.id) ? [[ident(decl.id)!, decl]]
        : decl.type === 'VariableDeclaration' ? (decl.declarations as Node[]).filter((d) => ident(d.id) && isNode(d.init) && FUNCTION.test((d.init as Node).type)).map((d) => [ident(d.id)!, d.init as Node])
        : [];
      for (const [name, f] of found) if (hoisted.has(name) && refs.get(name) === hoisted.get(name)! + 1) out.push([f.start, f.end]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]).filter((r, i, all) => i === 0 || r[0] >= all[i - 1][1]);
}

/** `code` with each range an empty function: what renders, for summarize / scanModule. */
export const withoutRanges = (code: string, ranges: [number, number][]) =>
  ranges.reduceRight((c, [s, e]) => c.slice(0, s) + '()=>{}' + c.slice(e), code);

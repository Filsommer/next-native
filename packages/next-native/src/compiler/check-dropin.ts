// `next-native check` findings for what a cold drop-in of a real app hit and check did not predict (Vela's mais-vela,
//):
//   whole page   a web island a layout (or template) wraps around {children}: every page under it renders in that
//                one WebView (check listed the island like any other; the user saw "the whole app in a web view")
//   @types/react the app's own copy differs from the one a React package it imports resolves (a hoisted workspace
//                root's after the codemod bumped only the app's): `next build`'s type check fails at that package's
//                components (Vela: 5 × TS2322 at Radix Slot)
// The Next / React version floor is cli/link.ts versionFindings (the CLI's install advice).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseSync } from 'rolldown/utils';
import type { CheckFinding } from './check.ts';
import { nativeVariant } from './client-modules.ts';
import { mapPaths, readPaths } from './tsconfig-paths.ts';
import { isPackageName } from './package-name.ts';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string';
const posix = (p: string) => p.split(path.sep).join('/');
const lineAt = (text: string, index: number) => text.slice(0, index).split('\n').length;
const EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mjs'];
const WRAPPING = /(?:^|\/)app\/(?:.*\/)?(?:layout|template)\.[jt]sx?$/;

type Wrappers = {
  imports: Map<string, { spec: string; name: string }>; paths: Node[][];
  /** top-level declarations by local name; exports by exported name: a local name, or the declaration / expression */
  decls: Map<string, Node>; exports: Map<string, string | Node>;
};

/** The JSX elements around `{children}` (or a `children={children}` prop) in a module, outermost first, per `{children}`. */
function wrappersOfChildren(file: string, code: string): Wrappers {
  const imports = new Map<string, { spec: string; name: string }>();
  const paths: Node[][] = [];
  const decls = new Map<string, Node>(), exports = new Map<string, string | Node>();
  const parsed = parseSync(file.replace(/\.[cm]?js$/, '.jsx'), code);
  if (parsed.errors.length) return { imports, paths, decls, exports };
  const declare = (d: Node) => {
    if (d.type === 'VariableDeclaration') for (const v of d.declarations as Node[]) { if ((v.id as Node).type === 'Identifier') decls.set((v.id as Node).name as string, v); }
    else if (isNode(d.id) && d.id.type === 'Identifier') decls.set(d.id.name as string, d);
  };
  for (const st of (parsed.program as unknown as Node).body as Node[]) {
    const d = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration as Node | null : st;
    if (isNode(d)) declare(d);
    if (st.type === 'ExportDefaultDeclaration') {
      const d = st.declaration as Node;
      exports.set('default', d.type === 'Identifier' ? d.name as string : isNode(d.id) ? (d.id as Node).name as string : d);
    } else if (st.type === 'ExportNamedDeclaration' && !st.source) {
      for (const sp of st.specifiers as Node[]) exports.set(String((sp.exported as Node).name ?? (sp.exported as Node).value), String((sp.local as Node).name ?? (sp.local as Node).value));
      const d = st.declaration as Node | null;
      if (d?.type === 'VariableDeclaration') for (const v of d.declarations as Node[]) { if ((v.id as Node).type === 'Identifier') exports.set((v.id as Node).name as string, (v.id as Node).name as string); }
      else if (isNode(d?.id)) exports.set((d!.id as Node).name as string, (d!.id as Node).name as string);
    }
  }
  const isChildren = (e: unknown) => isNode(e) && ((e.type === 'Identifier' && e.name === 'children')
    || (e.type === 'MemberExpression' && isNode(e.property) && e.property.name === 'children'));
  const stack: Node[] = [];
  const walk = (n: Node) => {
    if (n.type === 'ImportDeclaration' && !(n.importKind === 'type')) {
      for (const sp of n.specifiers as Node[]) {
        const local = (sp.local as Node).name as string;
        const name = sp.type === 'ImportDefaultSpecifier' ? 'default' : sp.type === 'ImportNamespaceSpecifier' ? '*'
          : String((sp.imported as Node).name ?? (sp.imported as Node).value);
        imports.set(local, { spec: String((n.source as Node).value), name });
      }
    }
    const element = n.type === 'JSXElement';
    if (element) {
      stack.push(n);
      const attrs = ((n.openingElement as Node).attributes as Node[]) ?? [];
      if (attrs.some((a) => a.type === 'JSXAttribute' && (a.name as Node).name === 'children' && isNode(a.value) && isChildren((a.value as Node).expression))) paths.push([...stack]);
    }
    if (n.type === 'JSXExpressionContainer' && isChildren(n.expression) && stack.length) paths.push([...stack]);
    for (const k in n) {
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (isNode(c)) walk(c); } else if (isNode(v)) walk(v);
    }
    if (element) stack.pop();
  };
  walk(parsed.program as unknown as Node);
  return { imports, paths, decls, exports };
}

/**
 * The {children} paths of one component of a module: those in its own declaration (`export const Shell = { Frame }`:
 * Frame's for `<Shell.Frame>`; `memo(Frame)`: Frame's), not another export's of the same file (a parts.tsx's Frame
 * beside a MobileNav that wraps its children in a drawer). Null when the component is not found (all the file's paths).
 */
function componentPaths(w: Wrappers, name: string, member?: string, own = false): Node[][] | null {
  const local = (n: unknown) => (isNode(n) && n.type === 'Identifier' ? w.decls.get(n.name as string) : undefined);
  const e = own ? name : w.exports.get(name);
  let decl = typeof e === 'string' ? w.decls.get(e) : e;
  if (decl && member) {
    const init = decl.type === 'VariableDeclarator' ? decl.init as Node | null : null;
    const prop = init?.type === 'ObjectExpression' ? (init.properties as Node[]).find((p) => p.type === 'Property' && (((p.key as Node).name ?? (p.key as Node).value) === member)) : undefined;
    decl = prop ? local(prop.value) ?? prop.value as Node : undefined;
  }
  if (!decl) return null;
  const ranges = [decl];
  // memo(Frame) / forwardRef(Frame): the component it wraps
  const call = decl.type === 'VariableDeclarator' ? decl.init as Node | null : decl;
  if (call?.type === 'CallExpression') for (const a of call.arguments as Node[]) { const d = local(a); if (d) ranges.push(d); }
  return w.paths.filter((p) => ranges.some((r) => p[0].start >= r.start && p[0].start < r.end));
}

/** `<Foo>` / `<Foo.Provider>` / `<NS.Foo>`: the local binding and the name it reaches through a namespace import. */
function elementName(n: Node): { local: string; member?: string; label: string } | null {
  const name = (n.openingElement as Node).name as Node;
  if (name.type === 'JSXIdentifier') return /^[A-Z]/.test(name.name as string) ? { local: name.name as string, label: name.name as string } : null;
  if (name.type === 'JSXMemberExpression' && (name.object as Node).type === 'JSXIdentifier') {
    const local = (name.object as Node).name as string, member = (name.property as Node).name as string;
    return { local, member, label: `${local}.${member}` };
  }
  return null;
}

/** An import of an app module to its file (relative, or through tsconfig `paths`), else null (a package). */
export function resolveAppImport(dir: string, from: string, spec: string, paths: ReturnType<typeof readPaths>): string | null {
  // a bare specifier: `paths` first, then the `baseUrl` folder (`components/cart/x` with `"baseUrl": "."`, as TypeScript
  // and Next resolve it: racketshop-trial's layout provider was missed)
  const mapped = spec.startsWith('.') || !paths ? [] : mapPaths(spec, paths);
  const candidates = spec.startsWith('.') ? [path.resolve(path.dirname(from), spec)]
    : [...mapped, ...(!mapped.length && paths?.baseUrl ? [path.resolve(paths.baseUrl, spec)] : [])];
  for (const c of candidates) {
    for (const f of [c, ...EXTS.map((e) => c + e), ...EXTS.map((e) => path.join(c, 'index' + e))]) {
      if (fs.existsSync(f) && fs.statSync(f).isFile()) return fs.realpathSync(f);
    }
  }
  return null;
}

/**
 * Layouts and templates that wrap {children} in a web island: one finding per such wrapper, at its element.
 * `web`: the app's web islands (file → the exports that are, null: all of them). An app component that passes {children}
 * on to a web island counts too (followed through the component's own JSX in app files, their .native variants where
 * they have one). A package's client module that needs a DOM is never a web island in place (dom.ts gives package
 * boundaries no exports: islands.ts `fallback`): it renders natively and re-mounts as one where its DOM code throws at
 * run time, which its own finding says; around {children} that may be every page, and this does not name it.
 */
export function wholePageFindings(dir: string, sources: Map<string, string>, web: Map<string, string[] | null>): CheckFinding[] {
  const findings: CheckFinding[] = [];
  const paths = readPaths(path.join(dir, 'tsconfig.json')) ?? readPaths(path.join(dir, 'jsconfig.json'));
  const rel = (f: string) => posix(path.relative(dir, f));
  const parsed = new Map<string, ReturnType<typeof wrappersOfChildren>>();
  const wrappers = (file: string) => {
    let w = parsed.get(file);
    if (!w) { const code = sources.get(file) ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''); w = wrappersOfChildren(file, code); parsed.set(file, w); }
    return w;
  };
  // the chain from an element of `file` to a web island: [labels…, the island's file]
  const reach = (file: string, el: Node, seen: Set<string>): string[] | null => {
    const name = elementName(el);
    if (!name) return null;
    const w = wrappers(file);
    const imp = w.imports.get(name.local);
    // what a component passes {children} on to: the elements around them in its own declaration
    const inner = (target: string, of: Node[][]) => {
      for (const p of of) {
        for (const el of p) {
          const r = reach(target, el, seen);
          if (r) return [`<${name.label}>`, ...r];
        }
      }
      return null;
    };
    if (!imp) {
      // a component of the same file (a layout's own wrapper, a parts file's inner frame)
      const key = `${file}#${name.local}`;
      if (!w.decls.has(name.local) || seen.has(key)) return null;
      seen.add(key);
      return inner(file, componentPaths(w, name.local, name.member, true) ?? []);
    }
    const exported = imp.name === '*' ? name.member ?? 'default' : imp.name;
    const resolved = resolveAppImport(dir, file, imp.spec, paths);
    // natively an import of a file with a .native variant loads the variant (islands.ts nativeVariants)
    const target = resolved && (nativeVariant(resolved) ?? resolved);
    // (a package's client module that needs a DOM is no web island in place: it re-mounts as one where it throws at run
    // time, which its own finding says; islands.ts fallback)
    if (!target) return null;
    if (web.has(target)) {
      const exports = web.get(target);
      return !exports || exports.includes(exported) ? [`<${name.label}>`, rel(target)] : null;
    }
    // a native app component that passes {children} on: what it wraps them in
    const key = `${target}#${exported}${imp.name === '*' ? '' : name.member ? '.' + name.member : ''}`;
    if (seen.has(key) || seen.size > 12 || !/\.[cm]?[jt]sx?$/.test(target)) return null;
    seen.add(key);
    const tw = wrappers(target);
    return inner(target, componentPaths(tw, exported, imp.name === '*' ? undefined : name.member) ?? tw.paths);
  };
  for (const [file, code] of sources) {
    if (!WRAPPING.test(posix(path.relative(dir, file)))) continue;
    // each web island around a {children} of the layout (each needs its fix; the outermost decides what the page is in)
    const hits = new Map<Node, string[]>();
    for (const p of wrappers(file).paths) {
      for (const el of p) {
        if (hits.has(el)) continue;
        const chain = reach(file, el, new Set());
        if (chain) hits.set(el, chain);
      }
    }
    for (const [el, chain] of [...hits].sort((x, y) => x[0].start - y[0].start)) {
      const island = chain[chain.length - 1];
      const under = posix(path.dirname(rel(file)));
      const variant = `${island.replace(/\.[cm]?[jt]sx?$/, '')}.native${path.extname(island)}`;
      findings.push({
        file: rel(file), line: lineAt(code, el.start), area: 'dom', status: 'partial',
        what: `${chain.slice(0, -1).join(' → ')} around {children} is a web island (${island})`,
        consequence: `every page under ${under}/ renders inside that web island: one WebView for the whole screen (it scrolls and feels like a web page; Inspect shows one nn-web as tall as the page), native views only outside it`,
        fix: `${variant} beside it that renders {children} without the DOM part (only the native app uses it), or move the DOM part into a leaf beside {children} (guide: existing-app.md#the-whole-app-in-a-web-view)`,
        source: 'web islands around {children} (compiler/check-dropin.ts; SPEC §12: a web island\'s server children render inside it)',
      });
    }
  }
  return findings;
}

/**
 * The app's `@types/react` against the one each React package it depends on resolves (its own copy, or a workspace
 * root's hoisted one): two versions make `next build`'s type check reject that package's components in the app's JSX
 * (TS2322 "… is not assignable to type 'HTMLAttributes<HTMLElement>'" at Radix's Slot in Vela, app 19.3.0 against
 * the root's 19.2.7). Only the app's direct dependencies: a nested copy deeper down (use-sidecar's) is that package's
 * own business, as `skipLibCheck` leaves it.
 */
export function typesFindings(dir: string): CheckFinding[] {
  const file = path.join(dir, 'package.json');
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try { pkg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  const version = (from: string) => {
    try {
      const f = createRequire(from).resolve('@types/react/package.json');
      return { file: fs.realpathSync(f), version: (JSON.parse(fs.readFileSync(f, 'utf8')) as { version: string }).version };
    } catch { return null; }
  };
  const app = version(file);
  if (!app) return [];
  const others = new Map<string, string[]>(); // version → the packages that resolve it
  const req = createRequire(file);
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (name.startsWith('@types/') || name === 'react' || name === 'react-dom' || isPackageName(name)) continue;
    let manifest: string;
    try { manifest = fs.realpathSync(req.resolve(`${name}/package.json`)); } catch { continue; }
    let deps: Record<string, unknown>;
    try { const p = JSON.parse(fs.readFileSync(manifest, 'utf8')); deps = { ...p.dependencies, ...p.peerDependencies }; } catch { continue; }
    if (!('react' in deps) && !('@types/react' in deps)) continue;
    const theirs = version(manifest);
    if (!theirs || theirs.version === app.version) continue;
    others.set(theirs.version, [...others.get(theirs.version) ?? [], name]);
  }
  if (!others.size) return [];
  const text = fs.readFileSync(file, 'utf8');
  const at = text.search(/"@types\/react"\s*:/);
  const list = [...others].map(([v, names]) => `${v} for ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` (+${names.length - 3})` : ''}`).join('; ');
  return [{
    file: 'package.json', line: at < 0 ? 1 : lineAt(text, at), area: 'project', status: 'partial',
    what: `@types/react ${app.version} for the app, ${list}`,
    consequence: 'two copies of React\'s types: `next build`\'s type check (next-native\'s release builds run it) can reject those packages\' components in the app\'s JSX (TS2322 "… is not assignable to type …"); the web and native renders are the same',
    fix: 'one @types/react (and @types/react-dom) for the workspace: pin it at the workspace root (package.json pnpm.overrides / overrides / resolutions; pnpm ≥ 11: pnpm-workspace.yaml overrides), not in the app\'s package.json, then install at the root (guide: existing-app.md#upgrade-to-next-16)',
    source: 'the app\'s dependencies\' @types/react resolution (compiler/check-dropin.ts)',
  }];
}

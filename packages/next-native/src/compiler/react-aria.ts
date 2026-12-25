// react-aria-components in the islands bundle (SPEC §10.1): its components are React Aria's DOM hooks (usePress's
// document listeners, FocusScope, useOverlayPosition's measurements, the collection builder's createPortal into a hidden
// DOM, ariaHideOutside's MutationObserver), so the islands get next-native's shims (src/runtime/shims/react-aria: the same
// components and contexts over the native overlays, menus and sliders; react-stately for their state) and the web build
// keeps the real package. The app's imports of `react-aria-components` (or its per-component entries,
// `react-aria-components/Button`) resolve to the shim when every value name the module takes from it is one the shim
// exports; a module that uses another (a ColorPicker, a Tree, drag and drop) keeps the real package: the DOM scan makes it
// a web island, as before, instead of a shim handing it an undefined component. Packages built on React Aria keep it (their
// DOM code of their own stays theirs to scan), but HeroUI v3 (RAC_CLIENTS: built on its public per-component entries).
// The shim's imports of react-stately / react-aria (its DOM-free modules: I18nProvider, useFilter, useDateFormatter) and
// @internationalized/date resolve from the app's react-aria-components, which depends on them.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RolldownPlugin } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';

const SHIMS = fileURLToPath(new URL('../runtime/shims/react-aria/', import.meta.url));
const INDEX = path.join(SHIMS, 'index.js');
const NODE_MODULES = `${path.sep}node_modules${path.sep}`;
const RAC = /^react-aria-components(?:\/([A-Za-z]+))?$/;
const SHIM_DEPS = /^(?:react-stately|react-aria|@internationalized\/date)(?:\/|$)/;

/** What the shim exports: its index's `export { … } from` lists, `export function` / `export const`. */
let shimNames: Set<string> | null = null;
export function reactAriaShimExports(): Set<string> {
  if (shimNames) return shimNames;
  const names = new Set<string>();
  for (const node of parseAst(fs.readFileSync(INDEX, 'utf8')).body as unknown as Node[]) {
    if (node.type !== 'ExportNamedDeclaration') continue;
    const d = node.declaration as Node | null;
    if (d?.type === 'FunctionDeclaration') names.add((d.id as Node).name as string);
    if (d?.type === 'VariableDeclaration') for (const v of d.declarations as Node[]) names.add((v.id as Node).name as string);
    for (const sp of (node.specifiers ?? []) as Node[]) names.add(name(sp.exported)!);
  }
  return (shimNames = names);
}

type Node = { type: string; [k: string]: unknown };
const name = (n: unknown) => { const x = n as Node | undefined; return x && (x.type === 'Identifier' || x.type === 'JSXIdentifier') ? x.name as string : x?.type === 'Literal' ? String(x.value) : null; };

// TypeScript nodes that hold only types (erased): names inside them are not value uses. Other TS nodes (enums,
// namespaces, `x as T`, `f<T>`, parameter properties) hold values and are walked.
const TYPE_ONLY = new Set(['TSTypeAnnotation', 'TSTypeParameterInstantiation', 'TSTypeParameterDeclaration', 'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration', 'TSDeclareFunction', 'TSTypeReference', 'TSTypeQuery', 'TSIndexSignature', 'TSClassImplements']);
const typeOnly = (n: Node) => TYPE_ONLY.has(n.type) || n.declare === true;
const TYPE_KEYS = new Set(['type', 'typeAnnotation', 'returnType', 'typeArguments', 'typeParameters']);

/** The names a module's code uses as values (identifiers and JSX names outside imports and types). */
function valueNames(program: { body: unknown }): Set<string> {
  const seen = new Set<string>();
  (function walk(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    const node = n as Node;
    if (node.type === 'ImportDeclaration' || typeOnly(node)) return;
    if (node.type === 'Identifier' || node.type === 'JSXIdentifier') seen.add(node.name as string);
    for (const k in node) if (!TYPE_KEYS.has(k)) walk(node[k]);
  })(program.body);
  return seen;
}

/**
 * The value names a module takes from each react-aria-components (or `from`) specifier: named imports used as values and
 * re-exports, a namespace's static members (`RAC.Button`, `<RAC.Button>`); `*` when it re-exports the whole package
 * (`export *`) or uses a namespace dynamically. Types do not count: `type` imports, and named imports the module only
 * uses as types (`import { Button, ButtonProps }` without the `type` keyword: `ButtonProps` in annotations only).
 */
export function reactAriaUses(code: string, lang: 'js' | 'jsx' | 'ts' | 'tsx', from: RegExp = RAC): Map<string, Set<string>> {
  const uses = new Map<string, Set<string>>();
  const namespaces = new Map<string, Set<string>>();
  const program = parseAst(code, { lang });
  let values: Set<string> | null = null;
  const usedAsValue = (local: string) => (values ??= valueNames(program as unknown as { body: unknown })).has(local);
  for (const node of program.body as unknown as Node[]) {
    const source = (node.source as { value?: unknown } | undefined)?.value;
    if (typeof source !== 'string' || !from.test(source) || node.importKind === 'type' || node.exportKind === 'type') continue;
    const set = uses.get(source) ?? new Set<string>();
    uses.set(source, set);
    if (node.type === 'ExportAllDeclaration') { set.add('*'); continue; }
    for (const s of (node.specifiers ?? []) as Node[]) {
      if (s.importKind === 'type' || s.exportKind === 'type') continue;
      if (s.type === 'ImportSpecifier') { if (usedAsValue(name(s.local)!)) set.add(name(s.imported)!); }
      else if (s.type === 'ExportSpecifier') set.add(name(s.local)!);
      else if (s.type === 'ImportNamespaceSpecifier') namespaces.set(name(s.local)!, set);
      else if (s.type === 'ImportDefaultSpecifier') set.add('default');
    }
  }
  if (!namespaces.size) return uses;
  (function walk(n: unknown, parent: Node | null): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const c of n) walk(c, parent); return; }
    const node = n as Node; // (or a part without a type: a TemplateElement's `value`, a literal's `regex`)
    if (typeOnly(node)) return;
    if ((node.type === 'MemberExpression' && (!node.computed || (node.property as Node).type === 'Literal')) || node.type === 'JSXMemberExpression') {
      const set = namespaces.get(name(node.object) ?? '');
      const member = name(node.property);
      if (set && member) set.add(member);
      if (set) { walk(node.property, node); return; }
    }
    // a namespace used as a value (passed, spread, computed member): any part may be used
    if (node.type === 'Identifier' && namespaces.has(node.name as string) && parent && parent.type !== 'ImportNamespaceSpecifier') namespaces.get(node.name as string)!.add('*');
    for (const k in node) if (!TYPE_KEYS.has(k)) walk(node[k], node);
  })(program.body, null);
  return uses;
}

/** Packages built on react-aria-components' public parts (its per-component entries), whose imports of it get the shim
 *  as the app's do: HeroUI v3. Their other DOM code stays theirs to scan. */
const RAC_CLIENTS = /[\\/]node_modules[\\/]@heroui[\\/]react[\\/](?!.*node_modules[\\/])/;
const appImporter = (importer: string | undefined) => !importer || !importer.includes(NODE_MODULES) || RAC_CLIENTS.test(importer);

// React Aria hooks a module calls directly beside react-aria-components (HeroUI's: the shim's,
// runtime/shims/react-aria/hooks.js), or DOM-free ones, judged by name: per-entry (`react-aria/useDateFormatter`), from the
// bare barrel or @react-aria/*. REACT_ARIA_DOM_FREE's modules touch no document / window while they load or render beyond
// a `typeof` test or document-lite (useDefaultLocale's `languagechange` effect; VisuallyHidden's focus handlers).
// A module calling another one (HeroUI's Toast: useFocusVisible; its calendar year picker: useCalendar) keeps the real
// react-aria-components, a web island as before the shim: those hooks' DOM code (module-level window focus tracking,
// getOwnerDocument) is not one the shim's parts can stand in for.
const HOOKS = path.join(SHIMS, 'hooks.js');
const HOOK_SHIMS = /^react-aria\/(?:useFocusable|private\/collections\/Hidden)$/;
const ARIA_HOOKS = /^(?:react-aria(?:\/.+)?|@react-aria\/.+)$/;
export const REACT_ARIA_DOM_FREE = new Set(['I18nProvider', 'useLocale', 'isRTL', 'SSRProvider', 'useIsSSR', 'useId', 'mergeProps', 'mergeRefs', 'chain',
  'filterDOMProps', 'useObjectRef', 'useFilter', 'useCollator', 'useDateFormatter', 'useNumberFormatter', 'useListFormatter',
  'useLocalizedStringFormatter', 'useLocalizedStringDictionary', 'useMessageFormatter', 'VisuallyHidden', 'useVisuallyHidden']);
/** An entry whose every name is DOM-free, whatever a namespace of it is used for (`react-aria/useId`, @react-aria/utils). */
const freeEntry = (source: string) => /^@react-aria\/(?:utils|ssr)$/.test(source) || (source.startsWith('react-aria/') && REACT_ARIA_DOM_FREE.has(source.slice(11)));
/** Whether a module imports (as values) a React Aria hook that is neither the shim's nor DOM-free. */
export function reactAriaDomHooks(code: string, lang: 'js' | 'jsx' | 'ts' | 'tsx'): boolean {
  if (!/react-aria/.test(code)) return false;
  for (const [source, names] of reactAriaUses(code, lang, ARIA_HOOKS)) {
    if (!HOOK_SHIMS.test(source) && !freeEntry(source) && [...names].some((n) => !REACT_ARIA_DOM_FREE.has(n))) return true;
  }
  return false;
}
const langOf = (id: string) => (/\.tsx$/.test(id) ? 'tsx' : /\.ts$/.test(id) ? 'ts' : 'jsx') as 'tsx' | 'ts' | 'jsx';

export function reactAriaShims(projectDir: string = process.cwd(), unshim?: (source: string) => boolean): RolldownPlugin {
  const uses = new Map<string, Map<string, Set<string>>>(); // app module → its reactAriaUses
  const domHooks = new Map<string, boolean>(); // module → reactAriaDomHooks (the app's: each transform; packages': once)
  const callsDomHooks = (file: string) => {
    let v = domHooks.get(file);
    if (v === undefined) {
      try { v = reactAriaDomHooks(fs.readFileSync(file, 'utf8'), langOf(file)); } catch { v = true; } // unread: the real package, the DOM scan decides
      domHooks.set(file, v);
    }
    return v;
  };
  let racFile: string | null = null; // the app's real react-aria-components entry: the shim's own imports resolve from it
  return {
    name: 'nn-react-aria',
    transform: {
      filter: { id: { include: /\.(tsx?|jsx?|mjs)$/, exclude: /[\\/]node_modules[\\/]/ }, code: { include: /react-aria-components/ } },
      handler(code, id) {
        const lang = langOf(id);
        try { uses.set(id, reactAriaUses(code, lang)); } catch { uses.delete(id); }
        try { domHooks.set(id, reactAriaDomHooks(code, lang)); } catch { domHooks.delete(id); }
        return null;
      },
    },
    resolveId: {
      filter: { id: /^(?:react-aria-components|react-aria|react-stately|@internationalized\/date)(?:\/|$)/ }, // decided natively: no JS call per import
      async handler(source, importer, extra) {
      if (unshim?.(source)) return null;
      // the shim's own dependencies: from the app's react-aria-components (whose dependencies they are)
      if (importer && importer.startsWith(SHIMS) && SHIM_DEPS.test(source)) {
        if (!racFile) {
          const r = await this.resolve('react-aria-components', path.join(projectDir, 'index.js'), { ...extra, skipSelf: true });
          racFile = r && !r.external ? r.id : null;
        }
        return racFile ? this.resolve(source, racFile, { ...extra, skipSelf: true }) : null;
      }
      if (importer && HOOK_SHIMS.test(source) && RAC_CLIENTS.test(importer)) return (await this.resolve(HOOKS, importer, { ...extra, skipSelf: true })) ?? { id: HOOKS };
      if (!RAC.test(source) || !appImporter(importer)) return null;
      const resolved = await this.resolve(source, importer, { ...extra, skipSelf: true });
      if (!resolved || resolved.external) return resolved;
      if (!racFile && source === 'react-aria-components') racFile = resolved.id;
      if (!racFile) {
        const root = await this.resolve('react-aria-components', importer, { ...extra, skipSelf: true });
        racFile = root && !root.external ? root.id : null;
      }
      // barrels.ts resolves the app's imports before this plugin's transform has seen the module: read it from disk
      if (importer && !uses.has(importer) && /\.(tsx?|jsx?|mjs)$/.test(importer) && fs.existsSync(importer)) {
        const lang = /\.tsx$/.test(importer) ? 'tsx' : /\.ts$/.test(importer) ? 'ts' : 'jsx';
        try { uses.set(importer, reactAriaUses(fs.readFileSync(importer, 'utf8'), lang)); } catch { /* the real package */ }
      }
      // a module (the app's or HeroUI's) that also calls React Aria's DOM hooks keeps the real package (above: HOOKS)
      if (importer && /\.(tsx?|jsx?|mjs)$/.test(importer) && callsDomHooks(importer)) return resolved;
      const used = importer ? uses.get(importer)?.get(source) : undefined;
      const names = reactAriaShimExports();
      if (!used || [...used].some((n) => !names.has(n))) return resolved; // the real package: the DOM scan decides
      // resolved as a file (one module kind whichever path reaches it first), as base-ui.ts / radix.ts do
      return (await this.resolve(INDEX, importer, { ...extra, skipSelf: true })) ?? { id: INDEX };
      },
    },
  };
}

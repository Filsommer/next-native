// Radix UI in the islands bundle (SPEC §10.1): its primitives need a DOM (Floating UI popper, dismissable layers, focus
// scopes, Presence's getComputedStyle), so the islands get next-native's native-backed shims (src/runtime/shims/radix,
// a Radix-shaped API over the Base UI shims' native components) and the web build keeps the real Radix. A module of a
// shimmed `@radix-ui/react-<name>` package resolves to its shim when the app imports it: by name, by a deep path, or as
// the `radix-ui` umbrella's named imports (barrels.ts narrows them to the package's file), or when a package of
// RADIX_CLIENTS does (cmdk's Command.Dialog: Root, Portal, Overlay, Content). Imports from other packages keep the real
// Radix (vaul, which builds on Radix Dialog with DOM code of its own, is a shim of its own: shims/vaul.js); primitives without a shim (Slot,
// Label, Separator: no DOM) stay Radix too. So does an app module that
// uses an export the shim lacks (the unstable_* composition parts): the DOM scan makes it a web island, where a shim
// would hand it an undefined component.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RolldownPlugin } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';

const SHIMS = fileURLToPath(new URL('../runtime/shims/radix/', import.meta.url));
const NODE_MODULES = `${path.sep}node_modules${path.sep}`;

/** The `@radix-ui/react-<name>` packages with a shim (`<name>.js`). */
export const RADIX_SHIMS = new Set(['dialog', 'alert-dialog', 'dropdown-menu', 'context-menu', 'popover', 'hover-card', 'tooltip', 'select',
  'tabs', 'accordion', 'collapsible', 'checkbox', 'switch', 'radio-group', 'toggle', 'toggle-group', 'scroll-area', 'slider',
  'menubar', 'navigation-menu']);

/** The shim of a file of a shimmed Radix package (absolute path), or null. */
export function radixShim(file: string): string | null {
  const m = /[\\/]node_modules[\\/]@radix-ui[\\/]react-([a-z-]+)[\\/](?!.*node_modules[\\/])/.exec(file);
  return m && RADIX_SHIMS.has(m[1]) ? path.join(SHIMS, `${m[1]}.js`) : null;
}

/** Whether `importer` is the app's (its own modules, the virtual entry's client references) or the umbrella's. */
const UMBRELLA = /[\\/]node_modules[\\/]radix-ui[\\/](?!.*node_modules[\\/])/;
/** Packages that use only the public parts of the Radix packages they import (no internals, no DOM of their own on
 *  them), so the shims stand in for those as for the app's imports. */
const RADIX_CLIENTS = /[\\/]node_modules[\\/]cmdk[\\/](?!.*node_modules[\\/])/;
const appImporter = (importer: string | undefined) => !importer || !importer.includes(NODE_MODULES) || UMBRELLA.test(importer) || RADIX_CLIENTS.test(importer);

/** What a shim exports (`export const { Root, Dialog } = parts`, `export { Root }`, `export function`). */
const shimNames = new Map<string, Set<string>>();
export function shimExports(shim: string): Set<string> {
  let names = shimNames.get(shim);
  if (names) return names;
  names = new Set();
  for (const node of parseAst(fs.readFileSync(shim, 'utf8')).body) {
    if (node.type !== 'ExportNamedDeclaration') continue;
    const d = node.declaration;
    if (d?.type === 'FunctionDeclaration' && d.id) names.add(d.id.name);
    if (d?.type === 'VariableDeclaration') {
      for (const v of d.declarations) {
        if (v.id.type === 'Identifier') names.add(v.id.name);
        if (v.id.type === 'ObjectPattern') for (const p of v.id.properties) if (p.type === 'Property' && p.value.type === 'Identifier') names.add(p.value.name);
      }
    }
    for (const sp of node.specifiers ?? []) names.add(sp.exported.type === 'Identifier' ? sp.exported.name : String(sp.exported.value));
  }
  shimNames.set(shim, names);
  return names;
}

type Node = { type: string; [k: string]: unknown };
const name = (n: unknown) => { const x = n as Node | undefined; return x && (x.type === 'Identifier' || x.type === 'JSXIdentifier') ? x.name as string : x?.type === 'Literal' ? String(x.value) : null; };

/**
 * The value names a module uses from each package it imports Radix from (by specifier, as resolveId sees it after
 * barrels.ts): named imports, and a namespace's static members (`P.Content`, `<P.Content>`; types do not count).
 */
export function radixUses(code: string, lang: 'js' | 'jsx' | 'ts' | 'tsx', pkg = '@radix-ui'): Map<string, Set<string>> {
  const uses = new Map<string, Set<string>>();
  const namespaces = new Map<string, Set<string>>();
  const program = parseAst(code, { lang });
  for (const node of program.body as unknown as Node[]) {
    const source = (node.source as { value?: unknown } | undefined)?.value;
    if (typeof source !== 'string' || !source.includes(pkg) || node.importKind === 'type' || node.exportKind === 'type') continue;
    const set = uses.get(source) ?? new Set<string>();
    uses.set(source, set);
    for (const s of (node.specifiers ?? []) as Node[]) {
      if (s.importKind === 'type' || s.exportKind === 'type') continue;
      if (s.type === 'ImportSpecifier') set.add(name(s.imported)!);
      else if (s.type === 'ExportSpecifier') set.add(name(s.local)!);
      else if (s.type === 'ImportNamespaceSpecifier') namespaces.set(name(s.local)!, set);
    }
  }
  if (!namespaces.size) return uses;
  (function walk(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    const node = n as Node;
    if (node.type.startsWith('TS') && node.type !== 'TSAsExpression' && node.type !== 'TSSatisfiesExpression' && node.type !== 'TSNonNullExpression') return;
    if ((node.type === 'MemberExpression' && (!node.computed || (node.property as Node).type === 'Literal')) || node.type === 'JSXMemberExpression') {
      const set = namespaces.get(name(node.object) ?? '');
      const member = name(node.property);
      if (set && member) set.add(member);
    }
    for (const k in node) if (k !== 'type') walk(node[k]);
  })(program.body);
  return uses;
}

export function radixShims(unshim?: (source: string) => boolean): RolldownPlugin {
  const uses = new Map<string, Map<string, Set<string>>>(); // app module → its radixUses
  return {
    name: 'nn-radix',
    transform: {
      // after barrels.ts: the umbrella's `{ Dialog }` is a namespace import of the package's file by then
      filter: { id: { include: /\.(tsx?|jsx?|mjs)$/, exclude: /[\\/]node_modules[\\/]/ }, code: { include: /@radix-ui/ } },
      handler(code, id) {
        const lang = /\.tsx$/.test(id) ? 'tsx' : /\.ts$/.test(id) ? 'ts' : 'jsx';
        try { uses.set(id, radixUses(code, lang)); } catch { uses.delete(id); }
        return null;
      },
    },
    async resolveId(source, importer, extra) {
      if (unshim?.(source)) return null;
      if (!source.includes('@radix-ui') || !appImporter(importer)) return null;
      const resolved = await this.resolve(source, importer, { ...extra, skipSelf: true });
      let shim = resolved && !resolved.external ? radixShim(resolved.id) : null;
      const used = importer ? uses.get(importer)?.get(source) : undefined;
      if (shim && used && [...used].some((n) => !shimExports(shim!).has(n))) shim = null; // the real Radix: the DOM scan decides
      // resolved as a file, as base-ui.ts does (one module kind whichever path reaches it first)
      return shim ? (await this.resolve(shim, importer, { ...extra, skipSelf: true })) ?? { id: shim } : resolved;
    },
  };
}

// @base-ui/react in the islands bundle (SPEC §10.1): its components need a DOM, so the islands get next-native's
// native-backed shims (src/runtime/shims/base-ui) instead, and the web build keeps the real Base UI. Every module of a
// shimmed component directory resolves to its shim when it is imported from outside Base UI: a subpath import
// (`@base-ui/react/dialog`, shadcn's components) and a deep client reference of a server component
// (`@base-ui/react/button/Button.mjs`, export `Button`; the shims also export Base UI's flat part names). Base UI's own
// imports between its modules are left alone, so the components without a shim stay real Base UI.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RolldownPlugin } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';
import { moduleKey } from './client-modules.ts';
import { exportNames } from './server-actions.ts';

const SHIMS = fileURLToPath(new URL('../runtime/shims/base-ui/', import.meta.url));
const PACKAGE = `${path.sep}node_modules${path.sep}@base-ui${path.sep}react${path.sep}`;

/** Base UI component directory → shim module (several components share one). */
export const BASE_UI_SHIMS: Record<string, string> = {
  'dialog': 'dialog.js', 'alert-dialog': 'alert-dialog.js', 'drawer': 'drawer.js', 'popover': 'popover.js', 'tooltip': 'tooltip.js',
  'menu': 'menu.js', 'context-menu': 'context-menu.js', 'select': 'select.js',
  'tabs': 'disclosure.js', 'accordion': 'disclosure.js', 'collapsible': 'disclosure.js',
  'button': 'controls.js', 'input': 'controls.js', 'switch': 'controls.js', 'checkbox': 'controls.js', 'checkbox-group': 'controls.js',
  'radio': 'controls.js', 'radio-group': 'controls.js', 'toggle': 'controls.js', 'toggle-group': 'controls.js',
  'separator': 'separator.js', 'slider': 'slider.js', 'scroll-area': 'scroll-area.js', 'toast': 'toast.js', 'avatar': 'avatar.js',
  'use-render': 'use-render.js', 'merge-props': 'use-render.js',
  'preview-card': 'preview-card.js', 'menubar': 'menubar.js', 'navigation-menu': 'navigation-menu.js',
};

/** The shim of a Base UI module file (absolute path), or null when it is not one of a shimmed component. */
export function baseUiShim(file: string): string | null {
  const at = file.lastIndexOf(PACKAGE);
  if (at < 0) return null;
  const rel = file.slice(at + PACKAGE.length).split(path.sep);
  if (rel[0] === 'esm' || rel[0] === 'cjs') rel.shift(); // older layouts (1.2): `esm/tooltip/index.js`
  if (rel.length === 1 && /^index\.(m?js)$/.test(rel[0])) return path.join(SHIMS, 'index.js');
  const shim = BASE_UI_SHIMS[rel[0]];
  return shim && rel.length > 1 ? path.join(SHIMS, shim) : null;
}

/** The shim of an `@base-ui/react[/<component>[/…]]` import that resolved outside node_modules (tsconfig paths into
 *  Base UI's source, Base UI's docs: `"@base-ui/react/*": ["../packages/react/src/*"]`): by the specifier. */
export function baseUiSpecifierShim(source: string): string | null {
  const m = /^@base-ui\/react(?:\/([^/]+)(?:\/.*)?)?$/.exec(source);
  if (!m) return null;
  const shim = m[1] ? BASE_UI_SHIMS[m[1]] : 'index.js';
  return shim ? path.join(SHIMS, shim) : null;
}

/** What the shims export at the package root (index.js: `export * from` each shim). */
let rootNames: Set<string> | undefined;
function shimRootNames(): Set<string> {
  rootNames ??= new Set(fs.readFileSync(path.join(SHIMS, 'index.js'), 'utf8').match(/(?<=from ")\.\/[\w-]+\.js/g)!
    .flatMap((f) => exportNames(fs.readFileSync(path.join(SHIMS, f), 'utf8'), f)));
  return rootNames;
}

/** The names `file` imports from the package root (`import { Combobox, mergeProps } from "@base-ui/react"`). */
function rootImports(file: string): string[] {
  const names: string[] = [];
  for (const node of parseAst(fs.readFileSync(file, 'utf8'), { lang: /\.tsx?$/.test(file) ? 'tsx' : 'jsx' }).body) {
    if (node.type !== 'ImportDeclaration' || node.source.value !== '@base-ui/react') continue;
    for (const s of node.specifiers) names.push(s.type === 'ImportSpecifier' && s.imported.type === 'Identifier' ? s.imported.name : '*');
  }
  return names;
}

export function baseUiShims(unshim?: (source: string) => boolean): RolldownPlugin {
  return {
    name: 'nn-base-ui',
    async resolveId(source, importer, extra) {
      if (unshim?.(source)) return null;
      if (!source.includes('@base-ui/react') || (importer && importer.includes(PACKAGE))) return null;
      const resolved = await this.resolve(source, importer, { ...extra, skipSelf: true });
      const shim = resolved && !resolved.external
        ? baseUiShim(resolved.id) ?? (resolved.id.includes(`${path.sep}node_modules${path.sep}`) ? null : baseUiSpecifierShim(source)) : null;
      // a root import of a component without a shim (Combobox): that module gets the real Base UI, so the DOM scan
      // decides about its island (a missing export would fail the whole build)
      if (shim && source === '@base-ui/react' && importer && /\.[jt]sx?$/.test(importer) &&
          rootImports(importer).some((n) => !shimRootNames().has(n))) return resolved;
      // resolved as a file, as the shims' own relative imports and barrelImports' rewrites reach it: a bare id would make
      // it another kind of module (no package.json: not ESM in node mode) whenever this path reached it first, and the
      // output differed from build to build (`__toESM(require_react(), 1)` or not; one deployment, two sets of blobs)
      return shim ? (await this.resolve(shim, importer, { ...extra, skipSelf: true })) ?? { id: shim } : resolved;
    },
  };
}

/**
 * Dev registries list the app's "use client" files only, so a deep client reference from a server component
 * (`[project]/node_modules/@base-ui/react/button/Button.mjs`) is found by its directory: key prefix → shim module.
 */
export function baseUiPrefixes(projectDir: string, root: string): { prefix: string; file: string }[] {
  let dir: string;
  try {
    dir = path.dirname(fs.realpathSync(createRequire(path.join(projectDir, 'package.json')).resolve('@base-ui/react/package.json')));
  } catch {
    return []; // the app does not use Base UI
  }
  const dirs = [dir, ...['esm', 'cjs'].map((d) => path.join(dir, d)).filter((d) => fs.existsSync(d))]; // older layouts (1.2)
  return dirs.flatMap((d) => Object.entries(BASE_UI_SHIMS).map(([name, shim]) => ({ prefix: moduleKey(root, path.join(d, name)) + '/', file: path.join(SHIMS, shim) })));
}

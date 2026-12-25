// The name apps install and import the framework by. `next-native` is its earlier name, an npm alias of the same package
// (`"next-native": "npm:@next-native/core"`, `file:…`): it still works, deprecated; everything that knows it is in this
// file or uses it ( lists what goes with it before the first npm publish).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RolldownPlugin } from 'rolldown';

export const PACKAGE = '@next-native/core';
export const ALIAS = 'next-native';
const NAMES = [PACKAGE, ALIAS];
export const isPackageName = (name: string): boolean => NAMES.includes(name);

/** `@next-native/core/platform` in a source text, and as an import's source. */
export const PLATFORM_IMPORT = /(?:@next-native\/core|next-native)\/platform/;
export const isPlatformImport = (source: unknown): boolean => NAMES.some((n) => source === `${n}/platform`);

type Manifest = Partial<Record<'dependencies' | 'devDependencies', Record<string, string>>>;
/** How an app's package.json declares the framework: the npm name first, else the alias; null when it does not. */
export function declaredPackage(pkg: Manifest | null | undefined): { field: 'dependencies' | 'devDependencies'; name: string; spec: string } | null {
  for (const name of NAMES) for (const field of ['dependencies', 'devDependencies'] as const) {
    const spec = pkg?.[field]?.[name];
    if (typeof spec === 'string') return { field, name, spec };
  }
  return null;
}

/** The framework as the app resolves it (a workspace hoists it to the root): its name there and its folder
 *  (`…/node_modules/@next-native/core`, not the real path). The bare name on npm is another author's package. */
export function installedPackage(appDir: string): { name: string; dir: string } | null {
  for (const name of NAMES) {
    for (let dir = path.resolve(appDir); ; dir = path.dirname(dir)) {
      const p = path.join(dir, 'node_modules', name);
      try {
        if (JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')).name === PACKAGE) return { name, dir: p };
      } catch {}
      if (path.dirname(dir) === dir) break;
    }
  }
  return null;
}

/** The name the app's imports use: the one it declares, else the one it has installed, else the npm name. */
export function importName(appDir: string): string {
  let pkg: Manifest | null = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')); } catch {}
  return declaredPackage(pkg)?.name ?? installedPackage(appDir)?.name ?? PACKAGE;
}

const SELF = fileURLToPath(new URL('../../package.json', import.meta.url));
/** Islands bundles: either name is this package (its own `exports`), also where only the other one is installed (a
 *  native package that imports `next-native/platform` in an app that has `@next-native/core`). */
export function packageImports(): RolldownPlugin {
  return {
    name: 'nn-package-imports',
    resolveId: {
      filter: { id: /^(?:@next-native\/core|next-native)\// },
      handler(id) { return this.resolve(id.replace(/^(?:@next-native\/core|next-native)(?=\/)/, PACKAGE), SELF, { skipSelf: true }); },
    },
  };
}

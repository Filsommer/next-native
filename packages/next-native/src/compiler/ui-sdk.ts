// UI SDK (`@ui-sdk/react`, on `@ui-sdk/core`) in the islands bundle (SPEC §10.1): its behaviors bind to DOM elements
// (the top layer, run-time style sheets, pointer capture), so the islands get next-native's native-backed shims
// (src/runtime/shims/ui-sdk: UI SDK's parts, props, data-slot / data-* attributes and callbacks over the Base UI shims'
// native components) and the web build keeps the real UI SDK. The package has no root import: each component is a
// subpath (`@ui-sdk/react/dialog`, a file `dist/dialog.js`), and one resolves to `ui-sdk/<name>.js` when the app
// imports it or a server component's client reference names it. A module that uses a name the shim lacks (a part or
// helper not shimmed) keeps the real UI SDK, and the DOM scan makes it a web island (radix.ts does the same).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RolldownPlugin } from 'rolldown';
import { moduleKey } from './client-modules.ts';
import { radixUses, shimExports } from './radix.ts';

const SHIMS = fileURLToPath(new URL('../runtime/shims/ui-sdk/', import.meta.url));
const NODE_MODULES = `${path.sep}node_modules${path.sep}`;
const HELPERS = new Set(['utils.js', 'overlay.js', 'controls-utils.js']);

/** The `@ui-sdk/react/<name>` entries with a shim: the shim folder's modules (`<name>.js`) but its shared helpers. */
export const UI_SDK_SHIMS = new Set(fs.readdirSync(SHIMS).filter((f) => f.endsWith('.js') && !HELPERS.has(f)).map((f) => f.slice(0, -3)));

/** The shim of an entry file of `@ui-sdk/react` (absolute path: `…/@ui-sdk/react/dist/dialog.js`), or null. */
export function uiSdkShim(file: string): string | null {
  const m = /[\\/]node_modules[\\/]@ui-sdk[\\/]react[\\/]dist[\\/]([a-z-]+)\.js$/.exec(file);
  return m && UI_SDK_SHIMS.has(m[1]) ? path.join(SHIMS, `${m[1]}.js`) : null;
}

/** The shim of a `@ui-sdk/react/<name>` specifier (tsconfig paths into UI SDK's source resolve outside node_modules). */
export function uiSdkSpecifierShim(source: string): string | null {
  const m = /^@ui-sdk\/react\/([a-z-]+)$/.exec(source);
  return m && UI_SDK_SHIMS.has(m[1]) ? path.join(SHIMS, `${m[1]}.js`) : null;
}

const lang = (id: string) => (/\.tsx$/.test(id) ? 'tsx' : /\.ts$/.test(id) ? 'ts' : 'jsx') as 'tsx' | 'ts' | 'jsx';

/** `NN_UI_SDK_SHIMS=0`: the real UI SDK everywhere (ui-sdk-real-core's trial builds; the DOM scan then decides). */
const shimsOff = () => process.env.NN_UI_SDK_SHIMS === '0';

export function uiSdkShims(unshim?: (source: string) => boolean): RolldownPlugin {
  const off = shimsOff();
  const uses = new Map<string, Map<string, Set<string>>>(); // app module → the names it uses per specifier
  return {
    name: 'nn-ui-sdk',
    transform: {
      filter: { id: { include: /\.(tsx?|jsx?|mjs)$/, exclude: /[\\/]node_modules[\\/]/ }, code: { include: /@ui-sdk\/react/ } },
      handler(code, id) {
        try { uses.set(id, radixUses(code, lang(id), '@ui-sdk/react')); } catch { uses.delete(id); }
        return null;
      },
    },
    resolveId: {
      filter: { id: /@ui-sdk[\\/]react/ }, // decided natively: no JS call per import (the islands build's cost guard)
      async handler(source, importer, extra) {
        if (unshim?.(source)) return null;
        // UI SDK's own modules (and @ui-sdk/core's) import each other: those stay real
        if (off || (importer && importer.includes(NODE_MODULES))) return null;
        const resolved = await this.resolve(source, importer, { ...extra, skipSelf: true });
        let shim = resolved && !resolved.external
          ? uiSdkShim(resolved.id) ?? (resolved.id.includes(NODE_MODULES) ? null : uiSdkSpecifierShim(source)) : null;
        const used = importer ? uses.get(importer)?.get(source) : undefined;
        if (shim && used && [...used].some((n) => !shimExports(shim!).has(n))) shim = null; // the real UI SDK: the DOM scan decides
        // resolved as a file, as base-ui.ts does (one module kind whichever path reaches it first)
        return shim ? (await this.resolve(shim, importer, { ...extra, skipSelf: true })) ?? { id: shim } : resolved;
      },
    },
  };
}

/** The trial's real core (NN_UI_SDK_SHIMS=0, ui-sdk-real-core): @ui-sdk/core's `isBrowser` (an exported `typeof window` &&
 *  `typeof document` probe, which the islands build folds to "no DOM": documentLiteGuards leaves an exported probe
 *  unjudged) takes its browser answer, so core binds its parts to the island's elements as in Chrome (popups in the top
 *  layer, positioning, focus return, shortcuts): what it reaches is document-lite's or a reviewed use (dom.ts REAL_CORE_USES). */
export function uiSdkRealCore(): RolldownPlugin | null {
  if (!shimsOff()) return null;
  return {
    name: 'nn-ui-sdk-real-core',
    transform: {
      filter: { id: /[\\/]node_modules[\\/]@ui-sdk[\\/]core[\\/]dist[\\/]foundation[\\/]platform[\\/]env\.js$/ },
      handler: (code) => ({ code: code.replace(/\bvar isBrowser = [^;\n]+;/, 'var isBrowser = true;'), map: null }),
    },
  };
}

/** Dev registries list the app's "use client" files only: a server component's client reference to an entry of
 *  `@ui-sdk/react` (`[project]/node_modules/@ui-sdk/react/dist/button.js`) finds its shim by key. */
export function uiSdkPrefixes(projectDir: string, root: string): { prefix: string; file: string }[] {
  if (shimsOff()) return [];
  let dir: string;
  try {
    dir = path.dirname(fs.realpathSync(createRequire(path.join(projectDir, 'package.json')).resolve('@ui-sdk/react/package.json')));
  } catch {
    return []; // the app does not use UI SDK
  }
  return [...UI_SDK_SHIMS].map((name) => ({ prefix: moduleKey(root, path.join(dir, 'dist', `${name}.js`)), file: path.join(SHIMS, `${name}.js`) }));
}

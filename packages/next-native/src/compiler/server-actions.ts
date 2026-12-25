// Server Actions in the islands bundle. A "use server" module imported by a client component becomes what Next's
// client build makes of it: one `createServerReference(id)` per export (see Next's action-client-wrapper). Release
// builds take the ids from `.next/server/server-reference-manifest.json`; dev builds cannot (next dev compiles routes,
// and so assigns ids, on demand), so they name each action "<module key>#<export>" and native resolves that against
// the dev manifest when the action is first called. The Flight client runtime (actions.js) is only bundled when the
// app has server actions, and always in dev (a first "use server" file saved mid-session arrives as a patch).
import fs from 'node:fs';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';
import { appSources, moduleKey, readHead } from './client-modules.ts';
import { nextDir } from './next-config.ts';

// a module-level directive (prologue), like USE_CLIENT in client-modules.ts
const USE_SERVER = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/|(['"])use [a-z ]+\1;?)*?(['"])use server\2/;
// anywhere: inline server actions in server components are passed to islands as props
const ANY_USE_SERVER = /(['"])use server\1/;
const LANG = /\.(tsx|ts|jsx|js|mjs)$/;

interface ReferenceManifest { node?: Record<string, { filename: string; exportedName: string }>; edge?: ReferenceManifest['node'] }

/** Whether any app source declares a server action (module-level or inline "use server"). */
export function hasServerActions(projectDir: string): boolean {
  return appSources(projectDir).some((f) => ANY_USE_SERVER.test(fs.readFileSync(f, 'utf8')));
}

/** "[project]/<file>#<export>" -> action id (<file> from the module root), from the server reference manifest of a release or dev build. */
export function readServerReferences(projectDir: string, mode: 'release' | 'dev'): Record<string, string> {
  const file = path.join(nextDir(projectDir), ...(mode === 'dev' ? ['dev'] : []), 'server', 'server-reference-manifest.json');
  if (!fs.existsSync(file)) return {};
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as ReferenceManifest;
  const out: Record<string, string> = {};
  for (const entries of [manifest.node, manifest.edge]) {
    for (const [id, e] of Object.entries(entries ?? {})) out[`[project]/${e.filename}#${e.exportedName}`] = id;
  }
  return out;
}

const parse = (code: string, file: string) =>
  parseAst(code, { lang: (LANG.exec(file)?.[1] ?? 'js').replace(/^m?js$/, 'jsx') as 'js' | 'jsx' | 'ts' | 'tsx' }).body; // (JSX in .js, as Next)

/** The names a binding pattern declares (`export const { a, b: c, ...d } = o`, `export const [e, f = 1] = l`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function bound(p: any, out: string[]): string[] {
  if (p?.type === 'Identifier') out.push(p.name);
  else if (p?.type === 'ObjectPattern') for (const q of p.properties) bound(q.type === 'RestElement' ? q.argument : q.value, out);
  else if (p?.type === 'ArrayPattern') for (const q of p.elements) bound(q, out);
  else if (p?.type === 'AssignmentPattern') bound(p.left, out);
  else if (p?.type === 'RestElement') bound(p.argument, out);
  return out;
}

/** Exported names of a module (`default` included). */
export function exportNames(code: string, file: string): string[] {
  const names: string[] = [];
  for (const node of parse(code, file)) {
    if (node.type === 'ExportDefaultDeclaration') names.push('default');
    if (node.type === 'ExportAllDeclaration' && node.exported && node.exportKind !== 'type') names.push(node.exported.type === 'Identifier' ? node.exported.name : String(node.exported.value)); // `export * as ns from`
    // (`export type { X }`, `export { type X }`: erased, no value; asked for one, the DOM scan found none and counted
    // it as a DOM use: island-boundary-at-use)
    if (node.type !== 'ExportNamedDeclaration' || node.exportKind === 'type') continue;
    const d = node.declaration;
    if ((d?.type === 'FunctionDeclaration' || d?.type === 'ClassDeclaration') && d.id) names.push(d.id.name);
    if (d?.type === 'TSEnumDeclaration' && !d.declare && !d.const) names.push(d.id.name); // (a runtime object)
    if (d?.type === 'VariableDeclaration') for (const v of d.declarations) bound(v.id, names);
    for (const s of node.specifiers ?? []) if (s.exportKind !== 'type') names.push(s.exported.type === 'Identifier' ? s.exported.name : String(s.exported.value));
  }
  return names;
}

/** The exports of a "use server" module, its actions. As Next's server actions transform, `export class` and
 *  `export *` (`as ns` too) fail the build: "Only async functions are allowed to be exported in a "use server" file."
 *  (other values are Next's runtime check, ensureServerEntryExports, on the server). */
function actionNames(file: string): string[] {
  const code = fs.readFileSync(file, 'utf8');
  for (const node of parse(code, file)) {
    if ((node.type === 'ExportAllDeclaration' && node.exportKind !== 'type') || (node.type === 'ExportNamedDeclaration' && node.declaration?.type === 'ClassDeclaration')) {
      throw new Error(`${file}: Only async functions are allowed to be exported in a "use server" file. (${code.slice(node.start, node.end).split('\n')[0]})`);
    }
  }
  return exportNames(code, file);
}

/** The stub that replaces a "use server" module in the islands bundle. */
export function serverReferenceStub(key: string, names: string[], ids: Record<string, string>, runtime: string): string {
  // pure: an export no island imports drops out of the bundle, so its id (or key) is in no chunk, as in Next's client
  // bundles (security-review: the deployment manifest publishes only the actions the chunks name, ota.ts clientActions)
  const ref = (name: string) => `/* @__PURE__ */ createServerReference(${JSON.stringify(ids[`${key}#${name}`] ?? `${key}#${name}`)})`;
  return [
    `import { createServerReference } from ${JSON.stringify(runtime)};`,
    ...names.map((n) => (n === 'default' ? `export default ${ref(n)};` : `export const ${n} = ${ref(n)};`)),
  ].join('\n');
}

/**
 * Web islands (SPEC §12): a "use server" module a web island imports must not pull the server code (`server-only`,
 * `fs`) into the WebView bundle, and the WebView has no Server Actions client. Each export becomes a function that
 * asks native to call the action (webview/island.js `__nnWebAction` -> web-proxy.js `$nnAction`: the native islands'
 * server reference of the same key, as app builds reference actions, `serverActions` byKey), its arguments and result
 * crossing as JSON; without the bridge it rejects with how to fix it. `moduleRoot`: as the islands bundle's keys.
 */
export function webServerActionStubs(moduleRoot?: string): RolldownPlugin {
  return {
    name: 'nn-web-server-actions',
    load(id) {
      if (!LANG.test(id) || id.includes(`${path.sep}node_modules${path.sep}`) || !USE_SERVER.test(readHead(id))) return null;
      const message = JSON.stringify(`next-native: Server Actions of ${path.basename(id)} cannot run in a web island (SPEC §12); ` +
        'call them from a native client component and pass a callback prop');
      const key = moduleRoot ? moduleKey(moduleRoot, id) : null;
      return actionNames(id)
        .map((n) => `${n === 'default' ? 'export default' : `export const ${n} =`} (...args) => `
          + (key ? `globalThis.__nnWebAction ? globalThis.__nnWebAction(${JSON.stringify(`${key}#${n}`)}, args) : ` : '')
          + `Promise.reject(new Error(${message}));`).join('\n');
    },
  };
}

/**
 * `moduleRoot`: where Next's module paths start (next-config.ts); action keys are relative to it, as in its manifests.
 * `byKey` (release builds updated by deployment, ota.ts): actions are referenced by key as in dev, and resolved from the
 * deployment's `actions` table when called, since Next assigns new ids on every build.
 */
export function serverActions(o: { projectDir: string; mode: 'release' | 'dev'; runtime: string; moduleRoot?: string; byKey?: boolean }): RolldownPlugin {
  const ids = o.mode === 'release' && !o.byKey ? readServerReferences(o.projectDir, 'release') : {};
  const root = o.moduleRoot ?? fs.realpathSync(o.projectDir); // module ids are real paths
  return {
    name: 'nn-server-actions',
    load(id) {
      if (!LANG.test(id) || id.includes(`${path.sep}node_modules${path.sep}`) || !USE_SERVER.test(readHead(id))) return null;
      const names = actionNames(id);
      stubs.set(id, names.join(','));
      return serverReferenceStub(moduleKey(root, id), names, ids, o.runtime);
    },
  };
}

// "use server" module -> the export names its last stub was made of
const stubs = new Map<string, string>();

/** A save of a module the islands hold as a "use server" stub (undefined: none): 'same' keeps its exports, so the stub
 *  bundled last is still right (the dev engine reports no change for it: islands-dev.ts); 'changed' (a new or removed
 *  export, "use server" gone, a syntax error) needs a build, which the engine never starts itself. */
export function serverStubSave(file: string): 'same' | 'changed' | undefined {
  const had = stubs.get(file);
  if (had === undefined) return undefined;
  try {
    return USE_SERVER.test(readHead(file)) && actionNames(file).join(',') === had ? 'same' : 'changed';
  } catch {
    // a syntax error the build reports; deleted: the edit of its importers follows (as any deleted module)
    return fs.existsSync(file) ? 'changed' : undefined;
  }
}

// Barrel imports in the islands bundles, as Next's optimizePackageImports treats them: `import { useCopyToClipboard }
// from "react-use"` imports the module that defines the hook, not the package's index. The dev engine does not
// tree-shake, so through the index it would evaluate every module of the package (react-use's index reaches nano-css,
// which reads `document.head`); and the DOM scan (dom.ts) follows imports, so a provider importing `I18nProvider`
// from react-aria-components would count as needing everything the package has. Applies to the app's own imports of
// barrels in side-effect-free packages (`"sideEffects": false`, or a list their JS is not on): an index that only
// re-exports (`export { a } from`, `export *`, or Parcel's import-then-export), followed through barrels of other packages
// (react-aria-components → react-aria → @react-aria/i18n). Other imports stay as written.
import fs from 'node:fs';
import path from 'node:path';
import type { PluginContext, RolldownPlugin } from 'rolldown';
import { parseAst } from 'rolldown/parseAst';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
/** exported name → [specifier, its name there ("*": the module's namespace)] of a module that only re-exports, or null
 *  when it has code */
export type Barrel = Map<string, [string, string]> | null;

const ids = (n: unknown) => (n as { name?: string; value?: string }).name ?? (n as { value: string }).value;
const RELATIVE = /^\.\.?\//;

/** Whether `file`'s package declares it free of side effects. */
function sideEffectFree(file: string): boolean {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const pkg = path.join(dir, 'package.json');
    if (!fs.existsSync(pkg)) continue;
    try {
      const json = JSON.parse(fs.readFileSync(pkg, 'utf8'));
      if (!json.name) continue; // a nested package.json without a name ({"type":"module"}) is not the package's
      const effects = json.sideEffects;
      if (effects === false) return true;
      if (!Array.isArray(effects)) return false;
      const rel = path.relative(dir, file).split(path.sep).join('/');
      return !effects.some((p: string) => new RegExp(`(^|/)${p.replace(/^\.\//, '').replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(rel));
    } catch {
      return false;
    }
  }
  return false;
}

function resolveRelative(from: string, spec: string): string | undefined {
  const base = path.resolve(path.dirname(from), spec);
  return [base, `${base}.js`, `${base}.mjs`, path.join(base, 'index.js'), path.join(base, 'index.mjs')]
    .find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
}

/** The names `file` re-exports and where from; null when it has code of its own. `export *` of relative files is
 *  expanded (two levels). */
export function readBarrel(file: string, depth = 0): Barrel {
  let body: Node[];
  try {
    body = parseAst(fs.readFileSync(file, 'utf8'), { lang: 'jsx' }).body as unknown as Node[];
  } catch {
    return null;
  }
  const out = new Map<string, [string, string]>();
  const imported = new Map<string, [string, string]>(); // local binding → [specifier, imported name]
  const exported: [string, string][] = []; // [exported name, local binding]
  for (const node of body) {
    const source = (node.source as { value?: string } | null | undefined)?.value;
    if (node.type === 'ImportDeclaration' && source === 'client-only' && !(node.specifiers as Node[]).length) {
      continue; // a marker (react-aria-components): nothing to evaluate in the client
    } else if (node.type === 'ImportDeclaration' && source && (node.specifiers as Node[]).length) {
      for (const s of node.specifiers as Node[]) {
        // `import * as Slot from "@radix-ui/react-slot"; export { Slot }` (the radix-ui umbrella): the namespace "*"
        if (s.type !== 'ImportSpecifier' && s.type !== 'ImportNamespaceSpecifier') return null;
        imported.set(ids(s.local), [source, s.type === 'ImportNamespaceSpecifier' ? '*' : ids(s.imported)]);
      }
    } else if (node.type === 'ExportNamedDeclaration' && !node.declaration && source) {
      for (const s of node.specifiers as Node[]) out.set(ids(s.exported), [source, ids(s.local)]);
    } else if (node.type === 'ExportNamedDeclaration' && !node.declaration) {
      for (const s of node.specifiers as Node[]) exported.push([ids(s.exported), ids(s.local)]);
    } else if (node.type === 'ExportAllDeclaration' && source && node.exported) {
      out.set(ids(node.exported), [source, '*']); // `export * as Slot from "…"`
    } else if (node.type === 'ExportAllDeclaration' && source && RELATIVE.test(source) && !node.exported && depth < 2) {
      const target = resolveRelative(file, source);
      const inner = target ? readBarrel(target, depth + 1) ?? ownExports(target) : null;
      if (!inner) return null;
      for (const [name, [spec, local]] of inner) {
        if (name === 'default' || out.has(name)) continue;
        // specifiers relative to the inner file become relative to this one
        out.set(name, [RELATIVE.test(spec) ? './' + path.relative(path.dirname(file), path.resolve(path.dirname(target!), spec)).split(path.sep).join('/') : spec, local]);
      }
    } else {
      return null; // code of its own: not a pure barrel
    }
  }
  for (const [name, local] of exported) {
    const at = imported.get(local);
    if (!at) return null; // a local declaration exported: code of its own
    out.set(name, at);
  }
  return out.size ? out : null;
}

/** The names a module declares and exports itself (`export const a`, `export function b`, `export { c }`). */
function ownExports(file: string): Map<string, [string, string]> | null {
  try {
    const out = new Map<string, [string, string]>();
    const self = './' + path.basename(file);
    for (const node of parseAst(fs.readFileSync(file, 'utf8'), { lang: 'jsx' }).body as unknown as Node[]) {
      if (node.type !== 'ExportNamedDeclaration' || node.source) continue;
      const d = node.declaration as { id?: { name: string }; declarations?: { id: { name?: string } }[] } | null;
      if (d?.id?.name) out.set(d.id.name, [self, d.id.name]);
      for (const v of d?.declarations ?? []) if (v.id.name) out.set(v.id.name, [self, v.id.name]);
      for (const s of (node.specifiers as Node[]) ?? []) out.set(ids(s.exported), [self, ids(s.exported)]);
    }
    return out;
  } catch {
    return null;
  }
}

// barrels read so far, across builds (the files are packages' and rarely change): file → [mtime, barrel]
const barrels = new Map<string, [number, Barrel]>();
function barrelOf(file: string): Barrel {
  let mtime = -1;
  try { mtime = fs.statSync(file).mtimeMs; } catch {}
  const known = barrels.get(file);
  if (known?.[0] === mtime) return known[1];
  const barrel = mtime >= 0 && sideEffectFree(file) ? readBarrel(file) : null;
  barrels.set(file, [mtime, barrel]);
  return barrel;
}

export function barrelImports(): RolldownPlugin {
  /** Where `name`, imported from the barrel `file`, is defined: [file, name], following barrels (four hops at most). */
  async function locate(ctx: PluginContext, file: string, name: string, hops = 0): Promise<[string, string] | null> {
    const entry = barrelOf(file)?.get(name);
    if (!entry) return null;
    const [spec, inner] = entry;
    const target = RELATIVE.test(spec) ? resolveRelative(file, spec) : (await ctx.resolve(spec, file))?.id;
    if (!target || target.startsWith('\0')) return null;
    if (inner === '*') return [target, inner]; // a namespace: the module itself
    return (hops < 4 && barrelOf(target) ? await locate(ctx, target, inner, hops + 1) : null) ?? [target, inner];
  }
  return {
    name: 'nn-barrel-imports',
    transform: {
      // the app's own modules (packages' imports of barrels are theirs to keep cheap)
      filter: { id: { include: /\.(tsx?|jsx?|mjs)$/, exclude: /[\\/]node_modules[\\/]/ }, code: { include: /import\s*\{[^}]*\}\s*from\s*['"][^./]/ } },
      async handler(code, id) {
        let body: Node[];
        try {
          body = parseAst(code, { lang: id.endsWith('.tsx') ? 'tsx' : id.endsWith('.ts') ? 'ts' : 'jsx' }).body as unknown as Node[];
        } catch {
          return null;
        }
        const edits: { start: number; end: number; text: string }[] = [];
        for (const node of body) {
          const source = (node.source as { value: string } | undefined)?.value;
          if (node.type !== 'ImportDeclaration' || !source || /^[./]/.test(source) || node.importKind === 'type') continue;
          const specifiers = node.specifiers as Node[];
          if (!specifiers.length || !specifiers.every((s) => s.type === 'ImportSpecifier') || !code.startsWith('import', node.start)) continue;
          const resolved = await this.resolve(source, id);
          if (!resolved || resolved.external || !barrelOf(resolved.id)) continue;
          const values = specifiers.filter((s) => s.importKind !== 'type');
          const found = await Promise.all(values.map((s) => locate(this, resolved.id, ids(s.imported))));
          if (!values.length || found.some((f) => !f)) continue;
          edits.push({ start: node.start, end: node.end, text: values.map((s, i) => {
            const [file, name] = found[i]!;
            const local = ids(s.local);
            return name === 'default' ? `import ${local} from ${JSON.stringify(file)};` : name === '*' ? `import * as ${local} from ${JSON.stringify(file)};`
              : `import { ${name} as ${local} } from ${JSON.stringify(file)};`;
          }).join(' ') });
        }
        if (!edits.length) return null;
        let out = code;
        for (const e of edits.reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
        return { code: out };
      },
    },
  };
}

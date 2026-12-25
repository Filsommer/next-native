// next/font in client code (both islands bundles): Next's SWC/Turbopack font loader replaces every `Inter({...})` call
// with the CSS module it generates (`{ className: "WhbPaa_className", style: { fontFamily } , variable }`); the islands
// bundles have no such transform, and `next/font/google`'s own index.js is empty (MISSING_EXPORT for every family). So
// `next/font/google`, `next/font/local` (and `@next/font/*`) resolve to a module whose functions return what Next's
// loader returned in this build: the classes are read from the build's CSS, where each call has a
// `.<h>_className{font-family:…}` rule (and `.<h>_variable{--font-x:…}` with `variable`). A call is matched by its
// family (google: the export name, `Roboto_Mono` = "Roboto Mono"; local: the @font-face of its first `src` file, or
// `declarations`), then by `variable`, `weight` and `style`; one not found gets no class (the text keeps its font).
import fs from 'node:fs';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { nextDir } from './next-config.ts';

const PREFIX = '\0nn-next-font:';
const DATA = '\0nn-next-font-data';
const SPECIFIER = /^(?:@next\/font|next\/font)\/(google|local)(?:\/index(?:\.js)?)?$/;

export interface FontRule { h: string; family: string; fontFamily: string; weight?: string; style?: string; variable?: string }

const unescape = (s: string) => s.replace(/\\([0-9a-fA-F]{1,6})\s?|\\(.)/g, (_, hex: string, c: string) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : c));
const firstFamily = (value: string) => value.split(',')[0].trim().replace(/^(['"])(.*)\1$/, '$2');

/** The font classes of a build's CSS (`.<h>_className` / `.<h>_variable` rules) and its @font-face files by family. */
export function fontRules(css: string): { rules: FontRule[]; faces: Record<string, string> } {
  const vars = new Map<string, string>();
  for (const m of css.matchAll(/\.((?:\\.|[\w-])+)_variable\s*\{\s*(--[\w-]+)\s*:/g)) vars.set(unescape(m[1]), m[2]);
  const rules: FontRule[] = [];
  for (const m of css.matchAll(/\.((?:\\.|[\w-])+)_className\s*\{([^}]*)\}/g)) {
    const h = unescape(m[1]);
    const decl = (name: string) => new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(m[2])?.[1].trim();
    const fontFamily = decl('font-family');
    if (!fontFamily) continue;
    rules.push({ h, family: firstFamily(fontFamily), fontFamily, weight: decl('font-weight'), style: decl('font-style'), variable: vars.get(h) });
  }
  // media file stem -> family (`GeistPixel_Square` -> GeistPixelSquare); Next names the file `<stem>[-s][.p].<hash>`, `-s`
  // when it has a size-adjusted fallback (the default; a `-` of the source name is already `_` in the stem)
  const faces: Record<string, string> = {};
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = /font-family\s*:\s*([^;]+)/.exec(m[1])?.[1];
    for (const u of m[1].matchAll(/url\(\s*['"]?[^'")]*\/media\/([^/.'")]+)/g)) if (family) faces[u[1].replace(/-s$/, '')] ??= firstFamily(family);
  }
  return { rules, faces };
}

/** The build's CSS files (production `static/`, `next dev`'s `dev/static/`). */
function buildCss(projectDir: string): string {
  const out: string[] = [];
  for (const dir of [path.join(nextDir(projectDir), 'static'), path.join(nextDir(projectDir), 'dev', 'static')]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir, { recursive: true }) as string[]) if (f.endsWith('.css')) out.push(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  return out.join('\n');
}

/** The named imports of `next/font/<kind>` in a module's source (`import { Inter, Roboto_Mono as Mono }`). */
export function importedNames(source: string, kind: string): string[] {
  const names = new Set<string>();
  const re = new RegExp(`(?:import|export)\\s*(?:type\\s+)?(?:[\\w$]+\\s*,\\s*)?\\{([^}]*)\\}\\s*from\\s*['"](?:@next/font|next/font)/${kind}(?:/index(?:\\.js)?)?['"]`, 'g');
  for (const m of source.matchAll(re))
    for (const part of m[1].replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, '').split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default') names.add(name);
    }
  return [...names].sort();
}

// the module's runtime: pick a rule for a call, as Next's loader would have returned it
const RUNTIME = `function nnFont(kind, name, o) {
  o = o || {};
  var family = kind === "google" ? name.replace(/_/g, " ") : null;
  if (kind === "local") {
    var d = [].concat(o.declarations || []).find(function (x) { return x && x.prop === "font-family"; });
    var src = [].concat(o.src || [])[0];
    var file = typeof src === "string" ? src : src && src.path;
    if (d) family = String(d.value).replace(/^(['"])(.*)\\1$/, "$2");
    else if (file) family = faces[file.split("/").pop().replace(/\\.[^.]*$/, "").replace(/[^A-Za-z0-9_]/g, "_")] || null;
  }
  var c = rules.filter(function (r) { return (family === null || r.family === family) && (!o.variable || r.variable === o.variable); });
  if (family === null && !o.variable) c = [];
  var narrow = function (key, want) { if (want == null || Array.isArray(want)) return; var n = c.filter(function (r) { return r[key] === String(want); }); if (n.length) c = n; };
  narrow("weight", o.weight); narrow("style", o.style);
  var r = c[0];
  if (!r) return { className: "", style: { fontFamily: family ? "'" + family + "'" : "inherit" } };
  var style = { fontFamily: r.fontFamily };
  if (r.weight) style.fontWeight = isNaN(+r.weight) ? r.weight : +r.weight;
  if (r.style) style.fontStyle = r.style;
  var out = { className: r.h + "_className", style: style };
  if (o.variable) out.variable = r.h + "_variable";
  return out;
}`;

/** The plugin (both islands bundles). The CSS is read once per build, when a module first imports next/font. */
export function nextFont(projectDir: string): RolldownPlugin {
  return {
    name: 'nn-next-font',
    resolveId: {
      filter: { id: /^(?:@next\/font|next\/font)\/|^\0nn-next-font-data$/ },
      handler(source, importer) {
        if (source === DATA) return { id: DATA, moduleSideEffects: false };
        if (!SPECIFIER.test(source)) return null;
        const kind = SPECIFIER.exec(source)![1];
        const file = importer?.replace(/\?.*$/, '');
        const names = kind === 'google' && file && fs.existsSync(file) ? importedNames(fs.readFileSync(file, 'utf8'), kind) : [];
        return { id: `${PREFIX}${kind}:${names.join(',')}`, moduleSideEffects: false };
      },
    },
    load: {
      filter: { id: /^\0nn-next-font/ },
      handler(id) {
        if (id === DATA) { // one copy of the table, shared by every importer's module
          const { rules, faces } = fontRules(buildCss(projectDir));
          return { code: `const rules = ${JSON.stringify(rules)}, faces = ${JSON.stringify(faces)};\nexport ${RUNTIME}`, moduleType: 'js' };
        }
        const [kind, names] = id.slice(PREFIX.length).split(':');
        const call = (name: string) => `(o) => nnFont(${JSON.stringify(kind)}, ${JSON.stringify(name)}, o)`;
        return {
          code: [`import { nnFont } from ${JSON.stringify(DATA)};`,
            kind === 'local' ? `export default ${call('')};` : names.split(',').filter(Boolean).map((n) => `export const ${n} = ${call(n)};`).join('\n')].join('\n'),
          moduleType: 'js',
        };
      },
    },
  };
}

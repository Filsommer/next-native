// `npm pack` of @next-native/core (package.json prepack / postpack / prepublishOnly). Not in the package.
//
// The repository runs the package's TypeScript as is (Node's type stripping; an app links the checkout). Node refuses
// to strip types under node_modules, so the tarball carries compiled JavaScript instead:
//
//   prepack   every .ts/.tsx of src/ and modules/ (tests aside) compiled beside its source by TypeScript (.js + .d.ts,
//             relative `.ts` imports rewritten to `.js`), the `.ts` paths the code names as strings rewritten too,
//             package.json's exports pointed at the .js / .d.ts, the docs the package links to copied into docs/ (links
//             re-pointed: shipped files relative, the rest to the repository on GitHub), stamp.json (bin/pack-stamp.mjs)
//   postpack  the tree as it was (.pack-state.json lists every file written and every original replaced)
//   prepublishOnly  refuses: npm re-reads package.json after postpack and would send the source manifest to the
//             registry. Publish the packed tarball itself.
//
// Public release from the final framework export, in packages/next-native:
//   node bin/prebuilt-pack.ts --out "$OUT"    # build the release assets and write prebuilt.json
//   npm pack --pack-destination "$OUT"        # includes the pins
// Upload $OUT/v<version>/*.tgz unchanged to https://github.com/Filsommer/next-native/releases/tag/v<version>.
// Verify anonymous downloads against the packed pins before npm publish "$OUT/next-native-core-<version>.tgz" --access public.
//
// package.json `files` keeps the raw .ts, tests and internal scripts out (npm pack --dry-run lists what ships).
//   node bin/pack.mjs prepack | postpack | prepublishOnly | check
// check: prepack into the tree, verify, postpack (what src/cli/test/package.test.ts runs).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageCommand } from '../src/cli/util/package-command.js';

const pkg = fileURLToPath(new URL('../', import.meta.url));
const repo = path.resolve(pkg, '../..');
const STATE = path.join(pkg, '.pack-state.json');
/** Where links to repository files that are not in the package go. */
export const REPO_URL = 'https://github.com/Filsommer/next-native';
export const REPO_BLOB = `${REPO_URL}/blob/main`;
/** Repository docs the package ships (repo path -> package path). README.md links to them. */
export const SHIPPED_DOCS = ['docs/COMPAT.md', 'docs/LIMITS.md', 'docs/HOW-IT-MAPS.md', 'docs/REFERENCE.md',
  ...fs.readdirSync(path.join(repo, 'docs/pages')).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/pages/${f}`),
  ...fs.readdirSync(path.join(repo, 'docs/guides')).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/guides/${f}`)];
/** Folders whose TypeScript ships compiled; test folders stay out (package.json files). */
const COMPILED_ROOTS = ['src', 'modules'];
const SKIP_DIRS = new Set(['test', 'test-fixtures', 'node_modules']);

const rel = (abs) => path.relative(pkg, abs).split(path.sep).join('/');
const abs = (r) => path.join(pkg, ...r.split('/'));

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p, out); } else out.push(p);
  }
  return out;
}

/** The package's TypeScript sources that ship compiled. */
export function tsSources() {
  return COMPILED_ROOTS.flatMap((d) => walk(abs(d))).filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts')).sort();
}

/**
 * The `npm pack` this hook runs under: prepack and postpack are two processes (node ← sh ← npm), npm is the one both
 * share. `check` runs both in this process.
 */
function packOwner() {
  if (process.env.NN_PACK_OWNER) return process.env.NN_PACK_OWNER;
  try {
    return execFileSync('ps', ['-o', 'ppid=', '-p', String(process.ppid)], { encoding: 'utf8' }).trim() || String(process.ppid);
  } catch {
    return String(process.ppid);
  }
}
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// ---- the overlay: every file written, every original replaced, so postpack (or the next prepack) undoes it all
function loadState() {
  return fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { created: [], replaced: {} };
}
function saveState(state) { fs.writeFileSync(STATE, `${JSON.stringify(state, null, 1)}\n`); }

function overlay(state) {
  return {
    create(file, content) {
      const r = rel(file);
      if (fs.existsSync(file) && !state.created.includes(r)) throw new Error(`pack: ${r} exists in the source tree (a compiled file would replace it)`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (!state.created.includes(r)) { state.created.push(r); saveState(state); }
      fs.writeFileSync(file, content);
    },
    replace(file, content) {
      const r = rel(file);
      if (state.created.includes(r)) { fs.writeFileSync(file, content); return; }
      if (!(r in state.replaced)) { state.replaced[r] = fs.readFileSync(file, 'utf8'); saveState(state); }
      fs.writeFileSync(file, content);
    },
  };
}

/** Undoes the overlay: our own pack's, or one whose npm is gone (a pack that crashed); never another live pack's. */
export function restore(owner = packOwner()) {
  if (!fs.existsSync(STATE)) return false;
  const state = loadState();
  if (state.owner && state.owner !== owner && alive(state.owner)) {
    throw new Error(`pack: another npm pack (pid ${state.owner}) is packing this folder (${rel(STATE)}): wait for it, never two at once`);
  }
  for (const [r, text] of Object.entries(state.replaced)) fs.writeFileSync(abs(r), text);
  const dirs = new Set();
  for (const r of state.created) {
    fs.rmSync(abs(r), { force: true });
    for (let d = path.dirname(abs(r)); d.startsWith(pkg) && d !== pkg.replace(/\/$/, ''); d = path.dirname(d)) dirs.add(d);
  }
  // folders the overlay made (docs/, docs/guides/) go when empty
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    try { fs.rmdirSync(d); } catch {}
  }
  fs.rmSync(STATE);
  return true;
}

// ---- TypeScript -> JavaScript + declarations
function compile(files, ov) {
  const ts = createRequire(path.join(pkg, 'package.json'))('typescript');
  const options = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'], types: ['node'], jsx: ts.JsxEmit.ReactJSX,
    allowImportingTsExtensions: true, rewriteRelativeImportExtensions: true, verbatimModuleSyntax: true, erasableSyntaxOnly: true,
    declaration: true, strict: true, skipLibCheck: true, noEmitOnError: false, newLine: ts.NewLineKind.LineFeed,
  };
  const program = ts.createProgram(files, options);
  const wanted = new Set(files.flatMap((f) => [f.replace(/\.tsx?$/, '.js'), f.replace(/\.tsx?$/, '.d.ts')]));
  const written = [];
  const result = program.emit(undefined, (file, text) => {
    const out = path.resolve(file);
    if (!wanted.has(out)) return;
    ov.create(out, text);
    written.push(out);
  });
  // Type errors do not stop the emit (tsc -p . --noEmit is the repository's check); a file not written does.
  const missing = [...wanted].filter((f) => !written.includes(f));
  if (result.emitSkipped || missing.length) throw new Error(`pack: TypeScript emitted no ${missing.slice(0, 5).map(rel).join(', ')}`);
  return written;
}

/**
 * `'…/x.ts'` string literals that name one of the package's compiled sources (relative to the file, or to the package
 * as `path.join(pkgDir, 'src/…/x.ts')` does) spelled `.js`: import specifiers TypeScript left (in .js sources, in
 * declarations) and the paths the code reads, hashes or imports at run time (`new URL('lottie.ts', import.meta.url)`).
 */
export function rewriteTsPaths(text, file, compiled) {
  return text.replace(/(['"`])([\w@./\-[\]()+]+?)\.(tsx?)\1/g, (m, q, stem, ext) => {
    const spec = `${stem}.${ext}`;
    if (spec.endsWith('.d.ts')) return m;
    const candidates = spec.startsWith('.') ? [path.resolve(path.dirname(file), spec)] : [path.resolve(path.dirname(file), spec), path.resolve(pkg, spec)];
    return candidates.some((c) => compiled.has(c)) ? `${q}${stem}.js${q}` : m;
  });
}

/**
 * Relative template literals that build a `.ts` / `.tsx` path (`../../modules/platform/${p}.ts`): rewriteTsPaths cannot
 * know which file they name, so in the installed package (no .ts) they name nothing. Spell each file as a literal.
 */
export function templatedTsPaths(text) {
  return text.match(/`\.{1,2}\/[^`]*\$\{[^`]*\.tsx?`/g) ?? [];
}

/**
 * Extensionless relative imports (`from './parts'`: the source is written for bundlers, and the apps of a checkout
 * type-check it without allowImportingTsExtensions) spelled `./parts.js` when they name a compiled source, so the
 * package's ES modules also load in Node (and declarations resolve under node16 module resolution).
 */
export function addJsExtensions(text, file, compiled) {
  return text.replace(/((?:\bfrom|\bimport)\s*\(?\s*)(['"])(\.{1,2}\/[^'"]*?)\2/g, (m, pre, q, spec) => {
    if (/\.[cm]?[jt]sx?$|\.json$|\.css$/.test(spec)) return m;
    const base = path.resolve(path.dirname(file), spec);
    for (const [src, out] of [['.ts', '.js'], ['.tsx', '.js'], ['/index.ts', '/index.js'], ['/index.tsx', '/index.js']]) {
      if (compiled.has(base + src)) return `${pre}${q}${spec}${out}${q}`;
    }
    return m;
  });
}

/** The .js/.mjs/.cjs that ship as written (src/runtime, shims, next.cjs): their `.ts` specifiers. */
function plainScripts() {
  return COMPILED_ROOTS.flatMap((d) => walk(abs(d))).filter((f) => /\.(m|c)?js$/.test(f));
}

// ---- package.json for the tarball
export function packManifest(manifest) {
  const point = (target, key) => {
    if (typeof target === 'string') {
      if (!/\.tsx?$/.test(target) || target.endsWith('.d.ts')) return target;
      return target.replace(/\.tsx?$/, key === 'types' ? '.d.ts' : '.js');
    }
    if (target && typeof target === 'object') return Object.fromEntries(Object.entries(target).map(([k, v]) => [k, point(v, k)]));
    return target;
  };
  const out = { ...manifest, exports: point(manifest.exports, '') };
  // the repository's scripts (tests, this file's hooks) mean nothing in an app: npm runs postpack from the manifest it
  // read before prepack
  delete out.scripts;
  delete out.devDependencies;
  return out;
}

// ---- docs: the package README links to GitHub. Other shipped files keep relative links.
/**
 * The markdown links of `text` (a file at repo path `fromRepo`, shipped at package path `fromPkg`) re-pointed for the
 * package: a target the package ships, relative to the file's place in the package; any other repository file, its
 * GitHub URL. The package README always links to GitHub. `shipped` maps repo paths to package paths.
 */
export function relink(text, fromRepo, fromPkg, shipped) {
  const fix = (target) => {
    if (/^([a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) return target;
    const [file, hash = ''] = target.split(/(?=#)/);
    if (!file) return target;
    const repoPath = path.posix.normalize(path.posix.join(path.posix.dirname(fromRepo), decodeURI(file)));
    if (repoPath.startsWith('..')) return target;
    // npm displays the package README outside the tarball. Other docs can link within it.
    const inPkg = fromPkg === 'README.md' ? null : shipped(repoPath);
    if (inPkg) {
      const r = path.posix.relative(path.posix.dirname(fromPkg), inPkg) || path.posix.basename(inPkg);
      return encodeURI(r) + hash;
    }
    const isDir = fs.existsSync(path.join(repo, repoPath)) && fs.statSync(path.join(repo, repoPath)).isDirectory();
    return `${REPO_URL}/${isDir ? 'tree' : 'blob'}/main/${encodeURI(repoPath)}${hash}`;
  };
  // [text](target) and [text](target "title"), outside code fences; reference definitions `[x]: target`
  let fence = false;
  // A local pack, like the public export, must never link to private evidence.
  const publicLinks = line => line.replace(/\[([^\]]+)\]\((?:\.\.\/|\.\/)*(?:docs\/)?(?:SPEC\.md|reports\/)[^)]*\)/gi, '$1');
  return text.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return line; }
    if (fence) return line;
    return publicLinks(line)
      .replace(/(\]\()(<[^>]+>|[^)\s]+)((?:\s+"[^"]*")?\))/g, (m, a, t, b) => a + (t.startsWith('<') ? `<${fix(t.slice(1, -1))}>` : fix(t)) + b)
      .replace(/^(\s*\[[^\]]+\]:\s+)(\S+)/, (m, a, t) => a + fix(t));
  }).join('\n');
}

/** repo path -> package path of every file a shipped doc may link to (null when the package does not ship it). */
function shippedMap(files) {
  const docs = new Map(SHIPPED_DOCS.map((d) => [d, d]));
  const prefix = path.posix.relative(repo, pkg).split(path.sep).join('/') + '/';
  return (repoPath) => {
    if (docs.has(repoPath)) return docs.get(repoPath);
    if (repoPath.startsWith(prefix)) {
      const p = repoPath.slice(prefix.length).replace(/\/$/, '');
      if (p === '' ) return null;
      if (files.has(p) || [...files].some((f) => f.startsWith(`${p}/`))) return p;
    }
    return null;
  };
}

/** The files `npm pack` takes (package.json files), as package paths. */
export function packList() {
  const out = execFileSync(...packageCommand('npm', ['pack', '--dry-run', '--json', '--ignore-scripts']), { cwd: pkg, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out)[0].files.map((f) => f.path);
}

export function prepack(owner = packOwner()) {
  restore(owner);
  const state = { owner, created: [], replaced: {} };
  saveState(state);
  const ov = overlay(state);
  try {
    const manifestFile = path.join(pkg, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const lockFile = path.join(pkg, 'prebuilt.json');
    if (fs.existsSync(lockFile)) {
      const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (lock.format !== 2 || lock.nextNative !== manifest.version) {
        throw new Error('Stale prebuilt.json. Rebuild release assets with bin/prebuilt-pack.ts or remove it for a source-only pack.');
      }
    }

    execFileSync(process.execPath, [path.join(pkg, 'bin/pack-stamp.mjs')], { stdio: 'inherit' });
    state.created.push('stamp.json');
    saveState(state);

    const sources = tsSources();
    const compiled = new Set(sources);
    const out = compile(sources, ov);
    for (const f of [...out, ...plainScripts()]) {
      const text = fs.readFileSync(f, 'utf8');
      const next = rewriteTsPaths(out.includes(f) ? addJsExtensions(text, f, compiled) : text, f, compiled);
      if (next === text) continue;
      if (out.includes(f)) ov.create(f, next); else ov.replace(f, next);
    }

    ov.replace(manifestFile, `${JSON.stringify(packManifest(manifest), null, 2)}\n`);

    // docs last: the links need the final file list
    for (const d of SHIPPED_DOCS) ov.create(abs(d), '');
    const files = new Set(packList());
    if (fs.existsSync(lockFile) && !files.has('prebuilt.json')) throw new Error('prebuilt.json missing from packed core');
    const shipped = shippedMap(files);
    for (const d of SHIPPED_DOCS) ov.create(abs(d), relink(fs.readFileSync(path.join(repo, d), 'utf8'), d, d, shipped));
    // every other markdown file the package ships (README.md, skill/, android/README.md): the same links
    const pkgPrefix = path.relative(repo, pkg).split(path.sep).join('/');
    for (const f of files) {
      if (!f.endsWith('.md') || SHIPPED_DOCS.includes(f)) continue;
      const text = fs.readFileSync(abs(f), 'utf8');
      const next = relink(text, `${pkgPrefix}/${f}`, f, shipped);
      if (next !== text) ov.replace(abs(f), next);
    }
    verify(compiled);
  } catch (e) {
    restore(owner);
    throw e;
  }
}

/** What would break an installed package: a compiled source's `.ts` path left in shipped code, a raw .ts shipped. */
export function verify(compiled = new Set(tsSources())) {
  const files = packList();
  const problems = [];
  for (const f of files) {
    if (/\.tsx?$/.test(f) && !f.endsWith('.d.ts')) problems.push(`${f}: TypeScript source in the package`);
    // the bin's .ts paths are its checkout branch (an installed package takes src/cli/main.js)
    if (!/\.(m|c)?js$|\.d\.ts$/.test(f) || f === 'bin/next-native.mjs') continue;
    const text = fs.readFileSync(abs(f), 'utf8');
    if (rewriteTsPaths(text, abs(f), compiled) !== text) problems.push(`${f}: names a .ts source of the package`);
    if (!f.endsWith('.d.ts')) for (const t of templatedTsPaths(text)) problems.push(`${f}: builds a .ts path from a template (${t}): name each file literally`);
    if (addJsExtensions(text, abs(f), compiled) !== text) problems.push(`${f}: imports a module without its extension (Node's ES modules need it)`);
  }
  if (problems.length) throw new Error(`pack: the package is not installable:\n  ${problems.join('\n  ')}`);
  return files;
}

const command = process.argv[2];
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1] === fileURLToPath(import.meta.url)) {
  if (command === 'prepack') prepack();
  else if (command === 'postpack') restore();
  else if (command === 'prepublishOnly') {
    console.error('@next-native/core: publish the packed tarball. Publishing this folder would send the source package.json to the registry.\n'
      + '  For public releases, run bin/prebuilt-pack.ts, pack core, then upload and verify the GitHub release assets.\n'
      + '  npm publish next-native-core-<version>.tgz --access public');
    process.exit(1);
  } else if (command === 'check') {
    const owner = String(process.pid);
    try { prepack(owner); console.log(`${verify().length} files`); } finally { restore(owner); }
  } else {
    console.error('usage: node bin/pack.mjs prepack | postpack | prepublishOnly | check');
    process.exit(2);
  }
}

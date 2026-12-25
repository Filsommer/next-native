// Packages with native code (SPEC §4.9.1): a dependency of the app that declares a `"next-native"` field in its
// package.json brings Swift / Kotlin modules, Info.plist keys, entitlements, an AndroidManifest fragment, Android
// resources, R8 rules and pinned Maven artifacts. Only the app's DIRECT dependencies (package.json `dependencies`) are
// built in, resolved as Node does (node_modules from the app's folder upwards: npm / yarn / bun workspaces hoist, pnpm links
// into the app's own node_modules). Declarative data only: no package code runs at build time.
//
//   "next-native": {
//     "abi": 1,                                          // optional; a newer one needs a newer next-native
//     "ios":     { "sources": "native/ios", "infoPlist": { "Key": value }, "entitlements": { "key": value },
//                  "frameworks": [{ "url": "https://…/X.xcframework.zip", "sha256": "…" }],  // or "file": a .zip or an .xcframework folder
//                  "resources": ["native/ios/Acme.bundle", "native/ios/Acme.xcassets"] },     // copied into the .app (catalogs compiled)
//     "android": { "sources": "native/android", "manifest": "native/android/AndroidManifest.xml",
//                  "resources": "native/android/res", "proguard": "native/android/rules.pro",
//                  "maven": [{ "url": "https://…/x-1.0.jar", "sha256": "…" }] }   // or "file": "libs/x.jar"; or a JSON file of that list
//   }                                                // (an .aar's res, manifest, R8 rules, jni libs and assets join the app)
//
// The app's own package.json may carry the same field (no "sources": its native/ios and native/android folders are found
// already): its frameworks, resources, artifacts… are taken as a package's, owned by "<name> (the app)".
//
// Conflicts (two packages, the app's config or the shell setting one Info.plist key, entitlement or manifest element
// differently; two modules with one name), a missing file and an unknown field are errors naming the package.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const NATIVE_PACKAGE_ABI = 1;

export interface MavenArtifact {
  /** the cached file's name (from the URL or file) */
  name: string;
  url?: string;
  /** absolute path of a jar / aar shipped in the package */
  file?: string;
  sha256: string;
}

export interface NativePackage {
  name: string;
  version: string;
  /** the package's folder (real path) */
  dir: string;
  /** the app's own field (its package.json), not a dependency's */
  app?: boolean;
  ios: { sources: string | null; infoPlist: Record<string, unknown>; entitlements: Record<string, unknown>; frameworks: MavenArtifact[]; resources: string[] };
  android: { sources: string | null; manifest: string | null; resources: string | null; proguard: string | null; maven: MavenArtifact[] };
}

const FIELDS: Record<string, string[]> = {
  '': ['abi', 'ios', 'android'],
  ios: ['sources', 'infoPlist', 'entitlements', 'frameworks', 'resources'],
  android: ['sources', 'manifest', 'resources', 'proguard', 'maven'],
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The package folder Node would resolve `name` to from `fromDir` (node_modules upwards), or null. */
export function resolvePackageDir(name: string, fromDir: string): string | null {
  for (let d = path.resolve(fromDir); ; d = path.dirname(d)) {
    const candidate = path.join(d, 'node_modules', name, 'package.json');
    if (fs.existsSync(candidate)) return fs.realpathSync(path.dirname(candidate));
    if (path.dirname(d) === d) return null;
  }
}

function readJSON(file: string): Record<string, unknown> {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(v) ? v : {};
  } catch {
    return {};
  }
}

const memo = new Map<string, { stamp: string; files: string[]; filesStamp: string; pkgs: NativePackage[] }>();
const stampOf = (file: string) => { try { const st = fs.statSync(file); return `${file}:${st.mtimeMs}:${st.size}`; } catch { return `${file}:-`; } };

/** The files a parsed field read or checked besides package.json: an `android.maven` / `ios.frameworks` list kept in a
 *  JSON file, and every path it names (a deleted or replaced one is seen). */
function fieldFiles(k: NativePackage, field: unknown): string[] {
  const lists = isObject(field) ? [[field.android, 'maven'], [field.ios, 'frameworks']] as const : [];
  return [
    ...lists.flatMap(([sec, key]) => (isObject(sec) && typeof sec[key] === 'string' ? [path.resolve(k.dir, sec[key] as string)] : [])),
    k.ios.sources, k.android.sources, k.android.manifest, k.android.resources, k.android.proguard, ...k.ios.resources,
    ...[...k.ios.frameworks, ...k.android.maven].map((a) => a.file),
  ].filter((f): f is string => !!f);
}

/** The app's direct dependencies that declare native code, by name (an uninstalled dependency is skipped), after the
 *  app's own field when it has one. Kept per app while no package.json involved, list file or named path changes
 *  (builds call it often). */
export function nativePackages(projectDir: string): NativePackage[] {
  const appJson = path.join(projectDir, 'package.json');
  const app = readJSON(appJson);
  const deps = isObject(app.dependencies) ? app.dependencies : {};
  const dirs = Object.keys(deps).sort().map((name) => [name, resolvePackageDir(name, projectDir)] as const).filter((d): d is [string, string] => !!d[1]);
  const stamp = [appJson, ...dirs.map(([, d]) => path.join(d, 'package.json'))].map(stampOf).join('\n');
  const hit = memo.get(projectDir);
  if (hit?.stamp === stamp && hit.filesStamp === hit.files.map(stampOf).join('\n')) return hit.pkgs;
  const out: NativePackage[] = [];
  const files: string[] = [];
  if (app['next-native'] !== undefined) {
    const name = `${typeof app.name === 'string' && app.name ? app.name : path.basename(projectDir)} (the app)`;
    if (isObject(app['next-native']) && [app['next-native'].ios, app['next-native'].android].some((s) => isObject(s) && s.sources !== undefined))
      throw new Error(`${name}: package.json "next-native": no "sources" in the app's own field (its native/ios and native/android folders are found already)`);
    out.push({ ...parseNativeField(name, String(app.version ?? ''), fs.realpathSync(projectDir), app['next-native']), app: true });
    files.push(...fieldFiles(out[0], app['next-native']));
  }
  for (const [name, dir] of dirs) {
    const pkg = readJSON(path.join(dir, 'package.json'));
    if (pkg['next-native'] === undefined) continue;
    out.push(parseNativeField(name, String(pkg.version ?? ''), dir, pkg['next-native']));
    files.push(...fieldFiles(out.at(-1)!, pkg['next-native']));
  }
  memo.set(projectDir, { stamp, files, filesStamp: files.map(stampOf).join('\n'), pkgs: out });
  return out;
}

/** devDependencies with a `"next-native"` field (not built in: `doctor` says to move them). */
export function nativeDevDependencies(projectDir: string): string[] {
  const deps = readJSON(path.join(projectDir, 'package.json')).devDependencies;
  if (!isObject(deps)) return [];
  return Object.keys(deps).sort().filter((name) => {
    const dir = resolvePackageDir(name, projectDir);
    return dir && readJSON(path.join(dir, 'package.json'))['next-native'] !== undefined;
  });
}

/** Diagnostics only. Follow installed runtime dependencies breadth first so a package reached
 *  through several wrappers gets one short, deterministic path. Never load code or link it. */
export function indirectNativeDependencies(projectDir: string, dev: string[]): string[] {
  const app = fs.realpathSync(projectDir);
  const seen = new Set([app]);
  const direct = new Map<string, Set<unknown>>();
  const warnings: string[] = [];
  function dependencies(pkg: Record<string, unknown>) {
    if (!isObject(pkg.dependencies)) return [];
    const optional = pkg.optionalDependencies;
    return Object.keys(pkg.dependencies).filter(name =>
      /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/.test(name) &&
      !(isObject(optional) && Object.hasOwn(optional, name))).sort();
  }
  const queue = [{ dir: app, via: '', names: dependencies(readJSON(path.join(app, 'package.json'))) }];
  for (const { dir, via, names } of queue) {
    for (const name of names) {
      let dep: string | null;
      try { dep = resolvePackageDir(name, dir); } catch { continue; }
      if (!dep || seen.has(dep)) continue;
      seen.add(dep);
      const chain = via ? `${via} → ${name}` : name;
      const child = readJSON(path.join(dep, 'package.json'));
      queue.push({ dir: dep, via: chain, names: dependencies(child) });
      if (child['next-native'] === undefined) continue;
      const id = typeof child.name === 'string' ? child.name : name;
      const versions = direct.get(id);
      if (!via) {
        if (versions) versions.add(child.version);
        else direct.set(id, new Set([child.version]));
      } else if (versions) {
        if (!versions.has(child.version)) warnings.push(`${chain} uses another version of a native package. Align it with the app dependency.`);
      } else if (!dev.includes(name)) {
        warnings.push(`${chain} has native code that the app does not build. If you need it, add ${name} to the app's "dependencies".`);
      }
    }
  }
  return warnings;
}

/** One package's field, checked (`dir`: the package's folder). */
export function parseNativeField(name: string, version: string, dir: string, field: unknown): NativePackage {
  const fail = (msg: string): never => { throw new Error(`${name}: package.json "next-native": ${msg}`); };
  const known = (o: Record<string, unknown>, where: string) => {
    for (const k of Object.keys(o)) if (!FIELDS[where].includes(k)) fail(`unknown field "${where ? `${where}.` : ''}${k}" (known: ${FIELDS[where].join(', ')})`);
  };
  if (!isObject(field)) fail('must be an object, e.g. {"ios": {"sources": "native/ios"}}');
  const f = field as Record<string, unknown>;
  known(f, '');
  if (f.abi !== undefined && (typeof f.abi !== 'number' || !Number.isInteger(f.abi) || f.abi < 1)) fail('"abi" must be a whole number');
  if (typeof f.abi === 'number' && f.abi > NATIVE_PACKAGE_ABI) fail(`abi ${f.abi} needs a newer next-native (this one reads abi ${NATIVE_PACKAGE_ABI})`);
  const section = (k: 'ios' | 'android') => {
    if (f[k] === undefined) return {};
    if (!isObject(f[k])) fail(`"${k}" must be an object`);
    known(f[k] as Record<string, unknown>, k);
    return f[k] as Record<string, unknown>;
  };
  const ios = section('ios'), android = section('android');
  /** a path inside the package that exists (a folder or a file) */
  const file = (v: unknown, key: string, kind: 'dir' | 'file'): string | null => {
    if (v === undefined) return null;
    if (typeof v !== 'string' || !v) return fail(`"${key}" must be a path inside the package`);
    const abs = path.resolve(dir, v as string);
    if (path.relative(dir, abs).startsWith('..') || path.isAbsolute(v as string)) fail(`"${key}": ${v} is outside the package`);
    if (!fs.existsSync(abs)) fail(`"${key}": ${v} does not exist in ${dir}`);
    // (a symlink inside the package pointing out of it: its target is outside too)
    if (path.relative(fs.realpathSync(dir), fs.realpathSync(abs)).startsWith('..')) fail(`"${key}": ${v} is outside the package (a symlink)`);
    if (fs.statSync(abs).isDirectory() !== (kind === 'dir')) fail(`"${key}": ${v} must be a ${kind === 'dir' ? 'folder' : 'file'}`);
    return abs;
  };
  /** a path inside the package that exists, a file or a folder */
  const anyPath = (v: unknown, key: string): string => file(v, key, fs.existsSync(path.resolve(dir, String(v))) && fs.statSync(path.resolve(dir, String(v))).isDirectory() ? 'dir' : 'file')!;
  /** "ios.resources": a path or a list of them (files, folders, .bundle, .xcassets), each copied into the .app by name */
  const resources = (v: unknown): string[] => {
    if (v === undefined) return [];
    const list = typeof v === 'string' ? [v] : v;
    if (!Array.isArray(list) || !list.length) return fail('"ios.resources" must be a path or a list of paths inside the package');
    const out = list.map((r, i) => anyPath(r, `ios.resources[${i}]`));
    for (const [i, r] of out.entries()) {
      const j = out.findIndex((o) => path.basename(o) === path.basename(r));
      if (j !== i) fail(`"ios.resources": ${list[j]} and ${list[i]} have one name in the app (${path.basename(r)})`);
    }
    return out;
  };
  const dict = (v: unknown, key: string): Record<string, unknown> => {
    if (v === undefined) return {};
    if (!isObject(v)) fail(`"${key}" must be an object of keys and values`);
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!plistValue(x)) fail(`"${key}.${k}": only strings, numbers, booleans, arrays and objects`);
    return v as Record<string, unknown>;
  };
  return {
    name, version, dir,
    ios: {
      sources: file(ios.sources, 'ios.sources', 'dir'), infoPlist: dict(ios.infoPlist, 'ios.infoPlist'), entitlements: dict(ios.entitlements, 'ios.entitlements'),
      frameworks: pinned(ios.frameworks, 'ios.frameworks', 'an .xcframework (zipped)', /\.zip$/, /\.(zip|xcframework)$/, fail, (v, k) => anyPath(v, k)),
      resources: resources(ios.resources),
    },
    android: {
      sources: file(android.sources, 'android.sources', 'dir'),
      manifest: file(android.manifest, 'android.manifest', 'file'),
      resources: file(android.resources, 'android.resources', 'dir'),
      proguard: file(android.proguard, 'android.proguard', 'file'),
      maven: pinned(android.maven, 'android.maven', 'a .jar or .aar', /\.(jar|aar)$/, /\.(jar|aar)$/, fail, (v, k) => file(v, k, 'file')),
    },
  };
}

/** A pinned list (`android.maven`, `ios.frameworks`): [{url | file, sha256}] or a JSON file with one. A `file` that is a
 *  folder (an .xcframework) is pinned by its tree's SHA-256 (treeSha256). */
function pinned(v: unknown, key: string, what: string, urlExt: RegExp, fileExt: RegExp, fail: (m: string) => never,
  file: (v: unknown, key: string) => string | null): MavenArtifact[] {
  if (v === undefined) return [];
  let list = v;
  if (typeof v === 'string') { // a JSON file with the list
    const f = file(v, key)!;
    try { list = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { fail(`"${key}": ${v}: ${(e as Error).message}`); }
  }
  if (!Array.isArray(list)) return fail(`"${key}" must be a list of {"url" | "file", "sha256"} (or a JSON file with one)`);
  return list.map((a, i) => {
    const at = `"${key}"[${i}]`;
    if (!isObject(a)) fail(`${at} must be an object`);
    for (const k of Object.keys(a)) if (!['url', 'file', 'sha256'].includes(k)) fail(`${at}: unknown field "${k}" (known: url, file, sha256)`);
    if (typeof a.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256)) fail(`${at}: "sha256" must be the artifact's SHA-256 (64 lowercase hex digits)`);
    if ((a.url === undefined) === (a.file === undefined)) fail(`${at}: give "url" or "file"`);
    if (a.url !== undefined && (typeof a.url !== 'string' || !/^https:\/\/.+/.test(a.url) || !urlExt.test(new URL(a.url).pathname))) fail(`${at}: "url" must be an https URL of ${what}`);
    const local = a.file === undefined ? undefined : file(a.file, `${at}.file`)!;
    if (local && !fileExt.test(local)) fail(`${at}: "file" must be ${what}`);
    return { name: path.basename(local ?? new URL(a.url as string).pathname), sha256: a.sha256 as string, ...(local ? { file: local } : { url: a.url as string }) };
  });
}

/** A folder's SHA-256 (an .xcframework shipped unzipped): over each file's relative path and bytes and each symlink's
 *  target, in path order (\`shasum\` of a zip would change with the zip tool). */
export function treeSha256(dir: string): string {
  const h = createHash('sha256');
  const entries = (fs.readdirSync(dir, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .map((e) => ({ e, rel: path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/') }))
    .filter(({ e }) => e.isFile() || e.isSymbolicLink()).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  for (const { e, rel } of entries) {
    const abs = path.join(dir, rel);
    h.update(`${rel}\0${e.isSymbolicLink() ? `-> ${fs.readlinkSync(abs)}` : createHash('sha256').update(fs.readFileSync(abs)).digest('hex')}\n`);
  }
  return h.digest('hex');
}

/** A file's or folder's SHA-256 (treeSha256 for a folder). */
export const sha256Of = (p: string) => (fs.statSync(p).isDirectory() ? treeSha256(p) : createHash('sha256').update(fs.readFileSync(p)).digest('hex'));

const plistValue = (v: unknown): boolean =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) ||
  (Array.isArray(v) && v.every(plistValue)) || (isObject(v) && Object.values(v).every(plistValue));

// ---- merging --------------------------------------------------------------------------------------------------------

/** Keys from several packages into one dictionary; a key two of them (or `taken`: the shell, the app's config) set
 *  differently is an error naming both. */
export function mergeKeys(what: string, pkgs: { name: string; values: Record<string, unknown> }[], taken: Record<string, string> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const by: Record<string, string> = {};
  for (const { name, values } of pkgs) {
    for (const [k, v] of Object.entries(values)) {
      if (taken[k]) throw new Error(`${name}: ${what} key "${k}" is already set by ${taken[k]}`);
      if (k in out && JSON.stringify(out[k]) !== JSON.stringify(v)) throw new Error(`${what} key "${k}": ${by[k]} sets ${JSON.stringify(out[k])}, ${name} sets ${JSON.stringify(v)}`);
      out[k] = v;
      by[k] ??= name;
    }
  }
  return out;
}

/** The Maven artifacts of several owners (packages; the Lottie splash first), each linked once: the same SHA-256 again
 *  is dropped (two packages that pin one library), one file name with two SHA-256 values (two versions of it) is an
 *  error naming both owners (R8 would stop on classes defined twice). */
export function mergeArtifacts(owners: { name: string; artifacts: MavenArtifact[] }[]): { owner: string; artifact: MavenArtifact }[] {
  const out: { owner: string; artifact: MavenArtifact }[] = [];
  for (const { name, artifacts } of owners) {
    for (const a of artifacts) {
      const same = out.find((o) => o.artifact.name === a.name && o.artifact.sha256 !== a.sha256);
      if (same) throw new Error(`Maven artifact ${a.name}: ${same.owner} pins SHA-256 ${same.artifact.sha256}, ${name} pins ${a.sha256} (two builds of one file: pin the same one)`);
      if (!out.some((o) => o.artifact.sha256 === a.sha256)) out.push({ owner: name, artifact: a });
    }
  }
  return out;
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A JSON value as property-list XML (keys of objects in their order). */
export function plistXml(v: unknown): string {
  if (typeof v === 'string') return `<string>${xml(v)}</string>`;
  if (typeof v === 'boolean') return v ? '<true/>' : '<false/>';
  if (typeof v === 'number') return Number.isSafeInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`; // 1e21: a real
  if (Array.isArray(v)) return `<array>${v.map(plistXml).join('')}</array>`;
  return `<dict>${Object.entries(v as Record<string, unknown>).map(([k, x]) => `<key>${xml(k)}</key>${plistXml(x)}`).join('')}</dict>`;
}

/** `<key>…</key><value/>` entries of a dictionary (for Info.plist.in's placeholder). */
export const plistEntries = (d: Record<string, unknown>) => Object.entries(d).map(([k, v]) => `<key>${xml(k)}</key>${plistXml(v)}`).join('');

/** An entitlements file. */
export const entitlementsPlist = (d: Record<string, unknown>) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plistXml(d)}\n</plist>\n`;

// ---- Android manifest fragments ---------------------------------------------------------------------------------------

export interface ManifestElement { tag: string; name: string | null; text: string }

/** The top-level elements of an XML body (comments dropped). Not well-formed XML throws, naming the line (aapt2 would
 *  stop the build at the merged manifest's): a close tag that does not match, a raw `&` or `<`, an unquoted or a
 *  repeated attribute, an element left open. */
export function xmlChildren(body: string): ManifestElement[] {
  const blank = (s: string) => s.replace(/[^\n]/g, ''); // (keeps line numbers)
  const src = body.replace(/<!--[\s\S]*?-->/g, blank).replace(/<\?[\s\S]*?\?>/g, blank);
  const line = (i: number) => src.slice(0, i).split('\n').length;
  const fail = (i: number, m: string): never => { throw new Error(`line ${line(i)}: ${m}`); };
  const raw = (s: string, i: number) => {
    if (s.includes('<')) fail(i, 'a raw "<" (write &lt;)');
    if (/&(?!(?:[A-Za-z_][\w.-]*|#\d+|#x[\da-fA-F]+);)/.test(s)) fail(i, 'a raw "&" (write &amp;)');
  };
  const out: ManifestElement[] = [];
  const tag = /<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  const open: string[] = [];
  let start = 0, last = 0;
  for (let m; (m = tag.exec(src)); ) {
    const [all, close, name, attrs, self] = m;
    raw(src.slice(last, m.index), last);
    last = m.index + all.length;
    if (close) {
      if (attrs.trim() || self) fail(m.index, `</${name}> with attributes`);
      if (!open.length) fail(m.index, `unexpected </${name}>`);
      if (open[open.length - 1] !== name) fail(m.index, `</${name}> closes <${open[open.length - 1]}>`);
      open.pop();
    } else {
      const seen = new Set<string>();
      const rest = attrs.replace(/\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, n: string, a?: string, b?: string) => {
        if (seen.has(n)) fail(m!.index, `<${name}> has ${n} twice`);
        seen.add(n); raw(a ?? b ?? '', m!.index);
        return '';
      });
      if (rest.trim()) fail(m.index, `<${name}>: "${rest.trim().slice(0, 40)}" is not an attribute (name="value")`);
      if (!open.length) start = m.index;
      if (!self) open.push(name);
    }
    if (!open.length) {
      const text = src.slice(start, m.index + all.length);
      const head = /^<[\w:.-]+((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/.exec(text)![1];
      const nameAttr = /\sandroid:name\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(head);
      out.push({ tag: /^<([\w:.-]+)/.exec(text)![1], name: nameAttr ? (nameAttr[1] ?? nameAttr[2]) : null, text });
    }
  }
  raw(src.slice(last), last);
  if (open.length) throw new Error(`an element is not closed (<${open[open.length - 1]}>)`);
  return out;
}

/** A package's manifest fragment (`<manifest>` with permissions, features, queries and an `<application>` whose
 *  children join the shell's), `${applicationId}` filled in. */
export function manifestFragment(pkg: string, file: string, applicationId: string): { top: ManifestElement[]; application: ManifestElement[] } {
  const fail = (m: string): never => { throw new Error(`${pkg}: "android.manifest" ${path.basename(file)}: ${m}`); };
  const text = fs.readFileSync(file, 'utf8').replace(/\$\{applicationId\}/g, applicationId);
  let root: ManifestElement[];
  try { root = xmlChildren(text); } catch (e) { return fail((e as Error).message); }
  if (root.length !== 1 || root[0].tag !== 'manifest') fail('must be one <manifest> element');
  const inner = (el: ManifestElement) => el.text.replace(/^<[^>]*>/, '').replace(/<\/[\w:.-]+>\s*$/, '');
  const top: ManifestElement[] = [], application: ManifestElement[] = [];
  for (const el of xmlChildren(/\/>\s*$/.test(root[0].text) ? '' : inner(root[0]))) {
    if (el.tag === 'application') {
      if (/^<application\s+[^>]*\w/.test(el.text)) fail('attributes on <application> are not supported (only its children join the shell\'s)');
      application.push(...(/\/>\s*$/.test(el.text) ? [] : xmlChildren(inner(el))));
    } else if (['uses-permission', 'uses-permission-sdk-23', 'uses-feature', 'permission', 'queries'].includes(el.tag)) top.push(el);
    else fail(`<${el.tag}> is not supported here (uses-permission, uses-feature, permission, queries, application)`);
  }
  return { top, application };
}

/** An `.aar`'s AndroidManifest.xml as a fragment (as Gradle's manifest merger takes a library's): its permissions,
 *  features and queries, its `<application>`'s children with relative class names made full (`.X` → `<package>.X`),
 *  `${applicationId}` filled; `tools:` attributes and the merger-only elements (`<uses-sdk>`, `<supports-screens>`…)
 *  dropped, an element marked `tools:node="remove"` too. A `minSdkVersion` above the app's is an error. `package`: the
 *  library's (its R class). */
export function aarManifestFragment(owner: string, label: string, text: string, applicationId: string, minSdk: number): { package: string | null; top: ManifestElement[]; application: ManifestElement[] } {
  const fail = (m: string): never => { throw new Error(`${owner}: ${label}: AndroidManifest.xml: ${m}`); };
  let src = text.replace(/<!--[\s\S]*?-->/g, '').replace(/\$\{applicationId\}/g, applicationId);
  const pkg = /<manifest\b[^>]*\spackage\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(src);
  const library = pkg ? (pkg[1] ?? pkg[2]) : null;
  const min = /<uses-sdk\b[^>]*android:minSdkVersion\s*=\s*["'](\d+)["']/.exec(src);
  if (min && Number(min[1]) > minSdk) fail(`needs minSdk ${min[1]}, the app's is ${minSdk} (android.minSdk in next-native.config.json)`);
  // tools:node="remove" elements out, then every tools: attribute and the namespace itself
  src = src.replace(/<([\w:.-]+)\b[^>]*\stools:node\s*=\s*["']remove["'][^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/g, '')
    .replace(/\s(?:tools:[\w-]+|xmlns:tools)\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
  let root: ManifestElement[];
  try { root = xmlChildren(src); } catch (e) { return fail((e as Error).message); }
  if (root.length !== 1 || root[0].tag !== 'manifest') fail('must be one <manifest> element');
  const inner = (el: ManifestElement) => el.text.replace(/^<[^>]*>/, '').replace(/<\/[\w:.-]+>\s*$/, '');
  const full = (el: ManifestElement): ManifestElement => {
    if (!library || !el.name || !['activity', 'activity-alias', 'service', 'receiver', 'provider'].includes(el.tag) || el.name.includes('.') && !el.name.startsWith('.')) return el;
    const name = el.name.startsWith('.') ? `${library}${el.name}` : `${library}.${el.name}`;
    return { ...el, name, text: el.text.replace(/(\sandroid:name\s*=\s*)(["'])[^"']*\2/, `$1"${name}"`) };
  };
  const top: ManifestElement[] = [], application: ManifestElement[] = [];
  for (const el of xmlChildren(/\/>\s*$/.test(root[0].text) ? '' : inner(root[0]))) {
    if (el.tag === 'application') application.push(...(/\/>\s*$/.test(el.text) ? [] : xmlChildren(inner(el)).map(full)));
    else if (['uses-permission', 'uses-permission-sdk-23', 'uses-feature', 'permission', 'permission-group', 'queries'].includes(el.tag)) top.push(el);
    // uses-sdk, supports-screens, compatible-screens, instrumentation, uses-configuration…: the merger's, not the app's
  }
  return { package: library, top, application };
}

const normXml = (t: string) => t.replace(/\s+/g, ' ').replace(/\s*(\/?>)/g, '$1').trim();

/** Two declarations of one element (tag + android:name) as Gradle's manifest merger joins them: the attributes of both
 *  (one attribute with two values: null, a conflict) and the children of both, a child both have joined the same way.
 *  Firebase's libraries each declare ComponentDiscoveryService with their own `<meta-data>` registrars. */
function joinElements(a: string, b: string): string | null {
  const head = (t: string) => /^<([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/.exec(t)!;
  const [ha, hb] = [head(a), head(b)];
  const attrs = new Map<string, string>();
  for (const h of [ha, hb]) {
    for (const m of h[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const v = m[2] ?? m[3];
      if (attrs.has(m[1]) && attrs.get(m[1]) !== v) return null;
      attrs.set(m[1], v);
    }
  }
  const kids = (t: string, h: RegExpExecArray) => (h[3] ? [] : xmlChildren(t.slice(h[0].length).replace(/<\/[\w:.-]+>\s*$/, '')));
  const out: ManifestElement[] = kids(a, ha);
  for (const el of kids(b, hb)) {
    const i = out.findIndex((o) => o.tag === el.tag && (el.name ? o.name === el.name : normXml(o.text) === normXml(el.text)));
    if (i < 0) { out.push(el); continue; }
    if (normXml(out[i].text) === normXml(el.text)) continue;
    const joined = joinElements(out[i].text, el.text);
    if (joined == null) return null;
    out[i] = { ...out[i], text: joined };
  }
  // (a value written in single quotes may hold a raw `"`)
  const start = `<${ha[1]}${[...attrs].map(([k, v]) => ` ${k}="${v.replace(/"/g, '&quot;')}"`).join('')}`;
  return out.length ? `${start}>${out.map((o) => `\n      ${o.text.trim()}`).join('')}\n    </${ha[1]}>` : `${start} />`;
}

/** Several packages' fragments as the shell's manifest takes them: identical elements once, two declarations of one
 *  element (tag + android:name) joined (joinElements: attributes and children of both), an attribute two of them set
 *  differently an error; permissions the shell declares already (`shell`) dropped. */
export function mergeManifests(frags: { pkg: string; top: ManifestElement[]; application: ManifestElement[] }[], shell: string[] = []): { top: string; application: string } {
  const pick = (part: 'top' | 'application') => {
    const seen = new Map<string, { text: string; pkg: string; at: number }>();
    const out: string[] = [];
    for (const f of frags) {
      for (const el of f[part]) {
        if (el.tag.startsWith('uses-permission') && el.name && shell.includes(el.name)) continue;
        const key = el.name ? `${el.tag} ${el.name}` : `${el.tag} ${normXml(el.text)}`;
        const prev = seen.get(key);
        if (prev && prev.text === normXml(el.text)) continue;
        if (prev) {
          const joined = joinElements(out[prev.at], el.text.trim());
          if (joined == null) throw new Error(`AndroidManifest <${el.tag} android:name="${el.name}">: ${prev.pkg} and ${f.pkg} declare it differently`);
          out[prev.at] = joined;
          seen.set(key, { ...prev, text: normXml(joined), pkg: `${prev.pkg} and ${f.pkg}` });
          continue;
        }
        seen.set(key, { text: normXml(el.text), pkg: f.pkg, at: out.length });
        out.push(el.text.trim());
      }
    }
    return out;
  };
  const top = pick('top'), application = pick('application');
  return { top: top.map((t) => `\n  ${t}`).join(''), application: application.map((t) => `    ${t}\n`).join('') };
}

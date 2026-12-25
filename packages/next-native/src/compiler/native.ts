// Native modules and overrides (SPEC §4.9): find the Swift types by regex and generate NNGenerated.swift.
//   modules:   packages/next-native/modules/*/ios/*.swift and <project>/native/ios/**/*.swift, types conforming to NNModule
//   overrides: <name>.ios.swift beside <name>.tsx|jsx, a type conforming to NNSwiftUIComponent / NNUIKitComponent
//   tab bar:   one type conforming to NNTabBarCustomizing (Kotlin: a class implementing it), the app's code on the system
//              tab bar, in the same files as modules; two are an error naming both
//   packages:  the Swift / Kotlin sources of the app's direct dependencies with a "next-native" field (native-packages.ts),
//              their modules registered as the app's (a module name used twice is an error naming both owners)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleKey } from './client-modules.ts';
import { moduleRoot } from './next-config.ts';
import { nativePackages } from './native-packages.ts';
import { androidTargets, iosTargets } from './extension-targets.ts';
import type { NativeUse } from './native-use.ts';

export interface NativeDiscovery {
  modules: { name: string; swiftType: string; file: string }[];
  overrides: { modulePath: string; swiftType: string; kind: 'swiftui' | 'uikit'; file: string }[];
  /** module types that also conform to NNAppHooks (in their declaration or an extension): only then does the app
   *  delegate get the remote-notification forwarders (generateRegistration) */
  appHooks?: string[];
  /** the app's code on the system tab bar (NNTabBarCustomizing) */
  tabBar?: { swiftType: string; file: string };
  /** every Swift source to compile into the app besides the runtime (absolute paths) */
  swiftFiles: string[];
}

const PACKAGE_MODULES = fileURLToPath(new URL('../../modules/', import.meta.url));
const SKIP_DIRS = new Set(['node_modules']);
// `final class CameraModule: NSObject, NNModule {` / `struct PlatformBadge: NNSwiftUIComponent {`
// attributes on the declaration's line count too: `@objc final class …`, `@MainActor struct …` (error-dx-audit: missed silently)
const TYPE_DECL = /^\s*(?:@\w+(?:\([^)\n]*\))?\s+)*(?:(?:public|internal|final|open)\s+)*(?:class|struct)\s+(\w+)\s*:\s*([^{]+)\{/gm;
// `extension AcmeModule: NNAppHooks {`
const EXTENSION_DECL = /^\s*(?:(?:public|internal)\s+)?extension\s+(\w+)\s*:\s*([^{]+)\{/gm;
const MODULE_NAME = /static\s+(?:let|var)\s+moduleName\s*(?::\s*String\s*)?(?:=\s*|\{\s*(?:return\s+)?)"([^"]+)"/;
// moduleNameOf's tokens in a type's body: a moduleName, a string literal (its braces skipped) or a brace
const BODY_TOKEN = new RegExp(String.raw`${MODULE_NAME.source}|"(?:\\.|[^"\\\n])*"|[{}]`, 'g');
const STRING_OR_COMMENT = /"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const CLIENT_EXT = ['.tsx', '.jsx', '.ts', '.js'];

function swiftFilesIn(dir: string, recursive: boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => e.isFile() && e.name.endsWith('.swift'))
    .map((e) => path.join(e.parentPath, e.name));
}

function typesConformingTo(source: string, protocols: string[]): { type: string; protocol: string }[] {
  const out: { type: string; protocol: string }[] = [];
  for (const m of source.matchAll(TYPE_DECL)) {
    const conformances = m[2].split(',').map((s) => s.trim());
    const protocol = protocols.find((p) => conformances.includes(p));
    if (protocol) out.push({ type: m[1], protocol });
  }
  return out;
}

/** A module type's `moduleName`: in its own declaration or an extension of it in the same file (several modules may
 *  share a file, each with its own name), at the type's own nesting level (braces matched: a nested enum's
 *  `static let` is not the module's), else the type's name minus "Module". */
function moduleNameOf(src: string, type: string): string {
  const code = src.replace(STRING_OR_COMMENT, (t) => (t[0] === '"' ? t : t.replace(/[^\n]/g, ' ')));
  for (const d of code.matchAll(new RegExp(String.raw`\b(?:class|struct|enum|actor|extension)\s+${type}\b[^{]*\{`, 'g'))) {
    const tokens = new RegExp(BODY_TOKEN.source, 'g');
    tokens.lastIndex = d.index + d[0].length;
    let depth = 1;
    for (let t; depth > 0 && (t = tokens.exec(code)); ) {
      if (t[1] !== undefined) {
        if (depth === 1) return t[1];
        if (t[0].includes('{')) depth++; // a nested computed moduleName's own brace
      } else if (t[0] === '{') depth++;
      else if (t[0] === '}') depth--;
    }
  }
  return type.replace(/Module$/, '');
}

/** `<name>.ios.swift` files of the app and of its packages with native code (their folders, node_modules skipped). */
function findOverrideFiles(projectDir: string, pkgDirs: string[] = []): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ios.swift')) out.push(p);
    }
  };
  for (const d of [projectDir, ...pkgDirs]) walk(d);
  return [...new Set(out)];
}

/** Who brought a native source file: a package's name, "the app" or "next-native" (for errors). */
function owners(projectDir: string, pkgs: { name: string; dir: string | null }[]) {
  return (file: string) => pkgs.find((p) => p.dir && !path.relative(p.dir, file).startsWith('..'))?.name
    ?? (path.relative(PACKAGE_MODULES, file).startsWith('..') ? 'the app' : 'next-native');
}

/** Two modules with one name (any case: JS's hasNative ignores it) are an error naming both. */
function uniqueModuleNames(modules: { name: string; file: string }[], owner: (file: string) => string) {
  const seen = new Map<string, { name: string; file: string }>();
  for (const m of modules) {
    const prev = seen.get(m.name.toLowerCase());
    if (prev && prev.file !== m.file) throw new Error(`native module "${m.name}" is declared twice: by ${owner(prev.file)} (${prev.file}) and by ${owner(m.file)} (${m.file})`);
    seen.set(m.name.toLowerCase(), m);
  }
}

/** The app's one tab bar hook (NNTabBarCustomizing); several are an error naming them. */
function oneTabBar<T extends { file: string }>(found: T[], owner: (file: string) => string): T | undefined {
  if (found.length > 1) throw new Error(`two types conform to NNTabBarCustomizing (an app has one tab bar hook): ${found.map((f) => `${owner(f.file)} (${f.file})`).join(' and ')}`);
  return found[0];
}

/** The framework's modules an app gets: `shared-data` (the app ↔ extension targets store, which links WidgetKit on iOS) only
 *  with targets on that platform; a release build (`use`, native-use.ts) only those its client code calls. */
function frameworkModules(projectDir: string, platform: 'ios' | 'android', use?: NativeUse): string[] {
  const targets = platform === 'ios' ? iosTargets(projectDir) : androidTargets(projectDir);
  // (a module's JS name is its folder's in PascalCase: secure-store → SecureStore)
  const name = (m: string) => m.replace(/(?:^|-)(\w)/g, (_, c: string) => c.toUpperCase());
  return fs.readdirSync(PACKAGE_MODULES).filter((m) => (m === 'shared-data' ? targets.length > 0 : !use || use.calls(name(m))));
}

/** The folders of the app's packages with native code, searched for component overrides as the app is. */
const packageDirs = (projectDir: string) => nativePackages(projectDir).filter((p) => !p.app).map((p) => p.dir);

export async function discoverNative(projectDir: string, use?: NativeUse): Promise<NativeDiscovery> {
  const pkgs = nativePackages(projectDir).map((p) => ({ name: p.name, dir: p.ios.sources }));
  const moduleSources = [
    ...frameworkModules(projectDir, 'ios', use).flatMap((m) => swiftFilesIn(path.join(PACKAGE_MODULES, m, 'ios'), false)),
    // native/ios/targets/<name>/: extension targets, each its own executable (extension-targets.ts), not the app's
    ...swiftFilesIn(path.join(projectDir, 'native', 'ios'), true).filter((f) => !path.relative(path.join(projectDir, 'native', 'ios'), f).startsWith(`targets${path.sep}`)),
    ...pkgs.flatMap((p) => (p.dir ? swiftFilesIn(p.dir, true) : [])), // an Android-only package: none
  ];
  const modules: NativeDiscovery['modules'] = [];
  const hooked = new Set<string>();
  const tabBars: { swiftType: string; file: string }[] = [];
  for (const file of moduleSources) {
    const src = fs.readFileSync(file, 'utf8');
    for (const { type } of typesConformingTo(src, ['NNModule']))
      modules.push({ name: moduleNameOf(src, type), swiftType: type, file });
    for (const m of [...src.matchAll(TYPE_DECL), ...src.matchAll(EXTENSION_DECL)]) {
      const conforms = m[2].split(',').map((t) => t.trim());
      if (conforms.includes('NNAppHooks')) hooked.add(m[1]);
      if (conforms.includes('NNTabBarCustomizing')) tabBars.push({ swiftType: m[1], file });
    }
  }
  const tabBar = oneTabBar(tabBars, owners(projectDir, pkgs));
  const appHooks = modules.filter((m) => hooked.has(m.swiftType)).map((m) => m.swiftType);
  uniqueModuleNames(modules, owners(projectDir, pkgs));

  // keyed like the Flight payloads' module paths: from the module root ("[project]/apps/demo/app/x.tsx" in a workspace)
  const root = await moduleRoot(projectDir);
  const overrides: NativeDiscovery['overrides'] = [];
  const overrideFiles = findOverrideFiles(projectDir, packageDirs(projectDir));
  for (const file of overrideFiles) {
    const base = file.slice(0, -'.ios.swift'.length);
    const sibling = CLIENT_EXT.map((ext) => base + ext).find((f) => fs.existsSync(f));
    if (!sibling) continue;
    const [decl] = typesConformingTo(fs.readFileSync(file, 'utf8'), ['NNSwiftUIComponent', 'NNUIKitComponent']);
    if (decl) overrides.push({ modulePath: moduleKey(root, fs.realpathSync(sibling)), swiftType: decl.type, kind: decl.protocol === 'NNSwiftUIComponent' ? 'swiftui' : 'uikit', file });
  }

  return { modules, overrides, appHooks, ...(tabBar && { tabBar }), swiftFiles: [...new Set([...moduleSources, ...overrideFiles])].sort() };
}

/**
 * NNGenerated.swift: the module list and override table compiled into the app. The runtime is a module of its own
 * (NNRuntime, ios/scripts/build-runtime.sh; prebuilt or from source): these functions, under the symbol names
 * ios/Link/NNAppLink.swift declares, hand it the app's lists, and `@main` starts it.
 */
export function generateRegistration(d: NativeDiscovery): string {
  const modules = d.modules.map((m) => `${m.swiftType}.self`).join(', ');
  const factory = (o: NativeDiscovery['overrides'][number]) => `.${o.kind === 'swiftui' ? 'swiftUI' : 'uikit'}(${o.swiftType}.self)`;
  const overrides = d.overrides.length ? `[\n${d.overrides.map((o) => `        ${JSON.stringify(o.modulePath)}: ${factory(o)},`).join('\n')}\n    ]` : '[:]';
  return `// Generated by next-native (src/compiler/native.ts). Do not edit.
${d.appHooks?.length ? '\nimport UIKit\n' : ''}
@_silgen_name("nn_app_modules") public func nnAppModules() -> [NNModule.Type] { [${modules}] }
@_silgen_name("nn_app_overrides") public func nnAppOverrides() -> [String: NNOverrideFactory] {
    ${overrides}
}
// The app's code on the system tab bar (NNTabBarCustomizing), or none.
@_silgen_name("nn_app_tab_bar") public func nnAppTabBar() -> NNTabBarCustomizing.Type? { ${d.tabBar ? `${d.tabBar.swiftType}.self` : 'nil'} }

@main enum NNGeneratedMain {
    static func main() { nnRunApp() }
}
${d.appHooks?.length ? `
// A module has app hooks (${d.appHooks.join(', ')}): the remote-notification registration callbacks, forwarded. Not
// compiled into other apps (App Store Connect warns about an app that implements the first one without aps-environment).
extension NNAppDelegate {
    @objc(application:didRegisterForRemoteNotificationsWithDeviceToken:)
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        nnAppHooksDidRegister(deviceToken: deviceToken)
    }

    @objc(application:didFailToRegisterForRemoteNotificationsWithError:)
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        nnAppHooksDidFailToRegister(error: error)
    }
}
` : ''}`;
}

// ---- Android ("Native modules and overrides, same protocol, Kotlin side") -------------
//   modules:   packages/next-native/modules/*/android/*.kt and <project>/native/android/**/*.kt, classes implementing
//              NNModule (`class CameraModule(context: NNModuleContext) : NNModule {`), named by their companion's
//              `const val moduleName = "Camera"` (else the class name minus "Module");
//   overrides: `<name>.android.kt` beside `<name>.tsx|jsx|ts|js`, a View class implementing NNViewComponent
//              (`class Badge(context: Context, props: NNProps) : TextView(context), NNViewComponent {`), keyed by the
//              sibling's module path like iOS's; a file without such a class (or without a sibling) is only compiled in.
// NNGenerated.kt lists the modules and overrides for the runtime (modules/NNModule.kt and modules/NNViewComponent.kt find
// it by name) and carries the hash and the lists of those sources (the dev client's hello sends NATIVE_HASH: `dev
// android` tells a relaunched shell apart).

export interface AndroidNativeDiscovery {
  projectDir: string;
  modules: { name: string; kotlinType: string; file: string }[];
  /** modules whose companion object implements NNAppHooks (the app's lifecycle callbacks, modules/NNAppHooks.kt) */
  appHooks: string[];
  /** the app's code on the tab bar (NNTabBarCustomizing, modules/NNTabBarCustomizing.kt) */
  tabBar?: { kotlinType: string; file: string };
  /** View classes in `<name>.android.kt` beside client components, by the sibling's module path */
  overrides: { modulePath: string; kotlinType: string; file: string }[];
  /** every `<name>.android.kt` file (compiled in, an override or not) */
  overrideFiles: string[];
  /** every Kotlin source to compile into the app besides the runtime (absolute paths) */
  kotlinFiles: string[];
}

// `class CameraModule(private val context: NNModuleContext) : NNModule {` (constructor parameters may span lines); the
// supertypes run to the body's `{` or the line's end, across lines only after a `,` (a class without a body too)
const KOTLIN_CLASS = /^\s*(?:@[\w.:]+(?:\([^)\n]*\))?\s+)*(?:(?:public|internal|final|open)\s+)*class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:\s*((?:,\s*\n|[^{\n])+)/gm;
const KOTLIN_PACKAGE = /^\s*package\s+([\w.]+)/m;
// `companion object : NNAppHooks {` / `companion object Hooks : Other, NNAppHooks {`
const COMPANION_HOOKS = /companion\s+object(?:\s+\w+)?\s*:\s*([^{]+)\{/;
const KOTLIN_MODULE_NAME = /const\s+val\s+moduleName\s*(?::\s*String\s*)?=\s*"([^"]+)"/;

function filesIn(dir: string, ext: string, recursive: boolean): string[] {
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => e.isFile() && e.name.endsWith(ext))
    .map((e) => path.join(e.parentPath, e.name));
}

function androidOverrideFiles(projectDir: string, pkgDirs: string[] = []): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.android.kt')) out.push(p);
    }
  };
  for (const d of [projectDir, ...pkgDirs]) walk(d);
  return [...new Set(out)];
}

/** The end of the Kotlin declaration starting at `from`: its body's closing brace (strings, chars and comments skipped),
 *  or the line's end for a class without a body. */
function kotlinDeclEnd(src: string, from: number): number {
  const token = /"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[{}]|\n\s*(?=(?:(?:public|internal|private|final|open|abstract|data)\s+)*(?:class|object|interface|fun)\b)/g;
  token.lastIndex = from;
  let depth = 0;
  for (let t; (t = token.exec(src)); ) {
    if (t[0] === '{') depth++;
    else if (t[0] === '}') { if (--depth === 0) return t.index + 1; }
    else if (t[0].startsWith('\n') && depth === 0) return t.index; // no body: the next declaration
  }
  return src.length;
}

/** A supertype list's names, constructor arguments dropped and qualified names reduced to the last part
 *  (`dev.nextnative.modules.NNAppHooks` → `NNAppHooks`). */
function supertypeNames(list: string): string[] {
  while (/\([^()]*\)/.test(list)) list = list.replace(/\([^()]*\)/g, ''); // nested constructor calls too
  return list.split(',').map((s) => s.trim().replace(/<[\s\S]*$/, '').split('.').pop()!.trim());
}

/** The classes in `src` whose supertypes include `iface`, with their own declaration's text (its body: the companion's
 *  `moduleName` and hooks; another class after it is not part of it). */
function kotlinClasses(src: string, iface: string): { type: string; name: string; body: string }[] {
  const pkg = KOTLIN_PACKAGE.exec(src)?.[1];
  const out: { type: string; name: string; body: string }[] = [];
  for (const m of src.matchAll(KOTLIN_CLASS)) {
    if (supertypeNames(m[3]).includes(iface)) out.push({ type: pkg ? `${pkg}.${m[1]}` : m[1], name: m[1], body: src.slice(m.index, kotlinDeclEnd(src, m.index + m[0].length)) });
  }
  return out;
}

export async function discoverNativeAndroid(projectDir: string, use?: NativeUse): Promise<AndroidNativeDiscovery> {
  const pkgs = nativePackages(projectDir).map((p) => ({ name: p.name, dir: p.android.sources }));
  const sources = [...new Set([
    ...frameworkModules(projectDir, 'android', use).flatMap((m) => filesIn(path.join(PACKAGE_MODULES, m, 'android'), '.kt', false)),
    ...filesIn(path.join(projectDir, 'native', 'android'), '.kt', true),
    ...pkgs.flatMap((p) => (p.dir ? filesIn(p.dir, '.kt', true) : [])),
  ])].sort();
  const modules: AndroidNativeDiscovery['modules'] = [];
  const appHooks: string[] = [];
  const tabBars: { kotlinType: string; file: string }[] = [];
  for (const file of sources) {
    const src = fs.readFileSync(file, 'utf8');
    for (const c of kotlinClasses(src, 'NNTabBarCustomizing')) tabBars.push({ kotlinType: c.type, file });
    for (const c of kotlinClasses(src, 'NNModule')) {
      modules.push({ name: KOTLIN_MODULE_NAME.exec(c.body)?.[1] ?? c.name.replace(/Module$/, ''), kotlinType: c.type, file });
      if (supertypeNames(COMPANION_HOOKS.exec(c.body)?.[1] ?? '').includes('NNAppHooks')) appHooks.push(c.type);
    }
  }
  uniqueModuleNames(modules, owners(projectDir, pkgs));
  const tabBar = oneTabBar(tabBars, owners(projectDir, pkgs));
  // keyed like the Flight payloads' module paths, as iOS's (discoverNative)
  const overrideFiles = androidOverrideFiles(projectDir, packageDirs(projectDir)).sort();
  const root = overrideFiles.length ? await moduleRoot(projectDir) : projectDir;
  const overrides: AndroidNativeDiscovery['overrides'] = [];
  for (const file of overrideFiles) {
    const base = file.slice(0, -'.android.kt'.length);
    const sibling = CLIENT_EXT.map((ext) => base + ext).find((f) => fs.existsSync(f));
    const [c] = kotlinClasses(fs.readFileSync(file, 'utf8'), 'NNViewComponent');
    if (sibling && c) overrides.push({ modulePath: moduleKey(root, fs.realpathSync(sibling)), kotlinType: c.type, file });
  }
  return { projectDir, modules, appHooks, ...(tabBar && { tabBar }), overrides, overrideFiles, kotlinFiles: [...new Set([...sources, ...overrideFiles])].sort() };
}

/** NNGenerated.kt: the module table compiled into the Android app, and the hash and lists of the app's Kotlin. */
export function generateAndroidRegistration(d: AndroidNativeDiscovery): string {
  const rel = (f: string) => path.relative(d.projectDir, f);
  const h = crypto.createHash('sha256');
  for (const f of d.kotlinFiles) h.update(rel(f)).update('\0').update(fs.readFileSync(f)).update('\0');
  // a Kotlin string literal: JSON's escapes, and `$` escaped (else `$name` / `${…}` in a path or a name is a template)
  const kt = (v: string) => JSON.stringify(v).replace(/\$/g, '\\$');
  const list = (xs: string[]) => (xs.length ? `listOf(\n${xs.map((x) => `        ${kt(x)},`).join('\n')}\n    )` : 'emptyList()');
  const entries = d.modules.map((m) => `        ${kt(m.name)} to { c -> ${m.kotlinType}(c) },`).join('\n');
  const overrideEntries = d.overrides.map((o) => `        ${kt(o.modulePath)} to dev.nextnative.modules.NNOverrides.component { c, p -> ${o.kotlinType}(c, p) },`).join('\n');
  return `// Generated by next-native (src/compiler/native.ts). Do not edit.
package dev.nextnative.generated

object NNGenerated {
    /** Hash of the app's Kotlin sources below (the dev client's hello carries it). */
    const val NATIVE_HASH = "${h.digest('hex').slice(0, 16)}"
    // modules: the app's native/android directory and the framework's modules
    val moduleSources: List<String> = ${list(d.kotlinFiles.filter((f) => !f.endsWith('.android.kt')).map(rel))}
    // overrides: a .android.kt file beside a client component
    val overrideSources: List<String> = ${list(d.overrideFiles.map(rel))}
    /** The native modules JS reaches through \`__nnModules\` (modules/NNModule.kt's registry). */
    val modules: Map<String, dev.nextnative.modules.NNModuleFactory> = ${d.modules.length ? `mapOf(\n${entries}\n    )` : 'emptyMap()'}
    /** Client components replaced by the app's views, by module path (modules/NNViewComponent.kt). */
    val overrides: Map<String, dev.nextnative.modules.NNViewComponentFactory> = ${d.overrides.length ? `mapOf(\n${overrideEntries}\n    )` : 'emptyMap()'}
}
${d.appHooks.length ? `
/** Modules whose companion gets the app's lifecycle callbacks (modules/NNAppHooks.kt); only when one does. */
object NNGeneratedHooks {
    val appHooks: List<dev.nextnative.modules.NNAppHooks> = listOf(${d.appHooks.join(', ')})
}
` : ''}${d.tabBar ? `
/** The app's code on the tab bar (modules/NNTabBarCustomizing.kt); only in an app that has one. */
object NNGeneratedTabBar {
    fun create(): dev.nextnative.modules.NNTabBarCustomizing = ${d.tabBar.kotlinType}()
}
` : ''}`;
}

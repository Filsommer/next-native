// Native extension targets (SPEC §4.9.2): what runs outside the app's process or screen, written in Swift / Kotlin as
// React Native's and Expo's (@bacons/apple-targets) are: no React in them. One folder per target, a target.json beside
// its code:
//   native/ios/targets/<name>/      target.json + Swift files: an app extension (.appex in the app's PlugIns/), built by
//                                   the CLI (simulator: ios/extension-targets.ts; device: a target in the Xcode project)
//   native/android/targets/<name>/  target.json (+ Kotlin, res/): parts of the app itself (Android has no extensions):
//                                   a widget's <receiver>, a share target's <activity-alias>, added to the manifest
// The app and its targets share data through `@next-native/core/shared-data` (modules/shared-data): an App Group's
// UserDefaults on iOS, SharedPreferences on Android, compiled into an app only when it has targets on that platform.
import fs from 'node:fs';
import path from 'node:path';

/** Kinds per platform. iOS: the extension point and whether the system makes a principal class (share, notification
 *  service) or the folder's Swift `@main` type is the extension (WidgetKit's WidgetBundle). Every kind's executable
 *  starts at NSExtensionMain, as Xcode links app extensions (LD_ENTRY_POINT): a widget started at its `main` traps in
 *  ExtensionFoundation's bootstrap. */
export const IOS_KINDS = {
  widget: { point: 'com.apple.widgetkit-extension', principal: false },
  share: { point: 'com.apple.share-services', principal: true },
  'notification-service': { point: 'com.apple.usernotifications.service', principal: true },
} as const;
export type IosKind = keyof typeof IOS_KINDS;
export const ANDROID_KINDS = ['widget', 'share'] as const;
export type AndroidKind = (typeof ANDROID_KINDS)[number];

export interface IosTarget {
  /** the folder's name */
  name: string;
  dir: string;
  kind: IosKind;
  /** the executable, Swift module and .appex name: `<Name>Extension` (`widget` → `WidgetExtension`) */
  module: string;
  /** the part after the app's bundle id (`<app id>.<suffix>`) */
  bundleIdSuffix: string;
  displayName: string | null;
  deploymentTarget: string | null;
  /** the App Group the target shares with the app (`group.<app id>` by default; false: none) */
  appGroup: boolean | string;
  /** NSExtensionPrincipalClass (`<module>.<class>`), for kinds that start at NSExtensionMain */
  principalClass: string | null;
  /** the target's own Swift files (sorted) */
  swift: string[];
  /** share: the app's route the built-in share extension opens with `?text=&url=&title=` */
  route: string | null;
  /** more keys: NSExtension (attributes, an activation rule), Info.plist, entitlements */
  extension: Record<string, unknown>;
  infoPlist: Record<string, unknown>;
  entitlements: Record<string, unknown>;
}

export interface AndroidTarget {
  name: string;
  dir: string;
  kind: AndroidKind;
  label: string | null;
  /** widget: the AppWidgetProvider subclass (fully qualified) and its <appwidget-provider> file in res/xml */
  provider: string | null;
  info: string | null;
  /** the target's res/ folder, when it has one */
  res: string | null;
  /** share: the route the shared text opens and the MIME types offered */
  route: string | null;
  mimeTypes: string[];
}

const TARGET_FIELDS: Record<string, string[]> = {
  ios: ['kind', 'bundleIdSuffix', 'displayName', 'deploymentTarget', 'appGroup', 'principalClass', 'route', 'extension', 'infoPlist', 'entitlements'],
  android: ['kind', 'label', 'provider', 'info', 'route', 'mimeTypes'],
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function targetDirs(projectDir: string, platform: 'ios' | 'android'): string[] {
  const root = path.join(projectDir, 'native', platform, 'targets');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(root, e.name)).sort();
}

function readTarget(dir: string, platform: 'ios' | 'android'): { json: Record<string, unknown>; fail: (m: string) => never } {
  const file = path.join(dir, 'target.json');
  const rel = path.join('native', platform, 'targets', path.basename(dir), 'target.json');
  const fail = (m: string): never => { throw new Error(`${rel}: ${m}`); };
  if (!fs.existsSync(file)) fail('missing (every folder in native/' + platform + '/targets is a target: its target.json says its kind)');
  let json: unknown;
  try { json = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { fail(`not JSON (${(e as Error).message})`); }
  if (!isObject(json)) fail('must be a JSON object');
  const unknown = Object.keys(json as object).filter((k) => !TARGET_FIELDS[platform].includes(k));
  if (unknown.length) fail(`unknown field${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} (known: ${TARGET_FIELDS[platform].join(', ')})`);
  return { json: json as Record<string, unknown>, fail };
}

const str = (json: Record<string, unknown>, key: string, fail: (m: string) => never): string | null => {
  const v = json[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !v) fail(`"${key}" must be a non-empty string`);
  return v as string;
};
const obj = (json: Record<string, unknown>, key: string, fail: (m: string) => never): Record<string, unknown> => {
  const v = json[key];
  if (v === undefined) return {};
  if (!isObject(v)) fail(`"${key}" must be an object`);
  return v as Record<string, unknown>;
};
const route = (json: Record<string, unknown>, fail: (m: string) => never): string | null => {
  const r = str(json, 'route', fail);
  if (r !== null && (!r.startsWith('/') || r.startsWith('//') || /[?#\s]/.test(r))) fail(`"route" must be a path of the app ("/share"), without a query: got ${JSON.stringify(r)}`);
  return r;
};

/** `share-in` → `ShareIn` */
const pascal = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** The app's iOS extension targets (native/ios/targets/<name>/), checked; [] without the folder. */
export function iosTargets(projectDir: string): IosTarget[] {
  const out = targetDirs(projectDir, 'ios').map((dir): IosTarget => {
    const { json, fail } = readTarget(dir, 'ios');
    const name = path.basename(dir);
    const kind = json.kind as IosKind;
    if (!(typeof kind === 'string' && kind in IOS_KINDS)) fail(`"kind" must be one of ${Object.keys(IOS_KINDS).join(', ')}`);
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) fail('the folder\'s name must be letters, digits and dashes, starting with a letter');
    const swift = (fs.readdirSync(dir, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((e) => e.isFile() && e.name.endsWith('.swift')).map((e) => path.join(e.parentPath, e.name)).sort();
    const suffix = str(json, 'bundleIdSuffix', fail) ?? name.toLowerCase();
    if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/.test(suffix)) fail(`"bundleIdSuffix" ${JSON.stringify(suffix)}: letters, digits, dashes and dots only`);
    const deploymentTarget = str(json, 'deploymentTarget', fail);
    if (deploymentTarget && !/^\d+(\.\d+){0,2}$/.test(deploymentTarget)) fail(`"deploymentTarget" ${JSON.stringify(deploymentTarget)} is not a version ("17.0")`);
    const group = json.appGroup ?? true;
    if (typeof group !== 'boolean' && !(typeof group === 'string' && /^group\.[A-Za-z0-9.-]+$/.test(group))) fail('"appGroup" must be true, false or an id "group.<…>"');
    const module = `${pascal(name)}Extension`;
    const principal = str(json, 'principalClass', fail);
    const r = route(json, fail);
    if (kind === 'share' && !principal && !r) fail('a share extension needs a "route" (the built-in extension opens it with the shared text and URL) or its own "principalClass"');
    if (kind !== 'share' && r) fail('"route" is for kind "share"');
    if (IOS_KINDS[kind].principal && kind !== 'share' && !principal) fail(`kind "${kind}" needs a "principalClass" (the Swift class the system makes)`);
    if (!IOS_KINDS[kind].principal && principal) fail(`kind "${kind}" is the Swift @main type: no "principalClass"`);
    if (kind !== 'share' && !swift.length) fail('no Swift files beside it');
    const principalClass = principal ? (principal.includes('.') ? principal : `${module}.${principal}`) : (kind === 'share' ? `${module}.NNShareViewController` : null);
    // NNShareViewController leaves the route for the app in the App Group's defaults (NNSharedData): without the group
    // it would say "Sent to …" and the app would never open the route
    if (group === false && principalClass === `${module}.NNShareViewController`) fail('the built-in share extension needs the App Group (it hands the route to the app there): remove "appGroup": false, or give your own "principalClass"');
    return {
      name, dir, kind, module, bundleIdSuffix: suffix, displayName: str(json, 'displayName', fail), deploymentTarget, appGroup: group as boolean | string,
      principalClass,
      swift, route: r, extension: obj(json, 'extension', fail), infoPlist: obj(json, 'infoPlist', fail), entitlements: obj(json, 'entitlements', fail),
    };
  });
  const suffixes = new Map<string, string>();
  for (const t of out) {
    const other = suffixes.get(t.bundleIdSuffix.toLowerCase());
    if (other) throw new Error(`native/ios/targets: ${other} and ${t.name} have the same bundle id suffix "${t.bundleIdSuffix}"`);
    suffixes.set(t.bundleIdSuffix.toLowerCase(), t.name);
  }
  const groups = [...new Set(out.filter((t) => typeof t.appGroup === 'string').map((t) => t.appGroup))];
  if (groups.length > 1) throw new Error(`native/ios/targets: one App Group per app (the app shares it with every target): ${groups.join(', ')}`);
  return out;
}

/** The App Group of the app and its targets: `group.<bundle id>` unless a target names its own; null when no target
 *  shares one. */
export function iosAppGroup(targets: IosTarget[], bundleId: string): string | null {
  const shared = targets.filter((t) => t.appGroup !== false);
  if (!shared.length) return null;
  return (shared.find((t) => typeof t.appGroup === 'string')?.appGroup as string | undefined) ?? `group.${bundleId}`;
}

const KOTLIN_PACKAGE_RE = /^\s*package\s+([\w.]+)/m;

/** The app's Android targets (native/android/targets/<name>/), checked; [] without the folder. Their Kotlin is the app's
 *  (compiled with it: native/android/** already). */
export function androidTargets(projectDir: string): AndroidTarget[] {
  return targetDirs(projectDir, 'android').map((dir): AndroidTarget => {
    const { json, fail } = readTarget(dir, 'android');
    const name = path.basename(dir);
    const kind = json.kind as AndroidKind;
    if (!ANDROID_KINDS.includes(kind)) fail(`"kind" must be one of ${ANDROID_KINDS.join(', ')}`);
    const res = fs.existsSync(path.join(dir, 'res')) ? path.join(dir, 'res') : null;
    const r = route(json, fail);
    let provider = str(json, 'provider', fail), info = str(json, 'info', fail);
    const mimeTypes = json.mimeTypes === undefined ? ['text/plain'] : json.mimeTypes;
    if (!Array.isArray(mimeTypes) || !mimeTypes.length || mimeTypes.some((m) => typeof m !== 'string' || !/^[\w.+-]+\/[\w.+*-]+$/.test(m))) fail('"mimeTypes" must be a list of MIME types ("text/plain")');
    if (kind === 'share') {
      if (!r) fail('a share target needs a "route" (the page the shared text and URL open: "/share")');
      if (provider || info) fail('"provider" and "info" are for kind "widget"');
    } else {
      if (r || json.mimeTypes !== undefined) fail('"route" and "mimeTypes" are for kind "share"');
      // the AppWidgetProvider subclass among the folder's Kotlin files, unless named
      if (!provider) {
        const found: string[] = [];
        for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true }) as fs.Dirent[]) {
          if (!e.isFile() || !e.name.endsWith('.kt')) continue;
          const src = fs.readFileSync(path.join(e.parentPath, e.name), 'utf8');
          const pkg = KOTLIN_PACKAGE_RE.exec(src)?.[1];
          for (const m of src.matchAll(/^\s*(?:(?:public|internal|open|final)\s+)*class\s+(\w+)\s*(?:\([^)]*\))?\s*:\s*(?:android\.appwidget\.)?AppWidgetProvider\s*\(\s*\)/gm)) found.push(pkg ? `${pkg}.${m[1]}` : m[1]);
        }
        found.sort();
        if (found.length !== 1) fail(found.length ? `several AppWidgetProvider classes (${found.join(', ')}): name one in "provider"` : 'no Kotlin class extending AppWidgetProvider() in the folder (or name it in "provider")');
        provider = found[0];
      }
      // its <appwidget-provider> info: the one res/xml file with that root, unless named ("@xml/x" or "x")
      const xmlDir = res && path.join(res, 'xml');
      const infos = xmlDir && fs.existsSync(xmlDir) ? fs.readdirSync(xmlDir).filter((f) => f.endsWith('.xml') && /<appwidget-provider\b/.test(fs.readFileSync(path.join(xmlDir, f), 'utf8'))).map((f) => f.slice(0, -4)) : [];
      if (info) {
        info = info.replace(/^@xml\//, '');
        if (!infos.includes(info)) fail(`"info": res/xml/${info}.xml with an <appwidget-provider> is not in the folder`);
      } else {
        if (infos.length !== 1) fail(infos.length ? `several <appwidget-provider> files in res/xml (${infos.join(', ')}): name one in "info"` : 'no res/xml/<name>.xml with an <appwidget-provider> (the widget\'s size, layout and update period)');
        info = infos[0];
      }
    }
    return { name, dir, kind, label: str(json, 'label', fail), provider, info, res, route: r, mimeTypes: mimeTypes as string[] };
  });
}

/** One line per platform for `doctor` / `check`, or null when the app has no targets. */
export function targetLines(projectDir: string, bundleId: string, applicationId: string): string[] | null {
  const ios = iosTargets(projectDir), android = androidTargets(projectDir);
  if (!ios.length && !android.length) return null;
  const group = iosAppGroup(ios, bundleId);
  const iosLine = ios.map((t) => `${t.name} (${t.kind}${t.kind === 'share' && t.route ? ` → ${t.route}` : ''}, ${bundleId}.${t.bundleIdSuffix})`).join(', ');
  const androidLine = android.map((t) => `${t.name} (${t.kind === 'widget' ? `widget ${t.provider}` : `share → ${t.route}`})`).join(', ');
  return [
    `iOS targets: ${iosLine || 'none'}${group ? `; App Group ${group}` : ''}`,
    `Android targets: ${androidLine || 'none'}${android.length ? ` (in ${applicationId})` : ''}`,
  ];
}

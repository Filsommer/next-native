// `@next-native/core/links`: the two files that let https links to the app's own site open the installed app (iOS
// universal links, Android App Links; docs/guides/universal-links.md), generated from next-native.config.json:
//
//   // app/.well-known/apple-app-site-association/route.ts
//   import config from "../../../next-native.config.json";
//   import { appleAppSiteAssociation } from "@next-native/core/links";
//   export const GET = appleAppSiteAssociation(config);
//
//   // app/.well-known/assetlinks.json/route.ts
//   import config from "../../../next-native.config.json";
//   import { assetLinks } from "@next-native/core/links";
//   export const GET = assetLinks(config);
//
// The config is imported (not read from disk): the bundler puts it in the route, so a host that ships only traced files
// (Vercel) serves the same file. `links` adds the `applinks` / `handle_all_urls` entries; `passkeys.domains` (and
// `signIn.callback: "https"`) the `webcredentials` / `get_login_creds` ones, in the same files. The CLI reads the same
// functions (doctor compares a domain's files with them; the builds' entitlements and intent filters use linksOf).

/** next-native.config.json `links`, checked: the domains whose https links open the app, the paths that do (glob:
 *  `*` any characters, `/` included; `?` one; all by default), the paths that stay on the web (checked first) and the
 *  other apps the two files also name (a beta or test build under its own id; none by default). */
export interface Links { domains: string[]; paths: string[]; exclude: string[]; apps: LinkApp[] }

/** `links.apps`: one more app the domain's links open, with the same paths: its iOS bundle id (team: ios.teamId unless
 *  given) and / or its Android package and signing fingerprints. */
export interface LinkApp { ios?: { bundleId: string; teamId?: string }; android?: { applicationId: string; sha256CertFingerprints: string[] } }

/** The fields of next-native.config.json the files are made of. */
export interface LinksAppConfig {
  ios?: { bundleId?: string; teamId?: string | null };
  android?: { applicationId?: string; sha256CertFingerprints?: string[] };
  links?: unknown;
  passkeys?: { domains?: unknown } | null;
  signIn?: { callback?: unknown } | null;
}

const DOMAIN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(\?mode=developer)?$/i;
const PATTERN = /^(\*|\/[^\s#]*)$/;

/** `links`, checked (an Error naming the field otherwise); null without it. */
export function linksOf(config: LinksAppConfig): Links | null {
  const raw = config.links;
  if (raw === undefined || raw === null) return null;
  const fail = (m: string): never => { throw new Error(`next-native.config.json: ${m}`); };
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('"links" must be { "domains": ["example.com"], "paths"?: ["/products/*"], "exclude"?: ["/admin/*"] }');
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!['domains', 'paths', 'exclude', 'apps'].includes(k)) fail(`unknown links field "${k}" (next-native knows "domains", "paths", "exclude", "apps")`);
  const domains = o.domains;
  if (!Array.isArray(domains) || !domains.length || !domains.every((d) => typeof d === 'string' && DOMAIN.test(d))) {
    fail('links.domains must list the host names whose https links open the app: ["example.com", "www.example.com"] ("*.example.com" for its subdomains; "?mode=developer" for an iOS development build that fetches the file from the domain itself)');
  }
  const list = (k: 'paths' | 'exclude', fallback: string[]) => {
    const v = o[k];
    if (v === undefined) return fallback;
    if (!Array.isArray(v) || !v.every((e) => typeof e === 'string' && PATTERN.test(e))) fail(`links.${k} must be a list of paths starting with / ("/products/*": * any characters, ? one), or ["*"]`);
    return v as string[];
  };
  return { domains: (domains as string[]).map((d) => d.toLowerCase()), paths: list('paths', ['*']), exclude: list('exclude', []), apps: linkApps(o.apps, fail) };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `links.apps`, checked (fingerprints normalized). */
function linkApps(raw: unknown, fail: (m: string) => never): LinkApp[] {
  if (raw === undefined) return [];
  const shape = 'links.apps must list other apps the links open: [{ "ios": { "bundleId": "com.example.beta", "teamId"?: "ABCDE12345" }, "android": { "applicationId": "com.example.beta", "sha256CertFingerprints": ["AA:BB:…"] } }]';
  if (!Array.isArray(raw)) fail(shape);
  return (raw as unknown[]).map((a) => {
    if (!isObject(a) || !Object.keys(a).length || Object.keys(a).some((k) => k !== 'ios' && k !== 'android')) fail(shape);
    const app = a as Record<string, unknown>, out: LinkApp = {};
    if (app.ios !== undefined) {
      const i = app.ios;
      if (!isObject(i) || typeof i.bundleId !== 'string' || !i.bundleId || (i.teamId !== undefined && !(typeof i.teamId === 'string' && /^[A-Z0-9]{10}$/.test(i.teamId)))) fail(shape);
      const ios = i as { bundleId: string; teamId?: string };
      out.ios = { bundleId: ios.bundleId, ...(ios.teamId ? { teamId: ios.teamId } : {}) };
    }
    if (app.android !== undefined) {
      const d = app.android;
      const fps = isObject(d) && Array.isArray(d.sha256CertFingerprints) ? d.sha256CertFingerprints.map(fingerprint) : [];
      if (!isObject(d) || typeof d.applicationId !== 'string' || !d.applicationId || !fps.length || fps.some((f) => !f)) fail(shape);
      out.android = { applicationId: (d as { applicationId: string }).applicationId, sha256CertFingerprints: [...new Set(fps as string[])] };
    }
    return out;
  });
}

/** A domain as a host name: `?mode=developer` off (Android, the runtime's match, the network). */
export const hostOf = (domain: string) => domain.replace(/\?.*$/, '');

/** A path pattern as a regular expression over the whole path (Apple's components: `*` any characters, `?` one). */
export function patternRegExp(pattern: string): RegExp {
  return new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'su');
}

/** A path as the router reads it (the runtimes' NNLinkRules.normalized): `.` / `..` segments (`%2e` too) removed, then
 *  repeated slashes collapsed; `/` for none. The OS hands the app `/public/../admin` or `//admin` as written. */
export function normalizedPath(path: string): string {
  const segments = path.split('/'), out: string[] = [];
  for (let i = 1; i < segments.length; i++) {
    const s = segments[i].toLowerCase(), last = i === segments.length - 1;
    if (s === '.' || s === '%2e') { if (last) out.push(''); } else if (s === '..' || s === '.%2e' || s === '%2e.' || s === '%2e%2e') { out.pop(); if (last) out.push(''); } else out.push(segments[i]);
  }
  return `/${out.join('/')}`.replace(/\/{2,}/g, '/');
}

/** Whether a link's percent-encoded `path` (no query, no fragment) opens the app, as the runtimes match it: once
 *  `normalizedPath` and decoded (not UTF-8: no), not excluded and in `paths` (the files' rule). */
export const opensApp = (path: string, links: Links) => {
  let p: string;
  try { p = decodeURIComponent(normalizedPath(path)); } catch { return false; }
  return !links.exclude.some((e) => patternRegExp(e).test(p)) && links.paths.some((e) => patternRegExp(e).test(p));
};

/** The webcredentials domains (passkeys.domains; signIn.callback "https" uses the server's): whether the files carry them. */
const passkeys = (config: LinksAppConfig) => { const d = config.passkeys?.domains; return Array.isArray(d) && d.length > 0; };
const credentials = (config: LinksAppConfig) => passkeys(config) || config.signIn?.callback === 'https';

/** `<team id>.<bundle id>`, the app's id in apple-app-site-association. */
export function appleAppId(config: LinksAppConfig): string {
  const team = config.ios?.teamId, bundle = config.ios?.bundleId;
  if (!bundle) throw new Error('next-native.config.json: apple-app-site-association needs ios.bundleId');
  if (!team || !/^[A-Z0-9]{10}$/.test(team)) throw new Error('next-native.config.json: apple-app-site-association needs ios.teamId (the 10 characters of your Apple team: developer.apple.com › Membership)');
  return `${team}.${bundle}`;
}

/** The ids of `links.apps` in apple-app-site-association (their team: ios.teamId unless given). */
export function otherAppleAppIds(config: LinksAppConfig, links: Links): string[] {
  return links.apps.filter((a) => a.ios).map((a) => appleAppId({ ios: { bundleId: a.ios!.bundleId, teamId: a.ios!.teamId ?? config.ios?.teamId } }));
}

/** The other apps of `links.apps` in assetlinks.json: package and fingerprints. */
export const otherAndroidApps = (links: Links) =>
  links.apps.filter((a) => a.android).map((a) => ({ package: a.android!.applicationId, fingerprints: a.android!.sha256CertFingerprints }));

/** The apple-app-site-association JSON: `applinks` (links: its excluded paths first, then its paths; for the app and
 *  `links.apps`) and `webcredentials` (passkeys), for the app. */
export function appleAppSiteAssociationJSON(config: LinksAppConfig): Record<string, unknown> {
  const links = linksOf(config);
  const id = appleAppId(config);
  const out: Record<string, unknown> = {};
  if (links) {
    out.applinks = { details: [{ appIDs: [...new Set([id, ...otherAppleAppIds(config, links)])], components: [...links.exclude.map((p) => ({ '/': p, exclude: true })), ...links.paths.map((p) => ({ '/': p }))] }] };
  }
  if (credentials(config)) out.webcredentials = { apps: [id] };
  if (!Object.keys(out).length) throw new Error('next-native.config.json: apple-app-site-association needs "links" or "passkeys"');
  return out;
}

/** A SHA-256 certificate fingerprint as assetlinks.json writes it (`AA:BB:…`, uppercase), or null. */
export function fingerprint(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const hex = v.replace(/[:\s]/g, '').toUpperCase();
  return /^[0-9A-F]{64}$/.test(hex) ? hex.match(/../g)!.join(':') : null;
}

/** The package and fingerprints of the Android app (android.applicationId, else ios.bundleId, as the builds take it). */
export function androidApp(config: LinksAppConfig): { package: string; fingerprints: string[] } {
  const pkg = config.android?.applicationId ?? config.ios?.bundleId;
  if (!pkg) throw new Error('next-native.config.json: assetlinks.json needs android.applicationId');
  const raw = config.android?.sha256CertFingerprints;
  const fingerprints = Array.isArray(raw) ? raw.map(fingerprint) : [];
  if (!fingerprints.length || fingerprints.some((f) => !f)) {
    throw new Error('next-native.config.json: assetlinks.json needs android.sha256CertFingerprints: the SHA-256 of each key that signs the app ("AA:BB:…"; Play App Signing: Play Console › Test and release › App integrity; your upload key: npx next-native doctor shows it)');
  }
  return { package: pkg, fingerprints: [...new Set(fingerprints as string[])] };
}

/** The assetlinks.json JSON: one statement for the app, `handle_all_urls` (links, an https sign-in callback) and
 *  `get_login_creds` (passkeys), and a `handle_all_urls` one for each other app of `links.apps`. */
export function assetLinksJSON(config: LinksAppConfig): Record<string, unknown>[] {
  const relation = [
    ...(linksOf(config) || config.signIn?.callback === 'https' ? ['delegate_permission/common.handle_all_urls'] : []),
    ...(passkeys(config) ? ['delegate_permission/common.get_login_creds'] : []),
  ];
  if (!relation.length) throw new Error('next-native.config.json: assetlinks.json needs "links" or "passkeys"');
  const app = androidApp(config);
  const statement = (rel: string[], pkg: string, fps: string[]) => ({ relation: rel, target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: fps } });
  const links = linksOf(config);
  const others = new Map<string, string[]>(); // (by package: the app's own package in links.apps adds its keys)
  for (const o of links ? otherAndroidApps(links) : []) others.set(o.package, [...new Set([...(others.get(o.package) ?? []), ...o.fingerprints])]);
  const own = [...new Set([...app.fingerprints, ...(others.get(app.package) ?? [])])];
  others.delete(app.package);
  return [statement(relation, app.package, own), ...[...others].map(([pkg, fps]) => statement(['delegate_permission/common.handle_all_urls'], pkg, fps))];
}

/** The route handler of app/.well-known/apple-app-site-association/route.ts (JSON, no redirect: what iOS fetches). */
export function appleAppSiteAssociation(config: LinksAppConfig): () => Response {
  const body = appleAppSiteAssociationJSON(config); // (a config it cannot serve fails the build, not a request)
  return () => Response.json(body);
}

/** The route handler of app/.well-known/assetlinks.json/route.ts. */
export function assetLinks(config: LinksAppConfig): () => Response {
  const body = assetLinksJSON(config);
  return () => Response.json(body);
}

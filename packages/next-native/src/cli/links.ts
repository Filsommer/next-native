// next-native.config.json `links` (docs/guides/universal-links.md): https links to the app's own site open the installed
// app at that route (iOS universal links, Android App Links).
//
//   "links": { "domains": ["example.com"], "paths": ["/products/*"], "exclude": ["/admin/*"], "apps"?: [{ "ios": …, "android": … }] }
//
// iOS: one `applinks:<domain>` associated domain each (sign-in.ts iosSignInEntitlements, beside passkeys' webcredentials:)
// and Info.plist `NNLinks` (Navigation/NNUniversalLinks.swift: which links it routes, which go back to Safari). Android: a
// verified https intent filter (autoVerify) on the hosts and paths, the meta-data `dev.nextnative.links` (app/
// NNUniversalLinks.kt: the excluded paths go to the browser) and a browser query (build-direct.mjs renderManifest).
// The domain serves the two files (@next-native/core/links, src/links); `doctor` fetches them and says what differs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { androidApp, appleAppId, appleAppSiteAssociationJSON, assetLinksJSON, fingerprint, hostOf, linksOf, otherAndroidApps, otherAppleAppIds, type Links } from '../links/index.ts';
import type { Project } from './project.ts';
import { uploadKey } from './android/signing.ts';
import { output } from './util/exec.ts';
import { UserError } from './util/log.ts';

/** The app's `links`, checked (a UserError naming the field), or null. */
export function appLinks(p: Project): Links | null {
  try { return linksOf(p.config as never); } catch (e) { throw new UserError((e as Error).message); }
}

const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plistArray = (a: string[]) => `<array>${a.map((e) => `<string>${xml(e)}</string>`).join('')}</array>`;

/** The `applinks:` associated domains (as written: `?mode=developer` kept). */
export const iosLinkDomains = (p: Project) => (appLinks(p)?.domains ?? []).map((d) => `applinks:${d}`);

/** Info.plist `NNLinks` (Navigation/NNUniversalLinks.swift), or '' without `links`. */
export function iosLinksPlist(p: Project): string {
  const l = appLinks(p);
  if (!l) return '';
  return `<key>NNLinks</key><dict><key>domains</key>${plistArray(l.domains.map(hostOf))}<key>paths</key>${plistArray(l.paths)}<key>exclude</key>${plistArray(l.exclude)}</dict>`;
}

/** build-direct.mjs NN_LINKS: `{domains, paths, exclude}` (hosts without `?mode=developer`), or ''. */
export function androidLinks(p: Project): string {
  const l = appLinks(p);
  return l ? JSON.stringify({ domains: [...new Set(l.domains.map(hostOf))], paths: l.paths, exclude: l.exclude }) : '';
}

/** The SHA-256 of a keystore's key (keytool), or null (no keytool, a password it needs). */
export async function keyFingerprint(keystore: string, alias: string, pass?: string): Promise<string | null> {
  try {
    const out = await output('keytool', ['-list', '-v', '-keystore', keystore, '-alias', alias, ...(pass ? ['-storepass:env', 'NN_LINKS_PASS'] : [])],
      { timeoutMs: 15000, env: { ...process.env, NN_LINKS_PASS: pass ?? '' } });
    return fingerprint(/SHA256:\s*([0-9A-F:]+)/i.exec(out)?.[1]);
  } catch { return null; }
}

/** The keys this machine signs the app with: the upload key (android.signing / NN_KEYSTORE; its password from
 *  NN_KEYSTORE_PASS) and the debug key, by fingerprint. */
export async function localKeys(p: Project, env: NodeJS.ProcessEnv = process.env, fp = keyFingerprint): Promise<{ name: string; sha256: string }[]> {
  const out: { name: string; sha256: string }[] = [];
  const upload = uploadKey(p, env);
  if (upload && fs.existsSync(upload.keystore)) {
    const sha256 = await fp(upload.keystore, upload.alias, env.NN_KEYSTORE_PASS);
    if (sha256) out.push({ name: `upload key (${path.basename(upload.keystore)})`, sha256 });
  }
  const debug = path.join(env.ANDROID_USER_HOME ?? path.join(os.homedir(), '.android'), 'debug.keystore');
  if (fs.existsSync(debug)) {
    const sha256 = await fp(debug, 'androiddebugkey', 'android');
    if (sha256) out.push({ name: 'debug key', sha256 });
  }
  return out;
}

type Fetch = (url: string, init: { redirect: 'manual'; signal: AbortSignal }) => Promise<{ status: number; headers: { get(n: string): string | null }; text(): Promise<string> }>;
interface Served { url: string; problem?: string; json?: unknown }

/** One file of a domain, as the systems fetch it: https, no redirect, 200, JSON (content-type application/json). */
async function served(url: string, fetchFn: Fetch, timeoutMs: number): Promise<Served> {
  try {
    const r = await fetchFn(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (r.status >= 300 && r.status < 400) return { url, problem: `redirects (${r.status} to ${r.headers.get('location') ?? '?'}): iOS and Android do not follow redirects; serve it from the domain itself` };
    if (r.status !== 200) return { url, problem: `answers ${r.status}${r.status === 404 ? ' (no route: add the route handler, docs/guides/universal-links.md)' : ''}` };
    const type = (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    let json: unknown;
    try { json = JSON.parse(await r.text()); } catch { return { url, problem: `is not JSON (content-type ${type || 'none'})` }; }
    if (type !== 'application/json') return { url, json, problem: `content-type is ${type || 'missing'}, not application/json (Android's verifier refuses it)` };
    return { url, json };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    const code = err.cause?.code ?? '';
    // (a certificate Node refuses, iOS and Android refuse too: a failure, not the network)
    if (/CERT|SIGNATURE|ALTNAME/.test(code)) return { url, problem: `has a TLS certificate that is refused (${code}): iOS and Android refuse it too` };
    return { url, problem: `not reachable (${err.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000} s` : code || err.message})` };
  }
}

/** What a served apple-app-site-association lacks for the app: its id under applinks, the components of `links`. */
export function aasaProblems(json: unknown, appId: string, links: Links): string[] {
  const details = (json as { applinks?: { details?: unknown } })?.applinks?.details;
  if (!Array.isArray(details)) return ['no applinks.details'];
  const mine = details.filter((d) => { const ids = (d as { appIDs?: unknown; appID?: unknown }).appIDs ?? [(d as { appID?: unknown }).appID]; return Array.isArray(ids) && ids.includes(appId); });
  if (!mine.length) {
    const ids = details.flatMap((d) => (d as { appIDs?: string[] }).appIDs ?? [(d as { appID?: string }).appID ?? '?']);
    return [`applinks names ${ids.join(', ') || 'no app'}, not ${appId} (team id + bundle id)`];
  }
  const components = mine.flatMap((d) => (d as { components?: unknown[] }).components ?? []) as { '/'?: string; exclude?: boolean }[];
  const has = (p: string, exclude: boolean) => components.some((c) => c['/'] === p && !!c.exclude === exclude);
  const missing = [...links.exclude.filter((p) => !has(p, true)).map((p) => `exclude ${p}`), ...links.paths.filter((p) => !has(p, false)).map((p) => `path ${p}`)];
  return missing.length ? [`applinks components lack ${missing.join(', ')} (served: ${JSON.stringify(components)})`] : [];
}

/** What a served assetlinks.json lacks: a handle_all_urls statement for the package with the app's fingerprints. */
export function assetLinksProblems(json: unknown, pkg: string, fingerprints: string[]): string[] {
  if (!Array.isArray(json)) return ['not a JSON array'];
  const mine = json.filter((s) => s?.target?.namespace === 'android_app' && s?.target?.package_name === pkg && Array.isArray(s?.relation) && s.relation.includes('delegate_permission/common.handle_all_urls'));
  if (!mine.length) {
    const pkgs = json.map((s) => s?.target?.package_name).filter(Boolean);
    return [`no handle_all_urls statement for ${pkg}${pkgs.length ? ` (it names ${[...new Set(pkgs)].join(', ')})` : ''}`];
  }
  const served = new Set(mine.flatMap((s) => (s.target.sha256_cert_fingerprints ?? []).map(fingerprint)));
  const missing = fingerprints.filter((f) => !served.has(f));
  return missing.length ? [`its fingerprints lack ${missing.map((f) => f.slice(0, 11) + '…').join(', ')} (served: ${[...served].map((f) => String(f).slice(0, 11) + '…').join(', ') || 'none'})`] : [];
}

/**
 * `doctor`'s Universal links row: each domain's apple-app-site-association and assetlinks.json, fetched as iOS and Android
 * do (https, no redirect, JSON), compared with what the app needs (team id + bundle id and the paths; package and
 * fingerprints: android.sha256CertFingerprints, plus the upload key this machine signs with when it is not listed), and
 * the same for each app of `links.apps`.
 */
export async function linksCheck(p: Project, o: { fetch?: Fetch; timeoutMs?: number; keys?: { name: string; sha256: string }[] } = {}): Promise<{ status: 'ok' | 'warn' | 'fail' | 'info'; detail: string; fix?: string }> {
  let links: Links | null;
  try { links = appLinks(p); } catch (e) { return { status: 'fail', detail: (e as Error).message, fix: 'fix next-native.config.json "links" (docs/guides/universal-links.md)' }; }
  if (!links) return { status: 'info', detail: 'off (https links to your site open the browser; "links": { "domains": [...] } opens them in the app: docs/guides/universal-links.md)' };
  const fetchFn = o.fetch ?? (fetch as unknown as Fetch);
  const timeoutMs = o.timeoutMs ?? 5000;
  const problems: string[] = [];
  const config = p.config as never;
  let appId: string | null = null;
  try { appId = appleAppId(config); } catch (e) { problems.push(`iOS: ${(e as Error).message.replace(/^next-native\.config\.json: /, '')}`); }
  let android: { package: string; fingerprints: string[] } | null = null;
  try { android = androidApp(config); } catch (e) { problems.push(`Android: ${(e as Error).message.replace(/^next-native\.config\.json: /, '')}`); }
  // the upload key that signs this machine's release builds: in the list, else Android never verifies those builds
  const keys = o.keys ?? await localKeys(p);
  const upload = keys.find((k) => k.name.startsWith('upload key'));
  if (android && upload && !android.fingerprints.includes(upload.sha256)) problems.push(`Android: android.sha256CertFingerprints lacks the ${upload.name}, ${upload.sha256} (builds signed with it are not verified; Play App Signing: add Play's key too)`);
  const hosts = [...new Set(links.domains.map(hostOf).map((h) => h.replace(/^\*\./, '')))];
  // links.apps: the files must name them too
  const others = { ios: [] as string[], android: otherAndroidApps(links) };
  try { others.ios = otherAppleAppIds(config, links); } catch (e) { problems.push(`iOS: links.apps: ${(e as Error).message.replace(/^next-native\.config\.json: /, '')}`); }
  await Promise.all(hosts.map(async (host) => {
    const [aasa, assets] = await Promise.all([served(`https://${host}/.well-known/apple-app-site-association`, fetchFn, timeoutMs), served(`https://${host}/.well-known/assetlinks.json`, fetchFn, timeoutMs)]);
    if (aasa.problem) problems.push(`${host} apple-app-site-association ${aasa.problem}`);
    for (const id of aasa.json !== undefined && appId ? [appId, ...others.ios] : []) problems.push(...aasaProblems(aasa.json, id, links!).map((m) => `${host} apple-app-site-association: ${m}`));
    if (assets.problem) problems.push(`${host} assetlinks.json ${assets.problem}`);
    for (const a of assets.json !== undefined && android ? [android, ...others.android] : []) problems.push(...assetLinksProblems(assets.json, a.package, a.fingerprints).map((m) => `${host} assetlinks.json: ${m}`));
  }));
  const what = `${links.domains.join(', ')}${links.paths.join() === '*' ? '' : ` · paths ${links.paths.join(' ')}`}${links.exclude.length ? ` · exclude ${links.exclude.join(' ')}` : ''}`;
  const debug = keys.find((k) => k.name === 'debug key');
  const debugNote = debug && android && !android.fingerprints.includes(debug.sha256) ? `\ndebug builds (debug key ${debug.sha256}) are not verified: adb shell pm set-app-links-user-selection --user cur --package ${android.package} true ${hosts[0]}` : '';
  if (!problems.length) return { status: 'ok', detail: `${what}: both files match on ${hosts.join(', ')}`, ...(debugNote ? { fix: debugNote.trim() } : {}) };
  const unreachable = problems.every((m) => /not reachable/.test(m));
  let expected = '';
  try { expected = `\nwhat the app needs (the route handlers of @next-native/core/links serve it): apple-app-site-association ${JSON.stringify(appleAppSiteAssociationJSON(config))}`; } catch {}
  try { expected += `\nassetlinks.json ${JSON.stringify(assetLinksJSON(config))}`; } catch {}
  return { status: unreachable ? 'warn' : 'fail', detail: `${what}: ${problems.length} problem${problems.length > 1 ? 's' : ''}`,
    fix: `${problems.join('\n')}${expected}${debugNote}\n(docs/guides/universal-links.md)` };
}

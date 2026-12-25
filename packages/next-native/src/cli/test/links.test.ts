// next-native.config.json `links` (src/cli/links.ts, src/links): the config's checks, the two domain files and their route
// handlers, what the iOS entitlements / Info.plist and the Android manifest get, and doctor's Universal links row.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { renderManifest } from '../../../android/scripts/build-direct.mjs';
import { findToolchain } from '../../../android/scripts/toolchain.mjs';
import { appleAppSiteAssociation, appleAppSiteAssociationJSON, assetLinks, assetLinksJSON, fingerprint, linksOf, opensApp } from '../../links/index.ts';
import { androidLinks, iosLinksPlist, linksCheck } from '../links.ts';
import { iosSignInEntitlements } from '../sign-in.ts';
import { iosExtraPlist } from '../native-packages.ts';
import type { NNConfig, Project } from '../project.ts';
import { macOnly } from './host.ts';

const FP = '4F:36:B5:2C:0F:C4:7E:44:99:58:98:B3:51:D0:B5:1D:DD:B8:44:56:A4:84:AB:F3:A5:AD:37:AF:00:4F:3E:F5';
const FP2 = 'AA:'.repeat(31) + 'AB';
const config = (extra: Record<string, unknown> = {}) => ({ name: 'App', ios: { bundleId: 'dev.x.app', teamId: 'ABCDE12345', minIOS: '17.0' }, serverUrl: 'https://example.com', initialRoute: '/',
  android: { applicationId: 'dev.x.app', sha256CertFingerprints: [FP] }, links: { domains: ['example.com'] }, ...extra }) as unknown as NNConfig;
const project = (extra: Record<string, unknown> = {}): Project => ({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'nn-links-')), appName: 'App', out: '/x/.next-native', config: config(extra) });
const vectors = JSON.parse(fs.readFileSync(new URL('../../../ios/Tests/Routing/universal-links.json', import.meta.url), 'utf8'));

test('links: checked, with the defaults (every path, nothing excluded)', () => {
  assert.equal(linksOf({}), null);
  assert.deepEqual(linksOf({ links: { domains: ['Example.com', '*.example.org', 'dev.example.com?mode=developer'] } }),
    { domains: ['example.com', '*.example.org', 'dev.example.com?mode=developer'], paths: ['*'], exclude: [], apps: [] });
  for (const bad of [[], { domains: [] }, { domains: ['https://example.com'] }, { domains: ['example'] }, { domains: ['example.com'], paths: ['products/*'] },
    { domains: ['example.com'], exclude: '/admin' }, { domains: ['example.com'], path: ['/a'] }, { domains: ['example.com'], apps: {} },
    { domains: ['example.com'], apps: [{}] }, { domains: ['example.com'], apps: [{ ios: 'ABCDE12345.dev.x.beta' }] }, { domains: ['example.com'], apps: [{ ios: { bundleId: 'dev.x.beta', teamId: 'short' } }] },
    { domains: ['example.com'], apps: [{ android: { applicationId: 'dev.x.beta' } }] }, { domains: ['example.com'], apps: [{ android: { applicationId: 'dev.x.beta', sha256CertFingerprints: ['nope'] } }] },
    { domains: ['example.com'], apps: [{ web: {} }] }]) {
    assert.throws(() => linksOf({ links: bad }), /next-native\.config\.json: .*links/, JSON.stringify(bad));
  }
});

test('links: opensApp over the cases every twin shares (ios/Tests/Routing/universal-links.json)', () => {
  const links = linksOf({ links: vectors.links })!;
  let n = 0;
  for (const [url, want] of vectors.cases as [string, string | null][]) {
    if (want === null) continue; // (another site / scheme: the runtimes' host check, not opensApp)
    // (percent-encoded as the runtimes' URL parsers give it: a bare `%` as %25)
    const path = new URL(url).pathname.replace(/%(?![0-9a-f]{2})/gi, '%25');
    assert.equal(opensApp(path, links), want !== 'outside', url);
    n++;
  }
  assert.ok(n >= 14);
});

test('links: apple-app-site-association (excluded first) and assetlinks.json, merged with passkeys; the route handlers serve JSON', async () => {
  const c = config({ links: { domains: ['example.com'], paths: ['/holdings/*', '/'], exclude: ['/holdings/private/*'] }, passkeys: { domains: ['example.com'] } });
  assert.deepEqual(appleAppSiteAssociationJSON(c as never), {
    applinks: { details: [{ appIDs: ['ABCDE12345.dev.x.app'], components: [{ '/': '/holdings/private/*', exclude: true }, { '/': '/holdings/*' }, { '/': '/' }] }] },
    webcredentials: { apps: ['ABCDE12345.dev.x.app'] },
  });
  assert.deepEqual(assetLinksJSON(c as never), [{ relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
    target: { namespace: 'android_app', package_name: 'dev.x.app', sha256_cert_fingerprints: [FP] } }]);
  // links only: no webcredentials / get_login_creds; passkeys only: no applinks / handle_all_urls
  assert.deepEqual(Object.keys(appleAppSiteAssociationJSON(config() as never)), ['applinks']);
  assert.deepEqual(assetLinksJSON(config({ links: undefined, passkeys: { domains: ['example.com'] } }) as never)[0].relation, ['delegate_permission/common.get_login_creds']);
  const r = appleAppSiteAssociation(c as never)();
  assert.equal(r.headers.get('content-type'), 'application/json');
  assert.deepEqual(await r.json(), appleAppSiteAssociationJSON(c as never));
  assert.equal(((await assetLinks(c as never)().json()) as { target: { package_name: string } }[])[0].target.package_name, 'dev.x.app');
});

test('links.apps: other apps (a beta / test build) in both files beside the app, with the same paths; the app\'s own entries kept', () => {
  const FP3 = FP2.toLowerCase().replace(/:/g, '');
  const c = config({ links: { domains: ['example.com'], exclude: ['/privacy'], apps: [
    { ios: { bundleId: 'dev.x.beta' }, android: { applicationId: 'dev.x.beta', sha256CertFingerprints: [FP3] } },
    { ios: { bundleId: 'dev.x.other', teamId: 'OTHERTEAM1' } },
    { android: { applicationId: 'dev.x.app', sha256CertFingerprints: [FP2] } }, // (the app's own package: one more key of its statement)
  ] } });
  assert.deepEqual(linksOf(c as never)!.apps[0], { ios: { bundleId: 'dev.x.beta' }, android: { applicationId: 'dev.x.beta', sha256CertFingerprints: [FP2] } });
  assert.deepEqual(appleAppSiteAssociationJSON(c as never), { applinks: { details: [{ appIDs: ['ABCDE12345.dev.x.app', 'ABCDE12345.dev.x.beta', 'OTHERTEAM1.dev.x.other'],
    components: [{ '/': '/privacy', exclude: true }, { '/': '*' }] }] } });
  assert.deepEqual(assetLinksJSON(c as never), [
    { relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'dev.x.app', sha256_cert_fingerprints: [FP, FP2] } },
    { relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'dev.x.beta', sha256_cert_fingerprints: [FP2] } },
  ]);
  // a build of the beta itself (its config's own ids are the beta's): no id twice
  const beta = config({ ios: { bundleId: 'dev.x.beta', teamId: 'ABCDE12345' }, android: { applicationId: 'dev.x.beta', sha256CertFingerprints: [FP2] },
    links: { domains: ['example.com'], apps: [{ ios: { bundleId: 'dev.x.beta' }, android: { applicationId: 'dev.x.beta', sha256CertFingerprints: [FP2] } }] } });
  assert.deepEqual((appleAppSiteAssociationJSON(beta as never).applinks as { details: { appIDs: string[] }[] }).details[0].appIDs, ['ABCDE12345.dev.x.beta']);
  assert.equal(assetLinksJSON(beta as never).length, 1);
  // the app's build does not change: the entitlements and NNLinks name the domains only
  const p = project({ links: { domains: ['example.com'], apps: [{ ios: { bundleId: 'dev.x.beta' } }] } });
  assert.deepEqual(JSON.parse(androidLinks(p)), { domains: ['example.com'], paths: ['*'], exclude: [] });
});

test('links: the files say what is missing (team id, fingerprints, nothing to serve); fingerprints normalized', () => {
  assert.throws(() => appleAppSiteAssociationJSON(config({ ios: { bundleId: 'dev.x.app', teamId: null } }) as never), /ios\.teamId/);
  assert.throws(() => assetLinksJSON(config({ android: { applicationId: 'dev.x.app' } }) as never), /android\.sha256CertFingerprints/);
  assert.throws(() => assetLinksJSON(config({ android: { applicationId: 'dev.x.app', sha256CertFingerprints: ['nope'] } }) as never), /android\.sha256CertFingerprints/);
  assert.throws(() => appleAppSiteAssociationJSON(config({ links: undefined }) as never), /"links" or "passkeys"/);
  assert.equal(fingerprint(FP.replace(/:/g, '').toLowerCase()), FP);
  assert.equal(fingerprint('AB:CD'), null);
  // the package falls back to ios.bundleId, as the builds take it
  assert.equal((assetLinksJSON(config({ android: { sha256CertFingerprints: [FP] } }) as never)[0].target as { package_name: string }).package_name, 'dev.x.app');
});

test('links: iOS applinks: beside webcredentials:, Info.plist NNLinks (plutil reads it); Android NN_LINKS without ?mode=developer', () => {
  const p = project({ links: { domains: ['example.com', 'dev.example.com?mode=developer'], exclude: ['/admin/*'] }, passkeys: { domains: ['example.com'] } });
  assert.deepEqual(iosSignInEntitlements(p)['com.apple.developer.associated-domains'], ['webcredentials:example.com', 'applinks:example.com', 'applinks:dev.example.com?mode=developer']);
  assert.match(iosExtraPlist(p), /<key>NNLinks<\/key>/);
  if (!macOnly) {
    const file = path.join(os.tmpdir(), `nn-plist-links-${process.pid}.plist`);
    fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${iosLinksPlist(p)}</dict></plist>`);
    try {
      assert.deepEqual(JSON.parse(execFileSync('plutil', ['-extract', 'NNLinks', 'json', '-o', '-', file], { encoding: 'utf8' })),
        { domains: ['example.com', 'dev.example.com'], paths: ['*'], exclude: ['/admin/*'] });
    } finally { fs.rmSync(file, { force: true }); }
  }
  assert.deepEqual(JSON.parse(androidLinks(p)), { domains: ['example.com', 'dev.example.com'], paths: ['*'], exclude: ['/admin/*'] });
  assert.equal(androidLinks(project({ links: undefined })), '');
  assert.equal(iosLinksPlist(project({ links: undefined })), '');
  assert.equal(iosSignInEntitlements(project({ links: undefined }))['com.apple.developer.associated-domains'], undefined);
});

const appLinksFilter = (m: string) => /<intent-filter android:autoVerify="true">([\s\S]*?)<\/intent-filter>/.exec(m)?.[1] ?? '';
const manifest = (links?: object) => renderManifest({ applicationId: 'dev.x.app', label: 'X', activity: 'A', config: 'release', permissions: [], links });

test('links: the manifest gets a verified https filter on the hosts and paths, the meta-data and a browser query; nothing without links', () => {
  const m = manifest({ domains: ['example.com', '*.example.org'], paths: ['/holdings/*', '/', '/a/*.pdf'], exclude: [] });
  const filter = appLinksFilter(m);
  assert.match(filter, /<data android:scheme="https" \/>/);
  assert.match(filter, /<data android:host="example\.com" \/>\s*<data android:host="\*\.example\.org" \/>/);
  assert.match(filter, /<data android:pathPrefix="\/holdings\/" \/>\s*<data android:path="\/" \/>\s*<data android:pathPattern="\/a\/\.\*\\\\\.pdf" \/>/);
  assert.doesNotMatch(filter, /uri-relative-filter-group/); // (no exclude: the filter's own paths, as before Android 15)
  assert.match(m, /<meta-data android:name="dev\.nextnative\.links" android:value="\{&quot;domains&quot;/);
  assert.match(m, /<queries><intent><action android:name="android\.intent\.action\.VIEW" \/><category android:name="android\.intent\.category\.BROWSABLE" \/><data android:scheme="https" \/>/);
  assert.doesNotMatch(appLinksFilter(manifest({ domains: ['example.com'], paths: ['*'], exclude: [] })), /android:path|uri-relative/);
  assert.doesNotMatch(manifest(), /autoVerify|dev\.nextnative\.links|<queries>/);
});

/** AOSP PatternMatcher.matchGlobPattern (pathPattern), line for line: `.` any character, `x*` / `.*` repeat, `\\`
 *  escapes. `.*` followed by c skips to the FIRST c of the path and never tries a later one (no backtracking). */
function simpleGlob(pattern: string, match: string): boolean {
  const NP = pattern.length, NM = match.length, at = (i: number) => (i < NP ? pattern[i] : '\0');
  if (NP <= 0) return NM <= 0;
  let ip = 0, im = 0, next = pattern[0];
  while (ip < NP && im < NM) {
    let c = next;
    next = at(++ip);
    const escaped = c === '\\';
    if (escaped) { c = next; next = at(++ip); }
    if (next === '*') {
      if (!escaped && c === '.') {
        if (ip >= NP - 1) return true;
        next = pattern[++ip];
        if (next === '\\') next = at(++ip);
        do { if (match[im] === next) break; im++; } while (im < NM);
        if (im === NM) return false;
        next = at(++ip);
        im++;
      } else {
        do { if (match[im] !== c) break; im++; } while (im < NM);
        next = at(++ip);
      }
    } else {
      if (c !== '.' && match[im] !== c) return false;
      im++;
    }
  }
  if (ip >= NP && im >= NM) return true;
  return ip === NP - 2 && pattern[ip] === '.' && pattern[ip + 1] === '*';
}

/** Android's IntentFilter.matchData for a link on a host the filter lists (AOSP IntentFilter / UriRelativeFilterGroup):
 *  the filter's own path <data> OR the first <uri-relative-filter-group> whose <data> all match (allow / block), none
 *  = no match; below API 35 the groups are not parsed. PatternMatcher: path, pathPrefix, pathSuffix, pathPattern
 *  (simpleGlob); Uri.getPath(): decoded, not normalized. */
function androidOpens(filter: string, url: string, api: number): boolean {
  const matches = (attrs: string, path: string) => [...attrs.matchAll(/android:(path|pathPrefix|pathSuffix|pathPattern)="([^"]*)"/g)].every(([, k, raw]) => {
    const v = raw.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\\(.)/g, '$1'); // (aapt2 reads `\\x` as `x`)
    return k === 'path' ? path === v : k === 'pathPrefix' ? path.startsWith(v) : k === 'pathSuffix' ? path.endsWith(v) : simpleGlob(v, path);
  });
  const raw = /^https?:\/\/[^/?#]*([^?#]*)/i.exec(url)![1];
  let path: string;
  try { path = decodeURIComponent(raw); } catch { path = raw; }
  const groups = [...filter.matchAll(/<uri-relative-filter-group( android:allow="false")?>([\s\S]*?)<\/uri-relative-filter-group>/g)];
  const own = [...filter.replace(/<uri-relative-filter-group[\s\S]*?<\/uri-relative-filter-group>/g, '').matchAll(/<data (android:path\w*="[^"]*") \/>/g)].map((d) => d[1]);
  if (api < 35 || !groups.length) return !own.length || own.some((d) => matches(d, path));
  if (own.some((d) => matches(d, path))) return true;
  const first = groups.find((g) => [...g[2].matchAll(/<data ([^>]*?) ?\/>/g)].every((d) => matches(d[1], path)));
  return !!first && !first[1];
}

test('links: with `exclude`, Android 15+ groups keep excluded and unlisted paths out of the app (the shared vectors); below 15 the app gets them and sends them on', () => {
  const links = linksOf({ links: vectors.links })!;
  const filter = appLinksFilter(manifest(links));
  // the exclusions first (the first group that matches decides), then the paths; no path <data> of the filter's own
  assert.match(filter, /<data android:host="\*\.example\.org" \/>\s*<!--[^>]*-->\s*<uri-relative-filter-group android:allow="false"><data android:pathPrefix="\/holdings\/private\/" \/><\/uri-relative-filter-group>\s*<uri-relative-filter-group><data android:pathPrefix="\/holdings\/" \/><\/uri-relative-filter-group>\s*<uri-relative-filter-group><data android:path="\/" \/><\/uri-relative-filter-group>/);
  assert.doesNotMatch(filter.replace(/<uri-relative-filter-group[\s\S]*?<\/uri-relative-filter-group>/g, ''), /android:path/);
  const differ: string[] = [];
  let n = 0;
  for (const [url, want] of vectors.cases as [string, string | null][]) {
    if (want === null) continue;
    const runtime = want !== 'outside';
    assert.equal(androidOpens(filter, url, 34), true, url); // (below 15: every path of the hosts; NNUniversalLinks decides)
    if (androidOpens(filter, url, 35) !== runtime) differ.push(url); else n++;
  }
  assert.ok(n >= 20, String(n));
  // they differ only where the runtime reads more than a filter can: `.` / `..` segments and repeated slashes (it
  // normalizes them), a path not UTF-8 when decoded (outside), the empty path (`/`; the filter's own `path="/"` did not
  // match it either): the app still decides those (NNUniversalLinks: a link it gets and does not open goes on)
  for (const url of differ) assert.match(/^https?:\/\/[^/?#]*([^?#]*)/.exec(url)![1], /\/\.|\/\/|%2e|%FF|^$/i, url);
  // `paths` every path (the default) with `exclude`: an allow-all group last, so the host's root opens too
  const all = appLinksFilter(manifest({ domains: ['example.com'], paths: ['*'], exclude: ['/api/*', '/privacy'] }));
  assert.match(all, /<uri-relative-filter-group android:allow="false"><data android:pathPrefix="\/api\/" \/><\/uri-relative-filter-group>\s*<uri-relative-filter-group android:allow="false"><data android:path="\/privacy" \/><\/uri-relative-filter-group>\s*<uri-relative-filter-group><data android:pathPattern="\.\*" \/><\/uri-relative-filter-group>/);
  for (const [url, want] of [['https://example.com', true], ['https://example.com/a/b?x#y', true], ['https://example.com/api/x', false], ['https://example.com/privacy', false], ['https://example.com/privacy/more', true], ['https://example.com/%61pi/x', false]] as const) {
    assert.equal(androidOpens(all, url, 35), want, url);
  }
});

test('links: Android 15+ groups match a `*` inside a pattern as the runtime does (PatternMatcher does not backtrack)', () => {
  // the device (API 37): with the group
  // pathPattern /d/.*\.pdf, /d/a.b.pdf started the app and /d/x.pdf did not
  const before = '<uri-relative-filter-group android:allow="false"><data android:pathPattern="/d/.*\\\\.pdf" /></uri-relative-filter-group><uri-relative-filter-group><data android:pathPattern=".*" /></uri-relative-filter-group>';
  assert.equal(androidOpens(before, 'https://example.com/d/a.b.pdf', 35), true);
  assert.equal(androidOpens(before, 'https://example.com/d/x.pdf', 35), false);
  // one `*` inside: a pathPattern (the prefix, then as many characters as the suffix) and a pathSuffix, both in the group
  const links = { domains: ['example.com'], paths: ['/', '/p/*', '/d/*', '/a/*.pdf', '/b/*/z'], exclude: ['/d/*.pdf', '/p/*@2x.png', '/p/**/raw'], apps: [] };
  const filter = appLinksFilter(manifest(links));
  for (const p of ['/d/a.b.pdf', '/d/x.pdf', '/d/.pdf', '/d/pdf', '/d.pdf', '/dx/a.pdf', '/d/a.pdf/x', '/d/a.pdf.pdf', '/p/i.n@2x.png', '/p/@2x.png', '/p/@2x.pn',
    '/p/a.b/c', '/p/a/raw', '/p/raw', '/p/x/raw/y', '/a/b.c.pdf', '/a/.pdf', '/a/pdf', '/a/b.c.pdf.x', '/b/x/y/z', '/b/z', '/b/zz', '/', '/x']) {
    assert.equal(androidOpens(filter, `https://example.com${p}`, 35), opensApp(p, links), p);
  }
  assert.match(filter, /<uri-relative-filter-group android:allow="false"><data android:pathPattern="\/d\/\.\.\.\.\.\*" android:pathSuffix="\.pdf" \/>/);
  assert.match(filter, /android:pathSuffix="\\@2x\.png"/);
  // two `*` with text between them stay a pathPattern, and miss a path where that text comes twice (guide, LIMITS)
  const two = { domains: ['example.com'], paths: ['/f/*'], exclude: ['/f/*/v*.pdf'], apps: [] }, twoFilter = appLinksFilter(manifest(two));
  for (const [p, android] of [['/f/a/v1.pdf', false], ['/f/a/b/v1.pdf', true], ['/f/a/b', true]] as const) {
    assert.equal(androidOpens(twoFilter, `https://example.com${p}`, 35), android, p);
    assert.equal(opensApp(p, two), p === '/f/a/b', p);
  }
  // without `exclude`, one `*` inside is the filter's own pathPattern: the same miss (guide, LIMITS)
  assert.equal(androidOpens(appLinksFilter(manifest({ domains: ['example.com'], paths: ['/f/*.pdf'], exclude: [] })), 'https://example.com/f/a.b.pdf', 35), false);
});

test('links: aapt2 compiles the exclusion groups (android:allow, their order) into the APK manifest', (t) => {
  const tc = findToolchain();
  if (!tc.aapt2 || !tc.platform) return t.skip('no Android build-tools / platform');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-links-aapt2-'));
  try {
    const filter = appLinksFilter(manifest({ domains: ['example.com'], paths: ['/', '/p/*', '/a/*.pdf'], exclude: ['/p/private/*', '/p/*@2x.png'] }));
    fs.writeFileSync(path.join(dir, 'm.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.x.app"><application><activity android:name=".A" android:exported="true"><intent-filter android:autoVerify="true">${filter}</intent-filter></activity></application></manifest>`);
    execFileSync(tc.aapt2, ['link', '-o', path.join(dir, 'u.apk'), '-I', tc.platform, '--manifest', path.join(dir, 'm.xml'), '--min-sdk-version', '29', '--target-sdk-version', '36'], { stdio: 'pipe' });
    const tree = execFileSync(tc.aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', path.join(dir, 'u.apk')], { encoding: 'utf8' });
    // each group, in order: its allow (a framework attribute: 0x0101…; absent = true) and its data's path attribute
    const groups = tree.split(/E: uri-relative-filter-group/).slice(1).map((g) => [
      /android:allow\(0x0101[0-9a-f]{4}\)=(\w+)/.exec(g)?.[1] ?? 'true',
      ...[...g.matchAll(/android:(path\w*)\(0x0101[0-9a-f]{4}\)="([^"]*)"/g)].map((m) => m.slice(1).join('=')),
    ].join(' '));
    assert.deepEqual(groups, ['false pathPrefix=/p/private/', 'false pathPattern=/p/........* pathSuffix=@2x.png', 'true path=/', 'true pathPrefix=/p/', 'true pathPattern=/a/.....* pathSuffix=.pdf'], tree);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

type Reply = { status?: number; type?: string | null; body?: unknown; location?: string; error?: Error };
const fakeFetch = (replies: Record<string, Reply>) => async (url: string) => {
  const r = replies[url] ?? { status: 404, body: 'not found', type: 'text/html' };
  if (r.error) throw r.error;
  const headers = new Map<string, string>();
  if (r.type !== null) headers.set('content-type', r.type ?? 'application/json');
  if (r.location) headers.set('location', r.location);
  return { status: r.status ?? 200, headers: { get: (n: string) => headers.get(n) ?? null }, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
};
const AASA = 'https://example.com/.well-known/apple-app-site-association', ASSETS = 'https://example.com/.well-known/assetlinks.json';

test('doctor Universal links: off, both files right, and each mismatch named', async () => {
  assert.equal((await linksCheck(project({ links: undefined }), { keys: [] })).status, 'info');
  const p = project({ links: { domains: ['example.com'], paths: ['/holdings/*'], exclude: ['/holdings/private/*'] } });
  const good = { [AASA]: { body: appleAppSiteAssociationJSON(p.config as never) }, [ASSETS]: { body: assetLinksJSON(p.config as never) } };
  const ok = await linksCheck(p, { fetch: fakeFetch(good), keys: [] });
  assert.equal(ok.status, 'ok', ok.fix);
  assert.match(ok.detail, /both files match on example\.com/);
  const wrong = (replies: Record<string, Reply>, keys: { name: string; sha256: string }[] = []) => linksCheck(p, { fetch: fakeFetch({ ...good, ...replies }), keys });
  let r = await wrong({ [AASA]: { status: 301, location: 'https://www.example.com/.well-known/apple-app-site-association' } });
  assert.equal(r.status, 'fail');
  assert.match(r.fix!, /apple-app-site-association redirects \(301 to https:\/\/www\.example\.com/);
  r = await wrong({ [ASSETS]: { type: 'text/plain', body: assetLinksJSON(p.config as never) } });
  assert.match(r.fix!, /assetlinks\.json content-type is text\/plain, not application\/json/);
  r = await wrong({ [AASA]: { body: { applinks: { details: [{ appIDs: ['OTHERTEAM1.dev.x.app'], components: [{ '/': '*' }] }] } } } });
  assert.match(r.fix!, /names OTHERTEAM1\.dev\.x\.app, not ABCDE12345\.dev\.x\.app/);
  r = await wrong({ [AASA]: { body: { applinks: { details: [{ appIDs: ['ABCDE12345.dev.x.app'], components: [{ '/': '/holdings/*' }] }] } } } });
  assert.match(r.fix!, /components lack exclude \/holdings\/private\/\*/);
  r = await wrong({ [ASSETS]: { body: [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'dev.other', sha256_cert_fingerprints: [FP] } }] } });
  assert.match(r.fix!, /no handle_all_urls statement for dev\.x\.app \(it names dev\.other\)/);
  r = await wrong({ [ASSETS]: { body: [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'dev.x.app', sha256_cert_fingerprints: [FP2] } }] } });
  assert.match(r.fix!, /fingerprints lack 4F:36:B5:2C…/);
  r = await wrong({ [ASSETS]: { status: 404, type: 'text/html', body: '<html>' } });
  assert.match(r.fix!, /assetlinks\.json answers 404 \(no route/);
  // links.apps: the files must name them too
  const pa = project({ links: { domains: ['example.com'], apps: [{ ios: { bundleId: 'dev.x.beta' }, android: { applicationId: 'dev.x.beta', sha256CertFingerprints: [FP2] } }] } });
  const plain = project();
  const old = { [AASA]: { body: appleAppSiteAssociationJSON(plain.config as never) }, [ASSETS]: { body: assetLinksJSON(plain.config as never) } };
  r = await linksCheck(pa, { fetch: fakeFetch(old), keys: [] });
  assert.equal(r.status, 'fail');
  assert.match(r.fix!, /applinks names ABCDE12345\.dev\.x\.app, not ABCDE12345\.dev\.x\.beta/);
  assert.match(r.fix!, /no handle_all_urls statement for dev\.x\.beta \(it names dev\.x\.app\)/);
  const served = { [AASA]: { body: appleAppSiteAssociationJSON(pa.config as never) }, [ASSETS]: { body: assetLinksJSON(pa.config as never) } };
  assert.equal((await linksCheck(pa, { fetch: fakeFetch(served), keys: [] })).status, 'ok');
  // the upload key this machine signs with, not listed
  r = await wrong({}, [{ name: 'upload key (upload.jks)', sha256: FP2 }]);
  assert.match(r.fix!, /lacks the upload key \(upload\.jks\), AA:AA/);
  // the expected files come with the fix
  assert.match(r.fix!, /what the app needs .*"appIDs":\["ABCDE12345\.dev\.x\.app"\]/);
  // unreachable only: a warning (offline), not a failure
  r = await linksCheck(p, { fetch: fakeFetch({ [AASA]: { error: Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }) }, [ASSETS]: { error: Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }) } }), keys: [] });
  assert.equal(r.status, 'warn');
  assert.match(r.fix!, /not reachable \(ENOTFOUND\)/);
  // a certificate Node refuses: a failure (the systems refuse it too)
  const tls = Object.assign(new Error('fetch failed'), { cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } });
  r = await linksCheck(p, { fetch: fakeFetch({ [AASA]: { error: tls }, [ASSETS]: { error: tls } }), keys: [] });
  assert.equal(r.status, 'fail');
  assert.match(r.fix!, /TLS certificate that is refused \(UNABLE_TO_VERIFY_LEAF_SIGNATURE\)/);
  // the debug key, not listed: how to open links in a debug build anyway
  r = await linksCheck(p, { fetch: fakeFetch(good), keys: [{ name: 'debug key', sha256: FP2 }] });
  assert.equal(r.status, 'ok');
  assert.match(r.fix!, /pm set-app-links-user-selection --user cur --package dev\.x\.app true example\.com/);
});

// next-native.config.json `signIn` (SPEC §14 "OAuth sign-in", docs/guides/sign-in-with-google.md): which sign-in flows
// open in the system's browser session instead of the in-app sheet, and how they come back.
//
//   "signIn": { "systemBrowser": ["accounts.google.com", "facebook.com", "appleid.apple.com", "provider=google", …],
//               "scheme": "nn-<ios.bundleId>", "ephemeral": false, "callback": "scheme", "apple": false }
//
// A flow is a navigation to another origin whose query names a way back to the app (`redirect_uri`, `redirect_to`, …:
// the in-app sheet's rule, NNAuthSheet). It opens in the system browser when the URL's host is an entry or below one
// (`facebook.com` covers www. and m.), when one of its query parameters is an entry `name=value` (`provider=google`:
// Supabase's `/auth/v1/authorize?provider=google`), or with "all". The defaults are the providers that refuse embedded
// web views (Google since 2016/2021, Facebook since 2021:) and Apple (its web flow
// answers with a form_post; Safari's session can use the device's Apple Account): every other provider keeps
// the sheet, which needs no server helper and works with `next dev` on any library. Each twin has the same defaults
// (NNSystemSignIn.swift / .kt) and reads the app's values from Info.plist `NNSignIn` / the manifest's meta-data.
// A flow whose authorize URL asks `response_mode=form_post` (Sign in with Apple's web flow) always opens in the system
// browser: the sheet cannot hand a POST back. `apple: true`: Sign in with Apple's native sheet (@next-native/core/auth
// signInWithApple): the `com.apple.developer.applesignin` entitlement; off, nothing is added (docs/guides/sign-in-with-apple.md).
import fs from 'node:fs';
import path from 'node:path';
import { type ESTree, parseSync, Visitor } from 'rolldown/utils';
import { isUseWebSource } from '../compiler/client-modules.ts';
import type { Project } from './project.ts';
import { UserError } from './util/log.ts';
import { iosLinkDomains } from './links.ts';

export const DEFAULT_SYSTEM_BROWSER = ['accounts.google.com', 'facebook.com', 'appleid.apple.com', 'provider=google', 'provider=facebook', 'provider=apple'];

export interface SignInConfig {
  /** hosts (and their subdomains) or `name=value` query parameters whose flows need the system browser, or "all" */
  systemBrowser: string[] | 'all';
  /** the URL scheme the server's helper (@next-native/core/auth) sends the flow back to */
  scheme: string;
  /** iOS: prefersEphemeralWebBrowserSession (no Safari cookies: the provider asks again, no "wants to use" alert) */
  ephemeral: boolean;
  /** `scheme` (default: the helper hands back) or `https`: the callback URL itself, caught by the session (iOS 17.4+
   *  with an associated domain, Chrome's Auth Tab with Digital Asset Links); no helper, production https servers only */
  callback: 'scheme' | 'https';
  /** Sign in with Apple's native sheet on iOS: the entitlement (the App ID needs the capability) */
  apple: boolean;
  /** whether next-native.config.json has `signIn` (else the runtime's defaults, nothing written) */
  configured: boolean;
}

/** `nn-<ios.bundleId>`, lowercase: the scheme every next-native app already registers (NNDeepLink). */
export const defaultScheme = (p: Project) => `nn-${p.config.ios.bundleId}`.toLowerCase();

/** The app's `signIn`, checked. */
export function signInConfig(p: Project): SignInConfig {
  const raw = (p.config as { signIn?: unknown }).signIn;
  const out: SignInConfig = { systemBrowser: DEFAULT_SYSTEM_BROWSER, scheme: defaultScheme(p), ephemeral: false, callback: 'scheme', apple: false, configured: raw !== undefined && raw !== null };
  if (!out.configured) return out;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new UserError('next-native.config.json: "signIn" must be an object, e.g. {"systemBrowser": "all"}');
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === 'systemBrowser') {
      if (v === 'all') out.systemBrowser = 'all';
      else if (Array.isArray(v) && v.every((e) => typeof e === 'string' && /^[\w.-]+(=[\w.-]+)?$/.test(e))) out.systemBrowser = v.map((e) => e.toLowerCase());
      else throw new UserError('next-native.config.json: signIn.systemBrowser must be "all" or a list of hosts ("accounts.google.com") and query parameters ("provider=google")');
    } else if (k === 'scheme') {
      if (typeof v !== 'string' || !/^[a-z][a-z0-9+.-]*$/i.test(v) || /^(https?|file|data|javascript|about|blob)$/i.test(v)) throw new UserError('next-native.config.json: signIn.scheme must be a URL scheme of the app, e.g. "com.example.app" (letters, digits, + . -)');
      out.scheme = v.toLowerCase();
    } else if (k === 'ephemeral') {
      if (typeof v !== 'boolean') throw new UserError('next-native.config.json: signIn.ephemeral must be true or false');
      out.ephemeral = v;
    } else if (k === 'callback') {
      if (v !== 'scheme' && v !== 'https') throw new UserError('next-native.config.json: signIn.callback must be "scheme" or "https"');
      out.callback = v;
    } else if (k === 'apple') {
      if (typeof v !== 'boolean') throw new UserError('next-native.config.json: signIn.apple must be true or false (Sign in with Apple\'s native sheet: the entitlement)');
      out.apple = v;
    } else throw new UserError(`next-native.config.json: unknown signIn field "${k}" (next-native knows "systemBrowser", "scheme", "ephemeral", "callback", "apple")`);
  }
  return out;
}

const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The runtime's copy: `{"systemBrowser": …, "scheme": …, "ephemeral": …, "callback": …, "apple": …}`. */
export function signInRuntimeJSON(p: Project): string | null {
  const c = signInConfig(p);
  if (!c.configured) return null;
  const d = { systemBrowser: c.systemBrowser, scheme: c.scheme, ephemeral: c.ephemeral, callback: c.callback, apple: c.apple };
  return JSON.stringify(d);
}

/** Info.plist `NNSignIn` (Navigation/NNSystemSignIn.swift reads it); nothing without `signIn`. iOS needs no URL type
 *  for the scheme: ASWebAuthenticationSession takes the callback itself, only for the app that started it. */
export function iosSignInPlist(p: Project): string {
  const c = signInConfig(p);
  if (!c.configured) return '';
  const list = c.systemBrowser === 'all' ? '<string>all</string>' : `<array>${c.systemBrowser.map((e) => `<string>${xml(e)}</string>`).join('')}</array>`;
  return `<key>NNSignIn</key><dict><key>systemBrowser</key>${list}<key>scheme</key><string>${xml(c.scheme)}</string>`
    + `<key>ephemeral</key>${c.ephemeral ? '<true/>' : '<false/>'}<key>callback</key><string>${c.callback}</string>`
    + `<key>apple</key>${c.apple ? '<true/>' : '<false/>'}</dict>`;
}

/** next-native.config.json `passkeys.domains`: the relying party ids (domains) the app's passkeys belong to
 *  (navigator.credentials, docs/guides/passkeys.md). iOS: one `webcredentials:<domain>` associated domain each (the domain
 *  serves /.well-known/apple-app-site-association naming the app); Android needs nothing in the app (the domain's
 *  /.well-known/assetlinks.json names it). Absent: [] (nothing added). */
export function passkeyDomains(p: Project): string[] {
  const raw = (p.config as { passkeys?: unknown }).passkeys;
  if (raw === undefined || raw === null) return [];
  const domains = typeof raw === 'object' && !Array.isArray(raw) ? (raw as { domains?: unknown }).domains : undefined;
  // a host name (a `?mode=developer` suffix allowed: iOS then fetches the file from the domain itself, development builds only)
  if (!Array.isArray(domains) || !domains.length || !domains.every((d) => typeof d === 'string' && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(\?mode=developer)?$/i.test(d))) {
    throw new UserError('next-native.config.json: "passkeys" must be { "domains": ["example.com"] } (the relying party ids your passkeys use: the server\'s domain or a parent of it)');
  }
  return domains.map((d) => d.toLowerCase());
}

/** iOS entitlements: `apple` → Sign in with Apple; `callback: "https"` → the server's host as a `webcredentials:`
 *  associated domain (it must serve /.well-known/apple-app-site-association naming the app); `passkeys.domains` → one
 *  `webcredentials:` each; `links.domains` → one `applinks:` each (links.ts: universal links). */
export function iosSignInEntitlements(p: Project): Record<string, unknown> {
  const c = signInConfig(p);
  const out: Record<string, unknown> = {};
  if (c.apple) out['com.apple.developer.applesignin'] = ['Default'];
  const domains = [...passkeyDomains(p).map((d) => `webcredentials:${d}`), ...iosLinkDomains(p)];
  if (c.callback === 'https' && p.config.serverUrl?.startsWith('https://')) domains.unshift(`webcredentials:${new URL(p.config.serverUrl).hostname}`);
  if (domains.length) out['com.apple.developer.associated-domains'] = [...new Set(domains)];
  return out;
}

/** build-direct.mjs NN_SIGN_IN: the runtime's JSON and the scheme Android must route to the app (`{json, scheme}`), or ''. */
export function androidSignIn(p: Project, applicationId: string): string {
  const c = signInConfig(p);
  const own = `nn-${applicationId}`.toLowerCase();
  if (!c.configured && c.scheme === own) return '';
  // `queries`: the Custom Tabs services, to find the browser's Auth Tab (https callbacks need it: Android 11+ hides them)
  return JSON.stringify({ json: signInRuntimeJSON(p) ?? JSON.stringify({ scheme: c.scheme }), scheme: c.scheme === own ? null : c.scheme, queries: c.callback === 'https' });
}

/** WebAuthn libraries (passkeys in the browser): their use needs passkeys.domains natively. */
const WEBAUTHN_LIBRARIES = ['@simplewebauthn/browser', '@github/webauthn-json', '@passwordless-id/webauthn'];
const WEBAUTHN_USE = /\bPublicKeyCredential\b|\bnavigator\s*\??\.\s*credentials\b/;

// Documentation can quote calls and package names. Parse only candidates so executable
// template substitutions count, but template text, comments and JSX text do not.
function passkeyUse(file: string, code: string): { api: boolean; library: boolean } {
  const api = WEBAUTHN_USE.test(code);
  const library = WEBAUTHN_LIBRARIES.some((name) => code.includes(name));
  if (!api && !library) return { api, library };
  const parsed = parseSync(file.replace(/\.js$/, '.jsx'), code);
  if (parsed.errors.length) return { api, library }; // preserve the conservative check on invalid source
  const use = { api: false, library: false };
  function imported(source: ESTree.Argument | null | undefined) {
    // Follow only expressions that can supply the module name. A condition or
    // type annotation can mention a package without loading it.
    switch (source?.type) {
      case 'ParenthesizedExpression':
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'TSNonNullExpression':
        imported(source.expression);
        return;
      case 'ConditionalExpression':
        imported(source.consequent);
        imported(source.alternate);
        return;
    }
    // A template with substitutions can still identify the package if the slash
    // introducing its subpath is already in the first literal segment.
    const name = source?.type === 'Literal' ? source.value
      : source?.type === 'TemplateLiteral' ? source.quasis[0].value.cooked : null;
    if (typeof name !== 'string') return;
    const complete = source?.type !== 'TemplateLiteral' || !source.expressions.length;
    if (WEBAUTHN_LIBRARIES.some((pkg) => (complete && name === pkg) || name.startsWith(pkg + '/'))) use.library = true;
  }
  new Visitor({
    Identifier(node) { if (node.name === 'PublicKeyCredential') use.api = true; },
    MemberExpression(node) {
      if (node.computed || node.property.type !== 'Identifier' || node.property.name !== 'credentials') return;
      const obj = node.object;
      if ((obj.type === 'Identifier' && obj.name === 'navigator') ||
          (obj.type === 'MemberExpression' && !obj.computed && obj.property.type === 'Identifier' && obj.property.name === 'navigator')) use.api = true;
    },
    ImportDeclaration(node) { if (node.importKind !== 'type') imported(node.source); },
    ExportNamedDeclaration(node) { if (node.exportKind !== 'type') imported(node.source); },
    ExportAllDeclaration(node) { if (node.exportKind !== 'type') imported(node.source); },
    ImportExpression(node) { imported(node.source); },
    CallExpression(node) {
      if (node.callee.type === 'Identifier' && node.callee.name === 'require') imported(node.arguments[0]);
    },
  }).visit(parsed.program);
  return use;
}

/** The sign-in libraries `doctor` knows, by package, and where their callback route usually is. */
const LIBRARIES: { pkg: string; name: string; route: string }[] = [
  { pkg: 'next-auth', name: 'Auth.js', route: 'app/api/auth/[...nextauth]/route.ts: export const { GET, POST } = withNativeSignIn(handlers);' },
  { pkg: 'better-auth', name: 'Better Auth', route: 'app/api/auth/[...all]/route.ts: export const { GET, POST } = withNativeSignIn(toNextJsHandler(auth));' },
  { pkg: '@supabase/ssr', name: 'Supabase Auth', route: 'app/auth/callback/route.ts: export const GET = withNativeSignIn(async (request) => { … exchangeCodeForSession … });' },
];

/** `doctor`'s Sign-in row: the scheme, the sign-in libraries in package.json and whether a route file uses the helper. */
export function signInCheck(p: Project, read: (f: string) => string | null = readFile, files: string[] = routeFiles(p.dir), sources: string[] = appSources(p.dir)): { status: 'ok' | 'warn' | 'info'; detail: string; fix?: string } {
  const c = signInConfig(p);
  // Sign in with Apple's native sheet: signInWithApple in the app's code needs signIn.apple (the entitlement)
  const appleCalls = sources.filter((f) => /\bsignInWithApple\b/.test(read(f) ?? '')).map((f) => path.relative(p.dir, f));
  if (appleCalls.length && !c.apple) {
    return { status: 'warn', detail: `signInWithApple in ${appleCalls.slice(0, 3).join(', ')} without signIn.apple: iOS rejects it (ERR_NOT_CONFIGURED)`,
      fix: 'set "signIn": { "apple": true } in next-native.config.json (the com.apple.developer.applesignin entitlement; the App ID needs the Sign in with Apple capability: docs/guides/sign-in-with-apple.md)' };
  }
  const apple = c.apple ? ' · Sign in with Apple: entitlement on (the App ID needs the capability)' : '';
  // passkeys: navigator.credentials / PublicKeyCredential (or a WebAuthn library) without passkeys.domains: iOS rejects every
  // ceremony (no associated domain)
  const domains = passkeyDomains(p);
  let deps: Record<string, string> = {};
  try { const pkg = JSON.parse(read(path.join(p.dir, 'package.json')) ?? '{}'); deps = { ...pkg.dependencies, ...pkg.devDependencies }; } catch {}
  const webauthn = WEBAUTHN_LIBRARIES.filter((l) => deps[l]);
  const calls: string[] = [], inIsland: string[] = [];
  for (const file of sources) {
    const code = read(file) ?? '';
    const { api, library } = passkeyUse(file, code);
    if (api) calls.push(path.relative(p.dir, file));
    if ((api || library) && isUseWebSource(code)) inIsland.push(path.relative(p.dir, file));
  }
  if ((webauthn.length || calls.length) && !domains.length) {
    return { status: 'warn', detail: `passkeys (${[...webauthn, ...calls.slice(0, 2)].join(', ')}) without passkeys.domains: iOS rejects them (NotAllowedError: no associated domain)`,
      fix: 'add "passkeys": { "domains": ["<your rp id>"] } to next-native.config.json, serve apple-app-site-association / assetlinks.json on that domain and list the app\'s origins on the server (docs/guides/passkeys.md)' };
  }
  // WebAuthn in a "use web" island: its document is at nn-web://app, so iOS's WebKit refuses every rp id (SecurityError)
  // and Android's WebView has no PublicKeyCredential (passkeys-skeptic §2.4)
  if (inIsland.length) {
    return { status: 'warn', detail: `passkeys in a "use web" island (${inIsland.slice(0, 3).join(', ')}): WebAuthn works in no web island (iOS SecurityError, Android none)`,
      fix: 'move the passkey call to a native client component (a "use client" file without DOM code) and render it beside the web island (docs/guides/passkeys.md)' };
  }
  const passkeys = domains.length ? ` · passkeys: ${domains.join(', ')}` : '';
  const r = signInLibraries(p, c, read, files, sources);
  return { ...r, detail: r.detail + apple + passkeys };
}

/** Supabase Auth opens a provider's page through these calls (also destructured: `const { signInWithOAuth } =
 *  supabase.auth`; SAML SSO returns a provider URL too) or Supabase Auth UI's `<Auth providers={…}>`: an app with none
 *  in its files (email and password, magic links) has nothing for the helper to bring back (racketshop-trial: a staff
 *  login). Code the scan cannot see (a workspace / file: package) counts as a provider sign-in (racketshop skeptic). */
const SUPABASE_OAUTH = /\b(?:signInWithOAuth|signInWithSSO|linkIdentity)\b/;
const supabaseProviderPage = (s: string) => SUPABASE_OAUTH.test(s) || (/@supabase\/auth-ui-react/.test(s) && /\bproviders\s*=/.test(s));

function signInLibraries(p: Project, c: SignInConfig, read: (f: string) => string | null, files: string[], sources: string[]): { status: 'ok' | 'warn' | 'info'; detail: string; fix?: string } {
  let deps: Record<string, string> = {};
  try { const pkg = JSON.parse(read(path.join(p.dir, 'package.json')) ?? '{}'); deps = { ...pkg.dependencies, ...pkg.devDependencies }; } catch {}
  const installed = LIBRARIES.filter((l) => deps[l.pkg]);
  const helper = files.filter((f) => /withNativeSignIn|nativeSignInReturn/.test(read(f) ?? '') && /(?:next-native|@next-native\/core)\/auth/.test(read(f) ?? ''));
  const localPkg = Object.values(deps).some((v) => /^(?:workspace|file|link|portal):/.test(String(v)));
  const supabaseOAuth = helper.length > 0 || localPkg || sources.some((f) => supabaseProviderPage(read(f) ?? ''));
  const libs = installed.filter((l) => l.pkg !== '@supabase/ssr' || supabaseOAuth);
  const noOAuth = installed.length > libs.length ? " · Supabase Auth: no signInWithOAuth / signInWithSSO / linkIdentity or Auth UI providers in the app's files (the helper only matters for a provider page)" : '';
  // the app's own Supabase callback (the route that exchanges the code), else the usual path
  const callback = files.find((f) => /exchangeCodeForSession/.test(read(f) ?? ''));
  const route = (l: (typeof LIBRARIES)[number]) => l.pkg === '@supabase/ssr' && callback ? l.route.replace(/^[^:]+/, path.relative(p.dir, callback).split(path.sep).join('/')) : l.route;
  const clerk = !!deps['@clerk/nextjs'];
  const where = c.systemBrowser === 'all' ? 'every provider' : c.systemBrowser.join(', ');
  const scheme = `scheme ${c.scheme}${c.callback === 'https' ? ' (callback https)' : ''}`;
  if (!libs.length) {
    return { status: 'info', detail: `${scheme} · system browser for ${where}${noOAuth}${clerk ? ' · Clerk: its own callbacks' : ''}`,
      ...(clerk ? { fix: 'See docs/pages/sign-in.md#clerk for callback limits and how to test the app session.' } : {}) };
  }
  const names = libs.map((l) => l.name).join(', ');
  const supabase = libs.some((l) => l.pkg === '@supabase/ssr') ? ` · ${supabaseRedirects(p, helper)}` : '';
  if (helper.length) return { status: 'ok', detail: `${names} · ${scheme} · helper in ${helper.map((f) => path.relative(p.dir, f)).join(', ')} · system browser for ${where}${supabase}` };
  return { status: 'warn', detail: `${names} without the sign-in helper: Google / Facebook / Apple (${where}) open in the system browser and never come back`,
    fix: `add the one line of @next-native/core/auth to the callback route (import { withNativeSignIn } from "@next-native/core/auth"):\n${libs.map(route).join('\n')}\nother providers sign in in the in-app sheet without it (docs/guides/sign-in-with-google.md)${supabase ? `\n${supabase.slice(3)}` : ''}` };
}

/** Supabase's Redirect URLs: the app marks `redirect_to` (`?nn-sign-in=1`), and GoTrue matches the whole URL, query
 *  included, against the allow list (an exact entry for the callback fails on a host other than the Site URL's: GoTrue
 *  then sends the browser to the Site URL). The pattern that lets the marked callback through. */
function supabaseRedirects(p: Project, helper: string[]): string {
  const origin = (p.config.serverUrl ?? 'https://<your app>').replace(/\/+$/, '');
  const route = helper.map((f) => path.relative(p.dir, f).split(path.sep).join('/')).find((f) => !/\[/.test(f));
  const callback = route ? `/${route.replace(/^(src\/)?app\//, '').replace(/\/route\.[jt]sx?$/, '').replace(/\([^/]*\)\//g, '')}` : '/auth/callback';
  return `Supabase Redirect URLs: allow ${origin}/** (or exactly ${origin}${callback}?nn-sign-in=1): an exact entry for ${callback} alone sends the app's sign-in to the Site URL`;
}

function readFile(f: string): string | null { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } }

/** The app's own source files (app/, src/, components/, lib/; .ts / .tsx / .js / .jsx), for calls of signInWithApple. */
function appSources(dir: string): string[] {
  const out: string[] = [];
  for (const root of ['app', 'src', 'components', 'lib']) {
    const base = path.join(dir, root);
    if (!fs.existsSync(base)) continue;
    for (const e of fs.readdirSync(base, { recursive: true, withFileTypes: true }) as fs.Dirent[]) {
      if (out.length > 5000) return out;
      if (e.isFile() && /\.(t|j)sx?$/.test(e.name) && !e.parentPath.includes('node_modules')) out.push(path.join(e.parentPath, e.name));
    }
  }
  return [...new Set(out)];
}

/** The app's route handler files (app/ and src/app/). */
function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const root of ['app', 'src/app']) {
    const base = path.join(dir, root);
    if (!fs.existsSync(base)) continue;
    for (const e of fs.readdirSync(base, { recursive: true, withFileTypes: true }) as fs.Dirent[]) {
      if (e.isFile() && /^route\.(t|j)sx?$/.test(e.name) && !e.parentPath.includes('node_modules')) out.push(path.join(e.parentPath, e.name));
    }
  }
  return out;
}

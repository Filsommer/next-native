// next-native.config.json `signIn` (src/cli/sign-in.ts): what Info.plist, the entitlements and the AndroidManifest get,
// the config's checks, and doctor's Sign-in row.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { renderManifest } from '../../../android/scripts/build-direct.mjs';
import { androidSignIn, DEFAULT_SYSTEM_BROWSER, iosSignInEntitlements, iosSignInPlist, passkeyDomains, signInCheck, signInConfig } from '../sign-in.ts';
import { fillPlist } from '../ios/xcodebuild.ts';
import type { NNConfig, Project } from '../project.ts';
import { macOnly } from './host.ts';

const project = (signIn?: unknown, extra: Record<string, unknown> = {}): Project => ({ dir: '/x', appName: 'App', out: '/x/.next-native',
  config: { name: 'App', ios: { bundleId: 'Dev.X', teamId: null, minIOS: '17.0' }, serverUrl: null, initialRoute: '/', ...extra, ...(signIn === undefined ? {} : { signIn }) } as NNConfig });
const manifest = (signIn: string, applicationId = 'dev.x') => renderManifest({ applicationId, label: 'X', activity: 'A', config: 'release', permissions: [], signIn: signIn ? JSON.parse(signIn) : null });

test('signIn: unset → the defaults, nothing in Info.plist or the manifest (the shell is MAIN\'s)', () => {
  const c = signInConfig(project());
  assert.deepEqual(c, { systemBrowser: DEFAULT_SYSTEM_BROWSER, scheme: 'nn-dev.x', ephemeral: false, callback: 'scheme', apple: false, configured: false });
  assert.deepEqual(DEFAULT_SYSTEM_BROWSER, ['accounts.google.com', 'facebook.com', 'appleid.apple.com', 'provider=google', 'provider=facebook', 'provider=apple']);
  assert.equal(iosSignInPlist(project()), '');
  assert.deepEqual(iosSignInEntitlements(project()), {});
  assert.equal(androidSignIn(project(), 'dev.x'), '');
  const m = manifest('');
  assert.doesNotMatch(m, /dev\.nextnative\.signIn|<queries>/);
  assert.equal(m.match(/android:scheme=/g)?.length, 1); // nn-dev.x only, as before
});

test('signIn: Info.plist NNSignIn (plutil reads it), the Android meta-data and an own scheme routed to the app', () => {
  const p = project({ systemBrowser: ['accounts.google.com', 'Provider=Google', 'id.example.com'], scheme: 'com.example.app', ephemeral: true });
  const template = fs.readFileSync(new URL('../../../ios/Templates/Info.plist.in', import.meta.url), 'utf8')
    .replace('__LAUNCH_SCREEN__', '<key>UILaunchScreen</key><dict/>').replace('__ORIENTATIONS__', '<string>UIInterfaceOrientationPortrait</string>')
    .replace('__PERMISSIONS__', iosSignInPlist(p));
  const file = path.join(os.tmpdir(), `nn-plist-signin-${process.pid}.plist`);
  fs.writeFileSync(file, fillPlist(template, { EXEC: 'App', BUNDLE_ID: 'dev.x', APP_NAME: 'App', PLATFORM: 'iPhoneOS', MIN_IOS: '17.0', NATIVE_HASH: 'h', LOCAL_NETWORKING: 'true' }));
  try {
    if (!macOnly) {
      const json = JSON.parse(execFileSync('plutil', ['-extract', 'NNSignIn', 'json', '-o', '-', file], { encoding: 'utf8' }));
      assert.deepEqual(json, { systemBrowser: ['accounts.google.com', 'provider=google', 'id.example.com'], scheme: 'com.example.app', ephemeral: true, callback: 'scheme', apple: false });
    }
  } finally { fs.rmSync(file, { force: true }); }
  const a = androidSignIn(p, 'dev.x');
  const m = manifest(a);
  assert.match(m, /<meta-data android:name="dev\.nextnative\.signIn" android:value="\{&quot;systemBrowser&quot;:\[&quot;accounts\.google\.com&quot;/);
  assert.match(m, /<data android:scheme="nn-dev\.x" \/>\s*<data android:scheme="com\.example\.app" \/>/);
  // "all"
  assert.match(iosSignInPlist(project({ systemBrowser: 'all' })), /<key>systemBrowser<\/key><string>all<\/string>/);
  // an Android application id other than the iOS bundle id: the helper's default scheme (nn-<ios bundle id>) is routed too
  assert.match(manifest(androidSignIn(project(), 'dev.other'), 'dev.other'), /<data android:scheme="nn-dev\.other" \/>\s*<data android:scheme="nn-dev\.x" \/>/);
});

test('signIn.callback https: the webcredentials associated domain (https servers only) and Android\'s Custom Tabs <queries>', () => {
  const p = project({ callback: 'https' }, { serverUrl: 'https://app.example.com/base' });
  assert.deepEqual(iosSignInEntitlements(p), { 'com.apple.developer.associated-domains': ['webcredentials:app.example.com'] });
  assert.deepEqual(iosSignInEntitlements(project({ callback: 'https' }, { serverUrl: 'http://localhost:3000' })), {});
  assert.match(manifest(androidSignIn(p, 'dev.x')), /<queries><intent><action android:name="android\.support\.customtabs\.action\.CustomTabsService" \/><\/intent><\/queries>/);
});

test('signIn.apple: the Sign in with Apple entitlement and NNSignIn apple only when asked (zero cost off)', () => {
  assert.deepEqual(iosSignInEntitlements(project({ apple: true })), { 'com.apple.developer.applesignin': ['Default'] });
  assert.deepEqual(iosSignInEntitlements(project({ apple: false })), {});
  assert.deepEqual(iosSignInEntitlements(project({ apple: true, callback: 'https' }, { serverUrl: 'https://a.example' })),
    { 'com.apple.developer.applesignin': ['Default'], 'com.apple.developer.associated-domains': ['webcredentials:a.example'] });
  assert.match(iosSignInPlist(project({ apple: true })), /<key>apple<\/key><true\/><\/dict>$/);
  assert.match(androidSignIn(project({ apple: true }), 'dev.x'), /\\"apple\\":true/);
  assert.throws(() => signInConfig(project({ apple: 'yes' })), /signIn.apple must be true or false/);
});

test('doctor Sign-in: signInWithApple without signIn.apple warns with the fix; with it, the row says so', () => {
  const files: Record<string, string> = { '/x/package.json': '{}', '/x/app/login/apple-button.tsx': '"use client";\nimport { signInWithApple } from "@next-native/core/auth";\n' };
  const read = (f: string) => files[f] ?? null;
  const off = signInCheck(project(), read, [], ['/x/app/login/apple-button.tsx']);
  assert.equal(off.status, 'warn');
  assert.match(off.detail, /signInWithApple in app\/login\/apple-button\.tsx without signIn\.apple/);
  assert.match(off.fix!, /"signIn": \{ "apple": true \}/);
  const on = signInCheck(project({ apple: true }), read, [], ['/x/app/login/apple-button.tsx']);
  assert.equal(on.status, 'info');
  assert.match(on.detail, /Sign in with Apple: entitlement on/);
});

test('signIn: a wrong value is a clear error', () => {
  assert.throws(() => signInConfig(project('all')), /"signIn" must be an object/);
  assert.throws(() => signInConfig(project({ systemBrowser: 'google' })), /systemBrowser must be "all" or a list/);
  assert.throws(() => signInConfig(project({ systemBrowser: ['https://accounts.google.com'] })), /systemBrowser must be/);
  assert.throws(() => signInConfig(project({ scheme: 'https' })), /signIn.scheme must be a URL scheme/);
  assert.throws(() => signInConfig(project({ scheme: 'my app' })), /signIn.scheme must be/);
  assert.throws(() => signInConfig(project({ ephemeral: 'yes' })), /ephemeral must be true or false/);
  assert.throws(() => signInConfig(project({ callback: 'universal' })), /callback must be "scheme" or "https"/);
  assert.throws(() => signInConfig(project({ hosts: [] })), /unknown signIn field "hosts"/);
});

test('doctor Sign-in: names the library without the helper and the line to add; ok with it; info without a library', () => {
  const files: Record<string, string> = {
    '/x/package.json': JSON.stringify({ dependencies: { 'next-auth': '5.0.0-beta.32', next: '16.4.3' } }),
    '/x/app/api/auth/[...nextauth]/route.ts': 'import { handlers } from "@/auth";\nexport const { GET, POST } = handlers;\n',
  };
  const read = (f: string) => files[f] ?? null;
  const routes = ['/x/app/api/auth/[...nextauth]/route.ts'];
  let c = signInCheck(project(), read, routes);
  assert.equal(c.status, 'warn');
  assert.match(c.detail, /Auth\.js without the sign-in helper/);
  assert.match(c.fix!, /withNativeSignIn\(handlers\)/);
  files['/x/app/api/auth/[...nextauth]/route.ts'] = 'import { handlers } from "@/auth";\nimport { withNativeSignIn } from "@next-native/core/auth";\nexport const { GET, POST } = withNativeSignIn(handlers);\n';
  c = signInCheck(project(), read, routes);
  assert.equal(c.status, 'ok');
  assert.match(c.detail, /Auth\.js · scheme nn-dev\.x · helper in app\/api\/auth\/\[\.\.\.nextauth\]\/route\.ts/);
  files['/x/package.json'] = JSON.stringify({ dependencies: { '@supabase/ssr': '0.7.0', 'better-auth': '1.3.0' } });
  files['/x/app/login/actions.ts'] = 'await supabase.auth.signInWithOAuth({ provider: "google" });\n';
  c = signInCheck(project(), read, [], ['/x/app/login/actions.ts']);
  assert.equal(c.status, 'warn');
  assert.match(c.detail, /^Better Auth, Supabase Auth without the sign-in helper/);
  assert.match(c.fix!, /toNextJsHandler\(auth\)/);
  assert.match(c.fix!, /Supabase Redirect URLs: allow https:\/\/<your app>\/\*\* \(or exactly https:\/\/<your app>\/auth\/callback\?nn-sign-in=1\)/);
  // with the helper: the pattern GoTrue needs for the marked redirect_to stays in the row (reviewer: an exact
  // Redirect URL for the callback sent the browser to the Site URL)
  files['/x/package.json'] = JSON.stringify({ dependencies: { '@supabase/ssr': '0.12.7' } });
  files['/x/app/auth/callback/route.ts'] = 'import { withNativeSignIn } from "@next-native/core/auth";\nexport const GET = withNativeSignIn(async () => new Response());\n';
  c = signInCheck(project(undefined, { serverUrl: 'http://localhost:3000/' }), read, ['/x/app/auth/callback/route.ts']);
  assert.equal(c.status, 'ok');
  assert.match(c.detail, /Supabase Redirect URLs: allow http:\/\/localhost:3000\/\*\* \(or exactly http:\/\/localhost:3000\/auth\/callback\?nn-sign-in=1\)/);
  // Supabase with email and password only (no provider page): nothing to add (racketshop-trial); a provider sign-in is
  // pointed at the app's own callback route
  files['/x/app/intern/auth/callback/route.ts'] = 'const { error } = await supabase.auth.exchangeCodeForSession(code);\n';
  files['/x/app/intern/login/actions.ts'] = 'await supabase.auth.signInWithPassword({ email, password });\n';
  c = signInCheck(project(), read, ['/x/app/intern/auth/callback/route.ts'], ['/x/app/intern/login/actions.ts', '/x/app/intern/auth/callback/route.ts']);
  assert.equal(c.status, 'info');
  assert.match(c.detail, /Supabase Auth: no signInWithOAuth \/ signInWithSSO \/ linkIdentity or Auth UI providers in the app's files/);
  // racketshop skeptic: provider pages opened another way were reported as "no provider page" (info): Auth UI's
  // providers, SAML SSO, a destructured method, a workspace package the scan cannot see
  for (const [code, deps] of [
    ['import { Auth } from "@supabase/auth-ui-react";\nexport default () => <Auth supabaseClient={s} providers={["google"]} />;\n', {}],
    ['const { data } = await supabase.auth.signInWithSSO({ domain: "acme.com" });\n', {}],
    ['const { signInWithOAuth } = supabase.auth;\nawait signInWithOAuth.call(supabase.auth, { provider: "github" });\n', {}],
    ['import { signInWithGoogle } from "@acme/auth";\n', { '@acme/auth': 'workspace:*' }],
  ] as const) {
    files['/x/app/intern/login/actions.ts'] = code;
    files['/x/package.json'] = JSON.stringify({ dependencies: { '@supabase/ssr': '0.12.7', ...deps } });
    assert.equal(signInCheck(project(), read, ['/x/app/intern/auth/callback/route.ts'], ['/x/app/intern/login/actions.ts']).status, 'warn', code);
  }
  files['/x/package.json'] = JSON.stringify({ dependencies: { '@supabase/ssr': '0.12.7' } });
  files['/x/app/intern/login/actions.ts'] = 'await supabase.auth.signInWithOAuth({ provider: "google" });\n';
  c = signInCheck(project(), read, ['/x/app/intern/auth/callback/route.ts'], ['/x/app/intern/login/actions.ts']);
  assert.equal(c.status, 'warn');
  assert.match(c.fix!, /^app\/intern\/auth\/callback\/route\.ts: export const GET = withNativeSignIn/m);
  files['/x/package.json'] = JSON.stringify({ dependencies: { '@clerk/nextjs': '6.0.0' } });
  c = signInCheck(project(), read, []);
  assert.equal(c.status, 'info');
  assert.match(c.detail, /Clerk: its own callbacks/);
  assert.match(c.fix!, /docs\/pages\/sign-in\.md#clerk/);
  assert.doesNotMatch(c.detail + c.fix, /guide: "Clerk"|Other libraries/);
  const page = fs.readFileSync(new URL('../../../../../docs/pages/sign-in.md', import.meta.url), 'utf8');
  assert.match(page, /^## Clerk$[\s\S]*?callback/m);
  files['/x/package.json'] = '{}';
  assert.equal(signInCheck(project({ systemBrowser: 'all' }), read, []).detail, 'scheme nn-dev.x · system browser for every provider');
});

test('the guide: Google\'s current console, its one-time secret, https for a phone, Supabase\'s marked Redirect URL', (t) => {
  const guide = path.join(import.meta.dirname, '../../../../../docs/guides/sign-in-with-google.md');
  if (!fs.existsSync(guide)) return t.skip('no docs/ (the npm package)');
  const g = fs.readFileSync(guide, 'utf8');
  // Google Auth Platform (Clients / Data Access / Audience), not "APIs & Services → OAuth consent screen"
  assert.match(g, /Google Auth Platform/);
  assert.match(g, /Clients → Create client → Application type: Web application/);
  assert.doesNotMatch(g, /APIs & Services → (OAuth consent screen|Credentials)/);
  assert.match(g, /client secret at once/); // shown only at creation
  assert.match(g, /http` only for `localhost`.*raw IP/s); // a phone on a LAN IP needs https
  assert.match(g, /physical phone.*https deployment.*tunnel/s);
  assert.match(g, /\/\*\*.*nn-sign-in=1/s); // Supabase Redirect URLs
});

test('passkeys.domains: one webcredentials associated domain each (merged with an https callback\'s), checked; unset adds nothing', () => {
  assert.deepEqual(iosSignInEntitlements(project(undefined, { passkeys: { domains: ['Example.com', 'auth.example.com?mode=developer'] } })),
    { 'com.apple.developer.associated-domains': ['webcredentials:example.com', 'webcredentials:auth.example.com?mode=developer'] });
  assert.deepEqual(iosSignInEntitlements(project({ callback: 'https' }, { serverUrl: 'https://example.com', passkeys: { domains: ['example.com'] } })),
    { 'com.apple.developer.associated-domains': ['webcredentials:example.com'] });
  assert.deepEqual(passkeyDomains(project()), []);
  for (const bad of [['example.com'], { domains: [] }, { domains: ['https://example.com'] }, { domains: ['localhost'] }]) {
    assert.throws(() => passkeyDomains(project(undefined, { passkeys: bad })), /"passkeys" must be \{ "domains"/);
  }
});

test('doctor: WebAuthn in the app without passkeys.domains is a warning naming the fix; with it, the row lists the domains', () => {
  const files: Record<string, string> = { '/x/package.json': JSON.stringify({ dependencies: { '@simplewebauthn/browser': '13.3.0' } }), '/x/app/login.tsx': 'await navigator.credentials.get({ publicKey })' };
  const read = (f: string) => files[f] ?? null;
  const r = signInCheck(project(), read, [], ['/x/app/login.tsx']);
  assert.equal(r.status, 'warn');
  assert.match(r.detail, /@simplewebauthn\/browser, app\/login\.tsx\) without passkeys\.domains/);
  assert.match(r.fix ?? '', /"passkeys": \{ "domains"/);
  const ok = signInCheck(project(undefined, { passkeys: { domains: ['example.com'] } }), read, [], ['/x/app/login.tsx']);
  assert.match(ok.detail, /passkeys: example\.com/);
});

test('doctor: WebAuthn in a "use web" island is a warning (iOS SecurityError at nn-web://app, Android none); a native client file is fine', () => {
  const files: Record<string, string> = {
    '/x/package.json': JSON.stringify({ dependencies: { '@simplewebauthn/browser': '13.3.0' } }),
    '/x/app/w/island.tsx': '// the island\n"use web";\nimport { startRegistration } from "@simplewebauthn/browser";\nexport default function I() { return <button onClick={() => startRegistration({ optionsJSON: {} })} />; }',
    '/x/app/login.tsx': '"use client";\nexport const go = () => navigator.credentials.get({ publicKey });',
  };
  const read = (f: string) => files[f] ?? null;
  const p = project(undefined, { passkeys: { domains: ['example.com'] } });
  const r = signInCheck(p, read, [], ['/x/app/w/island.tsx', '/x/app/login.tsx']);
  assert.equal(r.status, 'warn');
  assert.match(r.detail, /passkeys in a "use web" island \(app\/w\/island\.tsx\)/);
  assert.match(r.fix ?? '', /native client component/);
  assert.match(signInCheck(p, read, [], ['/x/app/login.tsx']).detail, /passkeys: example\.com/);
});

test('doctor distinguishes passkey examples from expressions in the same template', () => {
  const file = '/x/app/demo.tsx';
  const check = (code: string) => signInCheck(project(), (f) => f === file ? code : null, [], [file]);
  const examples = '"use web"; // PublicKeyCredential\nconst demo = ["navigator.credentials.get()", `await navigator.credentials.create({publicKey})`];';
  assert.doesNotMatch(check(examples).detail, /passkeys/);
  assert.match(check('const live = `result: ${navigator.credentials.get({ publicKey })}`;').detail, /without passkeys.domains/);
  assert.match(check('if (window.PublicKeyCredential) start();').detail, /without passkeys.domains/);
});

test('doctor ignores quoted library names in web islands and checks executable imports', () => {
  const file = '/x/app/demo.js';
  const check = (code: string) => signInCheck(project(), (f) => f === file ? '"use web"; ' + code : null, [], [file]);
  assert.doesNotMatch(check('const demo = "@simplewebauthn/browser"; export default () => <code>navigator.credentials</code>').detail, /passkeys/);
  for (const call of ['import("@simplewebauthn/browser")', 'require("@github/webauthn-json")']) {
    assert.match(check(call).detail, /passkeys in a "use web" island/);
  }
  assert.match(check('window.navigator?.credentials.get({publicKey})').detail, /without passkeys.domains/);
});

for (const [file, source] of [
  ['/x/app/login.js', 'const { startAuthentication } = await import(`@simplewebauthn/browser`); startAuthentication(options);'],
  ['/x/app/login.js', 'import { get } from "@github/webauthn-json/browser-ponyfill"; get(opts);'],
  ['/x/app/login.js', 'require(`@github/webauthn-json/browser-ponyfill`).get(opts);'],
  ['/x/app/login.js', 'import(`@github/webauthn-json/${entry}`);'],
  ['/x/app/login.js', 'export { get } from "@github/webauthn-json/browser-ponyfill";'],
  ['/x/app/login.js', 'export * from "@github/webauthn-json/browser-ponyfill";'],
  ['/x/app/login.tsx', 'export const load = () => import("@simplewebauthn/browser" as const);'],
  ['/x/app/login.tsx', 'export const load = (flag: boolean) => import(flag ? "@simplewebauthn/browser" : "./fallback");'],
  ['/x/app/login.tsx', 'require((flag ? "./fallback" : (`@github/webauthn-json/browser-ponyfill` as const)) satisfies string);'],
]) {
  test(`doctor warns about WebAuthn in a configured web island: ${source}`, () => {
    const p = project(undefined, { passkeys: { domains: ['example.com'] } });
    const pkg = JSON.stringify({ dependencies: { '@simplewebauthn/browser': '13', '@github/webauthn-json': '2' } });
    const check = (code: string) => signInCheck(p, (f) => f === file ? code : f === '/x/package.json' ? pkg : null, [], [file]);
    const result = check(`"use web"; ${source}`);
    assert.equal(result.status, 'warn');
    assert.ok(result.detail.includes(`passkeys in a "use web" island (${path.relative(p.dir, file)})`));
    assert.doesNotMatch(check(`"use web"; const example = ${JSON.stringify(source)};`).detail, /passkeys in/);
    assert.doesNotMatch(check(`"use client"; ${source}`).detail, /passkeys in/);
  });
}

test('doctor ignores WebAuthn names used only in an import condition or type', () => {
  const file = '/x/app/login.tsx';
  const code = '"use web"; import(name === "@simplewebauthn/browser" ? "./a" : "./b"); require(name as "@github/webauthn-json");';
  assert.doesNotMatch(signInCheck(project(), (f) => f === file ? code : null, [], [file]).detail, /passkeys/);
});

test('doctor matches WebAuthn packages at a package boundary', () => {
  const file = '/x/app/login.js';
  const code = '"use web"; import("@simplewebauthn/browser-mock"); require(`@github/webauthn-json${suffix}`);';
  assert.doesNotMatch(signInCheck(project(), (f) => f === file ? code : null, [], [file]).detail, /passkeys/);
});

test('doctor ignores type-only imports and re-exports from WebAuthn packages', () => {
  const file = '/x/app/login.ts';
  const code = '"use web"; import type { Options } from "@simplewebauthn/browser"; export type { Result } from "@github/webauthn-json/browser-ponyfill";';
  assert.doesNotMatch(signInCheck(project(), (f) => f === file ? code : null, [], [file]).detail, /passkeys/);
});

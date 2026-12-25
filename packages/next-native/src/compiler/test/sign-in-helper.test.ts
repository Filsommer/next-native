// @next-native/core/auth (src/auth): a marked callback request answers a redirect to the app's scheme with the callback's own
// query (the mark off); every other request is the library's, untouched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeSignInReturn, withNativeSignIn, STATE_MARK } from '../../auth/server.ts';

const cb = 'http://localhost:5960/api/auth/callback/google';
const scheme = 'nn-dev.nextnative.osb';

test('sign-in helper: unmarked requests are not touched (the web is unchanged)', async () => {
  for (const u of [cb, `${cb}?code=abc&state=xyz`, `${cb}?state=`, `${cb}?error=access_denied&state=s.nn-sign-in`, `${cb}?x=${encodeURIComponent('~nn-sign-in')}`]) {
    assert.equal(nativeSignInReturn(new Request(u), { scheme }), null, u);
  }
  let calls = 0;
  const handlers = withNativeSignIn({ GET: (r: Request) => { calls++; return new Response(`lib ${new URL(r.url).search}`); }, POST: () => new Response('post'), other: 1 }, { scheme });
  const res = await handlers.GET(new Request(`${cb}?code=a&state=b`)) as Response;
  assert.equal(await res.text(), 'lib ?code=a&state=b');
  assert.equal(calls, 1);
  assert.equal(handlers.other, 1);
  assert.equal(await (handlers.POST() as Response).text(), 'post');
});

test('sign-in helper: a marked state → <scheme>:/<path> with the state as the library sent it', () => {
  const r = nativeSignInReturn(new Request(`${cb}?code=4%2F0Ab_x&scope=email%20openid&state=eyJhbGciOi.J9${STATE_MARK}&authuser=0`), { scheme })!;
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `${scheme}:/api/auth/callback/google?code=4%2F0Ab_x&scope=email%20openid&state=eyJhbGciOi.J9&authuser=0`);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  // the provider encoded the mark (`~` as %7E): the same
  assert.equal(nativeSignInReturn(new Request(`${cb}?code=c&state=abc%7Enn-sign-in`), { scheme })!.headers.get('location'), `${scheme}:/api/auth/callback/google?code=c&state=abc`);
  // the app added the state (the library sent none): it goes away
  assert.equal(nativeSignInReturn(new Request(`${cb}?code=c&state=${STATE_MARK}`), { scheme })!.headers.get('location'), `${scheme}:/api/auth/callback/google?code=c`);
  // the provider's error redirect goes back the same way
  assert.equal(nativeSignInReturn(new Request(`${cb}?error=access_denied&state=s${STATE_MARK}`), { scheme })!.headers.get('location'), `${scheme}:/api/auth/callback/google?error=access_denied&state=s`);
});

test('sign-in helper: a broker\'s marked return URL (Supabase redirect_to) → the scheme, the mark off', () => {
  const r = nativeSignInReturn(new Request('http://localhost:5960/auth/callback?code=8a1f&next=%2Faccount&nn-sign-in=1'), { scheme })!;
  assert.equal(r.headers.get('location'), `${scheme}:/auth/callback?code=8a1f&next=%2Faccount`);
  const w = withNativeSignIn((req: Request) => new Response(req.url), { scheme });
  assert.equal((w(new Request('http://localhost:5960/auth/callback?nn-sign-in=1&code=x')) as Response).headers.get('location'), `${scheme}:/auth/callback?code=x`);
});

test('sign-in helper: the scheme comes from NEXT_NATIVE_SCHEME; none, or a web scheme, is a 500', async () => {
  const before = process.env.NEXT_NATIVE_SCHEME;
  try {
    process.env.NEXT_NATIVE_SCHEME = 'nn-dev.x';
    assert.equal(nativeSignInReturn(new Request(`${cb}?state=${STATE_MARK}`))!.headers.get('location'), 'nn-dev.x:/api/auth/callback/google');
    delete process.env.NEXT_NATIVE_SCHEME;
    const r = nativeSignInReturn(new Request(`${cb}?state=${STATE_MARK}`))!;
    assert.equal(r.status, 500);
    assert.match(await r.text(), /withNextNative/);
    for (const bad of ['https', 'javascript', 'a b', '']) assert.equal(nativeSignInReturn(new Request(`${cb}?state=${STATE_MARK}`), { scheme: bad })!.status, 500, bad);
  } finally { if (before === undefined) delete process.env.NEXT_NATIVE_SCHEME; else process.env.NEXT_NATIVE_SCHEME = before; }
});

test('withNextNative sets NEXT_NATIVE_SCHEME from next-native.config.json', async () => {
  const { signInScheme } = await import('../../next.cjs') as unknown as { signInScheme: (d: string) => string };
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-scheme-'));
  const before = process.env.NEXT_NATIVE_SCHEME;
  delete process.env.NEXT_NATIVE_SCHEME;
  try {
    assert.equal(signInScheme(dir), 'nn-dev.nextnative.app');
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ ios: { bundleId: 'Com.Example.App' } }));
    assert.equal(signInScheme(dir), 'nn-com.example.app');
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ ios: { bundleId: 'com.example.app' }, signIn: { scheme: 'com.example.app' } }));
    assert.equal(signInScheme(dir), 'com.example.app');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); if (before !== undefined) process.env.NEXT_NATIVE_SCHEME = before; }
});

test('withNextNative passes the app\'s ids for @next-native/push (env, process.env) and transpiles the package when the app has it', async () => {
  const { withNextNative, appIds } = await import('../../next.cjs') as unknown as { appIds: (d: string) => Record<string, string>; withNextNative: (c: object) => { env: Record<string, string>; transpilePackages: string[] } };
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ids-'));
  const keys = ['NEXT_NATIVE_IOS_BUNDLE_ID', 'NEXT_NATIVE_ANDROID_APPLICATION_ID'];
  const before = keys.map((k) => process.env[k]);
  const cwd = process.cwd();
  for (const k of keys) delete process.env[k];
  try {
    assert.deepEqual(appIds(dir), { NEXT_NATIVE_IOS_BUNDLE_ID: 'dev.nextnative.app', NEXT_NATIVE_ANDROID_APPLICATION_ID: 'dev.nextnative.app' });
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ ios: { bundleId: 'com.example.app' } }));
    assert.deepEqual(appIds(dir), { NEXT_NATIVE_IOS_BUNDLE_ID: 'com.example.app', NEXT_NATIVE_ANDROID_APPLICATION_ID: 'com.example.app' });
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ ios: { bundleId: 'com.example.app' }, android: { applicationId: 'com.example.droid' } }));
    process.chdir(dir);
    let c = withNextNative({});
    assert.equal(c.env.NEXT_NATIVE_IOS_BUNDLE_ID, 'com.example.app');
    assert.equal(c.env.NEXT_NATIVE_ANDROID_APPLICATION_ID, 'com.example.droid');
    assert.equal(process.env.NEXT_NATIVE_ANDROID_APPLICATION_ID, 'com.example.droid'); // next start / next dev load the config
    assert.deepEqual(c.transpilePackages, ['@next-native/core', 'next-native']);
    fs.mkdirSync(path.join(dir, 'node_modules/@next-native/push'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/@next-native/push/package.json'), JSON.stringify({ name: '@next-native/push', exports: { './package.json': './package.json' } }));
    c = withNextNative({});
    assert.deepEqual(c.transpilePackages, ['@next-native/core', 'next-native', '@next-native/push']); // Next inlines `env` into transpiled packages only
  } finally {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
    keys.forEach((k, i) => { if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]; });
  }
});

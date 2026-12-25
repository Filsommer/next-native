// @next-native/core/auth for Sign in with Apple: the sealed form_post hand-back, the identity
// token check against a locally signed JWT, and the web answer's mapping to the native credential's shape.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { test } from 'node:test';
import { withNativeSignIn, verifyAppleIdentityToken, unmarkState, seal, unseal, KEY_HEADER } from '../../auth/server.ts';
import { fromWebAnswer, authorizeURL } from '../../auth/apple.ts';

const scheme = 'nn-dev.nextnative.asi';
const cb = 'https://app.example/api/auth/callback/apple';
const key = Buffer.from(crypto.randomBytes(32)).toString('base64url');
const form = (o: Record<string, string>) => new Request(cb, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://appleid.apple.com' }, body: new URLSearchParams(o).toString() });
// the server's secret (Auth.js's AUTH_SECRET in a real app): the sealed envelope's MAC key derives from it
const secret = crypto.randomBytes(32).toString('base64');
process.env.AUTH_SECRET = secret;
/** The app's hand-back: a POST of the sealed answer to the callback, the flow's key in the header (NNAuthSheet.handBack). */
const handBack = (sealed: string, k: string | undefined, url = cb, headers: Record<string, string> = {}, C: typeof Request = Request) =>
  new C(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(k ? { [KEY_HEADER]: k } : {}), ...headers }, body: `nn-sealed=${sealed}` });

test('apple: the mark carries the flow key; old marks still read', () => {
  assert.deepEqual(unmarkState(`abc~nn-sign-in.${key}`), { state: 'abc', key });
  assert.deepEqual(unmarkState('abc~nn-sign-in'), { state: 'abc', key: null });
  assert.equal(unmarkState('abc~nn-sign-in.short'), null);
  assert.equal(unmarkState('abc'), null);
});

test('apple: a marked form_post is sealed into the scheme URL (no token, code, name or email in the clear)', async () => {
  let libraryPosts: string[] = [];
  const h = withNativeSignIn({ GET: (_r: Request) => new Response('lib get'), POST: async (r: Request) => { libraryPosts.push(await r.text()); return new Response('lib post'); } }, { scheme });
  const user = JSON.stringify({ name: { firstName: 'Grace', lastName: 'Hopper' }, email: 'grace@example.com' });
  const res = await h.POST(form({ code: 'c0de-1234567890', id_token: 'eyJhbGciOi.tok.en', state: `st4te-abcdef~nn-sign-in.${key}`, user })) as Response;
  assert.equal(res.status, 303);
  const loc = res.headers.get('location')!;
  assert.match(loc, /^nn-dev\.nextnative\.asi:\/api\/auth\/callback\/apple\?nn-sealed=[A-Za-z0-9_-]+$/);
  for (const secret of ['c0de-1234567890', 'eyJhbGciOi', 'Grace', 'grace@example', key, 'st4te-abcdef']) assert.ok(!loc.includes(secret), secret);
  assert.deepEqual(libraryPosts, []); // the browser's POST never reaches the library
  // the app's request: the sealed answer + the key header + its own cookies → the library's POST with the form
  const sealed = new URL(loc.replace(`${scheme}:`, 'https://app.example')).searchParams.get('nn-sealed')!;
  const back = await h.POST(handBack(sealed, key, cb, { cookie: 'authjs.state=x' })) as Response;
  assert.equal(await back.text(), 'lib post');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(libraryPosts[0])), { code: 'c0de-1234567890', id_token: 'eyJhbGciOi.tok.en', state: 'st4te-abcdef', user });
  // without the key, with another key, on another path, or tampered: refused before the library
  const other = Buffer.from(crypto.randomBytes(32)).toString('base64url');
  // The random sealed answer can already end in AA. Change one bit in the decoded tag.
  const tampered = Buffer.from(sealed, 'base64url');
  tampered[tampered.length - 1] ^= 1;
  for (const [s, k, u] of [[sealed, other, cb], [sealed, key, 'https://app.example/api/x/callback'], [tampered.toString('base64url'), key, cb]] as const) {
    const r = await h.POST(handBack(s, k, u)) as Response;
    assert.equal(r.status, 400, `${u} ${k}`);
  }
  // without the key: not a hand-back (the library gets the request as it came)
  assert.equal(await ((await h.POST(handBack(sealed, undefined))) as Response).text(), 'lib post');
  assert.equal(libraryPosts.length, 2);
  // an app with an older runtime hands it back as a GET: refused (a GET never runs the POST handler)
  const old = await h.GET(new Request(`${cb}?nn-sealed=${sealed}`, { headers: { [KEY_HEADER]: key } })) as Response;
  assert.equal(old.status, 400);
  assert.match(await old.text(), /rebuild the app/);
  assert.equal(libraryPosts.length, 2);
});

test('apple: the replay keeps the app\'s cookies and the provider\'s Origin, and the request class', async () => {
  class NextLike extends Request { nextUrl = new URL(this.url); }
  let seen = null as Request | null;
  const h = withNativeSignIn({ GET: (_r: Request) => new Response(''), POST: (r: Request) => { seen = r; return new Response('ok'); } }, { scheme });
  const sealed = await seal({ p: '/api/auth/callback/apple', t: Date.now(), o: 'https://appleid.apple.com', f: [['code', 'c'], ['state', 's']] }, key, secret);
  await h.POST(handBack(sealed, key, `${cb}?x=1`, { cookie: 'a=1; b=2' }, NextLike));
  assert.ok(seen instanceof NextLike);
  if (!seen) return;
  assert.equal(seen.method, 'POST');
  assert.equal(seen.url, `${cb}?x=1`);
  assert.equal(seen.headers.get('cookie'), 'a=1; b=2');
  assert.equal(seen.headers.get('origin'), 'https://appleid.apple.com');
  assert.equal(seen.headers.get(KEY_HEADER), null);
  // too old
  const old = await seal({ p: '/api/auth/callback/apple', t: Date.now() - 11 * 60_000, o: null, f: [] }, key, secret);
  assert.equal(((await h.POST(handBack(old, key))) as Response).status, 400);
  assert.equal(await unseal(old, Buffer.alloc(32).toString('base64url')), null);
});

test('apple: the replay on the Edge runtime (its request class takes {input, init, page}: the parent class instead)', async () => {
  // Next's edge adapter hands routes a NextRequestHint: constructor(params) { super(params.input, params.init) }
  class NextLike extends Request { nextUrl = new URL(this.url); }
  class EdgeHint extends NextLike { constructor(params: { input: string; init?: RequestInit }) { super(params.input, params.init); } }
  let seen = null as Request | null;
  const h = withNativeSignIn({ GET: (_r: Request) => new Response(''), POST: async (r: Request) => { seen = r; return new Response(`lib ${await r.text()}`); } }, { scheme });
  const sealed = await seal({ p: '/api/auth/callback/apple', t: Date.now(), o: null, f: [['code', 'c']] }, key, secret);
  const res = (await h.POST(new EdgeHint({ input: cb, init: { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', [KEY_HEADER]: key, cookie: 'a=1' }, body: `nn-sealed=${sealed}` } }))) as Response;
  assert.equal(await res.text(), 'lib code=c');
  assert.ok(seen instanceof NextLike);
  assert.equal(seen!.headers.get('cookie'), 'a=1');
});

test('apple: unmarked POSTs, a mark without a key, and JSON bodies', async () => {
  const h = withNativeSignIn({ GET: (_r: Request) => new Response(''), POST: async (r: Request) => new Response(`lib ${await r.text()}`) }, { scheme });
  assert.equal(await ((await h.POST(form({ code: 'c', state: 's' }))) as Response).text(), 'lib code=c&state=s'); // the web: untouched
  assert.equal(((await h.POST(form({ code: 'c', state: 's~nn-sign-in' }))) as Response).status, 400); // an old runtime
  const json = new Request(cb, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"state":"s~nn-sign-in"}' });
  assert.equal(await ((await h.POST(json)) as Response).text(), 'lib {"state":"s~nn-sign-in"}');
  // the GET redirect path drops the key from the state too
  const g = (await h.GET(new Request(`${cb}?code=c&state=s~nn-sign-in.${key}`))) as Response;
  assert.equal(g.headers.get('location'), `${scheme}:/api/auth/callback/apple?code=c&state=s`);
  // no handlers: a route of its own for signInWithApple's web flow
  const own = withNativeSignIn();
  const before = process.env.NEXT_NATIVE_SCHEME;
  process.env.NEXT_NATIVE_SCHEME = scheme;
  try { assert.equal(((await own.POST(form({ code: 'c', state: `~nn-sign-in.${key}` }))) as Response).status, 303); }
  finally { if (before === undefined) delete process.env.NEXT_NATIVE_SCHEME; else process.env.NEXT_NATIVE_SCHEME = before; }
  assert.equal(((await own.POST(form({ code: 'c' }))) as Response).status, 404);
  // the own route's POST is not a hand-back target (it has no library POST): 405
  const s = await seal({ p: '/api/auth/callback/apple', t: Date.now(), o: null, f: [] }, key, secret);
  assert.equal(((await own.POST(handBack(s, key))) as Response).status, 405);
});

// ---- the identity token, signed locally ----
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'K1', alg: 'RS256', use: 'sig' };
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(claims: Record<string, unknown>, kid = 'K1', pk = privateKey) {
  const head = b64({ alg: 'RS256', kid }), body = b64(claims);
  return `${head}.${body}.${crypto.sign('sha256', Buffer.from(`${head}.${body}`), pk).toString('base64url')}`;
}

test('apple: verifyAppleIdentityToken checks signature, issuer, audience, expiry and nonce', async (t) => {
  const server = http.createServer((_q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const issuer = 'https://appleid.apple.com';
  const jwksUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/auth/keys`;
  const now = Math.floor(Date.now() / 1000);
  const raw = 'n-0nce';
  const hashed = crypto.createHash('sha256').update(raw).digest('hex');
  const base = { iss: issuer, aud: 'dev.nextnative.asi', sub: '001234.abcd', iat: now, exp: now + 600, email: 'x@privaterelay.appleid.com', nonce: hashed, nonce_supported: true, real_user_status: 2 };
  const opts = { audience: ['dev.nextnative.asi', 'dev.nextnative.asi.web'], nonce: raw, jwksUri };
  const ok = await verifyAppleIdentityToken(sign(base), opts);
  assert.equal(ok.sub, '001234.abcd');
  assert.equal((await verifyAppleIdentityToken(sign({ ...base, nonce: raw }), opts)).sub, '001234.abcd'); // raw nonce in the token
  const bad: [string, string, Partial<typeof opts>?][] = [
    [sign({ ...base, aud: 'other.app' }), 'audience'],
    [sign({ ...base, iss: 'https://evil.example' }), 'issuer'],
    [sign({ ...base, exp: now - 120 }), 'expired'],
    [sign({ ...base, nonce: 'x' }), 'nonce'],
    [sign(base), 'pass the one', { nonce: undefined }],
    [sign(base, 'K2'), 'key'],
    [sign(base, 'K1', crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey), 'signature'],
    [sign(base).split('.').slice(0, 2).join('.') + '.', 'signature'],
    ['nope', 'JWT'],
  ];
  for (const [tok, msg, o] of bad) await assert.rejects(verifyAppleIdentityToken(tok, { ...opts, ...o }), new RegExp(msg), msg);
  // a token without a nonce and no nonce option: fine (Supabase's Expo recipe)
  const { nonce: _n, ...plain } = base;
  assert.equal((await verifyAppleIdentityToken(sign(plain), { audience: 'dev.nextnative.asi', jwksUri })).aud, 'dev.nextnative.asi');
});

test('apple: the web answer maps to the native credential (Expo\'s shape); the authorize URL', () => {
  const tok = sign({ iss: 'https://appleid.apple.com', aud: 'web', sub: '001.s', email: 'g@x.test', real_user_status: 2 });
  const c = fromWebAnswer({ code: 'c', id_token: tok, state: 'st', user: JSON.stringify({ name: { firstName: 'Grace', lastName: 'Hopper' }, email: 'g@x.test' }) });
  assert.deepEqual(c, { user: '001.s', state: 'st', fullName: { givenName: 'Grace', familyName: 'Hopper', middleName: null, namePrefix: null, nameSuffix: null, nickname: null }, email: 'g@x.test', realUserStatus: 2, identityToken: tok, authorizationCode: 'c' });
  assert.equal(fromWebAnswer({ code: 'c', id_token: tok }).fullName, null); // a returning user: no `user` field
  assert.throws(() => fromWebAnswer({ error: 'user_cancelled_authorize' }), (e: Error & { code?: string }) => e.code === 'ERR_REQUEST_CANCELED');
  assert.throws(() => fromWebAnswer({ error: 'invalid_client' }), (e: Error & { code?: string }) => e.code === 'ERR_REQUEST_FAILED');
  assert.throws(() => fromWebAnswer({ state: 'st' }), (e: Error & { code?: string }) => e.code === 'ERR_INVALID_RESPONSE'); // Expo's name for 1002
  const u = new URL(authorizeURL({ scopes: ['name', 'email'], nonce: 'h', web: { clientId: 'dev.web', redirectURI: 'https://app.example/cb' } }, 'st'));
  assert.equal(u.origin + u.pathname, 'https://appleid.apple.com/auth/authorize');
  assert.deepEqual(Object.fromEntries(u.searchParams), { client_id: 'dev.web', redirect_uri: 'https://app.example/cb', response_type: 'code id_token', state: 'st', response_mode: 'form_post', scope: 'name email', nonce: 'h' });
  assert.ok(u.search.includes('scope=name%20email'));
});

test('apple: the native modules reject with expo-apple-authentication\'s codes (AppleAuthenticationExceptions.swift) or their own', async () => {
  const { readFileSync } = await import('node:fs');
  const expo = ['ERR_INVALID_SCOPE', 'ERR_INVALID_OPERATION', 'ERR_REQUEST_CANCELED', 'ERR_INVALID_RESPONSE', 'ERR_REQUEST_NOT_HANDLED', 'ERR_REQUEST_FAILED', 'ERR_REQUEST_NOT_INTERACTIVE', 'ERR_REQUEST_UNKNOWN'];
  const own = ['ERR_NOT_CONFIGURED', 'ERR_BUSY', 'E_ARGS', 'E_NO_METHOD'];
  for (const f of ['ios/AppleSignInModule.swift', 'android/AppleSignInModule.kt']) {
    const src = readFileSync(new URL(`../../../modules/apple-sign-in/${f}`, import.meta.url), 'utf8');
    for (const [, code] of src.matchAll(/"((?:ERR|E)_[A-Z_]+)"/g)) assert.ok(expo.includes(code) || own.includes(code), `${f}: ${code}`);
  }
});

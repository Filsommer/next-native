// @next-native/core/auth against the external reviews of 2026-12-01: the sealed
// form_post hand-back only this server can mint (MAC under its secret, bound to the flow key and path; a POST; callback
// paths only; the body read with a byte limit while streaming), Apple's JWKS fetched once at a time with a deadline and
// a refresh cooldown that still lets a rotated key in, and the Apple nonce as a server-issued, session-bound,
// single-use challenge (replay and cross-session submissions refused).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { test } from 'node:test';
import { withNativeSignIn, seal, unseal, appleChallenges, memoryChallengeStore, verifyAppleIdentityToken, KEY_HEADER, type ChallengeCookies } from '../../auth/server.ts';

const scheme = 'nn-dev.example.app';
const cb = 'https://app.example/api/auth/callback/apple';
const secret = crypto.randomBytes(32).toString('base64');
const flowKey = () => crypto.randomBytes(32).toString('base64url');
const urlencoded = { 'content-type': 'application/x-www-form-urlencoded' };
const handBack = (sealed: string, k: string, url = cb) => new Request(url, { method: 'POST', headers: { ...urlencoded, [KEY_HEADER]: k }, body: `nn-sealed=${sealed}` });
/** A library that records what reaches its POST. */
function library() {
  const posts: { url: string; origin: string | null; body: string }[] = [];
  return { posts, handlers: { GET: (_r: Request) => new Response('lib get'), POST: async (r: Request) => { posts.push({ url: r.url, origin: r.headers.get('origin'), body: await r.text() }); return new Response('lib post'); } } };
}
/** AES-256-GCM of any JSON under `key`, as seal() does, without the package (an attacker's envelope). */
async function aesSeal(body: unknown, key: string) {
  const iv = crypto.randomBytes(12);
  const k = await crypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), 'AES-GCM', false, ['encrypt']);
  return Buffer.concat([iv, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, Buffer.from(JSON.stringify(body))))]).toString('base64url');
}

test('sealed hand-back: an envelope not minted by this server is refused before the library', async () => {
  const lib = library();
  const h = withNativeSignIn(lib.handlers, { scheme, secret });
  const k = flowKey();
  const form = { p: '/api/auth/callback/apple', t: Date.now(), o: 'https://evil.example', f: [['code', 'x']] as [string, string][] };
  const forged = [
    await seal(form, k), // the old format: no MAC
    await seal(form, k, 'another server\'s secret'),
    await aesSeal({ ...form, v: 2, m: 'A'.repeat(43) }, k), // a made-up MAC
  ];
  // a genuine envelope of another flow, moved under this flow's key (the MAC covers the key)
  const k2 = flowKey();
  const genuine = (await unseal(await seal(form, k2, secret), k2))!;
  forged.push(await aesSeal(genuine, k));
  for (const s of forged) assert.equal(((await h.POST(handBack(s, k))) as Response).status, 400);
  // a genuine envelope for the callback, handed back on another callback path
  assert.equal(((await h.POST(handBack(await seal(form, k, secret), k, 'https://app.example/api/auth/callback/google'))) as Response).status, 400);
  assert.deepEqual(lib.posts, []);
  // the genuine one: the library's POST, with the provider's Origin the server saw and sealed
  assert.equal(await ((await h.POST(handBack(await seal(form, k, secret), k))) as Response).text(), 'lib post');
  assert.deepEqual(lib.posts, [{ url: cb, origin: 'https://evil.example', body: 'code=x' }]);
});

test('sealed hand-back: end to end, the provider\'s POST → 303 → the app\'s POST → the library; a GET hand-back is refused', async () => {
  const lib = library();
  const h = withNativeSignIn(lib.handlers, { scheme, secret });
  const k = flowKey();
  const res = (await h.POST(new Request(cb, { method: 'POST', headers: { ...urlencoded, origin: 'https://appleid.apple.com' }, body: `code=c0de&id_token=t.o.k&state=st~nn-sign-in.${k}` }))) as Response;
  assert.equal(res.status, 303);
  const sealed = new URL(res.headers.get('location')!.replace(`${scheme}:`, 'https://app.example')).searchParams.get('nn-sealed')!;
  assert.equal(((await h.GET(new Request(`${cb}?nn-sealed=${sealed}`, { headers: { [KEY_HEADER]: k } }))) as Response).status, 400);
  assert.deepEqual(lib.posts, []);
  assert.equal(await ((await h.POST(handBack(sealed, k))) as Response).text(), 'lib post');
  assert.deepEqual(lib.posts, [{ url: cb, origin: 'https://appleid.apple.com', body: 'code=c0de&id_token=t.o.k&state=st' }]);
  // the MAC is inside: the app (Android's signInWithApple) still opens it with the flow key alone
  assert.deepEqual((await unseal(sealed, k))?.f, [['code', 'c0de'], ['id_token', 't.o.k'], ['state', 'st']]);
});

test('sealed hand-back: no server secret → a 500 naming the fix; the own route (no handlers) seals without one', async () => {
  const saved = ['NEXT_NATIVE_SECRET', 'AUTH_SECRET', 'NEXTAUTH_SECRET', 'BETTER_AUTH_SECRET'].map((n) => [n, process.env[n]] as const);
  for (const [n] of saved) delete process.env[n];
  try {
    const k = flowKey();
    const provider = () => new Request(cb, { method: 'POST', headers: urlencoded, body: `code=c&state=~nn-sign-in.${k}` });
    const r = (await withNativeSignIn(library().handlers, { scheme }).POST(provider())) as Response;
    assert.equal(r.status, 500);
    assert.match(await r.text(), /NEXT_NATIVE_SECRET/);
    assert.equal(((await withNativeSignIn({ scheme }).POST(provider())) as Response).status, 303);
    // each library's secret serves
    for (const n of ['NEXT_NATIVE_SECRET', 'AUTH_SECRET', 'NEXTAUTH_SECRET', 'BETTER_AUTH_SECRET']) {
      process.env[n] = 's3cret';
      assert.equal(((await withNativeSignIn(library().handlers, { scheme }).POST(provider())) as Response).status, 303, n);
      delete process.env[n];
    }
  } finally { for (const [n, v] of saved) if (v !== undefined) process.env[n] = v; }
});

test('sealed hand-back: only callback paths are read (callbackPaths to name others); other POSTs reach the library unread', async () => {
  const lib = library();
  const k = flowKey();
  const marked = (url: string) => new Request(url, { method: 'POST', headers: urlencoded, body: `code=c&state=s~nn-sign-in.${k}` });
  const h = withNativeSignIn(lib.handlers, { scheme, secret });
  assert.equal(((await h.POST(marked('https://app.example/api/auth/signin/apple'))) as Response).status, 200);
  assert.equal(((await h.POST(marked('https://app.example/api/auth/callback'))) as Response).status, 303);
  const custom = withNativeSignIn(lib.handlers, { scheme, secret, callbackPaths: ['/auth/return', /^\/oidc\/[a-z]+\/done$/] });
  assert.equal(((await custom.POST(marked('https://app.example/auth/return'))) as Response).status, 303);
  assert.equal(((await custom.POST(marked('https://app.example/oidc/x/done'))) as Response).status, 303);
  assert.equal(((await custom.POST(marked(cb))) as Response).status, 200);
  assert.equal(lib.posts.length, 2);
});

test('form body: read with a byte limit while streaming (no Content-Length), never past it; a larger body is the library\'s', async () => {
  const run = async (url: string, size: number, headers: Record<string, string> = {}) => {
    let pulled = 0;
    const chunk = new Uint8Array(16 * 1024).fill(0x61);
    const body = new ReadableStream({ pull(c) { if (pulled >= size) return c.close(); pulled += chunk.length; c.enqueue(chunk); } });
    let seen = -1;
    const h = withNativeSignIn({ GET: (_r: Request) => new Response(''), POST: async (r: Request) => { seen = (await r.arrayBuffer()).byteLength; return new Response('lib'); } }, { scheme, secret });
    const res = (await h.POST(new Request(url, { method: 'POST', headers: { ...urlencoded, ...headers }, body, duplex: 'half' } as RequestInit))) as Response;
    return { pulledBeforeLibrary: pulled, seen, status: res.status };
  };
  const big = await run(cb, 8 * 1024 * 1024);
  assert.equal(big.seen, 8 * 1024 * 1024); // the library got every byte
  const lazy = await (async () => {
    let pulled = 0;
    const chunk = new Uint8Array(16 * 1024);
    const body = new ReadableStream({ pull(c) { if (pulled >= 8 * 1024 * 1024) return c.close(); pulled += chunk.length; c.enqueue(chunk); } });
    const h = withNativeSignIn({ GET: (_r: Request) => new Response(''), POST: (_r: Request) => new Response('lib: unread') }, { scheme, secret });
    await h.POST(new Request(cb, { method: 'POST', headers: urlencoded, body, duplex: 'half' } as RequestInit));
    return pulled;
  })();
  assert.ok(lazy <= 160 * 1024, `the helper pulled ${lazy} bytes of an 8 MB body`);
  // a Content-Length over the limit: not read at all
  const declared = await (async () => {
    let pulls = 0;
    const body = new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(1024)); if (pulls > 200) c.close(); } });
    const h = withNativeSignIn({ GET: (_r: Request) => new Response(''), POST: (_r: Request) => new Response('lib') }, { scheme, secret });
    await h.POST(new Request(cb, { method: 'POST', headers: { ...urlencoded, 'content-length': String(1 << 20) }, body, duplex: 'half' } as RequestInit));
    return pulls;
  })();
  assert.ok(declared <= 2, `${declared} pulls`);
  // a marked form over the limit is not sealed (the library answers it)
  const k = flowKey();
  const padded = `state=s~nn-sign-in.${k}&pad=${'a'.repeat(70 * 1024)}`;
  const lib = library();
  const r = (await withNativeSignIn(lib.handlers, { scheme, secret }).POST(new Request(cb, { method: 'POST', headers: urlencoded, body: padded }))) as Response;
  assert.equal(await r.text(), 'lib post');
});

// ---- Apple's keys ----
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const rotated = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkOf = (k: crypto.KeyObject, kid: string) => ({ ...k.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function sign(claims: Record<string, unknown>, kid = 'K1', pk = privateKey) {
  const head = b64({ alg: 'RS256', kid }), body = b64(claims);
  return `${head}.${body}.${crypto.sign('sha256', Buffer.from(`${head}.${body}`), pk).toString('base64url')}`;
}
const claims = (o: Record<string, unknown> = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return { iss: 'https://appleid.apple.com', aud: 'dev.example.app', sub: '001.s', iat: now, exp: now + 600, ...o };
};
async function keyServer(t: { after(fn: () => void): void }, keys: () => object[] | number, delay = 20) {
  let hits = 0;
  const s = http.createServer((_q, r) => {
    hits++;
    setTimeout(() => { const k = keys(); if (typeof k === 'number') { r.statusCode = k; return r.end(); } r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ keys: k })); }, delay);
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  let n = 0;
  return { hits: () => hits, uri: () => `http://127.0.0.1:${(s.address() as { port: number }).port}/keys/${n++}` };
}

test('jwks: one fetch for a cold miss and for a burst; forged kids on a fresh set cost none; a rotated key gets in after the cooldown', async (t) => {
  let set: object[] | number = [jwkOf(publicKey, 'K1')];
  const srv = await keyServer(t, () => set);
  const uri = srv.uri();
  const opts = { audience: 'dev.example.app', jwksUri: uri };
  await assert.rejects(verifyAppleIdentityToken(sign(claims(), 'NOPE'), opts), /not among/);
  assert.equal(srv.hits(), 1);
  await verifyAppleIdentityToken(sign(claims()), opts); // the cached set, 1 h
  assert.equal(srv.hits(), 1);
  const burst = srv.uri();
  await Promise.all(Array.from({ length: 25 }, () => verifyAppleIdentityToken(sign(claims()), { ...opts, jwksUri: burst })));
  assert.equal(srv.hits(), 2);
  await Promise.all(Array.from({ length: 50 }, (_, i) => verifyAppleIdentityToken(sign(claims(), `X${i}`), opts).catch(() => {})));
  assert.equal(srv.hits(), 2, 'unknown kids within the cooldown fetch nothing');
  // Apple rotates: a token signed with a new key. Within the minute: refused without a fetch; after it: one fetch, accepted
  set = [jwkOf(publicKey, 'K1'), jwkOf(rotated.publicKey, 'K2')];
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const fresh = () => sign(claims(), 'K2', rotated.privateKey);
  await assert.rejects(verifyAppleIdentityToken(fresh(), opts), /not among/);
  assert.equal(srv.hits(), 2);
  t.mock.timers.tick(61_000);
  const [a, b] = await Promise.all([verifyAppleIdentityToken(fresh(), opts), verifyAppleIdentityToken(fresh(), opts)]);
  assert.equal(a.sub, b.sub);
  assert.equal(srv.hits(), 3);
  // an hour on: the set is fetched again; Apple down then (503) → the last set still verifies its keys
  t.mock.timers.tick(3601_000);
  set = 503;
  assert.equal((await verifyAppleIdentityToken(sign(claims()), opts)).sub, '001.s');
  assert.equal(srv.hits(), 4);
  // Apple up again and the key withdrawn: refused (after the cooldown)
  t.mock.timers.tick(61_000);
  set = [jwkOf(rotated.publicKey, 'K2')];
  await assert.rejects(verifyAppleIdentityToken(sign(claims()), opts), /not among/);
  assert.equal(srv.hits(), 5);
  t.mock.timers.reset();
});

test('jwks: Apple down at the hourly refresh → every concurrent caller (the one that fetches and those that join it) verifies from the last set; past a day, none', async (t) => {
  let set: object[] | number = [jwkOf(publicKey, 'K1')];
  const srv = await keyServer(t, () => set);
  const opts = { audience: 'dev.example.app', jwksUri: srv.uri() };
  await verifyAppleIdentityToken(sign(claims()), opts);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(3601_000);
  set = 503;
  const burst = () => Promise.allSettled(Array.from({ length: 10 }, () => verifyAppleIdentityToken(sign(claims()), opts)));
  const out = await burst();
  assert.deepEqual(out.map((o) => o.status), Array(10).fill('fulfilled'), String(out.find((o) => o.status === 'rejected')?.reason));
  assert.equal(srv.hits(), 2);
  t.mock.timers.tick(24 * 3600_000);
  const late = await burst();
  assert.deepEqual(late.map((o) => o.status), Array(10).fill('rejected'));
  assert.match(String((late[1] as PromiseRejectedResult).reason), /answered 503/);
  assert.equal(srv.hits(), 3);
  t.mock.timers.reset();
});

test('jwks: a deadline on the fetch (an endpoint that never answers rejects, not hangs)', async (t) => {
  const s = http.createServer(() => {});
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  const t0 = Date.now();
  await assert.rejects(verifyAppleIdentityToken(sign(claims()), { audience: 'dev.example.app', jwksUri: `http://127.0.0.1:${(s.address() as { port: number }).port}/k` }), /abort|timeout/i);
  const took = Date.now() - t0;
  assert.ok(took >= 4_500 && took < 8_000, `${took} ms`);
});

// ---- the nonce challenge ----
/** A cookie jar as Next's cookies() and the request header the browser / app sends back. */
function session() {
  const m = new Map<string, { value: string; options?: unknown }>();
  const jar: ChallengeCookies & { options(n: string): unknown } = {
    get: (n) => (m.has(n) ? { value: m.get(n)!.value } : undefined),
    set: (n, value, options) => { m.set(n, { value, options }); },
    delete: (n) => { m.delete(n); },
    options: (n) => m.get(n)?.options,
  };
  const request = () => new Request('https://app.example/api/auth/callback/apple-native', { method: 'POST', headers: { cookie: [...m].map(([k, v]) => `${k}=${v.value}`).join('; ') } });
  return { jar, request };
}

test('apple challenge: issued per session, taken once; replays and other sessions are refused', async (t) => {
  const srv = await keyServer(t, () => [jwkOf(publicKey, 'K1')], 0);
  const jwksUri = srv.uri();
  const apple = appleChallenges();
  const victim = session(), attacker = session();
  const nonce = await apple.issue(victim.jar);
  assert.match(nonce, /^[0-9a-f]{64}$/); // a SHA-256: the raw value never leaves the server
  assert.deepEqual(victim.jar.options('nn-apple-challenge'), { httpOnly: true, sameSite: 'lax', secure: false, path: '/', maxAge: 600 });
  const token = sign(claims({ nonce, nonce_supported: true }));
  const opts = { audience: 'dev.example.app', jwksUri };
  // the attacker has the token (a log, a proxy) and its own session, or none
  await assert.rejects(apple.verify(token, attacker.request(), opts), /no challenge/);
  await apple.issue(attacker.jar);
  await assert.rejects(apple.verify(token, attacker.request(), opts), /nonce does not match/);
  const request = victim.request();
  assert.equal((await apple.verify(token, request, opts)).sub, '001.s');
  await assert.rejects(apple.verify(token, request, opts), /used or expired/); // the same submission again
  // from Next's cookies(): the cookie is removed too
  const s2 = session();
  const n2 = await apple.issue(s2.jar);
  assert.equal((await apple.verify(sign(claims({ nonce: n2 })), s2.jar, opts)).sub, '001.s');
  assert.equal(s2.jar.get('nn-apple-challenge'), undefined);
  // take(): the raw nonce for a library that checks the token itself (Supabase, Better Auth), once
  const s5 = session();
  const n5 = await apple.issue(s5.jar);
  const raw = await apple.take(s5.request());
  assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), n5);
  await assert.rejects(apple.take(s5.request()), /used or expired/);
  // a token without a nonce, a challenge past its ttl
  const s3 = session();
  await apple.issue(s3.jar);
  await assert.rejects(apple.verify(sign(claims()), s3.request(), opts), /nonce does not match/);
  const short = appleChallenges({ ttl: 1 });
  const s4 = session();
  const n4 = await short.issue(s4.jar);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2_000 });
  await assert.rejects(short.verify(sign(claims({ nonce: n4 })), s4.request(), opts), /used or expired/);
  t.mock.timers.reset();
});

test('apple challenge: two concurrent submissions of one challenge → exactly one passes; a shared store (async take)', async (t) => {
  const srv = await keyServer(t, () => [jwkOf(publicKey, 'K1')], 0);
  const opts = { audience: 'dev.example.app', jwksUri: srv.uri() };
  // a store as Redis would be (GETDEL), asynchronous
  const rows = new Map<string, string>();
  const store = { set: async (id: string, v: string) => { rows.set(id, v); }, take: async (id: string) => { await new Promise((r) => setTimeout(r, 5)); const v = rows.get(id) ?? null; rows.delete(id); return v; } };
  // (a non-atomic take, get-then-delete, would let both through: the store's contract is one step)
  const apple = appleChallenges({ store });
  const s = session();
  const nonce = await apple.issue(s.jar);
  const token = sign(claims({ nonce }));
  const outcomes = await Promise.allSettled(Array.from({ length: 5 }, () => apple.verify(token, s.request(), opts)));
  assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
  assert.equal(rows.size, 0);
  // issue needs a writable jar (a Server Action's cookies())
  await assert.rejects(apple.issue({ get: () => undefined }), /cookies\(\) from next\/headers/);
  // the memory store: bounded, expired entries swept
  const mem = memoryChallengeStore(3);
  for (const id of ['a', 'b', 'c', 'd']) mem.set(id, id, 60);
  assert.equal(mem.take('a'), null);
  assert.equal(mem.take('d'), 'd');
  assert.equal(mem.take('d'), null);
});

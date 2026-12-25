// `@next-native/core/auth`, the server half of sign-in through the system browser (index.ts adds the client calls; SPEC §14
// "OAuth sign-in", docs/guides/sign-in-with-google.md, apple-sign-in.md).
//
//   // app/api/auth/[...nextauth]/route.ts (Auth.js)        export const { GET, POST } = withNativeSignIn(handlers);
//   // app/api/auth/[...all]/route.ts (Better Auth)         export const { GET, POST } = withNativeSignIn(toNextJsHandler(auth));
//   // app/auth/callback/route.ts (Supabase)                export const GET = withNativeSignIn(async (request) => { … });
//
// Google and Facebook refuse embedded web views, so the app opens their sign-in in the system's browser session
// (ASWebAuthenticationSession, a Custom Tab / Auth Tab), whose cookie jar is not the app's. The app marks such a
// flow: it appends `~nn-sign-in` to the authorize URL's `state` (OAuth's `redirect_uri` returns to the app; the
// provider sends `state` back unchanged), or adds `nn-sign-in=1` to a broker's return URL (Supabase's `redirect_to`).
// When the provider's redirect reaches the app's callback in that browser, this answers, for a marked request only, a
// redirect to the app's own URL scheme with the callback's path and query (the mark taken off). The app then requests
// the real callback with ITS cookie jar, where the sign-in started: the library's own checks (state, PKCE verifier,
// nonce) run unchanged and the session cookie lands in the app. Nothing secret beyond the one-time code (useless
// without the verifier and the server's client secret) crosses the scheme URL. Every other request is the library's,
// byte for byte (the web is unchanged).
//
// Sign in with Apple's web flow (and any provider asked for `response_mode=form_post`) answers with a cross-site POST
// to the callback, in that browser. For a marked POST to a callback path the helper seals the form (AES-256-GCM with the
// flow's key, which the app put in the mark: `state` + `~nn-sign-in.<key>`; inside, an HMAC under a key derived from the
// server's secret) and answers `303 <scheme>:/<path>?nn-sealed=<ciphertext>`: no id_token, code, name or email in the
// clear in the scheme URL. The app then POSTs `nn-sealed=…` to `<path>` with its cookie jar and the key in the
// `X-Next-Native-Sign-In` header; the helper opens it, checks the server's MAC (only this server mints envelopes, for
// that path, bound to that flow key) and calls the library's own POST handler with the form (the mark off) and the
// app's cookies (sec-auth-hardening.md). No store; the secret is the app's own
// (`NEXT_NATIVE_SECRET`, else Auth.js's `AUTH_SECRET` or Better Auth's `BETTER_AUTH_SECRET`, through HKDF).
// `verifyAppleIdentityToken` (below) is the id-token check for libraries without one (Auth.js); `appleChallenges` the
// server-issued, session-bound, single-use nonce it is checked against.

/** The suffix the app appends to `state` (unreserved URL characters only: never in base64url, hex or JWT states). */
export const STATE_MARK = '~nn-sign-in';
/** The query parameter the app adds to a broker's return URL (Supabase's `redirect_to`). */
export const RETURN_PARAM = 'nn-sign-in';
/** The sealed form's query parameter, and the request header the app sends the flow's key in. */
export const SEALED_PARAM = 'nn-sealed';
export const KEY_HEADER = 'x-next-native-sign-in';
/** A sealed hand-back older than this is refused (Apple's codes live five minutes). */
const SEALED_MAX_AGE_MS = 10 * 60 * 1000;
/** The most of a callback's form body the helper reads (Apple's form_post: a few KB); a larger body is the library's. */
const FORM_LIMIT = 64 * 1024;

/** `state` without the app's mark, and the flow's key when the mark carries one; null when unmarked. */
export function unmarkState(state: string): { state: string; key: string | null } | null {
  const m = /~nn-sign-in(?:\.([A-Za-z0-9_-]{43}))?$/.exec(state);
  return m ? { state: state.slice(0, m.index), key: m[1] ?? null } : null;
}

export interface NativeSignInOptions {
  /** The app's URL scheme; default `process.env.NEXT_NATIVE_SCHEME`, which `withNextNative` sets from
   *  next-native.config.json (`signIn.scheme`, else `nn-<ios.bundleId>`). */
  scheme?: string;
  /** The server secret the sealed form_post hand-back is authenticated with (HKDF-SHA256 under a label of its own);
   *  default `NEXT_NATIVE_SECRET`, else `AUTH_SECRET` / `NEXTAUTH_SECRET` (Auth.js) or `BETTER_AUTH_SECRET`. */
  secret?: string;
  /** The paths whose provider POSTs are sealed and whose hand-backs are opened; default: a path with a `callback`
   *  segment (Auth.js and Better Auth: `/api/auth/callback/<provider>`). Every other POST is the library's, unread. */
  callbackPaths?: (string | RegExp)[];
}

const decode = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };

/**
 * The redirect to the app for a marked callback request, or null (not a native sign-in: the library answers). The
 * query is rebuilt from the raw one: every other parameter keeps its bytes.
 */
export function nativeSignInReturn(request: Request, options: NativeSignInOptions = {}): Response | null {
  const url = new URL(request.url);
  if (!url.search) return null;
  let marked = false;
  const kept: string[] = [];
  for (const pair of url.search.slice(1).split('&')) {
    const i = pair.indexOf('=');
    const name = decode(i < 0 ? pair : pair.slice(0, i));
    if (name === RETURN_PARAM) { marked = true; continue; }
    if (name === 'state' && i >= 0) {
      const un = unmarkState(decode(pair.slice(i + 1)));
      if (un) {
        marked = true;
        if (un.state) kept.push(`state=${encodeURIComponent(un.state)}`); // (the app added `state` when the library sent none)
        continue;
      }
    }
    if (pair) kept.push(pair);
  }
  if (!marked) return null;
  return toApp(url.pathname, kept.join('&'), 302, options);
}

const text = (body: string, status: number) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

/** The redirect to `<scheme>:<path>?<query>`, or a 500 naming the fix when the scheme is unknown. */
function toApp(pathname: string, query: string, status: number, options: NativeSignInOptions): Response {
  const scheme = options.scheme ?? process.env.NEXT_NATIVE_SCHEME;
  if (!scheme || !/^[a-z][a-z0-9+.-]*$/i.test(scheme) || /^(https?|javascript|data|file|blob|about)$/i.test(scheme)) {
    return text('next-native sign-in: the app\'s URL scheme is unknown here. Wrap next.config in withNextNative '
      + '(it sets NEXT_NATIVE_SCHEME from next-native.config.json), or pass withNativeSignIn(handlers, { scheme }).\n', 500);
  }
  // RFC 8252 §7.1's form: `<scheme>:/<path>`. Only the app that started the flow takes it on iOS
  // (ASWebAuthenticationSession) and with Chrome's Auth Tab; elsewhere it is the app's intent filter (report §5).
  return new Response(null, { status, headers: {
    location: `${scheme}:${pathname}${query ? `?${query}` : ''}`,
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
  } });
}

// ---- form_post: the sealed hand-back -------------------------------------------------------------------------------

const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const unb64url = (s: string) => new Uint8Array(Buffer.from(s, 'base64url'));
const utf8 = (s: string) => new TextEncoder().encode(s);
const aesKey = (key: string, use: KeyUsage) => {
  const raw = unb64url(key);
  if (raw.length !== 32) throw new Error('bad key');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [use]);
};

/** The app's secret for sealing: the option, else the env (next-native's own, Auth.js's, Better Auth's). */
const sealingSecret = (options: NativeSignInOptions) => options.secret ?? process.env.NEXT_NATIVE_SECRET ?? process.env.AUTH_SECRET
  ?? process.env.NEXTAUTH_SECRET ?? process.env.BETTER_AUTH_SECRET;
const NO_SECRET = 'next-native sign-in: a provider\'s POST (response_mode=form_post) is handed to the app sealed with a server '
  + 'secret, and none is set: set NEXT_NATIVE_SECRET (32+ random bytes; AUTH_SECRET or BETTER_AUTH_SECRET also serve), or pass '
  + 'withNativeSignIn(handlers, { secret }).\n';

const macKeys = new Map<string, Promise<CryptoKey>>();
/** HMAC-SHA256 key = HKDF-SHA256(secret, salt "next-native/auth", info "sealed sign-in form v2"): the app's secret is
 *  never used as is, so sharing Auth.js's or Better Auth's is safe. */
const macKey = (secret: string) => {
  let k = macKeys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey('raw', utf8(secret), 'HKDF', false, ['deriveKey']).then((ikm) => crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: utf8('next-native/auth'), info: utf8('sealed sign-in form v2') },
      ikm, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']));
    macKeys.set(secret, k);
  }
  return k;
};
/** What the MAC covers: the version, the flow's key (the envelope is that flow's), and every field. */
const macInput = (form: SealedForm, key: string) => utf8(JSON.stringify(['nn-sealed', 2, key, form.p, form.t, form.o, form.f]));

/** What a sealed hand-back holds: the callback path, when, the POST's Origin and its form fields (the mark off); `v`
 *  2 and `m`, the server's MAC (absent when sealed without a secret: the app can open it, the server never replays it). */
export interface SealedForm { p: string; t: number; o: string | null; f: [string, string][]; v?: number; m?: string }

/** base64url(iv ‖ AES-256-GCM(JSON)) under the flow's key (base64url, 32 bytes); with `secret`, the server's MAC inside. */
export async function seal(form: SealedForm, key: string, secret?: string): Promise<string> {
  const { p, t, o, f } = form;
  const body: SealedForm = { v: 2, p, t, o, f };
  if (secret) body.m = b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await macKey(secret), macInput(body, key))));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(key, 'encrypt'), utf8(JSON.stringify(body))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return b64url(out);
}

/** The sealed form, or null (wrong key, tampered, not one); with `secret`, also null unless this server's MAC is in it. */
export async function unseal(sealed: string, key: string, secret?: string): Promise<SealedForm | null> {
  try {
    const b = unb64url(sealed);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, await aesKey(key, 'decrypt'), b.slice(12));
    const form = JSON.parse(new TextDecoder().decode(pt)) as SealedForm;
    if (typeof form?.p !== 'string' || typeof form.t !== 'number' || !Array.isArray(form.f)) return null;
    if (secret !== undefined) {
      if (form.v !== 2 || typeof form.m !== 'string') return null;
      if (!await crypto.subtle.verify('HMAC', await macKey(secret), unb64url(form.m), macInput(form, key))) return null;
    }
    return form;
  } catch { return null; }
}

const isForm = (r: Request) => /^application\/x-www-form-urlencoded\b/i.test(r.headers.get('content-type') ?? '');
const isCallback = (pathname: string, options: NativeSignInOptions) => options.callbackPaths
  ? options.callbackPaths.some((p) => (typeof p === 'string' ? p === pathname : p.test(pathname)))
  : /\/callback(\/|$)/.test(pathname);

/** The form fields of a POST, read from a copy (the request stays whole for the library) and at most `FORM_LIMIT`
 *  bytes, counted while streaming (a Content-Length is not trusted, and may be absent); null when larger or unreadable. */
async function readForm(request: Request): Promise<[string, string][] | null> {
  if (Number(request.headers.get('content-length')) > FORM_LIMIT) return null;
  const body = request.clone().body;
  if (!body) return [];
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > FORM_LIMIT) { reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
  } catch { return null; }
  return [...new URLSearchParams(Buffer.concat(chunks).toString('utf8'))];
}

/** A marked form POST (the provider's `response_mode=form_post` in the system browser) → `303 <scheme>:/<path>?nn-sealed=…`;
 *  null when the POST is not one (the library answers it). `post`: the route has a library POST to replay into, so the
 *  envelope must carry the server's MAC (a secret is needed). */
export async function nativeSignInPost(request: Request, options: NativeSignInOptions = {}, post = true): Promise<Response | null> {
  if (request?.method !== 'POST' || !isForm(request)) return null;
  const url = new URL(request.url);
  if (!isCallback(url.pathname, options)) return null;
  const fields = await readForm(request);
  if (!fields) return null;
  const i = fields.findIndex(([k]) => k === 'state');
  const un = i >= 0 ? unmarkState(fields[i][1]) : null;
  if (!un) return null;
  if (!un.key) return text('next-native sign-in: this provider answers with a POST (response_mode=form_post), which needs the next-native runtime of this package version or later (the flow key in its mark).\n', 400);
  const secret = sealingSecret(options);
  if (!secret && post) return text(NO_SECRET, 500);
  if (un.state) fields[i] = ['state', un.state]; else fields.splice(i, 1);
  const sealed = await seal({ p: url.pathname, t: Date.now(), o: request.headers.get('origin'), f: fields }, un.key, secret);
  return toApp(url.pathname, `${SEALED_PARAM}=${sealed}`, 303, options);
}

/** The app's hand-back of a sealed form (a POST of `nn-sealed=…` to the callback, the flow's key in the header) → the
 *  library's POST, as the provider's form with the app's cookies; null when the request is not one. */
export async function nativeSignInSealed(request: Request, post: Handler | undefined, rest: never[], options: NativeSignInOptions = {}): Promise<Response | null> {
  const key = request?.headers.get(KEY_HEADER);
  if (request?.method !== 'POST' || !key || !isForm(request)) return null;
  const url = new URL(request.url);
  if (!isCallback(url.pathname, options)) return null;
  const fields = await readForm(request);
  const sealed = fields?.find(([k]) => k === SEALED_PARAM)?.[1];
  if (sealed === undefined) return null;
  if (!post) return text('next-native sign-in: this route has no POST handler for the provider\'s form.\n', 405);
  const secret = sealingSecret(options);
  if (!secret) return text(NO_SECRET, 500);
  const form = await unseal(sealed, key, secret);
  if (!form || form.p !== url.pathname || Math.abs(Date.now() - form.t) > SEALED_MAX_AGE_MS) return text('next-native sign-in: the sealed answer is not valid here (key, server secret, path or age).\n', 400);
  const headers = new Headers(request.headers);
  headers.delete(KEY_HEADER);
  headers.delete('content-length');
  headers.set('content-type', 'application/x-www-form-urlencoded');
  // the provider's Origin, which this server saw on its POST and sealed under its own MAC
  if (form.o) headers.set('origin', form.o); else headers.delete('origin');
  // the same class as the request Next handed in (NextRequest: libraries read `nextUrl`); on the Edge runtime that is a
  // NextRequestHint, whose constructor takes {input, init, page}: then its parent class (NextRequest), and so on
  const init = { method: 'POST', headers, body: new URLSearchParams(form.f).toString() };
  let replay: Request | undefined;
  for (let C = request.constructor as typeof Request; !replay; C = Object.getPrototypeOf(C)) {
    try { replay = new C(url.toString(), init); } catch (e) { if (C === Request || !(C.prototype instanceof Request)) throw e; }
  }
  return (await post(replay, ...rest)) as Response;
}

type Handler = (request: Request, ...rest: never[]) => unknown;

const notFound: Handler = () => new Response(null, { status: 404 });
const OLD_HAND_BACK = 'next-native sign-in: a sealed answer comes back as a POST since this package version: rebuild the app '
  + 'with the same next-native version as the server.\n';

/**
 * The route's handlers with sign-in returns to the app answered first (GET: the provider's redirect; POST to a callback
 * path: the provider's form_post, sealed, and the app's hand-back of it). Takes a handler function or an object of them
 * (`{ GET, POST }`), and returns the same shape; with no argument, `{ GET, POST }` that answer only sign-in returns (a
 * `redirect_uri` for `signInWithApple`'s web flow on a route of its own, any path). A handler function wraps GET only
 * (Supabase's `/auth/callback`); pass `{ GET, POST }` for form_post.
 */
export function withNativeSignIn(options?: NativeSignInOptions): { GET: (request: Request) => Promise<Response>; POST: (request: Request) => Promise<Response> };
export function withNativeSignIn<T extends Handler | Record<string, unknown>>(handlers: T, options?: NativeSignInOptions): T;
export function withNativeSignIn(handlers?: Handler | Record<string, unknown> | NativeSignInOptions, options: NativeSignInOptions = {}) {
  // no handlers (or only options): signInWithApple's own redirect_uri route: its POSTs are sealed for the app to open
  const own = handlers === undefined || (typeof handlers === 'object' && handlers !== null
    && Object.keys(handlers).every((k) => k === 'scheme' || k === 'secret' || k === 'callbackPaths'));
  if (own) { options = (handlers as NativeSignInOptions | undefined) ?? {}; handlers = { GET: notFound, POST: notFound }; }
  const get = (h: Handler): Handler => (request, ...rest) => {
    const back = nativeSignInReturn(request, options);
    if (back) return back;
    // an app built with an older runtime hands a sealed answer back as a GET: refused (a GET never runs a POST handler)
    if (request?.method === 'GET' && request.url && new URL(request.url).searchParams.has(SEALED_PARAM)) return text(OLD_HAND_BACK, 400);
    return h(request, ...rest);
  };
  if (typeof handlers === 'function') return get(handlers as Handler);
  const out: Record<string, unknown> = { ...(handlers as Record<string, unknown>) };
  const post = typeof out.POST === 'function' ? out.POST as Handler : undefined;
  if (typeof out.GET === 'function') out.GET = get(out.GET as Handler);
  const postOptions = own && !options.callbackPaths ? { ...options, callbackPaths: [/^/] } : options;
  if (post) out.POST = ((request: Request, ...rest: never[]) => {
    // anything but a form POST to a callback path: the library's, untouched (not even made async)
    if (request?.method !== 'POST' || !isForm(request) || !isCallback(new URL(request.url).pathname, postOptions)) return post(request, ...rest);
    return (async () => await nativeSignInSealed(request, own ? undefined : post, rest, postOptions)
      ?? await nativeSignInPost(request, postOptions, !own)
      ?? post(request, ...rest))();
  }) as Handler;
  return out;
}

// ---- Sign in with Apple's identity token (server side) -------------------------------------------------------------

export interface AppleTokenOptions {
  /** the client ids the token may be for: the app's bundle id (the native sheet) and / or the Services ID (the web) */
  audience: string | string[];
  /** the nonce the app passed to signInWithApple: the token's `nonce` claim must equal it or its SHA-256 (hex); a token
   *  with a nonce claim is refused without one. Take it from the server's own record of what it issued to this session,
   *  once (`appleChallenges().verify` does): a nonce the client sends along with the token proves nothing */
  nonce?: string;
  /** default https://appleid.apple.com (and its /auth/keys); a test issuer for fixtures */
  issuer?: string;
  jwksUri?: string;
  /** seconds of clock skew allowed (default 60) */
  leeway?: number;
}

/** The claims of a Sign in with Apple identity token. */
export interface AppleIdentityClaims {
  iss: string; aud: string; sub: string; exp: number; iat: number;
  email?: string; email_verified?: boolean | string; is_private_email?: boolean | string;
  nonce?: string; nonce_supported?: boolean; real_user_status?: number; [claim: string]: unknown;
}

// Apple's keys, per JWKS URI: one fetch at a time (concurrent verifications share it), a deadline on it, kept an hour;
// a kid not in a fresh set fetches again (Apple rotates keys) at most once a minute, so forged kids cost no fetches.
const JWKS_TTL_MS = 3600_000, JWKS_COOLDOWN_MS = 60_000, JWKS_TIMEOUT_MS = 5_000;
type KeySet = { at: number; tried: number; keys: JsonWebKey[]; pending?: Promise<JsonWebKey[]> };
// (one per process, as the challenge store: every copy of this module shares the keys, their fetch and its cooldown)
const jwks: Map<string, KeySet> = ((globalThis as { [k: symbol]: Map<string, KeySet> })[Symbol.for('next-native.appleKeys')] ??= new Map());

function fetchKeys(uri: string): Promise<JsonWebKey[]> {
  let e = jwks.get(uri);
  if (!e) jwks.set(uri, e = { at: 0, tried: 0, keys: [] });
  const entry = e;
  return entry.pending ??= (async () => {
    entry.tried = Date.now();
    try {
      // the deadline covers the body too (the signal aborts its stream)
      const res = await fetch(uri, { redirect: 'error', signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Sign in with Apple: ${uri} answered ${res.status}`);
      const keys = ((await res.json()) as { keys?: JsonWebKey[] }).keys;
      Object.assign(entry, { at: Date.now(), keys: Array.isArray(keys) ? keys : [] });
      return entry.keys;
    } finally { entry.pending = undefined; }
  })();
}

async function appleKey(uri: string, kid: string): Promise<JsonWebKey | undefined> {
  const find = (keys: JsonWebKey[]) => keys.find((j) => (j as { kid?: string }).kid === kid);
  const e = jwks.get(uri);
  const now = Date.now();
  // a fetch in flight is joined (fetchKeys returns it), and its failure falls back as the fetching caller's does
  if (e && !e.pending && now - e.at < JWKS_TTL_MS && (find(e.keys) || now - e.tried < JWKS_COOLDOWN_MS)) return find(e.keys);
  try { return find(await fetchKeys(uri)); } catch (err) {
    // Apple unreachable: a key it published within the day still verifies, for every caller of the failed fetch
    const stale = e && now - e.at < 24 * JWKS_TTL_MS ? find(e.keys) : undefined;
    if (stale) return stale;
    throw err;
  }
}

const sha256hex = async (s: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).toString('hex');

/**
 * Verifies a Sign in with Apple identity token (what `signInWithApple` returns as `identityToken`) and returns its
 * claims: RS256 signature against Apple's published keys, issuer, audience, expiry, nonce. Throws when any check fails.
 * For libraries without an id-token sign-in (Auth.js: a Credentials provider's `authorize`); Supabase
 * (`signInWithIdToken`) and Better Auth (`signIn.social({ idToken })`) check the token themselves.
 */
export async function verifyAppleIdentityToken(token: string, options: AppleTokenOptions): Promise<AppleIdentityClaims> {
  const issuer = options.issuer ?? 'https://appleid.apple.com';
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) throw new Error('Sign in with Apple: not a JWT');
  const json = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
  const header = json(parts[0]) as { alg?: string; kid?: string };
  if (header.alg !== 'RS256' || !header.kid) throw new Error(`Sign in with Apple: unexpected token algorithm ${header.alg}`);
  const jwk = await appleKey(options.jwksUri ?? `${issuer}/auth/keys`, header.kid);
  if (!jwk) throw new Error('Sign in with Apple: the token\'s key is not among the issuer\'s keys');
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error('Sign in with Apple: bad signature');
  const c = json(parts[1]) as AppleIdentityClaims;
  const now = Date.now() / 1000, leeway = options.leeway ?? 60;
  const audiences = ([] as string[]).concat(options.audience);
  if (c.iss !== issuer) throw new Error(`Sign in with Apple: issuer ${c.iss}`);
  if (!audiences.includes(c.aud)) throw new Error(`Sign in with Apple: audience ${c.aud} is not one of ${audiences.join(', ')}`);
  if (typeof c.exp !== 'number' || c.exp + leeway < now) throw new Error('Sign in with Apple: the token expired');
  if (typeof c.iat === 'number' && c.iat - leeway > now) throw new Error('Sign in with Apple: the token is from the future');
  if (typeof c.sub !== 'string' || !c.sub) throw new Error('Sign in with Apple: no subject');
  if (c.nonce !== undefined || options.nonce !== undefined) {
    if (options.nonce === undefined) throw new Error('Sign in with Apple: the token carries a nonce: pass the one the app used');
    if (c.nonce !== options.nonce && c.nonce !== await sha256hex(options.nonce)) throw new Error('Sign in with Apple: the nonce does not match');
  }
  return c;
}

// ---- the nonce: server-issued, bound to the session, used once -----------------------------------------------------

/** Where challenges wait to be used: `take` returns the value and removes it in one step (Redis `GETDEL`, SQL
 *  `DELETE … RETURNING`), so two submissions can never both get it. */
export interface ChallengeStore {
  set(id: string, value: string, ttlSeconds: number): unknown;
  take(id: string): string | null | undefined | Promise<string | null | undefined>;
}

/** The part of Next's `cookies()` (next/headers) the challenge uses. */
export interface ChallengeCookies {
  get(name: string): { value: string } | undefined;
  set?(name: string, value: string, options: { httpOnly: boolean; sameSite: 'lax'; secure: boolean; path: string; maxAge: number }): unknown;
  delete?(name: string): unknown;
}

/** A store in this server process's memory (one `next start`; serverless and several instances need a shared one). */
export function memoryChallengeStore(max = 50_000): ChallengeStore {
  const m = new Map<string, { value: string; until: number }>();
  return {
    set(id, value, ttl) {
      const now = Date.now();
      for (const [k, e] of m) { if (e.until <= now || m.size >= max) m.delete(k); else break; } // oldest first
      m.set(id, { value, until: now + ttl * 1000 });
    },
    take(id) {
      const e = m.get(id);
      m.delete(id);
      return e && e.until > Date.now() ? e.value : null;
    },
  };
}

export interface AppleChallengeOptions {
  /** default memoryChallengeStore(): one server process */
  store?: ChallengeStore;
  /** seconds a challenge lives (default 600: Apple's token lifetime) */
  ttl?: number;
  /** the HttpOnly cookie holding the challenge's id (default `nn-apple-challenge`) */
  cookie?: string;
  /** the cookie's Secure flag (default: in production) */
  secure?: boolean;
}

const cookieOf = (from: Request | ChallengeCookies, name: string) => {
  if (typeof (from as Request).headers?.get === 'function') {
    for (const part of ((from as Request).headers.get('cookie') ?? '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return decode(part.slice(i + 1).trim());
    }
    return undefined;
  }
  return (from as ChallengeCookies).get(name)?.value;
};

/**
 * Sign in with Apple's nonce as a server-issued challenge: `issue` (a Server Action) makes a random nonce, keeps it in
 * `store` under a random id set as this session's HttpOnly cookie, and returns its SHA-256 for `signInWithApple`;
 * `verify` takes the session's challenge out of the store (once: a second submission, or one from another session,
 * finds none) and checks the identity token against it with verifyAppleIdentityToken.
 * ```ts
 * export const apple = appleChallenges();                               // lib/apple.ts
 * export const appleNonce = async () => apple.issue(await cookies());  // a Server Action
 * authorize: (c, request) => apple.verify(String(c.identityToken), request, { audience: [...] }) // Auth.js Credentials
 * ```
 */
export function appleChallenges(options: AppleChallengeOptions = {}) {
  const ttl = options.ttl ?? 600;
  const name = options.cookie ?? 'nn-apple-challenge';
  // the default store is one per process and cookie name: Next can load this module once for a Server Action's bundle
  // and again for a Route Handler's, and a challenge issued in one must be found in the other
  const shared = ((globalThis as { [k: symbol]: Map<string, ChallengeStore> })[Symbol.for('next-native.appleChallenges')] ??= new Map());
  const store = options.store ?? shared.get(name) ?? shared.set(name, memoryChallengeStore()).get(name)!;
  const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
  return {
    /** A new challenge for this session (its cookie set on `cookies`); resolves the nonce to pass to signInWithApple. */
    async issue(cookies: ChallengeCookies): Promise<string> {
      if (typeof cookies?.set !== 'function') throw new TypeError('appleChallenges().issue(cookies): pass cookies() from next/headers, in a Server Action or Route Handler');
      const id = random(), raw = random();
      await store.set(id, raw, ttl);
      cookies.set(name, id, { httpOnly: true, sameSite: 'lax', secure: options.secure ?? process.env.NODE_ENV === 'production', path: '/', maxAge: ttl });
      return sha256hex(raw);
    },
    /** This session's unused challenge, taken (once): the raw nonce, for a library that checks the token itself
     *  (Supabase `signInWithIdToken`, Better Auth's id-token sign-in) on the server; throws when there is none. */
    async take(from: Request | ChallengeCookies): Promise<string> {
      const id = cookieOf(from, name);
      if (!id) throw new Error('Sign in with Apple: no challenge in this session (issue one before signInWithApple)');
      const raw = await store.take(id);
      try { (from as ChallengeCookies).delete?.(name); } catch {} // (read-only cookies: the store already forgot it)
      if (!raw) throw new Error('Sign in with Apple: this session\'s challenge is used or expired');
      return raw;
    },
    /** The token's claims when it carries this session's unused challenge (used up now, whatever the outcome); throws otherwise. */
    async verify(identityToken: string, from: Request | ChallengeCookies, tokenOptions: Omit<AppleTokenOptions, 'nonce'>): Promise<AppleIdentityClaims> {
      return verifyAppleIdentityToken(identityToken, { ...tokenOptions, nonce: await this.take(from) });
    },
  };
}

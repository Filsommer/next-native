// Sign in with Apple from client code (docs/guides/sign-in-with-apple.md): the
// shared types and the mapping of Apple's web answer to the native credential's shape (Expo's field names, so an app
// ported from expo-apple-authentication keeps its code). apple.native.ts (the app) and apple.web.ts (browsers, web
// islands) implement it.

export type AppleScope = 'name' | 'email';

export interface SignInWithAppleOptions {
  /** what to ask for; Apple returns name and email on the first authorization only (the email stays in the token) */
  scopes?: AppleScope[];
  /** passed to Apple as given; the identity token's `nonce` claim. Send its SHA-256 to Apple and the raw value to the
   *  server (Supabase, Better Auth and verifyAppleIdentityToken accept either form) */
  nonce?: string;
  /** returned unchanged in the credential */
  state?: string;
  /** Apple's web flow, where there is no native sheet (Android, a browser): the Services ID and a `redirect_uri`
   *  registered with it (https, on the app's server: a route wrapped in withNativeSignIn). Not used on iOS. */
  web?: { clientId: string; redirectURI: string; /** tests only: another authorize endpoint */ authorizationEndpoint?: string };
}

export interface AppleFullName {
  givenName: string | null; familyName: string | null; middleName: string | null;
  namePrefix: string | null; nameSuffix: string | null; nickname: string | null;
}

/** expo-apple-authentication's AppleAuthenticationCredential. */
export interface AppleCredential {
  /** Apple's stable id for this user and team (the token's `sub`) */
  user: string;
  state: string | null;
  fullName: AppleFullName | null;
  email: string | null;
  /** 0 unsupported, 1 unknown, 2 likely real */
  realUserStatus: 0 | 1 | 2;
  /** a JWT: `aud` is the bundle id (iOS sheet) or the Services ID (web flow) */
  identityToken: string | null;
  authorizationCode: string | null;
}

export type AppleCredentialState = 'authorized' | 'revoked' | 'notFound' | 'transferred' | 'unknown';

/** Rejections carry `code`: ERR_REQUEST_CANCELED, ERR_REQUEST_FAILED, ERR_INVALID_RESPONSE,
 *  ERR_REQUEST_NOT_HANDLED, ERR_REQUEST_NOT_INTERACTIVE, ERR_REQUEST_UNKNOWN (Expo's), ERR_NOT_CONFIGURED (iOS without
 *  signIn.apple; no `web` where it is needed), ERR_BUSY (a sign-in is already showing). */
export const appleError = (code: string, message: string) => Object.assign(new Error(`signInWithApple: ${message}`), { code });

export function checkOptions(o: SignInWithAppleOptions = {}): SignInWithAppleOptions {
  if (o.scopes && (!Array.isArray(o.scopes) || o.scopes.some((s) => s !== 'name' && s !== 'email'))) throw new TypeError('signInWithApple: scopes are "name" and / or "email"');
  for (const k of ['nonce', 'state'] as const) if (o[k] !== undefined && typeof o[k] !== 'string') throw new TypeError(`signInWithApple: ${k} must be a string`);
  if (o.web && (typeof o.web.clientId !== 'string' || !/^https:\/\//.test(o.web.redirectURI ?? '') && !o.web.authorizationEndpoint)) {
    throw new TypeError('signInWithApple: web needs the Services ID (clientId) and an https redirectURI registered with it');
  }
  return o;
}

/** The authorize URL of Apple's web flow (code + id_token, form_post when scopes are asked). */
export function authorizeURL(o: SignInWithAppleOptions, state?: string): string {
  const q = new URLSearchParams({ client_id: o.web!.clientId, redirect_uri: o.web!.redirectURI, response_type: 'code id_token' });
  if (state !== undefined) q.set('state', state);
  const scopes = o.scopes ?? [];
  q.set('response_mode', 'form_post'); // (Apple: required with scopes; with an id_token, fragment or form_post: one path)
  if (scopes.length) q.set('scope', scopes.join(' '));
  if (o.nonce !== undefined) q.set('nonce', o.nonce);
  return `${o.web!.authorizationEndpoint ?? 'https://appleid.apple.com/auth/authorize'}?${q.toString().replace(/\+/g, '%20')}`;
}

function claims(token: string | undefined): Record<string, unknown> {
  try {
    const p = token!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch { return {}; }
}

/** Apple's web answer (the form_post fields, or Apple JS's {authorization, user}) as the native credential. */
export function fromWebAnswer(f: { code?: string; id_token?: string; state?: string; user?: string | { email?: string; name?: { firstName?: string; lastName?: string } }; error?: string }): AppleCredential {
  if (f.error) {
    const cancelled = /cancel|popup_closed/.test(f.error);
    throw appleError(cancelled ? 'ERR_REQUEST_CANCELED' : 'ERR_REQUEST_FAILED', cancelled ? 'the user canceled the authorization attempt' : `Apple answered ${f.error}`);
  }
  if (!f.id_token && !f.code) throw appleError('ERR_INVALID_RESPONSE', 'Apple answered neither a code nor a token');
  const c = claims(f.id_token);
  let user: { email?: string; name?: { firstName?: string; lastName?: string } } = {};
  try { user = typeof f.user === 'string' ? JSON.parse(f.user) : f.user ?? {}; } catch {}
  const name = user.name && (user.name.firstName || user.name.lastName)
    ? { givenName: user.name.firstName ?? null, familyName: user.name.lastName ?? null, middleName: null, namePrefix: null, nameSuffix: null, nickname: null }
    : null;
  const status = Number(c.real_user_status);
  return {
    user: typeof c.sub === 'string' ? c.sub : '',
    state: f.state ?? null,
    fullName: name,
    email: user.email ?? (typeof c.email === 'string' ? c.email : null),
    realUserStatus: status === 0 || status === 2 ? status : 1,
    identityToken: f.id_token ?? null,
    authorizationCode: f.code ?? null,
  };
}

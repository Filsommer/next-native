// signInWithApple on the web: in a next-native web island the app's module (window.__nnModules, as apple.native.ts);
// in a browser Apple's JS (appleid.auth.js, its documented popup flow: usePopup, the answer by postMessage) with `web`.
import { appleError, authorizeURL, checkOptions, fromWebAnswer, type AppleCredential, type AppleCredentialState, type SignInWithAppleOptions } from './apple';

export * from './apple';
type Bridge = { call(module: string, method: string, ...args: unknown[]): Promise<unknown> };
const bridge = () => (typeof window === 'undefined' ? undefined : (window as unknown as { __nnModules?: Bridge }).__nnModules);
const SDK = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';
type AppleJS = { auth: { init(o: Record<string, unknown>): void; signIn(): Promise<{ authorization: { code?: string; id_token?: string; state?: string }; user?: { email?: string; name?: { firstName?: string; lastName?: string } } }> } };
let loading: Promise<AppleJS> | null = null;

function appleJS(): Promise<AppleJS> {
  const w = window as unknown as { AppleID?: AppleJS };
  if (w.AppleID) return Promise.resolve(w.AppleID);
  return loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SDK;
    s.onload = () => (w.AppleID ? resolve(w.AppleID) : reject(appleError('ERR_REQUEST_FAILED', 'Apple JS did not load')));
    s.onerror = () => { loading = null; reject(appleError('ERR_REQUEST_FAILED', 'Apple JS did not load')); };
    document.head.appendChild(s);
  });
}

export async function signInWithApple(options: SignInWithAppleOptions = {}): Promise<AppleCredential> {
  const o = checkOptions(options);
  const b = bridge();
  if (b) {
    const r = (await b.call('AppleSignIn', 'signIn', { ...o, url: o.web ? authorizeURL(o, o.state) : null })) as AppleCredential | { web: Record<string, string> };
    return 'web' in r ? fromWebAnswer(r.web) : r;
  }
  if (typeof window === 'undefined') throw appleError('ERR_NOT_CONFIGURED', 'call it in the browser or the app, not on the server');
  if (!o.web) throw appleError('ERR_NOT_CONFIGURED', 'a browser has no native sheet: pass web: { clientId: <Services ID>, redirectURI }');
  const AppleID = await appleJS();
  AppleID.auth.init({ clientId: o.web.clientId, redirectURI: o.web.redirectURI, scope: (o.scopes ?? []).join(' '), state: o.state, nonce: o.nonce, usePopup: true });
  let answer;
  try { answer = await AppleID.auth.signIn(); } catch (e) { return fromWebAnswer({ error: String((e as { error?: string })?.error ?? e) }); }
  return fromWebAnswer({ ...answer.authorization, state: answer.authorization.state ?? o.state, user: answer.user as never });
}

export async function getAppleCredentialState(user: string): Promise<AppleCredentialState> {
  const b = bridge();
  return b ? ((await b.call('AppleSignIn', 'credentialState', String(user))) as AppleCredentialState) : 'unknown';
}

export async function isAppleSignInAvailable(): Promise<boolean> {
  const b = bridge();
  return b ? ((await b.call('AppleSignIn', 'isAvailable')) as boolean) : false;
}

// Web implementation. In a next-native web island the page has `__nnModules` (src/runtime/webview/island.js): the
// calls go to the native SecureStore module, so web islands and native components share the Keychain / Keystore
// values. A browser has no OS-protected store: by default setItem rejects (code E_UNAVAILABLE), getItem resolves null
// and isSecure() false. An app that accepts plain text on disk, readable by every script on the origin (an XSS reads
// it), opts in with allowPlaintextWebStorage(): the origin's localStorage under a prefix (security-review-1201). On the
// web, keep sessions in httpOnly cookies.
type Bridge = { call(module: string, method: string, ...args: unknown[]): Promise<unknown> };
const bridge = () => (typeof window === 'undefined' ? undefined : (window as unknown as { __nnModules?: Bridge }).__nnModules);
const PREFIX = 'next-native-secure-store:';
let plaintext = false;

/** Opts in to plain localStorage in a browser (isSecure() stays false); no effect in the app. */
export function allowPlaintextWebStorage(allow = true): void {
  plaintext = allow;
}

const text = (name: string, v: unknown) => {
  if (typeof v !== 'string') throw new TypeError(`secure-store: ${name} must be a string`);
  return v;
};
const storage = () => {
  if (typeof localStorage === 'undefined') throw new Error('secure-store: not available on the server; call it in the browser or the app');
  return localStorage;
};
const unavailable = () => Object.assign(new Error('secure-store: a browser has no protected storage (isSecure() is false), so nothing was stored. ' +
  'Keep sessions in HttpOnly cookies, or call allowPlaintextWebStorage() to keep values in plain localStorage (docs/guides/secure-store.md)'), { code: 'E_UNAVAILABLE' });

export async function getItem(key: string): Promise<string | null> {
  text('key', key);
  const b = bridge();
  if (b) return (await b.call('SecureStore', 'getItem', key)) as string | null;
  const s = storage();
  return plaintext ? s.getItem(PREFIX + key) : null;
}

export async function setItem(key: string, value: string): Promise<void> {
  text('key', key);
  text('value', value);
  const b = bridge();
  if (b) await b.call('SecureStore', 'setItem', key, value);
  else if (plaintext) storage().setItem(PREFIX + key, value);
  else {
    storage();
    throw unavailable();
  }
}

export async function removeItem(key: string): Promise<void> {
  text('key', key);
  const b = bridge();
  if (b) await b.call('SecureStore', 'removeItem', key);
  else storage().removeItem(PREFIX + key); // (also what an earlier version kept in plain text)
}

export const isSecure = async () => bridge() !== undefined;

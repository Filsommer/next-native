// Islands implementation: the `SecureStore` native module (ios/SecureStoreModule.swift, android/SecureStoreModule.kt)
// through the islands runtime's module bridge (src/runtime/modules.js).
const call = (method: string, ...args: unknown[]) =>
  (globalThis as unknown as { __nnModules: { call(m: string, f: string, ...a: unknown[]): Promise<unknown> } }).__nnModules.call('SecureStore', method, ...args);

const text = (name: string, v: unknown) => {
  if (typeof v !== 'string') throw new TypeError(`secure-store: ${name} must be a string`);
  return v;
};

export const getItem = async (key: string) => (await call('getItem', text('key', key))) as string | null;
export const setItem = async (key: string, value: string) => { await call('setItem', text('key', key), text('value', value)); };
export const removeItem = async (key: string) => { await call('removeItem', text('key', key)); };
export const isSecure = async () => true;
/** A browser's opt-in (index.web.ts): nothing to do in the app. */
export const allowPlaintextWebStorage = (_allow = true): void => {};

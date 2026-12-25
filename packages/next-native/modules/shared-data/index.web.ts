// Web implementation. In a next-native web island the page has `__nnModules` (src/runtime/webview/island.js): the calls
// go to the native SharedData module, so islands and native components share the values. In a browser there are no
// extension targets: the values live in the origin's localStorage under a prefix (so the same code runs) and
// reloadWidgets does nothing.
import type { JSONValue } from './types.ts';

type Bridge = { call(module: string, method: string, ...args: unknown[]): Promise<unknown> };
const bridge = () => (typeof window === 'undefined' ? undefined : (window as unknown as { __nnModules?: Bridge }).__nnModules);
const PREFIX = 'next-native-shared-data:';

const key = (k: unknown) => {
  if (typeof k !== 'string') throw new TypeError('shared-data: the key must be a string');
  return k;
};
const storage = () => {
  if (typeof localStorage === 'undefined') throw new Error('shared-data: not available on the server; call it in the browser or the app');
  return localStorage;
};

export async function get<T extends JSONValue = JSONValue>(k: string): Promise<T | null> {
  key(k);
  const b = bridge();
  const text = b ? ((await b.call('SharedData', 'get', k)) as string | null) : storage().getItem(PREFIX + k);
  return text == null ? null : (JSON.parse(text) as T);
}

export async function set(k: string, value: JSONValue): Promise<void> {
  key(k);
  if (value === null || value === undefined) return remove(k);
  const b = bridge();
  if (b) await b.call('SharedData', 'set', k, JSON.stringify(value));
  else storage().setItem(PREFIX + k, JSON.stringify(value));
}

export async function remove(k: string): Promise<void> {
  key(k);
  const b = bridge();
  if (b) await b.call('SharedData', 'remove', k);
  else storage().removeItem(PREFIX + k);
}

export async function reloadWidgets(kind?: string): Promise<void> {
  const b = bridge();
  if (b) await b.call('SharedData', 'reloadWidgets', ...(kind === undefined ? [] : [kind]));
}

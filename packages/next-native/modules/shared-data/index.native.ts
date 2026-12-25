// Islands implementation: the `SharedData` native module (ios/SharedDataModule.swift, android/SharedDataModule.kt; built
// into an app with native extension targets) through the islands runtime's module bridge (src/runtime/modules.js).
import type { JSONValue } from './types.ts';

const call = (method: string, ...args: unknown[]) =>
  (globalThis as unknown as { __nnModules: { call(m: string, f: string, ...a: unknown[]): Promise<unknown> } }).__nnModules.call('SharedData', method, ...args);

const key = (k: unknown) => {
  if (typeof k !== 'string') throw new TypeError('shared-data: the key must be a string');
  return k;
};

export async function get<T extends JSONValue = JSONValue>(k: string): Promise<T | null> {
  const text = (await call('get', key(k))) as string | null;
  return text == null ? null : (JSON.parse(text) as T);
}
export async function set(k: string, value: JSONValue): Promise<void> {
  if (value === null || value === undefined) await call('remove', key(k));
  else await call('set', key(k), JSON.stringify(value));
}
export const remove = async (k: string) => { await call('remove', key(k)); };
export const reloadWidgets = async (kind?: string) => { await call('reloadWidgets', ...(kind === undefined ? [] : [kind])); };

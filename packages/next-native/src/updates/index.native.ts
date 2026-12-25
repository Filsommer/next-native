// `@next-native/core/updates` in the islands bundle (docs/guides/updates.md; index.ts says what each export does). The native
// module `Updates` (iOS NNUpdatesModule, Android NNUpdatesModule) holds the state; `wait(version)` resolves when it
// changes (a long poll: one per JS context, not per component). What the app handles and defers is sent as one union
// (`configure`), so components come and go without counting on the native side; a switch in place starts a new JS
// context, whose components register again.
import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { UpdateCase, Updates, UpdatesControls, UseUpdatesOptions } from './types';
export type { UpdateCase, UpdateState, Updates, UpdatesControls, UseUpdatesOptions } from './types';

interface NativeModules {
  call(module: string, method: string, ...args: unknown[]): Promise<unknown>;
  callSync(module: string, method: string, ...args: unknown[]): unknown;
}
const modules = () => (globalThis as unknown as { __nnModules?: NativeModules }).__nnModules;

type NativeState = Updates & { version?: number };
let current: NativeState = { state: 'none', reason: null, deployment: '', current: '', storeUrl: null };
const listeners = new Set<(u: Updates) => void>();
let polling = false;
const reported = new Set<string>();
function bridgeFailure(method: string) {
  if (reported.has(method)) return;
  reported.add(method);
  console.warn('next-native: Updates.' + method + ' failed. Update state may be stale. Check the native shell version and update configuration.');
}

function read(): Updates {
  try {
    const s = modules()?.callSync('Updates', 'state') as NativeState | undefined;
    if (s && s.version !== current.version) current = s;
  } catch { bridgeFailure('state'); }
  return current;
}

async function poll() {
  if (polling) return;
  polling = true;
  read();
  while (listeners.size > 0) {
    try {
      const next = (await modules()?.call('Updates', 'wait', current.version ?? 0)) as NativeState | undefined;
      if (!next) break;
      current = next;
    } catch {
      bridgeFailure('wait');
      break;
    }
    for (const l of listeners) l(current);
  }
  polling = false;
}

export function getUpdates(): Updates {
  return read();
}

export function onUpdate(listener: (u: Updates) => void): () => void {
  listeners.add(listener);
  void poll();
  return () => { listeners.delete(listener); };
}

export function applyUpdate(): void {
  void modules()?.call('Updates', 'apply');
}

const handlers = new Map<symbol, UpdateCase[]>();
const deferrals = new Set<symbol>();

function configure() {
  const handle = [...new Set([...handlers.values()].flat())];
  try {
    modules()?.callSync('Updates', 'configure', { handle, deferred: deferrals.size > 0 });
  } catch { bridgeFailure('configure'); }
}

export function handleUpdates(cases: UpdateCase[]): () => void {
  const id = Symbol('handle');
  handlers.set(id, cases);
  configure();
  return () => { if (handlers.delete(id)) configure(); };
}

export function deferUpdates(): () => void {
  const id = Symbol('defer');
  deferrals.add(id);
  configure();
  return () => { if (deferrals.delete(id)) configure(); };
}

const snapshot = () => current;

export function useUpdates(options?: UseUpdatesOptions): Updates & UpdatesControls {
  const u = useSyncExternalStore(onUpdate, snapshot, snapshot);
  const key = (options?.handle ?? []).slice().sort().join(',');
  useLayoutEffect(() => (key ? handleUpdates(key.split(',') as UpdateCase[]) : undefined), [key]);
  return { ...u, apply: applyUpdate };
}

export function useDeferUpdates(active = true): void {
  useLayoutEffect(() => (active ? deferUpdates() : undefined), [active]);
}

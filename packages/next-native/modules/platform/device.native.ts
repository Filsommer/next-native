import { useSyncExternalStore } from 'react';
import type { Device } from './device.ts';
export type { Device, DeviceKind, DevicePosture } from './device.ts';

// Installed by the native window or web island runtime. Older binaries have no device hints.
interface DeviceStore {
  read(): Device | undefined;
  subscribe(listener: () => void): () => void;
}
const store = () => (globalThis as { __nnDevice?: DeviceStore }).__nnDevice;
const subscribe = (listener: () => void) => store()?.subscribe(listener) ?? (() => {});
let snapshot: Device = Object.freeze({ kind: 'unknown' });
function read(): Device {
  const next = store()?.read();
  if (next && (snapshot.kind !== next.kind || snapshot.model !== next.model || snapshot.posture !== next.posture)) {
    snapshot = Object.freeze({ ...next });
  }
  return snapshot;
}

export const device: Device = Object.freeze({
  get kind() { return read().kind; },
  get model() { return read().model; },
  get posture() { return read().posture; },
});

export function useDevice(): Device {
  return useSyncExternalStore(subscribe, read, read);
}

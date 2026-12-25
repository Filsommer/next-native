// `@next-native/core/platform` in the Android app's islands bundle (export condition `android`; index.ts says why).
import type { NativeRuntime, Platform } from './index.ts';

export const platform: Platform = 'android';
export const isNative: boolean = true;
export default platform;

// What the binary registered (`__nnHost.native`, SPEC §15): read when called, so a feature check is about this binary.
const host = () => (globalThis as { __nnHost?: { native?: { features?: string[]; runtime?: NativeRuntime } } }).__nnHost?.native;

/** Whether this app binary has the native module or capability `name` (index.ts). */
export function hasNative(name: string): boolean {
  return host()?.features?.includes(name.toLowerCase()) ?? false;
}

export const nativeRuntime: NativeRuntime | null = host()?.runtime ?? null;
/** The installed app's version and build number (index.ts). */
export const appVersion: string | null = nativeRuntime?.version ?? null;
export const appBuild: string | null = nativeRuntime ? String(nativeRuntime.build) : null;

export { callNative, callNativeSync } from "./native-calls.ts";
export * from "./device.native.ts";

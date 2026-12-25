// `@next-native/core/platform` ( item 3, level 4): where this code runs, as a BUILD-TIME constant. This
// file is the web's (Next's server and browser builds); the package's export conditions give the islands bundle the
// shell's file instead (`next-native` → ios.ts, `android` → android.ts), so each build keeps only its own branch of
// `if (platform === 'ios')` (the others fold away when it is minified).
//
// For logic that really differs per platform, in client components: in-app purchase in the app vs Stripe on the web
// (App Store rules), hiding a "get the app" banner, a push-permission flow, analytics tags. Not for styling: the
// `ios:` / `android:` / `native:` variants of @next-native/core/tailwind.css do that in CSS, and dev builds warn when a
// platform check only picks a className or a style.
export type Platform = 'web' | 'ios' | 'android';

export const platform: Platform = 'web';
/** true in the native app (iOS or Android), false on the web. */
export const isNative: boolean = false;
export default platform;

/**
 * The binary running this code (SPEC §15): its platform, native ABI and build number (CFBundleVersion / versionCode: a
 * number, or on iOS the text of a build number that is not one integer, `"1.2.3"`); null on the web.
 */
export interface NativeRuntime { platform: 'ios' | 'android'; abi: number; build: number | string; /** since juno-native-apis */ version?: string }

/**
 * Whether the app binary has a native feature: a native module (`camera`, the app's own) or a capability (`tabbar`,
 * `sheet`, `menu`, `toast`, `webview`, `glass` on iOS 26). Every installed binary runs the latest deployment's client
 * components, so a feature newer than some binaries is guarded with it, with the web version as the fallback:
 * `if (hasNative("camera")) { …@next-native/core/camera… } else { <input type="file" accept="image/*" capture> }`.
 * Always false on the web. A RUNTIME check (the build-time `platform` constant cannot know the binary).
 */
export function hasNative(_name: string): boolean {
  return false;
}

export const nativeRuntime: NativeRuntime | null = null;

/**
 * The installed app's version, `"1.4.2"` (CFBundleShortVersionString / versionName: next-native.config.json `version`),
 * and build number, `"42"` (CFBundleVersion / versionCode: `build`), as expo-application's `nativeApplicationVersion` /
 * `nativeBuildVersion`. Read from the binary when the islands bundle starts: an update over the air keeps the
 * binary's. null on the web (and `appVersion` on a binary older than the API).
 */
export const appVersion: string | null = null;
export const appBuild: string | null = null;

/**
 * Calls `method` of the app's native module `module` (SPEC §4.9: a Swift `NNModule` under `native/ios/`, a Kotlin
 * `NNModule` under `native/android/`, or a framework module). Arguments and the result are JSON values; the native side
 * runs on the main thread and settles once. A failure rejects with an Error whose `code` is the module's
 * (`E_NO_MODULE` when the binary has no such module, `E_NO_METHOD`…) and whose message is `"<module>.<method>: …"`.
 * On the web it rejects with `E_NO_NATIVE`: guard with `hasNative(module)` and keep a web fallback.
 */
export function callNative<T = unknown>(module: string, method: string, ..._args: unknown[]): Promise<T> {
  return Promise.reject(noNative(module, method));
}

/**
 * The synchronous form (the module's `callSync`, on the JS thread): returns the value or throws the same Error as
 * `callNative` rejects with. For quick, thread-safe reads only; call it from a component or an effect, not while the
 * module is evaluated (iOS: `E_THREAD`). Throws `E_NO_NATIVE` on the web.
 */
export function callNativeSync<T = unknown>(module: string, method: string, ..._args: unknown[]): T {
  throw noNative(module, method);
}

function noNative(module: string, method: string): Error {
  return Object.assign(new Error(`${module}.${method}: no native code on the web`), { code: 'E_NO_NATIVE' });
}

import type { Device } from './device.ts';
export type { Device, DeviceKind, DevicePosture } from './device.ts';

/** Current device. Browsers always report web. Use width queries for layout. */
export const device: Device = Object.freeze({ kind: 'web' });
/** A snapshot that updates with hinge changes in the app. */
export function useDevice(): Device { return device; }

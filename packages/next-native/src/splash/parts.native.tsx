// `@next-native/core/splash` in the islands bundle (package condition "next-native"). A Splash.Root the root layout (a server
// component) renders is native's (NNSplash); one a client component renders draws nothing. done() ends a
// `<Splash.Root until="done">` through the native module `Splash`.
import type { SplashRootProps } from './types';

interface NativeModules { call(module: string, method: string, ...args: unknown[]): Promise<unknown> }

export function Root(_: SplashRootProps) {
  return null;
}

export function done(): void {
  void (globalThis as unknown as { __nnModules: NativeModules }).__nnModules.call('Splash', 'done');
}

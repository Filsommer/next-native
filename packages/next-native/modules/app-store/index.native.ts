// Islands implementation: the `AppStore` native module (ios/AppStoreModule.swift, android/AppStoreModule.kt) through
// the islands runtime's module bridge (src/runtime/modules.js). Each export names its own method, so a release whose
// code never calls requestReview has no "requestReview" left (compiler/native-use.ts `review`: no Play library).
const call = (method: string) =>
  (globalThis as unknown as { __nnModules: { call(m: string, f: string, ...a: unknown[]): Promise<unknown> } }).__nnModules.call('AppStore', method);

export const requestReview = async () => (await call('requestReview')) === true;
export const storeUrl = async () => ((await call('storeUrl')) as string | null) ?? null;
export const openSettings = async () => { await call('openSettings'); };

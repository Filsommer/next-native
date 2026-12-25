// callNative / callNativeSync in the app's islands bundle (ios.ts and android.ts re-export them; index.ts says what they
// do): the runtime's module bridge (src/runtime/modules.js), `__nnModules`.
const bridge = () => (globalThis as unknown as { __nnModules: {
  call(module: string, method: string, ...args: unknown[]): Promise<unknown>;
  callSync(module: string, method: string, ...args: unknown[]): unknown;
} }).__nnModules;

export function callNative<T = unknown>(module: string, method: string, ...args: unknown[]): Promise<T> {
  return bridge().call(module, method, ...args) as Promise<T>;
}

export function callNativeSync<T = unknown>(module: string, method: string, ...args: unknown[]): T {
  return bridge().callSync(module, method, ...args) as T;
}

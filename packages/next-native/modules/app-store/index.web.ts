// Web implementation. In a next-native web island the page has `__nnModules` (src/runtime/webview/island.js): the calls
// go to the native AppStore module. A browser has no store prompt nor system settings: requestReview resolves false,
// storeUrl null, openSettings rejects E_UNAVAILABLE. (The module's name is a literal in each call: the web island
// page may call only the modules its code names, compiler/web-islands.ts webNativeModules.)
type Bridge = { call(module: string, method: string, ...args: unknown[]): Promise<unknown> };
const bridge = () => (typeof window === 'undefined' ? undefined : (window as unknown as { __nnModules?: Bridge }).__nnModules);

export async function requestReview(): Promise<boolean> {
  const b = bridge();
  return b ? (await b.call('AppStore', 'requestReview')) === true : false;
}

export async function storeUrl(): Promise<string | null> {
  const b = bridge();
  return b ? ((await b.call('AppStore', 'storeUrl')) as string | null) ?? null : null;
}

export async function openSettings(): Promise<void> {
  const b = bridge();
  if (b) await b.call('AppStore', 'openSettings');
  else throw Object.assign(new Error('app-store: a browser cannot open the system settings (openSettings works in the app)'), { code: 'E_UNAVAILABLE' });
}

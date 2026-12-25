// onSystemSignInEnd (SPEC §14 "OAuth sign-in", juno-native-apis): how a sign-in that opened in the system's browser
// session ended, for an app that shows it ("Sign in was cancelled") or ends a loading state. The page that called
// location.assign(authorizeUrl) is still the page shown afterwards: it also gets the web's signals of a page left and
// given back (visibilitychange hidden + pagehide while the system's sheet or tab is up; visibilitychange visible +
// pageshow with `persisted` when it closes), which is enough for most apps; this adds the reason, after `pageshow`.
// A success then navigates to the callback (the sign-in lands as before). On the web the page leaves for the provider:
// it never fires there (nor for flows in the in-app sheet).

/** `success`: the provider answered and the app now loads the callback; `cancel`: the user closed the sheet or tab (or
 *  declined iOS's "… Wants to Use … to Sign In" alert); `error`: the session failed (`message` says how). */
export interface SystemSignInResult {
  type: 'success' | 'cancel' | 'error';
  message?: string;
}

/** The window event the runtimes fire (iOS NNSystemSignIn.endEvent, Android NNSystemSignIn.END_EVENT). */
export const SYSTEM_SIGN_IN_EVENT = 'nn-system-sign-in';

/**
 * Calls `listener` each time a system-browser sign-in ends; returns the function that stops listening.
 * ```ts
 * const stop = onSystemSignInEnd((r) => { stop(); if (r.type !== 'success') setPending(false); });
 * location.assign(authorizeUrl);
 * ```
 */
export function onSystemSignInEnd(listener: (result: SystemSignInResult) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: Event) => listener((e as CustomEvent<SystemSignInResult>).detail);
  window.addEventListener(SYSTEM_SIGN_IN_EVENT, handler);
  return () => window.removeEventListener(SYSTEM_SIGN_IN_EVENT, handler);
}

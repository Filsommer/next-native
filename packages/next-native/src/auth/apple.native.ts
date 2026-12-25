// signInWithApple in the app (the "next-native" condition): the AppleSignIn native module
// (modules/apple-sign-in/ios: the native sheet; android: Apple's web flow in the system browser, its sealed answer
// opened with the flow's key and mapped here).
import { authorizeURL, checkOptions, fromWebAnswer, type AppleCredential, type AppleCredentialState, type SignInWithAppleOptions } from './apple';

export * from './apple';
const call = (method: string, ...args: unknown[]) =>
  (globalThis as unknown as { __nnModules: { call(m: string, f: string, ...a: unknown[]): Promise<unknown> } }).__nnModules.call('AppleSignIn', method, ...args);

/** Signs in with Apple: the native sheet on iOS, Apple's web flow elsewhere (`web` needed there). */
export async function signInWithApple(options: SignInWithAppleOptions = {}): Promise<AppleCredential> {
  const o = checkOptions(options);
  // (Android: Apple's web flow; the URL made here, one copy of its rules)
  const r = (await call('signIn', { ...o, url: o.web ? authorizeURL(o, o.state) : null })) as AppleCredential | { web: Record<string, string> };
  return 'web' in r ? fromWebAnswer(r.web) : r;
}
/** iOS: Apple's state of the user's credential for this app; 'unknown' elsewhere. */
export const getAppleCredentialState = async (user: string) => (await call('credentialState', String(user))) as AppleCredentialState;
/** Whether the native sheet can show (iOS with signIn.apple); elsewhere signInWithApple runs Apple's web flow. */
export const isAppleSignInAvailable = async () => (await call('isAvailable')) as boolean;

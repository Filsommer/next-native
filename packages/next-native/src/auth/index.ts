// `@next-native/core/auth` (SPEC §14 "OAuth sign-in"): the server helper (server.ts: withNativeSignIn,
// verifyAppleIdentityToken) and Sign in with Apple's client calls, here the web's (apple.web.ts: browsers and web
// islands); the app's islands get index.native.ts (the "next-native" condition).
export * from './server';
export * from './apple.web';
export * from './system-sign-in';

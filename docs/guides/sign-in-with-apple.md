# Apple sign-in checks

[Read the guide](../pages/sign-in.md).

Test Apple’s web callback with a POST. For native sign-in, test nonce verification and cancellation separately. Test a returning account without a name. See [the auth APIs](../../packages/next-native/skill/next-native/references/device-and-native-code.md).

Keep both GET and POST handlers wrapped with `withNativeSignIn` for `response_mode=form_post`. Set `NEXT_NATIVE_SECRET` on the server if the auth library’s secret is unavailable. Use the Services ID for web sign-in. Check cross-site cookie settings for the POST if Auth.js reports `InvalidCheck`. Better Auth needs `https://appleid.apple.com` in `trustedOrigins`.

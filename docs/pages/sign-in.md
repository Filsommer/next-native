# Authentication

Keep the authentication your website already uses. Email and password forms work unchanged, while signing in with Google, Apple or Facebook needs one extra step because those providers block sign-in inside an app’s screen.

In the app, their login page opens in the phone’s system browser. Once sign-in finishes, your callback route must hand the session back to the app, and `withNativeSignIn` does that while leaving website requests untouched.

## Auth.js

If `auth.ts` exports `handlers`, wrap them in `app/api/auth/[...nextauth]/route.ts`:

```ts
import { handlers } from "../../../../auth"
import { withNativeSignIn } from "@next-native/core/auth"

export const { GET, POST } = withNativeSignIn(handlers)
```

Wrap other libraries’ callback routes the same way. Your settings at Google or Apple, including the callback URL, stay unchanged.

Then check your setup:

```sh
npx next-native doctor
```

## Check the round trip

Sign in, close the app and reopen it to verify you stay signed in. Cancel halfway once too, so you know your page recovers.

Because the app and browser keep separate cookies, signing in on your website doesn’t sign you in to the app.

If another provider refuses to open in the app, add its domain to `signIn.systemBrowser` in [Configuration](config.md).

## Firebase

Password sign-in works directly, while Google’s popup and redirect don’t work in native screens. Use the flow above and hand the token to Firebase:

1. Sign in with Google through your server (for example with Auth.js) and keep the ID token from `account.id_token`.
2. On the return page, fetch that token with a POST request. Never put it in the URL.
3. Sign in to Firebase:

```ts
import { getAuth, GoogleAuthProvider, signInWithCredential } from "firebase/auth/web-extension"

const auth = getAuth(app)
await signInWithCredential(auth, GoogleAuthProvider.credential(idToken))
```

`web-extension` skips popup code and works on your website too. Run it on every return because the app can reuse the page.

We tested this against Firebase’s emulator with a local provider, so verify with your own Google project before shipping.

## Clerk

Clerk can handle callbacks on its own domain, so your route never runs and `withNativeSignIn` can’t return the session. We haven’t tested a live Clerk account, so check the [round trip](sign-in.md#check-the-round-trip) before relying on it.

## Use a passkey

Passkeys let people sign in with Face ID or a fingerprint. `navigator.credentials` works in the app on iOS 17 and Android 14 or later, with your existing server code.

1. Add your domain to `passkeys.domains` in [Configuration](config.md) and rebuild.
2. Serve `apple-app-site-association` (`webcredentials`) for Apple and `assetlinks.json` (`get_login_creds`) for Android.
3. Accept both your website’s origin and the Android app’s origin on your server.

Passkeys need a real domain, so they don’t work on localhost. Include a sign-in button because the keyboard doesn’t suggest passkeys yet.

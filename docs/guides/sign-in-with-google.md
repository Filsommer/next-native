# Google callback checks

[Read the guide](../pages/sign-in.md).

In Google Auth Platform choose **Clients → Create client → Application type: Web application**. Save the client secret at once in the server’s secret store. Use `http` only for `localhost`. Google refuses a raw IP on the local network. For a physical phone use an https deployment or a tunnel. For Supabase, check whether a redirect rule ending in `/**` allows the callback with `nn-sign-in=1`. Restrict it to your domain.

Register the exact HTTPS callback path, typically `/api/auth/callback/google`. With Supabase register its `/auth/v1/callback` at Google and wrap the app route that calls `exchangeCodeForSession` with `withNativeSignIn`. Keep the wrapper for scheme fallback on browsers without Auth Tab and iOS before 17.4.

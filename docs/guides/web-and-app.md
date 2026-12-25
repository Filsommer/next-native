# Web and app routing

[Read the guide](../pages/navigation.md#your-layouts-shape-the-app).

## Choose the first screen

Test a direct link as well as an icon launch. When the server varies output by `X-Next-Native`, keep the browser and app responses separate in any shared cache. Never authorize a request based on this header.

In Server Components call `isNativeRequest(await headers())` from `@next-native/core/platform/server`. The client module’s `isNative` has the web value during server rendering. For shared caches vary by `X-Next-Native` or keep the response private. Use `initialRoute` for an app-specific entry page and enforce sign-in on deep links too.

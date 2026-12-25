# Update regression checks

[Read the guide](../pages/updates.md).

## 1. After a deploy

Compare a cold launch, a background return and navigation while typing. Check that the previous version can still submit a form. For prompt ownership and required updates see [update controls](../../packages/next-native/skill/next-native/references/updates.md).

With a server, the default first launch waits up to 1,500 ms before falling back to embedded content. Set `updates.firstLaunch` to `"embedded"` to skip that wait or `"require-latest"` to require connectivity. The default `updates.resumeMinutes` is 30. Configure `updates.ios.appStoreId` and `updates.android.lookupUrl` before raising `updates.minimumBuild`. If you disable the built-in prompt, provide your own update UI.

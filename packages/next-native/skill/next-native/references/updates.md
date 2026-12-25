# Updates

In `next.config.mjs`, use the named import. The default import is a CommonJS object and cannot be called.

```js
import { withNextNative } from "@next-native/core/next"

export default withNextNative({}, { platforms: ["ios", "android"] })
```

Replace `{}` with your existing Next config. Omit the second argument (`NextNativeOptions`) to
publish both platforms by default. Deploy the build to the app's `serverUrl`.
See [store review and settings](device-and-native-code.md) for `requestReview()`, `storeUrl()` and `openSettings()`.
JS, styles, pages and routes can update over the air. New native code, permissions, icons and
incompatible runtime changes require a store build. See [releases](releases.md) for action IDs,
hosting and what a binary embeds.

## Signing and rollback

Use `ota keygen` to add a trusted key before building. Keep the private key on the build host.
After `next build`, `npx next-native ota verify` checks the local manifests against the configured keys.
`ota sign` signs an existing build. Both accept `[ios] [android]` (default both), `--dist-dir <dir>`
for the Next output and `--key <deployment>` for the deployment ID, separate from the signing secret.

Both platforms refuse a deployment with an older signed sequence, even the one embedded in the binary.
To restore a previous build, redeploy it as a new build or run `npx next-native ota sign --rollback`
in the old build directory, verify it, then serve the updated files and purge cached manifests.
Ordinary signing preserves the sequence. A later switch back to another older signature also needs
a fresh sequence. Save drafts before switching.

`withNextNative` runs `publish` during the build. By hand, `publish [ios] [android]` writes local OTA
files for the last build. With an explicit `--key <deployment>`, use `--pinnable` only if the host
routes requests by deployment ID. The build integration uses `--record-env` to record inlined public
values. With `--dist-dir <dir>`, run the separate `--prerenders` step for that directory and key after
prerendering. Without `--dist-dir`, manual publishing runs both steps.

## Choose who draws the prompt

By default the app shows a “New version” pill with an Update button for optional updates and a blocking card for required updates and store upgrades. To replace just the optional banner, mount this in a shared layout.

```tsx
"use client"
import { useUpdates, useDeferUpdates } from "@next-native/core/updates"

export function UpdateNotice({ editing }: { editing: boolean }) {
  const { state, apply } = useUpdates({ handle: ["ready"] })
  useDeferUpdates(editing)
  if (editing || state !== "ready") return null
  return <button onClick={apply}>Reload to update</button>
}
```

`useUpdates(options?)` returns `Updates & UpdatesControls`. Omit `handle` to observe only.
`UseUpdatesOptions.handle` is an array of `UpdateCase` values (`ready`, `required`, `store`).
While mounted, each handler hides the built-in UI for its cases. The union wins across components.
Render every case you claim, including a blocking screen for a required update or store gate.

| `state` (UpdateState) | What to show | `apply()` |
|---|---|---|
| `none` | No newer deployment known | No action needed |
| `downloading` | Optional progress | Wait |
| `ready` | Optional reload. The built-in banner can stay hidden until the server answers with the new build. | Switch now |
| `required` | Block until updated. `reason` is `"required"` for a mandatory deploy or `"gone"` when the old server is unavailable and the user has input. | Switch now |
| `store` | Request a newer binary | Open the store page |

Switching rebuilds the screen. Save drafts before offering it. `current` is the running deployment ID,
`deployment` the newer ID (empty when absent). `reason` is otherwise null. `storeUrl` is the store
page or null. On the web both IDs are empty, state stays `none`, and applying reloads the document.

`useDeferUpdates(active = true)` suppresses the built-in optional banner and automatic switching
while any deferral is active. Hide your own card too. Cold launch, required and store updates still apply.
Outside React use `getUpdates()` for a snapshot and `onUpdate(listener)` for subsequent snapshots.
`applyUpdate()` is the same command as `apply()`. Each of `onUpdate`, `handleUpdates(cases)` and
`deferUpdates()` returns its own cleanup function. Call it when finished, including on failure.

## Configure next-native.config.json

| Under `updates` | Meaning |
|---|---|
| `publicKeys` | Trusted Ed25519 public keys, each 32 bytes encoded as base64. Supply one string or an array (default empty). Include both keys during rotation. Malformed keys warn and are dropped. Generate with `npx next-native ota keygen`. Keep the private `NN_OTA_SIGNING_KEY` on the build host. |
| `firstLaunch` | First launch of a binary with a server. `"fallback"` (default) waits for the latest, then shows the embedded build on timeout and defers late adoption. `"embedded"` skips the wait. `"require-latest"` keeps waiting for work in progress and offers retry if offline. |
| `firstLaunchTimeout` | Nonnegative milliseconds for the check and download together, default 1500. Zero skips the hold. These two startup fields come from the binary. |
| `resumeMinutes` | Check after more than this many minutes in the background (30). Also check on cold launch. No interval polling. |
| `prompt` | Default true. False hides the optional built-in banner globally. Checks continue. |
| `requiredBefore` | ISO date-time or Unix milliseconds. Require an update for deployments built earlier. Keep the cutoff in later deploys. For one deploy set `NEXT_NATIVE_UPDATE_REQUIRED=1` or `true` at build time. |
| `minimumBuild.ios`, `minimumBuild.android` | Per-platform minimum build, number or string. Compare with CFBundleVersion or versionCode. Omitted by default. |
| `graceWeeks` | Default 8. Count from the device's first observation of a newer store version. |
| `ios.appStoreId` | App Store ID string for the update link. Otherwise use the lookup result. |
| `android.lookupUrl` | Your HTTPS endpoint returning e.g. `{"versionCode":58,"minSdk":29}`. The parser also accepts the first item in `results`, `version` for `versionCode` and `minimumOsVersion` for `minSdk`. |

The gate needs an installable newer store version. A build below the minimum, an incompatible
deployment or expired grace can trigger it. On ordinary launches and long resumes a quick download
can switch within two seconds before interaction, with no draft or presentation. Otherwise expect
the next launch or a user choice. If the old deployment disappears, a server navigation can switch
immediately when safe. Keep deployment protection for clients still using the older server.

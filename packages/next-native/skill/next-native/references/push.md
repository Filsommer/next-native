# Push notifications

Install the version of `@next-native/push` matching `@next-native/core` in the app. Use its `/client` entry in client components and
`/server` only on a Node backend. Keep provider credentials on that server.

## Setup

Install in `dependencies` and rebuild. On iOS the build adds a Swift module and the `aps-environment` entitlement.
Sign in to the team in Xcode for the Push capability on a device. Android adds a Kotlin module and pinned Firebase
Messaging dependencies. Without credentials, sends return `NoKeyForEnvironment` (APNs) or `NoServiceAccount` (FCM).

* `npx next-native push setup ios`: prints the portal steps (Keys → +, APNs, "Sandbox & Production", Team Scoped;
  no tool or API can create the key: never try, never ask for an Apple ID); `--key AuthKey_<KEY ID>.p8 --team <ID>`
  checks the file and prints `APNS_TEAM_ID` / `APNS_KEY_ID` / `APNS_KEY_FILE` for `.env.local` (`APNS_KEY` = the text
  on a host).
* Before Android setup, set `android.applicationId` in `next-native.config.json` to the exact Firebase package name.
  If omitted, the CLI uses `ios.bundleId`, which must then match Firebase. See the [config example](../../../../../docs/pages/push.md#set-up-android).
* `npx next-native push setup android --create <new-id>` | `--project <id>`: runs the developer's own `firebase` CLI
  (their `firebase login`; it stops when not logged in, creates a project only with `--create`; a Google Cloud project without Firebase gets `projects:addfirebase`, so after
  the first project's Firebase Terms error the re-run is `--project <id>`): project, the Android
  app of `android.applicationId`, `google-services.json` beside next-native.config.json + its build resources
  (`native/android/res/values/google-services.xml`; commit both). The service-account key for the server is printed as
  a console step (`FCM_SERVICE_ACCOUNT_FILE` / `FCM_SERVICE_ACCOUNT`). By hand: the console's google-services.json, then
  `npx next-native push android`. Without it `subscribe()` rejects `E_CONFIG`.

All CLI commands accept `--app <dir>`. Android setup also accepts `--name <app name>`.
`npx next-native push android --google-services <file>` regenerates Android resources.
`npx next-native push check` checks local configuration, including `APNS_TOPIC` when supplied.
`--probe sandbox`, `--probe production` and `--probe fcm` contact the provider with a fake token.
A probe cannot establish delivery. For isolated tests only, `--origin` overrides APNs,
`--fcm-origin` overrides FCM and `--token-uri` overrides its token endpoint.
Use test credentials with trusted test endpoints. See `docs/guides/push.md` for the setup walkthrough.

## Client

**Web islands.** In a `"use web"` island, `isSupported()` can be true because the bridge is present.
The installed module handles `Notification.requestPermission()`, subscriptions and badge calls.
`Notification.permission` and `pushManager.permissionState()` read the browser's permission.
`setForeground`, `onNotification`, `onNotificationClick` and `onSubscriptionChange`
are no-ops. `getLastNotification()` always returns `{ received: null, clicked: null }`.
Keep foreground settings, listeners and notification history in a native client component.

**Native client components**

1. Check `isSupported()` or `push.isSupported()` (named or default `push`). A browser has no
   subscription support here. Local `new Notification()`
   is unsupported. `Notification.permission` and `Notification.requestPermission({ provisional: true })`
   use `default`, `granted`, `denied`. Omit the argument for the regular prompt. Provisional is iOS only.
2. `pushManager.permissionState()` returns `prompt`, `granted` or `denied`. `getSubscription()` can
   return null. `subscribe()` asks if necessary and rejects with `NotAllowedError` on denial. After opt-in,
   register at each launch and POST the JSON subscription to your authenticated route.
   `NativePushSubscription` has `endpoint`, `expirationTime` (null), `platform` (ios/android),
   `environment` (sandbox/production), `token` and `topic`. `toJSON()` includes the first four.
   Send DELETE with the same JSON when removing a subscription. Also call its `unsubscribe()` to unregister.
3. Each of `push.onNotification(fn)`, `push.onNotificationClick(fn)` and
   `push.onSubscriptionChange(fn)` returns a cleanup function. Repost a changed subscription.
   `PushNotificationInfo` has `id`, `title`, `body`, `timestamp`, optional `subtitle`, `badge`,
   `navigate`, `data`. `PushClickInfo` adds `action` and `opened`. Cold taps replay. Native code
   follows `navigate` itself. Avoid pushing the same route twice.
4. `push.setForeground("hide")` keeps callbacks without a banner (`"show"` by default).
   `push.getLastNotification()` returns nullable `received` and `clicked`. `setAppBadge(count = 0)`
   and `clearAppBadge()` are standalone and on `push`. Android cannot set an app badge count this way.

## Server

Create one sender with `createPush(options)`. Expose `export const { POST, DELETE } = sender.routes()`
from `app/api/push/route.ts`. Both require JSON. Derive the user ID from the session in `identify`.
Never accept a recipient ID from the subscription body.

| PushOptions field | Value |
|---|---|
| `apns` | `teamId`, plus `keyId` and `key` (p8 text) or `keys` with `sandbox` and/or `production` pairs. Optional `topic` (bundle ID or array) and `origins` with per-environment overrides. |
| `fcm` | `serviceAccount` (JSON string or object), optional `projectId`, `applicationId` (one or array), `origin`, `tokenUri`. App IDs default from `withNextNative` for both providers. |
| `identify`, `allowedOrigins` | `identify(request)` returns a string ID or promise, null/undefined for unauthorized. Extra allowed origins are an array. |
| `store`, `maxSubscriptionsPerUser` | Defaults to `memoryStore()`, lost at restart. Keep up to 25 per user by default. |
| `retry`, `concurrency` | `{ retries: 2, baseMs: 1000, maxMs: 15000 }`, 8 concurrent by default. |
| `timeoutMs`, `pingIdleMs`, `now` | 10000 request timeout, 60000 APNs idle ping, `Date.now` clock function. |

`sender.send(target, notification)` accepts `{ userId }`, an endpoint string, `{ endpoint }`,
a stored subscription or an array of targets. For example,
`await sender.send({ userId }, { title: "Order ready", navigate: "/orders" })`.

* `PushNotification` requires a string `title` or `body`. Include optional JSON `data` and
  `navigate` (app path, server URL or app scheme). Payload limit 4096 bytes.
  Use `badge` (alias `app_badge`, nonnegative integer), `tag` (collapse, APNs ≤64 bytes),
  `ttl` (seconds, zero for immediate only), `urgency` (`very-low`, `low`, `normal`, `high`).
  APNs also reads `subtitle`, `silent` (omit sound), `sound`, `threadId`, `category` and `id`.
  FCM sends a positive count where supported.
* Each `SendResult` has `endpoint`, `ok`, `attempts` and optionally `userId`, `status`, `reason`,
  `invalid`, `retry`, `retryAfter`, `apnsId`, `messageId`, `error`. Inspect failures. Dead tokens
  are invalidated. `check()` reports provider configuration, `stats()` connection counts,
  `close()` closes sessions.
* Direct calls are `sender.subscribe(userId, { endpoint })` and `sender.unsubscribe(userId, { endpoint })`.
  A null user ID removes without an owner check. Keep that operation server-controlled.
  `sender.store` implements `PushStore` with async `upsert(sub)`, `list({ userId })`,
  `invalidate(kind, token, at, userId?)`, `remove(kind, token, userId?)`. Store `userId`, `platform`, `kind`
  (apns/fcm), `token`, `topic`, `environment`, `createdAt` and `lastSeenAt` dates. Advance `lastSeenAt` by at least 1 ms per token
  on upsert and keep whole milliseconds. Invalidate atomically only if `lastSeenAt <= at` and any supplied owner matches.
  `memoryStore()` exposes `rows`. With persistent disk and built-in `node:sqlite` (Node 22.13+, 23.4+ or 24+),
  use `sqliteStore('/var/lib/my-app/push.db')` with a path outside `.next` and `.next-native`.
  Ephemeral hosts require `{ allowEphemeral: true }` as a second argument to opt in to losing rows.
  Close the store with its own `close()`.
* Helpers are `parseEndpoint(endpoint)`, `formatEndpoint({ kind, token, topic, environment, project })`
  (kind and project optional on input), `apnsRequest(notification, topic)`, `fcmMessage(notification, token)`
  and `loadServiceAccount(value)`. The JS entry additionally exports `loadKey`, `providerToken`,
  `verifyProviderToken`, `serviceAccountJwt` and `verifyServiceAccountJwt` without TypeScript declarations.

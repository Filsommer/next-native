# @next-native/push

Add push notifications to a [Next Native](../next-native) app. The client requests permission,
subscribes the device and opens a route when the user taps a notification. Your Next.js server
stores subscriptions and sends directly through Apple Push Notification service (APNs) or
Firebase Cloud Messaging (FCM). Keep provider credentials on the server.

## Install

Install matching releases in your app’s production dependencies. Use Node 20.x from 20.19
or Node 22.12+. Only the optional `sqliteStore(path)` needs unflagged `node:sqlite` (22.13+
on Node 22, 23.4+ on Node 23, or 24+). On older supported versions, use your own database
or `memoryStore()` for testing.

```sh
npm install --save-exact @next-native/core @next-native/push
npx next-native init              # once in a new Next.js app
npx next-native-push setup ios
npx next-native-push setup android
```

Follow the [setup guide](../../docs/guides/push.md) for the platforms you target.
Use `@next-native/push/client` in Client Components and `@next-native/push/server` in
Node.js Route Handlers or Server Actions. A standalone sender needs only the push package.
Browser Web Push subscriptions are unsupported. In a regular browser, `isSupported()` returns false.

Rebuild the app (`next-native build ios|android` / `dev`): the package's `"next-native"` field brings its Swift module
and the Push entitlement on iOS; on Android its Kotlin module, a manifest fragment, its channel name and icon, and
firebase-messaging 26.0.2's closure (59 artifacts pinned by SHA-256 in `native/android/artifacts.json`, resolved once
by `scripts/resolve-android/resolve.mjs` with Gradle; apps never run Gradle). An app without the package gets nothing
of it (0 bytes).

## The client API

The names are the web's, so the same code is ready for the web later: `Notification.permission` /
`Notification.requestPermission()`, `pushManager.subscribe()` / `getSubscription()` / `permissionState()` (Safari's
Declarative Web Push exposes `window.pushManager` without a service worker, which is a native app's situation), and the
Badging API's `setAppBadge()` / `clearAppBadge()`.

```tsx
'use client';
import { Notification, pushManager, push, setAppBadge, clearAppBadge } from '@next-native/push/client';

Notification.permission;                       // 'default' | 'granted' | 'denied' (synchronous)
await Notification.requestPermission();        // the system prompt the first time; later the stored answer
const sub = await pushManager.subscribe();     // asks if needed, then the APNs / FCM token; NotAllowedError if denied
await fetch('/api/push', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub) }); // each launch (Apple's advice); JSON only
await pushManager.getSubscription();           // the current one or null

push.onNotification((n) => {});                // arrived while the app is open ({ title, body, navigate, data, … })
push.onNotificationClick((n) => {});           // tapped (the route already opened); a tap no listener got (a cold launch's) is replayed once
push.onSubscriptionChange((sub) => {});        // the token changed: POST again
push.setForeground('hide');                    // no banner while open (default 'show': banner, list, sound, badge)
await setAppBadge(3); await clearAppBadge();   // iOS; Android has no badge count (resolves false)
push.isSupported();                            // false in a browser
```

In a `"use web"` island, the bridge supports permission requests, subscriptions and badge calls.
`setForeground`, `onNotification`, `onNotificationClick` and `onSubscriptionChange` are no-ops even
when `isSupported()` is true. `getLastNotification()` returns `{ received: null, clicked: null }`.
Keep these calls in a native client component.

**A tap opens the payload's `navigate` URL** in the app by itself, no JS needed: a path (`/orders/42`), a URL of the
app's server (the page's origin at subscribe time) or of its scheme. At a cold launch that route is the first screen;
while running it opens as a deep link (in its tab). Another site's URL opens nothing by itself (whoever can send
the app a push would pick the page): the click event has it with `opened: false`, so an app that wants it opens it,
e.g. `push.onNotificationClick((n) => { if (!n.opened && n.navigate?.startsWith('https://docs.example.com/')) window.open(n.navigate); })`.
On Android a tap reaches the app only through the package's own, non-exported activity.

## The sender

```ts
// lib/push.ts
import { createPush, memoryStore } from '@next-native/push/server';
export const push = createPush({
  apns: { teamId: process.env.APNS_TEAM_ID!, keyId: process.env.APNS_KEY_ID!, key: process.env.APNS_KEY! },
  // or single-environment keys: apns: { teamId, keys: { sandbox: { keyId, key }, production: { keyId, key } } }
  fcm: { serviceAccount: process.env.FCM_SERVICE_ACCOUNT! },  // the Firebase service account key's JSON (Android)
  store: memoryStore(),                                      // demo only, replace with persistent storage
  identify: async (request) => (await auth())?.user?.id ?? null,   // who owns a posted subscription; null → 401
});

// app/api/push/route.ts
export const { POST, DELETE } = push.routes();   // JSON only (415); another site's requests 403 (Sec-Fetch-Site / Origin; allowedOrigins for yours); only your app's topic (withNextNative's ids, or apns.topic / fcm.applicationId)
// identify() runs before the body is read (16 KB at most, 413); a user keeps maxSubscriptionsPerUser (default 25: the ones seen longest ago go)

// anywhere on the server (a Server Action, a Route Handler, a cron route; Node runtime)
const results = await push.send({ userId }, { title: 'Order shipped', body: '#42 is on its way', navigate: '/orders/42', badge: 1 });
```

One APNs key should be created for **Sandbox & Production**: a Production-only key answers a simulator's (sandbox)
token `403 BadEnvironmentKeyInToken`. With one key per environment use `apns.keys`.

`send(target, notification)`: `target` is `{ userId }`, a subscription (its JSON or endpoint), a stored row, or a list.
The notification uses Declarative Web Push's names where it has one: `title`, `body`, `navigate`, `badge` / `app_badge`
(0 clears), `silent` (no sound); plus `subtitle`, `sound`, `tag` (replaces an earlier one: `apns-collapse-id`), `ttl`
(seconds; 0 = now or never), `urgency`, `threadId`, `category`, `data` (any JSON, given to the app). Over 4096 bytes
it fails before sending.

It resolves one result per subscription and never throws for a delivery: `{ ok, status, reason, invalid, retry,
apnsId | messageId, attempts }`.

| APNs answer | What send does |
|---|---|
| 200 | `ok: true` |
| 410 `Unregistered`, 400 `BadDeviceToken` | `invalid: true`, the token removed from the store (unless it registered again after 410's timestamp) |
| 403 `ExpiredProviderToken` | a new provider token at once, the send retried once |
| 403 `InvalidProviderToken` and other 4xx | failed, not retried (a configuration error: wrong key / team / topic) |
| 429, 5xx, timeouts, a dropped connection | retried with backoff (2 retries by default: `retry: { retries, baseMs }`), then `retry: true` for you to queue |

One HTTP/2 connection per environment is kept and reused; a connection idle for a minute answers a PING before reuse (a
paused serverless instance's socket may be dead); the provider token (an ES256 JWT signed with `node:crypto`) is
reused for 50 minutes (Apple: refresh between 20 and 60). Node only (Next 16's edge runtime is deprecated). On Cloudflare Workers (OpenNext) FCM sends work but APNs sends
cannot: workerd has no `http2.connect()`, so each iOS result is `reason: 'UnsupportedRuntime'` at once (send iOS
notifications from a Node server); `sqliteStore(path)` throws there (use your database).

| FCM answer | What send does |
|---|---|
| 200 | `ok: true`, `messageId` |
| 404 `UNREGISTERED`, 400 `INVALID_ARGUMENT` naming `message.token` | `invalid: true`, the token removed from the store |
| 401 | a new access token at once, the send retried once |
| 403 `SENDER_ID_MISMATCH`, other 400 / 403 | failed, not retried (the token is of another project, or a bad message / role) |
| 429 (`Retry-After` honoured up to `retry.maxMs`), 5xx, timeouts, a dropped connection | retried, then `retry: true` (`retryAfter` when FCM asked for longer) |
| Google's token endpoint: 400 / 401 (`invalid_grant`, `invalid_client`) | `InvalidServiceAccount` at once, for every device (a deleted or disabled key, the wrong file) |
| Google's token endpoint: 429, 5xx | retried like a send, then `TokenEndpointUnavailable`, `retry: true` |

FCM: one `POST …/v1/projects/<id>/messages:send` per device (no batch endpoint exists since 2024) over Node's
keep-alive `fetch`; the OAuth access token (from an RS256 JWT of the service account, `node:crypto`) is cached for its
hour minus 5 minutes and shared by concurrent sends. Android-only fields are ignored by APNs and the iOS-only ones
(`subtitle`, `threadId`, `category`, `sound`, `silent`) by FCM.

### The store

```ts
interface PushStore {
  upsert(sub: StoredSubscription): Promise<void>;          // unique on (kind, token); update lastSeenAt
  list(target: { userId: string }): Promise<StoredSubscription[]>;
  invalidate(kind: string, token: string, at: Date, userId?: string): Promise<void>;
  remove(kind: string, token: string, userId?: string): Promise<void>;
}
// StoredSubscription: { userId, platform: 'ios' | 'android', kind: 'apns' | 'fcm', token, topic (bundle / application id),
//   environment: 'sandbox' | 'production' (Android: 'production'), createdAt, lastSeenAt }
```

For a custom store, atomically delete only if `lastSeenAt <= at` and the owner matches any supplied `userId`.
Older adapters should accept the fourth argument so a delayed trim cannot delete a new owner's subscription.
On upsert, keep `lastSeenAt` in whole milliseconds and advance it by at least 1 ms from the previous row for
that token. Return the same value from `list`. Database timestamps with extra precision can prevent trimming
because a JavaScript `Date` loses fractional milliseconds.

Three stores, from trying it to production:

* `memoryStore()` keeps rows in the process (demos and tests; gone at a restart).
* `sqliteStore(path, { allowEphemeral })` keeps them in a SQLite file through Node's built-in
  `node:sqlite` (Node 22.13+ / 23.4+, no dependency; loaded only when called): table `push_subscriptions`, primary key
  (kind, token), WAL, opened at the first read or write; a relative path is from the server's working directory. For a
  server whose disk stays (`next start`, a VPS, a Docker volume). It throws at `createPush()` where the file would be
  lost without an error (Vercel, Netlify, AWS Lambda, Cloudflare Workers; `allowEphemeral: true` overrides; a path
  inside `.next`, which `next build` empties) and on an older Node. With `output: 'standalone'` (`server.js` runs in
  `.next/standalone/<app>`) give an absolute path outside `.next`: `sqliteStore(process.env.PUSH_DB ?? '/var/lib/my-app/push.db')`. Node 22 prints an `ExperimentalWarning`
  for `node:sqlite` once per process.
* Your database: the four methods above (a Drizzle example and a table of where each store works are in the guide §5).

## Setting up the keys: `next-native-push setup ios|android`

```sh
npx next-native-push setup ios                                     # the APNs key's steps in Apple's portal (no tool can make it)
npx next-native-push setup ios --key AuthKey_ABC123DEFG.p8 --team ABCDE12345   # checks the key, prints the APNS_* lines
npx next-native-push setup android --create my-app-push            # with your own firebase CLI login: a new project, or
npx next-native-push setup android --project my-existing           # one you have; the app, google-services.json → the build
```

`setup android` prints every `firebase` command it runs; it stops when `firebase login` has not been run, lists your
projects without `--project` / `--create`, adds Firebase (`projects:addfirebase`) to a Google Cloud project of yours
that lacks it (what `projects:create` leaves when the Firebase Terms are not accepted yet: re-run with `--project <id>`),
and prints (does not make) the server's service-account key step. In an app
with next-native, `npx next-native push …` runs the same commands. Guide: `docs/guides/push.md`.

## Checking the setup: `next-native-push check`

```sh
npx next-native-push check                    # reads APNS_* / FCM_* from the environment or the app's .env.local / .env
npx next-native-push check --probe sandbox    # also asks APNs about a made-up token: 400 BadDeviceToken = the key works
npx next-native-push check --probe fcm        # an access token, then validate_only to a made-up token: 400 = the account works
```

iOS: the Team ID and Key ID shapes, that the key is an EC P-256 `.p8` that signs a provider token, that `APNS_TOPIC`
(or the app's bundle id) matches `next-native.config.json`. Android: google-services.json has the app's application id
and its generated resources are current, `FCM_SERVICE_ACCOUNT` (or `FCM_SERVICE_ACCOUNT_FILE` /
`GOOGLE_APPLICATION_CREDENTIALS`) is a service account key of the same project that signs an RS256 JWT. Both: the
package is in `dependencies`. Nothing is sent; `--probe` reaches Apple / Google but delivers nothing.

## Payload format

APNs: `aps.alert` `{ title, subtitle, body }`, `aps.badge`, `aps.sound`, and at the top level `navigate` and `data`.
Any APNs sender works with the client if it puts `navigate` there (`xcrun simctl push` too: the guide's simulator
section).

FCM: `notification` `{ title, body }` (FCM shows it itself while the app is in the background), `data` (strings):
`navigate`, `data` (the app's value as JSON text), `title` / `body` again (a tap's click event carries them),
`android.notification` `{ notification_count, tag }`, `android.collapse_key`, `ttl`, `priority`. Any FCM sender works
with the client if `data.navigate` is set.

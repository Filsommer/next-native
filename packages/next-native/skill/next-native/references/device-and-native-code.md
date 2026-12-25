# Device capabilities and custom native code

Web APIs first: they work in the app and in browsers. A native module only where the web has no API.

## Storage

`localStorage` (persists), `sessionStorage` (lasts as long as the app process) and `indexedDB` (full IndexedDB over
SQLite, one file per app: Dexie, idb-keyval, `idb`, TanStack Query persisters work as in a browser) are native, the
same code as on the web. A web island's IndexedDB is its WebView's own; its localStorage writes and native's cross
both ways (with `storage` events), as do `window.dispatchEvent(new CustomEvent(…))` events (detail as JSON, a hop
later): a cookie banner in a web island reaches native analytics providers. Files: the Origin Private File System (below). No built-in SQL API on the device (a small module of your own: "Expo modules without a built-in", below). Secrets: an httpOnly cookie set by the server needs nothing (the app's jar keeps
it out of JS, OS-encrypted, never in backups); a secret client code holds goes in `@next-native/core/secure-store`
(`getItem` / `setItem` / `removeItem` / `isSecure`, async strings: iOS Keychain, Android Keystore; works in web islands
too; in a browser `setItem` rejects `E_UNAVAILABLE` until the app calls `allowPlaintextWebStorage(true)` (plain localStorage). Pass false to opt out. Browser `isSecure()` stays false; docs/guides/secure-store.md). Never put tokens in
localStorage / IndexedDB. Also native: `navigator.share` (files too, from a tap: `files: [new File([blob], "report.pdf", { type: "application/pdf" })]`;
Chrome's file types only, so give every File a known extension and its `type`), `navigator.clipboard`,
`navigator.vibrate`, `<input type="file" capture>` (camera / photos), `<video>` / `<audio>`, and
`navigator.contacts.select(["name", "tel"], { multiple: true })` (the Contact Picker API: the system picker, no
permission; call it from a tap; keep the `"contacts" in navigator` test for browsers and web islands, where it is
undefined). Android picks one contact even with `multiple`, and `email` with `tel` in one call come back `[]` (the name
only): ask for one of them per call (docs/REFERENCE.md "Contacts"). Keep the screen on (recipes, timers, a video, a
boarding pass): `navigator.wakeLock.request("screen")` (the Screen Wake Lock API: iOS's idle timer, Android's
`FLAG_KEEP_SCREEN_ON`); like a browser the lock goes when the app is in the background, so request again on
`visibilitychange` to visible; `sentinel.release()` when done (docs/REFERENCE.md "Screen Wake Lock").

## Files (OPFS)

`navigator.storage.getDirectory()` (the Origin Private File System) works as in Chrome on both platforms: directory and
file handles, `getFile()`, `createWritable()` (atomic on `close()`, locks the file: remove / move fail meanwhile),
`move()`, handles in IndexedDB. Files sit in the app's storage beside IndexedDB's and survive relaunches. Not there:
`createSyncAccessHandle()` (workers only; so no sqlite-wasm OPFS VFS: use IndexedDB), `getUniqueId()`. A web island's
OPFS is its WebView's own. TypeScript: iterate a directory with `for await (const [name, h] of dir as unknown as
AsyncIterable<[string, FileSystemHandle]>)` unless tsconfig has the "dom.asynciterable" lib.

## Shrinking photos before an upload (`@next-native/core/image`)

Do not resize with a canvas (`drawImage` + `toBlob`): natively a canvas makes the component a web island. Use
`resizeImage` instead; the component stays native and the same code runs on the web:

```tsx
import { resizeImage } from "@next-native/core/image";
const small = await resizeImage(file, { maxSide: 1600, type: "image/jpeg", quality: 0.85 }); // a Blob
body.append("photo", small, "photo.jpg");
```

EXIF orientation is applied and no metadata is kept (no EXIF / GPS). The longest side becomes at most `maxSide`;
`maxWidth` / `maxHeight` bound one side (Expo's `manipulateAsync(uri, [{ resize: { width: 1280 } }])` is
`resizeImage(file, { maxWidth: 1280 })`: a portrait photo stays 1280 wide, not 960); with several the tightest wins;
each a whole number (1000.6 → 1000 on every platform; never upscaled; maxSide 1600 when no bound is given). Read `small.type`: `image/webp` gives a JPEG on iOS and in Safari. Pictures the platform cannot decode reject
with `code: "E_DECODE"` (HEIC in Chrome; some AVIFs above 4096 px on a side on Android).

## Orientation

Phones are portrait unless the Web App Manifest's `orientation` says otherwise (whole app). One page turns with the
web's API, unchanged: `screen.orientation.lock("landscape")` in a client component (e.g. a `useEffect`, `unlock()` in
its cleanup). The lock belongs to the page that made it: a page opened over it (push, tab, modal route) has its own
lock or the default; back on the page, its lock applies again; component dialogs / sheets keep it; the same page with
other search params keeps it; a cleanup `unlock()` that runs after the page left never touches the next page. It works even when
the manifest says portrait. The promise resolves once turned (AbortError when a later lock / unlock supersedes it,
TypeError for an unknown type; `portrait-secondary` is NotSupportedError on iPhones). iPads, tablets, Android split
screen: resolves and changes nothing. `screen.orientation.type` / `angle`, `change`, `orientationchange`,
`matchMedia("(orientation: …)")` follow the turn. TypeScript's DOM types lack `lock()`: cast. Don't build a native
module for orientation.

## Motion

`devicemotion` / `deviceorientation` (and `deviceorientationabsolute` on Android) on `window` work as in Chrome
(m/s², deg/s, 16 ms; Chrome's rounding); sensors run only while listened to. iOS follows Safari: call
`DeviceMotionEvent.requestPermission()` from a tap before listening (no events until "granted"), and declare
`"permissions": { "motion": "<why>" }` in next-native.config.json (else "denied"; `next-native check` flags it).
Android: `requestPermission()` answers "granted" at once (as Chrome 156), events need nothing. Simulator: no Core Motion data (DEBUG `-NNTestMotion 1` feeds a
synthetic source); emulator: `adb emu sensor set acceleration x:y:z` / `gyroscope x:y:z`.

## Location

Use the web API as is: `navigator.geolocation` (`getCurrentPosition`, `watchPosition`, `clearWatch`, PositionOptions)
and `navigator.permissions.query({ name: "geolocation" })` use the platform service (CoreLocation /
LocationManager; the prompt on the first request). The app must declare `"permissions": { "location": "<why>" }` in
next-native.config.json (then rebuild the native app): without it no permission is declared and requests fail with
PERMISSION_DENIED (`next-native check` flags the code). No background location, no maps. Simulator: `xcrun simctl location
<udid> set <lat>,<lon>`, `xcrun simctl privacy <udid> grant|revoke|reset location <bundle id>`; emulator: `adb emu geo fix
<lon> <lat>` (longitude first), `pm grant|revoke <id> android.permission.ACCESS_FINE_LOCATION`. Keep geolocation in native
client components: in an iOS web island WKWebView asks again with its own prompt.

See [permission changes and Android location providers](web-apis.md#returning-from-settings).

## Microphone

`navigator.mediaDevices.getUserMedia({ audio: true })` + `MediaRecorder` work in native client components (no
`"use web"`) and in web islands. Declare `"permissions": { "microphone": "<why the app records>" }` in
next-native.config.json and rebuild the app: iOS shows that text in its one prompt, Android asks for `RECORD_AUDIO`;
without it, or after a denial, `getUserMedia` rejects with `NotAllowedError` (`next-native check` flags the code).
Natively the platform's recorder writes AAC in MP4: `mimeType` becomes `audio/mp4;codecs=mp4a.40.2` at the `start`
event, `isTypeSupported` says false for WebM / Opus (a WebM `mimeType` throws `NotSupportedError`: pick with
`isTypeSupported`, send the Blob's own `type` to the server). Events and errors as Chrome's (`start`, `pause` /
`resume`, `stop()` → `dataavailable` → `stop`; stopping the stream's track ends the recording). Differences: the clip
comes in one `dataavailable` at `stop()` (`start(timeslice)` gives no chunks while recording: no live streaming of
chunks), one recording at a time. A level meter works natively: `new AudioContext()`, `createMediaStreamSource(stream)`
→ `createAnalyser()` with `fftSize`, smoothing, min / max decibels and the four `get…Data` as Chrome computes them (raw
input, no auto-gain: a voice reads higher than in Chrome). The Web Audio globals exist only where the app's code names
`createMediaStreamSource` / `MediaStreamAudioSourceNode` (else `AudioContext` stays undefined and howler / use-sound fall
back to `<audio>`); no other node (gain, oscillator, `ScriptProcessor`, worklets) and no playback: those need a web
island. The clip is a Blob over the recorded file: `FormData`, a `fetch` body, `arrayBuffer()`,
`URL.createObjectURL` + `<audio>` work, and `fetch()` / XMLHttpRequest of a `blob:` URL return the Blob's bytes as Chrome. In a web island the WebView records as the browser (iOS `audio/mp4`, Android
`audio/webm`; WebKit's own page prompt is skipped). The camera is refused everywhere (`NotAllowedError`, with or
without the key; `check` marks any `getUserMedia` with `video` ✗): photos via `<input type="file" capture>` or
`@next-native/core/camera`; a live stream (a scanner) needs a native module. iOS's camera
prompt says `"permissions": { "camera": "<why>" }`; a release build whose code opens no camera leaves it and its usage text
out (the key keeps it), as the `@next-native/core` modules no client code calls. Simulator: `xcrun simctl privacy <udid>
grant|revoke microphone <bundle id>` (a web island gets WebKit's mock microphone, a fixed hum); emulator:
`pm grant|revoke <id> android.permission.RECORD_AUDIO` (its microphone records silence unless started with
`-allow-host-audio`); hear real audio on a phone.

## Sign-in: OAuth / OIDC

Password sign-in needs nothing: an Auth.js Credentials `signIn()` in a Server Action (`useActionState` login forms, as
in Next's dashboard tutorial), the session cookie it sets and the `proxy.ts` / middleware redirects work as on the web
(the app keeps its own cookie jar, also after a relaunch). Checked on both platforms with next-learn's dashboard.

Write sign-in as for the web (Auth.js `signIn("<provider>")` in a Server Action or from `next-auth/react`, Supabase
`signInWithOAuth`, a provider link): do not add native code, deep links or token endpoints. A navigation to another origin
whose query has `redirect_uri` / `redirect_to` / `redirect_url` / `return_to` / `returnTo` on the app's origin opens in the
in-app auth sheet; the provider's redirect back to the app is loaded by the app with its own cookies (the session cookie
lands in the app), then its redirect target renders. Cancel (sheet closed) leaves the page as it was. This works from
web islands too (signIn() / a Server Action form / a link / `window.open` in a component that uses the DOM): no
"use client"-only workaround needed; Auth.js's default callbackUrl there is the web island's own page, so pass
`redirectTo` to come back to the page (else the provider returns to `/`). Google and
Facebook block embedded web views: their flows open in the system browser (ASWebAuthenticationSession / Chrome's Auth
Tab) and need ONE line on the server, in the route file of the callback: `import { withNativeSignIn } from
"@next-native/core/auth"` and `export const { GET, POST } = withNativeSignIn(handlers)` (Auth.js), `withNativeSignIn(toNextJsHandler(auth))`
(Better Auth), `export const GET = withNativeSignIn(async (request) => …)` (Supabase's `/auth/callback`). Keep next.config
in `withNextNative`. Google's console: the web client only, redirect URIs as for the web (no iOS/Android client, no
scheme). `next-native.config.json` `signIn.systemBrowser` lists which providers go there (default Google / Facebook / Apple;
add the host of another provider that shows `disallowed_useragent`, or `"all"`); `next-native doctor` shows whether
the helper is in place. Guide: docs/guides/sign-in-with-google.md. A cancelled system sign-in leaves the page as it
was and tells it as the web would (the page left, then given back: `visibilitychange`, `pagehide` / `pageshow` with
`persisted`); for the reason ("Sign in was cancelled"), `onSystemSignInEnd((r) => …)` from `@next-native/core/auth` gets
`{ type: "success" | "cancel" | "error", message? }` (never on the web, where the page leaves): end a loading state
there, never with a timer. Sign in with
Apple: its web flow (a `form_post` callback) works with the same line (such flows always use the system browser; the
helper seals the POST for the app); the native sheet is `signInWithApple({ scopes, nonce, web })` from `@next-native/core/auth`
(Expo's credential shape and `ERR_REQUEST_CANCELED`… codes; Android / browsers run Apple's web flow with `web`), then an
id-token sign-in on the server (Supabase `signInWithIdToken`, Better Auth `idToken`, Auth.js Credentials +
`appleChallenges().verify`: the nonce a server-issued, single-use challenge); `"signIn": { "apple": true }` adds the entitlement. Guide: docs/guides/sign-in-with-apple.md.

### Auth options

`signIn.systemBrowser` accepts host names and query matches (defaults `accounts.google.com`,
`facebook.com`, `appleid.apple.com`, `provider=google`, `provider=facebook`, `provider=apple`) or
`"all"`. `signIn.scheme` defaults to lowercase `nn-<ios.bundleId>`. `signIn.callback` is `"scheme"`
or `"https"`. `signIn.ephemeral` and `signIn.apple` default false. Enable the latter for Apple's entitlement.
`SYSTEM_SIGN_IN_EVENT` names the event. The listener above returns an unsubscribe.

`withNativeSignIn(handlers?, options?)` accepts `scheme`, `secret` and `callbackPaths` (strings or
regular expressions, default paths with a callback segment). Lower-level exports for custom handlers
are `nativeSignInReturn`, `nativeSignInPost`, `nativeSignInSealed`, `unmarkState`, `seal`, `unseal`,
`STATE_MARK`, `RETURN_PARAM`, `SEALED_PARAM` and `KEY_HEADER`. Keep secrets server-side.

`signInWithApple` takes `scopes` (name/email), `nonce`, `state` and `web` with `clientId`,
`redirectURI` (test-only `authorizationEndpoint`). The result carries `user`, `state`, `fullName`,
`email`, `realUserStatus`, `identityToken` and `authorizationCode`. Use `isAppleSignInAvailable()`
and `getAppleCredentialState(user)`. On the server `appleChallenges({ store, ttl, cookie, secure })`
issues and verifies one-time challenges. Defaults are `memoryChallengeStore(max = 50000)`,
600 seconds, `nn-apple-challenge` and secure in production. Share a store across instances.
`verifyAppleIdentityToken(token, { audience, nonce, issuer, jwksUri, leeway })` requires an audience
(string or array). Use a server-issued nonce. Clock tolerance defaults to 60 seconds.

For a custom Apple flow, `checkOptions(options?)` validates the inputs and `authorizeURL(options, state?)`
builds the web authorization URL. `fromWebAnswer({ code, id_token, state, user, error })` converts
the response to a credential or throws. It does not verify the token. `appleError(code, message)`
constructs an error with a code.

### Passkeys

Passkeys: `navigator.credentials.create/get({ publicKey })` and `@simplewebauthn/browser` run unchanged (iOS 17+ ASAuthorization, Android 14+ Credential Manager) once next-native.config.json has `"passkeys": { "domains": ["<rp id>"] }`, the domain serves apple-app-site-association (`webcredentials`) and assetlinks.json (`get_login_creds`), and the server accepts the app's origins (iOS `https://<rp id>`, Android `android:apk-key-hash:<…>`): docs/guides/passkeys.md. No autofill (conditional mediation); `localhost` never works natively; call it from a native client component (in a web island it fails: iOS `SecurityError`, origin `nn-web://app`; Android WebViews have no `PublicKeyCredential`). A second ceremony while one is pending rejects with `OperationError` (as Chrome); on iOS a new start after an abort waits for the aborted sheet to go (one sheet at a time). A provider running on the Mac (`http://127.0.0.1:<port>`): the iOS
simulator reaches it as is; the Android emulator needs `adb reverse tcp:<port> tcp:<port>` (dev reverses only next's and
the companion's ports); a phone needs an issuer URL it can reach (the Mac's LAN address).

See [Push notifications](push.md) for client, sender and store options.

## Native overrides

Keep the client file for the website. For `Badge.tsx` put `Badge.ios.swift` and/or `Badge.android.kt`
next to it. The compiler picks the first matching sibling in `.tsx`, `.jsx`, `.ts`, `.js` order and
the first matching conforming type. Registration uses the module path. Keep one component per
overridden module. Each platform can fall back independently.

| Platform | Contract |
|---|---|
| SwiftUI | A View conforming to `NNSwiftUIComponent` with `init(props: NNProps)` and `body`. |
| UIKit | A UIView conforming to `NNUIKitComponent` with `init(props: NNProps)` and `update(props: NNProps)`. |
| Android | A framework View implementing `NNViewComponent` with constructor `(Context, NNProps)`. Override `update(props: NNProps)` to reflect subsequent renders. |

Read `props.raw` or `props["label"]` on either host. Kotlin adds `string`, `number`, `boolean`, `json`
by key and `NNProps.plain(value)`. The view fills the CSS box at a server-rendered client boundary,
including a child or element prop passed into an island. It replaces that subtree, including children.
A refresh or action can reuse the view with updated props. A UIKit view is measured again on screen
render. Use SwiftUI for self-resizing content. For a normal import within JS use a
[.native variant](writing-code.md#web-islands). Run `npx next-native doctor` to check registration.
A Swift or Kotlin change needs a new binary.

## Native escape hatches

Only when the web has no API for it (web APIs first: they work in the app and the browser). Both platforms, the same
JS; the demo's `/native-code` route is the worked example (docs/REFERENCE.md: "Custom native code").

* **Native modules**: a Swift class conforming to `NNModule` anywhere under `<app>/native/ios/`, its Kotlin twin
  implementing `NNModule` under `<app>/native/android/` (`companion object { const val moduleName = "Demo" }`, built with
  an `NNModuleContext`: `activity`, `startForResult`). Call them with `callNative(module, method, ...args)` (a Promise)
  / `callNativeSync` from `@next-native/core/platform`, inside `if (hasNative("demo")) … else <web fallback>`. JSON in and
  out; failures are Errors with the module's `code` and `"<module>.<method>: <message>"`. Give both twins the same
  method names, results and error codes; `call` runs on the main thread, `callSync` must be quick and thread-safe. Same
  rule on both: a thrown `NNModuleError` keeps its code, any other thrown error is `E_MODULE` with its text (a Swift
  `call` may be `throws`), a result that is not JSON (a Date, NaN) is `E_RESULT`: return plain JSON values.
* For visual replacements see [native overrides](#native-overrides).

* **The tab bar from native code** (README, same title): one class per app conforming to
  `NNTabBarCustomizing`. Swift: `configure(_ controller: UITabBarController, context: NNTabBarContext)` and optional
  `didSelect(_:in:)` (iOS 18+; `#available(iOS 26, *)` for `bottomAccessory` / `tabBarMinimizeBehavior`). Kotlin:
  `configure(bar: NNTabBar, reason)`, `didSelect(tab, bar)`, `createBar(context, bar): View?`; `bar.accessory = view`,
  `bar.select(index)`. It runs after the markup and CSS on every `reason` (keep it idempotent: create views once, not per
  call) and wins over them. Never set `selectedTab`, `tabs` or `delegate` (put back): navigate with
  `NNAppLinks.open("/route")`. Data for an accessory: a module in the same file, called with `callNative`. iOS adds the accessory's
  height to `env(safe-area-inset-bottom)`; Android lets the page scroll further by it. Android has no system tab bar view:
  without `createBar` you get the markup or, with `system` on [eligible windows](app-shell.md), a rail.
* **Packages with native code**: an installed npm package whose package.json has a `"next-native"` field brings its
  own Swift / Kotlin modules and component overrides, Info.plist keys, entitlements, prebuilt `.xcframework`s
  (`ios.frameworks`) and resources (`ios.resources`: files, `.bundle`, `.xcassets`), AndroidManifest fragment, Android
  res, R8 rules and pinned Maven artifacts (an `.aar` joins whole: res with its R class, manifest, `proguard.txt`,
  `jni/*.so`, assets) (docs/REFERENCE.md: "Packages with native code"). The app's own package.json can carry the same field (no
  `sources`) to add an SDK for its own modules. Wrapping an SDK: pin each artifact by SHA-256 and list its dependencies
  yourself (nothing is resolved); R8's "Missing class X" or iOS's "loads X.framework but does not embed it" names what
  is still missing. Only the app's direct `dependencies` count (not
  devDependencies, not transitive ones); after installing one, the next build rebuilds the shell. A build that stops
  with "<package>: …" (a conflicting Info.plist key / entitlement / manifest element, a module name used twice, one Maven
  artifact or framework pinned at two checksums, a checksum mismatch, an `.xcframework` without the build's slice, a
  resource or asset name another package uses, a missing file) is the package's: report it to its author rather than patching
  `node_modules`. Lifecycle hooks (`NNAppHooks`: launch, URLs incl. a cold launch's, remote-notification registration,
  foreground / background; Android `onLaunch(activity, intent, restored)`: `restored` = recreated after process death,
  do not handle the launch intent again), `NNModuleEvents.emit(type, detail)` (a `CustomEvent` on `window`) and `NNAppLinks.open(href)`
  (a route or app-scheme URL opened as a deep link; before the first screen it is the launch route) are for such modules.
  The package's `next-native` object accepts optional `abi: 1`. Under `ios` set `sources` (directory),
  `infoPlist` and `entitlements` (objects), `resources` (paths) and `frameworks`. Under `android` set
  `sources` and `resources` (directories), `manifest` and `proguard` (files), and `maven`.
  Both artifact lists accept a JSON file path or entries with `sha256` (64 lowercase hex digits)
  plus an HTTPS `url` or local `file`. Use a zipped XCFramework (local folders also work with
  a tree hash) or a JAR/AAR respectively.

* Check with `npx next-native doctor` (lists the modules, overrides and tab bar hook per platform and each package's native parts, warns about files that replace
  nothing). In `dev`, editing Swift/Kotlin rebuilds and relaunches the app; a Swift or Kotlin compile error shows the
  compiler's `file:line:col: error:` lines in the terminal (`build` too, exit 1) and on the device's overlay (the app
  keeps its last build). No AndroidX: drop React Native's `@Keep` (registered modules are kept); `@objc(Name)` /
  `@MainActor` on a Swift module are fine.

## Store review and the app's settings: `@next-native/core/app-store`

No web API asks for a rating or opens the system settings, so a small built-in module does (expo-store-review,
expo-linking `openSettings`). Works the same from client components and `"use web"` islands.

```tsx
"use client";
import { openSettings, requestReview, storeUrl } from "@next-native/core/app-store";
await requestReview();            // after a moment of success, not from a button; true: the store took the request
const url = await storeUrl();     // the store page for a "Rate us" link (string | null)
await openSettings();             // the app's page in Settings, e.g. after a denied permission
```

* `requestReview()`: iOS StoreKit's review prompt (shows every time in a debug build, never in TestFlight, at most
  3 times a year in an App Store build; it never tells whether it showed). Android: Play In-App Review, linked into a
  release build only when its code calls `requestReview` (~170 KB); Play shows it only to an app installed from Play
  (internal testing track or internal app sharing to try it), so debug builds resolve false. A browser: false.
* `storeUrl()`: iOS needs the App Store id in next-native.config.json `"updates": { "ios": { "appStoreId": "1234567890" } }`
  (else null); Android `https://play.google.com/store/apps/details?id=<applicationId>`; a browser null.
* `openSettings()`: resolves once Settings opened; rejects with code `E_UNAVAILABLE` in a browser.

## Expo modules without a built-in (your own module)

Web APIs first (above). For these Expo modules next-native has no API yet: write a small module pair (Native escape
hatches, above). Each recipe here was compiled into a release build on both platforms and run once on an iOS 27
simulator and an Android 17 emulator. Each module has this shape:

```swift
final class SQLiteModule: NNModule {               // any file under native/ios/
    static let moduleName = "SQLite"
    private weak var context: NNModuleContext?     // context?.presentingViewController presents sheets
    init(context: NNModuleContext) { self.context = context }
    func call(_ method: String, args: [Any], promise: NNPromise) throws { … }  // main thread; settle once, any thread
}
```
```kotlin
class SQLiteModule(private val context: NNModuleContext) : NNModule {   // any file under native/android/
    companion object { const val moduleName = "SQLite" }
    override fun call(method: String, args: List<Any?>, promise: NNPromise) { … } // context.activity, startForResult, requestPermissions
}
```

**Usage texts and manifest entries** go in the app's own package.json, field `"next-native"` (no `sources`):
`"ios": { "infoPlist": { "NSContactsUsageDescription": "Find friends who already use the app.", "UIBackgroundModes":
["fetch", "location"] } }, "android": { "manifest": "native/android/AndroidManifest.xml" }` (a `<manifest>` with the
`<uses-permission>`s and an `<application>` holding your `<service>` / `<receiver>` elements). Keys next-native writes
itself stay in next-native.config.json: `permissions.location` (NSLocationWhenInUseUsageDescription, ACCESS_FINE_LOCATION),
`motion` (NSMotionUsageDescription), `microphone`, `camera`; repeating a key one of them sets stops the build.
`UIBackgroundModes` is one array: two packages setting it differently conflict. Simulator / emulator: `xcrun simctl
privacy <udid> grant contacts|calendar|photos-add|location-always <id>`, `adb shell pm grant <id>
android.permission.<NAME>`.

* **Open the app's settings, store review** (expo-linking `openSettings`, expo-store-review): built in, no module of
  your own: `openSettings()`, `requestReview()`, `storeUrl()` from `@next-native/core/app-store` ("Store review and the
  app's settings" in the docs).
* **App Tracking Transparency** (expo-tracking-transparency). `NSUserTrackingUsageDescription`;
  `ATTrackingManager.requestTrackingAuthorization { promise.resolve(name($0)) }` from a tap (called during launch, before
  the app is active, it answers "notDetermined" with no prompt); `trackingAuthorizationStatus` for a sync `status`.
  Android has no prompt: resolve "authorized", as Expo does.
* **Screenshots** (expo-screen-capture). Android: `window.addFlags(FLAG_SECURE)` / `clearFlags` blocks screenshots and
  recordings (captures come out black); Android 14+ `activity.registerScreenCaptureCallback(activity.mainExecutor,
  Activity.ScreenCaptureCallback { NNModuleEvents.emit("screenshots:taken") })` from the companion's `onForeground` (and
  unregister in `onBackground`; manifest `DETECT_SCREEN_CAPTURE`); 15+ `windowManager.addScreenRecordingCallback` gives
  the recording state (`DETECT_SCREEN_RECORDING`). iOS cannot block: in `NNAppHooks.didFinishLaunching` observe
  `UIApplication.userDidTakeScreenshotNotification` → `NNModuleEvents.emit("screenshots:taken")`; recording:
  `windowScene.traitCollection.sceneCaptureState == .active`. The page listens with `window.addEventListener
  ("screenshots:taken", …)`. (The iOS screenshot event was not triggered on the simulator.)
* **Background work, native only** (expo-background-task without JS). iOS: `BGTaskSchedulerPermittedIdentifiers:
  ["<id>.refresh"]`, `UIBackgroundModes: ["fetch"]`; register in `NNAppHooks.didFinishLaunching` (before launch ends):
  `BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: nil) { run($0 as! BGAppRefreshTask) }`; `schedule`
  submits a `BGAppRefreshTaskRequest` (`earliestBeginDate`); the handler submits the next one, `URLSession`-fetches the
  app's route, keeps the answer in `UserDefaults` and calls `setTaskCompleted`. The simulator rejects `submit`
  ("BGTaskScheduler is not available on this platform": `E_UNAVAILABLE`); on a device trigger it from the debugger with
  `e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"<id>"]`. Android: a
  `JobService` (`<service android:name="<pkg>.RefreshJob" android:permission="android.permission.BIND_JOB_SERVICE"
  android:exported="false" />`) whose `onStartJob` fetches on a thread and calls `jobFinished`;
  `JobScheduler.schedule(JobInfo.Builder(1, ComponentName(ctx, RefreshJob::class.java)).setPeriodic(15 * 60_000)
  .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build())` (it ran at once on the emulator; `adb shell cmd
  jobscheduler run -f <id> 1`; a force-stop drops the job). The page reads `last` at its next foreground.
* **Save to Photos** (expo-media-library `saveToLibraryAsync`). The bytes cross as base64. iOS:
  `NSPhotoLibraryAddUsageDescription`, `PHPhotoLibrary.requestAuthorization(for: .addOnly)`, then `performChanges {
  PHAssetCreationRequest.forAsset().addResource(with: .photo, data: d, options: nil) }`. Android 10+, no permission:
  `contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)` with `DISPLAY_NAME`, `MIME_TYPE`,
  `RELATIVE_PATH = "Pictures/<App>"`, `IS_PENDING = 1`; write on a thread; then `IS_PENDING = 0`.
* **Add to calendar** (expo-calendar). The editor needs no permission: iOS 17+ `EKEventEditViewController` with
  `eventStore`, a prefilled `EKEvent`, `editViewDelegate` (resolve "saved" / "canceled" in `didCompleteWith`, dismiss
  it); Android `context.startForResult(Intent(Intent.ACTION_INSERT, Events.CONTENT_URI).putExtra(Events.TITLE, t)
  .putExtra(EXTRA_EVENT_BEGIN_TIME, ms).putExtra(EXTRA_EVENT_END_TIME, ms))` (calendar apps report no result: resolve
  "done"; catch `ActivityNotFoundException`; Google Calendar asks for an account first). Reading: iOS
  `NSCalendarsFullAccessUsageDescription`, `store.requestFullAccessToEvents`, `store.events(matching:
  store.predicateForEvents(withStart:end:calendars: nil))`; Android `READ_CALENDAR` via `context.requestPermissions`,
  a query of `Instances.CONTENT_URI` + `ContentUris.appendId(from)` / `appendId(to)` on a thread (the
  permission callback runs on main; the first query took ~20 s on the emulator).
* **The whole address book** (expo-contacts `getContactsAsync`; the picker is `navigator.contacts.select`). iOS
  `NSContactsUsageDescription`, `CNContactStore().requestAccess(for: .contacts)`, then on a background queue
  `enumerateContacts(with: CNContactFetchRequest(keysToFetch: [CNContactGivenNameKey, …] as [CNKeyDescriptor]))`. Android
  `READ_CONTACTS`, one `ContactsContract.Data` query with `MIMETYPE IN (StructuredName, Phone, Email)` grouped by
  `CONTACT_ID`, on a thread.
* **SQLite** (expo-sqlite), one method `exec(sql, params) → { columns, rows, changes, lastId }`, rows as arrays, no
  dependency. iOS `import SQLite3`: `sqlite3_open_v2` once, statements on one serial `DispatchQueue`, `prepare_v2`, bind
  (numbers: whole → `bind_int64`, else `bind_double`; text with `SQLITE_TRANSIENT` = `unsafeBitCast(-1, to:
  sqlite3_destructor_type.self)`), `step` until `SQLITE_DONE`; `sqlite3_changes` / `sqlite3_last_insert_rowid`.
  Android: `SQLiteDatabase.openOrCreateDatabase(ctx.getDatabasePath("app.sqlite"), null)` on a single-thread executor;
  bind typed, not as strings: `compileStatement` + `bindLong` / `bindDouble` / `bindString` + `executeUpdateDelete()`
  for writes, `db.rawQueryWithFactory({ _, driver, table, q -> bind(q); SQLiteCursor(driver, table, q) }, sql, null, "")`
  for queries (its `editTable` is non-null: `""`). Drizzle / Kysely can sit on top with a custom driver.
* **A native map on iOS** (react-native-maps). An override beside the web component: `map.tsx` with `"use client";
  "use web";` (a web map: Leaflet, an OpenStreetMap embed; Android and browsers keep it) and `map.ios.swift`: `struct
  MapView: NNSwiftUIComponent` with `Map(initialPosition: .region(…)) { Marker(title, coordinate: c) }
  .frame(height: props["height"]?.number …)`. Give it a height: Yoga measures the override and a `Map` has none of its
  own (it collapses to 0). Render it from a server component, with JSON props.
* **Background location** (expo-location background / expo-task-manager). No JS in the background: native code keeps the
  points and POSTs them to the app's route; `NNModuleEvents.emit("location:update", …)` when a page runs. iOS:
  `UIBackgroundModes: ["location"]`, `NSLocationAlwaysAndWhenInUseUsageDescription` + `permissions.location`; one
  static `CLLocationManager` with `allowsBackgroundLocationUpdates = true`, `requestAlwaysAuthorization()`,
  `startUpdatingLocation()` or `startMonitoringSignificantLocationChanges()` (relaunches an ended app: restart it in
  `NNAppHooks.didFinishLaunching`). From When In Use, answer the person's choice, not the first
  `locationManagerDidChangeAuthorization` (it repeats the old status while "Change to Always Allow" still shows):
  a changed status, or the app active again ("Keep Only While Using" calls nothing); iOS asks once per install.
  Android: `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`, `POST_NOTIFICATIONS` +
  `<service android:name="<pkg>.LocationService" android:foregroundServiceType="location" />`;
  ask `ACCESS_FINE_LOCATION` first, background in a second `requestPermissions` (Android 11+ sends the person to
  Settings); the service calls `startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)` and
  `LocationManager.requestLocationUpdates(GPS_PROVIDER, 10_000, 10f, this, mainLooper)`.
  Both delivered fixes with another app in front; Android's POST reached the Mac's server.
* **Biometric unlock** (expo-local-authentication), until next-native has its own. iOS `NSFaceIDUsageDescription`,
  `LAContext().evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason:)`; map `LAError` to
  `E_CANCELLED` / `E_NOT_ENROLLED` / `E_LOCKOUT`. Android (framework, no AndroidX) `USE_BIOMETRIC`,
  `BiometricPrompt.Builder(activity).setTitle(reason).setNegativeButton("Cancel", executor) { … }.build()
  .authenticate(CancellationSignal(), activity.mainExecutor, callback)`; `canAuthenticate(BIOMETRIC_STRONG)` (API 30+) for
  `status`. A yes / no is UX only: guard a secret with a passkey or a Keychain / Keystore key that needs the person.
  Simulator: `xcrun simctl spawn <udid> notifyutil -s com.apple.BiometricKit.enrollmentChanged 1` + `-p` the same, then
  `notifyutil -p com.apple.BiometricKit_Sim.pearl.match`; emulator: `locksettings set-pin`, enrol in Settings with
  `adb emu finger touch 1`.
* **Small ones.** Model: `utsname().machine` (simulator: `SIMULATOR_MODEL_IDENTIFIER`) / `Build.MODEL`. Brightness:
  `windowScene.screen.brightness` (the simulator ignores the setter) / `window.attributes = window.attributes.apply {
  screenBrightness = v }`. Keep awake: built in, `navigator.wakeLock` (above). Steps:
  `CMPedometer.queryPedometerData` (`NSMotionUsageDescription`; none on the simulator) / `TYPE_STEP_COUNTER` +
  `ACTIVITY_RECOGNITION`. Pressure: `CMAltimeter` / `TYPE_PRESSURE` (hPa ÷ 10 = kPa). In-app browser:
  `SFSafariViewController` (its delegate's `safariViewControllerDidFinish` resolves) / a Custom Tab without AndroidX:
  `Intent(ACTION_VIEW, uri).putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })`.
  Local notification (until `@next-native/push` schedules them): iOS `UNUserNotificationCenter.requestAuthorization`,
  `add(UNNotificationRequest(identifier:content:trigger: UNTimeIntervalNotificationTrigger(…)))`, shown while the app
  is in the background (a freshly installed app on a simulator may get "Source is not authorized" until SpringBoard
  restarts); Android `AlarmManager.setAndAllowWhileIdle(RTC_WAKEUP, at, PendingIntent.getBroadcast(…, FLAG_IMMUTABLE))`
  + a `<receiver>` that posts with `NotificationManager` on its channel (`POST_NOTIFICATIONS`; a force-stop cancels
  the alarms).
* **In-app purchases**: iOS StoreKit 2 compiles and runs (`Product.products(for:)`, `product.purchase()`, send
  `jwsRepresentation` and the transaction id to a route handler, verify it there and grant; watch `Transaction.updates`
  from `didFinishLaunching`). Finish a transaction only after the server granted it (a `finish(id)` method the page
  calls: `Transaction.unfinished`, `finish()`), never in `purchase` or the updates loop: an unfinished one comes back,
  so a failed server call loses nothing; at start the page sends `Transaction.unfinished` to the server. A simulator
  without a StoreKit configuration lists no products. Android Play Billing is an outline only:
  `com.android.billingclient:billing` needs play-services-base / -location, datatransport and AndroidX core 1.15 /
  activity, which do not pin as cleanly (not tried).

## Native extension targets (docs/REFERENCE.md "Native extension targets")

Home-screen widgets, a share extension / share target, a notification service extension (rich push) are Swift and
Kotlin, never React (as in React Native / Expo). One folder per target with a `target.json`; the demo's
`native/{ios,android}/targets/` and `/extension-targets` route are the worked example.

* iOS `native/ios/targets/<name>/`: `{"kind": "widget"}` + a WidgetKit `@main` WidgetBundle in the folder's Swift;
  `{"kind": "share", "route": "/share"}` alone gives the built-in share extension (opens `/share?url=&text=&title=`);
  `{"kind": "notification-service", "principalClass": "NotificationService"}` for rich notifications. Each is an
  `.appex` (`<bundleId>.<name>`), sharing the App Group `group.<bundleId>` with the app. The folder's Swift is not the
  app's: an app `NNModule` cannot live there.
* Android `native/android/targets/<name>/`: `{"kind": "widget"}` + an `AppWidgetProvider` + `res/xml/<info>.xml`
  (`<appwidget-provider>`) and `res/layout/` (a `<receiver>` is generated; no R class: `getIdentifier`);
  `{"kind": "share", "route": "/share"}` (an `ACTION_SEND` alias of the app's activity opening the same route).
* Data: `@next-native/core/shared-data` `set(key, json)`, `get(key)`, `remove(key)`, `reloadWidgets(kind?)` from a client
  component (iOS App Group UserDefaults, Android SharedPreferences, localStorage on the web; linked only into apps with
  targets); targets read
  `NNSharedData.decode(T.self, key)` (Swift) / `NNSharedData.value(context, key)` (Kotlin). Values are JSON texts.
* `doctor` / `check` list the targets per platform; a wrong `target.json` stops the build naming the file. The share
  page is an ordinary route reading `useSearchParams()` (`url`, `text`, `title`); the last share is also `get("share")`.
* Not built: Live Activities, App Clips, watchOS / Wear OS apps (write them in Xcode / Android Studio if you must).
* Signed builds can carry these targets. Verify the widget on the Home Screen and the share sheet
  handoff on a device. The iOS share extension opens the app through a
  non-public path; an Android widget's taps are dead after Force stop until the next update; one App Group per app, no
  JS API for its files; no dev hot reload for targets (a shell rebuild; call `reloadWidgets()` after a data change).

### Extension settings

For iOS, put these fields in each target's `target.json`.

| field | meaning |
|---|---|
| `kind` | `widget` (WidgetKit: the Swift `@main` WidgetBundle), `share` (a share extension), `notification-service` (rich notifications: `UNNotificationServiceExtension`) |
| `route` | `share`: the app's route the built-in share extension opens, with `?url=&text=&title=` (no Swift needed) |
| `principalClass` | the class the system makes (`share` with your own UI, `notification-service`): a type in the folder's Swift |
| `displayName` | the name under the share sheet's icon (default: the app's) |
| `bundleIdSuffix`, `deploymentTarget` | default: the folder's name, the app's `ios.minIOS` |
| `appGroup` | `true` (default: `group.<bundleId>`), a `"group.…"` id (one per app), or `false` (not for the built-in share extension: it hands the route to the app through the group) |
| `extension`, `infoPlist`, `entitlements` | more NSExtension keys (an `NSExtensionActivationRule`), Info.plist keys, entitlements |

On Android, set `kind` to `widget` or `share`. Both accept `label` (defaults to the app name).
A widget can specify its `provider` class and `info` XML resource if discovery is ambiguous.
A share target opens `route` and accepts `mimeTypes` (defaults to `["text/plain"]`).

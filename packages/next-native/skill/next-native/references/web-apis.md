# Web APIs

Use browser APIs in client components. Native JS has a window and a limited document. For elements,
head queries, scripts, UI libraries and choosing a WebView see [web islands](writing-code.md#web-islands).
Check for capabilities at runtime, especially after an over-the-air update to an older binary.

## Release bundles

Split builds omit optional modules that bundled code and server scripts never name. For computed
access set `islands.webApis` in `next-native.config.json` to an array of names (case-insensitive),
a single name or `"all"`. Default is no forced inclusions. A pruned access throws with the fix.
This keeps JS. A missing native capability still needs a binary that contains it.

| Name | Entry point and options |
|---|---|
| `IndexedDB` | `indexedDB.open(name, version?)`, `deleteDatabase`, `databases`, `cmp`, `IDBKeyRange`. Use transactions and handle upgrade, blocked and abort events. |
| `OPFS` | `navigator.storage.getDirectory()`. [File handles](device-and-native-code.md#storage) persist in app storage. `estimate()` reports usage and nominal quota. `persist()` and `persisted()` resolve true. |
| `WebSocket` | `new WebSocket(url, protocols?)` accepts a string or list. Listen for open/message/error/close, set `binaryType` (blob/arraybuffer), `send(data)`, inspect `bufferedAmount` and `close(code?, reason?)`. |
| `EventSource` | `new EventSource(url, { withCredentials })` parses UTF-8 event streams. Listen for open, message, named events or error. Reconnect uses retry (initially 3 s) and Last-Event-ID. Call `close()` on cleanup. |
| `BroadcastChannel` | `new BroadcastChannel(name)`, `postMessage(value)`, `onmessage`, `close()`. Other matching channels in the native JS context receive the clone. |
| `geolocation` | `navigator.geolocation.getCurrentPosition(success, error?, options?)` or `watchPosition` with `enableHighAccuracy`, `timeout` and `maximumAge` in ms. `clearWatch(id)` stops watching. Set `permissions.location`. |
| `DeviceMotion` | `DeviceMotionEvent`, `DeviceOrientationEvent`, window devicemotion/deviceorientation and Android deviceorientationabsolute. On iOS declare `permissions.motion` and call `requestPermission()` from a tap. |
| `contacts` | `navigator.contacts.getProperties()` and `select(properties, { multiple })` from a gesture. Choose name, email or tel. Cancel returns []. Android returns one contact and cannot combine email and tel. |
| `BarcodeDetector` | `BarcodeDetector.getSupportedFormats()`, `new BarcodeDetector({ formats })`, `detect(source)` on a still image, Blob or ImageBitmap. Results contain `format`, `rawValue`, `boundingBox`, `cornerPoints`. For portability use `createImageBitmap(file)`, optional crop x/y/width/height and `resizeWidth`, `resizeHeight`. Close the bitmap. |
| `WakeLock` | `await navigator.wakeLock.request("screen")`. Check `released`, listen for release, call `release()` and reacquire on return to visible. |
| `credentials` | `navigator.credentials.create` and `get` with `publicKey`. See [passkeys](#passkeys). |
| `MediaRecorder` | Set `permissions.microphone`. Use `navigator.mediaDevices.getUserMedia({ audio: true })` then `new MediaRecorder(stream, { mimeType, audioBitsPerSecond })` (fallback `bitsPerSecond`, then 128000). Native AAC/MP4 delivers one finished clip at stop. [Recording limits](device-and-native-code.md). |
| `WebAudio` | Microphone meter only. Connect `AudioContext.createMediaStreamSource(stream)` to `createAnalyser()`. Set `fftSize`, `minDecibels`, `maxDecibels`, `smoothingTimeConstant`. Use byte/float time or frequency data. No playback graph. |
| `RuntimeStylesheets` | A rendered `<style>` or a connected style element with `textContent` or `sheet.insertRule`. Keep keyframes, font faces, nesting and container rules in build CSS. |

## Network and data

* `fetch(input, init)` and `Request` accept `method`, `headers`, `body`, `signal`, `credentials`
  (same-origin default), `redirect`, `cache`, `mode`, `referrerPolicy`, `integrity`, `keepalive`.
  Request properties do not imply browser enforcement. Native requests resolve relative URLs
  against location, share cookies with page loads and do not enforce CORS. Set-Cookie stays private.
  Use `Headers`, `Response(body, { status, statusText, headers })`, `FormData`, `Blob`, `File`,
  `FileList`, `FileReader`, `URL.createObjectURL` and `URL.revokeObjectURL`.
  See [streaming](routes.md#streaming) for readers and cancellation. Without a server, native
  GET and HEAD can read [bundled files](client-only.md#bundled-files) by root-relative URL.
* `XMLHttpRequest` supports asynchronous open/send, headers, upload progress, timeout and abort.
  `navigator.sendBeacon(url, data)` initiates a keepalive POST. Its true return cannot confirm delivery.
  Use `AbortController`, `AbortSignal`, `URL`, `URLSearchParams`, UTF-8 `TextEncoder` and `TextDecoder`
  (`fatal`, `ignoreBOM`, decode with `stream`), `atob`, `btoa` and `structuredClone`.
  `crypto` offers `getRandomValues`, `randomUUID` and `subtle.digest` (SHA-1/256/384/512).
* `MessageChannel` has `port1` and `port2`. `MessagePort.postMessage` clones and can transfer
  buffers and ports. Assign `onmessage` or call `start()` with an event listener. Call `close()` when done.
  For `localStorage`, `sessionStorage`, secure storage and file lifetimes see [storage](device-and-native-code.md#storage).

## Device and window

* `navigator.share({ title, text, url, files })` needs a recent user gesture. Test `canShare(data)`.
  Pass up to ten Files (50 MiB total) with permitted extensions and MIME types. Cancellation rejects
  with AbortError. `navigator.clipboard` offers `readText()` and `writeText(text)`. `navigator.vibrate`
  plays impacts for milliseconds or an alternating pattern. Zero or [] cancels.
* `navigator.permissions.query({ name })` reflects location and microphone where available.
  Use `userVisibleOnly: true` with `push` and `allowWithoutGesture: true` with `fullscreen`.
  Many responses are fixed. Check actual feature support. See [foreground changes](#returning-from-settings).
  Permission config values are usage
  strings. `permissions.camera` customizes the iOS prompt. Use `Camera.isAvailable()` and
  `Camera.takePhoto({ fallbackToLibrary: true, maxSize: 1024 })` (defaults) from `@next-native/core/camera`.
  Cancel returns null. A photo has `uri`, `width`, `height`, `source` (camera/library).
  Fetch its Blob and [resizeImage](device-and-native-code.md) before upload. This does not enable video capture.
* Listen for online/offline with `navigator.onLine`, visibilitychange, focus/blur, pageshow/pagehide,
  resize and scroll. Use `screen.orientation`, `visualViewport`, `matchMedia`, `devicePixelRatio`,
  `innerWidth`, `innerHeight`, `scrollX`, `scrollY`, `scrollTo`, `scrollBy`. Feature-test foldable
  `viewport.segments` and `navigator.devicePosture`. See [history](navigation.md) for Back guards.
* `ResizeObserver` and `IntersectionObserver` observe client elements. The latter takes `root`,
  `rootMargin` (px or %) and `threshold` (number or array). `MutationObserver` observes JS changes
  with `childList`, `subtree`, `attributes`, `attributeFilter`, `attributeOldValue`, `characterData`,
  `characterDataOldValue`. Server-only markup does not generate records. Disconnect on unmount.
  Use `Image`, `getComputedStyle` and `CSS.supports` within [native CSS limits](styling.md).
* Register events with `addEventListener`, remove with `removeEventListener`, send a `CustomEvent`
  with JSON `detail` via `dispatchEvent`. Use `setTimeout` / `clearTimeout`, `setInterval` / `clearInterval`,
  `requestAnimationFrame` / `cancelAnimationFrame` and `requestIdleCallback` / `cancelIdleCallback`. `performance.mark` and `measure` work.
  `PerformanceObserver` has no supported entry types. Use `reportError` for uncaught failures.
  `alert`, `confirm` and `prompt` are synchronous. For custom buttons see [alerts](app-shell.md#titled-alerts).

## Passkeys

Set `passkeys.domains` to relying party IDs. Follow [domain association and origin requirements](device-and-native-code.md#passkeys).
Keep the passkey button outside web islands. Doctor can flag a WebAuthn import in a
`"use web"` file even through conditional imports or TypeScript assertions.
Check the flagged file for actual calls. A type annotation alone can trigger a warning.
Call from native JS with `{ publicKey, signal? }`. One operation at a time. Conditional mediation is
unavailable. `PublicKeyCredential` exposes `isUserVerifyingPlatformAuthenticatorAvailable()`,
`isConditionalMediationAvailable()`, `getClientCapabilities()`, `parseCreationOptionsFromJSON()`
and `parseRequestOptionsFromJSON()`. Send the result's `toJSON()` to the server for verification.

* Both operations require a binary `challenge` and accept `timeout` (10–600 seconds in ms, default 300000),
  `hints` and `extensions`. Platform support varies. Descriptors use `type`, `id`, optional `transports`.
* Create with `rp` (name, optional id), `user` (id of 1–64 bytes, name, displayName), `pubKeyCredParams`
  (type and alg), optional `excludeCredentials`, `attestation`, `attestationFormats`,
  `authenticatorSelection` (authenticatorAttachment, residentKey, requireResidentKey, userVerification).
* Get with optional `rpId`, `allowCredentials`, `userVerification`. The ID defaults to the current host.
  Read `id`, `rawId`, `type`, `response`, `authenticatorAttachment` and `getClientExtensionResults()`.

## Images, scripts and themes

* `Image` and `getImageProps` from `next/image` use the project's image config and loader.
  Set `src`, `alt`, dimensions or `fill`, `sizes`, `quality`, `placeholder`, `blurDataURL`,
  `unoptimized`, `onLoad` and `onError` as on the web. Local file URLs bypass the optimizer.
* `Script` from `next/script` accepts `id`, `src` or inline children / `dangerouslySetInnerHTML`,
  `integrity`, `onLoad`, `onReady`, `onError`. Set `strategy` to `afterInteractive` (mount, default),
  `lazyOnload` (idle after load) or `beforeInteractive` (before the first client component if
  server-rendered, otherwise at mount). Duplicate id or src can skip loading. `onReady` can
  fire again on remount. Use classic scripts. Worker and module scripts do not run.
* `next-themes` supplies `ThemeProvider` with `forcedTheme`, `enableSystem`, `enableColorScheme`,
  `storageKey`, `themes`, `defaultTheme`, `attribute` and `value`. Read `theme`, `setTheme`,
  `forcedTheme`, `resolvedTheme`, `systemTheme` and `themes` from `useTheme()`.

## Interface names

These names help with event handling, feature tests and identifying return types. Some are available
only on supported binaries. An interface need not be constructible. Native element checks through
`window` have a limited tree. A bare DOM feature test can select a library’s server path.
There is no global `DOMParser`. Use a web island to parse a document.

* Window and navigation: `Window`, `Navigator`, `Location`, `History`, `Navigation`, `NavigateEvent`,
  `NavigationDestination`, `MediaQueryList`, `Permissions`, `PermissionStatus`. For debugging,
  `window.next` has `version`, `appDir` and `router`.
* Elements: `Node`, `NodeFilter`, `Element`, `Text`, `Document`, `MutationRecord`, `HTMLElement`,
  `SVGElement`, `SVGSVGElement`, `HTMLHtmlElement`, `HTMLBodyElement`, `HTMLDivElement`,
  `HTMLAnchorElement`, `HTMLButtonElement`, `HTMLInputElement`, `HTMLTextAreaElement`,
  `HTMLSelectElement`, `HTMLImageElement`, `HTMLIFrameElement`.
* Events: `EventTarget`, `Event`, `UIEvent`, `MouseEvent`, `PointerEvent`, `WheelEvent`, `DragEvent`,
  `FocusEvent`, `KeyboardEvent`, `InputEvent`, `CompositionEvent`, `ErrorEvent`, `PromiseRejectionEvent`,
  `StorageEvent`, `PageTransitionEvent`, `SubmitEvent`, `ToggleEvent`, `AnimationEvent`, `TransitionEvent`,
  `ClipboardEvent`, `TouchEvent`, `Touch`, `TouchList`, `ProgressEvent`, `MessageEvent`, `CloseEvent`,
  `BlobEvent`. Handle `DOMException` by name.
* Storage: `Storage`, `StorageManager`, `FileSystemHandle`, `FileSystemFileHandle`,
  `FileSystemDirectoryHandle`, `FileSystemWritableFileStream`, `IDBFactory`, `IDBDatabase`,
  `IDBTransaction`, `IDBObjectStore`, `IDBIndex`, `IDBCursor`, `IDBCursorWithValue`, `IDBRequest`,
  `IDBOpenDBRequest`, `IDBVersionChangeEvent`, `IDBRecord`, `DOMStringList`.
* Data and identity: `XMLHttpRequestEventTarget`, `XMLHttpRequestUpload`, `Crypto`, `SubtleCrypto`,
  `Credential`, `CredentialsContainer`, `AuthenticatorResponse`, `AuthenticatorAttestationResponse`,
  `AuthenticatorAssertionResponse`.
* Sensors and media: `Geolocation`, `GeolocationPosition`, `GeolocationCoordinates`,
  `GeolocationPositionError`, `DeviceMotionEventAcceleration`, `DeviceMotionEventRotationRate`,
  `ContactsManager`, `WakeLockSentinel`, `MediaDevices`, `MediaStream`, `MediaStreamTrack`,
  `BaseAudioContext`, `AudioNode`, `AnalyserNode`, `MediaStreamAudioSourceNode`, `AudioDestinationNode`.

## Returning from Settings

In builds with foreground permission refresh, a live geolocation `PermissionStatus` reflects changes
after returning to the app. With the push module this also applies to `notifications` and `push`.
Listen for `change` and read `status.state`. A stalled push query can finish after the visibility event.
A permission query alone never requests access. Handle denial and timeouts in the feature itself.

On Android 12 (API 31) and later, location requests use the fused provider when available.
Otherwise the app uses the network provider when enabled. With precise access it can also request
GPS directly for `enableHighAccuracy` or when network location is disabled. Set a `timeout` in
milliseconds and handle errors if the first fix takes too long. For a watch, the timeout applies
only until the first position. Use `clearWatch(id)` to stop it.

With precise access and GPS enabled, a primary request that does not already use GPS directly
can start a temporary GPS listener after three seconds without a first fix. The primary listener
stays active. The temporary listener stops on a fix, cancellation or after twelve more seconds.

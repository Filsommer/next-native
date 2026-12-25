# Release builds, preview, OTA updates, phones

## Builds

```sh
npx next-native preview ios|android          # next build + next start on this Mac + a release app "<name> (preview)" beside the dev app
npx next-native run ios --release [--sim <udid> | --device]
npx next-native run android --release [--device <serial>]
npx next-native build ios --release --device # signed .app for the iPhone; build android --release [--aab]
npx next-native build ios --archive           # App Store .xcarchive + .ipa (below)
```

* Judge speed, scrolling and memory only on release builds (`preview` or `run --release`), on a phone when possible.
  Dev builds run the unminified dev bundle and the dev client.
* Name the app before the first release build, in `next-native.config.json`: `name`, `ios.bundleId`,
  `android.applicationId`. Set `serverUrl` for hosted pages and Server Actions. The default
  ids are `dev.nextnative.app` and the label the manifest's `short_name` / `name`, else "Next Native".
* What a release embeds: `bake` (`"shells"` default with a `serverUrl`: the launch route, the 404 page, loading states
  and every static shell / App Shell (a page with Suspense holes: its static part shows at the tap, offline too); a
  list adds complete pages (`["/about", "/help/[slug]"]`); `"launch"`: launch route, 404 and loading states only;
  `"all"`: every static page, the default without `serverUrl`, works offline; `"none"`).
  For offline files and static hosting see [client-only builds](client-only.md#bundled-files).
  Other pages come from `serverUrl`, prefetched as next/link does. The build prints what it embedded (and names each
  embedded `public/` image over 1 MB: images ship at full size). A launch route `next build` marks `ƒ` (it reads
  cookies, headers or search params) is not embedded. For a reliable offline start, embed a static public page
  and fetch private data in a client component.

## Offline launch

* For an unembedded launch route, a release tries the server first. Offline it can reuse a complete anonymous
  response for the same deployment and route. Send `Cache-Control: public, max-age=60, must-revalidate` to
  allow replay only while the response is under 60 seconds old. A positive `s-maxage` also qualifies.
  The shorter age limit wins. The runtime counts request time, `Age` and `Date`. Bare `public` gives no lifetime.
  Repeated or malformed limits prevent replay. If you send `Expires`, include `max-age` even with `s-maxage`.
* To allow another five minutes offline, send `Cache-Control: public, max-age=60, stale-if-error=300`.
  Only `stale-if-error` extends the deadline. `must-revalidate` or `proxy-revalidate` cancels that extension.
  `s-maxage` caps the total, including the extension. `stale-while-revalidate` adds no offline time.
* The runtime saves responses without `Vary` or with only the fixed launch fields `RSC`, `Next-Router-State-Tree`,
  `Next-Router-Prefetch`, `Next-Router-Segment-Prefetch` and `Next-Url` (case-insensitive). Any other field or `*`
  prevents saving, even if the value stays the same. Check for `Vary: Accept-Language` from localization and
  `Vary: Accept-Encoding` from compression. Older cache files need an online refresh.
* Cookies (except the runtime deployment pin), authorization, a fetch wrapper, `Set-Cookie`, `private`,
  `no-store` or `no-cache` prevent replay. Cookie changes invalidate the saved page and pending writes,
  including sign-out on another route. Without a usable page, the app shows "Could not load …" with "Try again"
  and retries when connectivity returns. There is no opt-in for private replay. Test offline after sign-out
  and after switching accounts.
* `launchSnapshot: true` can show the last render of the launch route's client components on the
  next cold launch until JS renders again. Default false. Leave it off for sensitive client UI. This separate
  setting does not enable private server response replay.

## Build messages

* On the first `dev`, `run` or `build` that needs a native runtime, the CLI looks for a matching
  release asset pinned by core's `prebuilt.json`. It checks SHA-256 before extraction and caches it in
  `.cache/next-native/prebuilt/<version>/` under your home directory. iOS requires the same Xcode build and a matching slice.
  On failure, read the source fallback reason. The first compile can take several minutes.
* Set `NN_PREBUILT_BASE_URL` to a mirror root containing `v<version>/` (including `file://`).
  Use `NN_PREBUILT_OFFLINE=1` to skip HTTP requests for runtimes or `NN_PREBUILT=0` to force source.
  Android may still need separate downloads such as Hermes. Long steps report elapsed time every 20 seconds.
* “No serverUrl configured” means the build relies on embedded pages, skips OTA updates
  and creates no signing key. Check your config if you expected a hosted app.
* Automatic OTA key setup requires `serverUrl`, an omitted `updates.publicKeys` and no `NN_OTA_NO_KEYGEN`.
  An explicit empty list skips setup. Run `npx next-native ota keygen` to add a key before building.

## Store releases (docs/guides/store-release.md)

* Raise `build` in next-native.config.json for every upload (both stores refuse a build number they have seen).
* **Signed deployments before the first store build** (docs/guides/ota-signing.md): release apps adopt only deployments
  signed with `updates.publicKeys`. Tell the user, before shipping: the private key (`~/.next-native/keys/<id>.key`,
  made by `ota keygen` or automatic setup) goes on the host as `NN_OTA_SIGNING_KEY` (Vercel: Sensitive,
  Production only; they copy it with `pbcopy < <file>`: never print, paste or commit it yourself), then a redeploy; they
  back it up (a lost key = a store update). The key has two jobs: it signs every deploy, and next-native derives Next's
  Server Actions key from it (forms and actions keep working in installed apps across deploys): one secret, on the
  host; an explicit `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` still wins. `npx next-native doctor` "Updates over the air" verifies the production
  server's deployment; release `build ios|android` stops on an unsigned one with the fix. `--allow-unsigned-server`
  only when the user accepts that the app will not update over the air until the server is signed.
* Both store builds stop before building when `serverUrl` is not `https://` (none at all is fine; no `android.cleartextHosts` in the AAB, no
  `NN_TEST_HOOKS` in the archive): a server on the LAN is what `preview` is for.
* iOS: `npx next-native build ios --archive` → `.next-native/ios/build/archive/<Name>.xcarchive` + `export/<Name>.ipa`
  (`--no-export`: the archive only). Every iOS build carries `PrivacyInfo.xcprivacy` (the runtime's required-reason
  APIs + your `ios.privacy`) and `ITSAppUsesNonExemptEncryption` = false (`ios.usesNonExemptEncryption: true` if the
  app ships its own cryptography). The export needs Xcode signed in to the team (Admin / App Manager role): when it
  cannot sign, the CLI prints xcodebuild's message and the steps; the user fixes the account, then rerun.
* Android: `NN_KEYSTORE_PASS=… npx next-native build android --release --aab` → `.next-native/android/build/release/<Name>.aab`
  + the APK, signed with `android.signing` (`{ keystore, alias }`; passwords only from `NN_KEYSTORE_PASS` /
  `NN_KEY_PASS`). Without a key the APK is debug-signed and the AAB unsigned (Play refuses it).
* The CLI never uploads: the user uploads (Transporter / Xcode Organizer; Play Console) and owns accounts, keys,
  listings, App Privacy / Data safety answers and review. Never create keys or accounts for them.

## Remote previews

For a review deployment, use a separate debug build and a fixed, trusted URL.
`NEXT_NATIVE_SERVER_URL` overrides `serverUrl` at build time. Test a Server Action and a signed
update separately. Access to a protected page does not guarantee access to update files.
Moving the URL to another deployment can invalidate action IDs. Keep preview credentials out of the app.

## New OS releases

Test the shipped binary on the new OS, then test a rebuild. The OS can change keyboards, system
sheets, gestures, text and WebView behavior. A rebuild can also enable new SDK defaults. Check Back,
insets, dialog focus, permission changes and a cold launch on the oldest supported and new OS versions.

* iOS deployment target (`ios.minIOS`, default 17.0) controls installation. Guard newer APIs with
  availability checks. Test the actual linked SDK.
* Android `android.minSdk` defaults to 29. `NN_TARGET_SDK` defaults to 36 and controls compatibility
  behavior. `NN_COMPILE_SDK` selects build symbols. With minor SDK discovery, compilation follows the
  target unless explicitly set. An integer tries the exact platform, then `.0`, then the highest available
  numeric minor of that major. Pin a minor for an exact match. Check the packaged manifest.
* A new native API needs a new binary. For an unwrapped control use an [app override](device-and-native-code.md#native-overrides)
  with a fallback. Guard code delivered over the air for older binaries.

## Updates by deployment

Read [Updates](updates.md) for signing, startup policy, store gates, deferral and your own UI.
Keep the signing key on the build host and back it up. See `docs/guides/updates.md` for the release checklist.

For a [static export](client-only.md#release-updates-for-modes-2-and-3), sign the manifests during
`next build`, check them with `npx next-native ota verify` and upload all of `out/`. Release apps
require a signature from a key they trust.

On a Next server, `NN_OTA_SIGNING_KEY` in the
host's environment also keeps Server Action ids stable: Server Action ids are hashed with Next's key, which `next build`
rotates after 14 days and on a cache-less build (a deploy then answers installed apps' actions 409 until they adopt it),
and `withNextNative` derives that key (`NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`) from the signing key when it is unset; a
release build on the Mac derives the same from the key store. Replacing the signing key changes every id once
(`doctor`'s "Production secrets" row says `!` while neither key is here).
The key stops only that global rotation: renaming or moving an action, or changing which arguments it reads, still
changes its id; a host's deployment (skew) protection, such as Vercel's Skew Protection, covers that within its window
(docs/guides/existing-app.md#server-actions-across-deploys). Any host that runs Next 16 works (`docs/guides/hosting.md`): `serverUrl` https; standalone output copies
`.next/static` and `public/` beside `server.js`; a proxy passes `Host` / `X-Forwarded-Host` on (else Server Actions
fail) and does not buffer (streaming); a CDN keys on the query string and is purged per deploy; several instances
need `deploymentId` and every deployment's static files; Cloudflare (OpenNext): Cache Components apps need its PR
1318 build, and no APNs sends from a Worker. Details: the docs/REFERENCE.md, "Updates by deployment (OTA)".

## Phones

* A release build on a phone against this Mac: `npx next-native preview ios --device` (or `preview android`): one `next
  build`, `next start`, the release app. By hand: `serverUrl` (or `NEXT_NATIVE_SERVER_URL`) =
  `http://<the Mac's LAN address>:<port>`, `next build`, `next start -H 0.0.0.0 -p <port>`, then `npx next-native run ios
  --release --device --skip-next-build` (without the flag `run` builds Next again under the running server). "Could
  not load" names the fix: Local Network access (iOS Settings › Privacy & Security › Local Network), "Nothing answers"
  (`-H 0.0.0.0`, same Wi-Fi), Android plain HTTP (`android.cleartextHosts`), "runs deployment X and this app Y"
  (restart `next start` after each `next build`; `next-native build` warns when the server runs another build or next dev).
* iPhone: `npx next-native dev ios --device` / `run ios --release --device`. Needs Xcode signed in to an Apple account
  (`ios.teamId`, else the team with registered devices), the phone unlocked, Developer Mode on; `dev --device` asks for
  Local Network access once (the phone loads pages from the Mac's LAN address). `doctor` prints the fix for each
  signing failure.
* Android phone: USB debugging on, "Allow USB debugging?" accepted; `--device` (the one online) or `--device <serial>`.

# Client-only apps (no Next server, like Expo)

React runs on the phone and client components fetch data from other servers. See
`docs/guides/client-only.md` and `examples/client-only` in the next-native repository.

## Three modes

| | 1. No server | 2. Static export on any host | 3. Next server |
|---|---|---|---|
| next.config | as usual (`output: "export"` optional) | `output: "export"` | as usual |
| next-native.config.json | no `serverUrl` (`bake` defaults to `"all"`) | `serverUrl` = the static host, `"bake": "all"` | `serverUrl` = the Next host |
| Updates | App Store / Play only | signed OTA updates from `out/` | signed OTA updates from the Next server |
| Offline | every static page | every static page with `"bake": "all"` | the baked pages |

* Mode 1 embeds every static page in the release build. Live data still needs a connection.
* Mode 2 uses an HTTPS static host. With a `serverUrl` the default is `"shells"` on both platforms.
  Keep `"bake": "all"` to include every static page in the binary and each update. Give every build
  a distinct ID, including when you set `deploymentId` (`NEXT_DEPLOYMENT_ID`).

## Release updates for modes 2 and 3

Release apps reject unsigned manifests. At least one signature must match a key in the installed app’s
`updates.publicKeys`.

1. Before the first store build, run `npx next-native ota keygen` once for a new app.
   Commit `updates.publicKeys` in `next-native.config.json` so the store apps trust that key.
   Back up the private key separately.
2. Run `next build` with `withNextNative` and the matching private key in the local key store or
   the production CI secret `NN_OTA_SIGNING_KEY`. Never publish the private key.
3. Run `npx next-native ota verify` for both platforms before deploying. For mode 2 upload all of
   `out/`, including the launch route's `.txt` and `_next/static/nn/`, to `serverUrl`.
   Use the same public keys when building the store apps.

By default the app checks at cold launch and after more than 30 minutes in the background.
A compatible update can take effect during that launch or later. See [release signing](releases.md)
and [update timing](updates.md#configure-next-nativeconfigjson).

## Not available without a server

* Request-time Server Components: `cookies()`, `headers()`, `searchParams` / `connection()` in server code. Server
  components run once, at `next build`.
* Server Actions: an export build fails ("Server Actions are not supported with static export"); without an export a
  call rejects with `TypeError: Failed to fetch` (log: "Server Actions need a server").
* Route handlers (except a `GET` with `export const dynamic = "force-static"`, written as a file), `proxy.ts`,
  next.config `rewrites` / `redirects` / `headers`, ISR (`revalidate`), draft mode, intercepting routes, next/image
  optimisation (`images: { unoptimized: true }` or a plain `<img>`). Next's list:
  `node_modules/next/dist/docs/app/guides/static-exports.md` § Unsupported Features.
* Dynamic routes: `generateStaticParams()` + `export const dynamicParams = false`; ids known only at run time go in the
  query (`useSearchParams()`) or client state.

## Bundled files

For a release with **no `serverUrl` and `bake: "all"`** (mode 1), keep root-relative URLs
in the baked page or shipped JavaScript. Include the site's `basePath` in raw URLs when set.
The build looks for references, so a file merely present in `public/` can be absent offline.

* **Open** a text document with `<a href="/docs/help.md">Help</a>`. The viewer opens over
  the page. It keeps content inside rounded sheet corners on iOS and clear of system bars
  and cutouts on Android. You don't need to pad the document for the viewer.
* **Share** the actual file with `<a href="/data/items.csv" download="items.csv">Export</a>`.
  The system share sheet lets the user choose a destination. With no suggested name the
  runtime uses the last path component.
* **Read** it in a native Client Component with `await fetch("/data/items.csv")`.
  Local GET and HEAD match by path, ignoring query and fragment. A hit returns 200 with
  the file length and a type inferred from the extension. HEAD omits the body.
* **Generate** data at build time with a GET Route Handler and `export const dynamic = "force-static"`.
  The compiler copies referenced, prerendered 200 bodies without timed revalidation.
  It skips redirects, errors and root metadata icon paths such as `/icon.svg`. It can
  include a referenced nested icon such as `/feed/icon.svg` alongside `/feed` and `/feed/latest`.
  A public file takes precedence at the same path. The app doesn't replay custom headers
  or run handler code on the phone.

### Media discovery

The offline scan includes native client bundles and web island chunks. It finds static image
imports in emitted JS, prerendered content and inline styles. For computed public media URLs,
keep the directory and extension literal, as in `"/photos/" + id + "-small.webp"`.
A callback can see a later assignment to a filename, so the build can include several files.
Matching stays within that directory. Referenced SVG and XML files can pull in local assets too.

Computed filenames cover AVIF, GIF, JPEG, PNG, SVG, WebP, M4A, MOV, MP3, MP4, OGG, WAV and WebM.
For root-level files, computed directories, other formats and URLs supplied by an API, use
a literal URL map in code that ships. Check bundle size and test the release offline, including
an image used only after a tap. Hosted builds don't do this extra offline scan.

## Data

* Use absolute URLs for remote APIs. A relative path cannot reach a live backend in mode 1.
* CORS is not enforced natively (`runtime/web/fetch.js`); the web build in a browser still needs the API's CORS for the
  site's origin, or a proxy.
* Everything in the binary is public (`NEXT_PUBLIC_*` is compiled in): secret keys need a server.
* SWR / TanStack Query run natively; their caches live in memory: persist with `localStorage` / IndexedDB,
  `@next-native/core/secure-store` for tokens.

## Porting an Expo app this way (after porting-from-expo.md)

1. Screens are `'use client'` pages, or server pages that only pass params to a client component.
2. Every dynamic route: `generateStaticParams` + `dynamicParams = false`.
3. `+api` routes: call the backend the Expo app already used (or keep a server: mode 3).
4. Data code copied as is with absolute URLs; `EXPO_PUBLIC_*` → `NEXT_PUBLIC_*`; AsyncStorage → `localStorage`;
   expo-secure-store → `@next-native/core/secure-store`.
5. Omit `serverUrl` for mode 1. For mode 2, set `output: "export"` in Next config, set `serverUrl` and
   `"bake": "all"` in the native config and [sign the export](#release-updates-for-modes-2-and-3).
6. Check a release build on the simulator / emulator with every local server stopped: each screen opens, data loads,
   airplane mode shows the app's own error states.
7. Shipping the web build too: check the API's CORS from the site's origin.

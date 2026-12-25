# Offline build checks

[Choose a deployment](../pages/hosting.md). With a `serverUrl` the default is `"shells"`.

## Three ways to ship

| | 1. No server | 2. Static export on any host | 3. A Next server |
|---|---|---|---|
| next.config | as usual (`output: "export"` optional) | `output: "export"` | as usual |
| `next-native.config.json` | no `serverUrl` (`bake` defaults to `"all"`) | `"serverUrl": "https://<static host>"`, `"bake": "all"` | `"serverUrl": "https://<your Next host>"` |
| What runs where | everything in the app; Server Components ran once, at `next build` | the same, plus `out/` on a static host (S3, Cloudflare Pages, Netlify, GitHub Pages, nginx) | Server Components per request, Server Actions, route handlers, proxy, ISR |
| Offline | every static page | every static page with `"bake": "all"` | the pages the build embeds (`bake`) |
| Updates | App Store / Play only | signed OTA updates from `out/` | signed OTA updates from the Next server |
| The web version | optional | the same `out/` is the website | the Next app |

Offline pages still need a connection for live data. Choose a [Next server](hosting.md) for request-time rendering
or Server Actions.

## Release updates for modes 2 and 3

Release apps reject unsigned manifests. At least one signature must match a key in the installed app’s
`updates.publicKeys`. Set up [OTA signing](ota-signing.md) before the first store build.

1. For a new app, run `npx next-native ota keygen` once. Commit `updates.publicKeys` in
   `next-native.config.json` so the store binary trusts that key. Back up the private key separately.
2. Run `next build` with `withNextNative` and the matching private key on the build machine.
   The local key store works automatically. In production CI, set the secret `NN_OTA_SIGNING_KEY`.
   Keep the private key out of the repository and the published files.
3. Run `npx next-native ota verify` after each build. Check both platforms before uploading the export
   or deploying the Next server. Use the same public keys when building the store apps.

The app checks at cold launch and after more than 30 minutes in the background by default.
A compatible update can take effect during that launch or later, depending on download time and user activity.
See [update timing and when a new binary is required](updates.md).

In mode 1, reference a literal path such as `fetch("/data/items.csv")` for `public/data/items.csv`. Rebuild after edits. Check [bundled files](../../packages/next-native/skill/next-native/references/client-only.md#bundled-files) when constructing URLs dynamically. Enumerate static routes with `generateStaticParams`. Use absolute URLs for remote data and allow the website’s origin for browser requests. In mode 2, give each build a fresh deployment ID and preserve the `?dpl=` query on static assets.

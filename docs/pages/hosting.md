# Hosting

Your app can share the same Next.js server as your website, wherever you host it. Point the app at that address in `next-native.config.json`:

```json
{ "serverUrl": "https://notes.example.com" }
```

Released builds load pages and submit forms to this URL, while development builds talk to your computer instead.

Next, [set up signing](updates.md#set-up-signing) so released apps accept your deployments.

## Can I skip the server?

Yes, if your pages don’t read cookies on the server or call Server Actions. Leave out `serverUrl`, and your pages bundle straight into the app and work offline, while Client Components can still fetch live data from your own API.

Because those pages ship inside the download everyone receives, never put personal data in them.

## Host it yourself

Set `output: "standalone"` in your Next.js config and copy `public/` and `.next/static/` beside `server.js`, the same as any [self-hosted Next.js app](https://nextjs.org/docs/app/guides/self-hosting). Turn off response buffering in your proxy so slow pages can stream.

If you cache responses, include the query string in the cache key and clear the cache on each deploy.

## Hosts we’ve tested

Any host that runs Next.js should work, and we’ve tested these three with real apps:

- **Vercel** needs no extra setup beyond adding `NN_OTA_SIGNING_KEY` to your production environment variables.
- **Railway** runs your app as a Node server. See [Railway](hosting.md#railway) below.
- **Cloudflare Workers** runs Next.js through OpenNext. See [Cloudflare Workers](hosting.md#cloudflare-workers) below.

## Railway

1. Create a service, [add a public domain](https://docs.railway.com/networking/public-networking) and set it as your `serverUrl`.
2. Add `output: "standalone"` to your Next.js config and put `NN_OTA_SIGNING_KEY` in the service’s variables.
3. Copy `public/` and `.next/static/` beside the generated `server.js`.
4. Set `HOSTNAME=0.0.0.0` and start it with `node server.js`.

In a monorepo, `server.js` sits deeper inside `.next/standalone` in your app’s folder, so copy the two folders there instead.

If Railway puts the service to sleep, the first request takes longer to answer.

## Cloudflare Workers

Follow [OpenNext’s setup](https://opennext.js.org/cloudflare/get-started) and keep `withNextNative` in your Next.js config. We tested Next.js 16.5.3 with `@opennextjs/cloudflare` 1.21.2.

If your pages only change on deploy, configure OpenNext’s read-only cache in `open-next.config.ts`:

```ts
import { defineCloudflareConfig } from "@opennextjs/cloudflare"
import cache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache"

export default defineCloudflareConfig({ incrementalCache: cache })
```

Keep `enableCacheInterception` off so streamed pages don’t stall, and set `NN_OTA_SIGNING_KEY` in your build environment.

Workers can’t write files, so store user changes in a database. They also can’t send push notifications to iPhones.

### A page fails on reload

With Cache Components, a dynamic page omitted from `generateStaticParams` can throw a 500 error on the second open. If that happens, remove `generateStaticParams` on that page and read `params` inside `<Suspense>`. If a shared menu calls `usePathname()`, wrap it in `<Suspense>` too.

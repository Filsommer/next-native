[![next-native: your Next.js app, made native. A pixel fox beside the headline](.github/banner.png)](https://next-native.vercel.app)

# next-native

**One Next.js app, native on iOS and Android too.** Your pages become real UIKit and Android views. You keep your
components, your Tailwind and your Server Components. Deploy, and installed apps update over the air.

[Website](https://next-native.vercel.app) · [Quick start](docs/pages/quick-start.md) · [What doesn’t work](docs/pages/limits.md)

![One Next.js app on a desktop browser, an Android phone and an iPad. Tabs, scrolling, likes and comments work on all three](.github/demo.webp)

## Try it

```sh
npx @next-native/core create my-app
cd my-app
npx next-native dev ios   # or npx next-native dev android
```

This makes a normal Next.js app with the official `create-next-app` and sets it up. Already have an app?
Run `npm install @next-native/core`, then `npx next-native init`. See [existing apps](docs/guides/existing-app.md).
To start with a specific verified Next.js version, run `npx create-next-app@16.5.0 my-app --yes --use-npm`,
then follow the existing app steps in `my-app`.

You need Node 20.19+ or 22.12+. You can build Android apps on macOS, Windows and Linux with Android Studio. iOS apps need a
Mac with Xcode 26 or 27. `npx next-native doctor` tells you what is missing. Supported versions: Next.js `>=16.4.5 <16.6` with the App
Router, and React `^19.3`.

## Good for

If your app is mostly screens of data, it fits. If you already have a Next.js product, it fits best.

* **SaaS and dashboards**: give customers an app with the pages and login you already have
* **Shops**: catalogue, cart, order tracking and push notifications
* **Bookings and memberships**: gyms, clinics, restaurants, clubs
* **Social and community**: feeds, profiles, comments and messages, like [Moments](examples/moments/README.md) and [Timeline](examples/timeline/README.md)
* **Finance**: portfolios, spending and bills
* **News, courses and docs**: pages you already publish
* **AI chat**: answers that stream from your server
* **Internal tools**: approvals, inventory and field work

## Not for

* **Games, AR, pro camera or video apps, watch and CarPlay apps.** Use native code or a game engine.
* **Apps where every MB and millisecond counts.** Fully native apps stay smaller and faster.
* **The Pages Router, or existing React Native code.** next-native runs the App Router.

Parts that need a full browser, such as a canvas or a rich text editor, run in a WebView inside the native screen.
We call that a **web island**. See [what doesn’t work](docs/pages/limits.md).

## The numbers

Halo is a portfolio tracker we built several times to compare. Real phones, release builds, 21 December 2026.

| | next-native | Expo 58 | Fully native |
|---|---:|---:|---:|
| Memory after launch, iPhone 17 Pro | 38.8 MiB | 75.5 MiB | 22.3 MiB (UIKit) |
| App download, Redmi 15C | 7.98 MB | 15.85 MB | 1.68 MB (Compose) |
| Tap to open Holdings, Redmi 15C | 598 ms | **216 ms** | 133 ms (Compose) |
| Reopen from background, iPhone 17 Pro | 20.9 ms | **14.5 ms** | 18.4 ms (UIKit) |

So it uses less memory and downloads smaller than Expo, but Expo is faster in some taps, and fully native wins on size.
The method and every other result are [on the website](https://next-native.vercel.app/#how-we-measured).

## How your app runs

Next.js still runs your Server Components on your server. The app reads the result and builds native views, using your
CSS for the layout. Client Components run on the phone, in JavaScriptCore on iOS and Hermes on Android. The goal is to
match Chrome [except where native is better](packages/next-native/skill/next-native/SKILL.md#browser-and-native-behavior), such as tab bars, sheets and going back.

Building with an AI agent? `init` links the [next-native skill](packages/next-native/skill/next-native/SKILL.md), so it knows the commands and rules.

## What stays native

See how the [Follow button](packages/next-native/skill/next-native/references/styling.md#minimal-magic)
shares React and CSS across platforms and adds a haptic on supported phones.

[Emotion, styled-components and static JSS](packages/next-native/skill/next-native/references/styling.md#css-in-js)
can supply native styles. A widget that needs the DOM may still use a web island.
A [release without a server](packages/next-native/skill/next-native/references/client-only.md#bundled-files)
can open, share and fetch bundled documents offline. Live data still needs a connection.

## Phones, tablets and foldables

Start with the phone layout. Use `tablet:` and `foldable:` for device-specific styles, or `ios:tablet:` just for iPad.

```tsx
<nav className="flex flex-col tablet:flex-row foldable:gap-4 ios:tablet:px-6" />
```

For separate components, read `kind` and `posture` with [`useDevice()`](docs/pages/devices.md) in a Client Component.

## When a component doesn’t work natively

To [use the web version of a component](docs/pages/troubleshooting.md), put `"use web"` after `"use client"` in its file.
For example, to put just the editor in a WebView, set this in `next-native.config.json`.

```json
{ "dom": { "web": ["./app/Editor.tsx"] } }
```

Use `dom.web` to always use the WebView, or `dom.webOnError` to retry a failed first render.
For a native replacement, add `Editor.native.tsx`. With `serverUrl` set, you can also open a whole route in the browser.

## Hosting

We tested live deployments on [Vercel and Cloudflare Workers with OpenNext](docs/pages/hosting.md) on 21 December 2026.
With OpenNext 1.21.2 and a read-only cache, some dynamic pages [return 500 on reload](docs/pages/hosting.md#a-page-fails-on-reload).

## React libraries

**148 of 150** examples matched Chrome on both the iPhone 17 Pro simulator and a budget Android phone (Redmi). **101** ran natively and **47** used a WebView.

We tested one interaction per package. See the [production library checks](docs/pages/libraries.md) for the full list and limitations.

## More setup

For [push notifications](packages/push/README.md), install matching versions with
`npm install --save-exact @next-native/core @next-native/push` and rebuild your app.
To try both from source, also run `npm pack -w packages/push` at the repository root and
install the two generated tarballs together.

With a release that includes checksums, the first native build downloads and verifies only the
[matching runtime](docs/guides/existing-app.md#prebuilt-runtimes). Apps share the cache by core version.
If unavailable, the CLI builds from source. Set `NN_PREBUILT=0` to force source builds.

Wait for `shell connected`, then run `npx next-native inspect` in another terminal.
Look for `nn-web` on the screen you care about. The source check can miss web islands.
After adding, moving or deleting a page, stop and rerun the same dev command.

To keep the website at `/` and start the app at sign-in, [set the first screen](docs/guides/web-and-app.md#choose-the-first-screen).

> **Preview.** Test [offline launch](packages/next-native/skill/next-native/references/releases.md#offline-launch) after sign-out and account changes. Private launch pages need the network.
> Keep `launchSnapshot` off for sensitive client UI. For [signed updates](packages/next-native/skill/next-native/references/updates.md),
> configure `serverUrl`. User input can defer an update.

## How it works

Use CSS for appearance and motion. See [native behavior and migration](packages/next-native/skill/next-native/references/native-options.md)
for lists, refresh, controls, overlays, haptics, tabs and Back.
For slow feeds, see [rendering and update costs](packages/next-native/skill/next-native/references/performance.md).

* [Navigation](packages/next-native/skill/next-native/references/navigation.md) · [Updates](packages/next-native/skill/next-native/references/updates.md) · [Presentation](packages/next-native/skill/next-native/references/presentation.md)
* [Styling](packages/next-native/skill/next-native/references/styling.md) · [Animations](packages/next-native/skill/next-native/references/animations.md) · [Streaming](packages/next-native/skill/next-native/references/routes.md#streaming)
* [Server Actions](packages/next-native/skill/next-native/references/routes.md#server-actions) · [Layouts](packages/next-native/skill/next-native/references/routes.md#layouts) · [Native overrides](packages/next-native/skill/next-native/references/device-and-native-code.md#native-overrides)
* [Web APIs](packages/next-native/skill/next-native/references/web-apis.md) · [Push notifications](packages/next-native/skill/next-native/references/push.md) · [Web islands](packages/next-native/skill/next-native/references/writing-code.md#web-islands)

## Documentation

See the [platform mapping](docs/HOW-IT-MAPS.md) for the controls behind the markup and the
[reference](docs/REFERENCE.md) for implementation details.

### Guides

* [Anchor positioning checks](docs/guides/anchor-positioning.md)
* [Offline build checks](docs/guides/client-only.md)
* [Installation diagnostics](docs/guides/existing-app.md)
* [Deployment checks](docs/guides/hosting.md)
* [Moving native behavior out of CSS](docs/guides/native-api-migration.md)
* [Native control checks](docs/guides/native-look.md)
* [Signing checks](docs/guides/ota-signing.md)
* [Passkey regression checks](docs/guides/passkeys.md)
* [Push delivery checks](docs/guides/push.md)
* [Reorder regression checks](docs/guides/reorder.md)
* [Secure storage checks](docs/guides/secure-store.md)
* [Apple sign-in checks](docs/guides/sign-in-with-apple.md)
* [Google callback checks](docs/guides/sign-in-with-google.md)
* [A new app](docs/guides/starter.md)
* [Store build checks](docs/guides/store-release.md)
* [Link association checks](docs/guides/universal-links.md)
* [Update regression checks](docs/guides/updates.md)
* [Web and app routing](docs/guides/web-and-app.md)

## Repository

```
packages/next-native/     the framework (@next-native/core): CLI, compiler, the Swift runtime (ios/) and its Kotlin twin (android/)
packages/push/            @next-native/push: push notifications (client + a self-hosted APNs / FCM sender)
packages/next-native/skill/   the agent skill `init` links into an app
examples/shop/            a shop built with shadcn/ui: tabs, sheets, search, a cart
examples/client-only/     a static export (`output: "export"`) app with client-side data
examples/timeline/        an offline social feed with swipeable topics, drafts and bookmarks
examples/moments/         a photo feed with stories, video clips and local conversations
docs/                     user docs and guides
```

See [Timeline](examples/timeline/README.md) and [Moments](examples/moments/README.md) for web, iOS and Android instructions.
Their media credits and licenses are listed in [Timeline photo sources](examples/timeline/photo-sources.md) and [Moments credits](examples/moments/CREDITS.md).

The separate **next-native-benchmarks** repository contains results and scripts for comparing Halo with Expo,
SwiftUI, UIKit and Compose. Rebuilding the next-native version requires Halo’s source, which this export excludes.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md). Everyone taking part follows the
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)

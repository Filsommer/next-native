[![next-native: your Next.js app, made native. A pixel fox beside the headline](.github/banner.png)](https://next-native.vercel.app)

# next-native

**One Next.js app, native on iOS and Android too.** Your pages become real UIKit and Android views. You keep your
components, your Tailwind and your Server Components. Deploy, and installed apps update over the air.

[Website](https://next-native.vercel.app) · [Quick start](docs/pages/quick-start.md) · [What doesn’t work](docs/pages/limits.md)

## Try it

```sh
npx @next-native/core create my-app
cd my-app
npx next-native dev ios   # or npx next-native dev android
```

This makes a normal Next.js app with the official `create-next-app` and adds next-native. The website still runs with
`npm run dev`, as always.

**Already have a Next.js app?** Run `npm install @next-native/core`, then `npx next-native init`. See
[existing apps](docs/pages/quick-start.md#existing-app).

**You need:**

* Node 20.19+ or 22.12+, Next.js `>=16.4.5 <16.6` with the App Router, and React `^19.3`. To start on the newest Next.js
  version we tested, use `npx create-next-app@16.5.0 my-app`.
* For Android: Android Studio on macOS, Windows or Linux
* For iPhone and iPad: a Mac with Xcode 26 or 27

`npx next-native doctor` tells you what is missing.

**Using an AI agent?** `init` also adds [our skill](packages/next-native/skill/next-native/SKILL.md), so your agent knows the commands and rules.

## Good for

If your app is mostly screens of data, it fits. If you already have a Next.js product, it fits best.

* **SaaS and dashboards**: give customers an app with the pages and login you already have
* **Shops**: catalogue, cart, order tracking and push notifications, like [Shop](examples/shop/README.md)
* **Bookings and memberships**: gyms, clinics, restaurants and clubs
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
| App download, Redmi 15C | 7.98 MB | 15.85 MB | |
| Tap to open Holdings, Redmi 15C | 598 ms | **216 ms** | 133 ms (Compose) |
| Reopen from background, iPhone 17 Pro | 20.9 ms | **14.5 ms** | 18.4 ms (UIKit) |

So it uses less memory and downloads smaller than Expo, but Expo is faster in some taps, and fully native wins on size.
The method and every other result are [on the website](https://next-native.vercel.app/#how-we-measured).

## How it works

Next.js still runs your Server Components on your server. The app reads the result and builds native views, using your
CSS for the layout. Client Components run on the phone, in JavaScriptCore on iOS and Hermes on Android. Your website
doesn’t change.

The goal is to match Chrome [except where native is better](packages/next-native/skill/next-native/SKILL.md#browser-and-native-behavior),
such as tab bars, sheets and going back. [More on how it works](docs/pages/how-it-works.md).

## React libraries

**148 of 150** examples matched Chrome on both the iPhone 17 Pro simulator and a budget Android phone (Redmi). **101** ran natively and **47** used a WebView.

We tested one interaction per package. See the [production library checks](docs/pages/libraries.md) for the full list and limitations.

## When a component needs a browser

Put it in its own file with `"use web"` at the top. Only that part runs in a WebView. The rest of the screen stays native,
and your website doesn’t change.

```tsx
"use client"
"use web"
```

You can also write a native version: add `Chart.native.tsx` next to `Chart.tsx`, and only the app uses it.
See [troubleshooting](docs/pages/troubleshooting.md).

## Phones, tablets and foldables

Start with the phone layout. Use `tablet:` and `foldable:` for other devices, or `ios:tablet:` just for iPad.

```tsx
<nav className="flex flex-col tablet:flex-row foldable:gap-4 ios:tablet:px-6" />
```

If a device needs a different component, use [`useDevice()`](docs/pages/devices.md).

## Hosting and updates

The app uses the same server as your website, so there is nothing extra to host. We tested Vercel, Railway and Cloudflare
Workers. On Cloudflare, some dynamic pages can [fail on reload](docs/pages/hosting.md#a-page-fails-on-reload). A static app can also
[ship without a server](docs/pages/hosting.md#can-i-skip-the-server).

When you deploy, installed apps get the new pages, styles and JavaScript [over the air](docs/pages/updates.md). Set up signing
before your first store release. Changes to native code still need a new store release.

If your first screen shows private data, test [starting offline](packages/next-native/skill/next-native/references/releases.md#offline-launch)
after signing out and switching accounts.

## Documentation

* **Start:** [Quick start](docs/pages/quick-start.md) · [Commands](docs/pages/commands.md) · [Configuration](docs/pages/config.md) · [AI agents](docs/pages/agents.md)
* **Build:** [Navigation](docs/pages/navigation.md) · [Tab bar](docs/pages/tab-bar.md) · [Styling](docs/pages/styling.md) · [Animations](docs/pages/animations.md) · [Forms](docs/pages/forms.md) · [Lists](docs/pages/lists.md) · [Dialogs and sheets](docs/pages/presentation.md) · [shadcn/ui](docs/pages/shadcn.md)
* **Native features:** [Controls](docs/pages/native-controls.md) · [Haptics](docs/pages/haptics.md) · [Camera, location and files](docs/pages/device-apis.md) · [Sign-in](docs/pages/sign-in.md) · [Push notifications](docs/pages/push.md) · [Swift and Kotlin](docs/pages/native-code.md)
* **Ship:** [Hosting](docs/pages/hosting.md) · [Updates](docs/pages/updates.md) · [App Store and Google Play](docs/pages/stores.md)
* **Look up:** [Libraries](docs/pages/libraries.md) · [What doesn’t work](docs/pages/limits.md) · [Troubleshooting](docs/pages/troubleshooting.md) · [Reference](docs/REFERENCE.md)

## Repository

```
packages/next-native/   @next-native/core: the CLI, the compiler and the iOS and Android runtimes
packages/push/          @next-native/push: push notifications from your own server
examples/shop/          a shop built with shadcn/ui
examples/timeline/      a social feed that works offline
examples/moments/       a photo feed with stories and messages
examples/client-only/   an app without a server
docs/                   docs and guides
```

The comparisons with Expo, SwiftUI, UIKit and Compose are in
[next-native-benchmarks](https://github.com/Filsommer/next-native-benchmarks).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) for security issues, and our [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE)

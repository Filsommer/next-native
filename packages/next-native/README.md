# next-native

Run a Next.js App Router project as a native iOS and Android app while keeping your website as it is.
Next.js still runs Server Components on your server. The app turns the result into real UIKit views
on iOS and Android Views using your CSS, and runs Client Components in JavaScriptCore on iOS and
Hermes on Android. Components that need a full browser DOM run inside a **web island** (a WebView
embedded in the native screen) or a native override.

The goal is Chrome behavior [except where deliberately native](skill/next-native/SKILL.md#browser-and-native-behavior),
such as tab bars, sheets and back navigation. Check [compatibility](../../docs/COMPAT.md) and
[known limits](../../docs/LIMITS.md) to see what works natively. If you use an AI coding agent, this
package ships the [next-native skill](skill/next-native/SKILL.md) in
`node_modules/@next-native/core/skill/next-native/` with commands, config and examples.

## Quick start

To start a new app:

```sh
npx @next-native/core create my-app
cd my-app
npx next-native dev ios   # or npx next-native dev android
```

`create` runs the official `create-next-app`, installs `@next-native/core` and runs `init`. On the
default TypeScript and Tailwind starter, it also replaces the first page and adds `/hello` and a
photo picker, all in plain Next.js code. Any `create-next-app` options you pass after the folder
name pass through. To pin the latest verified Next.js release directly, run
`npx create-next-app@16.5.0 my-app --yes --use-npm`, then follow the existing-app steps below in
`my-app`.

## Requirements

- **Node.js**: 20.19+ or 22.12+ (22.13+ if you use `@next-native/push`'s built-in SQLite store).
- **Next.js and React**: Next.js `>=16.4.5 <16.6` with the App Router (16.4.6 and 16.5.0 verified;
  stay in range with `next@~16.5.0`) and React `^19.3`. If you are on Next 15, read the
  [upgrade guide](../../docs/guides/existing-app.md#upgrade-to-next-16) before running
  `npx @next/codemod@latest upgrade 16.5 --skip-adoption`.
- **iOS**: a Mac with Xcode 26 or 27. Default minimum is iOS 17.
- **Android** (macOS, Windows and Linux): Android Studio with SDK Platform 36,
  Build Tools 36, Platform Tools and NDK 27.1.12297006, or `ANDROID_HOME` with JDK 17 and `kotlinc`.
  Default minimum is Android 10 (API 29). See [Quick start](../../docs/pages/quick-start.md),
  [Android on Linux](../../docs/guides/existing-app.md#android-on-linux) and
  [Android on Windows](../../docs/guides/existing-app.md#android-on-windows).

## Install (an existing app)

In an [existing Next.js App Router project](../../docs/guides/existing-app.md), install the package,
wire up your config and start a dev session (see the [Quick start](../../docs/pages/quick-start.md)
for both platforms):

```sh
npm install @next-native/core
npx next-native init
npx next-native doctor
npx next-native check
npx next-native dev ios   # or npx next-native dev android
```

- **`init`** wraps your Next config in `withNextNative`, adds `.next-native/` to `.gitignore` and links
  the agent skill into `AGENTS.md`, `.claude/skills/next-native` and `.agents/skills/next-native`.
  Run `npx next-native init --verbose` for full agent and release setup notes, and commit those skill
  files if your team uses coding agents.
- **Prebuilt runtimes**: on your first native build, the CLI downloads and verifies the
  [matching runtime](../../docs/guides/existing-app.md#prebuilt-runtimes) and caches it across apps
  using the same core version. If no prebuilt runtime is available (or if you set `NN_PREBUILT=0`),
  it compiles from source instead.
- **`doctor` and `check`**: `doctor` checks your tools and setup in order and tells you how to fix
  anything missing (`doctor --verbose` adds phone, log and upgrade examples). `check` scans your source
  for potential native differences without building.
- **Inspecting a running screen**: once `dev` prints `shell connected`, run `npx next-native inspect`
  in another terminal to see the live view tree. Any element tagged `nn-web` is inside a WebView (the
  static `check` command can miss some web islands). After adding, moving or deleting a page, stop and
  rerun `dev`.

## What stays native

See how the [Follow button](skill/next-native/references/styling.md#minimal-magic) shares React and CSS
across the web, iOS and Android and adds a haptic tap on supported phones.

[Emotion, styled-components and static JSS](skill/next-native/references/styling.md#css-in-js) can supply
native styles, though a widget that relies on the browser DOM still uses a web island. If you don't need
a server, a [client-only release](skill/next-native/references/client-only.md#bundled-files) bundles
pages and files inside the app so they open and share offline (live data still needs a connection).

## Phones, tablets and foldables

Start with your phone layout, then use `tablet:` and `foldable:` for device-specific styles, or
`ios:tablet:` just for iPad:

```tsx
<nav className="flex flex-col tablet:flex-row foldable:gap-4 ios:tablet:px-6" />
```

When you need separate components instead of styles, read `kind` and `posture` with
[`useDevice()`](../../docs/pages/devices.md) in a Client Component.

## When a component doesn’t work natively

To [run a component in a WebView](../../docs/pages/troubleshooting.md) while keeping the rest of the
screen native, put `"use web"` right after `"use client"` at the top of its file. You can also list a
file or third-party package in `next-native.config.json`:

```json
{ "dom": { "web": ["./app/Editor.tsx"] } }
```

Use `dom.web` to always use a WebView, or `dom.webOnError` to fall back to a WebView if the first native
render fails. To provide a native replacement instead, add `Editor.native.tsx` beside `Editor.tsx`. With
`serverUrl` set, you can also open an entire route in the phone's browser.

## Hosting, releases and updates

Before building for the App Store or Google Play, set `name`, `ios.bundleId` and `android.applicationId`
in `next-native.config.json`, plus `serverUrl` if your app talks to a Next.js server.

- **Tested hosts**: we tested live deployments on [Vercel, Railway and Cloudflare Workers with OpenNext](../../docs/pages/hosting.md).
  With OpenNext 1.21.2 and a read-only cache, some dynamic pages [return 500 on reload](../../docs/pages/hosting.md#a-page-fails-on-reload).
- **Over-the-air updates**: configure `serverUrl` and [signing keys](../../docs/pages/updates.md) before
  your first store release so installed apps accept signed deployments. User input can defer an update so
  unsaved drafts are not lost. See [update controls](skill/next-native/references/updates.md) for custom
  prompts and rollbacks.
- **Offline launch**: private launch pages need the network, so test
  [offline launch](skill/next-native/references/releases.md#offline-launch) after sign-out and account
  changes. Keep `launchSnapshot` off for screens that show sensitive client UI.

## React libraries

**148 of 150** examples matched Chrome on both the iPhone 17 Pro simulator and a budget Android phone (Redmi). **101** ran natively and **47** used a WebView.

We tested one interaction per package. See the [production library checks](../../docs/pages/libraries.md) for the full list and limitations.

## How it works

Use CSS for appearance and motion. See [native behavior and migration](skill/next-native/references/native-options.md)
for lists, refresh, controls, overlays, haptics, tabs and Back.
For slow feeds, see [rendering and update costs](skill/next-native/references/performance.md).

* [Navigation](skill/next-native/references/navigation.md) · [Updates](skill/next-native/references/updates.md) · [Presentation](skill/next-native/references/presentation.md)
* [Styling](skill/next-native/references/styling.md) · [Animations](skill/next-native/references/animations.md) · [Streaming](skill/next-native/references/routes.md#streaming)
* [Server Actions](skill/next-native/references/routes.md#server-actions) · [Layouts](skill/next-native/references/routes.md#layouts) · [Native overrides](skill/next-native/references/device-and-native-code.md#native-overrides)
* [Web APIs](skill/next-native/references/web-apis.md) · [Push notifications](skill/next-native/references/push.md) · [Web islands](skill/next-native/references/writing-code.md#web-islands)

## Commands

See [commands and configuration](skill/next-native/references/cli-and-config.md) for the full CLI reference.
Run `npx next-native logs --follow` in another terminal to stream app logs. In a dev build, tap the
floating **NN** button and turn on **FPS + JS** to inspect
[frame callbacks, JavaScript delay, RAM MiB, Views and Rows](skill/next-native/references/debugging.md#performance-meters).

## Updating next-native

Stop `dev` and run `npx next-native doctor --verbose` in your app for exact upgrade steps. Install the new
version of `@next-native/core` with your package manager (and update `@next-native/push` to the same
version if you use push notifications), run `npx next-native doctor` again, and restart `dev` to rebuild
the app. Before changing Next.js minor versions, [check which versions your installed binaries support](../../docs/guides/existing-app.md#which-next-native-for-which-next).

## Using a next-native checkout (contributors)

Run `npm ci` at the framework root to install compiler dependencies. From your app directory, run
`node /path/to/checkout/packages/next-native/bin/next-native.mjs link`. This adds the local dependency and
wraps your Next config so Turbopack can follow the link. Verify the setup with `npx next-native doctor`.

## Reference

[Guides](../../docs/guides/starter.md#next-steps) · [Platform mapping](../../docs/HOW-IT-MAPS.md) ·
[Runtime details](../../docs/REFERENCE.md) · [Release builds](skill/next-native/references/releases.md) ·
[Push notifications](../../docs/pages/push.md)

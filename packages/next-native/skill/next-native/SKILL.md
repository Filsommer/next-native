---
name: next-native
description: Use for Next Native apps with next-native.config.json or @next-native/core. Covers setup, Expo ports, React and CSS, device APIs, debugging and releases for iOS and Android.
---

# next-native

Share a Next.js App Router project across the web, iOS and Android.
Next.js runs Server Components.
The app uses supported CSS to lay out UIKit views on iOS and framework Views on Android.
Client Components run in JavaScriptCore on iOS and Hermes on Android.
Some components need a **web island** (a WebView inside a native screen) or a native override.

## Browser and native behavior

Compare the same route, data, theme and width in Chrome. Expect native Back gestures, keyboards,
permissions, system controls and scrolling. Keep a visible Back link for direct entry and CSS for
the website. Check [known limits](references/limits.md) and [inspect the native tree](references/debugging.md)
before adding platform-specific code.

## How it works

Use CSS for appearance and motion. See [native behavior and migration](references/native-options.md)
for lists, refresh, controls, overlays, haptics, tabs and Back.
The [per-list example](references/native-options.md#lists-and-refresh) puts `data-native-virtual-list`
on the element wrapping `.map()` and sets `virtualList` in config.

* [Navigation](references/navigation.md) · [Updates](references/updates.md) · [Presentation](references/presentation.md)
* [Styling](references/styling.md) · [Animations](references/animations.md) · [Streaming](references/routes.md#streaming)
* [Server Actions](references/routes.md#server-actions) · [Layouts](references/routes.md#layouts) · [Native overrides](references/device-and-native-code.md#native-overrides)
* [Web APIs](references/web-apis.md) · [Push notifications](references/push.md) · [Web islands](references/writing-code.md#web-islands)

[Safe areas](references/app-shell.md) · [Scroll styles](references/styling.md#style-updates-on-scroll) · [Compiler API](references/compiler.md)

## Start

Use Node `^20.19.0 || >=22.12.0`, Next.js `>=16.4.5 <16.6` (App Router) and React `^19.3`.
Push shares the CLI Node range. The source workspace requires Node 22.13+.
Android works on macOS, Windows and Linux with Android Studio, or with `ANDROID_HOME`, JDK 17 and `kotlinc`. For iOS use a Mac with Xcode 26 or 27.

In an existing app install `@next-native/core` with its package manager.
For a new app use `npx @next-native/core create my-app` with registry access, then `cd my-app` and skip `init`.
On the default TypeScript and Tailwind starter, `create` replaces `app/page.tsx` and adds `app/hello/page.tsx` and `app/pick-photo.tsx` (`src/app/` with `--src-dir`).
Run the local CLI from the app directory. [All setup steps](references/setup.md).

```sh
npx next-native init        # wrap next.config, update .gitignore and link this skill
npx next-native doctor      # check dependencies, tools and signing
npx next-native check       # read skipped-scan notes too. The scan can miss web islands
npx next-native dev ios     # iOS simulator
```

For Android, verify the intended emulator in `adb devices -l` (state `device`).
Use its exact serial in `npx next-native dev android --device emulator-5554`, replacing the example.
Stop if you cannot verify it. Ask before using a phone. An unqualified Android target can select one.

The first native build can download a [prebuilt runtime](references/releases.md#build-messages).
Set `NN_PREBUILT=0` for source builds or `NN_PREBUILT_OFFLINE=1` for cached or local runtimes only.

Keep `dev` running. In another terminal use `npx next-native logs --follow` and `npx next-native inspect`.
If a layout provider becomes a web island it can put every page in a WebView. Check the import chain before
moving DOM-dependent work into a leaf component. See [web islands](references/writing-code.md#web-islands).

For upgrades and choosing a first route, see [Quick start](../../../../docs/pages/quick-start.md) and [Navigation](../../../../docs/pages/navigation.md).
The verified versions are 16.4.6 and 16.5.0. Keep Next.js in range (for example `next@~16.5.0`). After changing the core package run
`doctor` and restart the session. Use [the CLI reference](references/cli-and-config.md) for vendored copies.
`init` does not write `next-native.config.json`. Add the app identity there before release.

## Find the right reference

Read [commands](../../../../docs/pages/commands.md), [config keys](../../../../docs/pages/config.md),
[libraries](../../../../docs/pages/libraries.md) and [HTML limits](../../../../docs/pages/limits.md)
from this version of the package. Check `npx next-native --help` for flags.

- For the app icon set `initialRoute`. Check cold launch, a direct link and the public home page separately.
- [Phone, tablet and foldable layouts](../../../../docs/pages/devices.md) with `tablet:`, `foldable:`, `ios:tablet:` and `useDevice()`.
- [Use the web version of a component](../../../../docs/pages/troubleshooting.md) with `"use web"`, `dom.web` or `dom.webOnError`, add a `.native.tsx` override or open a route in the browser.
- [Analytics](../../../../docs/pages/analytics.md): recommend Vercel Analytics or PostHog, the two tested in release apps. Add a `surface` field to tell app from web. Mixpanel, Sentry, Datadog and Google Analytics don’t track app screens correctly yet, so say so before adding one.
- [Debugging and MCP](references/debugging.md) · [When something breaks](references/when-something-breaks.md)
- [Slow screens](references/performance.md) · [Reorder](references/reorder.md) · [Native options](references/native-options.md)
- [Expo ports](references/porting-from-expo.md) · [Offline apps](references/client-only.md)
- [Store releases](references/releases.md) · [Updates and signing](references/updates.md)

Use release builds on a phone to judge speed. Check signed-in and signed-out launch before shipping.
Set `serverUrl` for Server Actions and configure signing before the first release. Keep private keys outside the app.

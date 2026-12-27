# Changelog

## 1.0.3

- **New apps**: on the default TypeScript and Tailwind starter, `npx @next-native/core create` replaces the first page and adds `/hello` and a photo picker. Tap "Next page" to see a native screen change, or "Pick a photo" to open the phone's photo picker. The same plain Next.js code runs on the website too.
- **iPhone pickers**: the photo, file and camera pickers open again after you swipe them away.
- **iPhone scrolling**: when you are scrolled down a list and removing items above makes the page much shorter, it no longer scrolls past the top and leaves a blank screen. A link to a `#section` on a page that is still loading or changing height now lands on that section instead of jumping back.
- **Android start**: an app no longer stays blank when Android rebuilds its screen while it is still opening, for example just after the phone was turned on.
- **Android pickers**: tapping a date, time, color or select field twice quickly no longer opens two pickers on top of each other.
- **Android passkeys**: you can try again right away when you leave the app while choosing a passkey. Before, sign-in stayed blocked for up to 15 seconds.
- **Popovers**: a web popover that was open when the page changed is closed when you come back, as in the browser. Before, you could not close it.
- **File inputs**: when you cancel a file picker, the `cancel` event now reaches the form and page around the input, as on the web.

This version has new native code: build your app again and send it to the stores to get these fixes.

## 1.0.2

- **iPhone and iPad sheets**: you can tap the next photo while the sheet slides closed, whether you swipe down, tap outside or use a button. If your app keeps a dialog or drawer open after a swipe, taps no longer press the page behind it while the sheet slides down and comes back. Alert dialogs shown as a sheet stay open when you swipe them. Content no longer jumps while a sheet changes size.
- **iPhone photo swiping**: catching a photo while it still moves no longer makes it jump.
- **Android sheets**: a sheet you close no longer opens a second time. A Drawer that ignores outside taps can still be swiped down, as on the web.
- **Closing Android sheets**: you can tap or scroll the page while a sheet is sliding closed.
- **Focus rings**: a field no longer gets a keyboard ring when you reached it by tapping. On iPhone, rings in web parts are no longer cut off.
- **Dev mode**: loading shows as a ring on the NN button instead of a spinner in the middle of the page. An iPhone on Wi-Fi finds a Mac that is also connected by cable.
- **iPhone dev mode**: after a static export, `next-native dev` opens the first page without getting stuck on a spinner.
- **Docs**: when the native tab bar shows and when a page covers it.

This version has new native code: build your app again and send it to the stores to get these fixes.

## 1.0.1

- **Windows**: `npx @next-native/core create` and `next-native-push setup` work, and Android builds use the ready-made runtime instead of compiling it.
- **Linux**: the CLI finds Android Studio when it was installed as a snap.
- **Android**: release builds work with Android Studio 2026.2.3, and a build tries a failed download again instead of stopping.
- **Docs**: how to build Android apps on Windows and Linux. iPhone apps still need a Mac.

The native iOS and Android code is the same as in 1.0.0.

## 1.0.0

next-native runs a Next.js App Router project as a native iOS and Android app while keeping your website as it is. Server Components render into real UIKit and Android views styled with your CSS, and Client Components run in JavaScriptCore on iOS and Hermes on Android.

### What you get

- **Quick setup**: `npx @next-native/core create my-app` for a new project, or `npm install @next-native/core` and `npx next-native init` in an existing one, with prebuilt native runtimes and `doctor` / `check` diagnostics.
- **Native rendering and navigation**: Flexbox, Grid, Tailwind CSS, animations, virtual lists, native tab bars, sheets, haptics, pull-to-refresh, device variants (`phone:`, `tablet:`, `foldable:`, `desktop:`), and automatic web islands (`"use web"`) when a component needs a browser DOM.
- **Updates and hosting**: signed over-the-air updates straight from your Next.js deployment, plus server-free static builds when you don't need a server.
- **Device and app features**: Web APIs (storage, IndexedDB, OPFS, geolocation, microphone, contacts, share, passkeys), system-browser OAuth and Sign in with Apple, universal links, custom Swift and Kotlin overrides, and `@next-native/push` for APNs and FCM notifications.
- **Dev tools and agents**: live reload with Fast Refresh, on-device element inspection, CLI driving commands, an MCP server, and a bundled agent skill.

### Requirements

- Node.js 20.19+ or 22.12+ (Node 22.13+ for `@next-native/push`'s built-in SQLite store).
- Next.js `>=16.4.5 <16.6` with the App Router (16.4.6 and 16.5.0 verified) and React `^19.3`.
- iOS 17+ on a Mac with Xcode 26 or 27.
- Android 10+ (API 29) with the Android SDK (platform and build-tools 36, NDK 27.1.12297006), JDK 17 and the Kotlin compiler.

### Known limits

- The Pages Router is not supported.
- Components that rely on `<canvas>`, `<iframe>`, `contentEditable`, Web Components or Web Workers run in a web island (`"use web"`) rather than native views.
- Native screens are slower than a browser on dense live-updating lists, and changes to Swift, Kotlin, permissions or icons still require a store release.
- Automatic update rollback catches startup crashes only in the first seconds (not out-of-memory kills, hangs or Android 10 native crashes). See [over-the-air updates](../../docs/pages/updates.md).

Read the short [limitations guide](../../docs/pages/limits.md), the [full limits list](../../docs/LIMITS.md), [feature compatibility](../../docs/COMPAT.md) and [library checks](../../docs/pages/libraries.md).

### Reporting bugs

Open an issue at [github.com/Filsommer/next-native/issues](https://github.com/Filsommer/next-native/issues). Include the command you ran, the first error, your platform and OS version, and the output of `npx next-native doctor` (without personal data or secrets).

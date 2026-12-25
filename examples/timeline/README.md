# Timeline

Timeline is a social feed with five App Router pages. Swipe between topics on Home, search posts, or open Bookmarks, Activity and Profile from the shared [tab bar](app/layout.tsx). A wide browser adds a [desktop sidebar](app/desktop.tsx).

The [sample posts](app/posts.ts) and images ship with the app. The [store](app/store.ts) keeps posts, reactions, follows and drafts in local storage when available. You can try it without an account or a backend.

## Run

Use Node.js 22.13 or newer. From the repository root, install the workspace dependencies once, then enter the example.

```sh
npm ci
cd examples/timeline
```

Choose one target at a time.

| Target | Command | What you need |
| --- | --- | --- |
| Web | `npm run dev -- -p 6346` | Open [localhost:6346](http://localhost:6346/) |
| iOS Simulator | `npm run native:dev -- ios` | macOS with Xcode 26 or 27 and an iOS runtime |
| Android emulator | `npm run native:dev -- android` | [Android SDK and NDK](../../packages/next-native/README.md#requirements), JDK 17, Kotlin compiler and a running emulator |

If `adb devices` lists several devices, select the emulator by serial, for example `npm run native:dev -- android --device emulator-5554`.

Run `npm run check` for native compatibility or `npm run build` to generate the static site in `out/`. For a bundled app, run `npx next-native run ios --release` or `npx next-native run android --release`.

## Try it

Use a phone or a browser window narrower than 720 CSS pixels for these steps. On wider screens, use **History** for bookmarks and the inline editor to write a post.

1. Switch from **For you** to **Following** to filter the feed.
2. Bookmark a post and open **Bookmarks**. Reload to check that the post is still saved.
3. Choose **New post**, type a draft and close the composer. Open it again and publish the draft. Only you can see it.

See [media sources and licenses](photo-sources.md).

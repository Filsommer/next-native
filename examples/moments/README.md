# Moments

Moments is a local photo feed for the Next Native examples. It has a phone tab bar and a desktop sidebar. It uses the same Next.js pages on both. The feed, stories, Clips, search, profiles and conversations use sample data. The Create page lets you choose a sample photo. Messages, drafts and posts stay on the device. There is no account, camera access, upload or delivery to other people.

## Run

Use Node.js 22.13 or newer. From the repository root, install the workspace dependencies once, then enter the example.

```sh
npm ci
cd examples/moments
```

Choose one target at a time.

| Target | Command | What you need |
| --- | --- | --- |
| Web | `npm run dev -- -p 6347` | Open [localhost:6347](http://localhost:6347/) |
| iOS Simulator | `npm run native:dev -- ios` | macOS with Xcode 26 or 27 and an iOS runtime |
| Android emulator | `npm run native:dev -- android` | [Android SDK and NDK](../../packages/next-native/README.md#requirements), JDK 17, Kotlin compiler and a running emulator |

If `adb devices` lists several devices, select the emulator by serial, for example `npm run native:dev -- android --device emulator-5554`.

Run `npm run check` for native compatibility or `npm run build` to generate the static site in `out/`. For a bundled app, run `npx next-native run ios --release` or `npx next-native run android --release`.

## Try it

Use a wide browser window to see the navigation sidebar. At 1,180 CSS pixels or more, the feed also shows suggestions.

The five tabs use the CSS version of Next Native's `TabBar`. On phones, each tab requests selection feedback. Like and Save request a light tap. These settings follow the device's haptic preferences.

On Home, tap the heart at the top right. Notifications opens over the tabs. Swipe Back on iPhone to return to the feed. Compare this with the plus button. Create keeps the tabs because it uses the [tabs layout](app/%28tabs%29/layout.tsx). [Notifications](app/notifications/page.tsx) sits outside that group and uses only the root layout. The group name does not change the URLs.

Open Comments, type a draft and dismiss the sheet. Switch to Messages, return to Home and open Comments again. The draft should still be there. The shared `Sheet` in [social.tsx](app/social.tsx) uses Base UI Drawer. Next Native presents a native sheet on phones. A wide browser shows a centered panel.

1. Swipe the beach photo. On desktop, use the arrows. Double-tap a photo to like it.
2. Save a post and open Profile → Saved. Add a comment and send the post to a local chat.
3. Open a story. Pause it or tap the left and right sides to change photos.
4. Open Clips. Swipe up to change the video.
5. Search for Kyoto. Create a post with a caption. Reload the page to check that your post is still there.

The app uses `bake: "all"`. Use complete public paths in the source so the compiler can find the files. See [the media list](app/data.ts) and [the avatars](app/people.tsx). See [media credits](CREDITS.md) for the video licenses and photos.

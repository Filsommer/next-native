# Porting an Expo / React Native app

The Expo app is the spec: same screens, paths, spacing, colours, type, copy and navigation. The result is a plain
Next.js 16 App Router app that also runs in browsers. Port by mechanical rules (below), keep file names, export names
and class names so a diff against the source reads line by line, and verify each screen in Chrome at a phone viewport
before the simulator.

An Expo app whose data all comes from other servers can ship with no Next server at all, every screen in the binary
(or a static export on any host, for updates over the air): references/client-only.md, with its own checklist.

## 1. Project setup

1. Follow the [quick start](../../../../../docs/pages/quick-start.md), then
   set `name`, `ios.bundleId`, `android.applicationId` in `next-native.config.json` (a new id: never the Expo app's,
   both apps can then sit on one phone). Replace the default page; keep `app/layout.tsx`, `app/globals.css`
   (with `@import "@next-native/core/tailwind.css"`), `next.config.ts` (`withNextNative`).
2. **Layout**: `app/` routes (§2), `components/` same names, `hooks/`, `contexts/`, `lib/` for Expo's `utils/` +
   `constants/` (rewrite `@/utils/x` → `@/lib/x`; keep the `@/` root as the Expo tsconfig had it). A pure helper
   (no `react-native`, `expo-*`, AsyncStorage import) is copied **unchanged**; a file with RN imports is ported, with
   a first-line comment naming its source.
3. **Theme tokens.** uniwind / NativeWind v5 keep the theme in CSS: copy its `@theme` block into `app/globals.css`.
   Tailwind 4 on the web differs in three places: (a) `@theme` is top level only: a dark block written as
   `@media (prefers-color-scheme: dark) { @theme { --color-x: … } }` becomes plain variables
   (`:root { --x: … } @media (prefers-color-scheme: dark) { :root { --x: … } }`) with `@theme inline { --color-x: var(--x) }`;
   (b) uniwind's `--font-family-sans` is Tailwind's `--font-sans`; (c) `@variant light/dark` blocks under
   `@layer theme` become `:root` / `.dark` (or the media query) variables. NativeWind v4 (`tailwind.config.js`
   `theme.extend`) → the same names as `@theme` variables (`colors.primary.500` → `--color-primary-500`,
   `borderRadius.card` → `--radius-card`, `fontSize.body` → `--text-body`). Keep every class name the screens use. A
   theme you will re-sync: generate the CSS with a small script instead of editing it by hand.
4. **Dark mode**: system → `prefers-color-scheme` (nothing to do). A user setting (light / dark / system, Expo's
   `Appearance.setColorScheme` or uniwind's `Uniwind.setTheme`) → a cookie read by the root layout that puts `dark`
   on `<html>` (no flash at launch), `@custom-variant dark (&:where(.dark, .dark *));` in globals.css. A client-side
switch may also toggle `document.documentElement.classList` (natively too: the pages restyle).
5. **Fonts**: `@expo-google-fonts/<x>` → `next/font/google` (`<X>({ variable: "--font-<x>", subsets: ["latin"] })`);
   `expo-font` `.ttf` files → `next/font/local` with the same files, one `src` entry per weight, so `font-semibold`
   picks the face Expo picked by family name (`Inter_600SemiBold`).
6. **i18n**: copy the resource files unchanged. `i18next` + `react-i18next` (`useTranslation()`) run natively in
   client components. The language: `expo-localization`'s `getLocales()` → `navigator.language` in client code, the
   `Accept-Language` header (or a cookie the settings screen writes) on the server. RTL: `dir` on `<html>`.
7. **Env**: `EXPO_PUBLIC_X` → `NEXT_PUBLIC_X`. `app.config.ts` `extra` → env vars. Secrets the Expo app shipped in
   the bundle (an API key) stay server-side now: read them in a route handler / server component.
8. Assets: `assets/images/*` → `public/` (`require("../assets/x.png")` → `"/x.png"` or a static `import`). App icon and
   splash: `app/icon.png` / `app/manifest.ts`, or `next-native.config.json` `splash` (app-shell.md).

## 2. Routes: expo-router → App Router

| expo-router | App Router |
|---|---|
| `app/foo.tsx`, `app/foo/index.tsx` | `app/foo/page.tsx` (same URL) |
| `app/post/[id].tsx` | `app/post/[id]/page.tsx`; `[...rest].tsx` → `[...rest]/page.tsx` |
| `_layout.tsx` with `<Stack>` | `layout.tsx` rendering `{children}` (or none): every page is pushed as a native screen with the back swipe; there is no native header bar, so draw the Stack's header in the page (a sticky top bar with a back button calling `router.back()`, `pt-[env(safe-area-inset-top)]`) |
| `(tabs)/_layout.tsx` with `<Tabs>` | `app/(tabs)/layout.tsx` with `TabBar.Root` / `TabBar.Tab` (`@next-native/core/tab-bar`, app-shell.md): `tabBarIcon` → `icon` (SVG) + `symbol` (SF Symbol). Pages inside `(tabs)/` keep the bar; a page outside the group is pushed over it, full screen, as the Expo root Stack's screens |
| a tab folder with its own `_layout.tsx` Stack (`(tabs)/home/_layout.tsx` + `home/details.tsx`) | `app/(tabs)/home/page.tsx` + `app/(tabs)/home/details/page.tsx`: pushed inside the tab, the bar stays |
| two pages at `/` (`app/index.tsx` redirecting + `(tabs)/index.tsx`) | Next allows one: give the first tab its own path (`/home`) and make `app/page.tsx` the redirect (`redirect("/home")` in a server component), or let `(tabs)/page.tsx` be `/` |
| `presentation: "fullScreenModal"` / `"formSheet"` (`sheetAllowedDetents`, `sheetGrabberVisible`) / `"transparentModal"` | the route as a page, plus one line in next-native.config.json `routes`: `"/login": { "presentation": "fullScreenModal" }`, `"/filters": { "presentation": "formSheet", "detents": ["50%", "fit", "large"], "grabber": true }` (docs/REFERENCE.md "Route presentation styles"); per link `data-native-presentation`. Android: a presented route is its own screen, so client state in a layout it shares with the page under it is a separate copy (keep shared state in a store outside React) |
| `presentation: "modal"` / `"pageSheet"` | an intercepting route in a parallel slot: `app/@modal/(.)compose/page.tsx` + `app/@modal/default.tsx` (returns `null`) + `{modal}` beside `{children}` in the layout, plus the full page `app/compose/page.tsx` for deep links. next-native presents it as a native sheet (swipe down = back; a `navigation` `navigate` listener can keep it, as the back swipe). A screen-local `<Modal>` is a Dialog / Drawer instead (§3) |
| `+not-found.tsx` | `app/not-found.tsx` |
| `+html.tsx` | `app/layout.tsx` (`<html>`, `<body>`, metadata, `viewport`) |
| `_layout.tsx` auth gate (`<Redirect href="/login">`, `Stack.Protected`) | a server check in the layout / page (`redirect("/login")` from `next/navigation`), or `proxy.ts`; a client-only store (zustand + MMKV) gates in a client layout with `router.replace` |
| `+api.ts` | `route.ts` (§4) |
| `useRouter()` (`push`, `replace`, `back`, `navigate`, `dismiss`) | `useRouter()` from `next/navigation` (`push`, `replace`, `back`; `navigate`/`dismiss` → `push`/`back`). `replace` to another page slides in and leaves no back step, as Expo's Stack; other search params of the same page swap in place. Object hrefs `{ pathname: "/post/[id]", params: { id } }` → a URL string (write a `toHref()` helper once); strip group names: `/(tabs)/profile` → `/profile` |
| `useLocalSearchParams()` / `useGlobalSearchParams()` | `useParams()` (path params) + `useSearchParams()` (query) in client components; `params` / `searchParams` props (Promises) in pages |
| `useSegments()`, `usePathname()` | `useSelectedLayoutSegments()`, `usePathname()` |
| `<Link href>` from expo-router (`asChild`) | `next/link` (`<Link href className>` around the content; no `asChild`) |
| `router.canGoBack()` | none: a page that can open cold (a deep link, a push notification) gets a header back button that links to its parent (`<Link href="/home">`) where Expo's fell back to home |
| `Stack.Screen options={{ title }}` | `export const metadata = { title }` (or `generateMetadata`) + the page's own header |
| `gestureEnabled: false`, `headerBackVisible`, header buttons | no twin; header buttons go in the page's header |

Screens that fetch on the client (react-query, like the Expo screens): a `"use client"` screen component imported by a
server `page.tsx` that passes the params; add `loading.tsx` beside it so a push shows the skeleton at once.

## 3. React Native → DOM

Write a small `components/rn/` once with the RN names over DOM elements, then port screens by changing imports:

```css
/* globals.css: React Native's layout defaults for the View twin. Inside @layer base, so Tailwind's utilities
   (flex-row, hidden, shrink) still win, as RN's style props do; an unlayered rule would beat every utility. */
@layer base {
  .rn-view { display: flex; flex-direction: column; position: relative; flex-shrink: 0; min-width: 0; min-height: 0; }
  .rn-text { white-space: pre-wrap; } /* RN keeps every space and \n of a Text */
}
```

**Screens fill the screen.** An RN screen's root `flex: 1` is the whole screen; a page in the DOM is only as tall as
its content, so `flex-1 items-center justify-center` ends up at the top. Make the height chain explicit once: the root
layout's `<body className="flex min-h-dvh flex-col">`, layouts render `{children}` without wrappers (or wrap them in
`rn-view flex-1`), and the screen's root keeps `rn-view flex-1`. A screen under a fixed header / tab bar pads for it
(`pb-[calc(49px+env(safe-area-inset-bottom))]` over a 49 px bar).

**The Stack header** is the page's own (no native header bar). One component reproduces it:

```tsx
// components/stack-header.tsx: iOS-style header (44 px row under the status bar), back + centred title
"use client";
import { useRouter } from "next/navigation";
export function StackHeader({ title, back }: { title: string; back?: string }) {
  const router = useRouter();
  return (
    <header className="sticky top-0 z-10 bg-background pt-[env(safe-area-inset-top)]">
      <div className="relative flex h-11 items-center justify-center px-4">
        {back && <button type="button" onClick={() => router.back()} className="absolute left-2 flex items-center gap-1 text-primary">‹ {back}</button>}
        <h1 className="text-[17px] font-semibold">{title}</h1>
      </div>
    </header>
  );
}
```

`headerShown: false` = no header; Android's title sits left (`android:justify-start android:pl-14`) if you want the
platform look; `headerRight` buttons go in the same row (`absolute right-2`).

| React Native | here | notes |
|---|---|---|
| `View` | `<div className={cn("rn-view", className)}>` | RN's defaults (column, relative, shrink 0) so `flex-row`, `gap-2`, `items-center`, `flex-1` mean what they meant. `style={{…}}` objects work as React DOM styles (numbers are px) |
| `Text` | `<span>` (nested Text) / `<p>`/`<div>` (block) | RN never collapses white space in a Text (`{`✅ ${key}: `}` keeps its trailing space in a row, `\n` breaks lines): give the Text twin `whitespace-pre-wrap` (`.rn-text` beside `.rn-view`); `numberOfLines={n}` → `line-clamp-n`; `onPress` → `onClick`; `selectable` → nothing (text is selectable) |
| `Pressable`, `TouchableOpacity`, `TouchableHighlight` | `<button type="button" className="text-left …">` | `onPress` → `onClick`; `onLongPress` → a 500 ms pointer timer or a ContextMenu; `disabled` works; `active:opacity-70` for TouchableOpacity; `data-native-haptic="light"` replaces `Haptics.impactAsync(Light)` on taps. **Nested pressables**: RN fires only the innermost; the DOM bubbles to the outer one too, so call `e.stopPropagation()` in the inner handler (inside a `<Link>` / `<a>` card also `e.preventDefault()`: `stopPropagation()` alone still follows the link, as in Chrome; give a card that holds controls an `aria-label`: it is then one screen-reader element, its controls separate), and the outer must not be a `<button>` (a button inside a button is invalid HTML: render it as `<div role="button" tabIndex={0}>`) |
| `ScrollView` | the page itself (window scroll), or `<div className="overflow-y-auto">` | `horizontal` → `flex flex-row overflow-x-auto`; `contentContainerStyle` → an inner div; `refreshControl={<RefreshControl onRefresh>}` → `<PullToRefresh onRefresh={…} tint={tintColor}>` from `@next-native/core/refresh` as the scroll box itself (`className="flex-1 overflow-y-auto"`) or around the page's list (app-shell.md); `keyboardShouldPersistTaps` → nothing |
| `FlatList`, `SectionList`, FlashList | `items.map(...)` with `key` (`keyExtractor`) | next-native virtualizes 64+ rows natively (writing-code.md "Long lists"); no JS virtualizer. `ListEmptyComponent` / `ListHeaderComponent` → plain JSX; `onEndReached` → an IntersectionObserver sentinel or a "Load more" button; `numColumns` → `grid grid-cols-n` |
| `Image`, `expo-image` | `<img>` or `next/image` | `source={{ uri }}` → `src`; `require()` → `/public` path; `contentFit` / `resizeMode` → `object-cover` / `object-contain`; a size is required (RN images have none intrinsically): keep the `w-* h-*` classes; blurhash `placeholder` → a background colour |
| `TextInput` | `<input>` / `<textarea>` (`multiline`) | `onChangeText` → `onChange={(e) => set(e.target.value)}`; `secureTextEntry` → `type="password"`; `keyboardType`: `email-address` → `type="email"`, `phone-pad` → `type="tel"`, `number-pad` → `inputMode="numeric"`, `numeric` / `decimal-pad` → `inputMode="decimal"` (a decimal key); `returnKeyType` → `enterKeyHint`; `onSubmitEditing` → a `<form onSubmit>` or Enter in `onKeyDown`; `autoCapitalize`, `autoComplete`, `maxLength` keep their names (`autoCorrect="off"`); `placeholderTextColor` → `placeholder:text-*`; `autoFocus` keeps its name and raises the keyboard, as in React Native (with the push or the sheet on a pushed screen) |
| `Switch` | `<input type="checkbox" role="switch">` or the shadcn Switch | |
| `ActivityIndicator` | a CSS spinner (`animate-spin`) | |
| `SafeAreaView`, `useSafeAreaInsets()` | `export const viewport = { viewportFit: "cover" }` in the root layout, then `pt-[env(safe-area-inset-top)]` / `pb-[env(safe-area-inset-bottom)]` | edge to edge like Expo; insets as numbers in JS: avoid, use CSS |
| `KeyboardAvoidingView`, react-native-keyboard-controller | nothing | the runtime keeps the focused field visible; a bottom-pinned composer: `viewport.interactiveWidget: "resizes-content"` or `pb-[env(keyboard-inset-height)]` |
| `Modal` (RN), a Dialog | shadcn Dialog / AlertDialog on Base UI (`npx shadcn@latest init --base base`) or `<dialog>` | drawn natively from your CSS |
| `Modal presentationStyle="pageSheet"`, `@gorhom/bottom-sheet` | the Drawer of `@base-ui/react` (shadcn on Base UI): a native bottom sheet, detents from its content or `snapPoints`; a sheet with its own URL: §2 modal route | `vaul` is a web island: not for sheets. Example below. A sheet that stays (a map's card, `enablePanDownToClose={false}`): `modal={false}` with `open` kept true, a persistent sheet (limits.md lists its limits) |
| Expo Router `Drawer` (`@react-navigation/drawer`), a side menu | a Sheet / Dialog sliding from the left (`fixed inset-y-0 left-0 w-72` popup) | no edge-swipe to open; `drawerType: "back"` (the screen slides aside) has no twin |
| `Alert.alert(title, msg, buttons)` | `await alert({ title, message, buttons: [{ label, style: "cancel" \| "destructive", onPress }] })` from `@next-native/core/alert`: the system alert with your labels (UIAlertController / AlertDialog; a `<dialog>` on the web); resolves to the pressed button's index. Plain message or OK / Cancel: `alert()` / `confirm()` | RN's `text` → `label`; Android stacks more than three buttons |
| toasts (react-native-flash-message, burnt) | `sonner` | runs natively |
| `Animated`, reanimated, moti | CSS transitions / `@keyframes` (Tailwind `transition-*`, `animate-*`), or `motion/react` (entrances, `whileTap`, `AnimatePresence`, `layout`) | Motion's `drag` (`dragConstraints`, `dragElastic`, `onDragEnd` velocity) plays natively; a scroll handler (`useAnimatedScrollHandler`, a shared value per frame) → CSS scroll-driven animations, Motion's `useScroll` + `useTransform` (drawn natively), or state set only when the UI flips, never `setState(scrollTop)` per event (writing-code.md "Scroll-linked UI") |
| gesture-handler (`Gesture.Pan`, swipeables) | Motion `drag` on a `motion.div` (swipe to dismiss: `drag="y"` + `onDragEnd`'s offset / velocity, `useTransform` for the backdrop), or pointer events (`onPointerDown/Move/Up`, `touch-action: none` on the handle) | a horizontal pager: `overflow-x-auto snap-x snap-mandatory` or Embla; Motion's `onPan*` is not played natively |
| `StyleSheet.create` objects | Tailwind classes, or keep them as `style={…}` objects (drop RN-only keys: `shadowOffset`/`elevation` → `shadow-*`; `paddingHorizontal` → `paddingInline`; `marginVertical` → `marginBlock`) | |
| `Platform.OS`, `Platform.select` | `platform` / `isNative` from `@next-native/core/platform` (logic); `ios:` / `android:` / `native:` variants (styles) | `Platform.OS === "web"` → `!isNative` |
| `Dimensions`, `useWindowDimensions()` | CSS (`w-full`, `%`, `vw`, media queries); in JS `window.innerWidth` + a `resize` listener | |
| `Linking.openURL(url)` | `<a href>` / `location.href = url` (http(s), `mailto:`, `tel:`, `sms:` open outside the app) | `Linking.openSettings()` → `openSettings()` from `@next-native/core/app-store` |
| `StatusBar` (expo-status-bar) | `viewport.themeColor` (light / dark variants) | |
| `@expo/vector-icons`, lucide-react-native | `lucide-react` (same icon names, PascalCase), `react-icons` (Ionicons `io5`, MaterialIcons `md`, FontAwesome `fa`) | |
| `react-native-svg` | inline `<svg>` (drawn natively) | `fill={color}` → `fill="currentColor"` + a text colour class |
| `expo-blur` `BlurView` | `backdrop-blur-*` + a translucent background; `native-glass` for iOS 26 Liquid Glass (`expo-glass-effect`) | |
| `expo-linear-gradient` | `bg-linear-to-b from-… to-…` | |
| `react-native-webview` | `<iframe>` in a `"use web"` component | |
| lottie-react-native | `lottie-react` or `@lottiefiles/dotlottie-react` (native: lottie-ios / lottie-android) | list it (or a package that depends on it) in the app's `dependencies` (limits.md) |
| maps (react-native-maps, rnmapbox) | maplibre-gl / mapbox-gl / leaflet in a `"use web"` component, wrapped in a sized flex column (`<div className="rn-view h-64">`) | |

Bottom sheet (`@gorhom/bottom-sheet`'s `BottomSheetModal` with `snapPoints={["50%"]}`, `present()` / `dismiss()`):

```tsx
"use client";
import { Drawer } from "@base-ui/react/drawer";
// open / setOpen replace the ref's present() / dismiss(); snapPoints: 0-1 = a fraction of the screen, >1 = px
<Drawer.Root open={open} onOpenChange={setOpen} snapPoints={[0.5]}>
  <Drawer.Portal>
    <Drawer.Backdrop className="fixed inset-0 bg-black/40" />
    <Drawer.Viewport className="fixed inset-0 flex items-end">
      <Drawer.Popup className="flex max-h-[90dvh] w-full flex-col rounded-t-2xl bg-background pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto mt-2 h-1 w-12 rounded bg-gray-400 native:hidden" />  {/* the handle: web only */}
        <Drawer.Title className="py-3 text-center font-bold">{title}</Drawer.Title>
        <Drawer.Content className="rn-view flex-1 overflow-y-auto">{children}</Drawer.Content>
      </Drawer.Popup>
    </Drawer.Viewport>
  </Drawer.Portal>
</Drawer.Root>
```

Natively the popup becomes a system sheet (its swipe, its detents); on the web Base UI animates it. The native sheet
draws its own grabber (both platforms), so a handle bar you draw is `native:hidden`, or the sheet shows two.
(shadcn's `Drawer`, vaul, is the other way round: its own bar is the handle and the system's grabber is hidden.)
`BottomSheetView` / `BottomSheetScrollView` / `BottomSheetFlatList` → plain content in `Drawer.Content` (it scrolls).

## 4. API routes

`app/api/foo+api.ts` → `app/api/foo/route.ts` with the handler bodies unchanged (`export async function GET(request:
Request)` is the same signature). Dynamic segments differ: Expo passes the params themselves (`GET(request, { id })`),
Next passes `{ params }`, a Promise (`GET(request, { params }) { const { id } = await params; … }`).
Copy them by a script when there are many, rewriting only import paths. Server-only code (service keys) in `lib/server/`
with `import "server-only"`; never import it from a client component. Clients keep calling the same paths with the same
headers; the base URL is now the app's own origin (relative `fetch("/api/foo")` works natively and on the web).

## 5. Expo modules and native APIs

| Expo / RN | next-native | state |
|---|---|---|
| AsyncStorage, react-native-mmkv | `localStorage` (synchronous, persists natively), `indexedDB` | ✅ never tokens |
| expo-secure-store | `@next-native/core/secure-store` (`getItem` / `setItem` / `removeItem`, async: Keychain / Keystore) | ✅ device-and-native-code.md |
| expo-sqlite | IndexedDB (Dexie, idb) or the server's database; SQL on the device: your own `SQLite` module, one `exec(sql, params)` (device-and-native-code.md "Expo modules without a built-in") | 🟡 a recipe, no built-in |
| expo-file-system | OPFS (`navigator.storage.getDirectory()`) | ✅ |
| expo-image-picker, expo-document-picker | `<input type="file" accept="image/*">` (`capture` for the camera), or `Camera.takePhoto()` from `@next-native/core/camera` | ✅ a hidden input's `.click()` from a button works |
| expo-image-manipulator | `resizeImage(file, { maxWidth, type, quality })` from `@next-native/core/image` (`resize: { width }` → `maxWidth`, `{ height }` → `maxHeight`; `maxSide` bounds the longest side) | ✅ never a canvas (web island) |
| expo-location | `navigator.geolocation` + `"permissions": { "location": "<why>" }` in next-native.config.json | ✅ foreground only |
| expo-sensors (motion) | `devicemotion` / `deviceorientation` + `"permissions": { "motion": "<why>" }` | ✅ |
| expo-haptics | `data-native-haptic` on the tapped element, or `impact()` / `selection()` / `success()` from `@next-native/core/haptics` | ✅ |
| expo-sharing, `Share.share` | `navigator.share({ title, text, url, files })` from a tap; a file (`shareAsync(fileUri)`): `navigator.share({ files: [new File([blob], "report.pdf", { type: "application/pdf" })] })` (iOS: Save to Files, Save Image, Mail; Android: the share chooser); check with `navigator.canShare({ files })` | ✅ Chrome's file types only (a name with a known extension and a matching `type`: pdf, images, audio, video, text; a recorder clip as `memo.m4a` typed `audio/x-m4a`); others reject `NotAllowedError` |
| expo-clipboard | `navigator.clipboard.writeText` / `readText` | ✅ |
| expo-notifications | `@next-native/push` (client: `Notification.requestPermission`, `pushManager.subscribe`; server: `createPush`) | ✅ iOS + Android (FCM); local scheduled ones: a recipe (device-and-native-code.md "Expo modules without a built-in") |
| expo-auth-session, expo-web-browser auth | the web flow unchanged (Auth.js, Supabase `signInWithOAuth`, Better Auth) + `withNativeSignIn` on the callback route (Google / Facebook use the system browser) | ✅ device-and-native-code.md "Sign-in" |
| expo-apple-authentication | `signInWithApple()` from `@next-native/core/auth` + an id-token sign-in on the server; `"signIn": { "apple": true }` | ✅ |
| expo-web-browser `openBrowserAsync` | a link / `window.open(url)` to the other origin (opens Safari / Chrome) | ✅ |
| expo-constants, expo-application | `appVersion` / `appBuild` from `@next-native/core/platform`; env vars | ✅ |
| expo-localization | `navigator.language`, `Intl`, `Accept-Language` | ✅ |
| expo-splash-screen, expo-status-bar, expo-system-ui | `next-native.config.json` `splash`, `viewport.themeColor`, the `<html>` background | ✅ |
| expo-updates (OTA) | automatic: a release app runs the deployment's JS (releases.md) | ✅ |
| expo-linking deep links | the app's URLs are its routes | ✅ |
| expo-contacts | `presentContactPickerAsync` → `navigator.contacts.select(["name", "tel"])` (the system picker, no permission; Android: one contact, `email` or `tel` per call); `getContactsAsync` (the whole address book): your own module (device-and-native-code.md "Expo modules without a built-in") | 🟡 picker built in; the rest a recipe |
| expo-camera's barcode scanning, expo-barcode-scanner | a photo + `new BarcodeDetector({ formats: ["qr_code"] }).detect(file)` (the web's Shape Detection API: iOS Vision, Android ZXing; `rawValue`, `format`, `boundingBox`, `cornerPoints`); a live scanner view: a native module of your own (VisionKit `DataScannerViewController`) | 🟡 still pictures |
| expo-keep-awake (`useKeepAwake`, `activateKeepAwakeAsync`) | `navigator.wakeLock.request("screen")` in a `useEffect` (release on unmount; request again on `visibilitychange` to visible: the lock goes in the background, as in browsers) | ✅ |
| expo-av / expo-audio recording, `getUserMedia` | `getUserMedia` + `MediaRecorder` + `"permissions": { "microphone": "<why>" }`, in native client components (AAC `audio/mp4`, one clip at `stop()`; expo-audio metering → an `AnalyserNode` on the stream) or a `"use web"` island (live chunks); playback: `<audio>` / `<video>` work | ✅ (natively no live chunks) |
| share extension (expo-share-intent), home-screen widgets | extension targets: `native/{ios,android}/targets/<name>/target.json` + Swift / Kotlin, data through `@next-native/core/shared-data` (device-and-native-code.md) | 🟡 not checked working on a device yet |
| expo-background-task, expo-task-manager | no JS in the background: native code does the work (iOS `BGTaskScheduler`, Android `JobScheduler`) and the page reads its result at the next foreground (device-and-native-code.md "Expo modules without a built-in") | 🟡 a recipe |
| expo-iap, react-native-purchases | iOS StoreKit 2 in your own module (verify the JWS on the server); Android Play Billing: an outline only (device-and-native-code.md "Expo modules without a built-in") | 🟡 iOS recipe; ❌ Android |
| expo-store-review, expo-linking `openSettings` | `requestReview()`, `storeUrl()`, `openSettings()` from `@next-native/core/app-store` (all async). `StoreReview.requestReview()` → `requestReview()` (resolves true when the store took the request, false where none can: a browser, an Android debug build, no Play Store); `isAvailableAsync()` / `hasAction()` → nothing to ask first: call `requestReview()` after a moment of success (false = nothing could be asked), and for a "Rate us" button link `await storeUrl()`; `storeUrl()` → `await storeUrl()` (iOS needs `"updates": { "ios": { "appStoreId": "<id>" } }` in next-native.config.json, as `ios.appStoreUrl` in app.json; Android needs nothing); `Linking.openSettings()` → `openSettings()` (rejects `E_UNAVAILABLE` in a browser) | ✅ (Android: Play In-App Review is linked into release builds that call `requestReview`; Play shows it only to an app installed from Play) |
| expo-tracking-transparency | your own module: `ATTrackingManager` + `NSUserTrackingUsageDescription`; Android answers "authorized" (device-and-native-code.md "Expo modules without a built-in") | 🟡 a recipe |
| expo-screen-capture | your own module: Android `FLAG_SECURE` + Android 14's screenshot callback; iOS only sees screenshots (an event) (device-and-native-code.md "Expo modules without a built-in") | 🟡 a recipe |
| expo-media-library `saveToLibraryAsync` | with the user's tap in the sheet: `navigator.share({ files: [photoFile] })` → Save Image (iOS) / Photos (Android); without the sheet: your own module, Photos add-only / MediaStore, the bytes as base64 (device-and-native-code.md "Expo modules without a built-in") | 🟡 the sheet, or a recipe |
| expo-calendar | your own module: the system editor (no permission) or full access + a query (device-and-native-code.md "Expo modules without a built-in") | 🟡 a recipe |
| expo-local-authentication | your own module: `LAContext` / framework `BiometricPrompt`; a yes / no is UX only (device-and-native-code.md "Expo modules without a built-in") | 🟡 a recipe |
| expo-location background, geofencing | your own module: `CLLocationManager` with background updates / a `location` foreground service; native code POSTs the points (device-and-native-code.md "Expo modules without a built-in") | 🟡 a recipe |
| react-native-maps | a web map in a `"use client"; "use web"` component; on iOS a SwiftUI `Map` override beside it with a fixed height (device-and-native-code.md "Expo modules without a built-in") | 🟡 iOS override, a web island elsewhere |
| expo-brightness, expo-device `modelId`, Pedometer, Barometer, expo-web-browser in-app sheet, local scheduled notifications | small modules (device-and-native-code.md "Expo modules without a built-in": "Small ones") | 🟡 recipes |
| react-native-restart | `location.reload()` | ✅ |

Any other npm package: check its row in `docs/COMPAT.md` § Popular packages; data libraries (react-query, zustand, zod,
axios, react-hook-form, TanStack Form, i18next, date-fns) run unchanged.

## 6. Signed-in screens before you can sign in: the fixture switch

Most of an app sits behind a sign-in you may not have. Port those screens against typed fixtures behind one build-time
flag, so the same code later runs against the real API:

* `NEXT_PUBLIC_FIXTURES=1` (in `.env.local` or on the command line; inlined at build time, so a build without it
  carries no fixture code). `lib/fixtures.ts` exports the flag and a synthetic signed-in user.
* The API client asks a fixture router before every request: `fixtures/routes.ts` maps `"GET /api/posts"` to a
  handler `(url, body) => answer | undefined` (`undefined` falls through to the real API; throw to play an error; a
  short delay so loading states show). Writes change an in-memory copy so a save shows. The auth context returns the
  fixture user when there is no session. Type fixtures with the API's types; never put fixture data in a component.
* **Set it on both commands** for a release build: `next build` inlines it for the web and the server, but
  `next-native build ios|android --skip-next-build` builds the native islands bundle itself and reads `NEXT_PUBLIC_*` from
  its own environment then. Without it the app shows signed-out states while Chrome shows the fixtures.

## 7. Verify, screen by screen

1. `npx next-native check`: flags potential web islands and dropped CSS. Confirm with `inspect`. For an unexpected web island,
   look for browser-only calls such as `canvas.getContext("2d")` in imported helpers. Isolate that code with a
   `.native.ts` twin or an `isNative` guard (see [web islands](writing-code.md#web-islands)).
2. `next build` (the app's build script) must pass: types, routes, server/client boundaries.
3. Chrome at a phone viewport (402 × 874, touch) next to the Expo app's screenshots: next-native draws what Chrome
   draws, so a difference there is the port's.
4. The simulator / emulator: `next-native dev ios`, then `screenshot`, `navigate`, `tap --text`, `inspect`
   (debugging.md). On a loaded machine judge on a release build (`run ios --release`) rather than a slow dev session.

## 8. Known gaps

| gap | what to do |
|---|---|
| text is ~0.5 % narrower than React Native's (next-native measures as Safari / Chrome): a borderline paragraph can wrap one line shorter | none; do not tune widths to match Expo |
| RN Yoga vs CSS: a `flex-1` child with `flex-basis: 0` and centred text can sit a few pt off | follow Chrome; adjust the class if it matters |
| no native header bar / stack header | the page's own header (§2) |
| "Discard changes?" on the back swipe | a `navigation` `navigate` listener that calls `preventDefault()` on a cancelable traversal (limits.md); `beforeunload` never fires |
| the whole address book, local notifications, SQL, background work | your own module (device-and-native-code.md "Expo modules without a built-in"), or leave the feature out and say so in the UI |

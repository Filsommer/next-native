# The app shell: tab bar, splash, safe areas, haptics, pull-to-refresh, accessibility

Use width queries to choose how much fits in a window. An iPad can have a narrow window and a
foldable can have a wide one. For device-specific features see [device kind](writing-code.md)
and [device variants](styling.md). Catalyst and iPad apps on Mac report `desktop` even in a small window.

## The native tab bar (`@next-native/core/tab-bar`)

Headless, Base UI style. Parts and props (from `src/tab-bar/types.ts`):

* `TabBar.Root`: a `<nav aria-label="Tabs">`. `className`, `style`, `render`, `navigationStyle?: "app" | "web"`
  (provisional; default `"app"` in the app, `"web"` in browsers).
  [Choose the bar and scroll behavior](native-options.md#tabs-and-navigation) with
  `look` (`web` by default, `system` or `sidebar`) and `minimize` (`never` by default,
  `automatic`, `on-scroll-down` or `on-scroll-up`).
* `TabBar.Tab`: `href` (the tab's first page), `match?: string | string[]` (more path prefixes that belong to the
  tab; `/` matches only itself, the most specific tab wins), `icon`, `symbol` (an SF Symbol name for the iOS system
  bar), `badge` (count, text or element), `prefetch`, `className`/`style` (a value, or in client components a function
  of `{active}`), `render`; other props (`data-testid`, `aria-*`) go to the link. The current tab gets `aria-current="page"` and `data-active`: style it with
  `aria-[current=page]:`.
* `TabBar.Action`: a button item that is never the current tab (a cart that opens a sheet); `icon`, `symbol`,
  `badge`, `onClick`.

All three forward `ref`. Their `render` accepts an element or `(props, state) => element`.
`className` and `style` accept values or state functions. Root state is `{ navigationStyle }`,
Tab state `{ active }` and Action state `{}`. Both items use `children` for the label.
Tab `prefetch` takes boolean, `"auto"` or null. Use `tabMatches(pathname, href, match?)` for one tab.
`currentTabIndex(pathname, tabs)` compares `{ href, match? }` entries, returning the first longest match
or −1. Types are `TabBarNavigationStyle`, `TabBarRootProps`, `TabBarRootState`, `TabBarTabProps`,
`TabBarTabState`, `TabBarActionProps` and `TabBarActionState`. See [bar styles](styling.md).

```tsx
// app/(tabs)/layout.tsx: a server component is fine
import { HomeIcon, SearchIcon } from "lucide-react";
import { TabBar } from "@next-native/core/tab-bar";

export default function TabsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <TabBar.Root look="system" className="fixed inset-x-0 bottom-0 grid grid-cols-2 border-t bg-background">
        <TabBar.Tab href="/" match={["/product"]} icon={<HomeIcon />} symbol="house">Home</TabBar.Tab>
        <TabBar.Tab href="/search" icon={<SearchIcon />} symbol="magnifyingglass" badge={2}>Search</TabBar.Tab>
      </TabBar.Root>
    </>
  );
}
```

* **The bar belongs to the layout that renders `TabBar.Root`** (the web's own rule). Put it in a route-group layout:

  ```
  app/layout.tsx            html/body, no tab bar
  app/(tabs)/layout.tsx     TabBar.Root
  app/(tabs)/page.tsx       /          first tab
  app/(tabs)/todo/[id]/...  /todo/1    pushed inside that tab: the bar stays
  app/completed/page.tsx    /completed pushed over the bar, full screen (as in Expo Router)
  ```

  Pages that share the layout rendering `TabBar.Root` keep the bar (each tab has its own back stack, a re-tap
  returns to the tab's first screen); a link to a page that does not share that layout pushes it over the bar, full
  screen; back and the back swipe return to the tab with its bar (the system bar of `look="system"` slides out with
  the tab's page and back in with it, like UIKit's `hidesBottomBarWhenPushed`; on iOS a push whose layouts above the
  page draw nothing around it, inside the tabs too, is a real UINavigationController push with UIKit's back swipe; a
  layout with its own header, text or fixed bar can keep both pages in one controller). Opened cold or by a deep
  link, a page that does not share the `TabBar.Root` layout shows alone (no bar, no back); a link from it into the
  tabs keeps it below them, and back from a tab's first page returns to it (both platforms). The `(tabs)` folder
  name does nothing by itself; a bar in `app/layout.tsx` is on every page.
* **Page motion.** For an ordinary link inside the page, check what stays on screen.
  A layout that only wraps `{children}` can still give you a full UIKit screen. A shared header, footer or
  custom tab bar normally keeps the page in one controller. Inner content then changes in place.
  The system iOS tab bar is outside that controller. Android checks the bounds of the changing area.
  Test both platforms. A link in the shared menu can switch sections even when a link in the page would push.
* **Give users a visible way back.** Use `router.back()` when the user arrived from another page.
  For direct entry, provide a link to a known parent. On iOS, test canceling and completing Back on a native
  screen. Set `data-native-back-swipe="off"` to disable the iOS page swipe and Android preview.
  Android system Back still returns to the previous entry.
  Check Back with any cart or drawer open and again after closing it. On iOS, `showModal()` blocks the page swipe.
  A custom fixed panel with `role="dialog"` or `role="alertdialog"` and `aria-modal="true"` also blocks the swipe
  while the panel is visible in the viewport. Provide a Close control. Use modal semantics only for a modal panel.
* **To move the header with the page**, import one header component in each page. Keep shared state in a
  provider above the pages. Check other shared elements too, including fixed drawers hidden by transforms.
  For a simple title that scrolls with the content, iOS also supports `data-native-push="screen"` on the layout
  element. One React tree supplies both screens and the outgoing layout can be a still image.
  Avoid this option for fields, playing media and sticky bars. Android ignores it.
* **Explicit motion.** Set `native-segment-transition-slide`, `native-segment-transition-fade` or
  `native-segment-transition-none` on the element around `{children}`. The property is inherited.
  The fade takes 200 ms. Reduced motion makes it instant. View Transitions take priority.
  Set `data-native-back-swipe="auto"` on the same wrapper for layout-based iOS swipe and Android Back preview.
  `on` and `off` override layout. During migration, an omitted option retains the old animation-based default.
* **iOS, `look="system"`**: UIKit's own `UITabBar` (Liquid Glass on iOS 26) replaces your markup: labels, the SF
  Symbol of `symbol` (else your inline `<svg>` as a template image), badges, the current tab's CSS color as tint.
  Use `look="sidebar"` for the iPad sidebar or `look="web"` to keep the authored bar.
* **iPhone Duo (iOS 27.1+)** puts system tabs on the trailing edge. In a wide layout, use
  `[data-nn-platform="ios"][data-nn-device="foldable"] .dock { --native-tabbar: system; }`
  on the tab root and hide any separate web rail under the same condition. Both displays match `foldable`.
  With `viewportFit: "cover"`, use the left and right safe-area insets to keep content clear of the bar.
* **Smaller on scroll**: `minimize="on-scroll-down"` beside `look="system"` shrinks the iOS 26 bar to the current tab's
  button while the page scrolls down (UIKit's minimize; it comes back at the page's top or on a tap) and slides the
  Android bar away (back on the way up); `on-scroll-up` minimizes on the way up (a chat), `automatic` the platform's choice, `never`
  off. Keep the page's room for the bar. It is read at the first system tab bar (adding it in a running `dev` needs a
  restart). While a persistent sheet (`Drawer modal={false}`) rests on the bar, the bar stays whole on both.
* **Tab switch motion**: `native-tabbar-transition-none | -fade | -slide` on `TabBar.Root` (system bar or your markup):
  none = at once (iOS's default, UIKit's), fade = Material 3's fade-through (Android's default, Material's choice for a
  navigation bar), slide = the contents move sideways by the tabs' order. Only the tab's content animates (the bar and
  the layout's fixed boxes stay); variants work (`ios:native-tabbar-transition-fade`); keep the platform defaults
  unless the app has a reason.
* **Past CSS** (fonts, `UITabBarAppearance`, an iOS 26 bottom accessory, an own Android bar): a class conforming to
  `NNTabBarCustomizing` in `native/ios` / `native/android`, see device-and-native-code.md. Try CSS first.
* **Android** uses your markup by default. With `look="system"` (`system`), a Material 3 rail replaces it
  when the viewport is at least 600 dp wide, the window is at least 480 dp tall and the device is outside
  tabletop posture. `look="sidebar"` (`sidebar`) keeps your markup even at 840 dp wide.
  Choose `look` in your component when the platforms need different values.
* **Web**: the bar is headless, a plain `<nav>` of next/link links. Style it for the web yourself, or show it only in
  the app with the platform variants, e.g. a bottom bar in the app and your own sidebar on the web:
  `<aside className="native:hidden">…</aside>` + `<TabBar.Root className="fixed inset-x-0 bottom-0 hidden native:grid …">`
  (for logic use `isNative` from `@next-native/core/platform`). Render the
  `TabBar.Tab`s from a server component: tabs inside a `'use client'` wrapper are not compared with each other in
  browsers (nested hrefs could both be current there).

## Splash screen

* The launch screen comes from the Web App Manifest (`app/manifest.ts`: `background_color`, the largest `icons` entry);
  `next-native.config.json` `splash` overrides it: `image` (a path from the app folder, or `{light, dark}`), `imageWidth` (pt/dp, 120),
  `backgroundColor` (CSS colour or `{light, dark}`), `until` (`"first-frame"` default | `"content"`: hold it for a dynamic
  home, `timeout` ms, 3000), `animation` (Lottie `.json`, animated `.webp`/`.png`/`.gif`, muted `.mp4`), `animationWidth`
  (or `"full"`), `exit` (`"none"` | `"fade"` | `"zoom"`), `android.animatedIcon` (an AnimatedVectorDrawable XML),
  `android.animatedIconDuration` (ms, default 1000) and `android.brandingImage`. Set `image: false`
  to omit the image. Exit defaults to fade with an animation and none without.
* An intro's first frame must be the launch image (same logo, size, colour): the native overlay starts it on the first
  frame over an identical picture. A Lottie animation links Lottie only for that app.
* Your own animated markup: `import { Splash } from "@next-native/core/splash"`, `<Splash.Root until="animation"|"content"|"done"
  exit="zoom" className="fixed inset-0 …">…CSS animations…</Splash.Root>` in the **root layout** (a server component;
  in a client component it draws nothing). `Splash.done()` from a client component ends `until="done"`. The web renders
  nothing unless `web` (`true` | `"once"`). Root accepts `children`, `className`, `style`, `timeout` in ms,
  `until` and `exit` (defaults animation and fade).
* A dynamic home shows its `loading.tsx` at launch only when its shell is prerendered (`cacheComponents: true`); with
  `until: "content"` the splash stays until the page is complete instead.
* Android can draw the server content after 200 ms if the client hasn't committed.
  If a commit is waiting for layout, Android can hold the first draw up to 1,500 ms
  from the same first pre-draw. Slow client content may still appear later. Test a cold
  launch with the real splash and check the first usable control.
* iOS caches launch screens: uninstall the app once after changing the splash.

## Safe areas, status bar, dark mode

Set `viewport` in a server layout or page. Choose what should appear behind the clock.

* **Default** (no `viewportFit`). The page starts inside the safe area. The values of `env(safe-area-inset-*)` are 0.
  Content can still scroll behind the clock. An opaque `sticky top-0` header extends its background into that area.
  A `fixed` header below the clock can leave this area transparent.
* **Solid color**. Without `cover`, set `themeColor` in `viewport` to paint the strip on iOS and Android.
  Use `media` entries for light and dark colors. Set `html[data-theme="dark"] { color-scheme: dark }`
  and a matching `light` rule for an in-app switch. An explicit single scheme on `html` selects
  that strip variant even when the OS differs. An unset scheme, `normal` or `light dark` follows
  the OS. A class name alone doesn't set the scheme.
* **Edge to edge**. With `viewportFit: "cover"`, the header background must reach the top edge if it should hide
  scrolling text. Put `pt-[env(safe-area-inset-top)]` on the header itself. Padding moves its controls below the clock.
  A transparent background still lets text show through. Use `h-dvh` for full screens and
  `pb-[max(env(safe-area-inset-bottom),0.75rem)]` on bottom bars. Use the same CSS in the browser.
* **Image at rest, protection on scroll**. With `@next-native/core/tailwind.css`, put `native-edge-soft` or
  `native-edge-hard` on `<html>` or `<body>` (CSS: `--native-scroll-edge: soft` or `hard`). On iOS 26 and later
  these select the system scroll effect. Android uses a gradient or a solid strip in the page background color.
  The effect is off by default (`native-edge-none`). Browsers ignore it.
* **iOS push and Back.** UIKit can expose the area behind a screen's rounded corners.
  Set an opaque page background to control that color. The router follows the resolved screen
  canvas and keeps the launch background before paint or under a translucent canvas.
* **Document sheets** inset their own viewer on both platforms. This applies to
  [links to files](client-only.md#bundled-files). For your own route see [presentations](presentation.md#routes).
* **Test**. Scroll past the first banner until text passes the clock. Check the clock and header in light and dark
  mode. Open a detail page, cancel a Back swipe, then complete it. If the chosen background disappears during
  navigation, record the route and gesture before changing the app.
* `env(keyboard-inset-height)` follows the keyboard. For chat, `viewport: { interactiveWidget: "resizes-content" }`
  shrinks the layout viewport to the keyboard.
* Dark mode follows the system through `prefers-color-scheme` (Tailwind `dark:`), or the `<html>` class/attribute that
  next-themes sets, with its `color-scheme` (`enableColorScheme`, or `documentElement.style.colorScheme = "dark"`):
  a page that sets no colours gets the dark canvas and light default text, as in Chrome. Theme presets that set custom
  properties on `<html>`'s style from a client component
  (`document.documentElement.style.setProperty("--primary", "#16a34a")`) restyle the native pages too. A `:root`
  `@media (prefers-color-scheme: dark)` block beside `:root.light` / `.dark` overrides follows the class, as in
  Chrome: `<html class="light">` stays light on a dark phone.

## Haptics

Platform defaults: no haptic on plain taps; native controls play theirs (a Switch toggling, a long-press context menu,
a sheet's detent). Add `data-native-haptic="light"` to a button or its ancestor. Activation plays it.
Disabled elements stay silent. Other choices are `medium`, `heavy`, `soft`, `rigid`, `selection`, `success`,
`warning` and `error`. Use `none` to mute and `auto` for the default. For feedback after async work use
`navigator.vibrate(ms | pattern)` (impacts by length), or `import { impact, selection, success, warning, error } from
"@next-native/core/haptics"` (web build: `navigator.vibrate` where it exists, else nothing). All go through the platform
APIs. `impact(style)` accepts light (default), medium, heavy, soft or rigid. The user's System Haptics / Touch feedback setting applies.

## Titled alerts

`alert()` / `confirm()` / `prompt()` are the system alerts (OK / Cancel, no title). React Native's `Alert.alert(title,
message, buttons)`: `const i = await alert({ title, message, buttons: [{ label, style: "cancel" | "destructive" |
"default", onPress }] })` from `@next-native/core/alert` (UIAlertController / AlertDialog; a modal `<dialog>` in the web build;
default one "OK"). Resolves to the pressed button's index; back (Android) / Escape (web) presses the cancel button, and without one does
nothing (-1 when it closed without a button: the activity went away). It blocks the page's JS while open, as `confirm()`
does.

## Pull-to-refresh

A React Native `RefreshControl` becomes `import { PullToRefresh } from "@next-native/core/refresh"`: a `div` that gives the
page the platform's control (UIRefreshControl / a Material-style indicator). Without `onRefresh` (server pages) a pull
runs `router.refresh()`. With it the spinner stays until its promise settles. The page uses its first owner
outside an overflow box (nested ones use the outer owner, an
inner `onRefresh` never runs); an owner on / around / inside an `overflow-y: auto` box owns that box, and a pull at
the top of a box runs the innermost box's owner. A list in its own `overflow-y: auto` box
under a fixed header (RN's `ScrollView` below a header) gets the control on that box: put the `PullToRefresh` on the box
(`className="flex-1 overflow-y-auto"`), around it (its only child) or inside it; the spinner shows under the box's top
edge. `tint` = RN's `tintColor` (a CSS colour, `light-dark()` works; `"transparent"` hides the system spinner for an
app-drawn loading row). `overscroll-behavior-y: none` on the root (or the box) turns the pull off. A skeleton in the `PullToRefresh`'s place while `onRefresh` runs is fine (the spinner goes with it); `router.refresh()` inside `onRefresh` keeps the spinner until the
promise settles. The web
renders the div alone.

## Accessibility

Write accessible HTML as for the web; nothing native to call:

* Real elements first: `<button>`, `<a href>`, `<label>`, `<input>`. A clickable `<div>` needs `role="button"`,
  `tabIndex={0}` and an `onKeyDown` for Enter/Space, exactly as on the web (the runtime activates native buttons only).
* Mark required fields with `required` and give them visible labels. UIKit adds a Required hint,
  which users can disable. Android exposes the platform required flag from API 36. Name links with
  meaningful text. Android supplies the link role and reports focused checkbox changes on API 36+.
* Associate each checkbox with a wrapping label or `htmlFor`. Explore the words for a second box
  after touching the first and confirm that double-tap changes the second. Android now redirects
  label hits to the control and includes disabled options in single-choice list positions.
  Verify disabled items stay unavailable. Group announcements can still be missing.
* For a toggle, keep the button name stable and update `aria-pressed`. iOS exposes a button
  with the selected trait when pressed. Android exposes a checkable ToggleButton.
* Prefer a labelled `<input type="range">` with `min`, `max`, `step` and a value. It exposes
  a Slider on iOS and a SeekBar on Android. Use `aria-valuetext` for a human-readable value.
  For `role="slider"`, supply `aria-valuemin`, `aria-valuemax` and `aria-valuenow`. Handle
  Right/Left for increment/decrement or Up/Down with `aria-orientation="vertical"`.
  Verify spoken state and adjustment on both phones. An accessibility tree can't confirm speech.
* Focus styles: `focus-visible:ring-*` (keyboard only); `focus:` also matches script focus. Taps never focus buttons.
* Move focus with `ref.current.focus()` (any focusable element, `tabIndex={-1}` for a non-interactive target), read it
  with `document.activeElement`. Keep the trigger mounted. With the focus-return fix, closing a modal
  restores accessibility focus to the activated opener after the page is exposed, even when another
  control held DOM focus. If the opener disappears, choose a logical next target.
  On iOS, Back to a retained page restores its open dialog's backdrop and modal isolation.
  Test two different triggers in succession with VoiceOver and TalkBack. Check the next swipe as well.
  Dismissal can repeat the opener. Back can miss the originating link.
  A DOM focus check alone cannot establish what the screen reader announces.
* A hand-made dialog (`role="dialog"` + `aria-modal="true"`) keeps VoiceOver / TalkBack inside only while focus is in
  it (WebKit's and Chrome's rule): focus it on open (`tabIndex={-1}` or its first control) and the opener on close,
  name it (`aria-labelledby`). Radix / Base UI dialogs do all of it.
* Screen titles as `<h1>` / `<h2>` (or `role="heading"` + `aria-level`): otherwise heading navigation finds nothing.
* Announce status changes with a live region (`<p role="status">`, `aria-live="polite"`), errors with
  `role="alert"`; toasts (sonner, Base UI) already announce.
* `native-ripple` (Android ripple, opt-in) and iOS's Button Shapes setting need nothing else from the app.
* The Base UI shims carry Chrome's names and states: a Checkbox / Switch / Radio is named by its `<label>` (read
  once), tab panels by their tab, menus by their trigger, groups by their GroupLabel, menu checkbox / radio items
  `aria-checked`. TalkBack walks a persistent sheet (`Drawer modal={false}`) between the page and the tab
  bar. Differences: an inline `<label>`'s text next to the control it names is read again; an empty `role="separator"`
  is a VoiceOver stop; a Select trigger is a pop-up button natively (`combobox` in Chrome).
* Dynamic Type / Android font size do not scale px or rem text (as Safari / Chrome). Opt in as for the browsers:
  `font: -apple-system-body` (iOS, Safari's; also inside `@supports (font: -apple-system-body)`, true on iOS only) and `<meta name="text-scale" content="scale">` (Android, Chrome's).
* Tables, tabs and lists need only their real markup: `<th>` (with `scope`), `role="tablist"` / `role="tab"`. A long
  list should be next-native's virtual list (it says every row's place); `aria-posinset` / `aria-setsize` on a window
  you render yourself are not read (as in Chrome on Android).

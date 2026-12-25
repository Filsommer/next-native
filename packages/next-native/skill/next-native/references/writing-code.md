# Writing code that renders natively

What stays native, what becomes a web island and why, UI libraries, native HTML, styling, data, view
transitions, the client cache, AI chat screens and long lists.

## Web islands

Use a small client leaf for code that needs a browser. Put `"use web"` alongside `"use client"` at
the top of that file to force a web island. Keep the same exports in a replacement. A sibling
`Chart.native.tsx` replaces `Chart.tsx` in native JS. Resolution tries `.native.tsx`, `.native.ts`,
`.native.jsx`, `.native.js`, `.native.mjs` in that order. For native views see
[Swift and Kotlin overrides](device-and-native-code.md#native-overrides).

| next-native.config.json | Choice |
|---|---|
| `dom.fallback` | `"web"` (default) sends detected DOM dependencies to a web island. `"off"` leaves them native, where unsupported calls can fail. |
| `dom.strict` | Default false. True fails the build on unresolved DOM findings. Choose a boundary or replacement explicitly. |
| `dom.web`, `dom.native` | Arrays of app paths or package names. Force web rendering or mark false positives respectively. The compiler merges the keys of `next-native.web-islands.json` into `web`. `recorded` is derived. |
| `dom.preload` | `"lazy"` starts on first use, `"idle"` warms after launch at a memory cost. |
| `dom.browser` | Package name or list for SDKs needing browser-like globals. This does not supply a full DOM. |
| `aliases` | Map an import specifier to a replacement such as `"./native/chart.tsx"` for the native bundle. |
| `islands.loading` | Release `"split"` (default) loads chunks on demand. `"lazy"` uses one file. See [Web APIs](web-apis.md) for `islands.webApis`. |
| `reactCompiler` | Follow next.config by default. Override with true, false or a babel-plugin-react-compiler options object. |

* **What stays native**: Server Components always. Client components too, unless they use the DOM: the islands build
  scans each client module's code (an AST scan of the code tree-shaking keeps: comments and strings do not count) for
  DOM globals (`document` beyond the few members below, `HTMLCanvasElement`, `DOMParser`,
  `customElements`…), DOM-node members (`querySelectorAll`, `getContext`, writing markup into `innerHTML` / `outerHTML` (but `el.innerHTML = "1,234"`,
  a value that provably holds no markup, is the element's text; reading `innerHTML` / `outerHTML` is native: the element's
  markup as Chrome serializes it, LIMITS for what the native tree lacks), `appendChild`,
  `ownerDocument`…) and react-dom APIs the runtime lacks (`createPortal`, `findDOMNode`, `react-dom/client`). These
  are provided natively and do not count: `ResizeObserver`, `IntersectionObserver`, `MutationObserver` (records of what
  JS renders and writes, not of server-rendered markup), `setPointerCapture`, a ref's geometry
  (`getBoundingClientRect`, client/offset/scroll sizes, `scrollTo`, `scrollIntoView`), `getComputedStyle` of an
  element or of `document.documentElement` / `document.body` (its custom properties, `getPropertyValue("--chart-1")`,
  are the shown page's, light or dark, as the CSS writes them: theme colours for charts and @react-spring/web), `new Image()`, `document.cookie` / `getElementById` / `querySelector("#id")` (a server-rendered element's
  `scrollIntoView()`, `scrollIntoViewIfNeeded()` and `getBoundingClientRect()` too: "jump to section" buttons, a table
  of contents) / `documentElement`'s
  theme class and custom properties (`document.documentElement.style.setProperty("--primary", v)`, `removeProperty`,
  `cssText`: a theme preset or colour picker restyles the native pages, as an element's `style.setProperty("--x", v)`
  restyles what it contains), the page's head read-only (`document.title` get / set, `document.head`, head queries such as
  `querySelector('meta[name="csrf-token"]')` / `querySelectorAll("link[rel=alternate]")`; appending to the head needs a DOM,
  except a `<style>` element: a run-time stylesheet applies natively, made through the global `document` or a document
  the code was given (`doc.createElement("style")`, UI SDK's; limits.md);
  iOS: a navigation to a page that was not prefetched, always in dev, shows the new route before its content arrives:
  `usePathname()` is already the new path while `document.title` is still `""` for a few hundred ms, so read the title
  in an effect of a component the page itself renders, or read it again while it is `""`),
  `localStorage`/`sessionStorage`, `indexedDB`, `matchMedia`, `navigator.share`/`clipboard`/`vibrate`, `WebSocket`,
  `EventSource`, `MessageChannel` (cookies as Chrome sends them; sockets close with code 1006 when the OS drops them:
  reconnect on `close`). Not there: `Worker` / `SharedWorker` (the file that constructs one becomes a web island).
* **"Am I in a browser?" checks**: `typeof window` is `"object"` in native client components, as in Chrome (test it for "client or
  server"). `typeof document` is `"undefined"`, so DOM code behind it takes its no-DOM path and the file stays native,
  except where the guarded code needs nothing native client components lack: a `typeof document` test whose branch has no DOM the scan
  counts (document-lite's `cookie`, `title`, visibility, listeners, `activeElement`, `defaultView`, the target of
  `createPortal(content, document.body)` with a named `createPortal` import from `react-dom`, or no `document` at all)
  takes the browser path, also at each test of a name kept from it (`const isDocumentDefined = typeof document !==
  "undefined"; … if (isDocumentDefined) …`), and so does an `isBrowser()` function that only tests `typeof window` /
  `document` (Supabase's browser client keeps its session in cookies, SWR / react-query refetch on visibility, Base UI
  parts get their refs). A test whose value leaves its module (an exported `isBrowser` value) stays false natively: dev
  and `next-native check` name it; write `typeof window !== "undefined"` there. Guarded code that uses DOM the scan
  counts (also through the module's own functions) keeps the no-DOM answer; what the module does not show takes the
  browser path: a DOM helper imported from another file (the file becomes a web island), a method called on a
  parameter. Keep such a test around the document-lite use alone. `process.browser` is `true` and `global` is the
  global object, as in Next's client bundles.
* **Where it shows**: the build output and `inspect` name every web island with the import chain that caused it; dev
  builds log `Web island: <file> needs a DOM (…)` and count them on the floating dev button (the NN mark, both platforms;
  a drag moves it to another corner), whose tap lists each web island and why; its *Highlight* outlines them in red on
  screen (a tap on one shows why). A DOM use makes the *deepest app module on the chain* a web island, so keep DOM code in a small leaf
  component. In `dev`, a new or deleted client module is classified when it appears (a new chart component becomes
  its web island as a patch), but a module already loaded keeps its classification:
  **restart `next-native dev` after adding or removing a DOM use in an existing file** (or `"use web"` / a `.native` variant), or you will keep seeing the old one.


* **Calls to native code from a web island return promises.** Pass data such as `canEdit` for render decisions.
  A test such as `if (canEdit())` treats the promise as true even if its result is false. Use `await` in an event
  handler. Use JSON values for arguments. Keep state updates with the code that owns the state. For example,
  define `const increment = () => setCount(n => n + 1)` in the native provider and call `await increment()`
  from the web island. Passing the updater function as an argument rejects the call before native code runs.
* **Inside a web island** the page is laid out at the island's width, but the viewport is the app window's, as in
  Chrome: `sm:`/`md:`/`lg:` and other `@media` width / height / orientation conditions (also `<link media>`,
  `<picture><source media>`, `<img sizes>`, `@import … <media>`), `matchMedia` (with `change`),
  `innerWidth`/`innerHeight`, `vw`/`vh` and `resize` on rotation follow the window, not the island's box (container
  queries stay per container); `resize` fires when the window changes, not when the island's own box does. A hamburger `sm:hidden` in a narrow island hides at 820 px as on the website. `vw`/`vh` (and `svh`/`dvh`/`lvh`, `vmin`/`vmax`) follow the window in
  the build's CSS, inline styles (`style={{minHeight: '100vh'}}`) and rules added at run time (`<style>`, Emotion's
  `insertRule`). An island taller than the screen at the top of the page's scroll (a whole-page island under a
  DOM-using provider) scrolls with the native page: its page is the screen's height and its document is scrolled as far as the
  page, so `scrollY`, `scroll` events, IntersectionObserver reveals (`whileInView`), `position: sticky` and scroll
  timelines work as in Safari / Chrome, and its own `scrollTo` / `scrollIntoView` scroll the native page (same-document
  hash links `<a href="#x">` do not: they go to the app's router). Below native content (a native header above the
  island) it does not: scrollY stays 0 and reveals fire at mount. Limits: a smaller island's page is never scrolled
  (scrollY 0), so its `innerHeight` is its own height; do not size the page from `innerHeight` in JS, use `100vh` /
  `min-h-screen`. An `h-full` / `flex-1` web island fills its parent's definite height; in-flow content taller than
  a flexed or % parent still grows it, as in Chrome, but a px parent (`h-[120px]`) keeps an `h-full` island at most its
  height and cuts the rest (the island does not scroll; Chrome paints the overflow): give that parent `min-h-*` instead
  of its px height (the island grows it), or `overflow-y-auto` with a root that does not fill (it scrolls). A root that
  does not fill keeps its content's height and overflows a px parent (or `<html class="h-screen">`), as in Chrome. Under a `calc(100% - …)` parent, a % height in an auto-height box or
  `aspect-ratio` the island gets 0 px: give its root a px / `vh` height or `min-h-*`.
* **Focus and the keyboard in a web island** work as in the browser: a library that focuses a field from a tap (a
  combobox's input on its trigger, cmdk's search field, in the handler or an effect of the render) shows the keyboard,
  Enter keeps it, a menu's pick returns focus to its trigger, and a tap on native content or a native field taking focus
  blurs the island's focused field (`blur` / `focusout` run), as it ends editing of native fields. iOS only: a `focus()` from a
  timer after the tap (`setTimeout`) gets no keyboard; focus in the handler or an effect instead.
* **A web island out of sight for 3 s** (its screen covered by a push, its tab not shown) gives its WebView page back
  and mounts again with its props when it shows, so its own state starts over (as a push unmounts it on the web); one
  its own page hides (`display: none`) keeps it. Keep state that must survive in props, the URL or `localStorage`.
  `next/link`s inside a web island prefetch as native links do; on iOS a drag that starts in a web island (a map) never
  starts the content back swipe (the edge swipe still goes back).
## Writing app code

* **UI libraries**: shadcn/ui on Base UI (`npx shadcn@latest init --base base`), Radix, React Aria
  (`react-aria-components`, shadcn's `-b aria`, and HeroUI v3 on it) and UI SDK (`@ui-sdk/react/<component>`): the app
  bundle swaps them for native-backed shims with the library's props, slots, render props and `data-*` attributes, and
  your `components/ui/*` stay unchanged (package README "shadcn/ui on Base UI", "shadcn/ui on UI SDK"). A file using a
  part a shim lacks keeps the real package: React Aria's drag and drop, GridList, Tree, Color*, DateField, NumberField,
  Toast and its DOM hooks (`usePress`, `useFocusRing`) are web islands; UI SDK's Combobox, Calendar, DatePicker,
  `SelectInput` (search, async options) run the real UI SDK (native where it needs no DOM the runtime lacks). React
  Aria forms: `validationErrors`, `validate()`, `isRequired` check natively on TextField / SearchField; Select,
  ComboBox, RadioGroup, CheckboxGroup show server errors and `isInvalid` but are not checked at submit. Overlays
  look as on mobile web, drawn natively from your CSS: Dialog/AlertDialog the centered card over its backdrop, Sheet
  from its `side`, DropdownMenu/Select/Popover anchored to the trigger, ContextMenu at the finger of a long-press,
  Drawer a native bottom sheet (`modal={false}` with `open` kept true: a persistent sheet, never dimmed, the page
  behind takes taps, `native-glass` on its content = iOS 26's glass sheet; open issues in limits.md), tooltips never on touch, HoverCard on a long-press, NavigationMenu's content under the
  tapped trigger (Radix's: in its Viewport where your wrapper places it, sized to the open item); Menubar (one menu
  open at a time, a tap on another trigger switches), Command (cmdk) and InputOTP are native; Combobox, Calendar (react-day-picker: a layout gap),
  Resizable are web islands (the dev button lists why). For system popovers, dialogs, drawers and tooltips,
  set `"presentation": "system"` in next-native.config.json or put `data-native-overlay="system"` on the popup in
  `components/ui/*`. sonner toasts work; `@vercel/analytics`' `<Analytics />` and `track()` send their
  page views and events natively (no WebView; development only logs them), `<SpeedInsights />` renders nothing
  natively (no Web Vitals there); a provider that only renders `{children}` (or `null`) and uses the DOM only in an
  effect (Clarity's snippet, a gtag script, posthog-js) stays native around the page: its effect is skipped where it
  throws, and so are the listeners and promise callbacks it registers (dev warns once, naming the file; a release build
  lists the guarded files); give it a `.native.tsx` variant for a native version; see [animations](animations.md) for glimm, Lottie, Motion, drag and layout. Rive stays a web island.
* **shadcnmaps** rendered native SVG for World, Japan, USA and California on the iOS simulator and Android emulator.
  A Server Component can render the registry component. Use a Client Component for `onRegionClick`.
  US state selection and tooltips worked, as did the California zoom and pan buttons. Tapping outside dismissed
  the tooltip on all four maps. For a persistent selection, consider `showTooltips={false}` and display the selected
  name below the map. Give small regions a list alternative.
* shadcn's Carousel (Embla) is a native scroll view with Embla's API and options: slides rest where Embla puts them,
  `loop` loops natively (no duplicated slides), autoplay / auto-scroll / class-names plugins work; other Embla plugins
  (fade, wheel gestures) make their module a web island; `direction: "rtl"` is not native (use `"use web"`).
* **Small animations**. CSS opacity, blur and transform transitions, damped `linear()` on an SVG path, a
  `stroke-dashoffset` draw-in and `clip-path: inset()` wipes ran natively in the iOS simulator and Android emulator. Keep both insets in the same reference box. For a moving
  label, `left: clamp(0px, calc(100% * var(--x) - 36px), 184px)` kept a 72px label inside a 256px track.
  Browser Web Animations (`Element.animate()`) need a web island. The compiler detects a direct unguarded
  `ref.current.animate(…)` on a host element. Use `"use web"` for indirect calls. A component importing a
  registration-only `customElements.define` script also needs the island around the component.
* **Native HTML** (see `docs/COMPAT.md` for the full table): text inputs, textarea, select (native menu), checkbox/radio, range,
  date/time/datetime-local/month/week, `type="file"` (+ `capture`: camera/photo library), `<input type="color">` (iOS color well or Android picker), `<video>`/`<audio>` (AVPlayer / MediaPlayer; `<track>` WebVTT captions in the platform's caption style, `textTracks`, `requestFullscreen()`), `<details>`/`<summary>`, `<dialog>`, the
  `popover` attribute, `alert()`/`confirm()`/`prompt()`, tables, inline SVG, `<img>`/`next/image`, `<form>` with Server
  Actions and the browser's constraint validation (`setCustomValidity()`, `reportValidity()`, `invalid` events,
  `:user-invalid`: keep native validation, no workaround needed). Needs a web island: `contenteditable`, Web Components, `<canvas>`, `<iframe>`.
* **Events as in Chrome**: `ref.current.click()` runs a tap's click (a hidden `<input type="file">` opens the picker;
  read a checkbox's new state in `onChange`, not `onClick`); `document` / `window` listeners hear native taps, keys and
  focus (outside-click hooks, `keydown` handlers), not taps inside a web island; Pointer / Touch Events and CSS
  `touch-action` as Chrome, and a non-passive `touchmove` that calls `preventDefault()` keeps the page still (long-press
  reorder lists). LIMITS ("Client components and libraries") lists the differences.
* **Styling**. See [CSS, Tailwind and runtime sheets](styling.md) for native utilities, extracted CSS and
  [CSS-in-JS compatibility](styling.md#css-in-js). A font service's stylesheet (`@import
  url("https://fonts.googleapis.com/css2?…")`, another origin's `<link rel="stylesheet">`) is fetched when the app
  builds and its fonts embedded (the build prints the size); `next/font` is the lighter choice. An inline SVG draw-in
  (one `stroke-dashoffset` keyframe animation or transition on a shape) is played by the drawing, no work per frame
  (see [limits](limits.md)); `stroke-dasharray` animations and several at once run per frame.
* **Platform logic** (client components): `import { platform, isNative, hasNative } from "@next-native/core/platform"`.
  `nativeRuntime` is null on the web or supplies `platform`, `abi`, `build` and optional `version`.
  `platform` (also the default export) is `'web' | 'ios' | 'android'` and `isNative` a boolean, both build-time constants; `hasNative("camera")`
  is a runtime check for features newer than an installed binary. Use the CSS variants, not `platform`, for styling.
  DOM code behind `if (!isNative)` (or `isNative ? … : …`, `if (isNative) return`) does not make the file a web island.
  The installed app's version: `appVersion` / `appBuild` (`"1.4.2"` / `"42"`, null on the web; config `version` /
  `build`), as expo-application's `nativeApplicationVersion` / `nativeBuildVersion`.
* **Device kind**. Import `device` and `useDevice` from `@next-native/core/platform`. Read `device.kind`
  in event handlers or analytics. In a client component, `const { kind, model, posture } = useDevice()`
  follows hinge changes. Kinds are `phone`, `tablet`, `foldable`, `desktop`, `web` and `unknown`
  (older binaries). Only a recognized Duo has `model: "iphone-duo"`. Posture may be `open`,
  `partially-open`, `closed` or absent. Use widths for layout and device kind for features and copy.
  In Server Components, import `requestDevice` from `@next-native/core/platform/server` and use
  `requestDevice(await headers())` with `headers` from `next/headers`. It reads the app's hints at
  request time. A baked page has no request. Use the hook for changes after the request.
* **Web and app differences** (the server's side; docs/guides/web-and-app.md): every request the app makes to its server
  (pages, Flight, prefetches, Server Actions, route handlers, images, animations, sound and video, WebSockets, update
  checks, web islands) carries `X-Next-Native: ios; app=1.2.0; build=42; os=26.4; kind=tablet` (`android; …`), and its User-Agent
  ends `NextNative <bundle id>/<version>`. Read it with `@next-native/core/platform/server`: `NATIVE_HEADER` names the header.
  `parseNativeHeader(value)` returns `{ platform, app, build, os }` or null. Use `nativeRequestInfo(await headers())` (or a
  `Request`, `NextRequest`, `Headers`; null for a browser), `isNativeRequest(…)`, `requestPlatform(…)` (`"web" | "ios"
  | "android"`: the label for logs, OTel span attributes, analytics). Set `initialRoute` in `next-native.config.json` for a
  normal launch. The existing `/login` page can show sign-in or redirect a user with a session. The website keeps `/`.
  This leaves later links unchanged. For optional redirects on later visits, use proxy.ts
  (`if (isNativeRequest(request) && WEB_ONLY.includes(pathname)) return
  varyOnNative(NextResponse.redirect(new URL("/login", request.url)))`; the app asks the server for every path the
  proxy's matcher covers, even a baked one). Purchases: `platform === "web"` → Stripe, else the store's in-app purchase.
  In a server component `platform` / `isNative` are the server build's (`"web"` / `false`, also when rendering for the
  app): ask the request there. The header is not authentication (anyone can send it): route and label by it, never grant anything by it. Caching:
  `varyOnNative(response)` on redirects / route handlers that differ by it; Next replaces Vary on rendered pages, so a
  CDN in front of `next start` needs X-Next-Native in its cache key.
* **iOS 26 Liquid Glass** (expo-glass-effect's `GlassView`): add `native-glass` (`native-glass-clear` for the clear
  style) from `@next-native/core/tailwind.css` to the element beside its web look: `bg-black/60 backdrop-blur-md native-glass`
  is Liquid Glass tinted by the background on iOS 26 (interactive on a button or link), and that CSS blur on the web,
  Android and older iOS. Nothing becomes glass without it; `hasNative("glass")` is the run-time check. The `glass:`
  variant styles what the glass needs on top (`bg-zinc-900 text-white native-glass glass:bg-white/40
  glass:text-zinc-900`): it applies only where Liquid Glass is drawn (iOS 26+, not under Reduce Transparency, following
  the setting live; never in web islands); `not-glass:` is the default look.
* **Platform controls.** `native-look-platform` paints switches and horizontal single-thumb sliders.
  Set `data-native-control="platform"` for plain selects and date or time inputs. Use `"web"` to reset a subtree.
  Add `data-native-picker-style="compact"`, `"inline"` or `"wheels"` for platform pickers. Styled menus and selects
  keep their markup. For the phone’s menu use Native Select (`<select>`). Check event timing in docs/guides/native-look.md.
* **Slow links**. For a route that reads data per request, add `loading.tsx` next to `page.tsx` or put a
  `<Suspense>` boundary around the slow child. Fetch the data inside that child. A parent that waits for the data
  can delay the fallback. After `next build`, use `check` or `doctor` to find routes without a loading state.
  Test the first tap and a repeat tap in a browser and a release build. If only the browser shows the existing
  fallback, report the route, link and timings before adding a second indicator. The generic spinner can be
  suppressed when the router expects a loading state (docs/REFERENCE.md “Instant taps”).
* **Data**: every Next data pattern works, none is required: Server Components / Cache Components (`'use cache'`,
  `fetch` caching), Server Actions (forms, `useActionState`, direct calls), route handlers (`app/**/route.ts`) fetched
  from client components with `fetch`, SWR or TanStack Query. The trade-off: a screen whose data comes only from
  client fetching shows its content after its JS runs; server-rendered data comes with the page payload, which links
  prefetch and release builds can embed (`bake`). Server Actions and request-time handlers need a server.
  A [static GET](client-only.md#bundled-files) can ship as a file. On-device data uses the web's APIs, unchanged: `indexedDB` (full IndexedDB over SQLite, one file per
  app: Dexie, idb-keyval, `idb`, query persisters work as in a browser), `localStorage` (persists), `sessionStorage`
  (lasts as long as the app process). A web island's IndexedDB is its WebView's own (hand such data over through props or
  the server); localStorage writes and `window` CustomEvents cross between web islands and native components (detail
  as JSON, async). There is no built-in SQL API on the device (use IndexedDB, SQLite on the
  server through Server Actions / route handlers, or a small module of your own: device-and-native-code.md "Expo modules
  without a built-in").
* For route and in-page motion see [animations](animations.md).

## Route state

* **Router details as Next's**: `router.push` / `replace` to the page shown with other
  search params keeps its client components mounted (state, focus, pending action promises) and re-renders it in place;
  `useRouter()` is one stable object; `element.id` / `e.target.id` is the id attribute. Differs: a push whose new page's
  client component suspends commits when the server answers (Next keeps it pending, so a `router.replace()` meanwhile
  replaces it instead of adding an entry). Android keeps a layout's client components and views across the pages
  under it too, except for modal routes, apps with parallel slots, view transitions,
  hard navigations and GET forms, and another deployment's page: those start them again (Chrome keeps them).
  `router.push` to a URL no link on screen prefetched waits for the server before it moves: `router.prefetch(href, {
  kind: "full" })` when the target is known (a row's tap) moves it at once.
* **A re-render of the page shown** (`router.refresh()`, a revalidating Server Action, a streamed update) is patched
  as React reconciles, on both platforms: elements that stay keep their views (inner scroll offsets, an opened
  `<details>`, typed text, running animations); keyed children pair by `key`, so an inserted or removed item leaves
  the others alone; a `loading.tsx` / Suspense fallback's content comes in as new elements (their enter animations
  play). Built anew: a keyed item the server moved (React moves it with its state).
* **Client cache**: as Next's router, natively too (dev and release): a dynamic page loads (and shows its
  `loading.tsx`) on every navigation unless next.config sets `experimental.staleTimes.dynamic` (seconds, default 0, with `experimental.staleTimes.static` defaulting to 300 for static entries) or the page
  exports `unstable_dynamicStaleTime`; a revalidating Server Action (`refresh()`, `revalidatePath`, …) clears it. Back
  and tab revisits show the page as it was left.
* **Page state through back / forward**: going back always shows the page as it
  was left (the native stack keeps it). With `cacheComponents` in next.config, as Next 16 does, a page left by going
  back keeps its client state (a counter, a picked option, an uncontrolled field) when forward or a link opens it again,
  for the last 3 pages per layout level; without `cacheComponents` such a page starts fresh, as in Next. Opened again by a link, a kept page whose
  `<Suspense>` / `loading.tsx` holes hold client components shows those holes' fallbacks until the page's whole answer
  arrives, then its kept client state (both platforms). Never kept:
  modal routes, pages freed under a memory warning.

## Scroll-linked UI

* **Avoid rendering on every scroll event.** Client JS shares the main thread with UIKit after startup
  on iOS and the layout thread on Android. `next-native check` flags scroll position in React state.
  Choose one of these approaches.
  * state that changes only when the UI does: `setHidden(el.scrollTop > 120)`, a direction flip (keep the last
    position in a ref; React skips a set to the same value);
  * a component that owns the effect listens to the scroller itself (`ref.current.addEventListener("scroll", …,
    { passive: true })`) and sets its own state only when it flips, so the page around it never re-renders;
  * a CSS scroll-driven animation (`animation-timeline: scroll()`, or `view()` with `animation-range: entry` / `cover`
    for "when this element enters the screen", `view-timeline`, `timeline-scope`), played on the UI thread with no JS
    per frame at all (see [limits](limits.md));
  * Motion's `useScroll()` → `useTransform` (number ranges, or strings of one unit: `["0%", "-50%"]`) / `useSpring` →
    a motion element's `style` `x` / `y` / `scale*` / `opacity` / `rotate`: drawn on the UI thread natively, no
    re-render per scroll (a function `useTransform`, colours or mixed units still re-render in JS each scroll event);
  * `React.memo` the heavy rows of a client-rendered list, so the screen's other state does not re-render them.
* For an observer-driven reveal, change one class or data attribute when the threshold
  is crossed. See [style updates on scroll](styling.md#style-updates-on-scroll).

## AI chat screens

* The usual shape works as written: an `h-dvh flex flex-col` shell, a `flex-1 min-h-0 overflow-y-auto` message list,
  the composer at the bottom, the reply streamed from a Route Handler (`fetch` + `res.body.getReader()`) token by token.
  Follow the end with a ref: a ResizeObserver on the list's content writing `scrollTop = scrollHeight` while the reader
  is near the end, `onScroll` deciding "near" (use-stick-to-bottom's 70 px), a "scroll to bottom" button otherwise. As
  a native client component or a web island (MutationObserver, use-stick-to-bottom): both match Chrome step by step.
* The composer stays above the keyboard while the reply streams (iOS and Android), native or in a web island.
* For a native app's feel, all plain web code that Chrome and Safari honour too:
  `overscroll-y-contain` on the list (a drag on it never moves the page; otherwise a list at its end chains the drag to
  the page, which rubber-bands with the header and the composer, as in Safari) and `overscroll-y-none` on `<html>`;
  Return as a newline on touch screens (send on Enter only when `matchMedia("(pointer: fine)")`, and not while
  `isComposing`); `field-sizing-content max-h-40` on the `<textarea>` (grows line by line, then scrolls inside with the
  caret's line in view, both platforms); a `ResizeObserver` on the list adding the list's height change to `scrollTop`
  (the content rides up with the composer when the keyboard opens, scrolled away from the end too); `data-native-haptic="light"` on Send; a long-press Copy menu with Radix `ContextMenu` (the runtime fires no
  `contextmenu` for plain elements).
* Prefer keeping the composer's `input` state in the component that renders the field. If the field is in a web island
  and its state in a native parent (chatbot's), typing works, but an effect that reads the field's DOM value right after
  calling the native setter sees the old one (e.g. a "clear after send" undone by a restore-from-storage effect).
* Render the reply as paragraphs (a Markdown renderer does): each token re-lays out the growing text node whole, so one
  huge `whitespace-pre-wrap` paragraph costs more per token as it grows.
* No idle timeout, as in Chrome: a reply that pauses for minutes (reasoning, tool calls), a slow Server Action, a
  Suspense boundary that resolves late, a long poll or an image whose bytes pause keep waiting natively too, and
  connecting is bounded by TCP only; add your own
  `AbortSignal.timeout(ms)` where the UI needs a bound.

## Long lists

See [how to wrap a mapped list](native-options.md#lists-and-refresh) and
[why memoized rows rerender](performance.md). Both hosts keep a matching mounted client tree
attached on data-only prop updates, avoiding a temporary height collapse during polling.
A changed key or server elements in props or children still use the replacement path.

1. **Server-render lists by default.** An eligible column of 64 or more rows gets native views near the
   viewport. Mixed styles and section headers can still qualify. A grid, an absolute or sticky row, or a
   growing flex item can keep the entire list built. Place overlays outside the list. Check the dev log.
   Set `virtualList` in next-native.config.json to `auto` (default), `on` (eligible columns of two or more)
   or `off`. Override it on one container with `data-native-virtual-list="on"`, `"off"` or `"auto"`.
   The attribute does not inherit. The CSS property
   `content-visibility: auto` does not enable native virtualization.

   Form fields, including those from HTML fragments, stay available for validation, editing and submission
   offscreen. This costs memory. Tab and Shift-Tab can find controls in deferred server rows. Check both
   directions, radio groups and an invalid field below the fold. Use [Rows](debugging.md#performance-meters)
   to distinguish built rows from the full list.

   **Check libraries that search the page.** On a server list, `querySelectorAll("li")` counts only built
   rows. The same query on a list below the viewport can return 63, then zero when you add a 64th row.
   For a count, use the data. A direct ID lookup can miss a row that the parser deferred. A fragment link
   can find it. If a library needs all rows at startup, apply `data-native-virtual-list="off"` to that list and
   measure startup time and memory. Test at 63, 64 and 65 rows before and after scrolling.

   Geometry reads can build a row on demand. A single call measures at most 128 new rows.
   Vertical margins between block rows collapse. Use `gap` on flex columns.
   See Long lists in `docs/REFERENCE.md` for the eligibility and geometry rules.
2. **Big or unbounded data: infinite scroll.** First choice, a Server Action that returns server-rendered rows; the
   client component owns the list and appends what the action returns when a sentinel comes into view:

   ```tsx
   // app/feed/actions.tsx
   "use server";
   export async function loadRows(offset: number) {
     const page = await db.rows({ offset, limit: 50 });
     return { rows: page.map((r) => <Row key={r.id} row={r} />), next: page.length === 50 ? offset + 50 : null };
   }
   ```

   ```tsx
   // components/feed-list.tsx
   "use client";
   import { Fragment, useEffect, useRef, useState } from "react";
   import { loadRows } from "../app/feed/actions";

   export function FeedList({ first }: { first: React.ReactNode }) { // the page passes its first 50 rows, server-rendered
     const [pages, setPages] = useState<React.ReactNode[]>([]);
     const [next, setNext] = useState<number | null>(50);
     const sentinel = useRef<HTMLLIElement>(null);
     useEffect(() => {
       if (!sentinel.current || next === null) return;
       const io = new IntersectionObserver(async ([e]) => {
         if (!e.isIntersecting) return;
         io.disconnect();
         const page = await loadRows(next);
         setPages((p) => [...p, page.rows]);
         setNext(page.next);
       }, { rootMargin: "0px 0px 600px 0px" });
       io.observe(sentinel.current);
       return () => io.disconnect();
     }, [next]);
     return <ul>{first}{pages.map((p, i) => <Fragment key={i}>{p}</Fragment>)}{next !== null && <li ref={sentinel}>Loading…</li>}</ul>;
   }
   ```

   Second, SWR in the client: the rows render in JS, so they cost what client lists cost (point 4):

   ```tsx
   "use client"; // GET /api/rows?offset=… returns { rows, next } (a route handler)
   import { useEffect, useRef } from "react";
   import useSWRInfinite from "swr/infinite";

   type Page = { rows: { id: string }[]; next: number | null };
   const fetcher = (url: string): Promise<Page> => fetch(url).then((r) => r.json());
   export function FeedSWR() {
     const { data, size, setSize } = useSWRInfinite((i, prev: Page | null) => (prev && prev.next === null ? null : `/api/rows?offset=${i * 50}`), fetcher);
     const loaded = data?.length ?? 0, done = data?.[loaded - 1]?.next === null;
     const sentinel = useRef<HTMLLIElement>(null);
     useEffect(() => {
       if (!sentinel.current || done || loaded < size) return; // a page is loading
       const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) setSize(size + 1); }, { rootMargin: "0px 0px 600px 0px" });
       io.observe(sentinel.current);
       return () => io.disconnect();
     }, [done, loaded, size, setSize]);
     return <ul>{data?.map((p) => p.rows.map((r) => <Row key={r.id} row={r} />))}{!done && <li ref={sentinel}>Loading…</li>}</ul>;
   }
   ```

   Both stay virtual as they grow (rows a client component appends, beside server children it shows, form one list).
3. **No JS virtualizer** (react-window, TanStack Virtual): native does it for server rows and for a client
   component's rows alike; a virtualizer only adds JS work per scroll frame. One an app already has runs natively
   (react-window, TanStack Virtual: their `ownerDocument.defaultView` / `offsetParent` reads are members native client components have), so it
   need not be removed to stay native; react-virtuoso stays a web island (its in-flow rows meet native's own virtual list).
4. **Budget for client renders.** A Client Component still creates every element in JS even when the
   renderer builds only nearby views. Keep scroll state outside the component that renders the rows.
   With frequent updates, memoize rows, defer filtering with `useDeferredValue` or filter on the server.
   Compare a static feed with a live one in release. Measure how old a visible value is alongside scroll response.

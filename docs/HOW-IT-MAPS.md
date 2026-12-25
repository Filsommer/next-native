# How the web maps to iOS and Android

The goal is to render an unchanged Next.js App Router app. The Flight payload and Client Components
build a native tree. Yoga lays it out. UIKit and Android Views draw it. A web island uses a WebView.
“Drawn like Chrome” describes the intended appearance. See [deliberately native behavior](../packages/next-native/skill/next-native/SKILL.md#browser-and-native-behavior)
and compare both platforms when text metrics, system controls or gestures matter.
See [native options](../packages/next-native/skill/next-native/references/native-options.md) for examples and migration.

Files: iOS under `packages/next-native/ios/Runtime/`, Android under
`packages/next-native/android/runtime/kotlin/dev/nextnative/`. What does not work natively, and the workarounds:
[LIMITS.md](LIMITS.md). Per-feature status: [COMPAT.md](COMPAT.md).

## Elements and layout

| Web | iOS | Android | Notes |
|---|---|---|---|
| `div`, `section`, `p`, `li`, … (most tags) | one `NNBoxView` (a UIView) per CSS box: CALayer background, border, radius; CAShapeLayers for mixed radii (`DOM/NNBoxView.swift`) | one `NNBoxView` (a ViewGroup) per CSS box, painted on Canvas in CSS order (`render/NNBoxView.kt`) | no React Native views: CSS boxes |
| text | TextKit 1 drawn in the box, with [backing and tiling optimizations](../packages/next-native/skill/next-native/references/debugging.md#performance-meters) in optimized builds (`DOM/NNTextLayout.swift`) | `MeasuredText` runs, CSS line breaking over ICU, `Canvas.drawTextRun`; no StaticLayout, no TextView (`text/NNTextLayout.kt`) | page text is not selectable (inputs only) |
| flexbox, block, box model | Yoga 3.2.1, vendored C (`DOM/NNYoga.swift`) | the same Yoga C sources through JNI (`layout/NNYoga.kt`, `jni/nn_yoga.cpp`) | |
| `display: grid` | shared C++ grid (a port of Taffy's) (`DOM/NNGridCpp.swift`); subgrid: `DOM/NNGridLayout.swift` | the same C++ via JNI (`dom/NNGridCpp.kt`, `jni/nn_grid_jni.cpp`); subgrid: `dom/NNGridLayout.kt` | |
| `table` | own CSS table layout (auto / fixed, collapsed borders) (`DOM/Table/NNTable.swift`) | same (`dom/NNTable.kt`) | 64+ like rows: virtual, column widths from the first 32 |
| [Long lists](REFERENCE.md#long-lists) | `NNVirtualList` builds nearby views for eligible columns of 64+ rows | Same eligibility and view reuse | The 90% similarity rule concerns deferred parsing. Mixed styles can still virtualize. Form fields stay available offscreen. |
| `svg` (inline, icons) | simple icons: CAShapeLayers; gradients, masks, clips, text: own SVG renderer on Core Graphics (`DOM/NNInlineSVG.swift`, `DOM/NNSVGRender.swift`) | own SVG engine: `android.graphics.Path` on Canvas, small icons cached as bitmaps (`dom/NNInlineSVG.kt`, `render/NNVector.kt`) | |
| `img`, `next/image` | `UIImageView`; ImageIO decodes off main at the box's pixel size: JPEG, PNG, WebP, AVIF, HEIC, JPEG XL; GIF / animated WebP: first frame (`DOM/NNImageView.swift`) | bitmap drawn by the box; `ImageDecoder` off main at the shown size: JPEG, PNG, WebP, HEIF, AVIF; GIF: first frame (`render/NNImages.kt`) | `.svg` sources go through the SVG engine; Android AVIF over 4096 px: LIMITS |
| Lottie (`lottie-react`, `@lottiefiles/dotlottie-react`, `lottie-web`, `dotlottie-web`) | lottie-ios's Core Animation engine in the box (`DOM/NNLottieHost.swift`), linked only into apps that depend on an engine | lottie-android (`render/NNLottieHost.kt`), same rule | the wrappers' modules are shims; Rive stays a web island |
| `video`, `audio` | AVPlayer + AVPlayerLayer, own inline controls; fullscreen: AVPlayerViewController (`DOM/NNMedia.swift`) | `MediaPlayer` on a `TextureView`; `controls`: `MediaController` (`render/NNMedia.kt`) | WebVTT captions drawn natively |
| `details` / `summary` | HTML behaviour, your CSS: closed content not rendered, tap toggles, `toggle` event, Chrome's marker (`DOM/NNDetails.swift`) | same (`dom/NNDetails.kt`) | not a platform widget |
| `progress`, `meter` | drawn like Chrome (`Forms/NNDrawnControls.swift`) | drawn like Chrome (`render/NNControlView.kt`) | |

## Forms and controls

| Web | iOS | Android | Notes |
|---|---|---|---|
| `input` text, email, password, search, url, tel, number | `UITextField` in the CSS box (`Forms/NNTextControl.swift`) | transparent `EditText` in the CSS box, `InputType` from the type (`render/NNControlView.kt`, `forms/NNControl.kt`) | keyboard: see Keyboard and focus |
| `textarea` | `UITextView` (`Forms/NNTextControl.swift`) | multi-line `EditText` (`render/NNControlView.kt`) | |
| checkbox, radio | drawn in `accent-color` (system tint by default); `appearance: none` leaves only your CSS (`Forms/NNCheckControl.swift`) | drawn on Canvas in `accent-color` (Chrome's blue by default); same `appearance: none` rule (`render/NNControlView.kt`) | |
| `select` | a button showing the choice; tap opens a `UIMenu` (optgroups as sections; `multiple`: `.keepsMenuPresented`) (`Forms/NNSelectControl.swift`) | the choice + chevron drawn in the box; tap opens an `AlertDialog` with `setSingleChoiceItems` (`multiple`: `setMultiChoiceItems`) (`render/NNControlView.kt`) | |
| `input` date, time, datetime-local, month, week | drawn like Chrome; tap opens `UIDatePicker` in a popover: date / week inline calendar, datetime-local inline date + time, time wheels, month year-and-month wheels (`Forms/NNDateControl.swift`) | date / month / week: `DatePickerDialog`; time: `TimePickerDialog`; datetime-local: date, then time (`forms/NNPickers.kt`) | week = ISO week of the picked day |
| `input` color | Safari-style well; `UIColorPickerViewController` (popover, sheet on iPhone), no alpha (`Forms/NNColorControl.swift`) | Chrome for Android's box and swatch; its "Select color" dialog (the suggestion grid, a `list`'s colours instead; Custom: hue / saturation / value bars) as an AlertDialog (`forms/NNColorPicker.kt`) | |
| `input` file | `capture`: camera (`UIImagePickerController`); image / video `accept`: `PHPickerViewController`; else `UIDocumentPickerViewController` (`Forms/NNFileControl.swift`) | `capture` with a camera: `ACTION_IMAGE_CAPTURE`; else `ACTION_GET_CONTENT` with `accept` as MIME types, `multiple` allowed (`forms/NNPickers.kt`) | |
| `input` range | drawn like Chrome, own drag and tap; not UISlider (`Forms/NNDrawnControls.swift`) | drawn like Chrome (pill track, accent fill), own drag and tap; not SeekBar (`render/NNControlView.kt`) | Base UI Slider: `NNSlider` / `NNSliders` shims |
| `datalist` | suggestion bar above the keyboard (`Forms/NNTextControl.swift`) | chips in a `PopupWindow` above the keyboard (`render/NNControlView.kt`) | |
| `form` + Server Action | posted as a no-JS browser posts it (URLSession), page payload reloaded; client components' actions `POST` with `Next-Action` (`Forms/NNForms.swift`, `Forms/NNServerActions.swift`) | same over `HttpURLConnection` (`forms/NNForms.kt`, `forms/NNServerActions.kt`) | native validation, `:user-invalid` |
| `alert`, `confirm`, `prompt` | `UIAlertController`, blocks JS (`JS/Web/iOS/NNWebDialog.swift`) | `AlertDialog`, blocks JS (`js/NNWebDialog.kt`) | |

## Keyboard and focus

| Web | iOS | Android | Notes |
|---|---|---|---|
| `type`, `inputmode`, `enterkeyhint`, `autocomplete`, `autocapitalize` | keyboard type, `returnKeyType`, `textContentType` (AutoFill, one-time codes) (`Forms/NNKeyboardConfig.swift`) | `InputType`, `IME_ACTION_*`, `setAutofillHints` (`forms/NNControl.kt`, `forms/NNTextValue.kt`) | |
| Return / Tab between fields | `NNForms`, hardware Tab via `UIKeyCommand` | IME actions and `NNForms` | [Enter and validation](../packages/next-native/skill/next-native/references/routes.md#enter-and-validation). Tab can search deferred rows. |
| `autoFocus` / `focus()` | both raise the keyboard (`becomeFirstResponder`; with a push or a sheet as it enters), as React Native; Mobile Safari on a phone shows none for `autoFocus` | the same (the IME shown as the screen enters) | LIMITS (autoFocus) |
| the focused field | scrolled above the keyboard; a page field not wholly visible: centred in the space above it, as Safari (`Forms/NNKeyboard.swift`) | the same, as Chrome (`revealFocusedField` in `app/NNScreen.kt`) | |
| `position: fixed` bar + keyboard | default (Safari's `resizes-visual`): the keyboard covers fixed bars, the page scrolls; with Next's viewport `interactiveWidget: 'resizes-content'` the layout viewport shrinks and fixed bars ride the keyboard's top (`Render/NNKeyboardGlue.swift`, `Render/NNViewport.swift`) | same two modes, frame by frame with `WindowInsetsAnimation` (`render/NNKeyboardMotion.kt`, `runtime/MainActivity.kt`) | chat composers: `resizes-content` |

## Scrolling and positioning

| Web | iOS | Android | Notes |
|---|---|---|---|
| the page, `overflow: auto / scroll` | `UIScrollView` subclasses: `NNPageScrollView`, `NNOverflowScrollView` (`Render/NNScreenController.swift`, `DOM/NNBoxView.swift`); the page bounces only when its content scrolls | `ScrollView` / `HorizontalScrollView` subclasses (`app/NNScreen.kt`, `render/NNCarousel.kt`); overscroll stretch only when the content scrolls | `overflow: hidden` is a clip box scripts can scroll; `overscroll-behavior-y: none` on `<html>` or `<body>` turns the bounce off |
| `scroll-snap-type`, `scroll-snap-align`, `scroll-snap-stop` | snap point picked in `scrollViewWillEndDragging`, fast deceleration (`DOM/NNBoxView.swift`) | own `OverScroller` picks the snap point at the fling's end (`render/NNSnapScroller.kt`) | mandatory / proximity as Chrome; a pager that must move one page per flick needs `scroll-snap-stop: always` (a hard flick goes two pages without it, in Chrome too); `scrollTo` / `scrollIntoView` pass over it, `scrollBy` and (Android) Space / page keys do not; on iOS a key scroll does not snap |
| `position: sticky` | laid out in flow, shifted on scroll, in the nearest scroll or clip box, both axes (`DOM/NNPositioning.swift`) | same, sticky table parts included (`dom/NNPositioning.kt`) | sticky headers in lists and tables |
| `position: fixed` | a viewport-sized Yoga root in a fixed layer above the page's scroll view (`DOM/NNPositioning.swift`) | same (`dom/NNPositioning.kt`) | |
| Embla / shadcn Carousel | `NNCarousel`: Embla's release rule, loop, autoplay (`DOM/NNCarousel.swift`) | same on the native scrollers (`render/NNCarousel.kt`) | other Embla plugins: web island |
| pull to refresh (`PullToRefresh` from `@next-native/core/refresh`) | `UIRefreshControl`, opt-in (`Render/NNScreenController.swift`) | framework `ProgressBar` on a disc, opt-in (`app/NNPullRefresh.kt`) | |

## CSS and Tailwind

| Web | iOS | Android | Notes |
|---|---|---|---|
| CSS, Tailwind v4 | the compiler turns Next's built CSS into a style table; the runtime resolves selectors, variants, `@media`, `@container`, `var()` per element (`Style/NNStyleResolver.swift`) | same table (`style/NNStyleResolver.kt`) | [Supported CSS](COMPAT.md#css) only |
| Runtime `<style>` | JS sheets feed `NNStyleTable` | Same cascade in Kotlin | [CSS-in-JS](../packages/next-native/skill/next-native/references/styling.md#css-in-js) covers style text, CSSOM and DOM fallbacks. |
| `bg-*`, `border-*`, `rounded-*` | CALayer background, border, `cornerRadius`; CAShapeLayers otherwise (`DOM/NNBoxView.swift`) | Canvas fills and paths, Chrome's border styles (`render/NNBorders.kt`, `render/NNPaint.kt`) | |
| gradients (linear, radial, conic, repeating) | `CAGradientLayer` axial / radial / conic (`DOM/NNBoxView+Effects.swift`) | `LinearGradient` / `RadialGradient` / `SweepGradient` shaders (`render/NNGradient.kt`) | |
| `shadow-*`, rings | CALayer shadows with `shadowPath` (spread, inset) (`DOM/NNBoxView+Effects.swift`) | shadow path painted with a `BlurMaskFilter` (outer, inset) (`render/NNBoxView.kt`) | |
| `backdrop-blur` | `NNBackdropView`: a Gaussian blur (vImage) of what is behind; fixed / sticky boxes: a held `UIBlurEffect` (`DOM/NNBackdropView.swift`) | a `RenderNode` of what is behind with `RenderEffect` blur, API 31+ (`render/NNBackdrop.kt`) | system materials / Liquid Glass: opt in, `native-material` / `native-glass` (iOS 26); `glass:` / `<html data-nn-glass>` while glass is drawn (not under Reduce Transparency) |
| `transition`, `animate-*`, `@keyframes` | Core Animation for transform, opacity, colour; layout properties re-run Yoga per frame (`DOM/NNAnimations.swift`, `DOM/NNLayoutAnimations.swift`); an SVG `stroke-dashoffset` animation on the shape layer's `lineDashPhase` | own animator: one `Choreographer` callback on `RenderNode` alpha / matrix + colours (`dom/NNAnimations.kt`, `render/NNAnimator.kt`); `stroke-dashoffset` drawn by the svg view at vsync | paint animations run frame by frame (a `<g>`'s dash offset, `filter`, `stroke-dasharray`) cost one document flush a frame on both (see [CSS limits](LIMITS.md#rendering-css)) |
| `animation-timeline: scroll()` / `view()`, `scroll-timeline`, `view-timeline`, `timeline-scope`, `animation-range` | sampled on the UI thread from the scroller's offset (`DOM/NNAnimations.swift`) | the same engine (`dom/NNAnimations.kt`, `render/NNAnimator.kt`) | named ranges `entry` / `exit` / `cover` / `contain` |
| Motion (`motion`, `framer-motion`) | the shim plays animations, variants, layout and `whileInView`; `drag` on the UI thread (`DOM/NNDrag.swift`); `useScroll` → `useTransform` / `useSpring` drawn from the scroller (`DOM/NNMotionScroll.swift`) | same (`dom/NNDrag.kt`, `dom/NNDragMath.kt`, `dom/NNMotionScroll.kt`) | no React re-render per scroll or drag move |
| `dark:`, `prefers-color-scheme` | follows the system appearance; a `.dark` class or `color-scheme` on `<html>` (next-themes) too (`Render/NNScreenController.swift`) | follows `Configuration.uiMode`, restyles in place (`app/NNScreen.kt`) | |
| fonts (`next/font`, `@font-face`) | WOFF2 bytes straight to CoreText (`CTFontManagerCreateFontDescriptorsFromData`), `unicode-range` subsets as fallbacks (`Style/NNFontRegistry.swift`) | WOFF2 converted to TTF at build; `Font.Builder` + `Typeface.CustomFallbackBuilder` (`text/NNFonts.kt`) | variable fonts by `wght` axis |
| `env(safe-area-inset-*)`, `theme-color` | `viewportFit: 'cover'`: edge to edge, live insets (else 0); `theme-color` paints the status-bar strip (`Render/NNViewport.swift`) | same (`app/NNScreen.kt`, `style/NNThemeColor.kt`) | `<title>` only as `document.title` |

## Next.js and navigation

| Web | iOS | Android | Notes |
|---|---|---|---|
| Server Components | rendered by your server (`next build` / `next dev` / a deployment); the Flight payload is parsed natively into the DOM (`Flight/`) | same (`flight/`) | embedded: the launch route's payload and, by default (`"bake": "shells"`), every static shell and App Shell |
| `<a>`, `next/link`, `router.push` | Whole screens slide with interactive Back. Inner pages normally swap without a swipe. `data-native-push="screen"` can request a whole screen. | System Back, predictive Back on API 34+. Ignores `data-native-push`. Set `data-native-back-swipe` for preview. | See [shared layouts](../packages/next-native/skill/next-native/references/routes.md#layouts). A Mac trackpad swipe is wired but not checked with a real trackpad. |
| other origins, `mailto:`, `tel:`, `sms:` | opened by the system; other schemes after a confirm (`Navigation/NNOpenOutside.swift`) | `ACTION_VIEW`; other schemes after a confirm (`app/NNNavigator.kt`) | |
| `router.replace` / `back` / `forward` / `refresh` / `prefetch` | replace: by what changes. The same page (other search params, a hash): in place, no slide. Another page (`replace('/home')` after a login, a page's `redirect()`): the native push, no back step left: the old page stays until the new one's first content, then leaves the history, so the swipe back goes to the page below it. A push answered with a `redirect()` shows its target only; over a loading state the target shows in place. A layout's `<Link replace>` and a tab's first page switch without a slide; back: the native pop; forward: the entry opened again as it was opened (a push slides), its client state kept with `cacheComponents`; refresh: the server renders the route again, client state stays; `<Link prefetch>`: the whole page at the tap; `router.prefetch(href, {kind: "full"})` (16.5: `"prefetch"`; `"navigation"` the Navigation stage, `Next-Router-Prefetch: 4`) takes the same per-link prefetch in `NNPrefetch` (not filmed) (`Navigation/NNRouter.swift`, `Navigation/NNPrefetch.swift`) | same (`app/NNNavigator.kt` `slidesReplace`, `app/NNPrefetch.kt`); replace, redirects and the back after them run on an emulator, the rest of the row from the code | |
| `loading.tsx` | the push's first frame: a fresh prefetch, the bundled prerender, or the loading state; the page streams in after (`Navigation/NNRouter.swift`) | same (`app/NNNavigator.kt`) | a dynamic route's loading state is kept per route for `router.push` (`NNClientCache`) |
| Tabs (`@next-native/core/tab-bar`) | A stack per tab. `look="system"` uses UIKit. `sidebar` enables the iPad sidebar. | `system` can show a rail at ≥600 dp wide and ≥480 dp tall outside tabletop posture. `sidebar` keeps the markup. | [Tab bar options](../packages/next-native/skill/next-native/references/app-shell.md) |
| intercepting + parallel routes (`@modal`) | a `UISheetPresentationController` sheet, swipe down = back (`Presentation/NNRouteSheet.swift`) | own Material 3 bottom sheet (`dom/NNSheets.kt`, `app/NNSheetLayer.kt`) | `data-native-overlay="inline"` on the slot content keeps the page markup |
| route presentations: next-native.config.json `routes` (`formSheet`, `fullScreenModal`, `transparentModal`, `push`; detents), a link's `data-native-presentation` | the route presented in a sheet or full screen over the page (`Navigation/NNRoutePresentation.swift`, `Presentation/NNRouteSheet.swift`); iPad: a centred form sheet | the route's own screen in a sheet panel or full screen (`app/NNNavigator.kt`, `app/NNSheetLayer.kt`) | each a history entry; Android's own screen keeps a second copy of shared layouts' client state |
| Base UI / Radix / shadcn Dialog, Sheet, Popover, Menu, Select, Tooltip | default (web-faithful): your markup; Dialog / Sheet over the whole screen; Drawer = a native sheet (`Style/NNNativeStyle.swift`, `Presentation/NNOverlays.swift`) | same defaults (`style/NNNativeStyle.kt`, `dom/NNOverlays.kt`) | `data-native-overlay="system"` or config `presentation` can select sheets, popovers and callouts. Styled menus and selects keep the app’s CSS. Use Native Select (`<select>`) for a system menu. React Aria (HeroUI v3) and UI SDK go through the same shims |
| a persistent Drawer (`open`, `modal={false}`, snap points) | a sheet never dimmed, the page behind interactive, above the system tab bar, standalone or the tab bar controller's (`Presentation/NNOverlayController.swift`, `Navigation/NNTabBarHost.swift` keepBar) | a sheet without a scrim, page touches pass (`dom/NNSheets.kt`, `app/NNSheetLayer.kt`) | a phone layout (iPad at regular width: a form sheet); LIMITS |
| `<dialog>`, `popover` attribute | own top layer (`DOM/NNTopLayer.swift`) | same (`dom/NNTopLayer.kt`) | |
| toasts (sonner, Base UI) | your markup; native code stacks, slides and swipes the cards above the app and sheets (`Presentation/NNToast.swift`) | same (`dom/NNToasts.kt`, `app/NNToastLayer.kt`) | |
| `<ViewTransition>`, `view-transition-name` | `::view-transition-*` overlay running your CSS on the native animator (`Render/NNViewTransition.swift`) | same (`render/NNViewTransition.kt`) | nothing named: the normal push slide |
| glimm (`TransitionLink`, `useTransitionRouter`, `InterceptLinks`) | glimm's band as a Metal shader over the screen, the route swapped under it (`Presentation/NNGlimmBand.swift`) | an AGSL shader, Android 13+; a cross-fade before (`render/NNGlimmBand.kt`) | GlimmScope's content ripple: a web island |
| `window.navigation` `navigate` (asking before back) | the back swipe, VoiceOver's escape, a route sheet's dismissal and `history.back()` ask the listeners (`JS/Web/NNNavigateGuard.swift`) | Android Back / predictive back and the same calls (`app/NNNavigateGuard.kt`) | Chrome's activation rules |

## Browser APIs

| Web | iOS | Android | Notes |
|---|---|---|---|
| client components (`"use client"`) | JavaScriptCore + `react-reconciler`, mutations into the native DOM (`JS/NNJSEngine.swift`) | Hermes on the layout thread (`js/NNJSEngine.kt`, `js/NNIslands.kt`) | JS starts only for screens with client components |
| `fetch`, `WebSocket`, `EventSource` | URLSession, `URLSessionWebSocketTask` (`JS/Web/NNWebFetch.swift`, `JS/Web/NNWebSockets.swift`) | `HttpURLConnection`; own RFC 6455 client over `Socket` / `SSLSocket` (`js/NNFetch.kt`, `js/NNWebSocket.kt`) | streaming bodies on both |
| `localStorage`, cookies | a JSON file; `HTTPCookieStorage.shared`: both shared with web islands (`JS/Web/NNWebStorage.swift`) | a JSON file; own RFC 6265 jar, shared with web islands (`model/NNCookies.kt`) | |
| IndexedDB, `sessionStorage` | IndexedDB: SQLite, one file per app (`JS/Web/NNWebIndexedDB.swift`); `sessionStorage`: in memory for the app process, a cold launch starts empty (`JS/Web/NNWebStorage.swift`); neither shared with web islands | IndexedDB: SQLite, one file per app (`js/NNIndexedDB.kt`); `sessionStorage`: in memory for the app process (`js/NNWebBridge.kt`); neither shared with web islands | |
| `navigator.geolocation` | `CLLocationManager` (`JS/Web/iOS/NNGeolocation.swift`) | `LocationManager`, no Play services (`js/NNGeolocation.kt`) | [Permissions and first fix](../packages/next-native/skill/next-native/references/web-apis.md#returning-from-settings) |
| `navigator.share`, clipboard | `UIActivityViewController`, `UIPasteboard` (`JS/Web/iOS/NNWebPlatformIOS.swift`) | `ACTION_SEND` chooser, `ClipboardManager` (`js/NNWebBridge.kt`) | |
| passkeys (`navigator.credentials`) | `ASAuthorization` (`JS/Web/iOS/NNWebAuthn.swift`) | `CredentialManager`, API 34+ (`js/NNWebAuthn.kt`) | `passkeys.domains` in config |
| haptics (`navigator.vibrate`, `data-native-haptic`) | `UIImpactFeedbackGenerator` / selection / notification (`DOM/NNHaptics.swift`) | `performHapticFeedback` + `HapticFeedbackConstants` (`app/NNHaptics.kt`) | |
| `navigator.contacts` | `CNContactPickerViewController`, no permission (`JS/Web/iOS/NNContactPicker.swift`) | `ACTION_PICK`, no permission (`js/NNContactPicker.kt`) | |
| `BarcodeDetector` (still pictures) | Vision `VNDetectBarcodesRequest`, dlopened (`JS/Web/iOS/NNBarcodeVision.swift`) | ZXing core, a pinned jar linked only when the bundle names it (`android/barcode/`, `js/NNBarcode.kt`) | |
| push (`@next-native/push`) | APNs (`packages/push/native/ios/PushModule.swift`) | FCM (`packages/push/native/android/PushModule.kt`) | `next-native push setup` |
| `MutationObserver` | records of React's commits and script writes, in JS (`src/runtime/web/mutation-observer.js`) | same | no records for server-rendered markup |
| widgets, share targets (`native/ios/targets/`, `native/android/targets/`), `@next-native/core/shared-data` | app extensions in `PlugIns/`, App Group `UserDefaults` (`packages/next-native/ios/Targets/NNSharedData.swift`) | a widget `<receiver>`, a share `<activity-alias>`, `SharedPreferences` | your Swift / Kotlin per target |

## Accessibility

| Web | iOS | Android | Notes |
|---|---|---|---|
| roles, `aria-label`, `alt`, headings, landmarks | UIAccessibility elements built while VoiceOver reads: roles → traits (`.button`, `.link`, `.header`, `.adjustable`), landmarks as containers (`DOM/NNAccessibility.swift`, `DOM/NNBoxView+Accessibility.swift`) | `AccessibilityNodeProvider` virtual nodes in document order: roles → widget class names, headings `isHeading` (`app/NNAccessibilityProvider.kt`, `dom/NNAccessibility.kt`) | |
| `aria-live` | announcements (`DOM/NNLiveRegions.swift`) | `TYPE_ANNOUNCEMENT` (`dom/NNLiveRegions.kt`) | |

## Web islands: what still runs in a WebView

A client component becomes a **web island**, that component alone in a WebView inside the native page, when it needs
a real DOM:

| Rule | Detail |
|---|---|
| what triggers it | a DOM use beyond document-lite in the client file (`getContext`, writing markup into `innerHTML`, `createPortal`, `createTextNode`, `Worker`, …), `contenteditable`, Web Components, `<canvas>`, WebGL, `<iframe>`, MathML; the DOM scan makes the *deepest app module on the import chain* the island |
| choosing | `"use web"` beside `"use client"` forces one; `foo.native.tsx` beside `foo.tsx` replaces a file in the app only; config `aliases` swaps a package; `dom.native` lists false positives; DOM code behind `typeof document` takes its no-DOM path |
| iOS | one transparent `WKWebView` per island; later islands share one web content process (`window.open`); in an app with web islands WebKit is warmed once the first screen shows (~30 MiB of WebKit processes for the session) (`WebIslands/NNWebIslands.swift`) |
| Android | one `android.webkit.WebView` per island, sharing Chromium's renderer process, served from `appassets.androidplatform.net` (`web/NNWebIslands.kt`, `web/NNWebIslandView.kt`) |
| sizing | laid out at the island's width, viewport = the app window; `h-full` / `flex-1` fills a definite parent (details in LIMITS) |
| shared state | `localStorage`, cookies and `window` `CustomEvent`s cross between islands and native components; IndexedDB / `sessionStorage` do not |
| out of sight | an island whose screen is away for 3 s (covered by a push, another tab) gives its page back and mounts again with its props when shown: its own state starts over; hidden by its own page it stays (`awaySeconds`, Android `AWAY_MS`) |
| links | a `next/link` inside a web island prefetches as it enters the island's viewport, through the native router |
| where it shows | build output, `next-native inspect`, and in dev `Web island: <file> needs a DOM (…)` + the dev button's list |
| dev | no Fast Refresh in web islands (they reload); restart dev after adding a DOM use to a loaded file |

Keep DOM code in small leaf components so the rest stays native. Full rules: the skill's
`references/writing-code.md` and LIMITS "Client components and libraries".

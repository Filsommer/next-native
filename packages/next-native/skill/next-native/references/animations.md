# Animations

Use CSS `transition` for a change between values, `@keyframes` with `animation` for stages,
and `animation-timeline: scroll()` or `view()` for scroll progress. Set duration, delay, easing,
iteration count, direction, fill mode and play state on the animation. See [CSS properties](styling.md#css-property-index)
for longhands, ranges and named timelines. For a [scroll reveal](styling.md#style-updates-on-scroll),
use `animation-range` in place of a delay. Test reduced motion. For a route change use React.

## View transitions

Wrap a page root in React’s `<ViewTransition>` for `enter` and `exit`. Use `update` for changes and
`default` for the fallback class. Pair the same `name` on both pages for shared elements anywhere.
With `default="none"` set `share` explicitly. For a same-route crossfade change `key` and keep
`name` and `share="auto"`. Anchor a header with `style={{ viewTransitionName: "header" }}`.

Pass `transitionTypes={["nav-forward"]}` to Link or `{ transitionTypes: ["nav-forward"] }` to
`router.push` and map types to classes in `enter` and `exit`. Target a name or class with
`::view-transition-group(...)`, `::view-transition-image-pair(...)`, `::view-transition-old(...)`
or `::view-transition-new(...)`. Use CSS keyframes and respect `prefers-reduced-motion`.

* A navigation with an animated boundary replaces the native push slide. It pairs the content
  present at commit. A later Suspense reveal can enter separately. A destination inside a client
  component mounts too late for that navigation’s morph. On Android dev a first snapshot of
  a Suspense fallback skips page enter.
* Back plays the native pop. A link to the previous page can animate. There is no scrubbed
  morph, automatic root crossfade, `:active-view-transition-type()` or native
  `document.startViewTransition()`.
* The `next-view-transitions` shim passes `ViewTransitions` children through, delegates `Link`
  to Next and runs `useTransitionRouter()`'s `onTransitionReady` after push or replace dispatch.

## Motion

For in-page effects the native Motion shim exposes these groups. An exported compatibility symbol alone
does not enable the browser engine. Use [the reorder guide](reorder.md) for a drag example.

| Task | Motion API |
|---|---|
| Render and group | `motion`, `motion.create`, `m`, `MotionConfig` (`transition`, `reducedMotion`), `LayoutGroup` (`id`, `inherit`), `useLayoutGroupId`, `layout`, `layoutId`. `LazyMotion` passes children through. `domAnimation`, `domMax` and `domMin` are placeholders. Prefer `LayoutGroup` over the legacy pass-through `AnimateSharedLayout`. |
| Presence | `AnimatePresence` (`custom`, `initial`, `onExitComplete`, `mode`), `usePresence`, `useIsPresent`, `usePresenceData`. Use `initial`, `animate`, `exit`, `variants`, `transition`, `whileHover`, `whileTap`, `whileFocus`, `whileInView` and `whileDrag` on motion elements. |
| Values | `MotionValue`, `motionValue`, `isMotionValue`, `useMotionValue`, `useMotionValueEvent`, `useMotionTemplate`, `useTransform`, `useVelocity`, `useSpring`, `useTime`, `useCycle`, `useWillChange`, `useAnimationFrame`, `useDomEvent`. |
| Visibility and input | `inView` and `useInView` (`root`, `margin`, `amount` and, for the hook, `once` and `initial`), `useScroll` (legacy `useViewportScroll` and `useElementScroll`), `useReducedMotion`, `useReducedMotionConfig`, `useDragControls` and `Reorder`. |
| Playback | `animate`, `animateMini`, `useAnimate`, `animationControls`, `useAnimationControls` and alias `useAnimation`, `stagger` (`startDelay`, `from`, `ease`), `delay` and `arc` (`strength`, `peak`, `direction`, `rotate`). |
| Timing and math | `cubicBezier`, `easeIn`, `easeOut`, `easeInOut`, `backIn`, `backOut`, `backInOut`, `circIn`, `circOut`, `circInOut`, `anticipate`, `steps`, `clamp`, `distance`, `distance2D`, `interpolate`, `mix`, `noop`, `pipe`, `progress`, `transform` and `wrap`. |
| Library integration | `frame`, `frameData`, `cancelFrame`, `sync`, `cancelSync`, `MotionGlobalConfig`, `MotionContext`, `MotionConfigContext`, `LayoutGroupContext` and `PresenceContext`. |

For `motion/react` and `framer-motion`, use `motion.div` or `motion.create(Component)`.
Named element exports are `a article aside b button circle div em footer form g h1 h2 h3 h4 header i img input label li line main nav ol p path polygon polyline rect section span strong svg table tbody td textarea th thead tr ul`.

* Set `variants` with labels, `custom`, `inherit`, `initial` (false skips entrance), `animate`, `exit` and
  gesture states. `AnimatePresence` modes are `sync` (default), `wait` and `popLayout`. Also accepts
  `propagate`, `anchorX` (left/right) and `anchorY` (top/bottom).
* Give `transition` a `default`, per-value or `layout` override. Use seconds for `duration`, `delay`,
  `repeatDelay`. Set `ease`, keyframe `times`, `repeat`, `repeatType` (loop/reverse/mirror).
  For `type: "spring"` use `stiffness`, `damping`, `mass`, `velocity`, `restDelta`, `restSpeed`
  or duration and `bounce`, including `visualDuration`. Time children via `delayChildren`,
  `staggerChildren`, `staggerDirection` and `when` (beforeChildren/afterChildren).
  `onAnimationStart` and `onAnimationComplete` receive the definition. Transform keys in one
  imperative call share timing. The shim also exports `springEasing`, `findSpring`, `valueTiming`
  and `layoutTiming` for timing calculations.
* `layout` takes true, `"position"`, `"size"` or `"preserve-aspect"`. Pair `layoutId`s for shared
  elements. Use `layoutRoot`, `layoutScroll`, `layoutDependency`, `layoutAnchor`, `layoutCrossfade`,
  `onLayoutAnimationStart` and `onLayoutAnimationComplete` to adjust projection. `useScroll` takes
  `container`, `target`, `axis` (y by default) and `offset`. Read `scrollX`, `scrollY`, `scrollXProgress`
  and `scrollYProgress`. Map values with `useTransform` (ranges, `ease`, `clamp` or a function).
* For `whileInView` set `viewport` (`once`, `amount`, `margin`, `root`), `onViewportEnter` and
  `onViewportLeave`. For pointer input use `onHoverStart`, `onHoverEnd`, `onTapStart`, `onTap`, `onTapCancel`.
  `drag` takes true, `"x"` or `"y"`. Set `dragConstraints` (edges or ref), `dragElastic`, `dragMomentum`,
  `dragTransition` (power, timeConstant, bounceStiffness, bounceDamping, restDelta, restSpeed, min, max),
  `dragSnapToOrigin`, `dragDirectionLock`, `dragListener`, `dragControls` (`start(event)`),
  `onDirectionLock`, `onDragStart`, `onDrag`, `onDragEnd` and `onDragTransitionEnd`. Native drag ignores `snapToCursor`.
  Pan callbacks are unsupported.
  Release bounds `min` and `max` yield to constraints or snapping.
  Use [Reorder.Group and Reorder.Item](reorder.md) for sorting.

### Values and playback

* A motion value has `get`, `set`, `jump`, `on("change", listener)`, `onChange` and `destroy`.
  Unsubscribe using the returned function. Other value events do nothing, `getVelocity()` returns
  zero and value `stop()` is a stub. Use `useVelocity` for a derived value.
* `animate(subject, keyframes, options?)` takes an element, selector, motion value or number.
  `animate(sequence, options?)` accepts labels and steps with `at` and a `defaultTransition`.
  Use `onUpdate` for value tracks and `onComplete` for completion. Await the result or `finished`.
  Read `time`, `duration`, `startTime`, `state`. Use `stop()`, `cancel()` or `complete()`. Pause stops
  the group. Play, speed changes and seeking do nothing. `useAnimate()` returns `[scope, animate]`,
  scopes selectors to the ref and stops playback on unmount.
* Pass `useAnimationControls()` to `animate` on a motion component. Call `start(definition, override?)`,
  `set(definition)` or `stop()`. Set `MotionConfig reducedMotion` to `"user"` to follow the device,
  `"always"` to reduce unconditionally or `"never"` to leave motion on. Use `usePresence(subscribe?)`
  for manual removal.
* The shim accepts transform keys `transformPerspective`, `x`, `y`, `z`, `translateX/Y/Z`,
  `scale`, `scaleX/Y`, `rotate`, `rotateX/Y/Z`, `skew`, `skewX/Y`. `transitionEnd` can set final
  values. Reorder uses `nnAutoScroll` for edge scrolling. The shim filters out `dragPropagation`,
  `transformTemplate`, per-element `onUpdate`, `onPan`, `onPanStart` and `onPanEnd`.

## Lottie

`lottie.loadAnimation({ container, animationData, autoplay, loop })` also accepts `path` for a URL.
The returned `AnimationItem` supports `play`, `pause`, `stop`, `togglePause`, `goToAndPlay`, `goToAndStop`,
`setSpeed`, `setDirection`, `setLoop`, `setSegment`, `playSegments`, `resetSegments`, `getDuration`, event listeners
and `destroy`. For `DotLottie` use `src` or `data`, `canvas`, `autoplay`, `loop`, `speed`, `mode` and `segment`.
`DotLottieWorker` uses the same native player. Worker URLs, themes and state machines do not activate those features.

For `lottie-web`, `autoplay` and `loop` default true. Loop also accepts a count. Supply `name`,
`initialSegment`, `wrapper` as a container alias and `rendererSettings.preserveAspectRatio`
(meet, slice or none). `renderer`, `animType` and `assetsPath` do not select a DOM engine.
Use `getRegisteredAnimations()`, `getMarkerData`, `getPath`, `setSubframe`, `addEventListener`
and `removeEventListener`. Events include `config_ready`, `data_ready`, `loaded_images`, `DOMLoaded`,
`segmentStart`, `loopComplete`, `complete`, `enterFrame`, `destroy` and `data_failed`.
The default export can target all animations or one by name with `play`, `pause`, `stop`,
`togglePause`, `setSpeed`, `setDirection`, `goToAndStop` and `destroy`. Instance callbacks include
`onEnterFrame`, `onLoopComplete`, `onComplete`, `onSegmentStart` and `onDestroy`.
Expressions, text updates and audio layers are unavailable. Global `resize`, `freeze`, `unfreeze`,
`setVolume`, `mute`, `unmute`, `searchAnimations`, `registerAnimation`, `setSubframeRendering`,
`setQuality`, `setLocationHref`, `setIDPrefix`, `useWebWorker`, `installPlugin` and `setPrefix`
are compatibility stubs. `inBrowser()` returns true.

For `@lottiefiles/dotlottie-web`, load JSON or a URL (`.lottie` via `src`, optional `animationId`).
`autoplay` and `loop` default false, `loopCount` 0 means unlimited, `speed` defaults to 1.
`mode` is forward, reverse, bounce or reverse-bounce. Use `segment: [start, end]`,
`backgroundColor`, centered `layout.fit` (contain, cover, fill, none). The shim stores
`useFrameInterpolation`. Use `load`, `loadAnimation`, `play`, `pause`, `stop`, `freeze`, `unfreeze`,
`setFrame`, `setSpeed`, `setLoop`, `setLoopCount`, `setMode`, `setSegment`, `resetSegment`,
`setBackgroundColor`, `setLayout`, `setUseFrameInterpolation`, `animationSize` and `destroy`.
Listen for load, loadError, ready, play, pause, stop, frame, loop, complete, destroy, freeze or unfreeze.
Frame listeners cost a JS call per frame. Read `isLoaded`, `isReady`, `isPlaying`, `isPaused`,
`isStopped`, `isFrozen`, `currentFrame`, `totalFrames`, `duration`, `segmentDuration` and `activeAnimationId`.
Pass a URL for .lottie files. Binary data raises loadError. Only centered alignment works.
`fit-width` and `fit-height` use contain. The background is CSS on the canvas.
There is no native marker playback, volume, custom renderer, font registration, layer bounds or slot editing.

## Glimm

For glimm use `useGlimm().sweep` or `TransitionLink` (`sweep`, `noTransition`). `GlimmProvider` defaults include
`palette`, `easing`, `direction`, `sweepMs`, `outroMs`, `midpoint`, `peakAlpha` and `reducedMotion`.
Other exports include `PALETTES`, `EASINGS`, `interceptLinks`, `supportsHtmlInCanvas`, `getPageEffect`,
`setPageEffect` and `usePageEffect`.
Use `InterceptLinks` for ordinary links or `useTransitionRouter()` for code. Pass `onMidpoint`
and `onComplete` on a sweep. The result has `midpoint` and `done` promises and `cancel()`.
Additional band controls are `bandTight`, `brightness`, `swellAmount`, `rippleAmount`,
`waveAmount` and `waveSpeed`. Reduced motion skips the band unless set to `"sweep"`.
In-page fragments scroll. A module importing `GlimmScope` becomes a web island.

Use `push(href, options?)`, `replace(href, options?)`, `back(options?)` or `refresh(options?)`.
`interceptLinks(sweep, navigate, { sweep: options })` returns cleanup. Use `data-glimm-skip`
to opt out. Native interception has no click event for `shouldIntercept`.
Defaults are `ltr`, 1100 ms sweep, 220 ms outro, midpoint 0.56 and peak alpha 1.
Choose a palette (`spectrum` by default, `prism`, `berry`, `lagoon`, `citrus`, `azure`, `ember` or
an object with `a`, `b`, `c`, `d` triples). Easing takes a function or `ease` (default), `linear`,
`easeOutQuart`, `easeOutCubic`, `easeInCubic`, `easeInOutCubic`, `easeOutExpo`, `easeInOutQuint`,
`snap` or `back`.

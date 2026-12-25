# Styling

Import global CSS from the layout. CSS Modules, inline styles and Tailwind classes go through the native
style resolver. For Tailwind v4 add `@import "@next-native/core/tailwind.css";` after `@import "tailwindcss";`.
Plain CSS can set the properties directly. Browsers keep your ordinary CSS as the fallback.

`ios:`, `android:` and `native:` target iOS, Android or both.
Use widths and container queries for layout. For device-specific hints use `phone:`, `tablet:`,
`foldable:` or `desktop:`. They compose with platform variants. For instance,
`hidden ios:tablet:block` shows a Pencil tip on iPad. A closed Duo still matches `foldable:`.
Browsers match none of the four. The native shell sets `data-nn-device` on the root for plain CSS.
`glass:` matches on iOS 26+ when Reduce Transparency is off. `not-glass:` targets the
fallback. Web islands do not draw native materials. For example, `bg-white/80 backdrop-blur-md native-glass`
keeps a readable background without Liquid Glass. See [overlays](presentation.md).

Use CSS for paint and animation. Put behavior in markup, props or config. Reserve `data-nn-*` for the runtime.

| CSS property | Tailwind utility → value, or direct CSS value | Where to use it |
|---|---|---|
| `--native-material` | `native-glass` → `glass`, `native-glass-clear` → `glass-clear`, `native-blur` → `blur`, `native-material-none` → `none` | Local to the surface. Keep a CSS background for devices without glass. `none` is the default. |
| `--native-glass-spacing` | Number or px | Distance in px between merging glass siblings. Set on the parent. Default 0. |
| `--native-tabbar-transition` | `native-tabbar-transition-none` → `none`, `native-tabbar-transition-fade` → `fade`, `native-tabbar-transition-slide` → `slide` | Tab content only. Default `none` on iOS, `fade` on Android. |
| `--native-segment-transition` | `native-segment-transition-slide` → `slide`, `native-segment-transition-fade` → `fade`, `native-segment-transition-none` → `none` | Motion around `children`. Set `data-native-back-swipe="auto"` there for layout-based gestures, or `on` / `off`. |
| `--native-scroll-edge` | `native-edge-soft` → `soft`, `native-edge-hard` → `hard`, `native-edge-none` → `none` | Top of page under the status bar. Set on `html` or `body`. |
| `--native-look` | `native-look-platform` → `platform`, `native-look-web` → `web` | Inherited switch and slider paint. For plain selects and date or time inputs use `data-native-control="platform"` or `"web"`. |
| `--native-refresh-tint` | `<color>` | Spinner color. `transparent` hides it. |
| `--native-ripple` | `native-ripple` → `auto`, `native-ripple-none` → `none` | Android press feedback. `auto` uses currentColor. A CSS color also works. |

### Deprecated utilities

Legacy behavior falls back to CSS for one minor release. Development builds name the replacement.
See [migration and JSX examples](native-options.md).

| Legacy property | Old utility → value | Replacement |
|---|---|---|
| `--native-presentation` | `native-system` → `system`, `native-sheet` → `sheet`, `native-popover` → `popover`, `native-modal` → `modal`, `native-callout` → `callout`, `native-inline` → `inline` | `data-native-overlay` on the popup. |
| `--native-legacy-menu` | `native-menu` → `initial` | No effect. Remove `@apply native-menu`. For the phone’s menu, use Native Select (`<select>`). |
| `--native-tabbar` | `native-tabbar` → `system`, `native-tabbar-sidebar` → `sidebar` | `TabBar.Root look`. On Android only `system` can show a rail. `sidebar` keeps markup. |
| `--native-tabbar-minimize` | `native-tabbar-minimize` → `on-scroll-down`, `native-tabbar-minimize-up` → `on-scroll-up`, `native-tabbar-minimize-auto` → `automatic`, `native-tabbar-minimize-none` → `never` | `TabBar.Root minimize`. |
| `--native-picker-style` | `native-picker-compact` → `compact`, `native-picker-inline` → `inline`, `native-picker-wheels` → `wheels` | `data-native-picker-style` with `data-native-control="platform"`. |
| `--native-haptic` | `native-haptic` → `light`, `native-haptic-medium` → `medium`, `native-haptic-heavy` → `heavy`, `native-haptic-soft` → `soft`, `native-haptic-rigid` → `rigid`, `native-haptic-selection` → `selection`, `native-haptic-success` → `success`, `native-haptic-warning` → `warning`, `native-haptic-error` → `error`, `native-haptic-none` → `none` | Inherited `data-native-haptic` or `@next-native/core/haptics`. |
| `--native-refresh` | `native-refresh` → `auto` | `<PullToRefresh>` from `@next-native/core/refresh`. |
| `--native-virtual-list` | `native-virtual-list` → `on`, `native-virtual-list-off` → `off` | `virtualList` in config or `data-native-virtual-list` on the container. |

## Clipped gradients and paint order

For a negative-z gradient under a sibling, check the layer order where the two overlap.
A transparent, undecorated overflow clip with one mounted child now preserves that child's
negative paint level on both hosts. This also applies with normal blending. UIKit can pass
the blend through that clip so a radial highlight sees the card's background.
A separate stacking context keeps its own order. Check decorated clips or multiple children
against Chrome independently. For a moving backdrop, see [blur costs](performance.md).

## CSS-in-JS

Check how styles reach the component. Run `npx next-native check`, read any skipped-scan notes,
then check `npx next-native inspect` for `nn-web` on the rendered screen. Try the first state change
as well as the initial render. A working style engine does not guarantee every widget works natively.

**Runtime sheets.** A Client Component can add a `<style>` to the head, append style text
or call `sheet.insertRule` and `deleteRule`. React insertion effects publish pending rules
before the corresponding native class commit. Standalone edits batch until the next microtask.
For computed access in release, see [RuntimeStylesheets](web-apis.md#release-bundles).

* In dev and release on iOS simulator and Android emulator, styled-components 6.7 and the Emotion 11 `css` prop rendered
  native cards. Chakra UI 3.38 Box and Button and MUI 7.3 InputBase and Button also rendered natively.
  MUI TextField and Dialog needed web islands. Keep them in separate Client Components.
* JSS 10.10 produced a static class in a JavaScriptCore test. Linked rule edits were untested.
  Rule objects expose `cssText` without editable `style`. Avoid relying on `rule.style` mutations.
* A text insertion whose target could be a normal element can still require a DOM. Sheet owner lookups
  cover runtime sheets only. Move nested CSS, `@font-face`, `@container` and conditional keyframes into
  a build stylesheet. Keep any registry the website needs for server rendering.

**Extracted CSS.** In the five Next.js 16.5.2 release fixtures a Server Component
passed class strings to a Client Component. All five cards rendered natively on iOS simulator and Android
emulator. Direct client imports, development and pointer hover were outside that comparison.

* Panda CSS used `panda codegen` and PostCSS. UnoCSS used PostCSS with `presetWind3`. Both used Turbopack.
* For vanilla-extract, Linaria / WyW-in-JS and Pigment CSS use their Next plugins with `next build --webpack`.
  vanilla-extract packaged an unused web island for its style module. Linaria needs the loader with
  `this.getResolve` and JSX handling for `.js` sources. Pigment imported `@pigment-css/react/styles.css`.

StyleX uses Babel and PostCSS. Check its output separately.

## Style updates on scroll

For a reveal, prefer `animation-timeline: view()` on a block with opacity or transform keyframes.
For a threshold, set a class or `data-*` attribute in an IntersectionObserver callback.
Both hosts track the selectors affected by a change, including siblings, relative `:has()`
chains and filtered `:nth-child()` ranks. Local paint changes can skip layout. A size change,
inherited value or geometry read can still cause wider work. Batch reads before writes.

Check the first frame after scrolling away and back. Distant clipped paint loops can pause
work and sample the current animation time on reveal. A CSS animation restarted by hiding
and showing its ancestor starts at its first sample. See [scroll-linked UI](writing-code.md#scroll-linked-ui)
and [timeline limits](limits.md).

For a direct child write `.card:has(> .active)`. An explicit `:scope` tests the document
root in a stylesheet. Next 16.5.0 Turbopack minification can remove it inside `:has()`.
If dev and release differ, compare the emitted CSS with the source in Chrome.

## CSS property index

These are the public property names in the native `@supports` lookup. A recognized name does not guarantee
every value, selector or animation works. The compiler also expands shorthand declarations such as `transition`.
See `docs/COMPAT.md` for limits and run `npx next-native check` against the actual rules.

<details>
<summary>Browse by property family</summary>

**Animation**

`animation`, `animation-delay`, `animation-direction`, `animation-duration`, `animation-fill-mode`, `animation-iteration-count`, `animation-name`, `animation-range`, `animation-range-end`, `animation-range-start`, `animation-timeline`, `animation-timing-function`

**Border**

`border`, `border-block`, `border-block-color`, `border-block-end`, `border-block-end-color`, `border-block-end-style`, `border-block-end-width`, `border-block-start`, `border-block-start-color`, `border-block-start-style`, `border-block-start-width`, `border-block-style`, `border-block-width`, `border-bottom-width`, `border-collapse`, `border-color`, `border-image`, `border-image-outset`, `border-image-repeat`, `border-image-slice`, `border-image-source`, `border-image-width`, `border-inline`, `border-inline-color`, `border-inline-end`, `border-inline-end-color`, `border-inline-end-style`, `border-inline-end-width`, `border-inline-start`, `border-inline-start-color`, `border-inline-start-style`, `border-inline-start-width`, `border-inline-style`, `border-inline-width`, `border-left-width`, `border-radius`, `border-right-width`, `border-spacing`, `border-style`, `border-top-width`, `border-width`

**Controls, scrolling and other properties**

`-webkit-text-fill-color`, `accent-color`, `appearance`, `caption-side`, `caret-color`, `field-sizing`, `math-depth`, `overflow`, `overflow-anchor`, `overflow-clip-margin`, `overflow-wrap`, `overflow-x`, `overflow-y`, `overscroll-behavior`, `overscroll-behavior-block`, `overscroll-behavior-inline`, `overscroll-behavior-x`, `overscroll-behavior-y`, `pointer-events`, `scrollbar-color`, `scrollbar-width`, `table-layout`, `touch-action`, `will-change`

**Font**

`font`, `font-family`, `font-feature-settings`, `font-kerning`, `font-size`, `font-size-adjust`, `font-stretch`, `font-style`, `font-synthesis`, `font-synthesis-small-caps`, `font-synthesis-style`, `font-synthesis-weight`, `font-variant`, `font-variant-alternates`, `font-variant-caps`, `font-variant-east-asian`, `font-variant-emoji`, `font-variant-ligatures`, `font-variant-numeric`, `font-variant-position`, `font-variation-settings`, `font-weight`, `font-width`

**Grid**

`grid-auto-columns`, `grid-auto-flow`, `grid-auto-rows`, `grid-column`, `grid-column-end`, `grid-column-start`, `grid-row`, `grid-row-end`, `grid-row-start`, `grid-template-areas`, `grid-template-columns`, `grid-template-rows`

**Layout**

`align-content`, `align-items`, `align-self`, `anchor-name`, `anchor-scope`, `aspect-ratio`, `block-size`, `bottom`, `box-shadow`, `box-sizing`, `clear`, `column-gap`, `contain`, `container`, `container-name`, `container-type`, `display`, `flex`, `flex-basis`, `flex-direction`, `flex-flow`, `flex-grow`, `flex-shrink`, `flex-wrap`, `float`, `gap`, `height`, `inline-size`, `inset`, `justify-content`, `justify-items`, `justify-self`, `left`, `max-block-size`, `max-height`, `max-inline-size`, `max-width`, `min-block-size`, `min-height`, `min-inline-size`, `min-width`, `order`, `place-content`, `place-items`, `place-self`, `position`, `position-anchor`, `position-area`, `position-try`, `position-try-fallbacks`, `position-try-order`, `position-visibility`, `right`, `row-gap`, `top`, `width`, `z-index`, `zoom`

**Margin**

`margin`, `margin-block`, `margin-block-end`, `margin-block-start`, `margin-bottom`, `margin-inline`, `margin-inline-end`, `margin-inline-start`, `margin-left`, `margin-right`, `margin-top`, `margin-trim`

**Mask**

`mask`, `mask-clip`, `mask-composite`, `mask-image`, `mask-mode`, `mask-origin`, `mask-position`, `mask-repeat`, `mask-size`, `mask-type`

**Motion and transforms**

`backface-visibility`, `interpolate-size`, `perspective`, `perspective-origin`, `rotate`, `scale`, `scroll-behavior`, `scroll-timeline`, `scroll-timeline-axis`, `scroll-timeline-name`, `timeline-scope`, `transform`, `transform-box`, `transform-origin`, `transform-style`, `transition-behavior`, `transition-delay`, `transition-duration`, `transition-property`, `transition-timing-function`, `translate`, `view-timeline`, `view-timeline-axis`, `view-timeline-inset`, `view-timeline-name`, `view-transition-class`, `view-transition-name`

**Padding**

`padding`, `padding-block`, `padding-block-end`, `padding-block-start`, `padding-bottom`, `padding-inline`, `padding-inline-end`, `padding-inline-start`, `padding-left`, `padding-right`, `padding-top`

**Paint**

`backdrop-filter`, `background`, `background-blend-mode`, `background-color`, `background-image`, `clip`, `clip-path`, `clip-rule`, `color`, `color-interpolation-filters`, `color-scheme`, `corner-bottom-left-shape`, `corner-bottom-right-shape`, `corner-end-end-shape`, `corner-end-start-shape`, `corner-shape`, `corner-start-end-shape`, `corner-start-start-shape`, `corner-top-left-shape`, `corner-top-right-shape`, `filter`, `isolation`, `mix-blend-mode`, `object-fit`, `object-position`, `opacity`, `outline`, `outline-color`, `outline-offset`, `outline-style`, `outline-width`, `visibility`

**SVG**

`cx`, `cy`, `dominant-baseline`, `fill`, `fill-opacity`, `fill-rule`, `flood-color`, `flood-opacity`, `lighting-color`, `marker`, `marker-end`, `marker-mid`, `marker-start`, `paint-order`, `r`, `rx`, `ry`, `stop-color`, `stop-opacity`, `stroke`, `stroke-dasharray`, `stroke-dashoffset`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit`, `stroke-opacity`, `stroke-width`, `vector-effect`, `x`, `y`

**Text**

`text-align`, `text-align-last`, `text-anchor`, `text-autospace`, `text-decoration`, `text-decoration-line`, `text-decoration-skip-ink`, `text-decoration-style`, `text-decoration-thickness`, `text-emphasis`, `text-emphasis-color`, `text-emphasis-position`, `text-emphasis-style`, `text-indent`, `text-justify`, `text-overflow`, `text-shadow`, `text-transform`, `text-underline-offset`, `text-underline-position`, `text-wrap`, `text-wrap-mode`, `text-wrap-style`

**Typesetting**

`counter-increment`, `counter-reset`, `counter-set`, `direction`, `hyphens`, `letter-spacing`, `line-break`, `line-height`, `list-style`, `list-style-image`, `list-style-position`, `list-style-type`, `quotes`, `tab-size`, `unicode-bidi`, `vertical-align`, `white-space`, `word-break`, `word-spacing`

</details>

## Additional declarations

The compiler and runtime also expand or read declarations outside that lookup. Use the CSS names below.
`::-webkit-scrollbar` and `::-webkit-scrollbar-thumb` are pseudo-elements.

* Box and background: `background-attachment`, `background-clip`, `background-origin`, `background-position`,
  `background-repeat`, `background-size`, `box-decoration-break`, `contain-intrinsic-height`,
  `contain-intrinsic-width`, `contain-intrinsic-size`, `contain-intrinsic-inline-size`,
  `contain-intrinsic-block-size`, `grid`, `grid-template`, `grid-gap`, `grid-row-gap`, `grid-column-gap`,
  `content`, `content-visibility`, `grid-area`, `image-rendering`, `inset-block`,
  `inset-block-start`, `inset-block-end`, `inset-inline`, `inset-inline-start`, `inset-inline-end`.
* Borders: `border-top`, `border-right`, `border-bottom`, `border-left`, `border-top-style`, `border-right-style`,
  `border-bottom-style`, `border-left-style`, `border-top-color`, `border-right-color`, `border-bottom-color`,
  `border-left-color`, `border-top-left-radius`, `border-top-right-radius`, `border-bottom-left-radius`,
  `border-bottom-right-radius`, `border-start-start-radius`, `border-start-end-radius`,
  `border-end-start-radius`, `border-end-end-radius`.
* Scrolling: `scroll-snap-type`, `scroll-snap-align`, `scroll-snap-stop`, `scroll-padding`, `scroll-padding-top`,
  `scroll-padding-right`, `scroll-padding-bottom`, `scroll-padding-left`, `scroll-margin`, `scroll-margin-top`,
  `scroll-margin-right`, `scroll-margin-bottom`, `scroll-margin-left`,
  `scroll-margin-block`, `scroll-margin-block-start`, `scroll-margin-block-end`, `scroll-margin-inline`,
  `scroll-margin-inline-start`, `scroll-margin-inline-end`, `scroll-padding-block`, `scroll-padding-block-start`,
  `scroll-padding-block-end`, `scroll-padding-inline`, `scroll-padding-inline-start`, `scroll-padding-inline-end`.
* Text and motion: `line-clamp`, `-webkit-line-clamp`, `-webkit-box-orient`, `word-wrap`, `text-decoration-color`,
  `transition`, `animation-play-state`. See [animations](animations.md).

Use CSS Modules, global styles or the CSS generated by Tailwind. For the system bars and keyboard
see [safe areas](app-shell.md#safe-areas-status-bar-dark-mode). For dynamic style elements,
variables and platform checks see [writing code](writing-code.md).

## Minimal magic

Use the same component on the web, iOS and Android. React controls what happens when you press the button.
CSS controls how it looks and where it appears. For example, put this button on a profile page.

```tsx
// app/FollowButton.tsx
"use client"

import { useState } from "react"

export default function FollowButton() {
  const [following, setFollowing] = useState(false)
  return (
    <button
      type="button"
      data-native-haptic="light"
      className="follow"
      aria-label="Follow"
      aria-pressed={following}
      onClick={() => setFollowing(value => !value)}
    >
      {following ? "Following" : "Follow"}
    </button>
  )
}
```

Add the rule to the style sheet that your layout imports.

```css
.follow {
  padding: 12px 20px;
  border-radius: 24px;
  background-color: #163d32;
  color: white;
}
```

The label changes on all three platforms. This example keeps the choice until the component unmounts.
The button requests a light tap on supported phones. Device settings can turn it off.
Browsers keep the property without playing a haptic effect.

If a media query hides the sidebar on narrow screens, it also hides the buttons inside it.
To give phone users the same action, render `FollowButton` in a place they can reach.
If you show it twice, keep the state in a common parent so both buttons agree.

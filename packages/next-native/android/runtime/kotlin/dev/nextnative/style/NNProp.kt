// Port of ios/Runtime/Style/NNProp.swift (lockstep:).
// The style properties the runtime understands (RN-style camelCase keys of the style table, styles.md §4),
// their CSS initial values and the shorthands the converter may emit. Entry names are the table keys (Swift case names).

@file:Suppress("EnumEntryName")

package dev.nextnative.style

enum class NNProp {
    display, position, top, right, bottom, left, zIndex, boxSizing, overflowX, overflowY,
    flexDirection, flexWrap, flexGrow, flexShrink, flexBasis,
    alignItems, alignSelf, alignContent, justifyContent, justifyItems, justifySelf, rowGap, columnGap,
    gridTemplateColumns, gridTemplateRows, gridAutoColumns, gridAutoRows, gridAutoFlow,
    gridColumnStart, gridColumnEnd, gridRowStart, gridRowEnd,
    width, height, minWidth, minHeight, maxWidth, maxHeight, aspectRatio,
    marginTop, marginRight, marginBottom, marginLeft,
    paddingTop, paddingRight, paddingBottom, paddingLeft,
    borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth,
    borderTopStyle, borderRightStyle, borderBottomStyle, borderLeftStyle,
    borderTopColor, borderRightColor, borderBottomColor, borderLeftColor,
    borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius,
    outlineWidth, outlineStyle, outlineColor, outlineOffset,
    backgroundColor, backgroundImage, opacity, boxShadow, filter, backdropFilter, objectFit, objectPosition, visibility, pointerEvents,
    /** Per `background-image` layer (lists, repeated to the number of layers; empty = the initial value): the tile size
     *  (`auto`, `cover`, `contain`, `[w, h]`), its position (`[x%, xpx, y%, ypx]`), repeat (`[x, y]` keywords), and the
     *  painting and positioning boxes (`border-box`, `padding-box`, `content-box`; `text` clips to the glyphs). */
    backgroundSize, backgroundPosition, backgroundRepeat, backgroundClip, backgroundOrigin,
    /** `mask-image` layers (alpha masks of the box) and their lists, as the background's. */
    maskImage, maskSize, maskPosition, maskRepeat, maskOrigin, maskClip,
    transform, translate, rotate, scale, transformOrigin,
    color, fontFamily, fontSize, fontWeight, fontStyle, lineHeight, letterSpacing,
    textAlign, textTransform, textDecorationLine, textDecorationColor, textDecorationStyle, textDecorationThickness,
    textUnderlineOffset, textShadow, whiteSpace, textOverflow, numberOfLines,
    transitionProperty, transitionDuration, transitionDelay, transitionTimingFunction,
    animationName, animationDuration, animationTimingFunction, animationDelay, animationIterationCount,
    animationDirection, animationFillMode, animationPlayState,
    /** Scroll-driven animations (dom/NNAnimations' scroll timelines): per animation `auto` (time), `none`, a timeline
     *  name or `["scroll", scroller, axis]`, and the part of the scroll range it plays over (`normal`, px, %); a scroller
     *  names its timeline with `scrollTimelineName` / `scrollTimelineAxis` (one, not lists); `timelineScope` (`none`,
     *  `all` or a list of names) makes a descendant's named timeline visible to the whole subtree (§4.2); a view timeline's subject
     *  has `viewTimelineName` / `-Axis` / `-Inset` (`[start, end]`). */
    animationTimeline, animationRangeStart, animationRangeEnd, scrollTimelineName, scrollTimelineAxis, timelineScope,
    viewTimelineName, viewTimelineAxis, viewTimelineInset,
    /** `interpolate-size` (inherited, CSS Values 5 §7): `allow-keywords` lets width and height animate to and from
     *  intrinsic keywords such as `auto` (dom/NNLayoutAnimations). */
    interpolateSize,
    /** `auto` opts a list's rows into virtualization; the height of `contain-intrinsic-size` is their size estimate. */
    contentVisibility, containIntrinsicHeight,
    /** Form controls: native drawing or none, checkbox/radio tint, text cursor color, textarea growth. */
    appearance, accentColor, caretColor, fieldSizing,
    /** Tables: collapsed or separated borders, spacing between separated cells, column widths from the content or from
     *  the first row, vertical alignment inside cells, caption above or below; tabular figures. */
    borderCollapse, borderSpacingX, borderSpacingY, tableLayout, verticalAlign, captionSide, fontVariantNumeric,
    /** Font features (text/NNFonts `features`): the other font-variant longhands, `font-feature-settings` (the
     *  converter's `"tag" value, …` text) and `font-kerning`, all inherited, turned into OpenType feature settings. */
    fontVariantLigatures, fontVariantCaps, fontVariantEastAsian, fontVariantPosition, fontFeatureSettings, fontKerning,
    /** Emphasis marks (text/NNInlineContent, NNTextLayout): the mark drawn over each character (the converter maps the
     *  style to its character, or `none`), its color (currentColor: the text's) and side (`over`, `under`), inherited. */
    textEmphasisStyle, textEmphasisColor, textEmphasisPosition,
    /** CSS scroll snap in overflow boxes: the container's axis and strictness, its snapport padding, and each child's
     *  alignment. */
    scrollSnapType, scrollSnapAlign, scrollPaddingTop, scrollPaddingRight, scrollPaddingBottom, scrollPaddingLeft,
    /** List items (`display: list-item`): the marker's counter style or string and its position; `content` is read from
     *  `::marker` rules only (the marker's text). */
    listStyleType, listStylePosition, content,
    /** Inline text layout: first-line indent, line breaking inside words, hyphenation, wrapping (`text-wrap`: nowrap,
     *  balance, pretty), the marks of `<q>` and the extra space of each word separator. */
    textIndent, wordBreak, overflowWrap, hyphens, textWrapMode, textWrapStyle, quotes, wordSpacing,
    /** Container queries: the element answers its descendants' `@container` conditions and cq* units (NNContainers). */
    containerType, containerName,
    /** `isolation: isolate` makes a stacking context (NNPaint.isStackingContext). */
    isolation,
    /** `contain` (CSS Containment 2): `none` or the containment types the converter lists (NNContainment). */
    contain,
    /** `direction` (inherited): the inline base direction, `ltr` or `rtl` (CSS Writing Modes 4 §2.1): flex rows and block
     *  alignment run from the right (NNYoga), `start`/`end` text alignment follows it (NNInlineContent). The `dir`
     *  attribute sets it as a presentational hint (NNDocument). */
    direction,
    /** `overflow-clip-margin` (CSS Overflow 4 §3.3): `<box> <px>px`, how far past its box an `overflow: clip` (or
     *  paint-contained) box draws its content (NNPaint.overflowClipInsets). */
    overflowClipMargin,
    /** CSS counters (dom/NNCounters): `name [integer]` pairs as written, or `none`. */
    counterReset, counterIncrement, counterSet,
    /** Text and fonts (wpt-text-2): which faces may be synthesized (`auto`/`none`: a bold, an oblique, small capitals;
     *  text/NNFonts), the font's variation axes (`"wght" 650, …`, after the ones font-weight sets), whether underlines skip
     *  the glyphs' ink (NNTextLayout), all inherited. */
    fontSynthesisWeight, fontSynthesisStyle, fontSynthesisSmallCaps, fontVariationSettings, textDecorationSkipInk,
    /** `corner-shape` (CSS Borders 4 §5.3): each corner's superellipse parameter (round 1, squircle 2, bevel 0, scoop -1,
     *  square and notch ±1e9), drawn by render/NNCornerShape. */
    cornerTopLeftShape, cornerTopRightShape, cornerBottomRightShape, cornerBottomLeftShape,
    /** `border-image` (CSS Backgrounds 3 §6, render/NNBorderImage): the source (an image list like `background-image`'s,
     *  one item), the slice (1–4 numbers or percentages, `fill`), the widths (1–4: `"<n>x"` factors of the border width,
     *  px, percentages, `auto`), the outsets (1–4: factors or px) and the repeat (horizontal, vertical); empty lists are
     *  the initial values (100%, 1x, 0, stretch). */
    borderImageSource, borderImageSlice, borderImageWidth, borderImageOutset, borderImageRepeat,
    /** Floats (CSS 2.1 §9.5, dom/NNFloats): `float` (`none`, `left`, `right`, `inline-start`, `inline-end`) and `clear`
     *  (also `both`), not inherited. A float is blockified; an absolutely positioned box's float computes to `none`. */
    float, clear,
    /** `margin-trim` (CSS Box 4 §3, not inherited): `none` or the trimmed sides as written (`block`, `block-start`…);
     *  a block container's first and last children's block margins (NNIntrinsic.collapseMargins). */
    marginTrim,
    /** `order` (an <integer>): flex and grid items are laid out and painted in order-modified document order (Flexbox
     *  §5.4, Grid §8.6; NNDocument.syncItems); focus and accessibility keep document order. */
    order,
    /** `list-style-image` (CSS Lists 3 §3.3, inherited): an image list like `background-image`'s (one item) or `none`;
     *  a list item's marker shows it instead of its counter style (dom/NNListMarker). */
    listStyleImage,
    /** 3D transforms (CSS Transforms 2, render/NNTransform): `perspective` (px, or `none`), `perspective-origin` ([x, y]
     *  lengths or percentages of the box), `transform-style` (`flat`, `preserve-3d`), `backface-visibility` (`visible`,
     *  `hidden`). Not inherited. */
    perspective, perspectiveOrigin, transformStyle, backfaceVisibility,
    /** Compositing and Blending 1: `mix-blend-mode` (the box blended with what is behind it) and `background-blend-mode`
     *  (one per background layer, a list as `background-size`'s). Not inherited. */
    mixBlendMode, backgroundBlendMode,
    /** CSS Masking 1 §6: `mask-mode` (`alpha`, `luminance`, `match-source` per mask layer) and `mask-composite` (`add`,
     *  `subtract`, `intersect`, `exclude`: each layer with the layers below it), lists as the mask's. */
    maskMode, maskComposite,
    /** `-webkit-text-fill-color` (Compatibility §5.1, inherited): the glyphs' fill; `currentColor` (the initial) is `color`. */
    textFillColor,
    /** `tab-size` (CSS Text 3 §4.2, inherited): a multiplier (that many spaces) or a length (px); NNInlineContent's tabs. */
    tabSize,
    /** `grid-template-areas` (Grid §7.3, not inherited): its rows as strings (`"head head"`, `.` an empty cell), [] for
     *  `none`; NNGridNames gives the areas' lines and tracks to both grid engines. */
    gridTemplateAreas,
    /** `unicode-bidi` (CSS Writing Modes 4 §2.2, not inherited): `normal`, `embed`, `isolate`, `bidi-override`,
     *  `isolate-override`, `plaintext`; an inline element's text is wrapped in the matching bidi controls
     *  (text/NNInlineContent), a block's `plaintext` takes each paragraph's direction from its text. The UA sheet sets it
     *  for `dir`, `<bdi>` and `<bdo>` as HTML's rendering section does. */
    unicodeBidi,
    /** Not a CSS property: the color matrix of the `filter`s of the element and its ancestors (computed by the
     *  resolver, applied to every color the element paints; NNColorMatrix). */
    colorFilter,
    /** `scroll-margin-*` (CSS Scroll Snap 1 §4.1, not inherited): the outsets of a box's scroll target area, which
     *  scrollIntoView and a fragment's scroll align (`scroll-mt-20` below a sticky header). px. */
    scrollMarginTop, scrollMarginRight, scrollMarginBottom, scrollMarginLeft,
    /** `scroll-behavior` (CSSOM View §13.1: `auto`, `smooth`; not inherited): a scroll container's (the root's for the
     *  page) fragment scrolls and `behavior: "auto"` scrollIntoView calls animate when `smooth`. */
    scrollBehavior,
    /** `scroll-snap-stop` (CSS Scroll Snap 1 §6.2.1: `normal`, `always`; not inherited): a fling does not pass the
     *  snap area's position (dom/NNScrollMath.choose). */
    scrollSnapStop,
    /** `overscroll-behavior-x` / `-y` (CSS Overscroll Behavior 1: `auto`, `contain`, `none`; not inherited): at a scroll
     *  container's edge a new drag it cannot take goes on to the scroller around it (`auto`) or stops there; `none` also
     *  drops its glow (render/NNScrollLatch; the root's: the page). */
    overscrollBehaviorX, overscrollBehaviorY,
    /** `overflow-anchor` (CSS Scroll Anchoring 1 §2.3: `auto`, `none`; not inherited): `none` keeps the box and what it
     *  holds out of the page's anchor selection; on the root or the body, the page does not anchor (NNDocument). */
    overflowAnchor,
    /** `text-align-last` (CSS Text 3 §6.3: `auto` or a text-align value) and `text-justify` (§6.4: `auto`, `none`,
     *  `inter-word`, `inter-character`), inherited: NNInlineContent / NNTextLayout. */
    textAlignLast, textJustify,
    /** `color-scheme` (CSS Color Adjust 1 §2.1: `normal`, `light`, `dark` or `light dark`), inherited: light-dark() and
     *  the system colors resolve against the element's used scheme (NNStyleResolver.usesDark); `scrollbar-width` (CSS
     *  Scrollbars 1 §3: auto, thin, none; `::-webkit-scrollbar { display: none }` too), not inherited: `none` hides a
     *  scroll container's indicators. */
    colorScheme, scrollbarWidth,
    /** `scrollbar-color` (inherited; `auto` or `custom`: its colours are not drawn) and the `::-webkit-scrollbar` /
     *  `-thumb` rules as the converter files them on the element (flatten.ts webkitScrollbar: `webkitScrollbar` `custom`,
     *  its `display`, the thumb painted or `none`), not inherited: NNComputedStyle.hidesScrollbars. */
    scrollbarColor, webkitScrollbar, webkitScrollbarDisplay, webkitScrollbarThumb,
    /** `box-decoration-break` (CSS Fragmentation 3 §5.4: `slice` or `clone`), not inherited: how an inline box's
     *  background, border, radii and shadows are drawn on its line fragments (text/NNTextLayout.Chip.clone). */
    boxDecorationBreak,
    /** `will-change` (Will Change 1 §2, not inherited): `auto` or the properties named, space-separated; one that would
     *  make a Backdrop Root makes the box one (NNComputedStyle.isBackdropRoot). Its stacking context is the converter's
     *  `isolation: isolate`. */
    willChange,
    /** `font-size-adjust` (CSS Fonts 5 §2.6: `none` or `<metric> <number>|from-font`, the converter's `ex-height 0.5`),
     *  `font-stretch` (CSS Fonts 4 §2.3: a percentage, 100 normal) and `line-break` (CSS Text 3 §5.3: auto, loose,
     *  normal, strict, anywhere), all inherited: NNFonts.adjustedSize, face matching by width (NNFontRegistry) and the
     *  `wdth` axis, NNTextLayout's breaking. */
    fontSizeAdjust, fontStretch, lineBreak,
    /** `font-variant-alternates` (CSS Fonts 4 §6.8, inherited) as the converter resolves it against @font-feature-values:
     *  `normal`, or the features of every family then `;<family>=<features>` per family (NNFontFeatures.of). */
    fontVariantAlternates,
    /** `contain-intrinsic-width` (CSS Sizing 4 §5.1, not inherited): the content width of a box with size or inline-size
     *  containment (`none`: 0); its height is `containIntrinsicHeight`'s. */
    containIntrinsicWidth,
    /** The content language (HTML §3.2.6.2: the nearest `lang` attribute, inherited; `""` unknown), set by the resolver
     *  from the element's attribute, not by CSS: the generic families and the initial one resolve per script under it
     *  (iOS NNFonts.font(for:), as Chrome's per-script font settings; Chrome on Android has none: fallback only). */
    contentLanguage,
    /** `-webkit-box-orient` (Compatibility, not inherited): `horizontal` (the initial) or `vertical`; with `display:
     *  -webkit-box` the resolver keeps `-webkit-line-clamp` only for `vertical` (CSS Overflow 4 §4.2, NNStyleResolver). */
    boxOrient,
    /** `view-transition-name` / `view-transition-class` (CSS View Transitions 1 §5, 2 §3.2, not inherited): the name an
     *  element is captured with in a view transition (`none`, `auto`, `match-element` or an ident) and its classes
     *  (`none` or idents joined by spaces): render/NNViewTransition. */
    viewTransitionName, viewTransitionClass,
    /** `image-rendering` (CSS Images 3 §5.4, inherited): `auto`, `smooth`, `high-quality`, `pixelated`, `crisp-edges`;
     *  the last two scale the element's pictures (`<img>`, backgrounds, border images) without smoothing, as Chrome
     *  does for both (nearest neighbour up and down). */
    imageRendering,
    /** `transition-behavior` (CSS Transitions 2 §2.5): `normal` or `allow-discrete`, one keyword or a list matched to
     *  transition-property by index. `allow-discrete` lets `display` (and `overlay` on top-layer elements) transition. */
    transitionBehavior,
    /** `text-indent`'s `hanging` (CSS Text 3 §8.1, inherited with text-indent; the converter sets both): `normal` indents
     *  the block's first line, `hanging` every line but that one (NNInlineContent). */
    textIndentLines,
    /** Newer text properties (the converter's props.ts textKeyword; inherited): `text-underline-position`
     *  (`auto`, `from-font`, `under`: NNTextDecoration.position), `text-autospace` (`normal`, `no-autospace`:
     *  NNInlineContent.autospace), `font-variant-emoji` (`normal`, `text`, `emoji`, `unicode`: NNInlineContent's
     *  presentation selectors), `math-depth` (a number, `auto-add`, `add(n)`; computed to a number by the resolver, which
     *  `font-size: math` scales by). */
    textUnderlinePosition, textAutospace, fontVariantEmoji, mathDepth,
    /** `background-attachment` (CSS Backgrounds 3 §3.5, not inherited): per background layer `scroll` or `fixed` (the
     *  layer positioned and sized against the viewport, kept still while the page scrolls: render/NNBoxView); the
     *  converter writes `local` as `scroll`. */
    backgroundAttachment,
    /** `touch-action` (Pointer Events 3 §11, not inherited): the pans a touch on the box may start (render/NNScrollLatch's
     *  NNTouchAction; iOS: NNProp.touchAction). */
    touchAction,
    /** CSS Anchor Positioning 1 (none inherited; dom/NNAnchors): `anchor-name` (`none`, names comma-separated, or
     *  `attr(x)`: typed attr(), the element's attribute), `position-anchor` (`auto`, `normal`, `none` or a name),
     *  `anchor-scope` (`none`, `all` or names), `position-area` (`none` or one / two area keywords),
     *  `position-try-fallbacks` (`none` or options comma-separated), `position-try-order`, `position-visibility`. */
    anchorName, positionAnchor, anchorScope, positionArea, positionTryFallbacks, positionTryOrder, positionVisibility,
    /** `zoom` (CSS Viewport 1 §5, not inherited): a factor ≥ 0 (the converter's number; `normal` 1). The resolver multiplies
     *  it down the tree (`NNComputedStyle.zoomFactor`) and scales the element's lengths by the product (as Chrome 157). */
    zoom,
    /** SVG painting (dom/NNSVG), last (`SVG_START`): the `fill`/`stroke` paints (a color, `none`, `currentColor`,
     *  `url(#id) [fallback]`), their opacities and the stroke's geometry, gradient stops, clipping, masking, markers and
     *  text alignment. Presentation attributes are the lowest author declarations (NNInlineStyle.presentation); inherited
     *  as in SVG (the table's `inherited` list) except stop-*, clip-path, mask and vector-effect. A computed style keeps
     *  them apart (NNComputedStyle.svg), allocated only when one differs from its initial value. */
    fill, stroke, fillOpacity, fillRule, strokeOpacity, strokeWidth, strokeLinecap, strokeLinejoin, strokeMiterlimit,
    strokeDasharray, strokeDashoffset, stopColor, stopOpacity, clipPath, clipRule, mask, markerStart, markerMid, markerEnd,
    textAnchor, dominantBaseline, vectorEffect, paintOrder,
    /** SVG 2 geometry properties of circle, ellipse and rect (presentation attributes on those elements only): lengths or
     *  percentages of the viewport, `auto` for rx/ry. Not inherited. */
    cx, cy, r, rx, ry, x, y,
    /** `mask-type` (CSS Masking 1 §7.1, on <mask> elements): luminance or alpha. Not inherited. */
    maskType,
    /** `transform-box` (CSS Transforms 1 §6.1): SVG content's reference box (view-box, fill-box, stroke-box). Not inherited. */
    transformBox,
    /** Filter Effects 1 §15.5 and §17: feFlood's and feDropShadow's `flood-color` and `flood-opacity` (not inherited), and
     *  `color-interpolation-filters` (inherited; `auto` is sRGB, as in Chrome). */
    floodColor, floodOpacity, colorInterpolationFilters,
    /** Filter Effects 1 §15.14 / §15.21: the lighting filters' `lighting-color` (not inherited; initial white). */
    lightingColor,
    /** The legacy `clip` (CSS Masking 1 §8, not inherited): `auto` or `rect(t r b l)` (NNInlineStyle.legacyClip), on absolutely
     *  positioned boxes only (NNClipShape.legacyClip). Kept with the SVG properties. */
    clip;

    /** Swift `rawValue`. */
    val rawValue: Int get() = ordinal

    val isColor: Boolean
        get() = when (this) {
            color, backgroundColor, borderTopColor, borderRightColor, borderBottomColor, borderLeftColor,
            textDecorationColor, outlineColor, accentColor, caretColor, fill, stroke, stopColor, floodColor, textEmphasisColor, textFillColor, lightingColor -> true
            else -> false
        }

    /** Values the converter emits as template text ({"$css": …}) to be finished after the cascade (NNCSSText). */
    val isComposed: Boolean
        get() = when (this) {
            boxShadow, textShadow, filter, backdropFilter, transform, translate, rotate, scale, backgroundImage, maskImage, scrollSnapType,
            borderImageSource, listStyleImage, scrollbarColor -> true
            else -> false
        }

    /** The property on the other inline side (left ↔ right; a corner's ↔ the corner across the inline axis): where a
     *  logical declaration lands in an rtl box. */
    val mirrored: NNProp get() = when (this) {
        left -> right; right -> left
        marginLeft -> marginRight; marginRight -> marginLeft
        paddingLeft -> paddingRight; paddingRight -> paddingLeft
        borderLeftWidth -> borderRightWidth; borderRightWidth -> borderLeftWidth
        borderLeftStyle -> borderRightStyle; borderRightStyle -> borderLeftStyle
        borderLeftColor -> borderRightColor; borderRightColor -> borderLeftColor
        borderTopLeftRadius -> borderTopRightRadius; borderTopRightRadius -> borderTopLeftRadius
        borderBottomLeftRadius -> borderBottomRightRadius; borderBottomRightRadius -> borderBottomLeftRadius
        cornerTopLeftShape -> cornerTopRightShape; cornerTopRightShape -> cornerTopLeftShape
        cornerBottomLeftShape -> cornerBottomRightShape; cornerBottomRightShape -> cornerBottomLeftShape
        else -> this
    }

    companion object {
        /** Background and mask layer sizes and positions: their templates resolve with the composed properties when
         *  they use font-relative units (NNStyleResolver). */
        val layerLengths: Set<NNProp> by lazy { setOf(backgroundSize, backgroundPosition, maskSize, maskPosition) }
        val allCases: Array<NNProp> = entries.toTypedArray()
        val count: Int = allCases.size
        /** The first SVG property: the properties before it are every element's (NNComputedStyle.values). */
        @JvmField val SVG_START: Int = fill.ordinal
        /** The properties every computed style holds, and the SVG ones. */
        val coreCases: Array<NNProp> = allCases.copyOfRange(0, SVG_START)
        val svgCases: Array<NNProp> = allCases.copyOfRange(SVG_START, allCases.size)

        /** Every property by its own name (no shorthands). */
        private val byName0: Map<String, NNProp> = allCases.associateBy { it.name }

        /** Table key → property, plus the shorthand keys expanded in place (same cascade position). */
        val byName: Map<String, List<NNProp>> = run {
            val m = HashMap<String, List<NNProp>>()
            for (p in allCases) if (p != colorFilter) m[p.name] = listOf(p)
            m["margin"] = listOf(marginTop, marginRight, marginBottom, marginLeft)
            m["padding"] = listOf(paddingTop, paddingRight, paddingBottom, paddingLeft)
            m["borderWidth"] = listOf(borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth)
            m["borderColor"] = listOf(borderTopColor, borderRightColor, borderBottomColor, borderLeftColor)
            m["borderRadius"] = listOf(borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius)
            m["gap"] = listOf(rowGap, columnGap)
            m["overflow"] = listOf(overflowX, overflowY)
            m["overscrollBehavior"] = listOf(overscrollBehaviorX, overscrollBehaviorY)
            m["scrollPadding"] = listOf(scrollPaddingTop, scrollPaddingRight, scrollPaddingBottom, scrollPaddingLeft)
            m["scrollMargin"] = listOf(scrollMarginTop, scrollMarginRight, scrollMarginBottom, scrollMarginLeft)
            // keys of runtime templates (`{"$css": …}`, NNStyleResolver): the converter types these itself otherwise
            m["inset"] = listOf(top, right, bottom, left)
            m["animation"] = listOf(animationName, animationDuration, animationTimingFunction, animationDelay, animationIterationCount,
                animationDirection, animationFillMode, animationPlayState)
            for (key in listOf("padding", "margin", "inset")) { // logical → physical (left-to-right)
                val p = { side: String -> byName0[if (key == "inset") side.lowercase() else key + side]!! }
                m[key + "Inline"] = listOf(p("Left"), p("Right"))
                m[key + "Block"] = listOf(p("Top"), p("Bottom"))
                m[key + "InlineStart"] = listOf(p("Left"))
                m[key + "InlineEnd"] = listOf(p("Right"))
                m[key + "BlockStart"] = listOf(p("Top"))
                m[key + "BlockEnd"] = listOf(p("Bottom"))
            }
            m["inlineSize"] = listOf(width)
            m["blockSize"] = listOf(height)
            m["minInlineSize"] = listOf(minWidth); m["maxInlineSize"] = listOf(maxWidth)
            m["minBlockSize"] = listOf(minHeight); m["maxBlockSize"] = listOf(maxHeight)
            // logical border longhands (left-to-right)
            m["borderStyle"] = listOf(borderTopStyle, borderRightStyle, borderBottomStyle, borderLeftStyle)
            val edges = mapOf("Block" to listOf("Top", "Bottom"), "Inline" to listOf("Left", "Right"), "BlockStart" to listOf("Top"),
                "BlockEnd" to listOf("Bottom"), "InlineStart" to listOf("Left"), "InlineEnd" to listOf("Right"))
            for ((logical, sides) in edges) {
                for (part in listOf("Width", "Style", "Color")) m["border$logical$part"] = sides.map { byName0["border$it$part"]!! }
            }
            m["lineClamp"] = listOf(numberOfLines)
            m["WebkitLineClamp"] = listOf(numberOfLines) // React's key for -webkit-line-clamp
            m["WebkitBoxOrient"] = listOf(boxOrient) // React's key for -webkit-box-orient
            m["cssFloat"] = listOf(float) // React's (and the CSSOM's) other key for float
            m["marker"] = listOf(markerStart, markerMid, markerEnd)
            m["borderStartStartRadius"] = listOf(borderTopLeftRadius)
            m["borderStartEndRadius"] = listOf(borderTopRightRadius)
            m["borderEndStartRadius"] = listOf(borderBottomLeftRadius)
            m["borderEndEndRadius"] = listOf(borderBottomRightRadius)
            m["cornerShape"] = listOf(cornerTopLeftShape, cornerTopRightShape, cornerBottomRightShape, cornerBottomLeftShape)
            m["cornerStartStartShape"] = listOf(cornerTopLeftShape)
            m["cornerStartEndShape"] = listOf(cornerTopRightShape)
            m["cornerEndStartShape"] = listOf(cornerBottomLeftShape)
            m["cornerEndEndShape"] = listOf(cornerBottomRightShape)
            // shorthands the converter leaves to the runtime when they read vars (`background: var(--button-bg)`,
            // `border: 1px solid var(--x)`): expanded after substitution (NNCSSText.shorthand)
            for ((key, props) in NNCSSText.shorthandTargets) m[key] = props
            m
        }

        /** Box shorthands whose template text holds one value per side (`margin: var(--a) auto`): how many values the
         *  shorthand has at most (4: top right bottom left; 2: start end), for NNStyleTable to split it. */
        /** The logical keys (`marginInlineStart`, `paddingInline`, `borderInlineEndWidth`, `borderStartEndRadius`,
         *  `cornerEndStartShape`…): byName maps them left-to-right, and their declarations flip (NNDecl.flips) in an rtl box. */
        val flipKeys: Set<String> by lazy {
            byName.keys.filter { (it.contains("Inline") && !it.endsWith("Size")) || it.contains("StartStart") || it.contains("StartEnd") || it.contains("EndStart") || it.contains("EndEnd") }.toHashSet()
        }

        /** The four sides' `border-*-style` (top, right, bottom, left). */
        val borderStyles: List<NNProp> by lazy { listOf(borderTopStyle, borderRightStyle, borderBottomStyle, borderLeftStyle) }
        /** The four corners' `corner-*-shape` (top-left, top-right, bottom-right, bottom-left). */
        val cornerShapes: List<NNProp> by lazy { listOf(cornerTopLeftShape, cornerTopRightShape, cornerBottomRightShape, cornerBottomLeftShape) }

        val boxShorthands: Map<String, Int> = mapOf("margin" to 4, "padding" to 4, "inset" to 4, "borderWidth" to 4, "borderStyle" to 4, "borderRadius" to 4,
            "scrollPadding" to 4, "scrollMargin" to 4, "gap" to 2, "paddingInline" to 2, "paddingBlock" to 2,
            "marginInline" to 2, "marginBlock" to 2, "insetInline" to 2, "insetBlock" to 2)

        /** Box lengths Yoga lays out, which may hold a sum of % and px (`calc(100% - 2rem)` as `.list([.percent, .number])`,
         *  NNStyleValue.parse / NNCSSText.plain) or min()/max()/clamp() of a percentage (NNEnvLength.evaluateLength),
         *  resolved against the containing block by NNYoga (flex-basis: the flex container's inner main size). */
        val boxLengths: List<NNProp> = listOf(width, height, minWidth, minHeight, maxWidth, maxHeight, top, right, bottom, left,
            marginTop, marginRight, marginBottom, marginLeft, paddingTop, paddingRight, paddingBottom, paddingLeft, flexBasis)

        /** The corner radii: a percentage (or a %/px sum, min()/max() of one) of the border box's width or height, which
         *  NNBoxView.fittedRadii resolves (an elliptical corner is `{x, y}`). */
        val radii: List<NNProp> = listOf(borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius)

        /** The lengths that keep their percentages through the cascade: box lengths and radii. */
        val percentLengths: Set<NNProp> = (boxLengths + radii).toSet()

        /** The lengths `zoom` scales (CSS Viewport 1 §5: every absolute length of the element; font-size and line-height
         *  apart, NNStyleResolver), and the composed values whose lengths it scales (`zoomedComposed`). Not yet: transforms,
         *  filters, a px + em calc(), an unsized image's natural size, layer positions (docs/COMPAT.md zoom). */
        val zoomedLengths: Set<NNProp> = (boxLengths + radii + listOf(rowGap, columnGap, borderTopWidth, borderRightWidth,
            borderBottomWidth, borderLeftWidth, outlineWidth, outlineOffset, letterSpacing, wordSpacing, textIndent,
            textDecorationThickness, textUnderlineOffset, borderSpacingX, borderSpacingY, scrollPaddingTop, scrollPaddingRight,
            scrollPaddingBottom, scrollPaddingLeft, scrollMarginTop, scrollMarginRight, scrollMarginBottom, scrollMarginLeft,
            containIntrinsicHeight, containIntrinsicWidth, perspective)).toSet()
        val zoomedComposed: List<NNProp> = listOf(boxShadow, textShadow, gridTemplateColumns, gridTemplateRows, gridAutoColumns, gridAutoRows)

        private val auto = NNStyleValue.Keyword("auto")
        private val none = NNStyleValue.Keyword("none")
        private val normal = NNStyleValue.Keyword("normal")
        private val zero = NNStyleValue.Num(0.0)
        private val emptyLst = NNStyleValue.Lst(emptyList())

        /** CSS initial values (port of `INITIAL` in resolve.mjs, plus the properties it does not compare). Shared: never
         *  mutate the array (copy it). */
        val initial: Array<NNStyleValue> = allCases.map { p ->
            when (p) {
                display -> NNStyleValue.Keyword("inline")
                position -> NNStyleValue.Keyword("static")
                top, right, bottom, left, zIndex, width, height, minWidth, minHeight, flexBasis, alignSelf, aspectRatio,
                justifySelf, gridColumnStart, gridColumnEnd, gridRowStart, gridRowEnd, textDecorationThickness,
                textUnderlineOffset, appearance, accentColor, caretColor -> auto
                fieldSizing -> NNStyleValue.Keyword("fixed")
                borderCollapse -> NNStyleValue.Keyword("separate")
                borderSpacingX, borderSpacingY -> zero
                tableLayout -> auto
                verticalAlign -> NNStyleValue.Keyword("baseline")
                captionSide -> NNStyleValue.Keyword("top")
                fontVariantNumeric, fontVariantLigatures, fontVariantCaps, fontVariantEastAsian, fontVariantPosition,
                fontFeatureSettings -> normal
                fontKerning -> auto
                textEmphasisStyle -> none
                textEmphasisColor -> NNStyleValue.Keyword("currentColor")
                textEmphasisPosition -> NNStyleValue.Keyword("over")
                scrollSnapType, scrollSnapAlign -> none
                fill, stopColor, floodColor -> NNStyleValue.Color(NNColor.black)
                lightingColor -> NNStyleValue.Color(NNColor.white)
                clip -> auto
                stroke, strokeDasharray, clipPath, mask, markerStart, markerMid, markerEnd, vectorEffect -> none
                fillOpacity, strokeOpacity, stopOpacity, floodOpacity, strokeWidth -> NNStyleValue.Num(1.0)
                fillRule, clipRule -> NNStyleValue.Keyword("nonzero")
                strokeLinecap -> NNStyleValue.Keyword("butt")
                strokeLinejoin -> NNStyleValue.Keyword("miter")
                strokeMiterlimit -> NNStyleValue.Num(4.0)
                strokeDashoffset -> zero
                textAnchor -> NNStyleValue.Keyword("start")
                dominantBaseline -> auto
                paintOrder -> normal
                cx, cy, r, x, y -> zero
                rx, ry -> auto
                maskType -> NNStyleValue.Keyword("luminance")
                transformBox -> NNStyleValue.Keyword("view-box")
                colorInterpolationFilters -> NNStyleValue.Keyword("linearRGB")
                listStyleType -> NNStyleValue.Keyword("disc")
                listStylePosition -> NNStyleValue.Keyword("outside")
                content -> normal
                textIndent -> zero
                wordBreak, overflowWrap, containerType -> normal
                hyphens -> NNStyleValue.Keyword("manual")
                textWrapMode -> NNStyleValue.Keyword("wrap")
                textWrapStyle, quotes -> auto
                containerName -> none
                isolation -> auto
                contain -> none
                direction -> NNStyleValue.Keyword("ltr")
                overflowClipMargin -> NNStyleValue.Keyword("padding-box 0px")
                counterReset, counterIncrement, counterSet -> none
                fontSynthesisWeight, fontSynthesisStyle, fontSynthesisSmallCaps, textDecorationSkipInk -> auto
                fontVariationSettings -> normal
                float, clear, marginTrim -> none
                perspective -> none
                perspectiveOrigin -> NNStyleValue.Lst(listOf(NNStyleValue.Percent(50.0), NNStyleValue.Percent(50.0)))
                transformStyle -> NNStyleValue.Keyword("flat")
                backfaceVisibility -> NNStyleValue.Keyword("visible")
                mixBlendMode, unicodeBidi -> NNStyleValue.Keyword("normal")
                backgroundBlendMode, maskMode, maskComposite -> NNStyleValue.Lst(emptyList())
                textFillColor -> NNStyleValue.Keyword("currentColor")
                // `auto` (CSS Scroll Snap 1's initial value): 0 in an overflow box, the top safe area on the page
                // (NNFormsBridge.pagePaddingTop)
                scrollPaddingTop, scrollPaddingRight, scrollPaddingBottom, scrollPaddingLeft -> auto
                scrollMarginTop, scrollMarginRight, scrollMarginBottom, scrollMarginLeft -> zero
                scrollBehavior -> auto
                scrollSnapStop -> normal
                overscrollBehaviorX, overscrollBehaviorY, overflowAnchor -> auto
                boxSizing -> NNStyleValue.Keyword("content-box")
                overflowX, overflowY, visibility, contentVisibility -> NNStyleValue.Keyword("visible")
                flexDirection -> NNStyleValue.Keyword("row")
                flexWrap -> NNStyleValue.Keyword("nowrap")
                gridAutoFlow -> NNStyleValue.Keyword("row")
                flexGrow, order -> zero
                flexShrink, opacity -> NNStyleValue.Num(1.0)
                alignItems, alignContent, justifyContent, justifyItems, rowGap, columnGap, lineHeight, letterSpacing, wordSpacing,
                fontStyle, whiteSpace -> normal
                maxWidth, maxHeight, borderTopStyle, borderRightStyle, borderBottomStyle, borderLeftStyle, outlineStyle, textTransform, textDecorationLine, numberOfLines,
                translate, rotate, scale, backgroundImage, maskImage, containIntrinsicHeight -> none
                marginTop, marginRight, marginBottom, marginLeft, paddingTop, paddingRight, paddingBottom, paddingLeft,
                borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius,
                transitionDuration, transitionDelay, outlineOffset -> zero
                borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth, outlineWidth -> NNStyleValue.Num(3.0) // 'medium'
                borderTopColor, borderRightColor, borderBottomColor, borderLeftColor, textDecorationColor, outlineColor ->
                    NNStyleValue.Keyword("currentColor")
                backgroundColor -> NNStyleValue.Color(NNColor.clear)
                boxShadow, textShadow, filter, backdropFilter, transform, gridTemplateColumns, gridTemplateRows,
                gridAutoColumns, gridAutoRows, colorFilter, gridTemplateAreas -> emptyLst
                backgroundSize, backgroundPosition, backgroundRepeat, backgroundClip, backgroundOrigin, maskSize, maskPosition, maskRepeat,
                maskOrigin, maskClip -> emptyLst
                transformOrigin -> NNStyleValue.Lst(listOf(NNStyleValue.Percent(50.0), NNStyleValue.Percent(50.0)))
                objectFit -> NNStyleValue.Keyword("fill")
                objectPosition -> NNStyleValue.Lst(listOf(NNStyleValue.Num(50.0), NNStyleValue.Num(0.0), NNStyleValue.Num(50.0), NNStyleValue.Num(0.0))) // centred: [x%, x px, y%, y px]
                pointerEvents -> auto
                color -> NNStyleValue.Color(NNColor.black)
                fontFamily -> NNStyleValue.Keyword("standard") // the default font (Chrome's standard font; Times New Roman)
                fontSize -> NNStyleValue.Num(16.0)
                fontWeight -> NNStyleValue.Num(400.0)
                textAlign -> NNStyleValue.Keyword("start")
                textDecorationStyle -> NNStyleValue.Keyword("solid")
                textOverflow -> NNStyleValue.Keyword("clip")
                transitionProperty -> NNStyleValue.Keyword("all")
                transitionTimingFunction -> NNStyleValue.Keyword("ease")
                transitionBehavior, textIndentLines, fontVariantEmoji -> NNStyleValue.Keyword("normal")
                textUnderlinePosition -> NNStyleValue.Keyword("auto")
                textAutospace -> NNStyleValue.Keyword("no-autospace")
                mathDepth -> NNStyleValue.Num(0.0)
                zoom -> NNStyleValue.Num(1.0)
                backgroundAttachment -> NNStyleValue.Lst(listOf(NNStyleValue.Keyword("scroll")))
                touchAction -> auto
                anchorName, anchorScope, positionArea, positionTryFallbacks -> NNStyleValue.Keyword("none")
                positionAnchor -> auto
                positionTryOrder -> NNStyleValue.Keyword("normal")
                positionVisibility -> NNStyleValue.Keyword("anchor-visible")
                animationName -> NNStyleValue.Lst(listOf(none))
                animationDuration, animationDelay -> NNStyleValue.Lst(listOf(zero))
                animationTimingFunction -> NNStyleValue.Lst(listOf(NNStyleValue.Keyword("ease")))
                animationIterationCount -> NNStyleValue.Lst(listOf(NNStyleValue.Num(1.0)))
                animationDirection -> NNStyleValue.Lst(listOf(normal))
                animationFillMode -> NNStyleValue.Lst(listOf(none))
                animationPlayState -> NNStyleValue.Lst(listOf(NNStyleValue.Keyword("running")))
                animationTimeline -> NNStyleValue.Lst(listOf(auto))
                animationRangeStart, animationRangeEnd -> NNStyleValue.Lst(listOf(normal))
                scrollTimelineName, viewTimelineName, timelineScope -> none
                scrollTimelineAxis, viewTimelineAxis -> NNStyleValue.Keyword("block")
                viewTimelineInset -> NNStyleValue.Lst(listOf(auto, auto))
                interpolateSize -> NNStyleValue.Keyword("numeric-only")
                cornerTopLeftShape, cornerTopRightShape, cornerBottomRightShape, cornerBottomLeftShape -> NNStyleValue.Num(1.0)
                borderImageSource, listStyleImage -> none
                tabSize -> NNStyleValue.Multiplier(8.0)
                textAlignLast, textJustify -> NNStyleValue.Keyword("auto")
                colorScheme -> NNStyleValue.Keyword("normal")
                scrollbarWidth, scrollbarColor, webkitScrollbar, webkitScrollbarDisplay -> NNStyleValue.Keyword("auto")
                webkitScrollbarThumb -> NNStyleValue.Keyword("none")
                boxDecorationBreak -> NNStyleValue.Keyword("slice")
                willChange -> NNStyleValue.Keyword("auto")
                fontSizeAdjust -> none
                fontStretch -> NNStyleValue.Num(100.0)
                lineBreak -> NNStyleValue.Keyword("auto")
                fontVariantAlternates -> normal
                containIntrinsicWidth -> none
                contentLanguage -> NNStyleValue.Keyword("")
                boxOrient -> NNStyleValue.Keyword("horizontal")
                viewTransitionName, viewTransitionClass -> NNStyleValue.Keyword("none")
                imageRendering -> auto
                borderImageSlice, borderImageWidth, borderImageOutset, borderImageRepeat -> NNStyleValue.Lst(emptyList())
            }
        }.toTypedArray()
    }
}

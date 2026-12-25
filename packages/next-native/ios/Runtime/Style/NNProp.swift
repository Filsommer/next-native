// The style properties the runtime understands (RN-style camelCase keys of the style table, styles.md §4),
// their CSS initial values and the shorthands the converter may emit.

import Foundation

public enum NNProp: Int, CaseIterable, Sendable {
    case display, position, top, right, bottom, left, zIndex, boxSizing, overflowX, overflowY
    case flexDirection, flexWrap, flexGrow, flexShrink, flexBasis
    case alignItems, alignSelf, alignContent, justifyContent, justifyItems, justifySelf, rowGap, columnGap
    case gridTemplateColumns, gridTemplateRows, gridAutoColumns, gridAutoRows, gridAutoFlow
    case gridColumnStart, gridColumnEnd, gridRowStart, gridRowEnd
    case width, height, minWidth, minHeight, maxWidth, maxHeight, aspectRatio
    case marginTop, marginRight, marginBottom, marginLeft
    case paddingTop, paddingRight, paddingBottom, paddingLeft
    case borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth
    case borderTopStyle, borderRightStyle, borderBottomStyle, borderLeftStyle
    case borderTopColor, borderRightColor, borderBottomColor, borderLeftColor
    case borderTopLeftRadius, borderTopRightRadius, borderBottomRightRadius, borderBottomLeftRadius
    case outlineWidth, outlineStyle, outlineColor, outlineOffset
    case backgroundColor, backgroundImage, opacity, boxShadow, filter, backdropFilter, objectFit, objectPosition, visibility, pointerEvents
    /// Per `background-image` layer (lists, repeated to the number of layers; empty = the initial value): the tile size
    /// (`auto`, `cover`, `contain`, `[w, h]`), its position (`[x%, xpx, y%, ypx]`), repeat (`[x, y]` keywords), and the
    /// painting and positioning boxes (`border-box`, `padding-box`, `content-box`; `text` clips to the glyphs).
    case backgroundSize, backgroundPosition, backgroundRepeat, backgroundClip, backgroundOrigin
    /// `mask-image` layers (alpha masks of the box) and their lists, as the background's (`mask-origin` and `mask-clip`
    /// default to the border box).
    case maskImage, maskSize, maskPosition, maskRepeat, maskOrigin, maskClip
    case transform, translate, rotate, scale, transformOrigin
    case color, fontFamily, fontSize, fontWeight, fontStyle, lineHeight, letterSpacing
    case textAlign, textTransform, textDecorationLine, textDecorationColor, textDecorationStyle, textDecorationThickness
    case textUnderlineOffset, textShadow, whiteSpace, textOverflow, numberOfLines
    case transitionProperty, transitionDuration, transitionDelay, transitionTimingFunction
    case animationName, animationDuration, animationTimingFunction, animationDelay, animationIterationCount
    case animationDirection, animationFillMode, animationPlayState
    /// Scroll-driven animations (DOM/NNAnimations' scroll timelines): per animation `auto` (time), `none`, a timeline
    /// name or `["scroll", scroller, axis]`, and the part of the scroll range it plays over (`normal`, px, %); a scroller
    /// names its timeline with `scrollTimelineName` / `scrollTimelineAxis` (one, not lists); `timelineScope` (`none`,
    /// `all` or a list of names) makes a descendant's named timeline visible to the whole subtree (§4.2); a view timeline's subject
    /// has `viewTimelineName` / `-Axis` / `-Inset` (`[start, end]`).
    case animationTimeline, animationRangeStart, animationRangeEnd, scrollTimelineName, scrollTimelineAxis, timelineScope
    case viewTimelineName, viewTimelineAxis, viewTimelineInset
    /// `interpolate-size` (inherited, CSS Values 5 §7): `allow-keywords` lets width and height animate to and from
    /// intrinsic keywords such as `auto` (DOM/NNLayoutAnimations).
    case interpolateSize
    /// `auto` opts a list's rows into virtualization; the height of `contain-intrinsic-size` is their size estimate.
    case contentVisibility, containIntrinsicHeight
    /// Form controls (`Forms/`): native drawing or none, checkbox/radio tint, text cursor color, textarea growth.
    case appearance, accentColor, caretColor, fieldSizing
    /// Tables (`DOM/Table/`): collapsed or separated borders, spacing between separated cells, column widths from the
    /// content or from the first row, vertical alignment inside cells, caption above or below; tabular figures.
    case borderCollapse, borderSpacingX, borderSpacingY, tableLayout, verticalAlign, captionSide, fontVariantNumeric
    /// Font features (DOM/NNFonts `features`): the other font-variant longhands, `font-feature-settings` (the
    /// converter's `"tag" value, …` text) and `font-kerning`, all inherited, turned into OpenType feature settings.
    case fontVariantLigatures, fontVariantCaps, fontVariantEastAsian, fontVariantPosition, fontFeatureSettings, fontKerning
    /// Emphasis marks (DOM/NNInlineContent, NNTextLayout): the mark drawn over each character (the converter maps the
    /// style to its character, or `none`), its color (currentColor: the text's) and side (`over`, `under`), inherited.
    case textEmphasisStyle, textEmphasisColor, textEmphasisPosition
    /// CSS scroll snap in overflow boxes (NNBoxView `NNScrollSnap`): the container's axis and strictness (composed:
    /// Tailwind's `snap-mandatory` sets a var `snap-x` reads), its snapport padding, and each child's alignment.
    case scrollSnapType, scrollSnapAlign, scrollPaddingTop, scrollPaddingRight, scrollPaddingBottom, scrollPaddingLeft
    /// List items (`display: list-item`, DOM/NNListMarker): the marker's counter style or string and its position;
    /// `content` is read from `::marker` rules only (the marker's text).
    case listStyleType, listStylePosition, content
    /// Inline text layout (DOM/NNInlineContent, NNTextLayout): first-line indent, line breaking inside words, hyphenation,
    /// wrapping (`text-wrap`: nowrap, balance, pretty), the marks of `<q>` and the extra space of each word separator.
    case textIndent, wordBreak, overflowWrap, hyphens, textWrapMode, textWrapStyle, quotes, wordSpacing
    /// Container queries: the element answers its descendants' `@container` conditions and cq* units (NNContainers).
    case containerType, containerName
    /// `isolation: isolate` makes a stacking context (NNBoxView.isStackingContext).
    case isolation
    /// `contain` (CSS Containment 2): `none` or the containment types the converter lists (NNContainment).
    case contain
    /// `direction` (inherited): the inline base direction, `ltr` or `rtl` (CSS Writing Modes 4 §2.1): flex rows and block
    /// alignment run from the right (NNYoga), `start`/`end` text alignment and bidi reordering follow it (NNInlineContent).
    /// The `dir` attribute sets it as a presentational hint (NNDocument).
    case direction
    /// `overflow-clip-margin` (CSS Overflow 4 §3.3): `<box> <px>px`, how far past its box an `overflow: clip` (or
    /// paint-contained) box draws its content (NNBoxView.clipRect).
    case overflowClipMargin
    /// CSS counters (DOM/NNCounters): `name [integer]` pairs as written, or `none`.
    case counterReset, counterIncrement, counterSet
    /// Text and fonts (wpt-text-2): which faces may be synthesized (`auto`/`none`: a bold, an oblique, small capitals;
    /// DOM/NNFonts), the font's variation axes (`"wght" 650, …`, after the ones font-weight sets), whether underlines skip
    /// the glyphs' ink (NNTextLayout), all inherited.
    case fontSynthesisWeight, fontSynthesisStyle, fontSynthesisSmallCaps, fontVariationSettings, textDecorationSkipInk
    /// `corner-shape` (CSS Borders 4 §5.3): each corner's superellipse parameter (round 1, squircle 2, bevel 0, scoop -1,
    /// square and notch ±1e9), drawn by DOM/NNCornerShape.
    case cornerTopLeftShape, cornerTopRightShape, cornerBottomRightShape, cornerBottomLeftShape
    /// `border-image` (CSS Backgrounds 3 §6, DOM/NNBorderImage): the source (an image list like `background-image`'s, one
    /// item), the slice (1–4 numbers or percentages, `fill`), the widths (1–4: `"<n>x"` factors of the border width,
    /// px, percentages, `auto`), the outsets (1–4: factors or px) and the repeat (horizontal, vertical); empty lists are
    /// the initial values (100%, 1x, 0, stretch).
    case borderImageSource, borderImageSlice, borderImageWidth, borderImageOutset, borderImageRepeat
    /// Floats (CSS 2.1 §9.5, DOM/NNFloats): `float` (`none`, `left`, `right`, `inline-start`, `inline-end`) and `clear`
    /// (also `both`), not inherited. A float is blockified; an absolutely positioned box's float computes to `none`.
    case float, clear
    /// `margin-trim` (CSS Box 4 §3, not inherited): `none` or the trimmed sides as written (`block`, `block-start`…);
    /// a block container's first and last children's block margins (NNIntrinsic.collapseMargins).
    case marginTrim
    /// `order` (an <integer>): flex and grid items are laid out and painted in order-modified document order (Flexbox
    /// §5.4, Grid §8.6; NNDocument.syncItems); focus and accessibility keep document order.
    case order
    /// `list-style-image` (CSS Lists 3 §3.3, inherited): an image list like `background-image`'s (one item) or `none`;
    /// a list item's marker shows it instead of its counter style (DOM/NNListMarker).
    case listStyleImage
    /// 3D transforms (CSS Transforms 2, DOM/NNTransform): `perspective` (px, or `none`), `perspective-origin` ([x, y]
    /// lengths or percentages of the box), `transform-style` (`flat`, `preserve-3d`), `backface-visibility` (`visible`,
    /// `hidden`). Not inherited.
    case perspective, perspectiveOrigin, transformStyle, backfaceVisibility
    /// Compositing and Blending 1: `mix-blend-mode` (the box blended with what is behind it) and `background-blend-mode`
    /// (one per background layer, a list as `background-size`'s). Not inherited.
    case mixBlendMode, backgroundBlendMode
    /// CSS Masking 1 §6: `mask-mode` (`alpha`, `luminance`, `match-source` per mask layer) and `mask-composite` (`add`,
    /// `subtract`, `intersect`, `exclude`: each layer with the layers below it), lists as the mask's.
    case maskMode, maskComposite
    /// `-webkit-text-fill-color` (Compatibility §5.1, inherited): the glyphs' fill; `currentColor` (the initial) is `color`.
    case textFillColor
    /// `tab-size` (CSS Text 3 §4.2, inherited): a multiplier (that many spaces) or a length (px); NNInlineContent's tabs.
    case tabSize
    /// `grid-template-areas` (Grid §7.3, not inherited): its rows as strings (`"head head"`, `.` an empty cell), [] for
    /// `none`; NNGridNames gives the areas' lines and tracks to both grid engines.
    case gridTemplateAreas
    /// `unicode-bidi` (CSS Writing Modes 4 §2.2, not inherited): `normal`, `embed`, `isolate`, `bidi-override`,
    /// `isolate-override`, `plaintext`; an inline element's text is wrapped in the matching bidi controls
    /// (NNInlineContent), a block's `plaintext` takes each paragraph's direction from its text. The UA sheet sets it for
    /// `dir`, `<bdi>` and `<bdo>` as HTML's rendering section does.
    case unicodeBidi
    /// Not a CSS property: the color matrix of the `filter`s of the element and its ancestors (computed by the
    /// resolver, applied to every color the element paints; NNColorMatrix).
    case colorFilter
    /// `scroll-margin-*` (CSS Scroll Snap 1 §4.1, not inherited): the outsets of a box's scroll target area, which
    /// scrollIntoView and a fragment's scroll align (`scroll-mt-20` below a sticky header). px.
    case scrollMarginTop, scrollMarginRight, scrollMarginBottom, scrollMarginLeft
    /// `scroll-behavior` (CSSOM View §13.1: `auto`, `smooth`; not inherited): a scroll container's (the root's for the
    /// page) fragment scrolls and `behavior: "auto"` scrollIntoView calls animate when `smooth`.
    case scrollBehavior
    /// `scroll-snap-stop` (CSS Scroll Snap 1 §6.2.1: `normal`, `always`; not inherited): a fling does not pass the
    /// snap area's position (NNScrollMath.choose).
    case scrollSnapStop
    /// `overscroll-behavior-x` / `-y` (CSS Overscroll Behavior 1: `auto`, `contain`, `none`; not inherited): at a scroll
    /// container's edge a new drag it cannot take goes on to the scroller around it (`auto`) or stops there; `none` also
    /// drops its bounce (DOM/NNOverflowScrollView; the root's: the page, NNScreenController).
    case overscrollBehaviorX, overscrollBehaviorY
    /// `overflow-anchor` (CSS Scroll Anchoring 1 §2.3: `auto`, `none`; not inherited): `none` keeps the box and what it
    /// holds out of the page's anchor selection; on the root or the body, the page does not anchor (NNDocument+Anchoring).
    case overflowAnchor
    /// `text-align-last` (CSS Text 3 §6.3: `auto` or a text-align value) and `text-justify` (§6.4: `auto`, `none`,
    /// `inter-word`, `inter-character`), inherited: NNInlineContent / NNTextLayout.Lines.
    case textAlignLast, textJustify
    /// `color-scheme` (CSS Color Adjust 1 §2.1: `normal`, `light`, `dark` or `light dark`), inherited: light-dark() and
    /// the system colors resolve against the element's used scheme (NNStyleResolver.usesDark); `scrollbar-width` (CSS
    /// Scrollbars 1 §3: auto, thin, none), not inherited: `none` hides a scroll container's indicators.
    case colorScheme, scrollbarWidth
    /// `scrollbar-color` (inherited; `auto` or `custom`: its colours are not drawn) and the `::-webkit-scrollbar` /
    /// `-thumb` rules as the converter files them on the element (flatten.ts webkitScrollbar: `webkitScrollbar` `custom`,
    /// its `display`, the thumb painted or `none`), not inherited: NNComputedStyle.hidesScrollbars.
    case scrollbarColor, webkitScrollbar, webkitScrollbarDisplay, webkitScrollbarThumb
    /// `box-decoration-break` (CSS Fragmentation 3 §5.4: `slice` or `clone`), not inherited: how an inline box's
    /// background, border, radii and shadows are drawn on its line fragments (NNTextLayout.Chip.clone).
    case boxDecorationBreak
    /// `will-change` (Will Change 1 §2, not inherited): `auto` or the properties named, space-separated; one that would
    /// make a Backdrop Root makes the box one (NNBackdropView.isBackdropRoot). Its stacking context is the converter's
    /// `isolation: isolate`.
    case willChange
    /// `font-size-adjust` (CSS Fonts 5 §2.6: `none` or `<metric> <number>|from-font`, the converter's `ex-height 0.5`),
    /// `font-stretch` (CSS Fonts 4 §2.3: a percentage, 100 normal) and `line-break` (CSS Text 3 §5.3: auto, loose,
    /// normal, strict, anywhere), all inherited: NNFonts.adjustedSize, face matching by width (NNFontRegistry) and the
    /// `wdth` axis, NNTextLayout's breaking.
    case fontSizeAdjust, fontStretch, lineBreak
    /// `font-variant-alternates` (CSS Fonts 4 §6.8, inherited) as the converter resolves it against @font-feature-values:
    /// `normal`, or the features of every family then `;<family>=<features>` per family (NNFontFeatures.of).
    case fontVariantAlternates
    /// `contain-intrinsic-width` (CSS Sizing 4 §5.1, not inherited): the content width of a box with size or inline-size
    /// containment (`none`: 0); its height is `containIntrinsicHeight`'s.
    case containIntrinsicWidth
    /// The content language (HTML §3.2.6.2: the nearest `lang` attribute, inherited; `""` unknown), set by the resolver
    /// from the element's attribute, not by CSS: the generic families and the initial one resolve per script under it
    /// (NNFonts.font(for:), as Chrome's per-script font settings).
    case contentLanguage
    /// `-webkit-box-orient` (Compatibility, not inherited): `horizontal` (the initial) or `vertical`; with `display:
    /// -webkit-box` the resolver keeps `-webkit-line-clamp` only for `vertical` (CSS Overflow 4 §4.2, NNStyleResolver).
    case boxOrient
    /// `view-transition-name` / `view-transition-class` (CSS View Transitions 1 §5, 2 §3.2, not inherited): the name an
    /// element is captured with in a view transition (`none`, `auto`, `match-element` or an ident) and its classes
    /// (`none` or idents joined by spaces): Render/NNViewTransition.
    case viewTransitionName, viewTransitionClass
    /// `image-rendering` (CSS Images 3 §5.4, inherited): `auto`, `smooth`, `high-quality`, `pixelated`, `crisp-edges`;
    /// the last two scale the element's pictures (`<img>`, backgrounds, border images) without smoothing, as Chrome
    /// does for both (nearest neighbour up and down).
    case imageRendering
    /// `transition-behavior` (CSS Transitions 2 §2.5): `normal` or `allow-discrete`, one keyword or a list matched to
    /// transition-property by index. `allow-discrete` lets `display` (and `overlay` on top-layer elements) transition.
    case transitionBehavior
    /// `text-indent`'s `hanging` (CSS Text 3 §8.1, inherited with text-indent; the converter sets both): `normal` indents
    /// the block's first line, `hanging` every line but that one (NNInlineContent).
    case textIndentLines
    /// Newer text properties (the converter's props.ts textKeyword; inherited): `text-underline-position`
    /// (`auto`, `from-font`, `under`: NNTextDecoration.position), `text-autospace` (`normal`, `no-autospace`:
    /// NNInlineContent.autospace), `font-variant-emoji` (`normal`, `text`, `emoji`, `unicode`: NNInlineContent's
    /// presentation selectors), `math-depth` (a number, `auto-add`, `add(n)`; computed to a number by the resolver, which
    /// `font-size: math` scales by).
    case textUnderlinePosition, textAutospace, fontVariantEmoji, mathDepth
    /// `background-attachment` (CSS Backgrounds 3 §3.5, not inherited): per background layer `scroll` or `fixed` (the
    /// layer positioned and sized against the viewport, kept still while the page scrolls: NNBackgroundImages); the
    /// converter writes `local` as `scroll`.
    case backgroundAttachment
    /// `touch-action` (Pointer Events 3 §11, not inherited): `auto`, `none`, `manipulation` or the pans (`pan-x`,
    /// `pan-left`…, with `pinch-zoom`) as the converter normalizes them: the pans a touch on the box may start, which
    /// decide whether a drag scrolls or stays the page's pointer events (NNTouchAction).
    case touchAction
    /// CSS Anchor Positioning 1 (none inherited; DOM/NNAnchors): `anchor-name` (`none`, names comma-separated, or
    /// `attr(x)`: typed attr(), the element's attribute), `position-anchor` (`auto`, `normal`, `none` or a name),
    /// `anchor-scope` (`none`, `all` or names), `position-area` (`none` or one / two area keywords),
    /// `position-try-fallbacks` (`none` or options comma-separated), `position-try-order`, `position-visibility`.
    case anchorName, positionAnchor, anchorScope, positionArea, positionTryFallbacks, positionTryOrder, positionVisibility
    /// `zoom` (CSS Viewport 1 §5, not inherited): a factor ≥ 0 (the converter's number; `normal` 1). The resolver multiplies
    /// it down the tree (`NNComputedStyle.zoomFactor`) and scales the element's lengths by the product (as Chrome 157).
    case zoom
    /// SVG painting (DOM/NNSVG), last (`svgStart`): the `fill`/`stroke` paints (a color, `none`, `currentColor`,
    /// `url(#id) [fallback]`), their opacities and the stroke's geometry, gradient stops, clipping, masking, markers and
    /// text alignment. Presentation attributes are the lowest author declarations (NNInlineStyle.presentation); inherited
    /// as in SVG (the table's `inherited` list) except stop-*, clip-path, mask and vector-effect. A computed style keeps
    /// them apart (NNComputedStyle.svg), allocated only when one differs from its initial value.
    case fill, stroke, fillOpacity, fillRule, strokeOpacity, strokeWidth, strokeLinecap, strokeLinejoin, strokeMiterlimit
    case strokeDasharray, strokeDashoffset, stopColor, stopOpacity, clipPath, clipRule, mask, markerStart, markerMid, markerEnd
    case textAnchor, dominantBaseline, vectorEffect, paintOrder
    /// SVG 2 geometry properties of circle, ellipse and rect (presentation attributes on those elements only): lengths or
    /// percentages of the viewport, `auto` for rx/ry. Not inherited. `x`, `y`: a rect's and an image's position.
    case cx, cy, r, rx, ry, x, y
    /// `mask-type` (CSS Masking 1 §7.1, on <mask> elements): luminance or alpha. Not inherited.
    case maskType
    /// `transform-box` (CSS Transforms 1 §6.1): SVG content's reference box (view-box, fill-box, stroke-box). Not inherited.
    case transformBox
    /// Filter Effects 1 §15.5 and §17: feFlood's and feDropShadow's `flood-color` and `flood-opacity` (not inherited), and
    /// `color-interpolation-filters` (inherited; `auto` is sRGB, as in Chrome).
    case floodColor, floodOpacity, colorInterpolationFilters
    /// Filter Effects 1 §15.14 / §15.21: the lighting filters' `lighting-color` (not inherited; initial white).
    case lightingColor
    /// The legacy `clip` (CSS Masking 1 §8, not inherited): `auto` or `rect(t r b l)` (the converter's and NNInlineStyle's
    /// NNInlineStyle.legacyClip), on absolutely positioned boxes only (NNClipShape.legacyClip). Kept with the SVG properties.
    case clip

    public static let count = allCases.count
    /// The first SVG property: the properties before it are every element's (NNComputedStyle.values).
    @inline(__always) static var svgStart: Int { fill.rawValue }
    /// The properties every computed style holds, and the SVG ones.
    static let coreCases = Array(allCases[..<svgStart])
    static let svgCases = Array(allCases[svgStart...])
    public var name: String { Self.names[rawValue] }
    /// The case names, reflected once (String(describing:) reflects on every call: ~700 at each table decode).
    private static let names = allCases.map { String(describing: $0) }

    /// Table key → property, plus the shorthand keys expanded in place (same cascade position).
    static let byName: [String: [NNProp]] = {
        var m = [String: [NNProp]]()
        for p in allCases where p != .colorFilter { m[p.name] = [p] }
        m["margin"] = [.marginTop, .marginRight, .marginBottom, .marginLeft]
        m["padding"] = [.paddingTop, .paddingRight, .paddingBottom, .paddingLeft]
        m["borderWidth"] = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth]
        m["borderColor"] = [.borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor]
        m["borderRadius"] = [.borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius]
        m["gap"] = [.rowGap, .columnGap]
        m["overflow"] = [.overflowX, .overflowY]
        m["overscrollBehavior"] = [.overscrollBehaviorX, .overscrollBehaviorY]
        m["scrollPadding"] = [.scrollPaddingTop, .scrollPaddingRight, .scrollPaddingBottom, .scrollPaddingLeft]
        m["scrollMargin"] = [.scrollMarginTop, .scrollMarginRight, .scrollMarginBottom, .scrollMarginLeft]
        // keys of runtime templates (`{"$css": …}`, NNStyleResolver): the converter types these itself otherwise
        m["inset"] = [.top, .right, .bottom, .left]
        m["animation"] = [.animationName, .animationDuration, .animationTimingFunction, .animationDelay, .animationIterationCount,
                          .animationDirection, .animationFillMode, .animationPlayState]
        for key in ["padding", "margin", "inset"] { // logical → physical (left-to-right)
            let p = { (side: String) in NNProp.byName0[key == "inset" ? side.lowercased() : key + side]! }
            m[key + "Inline"] = [p("Left"), p("Right")]
            m[key + "Block"] = [p("Top"), p("Bottom")]
            m[key + "InlineStart"] = [p("Left")]
            m[key + "InlineEnd"] = [p("Right")]
            m[key + "BlockStart"] = [p("Top")]
            m[key + "BlockEnd"] = [p("Bottom")]
        }
        m["inlineSize"] = [.width]
        m["blockSize"] = [.height]
        for a in ["min", "max"] { m["\(a)InlineSize"] = [byName0["\(a)Width"]!]; m["\(a)BlockSize"] = [byName0["\(a)Height"]!] }
        // logical border longhands (left-to-right)
        m["borderStyle"] = [.borderTopStyle, .borderRightStyle, .borderBottomStyle, .borderLeftStyle]
        let edges: [String: [String]] = ["Block": ["Top", "Bottom"], "Inline": ["Left", "Right"], "BlockStart": ["Top"],
                                         "BlockEnd": ["Bottom"], "InlineStart": ["Left"], "InlineEnd": ["Right"]]
        for (logical, sides) in edges {
            for part in ["Width", "Style", "Color"] { m["border\(logical)\(part)"] = sides.map { byName0["border\($0)\(part)"]! } }
        }
        m["lineClamp"] = [.numberOfLines]
        m["WebkitLineClamp"] = [.numberOfLines] // React's key for -webkit-line-clamp
        m["WebkitBoxOrient"] = [.boxOrient] // React's key for -webkit-box-orient
        m["cssFloat"] = [.float] // React's (and the CSSOM's) other key for float
        m["marker"] = [.markerStart, .markerMid, .markerEnd]
        m["borderStartStartRadius"] = [.borderTopLeftRadius]
        m["borderStartEndRadius"] = [.borderTopRightRadius]
        m["borderEndStartRadius"] = [.borderBottomLeftRadius]
        m["borderEndEndRadius"] = [.borderBottomRightRadius]
        m["cornerShape"] = cornerShapes
        m["cornerStartStartShape"] = [.cornerTopLeftShape]
        m["cornerStartEndShape"] = [.cornerTopRightShape]
        m["cornerEndStartShape"] = [.cornerBottomLeftShape]
        m["cornerEndEndShape"] = [.cornerBottomRightShape]
        // shorthands the converter leaves to the runtime when they read vars (`background: var(--button-bg)`,
        // `border: 1px solid var(--x)`): expanded after substitution (NNCSSText.shorthand)
        for (key, props) in NNCSSText.shorthandTargets { m[key] = props }
        return m
    }()

    /// The logical keys (`marginInlineStart`, `paddingInline`, `borderInlineEndWidth`, `borderStartEndRadius`,
    /// `cornerEndStartShape`…): byName maps them left-to-right, and their declarations flip (NNDecl.flips) in an rtl box.
    static let flipKeys: Set<String> = Set(byName.keys.filter {
        ($0.contains("Inline") && !$0.hasSuffix("Size")) || $0.contains("StartStart") || $0.contains("StartEnd") || $0.contains("EndStart") || $0.contains("EndEnd")
    })

    /// The property on the other inline side (left ↔ right; a corner's ↔ the corner across the inline axis): where a
    /// logical declaration lands in an rtl box.
    var mirrored: NNProp {
        switch self {
        case .left: return .right
        case .right: return .left
        case .marginLeft: return .marginRight
        case .marginRight: return .marginLeft
        case .paddingLeft: return .paddingRight
        case .paddingRight: return .paddingLeft
        case .borderLeftWidth: return .borderRightWidth
        case .borderRightWidth: return .borderLeftWidth
        case .borderLeftStyle: return .borderRightStyle
        case .borderRightStyle: return .borderLeftStyle
        case .borderLeftColor: return .borderRightColor
        case .borderRightColor: return .borderLeftColor
        case .borderTopLeftRadius: return .borderTopRightRadius
        case .borderTopRightRadius: return .borderTopLeftRadius
        case .borderBottomLeftRadius: return .borderBottomRightRadius
        case .borderBottomRightRadius: return .borderBottomLeftRadius
        case .cornerTopLeftShape: return .cornerTopRightShape
        case .cornerTopRightShape: return .cornerTopLeftShape
        case .cornerBottomLeftShape: return .cornerBottomRightShape
        case .cornerBottomRightShape: return .cornerBottomLeftShape
        default: return self
        }
    }

    /// The four sides' `border-*-style` (top, right, bottom, left).
    static let borderStyles: [NNProp] = [.borderTopStyle, .borderRightStyle, .borderBottomStyle, .borderLeftStyle]
    /// The four corners' `corner-*-shape` (top-left, top-right, bottom-right, bottom-left).
    static let cornerShapes: [NNProp] = [.cornerTopLeftShape, .cornerTopRightShape, .cornerBottomRightShape, .cornerBottomLeftShape]

    /// Every property by its own name (no shorthands).
    private static let byName0: [String: NNProp] = Dictionary(uniqueKeysWithValues: allCases.map { ($0.name, $0) })

    /// Box shorthands whose template text holds one value per side (`margin: var(--a) auto`): how many values the
    /// shorthand has at most (4: top right bottom left; 2: start end), for NNStyleTable to split it.
    static let boxShorthands: [String: Int] = ["margin": 4, "padding": 4, "inset": 4, "borderWidth": 4, "borderStyle": 4, "borderRadius": 4,
                                               "scrollPadding": 4, "scrollMargin": 4, "gap": 2, "paddingInline": 2, "paddingBlock": 2,
                                               "marginInline": 2, "marginBlock": 2, "insetInline": 2, "insetBlock": 2]

    /// Box lengths Yoga lays out, which may hold a sum of % and px (`calc(100% - 2rem)` as `.list([.percent, .number])`,
    /// NNStyleValue.parse / NNCSSText.plain) or min()/max()/clamp() of a percentage (NNEnvLength.evaluate), resolved
    /// against the containing block by NNYoga (flex-basis: the flex container's inner main size).
    static let boxLengths: [NNProp] = [.width, .height, .minWidth, .minHeight, .maxWidth, .maxHeight, .top, .right, .bottom, .left,
                                       .marginTop, .marginRight, .marginBottom, .marginLeft, .paddingTop, .paddingRight, .paddingBottom, .paddingLeft,
                                       .flexBasis]

    /// The corner radii: a percentage (or a %/px sum, min()/max() of one) of the border box's width or height, which
    /// NNCorners resolves (an elliptical corner is `{x, y}`).
    static let radii: [NNProp] = [.borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius]

    /// The lengths that keep their percentages through the cascade: box lengths and radii.
    static let percentLengths: Set<NNProp> = Set(boxLengths + radii)

    /// The lengths `zoom` scales (CSS Viewport 1 §5: every absolute length of the element; font-size and line-height
    /// apart, NNStyleResolver), and the composed values whose lengths it scales (`zoomedComposed`). Not yet: transforms,
    /// filters, a px + em calc(), an unsized image's natural size, layer positions (docs/COMPAT.md zoom).
    static let zoomedLengths: Set<NNProp> = Set(boxLengths + radii + [.rowGap, .columnGap, .borderTopWidth, .borderRightWidth,
        .borderBottomWidth, .borderLeftWidth, .outlineWidth, .outlineOffset, .letterSpacing, .wordSpacing, .textIndent,
        .textDecorationThickness, .textUnderlineOffset, .borderSpacingX, .borderSpacingY, .scrollPaddingTop, .scrollPaddingRight,
        .scrollPaddingBottom, .scrollPaddingLeft, .scrollMarginTop, .scrollMarginRight, .scrollMarginBottom, .scrollMarginLeft,
        .containIntrinsicHeight, .containIntrinsicWidth, .perspective])
    static let zoomedComposed: [NNProp] = [.boxShadow, .textShadow, .gridTemplateColumns, .gridTemplateRows, .gridAutoColumns, .gridAutoRows]

    var isColor: Bool {
        switch self {
        case .color, .backgroundColor, .borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor,
             .textDecorationColor, .outlineColor, .accentColor, .caretColor, .fill, .stroke, .stopColor, .floodColor, .textEmphasisColor, .textFillColor, .lightingColor:
            return true
        default: return false
        }
    }

    /// Values the converter emits as template text ({"$css": …}) to be finished after the cascade (NNCSSText).
    /// Background and mask layer sizes and positions: their templates resolve with the composed properties when they
    /// use font-relative units (NNStyleResolver).
    static let layerLengths: Set<NNProp> = [.backgroundSize, .backgroundPosition, .maskSize, .maskPosition]

    var isComposed: Bool {
        switch self {
        case .boxShadow, .textShadow, .filter, .backdropFilter, .transform, .translate, .rotate, .scale, .backgroundImage, .maskImage,
             .scrollSnapType, .borderImageSource, .listStyleImage, .scrollbarColor: return true
        default: return false
        }
    }

    /// CSS initial values (port of `INITIAL` in resolve.mjs, plus the properties it does not compare).
    static let initial: [NNStyleValue] = allCases.map { p -> NNStyleValue in
        switch p {
        case .display: return .keyword("inline")
        case .position: return .keyword("static")
        case .top, .right, .bottom, .left, .zIndex, .width, .height, .minWidth, .minHeight, .flexBasis, .alignSelf, .aspectRatio,
             .justifySelf, .gridColumnStart, .gridColumnEnd, .gridRowStart, .gridRowEnd, .textDecorationThickness,
             .textUnderlineOffset, .appearance, .accentColor, .caretColor:
            return .keyword("auto")
        case .fieldSizing: return .keyword("fixed")
        case .borderCollapse: return .keyword("separate")
        case .borderSpacingX, .borderSpacingY: return .number(0)
        case .tableLayout: return .keyword("auto")
        case .verticalAlign: return .keyword("baseline")
        case .captionSide: return .keyword("top")
        case .fontVariantNumeric, .fontVariantLigatures, .fontVariantCaps, .fontVariantEastAsian, .fontVariantPosition,
             .fontFeatureSettings: return .keyword("normal")
        case .fontKerning: return .keyword("auto")
        case .textEmphasisStyle: return .keyword("none")
        case .textEmphasisColor: return .keyword("currentColor")
        case .textEmphasisPosition: return .keyword("over")
        case .scrollSnapType, .scrollSnapAlign: return .keyword("none")
        case .fill, .stopColor, .floodColor: return .color(.black)
        case .lightingColor: return .color(.white)
        case .clip: return .keyword("auto")
        case .stroke, .strokeDasharray, .clipPath, .mask, .markerStart, .markerMid, .markerEnd, .vectorEffect: return .keyword("none")
        case .fillOpacity, .strokeOpacity, .stopOpacity, .floodOpacity, .strokeWidth: return .number(1)
        case .fillRule, .clipRule: return .keyword("nonzero")
        case .strokeLinecap: return .keyword("butt")
        case .strokeLinejoin: return .keyword("miter")
        case .strokeMiterlimit: return .number(4)
        case .strokeDashoffset: return .number(0)
        case .textAnchor: return .keyword("start")
        case .dominantBaseline: return .keyword("auto")
        case .paintOrder: return .keyword("normal")
        case .cx, .cy, .r, .x, .y: return .number(0)
        case .rx, .ry: return .keyword("auto")
        case .maskType: return .keyword("luminance")
        case .transformBox: return .keyword("view-box")
        case .colorInterpolationFilters: return .keyword("linearRGB")
        case .listStyleType: return .keyword("disc")
        case .listStylePosition: return .keyword("outside")
        case .content: return .keyword("normal")
        case .textIndent: return .number(0)
        case .wordBreak, .overflowWrap, .containerType: return .keyword("normal")
        case .hyphens: return .keyword("manual")
        case .textWrapMode: return .keyword("wrap")
        case .textWrapStyle, .quotes: return .keyword("auto")
        case .containerName: return .keyword("none")
        case .isolation: return .keyword("auto")
        case .contain: return .keyword("none")
        case .direction: return .keyword("ltr")
        case .overflowClipMargin: return .keyword("padding-box 0px")
        case .counterReset, .counterIncrement, .counterSet: return .keyword("none")
        case .fontSynthesisWeight, .fontSynthesisStyle, .fontSynthesisSmallCaps, .textDecorationSkipInk: return .keyword("auto")
        case .fontVariationSettings: return .keyword("normal")
        case .float, .clear, .marginTrim: return .keyword("none")
        case .perspective: return .keyword("none")
        case .perspectiveOrigin: return .list([.percent(50), .percent(50)])
        case .transformStyle: return .keyword("flat")
        case .backfaceVisibility: return .keyword("visible")
        case .mixBlendMode, .unicodeBidi: return .keyword("normal")
        case .backgroundBlendMode, .maskMode, .maskComposite: return .list([])
        case .textFillColor: return .keyword("currentColor")
        // `auto` (CSS Scroll Snap 1's initial value): 0 in an overflow box, the top safe area on the page
        // (NNFormsBridge.pagePaddingTop)
        case .scrollPaddingTop, .scrollPaddingRight, .scrollPaddingBottom, .scrollPaddingLeft: return .keyword("auto")
        case .scrollMarginTop, .scrollMarginRight, .scrollMarginBottom, .scrollMarginLeft: return .number(0)
        case .scrollBehavior: return .keyword("auto")
        case .scrollSnapStop: return .keyword("normal")
        case .overscrollBehaviorX, .overscrollBehaviorY, .overflowAnchor: return .keyword("auto")
        case .boxSizing: return .keyword("content-box")
        case .overflowX, .overflowY, .visibility, .contentVisibility: return .keyword("visible")
        case .flexDirection: return .keyword("row")
        case .flexWrap: return .keyword("nowrap")
        case .gridAutoFlow: return .keyword("row")
        case .flexGrow, .order: return .number(0)
        case .flexShrink, .opacity: return .number(1)
        case .alignItems, .alignContent, .justifyContent, .justifyItems, .rowGap, .columnGap, .lineHeight, .letterSpacing,
             .wordSpacing, .fontStyle, .whiteSpace:
            return .keyword("normal")
        case .maxWidth, .maxHeight, .borderTopStyle, .borderRightStyle, .borderBottomStyle, .borderLeftStyle, .outlineStyle, .textTransform, .textDecorationLine, .numberOfLines,
             .translate, .rotate, .scale, .backgroundImage, .maskImage, .containIntrinsicHeight:
            return .keyword("none")
        case .backgroundSize, .backgroundPosition, .backgroundRepeat, .backgroundClip, .backgroundOrigin, .maskSize, .maskPosition, .maskRepeat,
             .maskOrigin, .maskClip: return .list([])
        case .marginTop, .marginRight, .marginBottom, .marginLeft, .paddingTop, .paddingRight, .paddingBottom, .paddingLeft,
             .borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius,
             .transitionDuration, .transitionDelay, .outlineOffset:
            return .number(0)
        case .borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth, .outlineWidth: return .number(3) // 'medium'
        case .borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor, .textDecorationColor, .outlineColor:
            return .keyword("currentColor")
        case .backgroundColor: return .color(.clear)
        case .boxShadow, .textShadow, .filter, .backdropFilter, .transform, .gridTemplateColumns, .gridTemplateRows,
             .gridAutoColumns, .gridAutoRows, .colorFilter, .gridTemplateAreas:
            return .list([])
        case .transformOrigin: return .list([.percent(50), .percent(50)])
        case .objectFit: return .keyword("fill")
        case .objectPosition: return .list([.number(50), .number(0), .number(50), .number(0)]) // centred: [x%, x px, y%, y px]
        case .pointerEvents: return .keyword("auto")
        case .color: return .color(.black)
        case .fontFamily: return .keyword("standard") // the default font (Chrome's per-script standard font; Times New Roman)
        case .fontSize: return .number(16)
        case .fontWeight: return .number(400)
        case .textAlign: return .keyword("start")
        case .textDecorationStyle: return .keyword("solid")
        case .textOverflow: return .keyword("clip")
        case .transitionProperty: return .keyword("all")
        case .transitionTimingFunction: return .keyword("ease")
        case .transitionBehavior, .textIndentLines, .fontVariantEmoji: return .keyword("normal")
        case .textUnderlinePosition: return .keyword("auto")
        case .textAutospace: return .keyword("no-autospace")
        case .mathDepth: return .number(0)
        case .zoom: return .number(1)
        case .backgroundAttachment: return .list([.keyword("scroll")])
        case .touchAction: return .keyword("auto")
        case .anchorName, .anchorScope, .positionArea, .positionTryFallbacks: return .keyword("none")
        case .positionAnchor: return .keyword("auto")
        case .positionTryOrder: return .keyword("normal")
        case .positionVisibility: return .keyword("anchor-visible")
        case .animationName: return .list([.keyword("none")])
        case .animationDuration, .animationDelay: return .list([.number(0)])
        case .animationTimingFunction: return .list([.keyword("ease")])
        case .animationIterationCount: return .list([.number(1)])
        case .animationDirection: return .list([.keyword("normal")])
        case .animationFillMode: return .list([.keyword("none")])
        case .animationPlayState: return .list([.keyword("running")])
        case .animationTimeline: return .list([.keyword("auto")])
        case .animationRangeStart, .animationRangeEnd: return .list([.keyword("normal")])
        case .scrollTimelineName, .viewTimelineName, .timelineScope: return .keyword("none")
        case .scrollTimelineAxis, .viewTimelineAxis: return .keyword("block")
        case .viewTimelineInset: return .list([.keyword("auto"), .keyword("auto")])
        case .interpolateSize: return .keyword("numeric-only")
        case .cornerTopLeftShape, .cornerTopRightShape, .cornerBottomRightShape, .cornerBottomLeftShape: return .number(1)
        case .borderImageSource, .listStyleImage: return .keyword("none")
        case .tabSize: return .multiplier(8)
        case .textAlignLast, .textJustify: return .keyword("auto")
        case .colorScheme: return .keyword("normal")
        case .scrollbarWidth, .scrollbarColor, .webkitScrollbar, .webkitScrollbarDisplay: return .keyword("auto")
        case .webkitScrollbarThumb: return .keyword("none")
        case .boxDecorationBreak: return .keyword("slice")
        case .willChange: return .keyword("auto")
        case .fontSizeAdjust: return .keyword("none")
        case .fontStretch: return .number(100)
        case .lineBreak: return .keyword("auto")
        case .fontVariantAlternates: return .keyword("normal")
        case .containIntrinsicWidth: return .keyword("none")
        case .contentLanguage: return .keyword("")
        case .boxOrient: return .keyword("horizontal")
        case .viewTransitionName, .viewTransitionClass: return .keyword("none")
        case .imageRendering: return .keyword("auto")
        case .borderImageSlice, .borderImageWidth, .borderImageOutset, .borderImageRepeat: return .list([])
        }
    }
}

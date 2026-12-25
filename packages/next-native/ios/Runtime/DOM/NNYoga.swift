// Computed CSS style → Yoga node style (Yoga v3.2.1 C API through its module map; ios.md §2).

import UIKit
import yoga

enum NNYoga {
    static let config: YGConfigRef = {
        let c = YGConfigNew()!
        YGConfigSetUseWebDefaults(c, true) // CSS defaults: row, shrink 1, align-content stretch
        YGConfigSetPointScaleFactor(c, scale) // pixel-grid rounding like the browser
        return c
    }()
    static let scale = Float(UIScreen.main.scale)

    /// How a box sits in its container; decides the CSS-vs-Yoga adjustments below.
    struct Placement: Equatable {
        var isRoot = false
        /// A block inside split inlines: their relative offsets, which move it too (NNDocument.splitCarry).
        var splitShift = CGPoint.zero
        /// A block inside a positioned split inline: that inline's id, the containing block of its absolute descendants
        /// (NNBox.foreignSplit; a key of the sync: they move when it changes).
        var splitBlock: Int?
        /// An absolute box whose containing block is the initial containing block (no positioned, transformed or
        /// contained ancestor): its height-axis percentages and insets resolve against the viewport (CSS 2.1 §10.1), not
        /// the root box Yoga positions it in (as tall as the page's content).
        var initialBlock = false
        /// The container lays out block-level children (CSS block flow), not flex items.
        var inBlockFlow = false
        /// `width: 100%` in a shrink-to-fit column container resolves to auto in Yoga; CSS resolves it against the
        /// container's final width. `alignSelf: stretch` gives the CSS result (ios.md §2.2).
        var stretchFullWidth = false
        /// `width: 100%` in a row flex container as wide as its content (a select trigger's `w-full` value row): CSS
        /// treats the percentage as auto while sizing the container, then resolves it against the container's final
        /// width; Yoga resolves it against the space around the container, which then takes all of it. An auto width
        /// that grows gives the CSS result.
        var growFullWidth = false
        /// A block-level box with `width: auto` and an auto horizontal margin (`mx-auto max-w-2xl`): CSS fills the
        /// containing block (the auto margins only center what `max-width` leaves), while Yoga sizes an item with auto
        /// cross-axis margins to its content, which can be wider than the container. `width: 100%` gives the CSS result.
        var autoMarginsFill = false
        /// A content-box block or a block in a content-sized container: stretch with zero auto side margins,
        /// then resolve those margins after max-width (NNBox.autoMarginShift).
        var autoMarginsStretch = false
        /// The container is a column flex container.
        var inFlexColumn = false
        /// A flex or grid item: its z-index applies though it is not positioned (CSS Flexbox §4.3, Grid §9.5).
        var flexOrGridItem = false
        /// An inline-level box alone in block flow: shrink-to-fit, placed per the container's `text-align`.
        var inlineAlign: YGAlign?
        /// An atomic inline on a line of text: a Yoga root of its own, laid out shrink-to-fit by its text box
        /// (NNBox.layoutAtomics).
        var atomic = false
        /// A float (DOM/NNFloats): a Yoga root of its own too, laid out shrink-to-fit in its containing block.
        var floating = false
        /// A block-level replaced box (an svg) with an auto width, or a box with `width: fit-content`: shrink-to-fit at
        /// the start, not stretched.
        var replacedAlign: YGAlign?
        var viewportHeight: Double = 0
        var viewportWidth: Double = 0
        /// What a length mixing % and px (`max-w-[calc(100%-2rem)]`) resolves against: the containing block's width and
        /// height (-1: not definite), nil while unknown (the px part is used). See `containingBlock`.
        var containingBlock: CGSize?
        /// The containing block is sized from its content (`contentSizedBlock`: a float, an atomic or lone inline-level
        /// box, a `w-fit` box of auto width, or an auto-width box inside one): a max-width mixing % and px is `none` (a
        /// cyclic percentage, CSS Sizing 3 §5.2.1) rather than resolved against its last width (which it then caps,
        /// shrinking it at each layout: WPT calc-max-width-block-intrinsic-1). Chrome then resolves it against the
        /// final width for the box itself; here it stays `none` (Yoga has no calc()).
        var contentSizedBlock = false
        /// The containing block's height is not definite (NNDocument.heightBasis `indefinite`: an auto-height block): a
        /// relatively positioned box's percentage `top` or `bottom` then computes to auto (CSS 2.1 §9.3.2, §10.6.4).
        var autoHeightContainer = false
        /// The containing block's height is not definite (an auto-height block, or a height known only after layout: NNDocument.heightBasis): a
        /// percentage height computes to auto, a percentage min-height to 0 and max-height to none (CSS 2.1 §10.5,
        /// Sizing 3 §5.2.1), where Yoga resolves them against the height the parent was laid out at.
        var percentHeightAuto = false
        /// A non-replaced box (a container or text): aspect-ratio's automatic minimum applies to it (Sizing 4 §5.1, see
        /// `ratioMinimum`).
        var nonReplaced = false
        /// A `<button>` laid out as a block container: its in-flow content is centred vertically in it (HTML §15.5.2's
        /// anonymous button content box; Radix's radio indicator `span.flex` in a 16 px button); safely: content taller
        /// than the button stays at its top, as in Chrome: space-evenly, which centres a lone item and falls back to the start
        /// when it overflows (both engines); NNDocument.syncItems gives a group of items `center`
        var centersContent = false
        /// A flex item of a row container as wide as its content (`w-fit`, an inline-flex on its own line, a float, an
        /// absolutely positioned box with an auto width): its content size is its flex basis. CSS sizes such a container
        /// from its items' max-content contributions (Flexbox §9.9.1) where Yoga adds up their bases: shadcn's Tabs list
        /// of `flex-1` (0 basis) triggers was 34 px wide (Chrome 160); with content bases and their automatic minimums
        /// the items get their content widths, as in Chrome for labels that do not wrap.
        var contentBasis = false
        /// A column flex item with a percentage flex basis in a column whose height is not definite: the percentage is
        /// `auto` there (Flexbox §9.2.3; Yoga resolved it against the column's laid-out height: `flex: 1 1 0%; height:
        /// 100px; min-height: 0` items were 0 tall, Chrome 100; WPT percentage-heights-018).
        var percentBasisAuto = false
        /// A positive basis in a definite column needs a separate content minimum (Flexbox §4.5).
        var percentBasisMinimum = false
        /// A flex container whose height is not definite (NNDocument.heightBasis `indefinite`, an auto-height block) with a
        /// percentage row-gap: the gap is 0 (Box Alignment 3 §8.3: a percentage of an indefinite size; Chrome 157 sizes and
        /// lays out such a wrapping row or column with no gap). Yoga resolved it against the height the box was laid out
        /// at, its own content's (Yoga's row_gap_percent_determines_parent_height: 0 in Chrome, 30 px). A grid's resolves
        /// against its laid-out height in Chrome too (as Yoga): not set for grids.
        var percentRowGapZero = false
        /// A grid item (laid out by a grid engine, NNGridCpp / NNGridLayout).
        var gridItem = false
        /// A flex item as wide as its content: not stretched in a column, or keeping its content size in a row (no grow
        /// from an auto basis), with an auto or fit-content width (NNDocument.contentSized).
        var shrinkToFit = false
        /// An aspect-ratio flex item stretched to a definite height (NNYoga.stretchesToDefinite and a definite container
        /// height, Flexbox §9.8): its height is its line's, its ratio gives its width (Flexbox §9.2.3.B) after layout
        /// (NNDocument.resolveRatioMinimums), not a minimum height; Yoga's ratio would size it again from its flexed width.
        var stretchedHeight = false
        /// A replaced item (a picture, an inline svg) with an auto height stretched in a row whose height is not definite:
        /// that height is not definite for it (Flexbox §9.8), so its measure ignores the line height Yoga gives it on its
        /// later passes (the flex base size is its natural size, not the line height through its ratio: a 1 × 1 picture
        /// `min-w-[100px] flex: 1 0 auto` beside a `flex: 1 0 1px` box is 100 + 100 in 200, as in Chrome; it grew from 100:
        /// 149.5 / 50.5, WPT flex-aspect-ratio-img-row-007).
        var indefiniteStretch = false
        /// A row flex item with a percentage height (`h-full`) and `align-self` stretch: CSS stretches an item whose height
        /// computes to `auto` only (CSS Align 3 §6.1, Flexbox §9.4 step 11), so it is not stretched (flex-start), also where
        /// the percentage behaves as auto (an auto-height row: Chrome keeps it its content's height; WPT
        /// stretch-requires-computed-auto-size). Yoga stretches the auto height `percentHeightAuto` gives it.
        var percentHeightNoStretch = false
        /// A block-level box in block flow whose parent has no top (bottom) border or padding and is not an independent
        /// formatting context: a block-axis `stretch` treats its top (bottom) margin as zero (Sizing 4 §3.1: it would
        /// collapse through the parent's edge; Chrome 156: a 120 px parent, child `margin: 10px`, 120). NNIntrinsic.stretchCollapsing.
        var stretchNoMarginTop = false, stretchNoMarginBottom = false
        /// An absolutely positioned box's static position in its containing block's padding box (from the last layout;
        /// `staticStart`): where `stretch` starts on an axis whose insets are both auto (Position 3 §4.1).
        var staticStart: CGPoint = .zero
    }

    /// A length mixing % and px that is linear in its basis (`calc(50% - 3px)`: 50, -3): its percentage and px parts;
    /// nil for others (min()/max()/clamp(), a plain length or percentage).
    static func linearPercent(_ v: NNStyleValue) -> (Double, Double)? {
        guard case .list = v, let b = NNEnvLength.resolve(v, basis: 0), let c = NNEnvLength.resolve(v, basis: 100),
              let e = NNEnvLength.resolve(v, basis: 300), abs(e - (3 * (c - b) + b)) < 0.001 else { return nil }
        return (c - b, b)
    }

    /// The style has a box length mixing % and px (NNProp.boxLengths).
    static func hasMixedLengths(_ s: NNComputedStyle) -> Bool {
        NNProp.boxLengths.contains { if case .list = s[$0] { return true }; return isStretch(s[$0]) }
            || cappedFit(s, horizontal: false) || cappedFit(s, horizontal: true)
    }

    /// Whether a box's mixed lengths read its containing block's width (`horizontal`) or height: NNDocument.resolveMixedLengths
    /// applies the style again only when an axis they read changed (a deferred percentage height changes the block's
    /// height every flush; a width-only `max-w-[calc(100%-2rem)]` does not need another layout for it).
    static func mixedAxis(_ s: NNComputedStyle, _ place: Placement, horizontal: Bool) -> Bool {
        let props: [NNProp] = horizontal ? [.width, .minWidth, .maxWidth, .left, .right, .marginTop, .marginRight, .marginBottom, .marginLeft,
                                            .paddingTop, .paddingRight, .paddingBottom, .paddingLeft] : [.height, .minHeight, .maxHeight, .top, .bottom]
        let mixed = { (p: NNProp) -> Bool in if case .list = s[p] { return true }; return isStretch(s[p]) }
        return props.contains(where: mixed) || place.inFlexColumn != horizontal && mixed(.flexBasis) || cappedFit(s, horizontal: horizontal)
            || horizontal && percentWidthLimits(s)
    }

    /// An absolutely positioned box of shrink-to-fit width with a percentage min- or max-width: its min-content floor
    /// (NNDocument.absoluteMinimumWidth) resolves them against its containing block (`containingBlock`, after its first
    /// layout; CSS 2.1 §10.4 over §10.3.7: `left: 280px; max-width: 80%` of 300 px over two 40 px words is 40 wide, the
    /// words on two lines, as Chrome; Yoga's percentage alone gave 20).
    static func percentWidthLimits(_ s: NNComputedStyle) -> Bool {
        guard s[.position].keyword == "absolute" || s[.position].keyword == "fixed", s[.width] == .keyword("auto") else { return false }
        if case .percent = s[.minWidth] { return true }
        if case .percent = s[.maxWidth] { return true }
        return false
    }

    /// `min-content`, `max-content`, `fit-content` (CSS Sizing 3 §3.2).
    static func intrinsicSize(_ v: NNStyleValue) -> Bool {
        v == .keyword("fit-content") || v == .keyword("min-content") || v == .keyword("max-content")
    }

    /// `min-height` / `max-height: min-content | max-content | fit-content` (`min-h-fit`, `max-h-max`; Yoga has none)
    /// where they decide the height: over a definite height (`h-[200px] max-h-fit`, `h-10 min-h-fit`, `h-full`) or a
    /// growing column flex item's (`flex-1 max-h-max`). In the block axis all three are the content height (CSS Sizing 3
    /// §5.2: the height with `height: auto`), which NNDocument.resolveIntrinsicHeights measures after each layout
    /// (NNContentHeight). Elsewhere they change nothing and stay `none`: an auto height is the content's already, a column
    /// item's `min-height: min-content` its content size as its automatic minimum is (`contentMin`), but not when the
    /// item is a scroll container (its automatic minimum is 0 then, Flexbox §4.5; the keyword is still its content height: Chrome's
    /// `basis-5 overflow-hidden min-h-fit` item over 60 px is 60 tall); grid items are their engines'.
    static func intrinsicHeightLimit(_ s: NNComputedStyle, _ place: Placement) -> Bool {
        if place.percentBasisMinimum { return true }
        guard !place.gridItem, intrinsicSize(s[.minHeight]) || intrinsicSize(s[.maxHeight]) else { return false }
        switch s[.height] {
        case .number, .percent, .list: return true
        default: return isStretch(s[.height]) || place.inFlexColumn && intrinsicSize(s[.maxHeight]) && (s[.flexGrow].number ?? 0) > 0
            || place.inFlexColumn && intrinsicSize(s[.minHeight]) && (s.isScrollContainer || !contentFlexBasis(s))
        }
    }

    /// `flex-basis: auto | content`: the item's flex base size is its content's (Flexbox §9.2.3 E). Under any other basis
    /// (`basis-0`, `basis-1/2`) a column item's `min-height: min-content` is a real minimum, not what the content basis
    /// already gives (`intrinsicHeightLimit`: Chrome's `basis-0 min-h-min` item over 100 px in a 0 px column is 100 tall,
    /// it was 0; WPT flex-item-min-height-min-content). The automatic minimum (`min-height: auto`) is not this.
    static func contentFlexBasis(_ s: NNComputedStyle) -> Bool { s[.flexBasis] == .keyword("auto") || s[.flexBasis] == .keyword("content") }

    /// An absolutely positioned box with an auto size between two insets under an intrinsic max size (`inset-0
    /// max-h-fit`): the stretched size capped at the content's, min(stretch, fit-content) (Sizing 3 §5.2; Chrome 156:
    /// 100 tall over 100 px of content between insets 200 apart, 200 over 300 px of content). `apply` sizes it to its
    /// content (the end inset left out) at most the stretched size (`stretchFit`, against the containing block).
    static func cappedFit(_ s: NNComputedStyle, horizontal: Bool) -> Bool {
        guard s[.position].keyword == "absolute" || s[.position].keyword == "fixed" else { return false }
        let (size, max, start, end): (NNProp, NNProp, NNProp, NNProp) = horizontal ? (.width, .maxWidth, .left, .right) : (.height, .maxHeight, .top, .bottom)
        return s[size] == .keyword("auto") && intrinsicSize(s[max]) && s[start] != .keyword("auto") && s[end] != .keyword("auto")
    }

    /// A block-axis size (height, min-height, max-height) is `stretch`.
    static func hasBlockStretch(_ s: NNComputedStyle) -> Bool { isStretch(s[.height]) || isStretch(s[.minHeight]) || isStretch(s[.maxHeight]) }

    /// `stretch` and its prefixed aliases (a style prop set at runtime keeps the author's spelling; the converter writes `stretch`).
    static func isStretch(_ v: NNStyleValue) -> Bool {
        v == .keyword("stretch") || v == .keyword("-webkit-fill-available") || v == .keyword("-moz-available")
    }

    /// `stretch` (`-webkit-fill-available`, CSS Sizing 4 §3.1) as a length mixing % and px: the margin box fills the
    /// containing block (an absolutely positioned box's, less its px insets), so the box's size is 100% of it less the
    /// margins (auto ones are 0; in the block axis not those that collapse through the parent's edge, `stretchNoMargin*`)
    /// and, in a content-box box, the padding and border; resolved against the containing block as `calc(% + px)` is
    /// (auto where its height is not definite). Chrome 156 fills a definite block parent too (60 px: plain, bordered,
    /// flow-root, relative, clipping), except in a block item of an auto-height column flex container (its content's
    /// height, unless the item has `min-height: 0`, `flex-shrink: 0`, a px basis or scrolls): not followed. Other values as they are.
    static func stretchFit(_ v: NNStyleValue, _ s: NNComputedStyle, horizontal: Bool, _ place: Placement) -> NNStyleValue {
        guard isStretch(v) else { return v }
        guard let cb = place.containingBlock else { return .keyword("auto") } // (until it is laid out)
        let px = { (p: NNProp) -> Double in // (percentages of the width, but top and bottom insets of the height)
            let basis = p == .top || p == .bottom ? place.initialBlock ? place.viewportHeight : max(Double(cb.height), 0) : Double(cb.width)
            switch s[p] { case .number(let n): return n; case .percent(let q): return q / 100 * basis; default: return 0 }
        }
        let (start, end): (NNProp, NNProp) = horizontal ? (.marginLeft, .marginRight) : (.marginTop, .marginBottom)
        var less = (!horizontal && place.stretchNoMarginTop ? 0 : px(start)) + (!horizontal && place.stretchNoMarginBottom ? 0 : px(end))
        if s[.position].keyword == "absolute" || s[.position].keyword == "fixed" {
            less += horizontal ? px(.left) + px(.right) : px(.top) + px(.bottom)
            // both insets auto: the inset-modified containing block runs from the static position to the far edge
            let auto = NNStyleValue.keyword("auto")
            if horizontal ? s[.left] == auto && s[.right] == auto : s[.top] == auto && s[.bottom] == auto {
                less += Double(horizontal ? place.staticStart.x : place.staticStart.y)
            }
        }
        if s[.boxSizing].keyword == "content-box" {
            less += horizontal ? px(.paddingLeft) + px(.paddingRight) + px(.borderLeftWidth) + px(.borderRightWidth)
                : px(.paddingTop) + px(.paddingBottom) + px(.borderTopWidth) + px(.borderBottomWidth)
        }
        return .list([.percent(100), .number(-less)])
    }

    /// Yoga has no calc(): a `calc(% + px)` length is resolved to px against the containing block, when its size is
    /// known before layout (the viewport for a fixed box or the root), else from the parent's last layout (its
    /// content box; the padding box for an absolutely positioned box) — NNDocument lays out again when that changes.
    /// A height-axis percentage needs a definite height, as in CSS.
    /// An absolutely positioned box's (`box`): its containing block's padding box (CSS 2.1 §10.1: the nearest positioned,
    /// transformed or contained ancestor's, else the root's), not its parent's (`absolute w-[calc(100%-1rem)]` under a
    /// static wrapper of a `relative` card); one whose containing block is an inline of a line has its own root sized so.
    /// Whether a box's containing block (its parent, the box not being absolutely positioned) is sized from its content
    /// (Placement.contentSizedBlock): a float, an atomic inline, an inline-level box alone on its line (`inline-block`,
    /// `inline-flex`, `inline-grid`) or a box of `width: fit-content | min-content | max-content`, its width not a length
    /// or percentage; or a box of auto width inside one, at any depth (`float > div > child`). An absolutely positioned
    /// ancestor ends the walk (its shrink-to-fit floor counts the content: NNDocument.absoluteMinimumWidth).
    static func contentSizedBlock(_ s: NNComputedStyle, _ box: NNBox) -> Bool {
        guard s[.position].keyword != "absolute", s[.position].keyword != "fixed" else { return false }
        var parent = box.parentBox
        while let p = parent, let ps = p.owner?.style {
            switch ps[.width] { case .number, .percent, .list: return false; default: break }
            if intrinsicSize(ps[.width]) || p.placement.map({ $0.floating || $0.atomic }) == true || ps.display.hasPrefix("inline-") { return true }
            if ps[.position].keyword == "absolute" || ps[.position].keyword == "fixed" { return false }
            parent = p.parentBox
        }
        return false
    }

    static func containingBlock(_ s: NNComputedStyle, _ n: YGNodeRef, _ place: Placement, box: NNBox? = nil) -> CGSize? {
        if s[.position].keyword == "fixed" || place.isRoot {
            return place.viewportWidth > 0 ? CGSize(width: place.viewportWidth, height: place.viewportHeight) : nil
        }
        if s[.position].keyword == "absolute", let block = absoluteBlock(box) { return block.box.size }
        // a grid item (a Yoga root of its own): its grid area (CSS Grid §6.1)
        if let box, let area = box.gridArea, box.parentBox?.kind == .grid { return area }
        guard let owner = YGNodeGetOwner(n) else { return nil }
        let w = YGNodeLayoutGetWidth(owner), h = YGNodeLayoutGetHeight(owner)
        guard w > 0, !w.isNaN else { return nil }
        let absolute = s[.position].keyword == "absolute"
        let inset = { (e: YGEdge) in YGNodeLayoutGetBorder(owner, e) + (absolute ? 0 : YGNodeLayoutGetPadding(owner, e)) }
        // (an absolutely positioned owner between a top and a bottom inset has a definite height: CSS 2.1 §10.6.4)
        let insetOwner = YGNodeStyleGetPositionType(owner) == .absolute && !YGNodeStyleGetPosition(owner, .top).value.isNaN
            && !YGNodeStyleGetPosition(owner, .bottom).value.isNaN
        let definiteHeight = absolute || insetOwner || YGNodeStyleGetHeight(owner).unit == .point
        return CGSize(width: CGFloat(w - inset(.left) - inset(.right)),
                      height: definiteHeight ? CGFloat(h - inset(.top) - inset(.bottom)) : -1)
    }

    /// An absolutely positioned box's containing block's padding box in its parent's coordinates (from the last layout)
    /// and its static position in it: the parent's content start, in block flow below the in-flow box before it.
    /// nil before a layout, and for a box whose containing block is an inline of a line (NNBox.inlineBlock).
    static func absoluteBlock(_ box: NNBox?) -> (box: CGRect, start: CGPoint)? {
        guard let box, box.inlineBlock == nil, let parent = box.parentBox, !parent.layoutFrame.isNull, parent.layoutFrame.width > 0 else { return nil }
        let r = parent.absoluteChildrenBlock()
        let e = { (x: YGEdge) in CGFloat(YGNodeLayoutGetPadding(parent.yoga, x) + YGNodeLayoutGetBorder(parent.yoga, x)) }
        var y = e(.top)
        if parent.kind == .container, !(parent.owner?.style?.display ?? "").hasSuffix("flex"), let i = parent.items.firstIndex(where: { $0 === box }),
           let before = parent.items[..<i].last(where: \.isInFlow), !before.layoutFrame.isNull { y = before.flowBottom }
        return (r, CGPoint(x: e(.left) - r.minX, y: y - r.minY))
    }

    /// A node's laid-out horizontal padding + border: percentage ones too (`padding: 5%` under `aspect-ratio`, the content
    /// box's width; NNIntrinsic.horizontalEdges reads px only). Android: NNDocument.laidOutHorizontalEdges.
    static func horizontalEdges(_ n: YGNodeRef) -> Float {
        YGNodeLayoutGetPadding(n, .left) + YGNodeLayoutGetPadding(n, .right) + YGNodeLayoutGetBorder(n, .left) + YGNodeLayoutGetBorder(n, .right)
    }

    /// An inline element wrapping blocks laid out as one block box (NNDocument.layoutChildren: not split, not spliced,
    /// `<a class="my-4"><div/></a>`): an inline box's vertical margins do not apply (CSS 2.1 §10.6.1; Chrome's too), so
    /// they are 0 here and in the margin collapsing (NNIntrinsic.ownMargins).
    static func inlineWrapper(_ s: NNComputedStyle, _ place: Placement) -> Bool {
        place.inBlockFlow && place.nonReplaced && !place.atomic && !place.floating && s.display == "inline"
    }

    static func apply(_ s: NNComputedStyle, to n: YGNodeRef, _ place: Placement) {
        let display = s.display
        YGNodeStyleSetDisplay(n, display == "none" ? YGDisplay.none : YGDisplay.flex)
        // rtl: flex rows, cross-axis start (a block's shrink-wrapped children) and static positions from the right
        YGNodeStyleSetDirection(n, s.isRTL ? .RTL : .LTR)
        let isFlex = display == "flex" || display == "inline-flex"
        // Block containers lay out their children like a column flex container with stretched items.
        YGNodeStyleSetFlexDirection(n, isFlex ? flexDirection(s[.flexDirection].keyword) : .column)
        YGNodeStyleSetFlexWrap(n, isFlex ? wrap(s[.flexWrap].keyword) : .noWrap)
        YGNodeStyleSetJustifyContent(n, isFlex ? justify(flexJustify(s)) : place.centersContent ? .spaceEvenly : .flexStart)
        YGNodeStyleSetAlignItems(n, isFlex ? align(s[.alignItems].keyword, normal: .stretch) : .stretch)
        YGNodeStyleSetAlignContent(n, isFlex ? align(s[.alignContent].keyword, normal: .stretch) : .flexStart)
        // (`align-self` does not apply in block flow, CSS Align 3 §6.1: a block-level `self-end` box stays at the start; WPT
        // flexbox-align-self-vert-rtl-001's 200 px flex container was at the right edge)
        let ownSelf = !place.stretchFullWidth && !place.percentHeightNoStretch && place.inlineAlign == nil && place.replacedAlign == nil && !place.inBlockFlow
        YGNodeStyleSetAlignSelf(n, place.stretchFullWidth ? .stretch : place.percentHeightNoStretch ? .flexStart : place.inlineAlign ?? place.replacedAlign
                                ?? (place.inBlockFlow ? .auto : s[.alignSelf].keyword == "normal" ? .stretch : align(s[.alignSelf].keyword, normal: .auto)))
        // (a flex item's `align-self: normal` is stretch, not its container's align-items: CSS Align 3 §6.1)
        // `safe center` / `safe flex-end` (Tailwind's `*-center-safe`): overflowing content sits at the start (Yoga's
        // YGNodeSetSafeAlignment, CSS Align 3 §4.4). Android: NNYoga.apply's S_SAFE_ALIGN.
        let safe = { (p: NNProp) in s[p].keyword?.hasPrefix("safe ") == true }
        YGNodeSetSafeAlignment(n, (isFlex ? (safe(.justifyContent) ? 1 : 0) | (safe(.alignItems) ? 2 : 0) | (safe(.alignContent) ? 8 : 0) : 0)
                               | (ownSelf && safe(.alignSelf) ? 4 : 0))

        if place.inBlockFlow { // block-level children never flex
            YGNodeStyleSetFlexGrow(n, 0)
            YGNodeStyleSetFlexShrink(n, 0)
            YGNodeStyleSetFlexBasisAuto(n)
        } else {
            // A column item with `min-height: auto` (and not a scroll container) is never shorter than its content, and a
            // percentage flex-basis in a column of indefinite height means `content` (`flex-1` is `1 1 0%`). Yoga has
            // neither. With a measured minimum the item can shrink from its basis down to that minimum.
            // Otherwise use a content basis without shrink for the automatic minimum.
            // (a scroll container's automatic minimum is 0, Flexbox §4.5; `overflow: clip` is not one: WPT min-size-auto-overflow-clip)
            var contentMin = place.inFlexColumn && !place.percentBasisMinimum && !s.isScrollContainer
            if case .number = s[.minHeight] { contentMin = false } else if case .percent = s[.minHeight] { contentMin = false }
            YGNodeStyleSetFlexGrow(n, max(float(s[.flexGrow]) ?? 0, place.growFullWidth ? 1 : 0))
            YGNodeStyleSetFlexShrink(n, contentMin ? 0 : float(s[.flexShrink]) ?? 1)
            // a % and px flex-basis against the flex container's inner main size
            let basis = place.contentBasis || place.percentBasisAuto ? .keyword("auto") : mixed(s[.flexBasis], place.containingBlock.map { Double(place.inFlexColumn ? $0.height : $0.width) })
            switch basis {
            case .number(let v): YGNodeStyleSetFlexBasis(n, Float(v))
            // Indefinite percentages are already auto above. Keep the content floor
            // for flex-1 (0%), but honor positive bases in definite columns.
            case .percent(let v) where !contentMin || v > 0: YGNodeStyleSetFlexBasisPercent(n, Float(v))
            default: YGNodeStyleSetFlexBasisAuto(n)
            }
        }
        // a percentage gap against the container's content box in its axis (Box Alignment 3 §8.3; 0 where indefinite);
        // gaps are flex and grid containers' (§8): a block's `gap-12` (full-calendar's hero) puts none between its blocks
        let gaps = isFlex || display.hasSuffix("grid")
        for (g, p) in [(YGGutter.row, NNProp.rowGap), (.column, .columnGap)] {
            if !gaps { YGNodeStyleSetGap(n, g, 0) }
            else if case .percent(let v) = s[p] { YGNodeStyleSetGapPercent(n, g, g == .row && place.percentRowGapZero && isFlex ? 0 : Float(v)) }
            else { YGNodeStyleSetGap(n, g, float(s[p]) ?? 0) }
        }

        // The root's percentages resolve against the viewport (initial containing block), and the root is laid out
        // with an undefined owner height so that it can still grow with its content.
        func rootPx(_ v: NNStyleValue) -> NNStyleValue {
            if place.isRoot || place.initialBlock, case .percent(let p) = v { return .number(p / 100 * place.viewportHeight) }
            return v
        }
        // `calc(% + px)`: px against the containing block (`containingBlock`); its px part while that is unknown
        func w(_ v: NNStyleValue) -> NNStyleValue { mixed(v, place.containingBlock.map { Double($0.width) }) }
        func h(_ v: NNStyleValue) -> NNStyleValue {
            if place.percentHeightAuto, case .percent = v { return .keyword("auto") }
            // in the initial containing block, against the viewport (as `rootPx` resolves plain percentages)
            return mixed(v, place.percentHeightAuto ? -1 : place.initialBlock ? place.viewportHeight : place.containingBlock.map { Double($0.height) })
        }
        let sw = { (p: NNProp) in stretchFit(s[p], s, horizontal: true, place) }, sh = { (p: NNProp) in stretchFit(s[p], s, horizontal: false, place) }
        let width: NNStyleValue = place.stretchFullWidth || place.growFullWidth ? .keyword("auto") : place.autoMarginsFill ? .percent(100) : sw(.width)
        // a `calc(% ± px)` width in a container sized from its content (`contentSizedBlock`): a percentage with its px part as
        // an offset (YGNodeSetPercentWidthOffset), so it is auto while the container is sized (a cyclic percentage, CSS
        // Sizing 3 §5.2.1) and `% ± px` of its final width afterwards: a float over a `calc(50% - 3px)` box over 200 px is
        // 200, the box 97, as in Chrome (it was 97 / 97: resolved against the float's last width; WPT
        // calc-width-block-intrinsic-1). Elsewhere px against the laid-out containing block, as before.
        if place.contentSizedBlock, let (percent, offset) = linearPercent(width) {
            YGNodeStyleSetWidthPercent(n, Float(percent)); YGNodeSetPercentWidthOffset(n, Float(offset))
        } else {
            length(w(width), { YGNodeStyleSetWidth(n, $0) }, { YGNodeStyleSetWidthPercent(n, $0) }, { YGNodeStyleSetWidthAuto(n) })
            YGNodeSetPercentWidthOffset(n, 0)
        }
        // a percentage flex basis in a column of indefinite height is `content` (Flexbox §7.2.3), so the item's flex base
        // size is its content's height, not its `height` (§9.2.3 E; the height enters only its automatic minimum, §4.5):
        // Yoga takes a defined height as the basis, so it gets none (Chrome 157: a `flex-1 h-[22px]` text field with a
        // 32 px line is 32 tall, it was 22 and clipped its descenders; an empty `flex-1 h-[100px]` div is 0).
        //
        let contentHeight = place.percentBasisAuto && place.inFlexColumn
        length(contentHeight ? .keyword("auto") : h(rootPx(sh(.height))), { YGNodeStyleSetHeight(n, $0) }, { YGNodeStyleSetHeightPercent(n, $0) }, { YGNodeStyleSetHeightAuto(n) })
        // an absolute box's percentage min-/max-width as px against its containing block once that is known
        // (`percentWidthLimits`): the content measure clamps its lines by a px limit only (`max-width: 20%` text wrapped
        // at the containing block's width, its box at 20 %)
        let limit = { (v: NNStyleValue) -> NNStyleValue in
            guard case .percent(let p) = v, let cb = place.containingBlock, cb.width >= 0, percentWidthLimits(s) else { return v }
            return .number(p / 100 * Double(cb.width))
        }
        length(w(limit(sw(.minWidth))), { YGNodeStyleSetMinWidth(n, $0) }, { YGNodeStyleSetMinWidthPercent(n, $0) }, { YGNodeStyleSetMinWidth(n, .nan) })
        // a min-height's percentage against an indefinite height is 0 (CSS 2.1 §10.7), in a calc() too: its length stays
        // (`calc(25px + 50%)` in an auto-height block is 25px; WPT calc-min-height-block-1), not 0 as a whole
        let minH: NNStyleValue = place.percentHeightAuto && { if case .list = s[.minHeight] { return true }; return false }()
            ? NNEnvLength.resolve(s[.minHeight], basis: 0).map { .number(max($0, 0)) } ?? .keyword("auto") : h(rootPx(sh(.minHeight)))
        length(minH, { YGNodeStyleSetMinHeight(n, $0) }, { YGNodeStyleSetMinHeightPercent(n, $0) }, { YGNodeStyleSetMinHeight(n, .nan) })
        // a max size with a percentage whose containing block is not known yet (a shrink-to-fit box's: an inline-flex input
        // group's `max-w-[calc(100%-1rem)]` child) is `none` for now, as a plain percentage is in Yoga and a cyclic one in
        // intrinsic sizes (CSS Sizing 3 §5.2.1); not its px part alone (-1rem: 0, the group collapsed; WPT calc-rounding-002)
        let wMax = { (v: NNStyleValue) -> NNStyleValue in
            if case .list = v, place.containingBlock == nil || place.contentSizedBlock { return .keyword("none") }; return w(v)
        }
        length(wMax(limit(sw(.maxWidth))), { YGNodeStyleSetMaxWidth(n, $0) }, { YGNodeStyleSetMaxWidthPercent(n, $0) }, { YGNodeStyleSetMaxWidth(n, .nan) })
        length(h(rootPx(sh(.maxHeight))), { YGNodeStyleSetMaxHeight(n, $0) }, { YGNodeStyleSetMaxHeightPercent(n, $0) }, { YGNodeStyleSetMaxHeight(n, .nan) })
        // CSS Sizing 4 §5.1: the ratio only gives an `auto` side; with both sides set it is unused (Yoga would still
        // resize one: `aspect-square h-[30vh] w-2/3` stays 2/3 × 30vh)
        let definite: (YGValue) -> Bool = { $0.unit == .point || $0.unit == .percent }
        let bothSet = definite(YGNodeStyleGetWidth(n)) && definite(YGNodeStyleGetHeight(n))
        YGNodeStyleSetAspectRatio(n, bothSet ? .nan : float(s[.aspectRatio]) ?? .nan)
        // A definite width or height gives the other side here, in the box-sizing box as CSS does (Sizing 4 §5.1; Yoga's
        // ratio is the border box's), for boxes that are not flex or grid items: an atomic inline (a Yoga root, and Yoga
        // applies `aspect-ratio` to children only: `<img style="width: 100px; aspect-ratio: 1">`, 100 × 100), a block-level
        // box (a definite width under a smaller max-height keeps its width; Yoga gave it the max-height's) and an
        // absolutely positioned one (its insets do not stretch the side the ratio gives), a float (a Yoga root too)
        let absolute = s[.position].keyword == "absolute" || s[.position].keyword == "fixed"
        if place.stretchedHeight { // its width from its stretched height (NNDocument.resolveRatioMinimums)
            YGNodeStyleSetAspectRatio(n, .nan)
        } else if !bothSet, ratioMinimum(s, place) {
            // the ratio's height is a minimum: from a px width here, else from the laid-out width
            // (NNDocument.resolveRatioMinimums)
            YGNodeStyleSetAspectRatio(n, .nan)
            if YGNodeStyleGetWidth(n).unit == .point { YGNodeStyleSetMinHeight(n, ratioHeight(s, width: YGNodeStyleGetWidth(n).value)) }
        } else if place.atomic || place.floating || place.inBlockFlow || absolute, !bothSet, let r = float(s[.aspectRatio]), r > 0 {
            let sw = YGNodeStyleGetWidth(n), sh = YGNodeStyleGetHeight(n)
            if sh.unit == .auto || sh.unit == .undefined, sw.unit == .point { YGNodeStyleSetHeight(n, sw.value / r); YGNodeStyleSetAspectRatio(n, .nan) }
            else if sw.unit == .auto || sw.unit == .undefined, sh.unit == .point {
                // the height min-/max-height leave (they transfer to the width through the ratio, Sizing 4 §5.1: WPT
                // block-aspect-ratio-032's `aspect-ratio: 4/1; height: 300px; max-height: 25px` is 100 × 25)
                var height = sh.value
                if YGNodeStyleGetMaxHeight(n).unit == .point { height = min(height, YGNodeStyleGetMaxHeight(n).value) }
                if YGNodeStyleGetMinHeight(n).unit == .point { height = max(height, YGNodeStyleGetMinHeight(n).value) }
                YGNodeStyleSetWidth(n, height * r); YGNodeStyleSetAspectRatio(n, .nan)
            }
        } else if place.inFlexColumn, !bothSet, let r = float(s[.aspectRatio]), r > 0,
                  YGNodeStyleGetWidth(n).unit == .point, YGNodeStyleGetHeight(n).unit == .auto || YGNodeStyleGetHeight(n).unit == .undefined {
            // a column flex item with a px width (its cross size): the ratio gives its flex base size, which min- and
            // max-height then clamp (Flexbox §9.2.3.B, §9.3); Yoga's ratio would carry the clamped height back to the
            // width (`aspect-video w-[200px] min-h-[150px]`: 267 × 150, Chrome 200 × 150)
            // (clamped here: Yoga sizes an auto-height column from the unclamped bases and then shrinks a sibling by the
            // difference, a `min-h-[50px]` card under a `min-h-[150px]` one lost 37.5 px)
            var height = YGNodeStyleGetWidth(n).value / r
            if YGNodeStyleGetMaxHeight(n).unit == .point { height = min(height, YGNodeStyleGetMaxHeight(n).value) }
            if YGNodeStyleGetMinHeight(n).unit == .point { height = max(height, YGNodeStyleGetMinHeight(n).value) }
            YGNodeStyleSetHeight(n, height); YGNodeStyleSetAspectRatio(n, .nan)
        }
        // Yoga's ratio is the border box's: a content-box box with padding or border (also `aspect-ratio: auto <ratio>`
        // under border-box, laid out content-box: DOM/NNAutoRatio) gets the side a px size gives here, in the content box
        // (a row item `height: 10px; padding-top: 15px; aspect-ratio: 19` is 190 + 10 wide, Yoga's 475: WPT
        // flex-aspect-ratio-025), the px size clamped by its min-/max- first; percentage edges too (`padding: 5%`)
        let r = YGNodeStyleGetAspectRatio(n)
        if !r.isNaN, r > 0, s[.boxSizing].keyword == "content-box", ratioEdges.contains(where: { if case .percent(let p) = s[$0] { return p != 0 }; return s[$0].number ?? 0 != 0 }) {
            let sw = YGNodeStyleGetWidth(n), sh = YGNodeStyleGetHeight(n)
            func clamp(_ v: Float, _ lo: YGValue, _ hi: YGValue) -> Float {
                max(min(v, hi.unit == .point ? hi.value : .infinity), lo.unit == .point ? lo.value : 0)
            }
            if sh.unit == .point, sw.unit == .auto || sw.unit == .undefined {
                YGNodeStyleSetWidth(n, clamp(sh.value, YGNodeStyleGetMinHeight(n), YGNodeStyleGetMaxHeight(n)) * r); YGNodeStyleSetAspectRatio(n, .nan)
            } else if sw.unit == .point, sh.unit == .auto || sh.unit == .undefined {
                YGNodeStyleSetHeight(n, clamp(sw.value, YGNodeStyleGetMinWidth(n), YGNodeStyleGetMaxWidth(n)) / r); YGNodeStyleSetAspectRatio(n, .nan)
            }
        }
        YGNodeStyleSetBoxSizing(n, s[.boxSizing].keyword == "content-box" ? .contentBox : .borderBox)
        // a px max-height transfers through the ratio to an auto width as its maximum (Sizing 4 §5.1; NNIntrinsic.
        // transferredMaxWidth): `max-h-[50px] aspect-[2/1]` over 200 px of content is 100 × 50, Yoga's ratio 200 × 50
        // (WPT flex-aspect-ratio-039); a percentage max-width is kept as it is. A row flex item's: only when it does not
        // grow and its flex basis is its content: there it clamps the content-based size, not a flexed or definite flex
        // base size (csswg 10997: a `flex-1 aspect-[1/2] max-h-[100px]` item fills its 100 px row, WPT
        // aspect-ratio-transferred-max-size; a `flex-[0_0_120px] aspect-square max-h-[80px]` thumbnail is 120 × 80 in
        // Chrome). Not a grid item's: Yoga's ratio already carries its clamped height back to its stretched width (a
        // `max-h-[50px] aspect-square` item of a 100 px column is 50 × 50 in Chrome), and a max-width stops the stretch
        // (`max-h-[200px] aspect-square` there was 0 × 100, Chrome 100 × 100; the next/image fill tile lost its width)
        let flexRow = place.flexOrGridItem && !place.gridItem && !place.inFlexColumn && !place.inBlockFlow
        let contentBasis = s[.flexBasis] == .keyword("auto") || s[.flexBasis] == .keyword("content")
        if place.nonReplaced, !place.gridItem, let r = float(s[.aspectRatio]), r > 0, s[.width] == .keyword("auto"), s[.height] == .keyword("auto"),
           let m = s[.maxHeight].number, !flexRow || (float(s[.flexGrow]) ?? 0) == 0 && contentBasis {
            let t = Float(max(m, s[.minHeight].number ?? 0)) * r, cur = YGNodeStyleGetMaxWidth(n)
            if cur.unit != .percent { YGNodeStyleSetMaxWidth(n, cur.unit == .point ? min(cur.value, t) : t) }
        }

        let edges: [YGEdge] = [.top, .right, .bottom, .left]
        let margins: [NNProp] = [.marginTop, .marginRight, .marginBottom, .marginLeft]
        let paddings: [NNProp] = [.paddingTop, .paddingRight, .paddingBottom, .paddingLeft]
        let borders: [NNProp] = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth]
        let insets: [NNProp] = [.top, .right, .bottom, .left]
        let inlineWrapper = Self.inlineWrapper(s, place)
        for (i, e) in edges.enumerated() {
            // margins and paddings: percentages of the containing block's width on both axes, as in CSS; an inline-level
            // box's auto margins are 0 (CSS 2.1 §10.3.9: an `inline-block mx-auto` is not centred)
            let margin = (place.inlineAlign != nil || place.atomic || place.floating || place.autoMarginsStretch && i % 2 == 1)
                && s[margins[i]] == .keyword("auto") || inlineWrapper && i % 2 == 0 ? .number(0) : s[margins[i]]
            length(w(margin), { YGNodeStyleSetMargin(n, e, $0) }, { YGNodeStyleSetMarginPercent(n, e, $0) }, { YGNodeStyleSetMarginAuto(n, e) })
            // (a negative calc() is 0, CSS Values 4 §10.12: Yoga itself takes a negative end padding, NNTable.place's)
            length(w(s[paddings[i]]), { YGNodeStyleSetPadding(n, e, max($0, 0)) }, { YGNodeStyleSetPaddingPercent(n, e, max($0, 0)) }, { YGNodeStyleSetPadding(n, e, 0) })
            YGNodeStyleSetBorder(n, e, float(s[borders[i]]) ?? 0)
            var inset = i % 2 == 0 ? h(rootPx(s[insets[i]])) : w(s[insets[i]])
            if i % 2 == 0, place.autoHeightContainer, s[.position].keyword == "relative", case .percent = inset { inset = .keyword("auto") }
            // an auto inset is left undefined, not Yoga's `auto`: Yoga's absolute pass counts an `auto` inset as set
            // and then takes the static position (its parent's content start) as relative to the containing block, which
            // put an absolute box with auto insets at its parent's padding from the containing block's corner
            length(inset, { YGNodeStyleSetPosition(n, e, $0) }, { YGNodeStyleSetPositionPercent(n, e, $0) }, { YGNodeStyleSetPosition(n, e, .nan) })
        }
        // `w-fit` / `h-fit` (and min-/max-content) of an absolutely positioned box with both insets on that axis (`fixed
        // inset-0 m-auto w-fit h-fit`, a centred dialog): its content's size, not the space the insets leave (Sizing 3
        // §3.2; CSS 2.1 §10.3.7, §10.6.4: shrink-to-fit). Yoga stretches a box between two insets, so the end inset is
        // left out of its layout (a width then fits the space after the start inset); auto margins still centre it
        // (NNBox.autoMargins reads both insets). A block's fit-content height is its content's (its min- and max-content
        // heights are equal: the insets never cap it; Chrome 156 too, lab /ratiomin). An auto size under an intrinsic
        // max size (`max-height: fit-content`, `cappedFit`) is its content's too, at most the stretched size (WPT
        // position-absolute-fit-content).
        let positioned = s[.position].keyword == "absolute" || s[.position].keyword == "fixed"
        let cappedHeight = cappedFit(s, horizontal: false), cappedWidth = cappedFit(s, horizontal: true)
        let fitHeight = cappedHeight || positioned && intrinsicSize(s[.height]) && s[.top] != .keyword("auto") && s[.bottom] != .keyword("auto")
        if fitHeight { YGNodeStyleSetPosition(n, .bottom, .nan) }
        if cappedWidth || positioned && intrinsicSize(s[.width]) && s[.left] != .keyword("auto") && s[.right] != .keyword("auto") {
            YGNodeStyleSetPosition(n, s.isRTL ? .left : .right, .nan)
        }
        let stretch = NNStyleValue.keyword("stretch")
        if cappedHeight { length(h(rootPx(stretchFit(stretch, s, horizontal: false, place))), { YGNodeStyleSetMaxHeight(n, $0) }, { _ in }, {}) }
        if cappedWidth { length(w(stretchFit(stretch, s, horizontal: true, place)), { YGNodeStyleSetMaxWidth(n, $0) }, { _ in }, {}) }
        // in the initial containing block, `top` and `bottom` with an auto height: as tall as the viewport leaves (Yoga
        // would stretch it over the root box, the page's content). So is a positioned root element (its containing
        // block is the initial one; Yoga lays the root out at the viewport's width whatever its insets), and `left` and
        // `right` with an auto width give its width (WPT position-absolute-root-element-flex: Chrome 770 × 530 in 800 × 600)
        let positionedRoot = place.isRoot && positioned
        if positionedRoot, !(positioned && intrinsicSize(s[.width])), YGNodeStyleGetWidth(n).unit == .auto || YGNodeStyleGetWidth(n).unit == .undefined,
           let left = s[.left].number, let right = s[.right].number {
            let ml = YGNodeStyleGetMargin(n, .left), mr = YGNodeStyleGetMargin(n, .right)
            var margins = (ml.unit == .point ? ml.value : 0) + (mr.unit == .point ? mr.value : 0)
            if s[.boxSizing].keyword == "content-box" {
                for e in [YGEdge.left, .right] {
                    let pad = YGNodeStyleGetPadding(n, e)
                    margins += (pad.unit == .point ? pad.value : 0) + YGNodeStyleGetBorder(n, e)
                }
            }
            YGNodeStyleSetWidth(n, max(0, Float(place.viewportWidth - left - right) - margins))
        }
        if place.initialBlock || positionedRoot, !fitHeight, YGNodeStyleGetHeight(n).unit == .auto || YGNodeStyleGetHeight(n).unit == .undefined,
           let top = rootPx(s[.top]).number, let bottom = rootPx(s[.bottom]).number {
            let mt = YGNodeStyleGetMargin(n, .top), mb = YGNodeStyleGetMargin(n, .bottom)
            var margins = (mt.unit == .point ? mt.value : 0) + (mb.unit == .point ? mb.value : 0)
            if s[.boxSizing].keyword == "content-box" { // the height is the content box's
                for e in [YGEdge.top, .bottom] {
                    let pad = YGNodeStyleGetPadding(n, e)
                    margins += (pad.unit == .point ? pad.value : 0) + YGNodeStyleGetBorder(n, e)
                }
            }
            YGNodeStyleSetHeight(n, max(0, Float(place.viewportHeight - top - bottom) - margins))
        }
        switch s[.position].keyword {
        case "absolute", "fixed": YGNodeStyleSetPositionType(n, .absolute)
        case "relative": YGNodeStyleSetPositionType(n, .relative)
        case "sticky": // its insets are where it sticks (NNPositioning.updateSticky), not an offset from its place (CSS
            // Position 3 §3.4): at rest a `sticky top-14` box is where a static box would be, as in Chrome
            YGNodeStyleSetPositionType(n, .relative)
            for e in edges { YGNodeStyleSetPosition(n, e, .nan) }
        case _ where NNStacking.transformsBlock(s, root: place.isRoot) || s.containment.isContainer:
            // a transform (`translate-y-*`; a filter, `backdrop-blur`, `will-change-transform`…: NNStacking.transformsBlock)
            // or layout/paint containment makes the box the containing block of its absolute descendants, as position
            // does (CSS Transforms 1 §2, Containment 2 §3.2): relative in Yoga, its insets ignored as a static box's are
            YGNodeStyleSetPositionType(n, .relative)
            for e in edges { YGNodeStyleSetPosition(n, e, .nan) }
        default: YGNodeStyleSetPositionType(n, .static)
        }
        if place.splitShift != .zero, YGNodeStyleGetPositionType(n) != .absolute {
            if YGNodeStyleGetPositionType(n) == .static { YGNodeStyleSetPositionType(n, .relative); for e in edges { YGNodeStyleSetPosition(n, e, .nan) } }
            for (e, opposite, d) in [(YGEdge.left, YGEdge.right, place.splitShift.x), (.top, .bottom, place.splitShift.y)] where d != 0 {
                let v = YGNodeStyleGetPosition(n, e), o = YGNodeStyleGetPosition(n, opposite)
                if v.unit != .point, o.unit == .point { YGNodeStyleSetPosition(n, opposite, o.value - Float(d)) }
                else { YGNodeStyleSetPosition(n, e, (v.unit == .point ? v.value : 0) + Float(d)) }
            }
        }
        let scrolls = [s[.overflowX], s[.overflowY]].contains { $0.keyword == "auto" || $0.keyword == "scroll" }
        // (`overflow: clip` is not a scroll container: Yoga's visible keeps a column item's automatic minimum, Flexbox §4.5)
        YGNodeStyleSetOverflow(n, scrolls ? .scroll : s.isScrollContainer ? .hidden : .visible)
    }

    private static func float(_ v: NNStyleValue) -> Float? { v.number.map(Float.init) }
    /// Paddings and borders (a content-box ratio box's, `apply`).
    private static let ratioEdges: [NNProp] = [.paddingLeft, .paddingTop, .paddingRight, .paddingBottom, .borderLeftWidth, .borderTopWidth, .borderRightWidth, .borderBottomWidth]

    /// A length mixing % and px (`.list([.percent, .number])`, or min()/max()/clamp() of a percentage: NNEnvLength) as
    /// px against `basis` (nil: unknown, its percentages taken as 0; negative: not definite, auto).
    /// aspect-ratio's automatic minimum (Sizing 4 §5.1, Flexbox §4.5): a non-replaced box whose height its ratio gives
    /// (an auto height), with `min-height: auto`, not a scroll container, is at least as tall as its content: the ratio's
    /// height is its min-height (Yoga's ratio would fix its height). Block-level, absolutely positioned, floating and
    /// inline-block boxes and flex items (a stretched row item takes its line's height, as in CSS); grid items are their
    /// engines'. With a max-height only under a px width (the minimum is then capped by it: WPT grid-aspect-ratio-042);
    /// with an auto width the ratio transfers the max-height to a max-width (WPT block-aspect-ratio-020: a 1/1 box under
    /// `max-height: 100%` of 100 px is 100 × 100), which Yoga's ratio does. A percentage width of a containing block not
    /// sized from its content is definite as a px one (commerce's gallery `aspect-square w-full max-h-[550px]` at 690 px:
    /// Chrome 690 × 550; Yoga's ratio carried the clamped height back to the width, 550 × 550).
    /// Not for an absolutely positioned box between a top and a bottom inset (`insetsGiveRatio`): Yoga's ratio sizes it.
    static func ratioMinimum(_ s: NNComputedStyle, _ place: Placement) -> Bool {
        guard place.nonReplaced, !place.gridItem, !place.stretchedHeight, let r = s[.aspectRatio].number, r > 0, !insetsGiveRatio(s) else { return false }
        let percentWidth = NNDocument.isPercent(s[.width]) && !place.contentSizedBlock
        let maxHeight = s[.maxHeight] == .keyword("none") || s[.maxHeight].number != nil && (s[.width].number != nil || percentWidth)
        // (a percentage height against an indefinite one is auto, CSS 2.1 §10.5: commerce's gallery is `h-full` too; an
        // intrinsic keyword is the ratio's height too, Sizing 4 §5.1: `h-min aspect-[10/1] w-[100px]` over 25 px of content
        // is 25 tall in Chrome, it was 10, WPT intrinsic-size-010; not a column flex item's, whose keyword is its flex basis
        // and keeps the ratio's height: the same box in a `flex-col` is 100 × 10 in Chrome)
        let autoHeight = s[.height] == .keyword("auto") || intrinsicSize(s[.height]) && !place.inFlexColumn
            || place.percentHeightAuto && NNDocument.isPercent(s[.height])
        // a scroll container has no content minimum: under a percentage width the ratio's height is its height
        // (NNDocument.resolveRatioMinimums; commerce's gallery is `overflow-hidden`); a px width's: the block-flow branch
        return autoHeight && s[.minHeight] == .keyword("auto") && maxHeight && (!s.isScrollContainer || percentWidth)
    }

    /// A flex item of a row sized from its content (`contentBasis`: a float, `w-fit`, an absolute box) that cannot shrink
    /// (`flex-shrink: 0`) below its px flex basis: the basis is the least it contributes (Flexbox §9.9.1: the container's
    /// max-content size holds the item's flex base size when it cannot shrink; a `float-left flex` over a `flex: 1 0
    /// 100px` empty item is 100 wide in Chrome, the content basis made it 0: WPT css-flexbox/intrinsic-size/row-002). The
    /// item's min-width, in its box-sizing box as the basis; clamped by a px max-width as its hypothetical size is (a
    /// `flex: 1 0 100px; max-width: 60px` item makes the float 60 wide, Chrome); none under a percentage max-width.
    static func unshrinkableBasis(_ s: NNComputedStyle, _ place: Placement) -> Float? {
        guard place.contentBasis, s[.flexShrink].number == 0, let b = s[.flexBasis].number, b > 0 else { return nil }
        if s[.maxWidth] == .keyword("none") { return Float(b) }
        return s[.maxWidth].number.map { Float(min(b, $0)) }
    }

    /// The same item when it cannot grow (`flex-grow: 0`): its px flex basis is the most it contributes (Flexbox §9.9.1, as
    /// Chrome: a `float-left flex` over a `flex: 0 1 100px` item with 200 px of content is 100 wide, it was 200; WPT
    /// css-flexbox/intrinsic-size/row-004). The item's max-width, in its box-sizing box as the basis; with a px max-width
    /// the smaller; none under a percentage max-width.
    static func ungrowableBasis(_ s: NNComputedStyle, _ place: Placement) -> Float? {
        guard place.contentBasis, (s[.flexGrow].number ?? 0) == 0, let b = s[.flexBasis].number, b >= 0 else { return nil }
        if s[.maxWidth] == .keyword("none") { return Float(b) }
        return s[.maxWidth].number.map { Float(min(b, $0)) }
    }

    /// An absolutely positioned box with an aspect ratio between a top and a bottom inset (CSS Sizing 4 §5.1, Position 3
    /// §5.1): with an auto width the ratio gives the width from the height the insets leave, clamped by min-/max-width,
    /// and the height follows that width; with a width from left + right (or a px width) the ratio gives the height and
    /// the insets do not stretch it (Chrome: `inset: 0; aspect-video` in 300 × 100 is 300 × 168.75; `top: 0; bottom: 4px;
    /// aspect-square min-w-0` over a 200 px child in 104 px, 100 × 100). Yoga's ratio (AbsoluteLayout, next-native's
    /// change) does it; the content-height minimum (`ratioMinimum`) does not apply.
    static func insetsGiveRatio(_ s: NNComputedStyle) -> Bool {
        (s[.position].keyword == "absolute" || s[.position].keyword == "fixed") && s[.top] != .keyword("auto") && s[.bottom] != .keyword("auto")
    }

    /// A flex item of row container `parent` whose height is its line's, stretched (Flexbox §9.4 step 11) in a single-line
    /// container (`flex h-10 > aspect-square`: Chrome 40 × 40), when the container's height is definite (the caller's
    /// NNDocument.heightBasis; Flexbox §9.8: the item's height is definite then). Its aspect-ratio gives its width, not
    /// a minimum height (`stretchedHeight`); in a wrapping or auto-height row its width is its content's (Chrome 0 × 40).
    static func stretchesToDefinite(_ s: NNComputedStyle, in parent: NNComputedStyle) -> Bool {
        guard (s[.aspectRatio].number ?? 0) > 0, s[.height] == .keyword("auto"), parent[.flexWrap].keyword ?? "nowrap" == "nowrap",
              s[.marginTop] != .keyword("auto"), s[.marginBottom] != .keyword("auto") else { return false }
        let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? parent[.alignItems].keyword ?? "normal"
        return align == "stretch" || align == "normal"
    }

    /// The height `aspect-ratio` gives a box `width` wide (both in its box-sizing box), at most its px max-height.
    static func ratioHeight(_ s: NNComputedStyle, width: Float) -> Float {
        min(width / Float(s[.aspectRatio].number ?? 1), s[.maxHeight].number.map(Float.init) ?? .infinity)
    }

    /// A horizontal `stretch` size (`p`: width, min-width, max-width) as `apply` gives it to Yoga, in px (nil: not
    /// stretch, or its containing block is not known yet): what the float pass narrows beside floats (NNFloats.avoid).
    static func stretchWidth(_ p: NNProp, _ s: NNComputedStyle, _ place: Placement) -> CGFloat? {
        guard isStretch(s[p]), let cb = place.containingBlock, case .number(let v) = mixed(stretchFit(s[p], s, horizontal: true, place), Double(cb.width))
        else { return nil }
        return CGFloat(v)
    }

    private static func mixed(_ v: NNStyleValue, _ basis: Double?) -> NNStyleValue {
        guard case .list = v else { return v }
        if let basis, basis < 0 { return .keyword("auto") }
        return NNEnvLength.resolve(v, basis: basis ?? 0).map { .number($0) } ?? .keyword("auto")
    }

    private static func length(_ v: NNStyleValue, _ points: (Float) -> Void, _ percent: (Float) -> Void, _ auto: () -> Void) {
        switch v {
        case .number(let n): points(Float(min(n, 1e9)))
        case .percent(let p): percent(Float(p))
        default: auto() // auto, none, normal, unresolved calc()
        }
    }

    private static func flexDirection(_ k: String?) -> YGFlexDirection {
        switch k {
        case "column": return .column
        case "column-reverse": return .columnReverse
        case "row-reverse": return .rowReverse
        default: return .row
        }
    }

    private static func wrap(_ k: String?) -> YGWrap {
        switch k {
        case "wrap": return .wrap
        case "wrap-reverse": return .wrapReverse
        default: return .noWrap
        }
    }

    /// justify-content's keyword with its logical and physical positions made flex-relative (CSS Align 3 §5.1, §4.4;
    /// Flexbox §9.5): `start`/`end` are the writing mode's ends of the main axis, so flex-end/flex-start in a reversed
    /// container; `left`/`right` are the row's physical sides and behave as `start` in a column. Android: NNYoga.flexJustify.
    static func flexJustify(_ s: NNComputedStyle) -> String? {
        guard var k = s[.justifyContent].keyword.map(unsafe) else { return nil }
        let dir = s[.flexDirection].keyword ?? "row"
        if k == "left" || k == "right" { k = dir.hasPrefix("column") || (k == "left") != s.isRTL ? "start" : "end" }
        if k == "start" || k == "end" { k = (k == "start") != dir.hasSuffix("reverse") ? "flex-start" : "flex-end" }
        return k
    }

    /// An alignment keyword without its `safe ` (the converter's `safe center`; NNYoga.apply's safe mask places it).
    static func unsafe(_ k: String) -> String { k.hasPrefix("safe ") ? String(k.dropFirst(5)) : k }

    private static func justify(_ k: String?) -> YGJustify {
        switch k {
        case "center": return .center
        case "flex-end", "end": return .flexEnd
        case "space-between": return .spaceBetween
        case "space-around": return .spaceAround
        case "space-evenly": return .spaceEvenly
        default: return .flexStart
        }
    }

    static func align(_ k: String?, normal: YGAlign) -> YGAlign {
        switch k.map(unsafe) {
        case "flex-start", "start", "self-start": return .flexStart
        case "center": return .center
        case "flex-end", "end", "self-end": return .flexEnd
        case "stretch": return .stretch
        case "baseline": return .baseline
        case "space-between": return .spaceBetween
        case "space-around": return .spaceAround
        case "space-evenly": return .spaceEvenly
        default: return normal // normal, auto
        }
    }
}

private extension Float {
    var nanToZero: Float { isNaN ? 0 : self }
}

/// Yoga measure callback (a C function pointer: no captures) → the box stored in the node's context.
let nnMeasureBox: YGMeasureFunc = { node, width, widthMode, height, heightMode in
    guard let ctx = YGNodeGetContext(node) else { return YGSize(width: 0, height: 0) }
    let box = Unmanaged<NNBox>.fromOpaque(ctx).takeUnretainedValue()
    // Yoga measures at the width before min-/max-width clamp it, then keeps the measured height with the clamped width
    // (and reuses it for a layout at that width): the content is measured at the width it is laid out at. Max-width: a
    // `w-full max-w-sm` leaf (a grid) would be measured wider (fewer lines). Min-width: a flex item's min-content
    // (`min-width: auto`, "Friday" = 47 pt) measured in a 0 pt pass would keep one letter per line (Rallly's events).
    var width = width
    let cap = YGNodeStyleGetMaxWidth(node), floor = YGNodeStyleGetMinWidth(node)
    if cap.unit == .point || floor.unit == .point, !width.isNaN, widthMode != .undefined {
        var inset: Float = 0
        if YGNodeStyleGetBoxSizing(node) == .borderBox {
            for e in [YGEdge.left, .right] {
                let p = YGNodeStyleGetPadding(node, e)
                inset += (p.unit == .point ? p.value : 0) + YGNodeStyleGetBorder(node, e).nanToZero
            }
        }
        if cap.unit == .point { width = min(width, max(0, cap.value - inset)) }
        if floor.unit == .point { width = max(width, floor.value - inset) } // min-width wins over max-width, as in CSS
    }
    let maxWidth = widthMode == .undefined || width.isNaN ? CGFloat.greatestFiniteMagnitude : CGFloat(width)
    let size = box.measureContent(maxWidth: maxWidth, exact: widthMode == .exactly,
                                  height: heightMode == .exactly && !height.isNaN && box.placement?.indefiniteStretch != true ? CGFloat(height) : nil)
    let scale = CGFloat(NNYoga.scale) // up to the pixel grid, like the browser's layout units (not whole points)
    var w = Float(ceil(size.width * scale - 0.01) / scale)
    // A grid uses this height again to size its columns. Keep the fraction until Yoga rounds the view.
    var h = box.kind == .grid ? Float(size.height) : Float(ceil(size.height * scale - 0.01) / scale)
    // A table is at least as wide as its columns' minimum: it overflows a narrower container, as in CSS.
    // So is an inline svg (a replaced element: 300 px wide without a size, in a narrower box).
    // So is a text with a word too long for its lines (overflow-wrap: normal) or a line that does not wrap (nowrap, pre;
    // not one an ellipsis ends): fit-content's min-content floor (NL-4; Chrome).
    // So is a picture (its natural width, CSS 2.1 §10.3.2; NNBox.measureContent applies its own max-width).
    if widthMode == .exactly { w = width } else if widthMode == .atMost, box.kind != .table, box.kind != .image, !(box.hostedView is NNInlineSVGView),
                                                   !(box.kind == .text && size.width > CGFloat(width) + 0.5) { w = min(w, width) }
    // A virtual list stands in for its rows, which overflow a shorter container as block content does; so does text
    // (a select's 20 pt line in its 14 pt content box: shadcn's `h-8 py-2` trigger centers it overflowing, as CSS
    // does; clamped, `line-clamp-1`'s overflow: hidden cut the glyphs off). The box's own max-height still applies.
    // A replaced element (a picture, an inline svg) keeps its height too: it overflows its container. (Yoga measures a
    // column flex item's basis at most the container's height: a 1×1 picture stretched to 100 px wide is 100 px tall in
    // a `height: 0` column, as in Chrome; WPT flex-minimum-height-flex-items-022.) So does a web island: its box stands in
    // for the component's root, an auto-height block whose content overflows a shorter parent (a whole-page island under
    // `<html class="h-screen">` was cut to one screen, the page not scrollable: whole-page-island-blank).
    if heightMode == .exactly { h = height } else if heightMode == .atMost, box.kind != .virtual, box.kind != .text, box.kind != .image,
                                                    !(box.hostedView is NNInlineSVGView), !(box.hostedView is NNWebIslandView) { h = min(h, height) }
    return YGSize(width: w, height: h)
}

/// Yoga baseline callback (flex `align-items: baseline`, `items-baseline`) of text boxes, form controls and inline-blocks
/// alone on their lines, from the border box's top: a text's first line's baseline (Yoga's default is the box's bottom
/// edge; a `<button>`'s text centered in it, NNTextView.contentRect), a control's text (NNBox.controlBaseline: a label
/// beside a field sits on the field's text, not on its bottom edge), and where an inline-block's line box puts the
/// line's baseline when it was last aligned (NNLineBox.point: an `align-middle` icon's line, not the icon's bottom).
let nnBaselineBox: YGBaselineFunc = { node, width, height in
    // Yoga aborts on a NaN baseline (a node measured without a width yet: the bottom edge, or 0)
    guard let ctx = YGNodeGetContext(node), width.isFinite, height.isFinite else { return height.isFinite ? height : 0 }
    let b = nnBaseline(Unmanaged<NNBox>.fromOpaque(ctx).takeUnretainedValue(), node, width, height)
    return b.isFinite ? b : height
}

private func nnBaseline(_ box: NNBox, _ node: YGNodeConstRef?, _ width: Float, _ height: Float) -> Float {
    let edge = { (e: YGEdge) in YGNodeLayoutGetPadding(node, e) + YGNodeLayoutGetBorder(node, e) }
    let content = CGFloat(width - edge(.left) - edge(.right))
    if let line = box.lineBox {
        // its own baseline: a text's last line as laid out now, else the last alignment's (before the first: Yoga's,
        // its first child's)
        let own = box.kind == .text ? box.text?.lastBaseline(width: content).map { CGFloat(edge(.top)) + $0 }
            : line.last?.baseline ?? CGFloat(nnChildBaseline(node) ?? height)
        guard let b = own else { return height }
        // its height as last aligned: a measure pass asks before laying it out (0 then: a middle-aligned icon's point off)
        if box.kind != .text, let last = line.last { return Float(line.point(baseline: last.baseline, rest: last.rest)) }
        return Float(line.point(baseline: b, rest: CGFloat(height) - b))
    }
    if let b = box.controlBaseline(height: CGFloat(height)) { return Float(b) }
    // a table: its first row's (NNTable.firstBaseline; a `display: table` flex item), else its bottom edge
    if box.kind == .table { return box.table?.firstBaseline(size: CGSize(width: CGFloat(width), height: CGFloat(height))).map(Float.init) ?? height }
    if box.kind == .container { return box.containedBaseline(top: edge(.top), width: content) ?? height } // size-contained (NNBox.containedBaseline)
    // a grid: its first row's item's (Grid §10.7; NNBox.gridBaseline), else its bottom edge
    if box.kind == .grid { return box.gridBaseline(width: CGFloat(width), height: CGFloat(height)).map(Float.init) ?? height }
    guard let text = box.text, let b = text.firstBaseline(width: content) else { return height }
    var top = edge(.top)
    if !box.isAnonymous, box.owner?.tag == "button" { // its text centered in the content box
        let room = height - top - edge(.bottom) - Float(text.measure(maxWidth: content).height)
        if room > 0 { top += room / 2 }
    }
    return top + Float(b)
}

/// The top of a node's first in-flow child `c`: in block flow (a column from the start) with a callback (a text, an
/// inline-block alone on its line) its margin edge after the node's top padding and border, not its last layout's top:
/// Yoga asks for baselines in measure passes, which do not place grandchildren (an `items-baseline` row with an icon alone
/// on an item's first line was 8 px too tall: css-inline §7). The Kotlin twin: nn_yoga.cpp firstChildTop.
private func nnFirstChildTop(_ node: YGNodeConstRef?, _ c: YGNodeRef?) -> Float {
    let m = YGNodeStyleGetMargin(c, .top)
    guard YGNodeHasBaselineFunc(c), m.unit == .point, YGNodeStyleGetFlexDirection(node) == .column,
          YGNodeStyleGetJustifyContent(node) == .flexStart else { return YGNodeLayoutGetTop(c) }
    return YGNodeLayoutGetPadding(node, .top) + YGNodeLayoutGetBorder(node, .top) + m.value
}

/// Yoga's baseline of a node without a callback (its first in-flow child's, from the child's top; nil without one).
func nnChildBaseline(_ node: YGNodeConstRef?) -> Float? {
    for i in 0..<YGNodeGetChildCount(node) {
        let c = YGNodeGetChild(node, i)
        guard YGNodeStyleGetPositionType(c) != .absolute else { continue }
        let own = YGNodeHasBaselineFunc(c) ? nnBaselineBox(c, YGNodeLayoutGetWidth(c), YGNodeLayoutGetHeight(c))
            : nnChildBaseline(c) ?? YGNodeLayoutGetHeight(c)
        let b = own + nnFirstChildTop(node, c)
        return b.isFinite ? b : nil
    }
    return nil
}

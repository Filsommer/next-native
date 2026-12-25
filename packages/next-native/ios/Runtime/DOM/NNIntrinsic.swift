// CSS sizing rules Yoga does not have: the min-content width behind `min-width: auto` of flex items (a flex item
// never shrinks below its longest word), vertical margin collapsing between block siblings, and the line box around
// an inline-block alone on its line.

import UIKit
import yoga

enum NNIntrinsic {
    /// Min-content width of a box's border box (hosted views count as compressible: 0; an image only with a percentage
    /// width or max-width, else its natural width: Sizing 3 §5.2.2).
    /// `ownWidth: false` ignores the box's own specified width (table cells: a column can be narrower than it); `ratio:
    /// false` its aspect-ratio's width (its content's alone: `ratioFloor`).
    /// A percentage (or a length mixing one) that a compressible replaced element's min-content resolves against 0.
    static func percentLimit(_ v: NNStyleValue?) -> Bool { if case .percent? = v { return true }; if case .list? = v { return true }; return false }

    static func minContentWidth(_ box: NNBox, ownWidth: Bool = true, ratio: Bool = true) -> CGFloat {
        let s = box.isAnonymous ? nil : box.animatedStyle ?? box.view.style ?? box.owner?.style
        let edges = horizontalEdges(s)
        // a compressible replaced element's px width under a percentage max-width: min(width, the max-width resolved
        // against 0) = 0 (Sizing 3 §5.2.2; next/image's `width=544` presentational width under preflight's `max-w-full`:
        // starter-blog's cards shrink with their flex line on the iPhone, as in Chrome)
        if box.kind == .image, ownWidth, s?[.width].number != nil, Self.percentLimit(s?[.maxWidth]) { return edges }
        // its specified width, in its box-sizing (a content-box one adds its padding and border)
        if ownWidth, let w = s?[.width].number { return CGFloat(w) + (s?[.boxSizing].keyword == "content-box" ? edges : 0) }
        // `width: max-content` contributes its max-content as its min-content too (Sizing 3 §5.2: a `w-max` item of a
        // min-content grid column makes it that wide, WPT grid-max-content-size-with-max-content-item)
        if ownWidth, s?[.width] == .keyword("max-content") { return maxContentWidth(box, ownWidth: false) }
        if !box.sizeContainment.isEmpty { return edges + containedWidth(s) } // sized as if empty in its width (or contain-intrinsic-width's)
        if ratio, let s, let w = ratioWidth(box, s, ownWidth: ownWidth) { return ratioFloor(box, s, w) }
        switch box.kind {
        case .text: // its atomic inlines are pieces of their own
            // a block that does not wrap has no break opportunity, around its atomic inlines either: each of its lines (one
            // per forced break) its text at max-content and its atomic inlines at their min-content contributions, the
            // widest (KaTeX's `.base`: `nowrap` + `width: min-content` over inline-tables, was its widest piece)
            if let text = box.text, !text.wraps {
                // (never laid out: nothing placed yet to move, a measurement sizes them first)
                if !text.atomicsSized, !box.items.isEmpty { _ = box.measureContent(maxWidth: .greatestFiniteMagnitude) }
                return text.nowrapWidth { contribution(box.items[$0], minContentWidth(box.items[$0])) } + edges
            }
            let atomics = box.items.map { contribution($0, minContentWidth($0)) }.max() ?? 0
            return max(box.text?.minContentWidth ?? 0, atomics) + edges
        case .grid: return (box.gridStyle.map { NNGridLayout.minContentWidth(style: $0, items: box.items.filter { !$0.isOutOfFlow }) } ?? 0) + edges
        case .image:
            // a compressible replaced element (a percentage width or max-width: Tailwind's preflight `max-width: 100%`)
            // contributes 0; another its natural width (a block <img> in a `width: min-content` box was 0 wide and not
            // drawn: WPT css-box/margin-trim/block-container-replaced-block*, wpt-remeasure-2 §3)
            let compressible = [s?[.width], s?[.maxWidth]].contains { Self.percentLimit($0) }
            // (through its ratio from a px height: `h-[100px] w-max` of a 200 × 200 picture is 100, WPT intrinsic-size-022;
            // or a definite percentage height: WPT intrinsic-percent-replaced-026)
            return compressible ? edges : box.measureContent(maxWidth: .greatestFiniteMagnitude, height: pictureHeight(box, s)).width + edges
        // a form control: its intrinsic width (the content size suggestion of a checkbox, a select, a text field: Kotlin's
        // CONTROL; 0 shrank a checkbox beside a text to 5.67 px, Chrome 13)
        case .hosted where box.hostedView is NNFormControl:
            // A field sized against its parent contributes only its edges to that parent's minimum
            // (Sizing 3 §5.2.2). Keep the intrinsic suggestion for the field itself and for auto widths.
            if box.owner?.platformLook != nil, Self.percentLimit(s?[.width]) { return edges }
            if ownWidth, case .percent? = s?[.width], let el = box.owner {
                if el.tag == "textarea" || el.tag == "select" { return edges }
                if el.tag == "input" {
                    switch NNFormControl.inputType(el) {
                    case "text", "search", "tel", "url", "email", "password", "number", "file", "range": return edges
                    default: break
                    }
                }
            }
            return box.measureContent(maxWidth: .greatestFiniteMagnitude).width + edges
        case .hosted, .virtual, .tablePart: return edges
        case .table: return (box.table?.minContentWidth ?? 0) + edges
        case .container:
            let row = s.map { ($0.display == "flex" || $0.display == "inline-flex") && !($0[.flexDirection].keyword ?? "row").hasPrefix("column")
                && $0[.flexWrap].keyword == "nowrap" } ?? false
            let widths = box.items.filter { !$0.isOutOfFlow || $0.floatSide != nil }.map { fixedFlexSize($0, contribution($0, minContentWidth($0)), in: s) } // absolute boxes take no room (floats do)
            let gap = CGFloat(s?[.columnGap].number ?? 0) * CGFloat(max(widths.count - 1, 0))
            return max(row ? widths.reduce(0, +) + gap : widths.max() ?? 0, legendWidth(box, { minContentWidth($0, ownWidth: $1) })) + edges
        }
    }

    /// A non-replaced box with an aspect-ratio, an auto width and a px height: both its intrinsic widths are the width the
    /// ratio transfers from that height after its px min-/max-height, in its box-sizing box (Sizing 4 §5.1; WPT
    /// intrinsic-size-013: a `height: 25px; aspect-ratio: 4/1` child makes its `width: max-content` parent 100 wide). Its
    /// border box; nil otherwise. `ownWidth: false` (its own width ignored: a flex item's content size suggestion,
    /// Flexbox §4.5) whatever its width: a `w-[100px] h-[100px] aspect-square` item in a 0 px row keeps 100, not its
    /// empty content's 0 (WPT flex-aspect-ratio-054). A percentage width (or one mixing % and px) is cyclic in a
    /// contribution and behaves as auto there (Sizing 3 §5.2.1): a `w-1/2 h-[100px] aspect-square` item makes its
    /// `w-min` grid 100 wide, as in Chrome (it was 0: WPT grid-aspect-ratio-025).
    private static func ratioWidth(_ box: NNBox, _ s: NNComputedStyle?, ownWidth: Bool = true) -> CGFloat? {
        guard box.kind == .container || box.kind == .text, let s, !ownWidth || s[.width] == .keyword("auto") || NNDocument.isPercentLength(s[.width]),
              let r = s[.aspectRatio].number, r > 0,
              // (a percentage of a definite height too: `h-full aspect-square` in a `h-[100px]` chain, WPT intrinsic-size-006)
              let h = s[.height].number ?? definitePercentHeight(box, s[.height]), let b = ratioBasisHeight(s, h) else { return nil }
        return CGFloat(b * r) + (s[.boxSizing].keyword == "content-box" ? horizontalEdges(s) : 0)
    }

    /// The ratio's width `w` floored by the box's automatic minimum, its content's min-content width capped by its px
    /// max-width (Sizing 4 §5.1: a non-scroll-container's `min-width: auto`; WPT block-aspect-ratio-056: a `height:
    /// 100px; aspect-ratio: 1/2` box over a 100 px child makes its `w-fit` parent 100 wide, not 50).
    private static func ratioFloor(_ box: NNBox, _ s: NNComputedStyle, _ w: CGFloat) -> CGFloat {
        guard s[.minWidth] == .keyword("auto"), !s.isScrollContainer else { return w }
        var floor = minContentWidth(box, ownWidth: false, ratio: false)
        if let m = s[.maxWidth].number { floor = min(floor, CGFloat(m) + (s[.boxSizing].keyword == "content-box" ? horizontalEdges(s) : 0)) }
        return max(w, floor)
    }

    /// A picture's definite height for its ratio: a px height, or a percentage of a definite container height
    /// (`definitePercentHeight`); nil otherwise.
    /// An auto height between a definite min- or max-height is the natural height clamped by them: they transfer to the
    /// width through the ratio too (Sizing 4 §5.1; WPT image-nested-within-definite-column-flexbox: `min-height: 100%` of
    /// 100 px over a 1 × 1 picture makes it, and its `width: min-content` column, 100 wide).
    private static func pictureHeight(_ box: NNBox, _ s: NNComputedStyle?) -> CGFloat? {
        guard let s else { return nil }
        func px(_ v: NNStyleValue) -> Double? { v.number ?? definitePercentHeight(box, v) }
        let lo = px(s[.minHeight]), hi = px(s[.maxHeight])
        guard var h = px(s[.height]) ?? (lo != nil || hi != nil ? Double(box.measureContent(maxWidth: .greatestFiniteMagnitude).height) : nil) else { return nil }
        if let hi { h = min(h, hi) }
        if let lo { h = max(h, lo) }
        return CGFloat(h)
    }

    /// A fieldset's rendered legend (NNBox.isLegend: out of its content's flow) at its intrinsic margin width: the
    /// fieldset is at least that wide, as Blink's fieldset min/max sizes (HTML §15.3.13); 0 without one.
    private static func legendWidth(_ box: NNBox, _ width: (NNBox, Bool) -> CGFloat) -> CGFloat {
        // on whole px: Yoga rounds the fieldset to the device-pixel grid, so a fractional share left the legend a hair short
        // and its last word wrapped (Android's run: 175.46 laid out at 195.33 − 20)
        box.items.first(where: \.isLegend).map { (width($0, true) + horizontalMargins($0) - 0.001).rounded(.up) } ?? 0
    }

    /// The content width of a box with size or inline-size containment: `contain-intrinsic-width` (CSS Sizing 4 §5.1).
    static func containedWidth(_ s: NNComputedStyle?) -> CGFloat { CGFloat(s?[.containIntrinsicWidth].number ?? 0) }

    /// Max-content width of a box's border box (CSS Sizing 3 §5.1): its content laid out without a width (a text's
    /// widest line, a picture's natural width, a flex row's items side by side). `ownWidth: false` ignores the box's
    /// own specified width.
    static func maxContentWidth(_ box: NNBox, ownWidth: Bool = true) -> CGFloat {
        let s = box.isAnonymous ? nil : box.animatedStyle ?? box.view.style ?? box.owner?.style
        let edges = horizontalEdges(s)
        if ownWidth, let w = s?[.width].number { return CGFloat(w) + (s?[.boxSizing].keyword == "content-box" ? edges : 0) }
        if ownWidth, s?[.width] == .keyword("min-content") { return minContentWidth(box, ownWidth: false) } // (and `w-min` its min-content as its max-content)
        if !box.sizeContainment.isEmpty { return edges + containedWidth(s) }
        if let s, let w = ratioWidth(box, s, ownWidth: ownWidth) { return ratioFloor(box, s, w) }
        switch box.kind {
        case .container:
            let row = s.map { ($0.display == "flex" || $0.display == "inline-flex") && !($0[.flexDirection].keyword ?? "row").hasPrefix("column") } ?? false
            let items = box.items.filter { !$0.isOutOfFlow }
            let widths = items.map { fixedFlexSize($0, contribution($0, maxContentWidth($0)), in: row ? s : nil) }
            if !row, let s, let columns = wrappedColumns(s, items, widths) { return columns + edges }
            let gap = CGFloat(s?[.columnGap].number ?? 0) * CGFloat(max(widths.count - 1, 0))
            return max(row ? widths.reduce(0, +) + gap : max(widths.max() ?? 0, floatRows(box)), legendWidth(box, maxContentWidth)) + edges
        case .tablePart: return edges
        case .image: return box.measureContent(maxWidth: .greatestFiniteMagnitude, height: pictureHeight(box, s)).width + edges
        default: return box.measureContent(maxWidth: .greatestFiniteMagnitude).width + edges
        }
    }

    /// A block container's floats side by side at their max-content margin widths (CSS 2.1 §10.3.5; Blink's block
    /// min/max sizes): a row runs until an in-flow box or a float that clears. The float pass's spacer counts them only
    /// in a content-sized root; a percentage-width flex item holding floats needs them too (WPT col-wrap-015).
    private static func floatRows(_ box: NNBox) -> CGFloat {
        var run: CGFloat = 0, widest: CGFloat = 0
        for item in box.items where item !== box.floatSpacer {
            if item.floatSide != nil {
                if (item.owner?.style?[.clear].keyword ?? "none") != "none" { run = 0 }
                run += maxContentWidth(item) + horizontalMargins(item)
                widest = max(widest, run)
            } else if !item.isOutOfFlow { run = 0 }
        }
        return widest
    }

    /// A column-wrap flex container's max-content width (Flexbox §9.9.1): its items broken into columns by its px height
    /// (each item's hypothetical height: a px flex-basis or height clamped by px min/max-heights, else its last laid-out
    /// height), the columns' widest items and the column gaps summed (`w-max flex-col flex-wrap h-[100px]` of three
    /// 40 px items was one column wide). nil when it is not one, or its height is not a px length.
    private static func wrappedColumns(_ s: NNComputedStyle, _ items: [NNBox], _ widths: [CGFloat]) -> CGFloat? {
        guard s.display == "flex" || s.display == "inline-flex", s[.flexWrap].keyword != "nowrap", let height = s[.height].number else { return nil }
        let px = { (st: NNComputedStyle?, p: NNProp) in st?[p].number.map { CGFloat($0) } }
        let vertical = { (st: NNComputedStyle?) in [NNProp.paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth].reduce(CGFloat(0)) { $0 + (px(st, $1) ?? 0) } }
        let limit = CGFloat(height) - (s[.boxSizing].keyword == "content-box" ? 0 : vertical(s))
        let rowGap = px(s, .rowGap) ?? 0
        var total: CGFloat = 0, columns = 0, used: CGFloat = 0, widest: CGFloat = 0, open = false
        for (item, width) in zip(items, widths) {
            let st = item.isAnonymous ? nil : item.animatedStyle ?? item.owner?.style
            var h = px(st, .flexBasis) ?? px(st, .height).map { $0 + (st?[.boxSizing].keyword == "content-box" ? vertical(st) : 0) }
                ?? (item.layoutFrame.isNull ? 0 : item.layoutFrame.height)
            if let m = px(st, .maxHeight) { h = min(h, m) }
            if let m = px(st, .minHeight) { h = max(h, m) }
            h += (px(st, .marginTop) ?? 0) + (px(st, .marginBottom) ?? 0)
            if open, used + rowGap + h > limit { total += widest; columns += 1; used = 0; widest = 0; open = false }
            used += (open ? rowGap : 0) + h; widest = max(widest, width); open = true
        }
        if open { total += widest; columns += 1 }
        return total + CGFloat(s[.columnGap].number ?? 0) * CGFloat(max(columns - 1, 0))
    }

    /// `width`/`min-width`/`max-width: min-content | max-content` and `min-width: fit-content` (CSS Sizing 3 §3.2, §5.3;
    /// Yoga has none): the box's intrinsic widths from its synced content, set on its node in its box-sizing box after
    /// each sync; with a preferred aspect ratio (a picture's, `aspect-ratio`) and a definite height, the width the ratio
    /// gives it (Sizing 4 §5.1). `width: fit-content` stays shrink-to-fit by alignment (NNDocument.placement).
    static func hasSizingKeyword(_ s: NNComputedStyle) -> Bool {
        isIntrinsic(s[.width]) || isIntrinsic(s[.minWidth]) || isIntrinsic(s[.maxWidth]) || s[.minWidth] == .keyword("fit-content")
    }

    private static func isIntrinsic(_ v: NNStyleValue) -> Bool {
        v == .keyword("min-content") || v == .keyword("max-content")
    }

    static func applySizingKeywords(_ box: NNBox, _ s: NNComputedStyle) {
        let inset = s[.boxSizing].keyword == "content-box" ? horizontalEdges(s) : 0 // border box -> its box-sizing box
        // a ratio and a definite height: both intrinsic widths are the width it transfers (a picture's natural ratio)
        var transferred: CGFloat?
        if box.kind == .image || box.kind == .hosted {
            // (a px height, or a percentage of a definite one: a viewBox svg's `h-full min-w-max` in a 100 px box is 100
            // wide, WPT replaced-aspect-ratio-stretch-fit-003; it was the 300 px default width)
            let h = s[.height].number.map { CGFloat($0) } ?? (NNDocument.isPercent(s[.height]) ? pictureHeight(box, s) : nil)
            if let h { transferred = box.measureContent(maxWidth: .greatestFiniteMagnitude, height: h).width + horizontalEdges(s) - inset }
        } else if let h = s[.height].number, let r = s[.aspectRatio].number, r > 0, let b = ratioBasisHeight(s, h) {
            // (the height min-/max-height leave: WPT block-aspect-ratio-032's `width: min-content; height: 300px; max-height: 25px`)
            transferred = CGFloat(b * r)
        }
        var minC: CGFloat?, maxC: CGFloat?
        func lo() -> CGFloat { if minC == nil { minC = transferred.map { $0 + inset } ?? minContentWidth(box, ownWidth: false) }; return minC! }
        func hi() -> CGFloat { if maxC == nil { maxC = transferred.map { $0 + inset } ?? maxContentWidth(box, ownWidth: false) }; return max(maxC!, lo()) }
        func px(_ v: NNStyleValue) -> Float? {
            switch v {
            case .keyword("min-content"): return Float(lo() - inset)
            case .keyword("max-content"): return Float(hi() - inset)
            default: return nil
            }
        }
        if let w = px(s[.width]) { YGNodeStyleSetWidth(box.yoga, max(w, 0)) }
        // `min-width: fit-content` (`min-w-fit`): its max-content (the available width that would cap it is not known here)
        if let w = s[.minWidth] == .keyword("fit-content") ? Float(hi() - inset) : px(s[.minWidth]) { YGNodeStyleSetMinWidth(box.yoga, max(w, 0)) }
        if let w = px(s[.maxWidth]) { YGNodeStyleSetMaxWidth(box.yoga, max(w, 0)) }
    }

    /// An item's intrinsic size contribution (CSS Sizing 3 §5.1): its min- or max-content border box `size` clamped by
    /// its px max-width and min-width (in its box-sizing), plus its margins. A `flex-1 max-w-[100px]` item over 500 px of
    /// content gave its content-sized row a 550 px minimum (Chrome 150). A table is never narrower than its min-content
    /// (CSS Tables 3 §3.9.3: a `max-width: 50px` table over a 200 px cell is 200 wide, so is its `min-content` parent).
    static func contribution(_ item: NNBox, _ size: CGFloat) -> CGFloat {
        let s = item.isAnonymous ? nil : item.animatedStyle ?? item.view.style ?? item.owner?.style
        let extra = s?[.boxSizing].keyword == "content-box" ? horizontalEdges(s) : 0
        var w = size
        if let m = s?[.maxWidth].number { w = min(w, CGFloat(m) + extra) } else if let m = s.flatMap({ keywordWidth(item, $0[.maxWidth]) }) { w = min(w, m) }
        if let m = s?[.minWidth].number { w = max(w, CGFloat(m) + extra) } else if let m = s.flatMap({ keywordWidth(item, $0[.minWidth]) }) { w = max(w, m) }
        if item.kind == .table, w < size { w = max(w, minContentWidth(item)) }
        return w + horizontalMargins(item)
    }

    /// A `min-width` / `max-width` of `min-content`, `max-content` or `fit-content` as the item's border box (its content's
    /// intrinsic width, its own width ignored; fit-content as max-content, as `applySizingKeywords` sets it): it clamps the
    /// item's contributions too (CSS Sizing 3 §5.1; WPT flex-item-content-is-min-width-max-content: a `min-w-max` child
    /// keeps its flex item at its 100 px line in a 0 px row, it was 20); nil for other values.
    private static func keywordWidth(_ item: NNBox, _ v: NNStyleValue) -> CGFloat? {
        switch v {
        case .keyword("min-content"): return minContentWidth(item, ownWidth: false)
        case .keyword("max-content"), .keyword("fit-content"): return maxContentWidth(item, ownWidth: false)
        default: return nil
        }
    }

    /// A row flex item that neither grows nor shrinks is its px flex basis wide whatever its content (Flexbox §9.9.1: its
    /// contribution is at most and at least its flex base size), clamped by its px min-/max-width or its automatic minimum, plus its margins
    /// (WPT gap-019: two `flex: 0 0 10px` items 80 px apart in a `width: max-content` wrapping row are 100 wide). One that
    /// grows but does not shrink contributes at least its basis (so clamped): Chrome 158, min- and max-content alike (a
    /// `w-max` or `w-min` row over an empty `flex: 1 0 100px` item is 100 wide; it was 0, and a 20 px sibling of a `flex: 1
    /// 0 80px` item was squeezed to 0 in a 20 px row). `c` otherwise. `container`: the row's style (nil: not a row flex container).
    private static func fixedFlexSize(_ item: NNBox, _ c: CGFloat, in container: NNComputedStyle?) -> CGFloat {
        guard let cs = container, cs.display == "flex" || cs.display == "inline-flex", !(cs[.flexDirection].keyword ?? "row").hasPrefix("column"),
              let s = item.isAnonymous ? nil : item.animatedStyle ?? item.view.style ?? item.owner?.style, !item.isOutOfFlow,
              let basis = s[.flexBasis].number else { return c }
        // (Flexbox §9.9.1 as Chrome: an item that cannot grow contributes at most its flex base size, one that cannot
        // shrink at least it: a `flex: 0 1 100px` item over 200 px makes an absolute `flex` row 100 wide, WPT
        // css-flexbox/intrinsic-size/row-004)
        let grows = (s[.flexGrow].number ?? 0) != 0, shrinks = (s[.flexShrink].number ?? 1) != 0
        guard !grows || !shrinks else { return c }
        let size = contribution(item, CGFloat(basis) + (s[.boxSizing].keyword == "content-box" ? horizontalEdges(s) : 0))
        if grows { return max(c, size) }
        let capped = shrinks ? min(c, size) : size
        // its automatic minimum still floors it (WPT intrinsic-size/row-006: `flex: 0 0 0px` over 80 px of content and
        // 10 px borders contributes 100)
        guard s[.minWidth] == .keyword("auto"), !s.isScrollContainer else { return capped }
        return max(capped, contribution(item, minContentWidth(item)))
    }

    /// Horizontal padding and border (px).
    static func horizontalEdges(_ s: NNComputedStyle?) -> CGFloat {
        func px(_ p: NNProp) -> CGFloat { CGFloat(s?[p].number ?? 0) }
        return px(.paddingLeft) + px(.paddingRight) + px(.borderLeftWidth) + px(.borderRightWidth)
    }

    /// Vertical padding and border (px).
    static func verticalEdges(_ s: NNComputedStyle?) -> CGFloat {
        func px(_ p: NNProp) -> CGFloat { CGFloat(s?[p].number ?? 0) }
        return px(.paddingTop) + px(.paddingBottom) + px(.borderTopWidth) + px(.borderBottomWidth)
    }

    /// An item's horizontal margins in its intrinsic size contribution: px, a percentage as 0 (cyclic: CSS Sizing 3
    /// §5.2.1), `calc(% + px)` as its px part (WPT calc-margins-table-caption: 100 px of `calc(10% + 100px)`).
    static func horizontalMargins(_ item: NNBox) -> CGFloat {
        let m = item.isAnonymous ? nil : item.animatedStyle ?? item.owner?.style
        func px(_ p: NNProp) -> Double { guard let v = m?[p] else { return 0 }; if case .list = v { return NNEnvLength.resolve(v, basis: 0) ?? 0 }; return v.number ?? 0 }
        return CGFloat(px(.marginLeft) + px(.marginRight))
    }

    /// A flex item's automatic minimum width (`min-width: auto`, CSS Flexbox §4.5): its content's min-content width, or
    /// the smaller of that and its specified width (a `w-40` card in an overflowing row shrinks to its content, as in
    /// Chrome; it was held at 160). Replaced elements, hosted views and grids keep their specified width (their content size
    /// suggestion is their natural size, not known here). An item that does not shrink (`shrink-0`: a carousel's cards)
    /// never goes below its width, so its content is not walked. A percentage width is a specified width too (a `w-full`
    /// item over a `truncate` title is as wide as its row, not as its title): against `containerWidth`, the flex
    /// container's content width from the last layout (nil before it: the content's minimum; NNDocument resolves it
    /// again after the layout). The result is Yoga's min-width, in the box's box-sizing (a content-box item's padding
    /// and border are not counted twice).
    /// Whether a flex item can go below its width (its automatic minimum matters): an item that does not shrink keeps its
    /// width only when that width is its basis (`flex: 0 0 0%` does go below it).
    static func shrinks(_ s: NNComputedStyle) -> Bool {
        s[.flexShrink].number != 0 || !(s[.flexBasis] == .keyword("auto") || s[.flexBasis] == .keyword("content"))
    }

    static func autoMinWidth(_ box: NNBox, containerWidth: CGFloat? = nil) -> CGFloat {
        let s = box.isAnonymous ? nil : box.animatedStyle ?? box.view.style ?? box.owner?.style
        let contentBox = s?[.boxSizing].keyword == "content-box", edges = horizontalEdges(s)
        var specified: CGFloat?
        switch s?[.width] {
        case .number(let w)?: specified = CGFloat(w)
        case .percent(let p)?: specified = containerWidth.map { CGFloat(p) / 100 * $0 }
        case .list?: specified = containerWidth.flatMap { w in s.flatMap { NNEnvLength.resolve($0[.width], basis: Double(w)) }.map { CGFloat($0) } } // calc(% + px)
        default: break
        }
        var minimum: CGFloat
        let shrinks = s.map(Self.shrinks) ?? true
        if box.kind == .image, let n = (box.view as? NNImageView)?.layoutSize, n.width > 0, n.height > 0, shrinks {
            // a picture's content size suggestion: its natural width (through its ratio from a definite height: an
            // `h-6 w-auto` logo), capped by a definite max-width (`max-w-full`: against the container), and at most its
            // specified width (Flexbox §4.5); a percentage max-width before the container is laid out: none yet
            // (or from the height a single-line row of definite height stretches it to: WPT flex-minimum-width-flex-items-013)
            // (the height, specified or natural, clamped by a px min- and max-height first: Flexbox §4.5 converts the
            // suggestions through the ratio "by any definite min and max cross sizes": `height: 60px; max-height: 30px`
            // is 30 wide, WPT flexbox-min-width-auto-002c)
            // (through its preferred ratio, `aspect-ratio`'s over the natural one (Sizing 4 §5.1): `height: 50px;
            // aspect-ratio: 1/1` on a 20 × 50 picture is 50 wide, WPT flex-aspect-ratio-055; without a definite height
            // the natural width)
            let ratio = s?[.aspectRatio].number.flatMap { $0 > 0 ? CGFloat($0) : nil } ?? n.width / n.height
            var height = s?[.height].number.map { CGFloat($0) - (contentBox ? 0 : verticalEdges(s)) } ?? s.flatMap { stretchedContentHeight(box, $0) }.map { CGFloat($0) } ?? n.width / ratio
            if let m = s?[.maxHeight].number { height = min(height, CGFloat(m) - (contentBox ? 0 : verticalEdges(s))) }
            if let m = s?[.minHeight].number { height = max(height, CGFloat(m) - (contentBox ? 0 : verticalEdges(s))) }
            var suggestion = max(0, height) * ratio
            switch s?[.maxWidth] {
            case .number(let m)?: suggestion = min(suggestion, CGFloat(m) - (contentBox ? 0 : edges))
            case .percent(let p)?: suggestion = containerWidth.map { min(suggestion, CGFloat(p) / 100 * $0 - (contentBox ? 0 : edges)) } ?? 0
            default: break
            }
            minimum = min(max(0, suggestion) + edges, specified.map { $0 + (contentBox ? edges : 0) } ?? .greatestFiniteMagnitude)
        } else if let w = specified, box.kind == .container || box.kind == .text || box.hostedView is NNWebIslandView,
                  shrinks || NNDocument.isPercentLength(s?[.width] ?? .keyword("auto")) {
            // (an item that does not shrink keeps a px width as its minimum without walking its content; a percentage
            // width is the content-based minimum's specified size suggestion too (Flexbox 4.5), never alone: it is of the
            // container, which a shrink-to-fit row sizes from its items: three `w-1/2 shrink-0` boxes in a `min-w-[60px]`
            // float were 45 px each, the row 90, as each minimum took half the row's last width; Chrome 157 30 / 60,
            // Yoga's percent_of_min_main_multiple)
            // (a web island stands in for its root, a block: `w-full` content is `width: 100%` (NNWebIslandView.adjust)
            // and its content size suggestion is its min-content, which the page does not report: none, as before;
            // its specified size, the row's width, kept it from shrinking: a box beside it overflowed the row)
            minimum = min(w + (contentBox ? edges : 0), minContentWidth(box, ownWidth: false))
        } else if let w = specified, case .percent? = s?[.width] { // replaced and other leaves: as with a px width
            minimum = w + (contentBox ? edges : 0)
            // a form field's content size suggestion is its intrinsic width (Flexbox §4.5): a `w-full` date field in a
            // row shrinks down to it, as Chrome's (native-inputs §5; it kept the whole row)
            if box.kind == .hosted, ["input", "select", "textarea"].contains(box.owner?.tag ?? "") {
                minimum = min(minimum, box.measureContent(maxWidth: .greatestFiniteMagnitude).width + edges)
            }
        } else {
            minimum = minContentWidth(box, ownWidth: box.kind != .table)
        }
        // a non-replaced item with an aspect-ratio, an auto width and a px height: its min-content width is the width the
        // ratio transfers from that height (Sizing 4 §5.1, Flexbox §4.5): an `h-10 aspect-square` item of an overflowing
        // row stays 40 × 40, as in Chrome (it shrank)
        // (or a percentage of a definite container height: WPT flex-aspect-ratio-047)
        // The height is clamped by a px min- and max-height first, and a px min-height alone transfers too (WPT
        // flex-aspect-ratio-025: an 8/1 item with `min-height: 25px`, or `height: 100px; max-height: 25px`, is 200 wide)
        if box.kind == .container || box.kind == .text, s?[.width] == .keyword("auto"), let s, let r = s[.aspectRatio].number, r > 0,
           let h = ratioBasisHeight(s, s[.height].number ?? definitePercentHeight(box, s[.height])) {
            minimum = max(minimum, CGFloat(h * r) + (contentBox ? edges : 0))
        }
        // "In all cases, the size is clamped by the maximum main size if it's definite" (Flexbox §4.5): a `max-width: 50px`
        // item over 80 px of content shrinks to 50 (WPT flexbox-min-width-auto-001)
        var maxWidth: CGFloat?
        switch s?[.maxWidth] {
        case .number(let m)?: maxWidth = CGFloat(m)
        case .percent(let p)?: maxWidth = containerWidth.map { CGFloat(p) / 100 * $0 }
        default: maxWidth = nil
        }
        // (and by the maximum a ratio transfers from a px max-height to an auto width, Sizing 4 §5.1: a `max-h-[50px]
        // aspect-[2/1]` item over 200 px of content is 100 wide; WPT flex-aspect-ratio-039); not when a definite-height
        // row stretches it: its width is then the ratio-dependent side, whose automatic minimum is its min-content capped
        // by its own max-width only (Sizing 4 §5.2: Chrome keeps that item 200 × 50 in an 80 px row)
        if let s, stretchedContentHeight(box, s) == nil, let t = transferredMaxWidth(box, s) { maxWidth = min(maxWidth ?? t, t) }
        if let m = maxWidth { minimum = min(minimum, m + (contentBox ? edges : 0)) }
        // but a table is never narrower than its min-content (CSS Tables 3 §3.9.3, as in `contribution`): a `max-width:
        // 50px` table over a 200 px cell in a row is 200 wide (Chrome), it was 50
        // (its content's: its specified width is its preferred size, not another minimum: WPT table-as-item-specified-width)
        if box.kind == .table { minimum = max(minimum, minContentWidth(box, ownWidth: false)) }
        return contentBox ? max(0, minimum - edges) : minimum
    }

    /// The maximum width a non-replaced box's aspect-ratio transfers from its px max-height (Sizing 4 §5.1: min and max
    /// sizes in one axis transfer through the ratio to an auto size in the other), in its box-sizing box; nil without one
    /// (a px or percentage width, an auto height not, no ratio). NNYoga.apply sets it as the node's max-width.
    static func transferredMaxWidth(_ box: NNBox, _ s: NNComputedStyle) -> CGFloat? {
        guard box.kind == .container || box.kind == .text, s[.width] == .keyword("auto"), s[.height] == .keyword("auto"),
              let r = s[.aspectRatio].number, r > 0, let m = s[.maxHeight].number else { return nil }
        return CGFloat(max(m, s[.minHeight].number ?? 0) * r)
    }

    /// The content-box height of a flex item with an auto height that a single-line row container of px height stretches
    /// (Flexbox §9.4 step 11; definite then, §9.8): the container's content height less the item's px margins, padding
    /// and border, clamped by its px min- and max-height; nil otherwise.
    static func stretchedContentHeight(_ box: NNBox, _ s: NNComputedStyle) -> Double? {
        guard s[.height] == .keyword("auto"), s[.marginTop] != .keyword("auto"), s[.marginBottom] != .keyword("auto"),
              let ps = box.parentBox?.animatedStyle ?? box.owner?.parent?.style, ps.display == "flex" || ps.display == "inline-flex",
              !(ps[.flexDirection].keyword ?? "row").hasPrefix("column"), ps[.flexWrap].keyword ?? "nowrap" == "nowrap",
              // (a px height, or a percentage of a definite one: definite too, Flexbox §9.8; WPT
              // flexbox-definite-cross-size-constrained-percentage: a 60 × 60 picture in a `height: 50%` row of 50 px is 25 × 25)
              var h = ps[.height].number ?? box.parentBox.flatMap({ definitePercentHeight($0, ps[.height]) }) else { return nil }
        let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? ps[.alignItems].keyword ?? "normal"
        guard align == "stretch" || align == "normal" else { return nil }
        let vertical = { (st: NNComputedStyle) in [NNProp.paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth].reduce(0.0) { $0 + (st[$1].number ?? 0) } }
        if ps[.boxSizing].keyword != "content-box" { h -= vertical(ps) }
        h -= (s[.marginTop].number ?? 0) + (s[.marginBottom].number ?? 0)
        let edges = s[.boxSizing].keyword == "content-box" ? 0 : vertical(s) // min/max-height in the box-sizing box
        if let m = s[.maxHeight].number { h = min(h, m + edges) }
        if let m = s[.minHeight].number { h = max(h, m + edges) }
        return max(0, h - vertical(s))
    }

    /// The block size a ratio transfers to the inline axis (Sizing 4 §5.1): `height` (px, nil: auto) clamped by a px
    /// min- and max-height; a px min-height when the height is auto; nil when nothing is definite.
    static func ratioBasisHeight(_ s: NNComputedStyle, _ height: Double?) -> Double? {
        let lo = s[.minHeight].number, hi = s[.maxHeight].number
        guard var h = height ?? lo else { return nil }
        if let hi { h = min(h, hi) }
        if let lo { h = max(h, lo) }
        return h
    }

    /// A percentage height as px against the box's container (its parent element) when that container's height is a px
    /// length or the stretched height of a row flex item (`stretchedContentHeight`), nil otherwise: of its content box (a
    /// border-box height less its vertical padding and border).
    static func definitePercentHeight(_ box: NNBox, _ v: NNStyleValue?) -> Double? {
        // (the parent element's style: a flex item's minimum is set before its container's box holds it)
        guard case .percent(let p)? = v, let ps = box.parentBox?.animatedStyle ?? box.owner?.parent?.style else { return nil }
        // (a flex item stretched to a definite height: its content height, Flexbox §9.8)
        // (a percentage of a definite percentage height: that one resolved first, CSS 2.1 §10.5)
        if case .percent = ps[.height], let parent = box.parentBox, var h = definitePercentHeight(parent, ps[.height]) {
            if ps[.boxSizing].keyword != "content-box" { for q: NNProp in [.paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth] { h -= ps[q].number ?? 0 } }
            return p / 100 * max(h, 0)
        }
        let ratioHeight = (box.parentBox?.owner ?? box.owner?.parent).flatMap { ratioGivenHeight($0, ps) }
        guard var h = ps[.height].number ?? ratioHeight else { return box.parentBox.flatMap { stretchedContentHeight($0, ps) }.map { p / 100 * $0 } }
        if ps[.boxSizing].keyword != "content-box" {
            for q: NNProp in [.paddingTop, .paddingBottom, .borderTopWidth, .borderBottomWidth] { h -= ps[q].number ?? 0 }
        }
        return p / 100 * max(h, 0)
    }

    /// The height (its box-sizing box) the aspect-ratio of `el` (style `s`) gives its auto height from a px width, definite
    /// before any layout (Sizing 4 §5.1: `w-[200px] aspect-[2/1]` over `h-full` boxes, WPT intrinsic-percent-replaced-016),
    /// both within px limits. nil where only the layout knows it: a limit of another kind (`max-w-full`), a flex or grid
    /// item that may be flexed or stretched (NNDocument.isDefiniteHeight, stretchedContentHeight), a table or inline box
    /// (none).
    static func ratioGivenHeight(_ el: NNElement, _ s: NNComputedStyle) -> Double? {
        guard s[.height] == .keyword("auto"), let r = s[.aspectRatio].number, r > 0, var w = s[.width].number,
              s.display != "inline", !s.display.hasPrefix("table") else { return nil }
        for p: NNProp in [.minWidth, .maxWidth, .minHeight, .maxHeight] where s[p].number == nil && s[p] != .keyword("auto") && s[p] != .keyword("none") { return nil }
        if s[.position] != .keyword("absolute"), s[.position] != .keyword("fixed") {
            var parent = el.parent
            while let p = parent, p.style?.display == "contents" { parent = p.parent }
            if let ps = parent?.style {
                let align = s[.alignSelf].keyword.flatMap { $0 == "auto" ? nil : $0 } ?? ps[.alignItems].keyword ?? "normal"
                // (grid `normal` is start for a ratio box, Grid §6.2; a flex row's stretches it)
                if ps.display == "grid" || ps.display == "inline-grid", align == "stretch" { return nil }
                if ps.display == "flex" || ps.display == "inline-flex", align == "stretch" || align == "normal" || (s[.flexGrow].number ?? 0) != 0
                    || (s[.flexShrink].number ?? 1) != 0 || s[.flexBasis] != .keyword("auto") || (ps[.flexDirection].keyword ?? "row").hasPrefix("column") { return nil }
            }
        }
        if let hi = s[.maxWidth].number { w = min(w, hi) }
        if let lo = s[.minWidth].number { w = max(w, lo) }
        if s[.boxSizing].keyword != "content-box" { w = max(w, Double(horizontalEdges(s))) }
        var h = w / r
        if let hi = s[.maxHeight].number { h = min(h, hi) }
        if let lo = s[.minHeight].number { h = max(h, lo) }
        return h
    }

    /// The automatic minimum width of a box whose width its aspect-ratio gives (an auto width, a px height; Sizing 4
    /// §5.1): a non-replaced block-level, absolutely positioned, floating or inline-block box with `min-width: auto` and
    /// visible overflow is never narrower than its min-content (capped by its px max-width); its node's min-width, set
    /// after each sync (WPT block-aspect-ratio-056: a 1/2 box 100 px tall over a 100 px wide child is 100 × 100).
    /// Flex and grid items have their own minimums. So is one of an intrinsic width keyword (`w-min`, `w-max`, `w-fit`):
    /// the ratio's width is its min- and max-content width there (applySizingKeywords), floored by the same minimum (WPT
    /// intrinsic-size-010: `height: 25px; width: min-content; aspect-ratio: 1` over a 100 px child is 100 wide, it was 25).
    static func applyRatioMinWidth(_ box: NNBox, _ s: NNComputedStyle, _ place: NNYoga.Placement) {
        guard box.kind == .container || box.kind == .text, !place.flexOrGridItem, !s.clips, s[.minWidth] == .keyword("auto"),
              s[.width] == .keyword("auto") || NNYoga.intrinsicSize(s[.width]), (s[.aspectRatio].number ?? 0) > 0, s[.height].number != nil else { return }
        // (its content's min-content, not the ratio's width, which is its preferred width already: a percentage max-width
        // under the ratio's width still caps it, `h-[100px] aspect-[2/1] max-w-[50%]` in a `w-max` box is 100 wide, as in
        // Chrome, the ratio's 200 as its minimum kept it 200: WPT intrinsic-percent-non-replaced-007)
        var minimum = minContentWidth(box, ownWidth: false, ratio: false)
        if let m = s[.maxWidth].number { minimum = min(minimum, CGFloat(m) + (s[.boxSizing].keyword == "content-box" ? horizontalEdges(s) : 0)) }
        if s[.boxSizing].keyword == "content-box" { minimum -= horizontalEdges(s) }
        YGNodeStyleSetMinWidth(box.yoga, Float(max(minimum, 0)))
    }

    /// Block flow (CSS 2.1 §8.3.1). Yoga lays the in-flow children `items` of a block container out as a column; their
    /// vertical margins are set here so that adjoining margins collapse: positive ones to the largest, negative ones to
    /// the most negative, mixed ones to their sum. A child's top margin adjoins the previous child's bottom margin, or
    /// the container's own top margin when `top` (the container collapses with its first child: see `collapsing`); a
    /// last child's bottom margin adjoins the container's bottom margin when `bottom`. An empty block (no content,
    /// height, padding or border: a self-closing `<form id=… />` in a `space-y-*` stack) lets the margins collapse
    /// through it, and so does a container of nothing but such blocks when `through`. A line of text or an inline-block
    /// separates the margins around it. The margins the container takes over join its own (`collapsedTop`,
    /// `collapsedBottom`: what its own container's pass collapses). Percentages and `auto` are left to Yoga.
    /// Returns whether margins adjoin the end of its content (a last child's bottom margin, nothing after it): what
    /// `bottom` decides on.
    @discardableResult
    static func collapseMargins(_ items: [NNBox], in box: NNBox, top: Bool, bottom: Bool, through: Bool, clamped: Bool = false,
                                trim: (start: Bool, end: Bool) = (false, false)) -> Bool {
        func set(_ item: NNBox, _ edge: YGEdge, _ v: CGFloat) { YGNodeStyleSetMargin(item.yoga, edge, Float(v)) }
        func margin(_ item: NNBox, _ edge: YGEdge) -> CGFloat { let v = YGNodeStyleGetMargin(item.yoga, edge).value; return v.isNaN ? 0 : CGFloat(v) }
        // the margins adjoining since the last content, and how much of their collapsed sum Yoga already applies above
        // (the last content box's bottom margin, the empty boxes' top margins); the boxes they belong to
        var adjoining = NNMargins(), applied: CGFloat = 0, trailing: [NNBox] = []
        // while only empty boxes came: the margins that join the container's top margin
        var leading: NNMargins? = top ? NNMargins() : nil
        var takenTop = NNMargins()
        // margin-trim (CSS Box 4 §3): the first content box's top margin and every margin collapsing into it through the
        // empty boxes before it are 0; at the end, the last content box's bottom margin and the margins after it
        let flow = items.filter { !$0.isOutOfFlow }
        let content = { (b: NNBox) in b.isAnonymous || b.placement?.inlineAlign != nil || !b.collapsesThrough }
        let first = trim.start ? flow.firstIndex(where: content) ?? flow.count : -1
        let last = trim.end ? flow.lastIndex(where: content) ?? -1 : flow.count
        for (index, item) in flow.enumerated() {
            let line = item.isAnonymous || item.placement?.inlineAlign != nil
            item.strutBelow = 0
            var t = item.isAnonymous ? NNMargins() : item.collapsedTop, b = item.isAnonymous ? NNMargins() : item.collapsedBottom
            if t != nil, index <= first || index > last { t = NNMargins() }
            if b != nil, index < first || index >= last { b = NNMargins() }
            if line || t == nil { // a line box (its margins inside it) or a percentage margin: nothing collapses across
                if let l = leading { takenTop = l; leading = nil }
                if line, let t { set(item, .top, t.value + adjoining.value - applied) } // the margins above it, then its own
            } else if let t, var l = leading { // its top margin joins the container's
                l = l.joined(t)
                set(item, .top, 0)
                if item.collapsesThrough, let b {
                    leading = l.joined(b)
                    set(item, .bottom, 0)
                    continue
                }
                takenTop = l
                leading = nil
            } else if let t {
                let joined = adjoining.joined(t)
                set(item, .top, joined.value - applied)
                if item.collapsesThrough, let b { // the next box's top margin joins these; Yoga adds no bottom margin here
                    applied = joined.value
                    adjoining = joined.joined(b)
                    item.strutBelow = adjoining.value - applied
                    set(item, .bottom, 0)
                    trailing.append(item)
                    continue
                }
            }
            if let b { set(item, .bottom, b.value) } // as declared (it may have been collapsed into before)
            if line || b == nil {
                adjoining = NNMargins(); applied = 0; trailing = []
            } else if let b {
                adjoining = b; applied = b.value; trailing = [item]
            }
        }
        var takenBottom = NNMargins()
        let collapsesThrough = through && leading != nil
        if let l = leading { takenTop = l } // nothing but empty boxes: all their margins join the container's top margin
        // `clamped` (a min-height or max-height decides): its height is its content's without these margins, clamped,
        // whether they collapse out (`bottom`) or not (Chrome 156: then lost inside it; min-height 40 → 40, not 54)
        if !collapsesThrough && (bottom || clamped) {
            if bottom { takenBottom = adjoining } // they join the container's bottom margin instead of ending its content
            // its content ends at the last content box's border edge; an empty box after it still sits where the margins
            // above it put it (CSS 2.1 §8.3.1: as if it had a bottom border; its absolute children's static position),
            // and the last one's negative bottom margin takes the extent back to that edge
            var shift: CGFloat = 0
            for item in trailing {
                if !item.collapsesThrough {
                    shift = margin(item, .bottom)
                    set(item, .bottom, 0)
                } else if shift != 0 {
                    set(item, .top, margin(item, .top) + shift)
                    shift = 0
                }
            }
            if let last = trailing.last, last.collapsesThrough { set(last, .bottom, -applied) }
        } else if let last = trailing.last, last.collapsesThrough {
            set(last, .bottom, adjoining.value - applied) // the rest of the margins after the last content
        }
        box.collapsesThrough = collapsesThrough
        if collapsesThrough, let t = box.collapsedTop, let b = box.collapsedBottom {
            // all its margins adjoin (`collapsedBottom`); it sits below those at its top edge, as if it had a bottom border
            box.collapsedTop = t.joined(takenTop)
            box.collapsedBottom = t.joined(b).joined(takenTop)
        } else {
            if top { box.collapsedTop = box.collapsedTop?.joined(takenTop) }
            if bottom { box.collapsedBottom = box.collapsedBottom?.joined(takenBottom) }
        }
        return !collapsesThrough && adjoining != NNMargins()
    }

    /// The box's own vertical margins before any child joins them (lengths; nil: a percentage or `auto`, but an
    /// inline-level box's `auto` is 0).
    static func ownMargins(_ box: NNBox, _ s: NNComputedStyle) {
        let inline = box.placement?.inlineAlign != nil || box.placement?.atomic == true
        func own(_ v: NNStyleValue) -> NNMargins? {
            if case .percent = v, zeroBasis(box) { return NNMargins() }
            return v.number.map { NNMargins(CGFloat($0)) } ?? (inline && v == .keyword("auto") ? NNMargins() : nil)
        }
        let wrapper = box.placement.map { NNYoga.inlineWrapper(s, $0) } ?? false // (its vertical margins do not apply)
        box.collapsedTop = wrapper ? NNMargins() : own(s[.marginTop])
        box.collapsedBottom = wrapper ? NNMargins() : own(s[.marginBottom])
        box.collapsesThrough = false
    }

    /// A box whose containing block is 0 wide (a `width: 0` parent): its percentage margins and paddings are 0, and
    /// collapse as such (WPT margin-collapse-028; Yoga resolves them against the 0 width too). Not when the parent's used
    /// width is not its `width`: a min-width, or a flex item of a row that grows or has a basis (`w-0 flex-1`).
    static func zeroBasis(_ box: NNBox) -> Bool {
        guard let p = box.owner?.parent, let s = p.style, s[.width].number == 0 else { return false }
        func none(_ v: NNStyleValue) -> Bool {
            if case .percent(let x) = v { return x == 0 }
            return v.number == 0 || v == .keyword("auto")
        }
        guard none(s[.minWidth]) else { return false }
        if let place = p.box?.placement, place.flexOrGridItem, !place.gridItem, !place.inFlexColumn {
            return (s[.flexGrow].number ?? 0) == 0 && none(s[.flexBasis])
        }
        return true
    }

    /// Which margins of a block container collapse with its children's (CSS 2.1 §8.3.1): not when it establishes a
    /// formatting context of its own (the root, flex and grid items, inline-blocks, absolute boxes, `overflow` other than
    /// visible, `display` other than block, query containers, layout or paint containment) or is a virtual list row (laid out on its own); the top
    /// one without top padding or border; the bottom one without bottom padding or border, with an auto height and no
    /// min-height or max-height that changes that height (`clamped`: they may; `box.clampedCollapse` decides, from the
    /// last layout); `through`: neither, nor a height or min-height (an empty block).
    static func collapsing(_ box: NNBox, _ el: NNElement, _ s: NNComputedStyle) -> (top: Bool, bottom: Bool, through: Bool, clamped: Bool) {
        guard let place = box.placement, place.inBlockFlow, place.inlineAlign == nil, el.listParent?.virtual == nil, s.display == "block",
              !makesBlockContext(el, s), s[.containerType].keyword == "normal", !s.containment.isContainer, !box.isOutOfFlow
        else { return (false, false, false, false) }
        let zeroPercent = zeroBasis(box)
        func zero(_ p: NNProp) -> Bool {
            if zeroPercent, p == .paddingTop || p == .paddingBottom, case .percent = s[p] { return true }
            return s[p].number == 0
        }
        // `fit-content`, `min-content` and `max-content` heights behave as auto (Sizing 3 §3.2: CSS 2's "computes to auto"
        // is legacy prose; WPT margin-collapse-with-indefinite-block-size-004, Tailwind's `h-fit`); so do such min-heights
        // (the content height: Chrome 157 collapses a last child's bottom margin through `min-h-min`, scripts/ih-collapse.html)
        let contentSized = ["auto", "fit-content", "min-content", "max-content"]
        let autoHeight = contentSized.contains(s[.height].keyword ?? ""), noMinHeight = zero(.minHeight) || contentSized.contains(s[.minHeight].keyword ?? "")
        let top = box.collapsedTop != nil && zero(.paddingTop) && zero(.borderTopWidth)
        let bottomEdge = box.collapsedBottom != nil && zero(.paddingBottom) && zero(.borderBottomWidth)
        // a min-height or max-height, px (`min-h-screen` is one: vh is computed) or a percentage (as the layout resolves
        // it against the containing block): decided after layout
        let clamped = bottomEdge && autoHeight && hasHeightLimits(s)
        let bottom = clamped ? box.clampedCollapse ?? clampedGuess(s) : bottomEdge && autoHeight && noMinHeight
        // (not a box its aspect-ratio makes tall: WPT aspect-ratio-percentage-height's empty 50 × 30 box kept its margin-bottom)
        let ratio = (s[.aspectRatio].number ?? 0) > 0
        return (top, bottom, top && bottomEdge && noMinHeight && (autoHeight || zero(.height)) && !ratio, clamped)
    }

    /// A min-height above 0 or a max-height, px or a percentage: they may change an auto height.
    static func hasHeightLimits(_ s: NNComputedStyle) -> Bool {
        switch (s[.minHeight], s[.maxHeight]) {
        case (_, .number), (_, .percent): return true
        case (.number(let v), _), (.percent(let v), _): return v > 0
        default: return false
        }
    }

    /// The decision before a first layout: px limits as before (no collapse); percentages collapse (Chrome's usual
    /// case: against an auto-height containing block they are none).
    static func clampedGuess(_ s: NNComputedStyle) -> Bool { s[.minHeight].number == nil && s[.maxHeight].number == nil }

    /// After a layout: whether a `clamped` block's last child's bottom margin collapses with its own (Chrome's block
    /// layout: only when min-height and max-height leave its height at its content's, which ends at its last in-flow
    /// content box's bottom border edge: no bottom padding or border). The layout applied the limits (px or resolved
    /// percentages) to the content without those margins: they collapse when the laid-out height is the content's.
    static func clampedCollapse(_ box: NNBox, _ s: NNComputedStyle) -> Bool {
        var end: CGFloat = 0
        for item in box.items where !item.isOutOfFlow && !item.collapsesThrough && !item.layoutFrame.isNull { end = max(end, item.layoutFrame.maxY) }
        let top = CGFloat(YGNodeLayoutGetPadding(box.yoga, .top) + YGNodeLayoutGetBorder(box.yoga, .top))
        return abs(box.layoutFrame.height - max(end, top)) < 0.5
    }

    /// Sizing 4 §3.1: a block-axis `stretch` of a block-level box in block flow treats its top (bottom) margin as zero
    /// where the parent (`box`, style `s`) has no top (bottom) border or padding and is not an independent formatting
    /// context (flow-root, inline-block, a scroll container, a flex or grid item, out of flow, contained, the root):
    /// whether the margins would collapse through the parent's edge, not whether they do (a fixed height, a sibling
    /// before; Chrome 156: 120 px parent, child `margin: 10px`, 120 tall; a bordered or flow-root parent 100).
    static func stretchCollapsing(_ box: NNBox, _ el: NNElement, _ s: NNComputedStyle, child cs: NNComputedStyle) -> (top: Bool, bottom: Bool) {
        guard let place = box.placement, place.inBlockFlow, !place.isRoot, place.inlineAlign == nil, !place.atomic, !place.floating,
              el.listParent?.virtual == nil, s.display == "block", !makesBlockContext(el, s), s[.containerType].keyword == "normal",
              !s.containment.isContainer, !box.isOutOfFlow,
              !cs.display.hasPrefix("inline"), cs[.float].keyword ?? "none" == "none", cs[.position].keyword != "absolute", cs[.position].keyword != "fixed"
        else { return (false, false) }
        func zero(_ p: NNProp) -> Bool { s[p].number == 0 }
        return (zero(.paddingTop) && zero(.borderTopWidth), zero(.paddingBottom) && zero(.borderBottomWidth))
    }

    /// A scroll container (`overflow` hidden, auto or scroll on either axis; not `clip`, which makes no formatting
    /// context: Rallly's `overflow-y-clip` AnimatedHeight lets its child's margin collapse through, as in Chrome) makes a
    /// formatting context. A <body> whose overflow applies to the viewport has a used value of visible
    /// (NNDocument.propagateOverflow): `body { overflow: hidden }` still collapses its margins with its first child's, as
    /// in Chrome (WPT grid-as-flex-item-should-not-shrink-to-fit-005). A <fieldset> is one too (HTML §15.3.13): no margin
    /// collapses through it or with its children, with Tailwind preflight's `padding: 0; border: 0` too (a legend-only
    /// fieldset was collapsed through; a first child's `mt-*` pushed the legend down).
    static func makesBlockContext(_ el: NNElement, _ s: NNComputedStyle) -> Bool { s.isScrollContainer || el.tag == "fieldset" }

    /// After a layout: each inline-block alone on its line (`lineBox`, set by NNDocument.syncItems) sits in a line box
    /// (CSS 2.1 §10.8) that holds the container's strut and the block's margin box, aligned on the baseline; its margins
    /// become the space between its border box and the line box's edges: max(strut above − baseline, margin-top) and
    /// max(strut below − (height − baseline), margin-bottom), after the margins above the line. The baselines are
    /// `inlineBaseline`'s (the twin of Android's LineAlignment). An inline-block inside another one (a status dot or an
    /// avatar in a `span.inline-block`) goes first: the outer box's height and baseline are known only once the inner
    /// box took up its line box, so the boxes are aligned by nesting level, innermost first, each on the layout after the
    /// level inside it: `next()` aligns the next level that moves a margin and returns true when the tree must be laid
    /// out again before going on (`more`: a level follows, whose frames must then be current). Without nesting (most
    /// pages): one alignment pass and at most one layout, as before. The document runs it after its root's layout,
    /// NNPositioning after the fixed layer's, a presented overlay or route sheet after its content's, a toast after its
    /// card's, a virtual list after a row's: each on the inline-blocks synced into that Yoga tree. A struct, not a
    /// function taking the re-layout as a closure: the optimizer copied such a function into every call site.
    struct LineAlignment {
        private let boxes: [NNBox], levels: [Int]
        private var level: Int
        /// A level is left to align after the layout `next()` asked for.
        var more: Bool { level >= 0 }

        init(_ boxes: [NNBox]) {
            self.boxes = boxes
            // nesting level: the line boxes around each box (another box's count is lower whenever it holds this one)
            levels = boxes.map { box -> Int in
                var n = 0, e = box.owner?.parent
                while let cur = e {
                    if cur.box?.lineBox != nil { n += 1 }
                    e = cur.parent
                }
                return n
            }
            level = levels.max() ?? -1
        }

        /// Aligns the levels from the deepest one left until one moves a margin: true when the tree must be laid out
        /// again, false when every level is aligned.
        mutating func next() -> Bool {
            while level >= 0 {
                var moved = false
                for (box, l) in zip(boxes, levels) where l == level && NNIntrinsic.align(box) { moved = true }
                level -= 1
                if moved { return true }
            }
            return false
        }
    }

    /// One inline-block on its line box, from the last layout: whether its margins changed.
    static func align(_ box: NNBox) -> Bool {
        guard let line = box.lineBox, !box.layoutFrame.isNull, let above = inlineBaseline(box) else { return false }
        let below = box.layoutFrame.height - above
        line.last = (above, below)
        let (top, bottom) = line.margins(baseline: above, rest: below)
        guard YGNodeStyleGetMargin(box.yoga, .top).value != top || YGNodeStyleGetMargin(box.yoga, .bottom).value != bottom else { return false }
        YGNodeStyleSetMargin(box.yoga, .top, top)
        YGNodeStyleSetMargin(box.yoga, .bottom, bottom)
        // grid items, table cells and atomic inlines are Yoga roots: the measured grid, table or text above must measure
        // them again
        var e = box.owner?.parent
        while let cur = e {
            if let b = cur.box, b.kind == .grid || b.kind == .table { YGNodeMarkDirty(b.yoga) }
            if let host = cur.box?.inlineHost { YGNodeMarkDirty(host.yoga) }
            e = cur.parent
        }
        return true
    }

    /// Distance from a laid-out inline-level box's border-box top to its baseline on its line (nil: not aligned):
    /// * an inline-block (a block container): its last line box's baseline in the normal flow, or its bottom margin edge
    ///   when it has none or is a scroll container (CSS 2.1 §10.8.1: an empty `inline-block` status dot, a `truncate`
    ///   label; `overflow: clip` keeps the last line, as in Chrome);
    /// * an inline-flex or inline-grid: its first item's baseline, synthesized from that item's border box when it has
    ///   none (Flexbox §8.5, Grid §10.7: an icon badge's icon bottom), else its bottom margin edge (an empty box);
    /// * an inline-table: its first row's baseline (NNTable.firstBaseline);
    /// * a replaced element (an image, a hosted view): its bottom edge; a text control: its text's baseline
    ///   (NNBox.controlBaseline), a textarea: its bottom margin edge.
    static func inlineBaseline(_ box: NNBox) -> CGFloat? {
        let s = box.isAnonymous ? nil : box.owner?.style
        let marginEdge = box.layoutFrame.height + CGFloat(s?[.marginBottom].number ?? 0)
        switch box.kind {
        // a textarea: its bottom margin edge, a text control: its text's baseline (as on a line of text: NNBox.layoutAtomics)
        case .image, .hosted: return box.isTextArea ? marginEdge : box.controlBaseline(height: box.layoutFrame.height) ?? box.layoutFrame.height
        case .text, .container, .grid:
            // layout containment: no baseline of its own (CSS Contain 2 §3.2), synthesized from the margin box's bottom
            if s?.containment.contains(.layout) == true { return marginEdge }
            if box.kind != .grid, !isFlex(s) { // a block container
                return s?.isScrollContainer == true ? marginEdge : lastBaseline(box) ?? marginEdge
            }
            return firstBaseline(box) ?? marginEdge
        case .table: return box.table?.firstBaseline(size: box.layoutFrame.size) ?? marginEdge // an inline-table
        default: return nil
        }
    }

    private static func isFlex(_ s: NNComputedStyle?) -> Bool { s?.display == "flex" || s?.display == "inline-flex" }

    /// A box's last baseline in a block container's flow (CSS 2.1 §10.8.1, as Chrome's inline-block baseline): a text
    /// box's last line; a nested block's last baseline, or its bottom margin edge when it is a scroll container; a flex
    /// or grid container's first baseline; an inline-block alone on its line, where its line box puts it. Boxes without
    /// line boxes are skipped (an empty spacer after the text); nil when there is none.
    private static func lastBaseline(_ box: NNBox) -> CGFloat? {
        switch box.kind {
        case .text: return box.textBaseline(last: true)
        case .grid: return firstBaseline(box)
        case .container:
            let s = box.isAnonymous ? nil : box.owner?.style
            if isFlex(s) { return firstBaseline(box) }
            for item in box.items.reversed() where !item.isOutOfFlow {
                let inner: CGFloat?
                if item.lineBox != nil { inner = lineBaseline(item) } // its line box's baseline
                else if !item.isAnonymous, item.kind != .grid, !isFlex(item.owner?.style), item.owner?.style?.isScrollContainer == true {
                    inner = item.layoutFrame.height + CGFloat(item.owner?.style?[.marginBottom].number ?? 0)
                } else { inner = lastBaseline(item) }
                if let inner { return item.layoutFrame.minY + inner }
            }
            return nil
        default: return nil
        }
    }

    /// A box's first baseline (a flex or grid item's alignment baseline): a text box's first line; a flex or grid
    /// container's first in-flow item's, synthesized from that item's border box when it has none; a block's first
    /// in-flow box that has one. Nil without one.
    static func firstBaseline(_ box: NNBox) -> CGFloat? {
        switch box.kind {
        case .text: return box.textBaseline(last: false)
        case .table: return box.table?.firstBaseline(size: box.layoutFrame.size)
        case .container, .grid:
            let s = box.isAnonymous ? nil : box.owner?.style
            if box.kind == .grid || isFlex(s) {
                // a row flex container: its first line's first item that participates in baseline alignment (align-self
                // baseline, no auto block margin), else that line's first item (Flexbox §8.5; WPT
                // flexbox-align-self-horiz-001-table: an inline-flex was 5 px low). The first line is the last one under
                // wrap-reverse (NNOnFirstBaselineLine: the line on the box's start side, Chrome 157; WPT
                // flexbox-baseline-multi-line-vert-002: a column's 16 px item, not the 12 px first item of its far line)
                var inFlow = box.items.filter { !$0.isOutOfFlow }
                if box.kind != .grid { inFlow = inFlow.filter { NNOnFirstBaselineLine($0.yoga) } }
                let row = box.kind != .grid && !(s?[.flexDirection].keyword ?? "row").hasPrefix("column")
                let aligned = !row ? nil : inFlow.first { item in
                    let st = item.isAnonymous ? nil : item.owner?.style
                    let self_ = st?[.alignSelf].keyword
                    return (self_.flatMap { $0 == "auto" ? nil : $0 } ?? s?[.alignItems].keyword) == "baseline"
                        && st?[.marginTop] != .keyword("auto") && st?[.marginBottom] != .keyword("auto")
                }
                guard let first = aligned ?? inFlow.first else { return nil }
                return first.layoutFrame.minY + (firstBaseline(first) ?? first.layoutFrame.height)
            }
            for item in box.items where !item.isOutOfFlow {
                if let b = item.lineBox != nil ? lineBaseline(item) : firstBaseline(item) { return item.layoutFrame.minY + b }
            }
            return nil
        default: return nil
        }
    }

    /// The baseline of the line box an inline-block alone on its line sits in, from the box's border-box top: where its
    /// `vertical-align` puts the line's baseline (NNLineBox.point; the box's own baseline when it is `baseline`).
    static func lineBaseline(_ box: NNBox) -> CGFloat? {
        guard let line = box.lineBox, let b = inlineBaseline(box) else { return nil }
        return line.point(baseline: b, rest: box.layoutFrame.height - b)
    }
}

/// A set of adjoining vertical margins (CSS 2.1 §8.3.1): they collapse into the largest positive one plus the most
/// negative one.
struct NNMargins: Equatable {
    var pos: Float = 0, neg: Float = 0 // Yoga's precision (and Android's): two of them on every box
    init() {}
    init(_ m: CGFloat) { pos = Float(max(m, 0)); neg = Float(min(m, 0)) }
    var value: CGFloat { CGFloat(pos + neg) }
    func joined(_ o: NNMargins) -> NNMargins {
        var r = self
        r.pos = max(pos, o.pos)
        r.neg = min(neg, o.neg)
        return r
    }
}

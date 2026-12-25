// CSS Flexbox §9.7 "Resolving Flexible Lengths" for a content-sized row of flexible items (wpt-flexgrid-4 §1).
//
// A row container as wide as its content (`w-fit`, an inline-flex alone on its line, a float, an absolute box) of
// `flex-1` items is laid out by Yoga with content bases (NNYoga.Placement.contentBasis), which gives it Chrome's width:
// its items' max-content contributions side by side. The items themselves then share that width from their declared
// bases (0 for `flex-1`): equal shares where every label fits, the longer label wrapping where it does not. Yoga
// clamps each base with its automatic minimum before it distributes the free space (CSS clamps only the result), so it
// keeps every item at its content width. After a layout the document resolves such rows itself and gives the items
// whose share differs their widths (NNDocument.resolveFlexShares); the next sync of the row takes them back.

import UIKit
import yoga

enum NNFlexShares {
    /// One item of the line, in border-box px: its flex base size, min and max main sizes, flex factors, margins and
    /// horizontal padding + border (`edges`: flex-shrink is scaled by the inner base size, §9.7 step 4c).
    struct Item: Equatable {
        var base: CGFloat
        var minimum: CGFloat = 0
        var maximum: CGFloat = .infinity
        var grow: CGFloat = 0
        var shrink: CGFloat = 1
        var margins: CGFloat = 0
        var edges: CGFloat = 0
    }

    /// The items' target main sizes (border boxes) in a single line whose inner main size, gaps taken, is `space`
    /// (CSS Flexbox §9.7 steps 1–5).
    static func resolve(_ items: [Item], space: CGFloat) -> [CGFloat] {
        let clamp = { (i: Item, v: CGFloat) in max(i.minimum, min(i.maximum, v)) }
        let hypothetical = items.map { clamp($0, $0.base) }
        let outer = zip(items, hypothetical).reduce(CGFloat(0)) { $0 + $1.1 + $1.0.margins }
        let growing = outer < space
        var target = hypothetical
        // step 2: inflexible items frozen at their hypothetical sizes
        var frozen = items.indices.map { k -> Bool in
            let i = items[k], factor = growing ? i.grow : i.shrink
            return factor == 0 || (growing ? i.base > hypothetical[k] : i.base < hypothetical[k])
        }
        let margins = items.reduce(CGFloat(0)) { $0 + $1.margins }
        func free() -> CGFloat { space - margins - items.indices.reduce(CGFloat(0)) { $0 + (frozen[$1] ? target[$1] : items[$1].base) } }
        let initial = free()
        for _ in 0...items.count { // each round freezes at least one item
            let open = items.indices.filter { !frozen[$0] }
            if open.isEmpty { break }
            var remaining = free()
            let factors = open.reduce(CGFloat(0)) { $0 + (growing ? items[$1].grow : items[$1].shrink) }
            if factors < 1, abs(initial * factors) < abs(remaining) { remaining = initial * factors }
            if growing {
                for k in open { target[k] = items[k].base + (factors > 0 ? remaining * items[k].grow / factors : 0) }
            } else {
                let inner = { (k: Int) in max(0, items[k].base - items[k].edges) }
                let scaled = open.reduce(CGFloat(0)) { $0 + items[$1].shrink * inner($1) }
                for k in open { target[k] = items[k].base - (scaled > 0 ? abs(remaining) * items[k].shrink * inner(k) / scaled : 0) }
            }
            var violation: CGFloat = 0
            var clamped = target
            for k in open { clamped[k] = clamp(items[k], target[k]); violation += clamped[k] - target[k] }
            for k in open {
                let fix = clamped[k] != target[k]
                if abs(violation) < 0.001 || violation > 0 && fix && clamped[k] > target[k] || violation < 0 && fix && clamped[k] < target[k] {
                    frozen[k] = true
                }
                target[k] = clamped[k]
            }
            if abs(violation) < 0.001 { break }
        }
        return target
    }
}

extension NNDocument {
    /// syncItems: the row's items take their content widths again for the next layout (resolveFlexShares gives them
    /// their shares after it); a content-sized row with a flexible item of a declared basis is checked after every layout.
    func noteFlexShares(_ box: NNBox, _ items: [NNBox], contentRow: Bool) {
        unpinFlexShares(box, items)
        // (a percentage basis too: Yoga's content bases give the row its width, the declared percentage then resolves
        // against it (Flexbox 9.2.3 A once the container's width is known): [12 words `basis-[30%]`, 12 words] in a
        // float of 300 px is 50 / 250 in Chrome 157, the content bases gave 150 / 150)
        let flexible = contentRow && items.contains { item in
            guard item.placement?.contentBasis == true, let st = item.owner?.style else { return false }
            return (st[.flexGrow].number ?? 0) > 0 || Self.isPercentLength(st[.flexBasis])
        }
        flexShareRows[ObjectIdentifier(box)] = flexible ? WeakBox(box: box) : nil
    }

    /// Before a layout: items given their shares by the last one take their content widths again (the shares follow the
    /// row's content width, so a later layout at another width must start from it: a `max-w-full` fit row of a 40 % column
    /// kept the width a narrower layout clamped it to).
    func releaseFlexShares() {
        for entry in flexShareRows.values { if let row = entry.box { unpinFlexShares(row, row.items) } }
    }

    private func unpinFlexShares(_ row: NNBox, _ items: [NNBox]) {
        var pinned = false
        for item in items where !item.flexShare.isNaN {
            YGNodeStyleSetWidthAuto(item.yoga)
            item.flexShare = .nan
            pinned = true
        }
        if pinned, Self.flexedByParentRow(row) { YGNodeStyleSetFlexBasisAuto(row.yoga) } // (its style's: shrinkToFit)
    }

    /// A row as wide as its parent row's flexible length from a content base (a shrink-to-fit item: no grow, an auto
    /// basis). Its items' shares would be its content width at the next layout, so its flex base while they hold them
    /// is its max-content width (Flexbox §9.2.3 E): a 300 px row > [X: row > (`flex-1 min-w-0` over 300 px, 300 px),
    /// 500 px box] gave X 74 (Chrome 164).
    private static func flexedByParentRow(_ row: NNBox) -> Bool {
        guard let p = row.placement else { return false }
        return p.shrinkToFit && p.flexOrGridItem && !p.inFlexColumn && !p.gridItem
    }

    /// After a layout: each registered row's items resolved by CSS's flexible-length rules against the row's inner width
    /// (its items' max-content contributions, as Yoga laid it out with content bases); items whose share differs get it
    /// as their width (only `width: auto` ones; a wrapping row is left to Yoga). True when one changed and the document
    /// lays out once more.
    func resolveFlexShares() -> Bool {
        guard !flexShareRows.isEmpty else { return false }
        var changed = false
        for (key, entry) in flexShareRows {
            guard let row = entry.box, row.owner != nil, let s = row.owner?.style else { flexShareRows[key] = nil; continue }
            guard !row.layoutFrame.isNull, s[.flexWrap].keyword == "nowrap" else { continue }
            let items = row.items.filter(\.isInFlow)
            let edge = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(row.yoga, e) + YGNodeLayoutGetBorder(row.yoga, e)) }
            let inner = row.layoutFrame.width - edge(.left) - edge(.right)
            let gaps = CGFloat(s[.columnGap].number ?? 0) * CGFloat(max(items.count - 1, 0))
            let line = items.compactMap { flexShareItem($0, containerWidth: inner) }
            guard line.count == items.count else { continue } // (registered for a growing item or a percentage basis)
            let targets = NNFlexShares.resolve(line, space: inner - gaps)
            // the shares must fill the row, else the content-sized row takes their sum as its width at the next layout
            // (an absolute row of two `basis-full` items over 100 / 200 px: 300 wide in Chrome, the shares 300 / 300 made it 600)
            let margins = line.reduce(CGFloat(0)) { $0 + $1.margins }
            guard abs(targets.reduce(0, +) + margins + gaps - inner) <= 0.5 else { continue }
            let moved = zip(items, targets).filter { abs($0.0.layoutFrame.width - $0.1) > 0.5 }
            guard !moved.isEmpty, moved.allSatisfy({ $0.0.isAnonymous || $0.0.owner?.style?[.width] == .keyword("auto") }) else { continue }
            if Self.flexedByParentRow(row) {
                let base = NNIntrinsic.maxContentWidth(row) // (in the row's box-sizing, as Yoga's flex-basis)
                YGNodeStyleSetFlexBasis(row.yoga, Float(YGNodeStyleGetBoxSizing(row.yoga) == .contentBox ? base - NNIntrinsic.horizontalEdges(s) : base))
            }
            for (item, target) in moved {
                let s = item.isAnonymous ? nil : item.animatedStyle ?? item.view.style ?? item.owner?.style
                let contentBox = YGNodeStyleGetBoxSizing(item.yoga) == .contentBox
                YGNodeStyleSetWidth(item.yoga, Float(contentBox ? target - NNIntrinsic.horizontalEdges(s) : target))
                item.flexShare = target
                changed = true
            }
        }
        return changed
    }

    /// A flex item's sizes for its line's resolution (border-box px), nil when it has a margin that is neither a px length
    /// nor `auto`. Auto margins count as 0 while the flexible lengths are resolved (Flexbox §8.1, §9.7) and take only the
    /// space left after (Yoga places them): tailnext's iPad hero, a `mx-auto basis-[56%]` text column beside a `flex-1`
    /// picture column, was left to Yoga's content bases and lost 47 px to the picture.
    private func flexShareItem(_ item: NNBox, containerWidth w: CGFloat) -> NNFlexShares.Item? {
        guard let s = item.isAnonymous ? nil : item.animatedStyle ?? item.view.style ?? item.owner?.style else {
            // anonymous text: content-sized, not flexible
            return NNFlexShares.Item(base: NNIntrinsic.maxContentWidth(item), minimum: NNIntrinsic.autoMinWidth(item))
        }
        let edges = NNIntrinsic.horizontalEdges(s), contentBox = s[.boxSizing].keyword == "content-box"
        func border(_ v: NNStyleValue) -> CGFloat? { // a length in the item's box-sizing, as a border-box size
            switch v {
            case .number(let n): return CGFloat(n) + (contentBox ? edges : 0)
            case .percent(let p): return CGFloat(p) / 100 * w + (contentBox ? edges : 0)
            case .list: return NNEnvLength.resolve(v, basis: Double(w)).map { CGFloat($0) + (contentBox ? edges : 0) } // calc(% + px)
            default: return nil
            }
        }
        func margin(_ p: NNProp) -> Double? { s[p] == .keyword("auto") ? 0 : s[p].number }
        guard let left = margin(.marginLeft), let right = margin(.marginRight) else { return nil }
        var i = NNFlexShares.Item(base: 0, grow: CGFloat(s[.flexGrow].number ?? 0), shrink: CGFloat(s[.flexShrink].number ?? 1),
                                  margins: CGFloat(left + right), edges: edges)
        let basis = s[.flexBasis]
        i.base = max(edges, border(basis) ?? (basis == .keyword("auto") ? border(s[.width]) : nil) ?? NNIntrinsic.maxContentWidth(item))
        let automatic = item.placement.map { Self.autoMinimumWidth(s, $0) } ?? false
        // (autoMinWidth is in the item's box-sizing, as Yoga's min-width)
        let auto = automatic ? NNIntrinsic.autoMinWidth(item, containerWidth: w) + (contentBox ? edges : 0) : nil
        i.minimum = max(edges, auto ?? border(s[.minWidth]) ?? 0)
        i.maximum = border(s[.maxWidth]) ?? .infinity
        return i
    }
}

// Floats (CSS 2.1 §9.5), after Yoga's layout of the block flow: each float is a Yoga root of its own
// (shrink-to-fit in its containing block, NNCalculateAtomicLayout), placed by the float rules in its block formatting
// context; the in-flow boxes then make room through what Yoga already lays out: clearance and a formatting context root
// beside floats are extra margins, lines beside floats are shortened (NNTextLayout.exclusions), and a root holds its
// floats with an empty box after its content (`floatSpacer`). The document lays out again while any of those change.
// Pages without floats never get here (`Pass.boxes` is empty).

import UIKit
import yoga

enum NNFloats {
    enum Side { case left, right }

    /// The side a child of style `cs` floats to in a container of style `s` (nil: none; not in a flex or grid container,
    /// whose children are flex or grid items). The logical values follow the container's direction.
    static func side(_ cs: NNComputedStyle, in s: NNComputedStyle) -> Side? {
        guard let k = cs[.float].keyword, k != "none" else { return nil }
        if ["flex", "inline-flex", "grid", "inline-grid"].contains(s.display) { return nil }
        switch k {
        case "left": return .left
        case "right": return .right
        case "inline-start": return s.isRTL ? .right : .left
        case "inline-end": return s.isRTL ? .left : .right
        default: return nil
        }
    }

    /// The sides `clear` clears (the logical values by the container's direction).
    private static func clears(_ s: NNComputedStyle?, in parent: NNComputedStyle?) -> (left: Bool, right: Bool) {
        switch s?[.clear].keyword {
        case "left": return (true, false)
        case "right": return (false, true)
        case "both": return (true, true)
        case "inline-start": return parent?.isRTL == true ? (false, true) : (true, false)
        case "inline-end": return parent?.isRTL == true ? (true, false) : (false, true)
        default: return (false, false)
        }
    }

    /// The margins the float pass adds to an in-flow box (top: clearance or moving down past floats; left, right: a
    /// formatting context root beside floats), on top of the Yoga margins its sync set (`base`; `last`: the value the
    /// pass set, so that a sync setting them again is noticed).
    struct Shift {
        fileprivate var base: [Float] = [0, 0, 0], last: [Float] = [.nan, .nan, .nan], amount: [CGFloat] = [0, 0, 0]
    }
    private static let shiftEdges: [YGEdge] = [.top, .left, .right]

    /// How much of the box's Yoga margin on edge `i` (0 top, 1 left, 2 right) is the pass's.
    private static func applied(_ box: NNBox, _ i: Int) -> CGFloat {
        let cur = YGNodeStyleGetMargin(box.yoga, shiftEdges[i])
        return cur.unit == .point && cur.value == box.floatShift.last[i] ? box.floatShift.amount[i] : 0
    }

    /// The box's own margin on edge `i`, without the pass's.
    private static func baseMargin(_ box: NNBox, _ i: Int) -> CGFloat {
        let cur = YGNodeStyleGetMargin(box.yoga, shiftEdges[i])
        return cur.unit == .point ? CGFloat(cur.value) - applied(box, i) : 0
    }

    /// Gives the box `amount` more margin on edge `i`; true when its Yoga style changed.
    private static func shift(_ box: NNBox, _ i: Int, _ amount: CGFloat) -> Bool {
        var sh = box.floatShift
        let cur = YGNodeStyleGetMargin(box.yoga, shiftEdges[i])
        if cur.unit != .point || cur.value != sh.last[i] { // its sync set it again: no shift in it
            sh.base[i] = cur.unit == .point ? cur.value : 0
            sh.amount[i] = 0
        }
        defer { box.floatShift = sh }
        guard abs(sh.amount[i] - amount) > 0.001 else { return false }
        if amount == 0, cur.unit != .point { return false }
        let want = sh.base[i] + Float(amount)
        YGNodeStyleSetMargin(box.yoga, shiftEdges[i], want)
        sh.last[i] = want
        sh.amount[i] = amount
        return true
    }

    /// Whether the box establishes a block formatting context (CSS 2.1 §9.4.1, CSS Display 3 §2.5): it holds the floats
    /// inside it and avoids the floats around it. The root, floats, absolutely positioned boxes, inline-blocks (alone on
    /// their line or atomic inlines), flex and grid items, boxes that are not block containers (flex, grid, table,
    /// flow-root, replaced), scroll containers, fieldsets, containment and query containers; the items of a root laid out
    /// apart (`floatScope`).
    static func isRoot(_ box: NNBox) -> Bool {
        guard !box.isAnonymous, let el = box.owner, let s = el.style else { return box.isAnonymous ? false : true }
        if el.parent == nil || box.placement?.isRoot == true || box.floatSide != nil || box.isOutOfFlow { return true }
        if box.parentBox?.floatScope == true { return true } // a presented overlay's content (in a dialog, fixed or popup)
        if box.inlineHost != nil || box.placement?.atomic == true || box.placement?.inlineAlign != nil || box.placement?.flexOrGridItem == true { return true }
        // (an inline element wrapping blocks is laid out as a block box: NNDocument.isInlineLevel)
        if box.kind != .container && box.kind != .text || !["block", "inline"].contains(s.display) { return true }
        if el.listParent?.virtual != nil || !box.sizeContainment.isEmpty { return true }
        return NNIntrinsic.makesBlockContext(el, s) || s.containment.isContainer || s[.containerType].keyword != "normal"
    }

    /// Subview order: floats paint above the in-flow, non-positioned blocks of their container (CSS 2.1 Appendix E, step
    /// 4 after step 3), below its positioned ones; document order otherwise (no float: unchanged).
    static func paintOrder(_ items: [NNBox]) -> [NNBox] {
        guard items.contains(where: { $0.floatSide != nil }) else { return items }
        let positioned = { (b: NNBox) in !b.isAnonymous && (b.owner?.style?[.position].keyword ?? "static") != "static" }
        return items.filter { $0.floatSide == nil && !positioned($0) } + items.filter { $0.floatSide != nil }
            + items.filter { $0.floatSide == nil && positioned($0) }
    }

    /// The document's floats and the formatting context roots that hold them.
    final class Pass {
        private struct Weak { weak var box: NNBox? }
        private var floats: [Weak] = []
        private var roots: [Weak] = []
        var isEmpty: Bool { floats.isEmpty && roots.isEmpty }

        /// A box synced as a float (NNDocument.syncFloat).
        func register(_ box: NNBox) {
            if !floats.contains(where: { $0.box === box }) { floats.append(Weak(box: box)) }
            // its first frame before it is placed: laid out, not NaN
            if !YGNodeLayoutGetWidth(box.yoga).isFinite { NNCalculateAtomicLayout(box.yoga, 0, .nan) }
        }

        /// Places the floats after a layout; true when an in-flow box changed (lay out again). `row`: only the floats in
        /// that virtual list row, a Yoga root of its own that its list lays out (NNVirtualList.ensure), which the
        /// document's layout does not reach; nil: the floats outside rows and outside the fixed layers (NNDocument.layout).
        func run(in row: NNBox? = nil) -> Bool { run { $0 === row } }

        /// The floats in these items of a root laid out apart (`floatScope`: the fixed layer's or the top layer's in
        /// NNPositioning.layoutFixed, a presented overlay's in NNDocument.layoutPresented), after its layout.
        func run(layer boxes: [NNBox]) -> Bool { run { s in s.map { s in boxes.contains { $0 === s } } ?? false } }

        private func run(_ mine: (NNBox?) -> Bool) -> Bool {
            // (a float no longer among its container's items, display: none or removed, has no superview)
            floats.removeAll { $0.box?.floatSide == nil || $0.box?.owner == nil || $0.box?.view.superview == nil }
            var found: [(box: NNBox, depth: Int)] = []
            let document = mine(nil)
            for f in floats {
                guard let box = f.box, let (root, depth) = Self.root(of: box) else { continue }
                let (scope, rowElement) = Self.scope(of: root)
                // a float in a built row that changed since it was placed (its content, its size; its own Yoga root,
                // which never dirties the row's): the row is laid out again with its floats (NNVirtualList.ensure)
                if document, let rowElement, YGNodeIsDirty(box.yoga) { rowElement.listParent?.virtual?.remeasure(rowElement) }
                guard mine(scope), !found.contains(where: { $0.box === root }) else { continue }
                found.append((root, depth))
            }
            var changed = false
            var others: [Weak] = [] // the roots of other scopes: not this pass's
            // a root no longer holding floats: its lines and margins as without them, its spacer given back
            for r in roots {
                guard let root = r.box else { continue }
                guard mine(Self.scope(of: root).box) else { others.append(r); continue }
                guard !found.contains(where: { $0.box === root }) else { continue }
                var context = Context()
                if context.run(root) { changed = true }
                if let sp = root.floatSpacer {
                    root.floatSpacer = nil
                    root.setItems(root.items.filter { $0 !== sp })
                    changed = true
                }
            }
            roots = others + found.map { Weak(box: $0.box) }
            for (root, _) in found.sorted(by: { $0.depth < $1.depth }) { // a float's own floats after it is laid out
                var context = Context()
                if context.run(root) { changed = true; Self.dirtyHost(of: root) }
            }
            return changed
        }

        /// What lays out a formatting context root (the root itself or its nearest ancestor that is one): a virtual list
        /// row (`row`: its element), an item of a root laid out apart (a fixed box, also before its layer has it), or
        /// nil: the document.
        private static func scope(of root: NNBox) -> (box: NNBox?, row: NNElement?) {
            var e = root.owner
            while let cur = e {
                if cur.listParent?.virtual != nil { return (cur.box, cur) }
                if let b = cur.box, b.owner === cur, b.inFixedLayer || b.parentBox?.floatScope == true { return (b, nil) }
                e = cur.parent
            }
            return (nil, nil)
        }

        /// The formatting context root around a float and how deep it is (nil: detached).
        private static func root(of box: NNBox) -> (NNBox, Int)? {
            var e = box.owner?.parent
            while let cur = e {
                if cur.style?.display != "contents", let b = cur.box, b.owner === cur, isRoot(b) {
                    var depth = 0, p = cur.parent
                    while let q = p { depth += 1; p = q.parent }
                    return (b, depth)
                }
                e = cur.parent
            }
            return nil
        }

        /// A root laid out as a Yoga tree of its own (an atomic inline, a grid item…): the box that lays it out measures
        /// it again (also NNDocument.resolveIntrinsicHeights: any box in such a root).
        static func dirtyHost(of root: NNBox) {
            var node = root.yoga
            while let o = YGNodeGetOwner(node) { node = o }
            guard let ctx = YGNodeGetContext(node) else { return }
            let top = Unmanaged<NNBox>.fromOpaque(ctx).takeUnretainedValue()
            var host = top.inlineHost
            if host == nil, top.floatSide == nil, top.placement?.isRoot != true { // a grid item, a table cell's content…
                var e = top.owner?.parent
                while let cur = e, host == nil { if let b = cur.box, b.owner === cur, YGNodeHasMeasureFunc(b.yoga) { host = b }; e = cur.parent }
            }
            if let host, YGNodeHasMeasureFunc(host.yoga) { YGNodeMarkDirty(host.yoga); dirtyHost(of: host) }
        }
    }

    /// One block formatting context's floats, placed in document order (coordinates: the root's content box).
    private struct Context {
        struct Placed { let rect: CGRect; let side: Side }
        var placed: [Placed] = []
        /// The top of the last float placed (CSS 2.1 §9.5.1 rule 5: none goes higher).
        var lastTop = -CGFloat.greatestFiniteMagnitude
        var changed = false
        /// The widest row of floats side by side at their max-content widths (the root's max-content contribution).
        var widest: CGFloat = 0
        var done = Set<ObjectIdentifier>()
        /// The texts whose lines are shortened by floats: their height in a shrink-to-fit measure depends on the spacer's
        /// width (NNBox.measureContent), so they are measured again when it changes.
        var beside: [NNBox] = []
        /// The root is as wide as its content (shrink-to-fit): the floats and the inline content beside them add up in
        /// its max-content width (one line of inline content holds its floats: CSS 2.1 §10.3.5, Blink's inline min-max
        /// sizes); a drop cap's float and its text side by side (first-letter-001).
        var contentSized = false
        /// What a content-sized root's content box may take: its parent's content box less its own margins, padding and
        /// border (a float beside a long paragraph does not widen it past the room it is offered); an absolutely
        /// positioned root's is its containing block's from its static position or inset (CSS 2.1 §10.3.7: the other
        /// side's auto inset is 0).
        var room = CGFloat.greatestFiniteMagnitude

        mutating func run(_ root: NNBox) -> Bool {
            let rs = root.owner?.style
            contentSized = rs.map { NNDocument.contentSized(root, $0) } ?? false
            if contentSized, let rs, let p = root.parentBox {
                let across = { (b: NNBox, f: (YGNodeRef, YGEdge) -> Float) in CGFloat(f(b.yoga, .left) + f(b.yoga, .right)) }
                let own = across(root, YGNodeLayoutGetPadding) + across(root, YGNodeLayoutGetBorder)
                let position = rs[.position].keyword
                if position == "absolute" || position == "fixed" {
                    let cb = root.containingBlockPaddingBox(fixed: position == "fixed") // in the root's border box
                    let margin = { (e: YGEdge) in CGFloat(YGNodeLayoutGetMargin(root.yoga, e)) }
                    let fromRight = rs[.left] == .keyword("auto") && (rs[.right] != .keyword("auto") || p.owner?.style?.isRTL == true)
                    room = max(0, (fromRight ? root.layoutFrame.width - cb.minX - margin(.left) : cb.maxX - margin(.right)) - own)
                } else {
                    room = max(0, p.layoutFrame.width - across(p, YGNodeLayoutGetPadding) - across(p, YGNodeLayoutGetBorder)
                               - across(root, YGNodeLayoutGetMargin) - own)
                }
            }
            let inner = !root.sizeContainment.isEmpty // its children are laid out in its content box
            walk(root, origin: CGPoint(x: -edge(root, .left), y: -edge(root, .top)), childrenAtContent: inner)
            spacer(root)
            return changed
        }

        /// Floats `floats` wide and inline content `text` wide side by side, within the root's room (the floats alone
        /// as before: a row of floats wider than the room keeps its width).
        private func beside(_ floats: CGFloat, _ text: CGFloat) -> CGFloat { max(floats, min(floats + text, room)) }

        private func edge(_ b: NNBox, _ e: YGEdge) -> CGFloat { CGFloat(YGNodeLayoutGetPadding(b.yoga, e) + YGNodeLayoutGetBorder(b.yoga, e)) }
        private func size(_ b: NNBox) -> CGSize { CGSize(width: CGFloat(YGNodeLayoutGetWidth(b.yoga)), height: CGFloat(YGNodeLayoutGetHeight(b.yoga))) }

        /// The in-flow content of a block container `box` (its border box at `origin`), in document order.
        mutating func walk(_ box: NNBox, origin: CGPoint, childrenAtContent: Bool = false) {
            let z = size(box)
            let cb = CGRect(x: origin.x + edge(box, .left), y: origin.y + edge(box, .top),
                            width: max(0, z.width - edge(box, .left) - edge(box, .right)), height: max(0, z.height - edge(box, .top) - edge(box, .bottom)))
            let base = childrenAtContent ? cb.origin : origin
            // where a float met next sits at the highest: the bottom margin edge of the in-flow box before it, as laid out
            // (its margins collapsed so far; Chrome), or the content box's top
            var cursor = cb.minY
            var rowWidth: CGFloat = 0
            var lineText: CGFloat? // the max-content width of the inline content since the last block (contentSized)
            for item in box.items where item !== box.floatSpacer {
                if item.floatSide != nil {
                    // a float that clears starts a new row (as NNIntrinsic.floatRows; Blink's float min/max sizes): a
                    // shrink-to-fit box over `float: left; clear: both` floats is the wider one's width, not their sum
                    if (item.owner?.style?[.clear].keyword ?? "none") != "none" { widest = max(widest, rowWidth); rowWidth = 0 }
                    if !done.contains(ObjectIdentifier(item)) { rowWidth += place(item, in: box, origin: origin, cb: cb, anchor: cursor) }
                    if let lineText { widest = max(widest, beside(rowWidth, lineText)) }
                    continue
                }
                var textWidth: CGFloat = 0
                if contentSized, !item.isOutOfFlow {
                    if item.kind == .text {
                        textWidth = NNIntrinsic.maxContentWidth(item) + NNIntrinsic.horizontalMargins(item)
                    }
                    // the container's own inline content (an anonymous run) shares a line with the floats; a block of
                    // text does not: the root is as wide as the wider (Yoga's), its lines wrap beside the floats (Blink)
                    if item.kind == .text, item.isAnonymous {
                        lineText = max(lineText ?? 0, textWidth)
                        if rowWidth > 0 { widest = max(widest, beside(rowWidth, textWidth)) }
                    } else { lineText = nil }
                }
                if item.isOutOfFlow { // an inline-level absolute box: the line it would start here (NNBox.applyLayout)
                    if item.owner?.style?.inlineLevel == true {
                        let b = band(cursor, 0.01, cb)
                        let local = (left: b.left - origin.x, right: b.right - origin.x)
                        if item.staticBand.map({ $0 != local }) ?? true { item.staticBand = local; changed = true }
                    }
                    continue
                }
                let left = CGFloat(YGNodeLayoutGetLeft(item.yoga)), top = CGFloat(YGNodeLayoutGetTop(item.yoga))
                var o = CGPoint(x: base.x + left, y: base.y + top)
                let s = item.isAnonymous ? nil : item.owner?.style
                // clearance (CSS 2.1 §9.5.2): the border edge below the cleared floats' bottom, if above it
                let unshifted = o.y - NNFloats.applied(item, 0)
                var down: CGFloat = 0
                let c = NNFloats.clears(s, in: box.owner?.style)
                if c.left || c.right {
                    let bottom = placed.filter { $0.side == .left ? c.left : c.right }.map(\.rect.maxY).max() ?? -.greatestFiniteMagnitude
                    down = max(0, bottom - unshifted)
                }
                let root = NNFloats.isRoot(item)
                if root || item.kind != .container && item.kind != .text {
                    down = avoid(item, cb: cb, top: unshifted + down) - unshifted
                } else {
                    for i in 1...2 where NNFloats.shift(item, i, 0) { changed = true }
                }
                if NNFloats.shift(item, 0, down) { changed = true }
                o.y = unshifted + down
                if !root, item.kind == .text {
                    let runFloats = lines(item, origin: o) // floats met in its text, beside it on its max-content line
                    if contentSized, runFloats > 0 { widest = max(widest, beside((item.isAnonymous ? rowWidth : 0) + runFloats, textWidth)) }
                }
                else if !root, item.kind == .container { walk(item, origin: o) }
                // its bottom margin as collapsed, also when the container took it over (a last child's: Chrome places the
                // float below it); after an empty box, the end of the margins adjoining so far (not the next box's)
                let mb = CGFloat(YGNodeLayoutGetMargin(item.yoga, .bottom))
                cursor = o.y + size(item).height + (item.collapsesThrough ? item.strutBelow : item.collapsedBottom?.value ?? mb)
            }
            widest = max(widest, rowWidth)
        }

        /// Places a float in this context below `anchor` (CSS 2.1 §9.5.1); returns its max-content margin box width.
        mutating func place(_ f: NNBox, in parent: NNBox, origin: CGPoint, cb: CGRect, anchor: CGFloat) -> CGFloat {
            done.insert(ObjectIdentifier(f))
            let margins = { CGFloat(YGNodeLayoutGetMargin(f.yoga, .left) + YGNodeLayoutGetMargin(f.yoga, .right)) }
            // its max-content width (side by side with the others: the root's contribution), then shrink-to-fit in its
            // containing block (CSS 2.1 §10.3.5), its percentages against it
            var maxContent: CGFloat?, line = cb.width
            let block = f.floatBlockHeight.map { Float($0) } ?? .nan // its percentage heights' basis
            if f.owner?.style?[.width].number == nil {
                NNCalculateAtomicLayout(f.yoga, .nan, block)
                maxContent = CGFloat(YGNodeLayoutGetWidth(f.yoga)) + margins()
                // shrink-to-fit is at least the min-content width (a `pre` line wider than the containing block: Yoga's
                // fit-content would clamp it to the block); its percentages then resolve against that width
                let minContent = NNIntrinsic.minContentWidth(f) + margins()
                line = max(line, min(minContent, maxContent!))
            }
            NNCalculateAtomicLayout(f.yoga, Float(line), block)
            // (its width before Yoga rounds it to the pixel grid: rounded up, three `w-1/3` floats overflowed their line
            // by a device pixel and the third dropped below the others; NNMeasuredWidth), in browsers' layout units of
            // 1/64 px (Chrome, WebKit), whose floor lets `width: 33.34px` floats share 100 px as there
            let w = ((CGFloat(NNMeasuredWidth(f.yoga)) + margins()) * 64).rounded(.down) / 64
            let h = CGFloat(YGNodeLayoutGetHeight(f.yoga) + YGNodeLayoutGetMargin(f.yoga, .top) + YGNodeLayoutGetMargin(f.yoga, .bottom))
            let side = f.floatSide ?? .left
            var y = max(anchor, lastTop)
            let c = NNFloats.clears(f.owner?.style, in: parent.owner?.style) // a float's clear: below those floats
            if c.left || c.right { y = max(y, placed.filter { $0.side == .left ? c.left : c.right }.map(\.rect.maxY).max() ?? y) }
            var x = side == .left ? cb.minX : cb.maxX - w
            for _ in 0...placed.count {
                let band = self.band(y, max(h, 0.01), cb)
                if band.lowest == nil || band.right - band.left >= w - 0.01 {
                    x = side == .left ? band.left : band.right - w
                    break
                }
                y = band.lowest!
            }
            placed.append(Placed(rect: CGRect(x: x, y: y, width: w, height: h), side: side))
            lastTop = y
            f.floatOrigin = CGPoint(x: x - origin.x, y: y - origin.y) // its margin box in the container's border box
            f.applyLayout(origin: f.floatOrigin)
            return maxContent ?? w
        }

        /// The room between the floats that overlap rows `y` to `y + h` in containing block `cb`, and the highest
        /// bottom edge among them (nil: none overlaps).
        func band(_ y: CGFloat, _ h: CGFloat, _ cb: CGRect) -> (left: CGFloat, right: CGFloat, lowest: CGFloat?) {
            var left = cb.minX, right = cb.maxX, lowest: CGFloat?
            for p in placed where p.rect.minY < y + h && p.rect.maxY > y && p.rect.height > 0 {
                if p.side == .left { left = max(left, p.rect.maxX) } else { right = min(right, p.rect.minX) }
                lowest = min(lowest ?? p.rect.maxY, p.rect.maxY)
            }
            return (left, right, lowest)
        }

        /// A formatting context root, a table or a replaced box in the flow (CSS 2.1 §9.5): its border box beside the
        /// floats' margin boxes (an auto width narrows), moved down past them while it does not fit (its own width, or
        /// its min-content width when auto). Returns its border box's top.
        mutating func avoid(_ item: NNBox, cb: CGRect, top: CGFloat) -> CGFloat {
            let z = size(item)
            let s = item.isAnonymous ? nil : item.owner?.style
            let fixed = s?[.width].number != nil || item.kind == .image || item.kind == .hosted || item.kind == .table
            var need = fixed ? z.width : NNIntrinsic.minContentWidth(item)
            // `stretch` widths (CSS Sizing 4 §3.1) fill the room beside the floats as an auto width does (Chrome; WPT
            // stretch/bfc-next-to-float-2): with `width` or `max-width: stretch` the box fits where its min-content does,
            // with `min-width: stretch` where its own px width does (its laid-out width is last pass's stretch)
            let stretch: [(NNProp, (YGNodeRef, Float) -> Void)] = s.map { s in
                [(.width, YGNodeStyleSetWidth), (.minWidth, YGNodeStyleSetMinWidth), (.maxWidth, YGNodeStyleSetMaxWidth)].filter { NNYoga.isStretch(s[$0.0]) }
            } ?? []
            if let s, !stretch.isEmpty {
                let pb = s[.boxSizing].keyword == "content-box" ? edge(item, .left) + edge(item, .right) : 0
                need = stretch.contains { $0.0 != .minWidth } ? NNIntrinsic.minContentWidth(item, ownWidth: false)
                    : s[.width].number.map { CGFloat($0) + pb } ?? NNIntrinsic.minContentWidth(item)
            }
            let ml = NNFloats.baseMargin(item, 1), mr = NNFloats.baseMargin(item, 2)
            var y = top, l: CGFloat = 0, r: CGFloat = 0
            for _ in 0...placed.count {
                let band = self.band(y, max(z.height, 0.01), cb)
                guard let lowest = band.lowest else { break }
                let left = max(cb.minX + ml, band.left), right = min(cb.maxX - mr, band.right)
                if right - left >= need - 0.01 {
                    (l, r) = (left - (cb.minX + ml), (cb.maxX - mr) - right)
                    break
                }
                y = lowest
            }
            if NNFloats.shift(item, 1, l) { changed = true }
            if NNFloats.shift(item, 2, r) { changed = true }
            // the stretch size less what the floats take (the sync's value where none is beside it)
            if let s, let place = item.placement {
                for (p, set) in stretch {
                    guard let full = NNYoga.stretchWidth(p, s, place) else { continue }
                    let want = Float(max(0, full - l - r))
                    let cur = p == .width ? YGNodeStyleGetWidth(item.yoga) : p == .minWidth ? YGNodeStyleGetMinWidth(item.yoga) : YGNodeStyleGetMaxWidth(item.yoga)
                    if cur.unit != .point || abs(cur.value - want) > 0.001 { set(item.yoga, want); changed = true }
                }
            }
            return y
        }

        /// A text box in the flow (its border box at `origin`): the floats met in its text go on their lines (beside the
        /// line when they fit in what the content before them leaves, else below it), then its lines make room for every
        /// float placed so far.
        @discardableResult
        mutating func lines(_ item: NNBox, origin: CGPoint) -> CGFloat {
            guard let text = item.text else { return 0 }
            var floatsWidth: CGFloat = 0 // the max-content margin-box widths of the floats in its text
            let z = size(item)
            let content = CGRect(x: origin.x + edge(item, .left), y: origin.y + edge(item, .top),
                                 width: max(0, z.width - edge(item, .left) - edge(item, .right)), height: max(0, z.height - edge(item, .top) - edge(item, .bottom)))
            var met: [Int] = [] // where in the text each float this text places was met (placed's last entries)
            if !item.runFloats.isEmpty, let parent = item.owner?.box {
                let parentOrigin = CGPoint(x: origin.x - CGFloat(YGNodeLayoutGetLeft(item.yoga)), y: origin.y - CGFloat(YGNodeLayoutGetTop(item.yoga)))
                for (f, offset) in item.runFloats where f.floatSide != nil {
                    var anchor = content.minY
                    if let line = text.line(at: offset, width: content.width) {
                        let fw = CGFloat(YGNodeLayoutGetWidth(f.yoga) + YGNodeLayoutGetMargin(f.yoga, .left) + YGNodeLayoutGetMargin(f.yoga, .right))
                        // beside the line when the line's indent, the content before it and the float fit in the room the
                        // floats placed so far leave there (those met before it on that line count; this one is not
                        // placed yet: CSS 2.1 §9.5.1 rules 6-8), else below it
                        func fits(_ top: CGFloat, _ bottom: CGFloat, _ before: CGFloat) -> Bool {
                            let b = band(content.minY + top, max(bottom - top, 0.01), content)
                            return before + fw <= b.right - b.left + 0.01
                        }
                        if line.before < 0.01 { // starting its line: met at the end of the one before (where this one starts)
                            if let p = line.previous { anchor = content.minY + (fits(p.top, p.bottom, p.before) ? p.top : p.bottom) }
                        } else {
                            anchor = content.minY + (fits(line.top, line.bottom, line.indent + line.before) ? line.top : line.bottom)
                        }
                    }
                    floatsWidth += place(f, in: parent, origin: parentOrigin, cb: content, anchor: anchor)
                    met.append(offset)
                }
            }
            let mine = placed.count - met.count
            let ex = placed.enumerated().compactMap { i, p -> NNTextLayout.Exclusion? in
                guard p.rect.maxY > content.minY, p.rect.height > 0 else { return nil }
                let l = p.side == .left ? p.rect.maxX - content.minX : 0, r = p.side == .right ? content.maxX - p.rect.minX : 0
                // (one beside the box, not in it: 0 wide, kept only for a clearing `<br>`, NNTextLayout.Exclusion.isZero)
                guard l > 0 || r > 0 || text.clears else { return nil }
                return .init(top: p.rect.minY - content.minY, bottom: p.rect.maxY - content.minY, left: max(0, l), right: max(0, r),
                             at: i >= mine ? met[i - mine] : -1, side: p.side == .left ? 1 : 2)
            }
            if text.exclusions != ex {
                text.exclusions = ex
                YGNodeMarkDirty(item.yoga)
                changed = true
            }
            if ex.contains(where: { !$0.isZero }) { beside.append(item) }
            return floatsWidth
        }

        /// The root holds its floats (CSS 2.1 §10.6.7): an empty box after its content reaches their bottom margin edge,
        /// as wide as they are side by side at their max-content widths (its own max-content width counts them).
        mutating func spacer(_ root: NNBox) {
            guard root.kind == .container else { return }
            guard !placed.isEmpty else { // none left: the spacer goes
                if let sp = root.floatSpacer { root.floatSpacer = nil; root.setItems(root.items.filter { $0 !== sp }); changed = true }
                return
            }
            let bottom = placed.map(\.rect.maxY).max() ?? 0
            let sp: NNBox
            if let s = root.floatSpacer { sp = s } else {
                sp = NNBox(kind: .container, owner: root.owner, anonymous: true)
                YGNodeStyleSetAlignSelf(sp.yoga, .flexStart)
                YGNodeStyleSetFlexShrink(sp.yoga, 0)
                YGNodeStyleSetHeight(sp.yoga, 0)
                // at most the root's content width once it has one (a percentage is no limit in the max-content pass,
                // so the floats side by side are still its max-content contribution): Yoga's fit-content width of a
                // shrink-to-fit root (a float, an inline-block, an absolute box) is its children's widest, which made it
                // the floats' sum though they wrap (three 50 px floats in a 100 px containing block: 150, Chrome 100;
                // WPT fit-content-contribution-001); at least its widest float (one wider than the root still overflows)
                YGNodeStyleSetMaxWidthPercent(sp.yoga, 100)
                root.floatSpacer = sp
                root.setItems(root.items + [sp])
                changed = true
                return // laid out once where it sits
            }
            let inner = !root.sizeContainment.isEmpty
            let top = CGFloat(YGNodeLayoutGetTop(sp.yoga)) - (inner ? 0 : edge(root, .top)) // in the content box
            let height = max(0, bottom - top), width = (widest * 64).rounded(.up) / 64
            let cur = YGNodeStyleGetHeight(sp.yoga), curW = YGNodeStyleGetWidth(sp.yoga)
            if cur.unit != .point || abs(CGFloat(cur.value) - height) > 0.01 { YGNodeStyleSetHeight(sp.yoga, Float(height)); changed = true }
            // (its widest float, never more than the floats side by side: a float's percentage min-width laid out in a
            // max-content measure is of an unbounded line; WPT-layout-flexgrid-9 (D): `min-width: 200%` in an inline-block)
            let floor = min(((placed.map(\.rect.width).max() ?? 0) * 64).rounded(.up) / 64, width), curMin = YGNodeStyleGetMinWidth(sp.yoga)
            if curMin.unit != .point || abs(CGFloat(curMin.value) - floor) > 0.01 { YGNodeStyleSetMinWidth(sp.yoga, Float(floor)); changed = true }
            if curW.unit != .point || abs(CGFloat(curW.value) - width) > 0.01 {
                YGNodeStyleSetWidth(sp.yoga, Float(width)); changed = true
                for t in beside where !YGNodeIsDirty(t.yoga) { YGNodeMarkDirty(t.yoga) }
            }
        }
    }
}

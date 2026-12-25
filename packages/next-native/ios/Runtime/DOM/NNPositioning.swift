// `position: fixed` and `position: sticky`, which Yoga does not know.
// Fixed boxes leave their parent's layout and become absolute children of a viewport-sized root laid out on its
// own; its view lives in the document's `fixedView`, which the screen keeps above the scroll view. Sticky boxes lay
// out in flow and are then shifted, as the root scroll view scrolls, to stay within the viewport and their parent.
// A sticky box that paints above a fixed box (a higher z-index, or an equal one later in the document; both in the same
// stacking context, the root's or one that only orders) is painted in the fixed layer instead (`raise`, tailadmin's
// z-99999 header over its z-50 drawer), placed there by the same sticky pass (its sticky position minus the scroll offset); every other sticky box stays.

import UIKit
import yoga

final class NNPositioning {
    /// A viewport-sized box whose children are the fixed boxes (insets resolve against it).
    let fixedRoot = NNBox(kind: .container, owner: nil)
    private(set) var fixed: [NNBox] = []
    private(set) var sticky: [NNBox] = []
    /// Document order of the fixed and sticky boxes (collected in one tree walk): the order among equal z-indexes.
    private var fixedOrder: [Int] = [], stickyOrder: [Int] = [], collected = 0
    /// The sticky boxes painted in the fixed layer (`raise`), with their document order.
    private(set) var raised: [NNBox] = []
    private var raisedOrder: [Int] = []

    /// The inline-blocks alone on their lines synced inside fixed boxes this flush: aligned on their line boxes once the
    /// fixed layer is laid out (a badge in a fixed header; NNIntrinsic.LineAlignment).
    private var inlineBlocks: [NNBox] = []

    /// Collected while the tree is synced: call before a flush walks the tree.
    func begin() { fixed = []; sticky = []; inlineBlocks = []; fixedOrder = []; stickyOrder = []; collected = 0; presenting = [] }
    func addFixed(_ box: NNBox) { fixed.append(box); fixedOrder.append(collected); collected += 1 }
    /// The top layer's boxes in their order (DOM/NNTopLayer).
    func setFixed(_ boxes: [NNBox]) { fixed = boxes; fixedOrder = Array(boxes.indices) }
    func addSticky(_ box: NNBox) { sticky.append(box); stickyOrder.append(collected); collected += 1 }
    /// Sticky boxes in presented containers (an overlay's or route sheet's content, laid out apart from the page by
    /// NNDocument.layoutPresented), per container root: kept across the page's flushes until that root lays out again
    /// or leaves its container; `presenting`: collected while one lays out (its sync).
    private(set) var presented: [(root: NNBox, boxes: [NNBox])] = []
    var presenting: [NNBox] = []
    /// The sticky boxes collected since `mark` are `root`'s (its layout's end).
    func present(_ root: NNBox, from mark: Int) {
        let boxes = Array(presenting[min(mark, presenting.count)...])
        presenting.removeSubrange(min(mark, presenting.count)...)
        presented.removeAll { $0.root === root }
        if !boxes.isEmpty { presented.append((root, boxes)) }
    }
    func addInlineBlocks(_ boxes: [NNBox]) { inlineBlocks += boxes }

    /// `bleed`: how far a box on the viewport's bottom edge extends its background below it (under the home
    /// indicator, like a native bar); its content stays in the viewport.
    /// `floats`: the document's (the floats in fixed boxes are placed here, against this layout).
    func layoutFixed(viewport: CGSize, bleed: CGFloat, document: UIView, floats: NNFloats.Pass? = nil) {
        for box in fixed { placeStatic(box, in: document) }
        fixedRoot.floatScope = true
        fixedRoot.setItems(fixed)
        YGNodeStyleSetWidth(fixedRoot.yoga, Float(viewport.width))
        YGNodeStyleSetHeight(fixedRoot.yoga, Float(viewport.height))
        YGNodeCalculateLayout(fixedRoot.yoga, Float(viewport.width), Float(viewport.height), .LTR)
        fixedRoot.applyLayout()
        // inline-blocks alone on their lines: their baselines are known now, their margins take up their line boxes
        if !inlineBlocks.isEmpty {
            var lines = NNIntrinsic.LineAlignment(inlineBlocks)
            while lines.next() {
                YGNodeCalculateLayout(fixedRoot.yoga, Float(viewport.width), Float(viewport.height), .LTR)
                fixedRoot.applyLayout()
            }
        }
        // floats in fixed boxes, placed against this layout, the layer laid out again until nothing moves (as the
        // document's float loop: NNDocument.layout, DOM/NNFloats)
        if let floats, !floats.isEmpty, !fixed.isEmpty {
            for _ in 0..<6 {
                guard floats.run(layer: fixed) else { break }
                YGNodeCalculateLayout(fixedRoot.yoga, Float(viewport.width), Float(viewport.height), .LTR)
                fixedRoot.applyLayout()
            }
        }
        for box in fixed where bleed > 0 && box.layoutFrame.maxY >= viewport.height - 0.5 {
            box.view.bounds.size.height = box.layoutFrame.height + bleed
            box.view.center.y = box.layoutFrame.midY + bleed / 2
        }
    }

    /// A fixed box whose insets are both auto on an axis sits at its static position there (CSS 2.1 §10.3.7, §10.6.4):
    /// where it would be in its parent's flow, at the parent's content start (a flex container's, as its only item)
    /// and, in block flow, below the in-flow box before it; in the document at the scroll origin (it keeps that place in
    /// the viewport as the page scrolls). Left to right only.
    private func placeStatic(_ box: NNBox, in document: UIView) {
        guard let el = box.owner, let s0 = el.style, let parent = box.staticParent, parent.view.isDescendant(of: document) else { return }
        let s = NNAnchors.used(el, s0) // (the insets an anchor placed: DOM/NNAnchors)
        let auto = NNStyleValue.keyword("auto")
        let autoX = s[.left] == auto && s[.right] == auto, autoY = s[.top] == auto && s[.bottom] == auto
        guard autoX || autoY else { return }
        // the parent's place in the laid-out page (relative offsets in, as Chrome; inner scroll offsets and sticky
        // shifts out: Chrome 157 keeps the static position where layout put it, as Android sums its frames)
        var origin = CGPoint.zero, b: NNBox? = parent
        while let cur = b { origin.x += cur.layoutFrame.minX; origin.y += cur.layoutFrame.minY; b = cur.parentBox }
        let edge = { (e: YGEdge) in CGFloat(YGNodeLayoutGetPadding(parent.yoga, e) + YGNodeLayoutGetBorder(parent.yoga, e)) }
        if autoX { YGNodeStyleSetPosition(box.yoga, .left, Float(origin.x + edge(.left))) }
        if autoY {
            let block = parent.kind == .container && !(parent.owner?.style?.display ?? "").hasSuffix("flex")
            let y = block ? box.staticAfter.map(\.flowBottom) : nil
            YGNodeStyleSetPosition(box.yoga, .top, Float(origin.y + (y ?? edge(.top))))
        }
    }

    /// Sticky boxes over fixed boxes (CSS 2.1 Appendix E: by z-index, then document order, in the same stacking
    /// context: the root's, or one that only orders) are painted in the fixed layer, which the screen keeps above the
    /// page: there among the fixed boxes by z-index (zPosition) and document order (subview order), hit-tested before
    /// the page as on the web. Only boxes whose scrollport is the page's (`scrollsWithPage`) move, so they lose no clip
    /// and keep their position in the page; `updateSticky` places them. Only shown fixed boxes that the sticky box can
    /// meet on screen count (`reachable`). A box no longer
    /// above one (the drawer closed, a navigation, a resize) goes back under its parent. After `layoutFixed`; pages
    /// without fixed boxes or sticky ones do nothing.
    func raise(document: UIView) {
        guard !raised.isEmpty || !fixed.isEmpty && !sticky.isEmpty else { return }
        var wanted: [(box: NNBox, order: Int)] = []
        let viewport = CGRect(origin: .zero, size: fixedRoot.layoutFrame.size) // (the view's bounds reach below: clipFixedLayer)
        // the fixed boxes that paint or take touches (not `visibility: hidden`, not a transparent `pointer-events: none`
        // backdrop kept for its transition) where they are on screen (their frames moved by their transforms), or moving
        // (a transform's transition: a drawer sliding shut stays above the header until it is gone; anywhere then).
        // A sticky box is raised only over one its reachable rect meets: a raised box loses the page's pans (touches on
        // the fixed layer do not scroll the page) and paints above page content with a higher z-index, so a header is
        // not raised for a bottom bar it never reaches (or tailadmin's closed drawer, off screen)
        let shown: [CGRect?] = fixed.map { b in
            if let s = b.owner?.style, s[.visibility].keyword == "hidden" || s[.visibility].keyword == "collapse"
                || (s[.opacity].number ?? 1) <= 0 && s[.pointerEvents].keyword == "none" { return nil }
            if b.view.animatesStacking { return .infinite }
            let f = b.view.frame.intersection(viewport)
            return f.isNull || f.isEmpty ? nil : f
        }
        let contexts = fixed.map { Self.context(of: $0.staticParent) }
        for (i, box) in sticky.enumerated() {
            guard case let .some(context) = Self.scrollsWithPage(box) else { continue }
            let z = box.view.layer.zPosition
            let below = fixed.indices.compactMap { j -> CGRect? in
                let fz = fixed[j].view.layer.zPosition
                guard let f = shown[j], contexts[j] === context, fz < z || fz == z && fixedOrder[j] < stickyOrder[i] else { return nil }
                return f
            }
            guard !below.isEmpty, var reach = reachable(box, document: document, viewport: viewport.size) else { continue }
            var meets = below.contains { $0.intersects(reach) }
            if !meets { // its descendants out of its box (a menu below a header) go with it
                let e = Self.extent(box)
                reach = CGRect(x: reach.minX + e.minX, y: reach.minY + e.minY, width: reach.width - box.layoutFrame.width + e.width,
                               height: reach.height - box.layoutFrame.height + e.height)
                meets = below.contains { $0.intersects(reach) }
            }
            if meets { wanted.append((box, stickyOrder[i])) }
        }
        for box in raised where !wanted.contains(where: { $0.box === box }) {
            box.paintHost = nil
            box.hostOffset = .zero
            box.view.removeFromSuperview()
            guard let parent = box.parentBox else { continue } // left the tree
            parent.view.contentView.addSubview(box.view)
            NNStacking.order(parent) // in its items' order again
            let f = box.layoutFrame
            if !f.isNull { box.view.center = CGPoint(x: f.midX, y: f.midY) }
        }
        raised = wanted.map(\.box)
        raisedOrder = wanted.map(\.order)
        placeRaised()
    }

    /// The page's fixed layer clips at the viewport's top and sides, as a browser's viewport: a header hidden above it
    /// (Racketshop's `top: -120px` while its intro plays, a `translateY(-100%)` one) stays out of the status bar's band
    /// (racketshop-iphone-followups, C-199); below, `bleed` further (a bottom bar's background under the home indicator).
    /// Not while a raised sticky box is in it (its background extends into the status bar's band: `bleedTop`). After
    /// `raise`. Android: NNScreen.kt clipFixedLayer (lockstep).
    func clipFixedLayer(bleed: CGFloat) {
        let v = fixedRoot.view, height = fixedRoot.layoutFrame.height + bleed
        guard height.isFinite else { return }
        if v.clipsToBounds != raised.isEmpty { v.clipsToBounds = raised.isEmpty }
        if v.bounds.height != height { v.bounds.size.height = height; v.center.y = fixedRoot.layoutFrame.minY + height / 2 } // (`place`: again on a resize)
    }

    /// The fixed layer's views in their paint order again (the fixed boxes, the raised sticky boxes among them): a pop
    /// lowered the page below's under the outgoing page while it ran (Navigation/NNSegmentTransition).
    func restack() {
        fixedRoot.restackItems()
        fixedRoot.view.arrangeDecorations()
        placeRaised()
    }

    private func placeRaised() {
        let layer = fixedRoot.view.contentView
        for (box, order) in zip(raised, raisedOrder) { // before the first fixed box after it in the document
            box.paintHost = fixedRoot
            let subviews = layer.subviews
            if let next = fixedOrder.firstIndex(where: { $0 > order }).map({ fixed[$0].view }), next.superview === layer {
                if let a = subviews.firstIndex(of: box.view), let b = subviews.firstIndex(of: next), a == b - 1 { continue }
                layer.insertSubview(box.view, belowSubview: next)
            } else if subviews.last !== box.view { layer.addSubview(box.view) }
        }
    }

    /// Where a sticky box whose scrollport is the page's can be on screen (viewport coordinates): the hull of its places
    /// at the page's first and last scroll offsets (its screen position only moves one way as the page scrolls; the
    /// page does not scroll sideways).
    private func reachable(_ box: NNBox, document: UIView, viewport: CGSize) -> CGRect? {
        guard let s = box.owner?.style, let container = box.parentBox?.view.contentView else { return nil } // its frame's space
        let frame = box.layoutFrame, origin = container.convert(CGPoint.zero, to: document)
        let limits = Self.limits(box, s, container: container)
        var hull = CGRect.null
        for y in [0, max(0, document.bounds.height - viewport.height)] {
            let top = y - origin.y
            let d = Self.shift(frame.minY, frame.maxY, top, top + viewport.height, s[.top].number, s[.bottom].number, limits.lo.y, limits.hi.y)
            let dx = Self.shift(frame.minX, frame.maxX, -origin.x, viewport.width - origin.x, s[.left].number, s[.right].number, limits.lo.x, limits.hi.x)
            hull = hull.union(frame.offsetBy(dx: origin.x + dx, dy: origin.y + d - y))
        }
        return hull
    }

    /// A box with its in-flow and positioned descendants (up to boxes that clip), in its own coordinates.
    private static func extent(_ box: NNBox) -> CGRect {
        var r = CGRect(origin: .zero, size: box.layoutFrame.size)
        guard box.owner?.style?.clipsContent != true else { return r }
        for item in box.items where !item.layoutFrame.isNull {
            r = r.union(extent(item).offsetBy(dx: item.layoutFrame.minX, dy: item.layoutFrame.minY))
        }
        return r
    }

    /// A sticky box's shift on one axis (its container's coordinates): `lo`...`hi` its edges, `portLo`...`portHi` its
    /// scrollport's, the insets, and its containing block's content box as `limitLo`...`limitHi`.
    static func shift(_ lo: CGFloat, _ hi: CGFloat, _ portLo: CGFloat, _ portHi: CGFloat, _ insetLo: Double?, _ insetHi: Double?,
                              _ limitLo: CGFloat, _ limitHi: CGFloat) -> CGFloat {
        if let inset = insetLo.map({ CGFloat($0) }), lo < portLo + inset { return max(min(portLo + inset - lo, limitHi - hi), 0) }
        if let inset = insetHi.map({ CGFloat($0) }), hi > portHi - inset { return min(max(portHi - inset - hi, limitLo - lo), 0) }
        return 0
    }

    /// The content box a sticky box stays in, in its container's coordinates (its margins taken off; `lo` its top-left,
    /// `hi` its bottom-right): its parent's; a table part's is the table's (CSS 2.1 §17.4, Position 3 §3.4; Chrome: a
    /// sticky <th> stays on screen while the table does, not its row), `table`.
    static func limits(_ box: NNBox, _ s: NNComputedStyle, container: UIView) -> (lo: CGPoint, hi: CGPoint, table: NNBox?) {
        var block = (container as? NNBoxView)?.box ?? (container.superview as? NNBoxView)?.box
        var size = container.bounds.size, shift = CGPoint.zero // the block's origin in the container's coordinates
        // a scroll container's child: its containing block runs the whole scrollable overflow, not the visible part
        // (Chrome: a direct child `sticky top-0` header of an `overflow-y-auto` box stays stuck to its end; Android's
        // container is the content group, sized to it)
        if container is UIScrollView, let extent = (container.superview as? NNBoxView)?.contentExtent {
            size = CGSize(width: max(size.width, extent.width), height: max(size.height, extent.height))
        }
        let table = s.display.hasPrefix("table-") ? Self.table(above: box) : nil
        if let table {
            block = table
            size = table.layoutFrame.size
            let o = container.convert(CGPoint.zero, to: table.view)
            shift = CGPoint(x: -o.x, y: -o.y)
        }
        let pad = { (e: YGEdge) in block.map { CGFloat(YGNodeLayoutGetPadding($0.yoga, e) + YGNodeLayoutGetBorder($0.yoga, e)) } ?? 0 }
        let m = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        return (CGPoint(x: shift.x + pad(.left) + m(.marginLeft), y: shift.y + pad(.top) + m(.marginTop)),
                CGPoint(x: shift.x + size.width - pad(.right) - m(.marginRight), y: shift.y + size.height - pad(.bottom) - m(.marginBottom)), table)
    }

    /// The table box a table part (row group, row, cell) is in: its containing block.
    private static func table(above box: NNBox) -> NNBox? {
        var p = box.parentBox
        while let cur = p, cur.kind != .table { p = cur.parentBox }
        return p
    }

    /// The stacking context a sticky box paints in when its scrollport is the page's: `.some(nil)` the root's, `.some(b)`
    /// an ancestor's that only orders (a positioned z-index, `isolation`: tailadmin's `body { relative z-1 }`; a group
    /// effect such as opacity or a filter would be lost in the fixed layer; such a context hosted in an ancestor's, as a
    /// z-index under a plain parent is, counts too: the root's stacking context needs no z-index of its own); nil: not
    /// movable (a clip or scroll container, a box another box hosts or may host that makes no such context
    /// (DOM/NNStacking candidates), another stacking context, a virtual row, an overlay).
    private static func scrollsWithPage(_ box: NNBox) -> NNBox?? {
        var p = box.parentBox, context: NNBox?
        while let cur = p {
            if cur.placement?.isRoot == true { return .some(context) }
            if !cur.isAnonymous {
                guard let s = cur.owner?.style, !s.clips else { return nil }
                if NNBoxView.isStackingContext(s, flexOrGridItem: cur.placement?.flexOrGridItem == true, animated: cur.view.animatesStacking) {
                    // re-hosted or not (a z-index under a parent that is no stacking context paints in an ancestor's,
                    // NNStacking: tailadmin's `body { relative z-1 }` under a plain wrapper), it paints its content
                    guard !cur.view.animatesStacking, Self.ordersOnly(s) else { return nil }
                    if context == nil { context = cur }
                } else if cur.stackingCandidate || cur.paintHost != nil { return nil }
            }
            p = cur.parentBox
        }
        return nil
    }

    /// The stacking context a fixed box paints in (its static parent's chain; nil: the root's).
    private static func context(of parent: NNBox?) -> NNBox? {
        var p = parent
        while let cur = p, cur.placement?.isRoot != true {
            if !cur.isAnonymous, let s = cur.owner?.style,
               NNBoxView.isStackingContext(s, flexOrGridItem: cur.placement?.flexOrGridItem == true, animated: cur.view.animatesStacking) { return cur }
            p = cur.parentBox
        }
        return nil
    }

    /// A stacking context made by a z-index or `isolation` alone (no opacity, transform, filter, mask, clip-path, blend,
    /// backdrop, perspective, containment).
    private static func ordersOnly(_ s: NNComputedStyle) -> Bool {
        (s[.opacity].number ?? 1) >= 1 && NNTransform.isIdentity(s) && (s[.filter].list ?? []).isEmpty && (s[.backdropFilter].list ?? []).isEmpty
            && s[.perspective].number == nil && s[.transformStyle].keyword != "preserve-3d" && (s[.mixBlendMode].keyword ?? "normal") == "normal"
            && s[.clipPath] == .keyword("none") && s[.mask] == .keyword("none") && !s.containment.isContainer
    }

    /// Shifts sticky boxes for the visible part of the document (`viewport` in document view coordinates), or of the
    /// nearest scroll view around them (an `overflow: auto|scroll` box is their scrollport, as in CSS).
    /// `bleedTop`: the status bar's height above the viewport. A `top: 0` box at the top of the page's viewport extends
    /// its background up into it, as a navigation bar does, so the page scrolls under the bar and not visibly between
    /// the status bar and the bar (its content stays in the viewport).
    /// A sticky box extends its background into the status bar area (the last `updateSticky`).
    private(set) var bleedsTop = false

    /// A box whose `overflow` clips on an axis without scrolling on either (`hidden`: no scroll view of its own, NNBoxView).
    static func clipsAsScroller(_ s: NNComputedStyle) -> Bool {
        let x = s[.overflowX].keyword ?? "visible", y = s[.overflowY].keyword ?? "visible"
        let scrolls = x == "auto" || x == "scroll" || y == "auto" || y == "scroll"
        return (x == "hidden" || y == "hidden") && !scrolls
    }

    func updateSticky(viewport: CGRect, documentView: UIView, bleedTop: CGFloat = 0) {
        bleedsTop = false
        var lastPort: (view: UIView, rect: CGRect)?
        for box in sticky { place(box, viewport: viewport, documentView: documentView, walkTop: documentView, bleedTop: bleedTop, lastPort: &lastPort) }
        // in a presented container: against its nearest scroll view or clip (the overlay's own when its content is taller),
        // else its window (CSS: the viewport)
        // (their math in the content's own coordinates: UIKit scales a sheet's container when another one stacks)
        presented.removeAll { $0.root.view.superview == nil }
        for (root, boxes) in presented {
            guard let coords = root.view.superview else { continue }
            let port = coords.window.map { coords.convert($0.bounds, from: $0) } ?? coords.bounds
            lastPort = nil
            for box in boxes { place(box, viewport: port, documentView: coords, walkTop: nil, bleedTop: 0, lastPort: &lastPort) }
        }
    }

    /// `documentView`: the coordinates of `viewport` and of the math; `walkTop`: where the search for a scrollport stops.
    private func place(_ box: NNBox, viewport: CGRect, documentView: UIView, walkTop: UIView?, bleedTop: CGFloat,
                       lastPort: inout (view: UIView, rect: CGRect)?) {
        let isRaised = box.paintHost === fixedRoot // its view in the fixed layer: its container is its parent's
        guard let s = box.owner?.style, let container = isRaised ? box.parentBox?.view.contentView : box.view.superview else { return }
        let frame = box.layoutFrame
        let origin = container.convert(CGPoint.zero, to: documentView)
        var scrollport: UIView?, v: UIView? = container
        while let cur = v, cur !== walkTop {
            if cur is UIScrollView, let owner = cur.superview { scrollport = owner; break }
            // `overflow: hidden` makes a scroll container that the user does not scroll: the nearest one is the
            // box's scrollport too (CSS Position 3 §3.4, Chrome: a sticky box in a clipped box sticks to its edges)
            if let b = cur as? NNBoxView, b !== box.view, let bs = b.style, Self.clipsAsScroller(bs) {
                scrollport = b; break
            }
            v = cur.superview
        }
        // Moving a sticky child cannot move its own scrollport. Only reuse the previous
        // rectangle: an intervening sticky ancestor could have moved a nested scrollport.
        let port: CGRect
        if let scrollport {
            if let lastPort, lastPort.view === scrollport { port = lastPort.rect }
            else {
                port = scrollport.convert(scrollport.bounds, to: documentView)
                lastPort = (scrollport, port)
            }
        } else {
            port = viewport
            lastPort = nil
        }
        let top = port.minY - origin.y, bottom = port.maxY - origin.y
        // the sticky box never leaves its containing block's content box (`limits`); the inline axis: `left` /
        // `right` against the scrollport's sides
        let (lo, hi, table) = Self.limits(box, s, container: container)
        let dy = Self.shift(frame.minY, frame.maxY, top, bottom, s[.top].number, s[.bottom].number, lo.y, hi.y)
        let dx = Self.shift(frame.minX, frame.maxX, port.minX - origin.x, port.maxX - origin.x, s[.left].number, s[.right].number, lo.x, hi.x)
        let atTop = scrollport == nil && s[.top].number == 0 && frame.minY + dy <= top + 0.5 && box.view.contentView === box.view
        let bleed = atTop ? bleedTop : 0
        if bleed > 0 { bleedsTop = true }
        let bounds = CGRect(x: 0, y: -bleed, width: frame.width, height: frame.height + bleed)
        if box.view.bounds != bounds { box.view.bounds = bounds }
        var center = CGPoint(x: frame.midX + dx, y: frame.midY + dy - bleed / 2)
        if isRaised { // in the fixed layer, whose origin is the viewport's: the page's position minus the scroll offset
            box.hostOffset = CGPoint(x: origin.x - viewport.minX, y: origin.y - viewport.minY)
            center.x += box.hostOffset.x
            center.y += box.hostOffset.y
        }
        if box.view.center != center { box.view.center = center }
        if let table { // shifted out of its row: its rows and groups paint above the later in-flow ones (a positioned box's place)
            var p = box.parentBox
            while let b = p, b !== table { b.view.stickyLift = dx != 0 || dy != 0; p = b.parentBox }
        }
    }
}

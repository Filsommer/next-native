// Scroll anchoring for content changes (CSS Scroll Anchoring 1, as Chrome does it): a scroller scrolled away from its top
// keeps what is in view in place when content above it changes size (pictures arriving without a size, a banner
// expanding, rows prepended, a Suspense boundary resolving, a details opening). Every scroller has its own anchor: the
// page, and each overflow box scrolled away from its top (an app shell's `main overflow-y-auto`, a chat pane, a table in
// a card). Before a flush's first layout each anchor is chosen, or kept while its scroller has not scrolled since it was
// chosen (then only its y is read: no walk); after the flush each scroller scrolls by how far its anchor moved, which
// its scroll listeners hear as a scroll. A viewport resize is anchored by the screen (NNScreenController.scrollAnchor),
// not here. Kotlin twin: NNDocument.anchorBeforeLayout / anchorAfterLayout.

import UIKit

/// One scroller's anchor (the page's or an overflow box's) and the code they share.
struct NNAnchor {
    weak var box: NNBox?
    weak var owner: NNElement?
    /// The scroller's offset when the anchor was chosen or last anchored: another offset means it scrolled (a new walk).
    var top: CGFloat = -1
    /// The anchor's y in its scroller before this flush's layout (nil: nothing to anchor in this flush).
    var before: CGFloat?

    /// Before a layout: keeps the anchor while its scroller is still at `top` (only its y is read), else chooses one
    /// (§2.2) among the scroller's boxes in view between `top` and `bottom`. `origin`: the scroller's own y in the
    /// coordinates `top` is in (the page's root box: its layout y; an overflow box: 0, its content's).
    mutating func take(in scroller: NNBox, origin: CGFloat, top: CGFloat, bottom: CGFloat) {
        if self.top == top, let b = box, b.owner === owner, b.owner?.style?[.overflowAnchor].keyword != "none",
           let y = Self.y(of: b, in: scroller, origin: origin) {
            before = y
            return
        }
        guard let (b, y) = NNDocument.anchorCandidate(in: scroller, origin: origin, top: top, bottom: bottom) else { box = nil; before = nil; return }
        box = b
        owner = b.owner
        self.top = top
        before = y
    }

    /// After the layout: how far the anchor moved in its scroller; nil when nothing was noted or it left the scroller
    /// (into the fixed layer, a sheet, removed: dropped with no adjustment, as Chrome). A box replaced by a restyle (an
    /// element restyled into another kind of box) is followed through its element.
    mutating func moved(in scroller: NNBox, origin: CGFloat) -> CGFloat? {
        guard let before else { return nil }
        self.before = nil
        guard var b = box else { return nil }
        if b.owner !== owner, let nb = owner?.box { b = nb; box = nb }
        guard let after = Self.y(of: b, in: scroller, origin: origin) else { box = nil; return nil }
        return after - before
    }

    /// The box's y in its scroller: `origin` plus its layout offset in each box around it up to the scroller (transforms
    /// and sticky offsets are not layout); nil when it is no longer inside it.
    static func y(of box: NNBox, in scroller: NNBox, origin: CGFloat) -> CGFloat? {
        var y = origin
        var b: NNBox? = box
        while let cur = b, cur !== scroller {
            guard !cur.layoutFrame.isNull else { return nil }
            y += cur.layoutFrame.minY
            b = cur.parentBox
        }
        return b == nil ? nil : y
    }
}

/// An overflow box scrolled away from its top, with its anchor (registered when it scrolls: NNBoxView).
final class NNBoxAnchor {
    weak var scroller: NNBox?
    var anchor = NNAnchor()
    /// Its offset before this flush's layout: a virtual list inside it moves it during the layout (its own row
    /// anchoring, NNVirtualList.update), which moved the anchor with it when the list ends above the anchor.
    var offsetBefore: CGFloat = 0
    init(_ scroller: NNBox) { self.scroller = scroller }
}

struct NNScrollAnchoring {
    /// The page's anchor.
    var page = NNAnchor()
    /// A resolved fragment supersedes both the old page anchor and any row correction
    /// calculated before the router scrolled. Nested layouts can calculate new corrections.
    private(set) var fragmentNavigation = 0
    mutating func didNavigateToFragment() {
        page = NNAnchor()
        fragmentNavigation &+= 1
    }
    /// The page's anchor y before this flush's layout (nil: the page anchors nothing in this flush).
    var before: CGFloat? { page.before }
    /// The viewport the last layout had: a new one is a resize (the screen anchors it).
    var viewport: CGSize = .zero
    /// The anchors were noted for this flush (`anchorBeforeLayout` runs once until `anchorAfterLayout`).
    var noted = false
    /// Overflow boxes scrolled away from their top, each with its own anchor.
    var boxes: [NNBoxAnchor] = []
    /// An adjustment is scrolling a box (its scroll callback is not a scroll that drops the box's anchor).
    var adjusting = false
    /// The page scrolls virtual lists did since the last anchoring (their own row anchoring, `updateVirtualLists`): a
    /// list's that is not the anchor moved the anchor with it already (it ends above it), so it is not anchored again.
    var listShifts: [(list: NNVirtualList, by: Double)] = []
}

extension NNDocument {
    /// Before a layout (`layout(_:shift:)`): each scroller's anchor and its y, once per flush.
    func anchorBeforeLayout(_ rootBox: NNBox) {
        guard !anchoring.noted else { return }
        anchoring.noted = true
        let viewport = CGSize(width: env.width, height: env.height)
        defer { anchoring.viewport = viewport }
        let resized = viewport != anchoring.viewport
        if !anchoring.boxes.isEmpty { anchorBoxesBeforeLayout(resized: resized) }
        let top = virtual.visibleRect.minY
        // the page: scrolled, no finger on it, the same viewport, and `overflow-anchor: none` on neither the root nor
        // the body (§2.3: the viewport's scroller opts out)
        guard !resized, top > 0.5, !virtual.visibleRect.isEmpty,
              let screen = NNScreenController.of(self), !screen.scrollView.isTracking, anchorsPage else { anchoring.page.box = nil; return }
        anchoring.page.take(in: rootBox, origin: rootBox.layoutFrame.isNull ? 0 : rootBox.layoutFrame.minY, top: top, bottom: top + CGFloat(env.height))
    }

    /// After the flush (or a virtual list's own layout): each scroller scrolls by its anchor's move.
    func anchorAfterLayout() {
        let listShifts = anchoring.listShifts
        anchoring.listShifts.removeAll(keepingCapacity: true)
        guard anchoring.noted else { return }
        anchoring.noted = false
        if !anchoring.boxes.isEmpty { anchorBoxesAfterLayout() }
        guard anchoring.page.before != nil, let rootBox = root?.box,
              let moved = anchoring.page.moved(in: rootBox, origin: rootBox.layoutFrame.isNull ? 0 : rootBox.layoutFrame.minY) else { return }
        // UIKit may already have clamped contentOffset as contentSize shrank. Anchor from the
        // pre-layout position. Growth above the anchor is included in moved, but a virtual
        // anchor's own row correction isn't (its top didn't move).
        guard abs(moved) >= 0.01 || !listShifts.isEmpty, let scroll = NNScreenController.of(self)?.scrollView else { return }
        let owner = anchoring.page.owner
        let rows = listShifts.reduce(0) { $1.list.container === owner ? $0 + $1.by : $0 }
        let top = -scroll.adjustedContentInset.top
        let end = max(top, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
        let target = min(max(anchoring.page.top + moved + CGFloat(rows), top), end)
        let shift = target - scroll.contentOffset.y
        if abs(shift) >= 0.01 { applyVirtualShift(Double(shift)) } // the screen's scroll reports it to window listeners
        anchoring.page.top = virtual.visibleRect.minY
    }

    /// An overflow box scrolled (its scroll view's delegate, a script's scroll of an `overflow: hidden` box): it anchors
    /// its content from now on, while it is away from its top.
    func boxScrolled(_ box: NNBox) {
        if let a = anchoring.boxes.first(where: { $0.scroller === box }) {
            // scrolled between this flush's reading of its anchor and the adjustment, not by a virtual list's own row
            // anchoring or by the adjustment itself: a new anchor after this scroll, as Chrome (no adjustment now)
            if a.anchor.before != nil, !virtual.updating, !anchoring.adjusting { a.anchor.before = nil }
            return
        }
        guard Self.scrollTop(box) ?? 0 > 0.5 else { return }
        anchoring.boxes.append(NNBoxAnchor(box))
    }

    private func anchorBoxesBeforeLayout(resized: Bool) {
        anchoring.boxes.removeAll { a in
            guard let s = a.scroller, s.owner?.box === s, let top = Self.scrollTop(s), top > 0.5 else { return true } // gone, at its top
            a.offsetBefore = top
            // no finger on it, not opted out (§2.3), and not resized with the viewport (the screen's anchoring)
            if resized || (s.view.contentHost as? UIScrollView)?.isTracking == true || s.owner?.style?[.overflowAnchor].keyword == "none" {
                a.anchor.box = nil; a.anchor.before = nil
            } else {
                a.anchor.take(in: s, origin: 0, top: top, bottom: top + s.layoutFrame.height)
            }
            return false
        }
    }

    private func anchorBoxesAfterLayout() {
        for a in anchoring.boxes where a.anchor.before != nil {
            guard let s = a.scroller, let moved = a.anchor.moved(in: s, origin: 0), let now = Self.scrollTop(s) else { continue }
            let range = max(s.view.contentExtent.height - s.layoutFrame.height, 0)
            let target = CGFloat(NNScrollMath.anchoredOffset(before: Double(a.offsetBefore), now: Double(now), moved: Double(moved),
                                                             anchorIsList: a.anchor.box?.kind == .virtual, range: Double(range)))
            if abs(target - now) >= 0.01 { anchoring.adjusting = true; Self.setScrollTop(s, target, in: self); anchoring.adjusting = false }
            a.anchor.top = Self.scrollTop(s) ?? target
        }
    }

    /// An overflow box's vertical scroll offset (CSS px), nil when it is no scroller anchoring applies to (a carousel's
    /// offsets are its slides', a snap container re-snaps itself: NNBoxView.layoutSubviews).
    static func scrollTop(_ box: NNBox) -> CGFloat? {
        let v = box.view
        if v.carousel != nil || (box.owner?.style?[.scrollSnapType].keyword ?? "none") != "none" { return nil }
        if let sv = v.contentHost as? UIScrollView { return sv.contentOffset.y }
        return v.scriptAxes.y ? v.scriptOffset.y : nil
    }

    /// Scrolls an overflow box to `y` (within its scrollable overflow: NNScrollMath.anchoredOffset); its scroll listeners
    /// hear of it.
    static func setScrollTop(_ box: NNBox, _ y: CGFloat, in document: NNDocument) {
        let v = box.view
        if let sv = v.contentHost as? UIScrollView {
            // past the old range (a box at its end, content grown above): the content's new size first
            // (NNBoxView.layoutSubviews sets it later), else UIKit brings the offset back into the old range; a shrunk
            // one keeps its size until then (setting it first would clamp the offset: one more scroll event)
            if y > sv.contentSize.height - sv.bounds.height { sv.contentSize = v.contentExtent }
            sv.contentOffset.y = y
        } else {
            v.scrollByScript(to: CGPoint(x: v.scriptOffset.x, y: y), in: document)
        }
    }

    /// `overflow-anchor` of the root and the body: `none` turns the page's anchoring off.
    private var anchorsPage: Bool {
        guard let root else { return false }
        if root.style?[.overflowAnchor].keyword == "none" { return false }
        return root.children.first(where: { $0.tag == "body" })?.style?[.overflowAnchor].keyword != "none"
    }

    /// CSS Scroll Anchoring 1 §2.2's selection over the box tree under `scroller` (whose own y is `origin`): in document
    /// order the first box entirely in view, descending into boxes partly in view; fixed and sticky boxes are not
    /// candidates, `overflow-anchor: none` boxes and what they hold neither, boxes that scroll vertically (they anchor
    /// their own content) and virtual lists are not descended into (a list anchors its own rows: NNVirtualList.update);
    /// an `overflow: hidden` card or an `overflow-x-auto` row is, as Chrome 157 keeps a row inside it in place
    /// (tpcr-motion-scroll MOTION-15; Android: NNDocument.kt anchorCandidate).
    static func anchorCandidate(in scroller: NNBox, origin: CGFloat, top: CGFloat, bottom: CGFloat) -> (NNBox, CGFloat)? {
        func select(_ b: NNBox, _ oy: CGFloat) -> (NNBox, CGFloat)? {
            for c in b.items {
                let frame = c.layoutFrame
                guard !frame.isNull, frame.height > 0 else { continue }
                let s = c.owner?.style
                if let p = s?[.position].keyword, p == "fixed" || p == "sticky" { continue }
                if s?[.overflowAnchor].keyword == "none" { continue }
                let y = oy + frame.minY
                if y + frame.height <= top || y >= bottom { continue }
                if y >= top, y + frame.height <= bottom { return (c, y) }
                let scrollsY = s?[.overflowY].keyword == "auto" || s?[.overflowY].keyword == "scroll"
                if c.kind != .virtual, !scrollsY, let inner = select(c, y) { return inner }
                return (c, y)
            }
            return nil
        }
        return select(scroller, origin)
    }
}

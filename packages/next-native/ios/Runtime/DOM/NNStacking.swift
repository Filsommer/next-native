// Stacking across non-siblings (CSS 2.1 Appendix E, §9.9.1, §11.1.1). Box views nest as the DOM
// does and siblings stack by zPosition (NNBoxView), which is CSS's order among one parent's boxes. A box with a z-index
// under a parent that is no stacking context, and an absolute box whose containing block is above an ancestor that
// clips, are painted (and hit-tested) by CSS in an ancestor's stacking context: their views move into that ancestor's
// content view (their paint host), at their frames offset by the boxes between. Every other view stays nested.
// iOS only: a box with a `mix-blend-mode` is hosted like a box with a z-index (in its stacking context), as Core Animation
// blends a layer with its superlayer's content and earlier sublayers only, where CSS's backdrop is everything the group
// painted before it (Compositing 1 §3.2; the Android twin draws into the parent's canvas, which holds that backdrop).
// Two cases of tree order among positioned boxes without a z-index (CSS 2.1 Appendix E step 8) are re-hosted too: a
// positioned atomic inline (or one making a stacking context) in an anonymous line box after a positioned sibling of the
// line (`lineHost`), and a relative box after an earlier one the nesting would paint it under (`lifts`).
// The Kotlin twin is android/…/dom/NNStacking.kt (the same code shape).

import UIKit
import yoga

final class NNStacking {
    struct Weak { weak var box: NNBox? }
    /// Candidates (a z-index ≠ 0 that applies, absolutely positioned, or a positioned atomic inline) in the order they
    /// were noted.
    private var entries: [Weak] = []
    /// Relative boxes moved by their insets (`offsetRelative`): what paints after them is checked (`lifts`).
    private var seeds: [Weak] = []
    /// Views of re-hosted boxes, to take out of their hosts once their boxes are gone.
    private var hostedViews: [Weak2] = []
    struct Weak2 { weak var view: UIView? }

    var isEmpty: Bool { entries.isEmpty && hostedViews.isEmpty && seeds.isEmpty }

    /// From the sync, when a box's style or placement was applied (its zPosition is set).
    func note(_ box: NNBox, _ s: NNComputedStyle) {
        let position = s[.position].keyword ?? "static"
        let z = box.view.stackingZ
        let atomic = position != "absolute" && z > 0 && z < 1 && s.display.hasPrefix("inline") // `lineHost`
        // a fixed box placed in a container (not in the fixed layer) is out of flow there as an absolute box is
        let outOfFlow = position == "absolute" || position == "fixed" && !box.inFixedLayer
        let candidate = (position != "fixed" || outOfFlow) && position != "sticky" && box.floatSide == nil
            && (outOfFlow || abs(z) >= 1 || Self.blends(s) || atomic)
        let seed = position == "relative" && !candidate && Self.offsets(s)
        if seed != box.offsetRelative {
            box.offsetRelative = seed
            if seed { seeds.append(Weak(box: box)) } // a box no longer one leaves at the next update
        }
        guard candidate != box.stackingCandidate else { return } // a candidate is in `entries` until it is none
        box.stackingCandidate = candidate
        if candidate { entries.append(Weak(box: box)) } // a box no longer a candidate leaves at the next update
    }

    /// After a layout: every candidate's paint host and offset; views moved where they changed.
    func update(document: NNDocument) {
        guard !isEmpty else { return }
        var touched: [ObjectIdentifier: NNBox] = [:] // hosts and parents whose children changed
        var resolved = Set<ObjectIdentifier>()
        func resolve(_ box: NNBox) {
            guard resolved.insert(ObjectIdentifier(box)).inserted else { return }
            let target = box.stackingCandidate ? host(of: box, document: document, resolve: resolve) : nil
            apply(box, target.flatMap { $0.host === box.parentBox ? nil : $0 })
        }
        func apply(_ box: NNBox, _ wanted: (host: NNBox, offset: CGPoint)?) {
            if let old = box.paintHost, old !== wanted?.host {
                unhost(box, from: old)
                touched[ObjectIdentifier(old)] = old
                if let p = box.parentBox { touched[ObjectIdentifier(p)] = p }
            }
            guard let wanted else { return }
            if box.paintHost !== wanted.host {
                box.paintHost = wanted.host
                wanted.host.guests.append(Weak(box: box))
                wanted.host.guestsOutOfOrder = true
                if !hostedViews.contains(where: { $0.view === box.view }) { hostedViews.append(Weak2(view: box.view)) }
                touched[ObjectIdentifier(wanted.host)] = wanted.host
                if let p = box.parentBox { touched[ObjectIdentifier(p)] = p }
            }
            if box.view.superview !== wanted.host.view.contentView {
                wanted.host.view.contentView.addSubview(box.view)
                wanted.host.guestsOutOfOrder = true
                touched[ObjectIdentifier(wanted.host)] = wanted.host
            }
            if box.hostOffset != wanted.offset {
                box.hostOffset = wanted.offset
                let f = box.layoutFrame
                if !f.isNull { box.view.center = CGPoint(x: f.midX + wanted.offset.x, y: f.midY + wanted.offset.y) }
            }
        }
        for e in entries { if let b = e.box { resolve(b) } }
        // relative boxes over an earlier absolute guest without a z-index: into its host, after it (`lifts`)
        var lift: [ObjectIdentifier: (box: NNBox, host: NNBox, offset: CGPoint)] = [:]
        var walked = Set<ObjectIdentifier>()
        let wasLifted = Set(lifted.compactMap { $0.box.map(ObjectIdentifier.init) })
        for e in entries {
            guard let b = e.box, b.stackingCandidate, let h = b.paintHost, abs(b.view.stackingZ) < 1,
                  walked.insert(ObjectIdentifier(h)).inserted else { continue }
            Self.lifts(in: h, lifted: wasLifted, into: &lift)
        }
        // relative boxes after a relative box moved by its insets, inside its later static siblings (a shifted table row
        // over the next row's relative cell): into its parent, after it
        for e in seeds {
            guard let b = e.box, b.offsetRelative, b.paintHost == nil, let p = b.parentBox, !p.isAnonymous,
                  walked.insert(ObjectIdentifier(p)).inserted else { continue }
            Self.lifts(in: p, lifted: wasLifted, into: &lift, seedsOnly: true)
        }
        seeds.removeAll { $0.box?.offsetRelative != true }
        for e in lifted { if let b = e.box, lift[ObjectIdentifier(b)] == nil, !b.stackingCandidate { apply(b, nil) } }
        lifted = lift.values.map { Weak(box: $0.box) }
        for l in lift.values { apply(l.box, (l.host, l.offset)) }
        entries.removeAll { $0.box?.stackingCandidate != true }
        // views of boxes that are gone (their element removed): out of their hosts
        hostedViews.removeAll { entry in
            guard let v = entry.view else { return true }
            if let b = (v as? NNBoxView)?.box { return b.paintHost == nil } // alive: unhosted views are back under their parents
            let holder = v.superview.flatMap { ($0 as? NNBoxView)?.box ?? ($0.superview as? NNBoxView)?.box }
            v.removeFromSuperview()
            if let h = holder { touched[ObjectIdentifier(h)] = h }
            return true
        }
        for b in touched.values { b.guests.removeAll { $0.box?.paintHost !== b } }
        for e in entries { if let h = e.box?.paintHost, h.guestsOutOfOrder { touched[ObjectIdentifier(h)] = h } } // setItems ran there
        for b in touched.values where b.guestsOutOfOrder { Self.order(b) }
        for b in touched.values { document.updateNegativeChildren(b) }
    }

    /// Relative boxes `lifts` moved into a host (not candidates themselves).
    private var lifted: [Weak] = []

    /// CSS paints positioned boxes without a z-index in tree order (CSS 2.1 Appendix E step 8): a `position: relative`
    /// box inside static boxes, after an absolute box that `host` moved into an ancestor, paints above that box, where
    /// the nested views would put it under (a relative table row after an absolute indicator in the row's table's
    /// parent); so does one after a relative item of `host` moved by its insets (`offsetRelative`: a shifted row over
    /// the next row's relative cell). Such a box joins the host's guests (after the earlier one: document order) when it
    /// or what paints with it overlaps one (its frame, the content overflowing it down and right, the absolute boxes it
    /// hosts): where the two orders can differ. Content overflowing it up or left is not counted. The host's boxes in
    /// tree order, through static unclipped ones; `seedsOnly`: from the first offset item on, a lift found before kept.
    private static func lifts(in host: NNBox, lifted: Set<ObjectIdentifier>, into out: inout [ObjectIdentifier: (box: NNBox, host: NNBox, offset: CGPoint)], seedsOnly: Bool = false) {
        var seen: [CGRect] = [] // the host's absolute guests without a z-index and offset items so far, in its content's coordinates
        func walk(_ box: NNBox, _ offset: CGPoint, top: Bool) {
            for item in box.items {
                if seedsOnly, top, seen.isEmpty, !item.offsetRelative { continue } // only what paints after one can differ
                if item.paintHost === host, item.stackingCandidate {
                    if abs(item.view.stackingZ) < 1 { seen.append(item.layoutFrame.offsetBy(dx: item.hostOffset.x, dy: item.hostOffset.y)) }
                    continue
                }
                if item.paintHost != nil, !lifted.contains(ObjectIdentifier(item)) { continue } // another host's
                let s = item.isAnonymous ? nil : item.owner?.style
                let z = item.view.stackingZ
                if z != 0 { // positioned or a stacking context: its descendants paint with it
                    let nested = !top && z == 0.5 && s?[.position].keyword == "relative"
                    guard nested || top && item.offsetRelative else { continue }
                    // its frame with the content overflowing it (a 10 px relative box whose 50 px static child covers the
                    // guest: it paints with the box; not past a clip) and the absolute boxes it hosts (an empty relative row
                    // holding an absolute badge)
                    let at = item.layoutFrame.origin
                    var frame = item.layoutFrame
                    if s?.clips != true { frame.size = CGSize(width: max(frame.width, item.view.contentExtent.width), height: max(frame.height, item.view.contentExtent.height)) }
                    for g in item.guests { if let b = g.box, !b.layoutFrame.isNull { frame = frame.union(b.layoutFrame.offsetBy(dx: at.x + b.hostOffset.x, dy: at.y + b.hostOffset.y)) } }
                    frame = frame.offsetBy(dx: offset.x, dy: offset.y)
                    if nested, seen.contains(where: { $0.intersects(frame) }), !(seedsOnly && out[ObjectIdentifier(item)] != nil) {
                        out[ObjectIdentifier(item)] = (item, host, offset)
                        seen.append(frame) // a later box over it (not over the earlier one) must lift after it
                    }
                    if top, item.offsetRelative { seen.append(frame) }
                    continue
                }
                if s?.clips == true || item.layoutFrame.isNull { continue } // a static clip: its relative boxes stay in it
                walk(item, CGPoint(x: offset.x + item.layoutFrame.minX, y: offset.y + item.layoutFrame.minY), top: false)
            }
        }
        walk(host, .zero, top: true)
    }

    /// A box's paint host and its offset there. A box with a z-index: the first parent box (through re-hosted ones, from
    /// their hosts on) that is a stacking context, the document's or the fixed layer's root, or scrolls or clips it (CSS
    /// 2.1 §11.1.1: a clip whose box holds the box's containing block); a clip below the containing block of an absolute
    /// box does not clip it and is passed. An absolute box without one: its containing block's box or a stacking context
    /// before it (the first box up that is either), where it paints after the in-flow boxes (CSS 2.1 Appendix E step 8:
    /// not under a later in-flow sibling of a static box between them, nor clipped by one); its parent when that is it.
    /// Nil: leave the box where it is (also in a virtual row or an overlay's content, which have no parent box).
    private func host(of box: NNBox, document: NNDocument, resolve: (NNBox) -> Void) -> (host: NNBox, offset: CGPoint)? {
        // an absolute box without a z-index (a blending box goes to its stacking context, as a z-indexed one)
        let zAuto = abs(box.view.stackingZ) < 1 && !(box.owner?.style.map(Self.blends) ?? false)
        let position = box.owner?.style?[.position].keyword
        let fixed = position == "fixed" // placed in a container (`note`): its containing block contains fixed boxes
        if zAuto, position != "absolute", !fixed { return Self.lineHost(box) } // an atomic inline (`note`)
        var passedBlock = position != "absolute" && !fixed // else its containing block is its parent
        var offset = CGPoint.zero
        func add(_ b: NNBox, _ extra: CGPoint = .zero) {
            offset.x += b.layoutFrame.minX + extra.x
            offset.y += b.layoutFrame.minY + extra.y
        }
        var p = box.parentBox
        while let cur = p {
            if cur.stackingCandidate { resolve(cur) }
            if cur.isAnonymous, let parent = cur.parentBox { add(cur); p = parent; continue } // a run of text (atomic inlines)
            guard let s = cur.owner?.style else { // the fixed layer's root
                return cur.view.superview != nil ? (cur, offset) : nil
            }
            let block = fixed ? Self.containsFixed(s) : Self.isContainingBlock(s)
            if zAuto, !passedBlock, block { return (cur, offset) } // its containing block
            if !passedBlock, block { passedBlock = true }
            // a stacking context; a <body> painting the canvas (its background is the root's, below the -z boxes); for a
            // glass group's own (glass) child, the group, whose UIGlassContainerEffect draws its children's glass as one (a
            // `relative z-10` pill left it and overlapped its sibling as a second glass: glass-search-morph), its z-index
            // ordering them inside it; deeper boxes go on (a glass child's z-50 menu paints over what follows the group)
            if cur.placement?.isRoot == true || cur.view.glassGroupSpacing != nil && box.parentBox === cur
                || NNBoxView.isStackingContext(s, flexOrGridItem: cur.placement?.flexOrGridItem == true, animated: cur.view.animatesStacking)
                || cur.owner.map(document.paintsCanvas) == true || s.clips && passedBlock && !Self.redundantClip(cur, s, for: box) {
                return (cur, offset)
            }
            if let host = cur.paintHost { // its view is in its host's: on from there
                add(cur, cur.hostOffset)
                p = host
                continue
            }
            guard let parent = cur.parentBox else { return nil } // a virtual row, an overlay's content: not re-hosted
            add(cur)
            p = parent
        }
        return nil // left the tree: not hosted
    }

    // Negative layers paint below in-flow siblings in their stacking context. Stopping at a
    // transparent clip also gives a blending layer an empty backdrop. Cross only a rectangular
    // clip already enforced by the immediate stacking context, never a scroller or a tighter clip.
    private static func redundantClip(_ clip: NNBox, _ s: NNComputedStyle, for item: NNBox) -> Bool {
        guard item.view.stackingZ < 0,
              s[.overflowX].keyword == "clip", s[.overflowY].keyword == "clip",
              s[.overflowClipMargin].keyword == "padding-box 0px", !clip.view.corners.isRounded,
              clip.paintHost == nil, let parent = clip.parentBox, let outer = parent.owner?.style,
              outer[.overflowX].keyword == "hidden", outer[.overflowY].keyword == "hidden",
              NNBoxView.isStackingContext(outer, flexOrGridItem: parent.placement?.flexOrGridItem == true,
                                          animated: parent.view.animatesStacking),
              clip.layoutFrame == CGRect(origin: .zero, size: parent.layoutFrame.size) else { return false }
        return [NNProp.borderLeftWidth, .borderTopWidth, .borderRightWidth, .borderBottomWidth]
            .allSatisfy { (s[$0].number ?? 0) == 0 }
    }

    /// A positioned atomic inline, or one making a stacking context, at z-index auto or 0 paints at its stacking
    /// context's positioned level in tree order (CSS 2.1 Appendix E step 8); nested, its view paints with its anonymous
    /// line box (z 0), under a positioned sibling before it: an item before the line, or an absolute box met earlier in
    /// the line's run (full-calendar's `backdrop-blur` pill under the absolute spinner before it; the run's absolute
    /// boxes are items after the line). Then into the line's parent, after the line (`order`: after those absolute
    /// boxes); else nil (nested).
    private static func lineHost(_ box: NNBox) -> (host: NNBox, offset: CGPoint)? {
        guard let line = box.parentBox, line.isAnonymous, line.paintHost == nil, let p = line.parentBox,
              let i = p.items.firstIndex(where: { $0 === line }) else { return nil }
        let before = p.items[..<i].contains { $0.paintHost == nil && positionedAuto($0) }
        guard before || lastRunAbsolute(before: box, in: line, p) != nil else { return nil }
        return (p, line.layoutFrame.origin)
    }

    /// Positioned at z-index auto or 0 (or a stacking context there).
    private static func positionedAuto(_ b: NNBox) -> Bool { b.view.stackingZ > 0 && b.view.stackingZ < 1 }

    /// The last absolute box of `line`'s run (an item of `parent` after the line) before `box` in tree order.
    private static func lastRunAbsolute(before box: NNBox, in line: NNBox, _ parent: NNBox) -> NNBox? {
        guard let e = box.owner else { return nil }
        return parent.items.last { $0.staticText === line && $0.paintHost == nil && positionedAuto($0) && $0.owner.map { precedes($0, e) } == true }
    }

    /// `a` before `b` in tree order (an ancestor is before its descendants).
    static func precedes(_ a: NNElement, _ b: NNElement) -> Bool {
        func path(_ e: NNElement) -> [NNElement] { var out = [e]; while let p = out.last!.parent { out.append(p) }; return out.reversed() }
        let pa = path(a), pb = path(b)
        var k = 0
        while k < pa.count, k < pb.count, pa[k] === pb[k] { k += 1 }
        guard k > 0, k < pa.count else { return k == pa.count && k < pb.count } // a is b's ancestor: before it
        guard k < pb.count else { return false }
        let siblings = pa[k - 1].children
        return (siblings.firstIndex { $0 === pa[k] } ?? 0) < (siblings.firstIndex { $0 === pb[k] } ?? 0)
    }

    /// A relative box moved by an inset (not auto, not 0).
    static func offsets(_ s: NNComputedStyle) -> Bool {
        [NNProp.top, .right, .bottom, .left].contains { p in let v = s[p]; return v.keyword == nil && v.number != 0 && v != .percent(0) }
    }

    /// A box with a `mix-blend-mode` (hosted in its stacking context: see the top of the file).
    static func blends(_ s: NNComputedStyle) -> Bool { (s[.mixBlendMode].keyword ?? "normal") != "normal" }

    /// The containing block of absolutely positioned descendants (NNYoga.apply: positioned, transformed, contained).
    /// `root`: the document's root element, where a filter is none (`transformsBlock`'s root rule, as Yoga's mapping).
    static func isContainingBlock(_ s: NNComputedStyle, root: Bool = false) -> Bool {
        (s[.position].keyword ?? "static") != "static" || transformsBlock(s, root: root) || s.containment.isContainer
    }

    /// The containing block of fixed descendants (Transforms 1 §2, Contain 2 §3.2; NNDocument.fixedContainers).
    static func containsFixed(_ s: NNComputedStyle) -> Bool { transformsBlock(s) || s.containment.isContainer }

    /// A property other than position that makes the box the containing block of all its positioned descendants, fixed
    /// ones included: a transform (Transforms 1 §2), `perspective` or `transform-style: preserve-3d` (Transforms 2 §§6,
    /// 9), a `filter` (Filter Effects 1 §5) or `backdrop-filter` (Filter Effects 2 §3) other than none (`root`: not on
    /// the root element, its containing block stays the initial one), or a `will-change` naming one of them (Will
    /// Change 1 §2.1: `will-change-transform`, motion's `will-change: transform`).
    static func transformsBlock(_ s: NNComputedStyle, root: Bool = false) -> Bool {
        if !NNTransform.isIdentity(s) || s[.perspective].number != nil || s[.transformStyle].keyword == "preserve-3d" { return true }
        if !root, !(s[.filter].list ?? []).isEmpty || !(s[.backdropFilter].list ?? []).isEmpty { return true }
        guard let w = s[.willChange].keyword, w != "auto" else { return false }
        return w.split(separator: " ").contains { willChangeBlocks.contains(String($0)) && (!root || !$0.hasSuffix("filter")) }
    }

    /// The `will-change` features whose non-initial values make a containing block for fixed boxes (`transformsBlock`;
    /// `contain` included: layout and paint containment do).
    static let willChangeBlocks: Set<String> = ["transform", "translate", "rotate", "scale", "perspective", "transform-style",
                                                "filter", "backdrop-filter", "contain"]

    private func unhost(_ box: NNBox, from host: NNBox) {
        box.paintHost = nil
        box.hostOffset = .zero
        if box.view.superview === host.view.contentView { box.view.removeFromSuperview() }
        if let parent = box.parentBox { // back under its parent, in its items' order
            parent.view.contentView.addSubview(box.view)
            parent.guestsOutOfOrder = true
        }
        let f = box.layoutFrame
        if !f.isNull { box.view.center = CGPoint(x: f.midX, y: f.midY) }
    }

    /// The host's subviews in document order: each item (painting order, NNFloats.paintOrder), then the guests inside it
    /// in document order (zPosition orders them; this is the order among equal z-indexes).
    static func order(_ host: NNBox) {
        host.guestsOutOfOrder = false
        let content = host.view.contentView
        var guestsByAnchor: [ObjectIdentifier: [NNBox]] = [:]
        let guests = host.guests.compactMap(\.box)
        if !guests.isEmpty { collect(host, guests: Set(guests.map(ObjectIdentifier.init)), anchor: nil, into: &guestsByAnchor) }
        var views: [UIView] = []
        for item in NNFloats.paintOrder(host.items) where item.paintHost == nil {
            views.append(item.view)
            for g in guestsByAnchor[ObjectIdentifier(item)] ?? [] { views.append(g.view) }
        }
        for g in guestsByAnchor[ObjectIdentifier(host)] ?? [] { views.append(g.view) } // a guest of a guest (its anchor gone)
        // a line's guest after the absolute boxes of its run before it (`lineHost`: items after the line)
        for item in host.items where item.isAnonymous {
            for g in guestsByAnchor[ObjectIdentifier(item)] ?? [] where g.parentBox === item {
                guard let r = lastRunAbsolute(before: g, in: item, host), let at = views.firstIndex(where: { $0 === r.view }),
                      let from = views.firstIndex(where: { $0 === g.view }), from < at else { continue }
                views.remove(at: from)
                views.insert(g.view, at: at) // after r (r moved down by one)
            }
        }
        for (i, v) in views.enumerated() where v.superview === content { content.insertSubview(v, at: i) }
        host.view.arrangeDecorations()
    }

    /// The guests under `box` in document order, by the host's item they are inside (`anchor`).
    private static func collect(_ box: NNBox, guests: Set<ObjectIdentifier>, anchor: NNBox?, into out: inout [ObjectIdentifier: [NNBox]]) {
        for item in box.items {
            let a = anchor ?? item
            if guests.contains(ObjectIdentifier(item)) { out[ObjectIdentifier(a), default: []].append(item) }
            collect(item, guests: guests, anchor: a, into: &out)
        }
    }
}

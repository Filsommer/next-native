// One reading of the scroll specs for both twins (Android: dom/NNScrollMath.kt, lockstep; the same vectors run in
// ios/Tests/DOM and android/tests ScrollMathTests.kt): CSSOM View's scroll-into-view position (Element.scrollIntoView,
// element.focus(), a fragment's scroll) and CSS Scroll Snap 1's snap positions and their choice where a drag or a
// fling lets go (NNScrollSnap; Android's NNSnapScroller). One axis at a time, in CSS px.

enum NNScrollMath {
    /// CSSOM View §3.2 "determine the scroll-into-view position", one axis: how far the scroll position moves for the
    /// element's edges a…b (its border box outset by its scroll-margin) to take `align` (start | center | end |
    /// nearest; Chrome's center-if-needed) in the scrollport p…q (its padding box inset by its scroll-padding), both in the
    /// same coordinates. `flip`: the axis starts at its high edge (the inline axis of a `direction: rtl` scroll container).
    static func delta(_ a: Double, _ b: Double, port p: Double, _ q: Double, align: String, flip: Bool = false) -> Double {
        if flip { return -delta(-b, -a, port: -q, -p, align: align) }
        let size = b - a, port = q - p
        switch align {
        case "start": return a - p
        case "end": return b - q
        case "center": return (a + b) / 2 - (p + q) / 2
        case "center-if-needed": // Chrome's scrollIntoViewIfNeeded(true): in view as it is, out of view centred, partly: nearest
            if a >= p && b <= q { return 0 }
            if b <= p || a >= q { return (a + b) / 2 - (p + q) / 2 }
            return delta(a, b, port: p, q, align: "nearest")
        default: // nearest: edge A / B are the start / end edges
            if a < p && b > q { return 0 } // the element covers the scrollport: as it is
            if a < p && size <= port || b > q && size > port { return a - p }
            if a < p && size > port || b > q && size <= port { return b - q }
            return 0 // in view
        }
    }

    /// Next 16.4's scroll after a navigation (layout-router `InnerScrollHandler`): `top` is the new segment's top in the
    /// viewport (the smallest top of its first-level boxes) at the page offset `offset`, `padding` the root's
    /// scroll-padding-top, `viewport` the viewport's height. 0: it stays (that top is in padding…viewport); 1: the page
    /// goes to its top, which shows it so; 2: to its top, then the segment's first element scrolls into view.
    static func segmentScroll(top: Double, offset: Double, padding: Double, viewport: Double) -> Int {
        let shown = { (t: Double) in t >= padding && t <= viewport }
        if shown(top) { return 0 }
        return shown(top + offset) ? 1 : 2
    }

    /// CSS Scroll Snap 1 §6.2, one axis: the scroll offset that aligns a snap area spanning lo…hi (its border box outset
    /// by its scroll-margin, in the scroll content's coordinates; offset 0 = the content's start) at `align` in the
    /// snapport: the `viewport` long scrollport inset by `padLo`/`padHi` scroll-padding (physical: left/right, top/bottom).
    /// `flip`: right-to-left (start is the right edge). nil for `none`.
    static func snapPosition(_ lo: Double, _ hi: Double, align: String, viewport: Double, padLo: Double, padHi: Double,
                             flip: Bool = false) -> Double? {
        switch flip ? (align == "start" ? "end" : align == "end" ? "start" : align) : align {
        case "start": return lo - padLo
        case "end": return hi - (viewport - padHi)
        case "center": return (lo + hi) / 2 - (padLo + (viewport - padLo - padHi) / 2)
        default: return nil
        }
    }

    typealias Snap = (at: Double, stop: Bool)

    /// The first `scroll-snap-stop: always` between release and destination holds the fling.
    static func respectingStops(_ snaps: [Snap], from current: Double, to target: Double) -> Double {
        let lo = min(current, target) + 0.5, hi = max(current, target) - 0.5
        let passed = snaps.lazy.filter { $0.stop && $0.at > lo && $0.at < hi }
        return passed.min(by: { abs($0.at - current) < abs($1.at - current) })?.at ?? target
    }

    /// Where a scroll that lets go at `current` (heading for `target`, the fling's natural end; `velocity` signed, in the
    /// offset's direction, 0 after a drag) comes to rest: `mandatory` the snap position nearest the target, a fling going
    /// at least to the next one in its direction; `proximity` only one within a third of the snapport, else the target.
    /// A position with `scroll-snap-stop: always` (`stops`) is not passed over (§6.2.1). Offsets clamp to lo…hi (the
    /// scroll range; RTL: negative lo).
    static func choose(_ positions: [Double], stops: [Bool], current: Double, target: Double, velocity: Double,
                       lo: Double = 0, hi: Double, viewport: Double, mandatory: Bool) -> Double {
        var all: [Snap] = []
        for (i, p) in positions.enumerated() {
            let at = min(max(p, lo), hi), stop = i < stops.count && stops[i]
            if let j = all.firstIndex(where: { abs($0.at - at) < 0.5 }) { all[j].stop = all[j].stop || stop } else { all.append((at, stop)) }
        }
        guard !all.isEmpty else { return target }
        let nearest = { (list: [Double]) in list.min { abs($0 - target) < abs($1 - target) } }
        var pick = nearest(all.map(\.at))!
        if mandatory, abs(velocity) >= 0.05 {
            // every fling the platform reports goes on (Chrome 157 from 0.04 CSS px/ms with exact event timestamps; Chrome on
            // Android and Android's own minimum fling velocity: 0.05 = 50 dp/s; a drag that rests before the lift is 0: tpcr-motion-scroll-skeptic)
            // a fling goes at least to the next position in its direction (as paging does)
            let ahead = all.map(\.at).filter { velocity > 0 ? $0 > current + 0.5 : $0 < current - 0.5 }
            if let a = nearest(ahead), velocity > 0 ? pick <= current + 0.5 : pick >= current - 0.5 { pick = a }
        }
        pick = respectingStops(all, from: current, to: pick)
        if !mandatory, abs(pick - target) > viewport / 3 { return target }
        return pick
    }

    /// Whether a container at rest at `current` rests on the snap position `position` (the one nearest it): a `mandatory`
    /// one always does; a `proximity` one only within the range `choose` snaps in (a third of the snapport). Beyond it
    /// the container rests free, between positions: a relayout (a resize) keeps its offset instead of following an area.
    static func rests(on position: Double, current: Double, viewport: Double, mandatory: Bool) -> Bool {
        mandatory || abs(position - current) <= viewport / 3
    }

    /// CSS Scroll Anchoring 1 §2.3 in an overflow box: its offset after a layout that moved its anchor by `moved`, within
    /// 0…`range`. From `before`, its offset before the layout: a virtual list inside it that scrolled it during the
    /// layout (`now`) for rows above the anchor moved the anchor by as much, so it is not anchored twice. When the
    /// anchor is that list (`anchorIsList`: it spans the box's top), its correction for its own rows stays.
    static func anchoredOffset(before: Double, now: Double, moved: Double, anchorIsList: Bool, range: Double) -> Double {
        min(max((anchorIsList ? now : before) + moved, 0), max(range, 0))
    }
}

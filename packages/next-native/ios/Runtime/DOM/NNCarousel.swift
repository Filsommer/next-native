// A carousel's viewport: an overflow box whose element has `$nnCarousel` (the Embla shim, src/runtime/shims/embla.js)
// {axis "x"|"y", snaps (scroll offsets, CSS px), loop (the period: Embla's content size; 0: none), skip, drag,
// threshold, duration, drift}. UIScrollView drags it; this decides where a drag comes to rest and moves it otherwise:
//   * a release rests on a snap as Embla's DragHandler picks it: its force (the finger's velocity in px/ms × 400, a
//     flick above 0.1 px/ms) under `threshold` goes to the snap nearest the offset plus the force, a stronger one to
//     the snap after the selected one (the one it rested on, or headed for when the finger caught it; skipSnaps, once
//     the drag passed another snap: the nearest half way to the force's): Model/NNCarouselSnaps; no snaps (dragFree):
//     where UIKit's momentum ends. UIKit decelerates there (`.fast`). A finger that lifts without dragging it (a tap,
//     or the page took the touch) leaves it on the snap nearest the offset, as Embla's up().
//   * the scroll content reaches the slides' end: they overflow the container (shadcn's `-ml-4` one is the viewport's
//     width), which the extent of the viewport's children does not count.
//   * scrollTo (forms.js → NNFormsBridge "scrollTo" {x|y, duration}) animates with Embla's scroll body (per 1/60 s:
//     velocity += distance / duration, × 0.68), from a display link on Embla's clock (Model/NNFrameSteps: whole 1/60 s
//     steps as the frames' time adds up, rendered between the last two; a 120 Hz display steps every second frame); a
//     touch stops it.
//   * a loop never ends: the content is 2·span+1 periods long, logical offset 0 at `base` (span periods in), and each
//     slide view (the container's children) is moved by whole periods to the copy whose centre is nearest the
//     viewport's (`NNBox.loopShift`), as Apple's infinite scroll views re-tile; at rest the offset comes back into the
//     first period, which looks the same. JS reads and sets logical offsets (scrollLeft can run past one period).
//   * drift (auto-scroll): `drift` px per 1/60 s (of that clock's time) while untouched, a loop's within its first
//     period; a touch pauses it until the next config. `drag` false (watchDrag): touches do nothing, as Embla's.
// While a release or scrollTo heads somewhere, `target` is it (geometry's `scrollTarget`: the shim's select).
// Kotlin twin: render/NNCarousel.kt.

import UIKit

@MainActor
final class NNCarousel {
    struct Config: Equatable {
        var vertical = false, snaps: [CGFloat] = [], period: CGFloat = 0, skip = false, drag = true
        var threshold: CGFloat = 50, duration: CGFloat = 25, drift: CGFloat = 0
    }

    private(set) var config = Config()
    private weak var view: NNBoxView?
    /// A loop's content offset of logical 0.
    private(set) var base: CGFloat = 0
    /// Where a release or a scrollTo is taking the offset (logical), until it rests.
    private(set) var target: CGFloat?
    /// The snap a release goes on from (Embla's selected index): where a caught release or scrollTo was heading, else
    /// the one nearest the drag's start.
    private var dragFrom: CGFloat = 0
    /// `target` when the finger came (nil: at rest), until the gesture ends.
    private var heading: CGFloat?
    private var link: CADisplayLink?
    private var clock = NNFrameSteps()
    /// Embla's scroll body while scrollTo animates: its target, location, velocity (px per 1/60 s) and the location
    /// before the last step (rendered between the two).
    private var body: (to: CGFloat, at: CGFloat, v: CGFloat, prev: CGFloat)?
    private var driftPaused = false
    /// The props last configured from.
    private(set) var props: NNObject = [:]
    static let span: CGFloat = 20
    private var snaps: NNCarouselSnaps { NNCarouselSnaps(snaps: config.snaps, period: config.period) }

    init(view: NNBoxView) { self.view = view }

    var scroll: UIScrollView? { view?.contentHost as? UIScrollView }
    var held: Bool { scroll?.isTracking ?? false }

    func configure(_ o: NNObject) {
        defer { props = o }
        var c = Config()
        c.vertical = o["axis"]?.string == "y"
        c.snaps = (o["snaps"]?.array ?? []).compactMap(\.number).map { CGFloat($0) }
        c.period = max(0, CGFloat(o["loop"]?.number ?? 0))
        c.skip = o["skip"]?.bool == true
        c.drag = o["drag"]?.bool != false
        c.threshold = CGFloat(o["threshold"]?.number ?? 50)
        c.duration = max(1, CGFloat(o["duration"]?.number ?? 25))
        c.drift = CGFloat(o["drift"]?.number ?? 0)
        // a new carousel attaches at `start` (startIndex's snap), later configs keep the offset
        let logical = props.isEmpty ? CGFloat(o["start"]?.number ?? 0) : scroll.map { offset($0) } ?? 0
        config = c
        driftPaused = false
        base = c.period > 0 ? c.period * Self.span : 0
        if let scroll { attach(scroll); setOffset(scroll, logical) }
        updateLink()
    }

    /// The scroll view was (re)created or configured.
    func attach(_ scroll: UIScrollView) {
        scroll.isScrollEnabled = config.drag
        scroll.decelerationRate = config.snaps.isEmpty ? .normal : .fast
        view?.setNeedsLayout()
    }

    // MARK: offsets (logical: what JS sees)

    private func along(_ p: CGPoint) -> CGFloat { config.vertical ? p.y : p.x }
    private func point(_ v: CGFloat, _ p: CGPoint) -> CGPoint { config.vertical ? CGPoint(x: p.x, y: v) : CGPoint(x: v, y: p.y) }
    func offset(_ scroll: UIScrollView) -> CGFloat { along(scroll.contentOffset) - base }
    private func setOffset(_ scroll: UIScrollView, _ v: CGFloat) {
        let o = point(base + v, scroll.contentOffset)
        if o != scroll.contentOffset { scroll.contentOffset = o }
    }
    /// The offsets a box without a loop can take.
    private func clamp(_ scroll: UIScrollView, _ v: CGFloat) -> CGFloat {
        config.period > 0 ? v : min(max(v, 0), max(0, along(CGPoint(x: scroll.contentSize.width - scroll.bounds.width, y: scroll.contentSize.height - scroll.bounds.height))))
    }
    /// The geometry's scroll offset and target (forms.js scrollLeft/scrollTop, the shim's select).
    func geometry(_ scroll: UIScrollView) -> (CGPoint, CGFloat?) { (point(offset(scroll), scroll.contentOffset), target) }

    // MARK: layout (NNBoxView.layoutSubviews)

    /// The scroll content size for the layout's extent: to the slides' end; a loop's runs 2·span+1 periods.
    func contentSize(_ extent: CGSize) -> CGSize {
        guard config.period > 0 else {
            guard let host = view?.contentView, let c = (host.subviews.first { $0 is NNBoxView } as? NNBoxView)?.box else { return extent }
            var end: CGFloat = 0
            for case let slide as NNBoxView in c.view.contentView.subviews { if let b = slide.box, !b.layoutFrame.isNull { end = max(end, along(CGPoint(x: b.layoutFrame.maxX, y: b.layoutFrame.maxY))) } }
            end += along(c.layoutFrame.origin)
            return config.vertical ? CGSize(width: extent.width, height: max(extent.height, end)) : CGSize(width: max(extent.width, end), height: extent.height)
        }
        let long = config.period * (2 * Self.span + 1)
        return config.vertical ? CGSize(width: extent.width, height: max(extent.height, long)) : CGSize(width: max(extent.width, long), height: extent.height)
    }

    /// Each slide view at the copy of the loop whose centre is nearest the viewport's (no loop: where layout put it).
    func tile() {
        guard let host = view?.contentView, let container = host.subviews.first(where: { $0 is NNBoxView }) as? NNBoxView, let c = container.box else { return }
        let p = config.period, scroll = host as? UIScrollView
        let size = scroll?.bounds.size ?? host.bounds.size, centre = (scroll.map { offset($0) } ?? 0) + along(CGPoint(x: size.width, y: size.height)) / 2
        for case let slide as NNBoxView in container.contentView.subviews {
            guard let b = slide.box, !b.layoutFrame.isNull else { continue }
            let lo = along(c.layoutFrame.origin) + along(b.layoutFrame.origin), size = along(CGPoint(x: b.layoutFrame.width, y: b.layoutFrame.height))
            let shift = p > 0 ? base + p * ((centre - lo - size / 2) / p).rounded() : 0
            let wanted = point(shift, .zero)
            guard b.loopShift != wanted else { continue }
            b.loopShift = wanted
            slide.center = CGPoint(x: b.layoutFrame.midX + b.hostOffset.x + wanted.x, y: b.layoutFrame.midY + b.hostOffset.y + wanted.y)
        }
    }

    /// The element is no carousel any more: slides where layout puts them.
    func detach() {
        config = Config()
        base = 0
        body = nil
        target = nil
        tile()
        updateLink()
    }

    /// At rest: a loop's offset back in its first period (the same picture).
    private func recentre() {
        guard config.period > 0, let scroll, !scroll.isTracking, !scroll.isDecelerating, body == nil else { return }
        let v = offset(scroll), p = config.period
        let inside = v - p * (v / p).rounded(.down)
        if abs(inside - v) > 0.01 { setOffset(scroll, inside) }
    }

    // MARK: drags (NNContentScrollDelegate)

    func touchDown() {
        guard config.drag else { return }
        if let target { heading = target }
        if body != nil { body = nil; target = nil } // a finger catches it, as Embla's pointerDown
        driftPaused = true
        updateLink()
    }

    func willBeginDragging(_ scroll: UIScrollView) {
        touchDown()
        dragFrom = heading ?? snaps.nearest(offset(scroll))
        target = nil
    }

    /// The finger left (touchesEnded / touchesCancelled, after UIKit's own handling): without a drag of the carousel, to
    /// the snap nearest the offset (a tap that caught a scrollTo or a release; the page took the touch), as Embla's up().
    func lifted() {
        heading = nil
        guard config.drag, let scroll, !scroll.isDragging, !scroll.isDecelerating, body == nil else { return }
        let now = offset(scroll), to = config.snaps.isEmpty ? now : clamp(scroll, snaps.nearest(now))
        if abs(to - now) > 0.5 { scrollTo(to, duration: 25) } else if target != nil { rested() } // Embla's up(): duration 25
    }

    /// `velocity`: UIKit's, points (CSS px) per ms.
    func willEndDragging(_ scroll: UIScrollView, velocity: CGPoint, _ t: inout CGPoint) {
        let now = offset(scroll)
        var pick = along(t) - base
        if !config.snaps.isEmpty {
            let v = along(velocity), force = abs(v) > 0.1 ? v * 400 : 0 // Embla's DragTracker × snapForceBoost.touch
            pick = snaps.release(now: now, force: force, from: dragFrom, threshold: config.threshold, skip: config.skip)
        }
        heading = nil
        pick = clamp(scroll, pick)
        t = point(base + pick, t)
        target = pick
    }

    func rested() {
        target = nil
        recentre()
    }

    // MARK: scrollTo and drift

    /// JS's scrollTo: at once (`duration` 0) or animated with Embla's scroll body.
    func scrollTo(_ v: CGFloat, duration: CGFloat) {
        guard let scroll else { return }
        if scroll.contentSize == .zero { view?.layoutIfNeeded() } // a scroll view made in this commit: its content size first
        let to = clamp(scroll, v)
        if duration <= 0 {
            body = nil
            setOffset(scroll, to)
            target = nil
            recentre()
        } else {
            let at = offset(scroll)
            body = (to, at, body?.v ?? 0, at)
            config.duration = duration
            target = to
        }
        updateLink()
    }

    private var drifting: Bool { config.drift != 0 && !driftPaused }

    /// (Also NNBoxView.didMoveToWindow: a parked page's carousel drifts again when it comes back.)
    func updateLink() {
        if body != nil || drifting {
            guard link == nil else { return }
            let l = CADisplayLink(target: Ticker(self), selector: #selector(Ticker.tick(_:)))
            l.add(to: .main, forMode: .common)
            link = l
            clock = NNFrameSteps()
        } else {
            link?.invalidate()
            link = nil
        }
    }

    fileprivate func tick(_ l: CADisplayLink) {
        guard let scroll, view?.window != nil else { link?.invalidate(); link = nil; return }
        let alpha0 = clock.alpha, steps = clock.frame(l.timestamp)
        if var b = body {
            for _ in 0..<steps {
                b.prev = b.at
                b.v = (b.v + (b.to - b.at) / config.duration) * 0.68
                b.at += b.v
            }
            if abs(b.to - b.at) < 0.5, abs(b.v) < 0.5 {
                body = nil
                setOffset(scroll, b.to)
                rested()
            } else {
                body = b
                setOffset(scroll, b.prev + (b.at - b.prev) * CGFloat(clock.alpha))
            }
        } else if drifting, !scroll.isTracking, !scroll.isDecelerating {
            let v = offset(scroll) + config.drift * CGFloat(Double(steps) + clock.alpha - alpha0), p = config.period
            let to = p > 0 ? v - p * (v / p).rounded(.down) : clamp(scroll, v) // a loop's within its first period (the same picture)
            setOffset(scroll, to)
            if p == 0, to != v { driftPaused = true } // the end of a carousel without a loop
        }
        updateLink()
    }
}

/// The display link's target (it retains it): forwards to the carousel while it lives.
private final class Ticker: NSObject {
    weak var carousel: NNCarousel?
    init(_ c: NNCarousel) { carousel = c }
    @MainActor @objc func tick(_ l: CADisplayLink) {
        guard let carousel else { l.invalidate(); return }
        carousel.tick(l)
    }
}

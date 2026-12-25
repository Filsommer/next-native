import UIKit

/// Scroll chaining and latching (CSS Overscroll Behavior 1, as Chrome latches a gesture), the twin of Android's
/// render/NNScrollLatch.kt. A pan picks one scroll view for the whole gesture, from the view under the finger outwards,
/// on the pan's axis (its larger one; directional lock is on):
///   * the first scroll view that can scroll that way (it has overflow on the axis and is not at that edge) takes it;
///   * one at that edge passes it on when its `overscroll-behavior` on the axis is `auto`, keeps it otherwise
///     (`contain`: it bounces there, `none`: not even that, NNBoxView.bounce); a carousel keeps it;
///   * a box with a pull-to-refresh control keeps a downward pan at its top, also without overflow (its pull), when
///     every scroll view around it (the page too) is at its top as well;
///   * a scroll view without overflow on the axis is skipped under `auto` (Chrome's scroll chain leaves out boxes that
///     cannot scroll); under `contain` / `none` it still ends the chain (Chrome: nothing moves);
///   * past the last box: the page (also from the fixed layer: NNPageScrollView.scrollsPage), unless a box with overflow
///     there is at that edge and the page cannot scroll that way (Safari: the innermost such box bounces); in a
///     presented sheet, popover or modal, its own scroll view (NNOverlayScrollView, element-leftovers).
/// UIKit already leaves a pan that starts at a scroll view's edge, heading past it, to the scroll views around it, and
/// keeps a pan (and its deceleration) with the scroll view that began it; it does not know `overscroll-behavior`, so
/// the page's pan and every box's begin only when they are the one (NNPageScrollView, NNOverflowScrollView).
enum NNScrollLatch {
    /// The scroll view that takes a pan starting on `hit` along the axis (`vertical`), toward `dir` > 0 (the content
    /// scrolls down / right: the finger moves up / left); nil: the page.
    static func taker(from hit: UIView, vertical: Bool, dir: CGFloat) -> UIScrollView? {
        var v: UIView? = hit
        var edge: UIScrollView? // the innermost box with overflow on the axis, at that edge
        while let cur = v, !(cur is NNPageScrollView) {
            // (a box the finger does not scroll on the axis is not in the chain, its overscroll-behavior neither)
            if let s = cur as? UIScrollView, s.isScrollEnabled, pans(s, vertical: vertical) {
                let (can, more) = scrolls(s, vertical: vertical, dir: dir)
                if more { return s }
                if can, edge == nil { edge = s }
                // its pull-to-refresh, at its top (SPEC §10.10), while nothing around it can scroll back up first: a
                // box as tall as its content (no height limit: the page scrolls) is always at its top
                if vertical, dir < 0, s.refreshControl != nil, outerAtTop(s) { return s }
                // contain / none keep it at the edge, also without overflow (Chrome: nothing moves); a carousel only
                // when it has overflow
                if let box = s.superview as? NNBoxView,
                   (can && box.carousel != nil) || (box.style?[vertical ? .overscrollBehaviorY : .overscrollBehaviorX].keyword ?? "auto") != "auto" { return s }
            }
            v = cur.superview
        }
        // Safari (iOS 26/27, scripts/safari-chain.sh of b) and UIKit: a box at its edge
        // passes a new pan on only to a page that can scroll that way; otherwise it bounces itself and the page stays
        // (the lazy list's flings up at its top pulled the page down 168 px). The page keeps its pull-to-refresh and a
        // sheet's pull down (the sheet follows the page's scroll view at its top). The same for a box of the fixed layer
        // (outside the page's scroll view) whose pans may scroll the page (NNPageScrollView.scrollsPage(fromFixed:));
        // in a viewport cover or under a modal dialog nothing past the box moves, as before.
        guard let edge else { return nil }
        let page: NNPageScrollView
        if let p = v as? NNPageScrollView { page = p }
        else if let p = NNScreenController.screen(of: hit)?.scrollView as? NNPageScrollView, p.scrollsPage(fromFixed: hit) { page = p }
        else { return nil }
        guard !scrolls(page, vertical: vertical, dir: dir).more else { return nil }
        if vertical, dir < 0, page.refreshControl != nil || inSheet(page) { return nil }
        return edge
    }

    /// Whether `s` has overflow on the axis, and whether it can scroll further toward `dir` (not at that edge).
    private static func scrolls(_ s: UIScrollView, vertical: Bool, dir: CGFloat) -> (can: Bool, more: Bool) {
        let inset = s.adjustedContentInset
        let lo = vertical ? -inset.top : -inset.left
        let hi = vertical ? s.contentSize.height + inset.bottom - s.bounds.height : s.contentSize.width + inset.right - s.bounds.width
        let can = hi - lo > 0.5, at = vertical ? s.contentOffset.y : s.contentOffset.x
        return (can, can && (dir > 0 ? at < hi - 0.5 : at > lo + 0.5))
    }

    /// Whether the finger may scroll `s` on the axis: a box's only with `overflow: auto` / `scroll` there. An
    /// `overflow-x: hidden` box beside `overflow-y: auto` is a scroll view whose content size keeps its content's full
    /// width (scripts scroll it: scrollLeft), but a drag never moves it sideways, as in Chrome (MAIN: a full-bleed
    /// child in an app shell's `overflow-y-auto overflow-x-hidden` main let it be dragged sideways).
    static func pans(_ s: UIScrollView, vertical: Bool) -> Bool {
        guard let style = (s.superview as? NNBoxView)?.style else { return true }
        return ["auto", "scroll"].contains(style[vertical ? .overflowY : .overflowX].keyword ?? "visible")
    }

    /// The page is presented as a sheet (a route's formSheet / pageSheet).
    private static func inSheet(_ page: UIView) -> Bool {
        var vc: UIViewController? = NNScreenController.screen(of: page)
        while let cur = vc {
            if cur.presentingViewController != nil, [.formSheet, .pageSheet].contains(cur.modalPresentationStyle) { return true }
            vc = cur.parent
        }
        return false
    }

    /// No scroll view around `s` (other boxes, the page, a sheet's) is scrolled down from its top.
    static func outerAtTop(_ s: UIScrollView) -> Bool {
        var v = s.superview
        while let cur = v {
            if let o = cur as? UIScrollView, o.isScrollEnabled, o.contentOffset.y > -o.adjustedContentInset.top + 0.5 { return false }
            v = cur.superview
        }
        return true
    }

    /// The pan's axis and direction from its translation (or velocity) in `view`: nil before it moved. A translation
    /// below half a point is none (a sheet's scroll view asks to begin at 1e-14: its sign is noise, the velocity is not).
    static func direction(_ pan: UIPanGestureRecognizer, in view: UIView) -> (vertical: Bool, dir: CGFloat)? {
        var t = pan.translation(in: view)
        if abs(t.x) < 0.5 && abs(t.y) < 0.5 { t = pan.velocity(in: view) }
        let vertical = abs(t.y) >= abs(t.x), d = vertical ? t.y : t.x
        return d == 0 ? nil : (vertical, d < 0 ? 1 : -1)
    }
}

/// `touch-action` for pans (Pointer Events 3 §11, as Chrome applies it), the twin of Android's render/NNScrollLatch.kt
/// NNTouchAction. A touch may start a pan only in a direction every box from the one it went down on up to the nearest
/// scroll container allows (Chrome re-allows pans at each scroller, which implements them; the root's scroller is the
/// page): `none` none, `pan-x` / `pan-y` one axis, `pan-left`… one direction to start with (the finger moving right),
/// `auto` / `manipulation` all (no page zoom natively: `manipulation`'s missing double-tap zoom is the default). A pan
/// whose first move heads where it may not start begins on no scroll view (NNPageScrollView, NNOverflowScrollView,
/// NNOverlayScrollView): the touch stays the page's, its pointer events go on past the slop to the lift
/// (NNDocumentView) and no click follows, as in Chrome.
enum NNTouchAction {
    /// Finger directions: 1 right (`pan-left` scrolls the content left), 2 left, 4 down (`pan-up`), 8 up.
    static let all: UInt8 = 15

    /// The pans of a computed `touch-action`. A value that is not `auto | none | manipulation | [pan-x | pan-left |
    /// pan-right] || [pan-y | pan-up | pan-down] || pinch-zoom` (an inline style or a custom property's, which no
    /// converter checked: `bogus`, `pan-x pan-left`, `pan-y none`) is dropped as Chrome drops it: all pans.
    static func pans(_ v: NNStyleValue?) -> UInt8 {
        guard let k = v?.keyword, k != "auto" else { return all } // the initial value: most boxes
        let words = k.lowercased().split(whereSeparator: \.isWhitespace) // an inline style keeps its case
        if words.count == 1, words[0] == "none" { return 0 }
        var bits: UInt8 = 0, groups: UInt8 = 0 // 1 the x group, 2 the y group, 4 pinch-zoom: each at most once
        for w in words {
            let (g, b): (UInt8, UInt8)
            switch w {
            case "pan-x": (g, b) = (1, 3)
            case "pan-left": (g, b) = (1, 1)
            case "pan-right": (g, b) = (1, 2)
            case "pan-y": (g, b) = (2, 12)
            case "pan-up": (g, b) = (2, 4)
            case "pan-down": (g, b) = (2, 8)
            case "pinch-zoom": (g, b) = (4, 0) // no page zoom natively
            default: return all // auto / manipulation (alone: all), none with others, an unknown word
            }
            if groups & g != 0 { return all }
            groups |= g; bits |= b
        }
        return groups == 0 ? all : bits
    }

    /// The pans a touch that went down on `hit` may start: the boxes' up to and including the nearest scroll container's.
    /// A carousel's scroll view stands for the page's JS drag (Embla), which pointer events drive whatever the boxes
    /// declare: its own axis may begin (Embla's setup puts `touch-action: pan-y pinch-zoom` on its container); the other
    /// keeps following the boxes.
    static func pans(from hit: UIView) -> UInt8 {
        var bits = all, v: UIView? = hit
        while let cur = v {
            if let b = cur as? NNBoxView, let s = b.box?.owner?.style { bits &= pans(s[.touchAction]) }
            if let scroll = cur as? UIScrollView { // a box's scroll view: its box (the scroll container) still counts; the page ends it
                if !(cur is NNPageScrollView), let b = cur.superview as? NNBoxView {
                    if let s = b.box?.owner?.style { bits &= pans(s[.touchAction]) }
                    if let c = b.carousel, scroll.isScrollEnabled { bits |= MainActor.assumeIsolated { c.config.vertical } ? 12 : 3 }
                }
                break
            }
            v = cur.superview
        }
        return bits
    }

    /// Whether a pan whose first move is along `vertical`, the finger moving by `d` (down / right positive), may start.
    static func starts(_ bits: UInt8, vertical: Bool, finger d: CGFloat) -> Bool {
        bits & (vertical ? (d > 0 ? 4 : 8) : (d > 0 ? 1 : 2)) != 0
    }

    /// A scroll view's pan recognizer, about to begin on `hit` along NNScrollLatch.direction's `d` (its `dir` is the
    /// content's: > 0 when the finger moves up / left): false when the touch's `touch-action` does not let it start.
    /// Also false when the page keeps the touch: its first touchmove was prevented (NNDocumentView.keepsTouch).
    static func lets(_ hit: UIView, _ d: (vertical: Bool, dir: CGFloat)) -> Bool {
        let bits = pans(from: hit)
        guard bits == all || starts(bits, vertical: d.vertical, finger: -d.dir) else { return false }
        var v: UIView? = hit
        while let cur = v, !(cur is NNDocumentView) { v = cur.superview }
        return !((v as? NNDocumentView)?.keepsTouch() ?? false)
    }
}

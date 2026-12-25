// Container of a document's root box view. Touches on any box view travel up the responder chain to here:
// touch down presses the element under the finger (hover/active atoms), a touch that ends on the same element
// without moving clicks it. Inside a UIScrollView, scrolling cancels the touch as it does for UIControls. A touch whose
// `touch-action` does not let its first move start a pan (NNTouchAction) is held: no scroll view takes it, its pointer
// moves go on past the slop and its lift sends pointerup without a click, as in Chrome.
// The fixed-position layer is one too: it lets touches outside its boxes through to the scroll view below.

import UIKit
import UIKit.UIGestureRecognizerSubclass

public final class NNDocumentView: UIView {
    weak var document: NNDocument?
    private let passesThrough: Bool
    private var pressed: NNElement?
    #if NN_EXPERIMENTAL_JS_WORKER
    private var overlap: NNWorkerRelease.Press?
    #endif
    /// The touch being tracked: a scroll view inside the document passes its touches on (NNOverflowScrollView), and
    /// UIKit may deliver them here as well.
    private weak var tracked: UITouch?
    private var start: CGPoint = .zero
    private var startTime: TimeInterval = 0
    private static let slop: CGFloat = 10
    /// A touch held this long within the slop is a long press (UIKit's UILongPressGestureRecognizer default): its lift is
    /// no tap (no mouse events, no click), as Chrome sends none after a long press (wad-touch-events-native).
    private static let longPress: TimeInterval = 0.5
    /// The pans the tracked touch may start (NNTouchAction), and whether it moved past the slop as the page's (held).
    private var pans = NNTouchAction.all
    private var held = false
    /// The answer of the touch's first touchmove past the slop when the page has a listener that may cancel it (nil: not
    /// asked yet; keepsTouch).
    private var answered: Bool?
    /// keepsTouch is dispatching to JS from inside UIKit's event delivery on purpose (no dev warning: NNIslandsRuntime).
    static var asking = false
    /// Another finger landed while the tracked touch was down: its lift is no tap.
    private var multi = false
    /// A touch the page took for a scroll: its element, which still gets the touch's touchmoves and its touchend at the
    /// lift (Chrome sends no touchcancel there), and the scroll view's pan once one took the touch from this view.
    private var panned: NNElement?
    private weak var pan: UIPanGestureRecognizer?
    /// The tracked press's look (:hover / :active) waiting for no scroll to take the touch (showsPressLater); nil: shown.
    private var pressLook: DispatchWorkItem?

    init(passesThroughEmptyAreas: Bool = false) {
        passesThrough = passesThroughEmptyAreas
        super.init(frame: .zero)
        isMultipleTouchEnabled = true
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// iPads: `:hover` and the pointer effects (NNPointer), from the first time the view is on screen.
    private var pointer: NNPointer?

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { document?.layoutAnimations.shown() }
        if pointer == nil, window != nil, NNPointer.isAvailable { pointer = NNPointer(self) }
        if window != nil, !(gestureRecognizers ?? []).contains(where: { $0 is NNDragRecognizer }) { addGestureRecognizer(NNDragRecognizer()) } // DOM/NNDrag
    }

    public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = documentHit(point, with: event)
        #if DEBUG
        // The dev Highlight (Dev/NNHighlight): a tap explains the element instead of reaching the app. A hosted view
        // (a text field, a <select>'s menu button, a web island) would take the touch before the window's tap
        // recognizer (UIKit lets a control's own tap win), so its box takes it; an overflow box keeps its scrolling.
        if NNHighlight.takesTouches, var v = hit {
            while !(v is NNBoxView || v is NNOverflowScrollView), v !== self, let up = v.superview { v = up }
            return v
        }
        #endif
        return hit
    }

    private func documentHit(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard isUserInteractionEnabled, !isHidden, alpha > 0.01, self.point(inside: point, with: event) else { return nil }
        let hit = hitSubview(point, with: event) ?? self // fixed boxes stack by z-index too
        guard passesThrough else { return hit }
        // Touches outside the fixed boxes go to the scroll view below. A hit inside a box can be a view that is not a
        // box view itself (interactive Liquid Glass, a hosted form control such as a <select>): its box decides.
        var v: UIView? = hit
        while let cur = v, cur !== self, !(cur is NNBoxView) {
            if cur is NNWebOverlayHost { return hit }
            v = cur.superview
        }
        return (v as? NNBoxView)?.box?.owner == nil ? nil : hit
    }

    /// One press at a time: another finger landing while the tracked touch is down presses nothing itself and takes the
    /// press's tap away: its lift sends pointerup and touchend, no click (Chrome 157 on Android: `down down up tend up
    /// tend`, no click; the second finger's own pointer events are not sent). The same touch delivered again is ignored.
    /// Android: NNInput's ACTION_POINTER_DOWN (lockstep).
    public override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        if let tracked, tracked.phase != .ended, tracked.phase != .cancelled { // the tracked finger is still down
            if touches.contains(where: { $0 !== tracked }) { multi = true }
            return
        }
        guard let touch = touches.first, let document else { return }
        document.overlays.pressBegan() // (an outside press is decided as the finger comes down, Base UI's pointerdown)
        release() // a press whose touch is gone without an end
        if pan == nil { endPan(.panCancel, at: start) } // a scroll's touch this view tracked, gone without an end
        tracked = touch
        multi = touches.count > 1 // two fingers at once: the first presses, its lift is no tap
        start = touch.location(in: self)
        startTime = touch.timestamp
        held = false
        answered = nil
        pans = touch.view.map(NNTouchAction.pans(from:)) ?? NNTouchAction.all
        // no element under the finger (the page below its content): the root's when the document has listeners or an
        // overlay is open (NNDocument.pressedBelowContent)
        pressed = document.element(at: start, in: self) ?? document.pressedBelowContent
        #if NN_EXPERIMENTAL_JS_WORKER
        overlap = pressed.flatMap { document.pendingRelease?.press($0, in: self) }
        #endif
        if let pressed {
            // (the page's own touch delay may have held the began already: the look waits only what is left)
            let wait = Self.pressDelay - (ProcessInfo.processInfo.systemUptime - touch.timestamp)
            if wait > 0.004, let hit = touch.view, Self.showsPressLater(on: hit) {
                let look = DispatchWorkItem { [weak self, weak document] in
                    guard let self, self.pressLook != nil, let pressed = self.pressed else { return }
                    self.pressLook = nil
                    document?.setPressed(pressed, true)
                }
                pressLook = look
                DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: look)
            } else {
                document.setPressed(pressed, true)
            }
            let payload = pointerPayload(start, buttons: 1)
            #if NN_EXPERIMENTAL_JS_WORKER
            if let overlap {
                overlap.scheduleDown(payload)
                return
            }
            #endif
            NNEventLoop.afterEvent { [weak document] in document?.pointer(.down, at: pressed, payload: payload) }
        }
    }

    /// A touch point as islands' pointer events carry it: `x`/`y` in the document view, `clientX`/`clientY` in the
    /// viewport (the safe area's origin, the window's under `cover`, as getBoundingClientRect's rects: NNDocument.clientInset).
    private func pointerPayload(_ p: CGPoint, buttons: Int) -> [String: Any] {
        let w = convert(p, to: nil), inset = document?.clientInset ?? window?.safeAreaInsets ?? .zero
        return ["x": p.x, "y": p.y, "clientX": w.x - inset.left, "clientY": w.y - inset.top, "buttons": buttons]
    }

    public override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let touch = touches.first(where: { $0 === tracked }) else { return }
        let p = touch.location(in: self)
        if let panned, pan == nil { return send(.panMove, at: panned, p, buttons: 1) }
        guard pressed != nil else { return }
        if !held, hypot(p.x - start.x, p.y - start.y) > Self.slop {
            let vertical = abs(p.y - start.y) >= abs(p.x - start.x)
            guard pans != NNTouchAction.all, !NNTouchAction.starts(pans, vertical: vertical, finger: vertical ? p.y - start.y : p.x - start.x) else {
                return keepsTouch() ? () : scrolled(at: p) // a prevented first touchmove keeps it (it was this move's)
            }
            held = true // no pan starts: the page's drag (a slider thumb, a canvas, a drag handle)
        }
        if let pressed, let document {
            let payload = pointerPayload(p, buttons: 1), phase: NNPointerPhase = held ? .drag : .move
            #if NN_EXPERIMENTAL_JS_WORKER
            if let overlap {
                NNEventLoop.afterEvent { overlap.pointer(phase, payload: payload) }
                return
            }
            #endif
            NNEventLoop.afterEvent { [weak document] in document?.pointer(phase, at: pressed, payload: payload) }
        }
    }

    public override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        if pan == nil, let touch = touches.first(where: { $0 === tracked }), panned != nil { return endPan(.panEnd, at: touch.location(in: self)) }
        guard let target = pressed, let touch = touches.first(where: { $0 === tracked }) else { return }
        #if NN_EXPERIMENTAL_JS_WORKER
        let endingPress = overlap
        overlap = nil
        #endif
        NNOverlayTiming.lastTouchEnd = touch.timestamp // tap → overlay timings (-NNOverlayTimings)
        if held { // a drag the page kept: pointerup where the finger lifted, no click (Chrome sends no tap after a drag)
            release()
            let payload = pointerPayload(touch.location(in: self), buttons: 0)
            #if NN_EXPERIMENTAL_JS_WORKER
            if let endingPress {
                NNEventLoop.afterEvent { endingPress.finish(payload: payload, noTap: true) }
                return
            }
            #endif
            NNEventLoop.afterEvent { [weak document] in document?.pointer(.up, at: target, payload: payload) }
            return
        }
        // a lift past the slop whose moves this view never saw (a flick within a scroll view's touch delay: UIKit hands
        // the began and the end over together) is no tap: Chrome sends no click after a moved touch
        let lifted = touch.location(in: self), moved = hypot(lifted.x - start.x, lifted.y - start.y) > Self.slop
        let payload = pointerPayload(start, buttons: 0), noTap = multi || moved || touch.timestamp - startTime >= Self.longPress
        if noTap { release() } else { // a tap shows its press (at the lift when it waited) for Blink's minimum (NNDocument.releaseTap)
            answered = nil
            if pressLook != nil { pressLook?.cancel(); pressLook = nil; document?.setPressed(target, true) }
            document?.releaseTap(target)
            pressed = nil
        }
        #if NN_EXPERIMENTAL_JS_WORKER
        if let endingPress {
            NNEventLoop.afterEvent { endingPress.finish(payload: payload, noTap: noTap) }
            return
        }
        #endif
        // after this callback (a handler may open alert(): NNEventLoop)
        NNEventLoop.afterEvent { [weak self] in
            guard let document = self?.document else { return }
            document.pointer(.up, at: target, payload: payload)
            if !noTap, document.pointer(.tap, at: target, payload: payload) { document.click(target, payload: payload) }
        }
    }

    public override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard tracked == nil || touches.contains(where: { $0 === tracked }) else { return }
        document?.dragging?.touchEnded(at: nil, time: CACurrentMediaTime(), lifted: false) // (Motion's pointercancel ends a drag as a lift)
        // a scroll view's pan that began took the touch: a scroll (its moves and its end follow), else the touch is gone.
        // (Its delegate is the scroll view: the page's pan sits on the screen's view, NNScreenController.)
        let touch = touches.first(where: { $0 === tracked })
        if let touch, let scrolling = touch.gestureRecognizers?.first(where: {
            ($0.state == .began || $0.state == .changed) && ($0.delegate as? UIScrollView)?.panGestureRecognizer === $0 }) as? UIPanGestureRecognizer {
            return scrolled(at: touch.location(in: self), by: scrolling)
        }
        if pan == nil { endPan(.panCancel, at: touch?.location(in: self) ?? start) }
        release(cancel: true)
    }

    /// Chrome's slow path: the tracked touch's first move past the slop, when a listener that may cancel touchmove is on
    /// its element's path or the document's (dom-element.js `onTouchMoveActive`: a reorderable list's long-press drag,
    /// @dnd-kit's TouchSensor, react-beautiful-dnd), is dispatched now, before any pan begins: prevented, the touch is the
    /// page's (held: no scroll view takes it, its moves go on as pointermove + cancelable touchmove), else a pan may
    /// begin. Asked once per touch, by the first of this view's slop and a scroll view's gestureRecognizerShouldBegin
    /// (NNTouchAction.lets); pages without such a listener pay nothing.
    func keepsTouch() -> Bool {
        // the answer is the tracked touch's while it is down: a new touch's pan asked before its touchesBegan has none
        guard let touch = tracked, touch.phase != .ended, touch.phase != .cancelled else { return false }
        if let answered { return answered }
        guard let pressed, let document, !held else { return false }
        #if NN_EXPERIMENTAL_JS_WORKER
        if let overlap, !overlap.prepareForPan() {
            release()
            return false
        }
        #endif
        guard Self.waitsForMove(pressed) else { answered = false; return false }
        Self.asking = true
        defer { Self.asking = false }
        let kept = !document.pointer(.drag, at: pressed, payload: pointerPayload(touch.location(in: self), buttons: 1))
        answered = kept
        if kept { held = true }
        return kept
    }

    /// Whether a touchmove listener that may cancel it is on `el`'s path or the document's (dom-element.js
    /// `onTouchMoveActive`): a touch there waits for its first touchmove before a pan (keepsTouch, NNPageScrollView).
    static func waitsForMove(_ el: NNElement?) -> Bool {
        if NNIslandsRuntime.shared.documentEvents.contains("onTouchMoveActive") { return true }
        var e = el
        while let cur = e { if cur.props["$events"]?.array?.contains(.string("onTouchMoveActive")) == true { return true }; e = cur.parent }
        return false
    }

    /// The page's touch delay (delaysContentTouches) for a touch on `hit`, as UIKit's own scroll views delay and Chrome
    /// shows a press only once no scroll began. A touch on an element with a touchmove listener that may cancel it (or
    /// one on the document) or in a Motion drag's element reaches the page at once (keepsTouch asks its first move; a
    /// delayed press of a flick shorter than the delay landed at the down point after the drag uncovered it: a swipe
    /// row's hidden Delete). A page element listening for the start also gets the event immediately,
    /// but its press look still waits for the scroll decision.
    static func delayTouches(of scroll: UIScrollView, on hit: UIView) {
        let owner = boxOwner(of: hit, below: scroll)
        let atOnce = pressesAtOnce(owner, in: scroll) || (hit is NNBoxView && observesStart(owner))
        if scroll.delaysContentTouches == atOnce { scroll.delaysContentTouches = !atOnce }
    }

    /// Include listeners on the bubbling path. Capture handlers also register their base name
    /// in $events. A hosted UIKit control inside the box keeps its normal touch policy.
    private static func observesStart(_ owner: NNElement?) -> Bool {
        // A document pointerdown can install a blocking touchmove listener
        // for this drag. Waiting until after the pan starts loses that first move.
        if NNIslandsRuntime.shared.documentEvents.contains("onPointerDown") { return true }
        return owner?.closest { element in
            guard let events = element.props["$events"]?.array else { return false }
            return events.contains(.string("onPointerDown")) || events.contains(.string("onTouchStart"))
        } != nil
    }

    /// Match the scroll views' normal delay for the press look when events arrive early.
    static let pressDelay: TimeInterval = 0.15

    /// A touch in an overflow box or on a page listener: events go at once (pointerdown, touchstart, then
    /// pointercancel when the box scrolls, as Chrome and Android send them), its press look (:hover / :active) only once
    /// no scroll took it within `pressDelay` (E-277, edge-watchlist-latency: a box's rows pressed at once took the hover
    /// look and two style passes at every drag's start; the box delaying the whole touch sent a quick drag no events).
    /// Not where the page presses at once (pressesAtOnce). Android: NNInput.showPress (lockstep).
    static func showsPressLater(on hit: UIView) -> Bool {
        var v: UIView? = hit
        while let cur = v, !(cur is UIScrollView) { v = cur.superview }
        guard let scroll = v as? UIScrollView,
              scroll is NNOverflowScrollView || (scroll is NNPageScrollView && !scroll.delaysContentTouches) else { return false }
        return !pressesAtOnce(boxOwner(of: hit, below: scroll), in: scroll)
    }

    private static func boxOwner(of hit: UIView, below scroll: UIScrollView) -> NNElement? {
        var v: UIView? = hit
        while let cur = v, !(cur is NNBoxView), cur !== scroll { v = cur.superview }
        return (v as? NNBoxView)?.box?.owner
    }

    /// The touch's element needs its first move (waitsForMove), is in a Motion drag's element, or the scroll view is a
    /// carousel's (it stops as the finger lands): pressed at once.
    private static func pressesAtOnce(_ owner: NNElement?, in scroll: UIScrollView) -> Bool {
        waitsForMove(owner) || owner?.closest({ $0.props["$drag"] != nil }) != nil || (scroll.superview as? NNBoxView)?.carousel != nil
    }

    /// A scroll view inside the document started scrolling: the touch is a scroll, not a press (UIKit does not always
    /// pass that scroll view's touchesCancelled on, NNContentScrollDelegate calls this instead).
    func cancelPress(_ scrollView: UIScrollView) {
        if pressed != nil || (panned != nil && pan == nil) { scrolled(at: scrollView.panGestureRecognizer.location(in: self), by: scrollView.panGestureRecognizer) }
    }

    /// The page took the touch for a scroll at `p`: pointercancel/out/leave, as Chrome sends when it starts scrolling,
    /// and a touchmove there; the next moves and the lift send touchmove / touchend (from this view's touches, or from
    /// `scroll`'s pan once a scroll view took them), no touchcancel: code that pairs touchstart with touchend (react-use's
    /// useLongPress) learns the finger is gone.
    private func scrolled(at p: CGPoint, by scroll: UIPanGestureRecognizer? = nil) {
        document?.dragging?.touchEnded(at: nil, time: CACurrentMediaTime(), lifted: false) // a scroll took the touch: pointercancel
        #if NN_EXPERIMENTAL_JS_WORKER
        if let overlap, !overlap.prepareForPan() {
            release()
            return
        }
        overlap = nil
        #endif
        if let pressed, let document {
            if pressLook != nil { pressLook?.cancel(); pressLook = nil } else { document.setPressed(pressed, false) }
            let payload = pointerPayload(start, buttons: 0)
            NNEventLoop.afterEvent { [weak document] in document?.pointer(.scroll, at: pressed, payload: payload) }
            send(.panMove, at: pressed, p, buttons: 1)
            panned = pressed
            self.pressed = nil
        }
        guard let scroll, panned != nil, pan == nil else { return }
        pan = scroll
        scroll.addTarget(self, action: #selector(panChanged(_:)))
    }

    @objc private func panChanged(_ g: UIPanGestureRecognizer) {
        guard g === pan, let panned else { return g.removeTarget(self, action: #selector(panChanged(_:))) }
        switch g.state {
        case .changed: send(.panMove, at: panned, g.location(in: self), buttons: 1)
        case .ended: endPan(.panEnd, at: g.location(in: self))
        case .cancelled, .failed: endPan(.panCancel, at: g.location(in: self))
        default: break
        }
    }

    /// The end of a touch the page took for a scroll (`.panEnd` at the lift, `.panCancel`).
    private func endPan(_ phase: NNPointerPhase, at p: CGPoint) {
        #if NN_EXPERIMENTAL_JS_WORKER
        let scroll = pan?.view as? NNOverflowScrollView
        #endif
        pan?.removeTarget(self, action: #selector(panChanged(_:)))
        pan = nil
        guard let el = panned else { return }
        panned = nil
        #if NN_EXPERIMENTAL_JS_WORKER
        if phase == .panEnd, NNWorkerRelease.enabled, let document, let scroll,
           let release = NNWorkerRelease(document, scroll, el, pointerPayload(p, buttons: 0)) {
            document.pendingRelease = release
            NNEventLoop.afterEvent { release.submit() }
            return
        }
        #endif
        send(phase, at: el, p, buttons: 0)
    }

    private func send(_ phase: NNPointerPhase, at el: NNElement, _ p: CGPoint, buttons: Int) {
        let payload = pointerPayload(p, buttons: buttons)
        NNEventLoop.afterEvent { [weak document] in document?.pointer(phase, at: el, payload: payload) }
    }

    /// `cancel`: the touch is gone (a second finger, the system took it): pointercancel and touchcancel.
    private func release(cancel: Bool = false) {
        #if NN_EXPERIMENTAL_JS_WORKER
        let endingPress = overlap
        overlap = nil
        #endif
        answered = nil
        if let pressed, let document {
            if pressLook != nil { pressLook?.cancel(); pressLook = nil } else { document.setPressed(pressed, false) }
            if cancel {
                let payload = pointerPayload(start, buttons: 0)
                #if NN_EXPERIMENTAL_JS_WORKER
                if let endingPress {
                    NNEventLoop.afterEvent { endingPress.pointer(.cancel, payload: payload) }
                    self.pressed = nil
                    return
                }
                #endif
                NNEventLoop.afterEvent { [weak document] in document?.pointer(.cancel, at: pressed, payload: payload) }
            }
        }
        pressed = nil
    }
}

/// Hands a hosted UIKit control's touches (a text field, a textarea, a `<select>`'s menu button: UIKit keeps them, the
/// responder chain never sees them) to its document view, which presses and clicks the element as for any box: a tap
/// on a field sends pointerdown … click, as Chrome does, so a document's outside-click hook hears it. Only observes:
/// never recognizes, never cancels or delays the control's own touches; the document view ignores a touch delivered
/// twice and a scroll still cancels the press. Android's hosted EditText / Spinner get theirs from NNInput (lockstep).
final class NNTouchForwarder: UIGestureRecognizer {
    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    private var documentView: NNDocumentView? {
        var v = view?.superview
        while let cur = v, !(cur is NNDocumentView) { v = cur.superview }
        return v as? NNDocumentView
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        (view as? NNTextControl)?.cancelDialogSelection()
        documentView?.touchesBegan(touches, with: event)
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { documentView?.touchesMoved(touches, with: event) }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        documentView?.touchesEnded(touches, with: event)
        state = .failed
    }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        documentView?.touchesCancelled(touches, with: event)
        state = .failed
    }
    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}

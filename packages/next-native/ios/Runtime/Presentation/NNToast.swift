// Toasts of the islands' `sonner` and Base UI `toast` shims (src/runtime/shims/sonner.js, shims/base-ui/toast.js):
// the app's look, native mechanics (SPEC §10.0). JS renders an `nn-toaster` element holding
//   * the viewport: an empty element with `$nnToastViewport` {edge: "bottom" | "top", gap, peek, scale, origin,
//     visible, expanded, enter}, styled by the app's CSS (Base UI's Toast.Viewport classes; sonner's toaster box),
//     whose laid-out frame is where the stack sits;
//   * one card per toast, newest first, with `$nnToast` {id, swipe: ["down", "right"…], ending}: the app's markup and
//     CSS (shadcn's Base UI toast; sonner's own look with the app's toastOptions), laid out by the document like the
//     page.
// Native does what the libraries compute per frame in JS from measured heights: each card is a Yoga root of the
// viewport's width in a window of its own above the app and its sheets (below a presentation the page stacks at or
// above the toaster: `restack`), stacked as the library stacks it (collapsed:
// the newest in front, older ones peeking `peek` pt each and scaled down by `scale` each; expanded: all of them `gap`
// apart; beyond `visible` hidden), sliding in from the edge and out again with the card's CSS transition timing, and
// swiped away with a pan (allowed directions follow the finger, the others resist). Events back to JS, dispatched on
// the nn-toaster element: toastSwipe {id, direction}, toastClosed {id} (its exit animation ended), toastInteract
// {active} (a finger is on a toast: timers pause), toastTap {id | null} (a tap on a toast outside its buttons expands
// the stack, a tap elsewhere collapses it, as tapping does in mobile Safari). Liquid Glass only when the app asks for
// it with a `native-glass` class on the card, which is then drawn like any glass element.

import UIKit
import yoga

/// The toasters of one document.
final class NNToasters {
    unowned let document: NNDocument
    private var elements: [ObjectIdentifier: Weak] = [:]
    /// Each card's CSS transition (duration, timing): the stack animates with it.
    private(set) var timings: [ObjectIdentifier: NNToastLayer.Timing] = [:]
    /// Cards whose CSS positions them itself (`position: absolute` / `fixed`, read before `adjust` clears it): the app's
    /// own pile (shadcn's), which a viewport's `list` config does not apply to.
    private(set) var positioned: Set<ObjectIdentifier> = []

    private struct Weak { weak var element: NNElement? }

    init(document: NNDocument) { self.document = document }

    func created(_ el: NNElement) {
        if el.tag == "nn-toaster" { elements[ObjectIdentifier(el)] = Weak(element: el) }
    }

    /// Before an element's subtree is freed: a card still on screen keeps a snapshot for its exit.
    func forgetting(_ el: NNElement) {
        if el.tag == "nn-toaster" { elements.removeValue(forKey: ObjectIdentifier(el)) }
        if el.props["$nnToast"] != nil {
            timings.removeValue(forKey: ObjectIdentifier(el))
            positioned.remove(ObjectIdentifier(el))
            NNToastLayer.shared.cardForgotten(el, in: self)
        }
    }

    /// The toaster shown: the first one in the document's tree.
    var toaster: NNElement? {
        guard let root = document.root else { return nil }
        return elements.values.compactMap(\.element).first { $0.closest { $0 === root } != nil }
    }

    /// End of every flush.
    func update() {
        guard !elements.isEmpty || NNToastLayer.shared.isShowing(self) else { return }
        NNToastLayer.shared.flushed(self)
    }

    /// A card's own positioning is replaced by the stack's: it is laid out unpositioned (its absolutely positioned
    /// parts, such as sonner's close button, still place against it), and native animates where it goes.
    func adjust(_ el: NNElement, _ s: inout NNComputedStyle) {
        // no transition (`transition: none`, `motion-reduce:transition-none`, sonner under Reduce Motion): no animation
        let durations = s[.transitionDuration].list?.compactMap(\.number) ?? [s[.transitionDuration].number ?? 0]
        let none = s[.transitionProperty].keyword == "none"
        timings[ObjectIdentifier(el)] = NNToastLayer.Timing(duration: none ? 0 : durations.max() ?? 0, function: NNTimingFunction(s[.transitionTimingFunction]))
        if let own = s[.position].keyword, own == "absolute" || own == "fixed" { positioned.insert(ObjectIdentifier(el)) }
        else { positioned.remove(ObjectIdentifier(el)) }
        s[.position] = .keyword("relative")
        for p: NNProp in [.top, .right, .bottom, .left, .marginTop, .marginRight, .marginBottom, .marginLeft, .zIndex, .transform,
                          .translate, .rotate, .scale, .animationName, .opacity, .height, .minHeight, .maxHeight] {
            s[p] = NNComputedStyle.initial[p]
        }
        s[.transitionProperty] = .keyword("none")
    }

    /// Dispatches a toast event on the toaster element, as a task after the UIKit callback that reported it (touches,
    /// the swipe, an animation's end): a handler may open alert() (DOM/NNEventLoop.swift).
    func dispatch(_ event: String, _ payload: [String: Any]) {
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = toaster, let delegate = document.delegate else { return }
            _ = delegate.document(document, dispatch: event, to: el, payload: payload)
        }
    }
}

/// The window the toasts live in and their mechanics: one for the app, showing the toaster of the top screen.
final class NNToastLayer: NSObject, UIGestureRecognizerDelegate {
    static let shared = NNToastLayer()
    /// How long a card that left the toaster without an exit stays (frozen) before it goes: a re-render's passing state.
    static let grace: CFTimeInterval = 0.15

    struct Timing {
        var duration: Double
        var function: NNTimingFunction
        static let fallback = Timing(duration: 0.4, function: .ease)
    }

    private var window: NNToastWindow?
    private let host = NNDocumentView(passesThroughEmptyAreas: true)
    private weak var active: NNToasters?
    private var slots: [String: Slot] = [:]
    /// Toasts already shown (on any screen): another screen's toaster shows them without sliding them in again.
    private var seen: Set<String> = []
    private var expanded = false
    private let anchorRoot = NNBox(kind: .container, owner: nil)
    private var observer: NSObjectProtocol?
    /// The toaster's viewport's stack level in the page (`level`).
    private var toasterLevel = 0
    private weak var dragging: Slot?
    private var axis: Character?

    /// Where a card goes (before the finger's drag).
    private struct Target {
        var frame: CGRect = .zero, anchorPoint = CGPoint(x: 0.5, y: 0.5), translationY: CGFloat = 0, scale: CGFloat = 1
        var alpha: CGFloat = 1, bottom = true, clips = false, z: CGFloat = 0
    }

    private final class Slot {
        let id: String
        let view = UIView()
        let root = NNBox(kind: .container, owner: nil)
        weak var element: NNElement?
        var height: CGFloat = 0
        var config: NNObject = [:]
        var target = Target()
        /// Exiting (ending, swiped, or its element went away): animating out, then gone.
        var exiting = false
        var drag: CGPoint = .zero
        var placed = false
        /// Its card's element went (a re-render made a new one for the same toast, or JS removed it): what it showed,
        /// until the next layout says which (android-shop-compat).
        var snapshot: UIView?
        /// When its card left the toaster without an exit (CACurrentMediaTime; 0: it is there).
        var missing: CFTimeInterval = 0

        /// Shows a picture of the card instead of its views (they go with the element).
        func freeze() {
            guard snapshot == nil, let snap = view.snapshotView(afterScreenUpdates: false) else { return }
            root.view.removeFromSuperview()
            view.addSubview(snap)
            snapshot = snap
        }

        /// Another element shows the same toast: its views again.
        func unfreeze() {
            guard let snap = snapshot else { return }
            snap.removeFromSuperview()
            snapshot = nil
            if root.view.superview !== view { view.addSubview(root.view) }
        }

        init(id: String) {
            self.id = id
            view.addSubview(root.view)
        }

        var swipe: [String] { config["swipe"]?.array?.compactMap(\.string) ?? [] }

        /// Puts the view where `target` says, plus the drag.
        func apply() {
            let t = target
            view.layer.anchorPoint = t.anchorPoint
            view.bounds = CGRect(origin: .zero, size: t.frame.size)
            view.center = CGPoint(x: t.frame.minX + t.anchorPoint.x * t.frame.width, y: t.frame.minY + t.anchorPoint.y * t.frame.height)
            view.transform = CGAffineTransform(translationX: drag.x, y: t.translationY + drag.y).scaledBy(x: t.scale, y: t.scale)
            view.alpha = t.alpha
            view.clipsToBounds = t.clips
            view.layer.zPosition = t.z
        }
    }

    private override init() {
        super.init()
        let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
        pan.delegate = self
        host.addGestureRecognizer(pan)
        host.addGestureRecognizer(NNToastTouchObserver(layer: self))
        observer = NotificationCenter.default.addObserver(forName: NNRouter.didShowPage, object: nil, queue: .main) { [weak self] _ in
            self?.topChanged()
        }
    }

    // MARK: - Which toaster

    private var topDocument: NNDocument? { MainActor.assumeIsolated { NNAppShell.router?.top?.screen?.document } }

    func isShowing(_ toasters: NNToasters) -> Bool { active === toasters && !slots.isEmpty }

    func flushed(_ toasters: NNToasters) {
        if active !== toasters {
            // only the top screen's toaster shows (any toaster while there is no router, e.g. tests)
            if let top = topDocument, toasters.document !== top { return }
            switchTo(toasters)
        }
        layout()
    }

    private func topChanged() {
        guard let toasters = topDocument?.toasters, toasters !== active, toasters.toaster != nil else { return }
        switchTo(toasters)
        layout()
    }

    /// Another screen's toaster: its cards are other elements showing the same toasts (one store in JS).
    private func switchTo(_ toasters: NNToasters) {
        for slot in slots.values { slot.view.removeFromSuperview() }
        slots = [:]
        active = toasters
        host.document = toasters.document
    }

    // MARK: - Layout

    private func layout() {
        guard let toasters = active else { return }
        let document = toasters.document
        var viewport: NNElement?
        var cards: [NNElement] = []
        if let toaster = toasters.toaster { collect(toaster, &viewport, &cards) }
        let ids = Set(cards.compactMap(Self.id))
        // cards that went away without an exit: a re-render's passing state (the Shop's toaster after a Server Action's
        // refresh() had no cards for one flush, and each Add to cart took the earlier toasts away for good), or JS
        // removed them: a moment's grace, then out with a snapshot (android-shop-compat)
        let now = CACurrentMediaTime()
        for slot in slots.values where !ids.contains(slot.id) && !slot.exiting {
            if slot.missing == 0 {
                slot.missing = now
                slot.freeze()
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.grace + 0.02) { [weak self] in self?.active?.document.setNeedsFlush() }
            } else if now - slot.missing >= Self.grace {
                exit(slot, freeze: true, direction: nil)
            }
        }
        guard !cards.isEmpty || !slots.isEmpty, let window = ensureWindow() else { return hideWindowIfIdle() }
        // the page's viewport, where its fixed boxes go: the safe area (env(safe-area-inset-*) is 0 in it), or the whole
        // screen when the route's viewport export says `viewportFit: 'cover'` (env() is the safe area then, SPEC §10.5)
        var insets = document.env.safeArea == [0, 0, 0, 0] ? window.safeAreaInsets : .zero
        // The toast window has no tab bar of its own. Its bottom inset and the
        // bar's overlap both include the home indicator.
        let bar = NNOverlayController.barOverlap(document.overlays.bottomBar?())
        insets.bottom = max(insets.bottom, bar)
        // Keep the CSS slide, including dismissal, inside the viewport above the tabs.
        host.clipsToBounds = bar > 0
        let area = window.bounds.inset(by: insets)
        host.frame = area
        var config = viewport?.props["$nnToastViewport"]?.object ?? [:]
        // `list` (UI SDK's <ol>, web.css's toast-list): its config when the cards are in the list's flow; cards the app's
        // CSS positions itself (shadcn's `absolute` pile on UI SDK) keep the viewport's pile (Android NNToasts.layout)
        if let list = config["list"]?.object, let front = cards.first, !toasters.positioned.contains(ObjectIdentifier(front)) {
            for (k, v) in list { config[k] = v }
        }
        expanded = config["expanded"]?.bool ?? false
        toasterLevel = viewport?.style.map(Self.level) ?? 0
        document.overlayDepth += 1
        defer { document.overlayDepth -= 1 }
        let place = NNYoga.Placement(inBlockFlow: true, viewportHeight: Double(area.height))
        // the viewport: an empty `position: fixed` box placed by the app's CSS in the safe area
        var anchor = CGRect(x: 16, y: area.height - 16, width: area.width - 32, height: 0)
        if let viewport, viewport.style != nil {
            let box = document.ensureBox(viewport)
            document.sync(viewport, box, place: place, definiteWidth: true)
            anchorRoot.setItems([box])
            YGNodeStyleSetWidth(anchorRoot.yoga, Float(area.width))
            YGNodeStyleSetHeight(anchorRoot.yoga, Float(area.height))
            YGNodeCalculateLayout(anchorRoot.yoga, Float(area.width), Float(area.height), .LTR)
            anchorRoot.applyLayout()
            if anchorRoot.view.superview !== host { host.insertSubview(anchorRoot.view, at: 0) }
            anchor = box.layoutFrame
            if let s = viewport.style { Self.centre(s, &anchor, in: area.size) }
        }
        // each card: a Yoga root of the viewport's width
        var live: [Slot] = []
        for el in cards {
            guard let id = Self.id(el) else { continue }
            let slot = slots[id] ?? {
                let s = Slot(id: id)
                slots[id] = s
                return s
            }()
            if slot.exiting { continue } // an id shown again while its old card leaves: the old one finishes first
            slot.missing = 0
            slot.unfreeze() // a new element for the same toast (the toaster re-rendered: a refresh() after an action)
            slot.element = el
            slot.config = el.props["$nnToast"]?.object ?? [:]
            let box = document.ensureBox(el)
            let mark = document.inlineBlockCount // the card's inline-blocks are aligned once it is laid out
            document.sync(el, box, place: place, definiteWidth: true)
            let blocks = document.takeInlineBlocks(from: mark)
            slot.root.setItems([box])
            YGNodeStyleSetFlexDirection(slot.root.yoga, .column)
            YGNodeStyleSetAlignItems(slot.root.yoga, .stretch)
            YGNodeStyleSetWidth(slot.root.yoga, Float(anchor.width))
            YGNodeStyleSetMinHeight(box.yoga, .nan)
            YGNodeCalculateLayout(slot.root.yoga, Float(anchor.width), .nan, .LTR)
            slot.root.applyLayout()
            var lines = NNIntrinsic.LineAlignment(blocks) // inline-blocks alone on their lines, as in the document
            while lines.next() {
                YGNodeCalculateLayout(slot.root.yoga, Float(anchor.width), .nan, .LTR)
                slot.root.applyLayout()
            }
            let ending = slot.config["ending"].map { $0.bool == true || $0.string != nil } ?? false
            // collapsed, the cards behind the front one are as tall as it (sonner's and Base UI's
            // `height: var(--front-toast-height)`): their box shows below the front card of a top stack too
            if !ending, !expanded, let front = live.first?.height, box.layoutFrame.height < front {
                YGNodeStyleSetMinHeight(box.yoga, Float(front))
                YGNodeCalculateLayout(slot.root.yoga, Float(anchor.width), .nan, .LTR)
                slot.root.applyLayout()
            }
            slot.height = box.layoutFrame.height
            if slot.view.superview !== host { host.addSubview(slot.view) }
            if ending {
                exit(slot, freeze: false, direction: slot.config["ending"]?.string)
                continue
            }
            live.append(slot)
        }
        // `fit` (UI SDK's toast list: a shrink-to-fit <ol> at the region's start): the cards as wide as the widest one's
        // max-content, at most the viewport's width (Android NNToasts.layout)
        if config["fit"]?.bool == true, !live.isEmpty {
            var widest: CGFloat = 0
            for slot in live {
                YGNodeStyleSetWidthAuto(slot.root.yoga)
                YGNodeCalculateLayout(slot.root.yoga, .nan, .nan, .LTR)
                widest = max(widest, CGFloat(YGNodeLayoutGetWidth(slot.root.yoga)))
            }
            anchor.size.width = min(anchor.width, widest.rounded(.up))
            for slot in live {
                YGNodeStyleSetWidth(slot.root.yoga, Float(anchor.width))
                YGNodeCalculateLayout(slot.root.yoga, Float(anchor.width), .nan, .LTR)
                slot.root.applyLayout()
                slot.height = slot.element?.box?.layoutFrame.height ?? slot.height
            }
        }
        document.placeSliders()
        arrange(live, anchor: anchor, config: config, timings: toasters.timings)
        hideWindowIfIdle()
        restack()
    }

    /// A box's stack level in the page's root stacking context, as toasts and presentations compare it: a positioned
    /// box's z-index, else 0 (`auto`). On a tie the presentation is above: its portal is appended to the body when it
    /// opens, after the toaster's (Android dom/NNToasts.level).
    static func level(_ s: NNComputedStyle) -> Int {
        guard let position = s[.position].keyword, position != "static", let z = s[.zIndex].number else { return 0 }
        return Int(max(-2e9, min(2e9, z)))
    }

    /// The toasts' place: their window, above the app and its presentations; or, while the app shows a sheet (or a
    /// modal) that the page stacks at or above the toaster (NNPresentedContent.stackLevel ≥ the viewport's z-index: a
    /// Drawer portaled after a toast viewport of the same z-index, shadcn's z-50 Base UI toast; sonner's toaster is
    /// z-index 999999999), the app's window just below the lowest such presentation's container: under its dimming
    /// view, and its touches are its own, so a toast never sits over the sheet's controls. After each layout and each
    /// presentation's appearing and going (NNOverlayController).
    func restack() {
        guard let window, let root = window.rootViewController?.view else { return }
        var below: UIView?
        if !slots.isEmpty, let app = active?.document.view.window, app !== window {
            var vc = app.rootViewController
            while let next = vc?.presentedViewController {
                if let c = next as? NNOverlayController, let level = c.content?.stackLevel, level >= toasterLevel,
                   let container = c.presentationController?.containerView, container.window === app {
                    below = container
                    break
                }
                vc = next
            }
        }
        if let below, let app = below.window {
            if host.superview !== app || app.subviews.firstIndex(of: host).map({ $0 + 1 }) != app.subviews.firstIndex(of: below) {
                app.insertSubview(host, belowSubview: below)
            }
        } else if host.superview !== root {
            root.addSubview(host)
        }
    }

    /// CSS centres an absolutely positioned box between its two insets when both its margins on that axis are auto
    /// (CSS 2.1 §10.3.7, §10.6.4: shadcn's toast viewport `inset-x-4 mx-auto max-w-sm` on a screen wider than the
    /// max-width); Yoga takes the auto margins as 0 and leaves it at the start inset. Android NNToasts.centre.
    private static func centre(_ s: NNComputedStyle, _ f: inout CGRect, in size: CGSize) {
        guard let position = s[.position].keyword, position == "fixed" || position == "absolute" else { return }
        func auto(_ p: NNProp) -> Bool { s[p].keyword == "auto" }
        func px(_ p: NNProp, _ basis: CGFloat) -> CGFloat? {
            switch s[p] {
            case .number(let v): return CGFloat(v)
            case .percent(let v): return CGFloat(v) / 100 * basis
            default: return nil
            }
        }
        if auto(.marginLeft), auto(.marginRight), !auto(.left), let end = px(.right, size.width) {
            let free = size.width - end - f.maxX
            if free > 0 { f.origin.x += free / 2 }
        }
        if auto(.marginTop), auto(.marginBottom), !auto(.top), let end = px(.bottom, size.height) {
            let free = size.height - end - f.maxY
            if free > 0 { f.origin.y += free / 2 }
        }
    }

    /// The viewport and the cards under the toaster (a card's content is not searched).
    private func collect(_ el: NNElement, _ viewport: inout NNElement?, _ cards: inout [NNElement]) {
        for c in el.children where !c.isText {
            if c.props["$nnToast"] != nil {
                if c.style?.display != "none" { cards.append(c) }
            } else if c.props["$nnToastViewport"] != nil, viewport == nil {
                viewport = c
            } else {
                collect(c, &viewport, &cards)
            }
        }
    }

    private static func id(_ el: NNElement) -> String? {
        let v = el.props["$nnToast"]?.object?["id"]
        return v?.string ?? v?.number.map { String($0.saturatingInt) }
    }

    /// Where every live card goes: newest first, at the edge.
    private func arrange(_ live: [Slot], anchor: CGRect, config: NNObject, timings: [ObjectIdentifier: Timing]) {
        let bottom = config["edge"]?.string != "top"
        let gap = CGFloat(config["gap"]?.number ?? 14), peek = CGFloat(config["peek"]?.number ?? 14)
        let step = CGFloat(config["scale"]?.number ?? 0.05), visible = max(0, (config["visible"]?.number ?? 3).saturatingInt)
        let enter = CGFloat(config["enter"]?.number ?? 1)
        // "edge": scaled about the edge-side middle (Base UI's origin-bottom), else about the center (sonner)
        let edgeOrigin = config["origin"]?.string == "edge"
        let front = live.first?.height ?? 0
        var offset: CGFloat = 0
        for (i, slot) in live.enumerated() {
            let timing = slot.element.flatMap { timings[ObjectIdentifier($0)] } ?? .fallback
            let collapsed = !expanded && i > 0
            let h = collapsed ? front : slot.height
            let s = collapsed ? max(0, 1 - step * CGFloat(i)) : 1
            var t = Target()
            t.bottom = bottom
            t.frame = CGRect(x: anchor.minX, y: bottom ? anchor.maxY - h - (collapsed ? 0 : offset) : anchor.minY + (collapsed ? 0 : offset),
                             width: anchor.width, height: h)
            t.anchorPoint = CGPoint(x: 0.5, y: edgeOrigin ? (bottom ? 1 : 0) : 0.5)
            // collapsed cards share the front card's box and peek out above it (below it for a top stack)
            if collapsed { t.translationY = (bottom ? -1 : 1) * (peek * CGFloat(i) + (edgeOrigin ? (1 - s) * h : 0)) }
            t.scale = s
            t.alpha = i < visible ? 1 : 0
            t.clips = collapsed
            t.z = CGFloat(live.count - i)
            slot.target = t
            offset += slot.height + gap
            guard slot !== dragging else { continue }
            if !slot.placed {
                slot.placed = true
                let shown = !seen.insert(slot.id).inserted
                UIView.performWithoutAnimation(slot.apply)
                guard !shown, timing.duration > 0 else { continue }
                // in from beyond the edge, where the card's CSS starting style would bring it from
                slot.view.transform = CGAffineTransform(translationX: 0, y: (bottom ? 1 : -1) * enter * slot.height + t.translationY).scaledBy(x: s, y: s)
                slot.view.alpha = 0
            }
            Self.animate(timing, slot.apply)
        }
    }

    /// With the card's CSS transition; none (0 s) applies at once, as the browser does.
    private static func animate(_ t: Timing, _ changes: @escaping () -> Void) {
        guard t.duration > 0 else { return UIView.performWithoutAnimation(changes) }
        let cp = t.function.controlPoints ?? (0.25, 0.1, 0.25, 1)
        let animator = UIViewPropertyAnimator(duration: t.duration, controlPoint1: CGPoint(x: CGFloat(cp.0), y: CGFloat(cp.1)),
                                              controlPoint2: CGPoint(x: CGFloat(cp.2), y: CGFloat(cp.3)), animations: changes)
        animator.isUserInteractionEnabled = true
        animator.startAnimation()
    }

    // MARK: - Exit

    private func exit(_ slot: Slot, freeze: Bool, direction: String?) {
        guard !slot.exiting else { return }
        slot.exiting = true
        if dragging === slot { dragging = nil }
        if freeze { slot.freeze() }
        let size = slot.view.bounds.size
        var move = CGPoint(x: 0, y: (slot.target.bottom ? 1 : -1) * size.height)
        switch direction {
        case "left": move = CGPoint(x: -size.width, y: 0)
        case "right": move = CGPoint(x: size.width, y: 0)
        case "up", "top": move = CGPoint(x: 0, y: -size.height)
        case "down", "bottom": move = CGPoint(x: 0, y: size.height)
        default: break
        }
        let timing = slot.element.flatMap { el in active?.timings[ObjectIdentifier(el)] } ?? .fallback
        // a swipe continues from the finger quickly (sonner: 200 ms ease-out); a dismissal slides back out; a card
        // without a transition (Reduce Motion: sonner turns its animations off) leaves at once
        let still = timing.duration <= 0
        let animator = still ? UIViewPropertyAnimator(duration: 0, curve: .linear, animations: nil)
            : direction != nil ? UIViewPropertyAnimator(duration: 0.2, curve: .easeOut, animations: nil)
            : UIViewPropertyAnimator(duration: timing.duration, curve: .easeInOut, animations: nil)
        animator.addAnimations {
            slot.drag = CGPoint(x: slot.drag.x + move.x, y: slot.drag.y + move.y)
            slot.apply()
            slot.view.alpha = 0
        }
        animator.addCompletion { [weak self, weak slot] _ in
            guard let self, let slot else { return }
            slot.view.removeFromSuperview()
            if slots[slot.id] === slot { slots.removeValue(forKey: slot.id) }
            active?.dispatch("toastClosed", ["id": slot.id])
            hideWindowIfIdle()
            active?.document.setNeedsFlush() // a toast shown again under the same id while this one left comes in now (Android: arrange)
        }
        animator.startAnimation()
        // the cards behind move into its place
        DispatchQueue.main.async { [weak self] in self?.active?.document.setNeedsFlush() }
    }

    /// A card element is about to be freed (JS removed its toast).
    func cardForgotten(_ el: NNElement, in toasters: NNToasters) {
        guard toasters === active, let id = Self.id(el), let slot = slots[id], slot.element === el, !slot.exiting else { return }
        // the next layout exits it, unless a new element shows the same toast (a re-render of the toaster's island: every
        // Server Action's refresh() in the Shop did that, and each Add to cart took the earlier toasts away for good)
        slot.freeze()
        slot.element = nil
    }

    // MARK: - Window

    private func ensureWindow() -> NNToastWindow? {
        if let window { window.isHidden = false; return window }
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive }) ?? UIApplication.shared.connectedScenes.first as? UIWindowScene else { return nil }
        let w = NNToastWindow(windowScene: scene)
        w.toastLayer = self
        // above the app and its sheets, below alert(): while toasts show, NNWebDialog presents from an alert-level window
        // of its own, so the browser's dialog covers toasts too
        w.windowLevel = .alert - 1
        w.backgroundColor = .clear
        let root = UIViewController()
        root.view.backgroundColor = .clear
        root.view.addSubview(host)
        w.rootViewController = root
        w.isHidden = false
        window = w
        return w
    }

    /// The toasts' window is on screen (alert(), confirm() and prompt() then present above it).
    var isShowing: Bool { window.map { !$0.isHidden } ?? false }

    private func hideWindowIfIdle() {
        guard slots.isEmpty, let window, !window.isHidden else { return }
        window.isHidden = true
    }

    /// A touch outside every toast while the stack is expanded collapses it (the window lets the touch through).
    fileprivate func touchedOutside() {
        guard expanded else { return }
        expanded = false
        // hit-testing is no time to run JS (and re-layout views): right after, as a task
        active?.dispatch("toastTap", ["id": NSNull()])
    }

    // MARK: - Gestures

    private func slot(at point: CGPoint) -> Slot? {
        slots.values.filter { !$0.exiting && $0.view.alpha > 0.01 }.sorted { $0.target.z > $1.target.z }
            .first { $0.view.point(inside: $0.view.convert(point, from: host), with: nil) }
    }

    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard let pan = g as? UIPanGestureRecognizer, let slot = slot(at: pan.location(in: host)) else { return false }
        return !slot.swipe.isEmpty
    }

    @objc private func panned(_ g: UIPanGestureRecognizer) {
        switch g.state {
        case .began:
            dragging = slot(at: g.location(in: host))
            axis = nil
        case .changed:
            guard let slot = dragging else { return }
            let t = g.translation(in: host)
            if axis == nil, hypot(t.x, t.y) > 2 { axis = abs(t.x) > abs(t.y) ? "x" : "y" }
            guard let axis else { return }
            slot.drag = axis == "x" ? CGPoint(x: Self.follow(t.x, slot.swipe, "left", "right"), y: 0)
                : CGPoint(x: 0, y: Self.follow(t.y, slot.swipe, "up", "down"))
            UIView.performWithoutAnimation(slot.apply)
        case .ended, .cancelled, .failed:
            guard let slot = dragging else { return }
            dragging = nil
            let v = g.velocity(in: host)
            let amount = axis == "x" ? slot.drag.x : slot.drag.y
            let speed = abs(axis == "x" ? v.x : v.y) / 1000 // pt per ms, as sonner measures it
            let direction = axis == "x" ? (amount > 0 ? "right" : "left") : (amount > 0 ? "down" : "up")
            let aliases = [direction, direction == "down" ? "bottom" : direction == "up" ? "top" : direction]
            if g.state == .ended, axis != nil, aliases.contains(where: slot.swipe.contains), abs(amount) >= 45 || speed > 0.11 {
                exit(slot, freeze: false, direction: direction)
                active?.dispatch("toastSwipe", ["id": slot.id, "direction": direction])
            } else {
                slot.drag = .zero
                UIView.animate(withDuration: 0.35, delay: 0, usingSpringWithDamping: 0.8, initialSpringVelocity: 0,
                               options: [.allowUserInteraction], animations: slot.apply)
            }
        default: break
        }
    }

    /// Movement toward an allowed direction follows the finger; the other way resists (as sonner dampens it).
    private static func follow(_ delta: CGFloat, _ allowed: [String], _ negative: String, _ positive: String) -> CGFloat {
        let names = delta < 0 ? [negative, negative == "up" ? "top" : negative] : [positive, positive == "down" ? "bottom" : positive]
        if names.contains(where: allowed.contains) { return delta }
        return delta / (1.5 + abs(delta) / 20)
    }

    // MARK: - Touches on toasts

    fileprivate func touchBegan() { active?.dispatch("toastInteract", ["active": true]) }

    fileprivate func touchEnded(tapAt point: CGPoint?) {
        active?.dispatch("toastInteract", ["active": false])
        guard let point, let slot = slot(at: point) else { return }
        // a tap on a button or link is its click; a tap elsewhere on a toast expands the stack
        var v = host.hitTest(point, with: nil)
        while let cur = v, !(cur is NNBoxView) { v = cur.superview }
        if let el = (v as? NNBoxView)?.box?.owner, el.closest({ $0.isPressable }) != nil { return }
        expanded = true
        active?.dispatch("toastTap", ["id": slot.id])
    }
}

/// Lets every touch outside a toast through to the app.
private final class NNToastWindow: UIWindow {
    weak var toastLayer: NNToastLayer?
    /// UIKit reuses one event object for every touch: a new touch is a new timestamp.
    private var lastTouch: TimeInterval = 0

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        // while alert()/confirm()/prompt() is open the page is inert, toasts included: a tap must not be held for JS and
        // replayed after the answer (it would open the toast action's dialog again)
        if NNWebDialog.depth > 0 { return nil }
        let hit = super.hitTest(point, with: event)
        let outside = hit === self || hit === rootViewController?.view
        if outside, let event, event.type == .touches, event.timestamp != lastTouch {
            lastTouch = event.timestamp
            toastLayer?.touchedOutside()
        }
        return outside ? nil : hit
    }
}

/// Watches touches on the toasts without taking them: a finger down pauses the timers, a tap expands the stack.
private final class NNToastTouchObserver: UIGestureRecognizer {
    private weak var toastLayer: NNToastLayer?
    private var start: CGPoint?

    init(layer: NNToastLayer) {
        toastLayer = layer
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard start == nil, let touch = touches.first, let view else { return }
        start = touch.location(in: view)
        toastLayer?.touchBegan()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let start, let touch = touches.first, let view else { return }
        let p = touch.location(in: view)
        self.start = nil
        toastLayer?.touchEnded(tapAt: hypot(p.x - start.x, p.y - start.y) < 10 ? p : nil)
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        if start != nil { toastLayer?.touchEnded(tapAt: nil) }
        start = nil
        state = .failed
    }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}

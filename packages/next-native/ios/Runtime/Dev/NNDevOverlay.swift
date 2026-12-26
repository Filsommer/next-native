#if DEBUG
// The dev button (dev builds only; the Kotlin twin is dev/NNDevOverlay.kt): next-native's mark in a small floating
// surface, which a drag moves to another corner of the screen (it snaps there and stays there, across launches), above a
// bottom tab bar. Its badge counts the screen's issues: dev errors (compile errors, failed refetches, JS runtime errors,
// Fast Refresh failures), hints and the web islands the DOM scan made (client modules that need a DOM, NNWebIslandView); it
// turns red while there are errors (not as the compiling pill: its badge is). A tap opens its menu: Highlight, Inspect, Reload, UI FPS, the issues (a tap on an error opens
// Next's overlay for it again, NNDevErrorWeb). A new error opens the menu (the last good tree stays on screen behind it);
// it closes again once the errors it opened for are fixed. While the app waits on next dev compiling a route the button
// grows into a pill that says so, its mark drawing itself. Its frames and the menu its glass grows into: NNDevMenu.
// They live in a window of their own (NNDevWindow) over everything the app's window presents.

import UIKit

@MainActor
final class NNDevOverlay: NSObject, UIGestureRecognizerDelegate {
    enum Kind { case build, fetch, islands }
    enum Corner: String, CaseIterable {
        case topLeading, topTrailing, bottomLeading, bottomTrailing
        var top: Bool { self == .topLeading || self == .topTrailing }
        var leading: Bool { self == .topLeading || self == .bottomLeading }
    }
    struct Island: Equatable { let name: String; let why: String }

    /// The button's surface (it grows into the menu), what it shows, and where its touches count.
    let button = NNDevSurface()
    let mark = NNDevMark(), label = UILabel(), badge = NNDevBadge(), grip = UIView()
    let stage = NNDevStage()
    let fps = NNDevFPS()
    private var showsFPS = false
    private(set) var menu: NNDevMenu!
    /// The open menu.
    var panel: UIView { menu.panel }

    private(set) var errors: [(kind: Kind, title: String, message: String)] = []
    private(set) var islands: [Island] = []
    /// Hints (a tap that waited on a route without a loading.tsx: compiler/tap-waits.ts): counted by the badge, listed in
    /// the menu, never red and never opening it; one per key (a newer one replaces it), until a reload.
    private(set) var hints: [(key: String, title: String, message: String)] = []
    private(set) var isOpen = false
    /// The menu opened for an error by itself: it closes again when the errors are gone.
    private(set) var openedForError = false
    /// The tab bar's top (in the host) the button was placed above; nil: no bar there.
    private var placedBar: CGFloat?
    private var window: NNDevWindow?
    private var tabBar: () -> UIView? = { nil }
    /// How far a drag has moved the button from its corner.
    private(set) var drag = CGPoint.zero
    private var openBeforeDrag = false
    /// A tap on an error: Next's overlay for it again.
    var onTap: (() -> Void)?
    var onReload: (() -> Void)?
    var onInspect: (() -> Void)?
    /// The Highlight tool (Dev/NNHighlight): toggles it; `highlighted` says whether it is on (the button's state).
    var onHighlight: (() -> Void)?
    var highlighted: () -> Bool = { false }
    /// Inspect mode is on (Inspector/NNInspectorView; exclusive with Highlight): its button's state.
    var inspecting: () -> Bool = { false }
    static let size: CGFloat = 44
    private static let cornerKey = "NNDevButtonCorner"

    var corner = Corner(rawValue: UserDefaults.standard.string(forKey: NNDevOverlay.cornerKey) ?? "") ?? .bottomLeading {
        didSet { UserDefaults.standard.set(corner.rawValue, forKey: Self.cornerKey); layout() }
    }

    /// Nothing on screen yet (a launch waiting for `next dev`): the mark draws itself, as next dev's indicator does while a
    /// route renders and the browser's progress bar, instead of a blank page that looks frozen.
    var busy = false { didSet { mark.isDrawing = busy || isPill } }

    var buttonVisible: Bool {
        !isCovered && button.window?.isHidden == false && !stage.isHidden && !button.isHidden && button.alpha > 0
    }

    /// A plain dev load leaves the button at its usual size.
    // Let UIKit move the ring with the mark in the menu's spring while the arc spins independently.
    private var ring: UIView?
    var loading: Bool {
        get { ring != nil }
        set {
            guard newValue != loading else { return }
            guard newValue else { ring?.removeFromSuperview(); ring = nil; return }
            let host = UIView()
            host.isUserInteractionEnabled = false
            host.center = mark.center
            let arc = CAShapeLayer()
            arc.path = UIBezierPath(arcCenter: .zero, radius: 18, startAngle: 0, endAngle: .pi * 1.4, clockwise: true).cgPath
            arc.fillColor = nil
            arc.strokeColor = mark.tintColor.resolvedColor(with: mark.traitCollection).cgColor
            arc.lineWidth = 2
            arc.lineCap = .round
            host.layer.addSublayer(arc)
            button.content.addSubview(host)
            ring = host
            if !UIAccessibility.isReduceMotionEnabled {
                let spin = CABasicAnimation(keyPath: "transform.rotation")
                spin.byValue = 2 * Double.pi
                spin.duration = 0.85
                spin.repeatCount = .infinity
                arc.add(spin, forKey: "spin")
            }
        }
    }

    /// The app waits on next dev for the route `compiling`, which it compiles (NNDevClient): the button grows into a pill,
    /// its mark drawing itself and `Next.js compiling /todos…` beside it (next dev's indicator says `Compiling` beside its N
    /// in the browser), and shrinks back when the page arrives (nil). The page's own centred spinner stays hidden meanwhile
    /// (NNScreenController.loadingQuiet). A wait without a compile (a slow server) leaves it a circle.
    var compiling: String? {
        didSet {
            guard compiling != oldValue else { return }
            collapse?.cancel()
            collapse = nil
            guard compiling == nil else { return morph() }
            // (next dev's `built` and the page's answer come moments apart, and a compile can follow another: a short
            // grace keeps the pill from flickering shut between them)
            let work = DispatchWorkItem { [weak self] in self?.morph() }
            collapse = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
        }
    }
    private var collapse: DispatchWorkItem?
    /// The route of the open pill.
    private(set) var expanded: String?

    /// A big app's first build: the companion's progress while the dev bundle waits on it (NNDevClient.get), as the pill's
    /// text, `Building your app… 35 s · 1,204 modules`, before any compiling route (nil: the bundle arrived).
    var progress: String? { didSet { if progress != oldValue { morph() } } }
    /// The progress the open pill shows.
    private var shownProgress: String?
    static let compilingPrefix = "Next.js compiling "
    /// The pill opened (true) or closed (NNDevClient: the page's spinner stays hidden while it shows).
    var onCompiling: ((Bool) -> Void)?

    /// The button is a pill now (until the grace after `compiling` ended).
    var isPill: Bool { expanded != nil || shownProgress != nil }

    /// The issues the badge counts.
    var count: Int { errors.count + islands.count + hints.count }

    /// What the menu lists, as text (checks, automation).
    var text: String {
        (errors.map { "\($0.title)\n\($0.message)" } + islands.map { "\($0.name): \($0.why)" } + hints.map { "\($0.title)\n\($0.message)" })
            .joined(separator: "\n")
    }

    /// The menu's line about the screen.
    var status: String {
        if let shownProgress { return shownProgress }
        if let expanded { return "Compiling " + expanded }
        if !errors.isEmpty { return errors.count == 1 ? "1 error" : "\(errors.count) errors" }
        if showsFPS && fps.maxGapMs > 0 {
            return "Max UI \(fps.maxGapMs) ms" + (fps.maxDelayMs.map { " · JS \($0) ms" } ?? "")
        }
        return count == 0 ? "No issues" : count == 1 ? "1 issue" : "\(count) issues"
    }

    /// The agent tree's `dev` (Automation/NNAutomation): the button's corner, frame (pt in its host), badge and menu.
    var info: [String: Any] {
        func box(_ v: UIView) -> [CGFloat] {
            let f = v.superview.map { $0.convert(v.frame, to: stage) } ?? v.frame
            return [f.minX, f.minY, f.width, f.height].map { ($0 * 10).rounded() / 10 }
        }
        return ["corner": corner.rawValue, "count": count, "errors": errors.count, "hints": hints.count, "open": isOpen, "text": text, "busy": busy,
                "compiling": expanded.map { Self.compilingPrefix + $0 + "…" } ?? "", "progress": shownProgress ?? "",
                "frame": box(button), "panel": isOpen ? box(panel) : [],
                "fpsEnabled": showsFPS, "fps": fps.value as Any? ?? NSNull(), "maxFrameGapMs": fps.maxGapMs,
                "jsDelayMs": fps.jsDelayMs as Any? ?? NSNull(), "maxJsDelayMs": fps.maxDelayMs as Any? ?? NSNull(),
                "memoryMiB": fps.resources?.memoryMiB as Any? ?? NSNull(), "nativeViews": fps.resources?.nativeViews as Any? ?? NSNull(),
                "virtualRowsBuilt": fps.resources?.built as Any? ?? NSNull(), "virtualRowsTotal": fps.resources?.total as Any? ?? NSNull()]
    }

    /// What the tools draw and take touches in, in the window (the highlight keeps clear of it).
    var surfaces: [UIView] { [button].filter { $0.window != nil && !$0.isHidden && $0.alpha > 0 } }

    override init() {
        super.init()
        label.lineBreakMode = .byTruncatingMiddle
        label.alpha = 0
        label.isAccessibilityElement = false
        grip.isUserInteractionEnabled = false // (what VoiceOver and tests see: the surface itself can hold the whole menu)
        grip.isAccessibilityElement = true
        grip.accessibilityIdentifier = "nn-dev-button"
        grip.accessibilityTraits = .button
        stage.onLayout = { [weak self] in self?.layout() }
        for v in [mark, label, fps] { button.content.addSubview(v) }
        fps.onChange = { [weak self] reading in
            guard let self, !self.isPill else { return }
            self.grip.accessibilityValue = reading
        }
        for v in [badge, grip] as [UIView] { button.addSubview(v) }
        stage.group.contentView.addSubview(button)
        button.addGestureRecognizer(gesture(UITapGestureRecognizer(target: self, action: #selector(tapped))))
        button.addGestureRecognizer(gesture(UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))))
        menu = NNDevMenu(self)
        button.content.addSubview(menu.panel)
        render()
    }

    private func gesture(_ g: UIGestureRecognizer) -> UIGestureRecognizer {
        g.delegate = self
        return g
    }

    /// In a window of their own over `view`'s: a sheet the app presents (a persistent one stays up with its page), its
    /// dialogs and full-screen covers are in the app's window and covered the button there, with the pill that says why a
    /// tap waits. Below toasts and alert() (NNToast, NNWebDialog).
    func install(over view: UIView, tabBar: @escaping () -> UIView?) {
        guard let scene = view.window?.windowScene ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            return install(in: view, tabBar: tabBar)
        }
        let window = NNDevWindow(windowScene: scene)
        window.windowLevel = NNDevWindow.level
        window.backgroundColor = .clear
        let root = NNDevWindow.Root()
        root.onLayout = { [weak self] in self?.raise() } // (a rotation, a resize: the bar's top moved)
        window.rootViewController = root
        window.isHidden = false
        self.window = window
        install(in: root.view, tabBar: tabBar)
    }

    /// Next's error overlay is up (NNDevErrorWeb): the button, its menu with the same error, are under it.
    var isCovered = false {
        didSet { window?.isHidden = isCovered; updateFPS() }
    }

    /// `tabBar`: the bottom tab bar the button and its menu stay above (NNRouter.bottomTabBar).
    func install(in host: UIView, tabBar: @escaping () -> UIView?) {
        self.tabBar = tabBar
        stage.frame = host.bounds
        stage.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.addSubview(stage)
        render()
        layout()
    }

    func removeFromSuperview() {
        stage.removeFromSuperview()
        window?.isHidden = true
        window = nil
    }

    /// Over the app's views, above the tab bar (it is laid out by frame and may come after the button: placed again).
    func raise() {
        guard let host = stage.superview else { return }
        host.bringSubviewToFront(stage)
        if barTop() != placedBar || stage.placedFor != stage.geometry { layout() }
    }

    /// The tab bar's top in the host (it is in the app's window, the tools in their own over the same bounds).
    private func barTop() -> CGFloat? {
        guard let host = stage.superview, let bar = tabBar(), bar.superview != nil, bar.bounds.height > 0 else { return nil }
        let top = (bar.window === host.window ? bar.convert(bar.bounds, to: host) : host.convert(bar.convert(bar.bounds, to: nil), from: nil)).minY
        return top > host.bounds.midY ? top : nil // (nil: a bar not laid out yet)
    }

    /// Where the tools may be: the safe area less its margins, above the tab bar.
    private(set) var area = CGRect.zero

    /// Everything where the state puts it (inside a UIView animation: animated).
    func layout() {
        guard let host = stage.superview else { return }
        let safe = stage.safeAreaInsets, bar = barTop()
        placedBar = bar
        stage.placedFor = stage.geometry
        let bottom = min(host.bounds.height - safe.bottom, bar ?? .infinity) - 8
        area = CGRect(x: safe.left + 12, y: safe.top + 8, width: host.bounds.width - safe.left - safe.right - 24, height: bottom - safe.top - 8)
        menu.layout()
        ring?.center = mark.center
    }

    /// `body`, as one spring (at once with Reduce Motion, or off screen).
    static func spring(_ duration: Double = 0.45, _ bounce: Double = 0.2, delay: Double = 0, velocity: CGFloat = 0, _ body: @escaping () -> Void, done: (() -> Void)? = nil) {
        if UIAccessibility.isReduceMotionEnabled {
            UIView.performWithoutAnimation(body)
            done?()
            return
        }
        UIView.animate(springDuration: duration, bounce: bounce, initialSpringVelocity: velocity, delay: delay, options: [.allowUserInteraction, .beginFromCurrentState], animations: body) { _ in done?() }
    }

    /// Grows the button into the compiling pill or shrinks it back to its circle (`compiling`), as one spring.
    private func morph() {
        let text = progress, route = text == nil ? compiling : nil
        guard route != expanded || text != shownProgress else { return }
        let ticking = text != nil && shownProgress != nil // (the seconds and modules move on: the pill refits, no fade)
        (expanded, shownProgress) = (route, text)
        let open = isPill
        if let text {
            label.attributedText = NSAttributedString(string: text, attributes: [.font: UIFont.monospacedDigitSystemFont(ofSize: 13, weight: .regular)])
        } else if let route {
            let t = NSMutableAttributedString(string: Self.compilingPrefix, attributes: [.font: UIFont.systemFont(ofSize: 13, weight: .regular)])
            t.append(NSAttributedString(string: route + "…", attributes: [.font: UIFont.systemFont(ofSize: 13, weight: .semibold)]))
            label.attributedText = t
        }
        onCompiling?(open)
        grip.accessibilityValue = text ?? route.map { Self.compilingPrefix + $0 }
        mark.isDrawing = busy || open
        render()
        guard button.window != nil else { label.alpha = showsLabel ? 1 : 0; return layout() }
        if ticking { return Self.spring(0.3, 0) { self.layout() } }
        Self.spring(open ? 0.5 : 0.4, open ? 0.22 : 0.05) { self.layout() }
        // (the text fades in after the pill has room for it; it fades out in the shrink's first 0.12 s)
        UIView.animate(withDuration: open ? 0.2 : 0.12, delay: open ? 0.12 : 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
            self.label.alpha = self.showsLabel ? 1 : 0
        }
    }

    /// The pill's text shows (an open menu the button grew into says it itself).
    private var showsLabel: Bool { isPill && !isOpen }

    // MARK: - Issues

    /// An error (one per kind: a newer one replaces it); opens the menu unless `open` is false (an error the app's own
    /// boundary caught: the badge only, as Chrome's issues badge).
    func show(_ kind: Kind, _ title: String, _ message: String, open: Bool = true) {
        errors.removeAll { $0.kind == kind }
        errors.insert((kind, title, message.trimmingCharacters(in: .whitespacesAndNewlines)), at: 0)
        if !isOpen, open { setOpen(true, forError: true) } else { changed() }
        raise()
    }

    /// The error is fixed (only one of `kind`, when given).
    func hide(_ kind: Kind? = nil) {
        let before = errors.count
        errors.removeAll { kind == nil || $0.kind == kind }
        guard errors.count != before else { return }
        if errors.isEmpty, openedForError { setOpen(false) } else { changed() }
    }

    /// A hint (`key`: a newer one replaces it); the badge only.
    func hint(_ key: String, _ title: String, _ message: String) {
        hints.removeAll { $0.key == key }
        hints.insert((key, title, message), at: 0)
        changed()
        raise()
    }

    func clearHints() {
        guard !hints.isEmpty else { return }
        hints = []
        changed()
    }

    /// The web islands on screen now.
    func update(_ islands: [Island]) {
        raise()
        guard islands != self.islands else { return }
        self.islands = islands
        changed()
    }

    /// The issues or a tool's state changed: the open menu fits them.
    func changed() {
        render()
        guard stage.window != nil, isOpen else { return layout() }
        Self.spring(0.35, 0) { self.layout() }
    }

    private func render() {
        guard menu != nil else { return }
        let red = !errors.isEmpty && !isOpen && !isPill // (compiling is normal work: the pill is neutral, the badge says the errors)
        button.tone = red ? .error : .normal
        mark.tintColor = !red && (highlighted() || inspecting()) ? .systemBlue : button.ink
        fps.tintColor = mark.tintColor
        updateFPS()
        label.textColor = button.ink
        badge.set(count, alert: !errors.isEmpty, inverse: red)
        let issues = [errors.count == 1 ? "1 error" : "\(errors.count) errors", islands.count == 1 ? "1 web island" : "\(islands.count) web islands"]
        grip.accessibilityLabel = "next-native dev tools: " + (issues + (hints.isEmpty ? [] : [hints.count == 1 ? "1 hint" : "\(hints.count) hints"])).joined(separator: ", ")
        menu.render()
    }

    private func updateFPS() {
        let visible = showsFPS && !isOpen && !isPill && !isCovered
        mark.isHidden = visible
        if fps.enabled != visible { fps.enabled = visible }
    }

    /// The tools.
    var tools: [NNDevTool] {
        var out: [NNDevTool] = []
        if onHighlight != nil {
            out.append(.init(id: .highlight, title: "Highlight", on: highlighted()))
        }
        if onInspect != nil { out.append(.init(id: .inspect, title: "Inspect", on: inspecting())) }
        if onReload != nil { out.append(.init(id: .reload, title: "Reload")) }
        out.append(.init(id: .fps, title: "FPS + JS", on: showsFPS))
        if NNGo.enabled { out.append(.init(id: .home, title: "Go home")) } // Next Native Go: back to its projects
        return out
    }

    func run(_ id: NNDevTool.ID) {
        switch id {
        case .highlight: setOpen(false); onHighlight?()
        case .inspect: setOpen(false); onInspect?()
        case .reload: setOpen(false); onReload?()
        case .fps: showsFPS.toggle(); fps.clearPeak(); setOpen(false)
        case .home: setOpen(false); DispatchQueue.main.async { NNGo.goHome() }
        }
        render()
    }

    // MARK: - Gestures

    @objc func toggle() { setOpen(!isOpen) }

    func setOpen(_ on: Bool) { setOpen(on, forError: false) }

    private func setOpen(_ on: Bool, forError: Bool) {
        guard on != isOpen else { return }
        openedForError = on && forError
        isOpen = on
        menu.willOpen(on)
        render()
        guard stage.window != nil else { layout(); menu.didOpen(on); return }
        Self.spring(on ? 0.5 : 0.42, on ? 0.2 : 0.08) { self.layout(); self.label.alpha = self.showsLabel ? 1 : 0 } done: { [weak self] in if let self, self.isOpen == on { self.menu.didOpen(on) } }
        menu.animateOpen(on)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if g is UIPanGestureRecognizer { return !isOpen || onMark(touch.location(in: button)) }
        // (a tool's tap is its own; on the open menu only the mark closes it)
        var v = touch.view
        while let cur = v, cur !== button { if cur is UIControl { return false }; v = cur.superview }
        return !isOpen || onMark(touch.location(in: button))
    }

    private func onMark(_ p: CGPoint) -> Bool { grip.frame.insetBy(dx: -6, dy: -6).contains(p) }

    @objc private func tapped() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        toggle()
    }

    @objc private func panned(_ g: UIPanGestureRecognizer) {
        let t = g.translation(in: stage)
        switch g.state {
        case .began:
            openBeforeDrag = isOpen
            let forError = openedForError
            if isOpen { setOpen(false); openedForError = forError }
            Self.spring(0.25, 0.3) { self.button.transform = CGAffineTransform(scaleX: 1.1, y: 1.1) }
        case .changed:
            drag = t
            layout()
        case .ended, .cancelled, .failed:
            let v = g.velocity(in: stage) // a flick goes where it was thrown
            let r = menu.rest
            drop(at: CGPoint(x: r.midX + v.x * 0.15, y: r.midY + v.y * 0.15), velocity: v)
        default:
            break
        }
    }

    /// The end of a drag at `point` (the host's coordinates): the button snaps to the nearest corner.
    func drop(at point: CGPoint, velocity: CGPoint = .zero) {
        guard stage.superview != nil else { return }
        let r = menu.rest, from = CGPoint(x: r.midX, y: r.midY), b = stage.bounds
        drag = .zero
        let reopen = openBeforeDrag
        openBeforeDrag = false
        let settle = { self.corner = Corner.allCases.first { $0.leading == (point.x < b.midX) && $0.top == (point.y < b.midY) }!; self.button.transform = .identity }
        guard stage.window != nil else { settle(); if reopen { setOpen(true) }; return }
        let speed = hypot(velocity.x, velocity.y), way = max(hypot(from.x - point.x, from.y - point.y), 60)
        Self.spring(0.45, 0.28, velocity: min(speed / way, 12) * 0.3, settle) { [weak self] in
            if reopen, let self, !self.isOpen { self.setOpen(true) }
        }
        UIImpactFeedbackGenerator(style: .soft).impactOccurred()
    }
}

/// Over the host; its touches pass through except on the tools. `group`: what is in it can melt together (Liquid Glass).
final class NNDevStage: UIView {
    let group = NNDevGroup(effect: nil)
    var onLayout: (() -> Void)?
    struct Geometry: Equatable { let size: CGSize; let safe: UIEdgeInsets }
    var geometry: Geometry { Geometry(size: bounds.size, safe: safeAreaInsets) }
    var placedFor: Geometry?

    override init(frame: CGRect) {
        super.init(frame: frame)
        group.frame = bounds
        group.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(group)
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        if placedFor != geometry { onLayout?() }
    }
    override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); setNeedsLayout() }
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}

final class NNDevGroup: UIVisualEffectView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self || hit === contentView ? nil : hit
    }
}

/// The dev tools' window: over the app's, its touches pass through except on the tools; never key (the app's keyboard
/// and focus stay), and the app's window keeps deciding the status bar.
final class NNDevWindow: UIWindow {
    final class Root: UIViewController {
        var onLayout: (() -> Void)?
        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            onLayout?()
        }
    }

    /// Just over the app's window and all it presents: UIKit draws the edit menu (Copy, for the inspector's selected text)
    /// in its text effects window (level 10), which a higher level covered.
    static let level = UIWindow.Level.normal + 1

    override var canBecomeKey: Bool { false }
    /// UIKit asks the topmost window that covers the screen for its status bar style (a dev build only: not public).
    @objc(_canAffectStatusBarAppearance) private var affectsStatusBar: Bool { false }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self || hit === rootViewController?.view ? nil : hit
    }
}
#endif

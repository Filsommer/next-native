#if DEBUG
// The dev button's Highlight tool (SPEC §4.5; the Kotlin twin is dev/NNHighlight.kt): every element on screen outlined
// by how it is rendered, with a legend. Native views of server-rendered markup (Flight), of a client component (the
// islands' React in JavaScriptCore), of a Base UI / Radix shim (runtime/dev/inspect.js `__nnHighlightShims`), web
// islands (a WebView, SPEC §12), virtualized list rows (DOM/Virtual), and overlays presented by the system (a sheet,
// popover or callout) or drawn by their CSS (inline). Where an element's kind differs from its
// parent's, a small label names it. A tap explains the element under it (the web island's reason, as the CLI prints
// it; the native view kind) instead of reaching the app, native controls included (NNDocumentView.hitTest gives their
// touches to the box); the page still scrolls. Its own window, above presented sheets; the dev button and its panel
// stay above its marks (cut out of them; the legend and the card keep clear of them). It classifies every 500 ms and
// moves the outlines with their elements in every frame the app draws (right before Core Animation commits it: they
// ride the page's scrolling, at the display's rate); nothing runs while it is off. Exclusive with Inspect
// (NNInspectorView): turning one on turns the other off.

import UIKit

@MainActor
final class NNHighlight: NSObject, UIGestureRecognizerDelegate {
    static let shared = NNHighlight()

    enum Kind: String, CaseIterable {
        case server, client, shim, web, row, system, css
        var title: String {
            switch self {
            case .server: return "server markup"
            case .client: return "client component"
            case .shim: return "Base UI / Radix shim"
            case .web: return "web island"
            case .row: return "list row"
            case .system: return "system overlay"
            case .css: return "CSS overlay"
            }
        }
        var color: UIColor {
            switch self {
            case .server: return UIColor(red: 0.20, green: 0.55, blue: 0.95, alpha: 1)
            case .client: return UIColor(red: 0.13, green: 0.75, blue: 0.35, alpha: 1)
            case .shim: return UIColor(red: 0.62, green: 0.35, blue: 0.95, alpha: 1)
            case .web: return UIColor(red: 0.95, green: 0.25, blue: 0.25, alpha: 1)
            case .row: return UIColor(red: 0.95, green: 0.60, blue: 0.10, alpha: 1)
            case .system: return UIColor(red: 0.10, green: 0.75, blue: 0.80, alpha: 1)
            case .css: return UIColor(red: 0.90, green: 0.30, blue: 0.70, alpha: 1)
            }
        }
    }

    /// One outlined element.
    struct Mark {
        let element: NNElement
        let kind: Kind
        /// Where it is on screen (window points, clipped by its ancestors; null while off screen): `place()`, each frame.
        var frame: CGRect = .null
        /// When `place()` reads it again (CACurrentMediaTime).
        var due: TimeInterval = 0
        /// Set where the kind differs from the parent's: "web · chart.tsx".
        let label: String?
        /// In a presented sheet, popover, modal or callout: above the page (the page's marks are clipped out of it).
        var presented = false
    }

    private(set) var isOn = false
    /// While on, a touch on a document goes to the element's box view, not to a hosted control (NNDocumentView.hitTest).
    static var takesTouches = false
    private(set) var marks: [Mark] = []
    private var window: NNHighlightWindow?
    private let canvas = NNHighlightCanvas()
    private let legend = UILabel()
    private let card = UILabel()
    private var tap: UITapGestureRecognizer?
    /// Positions: a UIUpdateLink action before each commit (iOS 18+), a display link before. Classifying: a timer.
    private var link: AnyObject?
    private var timer: Timer?
    private var shims: [Int: String] = [:]
    private weak var picked: NNElement?
    /// The marks on screen.
    private var shown: [Mark] { marks.filter { !$0.frame.isNull } }

    /// The agent tree's `dev.highlight`: on, counts per kind, the labelled marks and the card's text.
    var info: [String: Any] {
        var counts: [String: Int] = [:]
        let shown = shown
        for m in shown { counts[m.kind.rawValue, default: 0] += 1 }
        return ["on": isOn, "counts": counts, "card": card.isHidden ? "" : card.text ?? "",
                "legend": legend.isHidden ? [] : legend.frame.automation,
                "labels": shown.compactMap { m in m.label.map { ["kind": m.kind.rawValue, "label": $0, "frame": m.frame.automation] } }]
    }

    func toggle() { set(!isOn) }

    func set(_ on: Bool) {
        guard on != isOn else { return }
        if on { NNInspectorView.shared.close() } // exclusive modes
        isOn = on
        if on { start() } else { stop() }
        Self.takesTouches = isOn
        onChange?()
    }
    /// It was turned on or off (the dev button shows it).
    var onChange: (() -> Void)?

    private func start() {
        guard let appWindow = NNAppShell.router?.view.window, let scene = appWindow.windowScene else { isOn = false; return }
        let w = NNHighlightWindow(windowScene: scene)
        w.windowLevel = .alert + 1
        w.frame = appWindow.bounds
        let root = UIViewController()
        root.view = NNPassthroughView()
        w.rootViewController = root
        canvas.frame = root.view.bounds
        canvas.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        root.view.addSubview(canvas)
        for l in [legend, card] {
            l.numberOfLines = 0
            l.backgroundColor = UIColor(white: 0.08, alpha: 0.9)
            l.layer.cornerRadius = 10
            l.layer.cornerCurve = .continuous
            l.clipsToBounds = true
            root.view.addSubview(l)
        }
        legend.accessibilityIdentifier = "nn-highlight-legend"
        card.accessibilityIdentifier = "nn-highlight-card"
        card.isHidden = true
        card.isUserInteractionEnabled = true
        card.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(closeCard)))
        w.touchable = [legend, card]
        w.isHidden = false
        window = w
        // taps explain the element under them (not the app's); pans still scroll the page
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = true
        tap.delegate = self
        appWindow.addGestureRecognizer(tap)
        self.tap = tap
        if #available(iOS 18, *) {
            // runs in every UI update the app makes anyway (a scroll, an animation), after its display links, so each
            // frame's outlines are where that frame's elements are; nothing at rest
            let link = UIUpdateLink(view: canvas)
            link.addAction(to: .beforeCATransactionCommit, target: self, selector: #selector(update(_:_:)))
            link.isEnabled = true
            self.link = link
        } else {
            let link = CADisplayLink(target: self, selector: #selector(tick))
            link.add(to: .main, forMode: .common)
            self.link = link
        }
        let timer = Timer(timeInterval: 0.5, repeats: true) { _ in MainActor.assumeIsolated { NNHighlight.shared.refresh() } }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        refresh()
    }

    private func stop() {
        if #available(iOS 18, *) { (link as? UIUpdateLink)?.isEnabled = false }
        (link as? CADisplayLink)?.invalidate()
        link = nil
        timer?.invalidate()
        timer = nil
        tap.map { $0.view?.removeGestureRecognizer($0) }
        tap = nil
        window?.isHidden = true
        window = nil
        canvas.removeFromSuperview()
        legend.removeFromSuperview()
        card.removeFromSuperview()
        marks = []
        shims = [:]
        picked = nil
    }

    @objc private func tick() { place() }

    @available(iOS 18, *)
    @objc private func update(_ link: UIUpdateLink, _ info: UIUpdateInfo) { place() }

    // MARK: - Classifying

    /// Recomputes the marks and redraws (every 500 ms; agents call it before reading `info`).
    func refresh() {
        let start = CACurrentMediaTime()
        defer { NNFrameProbe.shared.note("refresh", since: start) }
        guard isOn, let screen = NNAppShell.router?.top?.screen, let root = screen.document.root else { return }
        // one JS call for every element a shim drew
        let json = NNIslandsRuntime.shared.engine?.query("__nnHighlightShims", [], as: .string) ?? "{}"
        let object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: String] ?? [:]
        shims = Dictionary(uniqueKeysWithValues: object.compactMap { k, v in Int(k).map { ($0, v) } })
        let document = screen.document
        var out: [Mark] = []
        var presented = false
        @discardableResult
        func add(_ el: NNElement, _ kind: Kind, _ label: String?) -> Bool {
            guard el.boxView != nil else { return false }
            out.append(Mark(element: el, kind: kind, label: label, presented: presented)) // on screen or not: place()
            return true
        }
        /// `parent`: the kind of the nearest outlined ancestor; `shim`: its shim component, if it is one; `carried`: the
        /// label of a boxless ancestor (an `nn-island` is `display: contents`), for the first boxes below it.
        func walk(_ el: NNElement, parent: Kind, parentShim: String?, carried: String? = nil) {
            guard !el.isText, !el.isHidden else { return }
            if el.tag == "nn-overlay", let o = document.overlays.highlight(el) {
                // how it is presented: on its popup while it is open; a callout on its trigger
                let kind: Kind = o.system ? .system : .css
                if o.system, o.mode == "callout", let t = o.trigger { add(t, kind, "system " + o.mode) }
                if !o.open { return }
                let was = presented
                presented = o.system
                defer { presented = was }
                if let popup = o.popup { add(popup, kind, o.system ? "system " + o.mode : "CSS overlay") }
                for c in el.flowChildren { walk(c, parent: parent, parentShim: parentShim, carried: carried) }
                return
            }
            if el.listParent?.virtual != nil {
                add(el, .row, el.listParent?.virtual?.position(of: el).map { "row \($0.index + 1)/\($0.count)" } ?? "row")
            }
            let shim = el.id > 0 ? shims[el.id] : nil
            let kind: Kind, label: String?
            if document.hostedView(for: el) is NNWebIslandView {
                kind = .web
                label = "web · " + Self.short(el.props["module"]?.string ?? "")
            } else if el.tag == "nn-island" || el.tag == "nn-override" {
                kind = .client
                label = (el.tag == "nn-override" ? "override · " : "") + Self.short(el.island?.client.modulePath ?? el.island?.client.id ?? "")
            } else if let shim {
                kind = .shim
                label = parent == .shim && parentShim == shim ? nil : "shim · " + (shim.components(separatedBy: " › ").last ?? shim)
            } else if el.tag.hasPrefix("::") { // generated content: its element's
                kind = parent
                label = nil
            } else {
                kind = el.id > 0 ? .client : .server
                label = kind == parent ? nil : kind.title
            }
            let shown = carried.map { label == nil || label == kind.title ? $0 : label! } ?? label
            let boxed = add(el, kind, shown)
            if kind == .web { return } // the WebView draws the rest
            for c in el.flowChildren { walk(c, parent: kind, parentShim: shim, carried: boxed ? nil : shown) }
        }
        walk(root, parent: .server, parentShim: nil)
        marks = out
        place(force: true)
    }

    /// Where every mark is now (window points, clipped by its ancestors); redraws when one moved. Each frame the app
    /// draws, the marks that may have reached the screen since they were read: one off it by d points is read again
    /// d / `speed` seconds later (on a long page most marks are off screen: reading them all took ~1 ms a frame in a
    /// Debug build); all of them every 500 ms (refresh).
    private func place(force: Bool = false) {
        let start = CACurrentMediaTime()
        defer { NNFrameProbe.shared.note("place", since: start) }
        guard let w = window else { return }
        var clips: [ObjectIdentifier: CGRect] = [:]
        var moved = force
        let now = CACurrentMediaTime()
        for i in marks.indices where force || marks[i].due <= now {
            var f = CGRect.null, wait: CGFloat = 0 // hidden: read again next frame
            if let v = marks[i].element.boxView, case let clip = NNFrameProbe.clip(v, &clips), !clip.isNull {
                let box = v.convert(v.bounds, to: nil)
                f = box.intersection(clip)
                if f.isEmpty || !f.intersects(w.bounds) { f = .null }
                wait = max(Self.distance(box, w.bounds), Self.distance(clip, w.bounds)) / Self.speed
            }
            marks[i].due = now + Double(wait)
            if f != marks[i].frame { marks[i].frame = f; moved = true }
        }
        let tools = NNDevClient.shared?.devToolFrames ?? []
        guard moved || tools != canvas.holes else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true) // this frame's positions, not an animation towards them
        if tools != canvas.holes { canvas.holes = tools }
        let shown = shown
        if picked != nil, !shown.contains(where: { $0.element === picked }) { card.isHidden = true; picked = nil } // scrolled away
        canvas.pick(shown.first { $0.element === picked }?.frame)
        canvas.draw(shown)
        layoutLegend(in: w)
        CATransaction.commit()
    }

    /// How fast an element may move (points a second): a fast fling.
    static let speed: CGFloat = 12_000

    /// The gap between two rects (0 when they touch or overlap).
    static func distance(_ a: CGRect, _ b: CGRect) -> CGFloat {
        max(0, b.minX - a.maxX, a.minX - b.maxX, b.minY - a.maxY, a.minY - b.maxY)
    }

    /// `[project]/components/ui/chart.tsx` → `chart.tsx`
    static func short(_ module: String) -> String {
        String(module.split(separator: "/").last ?? Substring(module)).replacingOccurrences(of: " [app-client] (ecmascript)", with: "")
    }

    // MARK: - Legend and card

    /// What the legend's and the card's sizes were measured for (text layout once, not each frame).
    private var measured: (counts: [Kind: Int], width: CGFloat, legend: CGFloat, card: CGFloat?) = ([:], 0, 0, nil)

    /// The legend (at the top, or the bottom while the dev button is at the top) and the card (on the side its element
    /// is not on): each in the first gap of the safe area (the app's: the status bar, the home indicator) clear of the
    /// dev button, its panel and the tab bar; hidden when no gap fits.
    private func layoutLegend(in w: UIWindow) {
        var counts: [Kind: Int] = [:]
        for m in marks where !m.frame.isNull { counts[m.kind, default: 0] += 1 }
        let safe = (NNAppShell.router?.view.window ?? w).safeAreaInsets
        let width = w.bounds.width - 16 - safe.left - safe.right
        if counts != measured.counts || width != measured.width {
            let text = NSMutableAttributedString(string: "Highlight  ", attributes: [.font: UIFont.systemFont(ofSize: 11, weight: .bold), .foregroundColor: UIColor.white])
            for k in Kind.allCases {
                text.append(NSAttributedString(string: "■ ", attributes: [.font: UIFont.systemFont(ofSize: 11), .foregroundColor: k.color]))
                text.append(NSAttributedString(string: "\(k.title) \(counts[k] ?? 0)   ", attributes: [.font: UIFont.systemFont(ofSize: 10.5), .foregroundColor: UIColor(white: 0.9, alpha: 1)]))
            }
            let p = NSMutableParagraphStyle()
            p.firstLineHeadIndent = 8; p.headIndent = 8; p.tailIndent = -8
            text.addAttribute(.paragraphStyle, value: p, range: NSRange(location: 0, length: text.length))
            legend.attributedText = text
            let h = legend.sizeThatFits(CGSize(width: width - 12, height: .greatestFiniteMagnitude)).height + 8
            measured = (counts, width, h, width == measured.width ? measured.card : nil)
        }
        var blocks = canvas.holes
        if let bar = NNAppShell.router?.bottomTabBar, bar.window != nil { blocks.append(bar.convert(bar.bounds, to: nil)) }
        /// The free spans of the safe area's height between `blocks` (each with an 8 pt margin).
        func gaps(_ blocks: [CGRect]) -> [ClosedRange<CGFloat>] {
            let lo = safe.top + 4, hi = w.bounds.maxY - safe.bottom - 4
            var out: [ClosedRange<CGFloat>] = [], y = lo
            for b in blocks.map({ ($0.minY - 8, $0.maxY + 8) }).sorted(by: { $0.0 < $1.0 }) {
                if b.0 > y, min(b.0, hi) > y { out.append(y...min(b.0, hi)) }
                y = max(y, b.1)
            }
            if hi > y { out.append(y...hi) }
            return out
        }
        let buttonTop = (NNDevClient.shared?.devButtonFrame?.midY ?? w.bounds.maxY) < w.bounds.midY
        let fits = gaps(blocks).filter { $0.upperBound - $0.lowerBound >= measured.legend }
        if let g = buttonTop ? fits.last : fits.first {
            legend.isHidden = false
            legend.frame = CGRect(x: 8 + safe.left, y: buttonTop ? g.upperBound - measured.legend : g.lowerBound, width: width, height: measured.legend)
        } else { legend.isHidden = true }
        guard !card.isHidden else { return }
        let ch = measured.card ?? card.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height + 16
        measured.card = ch
        // the side of the screen the picked element is not on (and off it, when there is room)
        let element = marks.first { $0.element === picked }?.frame ?? .null
        let top = element.isNull || element.midY > w.bounds.midY
        let others = blocks + (legend.isHidden ? [] : [legend.frame])
        let wanted = min(ch, w.bounds.height * 0.4)
        let around = gaps(others + (element.isNull ? [] : [element])).filter { $0.upperBound - $0.lowerBound >= min(wanted, 80) }
        let room = around.isEmpty ? gaps(others).filter { $0.upperBound - $0.lowerBound >= min(wanted, 80) } : around
        guard let g = top ? room.first : room.last else { return }
        let h = min(wanted, g.upperBound - g.lowerBound)
        card.frame = CGRect(x: 8 + safe.left, y: top ? g.lowerBound : g.upperBound - h, width: width, height: h)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        // the dev button and its panel keep their taps
        var v = touch.view
        while let cur = v {
            if cur is NNDevSurface { return false }
            v = cur.superview
        }
        return true
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    @objc private func tapped(_ g: UITapGestureRecognizer) { explain(at: g.location(in: nil)) }

    @objc private func closeCard() {
        card.isHidden = true
        picked = nil
        canvas.pick(nil)
    }

    /// The card for the innermost mark under `point` (window points). Agents: `highlight {tap: [x, y]}`.
    func explain(at point: CGPoint) {
        guard isOn, let screen = NNAppShell.router?.top?.screen else { return }
        refresh()
        let marks = shown
        // the innermost: the last mark containing the point (marks are in document order, descendants after ancestors)
        let hit = NNInspector.element(at: point, in: screen)
        let mark = hit.flatMap { el in
            var e: NNElement? = el
            while let cur = e { if let m = marks.last(where: { $0.element === cur }) { return m }; e = cur.parent }
            return nil
        } ?? marks.last { $0.frame.contains(point) }
        guard let mark else { closeCard(); return }
        picked = mark.element
        canvas.pick(mark.frame)
        card.attributedText = describe(mark, in: screen)
        card.isHidden = false
        measured.card = nil
        if let w = window { layoutLegend(in: w) }
    }

    private func describe(_ mark: Mark, in screen: NNScreenController) -> NSAttributedString {
        let el = mark.element, document = screen.document
        var lines: [String] = []
        switch mark.kind {
        case .server: lines.append("Native view from server-rendered markup (the Flight payload)")
        case .client:
            let island = el.island ?? el.closest { $0.tag == "nn-island" }?.island
            lines.append("Native view from a client component (React in JavaScriptCore)")
            if let m = island?.client.modulePath ?? island?.client.id { lines.append("component: " + m.replacingOccurrences(of: "[project]/", with: "")) }
        case .shim:
            lines.append("Native view drawn by a Base UI / Radix shim")
            if let s = shims[el.id] { lines.append("shim: runtime/shims/" + s) }
        case .web:
            let module = el.props["module"]?.string ?? ""
            lines.append("Web island (WebView): " + module.replacingOccurrences(of: "[project]/", with: ""))
            let reason = NNWebIslands.shared.bundle?.manifest.web?.modules[module] ?? ""
            lines.append("why: " + (reason.isEmpty ? "\"use web\"" : reason))
        case .row:
            lines.append("Virtualized list row" + (el.listParent?.virtual?.position(of: el).map { " \($0.index + 1) of \($0.count)" } ?? ""))
        case .system, .css:
            if let o = (el.tag == "nn-overlay" ? el : el.closest { $0.tag == "nn-overlay" }).flatMap({ document.overlays.highlight($0) }) {
                lines.append((o.system ? "System presentation: " : "CSS-drawn overlay: ") + o.summary)
            } else {
                lines.append(mark.kind == .system ? "Opens a system presentation (its trigger)" : "CSS-drawn overlay")
            }
        }
        let native = NNInspector.native(el, in: screen)
        var view = el.boxView.map { String(describing: type(of: $0)) } ?? "no box"
        if let hosted = native["hostedView"] as? String { view += " hosting " + hosted }
        if let control = native["control"] as? [String: Any], let name = control.keys.first { view += " · " + name }
        lines.append("view: " + view)
        let text = NSMutableAttributedString(string: "\(NNInspectorSource.describe(el))  \(mark.kind.title)\n",
                                             attributes: [.font: UIFont.monospacedSystemFont(ofSize: 12, weight: .semibold), .foregroundColor: mark.kind.color])
        text.append(NSAttributedString(string: lines.joined(separator: "\n"), attributes: [.font: UIFont.systemFont(ofSize: 12), .foregroundColor: UIColor.white]))
        let p = NSMutableParagraphStyle()
        p.firstLineHeadIndent = 8; p.headIndent = 8; p.tailIndent = -8; p.paragraphSpacingBefore = 0
        text.addAttribute(.paragraphStyle, value: p, range: NSRange(location: 0, length: text.length))
        return text
    }
}

/// The marks: one stroked path per kind (a label-bearing mark's outline is thicker) and the labels.
@MainActor
private final class NNHighlightCanvas: UIView {
    private var layers: [NNHighlight.Kind: (thin: CAShapeLayer, thick: CAShapeLayer)] = [:]
    /// The marks inside a presentation, drawn over the page's (`page`, masked out where a presentation is).
    private var topLayers: [NNHighlight.Kind: (thin: CAShapeLayer, thick: CAShapeLayer)] = [:]
    private let page = CALayer()
    private let pageMask = CAShapeLayer()
    private let pickLayer = CAShapeLayer()
    private var labels: [UILabel] = []
    /// The dev button and its open panel (window points): nothing is drawn there (they are in the app's window, below).
    var holes: [CGRect] = [] {
        didSet {
            let path = UIBezierPath(rect: bounds)
            for h in holes { path.append(UIBezierPath(roundedRect: h, cornerRadius: h.width == h.height ? h.width / 2 : 16)) } // the round button, the panel
            holesMask.path = path.cgPath
            layer.mask = holes.isEmpty ? nil : holesMask
        }
    }
    private let holesMask = CAShapeLayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        pageMask.fillRule = .evenOdd
        holesMask.fillRule = .evenOdd
        layer.addSublayer(page)
        for (host, top) in [(page, false), (layer, true)] {
            for k in NNHighlight.Kind.allCases {
                let thin = CAShapeLayer(), thick = CAShapeLayer()
                for (l, width, alpha) in [(thin, 1.0, 0.55), (thick, 2.0, 1.0)] {
                    l.fillColor = nil
                    l.strokeColor = k.color.withAlphaComponent(alpha).cgColor
                    l.lineWidth = width
                    host.addSublayer(l)
                }
                if k == .row { thick.lineDashPattern = [5, 3] }
                if top { topLayers[k] = (thin, thick) } else { layers[k] = (thin, thick) }
            }
        }
        // the tapped element: violet, filled, so it shows on light and dark pages (white vanished on white; the user)
        let picked = UIColor(red: 0.55, green: 0.36, blue: 0.96, alpha: 1)
        pickLayer.fillColor = picked.withAlphaComponent(0.18).cgColor
        pickLayer.strokeColor = picked.cgColor
        pickLayer.lineWidth = 2.5
        layer.addSublayer(pickLayer)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        page.frame = bounds
        holesMask.frame = bounds
    }

    func pick(_ frame: CGRect?) { pickLayer.path = frame.map { UIBezierPath(rect: $0).cgPath } }

    func draw(_ marks: [NNHighlight.Mark]) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        // what a presentation covers: the page's marks are not drawn there
        let covers = marks.filter { $0.presented && $0.label?.hasPrefix("system") == true }.map(\.frame)
        let mask = UIBezierPath(rect: bounds)
        for c in covers { mask.append(UIBezierPath(rect: c)) }
        pageMask.path = covers.isEmpty ? nil : mask.cgPath
        page.mask = covers.isEmpty ? nil : pageMask
        var thin: [NNHighlight.Kind: UIBezierPath] = [:], thick: [NNHighlight.Kind: UIBezierPath] = [:]
        var topThin: [NNHighlight.Kind: UIBezierPath] = [:], topThick: [NNHighlight.Kind: UIBezierPath] = [:]
        for m in marks where m.presented {
            let r = m.frame.insetBy(dx: 0.5, dy: 0.5)
            let path = (m.label == nil ? topThin[m.kind] : topThick[m.kind]) ?? UIBezierPath()
            path.append(UIBezierPath(rect: r))
            if m.label == nil { topThin[m.kind] = path } else { topThick[m.kind] = path }
        }
        for m in marks where !m.presented {
            let r = m.frame.insetBy(dx: 0.5, dy: 0.5)
            // (a class: `dict[k, default: UIBezierPath()].append` would not store it)
            let path = (m.label == nil ? thin[m.kind] : thick[m.kind]) ?? UIBezierPath()
            path.append(UIBezierPath(rect: r))
            if m.label == nil { thin[m.kind] = path } else { thick[m.kind] = path }
        }
        for (k, l) in layers {
            l.thin.path = thin[k]?.cgPath
            l.thick.path = thick[k]?.cgPath
        }
        for (k, l) in topLayers {
            l.thin.path = topThin[k]?.cgPath
            l.thick.path = topThick[k]?.cgPath
        }
        CATransaction.commit()
        // labels: at most 60, none over another
        var placed: [CGRect] = []
        var used = 0
        for m in marks {
            guard let text = m.label, used < 60 else { continue }
            let label = used < labels.count ? labels[used] : {
                let l = UILabel()
                l.font = .systemFont(ofSize: 9, weight: .semibold)
                l.textColor = .white
                l.layer.cornerRadius = 3
                l.clipsToBounds = true
                addSubview(l)
                labels.append(l)
                return l
            }()
            if label.text != " \(text) " { // text layout only when it changed, not each frame
                label.text = " \(text) "
                label.sizeToFit()
            }
            label.backgroundColor = m.kind.color.withAlphaComponent(0.9)
            var f = CGRect(origin: CGPoint(x: m.frame.minX, y: m.frame.minY), size: label.bounds.size)
            if f.maxX > bounds.maxX { f.origin.x = max(0, bounds.maxX - f.width) }
            guard !placed.contains(where: { $0.intersects(f) }), m.presented || !covers.contains(where: { $0.intersects(f) }) else { continue }
            placed.append(f)
            label.frame = f
            label.isHidden = false
            used += 1
        }
        for l in labels.dropFirst(used) { l.isHidden = true }
    }
}

/// Touches go through to the app's window except on the legend and the card.
private final class NNHighlightWindow: UIWindow {
    var touchable: [UIView] = []
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        for v in touchable where !v.isHidden && v.frame.contains(point) { return v }
        return nil
    }
}

private final class NNPassthroughView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }
}

private extension CGRect {
    var automation: [CGFloat] { [minX, minY, width, height].map { ($0 * 10).rounded() / 10 } }
}
#endif

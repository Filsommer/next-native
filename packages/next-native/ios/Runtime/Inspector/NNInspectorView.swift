#if DEBUG
// The in-app inspector (SPEC §13): a three-finger long-press (two fingers on the simulator, which has no third), the
// CLI (`next-native inspect --pick`) or DevTools' element picker starts it; a tap then selects what a finger there would
// touch. The element gets Chrome's box-model highlight (margin orange, border yellow, padding green, content blue) and
// a panel: element, source with owner chain (each location opens in the editor through the companion), matched rules
// in cascade order with overridden declarations struck through and inactive ones dimmed with the reason, box model,
// native decisions. The page still scrolls while picking; taps go to the inspector instead of the app. The panel (a
// short hint while nothing is picked) is dragged by its header, and moves off an element picked under it. Its header:
// the element's tag, its parent, its JSX in the editor, a prompt about it for an AI agent on the computer's clipboard
// (the companion writes it: cli/dev/copy-element.ts), close. The highlight is under the dev button and its menu, the
// panel over them. Exclusive with the dev button's Highlight (Dev/NNHighlight): starting one stops the other.

import UIKit

@MainActor
final class NNInspectorView: UIView, UIGestureRecognizerDelegate, UITextViewDelegate {
    static let shared = NNInspectorView()

    private let highlight = NNBoxHighlight()
    private let panel = UIVisualEffectView(effect: UIBlurEffect(style: .systemThickMaterialDark))
    private let titleLabel = UILabel()
    private let textView = UITextView()
    private var copyButton: UIButton?
    private var tap: UITapGestureRecognizer?
    /// The panel's top (in this view) and height: a short hint, or 44 % of the screen for an element.
    private var panelY: NSLayoutConstraint?
    private var panelHeight: NSLayoutConstraint?
    private var dragStart: CGFloat = 0
    private(set) var picking = false { didSet { if picking != oldValue { onPicking?() } } }
    /// Inspect mode went on or off (the dev button shows it).
    var onPicking: (() -> Void)?
    private var selected: NNElement?
    /// One-shot: the next pick goes here (agents, DevTools' picker) as well as to the panel.
    private var onPick: ((NNElement?) -> Void)?
    private var generation = 0

    private init() {
        super.init(frame: .zero)
        panel.layer.cornerRadius = 18
        panel.layer.cornerCurve = .continuous
        panel.clipsToBounds = true
        panel.isHidden = true
        titleLabel.font = .monospacedSystemFont(ofSize: 13, weight: .semibold)
        titleLabel.textColor = .white
        titleLabel.lineBreakMode = .byTruncatingTail
        textView.isEditable = false
        textView.backgroundColor = .clear
        textView.delegate = self
        textView.textContainerInset = UIEdgeInsets(top: 4, left: 10, bottom: 16, right: 10)
        let buttons = [(NNDevIcon.parent, "Select the parent", #selector(selectParent)), (.source, "Open the JSX in the editor", #selector(openSelected)),
                       (.copy, "Copy for AI", #selector(copySelected)), (.close, "Close the inspector", #selector(close))].map { icon, label, action in
            let b = UIButton(type: .system)
            b.setImage(icon.image(20), for: .normal)
            b.accessibilityLabel = label
            b.tintColor = .white
            if icon == .copy { copyButton = b }
            b.addTarget(self, action: action, for: .touchUpInside)
            b.widthAnchor.constraint(equalToConstant: 36).isActive = true
            return b
        }
        let header = UIStackView(arrangedSubviews: [titleLabel] + buttons)
        header.spacing = 4
        header.accessibilityIdentifier = "nn-inspector-header"
        header.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragged(_:))))
        let grip = UIView() // says it can be dragged
        grip.backgroundColor = UIColor(white: 1, alpha: 0.35)
        grip.layer.cornerRadius = 2.5
        grip.translatesAutoresizingMaskIntoConstraints = false
        panel.contentView.addSubview(grip)
        let stack = UIStackView(arrangedSubviews: [header, textView])
        stack.axis = .vertical
        stack.translatesAutoresizingMaskIntoConstraints = false
        panel.contentView.addSubview(stack)
        addSubview(panel)
        panel.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            grip.topAnchor.constraint(equalTo: panel.contentView.topAnchor, constant: 5),
            grip.centerXAnchor.constraint(equalTo: panel.contentView.centerXAnchor),
            grip.widthAnchor.constraint(equalToConstant: 36),
            grip.heightAnchor.constraint(equalToConstant: 5),
            stack.topAnchor.constraint(equalTo: panel.contentView.topAnchor, constant: 10),
            stack.bottomAnchor.constraint(equalTo: panel.contentView.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: panel.contentView.leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: panel.contentView.trailingAnchor, constant: -8),
            header.heightAnchor.constraint(equalToConstant: 36),
            panel.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor, constant: 8),
            panel.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -8),
        ])
        panelY = panel.topAnchor.constraint(equalTo: topAnchor)
        panelHeight = panel.heightAnchor.constraint(equalToConstant: 130)
        NSLayoutConstraint.activate([panelY!, panelHeight!])
    }

    /// The panel's frame `height` tall at `y` (this view's points), moved inside the safe area.
    private func panelFrame(_ y: CGFloat, _ height: CGFloat) -> CGRect {
        let safe = bounds.inset(by: safeAreaInsets).insetBy(dx: 0, dy: 4), h = min(height, safe.height)
        return CGRect(x: 0, y: min(max(y, safe.minY), safe.maxY - h), width: bounds.width, height: h)
    }

    private func movePanel(to y: CGFloat, height: CGFloat) {
        let f = panelFrame(y, height)
        panelHeight?.constant = f.height
        panelY?.constant = f.minY
        layoutIfNeeded()
    }

    /// A drag on the panel's header moves it up or down (it spans the screen's width).
    @objc private func dragged(_ g: UIPanGestureRecognizer) {
        if g.state == .began { dragStart = panel.frame.minY }
        guard g.state == .changed || g.state == .ended else { return }
        movePanel(to: dragStart + g.translation(in: self).y, height: panel.frame.height)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Touches pass through to the app except on the panel.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !panel.isHidden, panel.frame.contains(point) else { return nil }
        return super.hitTest(point, with: event)
    }

    // MARK: - Modes

    func toggle() { picking ? close() : start() }

    /// Inspect mode: the next taps select elements. `onPick` gets the next one (nil: inspect mode was closed first).
    func start(onPick: ((NNElement?) -> Void)? = nil) {
        guard let window = Self.window else { onPick?(nil); return }
        NNHighlight.shared.set(false) // exclusive modes
        install(in: window)
        if let onPick {
            self.onPick?(nil)
            self.onPick = onPick
        }
        guard !picking else { return }
        picking = true
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = true
        tap.delaysTouchesEnded = true
        tap.delegate = self
        window.addGestureRecognizer(tap)
        self.tap = tap
        titleLabel.text = "Tap an element to inspect it"
        if selected == nil { showHint() }
    }

    @objc func close() {
        picking = false
        let pick = onPick
        onPick = nil
        pick?(nil)
        selected = nil
        tap.map { $0.view?.removeGestureRecognizer($0) }
        tap = nil
        panel.isHidden = true
        highlight.show(nil, label: nil)
        remove()
    }

    private func remove() {
        highlight.removeFromSuperview()
        removeFromSuperview()
    }

    /// DevTools hover: the box model of `el` (nil hides it) without the panel.
    func highlight(_ el: NNElement?, in screen: NNScreenController?) {
        guard let window = Self.window else { return }
        install(in: window)
        guard let el, let screen, let box = NNInspectorStyles.boxModel(el, in: screen.document) else {
            highlight.show(nil, label: nil)
            if !picking && selected == nil { remove() }
            return
        }
        highlight.show(box, label: label(el, box))
    }

    private func install(in appWindow: UIWindow) {
        let tools = NNDevClient.shared?.toolsWindow, window = tools ?? appWindow // (above the app's sheets)
        if superview !== window {
            frame = window.bounds
            autoresizingMask = [.flexibleWidth, .flexibleHeight]
            window.addSubview(self)
        }
        window.bringSubviewToFront(self)
        // the highlight under the dev button and its menu (the window's root view), the panel over them
        if highlight.superview !== window { tools == nil ? window.insertSubview(highlight, belowSubview: self) : window.insertSubview(highlight, at: 0) }
        highlight.frame = window.bounds
    }

    private static var window: UIWindow? {
        NNAppShell.router?.view.window
    }

    // MARK: - Picking

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        !(panel.isHidden == false && panel.frame.contains(touch.location(in: self)))
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        pick(at: g.location(in: nil))
    }

    /// A tap at `point` (window coordinates) in inspect mode: selects what a finger there would touch. Agents get here
    /// through `inspector {tap: [x, y]}`.
    func pick(at point: CGPoint) {
        guard picking, let screen = NNAppShell.router?.top?.screen, let el = NNInspector.element(at: point, in: screen) else { return }
        select(el, in: screen)
        if let pick = onPick {
            onPick = nil
            pick(el)
        }
        if NNInspector.observing { NNDevClient.shared?.sendToCompanion(["type": "inspect-node", "nodeId": NNInspector.nodeId(el)]) }
    }

    @objc func selectParent() {
        guard let screen = NNAppShell.router?.top?.screen, var parent = selected?.parent else { return }
        // server children of an island, a route segment's boundary: not DOM elements
        while parent.tag == "nn-slot" || parent.tag == "nn-segment", let p = parent.parent { parent = p }
        select(parent, in: screen)
    }

    /// Scrolls the panel's text by `dy` points (agents: `inspector {scroll: dy}`).
    func scrollPanel(by dy: CGFloat) {
        let maxY = max(0, textView.contentSize.height - textView.bounds.height)
        textView.setContentOffset(CGPoint(x: 0, y: min(max(0, textView.contentOffset.y + dy), maxY)), animated: false)
    }

    @objc func openSelected() {
        guard let source = lastSource else { return }
        Self.open(source)
    }

    /// Copy for AI: the companion asks for the element's record and its picture and puts the prompt on the computer's
    /// clipboard; its answer is `copied`.
    @objc func copySelected() {
        guard let selected else { return }
        say("Copying…", for: 10) // (no companion left: no answer)
        NNDevClient.shared?.sendToCompanion(["type": "copy-element", "nodeId": NNInspector.nodeId(selected)])
    }

    /// The companion copied it, or why not: said in the header for a moment.
    func copied(_ error: String?) {
        guard !panel.isHidden else { return }
        say(error.map { "Not copied: " + $0 } ?? "Copied", for: error == nil ? 1.8 : 4)
        if error == nil { copyButton?.setImage(NNDevIcon.copied.image(20), for: .normal) }
        UINotificationFeedbackGenerator().notificationOccurred(error == nil ? .success : .error)
        UIAccessibility.post(notification: .announcement, argument: titleLabel.text)
    }

    /// `text` in the header's title for a moment, then the element's again.
    private func say(_ text: String, for seconds: Double) {
        titleLabel.text = text
        copyShown += 1
        let current = copyShown
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            guard let self, current == copyShown else { return }
            copyButton?.setImage(NNDevIcon.copy.image(20), for: .normal)
            if let selected { titleLabel.text = NNInspectorSource.describe(selected) }
        }
    }
    private var copyShown = 0

    private var lastSource: NNSourceLocation?

    /// Shows `el` in the panel (records are built async: server frames are mapped by next dev).
    func select(_ el: NNElement, in screen: NNScreenController) {
        guard let window = Self.window else { return }
        install(in: window)
        selected = el
        generation += 1
        let current = generation
        let box = NNInspectorStyles.boxModel(el, in: screen.document)
        highlight.show(box, label: box.map { label(el, $0) })
        // where it was, unless that covers the element: then the half of the screen the element is not in
        let height = bounds.height * 0.44
        let border = box.map { convert($0.border, from: nil) } ?? .null
        let at = panelFrame(panel.frame.minY, height)
        if border.isNull || panel.isHidden || at.intersects(border) {
            movePanel(to: border.midY > bounds.midY ? 0 : bounds.maxY, height: height)
        } else {
            movePanel(to: at.minY, height: height)
        }
        panel.isHidden = false
        titleLabel.text = NNInspectorSource.describe(el)
        Task {
            let record = await NNInspector.inspect(el, in: screen)
            guard current == generation else { return }
            lastSource = NNSourceLocation(json: (record["source"] as? [String: Any])?["element"])
            textView.attributedText = NNInspectorText.render(record)
            textView.setContentOffset(.zero, animated: false)
        }
    }

    private func showHint() {
        if panel.isHidden { movePanel(to: bounds.maxY, height: 130) } // at the bottom, as short as its text
        panel.isHidden = false
        textView.attributedText = NSAttributedString(string: "Tap any element. Scroll as usual. The header's icons select its parent, open its JSX in your editor and copy a prompt about it for your AI agent.",
                                                     attributes: [.foregroundColor: UIColor.white.withAlphaComponent(0.7), .font: UIFont.systemFont(ofSize: 14)])
    }

    private func label(_ el: NNElement, _ box: NNInspectorStyles.BoxModel) -> String {
        "\(NNInspectorSource.describe(el).dropFirst().dropLast())  \(Int(box.border.width.rounded())) × \(Int(box.border.height.rounded()))"
    }

    // MARK: - Links

    func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
        guard case .link(let url) = textItem.content, url.scheme == "nn-inspector",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return defaultAction }
        let value = { (name: String) in items.first { $0.name == name }?.value }
        guard let file = value("file") else { return nil }
        let location = NNSourceLocation(file: file, line: Int(value("line") ?? "") ?? 1, column: Int(value("column") ?? "") ?? 1)
        return UIAction { _ in Self.open(location) }
    }

    /// The companion opens the file in the developer's editor.
    static func open(_ location: NNSourceLocation) {
        NNDevClient.shared?.sendToCompanion(["type": "open-editor", "file": location.file, "line": location.line, "column": location.column])
    }
}

/// The long-press that toggles inspect mode (installed by the dev client).
@MainActor
final class NNInspectorGesture: NSObject {
    static let shared = NNInspectorGesture()
    weak var recognizer: UIGestureRecognizer?

    @objc func pressed(_ g: UILongPressGestureRecognizer) {
        if g.state == .began { NNInspectorView.shared.toggle() }
    }
}

/// Chrome's box-model highlight: margin, border, padding and content as nested translucent rings, and a size label.
@MainActor
private final class NNBoxHighlight: UIView {
    private let layers = (0..<4).map { _ in CAShapeLayer() }
    private let sizeLabel = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        let colors = [(246, 178, 107, 0.66), (255, 229, 153, 0.66), (147, 196, 125, 0.55), (111, 168, 220, 0.66)]
        for (layer, c) in zip(layers, colors) {
            layer.fillColor = UIColor(red: CGFloat(c.0) / 255, green: CGFloat(c.1) / 255, blue: CGFloat(c.2) / 255, alpha: c.3).cgColor
            layer.fillRule = .evenOdd
            self.layer.addSublayer(layer)
        }
        sizeLabel.font = .monospacedSystemFont(ofSize: 11, weight: .medium)
        sizeLabel.textColor = .white
        sizeLabel.backgroundColor = UIColor(white: 0.1, alpha: 0.9)
        sizeLabel.layer.cornerRadius = 5
        sizeLabel.clipsToBounds = true
        sizeLabel.textAlignment = .center
        addSubview(sizeLabel)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func show(_ box: NNInspectorStyles.BoxModel?, label: String?) {
        guard let box else {
            isHidden = true
            return
        }
        isHidden = false
        let rings = [(box.margin, box.border), (box.border, box.padding), (box.padding, box.content), (box.content, CGRect.null)]
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (layer, ring) in zip(layers, rings) {
            let path = UIBezierPath(rect: convert(ring.0, from: nil))
            if !ring.1.isNull { path.append(UIBezierPath(rect: convert(ring.1, from: nil))) }
            layer.path = path.cgPath
        }
        CATransaction.commit()
        sizeLabel.text = label.map { "  \($0)  " }
        sizeLabel.isHidden = label == nil
        sizeLabel.sizeToFit()
        let border = convert(box.border, from: nil)
        let y = border.minY - sizeLabel.bounds.height - 4 > safeAreaInsets.top ? border.minY - sizeLabel.bounds.height - 4 : min(border.maxY + 4, bounds.maxY - sizeLabel.bounds.height)
        sizeLabel.frame.origin = CGPoint(x: min(max(4, border.minX), max(4, bounds.width - sizeLabel.bounds.width - 4)), y: y)
    }
}
#endif

#if DEBUG
// What the dev button and its menu are made of (dev builds only; Kotlin: dev/NNDevParts.kt): the mark (next-native's logo,
// a stroke that draws itself while next dev compiles), a surface (Liquid Glass, a material before iOS 26), a tool (icon +
// label, pressed and on states) and the list of the screen's issues.

import UIKit

/// The next-native mark: one stroke, an N run twice (viewBox 0 0 612 325). `isDrawing`: the stroke draws itself, again and
/// again, over a faint track (a pulse with Reduce Motion).
final class NNDevMark: UIView {
    private let track = CAShapeLayer(), stroke = CAShapeLayer()

    static let aspect: CGFloat = 325 / 612

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        for l in [track, stroke] {
            l.fillColor = nil
            l.lineCap = .round
            l.lineJoin = .round
            layer.addSublayer(l)
        }
        track.opacity = 0.22
        track.isHidden = true
        tintColor = .label
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let k = bounds.width / 612
        let path = UIBezierPath()
        path.move(to: CGPoint(x: 40, y: 285))
        for p in [(40, 40), (305, 285), (305, 40), (572, 285), (572, 40)] { path.addLine(to: CGPoint(x: p.0, y: p.1)) }
        path.apply(CGAffineTransform(scaleX: k, y: k))
        for l in [track, stroke] {
            l.frame = bounds
            l.path = path.cgPath
            l.lineWidth = 80 * k
        }
    }

    override func tintColorDidChange() { for l in [track, stroke] { l.strokeColor = tintColor.resolvedColor(with: traitCollection).cgColor } }
    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        tintColorDidChange()
    }

    var isDrawing = false {
        didSet {
            guard isDrawing != oldValue else { return }
            track.isHidden = !isDrawing
            stroke.removeAllAnimations()
            guard isDrawing else {
                let end = CABasicAnimation(keyPath: "strokeEnd") // (whole again, drawn once more)
                end.fromValue = 0; end.toValue = 1; end.duration = UIAccessibility.isReduceMotionEnabled ? 0 : 0.3
                end.timingFunction = CAMediaTimingFunction(name: .easeOut)
                stroke.add(end, forKey: "whole")
                return
            }
            if UIAccessibility.isReduceMotionEnabled {
                let pulse = CABasicAnimation(keyPath: "opacity")
                pulse.fromValue = 1; pulse.toValue = 0.3; pulse.duration = 0.8; pulse.autoreverses = true; pulse.repeatCount = .infinity
                pulse.isRemovedOnCompletion = false
                stroke.add(pulse, forKey: "draw")
                return
            }
            func keys(_ path: String, _ values: [CGFloat]) -> CAKeyframeAnimation {
                let a = CAKeyframeAnimation(keyPath: path)
                a.values = values
                a.keyTimes = [0, 0.5, 0.6, 1]
                a.timingFunctions = [.init(name: .easeInEaseOut), .init(name: .linear), .init(name: .easeInEaseOut)]
                return a
            }
            let loop = CAAnimationGroup()
            loop.animations = [keys("strokeEnd", [0, 1, 1, 1]), keys("strokeStart", [0, 0, 0, 1])]
            loop.duration = 1.5
            loop.repeatCount = .infinity
            loop.isRemovedOnCompletion = false // (the app in the background)
            stroke.add(loop, forKey: "draw")
        }
    }
}

/// A floating surface: its frame, corner radius and tone animate (UIView animations); `content` is clipped to its shape.
final class NNDevSurface: UIView {
    enum Tone { case normal, error }
    private let effect = UIVisualEffectView()
    let content = UIView()
    /// How far around it its touches reach.
    var slop = UIEdgeInsets.zero

    init() {
        super.init(frame: .zero)
        addSubview(effect)
        effect.contentView.addSubview(content)
        content.clipsToBounds = true
        for v in [effect, content] { v.layer.cornerCurve = .continuous }
        layer.cornerCurve = .continuous
        if #available(iOS 26, *) {} else {
            effect.clipsToBounds = true
            layer.shadowColor = UIColor.black.cgColor
            layer.shadowOpacity = 0.22
            layer.shadowRadius = 12
            layer.shadowOffset = CGSize(width: 0, height: 4)
            effect.layer.borderWidth = 1 / UIScreen.main.scale
        }
        paint()
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    var tone = Tone.normal { didSet { if tone != oldValue { paint() } } }

    /// What is drawn on it: white on an error's red, else the label colour (the glass adapts it to what is behind).
    var ink: UIColor { tone == .error ? .white : .label }

    var radius: CGFloat = 22 {
        didSet {
            if #available(iOS 26, *) { effect.cornerConfiguration = .corners(radius: .fixed(radius)) }
            else { effect.layer.cornerRadius = radius }
            layer.cornerRadius = radius
            content.layer.cornerRadius = radius
        }
    }

    private func paint() {
        let red = UIColor.systemRed
        if #available(iOS 26, *) {
            let glass = UIGlassEffect(style: .regular)
            glass.isInteractive = true
            glass.tintColor = tone == .error ? red.withAlphaComponent(0.85) : nil
            effect.effect = glass
        } else {
            effect.effect = UIBlurEffect(style: .systemThickMaterial)
            effect.contentView.backgroundColor = tone == .error ? red.withAlphaComponent(0.9) : nil
            effect.layer.borderColor = UIColor(white: 0.5, alpha: 0.35).cgColor
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        effect.frame = bounds
        content.frame = effect.contentView.bounds
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { bounds.inset(by: slop).contains(point) }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard let hit = super.hitTest(point, with: event) else { return nil }
        return hit === effect || hit === effect.contentView || hit === content ? self : hit
    }

    /// Placed at `frame`, its content at once too (a UIView animation around it animates both).
    func place(_ frame: CGRect, radius r: CGFloat) {
        bounds.size = frame.size
        center = CGPoint(x: frame.midX, y: frame.midY)
        radius = r
        layoutIfNeeded()
    }
}

/// The dev tools' icons: Hugeicons' free set, stroke rounded (github.com/hugeicons, @hugeicons/core-free-icons 4.4.0),
/// as path data in its 24 x 24 box. The Kotlin twin (dev/NNDevParts.kt) has the same text. Its licence:
///
/// MIT License. Copyright (c) 2025 Hugeicons
///
/// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
/// documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
/// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
/// persons to whom the Software is furnished to do so, subject to the following conditions:
///
/// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
/// Software.
///
/// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
/// WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
/// COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
/// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
enum NNDevIcon: String, CaseIterable {
    case highlight, inspect, reload, fps, home, close, parent, source, copy, copied, error, hint, web, chevron

    var d: String {
        switch self {
        case .highlight: // SquareDashed
            return """
                M6.29219 2.75143C5.25295 2.94471 4.4881 3.28657 3.88343 3.89124C3.27876 4.49591 2.93689 5.26076 2.74361 6.3
                M17.6922 2.75143C18.7314 2.94471 19.4963 3.28657 20.1009 3.89124C20.7056 4.49591 21.0475 5.26076 21.2408 6.3
                M13.8922 2.50495C13.3078 2.5 12.6761 2.5 11.9922 2.5C11.3083 2.5 10.6766 2.5 10.0922 2.50495M21.4872 10.1
                C21.4922 10.6844 21.4922 11.3161 21.4922 12C21.4922 12.6839 21.4922 13.3156 21.4872 13.9001M2.49714 10.1
                C2.49219 10.6844 2.49219 11.3161 2.49219 12C2.49219 12.6839 2.49219 13.3156 2.49714 13.9001M2.74361 17.7
                C2.93689 18.7392 3.27876 19.5041 3.88343 20.1088C4.4881 20.7134 5.25295 21.0553 6.29219 21.2486M21.2408 17.7
                C21.0475 18.7392 20.7056 19.5041 20.1009 20.1088C19.4963 20.7134 18.7314 21.0553 17.6922 21.2486M13.8922 21.495
                C13.3078 21.5 12.6761 21.5 11.9922 21.5C11.3083 21.5 10.6767 21.5 10.0923 21.495
                """
        case .inspect: // CursorInWindow
            return """
                M15.7793 12.9054L19.1313 14.2171C21.0646 14.9736 22.0313 15.3518 21.9992 15.9518
                C21.9672 16.5519 20.9583 16.827 18.9407 17.3773C18.34 17.5411 18.0396 17.6231 17.8313 17.8313
                C17.623 18.0396 17.5411 18.3399 17.3772 18.9407C16.827 20.9583 16.5518 21.9672 15.9518 21.9992
                C15.3518 22.0313 14.9736 21.0646 14.217 19.1313L12.9054 15.7793C12.1134 13.7552 11.7173 12.7431 12.2302 12.2302
                C12.7431 11.7173 13.7552 12.1134 15.7793 12.9054ZM21 11V8C21 5.17157 21 3.75736 20.1213 2.87868
                C19.2426 2 17.8284 2 15 2H8C5.17157 2 3.75736 2 2.87868 2.87868C2 3.75736 2 5.17157 2 8V13
                C2 15.8284 2 17.2426 2.87868 18.1213C3.75736 19 5.17157 19 8 19H10M2 6H21
                """
        case .fps:
            return "M2 13H6L9 4L14 20L17 11H22"
        case .reload: // Refresh01
            return """
                M20.4879 15C19.2524 18.4956 15.9187 21 12 21C7.02943 21 3 16.9706 3 12C3 7.02943 7.02943 3 12 3
                C15.7292 3 18.9286 5.26806 20.2941 8.5M15 9H18C19.4142 9 20.1213 9 20.5607 8.56066C21 8.12132 21 7.41421 21 6V3
                """
        case .home: // Home01 (Next Native Go's "Go home")
            return """
                M15 17C14.2005 17.6224 13.1502 18 12 18C10.8498 18 9.79952 17.6224 9 17M2.35139 13.2135
                C1.99837 10.9162 1.82186 9.76763 2.25617 8.74938C2.69047 7.73112 3.65403 7.03443 5.58114 5.64106L7.02099 4.6
                C9.41829 2.86667 10.617 2 12.0002 2C13.3834 2 14.582 2.86667 16.9793 4.6L18.4192 5.64106
                C20.3463 7.03443 21.3098 7.73112 21.7441 8.74938C22.1784 9.76763 22.0019 10.9162 21.6489 13.2135L21.3478 15.1724
                C20.8474 18.4289 20.5972 20.0572 19.4292 21.0286C18.2613 22 16.5538 22 13.139 22H10.8614
                C7.44652 22 5.73909 22 4.57118 21.0286C3.40327 20.0572 3.15305 18.4289 2.65261 15.1724L2.35139 13.2135Z
                """
        case .close: // Cancel01
            return """
                M18.9991 19L5 5.00098M19 5L5.00092 18.999
                """
        case .parent: // ArrowUp02
            return """
                M12 5.5V19M18 11C18 11 13.5811 5.00001 12 5C10.4188 4.99999 6 11 6 11
                """
        case .source: // SourceCode
            return """
                M17 8L18.8398 9.85008C19.6133 10.6279 20 11.0168 20 11.5C20 11.9832 19.6133 12.3721 18.8398 13.1499L17 15M7 8
                L5.16019 9.85008C4.38673 10.6279 4 11.0168 4 11.5C4 11.9832 4.38673 12.3721 5.16019 13.1499L7 15M14.5 4L9.5 20
                """
        case .copy: // Copy01
            return """
                M7.5 14.5C7.5 11.2002 7.5 9.55025 8.52513 8.52513C9.55025 7.5 11.2002 7.5 14.5 7.5
                C17.7998 7.5 19.4497 7.5 20.4749 8.52513C21.5 9.55025 21.5 11.2002 21.5 14.5
                C21.5 17.7998 21.5 19.4497 20.4749 20.4749C19.4497 21.5 17.7998 21.5 14.5 21.5
                C11.2002 21.5 9.55025 21.5 8.52513 20.4749C7.5 19.4497 7.5 17.7998 7.5 14.5ZM7.5 16.5
                C6.10355 16.5 5.40533 16.5 4.84402 16.3036C3.83866 15.9518 3.0482 15.1613 2.69641 14.156
                C2.5 13.5947 2.5 12.8964 2.5 11.5V9.5C2.5 6.20017 2.5 4.55025 3.52513 3.52513C4.55025 2.5 6.20017 2.5 9.5 2.5
                H11.5C12.8964 2.5 13.5947 2.5 14.156 2.69641C15.1613 3.0482 15.9518 3.83866 16.3036 4.84402
                C16.5 5.40533 16.5 6.10355 16.5 7.5
                """
        case .copied: // Tick02
            return """
                M5 14L8.5 17.5L19 6.5
                """
        case .error: // AlertCircle
            return """
                M22 12C22 17.5228 17.5228 22 12 22C6.4772 22 2 17.5228 2 12C2 6.4772 6.4772 2 12 2C17.5228 2 22 6.4772 22 12Z
                M12 8V12M12.125 15.75H12M12.25 15.75C12.25 15.8881 12.1381 16 12 16C11.8619 16 11.75 15.8881 11.75 15.75
                C11.75 15.6119 11.8619 15.5 12 15.5C12.1381 15.5 12.25 15.6119 12.25 15.75Z
                """
        case .hint: // Bulb
            return """
                M17.2916 16C18.9525 14.5341 20 12.3894 20 10C20 5.58173 16.4182 2 12 2C7.58173 2 4 5.58173 4 10
                C4 12.3894 5.04751 14.5341 6.70836 16M12 11V16M8.5 19H15.5M10 22H14
                """
        case .web: // Globe02
            return """
                M22 12C22 17.5228 17.5228 22 12 22C6.4772 22 2 17.5228 2 12C2 6.4772 6.4772 2 12 2C17.5228 2 22 6.4772 22 12Z
                M8 12C8 18 12 22 12 22C12 22 16 18 16 12C16 6 12 2 12 2C12 2 8 6 8 12ZM21 15H3M21 9H3
                """
        case .chevron: // ArrowRight01
            return """
                M9.00005 6C9.00005 6 15 10.4189 15 12C15 13.5812 9 18 9 18
                """
        }
    }

    /// The one weight of every icon (points), whatever its size.
    static let stroke: CGFloat = 1.5

    /// A template image (the view's tint colours it), `size` points square.
    func image(_ size: CGFloat) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { c in
            let k = size / 24
            c.cgContext.scaleBy(x: k, y: k)
            c.cgContext.setLineWidth(Self.stroke / k)
            c.cgContext.setLineCap(.round)
            c.cgContext.setLineJoin(.round)
            c.cgContext.addPath(NNSVGPath.parse(d))
            c.cgContext.strokePath()
        }.withRenderingMode(.alwaysTemplate)
    }
}

/// One of the dev tools, as the menu shows it.
struct NNDevTool {
    enum ID: String { case highlight, inspect, reload, fps, home }
    let id: ID
    let title: String
    var on = false
}

/// A tool's tile: its icon over its label. Pressed it sinks, on it is filled.
final class NNDevToolView: UIControl {
    private let fill = UIView(), icon = UIImageView(), title = UILabel()
    private(set) var tool: NNDevTool
    var onTap: (() -> Void)?

    init(_ tool: NNDevTool) {
        self.tool = tool
        super.init(frame: .zero)
        fill.isUserInteractionEnabled = false
        fill.layer.cornerCurve = .continuous
        fill.layer.cornerRadius = 18
        icon.image = NNDevIcon(rawValue: tool.id.rawValue)?.image(22)
        icon.contentMode = .center
        title.font = .systemFont(ofSize: 11, weight: .medium)
        title.adjustsFontSizeToFitWidth = true
        title.minimumScaleFactor = 0.8
        title.textAlignment = .center
        for v in [fill, icon, title] { addSubview(v) }
        isAccessibilityElement = true
        accessibilityTraits = .button
        addAction(UIAction { [weak self] _ in self?.tapped() }, for: .touchUpInside)
        update(tool)
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    func update(_ tool: NNDevTool) {
        self.tool = tool
        title.text = tool.title
        accessibilityLabel = tool.title
        accessibilityValue = tool.on ? "On" : nil
        if tool.on { accessibilityTraits.insert(.selected) } else { accessibilityTraits.remove(.selected) }
        paint()
    }

    private func paint() {
        icon.tintColor = tool.on ? .white : .label
        title.textColor = tool.on ? .white : .label
        fill.backgroundColor = tool.on ? .systemBlue : UIColor.label.withAlphaComponent(isHighlighted ? 0.16 : 0.07)
    }

    override var isHighlighted: Bool {
        didSet {
            guard isHighlighted != oldValue else { return }
            UIView.animate(springDuration: isHighlighted ? 0.18 : 0.4, bounce: isHighlighted ? 0 : 0.4, options: [.allowUserInteraction, .beginFromCurrentState]) {
                self.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.92, y: 0.92) : .identity
                self.paint()
            }
        }
    }

    private func tapped() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        if !UIAccessibility.isReduceMotionEnabled {
            let a = CAKeyframeAnimation(keyPath: tool.id == .reload ? "transform.rotation" : "transform.scale")
            a.values = tool.id == .reload ? [0, 2 * CGFloat.pi] : [1, 1.2, 0.95, 1]
            a.duration = tool.id == .reload ? 0.5 : 0.35
            a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            icon.layer.add(a, forKey: "tap")
        }
        onTap?()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let b = bounds
        fill.frame = b
        icon.frame = CGRect(x: 0, y: b.midY - 23, width: b.width, height: 24)
        title.frame = CGRect(x: 2, y: b.midY + 5, width: b.width - 4, height: 15)
    }
}

/// The menu's ✕.
final class NNDevClose: UIControl {
    private let icon = UIImageView(image: NNDevIcon.close.image(16))
    init() {
        super.init(frame: CGRect(x: 0, y: 0, width: 30, height: 30))
        layer.cornerRadius = 15
        icon.tintColor = .secondaryLabel
        icon.center = CGPoint(x: 15, y: 15)
        addSubview(icon)
        isHighlighted = false
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = "Close the dev tools"
    }
    required init?(coder: NSCoder) { fatalError("not used") }
    override var isHighlighted: Bool { didSet { backgroundColor = UIColor.label.withAlphaComponent(isHighlighted ? 0.18 : 0.08) } }
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { bounds.insetBy(dx: -8, dy: -8).contains(point) }
}

/// How many issues the screen has.
final class NNDevBadge: UIView {
    private let label = UILabel()
    override init(frame: CGRect) {
        super.init(frame: CGRect(x: 0, y: 0, width: 17, height: 17))
        isUserInteractionEnabled = false
        label.font = .monospacedDigitSystemFont(ofSize: 10.5, weight: .bold)
        label.textColor = .white
        label.textAlignment = .center
        addSubview(label)
        layer.cornerRadius = 8.5
        isHidden = true
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    /// `inverse`: on a red surface.
    func set(_ count: Int, alert: Bool, inverse: Bool = false) {
        isHidden = count == 0
        label.text = count > 99 ? "99+" : "\(count)"
        backgroundColor = inverse ? .white : alert ? .systemRed : .systemBlue
        label.textColor = inverse ? .systemRed : .white
        bounds.size = CGSize(width: max(17, ceil(label.intrinsicContentSize.width) + 8), height: 17)
        label.frame = bounds
    }
}

/// The screen's issues: errors (a tap: Next's overlay for it again), hints, web islands with why; scrolls past its room.
final class NNDevIssues: UIScrollView {
    private let stack = UIStackView()
    var onError: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        scrollsToTop = false
        stack.axis = .vertical
        stack.spacing = 6
        addSubview(stack)
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    /// The height its rows take at `width`.
    func height(_ width: CGFloat) -> CGFloat {
        ceil(stack.systemLayoutSizeFitting(CGSize(width: width, height: 0), withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = height(bounds.width)
        stack.frame = CGRect(x: 0, y: 0, width: bounds.width, height: h)
        contentSize = CGSize(width: bounds.width, height: h)
    }

    @MainActor func show(_ o: NNDevOverlay) {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        if o.count == 0 {
            let none = UILabel()
            none.text = "No issues on this screen"
            none.font = .systemFont(ofSize: 13)
            none.textColor = .secondaryLabel
            none.textAlignment = .center
            none.heightAnchor.constraint(equalToConstant: 34).isActive = true
            stack.addArrangedSubview(none)
        }
        for e in o.errors {
            let row = Row(.error, .systemRed, e.title, e.message, chevron: true)
            row.addAction(UIAction { [weak self] _ in self?.onError?() }, for: .touchUpInside)
            stack.addArrangedSubview(row)
        }
        for h in o.hints { stack.addArrangedSubview(Row(.hint, .systemOrange, h.title, h.message)) }
        for i in o.islands.prefix(8) { stack.addArrangedSubview(Row(.web, .systemBlue, i.name, i.why)) }
        guard !o.islands.isEmpty else { return }
        let foot = UILabel()
        foot.numberOfLines = 0
        foot.font = .systemFont(ofSize: 11)
        foot.textColor = .secondaryLabel
        foot.text = (o.islands.count > 8 ? "+\(o.islands.count - 8) more (dev log). " : "")
            + "Web islands are WebViews. Add \"use web\" to say so, or a .native.tsx variant to keep one native."
        stack.addArrangedSubview(foot)
        stack.setCustomSpacing(8, after: stack.arrangedSubviews[stack.arrangedSubviews.count - 2])
    }

    private final class Row: UIControl {
        init(_ symbol: NNDevIcon, _ tint: UIColor, _ title: String, _ message: String, chevron: Bool = false) {
            super.init(frame: .zero)
            backgroundColor = UIColor.label.withAlphaComponent(0.06)
            layer.cornerRadius = 16
            layer.cornerCurve = .continuous
            let icon = UIImageView(image: symbol.image(18))
            icon.tintColor = tint
            icon.contentMode = .center
            let t = UILabel(), m = UILabel()
            t.text = title
            t.font = .systemFont(ofSize: 13.5, weight: .semibold)
            t.numberOfLines = 2
            m.text = message
            m.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
            m.textColor = .secondaryLabel
            m.numberOfLines = 12
            let text = UIStackView(arrangedSubviews: [t, m])
            text.axis = .vertical
            text.spacing = 2
            text.isUserInteractionEnabled = false
            let more = UIImageView(image: chevron ? NNDevIcon.chevron.image(16) : nil)
            more.tintColor = .tertiaryLabel
            for v in [icon, text, more] as [UIView] {
                v.translatesAutoresizingMaskIntoConstraints = false
                addSubview(v)
            }
            NSLayoutConstraint.activate([
                icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10), icon.widthAnchor.constraint(equalToConstant: 20),
                icon.topAnchor.constraint(equalTo: topAnchor, constant: 10), icon.heightAnchor.constraint(equalToConstant: 18),
                text.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 8), text.trailingAnchor.constraint(equalTo: trailingAnchor, constant: chevron ? -28 : -12),
                text.topAnchor.constraint(equalTo: topAnchor, constant: 10), text.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
                more.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12), more.centerYAnchor.constraint(equalTo: centerYAnchor),
            ])
            isAccessibilityElement = true
            accessibilityTraits = chevron ? .button : .staticText
            accessibilityLabel = title + ". " + message
        }
        required init?(coder: NSCoder) { fatalError("not used") }
        override var isHighlighted: Bool { didSet { backgroundColor = UIColor.label.withAlphaComponent(isHighlighted ? 0.12 : 0.06) } }
    }
}
#endif

// Controls drawn as Chrome draws them (Chrome on Android draws the same): <progress>, <meter> and <input type=range>.
// Native look (appearance auto): an 8 px pill track (#efefef, a 1 px rgba(118,118,118,.5) border over it, or a dark
// #3b3b3b one when the accent color is too light against it), the value in `accent-color` (#0075ff by default), a
// meter green / yellow / red by low, high and optimum, a range's 16 px thumb. As in Chrome, author borders or
// backgrounds on a progress or meter (Tailwind's preflight sets `border: 0 solid` on everything) or `appearance: none`
// switch to the fallback look: the bar fills the box (gray, the value green; a meter's old WebKit gradients), and the
// parts' styles apply (`::-webkit-progress-bar`, `::-webkit-progress-value`, `::-webkit-slider-runnable-track`,
// `::-webkit-slider-thumb` and their -moz- names: the `control-track` / `control-thumb` atoms). A range takes a drag
// along its track or a tap (the value at the finger, snapped to `step`), with `input` while it moves and `change` when
// the finger lifts; a range React controls goes back to its `value` prop when the handlers did not take the change.

import UIKit

/// Shared drawing of the three controls.
class NNDrawnControl: NNFormControl {
    static let chromeBlue = UIColor(red: 0, green: 0x75 / 255.0, blue: 1, alpha: 1)

    override init(element: NNElement, document: NNDocument) {
        super.init(element: element, document: document)
        contentMode = .redraw
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func styleChanged(_ s: NNComputedStyle) { setNeedsDisplay() }
    override func propsChanged(_ props: NNObject, old: NNObject) { setNeedsDisplay() }
    override func layoutSubviews() { super.layoutSubviews(); setNeedsDisplay() }

    func number(_ name: String) -> Double? { Self.number(prop(name)) }

    /// A part's style (`control-track` / `control-thumb` entries), inheriting from the element.
    func part(_ pseudo: NNElementState) -> NNComputedStyle? {
        guard let el = element, let document, let style, let rules = el.rules, rules.entries.contains(where: { $0.condition.pseudo == pseudo }) else { return nil }
        return NNStyleResolver.compute(rules, table: document.styles, env: document.env, state: el.styleState, node: el, parent: style, pseudo: pseudo)
    }

    /// The accent color and whether the track is the dark one (Chrome: an accent of too little contrast with #efefef).
    var accent: (color: UIColor, darkTrack: Bool) {
        guard let c = color(style, .accentColor) else { return (Self.chromeBlue, false) }
        return (c, Self.contrast(c, UIColor(white: 0xef / 255.0, alpha: 1)) < 3)
    }

    static func contrast(_ a: UIColor, _ b: UIColor) -> CGFloat {
        func lum(_ c: UIColor) -> CGFloat {
            var r: CGFloat = 0, g: CGFloat = 0, bl: CGFloat = 0, al: CGFloat = 0
            c.getRed(&r, green: &g, blue: &bl, alpha: &al)
            let f = { (v: CGFloat) in v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl)
        }
        let (x, y) = (lum(a), lum(b))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    /// Chrome's native bar: a pill `track` with `fraction` of it filled from the start in `fill`.
    func drawNativeBar(_ ctx: CGContext, track: CGRect, fraction: CGFloat, fill: UIColor, disabled: Bool = false, solidBorder: UIColor? = nil) {
        let (_, dark) = accent
        let r = track.height / 2
        let pill = UIBezierPath(roundedRect: track, cornerRadius: r)
        ctx.saveGState()
        pill.addClip()
        (dark ? UIColor(white: 0x3b / 255.0, alpha: 1) : disabled ? UIColor(white: 0xfa / 255.0, alpha: 1) : UIColor(white: 0xef / 255.0, alpha: 1)).setFill()
        ctx.fill(track)
        fill.setFill()
        ctx.fill(CGRect(x: track.minX, y: track.minY, width: track.width * max(0, min(1, fraction)), height: track.height))
        ctx.restoreGState()
        let border = UIBezierPath(roundedRect: track.insetBy(dx: 0.5, dy: 0.5), cornerRadius: r - 0.5)
        border.lineWidth = 1
        (solidBorder ?? (dark ? UIColor(white: 0x85 / 255.0, alpha: 1) : disabled ? UIColor(white: 0xd2 / 255.0, alpha: 1)
            : UIColor(red: 118 / 255.0, green: 118 / 255.0, blue: 118 / 255.0, alpha: 0.5))).setStroke()
        border.stroke()
    }

    /// A part's corner radius (its top-left one, for all four): px or a percentage of its width (x) and height (y), `{x, y}`
    /// elliptical; radii that overlap scale down together (Backgrounds 3 §5.5). Kotlin: NNControlView.drawPart.
    static func partRadius(_ s: NNComputedStyle?, _ size: CGSize) -> CGSize {
        guard let s else { return .zero }
        let v = s[.borderTopLeftRadius]
        var vx = v, vy = v
        if case .object(let o) = v { vx = o["x"] ?? .number(0); vy = o["y"] ?? .number(0) }
        func px(_ v: NNStyleValue, _ basis: CGFloat) -> CGFloat {
            switch v { case .number(let n): return CGFloat(n); case .percent(let p): return CGFloat(p) / 100 * basis; default: return 0 }
        }
        let rx = px(vx, size.width), ry = px(vy, size.height)
        guard rx > 0, ry > 0 else { return .zero }
        let f = min(1, size.width / (2 * rx), size.height / (2 * ry))
        return CGSize(width: rx * f, height: ry * f)
    }

    /// A rounded rectangle with one radius pair at every corner.
    static func partPath(_ rect: CGRect, _ r: CGSize) -> UIBezierPath {
        UIBezierPath(cgPath: NNCorners.path([r, r, r, r], in: rect))
    }

    /// A part drawn from its style: background color, corner radius (px or %) and border.
    func drawPart(_ ctx: CGContext, _ rect: CGRect, _ s: NNComputedStyle?, fallback: UIColor?) {
        let bg = color(s, .backgroundColor) ?? fallback
        let radius = Self.partRadius(s, rect.size)
        let path = Self.partPath(rect, radius)
        if let bg { bg.setFill(); path.fill() }
        if let s, let w = s[.borderTopWidth].number, w > 0, s[.borderTopStyle].keyword ?? "none" != "none", let c = color(s, .borderTopColor) {
            let b = Self.partPath(rect.insetBy(dx: CGFloat(w) / 2, dy: CGFloat(w) / 2),
                                  CGSize(width: max(0, radius.width - CGFloat(w) / 2), height: max(0, radius.height - CGFloat(w) / 2)))
            b.lineWidth = CGFloat(w)
            c.setStroke()
            b.stroke()
        }
    }

    /// Chrome uses the fallback look once the author styles the box (a border style or a background) or turns
    /// appearance off.
    var styled: Bool {
        guard let s = style else { return false }
        if s[.appearance].keyword == "none" { return true }
        if (s[.borderTopStyle].keyword ?? "none") != "none" || (color(s, .backgroundColor).map { $0.cgColor.alpha > 0 } ?? false) { return true }
        return s[.backgroundImage].list.map { !$0.isEmpty } ?? false
    }
}

/// `<progress>` and `<meter>`.
final class NNMeterControl: NNDrawnControl {
    private var isMeter: Bool { element?.tag == "meter" }
    private var link: CADisplayLink?
    private var phase: CGFloat = 0

    override var submits: Bool { false }

    /// Chrome's 10em × 1em and 5em × 1em (the UA sheet sets them; this is the measure without it).
    override func sizeThatFits(_ size: CGSize) -> CGSize { CGSize(width: isMeter ? 80 : 160, height: 16) }

    /// A progress without a value attribute is indeterminate (animated).
    private var isIndeterminate: Bool { !isMeter && prop("value") == nil }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        updateAnimation()
    }

    override func propsChanged(_ props: NNObject, old: NNObject) {
        super.propsChanged(props, old: old)
        updateAnimation()
    }

    private func updateAnimation() {
        let run = isIndeterminate && window != nil && !UIAccessibility.isReduceMotionEnabled
        if run, link == nil {
            let l = CADisplayLink(target: NNWeakTarget(self), selector: #selector(NNWeakTarget.tick))
            l.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60)
            l.add(to: .main, forMode: .common)
            link = l
        } else if !run {
            link?.invalidate()
            link = nil
        }
    }

    fileprivate func tick() {
        phase = CGFloat(CACurrentMediaTime().truncatingRemainder(dividingBy: 2) / 2) // a 2 s sweep
        setNeedsDisplay()
    }

    /// The meter's region (HTML §4.10.14): 0 optimum, 1 suboptimum, 2 even less good.
    private var region: Int {
        let lo = number("min") ?? 0, hi = max(number("max") ?? 1, lo)
        let v = min(max(number("value") ?? 0, lo), hi)
        let low = min(max(number("low") ?? lo, lo), hi), high = min(max(number("high") ?? hi, low), hi)
        let optimum = min(max(number("optimum") ?? (lo + hi) / 2, lo), hi)
        if optimum < low { return v <= low ? 0 : v <= high ? 1 : 2 }
        if optimum > high { return v >= high ? 0 : v >= low ? 1 : 2 }
        return v >= low && v <= high ? 0 : 1
    }

    private var fraction: CGFloat {
        if isMeter {
            let lo = number("min") ?? 0, hi = max(number("max") ?? 1, lo)
            return hi > lo ? CGFloat((min(max(number("value") ?? 0, lo), hi) - lo) / (hi - lo)) : 0
        }
        let mx = number("max").flatMap { $0 > 0 ? $0 : nil } ?? 1
        return CGFloat(min(max(number("value") ?? 0, 0), mx) / mx)
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let content = bounds.inset(by: insets)
        guard content.width > 0, content.height > 0 else { return }
        if styled { return drawFallback(ctx, content) }
        let track = CGRect(x: content.minX, y: content.midY - min(8, content.height) / 2, width: content.width, height: min(8, content.height))
        if isMeter {
            let colors = [UIColor(red: 0x10 / 255.0, green: 0x7c / 255.0, blue: 0x10 / 255.0, alpha: 1),
                          UIColor(red: 1, green: 0xb9 / 255.0, blue: 0, alpha: 1), UIColor(red: 0xd8 / 255.0, green: 0x3b / 255.0, blue: 1 / 255.0, alpha: 1)]
            drawNativeBar(ctx, track: track, fraction: fraction, fill: colors[region], solidBorder: UIColor(white: 0xcb / 255.0, alpha: 1))
        } else if isIndeterminate {
            drawNativeBar(ctx, track: track, fraction: 0, fill: accent.color)
            ctx.saveGState()
            UIBezierPath(roundedRect: track, cornerRadius: track.height / 2).addClip()
            let chunk = track.width * 0.2
            accent.color.setFill()
            ctx.fill(CGRect(x: track.minX - chunk + (track.width + chunk) * phase, y: track.minY, width: chunk, height: track.height))
            ctx.restoreGState()
        } else {
            drawNativeBar(ctx, track: track, fraction: fraction, fill: accent.color)
        }
    }

    /// The fallback: the bar fills the box (a meter's is half its height, centred), the parts' styles over Chrome's.
    private func drawFallback(_ ctx: CGContext, _ content: CGRect) {
        let trackStyle = part(.controlTrack), valueStyle = part(.controlThumb)
        var bar = content
        if isMeter { bar = CGRect(x: content.minX, y: content.midY - content.height / 4, width: content.width, height: content.height / 2) }
        let gradients: [[UInt32]] = [[0xaadd77, 0xcceeaa, 0x77aa33, 0x77aa33, 0xaadd77], [0xffee77, 0xffffcc, 0xddbb33, 0xddbb33, 0xffee77],
                                     [0xff7777, 0xffcccc, 0xdd4444, 0xdd4444, 0xff7777], [0xdddddd, 0xeeeeee, 0xcccccc, 0xcccccc, 0xdddddd]]
        func gradient(_ rect: CGRect, _ hex: [UInt32]) {
            let colors = hex.map { UIColor(red: CGFloat($0 >> 16 & 255) / 255, green: CGFloat($0 >> 8 & 255) / 255, blue: CGFloat($0 & 255) / 255, alpha: 1).cgColor }
            guard let g = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 0.2, 0.45, 0.55, 1]) else { return }
            ctx.saveGState(); ctx.clip(to: rect)
            ctx.drawLinearGradient(g, start: CGPoint(x: rect.minX, y: rect.minY), end: CGPoint(x: rect.minX, y: rect.maxY), options: [])
            ctx.restoreGState()
        }
        let value = CGRect(x: bar.minX, y: bar.minY, width: bar.width * fraction, height: bar.height)
        if isMeter, color(trackStyle, .backgroundColor) == nil { gradient(bar, gradients[3]) } else { drawPart(ctx, bar, trackStyle, fallback: .gray) }
        guard !isIndeterminate else { return }
        if isMeter, color(valueStyle, .backgroundColor) == nil { gradient(value, gradients[region]) }
        else { drawPart(ctx, value, valueStyle, fallback: UIColor(red: 0, green: 0x80 / 255.0, blue: 0, alpha: 1)) }
    }
}

/// `<input type=range>`.
final class NNRangeControl: NNDrawnControl {
    // .adjustable alone leaves a custom view classified as Other in the system tree.
    // Keep HTML drawing and gestures on the control and expose one native slider on demand.
    private final class AccessibleSlider: UISlider {
        weak var control: NNRangeControl?
        override var accessibilityValue: String? {
            get {
                guard let element = control?.element, let document = control?.document else { return nil }
                return NNAccessibility.value(element, role: "slider", in: document)
            }
            set {}
        }
        override func accessibilityIncrement() { if isEnabled { control?.accessibilityIncrement() } }
        override func accessibilityDecrement() { if isEnabled { control?.accessibilityDecrement() } }
        override func accessibilityActivate() -> Bool { isEnabled && control?.accessibilityActivate() == true }
    }

    private lazy var accessibleSlider: AccessibleSlider = {
        let slider = AccessibleSlider(frame: bounds)
        slider.control = self
        slider.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        slider.isUserInteractionEnabled = false
        slider.isAccessibilityElement = true
        slider.layer.mask = CALayer() // no pixels, even for custom track and thumb styles
        addSubview(slider)
        return slider
    }()

    override func accessibilityTarget(_ node: NNAXNode) -> NSObject {
        guard node.role == "slider" else { return super.accessibilityTarget(node) }
        let slider = accessibleSlider
        slider.accessibilityLabel = NNAccessibility.nonEmpty(node.name)
        slider.accessibilityHint = node.hint
        slider.accessibilityIdentifier = node.identifier
        slider.isEnabled = !node.disabled
        slider.accessibilityTraits = NNAXElement.traits(node)
        slider.value = Float(fraction)
        return slider
    }

    private var current = 50.0
    private var dragging = false
    /// `--native-look: platform` (Style/NNNativeLook): a UISlider draws the range, taking no touches (the pan and tap
    /// below still set the value, on the UISlider's thumb travel).
    private var platformSlider: UISlider?
    private var platformLook: Bool { NNNativeLook.isPlatform(style) }
    /// The thumb, a layer of its own: it may overflow the box (a 20 px thumb on a 6 px track), as in Chrome.
    private let thumbLayer = CAShapeLayer()

    override init(element: NNElement, document: NNDocument) {
        super.init(element: element, document: document)
        clipsToBounds = false
        layer.addSublayer(thumbLayer)
        addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(panned(_:))))
        // a tap leaves its touches to the document view: pointerdown … click reach the page's listeners, as in Chrome
        // (cancelling them sent none: an outside-click hook missed a tap on a slider)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = false
        addGestureRecognizer(tap)
        current = sanitize(number("value") ?? number("defaultValue") ?? Double.nan)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    private var bounds3: (min: Double, max: Double, step: Double?) {
        let lo = number("min") ?? 0, hi = max(number("max") ?? 100, lo)
        let s = prop("step")?.string?.lowercased() == "any" ? nil : (number("step").flatMap { $0 > 0 ? $0 : nil } ?? 1)
        return (lo, hi, s)
    }

    /// HTML's value sanitization: the default is the middle, clamped and snapped to the nearest step from the step base
    /// (`min`, else the value attribute: React's `defaultValue` or initial `value`, else 0), ties toward +infinity.
    private func sanitize(_ v: Double) -> Double {
        let (lo, hi, step) = bounds3
        var x = v.isNaN ? lo + (hi - lo) / 2 : v
        x = min(max(x, lo), hi)
        if let step {
            let base = number("min") ?? number("defaultValue") ?? number("value") ?? 0
            x = base + ((x - base) / step + 0.5).rounded(.down) * step
            if x > hi { x -= step } else if x < lo { x += step }
        }
        return x
    }

    private static func string(_ v: Double) -> String { v == v.rounded() && abs(v) < 1e15 ? String(Int64(v)) : String(v) }

    override var value: String {
        get { Self.string(current) }
        set { current = sanitize(Double(newValue) ?? .nan); setNeedsDisplay() }
    }

    override func reset() { if !isControlled { current = sanitize(number("defaultValue") ?? (element?.id ?? 0 < 0 ? number("value") : nil) ?? .nan); setNeedsDisplay() } }

    override func propsChanged(_ props: NNObject, old: NNObject) {
        if props["value"] != old["value"] || props["min"] != old["min"] || props["max"] != old["max"] || props["step"] != old["step"] {
            current = sanitize(number("value") ?? current)
        }
        alpha = 1
        setNeedsDisplay()
    }

    /// Chrome's 129 × 16 (SliderIntrinsicInlineSize and the theme's track height: the content size, padding and border
    /// add); the platform look: UISlider's height.
    override func sizeThatFits(_ size: CGSize) -> CGSize { CGSize(width: 129, height: platformLook ? NNPlatformLooks.sliderHeight : 16) }

    override func styleChanged(_ s: NNComputedStyle) {
        if platformLook != (platformSlider != nil) { invalidateSize() }
        super.styleChanged(s)
    }

    private var fraction: CGFloat {
        let (lo, hi, _) = bounds3
        return hi > lo ? CGFloat((current - lo) / (hi - lo)) : 0
    }

    /// The thumb: Chrome's 16 px circle, or the `::-webkit-slider-thumb` box once its appearance is none.
    private var thumbSize: CGSize {
        if let p = platformSlider, platformLook {
            return p.thumbRect(forBounds: p.bounds, trackRect: p.trackRect(forBounds: p.bounds), value: 0).size
        }
        let t = part(.controlThumb)
        guard thumbIsStyled(t) else { return CGSize(width: 16, height: 16) }
        return CGSize(width: CGFloat(t?[.width].number ?? 0), height: CGFloat(t?[.height].number ?? 0))
    }

    private func thumbIsStyled(_ t: NNComputedStyle?) -> Bool {
        (t?[.appearance].keyword ?? style?[.appearance].keyword) == "none"
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let content = bounds.inset(by: insets)
        guard content.width > 0 else { return }
        if platformLook {
            let p = platformSlider ?? UISlider()
            if platformSlider == nil {
                platformSlider = p
                p.isUserInteractionEnabled = false
                p.isAccessibilityElement = false
                p.accessibilityElementsHidden = true
                addSubview(p)
            }
            p.frame = content
            p.isEnabled = !(element.map(NNForms.isDisabled) ?? false)
            p.minimumTrackTintColor = color(style, .accentColor)
            p.value = Float(fraction)
            thumbLayer.path = nil
            return
        }
        platformSlider?.removeFromSuperview()
        platformSlider = nil
        let thumb = thumbSize
        let cx = content.minX + thumb.width / 2 + (content.width - thumb.width) * fraction
        let disabled = element.map(NNForms.isDisabled) ?? false
        let t = part(.controlThumb)
        if style?[.appearance].keyword == "none" {
            if let track = part(.controlTrack) { // the runnable track: its own height (else the box's), centred
                let h = CGFloat(track[.height].number ?? Double(content.height))
                drawPart(ctx, CGRect(x: content.minX, y: content.midY - h / 2, width: content.width, height: h), track, fallback: nil)
            }
        } else {
            let track = CGRect(x: content.minX, y: content.midY - 4, width: content.width, height: 8)
            let fill = disabled ? UIColor(white: 0xcb / 255.0, alpha: 1) : accent.color
            drawNativeBar(ctx, track: track, fraction: (cx - content.minX) / content.width, fill: fill, disabled: disabled)
        }
        let box = CGRect(x: cx - thumb.width / 2, y: content.midY - thumb.height / 2, width: thumb.width, height: thumb.height)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        thumbLayer.frame = bounds
        if thumbIsStyled(t) {
            let radius = NNDrawnControl.partRadius(t, box.size)
            let w = CGFloat(t?[.borderTopWidth].number ?? 0), bordered = w > 0 && (t?[.borderTopStyle].keyword ?? "none") != "none"
            let inset = bordered ? w / 2 : 0
            thumbLayer.path = NNDrawnControl.partPath(box.insetBy(dx: inset, dy: inset),
                                                      CGSize(width: max(0, radius.width - inset), height: max(0, radius.height - inset))).cgPath
            thumbLayer.fillColor = color(t, .backgroundColor)?.cgColor
            thumbLayer.strokeColor = bordered ? color(t, .borderTopColor)?.cgColor : nil
            thumbLayer.lineWidth = bordered ? w : 0
        } else {
            thumbLayer.path = UIBezierPath(ovalIn: box).cgPath
            thumbLayer.fillColor = (disabled ? UIColor(white: 0xcb / 255.0, alpha: 1) : accent.color).cgColor
            thumbLayer.strokeColor = nil
        }
    }

    // MARK: - Touch

    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard let el = element, !NNForms.isDisabled(el) else { return false }
        guard let pan = g as? UIPanGestureRecognizer else { return true }
        let v = pan.velocity(in: self)
        return abs(v.x) >= abs(v.y) // a vertical drag scrolls the page
    }

    @objc private func panned(_ g: UIPanGestureRecognizer) {
        switch g.state {
        case .began, .changed: dragging = true; move(to: g.location(in: self).x)
        case .ended, .cancelled: if dragging { dragging = false; commit() }
        default: break
        }
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        move(to: g.location(in: self).x)
        commit()
    }

    private var committed: Double?

    /// Automation `slide`: a finger down and up at `fraction` of the thumb's travel.
    func simulate(toFraction fraction: CGFloat) {
        let content = bounds.inset(by: insets), thumb = thumbSize
        move(to: content.minX + thumb.width / 2 + (content.width - thumb.width) * fraction)
        commit()
    }

    /// The value at `x`: `input` when it changed (a task after the gesture callback, NNEventLoop).
    private func move(to x: CGFloat) {
        let content = bounds.inset(by: insets), thumb = thumbSize
        let f = Double(max(0, min(1, (x - content.minX - thumb.width / 2) / max(1, content.width - thumb.width))))
        let (lo, hi, _) = bounds3
        let v = sanitize(lo + f * (hi - lo))
        if committed == nil { committed = current }
        guard v != current else { return }
        current = v
        setNeedsDisplay()
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = element, let document else { return }
            document.dispatch("input", at: el)
        }
    }

    /// A key on a focused range, or an assistive technology's increment / decrement (DOM/NNFocus.step), as Chrome's
    /// RangeInputType: arrows a step (1 % of the range for `step="any"`), PageUp / PageDown a tenth of the range (at
    /// least a step), Home / End the ends; `input` and `change` when the value moved. False: not a range key.
    func stepKey(_ key: String) -> Bool {
        guard let el = element, let document, !NNForms.isDisabled(el) else { return false }
        let (lo, hi, step) = bounds3
        let s = step ?? (hi - lo) / 100
        let v: Double
        switch key {
        case "ArrowUp", "ArrowRight": v = current + s
        case "ArrowDown", "ArrowLeft": v = current - s
        case "PageUp": v = current + max(s, (hi - lo) / 10)
        case "PageDown": v = current - max(s, (hi - lo) / 10)
        case "Home": v = lo
        case "End": v = hi
        default: return false
        }
        let next = sanitize(v)
        guard next != current else { return true }
        current = next
        setNeedsDisplay()
        _ = document.dispatch("input", at: el)
        _ = document.dispatch("change", at: el)
        if isControlled, let pv = number("value"), sanitize(pv) != current { current = sanitize(pv); setNeedsDisplay() }
        return true
    }

    /// The finger lifted: `change` when the value differs from the last committed one; a controlled range goes back
    /// to its prop when the handlers kept it.
    private func commit() {
        let before = committed
        committed = nil
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = element, let document else { return }
            if let before, before != current { document.dispatch("change", at: el) }
            if isControlled, let v = number("value"), sanitize(v) != current { current = sanitize(v); setNeedsDisplay() }
        }
    }
}

/// A display link target that does not keep the control alive.
private final class NNWeakTarget: NSObject {
    weak var control: NNMeterControl?
    init(_ control: NNMeterControl) { self.control = control }
    @objc func tick(_ link: CADisplayLink) {
        guard let control else { return link.invalidate() }
        control.tick()
    }
}

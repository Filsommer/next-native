// `<input type=color>` on iOS, as Mobile Safari draws and opens it. At rest WebKit's
// color well (html.css + RenderThemeCocoa's iOS decorations): the UA sheet's 28 × 28 box with `padding: 3px` and
// `border-radius: 50%` (ua.ts, iOS only), a 3 px conic rainbow ring stroked along the box's ellipse turned by 90° and
// clipped to it, the swatch (the value's color) inside the content box less the `::-webkit-color-swatch-wrapper`'s
// padding, with the `::-webkit-color-swatch`'s radius and border (the control-track / control-thumb part atoms).
// Author borders or backgrounds (Tailwind's preflight) or `appearance: none` drop the ring (WebKit's
// nativeAppearanceDisabled); a disabled well is drawn at 40 %. A tap (the click's default action) or `showPicker()`
// presents UIColorPickerViewController as a popover (a sheet on iPhone), without alpha, as Safari does; a picked color
// sets the value (#rrggbb, lowercase sRGB; a CSS color as a value is serialized so, as Chrome and Safari do) with
// `input` and `change` for each color chosen, as Safari does (Chrome fires change once, when its picker closes). `list`
// is ignored (Safari shows its colors through a private picker API) and `alpha` too, as Safari ignores it. `readonly` does not apply to color inputs (HTML). Android: forms/NNColorPicker.kt (Chrome for Android's dialog; android-color-picker).

import UIKit

final class NNColorControl: NNDrawnControl, UIColorPickerViewControllerDelegate {
    private var current = "#000000"
    private var dirty = false
    private weak var picker: UIColorPickerViewController?

    override init(element: NNElement, document: NNDocument) {
        super.init(element: element, document: document)
        isUserInteractionEnabled = false // taps reach the document: the click's default action opens the picker
        current = Self.sanitize(Self.string(element.props["value"]) ?? Self.string(element.props["defaultValue"]))
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// HTML's value sanitization of color inputs (Chrome 156 and Safari 27 alike): a CSS color, made opaque and
    /// serialized as sRGB `#rrggbb` (`red` → #ff0000, `#ABC` → #aabbcc), else #000000.
    static func sanitize(_ v: String?) -> String {
        guard let v, let c = NNColor(css: v) else { return "#000000" }
        let s = c.displayP3 ? c.clippedToSRGB : c
        let byte = { (x: Double) in Int((min(1, max(0, x)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(s.r), byte(s.g), byte(s.b))
    }

    override var value: String {
        get { current }
        set { set(Self.sanitize(newValue)) }
    }

    override func reset() {
        dirty = false
        let serverRendered = (element?.id ?? 0) < 0 // its `value` is the default, as in HTML
        if !isControlled { set(Self.sanitize(string("defaultValue") ?? (serverRendered ? string("value") : nil))) }
    }

    @discardableResult
    override func focus() -> Bool { false } // no keyboard focus: the picker opens on tap

    override func propsChanged(_ props: NNObject, old: NNObject) {
        if let v = string("value"), props["value"] != old["value"] { set(Self.sanitize(v)) }
        else if !dirty, props["value"] == nil, props["defaultValue"] != old["defaultValue"] { set(Self.sanitize(string("defaultValue"))) }
        setNeedsDisplay()
    }

    private func set(_ v: String) {
        guard v != current else { return }
        current = v
        setNeedsDisplay()
        picker?.selectedColor = uiColor // a script's or React's value while the picker is open
    }

    private var uiColor: UIColor {
        let n = Int(current.dropFirst(), radix: 16) ?? 0
        return UIColor(red: CGFloat(n >> 16 & 255) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
    }

    /// The picker's color as the value: sRGB, 8 bits per channel (WebKit's serializeColorValue).
    static func hex(_ c: UIColor) -> String {
        let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
        let comps = c.cgColor.converted(to: srgb, intent: .defaultIntent, options: nil)?.components ?? [0, 0, 0]
        let byte = { (i: Int) in Int((min(1, max(0, comps.count > i ? comps[i] : 0)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(0), byte(1), byte(2))
    }

    // MARK: - Drawing

    /// Safari's swatch: 18 px in the UA's 28 px box (3 px padding, the wrapper's 2 px).
    override func sizeThatFits(_ size: CGSize) -> CGSize { CGSize(width: 22, height: 22) }

    /// WebKit's ring colors (Display P3), clipped to sRGB, between which the gradient interpolates in sRGB (as Safari's
    /// pixels show), red at 3 o'clock, clockwise.
    private static let ringStops: [(CGFloat, CGFloat, CGFloat)] = [(1, 0, 0), (0.98, 0, 1), (0, 0.64, 1), (0.26, 1, 0), (1, 0.96, 0), (1, 0, 0)].map {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(displayP3Red: $0.0, green: $0.1, blue: $0.2, alpha: 1).getRed(&r, green: &g, blue: &b, alpha: &a)
        return (min(1, max(0, r)), min(1, max(0, g)), min(1, max(0, b)))
    }

    /// The native look is off once the author styles the box: a border style, a background other than the UA's white.
    private var plain: Bool {
        guard let s = style else { return false }
        if s[.appearance].keyword == "none" || (s[.borderTopStyle].keyword ?? "none") != "none" { return true }
        if let bg = color(s, .backgroundColor) {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            bg.getRed(&r, green: &g, blue: &b, alpha: &a)
            if a < 1 || r < 1 || g < 1 || b < 1 { return true }
        }
        return s[.backgroundImage].list.map { !$0.isEmpty } ?? false
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext(), let element else { return }
        if NNForms.isDisabled(element) { ctx.setAlpha(0.4) }
        ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        if !plain { drawRing(ctx) }
        let wrapper = part(.controlTrack)
        let px = { (p: NNProp) in CGFloat(wrapper?[p].number ?? 0) }
        let swatch = bounds.inset(by: insets).inset(by: UIEdgeInsets(top: px(.paddingTop), left: px(.paddingLeft), bottom: px(.paddingBottom), right: px(.paddingRight)))
        if swatch.width > 0, swatch.height > 0 {
            // the swatch's background is the value (WebKit sets it inline); its radius and border are the part's
            let s = part(.controlThumb)
            let radius = Self.partRadius(s, swatch.size)
            uiColor.setFill()
            Self.partPath(swatch, radius).fill()
            if let s, let w = s[.borderTopWidth].number.map({ CGFloat($0) }), w > 0, s[.borderTopStyle].keyword ?? "none" != "none",
               let c = color(s, .borderTopColor) {
                let b = Self.partPath(swatch.insetBy(dx: w / 2, dy: w / 2), CGSize(width: max(0, radius.width - w / 2), height: max(0, radius.height - w / 2)))
                b.lineWidth = w
                c.setStroke()
                b.stroke()
            }
        }
        ctx.endTransparencyLayer()
    }

    /// RenderThemeCocoa::paintColorWellDecorationsForVectorBasedControls: a 3 px conic stroke of the box's ellipse,
    /// turned by 90° about its center (a wide box shows the sides of a tall ellipse), clipped to the box; the conic
    /// gradient as 360 one-degree wedges (CGContext has no conic gradient; a CAGradientLayer would cover the swatch).
    private func drawRing(_ ctx: CGContext) {
        let b = bounds, c = CGPoint(x: b.midX, y: b.midY)
        let ellipse = CGRect(x: c.x - (b.height - 3) / 2, y: c.y - (b.width - 3) / 2, width: b.height - 3, height: b.width - 3)
        guard ellipse.width > 0, ellipse.height > 0 else { return }
        ctx.saveGState()
        ctx.clip(to: b)
        ctx.addPath(CGPath(ellipseIn: ellipse, transform: nil).copy(strokingWithWidth: 3, lineCap: .butt, lineJoin: .miter, miterLimit: 10))
        ctx.clip()
        ctx.setShouldAntialias(false) // no seams between the wedges (the clip keeps its antialiased edges)
        let stops = Self.ringStops, n = 360, reach = hypot(b.width, b.height)
        for i in 0..<n {
            let t = (CGFloat(i) + 0.5) / CGFloat(n) * CGFloat(stops.count - 1)
            let k = min(Int(t), stops.count - 2), f = t - CGFloat(k)
            let (x, y) = (stops[k], stops[k + 1])
            ctx.setFillColor(UIColor(red: x.0 + (y.0 - x.0) * f, green: x.1 + (y.1 - x.1) * f, blue: x.2 + (y.2 - x.2) * f, alpha: 1).cgColor)
            let a0 = CGFloat(i) / CGFloat(n) * 2 * .pi, a1 = CGFloat(i + 1) / CGFloat(n) * 2 * .pi + 0.002
            ctx.move(to: c)
            ctx.addLine(to: CGPoint(x: c.x + reach * cos(a0), y: c.y + reach * sin(a0)))
            ctx.addLine(to: CGPoint(x: c.x + reach * cos(a1), y: c.y + reach * sin(a1)))
            ctx.closePath()
            ctx.fillPath()
        }
        ctx.restoreGState()
    }

    // MARK: - The picker

    @discardableResult
    override func showPicker() -> Bool {
        guard let element, !NNForms.isDisabled(element), picker == nil,
              let presenter = NNIslandsRuntime.shared.presentingViewController else { return false }
        let p = UIColorPickerViewController()
        p.supportsAlpha = false
        p.selectedColor = uiColor
        p.delegate = self
        p.modalPresentationStyle = .popover
        if let pop = p.popoverPresentationController {
            pop.sourceView = window != nil ? self : presenter.view
            pop.sourceRect = window != nil ? bounds : CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
        }
        picker = p
        presenter.present(p, animated: true)
        return true
    }

    func colorPickerViewController(_ viewController: UIColorPickerViewController, didSelect color: UIColor, continuously: Bool) {
        picked(Self.hex(color))
    }


    /// A user's pick: the value with `input` then `change` (as a task: UIKit's callback), as Safari fires them for each
    /// color chosen (WebKit's didChooseColor; React's onChange rides on change here, as the text fields' does); a value
    /// React controls goes back to its prop when the handlers did not take it.
    private func picked(_ v: String) {
        guard let element, !NNForms.isDisabled(element), v != current else { return }
        current = v
        dirty = true
        setNeedsDisplay()
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = self.element, let document = self.document else { return }
            document.dispatch("input", at: el)
            document.dispatch("change", at: el)
            if isControlled, let prop = string("value"), Self.sanitize(prop) != current { set(Self.sanitize(prop)) }
        }
    }

    #if DEBUG
    /// Automation `type`: the color picked (input, change), then the open picker closed.
    func choose(_ v: String) {
        picked(Self.sanitize(v))
        picker?.dismiss(animated: true)
    }
    #endif
}

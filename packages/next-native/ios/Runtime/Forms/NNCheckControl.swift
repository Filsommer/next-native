// `<input type=checkbox|radio>`: drawn natively (rounded square / circle in `accent-color`, the system tint by
// default), or not at all with `appearance: none`, where the CSS box and `checked:` variants are the whole look.
// Taps go to the document: the click default action toggles it (NNForms.activate). The checked state is also an
// element state, so `checked:` and `peer-checked:` styles follow it.

import UIKit

final class NNCheckControl: NNFormControl {
    private let isRadio: Bool
    private let frameLayer = CAShapeLayer()
    private let markLayer = CAShapeLayer()
    private var on = false
    /// Checked by default (`:default`): `defaultChecked`, else the first `checked` (React's defaultChecked, the attribute).
    private(set) var defaultOn = false
    /// `--native-look: platform` on a switch (`<input type=checkbox switch>` or `role="switch"`): a UISwitch draws it
    /// (Style/NNNativeLook), taking no touches: a tap is still the input's click, which toggles it.
    private var platformSwitch: UISwitch?
    private var isSwitch: Bool {
        guard !isRadio, let el = element else { return false }
        if el.props["role"]?.string == "switch" { return true }
        guard let v = el.props["switch"] else { return false }
        return v != .null && v != .undefined && v.bool != false
    }
    private var platformLook: Bool { isSwitch && NNNativeLook.isPlatform(style) }

    override init(element: NNElement, document: NNDocument) {
        isRadio = NNFormControl.inputType(element) == "radio"
        super.init(element: element, document: document)
        isUserInteractionEnabled = false
        layer.addSublayer(frameLayer)
        layer.addSublayer(markLayer)
        markLayer.fillColor = nil
        markLayer.lineCap = .round
        markLayer.lineJoin = .round
        on = element.props["checked"]?.bool ?? element.props["defaultChecked"]?.bool ?? false
        defaultOn = element.props["defaultChecked"]?.bool ?? on
        document.setState(.checked, on, of: element)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var value: String {
        get { string("value") ?? "on" }
        set {}
    }

    override var checked: Bool {
        get { on }
        set {
            guard newValue != on, let el = element, let document else { return }
            on = newValue
            document.setState(.checked, on, of: el)
            NNForms.statesMayChange(el, in: document) // a required one's :valid / :invalid (Forms/NNFormStates)
            setNeedsLayout()
        }
    }

    override var userValue: Any { checked }
    override func restore(userValue: Any) { if let on = userValue as? Bool { checked = on } }

    override var controlledProp: String { "checked" }

    override func reset() {
        if !isControlled { checked = prop("defaultChecked")?.bool ?? ((element?.id ?? 0) < 0 && flag("checked")) }
    }

    override func propsChanged(_ props: NNObject, old: NNObject) {
        if let c = props["checked"]?.bool, props["checked"] != old["checked"] { checked = c }
        if let d = props["defaultChecked"]?.bool { defaultOn = d } // React sets defaultChecked only when given
        alpha = disabled ? 0.5 : 1
        setNeedsLayout()
    }

    override func styleChanged(_ s: NNComputedStyle) {
        if platformLook != (platformSwitch != nil) { invalidateSize() }
        setNeedsLayout()
    }

    /// Chrome's 13 × 13 px; the platform look: the switch's size.
    override func sizeThatFits(_ size: CGSize) -> CGSize { platformLook ? NNPlatformLooks.switchSize : CGSize(width: 13, height: 13) }

    /// With a label around it, the label's frame too, as Safari's element (VoiceOver's cursor and XCUITest's frame; an
    /// sr-only input of a custom radio is 1 × 1): its box, or the lines of an inline label. Touch exploration still finds
    /// it on its box only: UIKit's accessibility hit test walks views.
    override var accessibilityFrame: CGRect {
        get {
            let own = UIAccessibility.convertToScreenCoordinates(bounds, in: self)
            guard window != nil, let el = element, let document, let label = el.parent?.closest({ $0.tag == "label" }) else { return own }
            return document.frames(of: label).reduce(own) { $0.union(UIAccessibility.convertToScreenCoordinates($1, in: document.view)) }
        }
        set {}
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        if platformLook {
            frameLayer.isHidden = true
            markLayer.isHidden = true
            let sw = platformSwitch ?? UISwitch()
            if platformSwitch == nil {
                platformSwitch = sw
                sw.isUserInteractionEnabled = false
                sw.isAccessibilityElement = false
                sw.accessibilityElementsHidden = true
                sw.isOn = on
                addSubview(sw)
            }
            sw.center = CGPoint(x: bounds.midX, y: bounds.midY)
            if sw.isOn != on { sw.setOn(on, animated: window != nil) }
            sw.isEnabled = !disabled
            sw.onTintColor = color(style, .accentColor)
            alpha = 1
            return
        }
        platformSwitch?.removeFromSuperview()
        platformSwitch = nil
        let native = style?[.appearance].keyword != "none"
        frameLayer.isHidden = !native
        markLayer.isHidden = !native || !on
        guard native else { return }
        let accent = color(style, .accentColor) ?? tintColor ?? .systemBlue
        let side = min(bounds.width, bounds.height)
        let box = CGRect(x: (bounds.width - side) / 2, y: (bounds.height - side) / 2, width: side, height: side).insetBy(dx: 0.5, dy: 0.5)
        frameLayer.frame = bounds
        markLayer.frame = bounds
        frameLayer.path = isRadio ? UIBezierPath(ovalIn: box).cgPath : UIBezierPath(roundedRect: box, cornerRadius: side * 0.22).cgPath
        frameLayer.fillColor = (on ? accent : UIColor.systemBackground).cgColor
        frameLayer.strokeColor = (on ? accent : UIColor.systemGray).cgColor
        frameLayer.lineWidth = 1
        if isRadio {
            markLayer.path = UIBezierPath(ovalIn: box.insetBy(dx: side * 0.3, dy: side * 0.3)).cgPath
            markLayer.fillColor = UIColor.white.cgColor
            markLayer.strokeColor = nil
        } else {
            let check = UIBezierPath()
            check.move(to: CGPoint(x: box.minX + side * 0.24, y: box.minY + side * 0.52))
            check.addLine(to: CGPoint(x: box.minX + side * 0.42, y: box.minY + side * 0.70))
            check.addLine(to: CGPoint(x: box.minX + side * 0.76, y: box.minY + side * 0.32))
            markLayer.path = check.cgPath
            markLayer.fillColor = nil
            markLayer.strokeColor = UIColor.white.cgColor
            markLayer.lineWidth = max(1.5, side * 0.13)
        }
    }
}

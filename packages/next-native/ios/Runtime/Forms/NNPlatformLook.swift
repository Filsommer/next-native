// The platform controls of `--native-look: platform` (Style/NNNativeLook, SPEC §10.12) over elements that are not form
// controls: a UISwitch over a `role="switch"` element (Radix / Base UI / UI SDK Switch.Root). The element keeps its box
// (the switch's size: NNNativeLook.adjust), its children (not drawn), its accessibility and its events: the UISwitch
// takes no touches, so a tap is the element's click as before and the library toggles it; the UISwitch follows
// `aria-checked` (animated, as UIKit's own) and `disabled` / `aria-disabled`. A single-thumb slider's UISlider is
// NNSlider's (Presentation/NNSlider), a form element's platform control its own (NNCheckControl, NNRangeControl,
// NNSelectControl, NNDateControl). Kotlin twin: render/NNPlatformLook.kt.

import UIKit

final class NNPlatformLooks {
    private final class Entry {
        weak var element: NNElement?
        let view = UISwitch()
        init(_ el: NNElement) { element = el }
    }

    private var switches: [ObjectIdentifier: Entry] = [:]

    /// The platform control's size (layout: NNNativeLook.adjust); a slider's width is its CSS width.
    static func size(_ c: NNNativeLook.Control) -> CGSize {
        switch c {
        case .switch: return switchSize
        case .slider: return CGSize(width: 0, height: sliderHeight)
        case .field: return .zero // its own (sizeThatFits)
        }
    }

    static let switchSize = UISwitch().intrinsicContentSize
    static let sliderHeight: CGFloat = {
        let s = UISlider()
        return max(s.intrinsicContentSize.height, s.sizeThatFits(CGSize(width: 200, height: 100)).height)
    }()

    /// The element's look was decided again (NNDocument.restyle) or it left the document.
    func changed(_ el: NNElement) {
        let id = ObjectIdentifier(el)
        if el.platformLook == .switch {
            guard switches[id] == nil else { return }
            let e = Entry(el)
            e.view.isUserInteractionEnabled = false // the element's tap toggles it (its click), as on the web
            e.view.isAccessibilityElement = false
            e.view.accessibilityElementsHidden = true // the element is the accessibility element (role switch)
            e.view.layer.zPosition = 1e5
            switches[id] = e
            apply(e, animated: false)
        } else {
            switches.removeValue(forKey: id)?.view.removeFromSuperview()
        }
    }

    /// Props changed: the switch follows aria-checked and disabled.
    func sync(_ el: NNElement) {
        if let e = switches[ObjectIdentifier(el)] { apply(e, animated: e.view.window != nil) }
    }

    /// After a layout: each switch in its element's box view.
    func place() {
        guard !switches.isEmpty else { return }
        for (id, e) in switches {
            guard let el = e.element else { switches[id]?.view.removeFromSuperview(); switches[id] = nil; continue }
            guard let box = el.boxView else { e.view.removeFromSuperview(); continue }
            if e.view.superview !== box { box.addSubview(e.view) }
            e.view.center = CGPoint(x: box.bounds.midX, y: box.bounds.midY)
            apply(e, animated: false)
        }
    }

    private func apply(_ e: Entry, animated: Bool) {
        guard let el = e.element else { return }
        let on = Self.checked(el)
        if e.view.isOn != on { e.view.setOn(on, animated: animated) }
        e.view.isEnabled = !Self.disabled(el)
        if let accent = el.style?[.accentColor].color { e.view.onTintColor = el.style?.colorMatrix.apply(accent).uiColor } else { e.view.onTintColor = nil }
    }

    static func checked(_ el: NNElement) -> Bool {
        let v = el.props["aria-checked"]
        return v?.bool == true || v?.string == "true"
    }

    static func disabled(_ el: NNElement) -> Bool {
        el.props["disabled"]?.bool == true || el.props["aria-disabled"]?.bool == true || el.props["aria-disabled"]?.string == "true"
            || el.props["data-disabled"].map { $0 != .null && $0 != .undefined && $0.bool != false } == true
    }
}

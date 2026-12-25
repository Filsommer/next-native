// Button Shapes (iOS Settings > Accessibility > Display & Text Size; SPEC §17.6):
// what UIKit gives its own buttons and links while the setting is on, given to the page's — links underlined, buttons
// without a background or border a filled shape (UIKit's tertiary fill, rounded). Safari ignores the setting; the
// page's links and buttons are native views here, so they follow it as an app's do. Applied while styles resolve,
// live on change (the whole document restyles). iOS only: Android has no such setting.

import UIKit

enum NNButtonShapes {
    /// The setting, read once and kept up to date (a change restyles every document: NNDocument.buttonShapesChanged).
    @MainActor static var isOn: Bool {
        if observer == nil {
            observer = NotificationCenter.default.addObserver(forName: UIAccessibility.buttonShapesEnabledStatusDidChangeNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated {
                    cached = UIAccessibility.buttonShapesEnabled
                    NNDocument.buttonShapesChanged()
                }
            }
            cached = UIAccessibility.buttonShapesEnabled
        }
        return forced ?? cached
    }
    nonisolated(unsafe) private static var observer: NSObjectProtocol?
    nonisolated(unsafe) private static var cached = false
    /// Tests turn it on without the setting (`-NNButtonShapes YES`).
    nonisolated(unsafe) static var forced: Bool? = UserDefaults.standard.object(forKey: "NNButtonShapes") == nil ? nil
        : UserDefaults.standard.bool(forKey: "NNButtonShapes")

    static func adjust(_ el: NNElement, _ s: inout NNComputedStyle, dark: Bool) {
        if el.tag == "a", el.href != nil {
            if (s[.textDecorationLine].keyword ?? "none") == "none" { s[.textDecorationLine] = .keyword("underline") }
            return
        }
        guard isButton(el), s.display != "none", s.display != "contents" else { return }
        if let bg = s[.backgroundColor].color, bg.a > 0 { return }
        if let image = s[.backgroundImage].keyword, image != "none" { return }
        if s[.backgroundImage].list != nil { return }
        let sides: [(NNProp, NNProp)] = [(.borderTopWidth, .borderTopStyle), (.borderRightWidth, .borderRightStyle),
                                         (.borderBottomWidth, .borderBottomStyle), (.borderLeftWidth, .borderLeftStyle)]
        if sides.contains(where: { (s[$0.0].number ?? 0) > 0 && (s[$0.1].keyword ?? "none") != "none" }) { return }
        s[.backgroundColor] = .color(NNColor(r: 118 / 255, g: 118 / 255, b: 128 / 255, a: dark ? 0.24 : 0.12))
        let corners: [NNProp] = [.borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius]
        if corners.allSatisfy({ (s[$0].number ?? 0) == 0 }), !corners.contains(where: { if case .percent = s[$0] { true } else { false } }) {
            for c in corners { s[c] = .number(8) }
        }
    }

    /// Buttons as UIKit's: <button>, button inputs, `role="button"`, <summary>.
    static func isButton(_ el: NNElement) -> Bool {
        switch el.tag {
        case "button", "summary": return true
        case "input": return ["button", "submit", "reset"].contains(NNFormControl.inputType(el))
        default: return el.props["role"]?.string?.split(separator: " ").first == "button"
        }
    }
}

// Haptics (SPEC §10.8), through UIKit's feedback generators only, which follow the user's System Haptics setting:
//   * an activation (NNDocument.click: a tap, VoiceOver's double-tap) plays the element's
//     `--native-haptic` (`native-haptic-*` utilities; it inherits like any custom property), else a native control's own:
//     a switch (`role=switch`: Base UI's and Radix's Switch) toggling. A disabled element (`disabled`, `aria-disabled`)
//     plays nothing, as it gets no click; plain taps play nothing. Prepared on touch-down (NNDocument.setPressed).
//   * native controls' own: a long-press opening a context menu or callout (Presentation/NNMenus), a sheet settling on
//     another detent after a drag (Presentation/NNOverlayController); `native-haptic-none` on the trigger / popup turns
//     them off. UIKit's own controls (UIMenu, UIDatePicker's wheels) play theirs.
//   * code: `navigator.vibrate` (web/navigator.js) and `next-native/haptics` call `__nnWeb.haptic(kind)` (JS/Web/NNWebHost).
// Android: app/NNHaptics.kt (lockstep).

import UIKit

enum NNHaptics {
    /// Test hook: every request as "kind (reason)" while `recording` (ios/Tests/DOM; the haptics lab's log).
    static var recording = false
    static var requests: [String] = []
    /// NN_HAPTIC_LOG=1 (or a debug build): each request is printed too (a device's console, `devicectl --console`).
    private static let log: Bool = {
        #if DEBUG
        return true
        #elseif NN_STRIP_DIAGNOSTICS
        return false
        #else
        return ProcessInfo.processInfo.environment["NN_HAPTIC_LOG"] != nil
        #endif
    }()

    private static var impacts: [UIImpactFeedbackGenerator.FeedbackStyle: UIImpactFeedbackGenerator] = [:]
    private static let selection = UISelectionFeedbackGenerator() // made on first use (main)
    private static let notification = UINotificationFeedbackGenerator()

    private static func impact(_ style: UIImpactFeedbackGenerator.FeedbackStyle) -> UIImpactFeedbackGenerator {
        if let g = impacts[style] { return g }
        let g = UIImpactFeedbackGenerator(style: style)
        impacts[style] = g
        return g
    }

    private static func style(_ h: NNHaptic) -> UIImpactFeedbackGenerator.FeedbackStyle? {
        switch h {
        case .light, .toggleOn, .toggleOff: return .light // UISwitch's own is a light tap
        case .medium, .longPress: return .medium
        case .heavy: return .heavy
        case .soft: return .soft
        case .rigid: return .rigid
        case .selection, .success, .warning, .error: return nil
        }
    }

    /// Wakes the Taptic Engine for a haptic that may follow soon (a touch went down on an element that plays one).
    static func prepare(_ h: NNHaptic) {
        switch h {
        case .selection: selection.prepare()
        case .success, .warning, .error: notification.prepare()
        default: if let s = style(h) { impact(s).prepare() }
        }
    }

    static func play(_ h: NNHaptic, _ reason: String) {
        if recording { requests.append("\(h.rawValue) (\(reason))") }
        if log { print("next-native haptic: \(h.rawValue) (\(reason))") }
        switch h {
        case .selection: selection.selectionChanged()
        case .success: notification.notificationOccurred(.success)
        case .warning: notification.notificationOccurred(.warning)
        case .error: notification.notificationOccurred(.error)
        default: if let s = style(h) { impact(s).impactOccurred() }
        }
    }

    /// `__nnWeb.haptic(kind)`: navigator.vibrate's impacts and next-native/haptics' calls (only the CSS kinds).
    static func play(js kind: String) {
        guard let h = NNHaptic(rawValue: kind), NNHaptic.decide(kind, automatic: nil).haptic != nil else { return }
        play(h, "js")
    }

    /// A native control's own haptic for something `el` did (a long-press on it, its sheet's detent): off with
    /// `--native-haptic: none` on it.
    static func automatic(_ h: NNHaptic, on el: NNElement?, _ reason: String) {
        guard (el?.nativeStyle("data-native-haptic") ?? el?.nativeStyle(NNHaptic.property))?.trimmingCharacters(in: .whitespaces) != "none" else { return }
        play(h, reason)
    }

    /// The haptic an activation of `target` plays, with its reason: nil for a disabled element and for plain taps.
    static func activation(_ target: NNElement) -> (haptic: NNHaptic, reason: String)? {
        if target.closest({ $0.styleAttribute("aria-disabled") == "true" }) != nil { return nil }
        let d = NNHaptic.decide((target.nativeStyle("data-native-haptic") ?? target.nativeStyle(NNHaptic.property)), automatic: toggle(target))
        return d.haptic.map { ($0, d.reason) }
    }

    /// A switch the activation toggles: on when it is off now.
    private static func toggle(_ target: NNElement) -> NNHaptic? {
        guard let s = target.closest({ $0.styleAttribute("role") == "switch" }), s.styleAttribute("aria-readonly") != "true",
              s.styleAttribute("data-readonly") == nil else { return nil }
        return s.styleAttribute("aria-checked") == "true" ? .toggleOff : .toggleOn
    }
}

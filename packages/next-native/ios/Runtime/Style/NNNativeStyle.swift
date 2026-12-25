// `--native-*` custom properties (SPEC §10): platform defaults that plain CSS controls. The converter passes every
// `--native-*` declaration through per rule and condition, so variants apply (`md:`, `dark:`, `data-[…]:`); here they
// cascade and inherit like CSS custom properties and become decisions that carry their reason (agent tree, dev log):
//   --native-material       the surface behind an element (§10.2): none (default: the CSS, a backdrop-filter drawn as
//                           on the web) | glass | glass-clear | blur. Nothing turns into glass by itself.
//   --native-presentation   how an overlay is presented (§10.1): auto | sheet | popover | modal | menu | callout |
//                           inline | none
//   --native-glass-spacing  distance (px) at which the element's glass children merge; default 0
//   --native-haptic         the haptic an activation (a click) plays (§10.8): auto (default: a native control's own,
//                           none on plain taps) | light | medium | heavy | soft | rigid | selection | success | warning |
//                           error | none (also turns a control's own off)
//   --native-refresh        pull-to-refresh on the page (§10.10): none (default) | auto. Not inherited: the element
//                           declaring it is the one whose onRefresh a pull runs (NNDocument.refreshOwner); on or around
//                           an overflow-y: auto | scroll box: that box's pull (NNDocument.refreshBox)
//   --native-refresh-tint   the pull-to-refresh spinner's colour (a CSS colour, light-dark(); transparent hides it)
//   --native-virtual-list   on the list or its rows (docs/REFERENCE.md "Long lists"): auto (default: 64+ rows)
//                           | on (a native virtual list) | off (every row built). Not inherited: it belongs to the
//                           element declaring it (DOM/Virtual/NNVirtualList.choice)
// Foundation only (tested on macOS by Tests/Style); the views apply materials in DOM/NNBoxView+Material.swift.

import Foundation

enum NNNativeStyle {
    static func isNative(_ name: String) -> Bool { name.hasPrefix("--native-") }

    static let refresh = "--native-refresh"
    static let refreshTint = "--native-refresh-tint"
    static let virtualList = "--native-virtual-list"

    /// The element's `--native-*` values: the parent's (all but the material, which belongs to the surface declaring
    /// it, like a background, and the refresh and the virtual list, which belong to their element), then the matching entries', then the
    /// inline style's.
    static func cascade(inherited: [String: String], declared: [String: String], inline: [String: String]) -> [String: String] {
        var out = inherited
        if out[NNMaterial.property] != nil { out[NNMaterial.property] = nil }
        if out[refresh] != nil { out[refresh] = nil }
        if out[virtualList] != nil { out[virtualList] = nil }
        for (k, v) in declared { out[k] = v }
        for (k, v) in inline { out[k] = v }
        return out
    }
}

/// The surface behind an element (SPEC §10.0, §10.2): CSS `backdrop-filter` drawn as the web draws it, or a native
/// material the app asked for. Nothing becomes Liquid Glass or a system material unless `--native-material` says so.
public struct NNMaterial: Equatable, Sendable {
    public enum Kind: String, Sendable {
        case none
        /// Liquid Glass (`UIGlassEffect`, regular or clear) tinted by `color`; the CSS background is not painted.
        /// Only from `--native-material: glass | glass-clear` (`native-glass`, `native-glass-clear`).
        case glass, glassClear = "glass-clear"
        /// A system blur material (`UIBlurEffect`) below the CSS background. Only from `--native-material: blur`.
        case blur
        /// CSS `backdrop-filter`, as close to the browser's as public APIs allow: a blur of `blurRadius` and `brightness`,
        /// below the CSS background (DOM/NNBackdropView.swift: a snapshot blurred as CSS blurs, or for fixed and sticky
        /// boxes a system blur dialed down to that radius).
        case backdrop
        /// Reduce Transparency instead of glass or the system blur: `color` is an opaque fill painted instead of the
        /// material and the background.
        case solid
    }

    public let kind: Kind
    /// glass: the tint (the element's background color; nil without one). solid: the opaque fill.
    public let color: NNColor?
    /// blur, backdrop: the CSS backdrop blur radius (px; 0 without one).
    public let blurRadius: Double
    /// backdrop: `brightness()` of the backdrop filter (1 = unchanged, at most 1), drawn as black over the blur.
    public let brightness: Double
    /// Why the element got this material, e.g. "backdrop-filter: blur(12px)" or "--native-material: glass".
    public let reason: String

    public static let none = NNMaterial(.none, reason: "")
    static let property = "--native-material"

    init(_ kind: Kind, color: NNColor? = nil, blurRadius: Double = 0, brightness: Double = 1, reason: String) {
        self.kind = kind; self.color = color; self.blurRadius = blurRadius; self.brightness = brightness; self.reason = reason
    }

    public var isGlass: Bool { kind == .glass || kind == .glassClear }
    /// "backdrop (backdrop-filter: blur(12px))": what the agent tree shows.
    public var summary: String { reason.isEmpty ? kind.rawValue : "\(kind.rawValue) (\(reason))" }

    /// `s` is the element's computed style without the material. `--native-material` defaults to `none`: the element
    /// keeps its CSS, and a `backdrop-filter` is drawn as the web draws it (SPEC §10.0: web-faithful by default).
    static func decide(_ s: NNComputedStyle, env: NNStyleEnv) -> NNMaterial {
        let declared = s.native[property]
        let filters = s[.backdropFilter].list ?? []
        guard declared != nil || !filters.isEmpty else { return .none }
        let background = s[.backgroundColor].color.flatMap { $0.a > 0 ? $0 : nil }
        let material: NNMaterial
        switch declared ?? "none" {
        // without Liquid Glass (iOS < 26; Android) glass is the element's CSS: its background and backdrop-filter, as
        // the web draws them (`bg-black/60 backdrop-blur-md native-glass`: the blur there, glass on iOS 26)
        case "glass" where !env.liquidGlass, "glass-clear" where !env.liquidGlass:
            return backdrop(filters, "--native-material: \(declared ?? ""); Liquid Glass needs iOS 26")
        case "glass": material = NNMaterial(.glass, color: background, reason: "--native-material: glass")
        case "glass-clear": material = NNMaterial(.glassClear, color: background, reason: "--native-material: glass-clear")
        case "blur": material = NNMaterial(.blur, blurRadius: s.blurRadius(in: .backdropFilter), reason: "--native-material: blur")
        case "none": return backdrop(filters, declared == nil ? nil : "--native-material: none")
        case let other: return backdrop(filters, "unknown --native-material: \(other)")
        }
        guard env.reduceTransparency else { return material }
        return NNMaterial(.solid, color: solidFill(background, dark: env.dark), reason: "Reduce Transparency, instead of \(material.summary)")
    }

    /// CSS `backdrop-filter` (Tailwind `backdrop-blur-*`, `backdrop-brightness-*`, `backdrop-grayscale`…): the first blur
    /// and the color functions are drawn (iOS: brightness ≤ 1 over the material, the other color functions on a snapshot
    /// of the backdrop, NNBackdropView; Android: a RenderEffect); the others (drop-shadow, url()) are named in the reason.
    /// Reduce Transparency changes nothing, as in Safari; CSS can react to it with `prefers-reduced-transparency` (the
    /// `reduce-transparency` atom).
    private static func backdrop(_ filters: [NNStyleValue], _ prefix: String?) -> NNMaterial {
        var radius = 0.0, brightness = 1.0, colors = false, drawn: [String] = [], skipped: [String] = []
        for f in filters {
            guard let args = f.list, let name = args.first?.keyword, args.count > 1, let v = args[1].number else { continue }
            let text = "\(name)(\(format(v))\(name == "blur" ? "px" : ""))"
            switch name {
            case "blur" where radius == 0: radius = v; drawn.append(text)
            case "brightness" where v <= 1: brightness *= v; drawn.append(text)
            case _ where name != "blur" && NNColorMatrix(function: name, v) != nil:
                colors = colors || NNColorMatrix(function: name, v)?.isIdentity == false
                drawn.append(text)
            default: skipped.append(text)
            }
        }
        var reason = "backdrop-filter: " + (drawn.isEmpty ? "nothing drawn" : drawn.joined(separator: " "))
        if !skipped.isEmpty { reason += "; not drawn natively: " + skipped.joined(separator: " ") }
        if let prefix { reason = prefix + "; " + reason }
        guard radius > 0 || brightness < 1 || colors else { return NNMaterial(.none, reason: reason) }
        return NNMaterial(.backdrop, blurRadius: radius, brightness: brightness, reason: reason)
    }

    private static func format(_ v: Double) -> String { v == v.rounded() ? String(v.saturatingInt) : String(format: "%g", v) }

    /// The background over the opaque color iOS gives materials under Reduce Transparency (secondary system background).
    private static func solidFill(_ background: NNColor?, dark: Bool) -> NNColor {
        let base = dark ? NNColor(r: 28 / 255, g: 28 / 255, b: 30 / 255) : NNColor(r: 242 / 255, g: 242 / 255, b: 247 / 255)
        guard let c = background else { return base }
        func over(_ v: Double, _ b: Double) -> Double { v * c.a + b * (1 - c.a) }
        return NNColor(r: over(c.r, base.r), g: over(c.g, base.g), b: over(c.b, base.b), displayP3: c.displayP3)
    }
}

/// How an overlay primitive is presented natively (SPEC §10.1).
public enum NNPresentation: String, Sendable {
    case auto, system, sheet, popover, modal, callout, inline, none

    static let property = "--native-presentation"

    /// The overlay primitives of SPEC §10.1's table (Base UI / shadcn components): `sheet` is shadcn's Sheet (a Dialog
    /// whose popup has a side).
    public enum Overlay: String, Sendable {
        case popover, dialog, sheet, drawer, menu, select, tooltip
        /// Its next-native.config.json `presentation` key: a Sheet is a Dialog's (Base UI's Dialog draws both).
        public var configKey: String { self == .sheet ? "dialog" : rawValue }
    }

    /// The presentation of `overlay` for an element whose resolved `--native-presentation` is `declared`, with the
    /// reason. Precedence: the element's CSS, then the app's default for the overlay (`configured`, next-native.config.json
    /// `presentation`), then the default. `auto` (the default) is web-faithful: the app's markup and CSS as mobile Safari
    /// and Chrome show them (`inline`; a Dialog or Sheet over the whole screen, system bars included: `modal`); a Drawer, a bottom sheet on the web too, is the platform's sheet; a tooltip shows
    /// on pointer hover only (a touch never opens one on the web). `system` is the platform's presentation, by size
    /// class as UIKit's adaptive presentation does (a dialog is a sheet on compact width and a centered modal on regular
    /// width, a tooltip a callout).
    public static func decide(_ declared: String?, overlay: Overlay, regularWidth: Bool,
                              configured: String? = nil) -> (presentation: NNPresentation, reason: String) {
        // Library menus keep their parts, including in apps with an old manifest. A component
        // can still present its own content in a sheet (UI SDK).
        let styled = overlay == .menu || overlay == .select
        if styled && (declared == "menu" || declared == "system") { return (.inline, "the app's markup") }
        let key = overlay.configKey
        var prefix = ""
        if let declared, declared != "auto" {
            if declared == "system" { return system(overlay, regularWidth, "\(property): system") }
            if let p = NNPresentation(rawValue: declared) { return (p, "\(property): \(declared)") }
            prefix = "unknown \(property): \(declared); "
        }
        if !styled, let configured, configured != "auto" {
            let source = "config presentation.\(key): \(configured)"
            if configured == "system" { return system(overlay, regularWidth, prefix + source) }
            if let p = NNPresentation(rawValue: configured) { return (p, prefix + source) }
            prefix += "unknown config presentation.\(key): \(configured); "
        }
        switch overlay {
        case .drawer: return (.sheet, prefix + "auto: drawer")
        case .dialog, .sheet: return (.modal, prefix + "auto: \(overlay.rawValue), the app's markup over the screen")
        case .tooltip: return regularWidth ? (.callout, prefix + "auto: tooltip on pointer hover") : (.none, prefix + "auto: tooltip, no touch opens it")
        default: return (.inline, prefix + "auto: \(overlay.rawValue), the app's markup")
        }
    }

    /// The platform's presentation of `overlay` (`system`).
    static func system(_ overlay: Overlay, _ regularWidth: Bool, _ source: String) -> (presentation: NNPresentation, reason: String) {
        let width = regularWidth ? "regular width" : "compact width"
        switch overlay {
        case .popover: return (regularWidth ? .popover : .sheet, "\(source), \(width)")
        case .dialog: return (regularWidth ? .modal : .sheet, "\(source), dialog, \(width)")
        case .sheet, .drawer: return (.sheet, "\(source), \(overlay.rawValue)")
        case .menu, .select: return (.inline, "the app's markup")
        case .tooltip: return (.callout, source + (regularWidth ? ", tooltip on pointer hover" : ", tooltip on long-press"))
        }
    }
}

extension NNComputedStyle {
    /// `--native-glass-spacing` (px, default 0): how close glass children of this element come before their shapes
    /// merge (they render as one group, like grouped system glass).
    public var glassGroupSpacing: Double {
        native["--native-glass-spacing"].flatMap { Double($0.replacingOccurrences(of: "px", with: "")) } ?? 0
    }

    /// The radius of the first `blur()` of a filter list (`filter`, `backdrop-filter`), 0 without one.
    func blurRadius(in p: NNProp) -> Double {
        (self[p].list ?? []).lazy.compactMap { f -> Double? in
            guard let args = f.list, args.first?.keyword == "blur", args.count > 1 else { return nil }
            return args[1].number
        }.first ?? 0
    }
}

/// A haptic (SPEC §10.8). The CSS kinds are `--native-haptic`'s values; `toggleOn`/`toggleOff`/`longPress` are native
/// controls' own (a switch toggling, a long-press opening a context menu or callout). Played through the platform's
/// feedback APIs only, which follow the user's System Haptics / Touch feedback setting (DOM/NNHaptics.swift).
public enum NNHaptic: String, Sendable {
    case light, medium, heavy, soft, rigid, selection, success, warning, error
    case toggleOn = "toggle-on", toggleOff = "toggle-off", longPress = "long-press"

    static let property = "--native-haptic"
    private static let css: Set<NNHaptic> = [.light, .medium, .heavy, .soft, .rigid, .selection, .success, .warning, .error]

    /// The haptic of an activation of an element whose resolved `--native-haptic` is `declared`, with the reason: the
    /// declared kind, nothing for `none`, else (`auto`, unset, an unknown value) the control's own (`automatic`).
    static func decide(_ declared: String?, automatic: NNHaptic?) -> (haptic: NNHaptic?, reason: String) {
        let v = declared?.trimmingCharacters(in: .whitespaces)
        if v == "none" { return (nil, "\(property): none") }
        if let v, let h = NNHaptic(rawValue: v), css.contains(h) { return (h, "\(property): \(v)") }
        let unknown = v.map { $0 == "auto" ? "" : "unknown \(property): \($0); " } ?? ""
        return (automatic, automatic.map { unknown + "automatic: " + $0.rawValue } ?? unknown)
    }
}

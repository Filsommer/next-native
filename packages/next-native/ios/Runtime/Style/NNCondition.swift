// Condition atoms of style entries ("dark", "w>=640", "dark+hover", …; styles.md §3.6) and what they test.

import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// The environment conditions are evaluated against. Width/height are the viewport in pt (== CSS px).
public struct NNStyleEnv: Equatable, Sendable {
    /// The color scheme (`dark` / `light` atoms, a table's dark vars): the system's appearance, or <html>'s theme where
    /// the table themes dark mode there (StyleTable.darkRoot: NNDocument.env).
    public var dark: Bool
    /// The system's appearance (`os-dark` / `os-light` atoms: a real `prefers-color-scheme` condition in a table whose
    /// `dark` follows <html>'s theme, e.g. an appearance setting's "system" tokens; media of `<picture>` sources).
    public var osDark = false
    public var width: Double
    public var height: Double
    public var canHover = false
    public var reduceMotion = false
    public var contrastMore = false
    /// Accessibility "Reduce Transparency": materials become opaque (`reduce-transparency` atom).
    public var reduceTransparency = false
    /// The platform renders Liquid Glass (iOS 26+); materials fall back to blurs without it.
    public var liquidGlass = false
    /// native-glass draws Liquid Glass: iOS 26+ and not under Reduce Transparency, where it is a solid fill
    /// (NNMaterial.decide). The `glass` atom and `<html data-nn-glass>` (the `glass:` variant) test this.
    public var glassDrawn: Bool { liquidGlass && !reduceTransparency }
    /// `env(safe-area-inset-*)`: top, right, bottom, left. Zero unless the route's viewport export has
    /// `viewportFit: 'cover'` (SPEC §10.5): the page is inset by the safe area then, as in Safari.
    public var safeArea: [Double] = [0, 0, 0, 0]
    /// `env(keyboard-inset-height)`: how much of the viewport the software keyboard covers (0 while hidden).
    public var keyboard: Double = 0
    /// How much of an edge-to-edge viewport the keyboard covers or took off it (`resizes-content`): it covers the home
    /// indicator's strip too, so `env(safe-area-inset-bottom)` is `safeArea`'s less this (NNEnvLength.variable; Chrome's
    /// rule, crbug.com/407420295). `safeArea` itself stays: what the sheets decide by.
    public var covered: Double = 0
    /// The user's text size (UIContentSizeCategory's raw value; empty: the default, Large): the size of the iOS text
    /// styles `font: -apple-system-body` and the others ask for (textStyleSize).
    public var textSize = ""
    /// The shell's platform for the `ios`, `android` and `native` atoms (`"ios"`, `"android"`); empty, the web, matches none.
    public var platform = ""
    public var deviceKind = ""
    /// Set only while an element's starting style is resolved (CSS Transitions 2 §3.3, the `starting` atom of
    /// `@starting-style` entries): its before-change style when it had none (NNDocument.startingStyle).
    public var starting = false
    /// The page's supported color schemes (HTML §4.2.5.4 `<meta name="color-scheme">`, Next's viewport `colorScheme`):
    /// what an element whose `color-scheme` is `normal` is rendered in (NNStyleResolver.usesDark), typed as the
    /// converter types the property (`light dark`, `dark`, `light`); "" without the meta. The route's (NNViewport).
    public var pageScheme = ""
    /// Device pixels per CSS px (the screen's scale, Yoga's pixel grid): border and outline widths snap to them
    /// (NNStyleResolver.snapWidth). 1 where no screen is known (tests, golden dumps, SVG files).
    public var scale: Double = 1

    public init(dark: Bool, width: Double, height: Double) {
        self.dark = dark; self.width = width; self.height = height
    }

    /// The point size of WebKit's `-apple-system-<style>` font keyword at a text size (UIFont's preferred font for that
    /// text style, as Safari's); nil for a keyword without one.
    public static func textStyleSize(_ keyword: String, _ textSize: String) -> Double? {
        #if canImport(UIKit)
        let name = keyword.dropFirst("-apple-system-".count).replacingOccurrences(of: "short-", with: "").replacingOccurrences(of: "tall-", with: "")
        if name == "title4" { return 38 } // a private style Safari keeps at 38 px at every text size
        let styles: [String: UIFont.TextStyle] = ["headline": .headline, "body": .body, "subheadline": .subheadline, "footnote": .footnote,
            "caption1": .caption1, "caption2": .caption2, "title0": .largeTitle, "title1": .title1, "title2": .title2, "title3": .title3]
        guard let style = styles[name] else { return nil }
        let key = keyword + "|" + textSize
        if let v = textStyleSizes[key] { return v }
        let traits = UITraitCollection(preferredContentSizeCategory: textSize.isEmpty ? .large : UIContentSizeCategory(rawValue: textSize))
        let v = Double(UIFont.preferredFont(forTextStyle: style, compatibleWith: traits).pointSize)
        textStyleSizes[key] = v
        return v
        #else
        return nil
        #endif
    }
    nonisolated(unsafe) private static var textStyleSizes: [String: Double] = [:]
}

/// Element states that condition atoms can test. `hover` is also set while an element is pressed (styles.md §3.6).
public struct NNElementState: OptionSet, Hashable, Sendable {
    public let rawValue: UInt32
    public init(rawValue: UInt32) { self.rawValue = rawValue }
    public static let hover = NNElementState(rawValue: 1 << 0)
    public static let active = NNElementState(rawValue: 1 << 1)
    public static let focus = NNElementState(rawValue: 1 << 2)
    public static let focusVisible = NNElementState(rawValue: 1 << 3)
    public static let disabled = NNElementState(rawValue: 1 << 4)
    public static let checked = NNElementState(rawValue: 1 << 5)
    public static let focusWithin = NNElementState(rawValue: 1 << 6)
    /// Set only while resolving the `::placeholder` style of a form control.
    public static let placeholder = NNElementState(rawValue: 1 << 7)
    /// Set only while resolving the `::marker` style of a list item.
    public static let marker = NNElementState(rawValue: 1 << 8)
    /// Set only while resolving the element's `::before` / `::after` box (generated content, DOM/NNGeneratedContent):
    /// only entries with that atom apply to it.
    public static let before = NNElementState(rawValue: 1 << 9)
    public static let after = NNElementState(rawValue: 1 << 10)
    /// Set only while resolving the element's `::first-letter` style (NNInlineContent applies it to the first letter).
    public static let firstLetter = NNElementState(rawValue: 1 << 11)
    /// Set only while resolving the element's `::first-line` style (NNInlineContent applies it to the first line).
    public static let firstLine = NNElementState(rawValue: 1 << 12)
    /// Set only while resolving a top-layer element's `::backdrop` box (DOM/NNTopLayer).
    public static let backdrop = NNElementState(rawValue: 1 << 13)
    /// Set only while a drawn control resolves its parts (Forms/NNDrawnControls): a range's track or a progress/meter
    /// bar (`::-webkit-slider-runnable-track`, `::-webkit-progress-bar`…), and its thumb or value.
    public static let controlTrack = NNElementState(rawValue: 1 << 14)
    public static let controlThumb = NNElementState(rawValue: 1 << 15)
    // Form states (Selectors 4 §14). `enabled` and `readOnly` come from the element's props (NNElement.styleState), the
    // others from its control's live value, set by Forms/NNFormStates when they change.
    public static let enabled = NNElementState(rawValue: 1 << 16)
    /// `:read-only`: every element that is not a mutable text field (`:read-write` is its negation).
    public static let readOnly = NNElementState(rawValue: 1 << 17)
    public static let placeholderShown = NNElementState(rawValue: 1 << 18)
    /// A checkbox's `indeterminate` (a JS property), a `<progress>` without a value.
    public static let indeterminate = NNElementState(rawValue: 1 << 19)
    /// Candidates for constraint validation that satisfy their constraints, or not (forms and fieldsets: none of their
    /// fields is invalid); `user-*` once the user changed the value and left the field, or tried to submit its form.
    public static let valid = NNElementState(rawValue: 1 << 20)
    public static let invalid = NNElementState(rawValue: 1 << 21)
    public static let userValid = NNElementState(rawValue: 1 << 22)
    public static let userInvalid = NNElementState(rawValue: 1 << 23)
    /// Set only while resolving a video's `::cue` style (the WebVTT cues it draws: DOM/NNCaptions).
    public static let cue = NNElementState(rawValue: 1 << 24)
    /// `:default` (Selectors 4 §14.3.3): a checkbox / radio checked by default (`defaultChecked`, React's first `checked`),
    /// an option selected by default (`selected`, its select's `defaultValue`), a form's default button (its first submit
    /// button). Set by Forms/NNFormStates.
    public static let isDefault = NNElementState(rawValue: 1 << 25)
    /// `:in-range` / `:out-of-range` (Selectors 4 §14.6): a candidate for constraint validation with range limitations
    /// (`min` / `max` of a number, date or time input; a range input's own), its value inside or outside them.
    public static let inRange = NNElementState(rawValue: 1 << 26)
    public static let outOfRange = NNElementState(rawValue: 1 << 27)
    /// Set only while resolving a details' `::details-content` box (the box its body is laid out in: DOM/NNDetails).
    public static let detailsContent = NNElementState(rawValue: 1 << 28)
    /// The states Forms/NNFormStates sets as values change (it does nothing when the table tests none of them).
    public static let formValues: NNElementState = [.placeholderShown, .indeterminate, .valid, .invalid, .userValid, .userInvalid,
                                                    .inRange, .outOfRange]

    static let byName: [String: NNElementState] = [
        "hover": .hover, "active": .active, "focus": .focus, "focus-visible": .focusVisible,
        "disabled": .disabled, "checked": .checked, "focus-within": .focusWithin, "placeholder": .placeholder,
        "marker": .marker, "enabled": .enabled, "read-only": .readOnly, "placeholder-shown": .placeholderShown,
        "indeterminate": .indeterminate, "valid": .valid, "invalid": .invalid, "user-valid": .userValid, "user-invalid": .userInvalid,
        "default": .isDefault, "in-range": .inRange, "out-of-range": .outOfRange,
    ]
}

/// Which parts of the environment an element's styles depend on (decides what to re-resolve on a change).
public struct NNStyleDependency: OptionSet, Hashable, Sendable {
    public let rawValue: UInt8
    public init(rawValue: UInt8) { self.rawValue = rawValue }
    public static let scheme = NNStyleDependency(rawValue: 1 << 0)
    public static let viewport = NNStyleDependency(rawValue: 1 << 1)
    public static let state = NNStyleDependency(rawValue: 1 << 2)
    public static let accessibility = NNStyleDependency(rawValue: 1 << 3)
    /// Structural pseudo-classes: the element's position among its siblings.
    public static let siblings = NNStyleDependency(rawValue: 1 << 4)
    /// A relation to an ancestor or earlier sibling (group-*, peer-*, `.x > *` with conditions on the parent).
    public static let relatives = NNStyleDependency(rawValue: 1 << 5)
    /// `:has()`: the element's descendants.
    public static let descendants = NNStyleDependency(rawValue: 1 << 6)
    /// `@container` conditions or cq* units: the size of a query container around the element.
    public static let container = NNStyleDependency(rawValue: 1 << 7)
}

/// The query containers around an element, nearest first (`container-type` other than `normal`): what its `@container`
/// conditions and cq* units read. Sizes are content boxes in CSS px, nil until the container was laid out.
public struct NNContainers: Equatable, Sendable {
    public struct Container: Equatable, Sendable {
        public var names: [String]
        /// `container-type: size` (both axes); else `inline-size` (width only).
        public var size: Bool
        public var width: Double?
        public var height: Double?
        /// An anchored query container (`container-type: anchored`, CSS Anchor Positioning 1 §6): the position option its
        /// anchor pass chose (`none`: its own style; the option's words joined by `/`), nil for a size container only.
        public var anchored: String?
        /// Answers size queries (`container-type` inline-size or size).
        public var sized = true

        public init(names: [String], size: Bool, width: Double?, height: Double?, anchored: String? = nil, sized: Bool = true) {
            self.names = names; self.size = size; self.width = width; self.height = height; self.anchored = anchored; self.sized = sized
        }
    }

    public var list: [Container]
    public init(_ list: [Container] = []) { self.list = list }

    /// The container a query of this axis asks: the nearest with that name, else the nearest that can answer it.
    func container(name: String?, height: Bool) -> Container? {
        if let name {
            guard let c = list.first(where: { $0.sized && $0.names.contains(name) }) else { return nil }
            return !height || c.size ? c : nil
        }
        return list.first { $0.sized && (!height || $0.size) }
    }

    /// The anchored query container an `anchored(fallback: …)` query asks: the nearest (with that name).
    func anchoredContainer(name: String?) -> Container? {
        list.first { $0.anchored != nil && (name == nil || $0.names.contains(name!)) }
    }

    /// cq* units: the nearest eligible container's size, else the (small) viewport's.
    func unit(_ unit: String, env: NNStyleEnv) -> Double? {
        let w = container(name: nil, height: false).map { $0.width } ?? env.width
        let h = container(name: nil, height: true).map { $0.height } ?? env.height
        guard let w, let h else { return nil } // a container not laid out yet
        switch unit {
        case "cqw", "cqi": return w
        case "cqh", "cqb": return h
        case "cqmin": return min(w, h)
        case "cqmax": return max(w, h)
        default: return nil
        }
    }
}

enum NNCondAtom: Equatable {
    enum Op { case ge, gt, le, lt, eq }
    case scheme(dark: Bool)
    /// `os-dark` / `os-light`: the system's appearance (NNStyleEnv.osDark).
    case osScheme(dark: Bool)
    case width(Op, Double)
    case height(Op, Double)
    case landscape(Bool)
    case canHover(Bool)
    case reduceMotion(Bool)
    /// `contrast-more` (`prefers-contrast: more`: Increase Contrast) or `contrast-normal` (its negation: Chrome on a phone
    /// matches `no-preference` whenever it does not match `more`).
    case contrastMore(Bool)
    case reduceTransparency(Bool)
    case state(NNElementState)
    /// `!hover` (`:not(:hover)`): the element is not in the state.
    case notState(NNElementState)
    /// `before` / `after`: the entry styles the element's pseudo-element (no dependency: it is resolved with the element).
    case pseudo(NNElementState)
    /// `ios`, `android` (the platform), or `native` (nil: any app).
    case platform(String?)
    case device(String, negate: Bool)
    /// `glass` / `no-glass`: native-glass renders as Liquid Glass (NNStyleEnv.glassDrawn: iOS 26+, not under Reduce
    /// Transparency), the `glass:` variant.
    case glass(Bool)
    /// `starting`: an `@starting-style` entry, applied only to an element's starting style (`NNStyleEnv.starting`).
    case starting
    /// `@container [name] (width|height op N)`: the query container's content box.
    case container(name: String?, height: Bool, Op, Double)
    /// `@container [name] anchored(fallback: <option>)` (`@anchored=…`, `@anchored!=…` for `not`): the option the nearest
    /// anchored query container's anchor pass chose (DOM/NNAnchors).
    case anchored(name: String?, option: String, negate: Bool)
    case never

    static func parse(_ atom: String) -> NNCondAtom {
        switch atom {
        case "dark": return .scheme(dark: true)
        case "light": return .scheme(dark: false)
        case "os-dark": return .osScheme(dark: true)
        case "os-light": return .osScheme(dark: false)
        case "portrait": return .landscape(false)
        case "landscape": return .landscape(true)
        case "can-hover": return .canHover(true)
        case "no-hover": return .canHover(false)
        case "reduce-motion": return .reduceMotion(true)
        case "motion-ok": return .reduceMotion(false)
        case "contrast-more": return .contrastMore(true)
        case "contrast-normal": return .contrastMore(false)
        case "reduce-transparency": return .reduceTransparency(true)
        case "transparency-ok": return .reduceTransparency(false)
        case "ios", "android": return .platform(atom)
        case "native": return .platform(nil)
        case "glass": return .glass(true)
        case "no-glass": return .glass(false)
        case "starting": return .starting
        case "before": return .pseudo(.before)
        case "after": return .pseudo(.after)
        case "first-letter": return .pseudo(.firstLetter)
        case "first-line": return .pseudo(.firstLine)
        case "backdrop": return .pseudo(.backdrop)
        case "cue": return .pseudo(.cue)
        case "details-content": return .pseudo(.detailsContent)
        case "control-track": return .pseudo(.controlTrack)
        case "control-thumb": return .pseudo(.controlThumb)
        // ::marker: a pseudo-element of its own (its entries only, inheriting from the list item; DOM/NNListMarker)
        case "marker": return .pseudo(.marker)
        default: break
        }
        if atom.hasPrefix("device-") { return .device(String(atom.dropFirst(7)), negate: false) }
        if atom.hasPrefix("no-device-") { return .device(String(atom.dropFirst(10)), negate: true) }
        if atom.hasPrefix("@") { // `@w>=384`, `@card:h<480`
            var rest = atom.dropFirst()
            var name: String?
            if let colon = rest.firstIndex(of: ":") { name = String(rest[..<colon]); rest = rest[rest.index(after: colon)...] }
            if rest.hasPrefix("anchored!=") { return .anchored(name: name, option: String(rest.dropFirst(10)), negate: true) }
            if rest.hasPrefix("anchored=") { return .anchored(name: name, option: String(rest.dropFirst(9)), negate: false) }
            guard let dim = rest.first, dim == "w" || dim == "h" else { return .never }
            rest = rest.dropFirst()
            for (sym, op) in [(">=", Op.ge), ("<=", .le), (">", .gt), ("<", .lt), ("=", .eq)] where rest.hasPrefix(sym) {
                guard let n = Double(rest.dropFirst(sym.count)) else { return .never }
                return .container(name: name, height: dim == "h", op, n)
            }
            return .never
        }
        if let first = atom.first, first == "w" || first == "h" {
            let rest = atom.dropFirst()
            for (sym, op) in [(">=", Op.ge), ("<=", .le), (">", .gt), ("<", .lt), ("=", .eq)] where rest.hasPrefix(sym) {
                guard let n = Double(rest.dropFirst(sym.count)) else { return .never }
                return first == "w" ? .width(op, n) : .height(op, n)
            }
        }
        if let s = NNElementState.byName[atom] { return .state(s) }
        if atom.hasPrefix("!"), let s = NNElementState.byName[String(atom.dropFirst())] { return .notState(s) }
        return .never // unknown atoms never match
    }

    var dependency: NNStyleDependency {
        switch self {
        case .scheme, .osScheme: return .scheme
        case .width, .height, .landscape, .device: return .viewport
        case .state, .notState: return .state
        case .canHover, .reduceMotion, .contrastMore, .reduceTransparency, .glass: return .accessibility
        case .container, .anchored: return .container
        case .platform, .pseudo, .starting, .never: return [] // the platform never changes; pseudo-elements restyle with their element
        }
    }

    func matches(_ env: NNStyleEnv, _ state: NNElementState, _ containers: NNContainers? = nil) -> Bool {
        switch self {
        case .container(let name, let height, let op, let n):
            // no such container, or not laid out yet: the query is unknown, which is false
            guard let c = containers?.container(name: name, height: height), let v = height ? c.height : c.width else { return false }
            return Self.compare(v, op, n)
        case .anchored(let name, let option, let negate):
            // no anchored container around: unknown, which is false (`not` of it too)
            guard let c = containers?.anchoredContainer(name: name), let chosen = c.anchored else { return false }
            return (chosen == option) != negate
        case .scheme(let dark): return env.dark == dark
        case .osScheme(let dark): return env.osDark == dark
        case .width(let op, let n): return Self.compare(env.width, op, n)
        case .height(let op, let n): return Self.compare(env.height, op, n)
        case .landscape(let l): return (env.width > env.height) == l
        case .canHover(let h): return env.canHover == h
        case .reduceMotion(let r): return env.reduceMotion == r
        case .contrastMore(let m): return env.contrastMore == m
        case .reduceTransparency(let r): return env.reduceTransparency == r
        case .state(let s), .pseudo(let s): return state.contains(s)
        case .notState(let s): return !state.contains(s)
        case .device(let kind, let negate): return (env.deviceKind == kind) != negate
        case .platform(let p): return p.map { env.platform == $0 } ?? !env.platform.isEmpty
        case .glass(let g): return env.glassDrawn == g
        case .starting: return env.starting
        case .never: return false
        }
    }

    private static func compare(_ v: Double, _ op: Op, _ n: Double) -> Bool {
        switch op {
        case .ge: return v >= n
        case .gt: return v > n
        case .le: return v <= n
        case .lt: return v < n
        case .eq: return v == n
        }
    }
}

/// A parsed condition key: all atoms must match ("" = always).
struct NNCondition {
    /// As written in the table (`dark+hover`); the dev inspector shows it.
    let key: String
    let atoms: [NNCondAtom]
    let dependency: NNStyleDependency
    /// The pseudo-element the entry styles (`.before`, `.after`), empty for the element itself.
    let pseudo: NNElementState
    /// An `@starting-style` entry (the `starting` atom).
    let starting: Bool

    init(_ key: String) {
        self.key = key
        atoms = key.isEmpty ? [] : key.split(separator: "+").map { NNCondAtom.parse(String($0)) }
        dependency = atoms.reduce(into: []) { $0.formUnion($1.dependency) }
        pseudo = atoms.reduce(into: []) { if case .pseudo(let s) = $1 { $0.formUnion(s) } }
        starting = atoms.contains(.starting)
    }

    func matches(_ env: NNStyleEnv, _ state: NNElementState, _ containers: NNContainers? = nil) -> Bool {
        atoms.allSatisfy { $0.matches(env, state, containers) }
    }
}

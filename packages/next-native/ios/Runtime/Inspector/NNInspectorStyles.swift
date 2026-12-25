#if DEBUG
// The inspector's Styles and Computed panes and the box model (SPEC §13). Rules are the style table's entries for an
// element, found exactly as the resolver finds them (`*`, tag, `:root`, each class, the parent's `> *` rules) and
// listed highest precedence first, as Chrome does: inline style, then entries by cascade order. Each says whether it
// applies now (its condition atoms and structural selector against the element) and why not; a declaration is struck
// through when a later applying entry (or the inline style) sets the same property. Selectors, at-rules and the CSS
// location come from the companion's side table (`/__nn/styles-debug.json`, the converter's `debug`); without it they
// are rebuilt from the class and the condition.

import UIKit
import yoga

/// Cascade order → where the rule came from (the converter's `StyleDebug`).
struct NNStyleDebug {
    struct Rule { var selector: String; var at: [String]; var location: String }
    var rules: [Int: Rule]

    init?(json: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any], let rules = o["rules"] as? [String: [Any]] else { return nil }
        self.rules = [:]
        for (k, v) in rules {
            guard let order = Int(k), v.count >= 3 else { continue }
            self.rules[order] = Rule(selector: v[0] as? String ?? "", at: v[1] as? [String] ?? [], location: v[2] as? String ?? "")
        }
    }
}

@MainActor
enum NNInspectorStyles {
    struct Decl {
        var name: String
        var value: String
        var overridden = false
        var json: [String: Any] { overridden ? ["name": name, "value": value, "overridden": true] : ["name": name, "value": value] }
    }

    struct Rule {
        var selector: String
        /// Enclosing at-rules, outermost first (`@layer utilities`, `@media (prefers-color-scheme: dark)`).
        var at: [String] = []
        /// `<sheet>:<line>:<column>` (sheet: the CSS chunk's URL path).
        var location: String?
        /// `regular`, `user-agent` or `inline` (element.style).
        var origin = "regular"
        /// Condition atoms as the style table writes them (`dark+w>=640`), "" for none.
        var condition = ""
        var matched = true
        /// Why it does not apply now (`dark: light mode`).
        var why: String?
        var decls: [Decl] = []
        var order = Int.max

        var json: [String: Any] {
            var o: [String: Any] = ["selector": selector, "origin": origin, "matched": matched, "declarations": decls.map(\.json)]
            if !at.isEmpty { o["at"] = at }
            if let location { o["location"] = location }
            if !condition.isEmpty { o["condition"] = condition }
            if let why { o["why"] = why }
            if order != .max { o["order"] = order }
            return o
        }
    }

    /// The element's rules, highest precedence first; unmatched rules are included (`matched: false`).
    static func rules(for el: NNElement, in document: NNDocument, debug: NNStyleDebug?) -> [Rule] {
        guard !el.isText else { return [] }
        let table = document.styles, env = document.env, state = el.styleState
        var sources: [(key: NNStyleTable.Key, selector: String)] = [(.tag("*"), "*"), (.tag(el.tag), el.tag)]
        if el.tag == "html" { sources.append((.tag(":root"), ":root")) }
        for c in el.className.split(whereSeparator: \.isWhitespace) { sources.append((.class(String(c)), "." + cssEscape(String(c)))) }
        for c in (el.styleParentElement?.className ?? "").split(whereSeparator: \.isWhitespace) {
            sources.append((.children(String(c)), "." + cssEscape(String(c)) + " > *"))
        }
        for c in el.ancestorClasses { sources.append((.descendants(c), "." + cssEscape(c) + " *")) }
        var found: [(entry: NNStyleEntry, selector: String, position: Int)] = []
        // `::placeholder` rules style a text field's placeholder (Chrome lists them apart, for fields only)
        let field = el.tag == "input" || el.tag == "textarea"
        for source in sources {
            for entry in table.entries(source.key) where field || !entry.condition.key.split(separator: "+").contains("placeholder") {
                found.append((entry, source.selector, found.count))
            }
        }
        // the resolver's order: by cascade order, table order among equals (light/dark halves of one rule)
        found.sort { $0.entry.order != $1.entry.order ? $0.entry.order < $1.entry.order : $0.position < $1.position }

        var rules: [Rule] = found.map { item in
            let e = item.entry
            var rule = Rule(selector: item.selector, condition: e.condition.key, order: e.order)
            if let d = debug?.rules[e.order] {
                if !d.selector.isEmpty { rule.selector = d.selector }
                rule.at = d.at
                rule.location = d.location
                if d.location.hasPrefix("ua.css") { rule.origin = "user-agent" }
            } else {
                rule.selector += pseudoClasses(e.condition.key)
                rule.at = mediaQueries(e.condition.key)
                if e.selector != nil { rule.selector += " (+ structural selector)" }
            }
            let containers = el.parent?.childContainers
            let failing = zip(e.condition.key.split(separator: "+"), e.condition.atoms).filter { !$0.1.matches(env, state, containers) }
            if let selector = e.selector, !selector.matches(el) {
                rule.matched = false
                rule.why = "selector does not match"
            }
            if !failing.isEmpty {
                rule.matched = false
                rule.why = failing.map { "\($0.0): \(reason($0.1, env: env, containers: containers))" }.joined(separator: ", ")
                // a rule whose var()s resolve differently per color scheme is two entries (styles.md: the converter
                // splits it); its CSS has no prefers-color-scheme condition
                if debug != nil, !rule.at.contains(where: { $0.contains("prefers-color-scheme") }),
                   failing.allSatisfy({ if case .scheme = $0.1 { return true }; return false }) {
                    rule.why! += " (the \(failing[0].0)-mode values of the rule's var()s)"
                }
            }
            rule.decls = e.decls.map { Decl(name: cssName($0.prop), value: cssValue($0.value, $0.prop)) }
                + e.vars.map { Decl(name: $0.name, value: $0.value) } + e.native.map { Decl(name: $0.name, value: $0.value) }
            return rule
        }
        if !el.inlineDecls.isEmpty || !el.inlineNative.isEmpty {
            var inline = Rule(selector: "element.style", origin: "inline")
            inline.decls = el.inlineDecls.map { Decl(name: cssName($0.prop), value: cssValue($0.value, $0.prop)) }
                + el.inlineNative.sorted { $0.key < $1.key }.map { Decl(name: $0.key, value: $0.value) }
            rules.append(inline)
        }
        // struck through: a later applying rule (or a later declaration of the same rule) sets the property
        var seen: Set<String> = []
        for r in rules.indices.reversed() where rules[r].matched {
            for d in rules[r].decls.indices.reversed() {
                rules[r].decls[d].overridden = !seen.insert(rules[r].decls[d].name).inserted
            }
        }
        for r in rules.indices { rules[r].decls = collapse(rules[r].decls) }
        return rules.reversed()
    }

    /// Chrome's "Inherited from …": the applying rules of each ancestor that set inherited properties (only those).
    static func inherited(for el: NNElement, in document: NNDocument, debug: NNStyleDebug?) -> [(element: NNElement, rules: [Rule])] {
        let names = Set(NNProp.allCases.filter { document.styles.inherited[$0.rawValue] }.map(cssName))
        var out: [(NNElement, [Rule])] = []
        var ancestor = el.parent
        while let a = ancestor {
            defer { ancestor = a.parent }
            guard !NNElement.wrapperTags.contains(a.tag) else { continue }
            let rules = Self.rules(for: a, in: document, debug: debug).compactMap { r -> Rule? in
                guard r.matched else { return nil }
                var r = r
                r.decls = r.decls.filter { names.contains($0.name) || $0.name.hasPrefix("--") }
                return r.decls.isEmpty ? nil : r
            }
            if !rules.isEmpty { out.append((a, rules)) }
        }
        return out
    }

    /// Every computed value, as CSS text (`color: #0a0a0a`), in property order.
    static func computed(_ el: NNElement) -> [(name: String, value: String)] {
        guard let style = el.cascadeStyle else { return [] } // (the cascade's: DOM/NNAutoRatio)
        var out = NNProp.allCases.filter { $0 != .colorFilter }.map { (cssName($0), cssValue(style[$0], $0)) }
        for (k, v) in style.native.sorted(by: { $0.key < $1.key }) { out.append((k, v)) }
        return out
    }

    /// CSS initial values as `computed` formats them (the panel lists what differs).
    static let initialValues: [String: String] = Dictionary(uniqueKeysWithValues: NNProp.allCases.filter { $0 != .colorFilter }.map {
        (cssName($0), cssValue(NNProp.initial[$0.rawValue], $0))
    })

    // MARK: - Box model

    struct BoxModel {
        /// Window points, from the outside in.
        var margin, border, padding, content: CGRect
        /// top, right, bottom, left
        var margins, borders, paddings: [CGFloat]

        var json: [String: Any] {
            let r = { (rect: CGRect) in [rect.minX, rect.minY, rect.width, rect.height].map { ($0 * 10).rounded() / 10 } }
            let e = { (edges: [CGFloat]) in edges.map { ($0 * 10).rounded() / 10 } }
            return ["margin": r(margin), "border": r(border), "padding": r(padding), "content": r(content),
                    "margins": e(margins), "borders": e(borders), "paddings": e(paddings)]
        }
    }

    /// Yoga's layout of the element's box (border box from its view); inline elements: their line pieces, content only.
    static func boxModel(_ el: NNElement, in document: NNDocument) -> BoxModel? {
        if let box = el.box, box.view.window != nil {
            let edges = { (get: (YGNodeRef, YGEdge) -> Float) in
                [YGEdge.top, .right, .bottom, .left].map { CGFloat(get(box.yoga, $0)) }
            }
            let m = edges(YGNodeLayoutGetMargin), b = edges(YGNodeLayoutGetBorder), p = edges(YGNodeLayoutGetPadding)
            let border = box.view.convert(box.view.bounds, to: nil)
            let inset = { (r: CGRect, e: [CGFloat]) in CGRect(x: r.minX + e[3], y: r.minY + e[0], width: max(0, r.width - e[1] - e[3]), height: max(0, r.height - e[0] - e[2])) }
            let padding = inset(border, b)
            return BoxModel(margin: inset(border, m.map { -$0 }), border: border, padding: padding, content: inset(padding, p),
                            margins: m, borders: b, paddings: p)
        }
        let rects = document.frames(of: el).map { document.view.convert($0, to: nil) }
        guard let first = rects.first else { return nil }
        let r = rects.dropFirst().reduce(first) { $0.union($1) }
        return BoxModel(margin: r, border: r, padding: r, content: r, margins: [0, 0, 0, 0], borders: [0, 0, 0, 0], paddings: [0, 0, 0, 0])
    }

    // MARK: - CSS text

    static func cssName(_ p: NNProp) -> String {
        switch p {
        case .numberOfLines: return "-webkit-line-clamp"
        case .borderSpacingX: return "border-spacing (x)"
        case .borderSpacingY: return "border-spacing (y)"
        default: return kebab(p.name)
        }
    }

    /// `backgroundColor` → `background-color`
    static func kebab(_ s: String) -> String {
        s.reduce(into: "") { out, c in if c.isUppercase { out += "-" + c.lowercased() } else { out.append(c) } }
    }

    private static let unitless: Set<NNProp> = [.opacity, .flexGrow, .flexShrink, .zIndex, .order, .fontWeight, .aspectRatio, .numberOfLines,
                                                 .animationIterationCount, .gridColumnStart, .gridColumnEnd, .gridRowStart, .gridRowEnd]
    private static let seconds: Set<NNProp> = [.transitionDuration, .transitionDelay, .animationDuration, .animationDelay]

    static func cssValue(_ v: NNStyleValue, _ p: NNProp?) -> String {
        // the table keeps transitioned properties camelCased and easings as their four control points
        if p == .transitionProperty {
            return cssValue(v, nil).split(separator: ",").map { kebab($0.trimmingCharacters(in: .whitespaces)) }.joined(separator: ", ")
        }
        if p == .transitionTimingFunction || p == .animationTimingFunction, case .list(let items) = v {
            let points = items.compactMap(\.number)
            if points.count == 4, points.count == items.count { return "cubic-bezier(\(points.map(number).joined(separator: ", ")))" }
            return items.map { cssValue($0, p) }.joined(separator: ", ")
        }
        switch v {
        case .number(let n):
            if let p, seconds.contains(p) { return number(n) + "s" }
            if let p, unitless.contains(p) { return number(n) }
            return n == 0 && p != .lineHeight ? "0" : number(n) + "px"
        case .percent(let n): return number(n) + "%"
        case .em(let n): return number(n) + "em"
        case .rem(let n): return number(n) + "rem"
        case .viewport(let n, let height): return number(n) + (height ? "vh" : "vw")
        case .multiplier(let n): return number(n)
        case .color(let c): return color(c)
        case .keyword(let k): return k
        case .list(let items):
            let separator = p == .transformOrigin || p == .fontFamily || p == .aspectRatio ? " " : ", " // (`auto 1.778`: NNAutoRatio)
            return items.isEmpty ? "none" : items.map { cssValue($0, p) }.joined(separator: separator)
        case .object(let o): return "{" + o.sorted { $0.key < $1.key }.map { "\($0.key): \(cssValue($0.value, nil))" }.joined(separator: "; ") + "}"
        case .template(let t): return t
        }
    }

    static func color(_ c: NNColor) -> String {
        if c.displayP3 { return "color(display-p3 \(number(c.r)) \(number(c.g)) \(number(c.b))" + (c.a < 1 ? " / \(number(c.a)))" : ")") }
        let byte = { (v: Double) in Int((v * 255).rounded()) }
        if c.a >= 1 { return String(format: "#%02x%02x%02x", byte(c.r), byte(c.g), byte(c.b)) }
        return "rgb(\(byte(c.r)) \(byte(c.g)) \(byte(c.b)) / \(number(c.a)))"
    }

    private static func number(_ n: Double) -> String {
        n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(format: "%g", (n * 1000).rounded() / 1000)
    }

    /// Four equal sides of a shorthand (as Tailwind writes `p-4`) become the shorthand again.
    private static let shorthands: [(name: String, longhands: [String])] = [
        ("margin", ["margin-top", "margin-right", "margin-bottom", "margin-left"]),
        ("padding", ["padding-top", "padding-right", "padding-bottom", "padding-left"]),
        ("border-width", ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]),
        ("border-color", ["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"]),
        ("border-radius", ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"]),
        ("gap", ["row-gap", "column-gap"]),
        ("overflow", ["overflow-x", "overflow-y"]),
    ]

    private static func collapse(_ decls: [Decl]) -> [Decl] {
        var out: [Decl] = []
        var i = 0
        outer: while i < decls.count {
            for (name, longhands) in shorthands where decls[i].name == longhands[0] && i + longhands.count <= decls.count {
                let run = decls[i..<i + longhands.count]
                if run.map(\.name) == longhands, Set(run.map(\.value)).count == 1, Set(run.map(\.overridden)).count == 1 {
                    out.append(Decl(name: name, value: decls[i].value, overridden: decls[i].overridden))
                    i += longhands.count
                    continue outer
                }
            }
            out.append(decls[i])
            i += 1
        }
        return out
    }

    // MARK: - Conditions

    /// A class name as a CSS selector (`sm:flex` → `sm\:flex`).
    static func cssEscape(_ s: String) -> String {
        s.reduce(into: "") { out, c in
            if c.isLetter || c.isNumber || c == "-" || c == "_" { out.append(c) } else { out += "\\" + String(c) }
        }
    }

    private static func pseudoClasses(_ key: String) -> String {
        key.split(separator: "+").compactMap { atom -> String? in
            switch atom {
            case "placeholder": return "::placeholder"
            case "marker": return "::marker"
            case "hover", "active", "focus", "focus-visible", "focus-within", "disabled", "checked": return ":" + atom
            default: return nil
            }
        }.joined()
    }

    private static func mediaQueries(_ key: String) -> [String] {
        key.split(separator: "+").compactMap { atom -> String? in
            switch atom {
            case "dark", "light": return "@media (prefers-color-scheme: \(atom))"
            case "os-dark", "os-light": return "@media (prefers-color-scheme: \(atom.dropFirst(3)))"
            case "can-hover": return "@media (hover: hover)"
            case "no-hover": return "@media (hover: none)"
            case "reduce-motion": return "@media (prefers-reduced-motion: reduce)"
            case "motion-ok": return "@media (prefers-reduced-motion: no-preference)"
            case "contrast-more": return "@media (prefers-contrast: more)"
            case "contrast-normal": return "@media (prefers-contrast: no-preference)"
            case "reduce-transparency": return "@media (prefers-reduced-transparency: reduce)"
            case "portrait", "landscape": return "@media (orientation: \(atom))"
            case "starting": return "@starting-style"
            default:
                if atom.hasPrefix("@") { // container queries: `@w>=384`, `@card:h<480`
                    let body = atom.dropFirst()
                    let name = body.contains(":") ? String(body.prefix { $0 != ":" }) + " " : ""
                    let rest = body.contains(":") ? body.drop { $0 != ":" }.dropFirst() : body
                    guard let first = rest.first else { return nil }
                    let op = rest.dropFirst().prefix { "<>=".contains($0) }
                    return "@container \(name)(\(first == "w" ? "width" : "height") \(op) \(rest.dropFirst(op.count + 1))px)"
                }
                guard let first = atom.first, first == "w" || first == "h", atom.count > 2 else { return nil }
                let rest = atom.dropFirst()
                let op = rest.prefix { "<>=".contains($0) }
                return "@media (\(first == "w" ? "width" : "height") \(op) \(rest.dropFirst(op.count))px)"
            }
        }
    }

    private static func reason(_ atom: NNCondAtom, env: NNStyleEnv, containers: NNContainers?) -> String {
        switch atom {
        case .container(let name, let height, _, _):
            guard let c = containers?.container(name: name, height: height) else {
                return name.map { "no container named \($0)" } ?? (height ? "no size container" : "no query container")
            }
            guard let v = height ? c.height : c.width else { return "container not laid out yet" }
            return "container \(number(v)) \(height ? "tall" : "wide")"
        case .anchored(let name, _, _):
            guard let c = containers?.anchoredContainer(name: name) else { return name.map { "no anchored container named \($0)" } ?? "no anchored container" }
            return "position option \(c.anchored ?? "none")"
        case .scheme: return env.dark ? "dark mode" : "light mode"
        case .osScheme: return env.osDark ? "the system in dark mode" : "the system in light mode"
        case .width: return "viewport \(number(env.width)) wide"
        case .height: return "viewport \(number(env.height)) tall"
        case .landscape: return env.width > env.height ? "landscape" : "portrait"
        case .canHover: return env.canHover ? "can hover" : "touch screen"
        case .reduceMotion: return env.reduceMotion ? "Reduce Motion on" : "Reduce Motion off"
        case .contrastMore: return env.contrastMore ? "Increase Contrast on" : "Increase Contrast off"
        case .reduceTransparency: return env.reduceTransparency ? "Reduce Transparency on" : "Reduce Transparency off"
        case .state, .notState: return "element state"
        case .pseudo(let p): return p == .before ? "::before" : p == .detailsContent ? "::details-content" : "::after"
        case .device: return "device \(env.deviceKind)"
        case .platform: return env.platform.isEmpty ? "not in the app" : "platform \(env.platform)"
        case .glass: return env.glassDrawn ? "Liquid Glass drawn" : env.liquidGlass ? "no Liquid Glass (Reduce Transparency)" : "no Liquid Glass"
        case .starting: return "only its starting style (@starting-style)"
        case .never: return "not supported natively"
        }
    }
}
#endif

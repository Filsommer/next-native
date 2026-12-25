// Chrome conformance of the properties phase 4 added, on every element of /styles-lab (light and dark): the fixtures
// are recorded by (getComputedStyle, animations cancelled, colors
// normalized to sRGB rgba) together with the page's style table (styles-lab.json). Elements are resolved through a
// test DOM so that structural selectors (space-y, divide, odd/last, group/peer, data/aria, has) take part.

import Foundation

final class LabNode: NNStyleNode {
    let styleTag: String
    let classes: [String]
    let attrs: [String: String]
    weak var parent: LabNode?
    var children: [LabNode] = []
    let expected: [String: String]
    let hidden: Bool
    /// Interaction state (a press sets hover + active on the element and its ancestors, like NNDocument.setPressed).
    var state: NNElementState = []

    init(_ json: [String: Any]) {
        styleTag = json["tag"] as! String
        classes = json["cls"] as! [String]
        attrs = json["attrs"] as? [String: String] ?? [:]
        expected = json["expected"] as! [String: String]
        hidden = json["hidden"] as? Bool ?? false
        children = (json["children"] as! [[String: Any]]).map(LabNode.init)
        children.forEach { $0.parent = self }
    }

    func hasClass(_ name: String) -> Bool { classes.contains(name) }
    func styleAttribute(_ name: String) -> String? { attrs[name] }
    var styleState: NNElementState { state.union(attrs["disabled"] != nil ? .disabled : []) }
    var styleParent: NNStyleNode? { parent }
    var styleChildren: [NNStyleNode] { children }
}

/// Returns (values compared, failures).
func labConformance(_ dir: URL) throws -> (Int, [String]) {
    let table = try NNStyleTable(json: Data(contentsOf: dir.appendingPathComponent("styles-lab.json")))
    var checked = 0
    var failures: [String] = []
    for name in ["light", "dark", "hover-group", "press-rotate", "hover-scale"] {
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("styles-lab-\(name).json"))) as! [String: Any]
        let scheme = name
        let env = NNStyleEnv(dark: name == "dark", width: 402, height: 874)
        let root = LabNode(fixture["tree"] as! [String: Any])
        if let target = fixture["target"] as? [Int] {
            var node = root
            for i in target { node = node.children[i] }
            var e: LabNode? = node
            while let cur = e { cur.state = fixture["press"] as? Bool == true ? [.hover, .active] : [.hover]; e = cur.parent }
        }
        func walk(_ n: LabNode, parent: NNComputedStyle?, path: String) {
            let rules = table.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                                    parentClassName: n.parent?.classes.joined(separator: " ") ?? "")
            let inline = n.hidden ? [NNDecl(prop: .display, value: .keyword("none"))] : []
            let c = NNStyleResolver.compute(rules, inline: inline, table: table, env: env, state: n.styleState, node: n, parent: parent)
            for (prop, theirs) in n.expected.sorted(by: { $0.key < $1.key }) {
                guard let ok = labCompare(prop, c, theirs, n.expected) else { continue }
                checked += 1
                if !ok { failures.append("[lab \(scheme)] \(path) .\(n.classes.prefix(4).joined(separator: ".")) \(prop): ours=\(labDescribe(prop, c)) chrome=\(theirs)") }
            }
            for (i, child) in n.children.enumerated() { walk(child, parent: c, path: "\(path)>\(child.styleTag)[\(i)]") }
        }
        walk(root, parent: nil, path: "html")
    }
    return (checked, failures)
}

// MARK: - Comparison (nil = not compared; `px` comes from main.swift)


/// "rgba(r, g, b, a)" → [r, g, b, a] in 0…255.
private func rgba(_ s: String) -> [Double]? {
    let n = s.drop { $0 != "(" }.dropFirst().prefix { $0 != ")" }.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
    return n.count == 4 ? [n[0], n[1], n[2], n[3] * 255] : nil
}

/// Our color as Chrome's canvas reports it: sRGB (P3 colors converted and clipped), 8 bit.
private func srgb(_ c: NNColor) -> [Double] {
    var x = c
    if c.displayP3 {
        let l = c.linearSRGB
        func gamma(_ v: Double) -> Double { let v = min(max(v, 0), 1); return v > 0.0031308 ? 1.055 * pow(v, 1 / 2.4) - 0.055 : 12.92 * v }
        x = NNColor(r: gamma(l.0), g: gamma(l.1), b: gamma(l.2), a: c.a)
    }
    return [x.r, x.g, x.b, x.a].map { ($0 * 255).rounded() }
}

/// Compared premultiplied: the canvas round-trips translucent colors through 8-bit premultiplied pixels.
private func sameColor(_ ours: NNColor?, _ theirs: String) -> Bool {
    guard let t = rgba(theirs) else { return false }
    let o = ours.map(srgb) ?? [0, 0, 0, 0]
    let premultiplied = { (c: [Double]) in c.prefix(3).map { $0 * c[3] / 255 } + [c[3]] }
    return zip(premultiplied(o), premultiplied(t)).allSatisfy { abs($0 - $1) <= 3 }
}

/// Splits at top-level commas (colors contain commas inside parentheses).
private func topLevel(_ s: String, _ sep: Character = ",") -> [String] {
    var out: [String] = [], cur = "", depth = 0
    for ch in s {
        if ch == "(" { depth += 1 } else if ch == ")" { depth -= 1 }
        if ch == sep && depth == 0 { out.append(cur.trimmingCharacters(in: .whitespaces)); cur = "" } else { cur.append(ch) }
    }
    if !cur.trimmingCharacters(in: .whitespaces).isEmpty { out.append(cur.trimmingCharacters(in: .whitespaces)) }
    return out
}

/// Chrome shadow list → (color, numbers, inset), without the no-op ones Tailwind composes.
private func shadows(_ s: String) -> [(String, [Double], Bool)] {
    guard s != "none" else { return [] }
    return topLevel(s).compactMap { item in
        let color = item.range(of: #"rgba?\([^)]*\)"#, options: .regularExpression).map { String(item[$0]) } ?? "rgba(0, 0, 0, 1)"
        let rest = item.replacingOccurrences(of: color, with: "")
        let nums = rest.split(separator: " ").compactMap { px(String($0)) }
        let a = rgba(color)?[3] ?? 0
        if a == 0 || nums.allSatisfy({ $0 == 0 }) { return nil }
        return (color, nums, item.contains("inset"))
    }
}

private func timing(_ s: String) -> NNTimingFunction {
    if s.hasPrefix("cubic-bezier(") {
        let n = s.dropFirst(13).dropLast().split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        if n.count == 4 { return .cubic(n[0], n[1], n[2], n[3]) }
    }
    if s.hasPrefix("steps(") { return NNTimingFunction(.list([.keyword("steps"), .number(Double(s.dropFirst(6).prefix { $0.isNumber }) ?? 1)])) }
    return NNTimingFunction(.keyword(s))
}

private func near(_ a: Double?, _ b: Double?, _ tolerance: Double = 0.01) -> Bool {
    guard let a, let b else { return a == nil && b == nil }
    return abs(a - b) <= tolerance
}

/// Our transform list as a 2D matrix (a, b, c, d, e, f); nil when it uses percentages (box-size dependent).
private func matrix(_ list: [NNStyleValue]) -> [Double]? {
    var m = [1.0, 0, 0, 1, 0, 0]
    func then(_ t: [Double]) { // m = m × t (CSS: left to right)
        m = [m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3],
             m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5]]
    }
    for f in list {
        guard let p = f.list, let name = p.first?.keyword else { return nil }
        let v = p.dropFirst().map { $0.number }
        if v.contains(where: { $0 == nil }) { return nil }
        let n = v.map { $0! }
        switch name {
        case "translate": then([1, 0, 0, 1, n[0], n[1]])
        case "rotate": let r = n[0] * .pi / 180; then([cos(r), sin(r), -sin(r), cos(r), 0, 0])
        case "scale": then([n[0], 0, 0, n[1], 0, 0])
        case "skew": then([1, tan(n[1] * .pi / 180), tan(n[0] * .pi / 180), 1, 0, 0])
        case "matrix": then(n)
        default: return nil
        }
    }
    return m
}

private func filters(_ v: NNStyleValue) -> String {
    let list = v.list ?? []
    if list.isEmpty { return "none" }
    return list.map { f -> String in
        let p = f.list ?? []
        let name = p.first?.keyword ?? "?"
        let n = p.dropFirst().compactMap(\.number)
        switch name {
        case "blur": return "blur(\(fmt(n.first ?? 0))px)"
        case "hue-rotate": return "hue-rotate(\(fmt(n.first ?? 0))deg)"
        case "drop-shadow":
            let c = p.count > 4 ? p[4].color.map(srgb) ?? [] : []
            return "drop-shadow(rgba(\(c.prefix(3).map(fmt).joined(separator: ", ")), \(fmt((c.last ?? 0) / 255))) \(n.prefix(3).map { "\(fmt($0))px" }.joined(separator: " ")))"
        default: return "\(name)(\(fmt(n.first ?? 1)))"
        }
    }.joined(separator: " ")
}

private func fmt(_ d: Double) -> String { d == d.rounded() ? String(Int(d)) : String(format: "%g", (d * 1000).rounded() / 1000) }

func labDescribe(_ prop: String, _ c: NNComputedStyle) -> String {
    switch prop {
    case "transform": return "\(c[.transform])"
    case "filter": return filters(c[.filter])
    case "backdropFilter": return filters(c[.backdropFilter])
    default:
        let p = NNProp.byName[prop]?.first ?? NNProp.byName[prop == "webkitLineClamp" ? "numberOfLines" : prop]?.first
        return p.map { "\(c[$0])" } ?? "?"
    }
}

func labCompare(_ prop: String, _ c: NNComputedStyle, _ theirs: String, _ all: [String: String]) -> Bool? {
    func kw(_ p: NNProp) -> String { c[p].keyword ?? c[p].number.map(fmt) ?? "\(c[p])" }
    switch prop {
    case "display":
        guard c.display != "none" || theirs == "none" else { return false }
        return kw(.display) == (theirs == "list-item" || theirs == "flow-root" ? "block" : theirs) // line-clamp: flow-root
    case "position", "visibility", "textOverflow", "outlineStyle":
        if prop == "outlineStyle", theirs == "none" { return nil }
        return kw(NNProp.byName[prop]![0]) == theirs
    case "whiteSpace": return kw(.whiteSpace) == theirs
    case "zIndex": return theirs == "auto" ? c[.zIndex].number == nil : c[.zIndex].number == Double(theirs)
    case "overflowX", "overflowY":
        // CSS: `visible` next to a clipping/scrolling axis computes to `auto`
        let mine = kw(prop == "overflowX" ? .overflowX : .overflowY), other = kw(prop == "overflowX" ? .overflowY : .overflowX)
        return (mine == "visible" && other != "visible" && other != "clip" ? "auto" : mine) == theirs
    case "aspectRatio":
        if theirs == "auto" { return c[.aspectRatio].number == nil }
        let parts = theirs.split(separator: "/").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        return parts.count == 2 && near(c[.aspectRatio].number, parts[0] / parts[1], 0.001)
    case "marginTop", "marginBottom", "borderTopWidth", "borderBottomWidth", "outlineOffset":
        if prop == "outlineOffset", all["outlineStyle"] == "none" { return nil }
        return near(c[NNProp.byName[prop]![0]].number, px(theirs))
    case "outlineWidth":
        return all["outlineStyle"] == "none" ? nil : near(c[.outlineWidth].number, px(theirs))
    case "outlineColor":
        return all["outlineStyle"] == "none" ? nil : sameColor(c[.outlineColor].color, theirs)
    case "borderTopLeftRadius":
        let o = c[.borderTopLeftRadius].number ?? 0, t = px(theirs) ?? -1
        return o >= 1e6 ? t >= 1e6 : near(o, t)
    case "borderTopColor": return c[.borderTopWidth].number == 0 ? nil : sameColor(c[.borderTopColor].color, theirs)
    case "backgroundColor", "color": return sameColor(c[NNProp.byName[prop]![0]].color, theirs)
    case "fontWeight": return near(c[.fontWeight].number, Double(theirs))
    case "opacity": return near(c[.opacity].number, Double(theirs), 0.001)
    case "boxShadow", "textShadow":
        let t = shadows(theirs)
        let o = (c[prop == "boxShadow" ? .boxShadow : .textShadow].list ?? []).compactMap { v -> [String: NNStyleValue]? in
            if case .object(let x) = v { return x }; return nil
        }
        guard o.count == t.count else { return false }
        return zip(o, t).allSatisfy { mine, chrome in
            let nums = ["x", "y", "blur", "spread"].prefix(chrome.1.count).map { mine[$0]?.number ?? 0 }
            return zip(nums, chrome.1).allSatisfy { near($0, $1, 0.5) } && sameColor(mine["color"]?.color, chrome.0) && (mine["inset"] != nil) == chrome.2
        }
    case "filter": return filters(c[.filter]) == theirs
    case "backdropFilter": return filters(c[.backdropFilter]) == theirs
    case "transform":
        let list = c[.transform].list ?? []
        if theirs == "none" { return list.isEmpty }
        guard let m = matrix(list) else { return nil }
        let t = theirs.drop { $0 != "(" }.dropFirst().prefix { $0 != ")" }.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        return t.count == 6 && zip(m, t).allSatisfy { near($0, $1, 0.001) }
    case "rotate": return theirs == "none" ? c[.rotate].number == nil : near(c[.rotate].number, Double(theirs.replacingOccurrences(of: "deg", with: "")))
    case "scale":
        if theirs == "none" { return c[.scale].list == nil }
        let t = theirs.split(separator: " ").compactMap { Double($0) }, o = c[.scale].list?.compactMap(\.number) ?? []
        return o.count == 2 && near(o[0], t.first) && near(o[1], t.count > 1 ? t[1] : t.first)
    case "translate":
        if theirs == "none" { return c[.translate].list == nil }
        let t = theirs.split(separator: " ").compactMap { px(String($0)) }, o = c[.translate].list?.compactMap(\.number) ?? []
        return o.count == 2 && near(o[0], t.first) && near(o[1], t.count > 1 ? t[1] : 0)
    case "backgroundImage":
        guard case .object(let o)? = c[.backgroundImage].list?.first else { return theirs == "none" }
        let kind = o["type"]?.keyword ?? ""
        guard theirs.hasPrefix(kind + "-gradient(") else { return false }
        let args = topLevel(String(theirs.dropFirst(kind.count + 10).dropLast()))
        let stops = args.filter { $0.contains("rgba") }
        let mine = o["stops"]?.list ?? []
        guard mine.count == stops.count else { return false }
        return zip(mine, stops).allSatisfy { m, s in
            let p = m.list ?? []
            let color = s.range(of: #"rgba?\([^)]*\)"#, options: .regularExpression).map { String(s[$0]) } ?? ""
            let pos = Double(s.replacingOccurrences(of: color, with: "").trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "%", with: ""))
            let mPos: Double? = { if case .percent(let v) = p.last { return v }; return p.last?.number == 0 ? 0 : nil }()
            return sameColor(p.first?.color, color) && near(mPos, pos, 0.05)
        }
    case "textDecorationLine": return kw(.textDecorationLine) == theirs
    case "textDecorationStyle": return all["textDecorationLine"] == "none" ? nil : kw(.textDecorationStyle) == theirs
    case "textDecorationColor":
        guard all["textDecorationLine"] != "none" else { return nil }
        return sameColor(c[.textDecorationColor].color ?? c.color, theirs)
    case "textDecorationThickness", "textUnderlineOffset":
        let v = c[prop == "textDecorationThickness" ? .textDecorationThickness : .textUnderlineOffset]
        return theirs == "auto" ? v.keyword == "auto" : near(v.number, px(theirs))
    case "webkitLineClamp": return theirs == "none" ? (c[.numberOfLines].number ?? 0) == 0 : c[.numberOfLines].number == Double(theirs)
    case "animationName": return (c[.animationName].list ?? []).compactMap(\.keyword).joined(separator: ", ") == theirs
    case "animationDuration", "animationDelay":
        let mine = (c[prop == "animationDuration" ? .animationDuration : .animationDelay].list ?? []).compactMap(\.number)
        let t = topLevel(theirs).map { Double($0.replacingOccurrences(of: "s", with: "")) ?? -1 }
        return mine.count == t.count && zip(mine, t).allSatisfy { near($0, $1) }
    case "animationTimingFunction":
        let mine = (c[.animationTimingFunction].list ?? []).map { NNTimingFunction($0) }
        return mine == topLevel(theirs).map(timing)
    case "animationIterationCount":
        let mine = (c[.animationIterationCount].list ?? []).map { $0.keyword ?? $0.number.map(fmt) ?? "?" }
        return mine.joined(separator: ", ") == theirs
    case "animationDirection": return (c[.animationDirection].list ?? []).compactMap(\.keyword).joined(separator: ", ") == theirs
    case "transitionProperty":
        let names = topLevel(theirs).filter { !$0.hasPrefix("--") }.map { $0.replacingOccurrences(of: "-webkit-", with: "") }
        var seen = Set<String>()
        let t = names.filter { seen.insert($0).inserted }.map { $0.split(separator: "-").enumerated().map { $0 == 0 ? String($1) : $1.capitalized }.joined() }
        switch c[.transitionProperty] {
        case .keyword(let k): return [k] == t
        case .list(let l): return l.compactMap(\.keyword) == t
        default: return false
        }
    case "transitionDuration": return near(c[.transitionDuration].number, Double(topLevel(theirs).first?.replacingOccurrences(of: "s", with: "") ?? ""))
    case "transitionTimingFunction":
        guard let first = topLevel(theirs).first else { return false }
        return NNTimingFunction(c[.transitionTimingFunction]) == timing(first)
    case "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd":
        switch c[NNProp.byName[prop]![0]] {
        case .object(let o): return theirs == "span \(fmt(o["span"]?.number ?? 0))"
        case .number(let n): return theirs == fmt(n)
        default: return theirs == "auto"
        }
    case "gridAutoRows":
        let mine = (c[.gridAutoRows].list ?? []).map { $0.number.map { "\(fmt($0))px" } ?? $0.keyword ?? "?" }
        return (mine.isEmpty ? "auto" : mine.joined(separator: " ")) == theirs
    default: return nil
    }
}

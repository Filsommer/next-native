import Foundation

/// lucide-react's `Icon` (`lucide-react/dist/esm/Icon.mjs`). Since lucide 1.x it is a `"use client"` module (it reads
/// LucideProvider's context), so every icon a server component renders reaches native as a client reference: an
/// island each (a shop's category page had 834), which would need JavaScript before the page is complete. Its output
/// is static SVG from its props, so the tree builder builds it here, as lucide's `buildLucideIconNode` does: default
/// attributes (24 × 24, `currentColor` stroke 2, round caps and joins), `color`, `size`/`width`/`height`,
/// `strokeWidth` (`absoluteStrokeWidth` scaled to the size), the `lucide lucide-<name>` classes before `className`,
/// `aria-hidden` unless an accessible prop is given, then the other props; the icon node's shapes, then `children`.
/// A LucideProvider's defaults are not seen (server components cannot read client context either). Islands keep
/// rendering lucide in JavaScript: their `<svg>` reaches the same inline SVG views.
enum NNLucideIcon {
    /// `NNClientRef.builtin` of the Icon module (`NNModuleMap`, the compiler's module map).
    static let builtin = "lucide-react"

    static func isIconModule(_ path: String) -> Bool {
        path.hasSuffix("/lucide-react/dist/esm/Icon.mjs")
    }

    private static let consumed: Set<String> = ["color", "size", "width", "height", "strokeWidth", "absoluteStrokeWidth",
                                                "nonScalingStroke", "className", "children", "iconNode", "icon", "ref", "key"]

    /// The `<svg>` element the Icon renders for `props` (children: the server-rendered children of the reference).
    static func svg(_ props: NNObject, children: [NNNode]) -> NNNode {
        let icon = props["icon"]?.object
        let iconNode = icon?["node"]?.array ?? props["iconNode"]?.array ?? []
        let name = icon?["name"]?.string
        let aliases = (icon?["aliases"]?.array ?? []).compactMap { $0.string }.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        let viewBoxSize = icon?["size"]?.number ?? 24
        let rest = props.filter { !consumed.contains($0.key) && !$0.key.hasPrefix("$nn") }

        var a: NNObject = [
            "xmlns": .string("http://www.w3.org/2000/svg"), "width": .number(24), "height": .number(24),
            "viewBox": .string("0 0 24 24"), "fill": .string("none"), "stroke": .string("currentColor"),
            "strokeWidth": .number(2), "strokeLinecap": .string("round"), "strokeLinejoin": .string("round"),
        ]
        if let color = props["color"], color.isPresent { a["stroke"] = color }
        let size = props["size"].flatMap { $0.isPresent ? $0 : nil }
        if let width = props["width"].flatMap({ $0.isPresent ? $0 : nil }) ?? size { a["width"] = width }
        if let height = props["height"].flatMap({ $0.isPresent ? $0 : nil }) ?? size { a["height"] = height }
        let stroke = props["strokeWidth"].flatMap { $0.isPresent ? $0 : nil } ?? .number(2)
        if props["absoluteStrokeWidth"]?.bool == true {
            let px = (size ?? a["width"]).flatMap(number) ?? 24
            a["strokeWidth"] = .number((number(stroke) ?? 2) * viewBoxSize / (px == 0 ? 24 : px))
        } else {
            a["strokeWidth"] = stroke
        }
        let classes = (["lucide"] + (name.map { ["lucide-\($0)"] } ?? []) + aliases.map { "lucide-\($0)" }
            + (props["className"]?.string ?? "").split(separator: " ").map(String.init))
        var seen = Set<String>()
        let className = classes.filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: " ")
        if !className.isEmpty { a["className"] = .string(className) }
        a["viewBox"] = .string("0 0 \(format(viewBoxSize)) \(format(viewBoxSize))")
        let accessible = !children.isEmpty || rest.keys.contains { $0.hasPrefix("aria-") || $0 == "role" || $0 == "title" }
        if !accessible { a["aria-hidden"] = .string("true") }
        for (k, v) in rest { a[k] = v }
        if let debug = props["$nnDebug"] { a["$nnDebug"] = debug } // dev inspector: the element's JSX

        let nonScaling = props["nonScalingStroke"]?.bool == true
        let shapes = iconNode.compactMap { shape($0, nonScaling: nonScaling) }
        return .element(tag: "svg", key: nil, props: a, children: shapes + children)
    }

    /// `[tag, attrs, children?]` of an icon node.
    private static func shape(_ v: NNValue, nonScaling: Bool) -> NNNode? {
        guard let entry = v.array, entry.count >= 2, let tag = entry[0].string, var attrs = entry[1].object else { return nil }
        let key = attrs.removeValue(forKey: "key")?.string
        if nonScaling, attrs["vectorEffect"] == nil { attrs["vectorEffect"] = .string("non-scaling-stroke") }
        let children = entry.count > 2 ? (entry[2].array ?? []).compactMap { shape($0, nonScaling: nonScaling) } : []
        return .element(tag: tag, key: key, props: attrs, children: children)
    }

    private static func number(_ v: NNValue) -> Double? {
        switch v {
        case .number(let n): return n
        case .string(let s): return Double(s)
        default: return nil
        }
    }

    private static func format(_ n: Double) -> String { n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n) } // size={1e20}: no Int trap
}

private extension NNValue {
    /// JavaScript's `value !== null && value !== undefined` (lucide's `isDefined`; `color` also skips falsy values).
    var isPresent: Bool {
        switch self {
        case .null, .undefined: return false
        case .string(let s): return !s.isEmpty
        default: return true
        }
    }
}

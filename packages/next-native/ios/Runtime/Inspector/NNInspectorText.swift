#if DEBUG
// The in-app inspector panel's text: an inspection record (NNInspector.inspect) as styled, linked text. Source
// locations are `nn-inspector://open?file=&line=&column=` links (NNInspectorView opens them in the editor).

import UIKit

@MainActor
enum NNInspectorText {
    private static let code = UIFont.monospacedSystemFont(ofSize: 12, weight: .regular)
    private static let codeBold = UIFont.monospacedSystemFont(ofSize: 12, weight: .semibold)
    private static let small = UIFont.systemFont(ofSize: 11, weight: .regular)
    private static let heading = UIFont.systemFont(ofSize: 11, weight: .bold)
    private static let dim = UIColor(white: 1, alpha: 0.5)
    private static let propertyColor = UIColor(red: 0.45, green: 0.78, blue: 1, alpha: 1)
    private static let valueColor = UIColor(white: 1, alpha: 0.9)
    private static let selectorColor = UIColor(red: 1, green: 0.78, blue: 0.5, alpha: 1)
    private static let linkColor = UIColor(red: 0.55, green: 0.75, blue: 1, alpha: 1)

    static func render(_ record: [String: Any]) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let add = { (text: String, attrs: [NSAttributedString.Key: Any]) in out.append(NSAttributedString(string: text, attributes: attrs)) }
        let section = { (title: String) in add("\n" + title.uppercased() + "\n", [.font: heading, .foregroundColor: dim, .kern: 0.6]) }
        let link = { (location: NNSourceLocation, text: String?) in
            var c = URLComponents()
            c.scheme = "nn-inspector"
            c.host = "open"
            c.queryItems = [URLQueryItem(name: "file", value: location.file), URLQueryItem(name: "line", value: String(location.line)),
                            URLQueryItem(name: "column", value: String(location.column))]
            add(text ?? location.text, [.font: code, .foregroundColor: linkColor, .link: c.url as Any, .underlineStyle: NSUnderlineStyle.single.rawValue])
        }

        // Source: the JSX, then the owners from the nearest component out
        let source = record["source"] as? [String: Any] ?? [:]
        section("Source")
        if let element = NNSourceLocation(json: source["element"]) {
            add("  JSX  ", [.font: small, .foregroundColor: dim])
            link(element, nil)
            add("\n", [:])
        }
        for owner in source["owners"] as? [[String: Any]] ?? [] {
            let name = owner["name"] as? String ?? "?"
            let env = owner["env"] as? String ?? ""
            let library = owner["library"] as? Bool == true
            add("  " + name, [.font: codeBold, .foregroundColor: library ? dim : UIColor.white])
            add("  " + (env == "Client" ? "client" : "server") + (library ? " · library" : "") + "\n", [.font: small, .foregroundColor: dim])
            if let defined = NNSourceLocation(json: owner["defined"]) {
                add("     defined  ", [.font: small, .foregroundColor: dim]); link(defined, nil); add("\n", [:])
            } else if let file = owner["file"] as? String {
                add("     file  ", [.font: small, .foregroundColor: dim]); link(NNSourceLocation(file: file, line: 1, column: 1), file); add("\n", [:])
            }
            if let rendered = NNSourceLocation(json: owner["rendered"]) {
                add("     rendered at  ", [.font: small, .foregroundColor: dim]); link(rendered, nil); add("\n", [:])
            }
        }
        if let from = source["from"] as? String { add("  (debug info of the ancestor \(from))\n", [.font: small, .foregroundColor: dim]) }
        for note in source["notes"] as? [String] ?? [] { add("  \(note)\n", [.font: small, .foregroundColor: dim]) }

        // Element
        let element = record["element"] as? [String: Any] ?? [:]
        section("Element")
        add("  " + openingTag(element) + "\n", [.font: code, .foregroundColor: valueColor])
        add("  \(element["renderedBy"] as? String ?? "")\n", [.font: small, .foregroundColor: dim])
        if let unknown = element["unknownClasses"] as? [String] {
            add("  not in the style table: " + unknown.joined(separator: " ") + "\n", [.font: small, .foregroundColor: UIColor.systemOrange])
        }

        // Styles, highest precedence first
        section("Styles")
        for rule in record["styles"] as? [[String: Any]] ?? [] { renderRule(rule, into: out) }
        for inherited in record["inherited"] as? [[String: Any]] ?? [] {
            add("\n  Inherited from \(inherited["from"] as? String ?? "")\n", [.font: small, .foregroundColor: dim])
            for rule in inherited["styles"] as? [[String: Any]] ?? [] { renderRule(rule, into: out) }
        }

        // Box model
        if let box = record["box"] as? [String: Any] {
            section("Box model")
            let edges = { (key: String) in (box[key] as? [Double] ?? []).map { n in n == n.rounded() ? String(Int(n)) : String(n) }.joined(separator: " ") }
            let content = box["content"] as? [Double] ?? [0, 0, 0, 0]
            add("  margin   \(edges("margins"))\n  border   \(edges("borders"))\n  padding  \(edges("paddings"))\n", [.font: code, .foregroundColor: valueColor])
            add(String(format: "  content  %.1f × %.1f at (%.1f, %.1f)\n", content[2], content[3], content[0], content[1]), [.font: code, .foregroundColor: valueColor])
        }

        // Native decisions
        if let native = record["native"] as? [String: Any], !native.isEmpty {
            section("Native")
            for (k, v) in native.sorted(by: { $0.key < $1.key }) {
                add("  \(k): ", [.font: code, .foregroundColor: propertyColor])
                add(describe(v) + "\n", [.font: code, .foregroundColor: valueColor])
            }
        }

        // Computed: what differs from the initial value
        section("Computed")
        for pair in record["computed"] as? [[String]] ?? [] where pair.count == 2 {
            add("  \(pair[0]): ", [.font: code, .foregroundColor: propertyColor])
            add(pair[1] + "\n", [.font: code, .foregroundColor: valueColor])
        }
        return out
    }

    private static func renderRule(_ rule: [String: Any], into out: NSMutableAttributedString) {
        let matched = rule["matched"] as? Bool ?? true
        let alpha: CGFloat = matched ? 1 : 0.4
        let add = { (text: String, attrs: [NSAttributedString.Key: Any]) in out.append(NSAttributedString(string: text, attributes: attrs)) }
        out.append(NSAttributedString(string: "\n"))
        for at in rule["at"] as? [String] ?? [] where !at.hasPrefix("@layer") {
            add("  \(at)\n", [.font: code, .foregroundColor: dim.withAlphaComponent(0.5 * alpha)])
        }
        add("  " + (rule["selector"] as? String ?? ""), [.font: codeBold, .foregroundColor: selectorColor.withAlphaComponent(alpha)])
        if let location = rule["location"] as? String {
            let file = location.split(separator: "/").last.map(String.init)?.removingPercentEncoding ?? location
            add("  " + file.replacingOccurrences(of: "[root-of-the-server]__", with: ""), [.font: small, .foregroundColor: dim.withAlphaComponent(0.6 * alpha)])
        }
        if rule["origin"] as? String == "user-agent" { add("  user agent", [.font: small, .foregroundColor: dim]) }
        add("\n", [:])
        if !matched, let why = rule["why"] as? String { add("    inactive: \(why)\n", [.font: small, .foregroundColor: UIColor.systemYellow.withAlphaComponent(0.8)]) }
        for decl in rule["declarations"] as? [[String: Any]] ?? [] {
            let overridden = decl["overridden"] as? Bool == true
            var attrs: [NSAttributedString.Key: Any] = [.font: code]
            if overridden { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            let a = overridden ? alpha * 0.5 : alpha
            add("    \(decl["name"] as? String ?? ""): ", attrs.merging([.foregroundColor: propertyColor.withAlphaComponent(a)]) { $1 })
            add("\(decl["value"] as? String ?? "");\n", attrs.merging([.foregroundColor: valueColor.withAlphaComponent(a)]) { $1 })
        }
    }

    private static func openingTag(_ element: [String: Any]) -> String {
        let attrs = element["attributes"] as? [String] ?? []
        let pairs = stride(from: 0, to: attrs.count - 1, by: 2).map { i in
            attrs[i + 1].isEmpty ? attrs[i] : "\(attrs[i])=\"\(attrs[i + 1].count > 80 ? String(attrs[i + 1].prefix(77)) + "…" : attrs[i + 1])\""
        }
        return "<" + ([element["tag"] as? String ?? "?"] + pairs).joined(separator: " ") + ">"
    }

    private static func describe(_ v: Any) -> String {
        switch v {
        case let s as String: return s
        case let d as [String: Any]: return d.sorted { $0.key < $1.key }.map { "\($0.key) \(describe($0.value))" }.joined(separator: ", ")
        case let a as [Any]: return a.map(describe).joined(separator: ", ")
        default: return "\(v)"
        }
    }
}
#endif

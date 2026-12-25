// css-next-2: inline-style parity. Every declaration of src/compiler/test-fixtures/styles/inline-parity.css is typed
// twice: by the converter as a class (fixtures/inline-parity.json) and by the runtime as a React inline style
// (`style={{[key]: value}}`, fixtures/inline-parity-cases.json; css-fix-3: also React numbers, `style={{gridRow: 2}}`,
// against what React DOM writes for them). Both must compute the same values, up to the table's rounding (colors to 8
// bits, numbers to 4 decimals) and a gradient's defaults; the declarations the converter warns about are skipped. Kotlin
// twin: android/tests/kotlin/InlineParity.kt.
// wpt-style-attr-fix: the CSS-wide keyword cases (`inherit`, `initial`, `unset`) again under a parent whose values are not
// the initial ones (generated: each property's first non-keyword class value of the corpus), else the three and a dropped
// declaration compute alike.
import Foundation

func inlineParityChecks(_ fixtures: URL) throws -> (Int, [String]) {
    let table = try NNStyleTable(json: Data(contentsOf: fixtures.appendingPathComponent("inline-parity.json")))
    let cases = try JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appendingPathComponent("inline-parity-cases.json"))) as! [[String: Any]]
    let env = NNStyleEnv(dark: false, width: 402, height: 874)
    var checked = 0
    var failures: [String] = []
    for c in cases where !(c["warned"] as! Bool) {
        let cls = c["cls"] as! String, key = c["key"] as! String, value = c["value"]!, label = c["label"] as? String ?? "\"\(value)\""
        let byClass = NNStyleResolver.compute(table.rules(tag: "div", className: cls), table: table, env: env, parent: .initial)
        let raw: NNOrderedMap<Any> = [key: value]
        let byInline = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(raw), table: table, env: env,
                                               parent: .initial)
        checked += 1
        let differ = NNProp.allCases.filter { !parityClose(byClass[$0], byInline[$0]) }
        if !differ.isEmpty {
            failures.append("inline parity: \(key): \(label): " + differ.map { "\($0.name) class \(byClass[$0]) inline \(byInline[$0])" }.joined(separator: "; "))
        }
    }
    // the rich parent: display, position and direction stay initial (they change how the child computes)
    let wide: Set<String> = ["inherit", "initial", "unset"]
    let isWide = { (c: [String: Any]) in (c["value"] as? String).map { wide.contains($0.trimmingCharacters(in: .whitespaces).lowercased()) } ?? false }
    var parent = NNComputedStyle.initial, set = Set<NNProp>()
    for c in cases where !(c["warned"] as! Bool) && !isWide(c) {
        let s = NNStyleResolver.compute(table.rules(tag: "div", className: c["cls"] as! String), table: table, env: env, parent: .initial)
        for p in NNProp.allCases where !set.contains(p) && p != .display && p != .position && p != .direction && s[p] != NNProp.initial[p.rawValue] {
            parent[p] = s[p]; set.insert(p)
        }
    }
    for c in cases where !(c["warned"] as! Bool) && isWide(c) {
        let cls = c["cls"] as! String, key = c["key"] as! String, value = c["value"] as! String
        let byClass = NNStyleResolver.compute(table.rules(tag: "div", className: cls), table: table, env: env, parent: parent)
        let byInline = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: NNInlineStyle.decls([key: value]), table: table, env: env,
                                               parent: parent)
        checked += 1
        let differ = NNProp.allCases.filter { !parityClose(byClass[$0], byInline[$0]) }
        if !differ.isEmpty {
            failures.append("inline parity (rich parent): \(key): \(value): " + differ.map { "\($0.name) class \(byClass[$0]) inline \(byInline[$0]) parent \(parent[$0])" }.joined(separator: "; "))
        }
    }
    // every shorthand key a style object may hold: a CSS-wide keyword sets each of its longhands (none dropped, none parsed
    // as a value)
    for key in (NNInlineStyle.shorthands.union(NNInlineStyle.keywordTargets.keys).union(NNCSSText.shorthandTargets.keys)).sorted() {
        for k in ["inherit", "initial", "unset"] {
            let d = NNInlineStyle.decls([key: k])
            checked += 1
            // unset: the keyword, or what it means (inherit for an inherited property, initial for the others)
            let ok = { (x: NNDecl) in x.value == .keyword(k) || (k == "unset" && x.value == .keyword(table.inherited[x.prop.rawValue] ? "inherit" : "initial")) }
            if d.isEmpty || !d.allSatisfy(ok) { failures.append("inline keyword: \(key): \(k): \(d.map { "\($0.prop.name) \($0.value)" })") }
        }
    }
    // invalid values set nothing (wpt-ext4-sizing: Flexbox §5.4, §7.2; those the converter warns about are not in the cases)
    for (key, v) in [("order", "1.5"), ("order", "1e1"), ("order", "5px"), ("zIndex", "2.5"), ("flexBasis", "-50px"), ("flexBasis", "-1em"), ("flexBasis", "-10vw"), ("flexBasis", "-5%"), ("flex", "1 1 -10px"), ("flex", "-5%"), ("flex", "2 -1rem")] {
        checked += 1
        let d = NNInlineStyle.decls([key: v])
        if !d.isEmpty { failures.append("inline invalid: \(key): \(v): \(d.map { "\($0.prop.name) \($0.value)" })") }
    }
    for (key, v) in [("flexBasis", -50.0), ("order", 1.5), ("zIndex", 2.5)] {
        checked += 1
        let raw: NNOrderedMap<Any> = [key: v]
        if !NNInlineStyle.decls(raw).isEmpty { failures.append("inline invalid: \(key): \(v) (number)") }
    }
    return (checked, failures)
}

/// Equal up to the table's rounding: colors to 8 bits per channel, numbers to 4 decimals; 0% = 0; a gradient's
/// defaults written out or left to NNGradient.
func parityClose(_ a: NNStyleValue, _ b: NNStyleValue) -> Bool {
    func filled(_ o: [String: NNStyleValue]) -> [String: NNStyleValue] {
        guard let type = o["type"]?.keyword else { return o }
        var o = o
        if type == "linear", o["to"] == nil, o["angle"] == nil { o["to"] = .keyword("bottom") }
        if type == "radial" || type == "conic" { o["at"] = o["at"] ?? .list([.percent(50), .percent(50)]) }
        if type == "radial", o["size"] == nil { o["extent"] = o["extent"] ?? .keyword("farthest-corner") }
        if type == "conic" { o["angle"] = o["angle"] ?? .number(0) }
        return o
    }
    let channel = 0.6 / 255 + 1e-4
    switch (a, b) {
    case (.percent(0), .number(0)), (.number(0), .percent(0)): return true
    // lightningcss folds percentages that cancel (`calc(40px + 10% - 20% / 2)` → 40px); the runtime keeps the type,
    // `calc(0% + 40px)` (CSS Values 4 §10.9: `auto` against an indefinite height, as Chrome): the same length otherwise
    case (.list(let l), _) where l.count == 2 && l[0] == .percent(0) && l[1] == b: return true
    case (_, .list(let l)) where l.count == 2 && l[0] == .percent(0) && l[1] == a: return true
    case (.number(let x), .number(let y)), (.multiplier(let x), .multiplier(let y)), (.percent(let x), .percent(let y)), (.em(let x), .em(let y)):
        return abs(x - y) <= max(1e-4, abs(x) * 1e-4)
    case (.color(let x), .color(let y)):
        return x.displayP3 == y.displayP3 && abs(x.r - y.r) < channel && abs(x.g - y.g) < channel && abs(x.b - y.b) < channel && abs(x.a - y.a) < channel
    case (.list(let x), .list(let y)): return x.count == y.count && zip(x, y).allSatisfy(parityClose)
    case (.object(let x0), .object(let y0)):
        let x = filled(x0), y = filled(y0)
        return Set(x.keys) == Set(y.keys) && x.allSatisfy { k, v in parityClose(v, y[k]!) }
    default: return a == b
    }
}

// The HTML batch on the resolver: /html-lab's Tailwind classes and
// hand-written container queries (fixtures/html-batch.json, written by src/compiler/test/write-overlay-fixture.ts),
// resolved for the elements of fixtures/html-batch-tree.json with the query containers around each element
// (NNContainers: `@container` conditions, cq* units), list items' `::marker` styles (the marker state), list-item
// display, inline vertical-align and the UA rules of phrasing elements. The golden dumps walk the same tree.

import Foundation

final class BatchNode: NNStyleNode {
    let styleTag: String
    let classes: [String]
    let attrs: [String: String]
    weak var parent: BatchNode?
    var children: [BatchNode] = []
    let size: [Double]?
    let marker: Bool
    let expect: [String: String]
    let markerExpect: [String: String]
    /// css-next: the ::before / ::after expectations, a fixed state, an inline style object.
    let beforeExpect: [String: String]?
    let afterExpect: [String: String]?
    let style: NNOrderedMap<Any>?
    /// script-vars: the element's inline custom properties.
    let vars: [String: String]
    var state: NNElementState = []
    /// A web island's stand-in: its page's answers to island queries (NNStyleNode.styleIslandQueries).
    var island: [String: UInt8]?
    var styleIslandQueries: [String: UInt8]? { island }

    init(_ json: [String: Any]) {
        styleTag = json["tag"] as! String
        classes = json["cls"] as! [String]
        attrs = json["attrs"] as? [String: String] ?? [:]
        size = json["size"] as? [Double]
        marker = json["marker"] as? Bool ?? false
        expect = json["expect"] as? [String: String] ?? [:]
        markerExpect = json["markerExpect"] as? [String: String] ?? [:]
        beforeExpect = json["beforeExpect"] as? [String: String]
        afterExpect = json["afterExpect"] as? [String: String]
        style = json["style"] as? NNOrderedMap<Any> ?? (json["style"] as? [String: Any]).map { NNOrderedMap($0) }
        vars = json["vars"] as? [String: String] ?? [:]
        if json["state"] as? String == "hover" { state = .hover }
        if attrs["disabled"] != nil { state.insert(.disabled) } // as NNElement.styleState reads the prop
        children = (json["children"] as! [[String: Any]]).map(BatchNode.init)
        children.forEach { $0.parent = self }
    }

    func hasClass(_ name: String) -> Bool { classes.contains(name) }
    func styleAttribute(_ name: String) -> String? { attrs[name] }
    var styleState: NNElementState { state }
    var styleParent: NNStyleNode? { parent }
    var styleChildren: [NNStyleNode] { children }

    /// The containers this element's children see: its own (when its container-type is not `normal`) before `outer`.
    static func containers(_ c: NNComputedStyle, size: [Double]?, outer: NNContainers) -> NNContainers {
        guard let type = c[.containerType].keyword, type == "inline-size" || type == "size" else { return outer }
        let name = c[.containerName].keyword ?? "none"
        let names = name == "none" ? [] : name.split(separator: " ").map(String.init)
        return NNContainers([NNContainers.Container(names: names, size: type == "size", width: size?[0], height: size.map { $0[1] })] + outer.list)
    }
}

/// A computed value as the tree's `expect` writes it; `a/0/b` reads into lists (index) and objects (key).
func batchValue(_ c: NNComputedStyle, _ name: String) -> String {
    if name == "listItem" { return c.listItem ? "true" : "false" }
    if name == "hidesScrollbars" { return c.hidesScrollbars ? "true" : "false" }
    let path = name.split(separator: "/").map(String.init)
    func num(_ n: Double) -> String { n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String((n * 1000).rounded() / 1000) }
    func text(_ v: NNStyleValue) -> String {
        switch v {
        case .number(let n), .multiplier(let n): return num(n)
        case .percent(let n): return num(n) + "%"
        case .keyword(let k): return k
        case .color(let col):
            let hex = [col.r, col.g, col.b].map { String(format: "%02x", Int(($0 * 255).rounded())) }.joined()
            return "#" + hex + (col.a < 1 ? String(format: "%02x", Int((col.a * 255).rounded())) : "")
        case .list(let items): return items.map(text).joined(separator: ",")
        default: return "\(v)"
        }
    }
    var v = c[NNProp.byName[path[0]]![0]]
    for step in path.dropFirst() {
        switch v {
        case .list(let items): guard let i = Int(step), i < items.count else { return "missing" }; v = items[i]
        case .object(let o): guard let x = o[step] else { return "missing" }; v = x
        default: return "missing"
        }
    }
    return text(v)
}

/// css-next (src/compiler/test-fixtures/styles/css-next.css): Tailwind 3 opacity modifiers, vars another rule sets,
/// ::before/::after (generated only for rule sets whose pseudo entries set content), layered/repeating/conic
/// backgrounds and shorthands expanded by the runtime, with inline styles. Returns (checks, failures).
func cssNextChecks(_ fixtures: URL) throws -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    let table = try NNStyleTable(json: Data(contentsOf: fixtures.appendingPathComponent("css-next.json")))
    let fixture = try jsonKeepingStyleOrder(Data(contentsOf: fixtures.appendingPathComponent("css-next-tree.json"))) as! [String: Any]
    let e = fixture["env"] as! [String: Double]
    let env = NNStyleEnv(dark: false, width: e["width"]!, height: e["height"]!)
    func compare(_ c: NNComputedStyle?, _ expect: [String: String]?, _ path: String) {
        guard let expect else {
            checked += 1
            if c != nil { failures.append("css-next: \(path) generated, none expected") }
            return
        }
        guard let c else { checked += 1; failures.append("css-next: \(path) not generated"); return }
        for (name, want) in expect.sorted(by: { $0.key < $1.key }) {
            checked += 1
            let ours = batchValue(c, name)
            if ours != want { failures.append("css-next: \(path) \(name): ours=\(ours) expected=\(want)") }
        }
    }
    func walk(_ n: BatchNode, parent: NNComputedStyle?, path: String) {
        let rules = table.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                                parentClassName: n.parent?.classes.joined(separator: " ") ?? "")
        let raw = (n.style ?? [:]).mapValues { v -> Any in (v as? String).map { table.substituteRootVars($0, dark: false, keepUnknown: true) } ?? v }
        let c = NNStyleResolver.compute(rules, inline: NNInlineStyle.decls(raw), inlineVars: NNInlineStyle.vars(raw), table: table, env: env,
                                        state: n.state, node: n, parent: parent)
        compare(c, n.expect, path)
        for (pseudo, expect, label) in [(NNElementState.before, n.beforeExpect, "::before"), (.after, n.afterExpect, "::after")] {
            var p: NNComputedStyle?
            if rules.generates.contains(pseudo) {
                let s = NNStyleResolver.compute(rules, table: table, env: env, state: n.state, node: n, parent: c, layoutParentDisplay: c.display,
                                                pseudo: pseudo)
                if case .keyword(let k) = s[.content], k == "none" || k == "normal" {} else { p = s }
            }
            compare(p, expect, path + label)
        }
        for (i, child) in n.children.enumerated() { walk(child, parent: c, path: "\(path)>\(child.styleTag)[\(i)]") }
    }
    walk(BatchNode(fixture["tree"] as! [String: Any]), parent: nil, path: "html")
    // the common path stays free: preflight's `::before` entries set no content
    checked += 1
    if !table.rules(tag: "div", className: "relative").generates.isEmpty { failures.append("css-next: a rule set without content entries generates") }
    return (checked, failures)
}

/// Returns (checks, failures).
func htmlBatchChecks(_ fixtures: URL) throws -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    let table = try NNStyleTable(json: Data(contentsOf: fixtures.appendingPathComponent("html-batch.json")))
    let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appendingPathComponent("html-batch-tree.json"))) as! [String: Any]
    let e = fixture["env"] as! [String: Double]
    let env = NNStyleEnv(dark: false, width: e["width"]!, height: e["height"]!)
    let root = BatchNode(fixture["tree"] as! [String: Any])

    func compare(_ c: NNComputedStyle, _ expect: [String: String], _ path: String, rules: NNRuleSet) {
        for (name, want) in expect.sorted(by: { $0.key < $1.key }) {
            checked += 1
            // conditions and cq* units make the element depend on its containers (NNDocument restyles it when they resize)
            let ours = name == "dependsOnContainers" ? String(rules.dependency.contains(.container)) : batchValue(c, name)
            if ours != want { failures.append("html batch: \(path) \(name): ours=\(ours) expected=\(want)") }
        }
    }
    func walk(_ n: BatchNode, parent: NNComputedStyle?, containers: NNContainers, path: String) {
        let rules = table.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                                parentClassName: n.parent?.classes.joined(separator: " ") ?? "")
        let c = NNStyleResolver.compute(rules, table: table, env: env, node: n, parent: parent, containers: containers)
        compare(c, n.expect, path, rules: rules)
        if n.marker {
            let m = NNStyleResolver.compute(rules, table: table, env: env, node: n, parent: c, containers: containers, pseudo: .marker)
            compare(m, n.markerExpect, path + "::marker", rules: rules)
        }
        let inner = BatchNode.containers(c, size: n.size, outer: containers)
        for (i, child) in n.children.enumerated() { walk(child, parent: c, containers: inner, path: "\(path)>\(child.styleTag)[\(i)]") }
    }
    walk(root, parent: nil, containers: NNContainers(), path: "html")

    // condition atoms: a named container answers only its own name; an inline-size container no height query
    let atoms = NNCondition("@card:w>=400+@card:h<480")
    let card = NNContainers.Container(names: ["card"], size: true, width: 420, height: 300)
    let inline = NNContainers.Container(names: ["card"], size: false, width: 420, height: 300)
    checked += 4
    if !atoms.matches(env, [], NNContainers([card])) { failures.append("html batch: @card size container should match") }
    if atoms.matches(env, [], NNContainers([inline, card])) { failures.append("html batch: nearest @card is inline-size: no height") }
    if atoms.matches(env, [], nil) { failures.append("html batch: no containers: unknown = false") }
    if atoms.dependency != .container { failures.append("html batch: container atoms depend on .container") }

    // lengths left for the runtime, told from the keyword values every element has (the resolver's hot path)
    let runtime = ["5cqi", "-2.5cqmin", ".5cqw", "12cqmax", "env(safe-area-inset-top)", "-env(safe-area-inset-bottom)",
                   "calc(68px + max(env(safe-area-inset-bottom), 12px))", "max(16px, min(5cqi, 48px))", "-min(1px, 2cqh)", "calc(100vh - 2cqb)"]
    let notRuntime = ["", "flex", "inline-flex", "row", "hidden", "stretch", "auto", "fit-content", "cubic-bezier(0.4, 0, 0.2, 1)", "100%"]
    checked += runtime.count + notRuntime.count
    for k in runtime where !NNEnvLength.isRuntime(k) { failures.append("html batch: \(k) is a runtime length") }
    for k in notRuntime where NNEnvLength.isRuntime(k) { failures.append("html batch: \(k) is not a runtime length") }

    // attributes that relations without classes look at (`details[open] > summary`): changing one restyles relatives;
    // a relation with classes is found by its classes
    let relations = try NNStyleTable(json: Data("""
    {"v": 1, "rem": 16, "inherited": [], "tags": {"summary": [[1, "", {"color": "#ff0000"}, {"r": [">", {"t": "details", "a": [["open"]]}]}]]},
     "classes": {"x": [[2, "", {"color": "#00ff00"}, {"r": [" ", {"c": ["group"], "a": [["data-on"]]}]}]],
                 "y": [[3, "", {"color": "#0000ff"}, {"r": [" ", {"a": [["!data-closed"]]}]}]]}}
    """.utf8))
    checked += 2
    if relations.relationAttributes != ["open", "data-closed"] { failures.append("html batch: relation attributes \(relations.relationAttributes)") }
    if relations.relationClasses != ["group"] { failures.append("html batch: relation classes \(relations.relationClasses)") }
    return (checked, failures)
}

/// cascade-themes (src/compiler/test-fixtures/styles/cascade-themes.css, corpus-cascade-themes): rules filed under an
/// ancestor's class (`.x *`, Tailwind 4's `**:` variants), several relations of one compound, `:has(A, B)`, theme presets
/// on <html>, root vars a class overrides or reads (next/font's variable class), custom properties computed where they
/// are declared, `font-family: inherit`. Three documents (light, dark with a preset, a font class on <html>); the
/// expectations are headless Chrome's. Returns (checks, failures).
/// `name` "cascade-2" (wpt-cascade-2, src/compiler/test-fixtures/styles/cascade-2.css): CSS nesting with relations,
/// cascade layers and revert-layer, custom properties at computed-value time, `[a=b i]`, `:has(:is(A, B))`.
/// `name` "script-vars" (script-custom-properties): a walk's `script` vars are <html>'s inline custom properties (what a
/// script set on its style), a node's `vars` its own; each switches the table first (NNStyleTable.scriptVar), as the
/// document does when it sees them; plus getPropertyValue's serialization of registered properties.
func cascadeChecks(_ fixtures: URL, name: String = "cascade-themes") throws -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    let table = try NNStyleTable(json: Data(contentsOf: fixtures.appendingPathComponent("\(name).json")))
    // run-time stylesheets' entries (runtime/web/sheets.js), when the fixture has them (runtime-sheets)
    if let runtime = try? String(contentsOf: fixtures.appendingPathComponent("\(name)-runtime.json"), encoding: .utf8) { _ = table.setRuntimeSheets(runtime) }
    let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appendingPathComponent("\(name)-tree.json"))) as! [String: Any]
    for (w, walk) in (fixture["walks"] as! [[String: Any]]).enumerated() {
        let e = walk["env"] as! [String: Any]
        let env = NNStyleEnv(dark: e["dark"] as! Bool, width: e["width"] as! Double, height: e["height"] as! Double)
        let script = walk["script"] as? [String: String] ?? [:]
        let tree = BatchNode(walk["tree"] as! [String: Any])
        func switchVars(_ n: BatchNode) { for k in n.vars.keys.sorted() { _ = table.scriptVar(k) }; n.children.forEach(switchVars) }
        for k in script.keys.sorted() { _ = table.scriptVar(k) }
        switchVars(tree)
        func visit(_ n: BatchNode, parent: NNComputedStyle?, ancestors: [String], path: String) {
            let rules = table.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                                    parentClassName: n.parent?.classes.joined(separator: " ") ?? "", ancestorClasses: ancestors)
            let c = NNStyleResolver.compute(rules, inlineVars: n.styleTag == "html" ? script.merging(n.vars) { $1 } : n.vars, table: table, env: env,
                                            state: n.state, node: n, parent: parent)
            for (prop, want) in n.expect.sorted(by: { $0.key < $1.key }) {
                checked += 1
                let ours = batchValue(c, prop)
                if ours != want { failures.append("\(name) \(w): \(path) \(prop): ours=\(ours) expected=\(want)") }
            }
            let inner = table.ancestorClasses(inherited: ancestors, classes: n.classes)
            for (i, child) in n.children.enumerated() { visit(child, parent: c, ancestors: inner, path: "\(path)>\(child.styleTag)[\(i)]") }
        }
        visit(tree, parent: nil, ancestors: [], path: "html")
    }
    if name == "script-vars" { // getPropertyValue of registered properties, as Chrome 157 serializes their computed values
        for (n, text, want) in [("--brand", nil, "rgb(231, 110, 80)"), ("--tint", nil, "rgba(0, 0, 0, 0)"), ("--size", nil, "4px"),
                                ("--brand", "rgb(1 2 3)", "rgb(1, 2, 3)"), ("--brand", "#0000001a", "rgba(0, 0, 0, 0.1)"), ("--brand", "#ff000080", "rgba(255, 0, 0, 0.5)"),
                                ("--size", "1rem", "16px"), ("--brand", "oklch(0.5 0.1 200)", "oklch(0.5 0.1 200)"), ("--primary", nil, "#171717")] as [(String, String?, String)] {
            checked += 1
            let ours = text.map { table.registered(n, $0) } ?? table.customVar(n, inherited: nil, dark: false)
            if ours != want { failures.append("script-vars: getPropertyValue(\(n)) of \(text ?? "nothing set"): ours=\(ours) expected=\(want)") }
        }
    }
    return (checked, failures)
}

/// script-custom-properties (its skeptic's mustFix 2): a table with every scriptVars name switched and nothing set
/// computes every element of a fixture's documents as the built table does: a switched entry's templates must finish
/// to the built values (`transition: opacity calc(0.8 * var(--dur))`, `font-size: calc(var(--adj) * 1em)` once replaced
/// working built values with nothing). Elements' own inline vars are left out (nothing set). Returns (checks, failures).
/// The Kotlin twin: CssNextTests.kt scriptSwitchChecks.
func scriptSwitchChecks(_ fixtures: URL, names: [String]) throws -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    for name in names {
        let data = try Data(contentsOf: fixtures.appendingPathComponent("\(name).json"))
        let vars = ((try JSONSerialization.jsonObject(with: data) as? [String: Any])?["scriptVars"] as? [String: Any])?["names"] as? [String] ?? []
        if vars.isEmpty { failures.append("switch \(name): the table has no scriptVars names"); continue }
        let built = try NNStyleTable(json: data), switched = try NNStyleTable(json: data)
        for v in vars { _ = switched.scriptVar(v) }
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: fixtures.appendingPathComponent("\(name)-tree.json"))) as! [String: Any]
        for (w, walk) in (fixture["walks"] as! [[String: Any]]).enumerated() {
            let e = walk["env"] as! [String: Any]
            let env = NNStyleEnv(dark: e["dark"] as! Bool, width: e["width"] as! Double, height: e["height"] as! Double)
            func visit(_ n: BatchNode, _ parents: (NNComputedStyle?, NNComputedStyle?), _ ancestors: [String], _ path: String) {
                let cs = [(built, parents.0), (switched, parents.1)].map { table, parent in
                    NNStyleResolver.compute(table.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                                                        parentClassName: n.parent?.classes.joined(separator: " ") ?? "", ancestorClasses: ancestors),
                                            inlineVars: [:], table: table, env: env, state: n.state, node: n, parent: parent)
                }
                checked += 1
                // (a template's arithmetic may differ in the last bits: 11.8 vs 11.799999999999999)
                func same(_ a: NNStyleValue, _ b: NNStyleValue) -> Bool {
                    switch (a, b) {
                    case (.number(let x), .number(let y)): return abs(x - y) < 1e-9
                    case (.list(let x), .list(let y)): return x.count == y.count && zip(x, y).allSatisfy { same($0, $1) }
                    default: return a == b
                    }
                }
                let props = NNProp.allCases.filter { !same(cs[0][$0], cs[1][$0]) }
                if !props.isEmpty { failures.append("switch \(name) \(w): \(path): " + props.map { "\($0.name): \(cs[0][$0]) -> \(cs[1][$0])" }.joined(separator: "; ")) }
                let inner = built.ancestorClasses(inherited: ancestors, classes: n.classes)
                for (i, child) in n.children.enumerated() { visit(child, (cs[0], cs[1]), inner, "\(path)>\(child.styleTag)[\(i)]") }
            }
            visit(BatchNode(walk["tree"] as! [String: Any]), (nil, nil), [], "html")
        }
    }
    return (checked, failures)
}

/// starting-style-B (CSS Transitions 2): `@starting-style` entries (the `starting` atom) apply only while a starting
/// style is resolved (`NNStyleEnv.starting`), in the cascade as written; `transition-behavior` from the table, the inline
/// shorthand and template text. The Kotlin twin: CssNextTests.kt startingStyleChecks.
func startingStyleChecks(_ fixtures: URL) throws -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    func check(_ ok: Bool, _ what: @autoclosure () -> String) { checked += 1; if !ok { failures.append("starting-style: " + what()) } }
    let table = try NNStyleTable(json: Data(contentsOf: fixtures.appendingPathComponent("starting-style.json")))
    let env = NNStyleEnv(dark: false, width: 402, height: 874)
    var starting = env
    starting.starting = true
    func style(_ cls: String, _ e: NNStyleEnv, tag: String = "div") -> NNComputedStyle {
        NNStyleResolver.compute(table.rules(tag: tag, className: cls), table: table, env: e,
                                node: BatchNode(["tag": tag, "cls": cls.split(separator: " ").map(String.init), "children": [[String: Any]]()]), parent: nil)
    }
    func opacity(_ cls: String, _ e: NNStyleEnv) -> Double { style(cls, e)[.opacity].number ?? -1 }
    check(table.hasStarting, "the table has @starting-style entries")
    check(table.rules(tag: "div", className: "b").hasStarting && !table.rules(tag: "div", className: "plain").hasStarting, "rule sets know theirs")
    check(opacity("b", env) == 1 && opacity("b", starting) == 0, "top level: \(opacity("b", env)) / starting \(opacity("b", starting))")
    check("\(style("b", starting)[.scale])" != "\(style("b", env)[.scale])", "its scale too: \(style("b", starting)[.scale])")
    check(opacity("n", env) == 1 && opacity("n", starting) == 0.2, "nested: \(opacity("n", env)) / starting \(opacity("n", starting))")
    check(opacity("spec", env) == 1 && opacity("spec", starting) == 0.5, "specificity decides among starting rules: \(opacity("spec", starting))")
    check(opacity("late late2", env) == 0.7 && opacity("late late2", starting) == 0.7, "a later rule outside the at-rule wins: \(opacity("late late2", starting))")
    var wide = starting
    wide.width = 700
    check(opacity("m", starting) == 1 && opacity("m", wide) == 0.25, "inside @media: \(opacity("m", starting)) / wide \(opacity("m", wide))")
    func behavior(_ cls: String) -> String { "\(style(cls, env)[.transitionBehavior])" }
    let normal = "\(NNStyleValue.keyword("normal"))", allow = "\(NNStyleValue.keyword("allow-discrete"))"
    check(behavior("plain") == normal && behavior("f") == normal, "transition-behavior: normal by default and from the shorthand")
    check(behavior("d") == allow && behavior("e") == allow, "allow-discrete: the longhand \(behavior("d")), the shorthand \(behavior("e"))")
    check(behavior("c") == "\(NNStyleValue.list([.keyword("normal"), .keyword("allow-discrete"), .keyword("allow-discrete")]))", "per transition: \(behavior("c"))")
    check(behavior("d f") == normal && behavior("f d") == normal, "a later shorthand resets it: \(behavior("d f"))")
    // the inline shorthand and template text
    func inline(_ text: String) -> [NNProp: NNStyleValue] {
        NNInlineStyle.decls(key: "transition", raw: text, fonts: [:]).reduce(into: [:]) { $0[$1.prop] = $1.value }
    }
    let one = inline("opacity .2s, display .2s allow-discrete")
    check(one[.transitionBehavior] == .list([.keyword("normal"), .keyword("allow-discrete")]) && one[.transitionProperty] == .list([.keyword("opacity"), .keyword("display")]),
          "inline shorthand with allow-discrete: \(String(describing: one[.transitionBehavior])) \(String(describing: one[.transitionProperty]))")
    check(inline("all 1s allow-discrete")[.transitionBehavior] == .keyword("allow-discrete") && inline("opacity 1s")[.transitionBehavior] == nil,
          "inline shorthand: one keyword, none without")
    check(NNCSSText.plain(.transitionBehavior, "normal, allow-discrete") == .list([.keyword("normal"), .keyword("allow-discrete")])
          && NNCSSText.plain(.transitionBehavior, "allow-discrete") == .keyword("allow-discrete") && NNCSSText.plain(.transitionBehavior, "bogus") == nil,
          "template text: \(String(describing: NNCSSText.plain(.transitionBehavior, "normal, allow-discrete")))")
    check(NNCSSText.shorthandTargets["transition"]?.contains(.transitionBehavior) == true
          && NNCSSText.shorthand("transition", "all 1s allow-discrete")?[.transitionBehavior] == .keyword("allow-discrete"),
          "a shorthand template sets transition-behavior too (reset to its initial value without the keyword): \(String(describing: NNCSSText.shorthand("transition", "all 1s allow-discrete")))")
    return (checked, failures)
}

/// A JSON fixture as JSONSerialization reads it, except that `style` objects keep their order (NNOrderedMap<Any>):
/// NNInlineStyle applies a style object's declarations in source order (the Kotlin reader keeps every object's).
func jsonKeepingStyleOrder(_ data: Data) throws -> Any {
    func plain(_ v: Any, style: Bool) -> Any {
        if let o = v as? NNOrderedMap<Any> {
            if style { return o }
            var d = [String: Any](minimumCapacity: o.count)
            for (k, x) in o { d[k] = plain(x, style: k == "style") }
            return d
        }
        if let a = v as? [Any] { return a.map { plain($0, style: false) } }
        return v
    }
    return plain(try FlightJSONReader.foundationValue(ArraySlice(data), ordered: true), style: false)
}

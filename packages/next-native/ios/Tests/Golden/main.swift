// Golden dumps of the Swift core: canonical JSON of every route payload of the shared
// Flight captures and of the computed style of every element of the shared style fixtures. Its twin,
// android/tests/kotlin/GoldenDump.kt, writes the same records from the Kotlin port; android/tests/golden.sh diffs the two
// byte for byte and checks both against android/tests/golden/goldens.sha256. Any change to the record shapes lands in
// both writers in the same commit. Built and run by run.sh:
//
//   golden-dump <outDir> <styleFixturesDir> <flightFixturesDir> <fixturesRefDir> (<setName> <capturesDir> <refDir>)+
//
// flight.jsonl: one line per (capture, module map): {case, map, whole, lazy, jsonText?, order, half, loading}
//   whole    Flight.parse (long lists left lazy) in the reference's canonical shape (Tests/Flight/main.swift), or {error}
//   lazy     every NNLazyRows of `whole` (tree order): {rows, keys: distinct [tag, className], kinds: key index per row}
//   jsonText props kept as JSON text (tree order): [key, items]; only when there are any
//   order    the keys of every props object / object value with 2+ members, in their order (JS's Object.keys), tree order
//   half     a stream fed the first half of the bytes, snapshot() without finish()
//   loading  Flight.parseLoadingState(depth: 1), or {error}
// styles.jsonl: {initial}, one {table} per style table, then one line per element of each fixture walk (as
//   Tests/Style walks them): {fixture, path, style: non-initial computed values, native?, material?, unknown?, dep}
// Numbers print as JavaScript does (FlightJSON). Style numbers are rounded to 1e-9 first: Darwin's libm and the
// Kotlin port's StrictMath (fdlibm) may differ in the last bit of pow/cbrt/sin/cos. NN_GOLDEN_EXACT=1 turns that off.

import Foundation

let arguments = CommandLine.arguments
let outDir = URL(fileURLWithPath: arguments[1])
let styleFixtures = URL(fileURLWithPath: arguments[2])
let flightFixtures = URL(fileURLWithPath: arguments[3])
let fixturesRef = URL(fileURLWithPath: arguments[4])
let exact = ProcessInfo.processInfo.environment["NN_GOLDEN_EXACT"] == "1"
try! FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

func utf16Less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }

/// `.rsc` files below `dir`, as relative paths sorted by UTF-16 code units.
func rscFiles(_ dir: URL) -> [String] {
    let base = dir.standardizedFileURL.path
    var out: [String] = []
    let e = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey])!
    for case let url as URL in e where url.pathExtension == "rsc" {
        guard (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
        let path = url.standardizedFileURL.path
        out.append(String(path.dropFirst(base.count + 1)))
    }
    return out.sorted(by: utf16Less)
}

// MARK: - Flight

func canonical(_ p: NNRoutePayload) -> FlightJSON {
    let kinds: [NNRoutePayload.Kind: String] = [.initial: "initial", .navigation: "navigation", .segmentPrefetch: "segment-prefetch",
                                                .treePrefetch: "tree-prefetch", .unknown: "unknown"]
    let strings = { (a: [String]) in FlightJSON.array(a.map(FlightJSON.string)) }
    var metadata: [String: FlightJSON] = ["icons": strings(p.metadata.icons), "other": .object(p.metadata.other.mapValues(FlightJSON.string))]
    metadata["title"] = p.metadata.title.map(FlightJSON.string)
    metadata["description"] = p.metadata.description.map(FlightJSON.string)
    metadata["viewport"] = p.metadata.viewport.map(FlightJSON.string)
    var o: [String: FlightJSON] = [
        "kind": .string(kinds[p.kind]!),
        "tree": .array(p.tree.map(\.flightJSON)),
        "metadata": .object(metadata),
        "resources": .object(["css": strings(p.resources.css), "fonts": strings(p.resources.fonts), "scripts": strings(p.resources.scripts)]),
        "clientModules": .array(p.clientModules.map {
            .object(["id": .string($0.id), "export": .string($0.exportName), "modulePath": $0.modulePath.map(FlightJSON.string) ?? .null])
        }),
    ]
    o["buildId"] = p.buildId.map(FlightJSON.string)
    o["canonicalUrl"] = p.canonicalUrl.map(FlightJSON.string)
    o["isPartial"] = p.isPartial.map(FlightJSON.bool)
    o["staleTime"] = p.staleTime.map(FlightJSON.number)
    o["needsRuntimeRequest"] = p.needsRuntimeRequest.map(FlightJSON.bool)
    o["isFallback"] = .bool(p.isFallback)
    o["routeTree"] = p.routeTree.map(canonical)
    return .object(o)
}

func canonical(_ t: NNRouteTree) -> FlightJSON {
    var o: [String: FlightJSON] = ["segment": .string(t.segment), "hints": .number(Double(t.hints)),
                                   "slots": .array(t.slots.map { .object(["key": .string($0.key), "node": canonical($0.node)]) })]
    o["paramType"] = t.paramType.map(FlightJSON.string)
    o["paramValue"] = t.paramValue.map(FlightJSON.string)
    return .object(o)
}

func errorJSON(_ e: FlightPayloadError) -> FlightJSON {
    switch e {
    case .missingRoot: return .object(["error": .string("missingRoot")])
    case .invalidRoot(let reason): return .object(["error": .string("invalidRoot"), "reason": .string(reason)])
    case .truncated: return .object(["error": .string("truncated")])
    }
}

func lazySummary(_ rows: NNLazyRows) -> FlightJSON {
    var keys: [FlightJSON] = [], index: [String: Int] = [:], kinds: [FlightJSON] = []
    for r in 0..<rows.count {
        let k = rows.key(r)
        let id = k.tag + "\u{0}" + k.className
        let kind: Int
        if let known = index[id] { kind = known } else {
            keys.append(.array([.string(k.tag), .string(k.className)]))
            kind = keys.count - 1
            index[id] = kind
        }
        kinds.append(.number(Double(kind)))
    }
    return .object(["rows": .number(Double(rows.count)), "keys": .array(keys), "kinds": .array(kinds)])
}

func lazyRows(_ nodes: [NNNode], _ out: inout [FlightJSON]) {
    for node in nodes {
        switch node {
        case .lazyRows(let rows): out.append(lazySummary(rows))
        case .element(_, _, let props, let children), .client(_, _, let props, let children):
            lazyProps(props, &out)
            lazyRows(children, &out)
        case .suspense(let fallback, let children):
            lazyRows(fallback, &out)
            lazyRows(children, &out)
        default: break
        }
    }
}

func lazyProps(_ props: NNObject, _ out: inout [FlightJSON]) {
    for k in props.keys.sorted(by: utf16Less) { lazyValue(props[k]!, &out) }
}

func lazyValue(_ v: NNValue, _ out: inout [FlightJSON]) {
    switch v {
    case .array(let a): a.forEach { lazyValue($0, &out) }
    case .object(let o): lazyProps(o, &out)
    case .nodes(let n): lazyRows(n, &out)
    default: break
    }
}

/// Props kept as JSON text (FlightTreeBuilder.jsonListMinimum), in tree order as `lazyRows` walks: [key, item count].
/// `whole` writes them as parsed, so this is what shows that both ports took that path, at the same threshold.
func jsonTexts(_ nodes: [NNNode], _ out: inout [FlightJSON]) {
    for node in nodes {
        switch node {
        case .element(_, _, let props, let children), .client(_, _, let props, let children):
            jsonTextProps(props, &out)
            jsonTexts(children, &out)
        case .suspense(let fallback, let children):
            jsonTexts(fallback, &out)
            jsonTexts(children, &out)
        default: break
        }
    }
}

func jsonTextProps(_ props: NNObject, _ out: inout [FlightJSON]) {
    for k in props.keys.sorted(by: utf16Less) {
        switch props[k]! {
        case .tagged(NNValue.jsonType, let text):
            let parsed = try? FlightJSONReader.parse(ArraySlice(text.utf8), revive: false)
            let items: Int
            if case .array(let a)? = parsed { items = a.count } else { items = -1 }
            out.append(.array([.string(k), .number(Double(items))]))
        case .array(let a): a.forEach { jsonTextProps(["": $0], &out) }
        case .object(let o): jsonTextProps(o, &out)
        case .nodes(let n): jsonTexts(n, &out)
        default: break
        }
    }
}

/// The key order of every props object and object value with 2 or more members, in tree order (lazy rows' too): what
/// `Object.keys` gives in JS, which the canonical (sorted) `whole` does not show. Order-dependent on purpose.
func keyOrders(_ nodes: [NNNode], _ out: inout [FlightJSON]) {
    for node in nodes {
        switch node {
        case .element(_, _, let props, let children), .client(_, _, let props, let children):
            keyOrders(props, &out)
            keyOrders(children, &out)
        case .suspense(let fallback, let children):
            keyOrders(fallback, &out)
            keyOrders(children, &out)
        case .lazyRows(let rows): keyOrders(rows.nodes, &out)
        default: break
        }
    }
}

func keyOrders(_ object: NNObject, _ out: inout [FlightJSON]) {
    if object.count > 1 { out.append(.array(object.keys.map(FlightJSON.string))) }
    for (_, v) in object { keyOrders(v, &out) }
}

func keyOrders(_ v: NNValue, _ out: inout [FlightJSON]) {
    switch v {
    case .array(let a): a.forEach { keyOrders($0, &out) }
    case .object(let o): keyOrders(o, &out)
    case .nodes(let n): keyOrders(n, &out)
    default: break
    }
}

func flightRecords(_ name: String, _ bytes: Data, _ map: NNModuleMap, _ out: inout String) {
    for mode in ["json", "none"] {
        let m: NNModuleMap? = mode == "json" ? map : nil
        var o: [String: FlightJSON] = ["case": .string(name), "map": .string(mode)]
        do {
            let whole = try Flight.parse(bytes, moduleMap: m)
            o["whole"] = canonical(whole)
            var lazy: [FlightJSON] = []
            lazyRows(whole.tree, &lazy)
            o["lazy"] = .array(lazy)
            var texts: [FlightJSON] = []
            jsonTexts(whole.tree, &texts)
            if !texts.isEmpty { o["jsonText"] = .array(texts) } // only fixtures/json-lists.rsc has such lists
            var orders: [FlightJSON] = []
            keyOrders(whole.tree, &orders)
            o["order"] = .array(orders)
        } catch {
            o["whole"] = errorJSON(error as! FlightPayloadError)
            o["lazy"] = .array([])
        }
        let half = FlightStreamParser(moduleMap: m)
        half.feed(Data(bytes.prefix(bytes.count / 2)))
        o["half"] = canonical(half.snapshot())
        do {
            o["loading"] = canonical(try Flight.parseLoadingState(bytes, moduleMap: m, depth: 1))
        } catch {
            o["loading"] = errorJSON(error as! FlightPayloadError)
        }
        out += FlightJSON.object(o).text + "\n"
    }
}

var flight = ""
var i = 5
while i + 2 < arguments.count {
    let name = arguments[i]
    let captures = URL(fileURLWithPath: arguments[i + 1])
    let map = try! NNModuleMap(json: Data(contentsOf: URL(fileURLWithPath: arguments[i + 2]).appendingPathComponent("module-map.json")))
    for rel in rscFiles(captures) { flightRecords("\(name)/\(rel)", try! Data(contentsOf: captures.appendingPathComponent(rel)), map, &flight) }
    i += 3
}
let fixturesMap = try! NNModuleMap(json: Data(contentsOf: fixturesRef.appendingPathComponent("module-map.json")))
for rel in rscFiles(flightFixtures) { flightRecords("fixtures/\(rel)", try! Data(contentsOf: flightFixtures.appendingPathComponent(rel)), fixturesMap, &flight) }

/// Payloads for the lazy-row scanner (only fixtures/list.rsc has a long list): the harness's outlined-row cases and
/// inline rows at the 90 % homogeneity boundary. Built character for character as the Kotlin writer builds them.
func synthetic() -> [(String, String)] {
    func root(_ rsc: String) -> String { #"0:{"f":[[["",{}],["# + rsc + #",{},null,false,null],null,false]],"b":"t"}"# + "\n" }
    func hex(_ i: Int) -> String { String(i + 0x10, radix: 16) }
    func outline(_ rows: Int, _ row: String) -> String {
        (0..<rows).map { hex($0) + ":" + row + "\n" }.joined()
            + root(#"["$","ul",null,{"children":["# + (0..<rows).map { "\"$L" + hex($0) + "\"" }.joined(separator: ",") + "]}]")
    }
    func inline(_ rows: Int, _ odd: Int) -> String {
        let items: [String] = (0..<rows).map { (i: Int) -> String in
            let cls: String = i < odd ? "b" : "a"
            return #"["$","li",null,{"className":""# + cls + #"","children":""# + String(i) + "\"}]"
        }
        let list: String = items.joined(separator: ",")
        return root(#"["$","ul",null,{"children":["# + list + "]}]")
    }
    let li = #"["$","li",null,{"children":"x"}]"#
    return [
        ("outline-64", outline(64, li)),
        ("outline-63", outline(63, li)),
        ("outline-missing-ref", outline(64, #"["$","li",null,{"children":"$L9"}]"#)),
        ("outline-hoisted", outline(64, #"["$","li",null,{"children":["$","title",null,{"children":"t"}]}]"#)),
        ("outline-server-ref", outline(64, #"["$","li",null,{"action":"$h9","children":"x"}]"#)),
        ("outline-dollar-strings", outline(64, #"["$","li",null,{"title":"\"$5 off\"","children":"$$ \\\"$9\\\""}]"#)),
        ("inline-70-7", inline(70, 7)),
        ("inline-70-8", inline(70, 8)),
        ("inline-300", inline(300, 1)),
    ]
}
for (name, text) in synthetic() { flightRecords("synthetic/\(name)", Data(text.utf8), NNModuleMap.empty, &flight) }
try! flight.write(to: outDir.appendingPathComponent("flight.jsonl"), atomically: true, encoding: .utf8)

// MARK: - Styles

/// Rounded to 1e-9 (see the header); -0 prints as 0 either way.
func num(_ d: Double) -> FlightJSON { .number(exact || !d.isFinite ? d : (d * 1e9).rounded() / 1e9) }

func colorJSON(_ c: NNColor) -> FlightJSON {
    var o: [String: FlightJSON] = ["rgba": .array([c.r, c.g, c.b, c.a].map(num))]
    if c.displayP3 { o["p3"] = .bool(true) }
    return .object(o)
}

func value(_ v: NNStyleValue) -> FlightJSON {
    switch v {
    case .number(let n): return num(n)
    case .percent(let n): return .object(["%": num(n)])
    case .em(let n): return .object(["em": num(n)])
    case .rem(let n): return .object(["rem": num(n)])
    case .viewport(let n, let height): return .object([height ? "vh" : "vw": num(n)])
    case .multiplier(let n): return .object(["x": num(n)])
    case .color(let c): return colorJSON(c)
    case .keyword(let k): return .string(k)
    case .list(let items): return .array(items.map(value))
    case .object(let o): return .object(["obj": .object(o.mapValues(value))])
    case .template(let t): return .object(["css": .string(t)])
    }
}

func materialJSON(_ m: NNMaterial) -> FlightJSON {
    .object(["kind": .string(m.kind.rawValue), "color": m.color.map(colorJSON) ?? .null, "blur": num(m.blurRadius), "reason": .string(m.reason)])
}

func declsJSON(_ list: [NNDecl]) -> FlightJSON {
    .array(list.enumerated()
        .sorted { $0.element.prop.rawValue != $1.element.prop.rawValue ? $0.element.prop.rawValue < $1.element.prop.rawValue : $0.offset < $1.offset }
        .map { .array([.string($0.element.prop.name), value($0.element.value)]) })
}

func tableRecord(_ name: String, _ t: NNStyleTable) -> String {
    let o: [String: FlightJSON] = [
        "table": .string(name),
        "rem": num(t.rem),
        "inherited": .array(NNProp.allCases.filter { t.inherited[$0.rawValue] }.map { .string($0.name) }),
        "fonts": .object(t.fonts.mapValues { faces in
            .array(faces.map { f in
                .object(["weight": .array([num(f.weight.lowerBound), num(f.weight.upperBound)]), "italic": .bool(f.italic),
                         "files": .array(f.files.map(FlightJSON.string))])
            })
        }),
        "keyframes": .object(t.keyframes.mapValues { frames in
            .array(frames.map { .object(["offset": num($0.offset), "decls": declsJSON($0.decls)]) })
        }),
        "relationClasses": .array(t.relationClasses.sorted(by: utf16Less).map(FlightJSON.string)),
        "relationAttributes": .array(t.relationAttributes.sorted(by: utf16Less).map(FlightJSON.string)),
        "initialVars": .object(t.initialVars.mapValues(FlightJSON.string)),
        // what islands' getComputedStyle(<html>).getPropertyValue reads (light, dark)
        "customVars": .object(Dictionary(uniqueKeysWithValues: t.customVarNames.map { n in
            (n, FlightJSON.array([.string(t.customVar(n, inherited: nil, dark: false)), .string(t.customVar(n, inherited: nil, dark: true))]))
        })),
    ]
    return FlightJSON.object(o).text + "\n"
}

func elementRecord(_ fixture: String, _ path: String, _ rules: NNRuleSet, _ c: NNComputedStyle) -> String {
    var style: [String: FlightJSON] = [:]
    for p in NNProp.allCases where c[p] != NNProp.initial[p.rawValue] { style[p.name] = value(c[p]) }
    var o: [String: FlightJSON] = ["fixture": .string(fixture), "path": .string(path), "style": .object(style)]
    if !c.native.isEmpty { o["native"] = .object(c.native.mapValues(FlightJSON.string)) }
    if c.material != .none { o["material"] = materialJSON(c.material) }
    if c.listItem { o["listItem"] = .bool(true) }
    if !rules.unknownClasses.isEmpty { o["unknown"] = .array(rules.unknownClasses.map(FlightJSON.string)) }
    o["dep"] = .number(Double(rules.dependency.rawValue))
    return FlightJSON.object(o).text + "\n"
}

/// A test DOM node (Tests/Style/LabConformance.swift `LabNode`).
final class GoldenLabNode: NNStyleNode {
    let styleTag: String
    let classes: [String]
    let attrs: [String: String]
    weak var parent: GoldenLabNode?
    var children: [GoldenLabNode] = []
    let hidden: Bool
    var state: NNElementState = []

    init(_ json: [String: Any]) {
        styleTag = json["tag"] as! String
        classes = json["cls"] as! [String]
        attrs = json["attrs"] as? [String: String] ?? [:]
        hidden = json["hidden"] as? Bool ?? false
        children = (json["children"] as! [[String: Any]]).map(GoldenLabNode.init)
        children.forEach { $0.parent = self }
    }

    func hasClass(_ name: String) -> Bool { classes.contains(name) }
    func styleAttribute(_ name: String) -> String? { attrs[name] }
    var styleState: NNElementState { state.union(attrs["disabled"] != nil ? .disabled : []) }
    var styleParent: NNStyleNode? { parent }
    var styleChildren: [NNStyleNode] { children }
}

/// The two inline attributes the Chrome fixtures lost (Tests/Style/main.swift `inlineDecls`).
func inlineDecls(tag: String, cls: [String], parentTag: String?) -> [NNDecl] {
    if tag == "div", cls.isEmpty, parentTag == "body" { return [NNDecl(prop: .display, value: .keyword("none"))] }
    if tag == "img" { return NNInlineStyle.decls(["color": "transparent"]) }
    return []
}

var styles = ""
let initial = NNComputedStyle.initial
styles += FlightJSON.object(["initial": .object(Dictionary(uniqueKeysWithValues: NNProp.allCases.map { ($0.name, value(initial[$0])) }))]).text + "\n"
let table = try! NNStyleTable(json: Data(contentsOf: styleFixtures.appendingPathComponent("styles.json")))
let lab = try! NNStyleTable(json: Data(contentsOf: styleFixtures.appendingPathComponent("styles-lab.json")))
styles += tableRecord("styles.json", table)
styles += tableRecord("styles-lab.json", lab)
styles += tableRecord("custom-vars.json", try! NNStyleTable(json: Data(contentsOf: styleFixtures.appendingPathComponent("custom-vars.json"))))

// The Chrome conformance fixtures, walked as Tests/Style/main.swift walks them.
for name in ["iphone17pro-light", "iphone17pro-dark", "landscape-dark", "ipad-light"] {
    let fixture = try! JSONSerialization.jsonObject(with: Data(contentsOf: styleFixtures.appendingPathComponent("\(name).json"))) as! [String: Any]
    let e = fixture["env"] as! [String: Any]
    let env = NNStyleEnv(dark: e["scheme"] as! String == "dark", width: e["width"] as! Double, height: e["height"] as! Double)
    func walk(_ node: [String: Any], parent: NNComputedStyle?, parentTag: String?, path: String) {
        let tag = node["tag"] as! String
        let cls = node["cls"] as! [String]
        let rules = table.rules(tag: tag, className: cls.joined(separator: " "))
        let c = NNStyleResolver.compute(rules, inline: inlineDecls(tag: tag, cls: cls, parentTag: parentTag), table: table, env: env, parent: parent)
        styles += elementRecord(name, path, rules, c)
        for (i, child) in (node["children"] as! [[String: Any]]).enumerated() {
            walk(child, parent: c, parentTag: tag, path: "\(path) > \(child["tag"]!)[\(i)]")
        }
    }
    walk(fixture["tree"] as! [String: Any], parent: nil, parentTag: nil, path: "html")
}

// The /styles-lab fixtures, with their hover and press states (Tests/Style/LabConformance.swift).
for name in ["light", "dark", "hover-group", "press-rotate", "hover-scale"] {
    let fixture = try! JSONSerialization.jsonObject(with: Data(contentsOf: styleFixtures.appendingPathComponent("styles-lab-\(name).json"))) as! [String: Any]
    let env = NNStyleEnv(dark: name == "dark", width: 402, height: 874)
    let root = GoldenLabNode(fixture["tree"] as! [String: Any])
    if let target = fixture["target"] as? [Int] {
        var node = root
        for i in target { node = node.children[i] }
        var e: GoldenLabNode? = node
        while let cur = e { cur.state = fixture["press"] as? Bool == true ? [.hover, .active] : [.hover]; e = cur.parent }
    }
    func walk(_ n: GoldenLabNode, parent: NNComputedStyle?, path: String) {
        let rules = lab.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                              parentClassName: n.parent?.classes.joined(separator: " ") ?? "")
        let inline = n.hidden ? [NNDecl(prop: .display, value: .keyword("none"))] : []
        let c = NNStyleResolver.compute(rules, inline: inline, table: lab, env: env, state: n.styleState, node: n, parent: parent)
        styles += elementRecord("styles-lab-\(name)", path, rules, c)
        for (i, child) in n.children.enumerated() { walk(child, parent: c, path: "\(path)>\(child.styleTag)[\(i)]") }
    }
    walk(root, parent: nil, path: "html")
}
// The HTML batch (Tests/Style/HTMLBatch.swift): /html-lab's classes with the query containers around each element
// (`size` = a container's laid-out content box) and list items' ::marker styles.
let batch = try! NNStyleTable(json: Data(contentsOf: styleFixtures.appendingPathComponent("html-batch.json")))
styles += tableRecord("html-batch.json", batch)
do {
    let fixture = try! JSONSerialization.jsonObject(with: Data(contentsOf: styleFixtures.appendingPathComponent("html-batch-tree.json"))) as! [String: Any]
    let e = fixture["env"] as! [String: Double]
    let env = NNStyleEnv(dark: false, width: e["width"]!, height: e["height"]!)
    let root = GoldenLabNode(fixture["tree"] as! [String: Any])
    func walk(_ n: GoldenLabNode, _ json: [String: Any], parent: NNComputedStyle?, containers: NNContainers, path: String) {
        let rules = batch.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                                parentClassName: n.parent?.classes.joined(separator: " ") ?? "")
        let c = NNStyleResolver.compute(rules, table: batch, env: env, node: n, parent: parent, containers: containers)
        styles += elementRecord("html-batch", path, rules, c)
        if json["marker"] as? Bool == true {
            let m = NNStyleResolver.compute(rules, table: batch, env: env, node: n, parent: c, containers: containers, pseudo: .marker)
            styles += elementRecord("html-batch", path + "::marker", rules, m)
        }
        var inner = containers
        if let type = c[.containerType].keyword, type == "inline-size" || type == "size" {
            let name = c[.containerName].keyword ?? "none"
            let size = json["size"] as? [Double]
            inner = NNContainers([NNContainers.Container(names: name == "none" ? [] : name.split(separator: " ").map(String.init),
                                                         size: type == "size", width: size?[0], height: size.map { $0[1] })] + containers.list)
        }
        let kids = json["children"] as! [[String: Any]]
        for (i, child) in n.children.enumerated() { walk(child, kids[i], parent: c, containers: inner, path: "\(path)>\(child.styleTag)[\(i)]") }
    }
    walk(root, fixture["tree"] as! [String: Any], parent: nil, containers: NNContainers(), path: "html")
}
// css-next (Tests/Style/HTMLBatch.swift cssNextChecks): opacity modifiers, ::before/::after, backgrounds, shorthands
// expanded at runtime, inline styles
let next = try! NNStyleTable(json: Data(contentsOf: styleFixtures.appendingPathComponent("css-next.json")))
styles += tableRecord("css-next.json", next)
do {
    let fixture = try! jsonKeepingStyleOrder(Data(contentsOf: styleFixtures.appendingPathComponent("css-next-tree.json"))) as! [String: Any]
    let e = fixture["env"] as! [String: Double]
    let env = NNStyleEnv(dark: false, width: e["width"]!, height: e["height"]!)
    func walk(_ n: GoldenLabNode, _ json: [String: Any], parent: NNComputedStyle?, path: String) {
        let rules = next.rules(tag: n.styleTag, className: n.classes.joined(separator: " "),
                               parentClassName: n.parent?.classes.joined(separator: " ") ?? "")
        let raw = (json["style"] as? NNOrderedMap<Any> ?? [:]).mapValues { v -> Any in (v as? String).map { next.substituteRootVars($0, dark: false, keepUnknown: true) } ?? v }
        let state: NNElementState = json["state"] as? String == "hover" ? .hover : []
        let c = NNStyleResolver.compute(rules, inline: NNInlineStyle.decls(raw), inlineVars: NNInlineStyle.vars(raw), table: next, env: env,
                                        state: state, node: n, parent: parent)
        styles += elementRecord("css-next", path, rules, c)
        for (pseudo, label) in [(NNElementState.before, "::before"), (.after, "::after")] where rules.generates.contains(pseudo) {
            let ps = NNStyleResolver.compute(rules, table: next, env: env, state: state, node: n, parent: c, layoutParentDisplay: c.display, pseudo: pseudo)
            styles += elementRecord("css-next", path + label, rules, ps)
        }
        let kids = json["children"] as! [[String: Any]]
        for (i, child) in n.children.enumerated() { walk(child, kids[i], parent: c, path: "\(path)>\(child.styleTag)[\(i)]") }
    }
    let tree = fixture["tree"] as! [String: Any]
    walk(GoldenLabNode(tree), tree, parent: nil, path: "html")
}
// css-next-2 (Tests/Style/InlineParity.swift): every corpus declaration as a React inline style, byte for byte between
// the ports (the converter's warned ones too)
do {
    let parity = try! NNStyleTable(json: Data(contentsOf: styleFixtures.appendingPathComponent("inline-parity.json")))
    let cases = try! JSONSerialization.jsonObject(with: Data(contentsOf: styleFixtures.appendingPathComponent("inline-parity-cases.json"))) as! [[String: Any]]
    let env = NNStyleEnv(dark: false, width: 402, height: 874)
    let rules = parity.rules(tag: "div", className: "")
    for c in cases {
        let raw: NNOrderedMap<Any> = [c["key"] as! String: c["value"]!] // a string, or a React number (`label` names it)
        let s = NNStyleResolver.compute(rules, inline: NNInlineStyle.decls(raw), table: parity, env: env, parent: .initial)
        styles += elementRecord("inline-parity", "\(c["key"] as! String): \(c["label"] as? String ?? c["value"] as! String)", rules, s)
    }
}
try! styles.write(to: outDir.appendingPathComponent("styles.jsonl"), atomically: true, encoding: .utf8)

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

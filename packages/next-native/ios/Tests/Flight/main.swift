// Conformance and performance harness for the Flight parser (macOS). Built and run by run.sh:
//   flight-tests <capturesDir> <outDir> [--bench]
// <outDir> holds make-reference.ts output: cases.json, module-map.json and ref/<name>.json (the reference parser's
// result normalized to what NNRoutePayload expresses, as canonical JSON). Every case is parsed whole and fed in
// 1-, 7- and 64-byte chunks; each result must equal the reference text exactly.

import Compression
import Foundation

struct TestCase: Decodable {
    let name: String
    let file: String
    let map: String   // "json" | "paths" | "none"
    let prefix: Int?  // parse only the first N bytes and snapshot without finish()
    let ref: String
}

let capturesDir = URL(fileURLWithPath: CommandLine.arguments[1])
let outDir = URL(fileURLWithPath: CommandLine.arguments[2])
let runBench = CommandLine.arguments.contains("--bench")
let moduleMapData = try! Data(contentsOf: outDir.appendingPathComponent("module-map.json"))
let jsonMap = try! NNModuleMap(json: moduleMapData)
let pathsMap = NNModuleMap(paths: (try! JSONSerialization.jsonObject(with: moduleMapData) as! [String: [String: Any]])
    .compactMapValues { $0["path"] as? String })
nonisolated(unsafe) var failures: [String] = [] // single-threaded harness

func check(_ ok: Bool, _ what: @autoclosure () -> String) {
    if !ok { failures.append(what()) }
}

func moduleMap(_ mode: String) -> NNModuleMap? {
    switch mode {
    case "json": return jsonMap
    case "paths": return pathsMap
    default: return nil
    }
}

/// Parses `bytes`: whole via `Flight.parse` (chunk 0) or fed to a stream parser in `chunk`-byte pieces.
func parse(_ bytes: [UInt8], map: NNModuleMap?, chunk: Int, finish: Bool) -> NNRoutePayload {
    if chunk == 0 && finish { return try! Flight.parse(Data(bytes), moduleMap: map) }
    let parser = FlightStreamParser(moduleMap: map)
    let step = chunk == 0 ? max(bytes.count, 1) : chunk
    for start in stride(from: 0, to: bytes.count, by: step) {
        parser.feed(Data(bytes[start..<min(start + step, bytes.count)]))
    }
    if finish { parser.finish() }
    return parser.snapshot()
}

/// The payload in the reference parser's JSON shape (see make-reference.ts `normalize`).
func canonical(_ p: NNRoutePayload) -> String {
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
    return FlightJSON.object(o).text
}

func canonical(_ t: NNRouteTree) -> FlightJSON {
    var o: [String: FlightJSON] = ["segment": .string(t.segment), "hints": .number(Double(t.hints)),
                                   "slots": .array(t.slots.map { .object(["key": .string($0.key), "node": canonical($0.node)]) })]
    o["paramType"] = t.paramType.map(FlightJSON.string)
    o["paramValue"] = t.paramValue.map(FlightJSON.string)
    return .object(o)
}

func firstDifference(_ a: String, _ b: String) -> String {
    let x = Array(a.utf8), y = Array(b.utf8)
    let i = (0..<min(x.count, y.count)).first { x[$0] != y[$0] } ?? min(x.count, y.count)
    let context = { (s: [UInt8]) in String(decoding: s[max(0, i - 80)..<min(s.count, i + 80)], as: UTF8.self) }
    return "at byte \(i)\n      swift: …\(context(x))…\n  reference: …\(context(y))…"
}

nonisolated(unsafe) var sink = 0 // keeps benchmarked work observable

func microseconds(_ d: Duration) -> Double { Double(d.components.seconds) * 1e6 + Double(d.components.attoseconds) / 1e12 }

// First parse in the process (runtime metadata, page faults), before anything else warms up.
let coldData = try! Data(contentsOf: capturesDir.appendingPathComponent("build/index.rsc"))
let coldMicros = microseconds(ContinuousClock().measure { sink &+= try! Flight.parse(coldData, moduleMap: jsonMap).tree.count })

// MARK: - Conformance against the reference parser

let cases = try! JSONDecoder().decode([TestCase].self, from: Data(contentsOf: outDir.appendingPathComponent("cases.json")))
var incompleteCases: [String] = []
// exact-rules: with the build's own module map (a capture's: fixtures/ come from other builds), no client module is
// recognised by its shape (FlightTreeBuilder)
nonisolated(unsafe) var byShape: [String] = []
FlightTreeBuilder.recognisedByShape = { id, exportName in byShape.append("\(id)#\(exportName)") }
var mappedParses = 0
for c in cases {
    byShape = []
    defer { if c.map != "none" && c.file.hasPrefix(capturesDir.path + "/") { mappedParses += 1; check(byShape.isEmpty, "\(c.name) (map \(c.map)): recognised by shape, not the module map: \(Set(byShape).sorted())") } }
    let file = Array(try! Data(contentsOf: URL(fileURLWithPath: c.file)))
    let bytes = c.prefix.map { Array(file.prefix($0)) } ?? file
    let expected = try! String(contentsOf: outDir.appendingPathComponent("ref/\(c.ref).json"), encoding: .utf8)
    for chunk in [0, 1, 7, 64] {
        let payload = parse(bytes, map: moduleMap(c.map), chunk: chunk, finish: c.prefix == nil)
        let got = canonical(payload)
        if chunk == 0 && c.prefix == nil && !payload.isComplete { incompleteCases.append(c.name) }
        guard got != expected else { continue }
        let dump = outDir.appendingPathComponent("swift/\(c.ref).chunk\(chunk).json")
        try? FileManager.default.createDirectory(at: dump.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? got.write(to: dump, atomically: true, encoding: .utf8)
        failures.append("\(c.name) chunk \(chunk): differs \(firstDifference(got, expected))")
    }
}
print("conformance: \(cases.count) cases × 4 feedings (whole, 1, 7, 64 bytes) = \(cases.count * 4) parses vs reference")
print("module map: \(mappedParses) captures parsed with their build's map, checked for client modules recognised by shape")
FlightTreeBuilder.recognisedByShape = nil
let incompleteFiles = Set(incompleteCases.map { $0.prefix { $0 != " " } }).sorted()
print("full payloads with pending rows: \(incompleteFiles.isEmpty ? "none" : incompleteFiles.joined(separator: ", "))")

// MARK: - Streaming: a snapshot after every byte never fails and converges to the whole-buffer result

for rel in ["start/live.rsc", "start/live_truncated.rsc", "dev/index.rsc", "start/boom.rsc", "start/docs.nav.rsc",
            "start/blog-streaming.runtime-shell.rsc", "dev/docs.nav.rsc"] {
    guard let data = try? Data(contentsOf: capturesDir.appendingPathComponent(rel)) else { continue } // per capture set
    let bytes = Array(data)
    let parser = FlightStreamParser(moduleMap: jsonMap)
    var states = Set<String>()
    for b in bytes {
        parser.feed(Data([b]))
        states.insert(canonical(parser.snapshot()))
    }
    parser.finish()
    check(canonical(parser.snapshot()) == canonical(try! Flight.parse(Data(bytes), moduleMap: jsonMap)), "\(rel): byte-wise snapshot differs from whole parse")
    print("streaming \(rel): \(bytes.count) snapshots, \(states.count) distinct trees")
}

// MARK: - A root layout below the root segment (corpus-new-apps: next-intl's app/[locale]/layout.tsx)
// The layout's <html> arrives inside the segments' boundaries; the renderer makes it the document's root, the
// boundaries inside its <body> (MAIN wrapped the tree in html/body of its own: two bodies, 16 px of UA margin).
do {
    let seg = NNNode.element(tag: "nn-segment", key: nil, props: ["segment": .string("[locale]")], children: [])
    func segment(_ children: [NNNode]) -> NNNode { if case .element(let t, let k, let p, _) = seg { return .element(tag: t, key: k, props: p, children: children) }; return seg }
    let div = NNNode.element(tag: "div", key: nil, props: [:], children: [.text("hi")])
    let body = NNNode.element(tag: "body", key: nil, props: ["className": .string("b")], children: [div])
    let head = NNNode.element(tag: "head", key: nil, props: [:], children: [])
    let html = NNNode.element(tag: "html", key: nil, props: ["lang": .string("en"), "className": .string("f")], children: [head, body])
    let hoisted = NNNode.hoistedRoot([.text(" "), segment([html])])
    let want = NNNode.element(tag: "html", key: nil, props: ["lang": .string("en"), "className": .string("f")], children: [head,
        .element(tag: "body", key: nil, props: ["className": .string("b")], children: [segment([div])])])
    check(hoisted == want, "root layout below a segment: its html is the root, the boundary inside its body (\(String(describing: hoisted)))")
    check(NNNode.hoistedRoot([segment([segment([html])])]).map { if case .element(_, _, _, let c) = $0, case .element(_, _, _, let b) = c[1] { return b == [segment([segment([div])])] }; return false } == true,
          "two boundaries (the root segment's and [locale]'s) both move inside the body")
    check(NNNode.hoistedRoot([html]) == nil, "a root layout at the root: nothing to hoist")
    check(NNNode.hoistedRoot([segment([div])]) == nil, "no html below the boundaries: nothing to hoist")
    check(NNNode.unwrappedRootSegment(segment([html])) == segment([div]), "a re-rendered [locale] segment: the body's children")
    check(NNNode.unwrappedRootSegment(segment([div])) == segment([div]), "any other segment as it is")
    print("root layout below a segment: checked")
}

// MARK: - Swift-specific behaviour (no reference equivalent)

func payload(_ text: String, map: NNModuleMap? = nil) -> NNRoutePayload { try! Flight.parse(Data(text.utf8), moduleMap: map) }
func treeJSON(_ p: NNRoutePayload) -> String { FlightJSON.array(p.tree.map(\.flightJSON)).text }
let root = { (rsc: String) in #"0:{"f":[[["",{}],["# + rsc + #",{},null,false,null],null,false]],"b":"t"}"# + "\n" }

// Module map: SPEC shape, dev ids, unknown ids (ids looked up by path: every capture set has its own build).
let mapPaths = (try! JSONSerialization.jsonObject(with: moduleMapData) as! [String: [String: Any]]).compactMapValues { $0["path"] as? String }
let idOf = { (suffix: String) in mapPaths.first { $0.value.hasSuffix(suffix) }?.key ?? "missing:\(suffix)" }
// the app's own modules: "[project]/app/…", or "[project]/<app dir>/…" when Turbopack's root is a monorepo's (capture-app/)
let userModule = mapPaths.filter { $0.value.hasPrefix("[project]/") && !$0.value.contains("/node_modules/") }.min { $0.value < $1.value }!
let counter = jsonMap.resolve(id: userModule.key)
check(counter.path == userModule.value && counter.builtin == nil && counter.internal == nil, "resolve user module: \(counter)")
check(jsonMap.resolve(id: idOf("/layout-router.js")).internal == "layout-router", "resolve layout-router")
check(jsonMap.resolve(id: idOf("/image-component.js")).builtin == "next/image" && pathsMap.resolve(id: idOf("/app-dir/link.js")).builtin == "next/link",
      "resolve builtins")
let dev = NNModuleMap.empty.resolve(id: "[project]/node_modules/next/dist/client/app-dir/link.js [app-client] (ecmascript)")
check(dev.path == "[project]/node_modules/next/dist/client/app-dir/link.js" && dev.builtin == "next/link", "resolve dev id: \(dev)")
check(jsonMap.resolve(id: "424242") == (nil, nil, nil), "resolve unknown id")

// Map-provided classification applies to paths the built-in table does not know.
let customMap = try! NNModuleMap(json: Data(#"{"1":{"path":"[project]/lib/frame.js","builtin":null,"internal":"passthrough"},"2":{"path":"[project]/lib/pic.js","builtin":"next/image","internal":null}}"#.utf8))
let custom = payload(#"1:I[1,[],"Frame"]"# + "\n" + #"2:I[2,[],"default"]"# + "\n"
    + root(#"["$","main",null,{"children":["$","$L1",null,{"children":["$","$L2",null,{"src":"/a.png","children":"x"}]}]}]"#), map: customMap)
check(treeJSON(custom) == #"[{"children":[{"builtin":"next/image","children":[{"t":"text","v":"x"}],"export":"default","id":"2","modulePath":"[project]/lib/pic.js","props":{"src":"/a.png"},"t":"client"}],"props":{},"t":"el","tag":"main"}]"#,
      "map-provided internal/builtin: \(treeJSON(custom))")

// next-conformance-10: a client prop holding itself (React writes the self-reference as a path into its row,
// segment-cache/basic's /cycle): converting it never ended (both apps crashed); now a `Cycle` back-reference inside the
// object marked `$nnId` (islands revive one object)
let cycleMap = try! NNModuleMap(json: Data(#"{"2":{"path":"[project]/app/cycle/client.tsx","builtin":null,"internal":null}}"#.utf8))
let cycle = payload(#"2:I[2,[],"ClientComponent"]"# + "\n" + #"9:["$","$L2",null,{"testProp":{"self":"$9:props:testProp"}}]"# + "\n"
    + root(#"["$","main",null,{"children":"$L9"}]"#), map: cycleMap)
// antigravity-security M10: an element row holding itself (no React server writes one; a hostile payload may) renders
// once and ends (MAIN: a stack overflow, the app crashed); a row referenced twice side by side still renders twice
let selfElement = payload(#"9:["$","div",null,{"children":["x","$L9"]}]"# + "\n" + root(#"["$","main",null,{"children":"$L9"}]"#))
check(treeJSON(selfElement) == #"[{"children":[{"children":[{"t":"text","v":"x"}],"props":{},"t":"el","tag":"div"}],"props":{},"t":"el","tag":"main"}]"#,
      "an element row holding itself: \(treeJSON(selfElement))")
// skeptic: an element row whose type is its own row (or two rows naming each other as type) renders nothing and ends
// (the guard saw only the row, not the type: a stack overflow, the parser exited 138)
let selfType = payload(#"9:["$","$9",null,{}]"# + "\n" + root(#"["$","main",null,{"children":"$9"}]"#))
check(treeJSON(selfType) == #"[{"children":[],"props":{},"t":"el","tag":"main"}]"#, "an element row typed by itself: \(treeJSON(selfType))")
let typeLoop = payload(#"8:["$","$9",null,{}]"# + "\n" + #"9:["$","$8",null,{}]"# + "\n" + root(#"["$","main",null,{"children":["$8","$9"]}]"#))
check(treeJSON(typeLoop) == #"[{"children":[],"props":{},"t":"el","tag":"main"}]"#, "two rows typed by each other: \(treeJSON(typeLoop))")
// reorder-followups-skeptic: an array row holding itself as a user client component's children (childNodes walks the
// nested arrays itself) renders its item once and ends, as a host element's children do (MAIN: a stack overflow, exit 138)
let selfKids = payload(#"2:I[2,[],"ClientComponent"]"# + "\n" + #"9:["x","$9"]"# + "\n"
    + root(#"["$","main",null,{"children":["$","$L2",null,{"children":"$9"}]}]"#), map: cycleMap)
check(treeJSON(selfKids) == #"[{"children":[{"children":[{"t":"text","v":"x"}],"export":"ClientComponent","id":"2","modulePath":"[project]/app/cycle/client.tsx","props":{"$nnDepth":0,"$nnKids":[[1,"0"]]},"t":"client"}],"props":{},"t":"el","tag":"main"}]"#, "an array row holding itself as client children: \(treeJSON(selfKids))")
let twice = payload(#"9:["$","i",null,{}]"# + "\n" + root(#"["$","main",null,{"children":["$L9","$L9"]}]"#))
check(treeJSON(twice) == #"[{"children":[{"children":[],"props":{},"t":"el","tag":"i"},{"children":[],"props":{},"t":"el","tag":"i"}],"props":{},"t":"el","tag":"main"}]"#,
      "a row referenced twice: \(treeJSON(twice))")
// app-router-conformance-21: the back-reference closes on the prop itself (Chrome `testProp.self === testProp`; it was one
// level down), also from deeper inside it and through an array; a reference to an object already converted elsewhere
// (not enclosing) is still a copy
check(treeJSON(cycle).contains(#""testProp":{"$nnId":"9:props:testProp","self":{"$type":"Cycle","value":"9:props:testProp"}}"#), "a self-referencing prop: \(treeJSON(cycle))")
let deeper = payload(#"2:I[2,[],"ClientComponent"]"# + "\n" + #"9:["$","$L2",null,{"p":{"x":{"up":"$9:props:p"}},"list":[{"me":"$9:props:list:0"}],"q":{"n":1},"r":"$9:props:q"}]"# + "\n"
    + root(#"["$","main",null,{"children":"$L9"}]"#), map: cycleMap)
check(treeJSON(deeper).contains(#""p":{"$nnId":"9:props:p","x":{"up":{"$type":"Cycle","value":"9:props:p"}}}"#)
      && treeJSON(deeper).contains(#""list":[{"$nnId":"9:props:list:0","me":{"$type":"Cycle","value":"9:props:list:0"}}]"#)
      && treeJSON(deeper).contains(#""q":{"n":1},"r":{"n":1}"#), "enclosing references: \(treeJSON(deeper))")
// the element inside another row's markup (a segment prefetch's answer: "$b:…:props:children:0:props:testProp")
let nested = payload(#"2:I[2,[],"ClientComponent"]"# + "\n" + #"9:["$","div",null,{"children":[["$","$L2",null,{"testProp":{"self":"$9:props:children:0:props:testProp"}}]]}]"# + "\n"
    + root(#"["$","main",null,{"children":"$L9"}]"#), map: cycleMap)
check(treeJSON(nested).contains(#""testProp":{"$nnId":"9:props:children:0:props:testProp","self":{"$type":"Cycle","value":"9:props:children:0:props:testProp"}}"#), "a self-reference in markup: \(treeJSON(nested))")
// app-router-conformance-21 fix: a cycle entered through a second prop closes on that prop (`{a, b}`, `a.b = b`,
// `b.a = a`: `p.b.a.b === p.b`; it was one level down), and an array that holds itself is one array (`arr.push(arr)`:
// `{"$nnId", "$nnArr"}`; the inner reference was lost)
let mutual = payload(#"2:I[2,[],"ClientComponent"]"# + "\n" + #"9:["$","$L2",null,{"a":{"name":"a","b":{"name":"b","a":"$9:props:a"}},"b":"$9:props:a:b"}]"# + "\n"
    + root(#"["$","main",null,{"children":"$L9"}]"#), map: cycleMap)
check(treeJSON(mutual).contains(#""a":{"$nnId":"9:props:a","b":{"a":{"$type":"Cycle","value":"9:props:a"},"name":"b"},"name":"a"}"#)
      && treeJSON(mutual).contains(#""b":{"$nnId":"9:props:a:b","a":{"b":{"$type":"Cycle","value":"9:props:a:b"},"name":"a"},"name":"b"}"#), "a mutual cycle: \(treeJSON(mutual))")
let selfArray = payload(#"2:I[2,[],"ClientComponent"]"# + "\n" + #"9:["$","$L2",null,{"arr":[1,"$9:props:arr"],"plain":[1,2]}]"# + "\n"
    + root(#"["$","main",null,{"children":"$L9"}]"#), map: cycleMap)
check(treeJSON(selfArray).contains(#""arr":{"$nnArr":[1,{"$type":"Cycle","value":"9:props:arr"}],"$nnId":"9:props:arr"}"#)
      && treeJSON(selfArray).contains(#""plain":[1,2]"#), "an array holding itself: \(treeJSON(selfArray))")

// contrarian-review-merge sec (track 6): reference loops a broken or hostile payload can hold end (Kotlin twin: FlightTests).
// A row that is a path reference into a row that is one back recursed deref -> unwrap -> deref until the stack overflowed
// (SIGBUS); a row loop as the staleTime `s` / `d` spun forever in firstNumber
let pathLoop = payload(#"1:"$2:a""# + "\n" + #"2:"$1:a""# + "\n" + root(#"["$","main",null,{"children":"$1:a"}]"#))
check(treeJSON(pathLoop).contains(#""tag":"main""#), "a path-reference loop between rows ends: \(treeJSON(pathLoop))")
let selfPath = payload(#"1:"$1:a""# + "\n" + root(#"["$","main",null,{"children":"$1:a"}]"#))
check(treeJSON(selfPath).contains(#""tag":"main""#), "a row that is a path reference into itself ends: \(treeJSON(selfPath))")
for key in ["s", "d", "l"] {
    let p = payload(#"1:"$2""# + "\n" + #"2:"$1""# + "\n" + #"0:{"P":null,"c":["",""],"q":"","i":false,"t":{},""# + key + #"":"$1","b":"x"}"# + "\n")
    check(p.staleTime == nil && p.dynamicStaleTime == nil, "a row loop as `\(key)` ends without a stale time")
}

// lucide-react's "use client" Icon (a server component's icon) is built as static SVG, never an island.
let lucideMap = try! NNModuleMap(json: Data(#"{"7":{"path":"[project]/node_modules/lucide-react/dist/esm/Icon.mjs","builtin":null,"internal":null}}"#.utf8))
let lucide = payload(#"7:I[7,[],"default"]"# + "\n" + root(#"["$","span",null,{"children":["$","$L7",null,{"icon":{"name":"plus","size":24,"node":[["path",{"d":"M5 12h14","key":"1ays0h"}],["path",{"d":"M12 5v14","key":"s699le"}]]},"className":"size-4","strokeWidth":1.5}]}]"#), map: lucideMap)
check(lucide.clientModules.isEmpty, "a lucide icon is no client module")
if case .element("span", _, _, let kids) = lucide.tree.first, case .element("svg", nil, let p, let shapes)? = kids.first {
    check(p["className"]?.string == "lucide lucide-plus size-4" && p["strokeWidth"]?.number == 1.5 && p["aria-hidden"]?.string == "true"
          && p["stroke"]?.string == "currentColor" && p["viewBox"]?.string == "0 0 24 24" && p["width"]?.number == 24,
          "lucide svg attributes: \(p)")
    check(shapes.count == 2 && shapes.first == .element(tag: "path", key: "1ays0h", props: ["d": .string("M5 12h14")], children: []),
          "lucide shapes: \(shapes)")
} else {
    check(false, "lucide icon → svg: \(treeJSON(lucide))")
}
check(NNModuleMap.empty.resolve(id: "[project]/node_modules/lucide-react/dist/esm/Icon.mjs [app-client] (ecmascript)").builtin == NNLucideIcon.builtin,
      "lucide in dev ids")

// Malformed rows become error nodes instead of failing the whole payload; halted rows stay pending.
let broken = payload("1:{oops\n2:I[\"x\"]\n3:\n" + root(#"["$","div",null,{"children":["$L1",["$","$L2",null,{}],"$L3","ok"]}]"#))
check(treeJSON(broken) == #"[{"children":[{"chunk":"1","message":"malformed Flight row 1","t":"error"},{"chunk":"2","message":"malformed I row","t":"error"},{"chunk":"3","t":"pending"},{"t":"text","v":"ok"}],"props":{},"t":"el","tag":"div"}]"#,
      "malformed rows: \(treeJSON(broken))")
check(!broken.isComplete, "halted row leaves the payload incomplete")

// An I row whose outlined string row (React 19.3) is missing is an error, never a module id like "$9".
let orphan = payload(#"1:I["$9",[],"default"]"# + "\n" + root(#"["$","$L1",null,{}]"#))
check(treeJSON(orphan) == #"[{"chunk":"1","message":"malformed I row","t":"error"}]"#, "I row with a missing string row: \(treeJSON(orphan))")

// Swift strings cannot hold an unpaired surrogate (JavaScript keeps it): it becomes U+FFFD.
check(treeJSON(payload(root(#"["$","p",null,{"children":"a\ud800b\udc00"}]"#))) == #"[{"children":[{"t":"text","v":"a\#u{FFFD}b\#u{FFFD}"}],"props":{},"t":"el","tag":"p"}]"#,
      "lone surrogates")

// Next's viewport export (SPEC §10.5): viewport-fit in the viewport meta, theme-color per color scheme by its media.
let themed = payload(root(##"["$","div",null,{"children":[["$","meta","0",{"name":"viewport","content":"width=device-width, initial-scale=1, viewport-fit=cover"}],"## +
    ##"["$","meta","1",{"name":"theme-color","media":"(prefers-color-scheme: light)","content":"#fff"}],"## +
    ##"["$","meta","2",{"name":"theme-color","media":"(prefers-color-scheme: dark)","content":"#0a0a0a"}],["$","meta","3",{"name":"theme-color","content":"red"}]]}]"##))
check(themed.metadata.viewport == "width=device-width, initial-scale=1, viewport-fit=cover"
      && themed.metadata.other == ["theme-color (prefers-color-scheme: light)": "#fff", "theme-color (prefers-color-scheme: dark)": "#0a0a0a", "theme-color": "red"],
      "viewport export metas: \(themed.metadata)")

// The document head (SPEC §4.2): head elements as inert nodes with HTML attributes, where Chrome's DOM has them: the
// route's metadata in <body> when streamed after the shell (a dynamic first load), in the head when prerendered (`S`);
// the layout's <head>, hoisted <title> / <link>, one async script per src; an inline <style> in <body>. Kotlin's twin.
func headSummary(_ p: NNRoutePayload) -> String {
    p.head.map { item -> String in
        guard case .element(let tag, _, let props, let c) = item.node else { return "?" }
        let attrs = props.keys.sorted().map { "\($0)=\(props[$0]?.string ?? "?")" }.joined(separator: ",")
        let text = c.compactMap { if case .text(let t) = $0 { t } else { nil } }.joined()
        return tag + (item.inBody ? "@body" : "") + "#\(item.depth)" + (attrs.isEmpty ? "" : " " + attrs) + "|" + text
    }.joined(separator: ";")
}
// The staleTime stream (`s`: X rows): the server yields updated values while it renders (a 'use cache' cacheLife inside
// Suspense: 4294967294, then 120); Next's resolveStaleAt takes the last (next-conformance-9; MAIN kept the first, so such
// prefetches never went stale). Android's FlightTests twin.
let staleSample = "7:X\n7:4294967294\n0:{\"b\":\"x\",\"s\":\"$7\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$\",\"p\",null,{\"children\":\"x\"}]}}}}\n7:120\n7:120\n7:C\n"
check(payload(staleSample).staleTime == 120, "staleTime: the stream's last value (\(String(describing: payload(staleSample).staleTime)))")
check(payload(String(staleSample.prefix(while: { $0 != "C" })).replacingOccurrences(of: "7:120\n7:120\n7:", with: "")).staleTime == 4294967294, "staleTime: the only value so far")
// Stream values own their bytes: a slice of the fed buffer kept a baked page's whole decoded payload alive after
// keepRows (the demo's /table: 13.3 MB; bench-refresh-landing). Android's FlightTests twin.
do {
    let fed = Array("7:X\n7:120\n8:X\n8:C5\n".utf8)
    let table = FlightChunkTable()
    table.add(FlightRow(id: 7, tag: UInt8(ascii: "X"), body: fed[3..<3], offset: 2))
    table.add(FlightRow(id: 7, tag: 0, body: fed[6..<9], offset: 6))
    table.add(FlightRow(id: 8, tag: UInt8(ascii: "X"), body: fed[13..<13], offset: 12))
    table.add(FlightRow(id: 8, tag: UInt8(ascii: "C"), body: fed[17..<18], offset: 16))
    func inFed(_ id: Int) -> Bool {
        guard case .stream(let last?)? = table[id] else { return true }
        return fed.withUnsafeBufferPointer { f in last.withUnsafeBufferPointer { l in l.baseAddress.map { $0 >= f.baseAddress! && $0 < f.baseAddress! + f.count } ?? false } }
    }
    func num(_ v: FlightValue?) -> Double? { if case .number(let n)? = v { n } else { nil } }
    check(!inFed(7) && !inFed(8) && num(table.lastStreamValue(7)) == 120 && num(table.lastStreamValue(8)) == 5
          && table.iterableValues(7)?.compactMap(num) == [120], "stream values own their bytes (not slices of the fed buffer)")
}
// Vary params (Next 16.4: each data node's `v` with the root's `r`, async iterables of the param names a segment read, 0 =
// the search params) and a static response's App Shell (`a`: the byte it ends at; its vary params are the values sent
// before it): what a prefetch shares across URLs of a route (segment-cache-protocol). Android's FlightTests twin.
let varyHead = "1:X\n1:C\n2:X\n3:X\n0:{\"b\":\"x\",\"a\":\"$@4\",\"r\":\"$1\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$\",\"p\",null,{\"children\":\"x\"}],\"v\":\"$2\"},\"c\":[[\"children\",{\"s\":\"__PAGE__\",\"d\":{\"r\":[\"$\",\"p\",null,{\"children\":\"y\"}],\"v\":\"$3\"}}]]}}}\n2:0\n"
// NEXT-16.4-ONLY: `a` as a number here: 16.5's array
let varySample = varyHead + "3:T2,id3:C\n2:C\n4:\(varyHead.utf8.count)\n"
func varyPayload(_ text: String) -> NNRoutePayload { try! Flight.parse(FlightDataBytes(Data(text.utf8)), moduleMap: nil, varyParams: true) }
let varied = varyPayload(varySample)
check(varied.varyParams == ["?", "id"] && varied.shellVaryParams == ["?"] && varied.shellBoundary == varyHead.utf8.count,
      "vary params: all \(String(describing: varied.varyParams)), the shell's \(String(describing: varied.shellVaryParams)) before \(String(describing: varied.shellBoundary))")
let lateLayout = varyPayload(varyHead + "2:T3,top3:T2,id3:C\n2:C\n4:[\(varyHead.utf8.count)]\n")
check(lateLayout.layoutVaryParams == ["?", "top"], "reusing a layout checks its late params but only the page shell's params")
let leaf = try! Flight.pageShell(Array(("~" + varyHead + "3:T2,id").utf8), length: varyHead.utf8.count, moduleMap: nil)
let varyMetadata = varyPayload(varySample.replacingOccurrences(of: #""t":{"t":"#, with: #""t":{"h":{"v":"$5"},"t":"#) + "5:X\n5:T6,tenant5:C\n")
check(varyMetadata.bodyVaryParams == ["?", "id"] && varyMetadata.varyParams == ["?", "id", "tenant"], "body and head vary separately")
if case .element("nn-segment", _, let props, _)? = leaf.tree.first {
    check(props["segment"]?.string == "__PAGE__", "read the shell page independently of its layout")
} else { check(false, "missing shell page") }
check(payload(varySample).varyParams == nil, "vary params: read only when asked (prefetches)")
// Next 16.5: `a` is the stage lengths (`[shell]`, `[shell, prefetch]`; `[]`: the shell is the whole response; no `a`:
// unstaged), as 16.5's captures/next-16.5-cache (start/blog-streaming.segment.rsc `[4764]`, start/about.segment.rsc `[]`)
let shellEnd = varyHead.utf8.count
for (a, want) in [("[\(shellEnd)]", shellEnd as Int?), ("[\(shellEnd),\(shellEnd + 9)]", shellEnd), ("[]", nil), ("null", nil)] {
    let p = varyPayload(varyHead + "3:T2,id3:C\n2:C\n4:\(a)\n")
    check(p.shellBoundary == want && p.shellVaryParams == (want == nil ? p.varyParams : ["?"]), "16.5 stage lengths \(a): shell boundary \(String(describing: p.shellBoundary))")
}
check(varyPayload(varySample.replacingOccurrences(of: "\"a\":\"$@4\",", with: "")).shellBoundary == nil, "16.5: no `a` (unstaged): no shell boundary")
// Next 16.5: the prefetch stage's `u` (the bytes before `a[1]`: a `u` row past it has not settled there; no `a[1]`: nil,
// which Next reads as true), as captures/next-16.5-cache web-apis/cookies/__PAGE__ (`u` true after `a` [4423,4423])
let uHead = varyHead.replacingOccurrences(of: "\"a\":\"$@4\",", with: "\"a\":\"$@4\",\"u\":\"$@5\",")
let uShell = uHead.utf8.count
for (tail, want) in [("5:true\n4:[\(uShell),\(uShell + 7)]\n", true as Bool?), ("4:[\(uShell),\(uShell)]\n5:true\n", false),
                     ("5:false\n4:[\(uShell),\(uShell + 8)]\n", false), ("4:[\(uShell)]\n5:true\n", nil)] {
    let p = varyPayload(uHead + tail)
    check(p.needsRuntimeRequest == !tail.contains("false") && p.prefetchNeedsRuntime == want && p.shellBoundary == uShell,
          "16.5 prefetch-stage u \(tail.debugDescription): \(String(describing: p.prefetchNeedsRuntime))")
}
check(varyPayload(varySample.replacingOccurrences(of: ",\"v\":\"$3\"", with: "")).varyParams == nil, "vary params: a data node without `v` says nothing")
// Cached navigations (Next 16.4 `cachedNavigations`, app-router-conformance-16): a staged navigation answer's static stage
// (`l`: its byte length), a complete answer that carries the stale time `s` (all of it), and the runtime prefetch a
// `prefetch = 'partial'` route's answer embeds (`p`: a byte stream of `o` chunks holding a payload of its own): what the
// router caches for the URL (NNPrefetcher.cacheNavigation). Android's FlightTests twin, the same payloads.
let stagedHead = "7:X\n9:R\n0:{\"q\":\"\",\"b\":\"x\",\"s\":\"$7\",\"l\":\"$@8\",\"p\":\"$9\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$\",\"p\",null,{\"children\":\"x\"}]}}}}\n7:120\n"
let stagedInner = "~0:{\"b\":\"x\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$\",\"p\",null,{\"children\":\"y\"}]}}}}\n"
let stagedSample = stagedHead + "9:o\(String(stagedInner.utf8.count, radix: 16)),\(stagedInner)9:C\n7:C\n8:\(stagedHead.utf8.count)\n"
let staged = payload(stagedSample)
check(staged.cachedStage == stagedHead.utf8.count && staged.runtimePrefetch == Array(stagedInner.utf8) && staged.staleTime == 120,
      "cached navigation: static stage \(String(describing: staged.cachedStage)), runtime prefetch \(staged.runtimePrefetch?.count ?? -1) bytes")
check(payload("#" + staleSample).cachedStage == .max && payload("#" + staleSample).isPartial == false, "cached navigation: a complete answer with `s`")
check(payload(varySample).cachedStage == nil && payload(varySample).runtimePrefetch == nil, "cached navigation: an answer without `l` / `s` / `p`")
// next dev's staged render (Cache Components, vt-forward-morph fix): the root's `_revealAfter` promise; until its row comes
// no stream snapshot shows (Next's render-tree.js finishPendingCacheNode defers the fill on it; NNRouter's `partial`).
// A rejected one reveals too (Next resolves on both). Android's FlightTests twin, the same payloads.
let revealHead = "0:{\"b\":\"x\",\"q\":\"\",\"_revealAfter\":\"$@5\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$\",\"$Sreact.suspense\",null,{\"fallback\":\"f\",\"children\":\"$L3\"}]}}}}\n"
func streamed(_ text: String) -> NNRoutePayload { parse(Array(text.utf8), map: nil, chunk: 0, finish: false) }
check(streamed(revealHead).awaitsReveal && streamed(revealHead + "3:\"y\"\n5:D\"$6\"\n").awaitsReveal, "reveal: pending before its row (debug rows of it too)")
check(!streamed(revealHead + "3:\"y\"\n5:\"$undefined\"\n").awaitsReveal && !payload(revealHead + "3:\"y\"\n5:\"$undefined\"\n").awaitsReveal, "reveal: settled by its row")
check(!streamed(revealHead + "5:E{\"digest\":\"d\"}\n").awaitsReveal, "reveal: a rejected promise reveals")
check(!streamed(revealHead.replacingOccurrences(of: "\"_revealAfter\":\"$@5\",", with: "")).awaitsReveal, "reveal: production answers have none")
// ... over next dev's own answers (captures/*-cache/dev: `"_revealAfter":"$@<id>"`, its row last): cut before that row
for name in (try? FileManager.default.contentsOfDirectory(atPath: capturesDir.appendingPathComponent("dev").path))?.sorted() ?? [] where name.hasSuffix(".nav.rsc") {
    let text = try! String(contentsOf: capturesDir.appendingPathComponent("dev/" + name), encoding: .utf8)
    guard let r = text.range(of: "\"_revealAfter\":\"$@") else { continue }
    let id = String(text[r.upperBound...].prefix { $0 != "\"" })
    let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
    guard let at = lines.lastIndex(where: { $0.hasPrefix(id + ":") && !$0.hasPrefix(id + ":D") }) else { check(false, "reveal: \(name) has no row for $@\(id)"); continue }
    let before = lines[..<at].joined(separator: "\n") + "\n"
    check(streamed(before).awaitsReveal && !streamed(text).awaitsReveal, "reveal: \(capturesDir.lastPathComponent)/dev/\(name) before / after row \(id)")
}
// An answer from a segment down (a navigation's router state tree): the root segment it does not render (`r` and `v`
// null) says nothing about vary params; the page's do (MAIN: nil, so another URL of the route never shared it).
let fromPage = varyPayload("1:X\n1:C\n3:X\n0:{\"b\":\"x\",\"r\":\"$1\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":null,\"p\":true,\"v\":null},\"c\":[[\"children\",{\"s\":\"__PAGE__\",\"d\":{\"r\":[\"$\",\"p\",null,{\"children\":\"y\"}],\"v\":\"$3\"}}]]}}}\n3:T2,id3:C\n")
check(fromPage.varyParams == ["id"], "vary params: an unrendered root segment (\(String(describing: fromPage.varyParams)))")
// A kept page's client state inside a <Suspense> boundary (app-router-conformance-16 fix): what a navigation cached leaves
// the boundary pending, so a kept page whose boundaries hold a client component or a field waits for the complete payload
// (NNRouter.mount); state outside them, Next's built-ins and text inside them do not count. Android's FlightTests twin.
let counterRef = NNClientRef(id: "1", modulePath: "components/counter.tsx", exportName: "Counter", builtin: nil)
let linkRef = NNClientRef(id: "2", modulePath: nil, exportName: "default", builtin: "next/link")
func keptPage(_ hole: [NNNode]) -> [NNNode] {
    [.element(tag: "main", key: nil, props: [:], children: [.client(counterRef, key: nil, props: [:], children: []), .element(tag: "input", key: nil, props: [:], children: []),
                                                            .suspense(fallback: [.text("Loading")], children: [.element(tag: "div", key: nil, props: [:], children: hole)])])]
}
check(!NNNode.holdsStateInBoundaries(keptPage([.text("Dynamic"), .client(linkRef, key: nil, props: [:], children: [.text("home")])])), "kept state: none inside the boundary")
check(NNNode.holdsStateInBoundaries(keptPage([.client(counterRef, key: nil, props: [:], children: [])])), "kept state: a client component inside the boundary")
check(!NNNode.holdsStateInBoundaries(keptPage([.client(counterRef, key: nil, props: [:], children: [])]), pending: []), "kept state: a client component in a boundary the payload does not leave pending (app-router-conformance-24)")
check(NNNode.holdsStateInBoundaries(keptPage([.element(tag: "textarea", key: nil, props: [:], children: [])])), "kept state: a field inside the boundary")
let innerPending = keptPage([.client(counterRef, key: nil, props: [:], children: []),
                             .suspense(fallback: [.text("time")], children: [.text("old")])])
check(!NNNode.holdsStateInBoundaries(innerPending, pending: [[.text("time")]]), "a resolved parent island does not keep a pending timestamp visible")
check(NNNode.holdsStateInBoundaries(innerPending, pending: [[.text("Loading")]]), "a pending parent protects its island")

let failedSlot = payload(#"""
1:I[1,[],"HTTPAccessFallbackBoundary"]
2:E{"digest":"NEXT_HTTP_ERROR_FALLBACK;404"}
0:{"c":["",""],"S":true,"t":{"t":{"s":"","d":{"r":["$","$L1",null,{"children":[["$","title",null,{"children":"Rejected"}],"$L2"],"notFound":[["$","title",null,{"children":"Unavailable"}],["$","p",null,{"children":"lost"}]]}]}},"h":{"r":["$","title",null,{"children":"Route"}]}},"b":"t"}
"""# + "\n")
check(failedSlot.head.filter { $0.tag == "title" }.map(\.text) == ["Unavailable", "Route"] &&
      failedSlot.metadata.title == "Unavailable", "root HTTP fallback head: \(headSummary(failedSlot))")
let headSample = #"""
1:"$Sreact.fragment"
2:I[1,[],"ViewportBoundary"]
3:I[1,[],"MetadataBoundary"]
4:"$Sreact.suspense"
0:{"c":["",""],"S":false,"t":{"t":{"s":"","d":{"r":["$","html",null,{"children":[["$","head",null,{"children":["$","meta",null,{"name":"csrf-token","content":"t"}]}],["$","body",null,{"children":[["$","title",null,{"children":["Hi ","there"]}],["$","style",null,{"dangerouslySetInnerHTML":{"__html":"p{color:red}"}}],["$","script",null,{"src":"/a.js","async":true}],["$","script",null,{"src":"/a.js","async":true}],["$","link",null,{"rel":"canonical","href":"/x","crossOrigin":"use-credentials"}],["$","p",null,{"children":"x"}]]}]]}]}},"h":{"r":["$","$1","h",{"children":[["$","$L2",null,{"children":[["$","meta","0",{"charSet":"utf-8"}]]}],["$","$L3",null,{"children":["$","div",null,{"hidden":true,"children":["$","$4",null,{"name":"Next.Metadata","children":[["$","title","0",{"children":"Route"}],["$","meta","1",{"name":"description","content":"d","httpEquiv":"$undefined"}]]}]}]}]]}]}},"b":"t"}
"""# + "\n"
check(headSummary(payload(headSample)) == "meta#-1 charset=utf-8|;title@body#-1|Route;meta@body#-1 content=d,name=description|;meta#0 content=t,name=csrf-token|;title#0|Hi there;style@body#0|p{color:red};script#0 async=,src=/a.js|;link#0 crossorigin=use-credentials,href=/x,rel=canonical|", "head items, streamed metadata: \(headSummary(payload(headSample)))")
check(headSummary(payload(headSample.replacingOccurrences(of: #""S":false"#, with: #""S":true"#))) == "meta#-1 charset=utf-8|;title#-1|Route;meta#-1 content=d,name=description|;meta#0 content=t,name=csrf-token|;title#0|Hi there;style@body#0|p{color:red};script#0 async=,src=/a.js|;link#0 crossorigin=use-credentials,href=/x,rel=canonical|",
      "head items, prerendered metadata: \(headSummary(payload(headSample.replacingOccurrences(of: #""S":false"#, with: #""S":true"#))))")
let headJSON = NNHeadItem.json(payload(headSample).head) // (formOp "head", the test dump: JSONSerialization takes it)
check(JSONSerialization.isValidJSONObject(headJSON) && ((headJSON["head"] as? [[String: Any]])?.last?["order"] as? [String]) == ["rel", "href", "crossorigin"],
      "the head as JSON (valid, attribute order kept): \(headJSON)")
check(treeJSON(payload(headSample)).contains("\"tag\":\"head\"") == false && payload(headSample).metadata.title == "Hi there",
      "the layout's <head> is no element of the tree; metadata keeps the last title")
// inline-scripts-and-roots fix: a page without islands starts JS only for scripts its document runs (Kotlin's twin):
// an inline classic one (the docs' theme script, a JavaScript type), not JSON-LD, a module, a src or an empty one
let runsSample = #"""
0:{"c":["",""],"S":true,"t":{"t":{"s":"","d":{"r":["$","html",null,{"children":[["$","head",null,{"children":[["$","script",null,{"type":"application/ld+json","dangerouslySetInnerHTML":{"__html":"{}"}}],["$","script",null,{"src":"/a.js","async":true}],["$","script",null,{"type":"module","dangerouslySetInnerHTML":{"__html":"m()"}}],["$","script",null,{"dangerouslySetInnerHTML":{"__html":" "}}],SLOT]}],["$","body",null,{"children":["$","p",null,{"children":"x"}]}]]}]}}},"b":"t"}
"""# + "\n"
func runs(_ slot: String) -> Bool { NNHeadItem.runsScripts(payload(runsSample.replacingOccurrences(of: "SLOT", with: slot)).head) }
check(!runs(#"["$","meta",null,{"name":"x","content":"y"}]"#), "JSON-LD, a src, a module, a blank script: JS does not start for them")
check(runs(#"["$","script",null,{"dangerouslySetInnerHTML":{"__html":"t()"}}]"#) && runs(#"["$","script",null,{"type":"text/JavaScript","dangerouslySetInnerHTML":{"__html":"t()"}}]"#),
      "an inline classic script (no type, a JavaScript type) starts JS on a page without islands")
do {
    let digest = String(repeating: "a", count: 40)
    let action = NNServerReference(.tagged(type: "ServerAction", value: "00" + digest))
    check(action?.clickRequest == #"{"id":"00\#(digest)","body":"[]"}"#, "zero-argument action")
    for id in ["40" + digest, "01" + digest, "80" + digest, "00", "00" + digest.uppercased()] {
        check(NNServerReference(.tagged(type: "ServerAction", value: id))?.clickRequest == nil, "unsupported click reference")
    }
    check(NNServerReference(.tagged(type: "BoundServerAction", value: "00" + digest + "\n[1]"))?.clickRequest == nil, "bound click")
}
// React dedupes only its resources (react-dom getResource / preload): a stylesheet link with precedence, an async script, a
// <style href precedence>, each by URL. Links of other rels sharing a URL are each kept: Chrome has the icon and the
// apple-touch-icon of one href, canonical and alternate of one URL, and two plain stylesheet links (not hoisted either:
// React renders a stylesheet link without precedence where it is).
let sharedURLs = payload(root(#"["$","div",null,{"children":[["$","link","a",{"rel":"icon","href":"/i.png"}],["$","link","b",{"rel":"apple-touch-icon","href":"/i.png"}],["$","link","c",{"rel":"canonical","href":"/en"}],["$","link","d",{"rel":"alternate","hrefLang":"en","href":"/en"}],["$","link","e",{"rel":"stylesheet","href":"/s.css","precedence":"next"}],["$","link","f",{"rel":"stylesheet","href":"/s.css","precedence":"next"}],["$","link","g",{"rel":"stylesheet","href":"/p.css"}],["$","link","h",{"rel":"stylesheet","href":"/p.css"}],["$","style","i",{"href":"c1","precedence":"next","children":"p{}"}],["$","style","j",{"href":"c1","precedence":"next","children":"p{}"}]]}]"#))
check(headSummary(sharedURLs) == "link#0 href=/i.png,rel=icon|;link#0 href=/i.png,rel=apple-touch-icon|;link#0 href=/en,rel=canonical|;link#0 href=/en,hreflang=en,rel=alternate|;link#0 data-precedence=next,href=/s.css,rel=stylesheet|;link@body#0 href=/p.css,rel=stylesheet|;link@body#0 href=/p.css,rel=stylesheet|;style#0 data-href=c1,data-precedence=next|p{}",
      "head items, only React's resources deduped by URL: \(headSummary(sharedURLs))")
do {
    let second = NNHeadItem(node: .element(tag: "style", key: nil, props: ["data-href": .string("c2"), "data-precedence": .string("next")],
                                          children: [.text("h2{}")]), inBody: false, depth: 1)
    let resources = [sharedURLs.head[7], second, sharedURLs.head[7], NNHeadItem.robotsNoindex]
    let visible = NNHeadItem.forDocument(resources)
    check(visible.count == 2 && visible[0].text == "p{}h2{}" && (visible[0].plain["attrs"] as? [String: String])?["data-href"] == "c1 c2",
          "style resources share a precedence in source order without repeating a URL")
    let kept = NNHeadItem.merge(resources, [], depth: 1)
    check(NNHeadItem.forDocument(kept).first?.text == "p{}", "a segment swap can remove one sheet in a group")
}
// as Chrome's DOM has them (react-dom stylesheetPropsFromRawProps): `precedence` as `data-precedence`, after the rest; a
// <style> resource's href as `data-href` (outerHTML, `link[data-precedence]` queries)
func headKeys(_ i: Int) -> [String] { if case .element(_, _, let p, _) = sharedURLs.head[i].node { p.keys } else { [] } }
check(headKeys(4) == ["rel", "href", "data-precedence"] && headKeys(7) == ["data-href", "data-precedence"],
      "resource attributes' names and order: \(sharedURLs.head.indices.map(headKeys))")

// next/script (next-script-strategies; Kotlin's twin): afterInteractive (the default) and lazyOnload scripts are islands of
// the shim with the inline code as `children` text and no server children; one in the layout's <head> goes first in
// <body>; beforeInteractive / worker stay builtin; the inert elements as before, a Script's `stylesheets` as head links.
let scriptMap = try! NNModuleMap(json: Data(#"{"9":{"path":"[project]/node_modules/next/dist/client/script.js","builtin":"next/script","internal":null}}"#.utf8))
let scriptSample = #"""
9:I[9,[],"default"]
0:{"c":["",""],"S":true,"t":{"t":{"s":"","d":{"r":["$","html",null,{"children":[["$","head",null,{"children":["$","$L9",null,{"src":"/p.js","data-domain":"x.com"}]}],["$","body",null,{"children":[["$","p",null,{"children":"x"}],["$","$L9",null,{"id":"i","children":"run()"}],["$","$L9",null,{"id":"z","strategy":"lazyOnload","dangerouslySetInnerHTML":{"__html":"lazy()"}}],["$","$L9",null,{"id":"b","strategy":"beforeInteractive","children":"early()"}],["$","$L9",null,{"src":"/w.js","strategy":"worker"}],["$","$L9",null,{"src":"/s.js","stylesheets":["/s.css"]}]]}]]}]}}},"b":"t"}
"""# + "\n"
let scripts = payload(scriptSample, map: scriptMap)
let scriptBody = nodes(scripts.tree) { if case .element("body", _, _, _) = $0 { return true }; return false }.first
func scriptSummary(_ n: NNNode) -> String {
    switch n {
    case .client(let ref, _, let props, let kids):
        let keys = props.keys.filter { !$0.hasPrefix("$") }.sorted().map { k in "\(k)=\(props[k]?.string ?? (props[k]?.object != nil ? "{}" : "?"))" }.joined(separator: ",")
        return "\(ref.builtin ?? "island")(\(keys))\(kids.isEmpty ? "" : "+\(kids.count)")"
    case .element(let tag, _, _, _): return tag
    default: return "?"
    }
}
if case .element("body", _, _, let kids)? = scriptBody {
    check(kids.map(scriptSummary).joined(separator: " ") == "island(data-domain=x.com,src=/p.js) p island(children=run(),id=i) island(dangerouslySetInnerHTML={},id=z,strategy=lazyOnload) next/script(id=b,strategy=beforeInteractive)+1 next/script(src=/w.js,strategy=worker) island(src=/s.js,stylesheets=?)",
          "next/script islands: \(kids.map(scriptSummary))")
} else { check(false, "next/script sample has a body: \(treeJSON(scripts))") }
check(NNHeadItem.runsScripts(scripts.head) && !NNHeadItem.runsScripts(scripts.head.filter { $0.plain["text"] as? String != "early()" }),
      "next/script: a beforeInteractive script starts JS, afterInteractive / lazyOnload ones (islands) do not")
check(headSummary(scripts) == "link#0 as=script,href=/p.js,rel=preload|;script@body#0 data-domain=x.com,data-nscript=afterInteractive,src=/p.js|;script@body#0 data-nscript=afterInteractive,id=i|run();script@body#0 data-nscript=lazyOnload,id=z|lazy();script#0 data-nscript=beforeInteractive,id=b|early();link#0 as=script,href=/s.js,rel=preload|;link#0 data-precedence=default,href=/s.css,rel=stylesheet|;script@body#0 data-nscript=afterInteractive,src=/s.js|",
      "next/script's inert elements: \(headSummary(scripts))")

// Root failures: parse throws, snapshot degrades to an empty payload.
func rootError(_ text: String) -> FlightPayloadError? {
    do { _ = try Flight.parse(Data(text.utf8), moduleMap: nil); return nil } catch { return error as? FlightPayloadError }
}
check(rootError("") == .missingRoot && rootError("1:\"x\"\n") == .missingRoot, "missing root")
check(rootError("0:E{\"digest\":\"d\",\"message\":\"boom\"}\n") == .invalidRoot("boom"), "error row as root")
check(rootError("0:[1]\n") == .invalidRoot("row 0 is not an object") && rootError("0:{\n") != nil, "non-object root")
let early = FlightStreamParser(moduleMap: nil)
early.feed(Data("1:\"$Sreact.fragment\"\n0:{\"f\"".utf8))
check(early.snapshot().tree.isEmpty && early.snapshot().kind == .unknown && !early.snapshot().isComplete, "snapshot before row 0")

// Routing (demo app, next dev): error.tsx catches the page's error; a route's loading state; segment depths.
func nodes(_ tree: [NNNode], where match: (NNNode) -> Bool) -> [NNNode] {
    tree.flatMap { node -> [NNNode] in
        let below: [NNNode]
        switch node {
        case .element(_, _, _, let c), .client(_, _, _, let c): below = c
        case .suspense(let f, let c): below = f + c
        case .lazyRows(let rows): below = rows.nodes
        default: below = []
        }
        return (match(node) ? [node] : []) + nodes(below, where: match)
    }
}
func texts(_ tree: [NNNode]) -> String {
    nodes(tree) { if case .text = $0 { return true }; return false }.map { if case .text(let t) = $0 { return t }; return "" }.joined()
}
let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("fixtures")

// A response cut short (flight-resilience; Android FlightTests): React ends every row, so bytes that stop inside one were
// cut. The cut row is never parsed (its JSON used to render "malformed Flight row N"), whole parses throw `.truncated`,
// snapshots and a stream's last snapshot show the whole rows; a cut exactly between rows is a whole payload (Next's static
// shells leave holes for rows they never send).
// A route composed from its segments' static prefetches (segment-cache-stage-2-per-segment, Flight.compose): Next 16.4.3's
// responses for /test's two segment request keys in segment-cache/basic (the page, the @nav slot's page), each a spine from
// the root that leaves the other slot out. Android's FlightTests twin.
func segmentPart(_ name: String) -> NNRoutePayload {
    try! Flight.parse(FlightDataBytes(Data(contentsOf: fixtures.appendingPathComponent("segments/\(name).flight"))), moduleMap: nil, varyParams: true)
}
let segPage = segmentPart("test-page"), segNav = segmentPart("test-nav")
let holes = { (p: NNRoutePayload) in nodes(p.tree) { if case .pending(let c) = $0 { c.hasPrefix("slot:") } else { false } }.count }
check(holes(segPage) == 1 && !texts(segPage.tree).contains("Static in nav") && texts(segNav.tree).contains("Static in nav"), "segments: each part leaves the other slot out")
let testKeys = ["/test/__PAGE__", "/test/@nav/__PAGE__"]
let composedRoute = Flight.compose([segPage, segNav], keys: testKeys)
check(composedRoute.map(holes) == 0 && composedRoute.map { ["Static in layout", "Static in page", "Static in nav", "Loading... [Dynamic in nav]"].allSatisfy(texts($0.tree).contains) } == true,
      "segments: the composed route has both slots (\(composedRoute.map { texts($0.tree) } ?? "nil"))")
check(composedRoute?.isComplete == false && composedRoute?.head == segPage.head && composedRoute?.varyParams == segPage.varyParams?.union(segNav.varyParams ?? []),
      "segments: the composed route's flags and head")
check(Flight.compose([segNav, segPage], keys: testKeys.reversed()).map { texts($0.tree) } == composedRoute.map { texts($0.tree) }, "segments: the parts' order does not matter")
check(Flight.compose([segPage], keys: [testKeys[0]])?.tree == segPage.tree, "segments: one part is itself")
// segment-cache/vary-params' /aaa: the root layout is app/[rootParam]/layout (the implicit root renders only its slot),
// prefetch inlining off (a response per segment, the head apart: `/_head`, no segment tree)
let rootParts = ["root-param-index", "root-param-layout", "root-param-page", "root-param-head"].map(segmentPart)
let rootRoute = Flight.compose(rootParts, keys: ["/_index", "/$d$rootParam", "/$d$rootParam/__PAGE__", "/$d$rootParam/__PAGE__/_head"])
check(rootRoute.map(holes) == 0 && rootRoute.map { texts($0.tree).contains("Root param page content - param: aaa") } == true && rootRoute?.head.isEmpty == false
      && rootParts[3].tree.isEmpty && !rootParts[3].head.isEmpty,
      "segments: an implicit root, a segment per key and the head apart (\(rootRoute.map { texts($0.tree) } ?? "nil"))")
// Next 16.5's navigation answer (proxy-prefix-rewrite-prefetch-loop's launch at /one/two, app-router-conformance-27): its
// main payload says no vary params (root `r` `$undefined`, `v` null); the runtime prefetch it embeds (`p`, `#` first) does,
// with its App Shell before `a[0]` counted after the marker: what NNPrefetcher.learn shares across the route. With the
// marker kept the cut ends a byte early, inside a row (the shell never parsed). Android's FlightTests twin.
let shellAnswer = segmentPart("shell-in-p")
let shellBytes = shellAnswer.runtimePrefetchPayload ?? []
let shellPayload = try? Flight.parse(FlightDataBytes(Data(shellBytes)), moduleMap: nil, varyParams: true)
let shellEnd165 = shellPayload?.shellBoundary ?? 0
check(shellAnswer.shellVaryParams == nil && shellAnswer.runtimePrefetch?.first == UInt8(ascii: "#") && shellBytes.first != UInt8(ascii: "#")
      && shellPayload?.shellVaryParams != nil && shellEnd165 > 0 && shellEnd165 < shellBytes.count
      && (try? Flight.parse(FlightDataBytes(Data(shellBytes.prefix(shellEnd165))), moduleMap: nil)) != nil
      && (try? Flight.parse(FlightDataBytes(Data((shellAnswer.runtimePrefetch ?? []).prefix(shellEnd165))), moduleMap: nil)) == nil,
      "16.5: the App Shell from `p` without its marker (vary params \(String(describing: shellPayload?.shellVaryParams)), \(shellEnd165) of \(shellBytes.count) bytes)")
// Two parallel slots whose layouts are segment request keys of their own (above Next's 2 KB inlining limit), each with a
// page key below at the same slot and depth (children@4): Next 16.4.3's six responses for the sc2 skeptic's /dash/sub
// (segment-cache-stage-2-per-segment-skeptic §2.2). Each page goes into its own slot's layout in any order of the parts
// (it filled the first children@4 met: the left page in the right layout, the left slot empty). Android's twin.
let dashNames = ["layout", "center", "left-layout", "left-page", "right-layout", "right-page"]
let dashKeys = ["/dash", "/dash/sub/__PAGE__", "/dash/@left/!KF9fU0xPVF9fKQ/sub", "/dash/@left/!KF9fU0xPVF9fKQ/sub/__PAGE__",
                "/dash/@right/!KF9fU0xPVF9fKQ/sub", "/dash/@right/!KF9fU0xPVF9fKQ/sub/__PAGE__"]
let dashParts = dashNames.map { segmentPart("dash-\($0)") }
// (the layouts carry filler text: the marker texts in the order drawn)
func dashMarkers(_ p: NNRoutePayload?) -> [String] {
    let all = p.map { texts($0.tree) } ?? ""
    return ["right layout", "right page", "center page", "left layout", "left page"]
        .compactMap { m in all.range(of: m).map { (m, $0.lowerBound) } }.sorted { $0.1 < $1.1 }.map(\.0)
}
// segment-cache/vary-params' /instant-loading/electronics/phone (Next 16.4.6, a response per key): [itemId]'s loading.tsx is
// the Suspense its own response renders inside the page's boundary; the page's response fills that boundary. The composed
// route keeps the loading state around the page (it was dropped: no loading state for a URL composed from the segment
// cache; app-router-conformance-19). Android's twin.
let loadingKeys = ["/_index", "/!KG1haW4p", "/!KG1haW4p/instant-loading", "/!KG1haW4p/instant-loading/$d$category",
                   "/!KG1haW4p/instant-loading/$d$category/$d$itemId", "/!KG1haW4p/instant-loading/$d$category/$d$itemId/__PAGE__"]
let loadingParts = ["index", "main", "section", "category", "item", "page"].map { segmentPart("instant-loading-\($0)") }
func pageUnderLoading(_ p: NNRoutePayload?) -> Bool { // (the builder's shape: the page's boundary, then the loading Suspense)
    guard let p else { return false }
    return nodes(p.tree) {
        guard case .element("nn-segment", _, let props, let children) = $0, props["segment"]?.string == "__PAGE__",
              children.count == 1, case .suspense(let fallback, let content) = children[0] else { return false }
        return texts(fallback) == "Loading item..." && !content.isEmpty
    }.count == 1
}
for order in [Array(0..<6), [5, 4, 3, 2, 1, 0]] {
    let composed = Flight.compose(order.map { loadingParts[$0] }, keys: order.map { loadingKeys[$0] })
    check(composed.map(holes) == 0 && pageUnderLoading(composed), "segments: a layout's loading state stays around the page another part fills, parts \(order)")
}
for order in [Array(0..<6), [0, 4, 5, 2, 3, 1], [5, 3, 1, 0, 4, 2]] {
    let dash = Flight.compose(order.map { dashParts[$0] }, keys: order.map { dashKeys[$0] })
    check(dash.map(holes) == 0 && dashMarkers(dash) == ["right layout", "right page", "center page", "left layout", "left page"],
          "segments: parallel slots each get their own page, parts \(order) (\(dashMarkers(dash)))")
}
// Halo's /presentations/photo/2 from /presentations (Next 16.4.6): the page's default and the @modal
// slot's intercepting page are sibling keys under (tabs), each carrying the presentations layout (one with @modal left
// out, one with children left out). The composed route shows the interception in @modal (a hole: the router took the
// prefetch for the URL's full page and pushed it; route-presentation-styles skeptic must-fix 7). Android's twin.
let modalKeys = ["/!KHRhYnMp", "/!KHRhYnMp/presentations/__DEFAULT__", "/!KHRhYnMp/presentations/@modal/!KF9fU0xPVF9fKQ/!KC4pcGhvdG8/$d$id/__PAGE__"]
let modalParts = ["layout", "default", "photo"].map { segmentPart("modal-tabs-\($0)") }
func segmentsNamed(_ p: NNRoutePayload?, _ name: String, slot: String? = nil) -> Int {
    p.map { nodes($0.tree) { if case .element("nn-segment", _, let props, _) = $0 { props["segment"]?.string == name && (slot == nil || props["slot"]?.string == slot) } else { false } }.count } ?? -1
}
for order in [[0, 1, 2], [0, 2, 1], [2, 1, 0]] {
    let composed = Flight.compose(order.map { modalParts[$0] }, keys: order.map { modalKeys[$0] })
    check(composed.map(holes) == 0 && segmentsNamed(composed, "(__SLOT__)", slot: "modal") == 1 && segmentsNamed(composed, "(.)photo") == 1
          && segmentsNamed(composed, "__DEFAULT__", slot: "children") == 1,
          "segments: sibling keys that share a layout fill each other's slots, parts \(order)")
}

func endsInsideRow(_ bytes: [UInt8]) -> Bool { var tokenizer = FlightTokenizer(); tokenizer.feed(bytes) { _ in }; return tokenizer.isCut }
let cutBase = Array(try! Data(contentsOf: fixtures.appendingPathComponent("error-boundary.rsc")))
let cutRows = cutBase.indices.filter { cutBase[$0] == 0x0A }
check(cutRows.count > 4 && (try? Flight.parse(Data(cutBase), moduleMap: nil)) != nil && !endsInsideRow(cutBase), "a whole capture is whole")
var cutWrong: [Int] = []
for n in [cutBase.count - 1, cutRows[2] + 1 + 3, cutRows[cutRows.count - 2] - 5, cutRows[1]] { // mid-row, an id alone, a row without its newline
    let error = rootError(String(decoding: cutBase.prefix(n), as: UTF8.self))
    if error != .truncated || !endsInsideRow(Array(cutBase.prefix(n))) { cutWrong.append(n) }
    let parser = FlightStreamParser(moduleMap: nil)
    parser.feed(Data(cutBase.prefix(n)))
    parser.finish()
    let errors = nodes(parser.snapshot().tree) { if case .error(_, _, let message) = $0 { return message?.contains("malformed") == true } else { return false } }
    if !parser.isTruncated || !errors.isEmpty { cutWrong.append(-n) }
}
check(cutWrong.isEmpty, "cut payloads are truncated, never rendered: \(cutWrong)")
check((try? Flight.parse(Data(cutBase.prefix(cutRows[cutRows.count - 2] + 1)), moduleMap: nil)) != nil, "a cut between rows parses")
// ... as a live response (FlightStreamParser.finalPayload `response`), a cut between rows before rows its tree references
// is truncated (React: "Connection closed."), unless the response says it is partial (`~`, Next's holes).
func liveError(_ bytes: [UInt8]) -> FlightPayloadError? {
    let parser = FlightStreamParser(moduleMap: nil)
    parser.feed(bytes)
    parser.finish()
    do { _ = try FlightStack.run { () throws(FlightPayloadError) in try parser.finalPayload(keeping: FlightDataBytes(Data(bytes)), response: true) }; return nil } catch { return error }
}
let liveCuts = cutRows.dropLast().filter { (try? Flight.parse(Data(cutBase.prefix($0 + 1)), moduleMap: nil)) != nil && liveError(Array(cutBase.prefix($0 + 1))) == .truncated }
check(liveError(cutBase) == nil && !liveCuts.isEmpty
      && liveCuts.allSatisfy { liveError([UInt8(ascii: "~")] + cutBase.prefix($0 + 1)) == nil }, "live responses cut between rows: \(liveCuts.count) of \(cutRows.count)")
// Every whole navigation response of the capture set (next start / next dev: dev's debug rows never come in the
// response) is no cut one. Prefetch responses (segments, runtime shells: holes by design) are not parsed as live ones.
var liveWrong: [String] = []
for dir in ["start", "dev"] {
    let files = (try? FileManager.default.contentsOfDirectory(atPath: capturesDir.appendingPathComponent(dir).path)) ?? []
    for f in files.sorted() where f.hasSuffix(".rsc") && !f.contains("truncated") && !f.contains(".segment") && !f.contains(".runtime-") {
        if let e = liveError(Array(try! Data(contentsOf: capturesDir.appendingPathComponent("\(dir)/\(f)")))) { liveWrong.append("\(dir)/\(f): \(e)") }
    }
}
check(liveWrong.isEmpty, "whole live responses are not cut: \(liveWrong)")
// ... and every cut between rows that leaves out a row row 0 reaches through the rows received is truncated, also a row
// only React reads: the metadata outlet's `$@` promise under a dropped OutletBoundary (often the last row), row 0's
// `a` / `l` / `u` router promises (flight-dev-leftovers: MAIN missed the cuts before those in every capture set and
// fixtures). Reachability from the rows' text (`"$<id>"`, `"$L<id>"`, `"$@<id>"`…): prod rows carry no debug references.
let refPattern = try! NSRegularExpression(pattern: "\"\\$([L@QWKBhFiRrXx]?)([0-9a-f]+)")
func missesReachableRow(_ rows: [(id: Int, body: String)]) -> Bool {
    let present = Dictionary(rows.map { ($0.id, $0.body) }, uniquingKeysWith: { a, _ in a })
    var seen: Set<Int> = [0], stack = [0]
    while let id = stack.popLast() {
        guard let body = present[id] else { return true }
        let ns = body as NSString
        for m in refPattern.matches(in: body, range: NSRange(location: 0, length: ns.length)) {
            let ref = Int(ns.substring(with: m.range(at: 2)), radix: 16)!
            if seen.insert(ref).inserted { stack.append(ref) }
        }
    }
    return false
}
var unreached: [String] = []
let liveFiles = ((try? FileManager.default.contentsOfDirectory(atPath: capturesDir.appendingPathComponent("start").path)) ?? [])
    .filter { $0.hasSuffix(".rsc") && !$0.contains("truncated") && !$0.contains(".segment") && !$0.contains(".runtime-") && !$0.contains(".tree") }
    .map { capturesDir.appendingPathComponent("start/\($0)") }
    + ["error-boundary", "list", "list-island", "list-refs", "nested-refs", "router", "transport"].map { fixtures.appendingPathComponent("\($0).rsc") }
var reachableCuts = 0
for url in liveFiles.sorted(by: { $0.path < $1.path }) {
    let bytes = [UInt8](try! Data(contentsOf: url))
    var rows: [(id: Int, body: String, end: Int)] = [] // hint rows (`:HL…`, no id) are left out: not row 0
    var tokenizer = FlightTokenizer()
    tokenizer.feed(bytes) { r in rows.append((r.tag == 0 || r.id != 0 ? r.id : -1, r.tag == 0 ? String(decoding: r.body, as: UTF8.self) : "", r.body.endIndex)) }
    for k in 1..<rows.count where rows[..<k].contains(where: { $0.id == 0 }) {
        var end = rows[k - 1].end
        if end < bytes.count, bytes[end] == 0x0A { end += 1 }
        guard missesReachableRow(rows[..<k].map { ($0.id, $0.body) }) else { continue }
        reachableCuts += 1
        if liveError(Array(bytes[..<end])) != .truncated { unreached.append("\(url.lastPathComponent) after row \(k)") }
    }
}
check(reachableCuts > 0 && unreached.isEmpty, "cuts before rows row 0 reaches are truncated (\(reachableCuts)): \(unreached.prefix(8))")
check(liveError([]) == .truncated && liveError(Array("1:\"x\"\n".utf8)) == .truncated, "a live response without row 0 was cut")
check(rootError("0:{}\n1:T5,hello") == nil && rootError("0:{}\n1:T5,hel") == .truncated && rootError("0:{}\n1:T5") == .truncated
      && !endsInsideRow(Array("0:{}\n1:T5,hello".utf8)) && !endsInsideRow([]), "length-prefixed rows: whole and cut")

let failed = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("error-boundary.rsc")), moduleMap: nil)
let boundaries = nodes(failed.tree) { if case .client(let ref, _, _, _) = $0 { return ref.modulePath == "[project]/app/blog/error.tsx" }; return false }
if case .client(_, _, let props, let children)? = boundaries.first, let caught = FlightTreeBuilder.caughtError(props: props, children: children) {
    check(caught.digest == "321434880" && caught.message == "The error demo fails on every other request.", "error.tsx gets the error: \(caught)")
    check(props["$nnDepth"] == .number(1), "the boundary renders in blog's segment: \(props["$nnDepth"] ?? .null)")
} else {
    check(false, "error.tsx renders for the page's error: \(boundaries)")
}
// generateMetadata's notFound() / redirect() (next-errors-redirects; Next 16.4 metadata-streaming fixture, next start): they
// reject the metadata outlet's `$@` promise inside the dropped OutletBoundary, which throws them in the page
let metaNotFound = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("metadata-not-found.rsc")), moduleMap: nil)
check(texts(metaNotFound.tree).contains("Custom Not Found") && !texts(metaNotFound.tree).contains("notfound page"),
      "generateMetadata's notFound() shows the segment's not-found.tsx: \(texts(metaNotFound.tree))")
let metaRedirect = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("metadata-redirect.rsc")), moduleMap: nil)
let metaRedirects = nodes(metaRedirect.tree) { if case .redirect(let url, _, _) = $0 { return url == "/" }; return false }
check(metaRedirects.count == 1 && !texts(metaRedirect.tree).contains("redirect page"), "generateMetadata's redirect() redirects: \(texts(metaRedirect.tree))")
// router-details: a redirect URL with `;` in its query (navigation fixture's /redirect/semicolon → `/?a=b;c`) is whole,
// as Next's getURLFromRedirectError reads it (the digest's fields between the type and the status)
let semi = String(decoding: try! Data(contentsOf: fixtures.appendingPathComponent("metadata-redirect.rsc")), as: UTF8.self)
    .replacingOccurrences(of: "NEXT_REDIRECT;replace;/;307;", with: "NEXT_REDIRECT;push;/?a=b;c;308;")
let semiRedirects = nodes(try! Flight.parse(Data(semi.utf8), moduleMap: nil).tree) {
    if case .redirect(let url, let mode, let status) = $0 { return url == "/?a=b;c" && mode == "push" && status == 308 }; return false
}
check(semiRedirects.count == 1, "a redirect URL keeps its `;`")
// An answer from a segment down (a link to the URL shown or to the page right below; app-router-conformance-20 skeptic)
// lacks the LayoutRouter above its page: redirect(), notFound() and a thrown error stay error nodes, and the router asks
// for the whole route instead (NNRouter.refresh); a whole route's redirect is handled (Android FlightTests)
let pageRedirect: [NNNode] = [.element(tag: "div", key: nil, props: [:], children: [.error(chunk: "5", digest: "NEXT_REDIRECT;replace;/other;307;", message: nil)])]
let pageThrew: [NNNode] = [.suspense(fallback: [], children: [.element(tag: "p", key: nil, props: [:], children: [.error(chunk: "6", digest: "2602536890", message: nil)])])]
check(FlightTreeBuilder.unhandledError(in: pageRedirect) && FlightTreeBuilder.unhandledError(in: pageThrew)
      && !FlightTreeBuilder.unhandledError(in: [.element(tag: "p", key: nil, props: [:], children: [.text("ok")])])
      && !FlightTreeBuilder.unhandledError(in: metaRedirect.tree), "a page-only answer's redirect / error needs the whole route")
// A root layout that throws (Next 16.4 global-error/layout-error fixture, next start): the app's global-error.js (a module
// map entry; the payload never names it) renders with the error
let globalErrorMap = NNModuleMap(paths: ["89354": "[project]/x/app/global-error.js", "1": "[project]/x/node_modules/y/app/global-error.js"])
let rootFailed = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("global-error-layout.rsc")), moduleMap: globalErrorMap)
if case .client(let ref, _, let props, let children)? = rootFailed.tree.first, rootFailed.tree.count == 1 {
    check(ref.modulePath == "[project]/x/app/global-error.js" && FlightTreeBuilder.caughtError(props: props, children: children)?.digest == "3526107032",
          "global-error.js gets the root layout's error: \(ref) \(children)")
} else {
    check(false, "a throwing root layout renders global-error.js: \(rootFailed.tree)")
}
let rootFailedPlain = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("global-error-layout.rsc")), moduleMap: nil).tree
check(nodes(rootFailedPlain) { if case .client = $0 { return true }; return false }.isEmpty, "without global-error.js the error stays in place: \(rootFailedPlain)")
// A client component prop that references a server error row (Next 16.4.3's taint fixture, next start: `config={process.env}`
// tainted, `8:["$","$L13",null,{"config":"$14"}]`, `14:E{digest}`): React's client makes that element throw the server's
// error, so the page's error.tsx renders it in the component's place (next-conformance-4; Android FlightTests)
let tainted = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("taint-prop.rsc")), moduleMap: nil).tree
check(nodes(tainted) { if case .client(_, _, let p, _) = $0 { return p["config"] != nil }; return false }.isEmpty
      && !nodes(tainted) { if case .error(_, let d, _) = $0 { return d == "2602536890" }; return false }.isEmpty,
      "a prop referencing a server error row: the element is that error, caught by error.tsx: \(tainted)")
// A lazy element prop (`$L14`) that references an error row does not error the element: React's client wraps it
// (createLazyChunkWrapper) and throws only where it is rendered: the prop holds the error node, the element stays
// (taint-prop.rsc with row 8 = `{"panel":"$L14","label":"ok"}`; next-conformance-4 fix; Android FlightTests)
let lazyErr = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("lazy-prop.rsc")), moduleMap: nil).tree
let lazyClient = nodes(lazyErr) { if case .client(_, _, let p, _) = $0 { return p["label"] == .string("ok") }; return false }
if case .client(_, _, let p, _)? = lazyClient.first, case .nodes(let panel)? = p["panel"], case .error(_, let d, _)? = panel.first {
    check(d == "2602536890" && panel.count == 1, "a lazy prop's error row: the error node in the prop: \(panel)")
} else {
    check(false, "a lazy prop referencing a server error row keeps the element: \(lazyErr)")
}
// A 'use client' root layout with parallel slots (Next 16.4.3's parallel-routes-use-selected-layout-segment, /reset/withMobile):
// ClientSegmentRoot spreads `slots` into the layout's props: `auth` and `nav` render as its server children, not only
// `children` (next-conformance-4; Android FlightTests)
let clientSlots = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("client-layout-slots.rsc")), moduleMap: nil).tree
let slotLayout = nodes(clientSlots) { if case .client(_, _, let p, _) = $0 { return p["$nnDepth"] == .number(0) && p["auth"] != nil }; return false }
if case .client(_, _, let p, _)? = slotLayout.first, case .nodes(let auth)? = p["auth"], case .nodes(let nav)? = p["nav"] {
    check(texts(auth).contains("/app/@auth/reset/withMobile/page.tsx") && texts(nav).contains("/app/@nav/default.tsx")
          && !nodes(auth) { if case .element("nn-segment", _, let sp, _) = $0 { return sp["slot"] == .string("auth") }; return false }.isEmpty,
          "the client layout's auth / nav slots: \(texts(auth)) | \(texts(nav))")
} else {
    check(false, "a client layout gets its other parallel slots as props: \(slotLayout)")
}
// a snapshot whose rows are all there but for ones React reads outside the tree (asn-skeptic's answers, the first
// second: a slow generateMetadata's outlet promise / head, a use(promise) row) is not complete, so a streamed navigation
// shows it (NNRouter.refresh); the snapshot of every row is (Android StreamSnapshotsTests over the same files)
let streamAnswers = fixtures.deletingLastPathComponent().appendingPathComponent("../../../android/tests/stream").standardizedFileURL
for name in ["meta", "usep"] {
    let early = FlightStreamParser(moduleMap: nil)
    early.feed(try! Data(contentsOf: streamAnswers.appendingPathComponent("\(name).early.rsc")))
    let whole = FlightStreamParser(moduleMap: nil)
    whole.feed(try! Data(contentsOf: streamAnswers.appendingPathComponent("\(name).rsc")))
    check(!early.snapshot().tree.isEmpty && !early.snapshot().isComplete && whole.snapshot().isComplete,
          "\(name): a snapshot with rows outstanding outside the tree is complete (\(early.snapshot().isComplete)), or all rows' is not")
}
let post = try! Data(contentsOf: fixtures.appendingPathComponent("loading-state.rsc"))
let loadingState = try! Flight.parseLoadingState(post, moduleMap: nil, depth: 2)
check(texts(loadingState.tree).contains("Loading post…") && !texts(loadingState.tree).contains("First steps") && !loadingState.isComplete,
      "segments below [slug] pending: its loading.tsx shows: \(texts(loadingState.tree))")
check(try! Flight.parseLoadingState(post, moduleMap: nil, depth: 3) == Flight.parse(post, moduleMap: nil), "a cut below the page changes nothing")
let routeInfo = nodes(try! Flight.parse(post, moduleMap: nil).tree) {
    if case .client(let ref, _, _, _) = $0 { return ref.modulePath == "[project]/app/components/route-info.tsx" }; return false
}
check(routeInfo.count == 1 && { if case .client(_, _, let p, _) = routeInfo[0] { return p["$nnDepth"] == .number(3) }; return false }(),
      "an island in the page has the page's depth (root 0, blog 1, [slug] 2, page 3)")

// Comparing lists must preserve the eager parse's omission of empty rows.
do {
    var reads = 0
    func rows(_ count: Int, _ value: @escaping (Int) -> String?) -> NNLazyRows {
        NNLazyRows(kinds: Array(repeating: 0, count: count), keys: [("li", "")]) { i in
            reads += 1
            return value(i).map(NNNode.text)
        }
    }
    let a = rows(1000) { String($0) }
    check(a == a && reads == 0, "identity does not parse rows")
    let b = rows(1000) { $0 == 0 ? "changed" : String($0) }
    check(a != b && reads == 2, "first row differs, equality parsed \(reads) rows")
    let sparse = rows(4) { [nil, "a", nil, "b"][$0] }
    let dense = rows(2) { ["a", "b"][$0] }
    check(sparse == dense && dense == sparse, "empty rows compare like compacted nodes")
    let prefix = rows(1) { _ in "a" }
    check(prefix != sparse && sparse != prefix, "a shared prefix is insufficient")
}

// Long lists (fixtures from Next 16.4 `next build`): static rows stay unparsed, others are parsed now.
func list(_ tree: [NNNode]) -> [NNNode]? {
    nodes(tree) { if case .element("ul", _, _, _) = $0 { return true }; return false }.first.flatMap {
        if case .element(_, _, _, let children) = $0 { return children }; return nil
    }
}
let listData = try! Data(contentsOf: fixtures.appendingPathComponent("list.rsc"))
let lazyList = try! Flight.parse(listData, moduleMap: jsonMap)
let eagerList = parse(Array(listData), map: jsonMap, chunk: 7, finish: true) // snapshots never leave rows unparsed
if case .lazyRows(let rows)? = list(lazyList.tree)?.first, case let eager? = list(eagerList.tree) {
    check(rows.count == 80 && eager.count == 80 && rows.key(0) == ("li", "flex gap-2 py-2") && rows.key(79) == rows.key(0),
          "80 lazy rows with their keys: \(rows.count) \(rows.key(0))")
    check(rows.row(0) == eager[0] && rows.row(41) == eager[41] && rows.row(79) == eager[79] && rows.nodes == eager,
          "a lazy row is the node an eager parse gives (inline and outlined rows, next/link inside)")
    check(lazyList.clientModules.map(\.id) == eagerList.clientModules.map(\.id), "client modules in the same order")
} else {
    check(false, "list.rsc: the ul's rows stay lazy: \(list(lazyList.tree).map { $0.count } ?? -1) children")
}
// A streamed response (NNRouteStream): rows split across fed chunks keep their place in the whole payload.
let streamed = FlightStreamParser(moduleMap: jsonMap)
for start in stride(from: 0, to: listData.count, by: 7) { streamed.feed(listData[start..<min(start + 7, listData.count)]) }
streamed.finish()
if case .lazyRows(let rows)? = list(try! streamed.finalPayload(keeping: FlightDataBytes(listData)).tree)?.first, case let eager? = list(eagerList.tree) {
    check(rows.nodes == eager, "lazy rows of a payload fed in 7-byte chunks")
} else {
    check(false, "list.rsc fed in chunks: rows stay lazy")
}
check(list(try! Flight.parse(listData, moduleMap: nil).tree)?.count == 80, "without a module map next/link is an island: rows parsed")
let mixed = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("list-island.rsc")), moduleMap: jsonMap)
check(list(mixed.tree)?.count == 70, "a list with an island and a Suspense row is parsed now")
let outline = { (rows: Int, row: String) in
    (0..<rows).map { "\(String($0 + 0x10, radix: 16)):\(row)\n" }.joined() + root(#"["$","ul",null,{"children":["#
        + (0..<rows).map { "\"$L\(String($0 + 0x10, radix: 16))\"" }.joined(separator: ",") + "]}]")
}
let isLazy = { (text: String) -> Bool in
    if case .lazyRows? = list(payload(text).tree)?.first { return true }
    return false
}
check(isLazy(outline(64, #"["$","li",null,{"children":"x"}]"#)) && !isLazy(outline(63, #"["$","li",null,{"children":"x"}]"#)),
      "64 rows make a list")
check(!isLazy(outline(64, #"["$","li",null,{"children":"$L9"}]"#)), "a row referencing a missing row is parsed now")
check(!isLazy(outline(64, #"["$","li",null,{"children":["$","title",null,{"children":"t"}]}]"#)), "hoisted tags are parsed now")
for tag in ["input", "select", "textarea", "option", "details"] {
    check(!isLazy(outline(64, #"["$","li",null,{"children":["$","\#(tag)",null,{}]}]"#)),
          "stateful elements persist offscreen: \(tag)")
}
// Text and ordinary CMS markup need no persistent fields. A reference can supply HTML from another row.
check(isLazy(outline(64, #"["$","li",null,{"children":"example <input>"}]"#)), "plain text resembling a field stays lazy")
check(isLazy(outline(64, #"["$","li",null,{"dangerouslySetInnerHTML":{"__html":"<span>copy</span>"}}]"#)), "static HTML stays lazy")
check(!isLazy("1:\"<textarea></textarea>\"\n" + outline(64, #"["$","li",null,{"dangerouslySetInnerHTML":{"__html":"$1"}}]"#)),
      "a referenced HTML field needs an element")
check(!isLazy(outline(64, #"["$","li",null,{"dangerouslySetInnerHTML":{"\u005f_html":"<select></select>"}}]"#)),
      "do not skip an escaped HTML key")
// The JSON reader accepts these spellings and follows indirect types. An offscreen input must join its form.
do {
    let chunks = "1:\"input\"\n2:[\"$\",\"input\",null,{}]\n"
    for field in [#"["$", "input",null,{}]"#, #"["$","in\u0070ut",null,{}]"#, #""\u00242""#, #"["$","$1",null,{}]"#] {
        let row = #"["$","li",null,{"children":\#(field)}]"#
        check(!isLazy(chunks + outline(64, row)), "outlined input kept offscreen: \(field)")
        let rows = Array(repeating: row, count: 64).joined(separator: ",")
        check(!isLazy(chunks + root(#"["$","ul",null,{"children":[\#(rows)]}]"#)), "inline input kept offscreen: \(field)")
    }
}
check(isLazy("1:\"$Sreact.fragment\"\n" + outline(64, #"["$","li",null,{"children":["$","$1",null,{"children":"the \"east\" station"}]}]"#)),
      "a shared fragment with quoted text stays lazy")
check(!isLazy(outline(64, #"["$","li",null,{"action":"$h9","children":"x"}]"#)), "server references are parsed now")
check(isLazy(outline(64, #"["$","li",null,{"title":"\"$5 off\"","children":"$$ \\\"$9\\\""}]"#)),
      "a $ inside a string or a literal $$ string is not a reference")

// Object key order: a server object's members in JavaScript's order, as JSON.parse
// gives them (Node, fixtures/object-order.rsc): array-index keys ascending first, then the others in insertion order; a
// repeated key keeps its first position and its last value; a repeated key whose last value is `$undefined` is gone.
// Swift dictionaries enumerated these in a per-process order, so this failed on MAIN in nearly every process.
do {
    let order = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("object-order.rsc")), moduleMap: nil)
    var island: NNObject = [:]
    func walk(_ nodes: [NNNode]) {
        for n in nodes {
            switch n {
            case .element(_, _, _, let c): walk(c)
            case .client(_, _, let props, let c): island = props; walk(c)
            default: break
            }
        }
    }
    walk(order.tree)
    let data = island["data"]?.object
    check(island.keys == ["data", "inline", "$nnDepth"] && data?.keys == ["0", "2", "10", "4294967294", "zeta", "alpha", "beta", "4294967295", "01", "gamma", "delta", "-1", "1.5", "omega"],
          "object-order.rsc: data's keys in JS order: \(island.keys) \(data.map { Array($0.keys) } ?? [])")
    check(data?["alpha"]?.object?.keys == ["1", "2", "z", "a"] && data?["gamma"] == .string("last")
          && data?["beta"]?.array?.compactMap { $0.object?.keys } == [["y", "x"], ["b", "a"]],
          "object-order.rsc: nested objects, arrays of objects, a repeated key's last value")
    check(island["inline"]?.object?.keys == ["0", "3", "m", "k", "j", "i", "h", "g"], "object-order.rsc: inline object's keys in JS order")
    check(NNPropsJSON.plain(island["data"]!)?.text == #"{"0":"zero","2":"two","10":"ten","4294967294":"max index","zeta":1,"alpha":{"1":"one","2":"two","z":1,"a":2},"beta":[{"y":1,"x":2},{"b":1,"a":2}],"4294967295":"not an index","01":"leading zero","gamma":"last","delta":true,"-1":"negative","1.5":"fraction","omega":null}"#,
          "object-order.rsc: island props JSON in JS order (JSON.stringify(JSON.parse(row)))")
    // the type itself: removal, re-insertion, index keys inserted below others, past the position index's threshold
    var m: NNOrderedMap<Int> = [:]
    for (i, k) in ["b", "a", "7", "c", "3", "d", "e", "f", "g", "h", "i", "j", "k", "0", "l", "12", "m"].enumerated() { m[k] = i }
    m["c"] = nil
    m["c"] = 99
    m["3"] = nil
    check(m.keys == ["0", "7", "12", "b", "a", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "c"] && m["c"] == 99 && m["12"] == 15
          && m["0"] == 13 && m.keys.allSatisfy { m[$0] != nil } && m.count == 16, "NNOrderedMap: JS order after edits: \(m.keys)")
    // the 13th member an index key inserted mid-object: the index covers the keys before it too
    var t: NNOrderedMap<Int> = [:]
    for (i, k) in ["1", "k0", "k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9", "k10", "2"].enumerated() { t[k] = i }
    t["1"] = 100
    check(t.keys.first == "1" && t["1"] == 100 && t.count == 13 && t.keys.allSatisfy { t[$0] != nil },
          "NNOrderedMap: index key crossing the position index's threshold mid-object: \(t.keys) \(t["1"] as Any)")
    let d = NNOrderedMap(Dictionary(uniqueKeysWithValues: (0...12).map { (String($0), $0) }))
    check(d.keys == (0...12).map(String.init) && (0...12).allSatisfy { d[String($0)] == $0 }, "NNOrderedMap: a 13-key dictionary of index keys: \(d.keys)")
}

// Long lists of plain data in a user client component's props stay JSON text (FlightTreeBuilder.jsonListMinimum;
// fixtures/json-lists.rsc from make-json-lists.mjs). Conformance above already compares what they read back as with the
// reference parser; here: which props became text, with and without a module map, and what the text holds.
let jsonListsData = try! Data(contentsOf: fixtures.appendingPathComponent("json-lists.rsc"))
func clientProps(_ p: NNRoutePayload, _ export: String) -> NNObject {
    for case .client(let ref, _, let props, _) in nodes(p.tree, where: { if case .client = $0 { return true }; return false })
    where ref.exportName == export { return props }
    return [:]
}
func jsonTextKeys(_ props: NNObject) -> [String] {
    props.filter { if case .tagged(NNValue.jsonType, _) = $0.value { return true }; return false }.keys.sorted()
}
for map in [nil, jsonMap] {
    let p = try! Flight.parse(jsonListsData, moduleMap: map)
    let catalog = clientProps(p, "Catalog")
    check(jsonTextKeys(catalog) == ["empties", "ids", "matrix", "products"],
          "json-lists.rsc (\(map == nil ? "no map" : "map")): text for 256+ plain items only: \(jsonTextKeys(catalog)) of \(catalog.keys.sorted())")
    check(["few", "withDate", "withUndefined", "withNegZero", "withElement", "outlined", "short"].allSatisfy {
        if case .array(let a)? = catalog[$0] { return !a.isEmpty }; return false
    }, "255 items, a date, undefined, -0, an element, an outlined list and a short list stay values")
    let link = nodes(p.tree) { if case .client(let ref, _, _, _) = $0 { return ref.builtin != nil }; return false }
    check(link.count == 1 && { if case .client(_, _, let lp, _) = link[0] { return jsonTextKeys(lp).isEmpty }; return false }(),
          "a built-in's long list stays values: \(link.count) built-ins")
    let streamed = parse(Array(jsonListsData), map: map, chunk: 7, finish: true)
    // The same values (Swift's dictionaries order an object's keys per instance, so two parses may write one list's
    // objects with their keys in different orders: equal JSON, unequal text).
    let streamedCatalog = clientProps(streamed, "Catalog")
    check(jsonTextKeys(streamedCatalog) == jsonTextKeys(catalog) && streamedCatalog.mapValues(\.materialized) == catalog.mapValues(\.materialized),
          "the same props from a payload fed in 7-byte chunks")
}
// The reader keeps such a list as its text without building values (FlightJSONReader.plainListText): the row's own
// bytes (the server's key order and number spelling), a list that is not plain data as values, the same decisions as
// the values path (the tree builder still makes text of what the reader reads as values, as for "products" above).
do {
    func catalogRow(_ list: String, _ other: String = "") -> String {
        #"2:I["[project]/app/catalog.tsx [app-client] (ecmascript)",["/c.js"],"Catalog"]"# + "\n" +
        #"0:{"f":[[["",{}],[["$","$L2",null,{"list":"# + list + other + #"}],{},null,false,null],null,false]],"S":false,"b":"x"}"# + "\n"
    }
    let objects = "[" + (0..<300).map { #"{"z":\#($0),"a":1.50,"m":[1e2,"\u00e9\/"],"k":{}}"# }.joined(separator: ",") + "]"
    let props = clientProps(payload(catalogRow(objects)), "Catalog")
    if case .tagged(NNValue.jsonType, let text)? = props["list"] {
        check(text == objects, "a long list of objects stays the row's text (key order, 1.50, 1e2, escapes): \(text.prefix(80))")
    } else {
        check(false, "a long list of objects as text: \(String(describing: props["list"]).prefix(120))")
    }
    for (what, item) in [("a \"$\" string", #""$x""#), ("Flight's $$", #""$$x""#), ("a lone surrogate", #""\ud800""#),
                         ("a raw control character", "\"\u{1}\""), ("a number past Double", "1e400"), ("a leading zero", "01"),
                         ("__proto__", #"{"__proto__":1}"#)] {
        let list = "[" + Array(repeating: "1", count: 299).joined(separator: ",") + "," + item + "]"
        let viaValues = { () -> String? in
            guard case .tagged(NNValue.jsonType, let t)? = clientProps(payload(catalogRow(list)), "Catalog")["list"] else { return nil }
            return t
        }()
        check(viaValues != list, "\(what) in a long list: not the row's text (\(viaValues == nil ? "values" : "text from the values"))")
    }
    // a path reference into a list kept as text ("$0:…:list:3") reads the value
    let ref = catalogRow("[" + (0..<300).map { "\($0 * 2)" }.joined(separator: ",") + "]",
                         #","children":["$","$L2",null,{"n":"$0:f:0:1:0:props:list:3"}]"#)
    let others = nodes(payload(ref).tree) { if case .client(_, _, let p, _) = $0 { return p["n"] != nil }; return false }
    check(others.count == 1 && { if case .client(_, _, let p, _) = others[0] { return p["n"] == .number(6) }; return false }(),
          "a path into a list kept as text reads its item: \(others)")
}
// Production React passes an item of a list it already wrote as a path into that list (fixtures/list-refs.rsc from
// make-list-refs.cjs: `<Filter products={all}/>` and `<Card product={p}/>` per product, "$0:…:props:products:<n>"), and
// a collection inside an item as a path into that item (fixtures/nested-refs.rsc from make-nested-refs.cjs: `<Filter
// groups={groups}/>`, `<Card product={p}/>` per product of a group, "$0:…:props:groups:<g>:products:<p>"). The list stays
// text for the filter and is built once, at the first path into it (FlightChunkTable.deref): the cards cost about what
// they cost with their products written out. Reading the whole list per card took ~1 s for the 2,000 cards here (417
// cards of a production payload 1.1 → 39.5 ms), the whole item per card 48 ms for 300 groups × 20 (9 written out) and
// 2.5 s for 256 × 200 (95 ms).
do {
    let fixture = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("list-refs.rsc")), moduleMap: nil)
    let productIds = { (p: NNRoutePayload) in
        nodes(p.tree) { if case .client(let ref, _, _, _) = $0 { return ref.exportName == "Card" }; return false }
            .compactMap { if case .client(_, _, let p, _) = $0, case .object(let product)? = p["product"] { return product["id"] }; return nil }
    }
    check(jsonTextKeys(clientProps(fixture, "Filter")) == ["products"] && productIds(fixture) == (0..<300).map { .number(Double($0)) },
          "list-refs.rsc: the filter's list stays text, 300 cards read their products: \(productIds(fixture).count)")
    let nested = try! Flight.parse(Data(contentsOf: fixtures.appendingPathComponent("nested-refs.rsc")), moduleMap: nil)
    let groupSizes = nodes(nested.tree) { if case .client(let ref, _, _, _) = $0 { return ref.exportName == "Group" }; return false }
        .map { if case .client(_, _, let p, _) = $0, case .array(let products)? = p["products"] { return products.count }; return -1 }
    check(jsonTextKeys(clientProps(nested, "Filter")) == ["groups"] && productIds(nested).count == 18 && productIds(nested).last == .number(389)
          && groupSizes == [3, 3, 3], "nested-refs.rsc: the filter's list stays text, cards and groups read their items: \(groupSizes)")

    let path = "$0:f:0:1:0:props:children:0:props:", hex = { (i: Int) in String(i + 0x10, radix: 16) }
    let item = { (i: Int) in #"{"id":\#(i),"name":"Product \#(i)","tags":["a",\#(i % 3)]}"# }
    // A client filter gets `list` as `prop`, then a client card per card (props after "product").
    let page = { (prop: String, list: String, cards: [String]) -> String in
        #"1:I["[project]/app/filter.tsx [app-client] (ecmascript)",["/f.js"],"Filter"]"# + "\n"
            + #"2:I["[project]/app/card.tsx [app-client] (ecmascript)",["/c.js"],"Card"]"# + "\n"
            + cards.indices.map { #"\#(hex($0)):["$","$L2","\#($0)",{"product":\#(cards[$0])}]"# + "\n" }.joined()
            + root(#"["$","main",null,{"children":[["$","$L1",null,{"\#(prop)":\#(list)}],"#
                   + cards.indices.map { #""$L\#(hex($0))""# }.joined(separator: ",") + "]}]")
    }
    // The cards by reference (each also gets a member of its product) read what the cards written out get, about as fast.
    func bounded(_ what: String, _ prop: String, _ list: String, _ paths: [String]) {
        let byRef = page(prop, list, paths.map { #""\#($0)","tag":"\#($0):tags:1""# })
        let written = page(prop, list, paths.indices.map { item($0) + #","tag":\#($0 % 3)"# })
        check(treeJSON(payload(byRef)) == treeJSON(payload(written)), "\(what): the cards read their products (and a member)")
        // the thread's CPU time, not the wall clock (a parse descheduled on a busy host is not slower), on FlightStack's
        // thread, where Flight.parse runs in place (elsewhere it parses on a thread of its own). The two arms back to back,
        // seven rounds, the median round's pair: a pair meets one moment of the host (its cores, other processes' memory
        // traffic), the median leaves out a few disturbed rounds either way (test-hygiene-2 §3, as the Kotlin twin)
        let cpu = { (data: Data) -> Double in
            let t = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
            sink &+= try! Flight.parse(data, moduleMap: nil).tree.count
            return Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - t) / 1000
        }
        let pairs = try! FlightStack.run {
            let (ref, out) = (Data(byRef.utf8), Data(written.utf8))
            return (0..<7).map { _ in (cpu(ref), cpu(out)) }.sorted { $0.0 / $0.1 < $1.0 / $1.1 }
        }
        let (refTime, writtenTime) = pairs[3]
        let timing = "\(what): " + String(format: "%.1f ms, %.1f ms", refTime / 1000, writtenTime / 1000)
            + " with the products written out (thread CPU; the median of 7 pairs, ratios " + String(format: "%.2f-%.2f", pairs[0].0 / pairs[0].1, pairs[6].0 / pairs[6].1) + ")"
        print(timing)
        check(refTime < 3 * writtenTime + 10_000, timing)
    }
    bounded("2,000 references into a list kept as text", "products", "[" + (0..<2000).map(item).joined(separator: ",") + "]",
            (0..<2000).map { "\(path)products:\($0)" })
    for (groups, per) in [(300, 20), (256, 200)] {
        let list = "[" + (0..<groups).map { g in
            #"{"id":\#(g),"name":"Group \#(g)","products":["# + (0..<per).map { item(g * per + $0) }.joined(separator: ",") + "]}"
        }.joined(separator: ",") + "]"
        bounded("\(groups) × \(per) references into items of a list kept as text", "groups", list,
                (0..<groups * per).map { "\(path)groups:\($0 / per):products:\($0 % per)" })
    }
}
let catalog = clientProps(try! Flight.parse(jsonListsData, moduleMap: nil), "Catalog")
// What a native override's props hold (NNProps materializes): the values the text stands for.
if case .tagged(NNValue.jsonType, let text)? = catalog["products"], case .array(let items)? = catalog["products"]?.materialized,
   items.count == 300, case .object(let p1) = items[1], case .object(let p4) = items[4], case .object(let p6) = items[6],
   case .object(let p11) = items[11], case .object(let p12) = items[12] {
    let names = [p1["name"], p6["name"], p4["name"]]
    let expectedNames: [NNValue?] = [.string(#"quote "q" 1"#), .string("emoji 😀"), .string("ctl \u{1}\u{1f} end")]
    check(names == expectedNames, "names read back from the text (escapes, a surrogate pair, control characters): \(names)")
    let slugs = [p11["slug"], p12["slug"]]
    check(slugs == [.string("p/11"), .string("$5 off")], "\\/ and Flight's $$ escape read back: \(slugs)")
    let prices = [p1["price"], p6["price"], p12["price"]]
    let expectedPrices: [NNValue?] = [.number(0.1), .number(1.2345678901234568e17), .number(-1e-300)]
    check(prices == expectedPrices, "numbers read back: \(prices)")
    check(!text.contains("$$") && text.contains(#""slug":"$5 off""#), "the text holds the Flight string's value, not its escape")
} else {
    check(false, "products: JSON text that reads back as 300 values: \(String(describing: catalog["products"]).prefix(200))")
}

// Island props as islands.js receives them: NNPropsJSON.serialize (Raw text for plain data and JSON-text lists)
// against JSONSerialization of the same values (the islands' writer before NNPropsJSON), both read back by
// JSONSerialization and compared as sorted-key JSON. Every user client component of every case, plus edge values.
/// NNIslandScreen.json's mapping for what a payload can hold here (elements become a marker string).
func islandValue(_ v: NNValue) -> Any {
    switch v {
    case .null: return NSNull()
    case .undefined: return "$undefined"
    case .bool(let b): return b
    case .number(let n): return n
    case .string(let s): return s
    case .array(let a): return NNPropsJSON.plain(v) ?? a.map(islandValue)
    case .object(let o): return NNPropsJSON.plain(v) ?? o.mapValues(islandValue)
    case .nodes: return "<elements>"
    case .tagged(NNValue.jsonType, let text): return NNPropsJSON.Raw(text: text)
    case .tagged("Date", let iso): return ["$nnDate": iso]
    case .tagged: return "$undefined"
    }
}
/// The same values as Foundation objects for JSONSerialization (JSON text read by JSONSerialization).
func foundationValue(_ v: NNValue) -> Any {
    switch v {
    case .array(let a): return a.map(foundationValue)
    case .object(let o): return o.mapValues(foundationValue).dictionary
    case .tagged(NNValue.jsonType, let text): return try! JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed)
    default: return islandValue(v)
    }
}
/// A parsed JSON value as JavaScript sees it: numbers as doubles (JSONSerialization reads "3" as an Int and "3.0" as a
/// Double, JavaScript as one number), booleans apart from numbers, object keys sorted.
func jsCanonical(_ any: Any) -> String {
    switch any {
    case is NSNull: return "null"
    case let s as String: return s.debugDescription
    case let n as NSNumber:
        if CFGetTypeID(n) == CFBooleanGetTypeID() { return n.boolValue ? "true" : "false" }
        return n.doubleValue == 0 ? "0" : n.doubleValue.description // -0 and 0 alike, as JSON.stringify
    case let a as [Any]: return "[" + a.map(jsCanonical).joined(separator: ",") + "]"
    case let o as [String: Any]: return "{" + o.keys.sorted().map { $0.debugDescription + ":" + jsCanonical(o[$0]!) }.joined(separator: ",") + "}"
    default: return "<\(type(of: any))>"
    }
}
func sortedJSON(_ text: String) -> String? {
    (try? JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed)).map(jsCanonical)
}
nonisolated(unsafe) var propSets = 0, propMismatches: [String] = []
func comparePropsJSON(_ props: Any, _ foundation: [String: Any], _ what: String) {
    propSets += 1
    let new = NNPropsJSON.serialize(props)
    let old = String(decoding: try! JSONSerialization.data(withJSONObject: foundation, options: .fragmentsAllowed), as: UTF8.self)
    let a = sortedJSON(new), b = sortedJSON(old)
    if a == nil || a != b { propMismatches.append("\(what): \(a.map { firstDifference($0, b ?? "") } ?? "not JSON: \(new.prefix(200))")") }
}
func walkProps(_ tree: [NNNode], _ what: String) {
    for node in tree {
        switch node {
        case .element(_, _, let props, let children):
            props.values.forEach { if case .nodes(let n) = $0 { walkProps(n, what) } }
            walkProps(children, what)
        case .client(let ref, _, let props, let children):
            if ref.builtin == nil { comparePropsJSON(props.mapValues(islandValue), props.mapValues(foundationValue).dictionary, "\(what) \(ref.exportName)") }
            props.values.forEach { if case .nodes(let n) = $0 { walkProps(n, what) } }
            walkProps(children, what)
        case .suspense(let f, let c): walkProps(f + c, what)
        case .lazyRows(let rows): walkProps(rows.nodes, what)
        default: break
        }
    }
}
for file in Set(cases.map(\.file)).sorted() {
    for map in [nil, jsonMap] {
        guard let p = try? Flight.parse(Data(contentsOf: URL(fileURLWithPath: file)), moduleMap: map) else { continue }
        walkProps(p.tree, URL(fileURLWithPath: file).lastPathComponent)
    }
}
let edgeStrings = ["", "plain", #"q"uote"#, #"back\slash"#, "\u{0}\u{1}\u{8}\u{9}\u{a}\u{c}\u{d}\u{1f}", "é✨ 😀", "\u{2028}\u{2029}", "/ </script>", "$undefined", "$$x"]
let edgeNumbers: [Double] = [0, 1, -1, 0.1, -2.5, 1e21, 1e-7, 2.5e-3, 1.2345678901234568e17, 9.007199254740994e15, 5e-324,
                             1.7976931348623157e308, 1e15, 999999999999999, -1e15, 4294967296.5, 9.007199254740992e15]
let edge: NNObject = [
    "strings": .array(edgeStrings.map(NNValue.string)), "numbers": .array(edgeNumbers.map(NNValue.number)),
    "keys": .object(NNObject(uniqueKeysWithValues: edgeStrings.enumerated().map { ($1, NNValue.number(Double($0))) })),
    "nested": .array([.array([]), .object([:]), .array([.null, .bool(true), .bool(false), .array([.array([.number(1)])])])]),
    "mixed": .array([.string("a"), .tagged(type: "Date", value: "2026-01-02T03:04:05.000Z"), .undefined, .number(1)]),
]
comparePropsJSON(edge.mapValues(islandValue), edge.mapValues(foundationValue).dictionary, "edge values")
// Foundation values in props (a bound Server Action's arguments): Swift and NSNumber scalars, nested.
let foundationProps: [String: Any] = ["b": true, "i": 3, "d": 0.1, "nb": NSNumber(value: false), "ni": NSNumber(value: 5),
                                      "nd": NSNumber(value: 2.5), "args": [1, "x", NSNull(), [true, 2.5]] as [Any], "raw": NNPropsJSON.Raw(text: "[1,2]")]
var foundationExpected = foundationProps
foundationExpected["raw"] = [1, 2]
comparePropsJSON(foundationProps, foundationExpected, "Foundation values")
check(propMismatches.isEmpty, "NNPropsJSON vs JSONSerialization: \(propMismatches.count) of \(propSets) prop sets differ:\n  \(propMismatches.prefix(5).joined(separator: "\n  "))")
check(propSets > 100, "NNPropsJSON compared on \(propSets) prop sets")
print("NNPropsJSON vs JSONSerialization: \(propSets) prop sets, \(propMismatches.count) differ")
// FlightJSONReader.foundationValue (the style table, islands' commits) against JSONSerialization, as sorted-key JSON.
for text in [NNPropsJSON.serialize(edge.mapValues(islandValue)), String(decoding: jsonListsData.split(separator: 10)[3].dropFirst(2), as: UTF8.self),
             #"{"ops":[[1,"div",{"style":{"width":1.5,"opacity":0}}],[2,true,null,-0.0,1e300,12345678901234567890]],"k":"\u00e9\/"}"#] {
    let ours = (try? FlightJSONReader.foundationValue(ArraySlice(text.utf8))).map(jsCanonical)
    check(ours != nil && ours == sortedJSON(text), "foundationValue reads \(text.prefix(60))… as JSONSerialization does")
}

// A bundled compressed payload (run.sh: list.rsc in 4 KiB LZFSE blocks): ranges across blocks, and lazy rows that
// read their JSON from it after the parse.
if let file = NNPayloadFile(url: outDir.deletingLastPathComponent().appendingPathComponent("list.rscz")) {
    let bytes = Array(listData)
    check(file.count == bytes.count && file.read(0..<file.count) == bytes, "the compressed payload decodes to the .rsc")
    let ranges = [0..<1, 4000..<4200, 4095..<12289, 8192..<8192, bytes.count - 10..<bytes.count, 100..<bytes.count]
    check(ranges.allSatisfy { file.read($0) == Array(bytes[$0]) }, "ranges within and across blocks")
    let fromFile = try! Flight.parse(file, moduleMap: jsonMap)
    check(canonical(fromFile) == canonical(lazyList), "parsing the compressed payload gives the same payload")
    if case .lazyRows(let rows)? = list(fromFile.tree)?.first, case let eager? = list(eagerList.tree) {
        check(rows.row(63) == eager[63] && rows.row(2) == eager[2], "lazy rows read from the compressed payload")
    } else {
        check(false, "list.rscz: rows stay lazy")
    }
} else {
    check(false, "list.rscz opens")
}
// The zlib layout (run.sh: compiler bundle.ts zlibBlocks, 4 KiB blocks): web/islands.pack's chunks on iOS (NNWebPack).
if let file = NNPayloadFile(url: outDir.deletingLastPathComponent().appendingPathComponent("list-zlib.rscz")) {
    let bytes = Array(listData)
    check(file.count == bytes.count && file.read(0..<file.count) == bytes, "the zlib payload decodes to the .rsc")
    let ranges = [0..<1, 4000..<4200, 4095..<12289, 8192..<8192, bytes.count - 10..<bytes.count, 100..<bytes.count]
    check(ranges.allSatisfy { file.read($0) == Array(bytes[$0]) }, "zlib: ranges within and across blocks")
    // a pack's reader keeps several decoded blocks (NNWebPack): reads in any order, evictions included
    if let lru = NNPayloadFile(url: outDir.deletingLastPathComponent().appendingPathComponent("list-zlib.rscz"), cacheBlocks: 2) {
        let order = (0..<40).map { i in let a = (i * 7919) % (bytes.count - 300); return a..<a + 1 + (i * 31) % 300 }
        check((order + order.reversed()).allSatisfy { lru.read($0) == Array(bytes[$0]) }, "zlib: a cache of 2 blocks reads every range right")
    }
} else {
    check(false, "list-zlib.rscz opens")
}
// A corrupt header (block or compressed size near or past Int.max) fails the open instead of trapping.
for (blockSize, raw, size) in [(UInt64(65536), UInt64(10), UInt64.max - 15), (65536, 10, UInt64(Int.max) - 8), (UInt64.max, 10, 0), (0, 0, 0)] {
    let be = { (v: UInt64) in withUnsafeBytes(of: v.bigEndian) { Array($0) } }
    let url = outDir.appendingPathComponent("corrupt.rscz")
    try! Data(Array("pbze".utf8) + be(blockSize) + be(raw) + be(size) + [1, 2, 3]).write(to: url)
    check(NNPayloadFile(url: url) == nil, "corrupt .rscz header \(blockSize) \(raw) \(size) is rejected")
}
// contrarian-review-merge sec (track 6): a header that adds up but asks for a 1 GiB block, or more than 256 MiB in all
// (Kotlin twin: host-dom/PayloadDamage.kt; MAIN opened both: a read decoded into a 1 GiB buffer)
do {
    let be = { (v: Int) in withUnsafeBytes(of: UInt64(v).bigEndian) { Array($0) } }
    let url = outDir.appendingPathComponent("corrupt.rscz")
    try! Data(Array("pbzz".utf8) + be(1 << 30) + be(1 << 30) + be(0)).write(to: url)
    check(NNPayloadFile(url: url) == nil, "a 1 GiB block is refused")
    try! Data(Array("pbzz".utf8) + be(1 << 24) + (0..<17).flatMap { _ in be(1 << 24) + be(0) }).write(to: url)
    check(NNPayloadFile(url: url) == nil, "17 blocks of 16 MiB (272 MiB) are refused")
    try! Data(Array("pbzz".utf8) + be(1 << 24) + (0..<16).flatMap { _ in be(1 << 24) + be(0) }).write(to: url)
    check(NNPayloadFile(url: url)?.count == 256 << 20, "16 blocks of 16 MiB (256 MiB) open")
}
// A header that adds up over a block whose compressed bytes are cut short (stability-native ios §3): a read gives the bytes
// before that block, never zeros in place of the lost ones, and the payload does not parse.
for (magic, algorithm) in [("pbze", COMPRESSION_LZFSE), ("pbzz", COMPRESSION_ZLIB)] {
    let be = { (v: Int) in withUnsafeBytes(of: UInt64(v).bigEndian) { Array($0) } }
    let bytes = Array(listData), block = 4096
    var file = Array(magic.utf8) + be(block)
    for (i, start) in stride(from: 0, to: bytes.count, by: block).enumerated() {
        let raw = Array(bytes[start..<min(start + block, bytes.count)])
        var c = [UInt8](repeating: 0, count: raw.count + 4096)
        let n = compression_encode_buffer(&c, c.count, raw, raw.count, nil, algorithm)
        c = Array(c.prefix(n))
        if algorithm == COMPRESSION_ZLIB { c = [0x78, 0x9c] + c }
        if i == 1 { c = Array(c.prefix(c.count / 2)) }
        file += be(raw.count) + be(c.count) + c
    }
    let url = outDir.appendingPathComponent("cut-block.rscz")
    try! Data(file).write(to: url)
    if let cut = NNPayloadFile(url: url) {
        let got = cut.read(0..<cut.count)
        check(got == Array(bytes.prefix(block)), "\(magic): a block cut short reads as the bytes before it (\(got.count) of \(bytes.count))")
        check((try? Flight.parse(cut, moduleMap: jsonMap)) == nil, "\(magic): a payload with a block cut short does not parse")
    } else {
        check(false, "\(magic): a block cut short behind a sound header opens")
    }
}

// Malformed length prefixes (a stray byte, a wrapped length) never crash the tokenizer: the payload parses, or (a length
// past the bytes there are) it ends inside that row and is truncated.
for text in ["0:{\"b\":\"x\"}\n1:T-,abc\n", "0:{\"b\":\"x\"}\n1:Tffffffffffffffff,abc\n", "0:{\"b\":\"x\"}\n1:A!!,\n2:b zz,\n"] {
    let error = rootError(text)
    check(error == nil || error == .truncated, "malformed length row parses or is truncated: \(text.debugDescription) \(String(describing: error))")
}

// Deep pages build on a thread with a big stack, also when parsed from GCD threads (512 KB stacks; -O overflowed at
// ~450 nested elements, -Onone at ~65): 1,000 nested elements; 20,000 nested arrays are a malformed row.
func nested(_ depth: Int) -> String {
    root(String(repeating: #"["$","div",null,{"children":"#, count: depth) + #""leaf""# + String(repeating: "}]", count: depth))
}
let deepDone = DispatchSemaphore(value: 0)
nonisolated(unsafe) var deepResults: [Bool] = []
DispatchQueue.global().async {
    let deep = try? Flight.parse(Data(nested(1000).utf8), moduleMap: nil)
    let arrays = Data(("0:" + String(repeating: "[", count: 20000) + String(repeating: "]", count: 20000) + "\n").utf8)
    let stream = FlightStreamParser(moduleMap: nil)
    stream.feed(Data(nested(1000).utf8))
    deepResults = [deep.map { texts($0.tree) == "leaf" } ?? false, (try? Flight.parse(arrays, moduleMap: nil)) == nil,
                   texts(stream.snapshot().tree) == "leaf"]
    deepDone.signal()
}
deepDone.wait()
check(deepResults == [true, true, true], "deep payloads parse on a GCD thread: \(deepResults)")

// A path step reads the member the object's own lookup finds, whatever the object's size (a scan up to 12 members, a hash
// above): keys equal by String == (U+212A KELVIN SIGN and "K", NFD and NFC "é") match in both or in neither
// (contrarian-review-merge-2 render: a byte compare in the small case alone made them differ). Kotlin: FlightTests.kt.
do {
    let members = (0..<14).map { #""m\#($0)":\#($0)"# }.joined(separator: ",")
    let own = #""\u212a":"kelvin","e\u0301":"nfd""#
    func read(_ object: String, _ path: String) -> String {
        texts(payload("1:{" + object + "}\n" + root(#"["$","p",null,{"children":"$1:\#(path)"}]"#)).tree)
    }
    for path in ["K", #"\u212a"#, #"\u00e9"#, #"e\u0301"#] {
        let small = read(own, path), large = read(members + "," + own, path)
        check(small == large && read(own, "x") == "", "path step \(path): a small object reads \(small), a large one \(large)")
    }
}

// Numbers print like JavaScript.
let numbers: [(Double, String)] = [(0, "0"), (-0.0, "0"), (42, "42"), (-2, "-2"), (1.5, "1.5"), (0.1, "0.1"), (0.0025, "0.0025"),
                                   (1e-7, "1e-7"), (1.2345678901234568e17, "123456789012345680"), (1e21, "1e+21"), (-1.25e-9, "-1.25e-9"),
                                   (.nan, "NaN"), (-.infinity, "-Infinity")]
for (n, js) in numbers { check(FlightJSON.numberString(n) == js, "numberString(\(n)) = \(FlightJSON.numberString(n)), expected \(js)") }

// MARK: - Result

// Dev inspector (FlightDebugSlots): with a debug request, dev element tuples keep their owner and stack row ids as
// `$nnDebug`; without it nothing changes, and with it the tree is the same apart from that prop.
func withoutDebug(_ value: NNValue) -> NNValue { // (props' elements: a boundary's kept fallbacks)
    switch value {
    case .nodes(let n): .nodes(withoutDebug(n))
    case .object(let o): .object(o.mapValues(withoutDebug))
    default: value
    }
}
func withoutDebug(_ nodes: [NNNode]) -> [NNNode] {
    nodes.map { node in
        switch node {
        case let .element(tag, key, props, children):
            var p = props.mapValues(withoutDebug)
            p["$nnDebug"] = nil
            return .element(tag: tag, key: key, props: p, children: withoutDebug(children))
        case let .client(ref, key, props, children):
            var p = props
            p["$nnDebug"] = nil
            return .client(ref, key: key, props: p, children: withoutDebug(children))
        case let .suspense(fallback, children): return .suspense(fallback: withoutDebug(fallback), children: withoutDebug(children))
        default: return node
        }
    }
}
// NEXT-16.4-ONLY: the set names: 16.5's
if ["next-16.4", "next-16.4.3"].contains(capturesDir.lastPathComponent) { // the sets with dev/index.rsc of a plain app
    let devData = try! Data(contentsOf: capturesDir.appendingPathComponent("dev/index.rsc"))
    let debugParser = FlightStreamParser(moduleMap: nil, debugRequest: "req-1")
    debugParser.feed(devData)
    debugParser.finish()
    let debugTree = debugParser.snapshot().tree
    let tagged = nodes(debugTree) {
        switch $0 {
        case .element(_, _, let p, _), .client(_, _, let p, _): return p["$nnDebug"] != nil
        default: return false
        }
    }
    let first: NNObject? = tagged.first.flatMap { if case .element(_, _, let p, _) = $0 { return p["$nnDebug"]?.object }; return nil }
    check(tagged.count >= 15 && first?["r"] == .string("req-1") && first?["o"]?.string != nil && first?["s"]?.string != nil,
          "dev elements carry $nnDebug {r, o, s}: \(tagged.count) \(first ?? [:])")
    check(withoutDebug(debugTree) == (try! Flight.parse(devData, moduleMap: nil)).tree, "debug slots change nothing else")
}

// next/image and <img srcset> (Runtime/Model/NNImageSource.swift) over the vectors the Kotlin twin reads too:
// nextImage's outputs are Next's getImgProps (src/compiler/test/image-source.test.ts), chosen's Chrome's selection.
do {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/compiler/test-fixtures/image-source.json")
    let v = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
    func value(_ x: Any?) -> NNValue {
        switch x {
        case let s as String: return .string(s)
        case let n as NSNumber: return CFGetTypeID(n) == CFBooleanGetTypeID() ? .bool(n.boolValue) : .number(n.doubleValue)
        case let o as [String: Any]: return .object(NNObject(o.mapValues(value)))
        default: return .null
        }
    }
    let base = v["config"] as! [String: Any]
    for case let c as [String: Any] in v["nextImage"] as! [Any] {
        let merged = base.merging(c["config"] as? [String: Any] ?? [:]) { $1 }
        let config = try JSONDecoder().decode(NNImageConfig.self, from: JSONSerialization.data(withJSONObject: merged))
        let p = NNObject((c["props"] as! [String: Any]).mapValues(value))
        let int = { (x: NNValue?) -> Double? in x?.number ?? x?.string.flatMap { Double($0) } }
        let a = NNImageSource.nextImage(src: p["src"]!.string!, width: p["fill"]?.bool == true ? nil : int(p["width"]), quality: int(p["quality"]),
                                        sizes: p["sizes"]?.string, unoptimized: p["unoptimized"]?.bool == true, config: config)
        let out = c["out"] as! [String: Any]
        check(a.src == out["src"] as? String && a.srcSet == out["srcSet"] as? String && a.sizes == out["sizes"] as? String,
              "next/image \(c["props"]!): \(a)")
    }
    for case let c as [String: Any] in v["chosen"] as! [Any] {
        let got = NNImageSource.chosen(NNObject((c["props"] as! [String: Any]).mapValues(value)), viewportWidth: c["viewportWidth"] as! Double, scale: c["scale"] as! Double)
        check(got == c["out"] as? String, "srcset \(c["props"]!) at \(c["viewportWidth"]!) × \(c["scale"]!): \(got ?? "nil")")
    }
    func env(_ m: [String: Any]) -> NNMediaEnv {
        var e = NNMediaEnv(width: m["width"] as! Double, height: m["height"] as? Double ?? 0, scale: m["scale"] as? Double ?? 1)
        e.dark = m["dark"] as? Bool ?? false; e.canHover = m["canHover"] as? Bool ?? false; e.reduceMotion = m["reduceMotion"] as? Bool ?? false
        e.contrastMore = m["contrastMore"] as? Bool ?? false; e.reduceTransparency = m["reduceTransparency"] as? Bool ?? false
        return e
    }
    for case let c as [String: Any] in v["media"] as! [Any] { // NNMediaQuery
        let got = NNMediaQuery.matches(c["query"] as! String, env(c["env"] as! [String: Any]))
        check(got == c["out"] as? Bool, "media \(c["query"]!) \(c["env"]!): \(got)")
    }
    // color-gamut is the twins' own: UIKit draws Display P3 (Safari answers p3), the Android twin sRGB
    let gamut = ["(color-gamut: srgb)", "(color-gamut: p3)", "(color-gamut: rec2020)", "(color-gamut)", "not (color-gamut: p3)"].map { NNMediaQuery.matches($0, NNMediaEnv(width: 402, height: 874, scale: 3)) }
    check(gamut == [true, true, false, true, false], "media color-gamut on iOS (srgb, p3, rec2020, bare, not p3): \(gamut)")
    for case let c as [String: Any] in v["picture"] as! [Any] { // <picture>: pictureSource then chosen
        let e = env(c["env"] as! [String: Any]), not = Set(c["notDecoded"] as! [String])
        let sources = (c["sources"] as! [[String: Any]]).map { NNObject($0.mapValues(value)) }
        let img = NNObject((c["img"] as! [String: Any]).mapValues(value))
        let got = NNImageSource.chosen(NNImageSource.pictureSource(sources, env: e, decodes: { !not.contains($0) }) ?? img, env: e)
        check(got == c["out"] as? String, "picture \(c["about"]!): \(got ?? "nil")")
    }
    for case let c as [String: Any] in v["optimizedLocal"] as! [Any] {
        let got = NNImageSource.optimizedLocalPath(c["src"] as! String, path: c["path"] as! String, allowSVG: c["dangerouslyAllowSVG"] as? Bool == true)
        check(got == c["out"] as? String, "optimizer URL \(c["src"]!): \(got ?? "nil")")
    }
} catch { check(false, "image vectors: \(error)") }

// next/image of an app with its own images.loaderFile: the module map's `island` makes it an island (else native)
do {
    let img = "[project]/node_modules/next/dist/client/image-component.js"
    let map = try NNModuleMap(json: Data(#"{"1":{"path":"\#(img)","builtin":null,"internal":null,"island":true},"2":{"path":"\#(img)","builtin":null,"internal":null}}"#.utf8))
    check(map.resolve(id: "1").builtin == nil && map.resolve(id: "2").builtin == "next/image", "next/image island flag: \(map.resolve(id: "1")) \(map.resolve(id: "2"))")
} catch { check(false, "island module map: \(error)") }

// dangerouslySetInnerHTML (Runtime/Model/NNHTMLFragment.swift) over the vectors the Kotlin twin reads too.
do {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/compiler/test-fixtures/html-fragment.json")
    let v = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
    func plain(_ x: NNValue) -> Any {
        switch x {
        case .string(let s): return s
        case .bool(let b): return b
        case .object(let o): return o.mapValues(plain).dictionary
        default: return NSNull()
        }
    }
    func json(_ nodes: [NNNode]) -> [Any] {
        nodes.map { n -> Any in
            switch n {
            case .element(let tag, _, let props, let children): return ["tag": tag, "props": props.mapValues(plain).dictionary, "children": json(children)] as [String: Any]
            case .text(let t): return t
            default: return NSNull()
            }
        }
    }
    for case let c as [String: Any] in v["cases"] as! [Any] {
        let got = json(NNHTMLFragment.parse(c["html"] as! String))
        check((got as NSArray).isEqual(c["out"] as! NSArray), "innerHTML \(c["html"]!): \(got)")
    }
} catch { check(false, "html vectors: \(error)") }

// navigator.share's files (Runtime/JS/Web/NNShareFiles.swift) over the vectors the Kotlin twin reads too
// (model/NNShareFiles.kt; Android's intent type is Kotlin's alone): each File.name's place below nn-share; then a real
// staging: linked, two of one name apart, the earlier share's files gone, a missing source fails the share.
do {
    let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../src/compiler/test-fixtures/share-files.json")
    let v = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
    for case let c as [String: Any] in v["paths"] as! [Any] {
        let got = (c["names"] as! [String]).enumerated().map { NNShareFiles.path($0.offset, $0.element) }
        check(got == c["paths"] as! [String], "share paths \(c["names"]!): \(got)")
    }
    let fm = FileManager.default
    let dir = fm.temporaryDirectory.appendingPathComponent("nn-share-test-\(getpid())")
    defer { try? fm.removeItem(at: dir) }
    try fm.createDirectory(at: dir, withIntermediateDirectories: true)
    let a = dir.appendingPathComponent("blob-a"), b = dir.appendingPathComponent("blob-b")
    try Data("A".utf8).write(to: a); try Data("B".utf8).write(to: b)
    let root = dir.appendingPathComponent("nn-share")
    _ = NNShareFiles.stage([(a, "old.txt")], in: root)
    let staged = NNShareFiles.stage([(a, "x.png"), (b, "x.png")], in: root) ?? []
    check(staged.map { "\($0.deletingLastPathComponent().lastPathComponent)/\($0.lastPathComponent)=\(String(decoding: (try? Data(contentsOf: $0)) ?? Data(), as: UTF8.self))" } == ["0/x.png=A", "1/x.png=B"]
          && !fm.fileExists(atPath: root.appendingPathComponent("0/old.txt").path), "share staging: \(staged)")
    let links = (try? fm.attributesOfItem(atPath: a.path)[.referenceCount] as? Int) ?? 0
    check(links == 2, "share staging links the object URL's file (no copy): \(links) links")
    check(NNShareFiles.stage([(dir.appendingPathComponent("missing"), "m.png")], in: root) == nil, "share staging: a missing file fails")
} catch { check(false, "share vectors: \(error)") }

if failures.isEmpty {
    print("all checks passed")
} else {
    print("\(failures.count) FAILURES (Swift outputs in \(outDir.path)/swift):")
    for f in failures.prefix(20) { print("  - \(f)") }
}

// MARK: - Performance

func measure(_ label: String, iterations: Int = 3000, _ body: () -> Int) {
    let clock = ContinuousClock()
    for _ in 0..<300 { sink &+= body() }
    let samples = (0..<iterations).map { _ in microseconds(clock.measure { sink &+= body() }) }.sorted()
    let mean = samples.reduce(0, +) / Double(samples.count)
    print(label.padding(toLength: 50, withPad: " ", startingAt: 0)
          + String(format: "median %6.1f µs   p90 %6.1f µs   mean %6.1f µs", samples[samples.count / 2], samples[samples.count * 9 / 10], mean))
}

if runBench {
    print("\nperformance (-O, warm, 3000 runs each):")
    print(String(format: "cold first Flight.parse in process (build/index.rsc): %.1f µs", coldMicros))
    for (rel, map) in [("build/index.rsc", jsonMap), ("dev/index.rsc", nil), ("start/live.rsc", jsonMap), ("build/about.rsc", jsonMap)] as [(String, NNModuleMap?)] {
        let data = try! Data(contentsOf: capturesDir.appendingPathComponent(rel))
        measure("\(rel) (\(data.count) B) Flight.parse") { try! Flight.parse(data, moduleMap: map).tree.count }
        let bytes = Array(data)
        measure("  tokenize + chunk table only") {
            var tokenizer = FlightTokenizer()
            let table = FlightChunkTable()
            tokenizer.feed(bytes, table.add)
            return table.styleHints.count
        }
        let parser = FlightStreamParser(moduleMap: map)
        parser.feed(data)
        parser.finish()
        measure("  snapshot() of a fully parsed stream") { parser.snapshot().tree.count }
        if rel.hasPrefix("dev/") { // what the dev inspector's debug slots cost a dev payload
            measure("  stream parse + snapshot, plain") {
                let p = FlightStreamParser(moduleMap: map)
                p.feed(data)
                p.finish()
                return p.snapshot().tree.count
            }
            measure("  stream parse + snapshot, debugRequest") {
                let p = FlightStreamParser(moduleMap: map, debugRequest: "r")
                p.feed(data)
                p.finish()
                return p.snapshot().tree.count
            }
        }
    }
}


exit(failures.isEmpty ? 0 : 1)

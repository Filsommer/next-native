// Yoga's Chrome-laid-out fixtures through the iOS runtime's NNDocument (a Mac Catalyst binary: run.sh), the twin of
// android/tests/yoga-fixtures/YogaFixtures.kt: android/tests/yoga-fixtures/run.sh compares the two dumps byte for byte,
// then both with Chrome. Usage: dom <spec.json> <out.txt>; prints the screen scale (the Kotlin run takes the same).
// The dump: "<tag> <case>~<node> x y w h" per element (document CSS px: its box's layoutFrame summed up the parentBox
// chain, each value as a Float, 3 decimals), "<tag> <id> none" for an element without a box.
import UIKit

let args = CommandLine.arguments
let spec = try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: args[1]))) as! [String: Any]
let table = try! NNStyleTable(json: Data((spec["table"] as! String).utf8))
let d = NNDocument(styles: table, fonts: NNFonts(registry: NNFontRegistry(families: [:], bundleRoot: URL(fileURLWithPath: "/"))),
                   env: NNStyleEnv(dark: false, width: 820, height: 30000))
print("SCALE \(UIScreen.main.scale)")
/// A flush, then what it scheduled on the main queue (setNeedsFlush's later flush), as the app's run loop runs it.
func flush() { d.flush(); for _ in 0..<5 { RunLoop.main.run(until: Date().addingTimeInterval(0.002)) } }
var named: [(String, NNElement)] = []
func val(_ v: Any) -> NNValue {
    if let s = v as? String { return .string(s) }
    if let n = v as? NSNumber { return .number(n.doubleValue) }
    if let o = v as? [String: Any] { return .object(NNObject(o.mapValues { val($0) })) }
    return .null
}
func build(_ b: [String: Any]) -> NNElement {
    var props: [String: NNValue] = ((b["props"] as? [String: Any]) ?? [:]).mapValues { val($0) }
    props["style"] = val(b["style"] ?? [String: Any]())
    let e = d.createElement((b["tag"] as? String) ?? "div", props: NNObject(props))
    if let id = b["id"] as? String { named.append((id, e)) }
    if let t = b["text"] as? String { d.append(d.createText(t), to: e) }
    for k in (b["kids"] as? [[String: Any]]) ?? [] { d.append(build(k), to: e) }
    return e
}
let root = d.createElement("div", props: ["style": .object([:])])
for c in spec["cases"] as! [[String: Any]] {
    // 500 rows would make the root a virtual list (any kinds since virtual-lists-on-demand): every row is built
    let id = c["id"] as! String
    let w = d.createElement("div", props: ["className": .string(id), "style": .object(["marginBottom": .number(20), "overflow": .string("hidden"), "--native-virtual-list": .string("off")])])
    named.append((id, w)); d.append(build(c["box"] as! [String: Any]), to: w); d.append(w, to: root)
}
var out = ""
func dump(_ tag: String) {
    for (id, e) in named {
        guard let b = e.box, !b.layoutFrame.isNull else { out += "\(tag) \(id) none\n"; continue }
        var x: Float = 0, y: Float = 0
        var p: NNBox? = b
        while let q = p { x += Float(q.layoutFrame.minX); y += Float(q.layoutFrame.minY); p = q.parentBox }
        out += String(format: "%@ %@ %.3f %.3f %.3f %.3f\n", tag, id, Double(x), Double(y), Double(Float(b.layoutFrame.width)), Double(Float(b.layoutFrame.height)))
        // next-native's own fixtures (fixtures/): their root's scroll extent too, as `root_scroll` (Chrome's scrollWidth /
        // scrollHeight in chrome.json; a right-to-left scroller's overflow past its left edge counts)
        if id.hasPrefix("nn_"), id.hasSuffix("~root") {
            let e = b.view.contentExtent, left = b.view.contentLeftOverflow
            out += String(format: "%@ %@_scroll 0.000 0.000 %.3f %.3f\n", tag, id, Double(Float(e.width + left)), Double(Float(e.height)))
        }
    }
}
let t0 = CFAbsoluteTimeGetCurrent()
d.setRoot(root); flush()
print("swift first flush ms \(String(format: "%.1f", (CFAbsoluteTimeGetCurrent() - t0) * 1000))")
dump("settled")
// a relayout at another width and back (incremental layout must land where the first one did)
d.setProps(root, ["style": .object(["width": .number(700)])]); flush()
d.setProps(root, ["style": .object([:])]); flush()
dump("again")
try! out.write(toFile: args[2], atomically: true, encoding: .utf8)

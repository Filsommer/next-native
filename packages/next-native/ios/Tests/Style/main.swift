// macOS harness for the Swift style resolver: replays the browser conformance fixtures
// (computed by Chrome for the boilerplate page in 4 environments)
// with the same comparison rules as conformance.mjs, plus hover states and inline-style/font checks.
// Run: ios/Tests/Style/run.sh

import CoreText
import Foundation

let here = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "fixtures")
let table = try NNStyleTable(json: Data(contentsOf: here.appendingPathComponent("styles.json")))
var failures: [String] = []
var checked = 0

func check(_ ok: Bool, _ what: @autoclosure () -> String) {
    checked += 1
    if !ok { failures.append(what()) }
}

// A script can activate a previously folded declaration after the rule set was matched.
// Part dependencies must track those changes even for a rule set already held by an element.
do {
    let parts = try NNStyleTable(json: Data(#"""
    {"v":1, "rem":16, "inherited":[], "tags":{},
     "vars":{"light":{"--accent":"#111111"},"dark":{}},
     "classes":{
       "field":[[10,"placeholder",{"color":"#111111"}]],
       "label":[[11,"after",{"color":{"$css":"var(--label, var(--fallback))"},"--ref":"var(--source)"}]],
       "control":[[12,"control-thumb",{"backgroundColor":{"$css":"var(--fill)"}}]],
       "dialog":[[13,"backdrop",{"opacity":{"$css":"var(--shade)"}}]],
       "plain":[[14,"",{"color":{"$css":"var(--normal)"}}]]},
     "scriptVars":{"names":["--accent"],"data":"{\"entries\":{\"10\":{\"color\":{\"$css\":\"var(--accent)\"}}}}"}}
    """#.utf8))
    let matched = parts.rules(tag: "input", className: "field label control dialog plain")
    for name in ["--label", "--fallback", "--source", "--fill", "--shade"] {
        check(matched.partReads(anyOf: ["--other", name]), "missing part dependency \(name)")
    }
    check(!matched.partReads(anyOf: ["--accent", "--other", "--normal"]), "folded and ordinary declarations")
    check(parts.scriptVar("--accent"), "switch the placeholder declaration")
    check(matched.partReads(anyOf: ["--accent"]), "a previously matched rule set sees the new dependency")
    check(!matched.partReads(anyOf: ["--normal"]), "the host's own variables stay separate")
    check(!matched.partReads(anyOf: []), "empty change set")
}

// MARK: - Fixture comparison (port of cmp() in conformance.mjs)

let props = ["display", "flexDirection", "alignItems", "justifyContent", "flexGrow", "flexShrink", "flexBasis", "rowGap", "columnGap",
             "color", "backgroundColor", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign",
             "textDecorationLine", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginRight",
             "marginBottom", "marginLeft", "borderTopWidth", "borderTopColor", "borderTopLeftRadius", "maxWidth", "minHeight",
             "filter", "opacity"]

/// JavaScript's `String(x)` for our values.
func js(_ v: NNStyleValue) -> String {
    func num(_ n: Double) -> String { n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n) }
    switch v {
    case .number(let n), .multiplier(let n): return num(n)
    case .percent(let n): return num(n) + "%"
    case .keyword(let k): return k
    default: return "\(v)"
    }
}

func px(_ s: String) -> Double? { Double(s.replacingOccurrences(of: "px", with: "")) }

func rgba(_ v: NNStyleValue) -> [Double] {
    guard let c = v.color else { return [0, 0, 0, 0] }
    return [c.r, c.g, c.b, c.a].map { ($0 * 255).rounded() }
}

func compare(_ c: NNComputedStyle, _ expected: [String: Any], path: String, env: String) {
    for name in props {
        let prop = NNProp.byName[name]![0]
        let ours = c[prop]
        let theirs = expected[name]!
        var ok: Bool
        switch name {
        case "color", "backgroundColor", "borderTopColor":
            let a = rgba(ours), b = theirs as! [Double]
            ok = (a[3] == 0 && b[3] == 0) || zip(a, b).allSatisfy { abs($0 - $1) <= 3 }
        case "fontFamily":
            let first = (theirs as! String).split(separator: ",")[0].trimmingCharacters(in: .whitespaces)
                .trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            let map = ["ui-monospace": "system-mono", "-apple-system": "system", "system-ui": "system", "monospace": "system-mono",
                       "Times New Roman": "Times New Roman", "Times": "Times New Roman"]
            ok = js(ours) == first || js(ours) == map[first]
        case "lineHeight":
            let t = theirs as! String
            ok = c.lineHeightPx.map { abs($0 - (px(t) ?? .nan)) < 0.05 } ?? (t == "normal")
        case "letterSpacing":
            let t = theirs as! String
            ok = ours == .keyword("normal") ? (t == "normal" || px(t) == 0) : abs((ours.number ?? .nan) - (px(t) ?? .nan)) < 0.01
        case "borderTopLeftRadius":
            let o = ours.number.map { $0 >= 1e6 ? "inf" : js(.number($0)) } ?? js(ours)
            let t = px(theirs as! String).map { $0 >= 1e6 ? "inf" : js(.number($0)) } ?? "?"
            ok = o == t
        case "filter":
            let list = ours.list ?? []
            let o = list.isEmpty ? "none" : list.map { f in
                let parts = f.list ?? []
                return "\(js(parts[0]))(\(parts.dropFirst().map(js).joined(separator: " ")))"
            }.joined(separator: " ")
            ok = o == theirs as! String
        default:
            let t = theirs as! String
            if name == "minHeight", ours == .keyword("auto") { ok = t == "auto" || t == "0px" }
            else if let n = ours.number { ok = abs(n - (px(t) ?? .nan)) < 0.01 }
            else { ok = js(ours) == t }
        }
        check(ok, "[\(env)] \(path) \(name): ours=\(ours) browser=\(theirs)")
    }
}

/// The fixtures lost two inline attributes (conformance.mjs `strip()`): Next's metadata `<div hidden>` (the only
/// class-less div under body) and next/image's `style="color:transparent"` on every `<img>`. Re-add them.
func inlineDecls(tag: String, cls: [String], parentTag: String?) -> [NNDecl] {
    if tag == "div", cls.isEmpty, parentTag == "body" { return [NNDecl(prop: .display, value: .keyword("none"))] }
    if tag == "img" { return NNInlineStyle.decls(["color": "transparent"]) }
    return []
}

func walk(_ node: [String: Any], parent: NNComputedStyle?, parentTag: String?, env: NNStyleEnv, envName: String, path: String) {
    let tag = node["tag"] as! String
    let cls = node["cls"] as! [String]
    let rules = table.rules(tag: tag, className: cls.joined(separator: " "))
    let c = NNStyleResolver.compute(rules, inline: inlineDecls(tag: tag, cls: cls, parentTag: parentTag), table: table, env: env, parent: parent)
    compare(c, node["expected"] as! [String: Any], path: path, env: envName)
    for (i, child) in (node["children"] as! [[String: Any]]).enumerated() {
        walk(child, parent: c, parentTag: tag, env: env, envName: envName, path: "\(path) > \(child["tag"]!)[\(i)]")
    }
}

for name in ["iphone17pro-light", "iphone17pro-dark", "landscape-dark", "ipad-light"] {
    let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: here.appendingPathComponent("\(name).json"))) as! [String: Any]
    let e = fixture["env"] as! [String: Any]
    let env = NNStyleEnv(dark: e["scheme"] as! String == "dark", width: e["width"] as! Double, height: e["height"] as! Double)
    walk(fixture["tree"] as! [String: Any], parent: nil, parentTag: nil, env: env, envName: name, path: "html")
}
let fixtureChecks = checked

// MARK: - Hover / pressed states (expected values from conformance/hover.mjs, styles.md §6)

let deploy = "flex h-12 w-full items-center justify-center gap-2 rounded-full bg-foreground px-5 text-background transition-colors hover:bg-[#383838] dark:hover:bg-[#ccc] md:w-[158px]"
let docs = "flex h-12 w-full items-center justify-center rounded-full border border-solid border-black/[.08] px-5 transition-colors hover:border-transparent hover:bg-black/[.04] dark:border-white/[.145] dark:hover:bg-[#1a1a1a] md:w-[158px]"
for (dark, cls, bg, border) in [(false, deploy, "#383838", nil), (true, deploy, "#cccccc", nil),
                                (false, docs, "#0000000a", "#00000000"), (true, docs, "#1a1a1a", nil)] {
    let env = NNStyleEnv(dark: dark, width: 1024, height: 900)
    var parent = NNComputedStyle.initial
    parent[.color] = .color(NNColor(hex: dark ? "#ededed" : "#171717")!)
    let c = NNStyleResolver.compute(table.rules(tag: "a", className: cls), table: table, env: env, state: [.hover], parent: parent)
    check(c[.backgroundColor] == .color(NNColor(hex: bg)!), "hover \(dark ? "dark" : "light") bg: \(c[.backgroundColor]) != \(bg)")
    if let border { check(c[.borderTopColor] == .color(NNColor(hex: border)!), "hover border: \(c[.borderTopColor])") }
    let idle = NNStyleResolver.compute(table.rules(tag: "a", className: cls), table: table, env: env, parent: parent)
    check(idle[.backgroundColor] != c[.backgroundColor], "hover must change the background")
    check(table.rules(tag: "a", className: cls).dependency.contains(.state), "hover classes must report a state dependency")
}

// A layer length with font units needs the later pass. A shadow uses the resolved color.
do {
    let t = try NNStyleTable(json: Data(contentsOf: here.appendingPathComponent("template-passes.json")))
    let s = NNStyleResolver.compute(t.rules(tag: "div", className: "probe"), table: t,
                                    env: NNStyleEnv(dark: false, width: 402, height: 874), parent: nil)
    check(s[.paddingLeft] == .number(12) && s[.color] == .color(NNColor(hex: "#264899")!) && s[.backgroundColor] == s[.color],
          "template lengths and colors")
    check(s[.backgroundSize] == .list([.list([.number(12), .number(32)])]), "layer template: \(s[.backgroundSize])")
    if case .object(let shadow)? = s[.boxShadow].list?.first {
        check(shadow["blur"] == .number(12) && shadow["color"] == s[.color], "shadow template: \(shadow)")
    } else { check(false, "missing template shadow") }
}

// MARK: - Inline styles (Next's built-in 404 page) and cascade order of shorthands

let env = NNStyleEnv(dark: false, width: 402, height: 874)
let inline = NNInlineStyle.decls(["display": "inline-block", "margin": "0 20px 0 0", "padding": "0 23px 0 0", "fontSize": 24,
                                  "fontWeight": 500, "lineHeight": "49px", "height": "100vh", "marginTop": 4,
                                  "fontFamily": "system-ui,\"Segoe UI\",Roboto,Helvetica,Arial,sans-serif",
                                  "borderRight": "1px solid rgba(0,0,0,.3)"], fonts: table.fonts)
let h = NNStyleResolver.compute(table.rules(tag: "h1", className: "next-error-h1"), inline: inline, table: table, env: env,
                                parent: NNComputedStyle.initial)
check(h[.marginRight] == .number(20) && h[.marginTop] == .number(4) && h[.paddingRight] == .number(23), "inline margin/padding: \(h[.marginRight]) \(h[.marginTop])")
check(h[.fontSize] == .number(24) && h.lineHeightPx == 49 && h.fontWeight == 500, "inline font: \(h[.fontSize]) \(h[.lineHeight])")
check(h[.height] == .number(874) && h.display == "inline-block" && h[.fontFamily] == .keyword("system"), "inline height/display/font: \(h[.height]) \(h[.fontFamily])")
check(h[.borderRightWidth] == .number(1) && h[.borderRightColor].color.map { abs($0.a - 0.3) < 0.01 } == true, "inline border: \(h[.borderRightColor])")
check(NNInlineStyle.decls(["lineHeight": 1.5]).first?.value == .multiplier(1.5), "unitless inline lineHeight")
check(NNInlineStyle.decls(["WebkitBackgroundClip": "text"]) == NNInlineStyle.decls(["backgroundClip": "text"]) && NNInlineStyle.decls(["WebkitBackgroundClip": "text"]).first?.prop == .backgroundClip, "inline WebkitBackgroundClip is background-clip (lost-rechecks-1130)")
// A shorthand re-parsed after var() substitution still has to resolve the size against the viewport.
for (size, want) in [("clamp(32px, 3.3vw, 44px)", 32.0), ("calc(10vw / 2)", 20.1)] {
    let decls = NNInlineStyle.decls(["font": "600 \(size)/1.5 system-ui"])
    let styled = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: decls, table: table, env: env, parent: nil)
    check(abs(styled.fontSize - want) < 0.001 && styled.fontWeight == 600 && styled[.lineHeight] == .multiplier(1.5),
          "font shorthand \(size) resolved to \(styled.fontSize)")
}
// layout-small-crashes: a `font` whose size word is a lone "/" is invalid (dropped; MAIN trapped: Swift's split dropped the
// empty pieces, STYLE-9), a lone `calc(` length stays a keyword (Android threw, STYLE-5); <ol start> / <li value> as HTML's
// rules for parsing integers (MAIN trapped in Int(1e20); out of 32-bit range = no attribute, as Chrome: LAYOUT-6)
check(NNInlineStyle.decls(["font": "/ 1.5 Inter"]).isEmpty, "font '/ 1.5 Inter' is dropped: \(NNInlineStyle.decls(["font": "/ 1.5 Inter"]))")
check(NNInlineStyle.decls(["width": "calc("]).first?.value == .keyword("calc("), "a lone calc( width: \(NNInlineStyle.decls(["width": "calc("]))")
let htmlIntegers: [(NNValue, Int?)] = [(.number(1e20), nil), (.number(3e9), nil), (.number(-3e9), nil), (.number(2147483647), 2147483647),
    (.number(-2147483648), -2147483648), (.number(.nan), nil), (.number(.infinity), nil), (.number(2.5), 2), (.number(-2.5), -2),
    (.number(1.5e21), 1), (.string("3000000000"), nil), (.string(" 12abc"), 12), (.string("+7"), 7), (.string("-0"), 0),
    (.string("000000000000003"), 3), (.string("abc"), nil), (.string(""), nil), (.string("\t-5"), -5), (.string("1e20"), 1)]
// an SVG font-size="large" / "smaller" presentation attribute is a size (STYLE-8; MAIN: the keyword, 16 px)
for (text, want) in [("large", NNStyleValue.number(18)), ("smaller", .em(0.8333)), ("x-small", .number(10))] {
    var out: [NNDecl] = []
    NNInlineStyle.presentation(key: "font-size", number: nil, text: text, tag: "text", into: &out)
    check(out.last(where: { $0.prop == .fontSize })?.value == want, "svg font-size=\(text): \(out), \(want) expected")
}
for (v, want) in htmlIntegers { check(NNCounters.htmlInteger(v) == want, "htmlInteger(\(v)) = \(String(describing: NNCounters.htmlInteger(v))), \(String(describing: want)) expected") }
// layout-small-crashes §4: values past the integer range (React passes 1e20 / Infinity through): MAIN trapped in
// `Int(Double)` (borderImageWidth / borderImageOutset 1e20 and Infinity, overflowClipMargin '1e20px', repeat(1e20, 1fr), a
// 1e20fr track, <font size={1e20}>). Chrome 157: border-image
// 1e20 valid, Infinity invalid; <font size> digits past the 32-bit range read 0 (10 / 16 / 16 px); repeat() in grid-auto-*
// invalid; repeat counts capped (Chrome at 10^7, nn_grid's engine at 10000 tracks)
for (v, want) in [(NNValue.number(1e20), 10.0), (.string("100000000000000000000"), 10), (.string("+100000000000000000000"), 16),
                  (.string("-100000000000000000000"), 16), (.number(2147483647), 48), (.string("2147483648"), 10), (.number(1e21), 10),
                  (.number(-2), 10), (.number(5), 24), (.string("+2"), 24), (.string("0007"), 48)] as [(NNValue, Double)] {
    check(NNInlineStyle.legacyFontSize(v) == want, "<font size=\(v)>: \(String(describing: NNInlineStyle.legacyFontSize(v))), Chrome \(want)")
}
check(NNInlineStyle.legacyFontSize(.number(.infinity)) == nil && NNInlineStyle.legacyFontSize(.string("x")) == nil, "<font size=Infinity / x>: no size")
for key in ["borderImageWidth", "borderImageOutset"] {
    let big = NNInlineStyle.decls([key: 1e20]).first?.value, inf = NNInlineStyle.decls([key: Double.infinity])
    check(big?.list?.count == 4 && big?.list?.first == .keyword("9223372036854775807x"), "\(key) 1e20: \(String(describing: big)) (Android's toLong text)")
    check(inf.isEmpty, "\(key) Infinity is invalid (Chrome): \(inf)")
}
check(NNInlineStyle.decls(["overflowClipMargin": "1e20px"]).first?.value == .keyword("padding-box 9223372036854775807px"), "overflowClipMargin 1e20px: \(NNInlineStyle.decls(["overflowClipMargin": "1e20px"]))")
check(NNInlineStyle.decls(["overflowClipMargin": "Infinitypx"]).isEmpty, "overflowClipMargin Infinitypx is invalid (Chrome)")
let repeated = NNInlineStyle.decls(["gridTemplateColumns": "repeat(1e20, 1fr)"]).first?.value.list
check(repeated?.count == 10000 && repeated?.first == .keyword("1fr"), "repeat(1e20, 1fr): \(repeated?.count ?? -1) tracks, 10000 expected")
check(NNInlineStyle.decls(["gridTemplateRows": "repeat(3, 1e20fr)"]).first?.value == .list(Array(repeating: .keyword("9223372036854775807fr"), count: 3)),
      "1e20fr: \(NNInlineStyle.decls(["gridTemplateRows": "repeat(3, 1e20fr)"]))")
check(NNInlineStyle.decls(["gridAutoColumns": "repeat(1e20, 1fr)"]).first?.value.list == nil && NNInlineStyle.decls(["gridAutoRows": "repeat(2, 10px)"]).first?.value.list == nil,
      "repeat() in grid-auto-* is invalid (Chrome): \(NNInlineStyle.decls(["gridAutoRows": "repeat(2, 10px)"]))")
check(NNInlineStyle.decls(["gridAutoRows": "10px 1fr"]).first?.value == .list([.number(10), .keyword("1fr")]), "grid-auto-rows 10px 1fr")
check((1e20).saturatingInt32 == 2147483647 && (-Double.infinity).saturatingInt == .min && Double.nan.saturatingInt == 0 && (2.9).saturatingInt == 2,
      "saturating conversions (Kotlin's toInt / toLong)")

// MARK: - Run-time sheets' @keyframes (edge-sileo-native: sileo's header blur-fade and spinner; runtime/web/sheets.js):
// defined by name, an appended sheet's over the build's, a prepended sheet's only where the build has none

let kfTable = try NNStyleTable(json: Data(#"{"v":1,"rem":16,"inherited":[],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},"tags":{},"children":{},"keyframes":{"fade":[[1,{"opacity":0.5}]],"pulse":[[1,{"opacity":0.5}]]},"unsupported":{},"classes":{}}"#.utf8))
_ = kfTable.setRuntimeSheets(#"{"tags":{},"classes":{},"children":{},"descendants":{},"keyframes":"{\"sileo-spin\":[[1,{\"transform\":\"rotate(360deg)\"}]],\"pulse\":[[1,{\"opacity\":\"0\"}]]}","keyframesBefore":"{\"fade\":[[1,{\"opacity\":\".25\"}]],\"pre\":[[0,{\"opacity\":\"0\"}],[1,{\"opacity\":\"1\"}]]}"}"#)
check(kfTable.keyframes["sileo-spin"]?.count == 1 && kfTable.keyframes["sileo-spin"]?[0].decls.contains { $0.prop == .transform } == true,
      "a run-time sheet's @keyframes defined: \(String(describing: kfTable.keyframes["sileo-spin"]))")
check(kfTable.keyframes["pre"]?.map(\.offset) == [0, 1], "a prepended sheet's @keyframes of a new name defined")
check(kfTable.keyframes["fade"]?.first?.decls.first?.value == .number(0.5), "a prepended sheet's @keyframes lose to the build's: \(String(describing: kfTable.keyframes["fade"]))")
check(kfTable.keyframes["pulse"]?.first?.decls.first?.value == .number(0), "an appended sheet's @keyframes win over the build's: \(String(describing: kfTable.keyframes["pulse"]))")
// a run-time sheet's @keyframes text going A -> B -> A (a <style> whose text follows state): A applies again
// (edge-sileo-native fix; Kotlin twin: StyleTests)
do {
    func sheet(_ v: String) -> String { #"{"tags":{},"classes":{},"children":{},"descendants":{},"keyframes":"{\"grow\":[[1,{\"opacity\":\""# + v + #"\"}]]}"}"# }
    func now() -> NNStyleValue? { kfTable.keyframes["grow"]?.first?.decls.first?.value }
    _ = kfTable.setRuntimeSheets(sheet("0.4")); let a = now()
    _ = kfTable.setRuntimeSheets(sheet("0.7")); let b = now()
    _ = kfTable.setRuntimeSheets(sheet("0.4")); let c = now()
    check(a == .number(0.4) && b == .number(0.7) && c == .number(0.4), "@keyframes A -> B -> A: \(String(describing: a)) \(String(describing: b)) \(String(describing: c))")
}

// MARK: - Font features (NNFontFeatures): inherited longhands, font-kerning first, font-feature-settings last, `font` resets

let ffTable = try NNStyleTable(json: Data(#"{"v":1,"rem":16,"inherited":["fontVariantNumeric","fontVariantCaps","fontKerning","fontFeatureSettings"],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},"tags":{},"children":{},"keyframes":{},"unsupported":{},"classes":{}}"#.utf8))
func ffStyle(_ style: NNOrderedMap<Any>, parent: NNComputedStyle) -> NNComputedStyle {
    NNStyleResolver.compute(ffTable.rules(tag: "span", className: ""), inline: NNInlineStyle.decls(style), table: ffTable, env: env, parent: parent)
}
func ffText(_ s: NNComputedStyle) -> String { NNFontFeatures.of(s).map { "\($0.tag)=\($0.value)" }.joined(separator: ",") }
let ffParent = ffStyle(["fontVariantNumeric": "oldstyle-nums", "fontKerning": "none"], parent: .initial)
let ffChild = ffStyle(["fontVariantCaps": "small-caps", "fontFeatureSettings": "\"smcp\" off, 'ss01'"], parent: ffParent)
check(ffText(ffChild) == "kern=0,smcp=0,onum=1,ss01=1", "font features: \(ffText(ffChild))")
check(ffText(ffStyle(["font": "small-caps 12px serif"], parent: ffParent)) == "smcp=1", "font features after `font`: \(ffText(ffStyle(["font": "small-caps 12px serif"], parent: ffParent)))")
check(ffText(ffStyle(["fontVariant": "none all-small-caps"], parent: ffParent)) == "kern=0,onum=1", "invalid font-variant kept the parent's")
check(ffText(ffStyle(["fontVariantLigatures": "none"], parent: .initial)) == "liga=0,clig=0,dlig=0,hlig=0,calt=0", "font-variant-ligatures: none")
// CSS Fonts 4 §5.2 weight matching (NNFontRegistry.weightRank, the Kotlin twin NNFontMatch.weightRank): the face a
// family's weights give for a desired weight (MAIN took the nearest, the first of a tie)
func matched(_ weights: [Double], _ d: Double) -> Double { weights.min { NNFontRegistry.weightRank($0, desired: d) < NNFontRegistry.weightRank($1, desired: d) }! }
for (weights, d, want) in [([400.0, 700], 600.0, 700.0), ([400, 700], 550, 700), ([400, 600], 500, 400), ([300, 500], 400, 500),
                           ([200, 400], 300, 200), ([400, 700], 500, 400), ([100, 900], 500, 100), ([500, 700], 450, 500)] {
    check(matched(weights, d) == want, "font matching \(weights) at \(d): \(matched(weights, d)), CSS \(want)")
}
check(NNFontFeatures.of(.initial).isEmpty, "no features by default")
// wpt-text-5: font-variant's historical-forms (hist), font-stretch matching (CSS Fonts 4 §5.2: narrower first at or below
// 100 %, wider first above), the inline font-size-adjust / font-stretch values, alternates per family
check(ffText(ffStyle(["fontVariant": "historical-forms small-caps"], parent: .initial)) == "smcp=1,hist=1", "historical-forms: \(ffText(ffStyle(["fontVariant": "historical-forms small-caps"], parent: .initial)))")
func widthMatched(_ widths: [Double], _ d: Double) -> Double { widths.min { NNFontRegistry.stretchRank($0, desired: d) < NNFontRegistry.stretchRank($1, desired: d) }! }
for (widths, d, want) in [([75.0, 100, 125], 87.5, 75.0), ([75, 100, 125], 112.5, 125), ([75, 125], 100, 75), ([100, 125], 87.5, 100), ([50, 75], 150, 75)] {
    check(widthMatched(widths, d) == want, "width matching \(widths) at \(d): \(widthMatched(widths, d)), CSS \(want)")
}
let adjusted = ffStyle(["fontSizeAdjust": "ic-width 1.5", "fontStretch": "semi-expanded", "lineBreak": "anywhere"], parent: .initial)
check(adjusted[.fontSizeAdjust].keyword == "ic-width 1.5" && adjusted[.fontStretch].number == 112.5 && adjusted[.lineBreak].keyword == "anywhere",
      "inline font-size-adjust / font-stretch / line-break")
check(ffStyle(["fontSizeAdjust": "0.5"], parent: .initial)[.fontSizeAdjust].keyword == "ex-height 0.5", "font-size-adjust's default metric")
var altStyle = NNComputedStyle.initial
altStyle[.fontVariantAlternates] = .keyword("\"hist\" 1;fwf=\"salt\" 3;other=\"ss01\" 1")
check(NNFontFeatures.of(altStyle, family: "FWF").map { "\($0.tag)=\($0.value)" } == ["hist=1", "salt=3"], "alternates of the drawing family")
check(NNFontFeatures.of(altStyle, family: "x").map { "\($0.tag)=\($0.value)" } == ["hist=1"], "alternates of another family")
// the default fixed font's 13 px is the bare generic monospace's only (Blink, WebKit; the converter's resolveFontFamily)
let monoSizes = ["monospace", "monospace, monospace", "monospace, serif", "Consolas, monospace", "Menlo, monospace"]
    .map { ffStyle(["fontFamily": $0], parent: .initial)[.fontSize].number ?? -1 }
check(monoSizes == [13, 16, 16, 16, 16], "default fixed font size only for the bare generic: \(monoSizes)")
// the generic serif stays a keyword of its own, not Times New Roman (its CJK fallback is the language's serif face;
// wpt-text-5-resume fix, the converter's GENERIC_FAMILIES)
let serifStacks = ["serif", "Georgia, serif", "Georgia, 'Times New Roman', serif", "Times New Roman"]
    .map { ffStyle(["fontFamily": $0], parent: .initial)[.fontFamily].keyword ?? "-" }
check(serifStacks == ["serif", "Georgia,serif", "Georgia,Times New Roman,serif", "Times New Roman"], "generic serif: \(serifStacks)")

// MARK: - Root vars an entry overrides stay references in inline styles (tw-converter-fixes-on-device-fix): Radix Themes'
// P3 palette is `<html>`'s entry under `ios` over the hex in :root; an inline `background: var(--amber-9)` took :root's
// hex at style time (iOS showed the hex, Safari the P3 value). The Kotlin twin: StyleTests entryVars.
let evTable = try NNStyleTable(json: Data(##"{"v":1,"rem":16,"inherited":[],"vars":{"light":{"--c":"#ff0000","--d":"#0000ff","--e":"#00ff00"},"dark":{}},"initial":{},"fonts":{},"tags":{":root":[[1,"ios",{"--c":"color(display-p3 1 0.77 0.26 / 1)"}]]},"children":{},"keyframes":{},"unsupported":{},"classes":{"theme":[[2,"",{"--e":"#123456"}]]}}"##.utf8))
check(evTable.substituteRootVars("var(--c) var(--d) var(--e)", dark: false, keepUnknown: true) == "var(--c) #0000ff var(--e)"
      && evTable.readsLiveVar("var(--c)") && evTable.readsLiveVar("1px solid var(--e)") && !evTable.readsLiveVar("var(--d)"),
      "root vars an entry overrides stay references: \(evTable.substituteRootVars("var(--c) var(--d) var(--e)", dark: false, keepUnknown: true))")

// MARK: - An inline font-family reading a var() an element sets (halo-font-picker): next/font's variable class on <html>
// (also a root var, as the converter files it), an ancestor's inline one, a missing one (inherited). The Kotlin twin: inlineFamilyVars.
let ifTable = try NNStyleTable(json: Data(##"{"v":1,"rem":16,"inherited":["fontFamily"],"vars":{"light":{"--f":"\"Geist\", \"Geist Fallback\""},"dark":{}},"initial":{},"fonts":{"Geist":{"faces":[{"weight":[100,900],"style":"normal","files":[{"url":"fonts/g.woff2"}]}]}},"tags":{},"children":{},"keyframes":{},"unsupported":{},"classes":{"v":[[1,"",{"--f":"\"Geist\", \"Geist Fallback\""}]]}}"##.utf8))
func ifFamily(_ text: String, tag: String = "", presentation: Bool = false) -> String {
    let html = NNStyleResolver.compute(ifTable.rules(tag: "html", className: "v"), inline: NNInlineStyle.decls(["fontFamily": "Georgia"]), inlineVars: ["--own": "Menlo"], table: ifTable, env: env, parent: nil)
    let raw = ifTable.substituteRootVars(text, dark: false, keepUnknown: NNInlineStyle.keepsVars("fontFamily") || ifTable.readsLiveVar(text))
    let decls = presentation ? NNInlineStyle.presentation(key: "fontFamily", number: nil, text: text, tag: "text", fonts: ifTable.fonts) ?? [] : NNInlineStyle.decls(["fontFamily": raw], fonts: ifTable.fonts)
    return NNStyleResolver.compute(ifTable.rules(tag: "span", className: ""), inline: decls, table: ifTable, env: env, parent: html)[.fontFamily].keyword ?? "-"
}
let ifGot = [ifFamily("var(--f), system-ui, sans-serif"), ifFamily("var(--own)"), ifFamily("var(--none)"), ifFamily("var(--none, Georgia)"), ifFamily("var(--f)", presentation: true)]
check(ifGot == ["Geist", "Menlo", "Georgia", "Georgia", "Geist"], "inline font-family vars: \(ifGot)")

// MARK: - Route-scoped sheets (NNStyleTable.loadSheets): the G16 repro's a.css / b.css
// (route groups' `:root { --scope-bg }`) and a sheet of one root layout (r.css), as the converter tags them
// (fixtures/route-sheets.json; the Kotlin twin: StyleTests.routeSheets)
let rsJSON = try Data(contentsOf: here.appendingPathComponent("route-sheets.json"))
var rs = try NNStyleTable(json: rsJSON)
func rsBox(_ cls: String) -> NNComputedStyle {
    let html = NNStyleResolver.compute(rs.rules(tag: "html", className: ""), table: rs, env: env, parent: nil)
    return NNStyleResolver.compute(rs.rules(tag: "div", className: cls), table: rs, env: env, parent: html)
}
func rsStep(_ hrefs: [String], whole: Bool, changes: Bool, bg: [Double], border: Double, other: [Double], _ what: String) {
    let changed = rs.loadSheets(hrefs, wholeTree: whole)
    let s = rsBox("scoped"), o = rsBox("other")
    check(changed == changes && rgba(s[.backgroundColor]) == bg && (s[.borderTopWidth].number ?? 0) == border && rgba(o[.color]) == other,
          "route sheets \(what): changed \(changed), bg \(rgba(s[.backgroundColor])), border \(s[.borderTopWidth]), other \(rgba(o[.color])), loaded \(rs.loadedSheets.sorted())")
}
let (rsGray, rsRed, rsGreen, rsBlue) = ([229.0, 231, 235, 255], [255.0, 0, 0, 255], [0.0, 255, 0, 255], [18.0, 52, 86, 255])
let (rsA, rsB, rsR) = ("/_next/static/chunks/a.css", "/_next/static/chunks/b.css", "/_next/static/chunks/r.css")
check(rgba(rsBox("scoped")[.backgroundColor]) == rsGray, "route sheets: none loaded: the fallback")
//'s six steps as Chrome shows them (a fresh table: a full load)
rsStep([rsA + "?dpl=1"], whole: true, changes: true, bg: rsRed, border: 0, other: rsBlue, "1 full load a")
rsStep([rsB], whole: false, changes: true, bg: rsGreen, border: 0, other: rsGreen, "2 nav -> b")
rsStep([rsA], whole: false, changes: false, bg: rsGreen, border: 0, other: rsGreen, "3 nav -> a (b inserted later)")
rs = try NNStyleTable(json: rsJSON)
rsStep([rsB], whole: true, changes: true, bg: rsGreen, border: 0, other: rsGreen, "4 full load b")
rsStep([rsA], whole: false, changes: true, bg: rsRed, border: 0, other: rsGreen, "5 nav -> a (a inserted later)")
rsStep([rsB], whole: false, changes: false, bg: rsRed, border: 0, other: rsGreen, "6 nav -> b")
// a root layout's own sheet (r.css): a whole tree with other root sheets starts the set again
rsStep(["https://cdn.example/x/_next/static/chunks/a.css", rsR], whole: true, changes: true, bg: rsRed, border: 2, other: rsBlue, "another root layout: the set starts again")
rsStep([rsR, rsB], whole: true, changes: true, bg: rsGreen, border: 2, other: rsGreen, "the same root layout's whole tree adds")
rsStep([rsA], whole: true, changes: true, bg: rsRed, border: 0, other: rsBlue, "back to a root layout without r.css")
// another root layout starts a new set: the tree it replaced keeps its own (NNDocument: going back shows it with it)
let rsKept = rs.sheets
rsStep([rsB, rsR], whole: true, changes: true, bg: rsGreen, border: 2, other: rsGreen, "another root layout once more")
check(rs.sheets !== rsKept && rs.loadedSheets == [1, 2], "route sheets: another root layout: a new set")
rs.sheets = rsKept
check(rgba(rsBox("scoped")[.backgroundColor]) == rsRed && (rsBox("scoped")[.borderTopWidth].number ?? 0) == 0 && rs.loadedSheets == [0],
      "route sheets: the kept set applies as before: \(rs.loadedSheets.sorted())")
check(!table.hasScopedSheets && !table.loadSheets(["/_next/static/chunks/a.css"], wholeTree: true), "a table without route-scoped sheets")
// a.css declares base, theme. b.css declares theme, base and sets the
// foreground normally and the background with !important in both layers.
let layerJSON = try Data(contentsOf: here.appendingPathComponent("route-layers.json"))
for first in ["a.css", "b.css"] {
    rs = try NNStyleTable(json: layerJSON)
    rs.loadSheets([first], wholeTree: true)
    rs.loadSheets(["b.css"], wholeTree: false)
    let sample = rsBox("sample")
    check(rgba(sample[.color]) == (first == "b.css" ? rsRed : rsGreen) &&
          rgba(sample[.backgroundColor]) == (first == "b.css" ? rsGreen : rsRed), "route layer order after \(first)")
}
// a next/dynamic import's sheet (styles.json sheetChunks, npm-sample-3 fix): b.css applies once a shown payload's scripts
// name both chunks of the page that loads the import (p.js, q.js), after the payload's links; never on a route without them
var dyn = try NNStyleTable(json: Data(String(decoding: rsJSON, as: UTF8.self)
    .replacingOccurrences(of: "{\"v\":1,", with: "{\"v\":1,\"sheetChunks\":[[\"static/chunks/b.css\",\"static/chunks/p.js\",\"static/chunks/q.js\"]],").utf8))
func dynBg() -> [Double] {
    let html = NNStyleResolver.compute(dyn.rules(tag: "html", className: ""), table: dyn, env: env, parent: nil)
    return rgba(NNStyleResolver.compute(dyn.rules(tag: "div", className: "scoped"), table: dyn, env: env, parent: html)[.backgroundColor])
}
let (dynP, dynQ) = ("/_next/static/chunks/p.js", "/_next/static/chunks/q.js?dpl=1")
check(!dyn.loadSheets([], scripts: [dynP, "/_next/static/chunks/other.js"], wholeTree: true) && dynBg() == rsGray, "dynamic sheet: one of the page's chunks only: not applied")
check(dyn.loadSheets([], scripts: [dynQ, dynP], wholeTree: false) && dyn.loadedSheets == [1] && dynBg() == rsGreen, "dynamic sheet: the page's chunks: applied")
check(!dyn.loadSheets([], scripts: [], wholeTree: false) && dynBg() == rsGreen, "dynamic sheet: kept on a route without it (until a full load)")
dyn = try NNStyleTable(json: Data(String(decoding: rsJSON, as: UTF8.self)
    .replacingOccurrences(of: "{\"v\":1,", with: "{\"v\":1,\"sheetChunks\":[[\"static/chunks/b.css\",\"static/chunks/p.js\",\"static/chunks/q.js\"]],").utf8))
check(dyn.loadSheets([rsA], scripts: [dynP, dynQ], wholeTree: true) && dynBg() == rsGreen, "dynamic sheet: inserted after the payload's links: \(dynBg())")

// MARK: - Rows of a virtual list: structural selectors count all rows, built or not (styleSiblingPosition)

/// A built row with no built siblings, at `index` of `count` rows.
final class ListRow: NNStyleNode {
    let styleSiblingPosition: (index: Int, count: Int)?
    init(_ index: Int, of count: Int) { styleSiblingPosition = (index, count) }
    let styleTag = "li"
    func hasClass(_ name: String) -> Bool { name == "odd:bg-zinc-50" || name == "last:text-blue-600" }
    func styleAttribute(_ name: String) -> String? { nil }
    var styleState: NNElementState { [] }
    var styleParent: NNStyleNode? { nil }
    var styleChildren: [NNStyleNode] { [] }
}
let lab = try NNStyleTable(json: Data(contentsOf: here.appendingPathComponent("styles-lab.json")))
for (index, odd, last) in [(0, true, false), (5_001, false, false), (9_998, true, false), (9_999, false, true)] {
    let row = ListRow(index, of: 10_000)
    let c = NNStyleResolver.compute(lab.rules(tag: "li", className: "odd:bg-zinc-50 last:text-blue-600"), table: lab, env: env, node: row,
                                    parent: NNComputedStyle.initial)
    check((c[.backgroundColor] == .color(NNColor(hex: "#fafafa")!)) == odd && (c[.color] == .color(NNColor(hex: "#155dfc")!)) == last,
          "virtual row \(index) of 10000: odd \(odd), last \(last); got \(c[.backgroundColor]) \(c[.color])")
}

// Tables: `border-spacing` shorthand inline, `vertical-align: inherit` (the UA's td) takes the row's value.
let spacing = NNStyleResolver.compute(table.rules(tag: "table", className: ""), inline: NNInlineStyle.decls(["borderSpacing": "8px 4px"]),
                                      table: table, env: env, parent: NNComputedStyle.initial)
check(spacing[.borderSpacingX] == .number(8) && spacing[.borderSpacingY] == .number(4), "inline borderSpacing: \(spacing[.borderSpacingX]) \(spacing[.borderSpacingY])")
// CSS-wide keywords in a style attribute (wpt-style-attr): `all: initial` resets every property but direction and
// unicode-bidi (Cascade 4 §3.2); `unset` inherits an inherited property and resets the others
var rtlParent = NNComputedStyle.initial
rtlParent[.direction] = .keyword("rtl"); rtlParent[.color] = .color(NNColor(hex: "#ff0000")!); rtlParent[.width] = .number(50)
let allInitial = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(["all": "initial"]), table: table, env: env, parent: rtlParent)
let allDecls = NNInlineStyle.decls(["all": "initial"])
check(!allDecls.contains { $0.prop == .direction || $0.prop == .unicodeBidi } && allDecls.count == NNProp.allCases.count - 3 && allInitial[.display] == .keyword("inline") && allInitial[.color] == NNProp.initial[NNProp.color.rawValue],
      "inline all: initial: direction \(allInitial[.direction]) display \(allInitial[.display]) color \(allInitial[.color])")
// `all` first in the object: the keys after it apply over it (source order): `{all: unset, display: block}`
let allFirst = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(["all": "unset", "display": "block", "width": "40px"]),
                                       table: table, env: env, parent: rtlParent)
check(allFirst[.display] == .keyword("block") && allFirst[.width] == .number(40), "inline all first: \(allFirst[.display]) \(allFirst[.width])")
// wpt-values-cascade-3: a style object's declarations in source order (CSSOM; React DOM sets its keys in order): a
// shorthand sets its longhands where it is, the last declaration of a longhand wins; `!important` above both
do {
    func ordered(_ raw: NNOrderedMap<Any>) -> NNComputedStyle {
        NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(raw), table: table, env: env, parent: .initial)
    }
    let red = NNStyleValue.color(NNColor(hex: "#ff0000")!), blue = NNStyleValue.color(NNColor(hex: "#0000ff")!)
    check(ordered(["marginTop": 8, "margin": 0])[.marginTop] == .number(0), "inline order: marginTop then margin: \(ordered(["marginTop": 8, "margin": 0])[.marginTop])")
    check(ordered(["margin": 0, "marginTop": 8])[.marginTop] == .number(8), "inline order: margin then marginTop")
    let bc = ordered(["borderTopColor": "red", "border": "1px solid blue"]), cb = ordered(["border": "1px solid blue", "borderTopColor": "red"])
    check(bc[.borderTopColor] == blue && cb[.borderTopColor] == red && cb[.borderLeftColor] == blue,
          "inline order: borderTopColor / border: \(bc[.borderTopColor]) \(cb[.borderTopColor])")
    check(ordered(["borderTop": "2px solid red", "border": "1px solid blue"])[.borderTopWidth] == .number(1)
          && ordered(["border": "1px solid blue", "borderTop": "2px solid red"])[.borderTopWidth] == .number(2), "inline order: borderTop / border")
    check(ordered(["color": "blue", "all": "initial"])[.color] == NNProp.initial[NNProp.color.rawValue], "inline order: color then all")
    check(ordered(["marginTop": "8px !important", "margin": 0])[.marginTop] == .number(8), "inline order: an important longhand before its shorthand")
    // `attr(name, "fallback")` in template text (Tailwind's `content: var(--tw-content)`) as the converter writes it
    check(NNCSSText.content(NNCSSText.tokenize("attr(icon, \"* \")")) == .list([.list([.keyword("attr"), .keyword("icon"), .keyword("\"* \"")])])
          && NNCSSText.content(NNCSSText.tokenize("attr(data-x)")) == .list([.list([.keyword("attr"), .keyword("data-x")])]),
          "content attr() fallback: \(String(describing: NNCSSText.content(NNCSSText.tokenize("attr(icon, \"* \")"))))")
    check(NNStyleValue.parse("overlay", for: .overflowY) == .keyword("auto"), "overflow-y: overlay is auto")
    check(ordered(["paddingLeft": 3, "paddingInline": "5px"])[.paddingLeft] == .number(5) && ordered(["paddingInline": "5px", "paddingLeft": 3])[.paddingLeft] == .number(3),
          "inline order: paddingLeft / paddingInline")
}
let unsetStyle = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(["color": "unset", "width": "unset"]), table: table,
                                         env: env, parent: rtlParent)
check(unsetStyle[.color] == .color(NNColor(hex: "#ff0000")!) && unsetStyle[.width] == NNProp.initial[NNProp.width.rawValue],
      "inline unset: color \(unsetStyle[.color]) width \(unsetStyle[.width])")
// a basic shape's em and viewport lengths in px (wpt-style-attr; clip-path-polygon-013): font-size 20px, viewport 402 wide
let shape = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(["fontSize": "20px", "clipPath": "polygon(0 0, 20em 0, 50vw 20px, 10% 1rem)"]),
                                    table: table, env: env, parent: .initial)
check(shape[.clipPath] == .keyword("polygon(0 0, 400.0px 0, 201.0px 20px, 10% 16.0px)"), "clip-path em/vw/rem: \(shape[.clipPath])")
var tableRow = NNComputedStyle.initial
tableRow[.verticalAlign] = .keyword("middle")
let cell = NNStyleResolver.compute(table.rules(tag: "td", className: ""), inline: NNInlineStyle.decls(["verticalAlign": "inherit"]),
                                   table: table, env: env, parent: tableRow)
check(cell[.verticalAlign] == .keyword("middle"), "vertical-align inherit: \(cell[.verticalAlign])")

// MARK: - zoom (CSS Viewport 1 §5; edge-logged-in): Chrome 157's numbers
// (absolute lengths × the product of the zooms; em follows the scaled font; percentages stay; inherited × the own zoom)
let zoomTable = try NNStyleTable(json: Data((#"{"v":1,"rem":16,"inherited":["fontSize","lineHeight","letterSpacing"],"classes":{"z":[[1,"",{"zoom":0.5}]],"z2":[[2,"",{"zoom":2}]],"# +
    #""b":[[3,"",{"width":100,"height":40,"paddingLeft":10,"marginLeft":8,"borderLeftWidth":4,"borderLeftStyle":"solid","fontSize":20,"lineHeight":"30px","letterSpacing":2,"rowGap":10,"borderTopLeftRadius":12}]],"# +
    #""em":[[4,"",{"width":"5em"}]],"rem":[[5,"",{"width":"5rem"}]],"vw":[[6,"",{"width":"50vw"}]],"pct":[[7,"",{"width":"50%"}]],"calc":[[8,"",{"width":"calc(100% - 20px)"}]]}}"#).utf8))
func zoomed(_ cls: String, _ parent: NNComputedStyle, inline: NNOrderedMap<Any> = [:]) -> NNComputedStyle {
    NNStyleResolver.compute(zoomTable.rules(tag: "div", className: cls), inline: NNInlineStyle.decls(inline), table: zoomTable,
                            env: NNStyleEnv(dark: false, width: 402, height: 874), parent: parent)
}
let zHalf = zoomed("z", .initial), zB = zoomed("b", zHalf)
check(zHalf.zoomFactor == 0.5 && zHalf[.fontSize] == .number(8), "zoom 0.5: factor \(zHalf.zoomFactor), inherited font size \(zHalf[.fontSize]) (Chrome 8)")
check(zB[.width] == .number(50) && zB[.height] == .number(20) && zB[.paddingLeft] == .number(5) && zB[.marginLeft] == .number(4)
      && zB[.borderLeftWidth] == .number(2) && zB[.fontSize] == .number(10) && zB[.lineHeight] == .number(15) && zB[.letterSpacing] == .number(1)
      && zB[.rowGap] == .number(5) && zB[.borderTopLeftRadius] == .number(6),
      "zoom 0.5: px lengths halved: \([zB[.width], zB[.height], zB[.paddingLeft], zB[.marginLeft], zB[.borderLeftWidth], zB[.fontSize], zB[.lineHeight], zB[.letterSpacing], zB[.rowGap], zB[.borderTopLeftRadius]])")
check(zoomed("em", zHalf)[.width] == .number(40) && zoomed("rem", zHalf)[.width] == .number(40) && zoomed("vw", zHalf)[.width] == .number(100.5)
      && zoomed("pct", zHalf)[.width] == .percent(50), "zoom 0.5: 5em, 5rem 40 (Chrome 40), 50vw 100.5 (Chrome: half of 50vw), 50% stays: \(zoomed("em", zHalf)[.width]) \(zoomed("rem", zHalf)[.width]) \(zoomed("vw", zHalf)[.width]) \(zoomed("pct", zHalf)[.width])")
check(zoomed("calc", zHalf)[.width] == .list([.percent(100), .number(-10)]), "zoom 0.5: calc(100% - 20px) → 100% - 10px: \(zoomed("calc", zHalf)[.width])")
let zBack = zoomed("z2", zHalf), zBackB = zoomed("b", zBack), zKid = zoomed("", zBack)
check(zBack.zoomFactor == 1 && zBackB[.width] == .number(100) && zBackB[.fontSize] == .number(20) && zKid[.fontSize] == .number(16),
      "zoom 2 inside 0.5: as unzoomed: \(zBackB[.width]) \(zBackB[.fontSize]) inherited \(zKid[.fontSize])")
let zInline = zoomed("b", .initial, inline: ["zoom": "50%"]), zNormal = zoomed("b", .initial, inline: ["zoom": "normal"])
check(zInline.zoomFactor == 0.5 && zInline[.width] == .number(50) && zNormal.zoomFactor == 1 && zNormal[.width] == .number(100),
      "inline zoom 50% / normal: \(zInline[.width]) \(zNormal[.width])")
check(zoomed("b", .initial)[.width] == .number(100) && zoomed("b", .initial).zoomFactor == 1, "no zoom: lengths as declared")
// edge-logged-in-skeptic must-fix 2 (Chrome 158, its probe /zx): composed values' lengths, a default (medium) border, SVG content
let zC = zoomed("", zHalf, inline: ["boxShadow": "0 0 0 1.5px red, 0 40px 90px red", "gridTemplateColumns": "100px 60px",
                                    "gridTemplateRows": "repeat(2, minmax(0, 80px))", "gridAutoRows": "30px", "textShadow": "2px 4px 6px red", "borderTopStyle": "solid"])
let zShadow = (zC[.boxShadow].list ?? []).map { v -> [Double] in guard case .object(let o) = v else { return [] }; return ["x", "y", "blur", "spread"].map { o[$0]?.number ?? -1 } }
check(zShadow == [[0, 0, 0, 0.75], [0, 20, 45, 0]], "zoom 0.5: box-shadow offsets, blur and spread halved (Chrome): \(zShadow)")
check(zC[.gridTemplateColumns] == .list([.number(50), .number(30)]) && zC[.gridAutoRows] == .list([.number(15)])
      && zC[.gridTemplateRows] == .list([.object(["min": .number(0), "max": .number(40)]), .object(["min": .number(0), "max": .number(40)])]),
      "zoom 0.5: grid tracks halved (Chrome 50 / 30, minmax(0, 40), 15): \(zC[.gridTemplateColumns]) \(zC[.gridTemplateRows]) \(zC[.gridAutoRows])")
check(zC[.borderTopWidth] == .number(1), "zoom 0.5: a default medium border 3 × .5 = 1.5, at scale 1 floored to 1 device px (Chrome's ClampLineWidth; 3 before): \(zC[.borderTopWidth])")
final class ZoomNode: NNStyleNode {
    let styleTag: String, styleParent: NNStyleNode?
    init(_ tag: String, _ parent: NNStyleNode?) { styleTag = tag; styleParent = parent }
    func hasClass(_ name: String) -> Bool { false }
    func styleAttribute(_ name: String) -> String? { nil }
    var styleState: NNElementState { [] }
    var styleChildren: [NNStyleNode] { [] }
}
let zSvg = ZoomNode("svg", ZoomNode("div", nil)), zRect = ZoomNode("rect", zSvg)
let zRectStyle = NNStyleResolver.compute(zoomTable.rules(tag: "rect", className: ""), inline: NNInlineStyle.decls(["width": "24px", "height": "24px"]),
                                         table: zoomTable, env: NNStyleEnv(dark: false, width: 402, height: 874), node: zRect, parent: zHalf)
let zSvgStyle = NNStyleResolver.compute(zoomTable.rules(tag: "svg", className: ""), inline: NNInlineStyle.decls(["width": "24px"]),
                                        table: zoomTable, env: NNStyleEnv(dark: false, width: 402, height: 874), node: zSvg, parent: zHalf)
check(zRectStyle[.width] == .number(24) && zSvgStyle[.width] == .number(12),
      "zoom 0.5: an SVG shape's width in user units (the svg's viewBox scales it once), the svg's box halved: \(zRectStyle[.width]) \(zSvgStyle[.width])")

// MARK: - Platform atoms and environment variables (SPEC §10.0 item 3, §10.5)

for kind in ["phone", "tablet", "foldable", "desktop"] {
    var deviceEnv = NNStyleEnv(dark: false, width: 402, height: 874)
    deviceEnv.deviceKind = kind
    check(NNCondAtom.parse("device-" + kind).matches(deviceEnv, []), "matches " + kind + " at any width")
    check(!NNCondAtom.parse("no-device-" + kind).matches(deviceEnv, []), "negated " + kind)
    check(NNCondAtom.parse("device-tablet").matches(deviceEnv, []) == (kind == "tablet"), "exclusive device kind")
}

let platformTable = try NNStyleTable(json: Data((#"{"v":1,"classes":{"ios:hidden":[[1,"ios",{"display":"none"}]],"android:hidden":[[2,"android",{"display":"none"}]],"# +
    #""native:flex":[[3,"native",{"display":"flex"}]],"ios:dark:p-1":[[4,"dark+ios",{"paddingTop":4}]],"kb":[[5,"",{"bottom":"calc(16px + env(keyboard-inset-height))"}]],"# +
    #""kbt":[[7,"",{"transform":{"$css":"translateY(calc(-1 * env(keyboard-inset-height)))"},"boxShadow":{"$css":"0 env(keyboard-inset-height) 0 red"}}]],"# +
    #""safe":[[6,"",{"paddingTop":"env(safe-area-inset-top)","paddingBottom":"max(env(safe-area-inset-bottom), 12px)"}]]}}"#).utf8))
func platformStyle(_ cls: String, _ platform: String, dark: Bool = false, keyboard: Double = 0, covered: Double = 0) -> NNComputedStyle {
    var e = NNStyleEnv(dark: dark, width: 402, height: 874)
    e.platform = platform
    e.covered = covered
    e.keyboard = keyboard
    e.safeArea = [62, 0, 34, 0]
    return NNStyleResolver.compute(platformTable.rules(tag: "div", className: cls), table: platformTable, env: e, parent: NNComputedStyle.initial)
}
check(platformStyle("ios:hidden", "ios").display == "none" && platformStyle("ios:hidden", "android").display != "none"
      && platformStyle("ios:hidden", "").display != "none", "ios: matches the iOS shell only")
check(platformStyle("android:hidden", "android").display == "none" && platformStyle("android:hidden", "ios").display != "none", "android:")
check(platformStyle("native:flex", "ios").display == "flex" && platformStyle("native:flex", "android").display == "flex"
      && platformStyle("native:flex", "").display != "flex", "native: matches either app, never the web")
check(platformStyle("ios:dark:p-1", "ios", dark: true)[.paddingTop] == .number(4) && platformStyle("ios:dark:p-1", "ios")[.paddingTop] != .number(4), "ios:dark:")
check(platformTable.rules(tag: "div", className: "ios:hidden").dependency.isEmpty, "platform atoms never change: no dependency")
let up = platformStyle("kb", "ios", keyboard: 336), down = platformStyle("kb", "ios")
check(up[.bottom] == .number(352) && down[.bottom] == .number(16) && up.readsKeyboard && !platformStyle("native:flex", "ios").readsKeyboard,
      "env(keyboard-inset-height): \(up[.bottom]) \(down[.bottom])")
// a composed value reading the keyboard restyles with it too (NNDocument's keyboard-only path re-resolves only these)
let kbt = platformStyle("kbt", "ios", keyboard: 300)
check(kbt[.transform] == .list([.list([.keyword("translate"), .number(0), .number(-300)])]) && kbt.readsKeyboard,
      "env(keyboard-inset-height) in a composed value: \(kbt[.transform]) readsKeyboard \(kbt.readsKeyboard)")
let safe = platformStyle("safe", "ios")
check(safe[.paddingTop] == .number(62) && safe[.paddingBottom] == .number(34), "env(safe-area-inset-*): \(safe[.paddingTop]) \(safe[.paddingBottom])")
// keyboard-gap-regression (StyleTests.kt: the same): the keyboard covers the home indicator's strip: less that
let coveredPads = [10.0, 34.0].map { platformStyle("safe", "ios", covered: $0)[.paddingBottom] }
check(coveredPads == [.number(24), .number(12)] && safe.readsKeyboard, "env(safe-area-inset-bottom) under the keyboard: \(coveredPads) (want 24, 12), readsKeyboard \(safe.readsKeyboard)")
let iosWide = NNCondition("ios+@w>=448"), wide = NNContainers([.init(names: [], size: false, width: 500, height: nil)])
// A plain property can acquire a container unit only after substitution, including inside nested math.
let card = NNStyleResolver.compute(table.rules(tag: "div", className: ""), inlineVars: ["--edge": "clamp(10px, 12cqw, 100px)"],
                                   table: table, env: env, parent: nil)
let item = NNStyleResolver.compute(table.rules(tag: "div", className: ""),
    inline: [NNDecl(prop: .width, value: .template("var(--edge)")), NNDecl(prop: .height, value: .template("calc(var(--edge) * 2)"))],
    table: table, env: env, parent: card, containers: wide)
check(item[.width] == .number(60) && item[.height] == .number(120), "container variable sizes: \(item[.width]) × \(item[.height])")
var iosEnv = NNStyleEnv(dark: false, width: 402, height: 874)
iosEnv.platform = "ios"
check(iosWide.matches(iosEnv, [], wide) && !iosWide.matches(iosEnv, [], nil) && iosWide.dependency == .container, "ios+@w>=448 (platform and container atoms)")
// glass-variant (StyleTests.kt: the same checks): `glass` holds where Liquid Glass is drawn (iOS 26+), `no-glass` elsewhere
var glassEnv = iosEnv; glassEnv.liquidGlass = true
let glassAtom = NNCondition("glass"), noGlass = NNCondition("no-glass"), darkGlass = NNCondition("dark+glass")
check(glassAtom.matches(glassEnv, []) && !glassAtom.matches(iosEnv, []) && noGlass.matches(iosEnv, []) && !noGlass.matches(glassEnv, [])
      && !darkGlass.matches(glassEnv, []) && glassAtom.dependency == .accessibility, "glass / no-glass atoms")
// glass-variant fix: under Reduce Transparency the material is a solid fill (NNMaterial.decide), not Liquid Glass:
// `glass` is off, `no-glass` on. MAIN: `glass` matched (env.liquidGlass alone).
var glassReduced = glassEnv; glassReduced.reduceTransparency = true
check(!glassAtom.matches(glassReduced, []) && noGlass.matches(glassReduced, []),
      "glass / no-glass under Reduce Transparency")
// form-state-selectors: the form-state atoms (Selectors 4 §14) and what a table that tests them tells the document
// (StyleTests.kt: the same checks). MAIN: unknown atoms, never matching; a :has() state read only `checked`/`disabled`.
let userInvalid = NNCondition("user-invalid"), readWrite = NNCondition("!read-only")
check(userInvalid.matches(iosEnv, .userInvalid) && !userInvalid.matches(iosEnv, .invalid) && userInvalid.dependency == .state
      && readWrite.matches(iosEnv, []) && !readWrite.matches(iosEnv, .readOnly) && NNCondition("enabled").matches(iosEnv, .enabled),
      "form-state atoms: user-invalid, !read-only (:read-write), enabled")
let formTable = try NNStyleTable(json: Data(#"{"v":1,"rem":16,"inherited":[],"tags":{},"children":{},"classes":{"ps":[[1,"placeholder-shown",{"opacity":0.5}]],"wrap":[[2,"",{"opacity":0.5},{"h":[" ",{"s":["!read-only","user-invalid"]}]}]],"note":[[3,"",{"opacity":0.5},{"r":[" ",{"t":"form","s":["invalid"]}]}]]}}"#.utf8))
check(formTable.usedStates == [.placeholderShown, .readOnly, .userInvalid, .invalid] && formTable.hasProps.contains("readOnly")
      && formTable.relationStates == .invalid,
      "form-state table: used states \\(formTable.usedStates.rawValue) (placeholder-shown, read-only, user-invalid, invalid), :has() props \\(formTable.hasProps.sorted())")

// tw-states-and-atoms (StyleTests.kt: the same checks): the `default` / `in-range` / `out-of-range` states, the negated
// contrast atom, the ::details-content pseudo atom (an entry with it makes the rule set's `generates` hold it).
// MAIN: unknown atoms, never matching.
let contrastNormal = NNCondition("contrast-normal"), contrastMore = NNCondition("contrast-more")
var moreEnv = iosEnv; moreEnv.contrastMore = true
check(contrastNormal.matches(iosEnv, []) && !contrastNormal.matches(moreEnv, []) && contrastMore.matches(moreEnv, []) && !contrastMore.matches(iosEnv, [])
      && contrastNormal.dependency == .accessibility && NNCondition("default").matches(iosEnv, .isDefault) && NNCondition("!default").matches(iosEnv, [])
      && NNCondition("in-range").matches(iosEnv, .inRange) && NNCondition("out-of-range").matches(iosEnv, .outOfRange)
      && NNCondition("details-content").pseudo == .detailsContent,
      "tw-states-and-atoms atoms: contrast-normal / contrast-more, default, !default, in-range, out-of-range, details-content")
let dcTable = try NNStyleTable(json: Data(#"{"v":1,"rem":16,"inherited":[],"tags":{},"children":{},"classes":{"dc":[[1,"details-content",{"height":0}]]}}"#.utf8))
check(dcTable.rules(tag: "details", className: "dc", parentClassName: "", ancestorClasses: []).generates == .detailsContent,
      "a ::details-content entry: the rule set generates its box")

// ios-launch-regression: the launch warms only the families the first page's font preload hints name (a next/font
// family with `preload: false` opens when drawn); a page without hints warms every family; Android's `.ttf` matches
do {
    let t = try NNStyleTable(json: Data(#"{"v":1,"rem":16,"inherited":[],"tags":{},"children":{},"classes":{},"fonts":{"A":{"faces":[{"weight":[200,800],"style":"normal","files":[{"url":"fonts/a-s.p.1.woff2","range":"U+0-FF"},{"url":"fonts/a-s.2.woff2","range":"U+460-52F"}]}]},"A Fallback":{"faces":[],"fallbackFor":["Arial"]},"B":{"faces":[{"weight":[100,900],"style":"normal","files":[{"url":"fonts/b-s.1.woff2","range":"U+0-FF"}]}]}}}"#.utf8))
    let r = NNFontRegistry(families: t.fonts, resolve: { _ in nil })
    check(r.preloadedFamilies(["/_next/static/media/a-s.p.1.woff2"]) == ["A"], "warm-up: the preloaded family only: \(r.preloadedFamilies(["/_next/static/media/a-s.p.1.woff2"]))")
    check(r.preloadedFamilies(["/_next/static/immutable/media/a-s.p.1.ttf"]) == ["A"], "warm-up: matched without the extension")
    check(Set(r.preloadedFamilies([])) == Set(r.familyNames), "warm-up: no hints, every family")
    check(r.preloadedFamilies(["/_next/static/media/other.woff2"]).isEmpty, "warm-up: a hint for no bundled file warms nothing")
}

// MARK: - Fonts (WOFF2 through CoreText), when a bundle with fonts is given

if CommandLine.arguments.count > 2 {
    let root = URL(fileURLWithPath: CommandLine.arguments[2])
    let bundleTable = try NNStyleTable(json: Data(contentsOf: root.appendingPathComponent("styles.json")))
    let fonts = NNFontRegistry(families: bundleTable.fonts, bundleRoot: root)
    let t0 = Date()
    let geist = fonts.font(family: "Geist", size: 30, weight: 600, italic: false)
    let mono = fonts.font(family: "Geist Mono", size: 27, weight: 600, italic: false)
    let ms = Date().timeIntervalSince(t0) * 1000
    check(geist.map { (CTFontCopyFamilyName($0) as String) == "Geist" } == true, "Geist from WOFF2")
    check(mono.map { (CTFontCopyFamilyName($0) as String) == "Geist Mono" } == true, "Geist Mono from WOFF2")
    let weight = geist.flatMap { (CTFontCopyVariation($0) as? [NSNumber: NSNumber])?[NSNumber(value: 0x7767_6874)]?.doubleValue }
    check(weight == 600, "wght variation 600, got \(String(describing: weight))")
    check(fonts.font(family: "Nope", size: 12, weight: 400, italic: false) == nil, "unknown family → nil")
    print(String(format: "fonts: 2 families (all subsets) loaded in %.1f ms", ms))
}

// SPEC §15 (the fourth review's E2): `rem` in runtime values belongs to the table that is evaluated. Building another
// deployment's table (a prepare's dry run on the store's queue, a switch) changes nothing the running one resolves, and
// NNCSSText's memo never hands one deployment's value to another (its key is text that says everything).
// runtime rem (css-decisions-build item 2; Kotlin twin in StyleTests.kt): a `remRuntime` table's `Nrem` values resolve
// against `table.rem` (the root's computed size, as NNDocument sets it), the root's own font-size rem against `medium`;
// templates (memoized per text) and grid tracks follow a change of the root size
do {
    let t = try NNStyleTable(json: Data(#"{"v":1,"rem":16,"remRuntime":true,"inherited":["fontSize"],"tags":{"html":[[0,"",{"fontSize":"1.25rem"}]]},"classes":{"a":[[1,"",{"width":"10rem","height":"calc(1rem + 10px)","lineHeight":"1.5rem","gridTemplateColumns":[{"min":"16rem","max":"1fr"}],"translate":{"$css":"1rem 0"}}]]}}"#.utf8))
    let env = NNStyleEnv(dark: false, width: 402, height: 874)
    let root = NNStyleResolver.compute(t.rules(tag: "html", className: ""), table: t, env: env, parent: nil)
    check(root[.fontSize] == .number(20), "runtime rem: the root's 1.25rem is of the initial 16 px: \(root[.fontSize])")
    t.rem = 20
    func a() -> NNComputedStyle { NNStyleResolver.compute(t.rules(tag: "div", className: "a"), table: t, env: env, parent: root) }
    let s20 = a()
    check(s20[.width] == .number(200) && s20[.height] == .number(30) && s20[.lineHeight] == .number(30) && s20[.translate] == .list([.number(20), .number(0)])
          && s20[.gridTemplateColumns] == .list([.object(["min": .number(320), "max": .keyword("1fr")])]),
          "runtime rem at 20: \(s20[.width]) \(s20[.height]) \(s20[.lineHeight]) \(s20[.translate]) \(s20[.gridTemplateColumns])")
    t.rem = 16
    let s16 = a()
    check(s16[.width] == .number(160) && s16[.height] == .number(26) && s16[.translate] == .list([.number(16), .number(0)]),
          "runtime rem back at 16 (the template memo follows): \(s16[.width]) \(s16[.height]) \(s16[.translate])")
    check(NNStyleValue.parse("2rem", for: .width) == .rem(2) && NNStyleResolver.remResolved(.list([.rem(1), .number(3)]), 18) == .list([.number(18), .number(3)]),
          "Nrem parses as .rem; keyframe values resolve it")
}
do {
    let a = try NNStyleTable(json: Data(#"{"v":1,"rem":16}"#.utf8))
    let vars: (String) -> String? = { ["--w": "6rem", "--y": "-2.5rem"][$0] }
    func width(_ t: NNStyleTable) -> NNStyleValue? { t.finish("var(--w)", lookup: vars).flatMap { NNCSSText.plain(.width, $0) } }
    func translate(_ t: NNStyleTable) -> NNStyleValue? { t.finish("0 calc(var(--y))", lookup: vars).map { NNCSSText.value(.translate, $0, currentColor: .black) } }
    let w16 = width(a), t16 = translate(a)
    check(w16 == .number(96), "rem 16: 6rem is 96 px, got \(String(describing: w16))")
    let f = try NNStyleTable(json: Data(#"{"v":1,"rem":20}"#.utf8)) // another deployment's table built: a dry run
    check(width(a) == .number(96) && translate(a) == t16, "the running table's rem after another table was built: \(String(describing: width(a)))")
    check(width(f) == .number(120), "rem 20 though the same text was memoized at rem 16: \(String(describing: width(f)))")
    check(translate(f) != t16 && translate(f) == .list([.number(0), .number(-50)]), "a composed value at rem 20: \(String(describing: translate(f)))")
    check(NNCSSText.remUnits("calc(100% - 1.5rem) 2rem lorem .5rem", rem: 20) == "calc(100% - 30.0px) 40.0px lorem 10.0px", "rem units in text")
    // shorthands left to the runtime (a var() in them) expand finished text too: rem at the table's root font size
    // (the OTA merge's review: background-size 32×32 and position 16/16 at rem 20 instead of 40×40 and 20/20); an
    // inline style's text without vars gets the table's rem too (NNInlineStyle.decls `rem`, as NNDocument passes it)
    func style(_ t: NNStyleTable, _ raw: NNOrderedMap<Any>) -> NNComputedStyle {
        NNStyleResolver.compute(t.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(raw, rem: t.rem),
                                inlineVars: ["--w": "1rem", "--g": "2rem"], table: t, env: NNStyleEnv(dark: false, width: 402, height: 874),
                                parent: .initial)
    }
    for (t, rem) in [(f, 20.0), (a, 16.0)] {
        let s = style(t, ["background": "linear-gradient(red, blue) var(--w) var(--w) / var(--g) var(--g) no-repeat",
                          "border": "var(--w) solid red", "outline": "var(--w) solid red", "flex": "1 1 var(--g)"])
        let l = style(t, ["background": "linear-gradient(red, blue) 1rem 1rem / 2rem 2rem no-repeat", "gridTemplateColumns": "10rem 1fr",
                          "padding": "1rem", "width": "calc(100% - 1rem)", "flex": "1 1 2rem"])
        let px = NNStyleValue.number(rem), size = NNStyleValue.list([.list([.number(2 * rem), .number(2 * rem)])])
        let position = NNStyleValue.list([.list([.number(0), px, .number(0), px])])
        check(s[.backgroundSize] == size && s[.backgroundPosition] == position,
              "background shorthand with vars at rem \(rem): size \(s[.backgroundSize]) position \(s[.backgroundPosition])")
        check(s[.borderTopWidth] == px && s[.borderLeftWidth] == px, "border shorthand with vars at rem \(rem): \(s[.borderTopWidth]) \(s[.borderLeftWidth])")
        check(s[.outlineWidth] == px, "outline shorthand with vars at rem \(rem): \(s[.outlineWidth])")
        check(s[.flexBasis] == .number(2 * rem) && s[.flexGrow] == .number(1), "flex shorthand with vars at rem \(rem): \(s[.flexBasis]) \(s[.flexGrow])")
        check(l[.backgroundSize] == size && l[.backgroundPosition] == position && l[.flexBasis] == .number(2 * rem),
              "inline background and flex at rem \(rem): \(l[.backgroundSize]) \(l[.backgroundPosition]) \(l[.flexBasis])")
        check(l[.gridTemplateColumns] == .list([.number(10 * rem), .keyword("1fr")]) && l[.paddingTop] == px
              && l[.width] == .list([.percent(100), .number(-rem)]),
              "inline grid tracks, padding, calc() at rem \(rem): \(l[.gridTemplateColumns]) \(l[.paddingTop]) \(l[.width])")
    }
}

// wpt-ext-paint-layout (Kotlin twin: android/tests/kotlin/StyleTests.kt): font-relative and viewport offsets in background /
// mask / object positions and sizes as the converter writes them (`[0, "7ch", 0, "10vh"]`, WPT hyphens-none-015's
// `7ch 0 / 3ch 3ch`), computed per element (`ch` at CSS's fallback 0.5em here; a viewport unit in a list too)
do {
    let t = try NNStyleTable(json: Data(#"{"v":1,"rem":16,"classes":{"p":[[1,"",{"fontSize":20,"lineHeight":30,"backgroundPosition":[[0,"7ch",0,"10vh"]],"maskPosition":[[100,"calc(-3px + -2ch)",100,"-1lh"]],"objectPosition":[0,"2ch",0,"5vw"],"backgroundSize":[["3ch","10vh"]]}]]}}"#.utf8))
    let s = NNStyleResolver.compute(t.rules(tag: "div", className: "p"), table: t, env: NNStyleEnv(dark: false, width: 400, height: 800), parent: NNComputedStyle.initial)
    let n = { (v: [Double]) in NNStyleValue.list(v.map { .number($0) }) }
    check(s[.backgroundPosition] == .list([n([0, 70, 0, 80])]) && s[.maskPosition] == .list([n([100, -23, 100, -30])])
          && s[.objectPosition] == n([0, 20, 0, 20]) && s[.backgroundSize] == .list([n([30, 80])]),
          "positions with font-relative / viewport offsets: \(s[.backgroundPosition]) \(s[.maskPosition]) \(s[.objectPosition]) \(s[.backgroundSize])")
    // overflow-clip-margin's font-relative / viewport length (WPT overflow-clip-margin-border-radius-002's inline `content-box 1em`)
    let margin = { (raw: NNOrderedMap<Any>) in NNStyleResolver.compute(t.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(raw, rem: t.rem), table: t,
                                                                        env: NNStyleEnv(dark: false, width: 400, height: 800), parent: NNComputedStyle.initial)[.overflowClipMargin] }
    let m1 = margin(["fontSize": "20px", "overflowClipMargin": "content-box 1em"]), m2 = margin(["overflowClipMargin": "2vw"]), m3 = margin(["overflowClipMargin": "border-box 0em"])
    check(m1 == .keyword("content-box 20px") && m2 == .keyword("padding-box 8px") && m3 == .keyword("border-box 0px"),
          "overflow-clip-margin in em / vw: \(m1) \(m2) \(m3)")
    // vertical-align's %/px sum (WPT calc-vertical-align-1): the percentage and the length kept apart (NNLineBox.align)
    let va = try NNStyleTable(json: Data(#"{"v":1,"classes":{"v":[[1,"",{"verticalAlign":"calc(75% + -30px)"}]]}}"#.utf8))
    let vs = NNStyleResolver.compute(va.rules(tag: "span", className: "v"), table: va, env: NNStyleEnv(dark: false, width: 400, height: 800), parent: NNComputedStyle.initial)
    check(vs[.verticalAlign] == .list([.percent(75), .number(-30)]), "vertical-align calc(75% - 30px): \(vs[.verticalAlign])")
    // inline, as written (no converter): `/`, `*` and a percentage that cancels (calc-vertical-align-1's last spans)
    let valign = { (v: String) in NNStyleResolver.compute(t.rules(tag: "span", className: ""), inline: NNInlineStyle.decls(["verticalAlign": v], rem: t.rem), table: t,
                                                         env: NNStyleEnv(dark: false, width: 400, height: 800), parent: NNComputedStyle.initial)[.verticalAlign] }
    let vi = ["calc(150% / 2 - 30px)", "calc(40px + 10% - 20% / 2)", "calc(2 * 10% + 5px)", "calc(25px + 50%)"].map(valign)
    let raised = vi.map { NNEnvLength.resolve($0, basis: 100) } // at a 100 px line height
    check(raised == [45, 40, 25, 75], "inline vertical-align calc(): \(vi) \(raised)")
    // a var() next to `-` stays apart from it (WPT variable-reference-without-whitespace): `var(--dash)-` is `- -`, which
    // is no counter name (the declaration is invalid); `--` and `--a` are names
    let glued = ["var(--d)-", "var(--d)-a", "var(--d)a"].map { NNCSSText.substitute($0, vars: ["--d": "-"], initial: [:]) }
    let names = ["- -", "- -a", "--", "--a 2", "-a"].map { NNCounters.pairs(.keyword($0), byDefault: 1).map { "\($0.name)=\($0.value)" }.joined(separator: ",") }
    check(glued == ["- -", "- -a", "- a"] && names == ["", "", "--=1", "--a=2", "-a=1"], "var() next to `-`, counter names: \(glued) \(names)")
}

// wpt-values: font-relative units (`ch`, `ex`, `cap`, `ic`, `lh`) and em in calc() from the element's font (the table's
// fontUnits, which the document sets from NNFonts; CSS's fallbacks without it), a box length's percentage kept apart
// with them (`calc(100% - 4ch)`, NNYoga resolves it), and the predefined RGB spaces of color()
do {
    let t = try NNStyleTable(json: Data(#"{"v":1}"#.utf8))
    func style(_ raw: NNOrderedMap<Any>, parent: NNComputedStyle = .initial) -> NNComputedStyle {
        NNStyleResolver.compute(t.rules(tag: "div", className: ""), inline: NNInlineStyle.decls(raw, rem: t.rem), table: t,
                                env: NNStyleEnv(dark: false, width: 400, height: 800), parent: parent)
    }
    let raw: NNOrderedMap<Any> = ["fontSize": "20px", "width": "4ch", "height": "2ex", "maxWidth": "calc(100% - 4ch)", "minHeight": "calc(16px + 1em)",
                              "paddingTop": "1lh", "paddingLeft": "2cap", "marginTop": "1ic", "lineHeight": "30px", "textIndent": "calc(2ch + 1px)"]
    let fallback = style(raw)
    check(fallback[.width] == .number(40) && fallback[.height] == .number(20) && fallback[.maxWidth] == .list([.percent(100), .number(-40)])
          && fallback[.minHeight] == .number(36) && fallback[.paddingTop] == .number(30) && fallback[.paddingLeft] == .number(32)
          && fallback[.marginTop] == .number(20) && fallback[.textIndent] == .number(21),
          "font units, CSS's fallbacks: \(fallback[.width]) \(fallback[.height]) \(fallback[.maxWidth]) \(fallback[.minHeight]) \(fallback[.paddingTop]) \(fallback[.paddingLeft]) \(fallback[.marginTop]) \(fallback[.textIndent])")
    var asked: [String] = []
    t.fontUnits = { family, size, weight, italic, _, _ in
        asked.append("\(family) \(size) \(weight) \(italic)")
        return NNFontUnits(ch: size * 0.6, ex: size * 0.4, cap: size * 0.7, ic: size * 0.9, lineHeight: size * 1.25)
    }
    let measured = style(raw.merging(["fontFamily": "Inter", "fontWeight": 700, "fontStyle": "italic"]) { $1 })
    check(measured[.width] == .number(48) && measured[.height] == .number(16) && measured[.maxWidth] == .list([.percent(100), .number(-48)])
          && measured[.paddingTop] == .number(30) && measured[.paddingLeft] == .number(28) && measured[.marginTop] == .number(18)
          && asked == ["Inter 20.0 700.0 true"], // an unknown family keeps its name: each runtime's fallback font (default-font)
          "font units from the font: \(measured[.width]) \(measured[.height]) \(measured[.maxWidth]) \(measured[.paddingTop]) \(measured[.paddingLeft]) \(measured[.marginTop]) \(asked)")
    let normal = style(["fontSize": "10px", "height": "2lh", "width": "50%"])
    check(normal[.height] == .number(25) && asked.count == 2, "lh at line-height normal is the font's: \(normal[.height]) (\(asked.count) measured)")
    let none = style(["fontSize": "10px", "width": "50%", "height": "10px"])
    check(asked.count == 2, "no font measured for an element without font units (\(asked.count))")
    let child = style(["fontSize": "2ch", "width": "calc(10% + 1em)"], parent: measured)
    check(child[.fontSize] == .number(24) && child[.width] == .list([.percent(10), .number(24)]),
          "font-size in ch is the parent's font: \(child[.fontSize]) \(child[.width])")
    _ = none
    // composed values (shadows, transforms) take them too, from their text (NNCSSText.fontUnits)
    t.fontUnits = nil
    let composed = style(["fontSize": "20px", "boxShadow": "0 0 0 .25em red", "translate": "1ch 1em"])
    let px = style(["fontSize": "20px", "boxShadow": "0 0 0 5px red", "translate": "10px 20px"])
    check(composed[.boxShadow] == px[.boxShadow] && composed[.translate] == px[.translate] && px[.boxShadow] != NNProp.initial[NNProp.boxShadow.rawValue],
          "em and ch in composed values: \(composed[.boxShadow]) \(composed[.translate])")
    // CSS Color 4 §10.5–10.7 (values from the WPT tests' references: green in each space)
    for text in ["color(a98-rgb 0.281363 0.498012 0.116746)", "color(prophoto-rgb 0.230479 0.395789 0.129968)", "color(rec2020 0.235202 0.431704 0.085432)"] {
        let c = NNColor(css: text)
        check(c.map { abs($0.r) < 0.004 && abs($0.g - 128.0 / 255) < 0.004 && abs($0.b) < 0.004 && !$0.displayP3 } == true, "\(text) is green: \(String(describing: c))")
    }
}

// shadcn's Alert (Rallly's home): several :has() on the subject, :has() on the related element (group-has-*, and the
// `*:` children of a has-* parent), as selectors.ts emits them
extension NNSelector {
    /// A selector written as a Swift literal, read as the table reads it (its JSON through FlightJSONReader).
    init(json: [String: Any]) {
        let data = try! JSONSerialization.data(withJSONObject: json)
        guard case .object(let o) = try! FlightJSONReader.parse(ArraySlice(data), revive: false) else { fatalError("not an object") }
        self.init(json: o)
    }
}
do {
    func node(_ tag: String, _ cls: [String], _ attrs: [String: String] = [:], _ kids: [[String: Any]] = []) -> [String: Any] {
        ["tag": tag, "cls": cls, "attrs": attrs, "children": kids]
    }
    let alertJSON = node("div", ["group/alert", "alert", "cols3", "row2"], [:], [
        node("svg", []), node("div", ["title"], ["data-slot": "alert-title"]), node("div", ["desc"]), node("div", ["action"], ["data-slot": "alert-action"])])
    let alert = BatchNode(alertJSON)
    let bare = BatchNode(node("div", ["group/alert", "alert", "cols3", "row2"], [:], [node("div", ["title"], ["data-slot": "alert-title"])]))
    let several = NNSelector(json: ["h": [[">", ["t": "svg"]], [" ", ["a": [["data-slot", "=", "alert-action"]]]]]])
    check(several.matches(alert) && !several.matches(bare), "several :has(): both must hold")
    check(several.dependency.contains(.descendants), "several :has(): depends on descendants")
    let groupHas = NNSelector(json: ["r": [" ", ["c": ["group/alert"], "h": [">", ["t": "svg"]]]]])
    check(groupHas.matches(alert.children[1]) && !groupHas.matches(bare.children[0]), "group-has-[>svg]/alert: the group must have the svg")
    check(groupHas.relationHasClasses == ["group/alert"], "group-has: its group class restyles on structure changes")
    let childOfHas = NNSelector(json: ["r": [">", ["c": ["row2"], "h": [" ", ["a": [["data-slot", "=", "alert-title"]]]]]]])
    check(childOfHas.matches(alert.children[0]) && !childOfHas.matches(BatchNode(node("div", ["row2"], [:], [node("svg", [])])).children[0]),
          "*:[svg] under has-data-[slot=alert-title]: the parent must have the title")
}

// Selectors (wpt-selectors): ids as [id=x], chains of combinators (a descendant combinator tries every ancestor),
// :nth-last-child, the -of-type forms, :nth-child(An+B of S), :not(S), :empty, :root, :lang(). Kotlin twin: StyleTests.kt.
do {
    func node(_ tag: String, _ cls: [String], _ attrs: [String: String] = [:], _ kids: [[String: Any]] = []) -> [String: Any] {
        ["tag": tag, "cls": cls, "attrs": attrs, "children": kids]
    }
    let root = BatchNode(node("div", ["root"], [:], [
        node("p", ["a"], ["id": "x", "lang": "de-CH"], [node("span", ["b"]), node("span", ["c"], [:], [node("i", [])]), node("em", []), node("span", ["d"])]),
        node("div", ["p"], [:], [node("div", ["p"], [:], [node("span", ["s"])])])]))
    let a = root.children[0], b = a.children[0], c = a.children[1], em = a.children[2], d = a.children[3]
    let s = root.children[1].children[0].children[0]
    func sel(_ json: [String: Any]) -> NNSelector { NNSelector(json: json) }
    func only(_ x: NNSelector, _ yes: [BatchNode], _ all: [BatchNode], _ what: String) {
        for n in all { check(x.matches(n) == yes.contains { $0 === n }, "\(what): \(n.styleTag).\(n.classes.joined(separator: "."))") }
    }
    let all = [root, a, b, c, em, d, s]
    only(sel(["a": [["id", "=", "x"]]]), [a], all, "#x")
    only(sel(["r": ["~", ["c": ["b"], "r": [">", ["c": ["a"]]]]]]), [c, em, d], all, ".a > .b ~ *")
    only(sel(["r": [" ", ["c": ["p"], "r": [">", ["c": ["root"]]]]]]), [s], all, ".root > .p * (the outer .p)")
    only(sel(["r": [" ", ["c": ["p"], "r": [">", ["c": ["a"]]]]]]), [], all, ".a > .p * (no such .p)")
    only(sel(["p": ["nth-last:0:3"]]), [c], [b, c, em, d], ":nth-last-child(3)")
    only(sel(["p": ["only-type"]]), [em], [b, c, em, d], ":only-of-type")
    only(sel(["p": ["nth-type:0:3", "nth-last-type:0:1"]]), [d], [b, c, em, d], ":nth-of-type(3):last-of-type")
    only(sel(["o": [["nth:0:2", [["t": "span"]]]]]), [c], [b, c, em, d], ":nth-child(2 of span)")
    only(sel(["o": [["!nth-last:2:1", [["t": "span"], ["t": "em"]]]]]), [b, em], [b, c, em, d], ":not(:nth-last-child(odd of span, em))")
    only(sel(["n": [["c": ["b"]], ["t": "em"]]]), [c, d], [b, c, em, d], ":not(.b):not(em)")
    only(sel(["n": [["r": [">", ["c": ["a"]]]]]]), [root, a, s], all, ":not(.a > *)")
    // what a negation depends on is what its compound reads (the UA's `[popover]:not(dialog[open])` is in every element's
    // rules: each insert restyled all the siblings)
    check(sel(["a": [["popover"]], "n": [["a": [[":popover-open"]]], ["t": "dialog", "a": [["open"]]]]]).dependency.isEmpty, "[popover]:not(dialog[open]) depends on its own element only")
    check(sel(["n": [["p": ["last"]]]]).dependency == .siblings && sel(["n": [["r": [">", ["c": ["a"]]]]]]).dependency == .relatives, ":not(:last-child), :not(.a > *)")
    only(sel(["p": ["empty"]]), [b, em, d, s], all, ":empty")
    only(sel(["r": [">", ["p": ["root"]]]]), [a, root.children[1]], all + [root.children[1]], ":root > *")
    only(sel(["p": ["lang:*-CH"]]), [a, b, c, em, d], all, ":lang(\"*-CH\")")
    only(sel(["p": ["lang:fr,de"]]), [a, b, c, em, d], all, ":lang(fr, de)")
    only(sel(["p": ["lang:de-DE"]]), [], all, ":lang(de-DE)")
    let link = BatchNode(node("a", [], ["href": "/x"])), anchor = BatchNode(node("a", [])), area = BatchNode(node("area", [], ["href": ""]))
    only(sel(["p": ["link"]]), [link, area], [link, anchor, area, a], ":link / :any-link")
    check(NNSelector.Compound.languageMatches("de-Latn-DE", "de-DE") && NNSelector.Compound.languageMatches("de-DE-1996", "de-*-DE")
          && !NNSelector.Compound.languageMatches("de-x-DE", "de-DE") && NNSelector.Compound.languageMatches("DE-ch", "de-CH"),
          "RFC 4647 extended filtering")
    check(sel(["r": [" ", ["c": ["p"], "r": [">", ["c": ["root"]]]]]]).relationClasses.sorted() == ["p", "root"], "a chain's classes restyle their relatives")
}

// CSS counters, the pure steps (Style/NNCounters; the document's pass is checked in Tests/DOM). Kotlin twin: StyleTests.kt.
do {
    let p = NNCounters.pairs(.keyword("c 98 d list-item -2 e 99999999999"), byDefault: 1)
    check(p.map(\.name) == ["c", "d", "list-item", "e"] && p.map(\.value) == [98, 1, -2, Int(Int32.max)], "counter pairs: \(p)")
    check(NNCounters.pairs(.keyword("none"), byDefault: 0).isEmpty, "counter none")
    let objects = [NSObject(), NSObject(), NSObject()] // alive: identifiers of freed objects can repeat
    let a = ObjectIdentifier(objects[0]), b = ObjectIdentifier(objects[1]), parent = ObjectIdentifier(objects[2])
    var set: [NNCounter] = []
    NNCounters.instantiate("c", 5, creator: a, parent: parent, in: &set)
    NNCounters.instantiate("c", 7, creator: b, parent: parent, in: &set) // a sibling's reset replaces it
    check(set.count == 1 && set[0].value == 7, "a sibling's reset replaces the counter: \(set.map(\.value))")
    NNCounters.instantiate("c", 1, creator: a, parent: b, in: &set) // a child's nests
    check(set.map(\.value) == [7, 1], "a child's reset nests: \(set.map(\.value))")
    let inherited = NNCounters.inherit(parent: [set[0]], sibling: set, preceding: [NNCounter(name: "c", creator: b, creatorParent: parent, value: 9)])
    check(inherited.map(\.value) == [9], "inherit: the parent's counters, values from the preceding element: \(inherited.map(\.value))")
    check(NNCounters.reads(.list([.list([.keyword("counter"), .keyword("c"), .keyword("decimal")])])) && !NNCounters.reads(.keyword("\"x\"")), "content reads counters")
    withExtendedLifetime(objects) {}
}

// Counter styles (Style/NNCounterStyle): predefined styles, ranges and fallbacks, negatives and pads, the page's
// @counter-style rules (the table's counterStyles, extends; an alphabetic style with one symbol is invalid). Kotlin twin:
// StyleTests.kt (the same vectors).
do {
    _ = try! NNStyleTable(json: Data(##"{"v":1,"counterStyles":{"my-sym":{"system":"symbolic","symbols":["*","+"]},"my-fixed":{"system":"fixed 1","symbols":["A","B","C"],"fallback":"lower-roman"},"my-neg":{"system":"numeric","symbols":["0","1","2","3","4","5","6","7","8","9"],"negative":["(",")"],"range":[[null,null]]},"my-ext":{"system":"extends decimal","prefix":"#","suffix":"! "},"my-pad":{"system":"extends decimal","pad":[3,"0"]},"my-gpad":{"system":"numeric","symbols":["0\u0301","1\u0301"],"pad":[3,"-"]},"bad":{"system":"alphabetic","symbols":["x"]}}}"##.utf8))
    for (name, value, text) in [("georgian", 19999, "ჵჰშჟთ"), ("georgian", 20000, "20000"), ("lower-roman", 4000, "4000"), ("upper-roman", 1994, "MCMXCIV"), ("hebrew", 15, "טו"), ("lower-armenian", 3, "գ"), ("decimal-leading-zero", -5, "-5"), ("decimal-leading-zero", 7, "07"), ("lower-alpha", 28, "ab"), ("lower-alpha", 0, "0"), ("cjk-decimal", 205, "二〇五"), ("arabic-indic", 42, "٤٢"), ("cjk-earthly-branch", 13, "一三"), ("katakana", 2, "イ"), ("my-sym", 5, "***"), ("my-fixed", 4, "iv"), ("my-neg", -3, "(3)"), ("my-ext", 7, "7"), ("nope", 3, "3"), ("my-pad", 3, "003"), ("my-gpad", 1, "--1\u{301}")] {
        check(NNCounterStyle.text(name, value) == text, "counter style \(name) \(value): \(NNCounterStyle.text(name, value)) != \(text)")
    }
    check(NNCounterStyle.marker("my-ext", 7) == "#7! " && NNCounterStyle.marker("lower-roman", 4) == "iv. " && NNCounterStyle.marker("disc", 1) == "• "
          && NNCounterStyle.named("bad") == nil, "markers: prefix and suffix; an invalid rule defines nothing")
}

// @counter-style extends chains in any order (a rule waits for the page's rule it extends, however deep), the members
// of an extends cycle and a rule extending an unknown name extend decimal (Counter Styles 3 §3.1.7). Kotlin twin: StyleTests.kt.
do {
    _ = try! NNStyleTable(json: Data(##"{"v":1,"counterStyles":{"aa1":{"system":"extends bb1","suffix":"] "},"bb1":{"system":"extends cc1","prefix":"["},"cc1":{"system":"extends dd1"},"dd1":{"system":"extends ee1"},"ee1":{"system":"extends upper-alpha"},"cy-a":{"system":"extends cy-b","suffix":") "},"cy-b":{"system":"extends cy-a","prefix":"("},"cy-c":{"system":"extends cy-a"},"self":{"system":"extends self","prefix":"="},"un":{"system":"extends nope","prefix":"<"}}}"##.utf8))
    for (name, value, marker) in [("aa1", 1, "[A] "), ("aa1", 2, "[B] "), ("bb1", 3, "[C. "), ("ee1", 4, "D. "), ("cy-a", 3, "3) "), ("cy-b", 3, "(3. "), ("cy-c", 3, "3) "), ("self", 5, "=5. "), ("un", 3, "<3. ")] {
        check(NNCounterStyle.marker(name, value) == marker, "extends \(name) \(value): '\(NNCounterStyle.marker(name, value))' != '\(marker)'")
    }
}

// The page's rules are a process-wide table that the preload thread, main and the OTA dry run (store.queue) all
// define into: concurrent defines keep every rule (a read-modify-write outside the lock dropped the other's inserts).
do {
    let rule: FlightObject = ["system": .string("cyclic"), "symbols": .array([.string("*")])]
    let perThread = 3000
    DispatchQueue.concurrentPerform(iterations: 2) { t in
        for i in 0..<perThread { NNCounterStyle.define(["race-\(t)-\(i)": rule]) }
    }
    let kept = (0..<2).reduce(0) { n, t in n + (0..<perThread).filter { NNCounterStyle.named("race-\(t)-\($0)") != nil }.count }
    check(kept == 2 * perThread, "concurrent @counter-style defines keep every rule: \(kept) of \(2 * perThread)")
}

// revert-layer / revert (the converter's `revert-layer:<order>`): the matching declarations below that cascade order
do {
    let t = try! NNStyleTable(json: Data(#"""
    {"v":1,"tags":{"div":[[0,"",{"display":"block","color":"#0000ff"}]]},"classes":{"a":[[1,"",{"color":"#008000","width":10}]],"b":[[2,"",{"color":"#ff0000","width":20}],[3,"",{"color":"revert-layer:2","width":"revert-layer:1","display":"revert-layer:1"}]],"n":[[4,"",{"color":"revert-layer:0"}]]}}
    """#.utf8))
    let c = NNStyleResolver.compute(t.rules(tag: "div", className: "a b"), table: t, env: env, parent: NNComputedStyle.initial)
    check(c[.color] == .color(NNColor(hex: "#008000")!) && c[.width] == .keyword("auto") && c.display == "block",
          "revert-layer: color from the earlier layer, width and display below every author rule: \(c[.color]) \(c[.width]) \(c.display)")
    let n = NNStyleResolver.compute(t.rules(tag: "div", className: "n"), table: t, env: env, parent: NNComputedStyle.initial)
    check(n[.color] == NNComputedStyle.initial[.color], "revert-layer with nothing below: unset \(n[.color])")
}

// The next apps' shapes (docs/compat, next-apps-fix): a negated :has() (not-has-*), Tailwind 3's sibling form of
// space-*/divide-* (children of the class, `~` on the child), radial gradients with an extent, size and position, and
// dark mode keyed to an attribute on <html> (darkRoot). Kotlin twin: android/tests/kotlin/StyleTests.kt.
do {
    func node(_ tag: String, _ attrs: [String: String] = [:], _ kids: [[String: Any]] = []) -> [String: Any] {
        ["tag": tag, "cls": [String](), "attrs": attrs, "children": kids]
    }
    let bare = BatchNode(node("div", [:], [node("svg"), node("div")]))
    let withAction = BatchNode(node("div", [:], [node("svg"), node("div"), node("div", ["data-slot": "alert-action"])]))
    let notHas = NNSelector(json: ["h": ["! ", ["a": [["data-slot", "=", "alert-action"]]]]])
    check(notHas.matches(bare) && !notHas.matches(withAction) && notHas.dependency.contains(.descendants), "not-has-[data-slot=alert-action]")
    let notHasChild = NNSelector(json: ["h": ["!>", ["t": "svg"]]])
    check(!notHasChild.matches(bare) && notHasChild.matches(BatchNode(node("div", [:], [node("p")]))), "not-has-[>svg]")
    let stack = BatchNode(node("div", [:], [node("div", ["hidden": ""]), node("div"), node("div")]))
    let sibling = NNSelector(json: ["a": [["!hidden"]], "r": ["~", ["a": [["!hidden"]]]]])
    check(stack.children.map { sibling.matches($0) } == [false, false, true], "Tailwind 3 `> :not([hidden]) ~ :not([hidden])`: \(stack.children.map { sibling.matches($0) })")
    // shadcn-compare: a :has() over later siblings (shadcn's ButtonGroup rounds its last item with
    // `[&>[data-slot]:not(:has(~[data-slot]))]:rounded-r-lg!`; MAIN never matched it: the group's last button was square)
    let group = BatchNode(node("div", [:], [node("button", ["data-slot": "button"]), node("button", ["data-slot": "button"]), node("span"), node("button", ["data-slot": "button"]), node("i")]))
    let lastSlot = NNSelector(json: ["a": [["data-slot"]], "h": ["!~", ["a": [["data-slot"]]]]])
    check(group.children.map { lastSlot.matches($0) } == [false, false, false, true, false] && lastSlot.dependency.contains(.siblings),
          "[data-slot]:not(:has(~[data-slot])): \(group.children.map { lastSlot.matches($0) })")
    let beforeSpan = NNSelector(json: ["h": ["+", ["t": "span"]]])
    check(group.children.map { beforeSpan.matches($0) } == [false, true, false, false, false], ":has(+ span): \(group.children.map { beforeSpan.matches($0) })")
    // island-has-selectors (Kotlin twin: StyleTests.kt): an `nn-web` stand-in answers the compounds with a query (`q`) by
    // its page's answers (bits any 1, root 2, first 4, last 8); before it answered (nil) and for compounds without one
    // it matches as itself
    do {
        let tabsQ = "[data-slot=\"tabs\"]"
        let row = BatchNode(node("div", [:], [node("div"), node("nn-web"), node("div")]))
        let island = row.children[1]
        let hasDeep = NNSelector(json: ["h": [" ", ["a": [["data-slot", "=", "tabs"]], "q": "[data-slot=\"tabs\"]"]]])
        let hasChild = NNSelector(json: ["h": [">", ["a": [["data-slot", "=", "tabs"]], "q": "[data-slot=\"tabs\"]"]]])
        let hasNext = NNSelector(json: ["h": ["+", ["a": [["data-slot", "=", "tabs"]], "q": "[data-slot=\"tabs\"]"]]])
        let afterIt = NNSelector(json: ["r": ["+", ["a": [["data-slot", "=", "tabs"]], "q": "[data-slot=\"tabs\"]"]]])
        let laterThan = NNSelector(json: ["r": ["~", ["a": [["data-slot", "=", "tabs"]], "q": "[data-slot=\"tabs\"]"]]])
        let noQuery = NNSelector(json: ["h": [" ", ["a": [["data-slot", "=", "tabs"]]]]])
        check(!hasDeep.matches(row) && !hasNext.matches(row.children[0]), "island queries: not answered yet: the island is an empty element")
        island.island = [tabsQ: 1] // deep inside the island
        check(hasDeep.matches(row) && !hasChild.matches(row) && !hasNext.matches(row.children[0]) && !afterIt.matches(row.children[2]),
              "island queries: an element deep in the island: :has() only")
        island.island = [tabsQ: 1 | 2 | 4] // the first root (of several)
        check(hasChild.matches(row) && hasNext.matches(row.children[0]) && !afterIt.matches(row.children[2]) && laterThan.matches(row.children[2]),
              "island queries: the first of several roots: :has(> x), :has(+ x) before it, x ~ * after it, not x + *")
        island.island = [tabsQ: 1 | 2 | 8] // the last root
        check(!hasNext.matches(row.children[0]) && afterIt.matches(row.children[2]), "island queries: the last root: x + * after it")
        check(!noQuery.matches(row), "island queries: a compound without a query matches the island as itself")
        island.island = [:]
        check(!hasDeep.matches(row) && !laterThan.matches(row.children[2]), "island queries: answered, nothing matches")
    }
    let black = NNColor(r: 0, g: 0, b: 0)
    func gradient(_ text: String) -> [String: NNStyleValue] {
        if case .object(let o)? = NNCSSText.value(.backgroundImage, text, currentColor: black).list?.first { return o }
        return [:]
    }
    let side = gradient("radial-gradient(ellipse farthest-side at 100% 0%, #ff0000, #0000ff)")
    check(side["type"] == .keyword("radial") && side["extent"] == .keyword("farthest-side") && side["at"] == .list([.percent(100), .number(0)]) /* 0% is 0 */ && side["shape"] == nil,
          "radial farthest-side at 100% 0%: \(side)")
    let top = gradient("radial-gradient(circle at top, #172554 0, #09090b 36rem)")
    check(top["shape"] == .keyword("circle") && top["at"] == .list([.percent(50), .percent(0)]) && top["stops"]?.list?.last?.list?.last == .number(576),
          "radial circle at top (as written): \(top)")
    let sized = gradient("radial-gradient(ellipse 900px 500px at calc(100% - 10px) 110%, #ff0000, #00000000 55%)")
    check(sized["size"] == .list([.number(900), .number(500)]) && sized["at"] == .list([.list([.percent(100), .number(-10)]), .percent(110)]),
          "radial 900px 500px at calc(100% - 10px) 110%: \(sized)")
    let stops = gradient("linear-gradient(to right, #000000 calc(100% - 12px), #00000000)")
    check(stops["stops"]?.list?.first?.list?.last == .list([.percent(100), .number(-12)]), "a calc() stop stays a sum: \(stops)")
    // css-small-leftovers (d): no interpolation method, a non-legacy stop: Oklab (CSS Images 4 §3.5, CSS Color 4 §12.1;
    // Chrome 157); legacy stops only, or a method given: as written
    for (text, space) in [("linear-gradient(to right, oklch(0.488 0.243 264.376), color(display-p3 0.2671 0.7268 0.5084 / 1))", "oklab"),
                          ("linear-gradient(#1447e6, lab(66.9756% -58.27 19.5419))", "oklab"),
                          ("radial-gradient(circle at top, #ff0000, color(display-p3 0 1 0))", "oklab"),
                          ("linear-gradient(to right, #ff0000, #0000ff)", "srgb"), ("linear-gradient(rgb(1 2 3), hsl(10 50% 50%))", "srgb"),
                          ("linear-gradient(to right in srgb, oklch(0.5 0.2 30), #0000ff)", "srgb"),
                          ("linear-gradient(in hsl, oklch(0.5 0.2 30), #0000ff)", "hsl")] {
        check(gradient(text)["space"] == .keyword(space), "interpolation space of \(text): \(String(describing: gradient(text)["space"])), expected \(space)")
    }
    // wpt-ext5-paint: a polar space's hue interpolation method (Tailwind 4's `bg-linear-to-r/longer`: `to right in oklch
    // longer hue`) is the gradient's `hue`, not a word of its direction
    let longer = gradient("linear-gradient(to right in oklch longer hue, #ff0000, #0000ff)")
    check(longer["space"] == .keyword("oklch") && longer["hue"] == .keyword("longer") && longer["to"] == .keyword("right"), "in oklch longer hue: \(longer)")
    let hsl = gradient("linear-gradient(90deg in hsl, yellow 30%, purple 95%)")
    check(hsl["space"] == .keyword("hsl") && hsl["hue"] == nil && hsl["angle"] == .number(90), "90deg in hsl: \(hsl)")
    // the method in front of a size in any unit (the converter's text since the skeptic's review; `in oklab, 50vw …`
    // made the size a stop and dropped the position), viewport units resolved first as the resolver does
    let vw = gradient(NNCSSText.viewportUnits("radial-gradient(in oklab 50vw 30vh at 25% 50%, #1447e6, #ff0000)", width: 400, height: 800))
    check(vw["space"] == .keyword("oklab") && vw["size"] == .list([.number(200), .number(240)]) && vw["at"] == .list([.percent(25), .percent(50)])
          && vw["stops"]?.list?.count == 2, "method before a vw size: \(vw)")
    // … and `in srgb` with a Display P3 stop mixes its extended sRGB channels (MAIN mixed its P3 channels as sRGB ones:
    // red 44 at the middle); Chrome 157 (probe /d row 3): 1 100 203, 0 129 177, 0 159 151, clipped to sRGB
    for (t, want) in [(0.25, (1.0, 100.0, 203.0)), (0.5, (0.0, 129.0, 177.0)), (0.75, (0.0, 159.0, 151.0))] {
        let m = NNColor(hex: "#1447e6")!.mixed(with: NNColor(r: 0.2671, g: 0.7268, b: 0.5084, a: 1, displayP3: true), weight: 1 - t, in: "srgb").clippedToSRGB
        check(abs(m.r * 255 - want.0) <= 1.5 && abs(m.g * 255 - want.1) <= 1.5 && abs(m.b * 255 - want.2) <= 1.5,
              "srgb mix with a Display P3 stop at \(t): \(m.r * 255) \(m.g * 255) \(m.b * 255), Chrome \(want)")
    }
    let themed = try NNStyleTable(json: Data(#"{"v": 1, "darkRoot": ["data-theme", "dark"], "tags": {}, "classes": {}}"#.utf8))
    check(themed.darkRoot?.attribute == "data-theme" && themed.darkRoot?.value == "dark", "darkRoot: \(String(describing: themed.darkRoot))")
}

// dark-vars: CSS color text in the other color spaces (Next lowers a theme's oklch() to lab() under @supports; apps write
// lab()/lch()/color(xyz …) in inline styles). Expected: the converter's own conversion of each (color.ts), sRGB hex or
// Display P3 when outside sRGB. Kotlin twin: android/tests/kotlin/StyleTests.kt.
do {
    let p3 = { (r: Double, g: Double, b: Double) in NNColor(r: r, g: g, b: b, a: 1, displayP3: true) }
    let cases: [(String, NNColor)] = [
        ("lab(36.2% 0 0)", NNColor(hex: "#555555")!), ("lch(36.2% 0 139.0883)", NNColor(hex: "#555555")!),
        ("lab(72.7183% 31.8672 97.9406)", p3(0.9399, 0.6206, 0.0585)), ("lch(72.7183% 102.9946 71.9765)", p3(0.9399, 0.6206, 0.0585)),
        ("lab(66.9756% -58.27 19.5419 / 1)", p3(0.2671, 0.7268, 0.5084)), ("oklch(0.696 0.17 162.48)", p3(0.2671, 0.7268, 0.5084)),
        ("oklch(0.45 0 0 / 0.5)", NNColor(r: 85 / 255, g: 85 / 255, b: 85 / 255, a: 0.5)), ("lab(50% 40% -20% / 50%)", NNColor(hex: "#b750a380")!),
        ("color(srgb-linear 0.2 0.2 0.2)", NNColor(hex: "#7c7c7c")!), ("color(xyz-d65 0.2 0.2 0.2)", NNColor(hex: "#877976")!),
        ("color(xyz-d50 0.2 0.2 0.2)", NNColor(hex: "#7d7a89")!), ("color(display-p3 1 0 0)", p3(1, 0, 0)),
    ]
    for (text, want) in cases {
        let got = NNColor(css: text), viaValue = NNStyleValue.parse(text, for: .backgroundColor).color
        let ok = [got, viaValue].allSatisfy { c in
            c.map { abs($0.r - want.r) < 0.003 && abs($0.g - want.g) < 0.003 && abs($0.b - want.b) < 0.003 && abs($0.a - want.a) < 0.003 && $0.displayP3 == want.displayP3 } == true
        }
        check(ok, "\(text): \(String(describing: got)), want \(want)")
    }
}

// wpt-values-2: relative colors (CSS Color 5 §4) from currentcolor and from a color, channel keywords in calc(); a
// color computed from currentcolor inherits as such (Color 4 §6.4): `inherit` resolves it with the child's color
// (css-color relative-currentcolor-*, color-mix-currentcolor-001). Kotlin twin: android/tests/kotlin/StyleTests.kt.
do {
    let red = NNColor(r: 1, g: 0, b: 0), green = NNColor(hex: "#008000")!
    func near(_ c: NNColor?, _ w: NNColor) -> Bool {
        guard let c = c?.clippedToSRGB else { return false }
        let w = w.clippedToSRGB
        return abs(c.r - w.r) < 0.003 && abs(c.g - w.g) < 0.003 && abs(c.b - w.b) < 0.003 && abs(c.a - w.a) < 0.003
    }
    let relative: [(String, NNColor, NNColor)] = [
        ("hsl(from currentcolor 120 s l)", NNColor(hue: 0, saturation: 1, lightness: 0.25, alpha: 1), green),
        ("oklab(from currentcolor l a b)", green, green), ("color(from currentcolor rec2020 r g b)", green, green),
        ("color(from currentcolor xyz-d50 x y z)", green, green), ("color(from currentcolor xyz x y z)", green, green),
        ("rgb(from #ff0000 r g b / 0.5)", green, NNColor(r: 1, g: 0, b: 0, a: 0.5)),
        ("hsl(from #ff0000 calc(h + 120) s l)", green, NNColor(hex: "#00ff00")!),
        ("oklch(from #2563eb l c h / 50%)", green, NNColor(hex: "#2563eb80")!), ("lch(from #008000 l c h)", red, green),
        ("lab(from #008000 l a b)", red, green), ("hwb(from #008000 h w b)", red, green), ("color(from #008000 display-p3 r g b)", red, green),
        ("color(from #008000 srgb-linear r g b)", red, green), ("color(from #008000 a98-rgb r g b)", red, green),
        ("color(from #008000 prophoto-rgb r g b)", red, green), ("color(from #008000 srgb r g calc(b + 0.5))", red, NNColor(hex: "#008080")!),
        ("oklch(from currentcolor max(0.8, calc(l + 0.4)) c h / calc(alpha + 0.4))", NNColor(hex: "#a1a1a1")!, NNColor(hex: "#ffffff")!),
        ("oklch(from #808080 calc(l - 0.1) c h)", red, NNColor(oklab: (NNColor(hex: "#808080")!.oklab.0 - 0.1, 0, 0), alpha: 1)),
        ("color(display-p3-linear 0.2 0.5 0.1)", red, NNColor(hex: "#66be49")!), ("color(from #66be49 display-p3-linear r g b)", red, NNColor(hex: "#66be49")!),
    ]
    for (text, current, want) in relative {
        let got = NNCSSText.value(.backgroundColor, text, currentColor: current).color
        check(near(got, want), "\(text) with currentcolor \(current): \(String(describing: got)), want \(want)")
    }
    let t = try NNStyleTable(json: Data("""
    {"v": 1, "rem": 16, "inherited": ["color"], "tags": {},
     "classes": {"mix": [[1, "", {"color": "#ff0000", "backgroundColor": {"$css": "color-mix(in srgb, currentColor 50%, #008000)"}, "borderTopColor": "currentColor"}]],
       "rel": [[1, "", {"color": "#ff0000", "backgroundColor": {"$css": "hsl(from currentColor 120 s l)"}}]],
       "kid": [[2, "", {"color": "#000080", "backgroundColor": "inherit", "borderTopColor": "inherit"}]],
       "vmix": [[1, "", {"--c": "#ff0000", "color": "#000000", "backgroundColor": {"$css": "color-mix(in srgb, currentColor 50%, var(--c))"}}]],
       "vkid": [[2, "", {"--c": "#0000ff", "color": "#ffffff", "backgroundColor": "inherit"}]],
       "plain": [[1, "", {"color": "#ff0000"}]],
       "lhp": [[1, "", {"fontSize": 50, "lineHeight": 50}]], "lhc": [[2, "", {"fontSize": 42, "lineHeight": "2lh"}]],
       "lhs": [[2, "", {"fontSize": 42, "lineHeight": "calc(1lh + 4px)"}]],
       "org": [[1, "", {"transformOrigin": ["calc(50% + 50px)", "calc(100% + -30px)"], "translate": {"$css": "calc(50% + 2px) 0px"}}]],
       "vwt": [[1, "", {"transform": {"$css": "translateY(100vh)"}, "translate": {"$css": "0px 50dvh"}}]],
       "vmax": [[1, "", {"transform": {"$css": "translateY(max(100dvh, 100%))"}, "translate": {"$css": "max(10px, calc(min(50%, 30vw))) 0px"}}]],
       "gamut": [[1, "", {"backgroundColor": {"p3": [1.0929, 0.3013, 0.6982, 1]}, "color": {"$css": "lch(100 150 20)"}}]]}}
    """.utf8))
    let env = NNStyleEnv(dark: false, width: 400, height: 800)
    func style(_ cls: String, _ parent: NNComputedStyle?) -> NNComputedStyle {
        NNStyleResolver.compute(t.rules(tag: "div", className: cls), table: t, env: env, parent: parent)
    }
    let mix = style("mix", nil), mixKid = style("kid", mix), rel = style("rel", nil), relKid = style("kid", rel)
    let navy = NNColor(hex: "#000080")!
    check(near(mix[.backgroundColor].color, red.mixed(with: green, weight: 0.5, in: "srgb")) && near(mixKid[.backgroundColor].color, navy.mixed(with: green, weight: 0.5, in: "srgb"))
          && near(mixKid[.borderTopColor].color, navy) && near(rel[.backgroundColor].color, NNColor(hex: "#00ff00")!) && near(relKid[.backgroundColor].color, green),
          "currentcolor through inherit: \(String(describing: mixKid[.backgroundColor])), border \(String(describing: mixKid[.borderTopColor])), relative \(String(describing: relKid[.backgroundColor]))")
    // the inherited template keeps the parent's custom properties, only currentcolor is the child's (Chrome: 255,128,128)
    let vmixKid = style("vkid", style("vmix", nil))
    check(near(vmixKid[.backgroundColor].color, NNColor(hex: "#ff8080")!), "inherited currentcolor template with var(): \(String(describing: vmixKid[.backgroundColor]))")
    // the initial currentColor keyword is a bit, not a dictionary: an element without a currentcolor template has none
    let plain = style("plain", nil), plainKid = style("kid", plain)
    check(plain.currentColorTemplates == nil && plain.currentColorKeywords == 0x5f && near(plainKid[.borderTopColor].color, navy),
          "plain element currentcolor: templates \(String(describing: plain.currentColorTemplates)), keywords \(plain.currentColorKeywords), kid border \(String(describing: plainKid[.borderTopColor]))")
    // calc() of % and px in composed values and list items (css-values calc-transform-origin-1)
    let org = style("org", nil)
    check(org[.transformOrigin] == .list([.list([.percent(50), .number(50)]), .list([.percent(100), .number(-30)])])
          && org[.translate] == .list([.list([.percent(50), .number(2)]), .number(0)]),
          "transform-origin / translate with calc(% + px): \(org[.transformOrigin]), \(org[.translate])")
    // `lh` in line-height is the parent's line height (css-values lh-unit-001)
    let lhp = style("lhp", nil)
    check(style("lhc", lhp)[.lineHeight] == .number(100) && style("lhs", lhp)[.lineHeight] == .number(54),
          "line-height: 2lh under 50px: \(style("lhc", lhp)[.lineHeight]), calc(1lh + 4px) \(style("lhs", lhp)[.lineHeight])")
    // viewport units in composed values, and a translation's min()/max() of a percentage (Base UI's Drawer), resolved
    // against the box (wpt-values-cascade)
    let vwt = style("vwt", nil), vmax = style("vmax", nil)
    check(vwt[.transform] == .list([.list([.keyword("translate"), .number(0), .number(800)])]) && vwt[.translate] == .list([.number(0), .number(400)]),
          "viewport units in transform / translate: \(vwt[.transform]), \(vwt[.translate])")
    let ty = vmax[.transform].list?.first?.list?.last ?? .number(0), tx = vmax[.translate].list?.first ?? .number(0)
    check(ty == .list([.keyword("max"), .number(800), .percent(100)]) && NNEnvLength.resolve(ty, basis: 1000) == 1000 && NNEnvLength.resolve(ty, basis: 100) == 800
          && [10, 100, 1000].map { NNEnvLength.resolve(tx, basis: $0) } == [10, 50, 120],
          "translateY(max(100dvh, 100%)) / max(10px, min(50%, 30vw)): \(ty) \(tx)")
    // a color outside Display P3 keeps its components (the screen clips it once, as Chrome; WPT lch-l-over-100-2)
    let gamut = style("gamut", nil)
    check(gamut[.backgroundColor].color.map { $0.displayP3 && $0.r > 1 } == true && gamut[.color].color.map { $0.displayP3 && $0.r > 1 && $0.g > 0.3 } == true,
          "a color outside P3 unclipped: \(gamut[.backgroundColor]), runtime lch() \(gamut[.color])")
    // percentages that cancel keep the <length-percentage> type (CSS Values 4 §10.9; WPT calc-height-block-1)
    let cancelled = NNEnvLength.evaluate("calc(40px + 10% - 20% / 2)", env: env, containers: nil, font: nil, percent: true)?.value
    check(cancelled == .list([.percent(0), .number(40)]) && NNStyleValue.parse("calc(0% + 40px)", for: .height) == .list([.percent(0), .number(40)])
          && NNEnvLength.evaluate("calc(40px + 2 * 5px)", env: env, containers: nil, font: nil, percent: true)?.value == .number(50),
          "calc(40px + 10% - 20% / 2) as calc(0% + 40px): \(String(describing: cancelled))")
    // a text-indent calc() of a percentage and px keeps both parts (resolved at the layout width; WPT calc-text-indent-1)
    let indentSum = NNStyleValue.parse("calc(50% + -3px)", for: .textIndent)
    check(indentSum == .list([.percent(50), .number(-3)]), "text-indent calc(50% + -3px): \(indentSum)")
}

let (labChecks, labFailures) = try labConformance(here)
failures += labFailures
let (nativeChecks, nativeFailures) = try nativeStyleChecks()
let (overlayChecks, overlayFailures) = try overlayAnimationChecks(here)
let (placementChecks, placementFailures) = anchoredPlacementChecks()
let (varChainCount, varChainFailures) = varChainChecks()
failures += varChainFailures
let (batchChecks, batchFailures) = try htmlBatchChecks(here)
failures += batchFailures
let (cssNextCount, cssNextFailures) = try cssNextChecks(here)
failures += cssNextFailures
let (parityCount, parityFailures) = try inlineParityChecks(here)
failures += parityFailures
// MARK: - tw-paint-and-grid-vars: templates the converter leaves per element (
// the Kotlin twin: StyleTests.kt's twPaintGridVars). `fill-current/50` / `stroke-current/50` / a stop's color-mix of currentcolor
// (an inherited one resolved with the child's color, as Chrome 157), `border-spacing-x-4 border-spacing-y-1` on one table
// (16 x 4), Radix Themes' `grid-area: var(--grid-area)`
do {
    let t = try NNStyleTable(json: Data("""
    {"v": 1, "rem": 16, "inherited": ["color", "fill", "stroke", "borderSpacingX", "borderSpacingY"], "tags": {},
     "initial": {"--tw-border-spacing-x": "0", "--tw-border-spacing-y": "0"},
     "classes": {"ic": [[1, "", {"color": "#ff0000", "fill": {"$css": "color-mix(in oklab, currentcolor 50%, transparent)"},
                                 "stroke": {"$css": "color-mix(in oklab, currentcolor 30%, transparent)"}}]],
       "blue": [[2, "", {"color": "#0000ff"}]],
       "stop": [[3, "", {"color": "#00ff00", "stopColor": {"$css": "color-mix(in oklab,currentcolor 50%,transparent)"}}]],
       "bx": [[4, "", {"borderSpacingX": 16, "borderSpacingY": 0}], [4, "", {"--tw-border-spacing-x": "calc(4px * 4)", "borderSpacing": {"$css": "var(--tw-border-spacing-x) var(--tw-border-spacing-y)"}}]],
       "by": [[5, "", {"borderSpacingX": 0, "borderSpacingY": 4}], [5, "", {"--tw-border-spacing-y": "4px", "borderSpacing": {"$css": "var(--tw-border-spacing-x) var(--tw-border-spacing-y)"}}]],
       "ga": [[6, "", {"gridArea": {"$css": "var(--grid-area)"}}]],
       "gav": [[7, "", {"--grid-area": "2 / 1 / 3 / span 2"}]], "gan": [[8, "", {"--grid-area": "b"}]],
       "gaq": [[9, "", {"--grid-area": "'1 / 1 / span 1 / span 1'"}]], "ga5": [[10, "", {"--grid-area": "1 / 2 / 3 / 4 / 5"}]],
       "ga0": [[11, "", {"--grid-area": "0 / 1.5 / span 0 / 2px"}]], "gae": [[12, "", {"--grid-area": "1 / / 2"}]],
       "gaok": [[13, "", {"--grid-area": "-1 a / span 2 / SPAN b / auto"}]]}}
    """.utf8))
    let env = NNStyleEnv(dark: false, width: 400, height: 800)
    func style(_ tag: String, _ cls: String, _ parent: NNComputedStyle?) -> NNComputedStyle {
        NNStyleResolver.compute(t.rules(tag: tag, className: cls), table: t, env: env, parent: parent)
    }
    func near(_ c: NNColor?, _ w: NNColor) -> Bool {
        guard let c else { return false }
        return abs(c.r - w.r) < 0.004 && abs(c.g - w.g) < 0.004 && abs(c.b - w.b) < 0.004 && abs(c.a - w.a) < 0.004
    }
    let svg = style("svg", "ic", nil), path = style("path", "", svg), bluePath = style("path", "blue", svg)
    check(near(svg[.fill].color, NNColor(r: 1, g: 0, b: 0, a: 0.5)) && near(svg[.stroke].color, NNColor(r: 1, g: 0, b: 0, a: 0.3)),
          "fill-current/50, stroke-current/30: \(svg[.fill]) \(svg[.stroke])")
    check(near(path[.fill].color, NNColor(r: 1, g: 0, b: 0, a: 0.5)) && near(bluePath[.fill].color, NNColor(r: 0, g: 0, b: 1, a: 0.5))
          && near(bluePath[.stroke].color, NNColor(r: 0, g: 0, b: 1, a: 0.3)),
          "inherited fill-current/50 with the child's color (Chrome: blue at 50 %): \(path[.fill]) \(bluePath[.fill]) \(bluePath[.stroke])")
    let stop = style("stop", "stop", nil)
    check(near(stop[.stopColor].color, NNColor(r: 0, g: 1, b: 0, a: 0.5)), "stop-color color-mix of currentcolor: \(stop[.stopColor])")
    let both = style("table", "bx by", nil), onlyX = style("table", "bx", nil), cell = style("td", "", both)
    check(both[.borderSpacingX] == .number(16) && both[.borderSpacingY] == .number(4) && onlyX[.borderSpacingX] == .number(16)
          && onlyX[.borderSpacingY] == .number(0) && cell[.borderSpacingY] == .number(4),
          "border-spacing-x-4 border-spacing-y-1 (Chrome 16 x 4): \(both[.borderSpacingX]) x \(both[.borderSpacingY]), x only \(onlyX[.borderSpacingX]) x \(onlyX[.borderSpacingY])")
    let lines = style("div", "ga gav", nil), named = style("div", "ga gan", nil), unset = style("div", "ga", nil)
    check(lines[.gridRowStart] == .number(2) && lines[.gridColumnStart] == .number(1) && lines[.gridRowEnd] == .number(3)
          && "\(lines[.gridColumnEnd])".contains("2") && "\(named[.gridRowStart])".contains("b") && "\(named[.gridColumnEnd])".contains("b")
          && unset[.gridRowStart] == .keyword("auto"),
          "grid-area: var(--grid-area): \(lines[.gridRowStart]) \(lines[.gridColumnStart]) \(lines[.gridRowEnd]) \(lines[.gridColumnEnd]); named \(named[.gridRowStart]) \(named[.gridColumnEnd]); unset \(unset[.gridRowStart])")
    // tw-paint-and-grid-vars-fix: an invalid value is invalid at computed-value time (Chrome 157: auto x 4; MAIN took the
    // pieces as lines: the Radix Themes playground's quoted gridArea put its box in a third row); a valid one with a
    // negative line and a name, spans (SPAN too) and auto
    let four: [NNProp] = [.gridRowStart, .gridColumnStart, .gridRowEnd, .gridColumnEnd]
    let bad = ["gaq", "ga5", "ga0", "gae"].map { style("div", "ga \($0)", nil) }
    check(bad.allSatisfy { s in four.allSatisfy { s[$0] == .keyword("auto") } },
          "invalid --grid-area (quoted, five parts, 0 / 1.5 / span 0 / 2px, an empty part; Chrome auto x 4): \(bad.map { s in four.map { "\(s[$0])" }.joined(separator: " ") })")
    let ok = style("div", "ga gaok", nil)
    check(ok[.gridRowStart] == NNCSSText.gridLine("-1 a") && ok[.gridColumnStart] == .object(["span": .number(2)])
          && ok[.gridRowEnd] == NNCSSText.gridLine("span b") && ok[.gridColumnEnd] == .keyword("auto"),
          "grid-area: -1 a / span 2 / SPAN b / auto: \(four.map { "\(ok[$0])" })")
}
let (cascadeCount, cascadeFailures) = try cascadeChecks(here)
failures += cascadeFailures
let (cascade2Count, cascade2Failures) = try cascadeChecks(here, name: "cascade-2")
failures += cascade2Failures
let (rtlCount, rtlFailures) = try cascadeChecks(here, name: "rtl-logical")
failures += rtlFailures
let (cascade3Count, cascade3Failures) = try cascadeChecks(here, name: "cascade-3")
failures += cascade3Failures
// corpus-depth: em custom properties inside calc() (shadcn/typeset's heading margins)
let (depthCount, depthFailures) = try cascadeChecks(here, name: "corpus-depth")
failures += depthFailures
// script-custom-properties: custom properties a script sets on <html>'s style or an element's
let (scriptVarsCount, scriptVarsFailures) = try cascadeChecks(here, name: "script-vars")
failures += scriptVarsFailures
// its skeptic round: shorthands beside their longhands (script-sh), templates of times, em and numbers (script-tm), and
// every table with scriptVars switched with nothing set (the built values unchanged)
let (scriptShCount, scriptShFailures) = try cascadeChecks(here, name: "script-sh")
failures += scriptShFailures
let (scriptTmCount, scriptTmFailures) = try cascadeChecks(here, name: "script-tm")
failures += scriptTmFailures
let (switchCount, switchFailures) = try scriptSwitchChecks(here, names: ["script-vars", "script-sh", "script-tm", "cascade-3"])
failures += switchFailures
// ui-sdk-native-gaps: run-time <style> elements' rules among the build's (layers, importance, specificity, media), vs Chrome
let (runtimeSheetsCount, runtimeSheetsFailures) = try cascadeChecks(here, name: "runtime-sheets")
failures += runtimeSheetsFailures
let (startingCount, startingFailures) = try startingStyleChecks(here)
failures += startingFailures
failures += nativeFailures
failures += overlayFailures
failures += placementFailures
// MARK: - update-ui-redesign-2 fix: WCAG 2 contrast (NNColor.contrast) behind NNAppAccent.text, the accent as text on the
// update card: under AA's 4.5:1 on the card the label colour instead (white card in light mode, #1c1c1e in dark; Android's
// numbers on its own card: android/tests/kotlin/ThemeColorTests.kt)
for (hex, card, ratio, readable) in [("#f59e0b", "#ffffff", 2.15, false), ("#e8590c", "#ffffff", 3.58, false), ("#34c759", "#ffffff", 2.22, false),
    ("#0ea5e9", "#ffffff", 2.77, false), ("#007aff", "#ffffff", 4.02, false), ("#4f46e5", "#ffffff", 6.29, true), ("#000000", "#ffffff", 21, true),
    ("#7c3aed", "#1c1c1e", 2.99, false), ("#ffffff", "#1c1c1e", 17.02, true), ("#f59e0b", "#1c1c1e", 7.92, true)] {
    let r = NNColor.contrast(NNColor(hex: hex)!, NNColor(hex: card)!)
    check(abs(r - ratio) < 0.01 && (r >= 4.5) == readable, "contrast \(hex) on \(card): \(r), expected \(ratio)")
}

print("style conformance: \(fixtureChecks) fixture values + \(checked - fixtureChecks) state/inline/font checks + \(labChecks) styles-lab values + \(nativeChecks) --native-* checks + \(overlayChecks) overlay animation checks + \(placementChecks) placement checks + \(varChainCount) var chain checks + \(batchChecks) HTML batch checks + \(cssNextCount) css-next checks + \(parityCount) inline-parity checks + \(cascadeCount) cascade-themes checks + \(cascade2Count) cascade-2 checks + \(rtlCount) rtl-logical checks + \(cascade3Count) cascade-3 checks + \(depthCount) corpus-depth checks + \(scriptVarsCount) script-vars checks + \(scriptShCount + scriptTmCount) script-sh/tm checks + \(switchCount) switch checks + \(startingCount) starting-style checks + \(runtimeSheetsCount) runtime-sheets checks, \(failures.count) failures")
failures.prefix(ProcessInfo.processInfo.environment["NN_STYLE_ALL_FAILURES"] == nil ? 40 : Int.max).forEach { print("  FAIL", $0) } // NN_STYLE_ALL_FAILURES=1: every one
exit(failures.isEmpty ? 0 : 1)

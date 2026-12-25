// The icon fast path's cost: a 100-row list with a lucide icon per row (10 different icons, or one icon 100 times),
// built from scratch per iteration: elements, styles, Yoga layout, views (`flush`) and the svg views' drawing
// (`layoutIfNeeded`: shape layers or bitmaps). Only APIs every runtime version has, so the same file measures the code
// before and after a change (bench-icons.sh). Prints the median of 30 runs after 5 warm-ups, in ms. The last parts
// measure what every element pays, without any svg: creating div + span elements (className, inline style) and a
// 100-row HTML list built from scratch (elements, styles, layout, views).
import UIKit

let styles = try! NNStyleTable(json: Data("""
{"v": 1, "rem": 16, "inherited": ["color", "fontFamily", "fontSize", "fontWeight", "lineHeight", "fill", "stroke", "strokeWidth",
 "strokeLinecap", "strokeLinejoin", "fillOpacity", "strokeOpacity", "fillRule", "strokeMiterlimit", "strokeDasharray", "strokeDashoffset"],
 "tags": {"*": [[0, "", {"boxSizing": "border-box", "margin": 0, "padding": 0}]],
   "html": [[1, "", {"display": "block", "fontSize": 16}]], "body": [[1, "", {"display": "block"}]],
   "ul": [[1, "", {"display": "block"}]], "li": [[1, "", {"display": "flex", "alignItems": "center", "height": 44}]],
   "svg": [[1, "", {"display": "inline-block"}]], "div": [[1, "", {"display": "block"}]]},
 "classes": {"size-5": [[10, "", {"width": 20, "height": 20}]], "text-muted": [[11, "", {"color": "#64748b"}]],
   "row": [[12, "", {"display": "flex", "alignItems": "center", "paddingLeft": 16, "paddingRight": 16, "borderBottomWidth": 1, "borderStyle": "solid", "borderBottomColor": "#e2e8f0"}]],
   "title": [[13, "", {"fontSize": 15, "fontWeight": 500, "flexGrow": 1}]], "badge": [[14, "", {"backgroundColor": "#f1f5f9", "borderTopLeftRadius": 6, "borderTopRightRadius": 6, "borderBottomLeftRadius": 6, "borderBottomRightRadius": 6, "paddingLeft": 6, "paddingRight": 6}]]}}
""".utf8))
let fonts = NNFonts(registry: NNFontRegistry(families: [:], bundleRoot: URL(fileURLWithPath: "/")))

let icons: [[String]] = [
    ["m9 18 6-6-6-6"], // chevron-right
    ["M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"], // star
    ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"], // heart
    ["M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"], // trash
    ["M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8", "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"], // house
    ["m21 21-4.34-4.34", "M11 3a8 8 0 1 0 0 16 8 8 0 1 0 0-16z"], // search
    ["M5 12h14", "M12 5v14"], // plus
    ["M20 6 9 17l-5-5"], // check
    ["M18 6 6 18", "m6 6 12 12"], // x
    ["M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z", "M3 6h18", "M16 10a4 4 0 0 1-8 0"], // shopping-bag
]

var flushTimes: [Double] = []
func run(distinct: Bool) -> Double {
    let document = NNDocument(styles: styles, fonts: fonts, env: NNStyleEnv(dark: false, width: 402, height: 874))
    func el(_ tag: String, _ props: NNObject = [:], _ children: [NNElement] = []) -> NNElement {
        let e = document.createElement(tag, props: props)
        for c in children { document.append(c, to: e) }
        return e
    }
    let t0 = CACurrentMediaTime()
    let rows = (0..<100).map { i -> NNElement in
        let paths = icons[distinct ? i % icons.count : 0]
        let svg = el("svg", ["xmlns": .string("http://www.w3.org/2000/svg"), "width": .number(24), "height": .number(24),
                             "viewBox": .string("0 0 24 24"), "fill": .string("none"), "stroke": .string("currentColor"),
                             "strokeWidth": .number(2), "strokeLinecap": .string("round"), "strokeLinejoin": .string("round"),
                             "className": .string("size-5 text-muted")],
                     paths.map { el("path", ["d": .string($0)]) })
        return el("li", [:], [svg])
    }
    document.setRoot(el("html", [:], [el("body", [:], [el("ul", [:], rows)])]))
    document.flush()
    flushTimes.append((CACurrentMediaTime() - t0) * 1000)
    document.view.layoutIfNeeded()
    func layout(_ v: UIView) { v.layoutIfNeeded(); v.subviews.forEach(layout) }
    layout(document.view)
    return (CACurrentMediaTime() - t0) * 1000
}

for distinct in [true, false] {
    for _ in 0..<5 { _ = run(distinct: distinct) }
    flushTimes = []
    let times = (0..<30).map { _ in run(distinct: distinct) }.sorted()
    let flush = flushTimes.sorted()[15]
    print(String(format: "%@: median %.2f ms (elements + styles + layout + views %.2f, drawing %.2f), p10 %.2f, p90 %.2f",
                 distinct ? "100 rows, 10 icons" : "100 rows, 1 icon", times[15], flush, times[15] - flush, times[3], times[27]))
}

// parts: creating the elements alone (inline styles, presentation attributes), then resolving their styles alone
do {
    let document = NNDocument(styles: styles, fonts: fonts, env: NNStyleEnv(dark: false, width: 402, height: 874))
    var creates: [Double] = []
    for _ in 0..<30 {
        let t0 = CACurrentMediaTime()
        for _ in 0..<100 {
            let svg = document.createElement("svg", props: ["xmlns": .string("http://www.w3.org/2000/svg"), "width": .number(24), "height": .number(24),
                             "viewBox": .string("0 0 24 24"), "fill": .string("none"), "stroke": .string("currentColor"),
                             "strokeWidth": .number(2), "strokeLinecap": .string("round"), "strokeLinejoin": .string("round"),
                             "className": .string("size-5 text-muted")])
            document.append(document.createElement("path", props: ["d": .string(icons[0][0])]), to: svg)
        }
        creates.append((CACurrentMediaTime() - t0) * 1000)
    }
    let sortedCreates = creates.sorted()
    print(String(format: "create 100 svg + path elements: median %.3f ms, p10 %.3f", sortedCreates[15], sortedCreates[3]))
}

// what every element pays (no svg): creating div + span elements, then a 100-row HTML list built from scratch
do {
    let document = NNDocument(styles: styles, fonts: fonts, env: NNStyleEnv(dark: false, width: 402, height: 874))
    var creates: [Double] = []
    for _ in 0..<35 {
        let t0 = CACurrentMediaTime()
        for _ in 0..<100 {
            let div = document.createElement("div", props: ["className": .string("row text-muted"), "style": .object(["paddingTop": .number(4)])])
            document.append(document.createElement("span", props: ["className": .string("title")]), to: div)
        }
        creates.append((CACurrentMediaTime() - t0) * 1000)
    }
    let sorted = creates.suffix(30).sorted()
    print(String(format: "create 100 div + span elements: median %.3f ms, p10 %.3f", sorted[15], sorted[3]))
}
do {
    func build() -> Double {
        let document = NNDocument(styles: styles, fonts: fonts, env: NNStyleEnv(dark: false, width: 402, height: 874))
        func el(_ tag: String, _ props: NNObject = [:], _ children: [NNElement] = []) -> NNElement {
            let e = document.createElement(tag, props: props)
            for c in children { document.append(c, to: e) }
            return e
        }
        let t0 = CACurrentMediaTime()
        let rows = (0..<100).map { i -> NNElement in
            el("li", ["className": .string("row")], [
                el("div", ["className": .string("size-5 badge")]),
                el("span", ["className": .string("title")], [document.createText("Row \(i)")]),
                el("span", ["className": .string("badge text-muted")], [document.createText("\(i % 7)")]),
            ])
        }
        document.setRoot(el("html", [:], [el("body", [:], [el("ul", [:], rows)])]))
        document.flush()
        document.view.layoutIfNeeded()
        return (CACurrentMediaTime() - t0) * 1000
    }
    for _ in 0..<5 { _ = build() }
    let times = (0..<30).map { _ in build() }.sorted()
    print(String(format: "100 HTML rows (no svg), built + styled + laid out: median %.2f ms, p10 %.2f, p90 %.2f", times[15], times[3], times[27]))
}
do { // the cascade alone: 1,000 computed styles of HTML elements (a row under its list, a title under its row)
    let env = NNStyleEnv(dark: false, width: 402, height: 874)
    let list = styles.rules(tag: "ul", className: ""), row = styles.rules(tag: "li", className: "row"),
        title = styles.rules(tag: "span", className: "title text-muted")
    let ul = NNStyleResolver.compute(list, table: styles, env: env, parent: nil)
    var times: [Double] = []
    for _ in 0..<35 {
        let t0 = CACurrentMediaTime()
        for _ in 0..<500 {
            let r = NNStyleResolver.compute(row, table: styles, env: env, parent: ul)
            _ = NNStyleResolver.compute(title, table: styles, env: env, parent: r)
        }
        times.append((CACurrentMediaTime() - t0) * 1000)
    }
    let sorted = times.suffix(30).sorted()
    print(String(format: "1,000 HTML computed styles: median %.3f ms, p10 %.3f", sorted[15], sorted[3]))
}

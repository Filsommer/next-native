// Draws every SVG file of ios/Tests/SVG/cases with the SVG engine (DOM/NNSVG: NNSVGXML → NNSVGFile's cascade →
// NNSVGBuilder → NNSVGRenderer), as `<img src="x.svg">` does, at 2x into <out>/<name>.png, for compare.py against
// headless Chrome's pictures of the same files (chrome.mjs). Also checks a few drawings' structure. Run by run.sh in a
// booted simulator: dom-tests' build with this main.
import UIKit

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: svg-tests <cases dir> <out dir> [scale]"); exit(2) }
let casesDir = URL(fileURLWithPath: args[1]), outDir = URL(fileURLWithPath: args[2])
let scale = args.count > 3 ? CGFloat(Double(args[3]) ?? 2) : 2
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
var failures = 0
func check(_ ok: Bool, _ message: @autoclosure () -> String) {
    if !ok { failures += 1; print("FAIL: \(message())") }
}

let fonts = NNFonts(registry: NNFontRegistry(families: [:], bundleRoot: URL(fileURLWithPath: "/")))
let files = (try? FileManager.default.contentsOfDirectory(atPath: casesDir.path))?.filter { $0.hasSuffix(".svg") }.sorted() ?? []
var timings: [String] = []
/// The bitmap at the viewport's size (a soft drawing's is smaller, stretched by the image view: NNSVGRenderer.softScale).
func stretched(_ image: CGImage, _ size: CGSize) -> UIImage {
    let w = Int(ceil(size.width * scale - 0.01)), h = Int(ceil(size.height * scale - 0.01))
    guard image.width < w || image.height < h, let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                                   bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return UIImage(cgImage: image) }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    return UIImage(cgImage: ctx.makeImage()!)
}
for name in files {
    guard let text = try? String(contentsOf: casesDir.appendingPathComponent(name), encoding: .utf8) else { check(false, "\(name): unreadable"); continue }
    let t0 = CFAbsoluteTimeGetCurrent()
    guard let root = NNSVGXML.parse(text) else { check(false, "\(name): no <svg>"); continue }
    let file = NNSVGFile(root: root, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
    let size = NNSVG.intrinsicSize(root, available: .infinity)
    let builder = NNSVGBuilder(root: root, fonts: file.fonts(fonts), style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) })
    let drawing = builder.build(size: size)
    guard let image = NNSVGRenderer().image(drawing, size: size, scale: scale), let png = stretched(image, size).pngData() else {
        check(false, "\(name): not drawn"); continue
    }
    timings.append(String(format: "%@ %.2f ms", name, (CFAbsoluteTimeGetCurrent() - t0) * 1000))
    try? png.write(to: outDir.appendingPathComponent(name.replacingOccurrences(of: ".svg", with: ".png")))
}
print(timings.joined(separator: "\n"))

// structure: the cascade and paints
// a graph that ends in one large blur runs at σ 8 pixels of its grid (NNSVGFilterEngine.softScale; vela-eap-scroll-keyboard);
// a small blur and a drop shadow under its sharp source run at the device's resolution
do {
    func soft(_ graph: String) -> CGFloat {
        let root = NNSVGXML.parse("<svg width='1000' height='1000'><filter id='f' x='0' y='0' width='1000' height='1000' filterUnits='userSpaceOnUse'>\(graph)</filter><g filter='url(#f)'><rect width='500' height='500'/></g></svg>")!
        let file = NNSVGFile(root: root, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
        let node = NNSVGBuilder(root: root, fonts: file.fonts(fonts), style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) }).build(size: CGSize(width: 1000, height: 1000)).root
        func find(_ n: NNSVGNode) -> [NNSVGFilter]? { n.filters.isEmpty ? n.children.lazy.compactMap(find).first : n.filters }
        return find(node).map { NNSVGFilterEngine.softScale($0, 3, 3) } ?? -1
    }
    let layer = soft("<feFlood flood-opacity='0' result='b'/><feBlend in='SourceGraphic' in2='b'/><feGaussianBlur stdDeviation='100'/>")
    let small = soft("<feGaussianBlur stdDeviation='4'/>"), shadow = soft("<feGaussianBlur stdDeviation='100' result='s'/><feMerge><feMergeNode in='s'/><feMergeNode in='SourceGraphic'/></feMerge>")
    check(abs(layer - 8 / 300) < 1e-6 && small == 1 && shadow == 1, "softScale: a layer blur \(layer) (want \(8.0 / 300)), σ 4 \(small), a shadow under its source \(shadow) (want 1)")
}
func drawing(_ svg: String, size: CGSize = CGSize(width: 100, height: 100)) -> NNSVGNode {
    let root = NNSVGXML.parse(svg)!
    let file = NNSVGFile(root: root, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
    return NNSVGBuilder(root: root, fonts: file.fonts(fonts), style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) }).build(size: size).root
}
func shapes(_ n: NNSVGNode) -> [NNSVGShape] { (n.shape.map { [$0] } ?? []) + n.children.flatMap(shapes) }
do {
    let s = shapes(drawing(##"<svg><style>.a{fill:green}</style><rect class="a" width="10" height="10" fill="red"/><rect width="5" height="5" style="fill:blue" fill="red"/></svg>"##))
    check(s.count == 2, "cascade: 2 shapes, got \(s.count)")
    check(s.first?.fill?.color == NNColor(css: "green"), "cascade: CSS beats the presentation attribute")
    check(s.last?.fill?.color == NNColor(css: "blue"), "cascade: style beats the presentation attribute")
    let g = shapes(drawing(##"<svg><defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue" stop-opacity=".5"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/></svg>"##))
    if case .gradient(let gr)? = g.first?.fill { check(gr.stops.count == 2 && gr.stops[1].color.a == 0.5, "gradient stops") } else { check(false, "gradient paint") }
    let u = shapes(drawing(##"<svg><defs><path id="p" d="M0 0h10v10z"/></defs><use href="#p" fill="lime"/></svg>"##))
    check(u.first?.fill?.color == NNColor(css: "lime"), "use: the instance inherits from the use element")
    // chartlib-native (the chart library's LineChartGradient): a non-scaling stroke's gradient is in the user space (its
    // objectBoundingBox across the whole 200 px line, Chrome), not in the viewport's units (it was red from x 100 on)
    do {
        let root = NNSVGXML.parse("<svg width='200' height='20' viewBox='0 0 100 100' preserveAspectRatio='none'><linearGradient id='g'><stop offset='0' stop-color='#00f'/><stop offset='1' stop-color='#f00'/></linearGradient><path d='M0 40L100 60' fill='none' stroke='url(#g)' stroke-width='8' vector-effect='non-scaling-stroke'/></svg>")!
        let file = NNSVGFile(root: root, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
        let d = NNSVGBuilder(root: root, fonts: nil, style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) }).build(size: CGSize(width: 200, height: 20))
        let ctx = CGContext(data: nil, width: 200, height: 20, bitsPerComponent: 8, bytesPerRow: 800, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        if let image = NNSVGRenderer().image(d, size: CGSize(width: 200, height: 20), scale: 1) { ctx.draw(image, in: CGRect(x: 0, y: 0, width: 200, height: 20)) }
        let px = ctx.data!.assumingMemoryBound(to: UInt8.self)
        let red = [50, 150].map { Int(px[10 * 800 + $0 * 4]) }, blue = [50, 150].map { Int(px[10 * 800 + $0 * 4 + 2]) }
        check(abs(red[0] - 64) < 24 && abs(blue[0] - 191) < 24 && abs(red[1] - 191) < 24 && abs(blue[1] - 64) < 24,
              "non-scaling stroke gradient: red, blue at x 50 \(red[0]), \(blue[0]) and at 150 \(red[1]), \(blue[1]) (Chrome ≈ 64, 191 and 191, 64)")
    }
    // chartlib-native (the chart library's area gradients to `lime-50/10`): SVG stops interpolate unpremultiplied (Chrome
    // 158 at x 100: (128 255 128) and, Oklab for oklch() stops, (186 231 137), both at alpha 140; MAIN's premultiplied
    // Oklab mix kept the opaque end's color: (136 211 0); CoreGraphics' sRGB interpolation was right already)
    do {
        let root = NNSVGXML.parse("<svg width='200' height='40'><defs><linearGradient id='a'><stop offset='0' stop-color='#00ff00'/><stop offset='1' stop-color='rgb(255 255 255 / 0.1)'/></linearGradient><linearGradient id='b'><stop offset='0' stop-color='oklch(76.8% 0.233 130.85)'/><stop offset='1' stop-color='oklch(98.6% 0.031 120.757 / 0.1)'/></linearGradient></defs><rect width='200' height='20' fill='url(#a)'/><rect y='20' width='200' height='20' fill='url(#b)'/></svg>")!
        let file = NNSVGFile(root: root, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
        let d = NNSVGBuilder(root: root, fonts: nil, style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) }).build(size: CGSize(width: 200, height: 40))
        let ctx = CGContext(data: nil, width: 200, height: 40, bitsPerComponent: 8, bytesPerRow: 800, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        if let image = NNSVGRenderer().image(d, size: CGSize(width: 200, height: 40), scale: 1) { ctx.draw(image, in: CGRect(x: 0, y: 0, width: 200, height: 40)) }
        let px = ctx.data!.assumingMemoryBound(to: UInt8.self)
        func rgba(_ y: Int) -> [Int] { // unpremultiplied, at x 100 (memory row 0: the top)
            let i = y * 800 + 100 * 4, a = max(Int(px[i + 3]), 1)
            return [Int(px[i]) * 255 / a, Int(px[i + 1]) * 255 / a, Int(px[i + 2]) * 255 / a, a]
        }
        let srgb = rgba(10), ok = rgba(30)
        func near(_ x: [Int], _ y: [Int]) -> Bool { zip(x, y).allSatisfy { abs($0 - $1) <= 12 } }
        check(near(srgb, [128, 255, 128, 140]) && near(ok, [186, 231, 137, 140]),
              "gradient stops with alpha, unpremultiplied: x 100 \(srgb), \(ok) (Chrome [128, 255, 128, 140], [186, 231, 137, 140])")
    }
    // chartlib-native: a client component inside an <svg> (its island and slots) is a transparent group
    let w = shapes(drawing(##"<svg fill="lime"><nn-island><nn-slot><nn-slot><rect width="10" height="10"/></nn-slot></nn-slot></nn-island></svg>"##))
    check(w.count == 1 && w.first?.fill?.color == NNColor(css: "lime"), "wrapper tags inside an svg: 1 inheriting shape, got \(w.count)")
    // chartlib-native: a nested svg clips to its viewport (the UA's `svg:not(:root) { overflow: hidden }`) unless a
    // sheet's `overflow: visible` (Tailwind's `overflow-visible`: the chart library's axis labels) shows it, not only the attribute
    do {
        func clipped(_ n: NNSVGNode) -> Int { (n.clips.isEmpty ? 0 : 1) + n.children.map(clipped).reduce(0, +) }
        let v = clipped(drawing(##"<svg><style>.v { overflow: visible }</style><svg class="v" width="10" height="10"><rect width="20" height="20"/></svg><svg width="10" height="10"><rect width="20" height="20"/></svg></svg>"##))
        check(v == 1, "nested svg overflow: a class's visible shows, the default clips: 1 clipped, got \(v)")
    }
    check(NNColor(css: "rebeccapurple") == NNColor(hex: "#663399"), "named colors")
    check(NNColor(css: "hsl(120 100% 25%)") == NNColor(r: 0, g: 0.5, b: 0), "hsl()")
    let size = NNSVG.intrinsicSize(NNSVGXML.parse(##"<svg viewBox="0 0 20 10"/>"##)!, available: 400)
    check(size == CGSize(width: 400, height: 200), "a viewBox alone fills the available width, got \(size)")
    check(NNSVG.intrinsicSize(NNSVGXML.parse("<svg/>")!, available: 400) == CGSize(width: 300, height: 150), "300 × 150 without size")
    // wpt-svg-content: a display: contents tspan generates no box, so its own text-decoration reaches nothing (the
    // ancestor's still does: css-text-decor-3 §2; WPT text-decoration-propagation-display-contents)
    func glyphPoints(_ text: String, _ textStyle: String = "") -> [CGFloat] {
        var out: [CGFloat] = []
        for sh in shapes(drawing("<svg width=\"300\" height=\"40\"><text y=\"30\" style=\"\(textStyle)\">\(text)</text></svg>", size: CGSize(width: 300, height: 40))) {
            sh.path.applyWithBlock { e in
                let n = [CGPathElementType.moveToPoint: 1, .addLineToPoint: 1, .addQuadCurveToPoint: 2, .addCurveToPoint: 3][e.pointee.type] ?? 0
                for k in 0..<n { out += [e.pointee.points[k].x, e.pointee.points[k].y] }
            }
        }
        return out
    }
    func samePoints(_ a: [CGFloat], _ b: [CGFloat]) -> Bool { a.count == b.count && zip(a, b).allSatisfy { abs($0 - $1) < 0.01 } }
    let plainDeco = glyphPoints("ab <tspan>cd</tspan> ef", "text-decoration: overline")
    let contentsDeco = glyphPoints("ab <tspan style=\"text-decoration: underline; display: contents\">cd</tspan> ef", "text-decoration: overline")
    let ownDeco = glyphPoints("ab <tspan style=\"text-decoration: underline\">cd</tspan> ef", "text-decoration: overline")
    check(samePoints(contentsDeco, plainDeco) && !samePoints(ownDeco, plainDeco), "svg text: a display: contents tspan's underline is not drawn: \(contentsDeco.count) points, without it \(plainDeco.count), on a box \(ownDeco.count)")
    // wpt-svg-content: a run's bidi paragraph is its `direction` (ltr), not guessed from its text: an RLE- or RLO-led
    // run lays out as Chrome does (WPT text-bidi-controls-anchors-1: "\u{202B}Start\u{202C} Anchor" reads "Start Anchor")
    let plainBidi = glyphPoints("ab cd"), rle = glyphPoints("\u{202B}ab\u{202C} cd")
    check(!plainBidi.isEmpty && samePoints(rle, plainBidi), "svg text: an RLE-led ltr run keeps its order (\(rle.count) vs \(plainBidi.count) points)")
    // flood-color, flood-opacity and color-interpolation-filters are properties: a rule, a style attribute, inherited
    func primitives(_ n: NNSVGNode) -> [NNSVGFilterPrimitive] { n.filters.flatMap(\.primitives) + n.children.flatMap(primitives) }
    let fp = primitives(drawing(##"<svg><style>.fl{flood-color:#16a34a;flood-opacity:.5}</style><defs><filter id="a"><feFlood class="fl"/></filter><filter id="b" style="color-interpolation-filters:sRGB"><feFlood style="flood-color:#2563eb"/></filter><g color-interpolation-filters="sRGB"><filter id="c"><feGaussianBlur/></filter></g><filter id="d"><feGaussianBlur/></filter></defs><rect width="10" height="10" filter="url(#a)"/><rect width="10" height="10" filter="url(#b)"/><rect width="10" height="10" filter="url(#c)"/><rect width="10" height="10" filter="url(#d)"/></svg>"##))
    var green = NNColor(css: "#16a34a")!
    green.a = 0.5
    check(fp.count == 4 && fp[0].color == green && fp[1].color == NNColor(css: "#2563eb"), "filters: flood-color/-opacity from a rule and a style attribute")
    check(fp.map(\.linear) == [true, false, false, true], "filters: color-interpolation-filters from a style attribute and an ancestor, got \(fp.map(\.linear))")
    // clip content: a <use>'s x/y is part of its transform, after its own clip-path (Chrome cuts the circle at 97.5)
    func clipBox(_ n: NNSVGNode) -> CGRect? {
        n.clips.isEmpty ? n.children.lazy.compactMap(clipBox).first : NNSVGBuilder.union(n.clips).boundingBoxOfPath
    }
    let ub = clipBox(drawing(##"<svg width="200" height="200"><defs><circle id="d" cx="30" cy="30" r="30"/><clipPath id="inner"><rect width="200" height="45"/></clipPath></defs><clipPath id="c"><use href="#d" x="20" y="20" transform="scale(1.5)" clip-path="url(#inner)"/></clipPath><rect width="200" height="200" fill="green" clip-path="url(#c)"/></svg>"##, size: CGSize(width: 200, height: 200)))
    check(ub.map { abs($0.minY - 30) < 0.5 && abs($0.maxY - 97.5) < 0.5 && abs($0.maxX - 120) < 0.5 } == true, "clip content: use x/y after its clip-path, got \(String(describing: ub))")
    // wpt-paint-svg-9: a file's own @font-face (a base64 data: URL, as drawing exports embed their font) draws its text, a
    // family list too (case 38: Ahem, every glyph 1em wide; WPT text-font-face-load-image)
    if let text = try? String(contentsOf: casesDir.appendingPathComponent("38-font-face.svg"), encoding: .utf8) {
        let boxes = shapes(drawing(text, size: CGSize(width: 200, height: 70))).map { $0.path.boundingBoxOfPath }.filter { !$0.isEmpty }
        let ok = boxes.count == 2 && abs(boxes[0].minX - 10) < 0.5 && abs(boxes[0].maxX - 110) < 0.5 && abs(boxes[1].maxX - 90) < 0.5
        check(ok, "svg @font-face: the file's own face draws its text, got \(boxes)")
    } else { check(false, "svg @font-face: case 38 missing") }
    // wpt-paint-svg-content-10: `:target` in a referenced file matches the element the reference names (WPT
    // use-external-resource-target-pseudo-002); a file without :target rules is styled once
    let spriteRoot = NNSVGXML.parse(##"<svg><style>:target{fill:green} rect:target{stroke:blue}</style><rect id="a" width="5" height="5"/><rect id="b" width="5" height="5"/></svg>"##)!
    let sprite = NNSVGFile(root: spriteRoot, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
    func used(_ href: String) -> [NNSVGShape] {
        let root = NNSVGXML.parse("<svg><use href=\"\(href)\"/></svg>")!
        let file = NNSVGFile(root: root, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
        return shapes(NNSVGBuilder(root: root, fonts: nil, style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) },
                                   lookupFile: { _, _ in sprite }).build(size: CGSize(width: 100, height: 100)).root)
    }
    let ta = used("s.svg#a"), tb = used("s.svg#b")
    check(ta.first?.fill?.color == NNColor(css: "green") && ta.first?.stroke?.color == NNColor(css: "blue") && tb.first?.fill?.color == NNColor(css: "green"),
          ":target in a referenced file: the referenced element matches (#a, then #b)")
    check(sprite.targeting("a") !== sprite && sprite.targeting("a") === sprite.targeting("a"), ":target: one styled copy per fragment")
    let plain = NNSVGFile(root: NNSVGXML.parse(##"<svg><style>rect{fill:red}</style><rect id="a"/></svg>"##)!, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
    check(plain.targeting("a") === plain, ":target: a file without :target rules is styled once")
    // wpt-paint-svg-content-11: an image's URL fragment (`<img src="stack.svg#b">`, a background's url()) is its file's
    // :target ("SVG stacks"); a data: URL's `#` is the picture's own text
    check(NNSVG.urlFragment("/stack.svg#b") == "b" && NNSVG.urlFragment("/stack.svg") == nil
          && NNSVG.urlFragment("data:image/svg+xml,<svg fill='#f00'/>") == nil, "image url fragment: #b; none without one or in data:")
    let stack = NNSVGFile(root: spriteRoot, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874), target: NNSVG.urlFragment("/s.svg#b"))
    let stackShapes = shapes(NNSVGBuilder(root: spriteRoot, fonts: nil, style: { stack.style($0) }, restyle: { e, parent, _ in stack.restyle(e, parent: parent) })
        .build(size: CGSize(width: 100, height: 100)).root)
    check(stackShapes.count == 2 && stackShapes[0].fill?.color != NNColor(css: "green") && stackShapes[1].fill?.color == NNColor(css: "green"),
          "image url fragment: the file drawn with #b as its :target")
    // wpt-paint-svg-content-10: CSS mask layers on SVG content (WPT mask-origin-3): the picture over the mask-clip box,
    // laid out against the mask-origin box (default border-box: the stroke box; fill-box; view-box)
    func layerMask(_ style: String) -> NNSVGMask? {
        var found: NNSVGMask?
        func walk(_ n: NNSVGNode) { if let m = n.mask { found = m }; n.children.forEach(walk) }
        walk(drawing("<svg width=\"200\" height=\"100\"><style>rect{mask-image:linear-gradient(black,transparent);\(style)}</style><rect x=\"10\" y=\"20\" width=\"30\" height=\"40\" stroke=\"black\" stroke-width=\"10\"/></svg>", size: CGSize(width: 200, height: 100)))
        return found
    }
    let stroke = layerMask(""), fill = layerMask("mask-origin:fill-box;mask-clip:fill-box"), view = layerMask("mask-clip:view-box")
    check(stroke?.rect == CGRect(x: 5, y: 15, width: 40, height: 50) && stroke?.alpha == true && stroke?.content.picture != nil,
          "css mask layers on svg content: the stroke box by default, got \(String(describing: stroke?.rect))")
    check(fill?.rect == CGRect(x: 10, y: 20, width: 30, height: 40), "css mask layers: mask-clip fill-box, got \(String(describing: fill?.rect))")
    check(view?.rect == CGRect(x: 0, y: 0, width: 200, height: 100), "css mask layers: mask-clip view-box, got \(String(describing: view?.rect))")
    // the gradient fades down the fill box: opaque at its top, clear at its bottom
    if let m = fill, let img = m.content.picture?.image, let data = img.dataProvider?.data, let p = CFDataGetBytePtr(data) {
        let row = img.bytesPerRow, a = { (y: Int) in Int(p[y * row + (img.width / 2) * 4 + 3]) }
        check(a(1) > 240 && a(img.height - 2) < 15, "css mask layers: the gradient's alpha top \(a(1)), bottom \(a(img.height - 2))")
    } else { check(false, "css mask layers: no picture") }
}

// contrarian-review-merge sec (track 6): hostile files (an <img src> of another site's SVG) end, legit large ones keep every
// part (Kotlin twin: android/tests/svg/SvgTests.kt). MAIN: 10 uses of 10 uses 9 deep (10^9 rects) never ended; an SVG
// showing itself overflowed the stack; a blur of σ 1e20 never ended; an infinite filter region (width 1e309) trapped
// (Int(NaN)); an inf colour matrix made a NaN channel that trapped in feComponentTransfer's table; a repeating gradient
// shifted 1e17 periods away spun at k += 1 (3 GB in 45 s); a 4 000 000 × 1 filter region allocated without end
do {
    func built(_ svg: String, size: CGSize = CGSize(width: 200, height: 200), selfShowing: Bool = false, others: [String: String] = [:]) -> (NNSVGDrawing, NNSVGFile) {
        let env = NNStyleEnv(dark: false, width: 402, height: 874)
        let root = NNSVGXML.parse(svg)!
        let file = NNSVGFile(root: root, table: nil, env: env)
        let loaded = others.mapValues { NNSVGFile(root: NNSVGXML.parse($0)!, table: nil, env: env) }
        return (NNSVGBuilder(root: root, fonts: file.fonts(fonts), style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) },
                             lookupFile: selfShowing ? { _, _ in file } : { url, _ in loaded[url] }).build(size: size), file)
    }
    func count(_ n: NNSVGNode) -> Int { 1 + n.children.reduce(0) { $0 + count($1) } }
    let uses = (1...9).map { k in "<g id='a\(k)'>" + String(repeating: "<use href='#a\(k - 1)'/>", count: 10) + "</g>" }.joined()
    let bomb = built("<svg width='200' height='200'><defs><rect id='a0' width='1' height='1'/>\(uses)</defs><use href='#a9'/></svg>").0
    check(count(bomb.root) < 50_000, "a 10^9-instance <use> chain stops at the nested-work budget: \(count(bomb.root)) nodes")
    let mirror = built("<svg width='200' height='200'><image href='self.svg' width='100' height='100'/><image href='self.svg' x='100' width='100' height='100'/></svg>", selfShowing: true).0
    check(count(mirror.root) < 50_000, "an SVG showing itself twice ends: \(count(mirror.root)) nodes")
    // 20 SVG images whose files are still loading, then one that is there: the loaded one is drawn (track 6's Kotlin twin
    // left a depth behind per early return, so past 16 every later SVG image was refused)
    let late = built("<svg width='200' height='200'>" + String(repeating: "<image href='missing.svg' width='1' height='1'/>", count: 20) + "<image href='ok.svg' width='10' height='10'/></svg>",
                     others: ["ok.svg": "<svg width='10' height='10'><rect width='10' height='10'/></svg>"]).0
    check(shapes(late.root).count == 1, "an SVG image after 20 still loading is drawn: \(shapes(late.root).count) shapes")
    for (name, svg) in [
        ("blur σ 1e20", "<filter id='f'><feGaussianBlur stdDeviation='1e20'/></filter><rect width='100' height='100' filter='url(#f)'/>"),
        ("an infinite filter region", "<filter id='f' filterUnits='userSpaceOnUse' x='0' y='0' width='1e309' height='100'><feOffset dx='1'/></filter><rect width='100' height='100' filter='url(#f)'/>"),
        ("a 4 000 000 × 1 filter region", "<filter id='f' filterUnits='userSpaceOnUse' x='0' y='0' width='4000000' height='1'><feGaussianBlur stdDeviation='2'/></filter><rect width='100' height='100' filter='url(#f)'/>"),
        ("a NaN channel into a transfer table", "<filter id='f'><feColorMatrix type='matrix' values='1 0 0 0 0  0 1e39 0 0 0  0 0 1 0 0  0 0 0 1 0'/><feComponentTransfer><feFuncG type='table' tableValues='0 1'/></feComponentTransfer></filter><rect width='100' height='100' fill='red' filter='url(#f)'/>"),
        ("a repeating gradient 1e17 periods away", "<linearGradient id='g' gradientUnits='userSpaceOnUse' x1='0' y1='0' x2='1' y2='0' gradientTransform='translate(-1e17 0)' spreadMethod='repeat'><stop offset='0' stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient><rect width='200' height='200' fill='url(#g)'/>"),
    ] {
        let d = built("<svg width='200' height='200'>\(svg)</svg>").0
        check(NNSVGRenderer().image(d, size: CGSize(width: 200, height: 200), scale: 2) != nil, "\(name): drawn")
    }
    // legit: matplotlib's scatter plot (a <use> of one marker per point, under the axes' clip-path) keeps all 5000 points
    // (track 6's 2000-reference budget dropped 3000), a polyline's 3000 marker-mid vertices keep their markers
    let points = (0..<5000).map { "<use xlink:href='#m0' x='\(57.6 + Double($0 % 100) * 3.5)' y='\(41.5 + Double($0 / 100) * 5.3)' style='fill: #1f77b4; stroke: #1f77b4'/>" }.joined()
    let scatter = built("<svg xmlns:xlink='http://www.w3.org/1999/xlink' width='460.8pt' height='345.6pt' viewBox='0 0 460.8 345.6'><g id='PathCollection_1'><defs><path id='m0' d='M 0 3 C 0.8 3 1.6 2.7 2.1 2.1 C 2.7 1.6 3 0.8 3 0 C 3 -0.8 2.7 -1.6 2.1 -2.1 C 1.6 -2.7 0.8 -3 0 -3 C -0.8 -3 -1.6 -2.7 -2.1 -2.1 C -2.7 -1.6 -3 -0.8 -3 0 C -3 0.8 -2.7 1.6 -2.1 2.1 C -1.6 2.7 -0.8 3 0 3 z' style='stroke: #1f77b4'/></defs><g clip-path='url(#p1)'>\(points)</g></g><defs><clipPath id='p1'><rect x='57.6' y='41.472' width='357.12' height='266.112'/></clipPath></defs></svg>", size: CGSize(width: 614, height: 461)).0
    check(shapes(scatter.root).count == 5000, "matplotlib scatter: 5000 points drawn, got \(shapes(scatter.root).count)")
    // contrarian-review-merge fix (the skeptic's mustFix 2): the flat 20 000 budget cut honest drawings, now it grows 16 per
    // element of the file: 25 000 uses of one marker (MAIN: 20 000 drawn), a 25 000-rect group in <defs> shown by one
    // <use> (19 999), an icon sheet of 416 uses of a 60-path symbol (20 082 pieces of 24 960 drawn)
    let many = built("<svg width='400' height='400'><defs><path id='m0' d='M0 3L3 0L0 -3z'/></defs>" + (0..<25_000).map { "<use href='#m0' x='\($0 % 200)' y='\($0 / 200)'/>" }.joined() + "</svg>").0
    check(shapes(many.root).count == 25_000, "25 000 uses of one marker: got \(shapes(many.root).count)")
    let group = built("<svg width='400' height='400'><defs><g id='all'>" + (0..<25_000).map { "<rect x='\($0 % 200)' y='\($0 / 200)' width='1' height='1'/>" }.joined() + "</g></defs><use href='#all'/></svg>").0
    check(shapes(group.root).count == 25_000, "a 25 000-rect <defs> group shown by one <use>: got \(shapes(group.root).count)")
    let sheet = built("<svg width='400' height='400'><defs><symbol id='s'>" + (0..<60).map { "<path d='M\($0) 0h1v1z'/>" }.joined() + "</symbol></defs>" + (0..<416).map { "<use href='#s' x='\($0 % 20 * 20)' y='\($0 / 20 * 20)'/>" }.joined() + "</svg>").0
    check(shapes(sheet.root).count == 24_960, "an icon sheet, 416 uses of a 60-path symbol: got \(shapes(sheet.root).count)")
    let vertices = (0..<3000).map { "\($0 % 200),\($0 / 20)" }.joined(separator: " ")
    let markers = built("<svg width='200' height='200'><marker id='d' markerWidth='2' markerHeight='2' refX='1' refY='1'><circle cx='1' cy='1' r='1'/></marker><polyline points='\(vertices)' fill='none' stroke='black' marker-mid='url(#d)'/></svg>").0
    let mids = shapes(markers.root).first?.markers.count ?? -1
    check(mids == 2998, "a polyline's 2998 mid markers: got \(mids)")
}

// the filter engine's time (main thread at layout, in CPU time): a Figma card shadow and a glow at 3x, median of 5 (300 and 150 ms before
// the engine's per-pixel allocations and string switches went; the budget leaves room for a loaded machine)
for (name, svg, budget) in [("card shadow", ##"<svg xmlns="http://www.w3.org/2000/svg" width="390" height="240" viewBox="0 0 390 240" fill="none"><g filter="url(#f)"><rect x="15" y="10" width="360" height="200" rx="16" fill="#fff"/></g><defs><filter id="f" x="0" y="0" width="390" height="240" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/><feOffset dy="4"/><feGaussianBlur stdDeviation="8"/><feComposite in2="hardAlpha" operator="out"/><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.15 0"/><feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow"/><feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow" result="shape"/></filter></defs></svg>"##, 120.0), ("glow", ##"<svg xmlns="http://www.w3.org/2000/svg" width="390" height="300" viewBox="0 0 390 300"><defs><filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="20" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs><circle cx="195" cy="150" r="70" fill="#8b5cf6" filter="url(#glow)"/></svg>"##, 80.0)] {
    let root = NNSVGXML.parse(svg)!
    let file = NNSVGFile(root: root, table: nil, env: NNStyleEnv(dark: false, width: 402, height: 874))
    let size = NNSVG.intrinsicSize(root, available: .infinity)
    let d = NNSVGBuilder(root: root, fonts: fonts, style: { file.style($0) }, restyle: { e, parent, _ in file.restyle(e, parent: parent) }).build(size: size)
    // the process's CPU time (every thread), not the wall clock: a starved host deschedules the render, it does not make
    // it do more (merge-check-flakes: 136 ms of wall clock at load 990)
    func cpuMs() -> Double {
        var u = rusage(); getrusage(RUSAGE_SELF, &u)
        return Double(u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1000 + Double(u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1000
    }
    let times = (0..<5).map { _ in
        let t0 = cpuMs()
        _ = NNSVGRenderer().image(d, size: size, scale: 3)
        return cpuMs() - t0
    }.sorted()
    print(String(format: "filter time %@: %.1f ms CPU (median of 5, 3x)", name, times[2]))
    check(times[2] < budget, "filter time \(name): \(Int(times[2])) ms, budget \(Int(budget))")
}
print(failures == 0 ? "SVG: all checks passed (\(files.count) files drawn)" : "SVG: \(failures) failures")
exit(failures == 0 ? 0 : 1)

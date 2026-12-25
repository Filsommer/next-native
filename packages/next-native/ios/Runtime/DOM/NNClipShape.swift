// CSS `clip-path` on a box (Masking 1 §3.1, Shapes 1 §3): a basic shape (`inset()`, `circle()`, `ellipse()`,
// `polygon()`, `rect()`, `xywh()`, `path()`) in a reference box (border-box by default; padding-box, content-box,
// margin-box; fill-box is the content box and stroke-box/view-box the border box of a CSS box), or the reference box
// alone with its rounded corners. The converter writes the value as CSS text with px lengths (props.ts
// clipShapeText); an inline style passes it as written. `url(#id)` is SVG content's (NNSVG). Kotlin twin:
// render/NNClipShape.kt.
import CoreGraphics

enum NNClipShape {
    /// A box's legacy `clip` (NNInlineStyle.legacyClip's text) as a rect() shape: only an absolutely positioned box (`absolute`, `fixed`) is clipped.
    static func legacyClip(_ s: NNComputedStyle) -> String? {
        guard let p = s[.position].keyword, p == "absolute" || p == "fixed", case .keyword(let t) = s[.clip], t.hasPrefix("rect(") else { return nil }
        return t
    }

    /// The box's geometry a shape resolves against: its border-box size, border widths, padding and margins
    /// (top, right, bottom, left) and its fitted corner radii (top-left, top-right, bottom-right, bottom-left).
    struct Box {
        var size: CGSize
        var border: [CGFloat], padding: [CGFloat], margin: [CGFloat]
        var radii: [CGSize]
    }

    private enum Kind {
        case box
        case inset([NNStyleValue], [NNStyleValue]) // t r b l; radii x (tl tr br bl) then y
        case edges(String, [NNStyleValue?], [NNStyleValue]) // rect(t r b l) / xywh(x y w h): `auto` is nil; radii
        case circle(NNStyleValue, NNStyleValue)
        case ellipse(NNStyleValue, NNStyleValue, NNStyleValue)
        case polygon([(NNStyleValue, NNStyleValue)])
        case path(String)
        /// CSS Shapes 2 `shape()`: its commands, resolved against the reference box into path data (`svgPath`)
        case commands([Command])
    }

    /// A `shape()` command (CSS Shapes 2 §3.1.2): its letter (M L H V C Q S T A Z), whether `by` (relative to the current
    /// point), its end point (x, y), its control points (each with what it is relative to: `start`, `end`, `origin`), and
    /// an arc's radii, rotation and flags.
    fileprivate struct Command {
        var op: Character, by = false
        var to: [NNStyleValue] = []
        var controls: [([NNStyleValue], String)] = []
        var radii: [NNStyleValue] = [], rotate = 0.0, large = false, cw = false
    }

    private struct Shape { var kind: Kind, box: String, evenOdd: Bool }

    private static var cache: [String: Shape?] = [:]

    // A wipe can produce a new shape every frame. Bound the cache even when a transition is retargeted.
    private static func cached(_ text: String) -> Shape? {
        if let hit = cache[text] { return hit }
        let shape = parse(text)
        if cache.count >= 256 { cache.removeAll(keepingCapacity: true) }
        cache[text] = shape
        return shape
    }

    /// CSS Shapes 1, interpolation of basic shapes. Keep percentages until paint so a resizing box
    /// uses its current dimensions. The parser expands the four insets and both sets of corner radii.
    static func interpolateInset(_ a: NNStyleValue, _ b: NNStyleValue, _ u: Double) -> NNStyleValue? {
        guard let x = a.keyword.flatMap(cached), let y = b.keyword.flatMap(cached), x.box == y.box,
              case .inset(let from, let r) = x.kind, case .inset(let to, let s) = y.kind else { return nil }
        if u == 0 { return a }
        if u == 1 { return b }
        func parts(_ v: NNStyleValue) -> (Double, Double) {
            switch v {
            case .percent(let q): return (q, 0)
            case .list(let l): return (parts(l[0]).0, l[1].number ?? 0)
            default: return (0, v.number ?? 0)
            }
        }
        func length(_ a: NNStyleValue, _ b: NNStyleValue) -> String {
            let (q, n) = parts(a), (p, m) = parts(b)
            let percent = q + (p - q) * u, px = n + (m - n) * u
            if percent == 0 { return "\(px)px" }
            if px == 0 { return "\(percent)%" }
            return "calc(\(percent)% \(px < 0 ? "-" : "+") \(abs(px))px)"
        }
        let edges = zip(from, to).map(length).joined(separator: " ")
        var round = ""
        if r.contains(where: { $0.number != 0 }) || s.contains(where: { $0.number != 0 }) {
            let values = zip(r, s).map(length)
            round = " round " + values.prefix(4).joined(separator: " ") + " / " + values.suffix(4).joined(separator: " ")
        }
        let box = x.box == "border-box" ? "" : " " + x.box
        return .keyword("inset(\(edges)\(round))\(box)")
    }

    /// The reference box a value names (`border-box` when none), nil when it is no basic shape or box.
    static func referenceBox(_ text: String) -> String? {
        let shape = cached(text)
        return shape?.box
    }

    /// The clip path in the box's own coordinates (its border box at the origin), and whether it fills even-odd. nil:
    /// no basic shape or box (`none`, `url()`, or a value it cannot read: no clip, as an invalid value).
    static func path(_ text: String, _ b: Box) -> (CGPath, evenOdd: Bool)? {
        let shape = cached(text)
        guard let shape else { return nil }
        let w = b.size.width, h = b.size.height
        // the reference box, as insets from the border box (negative outwards)
        let ins: [CGFloat]
        switch shape.box {
        case "padding-box": ins = b.border
        case "content-box", "fill-box": ins = (0..<4).map { b.border[$0] + b.padding[$0] }
        case "margin-box": ins = b.margin.map { -$0 }
        default: ins = [0, 0, 0, 0]
        }
        let ref = CGRect(x: ins[3], y: ins[0], width: max(w - ins[1] - ins[3], 0), height: max(h - ins[0] - ins[2], 0))
        let rw = ref.width, rh = ref.height
        func len(_ v: NNStyleValue, _ base: CGFloat) -> CGFloat {
            switch v {
            case .number(let n): return CGFloat(n)
            case .percent(let p): return CGFloat(p) / 100 * base
            case .list(let parts): return parts.reduce(0) { $0 + len($1, base) }
            default: return 0
            }
        }
        let path = CGMutablePath()
        switch shape.kind {
        case .box:
            // the reference box's corners: the border radii shrunk by the borders (and padding), or grown by the margins
            let radii = NNCorners.inner(b.radii, ins)
            path.addPath(roundedRect(ref, radii.map(\.width), radii.map(\.height)))
        case .inset(let t, let r):
            var top = len(t[0], rh), right = len(t[1], rw), bottom = len(t[2], rh), left = len(t[3], rw)
            // insets adding up to more than the box shrink proportionally (Shapes 1 §3.1)
            if left + right > rw, left + right > 0 { let f = rw / (left + right); left *= f; right *= f }
            if top + bottom > rh, top + bottom > 0 { let f = rh / (top + bottom); top *= f; bottom *= f }
            let rect = CGRect(x: ref.minX + left, y: ref.minY + top, width: max(rw - left - right, 0), height: max(rh - top - bottom, 0))
            path.addPath(roundedRect(rect, r.prefix(4).map { len($0, rw) }, r.suffix(4).map { len($0, rh) }))
        case .edges(let fn, let e, let r):
            var rect: CGRect
            if fn == "xywh" {
                rect = CGRect(x: len(e[0] ?? .number(0), rw), y: len(e[1] ?? .number(0), rh), width: max(len(e[2] ?? .number(0), rw), 0),
                              height: max(len(e[3] ?? .number(0), rh), 0))
            } else { // rect(top right bottom left), each from the top or left edge; auto = the box's own edge
                let top = e[0].map { len($0, rh) } ?? 0, right = e[1].map { len($0, rw) } ?? rw
                let bottom = e[2].map { len($0, rh) } ?? rh, left = e[3].map { len($0, rw) } ?? 0
                rect = CGRect(x: left, y: top, width: max(right - left, 0), height: max(bottom - top, 0))
            }
            rect = rect.offsetBy(dx: ref.minX, dy: ref.minY)
            path.addPath(roundedRect(rect, r.prefix(4).map { len($0, rw) }, r.suffix(4).map { len($0, rh) }))
        case .circle(let radius, let at):
            let c = center(at, ref, len)
            let rr: CGFloat
            switch radius {
            case .keyword("closest-side"): rr = min(abs(c.x - ref.minX), abs(ref.maxX - c.x), abs(c.y - ref.minY), abs(ref.maxY - c.y))
            case .keyword("farthest-side"): rr = max(abs(c.x - ref.minX), abs(ref.maxX - c.x), abs(c.y - ref.minY), abs(ref.maxY - c.y))
            default: rr = len(radius, (rw * rw + rh * rh).squareRoot() / 2.0.squareRoot())
            }
            path.addEllipse(in: CGRect(x: c.x - rr, y: c.y - rr, width: 2 * rr, height: 2 * rr))
        case .ellipse(let rx, let ry, let at):
            let c = center(at, ref, len)
            func radius(_ v: NNStyleValue, _ lo: CGFloat, _ hi: CGFloat, _ base: CGFloat) -> CGFloat {
                switch v {
                case .keyword("closest-side"): return min(abs(lo), abs(hi))
                case .keyword("farthest-side"): return max(abs(lo), abs(hi))
                default: return max(len(v, base), 0)
                }
            }
            let x = radius(rx, c.x - ref.minX, ref.maxX - c.x, rw), y = radius(ry, c.y - ref.minY, ref.maxY - c.y, rh)
            path.addEllipse(in: CGRect(x: c.x - x, y: c.y - y, width: 2 * x, height: 2 * y))
        case .polygon(let points):
            path.addLines(between: points.map { CGPoint(x: ref.minX + len($0.0, rw), y: ref.minY + len($0.1, rh)) })
            path.closeSubpath()
        case .path(let d):
            path.addPath(NNSVGPath.parse(d), transform: CGAffineTransform(translationX: ref.minX, y: ref.minY))
        case .commands(let list):
            path.addPath(NNSVGPath.parse(svgPath(list, rw, rh, len)), transform: CGAffineTransform(translationX: ref.minX, y: ref.minY))
        }
        return (path, shape.evenOdd)
    }

    /// `shape()`'s commands as absolute SVG path data in the reference box's coordinates (percentages of its width or
    /// height; `by` points from the current point; control points from the segment's start, end or the box's origin).
    private static func svgPath(_ list: [Command], _ w: CGFloat, _ h: CGFloat, _ len: (NNStyleValue, CGFloat) -> CGFloat) -> String {
        var cur = CGPoint.zero, start = CGPoint.zero, out: [String] = []
        func pt(_ v: [NNStyleValue]) -> CGPoint { CGPoint(x: v.count > 0 ? len(v[0], w) : 0, y: v.count > 1 ? len(v[1], h) : 0) }
        func n(_ x: CGFloat) -> String { String(format: "%.4f", Double(x)) }
        for c in list {
            var end = pt(c.to)
            switch c.op {
            case "H": end = CGPoint(x: c.by ? cur.x + end.x : end.x, y: cur.y)
            case "V": end = CGPoint(x: cur.x, y: c.by ? cur.y + pt([.number(0)] + c.to).y : pt([.number(0)] + c.to).y)
            case "Z": end = start
            default: if c.by { end = CGPoint(x: cur.x + end.x, y: cur.y + end.y) }
            }
            let controls = c.controls.map { p, from -> CGPoint in
                let d = pt(p)
                let anchor = from == "start" ? cur : from == "end" ? end : from == "origin" ? .zero : (c.by ? cur : .zero)
                return CGPoint(x: anchor.x + d.x, y: anchor.y + d.y)
            }
            switch c.op {
            case "M": out.append("M \(n(end.x)) \(n(end.y))"); start = end
            case "L", "H", "V": out.append("L \(n(end.x)) \(n(end.y))")
            case "C", "Q", "S":
                let letter: Character = c.op == "S" ? (controls.isEmpty ? "T" : "S") : (controls.count == 2 ? "C" : "Q")
                out.append("\(letter) " + (controls.map { "\(n($0.x)) \(n($0.y))" } + ["\(n(end.x)) \(n(end.y))"]).joined(separator: " "))
            case "A":
                // one radius is both, a percentage of the normalized diagonal (CSS Shapes 2 §shape(): `of 10%` on 400 × 300
                // is 10 % of 353.6, a circle; WPT clip-path-shape-011); two are against the width and the height
                let diagonal = ((w * w + h * h) / 2).squareRoot()
                let rx = c.radii.count > 1 ? len(c.radii[0], w) : c.radii.first.map { len($0, diagonal) } ?? 0
                let ry = c.radii.count > 1 ? len(c.radii[1], h) : rx
                out.append("A \(n(abs(rx))) \(n(abs(ry))) \(c.rotate) \(c.large ? 1 : 0) \(c.cw ? 1 : 0) \(n(end.x)) \(n(end.y))")
            default: out.append("Z")
            }
            cur = end
        }
        return out.joined(separator: " ")
    }

    private static func center(_ at: NNStyleValue, _ ref: CGRect, _ len: (NNStyleValue, CGFloat) -> CGFloat) -> CGPoint {
        guard case .list(let xy) = at, xy.count == 2 else { return CGPoint(x: ref.midX, y: ref.midY) }
        return CGPoint(x: ref.minX + len(xy[0], ref.width), y: ref.minY + len(xy[1], ref.height))
    }

    /// A rectangle with elliptical corners (x and y radii per corner, tl tr br bl), scaled down together until
    /// adjacent corners fit (Backgrounds 3 §5.5).
    private static func roundedRect(_ r: CGRect, _ rx: [CGFloat], _ ry: [CGFloat]) -> CGPath {
        let x = rx.map { max($0, 0) }, y = ry.map { max($0, 0) }
        guard x.contains(where: { $0 > 0 }) && y.contains(where: { $0 > 0 }) else { return CGPath(rect: r, transform: nil) }
        let f = [(r.width, x[0] + x[1]), (r.width, x[2] + x[3]), (r.height, y[0] + y[3]), (r.height, y[1] + y[2])]
            .reduce(CGFloat(1)) { $1.1 > 0 ? min($0, $1.0 / $1.1) : $0 }
        return NNCorners.elliptical(x.map { $0 * f }, y.map { $0 * f }, in: r)
    }

    // MARK: parsing

    private static let boxes: Set<String> = ["border-box", "padding-box", "content-box", "margin-box", "fill-box", "stroke-box", "view-box"]

    private static func parse(_ text: String) -> Shape? {
        let groups = NNCSSText.tokenize(text)
        guard groups.count == 1, let tokens = groups.first, !tokens.isEmpty, tokens.count <= 2 else { return nil }
        var box = "border-box", kind: Kind?, evenOdd = false
        for t in tokens {
            switch t {
            case .ident(let w) where boxes.contains(w.lowercased()): box = w.lowercased()
            case .function(let name, let args) where kind == nil:
                guard let k = shape(name.lowercased(), args, &evenOdd) else { return nil }
                kind = k
            default: return nil
            }
        }
        return Shape(kind: kind ?? .box, box: box, evenOdd: evenOdd)
    }

    private static func shape(_ name: String, _ args: [[NNCSSText.Token]], _ evenOdd: inout Bool) -> Kind? {
        func length(_ t: NNCSSText.Token) -> NNStyleValue? { NNCSSText.length(t) }
        /// `<length-percentage>{1,4} [round <border-radius>]`: the four values (CSS side order) and radii (x ×4, y ×4).
        func boxArgs(_ a: [NNCSSText.Token], allowAuto: Bool) -> ([NNStyleValue?], [NNStyleValue])? {
            let split = a.firstIndex(of: .ident("round")) ?? a.endIndex
            var v: [NNStyleValue?] = []
            for t in a[..<split] {
                if allowAuto, t == .ident("auto") { v.append(nil); continue }
                guard let l = length(t) else { return nil }
                v.append(l)
            }
            guard (1...4).contains(v.count) else { return nil }
            var radii = [NNStyleValue](repeating: .number(0), count: 8)
            if split < a.endIndex {
                let rest = Array(a[a.index(after: split)...])
                let slash = rest.firstIndex(of: .op("/"))
                func four(_ ts: ArraySlice<NNCSSText.Token>) -> [NNStyleValue]? {
                    let l = ts.compactMap(length)
                    guard l.count == ts.count, (1...4).contains(l.count) else { return nil }
                    return NNInlineStyle.sides(l)
                }
                guard let x = four(rest[..<(slash ?? rest.endIndex)]) else { return nil }
                let y = slash.map { four(rest[rest.index(after: $0)...]) } ?? x
                guard let y else { return nil }
                radii = x + y
            }
            return (NNInlineStyle.sides(v), radii)
        }
        func at(_ a: ArraySlice<NNCSSText.Token>) -> NNStyleValue? {
            guard let i = a.firstIndex(of: .ident("at")) else { return a.isEmpty ? .list([.percent(50), .percent(50)]) : nil }
            return NNCSSText.position(Array(a[a.index(after: i)...]))
        }
        func radius(_ t: NNCSSText.Token) -> NNStyleValue? {
            if case .ident(let w) = t, w == "closest-side" || w == "farthest-side" { return .keyword(w) }
            return length(t)
        }
        let first = args.first ?? []
        switch name {
        case "inset":
            guard args.count == 1, let (v, r) = boxArgs(first, allowAuto: false) else { return nil }
            return .inset(v.map { $0 ?? .number(0) }, r)
        case "rect", "xywh":
            guard args.count == 1, let (v, r) = boxArgs(first, allowAuto: name == "rect") else { return nil }
            guard first.prefix(while: { $0 != .ident("round") }).count == 4 else { return nil }
            return .edges(name, v, r)
        case "circle":
            guard args.count <= 1 else { return nil }
            let atIndex = first.firstIndex(of: .ident("at")) ?? first.endIndex
            let head = first[..<atIndex]
            guard head.count <= 1, let pos = at(first[atIndex...]) else { return nil }
            guard let r = head.first.map(radius) ?? .keyword("closest-side") else { return nil }
            return .circle(r, pos)
        case "ellipse":
            guard args.count <= 1 else { return nil }
            let atIndex = first.firstIndex(of: .ident("at")) ?? first.endIndex
            let head = first[..<atIndex]
            guard head.isEmpty || head.count == 2, let pos = at(first[atIndex...]) else { return nil }
            let rs = head.compactMap(radius)
            guard rs.count == head.count else { return nil }
            return .ellipse(rs.first ?? .keyword("closest-side"), rs.last ?? .keyword("closest-side"), pos)
        case "polygon":
            var groups = args[...]
            if let g = groups.first, g.count == 1, case .ident(let rule) = g[0], rule == "evenodd" || rule == "nonzero" {
                evenOdd = rule == "evenodd"
                groups = groups.dropFirst()
            }
            var points: [(NNStyleValue, NNStyleValue)] = []
            for g in groups {
                guard g.count == 2, let x = length(g[0]), let y = length(g[1]) else { return nil }
                points.append((x, y))
            }
            return points.isEmpty ? nil : .polygon(points)
        case "shape":
            var groups = args[...]
            guard var head = groups.first else { return nil }
            if case .ident(let rule)? = head.first, rule == "evenodd" || rule == "nonzero" { evenOdd = rule == "evenodd"; head.removeFirst() }
            guard head.first == .ident("from"), head.count >= 2 else { return nil }
            func pos(_ t: ArraySlice<NNCSSText.Token>) -> [NNStyleValue]? {
                let p = NNCSSText.position(Array(t)).list
                return t.isEmpty || t.count > 2 ? nil : p
            }
            func pair(_ t: ArraySlice<NNCSSText.Token>) -> [NNStyleValue]? {
                let l = t.compactMap(length)
                return t.count == 2 && l.count == 2 ? l : nil
            }
            guard let from = pos(head.dropFirst()) else { return nil }
            var list = [Command(op: "M", to: from)]
            groups = groups.dropFirst()
            for g in groups {
                guard case .ident(let verb)? = g.first else { return nil }
                if verb == "close" { guard g.count == 1 else { return nil }; list.append(Command(op: "Z")); continue }
                guard g.count >= 3, case .ident(let mode) = g[1], mode == "to" || mode == "by" else { return nil }
                let by = mode == "by", rest = g[2...]
                func point(_ t: ArraySlice<NNCSSText.Token>) -> [NNStyleValue]? { by ? pair(t) : pos(t) }
                switch verb {
                case "line", "move":
                    guard let p = point(rest) else { return nil }
                    list.append(Command(op: verb == "line" ? "L" : "M", by: by, to: p))
                case "hline", "vline":
                    guard rest.count == 1 else { return nil }
                    var v = length(rest[rest.startIndex])
                    if v == nil, case .ident(let k) = rest[rest.startIndex], !by { // `hline to right`, `vline to center`
                        v = ["left": .percent(0), "top": .percent(0), "center": .percent(50), "right": .percent(100), "bottom": .percent(100)][k]
                    }
                    guard let v else { return nil }
                    list.append(Command(op: verb == "hline" ? "H" : "V", by: by, to: [v]))
                case "curve", "smooth":
                    let with = rest.firstIndex(of: .ident("with")) ?? rest.endIndex
                    guard let p = point(rest[..<with]) else { return nil }
                    var cmd = Command(op: verb == "curve" ? "C" : "S", by: by, to: p)
                    if with < rest.endIndex {
                        let tail = rest[rest.index(after: with)...]
                        for part in tail.split(separator: .op("/")) {
                            var t = part, anchor = ""
                            if let f = t.firstIndex(of: .ident("from")), case .ident(let a)? = t.last, ["start", "end", "origin"].contains(a) {
                                anchor = a; t = t[..<f]
                            }
                            guard let c = by || !anchor.isEmpty ? pair(t) ?? pos(t) : pos(t) else { return nil }
                            cmd.controls.append((c, anchor))
                        }
                    }
                    guard verb == "curve" ? (1...2).contains(cmd.controls.count) : cmd.controls.count <= 1 else { return nil }
                    list.append(cmd)
                case "arc":
                    guard let of = rest.firstIndex(of: .ident("of")), let p = point(rest[..<of]) else { return nil }
                    var cmd = Command(op: "A", by: by, to: p)
                    var i = rest.index(after: of)
                    while i < rest.endIndex, let l = length(rest[i]) { cmd.radii.append(l); i += 1 }
                    guard (1...2).contains(cmd.radii.count) else { return nil }
                    while i < rest.endIndex {
                        switch rest[i] {
                        case .ident("cw"): cmd.cw = true
                        case .ident("ccw"): cmd.cw = false
                        case .ident("large"): cmd.large = true
                        case .ident("small"): cmd.large = false
                        case .ident("rotate"):
                            i += 1
                            guard i < rest.endIndex, let a = NNCSSText.angle(rest[i]) else { return nil }
                            cmd.rotate = a
                        default: return nil
                        }
                        i += 1
                    }
                    list.append(cmd)
                default: return nil
                }
            }
            return .commands(list)
        case "path":
            var groups = args[...]
            if let g = groups.first, g.count == 1, case .ident(let rule) = g[0], rule == "evenodd" || rule == "nonzero" {
                evenOdd = rule == "evenodd"
                groups = groups.dropFirst()
            }
            guard groups.count == 1, groups.first?.count == 1, case .string(let d)? = groups.first?.first else { return nil }
            return .path(d)
        default:
            return nil
        }
    }
}

// Border and outline styles side by side (CSS Backgrounds 3 §4.3, CSS UI 4 §5.3): each side is drawn in its own
// region (the trapezoid from the outer corners towards the middle, so the corners join diagonally) as bands across its
// width: `solid` one band, `double` the outer and inner thirds, `groove`/`ridge` two halves shaded like `inset`/
// `outset`, which darken the top and left sides (or the bottom and right ones) and lighten the others as Chrome does
// (Blink's CalculateBorderStyleColor, Color::Dark/Light), `dashed`/`dotted` a dashed stroke along the side's middle line.
// Shared by NNBoxView's borders and outline. Kotlin twin: render/NNBorders.kt.
import UIKit

enum NNBorders {
    /// A band of one side: from `from` to `to` (fractions of the side's width, 0 = the outer edge), filled, or stroked
    /// along its middle with a dash pattern (`dashed`, `dotted`).
    struct Band { var from: CGFloat, to: CGFloat, color: NNColor, dash: String? }

    static func bands(style: String, side: Int, width: CGFloat, color: NNColor) -> [Band] {
        switch style {
        case "double" where width >= 3: // whole-pixel stripes as Chrome's: an 8 px border is 3 + 2 + 3
            let t = (width / 3).rounded() / width
            return [Band(from: 0, to: t, color: color, dash: nil), Band(from: 1 - t, to: 1, color: color, dash: nil)]
        case "groove", "ridge":
            let outer = style == "groove" ? "inset" : "outset", inner = style == "groove" ? "outset" : "inset"
            return [Band(from: 0, to: 0.5, color: shade(color, side: side, style: outer), dash: nil),
                    Band(from: 0.5, to: 1, color: shade(color, side: side, style: inner), dash: nil)]
        case "inset", "outset": return [Band(from: 0, to: 1, color: shade(color, side: side, style: style), dash: nil)]
        case "dashed", "dotted": return [Band(from: 0, to: 1, color: color, dash: style)]
        default: return [Band(from: 0, to: 1, color: color, dash: nil)] // solid, double thinner than 3 px
        }
    }

    /// `inset`/`outset` shading: the top and left sides of an inset border are darker, the others lighter (reversed for
    /// outset), as Blink's CalculateBorderStyleColor (Chrome 158, measured: cases/dark-outset.html): a colour too dark to
    /// darken (relative luminance at most #202020's) is lightened first, that is the dark side and it lightened again the
    /// light one (black: 84 / 168, #400000: 148 / 233); a colour near white keeps its value on the light side.
    static func shade(_ c: NNColor, side: Int, style: String) -> NNColor {
        let darken = (side == 0 || side == 3) == (style == "inset")
        if luminance(c) <= 0.014443844 { // (each step truncated to 8 bits, as Blink's Color: #400000 148 then 233)
            func q(_ c: NNColor) -> NNColor { var o = c; o.r = (c.r * 255.999).rounded(.down) / 255; o.g = (c.g * 255.999).rounded(.down) / 255; o.b = (c.b * 255.999).rounded(.down) / 255; return o }
            let base = q(light(c)); return darken ? base : q(light(base))
        }
        var out = c
        if darken {
            if c.r == 1, c.g == 1, c.b == 1 { out.r = 171 / 255; out.g = out.r; out.b = out.r; return out }
            let v = max(c.r, c.g, c.b), k = v == 0 ? 0 : max(0, (v - 0.33) / v)
            out.r *= k; out.g *= k; out.b *= k
            return out
        }
        let dr = (c.r - 1) * 255, dg = (c.g - 1) * 255, db = (c.b - 1) * 255
        guard dr * dr + dg * dg + db * db > 3 * 20 * 20 else { return c } // near white: kept
        return light(c)
    }

    /// Blink's Color::Light: each channel scaled so the largest gains 0.33 (black: 84 gray).
    private static func light(_ c: NNColor) -> NNColor {
        var out = c
        let v = max(c.r, c.g, c.b)
        if v == 0 { out.r = 84 / 255; out.g = out.r; out.b = out.r; return out }
        let k = min(1, v + 0.33) / v
        out.r *= k; out.g *= k; out.b *= k
        return out
    }

    /// Relative luminance (sRGB channels linearized; Blink's Color::GetLuminance).
    private static func luminance(_ c: NNColor) -> Double {
        func lin(_ x: Double) -> Double { x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
    }

    /// Blink's dash and gap for a dashed border `w` wide (StyledStrokeData's DashLengthRatio / DashGapRatio), the
    /// threshold on the width in CSS px, as the WPT oracle (Chrome's DSF emulation) draws it; Chrome on a real display
    /// (and Android, in device px) applies it in device px (kept for the
    /// measure, a call for the user).
    static func dash(_ w: CGFloat) -> (dash: CGFloat, gap: CGFloat) { (w * (w >= 3 ? 2 : 3), w * (w >= 3 ? 1 : 2)) }

    /// Blink's dash pattern for a straight dashed side `length` long (StyledStrokeData's DashEffectFromStrokeStyle, an
    /// open path): solid when two dashes do not fit, two dashes scaled to fit, else the dash count whose gap is
    /// closest to the nominal one (SelectBestDashGap), full dashes at both ends.
    static func dashPattern(length: CGFloat, width: CGFloat) -> [CGFloat]? {
        let d = dash(width)
        if length <= d.dash * 2 { return nil }
        let two = 2 * d.dash + d.gap
        if length <= two { return [d.dash * length / two, d.gap * length / two] }
        let fewer = ((length + d.gap) / (d.dash + d.gap)).rounded(.down), more = fewer + 1
        let fewerGap = (length - fewer * d.dash) / (fewer - 1), moreGap = (length - more * d.dash) / (more - 1)
        return [d.dash, moreGap <= 0 || abs(fewerGap - d.gap) < abs(moreGap - d.gap) ? fewerGap : moreGap]
    }

    /// Whether the four sides are drawn as one ring: same color and an unshaded style, and the same width unless solid
    /// (a solid ring takes each side's width; double thirds and dashes are per width).
    static func alike(widths: [CGFloat], styles: [String], colors: [NNColor?]) -> Bool {
        Set(styles).count == 1 && Set(colors).count == 1 && ["solid", "double", "dashed", "dotted"].contains(styles[0])
            && (styles[0] == "solid" || Set(widths).count == 1)
    }

    /// Whether a side of `style` paints all of its region (bands across its whole width; Blink's
    /// BorderStyleFillsBorderArea, double drawn solid under 3 px): a side drawn before it runs into their shared corner
    /// unmitered and only this side's antialiased diagonal is drawn there, over it (Blink's BoxBorderPainter:
    /// WillOverdraw → kNoMiter). Two mitered sides each cover a joint pixel in part and let the background show through
    /// (up to a quarter of it: hairline seams along the diagonal).
    static func fillsRegion(_ style: String, width: CGFloat) -> Bool {
        ["solid", "inset", "outset", "groove", "ridge"].contains(style) || (style == "double" && width < 3)
    }

    /// The layers of the sides with a width and a visible color (colors through `matrix`), laid out by `layout`: one for
    /// all four when they are `alike` (no joints), else one per side in its own region, in Blink's order
    /// (BoxBorderPainter's ComplexBorderInfo / PaintOpacityGroup): by alpha, then top, right, bottom, left. Sides of one
    /// alpha form a group, drawn opaque in a container layer at that alpha (`group`, nested: each container's opacity
    /// relative to the one around it) when the group has adjacent sides or a less opaque group under it, so translucent
    /// sides overlap at their joints in one layer instead of seaming; opaque borders keep the order and take no
    /// container. A side runs unmitered into a corner whose other side is drawn later and `fillsRegion`. Bands are
    /// sublayers; a dashed or dotted band has one per side (its pattern fits that side). Kotlin: NNBorders.draw.
    static func layers(widths: [CGFloat], styles: [String], colors: [NNColor?], matrix: NNColorMatrix) -> [CAShapeLayer] {
        let alike = Self.alike(widths: widths, styles: styles, colors: colors)
        let shown = colors.map { $0.map(matrix.apply) }
        // side `i`'s layer (`sides`: the four alike ones), its colours at `alpha` (nil: their own), `join`: unmitered at
        // its first corner (shared with side i + 3) and its second (side i + 1)
        func sideLayer(_ name: String, _ i: Int, sides: [Int], alpha: Double?, join: [Bool]?) -> CAShapeLayer {
            let side = CAShapeLayer()
            side.name = name
            if let join {
                side.mask = CAShapeLayer()
                side.setValue(join, forKey: "nnJoin")
            }
            for b in bands(style: styles[i], side: i, width: widths[i], color: colors[i]!) {
                var c = matrix.apply(b.color)
                if let alpha { c.a = alpha }
                // four alike straight dashed (dotted) sides stroke corner to corner, so each corner square is painted
                // twice: a translucent colour is stroked opaque and the group takes its alpha (Chrome paints each corner
                // once; layout draws the rounded case once along the middle line, unaffected)
                if alike, b.dash != nil, c.a < 1 { side.opacity = Float(c.a); side.allowsGroupOpacity = true; c.a = 1 }
                let cg = c.uiColor.cgColor
                for s in b.dash == nil ? [i] : sides {
                    let l = CAShapeLayer()
                    if let dash = b.dash {
                        l.fillColor = nil
                        l.strokeColor = cg
                        l.lineWidth = widths[s]
                        l.lineCap = dash == "dotted" ? .round : .butt
                        l.setValue(dash, forKey: "nnDash")
                        l.setValue(s, forKey: "nnSide")
                    } else {
                        l.fillColor = cg // non-zero: `layout`'s ring reverses its inner edge
                    }
                    l.setValue([b.from, b.to], forKey: "nnBand")
                    side.addSublayer(l)
                }
            }
            return side
        }
        if alike { // one ring: drawn if any side has a width (WPT contain-inline-size-grid's 0 50px)
            let i = (0..<4).first { widths[$0] > 0 } ?? 0
            guard widths[i] > 0, colors[i] != nil, (shown[i]?.a ?? 0) > 0 else { return [] }
            return [sideLayer("all", i, sides: [0, 1, 2, 3], alpha: nil, join: nil)]
        }
        let visible = (0..<4).filter { widths[$0] > 0 && (shown[$0]?.a ?? 0) > 0 }
        let order = visible.sorted { (shown[$0]!.a, $0) < (shown[$1]!.a, $1) }
        var groups: [[Int]] = []
        for i in order { if let last = groups.last, shown[last[0]]!.a == shown[i]!.a { groups[groups.count - 1].append(i) } else { groups.append([i]) } }
        var done = Set<Int>()
        func fills(_ j: Int) -> Bool { visible.contains(j) && !done.contains(j) && fillsRegion(styles[j], width: widths[j]) }
        func group(_ k: Int, _ effective: Double) -> [CAShapeLayer] { // k: from the most opaque group down
            guard k >= 0 else { return [] }
            let g = groups[k], a = shown[g[0]]!.a
            let adjacent = g.contains { g.contains(($0 + 1) % 4) || g.contains(($0 + 3) % 4) }
            let contained = a < 1 && (adjacent || k > 0)
            var out = group(k - 1, contained ? a : effective)
            for i in g {
                out.append(sideLayer("\(i)", i, sides: [i], alpha: contained ? 1 : a / effective, join: [fills((i + 3) % 4), fills((i + 1) % 4)]))
                done.insert(i)
            }
            guard contained else { return out }
            let container = CAShapeLayer()
            container.name = "group"
            container.opacity = Float(a / effective)
            container.allowsGroupOpacity = true
            for l in out { container.addSublayer(l) }
            return [container]
        }
        return group(groups.count - 1, 1)
    }

    /// Lays the side layers out over `rect` (the border box, or the outline's outer edge) with the side widths and the
    /// outer corner radii, in the layers' own coordinates (`frame` is where they sit in the view).
    /// `contour`: the edge `f` of the way across for shaped corners (NNCornerShape), in the layers' coordinates.
    /// `dashScale`: dashes of a border that many times as wide (a collapsed table border's half: the whole border's,
    /// as Blink paints it once at its full width). `scale`: device px per CSS px (a rounded corner's join sliver).
    static func layout(_ sides: [CAShapeLayer], frame: CGRect, rect: CGRect, widths w: [CGFloat], radii: [CGSize],
                       contour: ((CGFloat) -> CGPath)? = nil, dashScale: CGFloat = 1, scale: CGFloat) {
        // the edge `f` of the way across every side (0 outer, 1 inner) with its corner radii
        func edge(_ f: CGFloat) -> CGPath {
            if let contour { return contour(f) }
            let r = CGRect(x: rect.minX + w[3] * f, y: rect.minY + w[0] * f, width: max(rect.width - (w[1] + w[3]) * f, 0),
                           height: max(rect.height - (w[0] + w[2]) * f, 0))
            return NNCorners.path(NNCorners.inner(radii, w, f), in: r)
        }
        var edges: [CGFloat: CGPath] = [:]
        func cached(_ f: CGFloat) -> CGPath { if let p = edges[f] { return p }; let p = edge(f); edges[f] = p; return p }
        let rounded = radii.contains { $0.width > 0 } || contour != nil
        // the band between edges a (outer) and b: the outer edge forward and the inner one reversed, filled non-zero.
        // Where the two coincide (a side of no width: `border-width: 0 0 5px 0`, Tailwind's `border-b`, with square or
        // rounded corners) their coverage cancels exactly; filled even-odd, two same-way edges' coverage summed to a
        // whole dark device row under Core Animation's rasterizer (WPT slice-inline-fragmentation-001's reference;
        //). Kotlin's ring is a Path.op difference, without coincident edges.
        func ring(_ a: CGFloat, _ b: CGFloat) -> CGPath {
            let p = CGMutablePath()
            p.addPath(cached(a))
            p.addPath(UIBezierPath(cgPath: cached(b)).reversing().cgPath)
            return p
        }
        // side regions: bounded by the lines from each outer corner through the inner corner (Chrome's joins). They stop
        // at the inner corner, or on a rounded corner just past its inner curve (the ring there lies beyond the inner
        // corner), and never past the box's middle (borders that do not fit, large curves): a thick left border beside
        // a thick top one keeps its full width below the join (WPT border-radius-greater-than-width; a 50 px top border
        // on an empty 50 px block reaches its bottom: margin-collapse-110)
        let fits = w[0] + w[2] <= rect.height && w[1] + w[3] <= rect.width
        let inner = rounded ? NNCorners.inner(radii, w) : nil
        func toward(_ corner: CGPoint, _ dx: CGFloat, _ dy: CGFloat, _ i: Int) -> CGPoint {
            let middle = min(dx == 0 ? .infinity : rect.width / 2 / abs(dx), dy == 0 ? .infinity : rect.height / 2 / abs(dy))
            var t = middle
            if fits, contour == nil { // the inner corner, or just past the inner curve's box but not past the middle
                t = 1
                if let inner {
                    if dx != 0 { t = max(t, (abs(dx) + inner[i].width) / abs(dx)) }
                    if dy != 0 { t = max(t, (abs(dy) + inner[i].height) / abs(dy)) }
                    t = max(1, min(t, middle))
                }
            }
            return t.isFinite ? CGPoint(x: corner.x + dx * t, y: corner.y + dy * t) : CGPoint(x: rect.midX, y: rect.midY)
        }
        let tl = CGPoint(x: rect.minX, y: rect.minY), tr = CGPoint(x: rect.maxX, y: rect.minY)
        let br = CGPoint(x: rect.maxX, y: rect.maxY), bl = CGPoint(x: rect.minX, y: rect.maxY)
        let ptl = toward(tl, w[3], w[0], 0), ptr = toward(tr, -w[1], w[0], 1), pbr = toward(br, -w[1], -w[2], 2), pbl = toward(bl, w[3], -w[2], 3)
        let regions = [[tl, tr, ptr, ptl], [tr, br, pbr, ptr], [br, bl, pbl, pbr], [bl, tl, ptl, pbl]]
        // a region [c1, c2, p2, p1] unmitered at a corner: at a square corner it takes in the adjacent side's part of the
        // corner, out to the point on that side's outer edge level with the join point; at a rounded one only a sliver
        // past the join line (the later side's antialiased diagonal lies over it, no seam), a device px wide at the outer
        // corner and half of one at the join point: the whole part would show under the later side's antialiased outer
        // curve (a full px under its inner one), where Chrome has none of this side (a red top under a blue left's curve:
        // 144 px off Chrome's 3x rendering by > 24, mitered 16)
        func corners(_ i: Int, _ r: [CGPoint], _ join: [Bool]) -> [CGPoint] {
            func out(_ c: CGPoint, _ p: CGPoint) -> CGPoint { i % 2 == 0 ? CGPoint(x: c.x, y: p.y) : CGPoint(x: p.x, y: c.y) }
            func rounds(_ k: Int) -> Bool { radii[k].width > 0 || radii[k].height > 0 }
            // the join line c → p moved off itself away from the region's other corner o: a device px at c, half at p
            func sliver(_ c: CGPoint, _ p: CGPoint, _ o: CGPoint) -> [CGPoint] {
                let dx = p.x - c.x, dy = p.y - c.y, len = max(hypot(dx, dy), 0.001)
                var n = CGPoint(x: -dy / len / scale, y: dx / len / scale)
                if n.x * (o.x - c.x) + n.y * (o.y - c.y) > 0 { n = CGPoint(x: -n.x, y: -n.y) }
                return [CGPoint(x: c.x + n.x, y: c.y + n.y), CGPoint(x: p.x + n.x / 2, y: p.y + n.y / 2)]
            }
            let a = join[0] && rounds(i) ? sliver(r[0], r[3], r[1]) : nil, b = join[1] && rounds((i + 1) % 4) ? sliver(r[1], r[2], r[0]) : nil
            let first = !join[0] ? [] : a.map { [$0[0]] } ?? [out(r[0], r[3])]
            let second = !join[1] ? [] : b ?? [out(r[1], r[2])]
            return first + [r[0], r[1]] + second + [r[2], r[3]] + (a.map { [$0[1]] } ?? [])
        }
        // a side's middle line from corner to corner (straight sides)
        let lines = [(CGPoint(x: rect.minX, y: rect.minY + w[0] / 2), CGPoint(x: rect.maxX, y: rect.minY + w[0] / 2)),
                     (CGPoint(x: rect.maxX - w[1] / 2, y: rect.minY), CGPoint(x: rect.maxX - w[1] / 2, y: rect.maxY)),
                     (CGPoint(x: rect.maxX, y: rect.maxY - w[2] / 2), CGPoint(x: rect.minX, y: rect.maxY - w[2] / 2)),
                     (CGPoint(x: rect.minX + w[3] / 2, y: rect.maxY), CGPoint(x: rect.minX + w[3] / 2, y: rect.minY))]
        let local = CGRect(origin: .zero, size: frame.size)
        for side in sides {
            side.frame = frame
            if side.name == "group" { // a translucent group's container (`layers`): its sides in its own coordinates
                layout(side.sublayers?.compactMap { $0 as? CAShapeLayer } ?? [], frame: local, rect: rect, widths: w, radii: radii,
                       contour: contour, dashScale: dashScale, scale: scale)
                continue
            }
            if let mask = side.mask as? CAShapeLayer, let i = Int(side.name ?? "") {
                // the side's region (a dashed stroke never reaches past it): not intersected with the ring, as the bands
                // are rings already (a dashed band strokes the ring's middle line) and CGPath's boolean ops drop corners
                // where edges coincide (a lone border-left came out a triangle: WPT replaced-element-031; a square inner
                // edge next to a rounded corner cut a thick border in half)
                let region = CGMutablePath()
                region.addLines(between: corners(i, regions[i], side.value(forKey: "nnJoin") as? [Bool] ?? [false, false]))
                region.closeSubpath()
                mask.frame = local
                mask.path = region
            }
            for case let band as CAShapeLayer in side.sublayers ?? [] {
                guard let f = band.value(forKey: "nnBand") as? [CGFloat], f.count == 2 else { continue }
                band.frame = local
                guard let dash = band.value(forKey: "nnDash") as? String, let s = band.value(forKey: "nnSide") as? Int else {
                    band.path = ring(f[0], f[1])
                    continue
                }
                let width = w[s]
                if rounded { // along the rounded middle line, once (the other sides' layers draw nothing)
                    band.path = s == Int(side.name ?? "") || (side.name == "all" && s == 0) ? cached((f[0] + f[1]) / 2) : nil
                    let d = Self.dash(width * dashScale)
                    band.lineDashPattern = dash == "dotted" ? [0, NSNumber(value: Double(width * 2))] : [NSNumber(value: Double(d.dash)), NSNumber(value: Double(d.gap))]
                    continue
                }
                // straight: full dashes (dots) at both corners, the gaps evened out (Blink)
                var (a, b) = lines[s]
                let length = hypot(b.x - a.x, b.y - a.y)
                var pattern: [CGFloat]?
                if dash == "dotted" {
                    let n = max(1, Int(((length - width) / (2 * width)).rounded()) + 1)
                    let ux = (b.x - a.x) / max(length, 1), uy = (b.y - a.y) / max(length, 1)
                    // (the line ends a hair past its last dot: n - 1 gaps of a rounded quotient overshoot it by float error
                    // and the dash pattern dropped that dot, so a side's dots started a period late at its far corner)
                    a = CGPoint(x: a.x + ux * width / 2, y: a.y + uy * width / 2); b = CGPoint(x: b.x - ux * (width / 2 - 0.01), y: b.y - uy * (width / 2 - 0.01))
                    pattern = n > 1 ? [0, (length - width) / CGFloat(n - 1)] : [0, length * 2]
                } else {
                    pattern = Self.dashPattern(length: length, width: width * dashScale)
                }
                let p = CGMutablePath()
                p.addLines(between: [a, b])
                band.path = p
                band.lineDashPattern = pattern?.map { NSNumber(value: Double($0)) }
            }
        }
    }
}

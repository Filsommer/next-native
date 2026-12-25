// SVG filter effects (Filter Effects 1 §9–15) for the SVG engine: a node's `filter` (url(#id) references to <filter>
// elements, and CSS filter functions as their equivalent primitives, §12) as filter graphs, run on premultiplied RGBA
// float pixels over the user-space region they cover. NNSVGBuilder builds them (DOM/NNSVG.swift), NNSVGRenderer draws a
// filtered node offscreen and runs them (DOM/NNSVGRender.swift). The Kotlin twin is android/…/render/NNSVGFilter.kt.
//
// Primitives: feFlood, feOffset, feGaussianBlur (a true Gaussian below σ = 2 px, the three box blurs of §15.17 above),
// feColorMatrix, feComponentTransfer, feComposite, feBlend (the separable modes), feMerge, feDropShadow, feImage (an
// element of the document, an image), feTurbulence (§15.20's reference code), feMorphology, feConvolveMatrix,
// feDisplacementMap, feTile, feDiffuseLighting and feSpecularLighting (distant, point and spot lights); inputs
// SourceGraphic, SourceAlpha, named results, the previous result; filterUnits, primitiveUnits, the filter region and
// primitive subregions; color-interpolation-filters (linearRGB by default). Any other primitive passes its input through.
// Kernels and lights work in the grid's pixels (Chrome's device pixels), feConvolveMatrix's kernel one user unit apart.

import CoreGraphics
import Foundation

/// One filter graph, in the filtered node's user space.
final class NNSVGFilter {
    /// The filter region: nothing outside it is drawn (empty: the element is not drawn).
    var region: CGRect = .zero
    var primitives: [NNSVGFilterPrimitive] = []
}

final class NNSVGFilterPrimitive {
    let kind: String
    /// `in`, `in2` (feMergeNode's: `inputs`); nil: the previous result (SourceGraphic for the first).
    var input: String?, input2: String?
    var inputs: [String?] = []
    var result: String?
    var subregion: CGRect = .zero
    /// color-interpolation-filters: linearRGB (true) or sRGB.
    var linear = true
    /// The mode: feColorMatrix's type, feComposite's operator, feBlend's mode.
    var mode = ""
    /// Numbers in user units: feOffset dx dy; feGaussianBlur σx σy; feDropShadow dx dy σx σy; feColorMatrix's values;
    /// feComposite k1…k4.
    var values: [CGFloat] = []
    /// feFlood's and feDropShadow's color (flood-opacity folded in).
    var color = NNColor.black
    /// feComponentTransfer: R, G, B, A functions (type, values: tableValues or slope intercept amplitude exponent offset).
    var functions: [(type: String, values: [CGFloat])] = []
    /// feImage: the element drawn, in the filtered node's user space.
    var image: NNSVGNode?
    /// feConvolveMatrix: orderX, orderY, targetX, targetY, divisor, bias, preserveAlpha (0/1); its kernel in `values`.
    /// feTurbulence: baseFrequencyX, Y, numOctaves, seed, stitchTiles (0/1) in `values`, its type in `mode`.
    var params: [CGFloat] = []
    /// The lighting filters' light source (feDistantLight: azimuth, elevation in degrees; fePointLight: x, y, z;
    /// feSpotLight: x, y, z, pointsAtX, Y, Z, specularExponent, limitingConeAngle or NaN), in user space.
    var light: (kind: String, values: [CGFloat])?
    /// Its own color comes from currentcolor (Filter Effects 1 §6): its result is tainted.
    var tainted = false

    init(_ kind: String) { self.kind = kind }
}

/// Premultiplied RGBA floats, row 0 at the top of the grid; `linear`: in linearRGB.
struct NNSVGFilterImage {
    let w: Int, h: Int
    var px: [Float]
    var linear = false

    init(w: Int, h: Int, linear: Bool = false) { self.w = w; self.h = h; px = [Float](repeating: 0, count: w * h * 4); self.linear = linear }

    /// Converted to the other color space (on unpremultiplied components).
    func converted(linear to: Bool) -> NNSVGFilterImage {
        guard to != linear else { return self }
        var out = self
        out.linear = to
        let table = to ? NNSVGFilterImage.linearTable : NNSVGFilterImage.sRGBTable
        out.px.withUnsafeMutableBufferPointer { o in
            for i in stride(from: 0, to: o.count, by: 4) {
                let a = o[i + 3]
                guard a > 0 else { continue }
                for k in i..<(i + 3) { o[k] = NNSVGFilterImage.lookup(table, min(max(o[k] / a, 0), 1)) * a }
            }
        }
        return out
    }

    static func toLinear(_ c: Float) -> Float { c <= 0.04045 ? c / 12.92 : powf((c + 0.055) / 1.055, 2.4) }
    static func toSRGB(_ c: Float) -> Float { c <= 0.0031308 ? c * 12.92 : 1.055 * powf(c, 1 / 2.4) - 0.055 }
    /// The transfer functions at 4,096 steps of 0…1, read with linear interpolation (off by < 1e-4: a powf per channel was
    /// most of a linearRGB graph's time).
    static let linearTable = (0...4096).map { toLinear(Float($0) / 4096) }
    static let sRGBTable = (0...4096).map { toSRGB(Float($0) / 4096) }
    @inline(__always) static func lookup(_ t: [Float], _ c: Float) -> Float {
        let x = c * 4096, i = min(Int(x), 4095)
        return t[i] + (x - Float(i)) * (t[i + 1] - t[i])
    }
}

/// Runs filter graphs over a pixel grid: `grid` (user space) at `sx`×`sy` pixels per user unit.
struct NNSVGFilterEngine {
    let grid: CGRect
    let sx: CGFloat, sy: CGFloat
    let w: Int, h: Int
    /// Draws a node (feImage) into an image of the grid.
    let draw: (NNSVGNode) -> NNSVGFilterImage

    /// The resolution (of `sx`×`sy`) a graph needs whose result is one large blur (a backdrop's blob, Figma's layer blur): σ 8
    /// pixels of the grid, stretched back, is the same picture to within 2-3 of 255 levels; at the device's it is millions of
    /// pixels through every loop of the engine on main (Vela's two blobs, σ 100: 20 s of a debug build's launch). Only
    /// graphs that keep no sharper input past the blur and whose other primitives do not depend on the resolution.
    /// Android: NNSVGFilterEngine.softScale (lockstep).
    static func softScale(_ filters: [NNSVGFilter], _ sx: CGFloat, _ sy: CGFloat) -> CGFloat {
        guard filters.count == 1, let f = filters.first, let last = f.primitives.last, last.kind == "feGaussianBlur", last.values.count > 1,
              last.subregion.insetBy(dx: -0.01, dy: -0.01).contains(f.region),
              f.primitives.allSatisfy({ ["feFlood", "feBlend", "feMerge", "feComposite", "feColorMatrix", "feGaussianBlur"].contains($0.kind) }) else { return 1 }
        let sigma = min(last.values[0] * sx, last.values[1] * sy)
        return sigma > 16 ? 8 / sigma : 1
    }

    /// A user-space rect as pixel bounds of the grid (clamped).
    func pixels(_ r: CGRect) -> (x0: Int, y0: Int, x1: Int, y1: Int) {
        func c(_ v: CGFloat, _ n: Int) -> Int { min(max(Int(v.rounded()), 0), n) }
        return (c((r.minX - grid.minX) * sx, w), c((r.minY - grid.minY) * sy, h), c((r.maxX - grid.minX) * sx, w), c((r.maxY - grid.minY) * sy, h))
    }

    func run(_ f: NNSVGFilter, source: NNSVGFilterImage) -> NNSVGFilterImage {
        // the inputs by name ("" for the previous result), each converted at most once per color space
        var results: [String: NNSVGFilterImage] = [:]
        var other: [String: NNSVGFilterImage] = [:]
        var regions: [String: CGRect] = [:] // the results' subregions (feTile repeats its input's)
        var tainted: Set<String> = [] // tainted results (§6): a displacement map from one is not applied
        results["SourceGraphic"] = source.converted(linear: false)
        func input(_ name: String?, _ linear: Bool) -> NNSVGFilterImage {
            var key = name ?? ""
            switch key {
            case "SourceAlpha" where results[key] == nil:
                var img = NNSVGFilterImage(w: w, h: h)
                let src = results["SourceGraphic"]!
                for i in stride(from: 3, to: img.px.count, by: 4) { img.px[i] = src.px[i] }
                results[key] = img
            case "BackgroundImage", "BackgroundAlpha", "FillPaint", "StrokePaint": return NNSVGFilterImage(w: w, h: h, linear: linear)
            default: if results[key] == nil { key = results[""] == nil ? "SourceGraphic" : "" }
            }
            let img = results[key]!
            if img.linear == linear { return img }
            if let o = other[key] { return o }
            let o = img.converted(linear: linear)
            other[key] = o
            return o
        }
        func region(_ name: String?) -> CGRect { regions[name ?? ""] ?? f.region } // SourceGraphic, SourceAlpha: the filter region
        func isTainted(_ name: String?) -> Bool { // an unknown name is the previous result, as input() reads it
            let key = name ?? ""
            if key == "SourceGraphic" || key == "SourceAlpha" { return false }
            return tainted.contains(key != "" && results[key] != nil ? key : "")
        }
        for p in f.primitives {
            let area = p.subregion.intersection(f.region)
            let ins: [String?]
            switch p.kind {
            case "feFlood", "feTurbulence", "feImage": ins = []
            case "feMerge": ins = p.inputs
            case "feComposite", "feBlend": ins = [p.input, p.input2]
            case "feDisplacementMap": ins = isTainted(p.input2) ? [p.input] : [p.input, p.input2]
            default: ins = [p.input]
            }
            let taint = p.tainted || ins.contains(where: isTainted)
            var out = p.kind == "feTile" ? tile(input(p.input, p.linear), from: region(p.input), area)
                : p.kind == "feDisplacementMap" && isTainted(p.input2) ? input(p.input, p.linear) // §15.13: a tainted map is not applied
                : apply(p, input, area)
            clip(&out, to: area)
            results[""] = out
            other[""] = nil
            regions[""] = area
            if taint { tainted.insert("") } else { tainted.remove("") }
            if let r = p.result, !r.isEmpty, r != "SourceGraphic", r != "SourceAlpha" {
                results[r] = out; other[r] = nil; regions[r] = area
                if taint { tainted.insert(r) } else { tainted.remove(r) }
            }
        }
        let previous = results[""]
        var out = (previous ?? NNSVGFilterImage(w: w, h: h)).converted(linear: false)
        clip(&out, to: f.region)
        return out
    }

    /// Clears the pixels outside `r` (nothing to do when it covers the grid).
    private func clip(_ img: inout NNSVGFilterImage, to r: CGRect) {
        let b = r.isNull ? (x0: 0, y0: 0, x1: 0, y1: 0) : pixels(r)
        guard b.x0 > 0 || b.y0 > 0 || b.x1 < w || b.y1 < h else { return }
        let w = w, h = h
        img.px.withUnsafeMutableBufferPointer { px in
            for y in 0..<h {
                let row = y * w * 4
                if y < b.y0 || y >= b.y1 || b.x1 <= b.x0 { for i in row..<(row + w * 4) { px[i] = 0 }; continue }
                for i in row..<(row + b.x0 * 4) { px[i] = 0 }
                for i in (row + b.x1 * 4)..<(row + w * 4) { px[i] = 0 }
            }
        }
    }

    private func apply(_ p: NNSVGFilterPrimitive, _ input: (String?, Bool) -> NNSVGFilterImage, _ area: CGRect) -> NNSVGFilterImage {
        let v = p.values
        switch p.kind {
        case "feFlood": return flood(p.color, p.linear)
        case "feOffset": return offset(input(p.input, p.linear), v.count > 0 ? v[0] : 0, v.count > 1 ? v[1] : 0)
        case "feGaussianBlur": return blur(input(p.input, p.linear), v.count > 0 ? v[0] : 0, v.count > 1 ? v[1] : 0)
        case "feColorMatrix": return colorMatrix(input(p.input, p.linear), p.mode, v)
        case "feComponentTransfer": return componentTransfer(input(p.input, p.linear), p.functions)
        case "feComposite": return composite(input(p.input, p.linear), input(p.input2, p.linear), p.mode, v)
        case "feBlend": return blend(input(p.input, p.linear), input(p.input2, p.linear), p.mode)
        case "feMerge":
            guard let first = p.inputs.first else { return NNSVGFilterImage(w: w, h: h, linear: p.linear) }
            var out = input(first, p.linear) // the first node over transparent black: itself
            for n in p.inputs.dropFirst() { out = composite(input(n, p.linear), out, "over", []) }
            return out
        case "feDropShadow":
            let src = input(p.input, p.linear)
            var shadow = blur(src, v[2], v[3])
            shadow = offset(shadow, v[0], v[1])
            let c = flood(p.color, p.linear)
            return composite(src, composite(c, shadow, "in", []), "over", [])
        case "feImage":
            guard let node = p.image else { return NNSVGFilterImage(w: w, h: h, linear: p.linear) }
            return draw(node).converted(linear: p.linear)
        case "feTurbulence": return turbulence(p, area)
        case "feMorphology": return morphology(input(p.input, p.linear), dilate: p.mode == "dilate", v.count > 0 ? v[0] : 0, v.count > 1 ? v[1] : 0)
        case "feConvolveMatrix": return convolve(input(p.input, p.linear), p, area)
        case "feDisplacementMap":
            return displace(input(p.input, p.linear), input(p.input2, p.linear), v.first ?? 0, Array(p.mode.utf8))
        case "feDiffuseLighting", "feSpecularLighting": return lighting(input(p.input, p.linear), p, area)
        default: return input(p.input, p.linear) // not drawn: its input
        }
    }

    // MARK: Primitives

    private func flood(_ c: NNColor, _ linear: Bool) -> NNSVGFilterImage {
        var img = NNSVGFilterImage(w: w, h: h, linear: linear)
        let a = Float(c.a)
        var rgb = [Float(c.r), Float(c.g), Float(c.b)].map { min(max($0, 0), 1) }
        if linear { rgb = rgb.map(NNSVGFilterImage.toLinear) }
        let r = rgb[0] * a, g = rgb[1] * a, b = rgb[2] * a
        img.px.withUnsafeMutableBufferPointer { px in
            for i in stride(from: 0, to: px.count, by: 4) { px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a }
        }
        return img
    }

    private func offset(_ src: NNSVGFilterImage, _ dx: CGFloat, _ dy: CGFloat) -> NNSVGFilterImage {
        let ox = Int((dx * sx).rounded()), oy = Int((dy * sy).rounded())
        guard ox != 0 || oy != 0 else { return src }
        var out = NNSVGFilterImage(w: w, h: h, linear: src.linear)
        let w = w, h = h, x0 = max(ox, 0), x1 = min(w + ox, w)
        guard x0 < x1 else { return out }
        src.px.withUnsafeBufferPointer { s in out.px.withUnsafeMutableBufferPointer { o in
            for y in max(oy, 0)..<max(min(h + oy, h), max(oy, 0)) {
                let i = (y * w + x0) * 4, j = ((y - oy) * w + x0 - ox) * 4
                _ = UnsafeMutableBufferPointer(rebasing: o[i..<(i + (x1 - x0) * 4)]).initialize(from: s[j..<(j + (x1 - x0) * 4)])
            }
        } }
        return out
    }

    /// Filter Effects 1 §15.17: σ in user units (negative: 0; both 0: the input).
    private func blur(_ src: NNSVGFilterImage, _ stdX: CGFloat, _ stdY: CGFloat) -> NNSVGFilterImage {
        let ax = Float(max(stdX, 0) * sx), ay = Float(max(stdY, 0) * sy)
        var img = src
        if ax > 0 { pass(&img, ax, horizontal: true) }
        if ay > 0 { pass(&img, ay, horizontal: false) }
        return img
    }

    private func pass(_ img: inout NNSVGFilterImage, _ sigma: Float, horizontal: Bool) {
        let w = w
        img.px.withUnsafeMutableBufferPointer { px in pass(px, sigma, horizontal ? w : h, lines: horizontal ? h : w, step: horizontal ? 4 : w * 4,
                                                           next: horizontal ? w * 4 : 4) }
    }

    /// One direction's blur over `lines` lines of `n` pixels, `step` floats apart, the lines `next` floats apart.
    private func pass(_ px: UnsafeMutableBufferPointer<Float>, _ sigma: Float, _ n: Int, lines: Int, step: Int, next: Int) {
        let buffers = UnsafeMutableBufferPointer<Float>.allocate(capacity: n * 8)
        defer { buffers.deallocate() }
        var line = UnsafeMutableBufferPointer(rebasing: buffers[0..<(n * 4)]), tmp = UnsafeMutableBufferPointer(rebasing: buffers[(n * 4)...])
        func load(_ l: Int) { var j = l * next; for k in 0..<n { line[k * 4] = px[j]; line[k * 4 + 1] = px[j + 1]; line[k * 4 + 2] = px[j + 2]; line[k * 4 + 3] = px[j + 3]; j += step } }
        func store(_ l: Int) { var j = l * next; for k in 0..<n { px[j] = line[k * 4]; px[j + 1] = line[k * 4 + 1]; px[j + 2] = line[k * 4 + 2]; px[j + 3] = line[k * 4 + 3]; j += step } }
        if sigma < 2 { // a true Gaussian
            let r = Int(ceil(sigma * 3))
            let raw = (-r...r).map { expf(-Float($0 * $0) / (2 * sigma * sigma)) }
            let sum = raw.reduce(0, +)
            let kernel = raw.map { $0 / sum }
            for l in 0..<lines {
                load(l)
                for k in 0..<n {
                    var acc: (Float, Float, Float, Float) = (0, 0, 0, 0)
                    for t in -r...r where k + t >= 0 && k + t < n {
                        let q = kernel[t + r], j = (k + t) * 4
                        acc.0 += line[j] * q; acc.1 += line[j + 1] * q; acc.2 += line[j + 2] * q; acc.3 += line[j + 3] * q
                    }
                    tmp[k * 4] = acc.0; tmp[k * 4 + 1] = acc.1; tmp[k * 4 + 2] = acc.2; tmp[k * 4 + 3] = acc.3
                }
                swap(&line, &tmp)
                store(l)
            }
            return
        }
        guard sigma.isFinite, sigma > 0 else { return }
        let cappedSigma = min(sigma, Float(max(n, 1) * 4))
        let d = max(1, Int(floor(cappedSigma * 3 * sqrtf(2 * .pi) / 4 + 0.5)))
        // three box blurs: d odd, centered; d even, two of size d off-center (left, then right) and one of d + 1
        let boxes: [(Int, Int)] = d % 2 == 1 ? [((d - 1) / 2, (d - 1) / 2), ((d - 1) / 2, (d - 1) / 2), ((d - 1) / 2, (d - 1) / 2)]
            : [(d / 2, d / 2 - 1), (d / 2 - 1, d / 2), (d / 2, d / 2)]
        for l in 0..<lines {
            load(l)
            for (left, right) in boxes {
                let size = Float(left + right + 1)
                var acc: (Float, Float, Float, Float) = (0, 0, 0, 0)
                for t in -left...right where t >= 0 && t < n {
                    acc.0 += line[t * 4]; acc.1 += line[t * 4 + 1]; acc.2 += line[t * 4 + 2]; acc.3 += line[t * 4 + 3]
                }
                for k in 0..<n {
                    tmp[k * 4] = acc.0 / size; tmp[k * 4 + 1] = acc.1 / size; tmp[k * 4 + 2] = acc.2 / size; tmp[k * 4 + 3] = acc.3 / size
                    let add = k + right + 1, sub = k - left
                    if add < n { acc.0 += line[add * 4]; acc.1 += line[add * 4 + 1]; acc.2 += line[add * 4 + 2]; acc.3 += line[add * 4 + 3] }
                    if sub >= 0 { acc.0 -= line[sub * 4]; acc.1 -= line[sub * 4 + 1]; acc.2 -= line[sub * 4 + 2]; acc.3 -= line[sub * 4 + 3] }
                }
                swap(&line, &tmp)
            }
            store(l)
        }
    }

    /// On unpremultiplied components; `values`: the type's (matrix: 20, saturate: 1, hueRotate: 1 in degrees).
    private func colorMatrix(_ src: NNSVGFilterImage, _ type: String, _ values: [CGFloat]) -> NNSVGFilterImage {
        var m: [Float]
        switch type {
        case "saturate":
            let s = Float(values.first ?? 1)
            m = [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0, 0,
                 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0, 0,
                 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0, 0, 0, 0, 0, 1, 0]
        case "hueRotate":
            let a = Float(values.first ?? 0) * .pi / 180, c = cosf(a), s = sinf(a)
            m = [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0, 0,
                 0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283, 0, 0,
                 0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0, 0, 0, 0, 0, 1, 0]
        case "luminanceToAlpha": m = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.2125, 0.7154, 0.0721, 0, 0]
        default:
            guard values.count == 20 else { return src }
            m = values.map { Float($0) }
        }
        var out = src
        m.withUnsafeBufferPointer { m in
            out.px.withUnsafeMutableBufferPointer { px in
                func row(_ k: Int, _ r: Float, _ g: Float, _ b: Float, _ a: Float) -> Float {
                    min(max(m[k] * r + m[k + 1] * g + m[k + 2] * b + m[k + 3] * a + m[k + 4], 0), 1)
                }
                for i in stride(from: 0, to: px.count, by: 4) {
                    let a = px[i + 3]
                    let r = a > 0 ? px[i] / a : 0, g = a > 0 ? px[i + 1] / a : 0, b = a > 0 ? px[i + 2] / a : 0
                    let oa = row(15, r, g, b, a)
                    px[i] = row(0, r, g, b, a) * oa; px[i + 1] = row(5, r, g, b, a) * oa; px[i + 2] = row(10, r, g, b, a) * oa; px[i + 3] = oa
                }
            }
        }
        return out
    }

    private func componentTransfer(_ src: NNSVGFilterImage, _ fns: [(type: String, values: [CGFloat])]) -> NNSVGFilterImage {
        let types = fns.map(\.type), values = fns.map { $0.values.map { Float($0) } }
        func f(_ k: Int, _ rawC: Float) -> Float {
            guard k < types.count else { return rawC }
            let c = rawC.isFinite ? min(max(rawC, 0), 1) : 0
            let v = values[k]
            switch types[k] {
            case "table":
                guard v.count > 1 else { return v.first ?? c }
                let n = Float(v.count - 1), i = max(0, min(Int(c * n), v.count - 2))
                return v[i] + (c - Float(i) / n) * n * (v[i + 1] - v[i])
            case "discrete":
                guard !v.isEmpty else { return c }
                return v[max(0, min(Int(c * Float(v.count)), v.count - 1))]
            case "linear":
                guard v.count >= 2 else { return c }
                return v[0] * c + v[1]
            case "gamma":
                guard v.count >= 5 else { return c }
                return v[2] * powf(c, v[3]) + v[4]
            default: return c
            }
        }
        var out = src
        out.px.withUnsafeMutableBufferPointer { px in
            for i in stride(from: 0, to: px.count, by: 4) {
                let a0 = px[i + 3]
                let a = min(max(f(3, a0), 0), 1)
                for k in i..<(i + 3) { px[k] = min(max(f(k - i, a0 > 0 ? px[k] / a0 : 0), 0), 1) * a }
                px[i + 3] = a
            }
        }
        return out
    }

    /// Porter-Duff of `a` (in) onto `b` (in2), or arithmetic (k1…k4), premultiplied.
    private func composite(_ a: NNSVGFilterImage, _ b: NNSVGFilterImage, _ op: String, _ k: [CGFloat]) -> NNSVGFilterImage {
        var out = NNSVGFilterImage(w: w, h: h, linear: a.linear)
        let k1 = Float(k.count > 0 ? k[0] : 0), k2 = Float(k.count > 1 ? k[1] : 0), k3 = Float(k.count > 2 ? k[2] : 0), k4 = Float(k.count > 3 ? k[3] : 0)
        let code = ["in": 1, "out": 2, "atop": 3, "xor": 4, "lighter": 5, "arithmetic": 6][op] ?? 0 // 0: over
        a.px.withUnsafeBufferPointer { a in b.px.withUnsafeBufferPointer { b in out.px.withUnsafeMutableBufferPointer { out in
            for i in stride(from: 0, to: a.count, by: 4) {
                let aa = a[i + 3], ab = b[i + 3]
                for c in i..<(i + 4) {
                    let x = a[c], y = b[c]
                    switch code {
                    case 1: out[c] = x * ab
                    case 2: out[c] = x * (1 - ab)
                    case 3: out[c] = x * ab + y * (1 - aa)
                    case 4: out[c] = x * (1 - ab) + y * (1 - aa)
                    case 5: out[c] = min(x + y, 1)
                    case 6: out[c] = min(max(k1 * x * y + k2 * x + k3 * y + k4, 0), 1)
                    default: out[c] = x + y * (1 - aa)
                    }
                }
                if code == 6 { for c in i..<(i + 3) { out[c] = min(out[c], out[i + 3]) } }
            }
        } } }
        return out
    }

    /// Compositing 1 §10: `a` (in, the source) blended onto `b` (in2, the backdrop).
    private func blend(_ a: NNSVGFilterImage, _ b: NNSVGFilterImage, _ mode: String) -> NNSVGFilterImage {
        let code = ["multiply": 1, "screen": 2, "darken": 3, "lighten": 4, "overlay": 5, "hard-light": 6, "color-dodge": 7,
                    "color-burn": 8, "soft-light": 9, "difference": 10, "exclusion": 11][mode] ?? 0 // 0: normal
        func mix(_ cb: Float, _ cs: Float) -> Float {
            switch code {
            case 1: return cb * cs
            case 2: return cb + cs - cb * cs
            case 3: return min(cb, cs)
            case 4: return max(cb, cs)
            case 5: return cb <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs)
            case 6: return cs <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs)
            case 7: return cb == 0 ? 0 : cs >= 1 ? 1 : min(1, cb / (1 - cs))
            case 8: return cb >= 1 ? 1 : cs <= 0 ? 0 : 1 - min(1, (1 - cb) / cs)
            case 9:
                if cs <= 0.5 { return cb - (1 - 2 * cs) * cb * (1 - cb) }
                let d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : sqrtf(cb)
                return cb + (2 * cs - 1) * (d - cb)
            case 10: return abs(cb - cs)
            case 11: return cb + cs - 2 * cb * cs
            default: return cs
            }
        }
        var out = NNSVGFilterImage(w: w, h: h, linear: a.linear)
        a.px.withUnsafeBufferPointer { a in b.px.withUnsafeBufferPointer { b in out.px.withUnsafeMutableBufferPointer { out in
            for i in stride(from: 0, to: a.count, by: 4) {
                let as_ = a[i + 3], ab = b[i + 3]
                for c in i..<(i + 3) {
                    let cs = as_ > 0 ? a[c] / as_ : 0, cb = ab > 0 ? b[c] / ab : 0
                    out[c] = a[c] * (1 - ab) + b[c] * (1 - as_) + as_ * ab * mix(cb, cs)
                }
                out[i + 3] = as_ + ab * (1 - as_)
            }
        } } }
        return out
    }

    // MARK: Generators and kernels

    /// The pixel bounds of a user-space rect within the grid.
    private func bounds(_ r: CGRect) -> (x0: Int, y0: Int, x1: Int, y1: Int) { r.isNull ? (0, 0, 0, 0) : pixels(r) }

    /// §15.20: Perlin turbulence at each pixel's center in user space, per channel, over the subregion (the stitching
    /// tile); fractalNoise maps the sum from −1…1 to 0…1, turbulence takes it as it is. Unpremultiplied, then premultiplied.
    private func turbulence(_ p: NNSVGFilterPrimitive, _ area: CGRect) -> NNSVGFilterImage {
        var out = NNSVGFilterImage(w: w, h: h, linear: p.linear)
        let v = p.values
        guard v.count >= 5 else { return out }
        let noise = NNSVGTurbulence(seed: Int(v[3]))
        let fractal = p.mode == "fractalNoise", octaves = Int(v[2]), stitch = v[4] != 0
        let b = bounds(area), w = w, gx = grid.minX, gy = grid.minY, sx = sx, sy = sy
        let setup = noise.setup(Double(v[0]), Double(v[1]), stitching: stitch, tile: p.subregion)
        noise.withBuffers { lattice, gradient in out.px.withUnsafeMutableBufferPointer { px in
            for y in b.y0..<max(b.y1, b.y0) {
                for x in b.x0..<max(b.x1, b.x0) {
                    let point = (Double(gx + (CGFloat(x) + 0.5) / sx), Double(gy + (CGFloat(y) + 0.5) / sy))
                    let t = NNSVGTurbulence.turbulence(point, setup, octaves, fractal, lattice, gradient)
                    let c = (fractal ? (t + 1) / 2 : t).clamped(lowerBound: SIMD4(repeating: 0), upperBound: SIMD4(repeating: 1))
                    let i = (y * w + x) * 4, alpha = Float(c[3])
                    px[i] = Float(c[0]) * alpha; px[i + 1] = Float(c[1]) * alpha; px[i + 2] = Float(c[2]) * alpha; px[i + 3] = alpha
                }
            }
        } }
        return out
    }

    /// §15.16: the per-channel minimum (erode) or maximum (dilate) over a (2rx+1)×(2ry+1) window (user units; transparent
    /// black outside the grid), as two passes; a radius ≤ 0 disables it (its input).
    private func morphology(_ src: NNSVGFilterImage, dilate: Bool, _ rx: CGFloat, _ ry: CGFloat) -> NNSVGFilterImage {
        guard rx > 0, ry > 0 else { return src }
        let ax = Int((rx * sx).rounded()), ay = Int((ry * sy).rounded())
        var img = src
        let w = w, h = h
        func pass(_ r: Int, horizontal: Bool) {
            guard r > 0 else { return }
            let n = horizontal ? w : h, lines = horizontal ? h : w, step = horizontal ? 4 : w * 4, next = horizontal ? w * 4 : 4
            var line = [Float](repeating: 0, count: n * 4)
            img.px.withUnsafeMutableBufferPointer { px in line.withUnsafeMutableBufferPointer { line in
                for l in 0..<lines {
                    var j = l * next
                    for k in 0..<n { for c in 0..<4 { line[k * 4 + c] = px[j + c] }; j += step }
                    j = l * next
                    for k in 0..<n {
                        let lo = k - r, hi = k + r
                        for c in 0..<4 {
                            var m: Float = (lo < 0 || hi >= n) && !dilate ? 0 : line[max(lo, 0) * 4 + c]
                            var t = max(lo, 0)
                            while t <= min(hi, n - 1) { let q = line[t * 4 + c]; m = dilate ? max(m, q) : min(m, q); t += 1 }
                            px[j + c] = m
                        }
                        j += step
                    }
                }
            } }
        }
        pass(ax, horizontal: true)
        pass(ay, horizontal: false)
        return img
    }

    /// §15.12: the kernel (its taps one user unit apart, centred at target) over the input, divided, plus the bias (on
    /// every channel, as Chrome and Firefox: a transparent area takes it too), the edges by edgeMode within the subregion;
    /// preserveAlpha: on unpremultiplied color, the alpha kept. An invalid kernel passes the input through.
    private func convolve(_ src: NNSVGFilterImage, _ p: NNSVGFilterPrimitive, _ area: CGRect) -> NNSVGFilterImage {
        let q = p.params
        guard q.count >= 7 else { return src }
        let ox = Int(q[0]), oy = Int(q[1]), tx = Int(q[2]), ty = Int(q[3])
        let kernel = p.values.map { Float($0) }
        guard ox > 0, oy > 0, kernel.count == ox * oy, tx >= 0, tx < ox, ty >= 0, ty < oy else { return src }
        let divisor = Float(q[4] == 0 ? 1 : q[4]), bias = Float(q[5]), keepAlpha = q[6] != 0
        let b = bounds(area)
        guard b.x1 > b.x0, b.y1 > b.y0 else { return NNSVGFilterImage(w: w, h: h, linear: src.linear) }
        let dx = (0..<ox).map { Int((CGFloat($0 - tx) * sx).rounded()) }, dy = (0..<oy).map { Int((CGFloat($0 - ty) * sy).rounded()) }
        let edge = p.mode == "wrap" ? 2 : p.mode == "none" ? 0 : 1
        var out = NNSVGFilterImage(w: w, h: h, linear: src.linear)
        let w = w, bw = b.x1 - b.x0, bh = b.y1 - b.y0
        src.px.withUnsafeBufferPointer { s in out.px.withUnsafeMutableBufferPointer { o in
            for y in b.y0..<b.y1 {
                for x in b.x0..<b.x1 {
                    var acc: (Float, Float, Float, Float) = (0, 0, 0, 0)
                    for i in 0..<oy {
                        var yy = y + dy[i]
                        if yy < b.y0 || yy >= b.y1 {
                            if edge == 0 { continue }
                            yy = edge == 1 ? min(max(yy, b.y0), b.y1 - 1) : b.y0 + ((yy - b.y0) % bh + bh) % bh
                        }
                        for j in 0..<ox {
                            var xx = x + dx[j]
                            if xx < b.x0 || xx >= b.x1 {
                                if edge == 0 { continue }
                                xx = edge == 1 ? min(max(xx, b.x0), b.x1 - 1) : b.x0 + ((xx - b.x0) % bw + bw) % bw
                            }
                            let k = kernel[(oy - 1 - i) * ox + (ox - 1 - j)], t = (yy * w + xx) * 4
                            if keepAlpha {
                                let a = s[t + 3]
                                if a > 0 { acc.0 += s[t] / a * k; acc.1 += s[t + 1] / a * k; acc.2 += s[t + 2] / a * k }
                            } else {
                                acc.0 += s[t] * k; acc.1 += s[t + 1] * k; acc.2 += s[t + 2] * k; acc.3 += s[t + 3] * k
                            }
                        }
                    }
                    let i = (y * w + x) * 4
                    if keepAlpha {
                        let a = s[i + 3]
                        o[i] = min(max(acc.0 / divisor + bias, 0), 1) * a; o[i + 1] = min(max(acc.1 / divisor + bias, 0), 1) * a
                        o[i + 2] = min(max(acc.2 / divisor + bias, 0), 1) * a; o[i + 3] = a
                    } else {
                        let a = min(max(acc.3 / divisor + bias, 0), 1)
                        o[i] = min(max(acc.0 / divisor + bias, 0), a); o[i + 1] = min(max(acc.1 / divisor + bias, 0), a)
                        o[i + 2] = min(max(acc.2 / divisor + bias, 0), a); o[i + 3] = a
                    }
                }
            }
        } }
        return out
    }

    /// §15.13: each pixel taken from `src` at an offset of scale × (channel − 0.5) of the map (in2, unpremultiplied), per
    /// axis; transparent black outside the grid. `channels`: the x and y selectors' letters.
    private func displace(_ src: NNSVGFilterImage, _ map: NNSVGFilterImage, _ scale: CGFloat, _ channels: [UInt8]) -> NNSVGFilterImage {
        func index(_ c: UInt8?) -> Int { switch c { case 82: return 0; case 71: return 1; case 66: return 2; default: return 3 } }
        let cx = index(channels.first), cy = index(channels.count > 1 ? channels[1] : nil)
        var out = NNSVGFilterImage(w: w, h: h, linear: src.linear)
        let w = w, h = h, kx = Float(scale * sx), ky = Float(scale * sy)
        src.px.withUnsafeBufferPointer { s in map.px.withUnsafeBufferPointer { m in out.px.withUnsafeMutableBufferPointer { o in
            for y in 0..<h {
                for x in 0..<w {
                    let i = (y * w + x) * 4, a = m[i + 3]
                    let vx = cx == 3 ? a : (a > 0 ? m[i + cx] / a : 0), vy = cy == 3 ? a : (a > 0 ? m[i + cy] / a : 0)
                    let sx = x + Int((kx * (vx - 0.5)).rounded(.down)), sy = y + Int((ky * (vy - 0.5)).rounded(.down))
                    guard sx >= 0, sx < w, sy >= 0, sy < h else { continue }
                    let j = (sy * w + sx) * 4
                    o[i] = s[j]; o[i + 1] = s[j + 1]; o[i + 2] = s[j + 2]; o[i + 3] = s[j + 3]
                }
            }
        } } }
        return out
    }

    /// §15.22: the input's subregion repeated over the primitive's.
    private func tile(_ src: NNSVGFilterImage, from r: CGRect, _ area: CGRect) -> NNSVGFilterImage {
        let t = bounds(r.intersection(grid)), b = bounds(area)
        let tw = t.x1 - t.x0, th = t.y1 - t.y0
        var out = NNSVGFilterImage(w: w, h: h, linear: src.linear)
        guard tw > 0, th > 0 else { return out }
        let w = w
        src.px.withUnsafeBufferPointer { s in out.px.withUnsafeMutableBufferPointer { o in
            for y in b.y0..<max(b.y1, b.y0) {
                let sy = t.y0 + ((y - t.y0) % th + th) % th
                for x in b.x0..<max(b.x1, b.x0) {
                    let sx = t.x0 + ((x - t.x0) % tw + tw) % tw
                    let i = (y * w + x) * 4, j = (sy * w + sx) * 4
                    o[i] = s[j]; o[i + 1] = s[j + 1]; o[i + 2] = s[j + 2]; o[i + 3] = s[j + 3]
                }
            }
        } }
        return out
    }

    /// §15.14 and §15.21: the input's alpha as a height map (surfaceScale; Sobel normals over grid pixels, the edges
    /// duplicated), lit by the light source in lighting-color. Diffuse: kd · N·L, opaque. Specular: ks · (N·H)^exponent,
    /// its alpha the largest channel (stored as premultiplied, as Chrome). Lights are placed in grid pixels.
    private func lighting(_ src: NNSVGFilterImage, _ p: NNSVGFilterPrimitive, _ area: CGRect) -> NNSVGFilterImage {
        var out = NNSVGFilterImage(w: w, h: h, linear: p.linear)
        guard let light = p.light, p.values.count >= 3 else { return out }
        let specular = p.kind == "feSpecularLighting"
        let surface = Float(p.values[0]), k = Float(p.values[1]), exponent = Float(min(max(p.values[2], 1), 128))
        var rgb = [Float(p.color.r), Float(p.color.g), Float(p.color.b)].map { min(max($0, 0), 1) }
        if p.linear { rgb = rgb.map(NNSVGFilterImage.toLinear) }
        let lv = light.values.map { Float($0) }, kind = light.kind
        let zs = Float(sqrt(sx * sy)), gx = Float(grid.minX), gy = Float(grid.minY), fx = Float(sx), fy = Float(sy)
        // a light position in grid pixels
        func at(_ x: Float, _ y: Float, _ z: Float) -> (Float, Float, Float) { ((x - gx) * fx, (y - gy) * fy, z * zs) }
        let pos = kind == "distant" ? (0, 0, 0) : at(lv[0], lv[1], lv[2])
        let target = kind == "spot" && lv.count >= 8 ? at(lv[3], lv[4], lv[5]) : (0, 0, 0)
        var spotDir = (target.0 - pos.0, target.1 - pos.1, target.2 - pos.2)
        let sl = sqrtf(spotDir.0 * spotDir.0 + spotDir.1 * spotDir.1 + spotDir.2 * spotDir.2)
        if sl > 0 { spotDir = (spotDir.0 / sl, spotDir.1 / sl, spotDir.2 / sl) }
        let spotExp = lv.count >= 8 ? lv[6] : 1, cone = lv.count >= 8 && !lv[7].isNaN ? cosf(abs(lv[7]) * .pi / 180) : -2
        let az = (lv.first ?? 0) * .pi / 180, el = (lv.count > 1 ? lv[1] : 0) * .pi / 180
        let distant = (cosf(az) * cosf(el), sinf(az) * cosf(el), sinf(el))
        let b = bounds(area), w = w, h = h
        src.px.withUnsafeBufferPointer { s in out.px.withUnsafeMutableBufferPointer { o in
            func a(_ x: Int, _ y: Int) -> Float { s[(min(max(y, 0), h - 1) * w + min(max(x, 0), w - 1)) * 4 + 3] }
            for y in b.y0..<max(b.y1, b.y0) {
                for x in b.x0..<max(b.x1, b.x0) {
                    let nx = -surface / 4 * ((a(x + 1, y - 1) + 2 * a(x + 1, y) + a(x + 1, y + 1)) - (a(x - 1, y - 1) + 2 * a(x - 1, y) + a(x - 1, y + 1)))
                    let ny = -surface / 4 * ((a(x - 1, y + 1) + 2 * a(x, y + 1) + a(x + 1, y + 1)) - (a(x - 1, y - 1) + 2 * a(x, y - 1) + a(x + 1, y - 1)))
                    let nl = sqrtf(nx * nx + ny * ny + 1)
                    let n = (nx / nl, ny / nl, 1 / nl)
                    var l = distant
                    var color = rgb
                    if kind != "distant" {
                        let z = surface * a(x, y)
                        var d = (pos.0 - (Float(x) + 0.5), pos.1 - (Float(y) + 0.5), pos.2 - z)
                        let dl = sqrtf(d.0 * d.0 + d.1 * d.1 + d.2 * d.2)
                        if dl > 0 { d = (d.0 / dl, d.1 / dl, d.2 / dl) }
                        l = d
                        if kind == "spot" {
                            let minus = -(l.0 * spotDir.0 + l.1 * spotDir.1 + l.2 * spotDir.2)
                            let f: Float = minus <= 0 || minus < cone ? 0 : powf(minus, spotExp)
                            color = color.map { $0 * f }
                        }
                    }
                    let i = (y * w + x) * 4
                    if specular {
                        var hv = (l.0, l.1, l.2 + 1)
                        let hl = sqrtf(hv.0 * hv.0 + hv.1 * hv.1 + hv.2 * hv.2)
                        if hl > 0 { hv = (hv.0 / hl, hv.1 / hl, hv.2 / hl) }
                        let f = k * powf(max(n.0 * hv.0 + n.1 * hv.1 + n.2 * hv.2, 0), exponent)
                        let r = min(color[0] * f, 1), g = min(color[1] * f, 1), bl = min(color[2] * f, 1)
                        o[i] = r; o[i + 1] = g; o[i + 2] = bl; o[i + 3] = max(r, g, bl)
                    } else {
                        let f = k * max(n.0 * l.0 + n.1 * l.1 + n.2 * l.2, 0)
                        o[i] = min(color[0] * f, 1); o[i + 1] = min(color[1] * f, 1); o[i + 2] = min(color[2] * f, 1); o[i + 3] = 1
                    }
                }
            }
        } }
        return out
    }

}

/// The Perlin noise of Filter Effects 1 §15.20, as its reference code (lattice and gradients from the seed). The four
/// channels share the lattice: one pass per pixel computes them together (`turbulence`), the gradients in one flat
/// buffer (channel k's gradient i at `(k * 0x202 + i) * 2`), the frequencies and stitching set up once (`setup`).
struct NNSVGTurbulence {
    private static let n = 0x100 + 0x100 + 2
    private var lattice = [Int](repeating: 0, count: n)
    private var gradient = [Double](repeating: 0, count: 4 * n * 2)

    init(seed: Int) {
        let m = 2147483647, a = 16807, q = 127773, r = 2836
        var s = seed
        if s <= 0 { s = -(s % (m - 1)) + 1 }
        if s > m - 1 { s = m - 1 }
        func random() -> Int { var v = a * (s % q) - r * (s / q); if v <= 0 { v += m }; s = v; return v }
        let n = Self.n
        for k in 0..<4 {
            for i in 0..<0x100 {
                lattice[i] = i
                var g = (Double(random() % 0x200 - 0x100) / 0x100, Double(random() % 0x200 - 0x100) / 0x100)
                let len = (g.0 * g.0 + g.1 * g.1).squareRoot()
                if len > 0 { g = (g.0 / len, g.1 / len) }
                gradient[(k * n + i) * 2] = g.0; gradient[(k * n + i) * 2 + 1] = g.1
            }
        }
        var i = 0xff
        while i > 0 {
            let k = lattice[i], j = random() % 0x100
            lattice[i] = lattice[j]; lattice[j] = k
            i -= 1
        }
        for i in 0..<(0x100 + 2) {
            lattice[0x100 + i] = lattice[i]
            for k in 0..<4 {
                gradient[(k * n + 0x100 + i) * 2] = gradient[(k * n + i) * 2]
                gradient[(k * n + 0x100 + i) * 2 + 1] = gradient[(k * n + i) * 2 + 1]
            }
        }
    }

    struct Stitch { var width: Int, height: Int, wrapX: Int, wrapY: Int }
    /// The base frequencies (adjusted for stitching) and the stitching tile in lattice units.
    struct Setup { var fx: Double, fy: Double, stitch: Stitch? }

    /// `tile`: the stitching tile (the primitive subregion).
    func setup(_ fx0: Double, _ fy0: Double, stitching: Bool, tile: CGRect) -> Setup {
        var fx = fx0, fy = fy0
        var stitch: Stitch?
        if stitching {
            let tw = Double(tile.width), th = Double(tile.height)
            if fx != 0 { let lo = (tw * fx).rounded(.down) / tw, hi = (tw * fx).rounded(.up) / tw; fx = fx / lo < hi / fx ? lo : hi }
            if fy != 0 { let lo = (th * fy).rounded(.down) / th, hi = (th * fy).rounded(.up) / th; fy = fy / lo < hi / fy ? lo : hi }
            let sw = Int(tw * fx + 0.5), sh = Int(th * fy + 0.5)
            stitch = Stitch(width: sw, height: sh, wrapX: Int(Double(tile.minX) * fx + 4096 + Double(sw)), wrapY: Int(Double(tile.minY) * fy + 4096 + Double(sh)))
        }
        return Setup(fx: fx, fy: fy, stitch: stitch)
    }

    /// Calls `body` with the lattice and gradients as buffers (no copies, no bounds checks in the pixel loop).
    func withBuffers<R>(_ body: (UnsafeBufferPointer<Int>, UnsafeBufferPointer<Double>) -> R) -> R {
        lattice.withUnsafeBufferPointer { l in gradient.withUnsafeBufferPointer { g in body(l, g) } }
    }

    /// The sum of the octaves at `point` (user space) for the four channels (r, g, b, a).
    static func turbulence(_ point: (Double, Double), _ st: Setup, _ octaves: Int, _ fractal: Bool,
                           _ lattice: UnsafeBufferPointer<Int>, _ gradient: UnsafeBufferPointer<Double>) -> SIMD4<Double> {
        let n = Self.n
        var sum = SIMD4<Double>(repeating: 0), vx = point.0 * st.fx, vy = point.1 * st.fy, ratio = 1.0
        var stitch = st.stitch
        for _ in 0..<max(octaves, 0) {
            let perlin = 4096.0
            var t = vx + perlin
            var bx0 = Int(t) & 0xff, bx1 = (bx0 + 1) & 0xff
            let rx0 = t - Double(Int(t)), rx1 = rx0 - 1
            t = vy + perlin
            var by0 = Int(t) & 0xff, by1 = (by0 + 1) & 0xff
            let ry0 = t - Double(Int(t)), ry1 = ry0 - 1
            if let st = stitch {
                if bx0 >= st.wrapX { bx0 -= st.width }
                if bx1 >= st.wrapX { bx1 -= st.width }
                if by0 >= st.wrapY { by0 -= st.height }
                if by1 >= st.wrapY { by1 -= st.height }
            }
            bx0 &= 0xff; bx1 &= 0xff; by0 &= 0xff; by1 &= 0xff
            let i = lattice[bx0], j = lattice[bx1]
            let b00 = lattice[i + by0], b10 = lattice[j + by0], b01 = lattice[i + by1], b11 = lattice[j + by1]
            let sx = rx0 * rx0 * (3 - 2 * rx0), sy = ry0 * ry0 * (3 - 2 * ry0)
            var noise = SIMD4<Double>(repeating: 0)
            for ch in 0..<4 {
                let g = ch * n * 2
                var u = rx0 * gradient[g + b00 * 2] + ry0 * gradient[g + b00 * 2 + 1], v = rx1 * gradient[g + b10 * 2] + ry0 * gradient[g + b10 * 2 + 1]
                let a = u + sx * (v - u)
                u = rx0 * gradient[g + b01 * 2] + ry1 * gradient[g + b01 * 2 + 1]; v = rx1 * gradient[g + b11 * 2] + ry1 * gradient[g + b11 * 2 + 1]
                let b = u + sx * (v - u)
                noise[ch] = a + sy * (b - a)
            }
            sum += (fractal ? noise : SIMD4(abs(noise[0]), abs(noise[1]), abs(noise[2]), abs(noise[3]))) / ratio
            vx *= 2; vy *= 2; ratio *= 2
            if var st = stitch {
                st.width *= 2; st.wrapX = 2 * st.wrapX - 4096
                st.height *= 2; st.wrapY = 2 * st.wrapY - 4096
                stitch = st
            }
        }
        return sum
    }
}

// Color math the runtime needs after the cascade: `color-mix()` over element-local vars (Tailwind's `/50` alpha
// modifiers on shadow, ring and text-shadow colors), OKLab interpolation of gradients, and the CSS filter color
// matrices (Filter Effects 1 §12). The converter resolves everything else at build time.

import Foundation

extension NNColor {
    private static func linear(_ c: Double) -> Double { abs(c) <= 0.04045 ? c / 12.92 : (c < 0 ? -1 : 1) * pow((abs(c) + 0.055) / 1.055, 2.4) }
    private static func gamma(_ c: Double) -> Double { abs(c) > 0.0031308 ? (c < 0 ? -1 : 1) * (1.055 * pow(abs(c), 1 / 2.4) - 0.055) : 12.92 * c }

    /// Linear sRGB components (P3 colors converted; may lie outside 0…1).
    var linearSRGB: (Double, Double, Double) {
        let (r, g, b) = (Self.linear(self.r), Self.linear(self.g), Self.linear(self.b))
        guard displayP3 else { return (r, g, b) }
        return (1.2249401 * r - 0.2249404 * g, -0.0420569 * r + 1.0420571 * g, -0.0196376 * r - 0.0786361 * g + 1.0982735 * b)
    }

    /// The sRGB color closest per channel (P3 colors outside sRGB are clipped).
    var clippedToSRGB: NNColor {
        let (r, g, b) = linearSRGB
        return NNColor(r: Self.clamp(Self.gamma(r)), g: Self.clamp(Self.gamma(g)), b: Self.clamp(Self.gamma(b)), a: a)
    }

    /// From linear sRGB: an sRGB color when in gamut, else Display P3 (unclipped outside it), like the converter.
    init(linearSRGB c: (Double, Double, Double), alpha: Double) {
        let eps = 0.0005
        if [c.0, c.1, c.2].allSatisfy({ $0 >= -eps && $0 <= 1 + eps }) {
            self.init(r: Self.clamp(Self.gamma(c.0)), g: Self.clamp(Self.gamma(c.1)), b: Self.clamp(Self.gamma(c.2)), a: alpha)
        } else {
            let p = (0.8224621 * c.0 + 0.177538 * c.1, 0.0331941 * c.0 + 0.9668058 * c.1, 0.0170827 * c.0 + 0.0723974 * c.1 + 0.9105199 * c.2)
            let inP3 = [p.0, p.1, p.2].allSatisfy { $0 >= -eps && $0 <= 1 + eps }, f = { (v: Double) in inP3 ? Self.clamp(Self.gamma(v)) : Self.gamma(v) }
            self.init(r: f(p.0), g: f(p.1), b: f(p.2), a: alpha, displayP3: true)
        }
    }

    private static func clamp(_ v: Double) -> Double { min(1, max(0, v)) }

    /// The CSS named colors (CSS Color 4 §6.1), the one table for runtime CSS text: inline styles (`background: "white"`,
    /// `linear-gradient(red, rebeccapurple)`), SVG presentation attributes and files (`fill="steelblue"`). The converter's
    /// colors arrive resolved; a converter test checks this table (and its Kotlin twin) against lightningcss's.
    static let named: [String: NNColor] = {
        let words = (
        "aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc " +
        "bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a " +
        "burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed " +
        "cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b " +
        "darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b " +
        "darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a " +
        "darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 " +
        "darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff " +
        "firebrick b22222 floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff " +
        "gold ffd700 goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 " +
        "hotpink ff69b4 indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa " +
        "lavenderblush fff0f5 lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 " +
        "lightcyan e0ffff lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 " +
        "lightpink ffb6c1 lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 " +
        "lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 " +
        "magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 " +
        "mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a " +
        "mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 " +
        "moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 " +
        "orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee " +
        "palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd " +
        "powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 " +
        "saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d " +
        "silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa " +
        "springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 " +
        "violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32").split(separator: " ")
        var m: [String: NNColor] = [:]
        for i in stride(from: 0, to: words.count - 1, by: 2) { m[String(words[i])] = NNColor(hex: "#" + words[i + 1]) }
        return m
    }()

    /// `hsl()` (CSS Color 4 §7): hue in degrees, saturation and lightness 0…1.
    init(hue h: Double, saturation s: Double, lightness l: Double, alpha: Double) {
        let hue = (h.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
        let s = Self.clamp(s), l = Self.clamp(l)
        func f(_ n: Double) -> Double {
            let k = (n + hue / 30).truncatingRemainder(dividingBy: 12)
            return l - s * min(l, 1 - l) * max(-1, min(k - 3, 9 - k, 1))
        }
        self.init(r: f(0), g: f(8), b: f(4), a: alpha)
    }

    /// `hwb()` (CSS Color 4 §8): the hue's pure color with whiteness and blackness 0…1 (a gray when they sum to 1 or more).
    init(hue h: Double, whiteness w: Double, blackness b: Double, alpha: Double) {
        let w = Self.clamp(w), b = Self.clamp(b)
        if w + b >= 1 { let g = w / (w + b); self.init(r: g, g: g, b: g, a: alpha); return }
        let c = NNColor(hue: h, saturation: 1, lightness: 0.5, alpha: alpha)
        self.init(r: c.r * (1 - w - b) + w, g: c.g * (1 - w - b) + w, b: c.b * (1 - w - b) + w, a: alpha)
    }

    var oklab: (Double, Double, Double) {
        let (r, g, b) = linearSRGB
        let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
        let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
        let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
        return (0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
                1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
                0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s)
    }

    init(oklab: (Double, Double, Double), alpha: Double) {
        let (L, a, b) = oklab
        let l = pow(L + 0.3963377774 * a + 0.2158037573 * b, 3)
        let m = pow(L - 0.1055613458 * a - 0.0638541728 * b, 3)
        let s = pow(L - 0.0894841775 * a - 1.2914855480 * b, 3)
        self.init(linearSRGB: (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                               -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                               -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s), alpha: alpha)
    }

    /// CIE XYZ (D65 white) → sRGB, or Display P3 outside it (`color(xyz-d65 …)`, and Lab through D50).
    init(xyzD65 c: (Double, Double, Double), alpha: Double) {
        self.init(linearSRGB: (3.2409699419045226 * c.0 - 1.537383177570094 * c.1 - 0.4986107602930034 * c.2,
                               -0.9692436362808796 * c.0 + 1.8759675015077202 * c.1 + 0.04155505740717559 * c.2,
                               0.05563007969699366 * c.0 - 0.20397695888897652 * c.1 + 1.0569715142428786 * c.2), alpha: alpha)
    }

    /// CIE XYZ (D50 white): Bradford-adapted to D65 (CSS Color 4 §18).
    init(xyzD50 c: (Double, Double, Double), alpha: Double) {
        self.init(xyzD65: (0.955473421488075 * c.0 - 0.02309845494876471 * c.1 + 0.06325924320057072 * c.2,
                           -0.0283697093338637 * c.0 + 1.0099953980813041 * c.1 + 0.021041441191917323 * c.2,
                           0.012314014864481998 * c.0 - 0.020507649298898964 * c.1 + 1.330365926242124 * c.2), alpha: alpha)
    }

    /// `color(a98-rgb | prophoto-rgb | rec2020 r g b)` (CSS Color 4 §10.5–10.7): the space's transfer function, then its
    /// primaries to XYZ (prophoto-rgb's are D50). nil for another space.
    init?(predefined space: String, _ c: (Double, Double, Double), alpha: Double) {
        func each(_ f: (Double) -> Double) -> (Double, Double, Double) { (f(c.0), f(c.1), f(c.2)) }
        func times(_ m: [Double], _ v: (Double, Double, Double)) -> (Double, Double, Double) {
            (m[0] * v.0 + m[1] * v.1 + m[2] * v.2, m[3] * v.0 + m[4] * v.1 + m[5] * v.2, m[6] * v.0 + m[7] * v.1 + m[8] * v.2)
        }
        switch space {
        case "a98-rgb":
            let v = each { copysign(pow(abs($0), 563.0 / 256), $0) }
            self.init(xyzD65: times([0.5766690429101305, 0.1855582379065463, 0.1882286462349947, 0.29734497525053605, 0.6273635662554661,
                                     0.0752914584939979, 0.02703136138641234, 0.07068885253582723, 0.9913375368376388], v), alpha: alpha)
        case "prophoto-rgb":
            let v = each { abs($0) <= 16.0 / 512 ? $0 / 16 : copysign(pow(abs($0), 1.8), $0) }
            self.init(xyzD50: times([0.7977666449006423, 0.13518129740053308, 0.0313477341283922, 0.2880748288194013, 0.711835234241873,
                                     0.00008993693872564, 0, 0, 0.8251046025104602], v), alpha: alpha)
        case "rec2020":
            let a = 1.09929682680944, b = 0.018053968510807
            let v = each { abs($0) < b * 4.5 ? $0 / 4.5 : copysign(pow((abs($0) + a - 1) / a, 1 / 0.45), $0) }
            self.init(xyzD65: times([0.6369580483012914, 0.14461690358620832, 0.1688809751641721, 0.2627002120112671, 0.6779980715188708,
                                     0.05930171646986196, 0, 0.028072693049087428, 1.060985057710791], v), alpha: alpha)
        default: return nil
        }
    }

    /// CIE Lab (D50, CSS Color 4 §9.3): L 0…100. Next's CSS lowers `oklch()` to a hex fallback plus `lab()` under
    /// `@supports (color: lab(0% 0 0))`, so a var's CSS text can be either; apps write it in inline styles too.
    init(lab: (Double, Double, Double), alpha: Double) {
        let (L, a, b) = lab
        let k = 24389.0 / 27, e = 216.0 / 24389
        let f1 = (L + 16) / 116, f0 = a / 500 + f1, f2 = f1 - b / 200
        let x = f0 * f0 * f0 > e ? f0 * f0 * f0 : (116 * f0 - 16) / k
        let y = L > k * e ? f1 * f1 * f1 : L / k
        let z = f2 * f2 * f2 > e ? f2 * f2 * f2 : (116 * f2 - 16) / k
        self.init(xyzD50: (x * 0.3457 / 0.3585, y, z * (1 - 0.3457 - 0.3585) / 0.3585), alpha: alpha)
    }

    /// The color's channels in a space, as a relative color's channel keywords read them (CSS Color 5 §4.1): `rgb`
    /// r g b 0…255, `hsl` h s l and `hwb` h w b (degrees, 0…100), `lab`/`lch` (L 0…100), `oklab`/`oklch` (L 0…1), and
    /// `color()`'s spaces (r g b 0…1; x y z), each with `alpha`. Unclipped: a P3 color has sRGB channels outside 0…1.
    /// nil for an unknown space.
    func channels(in space: String) -> [String: Double]? {
        func times(_ m: [Double], _ v: (Double, Double, Double)) -> (Double, Double, Double) {
            (m[0] * v.0 + m[1] * v.1 + m[2] * v.2, m[3] * v.0 + m[4] * v.1 + m[5] * v.2, m[6] * v.0 + m[7] * v.1 + m[8] * v.2)
        }
        func polar(_ a: Double, _ b: Double) -> (Double, Double) {
            var h = atan2(b, a) * 180 / .pi
            if h < 0 { h += 360 }
            return ((a * a + b * b).squareRoot(), h)
        }
        let lin = linearSRGB
        let xyz65 = times([0.41239079926595934, 0.357584339383878, 0.1804807884018343, 0.21263900587151027, 0.715168678767756,
                           0.07219231536073371, 0.01933081871559182, 0.11919477979462598, 0.9505321522496607], lin)
        func xyz50() -> (Double, Double, Double) {
            times([1.0479297925449969, 0.022946870601609652, -0.05019226628920524, 0.02962780877005599, 0.9904344267538799,
                   -0.017073799063418826, -0.009243040646204504, 0.015055191490298152, 0.7518742814281371], xyz65)
        }
        func lab() -> (Double, Double, Double) {
            let d = xyz50(), e = 216.0 / 24389, k = 24389.0 / 27
            func f(_ v: Double) -> Double { v > e ? cbrt(v) : (k * v + 16) / 116 }
            let f0 = f(d.0 / (0.3457 / 0.3585)), f1 = f(d.1), f2 = f(d.2 / ((1 - 0.3457 - 0.3585) / 0.3585))
            return (116 * f1 - 16, 500 * (f0 - f1), 200 * (f1 - f2))
        }
        let srgb = (Self.gamma(lin.0), Self.gamma(lin.1), Self.gamma(lin.2))
        var c: [String: Double] = ["alpha": a]
        switch space {
        case "rgb", "rgba": c["r"] = srgb.0 * 255; c["g"] = srgb.1 * 255; c["b"] = srgb.2 * 255
        case "hsl", "hsla", "hwb":
            let (r, g, b) = srgb
            let hi = max(r, g, b), lo = min(r, g, b), l = (hi + lo) / 2, d = hi - lo
            var h = 0.0, sat = 0.0
            if d != 0 {
                sat = l == 0 || l == 1 ? 0 : (hi - l) / min(l, 1 - l)
                h = hi == r ? (g - b) / d + (g < b ? 6 : 0) : hi == g ? (b - r) / d + 2 : (r - g) / d + 4
                h *= 60
            }
            if sat < 0 { h += 180; sat = abs(sat) }
            if h >= 360 { h -= 360 }
            if space == "hwb" { c["h"] = h; c["w"] = lo * 100; c["b"] = (1 - hi) * 100 } else { c["h"] = h; c["s"] = sat * 100; c["l"] = l * 100 }
        case "lab", "lch":
            let (L, x, y) = lab()
            if space == "lab" { c["l"] = L; c["a"] = x; c["b"] = y } else { let (ch, h) = polar(x, y); c["l"] = L; c["c"] = ch; c["h"] = h }
        case "oklab", "oklch":
            let (L, x, y) = oklab
            if space == "oklab" { c["l"] = L; c["a"] = x; c["b"] = y } else { let (ch, h) = polar(x, y); c["l"] = L; c["c"] = ch; c["h"] = h }
        case "xyz", "xyz-d65", "xyz-d50":
            let v = space == "xyz-d50" ? xyz50() : xyz65
            c["x"] = v.0; c["y"] = v.1; c["z"] = v.2
        default:
            let v: (Double, Double, Double)
            switch space {
            case "srgb": v = srgb
            case "srgb-linear": v = lin
            case "display-p3", "display-p3-linear":
                let p = times([2.4934969119414263, -0.9313836179191242, -0.40271078445071684, -0.8294889695615749, 1.7626640603183465,
                               0.023624685841943587, 0.03584583024378447, -0.07617238926804182, 0.9568845240076872], xyz65)
                v = space == "display-p3" ? (Self.gamma(p.0), Self.gamma(p.1), Self.gamma(p.2)) : p
            case "a98-rgb":
                let p = times([2.0415879038107465, -0.5650069742788596, -0.34473135077832956, -0.9692436362808795, 1.8759675015077202,
                               0.04155505740717557, 0.013444280632031142, -0.11836239223101838, 1.0151749943912054], xyz65)
                func g(_ x: Double) -> Double { copysign(pow(abs(x), 256.0 / 563), x) }
                v = (g(p.0), g(p.1), g(p.2))
            case "prophoto-rgb":
                let p = times([1.3457868816471583, -0.25557208737979464, -0.05110186497554526, -0.5446307051249019, 1.5082477428451468,
                               0.02052744743642139, 0, 0, 1.2119675456389452], xyz50())
                func g(_ x: Double) -> Double { abs(x) >= 1.0 / 512 ? copysign(pow(abs(x), 1 / 1.8), x) : 16 * x }
                v = (g(p.0), g(p.1), g(p.2))
            case "rec2020":
                let p = times([1.716651187971268, -0.355670783776392, -0.253366281373660, -0.666684351832489, 1.616481236634939,
                               0.0157685458139111, 0.017639857445311, -0.042770613257809, 0.942103121235474], xyz65)
                let al = 1.09929682680944, be = 0.018053968510807
                func g(_ x: Double) -> Double { abs(x) > be ? copysign(al * pow(abs(x), 0.45) - (al - 1), x) : 4.5 * x }
                v = (g(p.0), g(p.1), g(p.2))
            default: return nil
            }
            c["r"] = v.0; c["g"] = v.1; c["b"] = v.2
        }
        return c
    }

    /// `color-mix(in <space>, self p1, other p2)` with premultiplied alpha (CSS Color 5 §2); p1 + p2 = 1 here, the
    /// caller applies the alpha multiplier when the percentages sum to less than 100%.
    func mixed(with other: NNColor, weight p1: Double, in space: String, hue method: String = "shorter") -> NNColor {
        let p2 = 1 - p1
        let alpha = a * p1 + other.a * p2
        guard alpha > 0 else { return .clear }
        // transparent contributes nothing once premultiplied: the mix keeps the other color (exact in any space)
        if other.a == 0 { var c = self; c.a = alpha; return c }
        if a == 0 { var c = other; c.a = alpha; return c }
        func mix(_ x: (Double, Double, Double), _ y: (Double, Double, Double)) -> (Double, Double, Double) {
            ((x.0 * a * p1 + y.0 * other.a * p2) / alpha, (x.1 * a * p1 + y.1 * other.a * p2) / alpha, (x.2 * a * p1 + y.2 * other.a * p2) / alpha)
        }
        switch space {
        case "srgb":
            guard displayP3 || other.displayP3 else {
                let c = mix((r, g, b), (other.r, other.g, other.b))
                return NNColor(r: c.0, g: c.1, b: c.2, a: alpha)
            }
            // a Display P3 color mixes by its extended sRGB channels (its own are P3's), and the mix stays unclipped
            func srgb(_ x: NNColor) -> (Double, Double, Double) { let l = x.linearSRGB; return (Self.gamma(l.0), Self.gamma(l.1), Self.gamma(l.2)) }
            let c = mix(srgb(self), srgb(other))
            return NNColor(linearSRGB: (Self.linear(c.0), Self.linear(c.1), Self.linear(c.2)), alpha: alpha)
        case "srgb-linear": return NNColor(linearSRGB: mix(linearSRGB, other.linearSRGB), alpha: alpha)
        case "oklab": return NNColor(oklab: mix(oklab, other.oklab), alpha: alpha) // Tailwind's
        default:
            return mixedChannels(with: other, p1: p1, alpha: alpha, in: space, hue: method) ?? NNColor(oklab: mix(oklab, other.oklab), alpha: alpha)
        }
    }

    /// The other interpolation spaces (CSS Color 4 §12): each color's channels in the space (as a relative color reads
    /// them), premultiplied by alpha but the hue; a polar space's hue by its interpolation method (§12.4: shorter by
    /// default), a powerless hue (no chroma) taking the other color's (§12.2); then the space's color function.
    private func mixedChannels(with other: NNColor, p1: Double, alpha: Double, in space: String, hue method: String) -> NNColor? {
        let polar: [String: (keys: [String], hue: Int)] = ["hsl": (["h", "s", "l"], 0), "hwb": (["h", "w", "b"], 0),
                                                           "lch": (["l", "c", "h"], 2), "oklch": (["l", "c", "h"], 2)]
        let keys = polar[space]?.keys ?? (space == "lab" ? ["l", "a", "b"] : space.hasPrefix("xyz") ? ["x", "y", "z"] : ["r", "g", "b"])
        guard space != "display-p3-linear", let x = channels(in: space), let y = other.channels(in: space) else { return nil }
        func powerless(_ c: [String: Double]) -> Bool {
            switch space {
            case "hsl": return (c["s"] ?? 0) < 1e-4
            case "hwb": return (c["w"] ?? 0) + (c["b"] ?? 0) >= 100 - 1e-4
            case "lch": return (c["c"] ?? 0) < 1e-3
            default: return (c["c"] ?? 0) < 1e-5 // oklch
            }
        }
        let p2 = 1 - p1
        var out: [Double] = []
        for (i, k) in keys.enumerated() {
            guard var u = x[k], var v = y[k] else { return nil }
            if let h = polar[space]?.hue, h == i {
                if powerless(x) && !powerless(y) { u = v } else if powerless(y) && !powerless(x) { v = u }
                let d = v - u
                switch method {
                case "longer": if d > 0 && d < 180 { u += 360 } else if d > -180 && d <= 0 { v += 360 }
                case "increasing": if v < u { v += 360 }
                case "decreasing": if u < v { u += 360 }
                default: if d > 180 { u += 360 } else if d < -180 { v += 360 }
                }
                let m = (u * p1 + v * p2).truncatingRemainder(dividingBy: 360)
                out.append(m < 0 ? m + 360 : m)
            } else {
                out.append((u * a * p1 + v * other.a * p2) / alpha)
            }
        }
        let tokens: [NNCSSText.Token] = out.map { .number($0, unit: "") } + [.op("/"), .number(alpha, unit: "")]
        let fn: NNCSSText.Token = polar[space] != nil || space == "lab" ? .function(space, [tokens]) : .function("color", [[.ident(space)] + tokens])
        return NNCSSText.color(fn, current: .black)
    }
}

/// A CSS filter color matrix: rgb' = M · [r g b 1] and a' = a · alpha (Filter Effects 1 §12, applied to sRGB values).
/// A colour goes through the functions one after the other, each result clamped to [0, 1] as each filter primitive's
/// is (`brightness(1.25) contrast(1.5)`: the brightened channels clip before the contrast); `m` is their product,
/// unclamped (raster pictures and backdrops take it as one matrix).
public struct NNColorMatrix: Equatable, Sendable {
    /// Row-major 3×4.
    var m: [Double]
    var alpha: Double
    /// The functions' own matrices in order (12 numbers then alpha each), when there are two or more.
    var stages: [[Double]] = []

    public static let identity = NNColorMatrix(m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], alpha: 1)
    public var isIdentity: Bool { self == .identity }

    /// The matrix of one filter function (`["grayscale", 1]`…); nil for blur and drop-shadow.
    init?(function name: String, _ v: Double) {
        let lr = 0.2126, lg = 0.7152, lb = 0.0722
        alpha = 1
        switch name {
        case "grayscale", "saturate":
            let s = name == "grayscale" ? 1 - min(v, 1) : v
            m = [lr + (1 - lr) * s, lg - lg * s, lb - lb * s, 0,
                 lr - lr * s, lg + (1 - lg) * s, lb - lb * s, 0,
                 lr - lr * s, lg - lg * s, lb + (1 - lb) * s, 0]
        case "sepia":
            let s = 1 - min(v, 1)
            m = [0.393 + 0.607 * s, 0.769 - 0.769 * s, 0.189 - 0.189 * s, 0,
                 0.349 - 0.349 * s, 0.686 + 0.314 * s, 0.168 - 0.168 * s, 0,
                 0.272 - 0.272 * s, 0.534 - 0.534 * s, 0.131 + 0.869 * s, 0]
        case "hue-rotate":
            let c = cos(v * .pi / 180), s = sin(v * .pi / 180)
            m = [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0,
                 0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283, 0,
                 0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0]
        case "invert":
            let k = min(v, 1)
            m = [1 - 2 * k, 0, 0, k, 0, 1 - 2 * k, 0, k, 0, 0, 1 - 2 * k, k]
        case "brightness": m = [v, 0, 0, 0, 0, v, 0, 0, 0, 0, v, 0]
        case "contrast":
            let o = 0.5 - 0.5 * v
            m = [v, 0, 0, o, 0, v, 0, o, 0, 0, v, o]
        case "opacity":
            m = NNColorMatrix.identity.m
            alpha = min(v, 1)
        default: return nil
        }
    }

    init(m: [Double], alpha: Double) { self.m = m; self.alpha = alpha }

    /// `self` applied after `first`.
    func after(_ first: NNColorMatrix) -> NNColorMatrix {
        if first.isIdentity { return self }
        if isIdentity { return first }
        var product = composed(first)
        product.stages = first.stageList + stageList
        return product
    }

    private var stageList: [[Double]] { stages.isEmpty ? [m + [alpha]] : stages }

    private func composed(_ first: NNColorMatrix) -> NNColorMatrix {
        var out = [Double](repeating: 0, count: 12)
        for row in 0..<3 {
            for col in 0..<4 {
                var v = col == 3 ? m[row * 4 + 3] : 0
                for k in 0..<3 { v += m[row * 4 + k] * first.m[k * 4 + col] }
                out[row * 4 + col] = v
            }
        }
        return NNColorMatrix(m: out, alpha: alpha * first.alpha)
    }

    /// Matrix of a filter list (color functions only, in order).
    public init(filters: [NNStyleValue]) {
        var acc = NNColorMatrix.identity
        for f in filters {
            guard let parts = f.list, let name = parts.first?.keyword, let v = parts.dropFirst().first?.number,
                  let fm = NNColorMatrix(function: name, v) else { continue }
            acc = fm.after(acc)
        }
        self = acc
    }

    /// Stored in the computed style as 13 numbers (NNProp.colorFilter), then 13 per stage when there are stages.
    var value: NNStyleValue { .list((m + [alpha] + stages.flatMap { $0 }).map(NNStyleValue.number)) }

    init?(value: NNStyleValue) {
        guard let l = value.list, l.count >= 13, l.count % 13 == 0 else { return nil }
        let n = l.compactMap(\.number)
        guard n.count == l.count else { return nil }
        self.init(m: Array(n[..<12]), alpha: n[12])
        stages = stride(from: 13, to: n.count, by: 13).map { Array(n[$0..<$0 + 13]) }
    }

    /// Filters work on sRGB values (as Chrome composites them): wide-gamut colors are clipped to sRGB first.
    public func apply(_ color: NNColor) -> NNColor {
        guard !isIdentity else { return color }
        var c = color.displayP3 ? color.clippedToSRGB : color
        func clamp(_ v: Double) -> Double { min(1, max(0, v)) }
        for s in stageList {
            c = NNColor(r: clamp(s[0] * c.r + s[1] * c.g + s[2] * c.b + s[3]),
                        g: clamp(s[4] * c.r + s[5] * c.g + s[6] * c.b + s[7]),
                        b: clamp(s[8] * c.r + s[9] * c.g + s[10] * c.b + s[11]),
                        a: c.a * s[12])
        }
        return c
    }
}

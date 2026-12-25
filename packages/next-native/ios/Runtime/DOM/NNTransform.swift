// CSS transforms → CATransform3D: `translate`, `rotate` and `scale` (the individual properties Tailwind v4 uses),
// then the `transform` list, all around `transform-origin` (CSS Transforms 1 §6, Transforms 2 §5–6), in 3D.
// The layer's anchor stays at its center (views are positioned with bounds + center), so the origin is folded in.
//
// 3D (Transforms 2): a box is drawn as a plane, so each box's 4×4 matrix is projected to the 3×3 homography that maps
// its plane (z = 0) onto its parent's: exact for a flat box, and the same math on both runtimes (render/NNTransform.kt).
// The parent's `perspective` (around `perspective-origin`) premultiplies its children's matrices. A parent whose used
// `transform-style` is preserve-3d puts its children in its own 3D rendering context: a child's matrix is accumulated
// up to the context's root (Transforms 2 §6.1) and drawn relative to the parent's projected plane. No depth sorting:
// the boxes paint in document order. `backface-visibility: hidden` hides a box whose accumulated matrix shows its back.

import QuartzCore
import yoga

/// A 4×4 matrix in CSS's convention (column vectors, `m[row * 4 + col]`).
struct NNMatrix4: Equatable {
    var m: [Double]
    static let identity = NNMatrix4(m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    var isIdentity: Bool { self == Self.identity }

    static func * (a: NNMatrix4, b: NNMatrix4) -> NNMatrix4 {
        var r = [Double](repeating: 0, count: 16)
        for i in 0..<4 { for j in 0..<4 { var s = 0.0; for k in 0..<4 { s += a.m[i * 4 + k] * b.m[k * 4 + j] }; r[i * 4 + j] = s } }
        return NNMatrix4(m: r)
    }
    static func translate(_ x: Double, _ y: Double, _ z: Double = 0) -> NNMatrix4 {
        NNMatrix4(m: [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1])
    }
    static func scale(_ x: Double, _ y: Double, _ z: Double = 1) -> NNMatrix4 {
        NNMatrix4(m: [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1])
    }
    /// `rotate3d(x, y, z, deg)` (Transforms 2 §12): clockwise looking along the axis towards the origin, y down.
    static func rotate(_ x: Double, _ y: Double, _ z: Double, deg: Double) -> NNMatrix4 {
        let len = (x * x + y * y + z * z).squareRoot()
        guard len > 0 else { return identity }
        let (u, v, w) = (x / len, y / len, z / len), a = deg * .pi / 180
        let (c, s) = (cos(a), sin(a)), t = 1 - c
        return NNMatrix4(m: [t * u * u + c, t * u * v - s * w, t * u * w + s * v, 0,
                             t * u * v + s * w, t * v * v + c, t * v * w - s * u, 0,
                             t * u * w - s * v, t * v * w + s * u, t * w * w + c, 0,
                             0, 0, 0, 1])
    }
    /// The 4×4 determinant (Laplace expansion by 2×2 minors of the top and bottom rows).
    var determinant: Double {
        let a = m
        let s0 = a[0] * a[5] - a[4] * a[1], s1 = a[0] * a[6] - a[4] * a[2], s2 = a[0] * a[7] - a[4] * a[3]
        let s3 = a[1] * a[6] - a[5] * a[2], s4 = a[1] * a[7] - a[5] * a[3], s5 = a[2] * a[7] - a[6] * a[3]
        let c5 = a[10] * a[15] - a[14] * a[11], c4 = a[9] * a[15] - a[13] * a[11], c3 = a[9] * a[14] - a[13] * a[10]
        let c2 = a[8] * a[15] - a[12] * a[11], c1 = a[8] * a[14] - a[12] * a[10], c0 = a[8] * a[13] - a[12] * a[9]
        return s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0
    }
    /// `perspective(d)`: d below 1px is 1px (Transforms 2 §12), 0 is `none` (NNCSSText parses a length as at least 1px).
    static func perspective(_ d: Double) -> NNMatrix4 {
        guard d != 0 else { return identity }
        var p = identity
        p.m[14] = -1 / max(d, 1)
        return p
    }

    /// The homography mapping the plane z = 0 through the matrix (rows x, y, w; columns x, y, 1), as a 4×4 that keeps z.
    var projected: NNMatrix4 {
        NNMatrix4(m: [m[0], m[1], 0, m[3], m[4], m[5], 0, m[7], 0, 0, 1, 0, m[12], m[13], 0, m[15]])
    }

    /// The inverse of a projected matrix (its 3×3 homography), nil when singular (a plane seen edge-on).
    var projectedInverse: NNMatrix4? {
        let (a, b, c, d, e, f, g, h, i) = (m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15])
        let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
        guard abs(det) > 1e-12 else { return nil }
        let k = 1 / det
        return NNMatrix4(m: [(e * i - f * h) * k, (c * h - b * i) * k, 0, (b * f - c * e) * k,
                             (f * g - d * i) * k, (a * i - c * g) * k, 0, (c * d - a * f) * k,
                             0, 0, 1, 0,
                             (d * h - e * g) * k, (b * g - a * h) * k, 0, (a * e - b * d) * k])
    }

    /// Whether the plane shows its back (Chromium's `IsBackFaceVisible`: the inverse's m33 is negative).
    var isBackFaceVisible: Bool {
        // m33 of the inverse = cofactor(2, 2) / det
        func det3(_ r: [Int], _ c: [Int]) -> Double {
            let x = { (i: Int, j: Int) in self.m[r[i] * 4 + c[j]] }
            return x(0, 0) * (x(1, 1) * x(2, 2) - x(1, 2) * x(2, 1)) - x(0, 1) * (x(1, 0) * x(2, 2) - x(1, 2) * x(2, 0))
                + x(0, 2) * (x(1, 0) * x(2, 1) - x(1, 1) * x(2, 0))
        }
        let cof22 = det3([0, 1, 3], [0, 1, 3])
        var det = 0.0
        for j in 0..<4 {
            let cols = (0..<4).filter { $0 != j }
            det += (j % 2 == 0 ? 1 : -1) * m[j] * det3([1, 2, 3], cols)
        }
        guard abs(det) > 1e-12 else { return false }
        return cof22 / det < 0
    }

    /// As a layer transform: CATransform3D's row vectors, around the layer's center `c` instead of its top-left.
    func layerTransform(center c: CGPoint) -> CATransform3D {
        let t = NNMatrix4.translate(-Double(c.x), -Double(c.y)) * self * NNMatrix4.translate(Double(c.x), Double(c.y))
        let n = t.m.map { CGFloat($0) }
        return CATransform3D(m11: n[0], m12: n[4], m13: n[8], m14: n[12], m21: n[1], m22: n[5], m23: n[9], m24: n[13],
                             m31: n[2], m32: n[6], m33: n[10], m34: n[14], m41: n[3], m42: n[7], m43: n[11], m44: n[15])
    }
}

enum NNTransform {
    /// What a box's 3D matrix needs from its parent (`context(_:)`): nil when the parent adds nothing.
    struct Context: Equatable {
        /// The parent's accumulated matrix when it keeps a 3D rendering context (preserve-3d), else the identity.
        var base: NNMatrix4
        /// The parent's perspective matrix in the parent's coordinates (identity without `perspective`).
        var perspective: NNMatrix4
        /// The box's offset in its parent (its border box's top-left in the parent's border box).
        var offset: CGPoint
        /// Whether the box hides its back (`backface-visibility: hidden`).
        var backfaceHidden: Bool
        /// Whether the box keeps a 3D rendering context for its own children (its used transform-style is preserve-3d).
        var preserves = false
    }

    /// The layer transform for a box of `size`; `list` replaces the `transform` property (keyframes); `context` is the
    /// box's 3D context (`context(_:)`); `reference` its transform-box when not the border box (`reference(_:_:)`).
    static func matrix(_ s: NNComputedStyle, size: CGSize, list: [NNStyleValue]? = nil, translate: NNStyleValue? = nil,
                       rotate: NNStyleValue? = nil, scale: NNStyleValue? = nil, origin: NNStyleValue? = nil, context: Context? = nil,
                       reference: CGRect? = nil) -> CATransform3D {
        // most boxes: no transform and no 3D context (no matrix built)
        if context == nil, list == nil, translate == nil, rotate == nil, scale == nil, isIdentity(s) { return CATransform3DIdentity }
        let local = local(s, size: size, list: list, translate: translate, rotate: rotate, scale: scale, origin: origin, reference: reference)
        let drawn = context.map { project(local, $0) } ?? local.projected
        if drawn.isIdentity { return CATransform3DIdentity }
        return drawn.layerTransform(center: CGPoint(x: size.width / 2, y: size.height / 2))
    }

    /// A CSS box's reference box for its transform (Transforms 1 §6.1 `transform-box`) in its border box's coordinates:
    /// the content box for content-box and fill-box; nil for the border box (border-box, stroke-box, view-box, and the
    /// invalid padding-box: not a transform-box value, as Chrome). Used padding and borders (Yoga's), so a % padding counts.
    static func reference(_ s: NNComputedStyle, _ box: NNBox?) -> CGRect? {
        guard let k = s[.transformBox].keyword, k == "content-box" || k == "fill-box", let box,
              !isIdentity(s) else { return nil }
        let e = { (edge: YGEdge) in CGFloat(YGNodeLayoutGetBorder(box.yoga, edge) + YGNodeLayoutGetPadding(box.yoga, edge)) }
        let f = box.layoutFrame
        guard !f.isNull else { return nil }
        return CGRect(x: e(.left), y: e(.top), width: max(f.width - e(.left) - e(.right), 0), height: max(f.height - e(.top) - e(.bottom), 0))
    }

    /// The box's own matrix in its coordinates (origin top-left), `transform-origin` folded in; `reference` the
    /// transform-box when it is not the border box (`reference(_:_:)`: its size resolves the percentages, its origin
    /// moves `transform-origin`).
    static func local(_ s: NNComputedStyle, size box: CGSize, list: [NNStyleValue]? = nil, translate: NNStyleValue? = nil,
                      rotate: NNStyleValue? = nil, scale: NNStyleValue? = nil, origin replaced: NNStyleValue? = nil, reference: CGRect? = nil) -> NNMatrix4 {
        let size = reference?.size ?? box
        var m = NNMatrix4.identity
        if let t = (translate ?? s[.translate]).list, t.count >= 2 {
            m = m * .translate(Double(length(t[0], size.width)), Double(length(t[1], size.height)), t.count > 2 ? Double(length(t[2], 0)) : 0)
        }
        switch rotate ?? s[.rotate] {
        case .number(let deg): m = m * .rotate(0, 0, 1, deg: deg)
        case .list(let r) where r.count == 4: m = m * .rotate(r[0].number ?? 0, r[1].number ?? 0, r[2].number ?? 0, deg: r[3].number ?? 0)
        default: break
        }
        if let f = (scale ?? s[.scale]).list, f.count == 2 { m = m * .scale(f[0].number ?? 1, f[1].number ?? 1) }
        else if let f = (scale ?? s[.scale]).list, f.count == 3 { m = m * .scale(f[0].number ?? 1, f[1].number ?? 1, f[2].number ?? 1) }
        for fn in list ?? s[.transform].list ?? [] { m = m * function(fn, size: size) }
        guard !m.isIdentity else { return m }
        // a matrix that is not invertible does not display the box (Transforms 1 §6; `scale: 1 1 0` too, which the
        // projection to its plane would keep)
        if abs(m.determinant) < 1e-12 { return .scale(0, 0, 0) }
        let origin = (replaced ?? s[.transformOrigin]).list ?? [] // (`replaced`: a transition's, px)
        let ox = Double(reference?.minX ?? 0) + (origin.count >= 2 ? Double(length(origin[0], size.width)) : Double(size.width / 2))
        let oy = Double(reference?.minY ?? 0) + (origin.count >= 2 ? Double(length(origin[1], size.height)) : Double(size.height / 2))
        let oz = origin.count > 2 ? Double(length(origin[2], 0)) : 0
        return .translate(ox, oy, oz) * m * .translate(-ox, -oy, -oz)
    }

    /// The drawn matrix of a box whose local matrix is `local`, relative to its parent's plane (CSS coordinates). A hidden
    /// back hides a flat box with its (flattened) children: scale 0. A preserve-3d box's children are in the 3D context,
    /// each facing its own way (Transforms 2 §6.1, Chrome): its plane stays and only its own painting goes
    /// (`hidesOwnPainting`).
    static func project(_ local: NNMatrix4, _ c: Context) -> NNMatrix4 {
        let o = NNMatrix4.translate(Double(c.offset.x), Double(c.offset.y))
        let accumulated = c.base * c.perspective * o * local
        if c.backfaceHidden, !c.preserves, accumulated.isBackFaceVisible { return .scale(0, 0) }
        guard !c.base.isIdentity, let inverse = c.base.projected.projectedInverse else {
            return (NNMatrix4.translate(-Double(c.offset.x), -Double(c.offset.y)) * c.perspective * o * local).projected
        }
        return NNMatrix4.translate(-Double(c.offset.x), -Double(c.offset.y)) * inverse * accumulated.projected
    }

    /// A box's 3D context from its parent box: nil when the parent has no perspective and no preserve-3d and the box
    /// does not hide its back (the common case: the matrix is the box's own).
    static func context(_ box: NNBox) -> Context? {
        guard let s = box.view.style else { return nil }
        let hidden = s[.backfaceVisibility].keyword == "hidden"
        guard let parent = box.parentBox, let ps = parent.view.style else {
            return hidden ? Context(base: .identity, perspective: .identity, offset: .zero, backfaceHidden: true, preserves: preserves3D(s)) : nil
        }
        let preserves = preserves3D(ps)
        let perspective = perspectiveMatrix(ps, size: parent.layoutFrame.size)
        guard hidden || preserves || perspective != nil else { return nil }
        let f = box.layoutFrame
        return Context(base: preserves ? accumulated(parent) : .identity, perspective: perspective ?? .identity,
                       offset: f.isNull ? .zero : f.origin, backfaceHidden: hidden, preserves: hidden && preserves3D(s))
    }

    /// A preserve-3d box with `backface-visibility: hidden` showing its back: its own painting is hidden, its 3D-context
    /// children still draw (`project`).
    static func hidesOwnPainting(_ box: NNBox) -> Bool {
        guard let s = box.view.style, s[.backfaceVisibility].keyword == "hidden", s[.transformStyle].keyword == "preserve-3d",
              let c = context(box), c.preserves else { return false }
        let f = box.layoutFrame
        let o = NNMatrix4.translate(Double(c.offset.x), Double(c.offset.y))
        return (c.base * c.perspective * o * local(s, size: f.isNull ? .zero : f.size)).isBackFaceVisible
    }

    /// The box's matrix relative to the root of its 3D rendering context.
    private static func accumulated(_ box: NNBox, depth: Int = 0) -> NNMatrix4 {
        guard let s = box.view.style else { return .identity }
        let f = box.layoutFrame, size = f.isNull ? .zero : f.size
        let own = NNMatrix4.translate(Double(f.isNull ? 0 : f.minX), Double(f.isNull ? 0 : f.minY)) * local(s, size: size)
        guard let parent = box.parentBox, let ps = parent.view.style else { return own }
        let p = perspectiveMatrix(ps, size: parent.layoutFrame.size) ?? .identity
        return (depth < 32 && preserves3D(ps) ? accumulated(parent, depth: depth + 1) : .identity) * p * own
    }

    /// The perspective matrix of a box (Transforms 2 §6.2), nil without `perspective`.
    static func perspectiveMatrix(_ s: NNComputedStyle, size: CGSize) -> NNMatrix4? {
        guard let d = s[.perspective].number else { return nil }
        let o = s[.perspectiveOrigin].list ?? []
        let ox = o.count == 2 ? Double(length(o[0], size.width)) : Double(size.width / 2)
        let oy = o.count == 2 ? Double(length(o[1], size.height)) : Double(size.height / 2)
        return .translate(ox, oy) * .perspective(max(d, 1)) * .translate(-ox, -oy) // `perspective: 0` is 1px (Transforms 2 §6.2)
    }

    /// Whether a box's style reaches its children's matrices: `perspective` or `transform-style: preserve-3d`.
    static func affectsChildren(_ s: NNComputedStyle?) -> Bool {
        guard let s else { return false }
        return s[.perspective].number != nil || s[.transformStyle].keyword == "preserve-3d"
    }

    /// The used `transform-style` is preserve-3d: grouping properties flatten (Transforms 2 §6.1: overflow other than
    /// visible or clip, opacity, filter, clip-path, mask).
    static func preserves3D(_ s: NNComputedStyle) -> Bool {
        guard s[.transformStyle].keyword == "preserve-3d" else { return false }
        let overflows = [s[.overflowX].keyword, s[.overflowY].keyword].allSatisfy { $0 == nil || $0 == "visible" || $0 == "clip" }
        return overflows && (s[.opacity].number ?? 1) >= 1 && (s[.filter].list ?? []).isEmpty && s[.clipPath] == .keyword("none")
            && s[.mask] == .keyword("none") && s[.maskImage].list == nil
    }

    /// Whether the style transforms the box at all.
    static func isIdentity(_ s: NNComputedStyle) -> Bool {
        s[.translate].list == nil && s[.rotate].number == nil && s[.rotate].list == nil && s[.scale].list == nil && (s[.transform].list ?? []).isEmpty
    }

    static func length(_ v: NNStyleValue, _ basis: CGFloat) -> CGFloat {
        switch v {
        case .number(let n): return CGFloat(n)
        case .percent(let p): return CGFloat(p) / 100 * basis
        // min()/max() of a percentage (NNCSSText.translation)
        case .list(let parts) where parts.first?.keyword != nil: return CGFloat(NNEnvLength.resolve(v, basis: Double(basis)) ?? 0)
        case .list(let parts): return parts.reduce(0) { $0 + length($1, basis) } // `calc(100% + 4px)` (NNCSSText.plain)
        default: return 0
        }
    }

    /// One normalized function of NNCSSText (`["translate", x, y]`, `["rotate", deg]`…).
    static func function(_ fn: NNStyleValue, size: CGSize) -> NNMatrix4 {
        guard let parts = fn.list, let name = parts.first?.keyword else { return .identity }
        let n = parts.dropFirst().map { $0.number ?? 0 }
        switch name {
        case "translate" where parts.count == 3:
            return .translate(Double(length(parts[1], size.width)), Double(length(parts[2], size.height)))
        case "translate3d" where parts.count == 4:
            return .translate(Double(length(parts[1], size.width)), Double(length(parts[2], size.height)), Double(length(parts[3], 0)))
        case "rotate" where n.count == 1: return .rotate(0, 0, 1, deg: n[0])
        case "rotate3d" where n.count == 4: return .rotate(n[0], n[1], n[2], deg: n[3])
        case "scale" where n.count == 2: return .scale(n[0], n[1])
        case "scale3d" where n.count == 3: return .scale(n[0], n[1], n[2])
        case "perspective" where n.count == 1: return .perspective(n[0])
        case "skew" where n.count == 2:
            var t = NNMatrix4.identity
            t.m[1] = tan(n[0] * .pi / 180) // x' = x + tan(ax)·y
            t.m[4] = tan(n[1] * .pi / 180) // y' = y + tan(ay)·x
            return t
        case "matrix" where n.count == 6:
            return NNMatrix4(m: [n[0], n[2], 0, n[4], n[1], n[3], 0, n[5], 0, 0, 1, 0, 0, 0, 0, 1])
        case "matrix3d" where n.count == 16: // column-major
            return NNMatrix4(m: (0..<16).map { n[($0 % 4) * 4 + $0 / 4] })
        default: return .identity
        }
    }
}

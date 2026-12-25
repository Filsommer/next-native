// CSS `border-image` (Backgrounds 3 §6): the image (`border-image-source`, a `url()` or a gradient) is cut into nine
// regions by `border-image-slice`, drawn into the border image area (the border box grown by `border-image-outset`)
// divided by `border-image-width`: corners scaled into the corners, edges and the middle (`fill`) scaled and tiled per
// `border-image-repeat` (stretch, repeat centred, round, space). It replaces the border styles' drawing. The geometry is
// here; NNBoxView draws the pieces into one layer (`layoutBorderImage`). Kotlin twin: render/NNBorderImage.kt.
import UIKit

enum NNBorderImage {
    /// One region: where it comes from in the image (natural units) and the tiles it is drawn as.
    struct Piece { var source: CGRect; var tiles: [CGRect]; var clip: CGRect }

    /// The source value when the box draws a border image (`border-image-source` other than none).
    static func source(_ s: NNComputedStyle) -> NNStyleValue? {
        guard case .object = s[.borderImageSource].list?.first else { return nil }
        return s[.borderImageSource].list?.first
    }

    /// A `<number>` factor written as `"<n>x"` by the converter (a multiple of the border width).
    private static func factor(_ v: NNStyleValue) -> CGFloat? {
        guard case .keyword(let k) = v, k.hasSuffix("x"), let n = Double(k.dropLast()) else { return nil }
        return CGFloat(n)
    }

    /// The border image area (in the box's coordinates) of a box of `size` with `borders` (top, right, bottom, left).
    static func area(_ s: NNComputedStyle, size: CGSize, borders w: [CGFloat]) -> CGRect {
        let raw = NNInlineStyle.sides(s[.borderImageOutset].list ?? [])
        let o = (0..<4).map { i -> CGFloat in
            guard i < raw.count else { return 0 }
            return max(factor(raw[i]).map { $0 * w[i] } ?? CGFloat(raw[i].number ?? 0), 0)
        }
        return CGRect(x: -o[3], y: -o[0], width: size.width + o[1] + o[3], height: size.height + o[0] + o[2])
    }

    /// The pieces of an image of `natural` size (CSS px; nil: no natural size, the area's) in the border image `area`.
    static func pieces(_ s: NNComputedStyle, area a: CGRect, borders w: [CGFloat], natural: CGSize?) -> [Piece] {
        let iw = natural?.width ?? a.width, ih = natural?.height ?? a.height
        guard a.width > 0, a.height > 0, iw > 0, ih > 0 else { return [] }
        // border-image-slice: numbers are image px, percentages of the image's size; clamped to it (initial 100%)
        let sliceList = s[.borderImageSlice].list ?? []
        let fill = sliceList.contains(.keyword("fill"))
        let rawSlice = NNInlineStyle.sides(sliceList.filter { $0 != .keyword("fill") })
        let slice = (0..<4).map { i -> CGFloat in
            let basis = i % 2 == 0 ? ih : iw
            guard i < rawSlice.count else { return basis }
            if case .percent(let p) = rawSlice[i] { return min(max(CGFloat(p) / 100 * basis, 0), basis) }
            return min(max(CGFloat(rawSlice[i].number ?? Double(basis)), 0), basis)
        }
        // border-image-width: a factor of the border width, a length, a percentage of the area, auto (the slice); scaled
        // down together when opposite sides overlap
        let rawWidth = NNInlineStyle.sides(s[.borderImageWidth].list ?? [])
        var width = (0..<4).map { i -> CGFloat in
            guard i < rawWidth.count else { return w[i] }
            let v = rawWidth[i]
            if let f = factor(v) { return f * w[i] }
            if case .percent(let p) = v { return CGFloat(p) / 100 * (i % 2 == 0 ? a.height : a.width) }
            if v == .keyword("auto") { return slice[i] }
            return max(CGFloat(v.number ?? 0), 0)
        }
        let f = min(1, width[1] + width[3] > 0 ? a.width / (width[1] + width[3]) : 1, width[0] + width[2] > 0 ? a.height / (width[0] + width[2]) : 1)
        width = width.map { $0 * f }
        let repeatList = s[.borderImageRepeat].list?.compactMap(\.keyword) ?? []
        let rh = repeatList.first ?? "stretch", rv = repeatList.count > 1 ? repeatList[1] : rh
        let xs = [a.minX, a.minX + width[3], a.maxX - width[1], a.maxX], ys = [a.minY, a.minY + width[0], a.maxY - width[2], a.maxY]
        let sx = [0, slice[3], iw - slice[1], iw], sy = [0, slice[0], ih - slice[2], ih]
        // the scale of each edge's image: its width over its slice
        func scale(_ dst: CGFloat, _ src: CGFloat) -> CGFloat? { src > 0 && dst > 0 ? dst / src : nil }
        let top = scale(width[0], slice[0]), bottom = scale(width[2], slice[2]), left = scale(width[3], slice[3]), right = scale(width[1], slice[1])
        var out: [Piece] = []
        for j in 0..<3 {
            for i in 0..<3 {
                if i == 1, j == 1, !fill { continue }
                // slices that meet or cross leave the regions between them empty (Backgrounds 3 §6.2): tested on the
                // signed lengths (CGRect.width is the standardized, non-negative one)
                guard sx[i + 1] > sx[i], sy[j + 1] > sy[j], xs[i + 1] > xs[i], ys[j + 1] > ys[j] else { continue }
                let src = CGRect(x: sx[i], y: sy[j], width: sx[i + 1] - sx[i], height: sy[j + 1] - sy[j])
                let dst = CGRect(x: xs[i], y: ys[j], width: xs[i + 1] - xs[i], height: ys[j + 1] - ys[j])
                // the tile size per axis: corners fill their region; an edge keeps its image's ratio at the side's width
                // along its length; the middle takes the top's (bottom's) horizontal scale and the left's (right's) vertical
                var tw = dst.width, th = dst.height
                if i == 1 { tw = src.width * ((j == 0 ? top : j == 2 ? bottom : top ?? bottom) ?? 1) }
                if j == 1 { th = src.height * ((i == 0 ? left : i == 2 ? right : left ?? right) ?? 1) }
                let cols = i == 1 ? tiles(dst.minX, dst.width, tw, rh, cap: Self.axisTiles) : [(dst.minX, dst.width)]
                let rows = j == 1 ? tiles(dst.minY, dst.height, th, rv, cap: min(Self.axisTiles, max(1, Self.pieceTiles / cols.count))) : [(dst.minY, dst.height)]
                out.append(Piece(source: src, tiles: rows.flatMap { r in cols.map { CGRect(x: $0.0, y: r.0, width: $0.1, height: r.1) } }, clip: dst))
            }
        }
        return out
    }

    /// At most this many tiles along an axis, and in a piece (the middle one tiles both ways): a tiny tile (a
    /// border-image-width of 1e-5 px) asked for billions (a trap past Int, else gigabytes). A 3 px tile along a 20 000 px
    /// box is 6 667 (Chrome draws them all); 4096 a piece made the middle piece 16.7 M tiles (~1 GB). Android: the twin.
    static let axisTiles = 65536, pieceTiles = 1 << 20

    /// The tiles (start, length) along one axis of a region at `start`, `length` long, for tiles `tile` long, at most `cap`.
    private static func tiles(_ start: CGFloat, _ length: CGFloat, _ tile: CGFloat, _ mode: String, cap: Int) -> [(CGFloat, CGFloat)] {
        guard tile > 0, tile.isFinite, length.isFinite, mode != "stretch" else { return [(start, length)] }
        switch mode {
        case "round": // whole tiles, rescaled to fit
            let n = min(cap, max(1, Double((length / tile).rounded()).saturatingInt)), t = length / CGFloat(n)
            return (0..<n).map { (start + CGFloat($0) * t, t) }
        case "space": // whole tiles, the extra space around them
            let n = min(cap, Double(floor(length / tile + 1e-6)).saturatingInt)
            guard n > 0 else { return [] }
            let gap = (length - CGFloat(n) * tile) / CGFloat(n + 1)
            return (0..<n).map { (start + gap + CGFloat($0) * (tile + gap), tile) }
        default: // repeat: centred
            let first = start + length / 2 - tile / 2 - ceil((length / 2 - tile / 2) / tile) * tile
            let n = min(cap, Double(ceil((start + length - first) / tile)).saturatingInt)
            return (0..<max(n, 1)).map { (first + CGFloat($0) * tile, tile) }
        }
    }

    /// Draws `pieces` of `image` (whose pixels cover the natural size `natural`) into an image of the `area`'s size;
    /// `nearest`: scaled without smoothing (image-rendering: pixelated, crisp-edges).
    static func render(_ pieces: [Piece], image: CGImage, natural: CGSize, area: CGRect, scale: CGFloat, nearest: Bool = false) -> CGImage? {
        guard area.width > 0, area.height > 0, area.width * scale <= 8192, area.height * scale <= 8192 else { return nil }
        let kx = CGFloat(image.width) / natural.width, ky = CGFloat(image.height) / natural.height
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        // A P3 asset or a gradient drawn into extended sRGB can contain colors outside sRGB.
        if image.colorSpace?.name == CGColorSpace.sRGB {
            format.preferredRange = .standard
        }
        format.opaque = false
        return UIGraphicsImageRenderer(size: area.size, format: format).image { ctx in
            let cg = ctx.cgContext
            if nearest { cg.interpolationQuality = .none }
            cg.translateBy(x: -area.minX, y: -area.minY)
            for p in pieces {
                let px = CGRect(x: p.source.minX * kx, y: p.source.minY * ky, width: p.source.width * kx, height: p.source.height * ky).integral
                guard let cut = image.cropping(to: px) else { continue }
                let piece = UIImage(cgImage: cut)
                // tiles and the region's clip on whole pixels: adjacent tiles and pieces meet without a seam (a slice
                // edge at 66.67 px left an antialiased line of the background between two pieces: WPT border-image-calc)
                func snap(_ r: CGRect) -> CGRect {
                    let x0 = (r.minX * scale).rounded() / scale, y0 = (r.minY * scale).rounded() / scale
                    return CGRect(x: x0, y: y0, width: (r.maxX * scale).rounded() / scale - x0, height: (r.maxY * scale).rounded() / scale - y0)
                }
                cg.saveGState()
                cg.clip(to: snap(p.clip))
                for t in p.tiles { piece.draw(in: snap(t)) }
                cg.restoreGState()
            }
        }.cgImage
    }
}

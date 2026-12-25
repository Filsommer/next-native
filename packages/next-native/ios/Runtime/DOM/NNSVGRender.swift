// Paints an NNSVG drawing (DOM/NNSVG.swift) with Core Graphics, the twin of render/NNVector.kt's Canvas renderer: group
// opacity through transparency layers, clip paths, luminance masks drawn into a gray bitmap, gradients (pad, reflect and
// repeat spreads, focal radial gradients), patterns (a CGPattern drawing the tile's own content), strokes with dashes,
// non-scaling strokes, paint order and markers. Colors pass through the element's CSS filter color matrix.

import UIKit

struct NNSVGRenderer {
    /// Applied to every color (CSS filter color functions of the element and its ancestors: `invert(1)`…).
    var colors: NNColorMatrix = .identity
    /// Device ← outer viewport (CSS px): non-scaling strokes are drawn in the viewport's units.
    private var viewportCTM: CGAffineTransform = .identity
    /// The bitmap's size in pixels (masks are drawn at it); nil while drawing a pattern tile.
    private var deviceSize: CGSize?

    init(colors: NNColorMatrix = .identity) { self.colors = colors }

    /// A bitmap of `drawing` for a viewport of `size` CSS px at `scale` pixels per px (premultiplied): sRGB, which keeps
    /// sRGB colors exact (an 8-bit Display P3 bitmap moved green 0 128 0 to 0 128 2 on screen), Display P3 when the
    /// drawing paints a wide-gamut color.
    /// `image`: an SVG image (`<img>`, a CSS background), whose outer svg's background covers the viewport.
    /// `area`: the part of the view drawn (default: the viewport, 0 0 `size`); a larger one holds what an `overflow: visible`
    /// svg paints past its box (NNInlineSVGView).
    func image(_ drawing: NNSVGDrawing, size: CGSize, scale: CGFloat, image: Bool = false, area: CGRect? = nil) -> CGImage? {
        var scale = scale
        let area = area ?? CGRect(origin: .zero, size: size)
        let maxPixels: CGFloat = 16_000_000 // ~64 MB: larger drawings are drawn at a lower resolution
        if area.width * area.height * scale * scale > maxPixels { scale = sqrt(maxPixels / max(area.width * area.height, 1)) }
        scale *= Self.softScale(drawing, size, scale)
        let w = Int(ceil(area.width * scale - 0.01)), h = Int(ceil(area.height * scale - 0.01))
        guard w > 0, h > 0, let space = CGColorSpace(name: drawing.root.usesWideColor ? CGColorSpace.displayP3 : CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: scale, y: -scale) // CSS px, y down
        ctx.translateBy(x: -area.minX, y: -area.minY)
        if image, let c = drawing.background {
            ctx.setFillColor(colors.apply(c).uiColor.cgColor)
            ctx.fill(CGRect(origin: .zero, size: size))
        }
        draw(drawing, size: size, in: ctx, pixels: CGSize(width: w, height: h))
        return ctx.makeImage()
    }

    /// The resolution (of `scale`) a drawing needs that is one blurred layer (NNSVGFilterEngine.softScale) and nothing else:
    /// σ 16 pixels of the bitmap (a 1343 × 1434 backdrop blob at 3x: 16 M pixels, 64 MB, else). Only when the filter's region
    /// covers the viewport: the region's edge cuts the blur sharply, which such a bitmap would smear over ~24 pixels.
    private static func softScale(_ drawing: NNSVGDrawing, _ size: CGSize, _ scale: CGFloat) -> CGFloat {
        guard drawing.background == nil else { return 1 }
        var t = drawing.transform(into: size), n = drawing.root
        while true {
            t = n.transform.concatenating(t)
            guard n.shape == nil || !n.filters.isEmpty, n.picture == nil, n.clips.isEmpty, n.mask == nil else { return 1 }
            if !n.filters.isEmpty {
                let soft = min(1, 2 * NNSVGFilterEngine.softScale(n.filters, hypot(t.a, t.b) * scale, hypot(t.c, t.d) * scale))
                guard soft < 1, let region = n.filters.first?.region.insetBy(dx: -0.01, dy: -0.01) else { return 1 }
                let user = t.inverted() // (the viewport's corners in the node's user space)
                let covers = [CGPoint.zero, CGPoint(x: size.width, y: 0), CGPoint(x: 0, y: size.height), CGPoint(x: size.width, y: size.height)]
                    .allSatisfy { region.contains($0.applying(user)) }
                return covers ? soft : 1
            }
            guard n.children.count == 1 else { return 1 }
            n = n.children[0]
        }
    }

    /// Draws `drawing` for a viewport of `size` at the context's current transform (CSS px, y down). `pixels`: the
    /// context's bitmap size (needed for masks).
    func draw(_ drawing: NNSVGDrawing, size: CGSize, in ctx: CGContext, pixels: CGSize?) {
        var r = self
        r.deviceSize = pixels
        r.viewportCTM = ctx.ctm
        ctx.saveGState()
        ctx.concatenate(drawing.transform(into: size))
        r.node(drawing.root, ctx)
        ctx.restoreGState()
    }

    func node(_ n: NNSVGNode, _ ctx: CGContext) {
        guard n.opacity > 0 else { return }
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.concatenate(n.transform)
        for c in n.clips {
            ctx.addPath(c.path)
            ctx.clip(using: c.evenOdd ? .evenOdd : .winding)
        }
        if let m = n.mask { mask(m, ctx) }
        if !n.filters.isEmpty { filtered(n, ctx); return }
        // one paint of one shape takes the opacity itself; anything that overlaps needs a layer
        let single = n.children.isEmpty && n.shape.map { ($0.fill == nil || $0.stroke == nil) && $0.markers.isEmpty } ?? false
        let layered = n.opacity < 1 && !single
        if layered {
            ctx.setAlpha(n.opacity)
            ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        }
        if let s = n.shape, n.picture == nil {
            if !n.shadows.isEmpty { shadows(n.shadows, s, ctx, alpha: layered ? 1 : n.opacity) }
            shape(s, ctx, alpha: layered ? 1 : n.opacity)
        }
        if let p = n.picture { picture(p, ctx, alpha: layered ? 1 : n.opacity, nearest: n.nearest) }
        for c in n.children { node(c, ctx) }
        if layered { ctx.endTransparencyLayer() }
    }

    /// A text run's text-shadows (NNSVGNode.shadows), the last at the bottom: per shadow, the run's fill and stroke (their
    /// geometry, dashes included) drawn opaque `far` to the side, outside the bitmap, with a context shadow offset back
    /// to where the shadow goes, so only the shadow lands, in its own color whatever the paints' (as
    /// NNTextLayout.drawShadows does for HTML text). Offsets and blur are in the bitmap's base space (device pixels):
    /// the user space's vectors through the current transform. Not in a pattern tile (no bitmap size).
    private func shadows(_ list: [NNSVGShadow], _ s: NNSVGShape, _ ctx: CGContext, alpha: CGFloat) {
        guard let device = deviceSize else { return }
        let m = ctx.ctm, scale = max(hypot(m.a, m.b), 1e-6)
        var solid = s
        if solid.fill != nil { solid.fill = .color(.black) }
        if solid.stroke != nil { solid.stroke = .color(.black) }
        solid.markers = []
        for sh in list.reversed() {
            let far = (hypot(device.width, device.height) + 4 * sh.blur * scale + 64) / scale
            let shift = CGSize(width: far, height: 0).applying(m), v = sh.offset.applying(m)
            ctx.saveGState()
            ctx.setShadow(offset: CGSize(width: v.width - shift.width, height: v.height - shift.height), blur: sh.blur * scale, color: cg(sh.color, alpha))
            ctx.translateBy(x: far, y: 0)
            shape(solid, ctx, alpha: 1)
            ctx.restoreGState()
        }
    }

    /// A node's bitmap in its rect (user space, y down).
    private func picture(_ p: (image: CGImage, rect: CGRect), _ ctx: CGContext, alpha: CGFloat, nearest: Bool = false) {
        ctx.saveGState()
        ctx.setAlpha(alpha)
        if nearest { ctx.interpolationQuality = .none } // image-rendering: pixelated (an <image>: NNSVGNode.nearest)
        ctx.translateBy(x: 0, y: p.rect.minY + p.rect.maxY)
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(p.image, in: p.rect)
        ctx.restoreGState()
    }

    private func shape(_ s: NNSVGShape, _ ctx: CGContext, alpha: CGFloat) {
        func fill() {
            guard let f = s.fill else { return }
            switch f {
            case .color(let c):
                ctx.setFillColor(cg(c, alpha))
                ctx.addPath(s.path)
                ctx.fillPath(using: s.evenOdd ? .evenOdd : .winding)
            case .gradient(let g):
                ctx.saveGState()
                ctx.addPath(s.path)
                ctx.clip(using: s.evenOdd ? .evenOdd : .winding)
                gradient(g, ctx, alpha: alpha, area: s.path.boundingBoxOfPath)
                ctx.restoreGState()
            case .pattern(let p):
                ctx.saveGState()
                setPattern(p, ctx, alpha: alpha)
                ctx.addPath(s.path)
                ctx.fillPath(using: s.evenOdd ? .evenOdd : .winding)
                ctx.restoreGState()
            }
        }
        func stroke() {
            guard let paint = s.stroke, s.lineWidth > 0 else { return }
            ctx.saveGState()
            defer { ctx.restoreGState() }
            var path = s.path
            var toViewport = CGAffineTransform.identity
            if s.nonScalingStroke { // the outline in the viewport's units, stroked there
                toViewport = ctx.ctm.concatenating(viewportCTM.inverted())
                var m = toViewport
                path = s.path.copy(using: &m) ?? s.path
                ctx.concatenate(toViewport.inverted())
            }
            ctx.setLineWidth(s.lineWidth)
            ctx.setLineCap(s.cap)
            ctx.setLineJoin(s.join)
            ctx.setMiterLimit(s.miterLimit)
            if !s.dashes.isEmpty { ctx.setLineDash(phase: s.dashPhase, lengths: s.dashes) }
            ctx.addPath(path)
            switch paint {
            case .color(let c):
                ctx.setStrokeColor(cg(c, alpha))
                ctx.strokePath()
            case .gradient(let g):
                let area = path.copy(strokingWithWidth: s.lineWidth, lineCap: s.cap, lineJoin: s.join, miterLimit: s.miterLimit).boundingBoxOfPath
                ctx.replacePathWithStrokedPath()
                ctx.clip()
                // (a non-scaling stroke's paint stays in the user space, its units: Chrome; the clip above is in device space)
                ctx.concatenate(toViewport)
                gradient(g, ctx, alpha: alpha, area: area.applying(toViewport.inverted()))
            case .pattern(let p):
                ctx.replacePathWithStrokedPath()
                ctx.concatenate(toViewport)
                setPattern(p, ctx, alpha: alpha)
                ctx.fillPath()
            }
        }
        for k in s.order {
            switch k {
            case 0: fill()
            case 1: stroke()
            default:
                // markers of a non-scaling stroke: the user space's scale taken out about each vertex
                let u = s.nonScalingStroke ? ctx.ctm.concatenating(viewportCTM.inverted()) : .identity
                let k = abs(u.a * u.d - u.b * u.c).squareRoot()
                for m in s.markers {
                    guard let a = m.markerAnchor, k > 0, k != 1 else { node(m, ctx); continue }
                    ctx.saveGState()
                    ctx.translateBy(x: a.x, y: a.y)
                    ctx.scaleBy(x: 1 / k, y: 1 / k)
                    ctx.translateBy(x: -a.x, y: -a.y)
                    node(m, ctx)
                    ctx.restoreGState()
                }
            }
        }
    }

    private func cg(_ c: NNColor, _ alpha: CGFloat) -> CGColor {
        var c = colors.isIdentity ? c : colors.apply(c)
        c.a *= Double(alpha)
        return c.uiColor.cgColor
    }

    // MARK: Gradients

    /// Fills the clip with `g` (its stops repeated or reflected over `area` for those spreads).
    private func gradient(_ g: NNSVGGradient, _ ctx: CGContext, alpha: CGFloat, area: CGRect) {
        ctx.concatenate(g.transform)
        let inverse = g.transform.inverted()
        let corners = [CGPoint(x: area.minX, y: area.minY), CGPoint(x: area.maxX, y: area.minY), CGPoint(x: area.minX, y: area.maxY),
                       CGPoint(x: area.maxX, y: area.maxY)].map { $0.applying(inverse) }
        var stops = g.stops
        var t0: CGFloat = 0, t1: CGFloat = 1
        if g.spread == "reflect" || g.spread == "repeat" {
            // the parameter range the area needs, in whole periods
            if g.radial {
                let f = CGPoint(x: g.fx, y: g.fy)
                let far = corners.map { hypot($0.x - f.x, $0.y - f.y) }.max() ?? 0
                let span = (far + hypot(g.cx - g.fx, g.cy - g.fy)) / max(abs(g.r - g.fr), 1e-6)
                t1 = span.isFinite ? max(1, min(ceil(span), 512)) : 1
            } else {
                let dx = g.x2 - g.x1, dy = g.y2 - g.y1, len2 = dx * dx + dy * dy
                if len2 > 1e-12 {
                    let ts = corners.map { (($0.x - g.x1) * dx + ($0.y - g.y1) * dy) / len2 }.filter(\.isFinite)
                    let lo = floor(ts.min() ?? 0), hi = ceil(ts.max() ?? 1)
                    if lo.isFinite, hi.isFinite, abs(lo) < 1e12 {
                        t0 = lo; t1 = max(t0 + 1, min(hi, t0 + 512))
                    }
                }
            }
            let periods = max(1, min(Int((t1 - t0).rounded(.up)), 512))
            t1 = t0 + CGFloat(periods)
            let startOdd = abs(t0.truncatingRemainder(dividingBy: 2)) >= 0.5
            var out: [(offset: CGFloat, color: NNColor)] = []
            out.reserveCapacity(periods * g.stops.count)
            for step in 0..<periods {
                let k = t0 + CGFloat(step)
                let reversed = g.spread == "reflect" && ((step & 1 == 1) != startOdd)
                let period = reversed ? g.stops.reversed().map { (1 - $0.offset, $0.color) } : g.stops
                for s in period { out.append(((k + s.0 - t0) / (t1 - t0), s.1)) }
            }
            stops = out
        }
        let space = CGColorSpace(name: CGColorSpace.extendedSRGB)
        guard let gradient = CGGradient(colorsSpace: space, colors: stops.map { cg($0.color, alpha) } as CFArray,
                                        locations: stops.map { min(max($0.offset, 0), 1) }) else { return }
        let options: CGGradientDrawingOptions = [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        if g.radial {
            let f = CGPoint(x: g.fx, y: g.fy), c = CGPoint(x: g.cx, y: g.cy)
            let end = CGPoint(x: f.x + t1 * (c.x - f.x), y: f.y + t1 * (c.y - f.y))
            ctx.drawRadialGradient(gradient, startCenter: f, startRadius: g.fr, endCenter: end, endRadius: g.fr + t1 * (g.r - g.fr), options: options)
        } else {
            let dx = g.x2 - g.x1, dy = g.y2 - g.y1
            ctx.drawLinearGradient(gradient, start: CGPoint(x: g.x1 + t0 * dx, y: g.y1 + t0 * dy),
                                   end: CGPoint(x: g.x1 + t1 * dx, y: g.y1 + t1 * dy), options: options)
        }
    }

    // MARK: Patterns

    /// Sets `p` as the fill: a CGPattern whose cells draw the tile's content.
    private func setPattern(_ p: NNSVGPattern, _ ctx: CGContext, alpha: CGFloat) {
        var inner = self
        inner.deviceSize = nil
        let info = Unmanaged.passRetained(NNSVGPatternInfo(renderer: inner, content: p.content)).toOpaque()
        var callbacks = CGPatternCallbacks(version: 0, drawPattern: nnDrawSVGPattern, releaseInfo: nnReleaseSVGPattern)
        // pattern space → the context's default space (the bitmap: its CTM was the identity when created)
        guard let pattern = CGPattern(info: info, bounds: p.tile, matrix: p.transform.concatenating(ctx.ctm), xStep: p.tile.width,
                                      yStep: p.tile.height, tiling: .constantSpacing, isColored: true, callbacks: &callbacks),
              let space = CGColorSpace(patternBaseSpace: nil) else { return }
        ctx.setFillColorSpace(space)
        var a = alpha * p.opacity
        ctx.setFillPattern(pattern, colorComponents: &a)
    }

    // MARK: Filters

    /// A filtered node (its transform, clips and mask already applied): its content drawn into an sRGB bitmap (the graphs
    /// work on sRGB components, as Chrome's do) over the
    /// filters' regions at the context's resolution, the graphs run on it (NNSVGFilterEngine), the result drawn back
    /// with the node's opacity.
    private func filtered(_ n: NNSVGNode, _ ctx: CGContext) {
        var grid = CGRect.null
        for f in n.filters { grid = f.region.isEmpty ? grid : grid.union(f.region) }
        guard !grid.isNull, grid.width.isFinite, grid.height.isFinite, grid.width > 0, grid.height > 0,
              n.filters.allSatisfy({ !$0.region.isEmpty }) else { return }
        let ctm = ctx.ctm
        var sx = max(hypot(ctm.a, ctm.b), 0.01), sy = max(hypot(ctm.c, ctm.d), 0.01)
        let limit: CGFloat = 4_000_000 // pixels: larger regions run at a lower resolution
        let maxDim: CGFloat = 4096
        if grid.width * sx > maxDim { sx = maxDim / grid.width }
        if grid.height * sy > maxDim { sy = maxDim / grid.height }
        if grid.width * sx * grid.height * sy > limit { let k = sqrt(limit / (grid.width * sx * grid.height * sy)); sx *= k; sy *= k }
        let soft = NNSVGFilterEngine.softScale(n.filters, sx, sy)
        sx *= soft; sy *= soft
        var w = min(Int(maxDim), Int(ceil(min(grid.width * sx, maxDim))))
        var h = min(Int(maxDim), Int(ceil(min(grid.height * sy, maxDim))))
        guard w > 0, h > 0 else { return }
        if Int64(w) * Int64(h) > 4_000_000 {
            let k = sqrt(4_000_000.0 / Double(Int64(w) * Int64(h)))
            w = max(1, Int(Double(w) * k))
            h = max(1, Int(Double(h) * k))
        }
        sx = CGFloat(w) / grid.width; sy = CGFloat(h) / grid.height
        let base = CGAffineTransform(translationX: -grid.minX, y: -grid.minY).concatenating(CGAffineTransform(scaleX: sx, y: sy))
        guard let space = CGColorSpace(name: CGColorSpace.sRGB) else { return }
        func render(_ draw: (NNSVGRenderer, CGContext) -> Void) -> NNSVGFilterImage {
            var img = NNSVGFilterImage(w: w, h: h)
            guard let off = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: space,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return img }
            off.translateBy(x: 0, y: CGFloat(h))
            off.scaleBy(x: 1, y: -1)
            off.concatenate(base)
            var inner = self
            inner.deviceSize = CGSize(width: w, height: h)
            inner.viewportCTM = viewportCTM.concatenating(ctm.inverted()).concatenating(off.ctm)
            draw(inner, off)
            guard let data = off.data else { return img }
            let bytes = data.bindMemory(to: UInt8.self, capacity: w * h * 4)
            img.px.withUnsafeMutableBufferPointer { px in for i in 0..<px.count { px[i] = Float(bytes[i]) / 255 } }
            return img
        }
        var img = render { r, c in
            if let s = n.shape, n.picture == nil { r.shape(s, c, alpha: 1) }
            if let p = n.picture { r.picture(p, c, alpha: 1, nearest: n.nearest) }
            for child in n.children { r.node(child, c) }
        }
        let engine = NNSVGFilterEngine(grid: grid, sx: sx, sy: sy, w: w, h: h) { node in render { r, c in r.node(node, c) } }
        for f in n.filters { img = engine.run(f, source: img) }
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        img.px.withUnsafeBufferPointer { px in bytes.withUnsafeMutableBufferPointer { b in
            for i in 0..<b.count { b[i] = UInt8(min(max(px[i] * 255 + 0.5, 0), 255)) }
        } }
        guard let provider = CGDataProvider(data: Data(bytes) as CFData),
              let image = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: space,
                                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider,
                                  decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { return }
        ctx.setAlpha(n.opacity)
        ctx.translateBy(x: 0, y: grid.minY + grid.maxY)
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(image, in: grid)
    }

    // MARK: Masks

    /// Clips to `m`'s luminance: its content drawn into a gray bitmap the size of the context (colors become their
    /// luminance, times their alpha, over black); an alpha mask: into an RGBA bitmap whose alpha is read as the gray levels.
    private func mask(_ m: NNSVGMask, _ ctx: CGContext) {
        let w = Int(deviceSize?.width ?? 0), h = Int(deviceSize?.height ?? 0)
        guard w > 0, h > 0,
              let content = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
        let ctm = ctx.ctm
        content.concatenate(ctm)
        content.addRect(m.rect)
        content.clip()
        node(m.content, content)
        // mask-type alpha: the content's alpha; luminance: the luminance-to-alpha coefficients on the sRGB values times
        // alpha (CSS Masking 1 §7.2, as Chrome and Android: on premultiplied values that is the sum itself; a gray context
        // would convert through linear light: pure red 0.49 instead of 0.21)
        guard let data = content.data else { return }
        let rgba = data.bindMemory(to: UInt8.self, capacity: w * h * 4)
        var levels = [UInt8](repeating: 0, count: w * h)
        if m.alpha {
            for i in 0..<(w * h) { levels[i] = rgba[i * 4 + 3] }
        } else {
            for i in 0..<(w * h) {
                let l = 0.2125 * Float(rgba[i * 4]) + 0.7154 * Float(rgba[i * 4 + 1]) + 0.0721 * Float(rgba[i * 4 + 2])
                levels[i] = UInt8(min(l.rounded(), 255))
            }
        }
        let made = CGDataProvider(data: Data(levels) as CFData).flatMap {
            CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(),
                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: $0, decode: nil,
                    shouldInterpolate: false, intent: .defaultIntent)
        }
        guard let image = made else { return }
        let px = CGSize(width: w, height: h)
        ctx.concatenate(ctm.inverted())
        ctx.clip(to: CGRect(origin: .zero, size: px), mask: image)
        ctx.concatenate(ctm)
    }
}

private final class NNSVGPatternInfo {
    let renderer: NNSVGRenderer
    let content: NNSVGNode
    init(renderer: NNSVGRenderer, content: NNSVGNode) { self.renderer = renderer; self.content = content }
}

private let nnDrawSVGPattern: CGPatternDrawPatternCallback = { info, ctx in
    guard let info else { return }
    let p = Unmanaged<NNSVGPatternInfo>.fromOpaque(info).takeUnretainedValue()
    p.renderer.node(p.content, ctx)
}

private let nnReleaseSVGPattern: CGPatternReleaseInfoCallback = { info in
    guard let info else { return }
    Unmanaged<NNSVGPatternInfo>.fromOpaque(info).release()
}

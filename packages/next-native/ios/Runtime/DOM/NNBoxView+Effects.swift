// Box decorations beyond background and border: box-shadow (several, spread, inset; Tailwind rings are spread
// shadows), gradients (CAGradientLayer, OKLab interpolation approximated with extra stops), outline,
// the material (backdrop-filter, opt-in Liquid Glass: NNBoxView+Material.swift), the drop-shadow filter (the layer's
// own content-shaped shadow) and the blur filter (a snapshot blurred off the main thread with Core Image, never on
// the launch path). Color filter functions are applied to every color by the caller's matrix (NNColorMatrix).

import CoreImage
import UIKit

extension NNBoxView {
    func applyEffects(_ s: NNComputedStyle, old: NNComputedStyle?, _ matrix: NNColorMatrix) {
        applyShadows(s, matrix)
        applyGradient(s)
        applyOutline(s, matrix)
        applyMaterial(s, old: old, matrix)
        applyDropShadow(s, matrix)
        applyBlur(s)
    }

    func layoutEffects(_ b: CGRect, _ radii: [CGSize]) {
        guard let s = style else { return }
        // layers cover `b` (the view's bounds, which start above 0 for a sticky bar's status bar extension) and draw in
        // their own coordinates
        let local = CGRect(origin: .zero, size: b.size)
        let path = corners.contour(b.size) ?? NNCorners.path(radii, in: local)
        layoutMaterial(b, radii)
        layoutShadows(s, b, radii, path)
        if let g = gradientLayer {
            g.isHidden = paintsOnCanvas // the root's (or body's) images are the canvas's (NNCanvasView)
            g.frame = b
            if corners.isUniform { corners.round(g, size: b.size); g.masksToBounds = true } else { g.mask = shape(path, local) }
            // background-blend-mode: the layers blend with the background color, which is then the container's bottom layer
            var under: CALayer?
            if let c = blendColor {
                under = g.sublayers?.first.flatMap { $0 is NNBackgroundClipLayer ? nil : $0 } ?? CALayer()
                under?.backgroundColor = c.cgColor
                under?.frame = backgroundInset.map { local.inset(by: $0) } ?? local
            }
            NNBackgroundImages.layout(g, s, size: b.size, matrix: s.colorMatrix, sources: backgroundSources, view: self, under: under)
        }
        if let o = outlineLayer {
            let width = Self.outlineWidth(s), offset = CGFloat(s[.outlineOffset].number ?? 0)
            // a negative offset shrinks the outline no further than to a shape twice its width, per axis (CSS UI 4 §5.4, Blink)
            let ox = max(offset, -b.width / 2), oy = max(offset, -b.height / 2)
            o.frame = b
            if let sides = o.sublayers as? [CAShapeLayer], !sides.isEmpty { // styles drawn in bands (NNBorders)
                let dx = ox + width, dy = oy + width
                let shaped = corners.isShaped ? { (f: CGFloat) in self.corners.contour(b.size, inset: [width * f - dy, width * f - dx, width * f - dy, width * f - dx], spread: false)! } : nil
                NNBorders.layout(sides, frame: local, rect: local.insetBy(dx: -dx, dy: -dy), widths: [width, width, width, width],
                                 radii: NNCorners.outer(radii, dx, dy), contour: shaped,
                                 scale: traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale))
                o.path = nil
            } else if s[.outlineStyle].keyword == "auto" { // Chrome's focus ring: centred on the edge, corners at least 3 px
                o.path = corners.contour(b.size, inset: [-oy, -ox, -oy, -ox], spread: false)
                    ?? NNCorners.path(NNCorners.outer(radii, ox, oy).map { CGSize(width: max($0.width, 3), height: max($0.height, 3)) },
                                      in: local.insetBy(dx: -ox, dy: -oy))
            } else if corners.isShaped, let outer = corners.contour(b.size, inset: [-oy - width, -ox - width, -oy - width, -ox - width], spread: false),
                      let inner = corners.contour(b.size, inset: [-oy, -ox, -oy, -ox], spread: false) {
                // shaped corners: the area between the outline's outer and inner contours (each the box's curves offset,
                // as Chrome fills it), not a stroke of the middle one (the curves are not parallel)
                let ring = CGMutablePath()
                ring.addPath(outer)
                ring.addPath(inner)
                if let c = o.strokeColor { o.fillColor = c; o.strokeColor = nil } // applyOutline sets the stroke again on a restyle
                o.fillRule = .evenOdd
                o.path = ring
            } else {
                let dx = ox + width / 2, dy = oy + width / 2
                o.path = NNCorners.path(NNCorners.outer(radii, dx, dy), in: local.insetBy(dx: -dx, dy: -dy))
            }
        }
        if let d = dropLayer as? NNDropShadowLayer, d.size != b.size { setNeedsDropShadow() }
        if layer.shadowOpacity > 0, gradientLayer == nil, fillLayer == nil, borderLayers.isEmpty, subviews.isEmpty, layer.backgroundColor != nil {
            layer.shadowPath = corners.contour(b.size).map { p in var t = CGAffineTransform(translationX: b.minX, y: b.minY); return p.copy(using: &t)! }
                ?? NNCorners.path(radii, in: b) // drop-shadow of a plain box (the view's own coordinates): cheaper than the content's alpha
        }
    }

    // MARK: box-shadow

    private func shadows(_ s: NNComputedStyle, inset: Bool) -> [[String: NNStyleValue]] {
        (s[.boxShadow].list ?? []).compactMap { v -> [String: NNStyleValue]? in
            guard case .object(let o) = v, (o["inset"] != nil) == inset else { return nil }
            return o
        }
    }

    private func applyShadows(_ s: NNComputedStyle, _ matrix: NNColorMatrix) {
        let outer = shadows(s, inset: false), inner = shadows(s, inset: true)
        func make(_ list: [[String: NNStyleValue]], _ container: CALayer?) -> CALayer? {
            guard !list.isEmpty else { container?.removeFromSuperlayer(); return nil }
            let c = container ?? CALayer()
            c.sublayers?.forEach { $0.removeFromSuperlayer() }
            for o in list.reversed() { // the first shadow is painted on top
                let l = CAShapeLayer()
                let color = o["color"]?.color.map(matrix.apply)?.uiColor.cgColor
                if (o["blur"]?.number ?? 0) <= 0 { // a sharp shadow (rings, `shadow-[0_0_0_6px]`) is its shape, filled: a
                    l.fillColor = color             // CALayer shadow of radius 0 comes out 1-2 px soft
                } else {
                    l.shadowColor = color
                    l.shadowOpacity = 1
                    l.shadowRadius = CGFloat(o["blur"]?.number ?? 0) / 2 // CSS blur radius = 2σ
                    l.fillColor = nil
                }
                c.addSublayer(l)
            }
            return c
        }
        shadowLayer = make(outer, shadowLayer)
        insetLayer = make(inner, insetLayer)
    }

    private func layoutShadows(_ s: NNComputedStyle, _ b: CGRect, _ radii: [CGSize], _ path: CGPath) {
        let local = CGRect(origin: .zero, size: b.size)
        if let container = shadowLayer {
            container.frame = b
            for (l, o) in zip(container.sublayers ?? [], shadows(s, inset: false).reversed()) {
                let spread = CGFloat(o["spread"]?.number ?? 0)
                l.frame = local
                let offset = CGSize(width: o["x"]?.number ?? 0, height: o["y"]?.number ?? 0)
                let shape = corners.contour(b.size, inset: [-spread, -spread, -spread, -spread])
                    ?? NNCorners.path(NNCorners.spread(radii, spread), in: local.insetBy(dx: -spread, dy: -spread))
                if let l = l as? CAShapeLayer, l.fillColor != nil { // sharp: the shape itself at the offset
                    var t = CGAffineTransform(translationX: offset.width, y: offset.height)
                    l.path = shape.copy(using: &t)
                } else {
                    l.shadowOffset = offset
                    l.shadowPath = shape
                }
            }
            // CSS clips outer shadows inside the border box: visible through a translucent background otherwise
            // (an opaque colour hides it only where it covers the border box: not under `background-clip: padding-box`
            // and a translucent border, nor `border-area` / `text`)
            let covers = Self.backgroundInset(s) == nil && !Self.colorClipsToBorderArea(s) && !clipsBackgroundToText && legendCut == nil
            let opaque = (layer.backgroundColor?.alpha ?? 0) >= 1 || covers && ((fillLayer?.fillColor?.alpha ?? 0) >= 1 || (bleedLayer?.backgroundColor?.alpha ?? 0) >= 1)
            // A popup or a transitioning background (e.g. a selected tab) can still be translucent
            // on screen when the model layer already has its opaque destination color.
            if opaque && element?.props["$nnPart"]?.string != "popup"
                && NNLayoutAnimations.transitionTiming([.backgroundColor], names: ["background"], in: s) == nil { container.mask = nil } else {
                let cut = CGMutablePath()
                cut.addRect(local.insetBy(dx: -2000, dy: -2000))
                cut.addPath(path)
                let mask = container.mask as? CAShapeLayer ?? CAShapeLayer()
                mask.frame = local
                mask.path = cut
                mask.fillRule = .evenOdd
                container.mask = mask
            }
        }
        if let container = insetLayer {
            // inside the padding edge: a frame around a hole (the padding box shrunk by the spread, offset) casts the
            // shadow into the hole. Only the shadow paints (a filled frame too would double a translucent ring, shadcn's
            // `ring-1 ring-inset` at 10 % black), and a shadow path is filled with the non-zero rule: the frame's outer
            // edge runs the other way round from the hole, or the hole fills (the whole box tinted).
            let w = [s[.borderTopWidth], s[.borderRightWidth], s[.borderBottomWidth], s[.borderLeftWidth]].map { CGFloat($0.number ?? 0) }
            let padding = CGRect(x: w[3], y: w[0], width: max(b.width - w[1] - w[3], 0), height: max(b.height - w[0] - w[2], 0))
            let paddingRadii = NNCorners.inner(radii, w)
            container.frame = b
            container.mask = shape(corners.contour(b.size, inset: w) ?? NNCorners.path(paddingRadii, in: padding), local)
            for (l, o) in zip(container.sublayers ?? [], shadows(s, inset: true).reversed()) {
                guard let l = l as? CAShapeLayer else { continue }
                let spread = CGFloat(o["spread"]?.number ?? 0), blur = CGFloat(o["blur"]?.number ?? 0)
                let hole = padding.insetBy(dx: spread, dy: spread).offsetBy(dx: o["x"]?.number ?? 0, dy: o["y"]?.number ?? 0)
                let outer = padding.insetBy(dx: -(blur * 2 + abs(spread) + 50), dy: -(blur * 2 + abs(spread) + 50))
                let frame = CGMutablePath()
                frame.addLines(between: [CGPoint(x: outer.minX, y: outer.minY), CGPoint(x: outer.minX, y: outer.maxY),
                                         CGPoint(x: outer.maxX, y: outer.maxY), CGPoint(x: outer.maxX, y: outer.minY)])
                frame.closeSubpath()
                if let shaped = corners.contour(b.size, inset: w.map { $0 + spread }) {
                    frame.addPath(shaped, transform: CGAffineTransform(translationX: o["x"]?.number ?? 0, y: o["y"]?.number ?? 0))
                } else {
                    frame.addPath(NNCorners.path(NNCorners.spread(paddingRadii, -spread), in: hole))
                }
                l.frame = local
                if blur <= 0 { l.path = frame } else { // sharp: the frame itself (non-zero, as the shadow's)
                    l.path = nil
                    l.shadowPath = frame
                    l.shadowOffset = .zero
                }
            }
        }
    }

    // MARK: gradient, outline, drop-shadow

    /// `mix-blend-mode` (Compositing 1 §5): the box's layer composited with what is below it by the blend mode. A stacking
    /// context with a box blending inside it is an isolated group (§3.2: NNDocument sets `isolatesBlending`): its layer
    /// is drawn apart (a `normal` compositing filter), so they blend with its content only.
    func updateCompositing() {
        let own = NNBlend.filter(style?[.mixBlendMode].keyword) ?? (isolatesBlending ? "normalBlendMode" : nil)
        let clipped = own == nil ? singleClippedChild() : nil
        let filter = own ?? NNBlend.filter(clipped?.style?[.mixBlendMode].keyword)
        if (layer.compositingFilter as? String) != filter { layer.compositingFilter = filter }
        // Keep the tighter clip, but composite at the negative child's level, below
        // in-flow siblings. Host selection still uses the wrapper's CSS position.
        let z = if let clipped, clipped.stackingZ < 0 { clipped.stackingZ } else { stackingZ }
        if layer.zPosition != z { layer.zPosition = z }
    }

    // A tighter clip keeps the child nested. Only an otherwise empty, transparent clip
    // can composite that child against the outer backdrop as a unit. NNStacking moves
    // negative layers out of redundant clips, so those clips must have no filter.
    private func singleClippedChild() -> NNBoxView? {
        guard let box, box.blendsInside || negativeChildren != .none, box.kind == .container, box.placement?.isRoot != true,
              let style, style[.overflowX].keyword == "clip", style[.overflowY].keyword == "clip",
              !Self.isStackingContext(style, flexOrGridItem: box.placement?.flexOrGridItem == true, animated: animatesStacking),
              box.items.count == 1, let child = box.items.first, child.paintHost == nil, box.guests.isEmpty,
              let childStyle = child.view.style,
              childStyle[.position].keyword != "fixed", childStyle[.position].keyword != "absolute" || NNStacking.isContainingBlock(style),
              paintedBackgroundColor == nil, gradientLayer == nil, !paintsPastBorderBox, insetLayer == nil,
              materialView == nil, borderLayers.isEmpty, borderImageLayer == nil, fadingBorderLayers.isEmpty else { return nil }
        return child.view
    }

    private func applyGradient(_ s: NNComputedStyle) {
        guard NNBackgroundImages.paints(s) else { gradientLayer?.removeFromSuperlayer(); gradientLayer = nil; return }
        if gradientLayer == nil { gradientLayer = CALayer() }
    }

    private func applyOutline(_ s: NNComputedStyle, _ matrix: NNColorMatrix) {
        let width = Self.outlineWidth(s)
        guard width > 0, s[.outlineStyle].keyword != "none", let color = s[.outlineColor].color.map(matrix.apply), color.a > 0 else {
            outlineLayer?.removeFromSuperlayer(); outlineLayer = nil; return
        }
        let o = outlineLayer ?? CAShapeLayer()
        o.fillColor = nil
        o.strokeColor = color.uiColor.cgColor
        o.lineWidth = width
        o.sublayers?.forEach { $0.removeFromSuperlayer() }
        switch s[.outlineStyle].keyword {
        case let style? where ["dashed", "dotted", "double", "groove", "ridge", "inset", "outset"].contains(style):
            // like a border's (NNBorders): bands, shading per side, dashes fitted to each side
            o.strokeColor = nil
            let raw = s[.outlineColor].color.map { matrix.apply($0) }
            NNBorders.layers(widths: [width, width, width, width], styles: [style, style, style, style], colors: [raw, raw, raw, raw],
                             matrix: .identity).forEach { o.addSublayer($0) }
        default: break
        }
        outlineLayer = o
    }

    /// The drawn outline width: `outline-style: auto` is Chrome's focus ring, 2 px whatever `outline-width` says (CSS UI 4
    /// §5.3 lets the UA ignore it; WPT outline-auto-width-001).
    static func outlineWidth(_ s: NNComputedStyle) -> CGFloat {
        s[.outlineStyle].keyword == "auto" ? 2 : CGFloat(s[.outlineWidth].number ?? 0)
    }

    /// `filter: drop-shadow()` (Filter Effects 1 §13.2; a list's functions each take the previous one's result, §5).
    /// One soft drop-shadow is CALayer's shadow of the layer's content (live, the compositor's). A list, or a sharp one
    /// (blur 0: Core Animation's shadow edge is ~1 px soft), is a picture of the shadows only under the live painting
    /// (NNDropShadowLayer): each function puts its input over its shadow, so the list's result is the content over the
    /// shadows, and only the shadows are a snapshot (drawn again when the box restyles or resizes, a descendant restyles
    /// or an image in it arrives).
    private func applyDropShadow(_ s: NNComputedStyle, _ matrix: NNColorMatrix) {
        let drops = Self.dropShadows(s, matrix)
        if drops.count > 1 || drops.first.map({ $0.blur <= 0 }) == true {
            layer.shadowOpacity = 0
            layer.shadowPath = nil
            if dropLayer == nil {
                dropLayer = NNDropShadowLayer()
                Self.dropPictures += 1
            }
            setNeedsDropShadow()
            return
        }
        if let l = dropLayer { l.removeFromSuperlayer(); dropLayer = nil; Self.dropPictures -= 1 }
        guard let d = drops.first else { layer.shadowOpacity = 0; layer.shadowPath = nil; return }
        layer.shadowColor = d.color.cgColor
        layer.shadowOffset = CGSize(width: d.x, height: d.y)
        layer.shadowRadius = d.blur / 2
        layer.shadowOpacity = 1
        layer.shadowPath = nil
    }

    /// The `drop-shadow()`s of `filter` in list order (x, y, blur radius in CSS px, the colour with the matrix applied).
    static func dropShadows(_ s: NNComputedStyle, _ matrix: NNColorMatrix) -> [(x: CGFloat, y: CGFloat, blur: CGFloat, color: UIColor)] {
        (s[.filter].list ?? []).compactMap { f -> (x: CGFloat, y: CGFloat, blur: CGFloat, color: UIColor)? in
            guard let d = f.list, d.count == 5, d.first?.keyword == "drop-shadow", let c = d[4].color else { return nil }
            return (CGFloat(d[1].number ?? 0), CGFloat(d[2].number ?? 0), max(CGFloat(d[3].number ?? 0), 0), matrix.apply(c).uiColor)
        }
    }

    /// Boxes that made a drop-shadow picture (an upper bound: a box that goes keeps its count; while above 0 a restyled
    /// box looks for one among its ancestors).
    nonisolated(unsafe) static var dropPictures = 0

    /// A descendant restyled or its picture arrived: the shadows of the ancestors' drop-shadow pictures are drawn again.
    func dropPictureAncestorsRedraw() {
        var v: UIView? = self
        while let cur = v {
            if let b = cur as? NNBoxView, b.dropLayer != nil { b.setNeedsDropShadow() }
            v = cur.superview
        }
    }

    func setNeedsDropShadow() {
        guard let l = dropLayer as? NNDropShadowLayer, !l.scheduled else { return }
        l.scheduled = true
        DispatchQueue.main.async { [weak self] in self?.renderDropShadow() }
    }

    /// The box's painting (its layer and children, the picture itself hidden) snapshotted with room for the shadows,
    /// the list run off the main thread with Core Image in sRGB (each shadow: the alpha of what the list made so far in
    /// the shadow's colour, blurred with σ = half the radius, offset; the shadows composited in list order, the later
    /// ones under), the picture put under the painting. At most one in flight and ten a second (an animated subtree).
    private func renderDropShadow() {
        guard let out = dropLayer as? NNDropShadowLayer, let s = style else { return }
        out.scheduled = false
        guard bounds.width > 0, bounds.height > 0, window != nil || superview != nil else { out.contents = nil; return }
        if out.inFlight { out.again = true; return }
        let now = CACurrentMediaTime()
        if now - out.rendered < 0.1 { // drawn just now: once more when the burst settles
            out.scheduled = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.renderDropShadow() }
            return
        }
        out.rendered = now
        layoutIfNeeded() // the subtree as it is now (text views drawn again, children placed)
        let drops = Self.dropShadows(s, s.colorMatrix)
        let pad = ceil(drops.reduce(0) { $0 + $1.blur * 1.5 + max(abs($1.x), abs($1.y)) })
        let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : UIScreen.main.scale
        let rect = bounds.insetBy(dx: -pad, dy: -pad)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.preferredRange = .standard
        out.isHidden = true
        let opacity = layer.opacity // the layer's own opacity fades the picture with the painting
        layer.opacity = 1
        let (undo, next) = presentAnimations() // a descendant's running animation as on screen (drawn again while it runs)
        let snapshot = UIGraphicsImageRenderer(bounds: rect, format: format).image { layer.render(in: $0.cgContext) }
        undo?()
        layer.opacity = opacity
        out.isHidden = false
        out.size = bounds.size
        out.inFlight = true
        // Core Image's y axis points up: a CSS y offset (down) is negative there
        let jobs = drops.map { (dx: $0.x * scale, dy: -$0.y * scale, sigma: $0.blur / 2 * scale, color: CIColor(cgColor: $0.color.cgColor)) }
        NNDropShadowLayer.queue.async { [weak self] in
            let image = snapshot.cgImage.flatMap { cg -> CGImage? in
                let content = CIImage(cgImage: cg)
                var result = content, shadows: CIImage?
                for j in jobs {
                    var shadow = CIImage(color: j.color).cropped(to: content.extent)
                        .applyingFilter("CISourceInCompositing", parameters: [kCIInputBackgroundImageKey: result])
                    if j.sigma > 0 { shadow = shadow.applyingGaussianBlur(sigma: Double(j.sigma)) }
                    shadow = shadow.transformed(by: CGAffineTransform(translationX: j.dx, y: j.dy))
                    shadows = shadows.map { $0.composited(over: shadow) } ?? shadow
                    result = result.composited(over: shadow)
                }
                // only where the content leaves room (the content's own background colour is the layer's, under the picture)
                let visible = shadows?.applyingFilter("CISourceOutCompositing", parameters: [kCIInputBackgroundImageKey: content])
                return visible.flatMap { NNDropShadowLayer.context.createCGImage($0, from: content.extent) }
            }
            DispatchQueue.main.async {
                out.inFlight = false
                if out.again { out.again = false; self?.setNeedsDropShadow() }
                else if let next { self?.animationFrame(after: next) { $0.setNeedsDropShadow() } }
                guard let self, self.dropLayer === out else { return }
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                out.frame = rect
                out.contentsScale = scale
                out.contents = image
                CATransaction.commit()
            }
        }
    }

    // MARK: blur

    private func applyBlur(_ s: NNComputedStyle) {
        if s.blurRadius > 0 {
            if blurLayer == nil {
                let l = NNBlurLayer()
                l.contentsScale = UIScreen.main.scale
                layer.addSublayer(l)
                blurLayer = l
                Self.blurPictures += 1
            }
            setNeedsBlur()
        } else if let l = blurLayer {
            l.removeFromSuperlayer()
            blurLayer = nil
            Self.blurPictures -= 1
            showPainting()
        }
    }

    /// Boxes with a blur picture (a box that goes keeps its count: an upper bound; while above 0 a restyled box takes the
    /// pictures of its blurred ancestors again: an animation restarted or resumed under them, which renderBlur's loop
    /// had stopped following).
    nonisolated(unsafe) static var blurPictures = 0

    /// Re-snapshots after the current layout pass (the content must be laid out and drawn).
    func setNeedsBlur() {
        guard let l = blurLayer as? NNBlurLayer, !l.scheduled else { return }
        l.scheduled = true
        DispatchQueue.main.async { [weak self] in self?.renderBlur() }
    }

    /// Snapshot of the box's own painting and children, blurred (σ = the CSS radius) with room for the blur to bleed
    /// out; the painting is hidden once the blurred image is in place. Animations inside (a spinner under `blur-sm`) are
    /// drawn as they are now (presentAnimations), and the picture is taken again every frame while they run.
    private func renderBlur() {
        guard let blur = blurLayer as? NNBlurLayer, let s = style, bounds.width > 0, bounds.height > 0 else { return }
        blur.scheduled = false
        // one blur in flight per box: a frame that comes while it runs is rendered when it lands (the latest wins), so
        // an animated blur never queues a job per frame
        if blur.inFlight { blur.again = true; return }
        // re-rendered in quick succession (an animated or transitioned blur, every frame): at most 4 px of blur per pixel,
        // which the blur hides, then once more at the screen's scale when it settles
        let now = CACurrentMediaTime(), quick = now - blur.rendered < 0.1
        blur.rendered = now
        let sigma = CGFloat(s.blurRadius), pad = ceil(sigma * 3)
        let scale = quick ? min(UIScreen.main.scale, max(1, (4 / max(sigma, 0.01)).rounded(.up))) : UIScreen.main.scale
        if quick { DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            if let l = self?.blurLayer as? NNBlurLayer, CACurrentMediaTime() - l.rendered >= 0.14 { self?.setNeedsBlur() }
        } }
        CATransaction.begin()
        CATransaction.setDisableActions(true) // (the painting shown for the snapshot and hidden again: no implicit fades)
        showPainting()
        blur.isHidden = true
        let rect = bounds.insetBy(dx: -pad, dy: -pad)
        // The snapshot includes descendant layers, which may paint wide-gamut colors.
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        dropLayer?.isHidden = true
        let opacity = layer.opacity // the layer's own opacity fades the picture, a sublayer of it (not twice)
        layer.opacity = 1
        let (undo, next) = presentAnimations()
        let snapshot = UIGraphicsImageRenderer(bounds: rect, format: format).image { layer.render(in: $0.cgContext) }
        undo?()
        layer.opacity = opacity
        dropLayer?.isHidden = false
        blur.isHidden = false
        if blur.contents != nil { hidePainting(under: blur) }
        CATransaction.commit()
        blur.inFlight = true
        NNBlurLayer.queue.async { [weak self] in
            let image = snapshot.cgImage.flatMap { cg -> CGImage? in
                let input = CIImage(cgImage: cg)
                let blurred = input.clampedToExtent().applyingGaussianBlur(sigma: Double(sigma * scale)).cropped(to: input.extent)
                return NNBlurLayer.context.createCGImage(blurred, from: input.extent)
            }
            DispatchQueue.main.async {
                blur.inFlight = false
                if blur.again { blur.again = false; self?.setNeedsBlur() }
                else if let next { self?.animationFrame(after: next) { $0.setNeedsBlur() } }
                guard let self, let image, self.blurLayer === blur else { return }
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                blur.frame = rect
                blur.contents = image
                self.hidePainting(under: blur)
                CATransaction.commit()
            }
        }
    }

    /// The layers under the box that run Core Animation animations (CSS animations and transitions) as on screen now:
    /// each animated key path's presentation value set on the model, which `layer.render(in:)` draws; `undo` nil when
    /// none is attached, else the closure that puts the model values back. `next`: in how many seconds one of them moves
    /// (0: one moves now; nil: none will: ended and held by its fill mode, or paused), when the picture is taken again.
    private func presentAnimations() -> (undo: (() -> Void)?, next: TimeInterval?) {
        var undo: [(CALayer, String, Any?)] = []
        var next: TimeInterval?
        let clock = CACurrentMediaTime()
        // an animation's active interval (CAMediaTiming): from its begin time (0: added in this commit, not stamped yet)
        // for its duration × repeats (× 2 autoreversing; or its repeat duration); a speed of 0 is a paused one. Only
        // those that present a value (not a CATransition: the implicit fade of a layer's `hidden`)
        func moves(_ a: CAAnimation, _ l: CALayer) -> TimeInterval? {
            guard a.speed != 0, !paths(a).isEmpty else { return nil }
            if a.beginTime == 0 { return 0 }
            let t = l.convertTime(clock, from: nil)
            if t < a.beginTime { return a.beginTime - t }
            let d = a.repeatDuration > 0 ? a.repeatDuration
                : a.duration * Double(a.repeatCount > 0 ? a.repeatCount : 1) * (a.autoreverses ? 2 : 1)
            return t < a.beginTime + d / Double(abs(a.speed)) ? 0 : nil
        }
        func paths(_ a: CAAnimation?) -> [String] {
            if let p = (a as? CAPropertyAnimation)?.keyPath { return [p] }
            return (a as? CAAnimationGroup)?.animations?.flatMap(paths) ?? []
        }
        func walk(_ l: CALayer) {
            if let keys = l.animationKeys(), let now = l.presentation() {
                for k in keys { if let a = l.animation(forKey: k), let m = moves(a, l) { next = min(next ?? m, m) } }
                for path in Set(keys.flatMap { paths(l.animation(forKey: $0)) }) {
                    undo.append((l, path, l.value(forKeyPath: path)))
                    l.setValue(now.value(forKeyPath: path), forKeyPath: path)
                }
            }
            for sub in l.sublayers ?? [] where sub !== blurLayer && sub !== dropLayer { walk(sub) }
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for sub in layer.sublayers ?? [] where sub !== blurLayer && sub !== dropLayer { walk(sub) }
        CATransaction.commit()
        return (undo.isEmpty ? nil : {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            for (l, path, value) in undo.reversed() { l.setValue(value, forKeyPath: path) }
            CATransaction.commit()
        }, next)
    }

    /// The next picture of a filter (blur, drop-shadow) over moving animations, `after` seconds from now (at least a
    /// frame): taken while the box is on screen; off screen (or hidden itself) it is looked at again four times a second
    /// without drawing; out of the window the loop ends (a restyle or layout starts it again).
    private func animationFrame(after: TimeInterval, _ redraw: @escaping (NNBoxView) -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + max(after, 1 / 60)) { [weak self] in
            guard let self, let w = self.window else { return }
            let pad = CGFloat(self.style?.blurRadius ?? 0) * 3 + 64 // (the picture's bleed, and a little ahead of a scroll)
            let shown = (!self.isHidden || self.isHiddenByFilter) && w.bounds.intersects(self.convert(self.bounds.insetBy(dx: -pad, dy: -pad), to: nil))
            if shown { redraw(self) } else { self.animationFrame(after: 0.25, redraw) }
        }
    }

    /// Hides the box's painting under a filter's picture `top` (blur, url()): its decoration layers and child views. The
    /// layers it hid are remembered: a child hidden by its own visibility stays hidden (NNBoxView.isHidden), and hit
    /// testing and accessibility still reach the hidden children (hitSubview, NNAXElement.objects), on screen in the picture.
    func hidePainting(under top: CALayer) {
        var hidden = filterHidden ?? []
        for l in layer.sublayers ?? [] where l !== top && l !== dropLayer && !l.isHidden { l.isHidden = true; hidden.append(l) }
        filterHidden = hidden
    }

    /// Shows what hidePainting hid (for a snapshot, or the filter gone).
    func showPainting() {
        let hidden = filterHidden ?? []
        filterHidden = nil
        hidden.forEach { $0.isHidden = false }
    }

    private func shape(_ path: CGPath, _ frame: CGRect) -> CAShapeLayer {
        let m = CAShapeLayer()
        m.frame = frame
        m.path = path
        return m
    }
}

private final class NNDropShadowLayer: CALayer {
    /// sRGB working space: the shadows composite as Chrome's (not in linear light)
    static let context = CIContext(options: [.workingColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, .outputColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!])
    static let queue = DispatchQueue(label: "nn.drop-shadow", qos: .userInitiated)
    var scheduled = false, inFlight = false, again = false
    var rendered: CFTimeInterval = 0
    /// The box's size when last drawn (a resize draws it again).
    var size = CGSize.zero
}

private final class NNBlurLayer: CALayer {
    /// sRGB working space: the blur mixes colours as Chrome's (not in linear light: a blurred edge 20 levels lighter)
    static let context = CIContext(options: [.workingColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, .outputColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!])
    /// The blurs run one after another off the main thread (CIContext renders one at a time anyway).
    static let queue = DispatchQueue(label: "nn.blur", qos: .userInitiated)
    var scheduled = false
    /// A blur is being rendered; another frame asked for one meanwhile.
    var inFlight = false, again = false
    /// When it was last rendered (CACurrentMediaTime).
    var rendered: CFTimeInterval = 0
}

extension NNComputedStyle {
    /// The `filter: blur()` radius (CSS: the Gaussian's standard deviation), 0 when absent.
    var blurRadius: Double { blurRadius(in: .filter) }
}

/// `background-image` (CSS Backgrounds 3 §3): each layer a clip layer (its background-clip box) holding one tile —
/// a CAGradientLayer at the tile's size, or an image layer (`url()`, NNBackgroundImage) — repeated by CAReplicatorLayers
/// (repeat, round, space); the last CSS layer is the bottom one. An image paints once it is read (the box lays its
/// background out again then); the other layers keep their places meanwhile.
enum NNBackgroundImages {
    /// The properties of a set of image layers: the background's, or the mask's (Masking 1 §6: the same model, its
    /// positioning area the border box by default).
    struct Props {
        var image, size, position, repeat_, origin, clip: NNProp
        var origin0: String
        static let background = Props(image: .backgroundImage, size: .backgroundSize, position: .backgroundPosition, repeat_: .backgroundRepeat,
                                       origin: .backgroundOrigin, clip: .backgroundClip, origin0: "padding-box")
        static let mask = Props(image: .maskImage, size: .maskSize, position: .maskPosition, repeat_: .maskRepeat, origin: .maskOrigin,
                                clip: .maskClip, origin0: "border-box")
        /// `list-style-image` (a list item's marker: NNMarkerView, laid out at the marker's size)
        static let listStyleImage = Props(image: .listStyleImage, size: .backgroundSize, position: .backgroundPosition, repeat_: .backgroundRepeat,
                                          origin: .backgroundOrigin, clip: .backgroundClip, origin0: "padding-box")
        /// `border-image-source` (its source only: NNBorderImage lays it out)
        static let borderImage = Props(image: .borderImageSource, size: .backgroundSize, position: .backgroundPosition, repeat_: .backgroundRepeat,
                                       origin: .backgroundOrigin, clip: .backgroundClip, origin0: "border-box")
    }

    /// Whether some layer is drawn.
    static func paints(_ s: NNComputedStyle, _ p: Props = .background) -> Bool {
        (s[p.image].list ?? []).contains { if case .object = $0 { return true }; return false }
    }

    /// The `url()` layers' sources by layer index, resolved like <img>'s `src` (`data:` URIs as written); empty when there
    /// are none (most boxes: one look at the list).
    static func sources(_ s: NNComputedStyle, _ p: Props = .background, resolve: (String) -> URL?) -> [Int: String] {
        guard let layers = s[p.image].list else { return [:] }
        var out: [Int: String] = [:]
        for (i, v) in layers.enumerated() {
            guard case .object(let o) = v, o["type"]?.keyword == "url", let url = o["url"]?.keyword else { continue }
            // a mask layer's `url(#m)`: an SVG <mask> of the document (NNBoxView.svgMaskCoverage), kept as written
            out[i] = url.hasPrefix("data:") || url.hasPrefix("#") && p.image == .maskImage ? url : resolve(url)?.absoluteString
        }
        return out
    }

    /// `canvas`: the root's background on the canvas (NNCanvasView): every layer painted over this rect (the root box's
    /// coordinates), positioned against the box of `size` as usual.
    static func layout(_ container: CALayer, _ s: NNComputedStyle, size: CGSize, matrix: NNColorMatrix, sources: [Int: String] = [:],
                       view: UIView? = nil, props: Props = .background, under: CALayer? = nil, canvas: CGRect? = nil,
                       coverage: ((String, CGSize) -> CGImage?)? = nil) {
        var clips: [CALayer] = under.map { [$0] } ?? []
        let modes = props.image == .backgroundImage ? s[.backgroundBlendMode].list ?? [] : []
        // (the canvas's layers tile from an empty root box too: images of natural size, Backgrounds 3 §2.11.2)
        if size.width > 0 && size.height > 0 || canvas != nil {
            let layers = s[props.image].list ?? []
            var reuse = (container.sublayers ?? []).compactMap { $0 as? NNBackgroundClipLayer }.makeIterator()
            let scale = view?.traitCollection.displayScale ?? CGFloat(NNYoga.scale)
            for (i, value) in layers.enumerated().reversed() {
                guard case .object(let o) = value else { continue }
                var image: NNBackgroundImage?
                if o["type"]?.keyword == "url" {
                    guard let source = sources[i] else { continue }
                    if source.hasPrefix("#") { // an SVG <mask> (CSS Masking 1 §7.1): its coverage over the box is the picture
                        // (SVG content: its builder's `coverage`, NNSVGBuilder.layerMask)
                        guard let cg = (view as? NNBoxView)?.svgMaskCoverage(String(source.dropFirst()), size: size)
                            ?? coverage?(String(source.dropFirst()), size) else { continue }
                        image = NNBackgroundImage(coverage: cg, size: size)
                    } else {
                        image = NNBackgroundImage.cached(source)
                        if image == nil {
                            NNBackgroundImage.load(source) { [weak view] in
                                guard let view else { return }
                                view.setNeedsLayout()
                                NNBackdropView.contentChanged(in: view) // (the bars' bands and snapshots over it, as an <img>'s)
                            }
                            continue
                        }
                    }
                }
                // (the canvas's own fixed layers too: `body { background: … fixed }`, the root's background, §2.11.2)
                let fixed = props.image == .backgroundImage && Self.isFixed(s, i)
                    ? (view as? NNBoxView)?.fixedBackgroundDocument ?? (view as? NNCanvasView)?.document : nil
                let t = NNBackgroundTile(index: i, style: s, size: size, natural: image?.natural ?? NNNaturalSize(), props: props, canvas: canvas,
                                         viewport: fixed.map { CGSize(width: $0.env.width, height: $0.env.height) })
                guard t.size.width > 0, t.size.height > 0, !t.paint.isEmpty else { continue }
                let clip = reuse.next() ?? NNBackgroundClipLayer()
                clip.index = i
                if let image {
                    guard let cg = image.image(for: t.size, scale: scale) else { continue }
                    clip.update(t, image: cg, nearest: s.pixelated)
                } else {
                    clip.update(t, value, matrix)
                }
                // the painting area's curve (Backgrounds 3 §5.3): a padding- or content-box layer of a rounded box is
                // clipped to that edge's radii; border-area (Backgrounds 4 §2.1) to the area the borders paint
                let box = canvas == nil ? view as? NNBoxView : nil
                var curve: CGPath?
                if t.clipsToBorderArea, props.image == .backgroundImage { curve = box?.borderArea(size) }
                else if let box, box.corners.isRounded, t.paint != CGRect(origin: .zero, size: size), t.paint.width < 1e4 {
                    let inset = [t.paint.minY, size.width - t.paint.maxX, size.height - t.paint.maxY, t.paint.minX]
                    let local = CGRect(origin: .zero, size: t.paint.size)
                    var to = CGAffineTransform(translationX: -t.paint.minX, y: -t.paint.minY)
                    curve = box.corners.contour(size, inset: inset)?.copy(using: &to)
                        ?? NNCorners.path(NNCorners.inner(box.corners.fitted(to: size), inset), in: local)
                }
                if let curve {
                    let m = clip.mask as? CAShapeLayer ?? CAShapeLayer()
                    m.frame = CGRect(origin: .zero, size: t.paint.size); m.path = curve; m.fillRule = .evenOdd
                    clip.mask = m
                } else if clip.mask != nil { clip.mask = nil }
                // background-blend-mode (Compositing 1 §9): the layer blends with the layers and the color below it
                let mode = modes.isEmpty ? nil : modes[i % modes.count].keyword
                let filter = NNBlend.filter(mode)
                if (clip.compositingFilter as? String) != filter { clip.compositingFilter = filter }
                if let fixed, let box = view as? NNBoxView { // still while the page scrolls (NNDocument.updateFixedBackgrounds)
                    fixed.fixedBackgrounds.add(box)
                    clip.shift(fixed.viewportOffset(of: box))
                } else if let fixed, let c = view as? NNCanvasView {
                    clip.shift(c.fixedOffset(fixed))
                } else { clip.shift(.zero) }
                clips.append(clip)
            }
        }
        // the layers stay from one layout to the next (a restyle or a resize reconfigures them in place)
        if container.sublayers?.count != clips.count || zip(container.sublayers ?? [], clips).contains(where: { $0 !== $1 }) {
            container.sublayers = clips
        }
    }
}

extension NNBackgroundImages {
    /// Whether background layer `i` is `background-attachment: fixed` (the converter's list, or an inline keyword).
    static func isFixed(_ s: NNComputedStyle, _ i: Int) -> Bool {
        switch s[.backgroundAttachment] {
        case .list(let l) where !l.isEmpty: return l[i % l.count].keyword == "fixed"
        case .keyword(let k): return k == "fixed"
        default: return false
        }
    }

    /// Layer `i`'s `background-attachment` as CSSOM reads it (getComputedStyle: one value per image layer, the list
    /// repeated, as Chrome); `local` is held as `scroll`.
    static func attachment(_ s: NNComputedStyle, _ i: Int) -> String { isFixed(s, i) ? "fixed" : "scroll" }

    /// A transform on `el` or an ancestor (not the root: it moves its own fixed background along), or a `will-change`
    /// naming one: its fixed background layers are `scroll` (CSS Transforms 1 §6, as Chrome 157: a translateX(0) or a
    /// will-change: transform ancestor; a filter, perspective, opacity or paint containment keep them fixed).
    static func transformed(_ el: NNElement) -> Bool {
        var e: NNElement? = el
        while let cur = e, cur.parent != nil, let s = cur.style {
            if !NNTransform.isIdentity(s) { return true }
            if let w = s[.willChange].keyword, w != "auto",
               w.split(separator: " ").contains(where: { ["transform", "translate", "rotate", "scale"].contains(String($0)) }) { return true }
            e = cur.parent
        }
        return false
    }
}

extension NNBoxView {
    /// The document a fixed background layer is still in while it scrolls (nil outside one, or in a transformed box:
    /// laid as `scroll`).
    var fixedBackgroundDocument: NNDocument? {
        if let el = box?.owner, NNBackgroundImages.transformed(el) { return nil }
        var v = superview
        while let cur = v, !(cur is NNDocumentView) { v = cur.superview }
        return (v as? NNDocumentView)?.document
    }
}

/// Compositing and Blending 1: CSS blend modes as Core Animation's compositing filters (the CIFilter blend modes and
/// plus-lighter's `plusL`), nil for `normal`.
enum NNBlend {
    static func filter(_ mode: String?) -> String? {
        guard let mode, mode != "normal" else { return nil }
        if mode == "plus-lighter" { return "plusL" }
        // multiply → multiplyBlendMode, color-dodge → colorDodgeBlendMode
        let parts = mode.split(separator: "-")
        return parts.enumerated().map { $0 == 0 ? String($1) : $1.prefix(1).uppercased() + $1.dropFirst() }.joined() + "BlendMode"
    }
}

/// One background-image layer: a layer clipped to its painting area holding the tile (a CAGradientLayer at the tile's
/// size, or an image layer), repeated by a CAReplicatorLayer per axis that repeats.
final class NNBackgroundClipLayer: CALayer {
    /// The layer's index in the CSS list (the mask's per-layer mode and composite: NNMaskComposite).
    var index = 0
    /// The tile last laid (NNAnimations moves it: an animated background-position).
    private(set) var laid: NNBackgroundTile?
    /// Repeating axes whose background-position is animated: one more tile there, as the track moves the tiles by up to
    /// one step (NNAnimations.folded).
    var moving = (x: false, y: false) { didSet { if moving != oldValue, let laid { place(laid) } } }
    private var tile: CALayer = CAGradientLayer()
    private var repeaters: [CAReplicatorLayer] = []
    private var instances = (x: 1, y: 1)

    /// The layer drawn into a bitmap in its own coordinates (NNMaskComposite): a gradient's tiles with Core Graphics
    /// (NNGradient.draw), an image's with Core Animation's render.
    func paint(into ctx: CGContext) {
        guard let g = tile as? CAGradientLayer, let t = laid else { render(in: ctx); return }
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.clip(to: bounds)
        for iy in 0..<instances.y {
            for ix in 0..<instances.x {
                ctx.saveGState()
                ctx.translateBy(x: g.frame.minX + CGFloat(ix) * t.step.width, y: g.frame.minY + CGFloat(iy) * t.step.height)
                NNGradient.draw(g, in: ctx)
                ctx.restoreGState()
            }
        }
    }

    override init() {
        super.init()
        masksToBounds = true
        actions = ["sublayerTransform": NSNull()] // a fixed layer's shift follows the scroll at once
    }

    /// A fixed layer's tiles (laid in the viewport's coordinates) moved to the box: `offset` is the box's place in the
    /// viewport (NNDocument.updateFixedBackgrounds, per scroll): a transform of the tiles, nothing drawn again.
    func shift(_ offset: CGPoint) {
        let t = laid?.fixed == true ? CATransform3DMakeTranslation(-offset.x, -offset.y, 0) : CATransform3DIdentity
        if !CATransform3DEqualToTransform(sublayerTransform, t) { sublayerTransform = t }
    }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError("not used") }

    func update(_ t: NNBackgroundTile, _ value: NNStyleValue, _ matrix: NNColorMatrix) {
        use(gradient: true)
        place(t)
        NNGradient.configure(tile as! CAGradientLayer, value, size: t.size, matrix: matrix)
    }

    /// A `url()` layer's tile: the picture scaled to the tile.
    /// `nearest`: scaled without smoothing (image-rendering: pixelated, crisp-edges).
    func update(_ t: NNBackgroundTile, image: CGImage, nearest: Bool = false) {
        use(gradient: false)
        place(t)
        if (tile.contents as AnyObject?) !== image { tile.contents = image }
        let filter: CALayerContentsFilter = nearest ? .nearest : .linear
        if tile.magnificationFilter != filter { tile.magnificationFilter = filter; tile.minificationFilter = filter }
    }

    /// The tile layer of the kind the layer needs (a recycled clip layer may have held the other kind).
    private func use(gradient: Bool) {
        guard (tile is CAGradientLayer) != gradient else { return }
        let new = gradient ? CAGradientLayer() : CALayer()
        if !gradient { new.contentsGravity = .resize }
        if let parent = tile.superlayer { parent.replaceSublayer(tile, with: new) }
        tile = new
    }

    private func place(_ t: NNBackgroundTile) {
        laid = t
        if !t.fixed, !CATransform3DIsIdentity(sublayerTransform) { sublayerTransform = CATransform3DIdentity }
        frame = t.paint
        tile.frame = CGRect(x: t.origin.x - t.paint.minX, y: t.origin.y - t.paint.minY, width: t.size.width, height: t.size.height)
        let more = (x: moving.x && (t.period.x ?? 0) > 0 ? 1 : 0, y: moving.y && (t.period.y ?? 0) > 0 ? 1 : 0)
        instances = (x: max(t.count.x + more.x, 1), y: max(t.count.y + more.y, 1))
        let axes = [(t.count.x + more.x, CGSize(width: t.step.width, height: 0)), (t.count.y + more.y, CGSize(width: 0, height: t.step.height))].filter { $0.0 > 1 }
        if repeaters.count != axes.count {
            repeaters = axes.map { _ in CAReplicatorLayer() }
            var top: CALayer = tile
            for r in repeaters { r.addSublayer(top); top = r }
            sublayers = [top]
        } else if repeaters.isEmpty, tile.superlayer !== self {
            sublayers = [tile]
        }
        for (r, (count, step)) in zip(repeaters, axes) {
            r.frame = bounds
            r.instanceCount = count
            r.instanceTransform = CATransform3DMakeTranslation(step.width, step.height, 0)
        }
    }
}

/// Where layer `index` of a box's background images paints (CSS Backgrounds 3 §3.6–§3.9): the painting area
/// (`background-clip`), the tile's size (`background-size` against the positioning area, `background-origin`), the
/// first tile's origin (`background-position`), and how many tiles `background-repeat` lays at which steps to cover the
/// painting area. Gradients have no intrinsic size: `auto` and `cover`/`contain` are the positioning area's; an image's
/// natural dimensions decide them (§3.9, CSS Images 3 §5.3.1: NNNaturalSize.concrete / fitted). Lists shorter
/// than the layers repeat (CSS); an empty list is the initial value.
struct NNBackgroundTile {
    var paint: CGRect = .zero, size: CGSize = .zero, origin: CGPoint = .zero
    var step: CGSize = .zero, count = (x: 1, y: 1)
    /// The positioning area less the tile, per axis: what a background-position percentage is of.
    var slack: CGSize = .zero
    /// `background-clip: border-area`: painted in the border box, clipped to the borders' area (NNBoxView.borderArea).
    var clipsToBorderArea = false
    /// Per axis, what a change of background-position does: nil moves the tile; a step, the tiles repeating at it (a move
    /// by a whole step looks the same); 0, nothing (`space` with two or more tiles ignores the position).
    var period: (x: CGFloat?, y: CGFloat?) = (nil, nil)
    /// `background-attachment: fixed` (Backgrounds 3 §3.5): the tiles are laid in the viewport's coordinates over the
    /// whole viewport (`viewport`), moved to the box by its place in the viewport (NNBackgroundClipLayer.shift).
    var fixed = false

    /// `viewport`: the viewport's size when the layer is fixed (NNBackgroundImages.fixedViewport), nil otherwise.
    init(index i: Int, style s: NNComputedStyle, size box: CGSize, natural: NNNaturalSize = NNNaturalSize(),
         props: NNBackgroundImages.Props = .background, canvas: CGRect? = nil, viewport: CGSize? = nil) {
        func item(_ p: NNProp) -> NNStyleValue? { s[p].list.flatMap { $0.isEmpty ? nil : $0[i % $0.count] } }
        func px(_ p: NNProp, _ basis: CGFloat) -> CGFloat {
            switch s[p] { case .number(let n): return CGFloat(n); case .percent(let v): return CGFloat(v) / 100 * basis; default: return 0 }
        }
        let border = UIEdgeInsets(top: px(.borderTopWidth, 0), left: px(.borderLeftWidth, 0), bottom: px(.borderBottomWidth, 0), right: px(.borderRightWidth, 0))
        let padding = UIEdgeInsets(top: px(.paddingTop, box.width), left: px(.paddingLeft, box.width), bottom: px(.paddingBottom, box.width),
                                   right: px(.paddingRight, box.width))
        func area(_ keyword: String?, _ fallback: String) -> CGRect {
            let r = CGRect(origin: .zero, size: box)
            switch keyword ?? fallback {
            case "padding-box": return r.inset(by: border)
            // a CSS box has no SVG boxes (Masking 1 §6.4, §6.5): fill-box is its content box, stroke-box and view-box its
            // border box (SVG content takes them as they are: NNSVGBuilder.layerMask)
            case "content-box", "fill-box": return r.inset(by: border).inset(by: padding)
            default: return r // border-box, stroke-box, view-box, text
            }
        }
        // a fixed layer's positioning area is the viewport (§3.5: background-origin does not apply)
        let positioning = viewport.map { CGRect(origin: .zero, size: $0) } ?? area(item(props.origin)?.keyword, props.origin0)
        fixed = viewport != nil
        paint = area(item(props.clip)?.keyword, "border-box")
        clipsToBorderArea = item(props.clip)?.keyword == "border-area"
        if item(props.clip)?.keyword == "no-clip" { paint = paint.insetBy(dx: -1e5, dy: -1e5) } // a mask layer painted unclipped
        if let canvas { paint = canvas; clipsToBorderArea = false } // the root's background covers the canvas (Backgrounds 3 §2.11.2)
        func length(_ v: NNStyleValue, _ basis: CGFloat) -> CGFloat? {
            switch v {
            case .number(let n): return CGFloat(n)
            case .em(let e): return CGFloat(e * (s[.fontSize].number ?? 16))
            case .percent(let p): return CGFloat(p) / 100 * basis
            case .list(let parts): return parts.reduce(0) { $0 + (length($1, basis) ?? 0) }
            default: return nil // auto
            }
        }
        // the positioning area is the default object size (CSS Images 3 §5.3.1; gradients have no natural dimensions)
        var tile: CGSize
        switch item(props.size) {
        case .keyword("cover")?, .keyword("contain")?: tile = natural.fitted(positioning.size, cover: item(props.size) == .keyword("cover"))
        case .list(let wh)? where wh.count == 2:
            tile = natural.concrete(width: length(wh[0], positioning.width), height: length(wh[1], positioning.height), area: positioning.size)
        default: tile = natural.concrete(area: positioning.size) // auto
        }
        let rep = item(props.repeat_)?.list?.compactMap(\.keyword) ?? ["repeat", "repeat"]
        let repeatX = rep.first ?? "repeat", repeatY = rep.count > 1 ? rep[1] : repeatX
        // round: as many whole tiles as fit (at least one), stretched to fill
        let unrounded = tile
        if repeatX == "round", tile.width > 0 { tile.width = positioning.width / max(1, (positioning.width / tile.width).rounded()) }
        if repeatY == "round", tile.height > 0 { tile.height = positioning.height / max(1, (positioning.height / tile.height).rounded()) }
        // round on one axis with an auto size on the other: that one keeps the image's ratio (§3.9)
        func autoSize(_ i: Int) -> Bool {
            if case .list(let wh)? = item(props.size), wh.count == 2 { return wh[i] == .keyword("auto") }
            return item(props.size) == nil || item(props.size) == .keyword("auto")
        }
        if repeatX == "round", repeatY != "round", autoSize(1), unrounded.width > 0 { tile.height = unrounded.height * tile.width / unrounded.width }
        if repeatY == "round", repeatX != "round", autoSize(0), unrounded.height > 0 { tile.width = unrounded.width * tile.height / unrounded.height }
        size = tile
        slack = CGSize(width: positioning.width - tile.width, height: positioning.height - tile.height)
        // [x%, x px, y%, y px]; an offset in em is the element's font size's
        let pos = item(props.position)?.list?.compactMap { v -> Double? in
            if case .em(let e) = v { return e * (s[.fontSize].number ?? 16) }
            return v.number
        } ?? [0, 0, 0, 0]
        var o = CGPoint(x: positioning.minX + (positioning.width - tile.width) * CGFloat(pos.count == 4 ? pos[0] : 0) / 100 + CGFloat(pos.count == 4 ? pos[1] : 0),
                        y: positioning.minY + (positioning.height - tile.height) * CGFloat(pos.count == 4 ? pos[2] : 0) / 100 + CGFloat(pos.count == 4 ? pos[3] : 0))
        step = tile
        func lay(_ mode: String, _ origin: inout CGFloat, _ tileLen: CGFloat, _ stepLen: inout CGFloat, _ area: CGFloat, _ start: CGFloat,
                 _ paintMin: CGFloat, _ paintMax: CGFloat, _ period: inout CGFloat?) -> Int {
            guard tileLen > 0 else { return 1 }
            switch mode {
            case "no-repeat": return 1
            case "space": // whole tiles only, the first and last at the area's edges, the space shared between them
                let n = Double(floor(area / tileLen)).saturatingInt // (the tiles' pitch: the count drawn is capped below)
                if n >= 2 { stepLen = tileLen + (area - CGFloat(n) * tileLen) / CGFloat(n - 1); origin = start; period = 0 }
                if n < 2 { return 1 }
                fallthrough
            default: // repeat, round: from the positioned tile in both directions until the painting area is covered
                if period == nil { period = stepLen }
                let back = ceil((origin - paintMin) / stepLen)
                origin -= back * stepLen
                return min(4096, max(1, Double(ceil((paintMax - origin) / stepLen)).saturatingInt))
            }
        }
        var sx = step.width, sy = step.height
        // a fixed layer's tiles cover the viewport (the box's painting area moves under them as the page scrolls)
        let cover = viewport.map { CGRect(origin: .zero, size: $0) } ?? paint
        count.x = lay(repeatX, &o.x, tile.width, &sx, positioning.width, positioning.minX, cover.minX, cover.maxX, &period.x)
        count.y = lay(repeatY, &o.y, tile.height, &sy, positioning.height, positioning.minY, cover.minY, cover.maxY, &period.y)
        step = CGSize(width: sx, height: sy)
        origin = o
    }
}

/// CSS linear, radial and conic gradients (repeating ones too) on a CAGradientLayer.
enum NNGradient {
    /// A configured gradient layer's picture drawn with Core Graphics in its own coordinates (y down, its bounds), for
    /// the pictures made from gradients (mask bitmaps: NNMaskComposite, an inline box's sliced gradients, gradient border
    /// images): CAGradientLayer's `render(in:)` shifts the colours (pure sRGB blue as (5, 51, 255), red as (255, 38, 0)
    /// in an sRGB bitmap, on the simulator and Catalyst alike), while Core Animation's on-screen drawing does not.
    static func draw(_ g: CAGradientLayer, in ctx: CGContext) {
        guard let colors = g.colors as? [CGColor], !colors.isEmpty else { return }
        let n = colors.count
        let locations = g.locations?.map { CGFloat($0.doubleValue) } ?? (0..<n).map { n == 1 ? 0 : CGFloat($0) / CGFloat(n - 1) }
        guard let space = CGColorSpace(name: CGColorSpace.extendedSRGB),
              let gradient = CGGradient(colorsSpace: space, colors: colors as CFArray, locations: locations) else { return }
        let size = g.bounds.size
        let a = CGPoint(x: g.startPoint.x * size.width, y: g.startPoint.y * size.height)
        let b = CGPoint(x: g.endPoint.x * size.width, y: g.endPoint.y * size.height)
        let both: CGGradientDrawingOptions = [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        ctx.saveGState()
        defer { ctx.restoreGState() }
        ctx.clip(to: CGRect(origin: .zero, size: size))
        switch g.type {
        case .radial: // an ellipse around the start point, its radii the end point's offsets
            let rx = abs(b.x - a.x), ry = abs(b.y - a.y)
            guard rx > 0, ry > 0 else { return }
            ctx.translateBy(x: a.x, y: a.y)
            ctx.scaleBy(x: rx, y: ry)
            ctx.drawRadialGradient(gradient, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: 1, options: both)
        case .conic: // clockwise (y down) from the direction of the end point
            CGContextDrawConicGradient(ctx, gradient, a, atan2(b.y - a.y, b.x - a.x))
        default:
            ctx.drawLinearGradient(gradient, start: a, end: b, options: both)
        }
    }

    static func configure(_ g: CAGradientLayer, _ value: NNStyleValue, size: CGSize, matrix: NNColorMatrix) {
        guard case .object(let o) = value, let rawStops = o["stops"]?.list, size.width > 0, size.height > 0 else { return }
        let radial = o["type"]?.keyword == "radial"
        let length: CGFloat
        var reach: CGFloat = 1 // how far a repeating gradient must repeat, in lengths of its line (radial: to the farthest corner)
        if o["type"]?.keyword == "conic" {
            // the center, and the direction the turn starts in (`from <angle>`, clockwise from up); positions are
            // fractions of the turn
            g.type = .conic
            let at = o["at"]?.list ?? []
            let c = CGPoint(x: at.count == 2 ? resolve(at[0], size.width) : size.width / 2, y: at.count == 2 ? resolve(at[1], size.height) : size.height / 2)
            let a = CGFloat(o["angle"]?.number ?? 0) * .pi / 180
            g.startPoint = CGPoint(x: c.x / size.width, y: c.y / size.height)
            g.endPoint = CGPoint(x: (c.x + sin(a) * 10) / size.width, y: (c.y - cos(a) * 10) / size.height)
            length = 360 // stop positions in degrees
        } else if radial {
            g.type = .radial
            let (center, radii) = Self.radial(o, size: size)
            if o["repeating"] != nil {
                reach = [CGPoint.zero, CGPoint(x: size.width, y: 0), CGPoint(x: 0, y: size.height), CGPoint(x: size.width, y: size.height)]
                    .map { hypot(($0.x - center.x) / radii.width, ($0.y - center.y) / radii.height) }.max() ?? 1
                reach = max(reach, 1)
            }
            g.startPoint = CGPoint(x: center.x / size.width, y: center.y / size.height)
            g.endPoint = CGPoint(x: (center.x + radii.width * reach) / size.width, y: (center.y + radii.height * reach) / size.height)
            length = radii.width // the gradient ray runs to the right (CSS Images 3 §3.2)
        } else {
            g.type = .axial
            let angle = Self.angle(o, size: size) * .pi / 180
            let dir = CGPoint(x: sin(angle), y: -cos(angle))
            length = abs(size.width * dir.x) + abs(size.height * dir.y)
            // CAGradientLayer draws isolines perpendicular to start→end in unit space; CSS wants them perpendicular to
            // the gradient line in points: in unit space that normal is (dir.x·w, dir.y·h)
            let n = CGPoint(x: dir.x * size.width, y: dir.y * size.height)
            let k = length / (2 * (n.x * n.x + n.y * n.y))
            g.startPoint = CGPoint(x: 0.5 - k * n.x, y: 0.5 - k * n.y)
            g.endPoint = CGPoint(x: 0.5 + k * n.x, y: 0.5 + k * n.y)
        }
        // stop positions: lengths along the gradient line, auto ones spread evenly, never decreasing (CSS Images 3 §3.5)
        var stops: [(NNColor, CGFloat?)] = rawStops.compactMap { s in
            guard let p = s.list, p.count == 2, let c = p[0].color else { return nil }
            switch p[1] {
            case .keyword: return (c, nil)
            case let v: return (c, length > 0 ? Self.resolve(v, length) / length : 0)
            }
        }
        guard !stops.isEmpty else { return }
        if stops[0].1 == nil { stops[0].1 = 0 }
        if stops[stops.count - 1].1 == nil { stops[stops.count - 1].1 = 1 }
        var last = stops[0].1! // (a first stop before 0 stays there: the line is lengthened below)
        var i = 0
        while i < stops.count {
            if let p = stops[i].1 { last = max(p, last); stops[i].1 = last; i += 1; continue }
            var j = i
            while stops[j].1 == nil { j += 1 }
            let end = max(stops[j].1!, last), n = CGFloat(j - i + 1)
            for k in i..<j { stops[k].1 = last + (end - last) * CGFloat(k - i + 1) / n }
            i = j
        }
        // repeating-*: the first-to-last stop interval repeats along the whole line (CSS Images 3 §3.6), here unrolled
        // into stops over 0…1 (a line shorter than the period, or 4096 stops at most)
        if o["repeating"] != nil { stops = Self.repeated(stops.map { ($0.0, $0.1!) }, reach: reach).map { ($0.0, $0.1) } }
        // stops past the line's ends (`blue 200%`): the line lengthened to reach them, as the colours run on beyond the box
        // (CAGradientLayer pins locations to 0…1); a radial gradient's ray from its centre only. Android: NNGradient.draw.
        // a ray from a centre (radial, conic) starts at 0: stops before it give way to the colour at 0 (Images 3 §3.5.1)
        if o["repeating"] == nil, radial || g.type == .conic, let first = stops.first?.1, first < 0 {
            if let k = stops.firstIndex(where: { $0.1! >= 0 }) {
                let (c0, p0) = stops[k - 1], (c1, p1) = stops[k]
                let t = Double(-p0! / (p1! - p0!))
                stops = [(c0.mixed(with: c1, weight: 1 - t, in: o["space"]?.keyword ?? "srgb", hue: o["hue"]?.keyword ?? "shorter"), 0)] + stops[k...]
            } else { stops = [(stops[stops.count - 1].0, 0), (stops[stops.count - 1].0, 1)] }
        }
        if o["repeating"] == nil, g.type != .conic, let first = stops.first?.1, let end = stops.last?.1, first < 0 || end > 1 {
            let lo = radial ? 0 : min(first, 0), hi = max(end, 1), s = g.startPoint, e = g.endPoint
            if !radial { g.startPoint = CGPoint(x: s.x + (e.x - s.x) * lo, y: s.y + (e.y - s.y) * lo) }
            g.endPoint = CGPoint(x: s.x + (e.x - s.x) * hi, y: s.y + (e.y - s.y) * hi)
            stops = stops.map { ($0.0, ($0.1! - lo) / (hi - lo)) }
        }
        // the interpolation space (`in oklab`, Tailwind's default; `in hsl` / `in oklch longer hue`: CSS Images 4 §3.5,
        // Color 4 §12) and premultiplied alpha: subdivide each segment, CAGradientLayer then interpolates the short
        // pieces linearly. Color filters apply to the interpolated colors, like to pixels.
        let space = o["space"]?.keyword ?? "srgb", hue = o["hue"]?.keyword ?? "shorter"
        // (a hue arc bends more than a straight line through Oklab: twice the pieces, an `in oklch` stop 11 off Chrome at 8)
        let pieces = ["hsl", "hwb", "lch", "oklch"].contains(space) ? 16 : 8
        var colors: [CGColor] = [], locations: [NSNumber] = []
        for (k, (c, p)) in stops.enumerated() {
            if k > 0 {
                let (c0, p0) = stops[k - 1]
                let steps = p! - p0! > 0.001 && c0 != c ? pieces : 0
                for s in stride(from: 1, to: steps, by: 1) {
                    let t = Double(s) / Double(steps)
                    colors.append(matrix.apply(c0.mixed(with: c, weight: 1 - t, in: space, hue: hue)).uiColor.cgColor)
                    locations.append(NSNumber(value: Double(p0! + (p! - p0!) * CGFloat(t))))
                }
            }
            colors.append(matrix.apply(c).uiColor.cgColor)
            locations.append(NSNumber(value: Double(p!)))
        }
        g.colors = colors
        g.locations = locations
    }

    /// Stops of a repeating gradient (positions in lengths of the line, never decreasing) unrolled over 0…`reach`, then
    /// scaled to 0…1 and cut there: the period is last − first; a zero period paints the stops' average color (CSS
    /// Images 3 §3.6). 4096 stops at most.
    static func repeated(_ stops: [(NNColor, CGFloat)], reach: CGFloat = 1) -> [(NNColor, CGFloat)] {
        guard let first = stops.first?.1, let last = stops.last?.1 else { return stops }
        let period = last - first
        guard period > 1e-6 else {
            let n = Double(stops.count)
            let avg = stops.reduce(NNColor(r: 0, g: 0, b: 0, a: 0)) { NNColor(r: $0.r + $1.0.r / n, g: $0.g + $1.0.g / n, b: $0.b + $1.0.b / n, a: $0.a + $1.0.a / n) }
            return [(avg, 0), (avg, 1)]
        }
        var out: [(NNColor, CGFloat)] = []
        var k = (first / period).rounded(.up) // shift so that one copy starts at or before 0
        while out.count < 4096 {
            for (c, p) in stops { out.append((c, (p - k * period) / reach)) }
            if last - k * period >= reach { break }
            k -= 1
        }
        return cut(out)
    }

    /// Stops cut to 0…1: the colors at 0 and 1 interpolated (sRGB) between their neighbours.
    static func cut(_ stops: [(NNColor, CGFloat)]) -> [(NNColor, CGFloat)] {
        func at(_ x: CGFloat) -> NNColor {
            guard let j = stops.firstIndex(where: { $0.1 >= x }) else { return stops.last!.0 }
            guard j > 0, stops[j].1 > stops[j - 1].1 else { return stops[j].0 }
            let (a, b) = (stops[j - 1], stops[j])
            return a.0.mixed(with: b.0, weight: Double((b.1 - x) / (b.1 - a.1)), in: "srgb")
        }
        guard stops.count > 1 else { return stops }
        let inner = stops.filter { $0.1 > 0 && $0.1 < 1 }
        return [(at(0), 0)] + inner + [(at(1), 1)]
    }

    /// A px, % or %+px length (NNCSSText) against `basis`.
    private static func resolve(_ v: NNStyleValue, _ basis: CGFloat) -> CGFloat {
        switch v {
        case .number(let px): return CGFloat(px)
        case .percent(let p): return CGFloat(p) / 100 * basis
        case .list(let parts): return parts.reduce(0) { $0 + resolve($1, basis) }
        default: return 0
        }
    }

    /// A radial gradient's center and radii in points (CSS Images 3 §3.2.2): the position (`at`, default center), then
    /// an explicit size, or the extent keyword (default farthest-corner) measured from the center to the box's sides or
    /// corners; a corner ellipse keeps the aspect ratio of the matching side ellipse (√2 × its radii).
    static func radial(_ o: [String: NNStyleValue], size: CGSize) -> (center: CGPoint, radii: CGSize) {
        let at = o["at"]?.list ?? []
        let c = CGPoint(x: at.count == 2 ? resolve(at[0], size.width) : size.width / 2, y: at.count == 2 ? resolve(at[1], size.height) : size.height / 2)
        let circle = o["shape"]?.keyword == "circle"
        if let s = o["size"]?.list, !s.isEmpty {
            let rx = max(resolve(s[0], size.width), 0.01)
            return (c, CGSize(width: rx, height: circle || s.count < 2 ? rx : max(resolve(s[1], size.height), 0.01)))
        }
        let extent = o["extent"]?.keyword ?? "farthest-corner"
        let far = extent.hasPrefix("farthest")
        let pick = { (a: CGFloat, b: CGFloat) in far ? max(a, b) : min(a, b) }
        let sx = pick(abs(c.x), abs(size.width - c.x)), sy = pick(abs(c.y), abs(size.height - c.y))
        let corner = extent.hasSuffix("corner")
        if circle {
            let r = max(corner ? hypot(sx, sy) : pick(sx, sy), 0.01)
            return (c, CGSize(width: r, height: r))
        }
        let k: CGFloat = corner ? sqrt(2) : 1
        return (c, CGSize(width: max(sx * k, 0.01), height: max(sy * k, 0.01)))
    }

    /// Gradient line angle in CSS degrees (0 = to top, clockwise); `to <corner>` depends on the box's aspect ratio.
    private static func angle(_ o: [String: NNStyleValue], size: CGSize) -> CGFloat {
        if let a = o["angle"]?.number { return CGFloat(a) }
        let to = o["to"]?.keyword ?? "bottom"
        let v = to.contains("top") ? -1.0 : to.contains("bottom") ? 1.0 : 0
        let h = to.contains("left") ? -1.0 : to.contains("right") ? 1.0 : 0
        if v == 0 { return h > 0 ? 90 : 270 }
        if h == 0 { return v > 0 ? 180 : 0 }
        // toward a corner: perpendicular to the diagonal joining the two neighbouring corners
        let dx = h * Double(size.height), dy = v * Double(size.width)
        return CGFloat(atan2(dx, -dy) * 180 / .pi)
    }
}

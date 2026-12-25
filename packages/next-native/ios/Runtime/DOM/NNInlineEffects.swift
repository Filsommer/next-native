// Effects on inline boxes (CSS Masking 1 §3–7, Filter Effects 1 §5, Compositing 1 §3.2): an inline box with a
// `clip-path`, a `mask-image`, a `filter` that is more than colour functions (blur(), drop-shadow(), url()), a
// `mix-blend-mode` or an `opacity` below 1 is a stacking context, painted after the line's other content (CSS 2.1 Appendix E step 8). Its
// content (its backgrounds, borders, shadows and text: NNTextLayout.draw(in:effect:)) is drawn into a layer of its own
// over the union of its fragments, and the effect applies to that layer as to a box's: the clip path against its first
// fragment's border box (Blink's and Gecko's reference box of a broken inline: CSS Masking 1 leaves it open), the mask
// over the fragments' bounding box, the filter on its picture, the blend mode as the layer's compositing filter, the opacity
// as the layer's (the group: overlapping fragments, a background under the text). The colour functions of `filter` are already in the colours
// (NNComputedStyle.colorMatrix). The Kotlin twin: text/NNTextLayout.kt Laid.drawEffect.
//
// Not modelled: an effect inside another one (drawn in the outer one's layer without its own), url() mask images
// (gradients only), url() clip paths and SVG <mask>s on an inline box.

import CoreImage
import UIKit

enum NNInlineEffects {
    /// Whether an inline box with style `s` paints as a layer of its own.
    static func applies(_ s: NNComputedStyle) -> Bool {
        if case .keyword(let t) = s[.clipPath], t != "none", !t.hasPrefix("url(") { return true }
        if NNBackgroundImages.paints(s, .mask) { return true }
        if NNBlend.filter(s[.mixBlendMode].keyword) != nil || (s[.opacity].number ?? 1) < 1 { return true }
        return (s[.filter].list ?? []).contains { ["blur", "drop-shadow", "url"].contains($0.list?.first?.keyword ?? "") }
    }

    /// How far the filter's result reaches past the box (blur: 3σ; a drop shadow: its offset and blur).
    static func outset(_ s: NNComputedStyle) -> CGFloat {
        var d: CGFloat = 0
        for f in s[.filter].list ?? [] {
            guard let p = f.list else { continue }
            switch p.first?.keyword {
            case "blur": d += 3 * CGFloat(p.dropFirst().first?.number ?? 0)
            case "drop-shadow" where p.count == 5:
                d += max(abs(CGFloat(p[1].number ?? 0)), abs(CGFloat(p[2].number ?? 0))) + 3 * CGFloat(p[3].number ?? 0) / 2
            default: break
            }
        }
        return ceil(d)
    }
}

/// The layer of one inline effect (NNTextView.syncEffects), over its content's ink: its picture drawn and filtered in
/// `display`, its clip path and mask as the layer's mask, its blend mode as its compositing filter.
final class NNInlineEffectLayer: CALayer {
    weak var view: NNTextView?
    var index = 0
    /// The effect's fragments' union (the mask's and the url() filter's box) and its first fragment (the clip path's
    /// reference box) in the layer's coordinates.
    private var box: CGRect = .zero
    private var first: CGRect = .zero
    private static let context = CIContext(options: [.cacheIntermediates: false])

    override init() { super.init() }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { fatalError("not used") }
    override func action(forKey event: String) -> CAAction? { NSNull() }

    /// Places the layer over effect `index` of `text` (drawn in `content`, the view's content box) and sets its mask and
    /// compositing; false when the effect is on no line.
    func place(_ text: NNTextLayout, in content: CGRect) -> Bool {
        guard index < text.effects.count, let (union, head, ink) = text.effectBox(index, in: content) else { return false }
        let s = text.effects[index].style
        let room = NNInlineEffects.outset(s)
        // a url() filter's region may reach further: its default is 10 % around the box (Filter Effects 1 §6.1)
        let more = (s[.filter].list ?? []).contains { $0.list?.first?.keyword == "url" } ? ceil(max(union.width, union.height) * 0.1) + 1 : 0
        // on whole device pixels: the picture is not resampled (a fractional origin blurs its glyphs)
        let scale = view?.window?.screen.scale ?? UIScreen.main.scale
        // over the content's ink (its shadows, outlines, text-shadows, underlines reach past its fragments), the filter's
        // reach around it
        let r = ink.union(union.insetBy(dx: -more, dy: -more)).insetBy(dx: -room, dy: -room)
        let x0 = floor(r.minX * scale) / scale, y0 = floor(r.minY * scale) / scale
        let frame = CGRect(x: x0, y: y0, width: ceil(r.maxX * scale) / scale - x0, height: ceil(r.maxY * scale) / scale - y0)
        self.frame = frame
        box = union.offsetBy(dx: -frame.minX, dy: -frame.minY)
        first = head.offsetBy(dx: -frame.minX, dy: -frame.minY)
        contentsScale = scale
        compositingFilter = NNBlend.filter(s[.mixBlendMode].keyword)
        opacity = Float(s[.opacity].number ?? 1) // the group's opacity (an effect inside another takes it in its colours)
        mask = makeMask(s)
        setNeedsDisplay()
        return true
    }

    /// clip-path (a basic shape or a box against the reference box) and mask-image layers (laid out over it, as a box's:
    /// NNBoxView.layoutMasks); with both, the clip path masks the mask layers.
    private func makeMask(_ s: NNComputedStyle) -> CALayer? {
        let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        var clip: CAShapeLayer?
        if case .keyword(let text) = s[.clipPath], text != "none", !text.hasPrefix("url(") {
            let r = px(.borderTopLeftRadius)
            let geometry = NNClipShape.Box(size: first.size, border: [px(.borderTopWidth), px(.borderRightWidth), px(.borderBottomWidth), px(.borderLeftWidth)],
                                           padding: [px(.paddingTop), px(.paddingRight), px(.paddingBottom), px(.paddingLeft)],
                                           margin: [px(.marginTop), px(.marginRight), px(.marginBottom), px(.marginLeft)],
                                           radii: Array(repeating: CGSize(width: min(r, first.width / 2), height: min(r, first.height / 2)), count: 4))
            if let (path, evenOdd) = NNClipShape.path(text, geometry) {
                let l = CAShapeLayer()
                var t = CGAffineTransform(translationX: first.minX, y: first.minY)
                l.path = path.copy(using: &t)
                l.fillRule = evenOdd ? .evenOdd : .nonZero
                l.frame = bounds
                clip = l
            }
        }
        guard NNBackgroundImages.paints(s, .mask) else { return clip }
        let holder = CALayer()
        holder.frame = bounds
        let images = CALayer()
        images.frame = box
        NNBackgroundImages.layout(images, s, size: box.size, matrix: .identity, view: view, props: .mask)
        holder.addSublayer(images)
        holder.mask = clip
        return holder
    }

    override func display() {
        guard let view, let text = view.text, bounds.width > 0, bounds.height > 0 else { contents = nil; return }
        let scale = contentsScale, content = view.contentRect, origin = frame.origin
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        if !text.usesWideColor { format.preferredRange = .standard }
        let picture = UIGraphicsImageRenderer(size: bounds.size, format: format).image { ctx in
            ctx.cgContext.translateBy(x: -origin.x, y: -origin.y)
            text.draw(in: content, effect: index)
        }
        guard var image = picture.cgImage else { contents = nil; return }
        let s = text.effects[index].style
        for f in s[.filter].list ?? [] {
            guard let p = f.list else { continue }
            switch p.first?.keyword {
            case "blur": image = Self.blur(image, sigma: CGFloat(p.dropFirst().first?.number ?? 0) * scale) ?? image
            case "drop-shadow" where p.count == 5:
                let color = p[4].color.map(s.colorMatrix.apply)?.uiColor ?? .black
                image = Self.dropShadow(image, dx: CGFloat(p[1].number ?? 0) * scale, dy: CGFloat(p[2].number ?? 0) * scale,
                                        sigma: CGFloat(p[3].number ?? 0) / 2 * scale, color: color) ?? image
            case "url": image = svgFilter(image, s, text: text, scale: scale) ?? image
            default: break
            }
        }
        contents = image
    }

    /// A Gaussian blur of standard deviation `sigma` (device px), transparent outside the picture.
    private static func blur(_ image: CGImage, sigma: CGFloat) -> CGImage? {
        guard sigma > 0 else { return image }
        let input = CIImage(cgImage: image)
        return context.createCGImage(input.applyingGaussianBlur(sigma: Double(sigma)).cropped(to: input.extent), from: input.extent)
    }

    /// drop-shadow(): the picture's alpha in `color`, blurred and offset (device px, y down), under the picture.
    private static func dropShadow(_ image: CGImage, dx: CGFloat, dy: CGFloat, sigma: CGFloat, color: UIColor) -> CGImage? {
        let input = CIImage(cgImage: image)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        // the colour where the picture is, as opaque as it is (source-in), then blurred and moved (Core Image's y is up)
        let tint = CIImage(color: CIColor(red: r, green: g, blue: b, alpha: a)).cropped(to: input.extent)
            .applyingFilter("CISourceInCompositing", parameters: [kCIInputBackgroundImageKey: input])
        let shadow = (sigma > 0 ? tint.applyingGaussianBlur(sigma: Double(sigma)) : tint).transformed(by: CGAffineTransform(translationX: dx, y: -dy))
        return context.createCGImage(input.composited(over: shadow).cropped(to: input.extent), from: input.extent)
    }

    /// `filter: url(#f)`: the SVG filter of the document run on the picture (NNBoxView.renderSVGFilter's graph, the
    /// reference box as the filtered element's bounding box), on main (an inline box's picture is small).
    private func svgFilter(_ image: CGImage, _ s: NNComputedStyle, text: NNTextLayout, scale: CGFloat) -> CGImage? {
        guard let document = text.document, let key = NNSVGReferenceKey.of(s, lookup: { document.svgElement(id: $0) }), key.filters else { return nil }
        let refs = NNSVGReferences(key: key, document: document)
        guard let n = refs.node(s, size: box.size), !n.filters.isEmpty else { return nil }
        n.clips = []; n.mask = nil
        // the picture in the filter's user space (the reference box's corner at the origin)
        let grid = CGRect(x: -box.minX, y: -box.minY, width: bounds.width, height: bounds.height)
        n.picture = (image, grid)
        let wrap = NNSVGNode()
        wrap.transform = CGAffineTransform(translationX: box.minX, y: box.minY)
        wrap.children = [n]
        return NNSVGRenderer().image(NNSVGDrawing(root: wrap, viewBox: nil, preserveAspectRatio: nil), size: bounds.size, scale: scale)
    }
}

// `mask-mode: luminance` and `mask-composite` (CSS Masking 1 §6.2, §6.7) on iOS: a mask's layers are laid out as
// usual (NNBackgroundImages, into a holder layer off the tree), then drawn one by one into a bitmap: a luminance layer's
// alpha becomes its luminance (premultiplied, so luminance × alpha), and each layer is composited with the layers below
// it (add: source-over, subtract: source-out, intersect: source-in, exclude: xor). The bitmap is the box's mask. Only
// for masks that use either (an alpha mask composited with `add` stays layers: NNBoxView.layoutMasks). The Kotlin twin
// composites the same way in render/NNBoxView.kt (ImageLayers.drawMask).

import UIKit

enum NNMaskComposite {
    /// Whether the mask needs the bitmap: a luminance layer or a composite other than `add`.
    static func needed(_ s: NNComputedStyle) -> Bool {
        (s[.maskMode].list ?? []).contains { $0.keyword == "luminance" } || (s[.maskComposite].list ?? []).contains { $0.keyword != "add" }
    }

    /// The mask's layers (`holder`'s sublayers, bottom first, each an NNBackgroundClipLayer with its CSS index) as one
    /// picture of `size` points at `scale`, or at a lower scale for a box above 4096 × 4096 device px (the picture is
    /// stretched over the box: a coarser mask, not none).
    static func image(_ holder: CALayer, _ s: NNComputedStyle, size: CGSize, scale: CGFloat) -> CGImage? {
        let area = Double(size.width * scale) * Double(size.height * scale), limit = 4096.0 * 4096.0
        let scale = area > limit ? scale * CGFloat((limit / area).squareRoot()) : scale
        let w = Int((size.width * scale).rounded(.up)), h = Int((size.height * scale).rounded(.up))
        guard w > 0, h > 0 else { return nil }
        let modes = s[.maskMode].list ?? [], composites = s[.maskComposite].list ?? []
        func item(_ l: [NNStyleValue], _ i: Int) -> String? { l.isEmpty ? nil : l[i % l.count].keyword }
        guard let out = context(w, h) else { return nil }
        for (k, layer) in (holder.sublayers ?? []).enumerated() {
            guard let clip = layer as? NNBackgroundClipLayer, let one = context(w, h) else { continue }
            one.scaleBy(x: scale, y: -scale) // UIKit's y down in a CG bitmap (y up)
            one.translateBy(x: clip.frame.minX, y: clip.frame.minY - size.height)
            clip.paint(into: one) // gradients drawn by Core Graphics (NNGradient.draw: render(in:) shifts their colours)
            if item(modes, clip.index) == "luminance", let data = one.data {
                let p = data.bindMemory(to: UInt8.self, capacity: w * h * 4)
                for i in stride(from: 0, to: w * h * 4, by: 4) { // premultiplied: the luminance is the alpha's share already
                    let l = UInt8(min(255, (0.2125 * Double(p[i]) + 0.7154 * Double(p[i + 1]) + 0.0721 * Double(p[i + 2])).rounded()))
                    p[i] = l; p[i + 1] = l; p[i + 2] = l; p[i + 3] = l
                }
            }
            guard let picture = one.makeImage() else { continue }
            let mode: CGBlendMode
            switch k == 0 ? "add" : item(composites, clip.index) {
            case "subtract": mode = .sourceOut
            case "intersect": mode = .sourceIn
            case "exclude": mode = .xor
            default: mode = .normal
            }
            out.setBlendMode(mode)
            out.draw(picture, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        return out.makeImage()
    }

    private static func context(_ w: Int, _ h: Int) -> CGContext? {
        CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    }
}

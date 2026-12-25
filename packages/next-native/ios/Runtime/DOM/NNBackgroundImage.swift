// `url()` layers of `background-image` (CSS Backgrounds 3 §3.1): a bundled file, the server's (http) or a `data:` URI
// (@tailwindcss/forms' select chevron, inline icons), read off the main thread once per source and shared by every box
// that shows it, like <img>'s pictures (NNImageView). A raster decodes at its natural size (at most 2048 px on the
// longer side: backgrounds are sprites, patterns and chevrons; a larger photo is scaled down to that), an SVG is drawn
// by the SVG engine of inline svgs and <img> (DOM/NNSVG: parsed off the main thread, styled and rasterized at the
// tile's size on it). The natural size in CSS px is the raster's pixel size (one image pixel per CSS px, as Chrome shows
// an image without a resolution) or the SVG's width/height; an SVG has what its root gives of a width, a height and a
// ratio (NNNaturalSize; CSS Images 3's default sizing algorithm fills in the rest), one with neither has no natural size (the
// positioning area, like a gradient).

import UIKit

/// A picture's natural dimensions (CSS Images 3 §4.1): any of a width, a height and a ratio (width : height, one side
/// may be 0: a degenerate ratio, which draws nothing). A raster has all three, an SVG what its root gives (SVG 2 §8.2),
/// a gradient none.
struct NNNaturalSize: Equatable {
    var width: CGFloat?, height: CGFloat?
    var ratio: CGSize?

    init(width: CGFloat? = nil, height: CGFloat? = nil, ratio: CGSize? = nil) {
        self.width = width; self.height = height; self.ratio = ratio
    }

    init(_ size: CGSize) { self.init(width: size.width, height: size.height, ratio: size) }

    /// Both dimensions.
    var size: CGSize? { width.flatMap { w in height.map { CGSize(width: w, height: $0) } } }

    /// The largest (`cover`: smallest) size of the ratio that fits in (covers) `area`; the area without a ratio
    /// (Backgrounds 3 §3.9).
    func fitted(_ area: CGSize, cover: Bool = false) -> CGSize {
        guard let r = ratio, r.width > 0 || r.height > 0 else { return area }
        let wider = r.width * area.height > r.height * area.width
        return wider != cover ? CGSize(width: area.width, height: r.width > 0 ? area.width * r.height / r.width : 0)
            : CGSize(width: r.height > 0 ? area.height * r.width / r.height : 0, height: area.height)
    }

    /// The default sizing algorithm (CSS Images 3 §5.3.1): a specified width and/or height (nil: auto) against the
    /// default object size `area`. A missing side comes from the ratio, else the natural one, else the area's; with
    /// neither specified, the natural size (a missing side from the ratio, else the area's), else the ratio contained
    /// in the area, else the area.
    func concrete(width w: CGFloat? = nil, height h: CGFloat? = nil, area: CGSize) -> CGSize {
        let r = ratio.flatMap { $0.width > 0 || $0.height > 0 ? $0 : nil }
        func heightFor(_ w: CGFloat) -> CGFloat? { r.map { $0.width > 0 ? w * $0.height / $0.width : 0 } }
        func widthFor(_ h: CGFloat) -> CGFloat? { r.map { $0.height > 0 ? h * $0.width / $0.height : 0 } }
        switch (w, h) {
        case let (w?, h?): return CGSize(width: w, height: h)
        case let (w?, nil): return CGSize(width: w, height: heightFor(w) ?? height ?? area.height)
        case let (nil, h?): return CGSize(width: widthFor(h) ?? width ?? area.width, height: h)
        default:
            if let nw = width, let nh = height { return CGSize(width: nw, height: nh) }
            if let nw = width { return CGSize(width: nw, height: heightFor(nw) ?? area.height) }
            if let nh = height { return CGSize(width: widthFor(nh) ?? area.width, height: nh) }
            return fitted(area)
        }
    }
}

final class NNBackgroundImage {
    let natural: NNNaturalSize
    private let raster: CGImage?
    private let svg: NNSVGFile?
    /// An SVG file's elements (references to them from other documents: NNInlineSVGView.builder).
    var file: NNSVGFile? { svg }
    /// A raster's picture (feImage of a URL: NNInlineSVGView.builder).
    var image: CGImage? { raster }
    /// The SVG rasterized at the last tile size it was asked for (pixels).
    private var drawn: (size: CGSize, image: CGImage)?

    private init(natural: NNNaturalSize, raster: CGImage?, svg: NNSVGFile?) {
        self.natural = natural
        self.raster = raster
        self.svg = svg
    }

    /// An SVG <mask>'s coverage drawn over a box of `size` (a mask layer's `url(#m)`): that size is its natural one.
    convenience init(coverage: CGImage, size: CGSize) {
        self.init(natural: NNNaturalSize(width: size.width, height: size.height), raster: coverage, svg: nil)
    }

    /// The picture for a tile of `size` points at `scale` (main thread). An SVG tile over 4,096 px on a side is drawn at
    /// a lower scale (the layer stretches it to the tile: `contentsGravity` resize) rather than not at all.
    func image(for size: CGSize, scale display: CGFloat) -> CGImage? {
        if let raster { return raster }
        guard let svg, size.width > 0, size.height > 0 else { return nil }
        let scale = min(display, 4095 / size.width, 4095 / size.height)
        let pixels = CGSize(width: (size.width * scale).rounded(.up), height: (size.height * scale).rounded(.up))
        if let drawn, drawn.size == pixels { return drawn.image }
        let builder = NNSVGBuilder(root: svg.root, fonts: svg.fonts(nil), style: { svg.style($0) }, restyle: { e, parent, _ in svg.restyle(e, parent: parent) })
        guard let image = NNSVGRenderer(colors: .identity).image(builder.build(size: size, image: true), size: size, scale: scale, image: true) else { return nil }
        drawn = (pixels, image)
        return image
    }

    // MARK: - Store

    private static var loaded: [String: NNBackgroundImage] = [:]
    /// Sources being read, with the callbacks waiting for them; sources that failed (not retried in this process).
    private static var waiting: [String: [() -> Void]] = [:]
    private static var failed: Set<String> = []
    /// Bytes of decoded rasters kept (beyond that the oldest are let go; a box showing one keeps it in its layer).
    private static var bytes = 0
    private static var order: [String] = []
    private static let limit = 32 << 20

    /// The image of `source` if it was read (main thread).
    static func cached(_ source: String) -> NNBackgroundImage? { loaded[source] }

    /// Reads `source` (a resolved URL string or a `data:` URI) off the main thread unless it is read or being read;
    /// `then` runs on the main thread once it is there.
    static func load(_ source: String, then: @escaping () -> Void) {
        if loaded[source] != nil { then(); return }
        if failed.contains(source) { return }
        if waiting[source] != nil { waiting[source]!.append(then); return }
        waiting[source] = [then]
        DispatchQueue.global(qos: .userInitiated).async {
            let finish = { (data: Data?, svgType: Bool) in
                let svg = svgType || isSVG(source)
                // an SVG's elements are read here, their styles computed on main (NNSVGFile), as <img> does
                let image = svg ? nil : data.flatMap(decode)
                // not a picture: an XML document of another root (`<use href="x.xml#id">`'s resource)
                let root = svg ? data.flatMap { String(data: $0, encoding: .utf8) }.flatMap { NNSVGXML.parse($0) }
                    : image == nil ? data.flatMap { String(data: $0, encoding: .utf8) }.flatMap { NNSVGXML.parse($0, anyRoot: true) } : nil
                DispatchQueue.main.async {
                    let callbacks = waiting.removeValue(forKey: source) ?? []
                    let loaded = image ?? root.map { r in
                        let file = NNSVGFile(root: r, table: nil, env: NNStyleEnv(dark: false, width: 0, height: 0), target: NNSVG.urlFragment(source))
                        return NNBackgroundImage(natural: NNSVG.natural(r), raster: nil, svg: file)
                    }
                    guard let loaded else { failed.insert(source); return }
                    remember(source, loaded)
                    callbacks.forEach { $0() }
                }
            }
            if source.hasPrefix("data:") { finish(dataURI(source), source.hasPrefix("data:image/svg")); return }
            guard let url = URL(string: source) else { finish(nil, false); return }
            if url.isFileURL { finish(NNWebFetch.allowedAssetFile(url) ? (try? Data(contentsOf: url)) : nil, false); return }
            URLSession.shared.dataTask(with: NNImageView.request(url)) { data, _, _ in finish(data, false) }.resume()
        }
    }

    private static func remember(_ source: String, _ image: NNBackgroundImage) {
        loaded[source] = image
        order.append(source)
        bytes += image.raster.map { $0.bytesPerRow * $0.height } ?? 0
        while bytes > limit, order.count > 1 {
            let old = order.removeFirst()
            if let gone = loaded.removeValue(forKey: old) { bytes -= gone.raster.map { $0.bytesPerRow * $0.height } ?? 0 }
        }
    }

    private static func isSVG(_ source: String) -> Bool {
        source.prefix { $0 != "#" }.split(separator: "?").first.map { $0.lowercased().hasSuffix(".svg") } ?? false
    }

    private static func decode(_ data: Data) -> NNBackgroundImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? CGFloat, let h = props[kCGImagePropertyPixelHeight] as? CGFloat, w > 0, h > 0 else { return nil }
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: min(max(w, h), 2048)]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return NNBackgroundImage(natural: NNNaturalSize(CGSize(width: w, height: h)), raster: NNImageView.bitmap(image, from: source), svg: nil)
    }

    /// The bytes of a `data:[<type>][;base64],<data>` URI (percent-decoded, then base64-decoded for `;base64`).
    static func dataURI(_ s: String) -> Data? {
        guard let comma = s.firstIndex(of: ",") else { return nil }
        let head = s[s.index(s.startIndex, offsetBy: 5)..<comma], body = percentDecoded(s[s.index(after: comma)...])
        if head.hasSuffix(";base64") { return Data(base64Encoded: String(decoding: body, as: UTF8.self), options: .ignoreUnknownCharacters) }
        return body
    }

    /// WHATWG URL's percent-decode: `%` and two hex digits is a byte, any other `%` stays (a browser draws
    /// `data:image/svg+xml,…width='100%'…`; removingPercentEncoding gave up on the whole string and the picture was lost).
    static func percentDecoded(_ s: Substring) -> Data {
        let b = Array(s.utf8); var out = [UInt8](); out.reserveCapacity(b.count); var i = 0
        func hex(_ c: UInt8) -> UInt8? {
            switch c { case 48...57: return c - 48; case 65...70: return c - 55; case 97...102: return c - 87; default: return nil }
        }
        while i < b.count {
            if b[i] == 37, i + 2 < b.count, let h = hex(b[i + 1]), let l = hex(b[i + 2]) { out.append(h << 4 | l); i += 3 } else { out.append(b[i]); i += 1 }
        }
        return Data(out)
    }
}

/// The canvas's background images (CSS Backgrounds 3 §2.11.2, NNDocument.updateCanvas): behind every box of the document,
/// covering it, its layers positioned against the root box. Its color is the screen's (NNDocument.canvasColor).
final class NNCanvasView: UIView {
    static let backgroundProps: [NNProp] = [.backgroundImage, .backgroundSize, .backgroundPosition, .backgroundRepeat, .backgroundOrigin,
                                            .backgroundClip, .backgroundBlendMode, .backgroundAttachment]
    /// The document whose viewport a `background-attachment: fixed` layer stays still in (NNDocument.updateFixedBackgrounds).
    weak var document: NNDocument?
    private let container = CALayer()
    private var style: NNComputedStyle?
    private var root: CGRect = .zero
    private var sources: [Int: String] = [:]

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        layer.zPosition = -1e5 // below the boxes the stacking order moves to the document's level too
        layer.addSublayer(container)
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    /// Where the root box (the layers' coordinates) starts in the viewport: a fixed layer's tiles, laid in the viewport's
    /// coordinates, are moved back by it (NNBackgroundClipLayer.shift).
    func fixedOffset(_ d: NNDocument) -> CGPoint {
        let p = convert(root.origin, to: d.view)
        return CGPoint(x: p.x - d.visibleRect.minX, y: p.y - d.visibleRect.minY)
    }

    /// The page scrolled: the fixed layers follow the viewport (NNDocument.updateFixedBackgrounds).
    func shiftFixed(_ d: NNDocument) {
        let clips = (container.sublayers ?? []).compactMap { $0 as? NNBackgroundClipLayer }.filter { $0.laid?.fixed == true }
        guard !clips.isEmpty else { return }
        let offset = fixedOffset(d)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for c in clips { c.shift(offset) }
        CATransaction.commit()
    }

    private var clip: (CGPath, Bool)?

    /// `color` and `clip` (the root's clip shape, in its box): the canvas under a root clip-path (NNDocument.updateCanvas).
    func configure(style: NNComputedStyle, root: CGRect, sources: [Int: String], color: CGColor? = nil, clip: (CGPath, Bool)? = nil) {
        self.style = style; self.root = root; self.sources = sources; self.clip = clip
        layer.backgroundColor = color
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let s = style else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        container.frame = root
        NNBackgroundImages.layout(container, s, size: root.size, matrix: s.colorMatrix, sources: sources, view: self,
                                  canvas: CGRect(x: -root.minX, y: -root.minY, width: bounds.width, height: bounds.height))
        if let (path, evenOdd) = clip {
            let mask = layer.mask as? CAShapeLayer ?? CAShapeLayer()
            var at = CGAffineTransform(translationX: root.minX, y: root.minY)
            mask.frame = bounds
            mask.path = path.copy(using: &at)
            mask.fillRule = evenOdd ? .evenOdd : .nonZero
            layer.mask = mask
        } else {
            layer.mask = nil
        }
    }
}

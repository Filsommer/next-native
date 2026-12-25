// `<img>` (and next/image): SVG files are parsed into elements and drawn by the SVG engine of inline svgs (DOM/NNSVG:
// the file's own `<style>`, gradients, clip paths, text…; bundled files are read synchronously), at the box's size and
// the screen's scale, filter color functions recoloring them; raster images decode off the main thread and never delay
// the first frame (color filters run on the pixels, also off-main). Like CSS replaced content, the picture is clipped to the box's rounded
// corners; the box itself keeps its shadow.
//
// Rasters decode at the size the box shows them (ImageIO thumbnail of the box's pixels, as next/image serves the web a
// srcset size), not at their own: at 3x a 600×600 JPEG in a 96 pt box costs 0.33 MB instead of 1.44 MB.
// The natural size comes from the `width` and `height` attributes when both are given (next/image's), else from the
// file's header, before any decoding; a box that grows decodes again.
//
// Decoded rasters stay in a memory cache by URL (as browsers keep decoded images), so a view made for a picture already
// shown shows it in its first frame instead of an empty box while the file is read and decoded again: server rows
// rebuilt after a Server Action refresh, a React row that replaced another with the same image, a recycled list row.
//
// A picture decodes only once its box is near the screen: within one screen of the visible area in any direction, as
// lazy stacks (SwiftUI, UICollectionView) and browsers decode what scrolling is about to show. The rest of a carousel
// or a long page waits, and decodes when a layout or a scroll brings it near; it costs nothing until then (at the Shop's
// Home: 7 of the 12 Featured cards, ~0.9 MB each). Its header is read at once when the layout needs its natural size.
// A box CSS sizes (`size-24`) reads and decodes its file in one background step once laid out near the screen, so the
// picture reaches the main thread once, in the first turn after the commit that laid it out.

import ImageIO
import UIKit
import UniformTypeIdentifiers

final class NNImageView: NNBoxView {
    private let imageView = UIImageView()
    private var svg: NNSVGFile?
    /// The SVG drawn for this size and color matrix.
    private var svgDrawn: (size: CGSize, scale: CGFloat, matrix: NNColorMatrix)?
    /// A plain SVG file (a path-only logo: next.svg) as shape layers, as an inline svg's (NNInlineSVGView.layers): no
    /// bitmap, as before the engine (a bitmap per logo cost the demo's Home +0.5 MiB at launch).
    private var svgShapes: [CAShapeLayer] = []
    /// The document's styles, environment and fonts, for SVG files (set by NNDocument).
    var svgContext: (() -> (NNStyleTable, NNStyleEnv, NNFonts)?)?
    private var raster: UIImage?
    /// The encoded raster, kept to decode again when the box grows; and the pixel size of the last decode.
    private var encoded: CGImageSource?
    private var decodedPixels: CGFloat = 0
    /// A picture shown from the memory cache reads its file only when its box needs a larger decode.
    private var reading = false
    private var source: URL?
    private var matrix = NNColorMatrix.identity
    /// Intrinsic size once known (SVG width/height or viewBox, raster pixel size / scale).
    private(set) var naturalSize: CGSize?
    /// The HTML `width` and `height` attributes when both are given (next/image always sets them). They are `width` /
    /// `height` hints below every author rule (NNDocument's presentation decls) and `aspect-ratio: auto w / h` (HTML
    /// §15.4.3): until the file's own size is known (and when it fails), the natural size layout uses is theirs.
    private(set) var attributeSize: CGSize?
    /// The density of the srcset candidate shown (HTML §4.8.4.3.1): a raster's natural size is its pixels / it.
    private var density: CGFloat = 1
    /// The natural size layout uses (CSS 2.1 §10.3.2, HTML §15.4.3): the file's (a raster's pixels / its candidate's
    /// density), else the attributes'. An axis the hints and author CSS leave `auto` takes it or its ratio
    /// (`height: auto` the file's ratio at the width; `width: auto; height: auto` the file's size: Chrome 157). A
    /// `<video>`'s: its video's once known, else the attributes', the poster's, 300 × 150; an `<audio>`'s: Chrome's bar,
    /// 300 × 54 (DOM/NNMedia). Android: NNDocument.layoutNatural.
    var layoutSize: CGSize? {
        guard let media else {
            guard let n = naturalSize else { return attributeSize }
            return rasterNatural && density != 1 ? CGSize(width: n.width / density, height: n.height / density) : n
        }
        guard media.isVideo else { return CGSize(width: 300, height: 54) }
        return media.videoSize ?? attributeSize ?? naturalSize ?? CGSize(width: 300, height: 150)
    }
    /// A raster's own size is known (not an SVG's: its ratio may be the 300 × 150 stand-in).
    private var rasterNatural = false
    /// The `<video>`/`<audio>` this box shows (DOM/NNMedia): its frames above the poster, its controls above them.
    weak var media: NNMedia?
    private var mediaHolder: UIView?
    /// The video's frames show: the poster is hidden.
    var posterHidden = false { didSet { imageView.isHidden = posterHidden } }
    /// An SVG file's natural dimensions when it lacks some of a width, a height and a ratio (no attributes): layout
    /// sizes it by CSS Images 3's default sizing (NNBox.measureContent), not by `naturalSize`'s 300 × 150 stand-ins.
    /// (`<audio>`'s 300 × 54 and a `<video>`'s 300 × 150 before its metadata, attributes or poster have no ratio: a
    /// `width` alone leaves the height 150, as Chrome's)
    var partialNatural: NNNaturalSize? {
        guard let media else { return svgPartial }
        if !media.isVideo { return NNNaturalSize(width: 300, height: 54) }
        return media.videoSize == nil && attributeSize == nil && naturalSize == nil ? NNNaturalSize(width: 300, height: 150) : nil
    }
    private var svgPartial: NNNaturalSize?
    /// The file's size arrived, and layout uses it (no attributes); or, under `aspect-ratio: auto <ratio>` (`autoRatio`),
    /// its natural ratio became known (`hasNaturalRatio`), also when layout used the attributes' size before.
    var onNaturalSize: (() -> Void)?
    /// The element is styled `aspect-ratio: auto <ratio>` (NNElement.autoRatio, DOM/NNAutoRatio).
    var autoRatio = false
    /// Its natural ratio is known: a file's (an SVG file's with one), a video's frames' or poster's; not the attributes'
    /// (a hint: `aspect-ratio: auto w / h`) nor a stand-in 300 × 150. `aspect-ratio: auto <ratio>` gives way to it.
    var hasNaturalRatio: Bool {
        if let media { return media.isVideo && (media.videoSize != nil || naturalSize != nil) }
        return naturalSize != nil && (svg == nil || svgPartial.map { $0.ratio != nil } ?? true)
    }
    /// The file failed to load (no response, data that is no picture): its source (NNDocument.imageFallback).
    var onBroken: ((URL) -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        imageView.clipsToBounds = true
        addSubview(imageView)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// `attributes`: the `width` and `height` attributes (`attributeSize`); `density`: the srcset candidate's. Returns
    /// whether the size layout uses (`layoutSize`) changed: the box must be measured again. The file is read as before (its header at once unless CSS
    /// sizes the box in px; reading it only near the screen raised the Shop's launch peak footprint by 14.6 MiB:
    ///).
    /// `contentHeight`: layout takes the box's height from its content though CSS gives one (a percentage flex basis in
    /// a column of auto height, NNYoga.apply): the file's header is read at once, its ratio sizes the box (a `flex-1
    /// w-[80px] h-[100px]` picture of a 40 × 30 file is 80 × 60 in Chrome 157; it stayed 80 × 0, flex-grown-input-height-fix).
    func configure(source url: URL?, style s: NNComputedStyle, attributes: CGSize? = nil, density: Double = 1, contentHeight: Bool = false) -> Bool {
        fit = s[.objectFit].keyword
        position = Self.position(s[.objectPosition])
        imageView.contentMode = Self.contentMode(fit)
        let filter: CALayerContentsFilter = s.pixelated ? .nearest : .linear // image-rendering (NNComputedStyle.pixelated)
        if imageView.layer.magnificationFilter != filter { imageView.layer.magnificationFilter = filter; imageView.layer.minificationFilter = filter }
        decodesWhole = s.pixelated
        if placed { setNeedsLayout() }
        // the size layout used before: a new source already in the memory cache, new attributes or a new density change it
        let before = layoutSize
        attributeSize = attributes
        self.density = density > 0 ? CGFloat(density) : 1
        if url != source {
            source = url
            load(url, box: contentHeight ? nil : Self.definiteSize(s))
        }
        let resized = layoutSize != before
        if s.colorMatrix != matrix {
            matrix = s.colorMatrix
            recolor()
            if let raster { show(raster) }
        }
        return resized
    }

    /// `box`: the box's size when CSS gives it (a raster then reads and decodes for it in one step, once laid out near
    /// the screen: `decodeForBounds`).
    private func load(_ url: URL?, box: CGSize?) {
        svg = nil; raster = nil; imageView.image = nil
        encoded = nil; decodedPixels = 0; reading = false
        svgDrawn = nil
        svgShapes.forEach { $0.removeFromSuperlayer() }; svgShapes = []
        Self.waiting.remove(self)
        guard let url else { return }
        if let cached = Self.cache.object(forKey: url as NSURL) {
            setNaturalSize(cached.naturalSize)
            decodedPixels = cached.pixels
            raster = cached.image
            show(cached.image)
            return
        }
        let isSVG = url.pathExtension.lowercased() == "svg" || url.absoluteString.hasPrefix("data:image/svg") // a data: URI too
        if url.isFileURL, isSVG {
            if NNWebFetch.allowedAssetFile(url), let text = try? String(contentsOf: url, encoding: .utf8), let parsed = NNSVGXML.parse(text) { setSVG(parsed) } else { onBroken?(url) }
            return
        }
        if isSVG || box == nil { return read(url, isSVG: isSVG) } // a vector, or a picture whose size layout takes from it
        wait() // checked when this flush ends (its layout placed the box) and when the view is laid out
        setNeedsLayout()
    }

    /// Reads (or downloads) the file off the main thread: an SVG is parsed and shown; a raster's header gives its natural
    /// size, then it decodes for `box` in the same step when given (one trip to the main thread instead of two, each
    /// waiting for it to be free), else once the view is laid out near the screen.
    private func read(_ url: URL, isSVG: Bool, box: CGSize? = nil) {
        reading = true
        let scale = displayScale, whole = decodesWhole
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let broken = { DispatchQueue.main.async { if let self, self.source == url { self.reading = false; self.onBroken?(url) } } }
            let finish = { (data: Data?) in
                guard let data else { return broken() }
                if isSVG {
                    let parsed = String(data: data, encoding: .utf8).flatMap(NNSVGXML.parse) // elements off-main, styles on main
                    DispatchQueue.main.async { if self?.source == url { if let parsed { self?.setSVG(parsed) } else { self?.onBroken?(url) } } }
                } else if let encoded = CGImageSourceCreateWithData(data as CFData, nil), let size = Self.pixelSize(encoded) {
                    let pixels = box.map { Self.pixels(for: $0, natural: size, scale: scale, whole: whole) } ?? 0
                    let image = pixels > 0 ? Self.decode(encoded, pixels: pixels) : nil
                    DispatchQueue.main.async {
                        if let image { Self.remember(url, naturalSize: size, image: image, pixels: pixels) }
                        guard let self, self.source == url else { return }
                        self.reading = false
                        self.encoded = encoded
                        self.setNaturalSize(size)
                        if let image, pixels > self.decodedPixels {
                            self.decodedPixels = pixels
                            self.raster = image
                            self.show(image)
                        }
                        self.decodeForBounds() // the laid-out box may show it larger
                    }
                } else { broken() } // an error page, data that is no picture
            }
            Self.data(url, finish)
        }
    }

    /// A file's bytes (call off main): bundled, or from the server through the HTTP cache, as a browser's <img> (the
    /// server's Cache-Control decides: Next's public/ files are `max-age=0` with an ETag, a 304 instead of the bytes).
    /// (Also BarcodeDetector's: JS/Web/iOS/NNBarcodeDetector.)
    static func data(_ url: URL, _ done: @escaping (Data?) -> Void) {
        if url.isFileURL { return done(NNWebFetch.allowedAssetFile(url) ? (try? Data(contentsOf: url)) : nil) }
        if url.scheme == "blob" { return done(NNBlobURLs.file(url.absoluteString).flatMap { try? Data(contentsOf: $0) }) } // URL.createObjectURL
        if url.scheme == "data" { return done(NNBackgroundImage.dataURI(url.absoluteString)) } // percent-decoded once
        URLSession.shared.dataTask(with: request(url)) { data, _, _ in done(data) }.resume()
    }

    /// A picture's request (<img>, CSS backgrounds), as Mobile Safari's: the app's user agent and an `Accept` naming WebP /
    /// AVIF / JPEG XL / HEIC (ImageIO decodes them all from iOS 17; Safari's `video/*` left out), so an image CDN or Next's
    /// optimizer (`images.formats`) answers them, not the original; no idle timeout, as Chrome.
    nonisolated static func request(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url, timeoutInterval: NNWebFetch.noIdleTimeout)
        request.setValue(NNWebPlatformIOS.userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("image/webp,image/avif,image/jxl,image/heic,image/heic-sequence,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5", forHTTPHeaderField: "Accept")
        NNDeployments.decorate(&request) // SPEC §15: x-nn-runtime and the pin, for the app's server
        return request
    }

    /// The natural size of the picture at `url` (window.Image, NNWebPlatformIOS.imageSize): the memory cache's, else
    /// from the file as `read` takes it (a raster's header, an SVG's size); nil when it is no picture. `done` on main.
    static func naturalSize(of url: URL, _ done: @escaping (CGSize?) -> Void) {
        if let cached = cache.object(forKey: url as NSURL) { return done(cached.naturalSize) }
        let isSVG = url.pathExtension.lowercased() == "svg" || url.absoluteString.hasPrefix("data:image/svg")
        DispatchQueue.global(qos: .userInitiated).async {
            // a bundled raster: its header only (an island <img>'s request, DOM/NNImageEvents; the view reads it again)
            if url.isFileURL, !isSVG {
                let size = NNWebFetch.allowedAssetFile(url) ? CGImageSourceCreateWithURL(url as CFURL, nil).flatMap(pixelSize) : nil
                return DispatchQueue.main.async { done(size) }
            }
            data(url) { data in
                let svg = isSVG ? data.flatMap { String(data: $0, encoding: .utf8) }.flatMap(NNSVGXML.parse) : nil
                let size = isSVG ? nil : data.flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }.flatMap(pixelSize)
                DispatchQueue.main.async { done(svg.map { NNSVG.intrinsicSize($0, available: .infinity) } ?? size) }
            }
        }
    }

    private func setSVG(_ parsed: NNElement?) {
        guard let parsed else { return }
        let context = svgContext?()
        svg = NNSVGFile(root: parsed, table: context?.0, env: context?.1 ?? NNStyleEnv(dark: false, width: 0, height: 0),
                        target: source.flatMap { NNSVG.urlFragment($0.absoluteString) })
        svgDrawn = nil
        let natural = NNSVG.natural(parsed)
        svgPartial = natural.size != nil && natural.ratio != nil ? nil : natural
        setNaturalSize(NNSVG.intrinsicSize(parsed, available: .infinity), raster: false)
        setNeedsLayout()
    }

    /// Decodes the raster for the box's current size, off-main, unless a decode already covers it, once the box is near
    /// the screen (until then it waits). The longer side in pixels is what `object-fit: cover` needs (the larger of the
    /// two axis scales), at most the image's own. A file not read yet (a box CSS sizes, or shown from the cache smaller
    /// than the box needs) is read and decoded in one step.
    private func decodeForBounds() {
        guard let source, svg == nil, !reading, bounds.width > 0, bounds.height > 0 else { return }
        let pixels = naturalSize.map { Self.pixels(for: bounds.size, natural: $0, scale: displayScale, whole: decodesWhole) } ?? .infinity
        guard pixels > decodedPixels else { return }
        guard isNearScreen else { return wait() }
        Self.waiting.remove(self)
        guard let encoded, let natural = naturalSize else { return read(source, isSVG: false, box: bounds.size) }
        decodedPixels = pixels
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let image = Self.decode(encoded, pixels: pixels) else { return }
            DispatchQueue.main.async {
                Self.remember(source, naturalSize: natural, image: image, pixels: pixels)
                guard let self, self.source == source, self.decodedPixels == pixels else { return }
                self.raster = image
                self.show(image)
            }
        }
    }

    /// `image-rendering: pixelated` / `crisp-edges`: the raster is decoded whole and the layer's nearest filter scales
    /// it, as Chrome samples the picture itself (a decode at the box's size smooths it first: 1 px stripes shown 4:1
    /// came out their mix). Android: NNImageView's `nearest` decode.
    private var decodesWhole = false

    private var displayScale: CGFloat { traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale) }

    /// The box is within a screen of the visible area in any direction (what a fling reaches in a few frames). In a
    /// document that is its visible rect, nested scroll views' offsets included; elsewhere (a sheet) the window's bounds;
    /// a box under a hidden view (not one hidden under a filter's picture), or in none of them (a parked page), is not near.
    private var isNearScreen: Bool { onScreen(margin: 1) }

    /// Some of the box is within the visible area grown by `margin` screens in each direction (0: on screen; a video's
    /// muted autoplay, NNMedia).
    func onScreen(margin: CGFloat) -> Bool { screensAway(upTo: margin) <= margin }

    /// How far the box is from the visible rect, in screens: 0 on it, n within n screens around it, `upTo + 1` beyond (or
    /// hidden). One walk up the views (videos ask after every layout and scroll: DOM/NNMedia's cap and stills).
    func screensAway(upTo: CGFloat = 2) -> CGFloat {
        var top: UIView = self
        while !(top is NNDocumentView) {
            if top.isHidden, !top.isHiddenByFilter { return upTo + 1 } // under a filter's picture: shown in it
            guard let parent = top.superview else { break }
            top = parent
        }
        let visible: CGRect
        if let documentView = top as? NNDocumentView, let document = documentView.document {
            let viewport = CGRect(x: 0, y: 0, width: document.env.width, height: document.env.height)
            visible = documentView === document.view && !document.visibleRect.isEmpty ? document.visibleRect : viewport
        } else if let window = top as? UIWindow {
            visible = window.bounds
        } else {
            return upTo + 1
        }
        let rect = convert(bounds, to: top)
        var n: CGFloat = 0
        while n <= upTo {
            if rect.intersects(visible.insetBy(dx: -visible.width * n, dy: -visible.height * n)) { return n }
            n += 1
        }
        return upTo + 1
    }

    /// Pictures waiting to come near the screen, checked again after every layout and scroll of a document.
    private static let waiting = NSHashTable<NNImageView>.weakObjects()
    private static let watchesLayout: Void = {
        NotificationCenter.default.addObserver(forName: NNDocument.didLayout, object: nil, queue: nil) { _ in
            MainActor.assumeIsolated {
                guard waiting.count > 0 else { return }
                for view in waiting.allObjects { view.decodeForBounds() }
            }
        }
    }()

    private func wait() {
        _ = Self.watchesLayout
        Self.waiting.add(self)
    }

    /// The box's size when CSS gives both its width and height in px (Tailwind's `size-24`), nil when layout decides
    /// it.
    static func definiteSize(_ s: NNComputedStyle) -> CGSize? {
        guard case .number(let w) = s[.width], case .number(let h) = s[.height], w > 0, h > 0 else { return nil }
        return CGSize(width: w, height: h)
    }

    /// The `width` and `height` attributes in CSS px, both or nil (numbers, or strings as `"200"` / `"200px"`;
    /// Android's NNDocument.number).
    /// ImageIO's decoders (a `<picture>`'s `<source type>`, DOM/NNDocument.imageURL): iOS 27 takes AVIF, WebP, JPEG XL,
    /// HEIC, PNG, JPEG, GIF…; SVG files are the runtime's own (NNSVG).
    private static let decodable = Set((CGImageSourceCopyTypeIdentifiers() as? [String]) ?? [])
    static func decodes(_ mime: String) -> Bool {
        mime == "image/svg+xml" || UTType(mimeType: mime).map { decodable.contains($0.identifier) } == true
    }

    static func attributeSize(_ props: NNObject) -> CGSize? {
        guard let w = attributeLength(props["width"]), let h = attributeLength(props["height"]), w >= 0, h >= 0 else { return nil }
        return CGSize(width: w, height: h)
    }

    /// A `width`/`height` attribute in CSS px (a number, `"200"` or `"200px"`).
    static func attributeLength(_ v: NNValue?) -> CGFloat? {
        switch v {
        case .number(let n)?: return CGFloat(n)
        case .string(let s)?: return Double((s.hasSuffix("px") ? String(s.dropLast(2)) : s).trimmingCharacters(in: .whitespaces)).map { CGFloat($0) }
        default: return nil
        }
    }

    /// Pixels of the longer side a box of `box` points needs: `object-fit: cover`'s larger axis scale (enough for the
    /// other fits too), at most the image's own; `whole`: the image's own (`decodesWhole`).
    private static func pixels(for box: CGSize, natural: CGSize, scale: CGFloat, whole: Bool = false) -> CGFloat {
        guard natural.width > 0, natural.height > 0 else { return 0 }
        if whole { return max(natural.width, natural.height) }
        let fit = max(box.width / natural.width, box.height / natural.height)
        let longest = max(natural.width, natural.height)
        return min(longest, (longest * fit * scale).rounded(.up))
    }

    private static func decode(_ encoded: CGImageSource, pixels: CGFloat) -> UIImage? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true,
                                        kCGImageSourceThumbnailMaxPixelSize: pixels]
        return CGImageSourceCreateThumbnailAtIndex(encoded, 0, options as CFDictionary).map { UIImage(cgImage: bitmap($0, from: encoded)) }
    }

    /// An ImageIO thumbnail is not always pixels yet on iOS, `ShouldCacheImmediately` or not: AVIF, HEIC and JPEG XL
    /// come back undecoded and their first use decodes them, which is Core Animation's commit on the main thread when
    /// the view shows them (30-225 ms per 1,110 px thumbnail on the iOS 26.4 / 27.0 simulators; a 25-45 ms frame per
    /// trip card in JunoNN's lists: image-decode-off-main.md §1). Drawn into a
    /// bitmap here, on the decoding queue, they are pixels. Only the decoders measured to give pixels keep ImageIO's
    /// image (no copy); any other type is drawn, so a lazy decoder ImageIO adds later stays off the main thread too.
    /// Android: ImageDecoder gives pixels (an uploaded hardware Bitmap) on its io thread. Also NNBackgroundImage's.
    static func bitmap(_ image: CGImage, from source: CGImageSource) -> CGImage {
        if let type = CGImageSourceGetType(source) as String?, givesPixels.contains(type) { return image }
        let space = image.colorSpace.flatMap { $0.model == .rgb ? $0 : nil } ?? CGColorSpace(name: CGColorSpace.sRGB)!
        guard let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return image }
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return context.makeImage() ?? image
    }
    /// Thumbnails already decoded (first pixel read 0.0-0.2 ms, iOS 26.4 and 27.0: baseline / progressive / P3 JPEG,
    /// 8 / 16-bit / gray / palette PNG, GIF, lossy / lossless WebP, TIFF, BMP, ICO). Gray PNGs stay gray (no copy).
    private static let givesPixels: Set<String> = ["public.jpeg", "public.png", "com.compuserve.gif", "org.webmproject.webp",
                                                   "public.tiff", "com.microsoft.bmp", "com.microsoft.ico"]

    // MARK: - Memory cache

    private final class Cached {
        let naturalSize: CGSize
        let image: UIImage
        let pixels: CGFloat
        init(naturalSize: CGSize, image: UIImage, pixels: CGFloat) {
            self.naturalSize = naturalSize
            self.image = image
            self.pixels = pixels
        }
    }

    /// The largest decode of each URL, at most 64 MB of decoded pixels: ~190 list thumbnails at 3x, the rows of four or
    /// five searches (16 MB held one search's 50 rows, so going back to an earlier query decoded, and blanked, again).
    /// A picture on screen costs nothing extra (its view holds it), so this bounds what is kept beyond the screen. It
    /// is emptied on a memory warning (as SDWebImage, which expo-image uses with no cost limit by default, does).
    /// The encoded files are not kept: holding their image sources cost ~1 MiB at the Shop's launch.
    private static let cache: NSCache<NSURL, Cached> = {
        let cache = NSCache<NSURL, Cached>()
        cache.totalCostLimit = 64 << 20
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil) { _ in
            cache.removeAllObjects()
        }
        return cache
    }()

    private static func remember(_ url: URL, naturalSize: CGSize, image: UIImage, pixels: CGFloat) {
        guard (cache.object(forKey: url as NSURL)?.pixels ?? 0) < pixels, let cg = image.cgImage else { return }
        cache.setObject(Cached(naturalSize: naturalSize, image: image, pixels: pixels), forKey: url as NSURL, cost: cg.bytesPerRow * cg.height)
    }

    /// Forgets every decoded picture (a dev reload: files under `public/` may have changed).
    static func purgeCache() { cache.removeAllObjects() }

    /// Pixel size from the file's header (no decoding), turned by its EXIF orientation like the decoded picture.
    private static func pixelSize(_ source: CGImageSource) -> CGSize? {
        guard let p = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = p[kCGImagePropertyPixelWidth] as? CGFloat, let h = p[kCGImagePropertyPixelHeight] as? CGFloat else { return nil }
        let orientation = p[kCGImagePropertyOrientation] as? UInt32 ?? 1
        return orientation >= 5 ? CGSize(width: h, height: w) : CGSize(width: w, height: h)
    }

    private func show(_ image: UIImage) {
        NNBackdropView.contentChanged(in: self) // a CSS backdrop drawn from a snapshot above redraws once the image is in
        if matrix.isIdentity { imageView.image = image } else { imageView.image = nil; filterRaster(image) }
        filteredAncestorsRedraw()
    }

    private func setNaturalSize(_ size: CGSize, raster: Bool = true) {
        guard size != naturalSize || raster != rasterNatural else { return }
        // compared with the size layout used, not the attributes': a new source with the attributes' ratio after one
        // without it lays out again (the previous file's ratio is kept until the new one is read)
        let before = layoutSize, ratioBefore = autoRatio && hasNaturalRatio
        naturalSize = size
        rasterNatural = raster
        if placed { setNeedsLayout() } // placed by its size (positionedRect)
        if layoutSize != before || autoRatio && !ratioBefore { onNaturalSize?() }
    }

    private func recolor() {
        if svg != nil { setNeedsLayout() } // drawn again with the new matrix
    }

    /// The SVG drawn at the box's size with its own preserveAspectRatio (as browsers draw an SVG image into its box).
    private func drawSVG() {
        guard let svg, imageView.bounds.width > 0, imageView.bounds.height > 0 else { return }
        let scale = displayScale
        if let d = svgDrawn, d.size == imageView.bounds.size, d.scale == scale, d.matrix == matrix { return }
        svgDrawn = (imageView.bounds.size, scale, matrix)
        let builder = NNSVGBuilder(root: svg.root, fonts: svg.fonts(svgContext?()?.2), style: { svg.style($0) }, restyle: { e, parent, _ in svg.restyle(e, parent: parent) })
        let drawing = builder.build(size: imageView.bounds.size, image: true)
        imageView.contentMode = .scaleToFill
        svgShapes.forEach { $0.removeFromSuperlayer() }
        svgShapes = NNInlineSVGView.layers(drawing.root, drawing.transform(into: imageView.bounds.size), colors: matrix) ?? []
        imageView.layer.backgroundColor = svgShapes.isEmpty ? nil : drawing.background.map { matrix.apply($0).uiColor.cgColor } // the raster draws it
        if !svgShapes.isEmpty {
            imageView.image = nil
            for l in svgShapes { l.frame = imageView.bounds; imageView.layer.addSublayer(l) }
        } else {
            imageView.image = NNSVGRenderer(colors: matrix).image(drawing, size: imageView.bounds.size, scale: scale, image: true).map { UIImage(cgImage: $0, scale: scale, orientation: .up) }
        }
        NNBackdropView.contentChanged(in: self)
    }

    /// Filter color functions on the pixels, off-main: un-premultiply, apply the matrix, premultiply again.
    private func filterRaster(_ image: UIImage) {
        let url = source, m = matrix
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let cg = image.cgImage, let out = Self.filtered(cg, m) else { return }
            let filtered = UIImage(cgImage: out, scale: image.scale, orientation: image.imageOrientation)
            DispatchQueue.main.async {
                if self?.source == url, self?.matrix == m { self?.imageView.image = filtered; NNBackdropView.contentChanged(in: self); self?.filteredAncestorsRedraw() }
            }
        }
    }

    /// A picture's pixels through a filter's colour matrix (sRGB, unpremultiplied): an `<img>`'s, a border image's.
    static func filtered(_ cg: CGImage, _ m: NNColorMatrix) -> CGImage? {
        let w = cg.width, h = cg.height
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let px = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        for i in stride(from: 0, to: w * h * 4, by: 4) {
            let a = Double(px[i + 3]) / 255
            guard a > 0 else { continue }
            let c = m.apply(NNColor(r: Double(px[i]) / 255 / a, g: Double(px[i + 1]) / 255 / a, b: Double(px[i + 2]) / 255 / a, a: a))
            px[i] = UInt8((c.r * c.a * 255).rounded()); px[i + 1] = UInt8((c.g * c.a * 255).rounded())
            px[i + 2] = UInt8((c.b * c.a * 255).rounded()); px[i + 3] = UInt8((c.a * 255).rounded())
        }
        return ctx.makeImage()
    }

    private var hadWindow = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            hadWindow = true
            if svg != nil, svgDrawn == nil { setNeedsLayout() }
            if raster == nil, encoded != nil, let source, let cached = Self.cache.object(forKey: source as NSURL),
               cached.naturalSize == naturalSize {
                decodedPixels = cached.pixels
                raster = cached.image
                show(cached.image)
            }
            decodeForBounds() // a sheet presented, a tab or a page shown again
        } else if hadWindow, media == nil {
            if svg != nil, imageView.image != nil {
                // drawSVG skips an unchanged size, scale and matrix. Its bitmap is now gone too.
                svgDrawn = nil
                imageView.image = nil
            } else if encoded != nil {
                // Drop both references only when we can decode again after a cache purge.
                // An image loaded from cache alone may have no readable URL left (revoked blob).
                imageView.image = nil
                raster = nil
                decodedPixels = 0
            }
        }
        media?.windowChanged()
    }

    /// Hosts a video's player layer (in a view over the poster, clipped and rounded as the picture).
    func mediaLayer(_ l: CALayer) {
        let holder = mediaHolder ?? UIView()
        if mediaHolder == nil {
            holder.clipsToBounds = true
            holder.isUserInteractionEnabled = false
            insertSubview(holder, aboveSubview: imageView)
            mediaHolder = holder
        }
        holder.layer.addSublayer(l)
        setNeedsLayout()
    }

    /// The video's size arrived or changed: layout takes it as the natural size.
    func mediaSizeChanged() {
        setNeedsLayout()
        onNaturalSize?()
    }

    /// Padding + border (NNBox.applyLayout): the picture is drawn in the content box (CSS 2.1 §10.3.2's replaced content), as
    /// Android's drawBitmap; a padded `<img>`'s padding shows its background.
    var contentInsets: UIEdgeInsets = .zero { didSet { if contentInsets != oldValue { setNeedsLayout() } } }

    /// `object-fit`, and `object-position` when it is not centred (`[x%, x px, y%, y px]`; nil: UIImageView's centring).
    private var fit: String?
    private var position: [CGFloat]?
    /// Placed by positionedRect: a position, or a fit whose size is the file's (`none`, `scale-down`: the raster may
    /// be decoded smaller, for the box, and UIImageView's `.center` would draw that).
    private var placed: Bool { position != nil || fit == "none" || fit == "scale-down" }

    private static func position(_ v: NNStyleValue) -> [CGFloat]? {
        guard case .list(let l) = v, l.count == 4 else { return nil }
        let p = l.map { CGFloat($0.number ?? 0) }
        return p == [50, 0, 50, 0] ? nil : p
    }

    /// A raster placed by `object-position` (CSS Images 3 §5.5), or by a fit sized by the file (`placed`): the picture's
    /// view takes the concrete object size that
    /// object-fit gives, at the position's offset in the content box (`(box - object) × x% + x px`), and is clipped to
    /// the content box's curve by a mask in its own coordinates. Nil (UIImageView's centred content modes) otherwise.
    private func positionedRect(in c: CGRect) -> CGRect? {
        guard placed, svg == nil, let natural = naturalSize, natural.width > 0, natural.height > 0 else { return nil }
        var w = c.width, h = c.height
        switch fit {
        case "contain", "scale-down", "cover":
            var k = fit == "cover" ? max(c.width / natural.width, c.height / natural.height) : min(c.width / natural.width, c.height / natural.height)
            if fit == "scale-down" { k = min(k, 1) }
            w = natural.width * k; h = natural.height * k
        case "none": w = natural.width; h = natural.height
        default: break
        }
        let p = position ?? [50, 0, 50, 0]
        return CGRect(x: c.minX + (c.width - w) * p[0] / 100 + p[1], y: c.minY + (c.height - h) * p[2] / 100 + p[3], width: w, height: h)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        imageView.frame = bounds.inset(by: contentInsets)
        decodeForBounds()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        if contentInsets == .zero { corners.round(imageView.layer, size: bounds.size) } else if let shaped = corners.contour(
            bounds.size, inset: [contentInsets.top, contentInsets.right, contentInsets.bottom, contentInsets.left]) {
            // shaped corners (corner-shape): the content edge's contour, in the picture's coordinates (as Android's contentCurve)
            var t = CGAffineTransform(translationX: -contentInsets.left, y: -contentInsets.top)
            imageView.layer.cornerRadius = 0
            let mask = imageView.layer.mask as? CAShapeLayer ?? CAShapeLayer()
            mask.frame = imageView.layer.bounds
            mask.path = shaped.copy(using: &t)
            imageView.layer.mask = mask
        } else { // the content edge's curve
            let i = contentInsets
            NNCorners(radii: NNCorners.inner(corners.fitted(to: bounds.size), [i.top, i.right, i.bottom, i.left])).round(imageView.layer, size: imageView.bounds.size)
        }
        contentClip = nil
        if let o = positionedRect(in: imageView.frame) {
            let c = imageView.frame, i = contentInsets
            let path = corners.contour(bounds.size, inset: [i.top, i.right, i.bottom, i.left])
                ?? NNCorners.path(i == .zero ? corners.fitted(to: bounds.size) : NNCorners.inner(corners.fitted(to: bounds.size), [i.top, i.right, i.bottom, i.left]), in: c)
            var t = CGAffineTransform(translationX: -o.minX, y: -o.minY)
            imageView.contentMode = .scaleToFill
            imageView.frame = o
            imageView.layer.cornerRadius = 0
            let mask = imageView.layer.mask as? CAShapeLayer ?? CAShapeLayer()
            mask.frame = imageView.layer.bounds
            mask.path = path.copy(using: &t)
            imageView.layer.mask = mask
            contentClip = (c, path)
        } else if placed, svg == nil {
            imageView.contentMode = Self.contentMode(fit)
        }
        drawSVG()
        if let media { layoutMedia(media) }
    }

    /// A positioned poster's content box and its curve (in this view's coordinates): the video's holder and controls take
    /// them, not the picture's rect.
    private var contentClip: (frame: CGRect, path: CGPath)?

    private func layoutMedia(_ media: NNMedia) {
        if let holder = mediaHolder, let (c, path) = contentClip {
            holder.frame = c
            holder.layer.cornerRadius = 0
            var t = CGAffineTransform(translationX: -c.minX, y: -c.minY)
            let m = CAShapeLayer(); m.path = path.copy(using: &t); holder.layer.mask = m
            for l in holder.layer.sublayers ?? [] { l.frame = media.videoRect(in: holder.bounds) }
        } else if let holder = mediaHolder {
            holder.frame = imageView.frame
            holder.layer.cornerRadius = imageView.layer.cornerRadius
            holder.layer.maskedCorners = imageView.layer.maskedCorners
            holder.layer.mask = nil
            if let shape = imageView.layer.mask as? CAShapeLayer { // non-uniform radii: the same curve
                let m = CAShapeLayer(); m.path = shape.path; holder.layer.mask = m
            }
            for l in holder.layer.sublayers ?? [] { l.frame = media.videoRect(in: holder.bounds) }
        }
        for case let c as NNCaptionsView in subviews { c.frame = contentClip?.frame ?? imageView.frame; bringSubviewToFront(c) } // DOM/NNCaptions
        for case let c as NNMediaControls in subviews { c.frame = contentClip?.frame ?? imageView.frame; bringSubviewToFront(c) }
    }

    private static func contentMode(_ fit: String?) -> UIView.ContentMode {
        switch fit {
        case "contain", "scale-down": return .scaleAspectFit
        case "cover": return .scaleAspectFill
        case "none": return .center
        default: return .scaleToFill
        }
    }
}

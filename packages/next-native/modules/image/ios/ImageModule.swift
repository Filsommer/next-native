// `next-native/image` on iOS (SPEC §4.9; the twin of ../android/ImageModule.kt): resize(objectURL, {maxSide, maxWidth,
// maxHeight, type, quality}) decodes the Blob behind the object URL with ImageIO as a thumbnail (EXIF orientation
// applied, the decoder subsampling first), within every bound given (maxSide the longest side), and writes it to Caches/nn-files/nn-image as JPEG or
// PNG (ImageIO writes no WebP: a JPEG then). Nothing of the source's metadata is copied: no EXIF / GPS / TIFF
// properties, no orientation tag; the picture's own color profile is embedded (sRGB, or Display P3 for an iPhone photo).
// Resolves {path, type, width, height}; JS reads the bytes (__nnWeb.readFile) and calls delete(path).

import ImageIO
import UIKit

final class ImageModule: NNModule {
    static let moduleName = "Image"

    init(context: NNModuleContext) {}

    func call(_ method: String, args: [Any], promise: NNPromise) {
        switch method {
        case "resize":
            guard let url = args.first as? String, let source = NNBlobURLs.file(url) else {
                return promise.reject("E_DECODE", "not an object URL of this page")
            }
            let o = args.count > 1 ? args[1] as? [String: Any] ?? [:] : [:]
            let bound = { (key: String) in (o[key] as? NSNumber).map { max(1, $0.intValue) } }
            var bounds = Bounds(maxSide: bound("maxSide"), maxWidth: bound("maxWidth"), maxHeight: bound("maxHeight"))
            if bounds.maxSide == nil && bounds.maxWidth == nil && bounds.maxHeight == nil { bounds.maxSide = 1600 }
            let quality = (o["quality"] as? NSNumber)?.doubleValue ?? 0.85
            let png = o["type"] as? String == "image/png"
            DispatchQueue.global(qos: .userInitiated).async {
                let result = Self.resize(source, bounds, png: png, quality: quality)
                DispatchQueue.main.async {
                    switch result {
                    case .success(let r): promise.resolve(r)
                    case .failure(let e): promise.reject(e.code, e.message)
                    }
                }
            }
        case "delete":
            if let path = args.first as? String, Self.inside(path, Self.directory) { try? FileManager.default.removeItem(atPath: path) }
            promise.resolve(nil)
        default:
            promise.reject("E_NO_METHOD", "Image.\(method) does not exist")
        }
    }

    /// `quality` is libjpeg's scale (Chrome's canvas, Android's Bitmap.compress); ImageIO's encoder gives the same bytes
    /// at a lower number (report §3: 0.85 → 0.60 within 0.2 % on the photo set), linear between these points.
    private static func appleQuality(_ q: Double) -> Double {
        let points: [(Double, Double)] = [(0, 0), (0.5, 0.35), (0.7, 0.45), (0.75, 0.5), (0.8, 0.54), (0.85, 0.6), (0.9, 0.7), (0.92, 0.76), (0.95, 0.92), (1, 1)]
        let q = min(1, max(0, q))
        guard let i = points.firstIndex(where: { $0.0 >= q }), i > 0 else { return q }
        let (a, b) = (points[i - 1], points[i])
        return a.1 + (q - a.0) / (b.0 - a.0) * (b.1 - a.1)
    }

    struct Bounds { var maxSide, maxWidth, maxHeight: Int? }

    /// fitSize in ../types.ts: the largest size within every bound, never upscaled, the other side rounded, at least 1 px.
    static func fit(_ w: Int, _ h: Int, _ b: Bounds) -> (Int, Int) {
        var k = 1.0
        if let m = b.maxSide { k = min(k, Double(m) / Double(max(w, h))) }
        if let m = b.maxWidth { k = min(k, Double(m) / Double(w)) }
        if let m = b.maxHeight { k = min(k, Double(m) / Double(h)) }
        return (max(1, Int((Double(w) * k).rounded())), max(1, Int((Double(h) * k).rounded())))
    }

    private static let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("nn-files/nn-image")

    /// `path` names a file inside `dir` once `..` and symlinks are resolved (a prefix check on the raw path let
    /// `<dir>/../../Documents/x` through: any JS could delete any file of the app's container; Android compares
    /// canonical paths). Only resize's outputs are deleted.
    static func inside(_ path: String, _ dir: URL) -> Bool {
        guard !path.utf8.contains(0) else { return false } // a C path ends at a NUL: "<dir>/x/..\0" is the folder
        let real = { (u: URL) in u.standardizedFileURL.resolvingSymlinksInPath().path }
        return real(URL(fileURLWithPath: path)).hasPrefix(real(dir) + "/")
    }

    private static func resize(_ file: URL, _ bounds: Bounds, png: Bool, quality: Double) -> Result<[String: Any], NNModuleError> {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(source) > 0 else { return .failure(NNModuleError(code: "E_DECODE", message: "the picture cannot be decoded")) }
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        var (sw, sh) = (props?[kCGImagePropertyPixelWidth] as? Int ?? 0, props?[kCGImagePropertyPixelHeight] as? Int ?? 0)
        if (props?[kCGImagePropertyOrientation] as? Int ?? 1) >= 5 { swap(&sw, &sh) } // turned a quarter: the shown size
        let target = sw > 0 && sh > 0 ? fit(sw, sh, bounds) : nil
        var options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        // the thumbnail's bound is its longest side: the target's (a maxWidth on a portrait photo is not its longest)
        if let side = target.map({ max($0.0, $0.1) }) ?? bounds.maxSide { options[kCGImageSourceThumbnailMaxPixelSize] = side }
        guard let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return .failure(NNModuleError(code: "E_DECODE", message: "the picture cannot be decoded"))
        }
        // the web's size exactly (fitSize in ../types.ts: ImageIO floors the short side), and a JPEG drawn over black as
        // Chrome's canvas encodes transparent pixels (ImageIO would encode their unpremultiplied colour)
        let (w, h) = target ?? fit(thumb.width, thumb.height, bounds)
        var image = thumb
        if !png || w != thumb.width || h != thumb.height {
            let space = thumb.colorSpace?.model == .rgb ? thumb.colorSpace! : CGColorSpace(name: CGColorSpace.sRGB)!
            let alpha = png ? CGImageAlphaInfo.premultipliedLast : CGImageAlphaInfo.noneSkipLast
            guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: alpha.rawValue) else {
                return .failure(NNModuleError(code: "E_ENCODE", message: "the picture cannot be encoded"))
            }
            ctx.interpolationQuality = .high
            ctx.draw(thumb, in: CGRect(x: 0, y: 0, width: w, height: h))
            image = ctx.makeImage() ?? thumb
        }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let out = directory.appendingPathComponent(UUID().uuidString + (png ? ".png" : ".jpg"))
        guard let dest = CGImageDestinationCreateWithURL(out as CFURL, (png ? "public.png" : "public.jpeg") as CFString, 1, nil) else {
            return .failure(NNModuleError(code: "E_ENCODE", message: "the picture cannot be encoded"))
        }
        CGImageDestinationAddImage(dest, image, png ? nil : [kCGImageDestinationLossyCompressionQuality: appleQuality(quality)] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return .failure(NNModuleError(code: "E_ENCODE", message: "the picture cannot be encoded")) }
        return .success(["path": out.path, "type": png ? "image/png" : "image/jpeg", "width": image.width, "height": image.height])
    }
}

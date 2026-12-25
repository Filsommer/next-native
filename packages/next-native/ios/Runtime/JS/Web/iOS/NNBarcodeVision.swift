// BarcodeDetector's decoder on iOS (NNBarcodeDetector.swift is its bridge; src/runtime/web/barcode.js the API): Vision's
// VNDetectBarcodesRequest on a still picture, as Chrome on macOS runs it (barcode_detection_impl_mac_vision.mm): the
// same symbologies ↔ formats, the observations in Vision's order, `boundingBox` and the four named corners (clockwise
// from the code's own top left) in the picture's pixels, origin top left, the payload string ("" when Vision has none;
// Chrome 158 on macOS 27 answers "" for the PDF417 codes Vision reads here:).
// Where Chrome reads a camera JPEG's pixels as stored, this reads them as shown (EXIF orientation applied: the <img>'s
// natural size, what an overlay is drawn on).
//
// Vision is not linked (an app that never detects does not load it, as NNContactPicker does ContactsUI): the first
// detect dlopens it, and the request, the handler and the observations are driven through the Objective-C runtime.
// Any thread (the caller's queue: never main).

import CoreGraphics
import Foundation
import ImageIO
import ObjectiveC

enum NNBarcodeVision {
    /// BarcodeFormat → Vision's symbology constants (Chrome's mapping: Codabar, GS1 DataBar, Micro QR / PDF417 and MSI
    /// Plessey are not Chrome's formats; UPC-A reads as an EAN-13 with a leading 0).
    static let formats: [(String, [String])] = [
        ("aztec", ["VNBarcodeSymbologyAztec"]),
        ("code_128", ["VNBarcodeSymbologyCode128"]),
        ("code_39", ["VNBarcodeSymbologyCode39", "VNBarcodeSymbologyCode39Checksum", "VNBarcodeSymbologyCode39FullASCII", "VNBarcodeSymbologyCode39FullASCIIChecksum"]),
        ("code_93", ["VNBarcodeSymbologyCode93", "VNBarcodeSymbologyCode93i"]),
        ("data_matrix", ["VNBarcodeSymbologyDataMatrix"]),
        ("ean_13", ["VNBarcodeSymbologyEAN13"]),
        ("ean_8", ["VNBarcodeSymbologyEAN8"]),
        ("itf", ["VNBarcodeSymbologyITF14", "VNBarcodeSymbologyI2of5", "VNBarcodeSymbologyI2of5Checksum"]),
        ("pdf417", ["VNBarcodeSymbologyPDF417"]),
        ("qr_code", ["VNBarcodeSymbologyQR"]),
        ("upc_e", ["VNBarcodeSymbologyUPCE"]),
    ]

    struct Failure: Error { let name: String }

    private static let vision: UnsafeMutableRawPointer? = dlopen("/System/Library/Frameworks/Vision.framework/Vision", RTLD_NOW)

    /// A symbology constant's value (an NSString global of Vision's).
    private static func constant(_ name: String) -> String? {
        guard let vision, let p = dlsym(vision, name) else { return nil }
        return p.assumingMemoryBound(to: NSString?.self).pointee as String?
    }
    /// format ↔ the symbologies this Vision has.
    private static let table: [(format: String, symbologies: [String])] = formats.map { f, names in (f, names.compactMap(constant)) }.filter { !$0.symbologies.isEmpty }

    /// The formats this device decodes (Chrome's order: the enum's), empty when Vision cannot load.
    static var supported: [String] { vision != nil ? table.map(\.format) : [] }

    /// The codes in `data` (a picture ImageIO reads), restricted to `formats` (none: all; formats without a symbology
    /// here count for nothing, as in Chrome), in `crop` (the shown picture's pixels): [{v, f, b, c}] (barcode.js).
    static func detect(_ data: Data, formats: [String], crop: CGRect?) throws -> [[String: Any]] {
        guard vision != nil, let requestType = NSClassFromString("VNDetectBarcodesRequest") as? NSObject.Type,
              let handlerType = NSClassFromString("VNImageRequestHandler") else { throw Failure(name: "NotSupportedError") }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0,
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw Failure(name: "InvalidStateError") }
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let orientation = (props?[kCGImagePropertyOrientation] as? NSNumber)?.uint32Value ?? 1
        let turned = (5...8).contains(orientation)
        let width = CGFloat(turned ? image.height : image.width), height = CGFloat(turned ? image.width : image.height)

        let request = requestType.init()
        #if targetEnvironment(simulator)
        // the simulator has no Neural Engine: revisions 3+ (the ML detector, iOS 16+) fail there ("Could not create
        // inference context"; on the CPU they find nothing); revision 2's classic detector runs on the CPU. Devices
        // run the latest revision, as Chrome on macOS does.
        request.setValue(2, forKey: "revision")
        request.setValue(true, forKey: "usesCPUOnly")
        #endif
        // (after the revision: setting one resets the symbologies to its own)
        let wanted = Set(formats)
        let symbologies = table.filter { wanted.contains($0.format) }.flatMap(\.symbologies)
        request.setValue(symbologies.isEmpty ? table.flatMap(\.symbologies) : symbologies, forKey: "symbologies")
        // the crop: Vision's region of interest (normalized, origin bottom left, in the oriented picture)
        var region = CGRect(x: 0, y: 0, width: 1, height: 1)
        if let crop {
            let clipped = crop.intersection(CGRect(x: 0, y: 0, width: width, height: height))
            if clipped.isNull || clipped.width < 1 || clipped.height < 1 { return [] }
            region = CGRect(x: clipped.minX / width, y: 1 - clipped.maxY / height, width: clipped.width / width, height: clipped.height / height)
            var roi = region
            request.setValue(NSValue(bytes: &roi, objCType: "{CGRect={CGPoint=dd}{CGSize=dd}}"), forKey: "regionOfInterest")
        }

        // [[VNImageRequestHandler alloc] initWithCGImage:orientation:options:] (alloc's +1 goes to init, which returns +1)
        typealias Alloc = @convention(c) (AnyClass, Selector) -> Unmanaged<AnyObject>
        typealias Init = @convention(c) (Unmanaged<AnyObject>, Selector, CGImage, UInt32, NSDictionary) -> Unmanaged<AnyObject>?
        typealias Perform = @convention(c) (AnyObject, Selector, NSArray, AutoreleasingUnsafeMutablePointer<NSError?>?) -> Bool
        let allocSel = NSSelectorFromString("alloc"), initSel = NSSelectorFromString("initWithCGImage:orientation:options:")
        let performSel = NSSelectorFromString("performRequests:error:")
        guard let allocMethod = class_getClassMethod(handlerType, allocSel), let initMethod = class_getInstanceMethod(handlerType, initSel),
              let performMethod = class_getInstanceMethod(handlerType, performSel) else { throw Failure(name: "NotSupportedError") }
        let raw = unsafeBitCast(method_getImplementation(allocMethod), to: Alloc.self)(handlerType, allocSel)
        guard let handler = unsafeBitCast(method_getImplementation(initMethod), to: Init.self)(raw, initSel, image, orientation, [:] as NSDictionary)?.takeRetainedValue()
        else { throw Failure(name: "InvalidStateError") }
        var error: NSError?
        guard unsafeBitCast(method_getImplementation(performMethod), to: Perform.self)(handler, performSel, [request] as NSArray, &error) else {
            NSLog("next-native: BarcodeDetector: Vision failed: %@", error?.localizedDescription ?? "?")
            return []
        }

        func value<T: BitwiseCopyable>(_ o: NSObject, _ key: String, _ zero: T) -> T { // (a CGRect / CGPoint property)
            guard let v = o.value(forKey: key) as? NSValue else { return zero }
            var out = zero
            withUnsafeMutableBytes(of: &out) { v.getValue($0.baseAddress!, size: $0.count) }
            return out
        }
        let symbologyFormat = Dictionary(table.flatMap { f in f.symbologies.map { ($0, f.format) } }, uniquingKeysWith: { a, _ in a })
        // normalized in the region (origin bottom left) → the shown picture's pixels, from the crop's top left
        let origin = crop?.origin ?? .zero
        func px(_ p: CGPoint) -> [Double] {
            [Double((region.minX + p.x * region.width) * width - origin.x), Double((1 - region.minY - p.y * region.height) * height - origin.y)]
        }
        let found = ((request.value(forKey: "results") as? [NSObject]) ?? []).map { o -> [String: Any] in
            let box = value(o, "boundingBox", CGRect.zero)
            let tl = px(value(o, "topLeft", CGPoint.zero)), tr = px(value(o, "topRight", CGPoint.zero))
            let br = px(value(o, "bottomRight", CGPoint.zero)), bl = px(value(o, "bottomLeft", CGPoint.zero))
            let a = px(CGPoint(x: box.minX, y: box.maxY)), b = px(CGPoint(x: box.maxX, y: box.minY))
            let raw = o.value(forKey: "payloadStringValue") as? String
            let symbology = o.value(forKey: "symbology") as? String ?? ""
            return ["v": raw ?? "", "f": symbologyFormat[symbology] ?? "unknown",
                    "b": [a[0], a[1], b[0] - a[0], b[1] - a[1]], "c": tl + tr + br + bl]
        }
        // only the formats asked for, whatever the revision made of the symbologies
        let kept = symbologies.isEmpty ? found : found.filter { wanted.contains($0["f"] as! String) }
        #if targetEnvironment(simulator)
        return merged(kept)
        #else
        return kept // (the latest revision: one observation per code, as Chrome macOS; two equal codes stay two)
        #endif
    }

    /// The simulator only: revision 2's classic detector answers a 1D code once per scan line it read (3-5 px strips,
    /// and unions of some: 17 boxes for one EAN-13): the same value and format, overlapping across and stacked within a
    /// quarter of the code's width, become one, their union. 2D codes come once each and are never joined (two equal
    /// QR codes stacked stay two); two equal 1D codes stacked closer than that become one here (revision 2's limit).
    static let matrix: Set<String> = ["aztec", "data_matrix", "pdf417", "qr_code"]
    static func merged(_ found: [[String: Any]]) -> [[String: Any]] {
        var out: [[String: Any]] = []
        for f in found {
            let b = f["b"] as! [Double]
            if !matrix.contains(f["f"] as! String), let i = out.firstIndex(where: { o in
                let c = o["b"] as! [Double]
                guard o["v"] as? String == f["v"] as? String, o["f"] as? String == f["f"] as? String else { return false }
                let across = min(b[0] + b[2], c[0] + c[2]) - max(b[0], c[0]), gap = max(b[1], c[1]) - min(b[1] + b[3], c[1] + c[3])
                return across >= 0.5 * min(b[2], c[2]) && gap <= 0.25 * max(b[2], c[2])
            }) {
                let c = out[i]["b"] as! [Double]
                let x0 = min(b[0], c[0]), y0 = min(b[1], c[1]), x1 = max(b[0] + b[2], c[0] + c[2]), y1 = max(b[1] + b[3], c[1] + c[3])
                out[i]["b"] = [x0, y0, x1 - x0, y1 - y0]
                out[i]["c"] = [x0, y0, x1, y0, x1, y1, x0, y1]
            } else { out.append(f) }
        }
        return out
    }
}

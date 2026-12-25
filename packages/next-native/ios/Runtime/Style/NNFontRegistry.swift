// Bundled web fonts (next/font WOFF2 files listed in the style table) → CTFont, per styles.md §7:
// descriptors come from CTFontManagerCreateFontDescriptorsFromData (no global registration: all unicode-range
// subsets share one PostScript name), the other subsets form the cascade list, weight is the `wght` variation.
// CoreText-only (CTFont is toll-free bridged to UIFont), so it also runs in the macOS test harness.

import CoreText
import Foundation
import ObjectiveC

public final class NNFontRegistry {
    private static let wghtAxis = 0x7767_6874 // 'wght'
    private static let wdthAxis = 0x7764_7468 // 'wdth'

    private struct LoadedFace {
        let face: NNFontFace
        let primary: CTFontDescriptor
        let cascade: [CTFontDescriptor]
        /// The file's own weight is bold (OS/2 usWeightClass 600 or more), or the face's weights are its file's `wght`
        /// axis (`font-weight: auto`: set to its heaviest weight instead, csswg #7999): never emboldened (`synthesizesBold`).
        /// A `font-weight` descriptor restricts a variable file to it: emboldened as any face (WPT variations/font-weight-3).
        var fileBold = false
    }

    let families: [String: [NNFontFace]]
    /// A table url's file: bundle-relative (`fonts/x.woff2`), resolved by the bundle (a deployment's blobs, SPEC §15).
    let resolve: (String) -> URL?
    private var loaded: [String: [LoadedFace]] = [:]
    /// By url: next/font lists a variable font's files once per declared weight, and each descriptor decompresses its WOFF2
    /// (the demo: 4 files in 5 weights, 20 fonts of 1.2 MB made at launch). Not the
    /// files of a face with metric overrides: equal descriptors make one CTFont, which would carry them to other families.
    private var descriptors: [String: CTFontDescriptor] = [:]
    private var cache: [String: CTFont] = [:]

    /// `bundleRoot` is the `nn/` directory; table urls are bundle-relative (`fonts/x.woff2`) or Next public paths
    /// (`/_next/static/media/x.woff2`, looked up as `fonts/x.woff2`).
    public convenience init(families: [String: [NNFontFace]], bundleRoot: URL) {
        self.init(families: families, resolve: { bundleRoot.appendingPathComponent($0) })
    }

    public init(families: [String: [NNFontFace]], resolve: @escaping (String) -> URL?) {
        self.families = families
        self.resolve = resolve
    }

    /// Bundled family names (the ones the style table references).
    public var familyNames: [String] { Array(families.keys) }

    /// The bundled families with a file among `hrefs` (font preload hints: Next public paths or table urls, matched by
    /// file name without its extension, as Android's table names the converted `.ttf`); every family when `hrefs` is
    /// empty (NNFonts.warmUp). The Kotlin twin is NNFonts.preloadedFamilies.
    public func preloadedFamilies(_ hrefs: [String]) -> [String] {
        guard !hrefs.isEmpty else { return familyNames }
        func stem(_ url: String) -> String { ((url as NSString).lastPathComponent as NSString).deletingPathExtension }
        let names = Set(hrefs.map(stem))
        return families.filter { $0.value.contains { $0.files.contains { names.contains(stem($0)) } } }.map(\.key)
    }

    /// Per bundled family, the union of its faces' unicode-ranges; absent: every character (Kotlin: NNFonts.ranges).
    private lazy var ranges: [String: [UInt32]] = families.compactMapValues { faces in
        var all: [UInt32] = []
        for f in faces { guard let r = f.ranges else { return nil }; all += r }
        return all
    }

    /// The families with a face that has a `font-feature-settings` descriptor.
    private lazy var featureFamilies = Set(families.filter { $0.value.contains { $0.features != nil } }.keys)

    /// Whether `family` has a unicode-range (text in it can need another family).
    public func hasRanges(_ family: String) -> Bool { ranges[family] != nil }

    /// Whether `family`'s unicode-range covers a code point; true for a family without one (or not bundled).
    public func covers(_ family: String, _ cp: UInt32) -> Bool {
        guard let r = ranges[family] else { return true }
        var i = 0
        while i + 1 < r.count { if cp >= r[i] && cp <= r[i + 1] { return true }; i += 2 }
        return false
    }

    /// nil when `family` is not bundled (the caller falls back to system fonts). Not thread-safe.
    /// `oblique`: whether an italic asked of an upright face is synthesized (font-synthesis-style, CSS Fonts 4 §5.3).
    /// `stretch`: font-stretch in percent, matched first and set as the `wdth` axis of the face (clamped to its widths;
    /// CSS Fonts 4 §5.2, §7.2) when it is not normal or the face's widths are a range.
    public func font(family: String, size: Double, weight: Double, italic: Bool, oblique: Bool = true, stretch: Double = 100) -> CTFont? {
        let key = "\(family)|\(size)|\(weight)|\(italic)|\(oblique)|\(stretch)"
        if let hit = cache[key] { return hit }
        guard let face = face(family, weight, italic, stretch) else { return nil }
        let w = min(max(weight, face.face.weight.lowerBound), face.face.weight.upperBound)
        var axes: [Int: Double] = [Self.wghtAxis: w]
        if stretch != 100 || face.face.stretch.lowerBound != face.face.stretch.upperBound {
            axes[Self.wdthAxis] = min(max(stretch, face.face.stretch.lowerBound), face.face.stretch.upperBound)
        }
        for item in (face.face.variations ?? "").split(separator: ",") { // the descriptor's axes: `"tag" value`
            let parts = item.split(separator: "\"", omittingEmptySubsequences: false)
            guard parts.count == 3, parts[1].utf8.count == 4, let v = Double(parts[2].trimmingCharacters(in: .whitespaces)) else { continue }
            axes[parts[1].unicodeScalars.reduce(0) { $0 << 8 | Int($1.value) }] = v
        }
        let vary: [CFString: Any] = [kCTFontVariationAttribute: axes]
        var attrs = vary
        if !face.cascade.isEmpty {
            attrs[kCTFontCascadeListAttribute] = face.cascade.map { CTFontDescriptorCreateCopyWithAttributes($0, vary as CFDictionary) }
        }
        var matrix = CGAffineTransform.identity
        // synthesized oblique: Blink's skew of ¼ (Skia's fake italic: an Ahem X at 40 px leans 8 px over its 32 px ascent
        // in Chrome 157, tpcr-text-parity), as the Kotlin twin's textSkewX -0.25 (WebKit: 14°, tan ≈ 0.249)
        if italic && !face.face.italic && oblique { matrix = CGAffineTransform(a: 1, b: 0, c: 0.25, d: 1, tx: 0, ty: 0) }
        let font = CTFontCreateWithFontDescriptor(CTFontDescriptorCreateCopyWithAttributes(face.primary, attrs as CFDictionary),
                                                  size * face.face.sizeAdjust, &matrix) // size-adjust: glyphs and metrics
        NNMetricOverrides(face.face).map { $0.attach(to: font) }
        cache[key] = font
        return font
    }

    /// The `font-feature-settings` descriptor of the face `family` draws the weight, style and width in (CSS Fonts 4
    /// §4.8); nil without one or for a family that is not bundled.
    public func features(family: String, weight: Double, italic: Bool, stretch: Double = 100) -> String? {
        guard featureFamilies.contains(family) else { return nil } // (font(for:) is a hot path)
        return face(family, weight, italic, stretch)?.face.features
    }

    /// CSS font matching (Fonts 4 §5.2): the width first (`stretchRank`), then the style, then the weight (`weightRank`).
    private func face(_ family: String, _ weight: Double, _ italic: Bool, _ stretch: Double = 100) -> LoadedFace? {
        faces(of: family)?.min { score($0.face, weight, italic, stretch) < score($1.face, weight, italic, stretch) }
    }

    /// Whether `family`'s face for the weight and style needs a synthesized bold (CSS Fonts 4 §5.3, as Blink: a weight
    /// of 600 or more from a face whose weights end below 600); false for a family that is not bundled. The Kotlin twin
    /// is NNFontMatch.synthesizesBold.
    /// `stretch`: the face is the one drawn under font-stretch (`font(family:…stretch:)`), as the Kotlin twin decides.
    public func synthesizesBold(family: String, weight: Double, italic: Bool, stretch: Double = 100) -> Bool {
        guard weight >= 600, let face = face(family, weight, italic, stretch) else { return false }
        // a face declared lighter whose file is bold (`@font-face { src: url(Lato-Bold.ttf) }`, weight 400 by default) is
        // not emboldened twice (CSS Fonts 4 §7.2's font-synthesis-weight; Blink checks the typeface's own weight), nor is a
        // variable one without a font-weight descriptor: its `wght` axis at the heaviest weight it has (csswg #7999, Chrome;
        // WPT synthetic-bold-out-of-capabilities-range; a descriptor's weight is emboldened: variations/font-weight-3)
        return face.face.weight.upperBound < 600 && !face.fileBold
    }

    private func score(_ face: NNFontFace, _ weight: Double, _ italic: Bool, _ stretch: Double) -> Double {
        Self.weightRank(min(max(weight, face.weight.lowerBound), face.weight.upperBound), desired: weight) + (face.italic == italic ? 0 : 10_000)
            + Self.stretchRank(min(max(stretch, face.stretch.lowerBound), face.stretch.upperBound), desired: stretch) * 100_000
    }

    /// CSS Fonts 4 §5.2's width order as a score (lower first) of a face's nearest width `w` (in its range): for a desired
    /// width of 100 % or less the narrower ones first (nearest first), then the wider ones; above 100 % the wider ones
    /// first. The Kotlin twin is NNFontMatch.stretchRank.
    static func stretchRank(_ w: Double, desired d: Double) -> Double {
        (d <= 100 ? (w <= d ? 0 : 1_000) : (w >= d ? 0 : 1_000)) + abs(w - d)
    }

    /// CSS Fonts 4 §5.2's weight order as a score (lower first) of a face's nearest weight `w` (in its range) for the
    /// desired one: for 400–500 the weights from it up to 500 (nearest first), then the lighter ones, then those above
    /// 500; below 400 the lighter ones first; above 500 the heavier ones first (Georgia, Regular and Bold, at 500 is its
    /// Regular; a 400 + 700 family at 600 its 700). Installed families too (NNFonts.installedFace). The Kotlin twin is
    /// NNFontMatch.weightRank.
    static func weightRank(_ w: Double, desired d: Double) -> Double {
        let group: Double = d >= 400 && d <= 500 ? (w >= d && w <= 500 ? 0 : w < d ? 1 : 2) : d < 400 ? (w <= d ? 0 : 1) : (w >= d ? 0 : 1)
        return group * 1_000 + abs(w - d)
    }

    private func faces(of family: String) -> [LoadedFace]? {
        if let hit = loaded[family] { return hit }
        guard let faces = families[family] else { return nil }
        let result = faces.compactMap { face -> LoadedFace? in
            let own = NNMetricOverrides(face) != nil
            let descriptors = face.files.compactMap { descriptor($0, own: own) }
            guard let primary = descriptors.first else { return nil }
            var face = face
            let axes = (CTFontCopyVariationAxes(CTFontCreateWithFontDescriptor(primary, 12, nil)) as? [[CFString: Any]]) ?? []
            if face.autoWeight || face.autoStretch { // `auto` descriptors: the variable face's own axis ranges, else normal
                func range(_ tag: Int, _ normal: Double) -> ClosedRange<Double> {
                    guard let a = axes.first(where: { ($0[kCTFontVariationAxisIdentifierKey] as? NSNumber)?.intValue == tag }),
                          let lo = (a[kCTFontVariationAxisMinimumValueKey] as? NSNumber)?.doubleValue,
                          let hi = (a[kCTFontVariationAxisMaximumValueKey] as? NSNumber)?.doubleValue, lo <= hi else { return normal...normal }
                    return lo...hi
                }
                if face.autoWeight { face.weight = range(Self.wghtAxis, 400) }
                if face.autoStretch { face.stretch = range(Self.wdthAxis, 100) }
            }
            var loaded = LoadedFace(face: face, primary: primary, cascade: Array(descriptors.dropFirst()))
            if face.autoWeight, axes.contains(where: { ($0[kCTFontVariationAxisIdentifierKey] as? NSNumber)?.intValue == Self.wghtAxis }) { loaded.fileBold = true }
            else if face.weight.upperBound < 600, let os2 = CTFontCopyTable(CTFontCreateWithFontDescriptor(primary, 12, nil), CTFontTableTag(kCTFontTableOS2), []) as Data?,
               os2.count >= 6 { loaded.fileBold = Int(os2[os2.startIndex + 4]) << 8 | Int(os2[os2.startIndex + 5]) >= 600 }
            return loaded
        }
        loaded[family] = result
        return result
    }

    private func descriptor(_ url: String, own: Bool) -> CTFontDescriptor? {
        if !own, let hit = descriptors[url] { return hit }
        // Mapped: CoreText keeps the file's bytes for the font's lifetime, and clean pages do not count as footprint.
        // A base64 `data:` URL: an SVG file's own @font-face (NNSVGSheet.fontFaces).
        guard let data = url.hasPrefix("data:") ? Self.data(url)
                : resolve(url.hasPrefix("/") ? "fonts/" + (url as NSString).lastPathComponent : url).flatMap({ try? Data(contentsOf: $0, options: .mappedIfSafe) }),
              let all = CTFontManagerCreateFontDescriptorsFromData(data as CFData) as? [CTFontDescriptor] else { return nil }
        // A variable font yields one descriptor per named instance; the Regular instance is the default.
        let regular = all.first { (CTFontDescriptorCopyAttribute($0, kCTFontNameAttribute) as? String)?.hasSuffix("-Regular") == true } ?? all.first
        if !own { descriptors[url] = regular }
        return regular
    }

    /// A `data:` URL's bytes when it is base64 (`data:font/ttf;base64,…`, the form font files are embedded in); nil
    /// otherwise. The Kotlin twin is NNFonts.dataUrl.
    static func data(_ url: String) -> Data? {
        guard let comma = url.firstIndex(of: ","), url[..<comma].lowercased().hasSuffix(";base64") else { return nil }
        return Data(base64Encoded: String(url[url.index(after: comma)...]), options: .ignoreUnknownCharacters)
    }
}

/// A bundled face's metrics override descriptors (CSS Fonts 4 §4.10), as fractions of the font size, attached to the
/// fonts made of the face (the registry's, and their copies with features or variations: `carry`), so the CSS line
/// metrics read them (UIFont.cssAscent, cssDescent, cssLineGap). The Kotlin twin keeps them per paint (NNFonts.overrides).
final class NNMetricOverrides: NSObject {
    let ascent: Double?, descent: Double?, lineGap: Double?
    nonisolated(unsafe) private static var key: UInt8 = 0

    init?(_ face: NNFontFace) {
        guard face.ascentOverride != nil || face.descentOverride != nil || face.lineGapOverride != nil else { return nil }
        ascent = face.ascentOverride; descent = face.descentOverride; lineGap = face.lineGapOverride
    }

    /// Whether any face with overrides made a font (the line metrics read fonts often: no lookup until one did).
    nonisolated(unsafe) private static var any = false

    func attach(to font: CTFont) { Self.any = true; objc_setAssociatedObject(font, &Self.key, self, .OBJC_ASSOCIATION_RETAIN) }

    /// The overrides of a font made of an overriding face; nil for any other.
    static func of(_ font: CTFont) -> NNMetricOverrides? { any ? objc_getAssociatedObject(font, &key) as? NNMetricOverrides : nil }

    /// `to`, a copy of `from` (another size, features, variations), with `from`'s overrides.
    @discardableResult static func carry(from: CTFont, to: CTFont) -> CTFont { of(from)?.attach(to: to); return to }
}

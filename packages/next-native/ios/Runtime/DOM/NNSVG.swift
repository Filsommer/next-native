// The SVG engine. An svg element tree — the document's inline `<svg>` elements, live for React and CSS, or the elements
// an `<img src="x.svg">` file is parsed into (NNSVGFile) — becomes a drawing: NNSVGNode groups (transform, opacity, clip
// paths, masks) and shapes with resolved paints (colors, gradients, patterns), in user units. NNSVGRenderer paints it
// with Core Graphics; plain icons go to CAShapeLayers (NNInlineSVG). Styles are the CSS cascade's (presentation
// attributes < author CSS < `style`, NNStyleResolver; inheritance as in SVG), read from each element's computed style.
// The Kotlin twin is android/…/dom/NNSVG.kt (+ render/NNVector.kt).
//
// Drawn: svg (nested viewports), g, a, switch (its first child), use (+ symbol, svg), path, rect, circle, ellipse, line,
// polyline, polygon, text/tspan (x/y/dx/dy lists, text-anchor chunks, dominant-baseline, fonts from CSS; textPath: glyph clusters along
// its path or the shape it references, startOffset, side, pathLength), markers. Paint servers: linearGradient/radialGradient (units, gradientTransform, spreadMethod,
// focal point, stops, href inheritance) and pattern (units, content units, viewBox, patternTransform, href). clipPath
// (clipPathUnits, clip-rule, its own clip-path) and mask (maskUnits/maskContentUnits, luminance) by `clip-path`/`mask`,
// attributes or CSS. Filters (`filter`: <filter> graphs and CSS filter functions, NNSVGFilter.swift). Strokes: width,
// caps, joins, miter limit, dashes, non-scaling-stroke, paint-order, pathLength, textLength on <text>.
// Not drawn: foreignObject, text rotate, CSS animations of svg content elements.

import UIKit

// MARK: - Drawing

/// A node of a drawing: a group (children) or a shape, with what applies to it as a whole.
/// One `text-shadow` of an SVG text run: its offset and blur radius (user units) and its color.
struct NNSVGShadow: Equatable {
    let offset: CGSize
    let blur: CGFloat
    let color: NNColor

    /// The text-shadows of a run's style (none when it is not visible): the color `currentColor` when not given.
    static func of(_ s: NNComputedStyle) -> [NNSVGShadow] {
        guard s[.visibility].keyword ?? "visible" == "visible", let list = s[.textShadow].list else { return [] }
        return list.compactMap { v in
            guard case .object(let o) = v else { return nil }
            return NNSVGShadow(offset: CGSize(width: o["x"]?.number ?? 0, height: o["y"]?.number ?? 0), blur: CGFloat(o["blur"]?.number ?? 0),
                               color: s.colorMatrix.apply(o["color"]?.color ?? s.color))
        }
    }
}

final class NNSVGNode {
    /// To the parent's user space.
    var transform: CGAffineTransform = .identity
    /// A marker scaled by a non-scaling stroke's width (markerUnits strokeWidth): its vertex, about which the renderer
    /// takes out the user space's scale (the stroke width is in the viewport's units).
    var markerAnchor: CGPoint?
    var opacity: CGFloat = 1
    /// Intersected, in this node's user space (after `transform`).
    var clips: [NNSVGClip] = []
    var mask: NNSVGMask?
    /// `filter`, applied in order to the node's content (NNSVGFilter.swift), before its clips, mask and opacity.
    var filters: [NNSVGFilter] = []
    var children: [NNSVGNode] = []
    var shape: NNSVGShape?
    /// A text run's `text-shadow` (CSS Text Decoration 3 §4, which Chrome applies to SVG text): drawn under its fill and
    /// stroke, the first on top; offsets and blur in user units (NNSVGRenderer.shadows).
    var shadows: [NNSVGShadow] = []
    /// A bitmap drawn into `rect` (user space) before the children: an HTML box's own painting under `filter: url()`.
    var picture: (image: CGImage, rect: CGRect)?
    /// The picture is scaled without smoothing (an `<image>`'s `image-rendering: pixelated` / `crisp-edges`).
    var nearest = false
    /// The element it was built from, in drawings built for hit testing (NNSVGBuilder.recordsElements): nil inside a
    /// `<use>` instance, whose events target the use element.
    var element: NNElement?

    init(shape: NNSVGShape? = nil) { self.shape = shape }

    /// A Display P3 color painted anywhere in the subtree (its bitmap is then drawn in Display P3).
    var usesWideColor: Bool {
        func wide(_ p: NNSVGPaint?) -> Bool {
            switch p {
            case .color(let c)?: return c.displayP3
            case .gradient(let g)?: return g.stops.contains { $0.color.displayP3 }
            case .pattern(let t)?: return t.content.usesWideColor
            case nil: return false
            }
        }
        if let s = shape, wide(s.fill) || wide(s.stroke) || s.markers.contains(where: \.usesWideColor) { return true }
        if mask?.content.usesWideColor == true { return true }
        if filters.contains(where: { $0.primitives.contains { $0.color.displayP3 } }) { return true }
        return children.contains { $0.usesWideColor }
    }

    /// A filter anywhere in the subtree (markers and pattern tiles aside): the drawing is rasterised off the main thread.
    var hasFilters: Bool { !filters.isEmpty || mask?.content.hasFilters == true || children.contains { $0.hasFilters } }

    /// Plain enough for CAShapeLayers: solid paints only, no group opacity, clips, masks or markers, and no stroke that
    /// ignores its transform.
    var isPlain: Bool {
        guard clips.isEmpty, mask == nil, filters.isEmpty, picture == nil, shadows.isEmpty else { return false } // (a text-shadow: NNSVGRenderer.shadows)
        if let s = shape {
            if case .some(let f) = s.fill, f.color == nil { return false }
            if case .some(let p) = s.stroke, p.color == nil { return false }
            return s.markers.isEmpty && !s.nonScalingStroke && (opacity >= 1 || s.fill == nil || s.stroke == nil)
        }
        return opacity >= 1 && children.allSatisfy(\.isPlain)
    }
}

/// A shape: its outline and how it is painted.
struct NNSVGShape {
    let path: CGPath
    var fill: NNSVGPaint?
    var evenOdd = false
    var stroke: NNSVGPaint?
    var lineWidth: CGFloat = 1
    var cap: CGLineCap = .butt
    var join: CGLineJoin = .miter
    var miterLimit: CGFloat = 4
    var dashes: [CGFloat] = []
    var dashPhase: CGFloat = 0
    /// Its `stroke-dashoffset` animation (NNSVGDashTrack): the track's values as dash phases in user units.
    var dashAnimation: (phases: [CGFloat], track: NNSVGDashTrack)?
    /// `vector-effect: non-scaling-stroke`: the width and dashes are in the outer viewport's units.
    var nonScalingStroke = false
    /// `paint-order`: the stroke is painted before the fill.
    /// `paint-order` (SVG 2 §13.6): the fill (0), stroke (1) and markers (2) in painting order.
    var order: [UInt8] = [0, 1, 2]
    /// Marker instances (their transforms place them), painted after the fill and stroke.
    var markers: [NNSVGNode] = []
    /// Hit testing (`pointer-events`, visiblePainted by default: a visible fill or stroke that is not `none`, even
    /// transparent); text by its glyphs' box.
    var hitFill = false, hitStroke = false, hitBox = false
    /// `context-fill` / `context-stroke` that is a context element's gradient or pattern (SVG 2 §13.3): `fill`/`stroke`
    /// are set once the context's content is built, the server mapped from the context element's user space into the
    /// shape's (NNSVGBuilder.resolve).
    var fillContext: NNSVGContextRef?, strokeContext: NNSVGContextRef?
}

/// A context element's paint servers, in its user space and for its bounding box (a marker's shape, a `<use>`).
final class NNSVGContextFrame { var fill: NNSVGPaint?, stroke: NNSVGPaint? }
/// The fill (`fill`) or stroke of a context frame.
struct NNSVGContextRef { let frame: NNSVGContextFrame; let fill: Bool }

/// A fill or stroke: a color (opacity folded in), a gradient or a pattern.
enum NNSVGPaint {
    case color(NNColor)
    case gradient(NNSVGGradient)
    case pattern(NNSVGPattern)

    var color: NNColor? { if case .color(let c) = self { return c }; return nil }

    /// The paint in a user space `m` maps into the paint's (a context element's paint server drawn in a shape inside it).
    func mapped(_ m: CGAffineTransform) -> NNSVGPaint {
        switch self {
        case .color: return self
        case .gradient(let g):
            let c = NNSVGGradient()
            c.radial = g.radial; c.x1 = g.x1; c.y1 = g.y1; c.x2 = g.x2; c.y2 = g.y2
            c.cx = g.cx; c.cy = g.cy; c.r = g.r; c.fx = g.fx; c.fy = g.fy; c.fr = g.fr
            c.stops = g.stops; c.spread = g.spread; c.transform = g.transform.concatenating(m)
            return .gradient(c)
        case .pattern(let p):
            let c = NNSVGPattern()
            c.tile = p.tile; c.content = p.content; c.opacity = p.opacity; c.transform = p.transform.concatenating(m)
            return .pattern(c)
        }
    }
}

final class NNSVGGradient {
    var radial = false
    /// Linear: from (x1, y1) to (x2, y2). Radial: the end circle (cx, cy, r) and the focal circle (fx, fy, fr).
    var x1: CGFloat = 0, y1: CGFloat = 0, x2: CGFloat = 1, y2: CGFloat = 0
    var cx: CGFloat = 0.5, cy: CGFloat = 0.5, r: CGFloat = 0.5, fx: CGFloat = 0.5, fy: CGFloat = 0.5, fr: CGFloat = 0
    /// Offsets 0…1, non-decreasing; colors with stop-opacity and the paint's opacity folded in.
    var stops: [(offset: CGFloat, color: NNColor)] = []
    /// `pad`, `reflect`, `repeat`.
    var spread = "pad"
    /// Gradient space → user space (gradientTransform, then the bounding box for objectBoundingBox units).
    var transform: CGAffineTransform = .identity
}

final class NNSVGPattern {
    /// One tile, in tile space (origin at its corner).
    var tile: CGRect = .zero
    /// Tile space → user space (the tile's x/y, then patternTransform).
    var transform: CGAffineTransform = .identity
    /// The tile's content, in tile space.
    var content = NNSVGNode()
    var opacity: CGFloat = 1
}

struct NNSVGClip {
    let path: CGPath
    let evenOdd: Bool
}

final class NNSVGMask {
    /// The mask region, in the masked node's user space.
    var rect: CGRect = .zero
    /// `mask-type: alpha`: the content's alpha masks (else its luminance).
    var alpha = false
    var content = NNSVGNode()
}

/// A built drawing: the root node in the outer svg's user space and how it maps into the viewport.
struct NNSVGDrawing {
    let root: NNSVGNode
    let viewBox: CGRect?
    let preserveAspectRatio: String?
    /// The outer svg's background color: an SVG image (`<img>`, a CSS background) paints it over its whole viewport, as
    /// the root element's background covers the canvas (CSS Backgrounds 3 §2.11.2); an inline svg's box paints its own.
    var background: NNColor? = nil

    /// Outer user space → a viewport of `size` (CSS px).
    func transform(into size: CGSize) -> CGAffineTransform {
        guard let viewBox else { return .identity }
        return NNSVG.viewBoxTransform(viewBox, preserveAspectRatio, into: CGRect(origin: .zero, size: size))
    }

    /// The element painted at `point` of a viewport of `size`, in a drawing built with `recordsElements`: the topmost
    /// shape whose fill (inside its outline, by its fill rule) or stroke (within its width) is there, inside its clip
    /// paths (masks and opacity do not change hit testing), text by its glyphs' box; nil over nothing. The target is the
    /// nearest node with an element: a `<use>` for the shapes of its instance.
    func element(at point: CGPoint, size: CGSize) -> NNElement? {
        func hit(_ n: NNSVGNode, _ outer: CGAffineTransform) -> (Bool, NNElement?) {
            let t = n.transform.concatenating(outer) // the node's user space → the viewport
            guard abs(t.a * t.d - t.b * t.c) > 1e-9 else { return (false, nil) }
            let p = point.applying(t.inverted())
            for c in n.clips where !c.path.contains(p, using: c.evenOdd ? .evenOdd : .winding) { return (false, nil) }
            for child in n.children.reversed() {
                let (inside, e) = hit(child, t)
                if inside { return (true, e ?? n.element) }
            }
            guard let s = n.shape else { return (false, nil) }
            if s.hitBox { return ((s.hitFill || s.hitStroke) && s.path.boundingBoxOfPath.contains(p), n.element) }
            if s.hitFill, s.path.contains(p, using: s.evenOdd ? .evenOdd : .winding) { return (true, n.element) }
            if s.hitStroke, s.lineWidth > 0,
               s.path.copy(strokingWithWidth: s.lineWidth, lineCap: s.cap, lineJoin: s.join, miterLimit: s.miterLimit).contains(p) {
                return (true, n.element)
            }
            return (false, nil)
        }
        let (inside, e) = hit(root, transform(into: size))
        return inside ? e : nil
    }
}

// MARK: - Attributes and lengths

enum NNSVG {
    enum Axis { case x, y, other }

    static func string(_ e: NNElement, _ key: String) -> String? {
        switch e.props[key] {
        case .string(let s)?: return s
        case .number(let n)?: return FlightJSON.numberString(n)
        default: return nil
        }
    }

    /// `href`, else `xlink:href` (React's `xlinkHref`).
    static func href(_ e: NNElement) -> String? { string(e, "href") ?? string(e, "xlinkHref") ?? string(e, "xlink:href") }

    /// The id a `#id` reference or a `url(#id)` paint names.
    /// A reference's URL (nil: the same document) and fragment: `url(file.svg#a)`, `#a`, `sprites.svg#a`.
    static func reference(_ text: String) -> (url: String?, id: String)? {
        guard let id = referencedID(text) else { return nil }
        var t = Substring(text.trimmingCharacters(in: .whitespaces))
        if t.hasPrefix("url(") { t = t.dropFirst(4).drop { $0 == " " || $0 == "\"" || $0 == "'" } }
        let url = t.prefix { $0 != "#" }
        return (url.isEmpty ? nil : String(url), id)
    }

    /// The fragment of an image's URL (`stack.svg#icon`): the element the file's `:target` rules match (SVG 2 §16.1.3,
    /// "SVG stacks"); none for a `data:` URL (its `#` is the picture's own text). The Kotlin twin is NNSVG.urlFragment.
    static func urlFragment(_ url: String) -> String? { url.lowercased().hasPrefix("data:") ? nil : referencedID(url) }

    static func referencedID(_ text: String) -> String? {
        var t = Substring(text.trimmingCharacters(in: .whitespaces))
        if t.hasPrefix("url(") {
            guard let close = t.firstIndex(of: ")") else { return nil }
            t = t[t.index(t.startIndex, offsetBy: 4)..<close]
            t = Substring(t.trimmingCharacters(in: CharacterSet(charactersIn: " \"'")))
        }
        guard let hash = t.firstIndex(of: "#") else { return nil }
        let raw = String(t[t.index(after: hash)...])
        let id = raw.contains("%") ? raw.removingPercentEncoding ?? raw : raw // a percent-encoded fragment (URL §4.4)
        return id.isEmpty ? nil : id
    }

    /// Numbers of a list attribute (`points`, `viewBox`, `x="1 2 3"`): whitespace and commas separate.
    static func numbers(_ text: String) -> [CGFloat] {
        var out: [CGFloat] = []
        var sc = NNSVGPath.Scanner(text)
        while let n = sc.number() { out.append(n) }
        return out
    }

    static func viewBox(_ e: NNElement) -> CGRect? {
        guard let text = string(e, "viewBox") else { return nil }
        let v = numbers(text)
        guard v.count == 4, v[2] > 0, v[3] > 0 else { return nil }
        return CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
    }

    /// A length (`10`, `10px`, `50%`, `1.5em`, `2mm`…) in user units: percentages of the viewport's width, height or
    /// normalized diagonal, ems of `fontSize`, rems of `rem` (the root font size of the svg's document: its style table's,
    /// never a process-wide value, SPEC §15; an svg file is its own document, 16). nil when it is not a length.
    static func length(_ text: String, axis: Axis, viewport: CGSize, fontSize: CGFloat, rem: CGFloat = 16) -> CGFloat? {
        let t = text.trimmingCharacters(in: .whitespaces)
        // calc() (SVG 2: geometry attributes take CSS lengths; WPT filter-region-calc-001): px and % parts (NNCSSText.length)
        if t.hasSuffix(")"), let tok = NNCSSText.tokenize(t).first?.first, let v = NNCSSText.length(tok) {
            let basis = axis == .x ? viewport.width : axis == .y ? viewport.height : sqrt((viewport.width * viewport.width + viewport.height * viewport.height) / 2)
            switch v {
            case .number(let n): return CGFloat(n)
            case .percent(let p): return CGFloat(p) / 100 * basis
            case .list(let l) where l.count == 2:
                if case .percent(let p) = l[0], case .number(let n) = l[1] { return CGFloat(p) / 100 * basis + CGFloat(n) }
                return nil
            default: return nil
            }
        }
        var sc = NNSVGPath.Scanner(t)
        guard let n = sc.number() else { return nil }
        let unit = String(decoding: sc.s[sc.i...], as: UTF8.self).lowercased()
        switch unit {
        case "", "px": return n
        case "%":
            switch axis {
            case .x: return n / 100 * viewport.width
            case .y: return n / 100 * viewport.height
            case .other: return n / 100 * sqrt((viewport.width * viewport.width + viewport.height * viewport.height) / 2)
            }
        case "em": return n * fontSize
        case "ex": return n * fontSize / 2
        case "rem": return n * rem
        case "pt": return n * 4 / 3
        case "pc": return n * 16
        case "in": return n * 96
        case "cm": return n * 96 / 2.54
        case "mm": return n * 96 / 25.4
        case "q": return n * 96 / 101.6
        default: return nil
        }
    }

    /// A computed length (`stroke-width`, `stroke-dashoffset`, geometry properties): px, or a percentage of the
    /// viewport's width, height or diagonal (`axis`).
    static func length(_ v: NNStyleValue, axis: Axis = .other, viewport: CGSize, fontSize: CGFloat, rem: CGFloat = 16) -> CGFloat? {
        switch v {
        case .number(let n): return CGFloat(n)
        case .percent(let p): return length("\(p)%", axis: axis, viewport: viewport, fontSize: fontSize, rem: rem)
        case .em(let n): return CGFloat(n) * fontSize
        case .keyword(let k): return length(k, axis: axis, viewport: viewport, fontSize: fontSize, rem: rem)
        default: return nil
        }
    }

    /// A coordinate in objectBoundingBox space: `0.5`, `50%`, or an absolute length as its px number (`1in` is 96).
    static func boxFraction(_ text: String) -> CGFloat? {
        let t = text.trimmingCharacters(in: .whitespaces)
        if t.hasSuffix("%") { return fraction(t) }
        return length(t, axis: .other, viewport: .zero, fontSize: 16) ?? fraction(t)
    }

    /// A fraction of the bounding box (`objectBoundingBox` units): `0.5` or `50%`.
    /// An opacity property's value: a number, or a percentage (`50%`, as a file's style attribute and sheets leave it).
    static func opacity(_ v: NNStyleValue) -> Double { if case .percent(let p) = v { return p / 100 }; return v.number ?? 1 }

    /// An SVG document's URL (a `data:image/svg+xml` URI, a .svg file): `<image>` and feImage draw its content.
    static func isSVGSource(_ url: String) -> Bool {
        let lower = url.lowercased()
        return lower.hasPrefix("data:image/svg") || (!lower.hasPrefix("data:") && lower.split(separator: "#").first?.split(separator: "?").first?.hasSuffix(".svg") == true)
    }

    static func fraction(_ text: String) -> CGFloat? {
        let t = text.trimmingCharacters(in: .whitespaces)
        if t.hasSuffix("%") { return Double(t.dropLast()).map { CGFloat($0) / 100 } }
        var sc = NNSVGPath.Scanner(t)
        return sc.number()
    }

    /// An `<angle>` in radians: a number (degrees) or deg, rad, grad, turn; nil when it is none (an orient attribute).
    static func angle(_ text: String) -> CGFloat? {
        let t = text.trimmingCharacters(in: .whitespaces).lowercased()
        for (unit, k) in [("deg", CGFloat.pi / 180), ("grad", .pi / 200), ("rad", 1), ("turn", 2 * .pi)] where t.hasSuffix(unit) {
            return Double(t.dropLast(unit.count)).map { CGFloat($0) * k }
        }
        return Double(t).map { CGFloat($0) * .pi / 180 }
    }

    /// The conditional processing attributes (SVG 2 §5.8.4): an empty `requiredExtensions` or `systemLanguage` is false,
    /// and so is an extension other than the XHTML and MathML namespaces (Chrome's); a language list is not matched.
    static func conditionsHold(_ e: NNElement) -> Bool {
        if let x = string(e, "requiredExtensions") {
            let list = x.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" })
            if list.isEmpty || !list.allSatisfy({ $0 == "http://www.w3.org/1999/xhtml" || $0 == "http://www.w3.org/1998/Math/MathML" }) { return false }
        }
        if let l = string(e, "systemLanguage"), l.trimmingCharacters(in: .whitespaces).isEmpty { return false }
        return true
    }

    /// An SVG `transform` list (`translate(10 10) scale(1.5) rotate(45 12 12) matrix(…) skewX(…)`, commas or spaces) as
    /// one transform: the functions apply right to left to a point, as nested coordinate systems. The attribute's own
    /// grammar (CSS Transforms 1 §7.1, SVG 1.1's transform list): numbers only, each function's argument count; a value
    /// that does not parse (`rotate(90 30%)`, `matrix(… 100mm)`, `translate(10px)`) is no transform at all, as Chrome.
    static func transform(_ text: String) -> CGAffineTransform {
        let u = Array(text.utf8)
        var i = 0
        func space() { while i < u.count, u[i] == 32 || u[i] == 9 || u[i] == 10 || u[i] == 13 || u[i] == 12 { i += 1 } }
        func digits() -> Bool { let s = i; while i < u.count, u[i] >= 48, u[i] <= 57 { i += 1 }; return i > s }
        func number() -> CGFloat? { // sign? (digits ('.' digits?)? | '.' digits) exponent?
            let s = i
            if i < u.count, u[i] == 43 || u[i] == 45 { i += 1 }
            var any = digits()
            if i < u.count, u[i] == 46 { i += 1; any = digits() || any }
            guard any else { return nil }
            if i < u.count, u[i] == 101 || u[i] == 69 {
                let e = i
                i += 1
                if i < u.count, u[i] == 43 || u[i] == 45 { i += 1 }
                if !digits() { i = e }
            }
            return Double(String(decoding: u[s..<i], as: UTF8.self)).map { CGFloat($0) }
        }
        let rad = { (deg: CGFloat) in deg * .pi / 180 }
        var out = CGAffineTransform.identity
        space()
        while i < u.count {
            let s = i
            while i < u.count, (u[i] | 32) >= 97, (u[i] | 32) <= 122 { i += 1 }
            let name = String(decoding: u[s..<i], as: UTF8.self).lowercased()
            space()
            guard i < u.count, u[i] == 40 else { return .identity }
            i += 1
            var n: [CGFloat] = []
            space()
            while i < u.count, u[i] != 41 {
                if !n.isEmpty, u[i] == 44 { i += 1; space() } // comma-wsp between arguments
                guard let v = number() else { return .identity }
                n.append(v)
                space()
            }
            guard i < u.count else { return .identity } // no `)`
            i += 1
            let f: CGAffineTransform
            switch (name, n.count) {
            case ("translate", 1), ("translate", 2): f = CGAffineTransform(translationX: n[0], y: n.count > 1 ? n[1] : 0)
            case ("scale", 1), ("scale", 2): f = CGAffineTransform(scaleX: n[0], y: n.count > 1 ? n[1] : n[0])
            case ("rotate", 1): f = CGAffineTransform(rotationAngle: rad(n[0]))
            case ("rotate", 3): // about (cx, cy): translate(c) rotate(a) translate(-c)
                f = CGAffineTransform(translationX: -n[1], y: -n[2]).concatenating(CGAffineTransform(rotationAngle: rad(n[0])))
                    .concatenating(CGAffineTransform(translationX: n[1], y: n[2]))
            case ("skewx", 1): f = CGAffineTransform(a: 1, b: 0, c: tan(rad(n[0])), d: 1, tx: 0, ty: 0)
            case ("skewy", 1): f = CGAffineTransform(a: 1, b: tan(rad(n[0])), c: 0, d: 1, tx: 0, ty: 0)
            case ("matrix", 6): f = CGAffineTransform(a: n[0], b: n[1], c: n[2], d: n[3], tx: n[4], ty: n[5])
            default: return .identity
            }
            out = f.concatenating(out) // `A B`: B applies first
            space()
            if i < u.count, u[i] == 44 { i += 1; space(); guard i < u.count else { return .identity } } // comma-wsp between functions
        }
        return out
    }

    /// `viewBox` + `preserveAspectRatio` (`xMidYMid meet` by default, `none`, `xMinYMax slice`…) into a viewport.
    static func viewBoxTransform(_ vb: CGRect, _ par: String?, into vp: CGRect) -> CGAffineTransform {
        guard vb.width > 0, vb.height > 0 else { return .identity }
        let words = (par ?? "").split(separator: " ").map { $0.lowercased() }.filter { $0 != "defer" }
        let align = words.first ?? "xmidymid"
        var sx = vp.width / vb.width, sy = vp.height / vb.height
        var tx = vp.minX - vb.minX * sx, ty = vp.minY - vb.minY * sy
        if align != "none" {
            let s = words.count > 1 && words[1] == "slice" ? max(sx, sy) : min(sx, sy)
            sx = s; sy = s
            tx = vp.minX - vb.minX * s
            ty = vp.minY - vb.minY * s
            if align.hasPrefix("xmid") { tx += (vp.width - vb.width * s) / 2 } else if align.hasPrefix("xmax") { tx += vp.width - vb.width * s }
            if align.hasSuffix("ymid") { ty += (vp.height - vb.height * s) / 2 } else if align.hasSuffix("ymax") { ty += vp.height - vb.height * s }
        }
        return CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: tx, ty: ty)
    }

    /// Size of an outer svg as Chrome sizes one whose CSS width or height is auto (a replaced element): its width/height
    /// attributes (absolute lengths), the viewBox's ratio for a missing one, else 300 × 150; a viewBox alone fills the
    /// available width. `exactWidth`: the CSS width is definite (`available`): the height follows from the ratio.
    /// `height`: the CSS height is definite: the width follows from the ratio (`h-8 w-auto` logos). `rem`: `length`'s.
    /// A standalone SVG's natural dimensions (SVG 2 §8.2, CSS Images 3 §4.1): absolute `width` / `height` attributes (not
    /// percentages), the ratio of both, else the viewBox's (one side may be 0: a degenerate ratio, drawn as nothing).
    static func natural(_ el: NNElement, rem: CGFloat = 16) -> NNNaturalSize {
        let font = CGFloat(el.style?.fontSize ?? 16)
        func attr(_ k: String) -> CGFloat? {
            guard let t = string(el, k), !t.hasSuffix("%") else { return nil }
            return length(t, axis: .other, viewport: .zero, fontSize: font, rem: rem).map { max($0, 0) }
        }
        let w = attr("width"), h = attr("height")
        var ratio: CGSize?
        if let w, let h, w > 0 || h > 0 { ratio = CGSize(width: w, height: h) }
        else if let text = string(el, "viewBox") {
            let v = numbers(text)
            if v.count == 4, v[2] >= 0, v[3] >= 0, v[2] > 0 || v[3] > 0 { ratio = CGSize(width: v[2], height: v[3]) }
        }
        return NNNaturalSize(width: w, height: h, ratio: ratio)
    }

    static func intrinsicSize(_ el: NNElement, available: CGFloat, exactWidth: Bool = false, height: CGFloat? = nil, rem: CGFloat = 16) -> CGSize {
        let font = CGFloat(el.style?.fontSize ?? 16)
        func attr(_ k: String) -> CGFloat? {
            guard let t = string(el, k), !t.hasSuffix("%") else { return nil }
            return length(t, axis: .other, viewport: .zero, fontSize: font, rem: rem)
        }
        let vb = viewBox(el)
        var (aw, ah) = (attr("width"), attr("height"))
        // one side 0 with a viewBox: a degenerate ratio, the viewBox's is taken (WPT svg-intrinsic-size-007, Chrome: 100 × 100
        // for width="100" height="0"); both 0 stay 0 × 0 (a sprite sheet's hidden svg)
        if vb != nil, (aw == 0) != (ah == 0) { if aw == 0 { aw = nil } else { ah = nil } }
        // the ratio: CSS `aspect-ratio` (it replaces the natural one, CSS Sizing 4 §5.1: WPT replaced-element-008's
        // 1/1 over a 5:1 viewBox), else the viewBox's, else the attributes'
        let css = el.style?[.aspectRatio].number.flatMap { $0 > 0 ? CGFloat($0) : nil }
        // (a 0 side without a viewBox is no ratio: CSS Images 3 §5.1's degenerate ratio; `width="0" height="100"` is 100
        // tall at any width, its min-content height 100: WPT svg-no-ar-min-height-min-content)
        let ratio = css ?? vb.map { $0.width / $0.height } ?? aw.flatMap { w in ah.flatMap { $0 > 0 && w > 0 ? w / $0 : nil } }
        if let height { return CGSize(width: ratio.map { height * $0 } ?? aw ?? 300, height: height) }
        if exactWidth { return CGSize(width: available, height: ratio.map { available / $0 } ?? ah ?? 150) }
        switch (aw, ah) {
        case let (w?, h?): return CGSize(width: w, height: h)
        case let (w?, nil): return CGSize(width: w, height: ratio.map { w / $0 } ?? 150)
        case let (nil, h?): return CGSize(width: ratio.map { h * $0 } ?? 300, height: h)
        default:
            guard let ratio else { return CGSize(width: 300, height: 150) }
            let w = available.isFinite && available < 1e7 ? available : 300
            return CGSize(width: w, height: w / ratio)
        }
    }
}

// MARK: - Files

/// An SVG file (`<img src="x.svg">`, CSS backgrounds later) as elements and their computed styles: a small XML reader
/// (elements, attributes, text, CDATA, character references; comments, processing instructions and the doctype
/// skipped), attribute names as React names them (`stroke-width` → `strokeWidth`, `class` → `className`, `xlink:href` →
/// `xlinkHref`), and the cascade from the file's own `<style>` sheets, presentation attributes and `style` attributes.
final class NNSVGFile {
    let root: NNElement
    /// Where it was read from (resolved), for the references it makes to other files.
    var source: String?
    let sheet: NNSVGSheet
    private let table: NNStyleTable?
    private let env: NNStyleEnv
    private var styles: [ObjectIdentifier: NNComputedStyle] = [:]
    /// The fragment of the URL it was referenced by (`sprites.svg#rect`): the element `:target` matches (Selectors 4
    /// §11.2; a file whose sheet has no `:target` rule is styled once for every fragment: `targeting`).
    let target: String?
    private var targeted: [String: NNSVGFile] = [:]

    convenience init?(_ text: String, table: NNStyleTable?, env: NNStyleEnv) {
        guard let root = NNSVGXML.parse(text) else { return nil }
        self.init(root: root, table: table, env: env)
    }

    /// `root`: elements from NNSVGXML.parse (which may run off the main thread; styles are computed here, on main).
    init(root: NNElement, table: NNStyleTable?, env: NNStyleEnv, sheet given: NNSVGSheet? = nil, target: String? = nil) {
        self.root = root
        self.table = table
        self.env = env
        self.target = target
        if let given { sheet = given } else {
            var css = ""
            func collect(_ e: NNElement) {
                if e.tag == "style" { css += e.children.compactMap(\.text).joined() + "\n" }
                e.children.forEach(collect)
            }
            collect(root)
            sheet = NNSVGSheet(css)
        }
        let sheet = sheet
        func walk(_ e: NNElement, _ parent: NNComputedStyle?) {
            guard !e.isText else { return }
            let s = Self.style(e, parent: parent, sheet: sheet, table: table, env: env, target: target)
            styles[ObjectIdentifier(e)] = s
            for c in e.children { walk(c, s) }
        }
        walk(root, nil)
    }

    /// An element's style under another parent (the instance of a `<use>`).
    func restyle(_ e: NNElement, parent: NNComputedStyle?) -> NNComputedStyle? {
        Self.style(e, parent: parent, sheet: sheet, table: table, env: env, target: target)
    }

    /// The file as referenced with the fragment `id`: itself, unless its sheet has `:target` rules and `id` is not its
    /// target; then a copy styled with `id` as the target (the same elements, cached per fragment).
    func targeting(_ id: String) -> NNSVGFile {
        guard sheet.usesTarget, id != target else { return self }
        if let hit = targeted[id] { return hit }
        let f = NNSVGFile(root: root, table: table, env: env, sheet: sheet, target: id)
        f.source = source
        targeted[id] = f
        return f
    }

    func style(_ e: NNElement) -> NNComputedStyle? { styles[ObjectIdentifier(e)] }

    /// The fonts the file's text is drawn with: `base` (the document's, nil outside one) with the file's own
    /// `@font-face` faces (NNSVGSheet.fontFaces); `base` itself for a file without any.
    func fonts(_ base: NNFonts?) -> NNFonts? {
        guard !sheet.fontFaces.isEmpty else { return base }
        if let own, own.base === base { return own.fonts }
        let fonts = (base ?? NNFonts(registry: NNFontRegistry(families: [:], resolve: { _ in nil }))).adding(sheet.fontFaces)
        own = (base, fonts)
        return fonts
    }
    private var own: (base: NNFonts?, fonts: NNFonts)?

    /// The element with `id` (the first in document order), for references from other documents.
    func element(id: String) -> NNElement? {
        if ids == nil {
            var map: [String: NNElement] = [:]
            func walk(_ e: NNElement) {
                if let id = NNSVG.string(e, "id"), map[id] == nil { map[id] = e }
                e.children.forEach(walk)
            }
            walk(root)
            ids = map
        }
        return ids?[id]
    }
    private var ids: [String: NNElement]?

    /// An element's style under `parent`: its presentation attributes, the sheet's matching rules, its style attribute.
    static func style(_ e: NNElement, parent: NNComputedStyle?, sheet: NNSVGSheet, table: NNStyleTable?, env: NNStyleEnv, target: String? = nil) -> NNComputedStyle {
        var raw: [String: Any] = [:]
        for (k, v) in e.props { if let s = v.string { raw[k] = s } }
        var fonts = table?.fonts ?? [:]
        if !sheet.fontFaces.isEmpty { fonts.merge(sheet.fontFaces) { $1 } } // the file's own faces: their names resolve
        var presentation = NNInlineStyle.presentation(raw, tag: e.tag, fonts: fonts)
        // a nested svg: and the UA's `svg:not(:root) { overflow: hidden }` (SVG 2 §5.1; a document's from its UA sheet)
        if e.tag == "svg", let p = e.parent, p.tag != "foreignObject" { presentation.insert(contentsOf: [NNInlineStyle.svgOrigin] + NNInlineStyle.markerOverflow, at: 0) }
        let rules = sheet.decls(for: e, fonts: fonts, target: target)
        var inline = rules.normal
        if let style = NNSVG.string(e, "style") { inline += NNSVGSheet.decls(style, fonts: fonts) }
        inline += rules.important
        guard let table = table ?? NNSVGSheet.table else { return parent ?? .initial }
        return NNStyleResolver.compute(NNRuleSet(entries: [], dependency: [], unknownClasses: []), inline: inline, presentation: presentation,
                                       table: table, env: env, node: e, parent: parent, rootVars: false)
    }
}

/// The few CSS rules an SVG file's `<style>` holds (Illustrator's `.cls-1{fill:#231f20}`): compound selectors of a
/// type, `#id`, `.class`es or `*` and `:target`, with descendant and child combinators; `!important`; at-rules skipped.
struct NNSVGSheet {
    private struct Compound { var tag: String?; var id: String?; var classes: [String]; var target = false }
    private struct Rule {
        let parts: [(Compound, child: Bool)] // subject last; `child`: joined to the previous part by `>`
        let specificity: Int
        let order: Int
        let decls: [(String, String, important: Bool)]
    }
    private var rules: [Rule] = []
    /// The file's own `@font-face` faces by family (CSS Fonts 4 §4: an SVG document's style sheets are its own; an
    /// exported drawing embeds its font as a base64 `data:` URL): the first such `src` of each rule; weight and style
    /// descriptors; other sources and descriptors are not read. The Kotlin twin is NNSVGSheet.fontFaces.
    private(set) var fontFaces: [String: [NNFontFace]] = [:]
    /// Whether a rule has `:target`: the file's styles then depend on the fragment it is referenced by.
    private(set) var usesTarget = false

    /// A table for files outside any document (no app styles): which properties inherit.
    static let table: NNStyleTable? = {
        let inherited = ["color", "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textAlign",
                         "visibility", "fill", "stroke", "fillOpacity", "fillRule", "strokeOpacity", "strokeWidth", "strokeLinecap",
                         "strokeLinejoin", "strokeMiterlimit", "strokeDasharray", "strokeDashoffset", "clipRule", "markerStart",
                         "markerMid", "markerEnd", "textAnchor", "dominantBaseline", "paintOrder", "colorInterpolationFilters", "direction", "textShadow"]
        // a file is its own document: its rem is its root's initial font size
        let json = try? JSONSerialization.data(withJSONObject: ["v": 1, "rem": 16, "inherited": inherited] as [String: Any])
        return json.flatMap { try? NNStyleTable(json: $0) }
    }()

    init(_ css: String) {
        guard !css.isEmpty else { return }
        var text = css
        while let open = text.range(of: "/*") { // comments
            let close = text.range(of: "*/", range: open.upperBound..<text.endIndex)?.upperBound ?? text.endIndex
            text.removeSubrange(open.lowerBound..<close)
        }
        var rest = Substring(text)
        var order = 0
        while let open = rest.firstIndex(of: "{") {
            let selector = rest[..<open].trimmingCharacters(in: .whitespacesAndNewlines)
            // the block, nested braces included (at-rules)
            var depth = 0, end = open
            for i in rest[open...].indices {
                if rest[i] == "{" { depth += 1 } else if rest[i] == "}" { depth -= 1; if depth == 0 { end = i; break } }
            }
            if end == open { break }
            let body = rest[rest.index(after: open)..<end]
            rest = rest[rest.index(after: end)...]
            if selector.lowercased() == "@font-face" { Self.fontFace(String(body), into: &fontFaces); continue }
            guard !selector.hasPrefix("@") else { continue }
            let decls = Self.declarations(String(body))
            for sel in selector.split(separator: ",") {
                guard let parts = Self.parse(sel.trimmingCharacters(in: .whitespacesAndNewlines)) else { continue }
                let spec = parts.reduce(0) { $0 + ($1.0.id != nil ? 10000 : 0) + ($1.0.classes.count + ($1.0.target ? 1 : 0)) * 100 + ($1.0.tag != nil ? 1 : 0) }
                if parts.contains(where: \.0.target) { usesTarget = true }
                rules.append(Rule(parts: parts, specificity: spec, order: order, decls: decls))
                order += 1
            }
        }
    }

    private static func fontFace(_ body: String, into faces: inout [String: [NNFontFace]]) {
        var family: String?, src: String?, weight: ClosedRange<Double> = 400...400, italic = false
        // `src` before `;` splitting: a data URL holds no `;` after its `base64,` but its header does
        var rest = body[...]
        if let at = rest.range(of: "url(", options: .caseInsensitive), let close = rest[at.upperBound...].firstIndex(of: ")") {
            let url = rest[at.upperBound..<close].trimmingCharacters(in: CharacterSet(charactersIn: "\"' \n\t"))
            if url.lowercased().hasPrefix("data:") { src = url }
            rest = rest[..<at.lowerBound] + rest[close...]
        }
        for (name, value, _) in declarations(String(rest)) {
            switch name {
            case "font-family": family = value.trimmingCharacters(in: CharacterSet(charactersIn: "\"' "))
            case "font-style": italic = value.lowercased().hasPrefix("italic") || value.lowercased().hasPrefix("oblique")
            case "font-weight":
                let w = value.lowercased().split(whereSeparator: \.isWhitespace).map { $0 == "bold" ? 700 : $0 == "normal" ? 400 : Double($0) ?? 400 }
                if let lo = w.first { weight = lo...max(lo, w.last ?? lo) }
            default: break
            }
        }
        guard let family, !family.isEmpty, let src else { return }
        faces[family, default: []].append(NNFontFace(weight: weight, italic: italic, files: [src]))
    }

    private static func declarations(_ body: String) -> [(String, String, important: Bool)] {
        body.split(separator: ";").compactMap { d in
            guard let colon = d.firstIndex(of: ":") else { return nil }
            let name = d[..<colon].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            var value = d[d.index(after: colon)...].trimmingCharacters(in: .whitespacesAndNewlines)
            let important = value.lowercased().hasSuffix("!important")
            if important { value = String(value.dropLast(10)).trimmingCharacters(in: .whitespaces) }
            return name.isEmpty || value.isEmpty ? nil : (name, value, important)
        }
    }

    private static func parse(_ selector: String) -> [(Compound, child: Bool)]? {
        var out: [(Compound, child: Bool)] = []
        var child = false
        for token in selector.replacingOccurrences(of: ">", with: " > ").split(whereSeparator: \.isWhitespace) {
            if token == ">" { child = true; continue }
            var c = Compound(tag: nil, id: nil, classes: [])
            var token = token
            while token.lowercased().hasSuffix(":target") { c.target = true; token = token.dropLast(7) } // the only pseudo-class read
            if token.isEmpty { out.append((c, child)); child = false; continue }
            var i = token.startIndex
            func word() -> String {
                let start = i
                while i < token.endIndex, token[i] != ".", token[i] != "#" { i = token.index(after: i) }
                return String(token[start..<i])
            }
            if token[i] != "." && token[i] != "#" { let t = word(); if t != "*" { c.tag = t } }
            while i < token.endIndex {
                let mark = token[i]
                i = token.index(after: i)
                let w = word()
                guard !w.isEmpty else { return nil }
                if mark == "." { c.classes.append(w) } else { c.id = w }
            }
            if c.tag?.contains(where: { "[]:()".contains($0) }) == true || c.classes.contains(where: { $0.contains(where: { "[]:()".contains($0) }) }) {
                return nil // attribute selectors, pseudo-classes: not supported
            }
            out.append((c, child))
            child = false
        }
        return out.isEmpty ? nil : out
    }

    private static func matches(_ c: Compound, _ e: NNElement, _ target: String?) -> Bool {
        if c.target, target == nil || NNSVG.string(e, "id") != target { return false }
        if let t = c.tag, t != e.tag { return false }
        if let id = c.id, NNSVG.string(e, "id") != id { return false }
        if !c.classes.isEmpty {
            let mine = (NNSVG.string(e, "className") ?? "").split(whereSeparator: \.isWhitespace)
            if !c.classes.allSatisfy({ mine.contains(Substring($0)) }) { return false }
        }
        return true
    }

    private static func matches(_ parts: ArraySlice<(Compound, child: Bool)>, _ e: NNElement, _ target: String?) -> Bool {
        guard let last = parts.last, matches(last.0, e, target) else { return false }
        let rest = parts.dropLast()
        guard !rest.isEmpty else { return true }
        var p = e.parent
        while let cur = p {
            if matches(rest, cur, target) { return true }
            if last.child { return false }
            p = cur.parent
        }
        return false
    }

    /// The declarations of the rules matching `e`, in cascade order; `!important` ones apart (they beat `style`).
    func decls(for e: NNElement, fonts: [String: [NNFontFace]], target: String? = nil) -> (normal: [NNDecl], important: [NNDecl]) {
        guard !rules.isEmpty else { return ([], []) }
        let hits = rules.filter { Self.matches($0.parts[...], e, target) }.sorted { ($0.specificity, $0.order) < ($1.specificity, $1.order) }
        var out: [NNDecl] = [], important: [NNDecl] = []
        for r in hits {
            for (name, value, imp) in r.decls {
                let d = NNInlineStyle.decls(key: NNCSSText.camel(name), raw: value, fonts: fonts)
                if imp { important += d } else { out += d }
            }
        }
        return (out, important)
    }

    /// A `style` attribute's declarations.
    static func decls(_ style: String, fonts: [String: [NNFontFace]]) -> [NNDecl] {
        declarations(style).flatMap { NNInlineStyle.decls(key: NNCSSText.camel($0.0), raw: $0.1, fonts: fonts) }
    }
}

/// A lenient XML reader for SVG files: returns the root `<svg>` element.
enum NNSVGXML {
    /// `anyRoot`: the document element whatever its name (a resource a `<use>` names: SVG 2 §5.6.3 takes the element
    /// by its id in any XML document); else only an `<svg>` root (pictures).
    static func parse(_ text: String) -> NNElement? { parse(text, anyRoot: false) }

    static func parse(_ text: String, anyRoot: Bool) -> NNElement? {
        let s = Array(text.utf8)
        var i = 0
        let root = NNElement(id: 0, tag: "#document", props: [:], text: nil)
        var stack = [root]
        func starts(_ p: String) -> Bool {
            let u = Array(p.utf8)
            guard i + u.count <= s.count else { return false }
            for k in 0..<u.count where s[i + k] != u[k] { return false }
            return true
        }
        func skip(past p: String) {
            let u = Array(p.utf8)
            while i < s.count {
                if s[i] == u[0], starts(p) { i += u.count; return }
                i += 1
            }
        }
        func isSpace(_ c: UInt8) -> Bool { c == 32 || c == 9 || c == 10 || c == 13 }
        func name() -> String {
            let st = i
            while i < s.count, !isSpace(s[i]), s[i] != 62, s[i] != 47, s[i] != 61 { i += 1 } // > / =
            return String(decoding: s[st..<i], as: UTF8.self)
        }
        func append(_ e: NNElement) {
            let parent = stack[stack.count - 1]
            parent.children.append(e)
            e.parent = parent
        }
        while i < s.count {
            if s[i] != 60 { // text
                let st = i
                while i < s.count, s[i] != 60 { i += 1 }
                if stack.count > 1 { append(NNElement(id: 0, tag: NNElement.textTag, props: [:], text: decode(String(decoding: s[st..<i], as: UTF8.self)))) }
                continue
            }
            if starts("<!--") { skip(past: "-->"); continue }
            if starts("<![CDATA[") {
                i += 9
                let st = i
                skip(past: "]]>")
                if stack.count > 1 { append(NNElement(id: 0, tag: NNElement.textTag, props: [:], text: String(decoding: s[st..<max(st, i - 3)], as: UTF8.self))) }
                continue
            }
            if starts("<?") { skip(past: "?>"); continue }
            if starts("<!") { // doctype, with an internal subset
                var depth = 0
                while i < s.count {
                    if s[i] == 91 { depth += 1 } else if s[i] == 93 { depth -= 1 } else if s[i] == 62, depth <= 0 { i += 1; break }
                    i += 1
                }
                continue
            }
            if i + 1 < s.count, s[i + 1] == 47 { // end tag
                i += 2
                let n = local(name())
                skip(past: ">")
                if let k = stack.lastIndex(where: { $0.tag == n }), k > 0 { stack.removeSubrange(k...) }
                continue
            }
            i += 1
            let tag = local(name())
            var props: NNObject = [:]
            var selfClosing = false
            while i < s.count {
                while i < s.count, isSpace(s[i]) { i += 1 }
                guard i < s.count else { break }
                if s[i] == 62 { i += 1; break }
                if s[i] == 47 { selfClosing = true; i += 1; continue }
                let key = name()
                while i < s.count, isSpace(s[i]) { i += 1 }
                guard i < s.count, s[i] == 61 else { if key.isEmpty { i += 1 }; continue } // `=`
                i += 1
                while i < s.count, isSpace(s[i]) { i += 1 }
                guard i < s.count else { break }
                let quote = s[i]
                var value = ""
                if quote == 34 || quote == 39 {
                    i += 1
                    let st = i
                    while i < s.count, s[i] != quote { i += 1 }
                    value = decode(String(decoding: s[st..<min(i, s.count)], as: UTF8.self))
                    i += 1
                } else {
                    value = name()
                }
                if let k = attribute(key) { props[k] = .string(value) }
            }
            let el = NNElement(id: 0, tag: tag, props: props, text: nil)
            append(el)
            if !selfClosing { stack.append(el) }
        }
        return root.children.first { !$0.isText && (anyRoot || $0.tag == "svg") }.map { svg in svg.parent = nil; return svg }
    }

    /// `svg:path` → `path`.
    private static func local(_ n: String) -> String {
        guard let colon = n.lastIndex(of: ":") else { return n }
        return String(n[n.index(after: colon)...])
    }

    /// Attribute names as React props: `class` → `className`, `xlink:href` → `xlinkHref`, `stroke-width` → `strokeWidth`.
    private static func attribute(_ n: String) -> String? {
        switch n {
        case "": return nil
        case "class": return "className"
        case "xlink:href": return "xlinkHref"
        case "xml:space": return "xmlSpace"
        default:
            if n.hasPrefix("xmlns") || n.contains(":") { return n.hasPrefix("xmlns") ? nil : n }
            return n.contains("-") && !n.hasPrefix("data-") && !n.hasPrefix("aria-") ? NNCSSText.camel(n) : n
        }
    }

    /// Character references: the five XML entities and numeric ones.
    static func decode(_ t: String) -> String {
        guard t.contains("&") else { return t }
        var out = "", rest = Substring(t)
        while let amp = rest.firstIndex(of: "&") {
            out += rest[..<amp]
            guard let semi = rest[amp...].firstIndex(of: ";"), rest.distance(from: amp, to: semi) <= 10 else {
                out += "&"; rest = rest[rest.index(after: amp)...]; continue
            }
            let ent = rest[rest.index(after: amp)..<semi]
            switch ent {
            case "lt": out += "<"
            case "gt": out += ">"
            case "amp": out += "&"
            case "quot": out += "\""
            case "apos": out += "'"
            default:
                if ent.hasPrefix("#x") || ent.hasPrefix("#X"), let v = UInt32(ent.dropFirst(2), radix: 16), let u = Unicode.Scalar(v) { out.unicodeScalars.append(u) }
                else if ent.hasPrefix("#"), let v = UInt32(ent.dropFirst()), let u = Unicode.Scalar(v) { out.unicodeScalars.append(u) }
                else { out += "&" + ent + ";" }
            }
            rest = rest[rest.index(after: semi)...]
        }
        return out + rest
    }
}

// MARK: - Building

/// Builds the drawing of an svg element tree. `style` gives an element's computed style (the document's, or a file's);
/// `restyle` computes one under another parent (the instance of a `<use>`, which inherits from the `use` element), given
/// the root of the instance it is in (selectors match in the instance's tree: SVG 2 §5.6, NNInstanceStyleNode).
final class NNSVGBuilder {
    private let root: NNElement
    private let documentStyle: (NNElement) -> NNComputedStyle?
    private let documentRestyle: (NNElement, NNComputedStyle?, NNElement?) -> NNComputedStyle?
    /// Other files (`sprites.svg#a`, SVG 2 §5.6.3): the file at a URL as written, relative to the file whose element
    /// references it (nil: the page); nil while it loads (the caller draws again when it is there).
    private let lookupFile: ((String, NNSVGFile?) -> NNSVGFile?)?
    /// Pictures (feImage of a PNG or JPEG URL or `data:` URI), loaded like `lookupFile`'s files.
    private let lookupImage: ((String, NNSVGFile?) -> CGImage?)?
    /// A CSS image's source (`mask-image: url(…)` on SVG content), resolved and read like `lookupFile`'s files: the key
    /// of NNBackgroundImage's store, nil while it loads.
    private let lookupSource: ((String, NNSVGFile?) -> String?)?
    /// The files whose elements this drawing uses, by their roots.
    private var files: [ObjectIdentifier: NNSVGFile] = [:]
    /// The roots of the `<use>` instances being built, innermost last.
    private var instances: [NNElement] = []
    private let fonts: NNFonts?
    /// The root font size of the svg's document (`NNSVG.length`).
    private let rem: CGFloat
    /// Elements by id outside the svg (another svg's `<defs>`, a sprite sheet).
    private let lookupOutside: ((String) -> NNElement?)?
    private var ids: [String: NNElement]?
    private var viewport = CGSize(width: 300, height: 150)
    private var depth = 0
    /// Elements being instantiated (use, pattern, marker, mask, clipPath references): no cycles.
    private var active: Set<ObjectIdentifier> = []
    /// Nodes keep the elements they were built from (hit testing: NNSVGDrawing.element(at:size:)).
    var recordsElements = false
    /// The context element's fill and stroke (SVG 2 §13.2.2: the shape a marker is on, the `<use>` an instance is in),
    /// for `context-fill` / `context-stroke`. A context paint that is `currentcolor` (`fillCurrent`/`strokeCurrent`: its
    /// fill-/stroke-opacity) is the computed keyword: the color of the element that paints with it (as Chrome).
    /// A paint server (`fillRef`/`strokeRef`: the context's own, or an outer context's it forwards) is set on each shape
    /// that takes it once the context's content is built (`resolve`).
    private var contextPaint: ContextPaint?
    private struct ContextPaint {
        var fill: NNSVGPaint?, stroke: NNSVGPaint?, fillCurrent: Double?, strokeCurrent: Double?
        var fillRef: NNSVGContextRef?, strokeRef: NNSVGContextRef?
    }

    private func context(_ fill: NNSVGPaint?, _ stroke: NNSVGPaint?, _ s: NNComputedStyle,
                         fillRef: NNSVGContextRef?, strokeRef: NNSVGContextRef?) -> ContextPaint {
        func current(_ v: NNStyleValue, _ o: NNProp) -> Double? { v.keyword?.lowercased() == "currentcolor" ? NNSVG.opacity(s[o]) : nil }
        return ContextPaint(fill: fill, stroke: stroke, fillCurrent: current(s[.fill], .fillOpacity), strokeCurrent: current(s[.stroke], .strokeOpacity),
                            fillRef: fillRef, strokeRef: strokeRef)
    }

    /// The context paint server `v` (context-fill / context-stroke) takes, if it is one.
    private func contextRef(_ v: NNStyleValue) -> NNSVGContextRef? {
        switch v.keyword?.lowercased() {
        case "context-fill": return contextPaint?.fillRef
        case "context-stroke": return contextPaint?.strokeRef
        default: return nil
        }
    }

    /// Sets the fill and stroke of the shapes under `nodes` that paint with `frame`'s servers, each mapped from the
    /// context element's user space into the shape's (`m`: the nodes' parent space → the context's; markers included).
    private func resolve(_ frame: NNSVGContextFrame, _ nodes: [NNSVGNode], _ m: CGAffineTransform) {
        for n in nodes {
            let t = n.transform.concatenating(m)
            if var shape = n.shape {
                let inv = t.inverted()
                if let r = shape.fillContext, r.frame === frame { shape.fill = (r.fill ? frame.fill : frame.stroke)?.mapped(inv) }
                if let r = shape.strokeContext, r.frame === frame, shape.lineWidth > 0 { shape.stroke = (r.fill ? frame.fill : frame.stroke)?.mapped(inv) }
                resolve(frame, shape.markers, t)
                n.shape = shape
            }
            resolve(frame, n.children, t)
        }
    }

    init(root: NNElement, fonts: NNFonts?, rem: CGFloat = 16, style: @escaping (NNElement) -> NNComputedStyle?,
         restyle: @escaping (NNElement, NNComputedStyle?, NNElement?) -> NNComputedStyle?, lookupOutside: ((String) -> NNElement?)? = nil,
         lookupFile: ((String, NNSVGFile?) -> NNSVGFile?)? = nil, lookupImage: ((String, NNSVGFile?) -> CGImage?)? = nil,
         lookupSource: ((String, NNSVGFile?) -> String?)? = nil) {
        self.root = root
        self.fonts = fonts
        self.rem = rem
        self.documentStyle = style
        self.documentRestyle = restyle
        self.lookupOutside = lookupOutside
        self.lookupFile = lookupFile
        self.lookupImage = lookupImage
        self.lookupSource = lookupSource
    }

    /// The drawing for a viewport of `size` (the outer svg's box; percentages without a viewBox resolve against it).
    /// `image`: an SVG image (`<img>`, a CSS image) whose root has no viewBox but a natural width and height draws them
    /// scaled to `size` as a raster of that size would be (as Chrome: a 50 × 50 mask image under `mask-size: contain`
    /// covers the 64 px box).
    func build(size: CGSize, image: Bool = false) -> NNSVGDrawing {
        var vb = NNSVG.viewBox(root)
        var par = NNSVG.string(root, "preserveAspectRatio")
        if image, vb == nil, let n = NNSVG.natural(root).size, n.width > 0, n.height > 0, n != size {
            vb = CGRect(origin: .zero, size: n)
            par = "none"
        }
        // a zoomed inline svg without a viewBox: its user space (its contents are not zoomed: NNStyleResolver) × the
        // zoom, as Blink's LayoutSVGRoot (edge-logged-in-fix)
        if !image, vb == nil, let z = style(root)?.zoomFactor, z > 0, z != 1 {
            vb = CGRect(x: 0, y: 0, width: size.width / z, height: size.height / z)
            par = "none"
        }
        viewport = vb?.size ?? size
        let node = NNSVGNode()
        // a picture of an XML document whose root is not an svg draws nothing (its elements are for `<use>`)
        guard root.tag == "svg" else { return NNSVGDrawing(root: node, viewBox: nil, preserveAspectRatio: nil, background: nil) }
        let background = style(root)?[.backgroundColor].color.flatMap { $0.a > 0 ? $0 : nil }
        if let s = style(root) {
            node.children = children(of: root, style: s, reparented: false)
            // the outer svg's own url() clip-path (an HTML box's are NNSVGReferences'; WPT clip-path-on-svg-004): in the
            // CSS box's user space, outside the viewBox (its inverse undoes the drawing's transform)
            if let clip = referenced(s[.clipPath]), clip.tag == "clipPath" {
                let box = CGRect(origin: .zero, size: size)
                var inverse = (vb.map { NNSVG.viewBoxTransform($0, par, into: box) } ?? .identity).inverted()
                node.clips += (clipPaths(clip, bbox: box) ?? [NNSVGClip(path: CGPath(rect: .zero, transform: nil), evenOdd: false)])
                    .map { NNSVGClip(path: $0.path.copy(using: &inverse) ?? $0.path, evenOdd: $0.evenOdd) }
            }
            // the outer svg's url() filters (its filter functions are its box's color matrix)
            if s[.filter].list?.contains(where: { $0.list?.first?.keyword == "url" }) == true, let f = filters(node, s, urlsOnly: true) {
                let wrap = NNSVGNode()
                wrap.children = [node]
                wrap.filters = f
                return NNSVGDrawing(root: wrap, viewBox: vb, preserveAspectRatio: par, background: background)
            }
        }
        return NNSVGDrawing(root: node, viewBox: vb, preserveAspectRatio: par, background: background)
    }

    /// An HTML box's `url()` references (Filter Effects 1 §5, CSS Masking 1 §3.1, §7.1): a node the size of its border
    /// box carrying the filters, clip and mask they name, its user space in CSS px from the border box's corner
    /// (objectBoundingBox units and percentages: the border box). Its shape is the box filled white (the coverage of a
    /// clip or mask drawn alone); the caller puts the box's painting in `picture`. A url() of a missing or wrong element:
    /// the filter list is ignored, the clip-path too (§3.1), a mask hides the box (a transparent mask layer, §6.1).
    func box(_ s: NNComputedStyle, size: CGSize) -> NNSVGNode? {
        viewport = size
        let rect = CGRect(origin: .zero, size: size)
        let n = NNSVGNode(shape: NNSVGShape(path: CGPath(rect: rect, transform: nil), fill: .color(NNColor(r: 1, g: 1, b: 1, a: 1))))
        if s[.filter].list?.contains(where: { $0.list?.first?.keyword == "url" }) == true, let f = filters(n, s, urlsOnly: true) { n.filters = f }
        if let clip = referenced(s[.clipPath]), clip.tag == "clipPath" {
            n.clips = clipPaths(clip, bbox: rect) ?? [NNSVGClip(path: CGPath(rect: .zero, transform: nil), evenOdd: false)]
        }
        if case .keyword(let k) = s[.mask], k.hasPrefix("url(") {
            if let m = referenced(s[.mask]), m.tag == "mask", let mask = mask(m, bbox: rect) { n.mask = mask }
            else { n.clips.append(NNSVGClip(path: CGPath(rect: .zero, transform: nil), evenOdd: false)) }
        }
        return n.filters.isEmpty && n.clips.isEmpty && n.mask == nil ? nil : n
    }

    /// The SVG <mask> `id` over an HTML box of `size` (a mask layer's `url(#id)`, CSS Masking 1 §7.1): a white box
    /// under the mask, its region and units against the border box; nil when `id` is no <mask>.
    func maskLayer(_ id: String, size: CGSize) -> NNSVGNode? {
        viewport = size
        let rect = CGRect(origin: .zero, size: size)
        guard let m = element(id), m.tag == "mask", let mask = mask(m, bbox: rect) else { return nil }
        let n = NNSVGNode(shape: NNSVGShape(path: CGPath(rect: rect, transform: nil), fill: .color(NNColor(r: 1, g: 1, b: 1, a: 1))))
        n.mask = mask
        return n
    }

    // MARK: References

    func element(_ id: String) -> NNElement? {
        if ids == nil {
            var map: [String: NNElement] = [:]
            func walk(_ e: NNElement) {
                if let id = NNSVG.string(e, "id"), map[id] == nil { map[id] = e }
                e.children.forEach(walk)
            }
            walk(root)
            ids = map
        }
        return ids?[id] ?? lookupOutside?(id)
    }

    /// The element a reference names: `#id` in this document, `file.svg#id` in another file (relative to the file
    /// `from` is in, else the page).
    func element(reference text: String, from: NNElement? = nil) -> NNElement? {
        guard let (url, id) = NNSVG.reference(text) else { return nil }
        let owner = from.flatMap(file(of:))
        guard let url else { return owner.flatMap { $0.element(id: id) } ?? element(id) } // a file's own ids first
        guard let loaded = loadFile(url, owner) else { return nil }
        let file = loaded.targeting(id) // `:target` in the file matches the referenced element
        files[ObjectIdentifier(file.root)] = file
        return file.element(id: id)
    }

    /// The root element of another file a `<use>` names without a fragment (`href="sprite.svg"`, SVG 2 §5.6.3).
    private func wholeFile(_ href: String, from: NNElement) -> NNElement? {
        let t = href.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty, !t.contains("#"), let file = loadFile(t, file(of: from)) else { return nil }
        files[ObjectIdentifier(file.root)] = file
        return file.root
    }

    /// A file or picture by URL: `data:` URIs here (decoded once per process; exported SVGs embed their pictures so),
    /// others through the caller's loader.
    private func loadFile(_ url: String, _ owner: NNSVGFile?) -> NNSVGFile? {
        if url.hasPrefix("data:"), lookupFile == nil { return NNSVGData.file(url) }
        return lookupFile?(url, owner)
    }

    private func loadImage(_ url: String, _ owner: NNSVGFile?) -> CGImage? {
        if url.hasPrefix("data:"), lookupImage == nil { return NNSVGData.image(url) }
        return lookupImage?(url, owner)
    }

    /// The file an element belongs to (nil: the document).
    private func file(of e: NNElement) -> NNSVGFile? {
        guard !files.isEmpty else { return nil }
        var cur: NNElement? = e
        while let c = cur { if c.parent == nil { return files[ObjectIdentifier(c)] }; cur = c.parent }
        return nil
    }

    /// Computed styles: the document's, or a file's own cascade for its elements.
    private func style(_ e: NNElement) -> NNComputedStyle? {
        if let f = file(of: e) { return f.style(e) }
        return documentStyle(e)
    }

    private func restyle(_ e: NNElement, _ parent: NNComputedStyle?, _ instance: NNElement?) -> NNComputedStyle? {
        if let f = file(of: e) { return f.restyle(e, parent: parent) }
        return documentRestyle(e, parent, instance)
    }

    private func referenced(_ v: NNStyleValue) -> NNElement? {
        guard case .keyword(let k) = v, k.hasPrefix("url(") else { return nil }
        return element(reference: k)
    }

    /// Work nested inside references (`<use>`, markers, patterns, clips, masks, filters, an `<image>`'s SVG file):
    /// elements built there and references entered there. Nesting multiplies a file's elements past any proportion to it
    /// (10 uses of 10 uses, 9 deep: 10^9 rects from ~100 elements; an SVG showing itself), so a drawing does at most
    /// `maxNestedWork` plus `nestedWorkPerElement` per element of its files (the document's and the ones it references):
    /// honest references grow with the file (matplotlib's scatter plot: a `<use>` per point, 25 000 of them; a drawing in
    /// `<defs>` shown by one `<use>`; an icon sheet: 416 uses of a 60-path symbol, 25 000 pieces from 478 elements).
    /// Elements are counted when the base budget is first used up (and again for files loaded since). Kotlin twin: the same.
    private var nestedWork = 0
    private var nestedAllowance = maxNestedWork
    private var countedRoots: Set<ObjectIdentifier> = []
    private static let maxNestedWork = 20_000
    private static let nestedWorkPerElement = 16

    /// Whether one more piece of nested work fits (counted); top-level work always does.
    private func nestedWorkFits() -> Bool {
        guard depth > 0 else { return true }
        if nestedWork >= nestedAllowance { growNestedAllowance() }
        guard nestedWork < nestedAllowance else { return false }
        nestedWork += 1
        return true
    }

    /// Adds the elements of the files not counted yet (the document first) to the nested-work allowance.
    private func growNestedAllowance() {
        for r in [root] + files.values.map(\.root) where countedRoots.insert(ObjectIdentifier(r)).inserted {
            var stack = [r], elements = 0
            while let e = stack.popLast() { elements += 1; stack += e.children }
            nestedAllowance += elements * Self.nestedWorkPerElement
        }
    }

    private func guarded<T>(_ e: NNElement, _ body: () -> T?) -> T? {
        let key = ObjectIdentifier(e)
        guard depth < 24, !active.contains(key), nestedWorkFits() else { return nil }
        active.insert(key); depth += 1
        defer { active.remove(key); depth -= 1 }
        return body()
    }

    // MARK: Elements

    private func styleOf(_ e: NNElement, parent: NNComputedStyle?, reparented: Bool) -> NNComputedStyle? {
        reparented ? restyle(e, parent, instances.last) : style(e)
    }

    private func children(of e: NNElement, style s: NNComputedStyle, reparented: Bool) -> [NNSVGNode] {
        if e.tag == "switch" { // the first child it would render (conditional attributes are not evaluated)
            for c in e.children where !c.isText { if let n = node(c, parent: s, reparented: reparented) { return [n] } }
            return []
        }
        return e.children.compactMap { $0.isText ? nil : node($0, parent: s, reparented: reparented) }
    }

    private func node(_ e: NNElement, parent: NNComputedStyle?, reparented: Bool) -> NNSVGNode? {
        guard nestedWorkFits(), NNSVG.conditionsHold(e), let s = styleOf(e, parent: parent, reparented: reparented), s.display != "none" else { return nil }
        let n: NNSVGNode
        switch e.tag {
        case "g", "a", "switch":
            n = NNSVGNode()
            n.children = children(of: e, style: s, reparented: reparented)
        case _ where NNElement.wrapperTags.contains(e.tag): // a client component's island / slot inside the svg: transparent
            n = NNSVGNode()
            n.children = children(of: e, style: s, reparented: reparented)
        case "svg":
            guard let inner = nestedViewport(e, s, reparented: reparented) else { return nil }
            n = inner
        case "use":
            guard let inner = use(e, s) else { return nil }
            n = inner
        case "path", "rect", "circle", "ellipse", "line", "polyline", "polygon":
            guard let shape = shape(e, s) else { return nil }
            n = NNSVGNode(shape: shape)
        case "text":
            n = text(e, s, reparented: reparented)
        case "image":
            guard let inner = image(e, s) else { return nil }
            n = inner
        default:
            return nil // defs, symbol, paint servers, clipPath, mask, marker, style, title, desc, metadata, foreignObject…
        }
        if let t = ownTransform(e, s, fill: { self.bounds(n) }, stroke: { self.paintBounds(n) }) { n.transform = n.transform.concatenating(t) }
        decorate(n, e, s)
        if recordsElements, !reparented { n.element = e }
        return n
    }

    /// An element's own transform, into its parent's user space (after a use element's x/y translation, SVG 2 §5.6.2):
    /// the transform attribute (the presentation attribute of `transform`, which CSS replaces) with the translate/rotate/
    /// scale properties, around transform-origin in the transform-box (CSS Transforms 1 §6, 2 §5); nil: none. `fill` and
    /// `stroke`: the element's fill and stroke bounding boxes (fill-box, stroke-box). A nested `<svg>` has no 0 0 origin
    /// declaration: its attribute alone is applied as it is.
    private func ownTransform(_ e: NNElement, _ s: NNComputedStyle, fill: () -> CGRect, stroke: () -> CGRect) -> CGAffineTransform? {
        let attribute = NNSVG.string(e, "transform").map(NNSVG.transform)
        guard !NNTransform.isIdentity(s) || (attribute != nil && e.tag != "svg") else { return attribute }
        let list: [NNStyleValue]? = !(s[.transform].list ?? []).isEmpty ? nil : attribute.map { m in
            [.list([.keyword("matrix")] + [m.a, m.b, m.c, m.d, m.tx, m.ty].map { NNStyleValue.number(Double($0)) })]
        } ?? []
        let box: CGRect
        switch s[.transformBox].keyword {
        case "fill-box", "content-box": box = fill()
        case "stroke-box", "border-box": box = stroke()
        default: box = CGRect(origin: .zero, size: viewport)
        }
        let b = box.isNull ? .zero : box
        return CGAffineTransform(translationX: -b.midX, y: -b.midY)
            .concatenating(CATransform3DGetAffineTransform(NNTransform.matrix(s, size: b.size, list: list)))
            .concatenating(CGAffineTransform(translationX: b.midX, y: b.midY))
    }

    /// Opacity, clip-path and mask of an element's node.
    private func decorate(_ n: NNSVGNode, _ e: NNElement, _ s: NNComputedStyle) {
        n.opacity = CGFloat(min(max(s[.opacity].number ?? 1, 0), 1))
        if let f = filters(n, s) { n.filters = f }
        let needsBox = s[.clipPath] != .keyword("none") || s[.mask] != .keyword("none") || NNBackgroundImages.paints(s, .mask)
        guard needsBox else { return }
        let bbox = bounds(n)
        // appended: a nested svg's viewport clip stays
        if let clip = referenced(s[.clipPath]), clip.tag == "clipPath" {
            n.clips += clipPaths(clip, bbox: bbox) ?? [NNSVGClip(path: CGPath(rect: .zero, transform: nil), evenOdd: false)]
        } else if case .keyword(let text) = s[.clipPath], text != "none", !text.hasPrefix("url(") {
            // a basic shape in the element's reference box (CSS Masking 1 §3.1: fill-box for content-box, padding-box and
            // fill-box, the stroke box for border-box (the default), margin-box and stroke-box, the viewport for view-box)
            let ref: CGRect
            switch NNClipShape.referenceBox(text) {
            case "content-box", "padding-box", "fill-box": ref = bbox
            case "view-box": ref = CGRect(origin: .zero, size: viewport)
            default: ref = paintBounds(n)
            }
            let zero: [CGFloat] = [0, 0, 0, 0]
            if !ref.isNull, let (path, evenOdd) = NNClipShape.path(text, NNClipShape.Box(size: ref.size, border: zero, padding: zero, margin: zero,
                                                                                         radii: [.zero, .zero, .zero, .zero])) {
                var m = CGAffineTransform(translationX: ref.minX, y: ref.minY)
                n.clips.append(NNSVGClip(path: path.copy(using: &m) ?? path, evenOdd: evenOdd))
            }
        }
        if let m = referenced(s[.mask]), m.tag == "mask" { n.mask = mask(m, bbox: bbox) }
        else if NNBackgroundImages.paints(s, .mask) { n.mask = layerMask(n, e, s, bbox: bbox) }
    }

    /// CSS mask layers on SVG content (`mask-image` with its size, position, repeat, mode and composite: CSS Masking 1
    /// §6): laid out as an HTML box's (NNBackgroundImages, NNMaskComposite) against the `mask-origin` box and painted over
    /// the `mask-clip` box, both of the first layer (§6.5–6.6: fill-box for content-box and padding-box, stroke-box for
    /// border-box, view-box the viewport; `no-clip` the viewport too), into one picture whose alpha masks. nil while a
    /// `url()` layer loads (drawn again then) or with no area. The Kotlin twin is NNSVGBuilder.layerMask.
    private func layerMask(_ n: NNSVGNode, _ e: NNElement, _ s: NNComputedStyle, bbox: CGRect) -> NNSVGMask? {
        func box(_ p: NNProp) -> CGRect {
            switch (s[p].list?.first ?? s[p]).keyword {
            case "content-box", "padding-box", "fill-box": return bbox
            case "view-box", "no-clip": return CGRect(origin: .zero, size: viewport)
            default: return paintBounds(n)
            }
        }
        let origin = box(.maskOrigin), clip = box(.maskClip)
        guard !origin.isNull, origin.width > 0, origin.height > 0, !clip.isNull, clip.width > 0, clip.height > 0 else { return nil }
        var sources: [Int: String] = [:]
        for (i, v) in (s[.maskImage].list ?? []).enumerated() {
            guard case .object(let o) = v, o["type"]?.keyword == "url", let url = o["url"]?.keyword else { continue }
            if url.hasPrefix("#") { sources[i] = url; continue } // a <mask> of this document (coverage below)
            guard let source = lookupSource?(url, file(of: e)) else { return nil }
            sources[i] = source
        }
        let holder = CALayer()
        holder.frame = CGRect(origin: .zero, size: clip.size)
        let area = clip.offsetBy(dx: -origin.minX, dy: -origin.minY) // the painting area, in the origin box's coordinates
        // a `url(#m)` layer (Masking 1 §7.1): the <mask>'s coverage over the origin box (its region and units against the
        // element's bounding box, as `mask: url(#m)`), white where it lets the element show
        func coverage(_ id: String, _ size: CGSize) -> CGImage? {
            guard let m = element(id), m.tag == "mask", let mask = mask(m, bbox: bbox) else { return nil }
            let white = NNSVGNode(shape: NNSVGShape(path: CGPath(rect: origin, transform: nil), fill: .color(NNColor(r: 1, g: 1, b: 1, a: 1))))
            white.mask = mask
            let root = NNSVGNode()
            root.transform = CGAffineTransform(translationX: -origin.minX, y: -origin.minY)
            root.children = [white]
            return NNSVGRenderer().image(NNSVGDrawing(root: root, viewBox: nil, preserveAspectRatio: nil), size: size, scale: CGFloat(NNYoga.scale))
        }
        NNBackgroundImages.layout(holder, s, size: origin.size, matrix: .identity, sources: sources, props: .mask, canvas: area, coverage: coverage)
        for l in holder.sublayers ?? [] { l.frame = l.frame.offsetBy(dx: -area.minX, dy: -area.minY) } // into the picture's
        guard let image = NNMaskComposite.image(holder, s, size: clip.size, scale: CGFloat(NNYoga.scale)) else { return nil }
        let out = NNSVGMask()
        out.alpha = true // the layers' alpha (NNMaskComposite made a luminance layer's luminance its alpha)
        out.rect = clip
        out.content.picture = (image, clip)
        return out
    }

    /// A nested `<svg>`: a viewport at x/y of width/height (100% by default), its viewBox mapped into it, clipped to it.
    private func nestedViewport(_ e: NNElement, _ s: NNComputedStyle, reparented: Bool, size: CGSize? = nil) -> NNSVGNode? {
        let font = CGFloat(s.fontSize)
        func len(_ k: String, _ axis: NNSVG.Axis, _ d: String) -> CGFloat {
            NNSVG.length(NNSVG.string(e, k) ?? d, axis: axis, viewport: viewport, fontSize: font, rem: rem) ?? 0
        }
        let rect = CGRect(x: len("x", .x, "0"), y: len("y", .y, "0"), width: size?.width ?? len("width", .x, "100%"),
                          height: size?.height ?? len("height", .y, "100%"))
        guard rect.width > 0, rect.height > 0 else { return nil }
        let outer = viewport
        let vb = NNSVG.viewBox(e)
        viewport = vb?.size ?? rect.size
        defer { viewport = outer }
        let n = NNSVGNode()
        let content = NNSVGNode()
        content.transform = vb.map { NNSVG.viewBoxTransform($0, NNSVG.string(e, "preserveAspectRatio"), into: rect) }
            ?? CGAffineTransform(translationX: rect.minX, y: rect.minY)
        content.children = children(of: e, style: s, reparented: reparented)
        n.children = [content]
        // (hidden by default: the UA rule; `overflow="visible"` or a class `overflow-visible` shows past it: the chart library's
        // axis labels in a nested svg)
        if !s.clips { return n }
        n.clips = [NNSVGClip(path: CGPath(rect: rect, transform: nil), evenOdd: false)]
        return n
    }

    /// `<use href="#id" x y width height>`: the referenced element, instantiated with the use element as its parent
    /// for inheritance; a `symbol` (or svg) gets a viewport of the use's width/height.
    private func use(_ e: NNElement, _ s: NNComputedStyle) -> NNSVGNode? {
        // not a `data:` URL (SVG 2 §5.6.3's same-origin rule as browsers apply it: no data: documents)
        guard let href = NNSVG.href(e), !href.lowercased().hasPrefix("data:"), let ref = element(reference: href, from: e) ?? wholeFile(href, from: e)
        else { return nil }
        let font = CGFloat(s.fontSize)
        let x = NNSVG.string(e, "x").flatMap { NNSVG.length($0, axis: .x, viewport: viewport, fontSize: font, rem: rem) } ?? 0
        let y = NNSVG.string(e, "y").flatMap { NNSVG.length($0, axis: .y, viewport: viewport, fontSize: font, rem: rem) } ?? 0
        return guarded(ref) { () -> NNSVGNode? in
            instances.append(ref)
            let saved = contextPaint
            // a gradient or pattern of the use's is for its bounding box (its content's, in its user space): resolved
            // once the content is built; a context paint server it takes from an outer context is forwarded
            let frame = NNSVGContextFrame()
            func server(_ v: NNStyleValue) -> Bool {
                v.keyword?.lowercased().hasPrefix("url(") == true && ["linearGradient", "radialGradient", "pattern"].contains(referenced(v)?.tag ?? "")
            }
            let fillServer = server(s[.fill]), strokeServer = server(s[.stroke])
            contextPaint = context(fillServer ? nil : paint(s[.fill], opacity: NNSVG.opacity(s[.fillOpacity]), s, bbox: .zero),
                                   strokeServer ? nil : paint(s[.stroke], opacity: NNSVG.opacity(s[.strokeOpacity]), s, bbox: .zero), s,
                                   fillRef: fillServer ? NNSVGContextRef(frame: frame, fill: true) : contextRef(s[.fill]),
                                   strokeRef: strokeServer ? NNSVGContextRef(frame: frame, fill: false) : contextRef(s[.stroke]))
            defer { instances.removeLast(); contextPaint = saved }
            let n = NNSVGNode()
            defer {
                if fillServer || strokeServer {
                    let box = bounds(n).applying(n.transform)
                    if !box.isNull {
                        if fillServer { frame.fill = paint(s[.fill], opacity: NNSVG.opacity(s[.fillOpacity]), s, bbox: box) }
                        if strokeServer { frame.stroke = paint(s[.stroke], opacity: NNSVG.opacity(s[.strokeOpacity]), s, bbox: box) }
                        resolve(frame, [n], .identity)
                    }
                }
            }
            n.transform = CGAffineTransform(translationX: x, y: y)
            if ref.tag == "symbol" || ref.tag == "svg" {
                guard let rs = restyle(ref, s, ref), rs.display != "none" else { return nil }
                let w = NNSVG.string(e, "width").flatMap { NNSVG.length($0, axis: .x, viewport: viewport, fontSize: font, rem: rem) }
                    ?? NNSVG.string(ref, "width").flatMap { NNSVG.length($0, axis: .x, viewport: viewport, fontSize: font, rem: rem) } ?? viewport.width
                let h = NNSVG.string(e, "height").flatMap { NNSVG.length($0, axis: .y, viewport: viewport, fontSize: font, rem: rem) }
                    ?? NNSVG.string(ref, "height").flatMap { NNSVG.length($0, axis: .y, viewport: viewport, fontSize: font, rem: rem) } ?? viewport.height
                guard let inner = nestedViewport(ref, rs, reparented: true, size: CGSize(width: w, height: h)) else { return nil }
                if ref.tag == "symbol", let t = NNSVG.string(ref, "transform") { inner.transform = NNSVG.transform(t) }
                decorate(inner, ref, rs)
                n.children = [inner]
            } else if let inner = node(ref, parent: s, reparented: true) {
                n.children = [inner]
            } else {
                return nil
            }
            return n
        }
    }

    // MARK: Images

    /// `<image>` (SVG 2 §5.7): a picture (PNG, JPEG, a `data:` URI) or an SVG file (its root's content under its viewBox)
    /// in the rect x/y/width/height (auto: the picture's own size, one image pixel per user unit), fitted by the image's
    /// preserveAspectRatio (an SVG file's own is ignored, as its overflow), clipped to the rect. Nothing until it is read.
    private func image(_ e: NNElement, _ s: NNComputedStyle) -> NNSVGNode? {
        guard let href = NNSVG.href(e), !href.isEmpty, (s[.visibility].keyword ?? "visible") == "visible" else { return nil }
        let font = CGFloat(s.fontSize)
        func len(_ k: String, _ axis: NNSVG.Axis) -> CGFloat? {
            NNSVG.string(e, k).flatMap { NNSVG.length($0, axis: axis, viewport: viewport, fontSize: font, rem: rem) }
        }
        func size(_ p: NNProp, _ k: String, _ axis: NNSVG.Axis) -> CGFloat? {
            switch s[p] {
            case .number, .percent, .em: return NNSVG.length(s[p], axis: axis, viewport: viewport, fontSize: font, rem: rem)
            default: return NNSVG.string(e, k) == "auto" ? nil : len(k, axis)
            }
        }
        let owner = file(of: e)
        let path = href.split(separator: "#", maxSplits: 1).first.map(String.init) ?? href
        let n = NNSVGNode() // the picture, clipped to the rect (the element's own clip-path and mask go on the outer node)
        var natural: CGRect, w = size(.width, "width", .x), h = size(.height, "height", .y)
        // x, y: geometry properties (SVG 2 §9: CSS or the presentation attributes)
        let x = NNSVG.length(s[.x], axis: .x, viewport: viewport, fontSize: font, rem: rem) ?? 0, y = NNSVG.length(s[.y], axis: .y, viewport: viewport, fontSize: font, rem: rem) ?? 0
        if NNSVG.isSVGSource(path) {
            guard depth < 16, nestedWorkFits() else { return nil } // (an SVG showing itself: depth, then the budget)
            depth += 1
            defer { depth -= 1 }
            guard let file = loadFile(path, owner), let rs = file.style(file.root) else { return nil }
            files[ObjectIdentifier(file.root)] = file
            let size = NNSVG.intrinsicSize(file.root, available: .infinity)
            w = w ?? size.width; h = h ?? size.height
            // no viewBox and no width and height of its own: no intrinsic ratio, its viewport is the image's rectangle
            // (drawn 1:1, its percentages against it; SVG 2 §5.7), else it is scaled into it as a picture of its size
            let ratioless = NNSVG.viewBox(file.root) == nil && NNSVG.natural(file.root).ratio == nil
            natural = NNSVG.viewBox(file.root) ?? CGRect(origin: .zero, size: ratioless ? CGSize(width: w ?? 0, height: h ?? 0) : size)
            let content = NNSVGNode()
            let outer = viewport
            viewport = natural.size
            content.children = children(of: file.root, style: rs, reparented: false)
            viewport = outer
            n.children = [content]
            let rect = CGRect(x: x, y: y, width: w ?? 0, height: h ?? 0)
            guard rect.width > 0, rect.height > 0, natural.width > 0, natural.height > 0 else { return nil }
            content.transform = NNSVG.viewBoxTransform(natural, NNSVG.string(e, "preserveAspectRatio"), into: rect)
        } else {
            guard let image = loadImage(path, owner), image.width > 0, image.height > 0 else { return nil }
            natural = CGRect(x: 0, y: 0, width: image.width, height: image.height)
            let rect = CGRect(x: x, y: y, width: w ?? natural.width, height: h ?? natural.height)
            guard rect.width > 0, rect.height > 0 else { return nil }
            n.picture = (image, natural.applying(NNSVG.viewBoxTransform(natural, NNSVG.string(e, "preserveAspectRatio"), into: rect)))
            n.nearest = s.pixelated
        }
        let rect = CGRect(x: x, y: y, width: w ?? natural.width, height: h ?? natural.height)
        n.clips = [NNSVGClip(path: CGPath(rect: rect, transform: nil), evenOdd: false)]
        let outer = NNSVGNode()
        outer.children = [n]
        return outer
    }

    // MARK: Shapes

    /// An element's outline in its user space.
    func geometry(_ e: NNElement, _ s: NNComputedStyle) -> CGPath? {
        let font = CGFloat(s.fontSize)
        func len(_ k: String, _ axis: NNSVG.Axis) -> CGFloat? {
            NNSVG.string(e, k).flatMap { NNSVG.length($0, axis: axis, viewport: viewport, fontSize: font, rem: rem) }
        }
        // geometry properties (SVG 2 §9: CSS or the presentation attributes); `auto` (rx/ry): nil
        func prop(_ p: NNProp, _ axis: NNSVG.Axis) -> CGFloat? {
            s[p] == .keyword("auto") ? nil : NNSVG.length(s[p], axis: axis, viewport: viewport, fontSize: font, rem: rem)
        }
        // a rect's width/height: CSS's when set (a length or percentage), else the attributes
        func size(_ p: NNProp, _ k: String, _ axis: NNSVG.Axis) -> CGFloat? {
            switch s[p] {
            case .number, .percent, .em: return NNSVG.length(s[p], axis: axis, viewport: viewport, fontSize: font, rem: rem)
            default: return len(k, axis)
            }
        }
        switch e.tag {
        case "path":
            guard let d = NNSVG.string(e, "d") else { return nil }
            return NNSVGPath.parse(d)
        case "rect":
            // (CGRect's width/height are absolute values: a negative size is checked before)
            let rw = size(.width, "width", .x) ?? 0, rh = size(.height, "height", .y) ?? 0
            guard rw > 0, rh > 0 else { return nil }
            let r = CGRect(x: prop(.x, .x) ?? 0, y: prop(.y, .y) ?? 0, width: rw, height: rh)
            var rx = prop(.rx, .x), ry = prop(.ry, .y)
            if rx == nil { rx = ry } else if ry == nil { ry = rx }
            let w = min(max(rx ?? 0, 0), r.width / 2), h = min(max(ry ?? 0, 0), r.height / 2)
            return w > 0 && h > 0 ? CGPath(roundedRect: r, cornerWidth: w, cornerHeight: h, transform: nil) : CGPath(rect: r, transform: nil)
        case "circle":
            let r = prop(.r, .other) ?? 0
            guard r > 0 else { return nil }
            let cx = prop(.cx, .x) ?? 0, cy = prop(.cy, .y) ?? 0
            return CGPath(ellipseIn: CGRect(x: cx - r, y: cy - r, width: 2 * r, height: 2 * r), transform: nil)
        case "ellipse":
            var rx = prop(.rx, .x), ry = prop(.ry, .y)
            if rx == nil { rx = ry } else if ry == nil { ry = rx } // `auto`
            guard let w = rx, let h = ry, w > 0, h > 0 else { return nil }
            let cx = prop(.cx, .x) ?? 0, cy = prop(.cy, .y) ?? 0
            return CGPath(ellipseIn: CGRect(x: cx - w, y: cy - h, width: 2 * w, height: 2 * h), transform: nil)
        case "line":
            let p = CGMutablePath()
            p.move(to: CGPoint(x: len("x1", .x) ?? 0, y: len("y1", .y) ?? 0))
            p.addLine(to: CGPoint(x: len("x2", .x) ?? 0, y: len("y2", .y) ?? 0))
            return p
        case "polyline", "polygon":
            let v = NNSVG.numbers(NNSVG.string(e, "points") ?? "")
            guard v.count >= 4 else { return nil }
            let p = CGMutablePath()
            p.move(to: CGPoint(x: v[0], y: v[1]))
            for i in stride(from: 2, to: v.count - 1, by: 2) { p.addLine(to: CGPoint(x: v[i], y: v[i + 1])) }
            if e.tag == "polygon" { p.closeSubpath() }
            return p
        default:
            return nil
        }
    }

    private func shape(_ e: NNElement, _ s: NNComputedStyle) -> NNSVGShape? {
        guard let path = geometry(e, s) else { return nil }
        var shape = NNSVGShape(path: path)
        style(&shape, s, visible: s[.visibility].keyword == "visible" || s[.visibility].keyword == nil)
        var scale: CGFloat = 1
        // `pathLength` (SVG 2 §9.2): the dashes and their offset are distances along a path of that length
        if !shape.dashes.isEmpty, let pl = NNSVG.string(e, "pathLength").flatMap({ Double($0.trimmingCharacters(in: .whitespaces)) }), pl > 0 {
            let k = NNSVGPathMeasure(path).length / CGFloat(pl)
            shape.dashes = shape.dashes.map { $0 * k }
            shape.dashPhase *= k
            scale = k
        }
        if !shape.dashes.isEmpty, let track = e.svgDashTrack { // (resolved as the phase is: the viewport's diagonal, em, pathLength)
            let font = CGFloat(s.fontSize)
            shape.dashAnimation = (track.values.map { (NNSVG.length($0, viewport: viewport, fontSize: font, rem: rem) ?? 0) * scale }, track)
        }
        // markers are painted whatever the fill and stroke (SVG 2 §13.7: on a `stroke: none` path too)
        let none = NNStyleValue.keyword("none")
        if ["path", "line", "polyline", "polygon"].contains(e.tag), s[.markerStart] != none || s[.markerMid] != none || s[.markerEnd] != none {
            let saved = contextPaint
            // its own gradient or pattern, in its user space for its bounding box (resolved per marker shape after)
            let frame = NNSVGContextFrame()
            func own(_ p: NNSVGPaint?, _ fill: Bool) -> NNSVGContextRef? { p == nil || p?.color != nil ? nil : NNSVGContextRef(frame: frame, fill: fill) }
            frame.fill = shape.fill; frame.stroke = shape.stroke
            contextPaint = context(shape.fill, shape.stroke, s, fillRef: shape.fillContext ?? own(shape.fill, true),
                                   strokeRef: shape.strokeContext ?? own(shape.stroke, false))
            shape.markers = markers(e, path, s, strokeWidth: shape.lineWidth, nonScaling: shape.nonScalingStroke)
            contextPaint = saved
            resolve(frame, shape.markers, .identity)
        }
        return shape
    }

    /// Fill, stroke and stroke geometry of a shape (or a text run) from its computed style.
    private func style(_ shape: inout NNSVGShape, _ s: NNComputedStyle, visible: Bool) {
        let bbox = shape.path.boundingBoxOfPath
        let font = CGFloat(s.fontSize)
        if visible {
            shape.fill = paint(s[.fill], opacity: NNSVG.opacity(s[.fillOpacity]), s, bbox: bbox)
            shape.stroke = paint(s[.stroke], opacity: NNSVG.opacity(s[.strokeOpacity]), s, bbox: bbox)
            shape.fillContext = contextRef(s[.fill])
            shape.strokeContext = contextRef(s[.stroke])
        }
        // pointer-events: visiblePainted (auto) hits a visible fill or stroke that is not `none`; visibleFill, visibleStroke
        // and visible their areas, painted or not (d3's `fill="none" pointer-events="all"` overlays); painted, fill, stroke
        // and all the same when hidden too
        let events = s[.pointerEvents].keyword ?? "auto"
        if events != "none", visible || (events != "auto" && !events.hasPrefix("visible")) {
            switch events.hasPrefix("visible") ? String(events.dropFirst(7)).lowercased() : events {
            case "", "all": shape.hitFill = true; shape.hitStroke = true
            case "fill": shape.hitFill = true
            case "stroke": shape.hitStroke = true
            default: // auto, painted, bounding-box
                shape.hitFill = s[.fill] != .keyword("none")
                shape.hitStroke = s[.stroke] != .keyword("none")
            }
        }
        shape.evenOdd = s[.fillRule].keyword == "evenodd"
        let width = NNSVG.length(s[.strokeWidth], viewport: viewport, fontSize: font, rem: rem) ?? 1
        if width <= 0 { shape.stroke = nil }
        shape.lineWidth = max(width, 0)
        switch s[.strokeLinecap].keyword {
        case "round": shape.cap = .round
        case "square": shape.cap = .square
        default: shape.cap = .butt
        }
        switch s[.strokeLinejoin].keyword {
        case "round": shape.join = .round
        case "bevel": shape.join = .bevel
        default: shape.join = .miter // miter, miter-clip, arcs
        }
        shape.miterLimit = max(CGFloat(s[.strokeMiterlimit].number ?? 4), 1)
        shape.dashes = dashes(s[.strokeDasharray], font: font)
        if !shape.dashes.isEmpty { shape.dashPhase = NNSVG.length(s[.strokeDashoffset], viewport: viewport, fontSize: font, rem: rem) ?? 0 }
        shape.nonScalingStroke = s[.vectorEffect].keyword == "non-scaling-stroke"
        if let paintOrder = s[.paintOrder].keyword, paintOrder != "normal" {
            // the listed ones first, then the others in their default order
            var order: [UInt8] = []
            for w in paintOrder.split(separator: " ") {
                let k: UInt8? = w == "fill" ? 0 : w == "stroke" ? 1 : w == "markers" ? 2 : nil
                if let k, !order.contains(k) { order.append(k) }
            }
            shape.order = order + [0, 1, 2].filter { !order.contains($0) }
        }
    }

    /// `stroke-dasharray`: lengths (percentages of the viewport's diagonal), repeated to an even count; none when all are 0.
    private func dashes(_ v: NNStyleValue, font: CGFloat) -> [CGFloat] {
        let text: String
        switch v {
        case .keyword(let k): text = k
        case .number(let n): text = "\(n)"
        case .percent(let p): text = "\(p)%"
        case .list(let l): text = l.compactMap { $0.number.map { "\($0)" } }.joined(separator: " ")
        default: return []
        }
        guard text != "none" else { return [] }
        var out: [CGFloat] = []
        for part in text.split(whereSeparator: { $0 == " " || $0 == "," }) {
            guard let l = NNSVG.length(String(part), axis: .other, viewport: viewport, fontSize: font, rem: rem), l >= 0 else { return [] }
            out.append(l)
        }
        if out.count % 2 == 1 { out += out }
        return out.contains { $0 > 0 } ? out : []
    }

    // MARK: Paint servers

    /// A computed `fill`/`stroke` as a paint; `opacity` is fill-/stroke-opacity.
    private func paint(_ v: NNStyleValue, opacity: Double, _ s: NNComputedStyle, bbox: CGRect) -> NNSVGPaint? {
        let alpha = min(max(opacity, 0), 1)
        func solid(_ c: NNColor) -> NNSVGPaint? {
            var c = c
            c.a *= alpha
            return c.a > 0 ? .color(c) : nil
        }
        switch v {
        case .color(let c): return solid(c)
        case .keyword(let k):
            if k == "none" { return nil }
            let lower = k.lowercased()
            if lower == "context-fill" || lower == "context-stroke" { // the context element's paint (none without one)
                if let o = lower == "context-fill" ? contextPaint?.fillCurrent : contextPaint?.strokeCurrent {
                    var c = s.color
                    c.a *= min(max(o, 0), 1)
                    return solid(c)
                }
                if contextRef(v) != nil { return nil } // a paint server: set by resolve()
                guard let p = lower == "context-fill" ? contextPaint?.fill : contextPaint?.stroke else { return nil }
                if case .color(let c) = p { return solid(c) }
                return p
            }
            if lower.hasPrefix("context-") { return nil }
            if lower == "currentcolor" { return solid(s.color) }
            if lower.hasPrefix("url(") {
                if let server = element(reference: k), let p = paintServer(server, bbox: bbox, opacity: alpha) { return p }
                // the fallback after the reference: a color, none or currentColor
                guard let close = k.firstIndex(of: ")") else { return nil }
                let fallback = k[k.index(after: close)...].trimmingCharacters(in: .whitespaces)
                if fallback.isEmpty || fallback.lowercased() == "none" { return nil }
                if fallback.lowercased() == "currentcolor" { return solid(s.color) }
                return NNColor(css: fallback).flatMap(solid)
            }
            return NNColor(css: k).flatMap(solid)
        default:
            return nil
        }
    }

    private func paintServer(_ e: NNElement, bbox: CGRect, opacity: Double) -> NNSVGPaint? {
        switch e.tag {
        case "linearGradient", "radialGradient": return gradient(e, bbox: bbox, opacity: opacity)
        case "pattern": return guarded(e) { pattern(e, bbox: bbox, opacity: opacity) }
        default: return nil
        }
    }

    /// The element and the ones it inherits from by `href` (gradients, patterns).
    private func hrefChain(_ e: NNElement) -> [NNElement] {
        var chain = [e]
        var cur = e
        while chain.count < 8, let next = NNSVG.href(cur).flatMap({ element(reference: $0, from: cur) }), !chain.contains(where: { $0 === next }) {
            chain.append(next)
            cur = next
        }
        return chain
    }

    private func gradient(_ e: NNElement, bbox: CGRect, opacity: Double) -> NNSVGPaint? {
        let chain = hrefChain(e)
        // an empty value is not specified: it does not block the inheritance (pservers §13.2.2, §13.3.1)
        func attr(_ k: String) -> String? { chain.lazy.compactMap { NNSVG.string($0, k) }.first { !$0.trimmingCharacters(in: .whitespaces).isEmpty } }
        // stops: the first element of the chain that has any
        let stopElements = chain.lazy.map { $0.children.filter { $0.tag == "stop" } }.first { !$0.isEmpty } ?? []
        guard !stopElements.isEmpty else { return nil }
        var stops: [(offset: CGFloat, color: NNColor)] = []
        for stop in stopElements {
            let st = style(stop) ?? restyle(stop, nil, nil) ?? .initial
            var offset = NNSVG.string(stop, "offset").flatMap(NNSVG.fraction) ?? 0
            offset = min(max(offset, stops.last?.offset ?? 0), 1)
            var color: NNColor
            switch st[.stopColor] {
            case .color(let c): color = c
            case .keyword(let k): color = k.lowercased() == "currentcolor" ? st.color : NNColor(css: k) ?? .black
            default: color = .black
            }
            color.a *= min(max(NNSVG.opacity(st[.stopOpacity]), 0), 1) * opacity
            stops.append((offset, color))
        }
        if stops.count == 1 { return .color(stops[0].color) }
        // Display P3 stops (oklch() theme vars outside sRGB): Oklab, as Chrome interpolates non-legacy stops (CSS Color 4
        // §12.1), unpremultiplied as Chrome interpolates SVG stops (CoreGraphics does too: sRGB stops need nothing; a
        // premultiplied mix kept the opaque end's color, (136 211 0) for Chrome's (186 231 137) halfway from lime-500 to
        // `lime-50/10`: the chart library's area gradients): 8 pieces a segment, as CSS gradients' (NNBoxView+Effects)
        if stops.contains(where: { $0.color.displayP3 }) {
            var out: [(offset: CGFloat, color: NNColor)] = []
            for (k, s) in stops.enumerated() {
                if k > 0, s.offset - stops[k - 1].offset > 0.001 {
                    let x = stops[k - 1].color.oklab, y = s.color.oklab, a0 = stops[k - 1].color.a
                    for step in 1..<8 {
                        let t = Double(step) / 8
                        out.append((stops[k - 1].offset + (s.offset - stops[k - 1].offset) * CGFloat(t),
                                    NNColor(oklab: (x.0 + (y.0 - x.0) * t, x.1 + (y.1 - x.1) * t, x.2 + (y.2 - x.2) * t), alpha: a0 + (s.color.a - a0) * t)))
                    }
                }
                out.append(s)
            }
            stops = out
        }
        let userSpace = attr("gradientUnits") == "userSpaceOnUse"
        if !userSpace, bbox.width <= 0 || bbox.height <= 0 { return nil }
        let g = NNSVGGradient()
        g.radial = e.tag == "radialGradient"
        g.stops = stops
        g.spread = attr("spreadMethod") ?? "pad"
        func coordinate(_ k: String, _ d: String, _ axis: NNSVG.Axis) -> CGFloat {
            let t = attr(k) ?? d
            if userSpace { return NNSVG.length(t, axis: axis, viewport: viewport, fontSize: 16, rem: rem) ?? 0 }
            return NNSVG.boxFraction(t) ?? 0
        }
        if g.radial {
            g.cx = coordinate("cx", "50%", .x); g.cy = coordinate("cy", "50%", .y); g.r = coordinate("r", "50%", .other)
            g.fx = attr("fx") == nil ? g.cx : coordinate("fx", "50%", .x)
            g.fy = attr("fy") == nil ? g.cy : coordinate("fy", "50%", .y)
            g.fr = coordinate("fr", "0%", .other)
            if g.r <= 0 { return .color(stops[stops.count - 1].color) }
            // a focal circle as large as the end circle (SVG 2 §13.3.2: fr > r is r): the first stop inside, the last outside
            if g.fr >= g.r { g.fr = g.r * 0.9999 }
        } else {
            g.x1 = coordinate("x1", "0%", .x); g.y1 = coordinate("y1", "0%", .y)
            g.x2 = coordinate("x2", "100%", .x); g.y2 = coordinate("y2", "0%", .y)
            if g.x1 == g.x2 && g.y1 == g.y2 { return .color(stops[stops.count - 1].color) }
        }
        let own = attr("gradientTransform").map(NNSVG.transform) ?? .identity
        guard abs(own.a * own.d - own.b * own.c) > 1e-12 else { return nil } // not invertible: the fallback (CSS Transforms 1 §6)
        let box = userSpace ? .identity : CGAffineTransform(a: bbox.width, b: 0, c: 0, d: bbox.height, tx: bbox.minX, ty: bbox.minY)
        g.transform = own.concatenating(box)
        return .gradient(g)
    }

    private func pattern(_ e: NNElement, bbox: CGRect, opacity: Double) -> NNSVGPaint? {
        let chain = hrefChain(e)
        // an empty value is not specified: it does not block the inheritance (pservers §13.2.2, §13.3.1)
        func attr(_ k: String) -> String? { chain.lazy.compactMap { NNSVG.string($0, k) }.first { !$0.trimmingCharacters(in: .whitespaces).isEmpty } }
        let userSpace = attr("patternUnits") == "userSpaceOnUse"
        func coordinate(_ k: String, _ axis: NNSVG.Axis) -> CGFloat {
            let t = attr(k) ?? "0"
            if userSpace { return NNSVG.length(t, axis: axis, viewport: viewport, fontSize: 16, rem: rem) ?? 0 }
            let f = NNSVG.fraction(t) ?? 0
            switch (k, axis) {
            case ("x", _): return bbox.minX + f * bbox.width
            case ("y", _): return bbox.minY + f * bbox.height
            case (_, .x): return f * bbox.width
            default: return f * bbox.height
            }
        }
        let tile = CGRect(x: coordinate("x", .x), y: coordinate("y", .y), width: coordinate("width", .x), height: coordinate("height", .y))
        guard tile.width > 0, tile.height > 0,
              let owner = chain.first(where: { $0.children.contains { !$0.isText } }), let ps = style(owner) ?? restyle(owner, nil, nil) else { return nil }
        let p = NNSVGPattern()
        p.tile = CGRect(origin: .zero, size: tile.size)
        let own = attr("patternTransform").map(NNSVG.transform) ?? .identity
        guard abs(own.a * own.d - own.b * own.c) > 1e-12 else { return nil } // not invertible: the fallback
        p.transform = CGAffineTransform(translationX: tile.minX, y: tile.minY).concatenating(own)
        p.opacity = CGFloat(opacity)
        let content = NNSVGNode()
        let outer = viewport
        if let vb = chain.lazy.compactMap(NNSVG.viewBox).first {
            content.transform = NNSVG.viewBoxTransform(vb, attr("preserveAspectRatio"), into: p.tile)
            viewport = vb.size
        } else if attr("patternContentUnits") == "objectBoundingBox" {
            content.transform = CGAffineTransform(scaleX: bbox.width, y: bbox.height)
        }
        content.children = children(of: owner, style: ps, reparented: false)
        viewport = outer
        p.content = content
        return .pattern(p)
    }

    // MARK: Clipping and masking

    /// The bounding box of a node's content in its user space (fill geometry; for objectBoundingBox units).
    private func bounds(_ n: NNSVGNode) -> CGRect {
        if let s = n.shape { return s.path.boundingBoxOfPath }
        if let p = n.picture { return n.clips.first.map { $0.path.boundingBoxOfPath.intersection(p.rect) } ?? p.rect }
        var out = CGRect.null
        for c in n.children {
            let b = bounds(c)
            if !b.isNull { out = out.union(b.applying(c.transform)) }
        }
        return out
    }

    /// A `<clipPath>`'s clip region for an element whose bounding box is `bbox` (CSS Masking 1 §6.1): the union of its
    /// children's geometry — shapes, text and `<use>` of a shape or text (containers are not clip content) — each with
    /// its own clip-rule, transform (attribute or CSS, transform-origin and -box as drawn) and clip-path, then the
    /// clipPath's own transform/units and its clip-path (intersected when drawn). A single child is kept as it is;
    /// several, or a child's clip-path, are combined with path boolean operations (each part normalized by its rule).
    private func clipPaths(_ clip: NNElement, bbox: CGRect) -> [NNSVGClip]? {
        guard let cs = style(clip) ?? restyle(clip, nil, nil) else { return nil }
        return guarded(clip) { () -> [NNSVGClip]? in
            var parts: [NNSVGClip] = []
            for c in clip.children where !c.isText { parts += clipContent(c, cs, reparented: false) }
            // its transform: the attribute or CSS `transform` (Masking 1 §6.1, Transforms 1 §5), around its content's box
            let content = { parts.reduce(CGRect.null) { $0.union($1.path.boundingBoxOfPath) } }
            var transform = ownTransform(clip, cs, fill: content, stroke: content) ?? .identity
            if NNSVG.string(clip, "clipPathUnits") == "objectBoundingBox" {
                guard bbox.width > 0, bbox.height > 0 else { return nil }
                transform = transform.concatenating(CGAffineTransform(a: bbox.width, b: 0, c: 0, d: bbox.height, tx: bbox.minX, ty: bbox.minY))
            }
            var m = transform
            var out: [NNSVGClip]
            if parts.count == 1, let p = parts[0].path.copy(using: &m) {
                out = [NNSVGClip(path: p, evenOdd: parts[0].evenOdd)]
            } else {
                let union = NNSVGBuilder.union(parts)
                out = [NNSVGClip(path: union.copy(using: &m) ?? union, evenOdd: false)]
            }
            if let nested = referenced(cs[.clipPath]), nested.tag == "clipPath", let more = clipPaths(nested, bbox: bbox) { out += more }
            return out
        }
    }

    /// One child of a clipPath as clip geometry in its parent's user space (`clipPaths`).
    private func clipContent(_ e: NNElement, _ parent: NNComputedStyle, reparented: Bool) -> [NNSVGClip] {
        guard let s = styleOf(e, parent: parent, reparented: reparented), s.display != "none" else { return [] }
        let visible = s[.visibility].keyword ?? "visible" == "visible"
        let evenOdd = s[.clipRule].keyword == "evenodd"
        var local: [NNSVGClip] = []
        var offset = CGAffineTransform.identity // a use element's x/y: part of its transform (SVG 2 §5.6.2), after its clip-path
        switch e.tag {
        case "use":
            guard let ref = NNSVG.href(e).flatMap({ element(reference: $0, from: e) }), ref.tag == "text" || NNSVGBuilder.shapes.contains(ref.tag)
            else { return [] }
            let font = CGFloat(s.fontSize)
            let x = NNSVG.string(e, "x").flatMap { NNSVG.length($0, axis: .x, viewport: viewport, fontSize: font, rem: rem) } ?? 0
            let y = NNSVG.string(e, "y").flatMap { NNSVG.length($0, axis: .y, viewport: viewport, fontSize: font, rem: rem) } ?? 0
            offset = CGAffineTransform(translationX: x, y: y)
            local = clipContent(ref, s, reparented: true)
        case "text":
            guard visible else { return [] }
            for c in text(e, s, reparented: reparented).children {
                var m = c.transform
                if let sh = c.shape, let p = sh.path.copy(using: &m) { local.append(NNSVGClip(path: p, evenOdd: evenOdd)) }
            }
        default:
            guard NNSVGBuilder.shapes.contains(e.tag), visible, let path = geometry(e, s) else { return [] }
            local = [NNSVGClip(path: path, evenOdd: evenOdd)]
        }
        guard !local.isEmpty else { return [] }
        let box = local.reduce(CGRect.null) { $0.union($1.path.boundingBoxOfPath) }
        if let c = referenced(s[.clipPath]), c.tag == "clipPath" { // the child's own clip-path, in its user space
            let clips = clipPaths(c, bbox: box) ?? []
            var region = NNSVGBuilder.union(local)
            for k in clips { region = region.intersection(k.path.normalized(using: k.evenOdd ? .evenOdd : .winding)) }
            local = clips.isEmpty || region.isEmpty ? [] : [NNSVGClip(path: region, evenOdd: false)]
        }
        let own = ownTransform(e, s, fill: { box }, stroke: { box })
        guard own != nil || !offset.isIdentity else { return local }
        var m = offset.concatenating(own ?? .identity)
        return local.compactMap { c in c.path.copy(using: &m).map { NNSVGClip(path: $0, evenOdd: c.evenOdd) } }
    }

    nonisolated static let shapes: Set<String> = ["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]

    /// The union of clip parts as one nonzero path (each normalized by its own rule).
    nonisolated static func union(_ parts: [NNSVGClip]) -> CGPath {
        guard let first = parts.first else { return CGPath(rect: .zero, transform: nil) } // nothing (CG ignores an empty clip path)
        if parts.count == 1, !first.evenOdd { return first.path }
        return parts.dropFirst().reduce(first.path.normalized(using: first.evenOdd ? .evenOdd : .winding)) {
            $0.union($1.path, using: $1.evenOdd ? .evenOdd : .winding)
        }
    }

    private func mask(_ m: NNElement, bbox: CGRect) -> NNSVGMask? {
        guard let ms = style(m) ?? restyle(m, nil, nil) else { return nil }
        return guarded(m) { () -> NNSVGMask? in
            let font = CGFloat(ms.fontSize)
            let userSpace = NNSVG.string(m, "maskUnits") == "userSpaceOnUse"
            func coordinate(_ k: String, _ d: String, _ axis: NNSVG.Axis) -> CGFloat {
                let t = NNSVG.string(m, k) ?? d
                if userSpace { return NNSVG.length(t, axis: axis, viewport: viewport, fontSize: font, rem: rem) ?? 0 }
                let f = NNSVG.fraction(t) ?? 0
                switch (k, axis) {
                case ("x", _): return bbox.minX + f * bbox.width
                case ("y", _): return bbox.minY + f * bbox.height
                case (_, .x): return f * bbox.width
                default: return f * bbox.height
                }
            }
            if !userSpace, bbox.width <= 0 || bbox.height <= 0 { return nil }
            let out = NNSVGMask()
            out.alpha = ms[.maskType].keyword == "alpha"
            out.rect = CGRect(x: coordinate("x", "-10%", .x), y: coordinate("y", "-10%", .y),
                              width: coordinate("width", "120%", .x), height: coordinate("height", "120%", .y))
            let content = NNSVGNode()
            if NNSVG.string(m, "maskContentUnits") == "objectBoundingBox" {
                content.transform = CGAffineTransform(a: bbox.width, b: 0, c: 0, d: bbox.height, tx: bbox.minX, ty: bbox.minY)
            }
            content.children = children(of: m, style: ms, reparented: false)
            out.content = content
            return out
        }
    }

    // MARK: Filters

    /// A node's `filter` list as filter graphs in its user space: url(#id) of a <filter> element, and CSS filter functions
    /// as their primitives (Filter Effects 1 §12); nil: none (also when a url() names no filter element: §5, the whole
    /// list is ignored). A filter whose region is empty hides the node.
    fileprivate func filters(_ n: NNSVGNode, _ s: NNComputedStyle, urlsOnly: Bool = false) -> [NNSVGFilter]? {
        guard let list = s[.filter].list, !list.isEmpty else { return nil }
        let bbox = bounds(n)
        var out: [NNSVGFilter] = []
        for f in list {
            guard let parts = f.list, let name = parts.first?.keyword else { continue }
            if name == "url" {
                guard let ref = parts.dropFirst().first?.keyword.flatMap({ element(reference: $0) }), ref.tag == "filter" else { return nil }
                out.append(guarded(ref) { filter(ref, bbox: bbox) } ?? NNSVGFilter())
            } else if !urlsOnly, let g = function(name, Array(parts.dropFirst()), bbox: paintBounds(n), s) {
                out.append(g)
            }
        }
        return out.isEmpty ? nil : out
    }

    /// The bounding box with strokes (a CSS filter function's region before its own outsets).
    private func paintBounds(_ n: NNSVGNode) -> CGRect { Self.paintedBounds(n) }

    /// A node's bounding box with strokes in its own coordinates (its children's transforms applied, not its own):
    /// NNInlineSVGView's `overflow: visible` picture area past the box.
    static func paintedBounds(_ n: NNSVGNode) -> CGRect {
        if let s = n.shape {
            let b = s.path.boundingBoxOfPath
            return s.stroke == nil ? b : b.insetBy(dx: -s.lineWidth / 2, dy: -s.lineWidth / 2)
        }
        var out = CGRect.null
        for c in n.children {
            let b = paintedBounds(c)
            if !b.isNull { out = out.union(b.applying(c.transform)) }
        }
        return out
    }

    /// A CSS filter function on SVG content as a one-primitive graph (sRGB) over the painted box and its blur/offset.
    private func function(_ name: String, _ args: [NNStyleValue], bbox: CGRect, _ s: NNComputedStyle) -> NNSVGFilter? {
        guard !bbox.isNull else { return nil }
        let p: NNSVGFilterPrimitive
        var outset: CGFloat = 0
        switch name {
        case "blur":
            let r = NNSVG.length(args.first ?? .number(0), viewport: viewport, fontSize: CGFloat(s.fontSize), rem: rem) ?? 0
            p = NNSVGFilterPrimitive("feGaussianBlur"); p.values = [r, r]; outset = 3 * r
        case "drop-shadow":
            guard args.count == 4 else { return nil }
            let x = CGFloat(args[0].number ?? 0), y = CGFloat(args[1].number ?? 0), b = CGFloat(args[2].number ?? 0) / 2
            p = NNSVGFilterPrimitive("feDropShadow"); p.values = [x, y, b, b]
            if case .color(let c) = args[3] { p.color = c }
            outset = 3 * b + max(abs(x), abs(y))
        default:
            guard let v = args.first?.number, let m = NNColorMatrix(function: name, v) else { return nil }
            p = NNSVGFilterPrimitive("feColorMatrix"); p.mode = "matrix"
            p.values = [m.m[0], m.m[1], m.m[2], 0, m.m[3], m.m[4], m.m[5], m.m[6], 0, m.m[7], m.m[8], m.m[9], m.m[10], 0, m.m[11],
                        0, 0, 0, m.alpha, 0].map { CGFloat($0) }
        }
        p.linear = false
        let f = NNSVGFilter()
        f.region = bbox.insetBy(dx: -outset, dy: -outset)
        p.subregion = f.region
        f.primitives = [p]
        return f
    }

    /// A <filter> element's graph for a node of bounding box `bbox`.
    private func filter(_ fe: NNElement, bbox: CGRect) -> NNSVGFilter? {
        let fs = style(fe) ?? restyle(fe, nil, nil) ?? .initial
        let font = CGFloat(fs.fontSize)
        let out = NNSVGFilter()
        let userSpace = NNSVG.string(fe, "filterUnits") == "userSpaceOnUse"
        let primitiveBox = NNSVG.string(fe, "primitiveUnits") == "objectBoundingBox"
        if (!userSpace || primitiveBox), bbox.isNull || bbox.width <= 0 || bbox.height <= 0 { return out } // empty region
        func len(_ t: String, _ axis: NNSVG.Axis, box: Bool, origin: Bool = false) -> CGFloat? {
            guard box else { return NNSVG.length(t, axis: axis, viewport: viewport, fontSize: font, rem: rem) }
            // objectBoundingBox: a % or a number is a fraction of the box; a length with units (`1em`) counts in user
            // units as that number (SVG 2 §8.11, Chrome)
            // (a calc()'s % is of the unit box: `calc(25% + 0.25px)` is 0.5, as Chrome)
            let pct = t.trimmingCharacters(in: .whitespaces).hasSuffix("%"), calc = t.hasSuffix(")")
            guard let f = pct ? NNSVG.fraction(t) : NNSVG.length(t, axis: axis, viewport: calc ? CGSize(width: 1, height: 1) : viewport, fontSize: font, rem: rem) else { return nil }
            switch axis {
            case .x: return (origin ? bbox.minX : 0) + f * bbox.width
            case .y: return (origin ? bbox.minY : 0) + f * bbox.height
            case .other: return f * sqrt((bbox.width * bbox.width + bbox.height * bbox.height) / 2)
            }
        }
        func attr(_ e: NNElement, _ k: String) -> String? { NNSVG.string(e, k) ?? NNSVG.string(e, NNCSSText.camel(k)) }
        out.region = CGRect(x: len(attr(fe, "x") ?? "-10%", .x, box: !userSpace, origin: true) ?? 0,
                            y: len(attr(fe, "y") ?? "-10%", .y, box: !userSpace, origin: true) ?? 0,
                            width: len(attr(fe, "width") ?? "120%", .x, box: !userSpace) ?? 0,
                            height: len(attr(fe, "height") ?? "120%", .y, box: !userSpace) ?? 0)
        guard out.region.width > 0, out.region.height > 0 else { out.region = .zero; return out }
        // a number list of a primitive in user units (primitiveUnits objectBoundingBox: fractions of the box)
        func numbers(_ e: NNElement, _ k: String) -> [CGFloat]? { attr(e, k).map(NNSVG.numbers) }
        func scaled(_ v: CGFloat, _ axis: NNSVG.Axis) -> CGFloat { primitiveBox ? v * (axis == .x ? bbox.width : bbox.height) : v }
        // flood-color and flood-opacity, color-interpolation-filters: properties (attributes, style, sheets; the last inherited)
        func flood(_ s: NNComputedStyle) -> NNColor {
            var c: NNColor
            switch s[.floodColor] {
            case .color(let v): c = v
            case .keyword(let k): c = k.lowercased() == "currentcolor" ? s.color : NNColor(css: k) ?? .black
            default: c = .black
            }
            c.a *= min(max(NNSVG.opacity(s[.floodOpacity]), 0), 1)
            return c
        }
        // a color from currentcolor taints the primitive (Filter Effects 1 §6: it may come from :visited)
        // (the computed value, else the element's own text: a color-mix() with currentcolor is resolved by the cascade)
        func tainting(_ v: NNStyleValue, _ e: NNElement, _ name: String) -> Bool {
            if case .keyword(let k) = v, k.lowercased().contains("currentcolor") { return true }
            let camel = NNCSSText.camel(name)
            var texts = [NNSVG.string(e, name), NNSVG.string(e, camel)].compactMap { $0 }
            switch e.props["style"] {
            case .object(let o)?: if let t = o[camel]?.string { texts.append(t) }
            case .string(let t)?: if t.lowercased().contains(name) { texts.append(t) }
            default: break
            }
            return texts.contains { $0.lowercased().contains("currentcolor") }
        }
        for c in fe.children where !c.isText && c.tag.hasPrefix("fe") {
            let p = NNSVGFilterPrimitive(c.tag)
            let cs = style(c) ?? restyle(c, fs, nil) ?? fs
            p.tainted = (c.tag == "feFlood" || c.tag == "feDropShadow") && tainting(cs[.floodColor], c, "flood-color")
                || (c.tag == "feDiffuseLighting" || c.tag == "feSpecularLighting") && tainting(cs[.lightingColor], c, "lighting-color")
            p.input = attr(c, "in"); p.input2 = attr(c, "in2"); p.result = attr(c, "result")
            p.linear = cs[.colorInterpolationFilters].keyword?.lowercased() == "linearrgb"
            // the subregion: x/y/width/height, else the filter region's
            let r = out.region
            p.subregion = CGRect(x: attr(c, "x").flatMap { len($0, .x, box: primitiveBox, origin: true) } ?? r.minX,
                                 y: attr(c, "y").flatMap { len($0, .y, box: primitiveBox, origin: true) } ?? r.minY,
                                 width: attr(c, "width").flatMap { len($0, .x, box: primitiveBox) } ?? r.width,
                                 height: attr(c, "height").flatMap { len($0, .y, box: primitiveBox) } ?? r.height)
            switch c.tag {
            case "feFlood": p.color = flood(cs)
            case "feOffset": p.values = [scaled(numbers(c, "dx")?.first ?? 0, .x), scaled(numbers(c, "dy")?.first ?? 0, .y)]
            case "feGaussianBlur", "feDropShadow":
                let d = numbers(c, "stdDeviation") ?? [c.tag == "feDropShadow" ? 2 : 0]
                let sx = d.first ?? 0, sy = d.count > 1 ? d[1] : sx
                p.values = [scaled(sx, .x), scaled(sy, .y)]
                if c.tag == "feDropShadow" {
                    p.values = [scaled(numbers(c, "dx")?.first ?? 2, .x), scaled(numbers(c, "dy")?.first ?? 2, .y)] + p.values
                    p.color = flood(cs)
                }
            case "feColorMatrix":
                p.mode = attr(c, "type") ?? "matrix"
                p.values = numbers(c, "values") ?? []
            case "feComposite":
                p.mode = attr(c, "operator") ?? "over"
                p.values = ["k1", "k2", "k3", "k4"].map { numbers(c, $0)?.first ?? 0 }
            case "feBlend": p.mode = attr(c, "mode") ?? "normal"
            case "feMerge": p.inputs = c.children.filter { $0.tag == "feMergeNode" }.map { attr($0, "in") }
            case "feComponentTransfer":
                p.functions = ["feFuncR", "feFuncG", "feFuncB", "feFuncA"].map { tag in
                    guard let fn = c.children.last(where: { $0.tag == tag }) else { return ("identity", []) }
                    let type = attr(fn, "type") ?? "identity"
                    if type == "table" || type == "discrete" { return (type, numbers(fn, "tableValues") ?? []) }
                    let n = { (k: String, d: CGFloat) in numbers(fn, k)?.first ?? d }
                    return (type, [n("slope", 1), n("intercept", 0), n("amplitude", 1), n("exponent", 1), n("offset", 0)])
                }
            case "feTurbulence":
                // negative frequencies are an error: the initial 0 (as Chrome); octaves and seed as integers
                var f = numbers(c, "baseFrequency") ?? [0]
                if f.isEmpty || f.contains(where: { $0 < 0 }) || f.count > 2 { f = [0] }
                let octaves = numbers(c, "numOctaves")?.first ?? 1, seed = numbers(c, "seed")?.first ?? 0
                p.mode = attr(c, "type") == "fractalNoise" ? "fractalNoise" : "turbulence"
                p.values = [f[0], f.count > 1 ? f[1] : f[0], max(octaves.rounded(.towardZero), 0), seed.rounded(.towardZero),
                            attr(c, "stitchTiles") == "stitch" ? 1 : 0]
            case "feMorphology":
                p.mode = attr(c, "operator") == "dilate" ? "dilate" : "erode"
                let r = numbers(c, "radius") ?? [0]
                let rx = r.first ?? 0, ry = r.count > 1 ? r[1] : rx
                p.values = [scaled(rx, .x), scaled(ry, .y)]
            case "feConvolveMatrix":
                let order = numbers(c, "order") ?? [3]
                let ox = (order.first ?? 3).rounded(.towardZero), oy = order.count > 1 ? order[1].rounded(.towardZero) : ox
                let kernel = numbers(c, "kernelMatrix") ?? []
                let sum = kernel.reduce(0, +)
                let divisor = numbers(c, "divisor")?.first.flatMap { $0 == 0 ? nil : $0 } ?? (sum == 0 ? 1 : sum)
                p.values = kernel
                p.mode = attr(c, "edgeMode") ?? "duplicate"
                p.params = [ox, oy, numbers(c, "targetX")?.first ?? (ox / 2).rounded(.down), numbers(c, "targetY")?.first ?? (oy / 2).rounded(.down),
                            divisor, numbers(c, "bias")?.first ?? 0, attr(c, "preserveAlpha") == "true" ? 1 : 0]
            case "feDisplacementMap":
                p.values = [scaled(numbers(c, "scale")?.first ?? 0, .x)]
                p.mode = String((attr(c, "xChannelSelector") ?? "A").prefix(1) + (attr(c, "yChannelSelector") ?? "A").prefix(1))
            case "feDiffuseLighting", "feSpecularLighting":
                let specular = c.tag == "feSpecularLighting"
                p.values = [numbers(c, "surfaceScale")?.first ?? 1, numbers(c, specular ? "specularConstant" : "diffuseConstant")?.first ?? 1,
                            specular ? numbers(c, "specularExponent")?.first ?? 1 : 1]
                switch cs[.lightingColor] {
                case .color(let v): p.color = v
                case .keyword(let k): p.color = k.lowercased() == "currentcolor" ? cs.color : NNColor(css: k) ?? .white
                default: p.color = .white
                }
                if let l = c.children.first(where: { ["feDistantLight", "fePointLight", "feSpotLight"].contains($0.tag) }) {
                    let n = { (k: String, d: CGFloat) in numbers(l, k)?.first ?? d }
                    // positions in user space (primitiveUnits objectBoundingBox: fractions of the box)
                    func px(_ k: String) -> CGFloat { primitiveBox ? bbox.minX + n(k, 0) * bbox.width : n(k, 0) }
                    func py(_ k: String) -> CGFloat { primitiveBox ? bbox.minY + n(k, 0) * bbox.height : n(k, 0) }
                    func pz(_ k: String) -> CGFloat { primitiveBox ? n(k, 0) * sqrt((bbox.width * bbox.width + bbox.height * bbox.height) / 2) : n(k, 0) }
                    switch l.tag {
                    case "feDistantLight": p.light = ("distant", [n("azimuth", 0), n("elevation", 0)])
                    case "fePointLight": p.light = ("point", [px("x"), py("y"), pz("z")])
                    default: p.light = ("spot", [px("x"), py("y"), pz("z"), px("pointsAtX"), py("pointsAtY"), pz("pointsAtZ"), n("specularExponent", 1),
                                                 numbers(l, "limitingConeAngle")?.first ?? .nan])
                    }
                }
            case "feImage":
                if let ref = NNSVG.href(c).flatMap({ element(reference: $0, from: c) }), let node = node(ref, parent: fs, reparented: true) {
                    let wrap = NNSVGNode()
                    wrap.children = [node]
                    // an element is drawn in the filtered node's user space, moved by the subregion's x/y when given
                    wrap.transform = CGAffineTransform(translationX: attr(c, "x") == nil ? 0 : p.subregion.minX,
                                                       y: attr(c, "y") == nil ? 0 : p.subregion.minY)
                    p.image = wrap
                } else if let href = NNSVG.href(c), !href.hasPrefix("#"), NNSVG.reference(href) == nil, NNSVG.isSVGSource(href) {
                    // an SVG document (`data:image/svg+xml,…`, a .svg URL): its content fitted into the subregion by
                    // preserveAspectRatio, as `<image>` draws it (Filter Effects 1 §15.17)
                    guard let f = loadFile(href, file(of: c)), let rs = f.style(f.root) else { break }
                    files[ObjectIdentifier(f.root)] = f
                    let natural = NNSVG.viewBox(f.root) ?? CGRect(origin: .zero, size: NNSVG.intrinsicSize(f.root, available: .infinity))
                    guard natural.width > 0, natural.height > 0 else { break }
                    let content = NNSVGNode(), outer = viewport
                    viewport = natural.size
                    content.children = children(of: f.root, style: rs, reparented: false)
                    viewport = outer
                    content.transform = NNSVG.viewBoxTransform(natural, attr(c, "preserveAspectRatio"), into: p.subregion)
                    let wrap = NNSVGNode()
                    wrap.children = [content]
                    wrap.clips = [NNSVGClip(path: CGPath(rect: p.subregion, transform: nil), evenOdd: false)]
                    p.image = wrap
                } else if let href = NNSVG.href(c), !href.hasPrefix("#"), NNSVG.reference(href) == nil,
                          let image = loadImage(href, file(of: c)), image.width > 0, image.height > 0 {
                    // a picture (SVG 2 §16.2's image rules): fitted into the subregion by preserveAspectRatio
                    let natural = CGRect(x: 0, y: 0, width: image.width, height: image.height)
                    let t = NNSVG.viewBoxTransform(natural, attr(c, "preserveAspectRatio"), into: p.subregion)
                    let wrap = NNSVGNode()
                    wrap.picture = (image, natural.applying(t))
                    p.image = wrap
                }
            default: break
            }
            out.primitives.append(p)
        }
        return out
    }

    // MARK: Markers

    /// Marker instances at the vertices of a path, line, polyline or polygon (`marker-start`, `-mid`, `-end`).
    private func markers(_ e: NNElement, _ path: CGPath, _ s: NNComputedStyle, strokeWidth: CGFloat, nonScaling: Bool) -> [NNSVGNode] {
        let none = NNStyleValue.keyword("none")
        if s[.markerStart] == none && s[.markerMid] == none && s[.markerEnd] == none { return [] }
        let refs = [s[.markerStart], s[.markerMid], s[.markerEnd]].map { referenced($0).flatMap { $0.tag == "marker" ? $0 : nil } }
        guard refs.contains(where: { $0 != nil }) else { return [] }
        let vertices: [NNSVGPath.Vertex]
        if e.tag == "path" {
            vertices = NNSVGPath.parseWithVertices(NNSVG.string(e, "d") ?? "").1
        } else if e.tag == "line" {
            let font = CGFloat(s.fontSize)
            func len(_ k: String, _ axis: NNSVG.Axis) -> CGFloat { NNSVG.string(e, k).flatMap { NNSVG.length($0, axis: axis, viewport: viewport, fontSize: font, rem: rem) } ?? 0 }
            vertices = NNSVGPath.vertices([CGPoint(x: len("x1", .x), y: len("y1", .y)), CGPoint(x: len("x2", .x), y: len("y2", .y))], closed: false)
        } else {
            let v = NNSVG.numbers(NNSVG.string(e, "points") ?? "")
            vertices = NNSVGPath.vertices(stride(from: 0, to: v.count - 1, by: 2).map { CGPoint(x: v[$0], y: v[$0 + 1]) }, closed: e.tag == "polygon")
        }
        guard !vertices.isEmpty else { return [] }
        var out: [NNSVGNode] = []
        for (i, v) in vertices.enumerated() {
            let which = i == 0 ? 0 : i == vertices.count - 1 ? 2 : 1
            guard let m = refs[which], let node = marker(m, at: v, start: i == 0, strokeWidth: strokeWidth, nonScaling: nonScaling) else { continue }
            out.append(node)
        }
        return out
    }

    private func marker(_ m: NNElement, at v: NNSVGPath.Vertex, start: Bool, strokeWidth: CGFloat, nonScaling: Bool) -> NNSVGNode? {
        guard let ms = style(m) ?? restyle(m, nil, nil) else { return nil }
        return guarded(m) { () -> NNSVGNode? in
            let font = CGFloat(ms.fontSize)
            func len(_ k: String, _ d: CGFloat, _ axis: NNSVG.Axis) -> CGFloat {
                NNSVG.string(m, k).flatMap { NNSVG.length($0, axis: axis, viewport: viewport, fontSize: font, rem: rem) } ?? d
            }
            let w = len("markerWidth", 3, .x), h = len("markerHeight", 3, .y)
            guard w > 0, h > 0 else { return nil }
            var angle: CGFloat = 0
            switch NNSVG.string(m, "orient") ?? "0" {
            case "auto": angle = v.angle
            case "auto-start-reverse": angle = start ? v.angle + .pi : v.angle
            case let o: angle = NNSVG.angle(o) ?? 0
            }
            let userSpace = NNSVG.string(m, "markerUnits") == "userSpaceOnUse"
            let scale = userSpace ? 1 : strokeWidth
            let vb = NNSVG.viewBox(m)
            let toViewport = vb.map { NNSVG.viewBoxTransform($0, NNSVG.string(m, "preserveAspectRatio"), into: CGRect(x: 0, y: 0, width: w, height: h)) } ?? .identity
            let ref = CGPoint(x: len("refX", 0, .x), y: len("refY", 0, .y)).applying(toViewport)
            let n = NNSVGNode()
            n.transform = CGAffineTransform(translationX: -ref.x, y: -ref.y)
                .concatenating(CGAffineTransform(scaleX: scale, y: scale))
                .concatenating(CGAffineTransform(rotationAngle: angle))
                .concatenating(CGAffineTransform(translationX: v.point.x, y: v.point.y))
            let content = NNSVGNode()
            content.transform = toViewport
            let outer = viewport
            viewport = vb?.size ?? CGSize(width: w, height: h)
            content.children = children(of: m, style: ms, reparented: false)
            viewport = outer
            n.children = [content]
            if nonScaling, !userSpace { n.markerAnchor = v.point }
            // the marker's viewport clips it unless its overflow is visible or auto (hidden by default: NNInlineStyle.markerOverflow;
            // the attribute, its style attribute or a rule)
            if !["visible", "auto"].contains(ms[.overflowX].keyword ?? "") {
                n.clips = [NNSVGClip(path: CGPath(rect: CGRect(x: 0, y: 0, width: w, height: h), transform: nil), evenOdd: false)]
            }
            return n
        }
    }

    // MARK: Text

    /// One laid-out run of a text element: characters of one element, positioned together.
    private struct Run {
        var text: String
        var style: NNComputedStyle
        /// The innermost element of its characters (text, tspan), for hit testing.
        var element: NNElement?
        var x: CGFloat, y: CGFloat
        var chunk: Int
        var width: CGFloat = 0
        var path: CGPath?
        /// On a textPath: the path, and the run's grapheme clusters (outline at the run's origin, x, advance).
        var onPath: OnPath?
        var clusters: [(path: CGPath, x: CGFloat, advance: CGFloat)] = []
        /// The opacity of its tspan/textPath/a ancestors (the text element's own is its group's), multiplied
        var opacity: CGFloat = 1
        /// textLength: its clusters laid out apart (`spacing`, added per character), or its glyphs stretched (`stretch`)
        var clustered = false, spacing: CGFloat = 0, stretch: CGFloat = 1
        /// The `rotate` attribute (SVG 2 §11.4): each character's supplemental rotation in degrees (one per scalar), and
        /// whether any is not 0 (then its clusters are placed one by one, each turned about its origin on the baseline)
        var rotations: [CGFloat] = [], rotated = false
        /// The styles of its elements that declare text-decoration lines (outermost first), and its glyphs' shift from
        /// the alphabetic baseline (dominant-baseline)
        var decorations: [NNComputedStyle] = []
        var shift: CGFloat = 0
    }

    /// A run's text decorations of the element styled `ds` (SVG 2 §11.12: filled and stroked as that element's text), where
    /// Blink places them, in user units: the thickness a tenth of the font size (or text-decoration-thickness), an
    /// underline's top half of it below the baseline (or text-underline-offset), an overline's top at the ascent, a
    /// line-through centred a third of the ascent above the baseline. `under`: underlines and overlines (painted before
    /// the glyphs), else line-throughs (after). Solid lines only.
    private func decorationPath(_ r: Run, _ ds: NNComputedStyle, under: Bool) -> CGPath? {
        let line = ds[.textDecorationLine].keyword ?? "none"
        let size = CGFloat(ds.fontSize)
        let ascent = (fonts?.font(for: ds) ?? UIFont.systemFont(ofSize: size)).ascender
        let t = ds[.textDecorationThickness].number.map { CGFloat($0) } ?? size / 10
        guard t > 0, r.width > 0 else { return nil }
        let p = CGMutablePath()
        func band(_ top: CGFloat) { p.addRect(CGRect(x: r.x, y: r.y + r.shift + top, width: r.width, height: t)) }
        if under {
            // (dominant-baseline: central: at the em box's bottom, y + half the font size, as Blink draws it, measured)
            let auto = r.style[.dominantBaseline].keyword == "central" ? size / 2 - r.shift : t / 2
            if line.contains("underline") { band(ds[.textUnderlineOffset].number.map { CGFloat($0) } ?? auto) }
            if line.contains("overline") { band(-ascent) }
        } else if line.contains("line-through") {
            band(-ascent / 3 - t / 2)
        }
        return p.isEmpty ? nil : p
    }

    /// A textPath's path in the text's user space (SVG 2 §11.8.1: its `path` attribute, else the shape `href` names,
    /// with that shape's transform), measured, and where its text starts along it (`startOffset`: a percentage of the
    /// length, else a length scaled by the shape's `pathLength`); `side="right"` reverses the direction.
    private final class OnPath {
        let measure: NNSVGPathMeasure, start: CGFloat, reversed: Bool
        init(_ measure: NNSVGPathMeasure, _ start: CGFloat, _ reversed: Bool) { self.measure = measure; self.start = start; self.reversed = reversed }
    }

    private func onPath(_ tp: NNElement, _ s: NNComputedStyle) -> OnPath? {
        var path: CGPath?
        var scale: CGFloat = 1
        if let d = NNSVG.string(tp, "path") {
            let p = NNSVGPath.parse(d)
            if !p.isEmpty { path = p }
        }
        if path == nil, let ref = NNSVG.href(tp).flatMap({ element(reference: $0, from: tp) }),
           let g = geometry(ref, style(ref) ?? s) {
            // the shape's own transform: its attribute or CSS transform, around its transform-origin (as it is drawn)
            let box = g.boundingBoxOfPath
            var m = ownTransform(ref, style(ref) ?? s, fill: { box }, stroke: { box }) ?? .identity
            path = g.copy(using: &m)
            if let pl = NNSVG.string(ref, "pathLength").flatMap({ Double($0) }), pl >= 0 {
                scale = pl == 0 ? .infinity : NNSVGPathMeasure(g).length / CGFloat(pl)
            }
        }
        guard let path else { return nil }
        let measure = NNSVGPathMeasure(path)
        var start: CGFloat = 0
        if let o = NNSVG.string(tp, "startOffset")?.trimmingCharacters(in: .whitespaces) {
            if o.hasSuffix("%") { start = (NNSVG.fraction(o) ?? 0) * measure.length }
            else if let l = NNSVG.length(o, axis: .other, viewport: viewport, fontSize: CGFloat(s.fontSize), rem: rem), l != 0 { start = l * scale }
        }
        return OnPath(measure, start, NNSVG.string(tp, "side") == "right")
    }

    /// `<text>`: its characters (whitespace collapsed as CSS `white-space: normal`), positioned by the x/y/dx/dy lists of
    /// the text and its tspans (the innermost element with a value at a character's index wins), laid out in runs with
    /// the platform's text shaping, shifted per chunk for `text-anchor`; one shape per run.
    private func text(_ e: NNElement, _ s: NNComputedStyle, reparented: Bool) -> NNSVGNode {
        // characters with their element chain
        struct Char { let scalar: Unicode.Scalar; let owners: [(NNElement, NNComputedStyle, Int)]; let textPath: NNElement? } // element, style, index within it
        var chars: [Char] = []
        var counts: [ObjectIdentifier: Int] = [:]
        var lastSpace = true
        func collect(_ el: NNElement, _ st: NNComputedStyle, _ owners: [(NNElement, NNComputedStyle)]) {
            for c in el.children {
                if c.isText {
                    // text-transform (CSS Text 3 §2.1): uppercase, lowercase, a word's first letter for capitalize
                    let tt = st[.textTransform].keyword
                    let raw = c.text ?? ""
                    let text = tt == "uppercase" ? raw.uppercased() : tt == "lowercase" ? raw.lowercased() : raw
                    for u0 in text.unicodeScalars {
                        let space = u0 == " " || u0 == "\n" || u0 == "\t" || u0 == "\r"
                        if space && lastSpace { continue }
                        let u = tt == "capitalize" && lastSpace && !space ? (String(u0).uppercased().unicodeScalars.first ?? u0) : u0
                        lastSpace = space
                        var list: [(NNElement, NNComputedStyle, Int)] = []
                        for (o, os) in owners {
                            let k = ObjectIdentifier(o)
                            list.append((o, os, counts[k] ?? 0))
                            counts[k, default: 0] += 1
                        }
                        chars.append(Char(scalar: space ? " " : u, owners: list, textPath: owners.last { $0.0.tag == "textPath" }?.0))
                    }
                } else if c.tag == "tspan" || c.tag == "textPath" || c.tag == "a" {
                    guard let cs = styleOf(c, parent: st, reparented: reparented), cs.display != "none" else { continue }
                    collect(c, cs, owners + [(c, cs)])
                }
            }
        }
        collect(e, s, [(e, s)])
        while chars.last?.scalar == " " { chars.removeLast() } // trailing space of the text element
        let group = NNSVGNode()
        guard !chars.isEmpty else { return group }
        let viewportSize = viewport
        func value(_ owners: [(NNElement, NNComputedStyle, Int)], _ key: String, _ axis: NNSVG.Axis) -> CGFloat? {
            for (o, os, i) in owners.reversed() {
                guard let t = NNSVG.string(o, key) else { continue }
                let parts = t.split(whereSeparator: { $0 == " " || $0 == "," })
                if i < parts.count { return NNSVG.length(String(parts[i]), axis: axis, viewport: viewportSize, fontSize: CGFloat(os.fontSize), rem: rem) }
            }
            return nil
        }
        // the rotate attribute on <text> and <tspan> (SVG 2 §11.10.2.4): the innermost element with a list gives the character its value at its index, or its
        // last value past the list's end
        func rotation(_ owners: [(NNElement, NNComputedStyle, Int)]) -> CGFloat {
            for (o, _, i) in owners.reversed() {
                guard let t = NNSVG.string(o, "rotate") else { continue }
                let v = NNSVG.numbers(t)
                if !v.isEmpty { return v[min(i, v.count - 1)] }
            }
            return 0
        }
        // textLength on the text element (SVG 2 §11.7.2; not on a textPath): lengthAdjust spacing or spacingAndGlyphs
        let textLength = NNSVG.string(e, "textLength").flatMap { NNSVG.length($0, axis: .x, viewport: viewport, fontSize: CGFloat(s.fontSize), rem: rem) }
            .flatMap { $0 >= 0 ? $0 : nil }
        let stretches = NNSVG.string(e, "lengthAdjust") == "spacingAndGlyphs"
        // runs: a new one at each character with a position of its own or another element than the previous one's
        var runs: [Run] = []
        var penX: CGFloat = 0, penY: CGFloat = 0, chunk = 0
        var current: Run?
        func finish() {
            guard var r = current else { return }
            if r.rotated { r.clustered = true }
            layout(&r)
            penX = r.x + r.width
            penY = r.y
            runs.append(r)
            current = nil
        }
        // a textPath starts a chunk at its start offset; inside it x and dx are along the path, dy across it (y is ignored)
        var textPath: NNElement?, path: OnPath?
        for c in chars {
            if c.textPath !== textPath {
                finish()
                textPath = c.textPath
                path = textPath.flatMap { tp in onPath(tp, c.owners.last { $0.0 === tp }?.1 ?? s) }
                penX = path?.start ?? penX; penY = 0; chunk += 1
            }
            if textPath != nil, path == nil { continue } // no path: its text is not rendered
            let positioned = textPath.map { tp in Array(c.owners.drop { $0.0 !== tp }) } ?? c.owners
            let x = value(positioned, "x", .x).map { $0 + (path?.start ?? 0) }, y = path == nil ? value(c.owners, "y", .y) : nil
            let dx = value(positioned, "dx", .x), dy = value(positioned, "dy", .y)
            let owner = c.owners[c.owners.count - 1]
            if current == nil || x != nil || y != nil || dx != nil || dy != nil || current?.style != owner.1 {
                finish()
                if x != nil || y != nil { chunk += 1 }
                current = Run(text: "", style: owner.1, element: recordsElements && !reparented ? owner.0 : nil,
                              x: (x ?? penX) + (dx ?? 0), y: (y ?? penY) + (dy ?? 0), chunk: chunk)
                current?.onPath = path
                current?.clustered = textLength != nil && !stretches
                // a display: contents element generates no box: its own decoration reaches nothing (css-text-decor-3 §2)
                current?.decorations = c.owners.map(\.1).filter { $0.display != "contents" && ($0[.textDecorationLine].keyword ?? "none") != "none" }
                current?.opacity = c.owners.dropFirst().reduce(1) { $0 * CGFloat(min(max($1.1[.opacity].number ?? 1, 0), 1)) }
            }
            current?.text.unicodeScalars.append(c.scalar)
            let angle = rotation(c.owners)
            current?.rotations.append(angle)
            if angle != 0 { current?.rotated = true }
        }
        finish()
        // "resolve text length" (before anchoring): the characters' advance from the first to the last made textLength
        if let length = textLength, !runs.isEmpty, runs.allSatisfy({ $0.onPath == nil }) {
            let a = runs.map(\.x).min() ?? 0, b = runs.map { $0.x + $0.width }.max() ?? 0
            if b > a {
                if stretches {
                    let k = length / (b - a)
                    for i in runs.indices { runs[i].x = a + (runs[i].x - a) * k; runs[i].width *= k; runs[i].stretch = k }
                } else {
                    let n = runs.reduce(0) { $0 + $1.clusters.count }
                    if n > 1 {
                        let delta = (length - (b - a)) / CGFloat(n - 1)
                        var index = 0
                        for i in runs.indices {
                            runs[i].x += CGFloat(index) * delta
                            runs[i].spacing = delta
                            runs[i].width += CGFloat(max(runs[i].clusters.count - 1, 0)) * delta
                            index += runs[i].clusters.count
                        }
                    }
                }
            }
        }
        // text-anchor per chunk, from the chunk's first run (its element's computed value)
        var start = 0
        while start < runs.count {
            var end = start
            while end + 1 < runs.count, runs[end + 1].chunk == runs[start].chunk { end += 1 }
            let left = runs[start].x
            let right = runs[start...end].map { $0.x + $0.width }.max() ?? left
            let shift: CGFloat
            // start and end are the chunk's start and end in its direction (SVG 2 §11.10.1: right-to-left, start is the right)
            let rtl = runs[start].style[.direction].keyword == "rtl"
            switch runs[start].style[.textAnchor].keyword {
            case "middle": shift = -(right - left) / 2
            case "end": shift = rtl ? 0 : -(right - left)
            default: shift = rtl ? -(right - left) : 0
            }
            for i in start...end { runs[i].x += shift }
            start = end + 1
        }
        for r in runs {
            var placed: CGPath
            // each cluster's rotate value (its first character's), about its origin on the baseline
            var turns: [CGAffineTransform] = []
            if r.rotated {
                var k = 0
                for ch in r.text {
                    turns.append(CGAffineTransform(rotationAngle: (k < r.rotations.count ? r.rotations[k] : 0) * .pi / 180))
                    k += ch.unicodeScalars.count
                }
            }
            func turn(_ j: Int) -> CGAffineTransform { j < turns.count ? turns[j] : .identity }
            if let op = r.onPath { // each cluster's midpoint on the path, its baseline along the path's direction there
                let out = CGMutablePath()
                for (j, g) in r.clusters.enumerated() {
                    let mid = r.x + g.x + g.advance / 2
                    guard let at = op.measure.position(at: op.reversed ? op.measure.length - mid : mid) else { continue }
                    let t = turn(j).concatenating(CGAffineTransform(translationX: -g.advance / 2, y: r.y))
                        .concatenating(CGAffineTransform(rotationAngle: op.reversed ? at.angle + .pi : at.angle))
                        .concatenating(CGAffineTransform(translationX: at.point.x, y: at.point.y))
                    out.addPath(g.path, transform: t)
                }
                guard !out.isEmpty else { continue }
                placed = out
            } else if r.clustered { // textLength's spacing: each cluster at its advance plus the added space
                let out = CGMutablePath()
                for (j, g) in r.clusters.enumerated() {
                    out.addPath(g.path, transform: CGAffineTransform(scaleX: r.stretch, y: 1).concatenating(turn(j))
                        .concatenating(CGAffineTransform(translationX: r.x + g.x * r.stretch + CGFloat(j) * r.spacing, y: r.y)))
                }
                guard !out.isEmpty else { continue }
                placed = out
            } else {
                guard let path = r.path else { continue }
                var m = CGAffineTransform(a: r.stretch, b: 0, c: 0, d: 1, tx: r.x, ty: r.y)
                guard let p = path.copy(using: &m) else { continue }
                placed = p
            }
            // text decorations (not along a path or on turned glyphs): the run's own element's in its glyphs' geometry
            // (one fill and one stroke, in paint-order), an ancestor's as shapes of its paint around them
            var after: [NNSVGNode] = []
            func decoration(_ path: CGPath, _ ds: NNComputedStyle) -> NNSVGNode {
                var shape = NNSVGShape(path: path)
                style(&shape, ds, visible: ds[.visibility].keyword ?? "visible" == "visible")
                let node = NNSVGNode(shape: shape)
                node.element = r.element
                node.opacity = r.opacity
                return node
            }
            for ds in r.onPath == nil && !r.rotated ? r.decorations : [] {
                let under = decorationPath(r, ds, under: true), through = decorationPath(r, ds, under: false)
                if ds == r.style {
                    let all = CGMutablePath()
                    all.addPath(placed)
                    if let under { all.addPath(under) }
                    if let through { all.addPath(through) }
                    placed = all
                } else {
                    if let under { group.children.append(decoration(under, ds)) }
                    if let through { after.append(decoration(through, ds)) }
                }
            }
            var shape = NNSVGShape(path: placed)
            style(&shape, r.style, visible: r.style[.visibility].keyword ?? "visible" == "visible")
            shape.hitBox = true
            let node = NNSVGNode(shape: shape)
            node.element = r.element
            node.opacity = r.opacity
            node.shadows = NNSVGShadow.of(r.style)
            group.children.append(node)
            group.children += after
        }
        return group
    }

    /// Shapes a run: its glyph outlines at the origin (baseline at y = 0, shifted for dominant-baseline) and its advance.
    private func layout(_ r: inout Run) {
        let s = r.style
        let font: UIFont = fonts?.font(for: s) ?? UIFont.systemFont(ofSize: CGFloat(s.fontSize), weight: s.fontWeight >= 600 ? .bold : .regular)
        var attrs: [NSAttributedString.Key: Any] = [.font: font]
        if s.letterSpacing != 0 { attrs[.kern] = s.letterSpacing }
        // the run's bidi paragraph is in the `direction` property's direction (SVG 2 §11.10.2), never guessed from its text
        // (a leading RLE/RLO or Hebrew word does not make an ltr run right-to-left); not on a path or spaced/turned glyphs,
        // as the Kotlin twin
        if r.onPath == nil, !r.clustered {
            var d: CTWritingDirection = s[.direction].keyword == "rtl" ? .rightToLeft : .leftToRight
            let setting = withUnsafeBytes(of: &d) { CTParagraphStyleSetting(spec: .baseWritingDirection, valueSize: MemoryLayout<CTWritingDirection>.size, value: $0.baseAddress!) }
            attrs[NSAttributedString.Key(kCTParagraphStyleAttributeName as String)] = CTParagraphStyleCreate([setting], 1)
        }
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: r.text, attributes: attrs))
        r.width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        let baseline: CGFloat
        switch s[.dominantBaseline].keyword {
        case "middle": baseline = font.xHeight / 2
        case "central": baseline = (font.ascender + font.descender) / 2
        case "hanging": baseline = font.ascender * 0.8
        case "text-before-edge", "text-top": baseline = font.ascender
        case "text-after-edge", "text-bottom", "ideographic": baseline = font.descender
        case "mathematical": baseline = font.ascender / 2
        default: baseline = 0
        }
        let path = CGMutablePath()
        // on a path: grapheme clusters (UTF-16 starts), each with its glyphs relative to its own x
        var starts: [Int] = [], xs: [CGFloat] = [], parts: [CGMutablePath] = []
        if r.onPath != nil || r.clustered {
            var i = 0
            for ch in r.text { starts.append(i); i += ch.utf16.count }
            xs = (starts + [i]).map { CTLineGetOffsetForStringIndex(line, $0, nil) }
            parts = starts.map { _ in CGMutablePath() }
        }
        for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
            let count = CTRunGetGlyphCount(run)
            guard count > 0 else { continue }
            let runAttributes = CTRunGetAttributes(run) as NSDictionary
            let runFont: CTFont = runAttributes[kCTFontAttributeName as String].map { $0 as! CTFont } ?? font as CTFont
            var glyphs = [CGGlyph](repeating: 0, count: count), positions = [CGPoint](repeating: .zero, count: count)
            var indices = [CFIndex](repeating: 0, count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: count), &glyphs)
            CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
            CTRunGetStringIndices(run, CFRange(location: 0, length: count), &indices)
            for k in 0..<count {
                if !parts.isEmpty {
                    let c = max((starts.lastIndex { $0 <= indices[k] }) ?? 0, 0)
                    var t = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: positions[k].x - min(xs[c], xs[c + 1]), ty: baseline - positions[k].y)
                    if let g = CTFontCreatePathForGlyph(runFont, glyphs[k], &t) { parts[c].addPath(g) }
                    continue
                }
                var t = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: positions[k].x, ty: baseline - positions[k].y)
                if let g = CTFontCreatePathForGlyph(runFont, glyphs[k], &t) { path.addPath(g) }
            }
        }
        r.clusters = parts.indices.map { (parts[$0], min(xs[$0], xs[$0 + 1]), abs(xs[$0 + 1] - xs[$0])) }
        r.path = path
        r.shift = baseline
    }
}

// MARK: - Path length

/// A path flattened into line pieces (curves in 32 steps) with their lengths: the point and direction at a distance
/// along it (textPath). Moves between subpaths add no length; a closed subpath includes its closing line. The Kotlin
/// twin uses android.graphics.PathMeasure.
struct NNSVGPathMeasure {
    private var pieces: [(a: CGPoint, b: CGPoint, start: CGFloat)] = []
    private(set) var length: CGFloat = 0

    init(_ path: CGPath) {
        var cur = CGPoint.zero, start = CGPoint.zero
        var out: [(a: CGPoint, b: CGPoint, start: CGFloat)] = []
        var total: CGFloat = 0
        func line(_ q: CGPoint) {
            let l = hypot(q.x - cur.x, q.y - cur.y)
            if l > 0 { out.append((cur, q, total)); total += l }
            cur = q
        }
        path.applyWithBlock { el in
            let p = el.pointee.points
            switch el.pointee.type {
            case .moveToPoint: cur = p[0]; start = p[0]
            case .addLineToPoint: line(p[0])
            case .addQuadCurveToPoint:
                let p0 = cur
                for i in 1...32 {
                    let t = CGFloat(i) / 32, u = 1 - t
                    line(CGPoint(x: u * u * p0.x + 2 * u * t * p[0].x + t * t * p[1].x, y: u * u * p0.y + 2 * u * t * p[0].y + t * t * p[1].y))
                }
            case .addCurveToPoint:
                let p0 = cur
                for i in 1...32 {
                    let t = CGFloat(i) / 32, u = 1 - t
                    let a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
                    line(CGPoint(x: a * p0.x + b * p[0].x + c * p[1].x + d * p[2].x, y: a * p0.y + b * p[0].y + c * p[1].y + d * p[2].y))
                }
            case .closeSubpath: line(start)
            @unknown default: break
            }
        }
        pieces = out
        length = total
    }

    /// The point at `distance` (0…length) and the path's direction there (radians).
    func position(at distance: CGFloat) -> (point: CGPoint, angle: CGFloat)? {
        guard !pieces.isEmpty, distance >= 0, distance <= length else { return nil }
        var lo = 0, hi = pieces.count - 1
        while lo < hi { let mid = (lo + hi + 1) / 2; if pieces[mid].start <= distance { lo = mid } else { hi = mid - 1 } }
        let s = pieces[lo]
        let l = hypot(s.b.x - s.a.x, s.b.y - s.a.y)
        let t = l > 0 ? min(max((distance - s.start) / l, 0), 1) : 0
        return (CGPoint(x: s.a.x + t * (s.b.x - s.a.x), y: s.a.y + t * (s.b.y - s.a.y)), atan2(s.b.y - s.a.y, s.b.x - s.a.x))
    }
}

// MARK: - Path data

/// SVG path data → CGPath: M L H V C S Q T A Z (absolute and relative), implicit repeats, compact numbers. With
/// `parseWithVertices`, also the vertices markers sit on.
enum NNSVGPath {
    static func parse(_ d: String) -> CGPath { parse(d, segments: nil) }

    /// The path and its marker vertices.
    static func parseWithVertices(_ d: String) -> (CGPath, [Vertex]) {
        var segments: [Segment] = []
        let path = parse(d, segments: &segments)
        return (path, vertices(segments))
    }

    /// A vertex for markers: where it is and the direction of the path there (radians, bisecting at corners).
    struct Vertex { let point: CGPoint; let angle: CGFloat }

    /// A drawn segment: its ends and its directions there; `move`: it starts a subpath; `close`: it is a closepath.
    struct Segment { let start: CGPoint; let end: CGPoint; let d0: CGPoint; let d1: CGPoint; let move: Bool; let close: Bool }

    private static func parse(_ d: String, segments: UnsafeMutablePointer<[Segment]>?) -> CGPath {
        let p = CGMutablePath()
        var sc = Scanner(d)
        var cur = CGPoint.zero, start = CGPoint.zero
        var lastCubic: CGPoint?, lastQuad: CGPoint?
        var cmd: UInt8 = UInt8(ascii: "M")
        func record(_ from: CGPoint, _ to: CGPoint, _ c1: CGPoint, _ c2: CGPoint, close: Bool = false) {
            guard let segments else { return }
            func dir(_ a: CGPoint, _ b: CGPoint) -> CGPoint { CGPoint(x: b.x - a.x, y: b.y - a.y) }
            func nonzero(_ v: CGPoint) -> Bool { v.x != 0 || v.y != 0 }
            let d0 = [dir(from, c1), dir(from, c2), dir(from, to)].first(where: nonzero) ?? .zero
            let d1 = [dir(c2, to), dir(c1, to), dir(from, to)].first(where: nonzero) ?? .zero
            segments.pointee.append(Segment(start: from, end: to, d0: d0, d1: d1, move: false, close: close))
        }
        while true {
            sc.skipSeparators()
            guard let c = sc.peek() else { break }
            if (c >= 65 && c <= 90) || (c >= 97 && c <= 122) { cmd = c; sc.advance() }
            let rel = cmd >= 97
            func pt() -> CGPoint? {
                guard let x = sc.number(), let y = sc.number() else { return nil }
                return rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
            }
            var cubic: CGPoint?, quad: CGPoint?
            switch cmd | 0x20 { // lowercase
            case UInt8(ascii: "m"):
                guard let q = pt() else { return p }
                p.move(to: q); cur = q; start = q
                segments?.pointee.append(Segment(start: q, end: q, d0: .zero, d1: .zero, move: true, close: false))
                cmd = rel ? UInt8(ascii: "l") : UInt8(ascii: "L") // further pairs are implicit lineto
            case UInt8(ascii: "l"):
                guard let q = pt() else { return p }
                p.addLine(to: q); record(cur, q, q, q); cur = q
            case UInt8(ascii: "h"):
                guard let x = sc.number() else { return p }
                let q = CGPoint(x: rel ? cur.x + x : x, y: cur.y); p.addLine(to: q); record(cur, q, q, q); cur = q
            case UInt8(ascii: "v"):
                guard let y = sc.number() else { return p }
                let q = CGPoint(x: cur.x, y: rel ? cur.y + y : y); p.addLine(to: q); record(cur, q, q, q); cur = q
            case UInt8(ascii: "c"):
                guard let c1 = pt(), let c2 = pt(), let e = pt() else { return p }
                p.addCurve(to: e, control1: c1, control2: c2); record(cur, e, c1, c2); cur = e; cubic = c2
            case UInt8(ascii: "s"):
                let c1 = lastCubic.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
                guard let c2 = pt(), let e = pt() else { return p }
                p.addCurve(to: e, control1: c1, control2: c2); record(cur, e, c1, c2); cur = e; cubic = c2
            case UInt8(ascii: "q"):
                guard let c1 = pt(), let e = pt() else { return p }
                p.addQuadCurve(to: e, control: c1); record(cur, e, c1, c1); cur = e; quad = c1
            case UInt8(ascii: "t"):
                let c1 = lastQuad.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
                guard let e = pt() else { return p }
                p.addQuadCurve(to: e, control: c1); record(cur, e, c1, c1); cur = e; quad = c1
            case UInt8(ascii: "a"):
                guard let rx = sc.number(), let ry = sc.number(), let rot = sc.number(),
                      let large = sc.flag(), let sweep = sc.flag(), let e = pt() else { return p }
                let (c1, c2) = arc(p, from: cur, to: e, rx: rx, ry: ry, phi: rot * .pi / 180, large: large, sweep: sweep)
                record(cur, e, c1 ?? e, c2 ?? cur); cur = e
            case UInt8(ascii: "z"):
                p.closeSubpath(); record(cur, start, start, cur, close: true); cur = start
            default:
                sc.advance()
            }
            lastCubic = cubic; lastQuad = quad
        }
        return p
    }

    /// Marker vertices of the segments (SVG 2 §11.6.2): each subpath's start and every segment's end, oriented along the
    /// path, bisecting the incoming and outgoing directions at inner vertices and where a closed subpath meets itself.
    static func vertices(_ segments: [Segment]) -> [Vertex] {
        var out: [Vertex] = []
        func angle(_ v: CGPoint) -> CGFloat { atan2(v.y, v.x) }
        func bisect(_ a: CGPoint, _ b: CGPoint) -> CGFloat {
            let a1 = angle(a), a2 = angle(b)
            // the turn in [-π, π): a reversal (a 180° turn) bisects to the in direction turned -90° (Chrome)
            var diff = a2 - a1
            while diff >= .pi { diff -= 2 * .pi }
            while diff < -.pi { diff += 2 * .pi }
            return a1 + diff / 2
        }
        var i = 0
        while i < segments.count {
            guard segments[i].move else { i += 1; continue }
            let origin = segments[i].start
            var j = i + 1
            var run: [Segment] = []
            while j < segments.count, !segments[j].move { run.append(segments[j]); j += 1 }
            if run.isEmpty {
                out.append(Vertex(point: origin, angle: 0))
            } else {
                let closed = run.last?.close == true
                out.append(Vertex(point: origin, angle: closed ? bisect(run[run.count - 1].d1, run[0].d0) : angle(run[0].d0)))
                for k in 0..<run.count {
                    let end = run[k].end
                    if k + 1 < run.count { out.append(Vertex(point: end, angle: bisect(run[k].d1, run[k + 1].d0))) }
                    else { out.append(Vertex(point: end, angle: closed ? bisect(run[k].d1, run[0].d0) : angle(run[k].d1))) }
                }
            }
            i = j
        }
        return out
    }

    /// Vertices of a polyline (polygon when `closed`).
    static func vertices(_ points: [CGPoint], closed: Bool) -> [Vertex] {
        guard let first = points.first else { return [] }
        var segments = [Segment(start: first, end: first, d0: .zero, d1: .zero, move: true, close: false)]
        for k in 1..<max(points.count, 1) {
            let d = CGPoint(x: points[k].x - points[k - 1].x, y: points[k].y - points[k - 1].y)
            segments.append(Segment(start: points[k - 1], end: points[k], d0: d, d1: d, move: false, close: false))
        }
        if closed, let last = points.last {
            let d = CGPoint(x: first.x - last.x, y: first.y - last.y)
            segments.append(Segment(start: last, end: first, d0: d, d1: d, move: false, close: true))
        }
        return vertices(segments)
    }

    /// Elliptical arc (endpoint parameterization) → cubic béziers (SVG spec F.6.5/F.6.6); returns the first bézier's
    /// first control point and the last one's second (the arc's directions at its ends), nil for a straight line.
    @discardableResult
    static func arc(_ p: CGMutablePath, from p0: CGPoint, to p1: CGPoint, rx rxIn: CGFloat, ry ryIn: CGFloat,
                    phi: CGFloat, large: Bool, sweep: Bool) -> (CGPoint?, CGPoint?) {
        var rx = abs(rxIn), ry = abs(ryIn)
        if rx == 0 || ry == 0 || p0 == p1 { p.addLine(to: p1); return (nil, nil) }
        let cosP = cos(phi), sinP = sin(phi)
        let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
        let x1 = cosP * dx + sinP * dy, y1 = -sinP * dx + cosP * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 { rx *= sqrt(lambda); ry *= sqrt(lambda) }
        let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var coef = sqrt(max(0, num / den))
        if large == sweep { coef = -coef }
        let cx1 = coef * rx * y1 / ry, cy1 = -coef * ry * x1 / rx
        let cx = cosP * cx1 - sinP * cy1 + (p0.x + p1.x) / 2
        let cy = sinP * cx1 + cosP * cy1 + (p0.y + p1.y) / 2
        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat { atan2(ux * vy - uy * vx, ux * vx + uy * vy) }
        let t1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry)
        var dt = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry)
        if !sweep && dt > 0 { dt -= 2 * .pi } else if sweep && dt < 0 { dt += 2 * .pi }
        let segments = max(Int(ceil(abs(dt) / (.pi / 2))), 1)
        let delta = dt / CGFloat(segments)
        let k = 4.0 / 3.0 * tan(delta / 4)
        func map(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: cx + rx * x * cosP - ry * y * sinP, y: cy + rx * x * sinP + ry * y * cosP)
        }
        var t = t1
        var first: CGPoint?, last: CGPoint?
        for _ in 0..<segments {
            let c1 = cos(t), s1 = sin(t), c2 = cos(t + delta), s2 = sin(t + delta)
            let a = map(c1 - k * s1, s1 + k * c1), b = map(c2 + k * s2, s2 - k * c2)
            if first == nil { first = a }
            last = b
            p.addCurve(to: map(c2, s2), control1: a, control2: b)
            t += delta
        }
        return (first, last)
    }

    struct Scanner {
        let s: [UInt8]
        var i = 0
        init(_ str: String) { s = Array(str.utf8) }
        func peek() -> UInt8? { i < s.count ? s[i] : nil }
        mutating func advance() { i += 1 }
        mutating func skipSeparators() { while i < s.count, s[i] == 32 || s[i] == 44 || s[i] == 10 || s[i] == 9 || s[i] == 13 { i += 1 } }
        mutating func flag() -> Bool? {
            skipSeparators()
            guard i < s.count, s[i] == 48 || s[i] == 49 else { return nil }
            defer { i += 1 }
            return s[i] == 49
        }
        mutating func number() -> CGFloat? {
            skipSeparators()
            let st = i
            if i < s.count, s[i] == 45 || s[i] == 43 { i += 1 }
            var dot = false, digits = false
            while i < s.count {
                let c = s[i]
                if c >= 48 && c <= 57 { digits = true; i += 1 }
                else if c == 46 && !dot { dot = true; i += 1 }
                else if (c == 101 || c == 69) && digits, i + 1 < s.count, s[i + 1] == 45 || s[i + 1] == 43 || (s[i + 1] >= 48 && s[i + 1] <= 57) {
                    i += 1
                    if s[i] == 45 || s[i] == 43 { i += 1 }
                    while i < s.count, s[i] >= 48 && s[i] <= 57 { i += 1 }
                    break
                }
                else { break }
            }
            guard digits, let v = Double(String(decoding: s[st..<i], as: UTF8.self)) else { i = st; return nil }
            return CGFloat(v)
        }
    }
}

/// `data:` pictures and SVG documents referenced by drawings without a loader (an `<img src=x.svg>` file, the test
/// harness), decoded synchronously and kept per URI (a few: they are inline in their documents).
enum NNSVGData {
    nonisolated(unsafe) private static var images: [String: CGImage] = [:]
    nonisolated(unsafe) private static var files: [String: NNSVGFile] = [:]
    private static let lock = NSLock()

    static func image(_ uri: String) -> CGImage? {
        lock.lock(); defer { lock.unlock() }
        if let i = images[uri] { return i }
        guard let data = NNBackgroundImage.dataURI(uri), let src = CGImageSourceCreateWithData(data as CFData, nil),
              let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
        if images.count > 32 { images.removeAll() }
        images[uri] = img
        return img
    }

    static func file(_ uri: String) -> NNSVGFile? {
        lock.lock(); defer { lock.unlock() }
        if let f = files[uri] { return f }
        guard let data = NNBackgroundImage.dataURI(uri), let text = String(data: data, encoding: .utf8),
              let f = NNSVGFile(text, table: nil, env: NNStyleEnv(dark: false, width: 0, height: 0)) else { return nil }
        if files.count > 32 { files.removeAll() }
        files[uri] = f
        return f
    }
}

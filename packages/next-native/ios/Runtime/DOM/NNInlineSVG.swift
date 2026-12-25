// Inline `<svg>` elements: a hosted view of the svg's box that draws the element tree with the SVG engine (DOM/NNSVG).
// The elements stay in the document, so React updates and CSS (classes, :hover, dark mode, presentation attributes)
// restyle and redraw them. Plain drawings — solid fills and strokes under uniform scales, what icon libraries such as
// lucide draw — become CAShapeLayers (vector, rasterized by Core Animation); anything else (gradients, patterns, clip
// paths, masks, group opacity, text, markers, preserveAspectRatio="none") is drawn by NNSVGRenderer into the layer's
// contents at the screen's scale. Menus and the system tab bar draw the same drawing as template images
// (`image(of:size:)`). Sized like Chrome sizes an svg whose CSS width/height are auto (NNSVG.intrinsicSize).

import UIKit

final class NNInlineSVGView: UIView, NNHostedElementView {
    private weak var element: NNElement?
    private weak var document: NNDocument?
    private(set) var signature: DrawingSignature?
    private var colors = NNColorMatrix.identity
    private var clips = true
    /// The axis left unclipped while the other clips (CSS Overflow 3 §3.1: `overflow-x: visible` with `overflow-y: clip`
    /// draws past the sides only): 1 x, 2 y, 0 none (both clip, or neither). A mask strip, not masksToBounds.
    private var openAxis = 0
    /// What the layer shows: the signature, size and scale it was drawn for.
    private var drawn: (signature: DrawingSignature, size: CGSize, scale: CGFloat)?
    /// Drawings in flight off the main thread (filtered ones): only the latest one's picture is shown.
    private var generation = 0
    /// The last drawing was shape layers (`layers`), which play dash tracks (NNLayoutAnimations.dashTrack); nil: none drawn yet.
    private(set) var drawsLayers: Bool?
    private var hadWindow = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            hadWindow = true
            if drawn == nil, signature != nil { setNeedsLayout() }
        } else if hadWindow, drawsLayers == false {
            generation &+= 1
            layer.contents = nil
            layer.sublayers?.forEach { $0.removeFromSuperlayer() }
            drawn = nil
        }
    }

    private init(element: NNElement, document: NNDocument) {
        self.element = element
        self.document = document
        super.init(frame: .zero)
        isOpaque = false
        isUserInteractionEnabled = false // taps belong to the svg's box (and its ancestors)
        layer.contentsGravity = .resize
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    static func make(for el: NNElement, document: NNDocument) -> NNInlineSVGView? {
        el.tag == "svg" ? NNInlineSVGView(element: el, document: document) : nil
    }

    func update(style s: NNComputedStyle) {
        guard let element else { return }
        weak let doc = document
        let (sig, external) = Self.signature(element) { doc?.svgElement(id: $0) }
        document?.svgDependency(element, external)
        let matrix = s.colorMatrix
        let clip = s.clips // UA `svg { overflow: hidden }`, as Chrome's; `overflow-visible` draws past the box
        let x = s[.overflowX].keyword, y = s[.overflowY].keyword
        let open = !clip || s.containment.contains(.paint) ? 0 : x == "visible" && y == "clip" ? 1 : y == "visible" && x == "clip" ? 2 : 0
        guard sig != signature || matrix != colors || clip != clips || open != openAxis else { return }
        signature = sig
        colors = matrix
        clips = clip
        openAxis = open
        layer.masksToBounds = clip && open == 0
        if open == 0 { layer.mask = nil } else if layer.mask == nil {
            let strip = CALayer()
            strip.backgroundColor = UIColor.black.cgColor
            layer.mask = strip
        }
        setNeedsLayout()
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        guard let element else { return .zero }
        return NNSVG.intrinsicSize(element, available: size.width, rem: CGFloat(document?.rootRem ?? 16))
    }

    /// The box's content size for Yoga (NNBox.measureContent): a definite CSS width (`exact`) or height (`height`) sizes
    /// the other axis by the drawing's ratio, as for any replaced element.
    func size(available: CGFloat, exact: Bool, height: CGFloat?) -> CGSize {
        guard let element else { return .zero }
        return NNSVG.intrinsicSize(element, available: available, exactWidth: exact, height: height, rem: CGFloat(document?.rootRem ?? 16))
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if openAxis != 0, let strip = layer.mask { // the clipped axis at the bounds, the open one unbounded
            let far: CGFloat = 1e6, b = bounds
            CATransaction.begin()
            CATransaction.setDisableActions(true) // (a mask's frame animates implicitly)
            strip.frame = openAxis == 1 ? CGRect(x: -far, y: 0, width: 2 * far + b.width, height: b.height)
                : CGRect(x: 0, y: -far, width: b.width, height: 2 * far + b.height)
            CATransaction.commit()
        }
        guard let element, let signature else { return }
        let scale = window?.screen.scale ?? (traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale))
        let size = bounds.size
        if let d = drawn, d.signature == signature, d.size == size, d.scale == scale { return }
        drawn = (signature, size, scale)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        generation &+= 1
        guard size.width > 0, size.height > 0 else { layer.sublayers?.forEach { $0.removeFromSuperlayer() }; layer.contents = nil; return }
        let drawing = Self.builder(element, document: document, loaded: { [weak self] in self?.drawn = nil; self?.setNeedsLayout() }).build(size: size)
        let viewport = drawing.transform(into: size)
        if let shapes = Self.layers(drawing.root, viewport, colors: colors) {
            layer.sublayers?.forEach { $0.removeFromSuperlayer() }
            layer.contents = nil
            for l in shapes { l.frame = bounds; layer.addSublayer(l) }
            drawsLayers = true
            return
        }
        drawsLayers = false
        Self.refuseTracks(element, document: document) // a picture: its dash animations run frame by frame
        // `overflow: visible`: the picture also covers what the drawing paints past the box (Chrome; the chart library's active
        // donut slice; shape layers draw past it already), in a sublayer over that area
        var area = bounds
        if !clips {
            let painted = NNSVGBuilder.paintedBounds(drawing.root).applying(drawing.root.transform.concatenating(viewport))
            if !painted.isNull, !painted.isInfinite { area = area.union(painted.insetBy(dx: -1, dy: -1)).integral }
        }
        let show = { [weak self] (image: CGImage?) in
            guard let self else { return }
            self.layer.sublayers?.forEach { $0.removeFromSuperlayer() }
            self.layer.contentsScale = scale
            if area == self.bounds { self.layer.contents = image; return }
            self.layer.contents = nil
            let picture = CALayer()
            picture.frame = area
            picture.contentsScale = scale
            picture.contents = image
            self.layer.addSublayer(picture)
        }
        if drawing.root.hasFilters {
            // filter graphs cost tens of ms (a glow at 3x: ~35 ms on the simulator): drawn off the main thread, the
            // previous picture kept until the new one is ready (no flicker; the first one appears when it is)
            let generation = generation, renderer = NNSVGRenderer(colors: colors)
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                let image = renderer.image(drawing, size: size, scale: scale, area: area)
                DispatchQueue.main.async {
                    guard let self, self.generation == generation else { return }
                    CATransaction.begin()
                    CATransaction.setDisableActions(true)
                    show(image)
                    CATransaction.commit()
                }
            }
        } else {
            show(NNSVGRenderer(colors: colors).image(drawing, size: size, scale: scale, area: area))
        }
    }

    /// The element of the svg painted at `point` (in the view's coordinates): a shape, text or `<use>` (NNSVGDrawing.
    /// element(at:)), nil over the svg's empty area. Taps, `:hover` and `:active` target it, as in browsers. Built for the
    /// touch (once per press), not kept.
    func element(at point: CGPoint) -> NNElement? {
        guard let element, bounds.width > 0, bounds.height > 0 else { return nil }
        let builder = Self.builder(element, document: document)
        builder.recordsElements = true
        let drawing = builder.build(size: bounds.size)
        return drawing.element(at: point, size: bounds.size)
    }

    /// The inline svg view `el` is drawn in: an element inside an `<svg>` (not the svg, which has its own box).
    static func of(_ el: NNElement) -> NNInlineSVGView? {
        guard el.box == nil, !el.isText else { return nil }
        var e = el.parent
        while let cur = e {
            if cur.tag == "svg", let box = cur.box { return box.hostedView as? NNInlineSVGView }
            if cur.tag == "foreignObject" { return nil }
            e = cur.parent
        }
        return nil
    }

    /// The box of what `el` (an element of this svg) draws, nil when nothing: in this view's coordinates (`own` false:
    /// getBoundingClientRect, every transform applied) or in its own user space (`own`: getBBox, its transform not
    /// applied, its children's are). Shapes by their outlines (a stroke's width not counted), text by its glyphs' box,
    /// as Chrome's. Android: NNInlineSVG.kt drawnBounds (lockstep).
    func drawnBounds(of el: NNElement, own: Bool) -> CGRect? {
        guard let element, bounds.width > 0, bounds.height > 0 else { return nil }
        let builder = Self.builder(element, document: document)
        builder.recordsElements = true
        let drawing = builder.build(size: bounds.size)
        var out: CGRect?
        func walk(_ n: NNSVGNode, _ outer: CGAffineTransform, inside: Bool) {
            let mine = n.element === el
            let t = mine && own ? .identity : n.transform.concatenating(outer)
            if inside || mine, let s = n.shape, !s.path.isEmpty {
                let r = s.path.boundingBoxOfPath.applying(t)
                out = out.map { $0.union(r) } ?? r
            }
            for c in n.children { walk(c, t, inside: inside || mine) }
        }
        walk(drawing.root, own ? .identity : drawing.transform(into: bounds.size), inside: element === el)
        return out
    }

    /// A template image of an svg element (the system tab bar), drawn at `size` points.
    static func image(of el: NNElement, size: CGSize = CGSize(width: 18, height: 18)) -> UIImage? {
        let drawing = builder(el, document: nil).build(size: size)
        guard !drawing.root.children.isEmpty,
              let cg = NNSVGRenderer().image(drawing, size: size, scale: UIScreen.main.scale) else { return nil }
        return UIImage(cgImage: cg, scale: UIScreen.main.scale, orientation: .up).withRenderingMode(.alwaysTemplate)
    }

    // MARK: - Building

    /// The builder of a document svg: computed styles from the document, `<use>` instances restyled under their use
    /// element, references to other svgs of the document by id.
    /// `loaded`: runs when a file the drawing references (`sprites.svg#a`) was read (draw again).
    static func builder(_ el: NNElement, document: NNDocument?, loaded: (() -> Void)? = nil) -> NNSVGBuilder {
        weak let doc = document
        let fallback = { NNSVGFile.style($0, parent: $1, sheet: $2, table: $3, env: $4) }
        return NNSVGBuilder(root: el, fonts: document?.fonts, rem: CGFloat(document?.rootRem ?? 16), style: { e in
            e.style ?? doc.map { d in d.svgStyle(e, parent: e.parent?.style) } ?? fallback(e, e.parent?.style, NNSVGSheet(""), nil, NNStyleEnv(dark: false, width: 0, height: 0))
        }, restyle: { e, parent, instance in
            doc.map { d in d.svgStyle(e, parent: parent, instance: instance) } ?? fallback(e, parent, NNSVGSheet(""), nil, NNStyleEnv(dark: false, width: 0, height: 0))
        }, lookupOutside: { id in doc?.svgElement(id: id) }, lookupFile: { url, from in file(url, relativeTo: from, document: doc, loaded: loaded) },
           lookupImage: { url, from in resource(url, relativeTo: from, document: doc, loaded: loaded)?.image },
           lookupSource: { url, from in resource(url, relativeTo: from, document: doc, loaded: loaded)?.source })
    }

    /// Another SVG file (SVG 2 §5.6.3 external references), read like a `url()` background image: relative to the file
    /// that references it, else to the page; nil until it is read (then `loaded` runs, once per drawing's request).
    static func file(_ url: String, relativeTo from: NNSVGFile?, document: NNDocument?, loaded: (() -> Void)?) -> NNSVGFile? {
        guard let r = resource(url, relativeTo: from, document: document, loaded: loaded) else { return nil }
        r.file?.source = r.source
        return r.file
    }

    /// The picture or SVG file at `url` (NNBackgroundImage's store), nil until it is read.
    static func resource(_ url: String, relativeTo from: NNSVGFile?, document: NNDocument?, loaded: (() -> Void)?) -> (file: NNSVGFile?, image: CGImage?, source: String)? {
        let source: String
        if url.hasPrefix("data:") { source = url }
        else if let base = from?.source.flatMap(URL.init(string:)), let u = URL(string: url, relativeTo: base) { source = u.absoluteString }
        else if let u = document?.resolveAsset(url) { source = u.absoluteString }
        else { return nil }
        if let r = NNBackgroundImage.cached(source) { return (r.file, r.image, source) }
        NNBackgroundImage.load(source) { loaded?() }
        return nil
    }

    /// Plain drawings as shape layers (paths transformed into the view: crisp at any scale); nil when the drawing needs
    /// the renderer (effects, paint servers, a transform that is not a uniform scale).
    static func layers(_ root: NNSVGNode, _ viewport: CGAffineTransform, colors: NNColorMatrix) -> [CAShapeLayer]? {
        guard root.isPlain else { return nil }
        var out: [CAShapeLayer] = []
        func cg(_ p: NNSVGPaint?) -> CGColor? {
            guard let c = p?.color else { return nil }
            return (colors.isIdentity ? c : colors.apply(c)).uiColor.cgColor
        }
        func walk(_ n: NNSVGNode, _ outer: CGAffineTransform) -> Bool {
            var t = n.transform.concatenating(outer)
            // a uniform scale (with rotation): strokes scale by it, like the transformed path
            let scale = sqrt(abs(t.a * t.d - t.b * t.c))
            guard abs(hypot(t.a, t.b) - scale) < 1e-4 * max(scale, 1), abs(hypot(t.c, t.d) - scale) < 1e-4 * max(scale, 1) else { return false }
            if let s = n.shape {
                // `paint-order: stroke` (SVG 2 §13.6): a stroke layer under a fill layer; else one layer, the stroke over the fill
                let strokeFirst = s.fill != nil && s.stroke != nil && (s.order.firstIndex(of: 1) ?? 1) < (s.order.firstIndex(of: 0) ?? 0)
                for part in strokeFirst ? [1, 0] : [-1] {
                    let l = CAShapeLayer()
                    l.path = s.path.copy(using: &t)
                    l.fillColor = part == 1 ? nil : cg(s.fill)
                    l.fillRule = s.evenOdd ? .evenOdd : .nonZero
                    l.strokeColor = part == 0 ? nil : cg(s.stroke)
                    l.lineWidth = s.lineWidth * scale
                    l.lineCap = s.cap == .round ? .round : s.cap == .square ? .square : .butt
                    l.lineJoin = s.join == .round ? .round : s.join == .bevel ? .bevel : .miter
                    l.miterLimit = s.miterLimit
                    if !s.dashes.isEmpty {
                        l.lineDashPattern = s.dashes.map { NSNumber(value: Double($0 * scale)) }
                        l.lineDashPhase = s.dashPhase * scale
                        if part != 0, let (phases, track) = s.dashAnimation { l.add(dashAnimation(phases.map { $0 * scale }, track), forKey: "nnDash") }
                    }
                    l.opacity = Float(n.opacity)
                    out.append(l)
                }
            }
            return n.children.allSatisfy { walk($0, t) }
        }
        return walk(root, viewport) ? out : nil
    }

    /// A `stroke-dashoffset` animation played by Core Animation (NNSVGDashTrack): the phases at even times through one
    /// iteration, linear between them (sampled at the screen's top rate), repeated, alternated and filled as the CSS
    /// animation is; its begin time is the animation clock's (CACurrentMediaTime), so a layer built again (another
    /// change of the drawing) continues where it is.
    static func dashAnimation(_ phases: [CGFloat], _ t: NNSVGDashTrack) -> CAAnimation {
        let a = CAKeyframeAnimation(keyPath: "lineDashPhase")
        a.values = phases.map { NSNumber(value: Double($0)) }
        a.calculationMode = .linear
        a.duration = t.duration
        a.autoreverses = t.alternate
        a.repeatCount = Float(t.alternate ? t.iterations / 2 : t.iterations)
        a.beginTime = t.begin
        a.fillMode = t.backwards && t.forwards ? .both : t.backwards ? .backwards : t.forwards ? .forwards : .removed
        // kept after its end when it fills forwards (else the style's own value, the layer's, shows)
        a.isRemovedOnCompletion = !t.forwards && t.iterations.isFinite
        return a
    }

    /// The elements of the svg whose dash tracks its drawing plays (none when it is drawn as a picture).
    private static func refuseTracks(_ el: NNElement, document: NNDocument?) {
        if el.svgDashTrack != nil { document?.layoutAnimations.refuseDashTrack(el) }
        for c in el.children where !c.isText { refuseTracks(c, document: document) }
    }

    // MARK: - Signature

    /// What the drawing of an svg depends on: its elements' tags, props and text, and their computed SVG properties,
    /// compared as values, then the same of every element of another svg it references by id (a sprite's `<symbol>`, a
    /// gradient in a shared `<defs>`, and what those reference in turn), found through `outside` (a missing one counts
    /// too: it may come later). Never strings made from the props: interpolating `NNValue`s goes through Swift's
    /// reflection, which cost ~5 ms of the launch's first frame for the Shop's icons in the simulator
    ///.
    struct DrawingSignature: Equatable {
        fileprivate struct Part: Equatable {
            let tag: String
            let props: NNObject
            let text: String?
            let style: [NNStyleValue]
            var dash: NNSVGDashTrack? = nil
        }
        fileprivate let parts: [Part]
    }

    /// The computed properties a drawing reads.
    nonisolated private static let drawingProps: [NNProp] = [
        .color, .fill, .stroke, .fillOpacity, .fillRule, .strokeOpacity, .strokeWidth, .strokeLinecap, .strokeLinejoin,
        .strokeMiterlimit, .strokeDasharray, .strokeDashoffset, .stopColor, .stopOpacity, .clipPath, .clipRule, .mask,
        .markerStart, .markerMid, .markerEnd, .textAnchor, .dominantBaseline, .vectorEffect, .paintOrder, .opacity, .display,
        .visibility, .fontFamily, .fontSize, .fontWeight, .fontStyle, .letterSpacing, .overflowX,
        .cx, .cy, .r, .rx, .ry, .x, .y, .width, .height, .maskType, .transform, .translate, .rotate, .scale, .transformOrigin, .transformBox, .filter,
        .floodColor, .floodOpacity, .colorInterpolationFilters, .lightingColor,
        .maskImage, .maskSize, .maskPosition, .maskRepeat, .maskOrigin, .maskClip, .maskMode, .maskComposite,
    ]

    /// The signature, and whether the drawing references elements outside the svg (`external`: the document syncs its
    /// box again when SVG content elsewhere changes, NNDocument.svgDependency).
    nonisolated static func signature(_ el: NNElement, outside: (String) -> NNElement?) -> (DrawingSignature, external: Bool) {
        var parts: [DrawingSignature.Part] = []
        var refs: [String] = [] // ids referenced by url(#id) paints, clip paths, masks, markers and hrefs
        func walk(_ e: NNElement) {
            let style = e.style.map { s in drawingProps.map { s[$0] } } ?? []
            for v in style { if case .keyword(let k) = v, k.utf8.first == 117, k.hasPrefix("url("), let id = NNSVG.referencedID(k) { refs.append(id) } }
            if referencing.contains(e.tag), let href = NNSVG.href(e), let id = NNSVG.referencedID(href) { refs.append(id) }
            parts.append(.init(tag: e.tag, props: e.props, text: e.text, style: style, dash: e.svgDashTrack))
            for c in e.children { walk(c) }
        }
        walk(el)
        guard !refs.isEmpty else { return (DrawingSignature(parts: parts), false) }
        // the ids the svg defines itself resolve inside it (NNSVGBuilder.element), the others in the document
        var own: Set<String> = []
        func ids(_ e: NNElement) {
            if case .string(let id)? = e.props["id"] { own.insert(id) }
            for c in e.children where !c.isText { ids(c) }
        }
        ids(el)
        var seen: Set<String> = [], i = 0
        while i < refs.count {
            let id = refs[i]
            i += 1
            guard !own.contains(id), seen.insert(id).inserted else { continue }
            let target = outside(id)
            // then what it holds (equal elements draw the same), or its absence
            parts.append(.init(tag: "#" + id, props: [:], text: target == nil ? nil : "", style: []))
            if let target { walk(target) }
        }
        return (DrawingSignature(parts: parts), !seen.isEmpty)
    }

    /// Elements whose `href` references another element (`<use>`, paint servers' templates, `textPath`).
    nonisolated private static let referencing: Set<String> = ["use", "linearGradient", "radialGradient", "pattern", "textPath"]
}

extension NNDocument {
    /// The style of an svg element under `parent` (the instance of a `<use>`; an element not styled yet): the document's
    /// rules, presentation attributes and inline style, resolved like resolveStyles does.
    /// `instance`: the root of the `<use>` instance `e` is part of, whose tree selectors see (NNInstanceStyleNode).
    func svgStyle(_ e: NNElement, parent: NNComputedStyle?, instance: NNElement? = nil) -> NNComputedStyle {
        let rules = e === instance ? styles.rules(tag: e.tag, className: e.className)
            : e.rules ?? styles.rules(tag: e.tag, className: e.className, parentClassName: e.styleParentElement?.className ?? "",
                                      ancestorClasses: e.parent?.childAncestorClasses ?? [])
        let node: NNStyleNode = instance.map { NNInstanceStyleNode(e, root: $0) } ?? e
        return NNStyleResolver.compute(rules, inline: e.inlineDecls, presentation: NNDocument.svgPresentation(e), inlineNative: e.inlineNative,
                                       inlineVars: e.inlineVars, table: styles, env: env, state: e.styleState, node: node, parent: parent)
    }
}

/// An element of a `<use>` instance as selectors see it: the instance is a shadow tree whose root has no parent and no
/// siblings (SVG 2 §5.6.2), so `.container rect` does not match the instance of a rect inside `.container`, and
/// `:nth-child()` counts the root alone.
final class NNInstanceStyleNode: NNStyleNode {
    let element: NNElement, root: NNElement
    init(_ element: NNElement, root: NNElement) { self.element = element; self.root = root }
    var styleTag: String { element.styleTag }
    func hasClass(_ name: String) -> Bool { element.hasClass(name) }
    func styleAttribute(_ name: String) -> String? { element.styleAttribute(name) }
    var styleState: NNElementState { element.styleState }
    var styleParent: NNStyleNode? { element === root ? nil : element.styleParentElement.map { NNInstanceStyleNode($0, root: root) } }
    var styleChildren: [NNStyleNode] { element.styleChildElements.map { NNInstanceStyleNode($0, root: root) } }
    var styleIsEmpty: Bool { element.styleIsEmpty }
    var styleIdentity: ObjectIdentifier { ObjectIdentifier(element) }
    var styleDirection: String? { element.styleDirection }
}

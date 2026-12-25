// HTML boxes that reference SVG resources by url(#id): `filter: url(#f)` (Filter Effects 1 §5), `clip-path: url(#c)`
// (CSS Masking 1 §3.1) and `mask: url(#m)` (§7.1). The references resolve through the SVG engine (NNSVGBuilder.box: the
// border box is the referencing element's bounding box, its user space CSS px from its corner), so a <filter>, <clipPath>
// or <mask> draws on a div as on SVG content. The Kotlin twin is android/…/render/NNSVGBoxEffects.kt.
//
// clip-path and mask: their coverage drawn once per size into the box layer's mask (a bitmap at the screen's scale), so
// the content below stays live; clip paths also bound hit testing. filter: the box's painting (its layer and sublayers,
// CALayer.render) is snapshotted on main after a layout, the filter graphs run off the main thread (NNSVGFilterEngine),
// and the picture replaces the painting (hidden as for `filter: blur()`: hidePainting; the children stay hit-testable
// and accessible); a new snapshot after every flush of the document or a picture decoded inside
// (filteredAncestorsRedraw), the graphs re-run only when its pixels or the references changed. Until the first result
// the box shows nothing (never the unfiltered painting); later results replace the previous one when they are ready (no
// flicker).
// Not in the snapshot (CALayer.render): masks, compositing filters and 3D transforms of descendants.

import UIKit

/// What an HTML box's url() references depend on: the referenced elements' drawings (NNInlineSVGView's signatures, a
/// missing element too) and the style values that name them.
struct NNSVGReferenceKey: Equatable {
    fileprivate let values: [NNStyleValue]
    fileprivate let targets: [NNInlineSVGView.DrawingSignature?]
    fileprivate let ids: [String]

    var filters: Bool { values[0] != .keyword("none") }

    /// The key of a style's references; nil when it names none.
    static func of(_ s: NNComputedStyle, lookup: (String) -> NNElement?) -> NNSVGReferenceKey? {
        var ids: [String] = []
        let filter = s[.filter], clip = s[.clipPath], mask = s[.mask]
        var filterValue = NNStyleValue.keyword("none")
        // a list of url()s alone: mixed with CSS filter functions it stays as before (the functions drawn by the box,
        // the url()s not: their order and Chrome's tainting by a currentColor drop-shadow are not modelled)
        if let list = filter.list, list.contains(where: { $0.list?.first?.keyword == "url" }), list.allSatisfy({ $0.list?.first?.keyword == "url" }) {
            filterValue = filter
            for f in list { if let p = f.list, p.first?.keyword == "url", let id = p.dropFirst().first?.keyword.flatMap(NNSVG.referencedID) { ids.append(id) } }
        }
        for v in [clip, mask] { if case .keyword(let k) = v, k.hasPrefix("url("), let id = NNSVG.referencedID(k) { ids.append(id) } }
        // SVG <mask>es among the mask layers (`mask-image: url(#a), url(b.png)`: NNBoxView.svgMaskCoverage)
        var layers = NNStyleValue.keyword("none")
        for v in s[.maskImage].list ?? [] {
            guard case .object(let o) = v, o["type"]?.keyword == "url", let u = o["url"]?.keyword, u.hasPrefix("#") else { continue }
            ids.append(String(u.dropFirst()))
            layers = s[.maskImage]
        }
        guard !ids.isEmpty else { return nil }
        let targets = ids.map { id in lookup(id).map { NNInlineSVGView.signature($0, outside: lookup).0 } }
        return NNSVGReferenceKey(values: [filterValue, clip, mask, layers], targets: targets, ids: ids)
    }
}

/// A box's url() references and what it drew for them.
final class NNSVGReferences {
    let key: NNSVGReferenceKey
    weak var document: NNDocument?
    /// The clip/mask coverage on the box layer's mask, and the clip paths (box coordinates) for hit testing.
    var maskLayer: CALayer?
    /// Its frame in the box layer's coordinates (attachSVGMask places it in the coordinates of the mask it hangs on).
    var maskFrame: CGRect = .zero
    /// The mask layers' SVG <mask> coverages by id (svgMaskCoverage).
    var layerMasks: [String: (size: CGSize, scale: CGFloat, image: CGImage)] = [:]
    var clips: [NNSVGClip] = []
    var drawnMask: (size: CGSize, scale: CGFloat)?
    /// The filtered picture over the painting.
    var filterLayer: CALayer?
    var scheduled = false
    /// The last snapshot run through the graphs (its bytes and grid), and the request whose result may still land.
    var source: (data: Data, grid: CGRect, size: CGSize)?
    var generation = 0
    /// A graph run in flight, and the latest snapshot's run waiting for it (one at a time per box, the newest wins: each
    /// frame of an animation under the filter snapshots again; runs started side by side would all be stale when they
    /// land; the Kotlin twin's worker runs one at a time too, NNSVGBoxEffects).
    var running = false
    var queued: (() -> Void)?
    /// Graph runs started (tests).
    fileprivate(set) static var graphRuns = 0
    var observer: NSObjectProtocol?
    var flushes = -1

    init(key: NNSVGReferenceKey, document: NNDocument?) { self.key = key; self.document = document }
    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }

    private static let empty = NNElement(id: 0, tag: "g", props: [:], text: nil)

    /// Runs when a file the references name was read.
    var loaded: (() -> Void)?

    /// The builder that resolves the references (rooted at the first referenced element; the others by id).
    func node(_ s: NNComputedStyle, size: CGSize) -> NNSVGNode? {
        guard let doc = document else { return nil }
        // the builder's root only holds ids: the first element referenced, else an empty one (references to other files)
        let root = key.ids.lazy.compactMap({ doc.svgElement(id: $0) }).first ?? Self.empty
        return NNInlineSVGView.builder(root, document: doc, loaded: loaded).box(s, size: size)
    }
}

extension NNComputedStyle {
    /// `filter` names an SVG <filter> (the box's painting is then drawn into a layer of its own: NNBoxView+SVGReferences).
    var filtersByURL: Bool { (self[.filter].list.map { !$0.isEmpty && $0.allSatisfy { $0.list?.first?.keyword == "url" } }) == true }
}

extension NNDocument {
    /// The url() references of an HTML box's style (sync): the box redraws them when they or what they name change.
    func syncSVGReferences(_ el: NNElement, _ box: NNBox, _ s: NNComputedStyle) {
        guard !NNInlineStyle.isSVG(el.tag) else { return }
        let key = NNSVGReferenceKey.of(s) { [unowned self] in self.svgElement(id: $0) }
        guard key != nil || box.view.svgReferences != nil else { return }
        svgDependency(el, key != nil) // synced again when SVG content elsewhere changes
        box.view.setSVGReferences(key, document: self)
    }
}

extension UIView {
    /// Hidden only under its parent box's filter picture (NNBoxView.filterHidden): on screen, in the picture, so still
    /// hit-tested, accessible and decoding its images.
    var isHiddenByFilter: Bool { (superview as? NNBoxView)?.filterHidden?.contains { $0 === layer } == true }

    /// A picture landed in this view outside a document flush (a decoded image): the boxes above it whose filter shows a
    /// snapshot (url(), blur) take a new one.
    func filteredAncestorsRedraw() {
        if let b = self as? NNBoxView, b.dropLayer != nil { b.setNeedsDropShadow() } // its own drop-shadow picture too
        var v = superview
        while let cur = v {
            if let b = cur as? NNBoxView { b.setNeedsSVGFilter(); if b.blurLayer != nil { b.setNeedsBlur() }; if b.dropLayer != nil { b.setNeedsDropShadow() } }
            v = cur.superview
        }
    }
}

extension NNBoxView {
    func setSVGReferences(_ key: NNSVGReferenceKey?, document: NNDocument) {
        if svgReferences?.key == key { return }
        let old = svgReferences
        old?.maskLayer.map(detachSVGMask)
        if let f = old?.filterLayer, key?.filters != true {
            f.removeFromSuperlayer()
            showPainting()
        }
        guard let key else { svgReferences = nil; return }
        let refs = NNSVGReferences(key: key, document: document)
        refs.loaded = { [weak self] in // a referenced file arrived: draw the clip, mask, mask layers and filter again
            guard let self, let r = self.svgReferences else { return }
            r.drawnMask = nil; r.source = nil; r.layerMasks = [:] // (a <mask>'s <image> drawn before it was read)
            self.setNeedsLayout()
        }
        if key.filters {
            refs.filterLayer = old?.filterLayer ?? CALayer() // the previous picture stays until the new one is ready
            refs.observer = NotificationCenter.default.addObserver(forName: NNDocument.didLayout, object: document, queue: .main) { [weak self, weak document] _ in
                guard let self, let r = self.svgReferences, let document, r.flushes != document.flushes else { return }
                r.flushes = document.flushes // a flush (not a scroll): the content may have changed
                self.setNeedsSVGFilter()
            }
        }
        svgReferences = refs
        setNeedsLayout()
    }

    /// The coverage of the SVG <mask> `id` over the box (`size`, white where it lets the box show), the picture of a
    /// mask layer's `url(#id)` (CSS Masking 1 §7.1: its region and units against the border box), kept per size.
    func svgMaskCoverage(_ id: String, size: CGSize) -> CGImage? {
        guard let r = svgReferences, let doc = r.document, size.width > 0, size.height > 0 else { return nil }
        let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale)
        if let c = r.layerMasks[id], c.size == size, c.scale == scale { return c.image }
        guard let el = doc.svgElement(id: id), let n = NNInlineSVGView.builder(el, document: doc, loaded: r.loaded).maskLayer(id, size: size) else { return nil }
        let image = NNSVGRenderer().image(NNSVGDrawing(root: n, viewBox: nil, preserveAspectRatio: nil), size: size, scale: scale)
        if let image { r.layerMasks[id] = (size, scale, image) }
        return image
    }

    /// Outside a url() clip path: no hit (CSS Masking 1 §3; masks do not change hit testing). `p`: box coordinates.
    func svgClipContains(_ p: CGPoint) -> Bool {
        guard let r = svgReferences, !r.clips.isEmpty else { return true }
        return r.clips.allSatisfy { $0.path.contains(p, using: $0.evenOdd ? .evenOdd : .winding) }
    }

    /// The clip/mask coverage for the box's size (layoutSubviews, after layoutMasks), and a filter run scheduled.
    func layoutSVGReferences(_ b: CGRect) {
        guard let r = svgReferences, let s = style else { return }
        let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale)
        if r.filterLayer != nil { setNeedsSVGFilter() }
        if let d = r.drawnMask, d.size == b.size, d.scale == scale {
            if let m = r.maskLayer { attachSVGMask(m, frame: r.maskFrame, b) }
            return
        }
        r.drawnMask = (b.size, scale)
        guard let n = r.node(s, size: b.size), !n.clips.isEmpty || n.mask != nil else {
            if let m = r.maskLayer { detachSVGMask(m) }
            r.maskLayer = nil
            r.clips = []
            return
        }
        n.filters = []
        r.clips = n.clips
        // the coverage of everything the box may paint (its overflow too): the mask region, within the clip paths' box
        var extent = n.mask?.rect ?? .infinite
        if !n.clips.isEmpty { extent = extent.intersection(n.clips.map { $0.path.boundingBoxOfPath }.reduce(CGRect.null) { $0.union($1) }) }
        if extent.isInfinite { extent = CGRect(origin: .zero, size: b.size) }
        let m = r.maskLayer ?? CALayer()
        r.maskLayer = m
        let frame = extent.isNull ? .zero : extent.offsetBy(dx: b.minX, dy: b.minY)
        r.maskFrame = frame
        m.contents = nil
        if !extent.isNull, extent.width > 0, extent.height > 0 {
            n.shape = NNSVGShape(path: CGPath(rect: extent, transform: nil), fill: .color(.white))
            let wrap = NNSVGNode()
            wrap.transform = CGAffineTransform(translationX: -extent.minX, y: -extent.minY)
            wrap.children = [n]
            // at most 16 M px (64 MB; Android's limit too): a taller coverage is drawn at a lower scale, stretched
            let k = min(scale, (16_000_000 / (extent.width * extent.height)).squareRoot())
            m.contentsScale = k
            m.contents = NNSVGRenderer().image(NNSVGDrawing(root: wrap, viewBox: nil, preserveAspectRatio: nil), size: extent.size, scale: k)
        }
        attachSVGMask(m, frame: frame, b)
    }

    /// The coverage `m` (at `frame` in the layer's coordinates) as the layer's mask, or, when the layer already has
    /// another (a mask-image, a clip shape, rounded overflow), as the mask of the last mask in that chain (in its
    /// coordinates): both apply. Re-attached each layout (the other masks may be replaced).
    private func attachSVGMask(_ m: CALayer, frame: CGRect, _: CGRect) {
        var host: CALayer = layer, origin = CGPoint.zero
        while let next = host.mask, next !== m {
            origin = CGPoint(x: origin.x + next.frame.minX - next.bounds.minX, y: origin.y + next.frame.minY - next.bounds.minY)
            host = next
        }
        let f = host === layer ? frame : frame.offsetBy(dx: -origin.x, dy: -origin.y)
        if m.frame != f { m.frame = f }
        if host.mask !== m { host.mask = m }
    }

    private func detachSVGMask(_ m: CALayer) {
        var host: CALayer? = layer
        while let h = host, let next = h.mask {
            if next === m { h.mask = nil; return }
            host = next
        }
    }

    /// Re-snapshots after the current layout pass (the content must be laid out and drawn).
    func setNeedsSVGFilter() {
        guard let r = svgReferences, r.filterLayer != nil, !r.scheduled else { return }
        r.scheduled = true
        DispatchQueue.main.async { [weak self] in self?.renderSVGFilter() }
    }

    /// The box's painting snapshotted over the filters' grid, the graphs run off main, the picture put in place.
    private func renderSVGFilter() {
        guard let r = svgReferences, let out = r.filterLayer, let s = style else { return }
        r.scheduled = false
        let size = bounds.size, origin = bounds.origin
        func show(_ image: CGImage?, _ frame: CGRect) {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            if out.superlayer !== layer || layer.sublayers?.last !== out { layer.addSublayer(out) }
            out.frame = frame
            out.contents = image
            hidePainting(under: out)
            CATransaction.commit()
        }
        guard let n = r.node(s, size: size), !n.filters.isEmpty else { // the list is ignored: the painting as it is
            out.contents = nil
            showPainting()
            return
        }
        n.clips = []; n.mask = nil // the box layer's mask (layoutSVGReferences)
        var grid = CGRect.null
        for f in n.filters { grid = f.region.isEmpty ? grid : grid.union(f.region) }
        guard !grid.isNull, n.filters.allSatisfy({ !$0.region.isEmpty }) else { show(nil, .zero); return } // an empty region: not drawn
        var scale = window?.screen.scale ?? (traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale))
        // at the box's scale on screen (a scaled ancestor magnifies the picture: WPT filter-scaling-001), at most 8×
        if window != nil {
            let unit = layer.convert(CGRect(x: 0, y: 0, width: 1, height: 1), to: nil)
            if unit.width.isFinite, unit.height.isFinite { scale *= min(max(unit.width, unit.height, 1), 8) }
        }
        let limit: CGFloat = 4_000_000 // pixels, as NNSVGRenderer's filtered nodes
        if grid.width * grid.height * scale * scale > limit, let window {
            // a region far larger than the box (`width="999999"`): only the box and the window's visible part of it
            // (Filter Effects 1 §5 lets the region be clipped to the visible area), not a picture too coarse to show
            let visible = layer.convert(window.bounds, from: window.layer).offsetBy(dx: -origin.x, dy: -origin.y)
            let shown = grid.intersection(CGRect(origin: .zero, size: size).union(visible))
            if !shown.isNull, !shown.isEmpty {
                grid = shown
                for f in n.filters { f.region = f.region.intersection(shown) } // (the renderer's buffer: NNSVGRenderer.filtered)
            }
        }
        if grid.width * grid.height * scale * scale > limit { scale = sqrt(limit / (grid.width * grid.height)) }
        // the snapshot: the painting (shown for it, in the same main-thread turn: never on screen) over the grid
        showPainting()
        out.isHidden = true
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.preferredRange = .standard
        let snapshot = UIGraphicsImageRenderer(bounds: grid.offsetBy(dx: origin.x, dy: origin.y), format: format).image { layer.render(in: $0.cgContext) }
        out.isHidden = false
        if out.contents != nil || r.source == nil { hidePainting(under: out) }
        guard let cg = snapshot.cgImage, let data = cg.dataProvider?.data as Data? else { return }
        if let last = r.source, last.grid == grid, last.size == size, last.data == data, out.contents != nil { return }
        r.source = (data, grid, size)
        r.generation &+= 1
        let generation = r.generation, frame = grid.offsetBy(dx: origin.x, dy: origin.y)
        n.picture = (cg, grid)
        let wrap = NNSVGNode()
        wrap.transform = CGAffineTransform(translationX: -grid.minX, y: -grid.minY)
        wrap.children = [n]
        let drawing = NNSVGDrawing(root: wrap, viewBox: nil, preserveAspectRatio: nil)
        let gridSize = grid.size // the drawing is built here and only read there
        let run = { [weak self] in
            NNSVGReferences.graphRuns &+= 1
            DispatchQueue.global(qos: .userInitiated).async {
                let image = NNSVGRenderer().image(drawing, size: gridSize, scale: scale)
                DispatchQueue.main.async {
                    r.running = false
                    if let next = r.queued { r.queued = nil; r.running = true; next() }
                    guard let self, self.svgReferences === r, r.generation == generation, r.filterLayer === out else { return }
                    out.contentsScale = scale
                    show(image, frame)
                }
            }
        }
        if r.running { r.queued = run } else { r.running = true; run() }
    }
}

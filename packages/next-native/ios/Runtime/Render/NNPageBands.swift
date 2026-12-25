// The status bar's and the home indicator's bands of a page inset by the safe area (no `viewportFit: 'cover'`, SPEC
// §10.5): painted as the page's own edge is (Safari 26 tints its bars from the page; a UIKit screen's background goes to
// the screen's edges), so a page whose `min-h-dvh` root has a color does not end in two strips of the canvas. A band
// belongs to the page's content (it scrolls away with it) and goes on past the bar, for the rubber band.
//
// What counts as the page's edge: from the root down, the boxes over the edge that are as wide as the page and at least
// `minimum` tall (their color, gradient or picture), and the out-of-flow pictures behind or over them (a backdrop of
// blurred blobs, a hero's photo and its scrim): nothing with text or a control in it. Fixed and sticky boxes extend
// themselves (NNPositioning). One plain color is the layer's color; anything else is a row of `columns` pixels of the
// page's edge stretched over the band. No box is laid out or moved for it. Android: render/NNPageBands.kt (lockstep).

import UIKit

@MainActor
final class NNPageBand: UIView {
    /// A thin bar at the page's edge (a progress bar, an accent line) is no background.
    static let minimum: CGFloat = 24
    static let columns = 64

    private final class Row: CALayer {
        weak var band: NNPageBand?
        override func display() { MainActor.assumeIsolated { band?.paint() } } // (in the commit, after the boxes' layout)
        override func action(forKey event: String) -> CAAction? { nil }
    }
    override class var layerClass: AnyClass { Row.self }

    weak var document: NNDocument?
    let top: Bool

    init(document: NNDocument, top: Bool) {
        self.document = document
        self.top = top
        super.init(frame: .zero)
        (layer as? Row)?.band = self
        layer.contentsGravity = .resize
        layer.zPosition = -1e6 // below the page, its canvas and a refresh control
        isUserInteractionEnabled = false
        accessibilityElementsHidden = true
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    /// The page changed, or a picture of it arrived: painted again in this frame.
    static func pageChanged(_ view: UIView) {
        var v: UIView? = view
        while let cur = v {
            if let scroll = cur as? NNPageScrollView { for b in scroll.subviews where b is NNPageBand { b.layer.setNeedsDisplay() }; return }
            v = cur.superview
        }
    }

    /// The band as painted now, a still copy (no repaint): a page that leaves in a transition takes its edges with it
    /// (NNSegmentTransition: the bands stay in the scroll view, with the page that comes). nil: none shows.
    func picture() -> UIView? {
        guard !isHidden, bounds.height > 0 else { return nil }
        layer.displayIfNeeded()
        guard layer.contents != nil || layer.backgroundColor != nil else { return nil }
        let v = UIView(frame: frame)
        v.isUserInteractionEnabled = false
        v.layer.contents = layer.contents
        v.layer.contentsGravity = .resize
        v.layer.backgroundColor = layer.backgroundColor
        return v
    }

    /// One layer of the edge, bottom to top.
    private enum Paint { case color(CGColor), image(NNBoxView), all(UIView) }

    fileprivate func paint() {
        guard let document, let root = document.root?.box, bounds.height > 0 else { return clear() }
        let page = document.view, width = page.bounds.width, edge = top ? 0 : page.bounds.height
        guard width > 0 else { return clear() }
        var paints: [Paint] = []
        if let canvas = page.subviews.first(where: { $0 is NNCanvasView }) { paints.append(.all(canvas)) }
        collect(root, page, width, edge, &paints)
        // what an opaque color covers is not seen
        if let last = paints.lastIndex(where: { if case .color(let c) = $0 { return c.alpha >= 1 }; return false }) { paints.removeFirst(last) }
        if paints.isEmpty { return clear() }
        if paints.count == 1, case .color(let c) = paints[0] { layer.contents = nil; layer.backgroundColor = c; return }
        let columns = Self.columns
        guard let ctx = CGContext(data: nil, width: columns, height: 1, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return clear() }
        // the page's last point inside the edge, in UIKit's direction
        let y = top ? 0 : edge - 1
        ctx.translateBy(x: 0, y: 1)
        ctx.scaleBy(x: CGFloat(columns) / width, y: -1)
        ctx.translateBy(x: 0, y: -y)
        ctx.clip(to: CGRect(x: 0, y: y, width: width, height: 1))
        for p in paints {
            switch p {
            case .color(let c): ctx.setFillColor(c); ctx.fill(CGRect(x: 0, y: y, width: width, height: 1))
            case .image(let v): if let l = v.gradientLayer { draw(l, in: v, page, ctx) }
            case .all(let v): draw(v.layer, in: v, page, ctx)
            }
        }
        layer.backgroundColor = nil
        layer.contents = ctx.makeImage()
    }

    private func clear() { layer.contents = nil; layer.backgroundColor = nil }

    /// `l` (the view's own layer, or one in it) where it is on the page: its transform and its ancestors' included.
    private func draw(_ l: CALayer, in view: UIView, _ page: UIView, _ ctx: CGContext) {
        let o = l.convert(CGPoint.zero, to: page.layer), x = l.convert(CGPoint(x: 1, y: 0), to: page.layer), y = l.convert(CGPoint(x: 0, y: 1), to: page.layer)
        ctx.saveGState()
        ctx.concatenate(CGAffineTransform(a: x.x - o.x, b: x.y - o.y, c: y.x - o.x, d: y.y - o.y, tx: o.x, ty: o.y))
        ctx.setAlpha(CGFloat(l.opacity))
        l.render(in: ctx)
        ctx.restoreGState()
    }

    /// `last`: the last in-flow box of its parent (the root).
    private func collect(_ box: NNBox, _ page: UIView, _ width: CGFloat, _ edge: CGFloat, _ paints: inout [Paint], last: Bool = true) {
        let v = box.view
        guard let s = box.owner?.style, s[.visibility].keyword != "hidden", (s[.opacity].number ?? 1) >= 1 else { return }
        let position = box.isAnonymous ? "static" : s[.position].keyword ?? "static"
        guard position != "fixed", position != "sticky", v.window != nil else { return }
        let f = v.convert(v.bounds, to: page)
        let over = top ? f.minY <= 0.5 && f.maxY > Self.minimum : f.maxY >= edge - 0.5 && f.minY < edge - Self.minimum
        guard over else { // the page goes on past its box (`html { height: 100vh }` and taller content)
            if !top, last, box.kind == .container || box.kind == .grid, !s.clipsContent, let next = box.items.last(where: { !$0.isOutOfFlow }) { collect(next, page, width, edge, &paints) }
            return
        }
        let picture = box.kind == .image || box.hostedView is NNInlineSVGView
        let wide = f.minX <= 0.5 && f.maxX >= width - 0.5
        if picture || position == "absolute", Self.isPicture(box) {
            if wide || position == "absolute" { paints.append(.all(v)) }
            return
        }
        // a rounded card's corners show what is behind it; a text or a control is no background
        guard wide, box.kind == .container || box.kind == .grid, !NNCorners(s).isRounded else { return }
        if !v.paintsOnCanvas {
            if let c = v.paintedBackgroundColor, c.alpha > 0 { paints.append(.color(c)) }
            if v.gradientLayer != nil { paints.append(.image(v)) }
        }
        let z = { (b: NNBox) in b.isAnonymous ? 0 : b.owner?.style?[.zIndex].number ?? 0 }
        let items = box.items
        let end = top ? nil : items.last { !$0.isOutOfFlow }
        for b in items where z(b) < 0 { collect(b, page, width, edge, &paints, last: b === end) }
        // a list's rows away from the edge are skipped by their layout (thousands of them, at each layout): a transformed one is not
        let at = v.convert(CGPoint(x: 0, y: edge), from: page).y
        for b in items where z(b) >= 0 && !b.isOutOfFlow {
            let f = b.layoutFrame
            let away = top ? f.minY > at + 1 || f.maxY < at + Self.minimum - 1 : f.maxY < at - 1 || f.minY > at - Self.minimum + 1
            if away, b !== end, CATransform3DIsIdentity(b.view.layer.transform) { continue }
            collect(b, page, width, edge, &paints, last: b === end)
        }
        for b in items where z(b) >= 0 && b.isOutOfFlow { collect(b, page, width, edge, &paints, last: false) }
    }

    /// Only pictures and painted boxes in it: no text, control, web island or scroller.
    static func isPicture(_ box: NNBox) -> Bool {
        if box.kind == .image || box.hostedView is NNInlineSVGView { return true }
        guard box.kind == .container || box.kind == .grid, box.hostedView == nil, !(box.view.contentHost is UIScrollView),
              !isControl(box) else { return false }
        return box.items.allSatisfy(isPicture)
    }

    private static func isControl(_ box: NNBox) -> Bool {
        guard !box.isAnonymous, let tag = box.owner?.tag else { return false }
        return ["a", "button", "input", "select", "textarea", "label", "summary", "video", "audio", "iframe"].contains(tag)
    }

    /// A page that is taller than the viewport by no more than the home indicator's band, with nothing to read or tap
    /// in what is below the viewport (a last padding, a background): it fits the screen and does not scroll, as a native
    /// screen whose content keeps clear of the indicator. Text, a control, a picture in the flow or a scroller down there
    /// (or a bar over the page's bottom, whose padding the page's end is) scrolls as before.
    static func fits(_ document: NNDocument, inset: CGFloat) -> Bool {
        let height = CGFloat(document.env.height), over = document.contentSize.height - height
        guard over > 0.01, over <= inset + 0.01, let root = document.root?.box else { return false }
        let bar = document.positioning.fixed.contains { b in
            let f = b.layoutFrame
            return f.width > 0 && f.height > 0 && f.minY > height / 2 && f.minY < height
        } || document.positioning.sticky.contains { $0.owner?.style?[.bottom].number != nil }
        return !bar && !reads(root, below: height, at: 0, clip: .infinity)
    }

    private static func reads(_ box: NNBox, below limit: CGFloat, at y: CGFloat, clip: CGFloat) -> Bool {
        if box.isOutOfFlow, isPicture(box) { return false }
        let f = box.layoutFrame, top = y + f.minY
        var end = min(clip, top + f.height)
        if let tv = box.view as? NNTextView { end -= tv.contentInsets.bottom }
        let leaf = !(box.kind == .container || box.kind == .grid) || box.hostedView != nil || box.view.contentHost is UIScrollView || isControl(box)
        if leaf, f.height > 0 { return end > limit + 0.5 }
        let inner = box.owner?.style?.clipsContent == true ? min(clip, top + f.height) : clip
        return inner > limit + 0.5 && box.items.contains { reads($0, below: limit, at: top, clip: inner) }
    }
}

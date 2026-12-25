// CSS `backdrop-filter` (Tailwind `backdrop-blur-*`, `backdrop-saturate-*`…), drawn below the element's CSS background as
// the web draws it (SPEC §10.0: never Liquid Glass unless asked). UIKit has no public backdrop blur with a radius, only
// blur materials of a fixed strength that also saturate, so it is drawn one of two ways:
//
// A snapshot (exact): what lies behind the element (the windows below, its own box and whatever paints above it hidden)
// is rendered at a reduced scale (3 px of blur per pixel at most, which a blur hides), blurred with a true Gaussian of
// the CSS radius (three box passes, vImage, the edge extended as browsers do) and shown stretched over the box; the
// color functions (grayscale, sepia, saturate, hue-rotate, invert, contrast, opacity, brightness: Filter Effects 1 §12)
// are applied after, as one color matrix in sRGB in list order, as Chrome draws them. Used whenever the backdrop moves
// with the box (a box in the page or another scroll view, not sticky: a card's caption, Vela's footer pills), for the
// color functions (no public live counterpart; saturate(s ≥ 1) over a blur on a fixed or sticky box excepted: the material) and under Reduce Transparency (UIKit then draws no blur at all, Safari
// keeps blurring). It is redrawn in the frame a scroll view scrolls only for boxes the content moves under, that come into
// view or that lie over that scroll view from outside it (`contentScrolled`: a pill over a carousel row), within 0.1 s of
// a re-layout or an image arriving (`contentChanged`), and when the box moves
// or resizes; content animating behind it on its own (a CSS animation) is caught at those moments only. Behind it,
// content `CALayer.render` cannot draw (a video, a web island, Metal, another live material) switches the box to the
// material.
//
// The live material (cheap while scrolling): for boxes the content moves under (fixed, sticky), UIBlurEffect(.light),
// a Gaussian of 30 pt (UIKit's radius is the standard deviation, as CSS `blur()`'s is) with a 1.8x saturation boost and a
// translucent white layer (hidden: CSS blurs add no tint, the element's background is the tint), held at
// `fractionComplete = r / 30` of its strength by a paused UIViewPropertyAnimator. Residuals there (
//  §1, vela-blur-saturation.md): colors behind stay 1 + 0.8·r/30 times more saturated (grays, black
// and white exact), radii above 30 px are drawn at 30 px, UIKit samples a little beyond the element's edges; a
// `brightness() < 1` is a black layer over the blur. Public API only (App Review 2.5.1).
//
// UIKit drops a paused animator's effect when the app returns from the background or the appearance changes (the blur
// then shows at full strength or not at all), so it is rebuilt then; it must be stopped before it is released.
// XCUITest counts the paused animation as running: on a screen with a CSS backdrop its animations-idle wait runs into
// its timeout after every action (UI tests skip that wait; nothing renders per frame for it).

import Accelerate
import AVFoundation
import UIKit

final class NNBackdropView: UIVisualEffectView {
    /// The blur that is dialed down and its radius at full strength (CSS px).
    static let style = UIBlurEffect.Style.light
    static let fullRadius: CGFloat = 30

    /// The CSS blur radius (px) and the backdrop's brightness (at most 1).
    private(set) var radius: CGFloat = 0
    private(set) var brightness: CGFloat = 1
    /// The color functions drawn on the snapshot (nil: none beyond a brightness ≤ 1 over the material).
    private(set) var colors: NNColorMatrix?
    private var animator: UIViewPropertyAnimator?
    private var dimming: UIView?
    /// The animator is (re)built once the view is in a window with a size (an effect assigned before renders no
    /// backdrop), and again after the app returns from the background or the appearance changes.
    private var needsRebuild = true

    override init(effect: UIVisualEffect?) {
        super.init(effect: nil)
        isUserInteractionEnabled = false
        clipsToBounds = true // cut to the box's corners: the CSS backdrop is clipped to the border box
        NotificationCenter.default.addObserver(self, selector: #selector(invalidate), name: UIApplication.willEnterForegroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(invalidate), name: UIAccessibility.reduceTransparencyStatusDidChangeNotification, object: nil)
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (view: NNBackdropView, _) in view.invalidate() }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    deinit {
        animator?.stopAnimation(true) // releasing a paused animator raises
    }

    /// `colorsInMaterial`: the color functions are saturate(s ≥ 1) over a blur, which the live material stands in for on
    /// a box the content moves under (wantsSnapshot).
    func configure(radius: CGFloat, brightness: CGFloat, colors: NNColorMatrix? = nil, colorsInMaterial: Bool = false) {
        if colors != self.colors { self.colors = colors; invalidate(); setNeedsSnapshot() }
        if colorsInMaterial != self.colorsInMaterial { self.colorsInMaterial = colorsInMaterial; invalidate() }
        if brightness != self.brightness {
            self.brightness = brightness
            if brightness < 1 {
                let d = dimming ?? UIView()
                d.backgroundColor = .black
                d.isUserInteractionEnabled = false
                d.alpha = 1 - brightness // black at 1 - b over the blur multiplies it by b, as brightness(b) does
                if dimming == nil { contentView.addSubview(d); dimming = d; setNeedsLayout() }
            } else {
                dimming?.removeFromSuperview()
                dimming = nil
            }
        }
        guard radius != self.radius else { return }
        let old = self.radius
        self.radius = radius
        // a new radius of a live material (an animated or transitioned backdrop blur, every frame): the paused animator
        // moves to it; a rebuild only when the blur appears, goes or the snapshot draws it
        if let animator, old > 0, radius > 0, snapshot == nil, !needsRebuild {
            animator.fractionComplete = min(radius / Self.fullRadius, 1)
        } else {
            invalidate()
        }
    }

    @objc private func invalidate() {
        needsRebuild = true
        setNeedsLayout()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { live = false; invalidate(); return }
        Self.materials.remove(self)
        // out of the window (its box freed, its page parked): a paused animator retains the view it animates (view ->
        // animator -> animation state -> view), so deinit never ran and every blurred box a page dropped stayed alive
        //. Built again when the view is back in a window.
        animator?.stopAnimation(true)
        animator = nil
        effect = nil
        needsRebuild = true
    }

    #if DEBUG
    /// DOM tests: whether a paused blur animator is held (memory-soak's guard).
    var holdsAnimator: Bool { animator != nil }
    #endif

    override func layoutSubviews() {
        super.layoutSubviews()
        dimming?.frame = contentView.bounds
        if !needsRebuild, window != nil, wantsSnapshot != (snapshot != nil) { needsRebuild = true } // became sticky…
        if needsRebuild, window != nil, !bounds.isEmpty {
            needsRebuild = false
            rebuild()
        }
        hideMaterialColor()
        if let snapshot {
            snapshot.frame = contentView.bounds // no implicit animation: its delegate returns none
            if let window, convert(bounds, to: window) != snapshotRect { setNeedsSnapshot() }
        }
    }

    private func rebuild() {
        animator?.stopAnimation(true)
        animator = nil
        effect = nil
        let snapshots = wantsSnapshot
        if snapshots, snapshot == nil {
            let layer = CALayer()
            layer.delegate = snapshotDrawer
            layer.needsDisplayOnBoundsChange = false
            snapshotDrawer.view = self
            contentView.layer.insertSublayer(layer, at: 0)
            snapshot = layer
            Self.snapshotting.add(self)
            setNeedsLayout()
            // the commit that first draws it may draw the views behind later in the same pass (their text has no
            // contents yet): drawn again once that commit is done
            DispatchQueue.main.async { [weak self] in self?.setNeedsSnapshot() }
        } else if !snapshots, let layer = snapshot {
            layer.removeFromSuperlayer()
            snapshot = nil
            snapshotRect = nil
            Self.snapshotting.remove(self)
        }
        if snapshots || radius <= 0 {
            Self.materials.remove(self)
            return setNeedsSnapshot()
        }
        Self.materials.add(self)
        guard !transparentAncestor else { return }
        let style = Self.style
        let a = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak self] in self?.effect = UIBlurEffect(style: style) }
        a.pausesOnCompletion = true
        a.fractionComplete = min(radius / Self.fullRadius, 1) // activates the animator, paused at that fraction
        animator = a
        hideMaterialColor()
    }

    /// Drawn from a snapshot: the color functions and Reduce Transparency always (nothing live can draw them), a blur
    /// when its backdrop moves with the box (the material's saturation boost and 30 px cap are gone; nothing to redraw
    /// while scrolling) and holds nothing a snapshot cannot show. Except a blur with saturate(s ≥ 1) alone on a box the
    /// content moves under (fixed, sticky): the snapshot was redrawn in every frame of a scroll (render, three box blurs,
    /// the matrix: most of the main thread while Edge's landing glided under its `backdrop-blur-xl backdrop-saturate-150`
    /// header); the material saturates on its own (1 + 0.8·r/30: ×1.64 at 24 px for
    /// CSS's ×1.5), nearer than for the plain blur it already draws there.
    private var wantsSnapshot: Bool {
        (colors != nil && !(colorsInMaterial && !backdropIsStill))
            || radius > 0 && (UIAccessibility.isReduceTransparencyEnabled || !live && backdropIsStill)
    }
    private var colorsInMaterial = false

    /// The last snapshot met content `CALayer.render` does not draw (a video, a web island, Metal, another live
    /// material): the live material instead, until the box is shown in a window again.
    private var live = false

    /// The box scrolls with what is behind it: it is in a scroll view, not fixed (the fixed layer is outside the page's
    /// scroll view) and not sticky, nor in a sticky box, up to that scroll view.
    private var backdropIsStill: Bool {
        var v = superview
        while let cur = v, !(cur is UIScrollView) {
            if let box = cur as? NNBoxView, box.style?[.position].keyword == "sticky" { return false }
            v = cur.superview
        }
        // A modal's backdrop sits over the presenting window. Rendering the
        // window's layers for a snapshot can leave the first glass tab sharp,
        // even when we subsequently fall back to the live material.
        if v is NNOverlayScrollView, (superview as? NNBoxView)?.element?.props["$nnPart"]?.string == "backdrop",
           let page = v?.subviews.first(where: { $0 is NNDocumentView }) as? NNDocumentView,
           page.document?.overlays.bottomBar?() != nil { return false }
        return v != nil
    }

    // MARK: - The snapshot: a blurred picture of what is behind

    /// The layer showing the blurred snapshot, and the window rect it was taken for.
    private(set) var snapshot: CALayer?
    private var snapshotRect: CGRect?
    private let snapshotDrawer = NNBackdropSnapshotDrawer()
    private static let snapshotting = NSHashTable<NNBackdropView>.weakObjects()

    // A live material can stay mounted under a closed ancestor. Track it
    // while suspended too, since its own style and bounds need not change.
    private static let materials = NSHashTable<NNBackdropView>.weakObjects()

    // A snapshot skipped while transparent can be stale even at the same rect.
    // Schedule it in the revealing commit, including paint-only restyles that
    // don't call contentChanged(). Core Animation coalesces display requests.
    static func opacityChanged(_ box: NNBoxView) {
        if materials.count > 0 {
            for view in materials.allObjects where view.isDescendant(of: box) {
                if (view.animator != nil) == view.transparentAncestor { view.invalidate() }
            }
        }
        guard snapshotting.count > 0 else { return }
        for view in snapshotting.allObjects where view.isDescendant(of: box) {
            view.setNeedsSnapshot()
        }
    }

    private var transparentAncestor: Bool {
        var ancestor = superview
        while let view = ancestor {
            // The model can already be at zero during a fade. A scroll timeline
            // can also reveal the box without a restyle (NNBoxAnimations).
            if let box = view as? NNBoxView, box.alpha == 0, box.style?[.opacity].number == 0,
               !box.animatesStacking, box.layer.animationKeys()?.isEmpty != false,
               (box.style?[.animationName].list ?? []).allSatisfy({ $0.keyword == "none" }) {
                return true
            }
            ancestor = view.superview
        }
        return false
    }

    /// A scroll view scrolled (the page or an `overflow: auto` box): snapshots that may show something else now are
    /// redrawn in this frame: boxes the content moves under (fixed, sticky), boxes coming into view, and boxes outside
    /// it over it (a pill placed over a carousel row, its sibling: the row's content moves behind it).
    static func contentScrolled(_ scrolled: UIScrollView) {
        guard snapshotting.count > 0 else { return }
        let over = scrolled.window.map { scrolled.convert(scrolled.bounds, to: $0) } ?? .null
        for view in snapshotting.allObjects {
            guard let window = view.window, !view.transparentAncestor else { continue }
            // (not one holding it: a blurred sheet's own list is not its backdrop)
            let outsideOver = !view.isDescendant(of: scrolled) && !scrolled.isDescendant(of: view.superview ?? view)
                && view.convert(view.bounds, to: window).intersects(over)
            if outsideOver || view.backdropMayHaveChanged() { view.setNeedsSnapshot() }
        }
    }

    /// The page changed (a flush: everything; an image arrived: `in` it): the snapshots on screen over it are redrawn,
    /// at most ten times a second (an image only redraws the boxes over it: a fling bringing in photos under blurred
    /// captions redrew every caption on screen per photo). The views are kept and placed when the redraw is due: a
    /// scroll meanwhile moves the caption with its photo. A box off screen over an image is redrawn once it is back.
    static func contentChanged(in view: UIView? = nil) {
        if let view { NNPageBand.pageChanged(view) } // (a picture at the page's edge)
        guard snapshotting.count > 0 else { return }
        if let view { changedViews.add(view) } else { changedAll = true }
        guard !changeScheduled else { return }
        changeScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            let all = changedAll, views = changedViews.allObjects
            changeScheduled = false
            changedAll = false
            changedViews.removeAllObjects()
            let rects = views.compactMap { v in v.window.map { v.convert(v.bounds, to: $0) } }
            for view in snapshotting.allObjects {
                guard let window = view.window else { continue }
                let rect = view.convert(view.bounds, to: window)
                let visible = rect.intersects(window.bounds)
                guard (visible && all) || rects.contains(where: { $0.intersects(rect) }) else { continue }
                // An image may arrive off screen in the same interval as a page flush.
                // Don't depend on Core Animation displaying an offscreen layer.
                if visible { view.setNeedsSnapshot() } else { view.snapshotContentRect = nil }
            }
        }
    }
    private static var changeScheduled = false
    private static var changedAll = false
    private static let changedViews = NSHashTable<UIView>.weakObjects()

    /// Redrawn while Core Animation commits this frame (after layout: everything behind is where it will be shown).
    private func setNeedsSnapshot() { snapshot?.setNeedsDisplay() }

    /// Where the last snapshot was taken: the box in its scroll view's content (nil: in no scroll view: fixed), and
    /// the part of it drawn (all of it in a scroll view, which is unclipped while it renders; else the part on screen).
    private var snapshotContentRect: CGRect?
    private var snapshotVisibleRect: CGRect?

    /// A box that scrolls with the content behind it shows the same backdrop at any scroll position: only boxes that
    /// stay put while content moves under them (`position: fixed`, a sticky bar) or that come into view redraw.
    private func backdropMayHaveChanged() -> Bool {
        guard let window else { return false }
        let rect = convert(bounds, to: window)
        let visible = rect.intersection(window.bounds)
        guard !visible.isNull, !visible.isEmpty else { return false } // off screen: redrawn when it comes into view
        guard let scroller = scrollAncestor else { return true } // fixed: the page moves under it
        let inContent = convert(bounds, to: scroller)
        let fullyShown = snapshotVisibleRect.map { abs($0.width - rect.width) < 0.5 && abs($0.height - rect.height) < 0.5 } ?? false
        let moved = snapshotContentRect.map { abs($0.minX - inContent.minX) > 0.25 || abs($0.minY - inContent.minY) > 0.25 } ?? true
        return moved || !fullyShown
    }

    /// Filter Effects 2 §3 (Backdrop Root): the nearest ancestor box with a filter, opacity below 1, a mask, a clip-path,
    /// a backdrop-filter or a mix-blend-mode, or a `will-change` naming one of them (nil: the page, the windows behind); its own painting and its content
    /// before this box are the backdrop, nothing outside it.
    private var backdropRoot: NNBoxView? {
        var v = superview?.superview
        while let cur = v {
            if let box = cur as? NNBoxView, let s = box.style, Self.isBackdropRoot(s) { return box }
            v = cur.superview
        }
        return nil
    }

    static func isBackdropRoot(_ s: NNComputedStyle) -> Bool {
        !(s[.filter].list ?? []).isEmpty || (s[.opacity].number ?? 1) < 1 || s[.mask] != .keyword("none")
            || NNBackgroundImages.paints(s, .mask) || s[.clipPath] != .keyword("none") || !(s[.backdropFilter].list ?? []).isEmpty
            || (s[.mixBlendMode].keyword ?? "normal") != "normal"
            || (s[.willChange].keyword ?? "auto").split(separator: " ").contains { willChangeRoots.contains(String($0)) }
    }

    /// The properties whose non-initial values make a Backdrop Root: `will-change` naming one makes one too (§3).
    static let willChangeRoots: Set<String> = ["filter", "opacity", "mask", "mask-image", "mask-border", "clip-path", "backdrop-filter", "mix-blend-mode"]

    private var scrollAncestor: UIScrollView? {
        var v = superview
        while let cur = v, !(cur is UIScrollView) { v = cur.superview }
        return v as? UIScrollView
    }

    fileprivate func drawSnapshot(_ layer: CALayer) {
        guard let window, bounds.width > 0, bounds.height > 0, radius > 0 || colors != nil, !transparentAncestor else { return }
        let rect = convert(bounds, to: window)
        guard rect.intersects(window.bounds) else { snapshotContentRect = nil; return } // off screen: taken when it comes into view
        snapshotRect = rect
        snapshotVisibleRect = rect.intersection(window.bounds)
        snapshotContentRect = scrollAncestor.map { convert(bounds, to: $0) }
        // the scale of the snapshot: 3.5 px per CSS radius (σ = 3.5 px: 7-px boxes below, with the resampling's own
        // blur), never above 1 px per point; unblurred, the screen's
        let scale = radius > 0 ? min(1, max(0.05, 3.5 / radius)) : window.screen.scale
        let width = max(1, Int(ceil(rect.width * scale))), height = max(1, Int(ceil(rect.height * scale)))
        let bytesPerRow = width * 4
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: bytesPerRow,
                                      space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return }
        // what lies behind: the windows up to this one, with the element's own box (this view's superview) hidden, and
        // views that do not reach the box hidden too (rendering walks every layer it is given: a long page costs)
        let own = superview?.layer ?? self.layer
        var hidden: [CALayer] = own.isHidden ? [] : [own]
        own.isHidden = true
        Self.hideAbove(own, &hidden) // the backdrop is what paints before the box (Filter Effects 2 §3)
        // the scroll views around the box unclipped while it renders: the whole box is drawn even partly off screen, so
        // a box coming into view is drawn once, not in every frame until it is all in (restored before the commit)
        var unclipped: [CALayer] = []
        var up = superview
        while let v = up, v !== window {
            if v is UIScrollView, v.layer.masksToBounds { v.layer.masksToBounds = false; unclipped.append(v.layer) }
            up = v.superview
        }
        if !unclipped.isEmpty { snapshotVisibleRect = rect }
        var unrenderable = false
        context.scaleBy(x: scale, y: -scale)
        context.translateBy(x: -rect.minX, y: -rect.maxY)
        if let root = backdropRoot { // only what its Backdrop Root holds (transparent around it)
            Self.hideOutside(root.layer, rect: root.convert(bounds, from: self), &hidden, &unrenderable)
            let origin = root.convert(root.bounds.origin, to: window)
            context.translateBy(x: origin.x, y: origin.y)
            root.layer.render(in: context)
        } else {
        for w in (window.windowScene?.windows ?? [window]).sorted(by: { $0.windowLevel < $1.windowLevel }) where !w.isHidden && w.windowLevel <= window.windowLevel {
            Self.hideOutside(w.layer, rect: window.layer.convert(rect, to: w.layer), &hidden, &unrenderable)
            context.saveGState()
            let origin = w.convert(CGPoint.zero, to: window)
            context.translateBy(x: origin.x, y: origin.y)
            w.layer.render(in: context)
            context.restoreGState()
            if w === window { break }
        }
        }
        for layer in hidden { layer.isHidden = false }
        for layer in unclipped { layer.masksToBounds = true }
        if unrenderable, colors == nil, !UIAccessibility.isReduceTransparencyEnabled { // the live material shows it
            live = true
            return invalidate()
        }
        // Gaussian of σ = radius · scale px: three box blurs of width w (variance (w² − 1) / 4), odd (vImage), less the
        // variance the resampling adds (≈ 1/12 px² drawing at the reduced scale, 1/6 px² stretching it back bilinearly):
        // σ = the CSS radius (a width rounded up to odd drew it 20 % wider)
        let sigma = radius * scale
        let boxWidth: CGFloat = (4 * max(0, sigma * sigma - 0.25) + 1).squareRoot()
        let halfBox = Int(((boxWidth - 1) / 2).rounded())
        let box = UInt32(max(1, 2 * halfBox + 1))
        if radius > 0, box > 1, let data = context.data {
            var src = vImage_Buffer(data: data, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: bytesPerRow)
            if let tmp = malloc(bytesPerRow * height) {
                var dst = vImage_Buffer(data: tmp, height: src.height, width: src.width, rowBytes: bytesPerRow)
                for pass in 0..<3 {
                    if pass % 2 == 0 {
                        vImageBoxConvolve_ARGB8888(&src, &dst, nil, 0, 0, box, box, nil, vImage_Flags(kvImageEdgeExtend))
                    } else {
                        vImageBoxConvolve_ARGB8888(&dst, &src, nil, 0, 0, box, box, nil, vImage_Flags(kvImageEdgeExtend))
                    }
                }
                memcpy(data, tmp, bytesPerRow * height) // three passes end in `dst`
                free(tmp)
            }
        }
        if let colors, let data = context.data {
            var buffer = vImage_Buffer(data: data, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: bytesPerRow)
            Self.applyColors(colors, &buffer)
        }
        layer.contents = context.makeImage()
        layer.contentsGravity = .resize
    }

    /// The color matrix on premultiplied BGRA pixels, in place: unpremultiplied, multiplied (rgb' = M · [r g b 1],
    /// a' = a · alpha; vImage's pixels are row vectors in memory order B, G, R, A), premultiplied again. The
    /// coefficients are Int16 over a divisor: 256, halved while the largest would not fit (`contrast(200)`,
    /// `brightness(500)`: a coarser fraction, the channels saturate anyway); past 32767 they clamp.
    static func applyColors(_ c: NNColorMatrix, _ buffer: inout vImage_Buffer) {
        let channel = [2, 1, 0] // CSS r, g, b → memory index
        var largest = abs(c.alpha)
        for row in 0..<3 { for col in 0..<3 where abs(c.m[row * 4 + col]) > largest { largest = abs(c.m[row * 4 + col]) } }
        var divisor: Int32 = 256
        while divisor > 1, largest * Double(divisor) > 32767 { divisor /= 2 }
        let d = Double(divisor)
        func int16(_ x: Double) -> Int16 { x.isNaN ? 0 : Int16(min(max(x.rounded(), -32768), 32767)) }
        func int32(_ x: Double) -> Int32 { x.isNaN ? 0 : Int32(min(max(x.rounded(), -2e9), 2e9)) }
        var matrix = [Int16](repeating: 0, count: 16), bias = [Int32](repeating: divisor / 2, count: 4)
        for row in 0..<3 {
            for col in 0..<3 { matrix[channel[col] * 4 + channel[row]] = int16(c.m[row * 4 + col] * d) }
            bias[channel[row]] += int32(c.m[row * 4 + 3] * 255 * d)
        }
        matrix[15] = int16(c.alpha * d)
        // (the RGBA functions take any order with alpha last)
        vImageUnpremultiplyData_RGBA8888(&buffer, &buffer, vImage_Flags(kvImageNoFlags))
        vImageMatrixMultiply_ARGB8888(&buffer, &buffer, matrix, divisor, nil, bias, vImage_Flags(kvImageNoFlags))
        vImagePremultiplyData_RGBA8888(&buffer, &buffer, vImage_Flags(kvImageNoFlags))
    }

    /// Hides the views under `layer` whose frames miss `rect` (in `layer`'s coordinates), descending into those that
    /// reach it. Views' layers only: they never animate being hidden and shown (their view is their delegate).
    private static func hideOutside(_ layer: CALayer, rect: CGRect, _ hidden: inout [CALayer], _ unrenderable: inout Bool) {
        guard let sublayers = layer.sublayers else { return }
        for sub in sublayers where !sub.isHidden {
            if sub.frame.intersects(rect), sub.opacity > 0, isUnrenderable(sub) { unrenderable = true }
            guard sub.delegate is UIView else { continue }
            let parent = sub.sublayers?.isEmpty == false
            // a view that does not clip may have children outside its frame (CSS overflow: visible, a page's content
            // past its root box): it stays, and its children are looked at instead
            if !sub.frame.intersects(rect), sub.masksToBounds || !parent {
                sub.isHidden = true
                hidden.append(sub)
            } else if parent {
                let inSub = CATransform3DIsIdentity(sub.transform)
                    ? rect.offsetBy(dx: sub.bounds.minX - sub.frame.minX, dy: sub.bounds.minY - sub.frame.minY)
                    : sub.convert(rect, from: layer)
                hideOutside(sub, rect: inSub, &hidden, &unrenderable)
            }
        }
    }

    /// What `CALayer.render(in:)` leaves out: video frames, Metal content, web views (drawn in another process),
    /// live materials (another backdrop's blur). WebKit by name: importing it would link it into every app at launch
    /// (NNWebKit loads it on a web island's first use; perf-drift-11).
    private static func isUnrenderable(_ layer: CALayer) -> Bool {
        if layer is AVPlayerLayer || layer is CAMetalLayer { return true }
        guard let v = layer.delegate as? UIView else { return false }
        if (v as? UIVisualEffectView)?.effect != nil { return true }
        if let web = NSClassFromString("WKWebView"), v.isKind(of: web) { return true }
        return false
    }

    /// Hides what paints above `own` (its later sibling views and those with a higher zPosition, at every level up to
    /// the window): drawn after the box, they are not its backdrop (a fixed bar, a sticky header over it).
    private static func hideAbove(_ own: CALayer, _ hidden: inout [CALayer]) {
        var child = own
        while let parent = child.superlayer {
            if let subs = parent.sublayers, let at = subs.firstIndex(of: child) {
                for (i, sib) in subs.enumerated() where sib !== child && !sib.isHidden && sib.delegate is UIView
                    && (sib.zPosition > child.zPosition || sib.zPosition == child.zPosition && i > at) {
                    sib.isHidden = true
                    hidden.append(sib)
                }
            }
            if parent.delegate is UIWindow { break }
            child = parent
        }
    }

    /// The material's translucent color layer: a plain colored view among the effect view's own subviews (not the
    /// backdrop, which has no background color, nor `contentView`). Without it the blur adds no tint, as in CSS. If
    /// UIKit ever draws it differently, the blur keeps the material's light tint: still a blur, never glass.
    private func hideMaterialColor() {
        let content = contentView
        for v in subviews where v !== content && v.backgroundColor != nil && !v.isHidden { v.isHidden = true }
    }
}

/// Draws an NNBackdropView's snapshot when Core Animation asks its layer to display (a UIView cannot be the delegate of
/// another layer).
private final class NNBackdropSnapshotDrawer: NSObject, CALayerDelegate {
    weak var view: NNBackdropView?

    func display(_ layer: CALayer) {
        MainActor.assumeIsolated { view?.drawSnapshot(layer) }
    }

    func action(for layer: CALayer, forKey event: String) -> CAAction? { NSNull() } // contents swap without a fade
}

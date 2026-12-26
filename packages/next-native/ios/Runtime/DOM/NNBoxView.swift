// UIKit views for layout boxes, painted from the computed style. Layers of one box, bottom to top (CSS painting
// order): outer box-shadows, the material (CSS backdrop blur, or opt-in Liquid Glass / system blur), background
// (color, or a fill layer for mixed radii / blurs), gradient, inset shadows, borders, children, outline. Children live
// in `contentView`: the view
// itself, or an inner view that clips or scrolls (overflow) or groups glass children, so that the box's own shadows
// and outline are never clipped with them.
// NNTextView additionally draws an inline formatting context inside the content box.

import UIKit
import yoga

public class NNBoxView: UIView {
    /// The box this view renders (hit testing maps views back to elements through it).
    weak var box: NNBox?
    private(set) var corners = NNCorners()
    /// The last applied style.
    private(set) var style: NNComputedStyle?
    /// Scrollable overflow of the children (set by layout; the content size of a scrolling content view).
    var contentExtent: CGSize = .zero { didSet { if contentExtent != oldValue { setNeedsLayout() } } }
    /// A right-to-left scroll container's overflow past its left padding edge (NNBox.applyLayout): its scroll view's
    /// contentInset.left, so that contentOffset.x is CSS scrollLeft (0 at the start, negative leftwards).
    var contentLeftOverflow: CGFloat = 0 { didSet { if contentLeftOverflow != oldValue { setNeedsLayout() } } }
    /// Where child box views go.
    var contentView: UIView { (contentHost as? UIVisualEffectView)?.contentView ?? contentHost ?? self }
    private(set) var contentHost: UIView?
    /// `overflow: hidden` (neither axis auto/scroll): a scroll container only scripts scroll (CSS Overflow 3 §3.1:
    /// scrollTop/scrollLeft, scrollTo, scrollIntoView, focus()); the offset (CSS px) moves its clip host's bounds.
    /// `clip` does not scroll. Android: NNClipView's scrollX/scrollY.
    private(set) var scriptOffset = CGPoint.zero
    /// The axes a script scrolls (the `hidden` ones of a clipping box).
    var scriptAxes: (x: Bool, y: Bool) {
        guard contentHost is NNClipView, let s = style else { return (false, false) }
        return (s[.overflowX].keyword == "hidden", s[.overflowY].keyword == "hidden")
    }
    /// `p` within the script-scrolled axes' range (the scrollable overflow past the padding box; 0 on the others).
    func clampedScriptOffset(_ p: CGPoint) -> CGPoint {
        let a = scriptAxes
        return CGPoint(x: a.x ? min(max(p.x, 0), max(contentExtent.width - bounds.width, 0)) : 0,
                       y: a.y ? min(max(p.y, 0), max(contentExtent.height - bounds.height, 0)) : 0)
    }
    /// Scrolls an `overflow: hidden` box (forms.js, NNFormsBridge.scrollIntoView); false when it does not move. Its
    /// island element's scroll listeners hear of it, as of a scroll view's (NNContentScrollDelegate).
    @discardableResult
    func scrollByScript(to p: CGPoint, animated: Bool = false, in document: NNDocument) -> Bool {
        guard let host = contentHost as? NNClipView else { return false }
        let to = clampedScriptOffset(p)
        let moving = host.layer.animation(forKey: "nnScroll") != nil
        let from = (moving ? host.layer.presentation()?.bounds.origin : nil) ?? host.bounds.origin
        if moving && !animated {
            host.layer.removeAnimation(forKey: "nnScroll")
            if to == scriptOffset { document.updateTextVisibility(in: host) }
        }
        guard to != scriptOffset else { return false }
        scriptOffset = to
        setNeedsLayout(); layoutIfNeeded()
        if animated { // the bounds' move; the offset is already the new one (scrollTop reads it)
            let a = CABasicAnimation(keyPath: "bounds.origin")
            a.fromValue = NSValue(cgPoint: from); a.duration = 0.3; a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            CATransaction.begin()
            CATransaction.setCompletionBlock { [weak host, weak document] in
                // Cull again at rest. A replacement animation has its own path and completion.
                guard let host, host.layer.animation(forKey: "nnScroll") == nil else { return }
                document?.updateTextVisibility(in: host)
            }
            host.layer.add(a, forKey: "nnScroll")
            CATransaction.commit()
        }
        document.updateTextVisibility(in: host)
        NotificationCenter.default.post(name: NNDocument.didLayout, object: document, userInfo: ["scroll": true]) // IntersectionObserver
        if let box { document.boxScrolled(box) } // (its scroll anchoring)
        if let el = box?.owner, el.id > 0, el.props["$events"]?.array?.contains(.string("onScroll")) == true {
            NNEventLoop.afterEvent { [weak document] in document?.dispatch("scroll", at: el, bubbles: false) }
        }
        return true
    }
    /// The element is a carousel's viewport (`$nnCarousel`, DOM/NNCarousel): its scroll view's snaps, loop and drift.
    private(set) var carousel: NNCarousel?
    /// The box hosts an inline svg, which clips its own drawing (`overflow`): no clipping host for it.
    var hostsReplacedContent = false
    /// Spacing at which glass children merge (`--native-glass-spacing`), nil unless two or more children are glass:
    /// they then render together in a UIGlassContainerEffect, like grouped system glass (iOS 26).
    private(set) var glassGroupSpacing: CGFloat?

    // Decoration layers (NNBoxView+Effects.swift), nil when unused.
    var shadowLayer: CALayer?
    /// The CSS backdrop blur (NNBackdropView), Liquid Glass or a system blur (NNBoxView+Material.swift).
    var materialView: UIVisualEffectView?
    /// The material's effect until `materialView` is first laid out.
    var pendingEffect: UIVisualEffect?
    /// The glass effect of a glass box: shown while the box is visible (NNBoxView+Material.swift: glass appears and
    /// disappears by animating its effect, never its alpha).
    var glassEffect: UIVisualEffect?
    /// CSS opacity of a glass box, which goes to its content and decorations instead of the view's alpha.
    var cssOpacity: CGFloat = 1
    /// An atomic inline's: the opacity of the inline elements around it on its line (an inline box has no view of its own;
    /// CSS applies its opacity to all its content: a `content-header-link` anchor at opacity 0 hides its icon), multiplied
    /// into its own (NNBoxAnimations.transition).
    var inlineAlpha: CGFloat = 1
    /// A glass box hidden with a transition stays visible while its glass dematerializes.
    var glassHiding = false
    /// A keyframe animation faded a glass box out (and holds it there): its glass is gone too.
    var glassHiddenByAnimation = false
    var fillLayer: CAShapeLayer?
    /// The background colour of a uniformly rounded box under a border it shrinks for (`bleedInset`, equal widths): a
    /// plain layer inset by the bleed with the inner radius, instead of the box layer's own colour (Core Animation
    /// antialiases a layer's colour and a border at the same curve, so the colour fringed the border's outer edge).
    var bleedLayer: CALayer?
    /// `background-clip` of the background color (the last layer's): its painting area's inset, nil for border-box.
    var backgroundInset: UIEdgeInsets?
    /// `background-image` layers (gradients, tiled per background-size/-position/-repeat): NNBackgroundImages.
    var gradientLayer: CALayer?
    /// The mask's layers when NNMaskComposite draws them into one picture (off the layer tree).
    var maskHolder: CALayer?
    /// `background-blend-mode`: the background color, painted under the image layers in their container (they blend with
    /// it) instead of by the box.
    var blendColor: UIColor?
    /// A stacking context with a box that blends inside it (`mix-blend-mode`, set by NNDocument): an isolated group.
    var isolatesBlending = false {
        didSet {
            guard isolatesBlending != oldValue else { return }
            updateCompositing()
            if let s = style, s.clipsContent, !corners.isRounded {
                paintBackground(s, s.colorMatrix)
                arrangeDecorations()
                setNeedsLayout()
            }
        }
    }
    /// The root's (or the body's propagated) background with images (CSS Backgrounds 3 §2.11.2): the canvas paints its
    /// images (NNCanvasView) over its colour (the screen's, NNDocument.canvasColor); the box paints neither (its opaque
    /// colour hid the canvas's images).
    var paintsOnCanvas = false {
        didSet {
            guard paintsOnCanvas != oldValue else { return }
            setNeedsLayout()
            if !hidesOwnPainting, let s = style { paintBackground(s, s.colorMatrix); arrangeDecorations() }
        }
    }
    /// The `url()` background layers' sources by layer index (NNBackgroundImages.sources, set by NNDocument.sync).
    var backgroundSources: [Int: String] = [:] {
        didSet { if backgroundSources != oldValue { setNeedsLayout() } }
    }
    var insetLayer: CALayer?
    var borderLayers: [CAShapeLayer] = []
    /// The border layers the last paint replaced (a border drawn in bands: NNBoxAnimations.transition runs a border-color
    /// transition from them), and those fading out on the box meanwhile (removed at its end or the next paint).
    var retiredBorderLayers: [CAShapeLayer] = []
    var fadingBorderLayers: [CAShapeLayer] = []
    /// What the border layers were built from: an unchanged border keeps its layers (and their running animations).
    private var borderSignature: [AnyHashable]?
    /// `clip-path` (a basic shape or box) and `mask-image` layers, the masks of the box's layer (`layoutMasks`).
    var clipPathLayer: CAShapeLayer?
    var maskImageLayer: CALayer?
    var maskSources: [Int: String] = [:] {
        didSet { if maskSources != oldValue { setNeedsLayout() } }
    }
    var outlineLayer: CAShapeLayer?
    /// `border-image` drawn (NNBorderImage), in place of the border styles, and its `url()` source (by index, as sources).
    var borderImageLayer: CALayer?
    /// `background-clip: text` on a text box: the background layers are masked by the glyphs (NNTextView).
    var clipsBackgroundToText = false
    var borderImageSources: [Int: String] = [:] {
        didSet { if borderImageSources != oldValue { setNeedsLayout() } }
    }
    /// Keyframe animations and transitions (NNAnimations.swift).
    var animations: NNBoxAnimations?
    /// The running CSS transitions by layer property (NNBoxAnimations.transition).
    var transitions: [String: NNBoxAnimations.Transition] = [:]
    /// An animation or transition of a property that makes a stacking context is current (Web Animations 1 §5.4.6):
    /// the box is one (isStackingContext) until `stackingUntil` (CACurrentMediaTime; `.infinity`: while the style keeps it).
    private(set) var animatesStacking = false
    /// A row or row group holding a sticky table part that the sticky pass shifted (NNPositioning.updateSticky): it paints
    /// as a positioned box (zPosition 0.5 where its style gives 0), so later rows stay under the stuck cell, as in CSS.
    var stickyLift = false { didSet { if stickyLift != oldValue { updateCompositing() } } }
    /// Dragged (DOM/NNDrag): a drag is a transform, so the box paints as a stacking context, with the positioned boxes
    /// (z-order 0.5 where its style gives 0), over later in-flow siblings, until its release settles.
    var dragLift = false { didSet { if dragLift != oldValue { updateCompositing() } } }
    private var styleZ: CGFloat = 0
    /// The box's own level for stacking, before a transparent clip forwards its child's painting.
    var stackingZ: CGFloat { (stickyLift || dragLift) && styleZ == 0 ? 0.5 : styleZ }
    private(set) var stackingUntil: CFTimeInterval?
    private var stackingClock = NNStackingClock()
    /// When the box's CSS animations and transitions end (CACurrentMediaTime; infinite ones not counted), read from
    /// what its layers run: nil while one has not been committed yet (it starts with the commit that shows it), or
    /// `.zero` when there are none. Off screen (no window, no commit coming), unstarted ones count as ended.
    func animationsEnd() -> CFTimeInterval? {
        var end: CFTimeInterval = 0
        for layer in [layer] + [fillLayer, bleedLayer].compactMap({ $0 }) {
            for key in layer.animationKeys() ?? [] where key.hasPrefix("nn-") {
                guard let a = layer.animation(forKey: key) else { continue }
                if a.repeatCount.isInfinite || a.repeatDuration.isInfinite || a.speed == 0 { continue } // paused: it waits for nothing
                guard a.beginTime > 0 else { if window == nil { continue }; return nil }
                let cycles = Double(max(a.repeatCount, 1)) * (a.autoreverses ? 2 : 1)
                end = max(end, a.beginTime + a.duration * cycles - a.timeOffset)
            }
        }
        return end
    }
    /// Keep exit animations' last frames until the element is gone (a closing overlay's part, NNOverlays).
    var holdsAnimationEnd = false {
        didSet {
            guard holdsAnimationEnd != oldValue else { return }
            if holdsAnimationEnd, animations == nil { animations = NNBoxAnimations() }
            animations?.holdsEnd = holdsAnimationEnd
            setNeedsLayout()
        }
    }
    /// `filter: blur()`: a blurred snapshot shown in place of the box's own painting (NNBoxView+Effects.swift).
    var blurLayer: CALayer?
    /// `filter: drop-shadow()` lists and sharp ones: the picture of the shadows under the live painting (NNBoxView+Effects.swift).
    var dropLayer: CALayer?
    /// url() references of SVG resources: filter, clip-path, mask (NNBoxView+SVGReferences.swift).
    var svgReferences: NNSVGReferences?
    /// The sublayers a filter's picture (blur, url()) hides, while it does (NNBoxView+Effects.swift: hidePainting).
    var filterHidden: [CALayer]?

    /// A child box's own visibility under a parent whose filter hides it: kept apart from the filter's hiding (shown,
    /// it stays hidden under the picture until the filter shows the painting; hidden, the filter no longer shows it).
    public override var isHidden: Bool {
        get { super.isHidden }
        set {
            guard let p = superview as? NNBoxView, p.filterHidden != nil else { super.isHidden = newValue; return }
            p.filterHidden?.removeAll { $0 === layer }
            if newValue { super.isHidden = true } else if !super.isHidden { return } else { p.filterHidden?.append(layer) }
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        isMultipleTouchEnabled = true // a second finger on the pressed box reaches NNDocumentView too (it cancels the press)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    public var element: NNElement? { box?.owner }

    /// The accessibility node of this box and the elements it exposes, built when an assistive technology or UI test asks
    /// and kept until the document lays out again (NNBoxView+Accessibility.swift).
    var axCache: NNBoxAXCache?

    func apply(_ s: NNComputedStyle, table: NNStyleTable) {
        // a box whose layer was never committed has not been on screen: like an element styled for the first time in a
        // browser frame, it has no before-change style, so no transition (a popup placed twice before its first frame)
        let previous = style
        var old = layer.presentation() == nil ? nil : previous
        // first rendered (new, or shown again after `display: none`): its transitions run from its starting style
        // (CSS Transitions 2 §3.3; NNDocument.startingStyle), whatever the box showed before
        if let el = box?.owner, let start = el.startingStyle {
            old = start
            el.startingStyle = nil
            NNBoxAnimations.cancelTransitions(self) // what ran when it was hidden ended then (CSS Transitions 1 §3)
        }
        style = s
        let matrix = s.colorMatrix
        corners = NNCorners(s)
        if NNProp.cornerShapes.contains(where: { s[$0] != .number(1) }) { // corner-shape (rare): the parameters
            corners.shapes = NNProp.cornerShapes.map { NNCornerShape.clamped(s[$0].number ?? 1) }
        }
        if corners.isRounded { corners.layerClamps = corners.clampsInLayer(bounds.size) } // (layoutSubviews follows a resize)
        layer.cornerCurve = .circular // CSS parity, not .continuous
        paintBackground(s, matrix)
        paintBorders(s, matrix)
        applyEffects(s, old: previous, matrix) // a diff against the last style, on screen or not
        applyVisibility(s, transition: NNBoxAnimations.glassTransition(from: old, to: s, for: ["visibility", "opacity"]))
        updateContentHost(s)
        NNBoxAnimations.transition(self, from: old, to: s)
        if old == nil, previous != nil {
            layer.transform = NNTransform.matrix(s, size: bounds.size, context: box.flatMap(NNTransform.context), reference: NNTransform.reference(s, box))
        }
        if animations == nil, !(s[.animationName].list ?? []).allSatisfy({ $0.keyword == "none" }) {
            animations = NNBoxAnimations()
            animations?.holdsEnd = holdsAnimationEnd
        }
        animations?.update(self, style: s, table: table)
        // a stacking context while an animation or transition of opacity, a transform… is current (NNDocument.sync
        // applies the style again when the last of them ends)
        let now = CACurrentMediaTime()
        let ends = [NNBoxAnimations.stackingUntil(s, table: table, clock: &stackingClock, now: now, holdsEnd: holdsAnimationEnd),
                    NNBoxAnimations.transitionStackingUntil(self, now: now)].compactMap { $0 }
        stackingUntil = ends.max()
        animatesStacking = stackingUntil != nil
        // Check after transitions have updated their clocks, including the
        // final re-apply at zero once the presentation has finished fading.
        if previous?[.opacity].number == 0 || s[.opacity].number == 0 {
            NNBackdropView.opacityChanged(self)
        }
        styleZ = Self.zPosition(s, flexOrGridItem: box?.placement?.flexOrGridItem == true, animated: animatesStacking)
        updateCompositing()
        arrangeDecorations()
        if Self.dropPictures > 0, previous != nil { dropPictureAncestorsRedraw() } // (its own: applyDropShadow)
        if Self.blurPictures > 0, previous != nil {
            var v = superview
            while let cur = v { if let b = cur as? NNBoxView, b.blurLayer != nil { b.setNeedsBlur() }; v = cur.superview }
        }
        setNeedsLayout()
    }

    /// Whether the box makes a stacking context (CSS 2.1 §9.9.1, Compositing 1 §3.1, Transforms 1 §2, Masking 1 §5, Will
    /// Change §2.1): a positioned box with a z-index, a flex or grid item with one, a fixed or sticky box, opacity below 1, a
    /// transform, a filter, `isolation: isolate`, a `clip-path` or `mask`, layout or paint containment (`contain`); not a
    /// query container (`container-type` applies no layout containment: Chrome 156 paints its negative z-index children
    /// below its background). The converter (and NNInlineStyle) keep the ones not drawn natively as `isolation: isolate`: `will-change`
    /// of such a property, `mix-blend-mode`, `clip-path` and `mask` shapes. `animated`: an animation or transition of such a
    /// property is current (`animatesStacking`, Web Animations 1 §5.4.6).
    static func isStackingContext(_ s: NNComputedStyle, flexOrGridItem: Bool, animated: Bool) -> Bool {
        let position = s[.position].keyword ?? "static"
        if animated || position == "fixed" || position == "sticky" || (position != "static" || flexOrGridItem) && s[.zIndex].number != nil { return true }
        return (s[.opacity].number ?? 1) < 1 || !NNTransform.isIdentity(s) || !(s[.filter].list ?? []).isEmpty
            || s[.perspective].number != nil || s[.transformStyle].keyword == "preserve-3d" || s[.mixBlendMode].keyword != "normal"
            || !(s[.backdropFilter].list ?? []).isEmpty || s[.isolation].keyword == "isolate"
            || s[.clipPath] != .keyword("none") || s[.mask] != .keyword("none") || s.containment.isContainer
    }

    /// Where the box's own painting (background, borders, shadows) goes among children with a negative z-index (set by
    /// NNDocument.syncItems): `.under` them when the box is a stacking context (CSS paints its background first, then
    /// them: `isolate` with a `before:-z-10` box), `.over` them when it is not (CSS paints such a child in the enclosing
    /// stacking context, below this box: `after:-z-10` on a `relative` button), `.none` without such children (the
    /// decoration layers stay in sublayer order). Children clipped or scrolled in a content host stay above them.
    enum NegativeChildren { case none, under, over }
    var negativeChildren = NegativeChildren.none {
        didSet {
            guard negativeChildren != oldValue, let style else { return }
            paintBackground(style, style.colorMatrix)
            arrangeDecorations()
            setNeedsLayout()
        }
    }

    /// Siblings stack like CSS painting order: positioned boxes (and stacking contexts) above in-flow ones, then by
    /// z-index. CALayer.zPosition only orders siblings, which is what one parent's boxes are. z-index applies to
    /// positioned boxes and to flex and grid items; a static stacking context (opacity, a transform, a filter,
    /// isolation, containment…) paints at z-index 0 whatever its z-index (CSS 2.1 §9.9.1: a `-z-10 opacity-50` block
    /// paints above its parent's background; Chrome 156 paints each of them above an earlier positioned sibling).
    private static func zPosition(_ s: NNComputedStyle, flexOrGridItem: Bool, animated: Bool) -> CGFloat {
        let positionedOrItem = s[.position].keyword != "static" || flexOrGridItem
        let z = positionedOrItem ? s[.zIndex].number : nil
        guard positionedOrItem && z != nil || s[.position].keyword != "static"
                || isStackingContext(s, flexOrGridItem: flexOrGridItem, animated: animated) else { return 0 }
        guard let z else { return 0.5 }
        return CGFloat(z) + (z < 0 ? 0 : 0.5)
    }

    private func paintBackground(_ s: NNComputedStyle, _ matrix: NNColorMatrix) {
        // a kept fill or border layer takes a new colour at once: no implicit Core Animation action (transitions are
        // explicit, NNBoxAnimations.transition)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        // glass is tinted with the background instead; Reduce Transparency paints the material's opaque fill
        let material = s.material
        let background = material.kind == .solid ? material.color : material.isGlass ? nil : s[.backgroundColor].color
        var color = paintsOnCanvas ? nil : background.map(matrix.apply).flatMap { $0.a > 0 ? $0.uiColor : nil }
        // background-blend-mode: the image layers' container paints the color under them (NNBoxView+Effects)
        let blends = NNBackgroundImages.paints(s) && (s[.backgroundBlendMode].list ?? []).contains { $0.keyword != "normal" }
        blendColor = blends ? color : nil
        if blends { color = nil }
        // A separate fill layer when CALayer's own background cannot be used, as it is painted below every sublayer:
        // outer shadows and blurs must be below the background, and mixed radii would need a mask that also clips
        // children and shadows.
        let outerShadow = (s[.boxShadow].list ?? []).contains { if case .object(let o) = $0 { return o["inset"] == nil }; return false }
        let clipInset = Self.backgroundInset(s)
        backgroundInset = clipInset
        // `background-clip: text` (Backgrounds 4 §2.1): a text box's background shows through its glyphs only (NNTextView)
        // (Backgrounds 4 §2.1): a box's background shows through its glyphs and its descendants' (NNTextMaskLayer)
        clipsBackgroundToText = s[.backgroundClip].list?.contains(.keyword("text")) == true
        fillInHost = color != nil && clipInset == nil && !clipsBackgroundToText && material.kind == .none && s.blurRadius == 0 && !s.filtersByURL
            && negativeChildren != .over && legendCut == nil && glassGroupSpacing == nil && !hostsReplacedContent && !(self is NNTextView)
            && !(self is NNImageView) && clipsBackground(s, corners)
        if color != nil, !corners.isUniform || clipsBackgroundToText || material.kind == .blur || material.kind == .backdrop || outerShadow || s.blurRadius > 0 || s.filtersByURL
            || backgroundInset != nil || negativeChildren == .over || Self.colorClipsToBorderArea(s) || legendCut != nil || fillInHost {
            layer.backgroundColor = nil
            let fill = fillLayer ?? CAShapeLayer()
            fill.fillColor = color?.cgColor
            fillLayer = fill
            if clipInset == nil, !clipsBackgroundToText, !Self.colorClipsToBorderArea(s) { backgroundInset = Self.bleedInset(s, corners, translucent: !corners.isUniform) }
        } else if let color, let inset = Self.bleedInset(s, corners), corners.isRounded, inset.top == inset.left,
                  inset.top == inset.bottom, inset.top == inset.right {
            // a uniform radius under a border that hides the colour's edge (bleedInset): the colour in a plain layer
            // inset by the bleed, no path or backing store (bleedLayer)
            layer.backgroundColor = nil
            fillLayer?.removeFromSuperlayer()
            fillLayer = nil
            let l = bleedLayer ?? CALayer()
            l.backgroundColor = color.cgColor
            bleedLayer = l
            backgroundInset = inset
        } else {
            layer.backgroundColor = color?.cgColor // not UIView.backgroundColor: views that draw would paint it unrounded
            fillLayer?.removeFromSuperlayer()
            fillLayer = nil
        }
        if layer.backgroundColor != nil || fillLayer != nil || color == nil { bleedLayer?.removeFromSuperlayer(); bleedLayer = nil }
    }

    /// The border box's edge with its corners, in the view's bounds (a menu's source preview: NNMenuSourceButton).
    var outline: CGPath {
        let b = bounds
        var move = CGAffineTransform(translationX: b.minX, y: b.minY)
        let path = corners.contour(b.size) ?? NNCorners.path(corners.fitted(to: b.size), in: CGRect(origin: .zero, size: b.size))
        return path.copy(using: &move) ?? path
    }

    /// The background color as painted (the layer's own, the fill or the bleed layer's; nil: none).
    var paintedBackgroundColor: CGColor? { layer.backgroundColor ?? fillLayer?.fillColor ?? bleedLayer?.backgroundColor ?? blendColor?.cgColor }

    /// The background color's painting area (`background-clip` of the last layer: the list is cut or repeated to the
    /// `background-image` layers, Backgrounds 3 §2.2): padding-box = inside the borders, content-box = inside the padding
    /// too; nil for border-box (and text).
    /// The area the borders paint in the box's coordinates (Backgrounds 4 §2.1, `background-clip: border-area`): the border
    /// box less the padding box, with their curves, filled even-odd.
    func borderArea(_ size: CGSize) -> CGPath? {
        guard let s = style else { return nil }
        let w = [s[.borderTopWidth], s[.borderRightWidth], s[.borderBottomWidth], s[.borderLeftWidth]].map { CGFloat($0.number ?? 0) }
        let r = corners.fitted(to: size), box = CGRect(origin: .zero, size: size)
        let path = CGMutablePath()
        path.addPath(corners.contour(size) ?? NNCorners.path(r, in: box))
        let inner = CGRect(x: w[3], y: w[0], width: max(size.width - w[1] - w[3], 0), height: max(size.height - w[0] - w[2], 0))
        path.addPath(corners.contour(size, inset: w) ?? NNCorners.path(NNCorners.inner(r, w), in: inner))
        return path
    }

    /// The background color's painting area is its last layer's border area (`background-clip: border-area`).
    static func colorClipsToBorderArea(_ s: NNComputedStyle) -> Bool {
        let clips = s[.backgroundClip].list ?? [], layers = max(1, s[.backgroundImage].list?.count ?? 1)
        return !clips.isEmpty && clips[(layers - 1) % clips.count].keyword == "border-area"
    }

    static func backgroundInset(_ s: NNComputedStyle) -> UIEdgeInsets? {
        let clips = s[.backgroundClip].list ?? [], layers = max(1, s[.backgroundImage].list?.count ?? 1)
        guard !clips.isEmpty, let clip = clips[(layers - 1) % clips.count].keyword, clip == "padding-box" || clip == "content-box" else { return nil }
        let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        var r = UIEdgeInsets(top: px(.borderTopWidth), left: px(.borderLeftWidth), bottom: px(.borderBottomWidth), right: px(.borderRightWidth))
        if clip == "content-box" {
            r.top += px(.paddingTop); r.left += px(.paddingLeft); r.bottom += px(.paddingBottom); r.right += px(.paddingRight)
        }
        return r
    }

    /// The glyph masks of `background-clip: text`, one per background layer (fill, images).
    fileprivate var textMasks: [NNTextMaskLayer] = []

    /// Drawn again at every layout (its descendants may have moved; only boxes with `background-clip: text`).
    private func layoutTextMasks() {
        let layers = clipsBackgroundToText ? [fillLayer, gradientLayer].compactMap { $0 } : []
        if textMasks.count != layers.count { textMasks = layers.map { _ in NNTextMaskLayer() } }
        for (l, m) in zip(layers, textMasks) {
            m.owner = self
            m.contentsScale = traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale)
            if m.frame != l.bounds { m.frame = l.bounds }
            if l.mask !== m { l.mask = m }
            m.setNeedsDisplay()
        }
    }

    /// The background colour painted in the clip host, under the children (`fillInHost`): a box that clips its children
    /// to rounded or shaped corners, has no borders or opaque solid ones (nothing shows under them) and no background
    /// image or inset shadow (they paint between the colour and the children). The host's one mask cuts the colour and the children
    /// together, as Chrome paints them: two antialiased edges let the background's colour show at the curve (WPT
    /// corner-shape-bevel-overflow: a red fringe around a green child; any rounded `overflow-hidden` card filled by an
    /// image). iOS only: Android's clip edge is not antialiased, so its background shows no fringe there (probe cells
    /// 8-10).
    /// Even with square corners a blending child needs the fill in its own compositing group.
    private func clipsBackground(_ s: NNComputedStyle, _ corners: NNCorners) -> Bool {
        guard corners.isRounded || isolatesBlending, s.clipsContent else { return false }
        let x = s[.overflowX].keyword ?? "visible", y = s[.overflowY].keyword ?? "visible"
        guard x != "auto", x != "scroll", y != "auto", y != "scroll", x != "visible" && y != "visible" || s.containment.contains(.paint),
              (s[.overflowClipMargin].keyword ?? "padding-box 0px") == "padding-box 0px", !NNBackgroundImages.paints(s) else { return false }
        // no borders, or borders that hide what is under them (bleedInset's: four opaque solid sides): the colour then
        // only shows inside the padding box, the clip
        let widths: [NNProp] = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth]
        guard widths.allSatisfy({ (s[$0].number ?? 0) == 0 }) || Self.bleedInset(s, corners) != nil else { return false }
        return !(s[.boxShadow].list ?? []).contains { if case .object(let o) = $0 { return o["inset"] != nil }; return false }
    }
    /// Whether the background colour goes in the clip host (clipsBackground); `hostsFill`: it is there.
    private(set) var fillInHost = false
    private var hostsFill: Bool { fillInHost && contentHost is NNClipView }

    /// Chrome's bleed avoidance (Blink's BackgroundBleedShrinkBackground): under a rounded border whose four edges are
    /// present, opaque and neither dotted nor dashed (nor a border image), the background colour stops half a border
    /// width inside the border box (a sixth with a double border), so its antialiased edge never shows through the
    /// border's: a green background drew a green fringe around a black rounded border (WPT corner-shape-square's
    /// reference). Hidden under the border either way. The fill layer's path, or the `bleedLayer` under a uniform
    /// radius. `translucent`: translucent sides too over a plain opaque colour (`bleedsOver`; not fully transparent ones,
    /// nothing to hide), only where the colour is a fill layer (mixed radii: a shape path covers its outer device row):
    /// Core Animation covers a uniformly rounded layer's outermost device row only in part (~70 % on the iPad
    /// simulator, straight edges too), so an inset colour let the backdrop show through that row of a translucent
    /// border composited opaque, where MAIN's full-size colour filled it (the probe's k3, a 20 % black border on a white
    /// card over dark blue: 128 px off Chrome by > 24, MAIN 0).
    static func bleedInset(_ s: NNComputedStyle, _ corners: NNCorners, translucent: Bool = false) -> UIEdgeInsets? {
        guard corners.isRounded else { return nil }
        if case .object? = s[.borderImageSource].list?.first { return nil }
        let widths: [NNProp] = [.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth]
        let colors: [NNProp] = [.borderTopColor, .borderRightColor, .borderBottomColor, .borderLeftColor]
        let over = translucent ? bleedsOver(s) : nil
        var f: CGFloat = 1 / 2
        for i in 0..<4 {
            let style = s[NNProp.borderStyles[i]].keyword ?? "none"
            guard (s[widths[i]].number ?? 0) > 0, !["none", "hidden", "dotted", "dashed"].contains(style),
                  let c = s[colors[i]].color, c.a >= 1 || c.a > 0 && over != nil else { return nil }
            if style == "double" { f = 1 / 6 }
        }
        let w = widths.map { CGFloat(s[$0].number ?? 0) * f }
        return UIEdgeInsets(top: w[0], left: w[3], bottom: w[2], right: w[1])
    }

    /// The opaque background colour translucent border sides are composited over when the background shrinks for
    /// bleed (`bleedInset`): a plain opaque colour alone (no material, image or inset shadow between it and the border).
    /// That is Blink's other bleed mode, the clip layer (the background and the border in one layer clipped to the outer
    /// curve: one antialiased edge, the border over the background), without a layer: a dark card's `border-white/10`
    /// lost its dark fringe outside the curve. Not when the colour stops elsewhere (`background-clip` other than
    /// border-box): the border then shows what is behind the box. Android: NNPaint.bleedOver.
    static func bleedsOver(_ s: NNComputedStyle) -> NNColor? {
        guard s.material.kind == .none, let c = s[.backgroundColor].color, c.a >= 1, !NNBackgroundImages.paints(s),
              backgroundInset(s) == nil, !colorClipsToBorderArea(s), s[.backgroundClip].list?.contains(.keyword("text")) != true,
              !(s[.boxShadow].list ?? []).contains(where: { if case .object(let o) = $0 { return o["inset"] != nil }; return false }) else { return nil }
        return c
    }

    /// `c` drawn over the opaque colour `under` (source-over), opaque.
    static func over(_ c: NNColor, _ under: NNColor) -> NNColor {
        guard c.a < 1 else { return c }
        var o = c
        o.r = c.r * c.a + under.r * (1 - c.a); o.g = c.g * c.a + under.g * (1 - c.a); o.b = c.b * c.a + under.b * (1 - c.a); o.a = 1
        return o
    }

    /// A collapsed table border (the table's or a cell's half, NNTablePart.borders) is drawn square, while the box's
    /// radius still rounds its background, box-shadow, outline and clip (Chrome 158; CSS Backgrounds 3 §5.4). Kotlin
    /// twin: NNPaint.squareBorders.
    private var squaresBorder: Bool { box?.tablePart.borders != nil }

    private func paintBorders(_ s: NNComputedStyle, _ matrix: NNColorMatrix) {
        CATransaction.begin()
        CATransaction.setDisableActions(true) // as paintBackground
        defer { CATransaction.commit() }
        let widths = [s[.borderTopWidth], s[.borderRightWidth], s[.borderBottomWidth], s[.borderLeftWidth]].map { CGFloat($0.number ?? 0) }
        // most boxes: no border, none before
        if !widths.contains(where: { $0 > 0 }), borderLayers.isEmpty, fadingBorderLayers.isEmpty, borderImageLayer == nil, NNBorderImage.source(s) == nil {
            borderSignature = nil
            layer.borderWidth = 0
            return
        }
        var raw = [s[.borderTopColor], s[.borderRightColor], s[.borderBottomColor], s[.borderLeftColor]].map(\.color)
        // translucent sides over a background shrunk for bleed: composited over it (bleedsOver)
        if !corners.isUniform, let under = Self.bleedsOver(s), raw.contains(where: { ($0?.a ?? 1) < 1 }), Self.bleedInset(s, corners, translucent: true) != nil {
            raw = raw.map { $0.map { Self.over($0, under) } }
        }
        let colors = raw.map { $0.map(matrix.apply)?.uiColor }
        let styles = NNProp.borderStyles.map { s[$0].keyword ?? "none" }
        let style = styles[0]
        let uniform = Set(widths).count == 1 && Set(colors.map { $0?.cgColor.components ?? [] }).count == 1 && Set(styles).count == 1
        let bc = squaresBorder ? NNCorners() : corners // the border's own corners
        // the same border as the last paint keeps its layers: a running border-color transition animates them
        // (NNBoxAnimations.transition) and a restyle of anything else must not drop it
        let signature: [AnyHashable] = widths.map(AnyHashable.init) + styles.map(AnyHashable.init) + colors.map { AnyHashable($0?.cgColor.components ?? []) }
            + [bc.isUniform, bc.isShaped, bc.layerClamps, legendCut == nil, NNBorderImage.source(s) == nil]
        if signature == borderSignature { return }
        borderSignature = signature
        for l in fadingBorderLayers { l.removeFromSuperlayer() }
        fadingBorderLayers = []
        // a 'border' or 'stroke' layer of the same kind is kept (its color transition animates it)
        let previous = borderLayers
        func kept(_ name: String) -> CAShapeLayer { previous.count == 1 && previous[0].name == name ? previous[0] : CAShapeLayer() }
        borderLayers = []
        defer {
            retiredBorderLayers = previous.filter { l in !borderLayers.contains(where: { $0 === l }) }
            for l in retiredBorderLayers { l.removeFromSuperlayer() }
        }
        layer.borderWidth = 0
        if NNBorderImage.source(s) != nil { // the border image replaces the styles (laid out in layoutBorderImage)
            if borderImageLayer == nil { borderImageLayer = CALayer() }
            return
        }
        borderImageLayer?.removeFromSuperlayer()
        borderImageLayer = nil
        guard widths.contains(where: { $0 > 0 }) else { return }
        // borders are layers below the children, never CALayer's own border, which Core Animation draws above the
        // sublayers: a child's outline or ring, or a child overlapping the border, paints over it as in CSS (WPT
        // outline-offset-001, outline-010); glass fades them with the content while it appears or disappears
        if uniform, bc.isUniform, style == "solid", legendCut == nil { // (a masked CALayer border leaves hairlines)
            // CALayer's border on a sublayer of the box's size (no path, no backing store: what the box's own border
            // cost), ordered below the children
            let l = kept("border")
            l.borderWidth = widths[0]
            l.borderColor = colors[0]?.cgColor
            l.fillColor = nil
            l.name = "border"
            borderLayers = [l]
        } else if uniform, style == "solid", !bc.isShaped {
            // mixed radii: the ring between the outer and inner edges, filled (a stroke of the middle line squares a
            // corner whose radius is at most half the width)
            let l = kept("stroke")
            l.fillColor = colors[0]?.cgColor
            l.fillRule = .evenOdd
            l.strokeColor = nil
            l.name = "stroke"
            borderLayers = [l]
        } else {
            // per-side widths, colors or styles, dashes and dots, the styles drawn in bands (NNBorders)
            borderLayers = NNBorders.layers(widths: widths, styles: styles, colors: raw, matrix: matrix)
        }
    }

    /// Groups two or more glass children (`spacing`), or ends the group (nil).
    func setGlassGroup(spacing: CGFloat?) {
        guard spacing != glassGroupSpacing else { return }
        glassGroupSpacing = spacing
        if let style { updateContentHost(style); paintBackground(style, style.colorMatrix); arrangeDecorations(); setNeedsLayout() }
    }

    /// The box's own painting reaches past its border box: an outline, outer box-shadows, a drop-shadow (the layer's
    /// shadow or its picture). Set by applyEffects before updateContentHost reads it.
    var paintsPastBorderBox: Bool { outlineLayer != nil || shadowLayer != nil || dropLayer != nil || layer.shadowOpacity > 0 }

    /// Children go into an inner view when they must be clipped (overflow other than visible, paint containment) or scrolled, when
    /// the box is blurred (they are hidden while their blurred snapshot shows), when their glass renders as a group,
    /// and when the box is glass (its CSS opacity fades them, not the glass: NNBoxView+Material.swift).
    private func updateContentHost(_ s: NNComputedStyle) {
        guard !hostsReplacedContent else { return } // an inline svg clips its own drawing (NNInlineSVGView)
        // a picture is clipped by its own image view (object-fit, its content edge's curve); the box clips no more than
        // that when its own painting reaches past its border box (a drop shadow, an outline: CSS clips the content only)
        guard !(self is NNImageView) else { clipsToBounds = s.clipsContent && !paintsPastBorderBox; return }
        // a text box clips its text and atomic inlines by clipping itself (no view more), unless its own painting reaches
        // past its border box (an outline, an outer box-shadow, a drop shadow: CSS clips the content only, not them;
        // a popover's or a `truncate ring-2` label's outline): then an inner clip view clips its inline boxes, and its
        // text, drawn in its own bounds, stops at them. A text box never scrolls.
        let textClipHost = self is NNTextView && s.clipsContent && paintsPastBorderBox
        if self is NNTextView, !textClipHost {
            clipsToBounds = s.clipsContent
            if contentHost != nil { // (the host went with the outline or shadow: its inline boxes back in the view)
                let children = contentView.subviews.filter { $0 is NNBoxView }
                contentHost?.removeFromSuperview(); contentHost = nil
                for c in children { addSubview(c) }
            }
            return
        }
        if textClipHost { clipsToBounds = false }
        let x = s[.overflowX].keyword ?? "visible", y = s[.overflowY].keyword ?? "visible"
        let scrolls = !textClipHost && (["auto", "scroll"].contains(x) || ["auto", "scroll"].contains(y))
        let wanted: UIView.Type? = scrolls ? NNOverflowScrollView.self : glassGroupSpacing != nil ? UIVisualEffectView.self
            : s.clipsContent || s.blurRadius > 0 || s.material.isGlass ? NNClipView.self : nil
        if let host = contentHost, type(of: host) == wanted {
            host.clipsToBounds = s.clipsContent || scrolls
            if let group = host as? UIVisualEffectView, let spacing = glassGroupSpacing { Self.setGlassGroup(group, spacing) }
            if let scroll = host as? UIScrollView { NNScrollSnap.configure(scroll, s); Self.showIndicators(scroll, s); Self.bounce(scroll, s); carouselChanged() }
            return
        }
        let children = contentView.subviews.filter { $0 is NNBoxView }
        contentHost?.removeFromSuperview()
        contentHost = nil
        scriptOffset = .zero
        if let wanted {
            let host = wanted.init(frame: bounds)
            if let group = host as? UIVisualEffectView, let spacing = glassGroupSpacing { Self.setGlassGroup(group, spacing) }
            host.clipsToBounds = s.clipsContent || scrolls
            if let scroll = host as? UIScrollView {
                Self.showIndicators(scroll, s)
                // its touches reach the page at once (pointerdown, touchstart: Chrome); only the press look waits for no
                // scroll to begin (NNDocumentView.showsPressLater)
                scroll.delaysContentTouches = false
                scroll.contentInsetAdjustmentBehavior = .never
                scroll.isDirectionalLockEnabled = true // one axis at a time, as Safari scrolls overflow boxes
                scroll.delegate = NNContentScrollDelegate.shared
                NNScrollSnap.configure(scroll, s)
                Self.bounce(scroll, s)
            }
            // a hosted control (a select's label, a field's text) is the box's replaced content, painted over the
            // background the host carries (`hostsFill`): the host goes below it (a `truncate bg-white` select showed none)
            if let hosted = box?.hostedView, hosted.superview === self { insertSubview(host, belowSubview: hosted) } else { addSubview(host) }
            contentHost = host
        }
        for c in children { contentView.addSubview(c) }
        carouselChanged()
    }

    /// A parked page back in the window: its carousel's drift goes on (its display link stops out of a window).
    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { carousel?.updateLink() }
    }

    /// `$nnCarousel` came, changed or went (NNDocument.setProps; the content host changed).
    func carouselChanged() {
        guard let o = box?.owner?.props["$nnCarousel"]?.object, let scroll = contentHost as? UIScrollView else {
            carousel?.detach()
            carousel = nil
            return
        }
        let c = carousel ?? NNCarousel(view: self)
        carousel = c
        if c.props != o { c.configure(o) } else { c.attach(scroll) }
    }

    /// A scroll container's indicators show while it scrolls on both axes, as Chrome's overlay scrollbars on a phone;
    /// hidden as Chrome hides them (NNComputedStyle.hidesScrollbars; the twin of Android's NNBoxView.showScrollbars).
    static func showIndicators(_ scroll: UIScrollView, _ s: NNComputedStyle) {
        let shown = !s.hidesScrollbars
        if scroll.showsVerticalScrollIndicator != shown { scroll.showsVerticalScrollIndicator = shown }
        if scroll.showsHorizontalScrollIndicator != shown { scroll.showsHorizontalScrollIndicator = shown }
    }

    /// `overscroll-behavior: none` on an axis: no bounce at that edge (NNOverflowScrollView chains the others).
    /// `overscroll-behavior-y: contain` on a vertical scroller (`overflow-y: auto | scroll`): it keeps every vertical drag
    /// that starts on it (NNScrollLatch), so it bounces under it also while its content fits, as a UIKit list does (a
    /// short chat's list: the drag pans it and the keyboard follows; Safari / Chrome move nothing there).
    static func bounce(_ scroll: UIScrollView, _ s: NNComputedStyle) {
        let x = s[.overscrollBehaviorX].keyword != "none", y = s[.overscrollBehaviorY].keyword != "none"
        if #available(iOS 17.4, *) {
            if scroll.bouncesHorizontally != x { scroll.bouncesHorizontally = x }
            if scroll.bouncesVertically != y { scroll.bouncesVertically = y }
        } else if scroll.bounces != (x || y) { scroll.bounces = x || y }
        let always = s[.overscrollBehaviorY].keyword == "contain" && ["auto", "scroll"].contains(s[.overflowY].keyword ?? "")
            || scroll.refreshControl != nil // its pull-to-refresh (NNScreenController.updatePullRefresh), as the page's
        if scroll.alwaysBounceVertical != always { scroll.alwaysBounceVertical = always }
    }

    /// Where a clipping box clips its children, in its coordinates: its padding box (CSS Overflow 3 §3.2); an axis whose
    /// `overflow` is visible while the other's is `clip` is not clipped (§3.1: `clip` does not turn the other axis into
    /// a scroll container). `bounded`: both axes clip.
    static func clipRect(_ s: NNComputedStyle, size: CGSize) -> (CGRect, bounded: Bool) {
        let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        var r = CGRect(x: px(.borderLeftWidth), y: px(.borderTopWidth), width: max(size.width - px(.borderLeftWidth) - px(.borderRightWidth), 0),
                       height: max(size.height - px(.borderTopWidth) - px(.borderBottomWidth), 0))
        let x = s[.overflowX].keyword ?? "visible", y = s[.overflowY].keyword ?? "visible"
        // `overflow-clip-margin`: for `clip` and paint containment, the clip edge is its box grown by the margin
        if x == "clip" || y == "clip" || s.containment.contains(.paint), case .keyword(let m) = s[.overflowClipMargin], m != "padding-box 0px" {
            let parts = m.split(separator: " ")
            let margin = CGFloat(Double(parts.last?.dropLast(2) ?? "") ?? 0)
            switch parts.first {
            case "content-box": r = r.inset(by: UIEdgeInsets(top: px(.paddingTop), left: px(.paddingLeft), bottom: px(.paddingBottom), right: px(.paddingRight)))
            case "border-box": r = CGRect(origin: .zero, size: size)
            default: break
            }
            // a negative margin shrinks it (Chrome 157), to nothing at most
            r = CGRect(x: r.minX - margin, y: r.minY - margin, width: max(r.width + 2 * margin, 0), height: max(r.height + 2 * margin, 0))
        }
        guard !s.containment.contains(.paint) else { return (r, true) }
        let far: CGFloat = 1e6
        if x == "visible", y == "clip" { r.origin.x = -far; r.size.width = 2 * far }
        if y == "visible", x == "clip" { r.origin.y = -far; r.size.height = 2 * far }
        return (r, x != "visible" && y != "visible")
    }

    private static func setGlassGroup(_ view: UIVisualEffectView, _ spacing: CGFloat) {
        guard #available(iOS 26, *), (view.effect as? UIGlassContainerEffect)?.spacing != spacing else { return }
        let group = UIGlassContainerEffect()
        group.spacing = spacing
        view.effect = group
    }

    /// Puts the decoration layers in painting order below the children, and the outline (then a blur) on top.
    func arrangeDecorations() {
        let below = [dropLayer, shadowLayer, materialView?.layer, hostsFill ? nil : fillLayer, bleedLayer, gradientLayer, insetLayer].compactMap { $0 } + fadingBorderLayers + borderLayers
            + (borderImageLayer.map { [$0] } ?? [])
        for (i, l) in below.enumerated() where layer.sublayers?.firstIndex(of: l) != i { layer.insertSublayer(l, at: UInt32(i)) }
        // children with a negative z-index (zPosition ≤ -1) above a stacking context's painting, below another box's
        let z: CGFloat = negativeChildren == .over ? -0.5 : negativeChildren == .under ? -1e12 : 0
        for l in below where l.zPosition != z { l.zPosition = z }
        if let d = dropLayer, d.zPosition != z * 2 { d.zPosition = z * 2 } // the filter's shadows under every negative z-index child too
        for top in [outlineLayer, blurLayer].compactMap({ $0 }) { layer.addSublayer(top) }
    }

    /// CSS hit-tests content that overflows a box which does not clip it (overflow: visible); UIKit only descends
    /// into views whose bounds contain the point. Without this, a link pushed below a `min-h-screen` ancestor (page
    /// grew, then scrolled) could be seen but not tapped. Children are tried in painting order (`hitSubview`).
    /// CSS `pointer-events: none` (inherited) makes the box no target: touches reach what is under it, and only
    /// descendant boxes with `auto` (they decide for themselves) take them. A box at `opacity: 0` is hit as any other
    /// (Chrome, Safari, Android: an invisible file input laid over a button, a fading-out panel); `visibility: hidden`
    /// and `pointer-events: none` are what take a box out.
    public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard isUserInteractionEnabled, !isHidden, !NNLayoutProjection.hides(layer) else { return nil }
        if let clip = clipPathLayer, let p = clip.path, // outside the clip-path: no hit
           !p.contains(CGPoint(x: point.x - bounds.minX, y: point.y - bounds.minY), using: clip.fillRule == .evenOdd ? .evenOdd : .winding) { return nil }
        if svgReferences != nil, !svgClipContains(CGPoint(x: point.x - bounds.minX, y: point.y - bounds.minY)) { return nil }
        if self.point(inside: point, with: event) {
            let hit = hitSubview(point, with: event) ?? self
            // Only top-layer children (including a modal backdrop) take touches. A hit on the
            // empty container must let the document try the fixed controls underneath it.
            if hit === self, let parent = superview as? NNDocumentView,
               parent.document?.topLayer.positioning.fixedRoot.view === self { return nil }
            guard visibilityHidesOwn || box?.owner?.style?[.pointerEvents].keyword == "none" else { return hit }
            var v: UIView? = hit // a hit on this box's own views (content host, hosted control, material) is the box's
            while let cur = v, !(cur is NNBoxView) { v = cur.superview }
            // a visible run of a hidden text box takes its hits (visibilityShowsRuns: a link in a hidden paragraph)
            if v === self, visibilityShowsRuns, (self as? NNTextView)?.hitsVisibleRun(point) == true { return hit }
            return v === self ? nil : hit
        }
        guard !clipsToBounds else { return nil }
        let host = contentView
        if host !== self, host.clipsToBounds || host.isHidden && !host.isHiddenByFilter { return nil }
        return host.hitSubview(host.convert(point, from: self), with: event) { $0 is NNBoxView || $0 is NNWebIslandView }
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true) // masks and decoration layers follow the frame without animating
        // Decoration layers cover `bounds` and draw in their own coordinates (origin zero): a sticky bar at the top
        // extends its bounds up into the status bar (NNPositioning), so `bounds` need not start at 0.
        let b = bounds
        if corners.isRounded, corners.clampsInLayer(b.size) != corners.layerClamps, let s = style {
            // a radius CALayer would clamp at this size (NNCorners.layerClamps): painted with paths, or back
            corners.layerClamps.toggle()
            paintBackground(s, s.colorMatrix)
            paintBorders(s, s.colorMatrix)
            arrangeDecorations()
        }
        let radii = corners.fitted(to: b.size)
        if corners.isUniform { corners.round(layer, size: b.size) } else if clipsToBounds, contentHost == nil, corners.isRounded, layer.mask == nil || layer.mask?.name == "nnOwnCorners" {
            // a text or picture box clipping its own content (overflow, paint containment: updateContentHost) clips it to
            // its rounded edge, as a content host does: CALayer's radius draws only one circular radius, so a mask (WPT
            // contain-paint-clip-015: a 175 × 100 picture in a 50% circle showed past the curve); a CSS mask or clip-path
            // (layoutMasks) keeps its own
            corners.round(layer, size: b.size)
            layer.mask?.name = "nnOwnCorners"
        } else {
            layer.cornerRadius = 0
            if layer.mask?.name == "nnOwnCorners" { layer.mask = nil }
        }
        // a fieldset's background and border from its rendered legend's middle down (legendCut)
        // (on the pixel grid: a masked layer at half a pixel leaves a hairline of the cut border)
        let painted = legendCut.map { cut in
            let top = (cut.top * layer.contentsScale).rounded() / layer.contentsScale
            return CGRect(x: b.minX, y: b.minY + top, width: b.width, height: max(0, b.height - top))
        } ?? b
        let paintedRadii = legendCut == nil ? radii : corners.fitted(to: painted.size)
        fillLayer?.frame = painted
        if let l = bleedLayer, let inset = backgroundInset { // the inner radius: the corner's less the (equal) inset
            l.frame = painted.inset(by: inset)
            corners.round(l, size: painted.size)
            l.cornerRadius = max(0, l.cornerRadius - inset.top)
        }
        if let inset = backgroundInset, let shaped = corners.contour(painted.size, inset: [inset.top, inset.right, inset.bottom, inset.left]) {
            fillLayer?.path = shaped
        } else if let inset = backgroundInset { // background-clip: padding-box / content-box (the radii shrink with it)
            let r = CGRect(origin: .zero, size: painted.size).inset(by: inset)
            fillLayer?.path = NNCorners.path(NNCorners.inner(paintedRadii, [inset.top, inset.right, inset.bottom, inset.left]), in: r)
        } else if let s = style, fillLayer != nil, Self.colorClipsToBorderArea(s) {
            fillLayer?.path = borderArea(painted.size)
            fillLayer?.fillRule = .evenOdd
        } else {
            fillLayer?.path = corners.contour(painted.size) ?? NNCorners.path(paintedRadii, in: CGRect(origin: .zero, size: painted.size))
            fillLayer?.fillRule = .nonZero
        }
        layoutBorders(painted, paintedRadii)
        layoutBorderImage(b)
        layoutEffects(b, radii)
        layoutTextMasks()
        layoutMasks(b, radii)
        layoutSVGReferences(b)
        if let host = contentHost, host is NNClipView, let s = style, s.clipsContent {
            // the padding box (CSS Overflow 3 §3.2): children that overflow do not paint over the borders; an axis that
            // does not clip (`overflow-x: clip` with a visible y) is unbounded. Children keep the box's coordinates.
            let (clip, bounded) = Self.clipRect(s, size: b.size)
            host.frame = clip.offsetBy(dx: b.minX, dy: b.minY)
            if scriptOffset != .zero { scriptOffset = clampedScriptOffset(scriptOffset) } // the content shrank: its new end
            let so = scriptOffset
            host.bounds.origin = CGPoint(x: clip.minX + so.x, y: clip.minY + so.y)
            var inner = NNCorners() // the clip edge's curve; none on an unbounded axis
            if bounded {
                // the border radii less the clip edge's distance from the border box: the border's inner curve at the
                // padding box, smaller at the content box, larger past the border box (`overflow-clip-margin`, CSS
                // Overflow 4 §3.3: shaped as a box-shadow spread)
                let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
                inner = NNCorners(radii: NNCorners.clipEdge(radii, [clip.minY, b.width - clip.maxX, b.height - clip.maxY, clip.minX],
                                                            borders: [px(.borderTopWidth), px(.borderRightWidth), px(.borderBottomWidth), px(.borderLeftWidth)]))
            }
            if bounded, let shaped = corners.contour(b.size, inset: [clip.minY, b.width - clip.maxX, b.height - clip.maxY, clip.minX]) {
                host.layer.cornerRadius = 0 // the inner edge of shaped corners, in the box's coordinates (the host's bounds)
                let mask = host.layer.mask as? CAShapeLayer ?? CAShapeLayer()
                mask.frame = CGRect(origin: so, size: b.size) // stays on the box while a script scrolls it
                mask.path = shaped
                host.layer.mask = mask
            } else {
                inner.round(host.layer, size: clip.size)
            }
            if hostsFill, let fill = fillLayer { // clipsBackground: the colour under the children, cut by the host's mask
                if fill.superlayer !== host.layer || host.layer.sublayers?.first !== fill { host.layer.insertSublayer(fill, at: 0) }
                fill.frame = CGRect(origin: CGPoint(x: clip.minX + so.x, y: clip.minY + so.y), size: clip.size)
                fill.path = CGPath(rect: CGRect(origin: .zero, size: clip.size), transform: nil)
                fill.fillRule = .nonZero
                fill.zPosition = -1e15 // below every child, a negative z-index one too (Android draws it first)
                fill.isHidden = hidesOwnPainting
            }
        } else if let host = contentHost {
            // inside an animation block (the keyboard's with `interactive-widget=resizes-content`: NNScreenController
            // .setKeyboardInset) the host and its scroll offset move with the box's animated frame, not to the end at
            // once (a chat list jumped to its new height while the composer slid: ai-sdk-chat-video fix). A view's own
            // layer animates only inside a block, so actions back on is a no-op outside one. (A carousel's slides,
            // tiled with its offset, keep snapping.)
            let follows = carousel == nil && UIView.inheritedAnimationDuration > 0
            if follows { CATransaction.begin(); CATransaction.setDisableActions(false) }
            if let scroll = host as? UIScrollView { layoutScrollHost(scroll, in: b) }
            else { host.frame = b }
            if follows { CATransaction.commit() }
            if host is NNOverflowScrollView, let s = style, case let (clip, true) = Self.clipRect(s, size: b.size), clip != CGRect(origin: .zero, size: b.size),
               contentExtent.width > b.width + 0.5 || contentExtent.height > b.height + 0.5 || contentLeftOverflow > 0 {
                // a scroll container's content is clipped to its padding box too (CSS Overflow 3 §3.2), not its border box:
                // what overflows or scrolls does not paint over its borders (an rtl `overflow: scroll` box whose child
                // overflows leftwards covered its left border; WPT css-flexbox/overflow-area-002). A mask with the
                // border's inner curve, kept on the box while the content scrolls (NNOverflowScrollView.layoutSubviews);
                // only while its content overflows (a mask costs an offscreen pass per frame; content that fits stays in
                // the padding box).
                let inset = [clip.minY, b.width - clip.maxX, b.height - clip.maxY, clip.minX]
                host.layer.cornerRadius = 0
                let mask = host.layer.mask as? CAShapeLayer ?? CAShapeLayer()
                mask.frame = CGRect(origin: host.bounds.origin, size: b.size)
                mask.path = corners.contour(b.size, inset: inset) ?? NNCorners.path(NNCorners.inner(radii, inset), in: clip)
                host.layer.mask = mask
            } else {
                corners.round(host.layer, size: b.size)
            }
        }
        if let s = style {
            let t = NNTransform.matrix(s, size: b.size, context: box.flatMap(NNTransform.context), reference: NNTransform.reference(s, box))
            if !CATransform3DEqualToTransform(layer.transform, t) { layer.transform = t }
            if transitions["transform"] != nil { NNBoxAnimations.resized(self, style: s) } // (its % at this size)
            let hide = visibilityHidesOwn || (box.map(NNTransform.hidesOwnPainting) ?? false)
            if hide || hide != hidesOwnPainting { hidesOwnPainting = hide; updateOwnPainting() }
            // the children's matrices read this box's perspective and 3D context (NNTransform.context)
            if NNTransform.affectsChildren(s) { for item in box?.items ?? [] { item.view.setNeedsLayout() } }
        }
        animations?.layout(self)
        if blurLayer != nil { setNeedsBlur() }
        CATransaction.commit()
    }

    /// Lay out an overflow box's scroll view and limit its resting offset to the new range.
    func layoutScrollHost(_ scroll: UIScrollView, in frame: CGRect) {
        // UIKit can cancel a pull past either edge even when the assigned frame is unchanged.
        if scroll.frame != frame { scroll.frame = frame }
        let size = carousel?.contentSize(contentExtent) ?? contentExtent, resized = scroll.contentSize != size
        scroll.contentSize = size
        if resized { NNBoxAnimations.scrolled() } // scroll-driven animations: the range changed
        let left = carousel == nil ? contentLeftOverflow : 0 // right-to-left: the range left of 0
        if scroll.contentInset.left != left { scroll.contentInset.left = left }
        // CSSOM View: an overflow box's scroll position stays within its scrollable overflow; when the content
        // shrinks (rows measured smaller than their estimate) the offset comes back to the new end, as Chrome's.
        // UIScrollView keeps it (the rubber band would only pull it back on a touch). Android: NNBoxView.setFrame.
        if !scroll.isTracking, !scroll.isDecelerating, (carousel?.config.period ?? 0) == 0 {
            let o = scroll.contentOffset
            let x = max(min(o.x, max(size.width - scroll.bounds.width, 0)), -left), y = max(min(o.y, max(size.height - scroll.bounds.height, 0)), 0) // (a carousel's: to its slides' end)
            if x != o.x || y != o.y { scroll.contentOffset = CGPoint(x: x, y: y) }
            // a snap container re-snaps after its content changed (CSS Scroll Snap 1; the nearest position)
            if resized, carousel == nil, (style?[.scrollSnapType].keyword ?? "none") != "none" {
                let t = NNScrollSnap.snapped(scroll, scroll.contentOffset)
                if t != scroll.contentOffset { scroll.contentOffset = t }
            }
        }
        carousel?.tile()
    }

    /// `visibility` (apply; a hidden text box again when its runs changed: NNTextView.text).
    func applyVisibility(_ s: NNComputedStyle, transition: NNGlassTransition?) {
        let hidden = s[.visibility].keyword == "hidden" || s[.visibility].keyword == "collapse"
        // CSS 2.1 §11.2: a hidden container's child boxes inherit the value and hide themselves, and a `visibility:
        // visible` one shows: the container hides only its own painting (and takes no hits) rather than its subtree.
        // Android twin: NNPaint.ownHidden.
        // A hidden text box whose inline content has a `visibility: visible` element (a span, an inline-block) stays shown
        // too: its runs carry their own visibility (NNInlineContent: a hidden run's glyphs are clear, it paints no box),
        // so the box hides its own background and borders and draws its text (visibilityShowsRuns).
        let showsRuns = hidden && box?.kind == .text && box?.clampDiscarded != true && !isGlassBox
            && box?.owner.map(Self.hasVisibleInline) == true
        let ownOnly = hidden && box?.clampDiscarded != true && !isGlassBox
            && (box?.kind == .container && box?.owner?.children.contains { !$0.isText } == true || showsRuns)
        visibilityShowsRuns = showsRuns
        setHidden(hidden && !ownOnly || box?.clampDiscarded == true || box?.anchorHidden == true, transition: transition) // (position-visibility: DOM/NNAnchors)
        if ownOnly || ownOnly != visibilityHidesOwn {
            visibilityHidesOwn = ownOnly
            let hide = ownOnly || (box.map(NNTransform.hidesOwnPainting) ?? false)
            if hide || hide != hidesOwnPainting { hidesOwnPainting = hide; updateOwnPainting() }
        }
    }

    /// A preserve-3d box showing its hidden back (NNTransform.hidesOwnPainting): its own painting (background, borders,
    /// decorations, text) is hidden, its child boxes draw. Re-applied each layout while hidden (decorations come and go).
    private(set) var hidesOwnPainting = false
    /** `visibility: hidden` on a container with element children (apply): its own painting is hidden (hidesOwnPainting)
     *  and its own area takes no hits; its child boxes hide themselves. */
    private(set) var visibilityHidesOwn = false
    /** A hidden text box with a `visibility: visible` inline inside (apply): its text still draws, run by run. */
    private(set) var visibilityShowsRuns = false

    /// Whether an element below `e` (inline content) has `visibility: visible`.
    private static func hasVisibleInline(_ e: NNElement) -> Bool {
        e.children.contains { !$0.isText && ($0.style?[.visibility].keyword == "visible" || hasVisibleInline($0)) }
    }

    private func updateOwnPainting() {
        let keep = contentHost?.layer, text = visibilityShowsRuns ? (self as? NNTextView)?.canvasLayer : nil
        for l in layer.sublayers ?? [] where !(l.delegate is NNBoxView) && l !== keep && l !== text && !(l is NNTextBandLayer && visibilityShowsRuns) { l.isHidden = hidesOwnPainting }
        if hostsFill { fillLayer?.isHidden = hidesOwnPainting }
        if hidesOwnPainting {
            layer.backgroundColor = nil
            layer.borderWidth = 0
        } else if let s = style {
            paintBackground(s, s.colorMatrix)
            paintBorders(s, s.colorMatrix)
            arrangeDecorations()
        }
        setNeedsDisplay()
    }

    /// A box's `clip-path` (a basic shape or a geometry box, NNClipShape) and the legacy `clip` of an absolutely
    /// positioned box (CSS Masking 1 §8: a rect(); with a clip-path both apply) as one path in its border box of `size`
    /// (true: even-odd); nil without either. (The root's clips the canvas too: NNDocument.updateCanvas.)
    static func clipShape(_ s: NNComputedStyle, size: CGSize, radii: [CGSize]) -> (CGPath, Bool)? {
        let shape: String? = if case .keyword(let text) = s[.clipPath], text != "none", !text.hasPrefix("url(") { text } else { nil }
        guard shape != nil || NNClipShape.legacyClip(s) != nil else { return nil }
        let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        let box = NNClipShape.Box(size: size, border: [px(.borderTopWidth), px(.borderRightWidth), px(.borderBottomWidth), px(.borderLeftWidth)],
                                  padding: [px(.paddingTop), px(.paddingRight), px(.paddingBottom), px(.paddingLeft)],
                                  margin: [px(.marginTop), px(.marginRight), px(.marginBottom), px(.marginLeft)], radii: radii)
        var found = shape.flatMap { NNClipShape.path($0, box) }
        if let rect = NNClipShape.legacyClip(s).flatMap({ NNClipShape.path($0, box) }) {
            found = found.map { ($0.0.intersection(rect.0, using: $0.1 ? .evenOdd : .winding), false) } ?? rect
        }
        return found
    }

    /// `clip-path` with a basic shape or a geometry box (NNClipShape) and `mask-image` layers (alpha masks laid out like
    /// background layers, NNBackgroundImages): a mask on the box's layer clips its painting, shadows, outline and children
    /// (set after `corners.round`, which resets the layer's mask). With both, the clip-path masks the mask layers.
    private func layoutMasks(_ b: CGRect, _ radii: [CGSize]) {
        let local = CGRect(origin: .zero, size: b.size)
        let old: [CALayer?] = [clipPathLayer, maskImageLayer]
        var clip: CAShapeLayer?
        if let s = style, let (path, evenOdd) = Self.clipShape(s, size: b.size, radii: radii) {
            clip = clipPathLayer ?? CAShapeLayer()
            clip?.path = path
            clip?.fillRule = evenOdd ? .evenOdd : .nonZero
        }
        clipPathLayer = clip
        var image: CALayer?
        if let s = style, NNBackgroundImages.paints(s, .mask) {
            image = maskImageLayer ?? CALayer()
            image?.frame = b
            if NNMaskComposite.needed(s) { // luminance or mask-composite: the layers drawn into one picture (NNMaskComposite)
                let holder = maskHolder ?? CALayer()
                maskHolder = holder
                holder.frame = local
                NNBackgroundImages.layout(holder, s, size: b.size, matrix: .identity, sources: maskSources, view: self, props: .mask)
                image?.sublayers = nil
                image?.contents = NNMaskComposite.image(holder, s, size: b.size, scale: traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale))
            } else {
                maskHolder = nil
                image?.contents = nil
                NNBackgroundImages.layout(image!, s, size: b.size, matrix: .identity, sources: maskSources, view: self, props: .mask)
            }
        }
        maskImageLayer = image
        if let image {
            clip?.frame = local
            if image.mask !== clip { image.mask = clip }
            if layer.mask !== image { layer.mask = image }
        } else if let clip {
            clip.frame = b
            if layer.mask !== clip { layer.mask = clip }
        } else if let m = layer.mask, old.contains(where: { $0 === m }) {
            layer.mask = nil
        }
    }

    /// `border-image` (NNBorderImage): its nine pieces drawn into one layer over the border image area, once a `url()`
    /// source is read (the box lays out again then); a gradient is drawn at the area's size.
    private func layoutBorderImage(_ b: CGRect) {
        guard let l = borderImageLayer, let s = style, let value = NNBorderImage.source(s), case .object(let o) = value else { return }
        let w = [s[.borderTopWidth], s[.borderRightWidth], s[.borderBottomWidth], s[.borderLeftWidth]].map { CGFloat($0.number ?? 0) }
        let area = NNBorderImage.area(s, size: b.size, borders: w)
        let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale)
        var image: CGImage?, natural: CGSize?
        if o["type"]?.keyword == "url" {
            guard let source = borderImageSources[0] else { l.contents = nil; return }
            guard let picture = NNBackgroundImage.cached(source) else {
                NNBackgroundImage.load(source) { [weak self] in self?.setNeedsLayout() }
                l.contents = nil
                return
            }
            natural = picture.natural.concrete(area: area.size) // the border image area is the default object size
            image = picture.image(for: natural ?? area.size, scale: scale)
            // filter colour functions recolour it as the box's other painting (Android: imagePaint's colour filter)
            if let raster = image, !s.colorMatrix.isIdentity { image = NNImageView.filtered(raster, s.colorMatrix) ?? raster }
        } else if area.width > 0, area.height > 0 { // a gradient: no natural size, drawn at the area's
            let g = CAGradientLayer()
            g.frame = CGRect(origin: .zero, size: area.size)
            NNGradient.configure(g, value, size: area.size, matrix: s.colorMatrix)
            let format = UIGraphicsImageRendererFormat()
            format.scale = scale
            if let stops = g.colors as? [CGColor], !stops.contains(where: { $0.colorSpace?.isWideGamutRGB == true }) {
                format.preferredRange = .standard
            }
            image = UIGraphicsImageRenderer(size: area.size, format: format).image { NNGradient.draw(g, in: $0.cgContext) }.cgImage // (render(in:) shifts its colours)
        }
        l.frame = area.offsetBy(dx: b.minX, dy: b.minY)
        guard let image else { l.contents = nil; return }
        let size = natural ?? area.size
        l.contents = NNBorderImage.render(NNBorderImage.pieces(s, area: area, borders: w, natural: size), image: image, natural: size, area: area, scale: scale,
                                          nearest: s.pixelated)
    }

    /// A fieldset's rendered legend (NNBox.layoutLegend): the background and border start `top` below the border box's
    /// top, and the block-start border is not drawn from `from` to `to` (the legend's border box, box points), as Blink
    /// paints it (HTML §15.3.13). Android: NNBoxView.legendCut.
    struct LegendCut: Equatable { var top: CGFloat, from: CGFloat, to: CGFloat }
    var legendCut: LegendCut? {
        didSet {
            guard legendCut != oldValue else { return }
            if (legendCut == nil) != (oldValue == nil), let style { // a fill layer, which can start lower; a stroked border
                paintBackground(style, style.colorMatrix)
                paintBorders(style, style.colorMatrix)
                arrangeDecorations()
            }
            setNeedsLayout()
        }
    }

    private func layoutBorders(_ b: CGRect, _ radii: [CGSize]) {
        guard !borderLayers.isEmpty, let s = style else { return }
        let square = squaresBorder, radii = square ? [CGSize](repeating: .zero, count: 4) : radii
        defer { // the border under the legend left out
            for l in borderLayers {
                // only the cut's own mask: a side of a multi-coloured border has its shape as its mask (NNBorders.layout;
                // removing it painted every side over the whole box: WPT border-radius-greater-than-width)
                let own = l.mask?.name == "legendCut"
                guard let cut = legendCut else { if own { l.mask = nil }; continue }
                let hole = CGRect(x: cut.from - l.frame.minX, y: -1, width: max(0, cut.to - cut.from), height: CGFloat(s[.borderTopWidth].number ?? 0) + 1)
                if !own, let side = l.mask as? CAShapeLayer, let shape = side.path { // the side's shape less the legend
                    side.path = shape.subtracting(CGPath(rect: hole, transform: nil))
                    continue
                }
                let mask = l.mask as? CAShapeLayer ?? CAShapeLayer()
                mask.name = "legendCut"
                mask.contentsScale = layer.contentsScale
                mask.frame = l.bounds
                let path = CGMutablePath()
                path.addRect(l.bounds)
                path.addRect(hole)
                mask.path = path
                mask.fillRule = .evenOdd
                l.mask = mask
            }
        }
        let w = [s[.borderTopWidth], s[.borderRightWidth], s[.borderBottomWidth], s[.borderLeftWidth]].map { CGFloat($0.number ?? 0) }
        let local = CGRect(origin: .zero, size: b.size) // the layers' own coordinates
        if borderLayers.count == 1, borderLayers[0].name == "border" {
            let l = borderLayers[0]
            l.frame = b
            (square ? NNCorners() : corners).round(l, size: b.size) // uniform: cornerRadius + maskedCorners, never a mask
            l.masksToBounds = false
            return
        }
        if borderLayers.count == 1, borderLayers[0].name == "stroke" {
            let l = borderLayers[0]
            l.frame = b
            let ring = CGMutablePath()
            ring.addPath(NNCorners.path(radii, in: local))
            ring.addPath(NNCorners.path(NNCorners.inner(radii, w), in: local.insetBy(dx: w[0], dy: w[0])))
            l.path = ring
            return
        }
        let shaped = corners.isShaped && !square ? { (f: CGFloat) in self.corners.contour(b.size, inset: w.map { $0 * f })! } : nil
        // a collapsed table border's half (NNTable): the whole border's dashes (Android's NNPaint.dashScale)
        NNBorders.layout(borderLayers, frame: b, rect: local, widths: w, radii: radii, contour: shaped,
                         dashScale: box?.tablePart.borders != nil ? 2 : 1, scale: traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale))
    }
}

extension UIView {
    /// The view a touch at `point` hits among the subviews, tried in painting order: higher layer zPosition (CSS
    /// z-index, positioned boxes) first, then later siblings. UIKit's own order ignores zPosition, so a sticky `z-10`
    /// header would lose taps to the content scrolled under it.
    func hitSubview(_ point: CGPoint, with event: UIEvent?, where include: (UIView) -> Bool = { _ in true }) -> UIView? {
        var order = subviews
        if order.contains(where: { $0.layer.zPosition != 0 }) { // stable: equal zPositions keep document order
            order = order.enumerated().sorted { ($0.element.layer.zPosition, $0.offset) < ($1.element.layer.zPosition, $1.offset) }.map(\.element)
        }
        for view in order.reversed() where include(view) {
            // a child hidden under a filter's picture is on screen in it: hit-tested as shown (the flag restored at once)
            let shown = view.isHiddenByFilter
            if shown { view.layer.isHidden = false }
            // a box whose transform animates (a transition, @keyframes, a layout animation) takes touches where it is
            // drawn, its presentation, not where its model rests (Chrome; Android: NNInput.hitChild's animationMatrix)
            let at = view.layer.animationKeys() == nil ? view.convert(point, from: self) : view.layer.drawnConvert(point, from: layer.presentation() ?? layer)
            let hit = view.hitTest(at, with: event)
            if shown { view.layer.isHidden = true }
            if let hit { return hit }
        }
        return nil
    }
}

extension UIView {
    /// `point` (in `host`, an ancestor) in this view, the way hitSubview reached it, layer by layer: through a layer's
    /// presentation while it animates (a box whose transform transitions, a running or paused marquee), as it is drawn
    /// (an ancestor's scroll-drawn transform too), else the model.
    func drawnPoint(_ point: CGPoint, from host: UIView) -> CGPoint {
        guard self !== host, let parent = superview else { return convert(point, from: host) }
        let p = parent.drawnPoint(point, from: host)
        return layer.animationKeys() == nil ? convert(p, from: parent) : layer.drawnConvert(p, from: parent.layer.presentation() ?? parent.layer)
    }
}

extension CALayer {
    /// `point` (in `from`) in this layer as the screen draws it: through its presentation, except that Core Animation
    /// draws an additive transform animation (NNDrag, NNMotionScroll, NNLayoutProjection) outside the model transform
    /// while presentation() and its convert compose it inside (measured on iOS 26.4 and 27.0
    /// ): over a CSS transform M the drawn point is M⁻¹ · presentation⁻¹ · M of the point.
    func drawnConvert(_ point: CGPoint, from: CALayer) -> CGPoint {
        guard let p = presentation() else { return convert(point, from: from) }
        let m = transform, keys = animationKeys() ?? []
        let moves = keys.compactMap { animation(forKey: $0) as? CAPropertyAnimation }.filter { $0.keyPath?.hasPrefix("transform") == true }
        guard !CATransform3DIsIdentity(m), !moves.isEmpty, moves.allSatisfy(\.isAdditive), let parent = p.superlayer else { return p.convert(point, from: from) }
        let anchor = CGPoint(x: bounds.minX + anchorPoint.x * bounds.width, y: bounds.minY + anchorPoint.y * bounds.height)
        let q = parent.convert(point, from: from), at = p.position
        let mq = NNDrag.apply(m, CGPoint(x: q.x - at.x, y: q.y - at.y))
        let l = p.convert(CGPoint(x: mq.x + at.x, y: mq.y + at.y), from: parent)
        let r = NNDrag.apply(CATransform3DInvert(m), CGPoint(x: l.x - anchor.x, y: l.y - anchor.y))
        return CGPoint(x: r.x + anchor.x, y: r.y + anchor.y)
    }
}

/// The content view of a box that clips (overflow hidden, blur): hit-tests its children in painting order.
final class NNClipView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard isUserInteractionEnabled, !isHidden, alpha > 0.01, self.point(inside: point, with: event) else { return nil }
        return hitSubview(point, with: event) ?? self
    }
}

/// The content view of a box that scrolls (overflow auto/scroll): hit-tests its children in painting order.
final class NNOverflowScrollView: UIScrollView {
    var lastTextCullOffset: CGPoint?
    var promotedPages = 0
    /// A drag's offset on an axis the finger does not scroll (`overflow-x: hidden` beside `overflow-y: auto`:
    /// NNScrollLatch.pans), kept while it drags and decelerates: directional lock lets a diagonal drag move both axes.
    var held: (x: CGFloat?, y: CGFloat?)?

    // a rounding mask (NNCorners.round) stays on the box while the content scrolls (bounds.origin is the offset)
    override func layoutSubviews() {
        super.layoutSubviews()
        guard let mask = layer.mask, mask.frame.origin != bounds.origin else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        mask.frame.origin = bounds.origin
        CATransaction.commit()
    }

    // UIKit can latch the next pan to a decelerating parent before gestureRecognizerShouldBegin,
    // even once that pager looks stationary. End its motion as the finger lands, before UIKit picks
    // a recognizer. The new drag still uses the usual touch-action and chain rules.
    private var settling: Bool {
        if isDecelerating { return true }
        if #available(iOS 17.4, *) { return isScrollAnimating }
        return false
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        var point = point
        // At the initial hit test UIKit can still have an empty touch set. Never react to a query
        // without a touch event (including the scroll latch's own hit test), movement or multi-touch.
        // A nested pager can report isDragging throughout deceleration, even after its
        // pan ended. The recognizer itself distinguishes this from a live drag.
        if let event, event.type == .touches, settling, bounds.contains(point),
           panGestureRecognizer.state != .began, panGestureRecognizer.state != .changed,
           let touches = event.allTouches, touches.count <= 1, touches.allSatisfy({ $0.phase == .began && $0.type == .direct }),
           let x = NNScrollSnap.interruptedPage(self) {
            let old = contentOffset
            interruptPager(nearest: x)
            point.x += contentOffset.x - old.x
        }
        guard let hit = super.hitTest(point, with: event) else { return nil }
        return hitSubview(point, with: event) { $0 is NNBoxView } ?? hit
    }

    // Keep the intended page separate from the pixels under the finger. A short flick can
    // be caught before halfway. The next flick still counts from the previous destination.
    private static var destinationKey: UInt8 = 0
    private var pagerDestination: CGFloat? {
        get { objc_getAssociatedObject(self, &Self.destinationKey) as? CGFloat }
        set { objc_setAssociatedObject(self, &Self.destinationKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
    }

    func interruptPager(nearest: CGFloat) {
        let brake = PagerBrake(target: nil, action: nil)
        brake.origin = isDecelerating ? pagerDestination ?? nearest : nearest
        if #available(iOS 17.4, *) { stopScrollingAndZooming() }
        else { setContentOffset(contentOffset, animated: false) }
        // Block a stopping tap, but let either axis take the pan as usual.
        brake.delaysTouchesBegan = true
        addGestureRecognizer(brake)
    }

    fileprivate func pageTarget(_ pages: [NNScrollMath.Snap], velocity: CGFloat) -> CGFloat {
        let brake = gestureRecognizers?.first { $0 is PagerBrake } as? PagerBrake
        brake?.dragged = true
        // UIKit reports the finger translation with the opposite sign to the content offset.
        // A slow drag settles where it was released. A flick advances just one CSS page.
        let dx = panGestureRecognizer.translation(in: self).x
        let flick = abs(velocity) >= 0.05
        let x = Double(flick ? (brake?.origin ?? (contentOffset.x + dx)) : contentOffset.x)
        guard let i = pages.indices.min(by: { abs(pages[$0].at - x) < abs(pages[$1].at - x) }) else { return contentOffset.x }
        // Reversing within this same drag can return to its start without passing it.
        let step = flick && velocity * dx <= 0 ? (velocity > 0 ? 1 : -1) : 0
        let page = pages[max(0, min(pages.count - 1, i + step))]
        // A caught destination counts for paging, but a stop ahead of the finger still holds.
        let target = CGFloat(NNScrollMath.respectingStops(pages, from: Double(contentOffset.x), to: page.at))
        pagerDestination = target
        return target
    }

    private final class PagerBrake: UIGestureRecognizer {
        var origin: CGFloat = 0
        var dragged = false

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { state = .began }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = .ended }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .cancelled }

        override func reset() {
            super.reset()
            // UIKit may deliver the pan's release later in the same event. Only a tap or
            // a gesture taken by another scroller needs a separate animated settle.
            DispatchQueue.main.async { [weak self] in
                guard let self, let scroll = view as? NNOverflowScrollView else { return }
                scroll.removeGestureRecognizer(self)
                guard !dragged, let x = NNScrollSnap.interruptedPage(scroll), x != scroll.contentOffset.x else { return }
                scroll.setContentOffset(CGPoint(x: x, y: scroll.contentOffset.y), animated: true)
            }
        }
        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    }

    // Scroll chaining: its pan begins only when NNScrollLatch gives it the pan (not when a box inside can take it, or
    // keeps it under `overscroll-behavior: contain` / `none`; not at its own edge with `auto`, where the scroller
    // around it takes it).
    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        // with `interactive-widget=resizes-content` a drag pulls the keyboard down with the finger and the layout
        // follows it (NNScreenController.keyboardTracked); without it the keyboard stays, as in Safari (the page,
        // panned under it by NNKeyboard, does not follow a drag: the composer was left hanging over a void)
        if g === panGestureRecognizer {
            let mode: UIScrollView.KeyboardDismissMode = NNScreenController.screen(of: self)?.resizesContent == true ? .interactive : .none
            if keyboardDismissMode != mode { keyboardDismissMode = mode }
        }
        guard super.gestureRecognizerShouldBegin(g) else { return false }
        guard g === panGestureRecognizer, let d = NNScrollLatch.direction(panGestureRecognizer, in: self) else { return true }
        let p = panGestureRecognizer.location(in: self), t = panGestureRecognizer.translation(in: self)
        let start = CGPoint(x: p.x - t.x, y: p.y - t.y)
        if let screen = g.view, screen !== self {
            let at = screen.convert(start, from: self)
            guard let target = screen.hitTest(at, with: nil) else { return false }
            let original = NNWebOverlayHost.panOrigin(target, at: at, in: screen)
            guard original.isDescendant(of: self) else { return false }
        }
        guard let hit = hitTest(start, with: nil) else { return true }
        return NNTouchAction.lets(hit, d) && NNScrollLatch.taker(from: hit, vertical: d.vertical, dir: d.dir) === self
    }

    // UIScrollView keeps the touches of its subviews to itself. The document view, further up the responder chain,
    // presses and clicks the element under the finger (NNDocumentView), so they are passed on; without this a button
    // inside an `overflow: auto` box (a table's sortable header) never got its click. The document view ignores a
    // touch delivered twice, and the scroll view's own pan still cancels the touch when it starts scrolling.
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        (superview as? NNBoxView)?.carousel?.touchDown() // the frame the finger lands: an animation or drift stops
        super.touchesBegan(touches, with: event)
        next?.touchesBegan(touches, with: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesMoved(touches, with: event)
        next?.touchesMoved(touches, with: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesEnded(touches, with: event)
        next?.touchesEnded(touches, with: event)
        carouselLifted()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        super.touchesCancelled(touches, with: event)
        next?.touchesCancelled(touches, with: event)
        carouselLifted()
    }

    /// A carousel the finger leaves without dragging rests on a snap (after UIKit's pan, if it began, set isDragging).
    private func carouselLifted() {
        guard let box = superview as? NNBoxView, box.carousel != nil else { return }
        DispatchQueue.main.async { [weak box] in box?.carousel?.lifted() }
    }
}

/// CSS border radii of a box: top-left, top-right, bottom-right, bottom-left.
struct NNCorners {
    /// Each corner's horizontal and vertical radius as computed (top-left, top-right, bottom-right, bottom-left): px, or a
    /// percentage (or a %/px sum) of the border box's width and height, which `fitted(to:)` resolves (CSS Backgrounds 3
    /// §5.1: `border-radius: 50%` on a box that is not square draws an ellipse; `10px / 20px` an elliptical corner).
    var x: [NNStyleValue] = Self.square
    var y: [NNStyleValue] = Self.square
    /// `corner-shape` (CSS Borders 4 §5.3): each corner's superellipse parameter (1 = round).
    var shapes: [Double] = Self.round
    /// The defaults, one storage for every view (copied on write): made per view they were five allocations each
    /// (ios-heap-per-box).
    private static let square: [NNStyleValue] = Array(repeating: .number(0), count: 4)
    private static let round: [Double] = [1, 1, 1, 1]

    init() {}

    /// The style's `border-*-radius` values: one length per corner, or `{x, y}` for an elliptical one (the converter's form).
    init(_ s: NNComputedStyle) {
        for (i, p) in [NNProp.borderTopLeftRadius, .borderTopRightRadius, .borderBottomRightRadius, .borderBottomLeftRadius].enumerated() {
            let (h, v): (NNStyleValue, NNStyleValue) = if case .object(let o) = s[p] { (o["x"] ?? .number(0), o["y"] ?? .number(0)) } else { (s[p], s[p]) }
            if h != x[i] { x[i] = h } // (square corners keep the shared storage)
            if v != y[i] { y[i] = v }
        }
    }

    /// Radii already in px (horizontal = width, vertical = height).
    init(radii: [CGSize]) {
        x = radii.map { .number(Double($0.width)) }
        y = radii.map { .number(Double($0.height)) }
    }

    /// Circular radii in px, with corner shapes.
    init(radii: [CGFloat], shapes: [Double] = [1, 1, 1, 1]) {
        self.init(radii: radii.map { CGSize(width: $0, height: $0) })
        self.shapes = shapes
    }

    /// A corner is rounded when both its radii can be above 0.
    private func rounded(_ i: Int) -> Bool { x[i] != .number(0) && y[i] != .number(0) }

    var isRounded: Bool { (0..<4).contains(where: rounded) }

    /// A rounded corner is not `round` (NNCornerShape draws the box's edges).
    var isShaped: Bool { (0..<4).contains { rounded($0) && shapes[$0] != 1 } }

    /// Set at layout (NNBoxView.layoutSubviews) when the box's uniform radius is more than half its smaller side:
    /// CALayer clamps `cornerRadius` there, while CSS lets a corner whose neighbours are square reach the whole side
    /// (Backgrounds 3 §5.5 scales only radii that overlap: `border-radius: 100px 100px 0 0` on 200 × 100 is a
    /// semicircle, WPT clip-path-circle-010's reference; Tailwind's `rounded-t-full` on a wide button). The box then
    /// paints as with mixed radii (paths).
    var layerClamps = false

    /// All rounded corners share one circular px radius, which CALayer draws itself (`cornerRadius` + `maskedCorners`):
    /// not elliptical radii or percentages (an ellipse unless the box is square), nor a radius CALayer would clamp.
    var isUniform: Bool { !layerClamps && sharesOneRadius }

    /// Whether CALayer's `cornerRadius` would draw these corners on a box of `size` other than CSS: one shared radius
    /// above half the smaller side once fitted (only possible when some corners are square).
    func clampsInLayer(_ size: CGSize) -> Bool {
        guard sharesOneRadius else { return false }
        return (fitted(to: size).map(\.width).max() ?? 0) > min(size.width, size.height) / 2 + 0.01
    }

    private var sharesOneRadius: Bool {
        guard !isShaped else { return false }
        let r = (0..<4).filter(rounded)
        return r.allSatisfy { x[$0] == y[$0] && x[$0].number != nil } && Set(r.compactMap { x[$0].number }).count <= 1
    }

    /// With shaped corners, the box's edge `inset` (top, right, bottom, left; negative: outside) from its border box of
    /// `size`, in the box's coordinates (NNCornerShape); nil when every corner is round (the callers' radius paths).
    /// `spread`: false for an outline (its curves offset without the spread shadow's radius growth).
    func contour(_ size: CGSize, inset: [CGFloat] = [0, 0, 0, 0], spread: Bool = true) -> CGPath? {
        guard isShaped else { return nil }
        let r = fitted(to: size)
        return NNCornerShape.path(size: size, rx: r.map(\.width), ry: r.map(\.height), shapes: shapes, inset: inset, spread: spread)
    }

    /// The radii in px for a border box of `size` (percentages of its width and height; a corner with a 0 radius is
    /// square), scaled down by one factor until adjacent corners no longer overlap (CSS Backgrounds 3 §5.5).
    func fitted(to size: CGSize) -> [CGSize] {
        func px(_ v: NNStyleValue, _ basis: CGFloat) -> CGFloat { max(CGFloat(NNEnvLength.resolve(v, basis: Double(basis)) ?? 0), 0) }
        let r = (0..<4).map { i -> CGSize in
            let w = px(x[i], size.width), h = px(y[i], size.height)
            return w > 0 && h > 0 ? CGSize(width: w, height: h) : .zero
        }
        let f = [(size.width, r[0].width + r[1].width), (size.height, r[1].height + r[2].height),
                 (size.width, r[2].width + r[3].width), (size.height, r[3].height + r[0].height)]
            .reduce(CGFloat(1)) { $1.1 > 0 ? min($0, $1.0 / $1.1) : $0 }
        return f < 1 ? r.map { CGSize(width: $0.width * f, height: $0.height * f) } : r
    }

    /// Rounds (and so clips, with `masksToBounds`) a layer of `size`: CALayer's corner radius when uniform, else a
    /// mask with the per-corner path, which also clips sublayers and shadows. The mask sits on the layer's bounds (a
    /// clip host's start at the padding box, a scroll view's at its offset: NNOverflowScrollView keeps it there).
    func round(_ layer: CALayer, size: CGSize) {
        let r = fitted(to: size)
        if let shaped = contour(size) {
            layer.cornerRadius = 0
            let mask = layer.mask as? CAShapeLayer ?? CAShapeLayer()
            mask.frame = CGRect(origin: layer.bounds.origin, size: size)
            mask.path = shaped
            layer.mask = mask
        } else if isUniform, !clampsInLayer(size) {
            layer.mask = nil
            layer.cornerRadius = r.map(\.width).max() ?? 0
            layer.maskedCorners = CACornerMask(zip(Self.masks, r).filter { $0.1.width > 0 }.map(\.0))
        } else {
            layer.cornerRadius = 0
            let mask = layer.mask as? CAShapeLayer ?? CAShapeLayer()
            mask.frame = CGRect(origin: layer.bounds.origin, size: size)
            mask.path = Self.path(r, in: CGRect(origin: .zero, size: size))
            layer.mask = mask
        }
    }

    /// The radii of an edge inside the border box by `w` (top, right, bottom, left), `f` of the way: each horizontal
    /// radius less the left or right width, each vertical one less the top or bottom (CSS Backgrounds 3 §5.2, the padding
    /// edge's curve); a corner whose radius reaches 0 on an axis is square.
    static func inner(_ r: [CGSize], _ w: [CGFloat], _ f: CGFloat = 1) -> [CGSize] {
        let sides = [(w[3], w[0]), (w[1], w[0]), (w[1], w[2]), (w[3], w[2])]
        return zip(r, sides).map { r, s in
            let a = r.width - s.0 * f, b = r.height - s.1 * f
            return r.width > 0 && r.height > 0 && a > 0 && b > 0 ? CGSize(width: a, height: b) : .zero
        }
    }

    /// The radii of an `overflow: clip` edge `w` inside the border box (top, right, bottom, left; negative: outside it)
    /// with border widths `borders`: inside the padding box the border's inner curve less the rest (`inner`); outside it
    /// the padding box's curve grown as a box-shadow spread by the distance (CSS Overflow 4 §3.3; Chrome 158: a 15 px
    /// corner over a 10 px border clipped at `border-box 5px` is 15.55, not 20, WPT
    /// overflow-clip-margin-visual-box-and-value-with-border-radius). The Kotlin twin's NNRadii.clipEdge.
    static func clipEdge(_ r: [CGSize], _ w: [CGFloat], borders: [CGFloat]) -> [CGSize] {
        let sides = [(3, 0), (1, 0), (1, 2), (3, 2)]
        return zip(r, sides).map { r, s in
            guard r.width > 0, r.height > 0 else { return .zero }
            func edge(_ v: CGFloat, _ k: Int) -> CGFloat {
                let d = borders[k] - w[k], p = v - borders[k] // the distance past the padding box, the padding box's radius
                if d <= 0 { return v - w[k] }
                let pad = max(p, 0)
                return pad >= d ? pad + d : pad + d * (1 + pow(pad / d - 1, 3))
            }
            let a = edge(r.width, s.0), b = edge(r.height, s.1)
            return a > 0 && b > 0 ? CGSize(width: a, height: b) : .zero
        }
    }

    /// The radii of an edge outside the border box by `dx` / `dy` (outlines, shadow spreads; negative: inside): rounded
    /// corners grow with it, square ones stay square.
    static func outer(_ r: [CGSize], _ dx: CGFloat, _ dy: CGFloat) -> [CGSize] {
        r.map { $0.width > 0 && $0.height > 0 ? CGSize(width: max($0.width + dx, 0), height: max($0.height + dy, 0)) : .zero }
    }

    /// The radii of a shadow's shape spread by `d` (outer shadows: the spread; inset ones: less the spread): rounded
    /// corners grow, each radius r below d by d · (1 + (r/d − 1)³) only (Backgrounds 3 §7.1.1, the spread radius
    /// adjustment: small radii stay sharp), and shrink by |d| when d is negative; square ones stay square.
    static func spread(_ r: [CGSize], _ d: CGFloat) -> [CGSize] {
        guard d > 0 else { return outer(r, d, d) }
        func grown(_ v: CGFloat) -> CGFloat { v >= d ? v + d : v + d * (1 + pow(v / d - 1, 3)) }
        return r.map { $0.width > 0 && $0.height > 0 ? CGSize(width: grown($0.width), height: grown($0.height)) : .zero }
    }

    /// A rectangle with per-corner radii (in `radii` order; width horizontal, height vertical), drawn clockwise.
    static func path(_ radii: [CGSize], in b: CGRect) -> CGPath {
        if overflows(radii, b) { return clipped(radii, in: b) }
        let path = CGMutablePath()
        if radii.allSatisfy({ $0.width == $0.height }) { // circular corners: tangent arcs
            let points = [CGPoint(x: b.minX, y: b.minY), CGPoint(x: b.maxX, y: b.minY), CGPoint(x: b.maxX, y: b.maxY), CGPoint(x: b.minX, y: b.maxY)]
            path.move(to: CGPoint(x: b.midX, y: b.minY))
            for i in [1, 2, 3, 0] { path.addArc(tangent1End: points[i], tangent2End: points[(i + 1) % 4], radius: radii[i].width) }
            path.closeSubpath()
            return path
        }
        return elliptical(radii.map(\.width), radii.map(\.height), in: b)
    }

    /// Whether adjacent radii overlap along a side of `b`: an inner curve (the border radius less wider borders and
    /// padding, Backgrounds 3 §5.2) is not scaled down as the border box's are (§5.5), so it may reach past its box.
    static func overflows(_ r: [CGSize], _ b: CGRect) -> Bool {
        let e: CGFloat = 1e-3
        return r[0].width + r[1].width > b.width + e || r[3].width + r[2].width > b.width + e
            || r[0].height + r[3].height > b.height + e || r[1].height + r[2].height > b.height + e
    }

    /// The rectangle less, at each rounded corner, the part of its radii's box outside the corner's ellipse: a curve
    /// larger than the box cut by the box (Chrome 158: a content-box clip of radius 150 on a 100 px box is the circle's
    /// arc across the box, WPT background-clip-content-box-with-border-radius-003). The tangent path would cross itself.
    /// The Kotlin twin's NNRadii.clipped.
    private static func clipped(_ r: [CGSize], in b: CGRect) -> CGPath {
        var shape = CGPath(rect: b, transform: nil)
        let corners = [CGPoint(x: b.minX, y: b.minY), CGPoint(x: b.maxX, y: b.minY), CGPoint(x: b.maxX, y: b.maxY), CGPoint(x: b.minX, y: b.maxY)]
        for (i, c) in corners.enumerated() where r[i].width > 0 && r[i].height > 0 {
            let sx: CGFloat = i == 1 || i == 2 ? -1 : 1, sy: CGFloat = i >= 2 ? -1 : 1, w = r[i].width, h = r[i].height
            let box = CGRect(x: sx > 0 ? c.x : c.x - w, y: sy > 0 ? c.y : c.y - h, width: w, height: h)
            let ellipse = CGPath(ellipseIn: CGRect(x: c.x + sx * w - w, y: c.y + sy * h - h, width: 2 * w, height: 2 * h), transform: nil)
            shape = shape.subtracting(CGPath(rect: box, transform: nil).subtracting(ellipse))
        }
        return shape
    }

    /// A rectangle with elliptical corners (x and y radii per corner, tl tr br bl), each a quarter ellipse as one cubic
    /// Bézier, drawn clockwise (also NNClipShape's inset / rect / xywh round).
    static func elliptical(_ x: [CGFloat], _ y: [CGFloat], in b: CGRect) -> CGPath {
        let path = CGMutablePath(), k: CGFloat = 0.5523
        path.move(to: CGPoint(x: b.minX + x[0], y: b.minY))
        path.addLine(to: CGPoint(x: b.maxX - x[1], y: b.minY))
        path.addCurve(to: CGPoint(x: b.maxX, y: b.minY + y[1]), control1: CGPoint(x: b.maxX - x[1] * (1 - k), y: b.minY),
                      control2: CGPoint(x: b.maxX, y: b.minY + y[1] * (1 - k)))
        path.addLine(to: CGPoint(x: b.maxX, y: b.maxY - y[2]))
        path.addCurve(to: CGPoint(x: b.maxX - x[2], y: b.maxY), control1: CGPoint(x: b.maxX, y: b.maxY - y[2] * (1 - k)),
                      control2: CGPoint(x: b.maxX - x[2] * (1 - k), y: b.maxY))
        path.addLine(to: CGPoint(x: b.minX + x[3], y: b.maxY))
        path.addCurve(to: CGPoint(x: b.minX, y: b.maxY - y[3]), control1: CGPoint(x: b.minX + x[3] * (1 - k), y: b.maxY),
                      control2: CGPoint(x: b.minX, y: b.maxY - y[3] * (1 - k)))
        path.addLine(to: CGPoint(x: b.minX, y: b.minY + y[0]))
        path.addCurve(to: CGPoint(x: b.minX + x[0], y: b.minY), control1: CGPoint(x: b.minX, y: b.minY + y[0] * (1 - k)),
                      control2: CGPoint(x: b.minX + x[0] * (1 - k), y: b.minY))
        path.closeSubpath()
        return path
    }

    private static let masks: [CACornerMask] = [.layerMinXMinYCorner, .layerMaxXMinYCorner, .layerMaxXMaxYCorner, .layerMinXMaxYCorner]
}

/// TextKit shares mutable layout state with hit testing and measurement. Prepare newly
/// mounted, offscreen layers on later display ticks, without passing that state to a worker.
/// The next visibility pass promotes pending work before it can enter the viewport.
final class NNTextPrefetch: NSObject {
    private struct Job {
        weak var layer: CALayer?
        let distance: CGFloat
    }
    private var jobs: [ObjectIdentifier: Job] = [:]
    private var link: CADisplayLink?

    func request(_ layer: CALayer, frame: CGRect, viewport: CGRect) {
        let key = ObjectIdentifier(layer)
        let distance = max(frame.minY - viewport.maxY, viewport.minY - frame.maxY,
                           frame.minX - viewport.maxX, viewport.minX - frame.maxX)
        // The visibility walk may skip up to 200 points of travel on either axis.
        if distance <= 256 {
            jobs[key] = nil
            layer.setNeedsDisplay()
            return
        }
        jobs[key] = Job(layer: layer, distance: distance)
        if link == nil {
            let display = CADisplayLink(target: self, selector: #selector(prepare))
            display.add(to: .main, forMode: .common)
            link = display
        }
    }

    func pending(_ layer: CALayer) -> Bool { jobs[ObjectIdentifier(layer)]?.layer === layer }

    @objc private func prepare() {
        let end = CACurrentMediaTime() + 0.0015
        while let (key, job) = jobs.min(by: { $0.value.distance < $1.value.distance }) {
            jobs[key] = nil
            guard let layer = job.layer, layer.superlayer != nil, layer.contents == nil else { continue }
            layer.setNeedsDisplay()
            layer.displayIfNeeded()
            if CACurrentMediaTime() >= end { break }
        }
        if jobs.isEmpty { link?.invalidate(); link = nil }
    }
}

/// A box with inline content (an inline formatting context root or an anonymous run).
final class NNTextView: NNBoxView {
    /// Live text views (weak): updated by NNDocument.updateTextVisibility when scrolling past the cull threshold.
    static let live = NSHashTable<NNTextView>.weakObjects()
    // A dense paragraph can cost a frame well below one screenful. Bound the work
    // of a single prefetch job too, since an in-progress TextKit draw cannot yield.
    private static let bandThreshold: CGFloat = 144
    private static let bandHeight: CGFloat = 48

    var text: NNTextLayout? {
        didSet {
            textMasks.forEach { $0.setNeedsDisplay() }
            // a box above whose background is clipped to its descendants' text draws these glyphs too
            var v = superview
            while let cur = v { if let b = cur as? NNBoxView, b.clipsBackgroundToText { b.textMasks.forEach { $0.setNeedsDisplay() }; break }; v = cur.superview }
            // a hidden box's runs changed (a span inside became visible or hidden): shown or hidden again (applyVisibility)
            if let s = style, s[.visibility].keyword == "hidden" || s[.visibility].keyword == "collapse" { applyVisibility(s, transition: nil) }
            invalidateTextDisplay()
            setNeedsLayout() // the text may run past the box (ink outsets, lines taller than the box), its effects' layers
        }
    }
    /// How far the text's ink runs past the box (overflow visible): non-wrapping text (nowrap) to the right, its
    /// text-shadows all around, lines taller than the box below it (a fixed height, size containment). The canvas extends
    /// over it, as browsers paint ink overflow.
    private var outsets: UIEdgeInsets = .zero
    /// Padding + border: the text is drawn in the content box.
    var contentInsets: UIEdgeInsets = .zero {
        didSet { if contentInsets != oldValue { invalidateTextDisplay(); textMasks.forEach { $0.setNeedsDisplay() } } }
    }
    /// Draws the text above decoration layers (gradients, inset shadows…), which would otherwise cover it: a layer's
    /// own content is below all its sublayers.
    private var canvas: NNTextCanvas?
    /// The layer the text is drawn in when decorations (or a material) sit under it: a glass text box fades it.
    var canvasLayer: CALayer? { canvas?.layer }
    /// True while this text view lies far outside the document's visible scroll viewport (backing store evicted/deferred).
    fileprivate private(set) var isTextCulled = false
    /// Vertical bands for longer paragraphs, avoiding a single expensive rasterization.
    fileprivate var bandLayers: [Int: NNTextBandLayer] = [:]
    private var lastMountBand: CGRect = .null
    private weak var lastDocView: UIView?
    /// Tracks whether this text view has ever been attached to a UIWindow (avoids evicting headless test hierarchies).
    private var hadWindow = false

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            hadWindow = true
            if isTextCulled {
                let visible: Bool
                if let docView = lastDocView, !lastMountBand.isNull, isDescendant(of: docView) {
                    visible = convert(textAreaRect, to: docView).intersects(lastMountBand)
                } else {
                    visible = true
                }
                if visible {
                    isTextCulled = false
                    invalidateTextDisplay()
                }
            }
        } else if hadWindow {
            evictText()
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentMode = .redraw
        layer.needsDisplayOnBoundsChange = true
        Self.live.add(self)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    // UIView.setNeedsDisplay() is a no-op when draw(_:) is not overridden; forward directly to CALayer.
    override func setNeedsDisplay() { layer.setNeedsDisplay() }
    override func setNeedsDisplay(_ rect: CGRect) { layer.setNeedsDisplay() }

    private var textAreaRect: CGRect {
        bounds.inset(by: UIEdgeInsets(top: -outsets.top, left: -outsets.left, bottom: -outsets.bottom, right: -outsets.right))
    }

    private func invalidateTextDisplay() {
        layer.contents = nil
        canvas?.layer.contents = nil
        if !bandLayers.isEmpty {
            bandLayers.values.forEach { $0.contents = nil; $0.setNeedsDisplay() }
        } else {
            layer.setNeedsDisplay()
            canvas?.layer.setNeedsDisplay()
        }
    }

    private func clearBands() {
        guard !bandLayers.isEmpty else { return }
        for b in bandLayers.values { b.removeFromSuperlayer() }
        bandLayers.removeAll()
    }

    /// The model bounds already point at the destination. Include the path of any animated
    /// clip ancestors on every visibility pass, even when the document itself scrolls or relayouts.
    /// Fixed and sticky content stays mounted independently of the viewport.
    private func textViewport(_ rect: CGRect, in docView: UIView) -> CGRect? {
        var viewport = rect
        var v: UIView? = self
        while let cur = v, cur !== docView {
            if let pos = (cur as? NNBoxView)?.style?[.position].keyword, pos == "fixed" || pos == "sticky" { return nil }
            if cur is NNClipView, let move = cur.layer.animation(forKey: "nnScroll") as? CABasicAnimation,
               let from = move.fromValue as? NSValue {
                let start = cur.convert(from.cgPointValue, to: docView)
                let end = cur.convert(cur.bounds.origin, to: docView)
                viewport = viewport.union(viewport.offsetBy(dx: start.x - end.x, dy: start.y - end.y))
            }
            v = cur.superview
        }
        return viewport
    }

    /// Viewport culling and tall-text vertical banding for scrollable documents: keeps backing stores only for text
    /// within ±1.5–2.5 screens of the visible viewport, and splits longer paragraphs into small, independently drawn bands.
    func updateTextVisibility(visibleInDoc: CGRect, docView: UIView, prefetch: NNTextPrefetch) {
        guard !visibleInDoc.isEmpty, isDescendant(of: docView), !bounds.isEmpty else { return }
        guard let viewport = textViewport(visibleInDoc, in: docView) else {
            if isTextCulled { isTextCulled = false; invalidateTextDisplay() }
            return
        }
        let area = textAreaRect
        let frameInDoc = convert(area, to: docView)
        let h = max(visibleInDoc.height, 400)
        // Keep more than one culling interval ready on either side of a carousel.
        let mountBand = viewport.insetBy(dx: -400, dy: -1.5 * h)
        let evictBand = viewport.insetBy(dx: -600, dy: -2.5 * h)
        lastMountBand = mountBand
        lastDocView = docView
        let entering = isTextCulled
        if entering {
            guard frameInDoc.intersects(mountBand) else { return }
            isTextCulled = false
        } else if !frameInDoc.intersects(evictBand) {
            evictText()
            return
        }
        syncBands(mountBand: mountBand, docView: docView, prefetch: prefetch, viewport: viewport)
        let host = canvas?.layer ?? layer
        if !isTextCulled, bandLayers.isEmpty, entering || prefetch.pending(host) {
            prefetch.request(host, frame: frameInDoc, viewport: viewport)
        }
    }

    private func evictText() {
        isTextCulled = true
        clearBands()
        layer.contents = nil
        canvas?.layer.contents = nil
    }

    private func syncBands(mountBand: CGRect, docView: UIView, prefetch: NNTextPrefetch? = nil, viewport: CGRect = .zero) {
        let area = textAreaRect
        guard area.height > Self.bandThreshold, area.width > 0 else {
            if !bandLayers.isEmpty {
                clearBands()
                setNeedsDisplay()
                canvas?.setNeedsDisplay()
            }
            return
        }
        let localVis = convert(mountBand, from: docView)
        let minY = max(area.minY, localVis.minY), maxY = min(area.maxY, localVis.maxY)
        let lo = max(0, Int(floor((minY - area.minY) / Self.bandHeight)))
        let hi = maxY > minY ? Int(floor((maxY - area.minY - 0.001) / Self.bandHeight)) : -1
        // Outside the mount band, an empty layer list alone would let display(_:) draw
        // the entire block on the next invalidation, even before it comes back onscreen.
        guard hi >= lo else { evictText(); return }
        let wanted = lo..<(hi + 1)
        for (idx, b) in bandLayers where !wanted.contains(idx) {
            b.removeFromSuperlayer()
            bandLayers.removeValue(forKey: idx)
        }
        let host = canvas?.layer ?? layer
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for idx in wanted {
            let y0 = area.minY + CGFloat(idx) * Self.bandHeight
            let y1 = min(y0 + Self.bandHeight, area.maxY)
            guard y1 > y0 else { continue }
            let r = CGRect(x: area.minX, y: y0, width: area.width, height: y1 - y0)
            let band = bandLayers[idx] ?? {
                let l = NNTextBandLayer()
                l.owner = self
                bandLayers[idx] = l
                return l
            }()
            if band.superlayer !== host { host.addSublayer(band) }
            let resized = band.bandRect != r
            if resized {
                band.bandRect = r
                band.frame = r
            }
            if let prefetch, resized || prefetch.pending(band) {
                prefetch.request(band, frame: convert(r, to: docView), viewport: viewport)
            } else if resized {
                band.setNeedsDisplay()
            }
        }
        CATransaction.commit()
        if !bandLayers.isEmpty {
            layer.contents = nil
            canvas?.layer.contents = nil
        }
    }

    /// The content box; a `<button>`'s text is centered in it vertically (HTML rendering §15.5.3, button layout).
    var contentRect: CGRect {
        // the box (origin zero): a sticky bar's bounds also cover the status bar above it, its text stays in the box
        let r = CGRect(x: 0, y: 0, width: bounds.maxX, height: bounds.maxY).inset(by: contentInsets)
        guard let box, !box.isAnonymous, box.owner?.tag == "button", let text else { return r }
        let height = text.measure(maxWidth: r.width).height
        return height < r.height ? r.insetBy(dx: 0, dy: (r.height - height) / 2) : r
    }

    override func arrangeDecorations() {
        super.arrangeDecorations()
        updateCanvas()
    }

    private func updateCanvas() {
        let needsCanvas = outsets != .zero || fillLayer != nil || bleedLayer != nil || gradientLayer != nil || insetLayer != nil || materialView != nil || blurLayer != nil
        if needsCanvas, canvas == nil {
            let c = NNTextCanvas(frame: bounds)
            c.owner = self
            c.layer.opacity = Float(cssOpacity) // a glass box's opacity is its content's
            addSubview(c)
            canvas = c
            layer.contents = nil
            for b in bandLayers.values { c.layer.addSublayer(b) }
            if bandLayers.isEmpty { c.setNeedsDisplay() }
        } else if !needsCanvas, let c = canvas {
            for b in bandLayers.values { layer.addSublayer(b) }
            c.removeFromSuperview()
            canvas = nil
            if bandLayers.isEmpty { setNeedsDisplay() }
        }
        if let canvas { bringSubviewToFront(canvas) }
        for top in [outlineLayer, blurLayer].compactMap({ $0 }) { layer.addSublayer(top) }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        var ink = UIEdgeInsets.zero
        if !clipsToBounds, !(style?.clipsContent ?? false), let text {
            ink = text.shadowOutsets ?? .zero
            let content = contentRect
            // glyphs whose ink starts before their origin or ends past their advance at a line's ends (ink overflow)
            let overhang = text.glyphOverhang(in: content)
            ink.left = max(ink.left, overhang.left); ink.right = max(ink.right, overhang.right)
            ink.top = max(ink.top, overhang.top)
            // a nowrap line or a word too long for its line (past the left edge in a right-to-left box)
            if text.overflowsLeft { ink.left += text.overflow(width: content.width) } else { ink.right += text.overflow(width: content.width) }
            // a negative text-indent's first line, up to a screen's width (`-indent-[9999px]` hides a label off-screen:
            // no 10,000 pt canvas for ink nobody sees)
            let start = text.startOverflow
            if start > 0, start <= 1024 { ink.left += start }
            let shifted = text.relativeOutsets // inline boxes painted to the side by `position: relative` left/right
            ink.left += shifted.left; ink.right += shifted.right
            let below = text.measure(maxWidth: content.width).height - content.height
            if below >= 1 { ink.bottom += below } // under a point: rounding, not worth a canvas
            ink.bottom = max(ink.bottom, overhang.bottom) // (the last line's glyphs past the box: counted from it, as `below`)
        }
        if ink != outsets { outsets = ink; updateCanvas() }
        let r = bounds.inset(by: UIEdgeInsets(top: -outsets.top, left: -outsets.left, bottom: -outsets.bottom, right: -outsets.right))
        canvas?.frame = r
        canvas?.bounds = r // the canvas draws in the box's coordinates (`contentRect`)
        if !bandLayers.isEmpty, let docView = lastDocView, !lastMountBand.isNull {
            syncBands(mountBand: lastMountBand, docView: docView)
        }
        syncEffects()
    }

    /// The layers of the inline boxes with an effect (NNInlineEffects), over the text, in the box's coordinates.
    private var effectLayers: [NNInlineEffectLayer] = []

    private func syncEffects() {
        let count = text?.effects.count ?? 0
        guard count > 0 || !effectLayers.isEmpty else { return }
        let host = canvas?.layer ?? layer
        while effectLayers.count > count { effectLayers.removeLast().removeFromSuperlayer() }
        while effectLayers.count < count { let l = NNInlineEffectLayer(); l.view = self; l.index = effectLayers.count; effectLayers.append(l) }
        let content = contentRect
        for l in effectLayers {
            if l.superlayer !== host { host.addSublayer(l) }
            l.isHidden = !(text.map { l.place($0, in: content) } ?? false)
        }
    }

    override func display(_ layer: CALayer) {
        guard canvas == nil, bandLayers.isEmpty, let text, !isTextCulled,
              !hidesOwnPainting || visibilityShowsRuns,
              bounds.width > 0, bounds.height > 0 else {
            layer.contents = nil
            return
        }
        let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = false
        if !text.usesWideColor { format.preferredRange = .standard }
        let img = UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
            text.draw(in: contentRect)
        }
        layer.contentsScale = scale
        layer.contents = img.cgImage
    }

    override func draw(_ layer: CALayer, in ctx: CGContext) {
        guard canvas == nil, bandLayers.isEmpty, let text, !isTextCulled,
              !hidesOwnPainting || visibilityShowsRuns,
              bounds.width > 0, bounds.height > 0 else { return }
        UIGraphicsPushContext(ctx)
        text.draw(in: contentRect)
        UIGraphicsPopContext()
    }

    fileprivate func drawText(band: Bool = false) {
        if !hidesOwnPainting || visibilityShowsRuns { text?.draw(in: contentRect, effect: nil, band: band) }
    }

    /// A hidden box showing its visible runs (visibilityShowsRuns): whether the innermost inline element under `point`
    /// (own coordinates) is visible and takes pointer events (NNDocument.element(at:) then finds it).
    func hitsVisibleRun(_ point: CGPoint) -> Bool {
        guard let text, let owner = box?.owner,
              let id = text.elementId(at: CGPoint(x: point.x - contentRect.minX, y: point.y - contentRect.minY)) else { return false }
        func find(_ e: NNElement) -> NNElement? { e.id == id ? e : e.children.lazy.compactMap(find).first }
        guard let s = find(owner)?.style else { return false }
        return s[.visibility].keyword == "visible" && s[.pointerEvents].keyword != "none"
    }
}

/// Scrolling inside an `overflow: auto|scroll` box moves virtual-list windows and sticky boxes, as the page's own
/// scroll view does (NNScreenController).
private final class NNContentScrollDelegate: NSObject, UIScrollViewDelegate {
    static let shared = NNContentScrollDelegate()

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if let s = scrollView as? NNOverflowScrollView, let held = s.held, s.isDragging || s.isDecelerating {
            let o = CGPoint(x: held.x ?? s.contentOffset.x, y: held.y ?? s.contentOffset.y)
            if o != s.contentOffset { s.contentOffset = o; return } // (that scroll runs the rest)
        }
        Self.carousel(scrollView)?.tile() // a loop's slides move before the frame draws
        NNFrameRate.scrolled(scrollView)
        let document = Self.documentView(of: scrollView)?.document
        document?.contentDidScroll(scrollView)
        if let document, let box = (scrollView.superview as? NNBoxView)?.box { document.boxScrolled(box) } // (its scroll anchoring)
        NotificationCenter.default.post(name: NNDocument.didLayout, object: document, userInfo: ["scroll": true]) // IntersectionObserver
        // an island element's onScroll / scroll listener (an overflow box: its scroll view is its border box's)
        if let document, let el = (scrollView.superview as? NNBoxView)?.box?.owner, el.id > 0,
           el.props["$events"]?.array?.contains(.string("onScroll")) == true {
            NNEventLoop.afterEvent { [weak document] in document?.dispatch("scroll", at: el, bubbles: false) }
        }
    }

    /// A drag that scrolls the box is not a press of the element it started on.
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        Self.documentView(of: scrollView)?.cancelPress(scrollView)
        Self.carousel(scrollView)?.willBeginDragging(scrollView)
        if let s = scrollView as? NNOverflowScrollView {
            let x = NNScrollLatch.pans(s, vertical: false), y = NNScrollLatch.pans(s, vertical: true)
            s.held = x && y ? nil : (x ? nil : s.contentOffset.x, y ? nil : s.contentOffset.y)
        }
    }

    func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint,
                                   targetContentOffset: UnsafeMutablePointer<CGPoint>) {
        if let carousel = Self.carousel(scrollView) { carousel.willEndDragging(scrollView, velocity: velocity, &targetContentOffset.pointee); return }
        NNScrollSnap.target(scrollView, velocity: velocity, &targetContentOffset.pointee)
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { Self.carousel(scrollView)?.rested() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { Self.carousel(scrollView)?.rested() }

    private static func carousel(_ scrollView: UIScrollView) -> NNCarousel? { (scrollView.superview as? NNBoxView)?.carousel }

    private static func documentView(of scrollView: UIScrollView) -> NNDocumentView? {
        var v = scrollView.superview
        while let cur = v, !(cur is NNDocumentView) { v = cur.superview }
        return v as? NNDocumentView
    }
}

/// CSS scroll snap (`scroll-snap-type` on an overflow box, `scroll-snap-align`, `scroll-snap-stop` and `scroll-margin` on its
/// children, `scroll-padding`): where a drag lets go, the box comes to rest on a snap position, as Safari does (`snap-x
/// snap-mandatory` full-width pages page; `snap-start` cards stop with their start at the snapport's start). The positions
/// and their choice are NNScrollMath's, the reading Android's NNSnapScroller shares: mandatory picks the position nearest
/// the resting point, never behind the fling's direction; proximity snaps only within a third of the snapport; a
/// `scroll-snap-stop: always` area is not passed over; right-to-left boxes align `start` at their right. Snapping boxes
/// decelerate fast (Safari's snapping rate). Children with `scroll-snap-align: none` and nested descendants are not
/// snap areas.
enum NNScrollSnap {
    static func configure(_ scroll: UIScrollView, _ s: NNComputedStyle) {
        let rate: UIScrollView.DecelerationRate = (s[.scrollSnapType].keyword ?? "none") != "none" ? .fast : .normal
        if scroll.decelerationRate != rate { scroll.decelerationRate = rate }
    }

    static func target(_ scroll: UIScrollView, velocity: CGPoint, from: CGPoint? = nil, _ target: inout CGPoint) {
        guard let box = scroll.superview as? NNBoxView, let s = box.style else { return }
        // the snapport is the padding box: the areas' frames and the scroll view's bounds count the borders
        let border = { (e: YGEdge) in CGFloat(box.box.map { YGNodeLayoutGetBorder($0.yoga, e) } ?? 0) }
        Self.target(scroll, s, port: UIEdgeInsets(top: border(.top), left: border(.left), bottom: border(.bottom), right: border(.right)), velocity: velocity, from: from, &target)
    }

    /// A touch interrupting a uniform, horizontal pager should leave one complete page visible.
    /// Use the actual CSS snap positions (including negative RTL offsets). Cards, gaps, oversize
    /// areas, inset snapports, two-axis scrollers and free/proximity strips keep UIKit's momentum.
    static func interruptedPage(_ scroll: UIScrollView) -> CGFloat? {
        guard let (s, port) = spec(scroll, nil), isPagerCandidate(scroll, s, port) else { return nil }
        let areas = areas(scroll)
        guard let xs = positions(scroll, s, port: port, areas).x else { return nil }
        let x = Double(scroll.contentOffset.x)
        let nearest = pages(scroll, areas, xs)?.min { abs($0.at - x) < abs($1.at - x) }
        return nearest.map { CGFloat($0.at) }
    }

    private static func isPagerCandidate(_ scroll: UIScrollView, _ style: NNComputedStyle, _ port: UIEdgeInsets) -> Bool {
        guard let box = scroll.superview as? NNBoxView, box.carousel == nil,
              ["x mandatory", "inline mandatory"].contains(style[.scrollSnapType].keyword ?? ""),
              NNScrollLatch.pans(scroll, vertical: false), !NNScrollLatch.pans(scroll, vertical: true),
              port.left == 0, port.right == 0 else { return false }
        return true
    }

    private static func pages(_ scroll: UIScrollView, _ areas: [Area], _ xs: [Double?]) -> [NNScrollMath.Snap]? {
        let width = scroll.bounds.width, inset = scroll.adjustedContentInset
        let lo = -inset.left, hi = scroll.contentSize.width + inset.right - width
        guard areas.count > 1, width > 0, abs(hi - lo - CGFloat(areas.count - 1) * width) < 0.5 else { return nil }
        let order = areas.indices.sorted { areas[$0].frame.minX < areas[$1].frame.minX }
        for (i, index) in order.enumerated() {
            let area = areas[index]
            guard let x = xs[index], abs(area.frame.width - width) < 0.5,
                  abs(area.frame.minX - CGFloat(x)) < 0.5,
                  abs(CGFloat(x) - lo - CGFloat(i) * width) < 0.5 else { return nil }
        }
        return order.map { (Double(max(lo, min(hi, areas[$0].frame.minX))), areas[$0].stop) }
    }

    /// The page (NNScreenController): the root element's `scroll-snap-type` (the viewport's: CSS Scroll Snap 1), the
    /// snapport the safe area (its adjusted content inset).
    static func target(page scroll: UIScrollView, root s: NNComputedStyle?, velocity: CGPoint, from: CGPoint? = nil, _ target: inout CGPoint) {
        guard let s else { return }
        Self.target(scroll, s, port: scroll.adjustedContentInset, velocity: velocity, from: from, &target)
    }

    /// A programmatic scroll of a snap container (scrollTo, scrollTop =, scrollIntoView) comes to rest on a snap position
    /// too (CSS Scroll Snap 1, as Chrome): the one nearest its destination. A scroll to a place passes over
    /// `scroll-snap-stop: always` (§6.2: an intended end position; Chrome 158), scrollBy (`by`: it has a direction) does not.
    static func snapped(_ scroll: UIScrollView, page root: NNComputedStyle? = nil, _ to: CGPoint, by: Bool = false) -> CGPoint {
        var t = to
        let from = by ? scroll.contentOffset : to
        if let root { target(page: scroll, root: root, velocity: .zero, from: from, &t) } else { target(scroll, velocity: .zero, from: from, &t) }
        return t
    }

    /// The snap areas of a snap container (the boxes with `scroll-snap-align` whose nearest scroll container it is, at
    /// any depth: a page's sections inside `main`), their frames in its content's coordinates.
    private typealias Area = (frame: CGRect, align: [String], stop: Bool, margin: NNComputedStyle, view: UIView)

    private static func areas(_ scroll: UIScrollView) -> [Area] {
        var out: [Area] = []
        func walk(_ v: UIView) {
            for sub in v.subviews where !sub.isHidden && !(sub is UIScrollView) {
                guard let child = sub as? NNBoxView else { walk(sub); continue } // a content host (clip, glass group)
                guard let cs = child.style else { continue }
                if let a = cs[.scrollSnapAlign].keyword, a != "none" {
                    out.append((scroll.convert(child.bounds, from: child), a.split(separator: " ").map(String.init), cs[.scrollSnapStop].keyword == "always", cs, child))
                }
                if !cs.isScrollContainer { walk(child) } // its own areas are its own
            }
        }
        walk(scroll)
        return out
    }

    /// Each area's snap position on the container's snap axes (nil: none on that axis), in `areas`' order.
    private static func positions(_ scroll: UIScrollView, _ s: NNComputedStyle, port: UIEdgeInsets, _ areas: [Area]) -> (x: [Double?]?, y: [Double?]?, mandatory: Bool) {
        guard let type = s[.scrollSnapType].keyword, type != "none" else { return (nil, nil, false) }
        let parts = type.split(separator: " ")
        let axis = parts.first.map(String.init) ?? "both", mandatory = parts.dropFirst().first == "mandatory"
        func px(_ s: NNComputedStyle?, _ p: NNProp) -> Double { s?[p].number ?? 0 }
        let (bl, bt, br, bb) = (Double(port.left), Double(port.top), Double(port.right), Double(port.bottom))
        var xs: [Double?]?, ys: [Double?]?
        if axis == "x" || axis == "both" || axis == "inline" {
            let w = Double(scroll.bounds.width) - bl - br
            xs = areas.map { a in
                NNScrollMath.snapPosition(Double(a.frame.minX) - bl - px(a.margin, .scrollMarginLeft), Double(a.frame.maxX) - bl + px(a.margin, .scrollMarginRight),
                                          align: a.align.last ?? "none", viewport: w, padLo: px(s, .scrollPaddingLeft), padHi: px(s, .scrollPaddingRight), flip: s.isRTL)
            }
        }
        if axis == "y" || axis == "both" || axis == "block" {
            let h = Double(scroll.bounds.height) - bt - bb
            ys = areas.map { a in
                NNScrollMath.snapPosition(Double(a.frame.minY) - bt - px(a.margin, .scrollMarginTop), Double(a.frame.maxY) - bt + px(a.margin, .scrollMarginBottom),
                                          align: a.align.first ?? "none", viewport: h, padLo: px(s, .scrollPaddingTop), padHi: px(s, .scrollPaddingBottom))
            }
        }
        return (xs, ys, mandatory)
    }

    private static func target(_ scroll: UIScrollView, _ s: NNComputedStyle, port: UIEdgeInsets, velocity: CGPoint, from: CGPoint? = nil, _ target: inout CGPoint) {
        // no snap container: no walk of its views at each fling's release (the page's whole tree, a list's rows)
        guard (s[.scrollSnapType].keyword ?? "none") != "none" else { return }
        let drag = from == nil
        let from = from ?? scroll.contentOffset
        let areas = Self.areas(scroll)
        guard !areas.isEmpty else { return }
        let (xs, ys, mandatory) = positions(scroll, s, port: port, areas)
        let inset = scroll.adjustedContentInset
        if let xs {
            if drag, mandatory, let pager = scroll as? NNOverflowScrollView, isPagerCandidate(scroll, s, port),
               let pages = pages(scroll, areas, xs) {
                target.x = pager.pageTarget(pages, velocity: velocity.x)
                return
            }
            let snaps = zip(xs, areas).compactMap { p, a in p.map { ($0, a.stop) } }
            target.x = CGFloat(NNScrollMath.choose(snaps.map(\.0), stops: snaps.map(\.1), current: Double(from.x), target: Double(target.x),
                                                   velocity: Double(velocity.x), lo: Double(-inset.left), hi: max(Double(-inset.left), Double(scroll.contentSize.width + inset.right - scroll.bounds.width)),
                                                   viewport: Double(scroll.bounds.width - port.left - port.right), mandatory: mandatory))
        }
        if let ys {
            let snaps = zip(ys, areas).compactMap { p, a in p.map { ($0, a.stop) } }
            target.y = CGFloat(NNScrollMath.choose(snaps.map(\.0), stops: snaps.map(\.1), current: Double(from.y), target: Double(target.y),
                                                   velocity: Double(velocity.y), lo: Double(-inset.top), hi: max(Double(-inset.top), Double(scroll.contentSize.height + inset.bottom - scroll.bounds.height)),
                                                   viewport: Double(scroll.bounds.height - port.top - port.bottom), mandatory: mandatory))
        }
    }

    /// A resize (a fold, a rotation, a window size) re-snaps each snap container to the area it rested on (CSS Scroll
    /// Snap 1: the same target after a layout change, as Chrome keeps a gallery's photo; the nearest position of the new
    /// layout would be another): `resting` notes them before the new layout, the closure puts each back after it.
    /// A proximity container resting between positions (out of its snap range on an axis) rests on none: it keeps its
    /// offset, as Chrome (NNScrollMath.rests).
    static func keepResting(in root: UIView, page: UIScrollView, pageStyle: NNComputedStyle?) -> () -> Void {
        var kept: [(UIScrollView, NNComputedStyle?, UIView)] = []
        func note(_ scroll: UIScrollView, _ root: NNComputedStyle?) {
            guard let (s, port) = spec(scroll, root) else { return }
            let all = areas(scroll), (xs, ys, mandatory) = positions(scroll, s, port: port, all), o = scroll.contentOffset
            let dx = all.indices.map { i in (xs?[i]).flatMap { $0 }.map { $0 - Double(o.x) } ?? (xs == nil ? 0 : .infinity) }
            let dy = all.indices.map { i in (ys?[i]).flatMap { $0 }.map { $0 - Double(o.y) } ?? (ys == nil ? 0 : .infinity) }
            guard let i = all.indices.min(by: { hypot(dx[$0], dy[$0]) < hypot(dx[$1], dy[$1]) }), dx[i].isFinite, dy[i].isFinite,
                  NNScrollMath.rests(on: dx[i], current: 0, viewport: Double(scroll.bounds.width - port.left - port.right), mandatory: mandatory),
                  NNScrollMath.rests(on: dy[i], current: 0, viewport: Double(scroll.bounds.height - port.top - port.bottom), mandatory: mandatory) else { return }
            kept.append((scroll, root, all[i].view))
        }
        note(page, pageStyle)
        func walk(_ v: UIView) {
            for sub in v.subviews {
                if let scroll = sub as? UIScrollView, scroll.superview is NNBoxView { note(scroll, nil) }
                walk(sub)
            }
        }
        walk(root)
        return {
            for (scroll, root, area) in kept {
                guard let (s, port) = spec(scroll, root), let a = areas(scroll).first(where: { $0.view === area }) else { continue }
                let (xs, ys, _) = positions(scroll, s, port: port, [a])
                let inset = scroll.adjustedContentInset, o = scroll.contentOffset
                let x = (xs?[0]).flatMap { $0 }.map { min(max(CGFloat($0), -inset.left), max(-inset.left, scroll.contentSize.width + inset.right - scroll.bounds.width)) } ?? o.x
                let y = (ys?[0]).flatMap { $0 }.map { min(max(CGFloat($0), -inset.top), max(-inset.top, scroll.contentSize.height + inset.bottom - scroll.bounds.height)) } ?? o.y
                if x != o.x || y != o.y { scroll.contentOffset = CGPoint(x: x, y: y) }
            }
        }
    }

    /// A snap container's style and snapport (the page: the root's style, inside the safe area; a box: its own, inside
    /// its borders), or nil when it does not snap.
    private static func spec(_ scroll: UIScrollView, _ root: NNComputedStyle?) -> (NNComputedStyle, UIEdgeInsets)? {
        if let root { return (root[.scrollSnapType].keyword ?? "none") != "none" ? (root, scroll.adjustedContentInset) : nil }
        guard let box = scroll.superview as? NNBoxView, let s = box.style, (s[.scrollSnapType].keyword ?? "none") != "none" else { return nil }
        let border = { (e: YGEdge) in CGFloat(box.box.map { YGNodeLayoutGetBorder($0.yoga, e) } ?? 0) }
        return (s, UIEdgeInsets(top: border(.top), left: border(.left), bottom: border(.bottom), right: border(.right)))
    }
}

/// The glyphs of a text box as a mask (`background-clip: text`): opaque where the text is.
/// `background-clip: text` (Backgrounds 4 §2.1): the glyphs of the owner's text and of its in-flow and floated
/// descendants' (a block child's line, a transformed, floated, table or stacking child's: Chrome's; not an absolutely or
/// fixed positioned one's), in the owner's coordinates; the twin of
/// Android's NNBoxView.drawTextMask.
private final class NNTextMaskLayer: CALayer {
    weak var owner: NNBoxView?

    override func draw(in ctx: CGContext) {
        guard let owner else { return }
        UIGraphicsPushContext(ctx)
        ctx.translateBy(x: -owner.bounds.minX, y: -owner.bounds.minY)
        draw(owner, in: ctx)
        UIGraphicsPopContext()
    }

    private func draw(_ v: UIView, in ctx: CGContext) {
        guard let owner, !v.isHidden || v.isHiddenByFilter else { return }
        // in-flow and floated descendants only (Backgrounds 4 §2.1): an absolutely or fixed positioned one and its
        // subtree are not in the mask (Chrome: a positioned `absolute z-10` badge in a gradient heading stays out)
        if v !== owner, let b = (v as? NNBoxView)?.box, b.isOutOfFlow, b.floatSide == nil { return }
        if let t = v as? NNTextView, let text = t.text {
            ctx.saveGState()
            if t !== owner { // the descendant's bounds in the owner's (its transforms included)
                let o = owner.convert(t.bounds.origin, from: t), x = owner.convert(CGPoint(x: t.bounds.minX + 1, y: t.bounds.minY), from: t),
                    y = owner.convert(CGPoint(x: t.bounds.minX, y: t.bounds.minY + 1), from: t)
                ctx.concatenate(CGAffineTransform(a: x.x - o.x, b: x.y - o.y, c: y.x - o.x, d: y.y - o.y, tx: o.x, ty: o.y)
                    .translatedBy(x: -t.bounds.minX, y: -t.bounds.minY))
            }
            text.drawGlyphMask(in: t.contentRect)
            ctx.restoreGState()
        }
        for c in v.subviews { draw(c, in: ctx) }
        // children re-hosted into a stacking context outside the owner (a z-index flex item, a mix-blend-mode box:
        // NNStacking) are its descendants still: their text is in the mask too (WPT clip-text-stacking-context-child-002)
        for item in (v as? NNBoxView)?.box?.items ?? [] where item.paintHost != nil && !item.view.isDescendant(of: owner) {
            draw(item.view, in: ctx)
        }
    }
}

private final class NNTextBandLayer: CALayer {
    weak var owner: NNTextView?
    var bandRect: CGRect = .zero

    override func action(forKey event: String) -> (any CAAction)? { nil }

    override func display() {
        guard let owner, !owner.isTextCulled,
              !owner.hidesOwnPainting || owner.visibilityShowsRuns,
              owner.text != nil, bandRect.width > 0, bandRect.height > 0 else {
            contents = nil
            return
        }
        let scale = owner.traitCollection.displayScale > 0 ? owner.traitCollection.displayScale : CGFloat(NNYoga.scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = false
        if owner.text?.usesWideColor != true { format.preferredRange = .standard }
        let img = UIGraphicsImageRenderer(bounds: bandRect, format: format).image { _ in
            owner.drawText(band: true)
        }
        contentsScale = scale
        contents = img.cgImage
    }
    override func draw(in ctx: CGContext) {
        guard let owner, !owner.isTextCulled,
              !owner.hidesOwnPainting || owner.visibilityShowsRuns,
              owner.text != nil, bandRect.width > 0, bandRect.height > 0 else { return }
        ctx.saveGState()
        ctx.translateBy(x: -bandRect.minX, y: -bandRect.minY)
        UIGraphicsPushContext(ctx)
        owner.drawText(band: true)
        UIGraphicsPopContext()
        ctx.restoreGState()
    }
}

private final class NNTextCanvas: UIView {
    weak var owner: NNTextView?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        isUserInteractionEnabled = false
        contentMode = .redraw
        layer.needsDisplayOnBoundsChange = true
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func setNeedsDisplay() { layer.setNeedsDisplay() }
    override func setNeedsDisplay(_ rect: CGRect) { layer.setNeedsDisplay() }

    override func display(_ layer: CALayer) {
        guard let owner, !owner.isTextCulled, owner.bandLayers.isEmpty,
              !owner.hidesOwnPainting || owner.visibilityShowsRuns,
              owner.text != nil, bounds.width > 0, bounds.height > 0 else {
            layer.contents = nil
            return
        }
        let scale = traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        format.opaque = false
        if owner.text?.usesWideColor != true { format.preferredRange = .standard }
        let img = UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
            owner.drawText()
        }
        layer.contentsScale = scale
        layer.contents = img.cgImage
    }

    override func draw(_ layer: CALayer, in ctx: CGContext) {
        guard let owner, !owner.isTextCulled, owner.bandLayers.isEmpty,
              !owner.hidesOwnPainting || owner.visibilityShowsRuns,
              owner.text != nil, bounds.width > 0, bounds.height > 0 else { return }
        UIGraphicsPushContext(ctx)
        owner.drawText()
        UIGraphicsPopContext()
    }
}

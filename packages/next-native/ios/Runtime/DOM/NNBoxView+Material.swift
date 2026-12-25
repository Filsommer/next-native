// The surface behind a box (SPEC §10.2, decided in Style/NNNativeStyle.swift), the box's bottom subview, shaped by its
// corners: CSS `backdrop-filter` (NNBackdropView, below the CSS background, as on the web), or the native material the
// app asked for with `--native-material`: Liquid Glass (UIGlassEffect, iOS 26) tinted by the CSS background, or a
// system blur below the background. Glass on a pressable element (link, button, click handler) is interactive: it
// reacts to touches like system glass buttons. Reduce Transparency's opaque fill is painted as the background
// (NNBoxView.paintBackground).
//
// Glass is never faded with alpha (Apple: glass under a changing alpha does not render as glass). A glass box's CSS
// opacity goes to its content (always in a content host) and decorations, and the glass itself appears and disappears
// by animating its effect from and to nil, with the box's CSS transition (opacity, visibility) or keyframe animation
// timing; without one it switches at once, as the web would.

import UIKit

/// A CSS transition (or animation) the glass follows when it appears or disappears.
struct NNGlassTransition {
    var duration: Double
    var delay: Double = 0
    var timing: NNTimingFunction = .ease
}

extension NNBoxView {
    func applyMaterial(_ s: NNComputedStyle, old: NNComputedStyle?, _ matrix: NNColorMatrix) {
        let m = s.material
        if m.kind == .backdrop {
            glassEffect = nil
            let v = materialView as? NNBackdropView ?? {
                materialView?.removeFromSuperview()
                let v = NNBackdropView(effect: nil)
                insertSubview(v, at: 0)
                materialView = v
                pendingEffect = nil
                return v
            }()
            // color functions beyond a brightness ≤ 1: all of them, in order, on a snapshot (NNBackdropView)
            let filters = s[.backdropFilter].list ?? []
            let snapshot = filters.contains { f in
                guard let a = f.list, let name = a.first?.keyword, a.count > 1, let v = a[1].number, name != "blur",
                      !(name == "brightness" && v <= 1) else { return false }
                return NNColorMatrix(function: name, v)?.isIdentity == false
            }
            // (saturate(s ≥ 1) alone over a blur: the live material on a box the content moves under, NNBackdropView.wantsSnapshot)
            let saturates = snapshot && m.blurRadius > 0 && filters.allSatisfy { f in
                guard let a = f.list, let name = a.first?.keyword else { return true }
                return name == "blur" || name == "saturate" && (a.count < 2 || (a[1].number ?? 0) >= 1)
            }
            v.configure(radius: CGFloat(m.blurRadius), brightness: snapshot ? 1 : CGFloat(m.brightness),
                        colors: snapshot ? NNColorMatrix(filters: filters) : nil, colorsInMaterial: saturates)
            return
        }
        let interactive = m.isGlass && element?.isPressable == true
        guard let effect = Self.effect(m, matrix, interactive: interactive) else {
            materialView?.removeFromSuperview()
            materialView = nil
            pendingEffect = nil
            glassEffect = nil
            return
        }
        glassEffect = m.isGlass ? effect : nil
        if materialView == nil || materialView is NNBackdropView {
            // A glass effect given to an effect view before it has a size never renders once that view is on screen
            // (iOS 26.4): the effect is assigned at the view's first layout.
            materialView?.removeFromSuperview()
            let v = UIVisualEffectView()
            insertSubview(v, at: 0)
            materialView = v
            pendingEffect = effect
        } else if pendingEffect != nil {
            pendingEffect = effect
        } else if old?.material != m || old?[.colorFilter] != s[.colorFilter] || materialView?.isUserInteractionEnabled != interactive {
            // assigning restarts the effect's rendering (and an interactive press); hidden glass stays nil
            materialView?.effect = glassEffect == nil || glassShouldShow ? effect : nil
        }
        materialView?.isUserInteractionEnabled = interactive // touches reach the glass, then bubble to the document
        materialView?.clipsToBounds = !m.isGlass // glass draws its own edge; a blur is cut to the corners
    }

    func layoutMaterial(_ b: CGRect, _ radii: [CGSize]) {
        guard let v = materialView else { return }
        v.frame = b
        // iOS 27.1 (the iPhone Duo unfolding live): a glass effect view kept its layer at
        // the size before the fold while its frame said the new one, and setting the frame again did not reach the layer
        // either (Halo's range pill stayed 74 pt in a 122 pt segment until a cold launch). The layer is set itself then.
        let center = CGPoint(x: b.midX, y: b.midY)
        if v.layer.bounds.size != b.size || v.layer.position != center {
            v.layer.bounds = CGRect(origin: .zero, size: b.size)
            v.layer.position = center
        }
        if #available(iOS 26, *), !corners.isShaped { // shaped corners (corner-shape): the contour as a mask, as before iOS 26
            v.layer.mask = nil
            let r = radii.map { UICornerRadius.fixed(Double(min($0.width, $0.height))) } // circular only
            v.cornerConfiguration = .corners(topLeftRadius: r[0], topRightRadius: r[1], bottomLeftRadius: r[3], bottomRightRadius: r[2])
        } else {
            corners.round(v.layer, size: b.size)
        }
        if let e = pendingEffect, !b.isEmpty {
            v.effect = glassEffect == nil || glassShouldShow ? e : nil
            pendingEffect = nil
        }
    }

    private static func effect(_ m: NNMaterial, _ matrix: NNColorMatrix, interactive: Bool) -> UIVisualEffect? {
        switch m.kind {
        case .glass, .glassClear:
            guard #available(iOS 26, *) else { return nil } // decided only where the style environment has Liquid Glass
            let glass = UIGlassEffect(style: m.kind == .glass ? .regular : .clear)
            glass.tintColor = m.color.map(matrix.apply)?.uiColor
            glass.isInteractive = interactive
            return glass
        case .blur:
            // `--native-material: blur`: the system's own material (the thin ones for a small CSS radius)
            return UIBlurEffect(style: m.blurRadius == 0 ? .systemMaterial : m.blurRadius <= 16 ? .systemUltraThinMaterial : .systemThinMaterial)
        case .none, .solid, .backdrop:
            return nil
        }
    }

    // MARK: - Glass appearing and disappearing

    var isGlassBox: Bool { glassEffect != nil && materialView != nil }

    /// Visible (opacity above 0, not hidden, or hiding with a transition still running).
    var glassShouldShow: Bool { cssOpacity > 0.001 && (!isHidden || glassHiding) && !glassHiddenByAnimation }

    /// What a glass box's CSS opacity fades: its content and decoration layers (not the glass).
    var fadeLayers: [CALayer] {
        [contentHost?.layer, (self as? NNTextView)?.canvasLayer, shadowLayer, fillLayer, bleedLayer, gradientLayer, insetLayer, outlineLayer]
            .compactMap { $0 } + borderLayers
    }

    /// CSS opacity of a glass box (NNBoxAnimations.transition).
    func setGlassOpacity(_ alpha: CGFloat, transition t: NNGlassTransition?) {
        self.alpha = 1
        cssOpacity = alpha
        for l in fadeLayers {
            if let t, t.duration > 0, CGFloat(l.opacity) != alpha {
                let a = CABasicAnimation(keyPath: "opacity")
                a.fromValue = l.presentation()?.opacity ?? l.opacity
                a.duration = t.duration
                a.timingFunction = t.timing.controlPoints.map { CAMediaTimingFunction(controlPoints: $0.0, $0.1, $0.2, $0.3) }
                if t.delay > 0 { a.beginTime = CACurrentMediaTime() + t.delay; a.fillMode = .backwards }
                l.add(a, forKey: "nn-glass-fade")
            }
            l.opacity = Float(alpha)
        }
        updateGlassVisibility(t)
    }

    /// `visibility: hidden` (any box); a glass box with a transition dematerializes before it hides and materializes
    /// after it shows (CSS keeps a box visible until a visibility transition ends).
    func setHidden(_ hidden: Bool, transition t: NNGlassTransition?) {
        guard isGlassBox, let t, t.duration > 0, hidden != (isHidden && !glassHiding), let v = materialView else {
            glassHiding = false
            isHidden = hidden
            if isGlassBox { updateGlassVisibility(nil) }
            return
        }
        if hidden {
            glassHiding = true
            Self.animate(v, to: nil, t) { [weak self] in
                guard let self, glassHiding else { return }
                glassHiding = false
                isHidden = true
            }
        } else {
            glassHiding = false
            isHidden = false
            updateGlassVisibility(t)
        }
    }

    /// Shows or removes the glass as `glassShouldShow` says, animated with `t`.
    func updateGlassVisibility(_ t: NNGlassTransition?) {
        guard let v = materialView, let glass = glassEffect, pendingEffect == nil else { return }
        let want: UIVisualEffect? = glassShouldShow ? glass : nil
        guard (v.effect == nil) != (want == nil) else { return }
        Self.animate(v, to: want, t, completion: nil)
    }

    /// A keyframe animation of a glass box's opacity (NNBoxAnimations.layout): fading in from 0 materializes the glass
    /// over the animation, fading out to 0 (and staying there) dematerializes it.
    func glassFollow(_ anim: CAKeyframeAnimation) {
        guard let v = materialView, let glass = glassEffect, anim.repeatCount <= 1,
              let values = anim.values?.compactMap({ ($0 as? NSNumber)?.doubleValue }), let first = values.first, let last = values.last else { return }
        let delay = max(0, anim.beginTime - CACurrentMediaTime())
        let t = NNGlassTransition(duration: anim.duration, delay: delay, timing: .ease)
        if first < 0.01, last > 0.01 {
            glassHiddenByAnimation = false
            v.effect = nil
            Self.animate(v, to: glass, t, completion: nil)
        } else if last < 0.01, anim.fillMode == .forwards || anim.fillMode == .both {
            glassHiddenByAnimation = true
            Self.animate(v, to: nil, t, completion: nil)
        }
    }

    private static func animate(_ v: UIVisualEffectView, to effect: UIVisualEffect?, _ t: NNGlassTransition?, completion: (() -> Void)?) {
        guard let t, t.duration > 0 else {
            v.effect = effect
            completion?()
            return
        }
        let cp = t.timing.controlPoints ?? (0.25, 0.1, 0.25, 1)
        let a = UIViewPropertyAnimator(duration: t.duration, controlPoint1: CGPoint(x: CGFloat(cp.0), y: CGFloat(cp.1)),
                                       controlPoint2: CGPoint(x: CGFloat(cp.2), y: CGFloat(cp.3))) { v.effect = effect }
        if let completion { a.addCompletion { _ in completion() } }
        a.startAnimation(afterDelay: t.delay)
    }
}

extension NNElement {
    /// Links, buttons and elements with a click handler (their glass is interactive).
    var isPressable: Bool {
        (tag == "a" && href != nil) || tag == "button" || props["role"]?.string == "button"
            || props["$events"]?.array?.contains(.string("onClick")) == true
    }
}

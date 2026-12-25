// Slider.Control of the Base UI shim (src/runtime/shims/base-ui/slider.js): an element with `$nnSlider` {min, max,
// step, values, orientation, disabled, thumbAlignment, minSteps}. A pan (along the slider's axis, so the page still
// scrolls the other way) and a tap move the nearest thumb; the thumbs ($nnPart "slider-thumb", in document order) and
// the indicator ("slider-indicator", between the first thumb or the track's start and the last thumb) are placed after
// every layout, in the same frame as the finger, without waiting for JS. Changes are dispatched as `valueChange
// {value, index}` while dragging and `valueCommitted {value}` when the finger lifts, each as a task right after the
// gesture callback (NNEventLoop), still in the finger's frame.

import UIKit

final class NNSlider: NSObject, UIGestureRecognizerDelegate {
    private struct Config {
        var min = 0.0, max = 100.0, step = 1.0, values: [Double] = [0], vertical = false, disabled = false, edge = false, minSteps = 0.0
        /// A horizontal slider in right-to-left text runs from the right (Base UI under a DirectionProvider; the control's
        /// computed `direction` here). Kotlin twin: dom/NNSliders.
        var rtl = false
    }

    private weak var element: NNElement?
    private weak var document: NNDocument?
    private weak var view: UIView?
    private let pan = UIPanGestureRecognizer()
    private let tap = UITapGestureRecognizer()
    private var config = Config()
    /// The values while a finger moves the slider (JS's arrive a moment later).
    private var dragging: [Double]?
    private var active = 0
    private weak var activeThumb: NNElement?
    /// `--native-look: platform` (Style/NNNativeLook): the UISlider drawn over the control (its CSS parts are not drawn);
    /// it takes no touches: this pan and tap still move the value, mapped on the UISlider's thumb travel.
    private var platform: UISlider?

    init(element: NNElement, document: NNDocument) {
        self.element = element
        self.document = document
        super.init()
        pan.addTarget(self, action: #selector(panned(_:)))
        tap.addTarget(self, action: #selector(tapped(_:)))
        pan.delegate = self
        tap.delegate = self
        configure()
    }

    func configure() {
        guard let o = element?.props["$nnSlider"]?.object else { return }
        var c = Config()
        c.min = o["min"]?.number ?? 0
        c.max = Swift.max(o["max"]?.number ?? 100, c.min)
        c.step = Swift.max(o["step"]?.number ?? 1, 1e-9)
        c.values = (o["values"]?.array ?? []).compactMap(\.number)
        if c.values.isEmpty { c.values = [c.min] }
        c.vertical = o["orientation"]?.string == "vertical"
        c.disabled = o["disabled"]?.bool == true
        c.edge = o["thumbAlignment"]?.string == "edge"
        c.minSteps = o["minSteps"]?.number ?? 0
        c.rtl = !c.vertical && element?.style?[.direction].keyword == "rtl"
        config = c
    }

    func detach() {
        view?.removeGestureRecognizer(pan)
        view?.removeGestureRecognizer(tap)
        platform?.removeFromSuperview()
        platform = nil
    }

    /// The platform look's UISlider, made, updated or removed after a layout.
    private func updatePlatform(_ el: NNElement, _ control: UIView, _ values: [Double]) {
        guard el.platformLook == .slider else { platform?.removeFromSuperview(); platform = nil; return }
        let s = platform ?? UISlider()
        if platform == nil {
            platform = s
            s.isUserInteractionEnabled = false
            s.isAccessibilityElement = false
            s.accessibilityElementsHidden = true // the thumb element is the accessibility element (role slider)
            s.layer.zPosition = 1e5
        }
        if s.superview !== control { control.addSubview(s) }
        s.frame = control.bounds
        s.semanticContentAttribute = config.rtl ? .forceRightToLeft : .unspecified
        s.isEnabled = !config.disabled
        s.minimumTrackTintColor = el.style?[.accentColor].color.map { el.style!.colorMatrix.apply($0).uiColor }
        s.value = Float(fraction(values.first ?? config.min))
    }

    /// The platform slider's thumb centre at fraction 0 and 1 (control coordinates), as UIKit places it.
    private func platformTravel(_ s: UISlider) -> (CGFloat, CGFloat) {
        let track = s.trackRect(forBounds: s.bounds)
        let a = s.thumbRect(forBounds: s.bounds, trackRect: track, value: 0).midX, b = s.thumbRect(forBounds: s.bounds, trackRect: track, value: 1).midX
        return config.rtl ? (s.frame.minX + s.bounds.width - a, s.frame.minX + s.bounds.width - b) : (s.frame.minX + a, s.frame.minX + b)
    }

    // MARK: - Geometry

    /// After layout: the gestures on the control's view, thumbs and indicator where the values put them.
    func place() {
        guard let el = element, let control = el.boxView, control.bounds.width > 0 else { return }
        config.rtl = !config.vertical && el.style?[.direction].keyword == "rtl" // resolved by now (not at configure)
        if view !== control {
            detach()
            control.addGestureRecognizer(pan)
            control.addGestureRecognizer(tap)
            view = control
        }
        let values = dragging ?? config.values
        updatePlatform(el, control, values)
        let thumbs = parts("slider-thumb", in: el).compactMap(\.boxView)
        // UI SDK and Radix with an explicit origin fill by track percentage, even with inset thumbs.
        let range = parts("slider-indicator", in: el).first
        let origin = range?.props["$nnOrigin"]?.number
        var centers: [CGPoint] = []
        for (i, thumb) in thumbs.enumerated() {
            let v = values[Swift.min(i, values.count - 1)]
            let c = center(for: v, thumb: thumb, in: control)
            centers.append(origin == nil ? c : center(for: v, thumb: nil, in: control))
            if let superview = thumb.superview { thumb.center = superview.convert(c, from: control) }
        }
        guard let indicator = range?.boxView, let host = indicator.superview, let end = centers.last else { return }
        let start = centers.count > 1 ? centers[0] : center(for: origin ?? config.min, thumb: nil, in: control)
        let a = host.convert(start, from: control), b = host.convert(end, from: control)
        // across the axis the indicator keeps its CSS box (`h-full`): its host may be a clipping track's inner view
        // (`overflow-hidden`), whose frame UIKit sets only in the next layoutSubviews (zero-sized when it was just made)
        let thickness = config.vertical ? indicator.bounds.width : indicator.bounds.height
        let cross = thickness > 0 ? (config.vertical ? indicator.center.x : indicator.center.y) : (config.vertical ? host.bounds.midX : host.bounds.midY)
        indicator.bounds.size = config.vertical ? CGSize(width: thickness > 0 ? thickness : host.bounds.width, height: abs(a.y - b.y))
            : CGSize(width: abs(b.x - a.x), height: thickness > 0 ? thickness : host.bounds.height)
        indicator.center = config.vertical ? CGPoint(x: cross, y: (a.y + b.y) / 2) : CGPoint(x: (a.x + b.x) / 2, y: cross)
    }

    private func length(_ control: UIView) -> CGFloat { config.vertical ? control.bounds.height : control.bounds.width }

    private func thumbSize(_ thumb: UIView?) -> CGFloat {
        guard config.edge, let thumb else { return 0 }
        return config.vertical ? thumb.bounds.height : thumb.bounds.width
    }

    private func fraction(_ v: Double) -> CGFloat {
        config.max > config.min ? CGFloat(Swift.min(Swift.max((v - config.min) / (config.max - config.min), 0), 1)) : 0
    }

    /// Thumb center in control coordinates (`edge`: the thumb stays inside the control).
    private func center(for v: Double, thumb: UIView?, in control: UIView) -> CGPoint {
        let size = thumbSize(thumb)
        let along = size / 2 + fraction(v) * (length(control) - size)
        return config.vertical ? CGPoint(x: control.bounds.midX, y: control.bounds.height - along)
            : CGPoint(x: config.rtl ? control.bounds.width - along : along, y: control.bounds.midY)
    }

    private func value(at p: CGPoint, in control: UIView) -> Double {
        let size = thumbSize(element.flatMap { parts("slider-thumb", in: $0).first?.boxView })
        let pos = config.vertical ? control.bounds.height - p.y : config.rtl ? control.bounds.width - p.x : p.x
        var f = Double(Swift.min(Swift.max((pos - size / 2) / Swift.max(1, length(control) - size), 0), 1))
        if let s = platform, s.superview === control { // the platform look: where UIKit's thumb would be under the finger
            let (a, b) = platformTravel(s)
            f = Double(Swift.min(Swift.max((p.x - a) / (abs(b - a) < 1 ? 1 : b - a), 0), 1))
        }
        let raw = config.min + f * (config.max - config.min)
        let stepped = config.min + ((raw - config.min) / config.step).rounded() * config.step
        return (Swift.min(Swift.max(stepped, config.min), config.max) * 1e6).rounded() / 1e6
    }

    private func parts(_ name: String, in el: NNElement) -> [NNElement] {
        var out: [NNElement] = []
        func walk(_ e: NNElement) {
            for c in e.children where !c.isText {
                if c.props["$nnPart"]?.string == name { out.append(c) } else { walk(c) }
            }
        }
        walk(el)
        return out
    }

    // MARK: - Gestures

    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard !config.disabled else { return false }
        guard g === pan else { return true }
        let v = pan.velocity(in: view)
        return config.vertical ? abs(v.y) > abs(v.x) : abs(v.x) > abs(v.y)
    }

    @objc private func panned(_ g: UIPanGestureRecognizer) {
        guard let control = view else { return }
        let p = g.location(in: control)
        let state = g.state
        // UIKit cancels the original press when the pan wins. Keep :active
        // on the thumb and move it in the same task as the valueChange handler.
        NNEventLoop.afterEvent { [weak self, weak control] in
            guard let self, let control, view === control else { return }
            if state == .began {
                begin(at: p, in: control)
                if let element {
                    let thumbs = parts("slider-thumb", in: element)
                    if thumbs.indices.contains(active) {
                        activeThumb = thumbs[active]
                        document?.setState(.active, true, of: thumbs[active])
                    }
                }
            }
            move(to: p, in: control)
            if state == .ended || state == .cancelled || state == .failed {
                if let activeThumb { document?.setState(.active, false, of: activeThumb) }
                activeThumb = nil
                commit()
            }
        }
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        guard let control = view else { return }
        let p = g.location(in: control)
        begin(at: p, in: control)
        move(to: p, in: control)
        commit()
    }

    /// Automation (`slide`): a finger put down and lifted at `fraction` of the slider's length.
    func simulate(toFraction fraction: CGFloat) {
        guard let control = view else { return }
        let f = min(max(fraction, 0), 1)
        let p = config.vertical ? CGPoint(x: control.bounds.midX, y: control.bounds.height * (1 - f)) : CGPoint(x: control.bounds.width * f, y: control.bounds.midY)
        begin(at: p, in: control)
        move(to: p, in: control)
        commit()
    }

    private func begin(at p: CGPoint, in control: UIView) {
        let values = config.values
        dragging = values
        let target = value(at: p, in: control)
        active = values.indices.min { abs(values[$0] - target) < abs(values[$1] - target) } ?? 0
        // two thumbs on the same value: move the one the finger goes towards
        if values.count > 1, active + 1 < values.count, values[active + 1] == values[active], target > values[active] { active += 1 }
    }

    private func move(to p: CGPoint, in control: UIView) {
        guard var values = dragging, values.indices.contains(active) else { return }
        let gap = config.minSteps * config.step
        let lo = active > 0 ? values[active - 1] + gap : config.min
        let hi = active < values.count - 1 ? values[active + 1] - gap : config.max
        let v = Swift.min(Swift.max(value(at: p, in: control), lo), hi)
        guard v != values[active] else { return }
        values[active] = v
        dragging = values
        place()
        dispatch("valueChange", ["value": values, "index": active])
    }

    private func commit() {
        guard let values = dragging else { return }
        dispatch("valueCommitted", ["value": values])
        dragging = nil
        place()
    }

    /// After UIKit's gesture callback, in order: an onValueCommitted may open alert() (DOM/NNEventLoop.swift).
    private func dispatch(_ event: String, _ payload: [String: Any]) {
        NNEventLoop.asTask { [weak self] in
            guard let self, let el = element, let document else { return }
            _ = document.delegate?.document(document, dispatch: event, to: el, payload: payload)
        }
    }
}

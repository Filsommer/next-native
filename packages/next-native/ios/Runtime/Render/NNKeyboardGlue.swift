// With `interactive-widget=resizes-content` the keyboard's notification lays the page out for the end and UIKit animates
// every layer that moved on the keyboard's curve (NNScreenController.keyboardWillChange). The cut's edge then travels
// the viewport's distance (an iPhone 17 Pro: 294 pt) in the time the keyboard travels its own (327 pt, from the screen's
// bottom: the home indicator's strip first), so the composer led an opening keyboard by up to 28 pt and trailed a closing
// one by up to 30 pt, as every UIKit composer on the keyboard layout guide does (
// §3). Glued instead: the edge stays while the keyboard is below it, then rides the keyboard's top,
// edge(t) = min(viewport bottom, k(t)). Each animation UIKit added in the block is replaced by a keyframe animation of the
// same values along that edge's fraction, sampled from the animation's own curve (a spring or a cubic Bézier: the
// keyboard's), so the render server still runs it (no per-frame work on main). chat-keyboard-polish.

import UIKit

@MainActor
enum NNKeyboardGlue {
    struct Key: Hashable { let layer: ObjectIdentifier; let key: String }

    /// The animation keys of `root`'s layer tree (before the keyboard's block).
    static func keys(_ root: CALayer) -> Set<Key> {
        var out = Set<Key>()
        walk(root) { l in for k in l.animationKeys() ?? [] { out.insert(Key(layer: ObjectIdentifier(l), key: k)) } }
        return out
    }

    /// The fraction (0…1) of the cut's move when the keyboard is at `p` (0…1) of its own: its top `k0 → k1`, the cut's
    /// edge `e0 → e1` (window y), the layout viewport's bottom `bottom`.
    nonisolated static func fraction(_ p: Double, k0: CGFloat, k1: CGFloat, e0: CGFloat, e1: CGFloat, bottom: CGFloat) -> Double {
        guard abs(e1 - e0) > 0.25 else { return p }
        let k = Double(k0) + Double(k1 - k0) * p
        return min(1, max(0, (min(Double(bottom), k) - Double(e0)) / Double(e1 - e0)))
    }

    /// The fraction of an edge's own travel `d` at fraction `f` of the cut's travel `total`. With env(safe-area-inset-bottom)
    /// gone under the keyboard (`slack` pt of it: NNStyleEnv.covered), what stood above it travels that much less than the
    /// cut: it waits until the keyboard has used the difference up (a closing one: rests that much earlier) and keeps its
    /// final gap to the keyboard in between, instead of closing or opening it over the whole ride. `panned`: the page pans
    /// with the keyboard (NNKeyboard.reveal) and the strip's change to the layout goes first (closing: last), so that what
    /// stood above it stays still until the keyboard is there.
    nonisolated static func own(_ f: Double, _ d: Double, total: Double, slack: Double, opening: Bool, panned: Bool = false) -> Double {
        let d = abs(d), short = total - d
        if panned, d > 0.25, d <= slack + 0.25 { return opening ? min(1, f * total / d) : max(0, 1 - (1 - f) * total / d) }
        guard d > 0.25, short > 0.25, short <= slack + 0.25 else { return f }
        return opening ? max(0, (f * total - short) / d) : min(1, f * total / d)
    }

    /// Replaces every animation added under `root` since `before` (except under `skip`) by its glued keyframe twin;
    /// returns how many.
    @discardableResult
    static func retime(_ root: CALayer, skip: CALayer?, before: Set<Key>, k0: CGFloat, k1: CGFloat, e0: CGFloat, e1: CGFloat, bottom: CGFloat, slack: CGFloat = 0,
                       panned: Bool = false) -> Int {
        guard abs(e1 - e0) > 0.25, !panned || slack > 0.25 else { return 0 }
        var n = 0
        walk(root, skip: skip) { layer in
            // the layer's top and bottom edges (its position and height together), each on its own share of the ride; a
            // sticky box has two animations of its position (its layout's and its shift's), which add up
            func change(_ path: String) -> Double {
                var sum = 0.0
                for key in layer.animationKeys() ?? [] where slack > 0 && !before.contains(Key(layer: ObjectIdentifier(layer), key: key)) {
                    guard let a = layer.animation(forKey: key) as? CABasicAnimation, a.keyPath == path, a.isAdditive, let v = a.fromValue as? NSValue else { continue }
                    sum += Double(path == "bounds.size" ? v.cgSizeValue.height : v.cgPointValue.y)
                }
                return sum
            }
            let dy = change("position"), dh = change("bounds.size"), scroll = change("bounds.origin")
            let anchor = Double(layer.anchorPoint.y), top = dy - anchor * dh, low = dy + (1 - anchor) * dh
            func own(_ f: Double, _ d: Double) -> Double { Self.own(f, d, total: Double(abs(e1 - e0)), slack: Double(slack), opening: e1 < e0, panned: panned) }
            func share(_ f: Double, _ path: String) -> Double {
                switch path {
                case "position" where abs(dy) > 0.25: return ((1 - anchor) * top * own(f, top) + anchor * low * own(f, low)) / dy
                case "bounds.size" where abs(dh) > 0.25: return (low * own(f, low) - top * own(f, top)) / dh
                case "bounds.origin": return own(f, scroll)
                default: return f
                }
            }
            for key in layer.animationKeys() ?? [] where !before.contains(Key(layer: ObjectIdentifier(layer), key: key)) {
                guard let a = layer.animation(forKey: key) as? CABasicAnimation, let path = a.keyPath, a.duration > 0,
                      let from = a.fromValue ?? (a.isAdditive ? nil : layer.presentation()?.value(forKeyPath: path)),
                      let to = a.toValue ?? (a.isAdditive ? zero(like: from) : layer.value(forKeyPath: path)) else { continue }
                let curve = progress(a)
                let steps = max(2, Int((a.duration * 120).rounded(.up)))
                var values: [Any] = [], times: [NSNumber] = []
                for i in 0...steps {
                    let u = Double(i) / Double(steps)
                    // the last keyframe is the end itself: a spring's closed form at its duration is not exactly 1 (UIKit's
                    // settling time), and the layer would sit off its place until the animation is removed
                    let g = i == steps ? 1 : share(panned ? curve(u) : fraction(curve(u), k0: k0, k1: k1, e0: e0, e1: e1, bottom: bottom), path)
                    guard let v = lerp(from, to, g) else { values = []; break }
                    values.append(v); times.append(NSNumber(value: u))
                }
                guard !values.isEmpty else { continue }
                let kf = CAKeyframeAnimation(keyPath: path)
                kf.values = values; kf.keyTimes = times; kf.calculationMode = .linear
                kf.duration = a.duration; kf.beginTime = a.beginTime; kf.timeOffset = a.timeOffset; kf.speed = a.speed
                kf.fillMode = a.fillMode; kf.isAdditive = a.isAdditive; kf.isRemovedOnCompletion = a.isRemovedOnCompletion
                kf.delegate = a.delegate // (UIKit's completion bookkeeping)
                layer.removeAnimation(forKey: key)
                layer.add(kf, forKey: key)
                n += 1
            }
        }
        return n
    }

    /// The animation's progress (0…1, overshoot kept) at `u` (0…1) of its duration: a spring's solution (mass,
    /// stiffness, damping, initial velocity; in seconds) or the timing function's cubic Bézier (none: linear).
    nonisolated static func progress(_ a: CABasicAnimation) -> (Double) -> Double {
        let d = a.duration
        if let s = a as? CASpringAnimation {
            let m = Double(s.mass), k = Double(s.stiffness), c = Double(s.damping), v0 = Double(s.initialVelocity)
            guard m > 0, k > 0 else { return { $0 } }
            let w0 = (k / m).squareRoot(), z = c / (2 * (k * m).squareRoot())
            if z < 0.999 {
                let wd = w0 * (1 - z * z).squareRoot(), b = (z * w0 - v0) / wd
                return { u in let t = u * d; return 1 - exp(-z * w0 * t) * (cos(wd * t) + b * sin(wd * t)) }
            }
            if z <= 1.001 { return { u in let t = u * d; return 1 - exp(-w0 * t) * (1 + (w0 - v0) * t) } }
            let q = (z * z - 1).squareRoot(), r1 = -w0 * (z - q), r2 = -w0 * (z + q), c1 = (-v0 - r2) / (r1 - r2)
            return { u in let t = u * d; return 1 - (c1 * exp(r1 * t) + (1 - c1) * exp(r2 * t)) }
        }
        guard let f = a.timingFunction else { return { $0 } }
        var p1: [Float] = [0, 0], p2: [Float] = [0, 0]
        f.getControlPoint(at: 1, values: &p1); f.getControlPoint(at: 2, values: &p2)
        let (x1, y1, x2, y2) = (Double(p1[0]), Double(p1[1]), Double(p2[0]), Double(p2[1]))
        func bez(_ s: Double, _ a1: Double, _ a2: Double) -> Double { 3 * (1 - s) * (1 - s) * s * a1 + 3 * (1 - s) * s * s * a2 + s * s * s }
        return { u in
            var lo = 0.0, hi = 1.0
            for _ in 0..<40 { let mid = (lo + hi) / 2; if bez(mid, x1, x2) < u { lo = mid } else { hi = mid } }
            return bez((lo + hi) / 2, y1, y2)
        }
    }

    private static func walk(_ l: CALayer, skip: CALayer? = nil, _ body: (CALayer) -> Void) {
        if l === skip { return }
        body(l)
        for s in l.sublayers ?? [] { walk(s, skip: skip, body) }
    }

    nonisolated static func lerp(_ a: Any, _ b: Any, _ g: Double) -> Any? {
        let t = CGFloat(g)
        func mix(_ x: CGFloat, _ y: CGFloat) -> CGFloat { x + (y - x) * t }
        if let x = a as? NSNumber, let y = b as? NSNumber { return NSNumber(value: x.doubleValue + (y.doubleValue - x.doubleValue) * g) }
        guard let x = a as? NSValue, let y = b as? NSValue else { return nil }
        switch String(cString: x.objCType) {
        case String(cString: NSValue(cgPoint: .zero).objCType):
            let p = x.cgPointValue, q = y.cgPointValue
            return NSValue(cgPoint: CGPoint(x: mix(p.x, q.x), y: mix(p.y, q.y)))
        case String(cString: NSValue(cgRect: .zero).objCType):
            let p = x.cgRectValue, q = y.cgRectValue
            return NSValue(cgRect: CGRect(x: mix(p.minX, q.minX), y: mix(p.minY, q.minY), width: mix(p.width, q.width), height: mix(p.height, q.height)))
        case String(cString: NSValue(cgSize: .zero).objCType):
            let p = x.cgSizeValue, q = y.cgSizeValue
            return NSValue(cgSize: CGSize(width: mix(p.width, q.width), height: mix(p.height, q.height)))
        default: return nil
        }
    }

    nonisolated static func zero(like v: Any) -> Any? {
        if let x = v as? NSValue {
            switch String(cString: x.objCType) {
            case String(cString: NSValue(cgPoint: .zero).objCType): return NSValue(cgPoint: .zero)
            case String(cString: NSValue(cgRect: .zero).objCType): return NSValue(cgRect: .zero)
            case String(cString: NSValue(cgSize: .zero).objCType): return NSValue(cgSize: .zero)
            default: break
            }
        }
        return v is NSNumber ? NSNumber(value: 0) : nil
    }
}

#if DEBUG
// Agent method `trace` (DEBUG): what an element's layer shows, frame by frame, to compare CSS animations with
// Chrome's. `{watch: {key: "<data-slot value>"}, tap?: {text|id}, ms?}` samples the
// presentation layers of the first element with each data-slot on every display-link frame for `ms` (default 900),
// starting before the optional tap, and lists the Core Animation animations each layer got (key path, duration,
// delay, fill, easing, first and last value).

import UIKit

@MainActor
final class NNAnimationTrace: NSObject {
    private let document: NNDocument
    private let watch: [String: String]
    private var link: CADisplayLink?
    private var start: CFTimeInterval = 0
    private var samples: [[String: Any]] = []
    private var animations: [String: [String: Any]] = [:]

    init(document: NNDocument, watch: [String: String]) {
        self.document = document
        self.watch = watch
    }

    func begin() {
        start = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
        frame(link)
    }

    func end() -> [String: Any] {
        link?.invalidate()
        link = nil
        return ["samples": samples, "animations": Array(animations.values).sorted { ($0["seenAt"] as? Double ?? 0) < ($1["seenAt"] as? Double ?? 0) }]
    }

    private func element(slot: String) -> NNElement? {
        if slot.hasSuffix("::backdrop") { // a top-layer element's backdrop: `<its data-slot>::backdrop`
            guard let el = element(slot: String(slot.dropLast(10))) else { return nil }
            return document.topLayer.entries.first { $0.element === el }?.backdrop
        }
        guard let root = document.root else { return nil }
        var stack = [root]
        while let el = stack.popLast() {
            if el.props["data-slot"]?.string == slot, el.boxView != nil { return el }
            stack.append(contentsOf: el.children.reversed())
        }
        return nil
    }

    @objc private func frame(_ link: CADisplayLink) {
        let t = ((CACurrentMediaTime() - start) * 10_000).rounded() / 10
        var row: [String: Any] = ["t": t]
        for (key, slot) in watch {
            // a layer not committed yet (no presentation layer) is not on screen
            guard let el = element(slot: slot), let view = el.boxView, view.window != nil, let layer = view.layer.presentation() else {
                row[key] = NSNull(); continue
            }
            let m = layer.transform
            let frame = view.convert(view.bounds, to: nil)
            let attrs = ["data-open", "data-closed", "data-starting-style", "data-ending-style", "data-side"].filter { el.styleAttribute($0) != nil }
                .map { a in el.styleAttribute(a).map { $0.isEmpty ? a : "\(a)=\($0)" } ?? a }
            // m: the 2D part of the transform around the layer's center (a, b, c, d, tx, ty); bg: the painted background
            let fill = view.fillLayer?.presentation()?.fillColor ?? layer.backgroundColor
            // vis: where the layer is drawn (its presentation, through its ancestors' animated transforms: Motion
            // layout animations), window points; rad: its presentation corner radius (its own coordinates)
            let root = view.window.map { $0.layer.presentation() ?? $0.layer }
            let vis = root.map { layer.convert(layer.bounds, to: $0) } ?? frame
            row[key] = ["o": round(Double(layer.opacity)), "scale": [round(Double(m.m11)), round(Double(m.m22))],
                        "tx": [round(Double(m.m41)), round(Double(m.m42))], "rect": [frame.minX, frame.minY, frame.width, frame.height].map { round(Double($0)) },
                        "m": [m.m11, m.m12, m.m21, m.m22, m.m41, m.m42].map { round(Double($0)) },
                        "size": [round(Double(view.bounds.width)), round(Double(view.bounds.height))],
                        "vis": [vis.minX, vis.minY, vis.width, vis.height].map { round(Double($0)) }, "rad": round(Double(layer.cornerRadius)),
                        "bg": fill.flatMap { UIColor(cgColor: $0).cgColor.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil)?.components }
                            .map { $0.map { round(Double($0)) } } ?? NSNull(),
                        "attrs": attrs.joined(separator: " ")]
            // (the background's fill layer runs its color transition)
            for l in [view.layer] + (view.fillLayer.map { [$0] } ?? []) { for k in l.animationKeys() ?? [] where k.hasPrefix("nn-") || k.hasPrefix("nnLayout") {
                guard let a = l.animation(forKey: k) else { continue }
                let id = "\(key):\(k):\(a.beginTime)"
                guard animations[id] == nil else { continue }
                var info: [String: Any] = ["part": key, "key": k, "seenAt": t, "duration": a.duration, "fill": a.fillMode.rawValue,
                                           "beginIn": a.beginTime == 0 ? 0 : round(a.beginTime - CACurrentMediaTime()),
                                           "begin": a.beginTime == 0 ? NSNull() : round((a.beginTime - start) * 1000),
                                           "removedOnCompletion": a.isRemovedOnCompletion]
                if let b = a as? CABasicAnimation {
                    info["from"] = describe(b.fromValue)
                    info["timing"] = b.timingFunction.map(controlPoints) ?? "linear"
                }
                if let k = a as? CAKeyframeAnimation, let values = k.values {
                    info["first"] = describe(values.first)
                    info["mid"] = describe(values[values.count / 2])
                    info["last"] = describe(values.last)
                    info["frames"] = values.count
                }
                animations[id] = info
            } }
        }
        samples.append(row)
    }

    private func round(_ v: Double) -> Double { (v * 10_000).rounded() / 10_000 }

    private func describe(_ v: Any?) -> Any {
        switch v {
        case let n as NSNumber: return round(n.doubleValue)
        case let value as NSValue where String(cString: value.objCType).contains("CATransform3D"):
            let m = value.caTransform3DValue
            return ["scale": [round(Double(m.m11)), round(Double(m.m22))], "tx": [round(Double(m.m41)), round(Double(m.m42))]]
        case .some(let other): return "\(other)"
        case .none: return NSNull()
        }
    }

    private func controlPoints(_ f: CAMediaTimingFunction) -> [Double] {
        var out: [Double] = []
        for i in 1...2 {
            var p: [Float] = [0, 0]
            f.getControlPoint(at: i, values: &p)
            out += p.map { round(Double($0)) }
        }
        return out
    }
}
#endif

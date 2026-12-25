#if DEBUG
// Frame timing and the Highlight's outline lag while the page moves (agents: `outline {probe: true}` starts it,
// `{probe: false}` stops it; its numbers are the result's `probe`). After each
// Core Animation commit (what that frame shows): how far each drawn outline is from its element, and whether the main
// thread made the frame's deadline. iOS 18+ (UIUpdateLink); nothing runs unless an agent starts it.

import UIKit

@MainActor
final class NNFrameProbe: NSObject {
    static let shared = NNFrameProbe()
    private var link: AnyObject?
    private var last: TimeInterval = 0
    private var lastSum: CGFloat = 0
    private(set) var stats: [String: Double] = [:]

    func set(_ on: Bool) {
        if #available(iOS 18, *) { (link as? UIUpdateLink)?.isEnabled = false }
        link = nil
        guard on, #available(iOS 18, *), let window = NNAppShell.router?.view.window, let scene = window.windowScene else { return }
        stats = ["updates": 0, "late": 0, "gaps": 0, "moving": 0, "lagFrames": 0, "missingFrames": 0, "lagMax": 0, "fps": Double(window.screen.maximumFramesPerSecond)]
        last = 0
        let l = UIUpdateLink(windowScene: scene)
        l.addAction(to: .afterCATransactionCommit, target: self, selector: #selector(committed(_:_:)))
        let fps = Float(window.screen.maximumFramesPerSecond)
        l.preferredFrameRateRange = CAFrameRateRange(minimum: fps, maximum: fps, preferred: fps)
        l.requiresContinuousUpdates = true
        l.isEnabled = true
        link = l
    }

    @available(iOS 18, *)
    @objc private func committed(_ link: UIUpdateLink, _ info: UIUpdateInfo) {
        let start = CACurrentMediaTime()
        defer { note("probe", since: start) }
        stats["updates", default: 0] += 1
        if CACurrentMediaTime() > info.completionDeadlineTime { stats["late", default: 0] += 1 }
        if last > 0, info.modelTime - last > 1.5 / (stats["fps"] ?? 60) { stats["gaps", default: 0] += 1 }
        last = info.modelTime
        // every outline against its element's frame now (the probe's own walk: the same in every build measured)
        var clips: [ObjectIdentifier: CGRect] = [:], lag: CGFloat = 0, sum: CGFloat = 0
        var missing = false
        let screen = NNAppShell.router?.view.window?.bounds ?? .null
        for m in NNHighlight.shared.marks {
            guard let v = m.element.boxView else { continue }
            let f = v.convert(v.bounds, to: nil).intersection(Self.clip(v, &clips))
            guard !f.isNull, !f.isEmpty, f.intersects(screen) else { continue }
            sum += f.minY + f.minX
            // an element on screen without its outline
            if m.frame.isNull { missing = true; continue }
            lag = max(lag, abs(f.minX - m.frame.minX), abs(f.minY - m.frame.minY), abs(f.maxX - m.frame.maxX), abs(f.maxY - m.frame.maxY))
        }
        if missing { stats["missingFrames", default: 0] += 1 }
        stats["marks"] = Double(NNHighlight.shared.marks.count)
        if sum != lastSum { stats["moving", default: 0] += 1 }
        lastSum = sum
        if lag > 0.5 { stats["lagFrames", default: 0] += 1 }
        stats["lagMax"] = max(stats["lagMax"] ?? 0, (Double(lag) * 10).rounded() / 10)
    }

    /// Main-thread time of a step (`place`, `refresh`, the probe's own walk) since `start`, while the probe runs:
    /// `<key>Ms` (total), `<key>MaxMs`, `<key>N`.
    func note(_ key: String, since start: TimeInterval) {
        guard link != nil else { return }
        let ms = (CACurrentMediaTime() - start) * 1000
        stats[key + "Ms", default: 0] += ms
        stats[key + "MaxMs"] = max(stats[key + "MaxMs"] ?? 0, ms)
        stats[key + "N", default: 0] += 1
    }

    /// The part of the window `view` may draw in (window points): its ancestors' clips; null when it or one is hidden.
    static func clip(_ view: UIView, _ memo: inout [ObjectIdentifier: CGRect]) -> CGRect {
        if let r = memo[ObjectIdentifier(view)] { return r }
        var r: CGRect
        if view is UIWindow { r = view.isHidden ? .null : view.bounds }
        else if view.isHidden || view.alpha < 0.01 || view.window == nil { r = .null }
        else if let s = view.superview {
            let up = clip(s, &memo)
            r = up.isNull ? .null : (view.clipsToBounds || view is UIScrollView ? up.intersection(view.convert(view.bounds, to: nil)) : up)
        } else { r = .null } // not in a window
        memo[ObjectIdentifier(view)] = r
        return r
    }
}
#endif

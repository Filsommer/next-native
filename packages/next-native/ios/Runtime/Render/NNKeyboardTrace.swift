// Test builds only (DEBUG, or a release built with NN_TEST_HOOKS=1: build-direct.sh -DNN_TEST_HOOKS; a release app has
// the empty stub at the end, its marks compile to nothing): `-NNKeyboardTrace "composer,list"` (element ids or data-testids) appends one line per display
// frame to Documents/nn-kbtrace.txt, what is drawn that frame (presentation layers, window pt):
//   f <ms> kb=<keyboard's top> guide=<keyboard layout guide's top> c=<composer's bottom> n=<newest element's bottom
//   in the list> lt=<list's top> busy=<main thread busy ms since the previous frame> cpu=<its CPU ms>
// and an `m <ms> <what>` line where the runtime marks a keyboard step (NNScreenController). The keyboard's top is its
// placeholder's in this process (UIKeyboardItemContainerView in UITextEffectsWindow, found by its private class name:
// trace only), which UIKit moves with the remote keyboard; the guide is the UIKit reference a chat on
// keyboardLayoutGuide follows. chat-keyboard-polish: per-frame keyboard tracking without a screen recording.

import UIKit

#if DEBUG || NN_TEST_HOOKS

@MainActor
final class NNKeyboardTrace: NSObject {
    private static var shared: NNKeyboardTrace?
    static var on: Bool { shared != nil }

    private let router: NNRouter
    private let ids: [String]
    private var link: CADisplayLink?
    private var out: [String] = []
    private var busy: CFTimeInterval = 0, busySince: CFTimeInterval = 0
    private var cpuAt: UInt64 = 0
    private var observer: CFRunLoopObserver?
    private let start = CACurrentMediaTime()
    private var flushed = CACurrentMediaTime()
    private weak var keyboardHost: UIView?
    private var dumped = false
    static var lastWillAt: CFTimeInterval?
    /// keyboardWillChange: when the keyboard's animation was asked for.
    static func will() { lastWillAt = CACurrentMediaTime() }
    private var lastWill: CFTimeInterval? { Self.lastWillAt }
    private let file: URL? = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?.appendingPathComponent("nn-kbtrace.txt")

    static func startIfRequested(_ router: NNRouter) {
        guard shared == nil, let spec = UserDefaults.standard.string(forKey: "NNKeyboardTrace") else { return }
        shared = NNKeyboardTrace(router: router, ids: spec.split(separator: ",").map(String.init))
    }

    /// A keyboard step the runtime took (NNScreenController): `m <ms> <what>`.
    static func mark(_ what: @autoclosure () -> String) {
        guard let t = shared else { return }
        t.out.append(String(format: "m %.1f ", (CACurrentMediaTime() - t.start) * 1000) + what())
    }

    private init(router: NNRouter, ids: [String]) {
        self.router = router
        self.ids = ids
        super.init()
        if let file { try? Data().write(to: file) }
        let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.afterWaiting.rawValue | CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { _, activity in
            MainActor.assumeIsolated {
                guard let t = NNKeyboardTrace.shared else { return }
                let now = CACurrentMediaTime()
                if activity == .afterWaiting { t.busySince = now } else if t.busySince > 0 { t.busy += now - t.busySince; t.busySince = 0 }
            }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        self.observer = observer
    }

    @objc private func frame(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        var busyMs = busy
        if busySince > 0 { busyMs += now - busySince; busySince = now }
        busy = 0
        // main's CPU time since the previous frame (CLOCK_THREAD_CPUTIME_ID: load-proof, unlike busy)
        let cpu = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
        let cpuMs = cpuAt == 0 ? 0 : Double(cpu - cpuAt) / 1e6
        cpuAt = cpu
        guard let screen = router.top?.screen, let window = screen.view.window else { return }
        let found = ids.map { id in element(id, in: screen.document.root) }
        let composer = found.first.flatMap { $0?.boxView }
        let list = found.count > 1 ? found[1] : nil
        let newest = list.flatMap(newestView)
        let guide = screen.keyboardGuideTrackerView
        var line = String(format: "f %.1f", (link.timestamp - start) * 1000)
        line += " kb=" + fmt(keyboardTop(window))
        line += " guide=" + fmt(guide.map { y($0, at: \.maxY) })
        line += " c=" + fmt(composer.map { y($0, at: \.maxY) })
        line += " n=" + fmt(newest.map { y($0, at: \.maxY) })
        line += " lt=" + fmt(list?.boxView.map { y($0, at: \.minY) })
        line += String(format: " busy=%.2f cpu=%.2f", busyMs * 1000, cpuMs)
        out.append(line)
        if now - flushed > 0.5 { flush() }
    }

    private func fmt(_ v: CGFloat?) -> String { v.map { String(format: "%.1f", $0) } ?? "-" }

    private func flush() {
        flushed = CACurrentMediaTime()
        guard !out.isEmpty, let file, let h = try? FileHandle(forWritingTo: file) else { return }
        h.seekToEndOfFile()
        h.write(Data((out.joined(separator: "\n") + "\n").utf8))
        try? h.close()
        out.removeAll(keepingCapacity: true)
    }

    private func element(_ id: String, in root: NNElement?) -> NNElement? {
        var stack = root.map { [$0] } ?? []
        while let el = stack.popLast() {
            if el.props["id"]?.string == id || el.props["data-testid"]?.string == id { return el }
            stack.append(contentsOf: el.children.reversed())
        }
        return nil
    }

    /// The list's newest element with a view: its last element child's, down to the deepest.
    private func newestView(_ list: NNElement) -> UIView? {
        var best: UIView?
        var el = list
        while let last = el.children.last(where: { !$0.isText }) {
            if let v = last.boxView, v.bounds.height > 0 { best = v }
            el = last
        }
        return best
    }

    /// The keyboard as drawn in this process: its host view's top (screen = window coordinates), nil while none shows.
    private func keyboardTop(_ window: UIWindow) -> CGFloat? {
        if keyboardHost?.window == nil {
            keyboardHost = nil
            for scene in UIApplication.shared.connectedScenes {
                for w in (scene as? UIWindowScene)?.windows ?? [] where w !== window {
                    if let v = find(in: w, { NSStringFromClass(type(of: $0)) == "UIKeyboardItemContainerView" }) { keyboardHost = v; break }
                }
            }
        }
        if keyboardHost == nil, !dumped, let note = lastWill, CACurrentMediaTime() - note > 0.5 { // (once: what the keyboard's windows hold)
            dumped = true
            var lines: [String] = []
            func walk(_ v: UIView, _ depth: Int) {
                guard depth < 7 else { return }
                lines.append(String(repeating: " ", count: depth) + NSStringFromClass(type(of: v)) + " \(v.frame)")
                v.subviews.forEach { walk($0, depth + 1) }
            }
            for scene in UIApplication.shared.connectedScenes { for w in (scene as? UIWindowScene)?.windows ?? [] where w !== window { walk(w, 0) } }
            out.append("m 0 windows\n" + lines.joined(separator: "\n"))
        }
        guard let host = keyboardHost, !host.isHidden, host.bounds.height > 0 else { return nil }
        return y(host, at: \.minY)
    }

    private func find(in v: UIView, _ test: (UIView) -> Bool) -> UIView? {
        if test(v) { return v }
        for s in v.subviews { if let f = find(in: s, test) { return f } }
        return nil
    }

    /// A y of `view`'s bounds (minY / maxY) in its window, from the presentation layers (what is drawn now).
    private func y(_ view: UIView, at edge: KeyPath<CGRect, CGFloat>) -> CGFloat {
        let first = view.layer.presentation() ?? view.layer
        var y = first.bounds[keyPath: edge]
        var layer: CALayer? = view.layer
        let stop = view.window?.layer
        while let m = layer, m !== stop {
            let p = m.presentation() ?? m
            y = p.position.y + (y - p.bounds.origin.y - p.bounds.height * p.anchorPoint.y) + p.transform.m42
            layer = m.superlayer
        }
        return y
    }
}
#else
/// Release: no trace, no private class lookup; the runtime's marks are empty inline calls (the autoclosure never runs).
@MainActor
enum NNKeyboardTrace {
    @inline(__always) static func startIfRequested(_ router: NNRouter) {}
    @inline(__always) static func mark(_ what: @autoclosure () -> String) {}
    @inline(__always) static func will() {}
}
#endif

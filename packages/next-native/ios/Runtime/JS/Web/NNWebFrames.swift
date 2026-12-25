// requestAnimationFrame's clock: a CADisplayLink that runs only while JS has requested a frame (paused otherwise).
// Timestamps are in performance.now() ms (CACurrentMediaTime and CLOCK_UPTIME_RAW are the same clock). macOS (the
// JSC test harness) uses a 60 Hz timer instead.

import Foundation
#if canImport(UIKit)
import QuartzCore
#endif

final class NNWebFrames: NSObject {
    private let tick: (Double) -> Void
    private(set) var isRequested = false
    #if canImport(UIKit)
    private var link: CADisplayLink?
    #endif

    init(tick: @escaping (Double) -> Void) { self.tick = tick }

    #if NN_EXPERIMENTAL_JS_WORKER
    // Keep sampling the same display link while a frame waits for JS.
    // timing.js requests the next frame only after this callback starts.
    private var queued: NNQueuedFrame?
    func track(_ timestamp: Double) -> NNQueuedFrame {
        precondition(Thread.isMainThread)
        let frame = NNQueuedFrame(timestamp)
        queued = frame
        #if canImport(UIKit)
        link?.isPaused = false
        #endif
        return frame
    }

    func updateQueuedFrame(_ timestamp: Double) -> Bool {
        precondition(Thread.isMainThread)
        if queued?.update(timestamp) == true { return true }
        queued = nil
        return false
    }
    #endif

    /// Main thread: the next frame calls `tick` once.
    func request() {
        guard !isRequested else { return }
        isRequested = true
        #if canImport(UIKit)
        if let link { link.isPaused = false; return }
        let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
        #else
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 60) { [weak self] in
            self?.fire(Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1e6)
        }
        #endif
    }

    /// The display link retains its target: the host breaks the cycle when its context goes away.
    func invalidate() {
        #if NN_EXPERIMENTAL_JS_WORKER
        _ = queued?.take()
        queued = nil
        #endif
        #if canImport(UIKit)
        link?.invalidate()
        link = nil
        #endif
        isRequested = false
    }

    #if canImport(UIKit)
    @objc private func frame(_ link: CADisplayLink) {
        #if NN_EXPERIMENTAL_JS_WORKER
        if updateQueuedFrame(link.timestamp * 1000) { return }
        #endif
        link.isPaused = true
        fire(link.timestamp * 1000)
    }
    #endif

    private func fire(_ timestamp: Double) {
        guard isRequested else { return }
        isRequested = false
        tick(timestamp)
    }
}

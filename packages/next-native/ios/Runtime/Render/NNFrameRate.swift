// ProMotion: an iPhone's display runs at up to 120 Hz only while something on screen asks
// for it. UIKit's own scrolling and navigation transitions ask for a range that falls with their velocity: on an iPhone
// 17 Pro a fling of the Shop's Home averaged 90 frames per second and a push + pop 86, without a single late frame (a
// plain UIKit table: 90 too), while the Expo twin drew the same fling at 114 (React Native's display links run while
// its touches, timers and animations are active, and Expo's Info.plist lets them run at 120 Hz). While a finger moves
// a scroll view, while it glides, and while a navigation transition or a presentation runs, this display link asks
// Core Animation for the display's top rate, so every frame of the movement is drawn: the same fling at 117 fps, the
// push + pop at 114. It does nothing on its ticks and pauses on the first frame where nothing moves, so an idle screen
// requests no frames (and the display idles at 10 Hz).
// Needs Info.plist's CADisableMinimumFrameDurationOnPhone: without it the system holds the link to 60 Hz.
// `-NNFrameRateBoost NO` at launch turns it off (a measurement baseline).

import os
import UIKit
import UIKit.UIGestureRecognizerSubclass

@MainActor
final class NNFrameRate: NSObject {
    static let isEnabled = UIScreen.main.maximumFramesPerSecond > 60
        && (UserDefaults.standard.object(forKey: "NNFrameRateBoost") == nil || UserDefaults.standard.bool(forKey: "NNFrameRateBoost"))

    private static let shared = NNFrameRate()
    /// Scroll views being dragged or decelerating (weak: a page can go away mid-fling).
    private let scrolling = NSHashTable<UIScrollView>.weakObjects()
    /// Transitions and presentations running (their coordinators end them).
    private var transitions = 0
    /// Until when CSS animations and transitions run (`hold`).
    private var heldUntil: CFTimeInterval = 0
    private var link: CADisplayLink?
    /// Points of Interest interval "boost" while the link runs (proof in a trace or an XCTest signpost metric).
    private var boost: OSSignpostIntervalState?

    /// From a scroll view's `scrollViewDidScroll`: the top rate while the user drags it and while it glides.
    static func scrolled(_ scrollView: UIScrollView) {
        guard isEnabled, scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating else { return }
        shared.scrolling.add(scrollView)
        shared.run()
    }

    /// A recognizer for a scroll view that only observes: a finger that starts to move on it (2 pt) starts the top
    /// rate, so a drag starts at 120 Hz instead of switching rates in its first frames (the first `scrollViewDidScroll`
    /// comes ~10 pt later). Not on touch down: a tap gets no boost and a resting finger none until it moves (energy:
    /// −0.3 s of 120 Hz per resting drag). One experiment also showed more frames while a fling's finger moves (87 vs
    /// 77 fps), which did not replicate §R2.0.
    static func dragStart() -> UIGestureRecognizer { DragStart() }

    private final class DragStart: UIGestureRecognizer {
        private var start: CGPoint?

        init() {
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            guard NNFrameRate.isEnabled, start == nil, let touch = touches.first else { return }
            start = touch.location(in: nil)
        }

        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
            guard let start, let sv = view as? UIScrollView, let p = touches.first?.location(in: nil),
                  hypot(p.x - start.x, p.y - start.y) >= 2 else { return }
            NNFrameRate.shared.scrolling.add(sv) // isTracking from now until the finger lifts
            NNFrameRate.shared.run()
            state = .failed // never recognizes: touches, taps and the scroll view's own pan are untouched
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
        override func reset() { start = nil }

        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    }

    /// The top rate until a navigation transition or a presentation ends (interactive ones included).
    static func during(_ coordinator: UIViewControllerTransitionCoordinator?) {
        guard isEnabled, let coordinator, coordinator.isAnimated else { return }
        let queued = coordinator.animate(alongsideTransition: nil) { _ in
            shared.transitions -= 1
            shared.tick(nil)
        }
        guard queued else { return } // over already: its completion will not run
        shared.transitions += 1
        shared.run()
    }

    /// The top rate while an animation of our own runs (Navigation/NNSegmentTransition.swift: pushes, pops, back
    /// swipes inside the one screen); each `begin` is matched by one `end`.
    static func begin() {
        guard isEnabled else { return }
        shared.transitions += 1
        shared.run()
    }

    static func end() {
        guard isEnabled else { return }
        shared.transitions -= 1
        shared.tick(nil)
    }

    /// The top rate until `time` (CACurrentMediaTime): a CSS animation or transition running till then
    /// (DOM/NNAnimations.asksTopRate). A later time extends it; the link's own tick ends it.
    static func hold(until time: CFTimeInterval) {
        guard isEnabled, time > shared.heldUntil else { return }
        shared.heldUntil = time
        shared.run()
    }

    private func run() {
        let link = self.link ?? {
            let top = Float(UIScreen.main.maximumFramesPerSecond)
            let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
            l.preferredFrameRateRange = CAFrameRateRange(minimum: min(80, top), maximum: top, preferred: top)
            l.isPaused = true
            l.add(to: .main, forMode: .common)
            self.link = l
            return l
        }()
        guard link.isPaused else { return }
        link.isPaused = false
        boost = NNSignposts.poi.beginInterval("boost")
    }

    @objc private func tick(_ sender: CADisplayLink?) {
        for sv in scrolling.allObjects where !(sv.isTracking || sv.isDragging || sv.isDecelerating) { scrolling.remove(sv) }
        guard scrolling.allObjects.isEmpty, transitions <= 0, CACurrentMediaTime() >= heldUntil, let link, !link.isPaused else { return }
        link.isPaused = true
        if let boost { NNSignposts.poi.endInterval("boost", boost) }
        boost = nil
    }
}

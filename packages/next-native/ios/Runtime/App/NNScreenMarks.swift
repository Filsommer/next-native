// Per-screen bench marks (next-native.config.json `bench`, release builds too): `screens.<key>` objects in
// Documents/nn-bench.json beside NNBenchMarker's launch mark, with the fields and meaning of the Expo twin's probe
//, so one reader compares both apps:
//
//   "screens": {"category": {"startToReadyMs": 81.3, "samples": [92.0, 81.3], "startEpochMs": …, "readyEpochMs": …,
//                            "processStartToReadyMs": 5123.4}, …}
//
//   start  the tap that led to the navigation or the presentation (the last touch that ended on a document within a
//          second: UITouch.timestamp), else the router call;
//   ready  the first display-link tick after the screen's content is laid out, never waiting for images:
//            "content"  (default) its payload is shown from the bundle, a prefetch or the server, not a loading state;
//            "complete" no Suspense fallback is left either (lists rendered per request);
//            "islands"  its JavaScript islands are mounted too (lists rendered by a client component);
//          an overlay: the first frame of the presented sheet with its content.
//   home   the launch: process start → content ready (the launch probe's mark), as the Expo twin records it.
//
//   "bench": {"screens": {"/": "home", "/category/[slug]": {"key": "category", "ready": "complete"}, …},
//             "overlays": {"[data-slot=drawer-popup]": "cartSheet"}}
// Screens are route patterns of the route table; overlays match their popup part: `[attr=value]`, `[attr]`, `.class`,
// `#id` or a tag. `samples` keeps every mark of the process; the other fields describe the last one.

import Foundation
import QuartzCore
import UIKit
import UIKit.UIGestureRecognizerSubclass

#if !NN_STRIP_DIAGNOSTICS
@MainActor
enum NNScreenMarks {
    private static var config: NNBenchConfig?
    private static var routeTable: NNRouteTable?
    private static var screens: [String: [String: Any]] = [:]

    static func configure(_ bundle: NNBundle) {
        config = NNLaunch.bench ? bundle.manifest.bench : nil // bench launches only (they write nn-bench.json)
        routeTable = bundle.routeTable
        if config != nil { TouchUps.install() }
    }

    /// Every touch-up's own time (UITouch.timestamp), wherever it lands: the system tab bar's and navigation bar's too,
    /// which no document sees. The twins' probe starts a mark at the touch-up the same way (NNBenchMarker's observer).
    private final class TouchUps: UIGestureRecognizer {
        nonisolated(unsafe) static var installed = false
        static func install() {
            guard !installed else { return }
            installed = true
            let add = { (w: UIWindow) in
                if !(w.gestureRecognizers ?? []).contains(where: { $0 is TouchUps }) { w.addGestureRecognizer(TouchUps(target: nil, action: nil)) }
            }
            NotificationCenter.default.addObserver(forName: UIWindow.didBecomeKeyNotification, object: nil, queue: .main) { n in
                (n.object as? UIWindow).map(add)
            }
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).forEach(add)
        }
        override init(target: Any?, action: Selector?) {
            super.init(target: target, action: action)
            cancelsTouchesInView = false; delaysTouchesBegan = false; delaysTouchesEnded = false
        }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
            if let t = touches.first { NNOverlayTiming.lastTouchEnd = t.timestamp }
            state = .failed
        }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .failed }
        override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    }

    static var isEnabled: Bool { config != nil }

    /// The tap the navigation or presentation comes from (UITouch's clock is CACurrentMediaTime's), else now.
    private static func startTime() -> CFTimeInterval {
        let now = CACurrentMediaTime(), tap = NNOverlayTiming.lastTouchEnd
        return now - tap < 1 ? tap : now
    }

    // MARK: Pages

    /// A navigation to `route` (push or replace): its mark, when its route pattern has a key.
    static func start(_ route: String) -> PageMark? {
        guard let screens = config?.screens else { return nil }
        let pattern = routeTable?.match(route)?.page.page ?? NNRouteTable.split(route).path
        guard let screen = screens[pattern], screen.key != "home" || route == "/" else { return nil }
        return PageMark(key: screen.key, ready: screen.ready, start: startTime())
    }

    /// A tab seen before comes back (its parked content restored, nothing to load): its key's mark from the tap to the
    /// next frame, as the twins mark every visit (`home`, the launch route, keeps its launch mark only, as on Android).
    static func restored(_ route: String) {
        guard let screens = config?.screens else { return }
        let pattern = routeTable?.match(route)?.page.page ?? NNRouteTable.split(route).path
        guard let screen = screens[pattern], screen.key != "home" else { return }
        let start = startTime(), key = screen.key
        NNFirstFrame.after { NNScreenMarks.ready(key, since: start) }
    }

    /// The launch screen's content is on screen (the launch probe's frame): `home`, when the launch route has it.
    static func launched(_ route: String, contentMs: Double) {
        guard let rules = config?.screens, contentMs >= 0, let processStart = NNBenchMarker.processStartDate() else { return }
        let pattern = routeTable?.match(route)?.page.page ?? NNRouteTable.split(route).path
        guard let key = rules[pattern]?.key, key == "home", screens[key] == nil else { return }
        record(key, ms: contentMs, start: processStart, ready: processStart.addingTimeInterval(contentMs / 1000))
    }

    @MainActor final class PageMark {
        let key: String
        let ready: Set<String>
        let start: CFTimeInterval
        private var shown = false
        private var complete = false
        private var islands = false
        private var done = false

        init(key: String, ready: Set<String>, start: CFTimeInterval) {
            self.key = key
            self.ready = ready
            self.start = start
        }

        /// `complete`: the payload completes what the page shows (`NNPage.completes`: its own segment).
        func willShow(_ payload: NNRoutePayload, source: NNPage.Source, complete: Bool) {
            guard source != .loading else { return }
            shown = true
            self.complete = complete
        }

        /// The page laid out what it shows; `screen` tells whether it has islands still to mount.
        func didLayout(_ screen: NNScreenController?) {
            if ready.contains("islands"), screen.map({ $0.rendered.islands.isEmpty }) == true { islands = true }
            check()
        }

        func islandsMounted() {
            islands = true
            check()
        }

        private func check() {
            guard !done, shown, !ready.contains("complete") || complete, !ready.contains("islands") || islands else { return }
            done = true
            NNFirstFrame.after { [key, start] in NNScreenMarks.ready(key, since: start) }
        }
    }

    /// A screen's islands are mounted (NNIslandsRuntime): the mark of the page showing it, if it waits for them.
    static func islandsMounted(_ screen: NNScreenController) {
        guard let router = NNAppShell.router, router.screen === screen else { return }
        router.top?.screenMark?.islandsMounted()
    }

    // MARK: Overlays

    /// An overlay is presented: its key, when its popup matches a configured selector.
    static func overlayStart(_ o: NNOverlay) -> OverlayMark? {
        guard let overlays = config?.overlays, let popup = o.popup,
              let key = overlays.first(where: { matches(popup, $0.key) })?.value else { return nil }
        return OverlayMark(key: key, start: startTime())
    }

    @MainActor final class OverlayMark {
        let key: String
        let start: CFTimeInterval
        init(key: String, start: CFTimeInterval) { self.key = key; self.start = start }

        /// The presented view is in the window: the next frame is the first that shows its content.
        func appearing() {
            NNFirstFrame.after { [key, start] in NNScreenMarks.ready(key, since: start) }
        }
    }

    static func matches(_ el: NNElement, _ selector: String) -> Bool {
        let s = selector.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("["), s.hasSuffix("]") {
            let body = s.dropFirst().dropLast()
            let parts = body.split(separator: "=", maxSplits: 1).map { String($0).trimmingCharacters(in: CharacterSet(charactersIn: " \"'")) }
            guard let name = parts.first, let value = el.props[name] else { return false }
            if parts.count == 1 { return value != .null && value != .undefined }
            switch value {
            case .string(let v): return v == parts[1]
            case .number(let n): return String(format: "%g", n) == parts[1]
            case .bool(let b): return String(b) == parts[1]
            default: return false
            }
        }
        if s.hasPrefix(".") { return el.hasClass(String(s.dropFirst())) }
        if s.hasPrefix("#") { return el.props["id"]?.string == String(s.dropFirst()) }
        return el.tag == s
    }

    // MARK: Output

    private static func ready(_ key: String, since start: CFTimeInterval) {
        let now = CACurrentMediaTime()
        let ms = ((now - start) * 1000 * 10).rounded() / 10
        let wall = Date()
        record(key, ms: ms, start: wall.addingTimeInterval(-(now - start)), ready: wall)
    }

    /// Marks recorded so far (NNScreenTour waits for the next one).
    private(set) static var markCount = 0

    private static func record(_ key: String, ms: Double, start: Date, ready: Date) {
        markCount += 1
        NNBenchMarker.sample(mark: key, ms: ms)
        var samples = screens[key]?["samples"] as? [NSDecimalNumber] ?? []
        samples.append(decimal(ms))
        var entry: [String: Any] = [
            "startToReadyMs": decimal(ms),
            "samples": samples,
            "startEpochMs": (start.timeIntervalSince1970 * 1000).rounded(),
            "readyEpochMs": (ready.timeIntervalSince1970 * 1000).rounded(),
        ]
        if let processStart = NNBenchMarker.processStartDate() {
            entry["processStartToReadyMs"] = decimal(ready.timeIntervalSince(processStart) * 1000)
        }
        screens[key] = entry
        let snapshot = screens
        queue.async { write(snapshot) }
    }

    private static let queue = DispatchQueue(label: "dev.nextnative.screen-marks", qos: .utility)

    /// Merged into the launch probe's file under NNBenchMarker's lock (its own read-modify-write here raced the other
    /// writers: the C++ grid's keys, merged on main after the first frame, were lost on apps with bench screens).
    private nonisolated static func write(_ screens: [String: [String: Any]]) {
        NNBenchMarker.merge(["screens": screens])
    }

    private nonisolated static func decimal(_ ms: Double) -> NSDecimalNumber { NSDecimalNumber(string: String(format: "%.1f", ms)) }
}

/// `-NNScreenTour "/category/audio,tap:Filters,dismiss,/product/1,/product/1/reviews,back,back,back,tap:Cart,dismiss"`
/// (release builds too, with next-native.config.json `bench`): the Expo twin's `-NNShopTour` for next-native. After
/// launch, each step after the previous one's mark is ready (10 s at most) and 700 ms, as the twin's tour does:
///   /route      the router opens it (a programmatic navigation: the mark starts at the call)
///   tap:Text    presses the button or link showing that text like a finger (press, click 80 ms later)
///   back        the router goes back;  home: back to the first page;  dismiss: closes the top overlay as a swipe would
///   scroll:N    scrolls the top page down by its height N times, 250 ms apart (a reader flicking through a list)
/// Marks land in Documents/nn-bench.json `screens`; the log line "screen tour done" ends it.
@MainActor
enum NNScreenTour {
    static func startIfRequested(_ router: NNRouter) {
        guard NNScreenMarks.isEnabled, let list = UserDefaults.standard.string(forKey: "NNScreenTour") else { return }
        let steps = list.split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            for step in steps {
                let before = NNScreenMarks.markCount
                if step.hasPrefix("/") {
                    router.navigate(step)
                    await waitForMark(after: before)
                } else if step.hasPrefix("tap:") {
                    guard let document = router.top?.screen?.document, let el = find(String(step.dropFirst(4)), in: document) else {
                        NSLog("next-native: screen tour: nothing shows %@", String(step.dropFirst(4)))
                        continue
                    }
                    document.setPressed(el, true)
                    try? await Task.sleep(for: .milliseconds(80))
                    document.setPressed(el, false)
                    NNOverlayTiming.lastTouchEnd = CACurrentMediaTime()
                    document.click(el)
                    await waitForMark(after: before)
                } else if step.hasPrefix("scroll:"), let screen = router.top?.screen {
                    for _ in 0..<(Int(step.dropFirst(7)) ?? 1) {
                        let view = screen.scrollView
                        let bottom = max(0, view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height)
                        view.contentOffset.y = min(bottom, view.contentOffset.y + view.bounds.height)
                        try? await Task.sleep(for: .milliseconds(250))
                    }
                } else if step == "back" {
                    router.back()
                } else if step == "home" {
                    router.popToRoot()
                } else if step == "dismiss", let document = router.top?.screen?.document {
                    if !document.routeSheets.dismissTopmost() { document.overlays.dismissTopmost() }
                }
                try? await Task.sleep(for: .milliseconds(700))
            }
            NSLog("next-native: screen tour done")
        }
    }

    private static func waitForMark(after count: Int) async {
        for _ in 0..<200 where NNScreenMarks.markCount == count { try? await Task.sleep(for: .milliseconds(50)) }
    }

    /// The first button or link whose text is `text` (a trigger's label), else one whose text starts with it (a tab
    /// with a count badge: "Cart2").
    private static func find(_ text: String, in document: NNDocument) -> NNElement? {
        var stack = document.root.map { [$0] } ?? []
        var prefixed: NNElement?
        while let el = stack.popLast() {
            if el.tag == "button" || el.tag == "a" {
                let shown = el.textContent.trimmingCharacters(in: .whitespacesAndNewlines)
                if shown == text { return el }
                if prefixed == nil, shown.hasPrefix(text) { prefixed = el }
            }
            stack.append(contentsOf: el.children.reversed())
        }
        return prefixed
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds without a `bench` config, build-direct.sh): no marks, the call sites stay
@MainActor
enum NNScreenMarks {
    static func configure(_ bundle: NNBundle) {}
    static var isEnabled: Bool { false }
    static func start(_ route: String) -> PageMark? { nil }
    static func restored(_ route: String) {}
    static func launched(_ route: String, contentMs: Double) {}
    static func islandsMounted(_ screen: NNScreenController) {}
    static func overlayStart(_ o: NNOverlay) -> OverlayMark? { nil }

    @MainActor final class PageMark {
        func willShow(_ payload: NNRoutePayload, source: NNPage.Source, complete: Bool) {}
        func didLayout(_ screen: NNScreenController?) {}
    }

    @MainActor final class OverlayMark { func appearing() {} }
}

@MainActor
enum NNScreenTour { static func startIfRequested(_ router: NNRouter) {} }
#endif

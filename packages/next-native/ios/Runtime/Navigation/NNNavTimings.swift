// Navigation timings (`-NNNavTimings YES`, release builds too): for each navigation, ms from the tap (the router's
// navigate) to the first frame that shows the new page's content, and to the first frame of its complete content
// (no Suspense fallback or loading state left). Written to Documents/nn-nav.json. `-NNNavBench "<routes>"` drives
// taps on links to those routes and records them (NNNavBench below).

import QuartzCore
import UIKit

#if !NN_STRIP_DIAGNOSTICS
@MainActor
final class NNNavTimings {
    static let isEnabled = UserDefaults.standard.bool(forKey: "NNNavTimings")
    private static var records: [[String: Any]] = []

    let route: String
    private let start: CFTimeInterval
    /// When the tap came: ms since process start (nn-web.json's marks) and wall-clock ms (nnframes.dylib's ticks).
    private let atMs = NNBenchMarker.msSinceProcessStart(), wallMs = Date().timeIntervalSince1970 * 1000
    /// How the navigation shows (`push`, `switch`, `tab`, `pop-to-root`: SPEC §10.4, §10.0 item 5).
    private let transition: String
    /// What the prefetcher had for the route when the tap came ("none", or the entry's state), and how it got it.
    private let prefetched: String
    private let how: [String]
    private var pending: (source: String, complete: Bool)?
    private var firstFrame: Double?
    private var firstSource: String?
    private(set) var complete: Double?
    /// When the live payload arrived (ms after the tap), and how long each render of the page's payloads took (ms).
    private var arrivedMs: Double?
    private var renderMs: [Double] = []

    init(route: String, transition: String, prefetched: String, how: [String] = []) {
        self.route = route
        self.transition = transition
        self.prefetched = prefetched
        self.how = how
        start = CACurrentMediaTime()
    }

    /// `complete`: the payload completes what the page shows (`NNPage.completes`: its own segment).
    func willShow(_ payload: NNRoutePayload, source: NNPage.Source, complete done: Bool) {
        guard complete == nil else { return }
        pending = (source.rawValue, done)
    }

    /// The navigation puts back content that was parked (a tab's last screen, a tab's first page): complete at once.
    func willRestore() {
        guard complete == nil else { return }
        pending = ("restored", true)
    }

    /// The navigation's live payload arrived (before it waits for a frame and renders).
    func arrived() {
        guard arrivedMs == nil else { return }
        arrivedMs = ((CACurrentMediaTime() - start) * 1000 * 10).rounded() / 10
    }

    /// A payload of the page rendered in `ms` (main thread, render + layout).
    func rendered(_ ms: Double) {
        guard complete == nil else { return }
        renderMs.append((ms * 10).rounded() / 10)
    }

    func didLayout() {
        guard let shown = pending else { return }
        pending = nil
        NNFirstFrame.after { [self] in
            let ms = ((CACurrentMediaTime() - start) * 1000 * 10).rounded() / 10
            if firstFrame == nil { firstFrame = ms; firstSource = shown.source }
            if shown.complete, complete == nil {
                complete = ms
                Self.records.append(["route": route, "transition": transition, "prefetch": NNPrefetcher.isDisabled ? "off" : "on", "prefetched": prefetched,
                                     "firstFrameMs": firstFrame ?? ms, "firstSource": firstSource ?? "", "completeMs": ms, "arrivedMs": arrivedMs ?? -1, "renderMs": renderMs,
                                     "how": how, "atMs": atMs, "wallMs": wallMs])
                Self.write()
            }
        }
    }

    private static func write() {
        guard let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
              let data = try? JSONSerialization.data(withJSONObject: records, options: [.prettyPrinted]) else { return }
        try? data.write(to: dir.appendingPathComponent("nn-nav.json"))
    }
}

/// `-NNNavBench "/blog/first-steps,/docs/routing"`: after launch opens `-NNNavBenchFrom` (default: stays on the first
/// page), then for each route `-NNNavBenchRuns` times (default 5) presses its link on that page like a finger does
/// (press, which prefetches on touch-down, then the click 80 ms later), waits for the complete content, and goes back.
/// Waits `-NNNavBenchSettle` seconds (default 2) before each tap: time for the prefetches of visible links.
@MainActor
enum NNNavBench {
    static func startIfRequested(_ router: NNRouter) {
        guard let list = UserDefaults.standard.string(forKey: "NNNavBench") else { return }
        let routes = list.split(separator: ",").map(String.init)
        let defaults = UserDefaults.standard
        let runs = max(1, defaults.integer(forKey: "NNNavBenchRuns") == 0 ? 5 : defaults.integer(forKey: "NNNavBenchRuns"))
        let settle = defaults.double(forKey: "NNNavBenchSettle") == 0 ? 2 : defaults.double(forKey: "NNNavBenchSettle")
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.5))
            if let from = defaults.string(forKey: "NNNavBenchFrom") {
                router.navigate(from)
                try? await Task.sleep(for: .seconds(1))
            }
            for _ in 0..<runs {
                for route in routes {
                    try? await Task.sleep(for: .seconds(settle))
                    guard let screen = router.top?.screen, let link = link(to: route, in: screen.document) else {
                        NSLog("next-native: nav bench: no link to %@", route)
                        continue
                    }
                    let depth = router.pages.count
                    screen.document.setPressed(link, true)
                    try? await Task.sleep(for: .milliseconds(80))
                    screen.document.setPressed(link, false)
                    screen.document.click(link)
                    for _ in 0..<100 where router.top?.timing?.complete == nil { try? await Task.sleep(for: .milliseconds(50)) }
                    try? await Task.sleep(for: .milliseconds(300))
                    if router.pages.count > depth { router.back() }
                }
            }
            NSLog("next-native: nav bench done")
        }
    }

    private static func link(to route: String, in document: NNDocument) -> NNElement? {
        var stack = document.root.map { [$0] } ?? []
        while let el = stack.popLast() {
            if el.tag == "a", el.href == route { return el }
            stack.append(contentsOf: el.children.reversed())
        }
        return nil
    }
}

/// `-NNTabBench "tab:/search,tab:/account,tab:/,push:/category/audio,retap"` (release builds too, with
/// `-NNNavTimings YES`): after launch, `-NNTabBenchRuns` times (default 5) runs the steps, each `-NNTabBenchSettle`
/// seconds (default 1.2) after the previous one's content is complete:
///   tab:<href>   taps that tab of the tab bar on screen: the system tab bar's item (the path its delegate takes), or the
///                app's tab link like a finger (press, click 80 ms later)
///   retap        taps the current tab (back to its first screen, or to the top)
///   push:<href>  presses a link to `href` in the page;  back: the router goes back
/// Timings land in Documents/nn-nav.json (`transition` tab / push / pop-to-root, `firstSource` restored for content a
/// tab kept); the log line "tab bench done" ends it.
@MainActor
enum NNTabBench {
    static func startIfRequested(_ router: NNRouter) {
        guard let list = UserDefaults.standard.string(forKey: "NNTabBench") else { return }
        let steps = list.split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }
        let defaults = UserDefaults.standard
        let runs = max(1, defaults.integer(forKey: "NNTabBenchRuns") == 0 ? 5 : defaults.integer(forKey: "NNTabBenchRuns"))
        let settle = defaults.double(forKey: "NNTabBenchSettle") == 0 ? 1.2 : defaults.double(forKey: "NNTabBenchSettle")
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            for _ in 0..<runs {
                for step in steps {
                    try? await Task.sleep(for: .seconds(settle))
                    if step.hasPrefix("tab:") {
                        await router.benchTapTab(String(step.dropFirst(4)))
                    } else if step == "retap" {
                        await router.benchTapTab(nil)
                    } else if step.hasPrefix("push:"), let screen = router.top?.screen,
                              let link = link(to: String(step.dropFirst(5)), in: screen.document, outside: router.tabs?.bar?.root) {
                        screen.document.setPressed(link, true)
                        try? await Task.sleep(for: .milliseconds(80))
                        screen.document.setPressed(link, false)
                        screen.document.click(link)
                    } else if step == "back" {
                        router.back()
                    } else {
                        NSLog("next-native: tab bench: cannot run %@", step)
                    }
                    for _ in 0..<60 where router.top?.timing.map({ $0.complete == nil }) == true {
                        try? await Task.sleep(for: .milliseconds(50))
                    }
                }
            }
            NSLog("next-native: tab bench done")
        }
    }

    private static func link(to route: String, in document: NNDocument, outside bar: NNElement?) -> NNElement? {
        var stack = document.root.map { [$0] } ?? []
        while let el = stack.popLast() {
            if el === bar { continue }
            if el.tag == "a", el.href == route { return el }
            stack.append(contentsOf: el.children.reversed())
        }
        return nil
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no timings or benches, the call sites stay
@MainActor
final class NNNavTimings {
    static var isEnabled: Bool { false }
    let route: String
    var complete: Double? { nil }
    init(route: String, transition: String, prefetched: String, how: [String] = []) { self.route = route }
    func willShow(_ payload: NNRoutePayload, source: NNPage.Source, complete done: Bool) {}
    func willRestore() {}
    func arrived() {}
    func rendered(_ ms: Double) {}
    func didLayout() {}
}

@MainActor
enum NNNavBench { static func startIfRequested(_ router: NNRouter) {} }

@MainActor
enum NNTabBench { static func startIfRequested(_ router: NNRouter) {} }
#endif

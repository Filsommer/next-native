// `-NNOverlayBench "Edit profile,Open sheet"` (release builds too, with `-NNOverlayTimings YES`): after launch (and a
// navigation to `-NNOverlayBenchFrom`), for each
// trigger text `-NNOverlayBenchRuns` times (default 5), presses the element showing that text like a finger does
// (press, click 80 ms later; the click is the "tap" the timings start from), waits for the presentation to settle,
// then closes it as a swipe would (`dismiss`) and waits `-NNOverlayBenchSettle` s (default 1.5). Finally holds every
// trigger's overlay open at once (`-NNOverlayBenchStack YES`, nested presentations) to measure memory per open sheet.
// Results: Documents/nn-overlay.json (NNOverlayTiming) and the log line "overlay bench done".

import UIKit

#if !NN_STRIP_DIAGNOSTICS
@MainActor
enum NNOverlayBench {
    static func startIfRequested(_ router: NNRouter) {
        guard let list = UserDefaults.standard.string(forKey: "NNOverlayBench") else { return }
        let texts = list.split(separator: ",").map(String.init)
        let defaults = UserDefaults.standard
        let runs = max(1, defaults.integer(forKey: "NNOverlayBenchRuns") == 0 ? 5 : defaults.integer(forKey: "NNOverlayBenchRuns"))
        let settle = defaults.double(forKey: "NNOverlayBenchSettle") == 0 ? 1.5 : defaults.double(forKey: "NNOverlayBenchSettle")
        Task { @MainActor in
            if let from = defaults.string(forKey: "NNOverlayBenchFrom") {
                try? await Task.sleep(for: .seconds(1))
                router.navigate(from)
            }
            try? await Task.sleep(for: .seconds(2)) // JS starts and the islands mount
            for _ in 0..<runs {
                for text in texts {
                    guard let document = router.top?.screen?.document else { continue }
                    guard let o = await open(text, in: document) else { continue }
                    try? await Task.sleep(for: .seconds(settle))
                    document.overlays.dispatch(o, "dismiss", ["reason": "swipe"])
                    try? await Task.sleep(for: .seconds(settle))
                }
            }
            if defaults.bool(forKey: "NNOverlayBenchStack"), let document = router.top?.screen?.document {
                var footprints = [NNOverlayTiming.footprintMiB()]
                for text in texts {
                    _ = await open(text, in: document)
                    try? await Task.sleep(for: .seconds(settle))
                    footprints.append(NNOverlayTiming.footprintMiB())
                }
                NSLog("next-native: overlay bench stack footprints (MiB, none open → all open): %@", footprints.map { String($0) }.joined(separator: ", "))
                NNOverlayTiming.note(["stackFootprintsMiB": footprints, "stack": texts])
            }
            NSLog("next-native: overlay bench done")
        }
    }

    /// Presses the element showing `text` and returns the overlay it opened.
    private static func open(_ text: String, in document: NNDocument) async -> NNOverlay? {
        guard let el = find(text, in: document) else {
            NSLog("next-native: overlay bench: no element shows %@", text)
            return nil
        }
        document.setPressed(el, true)
        try? await Task.sleep(for: .milliseconds(80))
        document.setPressed(el, false)
        NNOverlayTiming.lastTouchEnd = CACurrentMediaTime()
        document.click(el)
        return document.overlays.overlay(triggeredBy: el)
    }

    private static func find(_ text: String, in document: NNDocument) -> NNElement? {
        var stack = document.root.map { [$0] } ?? []
        while let el = stack.popLast() {
            if el.tag == "button", el.textContent.trimmingCharacters(in: .whitespaces) == text { return el }
            stack.append(contentsOf: el.children.reversed())
        }
        return nil
    }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no bench
@MainActor
enum NNOverlayBench { static func startIfRequested(_ router: NNRouter) {} }
#endif

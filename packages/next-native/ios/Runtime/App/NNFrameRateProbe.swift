// What frame rate Core Animation grants the app's display links: with the launch argument
// `-NNFrameRateProbe <seconds>`, a CADisplayLink asking for 120 Hz runs that long, 2 s after launch, and the rate it got
// is logged (subsystem dev.nextnative.bench, category frames) and merged into Documents/nn-bench.json as
// `displayLinkFps`. On a ProMotion iPhone it shows whether Info.plist's CADisableMinimumFrameDurationOnPhone is in
// effect: without it a display link (requestAnimationFrame's clock, NNWebFrames) gets 60 Hz at most.

#if !NN_STRIP_DIAGNOSTICS // (its only caller, NNAppDelegate, too)
import os
import QuartzCore
import UIKit

@MainActor
final class NNFrameRateProbe: NSObject {
    private static var running: NNFrameRateProbe?
    private let seconds: Double
    private var first: CFTimeInterval = 0, last: CFTimeInterval = 0, ticks = 0

    private init(seconds: Double) { self.seconds = seconds }

    static func startIfRequested() {
        let seconds = UserDefaults.standard.double(forKey: "NNFrameRateProbe")
        guard seconds > 0, running == nil else { return }
        let probe = NNFrameRateProbe(seconds: seconds)
        running = probe
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            let link = CADisplayLink(target: probe, selector: #selector(tick(_:)))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
        }
    }

    @objc private func tick(_ link: CADisplayLink) {
        if first == 0 { first = link.timestamp }
        last = link.timestamp
        ticks += 1
        guard last - first >= seconds else { return }
        link.invalidate()
        Self.running = nil
        let fps = Double(ticks - 1) / (last - first)
        let max = UIScreen.main.maximumFramesPerSecond
        Logger(subsystem: "dev.nextnative.bench", category: "frames")
            .log("NNBench displayLinkFps=\(fps, privacy: .public) maximumFramesPerSecond=\(max, privacy: .public)")
        // merged into the probe's file (NNBenchMarker writes it at the launch mark, before this runs)
        guard let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first?
            .appendingPathComponent(NNBenchMarker.fileName) else { return }
        var json = (try? Data(contentsOf: url)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        json["displayLinkFps"] = (fps * 10).rounded() / 10
        json["maximumFramesPerSecond"] = max
        if let data = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]) { try? data.write(to: url, options: .atomic) }
    }
}
#endif

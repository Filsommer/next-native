// The layout bench (perf-drift and layout A/B scripts): with the launch argument `-NNFlexBench N`, the first content's
// flush layout phases (`layoutPhaseMs`, `layoutPhases`) and N warm relayouts of the page with every measured box dirty
// (`layoutWarmMs`), then N with one text box dirty (`layoutTextMs`), into nn-bench.json. The twin of android
// layout/NNLayoutBench.kt. (The C++ flexbox pilot that came with it is gone:.)

import QuartzCore
import yoga

#if !NN_STRIP_DIAGNOSTICS
enum NNLayoutBench {
    /// The flushes' layout phases (NNDocument.layoutPhase: the root layouts and the runtime's passes after them).
    static var phaseMs = 0.0, phases = 0

    /// After the first content frame (main thread).
    static func afterLaunch() {
        guard UserDefaults.standard.object(forKey: "NNFlexBench") != nil else { return }
        var keys: [String: Any] = ["layoutPhaseMs": round2(phaseMs), "layoutPhases": phases]
        let runs = UserDefaults.standard.integer(forKey: "NNFlexBench")
        if runs > 0, let doc = NNGridEngine.document, let root = doc.root?.box {
            var measured: [NNBox] = [], texts: [NNBox] = []
            func collect(_ b: NNBox) {
                if YGNodeHasMeasureFunc(b.yoga) { measured.append(b); if b.kind == .text { texts.append(b) } }
                b.items.forEach(collect)
            }
            collect(root)
            keys["flexMeasuredBoxes"] = measured.count
            func bench(_ dirty: () -> Void) -> [Double] {
                (0..<runs).map { _ in
                    dirty()
                    let t0 = CACurrentMediaTime()
                    doc.relayoutForBench(root)
                    return round2((CACurrentMediaTime() - t0) * 1000)
                }
            }
            keys["layoutWarmMs"] = bench { for b in measured { YGNodeMarkDirty(b.yoga) } }
            if !texts.isEmpty {
                let text = texts[texts.count / 2]
                keys["layoutTextMs"] = bench { YGNodeMarkDirty(text.yoga) }
            }
        }
        NNBenchMarker.merge(keys)
    }

    private static func round2(_ x: Double) -> Double { (x * 100).rounded() / 100 }
}
#else
// NN_STRIP_DIAGNOSTICS (plain release builds, build-direct.sh): no bench, the call sites stay
enum NNLayoutBench {
    static var phaseMs: Double { get { 0 } set {} }
    static var phases: Int { get { 0 } set {} }
    static func afterLaunch() {}
}
#endif

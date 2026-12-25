// The layout bench (perf-drift and layout A/B scripts): with the launch intent's `--ei NNFlexBench N`, the first
// content's flush layout phases (`layoutPhaseMs`, `layoutPhases`) and N warm relayouts of the page with every measured
// box dirty (`layoutWarmMs`), then N with one text box dirty (`layoutTextMs`), into nn-bench.json. The twin of iOS
// DOM/NNLayoutBench.swift. (The C++ flexbox pilot that came with it is gone:.)

package dev.nextnative.layout

object NNLayoutBench {
    /** The intent's `NNFlexBench` extra (-1: none, no measurements). */
    @JvmField var benchRuns = -1
    /** The flushes' layout phases (NNDocument.layoutPhase: the root layouts and the runtime's passes after them). */
    @JvmField var phaseMs = 0.0
    @JvmField var phases = 0

    /** After the first content frame (any thread): on nn-core. */
    fun afterLaunch() { if (dev.nextnative.app.NNDiagnostics.ON && benchRuns >= 0) dev.nextnative.app.NNCore.post { measuredAfterLaunch() } }

    private fun r2(x: Double) = Math.round(x * 100) / 100.0

    private fun measuredAfterLaunch() {
        val keys = org.json.JSONObject().put("layoutPhaseMs", r2(phaseMs)).put("layoutPhases", phases)
        val doc = dev.nextnative.dom.NNGridCpp.document?.get()
        if (benchRuns > 0 && doc != null) {
            for (kind in listOf("Warm", "Text")) {
                val phase = org.json.JSONArray()
                var n = 0
                for (i in 0 until benchRuns) {
                    val t0 = System.nanoTime()
                    n = doc.relayoutForBench(kind == "Warm")
                    if (n == 0) break
                    phase.put(Math.round((System.nanoTime() - t0) / 1e4) / 100.0)
                }
                if (n == 0) continue
                keys.put("layout${kind}Ms", phase)
                if (kind == "Warm") keys.put("flexMeasuredBoxes", n)
            }
        }
        dev.nextnative.bench.NNBenchMarker.mergeLater(keys)
    }
}

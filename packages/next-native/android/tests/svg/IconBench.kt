// The inline-svg fast path's cost on Android, the twin of ios/Tests/SVG/bench-icons.swift: a 100-row list with a lucide
// icon per row (10 different icons, or one icon 100 times), built from scratch per iteration: elements, styles, Yoga
// layout and the mount transaction (`flush`), which builds the icons' drawings and rasterizes them (nn-core's work; the
// views on main only draw the bitmaps). With the raster cache cleared before each iteration (`cold`: a first screen)
// and kept (`warm`: icons seen before). Only APIs every runtime version has, so the same file measures the code before
// and after a change (android/tests/svg-bench.sh --at <rev>). Median of 60 runs after 40 warm-ups (ART's JIT), a GC before each, in ms.

package dev.nextnative.tests.bench

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

private val TABLE = """
{"v": 1, "rem": 16, "inherited": ["color", "fontFamily", "fontSize", "fontWeight", "lineHeight", "fill", "stroke", "strokeWidth",
 "strokeLinecap", "strokeLinejoin", "fillOpacity", "strokeOpacity", "fillRule", "strokeMiterlimit", "strokeDasharray", "strokeDashoffset"],
 "tags": {"*": [[0, "", {"boxSizing": "border-box", "margin": 0, "padding": 0}]],
   "html": [[1, "", {"display": "block", "fontSize": 16}]], "body": [[1, "", {"display": "block"}]],
   "ul": [[1, "", {"display": "block"}]], "li": [[1, "", {"display": "flex", "alignItems": "center", "height": 44}]],
   "svg": [[1, "", {"display": "inline-block"}]]},
 "classes": {"size-5": [[10, "", {"width": 20, "height": 20}]], "text-muted": [[11, "", {"color": "#64748b"}]]}}
"""

private val ICONS = listOf(
    listOf("m9 18 6-6-6-6"),
    listOf("M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"),
    listOf("M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"),
    listOf("M3 6h18", "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6", "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"),
    listOf("M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8", "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"),
    listOf("m21 21-4.34-4.34", "M11 3a8 8 0 1 0 0 16 8 8 0 1 0 0-16z"),
    listOf("M5 12h14", "M12 5v14"),
    listOf("M20 6 9 17l-5-5"),
    listOf("M18 6 6 18", "m6 6 12 12"),
    listOf("M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z", "M3 6h18", "M16 10a4 4 0 0 1-8 0"),
)

/** Clears NNVectorRaster's bitmap cache (a private field in every runtime version). */
private fun clearRasters() {
    val raster = Class.forName("dev.nextnative.render.NNVectorRaster")
    val f = raster.getDeclaredField("cache").apply { isAccessible = true }
    (f.get(raster.getField("INSTANCE").get(null)) as MutableMap<*, *>).clear()
}

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val styles = NNStyleTable(TABLE.toByteArray())
    val fonts = NNFonts(emptyMap(), null, "", 3f)
    fun run(distinct: Boolean, cold: Boolean): Double {
        if (cold) clearRasters()
        val doc = NNDocument(styles, fonts, NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        var ops = 0
        doc.onTransaction = { t -> ops += t.ops.size }
        fun el(tag: String, props: Map<String, NNValue> = emptyMap(), children: List<NNElement> = emptyList()): NNElement {
            val e = doc.createElement(tag, props)
            for (c in children) doc.append(c, e)
            return e
        }
        val t0 = System.nanoTime()
        val rows = (0 until 100).map { i ->
            val paths = ICONS[if (distinct) i % ICONS.size else 0]
            val svg = el("svg", mapOf("xmlns" to NNValue.Str("http://www.w3.org/2000/svg"), "width" to NNValue.Number(24.0),
                "height" to NNValue.Number(24.0), "viewBox" to NNValue.Str("0 0 24 24"), "fill" to NNValue.Str("none"),
                "stroke" to NNValue.Str("currentColor"), "strokeWidth" to NNValue.Number(2.0), "strokeLinecap" to NNValue.Str("round"),
                "strokeLinejoin" to NNValue.Str("round"), "className" to NNValue.Str("size-5 text-muted")),
                paths.map { el("path", mapOf("d" to NNValue.Str(it))) })
            el("li", emptyMap(), listOf(svg))
        }
        doc.setRoot(el("html", emptyMap(), listOf(el("body", emptyMap(), listOf(el("ul", emptyMap(), rows))))))
        doc.flush()
        val ms = (System.nanoTime() - t0) / 1e6
        if (ops == 0) throw IllegalStateException("no mount transaction")
        return ms
    }
    for (cold in listOf(true, false)) for (distinct in listOf(true, false)) {
        repeat(40) { run(distinct, cold) } // ART compiles the hot code meanwhile
        val times = (0 until 60).map { System.gc(); run(distinct, cold) }.sorted()
        println("%s, %s: median %.2f ms, p10 %.2f, p90 %.2f (elements + styles + layout + mount with the icons' drawings)".format(
            if (distinct) "100 rows, 10 icons" else "100 rows, 1 icon", if (cold) "cold rasters" else "warm rasters", times[30], times[6], times[54]))
    }
}

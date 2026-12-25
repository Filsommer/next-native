// Unrelated flushes must not dirty or recompute CSS grids (neon-native-perf):
// Changing a sibling's background-color outside a CSS grid must cost 0 C++ grid computations, while mutating a grid's
// own style, items, or an item's height/span must still recompute and place the grid accurately.
// Twin of ios/Tests/DOM/main.swift's neon-native-perf grid dirtying block.

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNGridCpp
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"],
     "tags": {"html": [[0, "", {"display": "block"}]], "body": [[0, "", {"display": "block"}]], "div": [[0, "", {"display": "block"}]]},
     "classes": {
       "badge": [[1, "", {"height": 40, "backgroundColor": "#ffffff"}]],
       "badge-on": [[2, "", {"backgroundColor": "#112233"}]],
       "grid": [[3, "", {"display": "grid", "gridTemplateColumns": [["fr", 1], ["fr", 1]], "rowGap": 8, "columnGap": 8}]],
       "grid-3": [[4, "", {"gridTemplateColumns": [["fr", 1], ["fr", 1], ["fr", 1]]}]],
       "cell": [[5, "", {"height": 50}]],
       "tall": [[6, "", {"height": 120}]],
       "span2": [[7, "", {"gridColumnStart": 1, "gridColumnEnd": -1}]]
     }}
    """.toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 400.0, height = 874.0))
    fun el(tag: String, cls: String = "", kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls)))
        for (k in kids) d.append(k, e)
        return e
    }
    var failures = 0
    fun check(ok: Boolean, msg: () -> String) { if (!ok) { failures++; println("FAIL ${msg()}") } }
    fun gridComputes(): Long { val s = LongArray(3); NNGridCpp.stats(s); return s[0] }

    val badge = el("div", "badge")
    val c1 = el("div", "cell")
    val c2 = el("div", "cell")
    val c3 = el("div", "cell")
    val c4 = el("div", "cell")
    val grid = el("div", "grid", listOf(c1, c2, c3, c4))
    d.setRoot(el("html", "", listOf(el("body", "", listOf(badge, grid)))))
    d.flush()
    check(grid.box?.layoutFrame?.get(3) == 108f) { "initial 2x2 grid height: ${grid.box?.layoutFrame?.get(3)} (want 108)" }

    // 1) Unrelated sibling paint-only change must trigger 0 grid computations!
    val before = gridComputes()
    d.setProps(badge, mapOf("className" to NNValue.Str("badge badge-on")))
    d.flush()
    val delta = gridComputes() - before
    check(delta == 0L) { "unrelated sibling flush ran $delta grid computations (want 0)" }

    val beforePause = gridComputes()
    d.setProps(c1, mapOf("style" to NNValue.Obj(mapOf("animationPlayState" to NNValue.Str("paused")))))
    d.flush()
    check(c1.style?.get(dev.nextnative.style.NNProp.animationPlayState)?.list?.firstOrNull()?.keyword == "paused" &&
        gridComputes() == beforePause) { "play state on an unanimated item recomputed its grid or lost the computed value" }

    // 2) Mutating an item's height inside the grid MUST recompute the grid!
    d.setProps(c1, mapOf("className" to NNValue.Str("cell tall")))
    d.flush()
    check(grid.box?.layoutFrame?.get(3) == 178f) { "growing grid item c1: height=${grid.box?.layoutFrame?.get(3)} (want 178)" }
    check(c3.box?.layoutFrame?.get(1) == 128f) { "row 2 shifted down after c1 grew: y=${c3.box?.layoutFrame?.get(1)} (want 128)" }

    // 3) Mutating an item's grid-column span MUST recompute the grid!
    d.setProps(c1, mapOf("className" to NNValue.Str("cell span2")))
    d.flush()
    check(c1.box?.layoutFrame?.get(2) == 400f && grid.box?.layoutFrame?.get(3) == 166f) {
        "c1 span 2: width=${c1.box?.layoutFrame?.get(2)} (want 400) gridHeight=${grid.box?.layoutFrame?.get(3)} (want 166)"
    }

    // 4) Mutating the grid's own grid-template-columns MUST recompute!
    d.setProps(c1, mapOf("className" to NNValue.Str("cell")))
    d.setProps(grid, mapOf("className" to NNValue.Str("grid grid-3")))
    d.flush()
    check(c3.box?.layoutFrame?.get(1) == 0f) { "3-column grid puts c3 on row 1: y=${c3.box?.layoutFrame?.get(1)} (want 0)" }

    println("grid-dirty-perf: ${if (failures == 0) "all passed" else "$failures failed"}")
    exitProcess(if (failures == 0) 0 else 1)
}

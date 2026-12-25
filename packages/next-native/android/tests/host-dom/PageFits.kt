// page-fits-no-scroll (the DOM suite's page-fits-no-scroll block): `min-h-dvh` with
// safe-area padding is exactly the screen in device px, so nothing scrolls or stretches: a page, a full-screen presented
// route, and a box of `absolute inset-0 overflow-y-auto > min-h-full`; a taller one is longer. Densities whose px do not
// divide (2.625, 2.8125). Usage: java … PageFitsKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNRoutePresentation
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    var ran = 0
    fun check(ok: Boolean, what: String) { ran++; if (!ok) { failures++; println("FAIL page-fits-no-scroll: $what") } }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": [],
     "tags": {"*": [[0, "", {"boxSizing": "border-box", "margin": 0, "padding": 0}]], "html": [[1, "", {"display": "block"}]],
       "body": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]},
     "classes": {"min": [[10, "", {"minHeight": "100dvh"}]], "h": [[11, "", {"height": "100dvh"}]], "screen": [[12, "", {"minHeight": "100vh"}]],
       "flex": [[13, "", {"display": "flex", "flexDirection": "column"}]], "grow": [[14, "", {"flexGrow": 1}]],
       "pad": [[15, "", {"paddingTop": "max(env(safe-area-inset-top), 20px)", "paddingBottom": "max(env(safe-area-inset-bottom), 20px)"}]],
       "fifth": [[16, "", {"marginTop": "min(5.5dvh, 48px)", "height": 100.3}]], "end": [[17, "", {"marginTop": "auto", "height": 33.4}]],
       "over": [[18, "", {"position": "absolute", "top": 0, "right": 0, "bottom": 0, "left": 0, "overflowY": "auto", "overflowX": "hidden"}]],
       "minfull": [[19, "", {"minHeight": "100%"}]], "fix": [[20, "", {"position": "fixed", "top": 0, "right": 0, "bottom": 0, "left": 0}]],
       "tall": [[21, "", {"height": 3000}]]}}""".toByteArray())
    for ((density, px) in listOf(2.625f to 2400, 2.8125f to 2340, 2f to 1334, 3f to 2622)) {
        NNYogaNative.load(density)
        val height = px / density.toDouble()
        for ((outer, inner, fits) in listOf(Triple("min flex pad", "fifth", true), Triple("h grow flex pad", "fifth", true),
            Triple("screen flex pad", "fifth", true), Triple("min flex pad", "tall", false))) {
            val d = NNDocument(table, NNFonts(emptyMap(), null, "", density), NNStyleEnv(dark = false, width = 411.0, height = height, safeArea = listOf(24.4, 0.0, 16.2, 0.0)))
            val pending = ArrayDeque<Runnable>()
            d.schedule = { pending.add(it) }
            fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
            fun el(cls: String, vararg kids: NNElement, tag: String = "div", props: Map<String, NNValue> = emptyMap()): NNElement {
                val e = d.createElement(tag, props + ("className" to NNValue.Str(cls))); for (k in kids) d.append(k, e); return e
            }
            fun seg(slot: String, depth: Int, name: String, vararg kids: NNElement) =
                el("", *kids, tag = "nn-segment", props = mapOf("slot" to NNValue.Str(slot), "depth" to NNValue.Number(depth.toDouble()), "segment" to NNValue.Str(name)))
            val scroller = el("over", el("minfull flex pad", el(inner), el("end")))
            val route = el(outer, el(inner), el("end"), el("fix", scroller))
            val slot = seg("modal", 1, "(__SLOT__)", seg("children", 2, "(.)welcome", seg("children", 3, "__PAGE__", route)))
            d.sheets.presentation = NNRoutePresentation(NNRoutePresentation.Style.FULL_SCREEN_MODAL)
            d.setRoot(el("", el("min", el(outer, el(inner), el("end")), slot, tag = "body"), tag = "html"))
            flush()
            val at = "$outer / $inner, ${px}px @$density"
            val page = (d.contentHeight * density).roundToInt()
            check(if (fits) page == px else page > px + 100, "page $at: content $page px (screen $px)")
            val spec = d.sheets.specs().firstOrNull()
            check(spec != null && spec.style == 1 && (if (fits) spec.contentHeight == px else spec.contentHeight > px + 100),
                "presented $at: style ${spec?.style}, content ${spec?.contentHeight} px (window $px)")
            val box = scroller.box
            val f = box?.pixelFrame(density)
            val extent = box?.let { (it.contentExtent[1] * density).roundToInt() } ?: -1
            check(f != null && (if (fits) extent == f[3] - f[1] && abs(f[3] - f[1] - px) == 0 else extent > f[3] - f[1] + 100),
                "panel box $at: frame ${f?.toList()}, content $extent px")
        }
    }
    if (failures > 0) exitProcess(1)
    println("page-fits-no-scroll: ok ($ran checks)")
}

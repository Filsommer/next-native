// halo-broker-onboarding: a fixed box in a sheet's content with a child sized
// `calc(100% + 60px)`: when the viewport's height changes (the keyboard over a full-screen route), the calc meets its
// containing block's new size and the sheets are laid out again in the same flush. Their fixed boxes must be collected
// once: MAIN listed the box twice in the top layer's root, and Yoga's insert past its children's end killed the app
// (SIGSEGV in YGNodeInsertChild: Halo's welcome, a tap into a field). Usage: java … SheetFixedOnceKt
// (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun el(tag: String, props: Map<String, NNValue>, vararg kids: NNElement): NNElement { val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e }
    fun s(v: String) = NNValue.Str(v)
    fun b(v: Boolean) = NNValue.Bool(v)
    fun st(vararg kv: Pair<String, Any>): Map<String, NNValue> =
        mapOf("style" to NNValue.Obj(kv.associate { (k, v) -> k to (if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble())) }))
    fun panel(): Pair<NNElement, NNElement> {
        val box = el("div", st("position" to "absolute", "left" to -30, "top" to -30, "width" to "calc(100% + 60px)", "height" to "calc(100% + 60px)"))
        return el("div", st("position" to "fixed", "left" to 0, "top" to 0, "right" to 0, "bottom" to 0), box) to box
    }
    val (first, box) = panel()
    val (second, _) = panel()
    val popup = el("div", mapOf("\$nnPart" to s("popup"), "role" to s("dialog")), first, second)
    val sheet = el("nn-overlay", mapOf("kind" to s("drawer"), "for" to s("sheet"), "open" to b(true), "modal" to b(false)), el("div", mapOf("\$nnPart" to s("positioner")), popup))
    d.setRoot(el("html", emptyMap(), el("body", emptyMap(), el("div", emptyMap(), sheet))))
    flush()
    check(d.sheets.isSheet(sheet), "the drawer is presented as a sheet")
    for (h in listOf(874.0, 520.0, 874.0)) {
        d.env = NNStyleEnv(dark = false, width = 402.0, height = h)
        flush()
        val top = d.positioning.top
        check(top.size == 2 && top.distinct().size == 2 && top[0] === first.box && top[1] === second.box, "at $h: the sheet's fixed boxes once each, in order (${top.size})")
        val w = box.box!!.layoutFrame[2]; val hh = box.box!!.layoutFrame[3]
        check(w == 462f && hh == h.toFloat() + 60, "at $h: the box is calc(100% + 60px) of the viewport ($w x $hh)")
    }
    if (failures > 0) exitProcess(1)
    println("sheet-fixed-once: ok")
}

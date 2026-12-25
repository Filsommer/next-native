// limits-known-bugs: a white-space: break-spaces span that starts with a space after a normal space (Chrome 158's lines:
// Menlo 20 px). iOS split the next word there (`Hello <span
// break-spaces> world</span>` in 60 px: Hello / worl / d); the Kotlin breaker's lines for the same cases, in a monospace
// font at the same widths in characters. Real text needs ART (a zygote's font map: app_process and the host JVM have
// none), so it runs in text-apk's APK (run.sh). The twin of the iOS DOM suite's `lkb:` block.

package dev.nextnative.tests.text

import android.graphics.Paint
import android.graphics.Typeface
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

/** Logs each case's lines and every failure; returns the failures. */
fun breakSpacesLines(log: (String) -> Unit): Int {
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: String) { checked += 1; if (!ok) failures.add(what) }
    NNYogaNative.load(1f)
    val table = NNStyleTable("""{"v": 1, "rem": 16, "inherited": ["fontSize", "fontFamily", "lineHeight", "whiteSpace", "textWrapMode"],
     "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block", "fontFamily": "monospace", "fontSize": 20, "lineHeight": "30px"}]],
              "div": [[1, "", {"display": "block"}]], "span": [[1, "", {"display": "inline"}]], "b": [[1, "", {"display": "inline"}]]},
     "classes": {"bs": [[12, "", {"whiteSpace": "break-spaces"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 1f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun el(tag: String, cls: String, style: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val props = HashMap<String, NNValue>()
        if (cls.isNotEmpty()) props["className"] = NNValue.Str(cls)
        if (style.isNotEmpty()) props["style"] = NNValue.Obj(style)
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun t(s: String) = d.createText(s)
    fun bs(s: String) = el("span", "bs", kids = listOf(t(s)))
    // Chrome's widths are in Menlo's 12.04 px characters: the same number of this font's characters
    val ch = Paint().apply { typeface = Typeface.MONOSPACE; textSize = 20f }.measureText("0")
    val boxes = ArrayList<Pair<NNElement, Double>>()
    fun w(chrome: Double, vararg kids: NNElement): NNElement {
        val px = chrome / 12.04 * ch
        return el("div", "", mapOf("width" to NNValue.Number(px)), kids.toList()).also { boxes.add(it to px) }
    }
    val cases = listOf(
        Triple("c1", w(60.0, t("Hello "), bs(" world")), "Hello__|world"), Triple("c2", w(80.0, t("Hello "), bs(" world")), "Hello_|_world"),
        Triple("c3", w(100.0, t("Hello "), bs(" world")), "Hello__|world"), Triple("c4", w(80.0, t("Hello "), bs("  world")), "Hello_|__|world"),
        Triple("c5", w(80.0, t("Hello "), bs(" world"), t(" again")), "Hello_|_world_|again"), Triple("c6", w(40.0, t("Hi "), bs(" world")), "Hi_|_|world"),
        Triple("c7", w(150.0, t("Hello "), bs(" world wide")), "Hello__|world_wide"), Triple("c8", w(60.0, t("Hello"), bs(" world")), "Hello_|world"),
        Triple("c9", w(80.0, t("Hello "), bs("　world")), "Hello_|_|world"), Triple("c10", w(80.0, bs("Hello "), t(" world")), "Hello__|world"),
        Triple("c11", w(0.0, t("Hello "), bs(" world")), "Hello__|world"), Triple("c12", w(80.0, t("Hello "), bs(" "), t("world")), "Hello_|_world"),
        Triple("c13", w(300.0, t("Hello "), bs(" world")), "Hello__world"), Triple("c14", w(60.0, t("Hello "), el("b", "", kids = listOf(bs(" world")))), "Hello__|world"),
        Triple("c15", w(60.0, t("Hello "), bs("  world")), "Hello__|_|world"), Triple("c16", w(0.0, t("Hi "), bs("  world")), "Hi__|_|world"),
        Triple("c17", w(60.0, t("Hello "), bs(" world"), t(" again")), "Hello__|world_|again"))
    d.setRoot(el("html", "", kids = listOf(el("body", "", kids = cases.map { el("div", "", kids = listOf(it.second)) }))))
    d.flush(); var i = 0; while (pending.isNotEmpty() && i++ < 100) pending.removeFirst().run()
    fun lines(e: NNElement, width: Double): String {
        val layout = e.box?.text ?: e.box?.items?.firstNotNullOfOrNull { it.text } ?: return "(no text)"
        val laid = layout.laidOutAt(width.toFloat())
        val out = ArrayList<StringBuilder>(); var top = Float.NaN
        for (k in laid.text.indices) {
            val r = layout.rects(laid, k, k + 1).firstOrNull { it[3] > it[1] } ?: continue
            if (top.isNaN() || Math.abs(r[1] - top) > 12) { out.add(StringBuilder()); top = r[1] }
            val c = laid.text[k]
            out.last().append(if (c == ' ' || c == ' ' || c == '　') '_' else c)
        }
        return out.joinToString("|")
    }
    for ((name, e, want) in cases) {
        val got = lines(e, boxes.first { it.first === e }.second)
        log("$name $got")
        check(got == want, "lkb: break-spaces after a normal space, $name: $got (Chrome $want)")
    }
    for (f in failures) log("FAIL $f")
    log("break-spaces lines: ${checked - failures.size} / $checked (a character $ch px)")
    return failures.size
}

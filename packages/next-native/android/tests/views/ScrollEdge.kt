// android-scroll-edge: `--native-scroll-edge` on Android. nn-core's half: <body>'s
// value (a class on <body> or on <html>, inherited) reaches the transaction. main's half, on a real NNScreenView: `soft`
// covers the status bar with the page's colour fading out below it, `hard` an opaque strip of the bar's height, both only
// once content scrolled under the status bar and not under a theme-color strip; unset or `none`: the content shows there
// (as Chrome). Run by views.sh on a device or emulator. Before android-scroll-edge: no such transaction field or edge.

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Looper
import android.view.View
import dev.nextnative.app.NNScreenView
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNMountTransaction
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }

    // nn-core: the value in the transaction
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]]},
        "classes": {"native-edge-soft": [[2, "", {"--native-scroll-edge": "soft"}]], "native-edge-hard": [[3, "", {"--native-scroll-edge": "hard"}]]}}""".toByteArray())
    for ((on, cls) in listOf("body" to "native-edge-soft", "html" to "native-edge-hard", "body" to "")) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 412.0, height = 900.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        var last: NNMountTransaction? = null
        d.onTransaction = { last = it }
        fun props(tag: String) = if (tag == on && cls.isNotEmpty()) mapOf("className" to NNValue.Str(cls)) else emptyMap()
        val body = d.createElement("body", props("body"))
        val html = d.createElement("html", props("html")); d.append(body, html)
        d.setRoot(html); d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run()
        val want = when (cls) { "native-edge-soft" -> "soft"; "native-edge-hard" -> "hard"; else -> null }
        check(last != null && last?.scrollEdge == want) { "class '$cls' on <$on>: transaction scrollEdge ${last?.scrollEdge}, want $want" }
    }

    // main: what the status bar's rows show over red content
    val w = 400; val h = 800; val bar = 100
    fun shot(value: String?, scrolled: Int, theme: Int = 0): IntArray {
        val v = NNScreenView(context)
        v.setInsets(0, bar, 0, 40)
        if (theme != 0) v.theme = intArrayOf(theme, theme)
        v.setScrollEdge(value, 0xFFFFFF)
        v.page.scrollY = scrolled
        v.updateScrollEdge()
        v.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        v.layout(0, 0, w, h)
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(b); c.drawColor(Color.RED); v.draw(c)
        return intArrayOf(b.getPixel(w / 2, 10), b.getPixel(w / 2, bar - 2), b.getPixel(w / 2, bar + bar / 4), b.getPixel(w / 2, bar * 2))
    }
    fun white(p: Int) = Color.green(p) > 200
    fun red(p: Int) = Color.red(p) > 240 && Color.green(p) < 15
    fun hex(px: IntArray) = px.joinToString { Integer.toHexString(it) }
    shot("soft", 300).let { check(white(it[0]) && white(it[1]) && !red(it[2]) && !white(it[2]) && red(it[3])) { "soft, scrolled: bar covered, fading below it, content after (${hex(it)})" } }
    shot("soft", 0).let { check(it.all(::red)) { "soft at rest: nothing over the page's top (${hex(it)})" } }
    shot("soft", bar / 2).let { check(!red(it[0]) && !white(it[0])) { "soft, half the bar's height scrolled: half faded in (${hex(it)})" } }
    shot("hard", 300).let { check(it[0] == Color.WHITE && it[1] == Color.WHITE && red(it[2]) && red(it[3])) { "hard, scrolled: an opaque strip of the bar's height (${hex(it)})" } }
    for (value in listOf(null, "none")) shot(value, 300).let { check(it.all(::red)) { "$value, scrolled: the content under the status bar, as Chrome (${hex(it)})" } }
    shot("soft", 300, theme = 0xFF0000FF.toInt()).let { check(Color.blue(it[0]) == 255 && red(it[2])) { "a theme-color strip: the strip only (${hex(it)})" } }

    if (failures.isEmpty()) println("ScrollEdge: $checked/$checked ok") else { failures.forEach { println("FAIL $it") }; println("ScrollEdge: ${checked - failures.size}/$checked") }
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

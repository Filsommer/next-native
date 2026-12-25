// dark-scheme-bits-split through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's block of
// that name. The converter's tables of src/compiler/test-fixtures/styles/dark-bits-{class,attr}.css (ios/Tests/Style/
// fixtures/, kept current by styles.test.ts): the vars' scheme is <html>'s theme or the system (darkSystem, lightRoot),
// a prefers-color-scheme utility reads only the system, a `:where(.dark, .dark *)` one only <html>'s class, as Chrome 157
//. Usage: java … DarkBitsKt <fixtures dir> (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import kotlin.math.roundToInt
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    // sheet, the light theme's attribute; want per step: .s .m .c .t .mv as W(hite) D(ark 20) R(ed) B(lue) G(reen)
    // dsbs-fix-2: dark-bits-cs (color-scheme beside the theme tokens, next to the system media block) and dark-bits-df
    // (dark first: :root dark, `.light` a class), Chrome 158 (m3-chrome.json)
    val same = listOf("WBBBB", "DRBRD", "WRBRW", "DRGRD", "DBGRB", "WBBBB", "WBBBB")
    for ((sheet, light, want) in listOf(Triple("dark-bits-class", "className", same), Triple("dark-bits-attr", "data-theme", same),
        Triple("dark-bits-cs", "className", same), Triple("dark-bits-df", "className", listOf("DBBBB", "DRBRD", "WRBRW", "DRGRD", "DBGRB", "WBBBB", "DBBBB")))) {
        val d = NNDocument(NNStyleTable(File(args[0], "$sheet.json").readBytes()), NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
        val boxes = listOf("s", "m", "c", "t", "mv").map { d.createElement("div", mapOf("className" to NNValue.Str(it))) }
        val body = d.createElement("body"); for (b in boxes) d.append(b, body)
        val html = d.createElement("html"); d.append(body, html)
        d.setRoot(html); flush()
        fun state() = boxes.joinToString("") { b ->
            val c = b.style?.get(NNProp.backgroundColor)?.color
            val rgb = c?.let { Triple((it.r * 255).roundToInt(), (it.g * 255).roundToInt(), (it.b * 255).roundToInt()) }
            when (rgb) { Triple(255, 255, 255) -> "W"; Triple(20, 20, 20) -> "D"; Triple(255, 0, 0) -> "R"; Triple(0, 0, 255) -> "B"; Triple(0, 255, 0) -> "G"; else -> "?" }
        }
        // the shell sets both on an appearance change (NNScreen.env); `dark` then follows <html>'s theme (NNDocument.env)
        fun os(dark: Boolean) { d.env = d.env.copy(dark = dark, osDark = dark); flush() }
        val cur = HashMap<String, String>()
        fun theme(t: String) { // "", "light", "dark" as the page's own <html> renders it; only the attributes that change
            val all = if (light == "className") mapOf("className" to t)
                else mapOf("className" to (if (t == "dark") "dark" else ""), "data-theme" to (if (t == "light") "light" else ""))
            val props = all.filter { (k, v) -> (cur[k] ?: "") != v }
            cur.putAll(props); d.setProps(html, props.mapValues { NNValue.Str(it.value) }); flush()
        }
        val got = arrayListOf(state()) // OS light, no theme
        os(true); got.add(state()) // OS dark, live
        theme("light"); got.add(state()) // light chosen on a dark system: light tokens, media utilities on
        theme("dark"); got.add(state()) // dark chosen, OS dark
        os(false); got.add(state()) // dark chosen on a light system: dark tokens, media utilities off
        theme("light"); got.add(state()) // light chosen, OS light
        theme(""); got.add(state())
        if (got != want) failures.add("$sheet (OS light; OS dark; light; dark; OS light; light; none): $got, Chrome: $want")
    }
    // dark-scheme-bits-split-fix: a relation class REMOVED restyles what it matched below its children (setProps reads the
    // old class list too): `.dark` on a wrapper two levels above .s .c .t, on <body>, and on <html> in OS dark (no scheme
    // flip), "" -> dark -> "", as Chrome 158 (wrap-off). Twin: the DOM suite.
    for ((target, osDark) in listOf("wrapper" to false, "body" to false, "html" to true)) {
        val d = NNDocument(NNStyleTable(File(args[0], "dark-bits-class.json").readBytes()), NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = osDark, width = 402.0, height = 874.0).also { it.osDark = osDark })
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run(); d.flush() }
        val boxes = listOf("s", "c", "t").map { d.createElement("div", mapOf("className" to NNValue.Str(it))) }
        val inner = d.createElement("div"); for (b in boxes) d.append(b, inner)
        val wrap = d.createElement("div"); d.append(inner, wrap)
        val body = d.createElement("body"); d.append(wrap, body)
        val html = d.createElement("html"); d.append(body, html)
        d.setRoot(html); flush()
        val el = when (target) { "wrapper" -> wrap; "body" -> body; else -> html }
        val got = listOf("", "dark", "").map { cls ->
            d.setProps(el, mapOf("className" to NNValue.Str(cls))); flush()
            boxes.joinToString("") { b ->
                val c = b.style?.get(NNProp.backgroundColor)?.color
                when (c?.let { Triple((it.r * 255).roundToInt(), (it.g * 255).roundToInt(), (it.b * 255).roundToInt()) }) {
                    Triple(255, 255, 255) -> "W"; Triple(20, 20, 20) -> "D"; Triple(255, 0, 0) -> "R"; Triple(0, 0, 255) -> "B"; Triple(0, 255, 0) -> "G"; else -> "?"
                }
            }
        }
        val want = if (osDark) listOf("DBR", "DGR", "DBR") else listOf("WBB", "DGR", "WBB")
        if (got != want) failures.add(".dark removed from $target (OS ${if (osDark) "dark" else "light"}; '' dark ''): $got, Chrome: $want")
    }
    for (f in failures) println("FAIL dark-bits: $f")
    println("dark-bits: 5 checks, ${failures.size} failures")
    if (failures.isNotEmpty()) exitProcess(1)
}

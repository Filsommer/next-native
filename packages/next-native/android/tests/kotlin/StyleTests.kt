// Host-JVM harness for the Kotlin style resolver: the port of ios/Tests/Style/{main,LabConformance,NativeStyle}.swift.
// Replays the browser conformance fixtures (computed by Chrome for the boilerplate page in 4 environments; the same
// files as src/compiler/test-fixtures/styles/conformance) with the same comparison rules as conformance.mjs, plus hover
// states, inline styles, virtual-list rows, tables, the /styles-lab fixtures and the `--native-*` decisions.
// Run: android/tests/run.sh   (StyleTests <ios/Tests/Style/fixtures>)
// Not ported: the WOFF2/CoreText font checks (Android loads fonts as TTF through Typeface, phase A2).

import dev.nextnative.model.NNDeviceHints
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNFontFace
import dev.nextnative.style.clippedToSRGB
import dev.nextnative.style.colorFromHsl
import dev.nextnative.style.colorFromOklab
import dev.nextnative.style.mixed
import dev.nextnative.style.oklab
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNHaptic
import dev.nextnative.style.NNNativeLook
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNCounter
import dev.nextnative.style.NNCounterStyle
import dev.nextnative.style.NNCounters
import dev.nextnative.style.NNFontUnits
import dev.nextnative.style.NNCondition
import dev.nextnative.style.NNContainers
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNCondAtom
import dev.nextnative.style.NNFontFeatures
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNMaterial
import dev.nextnative.style.NNPresentation
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNSelector
import dev.nextnative.style.NNSiblingPosition
import dev.nextnative.style.NNStyleDependency
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleNode
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.style.NNTimingFunction
import dev.nextnative.style.linearSRGB
import java.io.File
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode

/** A test DOM node (LabConformance.swift `LabNode`). */
internal class LabNode(json: Map<String, Any?>) : NNStyleNode {
    override val styleTag: String = json["tag"] as String
    val classes: List<String> = NNJSON.asStringList(json["cls"])!!
    val attrs: Map<String, String> = NNJSON.asStringMap(json["attrs"]) ?: emptyMap()
    var parent: LabNode? = null
    val children: List<LabNode> = NNJSON.asObjectList(json["children"])!!.map { LabNode(it) }
    val expected: Map<String, String> = NNJSON.asStringMap(json["expected"]) ?: emptyMap()
    val hidden: Boolean = NNJSON.asBool(json["hidden"]) ?: false
    /** Interaction state (a press sets hover + active on the element and its ancestors, like the DOM's setPressed). */
    var state: NNElementState = NNElementState.none
    /** A web island's stand-in: its page's answers to island queries (NNStyleNode.styleIslandQueries). */
    var island: Map<String, Int>? = null
    override val styleIslandQueries: Map<String, Int>? get() = island

    init {
        children.forEach { it.parent = this }
    }

    override fun hasClass(name: String) = classes.contains(name)
    override fun styleAttribute(name: String) = attrs[name]
    override val styleState: NNElementState get() = state.union(if (attrs["disabled"] != null) NNElementState.disabled else NNElementState.none)
    override val styleParent: NNStyleNode? get() = parent
    override val styleChildren: List<NNStyleNode> get() = children
}

/** `String(format: "%g", d)` (C, not Java's %g). */
internal fun cFormatG(d: Double): String {
    if (d.isNaN()) return "nan"
    if (d.isInfinite()) return if (d < 0) "-inf" else "inf"
    if (d == 0.0) return if (1 / d < 0) "-0" else "0"
    val bd = BigDecimal(d).round(MathContext(6, RoundingMode.HALF_EVEN))
    val x = bd.precision() - bd.scale() - 1
    fun strip(s: String) = if (s.contains('.')) s.trimEnd('0').trimEnd('.') else s
    if (x < -4 || x >= 6) {
        val m = bd.movePointLeft(x)
        val mant = strip(m.setScale(5, RoundingMode.HALF_EVEN).toPlainString())
        return mant + "e" + (if (x < 0) "-" else "+") + Math.abs(x).toString().padStart(2, '0')
    }
    return strip(bd.setScale(maxOf(0, 5 - x), RoundingMode.HALF_EVEN).toPlainString())
}

private fun px(s: String): Double? = NNSwift.double(s.replace("px", ""))

private fun fmt(d: Double): String = if (d == NNSwift.rounded(d)) d.toLong().toString() else cFormatG(NNSwift.rounded(d * 1000) / 1000)

object StyleTests {
    private val failures = ArrayList<String>()
    private var checked = 0

    private fun check(ok: Boolean, what: () -> String) {
        checked += 1
        if (!ok) failures.add(what())
    }

    // MARK: - Fixture comparison (port of cmp() in conformance.mjs)

    private val props = listOf("display", "flexDirection", "alignItems", "justifyContent", "flexGrow", "flexShrink", "flexBasis", "rowGap", "columnGap",
        "color", "backgroundColor", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign",
        "textDecorationLine", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginRight",
        "marginBottom", "marginLeft", "borderTopWidth", "borderTopColor", "borderTopLeftRadius", "maxWidth", "minHeight",
        "filter", "opacity")

    /** JavaScript's `String(x)` for our values. */
    private fun js(v: NNStyleValue): String {
        fun num(n: Double) = if (n == NNSwift.rounded(n) && Math.abs(n) < 1e15) n.toLong().toString() else NNSwift.description(n)
        return when (v) {
            is NNStyleValue.Num -> num(v.value)
            is NNStyleValue.Multiplier -> num(v.value)
            is NNStyleValue.Percent -> num(v.value) + "%"
            is NNStyleValue.Keyword -> v.value
            else -> v.toString()
        }
    }

    private fun rgba(v: NNStyleValue): List<Double> {
        val c = v.color ?: return listOf(0.0, 0.0, 0.0, 0.0)
        return listOf(c.r, c.g, c.b, c.a).map { NNSwift.rounded(it * 255) }
    }

    private val familyMap = mapOf("ui-monospace" to "system-mono", "-apple-system" to "system", "system-ui" to "system", "monospace" to "system-mono",
        "Times New Roman" to "Times New Roman", "Times" to "Times New Roman")

    private fun compare(c: NNComputedStyle, expected: Map<String, Any?>, path: String, env: String) {
        for (name in props) {
            val prop = NNProp.byName[name]!![0]
            val ours = c[prop]
            val theirs = expected[name]!!
            val ok: Boolean = when (name) {
                "color", "backgroundColor", "borderTopColor" -> {
                    val a = rgba(ours)
                    val b = NNJSON.asDoubleList(theirs)!!
                    (a[3] == 0.0 && b[3] == 0.0) || a.zip(b).all { Math.abs(it.first - it.second) <= 3 }
                }
                "fontFamily" -> {
                    val first = NNSwift.trimWhitespaces(NNSwift.split(theirs as String, ',')[0]).trim('"')
                    js(ours) == first || js(ours) == familyMap[first]
                }
                "lineHeight" -> {
                    val t = theirs as String
                    c.lineHeightPx?.let { Math.abs(it - (px(t) ?: Double.NaN)) < 0.05 } ?: (t == "normal")
                }
                "letterSpacing" -> {
                    val t = theirs as String
                    if (ours == NNStyleValue.Keyword("normal")) (t == "normal" || px(t) == 0.0)
                    else Math.abs((ours.number ?: Double.NaN) - (px(t) ?: Double.NaN)) < 0.01
                }
                "borderTopLeftRadius" -> {
                    val o = ours.number?.let { if (it >= 1e6) "inf" else js(NNStyleValue.Num(it)) } ?: js(ours)
                    val t = px(theirs as String)?.let { if (it >= 1e6) "inf" else js(NNStyleValue.Num(it)) } ?: "?"
                    o == t
                }
                "filter" -> {
                    val list = ours.list ?: emptyList()
                    val o = if (list.isEmpty()) "none" else list.joinToString(" ") { f ->
                        val parts = f.list ?: emptyList()
                        "${js(parts[0])}(${parts.drop(1).joinToString(" ") { js(it) }})"
                    }
                    o == theirs as String
                }
                else -> {
                    val t = theirs as String
                    val n = ours.number
                    if (name == "minHeight" && ours == NNStyleValue.Keyword("auto")) t == "auto" || t == "0px"
                    else if (n != null) Math.abs(n - (px(t) ?: Double.NaN)) < 0.01
                    else js(ours) == t
                }
            }
            check(ok) { "[$env] $path $name: ours=$ours browser=$theirs" }
        }
    }

    /** The fixtures lost two inline attributes (conformance.mjs `strip()`): Next's metadata `<div hidden>` (the only
     *  class-less div under body) and next/image's `style="color:transparent"` on every `<img>`. Re-add them. */
    internal fun inlineDecls(tag: String, cls: List<String>, parentTag: String?): List<NNDecl> {
        if (tag == "div" && cls.isEmpty() && parentTag == "body") return listOf(NNDecl(NNProp.display, NNStyleValue.Keyword("none")))
        if (tag == "img") return NNInlineStyle.decls(mapOf("color" to "transparent"))
        return emptyList()
    }

    /** word-break: break-all's opportunities (text/NNBreakAll.kt) against headless Chrome's pairs
     *  (fixtures/break-all-pairs.json; the Swift twin's DOM tests check NNInlineContent.breaksAllBetween too). */
    private fun breakAllPairs(here: File) {
        val f = NNJSON.asObject(NNJSON.parse(File(here, "break-all-pairs.json").readBytes()))!!
        val chars = NNJSON.asStringList(f["chars"])!!.map { it.codePointAt(0) }
        val rows = NNJSON.asStringList(f["rows"])!!
        val skip = NNJSON.asStringList(f["skip"])!!.map { it.codePointAt(0) }.toSet()
        val allowed = NNJSON.asStringList(f["allowed"])!!.toSet()
        val wrong = ArrayList<String>()
        for ((i, a) in chars.withIndex()) {
            if (a in skip) continue
            for ((j, b) in chars.withIndex()) {
                if (dev.nextnative.text.NNBreakAll.between(a, b) == (rows[i][j] == '1')) continue
                val pair = String(Character.toChars(a)) + String(Character.toChars(b))
                if (pair !in allowed) wrong.add("\"$pair\"=${rows[i][j]}")
            }
        }
        check(wrong.isEmpty()) { "break-all pairs unlike Chrome's (${wrong.size}): ${wrong.take(40).joinToString(" ")}" }
    }

    /** quotes: auto (the initial value) is “ ” at depth 0 and ‘ ’ at every deeper level: the last pair repeats
     *  (CSS Generated Content 3 §2.2; Chrome: <q>a<q>b<q>c</q></q></q> is “a‘b‘c’’”). */
    private fun autoQuotes() {
        val got = (0..3).map { dev.nextnative.text.NNQuotes.marks(NNComputedStyle.initial, it) }
        val want = listOf("\u201C" to "\u201D", "\u2018" to "\u2019", "\u2018" to "\u2019", "\u2018" to "\u2019")
        check(got == want) { "quotes: auto by depth 0-3: $got" }
    }

    /** Dashed decoration lines 400 CSS px long, as Chrome 157 draws them at DPR 1, 2 and 3 (wpt-text-8 fix: the skeptic's
     *  dash2.html, text-decoration-thickness 1-12 px): the dash count per thickness in CSS px, the thresholds in device px
     *  (a 1 px line at DPR 3 has 134 dashes, 2t on and a t gap). The Swift twin: DOM/main.swift "wpt-text-8 fix". */
    private fun decorationDashes() {
        val thickness = listOf(1, 2, 3, 4, 5, 6, 7, 8, 10, 12)
        val chrome = mapOf(1 to listOf(80, 40, 45, 34, 27, 23, 19, 17, 14, 11), 2 to listOf(80, 67, 45, 34, 27, 23, 19, 17, 14, 11),
            3 to listOf(134, 67, 45, 34, 27, 23, 19, 17, 14, 11))
        val wrong = mutableListOf<String>()
        for ((dpr, want) in chrome) for ((i, t) in thickness.withIndex()) {
            val p = dev.nextnative.text.NNDashes.of("dashed", 400f * dpr, t.toFloat() * dpr)
            val n = p?.let { Math.round((400f * dpr + it[1]) / (it[0] + it[1])) } ?: 1
            if (n != want[i]) wrong.add("DPR $dpr ${t}px: $n (Chrome ${want[i]})")
        }
        check(wrong.isEmpty()) { "dashed decoration lines unlike Chrome's: $wrong" }
    }

    /** Root vars an entry overrides stay references in inline styles (tw-converter-fixes-on-device-fix): Radix Themes' P3
     *  palette is `<html>`'s entry under `ios` over the hex in :root; an inline `background: var(--amber-9)` took :root's
     *  value at style time. The Swift twin: Style/main.swift "Root vars an entry overrides". */
    private fun entryVars() {
        val t = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"vars":{"light":{"--c":"#ff0000","--d":"#0000ff","--e":"#00ff00"},"dark":{}},"initial":{},"fonts":{},"tags":{":root":[[1,"ios",{"--c":"color(display-p3 1 0.77 0.26 / 1)"}]]},"children":{},"keyframes":{},"unsupported":{},"classes":{"theme":[[2,"",{"--e":"#123456"}]]}}""".toByteArray())
        val got = t.substituteRootVars("var(--c) var(--d) var(--e)", false, true)
        check(got == "var(--c) #0000ff var(--e)" && t.readsLiveVar("var(--c)") && t.readsLiveVar("1px solid var(--e)") && !t.readsLiveVar("var(--d)")) {
            "root vars an entry overrides stay references: $got" }
    }

    /** Run-time sheets' @keyframes (edge-sileo-native: sileo's header blur-fade and spinner; runtime/web/sheets.js):
     *  defined by name, an appended sheet's over the build's, a prepended sheet's only where the build has none. The
     *  Swift twin: Style/main.swift "Run-time sheets' @keyframes". */
    private fun runtimeKeyframes() {
        val t = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},"tags":{},"children":{},"keyframes":{"fade":[[1,{"opacity":0.5}]],"pulse":[[1,{"opacity":0.5}]]},"unsupported":{},"classes":{}}""".toByteArray())
        t.setRuntimeSheets("""{"tags":{},"classes":{},"children":{},"descendants":{},"keyframes":"{\"sileo-spin\":[[1,{\"transform\":\"rotate(360deg)\"}]],\"pulse\":[[1,{\"opacity\":\"0\"}]]}","keyframesBefore":"{\"fade\":[[1,{\"opacity\":\".25\"}]],\"pre\":[[0,{\"opacity\":\"0\"}],[1,{\"opacity\":\"1\"}]]}"}""")
        check(t.keyframes["sileo-spin"]?.size == 1 && t.keyframes["sileo-spin"]!![0].decls.any { it.prop == NNProp.transform }) {
            "a run-time sheet's @keyframes defined: ${t.keyframes["sileo-spin"]}" }
        check(t.keyframes["pre"]?.map { it.offset } == listOf(0.0, 1.0)) { "a prepended sheet's @keyframes of a new name defined" }
        check(t.keyframes["fade"]?.firstOrNull()?.decls?.firstOrNull()?.value?.number == 0.5) { "a prepended sheet's @keyframes lose to the build's: ${t.keyframes["fade"]}" }
        check(t.keyframes["pulse"]?.firstOrNull()?.decls?.firstOrNull()?.value?.number == 0.0) { "an appended sheet's @keyframes win over the build's: ${t.keyframes["pulse"]}" }
        // a run-time sheet's @keyframes text going A -> B -> A (a <style> whose text follows state): A applies again
        // (edge-sileo-native fix; Swift twin: Tests/Style)
        fun sheet(v: String) = "{\"tags\":{},\"classes\":{},\"children\":{},\"descendants\":{},\"keyframes\":\"{\\\"grow\\\":[[1,{\\\"opacity\\\":\\\"" + v + "\\\"}]]}\"}"
        fun now() = t.keyframes["grow"]?.firstOrNull()?.decls?.firstOrNull()?.value?.number
        t.setRuntimeSheets(sheet("0.4")); val a = now()
        t.setRuntimeSheets(sheet("0.7")); val b = now()
        t.setRuntimeSheets(sheet("0.4")); val c = now()
        check(a == 0.4 && b == 0.7 && c == 0.4) { "@keyframes A -> B -> A: $a $b $c" }
    }

    /** An inline font-family reading a var() an element sets (halo-font-picker): next/font's variable class on <html>
     *  (also a root var, as the converter files it), an ancestor's inline one, a missing one (inherited). The Swift twin:
     *  Style/main.swift "An inline font-family reading". */
    private fun inlineFamilyVars() {
        val t = NNStyleTable("""{"v":1,"rem":16,"inherited":["fontFamily"],"vars":{"light":{"--f":"\"Geist\", \"Geist Fallback\""},"dark":{}},"initial":{},"fonts":{"Geist":{"faces":[{"weight":[100,900],"style":"normal","files":[{"url":"fonts/g.woff2"}]}]}},"tags":{},"children":{},"keyframes":{},"unsupported":{},"classes":{"v":[[1,"",{"--f":"\"Geist\", \"Geist Fallback\""}]]}}""".toByteArray())
        val env = NNStyleEnv(false, 402.0, 874.0)
        val html = NNStyleResolver.compute(t.rules("html", "v"), inline = NNInlineStyle.decls(mapOf("fontFamily" to "Georgia")), inlineVars = mapOf("--own" to "Menlo"), table = t, env = env, parent = null)
        fun family(text: String, presentation: Boolean = false): String? {
            val raw = t.substituteRootVars(text, false, NNInlineStyle.keepsVars("fontFamily") || t.readsLiveVar(text))
            val decls = if (presentation) NNInlineStyle.presentation(mapOf("fontFamily" to text), "text", t.fonts) else NNInlineStyle.decls(mapOf("fontFamily" to raw), t.fonts)
            return NNStyleResolver.compute(t.rules("span", ""), inline = decls, table = t, env = env, parent = html)[NNProp.fontFamily].keyword
        }
        val got = listOf(family("var(--f), system-ui, sans-serif"), family("var(--own)"), family("var(--none)"), family("var(--none, Georgia)"), family("var(--f)", presentation = true))
        check(got == listOf("Geist", "Menlo", "Georgia", "Georgia", "Geist")) { "inline font-family vars: $got" }
    }

    /** Route-scoped sheets ([NNStyleTable.loadSheets]): the G16 repro's a.css / b.css
     *  (route groups' `:root { --scope-bg }`) and a sheet of one root layout (r.css), as the converter tags them
     *  (fixtures/route-sheets.json; the Swift twin: Style/main.swift "Route-scoped sheets"). */
    private fun routeSheets(here: File, plain: NNStyleTable) {
        val json = File(here, "route-sheets.json").readBytes()
        var rs = NNStyleTable(json)
        val env = NNStyleEnv(false, 402.0, 874.0)
        fun box(cls: String): NNComputedStyle {
            val html = NNStyleResolver.compute(rs.rules("html", ""), table = rs, env = env, parent = null)
            return NNStyleResolver.compute(rs.rules("div", cls), table = rs, env = env, parent = html)
        }
        val gray = listOf(229.0, 231.0, 235.0, 255.0); val red = listOf(255.0, 0.0, 0.0, 255.0)
        val green = listOf(0.0, 255.0, 0.0, 255.0); val blue = listOf(18.0, 52.0, 86.0, 255.0)
        fun step(hrefs: List<String>, whole: Boolean, changes: Boolean, bg: List<Double>, border: Double, other: List<Double>, what: String) {
            val changed = rs.loadSheets(hrefs, whole)
            val s = box("scoped"); val o = box("other")
            val width = s[NNProp.borderTopWidth].number ?: 0.0
            check(changed == changes && rgba(s[NNProp.backgroundColor]) == bg && width == border && rgba(o[NNProp.color]) == other) {
                "route sheets $what: changed $changed, bg ${rgba(s[NNProp.backgroundColor])}, border ${s[NNProp.borderTopWidth]}, other ${rgba(o[NNProp.color])}, loaded ${rs.loadedSheets.sorted()}"
            }
        }
        val a = "/_next/static/chunks/a.css"; val b = "/_next/static/chunks/b.css"; val r = "/_next/static/chunks/r.css"
        check(rgba(box("scoped")[NNProp.backgroundColor]) == gray) { "route sheets: none loaded: the fallback" }
        //'s six steps as Chrome shows them (a fresh table: a full load)
        step(listOf("$a?dpl=1"), true, true, red, 0.0, blue, "1 full load a")
        step(listOf(b), false, true, green, 0.0, green, "2 nav -> b")
        step(listOf(a), false, false, green, 0.0, green, "3 nav -> a (b inserted later)")
        rs = NNStyleTable(json)
        step(listOf(b), true, true, green, 0.0, green, "4 full load b")
        step(listOf(a), false, true, red, 0.0, green, "5 nav -> a (a inserted later)")
        step(listOf(b), false, false, red, 0.0, green, "6 nav -> b")
        // a root layout's own sheet (r.css): a whole tree with other root sheets starts the set again
        step(listOf("https://cdn.example/x/_next/static/chunks/a.css", r), true, true, red, 2.0, blue, "another root layout: the set starts again")
        step(listOf(r, b), true, true, green, 2.0, green, "the same root layout's whole tree adds")
        step(listOf(a), true, true, red, 0.0, blue, "back to a root layout without r.css")
        // another root layout starts a new set: the tree it replaced keeps its own (NNDocument: going back shows it with it)
        val kept = rs.sheets
        step(listOf(b, r), true, true, green, 2.0, green, "another root layout once more")
        check(rs.sheets !== kept && rs.loadedSheets == setOf(1, 2)) { "route sheets: another root layout: a new set" }
        rs.sheets = kept
        check(rgba(box("scoped")[NNProp.backgroundColor]) == red && (box("scoped")[NNProp.borderTopWidth].number ?: 0.0) == 0.0 && rs.loadedSheets == setOf(0)) {
            "route sheets: the kept set applies as before: ${rs.loadedSheets.sorted()}"
        }
        rs.resetSheets()
        check(rs.loadedSheets.isEmpty() && rgba(box("scoped")[NNProp.backgroundColor]) == gray) { "route sheets: a full load (resetSheets) drops them" }
        check(!plain.hasScopedSheets && !plain.loadSheets(listOf("/_next/static/chunks/a.css"), true)) { "a table without route-scoped sheets" }
        // A statement without rules in a.css fixes the layer order only if it was linked first.
        for (first in listOf("a.css", "b.css")) {
            rs = NNStyleTable(File(here, "route-layers.json").readBytes())
            rs.loadSheets(listOf(first), true)
            rs.loadSheets(listOf("b.css"), false)
            val sample = box("sample")
            check(rgba(sample[NNProp.color]) == (if (first == "b.css") red else green) &&
                rgba(sample[NNProp.backgroundColor]) == (if (first == "b.css") green else red)) { "route layer order after $first" }
        }
        // a next/dynamic import's sheet (styles.json sheetChunks, npm-sample-3 fix): b.css applies once a shown payload's
        // scripts name both chunks of the page that loads the import (p.js, q.js), after the payload's links; never on a
        // route without them
        val dynJson = String(json).replace("{\"v\":1,", "{\"v\":1,\"sheetChunks\":[[\"static/chunks/b.css\",\"static/chunks/p.js\",\"static/chunks/q.js\"]],").toByteArray()
        rs = NNStyleTable(dynJson)
        val p = "/_next/static/chunks/p.js"; val q = "/_next/static/chunks/q.js?dpl=1"
        fun bg() = rgba(box("scoped")[NNProp.backgroundColor])
        check(!rs.loadSheets(emptyList(), true, listOf(p, "/_next/static/chunks/other.js")) && bg() == gray) { "dynamic sheet: one of the page's chunks only: not applied" }
        check(rs.loadSheets(emptyList(), false, listOf(q, p)) && rs.loadedSheets == setOf(1) && bg() == green) { "dynamic sheet: the page's chunks: applied" }
        check(!rs.loadSheets(emptyList(), false, emptyList()) && bg() == green) { "dynamic sheet: kept on a route without it (until a full load)" }
        rs = NNStyleTable(dynJson)
        check(rs.loadSheets(listOf(a), true, listOf(p, q)) && bg() == green) { "dynamic sheet: inserted after the payload's links: ${bg()}" }
    }

    /** list-style-type through var() (wpt-content-3, css-pseudo marker-unicode-bidi-normal): a string is a string
     *  marker (JSON-quoted, as the converter writes it), a name a counter style. */
    /** Inherited custom properties (style/NNVarChain) and shared computed styles (style/NNSharedStyles), android-heap-per-box:
     *  lookups through a chain deeper than its bound, equality without copies, one object for equal styles (iOS's VarChains.swift). */
    private fun varChains() {
        val theme = HashMap((0 until 300).associate { "--t$it" to "$it" })
        var m: Map<String, String> = dev.nextnative.style.NNVarChain.of(theme, emptyMap())
        for (d in 1..20) m = dev.nextnative.style.NNVarChain.of(mapOf("--d$d" to "$d", "--t0" to "x$d"), m)
        check(m["--t299"] == "299" && m["--t0"] == "x20" && m["--d1"] == "1" && m["--d20"] == "20" && m["--none"] == null) { "var chain lookups" }
        check(m.size == 320 && HashMap(m) == m) { "var chain entries: ${m.size}" }
        val a = dev.nextnative.style.NNVarChain.of(mapOf("--a" to "1"), m)
        val b = dev.nextnative.style.NNVarChain.of(mapOf("--a" to "1"), m)
        val c = dev.nextnative.style.NNVarChain.of(mapOf("--a" to "2"), m)
        check(dev.nextnative.style.NNVarChain.same(a, b) && a == b && dev.nextnative.style.NNVarChain.shapeHash(a) == dev.nextnative.style.NNVarChain.shapeHash(b)) { "equally built chains" }
        check(!dev.nextnative.style.NNVarChain.same(a, c) && a != c && a == HashMap(a)) { "chains of other values" }
        val shared = dev.nextnative.style.NNSharedStyles()
        fun style(vars: Map<String, String>, listItem: Boolean = false) = NNComputedStyle.initial.also { it.inheritedVars = vars; it.listItem = listItem }
        val s = shared.share(style(a))
        check(shared.share(style(b)) === s) { "equal styles under equally built vars: one object" }
        check(shared.share(style(c)) !== s && shared.share(style(a, listItem = true)) !== s) { "other vars, a list item: not shared" }
        // contrarian-review-merge sec (track 6): hostile or broken CSS is bounded, legit values are not (the Swift twin:
        // ios/Tests/Style/VarChains.swift). MAIN expanded a doubling chain to 2^n chars and overflowed the stack on a
        // 20 000-deep calc((…))
        val css = dev.nextnative.style.NNCSSText
        val laughs = HashMap<String, String>().also { it["--v0"] = "x x" }
        for (k in 1..14) laughs["--v$k"] = "var(--v${k - 1}) var(--v${k - 1})"
        check(css.substitute("var(--v14)", { laughs[it] }, emptyMap()) == null) { "a 14-level var() doubling chain is invalid (step budget)" }
        check(css.substituteKnown("var(--v14)", laughs).length < 65_536) { "substituteKnown stops at the step budget too" }
        check(css.tokenize("calc(" + "(".repeat(20_000) + "1px" + ")".repeat(20_000) + ")").size == 1) { "a 20 000-deep calc((…)) tokenizes without overflowing the stack" }
        check(css.tokenize("min(".repeat(20_000) + "1px" + ")".repeat(20_000)).size == 1) { "20 000 nested functions tokenize without overflowing the stack" }
        val big = "url(data:image/svg+xml;base64," + "A".repeat(100_000) + ")"
        check(css.substitute("var(--bg)", { if (it == "--bg") big else null }, emptyMap())?.length == big.length) { "a 100 KB custom property substitutes" }
        val nested = css.tokenize("calc(" + "(".repeat(32) + "1px" + ")".repeat(32) + ")").firstOrNull()?.firstOrNull()
        check(nested is dev.nextnative.style.NNCSSText.Token.Function && nested.args.isNotEmpty()) { "32 nested parentheses keep their terms" }
        check(css.substitute(List(40) { "var(--s)" }.joinToString(" "), { if (it == "--s") "1px" else null }, emptyMap()) == List(40) { "1px" }.joinToString(" ")) { "40 references in one value" }
    }

    private fun markerTemplates() {
        val s = dev.nextnative.style.NNCSSText.plain(NNProp.listStyleType, "\"\u0627\u0644\"")
        val n = dev.nextnative.style.NNCSSText.plain(NNProp.listStyleType, "lower-alpha")
        check(s == NNStyleValue.Keyword("\"\u0627\u0644\"") && n == NNStyleValue.Keyword("lower-alpha")) { "list-style-type templates: $s, $n" }
    }

    /** tw-paint-and-grid-vars (the Swift twin: ios/Tests/Style/main.swift's block):
     *  `fill-current/50` / `stroke-current/50` / a stop's color-mix of currentcolor (an inherited one resolved with the child's
     *  color, as Chrome 157), `border-spacing-x-4 border-spacing-y-1` on one table (16 x 4), `grid-area: var(--grid-area)`. */
    private fun twPaintGridVars() {
        val t = NNStyleTable("""{"v": 1, "rem": 16, "inherited": ["color", "fill", "stroke", "borderSpacingX", "borderSpacingY"], "tags": {},
          "initial": {"--tw-border-spacing-x": "0", "--tw-border-spacing-y": "0"},
          "classes": {"ic": [[1, "", {"color": "#ff0000", "fill": {"${'$'}css": "color-mix(in oklab, currentcolor 50%, transparent)"},
                                      "stroke": {"${'$'}css": "color-mix(in oklab, currentcolor 30%, transparent)"}}]],
            "blue": [[2, "", {"color": "#0000ff"}]],
            "stop": [[3, "", {"color": "#00ff00", "stopColor": {"${'$'}css": "color-mix(in oklab,currentcolor 50%,transparent)"}}]],
            "bx": [[4, "", {"borderSpacingX": 16, "borderSpacingY": 0}], [4, "", {"--tw-border-spacing-x": "calc(4px * 4)", "borderSpacing": {"${'$'}css": "var(--tw-border-spacing-x) var(--tw-border-spacing-y)"}}]],
            "by": [[5, "", {"borderSpacingX": 0, "borderSpacingY": 4}], [5, "", {"--tw-border-spacing-y": "4px", "borderSpacing": {"${'$'}css": "var(--tw-border-spacing-x) var(--tw-border-spacing-y)"}}]],
            "ga": [[6, "", {"gridArea": {"${'$'}css": "var(--grid-area)"}}]],
            "gav": [[7, "", {"--grid-area": "2 / 1 / 3 / span 2"}]], "gan": [[8, "", {"--grid-area": "b"}]],
            "gaq": [[9, "", {"--grid-area": "'1 / 1 / span 1 / span 1'"}]], "ga5": [[10, "", {"--grid-area": "1 / 2 / 3 / 4 / 5"}]],
            "ga0": [[11, "", {"--grid-area": "0 / 1.5 / span 0 / 2px"}]], "gae": [[12, "", {"--grid-area": "1 / / 2"}]],
            "gaok": [[13, "", {"--grid-area": "-1 a / span 2 / SPAN b / auto"}]]}}""".toByteArray())
        val env = NNStyleEnv(false, 400.0, 800.0)
        fun style(tag: String, cls: String, parent: NNComputedStyle?) = NNStyleResolver.compute(t.rules(tag, cls), table = t, env = env, parent = parent)
        fun near(c: NNColor?, r: Double, g: Double, b: Double, a: Double) =
            c != null && Math.abs(c.r - r) < 0.004 && Math.abs(c.g - g) < 0.004 && Math.abs(c.b - b) < 0.004 && Math.abs(c.a - a) < 0.004
        val svg = style("svg", "ic", null); val path = style("path", "", svg); val bluePath = style("path", "blue", svg)
        check(near(svg[NNProp.fill].color, 1.0, 0.0, 0.0, 0.5) && near(svg[NNProp.stroke].color, 1.0, 0.0, 0.0, 0.3)) {
            "fill-current/50, stroke-current/30: ${svg[NNProp.fill]} ${svg[NNProp.stroke]}" }
        check(near(path[NNProp.fill].color, 1.0, 0.0, 0.0, 0.5) && near(bluePath[NNProp.fill].color, 0.0, 0.0, 1.0, 0.5)
            && near(bluePath[NNProp.stroke].color, 0.0, 0.0, 1.0, 0.3)) {
            "inherited fill-current/50 with the child's color (Chrome: blue at 50 %): ${path[NNProp.fill]} ${bluePath[NNProp.fill]} ${bluePath[NNProp.stroke]}" }
        val stop = style("stop", "stop", null)
        check(near(stop[NNProp.stopColor].color, 0.0, 1.0, 0.0, 0.5)) { "stop-color color-mix of currentcolor: ${stop[NNProp.stopColor]}" }
        val both = style("table", "bx by", null); val onlyX = style("table", "bx", null); val cell = style("td", "", both)
        check(both[NNProp.borderSpacingX] == NNStyleValue.Num(16.0) && both[NNProp.borderSpacingY] == NNStyleValue.Num(4.0)
            && onlyX[NNProp.borderSpacingX] == NNStyleValue.Num(16.0) && onlyX[NNProp.borderSpacingY] == NNStyleValue.Num(0.0)
            && cell[NNProp.borderSpacingY] == NNStyleValue.Num(4.0)) {
            "border-spacing-x-4 border-spacing-y-1 (Chrome 16 x 4): ${both[NNProp.borderSpacingX]} x ${both[NNProp.borderSpacingY]}, x only ${onlyX[NNProp.borderSpacingX]} x ${onlyX[NNProp.borderSpacingY]}" }
        val lines = style("div", "ga gav", null); val named = style("div", "ga gan", null); val unset = style("div", "ga", null)
        check(lines[NNProp.gridRowStart] == NNStyleValue.Num(2.0) && lines[NNProp.gridColumnStart] == NNStyleValue.Num(1.0)
            && lines[NNProp.gridRowEnd] == NNStyleValue.Num(3.0) && "${lines[NNProp.gridColumnEnd]}".contains("2")
            && "${named[NNProp.gridRowStart]}".contains("b") && "${named[NNProp.gridColumnEnd]}".contains("b")
            && unset[NNProp.gridRowStart] == NNStyleValue.Keyword("auto")) {
            "grid-area: var(--grid-area): ${lines[NNProp.gridRowStart]} ${lines[NNProp.gridColumnStart]} ${lines[NNProp.gridRowEnd]} ${lines[NNProp.gridColumnEnd]}; named ${named[NNProp.gridRowStart]} ${named[NNProp.gridColumnEnd]}; unset ${unset[NNProp.gridRowStart]}" }
        // tw-paint-and-grid-vars-fix: an invalid value is invalid at computed-value time (Chrome 157: auto x 4; MAIN took the
        // pieces as lines: the Radix Themes playground's quoted gridArea put its box in a third row); a valid one with a
        // negative line and a name, spans (SPAN too) and auto
        val four = listOf(NNProp.gridRowStart, NNProp.gridColumnStart, NNProp.gridRowEnd, NNProp.gridColumnEnd)
        val bad = listOf("gaq", "ga5", "ga0", "gae").map { style("div", "ga $it", null) }
        check(bad.all { s -> four.all { s[it] == NNStyleValue.Keyword("auto") } }) {
            "invalid --grid-area (quoted, five parts, 0 / 1.5 / span 0 / 2px, an empty part; Chrome auto x 4): ${bad.map { s -> four.joinToString(" ") { "${s[it]}" } }}" }
        val ok = style("div", "ga gaok", null)
        check(ok[NNProp.gridRowStart] == NNCSSText.gridLine("-1 a") && ok[NNProp.gridColumnStart] == NNStyleValue.Obj(mapOf("span" to NNStyleValue.Num(2.0)))
            && ok[NNProp.gridRowEnd] == NNCSSText.gridLine("span b") && ok[NNProp.gridColumnEnd] == NNStyleValue.Keyword("auto")) {
            "grid-area: -1 a / span 2 / SPAN b / auto: ${four.map { "${ok[it]}" }}" }
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val here = File(if (args.isNotEmpty()) args[0] else "fixtures")
        val table = NNStyleTable(File(here, "styles.json").readBytes())
        breakAllPairs(here)
        autoQuotes()
        decorationDashes()
        routeSheets(here, table)
        entryVars()
        runtimeKeyframes()
        inlineFamilyVars()
        markerTemplates()
        varChains()
        // A layer length with font units needs the later pass. A shadow uses the resolved color.
        run {
            val t = NNStyleTable(File(here, "template-passes.json").readBytes())
            val s = NNStyleResolver.compute(t.rules("div", "probe"), table = t, env = NNStyleEnv(false, 402.0, 874.0), parent = null)
            check(s[NNProp.paddingLeft].number == 12.0 && rgba(s[NNProp.color]) == listOf(38.0, 72.0, 153.0, 255.0)
                && s[NNProp.backgroundColor] == s[NNProp.color]) { "template lengths and colors" }
            check(s[NNProp.backgroundSize] == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Num(12.0), NNStyleValue.Num(32.0)))))) {
                "layer template: ${s[NNProp.backgroundSize]}"
            }
            val shadow = (s[NNProp.boxShadow].list?.firstOrNull() as? NNStyleValue.Obj)?.members
            check(shadow?.get("blur")?.number == 12.0 && shadow["color"] == s[NNProp.color]) { "shadow template: $shadow" }
        }
        twPaintGridVars()
        // CSS Fonts 4 §5.2 weight matching (NNFontMatch; the Swift twin's Style checks NNFontRegistry.weightRank): MAIN
        // took the nearest face, the first of a tie
        for ((weights, d, want) in listOf(Triple(listOf(400.0, 700.0), 600.0, 700.0), Triple(listOf(400.0, 700.0), 550.0, 700.0),
                Triple(listOf(400.0, 600.0), 500.0, 400.0), Triple(listOf(300.0, 500.0), 400.0, 500.0), Triple(listOf(200.0, 400.0), 300.0, 200.0),
                Triple(listOf(400.0, 700.0), 500.0, 400.0), Triple(listOf(100.0, 900.0), 500.0, 100.0), Triple(listOf(500.0, 700.0), 450.0, 500.0))) {
            val got = dev.nextnative.style.NNFontMatch.select(weights.map { NNFontFace(it..it, false, emptyList()) }, d, false)!!.weight.start
            check(got == want) { "font matching $weights at $d: $got, CSS $want" }
        }
        // a variable face (100-900) and an italic one: the upright range holds the weight
        check(dev.nextnative.style.NNFontMatch.select(listOf(NNFontFace(400.0..400.0, true, emptyList()), NNFontFace(100.0..900.0, false, emptyList())), 500.0, false)!!.weight.start == 100.0) { "variable face" }
        // font-stretch matching (CSS Fonts 4 §5.2: narrower first at or below 100 %, wider first above; the Swift twin's Style checks)
        for ((widths, d, want) in listOf(Triple(listOf(75.0, 100.0, 125.0), 87.5, 75.0), Triple(listOf(75.0, 100.0, 125.0), 112.5, 125.0),
                Triple(listOf(75.0, 125.0), 100.0, 75.0), Triple(listOf(100.0, 125.0), 87.5, 100.0), Triple(listOf(50.0, 75.0), 150.0, 75.0))) {
            val got = dev.nextnative.style.NNFontMatch.select(widths.map { NNFontFace(400.0..400.0, false, emptyList(), stretch = it..it) }, 400.0, false, d)!!.stretch.start
            check(got == want) { "width matching $widths at $d: $got, CSS $want" }
        }

        fun walk(node: Map<String, Any?>, parent: NNComputedStyle?, parentTag: String?, env: NNStyleEnv, envName: String, path: String) {
            val tag = node["tag"] as String
            val cls = NNJSON.asStringList(node["cls"])!!
            val rules = table.rules(tag, cls.joinToString(" "))
            val c = NNStyleResolver.compute(rules, inline = inlineDecls(tag, cls, parentTag), table = table, env = env, parent = parent)
            compare(c, NNJSON.asObject(node["expected"])!!, path, envName)
            for ((i, child) in NNJSON.asObjectList(node["children"])!!.withIndex()) {
                walk(child, c, tag, env, envName, "$path > ${child["tag"]}[$i]")
            }
        }

        for (name in listOf("iphone17pro-light", "iphone17pro-dark", "landscape-dark", "ipad-light")) {
            val fixture = NNJSON.asObject(NNJSON.parse(File(here, "$name.json").readBytes()))!!
            val e = NNJSON.asObject(fixture["env"])!!
            val env = NNStyleEnv(e["scheme"] as String == "dark", NNJSON.asDouble(e["width"])!!, NNJSON.asDouble(e["height"])!!)
            walk(NNJSON.asObject(fixture["tree"])!!, null, null, env, name, "html")
        }
        val fixtureChecks = checked

        // MARK: - Hover / pressed states (expected values from conformance/hover.mjs, styles.md §6)

        val deploy = "flex h-12 w-full items-center justify-center gap-2 rounded-full bg-foreground px-5 text-background transition-colors hover:bg-[#383838] dark:hover:bg-[#ccc] md:w-[158px]"
        val docs = "flex h-12 w-full items-center justify-center rounded-full border border-solid border-black/[.08] px-5 transition-colors hover:border-transparent hover:bg-black/[.04] dark:border-white/[.145] dark:hover:bg-[#1a1a1a] md:w-[158px]"
        for ((dark, cls, bg, border) in listOf(Quad(false, deploy, "#383838", null), Quad(true, deploy, "#cccccc", null),
            Quad(false, docs, "#0000000a", "#00000000"), Quad(true, docs, "#1a1a1a", null))) {
            val env = NNStyleEnv(dark, 1024.0, 900.0)
            val parent = NNComputedStyle.initial
            parent[NNProp.color] = NNStyleValue.Color(NNColor.fromHex(if (dark) "#ededed" else "#171717")!!)
            val c = NNStyleResolver.compute(table.rules("a", cls), table = table, env = env, state = NNElementState.hover, parent = parent)
            check(c[NNProp.backgroundColor] == NNStyleValue.Color(NNColor.fromHex(bg)!!)) { "hover ${if (dark) "dark" else "light"} bg: ${c[NNProp.backgroundColor]} != $bg" }
            if (border != null) check(c[NNProp.borderTopColor] == NNStyleValue.Color(NNColor.fromHex(border)!!)) { "hover border: ${c[NNProp.borderTopColor]}" }
            val idle = NNStyleResolver.compute(table.rules("a", cls), table = table, env = env, parent = parent)
            check(idle[NNProp.backgroundColor] != c[NNProp.backgroundColor]) { "hover must change the background" }
            check(table.rules("a", cls).dependency.contains(NNStyleDependency.state)) { "hover classes must report a state dependency" }
        }

        // MARK: - Inline styles (Next's built-in 404 page) and cascade order of shorthands

        val env = NNStyleEnv(false, 402.0, 874.0)
        val inline = NNInlineStyle.decls(mapOf("display" to "inline-block", "margin" to "0 20px 0 0", "padding" to "0 23px 0 0", "fontSize" to 24,
            "fontWeight" to 500, "lineHeight" to "49px", "height" to "100vh", "marginTop" to 4,
            "fontFamily" to "system-ui,\"Segoe UI\",Roboto,Helvetica,Arial,sans-serif",
            "borderRight" to "1px solid rgba(0,0,0,.3)"), table.fonts)
        val h = NNStyleResolver.compute(table.rules("h1", "next-error-h1"), inline = inline, table = table, env = env, parent = NNComputedStyle.initial)
        check(h[NNProp.marginRight] == NNStyleValue.Num(20.0) && h[NNProp.marginTop] == NNStyleValue.Num(4.0) && h[NNProp.paddingRight] == NNStyleValue.Num(23.0)) {
            "inline margin/padding: ${h[NNProp.marginRight]} ${h[NNProp.marginTop]}"
        }
        check(h[NNProp.fontSize] == NNStyleValue.Num(24.0) && h.lineHeightPx == 49.0 && h.fontWeight == 500.0) { "inline font: ${h[NNProp.fontSize]} ${h[NNProp.lineHeight]}" }
        check(h[NNProp.height] == NNStyleValue.Num(874.0) && h.display == "inline-block" && h[NNProp.fontFamily] == NNStyleValue.Keyword("system")) {
            "inline height/display/font: ${h[NNProp.height]} ${h[NNProp.fontFamily]}"
        }
        check(h[NNProp.borderRightWidth] == NNStyleValue.Num(1.0) && h[NNProp.borderRightColor].color?.let { Math.abs(it.a - 0.3) < 0.01 } == true) {
            "inline border: ${h[NNProp.borderRightColor]}"
        }
        check(NNInlineStyle.decls(mapOf("lineHeight" to 1.5)).firstOrNull()?.value == NNStyleValue.Multiplier(1.5)) { "unitless inline lineHeight" }
        check(NNInlineStyle.decls(mapOf("WebkitBackgroundClip" to "text")).let { it == NNInlineStyle.decls(mapOf("backgroundClip" to "text")) && it.firstOrNull()?.prop == NNProp.backgroundClip }) { "inline WebkitBackgroundClip is background-clip (lost-rechecks-1130)" }
        // A shorthand re-parsed after var() substitution still has to resolve the size against the viewport.
        for ((size, want) in listOf("clamp(32px, 3.3vw, 44px)" to 32.0, "calc(10vw / 2)" to 20.1)) {
            val decls = NNInlineStyle.decls(mapOf("font" to "600 $size/1.5 system-ui"))
            val styled = NNStyleResolver.compute(table.rules("div", ""), inline = decls, table = table, env = env, parent = null)
            check(kotlin.math.abs(styled.fontSize - want) < 0.001 && styled.fontWeight == 600.0 && styled[NNProp.lineHeight] == NNStyleValue.Multiplier(1.5)) {
                "font shorthand $size resolved to ${styled.fontSize}"
            }
        }
        // layout-small-crashes (main.swift's twin): font "/ 1.5 Inter" dropped (STYLE-9), a lone `calc(` width a keyword (MAIN threw
        // StringIndexOutOfBounds, STYLE-5), <ol start> / <li value> by HTML's rules for parsing integers (LAYOUT-6)
        check(NNInlineStyle.decls(mapOf("font" to "/ 1.5 Inter")).isEmpty()) { "font '/ 1.5 Inter' is dropped: ${NNInlineStyle.decls(mapOf("font" to "/ 1.5 Inter"))}" }
        check(NNInlineStyle.decls(mapOf("width" to "calc(")).firstOrNull()?.value == NNStyleValue.Keyword("calc(")) { "a lone calc( width: ${NNInlineStyle.decls(mapOf("width" to "calc("))}" }
        val htmlIntegers = listOf<Pair<NNValue, Long?>>(NNValue.Number(1e20) to null, NNValue.Number(3e9) to null, NNValue.Number(-3e9) to null,
            NNValue.Number(2147483647.0) to 2147483647L, NNValue.Number(-2147483648.0) to -2147483648L, NNValue.Number(Double.NaN) to null,
            NNValue.Number(Double.POSITIVE_INFINITY) to null, NNValue.Number(2.5) to 2L, NNValue.Number(-2.5) to -2L, NNValue.Number(1.5e21) to 1L,
            NNValue.Str("3000000000") to null, NNValue.Str(" 12abc") to 12L, NNValue.Str("+7") to 7L, NNValue.Str("-0") to 0L,
            NNValue.Str("000000000000003") to 3L, NNValue.Str("abc") to null, NNValue.Str("") to null, NNValue.Str("\t-5") to -5L, NNValue.Str("1e20") to 1L)
        for ((text, want) in listOf("large" to NNStyleValue.Num(18.0), "smaller" to NNStyleValue.Em(0.8333), "x-small" to NNStyleValue.Num(10.0))) {
            val out = NNInlineStyle.presentation(mapOf("font-size" to text), "text")
            check(out.lastOrNull { it.prop == NNProp.fontSize }?.value == want) { "svg font-size=$text: $out, $want expected (STYLE-8)" }
        }
        for ((v, want) in htmlIntegers) check(NNCounters.htmlInteger(v) == want) { "htmlInteger($v) = ${NNCounters.htmlInteger(v)}, $want expected" }
        // layout-small-crashes §4 (main.swift's twin): values past the integer range; Chrome 157 as the oracle (scripts/big/chrome.txt).
        // MAIN: <font size> took the first 4 digits (48 px; Chrome 10 / 16 / 16), repeat(1e20, 1fr) ran out of memory (Int.MAX tracks)
        for ((v, want) in listOf<Pair<NNValue, Double>>(NNValue.Number(1e20) to 10.0, NNValue.Str("100000000000000000000") to 10.0,
                NNValue.Str("+100000000000000000000") to 16.0, NNValue.Str("-100000000000000000000") to 16.0, NNValue.Number(2147483647.0) to 48.0,
                NNValue.Str("2147483648") to 10.0, NNValue.Number(1e21) to 10.0, NNValue.Number(-2.0) to 10.0, NNValue.Number(5.0) to 24.0,
                NNValue.Str("+2") to 24.0, NNValue.Str("0007") to 48.0)) {
            check(NNInlineStyle.legacyFontSize(v) == want) { "<font size=$v>: ${NNInlineStyle.legacyFontSize(v)}, Chrome $want" }
        }
        check(NNInlineStyle.legacyFontSize(NNValue.Number(Double.POSITIVE_INFINITY)) == null && NNInlineStyle.legacyFontSize(NNValue.Str("x")) == null) { "<font size=Infinity / x>: no size" }
        for (key in listOf("borderImageWidth", "borderImageOutset")) {
            val big = NNInlineStyle.decls(mapOf(key to 1e20)).firstOrNull()?.value
            val inf = NNInlineStyle.decls(mapOf(key to Double.POSITIVE_INFINITY))
            check(big?.list?.size == 4 && big.list?.first() == NNStyleValue.Keyword("9223372036854775807x")) { "$key 1e20: $big" }
            check(inf.isEmpty()) { "$key Infinity is invalid (Chrome): $inf" }
        }
        check(NNInlineStyle.decls(mapOf("overflowClipMargin" to "1e20px")).firstOrNull()?.value == NNStyleValue.Keyword("padding-box 9223372036854775807px")) {
            "overflowClipMargin 1e20px: ${NNInlineStyle.decls(mapOf("overflowClipMargin" to "1e20px"))}"
        }
        check(NNInlineStyle.decls(mapOf("overflowClipMargin" to "Infinitypx")).isEmpty()) { "overflowClipMargin Infinitypx is invalid (Chrome)" }
        val repeated = NNInlineStyle.decls(mapOf("gridTemplateColumns" to "repeat(1e20, 1fr)")).firstOrNull()?.value?.list
        check(repeated?.size == 10000 && repeated.first() == NNStyleValue.Keyword("1fr")) { "repeat(1e20, 1fr): ${repeated?.size} tracks, 10000 expected" }
        check(NNInlineStyle.decls(mapOf("gridTemplateRows" to "repeat(3, 1e20fr)")).firstOrNull()?.value == NNStyleValue.Lst(List(3) { NNStyleValue.Keyword("9223372036854775807fr") })) {
            "1e20fr: ${NNInlineStyle.decls(mapOf("gridTemplateRows" to "repeat(3, 1e20fr)"))}"
        }
        check(NNInlineStyle.decls(mapOf("gridAutoColumns" to "repeat(1e20, 1fr)")).firstOrNull()?.value?.list == null && NNInlineStyle.decls(mapOf("gridAutoRows" to "repeat(2, 10px)")).firstOrNull()?.value?.list == null) {
            "repeat() in grid-auto-* is invalid (Chrome): ${NNInlineStyle.decls(mapOf("gridAutoRows" to "repeat(2, 10px)"))}"
        }
        check(NNInlineStyle.decls(mapOf("gridAutoRows" to "10px 1fr")).firstOrNull()?.value == NNStyleValue.Lst(listOf(NNStyleValue.Num(10.0), NNStyleValue.Keyword("1fr")))) { "grid-auto-rows 10px 1fr" }

        // MARK: - Font features (NNFontFeatures): inherited longhands, font-kerning first, font-feature-settings last, `font` resets

        val ffTable = NNStyleTable("""{"v":1,"rem":16,"inherited":["fontVariantNumeric","fontVariantCaps","fontKerning","fontFeatureSettings"],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},"tags":{},"children":{},"keyframes":{},"unsupported":{},"classes":{}}""".toByteArray())
        fun ffStyle(style: Map<String, Any>, parent: NNComputedStyle) =
            NNStyleResolver.compute(ffTable.rules("span", ""), inline = NNInlineStyle.decls(style), table = ffTable, env = env, parent = parent)
        fun ffText(s: NNComputedStyle) = NNFontFeatures.of(s).joinToString(",") { "${it.first}=${it.second}" }
        val ffParent = ffStyle(mapOf("fontVariantNumeric" to "oldstyle-nums", "fontKerning" to "none"), NNComputedStyle.initial)
        val ffChild = ffStyle(mapOf("fontVariantCaps" to "small-caps", "fontFeatureSettings" to "\"smcp\" off, 'ss01'"), ffParent)
        check(ffText(ffChild) == "kern=0,smcp=0,onum=1,ss01=1") { "font features: ${ffText(ffChild)}" }
        check(ffText(ffStyle(mapOf("font" to "small-caps 12px serif"), ffParent)) == "smcp=1") { "font features after `font`: ${ffText(ffStyle(mapOf("font" to "small-caps 12px serif"), ffParent))}" }
        check(ffText(ffStyle(mapOf("fontVariant" to "none all-small-caps"), ffParent)) == "kern=0,onum=1") { "invalid font-variant kept the parent's" }
        check(ffText(ffStyle(mapOf("fontVariantLigatures" to "none"), NNComputedStyle.initial)) == "liga=0,clig=0,dlig=0,hlig=0,calt=0") { "font-variant-ligatures: none" }
        check(NNFontFeatures.of(NNComputedStyle.initial).isEmpty()) { "no features by default" }
        // wpt-text-5: font-variant's historical-forms (hist), the inline font-size-adjust / font-stretch values, alternates per family
        check(ffText(ffStyle(mapOf("fontVariant" to "historical-forms small-caps"), NNComputedStyle.initial)) == "smcp=1,hist=1") { "historical-forms" }
        val adjusted = ffStyle(mapOf("fontSizeAdjust" to "ic-width 1.5", "fontStretch" to "semi-expanded", "lineBreak" to "anywhere"), NNComputedStyle.initial)
        check(adjusted[NNProp.fontSizeAdjust].keyword == "ic-width 1.5" && adjusted[NNProp.fontStretch].number == 112.5 && adjusted[NNProp.lineBreak].keyword == "anywhere") { "inline font-size-adjust / font-stretch / line-break" }
        check(ffStyle(mapOf("fontSizeAdjust" to "0.5"), NNComputedStyle.initial)[NNProp.fontSizeAdjust].keyword == "ex-height 0.5") { "font-size-adjust's default metric" }
        val altStyle = NNComputedStyle.initial.copy()
        altStyle[NNProp.fontVariantAlternates] = NNStyleValue.Keyword("\"hist\" 1;fwf=\"salt\" 3;other=\"ss01\" 1")
        check(NNFontFeatures.of(altStyle, "FWF").map { "${it.first}=${it.second}" } == listOf("hist=1", "salt=3")) { "alternates of the drawing family" }
        check(NNFontFeatures.of(altStyle, "x").map { "${it.first}=${it.second}" } == listOf("hist=1")) { "alternates of another family" }
        // the default fixed font's 13 px is the bare generic monospace's only (Blink, WebKit; the converter's resolveFontFamily)
        val monoSizes = listOf("monospace", "monospace, monospace", "monospace, serif", "Consolas, monospace", "Menlo, monospace")
            .map { ffStyle(mapOf("fontFamily" to it), NNComputedStyle.initial)[NNProp.fontSize].number ?: -1.0 }
        check(monoSizes == listOf(13.0, 16.0, 16.0, 16.0, 16.0)) { "default fixed font size only for the bare generic: $monoSizes" }
        // the generic serif stays a keyword of its own, not Times New Roman (its CJK fallback is the language's serif face;
        // wpt-text-5-resume fix, the converter's GENERIC_FAMILIES)
        val serifStacks = listOf("serif", "Georgia, serif", "Georgia, 'Times New Roman', serif", "Times New Roman")
            .map { ffStyle(mapOf("fontFamily" to it), NNComputedStyle.initial)[NNProp.fontFamily].keyword ?: "-" }
        check(serifStacks == listOf("serif", "Georgia,serif", "Georgia,Times New Roman,serif", "Times New Roman")) { "generic serif: $serifStacks" }

        // MARK: - Rows of a virtual list: structural selectors count all rows, built or not (styleSiblingPosition)

        class ListRow(index: Int, count: Int) : NNStyleNode {
            override val styleSiblingPosition = NNSiblingPosition(index, count)
            override val styleTag = "li"
            override fun hasClass(name: String) = name == "odd:bg-zinc-50" || name == "last:text-blue-600"
            override fun styleAttribute(name: String): String? = null
            override val styleState get() = NNElementState.none
            override val styleParent: NNStyleNode? get() = null
            override val styleChildren: List<NNStyleNode> get() = emptyList()
        }
        val lab = NNStyleTable(File(here, "styles-lab.json").readBytes())
        for ((index, odd, last) in listOf(Triple(0, true, false), Triple(5_001, false, false), Triple(9_998, true, false), Triple(9_999, false, true))) {
            val row = ListRow(index, 10_000)
            val c = NNStyleResolver.compute(lab.rules("li", "odd:bg-zinc-50 last:text-blue-600"), table = lab, env = env, node = row,
                parent = NNComputedStyle.initial)
            check((c[NNProp.backgroundColor] == NNStyleValue.Color(NNColor.fromHex("#fafafa")!!)) == odd &&
                (c[NNProp.color] == NNStyleValue.Color(NNColor.fromHex("#155dfc")!!)) == last) {
                "virtual row $index of 10000: odd $odd, last $last; got ${c[NNProp.backgroundColor]} ${c[NNProp.color]}"
            }
        }

        // Tables: `border-spacing` shorthand inline, `vertical-align: inherit` (the UA's td) takes the row's value.
        // CSS-wide keywords in a style attribute (wpt-style-attr): `all: initial` resets every property but direction and
        // unicode-bidi (Cascade 4 §3.2); `unset` inherits an inherited property and resets the others
        val rtlParent = NNComputedStyle.initial
        rtlParent[NNProp.direction] = NNStyleValue.Keyword("rtl"); rtlParent[NNProp.color] = NNStyleValue.Color(NNColor.fromHex("#ff0000")!!)
        rtlParent[NNProp.width] = NNStyleValue.Num(50.0)
        val allInitial = NNStyleResolver.compute(table.rules("div", ""), inline = NNInlineStyle.decls(mapOf("all" to "initial")), table = table, env = env, parent = rtlParent)
        val allDecls = NNInlineStyle.decls(mapOf("all" to "initial"))
        check(allDecls.none { it.prop == NNProp.direction || it.prop == NNProp.unicodeBidi } && allDecls.size == NNProp.allCases.size - 3 && allInitial[NNProp.display] == NNStyleValue.Keyword("inline") &&
            allInitial[NNProp.color] == NNProp.initial[NNProp.color.ordinal]) {
            "inline all: initial: direction ${allInitial[NNProp.direction]} display ${allInitial[NNProp.display]} color ${allInitial[NNProp.color]}"
        }
        // `all` first in the object: the keys after it apply over it (source order): `{all: unset, display: block}`
        val allFirst = NNStyleResolver.compute(table.rules("div", ""), inline = NNInlineStyle.decls(mapOf("all" to "unset", "display" to "block", "width" to "40px")),
            table = table, env = env, parent = rtlParent)
        check(allFirst[NNProp.display] == NNStyleValue.Keyword("block") && allFirst[NNProp.width] == NNStyleValue.Num(40.0)) { "inline all first: ${allFirst[NNProp.display]} ${allFirst[NNProp.width]}" }
        // wpt-values-cascade-3: a style object's declarations in source order (CSSOM; React DOM sets its keys in order): a
        // shorthand sets its longhands where it is, the last declaration of a longhand wins; `!important` above both
        run {
            fun ordered(vararg raw: Pair<String, Any>) =
                NNStyleResolver.compute(table.rules("div", ""), inline = NNInlineStyle.decls(linkedMapOf(*raw)), table = table, env = env, parent = NNComputedStyle.initial)
            val red = NNStyleValue.Color(NNColor.fromHex("#ff0000")!!)
            val blue = NNStyleValue.Color(NNColor.fromHex("#0000ff")!!)
            check(ordered("marginTop" to 8, "margin" to 0)[NNProp.marginTop] == NNStyleValue.Num(0.0)) { "inline order: marginTop then margin: ${ordered("marginTop" to 8, "margin" to 0)[NNProp.marginTop]}" }
            check(ordered("margin" to 0, "marginTop" to 8)[NNProp.marginTop] == NNStyleValue.Num(8.0)) { "inline order: margin then marginTop" }
            val bc = ordered("borderTopColor" to "red", "border" to "1px solid blue")
            val cb = ordered("border" to "1px solid blue", "borderTopColor" to "red")
            check(bc[NNProp.borderTopColor] == blue && cb[NNProp.borderTopColor] == red && cb[NNProp.borderLeftColor] == blue) {
                "inline order: borderTopColor / border: ${bc[NNProp.borderTopColor]} ${cb[NNProp.borderTopColor]}"
            }
            check(ordered("borderTop" to "2px solid red", "border" to "1px solid blue")[NNProp.borderTopWidth] == NNStyleValue.Num(1.0)
                && ordered("border" to "1px solid blue", "borderTop" to "2px solid red")[NNProp.borderTopWidth] == NNStyleValue.Num(2.0)) { "inline order: borderTop / border" }
            check(ordered("color" to "blue", "all" to "initial")[NNProp.color] == NNProp.initial[NNProp.color.ordinal]) { "inline order: color then all" }
            check(ordered("marginTop" to "8px !important", "margin" to 0)[NNProp.marginTop] == NNStyleValue.Num(8.0)) { "inline order: an important longhand before its shorthand" }
            // `attr(name, "fallback")` in template text (Tailwind's `content: var(--tw-content)`) as the converter writes it
            check(NNCSSText.content(NNCSSText.tokenize("attr(icon, \"* \")")) == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("attr"), NNStyleValue.Keyword("icon"), NNStyleValue.Keyword("\"* \"")))))
                && NNCSSText.content(NNCSSText.tokenize("attr(data-x)")) == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("attr"), NNStyleValue.Keyword("data-x")))))) {
                "content attr() fallback: ${NNCSSText.content(NNCSSText.tokenize("attr(icon, \"* \")"))}"
            }
            check(NNStyleValue.parse("overlay", NNProp.overflowY) == NNStyleValue.Keyword("auto")) { "overflow-y: overlay is auto" }
            check(ordered("paddingLeft" to 3, "paddingInline" to "5px")[NNProp.paddingLeft] == NNStyleValue.Num(5.0)
                && ordered("paddingInline" to "5px", "paddingLeft" to 3)[NNProp.paddingLeft] == NNStyleValue.Num(3.0)) { "inline order: paddingLeft / paddingInline" }
        }
        val unsetStyle = NNStyleResolver.compute(table.rules("div", ""), inline = NNInlineStyle.decls(mapOf("color" to "unset", "width" to "unset")), table = table,
            env = env, parent = rtlParent)
        check(unsetStyle[NNProp.color] == NNStyleValue.Color(NNColor.fromHex("#ff0000")!!) && unsetStyle[NNProp.width] == NNProp.initial[NNProp.width.ordinal]) {
            "inline unset: color ${unsetStyle[NNProp.color]} width ${unsetStyle[NNProp.width]}"
        }
        // a basic shape's em and viewport lengths in px (wpt-style-attr; clip-path-polygon-013): font-size 20px, viewport 402 wide
        val shape = NNStyleResolver.compute(table.rules("div", ""), inline = NNInlineStyle.decls(mapOf("fontSize" to "20px", "clipPath" to "polygon(0 0, 20em 0, 50vw 20px, 10% 1rem)")),
            table = table, env = env, parent = NNComputedStyle.initial)
        check(shape[NNProp.clipPath] == NNStyleValue.Keyword("polygon(0 0, 400.0px 0, 201.0px 20px, 10% 16.0px)")) { "clip-path em/vw/rem: ${shape[NNProp.clipPath]}" }
        val spacing = NNStyleResolver.compute(table.rules("table", ""), inline = NNInlineStyle.decls(mapOf("borderSpacing" to "8px 4px")),
            table = table, env = env, parent = NNComputedStyle.initial)
        check(spacing[NNProp.borderSpacingX] == NNStyleValue.Num(8.0) && spacing[NNProp.borderSpacingY] == NNStyleValue.Num(4.0)) {
            "inline borderSpacing: ${spacing[NNProp.borderSpacingX]} ${spacing[NNProp.borderSpacingY]}"
        }
        val tableRow = NNComputedStyle.initial
        tableRow[NNProp.verticalAlign] = NNStyleValue.Keyword("middle")
        val cell = NNStyleResolver.compute(table.rules("td", ""), inline = NNInlineStyle.decls(mapOf("verticalAlign" to "inherit")),
            table = table, env = env, parent = tableRow)
        check(cell[NNProp.verticalAlign] == NNStyleValue.Keyword("middle")) { "vertical-align inherit: ${cell[NNProp.verticalAlign]}" }

        // MARK: - zoom (CSS Viewport 1 §5; edge-logged-in; main.swift: the same): Chrome 157's numbers

        val zoomTable = NNStyleTable(("""{"v":1,"rem":16,"inherited":["fontSize","lineHeight","letterSpacing"],"classes":{"z":[[1,"",{"zoom":0.5}]],"z2":[[2,"",{"zoom":2}]],""" +
            """"b":[[3,"",{"width":100,"height":40,"paddingLeft":10,"marginLeft":8,"borderLeftWidth":4,"borderLeftStyle":"solid","fontSize":20,"lineHeight":"30px","letterSpacing":2,"rowGap":10,"borderTopLeftRadius":12}]],""" +
            """"em":[[4,"",{"width":"5em"}]],"rem":[[5,"",{"width":"5rem"}]],"vw":[[6,"",{"width":"50vw"}]],"pct":[[7,"",{"width":"50%"}]],"calc":[[8,"",{"width":"calc(100% - 20px)"}]]}}""").toByteArray())
        fun zoomed(cls: String, parent: NNComputedStyle, inline: Map<String, String> = emptyMap()): NNComputedStyle =
            NNStyleResolver.compute(zoomTable.rules("div", cls), inline = NNInlineStyle.decls(inline), table = zoomTable,
                env = NNStyleEnv(dark = false, width = 402.0, height = 874.0), parent = parent)
        fun n(v: Double) = NNStyleValue.Num(v)
        val zHalf = zoomed("z", NNComputedStyle.initial); val zB = zoomed("b", zHalf)
        check(zHalf.zoomFactor == 0.5 && zHalf[NNProp.fontSize] == n(8.0)) { "zoom 0.5: factor ${zHalf.zoomFactor}, inherited font size ${zHalf[NNProp.fontSize]} (Chrome 8)" }
        check(zB[NNProp.width] == n(50.0) && zB[NNProp.height] == n(20.0) && zB[NNProp.paddingLeft] == n(5.0) && zB[NNProp.marginLeft] == n(4.0) &&
            zB[NNProp.borderLeftWidth] == n(2.0) && zB[NNProp.fontSize] == n(10.0) && zB[NNProp.lineHeight] == n(15.0) && zB[NNProp.letterSpacing] == n(1.0) &&
            zB[NNProp.rowGap] == n(5.0) && zB[NNProp.borderTopLeftRadius] == n(6.0)) {
            "zoom 0.5: px lengths halved: ${listOf(NNProp.width, NNProp.height, NNProp.paddingLeft, NNProp.marginLeft, NNProp.borderLeftWidth, NNProp.fontSize, NNProp.lineHeight, NNProp.letterSpacing, NNProp.rowGap, NNProp.borderTopLeftRadius).map { zB[it] }}"
        }
        check(zoomed("em", zHalf)[NNProp.width] == n(40.0) && zoomed("rem", zHalf)[NNProp.width] == n(40.0) && zoomed("vw", zHalf)[NNProp.width] == n(100.5) &&
            zoomed("pct", zHalf)[NNProp.width] == NNStyleValue.Percent(50.0)) {
            "zoom 0.5: 5em, 5rem 40, 50vw 100.5, 50% stays: ${zoomed("em", zHalf)[NNProp.width]} ${zoomed("rem", zHalf)[NNProp.width]} ${zoomed("vw", zHalf)[NNProp.width]} ${zoomed("pct", zHalf)[NNProp.width]}"
        }
        check(zoomed("calc", zHalf)[NNProp.width] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), n(-10.0)))) { "zoom 0.5: calc(100% - 20px) → 100% - 10px: ${zoomed("calc", zHalf)[NNProp.width]}" }
        val zBack = zoomed("z2", zHalf); val zBackB = zoomed("b", zBack); val zKid = zoomed("", zBack)
        check(zBack.zoomFactor == 1.0 && zBackB[NNProp.width] == n(100.0) && zBackB[NNProp.fontSize] == n(20.0) && zKid[NNProp.fontSize] == n(16.0)) {
            "zoom 2 inside 0.5: as unzoomed: ${zBackB[NNProp.width]} ${zBackB[NNProp.fontSize]} inherited ${zKid[NNProp.fontSize]}"
        }
        val zInline = zoomed("b", NNComputedStyle.initial, mapOf("zoom" to "50%")); val zNormal = zoomed("b", NNComputedStyle.initial, mapOf("zoom" to "normal"))
        check(zInline.zoomFactor == 0.5 && zInline[NNProp.width] == n(50.0) && zNormal.zoomFactor == 1.0 && zNormal[NNProp.width] == n(100.0)) {
            "inline zoom 50% / normal: ${zInline[NNProp.width]} ${zNormal[NNProp.width]}"
        }
        check(zoomed("b", NNComputedStyle.initial)[NNProp.width] == n(100.0) && zoomed("b", NNComputedStyle.initial).zoomFactor == 1.0) { "no zoom: lengths as declared" }
        // edge-logged-in-skeptic must-fix 2 (Chrome 158, its probe /zx): composed values' lengths, a default (medium) border, SVG content
        val zC = zoomed("", zHalf, mapOf("boxShadow" to "0 0 0 1.5px red, 0 40px 90px red", "gridTemplateColumns" to "100px 60px",
            "gridTemplateRows" to "repeat(2, minmax(0, 80px))", "gridAutoRows" to "30px", "textShadow" to "2px 4px 6px red", "borderTopStyle" to "solid"))
        val zShadow = (zC[NNProp.boxShadow].list ?: emptyList()).map { v -> listOf("x", "y", "blur", "spread").map { ((v as? NNStyleValue.Obj)?.members?.get(it) as? NNStyleValue.Num)?.value ?: -1.0 } }
        check(zShadow == listOf(listOf(0.0, 0.0, 0.0, 0.75), listOf(0.0, 20.0, 45.0, 0.0))) { "zoom 0.5: box-shadow offsets, blur and spread halved (Chrome): $zShadow" }
        val zMinmax = NNStyleValue.Obj(mapOf("min" to n(0.0), "max" to n(40.0)))
        check(zC[NNProp.gridTemplateColumns] == NNStyleValue.Lst(listOf(n(50.0), n(30.0))) && zC[NNProp.gridAutoRows] == NNStyleValue.Lst(listOf(n(15.0))) &&
            zC[NNProp.gridTemplateRows] == NNStyleValue.Lst(listOf(zMinmax, zMinmax))) {
            "zoom 0.5: grid tracks halved (Chrome 50 / 30, minmax(0, 40), 15): ${zC[NNProp.gridTemplateColumns]} ${zC[NNProp.gridTemplateRows]} ${zC[NNProp.gridAutoRows]}"
        }
        check(zC[NNProp.borderTopWidth] == n(1.0)) { "zoom 0.5: a default medium border 3 × .5 = 1.5, at scale 1 floored to 1 device px (Chrome's ClampLineWidth; 3 before): ${zC[NNProp.borderTopWidth]}" }
        val zSvg = LabNode(mapOf("tag" to "svg", "cls" to emptyList<String>(), "children" to listOf(mapOf("tag" to "rect", "cls" to emptyList<String>(), "children" to emptyList<Any>()))))
        val zEnv = NNStyleEnv(dark = false, width = 402.0, height = 874.0)
        val zRectStyle = NNStyleResolver.compute(zoomTable.rules("rect", ""), inline = NNInlineStyle.decls(mapOf("width" to "24px", "height" to "24px")), table = zoomTable,
            env = zEnv, node = zSvg.children[0], parent = zHalf)
        val zSvgStyle = NNStyleResolver.compute(zoomTable.rules("svg", ""), inline = NNInlineStyle.decls(mapOf("width" to "24px")), table = zoomTable, env = zEnv, node = zSvg, parent = zHalf)
        check(zRectStyle[NNProp.width] == n(24.0) && zSvgStyle[NNProp.width] == n(12.0)) {
            "zoom 0.5: an SVG shape's width in user units (the svg's viewBox scales it once), the svg's box halved: ${zRectStyle[NNProp.width]} ${zSvgStyle[NNProp.width]}"
        }

        // MARK: - Platform atoms and environment variables (SPEC §10.0 item 3, §10.5)

        check(NNDeviceHints.launch(599, false).kind == "phone")
        val tablet = NNDeviceHints.launch(600, false)
        check(tablet.kind == "tablet" && tablet.withFold(null) == tablet)
        val cover = NNDeviceHints.launch(380, true)
        check(cover.fields == mapOf("kind" to "foldable"))
        check(tablet.withFold(false).fields == mapOf("kind" to "foldable", "posture" to "open"))
        check(cover.withFold(true).posture == "partially-open" && tablet.withFold(true).withFold(null) == cover)

        for (kind in listOf("phone", "tablet", "foldable", "desktop")) {
            val deviceEnv = NNStyleEnv(false, 402.0, 874.0, deviceKind = kind)
            check(NNCondAtom.parse("device-$kind").matches(deviceEnv, NNElementState(0)))
            check(!NNCondAtom.parse("no-device-$kind").matches(deviceEnv, NNElementState(0)))
            check(NNCondAtom.parse("device-tablet").matches(deviceEnv, NNElementState(0)) == (kind == "tablet"))
        }

        val platformTable = NNStyleTable(("""{"v":1,"classes":{"ios:hidden":[[1,"ios",{"display":"none"}]],"android:hidden":[[2,"android",{"display":"none"}]],""" +
            """"native:flex":[[3,"native",{"display":"flex"}]],"ios:dark:p-1":[[4,"dark+ios",{"paddingTop":4}]],"kb":[[5,"",{"bottom":"calc(16px + env(keyboard-inset-height))"}]],""" +
            """"kbt":[[7,"",{"transform":{"${'$'}css":"translateY(calc(-1 * env(keyboard-inset-height)))"},"boxShadow":{"${'$'}css":"0 env(keyboard-inset-height) 0 red"}}]],""" +
            """"safe":[[6,"",{"paddingTop":"env(safe-area-inset-top)","paddingBottom":"max(env(safe-area-inset-bottom), 12px)"}]]}}""").toByteArray())
        fun platformStyle(cls: String, platform: String, dark: Boolean = false, keyboard: Double = 0.0, covered: Double = 0.0): NNComputedStyle {
            val e = NNStyleEnv(dark = dark, width = 402.0, height = 874.0, safeArea = listOf(62.0, 0.0, 34.0, 0.0), keyboard = keyboard, covered = covered, platform = platform)
            return NNStyleResolver.compute(platformTable.rules("div", cls), table = platformTable, env = e, parent = NNComputedStyle.initial)
        }
        check(platformStyle("ios:hidden", "ios").display == "none" && platformStyle("ios:hidden", "android").display != "none" &&
            platformStyle("ios:hidden", "").display != "none") { "ios: matches the iOS shell only" }
        check(platformStyle("android:hidden", "android").display == "none" && platformStyle("android:hidden", "ios").display != "none") { "android:" }
        check(platformStyle("native:flex", "ios").display == "flex" && platformStyle("native:flex", "android").display == "flex" &&
            platformStyle("native:flex", "").display != "flex") { "native: matches either app, never the web" }
        check(platformStyle("ios:dark:p-1", "ios", dark = true)[NNProp.paddingTop] == NNStyleValue.Num(4.0) &&
            platformStyle("ios:dark:p-1", "ios")[NNProp.paddingTop] != NNStyleValue.Num(4.0)) { "ios:dark:" }
        check(platformTable.rules("div", "ios:hidden").dependency == NNStyleDependency.none) { "platform atoms never change: no dependency" }
        val up = platformStyle("kb", "ios", keyboard = 336.0)
        val down = platformStyle("kb", "ios")
        check(up[NNProp.bottom] == NNStyleValue.Num(352.0) && down[NNProp.bottom] == NNStyleValue.Num(16.0) && up.readsKeyboard &&
            !platformStyle("native:flex", "ios").readsKeyboard) { "env(keyboard-inset-height): ${up[NNProp.bottom]} ${down[NNProp.bottom]}" }
        // a composed value reading the keyboard restyles with it too (NNDocument's keyboard-only path re-resolves only these)
        val kbt = platformStyle("kbt", "ios", keyboard = 300.0)
        check(kbt[NNProp.transform] == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("translate"), NNStyleValue.Num(0.0), NNStyleValue.Num(-300.0))))) &&
            kbt.readsKeyboard) { "env(keyboard-inset-height) in a composed value: ${kbt[NNProp.transform]} readsKeyboard ${kbt.readsKeyboard}" }
        val safe = platformStyle("safe", "ios")
        // keyboard-gap-regression: the keyboard covers the home indicator's strip: env(safe-area-inset-bottom) less that
        // (Chrome, crbug.com/407420295), and the element restyles with the keyboard
        val coveredPads = listOf(10.0, 34.0).map { platformStyle("safe", "ios", covered = it)[NNProp.paddingBottom] }
        check(coveredPads == listOf(NNStyleValue.Num(24.0), NNStyleValue.Num(12.0)) && safe.readsKeyboard) {
            "env(safe-area-inset-bottom) under the keyboard: $coveredPads (want 24, 12), readsKeyboard ${safe.readsKeyboard}" }
        check(safe[NNProp.paddingTop] == NNStyleValue.Num(62.0) && safe[NNProp.paddingBottom] == NNStyleValue.Num(34.0)) {
            "env(safe-area-inset-*): ${safe[NNProp.paddingTop]} ${safe[NNProp.paddingBottom]}"
        }
        val iosWide = NNCondition("ios+@w>=448")
        val wide = NNContainers(listOf(NNContainers.Container(emptyList<String>(), false, 500.0, null)))
        // A plain property can acquire a container unit only after substitution, including inside nested math.
        val card = NNStyleResolver.compute(table.rules("div", ""), inlineVars = mapOf("--edge" to "clamp(10px, 12cqw, 100px)"),
            table = table, env = env, parent = null)
        val item = NNStyleResolver.compute(table.rules("div", ""),
            inline = listOf(NNDecl(NNProp.width, NNStyleValue.Template("var(--edge)")), NNDecl(NNProp.height, NNStyleValue.Template("calc(var(--edge) * 2)"))),
            table = table, env = env, parent = card, containers = wide)
        check(item[NNProp.width] == NNStyleValue.Num(60.0) && item[NNProp.height] == NNStyleValue.Num(120.0)) {
            "container variable sizes: ${item[NNProp.width]} × ${item[NNProp.height]}"
        }
        val iosEnv = NNStyleEnv(dark = false, width = 402.0, height = 874.0, platform = "ios")
        check(iosWide.matches(iosEnv, NNElementState.none, wide) && !iosWide.matches(iosEnv, NNElementState.none, null) &&
            iosWide.dependency == NNStyleDependency.container) { "ios+@w>=448 (platform and container atoms)" }
        // glass-variant (Tests/Style/main.swift: the same checks): `glass` holds where Liquid Glass is drawn (iOS 26+), `no-glass` elsewhere
        val glassEnv = iosEnv.copy(liquidGlass = true)
        val glassAtom = NNCondition("glass")
        val noGlass = NNCondition("no-glass")
        check(glassAtom.matches(glassEnv, NNElementState.none) && !glassAtom.matches(iosEnv, NNElementState.none) &&
            noGlass.matches(iosEnv, NNElementState.none) && !noGlass.matches(glassEnv, NNElementState.none) &&
            !NNCondition("dark+glass").matches(glassEnv, NNElementState.none) && glassAtom.dependency == NNStyleDependency.accessibility) { "glass / no-glass atoms" }
        // glass-variant fix: under Reduce Transparency the material is a solid fill (NNMaterial.decide), not Liquid Glass:
        // `glass` is off, `no-glass` on. MAIN: `glass` matched (env.liquidGlass alone).
        val glassReduced = glassEnv.copy(reduceTransparency = true)
        check(!glassAtom.matches(glassReduced, NNElementState.none) && noGlass.matches(glassReduced, NNElementState.none)) { "glass / no-glass under Reduce Transparency" }
        // form-state-selectors: the form-state atoms (Selectors 4 §14) and what a table that tests them tells the document
        // (Tests/Style/main.swift: the same checks). MAIN: unknown atoms, never matching; a :has() state read only `checked`/`disabled`.
        val userInvalid = NNCondition("user-invalid")
        val readWrite = NNCondition("!read-only")
        check(userInvalid.matches(iosEnv, NNElementState.userInvalid) && !userInvalid.matches(iosEnv, NNElementState.invalid) &&
            userInvalid.dependency == NNStyleDependency.state && readWrite.matches(iosEnv, NNElementState.none) &&
            !readWrite.matches(iosEnv, NNElementState.readOnly) && NNCondition("enabled").matches(iosEnv, NNElementState.enabled)) {
            "form-state atoms: user-invalid, !read-only (:read-write), enabled"
        }
        // tw-states-and-atoms (Tests/Style/main.swift: the same checks): the `default` / `in-range` / `out-of-range` states,
        // the negated contrast atom, the ::details-content pseudo atom. MAIN: unknown atoms, never matching.
        val contrastNormal = NNCondition("contrast-normal")
        val moreEnv = iosEnv.copy(contrastMore = true)
        check(contrastNormal.matches(iosEnv, NNElementState.none) && !contrastNormal.matches(moreEnv, NNElementState.none) &&
            NNCondition("contrast-more").matches(moreEnv, NNElementState.none) && !NNCondition("contrast-more").matches(iosEnv, NNElementState.none) &&
            contrastNormal.dependency == NNStyleDependency.accessibility && NNCondition("default").matches(iosEnv, NNElementState.isDefault) &&
            NNCondition("!default").matches(iosEnv, NNElementState.none) && NNCondition("in-range").matches(iosEnv, NNElementState.inRange) &&
            NNCondition("out-of-range").matches(iosEnv, NNElementState.outOfRange) && NNCondition("details-content").pseudo == NNElementState.detailsContent) {
            "tw-states-and-atoms atoms: contrast-normal / contrast-more, default, !default, in-range, out-of-range, details-content"
        }
        val dcTable = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"tags":{},"children":{},"classes":{"dc":[[1,"details-content",{"height":0}]]}}""".toByteArray())
        check(dcTable.rules("details", "dc", "", emptyList()).generates == NNElementState.detailsContent) { "a ::details-content entry: the rule set generates its box" }
        val formTable = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"tags":{},"children":{},"classes":{"ps":[[1,"placeholder-shown",{"opacity":0.5}]],"wrap":[[2,"",{"opacity":0.5},{"h":[" ",{"s":["!read-only","user-invalid"]}]}]],"note":[[3,"",{"opacity":0.5},{"r":[" ",{"t":"form","s":["invalid"]}]}]]}}""".toByteArray())
        check(formTable.usedStates == NNElementState(NNElementState.placeholderShown.rawValue or NNElementState.readOnly.rawValue or NNElementState.userInvalid.rawValue or NNElementState.invalid.rawValue) &&
            formTable.hasProps.contains("readOnly") && formTable.relationStates == NNElementState.invalid) {
            "form-state table: used states ${formTable.usedStates.rawValue} (placeholder-shown, read-only, user-invalid, invalid), :has() props ${formTable.hasProps.sorted()}"
        }

        // runtime rem (css-decisions-build item 2; Tests/Style/main.swift): a `remRuntime` table's `Nrem` values resolve
        // against `table.rem`, the root's own font-size rem against `medium`; templates and grid tracks follow a change
        run {
            val t = NNStyleTable("""{"v":1,"rem":16,"remRuntime":true,"inherited":["fontSize"],"tags":{"html":[[0,"",{"fontSize":"1.25rem"}]]},"classes":{"a":[[1,"",{"width":"10rem","height":"calc(1rem + 10px)","lineHeight":"1.5rem","gridTemplateColumns":[{"min":"16rem","max":"1fr"}],"translate":{"${'$'}css":"1rem 0"}}]]}}""".toByteArray())
            val env = NNStyleEnv(dark = false, width = 402.0, height = 874.0)
            val root = NNStyleResolver.compute(t.rules("html", ""), table = t, env = env, parent = null)
            check(root[NNProp.fontSize] == NNStyleValue.Num(20.0)) { "runtime rem: the root's 1.25rem is of the initial 16 px: ${root[NNProp.fontSize]}" }
            t.rem = 20.0
            fun a() = NNStyleResolver.compute(t.rules("div", "a"), table = t, env = env, parent = root)
            val s20 = a()
            check(s20[NNProp.width] == NNStyleValue.Num(200.0) && s20[NNProp.height] == NNStyleValue.Num(30.0) && s20[NNProp.lineHeight] == NNStyleValue.Num(30.0)
                && s20[NNProp.translate] == NNStyleValue.Lst(listOf(NNStyleValue.Num(20.0), NNStyleValue.Num(0.0)))
                && s20[NNProp.gridTemplateColumns] == NNStyleValue.Lst(listOf(NNStyleValue.Obj(mapOf("min" to NNStyleValue.Num(320.0), "max" to NNStyleValue.Keyword("1fr")))))) {
                "runtime rem at 20: ${s20[NNProp.width]} ${s20[NNProp.height]} ${s20[NNProp.lineHeight]} ${s20[NNProp.translate]} ${s20[NNProp.gridTemplateColumns]}"
            }
            t.rem = 16.0
            val s16 = a()
            check(s16[NNProp.width] == NNStyleValue.Num(160.0) && s16[NNProp.height] == NNStyleValue.Num(26.0)
                && s16[NNProp.translate] == NNStyleValue.Lst(listOf(NNStyleValue.Num(16.0), NNStyleValue.Num(0.0)))) {
                "runtime rem back at 16 (the template memo follows): ${s16[NNProp.width]} ${s16[NNProp.height]} ${s16[NNProp.translate]}"
            }
            check(NNStyleValue.parse("2rem", NNProp.width) == NNStyleValue.Rem(2.0)
                && NNStyleResolver.remResolved(NNStyleValue.Lst(listOf(NNStyleValue.Rem(1.0), NNStyleValue.Num(3.0))), 18.0) == NNStyleValue.Lst(listOf(NNStyleValue.Num(18.0), NNStyleValue.Num(3.0)))) {
                "Nrem parses as Rem; keyframe values resolve it"
            }
        }

        // SPEC §15 (the fourth review's E2; Tests/Style/main.swift): `rem` in runtime values belongs to the table that is
        // evaluated: building another table changes nothing this one resolves, and NNCSSText's memo never hands one
        // table's value to another
        run {
            val a = NNStyleTable("""{"v":1,"rem":16}""".toByteArray())
            val vars = mapOf("--w" to "6rem", "--y" to "-2.5rem")
            fun width(t: NNStyleTable) = t.finish("var(--w)") { vars[it] }?.let { NNCSSText.plain(NNProp.width, it) }
            fun translate(t: NNStyleTable) = t.finish("0 calc(var(--y))") { vars[it] }?.let { NNCSSText.value(NNProp.translate, it, NNColor.black) }
            val w16 = width(a)
            val t16 = translate(a)
            check(w16 == NNStyleValue.Num(96.0)) { "rem 16: 6rem is 96 px, got $w16" }
            val f = NNStyleTable("""{"v":1,"rem":20}""".toByteArray())
            check(width(a) == NNStyleValue.Num(96.0) && translate(a) == t16) { "the running table's rem after another table was built: ${width(a)}" }
            check(width(f) == NNStyleValue.Num(120.0)) { "rem 20 though the same text was memoized at rem 16: ${width(f)}" }
            check(translate(f) == NNStyleValue.Lst(listOf(NNStyleValue.Num(0.0), NNStyleValue.Num(-50.0)))) { "a composed value at rem 20: ${translate(f)}" }
            check(NNCSSText.remUnits("calc(100% - 1.5rem) 2rem lorem .5rem", 20.0) == "calc(100% - 30.0px) 40.0px lorem 10.0px") { "rem units in text" }
            // shorthands left to the runtime (a var() in them) expand finished text too: rem at the table's root font size
            // (the OTA merge's review: background-size 32×32 and position 16/16 at rem 20 instead of 40×40 and 20/20); an
            // inline style's text without vars gets the table's rem too (NNInlineStyle.decls `rem`, as NNDocument passes it)
            fun style(t: NNStyleTable, raw: Map<String, Any?>) =
                NNStyleResolver.compute(t.rules("div", ""), inline = NNInlineStyle.decls(raw, rem = t.rem),
                    inlineVars = mapOf("--w" to "1rem", "--g" to "2rem"), table = t, env = NNStyleEnv(dark = false, width = 402.0, height = 874.0),
                    parent = NNComputedStyle.initial)
            for ((t, rem) in listOf(f to 20.0, a to 16.0)) {
                val s = style(t, mapOf("background" to "linear-gradient(red, blue) var(--w) var(--w) / var(--g) var(--g) no-repeat",
                    "border" to "var(--w) solid red", "outline" to "var(--w) solid red", "flex" to "1 1 var(--g)"))
                val l = style(t, mapOf("background" to "linear-gradient(red, blue) 1rem 1rem / 2rem 2rem no-repeat", "gridTemplateColumns" to "10rem 1fr",
                    "padding" to "1rem", "width" to "calc(100% - 1rem)", "flex" to "1 1 2rem"))
                val px = NNStyleValue.Num(rem)
                val size = NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Num(2 * rem), NNStyleValue.Num(2 * rem)))))
                val position = NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Num(0.0), px, NNStyleValue.Num(0.0), px))))
                check(s[NNProp.backgroundSize] == size && s[NNProp.backgroundPosition] == position) {
                    "background shorthand with vars at rem $rem: size ${s[NNProp.backgroundSize]} position ${s[NNProp.backgroundPosition]}"
                }
                check(s[NNProp.borderTopWidth] == px && s[NNProp.borderLeftWidth] == px) {
                    "border shorthand with vars at rem $rem: ${s[NNProp.borderTopWidth]} ${s[NNProp.borderLeftWidth]}"
                }
                check(s[NNProp.outlineWidth] == px) { "outline shorthand with vars at rem $rem: ${s[NNProp.outlineWidth]}" }
                check(s[NNProp.flexBasis] == NNStyleValue.Num(2 * rem) && s[NNProp.flexGrow] == NNStyleValue.Num(1.0)) {
                    "flex shorthand with vars at rem $rem: ${s[NNProp.flexBasis]} ${s[NNProp.flexGrow]}"
                }
                check(l[NNProp.backgroundSize] == size && l[NNProp.backgroundPosition] == position && l[NNProp.flexBasis] == NNStyleValue.Num(2 * rem)) {
                    "inline background and flex at rem $rem: ${l[NNProp.backgroundSize]} ${l[NNProp.backgroundPosition]} ${l[NNProp.flexBasis]}"
                }
                check(l[NNProp.gridTemplateColumns] == NNStyleValue.Lst(listOf(NNStyleValue.Num(10 * rem), NNStyleValue.Keyword("1fr"))) &&
                    l[NNProp.paddingTop] == px &&
                    l[NNProp.width] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), NNStyleValue.Num(-rem)))) {
                    "inline grid tracks, padding, calc() at rem $rem: ${l[NNProp.gridTemplateColumns]} ${l[NNProp.paddingTop]} ${l[NNProp.width]}"
                }
                // css-small-leftovers (c) (Swift twin: ios/Tests/DOM css-small-leftovers-c): a multi-side key's var() is substituted
                // per element before its sides split: the element's --g, a missing var's fallback, a var of several values
                val m = style(t, mapOf("padding" to "8px var(--g)", "margin" to "var(--pp, 3px)", "gap" to "var(--w)",
                    "borderRadius" to "var(--w)", "borderColor" to "var(--two, red green)", "inset" to "var(--w) 0"))
                check(m[NNProp.paddingTop] == NNStyleValue.Num(8.0) && m[NNProp.paddingRight] == NNStyleValue.Num(2 * rem) &&
                    m[NNProp.paddingLeft] == NNStyleValue.Num(2 * rem) && m[NNProp.marginLeft] == NNStyleValue.Num(3.0) &&
                    m[NNProp.rowGap] == px && m[NNProp.columnGap] == px && m[NNProp.borderTopLeftRadius] == px &&
                    m[NNProp.top] == px && m[NNProp.left] == NNStyleValue.Num(0.0) &&
                    (m[NNProp.borderTopColor] as? NNStyleValue.Color)?.value?.let { it.r == 1.0 && it.g == 0.0 } == true &&
                    (m[NNProp.borderRightColor] as? NNStyleValue.Color)?.value?.let { it.r == 0.0 && it.g > 0.4 } == true) {
                    "multi-side keys with vars at rem $rem: padding ${m[NNProp.paddingTop]} ${m[NNProp.paddingRight]} margin ${m[NNProp.marginLeft]} " +
                        "gap ${m[NNProp.rowGap]} radius ${m[NNProp.borderTopLeftRadius]} inset ${m[NNProp.top]} ${m[NNProp.left]} " +
                        "colors ${m[NNProp.borderTopColor]} ${m[NNProp.borderRightColor]}"
                }
            }
        }

        // shadcn-v4's `shimmer` utility as the converter writes it (wpt-paint-3 fix; Swift twin: ios/Tests/DOM): the gradient's
        // calc(90deg + 20deg) angle, background-size calc(200% + var(--_spread) * 2) with --_spread calc(3ch + 40px)
        run {
            val t = NNStyleTable("""{"v":1,"rem":16,"inherited":["color","fontSize","textFillColor"],"classes":{"shimmer":[[282,"",{"--_spread":"var(--shimmer-spread,calc(3ch + 40px))","--_base":"currentColor","--_highlight":"var(--shimmer-color,oklch(from currentcolor l c h / calc(alpha* 0.2)))","backgroundImage":{"${'$'}css":"var(--shimmer-image,linear-gradient(calc(90deg + 20deg), currentcolor calc(50% - var(--_spread)), color-mix(in oklch, var(--_highlight), currentcolor 50%) calc(50% - var(--_spread) * 0.5), var(--_highlight) 50%, color-mix(in oklch, var(--_highlight), currentcolor 50%) calc(50% + var(--_spread) * 0.5), currentcolor calc(50% + var(--_spread))))"},"backgroundRepeat":[["no-repeat","no-repeat"]],"backgroundSize":{"${'$'}css":"calc(200% + var(--_spread) * 2) 100%"},"textFillColor":"transparent","backgroundPosition":[[0,0,0,0]],"backgroundClip":["text"]}]],"grey":[[322,"",{"color":"#737373","fontSize":14}]]}}""".toByteArray())
            val s = NNStyleResolver.compute(t.rules("p", "shimmer grey"), table = t, env = NNStyleEnv(dark = false, width = 400.0, height = 800.0),
                parent = NNComputedStyle.initial)
            val img = ((s[NNProp.backgroundImage] as? NNStyleValue.Lst)?.items?.firstOrNull() as? NNStyleValue.Obj)?.members
            val size = ((s[NNProp.backgroundSize] as? NNStyleValue.Lst)?.items?.firstOrNull() as? NNStyleValue.Lst)?.items
            check(img?.get("angle") == NNStyleValue.Num(110.0)) { "shimmer: calc(90deg + 20deg) is the gradient's angle (${img?.get("angle")})" }
            check(size?.firstOrNull() == NNStyleValue.Lst(listOf(NNStyleValue.Percent(200.0), NNStyleValue.Num(122.0))) && size?.lastOrNull() == NNStyleValue.Percent(100.0)) {
                "shimmer: background-size calc(200% + var(--_spread) * 2) with ch ($size)"
            }
        }
        // wpt-ext-paint-layout (Swift twin: ios/Tests/Style/main.swift): font-relative and viewport offsets in background /
        // mask / object positions and sizes as the converter writes them (`[0, "7ch", 0, "10vh"]`), computed per element
        run {
            val t = NNStyleTable("""{"v":1,"rem":16,"classes":{"p":[[1,"",{"fontSize":20,"lineHeight":30,"backgroundPosition":[[0,"7ch",0,"10vh"]],"maskPosition":[[100,"calc(-3px + -2ch)",100,"-1lh"]],"objectPosition":[0,"2ch",0,"5vw"],"backgroundSize":[["3ch","10vh"]]}]]}}""".toByteArray())
            val s = NNStyleResolver.compute(t.rules("div", "p"), table = t, env = NNStyleEnv(dark = false, width = 400.0, height = 800.0),
                parent = NNComputedStyle.initial)
            fun n(vararg v: Double) = NNStyleValue.Lst(v.map { NNStyleValue.Num(it) })
            check(s[NNProp.backgroundPosition] == NNStyleValue.Lst(listOf(n(0.0, 70.0, 0.0, 80.0))) && s[NNProp.maskPosition] == NNStyleValue.Lst(listOf(n(100.0, -23.0, 100.0, -30.0))) &&
                s[NNProp.objectPosition] == n(0.0, 20.0, 0.0, 20.0) && s[NNProp.backgroundSize] == NNStyleValue.Lst(listOf(n(30.0, 80.0)))) {
                "positions with font-relative / viewport offsets: ${s[NNProp.backgroundPosition]} ${s[NNProp.maskPosition]} ${s[NNProp.objectPosition]} ${s[NNProp.backgroundSize]}"
            }
            // overflow-clip-margin's font-relative / viewport length (WPT overflow-clip-margin-border-radius-002's inline `content-box 1em`)
            fun margin(raw: Map<String, Any?>) = NNStyleResolver.compute(t.rules("div", ""), inline = NNInlineStyle.decls(raw, rem = t.rem), table = t,
                env = NNStyleEnv(dark = false, width = 400.0, height = 800.0), parent = NNComputedStyle.initial)[NNProp.overflowClipMargin]
            val m1 = margin(mapOf("fontSize" to "20px", "overflowClipMargin" to "content-box 1em"))
            val m2 = margin(mapOf("overflowClipMargin" to "2vw"))
            val m3 = margin(mapOf("overflowClipMargin" to "border-box 0em"))
            check(m1 == NNStyleValue.Keyword("content-box 20px") && m2 == NNStyleValue.Keyword("padding-box 8px") && m3 == NNStyleValue.Keyword("border-box 0px")) {
                "overflow-clip-margin in em / vw: $m1 $m2 $m3"
            }
            // vertical-align's %/px sum (WPT calc-vertical-align-1): the percentage and the length kept apart (NNLineBox.align)
            val va = NNStyleTable("""{"v":1,"classes":{"v":[[1,"",{"verticalAlign":"calc(75% + -30px)"}]]}}""".toByteArray())
            val vs = NNStyleResolver.compute(va.rules("span", "v"), table = va, env = NNStyleEnv(dark = false, width = 400.0, height = 800.0), parent = NNComputedStyle.initial)
            check(vs[NNProp.verticalAlign] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(75.0), NNStyleValue.Num(-30.0)))) { "vertical-align calc(75% - 30px): ${vs[NNProp.verticalAlign]}" }
            // inline, as written (no converter): `/`, `*` and a percentage that cancels (calc-vertical-align-1's last spans)
            fun valign(v: String) = NNStyleResolver.compute(t.rules("span", ""), inline = NNInlineStyle.decls(mapOf("verticalAlign" to v), rem = t.rem), table = t,
                env = NNStyleEnv(dark = false, width = 400.0, height = 800.0), parent = NNComputedStyle.initial)[NNProp.verticalAlign]
            val vi = listOf("calc(150% / 2 - 30px)", "calc(40px + 10% - 20% / 2)", "calc(2 * 10% + 5px)", "calc(25px + 50%)").map { valign(it) }
            val raised = vi.map { NNEnvLength.resolve(it, 100.0) } // at a 100 px line height
            check(raised == listOf(45.0, 40.0, 25.0, 75.0)) { "inline vertical-align calc(): $vi $raised" }
            // a var() next to `-` stays apart from it (WPT variable-reference-without-whitespace): `var(--dash)-` is `- -`,
            // which is no counter name (the declaration is invalid); `--` and `--a` are names
            val glued = listOf("var(--d)-", "var(--d)-a", "var(--d)a").map { NNCSSText.substitute(it, mapOf("--d" to "-"), emptyMap()) }
            val names = listOf("- -", "- -a", "--", "--a 2", "-a").map { t -> NNCounters.pairs(NNStyleValue.Keyword(t), 1).joinToString(",") { "${it.first}=${it.second}" } }
            check(glued == listOf("- -", "- -a", "- a") && names == listOf("", "", "--=1", "--a=2", "-a=1")) { "var() next to `-`, counter names: $glued $names" }
        }
        // wpt-values (Swift twin: ios/Tests/Style/main.swift): font-relative units (`ch`, `ex`, `cap`, `ic`, `lh`) and em in
        // calc() from the element's font (the table's fontUnits, which the document sets from NNFonts; CSS's fallbacks
        // without it), a box length's percentage kept apart with them (`calc(100% - 4ch)`, NNYoga resolves it), and the
        // predefined RGB spaces of color()
        run {
            val t = NNStyleTable("""{"v":1}""".toByteArray())
            fun style(raw: Map<String, Any?>, parent: NNComputedStyle = NNComputedStyle.initial) =
                NNStyleResolver.compute(t.rules("div", ""), inline = NNInlineStyle.decls(raw, rem = t.rem), table = t,
                    env = NNStyleEnv(dark = false, width = 400.0, height = 800.0), parent = parent)
            fun n(v: Double) = NNStyleValue.Num(v)
            fun mixed(p: Double, px: Double) = NNStyleValue.Lst(listOf(NNStyleValue.Percent(p), NNStyleValue.Num(px)))
            val raw = mapOf<String, Any?>("fontSize" to "20px", "width" to "4ch", "height" to "2ex", "maxWidth" to "calc(100% - 4ch)",
                "minHeight" to "calc(16px + 1em)", "paddingTop" to "1lh", "paddingLeft" to "2cap", "marginTop" to "1ic", "lineHeight" to "30px",
                "textIndent" to "calc(2ch + 1px)")
            val fallback = style(raw)
            check(fallback[NNProp.width] == n(40.0) && fallback[NNProp.height] == n(20.0) && fallback[NNProp.maxWidth] == mixed(100.0, -40.0) &&
                fallback[NNProp.minHeight] == n(36.0) && fallback[NNProp.paddingTop] == n(30.0) && fallback[NNProp.paddingLeft] == n(32.0) &&
                fallback[NNProp.marginTop] == n(20.0) && fallback[NNProp.textIndent] == n(21.0)) {
                "font units, CSS's fallbacks: ${fallback[NNProp.width]} ${fallback[NNProp.height]} ${fallback[NNProp.maxWidth]} ${fallback[NNProp.minHeight]} " +
                    "${fallback[NNProp.paddingTop]} ${fallback[NNProp.paddingLeft]} ${fallback[NNProp.marginTop]} ${fallback[NNProp.textIndent]}"
            }
            val asked = ArrayList<String>()
            t.fontUnits = { family, size, weight, italic, _ ->
                asked.add("$family $size $weight $italic")
                NNFontUnits(size * 0.6, size * 0.4, size * 0.7, size * 0.9, size * 1.25)
            }
            val measured = style(raw + mapOf("fontFamily" to "Inter", "fontWeight" to 700, "fontStyle" to "italic"))
            check(measured[NNProp.width] == n(48.0) && measured[NNProp.height] == n(16.0) && measured[NNProp.maxWidth] == mixed(100.0, -48.0) &&
                measured[NNProp.paddingTop] == n(30.0) && measured[NNProp.paddingLeft] == n(28.0) && measured[NNProp.marginTop] == n(18.0) &&
                asked == listOf("Inter 20.0 700.0 true")) { // an unknown family keeps its name: each runtime's fallback font (default-font)
                "font units from the font: ${measured[NNProp.width]} ${measured[NNProp.height]} ${measured[NNProp.maxWidth]} ${measured[NNProp.paddingTop]} " +
                    "${measured[NNProp.paddingLeft]} ${measured[NNProp.marginTop]} $asked"
            }
            val normal = style(mapOf("fontSize" to "10px", "height" to "2lh", "width" to "50%"))
            check(normal[NNProp.height] == n(25.0) && asked.size == 2) { "lh at line-height normal is the font's: ${normal[NNProp.height]} (${asked.size} measured)" }
            style(mapOf("fontSize" to "10px", "width" to "50%", "height" to "10px"))
            check(asked.size == 2) { "no font measured for an element without font units (${asked.size})" }
            val child = style(mapOf("fontSize" to "2ch", "width" to "calc(10% + 1em)"), parent = measured)
            // composed values (shadows, transforms) take them too, from their text (NNCSSText.fontUnits)
            run {
                val saved = t.fontUnits
                t.fontUnits = null
                val composed = style(mapOf("fontSize" to "20px", "boxShadow" to "0 0 0 .25em red", "translate" to "1ch 1em"))
                val px = style(mapOf("fontSize" to "20px", "boxShadow" to "0 0 0 5px red", "translate" to "10px 20px"))
                check(composed[NNProp.boxShadow] == px[NNProp.boxShadow] && composed[NNProp.translate] == px[NNProp.translate] &&
                    px[NNProp.boxShadow] != NNProp.initial[NNProp.boxShadow.ordinal]) {
                    "em and ch in composed values: ${composed[NNProp.boxShadow]} ${composed[NNProp.translate]}"
                }
                t.fontUnits = saved
            }
            check(child[NNProp.fontSize] == n(24.0) && child[NNProp.width] == mixed(10.0, 24.0)) {
                "font-size in ch is the parent's font: ${child[NNProp.fontSize]} ${child[NNProp.width]}"
            }
            // CSS Color 4 §10.5–10.7 (values from the WPT tests' references: green in each space)
            for (text in listOf("color(a98-rgb 0.281363 0.498012 0.116746)", "color(prophoto-rgb 0.230479 0.395789 0.129968)", "color(rec2020 0.235202 0.431704 0.085432)")) {
                val c = NNColor.fromCss(text)
                check(c != null && Math.abs(c.r) < 0.004 && Math.abs(c.g - 128.0 / 255) < 0.004 && Math.abs(c.b) < 0.004 && !c.displayP3) { "$text is green: $c" }
            }
        }

        // The next apps' shapes (docs/compat, next-apps-fix; Swift twin: ios/Tests/Style/main.swift): a negated :has()
        // (not-has-*), Tailwind 3's sibling form of space-*/divide-*, radial gradients with an extent, size and position,
        // and dark mode keyed to an attribute on <html> (darkRoot).
        fun node(tag: String, attrs: Map<String, String> = emptyMap(), kids: List<Map<String, Any?>> = emptyList()): Map<String, Any?> =
            mapOf("tag" to tag, "cls" to emptyList<String>(), "attrs" to attrs, "children" to kids)
        val bare = LabNode(node("div", kids = listOf(node("svg"), node("div"))))
        val withAction = LabNode(node("div", kids = listOf(node("svg"), node("div"), node("div", mapOf("data-slot" to "alert-action")))))
        val notHas = NNSelector(mapOf("h" to listOf("! ", mapOf("a" to listOf(listOf("data-slot", "=", "alert-action"))))))
        check(notHas.matches(bare) && !notHas.matches(withAction) && notHas.dependency.contains(NNStyleDependency.descendants)) { "not-has-[data-slot=alert-action]" }
        // what a negation depends on is what its compound reads (the UA's `[popover]:not(dialog[open])` is in every
        // element's rules: each insert restyled all the siblings)
        val popover = NNSelector(mapOf("a" to listOf(listOf("popover")), "n" to listOf(mapOf("a" to listOf(listOf(":popover-open"))), mapOf("t" to "dialog", "a" to listOf(listOf("open"))))))
        check(popover.dependency == NNStyleDependency.none) { "[popover]:not(dialog[open]) depends on its own element only" }
        check(NNSelector(mapOf("n" to listOf(mapOf("p" to listOf("last"))))).dependency == NNStyleDependency.siblings) { ":not(:last-child)" }
        check(NNSelector(mapOf("n" to listOf(mapOf("r" to listOf(">", mapOf("c" to listOf("a"))))))).dependency == NNStyleDependency.relatives) { ":not(.a > *)" }
        val notHasChild = NNSelector(mapOf("h" to listOf("!>", mapOf("t" to "svg"))))
        check(!notHasChild.matches(bare) && notHasChild.matches(LabNode(node("div", kids = listOf(node("p")))))) { "not-has-[>svg]" }
        val stack = LabNode(node("div", kids = listOf(node("div", mapOf("hidden" to "")), node("div"), node("div"))))
        val sibling = NNSelector(mapOf("a" to listOf(listOf("!hidden")), "r" to listOf("~", mapOf("a" to listOf(listOf("!hidden"))))))
        check(stack.children.map { sibling.matches(it) } == listOf(false, false, true)) { "Tailwind 3 `> :not([hidden]) ~ :not([hidden])`: ${stack.children.map { sibling.matches(it) }}" }
        // shadcn-compare: a :has() over later siblings (shadcn's ButtonGroup: `[&>[data-slot]:not(:has(~[data-slot]))]:rounded-r-lg!`)
        val group = LabNode(node("div", kids = listOf(node("button", mapOf("data-slot" to "button")), node("button", mapOf("data-slot" to "button")), node("span"), node("button", mapOf("data-slot" to "button")), node("i"))))
        val lastSlot = NNSelector(mapOf("a" to listOf(listOf("data-slot")), "h" to listOf("!~", mapOf("a" to listOf(listOf("data-slot"))))))
        check(group.children.map { lastSlot.matches(it) } == listOf(false, false, false, true, false) && lastSlot.dependency.contains(NNStyleDependency.siblings)) { "[data-slot]:not(:has(~[data-slot])): ${group.children.map { lastSlot.matches(it) }}" }
        val beforeSpan = NNSelector(mapOf("h" to listOf("+", mapOf("t" to "span"))))
        check(group.children.map { beforeSpan.matches(it) } == listOf(false, true, false, false, false)) { ":has(+ span): ${group.children.map { beforeSpan.matches(it) }}" }
        // island-has-selectors (Swift twin: ios/Tests/Style/main.swift): an `nn-web` stand-in answers the compounds with
        // a query (`q`) by its page's answers (bits any 1, root 2, first 4, last 8); before it answered (null) and for
        // compounds without one it matches as itself
        run {
            val tabsQ = "[data-slot=\"tabs\"]"
            val slot = mapOf("a" to listOf(listOf("data-slot", "=", "tabs")), "q" to tabsQ)
            val row = LabNode(node("div", kids = listOf(node("div"), node("nn-web"), node("div"))))
            val island = row.children[1]
            val hasDeep = NNSelector(mapOf("h" to listOf(" ", slot))); val hasChild = NNSelector(mapOf("h" to listOf(">", slot)))
            val hasNext = NNSelector(mapOf("h" to listOf("+", slot))); val afterIt = NNSelector(mapOf("r" to listOf("+", slot)))
            val laterThan = NNSelector(mapOf("r" to listOf("~", slot)))
            val noQuery = NNSelector(mapOf("h" to listOf(" ", mapOf("a" to listOf(listOf("data-slot", "=", "tabs"))))))
            check(!hasDeep.matches(row) && !hasNext.matches(row.children[0])) { "island queries: not answered yet: the island is an empty element" }
            island.island = mapOf(tabsQ to 1) // deep inside the island
            check(hasDeep.matches(row) && !hasChild.matches(row) && !hasNext.matches(row.children[0]) && !afterIt.matches(row.children[2])) { "island queries: an element deep in the island: :has() only" }
            island.island = mapOf(tabsQ to (1 or 2 or 4)) // the first root (of several)
            check(hasChild.matches(row) && hasNext.matches(row.children[0]) && !afterIt.matches(row.children[2]) && laterThan.matches(row.children[2])) {
                "island queries: the first of several roots: :has(> x), :has(+ x) before it, x ~ * after it, not x + *" }
            island.island = mapOf(tabsQ to (1 or 2 or 8)) // the last root
            check(!hasNext.matches(row.children[0]) && afterIt.matches(row.children[2])) { "island queries: the last root: x + * after it" }
            check(!noQuery.matches(row)) { "island queries: a compound without a query matches the island as itself" }
            island.island = emptyMap()
            check(!hasDeep.matches(row) && !laterThan.matches(row.children[2])) { "island queries: answered, nothing matches" }
        }
        // Selectors (wpt-selectors; Swift twin: ios/Tests/Style/main.swift): ids as [id=x], chains of combinators,
        // :nth-last-child, the -of-type forms, :nth-child(An+B of S), :not(S), :empty, :root, :lang().
        run {
            fun n(tag: String, cls: List<String>, attrs: Map<String, String> = emptyMap(), kids: List<Map<String, Any?>> = emptyList()): Map<String, Any?> =
                mapOf("tag" to tag, "cls" to cls, "attrs" to attrs, "children" to kids)
            val root = LabNode(n("div", listOf("root"), kids = listOf(
                n("p", listOf("a"), mapOf("id" to "x", "lang" to "de-CH"), listOf(n("span", listOf("b")), n("span", listOf("c"), kids = listOf(n("i", emptyList()))), n("em", emptyList()), n("span", listOf("d")))),
                n("div", listOf("p"), kids = listOf(n("div", listOf("p"), kids = listOf(n("span", listOf("s")))))))))
            val a = root.children[0]; val b = a.children[0]; val c = a.children[1]; val em = a.children[2]; val d = a.children[3]
            val s = root.children[1].children[0].children[0]
            val all = listOf(root, a, b, c, em, d, s)
            fun only(x: Map<String, Any?>, yes: List<LabNode>, among: List<LabNode>, what: String) {
                val sel = NNSelector(x)
                for (e in among) check(sel.matches(e) == yes.any { it === e }) { "$what: ${e.styleTag}.${e.classes.joinToString(".")}" }
            }
            val kids = listOf(b, c, em, d)
            only(mapOf("a" to listOf(listOf("id", "=", "x"))), listOf(a), all, "#x")
            only(mapOf("r" to listOf("~", mapOf("c" to listOf("b"), "r" to listOf(">", mapOf("c" to listOf("a")))))), listOf(c, em, d), all, ".a > .b ~ *")
            only(mapOf("r" to listOf(" ", mapOf("c" to listOf("p"), "r" to listOf(">", mapOf("c" to listOf("root")))))), listOf(s), all, ".root > .p * (the outer .p)")
            only(mapOf("r" to listOf(" ", mapOf("c" to listOf("p"), "r" to listOf(">", mapOf("c" to listOf("a")))))), emptyList(), all, ".a > .p * (no such .p)")
            only(mapOf("p" to listOf("nth-last:0:3")), listOf(c), kids, ":nth-last-child(3)")
            only(mapOf("p" to listOf("only-type")), listOf(em), kids, ":only-of-type")
            only(mapOf("p" to listOf("nth-type:0:3", "nth-last-type:0:1")), listOf(d), kids, ":nth-of-type(3):last-of-type")
            only(mapOf("o" to listOf(listOf("nth:0:2", listOf(mapOf("t" to "span"))))), listOf(c), kids, ":nth-child(2 of span)")
            only(mapOf("o" to listOf(listOf("!nth-last:2:1", listOf(mapOf("t" to "span"), mapOf("t" to "em"))))), listOf(b, em), kids, ":not(:nth-last-child(odd of span, em))")
            only(mapOf("n" to listOf(mapOf("c" to listOf("b")), mapOf("t" to "em"))), listOf(c, d), kids, ":not(.b):not(em)")
            only(mapOf("n" to listOf(mapOf("r" to listOf(">", mapOf("c" to listOf("a")))))), listOf(root, a, s), all, ":not(.a > *)")
            only(mapOf("p" to listOf("empty")), listOf(b, em, d, s), all, ":empty")
            only(mapOf("r" to listOf(">", mapOf("p" to listOf("root")))), listOf(a, root.children[1]), all + root.children[1], ":root > *")
            only(mapOf("p" to listOf("lang:*-CH")), listOf(a, b, c, em, d), all, ":lang(\"*-CH\")")
            only(mapOf("p" to listOf("lang:fr,de")), listOf(a, b, c, em, d), all, ":lang(fr, de)")
            only(mapOf("p" to listOf("lang:de-DE")), emptyList(), all, ":lang(de-DE)")
            val link = LabNode(n("a", emptyList(), mapOf("href" to "/x"))); val anchor = LabNode(n("a", emptyList())); val area = LabNode(n("area", emptyList(), mapOf("href" to "")))
            only(mapOf("p" to listOf("link")), listOf(link, area), listOf(link, anchor, area, a), ":link / :any-link")
            val lm = NNSelector.Compound.Companion::languageMatches
            check(lm("de-Latn-DE", "de-DE") && lm("de-DE-1996", "de-*-DE") && !lm("de-x-DE", "de-DE") && lm("DE-ch", "de-CH")) { "RFC 4647 extended filtering" }
            check(NNSelector(mapOf("r" to listOf(" ", mapOf("c" to listOf("p"), "r" to listOf(">", mapOf("c" to listOf("root"))))))).relationClasses.sorted() == listOf("p", "root")) { "a chain's classes restyle their relatives" }
        }

        // CSS counters, the pure steps (style/NNCounters; Swift twin: ios/Tests/Style/main.swift).
        run {
            val p = NNCounters.pairs(NNStyleValue.Keyword("c 98 d list-item -2 e 99999999999"), 1L)
            check(p.map { it.first } == listOf("c", "d", "list-item", "e") && p.map { it.second } == listOf(98L, 1L, -2L, Int.MAX_VALUE.toLong())) { "counter pairs: $p" }
            check(NNCounters.pairs(NNStyleValue.Keyword("none"), 0L).isEmpty()) { "counter none" }
            val a = Any(); val b = Any(); val parent = Any()
            val set = ArrayList<NNCounter>()
            NNCounters.instantiate("c", 5L, a, parent, set)
            NNCounters.instantiate("c", 7L, b, parent, set) // a sibling's reset replaces it
            check(set.size == 1 && set[0].value == 7L) { "a sibling's reset replaces the counter: ${set.map { it.value }}" }
            NNCounters.instantiate("c", 1L, a, b, set) // a child's nests
            check(set.map { it.value } == listOf(7L, 1L)) { "a child's reset nests: ${set.map { it.value }}" }
            val inherited = NNCounters.inherit(listOf(set[0]), set, listOf(NNCounter("c", b, parent, 9L)))
            check(inherited.map { it.value } == listOf(9L)) { "inherit: the parent's counters, values from the preceding element: ${inherited.map { it.value }}" }
            check(NNCounters.reads(NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("counter"), NNStyleValue.Keyword("c"), NNStyleValue.Keyword("decimal")))))) &&
                !NNCounters.reads(NNStyleValue.Keyword("\"x\""))) { "content reads counters" }
        }

        // Counter styles (style/NNCounterStyle; Swift twin: ios/Tests/Style/main.swift, the same vectors).
        run {
            NNStyleTable("""{"v":1,"counterStyles":{"my-sym":{"system":"symbolic","symbols":["*","+"]},"my-fixed":{"system":"fixed 1","symbols":["A","B","C"],"fallback":"lower-roman"},"my-neg":{"system":"numeric","symbols":["0","1","2","3","4","5","6","7","8","9"],"negative":["(",")"],"range":[[null,null]]},"my-ext":{"system":"extends decimal","prefix":"#","suffix":"! "},"my-pad":{"system":"extends decimal","pad":[3,"0"]},"my-gpad":{"system":"numeric","symbols":["0\u0301","1\u0301"],"pad":[3,"-"]},"bad":{"system":"alphabetic","symbols":["x"]}}}""".toByteArray())
            for ((name, value, text) in listOf(Triple("georgian", 19999, "ჵჰშჟთ"), Triple("georgian", 20000, "20000"), Triple("lower-roman", 4000, "4000"), Triple("upper-roman", 1994, "MCMXCIV"), Triple("hebrew", 15, "טו"), Triple("lower-armenian", 3, "գ"), Triple("decimal-leading-zero", -5, "-5"), Triple("decimal-leading-zero", 7, "07"), Triple("lower-alpha", 28, "ab"), Triple("lower-alpha", 0, "0"), Triple("cjk-decimal", 205, "二〇五"), Triple("arabic-indic", 42, "٤٢"), Triple("cjk-earthly-branch", 13, "一三"), Triple("katakana", 2, "イ"), Triple("my-sym", 5, "***"), Triple("my-fixed", 4, "iv"), Triple("my-neg", -3, "(3)"), Triple("my-ext", 7, "7"), Triple("nope", 3, "3"), Triple("my-pad", 3, "003"), Triple("my-gpad", 1, "--1\u0301"))) {
                check(NNCounterStyle.text(name, value) == text) { "counter style $name $value: ${NNCounterStyle.text(name, value)} != $text" }
            }
            check(NNCounterStyle.marker("my-ext", 7) == "#7! " && NNCounterStyle.marker("lower-roman", 4) == "iv. " && NNCounterStyle.marker("disc", 1) == "• " &&
                NNCounterStyle.named("bad") == null) { "markers: prefix and suffix; an invalid rule defines nothing" }
        }

        // @counter-style extends chains in any order, cycles and unknown names extend decimal (Swift twin: ios/Tests/Style/main.swift)
        run {
            NNStyleTable("""{"v":1,"counterStyles":{"aa1":{"system":"extends bb1","suffix":"] "},"bb1":{"system":"extends cc1","prefix":"["},"cc1":{"system":"extends dd1"},"dd1":{"system":"extends ee1"},"ee1":{"system":"extends upper-alpha"},"cy-a":{"system":"extends cy-b","suffix":") "},"cy-b":{"system":"extends cy-a","prefix":"("},"cy-c":{"system":"extends cy-a"},"self":{"system":"extends self","prefix":"="},"un":{"system":"extends nope","prefix":"<"}}}""".toByteArray())
            for ((name, value, marker) in listOf(Triple("aa1", 1, "[A] "), Triple("aa1", 2, "[B] "), Triple("bb1", 3, "[C. "), Triple("ee1", 4, "D. "), Triple("cy-a", 3, "3) "), Triple("cy-b", 3, "(3. "), Triple("cy-c", 3, "3) "), Triple("self", 5, "=5. "), Triple("un", 3, "<3. "))) {
                check(NNCounterStyle.marker(name, value) == marker) { "extends $name $value: '${NNCounterStyle.marker(name, value)}' != '$marker'" }
            }
        }

        // Concurrent defines (preload thread, main, the OTA dry run) keep every rule (Swift twin: ios/Tests/Style/main.swift)
        run {
            val rule = mapOf<String, Any?>("system" to "cyclic", "symbols" to listOf("*"))
            val perThread = 3000
            val threads = (0 until 2).map { t -> Thread { for (i in 0 until perThread) NNCounterStyle.define(mapOf("race-$t-$i" to rule)) } }
            threads.forEach { it.start() }; threads.forEach { it.join() }
            val kept = (0 until 2).sumOf { t -> (0 until perThread).count { NNCounterStyle.named("race-$t-$it") != null } }
            check(kept == 2 * perThread) { "concurrent @counter-style defines keep every rule: $kept of ${2 * perThread}" }
        }

        // revert-layer / revert (the converter's `revert-layer:<order>`; Swift twin: ios/Tests/Style/main.swift)
        run {
            val t = NNStyleTable("""{"v":1,"tags":{"div":[[0,"",{"display":"block","color":"#0000ff"}]]},"classes":{"a":[[1,"",{"color":"#008000","width":10}]],"b":[[2,"",{"color":"#ff0000","width":20}],[3,"",{"color":"revert-layer:2","width":"revert-layer:1","display":"revert-layer:1"}]],"n":[[4,"",{"color":"revert-layer:0"}]]}}""".toByteArray())
            val c = NNStyleResolver.compute(t.rules("div", "a b"), table = t, env = env, parent = NNComputedStyle.initial)
            check(c[NNProp.color] == NNStyleValue.Color(NNColor.fromHex("#008000")!!) && c[NNProp.width] == NNStyleValue.Keyword("auto") && c.display == "block") {
                "revert-layer: color from the earlier layer, width and display below every author rule: ${c[NNProp.color]} ${c[NNProp.width]} ${c.display}"
            }
            val n = NNStyleResolver.compute(t.rules("div", "n"), table = t, env = env, parent = NNComputedStyle.initial)
            check(n[NNProp.color] == NNComputedStyle.initial[NNProp.color]) { "revert-layer with nothing below: unset ${n[NNProp.color]}" }
        }
        fun gradient(text: String): Map<String, NNStyleValue> =
            (NNCSSText.value(NNProp.backgroundImage, text, NNColor.black).list?.firstOrNull() as? NNStyleValue.Obj)?.members ?: emptyMap()
        val side = gradient("radial-gradient(ellipse farthest-side at 100% 0%, #ff0000, #0000ff)")
        check(side["type"] == NNStyleValue.Keyword("radial") && side["extent"] == NNStyleValue.Keyword("farthest-side") &&
            side["at"] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), NNStyleValue.Num(0.0))) /* 0% is 0 */ && side["shape"] == null) { "radial farthest-side at 100% 0%: $side" }
        val top = gradient("radial-gradient(circle at top, #172554 0, #09090b 36rem)")
        check(top["shape"] == NNStyleValue.Keyword("circle") && top["at"] == NNStyleValue.Lst(listOf(NNStyleValue.Percent(50.0), NNStyleValue.Percent(0.0))) &&
            top["stops"]?.list?.last()?.list?.last() == NNStyleValue.Num(576.0)) { "radial circle at top (as written): $top" }
        val sized = gradient("radial-gradient(ellipse 900px 500px at calc(100% - 10px) 110%, #ff0000, #00000000 55%)")
        check(sized["size"] == NNStyleValue.Lst(listOf(NNStyleValue.Num(900.0), NNStyleValue.Num(500.0))) &&
            sized["at"] == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), NNStyleValue.Num(-10.0))), NNStyleValue.Percent(110.0)))) {
            "radial 900px 500px at calc(100% - 10px) 110%: $sized"
        }
        val calcStops = gradient("linear-gradient(to right, #000000 calc(100% - 12px), #00000000)")
        check(calcStops["stops"]?.list?.first()?.list?.last() == NNStyleValue.Lst(listOf(NNStyleValue.Percent(100.0), NNStyleValue.Num(-12.0)))) { "a calc() stop stays a sum: $calcStops" }
        // css-small-leftovers (d): no interpolation method, a non-legacy stop: Oklab (CSS Images 4 §3.5, CSS Color 4 §12.1;
        // Chrome 157); legacy stops only, or a method given: as written (Swift twin: ios/Tests/Style/main.swift)
        for ((text, space) in listOf(
            "linear-gradient(to right, oklch(0.488 0.243 264.376), color(display-p3 0.2671 0.7268 0.5084 / 1))" to "oklab",
            "linear-gradient(#1447e6, lab(66.9756% -58.27 19.5419))" to "oklab",
            "radial-gradient(circle at top, #ff0000, color(display-p3 0 1 0))" to "oklab",
            "linear-gradient(to right, #ff0000, #0000ff)" to "srgb", "linear-gradient(rgb(1 2 3), hsl(10 50% 50%))" to "srgb",
            "linear-gradient(to right in srgb, oklch(0.5 0.2 30), #0000ff)" to "srgb",
            "linear-gradient(in hsl, oklch(0.5 0.2 30), #0000ff)" to "hsl")) {
            check(gradient(text)["space"] == NNStyleValue.Keyword(space)) { "interpolation space of $text: ${gradient(text)["space"]}, expected $space" }
        }
        // wpt-ext5-paint: a polar space's hue interpolation method (Tailwind 4's `bg-linear-to-r/longer`: `to right in oklch
        // longer hue`) is the gradient's `hue`, not a word of its direction (Swift twin: ios/Tests/Style/main.swift)
        val longer = gradient("linear-gradient(to right in oklch longer hue, #ff0000, #0000ff)")
        check(longer["space"] == NNStyleValue.Keyword("oklch") && longer["hue"] == NNStyleValue.Keyword("longer") && longer["to"] == NNStyleValue.Keyword("right")) { "in oklch longer hue: $longer" }
        val hsl = gradient("linear-gradient(90deg in hsl, yellow 30%, purple 95%)")
        check(hsl["space"] == NNStyleValue.Keyword("hsl") && hsl["hue"] == null && hsl["angle"] == NNStyleValue.Num(90.0)) { "90deg in hsl: $hsl" }
        // … and `in srgb` with a Display P3 stop mixes its extended sRGB channels (MAIN mixed its P3 channels as sRGB ones:
        // red 44 at the middle); Chrome 157 (probe /d row 3): 1 100 203, 0 129 177, 0 159 151, clipped to sRGB
        for ((t, want) in listOf(0.25 to doubleArrayOf(1.0, 100.0, 203.0), 0.5 to doubleArrayOf(0.0, 129.0, 177.0), 0.75 to doubleArrayOf(0.0, 159.0, 151.0))) {
            val m = NNColor.fromCss("#1447e6")!!.mixed(NNColor(0.2671, 0.7268, 0.5084, 1.0, displayP3 = true), 1 - t, "srgb").clippedToSRGB
            check(Math.abs(m.r * 255 - want[0]) <= 1.5 && Math.abs(m.g * 255 - want[1]) <= 1.5 && Math.abs(m.b * 255 - want[2]) <= 1.5) {
                "srgb mix with a Display P3 stop at $t: ${m.r * 255} ${m.g * 255} ${m.b * 255}, Chrome ${want.toList()}"
            }
        }
        val themed = NNStyleTable("""{"v": 1, "darkRoot": ["data-theme", "dark"], "tags": {}, "classes": {}}""".toByteArray())
        check(themed.darkRoot == ("data-theme" to "dark")) { "darkRoot: ${themed.darkRoot}" }

        // dark-vars (Swift twin: ios/Tests/Style/main.swift): CSS color text in the other color spaces (Next lowers a
        // theme's oklch() to lab() under @supports; apps write lab()/lch()/color(xyz …) in inline styles). Expected: the
        // converter's own conversion of each (color.ts), sRGB hex or Display P3 when outside sRGB.
        fun p3(r: Double, g: Double, b: Double) = NNColor(r, g, b, 1.0, true)
        val gray = NNColor.fromHex("#555555")!!
        for ((text, want) in listOf(
            "lab(36.2% 0 0)" to gray, "lch(36.2% 0 139.0883)" to gray,
            "lab(72.7183% 31.8672 97.9406)" to p3(0.9399, 0.6206, 0.0585), "lch(72.7183% 102.9946 71.9765)" to p3(0.9399, 0.6206, 0.0585),
            "lab(66.9756% -58.27 19.5419 / 1)" to p3(0.2671, 0.7268, 0.5084), "oklch(0.696 0.17 162.48)" to p3(0.2671, 0.7268, 0.5084),
            "oklch(0.45 0 0 / 0.5)" to NNColor(85.0 / 255, 85.0 / 255, 85.0 / 255, 0.5), "lab(50% 40% -20% / 50%)" to NNColor.fromHex("#b750a380")!!,
            "color(srgb-linear 0.2 0.2 0.2)" to NNColor.fromHex("#7c7c7c")!!, "color(xyz-d65 0.2 0.2 0.2)" to NNColor.fromHex("#877976")!!,
            "color(xyz-d50 0.2 0.2 0.2)" to NNColor.fromHex("#7d7a89")!!, "color(display-p3 1 0 0)" to p3(1.0, 0.0, 0.0),
        )) {
            val got = NNColor.fromCss(text)
            val viaValue = (NNStyleValue.parse(text, NNProp.backgroundColor) as? NNStyleValue.Color)?.value
            val ok = listOf(got, viaValue).all { c ->
                c != null && Math.abs(c.r - want.r) < 0.003 && Math.abs(c.g - want.g) < 0.003 && Math.abs(c.b - want.b) < 0.003 &&
                    Math.abs(c.a - want.a) < 0.003 && c.displayP3 == want.displayP3
            }
            check(ok) { "$text: $got, want $want" }
        }

        // wpt-values-2 (Swift twin: ios/Tests/Style/main.swift): relative colors (CSS Color 5 §4) from currentcolor and from a
        // color, channel keywords in calc(); a color computed from currentcolor inherits as such (Color 4 §6.4).
        run {
            val red = NNColor(1.0, 0.0, 0.0, 1.0)
            val green = NNColor.fromHex("#008000")!!
            fun near(c: NNColor?, w: NNColor): Boolean {
                val x = c?.clippedToSRGB ?: return false
                val y = w.clippedToSRGB
                return Math.abs(x.r - y.r) < 0.003 && Math.abs(x.g - y.g) < 0.003 && Math.abs(x.b - y.b) < 0.003 && Math.abs(x.a - y.a) < 0.003
            }
            val gray = NNColor.fromHex("#808080")!!.oklab
            for ((text, current, want) in listOf(
                Triple("hsl(from currentcolor 120 s l)", colorFromHsl(0.0, 1.0, 0.25, 1.0), green),
                Triple("oklab(from currentcolor l a b)", green, green), Triple("color(from currentcolor rec2020 r g b)", green, green),
                Triple("color(from currentcolor xyz-d50 x y z)", green, green), Triple("color(from currentcolor xyz x y z)", green, green),
                Triple("rgb(from #ff0000 r g b / 0.5)", green, NNColor(1.0, 0.0, 0.0, 0.5)),
                Triple("hsl(from #ff0000 calc(h + 120) s l)", green, NNColor.fromHex("#00ff00")!!),
                Triple("oklch(from #2563eb l c h / 50%)", green, NNColor.fromHex("#2563eb80")!!), Triple("lch(from #008000 l c h)", red, green),
                Triple("lab(from #008000 l a b)", red, green), Triple("hwb(from #008000 h w b)", red, green), Triple("color(from #008000 display-p3 r g b)", red, green),
                Triple("color(from #008000 srgb-linear r g b)", red, green), Triple("color(from #008000 a98-rgb r g b)", red, green),
                Triple("color(from #008000 prophoto-rgb r g b)", red, green), Triple("color(from #008000 srgb r g calc(b + 0.5))", red, NNColor.fromHex("#008080")!!),
                Triple("oklch(from currentcolor max(0.8, calc(l + 0.4)) c h / calc(alpha + 0.4))", NNColor.fromHex("#a1a1a1")!!, NNColor.fromHex("#ffffff")!!),
                Triple("oklch(from #808080 calc(l - 0.1) c h)", red, colorFromOklab(doubleArrayOf(gray[0] - 0.1, 0.0, 0.0), 1.0)),
                Triple("color(display-p3-linear 0.2 0.5 0.1)", red, NNColor.fromHex("#66be49")!!), Triple("color(from #66be49 display-p3-linear r g b)", red, NNColor.fromHex("#66be49")!!),
            )) {
                val got = NNCSSText.value(NNProp.backgroundColor, text, current).color
                check(near(got, want)) { "$text with currentcolor $current: $got, want $want" }
            }
            val t = NNStyleTable("""
            {"v": 1, "rem": 16, "inherited": ["color"], "tags": {},
             "classes": {"mix": [[1, "", {"color": "#ff0000", "backgroundColor": {"${'$'}css": "color-mix(in srgb, currentColor 50%, #008000)"}, "borderTopColor": "currentColor"}]],
               "rel": [[1, "", {"color": "#ff0000", "backgroundColor": {"${'$'}css": "hsl(from currentColor 120 s l)"}}]],
               "kid": [[2, "", {"color": "#000080", "backgroundColor": "inherit", "borderTopColor": "inherit"}]],
               "vmix": [[1, "", {"--c": "#ff0000", "color": "#000000", "backgroundColor": {"${'$'}css": "color-mix(in srgb, currentColor 50%, var(--c))"}}]],
               "vkid": [[2, "", {"--c": "#0000ff", "color": "#ffffff", "backgroundColor": "inherit"}]],
               "plain": [[1, "", {"color": "#ff0000"}]],
               "lhp": [[1, "", {"fontSize": 50, "lineHeight": 50}]], "lhc": [[2, "", {"fontSize": 42, "lineHeight": "2lh"}]],
               "lhs": [[2, "", {"fontSize": 42, "lineHeight": "calc(1lh + 4px)"}]],
               "org": [[1, "", {"transformOrigin": ["calc(50% + 50px)", "calc(100% + -30px)"], "translate": {"${'$'}css": "calc(50% + 2px) 0px"}}]],
               "vwt": [[1, "", {"transform": {"${'$'}css": "translateY(100vh)"}, "translate": {"${'$'}css": "0px 50dvh"}}]],
               "vmax": [[1, "", {"transform": {"${'$'}css": "translateY(max(100dvh, 100%))"}, "translate": {"${'$'}css": "max(10px, calc(min(50%, 30vw))) 0px"}}]],
               "gamut": [[1, "", {"backgroundColor": {"p3": [1.0929, 0.3013, 0.6982, 1]}, "color": {"${'$'}css": "lch(100 150 20)"}}]]}}
            """.toByteArray())
            val env = NNStyleEnv(dark = false, width = 400.0, height = 800.0)
            fun style(cls: String, parent: NNComputedStyle?) = NNStyleResolver.compute(t.rules("div", cls), table = t, env = env, parent = parent)
            val mix = style("mix", null); val mixKid = style("kid", mix); val rel = style("rel", null); val relKid = style("kid", rel)
            val navy = NNColor.fromHex("#000080")!!
            check(near(mix[NNProp.backgroundColor].color, red.mixed(green, 0.5, "srgb")) && near(mixKid[NNProp.backgroundColor].color, navy.mixed(green, 0.5, "srgb")) &&
                near(mixKid[NNProp.borderTopColor].color, navy) && near(rel[NNProp.backgroundColor].color, NNColor.fromHex("#00ff00")!!) &&
                near(relKid[NNProp.backgroundColor].color, green)) {
                "currentcolor through inherit: ${mixKid[NNProp.backgroundColor]}, border ${mixKid[NNProp.borderTopColor]}, relative ${relKid[NNProp.backgroundColor]}"
            }
            // the inherited template keeps the parent's custom properties, only currentcolor is the child's (Chrome: 255,128,128)
            val vmixKid = style("vkid", style("vmix", null))
            check(near(vmixKid[NNProp.backgroundColor].color, NNColor.fromHex("#ff8080")!!)) { "inherited currentcolor template with var(): ${vmixKid[NNProp.backgroundColor]}" }
            // the initial currentColor keyword is a bit, not a dictionary: an element without a currentcolor template has none
            val plain = style("plain", null); val plainKid = style("kid", plain)
            check(plain.currentColorTemplates == null && plain.currentColorKeywords == 0x5f && near(plainKid[NNProp.borderTopColor].color, navy)) {
                "plain element currentcolor: templates ${plain.currentColorTemplates}, keywords ${plain.currentColorKeywords}, kid border ${plainKid[NNProp.borderTopColor]}"
            }
            // calc() of % and px in composed values and list items (css-values calc-transform-origin-1)
            val org = style("org", null)
            fun mixed(p: Double, n: Double) = NNStyleValue.Lst(listOf(NNStyleValue.Percent(p), NNStyleValue.Num(n)))
            check(org[NNProp.transformOrigin] == NNStyleValue.Lst(listOf(mixed(50.0, 50.0), mixed(100.0, -30.0))) &&
                org[NNProp.translate] == NNStyleValue.Lst(listOf(mixed(50.0, 2.0), NNStyleValue.Num(0.0)))) {
                "transform-origin / translate with calc(% + px): ${org[NNProp.transformOrigin]}, ${org[NNProp.translate]}"
            }
            // `lh` in line-height is the parent's line height (css-values lh-unit-001)
            val lhp = style("lhp", null)
            check(style("lhc", lhp)[NNProp.lineHeight] == NNStyleValue.Num(100.0) && style("lhs", lhp)[NNProp.lineHeight] == NNStyleValue.Num(54.0)) {
                "line-height: 2lh under 50px: ${style("lhc", lhp)[NNProp.lineHeight]}, calc(1lh + 4px) ${style("lhs", lhp)[NNProp.lineHeight]}"
            }
            // viewport units in composed values, and a translation's min()/max() of a percentage (Base UI's Drawer),
            // resolved against the box (wpt-values-cascade)
            val vwt = style("vwt", null); val vmax = style("vmax", null)
            fun kw(s: String) = NNStyleValue.Keyword(s)
            fun n(d: Double) = NNStyleValue.Num(d)
            check(vwt[NNProp.transform] == NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf(kw("translate"), n(0.0), n(800.0))))) &&
                vwt[NNProp.translate] == NNStyleValue.Lst(listOf(n(0.0), n(400.0)))) {
                "viewport units in transform / translate: ${vwt[NNProp.transform]}, ${vwt[NNProp.translate]}"
            }
            val ty = vmax[NNProp.transform].list?.firstOrNull()?.list?.lastOrNull() ?: n(0.0)
            val tx = vmax[NNProp.translate].list?.firstOrNull() ?: n(0.0)
            check(ty == NNStyleValue.Lst(listOf(kw("max"), n(800.0), NNStyleValue.Percent(100.0))) && NNEnvLength.resolve(ty, 1000.0) == 1000.0 &&
                NNEnvLength.resolve(ty, 100.0) == 800.0 && listOf(10.0, 100.0, 1000.0).map { NNEnvLength.resolve(tx, it) } == listOf(10.0, 50.0, 120.0)) {
                "translateY(max(100dvh, 100%)) / max(10px, min(50%, 30vw)): $ty $tx"
            }
            // a color outside Display P3 keeps its components (the screen clips it once, as Chrome; WPT lch-l-over-100-2)
            val gamut = style("gamut", null)
            check(gamut[NNProp.backgroundColor].color.let { it != null && it.displayP3 && it.r > 1 } &&
                gamut[NNProp.color].color.let { it != null && it.displayP3 && it.r > 1 && it.g > 0.3 }) {
                "a color outside P3 unclipped: ${gamut[NNProp.backgroundColor]}, runtime lch() ${gamut[NNProp.color]}"
            }
            // percentages that cancel keep the <length-percentage> type (CSS Values 4 §10.9; WPT calc-height-block-1)
            val cancelled = NNEnvLength.evaluateLength("calc(40px + 10% - 20% / 2)", env, null, null, true)?.value
            val zeroPct = NNStyleValue.Lst(listOf(NNStyleValue.Percent(0.0), n(40.0)))
            check(cancelled == zeroPct && NNStyleValue.parse("calc(0% + 40px)", NNProp.height) == zeroPct &&
                NNEnvLength.evaluateLength("calc(40px + 2 * 5px)", env, null, null, true)?.value == n(50.0)) {
                "calc(40px + 10% - 20% / 2) as calc(0% + 40px): $cancelled"
            }
            // a text-indent calc() of a percentage and px keeps both parts (resolved at the layout width; WPT calc-text-indent-1)
            val indentSum = NNStyleValue.parse("calc(50% + -3px)", NNProp.textIndent)
            check(indentSum == NNStyleValue.Lst(listOf(NNStyleValue.Percent(50.0), n(-3.0)))) { "text-indent calc(50% + -3px): $indentSum" }
        }

        val (labChecks, labFailures) = labConformance(here)
        failures += labFailures
        val (nativeChecks, nativeFailures) = nativeStyleChecks()
        failures += nativeFailures
        // ios/Tests/Style/AnchoredPlacement.swift tests Presentation/ (not the shared core): no Kotlin twin
        val (overlayChecks, overlayFailures) = overlayAnimationChecks(here)
        failures += overlayFailures
        val (cssNextCount, cssNextFailures) = cssNextChecks(here)
        failures += cssNextFailures
        val (parityCount, parityFailures) = inlineParityChecks(here)
        failures += parityFailures
        val (cascadeCount, cascadeFailures) = cascadeChecks(here)
        failures += cascadeFailures
        val (cascade2Count, cascade2Failures) = cascadeChecks(here, "cascade-2")
        failures += cascade2Failures
        val (rtlCount, rtlFailures) = cascadeChecks(here, "rtl-logical")
        failures += rtlFailures
        val (cascade3Count, cascade3Failures) = cascadeChecks(here, "cascade-3")
        failures += cascade3Failures
        // corpus-depth: em custom properties inside calc() (shadcn/typeset's heading margins)
        val (depthCount, depthFailures) = cascadeChecks(here, "corpus-depth")
        failures += depthFailures
        // script-custom-properties: custom properties a script sets on <html>'s style or an element's
        val (scriptVarsCount, scriptVarsFailures) = cascadeChecks(here, "script-vars")
        failures += scriptVarsFailures
        // its skeptic round: shorthands beside their longhands (script-sh), templates of times, em and numbers (script-tm),
        // and every table with scriptVars switched with nothing set (the built values unchanged)
        val (scriptShCount, scriptShFailures) = cascadeChecks(here, "script-sh")
        failures += scriptShFailures
        val (scriptTmCount, scriptTmFailures) = cascadeChecks(here, "script-tm")
        failures += scriptTmFailures
        val (switchCount, switchFailures) = scriptSwitchChecks(here, listOf("script-vars", "script-sh", "script-tm", "cascade-3"))
        failures += switchFailures
        val (startingCount, startingFailures) = startingStyleChecks(here)
        failures += startingFailures
        // ui-sdk-native-gaps: run-time <style> elements' rules among the build's (layers, importance, specificity, media), vs Chrome
        val (runtimeSheetsCount, runtimeSheetsFailures) = cascadeChecks(here, "runtime-sheets")
        failures += runtimeSheetsFailures
        println("style conformance: $fixtureChecks fixture values + ${checked - fixtureChecks} state/inline checks + $labChecks styles-lab values + $nativeChecks --native-* checks + $overlayChecks overlay animation checks + $cssNextCount css-next checks + $parityCount inline-parity checks + $cascadeCount cascade-themes checks + $cascade2Count cascade-2 checks + $rtlCount rtl-logical checks + $cascade3Count cascade-3 checks + $depthCount corpus-depth checks + $scriptVarsCount script-vars checks + ${scriptShCount + scriptTmCount} script-sh/tm checks + $switchCount switch checks + $startingCount starting-style checks + $runtimeSheetsCount runtime-sheets checks, ${failures.size} failures")
        failures.take(if (System.getenv("NN_STYLE_ALL_FAILURES") == null) 40 else Int.MAX_VALUE).forEach { println("  FAIL $it") } // NN_STYLE_ALL_FAILURES=1: every one
        System.exit(if (failures.isEmpty()) 0 else 1)
    }

    private data class Quad(val dark: Boolean, val cls: String, val bg: String, val border: String?)

    // MARK: - styles-lab conformance (LabConformance.swift)

    internal fun labConformance(dir: File): Pair<Int, List<String>> {
        val table = NNStyleTable(File(dir, "styles-lab.json").readBytes())
        var labChecked = 0
        val labFailures = ArrayList<String>()
        for (name in listOf("light", "dark", "hover-group", "press-rotate", "hover-scale")) {
            val fixture = NNJSON.asObject(NNJSON.parse(File(dir, "styles-lab-$name.json").readBytes()))!!
            val env = NNStyleEnv(name == "dark", 402.0, 874.0)
            val root = LabNode(NNJSON.asObject(fixture["tree"])!!)
            val target = NNJSON.asList(fixture["target"])
            if (target != null) {
                var node = root
                for (i in target) node = node.children[NNJSON.asInt(i)!!.toInt()]
                var e: LabNode? = node
                while (e != null) {
                    e.state = if (NNJSON.asBool(fixture["press"]) == true) NNElementState.hover.union(NNElementState.active) else NNElementState.hover
                    e = e.parent
                }
            }
            fun walk(n: LabNode, parent: NNComputedStyle?, path: String) {
                val rules = table.rules(n.styleTag, n.classes.joinToString(" "), n.parent?.classes?.joinToString(" ") ?: "")
                val inline = if (n.hidden) listOf(NNDecl(NNProp.display, NNStyleValue.Keyword("none"))) else emptyList()
                val c = NNStyleResolver.compute(rules, inline = inline, table = table, env = env, state = n.styleState, node = n, parent = parent)
                for ((prop, theirs) in n.expected.entries.sortedBy { it.key }) {
                    val ok = labCompare(prop, c, theirs, n.expected) ?: continue
                    labChecked += 1
                    if (!ok) labFailures.add("[lab $name] $path .${n.classes.take(4).joinToString(".")} $prop: ours=${labDescribe(prop, c)} chrome=$theirs")
                }
                for ((i, child) in n.children.withIndex()) walk(child, c, "$path>${child.styleTag}[$i]")
            }
            walk(root, null, "html")
        }
        return labChecked to labFailures
    }

    /** "rgba(r, g, b, a)" → [r, g, b, a] in 0…255. */
    private fun rgbaString(s: String): List<Double>? {
        val inner = s.dropWhile { it != '(' }.drop(1).takeWhile { it != ')' }
        val n = NNSwift.split(inner, ',').mapNotNull { NNSwift.double(NNSwift.trimWhitespaces(it)) }
        return if (n.size == 4) listOf(n[0], n[1], n[2], n[3] * 255) else null
    }

    /** Our color as Chrome's canvas reports it: sRGB (P3 colors converted and clipped), 8 bit. */
    private fun srgb(c: NNColor): List<Double> {
        var x = c
        if (c.displayP3) {
            val l = c.linearSRGB
            fun gamma(v0: Double): Double {
                val v = minOf(maxOf(v0, 0.0), 1.0)
                return if (v > 0.0031308) 1.055 * Math.pow(v, 1 / 2.4) - 0.055 else 12.92 * v
            }
            x = NNColor(gamma(l[0]), gamma(l[1]), gamma(l[2]), c.a)
        }
        return listOf(x.r, x.g, x.b, x.a).map { NNSwift.rounded(it * 255) }
    }

    /** Compared premultiplied: the canvas round-trips translucent colors through 8-bit premultiplied pixels. */
    private fun sameColor(ours: NNColor?, theirs: String): Boolean {
        val t = rgbaString(theirs) ?: return false
        val o = ours?.let { srgb(it) } ?: listOf(0.0, 0.0, 0.0, 0.0)
        fun premultiplied(c: List<Double>) = c.take(3).map { it * c[3] / 255 } + c[3]
        return premultiplied(o).zip(premultiplied(t)).all { Math.abs(it.first - it.second) <= 3 }
    }

    /** Splits at top-level commas (colors contain commas inside parentheses). */
    private fun topLevel(s: String, sep: Char = ','): List<String> {
        val out = ArrayList<String>()
        val cur = StringBuilder()
        var depth = 0
        for (ch in s) {
            if (ch == '(') depth += 1 else if (ch == ')') depth -= 1
            if (ch == sep && depth == 0) { out.add(NNSwift.trimWhitespaces(cur.toString())); cur.setLength(0) } else cur.append(ch)
        }
        if (NNSwift.trimWhitespaces(cur.toString()).isNotEmpty()) out.add(NNSwift.trimWhitespaces(cur.toString()))
        return out
    }

    private val rgbaRegex = Regex("rgba?\\([^)]*\\)")

    /** Chrome shadow list → (color, numbers, inset), without the no-op ones Tailwind composes. */
    private fun shadows(s: String): List<Triple<String, List<Double>, Boolean>> {
        if (s == "none") return emptyList()
        return topLevel(s).mapNotNull { item ->
            val color = rgbaRegex.find(item)?.value ?: "rgba(0, 0, 0, 1)"
            val rest = item.replace(color, "")
            val nums = NNSwift.split(rest, ' ').mapNotNull { px(it) }
            val a = rgbaString(color)?.get(3) ?: 0.0
            if (a == 0.0 || nums.all { it == 0.0 }) null else Triple(color, nums, item.contains("inset"))
        }
    }

    private fun timing(s: String): NNTimingFunction {
        if (s.startsWith("cubic-bezier(")) {
            val n = NNSwift.split(s.substring(13).dropLast(1), ',').mapNotNull { NNSwift.double(NNSwift.trimWhitespaces(it)) }
            if (n.size == 4) return NNTimingFunction.Cubic(n[0], n[1], n[2], n[3])
        }
        if (s.startsWith("steps(")) {
            return NNTimingFunction.from(NNStyleValue.Lst(listOf(NNStyleValue.Keyword("steps"),
                NNStyleValue.Num(NNSwift.double(s.substring(6).takeWhile { it.isDigit() }) ?: 1.0))))
        }
        return NNTimingFunction.from(NNStyleValue.Keyword(s))
    }

    private fun near(a: Double?, b: Double?, tolerance: Double = 0.01): Boolean {
        if (a == null || b == null) return a == null && b == null
        return Math.abs(a - b) <= tolerance
    }

    /** Our transform list as a 2D matrix (a, b, c, d, e, f); null when it uses percentages (box-size dependent). */
    private fun matrix(list: List<NNStyleValue>): List<Double>? {
        var m = listOf(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
        fun then(t: List<Double>) { // m = m × t (CSS: left to right)
            m = listOf(m[0] * t[0] + m[2] * t[1], m[1] * t[0] + m[3] * t[1], m[0] * t[2] + m[2] * t[3], m[1] * t[2] + m[3] * t[3],
                m[0] * t[4] + m[2] * t[5] + m[4], m[1] * t[4] + m[3] * t[5] + m[5])
        }
        for (f in list) {
            val p = f.list ?: return null
            val name = p.firstOrNull()?.keyword ?: return null
            val v = p.drop(1).map { it.number }
            if (v.any { it == null }) return null
            val n = v.map { it!! }
            when (name) {
                "translate" -> then(listOf(1.0, 0.0, 0.0, 1.0, n[0], n[1]))
                "rotate" -> { val r = n[0] * Math.PI / 180; then(listOf(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0.0, 0.0)) }
                "scale" -> then(listOf(n[0], 0.0, 0.0, n[1], 0.0, 0.0))
                "skew" -> then(listOf(1.0, Math.tan(n[1] * Math.PI / 180), Math.tan(n[0] * Math.PI / 180), 1.0, 0.0, 0.0))
                "matrix" -> then(n)
                else -> return null
            }
        }
        return m
    }

    private fun filters(v: NNStyleValue): String {
        val list = v.list ?: emptyList()
        if (list.isEmpty()) return "none"
        return list.joinToString(" ") { f ->
            val p = f.list ?: emptyList()
            val name = p.firstOrNull()?.keyword ?: "?"
            val n = p.drop(1).mapNotNull { it.number }
            when (name) {
                "blur" -> "blur(${fmt(n.firstOrNull() ?: 0.0)}px)"
                "hue-rotate" -> "hue-rotate(${fmt(n.firstOrNull() ?: 0.0)}deg)"
                "drop-shadow" -> {
                    val c = if (p.size > 4) p[4].color?.let { srgb(it) } ?: emptyList() else emptyList()
                    "drop-shadow(rgba(${c.take(3).joinToString(", ") { fmt(it) }}, ${fmt((c.lastOrNull() ?: 0.0) / 255)}) ${n.take(3).joinToString(" ") { "${fmt(it)}px" }})"
                }
                else -> "$name(${fmt(n.firstOrNull() ?: 1.0)})"
            }
        }
    }

    private fun labDescribe(prop: String, c: NNComputedStyle): String = when (prop) {
        "transform" -> "${c[NNProp.transform]}"
        "filter" -> filters(c[NNProp.filter])
        "backdropFilter" -> filters(c[NNProp.backdropFilter])
        else -> {
            val p = NNProp.byName[prop]?.firstOrNull() ?: NNProp.byName[if (prop == "webkitLineClamp") "numberOfLines" else prop]?.firstOrNull()
            p?.let { "${c[it]}" } ?: "?"
        }
    }

    private fun labCompare(prop: String, c: NNComputedStyle, theirs: String, all: Map<String, String>): Boolean? {
        fun kw(p: NNProp): String = c[p].keyword ?: c[p].number?.let { fmt(it) } ?: "${c[p]}"
        fun byName(name: String) = NNProp.byName[name]!![0]
        return when (prop) {
            "display" -> {
                if (c.display == "none" && theirs != "none") false
                else kw(NNProp.display) == (if (theirs == "list-item" || theirs == "flow-root") "block" else theirs) // line-clamp: flow-root
            }
            "position", "visibility", "textOverflow", "outlineStyle" -> {
                if (prop == "outlineStyle" && theirs == "none") null else kw(byName(prop)) == theirs
            }
            "whiteSpace" -> kw(NNProp.whiteSpace) == theirs
            "zIndex" -> if (theirs == "auto") c[NNProp.zIndex].number == null else c[NNProp.zIndex].number == NNSwift.double(theirs)
            "overflowX", "overflowY" -> {
                // CSS: `visible` next to a clipping/scrolling axis computes to `auto`
                val mine = kw(if (prop == "overflowX") NNProp.overflowX else NNProp.overflowY)
                val other = kw(if (prop == "overflowX") NNProp.overflowY else NNProp.overflowX)
                (if (mine == "visible" && other != "visible" && other != "clip") "auto" else mine) == theirs
            }
            "aspectRatio" -> {
                if (theirs == "auto") c[NNProp.aspectRatio].number == null else {
                    val parts = NNSwift.split(theirs, '/').mapNotNull { NNSwift.double(NNSwift.trimWhitespaces(it)) }
                    parts.size == 2 && near(c[NNProp.aspectRatio].number, parts[0] / parts[1], 0.001)
                }
            }
            "marginTop", "marginBottom", "borderTopWidth", "borderBottomWidth", "outlineOffset" -> {
                if (prop == "outlineOffset" && all["outlineStyle"] == "none") null else near(c[byName(prop)].number, px(theirs))
            }
            "outlineWidth" -> if (all["outlineStyle"] == "none") null else near(c[NNProp.outlineWidth].number, px(theirs))
            "outlineColor" -> if (all["outlineStyle"] == "none") null else sameColor(c[NNProp.outlineColor].color, theirs)
            "borderTopLeftRadius" -> {
                val o = c[NNProp.borderTopLeftRadius].number ?: 0.0
                val t = px(theirs) ?: -1.0
                if (o >= 1e6) t >= 1e6 else near(o, t)
            }
            "borderTopColor" -> if (c[NNProp.borderTopWidth].number == 0.0) null else sameColor(c[NNProp.borderTopColor].color, theirs)
            "backgroundColor", "color" -> sameColor(c[byName(prop)].color, theirs)
            "fontWeight" -> near(c[NNProp.fontWeight].number, NNSwift.double(theirs))
            "opacity" -> near(c[NNProp.opacity].number, NNSwift.double(theirs), 0.001)
            "boxShadow", "textShadow" -> {
                val t = shadows(theirs)
                val o = (c[if (prop == "boxShadow") NNProp.boxShadow else NNProp.textShadow].list ?: emptyList())
                    .mapNotNull { (it as? NNStyleValue.Obj)?.members }
                if (o.size != t.size) false else o.zip(t).all { (mine, chrome) ->
                    val nums = listOf("x", "y", "blur", "spread").take(chrome.second.size).map { mine[it]?.number ?: 0.0 }
                    nums.zip(chrome.second).all { near(it.first, it.second, 0.5) } && sameColor(mine["color"]?.color, chrome.first) &&
                        (mine["inset"] != null) == chrome.third
                }
            }
            "filter" -> filters(c[NNProp.filter]) == theirs
            "backdropFilter" -> filters(c[NNProp.backdropFilter]) == theirs
            "transform" -> {
                val list = c[NNProp.transform].list ?: emptyList()
                if (theirs == "none") list.isEmpty() else {
                    val m = matrix(list)
                    if (m == null) null else {
                        val t = NNSwift.split(theirs.dropWhile { it != '(' }.drop(1).takeWhile { it != ')' }, ',')
                            .mapNotNull { NNSwift.double(NNSwift.trimWhitespaces(it)) }
                        t.size == 6 && m.zip(t).all { near(it.first, it.second, 0.001) }
                    }
                }
            }
            "rotate" -> if (theirs == "none") c[NNProp.rotate].number == null else near(c[NNProp.rotate].number, NNSwift.double(theirs.replace("deg", "")))
            "scale" -> {
                if (theirs == "none") c[NNProp.scale].list == null else {
                    val t = NNSwift.split(theirs, ' ').mapNotNull { NNSwift.double(it) }
                    val o = c[NNProp.scale].list?.mapNotNull { it.number } ?: emptyList()
                    o.size == 2 && near(o[0], t.firstOrNull()) && near(o[1], if (t.size > 1) t[1] else t.firstOrNull())
                }
            }
            "translate" -> {
                if (theirs == "none") c[NNProp.translate].list == null else {
                    val t = NNSwift.split(theirs, ' ').mapNotNull { px(it) }
                    val o = c[NNProp.translate].list?.mapNotNull { it.number } ?: emptyList()
                    o.size == 2 && near(o[0], t.firstOrNull()) && near(o[1], if (t.size > 1) t[1] else 0.0)
                }
            }
            "backgroundImage" -> {
                val bi = c[NNProp.backgroundImage].list?.firstOrNull()
                if (bi !is NNStyleValue.Obj) theirs == "none" else {
                    val o = bi.members
                    val kind = o["type"]?.keyword ?: ""
                    if (!theirs.startsWith("$kind-gradient(")) false else {
                        val args = topLevel(theirs.substring(kind.length + 10).dropLast(1))
                        val stops = args.filter { it.contains("rgba") }
                        val mine = o["stops"]?.list ?: emptyList()
                        if (mine.size != stops.size) false else mine.zip(stops).all { (m, s) ->
                            val p = m.list ?: emptyList()
                            val color = rgbaRegex.find(s)?.value ?: ""
                            val pos = NNSwift.double(NNSwift.trimWhitespaces(s.replace(color, "")).replace("%", ""))
                            val last = p.lastOrNull()
                            val mPos: Double? = if (last is NNStyleValue.Percent) last.value else if (last?.number == 0.0) 0.0 else null
                            sameColor(p.firstOrNull()?.color, color) && near(mPos, pos, 0.05)
                        }
                    }
                }
            }
            "textDecorationLine" -> kw(NNProp.textDecorationLine) == theirs
            "textDecorationStyle" -> if (all["textDecorationLine"] == "none") null else kw(NNProp.textDecorationStyle) == theirs
            "textDecorationColor" -> if (all["textDecorationLine"] == "none") null else sameColor(c[NNProp.textDecorationColor].color ?: c.color, theirs)
            "textDecorationThickness", "textUnderlineOffset" -> {
                val v = c[if (prop == "textDecorationThickness") NNProp.textDecorationThickness else NNProp.textUnderlineOffset]
                if (theirs == "auto") v.keyword == "auto" else near(v.number, px(theirs))
            }
            "webkitLineClamp" -> if (theirs == "none") (c[NNProp.numberOfLines].number ?: 0.0) == 0.0 else c[NNProp.numberOfLines].number == NNSwift.double(theirs)
            "animationName" -> (c[NNProp.animationName].list ?: emptyList()).mapNotNull { it.keyword }.joinToString(", ") == theirs
            "animationDuration", "animationDelay" -> {
                val mine = (c[if (prop == "animationDuration") NNProp.animationDuration else NNProp.animationDelay].list ?: emptyList()).mapNotNull { it.number }
                val t = topLevel(theirs).map { NNSwift.double(it.replace("s", "")) ?: -1.0 }
                mine.size == t.size && mine.zip(t).all { near(it.first, it.second) }
            }
            "animationTimingFunction" -> {
                val mine = (c[NNProp.animationTimingFunction].list ?: emptyList()).map { NNTimingFunction.from(it) }
                mine == topLevel(theirs).map { timing(it) }
            }
            "animationIterationCount" -> {
                val mine = (c[NNProp.animationIterationCount].list ?: emptyList()).map { it.keyword ?: it.number?.let { n -> fmt(n) } ?: "?" }
                mine.joinToString(", ") == theirs
            }
            "animationDirection" -> (c[NNProp.animationDirection].list ?: emptyList()).mapNotNull { it.keyword }.joinToString(", ") == theirs
            "transitionProperty" -> {
                val names = topLevel(theirs).filter { !it.startsWith("--") }.map { it.replace("-webkit-", "") }
                val seen = HashSet<String>()
                val t = names.filter { seen.add(it) }.map { n ->
                    n.split('-').withIndex().joinToString("") { (i, part) -> if (i == 0) part else capitalized(part) }
                }
                when (val v = c[NNProp.transitionProperty]) {
                    is NNStyleValue.Keyword -> listOf(v.value) == t
                    is NNStyleValue.Lst -> v.items.mapNotNull { it.keyword } == t
                    else -> false
                }
            }
            "transitionDuration" -> near(c[NNProp.transitionDuration].number, NNSwift.double(topLevel(theirs).firstOrNull()?.replace("s", "") ?: ""))
            "transitionTimingFunction" -> {
                val first = topLevel(theirs).firstOrNull()
                if (first == null) false else NNTimingFunction.from(c[NNProp.transitionTimingFunction]) == timing(first)
            }
            "gridColumnStart", "gridColumnEnd", "gridRowStart", "gridRowEnd" -> when (val v = c[byName(prop)]) {
                is NNStyleValue.Obj -> theirs == "span ${fmt(v.members["span"]?.number ?: 0.0)}"
                is NNStyleValue.Num -> theirs == fmt(v.value)
                else -> theirs == "auto"
            }
            "gridAutoRows" -> {
                val mine = (c[NNProp.gridAutoRows].list ?: emptyList()).map { v -> v.number?.let { "${fmt(it)}px" } ?: v.keyword ?: "?" }
                (if (mine.isEmpty()) "auto" else mine.joinToString(" ")) == theirs
            }
            else -> null
        }
    }

    /** Swift's `String.capitalized`: first letter upper, the rest lower. */
    private fun capitalized(s: String): String = if (s.isEmpty()) s else s.substring(0, 1).uppercase() + s.substring(1).lowercase()

    // MARK: - `--native-*` custom properties (NativeStyle.swift)

    internal fun nativeStyleChecks(): Pair<Int, List<String>> {
        var nChecked = 0
        val nFailures = ArrayList<String>()
        fun check(ok: Boolean, what: () -> String) {
            nChecked += 1
            if (!ok) nFailures.add("native: " + what())
        }
        val table = NNStyleTable("""{"v":1,"rem":16,"inherited":["color"],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},
            "tags":{},"children":{},"keyframes":{},"unsupported":{},
            "classes":{
              "sheet":[[1,"",{"--native-presentation":"sheet"}]],
              "md:popover":[[2,"w>=768",{"--native-presentation":"popover"}]],
              "glass":[[3,"",{"--native-material":"glass"}]],
              "clear":[[4,"",{"--native-material":"glass-clear"}]],
              "blur":[[5,"",{"--native-material":"blur"}]],
              "dark:none":[[6,"dark",{"--native-material":"none"}]],
              "backdrop":[[7,"",{"backdropFilter":{"${'$'}css":"blur(12px)"}}]],
              "backdrop-mix":[[7,"",{"backdropFilter":{"${'$'}css":"blur(8px) brightness(0.5) saturate(1.5)"}}]],
              "backdrop-dim":[[7,"",{"backdropFilter":{"${'$'}css":"brightness(0.75)"}}]],
              "backdrop-sat":[[7,"",{"backdropFilter":{"${'$'}css":"saturate(2)"}}]],
              "bg-white/60":[[8,"",{"backgroundColor":"#ffffff99"}]],
              "bg-white":[[9,"",{"backgroundColor":"#ffffff"}]],
              "bg-white/90":[[9,"",{"backgroundColor":"#ffffffe6"}]],
              "scrim":[[10,"",{"position":"fixed","top":0,"right":0,"bottom":0,"left":0}]],
              "rt:bg-black":[[11,"reduce-transparency",{"backgroundColor":"#000000"}]],
              "native-look-platform":[[12,"",{"--native-look":"platform"}]],
              "native-look-web":[[13,"",{"--native-look":"web"}]],
              "native-picker-wheels":[[14,"",{"--native-picker-style":"wheels"}]],
              "p-4":[[15,"",{"paddingLeft":16,"paddingTop":16,"backgroundColor":"#ffffff"}]]
            }}""".toByteArray())
        val phone = NNStyleEnv(false, 402.0, 874.0)
        val glassPhone = phone.copy(liquidGlass = true)
        fun style(cls: String, env: NNStyleEnv = glassPhone, parent: NNComputedStyle? = NNComputedStyle.initial, inline: Map<String, String> = emptyMap()) =
            NNStyleResolver.compute(table.rules("div", cls), inlineNative = inline, table = table, env = env, parent = parent)

        // cascade: variants per environment, presentation inherits, the material belongs to the element declaring it
        check(style("sheet md:popover").native["--native-presentation"] == "sheet") { "md: variant off on a phone" }
        val tablet = glassPhone.copy(width = 820.0)
        val popover = style("sheet md:popover", env = tablet)
        check(popover.native["--native-presentation"] == "popover") { "md: variant on at 820 pt" }
        val parent = style("sheet glass backdrop bg-white/60")
        val child = style("", parent = parent)
        check(child.native["--native-presentation"] == "sheet" && child.native["--native-material"] == null && child.material == NNMaterial.none) {
            "presentation inherits, material does not: ${child.native}"
        }
        check(style("", inline = mapOf("--native-material" to "blur")).material.kind == NNMaterial.Kind.BLUR) { "inline --native-material" }
        // pull-to-refresh (SPEC §10.10): --native-refresh belongs to its element too (NNDocument.refreshOwner)
        val refreshing = style("sheet", inline = mapOf("--native-refresh" to "auto"))
        check(refreshing.native["--native-refresh"] == "auto" && style("", parent = refreshing).native["--native-refresh"] == null) {
            "--native-refresh does not inherit: ${style("", parent = refreshing).native}"
        }

        // materials (SPEC §10.0, §10.2): no automatic glass; backdrop-filter is drawn as CSS, native materials are opt-in
        fun material(cls: String, env: NNStyleEnv = glassPhone) = style(cls, env = env).material
        val css = material("backdrop bg-white/60")
        check(css.kind == NNMaterial.Kind.BACKDROP && css.blurRadius == 12.0 && css.brightness == 1.0 && css.color == null &&
            css.reason == "backdrop-filter: blur(12px)") { "backdrop-blur over a translucent background stays CSS (never glass): $css" }
        check(material("backdrop").summary == "backdrop (backdrop-filter: blur(12px))") { "without a background: ${material("backdrop").summary}" }
        check(material("backdrop bg-white").kind == NNMaterial.Kind.BACKDROP) { "under an opaque background (drawn, hidden by the background, as on the web)" }
        check(material("backdrop bg-white/90").kind == NNMaterial.Kind.BACKDROP && material("backdrop bg-white/60 scrim").kind == NNMaterial.Kind.BACKDROP) {
            "nearly opaque backgrounds and full-screen scrims are no special cases"
        }
        check(material("bg-white/60") == NNMaterial.none) { "no backdrop-filter, nothing declared: no material" }
        check(material("glass").kind == NNMaterial.Kind.GLASS && material("glass").color == null) { "native-glass without a background: untinted glass" }
        check(material("glass backdrop bg-white/60").kind == NNMaterial.Kind.GLASS && material("glass backdrop bg-white/60").color == NNColor.fromHex("#ffffff99")) {
            "native-glass is tinted by the background"
        }
        check(material("clear backdrop bg-white/60").kind == NNMaterial.Kind.GLASS_CLEAR) { "native-glass-clear" }
        check(material("blur bg-white/60").summary == "blur (--native-material: blur)") { "native-blur" }
        val darkEnv = glassPhone.copy(dark = true)
        check(material("glass backdrop bg-white/60 dark:none", env = darkEnv).summary == "backdrop (--native-material: none; backdrop-filter: blur(12px))") {
            "dark: variant back to the CSS: ${material("glass backdrop bg-white/60 dark:none", env = darkEnv).summary}"
        }
        check(material("dark:none", env = darkEnv).summary == "none (--native-material: none; backdrop-filter: nothing drawn)") { "none without a backdrop filter" }
        // juno-native-apis: without Liquid Glass (Android, iOS < 26) glass is the element's CSS (the web's look)
        check(material("glass backdrop bg-white/60", env = phone).summary == "backdrop (--native-material: glass; Liquid Glass needs iOS 26; backdrop-filter: blur(12px))") {
            "no Liquid Glass: glass falls back to the CSS backdrop-filter: ${material("glass backdrop bg-white/60", env = phone).summary}"
        }
        check(material("clear bg-white/60", env = phone).kind == NNMaterial.Kind.NONE) { "no Liquid Glass: glass without backdrop-filter is the CSS background" }
        check(material("glass backdrop bg-white/60", env = phone.copy(reduceTransparency = true)).kind == NNMaterial.Kind.BACKDROP) {
            "no Liquid Glass + Reduce Transparency: the CSS backdrop-filter"
        }
        check(material("backdrop bg-white/60", env = phone).kind == NNMaterial.Kind.BACKDROP) { "backdrop-filter is the same before iOS 26" }
        check(style("backdrop bg-white/60", inline = mapOf("--native-material" to "auto")).material.summary ==
            "backdrop (unknown --native-material: auto; backdrop-filter: blur(12px))") { "auto is gone: unknown values keep the CSS" }
        val mixed = material("backdrop-mix")
        check(mixed.kind == NNMaterial.Kind.BACKDROP && mixed.blurRadius == 8.0 && Math.abs(mixed.brightness - 0.5) < 1e-9 &&
            mixed.reason == "backdrop-filter: blur(8px) brightness(0.5) saturate(1.5)") { "blur, brightness and saturate drawn: $mixed" }
        check(material("backdrop-dim").summary == "backdrop (backdrop-filter: brightness(0.75))") { "brightness alone: ${material("backdrop-dim").summary}" }
        check(material("backdrop-sat").summary == "backdrop (backdrop-filter: saturate(2))") { material("backdrop-sat").summary }

        // Reduce Transparency: glass and the system blur become the background over the opaque material color (the
        // reduce-transparency atom lets CSS choose); CSS backdrop-filter is unchanged, as in Safari
        val reduced = glassPhone.copy(reduceTransparency = true)
        val solid = material("glass backdrop bg-white/60", env = reduced)
        check(solid.kind == NNMaterial.Kind.SOLID && solid.color?.let { it.a == 1.0 && Math.abs(it.r - (0.6 + 0.4 * 242 / 255)) < 1e-9 && Math.abs(it.b - (0.6 + 0.4 * 247 / 255)) < 1e-9 } == true &&
            solid.reason == "Reduce Transparency, instead of glass (--native-material: glass)") { "solid fill: $solid" }
        val custom = style("glass backdrop bg-white/60 rt:bg-black", env = reduced)
        check(custom[NNProp.backgroundColor] == NNStyleValue.Color(NNColor.fromHex("#000000")!!) && custom.material.kind == NNMaterial.Kind.SOLID &&
            custom.material.color == NNColor.fromHex("#000000")) { "reduce-transparency atom: ${custom.material.summary}" }
        check(material("backdrop bg-white/60", env = reduced).kind == NNMaterial.Kind.BACKDROP) { "CSS backdrop-filter under Reduce Transparency" }
        check(material("glass backdrop bg-white/60 dark:none", env = reduced.copy(dark = true)).kind == NNMaterial.Kind.BACKDROP) { "none stays CSS" }
        check(table.rules("div", "rt:bg-black").dependency.contains(NNStyleDependency.accessibility)) { "reduce-transparency is an accessibility dependency" }

        // presentations (SPEC §10.1)
        fun present(declared: String?, overlay: NNPresentation.Overlay, regular: Boolean = false): String {
            val d = NNPresentation.decide(declared, overlay, regular)
            return "${d.presentation.rawValue} (${d.reason})"
        }
        // web-faithful by default: the app's markup; a Drawer is a sheet; no touch opens a tooltip
        check(present(null, NNPresentation.Overlay.POPOVER) == "inline (auto: popover, the app's markup)") { present(null, NNPresentation.Overlay.POPOVER) }
        check(present("auto", NNPresentation.Overlay.POPOVER, regular = true) == "inline (auto: popover, the app's markup)") { present("auto", NNPresentation.Overlay.POPOVER, true) }
        check(present(null, NNPresentation.Overlay.DIALOG) == "modal (auto: dialog, the app's markup over the screen)" && present(null, NNPresentation.Overlay.SHEET) == "modal (auto: sheet, the app's markup over the screen)") { "dialog, sheet" }
        check(present(null, NNPresentation.Overlay.MENU) == "inline (auto: menu, the app's markup)" && present(null, NNPresentation.Overlay.SELECT) == "inline (auto: select, the app's markup)") { "menu, select" }
        check(present(null, NNPresentation.Overlay.DRAWER) == "sheet (auto: drawer)") { present(null, NNPresentation.Overlay.DRAWER) }
        check(present(null, NNPresentation.Overlay.TOOLTIP) == "none (auto: tooltip, no touch opens it)" && present(null, NNPresentation.Overlay.TOOLTIP, regular = true) == "callout (auto: tooltip on pointer hover)") { present(null, NNPresentation.Overlay.TOOLTIP) }
        // `system`: the platform's presentations by size class (the former default)
        check(present("system", NNPresentation.Overlay.POPOVER) == "sheet (--native-presentation: system, compact width)" && present("system", NNPresentation.Overlay.POPOVER, regular = true) == "popover (--native-presentation: system, regular width)") { present("system", NNPresentation.Overlay.POPOVER) }
        check(present("system", NNPresentation.Overlay.DIALOG) == "sheet (--native-presentation: system, dialog, compact width)" &&
            present("system", NNPresentation.Overlay.DIALOG, regular = true) == "modal (--native-presentation: system, dialog, regular width)") {
            "system dialog: sheet on compact width, centered modal on regular width"
        }
        check(present("system", NNPresentation.Overlay.SHEET) == "sheet (--native-presentation: system, sheet)") { present("system", NNPresentation.Overlay.SHEET) }
        check(present("system", NNPresentation.Overlay.TOOLTIP) == "callout (--native-presentation: system, tooltip on long-press)") { present("system", NNPresentation.Overlay.TOOLTIP) }
        check(present(popover.native["--native-presentation"], NNPresentation.Overlay.DIALOG) == "popover (--native-presentation: popover)") { "declared wins" }
        check(present("drawer", NNPresentation.Overlay.POPOVER) == "inline (unknown --native-presentation: drawer; auto: popover, the app's markup)") { present("drawer", NNPresentation.Overlay.POPOVER) }
        val configured = NNPresentation.decide(null, NNPresentation.Overlay.POPOVER, false, configured = "popover")
        check(configured.presentation == NNPresentation.POPOVER && configured.reason == "config presentation.popover: popover") { configured.reason }
        val system = NNPresentation.decide(null, NNPresentation.Overlay.SHEET, false, configured = "system")
        check(system.presentation == NNPresentation.SHEET && system.reason == "config presentation.dialog: system, sheet") { system.reason }
        check(NNPresentation.decide("inline", NNPresentation.Overlay.MENU, false, configured = "system").presentation == NNPresentation.INLINE) { "CSS beats config system" }
        check(NNPresentation.decide("sheet", NNPresentation.Overlay.POPOVER, false, configured = "popover").presentation == NNPresentation.SHEET) { "CSS beats config" }
        // --native-look (SPEC §10.12; ios/Tests/Style/NativeStyle.swift's twin)
        val plat = style("native-look-platform")
        check(NNNativeLook.isPlatform(style("", parent = plat)) && !NNNativeLook.isPlatform(style(""))) { "look inherits, web by default" }
        check(!NNNativeLook.isPlatform(style("native-look-web", parent = plat))) { "native-look-web on a subtree" }
        check(NNNativeLook.pickerStyle(style("native-picker-wheels", parent = plat)) == "wheels" && NNNativeLook.pickerStyle(plat) == "compact") { "picker style" }
        fun look(tag: String, props: Map<String, NNValue>, s: NNComputedStyle = plat): String {
            val (c, reason) = NNNativeLook.control(tag, props, s)
            return c?.name?.lowercase() ?: "web: $reason"
        }
        fun str(v: String) = NNValue.Str(v)
        fun slider(vararg v: Double, vertical: Boolean = false) = NNValue.Obj(mapOf("values" to NNValue.Arr(v.map { NNValue.Number(it) })) +
            (if (vertical) mapOf("orientation" to str("vertical")) else emptyMap()))
        val looks = listOf(
            look("button", mapOf("role" to str("switch"))), look("button", mapOf("role" to str("switch")), style("")),
            look("span", mapOf("\$nnSlider" to slider(40.0))), look("span", mapOf("\$nnSlider" to slider(20.0, 80.0))), look("span", mapOf("\$nnSlider" to slider(1.0, vertical = true))),
            look("select", emptyMap()), look("select", mapOf("multiple" to NNValue.Bool(true))),
            look("input", mapOf("type" to str("checkbox"))), look("input", mapOf("type" to str("checkbox"), "switch" to NNValue.Bool(true))),
            look("input", mapOf("type" to str("checkbox"), "role" to str("switch"))), look("input", mapOf("type" to str("range"))),
            look("input", mapOf("type" to str("date"))), look("input", mapOf("type" to str("datetime-local"))), look("input", mapOf("type" to str("month"))),
            look("input", mapOf("type" to str("color"))), look("div", mapOf("role" to str("radio"))),
        )
        check(looks == listOf("switch", "web: ", "slider", "web: --native-look: platform; a range of two thumbs keeps the web look (platform sliders have one)",
            "web: --native-look: platform; a vertical slider keeps the web look (no platform vertical slider)",
            "field", "web: --native-look: platform; a multiple select keeps the web look",
            "web: --native-look: platform; a checkbox keeps the web look", "field", "field", "field", "field", "field",
            "web: --native-look: platform; month and week inputs keep the web look (no platform picker)", "web: ", "web: ")) { "native-look controls: $looks" }
        val sw = style("native-look-platform p-4")
        NNNativeLook.adjust(sw, NNNativeLook.Control.SWITCH, 51f, 31f)
        check(sw[NNProp.width] == NNStyleValue.Num(51.0) && sw[NNProp.height] == NNStyleValue.Num(31.0) && sw[NNProp.paddingLeft] == NNStyleValue.Num(0.0) &&
            sw[NNProp.paddingTop] == NNStyleValue.Num(0.0) && sw[NNProp.backgroundColor] == NNStyleValue.Color(NNColor.clear) && sw[NNProp.flexShrink] == NNStyleValue.Num(0.0)) { "adjust: the switch's size, no own paint" }
        val field = style("native-look-platform p-4")
        NNNativeLook.adjust(field, NNNativeLook.Control.FIELD, 0f, 0f, autoWidth = true)
        check(field[NNProp.width] == NNStyleValue.Keyword("auto") && field[NNProp.height] == NNStyleValue.Keyword("auto") && field[NNProp.paddingLeft] == NNStyleValue.Num(0.0)) { "adjust: a field sizes itself" }
        val thumb = style("")
        NNNativeLook.adjustChild(thumb)
        check(thumb[NNProp.opacity] == NNStyleValue.Num(0.0)) { "a platform control's children are not drawn" }
        for (overlay in listOf(NNPresentation.Overlay.MENU, NNPresentation.Overlay.SELECT)) {
            for (setting in listOf("menu", "system")) {
                check(NNPresentation.decide(setting, overlay, false).presentation == NNPresentation.INLINE) { "ignore old $setting on $overlay" }
                check(NNPresentation.decide(null, overlay, true, configured = setting).presentation == NNPresentation.INLINE) { "ignore old config on $overlay" }
            }
        }
        // :not([attr]) in structural matches (shadcn's Base UI variants: `[data-checked]:not([data-checked="false"])`)
        val negated = NNStyleTable("""{"v":1,"rem":16,"inherited":["color"],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},
            "tags":{},"children":{},"keyframes":{},"unsupported":{},
            "classes":{"on":[[1,"",{"color":"#ff0000"},{"a":[["data-checked"],["!data-checked","=","false"]]}]]}}""".toByteArray())
        fun isOn(value: String?): Boolean {
            val node = LabNode(mapOf("tag" to "button", "cls" to listOf("on"), "attrs" to (if (value != null) mapOf("data-checked" to value) else emptyMap<String, String>()),
                "expected" to emptyMap<String, String>(), "children" to emptyList<Map<String, Any?>>()))
            val s = NNStyleResolver.compute(negated.rules("button", "on"), table = negated, env = phone, node = node, parent = NNComputedStyle.initial)
            return s[NNProp.color] != NNComputedStyle.initial[NNProp.color]
        }
        check(isOn("") && isOn("true") && !isOn("false") && !isOn(null)) { ":not([data-checked=false])" }

        // haptics (SPEC §10.8): the vectors of ios/Tests/Style/NativeStyle.swift
        fun haptic(declared: String?, automatic: NNHaptic? = null): String {
            val (h, reason) = NNHaptic.decide(declared, automatic)
            return "${h?.rawValue ?: "nil"} ($reason)"
        }
        check(haptic(null) == "nil ()" && haptic("auto") == "nil ()") { "no haptic on a plain tap: ${haptic(null)}" }
        check(haptic("light") == "light (--native-haptic: light)" && haptic(" success ") == "success (--native-haptic: success)") { haptic(" success ") }
        check(listOf("medium", "heavy", "soft", "rigid", "selection", "warning", "error").all { NNHaptic.decide(it, null).first?.rawValue == it }) { "every CSS kind" }
        check(haptic(null, NNHaptic.TOGGLE_ON) == "toggle-on (automatic: toggle-on)" && haptic("none", NNHaptic.TOGGLE_OFF) == "nil (--native-haptic: none)") { "a switch's own, none turns it off" }
        check(haptic("heavy", NNHaptic.TOGGLE_ON) == "heavy (--native-haptic: heavy)") { "declared beats a switch's own" }
        check(haptic("toggle-on") == "nil (unknown --native-haptic: toggle-on; )" && haptic("buzz", NNHaptic.TOGGLE_OFF) == "toggle-off (unknown --native-haptic: buzz; automatic: toggle-off)") {
            "only CSS kinds: ${haptic("buzz", NNHaptic.TOGGLE_OFF)}"
        }
        val haptics = NNStyleTable("""{"v":1,"rem":16,"inherited":["color"],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},
            "tags":{},"children":{},"keyframes":{},"unsupported":{},
            "classes":{"native-haptic":[[1,"",{"--native-haptic":"light"}]],"md:native-haptic-heavy":[[2,"w>=768",{"--native-haptic":"heavy"}]],
              "data-[state=on]:native-haptic-success":[[3,"",{"--native-haptic":"success"},{"a":[["data-state","=","on"]]}]]}}""".toByteArray())
        fun declared(cls: List<String>, attrs: Map<String, String> = emptyMap(), env: NNStyleEnv = phone, parent: NNComputedStyle = NNComputedStyle.initial): NNComputedStyle {
            val node = LabNode(mapOf("tag" to "button", "cls" to cls, "attrs" to attrs, "expected" to emptyMap<String, String>(), "children" to emptyList<Map<String, Any?>>()))
            return NNStyleResolver.compute(haptics.rules("button", cls.joinToString(" ")), table = haptics, env = env, node = node, parent = parent)
        }
        val tapped = declared(listOf("native-haptic", "md:native-haptic-heavy"))
        check(tapped.native["--native-haptic"] == "light" && declared(listOf("native-haptic", "md:native-haptic-heavy"), env = phone.copy(width = 820.0, height = 1180.0)).native["--native-haptic"] == "heavy") {
            "md: variant: ${tapped.native["--native-haptic"]}"
        }
        check(declared(listOf("data-[state=on]:native-haptic-success"), mapOf("data-state" to "on")).native["--native-haptic"] == "success" &&
            declared(listOf("data-[state=on]:native-haptic-success"), mapOf("data-state" to "off")).native["--native-haptic"] == null) { "data-[state=on]: variant" }
        check(declared(emptyList(), parent = tapped).native["--native-haptic"] == "light") { "inherits (a button's label span)" }

        // lengths left for the runtime, told from the keyword values every element has (the resolver's hot path)
        for (k in listOf("5cqi", "-2.5cqmin", ".5cqw", "12cqmax", "env(safe-area-inset-top)", "-env(safe-area-inset-bottom)",
                "calc(68px + max(env(safe-area-inset-bottom), 12px))", "max(16px, min(5cqi, 48px))", "-min(1px, 2cqh)", "calc(100vh - 2cqb)"))
            check(NNEnvLength.isRuntime(k)) { "$k is a runtime length" }
        for (k in listOf("", "flex", "inline-flex", "row", "hidden", "stretch", "auto", "fit-content", "cubic-bezier(0.4, 0, 0.2, 1)", "100%"))
            check(!NNEnvLength.isRuntime(k)) { "$k is not a runtime length" }

        // attributes that relations without classes look at (`details[open] > summary`): changing one restyles
        // relatives; a relation with classes is found by its classes
        val relations = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"tags":{"summary":[[1,"",{"color":"#ff0000"},{"r":[">",{"t":"details","a":[["open"]]}]}]]},
            "classes":{"x":[[2,"",{"color":"#00ff00"},{"r":[" ",{"c":["group"],"a":[["data-on"]]}]}]],
                       "y":[[3,"",{"color":"#0000ff"},{"r":[" ",{"a":[["!data-closed"]]}]}]]}}""".toByteArray())
        check(relations.relationAttributes == setOf("open", "data-closed")) { "relation attributes ${relations.relationAttributes}" }
        check(relations.relationClasses == setOf("group")) { "relation classes ${relations.relationClasses}" }

        // env(safe-area-inset-*) inside calc()/max()/min() (the compiler's strings, src/compiler/styles/values.ts)
        val safe = NNStyleTable("""{"v":1,"rem":16,"inherited":["color"],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},
            "tags":{},"children":{},"keyframes":{},"unsupported":{},
            "classes":{
              "toast":[[1,"",{"bottom":"calc(68px + max(env(safe-area-inset-bottom), 12px))"}]],
              "pb":[[2,"",{"paddingBottom":"max(env(safe-area-inset-bottom), 12px)"}]],
              "pt":[[3,"",{"paddingTop":"env(safe-area-inset-top)","marginTop":"-env(safe-area-inset-top)"}]],
              "h":[[4,"",{"height":"calc(100dvh + -env(safe-area-inset-top))"}]],
              "w":[[5,"",{"width":"calc(100% + -env(safe-area-inset-left))"}]],
              "inline":[[6,"",{"top":"calc(10px - min(env(safe-area-inset-top), 20px))"}]]
            }}""".toByteArray())
        val notched = phone.copy(safeArea = listOf(62.0, 0.0, 34.0, 0.0))
        val flat = phone.copy(safeArea = listOf(20.0, 0.0, 0.0, 0.0))
        fun safeStyle(cls: String, env: NNStyleEnv) = NNStyleResolver.compute(safe.rules("div", cls), table = safe, env = env, parent = NNComputedStyle.initial)
        check(safeStyle("toast", notched)[NNProp.bottom] == NNStyleValue.Num(102.0) && safeStyle("toast", flat)[NNProp.bottom] == NNStyleValue.Num(80.0)) {
            "calc(68px + max(env(bottom), 12px))"
        }
        check(safeStyle("pb", notched)[NNProp.paddingBottom] == NNStyleValue.Num(34.0) && safeStyle("pb", flat)[NNProp.paddingBottom] == NNStyleValue.Num(12.0)) {
            "max(env(bottom), 12px)"
        }
        check(safeStyle("pt", notched)[NNProp.paddingTop] == NNStyleValue.Num(62.0) && safeStyle("pt", notched)[NNProp.marginTop] == NNStyleValue.Num(-62.0)) {
            "env() and -env()"
        }
        check(safeStyle("h", notched)[NNProp.height] == NNStyleValue.Num(874.0 - 62)) { "calc(100dvh - env(top))" }
        check(safeStyle("w", notched)[NNProp.width].number == null) { "a percentage with env() stays unresolved" }
        check(safeStyle("inline", notched)[NNProp.top] == NNStyleValue.Num(-10.0) && safeStyle("inline", flat)[NNProp.top] == NNStyleValue.Num(-10.0)) {
            "calc(10px - min(env(top), 20px))"
        }
        // control-default-sizes-finish: the UA's themed control frame (ua.ts: a border-image on input / button) gives way to
        // any author border longhand, border-radius or background, from a class or the style attribute (Chrome's
        // LayoutTheme::IsControlStyled); author color / padding keep it; an author border-image stays (lockstep: the DOM
        // suite's "control frame" block). MAIN 5a364a8f kept it in every case (cds-skeptic).
        val frameSrc = """{"${'$'}css":"linear-gradient(to bottom, #767676, #767676)"}"""
        val cf = NNStyleTable("""{"v":1,"rem":16,"inherited":[],"vars":{"light":{},"dark":{}},"initial":{},"fonts":{},"children":{},
            "keyframes":{},"unsupported":{},"ua":4,
            "tags":{"input":[[1,"",{"display":"inline-block","borderWidth":2,"borderStyle":"inset","borderColor":"#767676",
              "borderImageSource":$frameSrc,"borderImageSlice":[1,1,1,1],"borderImageWidth":["0.5x","0.5x","0.5x","0.5x"]}]]},
            "classes":{
              "bc":[[4,"",{"borderTopColor":"#ff0000","borderRightColor":"#ff0000","borderBottomColor":"#ff0000","borderLeftColor":"#ff0000"}]],
              "br":[[5,"",{"borderTopLeftRadius":10,"borderTopRightRadius":10,"borderBottomRightRadius":10,"borderBottomLeftRadius":10}]],
              "bb":[[6,"",{"borderBottomWidth":3,"borderBottomStyle":"solid","borderBottomColor":"#0000ff"}]],
              "btn":[[7,"",{"backgroundColor":"#0070f3","color":"#ffffff","paddingLeft":16}]],
              "fg":[[8,"",{"color":"#ff0000","paddingLeft":9}]],
              "own":[[9,"",{"borderImageSource":{"${'$'}css":"linear-gradient(to bottom, #008000, #008000)"}}]]
            }}""".toByteArray())
        fun framed(cls: String, style: Map<String, Any> = emptyMap()): Boolean =
            NNStyleResolver.compute(cf.rules("input", cls), inline = NNInlineStyle.decls(style), table = cf, env = phone, parent = NNComputedStyle.initial)[NNProp.borderImageSource] != NNStyleValue.Keyword("none")
        for ((cls, style, want) in listOf(Triple("", emptyMap<String, Any>(), true), Triple("fg", emptyMap(), true), Triple("own br", emptyMap(), true),
                Triple("bc", emptyMap(), false), Triple("br", emptyMap(), false), Triple("bb", emptyMap(), false), Triple("btn", emptyMap(), false),
                Triple("", mapOf("borderColor" to "red"), false), Triple("", mapOf("borderWidth" to 4), false), Triple("", mapOf("background" to "#222"), false),
                Triple("fg", mapOf("color" to "blue"), true))) {
            check(framed(cls, style) == want) { "control frame: input .$cls $style ${if (want) "keeps" else "drops"} the UA border-image" }
        }
        return nChecked to nFailures
    }
}

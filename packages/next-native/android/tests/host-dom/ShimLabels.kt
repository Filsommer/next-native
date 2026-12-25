// A Base UI Checkbox / Switch / Radio shim root (`$nnLabelable`, a <span> with the role) is named by its `<label for>` or
// the label around it, and such labels (also one `for` a plain checkbox) are redundant: their text is not read again
// (Chromium's IsRedundantLabel). The twin of ios/Tests/DOM's halo-a11y block (Halo's
// Components screen; Chrome 157 on Base UI's own markup names them through aria-labelledby; MAIN: unnamed). Usage:
// java … ShimLabelsKt (libnn on java.library.path; yoga-fixtures/run.sh compiles it with the runtime and runs it)

import dev.nextnative.dom.NNAccessibility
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
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "span": [[3, "", {"display": "inline-block"}]],
        "input": [[4, "", {"display": "inline-block"}]], "label": [[5, "", {"display": "inline"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed: the host JVM has no android.graphics text
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun t(v: String) = d.createText(v)
    fun s(v: String) = NNValue.Str(v)
    fun shim(role: String, id: String?) = el("span", mapOf("role" to s(role), "aria-checked" to s("false"), "\$nnLabelable" to NNValue.Bool(true)) + (id?.let { mapOf("id" to s(it)) } ?: emptyMap()))
    val terms = shim("checkbox", "terms"); val termsLabel = el("label", mapOf("htmlFor" to s("terms")), listOf(t("Accept terms")))
    val wifi = shim("switch", "wifi"); val wifiLabel = el("label", mapOf("htmlFor" to s("wifi")), listOf(t("Wi-Fi")))
    val compact = shim("radio", null); val compactLabel = el("label", kids = listOf(compact, t(" Compact")))
    val plain = el("input", mapOf("type" to s("checkbox"), "id" to s("plain"))); val plainLabel = el("label", mapOf("htmlFor" to s("plain")), listOf(t("Plain")))
    val nameLabel = el("label", mapOf("htmlFor" to s("name")), listOf(t("Name"))); val name = el("input", mapOf("id" to s("name")))
    d.setRoot(el("html", kids = listOf(el("body", kids = listOf(
        el("div", kids = listOf(terms, termsLabel)), el("div", kids = listOf(wifi, wifiLabel)), el("div", kids = listOf(compactLabel)),
        el("div", kids = listOf(plain, plainLabel)), el("div", kids = listOf(nameLabel, name)))))))
    val names = listOf(terms to "checkbox", wifi to "switch", compact to "radio", plain to "checkbox", name to "textbox")
        .joinToString(" | ") { (e, role) -> NNAccessibility.name(e, role, d) }
    check(names == "Accept terms | Wi-Fi | Compact | Plain | Name") { "shim roots named by their labels: $names (Chrome: Accept terms | Wi-Fi | Compact | Plain | Name; MAIN: | | | Plain | Name)" }
    // Redundant labels (Chromium's IsRedundantLabel, Chrome 158 on): only
    // when the control is rendered and named by its labels. The rule reads boxes, so a second document is laid out:
    // without text or inline content (the host JVM has no android.graphics text), its labels empty (their text does not decide), one named by aria-label for
    // the aria-labelledby case, the text field a role=textbox span (a field's measure needs typefaces).
    val blocks = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "span": [[3, "", {"display": "block"}]],
        "input": [[4, "", {"display": "block"}]], "label": [[5, "", {"display": "block"}]]}}""".toByteArray()) // (no inline content either)
    val d2 = NNDocument(blocks, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d2.schedule = { }
    fun el2(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d2.createElement(tag, props); for (k in kids) d2.append(k, e); return e
    }
    fun shim2(role: String, id: String?) = el2("span", mapOf("role" to s(role), "aria-checked" to s("false"), "\$nnLabelable" to NNValue.Bool(true)) + (id?.let { mapOf("id" to s(it)) } ?: emptyMap()))
    fun box(vararg p: Pair<String, NNValue>, id: String) = el2("span", mapOf("role" to s("checkbox"), "\$nnLabelable" to NNValue.Bool(true), "id" to s(id)) + p.toMap())
    fun forLabel(id: String, vararg p: Pair<String, NNValue>) = el2("label", mapOf("htmlFor" to s(id)) + p.toMap())
    val none = NNValue.Obj(mapOf("display" to s("none")))
    val labels = linkedMapOf(
        "terms" to forLabel("terms"), "wifi" to forLabel("wifi"), "compact" to el2("label", kids = listOf(shim2("radio", null))),
        "plain" to forLabel("plain"), "name" to forLabel("name"),
        "a (aria-label)" to forLabel("a"), "b (aria-labelledby the label)" to forLabel("b", "id" to s("bl"), "aria-label" to s("Label B")),
        "e (visibility hidden)" to forLabel("e"), "f (display none)" to forLabel("f"), "g (hidden)" to forLabel("g"),
        "h (display none parent)" to forLabel("h"), "k (empty aria-label)" to forLabel("k"))
    d2.setRoot(el2("html", kids = listOf(el2("body", kids = listOf(
        el2("div", kids = listOf(shim2("checkbox", "terms"), shim2("switch", "wifi"), box(id = "plain"), el2("span", mapOf("id" to s("name"), "role" to s("textbox"))),
            box("aria-label" to s("Own name"), id = "a"), box("aria-labelledby" to s("bl"), id = "b"),
            box("style" to NNValue.Obj(mapOf("visibility" to s("hidden"))), id = "e"), box("style" to none, id = "f"),
            box("hidden" to NNValue.Bool(true), id = "g"), box("aria-label" to s(""), id = "k"))),
        el2("div", mapOf("style" to none), listOf(box(id = "h"))),
        el2("div", kids = labels.values.toList()))))))
    d2.flush()
    val redundant = labels.entries.joinToString(" ") { (k, l) -> "${k.substringBefore(' ')}=${NNAccessibility.wrapsToggle(l, d2)}" }
    val want = "terms=true wifi=true compact=true plain=true name=false a=false b=false e=false f=false g=false h=false k=true"
    check(redundant == want) { "redundant labels:\n  $redundant\n  Chrome 158: $want\n  (before the fix a, b, e, f, g, h were true: their text was never read)" }
    for (f in failures) println("FAIL halo-a11y: $f")
    println("halo-a11y: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

// Nameless radio groups and wrapping-label names through the Kotlin runtime's NNDocument on the host JVM: the twin of
// ios/Tests/DOM's a11y-pass-fix block (NNForms.toggle, NNAccessibility.labels / textAlternative / nativeName;
//). Chrome 157: a radio without a non-empty name is in no group; a <label> without `for`
// names only its first labelable descendant. Usage: java … A11yPassFixKt (libnn on java.library.path; yoga-fixtures/run.sh
// compiles it with the runtime and runs it after the Yoga dump)

import dev.nextnative.dom.NNAccessibility
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNFocus
import dev.nextnative.forms.NNForms
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[0, "", {"display": "block"}]],
        "body": [[1, "", {"display": "block"}]], "div": [[2, "", {"display": "block"}]], "form": [[3, "", {"display": "block"}]],
        "button": [[4, "", {"display": "inline-block"}]], "input": [[5, "", {"display": "inline-block"}]], "label": [[6, "", {"display": "inline"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // never flushed
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    fun t(v: String) = d.createText(v)
    fun s(v: String) = NNValue.Str(v)
    val on = mapOf("defaultChecked" to NNValue.Bool(true))
    fun radio(id: String, more: Map<String, NNValue> = emptyMap()) = el("input", more + mapOf("type" to s("radio"), "id" to s(id), "aria-label" to s(id)))
    val n1 = radio("n1", on); val n2 = radio("n2"); val m1 = radio("m1", on); val f1 = radio("f1", on); val f2 = radio("f2")
    val e1 = radio("e1", on + mapOf("name" to s(""))); val e2 = radio("e2", mapOf("name" to s("")))
    val g1 = radio("g1", on + mapOf("name" to s("g"))); val g2 = radio("g2", mapOf("name" to s("g")))
    val body = el("body", kids = listOf(el("div", kids = listOf(n1, n2, m1)), el("form", kids = listOf(f1, f2)), el("div", kids = listOf(e1, e2, g1, g2))))
    d.setRoot(el("html", kids = listOf(body))) // never laid out (no flush): the host JVM has no android.graphics text
    fun on(e: NNElement) = NNForms.control(e, d)?.checked ?: false
    for (r in listOf(n2, f2, e2, g2)) NNForms.activate(r, d) // a click's default action (d.click plays a haptic: android.util.Log)
    val states = listOf(n1, n2, m1, f1, f2, e1, e2, g1, g2).joinToString(" ") { "${it.props["id"]?.string} ${on(it)}" }
    check(states == "n1 true n2 true m1 true f1 true f2 true e1 true e2 true g1 false g2 true") { "nameless radios are in no group: $states (Chrome: all true but g1)" }
    // names: NNAccessibility.name reads the DOM only
    val pw = el("input", mapOf("type" to s("password"), "id" to s("pw"))); val show = el("button", mapOf("id" to s("show")), listOf(t("Show")))
    val qty = el("input", mapOf("type" to s("number"), "id" to s("qty")))
    val plus = el("button", mapOf("id" to s("plus")), listOf(t("+"))); val minus = el("button", mapOf("id" to s("minus"), "aria-label" to s("Less")), listOf(t("−")))
    val wrap = el("button", mapOf("id" to s("wrap")), listOf(t("Go"))); val b1 = el("button", mapOf("id" to s("b1")), listOf(t("Inner")))
    val files = el("input", mapOf("type" to s("file"), "id" to s("files"), "multiple" to NNValue.Bool(true)))
    d.append(el("div", kids = listOf(
        el("label", kids = listOf(t("Password "), pw, t(" "), show)),
        el("label", kids = listOf(t("Qty "), qty, t(" "), plus, t(" "), minus)),
        el("label", kids = listOf(t("Wrap "), wrap)),
        el("label", mapOf("htmlFor" to s("b1")), listOf(t("Outer"))), t(" "), b1, files)), body)
    val names = listOf(pw to "textbox", show to "button", plus to "button", minus to "button", wrap to "button", b1 to "button", files to "button")
        .joinToString(" | ") { (e, role) -> "${e.props["id"]?.string} ${NNAccessibility.name(e, role, d)}" }
    check(names == "pw Password Show | show Show | plus + | minus Less | wrap Wrap | b1 Outer | files Choose files") {
        "a label names its first labelable descendant only: $names (Chrome: pw Password Show | show Show | plus + | minus Less | wrap Wrap | b1 Outer | files Choose files)"
    }
    // The checked radio takes its own Tab position (Chrome). The bare pair used to index the
    // other, empty list. With other controls, it could overwrite an unrelated Tab stop instead.
    fun radioOrder(first: Int, second: Int, expected: String) {
        val group = mapOf("name" to s("choice"))
        val a = radio("first", group + ("tabIndex" to s("$first")))
        val b = radio("picked", group + on + ("tabIndex" to s("$second")))
        val form = el("form", kids = listOf(a, b))
        val root = el("html", kids = listOf(el("body", kids = listOf(form))))
        d.setRoot(root)
        // Resolve styles for Tab without asking the host JVM to paint inputs (no android.graphics).
        fun style(e: NNElement) {
            e.style = NNStyleResolver.compute(table.rules(e.tag, ""), table = table, env = d.env, parent = e.parent?.style)
            e.children.forEach(::style)
        }
        style(root)
        val tag = "radio Tab $first → $second"
        check(NNFocus.order(d) == listOf(b)) { "$tag: only the checked radio is a stop" }
        d.insert(el("button", mapOf("id" to s("start"), "tabIndex" to s("1"))), form, a)
        d.insert(el("button", mapOf("id" to s("priority"), "tabIndex" to s("3"))), form, a)
        d.insert(el("button", mapOf("id" to s("middle"))), form, b)
        d.append(el("button", mapOf("id" to s("end"))), form)
        style(root)
        val order = NNFocus.order(d).joinToString(" ") { NNFocus.label(it) }
        check(order == "#start $expected #end") { "$tag: $order" }
    }
    radioOrder(2, 0, "#priority #middle #picked")
    radioOrder(0, 2, "#picked #priority #middle")
    radioOrder(2, 4, "#priority #picked #middle")
    radioOrder(0, 0, "#priority #middle #picked")
    for (f in failures) println("FAIL a11y-pass-fix: $f")
    println("a11y-pass-fix: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

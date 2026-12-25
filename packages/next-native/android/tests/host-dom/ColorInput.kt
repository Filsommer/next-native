// `<input type=color>` in the Kotlin runtime's nn-core (forms/NNControl COLOR) on
// the host JVM, against what Chrome for Android 156 does on the emulator: HTML's sanitization (any CSS color as sRGB
// #rrggbb, else #000000), the dialog's Set (NNControl.colorPicked: input then change when the color differs, nothing
// otherwise; disabled: nothing), a React-controlled value back to its prop, reset to the default, the form entry, a tap
// (el.click(): a tap's click also plays a haptic, android.util.Log, not on the host JVM) / label / showPicker opening the dialog (disabled: no; readonly: yes, it does not apply to color inputs) and the
// accessibility role and value (Blink's ColorWell, its text the hex value). Usage: java … ColorInputKt (yoga-fixtures/run.sh)

import dev.nextnative.app.NNAccessibilityProvider
import dev.nextnative.dom.NNAccessibility
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNForms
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
        "body": [[1, "", {"display": "block"}]], "form": [[2, "", {"display": "block"}]],
        "input": [[3, "", {"display": "inline-block"}]], "label": [[4, "", {"display": "inline"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { }
    val log = ArrayList<String>()
    d.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            val id = element.props["id"]?.string ?: return 0
            if (element.tag != "input") return 0
            log.add("$id:$event:${NNForms.control(element, document)?.value}")
            return NNDocument.HANDLED
        }
    }
    fun s(v: String) = NNValue.Str(v)
    fun color(id: String, more: Map<String, NNValue> = emptyMap()) = d.createElement("input", more + mapOf("id" to s(id), "type" to s("color")))
    val values = listOf("#ABCDEF", "red", "#abc", "nope", "rgb(1 2 3)", "color(display-p3 1 0 0)").mapIndexed { i, v -> color("v$i", mapOf("defaultValue" to s(v))) }
    val empty = color("e")
    val free = color("free", mapOf("name" to s("free"), "defaultValue" to s("#3b82f6")))
    val ro = color("ro", mapOf("name" to s("ro"), "defaultValue" to s("#10b981"), "readOnly" to NNValue.Bool(true)))
    val off = color("off", mapOf("name" to s("off"), "defaultValue" to s("#8b5cf6"), "disabled" to NNValue.Bool(true)))
    val form = d.createElement("form", mapOf("id" to s("fm")))
    for (el in listOf(free, ro, off)) d.append(el, form)
    val lb = d.createElement("label", mapOf("id" to s("lb"), "htmlFor" to s("free")))
    d.append(d.createText("pick"), lb)
    // a list whose options are not all valid simple colours (Blink's ColorInputType::Suggestions skips disabled, empty
    // and invalid values: Chrome for Android 156 shows Red and Teal)
    val dl = d.createElement("datalist", mapOf("id" to s("dl")))
    for ((i, o) in listOf(mapOf("value" to s("#ff0000"), "label" to s("Red")), mapOf("value" to s("nope")), mapOf("value" to s("rgb(0 0 255)")),
            mapOf("value" to s("#ffff00"), "disabled" to NNValue.Bool(true)), mapOf("value" to s("#008080"), "label" to s("Teal")),
            mapOf("value" to s("#ABCDEF"))).withIndex())
        d.append(d.createElement("option", o + mapOf("id" to s("o$i"))), dl)
    val listed = color("listed", mapOf("list" to s("dl")))
    val body = d.createElement("body", mapOf("id" to s("body")))
    for (el in values + listOf(empty, form, lb, dl, listed)) d.append(el, body)
    val html = d.createElement("html", mapOf("id" to s("html")))
    d.append(body, html)
    d.setRoot(html)
    fun c(el: NNElement) = NNForms.control(el, d)!!

    // sanitization (Chrome 156 and Safari 27: any CSS color, opaque sRGB #rrggbb; P3 red clipped)
    val got = (values + empty).joinToString(" ") { c(it).value }
    check(got == "#abcdef #ff0000 #aabbcc #000000 #010203 #ff0000 #000000") { "values $got" }
    c(empty).setValue("#FF00AA"); val a = c(empty).value
    c(empty).setValue("nope"); val b = c(empty).value
    c(empty).setValue("rgb(1 2 3)")
    check("$a ${b} ${c(empty).value}" == "#ff00aa #000000 #010203") { "setters $a $b ${c(empty).value} (Chrome: #ff00aa #000000 #010203)" }

    // Set in the dialog: input then change, once, when the color differs (Chrome for Android: free input/change #ff0000)
    log.clear(); c(free).colorPicked("#FF0000")
    check(log.joinToString(" ") == "free:input:#ff0000 free:change:#ff0000") { "Set #ff0000: ${log.joinToString(" ")}" }
    log.clear(); c(free).colorPicked("#ff0000")
    check(log.isEmpty()) { "Set of the same color: ${log.joinToString(" ")} (Chrome: nothing)" }
    log.clear(); c(off).colorPicked("#000000")
    check(log.isEmpty() && c(off).value == "#8b5cf6") { "disabled: ${log.joinToString(" ")} ${c(off).value}" }

    // the form: entries (the disabled one left out), then reset to the defaults
    val entries = NNForms.entries(form, null, d).joinToString(" ") { "${it.name}=${it.value}" }
    check(entries == "free=#ff0000 ro=#10b981") { "entries $entries (Chrome: free=#ff0000 ro=#10b981)" }
    NNForms.reset(form, d)
    check(c(free).value == "#3b82f6") { "reset: ${c(free).value} (#3b82f6)" }

    // a React-controlled value without setState goes back to its prop after the events (Chrome: lock stays #ff8800)
    val lock = d.createElement("input", mapOf("id" to s("lock"), "type" to s("color"), "value" to s("#ff8800")), id = 7) // rendered by JS (a positive id): controlled
    d.append(lock, body)
    log.clear(); c(lock).colorPicked("#0000ff")
    check(log.joinToString(" ") == "lock:input:#0000ff lock:change:#0000ff" && c(lock).value == "#ff8800") { "controlled: ${log.joinToString(" ")} then ${c(lock).value} (#ff8800)" }

    // the dialog: a tap, the label, showPicker() ask for it (main's android.os.Handler: "Stub!" on the host JVM), disabled not
    fun pickers(action: () -> Unit): Int = try { action(); 0 } catch (e: RuntimeException) { if (e.message == "Stub!") 1 else throw e }
    check(pickers { d.click(free, scripted = true) } == 1) { "a tap on the input: no dialog" }
    check(pickers { d.click(lb, scripted = true) } == 1) { "a tap on its label: no dialog (Chrome opens it)" }
    check(pickers { c(free).openPicker() } == 1) { "showPicker(): no dialog" }
    check(pickers { d.click(ro, scripted = true) } == 1) { "readonly: no dialog (Chrome opens it)" }
    check(pickers { d.click(off, scripted = true) } == 0) { "disabled: a dialog (Chrome: none)" }

    // accessibility: Blink's color well, its text the value as #RRGGBB (Chrome: skia::SkColorToHexString)
    val n = NNAccessibility.node(free, d)
    check(n.role == "ColorWell" && n.value == "#3B82F6") { "a11y ${n.role} ${n.value} (ColorWell #3B82F6)" }
    // its Android class: Chromium's AXRoleToAndroidClassName (ui/accessibility/ax_assistant_structure.cc) gives ColorWell
    // android.widget.Spinner, as a combobox
    val cls = NNAccessibilityProvider.className(n.role)
    check(cls == "android.widget.Spinner") { "a11y class $cls (Chrome: android.widget.Spinner)" }

    // the dialog's suggestions: only the list's valid #rrggbb values (Chrome: Red, Teal, #ABCDEF)
    val sugg = c(listed).spec(null, d.fonts, FloatArray(4)).datalist?.joinToString(",")
    check(sugg == "#ff0000,Red,#008080,Teal,#ABCDEF,") { "datalist $sugg (Chrome: #ff0000,Red,#008080,Teal,#ABCDEF,)" }

    for (f in failures) println("FAIL android-color-picker: $f")
    println("android-color-picker: ${checked - failures.size}/$checked passed")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

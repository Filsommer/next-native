// Like the Swift DOM echo test. A visible text control needs Android font metrics.
import android.os.Looper
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNForms
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    Looper.prepareMainLooper()
    testControlContext()
    NNYogaNative.load(2f)
    NNCore.post {
        checkControlledAnchor()
        kotlin.system.exitProcess(0)
    }
    Looper.loop()
}

private fun checkControlledAnchor() {
    val table = NNStyleTable("""
    {"v":1,"rem":16,"tags":{
        "html":[[0,"",{"display":"block"}]],
        "body":[[1,"",{"display":"block","position":"relative","width":400,"height":300}]],
        "input":[[4,"",{"display":"block","position":"absolute","positionAnchor":"attr(value)",
            "left":"anchor(left)","top":"anchor(bottom)","width":60,"height":20}]]
    },"classes":{
        "one":[[2,"",{"display":"block","anchorName":"--a","position":"absolute","left":50,"top":40,"width":100,"height":30}]],
        "two":[[3,"",{"display":"block","anchorName":"--b","position":"absolute","left":180,"top":40,"width":100,"height":30}]]
    }}
    """.toByteArray())
    val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
    val pending = ArrayDeque<Runnable>()
    doc.schedule = { pending.add(it) }
    val html = doc.createElement("html")
    val body = doc.createElement("body")
    for (cls in listOf("one", "two")) doc.append(doc.createElement("div", mapOf("className" to NNValue.Str(cls))), body)
    val input = doc.createElement("input", mapOf("value" to NNValue.Str("--a")), 10)
    doc.append(input, body); doc.append(body, html); doc.setRoot(html); doc.flush()
    pending.clear()
    val control = NNForms.control(input, doc)!!
    fun x() = input.box!!.layoutFrame[0]
    check(x() == 50f) { "attr(value) must start at --a, got ${x()}" }
    doc.delegate = object : NNDocumentDelegate {
        override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
            if (event == "change" && element === input) doc.setProps(input, mapOf("value" to NNValue.Str(control.value)))
            return 0
        }
    }
    control.edited("--b", 3, 3, 1)
    check(input.props["value"]?.string == "--b")
    // Only run work scheduled by the edit. An unconditional flush would mask the regression.
    val scheduled = pending.size
    repeat(scheduled) { pending.removeFirst().run() }
    check(x() == 180f) { "attr(value) echo must move to --b at x=180, got ${x()}, scheduled=$scheduled" }
    println("controlled attr(value) echo moved from 50 to ${x()}, scheduled=$scheduled")
}

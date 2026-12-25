// A re-render's patch (dom/NNTreePatch) changes only what the server changed, as React diffs its own props: a <details>
// the user opened stays open, a class a script put on <html> stays, when the server renders them as before; the server's
// own `open` coming and going still opens and closes it. The Kotlin twin of ios/Tests/DOM's tpcr-ios-rerender-keeps-elements
// block (MAIN closed the details after a revalidating Server Action).
// Usage: java … TreePatchRenderedKt (libnn on java.library.path; yoga-fixtures/run.sh compiles and runs it).

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNTreePatch
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.model.NNNode
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    var checked = 0
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
        "p": [[1, "", {"display": "block"}]], "ul": [[1, "", {"display": "block"}]], "li": [[1, "", {"display": "block"}]],
        "div": [[1, "", {"display": "block"}]], "summary": [[1, "", {"display": "block", "height": 24}]], "details": [[1, "", {"display": "block"}]]}}""".toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    fun el(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNElement> = emptyList()): NNElement {
        val e = d.createElement(tag, props); for (k in kids) d.append(k, e); return e
    }
    /** The page as the server renders it: a count and a <details> (server-open when `open`). */
    fun page(n: Int, open: Boolean = false): NNElement {
        val det = if (open) mapOf("data-slot" to NNValue.Str("det"), "open" to NNValue.Bool(true)) else mapOf("data-slot" to NNValue.Str("det"))
        return el("html", mapOf("lang" to NNValue.Str("en")), listOf(el("body", kids = listOf(
            el("p", mapOf("data-n" to NNValue.Number(n.toDouble()))), // (no text: the host JVM has no android.graphics text)
            el("details", det, listOf(el("summary"), el("p")))))))
    }
    fun rerender(n: Int, open: Boolean = false): Boolean {
        val new = page(n, open)
        val ok = NNTreePatch(d).patch(d.root!!, new)
        d.discard(new); flush()
        return ok
    }
    val html = page(0)
    d.setRoot(html); flush()
    val det = html.children[0].children[1]
    d.setProps(det, mapOf("open" to NNValue.Bool(true))) // (the summary's activation: dom/NNDetails)
    d.setProps(html, mapOf("className" to NNValue.Str("dark"))) // (a theme script's class)
    flush()
    val ok1 = rerender(1)
    val count = html.children[0].children[0]
    check(ok1 && d.root === html && html.children[0].children[1] === det && det.props["open"] != null && html.props["className"] == NNValue.Str("dark") &&
        count.props["data-n"] == NNValue.Number(1.0)) {
        "a re-render keeps the opened details ${det.props["open"]} (open) and the script's class ${html.props["className"]} (dark); the count " +
            "${count.props["data-n"]} (1); patched $ok1, kept ${d.root === html}"
    }
    val serverOpen = rerender(2, open = true) && det.props["open"] != null
    val serverClosed = rerender(3) && det.props["open"] == null
    check(serverOpen && serverClosed && html.children[0].children[1] === det) {
        "the server's own <details open> renders open $serverOpen, and removed closes it $serverClosed (React: the attribute follows its props)"
    }
    // tpcr-ios-rerender-keeps-elements fix, trees built from payload
    // nodes by NNTreeRenderer as NNScreen.renderPatch builds them. (1) Keyed children pair by key: a new first item of a
    // keyed list leaves item b's opened <details> on b (Chrome 157; the patch gave it to the new item, by position).
    // (2) A pending boundary's fallback and its content are two trees: the content's wrapper is a new element (its enter
    // animation starts), while a snapshot in which the boundary is still pending keeps the fallback's.
    fun find(el: NNElement, slot: String): NNElement? {
        if (el.props["data-slot"] == NNValue.Str(slot)) return el
        for (c in el.children) find(c, slot)?.let { return it }
        return null
    }
    fun n(tag: String, props: Map<String, NNValue> = emptyMap(), kids: List<NNNode> = emptyList(), key: String? = null): NNNode = NNNode.Element(tag, key, props, kids)
    fun built(body: List<NNNode>) = NNTreeRenderer(d).render(listOf(n("html", kids = listOf(n("body", kids = body))))).root!!
    fun list(ids: List<String>) = built(listOf(n("p", mapOf("data-slot" to NNValue.Str("head"))), n("ul", kids = ids.map { id ->
        n("li", mapOf("data-slot" to NNValue.Str("li-$id")), listOf(n("details", mapOf("data-slot" to NNValue.Str("det-$id")), listOf(n("summary"), n("p")))), key = id)
    })))
    for ((after, label) in listOf(listOf("n0", "b", "a") to "a new first item", listOf("n0", "b") to "a new first item, the last gone", listOf("a", "b") to "b moved after a")) {
        val root = list(listOf("b", "a"))
        d.setRoot(root); flush()
        val detB = find(root, "det-b")!!
        val head = find(root, "head")
        d.setProps(detB, mapOf("open" to NNValue.Bool(true))); flush()
        val new = list(after)
        val ok = NNTreePatch(d).patch(root, new)
        d.discard(new); flush()
        fun open(s: String) = find(root, s)?.props?.get("open") != null
        val others = after.filter { it != "b" }.all { !open("det-$it") }
        val asChrome = if (label == "b moved after a") ok && others && (find(root, "det-b") !== detB || open("det-b")) // (a moved item may be built anew: its state lost, never given to another)
            else ok && others && open("det-b") && find(root, "det-b") === detB && find(root, "head") === head
        check(asChrome) {
            "keyed list [b, a] -> $after ($label): patched $ok; det-b open ${open("det-b")}, the same element ${find(root, "det-b") === detB}; " +
                after.filter { it != "b" }.joinToString { "det-$it open ${open("det-$it")}" } + " (Chrome 157: det-b open and the same element, the others closed)"
        }
    }
    fun boundary(content: List<NNNode>?) = built(listOf(n("p", mapOf("data-slot" to NNValue.Str("head"))),
        NNNode.Suspense(listOf(n("div", mapOf("data-slot" to NNValue.Str("wrap"), "data-state" to NNValue.Str("loading")))), content ?: listOf(NNNode.Pending("1")))))
    val sroot = boundary(null)
    d.setRoot(sroot); flush()
    val fallbackWrap = find(sroot, "wrap")
    val shead = find(sroot, "head")
    fun patchTo(new: NNElement): Boolean { val ok = NNTreePatch(d).patch(sroot, new); d.discard(new); flush(); return ok }
    val stillPending = patchTo(boundary(null)) && find(sroot, "wrap") === fallbackWrap
    val shown = patchTo(boundary(listOf(n("div", mapOf("data-slot" to NNValue.Str("wrap"), "data-state" to NNValue.Str("done"))))))
    val content = find(sroot, "wrap")
    check(stillPending && shown && content != null && content !== fallbackWrap && content.props["data-state"] == NNValue.Str("done") && find(sroot, "head") === shead) {
        "a pending boundary's fallback stays while it is pending $stillPending; its content's wrapper is a new element ${content !== fallbackWrap} " +
            "(Chrome 157: a new element, its enter animation starts); the element beside it stays ${find(sroot, "head") === shead}"
    }
    if (failures.isEmpty()) println("tree patch rendered props: $checked checks pass")
    else { for (f in failures) println("FAIL $f"); println("tree patch rendered props: ${failures.size} of $checked checks failed"); exitProcess(1) }
}

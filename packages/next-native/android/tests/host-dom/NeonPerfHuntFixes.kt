// Regression tests for neon-perf-hunt framework fixes (Android lockstep with ios/Tests/DOM/main.swift):
// 1) Controlled <input>/<textarea> value echo: React echoing the control's live value skips restyle, layout, and flush
//    unless CSS actually matches [value] or a form pseudo-class (:placeholder-shown, :valid/:invalid) flips.
// 2) Fixed-size & explicit aspect-ratio <img> natural-size arrival (imageLoaded / imageNatural): skips document flush
//    (lockstep with iOS perf-drift-10) while auto-sized images still flush.
// 3) Unchanged viewport/environment on a clean document does not dirty or request a flush (needsFlush == false).
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.forms.NNForms
import dev.nextnative.js.NNIslandScreen
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    var failures = 0
    fun check(ok: Boolean, msg: () -> String) {
        if (!ok) {
            failures++
            println("FAIL: ${msg()}")
        }
    }

    val unsafe = Class.forName("sun.misc.Unsafe")
    val theUnsafe = unsafe.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null)
    fun islandScreen(d: NNDocument): NNIslandScreen {
        val screen = unsafe.getMethod("allocateInstance", Class::class.java).invoke(theUnsafe, NNScreen::class.java) as NNScreen
        NNScreen::class.java.getDeclaredField("document").also { it.isAccessible = true }.set(screen, d)
        return NNIslandScreen(1, screen, true)
    }

    // ---- 1A. Controlled <input> value echo (no [value] CSS selector) ----
    run {
        val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
            "html":[[1,"",{"display":"block"}]],
            "body":[[2,"",{"display":"block"}]],
            "input":[[3,"",{"display":"none"}]]
        }}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        var txs = 0
        d.onTransaction = { txs++ }
        val s = islandScreen(d)
        val root = d.createElement("html", emptyMap())
        val body = d.createElement("body", emptyMap())
        val inp = d.createElement("input", mapOf("value" to NNValue.Str("")), 10)
        d.append(inp, body); d.append(body, root); d.setRoot(root)
        d.flush(); pending.clear()

        val ctrl = NNForms.control(inp, d)!!
        val f0 = d.flushes; val t0 = txs
        var commitNeedsLayout: Boolean? = null
        // Mirror React's onChange: runs synchronously inside dispatch("change") and echoes value back via applyCommit.
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                if (event == "change" && element === inp) {
                    val v = ctrl.value
                    commitNeedsLayout = s.applyCommit("""[6,10,{"value":"$v"}]""".toByteArray(), true)
                }
                return 0
            }
        }
        ctrl.edited("a", 1, 1, 1)
        check(commitNeedsLayout == false) { "controlled input value echo should skip layout in applyCommit (got needsLayout=$commitNeedsLayout)" }
        check(inp.props["value"]?.string == "a") { "props[value] must still be updated to 'a'" }
        check(ctrl.value == "a") { "restoreControlledState must keep 'a' because props[value] was updated" }
        check(!inp.styleDirty) { "controlled input value echo must not mark styleDirty" }
        check(pending.isEmpty()) { "controlled input value echo must not schedule a flush (pending=${pending.size})" }
        check(d.flushes == f0 && txs == t0) { "expected 0 flushes/txs on echo" }

        // Direct setProps echo (e.g. inside a multi-op commit) must also avoid dirtying the input or emitting MOUNT_CONTROL.
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                if (event == "change" && element === inp) {
                    d.setProps(inp, mapOf("value" to NNValue.Str(ctrl.value)))
                }
                return 0
            }
        }
        ctrl.edited("ab", 2, 2, 2)
        check(!inp.styleDirty) { "direct setProps value echo must not mark styleDirty" }
        check(pending.isEmpty()) { "direct setProps value echo must not schedule flush" }
        check(inp.props["value"]?.string == "ab" && ctrl.value == "ab") { "direct setProps must keep updated value 'ab'" }
        ctrl.edited("aかなb", 1, 3, 3, composing = true)
        check(ctrl.value == "aかなb" && ctrl.selectionStart == 1 && ctrl.selectionEnd == 3) {
            "echo during composition must preserve selection and text"
        }
        ctrl.edited("a仮名b", 3, 3, 4)
        check(ctrl.value == "a仮名b" && ctrl.selectionStart == 3 && ctrl.selectionEnd == 3) {
            "echo of committed text must preserve the caret"
        }

        // Programmatic value that DIFFERS from live control value MUST still update & flush.
        d.delegate = null
        val needsDiff = s.applyCommit("""[6,10,{"value":"reset"}]""".toByteArray(), true)
        check(needsDiff) { "programmatic value diverging from live control must require layout/sync" }
        d.flush(); pending.clear()
        check(ctrl.value == "reset") { "control value must update to 'reset', got '${ctrl.value}'" }
    }

    // ---- 1B. Controlled <input> when CSS DOES test [value] (no :placeholder-shown) ----
    run {
        val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
            "html":[[1,"",{"display":"block"}]],
            "input":[[2,"",{"display":"none"}],
                     [4,"",{"opacity":0.8},{"a":[["value","=","boom"]]}]]
        }}""".toByteArray())
        check("value" in table.usedAttributes) { "table.usedAttributes must contain 'value'" }
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        val s = islandScreen(d)
        val root = d.createElement("html", emptyMap())
        val inp = d.createElement("input", mapOf("value" to NNValue.Str("")), 11)
        d.append(inp, root); d.setRoot(root)
        d.flush(); pending.clear()

        val ctrl = NNForms.control(inp, d)!!
        var needs: Boolean? = null
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                if (event == "change" && element === inp) {
                    needs = s.applyCommit("""[6,11,{"value":"${ctrl.value}"}]""".toByteArray(), true)
                }
                return 0
            }
        }
        ctrl.edited("boom", 4, 4, 1)
        // Because stylesheet references [value], echo MUST NOT bypass styleDirty.
        check(needs == true) { "when CSS selects [value], value echo must still run setProps/layout (got $needs)" }
    }

    // ---- 1C. Controlled <input> with :placeholder-shown (no [value] rule): flip flushes, steady-state skips ----
    run {
        val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
            "html":[[1,"",{"display":"block"}]],
            "input":[[2,"",{"display":"none"}],
                     [3,"placeholder-shown",{"opacity":0.5}]]
        }}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        val s = islandScreen(d)
        val root = d.createElement("html", emptyMap())
        val inp = d.createElement("input", mapOf("value" to NNValue.Str(""), "placeholder" to NNValue.Str("Type")), 12)
        d.append(inp, root); d.setRoot(root)
        d.flush(); pending.clear()

        // First char: edited() updates :placeholder-shown via valueEvent(now=true); flush it.
        val ctrl = NNForms.control(inp, d)!!
        var needs: Boolean? = null
        d.delegate = object : NNDocumentDelegate {
            override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
                if (event == "change" && element === inp) {
                    needs = s.applyCommit("""[6,12,{"value":"${ctrl.value}"}]""".toByteArray(), true)
                }
                return 0
            }
        }
        ctrl.edited("a", 1, 1, 1)
        d.flush(); pending.clear()
        // Second char: :placeholder-shown stays false (no state flip) -> echo skips flush!
        needs = null
        ctrl.edited("ab", 2, 2, 2)
        check(needs == false && pending.isEmpty()) { "steady-state echo with unchanged :placeholder-shown must skip flush (needs=$needs, pending=${pending.size})" }
    }

    // ---- 2. Fixed-size & explicit aspect-ratio <img> imageLoaded / imageNatural skips flush ----
    run {
        val table = NNStyleTable("""{"v":1,"rem":16,"tags":{
            "html":[[1,"",{"display":"block"}]],
            "body":[[2,"",{"display":"block"}]],
            "div":[[3,"",{"display":"flex","flexDirection":"row"}]],
            "img":[[4,"",{"display":"block"}]]
        },"classes":{
            "fixed":[[5,"",{"width":64,"height":64,"flexShrink":0}]],
            "sq":[[6,"",{"width":"100%","aspectRatio":1}]],
            "auto":[[7,"",{}]],
            "percentHeight":[[8,"",{"height":"50%","aspectRatio":1}]]
        }}""".toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
        val pending = ArrayDeque<Runnable>()
        d.schedule = { pending.add(it) }
        val root = d.createElement("html", emptyMap())
        val body = d.createElement("body", emptyMap())
        val row = d.createElement("div", emptyMap())
        val imgFixed = d.createElement("img", mapOf("className" to NNValue.Str("fixed"), "src" to NNValue.Str("a.jpg")))
        val imgSq = d.createElement("img", mapOf("className" to NNValue.Str("sq"), "src" to NNValue.Str("b.jpg")))
        val imgAuto = d.createElement("img", mapOf("className" to NNValue.Str("auto"), "src" to NNValue.Str("c.jpg")))
        d.append(imgFixed, row); d.append(row, body); d.append(imgSq, body); d.append(imgAuto, body)
        d.append(body, root); d.setRoot(root)
        d.flush(); pending.clear()

        d.imageLoaded(imgFixed.box!!, "a.jpg", 400f, 400f, null)
        check(pending.isEmpty()) { "imageLoaded on fixed w-16 h-16 shrink-0 img must not schedule flush (pending=${pending.size})" }
        if (pending.isNotEmpty()) { d.flush(); pending.clear() }

        d.imageNatural(imgFixed.box!!, "a.jpg", 400, 400)
        check(pending.isEmpty()) { "imageNatural on fixed w-16 h-16 shrink-0 img must not schedule flush (pending=${pending.size})" }
        if (pending.isNotEmpty()) { d.flush(); pending.clear() }

        d.imageLoaded(imgSq.box!!, "b.jpg", 400f, 400f, null)
        check(pending.isEmpty()) { "imageLoaded on w-full aspect-square img must not schedule flush (pending=${pending.size})" }
        if (pending.isNotEmpty()) { d.flush(); pending.clear() }

        d.imageLoaded(imgAuto.box!!, "c.jpg", 400f, 200f, null)
        check(pending.isNotEmpty()) { "imageLoaded on auto-sized img MUST schedule flush" }
        d.flush(); pending.clear()

        // A percentage of an auto-height body cannot determine the width through aspect-ratio.
        val pct = d.createElement("img", mapOf("className" to NNValue.Str("percentHeight"), "src" to NNValue.Str("d.jpg")))
        d.append(pct, body)
        d.flush(); pending.clear()
        d.imageLoaded(pct.box!!, "d.jpg", 320f, 80f, null)
        check(pending.isNotEmpty()) { "unresolved percentage height needs layout on image load" }
        d.flush(); pending.clear()
        check(pct.box!!.layoutFrame.drop(2) == listOf(320f, 320f)) { "natural width and CSS ratio must size the image" }

        // ---- 3. Clean document needsFlush() is false when env is unchanged ----
        check(!d.needsFlush()) { "clean flushed document must report needsFlush()==false" }
        d.env = d.env.copy()
        check(!d.needsFlush()) { "assigning identical env must leave needsFlush()==false" }
        d.env = d.env.copy(width = 390.0)
        check(d.needsFlush()) { "changing viewport width must set needsFlush()==true" }
    }

    if (failures > 0) {
        println("NeonPerfHuntFixes: $failures failed")
        exitProcess(1)
    }
    println("NeonPerfHuntFixes: OK")
}

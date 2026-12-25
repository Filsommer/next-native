// Dirty descendants under otherwise reusable containers. No Android views required.
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNLayoutAnimations
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts

fun main() {
    NNYogaNative.load(2f)
    val table = NNStyleTable("""{"v":1,"rem":16,"remRuntime":true,"inherited":[],
        "tags":{"html":[[1,"",{"display":"block"}]],"div":[[1,"",{"display":"block","fontSize":16}]],
                "svg":[[1,"",{"display":"block","width":24,"height":24}]]},
        "classes":{"big":[[10,"",{"fontSize":24}]],"hide":[[10,"",{"display":"none"}]],
        "fade":[[10,"",{"opacity":0.5,"transitionProperty":["opacity"],"transitionDuration":10}]],
        "grow":[[10,"",{"height":50,"transitionProperty":["height"],"transitionDuration":1}]],
        "short":[[10,"",{"height":10}]]}}""".toByteArray())
    val failures = mutableListOf<String>()
    fun expect(ok: Boolean, what: String) { if (!ok) failures.add(what) }
    fun cls(name: String) = mapOf("className" to NNValue.Str(name))
    fun probe(tag: String = "div", initial: String = "", test: NNDocument.(NNElement, NNElement, NNElement, List<Runnable>) -> Unit) {
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(false, 360.0, 800.0))
        val callbacks = mutableListOf<Runnable>()
        d.schedule = {}
        d.postFrame = {}
        d.scheduleAfter = { _, r -> callbacks.add(r) }
        val html = d.createElement("html")
        val outer = d.createElement("div")
        val inner = d.createElement("div")
        val leaf = d.createElement(tag, cls(initial))
        d.append(leaf, inner); d.append(inner, outer); d.append(outer, html)
        d.setRoot(html); d.flush()
        d.test(html, outer, leaf, callbacks)
        d.dispose()
    }
    probe { _, _, leaf, callbacks ->
        setProps(leaf, cls("fade")); flush()
        val box = leaf.box!!
        check(box.animatesStacking && callbacks.isNotEmpty())
        box.stackingUntil = 0 // expiry without waiting for wall time
        callbacks.toList().forEach { it.run() }
        expect(leaf.parent!!.box!!.needsSync, "stacking expiry")
    }
    probe { _, outer, leaf, _ ->
        setProps(leaf, cls("fade")); flush()
        check(leaf.box!!.transitions?.idle(System.nanoTime()) == false)
        setProps(outer, cls("hide")); flush()
        setProps(outer, cls("")); flush()
        expect(leaf.box!!.placement != null && leaf.box!!.transitions?.idle(System.nanoTime()) != false, "shown again")
    }
    probe("svg") { html, _, leaf, _ ->
        setProps(html, cls("big")); flush()
        check(rootRem == 24.0)
        expect(leaf.box!!.placement != null, "root rem invalidated SVG")
    }
    NNLayoutAnimations.testClock = 1.0
    probe(initial = "short") { _, outer, leaf, _ ->
        setProps(leaf, cls("grow")); flush()
        check(!layoutAnimations.isEmpty)
        layoutAnimations.hid(outer)
        expect(leaf.parent!!.box!!.needsSync, "hidden layout animation")
    }
    probe(initial = "short") { _, _, leaf, _ ->
        setProps(leaf, cls("grow")); flush()
        layoutAnimations.apply(1.5, stamp = true)
        flush()
        layoutAnimations.apply(3.0, stamp = true)
        expect(leaf.parent!!.box!!.needsSync, "final layout sample")
    }
    NNLayoutAnimations.testClock = null
    check(failures.isEmpty()) { failures.joinToString() }
    println("SyncInvalidation: stacking, show, rem and layout passed")
}

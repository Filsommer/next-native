// Yoga's Chrome-laid-out fixtures through the Kotlin runtime's NNDocument on the host JVM (the twin of
// ios/Tests/YogaFixtures/main.swift): yoga-fixtures.sh runs both and compares the dumps byte for byte, then with Chrome.
// Usage: java … YogaFixturesKt <spec.json> <scale> <out.txt>   (libnn on java.library.path: hostlib.sh's build)
// The dump: "<tag> <case>~<node> x y w h" per element (document CSS px: its box's layoutFrame summed up the parentBox
// chain, each value as a Float, 3 decimals), "<tag> <id> none" for an element without a box.

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import java.io.File
import java.util.Locale

@Suppress("UNCHECKED_CAST")
fun main(args: Array<String>) {
    val spec = NNJSON.parse(File(args[0]).readBytes()) as Map<String, Any?>
    val scale = args[1].toFloat()
    NNYogaNative.load(scale)
    val table = NNStyleTable((spec["table"] as String).toByteArray())
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", scale), NNStyleEnv(dark = false, width = 820.0, height = 30000.0))
    // flushes run later, as nn-core's looper runs them (the default runs one at once: a flush inside a flush)
    val pending = ArrayDeque<Runnable>()
    d.schedule = { pending.add(it) }
    fun flush() { d.flush(); var n = 0; while (pending.isNotEmpty() && n++ < 100) pending.removeFirst().run() }
    val named = ArrayList<Pair<String, NNElement>>()
    fun value(v: Any?): NNValue = when (v) {
        is String -> NNValue.Str(v)
        is Double -> NNValue.Number(v)
        is Map<*, *> -> NNValue.Obj((v as Map<String, Any?>).mapValues { value(it.value) })
        else -> NNValue.Null
    }
    fun build(b: Map<String, Any?>): NNElement {
        val props = HashMap<String, NNValue>()
        ((b["props"] as? Map<String, Any?>) ?: emptyMap()).forEach { (k, v) -> props[k] = value(v) }
        props["style"] = value(b["style"] ?: emptyMap<String, Any?>())
        val e = d.createElement((b["tag"] as? String) ?: "div", props)
        (b["id"] as? String)?.let { named.add(it to e) }
        (b["text"] as? String)?.let { d.append(d.createText(it), e) }
        for (k in (b["kids"] as? List<Map<String, Any?>>) ?: emptyList()) d.append(build(k), e)
        return e
    }
    val root = d.createElement("div", mapOf("style" to NNValue.Obj(emptyMap())))
    for (c in spec["cases"] as List<Map<String, Any?>>) {
        // 500 rows would make the root a virtual list (any kinds since virtual-lists-on-demand): every row is built
        val id = c["id"] as String
        val w = d.createElement("div", mapOf("className" to NNValue.Str(id),
            "style" to NNValue.Obj(mapOf("marginBottom" to NNValue.Number(20.0), "overflow" to NNValue.Str("hidden"), "--native-virtual-list" to NNValue.Str("off")))))
        named.add(id to w)
        d.append(build(c["box"] as Map<String, Any?>), w)
        d.append(w, root)
    }
    val out = StringBuilder()
    fun dump(tag: String) {
        for ((id, e) in named) {
            val b = e.box
            if (b == null || b.layoutFrame[2] < 0) { out.append(tag).append(' ').append(id).append(" none\n"); continue }
            var x = 0f; var y = 0f
            var p: dev.nextnative.dom.NNBox? = b
            while (p != null) { x += p.layoutFrame[0]; y += p.layoutFrame[1]; p = p.parentBox }
            out.append(String.format(Locale.ROOT, "%s %s %.3f %.3f %.3f %.3f\n", tag, id, x, y, b.layoutFrame[2], b.layoutFrame[3]))
            // next-native's own fixtures (fixtures/): their root's scroll extent too, as `root_scroll` (Chrome's scrollWidth /
            // scrollHeight in chrome.json; a right-to-left scroller's overflow past its left edge counts)
            if (id.startsWith("nn_") && id.endsWith("~root")) {
                out.append(String.format(Locale.ROOT, "%s %s_scroll 0.000 0.000 %.3f %.3f\n", tag, id, b.contentExtent[0] + b.contentLeft, b.contentExtent[1]))
            }
        }
    }
    val t0 = System.nanoTime()
    d.setRoot(root); flush()
    println("kotlin first flush ms ${String.format(Locale.ROOT, "%.1f", (System.nanoTime() - t0) / 1e6)}")
    dump("settled")
    // a relayout at another width and back (incremental layout must land where the first one did)
    d.setProps(root, mapOf("style" to NNValue.Obj(mapOf("width" to NNValue.Number(700.0))))); flush()
    d.setProps(root, mapOf("style" to NNValue.Obj(emptyMap()))); flush()
    dump("again")
    File(args[2]).writeText(out.toString())
}

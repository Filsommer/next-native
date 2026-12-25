// Server components' source for the dev inspector (SPEC §13.3; dev/NNDebugChannel.kt, dev/NNInspectorSource.kt) over a
// capture of next dev (tests/inspector-source/<case>:): the route's dev payload
// parsed with the request's debug slots, the HMR socket's binary frames, next dev's mapping of their stack frames.
// Every element with `$nnDebug` resolves to its JSX and owners; `expected.json` holds the results (iOS's on the same
// route:); NN_UPDATE=1 rewrites it.
import dev.nextnative.dev.NNDebugChannel
import dev.nextnative.dev.NNInspectorSource
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, what: () -> String) { checks++; if (!ok) failures.add(what()) }

private fun frames(file: File): List<ByteArray> {
    val b = file.readBytes()
    val out = ArrayList<ByteArray>()
    var i = 0
    while (i + 4 <= b.size) {
        val n = ((b[i].toInt() and 0xff) shl 24) or ((b[i + 1].toInt() and 0xff) shl 16) or ((b[i + 2].toInt() and 0xff) shl 8) or (b[i + 3].toInt() and 0xff)
        out.add(b.copyOfRange(i + 4, i + 4 + n))
        i += 4 + n
    }
    return out
}

/** Elements and client nodes with `$nnDebug`, in document order, with a short label. */
private fun tagged(nodes: List<NNNode>, out: MutableList<Pair<String, Map<String, String>>>) {
    for (n in nodes) {
        val (label, props, children) = when (n) {
            is NNNode.Element -> Triple("<${n.tag}${(n.props["className"]?.string ?: "").split(' ').filter { it.isNotEmpty() }.take(2).joinToString("") { ".$it" }}>", n.props, n.children)
            is NNNode.Client -> Triple("<${n.ref.exportName.ifEmpty { "default" }} ${(n.ref.modulePath ?: n.ref.id).substringAfterLast('/').substringBefore(' ')}>", n.props, n.children)
            is NNNode.Suspense -> { tagged(n.fallback, out); Triple(null, null, n.children) }
            else -> Triple(null, null, emptyList())
        }
        props?.get("\$nnDebug")?.obj?.let { o -> out.add(label!! to o.mapNotNull { (k, v) -> v.string?.let { k to it } }.toMap()) }
        props?.values?.forEach { v -> if (v is NNValue.Nodes) tagged(v.nodes, out) }
        tagged(children, out)
    }
}

/** next dev's answer to `todo` from the captured mapping (unknown positions: rejected). */
private fun answer(todo: List<NNInspectorSource.Wanted>, mapped: Map<String, Any?>): ByteArray = NNJSONWriter.write(todo.map { w ->
    val f = NNJSON.asObject(mapped[w.key])
    if (f == null) mapOf("status" to "rejected", "reason" to "unknown") else
        mapOf("status" to "fulfilled", "value" to mapOf("originalStackFrame" to f))
}).toByteArray()

fun main(args: Array<String>) {
    val dir = File(args[0])
    // the channel: other sessions' frames and other requests are kept apart; a request's rows may come in several frames
    run {
        val c = NNDebugChannel("nn-a")
        fun frame(id: String, body: String) = byteArrayOf(0, id.length.toByte()) + id.toByteArray() + body.toByteArray()
        c.receive(frame("nn-a-1", "1:{\"name\":\"Page\",\"env\":\"Server\""))
        c.receive(frame("nn-a-1", ",\"stack\":\"\$2\"}\n2:[[\"Page\",\"/s.js\",3,4,1,1,false]]\n"))
        c.receive(frame("nn-b-1", "1:{\"name\":\"Other\"}\n"))
        c.receive(byteArrayOf(1, 6) + "nn-a-1".toByteArray() + "3:{}\n".toByteArray()) // not a debug chunk
        check(NNJSON.asObject(c.row("1", "nn-a-1"))?.get("name") == "Page") { "rows across frames: ${c.row("1", "nn-a-1")}" }
        check(NNJSON.asList(c.deref("\$2", "nn-a-1"))?.size == 1) { "deref" }
        check(c.row("1", "nn-b-1") == null && c.row("3", "nn-a-1") == null) { "another session's frames / other chunk kinds are not kept" }
        check(c.nextRequestId() == "nn-a-1" && c.nextRequestId() == "nn-a-2") { "request ids" }
        for (i in 2..40) c.receive(frame("nn-a-$i", "1:{}\n"))
        check(c.row("1", "nn-a-1") == null && c.row("1", "nn-a-40") != null) { "the last 32 requests are kept" }
    }

    val update = System.getenv("NN_UPDATE") == "1"
    val cases = dir.listFiles()!!.filter { File(it, "payload.rsc").isFile }.sortedBy { it.name }
    for (case in cases) {
        val session = "nn-fixture"
        val parser = FlightStreamParser(null, "$session-1")
        parser.feed(File(case, "payload.rsc").readBytes())
        parser.finish()
        val channel = NNDebugChannel(session)
        frames(File(case, "frames.bin")).forEach(channel::receive)
        NNInspectorSource.channel = channel
        @Suppress("UNCHECKED_CAST")
        val mapped = NNJSON.parse(File(case, "mapped.json").readBytes()) as Map<String, Any?>
        val elements = ArrayList<Pair<String, Map<String, String>>>()
        tagged(parser.snapshot().tree, elements)
        check(elements.size >= 10) { "${case.name}: ${elements.size} elements with \$nnDebug" }
        val results = ArrayList<Any?>()
        var withJSX = 0
        var serverOwners = 0
        for ((label, debug) in elements) {
            val todo = NNInspectorSource.unmapped(debug)
            if (todo.isNotEmpty()) NNInspectorSource.record(todo, answer(todo, mapped))
            check(NNInspectorSource.unmapped(debug).isEmpty()) { "${case.name} $label: frames left unmapped" }
            val r = NNInspectorSource.Result()
            NNInspectorSource.server(r, debug, island = false, devServer = true)
            if (r.element?.file?.startsWith("app/") == true) withJSX++
            if (r.owners.any { it.env != "Client" && !it.library && it.defined?.file?.startsWith("app/") == true }) serverOwners++
            results.add(linkedMapOf("element" to label, "source" to r.json))
        }
        check(withJSX * 10 >= elements.size * 9) { "${case.name}: JSX in app/ for $withJSX of ${elements.size}" }
        check(serverOwners * 10 >= elements.size * 9) { "${case.name}: an app server owner for $serverOwners of ${elements.size}" }
        val text = pretty(results) + "\n"
        val expected = File(case, "expected.json")
        if (update) expected.writeText(text)
        check(expected.isFile && expected.readText() == text) { "${case.name}: results differ from expected.json (NN_UPDATE=1 rewrites it)\n$text".take(4000) }
        // without the rows (they did not arrive) or the mapping, a note says so and nothing is invented
        NNInspectorSource.channel = NNDebugChannel(session)
        val r = NNInspectorSource.Result()
        NNInspectorSource.server(r, elements.first().second, island = false, devServer = true)
        check(r.owners.isEmpty() && r.element == null && r.notes.single().contains("have not arrived")) { "no rows: ${r.json}" }
    }
    failures.forEach { println("FAIL: $it") }
    println("inspector source: ${checks - failures.size}/$checks (${cases.size} captures)")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

/** JSON with one result per line (reviewable diffs). */
private fun pretty(results: List<Any?>): String = "[\n" + results.joinToString(",\n") { " " + NNJSONWriter.write(it) } + "\n]"

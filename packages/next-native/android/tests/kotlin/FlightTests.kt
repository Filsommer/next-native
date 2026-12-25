// Conformance and performance harness for the Kotlin Flight parser on the host JVM (and ART, art.sh): the port of
// ios/Tests/Flight/main.swift over the same captures and make-reference.ts outputs. Built and run by android/tests/run.sh:
//   FlightTests <capturesDir> <outDir> <flightFixturesDir> [--bench]
// <outDir> holds make-reference.ts output: cases.json, module-map.json and ref/<name>.json (the reference parser's
// result normalized to what NNRoutePayload expresses, as canonical JSON). Every case is parsed whole and fed in
// 1-, 7- and 64-byte chunks; each result must equal the reference text exactly.
// Not ported: the NNPayloadFile (.rscz LZFSE) checks; Android's payload files are zlib blocks (phase A3).

import dev.nextnative.flight.Flight
import dev.nextnative.forms.NNServerReference
import dev.nextnative.flight.compose
import dev.nextnative.flight.FlightChunkTable
import dev.nextnative.flight.FlightDataBytes
import dev.nextnative.flight.ByteSlice
import dev.nextnative.flight.FlightJSON
import dev.nextnative.flight.FlightJSONReader
import dev.nextnative.flight.FlightPayloadError
import dev.nextnative.flight.FlightDebugSlots
import dev.nextnative.flight.FlightStack
import dev.nextnative.flight.FlightRow
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.flight.FlightTokenizer
import dev.nextnative.flight.FlightTreeBuilder
import dev.nextnative.flight.FlightValue
import dev.nextnative.flight.JSON_TYPE
import dev.nextnative.flight.NNModuleMap
import dev.nextnative.flight.NNModuleResolution
import dev.nextnative.flight.NNRowKey
import dev.nextnative.flight.NNLazyRows
import dev.nextnative.flight.flightJSON
import dev.nextnative.nav.NNStreamSnapshots
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNHeadItem
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNValue
import java.io.File

private val failures = ArrayList<String>()
private var sink = 0L // keeps benchmarked work observable

private fun check(ok: Boolean, what: () -> String) {
    if (!ok) failures.add(what())
}

private fun nodes(tree: List<NNNode>, match: (NNNode) -> Boolean): List<NNNode> = tree.flatMap { node ->
    val below = when (node) {
        is NNNode.Element -> node.children
        is NNNode.Client -> node.children
        is NNNode.Suspense -> node.fallback + node.children
        is NNNode.LazyRows -> node.rows.nodes
        else -> emptyList()
    }
    (if (match(node)) listOf(node) else emptyList()) + nodes(below, match)
}

private fun texts(tree: List<NNNode>): String = nodes(tree) { it is NNNode.Text }.joinToString("") { (it as NNNode.Text).value }

private fun treeJSON(p: NNRoutePayload): String = FlightJSON.Arr(p.tree.map { it.flightJSON }).text

private fun firstDifference(a: String, b: String): String {
    val x = a.toByteArray(Charsets.UTF_8)
    val y = b.toByteArray(Charsets.UTF_8)
    var i = 0
    while (i < minOf(x.size, y.size) && x[i] == y[i]) i++
    fun context(s: ByteArray) = String(s, maxOf(0, i - 80), minOf(s.size, i + 80) - maxOf(0, i - 80), Charsets.UTF_8)
    return "at byte $i\n      kotlin: …${context(x)}…\n   reference: …${context(y)}…"
}

private fun micros(start: Long) = (System.nanoTime() - start) / 1000.0
private val threadCpu = java.lang.management.ManagementFactory.getThreadMXBean()

object FlightTests {
@JvmStatic fun main(args: Array<String>) {
    val capturesDir = File(args[0])
    val outDir = File(args[1])
    val fixtures = File(args[2])
    val runBench = args.contains("--bench")
    // A root layout below the root segment (corpus-new-apps: next-intl's app/[locale]/layout.tsx): its <html> inside the
    // segments' boundaries becomes the document's root, the boundaries inside its <body> (MAIN: two bodies, 16 px margin)
    run {
        fun segment(children: List<NNNode>) = NNNode.Element("nn-segment", null, mapOf("segment" to NNValue.Str("[locale]")), children)
        val div = NNNode.Element("div", null, emptyMap(), listOf(NNNode.Text("hi")))
        val body = NNNode.Element("body", null, mapOf("className" to NNValue.Str("b")), listOf(div))
        val head = NNNode.Element("head", null, emptyMap(), emptyList())
        val htmlProps = mapOf("lang" to NNValue.Str("en"), "className" to NNValue.Str("f"))
        val html = NNNode.Element("html", null, htmlProps, listOf(head, body))
        val hoisted = NNNode.hoistedRoot(listOf(NNNode.Text(" "), segment(listOf(html))))
        val want = NNNode.Element("html", null, htmlProps, listOf(head, NNNode.Element("body", null, mapOf("className" to NNValue.Str("b")), listOf(segment(listOf(div))))))
        check(hoisted == want) { "root layout below a segment: its html is the root, the boundary inside its body ($hoisted)" }
        val two = NNNode.hoistedRoot(listOf(segment(listOf(segment(listOf(html)))))) as? NNNode.Element
        check((two?.children?.get(1) as? NNNode.Element)?.children == listOf(segment(listOf(segment(listOf(div)))))) { "two boundaries both move inside the body" }
        check(NNNode.hoistedRoot(listOf(html)) == null) { "a root layout at the root: nothing to hoist" }
        check(NNNode.hoistedRoot(listOf(segment(listOf(div)))) == null) { "no html below the boundaries: nothing to hoist" }
        check(NNNode.unwrappedRootSegment(segment(listOf(html))) == segment(listOf(div))) { "a re-rendered [locale] segment: the body's children" }
        check(NNNode.unwrappedRootSegment(segment(listOf(div))) == segment(listOf(div))) { "any other segment as it is" }
        println("root layout below a segment: checked")
    }
    val moduleMapData = File(outDir, "module-map.json").readBytes()
    val jsonMap = NNModuleMap.json(moduleMapData)
    val mapPaths: Map<String, String> = NNJSON.asObject(NNJSON.parse(moduleMapData))!!.entries
        .mapNotNull { (k, v) -> (NNJSON.asObject(v)?.get("path") as? String)?.let { k to it } }.toMap(LinkedHashMap())
    val pathsMap = NNModuleMap.paths(mapPaths)
    fun moduleMap(mode: String): NNModuleMap? = when (mode) {
        "json" -> jsonMap
        "paths" -> pathsMap
        else -> null
    }

    /** Parses `bytes`: whole via `Flight.parse` (chunk 0) or fed to a stream parser in `chunk`-byte pieces. */
    fun parse(bytes: ByteArray, map: NNModuleMap?, chunk: Int, finish: Boolean): NNRoutePayload {
        if (chunk == 0 && finish) return Flight.parse(bytes, map)
        val parser = FlightStreamParser(map)
        val step = if (chunk == 0) maxOf(bytes.size, 1) else chunk
        var start = 0
        while (start < bytes.size) {
            parser.feed(bytes.copyOfRange(start, minOf(start + step, bytes.size)))
            start += step
        }
        if (finish) parser.finish()
        return parser.snapshot()
    }

    // First parse in the process (class loading, JIT), before anything else warms up.
    val coldData = File(capturesDir, "build/index.rsc").readBytes()
    val coldStart = System.nanoTime()
    sink += Flight.parse(coldData, jsonMap).tree.size
    val coldMicros = micros(coldStart)

    // MARK: - Conformance against the reference parser

    val cases = NNJSON.asObjectList(NNJSON.parse(File(outDir, "cases.json").readBytes()))!!
    val incompleteCases = ArrayList<String>()
    // exact-rules: with the build's own module map (a capture's: fixtures/ come from other builds), no client module is
    // recognised by its shape (FlightTreeBuilder)
    val byShape = ArrayList<String>()
    FlightTreeBuilder.recognisedByShape = { id, exportName -> byShape.add("$id#$exportName") }
    var mappedParses = 0
    for (c in cases) {
        val name = c["name"] as String
        byShape.clear()
        val file = File(c["file"] as String).readBytes()
        val prefix = NNJSON.asInt(c["prefix"])?.toInt()
        val bytes = if (prefix != null) file.copyOfRange(0, minOf(prefix, file.size)) else file
        val ref = c["ref"] as String
        val expected = File(outDir, "ref/$ref.json").readText(Charsets.UTF_8)
        for (chunk in intArrayOf(0, 1, 7, 64)) {
            val payload = parse(bytes, moduleMap(c["map"] as String), chunk, prefix == null)
            val got = Canonical.payload(payload)
            if (chunk == 0 && prefix == null && !payload.isComplete) incompleteCases.add(name)
            if (got == expected) continue
            val dump = File(outDir, "kotlin/$ref.chunk$chunk.json")
            dump.parentFile.mkdirs()
            dump.writeText(got, Charsets.UTF_8)
            failures.add("$name chunk $chunk: differs ${firstDifference(got, expected)}")
        }
        if (c["map"] != "none" && (c["file"] as String).startsWith(capturesDir.path + "/")) { mappedParses++; check(byShape.isEmpty()) { "$name (map ${c["map"]}): recognised by shape, not the module map: ${byShape.toSortedSet()}" } }
    }
    println("conformance: ${cases.size} cases × 4 feedings (whole, 1, 7, 64 bytes) = ${cases.size * 4} parses vs reference")
    println("module map: $mappedParses captures parsed with their build's map, checked for client modules recognised by shape")
    FlightTreeBuilder.recognisedByShape = null
    val incompleteFiles = incompleteCases.map { it.takeWhile { ch -> ch != ' ' } }.toSortedSet()
    println("full payloads with pending rows: ${if (incompleteFiles.isEmpty()) "none" else incompleteFiles.joinToString(", ")}")

    // MARK: - Streaming: a snapshot after every byte never fails and converges to the whole-buffer result

    for (rel in listOf("start/live.rsc", "start/live_truncated.rsc", "dev/index.rsc", "start/boom.rsc", "start/docs.nav.rsc",
        "start/blog-streaming.runtime-shell.rsc", "dev/docs.nav.rsc")) {
        val f = File(capturesDir, rel)
        if (!f.exists()) continue // per capture set
        val bytes = f.readBytes()
        val parser = FlightStreamParser(jsonMap)
        val states = HashSet<String>()
        for (b in bytes) {
            parser.feed(byteArrayOf(b))
            states.add(Canonical.payload(parser.snapshot()))
        }
        parser.finish()
        check(Canonical.payload(parser.snapshot()) == Canonical.payload(Flight.parse(bytes, jsonMap))) { "$rel: byte-wise snapshot differs from whole parse" }
        println("streaming $rel: ${bytes.size} snapshots, ${states.size} distinct trees")
    }

    // MARK: - Port-specific behaviour (no reference equivalent)

    fun payload(text: String, map: NNModuleMap? = null): NNRoutePayload = Flight.parse(text.toByteArray(Charsets.UTF_8), map)
    val root = { rsc: String -> "0:{\"f\":[[[\"\",{}],[" + rsc + ",{},null,false,null],null,false]],\"b\":\"t\"}\n" }

    // Module map: SPEC shape, dev ids, unknown ids (ids looked up by path: every capture set has its own build).
    val idOf = { suffix: String -> mapPaths.entries.firstOrNull { it.value.endsWith(suffix) }?.key ?: "missing:$suffix" }
    // the app's own modules: "[project]/app/…", or "[project]/<app dir>/…" when Turbopack's root is a monorepo's (capture-app/)
    val userModule = mapPaths.entries.filter { it.value.startsWith("[project]/") && !it.value.contains("/node_modules/") }.minByOrNull { it.value }!!
    val counter = jsonMap.resolve(userModule.key)
    check(counter.path == userModule.value && counter.builtin == null && counter.internal == null) { "resolve user module: $counter" }
    check(jsonMap.resolve(idOf("/layout-router.js")).internal == "layout-router") { "resolve layout-router" }
    check(jsonMap.resolve(idOf("/image-component.js")).builtin == "next/image" && pathsMap.resolve(idOf("/app-dir/link.js")).builtin == "next/link") {
        "resolve builtins"
    }
    val dev = NNModuleMap.empty.resolve("[project]/node_modules/next/dist/client/app-dir/link.js [app-client] (ecmascript)")
    check(dev.path == "[project]/node_modules/next/dist/client/app-dir/link.js" && dev.builtin == "next/link") { "resolve dev id: $dev" }
    check(jsonMap.resolve("424242") == NNModuleResolution(null, null, null)) { "resolve unknown id" }
    // first-run-experience: a linked next-native's modules are "[@nextNative]/…" (Turbopack's additional root); the tab bar stays native
    val linkedTabs = NNModuleMap.empty.resolve("[@nextNative]/src/tab-bar/parts.tsx [app-client] (ecmascript)")
    check(linkedTabs.path == "[@nextNative]/src/tab-bar/parts.tsx" && linkedTabs.builtin != null) { "resolve a linked package's tab bar: $linkedTabs" }
    // an installed package ships the compiled parts.js (bin/pack.mjs): dev ids name it, the tab bar and splash stay native
    val installedTabs = NNModuleMap.empty.resolve("[project]/node_modules/@next-native/core/src/tab-bar/parts.js [app-client] (ecmascript)")
    val installedSplash = NNModuleMap.empty.resolve("[project]/node_modules/@next-native/core/src/splash/parts.js [app-client] (ecmascript)")
    check(installedTabs.builtin == "next-native/tab-bar" && installedSplash.builtin == "next-native/splash" && NNModuleMap.isTabBarModule("[project]/node_modules/next-native/src/tab-bar/parts.js") && !NNModuleMap.isTabBarModule("[project]/app/tab-bar/parts.js")) {
        "resolve an installed package's parts.js: $installedTabs $installedSplash"
    }

    // Map-provided classification applies to paths the built-in table does not know.
    val customMap = NNModuleMap.json("""{"1":{"path":"[project]/lib/frame.js","builtin":null,"internal":"passthrough"},"2":{"path":"[project]/lib/pic.js","builtin":"next/image","internal":null}}""".toByteArray())
    val custom = payload("1:I[1,[],\"Frame\"]\n" + "2:I[2,[],\"default\"]\n" +
        root("""["$","main",null,{"children":["$","${'$'}L1",null,{"children":["$","${'$'}L2",null,{"src":"/a.png","children":"x"}]}]}]"""), customMap)
    check(treeJSON(custom) == """[{"children":[{"builtin":"next/image","children":[{"t":"text","v":"x"}],"export":"default","id":"2","modulePath":"[project]/lib/pic.js","props":{"src":"/a.png"},"t":"client"}],"props":{},"t":"el","tag":"main"}]""") {
        "map-provided internal/builtin: ${treeJSON(custom)}"
    }

    // next-conformance-10: a client prop holding itself (segment-cache/basic's /cycle): a `Cycle` back-reference inside the
    // object marked `$nnId` (iOS's twin; converting it never ended: both apps crashed)
    val cycleMap = NNModuleMap.json("""{"2":{"path":"[project]/app/cycle/client.tsx","builtin":null,"internal":null}}""".toByteArray())
    val cycle = payload("2:I[2,[],\"ClientComponent\"]\n" + """9:["$","${'$'}L2",null,{"testProp":{"self":"${'$'}9:props:testProp"}}]""" + "\n" +
        root("""["$","main",null,{"children":"${'$'}L9"}]"""), cycleMap)
    // antigravity-security M10: an element row holding itself renders once and ends (MAIN: a stack overflow); a row
    // referenced twice side by side still renders twice (iOS's twin)
    val selfElement = payload("""9:["$","div",null,{"children":["x","${'$'}L9"]}]""" + "\n" + root("""["$","main",null,{"children":"${'$'}L9"}]"""))
    check(treeJSON(selfElement) == """[{"children":[{"children":[{"t":"text","v":"x"}],"props":{},"t":"el","tag":"div"}],"props":{},"t":"el","tag":"main"}]""") { "an element row holding itself: ${treeJSON(selfElement)}" }
    // skeptic: an element row whose type is its own row (or two rows naming each other as type) renders nothing and
    // ends (the guard saw only the row, not the type: a StackOverflowError) (iOS's twin)
    val selfType = payload("""9:["$","${'$'}9",null,{}]""" + "\n" + root("""["$","main",null,{"children":"${'$'}9"}]"""))
    check(treeJSON(selfType) == """[{"children":[],"props":{},"t":"el","tag":"main"}]""") { "an element row typed by itself: ${treeJSON(selfType)}" }
    val typeLoop = payload("""8:["$","${'$'}9",null,{}]""" + "\n" + """9:["$","${'$'}8",null,{}]""" + "\n" + root("""["$","main",null,{"children":["${'$'}8","${'$'}9"]}]"""))
    check(treeJSON(typeLoop) == """[{"children":[],"props":{},"t":"el","tag":"main"}]""") { "two rows typed by each other: ${treeJSON(typeLoop)}" }
    // reorder-followups-skeptic: an array row holding itself as a user client component's children (childNodes walks the
    // nested arrays itself) renders its item once and ends, as a host element's children do (MAIN: a StackOverflowError) (iOS's twin)
    val selfKids = payload("2:I[2,[],\"ClientComponent\"]\n" + """9:["x","${'$'}9"]""" + "\n" +
        root("""["$","main",null,{"children":["$","${'$'}L2",null,{"children":"${'$'}9"}]}]"""), cycleMap)
    check(treeJSON(selfKids) == """[{"children":[{"children":[{"t":"text","v":"x"}],"export":"ClientComponent","id":"2","modulePath":"[project]/app/cycle/client.tsx","props":{"${'$'}nnDepth":0,"${'$'}nnKids":[[1,"0"]]},"t":"client"}],"props":{},"t":"el","tag":"main"}]""") { "an array row holding itself as client children: ${treeJSON(selfKids)}" }
    val twice = payload("""9:["$","i",null,{}]""" + "\n" + root("""["$","main",null,{"children":["${'$'}L9","${'$'}L9"]}]"""))
    check(treeJSON(twice) == """[{"children":[{"children":[],"props":{},"t":"el","tag":"i"},{"children":[],"props":{},"t":"el","tag":"i"}],"props":{},"t":"el","tag":"main"}]""") { "a row referenced twice: ${treeJSON(twice)}" }
    // app-router-conformance-21: the back-reference closes on the prop itself (Chrome `testProp.self === testProp`; it was
    // one level down), also from deeper inside it and through an array; a reference to an object converted elsewhere
    // (not enclosing) is still a copy
    check(treeJSON(cycle).contains(""""testProp":{"${'$'}nnId":"9:props:testProp","self":{"${'$'}type":"Cycle","value":"9:props:testProp"}}""")) { "a self-referencing prop: ${treeJSON(cycle)}" }
    val deeper = payload("2:I[2,[],\"ClientComponent\"]\n" + """9:["$","${'$'}L2",null,{"p":{"x":{"up":"${'$'}9:props:p"}},"list":[{"me":"${'$'}9:props:list:0"}],"q":{"n":1},"r":"${'$'}9:props:q"}]""" + "\n" +
        root("""["$","main",null,{"children":"${'$'}L9"}]"""), cycleMap)
    check(treeJSON(deeper).contains(""""p":{"${'$'}nnId":"9:props:p","x":{"up":{"${'$'}type":"Cycle","value":"9:props:p"}}}""") &&
        treeJSON(deeper).contains(""""list":[{"${'$'}nnId":"9:props:list:0","me":{"${'$'}type":"Cycle","value":"9:props:list:0"}}]""") &&
        treeJSON(deeper).contains(""""q":{"n":1},"r":{"n":1}""")) { "enclosing references: ${treeJSON(deeper)}" }
    // the element inside another row's markup (a segment prefetch's answer: "$b:…:props:children:0:props:testProp")
    val nested = payload("2:I[2,[],\"ClientComponent\"]\n" + """9:["$","div",null,{"children":[["$","${'$'}L2",null,{"testProp":{"self":"${'$'}9:props:children:0:props:testProp"}}]]}]""" + "\n" +
        root("""["$","main",null,{"children":"${'$'}L9"}]"""), cycleMap)
    check(treeJSON(nested).contains(""""testProp":{"${'$'}nnId":"9:props:children:0:props:testProp","self":{"${'$'}type":"Cycle","value":"9:props:children:0:props:testProp"}}""")) { "a self-reference in markup: ${treeJSON(nested)}" }
    // app-router-conformance-21 fix: a cycle entered through a second prop closes on that prop (`p.b.a.b === p.b`), and
    // an array that holds itself is one array (`{"$nnId", "$nnArr"}`); iOS's twin
    val mutual = payload("2:I[2,[],\"ClientComponent\"]\n" + """9:["$","${'$'}L2",null,{"a":{"name":"a","b":{"name":"b","a":"${'$'}9:props:a"}},"b":"${'$'}9:props:a:b"}]""" + "\n" +
        root("""["$","main",null,{"children":"${'$'}L9"}]"""), cycleMap)
    check(treeJSON(mutual).contains(""""a":{"${'$'}nnId":"9:props:a","b":{"a":{"${'$'}type":"Cycle","value":"9:props:a"},"name":"b"},"name":"a"}""") &&
        treeJSON(mutual).contains(""""b":{"${'$'}nnId":"9:props:a:b","a":{"b":{"${'$'}type":"Cycle","value":"9:props:a:b"},"name":"a"},"name":"b"}""")) { "a mutual cycle: ${treeJSON(mutual)}" }
    val selfArray = payload("2:I[2,[],\"ClientComponent\"]\n" + """9:["$","${'$'}L2",null,{"arr":[1,"${'$'}9:props:arr"],"plain":[1,2]}]""" + "\n" +
        root("""["$","main",null,{"children":"${'$'}L9"}]"""), cycleMap)
    check(treeJSON(selfArray).contains(""""arr":{"${'$'}nnArr":[1,{"${'$'}type":"Cycle","value":"9:props:arr"}],"${'$'}nnId":"9:props:arr"}""") &&
        treeJSON(selfArray).contains(""""plain":[1,2]""")) { "an array holding itself: ${treeJSON(selfArray)}" }

    // contrarian-review-merge sec (track 6): reference loops a broken or hostile payload can hold end (Swift twin:
    // ios/Tests/Flight/main.swift). MAIN: a StackOverflowError on a path-reference loop between rows, a spin in
    // firstNumber on a row loop as `s` / `d`
    val pathLoop = payload("1:\"${'$'}2:a\"\n2:\"${'$'}1:a\"\n" + root("""["$","main",null,{"children":"${'$'}1:a"}]"""))
    check(treeJSON(pathLoop).contains(""""tag":"main"""")) { "a path-reference loop between rows ends: ${treeJSON(pathLoop)}" }
    val selfPath = payload("1:\"${'$'}1:a\"\n" + root("""["$","main",null,{"children":"${'$'}1:a"}]"""))
    check(treeJSON(selfPath).contains(""""tag":"main"""")) { "a row that is a path reference into itself ends: ${treeJSON(selfPath)}" }
    for (key in listOf("s", "d", "l")) {
        val p = payload("1:\"${'$'}2\"\n2:\"${'$'}1\"\n" + """0:{"P":null,"c":["",""],"q":"","i":false,"t":{},"$key":"${'$'}1","b":"x"}""" + "\n")
        check(p.staleTime == null && p.dynamicStaleTime == null) { "a row loop as `$key` ends without a stale time" }
    }

    // lucide-react's "use client" Icon (a server component's icon) is built as static SVG, never an island.
    val lucideMap = NNModuleMap.json("""{"7":{"path":"[project]/node_modules/lucide-react/dist/esm/Icon.mjs","builtin":null,"internal":null}}""".toByteArray())
    val lucide = payload("7:I[7,[],\"default\"]\n" + root("""["$","span",null,{"children":["$","${'$'}L7",null,{"icon":{"name":"plus","size":24,"node":[["path",{"d":"M5 12h14","key":"1ays0h"}],["path",{"d":"M12 5v14","key":"s699le"}]]},"className":"size-4","strokeWidth":1.5}]}]"""), lucideMap)
    check(lucide.clientModules.isEmpty()) { "a lucide icon is no client module" }
    val span = lucide.tree.firstOrNull() as? NNNode.Element
    val svg = span?.children?.firstOrNull() as? NNNode.Element
    if (span?.tag == "span" && svg?.tag == "svg" && svg.key == null) {
        val p = svg.props
        check(p["className"]?.string == "lucide lucide-plus size-4" && p["strokeWidth"]?.number == 1.5 && p["aria-hidden"]?.string == "true" &&
            p["stroke"]?.string == "currentColor" && p["viewBox"]?.string == "0 0 24 24" && p["width"]?.number == 24.0) { "lucide svg attributes: $p" }
        check(svg.children.size == 2 && svg.children.first() == NNNode.Element("path", "1ays0h", mapOf("d" to NNValue.Str("M5 12h14")), emptyList())) {
            "lucide shapes: ${svg.children}"
        }
    } else {
        check(false) { "lucide icon → svg: ${treeJSON(lucide)}" }
    }
    check(NNModuleMap.empty.resolve("[project]/node_modules/lucide-react/dist/esm/Icon.mjs [app-client] (ecmascript)").builtin == "lucide-react") {
        "lucide in dev ids"
    }

    // Malformed rows become error nodes instead of failing the whole payload; halted rows stay pending.
    val broken = payload("1:{oops\n2:I[\"x\"]\n3:\n" + root("""["$","div",null,{"children":["${'$'}L1",["$","${'$'}L2",null,{}],"${'$'}L3","ok"]}]"""))
    check(treeJSON(broken) == """[{"children":[{"chunk":"1","message":"malformed Flight row 1","t":"error"},{"chunk":"2","message":"malformed I row","t":"error"},{"chunk":"3","t":"pending"},{"t":"text","v":"ok"}],"props":{},"t":"el","tag":"div"}]""") {
        "malformed rows: ${treeJSON(broken)}"
    }
    check(!broken.isComplete) { "halted row leaves the payload incomplete" }

    // An I row whose outlined string row (React 19.3) is missing is an error, never a module id like "$9".
    val orphan = payload("1:I[\"${'$'}9\",[],\"default\"]\n" + root("""["$","${'$'}L1",null,{}]"""))
    check(treeJSON(orphan) == """[{"chunk":"1","message":"malformed I row","t":"error"}]""") { "I row with a missing string row: ${treeJSON(orphan)}" }

    // Unpaired UTF-16 surrogates become U+FFFD, as in Swift strings (JavaScript keeps them).
    check(treeJSON(payload(root("""["$","p",null,{"children":"a\ud800b\udc00"}]"""))) == "[{\"children\":[{\"t\":\"text\",\"v\":\"a�b�\"}],\"props\":{},\"t\":\"el\",\"tag\":\"p\"}]") {
        "lone surrogates"
    }

    // The document head (SPEC §4.2): head elements as inert nodes with HTML attributes, where Chrome's DOM has them
    // (ios/Tests/Flight/main.swift's twin, the same payload and expected summary).
    fun headSummary(p: NNRoutePayload): String = p.head.joinToString(";") { item ->
        val attrs = item.node.props.keys.sorted().joinToString(",") { "$it=${item.node.props[it]?.string ?: "?"}" }
        val text = item.node.children.filterIsInstance<NNNode.Text>().joinToString("") { it.value }
        item.node.tag + (if (item.inBody) "@body" else "") + "#${item.depth}" + (if (attrs.isEmpty()) "" else " $attrs") + "|" + text
    }
    // The staleTime stream (`s`: X rows) yields updated values while the server renders; Next's resolveStaleAt takes the
    // last (next-conformance-9; ios/Tests/Flight/main.swift's twin).
    val staleSample = "7:X\n7:4294967294\n0:{\"b\":\"x\",\"s\":\"${'$'}7\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"${'$'}\",\"p\",null,{\"children\":\"x\"}]}}}}\n7:120\n7:120\n7:C\n"
    check(payload(staleSample).staleTime == 120.0) { "staleTime: the stream's last value (${payload(staleSample).staleTime})" }
    check(payload(staleSample.substringBefore("7:120")).staleTime == 4294967294.0) { "staleTime: the only value so far" }
    // Stream values own their bytes: a slice of the fed buffer kept a baked page's whole decoded payload alive after
    // keepRows (the demo's /table: 13.3 MB; bench-refresh-landing). The Swift FlightTests twin.
    run {
        val fed = "7:X\n7:120\n8:X\n8:C5\n".toByteArray()
        val table = FlightChunkTable()
        table.add(FlightRow(7, 'X'.code, ByteSlice(fed, 3, 3), 2))
        table.add(FlightRow(7, 0, ByteSlice(fed, 6, 9), 6))
        table.add(FlightRow(8, 'X'.code, ByteSlice(fed, 13, 13), 12))
        table.add(FlightRow(8, 'C'.code, ByteSlice(fed, 17, 18), 16))
        fun inFed(id: Long) = (table[id] as? FlightChunkTable.Chunk.Stream)?.last?.array?.let { it === fed } ?: true
        fun num(v: FlightValue?) = (v as? FlightValue.Number)?.value
        check(!inFed(7) && !inFed(8) && num(table.lastStreamValue(7)) == 120.0 && num(table.lastStreamValue(8)) == 5.0 &&
            table.iterableValues(7)?.mapNotNull { num(it) } == listOf(120.0)) { "stream values own their bytes (not slices of the fed buffer)" }
    }
    // Vary params and a static response's App Shell boundary (`a`): ios/Tests/Flight/main.swift's twin, the same payload.
    val d = "${'$'}"
    val varyHead = "1:X\n1:C\n2:X\n3:X\n0:{\"b\":\"x\",\"a\":\"${d}@4\",\"r\":\"${d}1\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$d\",\"p\",null,{\"children\":\"x\"}],\"v\":\"${d}2\"},\"c\":[[\"children\",{\"s\":\"__PAGE__\",\"d\":{\"r\":[\"$d\",\"p\",null,{\"children\":\"y\"}],\"v\":\"${d}3\"}}]]}}}\n2:0\n"
    // NEXT-16.4-ONLY: `a` as a number here: 16.5's array
    val varySample = varyHead + "3:T2,id3:C\n2:C\n4:${varyHead.toByteArray().size}\n"
    fun varyPayload(text: String) = Flight.parse(FlightDataBytes(text.toByteArray()), null, varyParams = true)
    val varied = varyPayload(varySample)
    check(varied.varyParams == setOf("?", "id") && varied.shellVaryParams == setOf("?") && varied.shellBoundary == varyHead.toByteArray().size) {
        "vary params: all ${varied.varyParams}, the shell's ${varied.shellVaryParams} before ${varied.shellBoundary}" }
    val lateLayout = varyPayload(varyHead + "2:T3,top3:T2,id3:C\n2:C\n4:[${varyHead.toByteArray().size}]\n")
    check(lateLayout.layoutVaryParams == setOf("?", "top")) { "check late layout params but only the page shell's params" }
    val leaf = Flight.pageShell(("~" + varyHead + "3:T2,id").toByteArray(), varyHead.toByteArray().size, null)
    val varyMetadata = varyPayload(varySample.replace("\"t\":{\"t\":", "\"t\":{\"h\":{\"v\":\"\$5\"},\"t\":") + "5:X\n5:T6,tenant5:C\n")
    check(varyMetadata.bodyVaryParams == setOf("?", "id") && varyMetadata.varyParams == setOf("?", "id", "tenant")) { "body and head vary separately" }
    check((leaf.tree.firstOrNull() as? NNNode.Element)?.props?.get("segment")?.string == "__PAGE__") { "missing shell page" }
    check(payload(varySample).varyParams == null) { "vary params: read only when asked (prefetches)" }
    // Next 16.5: `a` is the stage lengths (`[shell]`, `[shell, prefetch]`; `[]`: the whole response; no `a`: unstaged; iOS)
    val shellEnd = varyHead.toByteArray().size
    for ((a, want) in listOf("[$shellEnd]" to shellEnd, "[$shellEnd,${shellEnd + 9}]" to shellEnd, "[]" to null, "null" to null)) {
        val p = varyPayload(varyHead + "3:T2,id3:C\n2:C\n4:$a\n")
        check(p.shellBoundary == want && p.shellVaryParams == (if (want == null) p.varyParams else setOf("?"))) { "16.5 stage lengths $a: shell boundary ${p.shellBoundary}" }
    }
    check(varyPayload(varySample.replace("\"a\":\"${d}@4\",", "")).shellBoundary == null) { "16.5: no `a` (unstaged): no shell boundary" }
    // Next 16.5: the prefetch stage's `u` (the bytes before `a[1]`; no `a[1]`: null, read as true; iOS)
    val uHead = varyHead.replace("\"a\":\"${d}@4\",", "\"a\":\"${d}@4\",\"u\":\"${d}@5\",")
    val uShell = uHead.toByteArray().size
    for ((tail, want) in listOf("5:true\n4:[$uShell,${uShell + 7}]\n" to true, "4:[$uShell,$uShell]\n5:true\n" to false,
                                "5:false\n4:[$uShell,${uShell + 8}]\n" to false, "4:[$uShell]\n5:true\n" to null)) {
        val p = varyPayload(uHead + tail)
        check(p.needsRuntimeRequest == !tail.contains("false") && p.prefetchNeedsRuntime == want && p.shellBoundary == uShell) { "16.5 prefetch-stage u $tail: ${p.prefetchNeedsRuntime}" }
    }
    check(varyPayload(varySample.replace(",\"v\":\"${d}3\"", "")).varyParams == null) { "vary params: a data node without `v` says nothing" }
    // Cached navigations (app-router-conformance-16): a staged answer's static stage (`l`), a complete answer with `s`,
    // the embedded runtime prefetch (`p`): ios/Tests/Flight/main.swift's twin, the same payloads.
    val stagedHead = "7:X\n9:R\n0:{\"q\":\"\",\"b\":\"x\",\"s\":\"${d}7\",\"l\":\"${d}@8\",\"p\":\"${d}9\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$d\",\"p\",null,{\"children\":\"x\"}]}}}}\n7:120\n"
    val stagedInner = "~0:{\"b\":\"x\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$d\",\"p\",null,{\"children\":\"y\"}]}}}}\n"
    val stagedSample = stagedHead + "9:o${stagedInner.toByteArray().size.toString(16)},${stagedInner}9:C\n7:C\n8:${stagedHead.toByteArray().size}\n"
    val staged = payload(stagedSample)
    check(staged.cachedStage == stagedHead.toByteArray().size && staged.runtimePrefetch?.contentEquals(stagedInner.toByteArray()) == true && staged.staleTime == 120.0) {
        "cached navigation: static stage ${staged.cachedStage}, runtime prefetch ${staged.runtimePrefetch?.size} bytes" }
    check(payload("#" + staleSample).cachedStage == Int.MAX_VALUE && payload("#" + staleSample).isPartial == false) { "cached navigation: a complete answer with `s`" }
    check(payload(varySample).cachedStage == null && payload(varySample).runtimePrefetch == null) { "cached navigation: an answer without `l` / `s` / `p`" }
    // next dev's staged render (vt-forward-morph fix): the root's `_revealAfter` promise; until its row comes no stream
    // snapshot shows (NNStreamSnapshots.shows). ios/Tests/Flight/main.swift's twin, the same payloads.
    val revealHead = "0:{\"b\":\"x\",\"q\":\"\",\"_revealAfter\":\"${d}@5\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":[\"$d\",\"${d}Sreact.suspense\",null,{\"fallback\":\"f\",\"children\":\"${d}L3\"}]}}}}\n"
    fun streamed(text: String) = parse(text.toByteArray(Charsets.UTF_8), null, 0, false)
    check(streamed(revealHead).awaitsReveal && streamed(revealHead + "3:\"y\"\n5:D\"${d}6\"\n").awaitsReveal) { "reveal: pending before its row (debug rows of it too)" }
    check(!streamed(revealHead + "3:\"y\"\n5:\"${d}undefined\"\n").awaitsReveal && !payload(revealHead + "3:\"y\"\n5:\"${d}undefined\"\n").awaitsReveal) { "reveal: settled by its row" }
    check(!streamed(revealHead + "5:E{\"digest\":\"d\"}\n").awaitsReveal) { "reveal: a rejected promise reveals" }
    check(!streamed(revealHead.replace("\"_revealAfter\":\"${d}@5\",", "")).awaitsReveal) { "reveal: production answers have none" }
    check(!NNStreamSnapshots(null).let { st -> streamed(revealHead).let { st.shows(it, null, loading = true) } }) { "reveal: NNStreamSnapshots shows nothing before it" }
    check(NNStreamSnapshots(null).let { st -> streamed(revealHead + "5:\"${d}undefined\"\n").let { st.shows(it, null, loading = true) } }) { "reveal: NNStreamSnapshots shows the answer after it" }
    // A snapshot over a static shell that is one hole (ppr-partial-hydration's root <Suspense> without a fallback) and
    // fills it with content whose own slow boundary waits: one hole for one, more shown (skew-lab-decisions fix; before:
    // shown only once complete). One that loses the shell's content does not show. ios/Tests/Routing/main.swift's twin.
    run {
        fun el(tag: String, vararg c: NNNode) = NNNode.Element(tag, null, emptyMap(), c.toList())
        fun pl(vararg t: NNNode) = NNRoutePayload(NNRoutePayload.Kind.INITIAL, null, null, t.toList(),
            NNRouteMetadata(), NNRouteResources(), emptyList(), false)
        val emptyShell = pl(NNNode.Suspense(emptyList(), listOf(NNNode.Pending("1"))))
        val filled = pl(NNNode.Suspense(emptyList(), listOf(el("html", el("body", el("main", el("h1", NNNode.Text("shell")),
            NNNode.Suspense(listOf(el("div", NNNode.Text("Loading..."))), listOf(NNNode.Pending("2")))))))))
        check(NNStreamSnapshots(null).shows(filled, emptyShell, loading = false)) { "snapshot: fills a one-hole shell with a waiting boundary of its own" }
        val shell = pl(el("main", el("h1", NNNode.Text("cached")), NNNode.Suspense(listOf(NNNode.Text("…")), listOf(NNNode.Pending("1")))))
        val lost = pl(NNNode.Suspense(emptyList(), listOf(NNNode.Pending("1"))), NNNode.Suspense(emptyList(), listOf(NNNode.Pending("2"))))
        check(!NNStreamSnapshots(null).shows(lost, shell, loading = false)) { "snapshot: not over a shell whose content it lacks" }
    }
    // ... over next dev's own answers (captures/*-cache/dev), cut before that row
    for (name in (File(capturesDir, "dev").list()?.sorted() ?: emptyList()).filter { it.endsWith(".nav.rsc") }) {
        val text = File(capturesDir, "dev/$name").readText()
        val id = Regex("\"_revealAfter\":\"\\${d}@([0-9a-f]+)\"").find(text)?.groupValues?.get(1) ?: continue
        val lines = text.split("\n")
        val at = lines.indexOfLast { it.startsWith("$id:") && !it.startsWith("$id:D") }
        if (at < 0) { check(false) { "reveal: $name has no row for ${d}@$id" }; continue }
        val before = lines.subList(0, at).joinToString("\n") + "\n"
        check(streamed(before).awaitsReveal && !streamed(text).awaitsReveal) { "reveal: ${capturesDir.name}/dev/$name before / after row $id" }
    }
    // An answer from a segment down: the root segment it does not render (`r` and `v` null) says nothing about vary params.
    val fromPage = varyPayload("1:X\n1:C\n3:X\n0:{\"b\":\"x\",\"r\":\"${d}1\",\"t\":{\"t\":{\"s\":\"\",\"d\":{\"r\":null,\"p\":true,\"v\":null},\"c\":[[\"children\",{\"s\":\"__PAGE__\",\"d\":{\"r\":[\"$d\",\"p\",null,{\"children\":\"y\"}],\"v\":\"${d}3\"}}]]}}}\n3:T2,id3:C\n")
    check(fromPage.varyParams == setOf("id")) { "vary params: an unrendered root segment (${fromPage.varyParams})" }
    // A kept page's client state inside a <Suspense> boundary (app-router-conformance-16 fix): ios/Tests/Flight/main.swift's twin.
    val counterRef = NNClientRef("1", "components/counter.tsx", "Counter", null)
    val linkRef = NNClientRef("2", null, "default", "next/link")
    fun keptPage(hole: List<NNNode>): List<NNNode> = listOf(NNNode.Element("main", null, emptyMap(), listOf(NNNode.Client(counterRef, null, emptyMap(), emptyList()),
        NNNode.Element("input", null, emptyMap(), emptyList()), NNNode.Suspense(listOf(NNNode.Text("Loading")), listOf(NNNode.Element("div", null, emptyMap(), hole))))))
    check(!NNNode.holdsStateInBoundaries(keptPage(listOf(NNNode.Text("Dynamic"), NNNode.Client(linkRef, null, emptyMap(), listOf(NNNode.Text("home"))))))) { "kept state: none inside the boundary" }
    check(NNNode.holdsStateInBoundaries(keptPage(listOf(NNNode.Client(counterRef, null, emptyMap(), emptyList()))))) { "kept state: a client component inside the boundary" }
    check(!NNNode.holdsStateInBoundaries(keptPage(listOf(NNNode.Client(counterRef, null, emptyMap(), emptyList()))), pending = emptyList())) { "kept state: a client component in a boundary the payload does not leave pending (app-router-conformance-24)" }
    check(NNNode.holdsStateInBoundaries(keptPage(listOf(NNNode.Element("textarea", null, emptyMap(), emptyList()))))) { "kept state: a field inside the boundary" }
    val innerPending = keptPage(listOf(NNNode.Client(counterRef, null, emptyMap(), emptyList()),
        NNNode.Suspense(listOf(NNNode.Text("time")), listOf(NNNode.Text("old")))))
    check(!NNNode.holdsStateInBoundaries(innerPending, pending = listOf(listOf(NNNode.Text("time"))))) { "a resolved parent island does not keep a pending timestamp visible" }
    check(NNNode.holdsStateInBoundaries(innerPending, pending = listOf(listOf(NNNode.Text("Loading"))))) { "a pending parent protects its island" }

    // A route composed from its segments' static prefetches (Flight.compose): ios/Tests/Flight/main.swift's twin, the same
    // responses (segment-cache/basic's /test: the page and the @nav slot's page).
    fun segmentPart(name: String) = Flight.parse(FlightDataBytes(File(fixtures, "segments/$name.flight").readBytes()), null, varyParams = true)
    val segPage = segmentPart("test-page"); val segNav = segmentPart("test-nav")
    fun holes(p: NNRoutePayload) = nodes(p.tree) { it is NNNode.Pending && it.chunk.startsWith("slot:") }.size
    check(holes(segPage) == 1 && "Static in nav" !in texts(segPage.tree) && "Static in nav" in texts(segNav.tree)) { "segments: each part leaves the other slot out" }
    val testKeys = listOf("/test/__PAGE__", "/test/@nav/__PAGE__")
    val composedRoute = Flight.compose(listOf(segPage, segNav), testKeys)
    check(composedRoute != null && holes(composedRoute) == 0 && listOf("Static in layout", "Static in page", "Static in nav", "Loading... [Dynamic in nav]").all { it in texts(composedRoute.tree) }) {
        "segments: the composed route has both slots (${composedRoute?.let { texts(it.tree) }})" }
    check(composedRoute?.isComplete == false && composedRoute.head == segPage.head && composedRoute.varyParams == segPage.varyParams.orEmpty() + segNav.varyParams.orEmpty()) {
        "segments: the composed route's flags and head" }
    check(Flight.compose(listOf(segNav, segPage), testKeys.reversed())?.let { texts(it.tree) } == composedRoute?.let { texts(it.tree) }) { "segments: the parts' order does not matter" }
    check(Flight.compose(listOf(segPage), testKeys.take(1))?.tree == segPage.tree) { "segments: one part is itself" }
    // segment-cache/vary-params' /aaa: an implicit root (the root layout is app/[rootParam]/layout), a response per segment,
    // the head apart (iOS twin)
    val rootParts = listOf("root-param-index", "root-param-layout", "root-param-page", "root-param-head").map(::segmentPart)
    val rootRoute = Flight.compose(rootParts, listOf("/_index", "/\$d\$rootParam", "/\$d\$rootParam/__PAGE__", "/\$d\$rootParam/__PAGE__/_head"))
    check(rootRoute != null && holes(rootRoute) == 0 && "Root param page content - param: aaa" in texts(rootRoute.tree) && rootRoute.head.isNotEmpty() &&
        rootParts[3].tree.isEmpty() && rootParts[3].head.isNotEmpty()) {
        "segments: an implicit root, a segment per key and the head apart (${rootRoute?.let { texts(it.tree) }})" }
    // Next 16.5's navigation answer (proxy-prefix-rewrite-prefetch-loop's launch at /one/two): no vary params in its main
    // payload; the runtime prefetch it embeds (`p`, `#` first) has them, its App Shell before `a[0]` counted after the
    // marker (NNPrefetch.learn; with the marker kept the cut ends inside a row). iOS twin.
    val shellAnswer = segmentPart("shell-in-p")
    val shellBytes = shellAnswer.runtimePrefetchPayload ?: ByteArray(0)
    val shellPayload = try { Flight.parse(FlightDataBytes(shellBytes), null, varyParams = true) } catch (e: Exception) { null }
    val shellEnd165 = shellPayload?.shellBoundary ?: 0
    fun parses(b: ByteArray) = try { Flight.parse(FlightDataBytes(b), null); true } catch (e: Exception) { false }
    check(shellAnswer.shellVaryParams == null && shellAnswer.runtimePrefetch?.firstOrNull() == '#'.code.toByte() && shellBytes.firstOrNull() != '#'.code.toByte() &&
        shellPayload?.shellVaryParams != null && shellEnd165 > 0 && shellEnd165 < shellBytes.size &&
        parses(shellBytes.copyOf(shellEnd165)) && !parses(shellAnswer.runtimePrefetch!!.copyOf(shellEnd165))) {
        "16.5: the App Shell from `p` without its marker (vary params ${shellPayload?.shellVaryParams}, $shellEnd165 of ${shellBytes.size} bytes)" }
    // Two parallel slots with a page key each at the same slot and depth (children@4): Next 16.4.3's six responses for
    // the sc2 skeptic's /dash/sub; each page in its own slot's layout in any order of the parts (iOS twin)
    val dashKeys = listOf("/dash", "/dash/sub/__PAGE__", "/dash/@left/!KF9fU0xPVF9fKQ/sub", "/dash/@left/!KF9fU0xPVF9fKQ/sub/__PAGE__",
        "/dash/@right/!KF9fU0xPVF9fKQ/sub", "/dash/@right/!KF9fU0xPVF9fKQ/sub/__PAGE__")
    val dashParts = listOf("layout", "center", "left-layout", "left-page", "right-layout", "right-page").map { segmentPart("dash-$it") }
    val markers = listOf("right layout", "right page", "center page", "left layout", "left page")
    fun dashMarkers(p: NNRoutePayload?): List<String> { // (the layouts carry filler text: the marker texts in the order drawn)
        val all = p?.let { texts(it.tree) } ?: ""
        return markers.filter { it in all }.sortedBy { all.indexOf(it) }
    }
    // segment-cache/vary-params' /instant-loading/electronics/phone: [itemId]'s loading.tsx stays around the page another
    // part fills (app-router-conformance-19, iOS twin)
    val loadingKeys = listOf("/_index", "/!KG1haW4p", "/!KG1haW4p/instant-loading", "/!KG1haW4p/instant-loading/\$d\$category",
        "/!KG1haW4p/instant-loading/\$d\$category/\$d\$itemId", "/!KG1haW4p/instant-loading/\$d\$category/\$d\$itemId/__PAGE__")
    val loadingParts = listOf("index", "main", "section", "category", "item", "page").map { segmentPart("instant-loading-$it") }
    fun pageUnderLoading(p: NNRoutePayload?) = p != null && nodes(p.tree) { n ->
        val loading = ((n as? NNNode.Element)?.takeIf { it.tag == "nn-segment" && it.props["segment"]?.string == "__PAGE__" }?.children?.singleOrNull() as? NNNode.Suspense)
        loading != null && texts(loading.fallback) == "Loading item..." && loading.children.isNotEmpty()
    }.size == 1
    for (order in listOf((0..5).toList(), listOf(5, 4, 3, 2, 1, 0))) {
        val composed = Flight.compose(order.map { loadingParts[it] }, order.map { loadingKeys[it] })
        check(composed != null && holes(composed) == 0 && pageUnderLoading(composed)) { "segments: a layout's loading state stays around the page another part fills, parts $order" }
    }
    // Halo's /presentations/photo/2 from /presentations: sibling keys under (tabs) that both carry the presentations
    // layout fill each other's slots (the @modal interception was a hole; iOS twin)
    val modalKeys = listOf("/!KHRhYnMp", "/!KHRhYnMp/presentations/__DEFAULT__", "/!KHRhYnMp/presentations/@modal/!KF9fU0xPVF9fKQ/!KC4pcGhvdG8/\$d\$id/__PAGE__")
    val modalParts = listOf("layout", "default", "photo").map { segmentPart("modal-tabs-$it") }
    fun segmentsNamed(p: NNRoutePayload?, name: String, slot: String? = null) = p?.let { nodes(it.tree) { n ->
        n is NNNode.Element && n.tag == "nn-segment" && n.props["segment"]?.string == name && (slot == null || n.props["slot"]?.string == slot) }.size } ?: -1
    for (order in listOf(listOf(0, 1, 2), listOf(0, 2, 1), listOf(2, 1, 0))) {
        val composed = Flight.compose(order.map { modalParts[it] }, order.map { modalKeys[it] })
        check(composed != null && holes(composed) == 0 && segmentsNamed(composed, "(__SLOT__)", "modal") == 1 && segmentsNamed(composed, "(.)photo") == 1 &&
            segmentsNamed(composed, "__DEFAULT__", "children") == 1) { "segments: sibling keys that share a layout fill each other's slots, parts $order" }
    }
    for (order in listOf((0..5).toList(), listOf(0, 4, 5, 2, 3, 1), listOf(5, 3, 1, 0, 4, 2))) {
        val dash = Flight.compose(order.map { dashParts[it] }, order.map { dashKeys[it] })
        check(dash != null && holes(dash) == 0 && dashMarkers(dash) == markers) { "segments: parallel slots each get their own page, parts $order (${dashMarkers(dash)})" }
    }

    val failedSlot = payload("""
1:I[1,[],"HTTPAccessFallbackBoundary"]
2:E{"digest":"NEXT_HTTP_ERROR_FALLBACK;404"}
0:{"c":["",""],"S":true,"t":{"t":{"s":"","d":{"r":["$","${'$'}L1",null,{"children":[["$","title",null,{"children":"Rejected"}],"${'$'}L2"],"notFound":[["$","title",null,{"children":"Unavailable"}],["$","p",null,{"children":"lost"}]]}]}},"h":{"r":["$","title",null,{"children":"Route"}]}},"b":"t"}
""".trimIndent() + "\n")
    check(failedSlot.head.filter { it.node.tag == "title" }.map { it.text } == listOf("Unavailable", "Route") &&
        failedSlot.metadata.title == "Unavailable") { "root HTTP fallback head: ${headSummary(failedSlot)}" }
    val headSample = """
1:"${'$'}Sreact.fragment"
2:I[1,[],"ViewportBoundary"]
3:I[1,[],"MetadataBoundary"]
4:"${'$'}Sreact.suspense"
0:{"c":["",""],"S":false,"t":{"t":{"s":"","d":{"r":["${'$'}","html",null,{"children":[["${'$'}","head",null,{"children":["${'$'}","meta",null,{"name":"csrf-token","content":"t"}]}],["${'$'}","body",null,{"children":[["${'$'}","title",null,{"children":["Hi ","there"]}],["${'$'}","style",null,{"dangerouslySetInnerHTML":{"__html":"p{color:red}"}}],["${'$'}","script",null,{"src":"/a.js","async":true}],["${'$'}","script",null,{"src":"/a.js","async":true}],["${'$'}","link",null,{"rel":"canonical","href":"/x","crossOrigin":"use-credentials"}],["${'$'}","p",null,{"children":"x"}]]}]]}]}},"h":{"r":["${'$'}","${'$'}1","h",{"children":[["${'$'}","${'$'}L2",null,{"children":[["${'$'}","meta","0",{"charSet":"utf-8"}]]}],["${'$'}","${'$'}L3",null,{"children":["${'$'}","div",null,{"hidden":true,"children":["${'$'}","${'$'}4",null,{"name":"Next.Metadata","children":[["${'$'}","title","0",{"children":"Route"}],["${'$'}","meta","1",{"name":"description","content":"d","httpEquiv":"${'$'}undefined"}]]}]}]}]]}]}},"b":"t"}
""".trimStart('\n')
    check(headSummary(payload(headSample)) == "meta#-1 charset=utf-8|;title@body#-1|Route;meta@body#-1 content=d,name=description|;meta#0 content=t,name=csrf-token|;title#0|Hi there;style@body#0|p{color:red};script#0 async=,src=/a.js|;link#0 crossorigin=use-credentials,href=/x,rel=canonical|") { "head items, streamed metadata: ${headSummary(payload(headSample))}" }
    val headStatic = headSample.replace("\"S\":false", "\"S\":true")
    check(headSummary(payload(headStatic)) == "meta#-1 charset=utf-8|;title#-1|Route;meta#-1 content=d,name=description|;meta#0 content=t,name=csrf-token|;title#0|Hi there;style@body#0|p{color:red};script#0 async=,src=/a.js|;link#0 crossorigin=use-credentials,href=/x,rel=canonical|") { "head items, prerendered metadata: ${headSummary(payload(headStatic))}" }
    check(!treeJSON(payload(headSample)).contains("\"tag\":\"head\"") && payload(headSample).metadata.title == "Hi there") {
        "the layout's <head> is no element of the tree; metadata keeps the last title"
    }
    // inline-scripts-and-roots fix: a page without islands starts JS only for scripts its document runs (iOS's twin): an
    // inline classic one (the docs' theme script, a JavaScript type), not JSON-LD, a module, a src or an empty one
    val runsSample = """0:{"c":["",""],"S":true,"t":{"t":{"s":"","d":{"r":["${'$'}","html",null,{"children":[["${'$'}","head",null,{"children":[["${'$'}","script",null,{"type":"application/ld+json","dangerouslySetInnerHTML":{"__html":"{}"}}],["${'$'}","script",null,{"src":"/a.js","async":true}],["${'$'}","script",null,{"type":"module","dangerouslySetInnerHTML":{"__html":"m()"}}],["${'$'}","script",null,{"dangerouslySetInnerHTML":{"__html":" "}}],SLOT]}],["${'$'}","body",null,{"children":["${'$'}","p",null,{"children":"x"}]}]]}]}}},"b":"t"}""" + "\n"
    fun runs(slot: String) = NNHeadItem.runsScripts(payload(runsSample.replace("SLOT", slot)).head)
    check(!runs("""["$","meta",null,{"name":"x","content":"y"}]""")) { "JSON-LD, a src, a module, a blank script: JS does not start for them" }
    check(runs("""["$","script",null,{"dangerouslySetInnerHTML":{"__html":"t()"}}]""") && runs("""["$","script",null,{"type":"text/JavaScript","dangerouslySetInnerHTML":{"__html":"t()"}}]""")) {
        "an inline classic script (no type, a JavaScript type) starts JS on a page without islands"
    }
    run {
        val digest = "a".repeat(40)
        fun click(id: String, tag: String = "ServerAction") =
            NNServerReference.from(NNValue.Tagged(tag, id))?.clickRequest
        check(click("00$digest") == """{"id":"00$digest","body":"[]"}""") { "zero-argument action" }
        for (id in listOf("40$digest", "01$digest", "80$digest", "00", "00" + digest.uppercase())) {
            check(click(id) == null) { "unsupported click reference" }
        }
        check(click("00$digest\n[1]", "BoundServerAction") == null) { "bound click" }
    }
    // React dedupes only its resources (react-dom getResource / preload), each by URL; other links sharing a URL are each
    // kept (ios/Tests/Flight/main.swift's twin).
    val sharedURLs = payload(root("""["${'$'}","div",null,{"children":[["${'$'}","link","a",{"rel":"icon","href":"/i.png"}],["${'$'}","link","b",{"rel":"apple-touch-icon","href":"/i.png"}],["${'$'}","link","c",{"rel":"canonical","href":"/en"}],["${'$'}","link","d",{"rel":"alternate","hrefLang":"en","href":"/en"}],["${'$'}","link","e",{"rel":"stylesheet","href":"/s.css","precedence":"next"}],["${'$'}","link","f",{"rel":"stylesheet","href":"/s.css","precedence":"next"}],["${'$'}","link","g",{"rel":"stylesheet","href":"/p.css"}],["${'$'}","link","h",{"rel":"stylesheet","href":"/p.css"}],["${'$'}","style","i",{"href":"c1","precedence":"next","children":"p{}"}],["${'$'}","style","j",{"href":"c1","precedence":"next","children":"p{}"}]]}]"""))
    check(headSummary(sharedURLs) == "link#0 href=/i.png,rel=icon|;link#0 href=/i.png,rel=apple-touch-icon|;link#0 href=/en,rel=canonical|;link#0 href=/en,hreflang=en,rel=alternate|;link#0 data-precedence=next,href=/s.css,rel=stylesheet|;link@body#0 href=/p.css,rel=stylesheet|;link@body#0 href=/p.css,rel=stylesheet|;style#0 data-href=c1,data-precedence=next|p{}") {
        "head items, only React's resources deduped by URL: ${headSummary(sharedURLs)}"
    }
    run {
        val second = NNHeadItem(NNNode.Element("style", null, mapOf("data-href" to NNValue.Str("c2"), "data-precedence" to NNValue.Str("next")),
            listOf(NNNode.Text("h2{}"))), false, 1)
        val resources = listOf(sharedURLs.head[7], second, sharedURLs.head[7], NNHeadItem.robotsNoindex)
        val visible = NNHeadItem.forDocument(resources)
        check(visible.size == 2 && visible[0].text == "p{}h2{}" && visible[0].node.props["data-href"]?.string == "c1 c2") {
            "style resources share a precedence in source order without repeating a URL"
        }
        check(NNHeadItem.forDocument(NNHeadItem.merge(resources, emptyList(), 1)).first().text == "p{}") {
            "a segment swap can remove one sheet in a group"
        }
    }
    // as Chrome's DOM has them (react-dom stylesheetPropsFromRawProps): `precedence` as `data-precedence`, after the rest;
    // a <style> resource's href as `data-href` (outerHTML, `link[data-precedence]` queries)
    check(sharedURLs.head[4].node.props.keys.toList() == listOf("rel", "href", "data-precedence") &&
        sharedURLs.head[7].node.props.keys.toList() == listOf("data-href", "data-precedence")) { "resource attributes' names and order: ${sharedURLs.head.map { it.node.props.keys }}" }

    // next/script (next-script-strategies; ios/Tests/Flight/main.swift's twin, the same payload and expected summaries):
    // afterInteractive / lazyOnload scripts are islands with their inline code as `children` text, a <head> one first in
    // <body>; beforeInteractive / worker stay builtin; the inert elements as before, `stylesheets` as head links.
    val scriptMap = NNModuleMap.json("""{"9":{"path":"[project]/node_modules/next/dist/client/script.js","builtin":"next/script","internal":null}}""".toByteArray())
    val scripts = payload("9:I[9,[],\"default\"]\n" + """0:{"c":["",""],"S":true,"t":{"t":{"s":"","d":{"r":["${'$'}","html",null,{"children":[["${'$'}","head",null,{"children":["${'$'}","${'$'}L9",null,{"src":"/p.js","data-domain":"x.com"}]}],["${'$'}","body",null,{"children":[["${'$'}","p",null,{"children":"x"}],["${'$'}","${'$'}L9",null,{"id":"i","children":"run()"}],["${'$'}","${'$'}L9",null,{"id":"z","strategy":"lazyOnload","dangerouslySetInnerHTML":{"__html":"lazy()"}}],["${'$'}","${'$'}L9",null,{"id":"b","strategy":"beforeInteractive","children":"early()"}],["${'$'}","${'$'}L9",null,{"src":"/w.js","strategy":"worker"}],["${'$'}","${'$'}L9",null,{"src":"/s.js","stylesheets":["/s.css"]}]]}]]}]}}},"b":"t"}""" + "\n", scriptMap)
    check(NNHeadItem.runsScripts(scripts.head) && !NNHeadItem.runsScripts(scripts.head.filter { it.text != "early()" })) {
        "next/script: a beforeInteractive script starts JS, afterInteractive / lazyOnload ones (islands) do not"
    }
    fun scriptSummary(n: NNNode): String = when (n) {
        is NNNode.Client -> (n.ref.builtin ?: "island") + "(" + n.props.keys.filter { !it.startsWith("$") }.sorted().joinToString(",") { k ->
            val v = n.props[k]; "$k=" + when (v) { is NNValue.Str -> v.value; is NNValue.Obj -> "{}"; else -> "?" }
        } + ")" + (if (n.children.isEmpty()) "" else "+${n.children.size}")
        is NNNode.Element -> n.tag
        else -> "?"
    }
    val scriptBody = nodes(scripts.tree) { it is NNNode.Element && it.tag == "body" }.firstOrNull() as? NNNode.Element
    check(scriptBody?.children?.joinToString(" ") { scriptSummary(it) } == "island(data-domain=x.com,src=/p.js) p island(children=run(),id=i) island(dangerouslySetInnerHTML={},id=z,strategy=lazyOnload) next/script(id=b,strategy=beforeInteractive)+1 next/script(src=/w.js,strategy=worker) island(src=/s.js,stylesheets=?)") { "next/script islands: ${scriptBody?.children?.map { scriptSummary(it) }}" }
    check(headSummary(scripts) == "link#0 as=script,href=/p.js,rel=preload|;script@body#0 data-domain=x.com,data-nscript=afterInteractive,src=/p.js|;script@body#0 data-nscript=afterInteractive,id=i|run();script@body#0 data-nscript=lazyOnload,id=z|lazy();script#0 data-nscript=beforeInteractive,id=b|early();link#0 as=script,href=/s.js,rel=preload|;link#0 data-precedence=default,href=/s.css,rel=stylesheet|;script@body#0 data-nscript=afterInteractive,src=/s.js|") { "next/script's inert elements: ${headSummary(scripts)}" }

    // Next's viewport export (SPEC §10.5): viewport-fit in the viewport meta, theme-color per color scheme by its media.
    val themed = payload(root("""["$","div",null,{"children":[["$","meta","0",{"name":"viewport","content":"width=device-width, initial-scale=1, viewport-fit=cover"}],""" +
        """["$","meta","1",{"name":"theme-color","media":"(prefers-color-scheme: light)","content":"#fff"}],""" +
        """["$","meta","2",{"name":"theme-color","media":"(prefers-color-scheme: dark)","content":"#0a0a0a"}],["$","meta","3",{"name":"theme-color","content":"red"}]]}]"""))
    check(themed.metadata.viewport == "width=device-width, initial-scale=1, viewport-fit=cover" &&
        themed.metadata.other == mapOf("theme-color (prefers-color-scheme: light)" to "#fff", "theme-color (prefers-color-scheme: dark)" to "#0a0a0a", "theme-color" to "red")) {
        "viewport export metas: ${themed.metadata.viewport} ${themed.metadata.other}"
    }

    // Root failures: parse throws, snapshot degrades to an empty payload.
    fun rootError(text: String): FlightPayloadError? = try {
        Flight.parse(text.toByteArray(), null)
        null
    } catch (e: FlightPayloadError) {
        e
    }
    check(rootError("") == FlightPayloadError.MissingRoot && rootError("1:\"x\"\n") == FlightPayloadError.MissingRoot) { "missing root" }
    check(rootError("0:E{\"digest\":\"d\",\"message\":\"boom\"}\n") == FlightPayloadError.InvalidRoot("boom")) { "error row as root" }
    check(rootError("0:[1]\n") == FlightPayloadError.InvalidRoot("row 0 is not an object") && rootError("0:{\n") != null) { "non-object root" }
    val early = FlightStreamParser(null)
    early.feed("1:\"\$Sreact.fragment\"\n0:{\"f\"".toByteArray())
    check(early.snapshot().tree.isEmpty() && early.snapshot().kind == NNRoutePayload.Kind.UNKNOWN && !early.snapshot().isComplete) { "snapshot before row 0" }

    // A response cut short (flight-resilience; iOS ios/Tests/Flight): bytes that stop inside a row were cut. The cut row is
    // never parsed, whole parses throw Truncated, snapshots show the whole rows; a cut exactly between rows is whole.
    fun endsInsideRow(bytes: ByteArray): Boolean = FlightTokenizer().also { t -> t.feed(bytes) {} }.isCut
    val cutBase = File(fixtures, "error-boundary.rsc").readBytes()
    val cutRows = cutBase.indices.filter { cutBase[it] == 0x0A.toByte() }
    check(cutRows.size > 4 && runCatching { Flight.parse(cutBase, null) }.isSuccess && !endsInsideRow(cutBase)) { "a whole capture is whole" }
    val cutWrong = ArrayList<Int>()
    for (n in listOf(cutBase.size - 1, cutRows[2] + 1 + 3, cutRows[cutRows.size - 2] - 5, cutRows[1])) {
        val prefix = cutBase.copyOf(n)
        if (rootError(String(prefix, Charsets.UTF_8)) != FlightPayloadError.Truncated || !endsInsideRow(prefix)) cutWrong.add(n)
        val parser = FlightStreamParser(null)
        parser.feed(prefix)
        parser.finish()
        if (!parser.isTruncated || nodes(parser.snapshot().tree) { it is NNNode.Error && it.message?.contains("malformed") == true }.isNotEmpty()) cutWrong.add(-n)
    }
    check(cutWrong.isEmpty()) { "cut payloads are truncated, never rendered: $cutWrong" }
    check(runCatching { Flight.parse(cutBase.copyOf(cutRows[cutRows.size - 2] + 1), null) }.isSuccess) { "a cut between rows parses" }
    // ... as a live response (Flight.parseResponse), a cut between rows before rows its tree references is truncated
    // (React: "Connection closed."), unless the response says it is partial (`~`, Next's holes).
    fun liveError(bytes: ByteArray): Exception? = try { Flight.parseResponse(bytes, null); null } catch (e: Exception) { e }
    val liveCuts = cutRows.dropLast(1).filter { runCatching { Flight.parse(cutBase.copyOf(it + 1), null) }.isSuccess && liveError(cutBase.copyOf(it + 1)) === FlightPayloadError.Truncated }
    check(liveError(cutBase) == null && liveCuts.isNotEmpty() &&
        liveCuts.all { liveError(byteArrayOf('~'.code.toByte()) + cutBase.copyOf(it + 1)) == null }) { "live responses cut between rows: ${liveCuts.size} of ${cutRows.size}" }
    // Every whole navigation response of the capture set (next start / next dev: dev's debug rows never come in the
    // response) is no cut one. Prefetch responses (segments, runtime shells: holes by design) are not parsed as live ones.
    val liveWrong = listOf("start", "dev").flatMap { dir ->
        (File(capturesDir, dir).list()?.sorted() ?: emptyList()).filter { it.endsWith(".rsc") && !it.contains("truncated") && !it.contains(".segment") && !it.contains(".runtime-") }
            .mapNotNull { f -> liveError(File(capturesDir, "$dir/$f").readBytes())?.let { "$dir/$f: $it" } }
    }
    check(liveWrong.isEmpty()) { "whole live responses are not cut: $liveWrong" }
    // ... and every cut between rows that leaves out a row row 0 reaches through the rows received is truncated, also a
    // row only React reads: the metadata outlet's `$@` promise under a dropped OutletBoundary, row 0's `a` / `l` / `u`
    // router promises (flight-dev-leftovers; iOS ios/Tests/Flight). Prod rows carry no debug references.
    val refPattern = Regex("\"\\$([L@QWKBhFiRrXx]?)([0-9a-f]+)")
    fun missesReachableRow(rows: List<Pair<Long, String>>): Boolean {
        val present = HashMap<Long, String>()
        for ((id, body) in rows) present.putIfAbsent(id, body)
        val seen = hashSetOf(0L)
        val stack = arrayListOf(0L)
        while (stack.isNotEmpty()) {
            val body = present[stack.removeAt(stack.size - 1)] ?: return true
            for (m in refPattern.findAll(body)) {
                val ref = m.groupValues[2].toLong(16)
                if (seen.add(ref)) stack.add(ref)
            }
        }
        return false
    }
    val liveFiles = (File(capturesDir, "start").list()?.toList() ?: emptyList())
        .filter { it.endsWith(".rsc") && !it.contains("truncated") && !it.contains(".segment") && !it.contains(".runtime-") && !it.contains(".tree") }
        .map { File(capturesDir, "start/$it") } +
        listOf("error-boundary", "list", "list-island", "list-refs", "nested-refs", "router", "transport").map { File(fixtures, "$it.rsc") }
    var reachableCuts = 0
    val unreached = ArrayList<String>()
    for (file in liveFiles.sortedBy { it.path }) {
        val bytes = file.readBytes()
        val rows = ArrayList<Triple<Long, String, Int>>() // hint rows (`:HL…`, no id) are left out: not row 0
        FlightTokenizer().feed(bytes) { r -> rows.add(Triple(if (r.tag == 0 || r.id != 0L) r.id else -1L, if (r.tag == 0) r.body.decodeUTF8() else "", r.offset + r.body.count)) }
        for (k in 1 until rows.size) {
            if (rows.subList(0, k).none { it.first == 0L }) continue
            var end = rows[k - 1].third
            if (end < bytes.size && bytes[end] == 0x0A.toByte()) end += 1
            if (!missesReachableRow(rows.subList(0, k).map { it.first to it.second })) continue
            reachableCuts += 1
            if (liveError(bytes.copyOf(end)) !== FlightPayloadError.Truncated) unreached.add("${file.name} after row $k")
        }
    }
    check(reachableCuts > 0 && unreached.isEmpty()) { "cuts before rows row 0 reaches are truncated ($reachableCuts): ${unreached.take(8)}" }
    check(liveError(ByteArray(0)) === FlightPayloadError.Truncated && liveError("1:\"x\"\n".toByteArray()) === FlightPayloadError.Truncated) { "a live response without row 0 was cut" }
    check(rootError("0:{}\n1:T5,hello") == null && rootError("0:{}\n1:T5,hel") == FlightPayloadError.Truncated && rootError("0:{}\n1:T5") == FlightPayloadError.Truncated &&
        !endsInsideRow("0:{}\n1:T5,hello".toByteArray()) && !endsInsideRow(ByteArray(0))) { "length-prefixed rows: whole and cut" }

    // Routing (demo app, next dev): error.tsx catches the page's error; a route's loading state; segment depths.
    val failed = Flight.parse(File(fixtures, "error-boundary.rsc").readBytes(), null)
    val boundaries = nodes(failed.tree) { it is NNNode.Client && it.ref.modulePath == "[project]/app/blog/error.tsx" }
    val boundary = boundaries.firstOrNull() as? NNNode.Client
    val caught = boundary?.let { FlightTreeBuilder.caughtError(it.props, it.children) }
    if (boundary != null && caught != null) {
        check(caught.first == "321434880" && caught.second == "The error demo fails on every other request.") { "error.tsx gets the error: $caught" }
        check(boundary.props["\$nnDepth"] == NNValue.Number(1.0)) { "the boundary renders in blog's segment: ${boundary.props["\$nnDepth"]}" }
    } else {
        check(false) { "error.tsx renders for the page's error: $boundaries" }
    }
    // generateMetadata's notFound() / redirect() (next-errors-redirects; Next 16.4 metadata-streaming fixture, next start): they
    // reject the metadata outlet's `$@` promise inside the dropped OutletBoundary, which throws them in the page
    val metaNotFound = Flight.parse(File(fixtures, "metadata-not-found.rsc").readBytes(), null)
    check(texts(metaNotFound.tree).contains("Custom Not Found") && !texts(metaNotFound.tree).contains("notfound page")) {
        "generateMetadata's notFound() shows the segment's not-found.tsx: ${texts(metaNotFound.tree)}" }
    val metaRedirect = Flight.parse(File(fixtures, "metadata-redirect.rsc").readBytes(), null)
    val metaRedirects = nodes(metaRedirect.tree) { it is NNNode.Redirect && it.url == "/" }
    check(metaRedirects.size == 1 && !texts(metaRedirect.tree).contains("redirect page")) { "generateMetadata's redirect() redirects: ${texts(metaRedirect.tree)}" }
    // router-details: a redirect URL with `;` in its query (navigation fixture's /redirect/semicolon → `/?a=b;c`) is whole,
    // as Next's getURLFromRedirectError reads it (the digest's fields between the type and the status)
    val semi = File(fixtures, "metadata-redirect.rsc").readText().replace("NEXT_REDIRECT;replace;/;307;", "NEXT_REDIRECT;push;/?a=b;c;308;")
    val semiRedirects = nodes(Flight.parse(semi.toByteArray(), null).tree) { it is NNNode.Redirect && it.url == "/?a=b;c" && it.mode == "push" && it.status == 308 }
    check(semiRedirects.size == 1) { "a redirect URL keeps its `;`" }
    // the redirect a page's answer holds, as the renderer finds it: nothing of that answer renders (NNNavigator.follows;
    // iOS NNRouter.redirect(in:), router-replace-page-transition)
    check(NNNode.redirect(metaRedirect.tree)?.url == "/" && NNNode.redirect(metaNotFound.tree) == null) { "NNNode.redirect: ${NNNode.redirect(metaRedirect.tree)}" }
    // An answer from a segment down (a link to the URL shown or to the page right below; app-router-conformance-20
    // skeptic) lacks the LayoutRouter above its page: redirect(), notFound() and a thrown error stay error nodes, and the
    // navigator asks for the whole route instead (NNNavigator.refresh); a whole route's redirect is handled (iOS main.swift)
    val pageRedirect = listOf(NNNode.Element("div", null, emptyMap(), listOf(NNNode.Error("5", "NEXT_REDIRECT;replace;/other;307;", null))))
    val pageThrew = listOf(NNNode.Suspense(emptyList(), listOf(NNNode.Element("p", null, emptyMap(), listOf(NNNode.Error("6", "2602536890", null))))))
    check(FlightTreeBuilder.unhandledError(pageRedirect) && FlightTreeBuilder.unhandledError(pageThrew) &&
        !FlightTreeBuilder.unhandledError(listOf(NNNode.Element("p", null, emptyMap(), listOf(NNNode.Text("ok"))))) &&
        !FlightTreeBuilder.unhandledError(metaRedirect.tree)) { "a page-only answer's redirect / error needs the whole route" }
    // A root layout that throws (Next 16.4 global-error/layout-error fixture, next start): the app's global-error.js (a
    // module map entry; the payload never names it) renders with the error
    val globalErrorMap = NNModuleMap.paths(mapOf("89354" to "[project]/x/app/global-error.js", "1" to "[project]/x/node_modules/y/app/global-error.js"))
    val rootFailed = Flight.parse(File(fixtures, "global-error-layout.rsc").readBytes(), globalErrorMap)
    val rootClient = rootFailed.tree.singleOrNull() as? NNNode.Client
    check(rootClient != null && rootClient.ref.modulePath == "[project]/x/app/global-error.js" &&
        FlightTreeBuilder.caughtError(rootClient.props, rootClient.children)?.first == "3526107032") { "a throwing root layout renders global-error.js: ${rootFailed.tree}" }
    val rootFailedPlain = Flight.parse(File(fixtures, "global-error-layout.rsc").readBytes(), null).tree
    check(nodes(rootFailedPlain) { it is NNNode.Client }.isEmpty()) { "without global-error.js the error stays in place: $rootFailedPlain" }
    // A client component prop that references a server error row (Next 16.4.3's taint fixture): the element is that error,
    // which the page's error.tsx renders in its place (next-conformance-4; ios/Tests/Flight/main.swift)
    val tainted = Flight.parse(File(fixtures, "taint-prop.rsc").readBytes(), null).tree
    check(nodes(tainted) { it is NNNode.Client && it.props["config"] != null }.isEmpty() &&
        nodes(tainted) { it is NNNode.Error && it.digest == "2602536890" }.isNotEmpty()) { "a prop referencing a server error row: the element is that error: $tainted" }
    // A lazy element prop (`$L14`) that references an error row does not error the element: React's client throws only
    // where it is rendered; the prop holds the error node (next-conformance-4 fix; ios/Tests/Flight/main.swift)
    val lazyErr = Flight.parse(File(fixtures, "lazy-prop.rsc").readBytes(), null).tree
    val lazyClient = nodes(lazyErr) { it is NNNode.Client && it.props["label"] == NNValue.Str("ok") }.firstOrNull() as? NNNode.Client
    val panel = (lazyClient?.props?.get("panel") as? NNValue.Nodes)?.nodes.orEmpty()
    check(panel.size == 1 && (panel[0] as? NNNode.Error)?.digest == "2602536890") { "a lazy prop referencing a server error row keeps the element: $lazyErr" }
    // A 'use client' root layout with parallel slots (parallel-routes-use-selected-layout-segment, /reset/withMobile): `auth`
    // and `nav` are its props, rendered as its server children (next-conformance-4)
    val clientSlots = Flight.parse(File(fixtures, "client-layout-slots.rsc").readBytes(), null).tree
    val slotLayout = nodes(clientSlots) { it is NNNode.Client && it.props["\$nnDepth"] == NNValue.Number(0.0) && it.props["auth"] != null }.firstOrNull() as? NNNode.Client
    val auth = (slotLayout?.props?.get("auth") as? NNValue.Nodes)?.nodes.orEmpty()
    val nav = (slotLayout?.props?.get("nav") as? NNValue.Nodes)?.nodes.orEmpty()
    check(texts(auth).contains("/app/@auth/reset/withMobile/page.tsx") && texts(nav).contains("/app/@nav/default.tsx") &&
        nodes(auth) { it is NNNode.Element && it.tag == "nn-segment" && it.props["slot"] == NNValue.Str("auth") }.isNotEmpty()) {
        "the client layout's auth / nav slots: ${texts(auth)} | ${texts(nav)}"
    }
    val post = File(fixtures, "loading-state.rsc").readBytes()
    val loadingState = Flight.parseLoadingState(post, null, 2)
    check(texts(loadingState.tree).contains("Loading post…") && !texts(loadingState.tree).contains("First steps") && !loadingState.isComplete) {
        "segments below [slug] pending: its loading.tsx shows: ${texts(loadingState.tree)}"
    }
    check(Flight.parseLoadingState(post, null, 3) == Flight.parse(post, null)) { "a cut below the page changes nothing" }
    val routeInfo = nodes(Flight.parse(post, null).tree) { it is NNNode.Client && it.ref.modulePath == "[project]/app/components/route-info.tsx" }
    check(routeInfo.size == 1 && (routeInfo[0] as NNNode.Client).props["\$nnDepth"] == NNValue.Number(3.0)) {
        "an island in the page has the page's depth (root 0, blog 1, [slug] 2, page 3)"
    }

    // Object key order (ios/Tests/Flight/main.swift): JS's order, as JSON.parse gives it.
    run {
        val order = Flight.parse(File(fixtures, "object-order.rsc").readBytes(), null)
        val island = (nodes(order.tree) { it is NNNode.Client }.single() as NNNode.Client).props
        val data = (island["data"] as? NNValue.Obj)?.members
        check(island.keys.toList() == listOf("data", "inline", "\$nnDepth") && data?.keys?.toList() == listOf("0", "2", "10", "4294967294", "zeta", "alpha", "beta", "4294967295", "01", "gamma", "delta", "-1", "1.5", "omega")) {
            "object-order.rsc: data's keys in JS order: ${island.keys} ${data?.keys}"
        }
        check((data?.get("alpha") as? NNValue.Obj)?.members?.keys?.toList() == listOf("1", "2", "z", "a") && data?.get("gamma") == NNValue.Str("last")
            && (data?.get("beta") as? NNValue.Arr)?.items?.map { (it as NNValue.Obj).members.keys.toList() } == listOf(listOf("y", "x"), listOf("b", "a"))) {
            "object-order.rsc: nested objects, arrays of objects, a repeated key's last value"
        }
        check((island["inline"] as? NNValue.Obj)?.members?.keys?.toList() == listOf("0", "3", "m", "k", "j", "i", "h", "g")) { "object-order.rsc: inline object's keys in JS order" }
    }

    // Comparing lists must preserve the eager parse's omission of empty rows.
    run {
        var reads = 0
        fun rows(count: Int, value: (Int) -> String?) = NNLazyRows(IntArray(count), listOf(NNRowKey("li", ""))) { i ->
            reads++
            value(i)?.let { NNNode.Text(it) }
        }
        val a = rows(1000) { it.toString() }
        check(a == a && reads == 0) { "identity does not parse rows" }
        val b = rows(1000) { if (it == 0) "changed" else it.toString() }
        check(a != b && reads == 2) { "first row differs, equality parsed $reads rows" }
        val sparse = rows(4) { listOf(null, "a", null, "b")[it] }
        val dense = rows(2) { listOf("a", "b")[it] }
        check(sparse == dense && dense == sparse) { "empty rows compare like compacted nodes" }
        val prefix = rows(1) { "a" }
        check(prefix != sparse && sparse != prefix) { "a shared prefix is insufficient" }
    }

    // Long lists (fixtures from Next 16.4 `next build`): static rows stay unparsed, others are parsed now.
    fun list(tree: List<NNNode>): List<NNNode>? =
        (nodes(tree) { it is NNNode.Element && it.tag == "ul" }.firstOrNull() as? NNNode.Element)?.children
    val listData = File(fixtures, "list.rsc").readBytes()
    val lazyList = Flight.parse(listData, jsonMap)
    val eagerList = parse(listData, jsonMap, 7, true) // snapshots never leave rows unparsed
    val lazyRows = (list(lazyList.tree)?.firstOrNull() as? NNNode.LazyRows)?.rows
    val eager = list(eagerList.tree)
    if (lazyRows != null && eager != null) {
        check(lazyRows.count == 80 && eager.size == 80 && lazyRows.key(0) == NNRowKey("li", "flex gap-2 py-2") && lazyRows.key(79) == lazyRows.key(0)) {
            "80 lazy rows with their keys: ${lazyRows.count} ${lazyRows.key(0)}"
        }
        check(lazyRows.row(0) == eager[0] && lazyRows.row(41) == eager[41] && lazyRows.row(79) == eager[79] && lazyRows.nodes == eager) {
            "a lazy row is the node an eager parse gives (inline and outlined rows, next/link inside)"
        }
        check(lazyList.clientModules.map { it.id } == eagerList.clientModules.map { it.id }) { "client modules in the same order" }
    } else {
        check(false) { "list.rsc: the ul's rows stay lazy: ${list(lazyList.tree)?.size ?: -1} children" }
    }
    // A streamed response: rows split across fed chunks keep their place in the whole payload.
    val streamed = FlightStreamParser(jsonMap)
    var s = 0
    while (s < listData.size) { streamed.feed(listData.copyOfRange(s, minOf(s + 7, listData.size))); s += 7 }
    streamed.finish()
    val streamedRows = (list(streamed.finalPayload(FlightDataBytes(listData)).tree)?.firstOrNull() as? NNNode.LazyRows)?.rows
    if (streamedRows != null && eager != null) {
        check(streamedRows.nodes == eager) { "lazy rows of a payload fed in 7-byte chunks" }
    } else {
        check(false) { "list.rsc fed in chunks: rows stay lazy" }
    }
    check(list(Flight.parse(listData, null).tree)?.size == 80) { "without a module map next/link is an island: rows parsed" }
    val mixed = Flight.parse(File(fixtures, "list-island.rsc").readBytes(), jsonMap)
    check(list(mixed.tree)?.size == 70) { "a list with an island and a Suspense row is parsed now" }
    val outline = { rows: Int, row: String ->
        (0 until rows).joinToString("") { "${Integer.toHexString(it + 0x10)}:$row\n" } + root("""["$","ul",null,{"children":[""" +
            (0 until rows).joinToString(",") { "\"\$L${Integer.toHexString(it + 0x10)}\"" } + "]}]")
    }
    val isLazy = { text: String -> list(payload(text).tree)?.firstOrNull() is NNNode.LazyRows }
    check(isLazy(outline(64, """["$","li",null,{"children":"x"}]""")) && !isLazy(outline(63, """["$","li",null,{"children":"x"}]"""))) { "64 rows make a list" }
    check(!isLazy(outline(64, """["$","li",null,{"children":"${'$'}L9"}]"""))) { "a row referencing a missing row is parsed now" }
    check(!isLazy(outline(64, """["$","li",null,{"children":["$","title",null,{"children":"t"}]}]"""))) { "hoisted tags are parsed now" }
    for (tag in listOf("input", "select", "textarea", "option", "details")) {
        check(!isLazy(outline(64, """["$","li",null,{"children":["$","$tag",null,{}]}]"""))) {
            "stateful elements persist offscreen: $tag"
        }
    }
    check(isLazy(outline(64, """["$","li",null,{"children":"example <input>"}]"""))) { "plain text resembling a field stays lazy" }
    check(isLazy(outline(64, """["$","li",null,{"dangerouslySetInnerHTML":{"__html":"<span>copy</span>"}}]"""))) { "static HTML stays lazy" }
    check(!isLazy("1:\"<textarea></textarea>\"\n" + outline(64, """["$","li",null,{"dangerouslySetInnerHTML":{"__html":"$1"}}]"""))) {
        "a referenced HTML field needs an element"
    }
    check(!isLazy(outline(64, """["$","li",null,{"dangerouslySetInnerHTML":{"\u005f_html":"<select></select>"}}]"""))) {
        "do not skip an escaped HTML key"
    }
    // The JSON reader accepts these spellings and follows indirect types. An offscreen input must join its form.
    run {
        val chunks = "1:\"input\"\n2:[\"$\",\"input\",null,{}]\n"
        for (field in listOf("""["$", "input",null,{}]""", """["$","in\u0070ut",null,{}]""", "\"\\u00242\"", """["$","$1",null,{}]""")) {
            val row = """["$","li",null,{"children":$field}]"""
            check(!isLazy(chunks + outline(64, row))) { "outlined input kept offscreen: $field" }
            val rows = List(64) { row }.joinToString(",")
            check(!isLazy(chunks + root("""["$","ul",null,{"children":[$rows]}]"""))) { "inline input kept offscreen: $field" }
        }
    }
    check(isLazy("1:\"\$Sreact.fragment\"\n" + outline(64, """["$","li",null,{"children":["$","$1",null,{"children":"the \"east\" station"}]}]"""))) {
        "a shared fragment with quoted text stays lazy"
    }
    check(!isLazy(outline(64, """["$","li",null,{"action":"${'$'}h9","children":"x"}]"""))) { "server references are parsed now" }
    check(isLazy(outline(64, """["$","li",null,{"title":"\"${'$'}5 off\"","children":"${'$'}${'$'} \\\"${'$'}9\\\""}]"""))) {
        "a $ inside a string or a literal $$ string is not a reference"
    }

    // Long lists of plain data in a user client component's props stay JSON text (FlightTreeBuilder.JSON_LIST_MINIMUM;
    // fixtures/json-lists.rsc from make-json-lists.mjs), as in main.swift: which props became text, with and without a
    // module map, and what the text holds. Conformance compares what they read back as with the reference parser.
    val jsonListsData = File(fixtures, "json-lists.rsc").readBytes()
    fun clientProps(p: NNRoutePayload, export: String): Map<String, NNValue> =
        (nodes(p.tree) { it is NNNode.Client && it.ref.exportName == export }.firstOrNull() as? NNNode.Client)?.props ?: emptyMap()
    fun jsonTextKeys(props: Map<String, NNValue>): List<String> =
        props.filterValues { it is NNValue.Tagged && it.type == JSON_TYPE }.keys.sorted()
    fun valuesText(props: Map<String, NNValue>): String = FlightJSON.Obj(props.mapValues { it.value.flightJSON }).text // as parsed
    for (map in listOf(null, jsonMap)) {
        val p = Flight.parse(jsonListsData, map)
        val catalog = clientProps(p, "Catalog")
        check(jsonTextKeys(catalog) == listOf("empties", "ids", "matrix", "products")) {
            "json-lists.rsc (${if (map == null) "no map" else "map"}): text for 256+ plain items only: ${jsonTextKeys(catalog)} of ${catalog.keys.sorted()}"
        }
        check(listOf("few", "withDate", "withUndefined", "withNegZero", "withElement", "outlined", "short").all { (catalog[it] as? NNValue.Arr)?.items?.isNotEmpty() == true }) {
            "255 items, a date, undefined, -0, an element, an outlined list and a short list stay values"
        }
        val builtins = nodes(p.tree) { it is NNNode.Client && it.ref.builtin != null }
        check(builtins.size == 1 && jsonTextKeys((builtins[0] as NNNode.Client).props).isEmpty()) { "a built-in's long list stays values: ${builtins.size} built-ins" }
        val streamedCatalog = clientProps(parse(jsonListsData, map, 7, true), "Catalog")
        check(jsonTextKeys(streamedCatalog) == jsonTextKeys(catalog) && valuesText(streamedCatalog) == valuesText(catalog)) {
            "the same props from a payload fed in 7-byte chunks"
        }
    }
    // The reader keeps such a list as its text without building values (FlightJSONReader's plainListText), as in
    // main.swift: the row's own bytes, a list that is not plain data as values, a path into a list kept as text.
    run {
        fun catalogRow(list: String, other: String = ""): String =
            "2:I[\"[project]/app/catalog.tsx [app-client] (ecmascript)\",[\"/c.js\"],\"Catalog\"]\n" +
            "0:{\"f\":[[[\"\",{}],[[\"$\",\"${'$'}L2\",null,{\"list\":" + list + other + "}],{},null,false,null],null,false]],\"S\":false,\"b\":\"x\"}\n"
        val objects = "[" + (0 until 300).joinToString(",") { "{\"z\":$it,\"a\":1.50,\"m\":[1e2,\"\\u00e9\\/\"],\"k\":{}}" } + "]"
        val text = (clientProps(payload(catalogRow(objects)), "Catalog")["list"] as? NNValue.Tagged)?.takeIf { it.type == JSON_TYPE }?.value
        check(text == objects) { "a long list of objects stays the row's text (key order, 1.50, 1e2, escapes): ${text?.take(80)}" }
        for ((what, item) in listOf("a \"$\" string" to "\"${'$'}x\"", "Flight's $$" to "\"${'$'}${'$'}x\"", "a lone surrogate" to "\"\\ud800\"",
                                    "a raw control character" to "\"\u0001\"", "a number past Double" to "1e400", "a leading zero" to "01",
                                    "__proto__" to "{\"__proto__\":1}")) {
            val list = "[" + List(299) { "1" }.joinToString(",") + "," + item + "]"
            val viaValues = (clientProps(payload(catalogRow(list)), "Catalog")["list"] as? NNValue.Tagged)?.takeIf { it.type == JSON_TYPE }?.value
            check(viaValues != list) { "$what in a long list: not the row's text (${if (viaValues == null) "values" else "text from the values"})" }
        }
        val ref = catalogRow("[" + (0 until 300).joinToString(",") { "${it * 2}" } + "]",
            ",\"children\":[\"$\",\"${'$'}L2\",null,{\"n\":\"${'$'}0:f:0:1:0:props:list:3\"}]")
        val others = nodes(payload(ref).tree) { it is NNNode.Client && it.props["n"] != null }
        check(others.size == 1 && (others[0] as NNNode.Client).props["n"] == NNValue.Number(6.0)) { "a path into a list kept as text reads its item: $others" }
    }
    // Production React passes an item of a list it already wrote as a path into that list (fixtures/list-refs.rsc), and a
    // collection inside an item as a path into that item (fixtures/nested-refs.rsc), as in main.swift: the list stays text
    // for the filter and is built once, at the first path into it ([FlightChunkTable.deref]), so the cards cost about
    // what they cost with their products written out (reading the whole item per card: 300 groups × 20 took 17.5 ms vs
    // 2.9 written out, 256 × 200 1.08 s vs 23 ms).
    run {
        fun productIds(p: NNRoutePayload) = nodes(p.tree) { it is NNNode.Client && it.ref.exportName == "Card" }
            .mapNotNull { ((it as NNNode.Client).props["product"] as? NNValue.Obj)?.members?.get("id") }
        val fixture = Flight.parse(File(fixtures, "list-refs.rsc").readBytes(), null)
        check(jsonTextKeys(clientProps(fixture, "Filter")) == listOf("products") && productIds(fixture) == List(300) { NNValue.Number(it.toDouble()) }) {
            "list-refs.rsc: the filter's list stays text, 300 cards read their products: ${productIds(fixture).size}"
        }
        val nested = Flight.parse(File(fixtures, "nested-refs.rsc").readBytes(), null)
        val groupSizes = nodes(nested.tree) { it is NNNode.Client && it.ref.exportName == "Group" }
            .map { ((it as NNNode.Client).props["products"] as? NNValue.Arr)?.items?.size ?: -1 }
        check(jsonTextKeys(clientProps(nested, "Filter")) == listOf("groups") && productIds(nested).size == 18 &&
              productIds(nested).last() == NNValue.Number(389.0) && groupSizes == listOf(3, 3, 3)) {
            "nested-refs.rsc: the filter's list stays text, cards and groups read their items: $groupSizes"
        }

        val path = "${'$'}0:f:0:1:0:props:children:0:props:"
        fun hex(i: Int) = Integer.toHexString(i + 0x10)
        fun item(i: Int) = "{\"id\":$i,\"name\":\"Product $i\",\"tags\":[\"a\",${i % 3}]}"
        // A client filter gets `list` as `prop`, then a client card per card (props after "product").
        fun page(prop: String, list: String, cards: List<String>): String =
            "1:I[\"[project]/app/filter.tsx [app-client] (ecmascript)\",[\"/f.js\"],\"Filter\"]\n" +
                "2:I[\"[project]/app/card.tsx [app-client] (ecmascript)\",[\"/c.js\"],\"Card\"]\n" +
                cards.indices.joinToString("") { "${hex(it)}:[\"$\",\"${'$'}L2\",\"$it\",{\"product\":${cards[it]}}]\n" } +
                root("[\"$\",\"main\",null,{\"children\":[[\"$\",\"${'$'}L1\",null,{\"$prop\":$list}]," +
                    cards.indices.joinToString(",") { "\"${'$'}L${hex(it)}\"" } + "]}]")
        // The cards by reference (each also gets a member of its product) read what the cards written out get, about as fast.
        fun bounded(what: String, prop: String, list: String, paths: List<String>) {
            val byRef = page(prop, list, paths.map { "\"$it\",\"tag\":\"$it:tags:1\"" })
            val written = page(prop, list, paths.indices.map { item(it) + ",\"tag\":${it % 3}" })
            check(treeJSON(payload(byRef)) == treeJSON(payload(written))) { "$what: the cards read their products (and a member)" }
            // the thread's CPU time, not the wall clock (a parse descheduled on a busy host, load 150-400, is not slower),
            // on FlightStack's thread, where Flight.parse runs in place (elsewhere it parses on a thread of its own). The two
            // arms back to back, seven rounds, the median round's pair: a pair meets one moment of the host (its cores, the
            // memory traffic of other processes, which slows the references more), and the median leaves out a few
            // disturbed rounds either way (test-hygiene-2 §3: the cheapest of each arm paired a refs time under memory
            // contention, 141.4 ms, with a calm written-out one, 42.7 ms: 3.31)
            fun cpu(data: ByteArray): Double { val t = threadCpu.currentThreadCpuTime; sink += Flight.parse(data, null).tree.size; return (threadCpu.currentThreadCpuTime - t) / 1000.0 }
            val pairs = FlightStack.run {
                val ref = byRef.toByteArray(Charsets.UTF_8)
                val out = written.toByteArray(Charsets.UTF_8)
                List(7) { cpu(ref) to cpu(out) }.sortedBy { it.first / it.second }
            }
            val (refTime, writtenTime) = pairs[3]
            val timing = String.format(java.util.Locale.ROOT, "%s: %.1f ms, %.1f ms with the products written out (thread CPU; the median of 7 pairs, ratios %.2f-%.2f)",
                what, refTime / 1000, writtenTime / 1000, pairs.first().let { it.first / it.second }, pairs.last().let { it.first / it.second })
            println(timing)
            check(refTime < 3 * writtenTime + 10_000) { timing }
        }
        bounded("2,000 references into a list kept as text", "products", "[" + (0 until 2000).joinToString(",") { item(it) } + "]",
            List(2000) { "${path}products:$it" })
        for ((groups, per) in listOf(300 to 20, 256 to 200)) {
            val list = "[" + (0 until groups).joinToString(",") { g ->
                "{\"id\":$g,\"name\":\"Group $g\",\"products\":[" + (0 until per).joinToString(",") { item(g * per + it) } + "]}"
            } + "]"
            bounded("$groups × $per references into items of a list kept as text", "groups", list,
                List(groups * per) { "${path}groups:${it / per}:products:${it % per}" })
        }
    }
    val catalogProducts = clientProps(Flight.parse(jsonListsData, null), "Catalog")["products"]
    val productsText = (catalogProducts as? NNValue.Tagged)?.value
    val items = productsText?.let { val b = it.toByteArray(Charsets.UTF_8); (FlightJSONReader.parse(ByteSlice(b, 0, b.size), false) as? FlightValue.Arr)?.items }
    if (productsText != null && items?.size == 300) {
        fun member(i: Int, key: String): Any? = when (val v = (items[i] as? FlightValue.Obj)?.members?.get(key)) {
            is FlightValue.Str -> v.value
            is FlightValue.Number -> v.value
            else -> v
        }
        val names = listOf(member(1, "name"), member(6, "name"), member(4, "name"))
        check(names == listOf("quote \"q\" 1", "emoji \uD83D\uDE00", "ctl \u0001\u001f end")) { "names read back from the text (escapes, a surrogate pair, control characters): $names" }
        val slugs = listOf(member(11, "slug"), member(12, "slug"))
        check(slugs == listOf("p/11", "\$5 off")) { "\\/ and Flight's \$\$ escape read back: $slugs" }
        val prices = listOf(member(1, "price"), member(6, "price"), member(12, "price"))
        check(prices == listOf(0.1, 1.2345678901234568e17, -1e-300)) { "numbers read back: $prices" }
        check(!productsText.contains("\$\$") && productsText.contains("\"slug\":\"\$5 off\"")) { "the text holds the Flight string's value, not its escape" }
    } else {
        check(false) { "products: JSON text that reads back as 300 values: ${catalogProducts.toString().take(200)}" }
    }

    // Malformed length prefixes (a stray byte, a wrapped length) never crash the tokenizer: the payload parses, or (a length
    // past the bytes there are) it ends inside that row and is truncated.
    for (text in listOf("0:{\"b\":\"x\"}\n1:T-,abc\n", "0:{\"b\":\"x\"}\n1:Tffffffffffffffff,abc\n", "0:{\"b\":\"x\"}\n1:A!!,\n2:b zz,\n")) {
        val error = try { Flight.parse(text.toByteArray(), null); null } catch (e: Exception) { e }
        check(error == null || error === FlightPayloadError.Truncated) { "malformed length row parses or is truncated: $text $error" }
    }

    // Deep pages build on a thread with a big stack, also when parsed from a small-stack thread (512 KB, like GCD's):
    // 1,000 nested elements; 20,000 nested arrays are a malformed row. (The tree is walked on the main thread: the
    // harness's own recursion is not under test.)
    fun nested(depth: Int) = root("[\"$\",\"div\",null,{\"children\":".repeat(depth) + "\"leaf\"" + "}]".repeat(depth))
    var deep: NNRoutePayload? = null
    var deepSnapshot: NNRoutePayload? = null
    var arraysFail = false
    val small = Thread(null, {
        deep = try { Flight.parse(nested(1000).toByteArray(), null) } catch (e: Throwable) { null }
        val arrays = ("0:" + "[".repeat(20000) + "]".repeat(20000) + "\n").toByteArray()
        val stream = FlightStreamParser(null)
        stream.feed(nested(1000).toByteArray())
        deepSnapshot = try { stream.snapshot() } catch (e: Throwable) { null }
        arraysFail = try { Flight.parse(arrays, null); false } catch (e: FlightPayloadError) { true }
    }, "small-stack", 512L * 1024)
    small.start()
    small.join()
    val deepResults = listOf(deep?.let { texts(it.tree) == "leaf" } ?: false, arraysFail, deepSnapshot?.let { texts(it.tree) == "leaf" } ?: false)
    check(deepResults == listOf(true, true, true)) { "deep payloads parse on a small-stack thread: $deepResults" }

    // A path step reads the member the object's own lookup finds, whatever the object's size (iOS: a scan up to 12
    // members, a hash above): keys that are equal to it match in both or in neither (U+212A KELVIN SIGN and "K", NFD and
    // NFC "é"; iOS main.swift, contrarian-review-merge-2 render).
    run {
        val members = (0 until 14).joinToString(",") { "\"m$it\":$it" }
        val own = "\"\\u212a\":\"kelvin\",\"e\\u0301\":\"nfd\""
        fun read(obj: String, path: String) = texts(payload("1:{$obj}\n" + root("[\"\$\",\"p\",null,{\"children\":\"\$1:$path\"}]")).tree)
        for (path in listOf("K", "\\u212a", "\\u00e9", "e\\u0301")) {
            val small = read(own, path); val large = read("$members,$own", path)
            check(small == large && read(own, "x") == "") { "path step $path: a small object reads $small, a large one $large" }
        }
    }

    // Numbers print like JavaScript.
    val numbers = listOf(0.0 to "0", -0.0 to "0", 42.0 to "42", -2.0 to "-2", 1.5 to "1.5", 0.1 to "0.1", 0.0025 to "0.0025",
        1e-7 to "1e-7", 1.2345678901234568e17 to "123456789012345680", 1e21 to "1e+21", -1.25e-9 to "-1.25e-9",
        Double.NaN to "NaN", Double.NEGATIVE_INFINITY to "-Infinity")
    for ((n, js) in numbers) check(FlightJSON.numberString(n) == js) { "numberString($n) = ${FlightJSON.numberString(n)}, expected $js" }

    // Dev inspector (FlightDebugSlots): with a debug request, dev element tuples keep their owner and stack row ids as
    // `$nnDebug`; without it nothing changes, and with it the tree is the same apart from that prop.
    fun withoutDebug(nodes: List<NNNode>): List<NNNode> {
        fun strip(v: NNValue): NNValue = when (v) { // (props' elements: a boundary's kept fallbacks)
            is NNValue.Nodes -> NNValue.Nodes(withoutDebug(v.nodes))
            is NNValue.Obj -> NNValue.Obj(LinkedHashMap(v.members.mapValues { strip(it.value) }))
            else -> v
        }
        return nodes.map { node -> when (node) {
            is NNNode.Element -> NNNode.Element(node.tag, node.key, node.props.mapValues { strip(it.value) } - "\$nnDebug", withoutDebug(node.children))
            is NNNode.Client -> NNNode.Client(node.ref, node.key, node.props - "\$nnDebug", withoutDebug(node.children))
            is NNNode.Suspense -> NNNode.Suspense(withoutDebug(node.fallback), withoutDebug(node.children))
            else -> node
        } }
    }
    // NEXT-16.4-ONLY: the set names: 16.5's
    if (capturesDir.name in setOf("next-16.4", "next-16.4.3")) { // the sets with dev/index.rsc of a plain app
        val devData = File(capturesDir, "dev/index.rsc").readBytes()
        val debugParser = FlightStreamParser(null, "req-1")
        debugParser.feed(devData)
        debugParser.finish()
        val debugTree = debugParser.snapshot().tree
        val tagged = nodes(debugTree) {
            when (it) {
                is NNNode.Element -> it.props["\$nnDebug"] != null
                is NNNode.Client -> it.props["\$nnDebug"] != null
                else -> false
            }
        }
        val first = (tagged.firstOrNull() as? NNNode.Element)?.props?.get("\$nnDebug")?.obj
        check(tagged.size >= 15 && first?.get("r") == NNValue.Str("req-1") && first?.get("o")?.string != null && first?.get("s")?.string != null) {
            "dev elements carry \$nnDebug {r, o, s}: ${tagged.size} $first"
        }
        check(withoutDebug(debugTree) == Flight.parse(devData, null).tree) { "debug slots change nothing else" }
        // nn-debug-prop-leak: props as JS gets them (js/NNIslandScreen: an island's, an element's in a prop, a web island's
        // server children) without the slots, the rest in order; props without them as they are (the same map)
        val firstProps = (tagged.firstOrNull() as? NNNode.Element)?.props ?: emptyMap()
        val plain = mapOf("b" to NNValue.Str("1"), "a" to NNValue.Str("2"))
        check(FlightDebugSlots.forJS(firstProps).keys.toList() == firstProps.keys.filter { it != "\$nnDebug" } && firstProps.size > 1
              && FlightDebugSlots.forJS(plain) === plain) { "FlightDebugSlots.forJS: ${FlightDebugSlots.forJS(firstProps).keys}" }
    }

    if (failures.isEmpty()) {
        println("all checks passed")
    } else {
        println("${failures.size} FAILURES (Kotlin outputs in ${outDir.path}/kotlin):")
        for (f in failures.take(20)) println("  - $f")
    }

    // MARK: - Performance

    fun measure(label: String, iterations: Int = 3000, body: () -> Int) {
        repeat(300) { sink += body() }
        val samples = DoubleArray(iterations) { val t = System.nanoTime(); sink += body(); micros(t) }.sorted()
        val mean = samples.average()
        println(label.padEnd(50) + String.format("median %6.1f µs   p90 %6.1f µs   mean %6.1f µs", samples[samples.size / 2], samples[samples.size * 9 / 10], mean))
    }

    if (runBench) {
        println("\nperformance (${System.getProperty("java.vm.name")} ${System.getProperty("java.vm.version")}, warm, 3000 runs each):")
        println(String.format("cold first Flight.parse in process (build/index.rsc): %.1f µs", coldMicros))
        for ((rel, map) in listOf("build/index.rsc" to jsonMap, "dev/index.rsc" to null, "start/live.rsc" to jsonMap, "build/about.rsc" to jsonMap)) {
            val file = File(capturesDir, rel)
            if (!file.exists()) continue // per capture set
            val data = file.readBytes()
            measure("$rel (${data.size} B) Flight.parse") { Flight.parse(data, map).tree.size }
            // nn-core (16 MB stack, marked) parses in place: no thread per parse
            FlightStack.run { measure("  Flight.parse on a big-stack thread (nn-core)") { Flight.parse(data, map).tree.size } }
            val parser = FlightStreamParser(map)
            parser.feed(data)
            parser.finish()
            measure("  snapshot() of a fully parsed stream") { parser.snapshot().tree.size }
        }
    }

    System.exit(if (failures.isEmpty()) 0 else 1)
}
}

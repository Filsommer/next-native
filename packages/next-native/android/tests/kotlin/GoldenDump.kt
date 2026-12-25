// Golden dumps of the Kotlin core: canonical JSON of every route payload of the shared
// Flight captures and of the computed style of every element of the shared style fixtures. Its twin,
// ios/Tests/Golden/main.swift, writes the same records from the Swift core; android/tests/golden.sh diffs the two byte
// for byte and checks both against android/tests/golden/goldens.sha256. Any change to the record shapes lands in both
// writers in the same commit.
//
//   GoldenDump <outDir> <styleFixturesDir> <flightFixturesDir> <fixturesRefDir> (<setName> <capturesDir> <refDir>)+
//
// flight.jsonl: one line per (capture, module map): {case, map, whole, lazy, jsonText?, order, half, loading}
//   whole    Flight.parse (long lists left lazy) in the reference's canonical shape, or {error}
//   lazy     every NNLazyRows of `whole` (tree order): {rows, keys: distinct [tag, className], kinds: key index per row}
//   jsonText props kept as JSON text (tree order): [key, items]; only when there are any
//   order    the keys of every props object / object value with 2+ members, in their order (JS's Object.keys), tree order
//   half     a stream fed the first half of the bytes, snapshot() without finish()
//   loading  Flight.parseLoadingState(depth: 1), or {error}
// styles.jsonl: {initial}, one {table} per style table, then one line per element of each fixture walk:
//   {fixture, path, style: non-initial computed values, native?, material?, unknown?, dep}
// Numbers print as JavaScript does (FlightJSON). Style numbers are rounded to 1e-9 first (golden.sh, README): Darwin's
// libm and StrictMath may differ in the last bit of pow/cbrt/sin/cos.

import dev.nextnative.flight.Flight
import dev.nextnative.flight.ByteSlice
import dev.nextnative.flight.FlightJSON
import dev.nextnative.flight.FlightJSONReader
import dev.nextnative.flight.FlightPayloadError
import dev.nextnative.flight.FlightStreamParser
import dev.nextnative.flight.FlightValue
import dev.nextnative.flight.JSON_TYPE
import dev.nextnative.flight.NNLazyRows
import dev.nextnative.flight.NNModuleMap
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainers
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNMaterial
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNRuleSet
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import java.io.File

object GoldenDump {
    @JvmStatic
    fun main(args: Array<String>) {
        val outDir = File(args[0])
        val styleFixtures = File(args[1])
        val flightFixtures = File(args[2])
        val fixturesRef = File(args[3])
        outDir.mkdirs()

        val flight = StringBuilder()
        var i = 4
        while (i + 2 < args.size) {
            val name = args[i]
            val captures = File(args[i + 1])
            val map = NNModuleMap.json(File(args[i + 2], "module-map.json").readBytes())
            for (rel in rscFiles(captures)) flightRecords("$name/$rel", File(captures, rel).readBytes(), map, flight)
            i += 3
        }
        val fixturesMap = NNModuleMap.json(File(fixturesRef, "module-map.json").readBytes())
        for (rel in rscFiles(flightFixtures)) flightRecords("fixtures/$rel", File(flightFixtures, rel).readBytes(), fixturesMap, flight)
        for ((name, text) in synthetic()) flightRecords("synthetic/$name", text.toByteArray(Charsets.UTF_8), NNModuleMap.empty, flight)
        File(outDir, "flight.jsonl").writeText(flight.toString(), Charsets.UTF_8)

        File(outDir, "styles.jsonl").writeText(styleRecords(styleFixtures), Charsets.UTF_8)
    }

    /** `.rsc` files below `dir`, as relative paths sorted by UTF-16 code units. */
    private fun rscFiles(dir: File): List<String> =
        dir.walkTopDown().filter { it.isFile && it.name.endsWith(".rsc") }.map { it.relativeTo(dir).path }.toList().sorted()

    // MARK: - Flight

    /** Payloads for the lazy-row scanner (only fixtures/list.rsc has a long list): the harness's outlined-row cases and
     *  inline rows at the 90 % homogeneity boundary. Built character for character as the Swift writer builds them. */
    private fun synthetic(): List<Pair<String, String>> {
        fun root(rsc: String) = """0:{"f":[[["",{}],[""" + rsc + """,{},null,false,null],null,false]],"b":"t"}""" + "\n"
        fun hex(i: Int) = Integer.toHexString(i + 0x10)
        fun outline(rows: Int, row: String) = (0 until rows).joinToString("") { hex(it) + ":" + row + "\n" } +
            root("""["$","ul",null,{"children":[""" + (0 until rows).joinToString(",") { "\"\$L" + hex(it) + "\"" } + "]}]")
        fun inline(rows: Int, odd: Int) = root("""["$","ul",null,{"children":[""" + (0 until rows).joinToString(",") {
            """["$","li",null,{"className":"""" + (if (it < odd) "b" else "a") + """","children":"""" + it + "\"}]"
        } + "]}]")
        val li = """["$","li",null,{"children":"x"}]"""
        return listOf(
            "outline-64" to outline(64, li),
            "outline-63" to outline(63, li),
            "outline-missing-ref" to outline(64, """["$","li",null,{"children":"${'$'}L9"}]"""),
            "outline-hoisted" to outline(64, """["$","li",null,{"children":["$","title",null,{"children":"t"}]}]"""),
            "outline-server-ref" to outline(64, """["$","li",null,{"action":"${'$'}h9","children":"x"}]"""),
            "outline-dollar-strings" to outline(64, """["$","li",null,{"title":"\"${'$'}5 off\"","children":"${'$'}${'$'} \\\"${'$'}9\\\""}]"""),
            "inline-70-7" to inline(70, 7),
            "inline-70-8" to inline(70, 8),
            "inline-300" to inline(300, 1),
        )
    }

    private fun error(e: FlightPayloadError): FlightJSON = when (e) {
        FlightPayloadError.MissingRoot -> FlightJSON.Obj(mapOf("error" to FlightJSON.Str("missingRoot")))
        is FlightPayloadError.InvalidRoot -> FlightJSON.Obj(mapOf("error" to FlightJSON.Str("invalidRoot"), "reason" to FlightJSON.Str(e.reason)))
        FlightPayloadError.Truncated -> FlightJSON.Obj(mapOf("error" to FlightJSON.Str("truncated")))
    }

    private fun flightRecords(case: String, bytes: ByteArray, map: NNModuleMap, out: StringBuilder) {
        for (mode in listOf("json", "none")) {
            val m = if (mode == "json") map else null
            val o = linkedMapOf<String, FlightJSON>("case" to FlightJSON.Str(case), "map" to FlightJSON.Str(mode))
            try {
                val whole = Flight.parse(bytes, m)
                o["whole"] = Canonical.payloadJSON(whole)
                val lazy = ArrayList<FlightJSON>()
                lazyRows(whole.tree, lazy)
                o["lazy"] = FlightJSON.Arr(lazy)
                val texts = ArrayList<FlightJSON>()
                jsonTexts(whole.tree, texts)
                if (texts.isNotEmpty()) o["jsonText"] = FlightJSON.Arr(texts) // only fixtures/json-lists.rsc has such lists
                val orders = ArrayList<FlightJSON>()
                keyOrders(whole.tree, orders)
                o["order"] = FlightJSON.Arr(orders)
            } catch (e: FlightPayloadError) {
                o["whole"] = error(e)
                o["lazy"] = FlightJSON.Arr(emptyList())
            }
            val half = FlightStreamParser(m)
            half.feed(bytes.copyOfRange(0, bytes.size / 2))
            o["half"] = Canonical.payloadJSON(half.snapshot())
            o["loading"] = try { Canonical.payloadJSON(Flight.parseLoadingState(bytes, m, 1)) } catch (e: FlightPayloadError) { error(e) }
            out.append(FlightJSON.Obj(o).text).append('\n')
        }
    }

    /** Props kept as JSON text (FlightTreeBuilder.JSON_LIST_MINIMUM), in tree order as `lazyRows` walks: [key, item
     *  count]. `whole` writes them as parsed, so this is what shows that both ports took that path, at the same threshold. */
    /** The key order of every props object and object value with 2 or more members, in tree order (lazy rows' too): what
     *  `Object.keys` gives in JS, which the canonical (sorted) `whole` does not show. Order-dependent on purpose. */
    private fun keyOrders(nodes: List<NNNode>, out: MutableList<FlightJSON>) {
        for (node in nodes) {
            when (node) {
                is NNNode.Element -> { keyOrders(node.props, out); keyOrders(node.children, out) }
                is NNNode.Client -> { keyOrders(node.props, out); keyOrders(node.children, out) }
                is NNNode.Suspense -> { keyOrders(node.fallback, out); keyOrders(node.children, out) }
                is NNNode.LazyRows -> keyOrders(node.rows.nodes, out)
                else -> {}
            }
        }
    }

    private fun keyOrders(obj: Map<String, NNValue>, out: MutableList<FlightJSON>) {
        if (obj.size > 1) out.add(FlightJSON.Arr(obj.keys.map { FlightJSON.Str(it) }))
        for (v in obj.values) keyOrders(v, out)
    }

    private fun keyOrders(v: NNValue, out: MutableList<FlightJSON>) {
        when (v) {
            is NNValue.Arr -> v.items.forEach { keyOrders(it, out) }
            is NNValue.Obj -> keyOrders(v.members, out)
            is NNValue.Nodes -> keyOrders(v.nodes, out)
            else -> {}
        }
    }

    private fun jsonTexts(nodes: List<NNNode>, out: MutableList<FlightJSON>) {
        for (node in nodes) {
            when (node) {
                is NNNode.Element -> { jsonTextProps(node.props, out); jsonTexts(node.children, out) }
                is NNNode.Client -> { jsonTextProps(node.props, out); jsonTexts(node.children, out) }
                is NNNode.Suspense -> { jsonTexts(node.fallback, out); jsonTexts(node.children, out) }
                else -> {}
            }
        }
    }

    private fun jsonTextProps(props: Map<String, NNValue>, out: MutableList<FlightJSON>) {
        for (k in props.keys.sorted()) {
            when (val v = props[k]!!) {
                is NNValue.Tagged -> if (v.type == JSON_TYPE) {
                    val b = v.value.toByteArray(Charsets.UTF_8)
                    val items = (FlightJSONReader.parse(ByteSlice(b, 0, b.size), false) as? FlightValue.Arr)?.items?.size ?: -1
                    out.add(FlightJSON.Arr(listOf(FlightJSON.Str(k), FlightJSON.Number(items.toDouble()))))
                }
                is NNValue.Arr -> v.items.forEach { jsonTextProps(mapOf("" to it), out) }
                is NNValue.Obj -> jsonTextProps(v.members, out)
                is NNValue.Nodes -> jsonTexts(v.nodes, out)
                else -> {}
            }
        }
    }

    private fun lazySummary(rows: NNLazyRows): FlightJSON {
        val keys = ArrayList<FlightJSON>()
        val index = HashMap<String, Int>()
        val kinds = ArrayList<FlightJSON>()
        for (r in 0 until rows.count) {
            val k = rows.key(r)
            val id = k.tag + "\u0000" + k.className
            val kind = index.getOrPut(id) { keys.add(FlightJSON.Arr(listOf(FlightJSON.Str(k.tag), FlightJSON.Str(k.className)))); keys.size - 1 }
            kinds.add(FlightJSON.Number(kind.toDouble()))
        }
        return FlightJSON.Obj(mapOf("rows" to FlightJSON.Number(rows.count.toDouble()), "keys" to FlightJSON.Arr(keys), "kinds" to FlightJSON.Arr(kinds)))
    }

    private fun lazyRows(nodes: List<NNNode>, out: MutableList<FlightJSON>) {
        for (node in nodes) {
            when (node) {
                is NNNode.LazyRows -> out.add(lazySummary(node.rows))
                is NNNode.Element -> { lazyProps(node.props, out); lazyRows(node.children, out) }
                is NNNode.Client -> { lazyProps(node.props, out); lazyRows(node.children, out) }
                is NNNode.Suspense -> { lazyRows(node.fallback, out); lazyRows(node.children, out) }
                else -> {}
            }
        }
    }

    private fun lazyProps(props: Map<String, NNValue>, out: MutableList<FlightJSON>) {
        for (k in props.keys.sorted()) lazyValue(props[k]!!, out)
    }

    private fun lazyValue(v: NNValue, out: MutableList<FlightJSON>) {
        when (v) {
            is NNValue.Arr -> v.items.forEach { lazyValue(it, out) }
            is NNValue.Obj -> lazyProps(v.members, out)
            is NNValue.Nodes -> lazyRows(v.nodes, out)
            else -> {}
        }
    }

    // MARK: - Styles

    /** NN_GOLDEN_EXACT=1: style numbers unrounded (shows the libm differences the rounding hides). */
    private val exact = System.getenv("NN_GOLDEN_EXACT") == "1"

    /** Rounded to 1e-9 (see the header); -0 prints as 0 either way. */
    private fun num(d: Double): FlightJSON = FlightJSON.Number(if (exact || d.isNaN() || d.isInfinite()) d else NNSwift.rounded(d * 1e9) / 1e9)

    private fun color(c: NNColor): FlightJSON {
        val o = linkedMapOf<String, FlightJSON>("rgba" to FlightJSON.Arr(listOf(c.r, c.g, c.b, c.a).map { num(it) }))
        if (c.displayP3) o["p3"] = FlightJSON.Bool(true)
        return FlightJSON.Obj(o)
    }

    private fun value(v: NNStyleValue): FlightJSON = when (v) {
        is NNStyleValue.Num -> num(v.value)
        is NNStyleValue.Percent -> FlightJSON.Obj(mapOf("%" to num(v.value)))
        is NNStyleValue.Em -> FlightJSON.Obj(mapOf("em" to num(v.value)))
        is NNStyleValue.Rem -> FlightJSON.Obj(mapOf("rem" to num(v.value)))
        is NNStyleValue.Viewport -> FlightJSON.Obj(mapOf((if (v.height) "vh" else "vw") to num(v.value)))
        is NNStyleValue.Multiplier -> FlightJSON.Obj(mapOf("x" to num(v.value)))
        is NNStyleValue.Color -> color(v.value)
        is NNStyleValue.Keyword -> FlightJSON.Str(v.value)
        is NNStyleValue.Lst -> FlightJSON.Arr(v.items.map { value(it) })
        is NNStyleValue.Obj -> FlightJSON.Obj(mapOf("obj" to FlightJSON.Obj(v.members.mapValues { value(it.value) })))
        is NNStyleValue.Template -> FlightJSON.Obj(mapOf("css" to FlightJSON.Str(v.text)))
    }

    private fun material(m: NNMaterial): FlightJSON = FlightJSON.Obj(mapOf("kind" to FlightJSON.Str(m.kind.rawValue),
        "color" to (m.color?.let { color(it) } ?: FlightJSON.Null), "blur" to num(m.blurRadius), "reason" to FlightJSON.Str(m.reason)))

    private fun decls(list: List<NNDecl>): FlightJSON = FlightJSON.Arr(list.withIndex()
        .sortedWith(compareBy({ it.value.prop.ordinal }, { it.index }))
        .map { FlightJSON.Arr(listOf(FlightJSON.Str(it.value.prop.name), value(it.value.value))) })

    private fun tableRecord(name: String, t: NNStyleTable): String {
        val o = linkedMapOf<String, FlightJSON>(
            "table" to FlightJSON.Str(name),
            "rem" to num(t.rem),
            "inherited" to FlightJSON.Arr(NNProp.allCases.filter { t.inherited[it.ordinal] }.map { FlightJSON.Str(it.name) }),
            "fonts" to FlightJSON.Obj(t.fonts.mapValues { (_, faces) ->
                FlightJSON.Arr(faces.map { f ->
                    FlightJSON.Obj(mapOf("weight" to FlightJSON.Arr(listOf(num(f.weight.start), num(f.weight.endInclusive))),
                        "italic" to FlightJSON.Bool(f.italic), "files" to FlightJSON.strings(f.files)))
                })
            }),
            "keyframes" to FlightJSON.Obj(t.keyframes.mapValues { (_, frames) ->
                FlightJSON.Arr(frames.map { FlightJSON.Obj(mapOf("offset" to num(it.offset), "decls" to decls(it.decls))) })
            }),
            "relationClasses" to FlightJSON.strings(t.relationClasses.sorted()),
            "relationAttributes" to FlightJSON.strings(t.relationAttributes.sorted()),
            "initialVars" to FlightJSON.Obj(t.initialVars.mapValues { FlightJSON.Str(it.value) }),
            // what islands' getComputedStyle(<html>).getPropertyValue reads (light, dark)
            "customVars" to FlightJSON.Obj(t.customVarNames.associateWith { n ->
                FlightJSON.Arr(listOf(FlightJSON.Str(t.customVar(n, null, false)), FlightJSON.Str(t.customVar(n, null, true))))
            }),
        )
        return FlightJSON.Obj(o).text + "\n"
    }

    private fun elementRecord(fixture: String, path: String, rules: NNRuleSet, c: NNComputedStyle): String {
        val style = LinkedHashMap<String, FlightJSON>()
        for (p in NNProp.allCases) if (c[p] != NNProp.initial[p.ordinal]) style[p.name] = value(c[p])
        val o = linkedMapOf<String, FlightJSON>("fixture" to FlightJSON.Str(fixture), "path" to FlightJSON.Str(path), "style" to FlightJSON.Obj(style))
        if (c.native.isNotEmpty()) o["native"] = FlightJSON.Obj(c.native.mapValues { FlightJSON.Str(it.value) })
        if (c.material != NNMaterial.none) o["material"] = material(c.material)
        if (c.listItem) o["listItem"] = FlightJSON.Bool(true)
        if (rules.unknownClasses.isNotEmpty()) o["unknown"] = FlightJSON.strings(rules.unknownClasses)
        o["dep"] = FlightJSON.Number(rules.dependency.rawValue.toDouble())
        return FlightJSON.Obj(o).text + "\n"
    }

    private fun styleRecords(dir: File): String {
        val out = StringBuilder()
        val initial = NNComputedStyle.initial
        out.append(FlightJSON.Obj(mapOf("initial" to FlightJSON.Obj(NNProp.allCases.associate { it.name to value(initial[it]) }))).text).append('\n')
        val table = NNStyleTable(File(dir, "styles.json").readBytes())
        val lab = NNStyleTable(File(dir, "styles-lab.json").readBytes())
        out.append(tableRecord("styles.json", table))
        out.append(tableRecord("styles-lab.json", lab))
        out.append(tableRecord("custom-vars.json", NNStyleTable(File(dir, "custom-vars.json").readBytes())))

        // The Chrome conformance fixtures, walked as StyleTests walks them.
        for (name in listOf("iphone17pro-light", "iphone17pro-dark", "landscape-dark", "ipad-light")) {
            val fixture = NNJSON.asObject(NNJSON.parse(File(dir, "$name.json").readBytes()))!!
            val e = NNJSON.asObject(fixture["env"])!!
            val env = NNStyleEnv(e["scheme"] as String == "dark", NNJSON.asDouble(e["width"])!!, NNJSON.asDouble(e["height"])!!)
            fun walk(node: Map<String, Any?>, parent: NNComputedStyle?, parentTag: String?, path: String) {
                val tag = node["tag"] as String
                val cls = NNJSON.asStringList(node["cls"])!!
                val rules = table.rules(tag, cls.joinToString(" "))
                val c = NNStyleResolver.compute(rules, inline = StyleTests.inlineDecls(tag, cls, parentTag), table = table, env = env, parent = parent)
                out.append(elementRecord(name, path, rules, c))
                for ((i, child) in NNJSON.asObjectList(node["children"])!!.withIndex()) walk(child, c, tag, "$path > ${child["tag"]}[$i]")
            }
            walk(NNJSON.asObject(fixture["tree"])!!, null, null, "html")
        }

        // The /styles-lab fixtures, with their hover and press states (structural selectors through the test DOM).
        for (name in listOf("light", "dark", "hover-group", "press-rotate", "hover-scale")) {
            val fixture = NNJSON.asObject(NNJSON.parse(File(dir, "styles-lab-$name.json").readBytes()))!!
            val env = NNStyleEnv(name == "dark", 402.0, 874.0)
            val root = LabNode(NNJSON.asObject(fixture["tree"])!!)
            val target = NNJSON.asList(fixture["target"])
            if (target != null) {
                var node = root
                for (t in target) node = node.children[NNJSON.asInt(t)!!.toInt()]
                var e: LabNode? = node
                while (e != null) {
                    e.state = if (NNJSON.asBool(fixture["press"]) == true) NNElementState.hover.union(NNElementState.active) else NNElementState.hover
                    e = e.parent
                }
            }
            fun walk(n: LabNode, parent: NNComputedStyle?, path: String) {
                val rules = lab.rules(n.styleTag, n.classes.joinToString(" "), n.parent?.classes?.joinToString(" ") ?: "")
                val inline = if (n.hidden) listOf(NNDecl(NNProp.display, NNStyleValue.Keyword("none"))) else emptyList()
                val c = NNStyleResolver.compute(rules, inline = inline, table = lab, env = env, state = n.styleState, node = n, parent = parent)
                out.append(elementRecord("styles-lab-$name", path, rules, c))
                for ((i, child) in n.children.withIndex()) walk(child, c, "$path>${child.styleTag}[$i]")
            }
            walk(root, null, "html")
        }

        // The HTML batch (ios/Tests/Style/HTMLBatch.swift): /html-lab's classes with the query containers around each
        // element (`size` = a container's laid-out content box) and list items' ::marker styles.
        val batch = NNStyleTable(File(dir, "html-batch.json").readBytes())
        out.append(tableRecord("html-batch.json", batch))
        run {
            val fixture = NNJSON.asObject(NNJSON.parse(File(dir, "html-batch-tree.json").readBytes()))!!
            val e = NNJSON.asObject(fixture["env"])!!
            val env = NNStyleEnv(false, NNJSON.asDouble(e["width"])!!, NNJSON.asDouble(e["height"])!!)
            val treeJson = NNJSON.asObject(fixture["tree"])!!
            val root = LabNode(treeJson)
            fun walk(n: LabNode, json: Map<String, Any?>, parent: NNComputedStyle?, containers: NNContainers, path: String) {
                val rules = batch.rules(n.styleTag, n.classes.joinToString(" "), n.parent?.classes?.joinToString(" ") ?: "")
                val c = NNStyleResolver.compute(rules, table = batch, env = env, node = n, parent = parent, containers = containers)
                out.append(elementRecord("html-batch", path, rules, c))
                if (NNJSON.asBool(json["marker"]) == true) {
                    val m = NNStyleResolver.compute(rules, table = batch, env = env, node = n, parent = c, containers = containers,
                        pseudo = NNElementState.marker)
                    out.append(elementRecord("html-batch", "$path::marker", rules, m))
                }
                var inner = containers
                val type = c[NNProp.containerType].keyword
                if (type == "inline-size" || type == "size") {
                    val name = c[NNProp.containerName].keyword ?: "none"
                    val size = NNJSON.asList(json["size"])?.map { NNJSON.asDouble(it)!! }
                    inner = NNContainers(listOf(NNContainers.Container(if (name == "none") emptyList() else NNSwift.split(name, ' '),
                        type == "size", size?.get(0), size?.get(1))) + containers.list)
                }
                val kids = NNJSON.asObjectList(json["children"])!!
                for ((i, child) in n.children.withIndex()) walk(child, kids[i], c, inner, "$path>${child.styleTag}[$i]")
            }
            walk(root, treeJson, null, NNContainers(), "html")
        }
        // css-next (ios/Tests/Style/HTMLBatch.swift cssNextChecks): opacity modifiers, ::before/::after, backgrounds,
        // shorthands expanded at runtime, inline styles
        val next = NNStyleTable(File(dir, "css-next.json").readBytes())
        out.append(tableRecord("css-next.json", next))
        run {
            val fixture = NNJSON.asObject(NNJSON.parse(File(dir, "css-next-tree.json").readBytes()))!!
            val e = NNJSON.asObject(fixture["env"])!!
            val env = NNStyleEnv(false, NNJSON.asDouble(e["width"])!!, NNJSON.asDouble(e["height"])!!)
            fun walk(n: NextNode, parent: NNComputedStyle?, path: String) {
                val rules = next.rules(n.styleTag, n.classes.joinToString(" "), n.parent?.classes?.joinToString(" ") ?: "")
                val raw = (NNJSON.asObject(n.json["style"]) ?: emptyMap()).mapValues { (_, v) -> if (v is String) next.substituteRootVars(v, false, true) else v }
                val c = NNStyleResolver.compute(rules, inline = NNInlineStyle.decls(raw), inlineVars = NNInlineStyle.vars(raw), table = next, env = env,
                    state = n.state, node = n, parent = parent)
                out.append(elementRecord("css-next", path, rules, c))
                for ((pseudo, label) in listOf(NNElementState.before to "::before", NNElementState.after to "::after")) {
                    if (!rules.generates.contains(pseudo)) continue
                    val ps = NNStyleResolver.compute(rules, table = next, env = env, state = n.state, node = n, parent = c,
                        layoutParentDisplay = c.display, pseudo = pseudo)
                    out.append(elementRecord("css-next", path + label, rules, ps))
                }
                for ((i, child) in n.children.withIndex()) walk(child, c, "$path>${child.styleTag}[$i]")
            }
            walk(NextNode(NNJSON.asObject(fixture["tree"])!!), null, "html")
        }
        // css-next-2 (InlineParity.kt): every corpus declaration as a React inline style, byte for byte between the ports
        run {
            val parity = NNStyleTable(File(dir, "inline-parity.json").readBytes())
            val cases = NNJSON.asObjectList(NNJSON.parse(File(dir, "inline-parity-cases.json").readBytes()))!!
            val env = NNStyleEnv(false, 402.0, 874.0)
            val rules = parity.rules("div", "", "")
            for (c in cases) {
                val raw = mapOf<String, Any?>(c["key"] as String to c["value"]) // a string, or a React number (`label` names it)
                val s = NNStyleResolver.compute(rules, inline = NNInlineStyle.decls(raw), table = parity, env = env, parent = NNComputedStyle.initial)
                out.append(elementRecord("inline-parity", "${c["key"]}: ${c["label"] as? String ?: c["value"]}", rules, s))
            }
        }
        return out.toString()
    }
}

// Port of ios/Runtime/Flight/FlightTreeBuilder.swift (lockstep:).

package dev.nextnative.flight

import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNHeadItem
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNPrefetchHint
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNRouteTree
import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue

/** Applies Next's App Router semantics to a chunk table (the reference's `NextTreeBuilder`): renders the root
 *  segment through LayoutRouter substitution, passes through or drops Next internals, hoists `<link>`, `<script>`,
 *  `<title>` and `<meta>` into resources and metadata, and converts props to [NNValue]. One builder per build.
 *
 *  Route segments arrive in one of two shapes. Next 16.3: `f[0]` = `[...segmentPath, routerState, seedData, head,
 *  isHeadPartial]` with seed data `[rsc, slots {key: seedData}, loading, isPartial, varyParams]`. Next 16.4:
 *  `t` = `{t: node, h: {r: head, …}}` with transport nodes `{s: segment, h?: hints, d?: {r: rsc, p, v}, c?: Map}`
 *  (`shared/lib/rsc-transport.d.ts`); `d` absent = no claim about the segment, `d.r` null = skipped. */
internal class FlightTreeBuilder(
    private val chunks: FlightChunkTable,
    private val moduleMap: NNModuleMap,
    /** Segments deeper than this are rendered as pending (`Flight.parseLoadingState`). */
    private val pendingBelow: Int? = null,
    /** Long lists stay unparsed ([NNLazyRows]); off for snapshots of a stream that is still being fed. */
    private val lazyLists: Boolean = false,
    /** Reads the params the segments read (`varyParams`): prefetch responses only. */
    private val readsVaryParams: Boolean = false,
    // Render just the shell page even if the parent layout is still pending.
    private val pageOnly: Boolean = false,
) {
    /** One route segment in either shape: its output (null when the payload carries none) and its child segments. */
    private class Segment(rsc: FlightValue, val slots: FlightValue, val loading: FlightValue = FlightValue.Null) {
        val rsc: FlightValue? = if (rsc.isNullish) null else rsc

        fun child(key: String): FlightValue? = when (slots) {
            is FlightValue.Obj -> slots.members[key]
            is FlightValue.Arr -> {
                var found: FlightValue? = null
                for (entry in slots.items) {
                    if (entry is FlightValue.Arr && entry.items.size == 2 && entry.items[0].stringValue == key) { found = entry.items[1]; break }
                }
                found
            }
            else -> null
        }
    }

    private data class Context(
        val segment: Segment? = null, // the segment being rendered; its LayoutRouters render its children
        val tree: FlightValue? = null, // 16.3: the router state of `segment` (names its children's markers)
        val loading: FlightValue? = null, // a LoadingBoundaryProvider's [loadingRsc, styles, scripts] for `segment`
        val templateChildren: List<NNNode>? = null, // what RenderFromTemplateContext renders
        val inHead: Boolean = false, // harvesting metadata from the head; nothing here becomes a view
        val inSVG: Boolean = false, // inside an <svg>: its <title> names the drawing (React keeps it in place)
        val depth: Int = 0, // of `segment`: the root layout's is 0, its child segment's 1, …
        val slot: Slot? = null, // the innermost parallel slot other than `children` whose subtree `segment` is in
        val place: HeadPlace? = null, // where head elements found here go (null: by React's hoisting rules)
    )

    /** Where Chrome's DOM has a head element: the head, or <body> (metadata streamed after the shell). */
    private enum class HeadPlace { HEAD, BODY }

    /** A parallel slot (`modal`) and the depth of its boundary: islands in its subtree get it as `$nnInSlot`, their
     *  `children` segments are that slot's chain (useSelectedLayoutSegment(s) in a modal or a slot's own layout). */
    private data class Slot(val name: String, val depth: Int)

    private enum class Kind { LAYOUT_ROUTER, LOADING_BOUNDARY, TEMPLATE_OUTLET, PASSTHROUGH, DROP, CLIENT_PAGE, CLIENT_SEGMENT, ISLAND, BUILTIN }

    private class Handling(val kind: Kind, val builtin: String? = null) {
        companion object {
            fun of(builtin: String?, internal: String?, exportName: String): Handling {
                if (builtin != null) return Handling(Kind.BUILTIN, builtin)
                return Handling(when (internal) {
                    "layout-router" -> if (exportName == "LoadingBoundaryProvider") Kind.LOADING_BOUNDARY else Kind.LAYOUT_ROUTER
                    "template-outlet" -> Kind.TEMPLATE_OUTLET
                    "passthrough" -> Kind.PASSTHROUGH
                    "drop" -> Kind.DROP
                    "client-page" -> Kind.CLIENT_PAGE
                    "client-segment" -> Kind.CLIENT_SEGMENT
                    else -> Kind.ISLAND
                })
            }
        }
    }

    private val metadata = NNRouteMetadata()
    private var head = ArrayList<NNHeadItem>()
    private var headScripts = ArrayList<NNNode>() // next/script islands found in the layout's <head>, for <body> (nextScript)
    /** The route's metadata (MetadataBoundary) is in the page's HTML head: a fully prerendered route's (row 0 `S`); else
     *  Next streams it into <body> after the shell, and React leaves it there. (After a client navigation React puts the
     *  next route's in the head: the screen moves it, NNHeadItem.hoistingMetadata.) */
    private var metadataInHead = true
    private val css = UniqueList()
    private val scripts = UniqueList()
    private val clientModules = ArrayList<NNClientRef>()
    private val clientModuleKeys = HashSet<String>()
    private val templateIds = HashSet<String>()
    private var sawPending = false
    /** The model references being converted (row and path, "9:props:testProp"): one met again inside its own value is a
     *  cycle (React writes a self-reference as a path to the object), a `Cycle` back-reference to it (islands revive the
     *  object once: `$nnId` / `$nnCycle`); never expanded again, which never ended. iOS: FlightTreeBuilder.swift. */
    private val expanding = ArrayList<FlightRef>()
    private val cycled = HashSet<String>()
    /** The objects being converted (the parsed row's own instances, which the table keeps) and the key a reference back
     *  into one of them closed the loop with. React writes an object inline the first time and a later mention as its
     *  row and path (`"$9:props:testProp"`, or deep in a segment's markup `"$b:0:1:d:r:props:children:0:props:testProp"`),
     *  which resolves to that same parsed object: a `Cycle` to it, the object itself marked `$nnId` (`p.self === p`, as
     *  in Chrome). Arrays too (`arr.push(arr)`). iOS: FlightTreeBuilder.swift. */
    private val openObjects = ArrayList<FlightValue>()
    private val openKeys = ArrayList<String?>()
    /** The reference each open value was entered through (null: inline), and the one `plain` is about to enter. */
    private val openVia = ArrayList<FlightRef?>()
    private var entering: FlightRef? = null
    /** The first server error row a client element's props reference (`clientNode`): React's client makes that element
     *  throw the error (a tainted value, a prop the server could not serialize), so error.tsx shows in its place. */
    private var erroredProp: FlightFailure.Error? = null
    /** The tree references a row the bytes never had (not a halted prerender row, which is there and empty): a live
     *  response that is not partial (`~`) was then cut short between rows (FlightStreamParser.finalPayload's `response`). */
    var missedRow = false
        private set
    /** Rows `reach` walked. */
    private val reached = HashSet<Long>()
    private var transport = false // Next 16.4 transport tree (else 16.3 seed data)
    var madeLazyRows = false
        private set
    /** Lazy rows are parsed later, on another thread than the build, through this builder and its chunk table. */
    private val lock = Any()

    fun build(): NNRoutePayload {
        val rootValue = try {
            chunks.unwrap(chunks.value(0))
        } catch (e: FlightFailure) {
            when (e) {
                is FlightFailure.Pending -> throw FlightPayloadError.MissingRoot
                is FlightFailure.Error -> throw FlightPayloadError.InvalidRoot(e.errorMessage ?: e.digest ?: "server error")
            }
        }
        if (rootValue !is FlightValue.Obj) throw FlightPayloadError.InvalidRoot("row 0 is not an object")
        val root = rootValue.members

        var fromRoot = false
        val payload = NNRoutePayload(NNRoutePayload.Kind.UNKNOWN, null, null, emptyList(), NNRouteMetadata(), NNRouteResources(),
            emptyList(), false)
        for (href in chunks.styleHints) css.insert(href)
        payload.resources.fonts = ArrayList(chunks.fontHints)
        payload.deploymentId = chunks.deploymentId

        val flightData = root["f"]
        val t = root["t"]
        val transportData = if (flightData !is FlightValue.Arr && t != null) {
            (try { chunks.unwrap(t) } catch (e: FlightFailure) { null }) as? FlightValue.Obj
        } else null
        val data = root["data"]
        if (flightData is FlightValue.Arr) {
            // InitialRSCPayload (static .rsc, has P/c/G/m) or NavigationFlightResponse (dynamic, dev).
            payload.kind = if (root["c"] == null) NNRoutePayload.Kind.NAVIGATION else NNRoutePayload.Kind.INITIAL
            payload.buildId = root["b"]?.stringValue
            val parts = root["c"]
            if (parts is FlightValue.Arr) payload.canonicalUrl = "/" + parts.items.drop(1).joinToString("/") { it.jsString }
            // FlightDataPath = [...segmentPath, segment, routerState, seedData, head, isHeadPartial]; only the first is
            // rendered. segmentPath (`children`, `[locale, en, d]`, `children`: parallel route keys and the segments
            // between them, below the root) leads to the segment a navigation response starts at: its depth, and its
            // boundary says where it goes (as 16.4's transport tree does).
            val path = flightData.items.firstOrNull()
            if (path is FlightValue.Arr && path.items.size >= 4) {
                val n = path.items.size
                toNodes(path.items[n - 2], Context(inHead = true)) // fills metadata
                val depth = maxOf(0, (n - 4) / 2)
                // the innermost named slot on the path (keys at 0, 2, …: the key at 2k leads to depth k + 1)
                val slot = (0 until maxOf(0, n - 5) step 2).lastOrNull { path.items[it].jsString != "children" }?.let { Slot(path.items[it].jsString, it / 2 + 1) }
                val nodes = renderSegment(path.items[n - 3], "", depth, path.items[n - 4], slot)
                payload.tree = if (depth == 0) nodes else listOf(segmentMarker(path.items[n - 6].jsString, path.items[n - 5], depth, nodes))
                fromRoot = depth == 0
            }
        } else if (transportData != null) {
            // Next 16.4: InitialRSCPayload (has c), navigation response (has q), or a per-segment / route-tree prefetch.
            val td = transportData.members
            transport = true
            payload.buildId = root["b"]?.stringValue
            val parts = root["c"]
            if (parts is FlightValue.Arr) payload.canonicalUrl = "/" + parts.items.drop(1).joinToString("/") { it.jsString }
            val head = td["h"]?.let { h -> try { chunks.unwrap(h) } catch (e: FlightFailure) { null } }?.member("r")
            // `S` (supportsPerSegmentPrefetching): a prerendered route, whose HTML has its metadata in the head
            metadataInHead = (root["S"] as? FlightValue.Bool)?.value == true
            if (head != null) toNodes(head, Context(inHead = true))
            payload.tree = renderTopSegment(td["t"] ?: FlightValue.Undefined, 0)
            fromRoot = true
            payload.kind = when {
                root["c"] != null -> NNRoutePayload.Kind.INITIAL
                root["q"] != null -> NNRoutePayload.Kind.NAVIGATION
                head != null || payload.tree.isNotEmpty() -> NNRoutePayload.Kind.SEGMENT_PREFETCH
                else -> NNRoutePayload.Kind.TREE_PREFETCH
            }
            payload.routeTree = routeTree(td["t"])
            payload.routeTreeHasHints = !hintless
            payload.staleTime = firstNumber(root["s"]) ?: segmentStaleTime(td["t"])
            payload.dynamicStaleTime = firstNumber(root["d"])
            payload.cachedStage = firstNumber(root["l"])?.toInt() ?: if (firstNumber(root["s"]) != null) Int.MAX_VALUE else null
            val p = root["p"]
            if (p is FlightValue.Ref && p.ref.path.isEmpty()) chunks.streamBytes(p.ref.id)?.takeIf { it.isNotEmpty() }?.let { payload.runtimePrefetch = it }
            // (where `u`'s row ends, before it is read: inline, it is the root row's)
            val uRef = root["u"]
            val uEnd = if (uRef is FlightValue.Ref && uRef.ref.path.isEmpty()) chunks.rowEnd(uRef.ref.id) else 0
            val u = settled(uRef)
            if (u is FlightValue.Bool) payload.needsRuntimeRequest = u.value
            val f = root["f"]
            if (f is FlightValue.Bool && f.value) payload.isFallback = true
            if (readsVaryParams) {
                val stages = stageLengths(root["a"])
                payload.shellBoundary = stages.firstOrNull()
                // 16.5: the prefetch stage's `u` (Next decodes the bytes before `a[1]`: a `u` row past it is not settled there)
                val whole = payload.needsRuntimeRequest
                if (stages.size > 1 && whole != null) payload.prefetchNeedsRuntime = whole && uEnd != null && uEnd <= stages[1]
                payload.varyParams = varyParams(root["r"], td)
                if ((settled(td["h"]) as? FlightValue.Obj)?.members?.get("v") != null)
                    payload.bodyVaryParams = varyParams(root["r"], td, includeHead = false)
                payload.layoutVaryParams = payload.shellBoundary?.let { varyParams(root["r"], td, pageEnd = it) }
                payload.shellVaryParams = payload.shellBoundary?.let { varyParams(root["r"], td, it) } ?: payload.varyParams
            }
        } else if (data is FlightValue.Arr) {
            // Next 16.3 <route>.segments/<segment>.segment.rsc (per-segment prefetch)
            payload.kind = NNRoutePayload.Kind.SEGMENT_PREFETCH
            payload.buildId = root["buildId"]?.stringValue
            payload.tree = data.items.flatMap { toNodes(it.member("rsc"), Context()) }
        } else {
            val tree = root["tree"]
            if (tree != null && isTruthy(tree)) {
                payload.kind = NNRoutePayload.Kind.TREE_PREFETCH // Next 16.3 _tree.segment.rsc: route shape only
                payload.buildId = root["buildId"]?.stringValue
            }
        }

        // an error no error.tsx caught (a throwing root layout too): Next's root boundary renders the app's
        // global-error.js in place of everything, with the error (its message is React's production one)
        val globalError = moduleMap.globalError
        val caught = if (fromRoot && globalError != null && (payload.kind == NNRoutePayload.Kind.INITIAL ||
                payload.kind == NNRoutePayload.Kind.NAVIGATION)) caughtError(payload.tree) else null
        if (globalError != null && caught != null) {
            payload.tree = listOf(clientNode(FlightModule(globalError, "default"), moduleMap.resolve(globalError).path,
                mapOf("error" to FlightValue.Tagged("Error", (caught as? NNNode.Error)?.digest ?: "")), listOf(caught), Context(), null))
        }
        // (an island's uncaught error shows it: NNScreen.showGlobalError)
        if (globalError != null) payload.globalError = NNClientRef(globalError, moduleMap.resolve(globalError).path, "default", null)
        // row 0's other fields (16.4's `a`, `l`, `u` promises) are rows Next's router reads
        for ((key, value) in root) if (key != "f" && key != "t" && key != "data" && key != "tree") reach(value)
        payload.metadata = metadata
        payload.head = head
        payload.resources.css = ArrayList(css.items)
        payload.resources.scripts = ArrayList(scripts.items)
        payload.clientModules = clientModules
        val reveal = root["_revealAfter"]
        if (reveal is FlightValue.Ref && reveal.ref.kind == FlightRef.Kind.PROMISE && !chunks.has(reveal.ref.id)) payload.awaitsReveal = true
        payload.isComplete = !sawPending
        return payload
    }

    // MARK: - Nodes

    private fun segment(value: FlightValue): Segment? = when (val v = chunks.unwrap(value)) {
        is FlightValue.Obj -> if (transport) Segment(unwrap(v.members["d"]).member("r"), unwrap(v.members["c"])) else null
        is FlightValue.Arr -> if (!transport) {
            Segment(v.items.firstOrNull() ?: FlightValue.Undefined, unwrap(if (v.items.size > 1) v.items[1] else null),
                if (v.items.size > 2) v.items[2] else FlightValue.Null)
        } else null
        else -> null
    }

    private fun unwrap(value: FlightValue?): FlightValue = if (value == null) FlightValue.Undefined else chunks.unwrap(value)

    /** A segment's output; a segment the payload has no output for is pending, like a slot the client would fetch. */
    private fun renderSegment(value: FlightValue, key: String, depth: Int, tree: FlightValue? = null, slot: Slot? = null): List<NNNode> {
        if (pendingBelow != null && depth > pendingBelow) return listOf(pendingNode("slot:$key"))
        return try {
            val segment = segment(value)
            val rsc = segment?.rsc ?: return listOf(pendingNode("slot:$key"))
            toNodes(rsc, Context(segment = segment, tree = tree, depth = depth, slot = slot))
        } catch (e: FlightFailure) {
            listOf(failNode(e))
        }
    }

    /** 16.4: the topmost segment with output. Partial navigations and prefetches omit the ancestors they share; below
     *  the root, that segment's output is wrapped in its marker (`segmentMarker`), so a partial response says where it
     *  goes. */
    private fun renderTopSegment(value: FlightValue, depth: Int, key: String = "", outer: Slot? = null): List<NNNode> = try {
        val slot = if (key.isEmpty() || key == "children") outer else Slot(key, depth)
        val segment = segment(value)
        when {
            segment == null -> emptyList()
            segment.rsc != null && (!pageOnly || (segmentName(value) as? FlightValue.Str)?.value == "__PAGE__") -> {
                val nodes = toNodes(segment.rsc, Context(segment = segment, depth = depth, slot = slot))
                if (depth == 0) nodes else listOf(segmentMarker(key, segmentName(value), depth, nodes))
            }
            segment.slots !is FlightValue.Arr -> emptyList()
            pageOnly && (segment.slots.items.size != 1 || slot != null) -> emptyList()
            else -> {
                var result: List<NNNode> = emptyList()
                for (entry in segment.slots.items) {
                    if (entry !is FlightValue.Arr || entry.items.size != 2) continue
                    val nodes = renderTopSegment(entry.items[1], depth + 1, entry.items[0].jsString, slot)
                    if (nodes.isNotEmpty()) { result = nodes; break }
                }
                result
            }
        }
    } catch (e: FlightFailure) {
        listOf(failNode(e))
    }

    /** A transport node's `s` (16.4): the segment's name, or `{n, t, k?}` for a dynamic one. */
    private fun segmentName(value: FlightValue?): FlightValue? {
        val node = settled(value) as? FlightValue.Obj ?: return null
        return settled(node.members["s"])
    }

    /** The boundary of a route segment: `<nn-segment slot depth segment param? type?>` around what the segment renders
     *  (template, error and loading boundaries, layout, page). Natively a `display: contents` wrapper that styles see
     *  through; the router swaps one segment's content and keeps the layouts above it (SPEC §4.2, §10.4). */
    private fun segmentMarker(slot: String, segment: FlightValue?, depth: Int, children: List<NNNode>): NNNode {
        val props = LinkedHashMap<String, NNValue>()
        props["slot"] = NNValue.Str(slot)
        props["depth"] = NNValue.Number(depth.toDouble())
        when (segment) {
            is FlightValue.Str -> props["segment"] = NNValue.Str(segment.value)
            is FlightValue.Arr -> { // 16.3 router state: [paramName, paramValue, type, …]
                props["segment"] = NNValue.Str((segment.items.firstOrNull() ?: FlightValue.Undefined).jsString)
                (segment.items.getOrNull(1) as? FlightValue.Str)?.let { props["param"] = NNValue.Str(it.value) }
                (segment.items.getOrNull(2) as? FlightValue.Str)?.let { props["type"] = NNValue.Str(it.value) }
            }
            is FlightValue.Obj -> { // 16.4 transport: {n, t, k?, s?}
                props["segment"] = NNValue.Str((segment.members["n"] ?: FlightValue.Undefined).jsString)
                (segment.members["k"] as? FlightValue.Str)?.let { props["param"] = NNValue.Str(it.value) }
                (segment.members["t"] as? FlightValue.Str)?.let { props["type"] = NNValue.Str(it.value) }
            }
            else -> {}
        }
        return NNNode.Element("nn-segment", null, props, children)
    }

    /** React's `<ViewTransition>`: `<nn-vt>` (a `display: contents` wrapper, like `nn-segment`) with the props that
     *  choose its animation (`name`, `enter`, `exit`, `update`, `share`, `default`: strings or objects keyed by transition
     *  type) and its key. The view transition engine (render/NNViewTransition) reads them on a navigation's commit. */
    private fun viewTransition(key: String?, props: Map<String, FlightValue>, ctx: Context): NNNode {
        val attrs = LinkedHashMap<String, NNValue>()
        for (name in VT_PROPS) props[name]?.let { attrs[name] = plain(it, ctx) }
        if (key != null) attrs["key"] = NNValue.Str(key)
        viewTransitionsSeen = true
        return NNNode.Element("nn-vt", key, attrs, toNodes(props["children"] ?: FlightValue.Undefined, ctx))
    }

    // MARK: - Cache Components fields (16.4)

    /** A transport node's identity and prefetch hints, recursively; slots whose node has not arrived are left out. */
    /** A node of the route tree came without its hints (`h`). */
    private var hintless = false

    private fun routeTree(value: FlightValue?): NNRouteTree? {
        val node = (settled(value) as? FlightValue.Obj)?.members ?: return null
        val s = node["s"] ?: return null
        val segment = settled(s) ?: return null
        val tree = NNRouteTree("", null, null, 0, ArrayList())
        val hints = node["h"]
        // NEXT-16.4-ONLY: the from164 branch
        if (hints is FlightValue.Number) tree.hints = hints.value.toInt().let { if (moduleMap.hints164) NNPrefetchHint.from164(it) else it } else hintless = true
        when (segment) {
            is FlightValue.Str -> tree.segment = segment.value
            is FlightValue.Obj -> {
                tree.segment = (segment.members["n"] ?: FlightValue.Undefined).jsString
                tree.paramType = (segment.members["t"] ?: FlightValue.Undefined).jsString
                tree.paramValue = segment.members["k"]?.stringValue
            }
            else -> return null
        }
        for (entry in slotEntries(node)) {
            if (entry !is FlightValue.Arr || entry.items.size != 2) continue
            val child = routeTree(entry.items[1]) ?: continue
            tree.slots.add(NNRouteTree.Slot(entry.items[0].jsString, child))
        }
        return tree
    }

    /** The params a response's segments and head read (vary-params-decoding.js): the root's `r` and every data node's
     *  `v`, async iterables of names (0: the search params, `?` here); only values in rows before byte `end` (a shell's
     *  part). Null when the root or a data node does not say (iOS twin). */
    private fun varyParams(root: FlightValue?, data: Map<String, FlightValue>, end: Int = Int.MAX_VALUE, pageEnd: Int = Int.MAX_VALUE, includeHead: Boolean = true): Set<String>? {
        fun items(value: FlightValue?, limit: Int = Int.MAX_VALUE): List<FlightValue>? =
            if (value is FlightValue.Ref && value.ref.path.isEmpty()) chunks.iterableValues(value.ref.id, minOf(end, limit)) else null
        val all = HashSet<String>()
        fun add(values: List<FlightValue>) { for (v in values) all.add(if (v is FlightValue.Number && v.value == 0.0) "?" else v.jsString) }
        add(items(root) ?: return null)
        fun walk(value: FlightValue?): Boolean {
            val node = (settled(value) as? FlightValue.Obj)?.members ?: return true
            val d = settled(node["d"])
            // (a segment the answer does not render, `{"r": null, "v": null}`: a navigation's answer from a segment down
            // keeps it; Next writes no entry for it)
            if (d is FlightValue.Obj && !(d.members["r"] == FlightValue.Null && d.members["v"] == FlightValue.Null)) {
                val page = (settled(node["s"]) as? FlightValue.Str)?.value == "__PAGE__"
                add(items(d.members["v"], if (page) pageEnd else Int.MAX_VALUE) ?: return false)
            }
            for (entry in slotEntries(node)) {
                if (entry is FlightValue.Arr && entry.items.size == 2 && !walk(entry.items[1])) return false
            }
            return true
        }
        val head = settled(data["h"])
        if (includeHead && head is FlightValue.Obj && head.members["v"] != null) add(items(head.members["v"]) ?: return null)
        return if (walk(data["t"])) all else null
    }

    /** Per-segment prefetch responses carry staleTime per data node: the topmost one's. */
    private fun segmentStaleTime(value: FlightValue?): Double? {
        val node = (settled(value) as? FlightValue.Obj)?.members ?: return null
        val data = settled(node["d"])
        if (data is FlightValue.Obj) {
            val s = data.members["s"]
            if (s != null && !s.isNullish) firstNumber(s)?.let { return it }
        }
        for (entry in slotEntries(node)) {
            if (entry !is FlightValue.Arr || entry.items.size != 2) continue
            segmentStaleTime(entry.items[1])?.let { return it }
        }
        return null
    }

    private fun slotEntries(node: Map<String, FlightValue>): List<FlightValue> =
        (settled(node["c"]) as? FlightValue.Arr)?.items ?: emptyList()

    /** The value of a reference whose row arrived (a settled promise), else null. */
    private fun settled(value: FlightValue?): FlightValue? {
        if (value == null) return null
        return try { chunks.unwrap(value) } catch (e: FlightFailure) { null }
    }

    /** `a`, the App Shell's byte length: a number (Next 16.4; null: the whole response, 0: unstaged), or the stage
     *  lengths (16.5: `[shell]`, `[shell, prefetch]`; `[]`: the whole response; no `a`: unstaged). Empty for the whole
     *  response or none (as 16.4's null; iOS twin). */
    private fun stageLengths(value: FlightValue?): List<Int> {
        // NEXT-16.4-ONLY: `a` as a number (firstNumber stays: the staleTime `s`)
        firstNumber(value)?.let { return listOf(it.toInt()) }
        var v = value
        var hops = 0
        while (v is FlightValue.Ref && v.ref.path.isEmpty() && chunks[v.ref.id] != null && chunks[v.ref.id] !is FlightChunkTable.Chunk.Stream) {
            if (++hops > 1000) return emptyList()
            v = try { chunks.value(v.ref.id) } catch (e: FlightFailure) { null }
        }
        val items = (settled(v) as? FlightValue.Arr)?.items ?: return emptyList()
        val lengths = ArrayList<Int>()
        for (item in items) lengths.add((settled(item) as? FlightValue.Number)?.value?.toInt() ?: break)
        return lengths
    }

    /** A number, or the last value of an async iterable so far (`s`, the staleTime: Next's resolveStaleAt). */
    private fun firstNumber(value: FlightValue?): Double? {
        var v = value
        var hops = 0
        while (v is FlightValue.Ref && v.ref.path.isEmpty()) {
            if (++hops > 1000) return null
            val id = v.ref.id
            if (chunks[id] is FlightChunkTable.Chunk.Stream) {
                return (chunks.lastStreamValue(id) as? FlightValue.Number)?.value
            }
            v = try { chunks.value(id) } catch (e: FlightFailure) { null }
        }
        return (settled(v) as? FlightValue.Number)?.value
    }

    private fun toNodes(value: FlightValue, ctx: Context): List<NNNode> {
        val out = ArrayList<NNNode>()
        render(value, ctx, out)
        return out
    }

    /** The references being rendered: one met again inside itself (an element row holding itself: no React server
     *  writes one, a hostile payload may) renders nothing; following it never ended (a stack overflow: the app crashed,
     *  where a browser's React throws a RangeError). A row referenced twice side by side renders twice. iOS: lockstep. */
    private val rendering = HashSet<Pair<Long, List<String>>>()

    /** Appends the nodes for any renderable value (arrays are flattened). */
    private fun render(value: FlightValue, ctx: Context, out: MutableList<NNNode>) {
        val entered = if (value is FlightValue.Ref) Pair(value.ref.id, value.ref.path) else null
        if (entered != null && !rendering.add(entered)) return
        try { renderValue(value, ctx, out) } finally { if (entered != null) rendering.remove(entered) }
    }

    private fun renderValue(value: FlightValue, ctx: Context, out: MutableList<NNNode>) {
        val v = try { chunks.unwrap(value) } catch (e: FlightFailure) { out.add(failNode(e)); return }
        when (v) {
            is FlightValue.Str -> if (v.value.isNotEmpty()) append(NNNode.Text(v.value), out)
            is FlightValue.Number -> append(NNNode.Text(FlightJSON.numberString(v.value)), out)
            is FlightValue.Tagged -> append(NNNode.Text(v.value), out)
            is FlightValue.Arr -> for (item in v.items) render(item, ctx, out)
            is FlightValue.Element -> renderElement(v.type, v.key, v.props, ctx, out)
            else -> {} // null, undefined, bool, object, symbol, clientModule, stream, binary, ref
        }
    }

    private fun renderElement(typeValue: FlightValue, key: String?, elementProps: Map<String, FlightValue>, ctx: Context, out: MutableList<NNNode>) {
        val type = try { chunks.unwrap(typeValue) } catch (e: FlightFailure) { out.add(failNode(e)); return }
        // a lazy type: a client module's long plain lists may be text, values for anything else
        val props = if (typeValue is FlightValue.Ref && type !is FlightValue.ClientModule) listValues(elementProps) else elementProps
        when {
            type is FlightValue.Str -> appendKeyed(key, out) { host(type.value, props, ctx, it) }
            type is FlightValue.Symbol && type.name == "react.suspense" ->
                out.add(NNNode.Suspense(toNodes(props["fallback"] ?: FlightValue.Undefined, ctx),
                    toNodes(props["children"] ?: FlightValue.Undefined, ctx), key))
            type is FlightValue.Symbol && type.name == "react.view_transition" -> out.add(viewTransition(key, props, ctx))
            type is FlightValue.ClientModule -> appendKeyed(key, out) { client(type.module, props, ctx, it) }
            // the type as written (a row reference stays one: an element row typed by itself ends in `rendering`)
            type is FlightValue.Element -> render(typeValue, ctx, out)
            else -> render(props["children"] ?: FlightValue.Undefined, ctx, out) // react.fragment, react.activity, …
        }
    }

    private fun host(tag: String, props: Map<String, FlightValue>, ctx: Context, out: MutableList<NNNode>) {
        // React DOM hoists these; natively they are side data, not views.
        when (tag) {
            "link" -> {
                val rel = props["rel"]?.stringValue
                val href = props["href"]?.stringValue
                if (rel == "stylesheet" && href != null) {
                    css.insert(href)
                } else if (rel == "icon" || rel == "apple-touch-icon") {
                    metadata.icons.add((props["href"] ?: FlightValue.Undefined).jsString)
                }
                keepInert(tag, props, ctx)
                return
            }
            "script" -> {
                props["src"]?.stringValue?.let { scripts.insert(it) }
                keepInert(tag, props, ctx)
                return
            }
            "title" -> if (!ctx.inSVG) {
                metadata.title = textOf(props["children"] ?: FlightValue.Undefined, ctx)
                keepInert(tag, props, ctx)
                return
            }
            "meta" -> {
                keepInert(tag, props, ctx)
                val content = (props["content"] ?: FlightValue.Undefined).jsString
                val name = props["name"]?.stringValue ?: props["property"]?.stringValue
                when {
                    name == "description" -> metadata.description = content
                    name == "viewport" -> metadata.viewport = content
                    // `theme-color` per color scheme (Next's viewport export): "theme-color (prefers-color-scheme: dark)"
                    name != null && name.isNotEmpty() -> {
                        val media = props["media"]?.stringValue ?: ""
                        metadata.other[if (media.isEmpty()) name else "$name $media"] = content
                    }
                }
                return
            }
            "style", "base" -> { // document boot applies the inline CSS from the installed head
                keepInert(tag, props, ctx)
                return
            }
            "head" -> { // the root layout's own <head>: its elements are the head's, nothing in it is shown
                toNodes(props["children"] ?: FlightValue.Undefined, ctx.copy(place = HeadPlace.HEAD))
                return
            }
            "noscript", "template" -> return
        }
        if (ctx.inHead) return render(props["children"] ?: FlightValue.Undefined, ctx, out) // <div hidden> around metadata
        val hidden = props["hidden"]
        if (hidden is FlightValue.Bool && hidden.value) return
        val rest = LinkedHashMap(props)
        val children = rest.remove("children") ?: FlightValue.Undefined
        val inner = if (tag == "svg") ctx.copy(inSVG = true) else ctx
        val lazy = lazyRows(children, inner)
        var nodes = if (lazy != null) listOf(NNNode.LazyRows(lazy)) else toNodes(children, inner)
        if (tag == "body" && headScripts.isNotEmpty()) { nodes = headScripts + nodes; headScripts = ArrayList() } // (nextScript)
        out.add(NNNode.Element(tag, null, plainProps(rest, ctx), nodes))
    }

    /** The children of a host element as unparsed rows, when they are a long list of static rows (see NNLazyRows). */
    private fun lazyRows(children: FlightValue, ctx: Context): NNLazyRows? {
        if (!lazyLists) return null
        val top = (try { chunks.unwrap(children) } catch (e: FlightFailure) { null }) as? FlightValue.Arr ?: return null
        fun count(values: List<FlightValue>): Int = values.sumOf { if (it is FlightValue.Arr) count(it.items) else 1 }
        if (count(top.items) < NNLazyRows.threshold) return null
        val items = ArrayList<FlightValue>()
        fun flatten(values: List<FlightValue>) {
            for (v in values) if (v is FlightValue.Arr) flatten(v.items) else items.add(v)
        }
        flatten(top.items)
        val scanner = FlightRowScanner(chunks, moduleMap)
        val keys = ArrayList<NNRowKey>()
        val kindOf = HashMap<String, Int>()
        val kinds = IntArray(items.size)
        val introducing = ArrayList<Int>() // rows using a client module first: parsed now, so `clientModules` keeps its order
        for ((i, item) in items.withIndex()) {
            val known = scanner.modules.size
            val key = scanner.key(item) ?: return null
            if (scanner.modules.size > known) introducing.add(i)
            val id = key.tag + "\u0000" + key.className
            val kind = kindOf.getOrPut(id) { keys.add(key); keys.size - 1 }
            kinds[i] = kind
        }
        if (!NNLazyRows.isHomogeneous(kinds.map { keys[it] })) return null
        val rowCtx = ctx.copy(templateChildren = null) // never used by static rows; would retain the tree around the list
        val row = { i: Int ->
            synchronized(lock) {
                val keeps = chunks.keepsParsedRows
                chunks.keepsParsedRows = false
                try { toNodes(items[i], rowCtx).firstOrNull() } finally { chunks.keepsParsedRows = keeps }
            }
        }
        for (i in introducing) row(i)
        madeLazyRows = true
        return NNLazyRows(kinds, keys, row)
    }

    private fun client(module: FlightModule, elementProps: Map<String, FlightValue>, ctx: Context, out: MutableList<NNNode>) {
        val r = moduleMap.resolve(module.id)
        val handling = if (r.path == null && r.builtin == null && r.internal == null) {
            classifyByShape(module, elementProps).also { if (byShape.add(module.id)) recognisedByShape?.invoke(module.id, module.exportName) }
        } else Handling.of(r.builtin, r.internal, module.exportName)
        // long plain lists as text: user components only
        val props = if (handling.kind == Kind.ISLAND) elementProps else listValues(elementProps)

        if (ctx.inHead) {
            when (handling.kind) {
                Kind.PASSTHROUGH, Kind.DROP -> return render(props["children"] ?: FlightValue.Undefined,
                    if (module.exportName == "MetadataBoundary") ctx.copy(place = if (metadataInHead) HeadPlace.HEAD else HeadPlace.BODY) else ctx, out)
                Kind.ISLAND -> {} // recorded like anywhere else (reference behaviour)
                else -> return
            }
        }
        when (handling.kind) {
            Kind.LAYOUT_ROUTER -> for (node in layoutRouter(props, ctx)) append(node, out)
            Kind.LOADING_BOUNDARY -> {
                // loading.tsx of the current segment, for the LayoutRouters inside
                val loading = props["loading"]
                val inner = if (loading != null && !loading.isNullish) ctx.copy(loading = loading) else ctx
                render(props["children"] ?: FlightValue.Undefined, inner, out)
            }
            Kind.TEMPLATE_OUTLET -> for (node in ctx.templateChildren ?: emptyList()) append(node, out)
            Kind.PASSTHROUGH -> if (module.exportName == "HTTPAccessFallbackBoundary") {
                for (node in httpAccessFallbackBoundary(props, ctx)) append(node, out)
            } else {
                render(props["children"] ?: FlightValue.Undefined, ctx, out)
            }
            Kind.DROP -> {
                reach(FlightValue.Obj(props)) // the metadata outlet's promise: React reads it
                // generateMetadata's redirect() / notFound() reject that promise: the outlet throws it inside the page, so
                // the boundaries around the page handle it as the page's own (layoutRouter)
                droppedRouterError(FlightValue.Obj(props), 0)?.let { out.add(it) }
            }
            Kind.CLIENT_PAGE, Kind.CLIENT_SEGMENT -> {
                // page.tsx / layout.tsx is itself "use client": props.Component is the real client reference.
                val component = try {
                    chunks.unwrap(props["Component"] ?: FlightValue.Undefined)
                } catch (e: FlightFailure) {
                    out.add(failNode(e))
                    return
                }
                if (component !is FlightValue.ClientModule) return
                val page = component.module
                val rest = LinkedHashMap(props)
                rest.remove("Component")
                val slots = rest.remove("slots")
                val children = if (handling.kind == Kind.CLIENT_SEGMENT) toNodes(slots?.member("children") ?: FlightValue.Undefined, ctx) else emptyList()
                // a client layout's other parallel slots (`@auth` → props.auth): Next's ClientSegmentRoot spreads `slots`
                // into its props; each renders as server children of the island, as any element prop
                if (handling.kind == Kind.CLIENT_SEGMENT) (slots?.let { runCatching { chunks.unwrap(it) }.getOrNull() } as? FlightValue.Obj)?.let { named ->
                    for ((key, value) in named.members) if (key != "children") rest[key] = value
                }
                out.add(clientNode(page, moduleMap.resolve(page.id).path, rest, children, ctx, null))
            }
            Kind.BUILTIN, Kind.ISLAND -> {
                val rest = LinkedHashMap(props)
                val builtin = if (handling.kind == Kind.BUILTIN) handling.builtin else null
                if (builtin == "next/script") return nextScript(module, r.path, props, ctx, out)
                val childValue = rest.remove("children") ?: FlightValue.Undefined
                val kids = if (builtin == null) arrayOfNulls<NNValue>(1) else null
                val children = if (kids != null) childNodes(childValue, ctx, kids) else toNodes(childValue, ctx)
                if (builtin == NNLucideIcon.builtin) return run { out.add(NNLucideIcon.svg(plainProps(rest, ctx), children)) }
                val node = clientNode(module, r.path, rest, children, ctx, builtin)
                val groups = kids?.get(0)
                out.add(if (groups != null && node is NNNode.Client) node.copy(props = node.props + (KIDS_KEY to groups)) else node)
            }
        }
    }

    /** `value`'s nodes; `kids[0]` the groups (KIDS_KEY) when it is an array with a child that renders
     *  something (iOS childNodes). */
    private fun childNodes(value: FlightValue, ctx: Context, kids: Array<NNValue?>): List<NNNode> {
        val top = (try { chunks.unwrap(value) } catch (e: FlightFailure) { null }) as? FlightValue.Arr ?: return toNodes(value, ctx)
        val out = ArrayList<NNNode>()
        val groups = ArrayList<NNValue>()
        var index = 0
        // nested arrays flattened, as Children.toArray does; a row met again inside itself ends as in `render`
        // (`rendering`: an array row holding itself overflowed the stack, reorder-followups-skeptic) (iOS: lockstep)
        fun add(items: List<FlightValue>, row: FlightValue) {
            val entered = if (row is FlightValue.Ref) Pair(row.ref.id, row.ref.path) else null
            if (entered != null && !rendering.add(entered)) return
            try { for (item in items) {
                val v = try { chunks.unwrap(item) } catch (e: FlightFailure) { null }
                if (v is FlightValue.Arr) { add(v.items, item); continue }
                val before = out.size
                render(item, ctx, out)
                val at = index++
                if (out.size == before) continue // nothing, or a string joined to the text before it
                val key = (v as? FlightValue.Element)?.key ?: at.toString() // (unkeyed: its place, as Children.toArray's `.0`)
                groups.add(NNValue.Arr(listOf(NNValue.Number((out.size - before).toDouble()), NNValue.Str(key))))
            } } finally { if (entered != null) rendering.remove(entered) }
        }
        add(top.items, value)
        if (groups.isNotEmpty()) kids[0] = NNValue.Arr(groups)
        return out
    }

    /** User client components also get `$nnDepth`: the depth of the segment whose layout or page renders them, for
     *  useSelectedLayoutSegment(s). */
    private fun clientNode(module: FlightModule, modulePath: String?, props: Map<String, FlightValue>, children: List<NNNode>,
                           ctx: Context, builtin: String?): NNNode {
        val ref = NNClientRef(module.id, modulePath, module.exportName, builtin)
        if (clientModuleKeys.add(module.key)) clientModules.add(ref)
        var rest = props
        val data = LinkedHashMap<String, NNValue>()
        if (builtin == null) { // a user component's long lists of plain data go to JS as they are: kept as their JSON text
            // (most are text already, read so by FlightJSONReader; these are the others: outlined, with Flight's `$$`…)
            for ((key, value) in props) {
                if (value !is FlightValue.Arr || value.items.size < JSON_LIST_MINIMUM) continue
                val text = plainText(value) ?: continue
                data[key] = NNValue.Tagged(JSON_TYPE, text)
            }
            if (data.isNotEmpty()) rest = props.filterKeys { it !in data }
        }
        val outer = erroredProp
        erroredProp = null
        val plain = plainProps(rest, ctx)
        val failed = erroredProp
        erroredProp = outer
        if (failed != null) return failNode(failed) // (the element throws the server's error)
        plain.putAll(data)
        if (builtin == null) {
            plain["\$nnDepth"] = NNValue.Number(ctx.depth.toDouble())
            ctx.slot?.let { plain["\$nnInSlot"] = NNValue.Arr(listOf(NNValue.Str(it.name), NNValue.Number(it.depth.toDouble()))) }
        }
        return NNNode.Client(ref, null, plain, children)
    }

    /** Props with the long plain lists the reader kept as text (FlightJSONReader's plainListText) read back as values. */
    private fun listValues(props: Map<String, FlightValue>): Map<String, FlightValue> =
        if (props.values.any { it is FlightValue.Tagged && it.type == JSON_TYPE }) props.mapValues { it.value.listValues } else props

    private val byShape = HashSet<String>()

    /** Without a module map, prod ids are opaque numbers: recognise Next internals by shapes and export names
     *  that only they have. */
    private fun classifyByShape(module: FlightModule, props: Map<String, FlightValue>): Handling {
        if (props["parallelRouterKey"] != null) {
            val template = props["template"]
            if (template is FlightValue.Element) {
                val t = try { chunks.unwrap(template.type) } catch (e: FlightFailure) { null }
                if (t is FlightValue.ClientModule) templateIds.add(t.module.key)
            }
            return Handling(Kind.LAYOUT_ROUTER)
        }
        if (templateIds.contains(module.key)) return Handling(Kind.TEMPLATE_OUTLET)
        return Handling(when (module.exportName) {
            "LoadingBoundaryProvider" -> Kind.LOADING_BOUNDARY
            "OutletBoundary", "ViewportBoundary", "MetadataBoundary", "RootLayoutBoundary", "IconMark" -> Kind.DROP
            "SegmentViewNode", "HTTPAccessFallbackBoundary" -> Kind.PASSTHROUGH
            "ClientPageRoot" -> Kind.CLIENT_PAGE
            "ClientSegmentRoot" -> Kind.CLIENT_SEGMENT
            else -> Kind.ISLAND
        })
    }

    /** Next's server tree has an HTTPAccessFallbackBoundary of its own only around a root layout with `children` and
     *  another slot (create-component-tree.js: "a hack to support unmatched parallel routes"): a slot's notFound() /
     *  forbidden() / unauthorized() is caught by no LayoutRouter (only `children` gets the fallbacks) and replaces the
     *  whole root layout with this boundary's fallback, the root layout around the root not-found (Chrome shows the 404,
     *  the `@children` page is not rendered). Other boundaries live inside LayoutRouter (`layoutRouter`). */
    private fun httpAccessFallbackBoundary(props: Map<String, FlightValue>, ctx: Context): List<NNNode> {
        val start = head.size
        val initial = metadata.copy(icons = ArrayList(metadata.icons), other = LinkedHashMap(metadata.other))
        val children = ArrayList<NNNode>()
        render(props["children"] ?: FlightValue.Undefined, ctx, children)
        val digest = routerErrorDigest(children)
        if (digest == null || !digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;")) return children
        val key = when (digest.substring("NEXT_HTTP_ERROR_FALLBACK;".length)) {
            "404" -> "notFound"
            "403" -> "forbidden"
            else -> "unauthorized"
        }
        val fallback = props[key]
        if (fallback == null || fallback.isNullish) return children
        // The rejected tree's head is unmounted too. Put the replacement
        // layout's title before the route metadata title (Swift twin).
        head.subList(start, head.size).clear()
        metadata.title = initial.title; metadata.description = initial.description; metadata.viewport = initial.viewport
        metadata.icons = initial.icons; metadata.other = initial.other
        head.add(NNHeadItem.robotsNoindex)
        val nodes = toNodes(fallback, ctx)
        if (head.drop(start).any { it.node.tag == "title" }) {
            val titles = head.take(start).filter { it.depth < 0 && it.node.tag == "title" }
            head.removeAll { it.depth < 0 && it.node.tag == "title" }
            head.addAll(titles)
        }
        return nodes
    }

    /** LayoutRouter renders the child segment for `parallelRouterKey` here, wrapped by its template. */
    private fun layoutRouter(props: Map<String, FlightValue>, ctx: Context): List<NNNode> {
        val key = props["parallelRouterKey"]?.let { if (it.isNullish) null else it.jsString } ?: "children"
        val childValue = ctx.segment?.child(key)
        // 16.3: the child's router state, [segment, {key: childState}, …]
        val state = settled(ctx.tree) as? FlightValue.Arr
        val childTree = if (state != null && state.items.size > 1) (settled(state.items[1]) as? FlightValue.Obj)?.members?.get(key) else null
        var child = renderSegment(childValue ?: FlightValue.Undefined, key, ctx.depth + 1, childTree,
            if (key == "children") ctx.slot else Slot(key, ctx.depth + 1))

        // redirect() / notFound() / forbidden() / unauthorized() thrown while rendering the child arrive as E rows
        // with well-known digests; Next catches them in boundaries inside each LayoutRouter.
        val digest = routerErrorDigest(child)
        if (digest != null) {
            val parts = digest.split(';')
            val part = { i: Int -> if (i < parts.size) parts[i] else "" }
            val redirect = redirectNode(digest)
            if (redirect != null) {
                child = listOf(redirect)
            } else { // NEXT_HTTP_ERROR_FALLBACK;404|403|401
                val fallbackKey = when (part(1)) {
                    "404" -> "notFound"
                    "403" -> "forbidden"
                    else -> "unauthorized"
                }
                val fallback = props[fallbackKey]
                if (fallback != null && !fallback.isNullish) {
                    child = toNodes(fallback, ctx)
                    head.add(NNHeadItem.robotsNoindex) // (Next's boundary renders it with the fallback)
                }
            }
        }
        // loading.tsx of this segment = Suspense fallback around its slots: [loadingRsc, styles, scripts] from a
        // LoadingBoundaryProvider (Next ≥ 16.3) or seed[2] (older payloads).
        val loadingValue = ctx.loading ?: ctx.segment?.loading
        if (loadingValue != null) {
            val loading = (try { chunks.unwrap(loadingValue) } catch (e: FlightFailure) { null }) as? FlightValue.Arr
            val fallback = loading?.items?.firstOrNull()
            if (fallback != null && !fallback.isNullish) child = listOf(NNNode.Suspense(toNodes(fallback, ctx), child))
        }
        // error.tsx of this segment (Next's ErrorBoundary, outside the loading boundary): an error thrown below and not
        // caught closer renders the error component; props.error is the caught error, its only child the error node.
        // The boundary keeps the component (`errorComponent`): a client component that throws while rendering renders it
        // in the segment's place too (NNScreen.showClientError).
        val error = props["error"]
        var errorComponent: NNValue? = null
        if (error != null) {
            val module = ((try { chunks.unwrap(error) } catch (e: FlightFailure) { null }) as? FlightValue.ClientModule)?.module
            val path = module?.let { moduleMap.resolve(it.id).path }
            if (module != null) errorComponent = NNValue.Obj(linkedMapOf("id" to NNValue.Str(module.id), "export" to NNValue.Str(module.exportName),
                "path" to (path?.let { NNValue.Str(it) } ?: NNValue.Null)))
            val caught = if (module != null) caughtError(child) else null
            if (module != null && caught != null) {
                val d = (caught as? NNNode.Error)?.digest
                child = listOf(clientNode(module, path, mapOf("error" to FlightValue.Tagged("Error", d ?: "")),
                    listOf(caught), ctx, null))
            }
        }
        // template: by default <RenderFromTemplateContext/>; a user template.tsx renders its own tree around it.
        val template = props["template"]
        var userTemplate = false
        if (template != null && !template.isNullish) {
            userTemplate = (settled(template) as? FlightValue.Element)?.props?.containsKey("children") != false
            child = toNodes(template, ctx.copy(templateChildren = child))
        }
        // the child segment's boundary, outermost (its template remounts with it)
        val name = if (transport) segmentName(childValue) else (settled(childTree) as? FlightValue.Arr)?.items?.firstOrNull()
        var marker = segmentMarker(key, name, ctx.depth + 1, child) as NNNode.Element
        if (errorComponent != null) marker = marker.copy(props = marker.props + ("errorComponent" to errorComponent))
        // (a user template.tsx around the content: a request that starts at this segment would lose it, NNRoutes.refetchDepth)
        if (userTemplate) marker = marker.copy(props = marker.props + ("template" to NNValue.Bool(true)))
        // an island below can throw notFound() / forbidden() / unauthorized() (next/navigation) while rendering: the
        // boundary keeps the fallbacks it renders then, by status (NNScreen.showClientError)
        run {
            val fallbacks = LinkedHashMap<String, NNValue>()
            for ((status, name) in listOf("404" to "notFound", "403" to "forbidden", "401" to "unauthorized")) {
                val f = props[name]
                if (f == null || f.isNullish) continue
                val shown = metadata.copy(icons = ArrayList(metadata.icons), other = LinkedHashMap(metadata.other)) // (kept, not shown: its <title> is not the page's)
                val shownHead = ArrayList(head)
                fallbacks[status] = NNValue.Nodes(toNodes(f, ctx))
                head = shownHead
                metadata.title = shown.title; metadata.description = shown.description; metadata.viewport = shown.viewport
                metadata.icons = shown.icons; metadata.other = shown.other
            }
            if (fallbacks.isNotEmpty()) marker = marker.copy(props = marker.props + ("httpFallbacks" to NNValue.Obj(fallbacks)))
        }
        return listOf(marker)
    }

    /** A head element (or an inline <script> / <style>) as an inert node with its HTML attributes, where Chrome's DOM
     *  has it: in the head when React hoists it (title, meta, link, base, an async script with a src, a style with href
     *  and precedence) or it is in the layout's <head> / the route's metadata; else in <body>. React's resources
     *  (stylesheet links, async scripts) are one element per href (`resourceKey`). Keep the decoded text of a hoisted style for
     *  document.head reads. It stays inert, the style table already applies its rules. `preload`: ReactDOM.preload's link (next/script), one per href. iOS's twin. */
    private fun keepInert(tag: String, props: Map<String, FlightValue>, ctx: Context, preload: Boolean = false) {
        fun attr(name: String) = settled(props[name])?.stringValue
        val hoisted = when (tag) {
            "script" -> isTruthy(settled(props["async"]) ?: FlightValue.Null) && attr("src") != null
            "style" -> attr("href") != null && attr("precedence") != null
            // React's isHostHoistableType: a link needs rel and href, a stylesheet link a precedence; else it stays in place
            "link" -> attr("rel") != null && !attr("href").isNullOrEmpty() && (attr("rel") != "stylesheet" || attr("precedence") != null)
            else -> true
        }
        val attrs = LinkedHashMap<String, NNValue>()
        for ((key, value) in props) {
            if (key == "children" || key == "dangerouslySetInnerHTML" || key.startsWith("on")) continue
            val name = when (key) {
                "className" -> "class"
                "htmlFor" -> "for"
                "httpEquiv" -> "http-equiv"
                "acceptCharset" -> "accept-charset"
                else -> key.lowercase()
            }
            when (val v = settled(value)) {
                is FlightValue.Str -> attrs[name] = NNValue.Str(v.value)
                is FlightValue.Number -> attrs[name] = NNValue.Str(FlightJSON.numberString(v.value))
                is FlightValue.Bool -> if (v.value) attrs[name] = NNValue.Str("")
                else -> {}
            }
        }
        // React's resources carry their precedence (a <style>'s href too) as data-* attributes at the end, the rest in
        // order (react-dom stylesheetPropsFromRawProps; a style resource's `data-href`): Chrome's DOM, so `outerHTML`
        // and `[data-precedence]` queries
        if (hoisted && (tag == "link" && attr("rel") == "stylesheet" || tag == "style")) {
            val href = if (tag == "style") attrs.remove("href") else null
            val precedence = attrs.remove("precedence")
            if (href != null) attrs["data-href"] = href
            if (precedence != null) attrs["data-precedence"] = precedence
        }
        val key = resourceKey(tag, attrs, preload)
        if (key != null && head.any { it.node.tag == tag && resourceKey(tag, it.node.props, true) == key }) return
        val text = settled(props["dangerouslySetInnerHTML"])?.member("__html")?.stringValue
            ?: settled(props["children"])?.stringValue
            ?: textOf(props["children"] ?: FlightValue.Undefined, ctx)
        val inBody = ctx.place?.let { it == HeadPlace.BODY } ?: (!ctx.inHead && !hoisted)
        head.add(NNHeadItem(NNNode.Element(tag, null, attrs, if (text.isEmpty()) emptyList() else listOf(NNNode.Text(text))),
            inBody, if (ctx.inHead) -1 else ctx.depth))
    }

    /** The key React dedupes a head element by (react-dom's getResource / preload), null for the rest: a stylesheet
     *  link with precedence by href, an async script by src, a `<style href precedence>` by href (its attributes as
     *  keepInert renamed them: `data-precedence`, `data-href`), ReactDOM.preload's link
     *  by href (it skips a preload link the document has). Other links are one element each (an icon and an
     *  apple-touch-icon of one URL, canonical and alternate of one URL: Chrome has both). iOS's twin. */
    private fun resourceKey(tag: String, attrs: Map<String, NNValue>, preload: Boolean): String? = when (tag) {
        "link" -> {
            val href = attrs["href"]?.string
            val rel = attrs["rel"]?.string
            if (href != null && rel != null && (rel == "stylesheet" && attrs["data-precedence"] != null || rel == "preload" && preload)) "$rel $href" else null
        }
        "script" -> if (attrs["async"] != null) attrs["src"]?.string else null
        "style" -> if (attrs["data-precedence"] != null) attrs["data-href"]?.string else null
        else -> null
    }

    /** next/script in the app router (next/dist/client/script.js), as Chrome's DOM has it once Next's runtime ran:
     *  React's preload of its src in the head (beforeInteractive, afterInteractive) and the `<script>` Next adds with its
     *  props as attributes and `data-nscript` (in the head for beforeInteractive, else in <body>). (What runs it:
     *  nextScript.) iOS's twin. */
    /** next/script: its elements kept inert as Chrome's DOM has them (keepNextScript); `afterInteractive` (the default)
     *  and `lazyOnload` scripts run in JS, as an island of next/script's shim (runtime/shims/next-script.js: Next's
     *  client loader) with the inline code as its `children` text (never shown). One in the layout's <head> (park-ui's
     *  analytics) goes first in <body>: what the head holds is never shown, and Chrome runs it from <body> too. iOS's twin. */
    private fun nextScript(module: FlightModule, modulePath: String?, props: Map<String, FlightValue>, ctx: Context, out: MutableList<NNNode>) {
        keepNextScript(props, ctx)
        val strategy = settled(props["strategy"])?.stringValue ?: "afterInteractive"
        val rest = LinkedHashMap(props)
        val children = rest.remove("children") ?: FlightValue.Undefined
        if (strategy != "afterInteractive" && strategy != "lazyOnload") {
            out.add(clientNode(module, modulePath, rest, toNodes(children, ctx), ctx, "next/script"))
            return
        }
        val text = textOf(children, ctx)
        if (text.isNotEmpty()) rest["children"] = FlightValue.Str(text)
        val node = clientNode(module, modulePath, rest, emptyList(), ctx, null)
        if (ctx.inHead || ctx.place == HeadPlace.HEAD) headScripts.add(node) else out.add(node)
    }

    private fun keepNextScript(props: Map<String, FlightValue>, ctx: Context) {
        val strategy = settled(props["strategy"])?.stringValue ?: "afterInteractive"
        if (strategy == "worker") return
        val src = settled(props["src"])?.stringValue
        if (src != null && (strategy == "beforeInteractive" || strategy == "afterInteractive")) {
            val link = linkedMapOf<String, FlightValue>("rel" to FlightValue.Str("preload"), "as" to FlightValue.Str("script"), "href" to FlightValue.Str(src))
            for (key in listOf("integrity", "crossOrigin")) props[key]?.let { link[key] = it }
            keepInert("link", link, ctx.copy(place = HeadPlace.HEAD), preload = true)
        }
        // its `stylesheets`: ReactDOM.preinit's links (as: "style") in the head, as React renders them (not applied)
        (settled(props["stylesheets"]) as? FlightValue.Arr)?.items?.forEach { sheet ->
            val href = (sheet as? FlightValue.Str)?.value ?: return@forEach
            keepInert("link", linkedMapOf("rel" to FlightValue.Str("stylesheet"), "href" to FlightValue.Str(href), "precedence" to FlightValue.Str("default")), ctx.copy(place = HeadPlace.HEAD))
        }
        val attrs = LinkedHashMap(props)
        for (key in listOf("strategy", "stylesheets", "onLoad", "onReady", "onError")) attrs.remove(key)
        attrs["data-nscript"] = FlightValue.Str(strategy)
        keepInert("script", attrs, ctx.copy(place = if (strategy == "beforeInteractive") HeadPlace.HEAD else HeadPlace.BODY))
    }

    private fun textOf(value: FlightValue, ctx: Context): String {
        val sb = StringBuilder()
        for (node in toNodes(value, ctx.copy(inHead = false))) if (node is NNNode.Text) sb.append(node.value)
        return sb.toString()
    }

    // MARK: - Props

    /** Props → [NNValue]; elements inside props (fallbacks, icons, …) become [NNValue.Nodes]. */
    private fun plainProps(props: Map<String, FlightValue>, ctx: Context): LinkedHashMap<String, NNValue> {
        val out = LinkedHashMap<String, NNValue>(props.size * 2)
        for ((k, v) in props) {
            val p = plain(v, ctx)
            if (p === NNValue.Undefined) continue
            out[k] = p
        }
        return out
    }

    private fun plain(value: FlightValue, ctx: Context): NNValue { val via = entering; entering = null; return when (value) {
        FlightValue.Null -> NNValue.Null
        FlightValue.Undefined -> NNValue.Undefined
        is FlightValue.Bool -> NNValue.Bool(value.value)
        is FlightValue.Number -> NNValue.Number(value.value)
        is FlightValue.Str -> NNValue.Str(value.value)
        is FlightValue.Arr -> if (value.items.isEmpty()) NNValue.Arr(emptyList()) else converting(value, via) { NNValue.Arr(value.items.map { plain(it, ctx) }) }
        is FlightValue.Obj -> if (value.members.isEmpty()) NNValue.Obj(plainProps(value.members, ctx)) else converting(value, via) { NNValue.Obj(plainProps(value.members, ctx)) }
        is FlightValue.Element -> NNValue.Nodes(toNodes(value, ctx))
        is FlightValue.Ref -> plainRef(value.ref, ctx)
        is FlightValue.Symbol -> NNValue.Tagged("Symbol", value.name)
        is FlightValue.Tagged -> NNValue.Tagged(value.type, value.value)
        is FlightValue.ClientModule -> NNValue.Tagged("ClientReference", value.module.key)
        FlightValue.Stream -> NNValue.Tagged("Stream", "")
        is FlightValue.Binary -> NNValue.Tagged("Binary", value.tag.toChar().toString())
    } }

    private fun refKey(r: FlightRef) = (listOf(r.id.toString(16)) + r.path).joinToString(":")

    /** [value] (a parsed object or array) converted on the open stack. Met again inline while open (a copy of an object
     *  that holds it: `{a, b}` with `a.b = b`, `b.a = a`, prop `b` refers to `a:b`, whose `a` holds `b` inline) it is a
     *  `Cycle` to it, keyed by the reference it was entered through; closed on, it carries `$nnId` (an array as
     *  `{"$nnId", "$nnArr"}`: islands.js). iOS: FlightTreeBuilder.swift converting (lockstep). */
    private inline fun converting(value: FlightValue, via: FlightRef?, convert: () -> NNValue): NNValue {
        val i = openObjects.indexOfLast { it === value }
        if (i >= 0) (openKeys[i] ?: openVia[i]?.let(::refKey))?.let { openKeys[i] = it; return NNValue.Tagged("Cycle", it) }
        openObjects.add(value); openKeys.add(null); openVia.add(via)
        var key: String? = null
        val out = try { convert() } finally { val n = openObjects.size - 1; openObjects.removeAt(n); openVia.removeAt(n); key = openKeys.removeAt(n) }
        val k = key ?: return out
        return if (out is NNValue.Obj) NNValue.Obj(out.members + ("\$nnId" to NNValue.Str(k))) else NNValue.Obj(linkedMapOf("\$nnId" to NNValue.Str(k), "\$nnArr" to out))
    }

    private fun plainRef(r: FlightRef, ctx: Context): NNValue = try {
        val v = chunks.deref(r)
        when (r.kind) {
            FlightRef.Kind.SERVER -> serverReference(chunks.unwrap(v))
            FlightRef.Kind.MAP -> NNValue.Tagged("Map", plain(v, ctx).flightJSON.text)
            FlightRef.Kind.SET -> NNValue.Tagged("Set", plain(v, ctx).flightJSON.text)
            FlightRef.Kind.FORM_DATA -> NNValue.Tagged("FormData", plain(v, ctx).flightJSON.text)
            FlightRef.Kind.ITERATOR -> NNValue.Tagged("Iterator", plain(v, ctx).flightJSON.text)
            FlightRef.Kind.BLOB -> NNValue.Tagged("Blob", "")
            FlightRef.Kind.ERROR -> NNValue.Tagged("Error", "")
            FlightRef.Kind.LAZY -> NNValue.Nodes(toNodes(v, ctx))
            FlightRef.Kind.PROMISE -> promise(r, mapOf("status" to NNValue.Str("fulfilled"), "value" to plain(v, ctx)))
            FlightRef.Kind.MODEL, FlightRef.Kind.DEBUG -> {
                // (the key string only for a cycle: lists of cards reference their items by path, 50k references a page)
                val key = { refKey(r) }
                val i = openObjects.indexOfLast { it === v }
                if (i >= 0) { val k = openKeys[i] ?: key(); openKeys[i] = k; NNValue.Tagged("Cycle", k) } // (a value being converted)
                else if (expanding.any { it.id == r.id && it.path == r.path }) { val k = key(); cycled.add(k); NNValue.Tagged("Cycle", k) } else {
                    expanding.add(r); entering = r
                    val out = try { plain(v, ctx) } finally { expanding.removeAt(expanding.size - 1) }
                    if (cycled.isNotEmpty() && out is NNValue.Obj && cycled.remove(key())) NNValue.Obj(out.members + ("\$nnId" to NNValue.Str(key()))) else out
                }
            }
        }
    } catch (e: FlightFailure) {
        when (e) {
            is FlightFailure.Pending -> {
                sawPending = true
                if (!chunks.has(e.id)) missedRow = true
                if (r.kind == FlightRef.Kind.PROMISE) promise(r, mapOf("status" to NNValue.Str("pending")))
                else NNValue.Tagged("Pending", java.lang.Long.toString(e.id, 16))
            }
            is FlightFailure.Error -> if (r.kind == FlightRef.Kind.PROMISE) {
                val reason = linkedMapOf<String, NNValue>("message" to NNValue.Str(e.errorMessage ?: e.digest ?: "server error"))
                e.digest?.let { reason["digest"] = NNValue.Str(it) }
                promise(r, mapOf("status" to NNValue.Str("rejected"), "reason" to NNValue.Obj(reason)))
            } else if (r.kind == FlightRef.Kind.LAZY) {
                // a lazy element (\$L) throws only where it is rendered (React's createLazyChunkWrapper): the error
                // node in its place; a model reference errors the element that holds it (React taint)
                NNValue.Nodes(listOf(failNode(e)))
            } else {
                if (erroredProp == null) erroredProp = e
                NNValue.Tagged("Error", e.digest ?: "")
            }
        }
    }

    /** A `$@` reference (a Promise a Server Component passed unawaited): `{"$nnPromise": "<row>", status, value |
     *  reason}`, revived as a thenable `use()` reads (runtime/promises.js, keyed per screen); a pending one settles in a
     *  later snapshot of the stream. iOS: FlightTreeBuilder.swift promise (lockstep). */
    private fun promise(r: FlightRef, state: Map<String, NNValue>): NNValue =
        NNValue.Obj(state + ("\$nnPromise" to NNValue.Str(java.lang.Long.toString(r.id, 16))))

    /** `{id, bound}` (`$h` row): `ServerAction` = id, or `BoundServerAction` = "id\n" + the bound arguments as the
     *  JSON React's encodeReply sends back (what a form needs for `$ACTION_REF_…`, and an island to call it). */
    private fun serverReference(row: FlightValue): NNValue {
        val id = row.member("id").stringValue ?: ""
        val bound = chunks.unwrap(row.member("bound"))
        if (bound !is FlightValue.Arr || bound.items.isEmpty()) return NNValue.Tagged("ServerAction", id)
        return NNValue.Tagged("BoundServerAction", id + "\n" + reply(bound).text)
    }

    /** Plain values in the reply encoding (the `$` encodings the server emits too); other values (elements,
     *  streams…) are not supported as bound arguments and become undefined. */
    private fun reply(value: FlightValue): FlightJSON = when (val v = chunks.unwrap(value)) {
        FlightValue.Null -> FlightJSON.Null
        is FlightValue.Bool -> FlightJSON.Bool(v.value)
        is FlightValue.Number -> FlightJSON.Number(v.value)
        is FlightValue.Str -> FlightJSON.Str(if (v.value.startsWith("$")) "$" + v.value else v.value)
        is FlightValue.Tagged -> when (v.type) {
            "Date" -> FlightJSON.Str("\$D" + v.value)
            "BigInt" -> FlightJSON.Str("\$n" + v.value)
            "Number" -> FlightJSON.Str("$" + v.value)
            else -> FlightJSON.Str("\$undefined")
        }
        is FlightValue.Arr -> FlightJSON.Arr(v.items.map { reply(it) })
        is FlightValue.Obj -> {
            val out = LinkedHashMap<String, FlightJSON>()
            for ((k, x) in v.members) out[k] = reply(x)
            FlightJSON.Obj(out)
        }
        else -> FlightJSON.Str("\$undefined")
    }

    // MARK: - Helpers

    /** Values the tree does not render but React reads (a dropped boundary's children: the metadata outlet's `$@`
     *  promise; row 0's router fields): a row they reference that never came is a `missedRow` too, as React's client
     *  rejects such a chunk with "Connection closed." when it is read after the stream closed (react-server-dom's
     *  `getChunk` once `_closed`), and the nearest error boundary shows. Dev's debug rows are not followed. */
    private fun reach(value: FlightValue) {
        when (value) {
            is FlightValue.Arr -> value.items.forEach { reach(it) }
            is FlightValue.Obj -> value.members.values.forEach { reach(it) }
            is FlightValue.Element -> { reach(value.type); value.props.values.forEach { reach(it) } }
            is FlightValue.Ref -> {
                val r = value.ref
                if (r.kind == FlightRef.Kind.DEBUG || !reached.add(r.id)) return
                if (!chunks.has(r.id)) { missedRow = true; return }
                val v = try { chunks.value(r.id) } catch (e: FlightFailure) { return }
                reach(v)
            }
            else -> {}
        }
    }

    /** The first redirect() / notFound() / forbidden() / unauthorized() row, or app error (`isAppDigest`), a dropped
     *  boundary's children reference (the metadata outlet's `$@` promise when generateMetadata threw), as an error
     *  node; null without one.
     *  iOS: FlightTreeBuilder.swift droppedRouterError (lockstep). */
    private fun droppedRouterError(value: FlightValue, depth: Int): NNNode? {
        if (depth >= 8) return null
        return when (value) {
            is FlightValue.Arr -> value.items.firstNotNullOfOrNull { droppedRouterError(it, depth) }
            is FlightValue.Obj -> value.members.keys.sorted().firstNotNullOfOrNull { droppedRouterError(value.members[it]!!, depth) }
            is FlightValue.Element -> value.props.keys.sorted().firstNotNullOfOrNull { droppedRouterError(value.props[it]!!, depth) }
            is FlightValue.Ref -> {
                if (value.ref.kind == FlightRef.Kind.DEBUG) return null
                try {
                    droppedRouterError(chunks.value(value.ref.id), depth + 1)
                } catch (e: FlightFailure) {
                    // (an app's own error too, a numeric digest: generateMetadata's throw reaches the page's error.tsx or
                    // global-error.js, as Next's outlet rethrows it inside the page; not Next's internal digests)
                    if (e is FlightFailure.Error && e.digest != null && (isRouterDigest(e.digest) || isAppDigest(e.digest)))
                        NNNode.Error(java.lang.Long.toString(e.id, 16), e.digest, e.errorMessage) else null
                }
            }
            else -> null
        }
    }

    private fun failNode(failure: FlightFailure): NNNode = when (failure) {
        is FlightFailure.Pending -> {
            if (!chunks.has(failure.id)) missedRow = true
            pendingNode(java.lang.Long.toString(failure.id, 16))
        }
        is FlightFailure.Error -> NNNode.Error(java.lang.Long.toString(failure.id, 16), failure.digest, failure.errorMessage)
    }

    private fun pendingNode(chunk: String): NNNode {
        sawPending = true
        return NNNode.Pending(chunk)
    }

    /** React keys (tuple slot 2) stay on a lone host/client result, for native reconciliation across refetches
     *  (HMR/OTA). Unkeyed elements, the common case, render straight into `out`. */
    private inline fun appendKeyed(key: String?, out: MutableList<NNNode>, render: (MutableList<NNNode>) -> Unit) {
        if (key == null) return render(out)
        val nodes = ArrayList<NNNode>()
        render(nodes)
        if (nodes.size == 1) {
            when (val n = nodes[0]) {
                is NNNode.Element -> nodes[0] = NNNode.Element(n.tag, key, n.props, n.children)
                is NNNode.Client -> nodes[0] = NNNode.Client(n.ref, key, n.props, n.children)
                else -> {}
            }
        }
        for (node in nodes) append(node, out)
    }

    companion object {
        /** The props key (native only: NNTreeRenderer takes it out) of a client component's server children by the
         *  React child that rendered them, `[[nodeCount, key], …]`, when two or more render something: each becomes its
         *  own slot in JS (NNIslandScreen), so `Children.toArray` / `map` / `count` see them one by one, as on the web.
         *  A server component's fragment is one child. iOS: FlightTreeBuilder.kidsKey. */
        const val KIDS_KEY = "\$nnKids"
        private val VT_PROPS = arrayOf("name", "enter", "exit", "update", "share", "default")
        /** Some payload had a `<ViewTransition>`: navigations look for boundaries from then on (an app without any pays nothing). */
        @Volatile @JvmStatic var viewTransitionsSeen = false
        /** exact-rules: Next's own client modules are recognised by the module map (their path below next/dist: Next's
         *  client reference manifest, NNModuleMap's table). A client module the map does not have (a payload parsed
         *  without the deployment's map, or of another build) falls back to classifyByShape: called once per module id
         *  and payload; the dev client logs a warning (NNDevClient), the Flight tests check it never happens with a
         *  build's own map. iOS: FlightTreeBuilder.recognisedByShape (lockstep). */
        @Volatile @JvmStatic var recognisedByShape: ((id: String, exportName: String) -> Unit)? = null

        /** Adjacent strings are separate React children but one text run natively. */
        private fun append(node: NNNode, out: MutableList<NNNode>) {
            val previous = out.lastOrNull()
            if (node is NNNode.Text && previous is NNNode.Text) {
                out[out.size - 1] = NNNode.Text(previous.value + node.value)
            } else {
                out.add(node)
            }
        }

        fun isRouterDigest(digest: String) = digest.startsWith("NEXT_REDIRECT;") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;")

        /** An app's own server error: Next's digest is a hash of it (digits); its internal ones are names. */
        fun isAppDigest(digest: String) = digest.isNotEmpty() && digest.all { it in '0'..'9' }

        /** First redirect / HTTP-fallback digest in a subtree, not crossing Suspense (those resolve independently). */
        /** The redirect node of a `NEXT_REDIRECT;replace;/about;307;` digest (the URL may hold `;`: Next's
         *  getURLFromRedirectError), else null. */
        fun redirectNode(digest: String): NNNode.Redirect? {
            val parts = digest.split(';')
            if (parts[0] != "NEXT_REDIRECT") return null
            val part = { i: Int -> if (i < parts.size) parts[i] else "" }
            return NNNode.Redirect(if (parts.size > 4) parts.subList(2, parts.size - 2).joinToString(";") else part(2), part(1),
                NNSwift.int(if (parts.size > 4) parts[parts.size - 2] else part(3))?.toInt() ?: 0)
        }

        fun routerErrorDigest(nodes: List<NNNode>): String? {
            for (node in nodes) {
                when (node) {
                    is NNNode.Error -> if (node.digest != null && isRouterDigest(node.digest)) return node.digest
                    is NNNode.Element -> routerErrorDigest(node.children)?.let { return it }
                    is NNNode.Client -> routerErrorDigest(node.children)?.let { return it }
                    // Suspense catches no errors: notFound() in an async child behind <Suspense> reaches the boundary
                    is NNNode.Suspense -> routerErrorDigest(node.children)?.let { return it }
                    else -> {}
                }
            }
            return null
        }

        /** redirect() / notFound() / forbidden() / unauthorized() or an error an error boundary catches, in `nodes`: what
         *  the LayoutRouter above a segment handles, which an answer that starts below it lacks (NNNavigator.refresh;
         *  iOS FlightTreeBuilder.unhandledError). */
        fun unhandledError(nodes: List<NNNode>): Boolean = routerErrorDigest(nodes) != null || caughtError(nodes) != null

        /** The first error an error boundary around `nodes` catches: not redirect() / notFound() / forbidden() /
         *  unauthorized() (the router's), not inside a boundary that caught it already; Suspense content included. */
        fun caughtError(nodes: List<NNNode>): NNNode? {
            for (node in nodes) {
                when (node) {
                    is NNNode.Error -> {
                        if (node.digest != null && isRouterDigest(node.digest)) continue
                        return node
                    }
                    is NNNode.Client -> {
                        if (isErrorFallback(node.props)) continue
                        caughtError(node.children)?.let { return it }
                    }
                    is NNNode.Element -> caughtError(node.children)?.let { return it }
                    is NNNode.Suspense -> caughtError(node.children)?.let { return it }
                    else -> {}
                }
            }
            return null
        }

        private fun isErrorFallback(props: Map<String, NNValue>): Boolean {
            val e = props["error"]
            return e is NNValue.Tagged && e.type == "Error"
        }

        /** The error an error.tsx client node shows (an error boundary that caught one), else null. */
        fun caughtError(props: Map<String, NNValue>, children: List<NNNode>): Pair<String?, String?>? {
            if (!isErrorFallback(props) || children.size != 1) return null
            val e = children[0] as? NNNode.Error ?: return null
            return e.digest to e.message
        }

        private fun isTruthy(v: FlightValue): Boolean = when (v) {
            FlightValue.Null, FlightValue.Undefined -> false
            is FlightValue.Bool -> v.value
            is FlightValue.Number -> v.value != 0.0
            is FlightValue.Str -> v.value.isNotEmpty()
            else -> true
        }
    }
}

/** Insertion-ordered list without duplicates (the reference's `Set` of URLs). */
private class UniqueList {
    val items = ArrayList<String>()
    private val seen = HashSet<String>()

    fun insert(s: String) {
        if (seen.add(s)) items.add(s)
    }
}

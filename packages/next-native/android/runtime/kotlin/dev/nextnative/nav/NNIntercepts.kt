// Modal routes on Android (step A1): the app's intercepting
// routes (manifest `routing.intercepts`: Next's `Next-Url`-conditional rewrites, from the compiler) matched as the
// server matches them, the twin of NNRouteTable.intercept (iOS), and the tree a modal page shows. A soft navigation an
// intercepting route catches swaps the slot's boundary (the interception route's `@modal`) into the page shown, in
// place (app/NNNavigator.pushSlot, as iOS); where that page cannot take it (a presentation the config names, a modal or
// presented screen) it opens a screen whose tree is the page under it with the slot's content put in (`withSlot`).
// Hard navigations (cold launch, deep links) are never intercepted: the full page.

package dev.nextnative.nav

import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload
import java.util.regex.Pattern

object NNIntercepts {
    /** A soft navigation an intercepting route catches: its path (`/(.)photos/1`, the bundled prerender), its slot, the
     *  depth of the slot's boundary (the host layout's + 1) and the host layout's path (`/gallery`): the `Next-Url` of
     *  navigations from the modal (Next's computeChangedPath stops at the interception segment). */
    class Interception(val destination: String, val page: String, val slot: String, val depth: Int, val host: String,
                       val segments: List<Segment>? = null)

    /** One segment of an interception route's tree outside a slot (`inPlace`): a directory (`templates`, `(..)showcase`),
     *  or a param's name with its value and Next's type (`c`, `di(.)`). The `__PAGE__` segment is left out. */
    data class Segment(val name: String, val param: String? = null, val type: String? = null)

    private class Rule(val path: Pattern, val nextUrl: Pattern, val destination: String, val page: String, val slot: String,
                       val depth: Int, val host: String, val dirs: List<String>?) { val inPlace get() = dirs != null }

    /** The rules of the last manifest (by identity: a dev bundle reload brings a new one). */
    @Volatile private var compiled: Pair<Map<String, Any?>, List<Rule>>? = null

    private fun rules(manifest: Map<String, Any?>): List<Rule> {
        compiled?.let { (m, rules) -> if (m === manifest) return rules }
        val routing = NNJSON.asObject(manifest["routing"])
        // a rule of a shape this runtime does not read (another compiler) is dropped, never the manifest; a deployment
        // built before 2026-10-13 (modal-slim) names the host layout's directories instead of its depth and path
        val rules = (NNJSON.asObjectList(routing?.get("intercepts")) ?: emptyList()).mapNotNull { r ->
            try {
                val dirs = (r["host"] as? List<*>)?.map { it as String }
                val host = dirs?.let { d -> "/" + d.filter { !it.startsWith("(") }.joinToString("/") } ?: r["host"] as String
                Rule(Pattern.compile(safeGroups(r["regex"] as String)), Pattern.compile("^(?:" + safeGroups(r["nextUrl"] as String) + ")$"), r["destination"] as String,
                    r["page"] as String, r["slot"] as String, (r["depth"] as? Number)?.toInt() ?: (dirs!!.size + 1), host, (r["dirs"] as? List<*>)?.map { it as String })
            } catch (e: Exception) { null }
        }
        compiled = manifest to rules
        return rules
    }

    /** The intercepting route that catches a soft navigation to `route` from a page whose path is `nextUrl` (Next's
     *  `Next-Url`), into a parallel slot; null: a normal navigation. `inPlace`: the rule of an interception directory
     *  outside a slot instead (`app/templates/(..)showcase/[...slug]`, a `children` rule with its `dirs`): the server's
     *  answer to `Next-Url` is the interception route's whole page, shown in place of the URL's (next-conformance-2).
     *  The first rule that matches decides, as the server applies the rewrites (iOS NNRouteTable.intercept). */
    fun intercept(manifest: Map<String, Any?>, route: String, nextUrl: String, inPlace: Boolean = false): Interception? {
        val all = rules(manifest)
        if (all.isEmpty()) return null
        // (both after the app's proxy rewrite, as the server matches them: iOS NNRouteTable.intercept)
        val routes = NNRoutes.of(manifest)
        val path = routes.proxyPath(route)
        val from = routes.proxyPath(nextUrl)
        for (r in all) {
            if (r.slot == "children" && !r.inPlace) continue // (a compiler without `dirs`: the full page)
            val m = r.path.matcher(path)
            val h = r.nextUrl.matcher(from)
            if (!m.find() || !h.matches()) continue
            if ((r.slot == "children") != inPlace) return null
            // the destination's params (`:nxtPid`, `:nxtPpath+`) from the path's or the `Next-Url`'s named groups; the
            // host's (`/[locale]/settings`) from the `Next-Url`'s (`nxtPlocale`), an empty optional catch-all left out
            val out = KEY.replace(r.destination) { k -> k.groupValues[1].let { group(m, it) ?: group(h, it) ?: "" } }
            // (Next's group names drop non-word characters: `[user-id]` is `nxtPuserid`)
            val host = PARAM.replace(r.host) { group(h, "nxtP" + it.groupValues[1].replace(NON_WORD, "")) ?: "" }.replace(Regex("/{2,}"), "/")
            val segments = r.dirs?.let { segments(it) { name -> group(m, name) ?: group(h, name) } }
            return Interception(trimSlash(out), r.page, r.slot, r.depth, trimSlash(host), segments)
        }
        return null
    }

    /** The segments of an interception route outside a slot, as the server's tree names them (iOS
     *  NNRouteTable.interceptionSegments): a directory as is, a param with its value from the rule's named groups
     *  (`nxtP<name>`; `nxtI<name>` and the type `di(.)` / `ci(..)` for a param that carries the marker, `(.)[id]`). */
    fun segments(dirs: List<String>, value: (String) -> String?): List<Segment> = dirs.map { dir ->
        val marker = listOf("(..)(..)", "(...)", "(..)", "(.)").firstOrNull { dir.startsWith(it) && dir.startsWith("[", it.length) } ?: ""
        val rest = dir.substring(marker.length)
        val kind = when {
            rest.startsWith("[[...") && rest.endsWith("]]") -> Triple("oc", 5, 2)
            rest.startsWith("[...") && rest.endsWith("]") -> Triple("c", 4, 1)
            rest.startsWith("[") && rest.endsWith("]") -> Triple("d", 1, 1)
            else -> null
        }
        if (kind == null) Segment(dir) else {
            val name = rest.substring(kind.second, rest.length - kind.third)
            val key = (if (marker.isEmpty()) "nxtP" else "nxtI") + name.filter { it.isLetterOrDigit() || it == '_' }
            Segment(name, value(key) ?: "", if (marker.isEmpty()) kind.first else kind.first + "i" + marker)
        }
    }

    /** What next/navigation's hooks report on a page an interception outside a slot shows (Next's getSelectedParams over
     *  the interception route's tree): its params (catch-alls as lists) and segment values. */
    fun hookState(segments: List<Segment>): Pair<Map<String, Any>, List<String>> {
        val params = LinkedHashMap<String, Any>()
        for (s in segments) {
            val type = s.type ?: continue
            val v = s.param ?: continue
            if (type.startsWith("c") || type == "oc") { if (v.isNotEmpty()) params[s.name] = v.split('/') } else params[s.name] = v
        }
        return params to segments.map { it.param ?: it.name }
    }

    private val KEY = Regex(""":([A-Za-z0-9_]+)[*+?]?""")
    private val PARAM = Regex("""\[\[?(?:\.\.\.)?([^\]]+)]]?""")
    private val NON_WORD = Regex("""\W""")
    private fun trimSlash(p: String) = if (p.length > 1) p.trimEnd('/') else p

    private fun group(m: java.util.regex.Matcher, name: String): String? = try { m.group(safeGroup(name)) } catch (e: IllegalArgumentException) { null }

    /** A named group of Next's rules as Java accepts it (letters and digits only): Next names groups after the params
     *  (`nxtPfoo_id` for `[foo_id]`, JavaScript allows `_`), which Pattern refuses, so the rule was dropped. Reversible:
     *  `Z` → `ZZ`, `_` → `ZU`, any other character `ZX<hex>Z` (iOS NNRouteTable.safeGroup; next-conformance-2). */
    fun safeGroup(name: String): String {
        val out = StringBuilder()
        for (c in name) when {
            c == 'Z' -> out.append("ZZ")
            c == '_' -> out.append("ZU")
            c in 'a'..'z' || c in 'A'..'Y' || c in '0'..'9' -> out.append(c)
            else -> out.append("ZX").append(Integer.toHexString(c.code)).append('Z')
        }
        return out.toString()
    }

    private val GROUP = Regex("""\(\?<([A-Za-z_$][A-Za-z0-9_$]*)>""")

    /** `pattern` with every named group (`(?<name>`) renamed by `safeGroup`. */
    fun safeGroups(pattern: String): String = if (!pattern.contains("(?<")) pattern else GROUP.replace(pattern) { "(?<" + safeGroup(it.groupValues[1]) + ">" }

    /** The boundary of `slot` at `depth` in a payload tree (the slot's content: `(__SLOT__)` and below). */
    fun slotNode(tree: List<NNNode>, slot: String, depth: Int): NNNode? {
        for (n in tree) {
            val children = when (n) {
                is NNNode.Element -> {
                    if (n.tag == "nn-segment") {
                        val d = n.props["depth"]?.number?.toInt()
                        val s = n.props["slot"]?.string ?: "children"
                        if (d == depth && s == slot) return n
                        if (s != "children" || d == null || d >= depth) continue
                    }
                    n.children
                }
                is NNNode.Client -> n.children
                is NNNode.Suspense -> n.children
                else -> continue
            }
            slotNode(children, slot, depth)?.let { return it }
        }
        return null
    }

    /** The params of the dynamic segments the parallel slots other than `children` show (their whole subtrees), as Next's
     *  getSelectedParams (compute-changed-path.js) walks every slot of the router state for useParams(): a catch-all's
     *  value (type `c` / `oc`) split at `/`, an empty value skipped. The `children` chain's params are the route table's
     *  (NNIslands.setRoute); these go over them, as later slots do in Next's walk. iOS NNSegments.slotParams. */
    fun slotParams(tree: List<NNNode>): Map<String, Any> {
        val out = LinkedHashMap<String, Any>()
        fun walk(nodes: List<NNNode>, inSlot: Boolean) {
            for (n in nodes) {
                when (n) {
                    is NNNode.Element -> {
                        var slot = inSlot
                        if (n.tag == "nn-segment") {
                            slot = slot || (n.props["slot"]?.string ?: "children") != "children"
                            val type = n.props["type"]?.string
                            val name = n.props["segment"]?.string
                            val value = n.props["param"]?.string
                            if (slot && type != null && name != null && !value.isNullOrEmpty()) {
                                out[name] = if (type == "c" || type == "oc") value.split('/') else value
                            }
                        }
                        walk(n.children, slot)
                    }
                    is NNNode.Client -> walk(n.children, inSlot)
                    is NNNode.Suspense -> walk(n.children, inSlot)
                    else -> {}
                }
            }
        }
        walk(tree, false)
        return out
    }

    /** What next/navigation's `useSelectedLayoutSegments(slot)` returns in the layout at `depth` on the `children` chain
     *  (0: the root layout) for a parallel slot other than `children`, from the boundaries a screen's tree shows, as
     *  Next's getSelectedLayoutSegmentPath walks its router state: the slot's segment, then each `children` segment below
     *  it (a param's value), up to the page: `["(__SLOT__)", "(.)photos", "3"]` for a modal route, `["__DEFAULT__"]` for the
     *  slot's default, `[]` without such a slot. The twin of NNScreenController.slotSegments (iOS, over its document). */
    fun slotSegments(tree: List<NNNode>, depth: Int, slot: String): List<String> {
        val host = if (depth > 0) (slotNode(tree, "children", depth) as? NNNode.Element)?.children ?: return emptyList() else tree
        var at = childMarker(host, depth + 1) { (it["slot"]?.string ?: "children") == slot } ?: return emptyList()
        val values = ArrayList<String>()
        while (true) {
            val value = at.props["param"]?.string ?: at.props["segment"]?.string ?: ""
            if (value.isEmpty() || value == "__PAGE__") break
            values.add(value)
            val d = (at.props["depth"]?.number?.toInt() ?: 0) + 1
            at = childMarker(at.children, d) { (it["slot"]?.string ?: "children") == "children" } ?: childMarker(at.children, d) { true } ?: break
        }
        return values
    }

    /** The first segment boundary at `depth` in `nodes` that `matches`, not looking inside other boundaries. */
    private fun childMarker(nodes: List<NNNode>, depth: Int, matches: (Map<String, dev.nextnative.model.NNValue>) -> Boolean): NNNode.Element? {
        for (n in nodes) {
            val children = when (n) {
                is NNNode.Element -> {
                    if (n.tag == "nn-segment") {
                        if (n.props["depth"]?.number?.toInt() == depth && matches(n.props)) return n
                        continue
                    }
                    n.children
                }
                is NNNode.Client -> { // (a 'use client' layout's slots other than children are its props: FlightTreeBuilder)
                    for (v in n.props.values) if (v is dev.nextnative.model.NNValue.Nodes) childMarker(v.nodes, depth, matches)?.let { return it }
                    n.children
                }
                is NNNode.Suspense -> n.children
                else -> continue
            }
            childMarker(children, depth, matches)?.let { return it }
        }
        return null
    }

    /** `base`'s tree (the page under the modal) with its `slot` boundary at `depth` replaced by `content`'s (the
     *  interception route's); null when either has none. */
    fun withSlot(base: NNRoutePayload, content: NNRoutePayload, slot: String, depth: Int): NNRoutePayload? {
        val node = slotNode(content.tree, slot, depth) ?: return null
        var replaced = false
        fun walk(nodes: List<NNNode>): List<NNNode> = nodes.map { n ->
            if (replaced) return@map n
            when (n) {
                is NNNode.Element -> {
                    if (n.tag == "nn-segment") {
                        val d = n.props["depth"]?.number?.toInt()
                        val s = n.props["slot"]?.string ?: "children"
                        if (d == depth && s == slot) { replaced = true; return@map node }
                        if (s != "children" || d == null || d >= depth) return@map n
                    }
                    n.copy(children = walk(n.children))
                }
                is NNNode.Client -> n.copy(children = walk(n.children))
                is NNNode.Suspense -> n.copy(children = walk(n.children))
                else -> n
            }
        }
        val tree = walk(base.tree)
        if (!replaced) return null
        return base.copy(tree = tree, clientModules = (base.clientModules + content.clientModules).distinct(),
            isComplete = base.isComplete && content.isComplete)
    }

    /** Next's router on a soft navigation (`reuseActiveSegmentInDefaultSlot`): a slot boundary the new tree has no page
     *  for (`__DEFAULT__`, `children` included: a page only another slot has) shows what `old` shows there (the same slot
     *  at the same depth, under the same segments) unless that is a default too. Hard navigations show the defaults. A
     *  segment-only tree's boundaries count from its top segment. The same list when nothing is kept. The twin of
     *  NNSegments.keepingDefaults (iOS). */
    fun keepingDefaults(nodes: List<NNNode>, old: List<NNNode>): List<NNNode> {
        fun isChildren(n: NNNode.Element) = (n.props["slot"]?.string ?: "children") == "children"
        fun startsDocument(nodes: List<NNNode>): Boolean = when (val f = nodes.firstOrNull { it !is NNNode.Text || it.value.isNotBlank() }) {
            is NNNode.Element -> f.tag == "html" || startsDocument(f.children)
            is NNNode.Client -> startsDocument(f.children)
            is NNNode.Suspense -> startsDocument(f.children)
            else -> false
        }
        fun start(tree: List<NNNode>): String { // a segment-only tree (a navigation response): the chain that leads to it
            val f = tree.firstOrNull { it !is NNNode.Text || it.value.isNotBlank() } as? NNNode.Element ?: return ""
            val top = f.props["depth"]?.number?.toInt() ?: return ""
            if (f.tag != "nn-segment" || !isChildren(f) || startsDocument(f.children) || top <= 1) return ""
            return (1 until top).joinToString("") { "/children@$it" }
        }
        fun name(n: NNNode.Element) = (n.props["segment"]?.string ?: "") + "|" + (n.props["param"]?.string ?: "")
        val shown = HashMap<String, Pair<NNNode, Map<Int, String>>>()
        fun index(nodes: List<NNNode>, key: String, above: Map<Int, String>) {
            for (n in nodes) when (n) {
                is NNNode.Element -> {
                    val d = n.props["depth"]?.number?.toInt()
                    if (n.tag != "nn-segment" || d == null) { index(n.children, key, above); continue }
                    val k = key + "/" + (n.props["slot"]?.string ?: "children") + "@" + d
                    if (n.props["segment"]?.string != "__DEFAULT__") shown[k] = n to above
                    index(n.children, k, if (isChildren(n)) above + (d to name(n)) else above)
                }
                is NNNode.Client -> {
                    index(n.children, key, above)
                    for (v in n.props.values) if (v is dev.nextnative.model.NNValue.Nodes) index(v.nodes, key, above) // (a 'use client' layout's slots)
                }
                is NNNode.Suspense -> { index(n.children, key, above); index(n.fallback, key, above) }
                else -> {}
            }
        }
        index(old, start(old), emptyMap())
        if (shown.isEmpty()) return nodes
        // null: nothing below was kept (the subtree stays as it is, never copied)
        fun rewrite(nodes: List<NNNode>, key: String, above: Map<Int, String>): List<NNNode>? {
            var out: MutableList<NNNode>? = null
            nodes.forEachIndexed { i, n ->
                val replaced: NNNode? = when (n) {
                    is NNNode.Element -> {
                        val d = n.props["depth"]?.number?.toInt()
                        if (n.tag != "nn-segment" || d == null) rewrite(n.children, key, above)?.let { n.copy(children = it) }
                        else {
                            val path = key + "/" + (n.props["slot"]?.string ?: "children") + "@" + d
                            val kept = shown[path]
                            if (n.props["segment"]?.string == "__DEFAULT__" && kept != null &&
                                kept.second.all { (k, v) -> above[k] == null || above[k] == v }) kept.first
                            else rewrite(n.children, path, if (isChildren(n)) above + (d to name(n)) else above)?.let { n.copy(children = it) }
                        }
                    }
                    is NNNode.Client -> {
                        // (a 'use client' layout's slots other than children are its props: FlightTreeBuilder clientSegment)
                        var kept: LinkedHashMap<String, dev.nextnative.model.NNValue>? = null
                        for ((name, v) in n.props) {
                            if (v !is dev.nextnative.model.NNValue.Nodes) continue
                            val r = rewrite(v.nodes, key, above) ?: continue
                            if (kept == null) kept = LinkedHashMap(n.props)
                            kept[name] = dev.nextnative.model.NNValue.Nodes(r)
                        }
                        val c = rewrite(n.children, key, above)
                        if (c != null || kept != null) n.copy(props = kept ?: n.props, children = c ?: n.children) else null
                    }
                    is NNNode.Suspense -> {
                        val c = rewrite(n.children, key, above)
                        val f = rewrite(n.fallback, key, above)
                        if (c != null || f != null) NNNode.Suspense(f ?: n.fallback, c ?: n.children, n.key) else null
                    }
                    else -> null
                }
                if (replaced != null) { if (out == null) out = nodes.toMutableList(); out!![i] = replaced }
            }
            return out
        }
        return rewrite(nodes, start(nodes), emptyMap()) ?: nodes
    }

    /** Whether a payload tree's boundary of `slot` at `depth` shows an intercepting route (a modal route's content), not
     *  the slot's default or a slot page: what a modal screen needs from an answer (the server's full page of the URL has
     *  none). The twin of NNSegments.showsInterception (iOS). */
    fun showsInterception(tree: List<NNNode>, slot: String, depth: Int): Boolean {
        fun ends(n: NNNode.Element) = n.props["segment"]?.string.let { it == "__PAGE__" || it == "__DEFAULT__" }
        fun walk(nodes: List<NNNode>): Boolean = nodes.any { n ->
            when (n) {
                is NNNode.Element -> {
                    if (n.tag == "nn-segment") {
                        if (isInterception(n)) return@any true
                        if ((n.props["slot"]?.string ?: "children") != "children" || ends(n)) return@any false
                    }
                    walk(n.children)
                }
                is NNNode.Client -> walk(n.children)
                is NNNode.Suspense -> walk(n.children) || walk(n.fallback)
                else -> false
            }
        }
        val node = slotNode(tree, slot, depth) as? NNNode.Element ?: return false
        return !ends(node) && walk(node.children)
    }

    /** An intercepting route's boundary (`(.)photos`, `(..)users`, `(...)x`, or a dynamic one: `di(.)`, `ci(..)`…). */
    private fun isInterception(n: NNNode.Element): Boolean = isInterceptionSegment(n.props)

    /** Whether an `nn-segment`'s props (a payload node's or a document element's) are an intercepting route's boundary
     *  (dom/NNSheets: a slot showing one is a route sheet). */
    fun isInterceptionSegment(props: Map<String, dev.nextnative.model.NNValue>): Boolean {
        val type = props["type"]?.string
        if (type != null && (type.startsWith("di(") || type.startsWith("ci("))) return true
        val name = props["segment"]?.string ?: return false
        return name.startsWith("(.)") || name.startsWith("(..)") || name.startsWith("(...)")
    }

    /** The entry of a page's history whose content entry `index` shows: a pushState / fragment entry (none of
     *  `segments`, the page's segment and slot entries, nor 0) shows what the entry below it shows. */
    fun contentEntry(index: Int, segments: Set<Int>): Int {
        var k = index
        while (k > 0 && k !in segments) k--
        return k
    }

    /** Where taking down the sheet entry `index` shows goes back to: the entry before the run of entries showing that
     *  slot's modal (slot entries of the same slot and depth, `slot`, and the pushState / fragment entries among and
     *  above them); null when the entry shows no slot entry. */
    fun slotRunStart(index: Int, segments: Set<Int>, slot: (Int) -> Interception?): Int? {
        val e = slot(contentEntry(index, segments)) ?: return null
        var k = index
        while (k > 0 && slot(contentEntry(k, segments))?.let { it.slot == e.slot && it.depth == e.depth } == true) k--
        return k
    }

    /** Whether a path is an interception route's (`/(.)photos/1`): the server's rewritten path of an intercepted request. */
    fun isInterceptionPath(path: String): Boolean =
        path.substringBefore('?').split('/').any { it.startsWith("(.)") || it.startsWith("(..)") || it.startsWith("(...)") }
}

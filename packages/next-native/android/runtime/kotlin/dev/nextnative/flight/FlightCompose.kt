// Flight.compose: one route payload from its segments' static prefetches (segment-cache-stage-2-per-segment), the twin
// of ios/Runtime/Flight/FlightCompose.swift.

package dev.nextnative.flight

import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNValue

/** One route payload from its segments' static prefetches (Next 16.4's segment cache); `keys[i]` is the segment request
 *  key `parts[i]` answered. The first part rendered from the root (not only a deeper segment's own filled boundary) is
 *  the base; each segment boundary a part did not fill takes the boundary filled at the same slot and depth by a part
 *  whose key's nearest part above is that part's (slot@depth repeats in parallel slots; a key nests in the key above
 *  it), else by a sibling (a part under the same part above); the head from the first part with one; the flags together (iOS Flight.compose). An extension of [Flight]:
 *  `Flight.compose(parts, keys)`. */
fun Flight.compose(parts: List<NNRoutePayload>, keys: List<String>): NNRoutePayload? {
    val baseIndex = parts.indexOfFirst { it.tree.isNotEmpty() && !it.tree.all(::isFilledBoundary) }.takeIf { it >= 0 } ?: return null
    val base = parts[baseIndex]
    if (parts.size == 1) return base
    val paths = parts.indices.map { keys.getOrNull(it)?.takeIf { k -> k != "/_index" } ?: "" }
    val filled = HashMap<String, Pair<NNNode, Int>>() // "<part filled into> <slot>@<depth>"
    fun collect(nodes: List<NNNode>, part: Int, scope: Int) {
        for (node in nodes) when (node) {
            is NNNode.Element -> {
                if (node.tag == "nn-segment" && node.props["segment"] != null && !isHole(node.children)) boundaryId(node.props)?.let { filled.putIfAbsent("$scope $it", node to part) }
                collect(node.children, part, scope)
            }
            is NNNode.Client -> collect(node.children, part, scope)
            is NNNode.Suspense -> { collect(node.fallback, part, scope); collect(node.children, part, scope) }
            else -> {}
        }
    }
    val scopeAbove = HashMap<Int, Int>() // a part's nearest part above (the scope it filled into)
    for (i in parts.indices) {
        if (i == baseIndex) continue
        val above = parts.indices.filter { it != i && paths[i].isNotEmpty() && paths[i].startsWith(paths[it] + "/") }.maxByOrNull { paths[it].length }
        scopeAbove[i] = above ?: baseIndex
        collect(parts[i].tree, i, above ?: baseIndex)
    }
    // a boundary a part left out and no part below it fills: a sibling's under the same part above (both carry a layout
    // no key of its own covers; iOS)
    fun take(id: String, scope: Int): Pair<NNNode, Int>? {
        var at: Int? = scope
        while (at != null) {
            filled.remove("$at $id")?.let { return it } // (once: a part's boundary never fills itself)
            at = scopeAbove[at]
        }
        return null
    }
    fun fill(node: NNNode, scope: Int): NNNode = when (node) {
        is NNNode.Element -> {
            val other = if (node.tag == "nn-segment" && (node.props["segment"] == null || isHole(node.children))) boundaryId(node.props)?.let { take(it, scope) } else null
            if (other == null) node.copy(children = node.children.map { fill(it, scope) }) else {
                // the layout above's loading.tsx is the Suspense inside this boundary, in the part that rendered that
                // layout: kept around the content another part fills in (that part's spine has no layout data; iOS)
                val filledNode = fill(other.first, other.second)
                val loading = (node.children.singleOrNull() as? NNNode.Suspense)?.fallback
                if (loading == null || filledNode !is NNNode.Element || filledNode.children.singleOrNull() is NNNode.Suspense) filledNode
                else filledNode.copy(children = listOf(NNNode.Suspense(loading, filledNode.children)))
            }
        }
        is NNNode.Client -> node.copy(children = node.children.map { fill(it, scope) })
        is NNNode.Suspense -> node.copy(fallback = node.fallback.map { fill(it, scope) }, children = node.children.map { fill(it, scope) })
        else -> node
    }
    val resources = NNRouteResources(ArrayList(base.resources.css), ArrayList(base.resources.fonts), ArrayList(base.resources.scripts))
    val modules = ArrayList(base.clientModules)
    for ((i, p) in parts.withIndex()) {
        if (i == baseIndex) continue
        p.resources.css.forEach { if (it !in resources.css) resources.css.add(it) }
        p.resources.scripts.forEach { if (it !in resources.scripts) resources.scripts.add(it) }
        p.resources.fonts.forEach { if (it !in resources.fonts) resources.fonts.add(it) }
        p.clientModules.forEach { if (it !in modules) modules.add(it) }
    }
    val headed = if (base.head.isEmpty()) parts.firstOrNull { it.head.isNotEmpty() } ?: base else base
    fun all(flag: (NNRoutePayload) -> Boolean?): Boolean? {
        val values = parts.map(flag)
        return if (true in values) true else if (values.all { it == false }) false else null
    }
    return NNRoutePayload(NNRoutePayload.Kind.SEGMENT_PREFETCH, base.buildId, base.canonicalUrl, base.tree.map { fill(it, baseIndex) }, headed.metadata,
        resources, modules, parts.all { it.isComplete }).also { out ->
        out.head = headed.head
        out.deploymentId = base.deploymentId
        out.isPartial = all { it.isPartial }
        out.needsRuntimeRequest = all { it.needsRuntimeRequest }
        out.prefetchNeedsRuntime = all { if (it.needsRuntimeRequest == true) it.prefetchNeedsRuntime else it.needsRuntimeRequest }
        out.isFallback = parts.any { it.isFallback }
        out.staleTime = parts.mapNotNull { it.staleTime }.minOrNull()
        out.dynamicStaleTime = base.dynamicStaleTime
        out.varyParams = if (parts.all { it.varyParams != null }) parts.flatMapTo(HashSet()) { it.varyParams!! } else null
        out.globalError = base.globalError
    }
}

/** A segment's own response below the root: its filled boundary (an implicit root's output is an unfilled one). */
private fun isFilledBoundary(node: NNNode) = node is NNNode.Element && node.tag == "nn-segment" && node.props["segment"] != null && !isHole(node.children)

/** Nothing but slots the response left out (`Pending("slot:…")`), also inside a loading boundary. */
private fun isHole(nodes: List<NNNode>): Boolean = nodes.isNotEmpty() && nodes.all {
    it is NNNode.Pending && it.chunk.startsWith("slot:") || it is NNNode.Suspense && isHole(it.children)
}

private fun boundaryId(props: Map<String, NNValue>): String? {
    val slot = (props["slot"] as? NNValue.Str)?.value ?: return null
    val depth = (props["depth"] as? NNValue.Number)?.value ?: return null
    return "$slot@${depth.toInt()}"
}

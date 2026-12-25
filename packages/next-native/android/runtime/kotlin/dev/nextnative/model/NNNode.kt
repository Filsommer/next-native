// SHARED CONTRACT — the Kotlin twin of ios/Runtime/Model/NNNode.swift (owned by the lead). Any
// change to the Swift file lands here in the same commit (lockstep rule). Stdlib only, so
// it compiles for the host JVM test harness as well as Android.
//
// The normalized tree produced by the Flight parser + Next tree builder (port of
// docs/research/flight-parser-reference.ts `NNode`) and consumed by the native renderer.
//
// Equality follows Swift's synthesized `Equatable`: doubles compare with IEEE `==` (0.0 == -0.0, NaN != NaN), unlike
// Kotlin data classes.

package dev.nextnative.model

import dev.nextnative.flight.NNLazyRows

/** A prop value decoded from Flight model JSON. `$`-encodings are revived:
 *  `$undefined` → [Undefined], `$D…` → `Tagged("Date", iso)`, `$n…` → `Tagged("BigInt", digits)`,
 *  `$Infinity`/`$-Infinity`/`$NaN`/`$-0` → `Tagged("Number", "Infinity" | …)`, `$S…` → `Tagged("Symbol", name)`,
 *  server references (`$h`/`$F`) → `Tagged("ServerAction", id)`, Map/Set → `Tagged("Map"|"Set", json)`.
 *  React elements found in a non-`children` prop are already converted to [Nodes]. */
sealed class NNValue {
    object Null : NNValue() { override fun toString() = "null" }
    object Undefined : NNValue() { override fun toString() = "undefined" }
    data class Bool(val value: Boolean) : NNValue()
    class Number(val value: Double) : NNValue() {
        override fun equals(other: Any?) = other is Number && other.value == value
        override fun hashCode() = if (value == 0.0) 0 else value.hashCode()
        override fun toString() = "Number($value)"
    }
    data class Str(val value: String) : NNValue()
    data class Arr(val items: List<NNValue>) : NNValue()
    data class Obj(val members: Map<String, NNValue>) : NNValue()
    data class Nodes(val nodes: List<NNNode>) : NNValue()
    data class Tagged(val type: String, val value: String) : NNValue()

    val string: String? get() = (this as? Str)?.value
    val number: Double? get() = (this as? Number)?.value
    val bool: Boolean? get() = (this as? Bool)?.value
    /** Swift `object` (a Kotlin keyword). */
    val obj: Map<String, NNValue>? get() = (this as? Obj)?.members
    val array: List<NNValue>? get() = (this as? Arr)?.items
}

/** A reference to a client module (Flight `I` row) resolved through the build's module map. */
data class NNClientRef(
    /** Flight id exactly as it appears in the payload: numeric string in prod (`"17272"`),
     *  `"[project]/app/x.tsx [app-client] (ecmascript)"` in dev. */
    val id: String,
    /** Client-reference-manifest key, e.g. `"[project]/app/components/camera-card.tsx"`; null if unknown. */
    val modulePath: String?,
    /** Export name: `"default"`, a named export, `""` (CJS default interop) or `"*"` (namespace). */
    val exportName: String,
    /** Set for Next built-ins the native renderer implements itself:
     *  `"next/image"`, `"next/link"`, `"next/form"`, `"next/script"`. null for user client components. */
    val builtin: String?,
)

sealed class NNNode {
    /** Host element (`div`, `main`, `h1`, `a`, `img`, `code`, …). `props` excludes `children`. */
    data class Element(val tag: String, val key: String?, val props: Map<String, NNValue>, val children: List<NNNode>) : NNNode()
    data class Text(val value: String) : NNNode()
    /** A client component instance. `children` are the server-rendered children (may contain nested [Client] nodes).
     *  `props` excludes `children`. */
    data class Client(val ref: NNClientRef, val key: String?, val props: Map<String, NNValue>, val children: List<NNNode>) : NNNode()
    /** `key`: the boundary's own React key from the row (`<Suspense key={q}>`; nav/NNStreamSnapshots: a new key is a new
     *  boundary, which shows its fallback in a transition). Android only: iOS's in-place entries take no snapshot. */
    data class Suspense(val fallback: List<NNNode>, val children: List<NNNode>, val key: String? = null) : NNNode()
    /** A lazy/streamed row that has not arrived yet (render nothing / fallback). */
    data class Pending(val chunk: String) : NNNode()
    data class Error(val chunk: String, val digest: String?, val message: String?) : NNNode()
    data class Redirect(val url: String, val mode: String, val status: Int) : NNNode()
    /** The rows of a long list, still unparsed Flight data ([NNLazyRows]): a renderer parses a row when it shows it.
     *  Always the only child of its element; `NNLazyRows.nodes` are the children an eager parse gives. */
    data class LazyRows(val rows: NNLazyRows) : NNNode()

    companion object {
        /** The first `redirect()` of `nodes`, as the renderer finds it (NNTreeRenderer). Swift: NNRouter.redirect(in:). */
        fun redirect(nodes: List<NNNode>): Redirect? = nodes.firstNotNullOfOrNull { n ->
            when (n) {
                is Redirect -> n
                is Element -> redirect(n.children)
                is Client -> redirect(n.children)
                is Suspense -> redirect(n.children)
                else -> null
            }
        }

        /** A root layout below the root segment (`app/[locale]/layout.tsx`, next-intl's setup): its `<html>` comes inside
         *  the segments' boundaries (`nn-segment`, one per level, nothing else beside them). The document's root is then
         *  that `<html>` and its `<body>`, with the boundaries moved inside the body around its children; wrapping the
         *  whole tree in html/body of the renderer's own gave the page two bodies, so two UA margins (16 px, Chrome 8).
         *  null when `top` is not such a chain. Swift: NNNode.hoistedRoot. */
        fun hoistedRoot(top: List<NNNode>): NNNode? {
            val boundaries = ArrayList<Pair<String?, Map<String, NNValue>>>()
            var nodes = top
            while (true) {
                val shown = nodes.filter { !(it is Text && it.value.isBlank()) }
                val only = shown.singleOrNull() as? Element ?: return null
                if (only.tag == "html") {
                    if (boundaries.isEmpty()) return null
                    return Element("html", only.key, only.props, only.children.map { child ->
                        if (child !is Element || child.tag != "body") child
                        else Element("body", child.key, child.props, boundaries.reversed().fold(child.children) { inner, b -> listOf(Element("nn-segment", b.first, b.second, inner)) })
                    })
                }
                if (only.tag != "nn-segment") return null
                boundaries.add(only.key to only.props)
                nodes = only.children
            }
        }

        /** A segment boundary whose content is the root layout's `<html>` (a locale switch re-renders `[locale]`): the
         *  boundary around the body's children, as [hoistedRoot] placed it. Other nodes as they are. */
        fun unwrappedRootSegment(node: NNNode): NNNode {
            if (node !is Element || node.tag != "nn-segment") return node
            val html = hoistedRoot(listOf(node)) as? Element ?: return node
            val body = html.children.firstOrNull { it is Element && it.tag == "body" } as? Element ?: return node
            val inner = body.children.singleOrNull() as? Element ?: return node
            if (inner.tag != "nn-segment") return node
            return Element("nn-segment", node.key, node.props, inner.children)
        }

        /** Whether client state sits inside a `<Suspense>` boundary's content in `nodes`: a client component (not a Next
         *  built-in) or a form field, or unparsed rows. A payload that leaves the boundary pending (what a navigation
         *  cached: its static stage) renders the fallback there, dropping that state; a page Next's back/forward cache
         *  kept waits for the complete payload then (NNNavigator.show; Chrome keeps the old content under the fallback).
         *  `pending`: only the boundaries with these fallbacks (what a payload leaves pending). Swift:
         *  NNNode.holdsStateInBoundaries. */
        fun holdsStateInBoundaries(nodes: List<NNNode>, inside: Boolean = false, pending: List<List<NNNode>>? = null): Boolean = nodes.any { n ->
            when (n) {
                is Element -> inside && (n.tag == "input" || n.tag == "textarea" || n.tag == "select") || holdsStateInBoundaries(n.children, inside, pending)
                is Client -> inside && n.ref.builtin == null || holdsStateInBoundaries(n.children, inside, pending)
                is Suspense -> holdsStateInBoundaries(n.children, inside || pending?.contains(n.fallback) ?: true, pending)
                is LazyRows -> inside
                else -> false
            }
        }
    }
}

data class NNRouteMetadata(
    var title: String? = null,
    var description: String? = null,
    var viewport: String? = null,
    var icons: MutableList<String> = ArrayList(),
    var other: MutableMap<String, String> = LinkedHashMap(),
)

/** An element of the document's head, or one Chrome keeps in <body> without showing it (metadata streamed after the
 *  shell, an inline <script> / <style>): inert, never a view, what `document.head` / `document.title` / head queries read
 *  (SPEC §4.2, "The document head"). [node] is `Element(tag, null, HTML attributes as strings, [Text])`. iOS's twin. */
data class NNHeadItem(
    val node: NNNode.Element,
    val inBody: Boolean,
    /** The route segment that rendered it (the root layout's is 0); -1: the route's metadata, replaced per navigation. */
    val depth: Int,
) {
    companion object {
        /** A page's head after a navigation that replaced the segments from [depth] down: the elements of the layouts
         *  it kept, then the payload's (its route metadata and the new segments' elements). */
        fun merge(kept: List<NNHeadItem>, payload: List<NNHeadItem>, depth: Int): List<NNHeadItem> =
            kept.filter { it.depth in 0 until depth } + payload.filter { it.depth < 0 || it.depth >= depth }

        /** `<meta name="robots" content="noindex">`: what Next's HTTPAccessFallbackBoundary renders with a not-found /
         *  forbidden / unauthorized fallback (React hoists it into the head); gone with the route. */
        val robotsNoindex = NNHeadItem(NNNode.Element("meta", null, linkedMapOf<String, NNValue>("name" to NNValue.Str("robots"), "content" to NNValue.Str("noindex")), emptyList()), false, -1)

        /** A route's elements after a client navigation: React renders its metadata into the head (Next streams it into
         *  <body> only in a page's HTML). */
        fun hoistingMetadata(items: List<NNHeadItem>): List<NNHeadItem> = items.map { if (it.depth < 0 && it.inBody) it.copy(inBody = false) else it }

        /** Whether the page holds scripts its document runs (islands.js `__nnBoot`): an inline classic `<script>` (the
         *  docs' theme script; no src, a JavaScript type) or a next/script beforeInteractive one. A page without islands
         *  starts JS for them (NNIslands.didMount); JSON-LD and Next's chunk scripts (src) do not. iOS's twin. */
        fun runsScripts(items: List<NNHeadItem>): Boolean = items.any { item ->
            val p = item.node.props
            // The same boot reads server styles, even on a page without client islands.
            if (item.node.tag == "style") return@any item.text.isNotBlank() &&
                (p["type"]?.string.orEmpty().trim().let { it.isEmpty() || it.equals("text/css", true) })
            item.node.tag == "script" && (p["data-nscript"]?.let { it.string == "beforeInteractive" } ?: ( // (others: islands)
                p["src"] == null && p["nomodule"] == null && item.text.isNotBlank() &&
                (p["type"]?.string ?: "").trim().lowercase().let { it.isEmpty() || "javascript" in it || "ecmascript" in it }))
        }

        /** React's flushStylesInPreamble groups inline stylesheet resources by precedence.
         *  Keep individual segments intact until the document is read (iOS twin). */
        fun forDocument(items: List<NNHeadItem>): List<NNHeadItem> {
            val result = ArrayList<NNHeadItem>()
            val groups = HashMap<String, Int>()
            for (item in items) {
                val attrs = item.node.props
                val precedence = attrs["data-precedence"]?.string
                val href = attrs["data-href"]?.string
                if (item.inBody || item.node.tag != "style" || precedence == null || href == null) {
                    result.add(item)
                    continue
                }
                val index = groups.getOrPut(precedence) { result.size }
                if (index == result.size) {
                    result.add(item)
                    continue
                }
                val first = result[index]
                val urls = first.node.props.getValue("data-href").string!!
                if (href in urls.split(' ')) continue
                result[index] = first.copy(node = first.node.copy(
                    props = first.node.props + ("data-href" to NNValue.Str("$urls $href")),
                    children = listOf(NNNode.Text(first.text + item.text))))
            }
            return result
        }

        /** The page's head and inert <body> elements as `{"head": [plain], "body": [plain]}` (formOp "head"). */
        fun json(items: List<NNHeadItem>): Map<String, Any?> =
            mapOf("head" to forDocument(items).filter { !it.inBody }.map { it.plain }, "body" to items.filter { it.inBody }.map { it.plain })

        /** `document.title = text`, as Chrome's setter: the document's first <title> (head first, then <body>) gets the
         *  text, or a new one is added at the head's end. */
        fun settingTitle(text: String, items: List<NNHeadItem>): List<NNHeadItem> {
            val out = items.toMutableList()
            val children = if (text.isEmpty()) emptyList() else listOf(NNNode.Text(text))
            val i = (out.indices.filter { !out[it].inBody } + out.indices.filter { out[it].inBody }).firstOrNull { out[it].node.tag == "title" }
            if (i != null) out[i] = out[i].copy(node = out[i].node.copy(children = children))
            else out.add(out.indexOfLast { !it.inBody } + 1, NNHeadItem(NNNode.Element("title", null, emptyMap(), children), false, -1))
            return out
        }
    }

    val text: String get() = (node.children.firstOrNull() as? NNNode.Text)?.value ?: ""

    /** `{tag, attrs, order, text}`: what `document.head` and the test hooks' DOM dump read (one twin's JSON is the
     *  other's; `order`: the attributes' order, which JSON objects do not keep). */
    val plain: Map<String, Any?> get() {
        val attrs = LinkedHashMap<String, String>()
        for ((k, v) in node.props) v.string?.let { attrs[k] = it }
        return mapOf("tag" to node.tag, "attrs" to attrs, "order" to attrs.keys.toList(), "text" to text)
    }
}

data class NNRouteResources(
    /** Stylesheet hrefs in cascade order (`/_next/static/chunks/x.css`). */
    var css: MutableList<String> = ArrayList(),
    /** Font hrefs from `:HL` hints (informational; authoritative list is in the style table). */
    var fonts: MutableList<String> = ArrayList(),
    var scripts: MutableList<String> = ArrayList(),
)

/** Result of parsing one route payload (`.rsc` file or `GET /path?_rsc` response). */
data class NNRoutePayload(
    var kind: Kind,
    var buildId: String?,
    var canonicalUrl: String?,
    /** Rendered tree: root layout → … → page, Next internals already passed through/dropped. Usually a single `html`
     *  element. */
    var tree: List<NNNode>,
    var metadata: NNRouteMetadata,
    var resources: NNRouteResources,
    /** Every client module referenced by the payload (for "is this island in my JS bundle?"). */
    var clientModules: List<NNClientRef>,
    /** False while reachable lazy rows are still pending (streaming); true once nothing reachable is pending. */
    var isComplete: Boolean,
) {
    /** Android: the path an HTTP redirect (next.config, the app's proxy) answered this route's request from, when it is
     *  not the route asked for (NNRouteRequest; not part of the payload: equality and copies leave it out). The screen
     *  moves to it, as iOS's router opens a redirect's Location (NNRouter.follow). */
    @Transient var redirectedTo: String? = null
    /** Android: the proxy served this route's URL, a static page of the app, as another page (NNRoutes.
     *  proxyChoseAnotherPage: a signed-out landing for a signed-in page): what it shows is that request's, not the
     *  URL's (NNNavigator: a link to the page below does not show it again; iOS NNPage.proxyChoseAnotherPage). */
    @Transient var proxyChoseAnotherPage = false

    enum class Kind(val rawValue: String) {
        INITIAL("initial"), NAVIGATION("navigation"), SEGMENT_PREFETCH("segmentPrefetch"),
        TREE_PREFETCH("treePrefetch"), UNKNOWN("unknown"),
    }

    /** The `?dpl=` of its asset URLs (`Flight.assetDeployment`): what names the deployment of an app with a
     *  `deploymentId` where no `x-nextjs-deployment-id` comes (a static export's host); Next writes no `buildId` then. */
    var deploymentId: String? = null

    // Next 16.4 with Cache Components (SPEC §4.2): what a response says about itself. Null (false) when it does not.
    /** The leading marker byte of responses the router may cache (runtime prefetches, prerendered navigation
     *  payloads): `~` partial, dynamic holes left for the navigation to fill; `#` complete. */
    var isPartial: Boolean? = null
    /** Seconds the router may reuse the response before refetching it (`s`; per-segment prefetches: the topmost data
     *  segment's). */
    var staleTime: Double? = null
    /** `d`: the page's `unstable_dynamicStaleTime`, seconds a navigation may reuse this dynamic response (NNClientCache). */
    var dynamicStaleTime: Double? = null
    /** `u`: a runtime prefetch would return more than this static response (true) or would not (false). */
    var needsRuntimeRequest: Boolean? = null
    /** Next 16.5: `u` as of the prefetch stage's end (`a[1]`): a runtime request would return more than the bytes before
     *  it. Null without a second stage (Next reads that as true; iOS twin). */
    var prefetchNeedsRuntime: Boolean? = null
    /** `f`: an ISR fallback shell. The URL's params were not prerendered; the server renders them in the background. */
    var isFallback = false
    /** next dev's staged render (Cache Components): the root's `_revealAfter` promise row has not come. Next's client
     *  fills a navigation's segments only once it settles (client/components/render-tree.js finishPendingCacheNode), so
     *  no stream snapshot of the response shows before it (NNStreamSnapshots.shows). Absent in production. iOS twin. */
    var awaitsReveal = false
    /** Next's vary params: the params the response's segments and head read (each data node's `v` with the root's `r`):
     *  their names, `?` for the search params; null when the response does not say. `shellVaryParams`: those of its App
     *  Shell, the bytes before `shellBoundary` (`a`: where a static response's shell ends). iOS twin. */
    var varyParams: Set<String>? = null
    var shellVaryParams: Set<String>? = null
    /// A navigation stage keeping its layouts but reading just the page from the shell.
    var layoutVaryParams: Set<String>? = null
    /// A complete static body can be shared more widely than its metadata.
    var bodyVaryParams: Set<String>? = null
    var needsHead = false
    var shellBoundary: Int? = null
    /** What of a navigation answer Next's router keeps in its cache (16.4 `cachedNavigations`): the bytes of its static
     *  stage (`l`, after the marker byte) or, for an answer that carries the stale time `s` without one, Int.MAX_VALUE
     *  (all of it when it is complete, `#`). Null: nothing. iOS twin. */
    var cachedStage: Int? = null
    /** `p`: the runtime prefetch a navigation answer embeds (a route with `prefetch = 'partial'`): a payload of its own,
     *  what the router caches for the URL in place of the static stage. Null when it has none. iOS twin. */
    var runtimePrefetch: ByteArray? = null
    /** [runtimePrefetch] as a payload of its own: without its `#` / `~` marker byte, which its stage lengths (`a`) count
     *  after. Where Next 16.5 says a navigation answer's App Shell and its vary params (the main payload's root `r` is
     *  `$undefined`, its data nodes' `v` null: NNPrefetch.learn). iOS twin. */
    val runtimePrefetchPayload: ByteArray?
        get() = runtimePrefetch?.let { p -> if (p.isNotEmpty() && (p[0] == '#'.code.toByte() || p[0] == '~'.code.toByte())) p.copyOfRange(1, p.size) else p }
    /** What a navigation wrote into the router's cache (NNPrefetch.cacheNavigation): Next shows it also over a page its
     *  back/forward cache kept, holes and all (a kept page otherwise waits for a complete payload). iOS twin. */
    var fromNavigationCache = false
    /** The app's root `app/global-error.*` (NNModuleMap.globalError): what an island's error no error.tsx catches shows
     *  in place of the whole page (NNScreen.showGlobalError). Null: the app has none. */
    var globalError: NNClientRef? = null
    /** The route's segments with Next's prefetch hints (transport payloads; all a `/_tree` prefetch answers). */
    var routeTree: NNRouteTree? = null
    /** Every node of [routeTree] carries its own hints (`h`): an answer from a segment down teaches the route as a
     *  whole-route answer does (Next: `node.h ?? baseHints`; iOS). */
    var routeTreeHasHints = true
    /** The head's elements (and the inert ones Chrome keeps in <body>), in document order. */
    var head: List<NNHeadItem> = emptyList()

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is NNRoutePayload) return false
        return kind == other.kind && buildId == other.buildId && deploymentId == other.deploymentId && canonicalUrl == other.canonicalUrl && tree == other.tree &&
            metadata == other.metadata && resources == other.resources && clientModules == other.clientModules &&
            isComplete == other.isComplete && isPartial == other.isPartial &&
            (staleTime == null && other.staleTime == null || staleTime != null && other.staleTime != null && staleTime!! == other.staleTime!!) &&
            dynamicStaleTime == other.dynamicStaleTime &&
            needsRuntimeRequest == other.needsRuntimeRequest && isFallback == other.isFallback && routeTree == other.routeTree &&
            head == other.head
    }

    override fun hashCode(): Int = tree.hashCode() * 31 + kind.hashCode()
}

/** One segment of a route as Next 16.4's transport tree describes it: identity, prefetch hints, child segments. */
data class NNRouteTree(
    /** `""` (root), `"blog"`, `"(marketing)"`, `"__PAGE__"`; the param name of a dynamic segment. */
    var segment: String,
    /** Dynamic segments: `"d"` ([slug]), `"c"` ([...slug]), `"oc"` ([[...slug]]), `"di(..)"`… (interception). */
    var paramType: String?,
    /** The param's value; null when the response leaves it out (prefetches are byte-identical across values). */
    var paramValue: String?,
    /** Next's `PrefetchHint` bits (`shared/lib/app-router-types`). */
    var hints: Int,
    /** Parallel route slots in payload order (`children` first). */
    var slots: MutableList<Slot>,
) {
    data class Slot(val key: String, val node: NNRouteTree)

    /** The root's `IsClosedParam` (131072) / `SubtreeHasClosedParams` (262144; Next 16.5's numbers, which `hints`
     *  keeps: NNPrefetchHint.from164): the server decides which param values exist (`unstable_paramMatching`), so no
     *  other URL of the route's pattern is predicted from this tree or shares its App Shell (Next's optimistic-routes.js,
     *  matchKnownRoute; iOS twin). */
    val hasClosedParams: Boolean get() = hints and NNPrefetchHint.CLOSED != 0

    /** With each level's subtree hints (SubtreeHasPartialPrefetching 2, …LoadingBoundary 8, …InstantFalse 8192,
     *  …ClosedParams 262144) taken from its children too: an answer that starts below the root writes the levels it left
     *  out without them (Next's client: decode-server-response.ts, `propagateSubtreeBits` on a level that inherits; iOS). */
    val withSubtreeHints: NNRouteTree get() {
        val below = slots.mapTo(ArrayList()) { Slot(it.key, it.node.withSubtreeHints) }
        var bits = hints
        for (slot in below) {
            val h = slot.node.hints
            bits = bits or (h and (2 or 8192)) or (if (h and (4 or 8) != 0) 8 else 0) or (if (h and NNPrefetchHint.CLOSED != 0) NNPrefetchHint.SUBTREE_HAS_CLOSED_PARAMS else 0)
        }
        return copy(hints = bits, slots = below)
    }
}

/** Next's `PrefetchHint` bits that moved in Next 16.5 (iOS NNPrefetchHint; the others: nav/NNPrefetchProtocol). Route
 *  trees keep 16.5's numbering: FlightTreeBuilder.routeTree moves a 16.4 deployment's bits up. 16.4: IsClosedParam 65536,
 *  SubtreeHasClosedParams 131072; 16.5 put ShouldAttemptStaticNavigation at 65536. */
object NNPrefetchHint {
    const val SHOULD_ATTEMPT_STATIC_NAVIGATION = 65536
    const val IS_CLOSED_PARAM = 131072
    const val SUBTREE_HAS_CLOSED_PARAMS = 262144
    const val CLOSED = IS_CLOSED_PARAM or SUBTREE_HAS_CLOSED_PARAMS

    // NEXT-16.4-ONLY: from164 and isBefore165, all of it
    /** A 16.4 deployment's hints in 16.5's numbering. */
    fun from164(hints: Int): Int =
        (hints and (65536 or 131072).inv()) or (if (hints and 65536 != 0) IS_CLOSED_PARAM else 0) or (if (hints and 131072 != 0) SUBTREE_HAS_CLOSED_PARAMS else 0)

    /** Whether a deployment's Next (its manifest's `next`) numbers the hints as 16.4 did. */
    fun isBefore165(version: String): Boolean {
        val n = version.substringBefore('-').split('.').map { it.toIntOrNull() ?: 0 }
        if (n.size < 2) return true
        return n[0] < 16 || (n[0] == 16 && n[1] < 5)
    }
}

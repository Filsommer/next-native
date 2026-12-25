// Next 16.4's prefetch protocol (Partial Prefetching), the request half of
// ios/Runtime/Navigation/NNPrefetch.swift: the router headers' cache-busting `_rsc` hash, the segment request keys of a
// static prefetch, the router state tree that asks for a whole route, and the prefetch hints that pick between them.
// app/NNPrefetch.kt makes the requests. Pure Kotlin (tested on the JVM by android/tests/kotlin/RoutesTests.kt).

package dev.nextnative.nav

import dev.nextnative.model.NNRouteTree
import java.security.MessageDigest
import java.util.Base64

object NNPrefetchProtocol {
    /** Next's `PrefetchHint` bits (`shared/lib/app-router-types`) that decide how to prefetch. */
    const val SUBTREE_HAS_PARTIAL_PREFETCHING = 2
    const val INLINED_INTO_CHILD = 64
    const val PREFETCH_DISABLED = 1024
    const val SHOULD_ATTEMPT_STATIC_SHELL = 16384
    const val SHOULD_ATTEMPT_STATIC_PREFETCH = 32768
    const val HEAD_INLINED_INTO_SELF = 128
    const val HEAD_OUTLINED = 256
    const val INLINING_HINTS_STALE = 512

    /** Whether `tree`'s dynamic segments are the pattern's params with the values the URL gives them (Next's
     *  discoverKnownRoutePart: a rendered value that is not the URL's, canonicalized as Next's client does, is a
     *  rewrite). Values a response leaves out
     *  (prefetches) are not compared; `whole` false for a part of the route (a segment's spine): its values only. iOS
     *  NNPrefetcher.fits. */
    fun fits(tree: dev.nextnative.model.NNRouteTree, params: Map<String, String>, whole: Boolean = true): Boolean {
        val names = HashSet<String>()
        fun walk(n: dev.nextnative.model.NNRouteTree): Boolean {
            val type = n.paramType
            if (type != null) {
                // (an optional catch-all the URL leaves empty: no param in the route table's match, "" in the tree)
                val url = (params[n.segment] ?: if (type == "oc") "" else null)?.let(::canonicalParam)
                if (params.containsKey(n.segment)) names.add(n.segment)
                val v = n.paramValue
                if (v != null && url != v) return false
                if (whole && url == null) return false
            }
            return n.slots.all { walk(it.node) }
        }
        return walk(tree) && (!whole || names == params.keys - "?")
    }

    /** A param's value from the URL (a catch-all's parts joined by `/`) in the form a route tree holds it: Next's
     *  canonicalizeURLPart per part, `encodeURIComponent(decodeURIComponent(part))` (the server writes the decoded value
     *  encoded); a malformed escape keeps the part (iOS NNRouteTable.canonicalParam). */
    fun canonicalParam(value: String): String = value.split('/').joinToString("/") { part -> decodeURIComponent(part)?.let(::encodeURIComponent) ?: part }

    /** JavaScript's decodeURIComponent; null where it throws (a malformed escape, bytes that are not UTF-8). */
    fun decodeURIComponent(s: String): String? {
        if ('%' !in s) return s
        val out = java.io.ByteArrayOutputStream()
        var i = 0
        while (i < s.length) {
            if (s[i] != '%') { val j = s.indexOf('%', i).let { if (it < 0) s.length else it }; out.write(s.substring(i, j).toByteArray(Charsets.UTF_8)); i = j; continue }
            if (i + 2 >= s.length || Character.digit(s[i + 1], 16) < 0 || Character.digit(s[i + 2], 16) < 0) return null
            out.write(Character.digit(s[i + 1], 16) * 16 + Character.digit(s[i + 2], 16))
            i += 3
        }
        return try { Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(out.toByteArray())).toString() } catch (e: java.nio.charset.CharacterCodingException) { null }
    }

    /** The router state tree of a request for the whole route (the root segment refetches;
     *  `prepareFlightRouterStateForRequest`), encodeURIComponent'ed. */
    val metadataOnlyStateTree: String = encodeURIComponent("""["",{},null,"metadata-only"]""")
    val wholeRouteStateTree: String = encodeURIComponent("""["",{"children":["__PAGE__",{}]},null,"refetch"]""")

    /** The router state tree of a navigation request for `match`'s route that refetches from the segment at `depth`
     *  (root layout 0, the page last): the server renders that segment and below, leaving out the layouts the app holds
     *  (iOS NNSegmentPath.routerStateTree; Next's createDynamicRequestTree), encodeURIComponent'ed. */
    fun routerStateTree(match: NNRoutes.Match, depth: Int): String {
        val segments = match.page.segments.map { segment(it, match) } + q(if (match.page.slot == null) "__PAGE__" else "__DEFAULT__")
        fun node(i: Int): String = "[" + (if (i < 0) q("") else segments[i]) + "," +
            (if (i + 1 < segments.size) "{${q("children")}:${node(i + 1)}}" else "{}") + (if (i + 1 == depth) ",null,${q("refetch")}" else "") + "]"
        return encodeURIComponent(node(-1))
    }

    private fun q(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

    /** A directory below app/ as a segment of `match`'s route in a router state tree. */
    private fun segment(dir: String, match: NNRoutes.Match): String {
        val kind = when {
            dir.startsWith("[[...") && dir.endsWith("]]") -> Triple(5, 2, "oc")
            dir.startsWith("[...") && dir.endsWith("]") -> Triple(4, 1, "c")
            dir.startsWith("[") && dir.endsWith("]") -> Triple(1, 1, "d")
            else -> return q(dir)
        }
        val name = dir.substring(kind.first, dir.length - kind.second)
        val value = when (val v = match.params[name]) { is List<*> -> v.joinToString("/"); null -> ""; else -> v.toString() }
        return "[${q(name)},${q(value)},${q(kind.third)},null]"
    }

    /** A route only a parallel slot has a page for (`@slot/[case]`): that slot, its boundary's depth (the host layout's +
     *  1), and Next's router state tree for a navigation to it, `refetch` on the slot's first segment: the server renders
     *  the slot and below, its metadata's errors included (a whole route's answer swallows them). Null otherwise, and where
     *  the host is an interception's. iOS NNSegmentPath.slotRequest. */
    class SlotRequest(val slot: String, val depth: Int, val tree: String)

    fun slotRequest(match: NNRoutes.Match): SlotRequest? {
        val slot = match.page.slot ?: return null
        val host = match.page.segments
        if (host.any { it.startsWith("(.") }) return null
        val own = match.page.page.split('/').filter { it.isNotEmpty() }.drop(host.count { !it.startsWith("(") }).map { segment(it, match) } + q("__PAGE__")
        fun chain(i: Int): String = "[${own[i]},${if (i + 1 < own.size) "{${q("children")}:${chain(i + 1)}}" else "{}"}${if (i == 0) ",null,${q("refetch")}" else ""}]"
        // (slot keys sorted, as Swift's JSON writes them)
        fun node(i: Int): String = "[" + (if (i < 0) q("") else segment(host[i], match)) + "," + (if (i + 1 < host.size) "{${q("children")}:${node(i + 1)}}"
            else listOf("children" to "[${q("__DEFAULT__")},{}]", slot to chain(0)).sortedBy { it.first }.joinToString(",", "{", "}") { "${q(it.first)}:${it.second}" }) + "]"
        return SlotRequest(slot, host.size + 1, encodeURIComponent(node(-1)))
    }

    /** A response that is a route payload, as Next 16.4's client takes one (fetch-server-response.js):
     *  `text/x-component` (a 404 too: it carries the not-found UI; a 401 / 403 the unauthorized / forbidden one, which
     *  Next's client shows by loading the page's HTML); from a static export's host (`export`, which serves
     *  the `.txt` files as any file) a 200 `text/plain` too. Anything else — a SPA-fallback host's 200 HTML for a missing
     *  `.txt` — is not parsed: Next makes it an MPA navigation, the runtime an error that shows what came (iOS
     *  NNRouteStream.isPayload). */
    fun isPayload(status: Int, contentType: String?, export: Boolean): Boolean {
        val type = contentType?.lowercase() ?: ""
        return (status == 200 || status == 404 || status == 401 || status == 403) && type.startsWith("text/x-component") || export && status == 200 && type.startsWith("text/plain")
    }

    /** A navigation's answer that is a document, not a route payload: a 2xx Next's client loads as a new document
     *  (fetch-server-response.js: `!isFlightResponse` → doMpaNavigation; NNRouteRequest's `leave`). Error statuses stay
     *  errors (an error page with a retry), and a static export host's SPA fallback too (iOS NNRouteStream.isDocument). */
    fun isDocument(status: Int, contentType: String?, export: Boolean): Boolean =
        !export && status in 200..299 && status != 204 && status != 205 && !isPayload(status, contentType, export) // (no content: the browser stays)

    /** Next's `_rsc` value: SHA-256 of `prefetch,segment,tree,nextUrl` ("0" for absent headers), 96 bits, base64url
     *  (`computeCacheBustingSearchParam`); "" without router headers. */
    fun cacheBustingParam(prefetch: String?, segment: String?, tree: String?, nextUrl: String?): String {
        if ((prefetch == null || prefetch == "0") && segment == null && tree == null && nextUrl == null) return ""
        val input = listOf(prefetch ?: "0", segment ?: "0", tree ?: "0", nextUrl ?: "0").joinToString(",")
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return base64url(digest.copyOf(12))
    }

    /** The `Next-Router-Segment-Prefetch` keys a static prefetch of `tree` requests: every segment not inlined into its
     *  child, pages always (`createSegmentRequestKeyPart`, `appendSegmentRequestKeyPart`; the root is `/_index`). */
    fun segmentRequestKeys(tree: NNRouteTree): List<String> {
        val keys = ArrayList<String>()
        fun walk(node: NNRouteTree, key: String) {
            if (node.slots.isEmpty() || node.hints and INLINED_INTO_CHILD == 0) keys.add(key.ifEmpty { "/_index" })
            for (slot in node.slots) {
                val part = requestKeyPart(slot.node)
                walk(slot.node, key + "/" + (if (slot.key == "children") part else "@${safeName(slot.key)}/$part"))
            }
        }
        walk(tree, "")
        return keys
    }

    /** The segment cache's keys a static prefetch of `tree` requests: its segment request keys and, when no page carries
     *  the head (`HeadOutlined`, or no `HeadInlinedIntoSelf` page: prefetch inlining off), the head's (its page's key +
     *  `/_head`; Next's getHeadRequestKey; the request asks for `/_head`). iOS twin. */
    fun staticKeys(tree: NNRouteTree): List<String> {
        val keys = segmentRequestKeys(tree)
        if (tree.hints and HEAD_OUTLINED == 0 && leaves(tree).any { it.hints and HEAD_INLINED_INTO_SELF != 0 }) return keys
        val page = keys.firstOrNull { it.endsWith("__PAGE__") } ?: keys.lastOrNull() ?: return keys
        return keys + "$page/_head"
    }

    fun requestKeyPart(node: NNRouteTree): String {
        node.paramType?.let { return "$$it$${safeName(node.segment)}" }
        return if (node.segment == "/_not-found") "_not-found" else safeName(node.segment)
    }

    /** The route's pages (the tree's leaves). */
    /** Whether the segments of `tree` above `depth` (the root layout 0) have no parallel slot beside `children`: a request
     *  tree of their `children` chain then names every slot the server would otherwise render anew (iOS
     *  NNPrefetcher.onChildrenChain). */
    fun onChildrenChain(tree: NNRouteTree, depth: Int): Boolean {
        var node = tree
        repeat(depth) { node = node.slots.singleOrNull()?.takeIf { it.key == "children" }?.node ?: return false }
        return true
    }

    fun leaves(node: NNRouteTree): List<NNRouteTree> = if (node.slots.isEmpty()) listOf(node) else node.slots.flatMap { leaves(it.node) }

    /** `encodeToFilesystemAndURLSafeString`: simple names as they are, others `!` + base64url. */
    fun safeName(value: String): String {
        val simple = value.isNotEmpty() && value.all { (it.code < 128 && it.isLetterOrDigit()) || it == '-' || it == '_' || it == '@' }
        return if (simple) value else "!" + base64url(value.toByteArray(Charsets.UTF_8))
    }

    private fun base64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

    /** JavaScript's encodeURIComponent. */
    private fun encodeURIComponent(s: String): String {
        val keep = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
        val out = StringBuilder()
        for (b in s.toByteArray(Charsets.UTF_8)) {
            val c = (b.toInt() and 0xFF)
            if (c < 128 && keep.indexOf(c.toChar()) >= 0) out.append(c.toChar()) else out.append('%').append("%02X".format(c))
        }
        return out.toString()
    }
}

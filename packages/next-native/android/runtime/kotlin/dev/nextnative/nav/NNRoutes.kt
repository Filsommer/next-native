// The app's route table on Android (manifest `routing`, compiled from the app directory and `next build`'s manifests),
// the twin of ios/Runtime/Navigation/NNRouteTable.swift's matching: a path's App Router page in Next's order (per
// segment: static, then [param], [...catchAll], [[...optional]]) after next.config's rewrites, and next.config's
// redirects. What a navigation needs before the server answers (SPEC §4.1, bake): the page's instant loading state
// (`loadingState`: a bundled prerender of the same route cut below the loading.tsx's segment), whether no page matches
// (the bundled 404), the path whose prerender the bundle may hold, and what next/navigation's hooks report for a path
// (`params`, `segments`: useParams, useSelectedLayoutSegments). As on iOS, the app's proxy (middleware) rewrites are
// learned from the server (`x-nextjs-rewritten-path`: an i18n proxy's `/en` prefix gives `/polls` the page
// `/[locale]/polls` with locale `en`); a path no page matches asks the server first (see NNNavigator.load). Pure Kotlin
// (tested on the JVM by android/tests/kotlin/RoutesTests.kt).

package dev.nextnative.nav

import dev.nextnative.flight.FlightTreeBuilder
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNHeadItem
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNOrigin
import dev.nextnative.model.NNRouteMetadata
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNRouteResources
import dev.nextnative.model.NNValue
import java.util.regex.Pattern

class NNRoutes private constructor(routing: Map<String, Any?>?, val proxy: NNProxyRewrites) {
    /** An App Router page: `/blog/[slug]`, its directories below app/ (route groups included), its `dynamicParams =
     *  false`, and its loading state (the prerendered payload `loadingFrom` with every segment deeper than `loadingDepth`
     *  pending). `slot`: a page only a parallel slot has (`dash/@team/members`): `segments` are its host layout's
     *  directories. `revalidate`: the server can render the page anew within one deployment (ISR, on-demand revalidation,
     *  draft mode, a proxy): a complete embedded copy is refetched after it shows (NNNavigator.revalidate). `loading`
     *  (dev too): the depth of its deepest loading.tsx, where a cached payload of another URL of the path is cut
     *  ([loadingState]). `sharedLoading` (release): the depth of a loading.tsx every URL of the route shows alike (no
     *  layout reads its params): a payload of another URL of the route a navigation showed, cut there, is this URL's
     *  loading state (NNClientCache.loadingSource; iOS NNRouteTable.Page.sharedLoading). */
    class Page(val page: String, val segments: List<String>, val dynamicParams: Boolean?, val loadingFrom: String?, val loadingDepth: Int,
               val slot: String? = null, val revalidate: Boolean = false, val loading: Int? = null, val sharedLoading: Int? = null)

    /** The page a path matched, and the path it matched with (a rewrite's destination, else the path). `params` as
     *  `useParams()` returns them (percent-encoded like the URL; a catch-all a List; an empty optional catch-all left
     *  out); `segments`: the segment values below the root layout, route groups included and catch-alls joined, up to
     *  the page (`useSelectedLayoutSegments()` in a layout at depth d: `segments.drop(d)`). */
    class Match(val page: Page, val path: String, val params: Map<String, Any> = emptyMap(), val segments: List<String> = emptyList())

    private sealed class Part {
        class Literal(val s: String) : Part()
        class Param(val name: String) : Part()
        class CatchAll(val name: String) : Part()
        class Optional(val name: String) : Part()
    }

    private class Rule(val regex: Pattern, val destination: String, val keys: List<String>)

    private val patterns: List<Pair<Page, List<Part>>>
    /** The manifest lists the app's pages (a dev session's has none: dev serves every route). */
    val hasPages: Boolean get() = patterns.isNotEmpty()
    private val redirects: List<Rule>
    private val before: List<Rule>
    private val after: List<Rule>
    private val fallback: List<Rule>

    init {
        patterns = (NNJSON.asObjectList(routing?.get("pages")) ?: emptyList()).mapNotNull { p ->
            val page = p["page"] as? String ?: return@mapNotNull null
            val loading = NNJSON.asObject(p["loadingState"])
            val segments = (p["segments"] as? List<*>)?.map { it.toString() } ?: emptyList()
            Page(page, segments, p["dynamicParams"] as? Boolean, loading?.get("from") as? String, (loading?.get("depth") as? Number)?.toInt() ?: 0,
                p["slot"] as? String, p["revalidate"] == true, (p["loading"] as? Number)?.toInt(), (p["sharedLoading"] as? Number)?.toInt()) to
                page.split('/').filter { it.isNotEmpty() }.map(::part)
        }
        fun rules(list: Any?) = (NNJSON.asObjectList(list) ?: emptyList()).mapNotNull { r ->
            if (r["conditional"] == true) return@mapNotNull null // header, cookie, query or host conditions: the server's
            try {
                Rule(Pattern.compile(r["regex"] as String), r["destination"] as String, (r["keys"] as? List<*>)?.map { it.toString() } ?: emptyList())
            } catch (e: Exception) { null }
        }
        redirects = rules(routing?.get("redirects"))
        val rewrites = NNJSON.asObject(routing?.get("rewrites"))
        before = rules(rewrites?.get("beforeFiles"))
        after = rules(rewrites?.get("afterFiles"))
        fallback = rules(rewrites?.get("fallback"))
    }

    /** The layouts (directories below app/ joined by `/`, "" for the root layout) whose parallel slots have pages of their
     *  own (`routing.slots`); null: the app has no parallel slots besides modal ones. */
    val slotHosts: Set<String>? = (routing?.get("slots") as? List<*>)?.map { it.toString() }?.toSet()

    /** next.config `experimental.optimisticRouting` (`routing.optimisticRouting`; false: route trees are not predicted
     *  from another URL of their pattern, NNPrefetch.predicted; iOS NNRouteTable.optimisticRouting). */
    val optimisticRouting: Boolean = routing?.get("optimisticRouting") != false

    /** `routing.serverRules`: the app proxy's matchers and conditional next.config rules, compiled on the first link to a
     *  bundled page (a null one, which Java refuses, matches every URL; null: not known, an older compiler's deployment). */
    private val serverRules: List<Pattern?>? by lazy {
        (routing?.get("serverRules") as? List<*>)?.map { try { Pattern.compile(it as String) } catch (e: Exception) { null } }
    }

    /** Whether the server may answer `path` (as it gets it: the basePath included) with another page than the table says,
     *  or per user: one of `serverRules` matches it, as it is or decoded (Next tests both), or `unknown`, the table does not say which do (a link asks; a page shown is not refetched for that; iOS
     *  NNRouteTable.serverDecides). */
    fun serverDecides(path: String, unknown: Boolean = true): Boolean {
        val rules = serverRules ?: return unknown
        return rules.isNotEmpty() && setOf(path, NNPrefetchProtocol.decodeURIComponent(path) ?: path).any { p -> rules.any { it?.matcher(p)?.find() ?: true } }
    }

    /** Whether the table lists pages at all (a dev bundle's may not yet). */
    val isEmpty: Boolean get() = patterns.isEmpty()

    /** The page for `route` (`/path?query`) after next.config's rewrites (beforeFiles → static pages → afterFiles →
     *  dynamic pages → fallback), in Next's order; null: no page (a 404). */
    /** Named slots in shared layouts that follow a children navigation (e.g.
     *  a catch-all breadcrumb). Null if a shared host also needs default-slot
     *  retention or an independent slot navigation, handled by a full screen. */
    fun followingSlots(route: String, depth: Int): Map<String, Int>? {
        val hosts = slotHosts ?: return emptyMap()
        val page = match(route)?.page ?: return null
        if (page.slot != null) return null
        val parts = route.substringBefore('?').split('/').filter { it.isNotEmpty() }
        val slots = mutableMapOf<String, Int>()
        for (i in 0 until depth) {
            val host = page.segments.take(i)
            if (host.joinToString("/") !in hosts) continue
            if (i == depth - 1) return null
            val names = patterns.mapNotNull { (p, pattern) ->
                p.slot?.takeIf { p.segments == host && bind(parts, pattern) != null }
            }.distinct()
            if (names.isEmpty()) return null
            for (name in names) if (slots.put(name, i + 1) != null) return null
        }
        return slots
    }

    fun match(route: String): Match? {
        var path = route.substringBefore('?').substringBefore('#')
        proxyRewrite(path)?.let { path = it }
        rewrite(path, before)?.let { path = it }
        match(path, staticOnly = true)?.let { return it }
        rewrite(path, after)?.let { t -> match(t, staticOnly = false)?.let { return it } }
        match(path, staticOnly = false)?.let { return it }
        return rewrite(path, fallback)?.let { match(it, staticOnly = false) }
    }

    /** Where a page without a loading state shows an error (SPEC §4.1): among the `bundled` routes, the one whose
     *  layouts it shares most (the leading static directories they have in common: those layouts render the same; at
     *  least the root layout, the 404 page's, which is preferred among equals), and the depth of the first segment they
     *  do not share, where the error goes. Null when nothing is bundled. */
    fun errorShell(route: String, bundled: Collection<String>): Pair<String, Int>? {
        val own = match(route)?.page?.segments ?: emptyList()
        var best: String? = null
        var shared = -1
        for (r in bundled.sortedBy { it != "/_not-found" }) {
            val other = match(r)?.page?.segments ?: emptyList() // the 404 page: the root layout's only
            var k = 0
            while (k < own.size && k < other.size && own[k] == other[k] && !own[k].startsWith("[")) k++
            if (k > shared) { best = r; shared = k }
        }
        return best?.let { it to shared + 1 }
    }

    /** The next.config redirect for `route`: its target, the query kept. */
    fun redirect(route: String): String? {
        val path = route.substringBefore('?')
        val query = if (route.contains('?')) route.substringAfter('?') else ""
        for (r in redirects) {
            val target = apply(r, path) ?: continue
            return if (query.isEmpty()) target else target + (if (target.contains('?')) "&" else "?") + query
        }
        return null
    }

    private fun rewrite(path: String, rules: List<Rule>): String? {
        for (r in rules) apply(r, path)?.let { return it.substringBefore('?') }
        return null
    }

    private fun match(path: String, staticOnly: Boolean): Match? {
        val parts = path.split('/').filter { it.isNotEmpty() }
        for ((page, pattern) in patterns) {
            if (staticOnly && pattern.any { it !is Part.Literal }) continue
            val params = bind(parts, pattern) ?: continue
            return Match(page, path, params, segmentValues(page.segments, params))
        }
        return null
    }

    // ---- the app's proxy rewrites, learned from the server (iOS NNRouteTable.learnProxyRewrite) ------------------------

    /** The server answered a request for `path` with the page of `rewritten` (the proxy rewrote it). The path is
     *  learned as is; a prefix the proxy put before it (`/polls` → `/en/polls`) predicts paths not requested yet, but
     *  only once it is clearly the proxy's pattern: it fills a dynamic first segment of the app's routes (`[locale]` =
     *  `en`, from any path, `/` too), or two different paths other than `/` showed it. A rewrite of `/` alone (`/` →
     *  `/home`) predicts nothing; the server's rewrite to an intercepting route is never learned. Any thread. */
    fun learnProxyRewrite(path: String, rewritten0: String) {
        val p = path.substringBefore('?')
        // (`/` → `/en/` from a proxy that rewrites to `new URL('/en' + pathname)`: the page is `/en`'s, as Next's tree
        // says; a trailing slash the request had not would hide the prefix: next-conformance-11, interception-middleware-
        // rewrite. A trailingSlash app's `/about/` → `/en/about/` keeps both: its prefix is `/en` as it is)
        val slashed = p.length > 1 && p.endsWith("/")
        val rewritten = if (!slashed && rewritten0.length > 1 && rewritten0.endsWith("/")) rewritten0.dropLast(1) else rewritten0
        if (rewritten == p || !rewritten.startsWith("/") || NNIntercepts.isInterceptionPath(rewritten)) return
        val suffix = if (p == "/") "" else p
        val prefix = if (rewritten.endsWith(suffix)) rewritten.dropLast(suffix.length) else ""
        val isPrefix = prefix.length > 1 && !prefix.endsWith("/")
        val fillsParam = isPrefix && fillsDynamicFirstSegment(prefix, rewritten)
        synchronized(proxy) {
            if (proxy.paths.put(p, rewritten) != rewritten) proxy.version++
            if (!isPrefix) return
            if (p != "/") proxy.prefixSeen.getOrPut(prefix) { HashSet() }.add(p)
            if ((fillsParam || (proxy.prefixSeen[prefix]?.size ?: 0) >= 2) && proxy.prefix != prefix) { proxy.prefix = prefix; proxy.version++ }
        }
    }

    /** The server answered a request for `path` without a rewrite: what was learned or predicted for it was wrong (or
     *  the proxy changed, e.g. after signing in) and is forgotten. Returns whether the table changed. Any thread. */
    fun learnNoProxyRewrite(path: String): Boolean {
        val p = path.substringBefore('?')
        val predicted = synchronized(proxy) { if (proxy.paths[p] == null) proxy.prefix else null }?.takeIf { proxyRewrite(p) != null }
        synchronized(proxy) {
            var changed = proxy.paths.remove(p) != null
            if (predicted != null && proxy.prefix == predicted) {
                proxy.prefix = null
                proxy.prefixSeen.remove(predicted)
                changed = true
            }
            if (changed) proxy.version++
            return changed
        }
    }

    /** Whether the proxy served `path`, a static page of the app, as another page (`rewritten`): Edge's `/` is its
     *  signed-in workspace and, for a request without a session cookie, the landing. What showed for such a URL depends
     *  on the request (a cookie, a header), not on the URL alone, so a link to it never shows it again before the server
     *  answers (NNNavigator.go, a link to the page below; edge-logged-in-2). Not an i18n or tenant prefix (`/polls` →
     *  `/en/polls`): such a URL is no static page of its own. iOS NNRouteTable.proxyChoseAnotherPage. */
    fun proxyChoseAnotherPage(path: String, rewritten: String): Boolean {
        val own = match(path.substringBefore('?'), staticOnly = true) ?: return false
        return match(rewritten.substringBefore('?'), staticOnly = false)?.page?.page != own.page.page
    }

    /** Whether the server's last answer for `path` was another page the proxy chose (the rewrite learned for it):
     *  NNNavigator's check when the page's own payload does not say (a launch's streamed snapshot). */
    fun proxyChoseAnotherPage(path: String): Boolean {
        val p = path.substringBefore('?')
        val rewritten = synchronized(proxy) { proxy.paths[p] } ?: return false
        return proxyChoseAnotherPage(p, rewritten)
    }

    /** `/en` is one segment and the page `rewritten` matches binds it to a `[param]` first segment (`/[locale]/…`). */
    private fun fillsDynamicFirstSegment(prefix: String, rewritten: String): Boolean {
        val segment = prefix.drop(1)
        if (segment.contains('/')) return false
        val m = match(rewritten, staticOnly = false) ?: return false
        val first = patterns.firstOrNull { it.first.page == m.page.page }?.second?.firstOrNull() as? Part.Param ?: return false
        return m.params[first.name] == segment
    }

    /** A `Next-Url` as Next's router derives it, from the tree the server rendered (extractPathFromFlightRouterState):
     *  the path after the app's proxy rewrite (`/` → `/en` with an i18n proxy), so interception rules written against
     *  the rewritten paths match it; a path already below the learned prefix (a modal's host, `/en`) as it is (iOS
     *  NNRouteTable.proxyPath; next-conformance-11, interception-dynamic-segment-middleware). Any thread. */
    fun proxyPath(nextUrl: String): String {
        val path = nextUrl.substringBefore('?').substringBefore('#')
        return proxyRewrite(path) ?: path
    }

    /** Where the proxy sends `path`: as learned for it, else after the learned prefix when a page matches that. */
    private fun proxyRewrite(path: String): String? = prediction(path).let { if (it.second) null else it.first }

    /** The learned prefix's prediction for `path` (or what was learned for it), and whether it is ambiguous: a page
     *  matches `path` itself as well, through as many literal segments (`/en` after `/de` with `[locale]/page` and
     *  `[locale]/[page]`: a locale switch or a page `en`). Only the server knows; the navigator waits for it
     *  (`awaitsServer`), as Next's does. A direct match through more literals (`/intern`, outside the proxy's matcher)
     *  is the page, a prediction through more (`/schlaeger` → `/de/schlaeger`) the proxy's (iOS NNRouteTable.prediction). */
    private fun prediction(path: String): Pair<String?, Boolean> {
        val (known, prefix) = synchronized(proxy) { proxy.paths[path] to proxy.prefix }
        if (known != null) return known to false
        if (prefix == null || path == prefix || path.startsWith("$prefix/")) return null to false
        val target = prefix + if (path == "/") "" else path
        val predicted = match(target, staticOnly = false) ?: return null to false
        val direct = match(path, staticOnly = true) ?: match(path, staticOnly = false) ?: return target to false
        val (p, d) = literals(predicted) to literals(direct)
        return if (p == d) null to true else (if (p > d) target else null) to false
    }

    private fun literals(m: Match): Int = patterns.firstOrNull { it.first.page == m.page.page }?.second?.count { it is Part.Literal } ?: 0

    /** Whether only the server can tell which page `route` is (`prediction`: a locale switch `/en` while the proxy's
     *  learned prefix is `/de`): the navigator knows no segments for it until the server answers (iOS
     *  NNRouteTable.awaitsServer). Any thread. */
    fun awaitsServer(route: String): Boolean = prediction(route.substringBefore('?').substringBefore('#')).second

    companion object {
        /** The page's first URL survives a pop. Keep its encoded fragment out of route and payload lookups. */
        fun forwardUrl(route: String, firstUrl: String): String =
            if (firstUrl.startsWith("$route#")) firstUrl else route

        /** The path a deep link of the app's scheme names (iOS NNDeepLink.route): `nn-<application id>://product/77?x#a` →
         *  `/product/77?x#a` (the host is the first segment), `nn-<application id>://` → `/`; null for another scheme or a
         *  URL that does not parse. Parsed leniently, as iOS (NNLinkRules.uri: `?q=a|b` is `?q=a%7Cb`). Not normalized
         *  yet (dot segments: the navigator's `route`). */
        fun deepLinkPath(url: String, scheme: String): String? {
            if (url.equals("$scheme://", ignoreCase = true)) return "/" // (java.net.URI wants an authority after //)
            val u = NNLinkRules.uri(url) ?: return null
            if (!u.scheme.equals(scheme, ignoreCase = true)) return null
            val host = u.rawAuthority ?: ""
            val path = ((if (host.isEmpty()) "" else "/$host") + (u.rawPath ?: "")).ifEmpty { "/" }
            return path + (u.rawQuery?.let { "?$it" } ?: "") + (u.rawFragment?.let { "#$it" } ?: "")
        }

        /** The table of the last manifest (by identity: a dev bundle reload brings a new one). */
        @Volatile private var cached: Pair<Map<String, Any?>, NNRoutes>? = null

        fun of(manifest: Map<String, Any?>): NNRoutes {
            cached?.let { (m, t) -> if (m === manifest) return t }
            val t = NNRoutes(NNJSON.asObject(manifest["routing"]), NNProxyRewrites.app)
            cached = manifest to t
            return t
        }

        /** A table of its own (the tests'): `proxy`, its own learned rewrites unless shared. */
        fun create(routing: Map<String, Any?>?, proxy: NNProxyRewrites = NNProxyRewrites()) = NNRoutes(routing, proxy)

        /** A page that could not be loaded (SPEC §4.1; one design on both twins, iOS NNSegments.errorPayload): centred in
         *  the system font and the app's colours (its layouts' styles; the app's own font may not have loaded, and alone
         *  it was the initial serif), "Could not load <route>", why
         *  (`message`), and a "Try again" button (`retry`: the element NNNavigator.retry answers, `RETRY_ATTRIBUTE`;
         *  `retrying`: that request is on its way, the button dimmed and "busy"). With `shell` (the route's loading state, or a
         *  bundled page whose layouts it shares: `errorShell`), in its layouts where the segment at `depth` goes, `top`
         *  CSS px below the top (the status bar of an edge-to-edge page: `viewportFit: 'cover'`). */
        /** `colors` (the navigator's: NNSplash.errorColors, CSS light-dark() pairs of background and text): a page
         *  without the app's layouts follows the appearance (`color-scheme: light dark`) in the splash's colours, never
         *  white in dark mode or on a dark splash (iOS: the same). */
        fun errorPayload(route: String, message: String, shell: NNRoutePayload? = null, depth: Int = 0, top: Double = 0.0,
                         retry: Boolean = true, retrying: Boolean = false, title: String? = null, button: String = "Try again",
                         colors: Pair<String?, String>? = null, card: NNUpdatePageCard? = null): NNRoutePayload {
            fun style(vararg p: Pair<String, Any>) = NNValue.Obj(linkedMapOf(*p.map { (k, v) -> k to (if (v is String) NNValue.Str(v) else NNValue.Number((v as Number).toDouble())) }.toTypedArray()))
            if (card != null) return updateCard(route, title ?: "", message, button, retrying, card, shell, depth, top, ::style)
            val lines = mutableListOf<NNNode>(
                NNNode.Element("p", null, mapOf("style" to style("margin" to "0", "fontSize" to 17, "fontWeight" to 600, "lineHeight" to 1.35)), listOf(NNNode.Text(title ?: "Could not load $route"))),
                NNNode.Element("p", null, mapOf("style" to style("margin" to "8px 0 0", "maxWidth" to "34em", "fontSize" to 15, "lineHeight" to 1.4, "opacity" to 0.65)), listOf(NNNode.Text(message))))
            if (retry) {
                val link = linkedMapOf<String, NNValue>("href" to NNValue.Str(route), "replace" to NNValue.Bool(true), "role" to NNValue.Str("button"))
                link[RETRY_ATTRIBUTE] = NNValue.Str(if (retrying) "busy" else "")
                link["style"] = style("display" to "inline-block", "marginTop" to "20px", "padding" to "10px 22px", "border" to "1px solid currentColor",
                    "borderRadius" to "999px", "color" to "inherit", "textDecoration" to "none", "fontSize" to 15, "fontWeight" to 600, "opacity" to (if (retrying) 0.4 else 1))
                lines.add(NNNode.Element("a", null, link, listOf(NNNode.Text(button))))
            }
            val blockStyle = style("display" to "flex", "flexDirection" to "column",
                "alignItems" to "center", "justifyContent" to "center", "textAlign" to "center", "fontFamily" to "system-ui", "boxSizing" to "border-box", "minHeight" to "60vh",
                "padding" to "${fmt(top + 24)}px 24px 24px")
            val retry = NNNode.Element("div", null, mapOf("data-nn-error" to NNValue.Str(route), "style" to blockStyle), lines)
            // the root alone, without the app's layouts: with `colors` (the navigator's), a document of its own whose root
            // has them (html > body > the block): the root's background is the canvas's, the whole screen (CSS Backgrounds 3
            // §2.11.2), and its color-scheme the canvas's in dark mode without one (a block's own background left the
            // canvas white around it). (NNSegments.swift's twin.)
            val aloneBlock = if (colors == null) retry else NNNode.Element("html", null, mapOf("style" to NNValue.Obj(linkedMapOf<String, NNValue>(
                "colorScheme" to NNValue.Str("light dark"), "color" to NNValue.Str(colors.second)).apply {
                colors.first?.let { put("backgroundColor", NNValue.Str(it)) }
            })), listOf(NNNode.Element("body", null, emptyMap(), listOf(retry))))
            val alone = NNRoutePayload(NNRoutePayload.Kind.UNKNOWN, null, route, listOf(aloneBlock), NNRouteMetadata(), NNRouteResources(), emptyList(), true)
            if (shell == null) return alone
            val segment = NNIntercepts.slotNode(shell.tree, "children", depth) as? NNNode.Element ?: return alone
            val content = alone.copy(tree = listOf(segment.copy(children = listOf(retry))))
            return NNIntercepts.withSlot(shell, content, "children", depth)?.copy(isComplete = true) ?: alone
        }

        /** G1's "Update to continue" page as the update sheet (the twin of iOS's
         *  NNUpdateCard in the page's status): a Material 3 card on the tapped page (nothing of it shown yet: no dim) with the app's icon (`icon`: a data:
         *  URL), the title, one sentence and one filled primary button (the retry element: NNNavigator.retry updates);
         *  `retrying`: "Updating…", the button dimmed and busy; `failure`: the switch did not happen, said under the button. */
        private fun updateCard(route: String, title: String, message: String, button: String, busy: Boolean, card: NNUpdatePageCard,
                               shell: NNRoutePayload?, depth: Int, top: Double, style: (Array<out Pair<String, Any>>) -> NNValue.Obj): NNRoutePayload {
            fun st(vararg p: Pair<String, Any>) = style(p)
            val d = card.dark
            val (surface, onSurface, variant) = if (d) Triple("#2B2930", "#E6E0E9", "#CAC4D0") else Triple("#ECE6F0", "#1D1B20", "#49454F")
            val hex = { c: Int -> String.format("#%06X", c and 0xFFFFFF) }
            val (primary, onPrimary, error) = Triple(hex(card.accent), hex(card.onAccent), if (d) "#F2B8B5" else "#B3261E")
            val rows = mutableListOf<NNNode>()
            card.icon?.let { rows.add(NNNode.Element("img", null, mapOf("src" to NNValue.Str(it), "alt" to NNValue.Str(""),
                "style" to st("width" to "64px", "height" to "64px", "borderRadius" to "16px", "marginBottom" to "16px")), emptyList())) }
            rows.add(NNNode.Element("p", null, mapOf("style" to st("margin" to "0", "fontSize" to 24, "lineHeight" to 1.3, "color" to onSurface)), listOf(NNNode.Text(title))))
            rows.add(NNNode.Element("p", null, mapOf("style" to st("margin" to "8px 0 0", "fontSize" to 14, "lineHeight" to 1.45, "color" to variant)), listOf(NNNode.Text(message))))
            val link = linkedMapOf<String, NNValue>("href" to NNValue.Str(route), "replace" to NNValue.Bool(true), "role" to NNValue.Str("button"))
            link[RETRY_ATTRIBUTE] = NNValue.Str(if (busy) "busy" else "")
            link["style"] = st("display" to "block", "boxSizing" to "border-box", "width" to "100%", "marginTop" to "24px", "padding" to "14px 24px",
                "borderRadius" to "999px", "backgroundColor" to primary, "color" to onPrimary, "textDecoration" to "none", "fontSize" to 15,
                "fontWeight" to 500, "opacity" to (if (busy) 0.6 else 1))
            rows.add(NNNode.Element("a", null, link, listOf(NNNode.Text(if (busy) "Updating…" else button))))
            card.failure?.takeIf { !busy }?.let {
                rows.add(NNNode.Element("p", null, mapOf("style" to st("margin" to "8px 0 0", "fontSize" to 12, "lineHeight" to 1.4, "color" to error)), listOf(NNNode.Text(it))))
            }
            val box = NNNode.Element("div", null, mapOf("style" to st("display" to "flex", "flexDirection" to "column", "alignItems" to "center",
                "boxSizing" to "border-box", "width" to "100%", "maxWidth" to "360px", "padding" to "28px 24px 24px", "borderRadius" to "28px",
                "backgroundColor" to surface, "boxShadow" to "0 8px 24px rgba(0,0,0,0.25)")), rows)
            val block = NNNode.Element("div", null, mapOf("data-nn-error" to NNValue.Str(route), "style" to st("display" to "flex", "flexDirection" to "column",
                "alignItems" to "center", "justifyContent" to "center", "textAlign" to "center", "fontFamily" to "system-ui", "boxSizing" to "border-box",
                "minHeight" to "70vh", "padding" to "${fmt(top + 24)}px 24px 24px")), listOf(box))
            val alone = NNRoutePayload(NNRoutePayload.Kind.UNKNOWN, null, route, listOf(block), NNRouteMetadata(), NNRouteResources(), emptyList(), true)
            if (shell == null) return alone
            val segment = NNIntercepts.slotNode(shell.tree, "children", depth) as? NNNode.Element ?: return alone
            return NNIntercepts.withSlot(shell, alone.copy(tree = listOf(segment.copy(children = listOf(block)))), "children", depth)?.copy(isComplete = true) ?: alone
        }

        /** The attribute of an error page's "Try again" (errorPayload): a tap on it retries the page in place
         *  (NNNavigator.retry), no navigation. */
        const val RETRY_ATTRIBUTE = "data-nn-retry"

        /** CSS px as JavaScript prints them (24, 48.5): the same style text in both twins. */
        private fun fmt(v: Double): String = if (v == Math.floor(v) && Math.abs(v) < 1e15) v.toLong().toString() else v.toString()

        /** What a page shows while the deployment that answered it is adopted (SPEC §15.1: its payload is never
         *  rendered): its layouts (`shell`, as errorPayload's) with nothing where the page goes; a blank page without
         *  one. The page's loading state, iOS's (a navigation keeps it until the deployment is adopted or Reload). */
        /** A whole route's payload of another URL of the same path (another query: the same layouts) as this URL's
         *  loading state: the loading.tsx boundary of the segment at `depth` (the Suspense the segment one level deeper
         *  sits in) with its content pending, as Flight.parseLoadingState cuts at parse time (Next's search params
         *  aliasing). null when that segment has no loading boundary in `payload`. iOS NNSegments.loadingState. */
        fun loadingState(payload: NNRoutePayload, depth: Int): NNRoutePayload? {
            var cut = false
            fun boundary(nodes: List<NNNode>): List<NNNode> = nodes.map { n -> // the loading Suspense, inside the segment's template
                when {
                    n is NNNode.Suspense -> { cut = true; n.copy(children = listOf(NNNode.Pending("slot:children"))) }
                    n is NNNode.Element && n.tag != "nn-segment" -> n.copy(children = boundary(n.children))
                    n is NNNode.Client -> n.copy(children = boundary(n.children))
                    else -> n
                }
            }
            fun walk(nodes: List<NNNode>): List<NNNode> = nodes.map { n ->
                when (n) {
                    is NNNode.Element -> {
                        val d = n.props["depth"]?.number?.toInt()
                        if (n.tag == "nn-segment" && (n.props["slot"]?.string ?: "children") == "children" && d != null && d > depth)
                            if (d == depth + 1) n.copy(children = boundary(n.children)) else n
                        else n.copy(children = walk(n.children))
                    }
                    is NNNode.Client -> n.copy(children = walk(n.children))
                    is NNNode.Suspense -> n.copy(children = walk(n.children))
                    else -> n
                }
            }
            val tree = walk(payload.tree)
            return if (cut) payload.copy(tree = tree, isComplete = false) else null
        }

        /** Whether what `payload` shows at `depth` is complete: no pending row in that segment's boundary (a whole route's
         *  payload without one: its whole tree), not an ISR fallback shell. A segment navigation that swaps the segment at
         *  `depth` needs nothing else from it: the layouts above are the page shown's. iOS NNRouter.isComplete. */
        fun isComplete(payload: NNRoutePayload, depth: Int): Boolean {
            if (payload.isFallback) return false
            val content = NNIntercepts.slotNode(payload.tree, "children", depth)?.let { listOf(it) } ?: payload.tree.takeIf { topDepth(it) == null } ?: return false
            return NNStreamSnapshots.pendingCount(content) == 0
        }

        /** Whether `payload` can show at once for a segment navigation that swaps the segment at `depth` (0: the whole
         *  route): it holds that segment, and not as a hole outside every Suspense boundary. React commits nothing of
         *  such a tree (Next renders the navigation in a transition): the page shown stays until the answer. The
         *  bundle's App Shell of a `[locale]` whose layout reads the request rendered a blank page (racketshop C-194).
         *  iOS NNRouter.load. */
        fun placesSegment(payload: NNRoutePayload, depth: Int): Boolean = depth == 0 ||
            NNIntercepts.slotNode(payload.tree, "children", depth)?.let { !NNStreamSnapshots.hasPendingOutsideSuspense(listOf(it)) } == true

        /** Where a navigation request starts when `payload` (what shows at once: a prefetch, the page shown) already
         *  holds the segments from `depth` down to it: the first segment whose own content (without the segment below
         *  it) has a pending row, at most the page (`page`, its depth). Next's router asks only for what its cache
         *  lacks (createDynamicRequestTree's `refetch` marker): the server leaves out the static layouts a prefetch
         *  brought. null when that is `depth` itself. iOS NNSegments.refetchDepth. */
        fun refetchDepth(payload: NNRoutePayload, depth: Int, page: Int): Int? {
            if (payload.isFallback || depth <= 0) return null
            var d = depth
            while (d < page) {
                val node = NNIntercepts.slotNode(payload.tree, "children", d) ?: break
                val next = NNIntercepts.slotNode(listOf(node), "children", d + 1) ?: break
                if (NNStreamSnapshots.pendingCount(listOf(node)) != NNStreamSnapshots.pendingCount(listOf(next))) break
                if (hasTemplate(next)) break // (not into a boundary with a user template.tsx: only the layout above renders it)
                d++
            }
            return if (d > depth) d else null
        }

        /** The layouts of a complete page down to the one at `depth` (the root layout 0), as the static response of that
         *  layout's segment would hold them: the slot below left out, no head (a page's). null when the tree does not show
         *  exactly what such a response would: parallel slots, a template.tsx or a Suspense right in the boundary (a
         *  loading.tsx, which that response carries). iOS NNSegments.layoutPart. */
        fun layoutPart(payload: NNRoutePayload, depth: Int): NNRoutePayload? {
            fun slots(nodes: List<NNNode>): Boolean = nodes.any { n ->
                when (n) {
                    is NNNode.Element -> if (n.tag == "nn-segment" && (n.props["slot"]?.string ?: "children") != "children") true else slots(n.children)
                    is NNNode.Client -> slots(n.children)
                    is NNNode.Suspense -> slots(n.children) || slots(n.fallback)
                    else -> false
                }
            }
            val below = NNIntercepts.slotNode(payload.tree, "children", depth + 1) as? NNNode.Element ?: return null
            if (hasTemplate(below) || below.children.any { it is NNNode.Suspense } || slots(payload.tree) || NNStreamSnapshots.pendingCount(payload.tree) != 0) return null
            fun walk(nodes: List<NNNode>): List<NNNode> = nodes.map { n ->
                when (n) {
                    is NNNode.Element -> if (n.tag == "nn-segment" && n.props["depth"]?.number?.toInt() == depth + 1)
                        n.copy(props = n.props - listOf("segment", "param", "type"), children = listOf(NNNode.Pending("slot:children")))
                    else n.copy(children = walk(n.children))
                    is NNNode.Client -> n.copy(children = walk(n.children))
                    is NNNode.Suspense -> n.copy(children = walk(n.children))
                    else -> n
                }
            }
            return payload.copy(kind = NNRoutePayload.Kind.SEGMENT_PREFETCH, tree = walk(payload.tree), metadata = NNRouteMetadata()).also {
                it.isPartial = false
                it.staleTime = payload.staleTime
                it.needsRuntimeRequest = payload.needsRuntimeRequest
                it.prefetchNeedsRuntime = payload.prefetchNeedsRuntime
                it.varyParams = payload.varyParams
            }
        }

        /** Whether the boundary has a user template.tsx around its content (FlightTreeBuilder's `template` prop). */
        fun hasTemplate(node: NNNode): Boolean = node is NNNode.Element && node.props["template"] != null

        /** Whether a navigation to `match`'s page, which only `slot` at `depth` has, may ask for that slot only and lay the
         *  answer over `payload`, the page left: the same host layout, whose one other slot is that one (a request tree
         *  that leaves one out renders it too). iOS NNRouter.slotBase. */
        fun laysSlot(payload: NNRoutePayload, match: Match, slot: String, depth: Int): Boolean {
            for (d in 1 until depth) {
                val props = (NNIntercepts.slotNode(payload.tree, "children", d) as? NNNode.Element)?.props ?: return false
                val dir = match.page.segments[d - 1]
                val name = dir.trim('[', ']').removePrefix("...")
                if (props["segment"]?.string != name) return false
                if (dir.startsWith("[") && (props["param"]?.string ?: "") != (match.params[name].let { if (it is List<*>) it.joinToString("/") else it?.toString() } ?: "")) return false
            }
            fun slots(nodes: List<NNNode>): List<String> = nodes.flatMap { n ->
                when (n) {
                    is NNNode.Element -> {
                        val at = if (n.tag == "nn-segment") n.props["depth"]?.number?.toInt() else null
                        if (at == null || at < depth && n.props["slot"]?.string.let { it == null || it == "children" }) slots(n.children)
                        else if (at == depth) listOf(n.props["slot"]?.string ?: "children") else emptyList()
                    }
                    is NNNode.Client -> slots(n.children)
                    is NNNode.Suspense -> slots(n.children) + slots(n.fallback)
                    else -> emptyList()
                }
            }
            val found = slots(payload.tree).filter { it != "children" }
            return found.isNotEmpty() && found.all { it == slot }
        }

        /** A fallback shell for an uncovered param can keep its prerendered
         *  ancestors only if every hole is inside the subtree to be replaced. */
        fun fallbackDepth(payload: NNRoutePayload, segments: List<String>): Int? {
            val depth = segments.indexOfFirst { it.startsWith("[") } + 1
            if (depth <= 0 || !laysPage(payload, depth)) return null
            val child = NNIntercepts.slotNode(payload.tree, "children", depth) ?: return null
            return depth.takeIf { NNStreamSnapshots.pendingCount(payload.tree) == NNStreamSnapshots.pendingCount(listOf(child)) }
        }

        /** Whether a link to the URL shown (or to the page right below) may ask for its page segment only (`depth`) and
         *  lay the answer over `payload` (`graft`): the page's boundary is there, without a user template.tsx (only the
         *  layout above renders it), and the route has no parallel slot (Next refetches every slot's page then,
         *  render-tree.js isLeafSegment && isSamePageNavigation: natively the whole route is asked). iOS NNSegments.laysPage. */
        fun laysPage(payload: NNRoutePayload, depth: Int): Boolean {
            val node = NNIntercepts.slotNode(payload.tree, "children", depth) ?: return false
            fun slots(nodes: List<NNNode>): Boolean = nodes.any { n ->
                when (n) {
                    is NNNode.Element -> if (n.tag == "nn-segment" && (n.props["slot"]?.string ?: "children") != "children") true else slots(n.children)
                    is NNNode.Client -> slots(n.children)
                    is NNNode.Suspense -> slots(n.children) || slots(n.fallback)
                    else -> false
                }
            }
            return !hasTemplate(node) && !slots(payload.tree)
        }

        /** The answer of a request that started at `depth` (`refetchDepth`) laid over `base` (what it was asked for):
         *  the answer's content in base's boundary, as the LayoutRouters above render it (FlightTreeBuilder.layoutRouter,
         *  which the answer does not carry; Next's client keeps them in its cache): base's boundary props and loading
         *  Suspense kept, a redirect() followed, notFound() / forbidden() / unauthorized() in the nearest boundary of base
         *  with that fallback, a thrown error in the nearest with an error.tsx (both replace that boundary's content, as
         *  NNScreen.showClientError); head items of the layouts above kept (NNHeadItem.merge), the answer's route
         *  metadata. null when either lacks that boundary (the server answered from elsewhere: a redirect, another root
         *  layout), when no boundary of base catches what the content threw and when the boundary that takes the
         *  content has a user template.tsx: NNNavigator asks for the whole route then. iOS NNSegments.graft. */
        /** A whole route's answer that holds that segment is shown as it came: Next answers a fully static page with its
         *  prerender whole, whatever segment the request tree starts at (and its client takes the answer from where it
         *  starts).
         *  `boundaries` false (a runtime prefetch's answer, NNPrefetch.Base): the content laid as it came, its redirect or
         *  error left for the navigation that shows it (iOS). */
        /** `slot`: the parallel slot's boundary at `depth` (a page only a slot has: NNPrefetchProtocol.slotRequest), which
         *  takes the answer's segment with its content (the page left showed another one there). */
        fun graft(answer: NNRoutePayload, base: NNRoutePayload, depth: Int, boundaries: Boolean = true, slot: String = "children", replaceParam: Boolean = false): NNRoutePayload? {
            val asked = NNIntercepts.slotNode(answer.tree, slot, depth) as? NNNode.Element ?: return null
            val content = asked.children
            if (slot == "children") { if ((topDepth(answer.tree) ?: return answer) != depth) return null }
            else {
                val top = answer.tree.firstOrNull { it !is NNNode.Text || it.value.isNotBlank() } as? NNNode.Element ?: return null
                if (top !== asked) return if (top.tag == "html") answer else null
            }
            val slotAt = { d: Int -> if (d == depth) slot else "children" }
            // the nearest boundary of base at `depth` or above whose props give what it shows instead of its content
            fun catching(shows: (Map<String, NNValue>, Int) -> List<NNNode>?): Pair<Int, List<NNNode>>? {
                for (d in depth downTo 1) {
                    val props = (NNIntercepts.slotNode(base.tree, slotAt(d), d) as? NNNode.Element)?.props ?: return null
                    shows(props, d)?.let { return d to it }
                }
                return null
            }
            var at = depth
            var laid = content
            var inLoading = true
            var noindex = false
            val digest = if (boundaries) FlightTreeBuilder.routerErrorDigest(content) else null
            val caught = if (digest == null && boundaries) FlightTreeBuilder.caughtError(content) else null
            if (digest != null) {
                val redirect = FlightTreeBuilder.redirectNode(digest)
                if (redirect != null) laid = listOf(redirect) else { // NEXT_HTTP_ERROR_FALLBACK;404|403|401
                    val status = digest.removePrefix("NEXT_HTTP_ERROR_FALLBACK;")
                    val (d, nodes) = catching { props, _ -> (props["httpFallbacks"]?.obj?.get(status) as? NNValue.Nodes)?.nodes } ?: return null
                    at = d; laid = nodes; noindex = true
                }
            } else if (caught != null) { // (error.tsx: outside the loading Suspense)
                val (d, nodes) = catching { props, d ->
                    val ref = props["errorComponent"]?.obj
                    val id = ref?.get("id")?.string
                    if (ref == null || id == null) null
                    else listOf(NNNode.Client(NNClientRef(id, ref["path"]?.string, ref["export"]?.string ?: "default", null), null,
                        mapOf("error" to NNValue.Tagged("Error", (caught as? NNNode.Error)?.digest ?: ""), "\$nnDepth" to NNValue.Number((d - 1).toDouble())),
                        listOf(caught)))
                } ?: return null
                at = d; laid = nodes; inLoading = false
            }
            var shown = NNIntercepts.slotNode(base.tree, slotAt(at), at) as? NNNode.Element ?: return null
            if ((slot != "children" || replaceParam) && at == depth) shown = shown.copy(props = shown.props.filterKeys { it != "segment" && it != "param" && it != "type" } +
                asked.props.filterKeys { it == "segment" || it == "param" || it == "type" })
            if (hasTemplate(shown)) return null // (only the layout above renders its template.tsx)
            val loading = (shown.children.singleOrNull() as? NNNode.Suspense)?.takeIf { inLoading } // (loading.tsx: outside the content)
            val node = shown.copy(children = if (loading != null) listOf(loading.copy(children = laid)) else laid)
            val out = NNIntercepts.withSlot(base, answer.copy(tree = listOf(node)), slotAt(at), at) ?: return null
            out.redirectedTo = answer.redirectedTo // (an HTTP redirect to another query of this path: where it landed)
            out.metadata = answer.metadata
            out.head = NNHeadItem.merge(base.head, answer.head, depth)
            if (noindex) out.head = out.head + NNHeadItem.robotsNoindex // (Next's boundary renders it with the fallback)
            out.resources = base.resources.copy(css = (base.resources.css + answer.resources.css).distinct().toMutableList())
            out.isComplete = answer.isComplete
            out.isPartial = answer.isPartial
            out.kind = answer.kind
            out.dynamicStaleTime = answer.dynamicStaleTime // (a live answer: its own stale time, not the prefetch's)
            out.globalError = base.globalError ?: answer.globalError // (copy() leaves the body's fields out: base's kept)
            out.routeTree = base.routeTree
            return out
        }

        /** The depth of a segment-only payload (a navigation response starts with the boundary of the segment the
         *  request refetched), null for a whole route's, also when the root layout is below a segment (the payload
         *  starts with that segment's boundary and the `<html>` it renders). iOS NNSegments.topDepth. */
        fun topDepth(tree: List<NNNode>): Int? {
            fun first(nodes: List<NNNode>) = nodes.firstOrNull { it !is NNNode.Text || it.value.isNotBlank() }
            fun startsDocument(nodes: List<NNNode>): Boolean = when (val n = first(nodes)) {
                is NNNode.Element -> n.tag == "html" || startsDocument(n.children)
                is NNNode.Client -> startsDocument(n.children)
                is NNNode.Suspense -> startsDocument(n.children)
                else -> false
            }
            val n = first(tree) as? NNNode.Element ?: return null
            if (n.tag != "nn-segment" || (n.props["slot"]?.string ?: "children") != "children" || startsDocument(n.children)) return null
            return n.props["depth"]?.number?.toInt()
        }

        fun waitingPayload(route: String, shell: NNRoutePayload? = null, depth: Int = 0): NNRoutePayload {
            val blank = NNNode.Element("div", null, emptyMap(), emptyList())
            val alone = NNRoutePayload(NNRoutePayload.Kind.UNKNOWN, null, route, listOf(blank), NNRouteMetadata(), NNRouteResources(), emptyList(), true)
            if (shell == null) return alone
            val segment = NNIntercepts.slotNode(shell.tree, "children", depth) as? NNNode.Element ?: return alone
            val content = alone.copy(tree = listOf(segment.copy(children = emptyList())))
            return NNIntercepts.withSlot(shell, content, "children", depth)?.copy(isComplete = true) ?: alone
        }

        private fun part(s: String): Part = when {
            s.startsWith("[[...") && s.endsWith("]]") -> Part.Optional(s.substring(5, s.length - 2))
            s.startsWith("[...") && s.endsWith("]") -> Part.CatchAll(s.substring(4, s.length - 1))
            s.startsWith("[") && s.endsWith("]") -> Part.Param(s.substring(1, s.length - 1))
            else -> Part.Literal(s)
        }

        /** The params `parts` bind to `pattern`, or null when it does not match. */
        private fun bind(parts: List<String>, pattern: List<Part>): Map<String, Any>? {
            val params = LinkedHashMap<String, Any>()
            var i = 0
            for (p in pattern) {
                when (p) {
                    is Part.Literal -> { if (i >= parts.size || parts[i] != p.s) return null; i++ }
                    is Part.Param -> { if (i >= parts.size) return null; params[p.name] = parts[i]; i++ }
                    is Part.CatchAll -> { if (i >= parts.size) return null; params[p.name] = parts.subList(i, parts.size).toList(); i = parts.size }
                    is Part.Optional -> { if (i < parts.size) params[p.name] = parts.subList(i, parts.size).toList(); i = parts.size }
                }
            }
            return if (i == parts.size) params else null
        }

        /** Next's selected segment values: a group's name, a param's value, a catch-all's values joined by `/`; the list
         *  ends at an empty optional catch-all (that segment has no value). */
        private fun segmentValues(directories: List<String>, params: Map<String, Any>): List<String> {
            val values = ArrayList<String>()
            for (dir in directories) {
                val value = when (val part = part(dir)) {
                    is Part.Literal -> part.s
                    is Part.Param -> params[part.name] as? String ?: ""
                    is Part.CatchAll -> (params[part.name] as? List<*>)?.joinToString("/") ?: ""
                    is Part.Optional -> (params[part.name] as? List<*>)?.joinToString("/") ?: ""
                }
                if (value.isEmpty()) break
                values.add(value)
            }
            return values
        }

        /** The rule's destination with its params (`:name`, `:name*`, `:name+`, `:name?`), or null if it does not match. */
        private fun apply(r: Rule, path: String): String? {
            val m = r.regex.matcher(path)
            if (!m.find()) return null
            val values = HashMap<String, String>()
            for ((i, key) in r.keys.withIndex()) if (i + 1 <= m.groupCount()) values[key] = m.group(i + 1) ?: ""
            var out = r.destination
            for ((key, value) in values.entries.sortedByDescending { it.key.length }) {
                for (suffix in listOf("*", "+", "?", "")) out = out.replace(":$key$suffix", value)
            }
            return if (out.length > 1) out.trimEnd('/').ifEmpty { "/" } else out
        }
    }
}

/** The app's proxy (middleware) rewrites, as the server reported them (`x-nextjs-rewritten-path` on RSC responses,
 *  NNRoutes.learnProxyRewrite): paths seen, and a prefix the proxy put before paths (`/polls` → `/en/polls`, the i18n
 *  pattern), which predicts paths not requested yet until a predicted path answers without a rewrite. Guarded by
 *  itself. The app's tables share `app`, so a bundle reloaded (dev) or adopted over the air keeps what the server said. */
class NNProxyRewrites {
    val paths = HashMap<String, String>()
    var prefix: String? = null
    /** Paths other than `/` that showed each prefix. */
    val prefixSeen = HashMap<String, MutableSet<String>>()
    /** Changes with what is learned (a page's params may change with it). */
    @Volatile var version = 0

    companion object {
        val app = NNProxyRewrites()
    }
}

/** next.config `basePath` (the manifest's `basePath`, compiler/next-config.ts): Next serves the app's routes, its
 *  `/_next` files and `public/` below it (`/docs` + `/blog?x` = `/docs/blog?x`), while next/link, `router.push`,
 *  `redirect()` and `usePathname()` speak routes without it. One conversion each way, both twins (iOS:
 *  NNRouteTable.swift NNBasePath, lockstep). With no basePath both are the identity. */
object NNBasePath {
    /** Match the client router's blockJavascriptURL before platform URL parsing (iOS NNBasePath). */
    fun isJavaScriptURL(href: String): Boolean {
        var i = 0
        while (i < href.length && href[i] <= ' ') i++
        for (expected in "javascript:") {
            while (i < href.length && (href[i] == '\t' || href[i] == '\n' || href[i] == '\r')) i++
            val c = href.getOrNull(i++) ?: return false
            if (c != expected && !(c in 'A'..'Z' && c.lowercaseChar() == expected)) return false
        }
        return true
    }

    /** The app's (its manifest's, set when the bundle loads: app/NNBundle) path and `trailingSlash`; "": none. */
    @Volatile var path = ""
    @Volatile var trailingSlash = false

    /** A route → its server path with the app's basePath. */
    fun server(route: String): String = server(route, path, trailingSlash)

    /** `/a/b/?q#h` → `/a/b?q#h` (the root stays `/`): routes have no trailing slash, as iOS NNRouter.route (the bundle's
     *  pages, `usePathname()` and a link to `/about/` agree). */
    fun withoutTrailingSlash(route: String): String {
        val q = route.indexOfFirst { it == '?' || it == '#' }
        val p = if (q < 0) route else route.substring(0, q)
        return (if (p.length > 1) p.trimEnd('/').ifEmpty { "/" } else p) + (if (q < 0) "" else route.substring(q))
    }

    /** A route's path as the app's URLs have it (`usePathname()`, `location.pathname`, every request): with next.config
     *  `trailingSlash` Next's client adds the slash (normalizePathTrailingSlash: `/about/`, the root `/`) unless the last
     *  segment has a dot (`/messages/4.2`, `/feed.xml`), while routes have none. iOS NNBasePath.pathname; JS route.js slashed. */
    fun pathname(path: String, trailingSlash: Boolean = this.trailingSlash): String {
        if (!trailingSlash || path.endsWith("/")) return path
        val last = path.substringAfterLast('/')
        val dot = last.indexOf('.')
        return if (dot >= 0 && dot < last.length - 1) path else "$path/"
    }
    /** A server path → the app's route, null outside its basePath. */
    fun route(serverPath: String): String? = route(serverPath, path)
    /** A server path → the app's route, or as it is when outside its basePath. */
    fun routeIfBelow(serverPath: String): String = routeIfBelow(serverPath, path)

    /** A route (`/x?q#h`) → the path the server answers it at, as Next's client asks it (addBasePath): `/` → `/docs`,
     *  `/x` → `/docs/x`, `/?q` → `/docs?q`; with next.config `trailingSlash` the path gets its slash (`pathname`: `/x/`,
     *  `/docs/`, `/docs/x/?q`; `/m/4.2` none), so no request takes a 308 first. */
    fun server(path: String, base: String, trailingSlash: Boolean = false): String {
        val route = collapsed(path) // (whoever made the route: a request URL never gets another host)
        if ((base.isEmpty() && !trailingSlash) || !route.startsWith("/")) return route
        val cut = route.indexOfFirst { it == '?' || it == '#' }.let { if (it < 0) route.length else it }
        val slashed = pathname(route.substring(0, cut), trailingSlash)
        return (if (base.isEmpty()) slashed else if (slashed == "/") base + (if (trailingSlash) "/" else "") else base + slashed) + route.substring(cut)
    }

    /** A server path (a `Location`, a plain `<a href>`, a same-origin URL's path) → the route it shows: `/docs` and
     *  `/docs/` → `/`, `/docs/x?q` → `/x?q` (a trailing slash kept: the server's form); null when it is outside the
     *  basePath (`/x`, `/docsx`): not this app's page (the web leaves the app for it). */
    fun route(path: String, base: String): String? {
        if (base.isEmpty()) return path
        if (!path.startsWith(base)) return null
        val rest = path.substring(base.length)
        if (rest.isEmpty() || rest == "/") return "/"
        return when (rest[0]) {
            '/' -> if (rest.startsWith("/?") || rest.startsWith("/#")) "/" + rest.substring(1) else rest
            '?', '#' -> "/$rest"
            else -> null
        }
    }

    /** `route(path)` when the path is below the basePath, else the path as a route: what Next's client does with a
     *  Server Action's `x-action-redirect` (hasBasePath ? removeBasePath : as is), and what a deep link or a launch
     *  route may give. */
    fun routeIfBelow(path: String, base: String): String = route(path, base) ?: path

    private val REPEATED_SLASHES = Regex("/{2,}")

    /** A path's repeated slashes (and backslashes) collapsed, its query and fragment as they are: what Next's server
     *  answers such a path with (a 308 to it: base-server's normalizeRepeatedSlashes, so Chrome ends there too), and
     *  never `//host/x`, which a URL resolved against the origin reads as another host (security-fetch-and-links F2:
     *  `/.//evil:5346/x` fetched and rendered that server's page). iOS: NNRouteTable.swift NNBasePath.collapsed. */
    fun collapsed(path: String): String {
        val end = path.indexOfAny(charArrayOf('?', '#')).let { if (it < 0) path.length else it }
        val head = path.substring(0, end)
        if (!head.contains("//") && !head.contains('\\')) return path
        return head.replace('\\', '/').replace(REPEATED_SLASHES, "/") + path.substring(end)
    }

    /** A path's `.` / `..` segments (`%2e` too) resolved, its query and fragment as they are: what Chrome's and iOS's URL
     *  parsers do (RFC 3986 remove_dot_segments), and java.net.URL does not for a root-relative or absolute URL
     *  (`/x/..//h/x` stayed a route, its `..` sent to the server). */
    fun withoutDotSegments(path: String): String {
        val end = path.indexOfAny(charArrayOf('?', '#')).let { if (it < 0) path.length else it }
        val head = path.substring(0, end)
        if (!head.startsWith("/") || !(head.contains("/.") || head.contains("/%2e", ignoreCase = true))) return path
        val segments = head.split('/')
        val out = ArrayList<String>()
        for (i in 1 until segments.size) {
            val s = segments[i].lowercase()
            val last = i == segments.size - 1
            when (s) {
                ".", "%2e" -> if (last) out.add("")
                "..", ".%2e", "%2e.", "%2e%2e" -> { if (out.isNotEmpty()) out.removeAt(out.size - 1); if (last) out.add("") }
                else -> out.add(segments[i])
            }
        }
        return "/" + out.joinToString("/") + path.substring(end)
    }

    /** `url` resolved against `from`'s route: an in-app path (`/x?y#z`, repeated slashes collapsed, no trailing slash), or null for another
     *  origin (`appOrigin`: the app's server, which absolute URLs are compared with). An absolute URL's path is a server
     *  path, and so is a root-relative `url` with `server` (an element's `href`, a `Location`): next.config basePath
     *  comes off, and a path outside it is not the app's (null: a new document on the web). Routes (next/link's and the
     *  router's calls, `redirect()`) have none (app/NNNavigator.route; iOS NNRouter.destination, NNBasePath.resolve). */
    fun inApp(url: String, from: String, appOrigin: String?, server: Boolean = false): String? {
        if (NNOrigin.otherScheme(url)) return null
        val origin = "http://nn.invalid"
        val resolved = try { java.net.URL(java.net.URL(origin + from), url).toString() } catch (e: Exception) { origin + from.trimEnd('/') + url } // (app/NNHttp.resolve)
        // (routes have no trailing slash: `/about/` is `/about`, as iOS NNBasePath.resolve)
        if (!resolved.startsWith("$origin/") && resolved != origin) return appOrigin?.let { NNOrigin.pathOn(resolved, it) }?.let { route(collapsed(withoutDotSegments(it))) }?.let(::withoutTrailingSlash)
        val path = collapsed(withoutDotSegments(resolved.removePrefix(origin).ifEmpty { "/" }))
        return (if (server && url.startsWith("/") && !url.startsWith("//")) route(path) else path)?.let(::withoutTrailingSlash)
    }
}

/** G1's "Update to continue" page as the update card (NNRoutes.errorPayload `card`): the appearance, the app's icon (a
 *  data: URL), the failure said under the button and the button's colours (app/NNAppAccent: ARGB). */
class NNUpdatePageCard(val dark: Boolean, val icon: String?, val failure: String? = null, val accent: Int = 0xFF6750A4.toInt(),
                       val onAccent: Int = -1)

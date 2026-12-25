// NNNode (Flight) → NNElements of a document, for one screen, the port of ios/Runtime/Render/NNTreeRenderer.swift: host
// elements, text, Next built-ins (next/image → img, next/link → a), client components → `nn-island` placeholders that
// show their server-rendered children until JS mounts them (phase B), Suspense, errors, and redirects (collected for
// the navigator, not drawn). Long lists of static rows stay Flight data: the element's NNVirtualList builds the rows near
// the viewport (buildRow).

package dev.nextnative.dom

import dev.nextnative.flight.FlightTreeBuilder
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNTabMatch

class NNRenderResult {
    var root: NNElement? = null
    /** `nn-island` placeholders in document order (their children are the server children). */
    val islands = ArrayList<NNElement>()
    /** The first `redirect()` / `permanentRedirect()` of the tree: its target and whether it pushes (else replaces). */
    var redirect: Pair<String, Boolean>? = null
    /** The tabs of the tree's (first) next-native/tab-bar Root, in order, and its `navigationStyle` (null: "app"):
     *  the navigator keeps a stack per tab (SPEC §10.0 item 5). */
    var tabs: List<NNTabMatch.Tab>? = null
    var tabNavigationStyle: String? = null
}

class NNTreeRenderer(private val document: NNDocument) {
    /** The TabBar.Tabs of the TabBar.Root being built (the most specific one is current). */
    private var tabBarTabs: List<NNTabMatch.Tab> = emptyList()

    /** Builds the tree and returns its root (`html`; content without one is wrapped in html/body). The root gets
     *  `data-nn-platform` (SPEC §10.0 item 3), and `data-nn-glass` where native-glass renders as Liquid Glass (never on
     *  Android: the Swift twin's, iOS 26+). */
    fun render(tree: List<NNNode>): NNRenderResult {
        if (dev.nextnative.app.NNDevHooks.log != null) NNVirtualList.logRoute = (document.delegate as? dev.nextnative.app.NNScreen)?.route // (the dev log's lines name it)
        val result = NNRenderResult()
        val shown = tree.filter { !(it is NNNode.Text && it.value.isBlank()) }
        val unwrapped = suspendedDocument(shown)
        val top = NNNode.hoistedRoot(unwrapped)?.let { listOf(it) } ?: unwrapped // a root layout below the root segment (next-intl's [locale])
        val only = top.singleOrNull()
        val platform = HashMap<String, NNValue>()
        if (document.env.platform.isNotEmpty()) platform["data-nn-platform"] = NNValue.Str(document.env.platform)
        if (document.env.deviceKind.isNotEmpty()) platform["data-nn-device"] = NNValue.Str(document.env.deviceKind)
        if (document.env.glassDrawn) platform["data-nn-glass"] = NNValue.Str("true") // (kept current: NNDocument.syncGlassAttribute)
        if (only is NNNode.Element && only.tag == "html") {
            val html = document.createElement("html", only.props + platform)
            build(only.children, html, result)
            result.root = html
        } else {
            val html = document.createElement("html", platform)
            val body = document.createElement("body")
            document.append(body, html)
            build(tree, body, result)
            result.root = html
        }
        return result
    }

    /** One row of a lazily built list (NNVirtualList.serverRows: static content), inserted before `before`. */
    fun buildRow(node: NNNode, parent: NNElement, before: NNElement?): NNElement? {
        val result = NNRenderResult()
        val count = parent.children.size
        build(node, parent, result)
        if (parent.children.size <= count) return null
        val row = parent.children.last()
        if (before != null) document.insert(row, parent, before)
        return row
    }

    /** Builds an island's server children; with `kids` (FlightTreeBuilder.KIDS_KEY) returns how many elements each React
     *  child built, with its key (NNIslandScreen: a slot each), when they still add up (iOS buildGrouped). */
    private fun buildGrouped(children: List<NNNode>, kids: NNValue?, el: NNElement, result: NNRenderResult): List<Pair<Int, String>>? {
        val groups = (kids as? NNValue.Arr)?.items
        val parsed = groups?.mapNotNull { g ->
            val p = (g as? NNValue.Arr)?.items
            val n = (p?.getOrNull(0) as? NNValue.Number)?.value
            val key = (p?.getOrNull(1) as? NNValue.Str)?.value
            if (p?.size == 2 && n != null && key != null) n.toInt() to key else null
        }
        if (groups == null || parsed == null || parsed.size != groups.size || parsed.sumOf { it.first } != children.size) {
            build(children, el, result)
            return null
        }
        var at = 0
        return parsed.map { (n, key) ->
            val before = el.children.size
            build(children.subList(at, at + n), el, result)
            at += n
            (el.children.size - before) to key
        }
    }

    private fun build(nodes: List<NNNode>, parent: NNElement, result: NNRenderResult) {
        for (node in nodes) build(node, parent, result)
    }

    private fun build(node: NNNode, parent: NNElement, result: NNRenderResult) {
        when (node) {
            is NNNode.Element -> {
                // an svg's <title> stays: it names the drawing (accessibility)
                if (SKIPPED_TAGS.contains(node.tag) && !(node.tag == "title" && parent.tag == "svg")) return
                val el = document.createElement(node.tag, node.props)
                el.key = node.key
                document.append(el, parent)
                val html = node.props["dangerouslySetInnerHTML"]?.obj?.get("__html")?.string
                val rows = if (html == null && NNDocument.virtualization && node.tag != "nn-segment") NNVirtualList.serverRows(node.children, el, document.styles, document.env) else null
                if (html != null) build(dev.nextnative.model.NNHTMLFragment.parse(html), el, result) // React renders no children beside it
                else if (rows != null) el.virtual = NNVirtualList(el, document, rows.first).also { it.serverChildren = node.children; it.reason = rows.second } // rows built on demand
                else build(node.children, el, result)
            }
            is NNNode.LazyRows -> build(node.rows.nodes, parent, result) // not virtualized: every row
            is NNNode.Text -> {
                // Adjacent strings are separate React children; one text node per run keeps the DOM small.
                val last = parent.children.lastOrNull()
                if (last != null && last.isText) document.setText(last, (last.text ?: "") + node.value)
                else document.append(document.createText(node.value), parent)
            }
            is NNNode.Client -> {
                val count = parent.children.size
                buildClient(node.ref, node.props, node.children, parent, result)
                if (node.key != null && parent.children.size == count + 1 && !parent.children.last().isText) parent.children.last().key = node.key
            }
            is NNNode.Suspense -> when {
                !isComplete(node.children) -> { // a pending boundary's fallback: a patch never pairs its elements with the content's (React: two trees)
                    val count = parent.children.size
                    build(node.fallback, parent, result)
                    for (i in count until parent.children.size) parent.children[i].let { if (!it.isText) it.key = NNTreePatch.FALLBACK_KEY + (it.key ?: "") }
                }
                !hasIsland(node.children) -> build(node.children, parent, result)
                else -> { // an island's nearest server boundary stays in the document (`nn-suspense`, display: contents):
                    // while an island under it waits (islands.js `islandHeld`) it shows its fallback (NNSuspense)
                    val boundary = document.createElement(NNSuspense.TAG)
                    document.setSuspense(NNSuspense(node.fallback), boundary)
                    document.append(boundary, parent)
                    build(node.children, boundary, result)
                }
            }
            is NNNode.Pending -> {}
            is NNNode.Error -> {
                // (`$nnError`: the error for the island these server children are in, thrown in its tree: NNIslandScreen)
                val error = if (FlightTreeBuilder.isRouterDigest(node.digest ?: "")) emptyMap()
                    else mapOf("\$nnError" to NNValue.Obj(mapOf("message" to NNValue.Str(node.message ?: PROD_ERROR_MESSAGE), "digest" to NNValue.Str(node.digest ?: ""))))
                // Keep the island's error unchanged. Show the global boundary's reference for redacted app errors.
                if (node.message == null && node.digest != null && FlightTreeBuilder.isAppDigest(node.digest)) {
                    appendMessage("This page couldn’t load", "ERROR ${node.digest}", parent, error,
                        "A server error occurred. Reload to try again.")
                } else {
                    appendMessage(node.message ?: "Something went wrong.", node.digest?.let { "Digest: $it" }, parent, error)
                }
            }
            is NNNode.Redirect -> if (result.redirect == null) result.redirect = Pair(node.url, node.mode == "push")
        }
    }

    /** Whether a client component the islands mount is under `nodes` outside nested boundaries that show their
     *  children (an island in a nested boundary's shown fallback suspends to this one, as in React). */
    private fun hasIsland(nodes: List<NNNode>): Boolean = nodes.any { node ->
        when (node) {
            is NNNode.Element -> node.props["dangerouslySetInnerHTML"] == null && hasIsland(node.children)
            is NNNode.Client -> when (node.ref.builtin) { // (buildClient's cases)
                "next/image", "next/script" -> false
                "next/link", "next/form", "next-native/tab-bar", "next-native/splash" -> hasIsland(node.children)
                else -> node.ref.modulePath?.let { dev.nextnative.modules.NNOverrides.generated[it] } == null
            }
            is NNNode.Suspense -> if (isComplete(node.children)) false else hasIsland(node.fallback)
            else -> false
        }
    }

    /** Builds a kept boundary's fallback into `holder` (NNScreen.showFallbacks). */
    fun buildFallback(nodes: List<NNNode>, holder: NNElement): NNRenderResult {
        val result = NNRenderResult()
        build(nodes, holder, result)
        return result
    }

    private fun buildClient(ref: NNClientRef, props: Map<String, NNValue>, children: List<NNNode>, parent: NNElement, result: NNRenderResult) {
        when (ref.builtin) {
            "next/image" -> document.append(document.createElement("img", imageProps(props, document.images)), parent)
            "next/link" -> {
                val p = LinkedHashMap(props)
                // (Link renders its href with next.config basePath, as the browser's DOM has it: nav/NNBasePath)
                linkTarget(props)?.let { p["href"] = NNValue.Str(dev.nextnative.nav.NNBasePath.server(it)) }
                val a = document.createElement("a", p)
                document.setClientLink(true, a)
                document.append(a, parent)
                build(children, a, result)
            }
            "next/script" -> {}
            "next-native/tab-bar" -> buildTabBarPart(ref.exportName, props, children, parent, result)
            "next-native/splash" -> buildSplashRoot(props, children, parent, result)
            "next/form" -> {
                val p = LinkedHashMap(props) // (its action with next.config basePath, as next/form renders it)
                props["action"]?.string?.let { p["action"] = NNValue.Str(dev.nextnative.nav.NNBasePath.server(it)) }
                val form = document.createElement("form", p)
                document.setClientLink(true, form) // (a soft navigation with its replace / scroll: NNScreen, prefetched in view)
                document.append(form, parent)
                build(children, form, result)
            }
            else -> {
                // the app's `<name>.android.kt` for this module (SPEC §4.9): its view instead of the component, no JS
                val factory = ref.modulePath?.let { dev.nextnative.modules.NNOverrides.generated[it] }
                val el = document.createElement(if (factory == null) "nn-island" else "nn-override")
                val kids = props[FlightTreeBuilder.KIDS_KEY]
                val own = if (kids != null) props - FlightTreeBuilder.KIDS_KEY else props
                val caught = FlightTreeBuilder.caughtError(own, children)
                val island = NNIslandRef(ref, if (caught != null) errorProps(own, caught) else own, children)
                document.setIsland(island, el)
                document.append(el, parent)
                if (factory != null) {
                    el.override = dev.nextnative.render.NNOverride(el, document, factory, dev.nextnative.modules.NNProps(own))
                    return // its children are not shown (iOS hosts the view in place of them)
                }
                // server children: visible in the first frame, without JS; by React child (KIDS_KEY): a JS slot each
                island.childGroups = buildGrouped(children, kids, el, result)
                result.islands.add(el)
            }
        }
    }

    /** next-native/splash's Splash.Root (SPEC §4.12), as iOS builds it: a `div[data-nn-primitive=splash]` of its markup,
     *  lifted over the first frame at the first mount (app/NNSplash); once the splash is over (or one was taken), nothing. */
    private fun buildSplashRoot(props: Map<String, NNValue>, children: List<NNNode>, parent: NNElement, result: NNRenderResult) {
        if (dev.nextnative.app.NNSplash.rootTaken || dev.nextnative.app.NNSplash.pendingRoot != null) return
        val p = LinkedHashMap<String, NNValue>()
        p["data-nn-primitive"] = NNValue.Str("splash")
        for ((key, attr) in listOf("until" to "data-nn-until", "exit" to "data-nn-exit", "timeout" to "data-nn-timeout")) {
            val v = props[key] ?: continue
            p[attr] = NNValue.Str(v.string ?: v.number?.let { if (it % 1.0 == 0.0) it.toLong().toString() else it.toString() } ?: "")
        }
        props["className"]?.string?.let { p["className"] = NNValue.Str(it) }
        props["style"]?.let { if (it is NNValue.Obj) p["style"] = it }
        val el = document.createElement("div", p)
        document.append(el, parent)
        build(children, el, result)
        dev.nextnative.app.NNSplash.pendingRoot = el to document
    }

    /** next-native/tab-bar's parts as iOS draws them (ios/Runtime/Render/NNTreeRenderer.swift, SPEC §10.0 item 5):
     *  Root → `nav` (`data-nn-primitive="tab-bar"`), Tab → a client link `a` (`data-nn-tab`, `data-nn-match`,
     *  `aria-current` on the route's tab), Action → `button` (`data-nn-tab-action`); an item's content is its icon, its
     *  children and its badge. Android's tab mechanics (per-tab stacks, the system bar) come with its navigation. */
    private fun buildTabBarPart(part: String, props: Map<String, NNValue>, children: List<NNNode>, parent: NNElement, result: NNRenderResult) {
        val p = LinkedHashMap(props)
        val render = p.remove("render")
        var content = children
        val tag: String
        when (part) {
            "Root" -> {
                tag = "nav"
                if (p["aria-label"] == null) p["aria-label"] = NNValue.Str("Tabs")
                p["data-nn-primitive"] = NNValue.Str("tab-bar")
                val style = p.remove("navigationStyle")
                style?.let { p["data-nn-navigation-style"] = it }
                p.remove("look")?.let { p["data-nn-tab-look"] = it }
                p.remove("minimize")?.let { p["data-nn-tab-minimize"] = it }
                val outer = tabBarTabs
                tabBarTabs = tabs(children)
                if (result.tabs == null) { result.tabs = tabBarTabs; result.tabNavigationStyle = style?.string }
                try { finishTabBarPart(tag, p, render, content, parent, result) } finally { tabBarTabs = outer }
                return
            }
            "Tab" -> {
                tag = "a"
                val href = p["href"]?.let { linkHref(it) } ?: "/"
                p["href"] = NNValue.Str(dev.nextnative.nav.NNBasePath.server(href)) // (a Link's: with next.config basePath; the tab's route below)
                p["data-nn-tab"] = NNValue.Str(href)
                val match = tabMatch(p.remove("match"))
                if (match != null) p["data-nn-match"] = NNValue.Str(match.joinToString(" ") { it.replace(" ", "%20") })
                val route = document.delegate?.route(document) ?: "/"
                val i = NNTabMatch.current(route, tabBarTabs)
                val current = if (tabBarTabs.any { NNTabMatch.tabPath(it.href) == NNTabMatch.tabPath(href) }) {
                    i != null && NNTabMatch.tabPath(tabBarTabs[i].href) == NNTabMatch.tabPath(href)
                } else NNTabMatch.specificity(route, href, match) != null
                if (current) { p["aria-current"] = NNValue.Str("page"); p["data-active"] = NNValue.Str("") }
                content = tabBarItemContent(p, children)
            }
            "Action" -> {
                tag = "button"
                if (p["type"] == null) p["type"] = NNValue.Str("button")
                p["data-nn-tab-action"] = NNValue.Str("")
                content = tabBarItemContent(p, children)
            }
            else -> return build(children, parent, result)
        }
        finishTabBarPart(tag, p, render, content, parent, result)
    }

    private fun finishTabBarPart(tag: String, props: LinkedHashMap<String, NNValue>, render: NNValue?, content: List<NNNode>, parent: NNElement, result: NNRenderResult) {
        var t = tag
        var c = content
        if (props["className"]?.let { it.string == null } == true) props.remove("className") // a function: client components only
        if (props["style"]?.let { it.obj == null } == true) props.remove("style")
        // `render={<div />}`: that element, its props winning (className joined), the part's content in it
        val r = (render as? NNValue.Nodes)?.nodes?.firstOrNull() as? NNNode.Element
        if (r != null) {
            t = r.tag
            val className = listOfNotNull(props["className"]?.string, r.props["className"]?.string).joinToString(" ")
            props.putAll(r.props)
            if (className.isNotEmpty()) props["className"] = NNValue.Str(className)
            if (r.children.isNotEmpty()) c = r.children
        }
        val el = document.createElement(t, props)
        if (t == "a") document.setClientLink(true, el)
        document.append(el, parent)
        build(c, el, result)
    }

    private fun tabMatch(value: NNValue?): List<String>? = value?.string?.let { listOf(it) } ?: value?.array?.mapNotNull { it.string }

    /** The TabBar.Tabs a server component rendered in a TabBar.Root, in order (through elements, Suspense, islands). */
    private fun tabs(nodes: List<NNNode>): List<NNTabMatch.Tab> {
        val out = ArrayList<NNTabMatch.Tab>()
        fun walk(list: List<NNNode>) {
            for (n in list) when (n) {
                is NNNode.Element -> walk(n.children)
                is NNNode.Client -> if (n.ref.builtin == "next-native/tab-bar" && n.ref.exportName == "Tab") {
                    out.add(NNTabMatch.Tab(n.props["href"]?.let { linkHref(it) } ?: "/", tabMatch(n.props["match"]),
                        ahead = n.props["prefetch"].let { it != NNValue.Bool(false) && it?.string != "auto" && it?.string != "shell" }))
                } else walk(n.children)
                is NNNode.Suspense -> walk(if (n.children.isEmpty()) n.fallback else n.children)
                else -> {}
            }
        }
        walk(nodes)
        return out
    }

    /** A tab's or action's content: `icon`, the children, then `badge` (`data-slot="tab-bar-badge"`); `symbol` →
     *  `data-nn-symbol`. */
    private fun tabBarItemContent(p: LinkedHashMap<String, NNValue>, children: List<NNNode>): List<NNNode> {
        val nodes = ArrayList<NNNode>()
        when (val icon = p.remove("icon")) {
            is NNValue.Nodes -> nodes.addAll(icon.nodes)
            is NNValue.Str -> nodes.add(NNNode.Text(icon.value))
            else -> {}
        }
        p.remove("symbol")?.string?.let { p["data-nn-symbol"] = NNValue.Str(it) }
        nodes.addAll(children)
        val slot = mapOf("data-slot" to NNValue.Str("tab-bar-badge"))
        when (val badge = p.remove("badge")) {
            is NNValue.Nodes -> for (n in badge.nodes) nodes.add(if (n is NNNode.Element) NNNode.Element(n.tag, n.key, n.props + slot, n.children) else n)
            is NNValue.Str -> if (badge.value.isNotEmpty()) nodes.add(NNNode.Element("span", null, slot, listOf(NNNode.Text(badge.value))))
            is NNValue.Number -> nodes.add(NNNode.Element("span", null, slot, listOf(NNNode.Text(queryValue(badge)))))
            else -> {}
        }
        return nodes
    }

    private fun appendMessage(title: String, detail: String?, parent: NNElement, marker: Map<String, NNValue>, description: String? = null) {
        val box = document.createElement("div", marker + mapOf("style" to NNValue.Obj(mapOf(
            "padding" to NNValue.Number(16.0), "fontFamily" to NNValue.Str("system-ui"), "fontSize" to NNValue.Number(14.0),
            "lineHeight" to NNValue.Number(1.4)))))
        val heading = document.createElement("p", mapOf("style" to NNValue.Obj(mapOf("fontWeight" to NNValue.Number(600.0)))))
        document.append(document.createText(title), heading)
        document.append(heading, box)
        if (description != null) {
            val p = document.createElement("p")
            document.append(document.createText(description), p)
            document.append(p, box)
        }
        if (detail != null) {
            val p = document.createElement("p", mapOf("style" to NNValue.Obj(mapOf("opacity" to NNValue.Number(0.6)))))
            document.append(document.createText(detail), p)
            document.append(p, box)
        }
        document.append(box, parent)
    }

    companion object {
        /** A server error's message in React's production client (the payload has none). */
        const val PROD_ERROR_MESSAGE = "Minified React error #441; visit https://react.dev/errors/441 for the full message or use the non-minified dev environment for full errors and additional helpful warnings."

        /** Tags that carry document metadata, not content. */
        val SKIPPED_TAGS = setOf("head", "link", "script", "meta", "title", "style", "noscript", "template", "base")

        /** An error.tsx component's props as Next's ErrorBoundary passes them (the islands runtime revives the markers). */
        fun errorProps(props: Map<String, NNValue>, caught: Pair<String?, String?>): Map<String, NNValue> {
            val error = LinkedHashMap<String, NNValue>()
            error["message"] = NNValue.Str(caught.second ?: PROD_ERROR_MESSAGE)
            caught.first?.let { error["digest"] = NNValue.Str(it) }
            val p = LinkedHashMap(props)
            // global-error.js gets the value the island threw (null and undefined too), as Next's ErrorBoundary passes it
            if (p.remove("\$nnThrown") != null) error["thrown"] = NNValue.Bool(true)
            p["error"] = NNValue.Obj(mapOf("\$nnError" to NNValue.Obj(error)))
            p["retry"] = NNValue.Obj(mapOf("\$nnCall" to NNValue.Str("refresh")))
            p["reset"] = NNValue.Obj(mapOf("\$nnCall" to NNValue.Str("reset")))
            return p
        }

        /** Follow the alias when supplied, as in shims/next-link.js and iOS NNTreeRenderer. */
        fun linkTarget(props: Map<String, NNValue>): String? =
            props["as"]?.let(::linkHref)?.takeIf { it.isNotEmpty() } ?: props["href"]?.let(::linkHref)

        /** A next/link `href` object (`{pathname, query, search, hash}`) as the URL string Next's formatUrl makes of it
         *  (query keys sorted, as on iOS). */
        fun linkHref(href: NNValue): String? {
            val o = href.obj ?: return href.string
            var url = o["pathname"]?.string ?: ""
            val query = o["query"]?.obj
            if (query != null) {
                val pairs = query.keys.sorted().flatMap { key ->
                    val v = query[key] ?: NNValue.Null
                    (v.array ?: listOf(v)).map { formEncode(key) + "=" + formEncode(queryValue(it)) }
                }
                if (pairs.isNotEmpty()) url += "?" + pairs.joinToString("&")
            } else {
                val search = o["search"]?.string
                if (!search.isNullOrEmpty()) url += if (search.startsWith("?")) search else "?$search"
            }
            val hash = o["hash"]?.string
            if (!hash.isNullOrEmpty()) url += if (hash.startsWith("#")) hash else "#$hash"
            return url
        }

        private fun queryValue(v: NNValue): String = when (v) {
            is NNValue.Str -> v.value
            is NNValue.Number -> if (v.value == Math.rint(v.value) && Math.abs(v.value) < 1e15) v.value.toLong().toString() else v.value.toString()
            is NNValue.Bool -> if (v.value) "true" else "false"
            else -> ""
        }

        /** application/x-www-form-urlencoded, as URLSearchParams serializes it (`~` is `%7E`, as iOS). */
        private fun formEncode(s: String): String = dev.nextnative.forms.NNTextValue.formEncode(s)

        /** next/image props → `<img>`: static-import `src` objects flattened, `fill` → absolutely positioned cover, and with
         *  the app's `images` config Next's `srcSet`/`sizes` for the default loader (model/NNImageSource.nextImage). */
        fun imageProps(props: Map<String, NNValue>, images: dev.nextnative.model.NNImageConfig? = null): Map<String, NNValue> {
            val p = LinkedHashMap(props)
            val src = props["src"]?.obj
            if (src != null) {
                src["src"]?.let { p["src"] = it }
                if (p["width"] == null) src["width"]?.let { p["width"] = it }
                if (p["height"] == null) src["height"]?.let { p["height"] = it }
            }
            val url = p["src"]?.string
            if (images != null && images.loader == "default" && url != null) {
                fun int(v: NNValue?): Double? = v?.number ?: v?.string?.takeIf { s -> s.isNotEmpty() && s.all { it.isDigit() } }?.toDouble()
                val a = dev.nextnative.model.NNImageSource.nextImage(url, if (props["fill"]?.bool == true) null else int(p["width"]),
                    int(props["quality"]), props["sizes"]?.string, props["unoptimized"]?.bool == true, images)
                p["src"] = NNValue.Str(a.src)
                if (a.srcSet != null) p["srcSet"] = NNValue.Str(a.srcSet) else p.remove("srcSet")
                if (a.sizes != null) p["sizes"] = NNValue.Str(a.sizes) else p.remove("sizes")
            }
            if (props["fill"]?.bool == true) {
                val style = LinkedHashMap(props["style"]?.obj ?: emptyMap())
                for ((k, v) in listOf("position" to NNValue.Str("absolute"), "top" to NNValue.Number(0.0), "left" to NNValue.Number(0.0),
                    "width" to NNValue.Str("100%"), "height" to NNValue.Str("100%"))) if (style[k] == null) style[k] = v
                p["style"] = NNValue.Obj(style)
            }
            // Next's image options are metadata. A web island passes these img props to React DOM.
            p.remove("priority"); p.remove("preload"); p.remove("fill"); p.remove("unoptimized")
            return p
        }

        /** A root layout that renders its document inside a `<Suspense>` (an async component around `<html>`, Next's
         *  `navigation` e2e fixture), at the root or below segments: React makes the shown side's `<html>` / `<body>` the
         *  document's own (singletons), so the tree is read with that boundary replaced by its shown side and the `<html>`
         *  is the root (hoisted out of the segments as any root layout's), not content in html/body of the renderer's own
         *  (two bodies: two UA margins). `top` as it is otherwise. Swift: NNTreeRenderer.suspendedDocument. */
        fun suspendedDocument(top: List<NNNode>): List<NNNode> {
            fun resolve(nodes: List<NNNode>, crossed: Boolean): List<NNNode>? {
                val only = nodes.filter { !(it is NNNode.Text && it.value.isBlank()) }.singleOrNull() ?: return null
                return when {
                    only is NNNode.Element && only.tag == "html" -> if (crossed) listOf(only) else null
                    only is NNNode.Element && only.tag == "nn-segment" ->
                        resolve(only.children, crossed)?.let { listOf(NNNode.Element("nn-segment", only.key, only.props, it)) }
                    only is NNNode.Suspense -> resolve(if (isComplete(only.children)) only.children else only.fallback, true)
                    else -> null
                }
            }
            return resolve(top, false) ?: top
        }

        /** A Suspense boundary shows its children once nothing inside it (outside nested boundaries) is pending. */
        fun isComplete(nodes: List<NNNode>): Boolean = nodes.all { node ->
            when (node) {
                is NNNode.Pending -> false
                is NNNode.Element -> isComplete(node.children)
                is NNNode.Client -> isComplete(node.children)
                else -> true
            }
        }
    }
}

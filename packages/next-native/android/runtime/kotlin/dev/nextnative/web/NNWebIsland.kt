// The nn-core half of a web island (SPEC §12): the `nn-web` element that src/runtime/web-proxy.js renders for a client
// component that needs a DOM. The twin of the state ios/Runtime/WebIslands/NNWebIslandView.swift keeps for layout: the
// box stands in for the component's root element(s), from the page's metrics (island.js `islandMetrics`): the content's
// max-content width, or the available width when it fills it; the height its page reports, or a percentage of the
// parent's (`h-full`); no box when nothing is in flow (until the page reports: the available width, 300 px when it has
// to choose). Every flush turns the element into an NNWebSpec (module, props as JSON, the inherited text style as
// CSS, <html>'s theme, <body>'s classes) that main's NNWebIslandView sends to its page when it changed. Messages from
// the page arrive here from main: its height, that it rendered, function prop calls (dispatched as `webCall` to the
// island that rendered the element; the result comes back through `__nn.webReply`).

package dev.nextnative.web

import android.os.Handler
import android.os.Looper
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNSwift
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import java.util.concurrent.ConcurrentHashMap

/** What a web island's page shows, for main (immutable). */
class NNWebSpec(
    @JvmField val island: NNWebIsland,
    @JvmField val module: String,
    @JvmField val export: String,
    /** The props as JSON (web-proxy.js `encode`). */
    @JvmField val props: String,
    /** The text the island inherits from its box, as CSS for the page's container (inheritedCSS). */
    @JvmField val style: String,
    /** <html>'s class list and theme attributes (next-themes: a class or `data-theme`, and `style="color-scheme: …"`). */
    @JvmField val html: String,
    @JvmField val attrs: Map<String, String>,
    @JvmField val body: String,
    /** The element's ancestors below <body> for the page's container (ancestors; sent at the mount, and again when one
     *  changed: island.js `ancestors`). */
    @JvmField val ancestors: List<Map<String, Any>> = emptyList(),
    /** The style table's island queries (NNStyleTable.islandQueries): the page answers them (sent at the mount). */
    @JvmField val queries: List<String> = emptyList(),
    /** The screen's CSS viewport [width, height]: what the page's viewport media / units / innerWidth read (viewport.js;
     *  sent at the mount, and again on a rotation or a size-class change). */
    @JvmField val viewport: List<Double> = emptyList(),
    /** What the app's `html:has(…)` rules find in its document (rootHas): the page mirrors it in its <head>. */
    @JvmField val rootHas: List<Map<String, Any>> = emptyList(),
) {
    fun sameAs(o: NNWebSpec?): Boolean = o != null && o.island === island && o.module == module && o.export == export &&
        o.props == props && o.style == style && o.html == html && o.attrs == attrs && o.body == body && o.ancestors == ancestors &&
        o.viewport == viewport && o.rootHas == rootHas
}

/** <html>'s theme attributes (NNDocument.setRootTheme) and a static `<html style={{ colorScheme }}>` (launch-ui) as
 *  `style="color-scheme: …"` when no theme shim set one, else the route's color-scheme meta (NNStyleEnv.pageScheme)
 *  while the root's computed color-scheme is `normal`: the page's own sheet (`:root { color-scheme: light }`) beats the
 *  meta in Chrome and applies inside the island too, where an inline style would beat it. WebKit/Chromium draw the
 *  island's controls by it. Top level (not NNWebIsland's companion, whose Handler needs a Looper) for host-dom's check.
 *  iOS twin: NNWebIslandView.rootAttributes. */
internal fun islandRootAttributes(root: NNElement?, pageScheme: String): Map<String, String> {
    val attrs = NNElement.rootAttributes
    if (attrs.containsKey("style")) return attrs
    val meta = pageScheme.takeIf { it.isNotEmpty() && (root?.style?.get(NNProp.colorScheme)?.keyword ?: "normal") == "normal" }
    val scheme = root?.props?.get("style")?.obj?.get("colorScheme")?.string ?: meta ?: return attrs
    return attrs + ("style" to "color-scheme: $scheme")
}

/** A web island's render error (island.js `fail("render")`, NNWebIslandView.reportError; nn-core) as a native island's:
 *  the error.tsx above it (`segment`: NNScreen.errorSegment), else global-error.js in place of the page (`show`:
 *  NNScreen.showClientError with `global`), as Next's boundaries in Chrome; notFound() / forbidden() / unauthorized()
 *  their fallback; a redirect() (the page's router followed it) nothing; nor an island no longer in its document (the
 *  swap of another island's error removed it first: global-error.js once). The tag of its log line. Top level for
 *  host-dom's WebIslandRenderError.kt; iOS: NNWebIslandView.reportError (ios/Tests/DOM's island-error-boundary block). */
internal fun webIslandRenderError(island: NNWebIsland, message: String, digest: String?, segment: ((NNElement, String?) -> NNElement?)?,
                                  show: (NNElement, String, String?) -> Unit): String {
    var tag = "island ${island.module}"
    if (segment == null || !island.inDocument()) return tag
    if (digest != null && digest.startsWith("NEXT_") && !digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;")) return tag
    if (segment(island.element, digest) != null) tag = "caught error.tsx"
    show(island.element, message, digest)
    return tag
}

class NNWebIsland(val element: NNElement, internal val document: NNDocument) {
    val module: String = element.props["module"]?.string ?: ""

    /** A touch began on the island's page (NNWebIslandView.dispatchTouchEvent): a press outside native's open inline
     *  overlay, as a tap anywhere on the web's one document (Base UI's outside press); an island inside its popup is
     *  not outside. The touch goes on to the page. Core thread. iOS: NNWebIslandView.pressed(at:). */
    fun pressed() { document.overlays.outsidePress(element) }

    // nn-core
    /** Content height in CSS px, as the page last reported it (a revisit reserves the module's last height). */
    private var contentHeight: Float = heights[module] ?: 0f
    /** The page rendered once: an island that renders nothing in flow then takes no room. */
    private var rendered = false
    // A slow external startup script, before this page's first render. Never cache the placeholder as content.
    private var bootWaiting = false
    /** Hardware Tab (dom/NNFocus.order): the island is a stop in the native order once its page rendered. nn-core. */
    val takesTab: Boolean get() = rendered && !isReleased
    /** What the page's content does in the parent (island.js `islandMetrics`); the module's last until the page reports. */
    // another instance's metrics, but not "nothing in flow": its own page decides that (the twin of NNWebIslandView.swift's)
    private var metrics: Metrics? = lastMetrics[module]?.takeUnless { it.empty }
    /** The spec of the last transaction. */
    var spec: NNWebSpec? = null
        private set

    /** Main: the view showing the page (NNWebIslandView), created with the island's first transaction; it moves with the
     *  element when its box is rebuilt, and goes when the element leaves the document (`release`). */
    @JvmField var view: NNWebIslandView? = null
    @Volatile var isReleased = false
        private set

    /** Main: the page mounted the island, and a touch in it holds the scroll views around it (the automation tree). */
    @Volatile @JvmField var mounted = false
    /** Main: the page is in its overlay layer (portals or fixed boxes on screen). */
    @Volatile @JvmField var overlay = false
    /** The page draws portals or fixed boxes (its last `overlay` message): an island with nothing in flow (a cookie banner
     *  portaled to the body) is still a Tab stop at its place while they show (dom/NNFocus.order; vela-copy-a11y). */
    @Volatile @JvmField var overlayDrawn = false
    @Volatile @JvmField var holdsScrolling = false

    /** The screen showing the element (its links navigate from it). */
    val screen: dev.nextnative.app.NNScreen? get() = document.delegate as? dev.nextnative.app.NNScreen
    /** In the document (its ancestors reach the root): false once a navigation parked (or freed) the segment holding it,
     *  as a link push between pages of one layout does (NNScreen.swapSegment). `display: none` and `visibility: hidden`
     *  keep it in (NNWebIslandView.releaseAway). nn-core. */
    fun inDocument(): Boolean {
        var e = element
        while (true) e = e.parent ?: return e === document.root
    }

    /** Yoga's measurement (CSS px): the content's max-content width (Yoga clamps it to the available width), the
     *  available width when it fills it, and its content's height; nothing once its page rendered nothing in flow (a
     *  closed dialog: its content is a portal), as the component takes no room on the web. Until the page reports: an
     *  iframe's (the width it is given, 300 when it has to choose). */
    fun measure(maxWidth: Float): Long {
        val m = metrics
        val bounded = maxWidth >= 0 && !maxWidth.isInfinite()
        if (bootWaiting) {
            val width = when {
                m == null || m.empty -> if (bounded) maxWidth else 300f
                m.fillsWidth && bounded -> filled(maxWidth, m)
                else -> m.width
            }
            return NNYogaNative.pack(width, maxOf(36f, contentHeight, m?.minHeight?.toFloat() ?: 0f))
        }
        // content that fills the height (`h-full`) where the box's height is not set (adjust): as tall as it is unfilled,
        // CSS's auto, not what the page reports, which is its container's height = this box's, fed back (a box once too
        // tall, too short or 0 px stayed so: shadcn-admin's chart cards, ios-island-chart-collapse)
        if (m != null && !m.empty && m.fillsHeight > 0 && m.grow == 0.0 && m.minHeight > 0)
            return NNYogaNative.pack(if (m.fillsWidth && bounded) filled(maxWidth, m) else m.width, m.minHeight.toFloat())
        if (m?.empty == true || rendered && contentHeight == 0f) return NNYogaNative.pack(0f, 0f)
        if (m == null) return NNYogaNative.pack(if (bounded) maxWidth else 300f, contentHeight)
        return NNYogaNative.pack(if (m.fillsWidth && bounded) filled(maxWidth, m) else m.width, contentHeight)
    }

    /** The width content that fills it takes of [available]: all of it, up to where it stops growing (`maxWidth`). */
    private fun filled(available: Float, m: Metrics): Float = if (m.maxWidth > 0) minOf(available, m.maxWidth.toFloat()) else available

    /** The UA style of its `nn-web` (NNDocument.resolveStyles): out of flow when nothing is in it (no gap, no room), the
     *  parent's height in the fraction the content fills when it fills it and the parent's height is definite (definiteHeight:
     *  tailadmin's `h-53` map, portfolio's `h-[100px]` grid, a map in a `flex-1` area; elsewhere the content's, as CSS's auto); in a column parent
     *  the roots' flex-grow (chatbot's `flex-1` message list: the column's free height, its content all absolute). */
    fun adjust(s: NNComputedStyle) {
        val m = metrics ?: return
        if (m.empty) {
            s[NNProp.position] = ABSOLUTE
            // A page-level absolute root applies its own top in the promoted WebView.
            // Start the empty host at the page origin, not after its preceding siblings.
            if (m.body != null) s[NNProp.top] = dev.nextnative.style.NNStyleValue.Num(0.0)
        } else if (m.grow > 0) {
            if ((s[NNProp.flexGrow].number ?: 0.0) == 0.0) {
                // the basis: not the content's height, which is the filled container's once it fills (no feedback), but its
                // minimum (island.js `minHeight`, measured unfilled; 0 when it scrolls: `flex-1`'s 0), also its min-height as
                // a flex item's `min-height: auto` (shadcn's NavigationMenu: 0 px in a column of no definite height). Yoga
                // sizes such a column by the bases alone.
                val minimum = if (s[NNProp.minHeight].keyword == "auto") m.minHeight else 0.0
                s[NNProp.flexGrow] = dev.nextnative.style.NNStyleValue.Num(m.grow)
                s[NNProp.flexBasis] = dev.nextnative.style.NNStyleValue.Num(minimum)
                if (minimum > 0) s[NNProp.minHeight] = dev.nextnative.style.NNStyleValue.Num(minimum)
            }
        }
        else if (m.fillsHeight > 0 && s[NNProp.height].number == null && layoutParent(element)?.let { definiteHeight(it) } == true) {
            s[NNProp.height] = dev.nextnative.style.NNStyleValue.Percent(m.fillsHeight * 100)
            // in-flow content taller than a parent sized by flex or a percentage keeps its height, as on MAIN (Chrome: the
            // flex item's `min-height: auto` grows it, or the overflow scrolls): only absolute content (minHeight 0) is
            // the parent's height alone. A px parent keeps the root at its height (MAIN's)
            if (m.minHeight > 0 && s[NNProp.minHeight].keyword == "auto" && layoutParent(element)?.style?.get(NNProp.height)?.number == null)
                s[NNProp.minHeight] = dev.nextnative.style.NNStyleValue.Num(m.minHeight)
        }
        // in a parent of auto height the content is as tall as it is unfilled (`h-full` of auto is auto), never the box's
        // own height fed back (island.js `minHeight`: a resizable group's `h-full min-h-32` was 0 px on iOS)
        else if (m.fillsHeight > 0 && m.minHeight > 0 && s[NNProp.minHeight].keyword == "auto")
            s[NNProp.minHeight] = dev.nextnative.style.NNStyleValue.Num(m.minHeight)
        // content that fills the width (a `w-full` root) is `width: 100%`, as the root is: a row's flex item takes the row
        // (its flex base size; measured without a width, a row item's basis is the content's max-content width)
        if (!m.empty && m.fillsWidth && s[NNProp.width].keyword == "auto") s[NNProp.width] = dev.nextnative.style.NNStyleValue.Percent(100.0)
        // where it stops growing (island.js `maxWidth`: `w-full max-w-[384px]`) the box does too, and the parent places it
        // (Edge's login form in a `justify-center` row: centred, not at the row's left edge)
        if (!m.empty && m.fillsWidth && m.maxWidth > 0 && s[NNProp.maxWidth].keyword == "none") s[NNProp.maxWidth] = dev.nextnative.style.NNStyleValue.Num(m.maxWidth)
        // the roots' outer margins (island.js `margins`): they collapse with the siblings' as the roots' would
        if (!m.empty) {
            if (m.marginTop > 0 && (s[NNProp.marginTop].number ?: 0.0) == 0.0) s[NNProp.marginTop] = dev.nextnative.style.NNStyleValue.Num(m.marginTop)
            if (m.marginBottom > 0 && (s[NNProp.marginBottom].number ?: 0.0) == 0.0) s[NNProp.marginBottom] = dev.nextnative.style.NNStyleValue.Num(m.marginBottom)
        }
    }

    /** The page's metrics (nn-core, posted by main). */
    fun measured(m: Metrics) {
        if (isReleased || m == metrics) return
        if (m.body != metrics?.body || m.bodyBackground != metrics?.bodyBackground) document.webIslandBody(m.body, m.bodyBackground)
        metrics = m
        lastMetrics[module] = m
        val box: NNBox? = element.box
        if (box != null && !box.isReleased) NNYogaNative.markDirty(box.yoga)
        document.webIslandChanged(element, m.empty)
    }

    /** Every flush of its box: the spec for main; true when it changed (the box's content goes in the transaction). */
    fun sync(s: NNComputedStyle): Boolean {
        val root = document.root
        val next = NNWebSpec(
            island = this, module = module, export = element.props["export"]?.string ?: "default",
            props = element.props["props"]?.string ?: "{}", style = containerCSS(s, element),
            html = root?.className ?: "", attrs = islandRootAttributes(root, document.env.pageScheme),
            body = root?.children?.firstOrNull { it.tag == "body" }?.className ?: "",
            ancestors = ancestors(element), queries = document.styles.islandQueries,
            viewport = document.env.let { listOf(it.width, it.height) }, rootHas = rootHas(document),
        )
        if (next.sameAs(spec)) return false
        spec = next
        return true
    }

    // MARK: from the page (posted to nn-core by main)

    /** The page's answers to the island queries (NNWebIslandView `queries`): :has() / siblings see its content. */
    fun answered(answers: Map<String, Int>) {
        if (!isReleased) document.webIslandQueriesChanged(element, answers)
    }

    internal fun setBootWaiting(waiting: Boolean) {
        if (isReleased || bootWaiting == waiting) return
        bootWaiting = waiting
        relayout()
    }

    fun sized(height: Float) {
        if (isReleased || height == contentHeight) return
        contentHeight = height
        heights[module] = height
        relayout()
    }

    /** Main: an island waiting for a page from the pool takes the room its module's last page reported (nn-core). */
    fun reserveHeight() {
        val h = heights[module] ?: return
        NNCore.post { if (!rendered && contentHeight == 0f) sized(h) }
    }

    fun didRender() {
        if (isReleased || rendered) return
        rendered = true
        if (contentHeight == 0f) relayout() // it may take no room now (measure)
    }

    private fun relayout() {
        val box: NNBox = element.box ?: return
        if (!box.isReleased) NNYogaNative.markDirty(box.yoga)
        document.setNeedsFlush()
    }

    /** A function prop called on the web side: dispatched to the island that rendered the element (web-proxy.js `call`),
     *  which answers through `__nn.webReply`; without a handler the page's promise rejects at once. */
    fun call(fn: String, args: Any?, callId: Int) {
        if (isReleased) return
        val payload = mapOf("fn" to fn, "args" to (args ?: emptyList<Any?>()), "callId" to callId.toDouble())
        val result = document.delegate?.dispatch(document, "webCall", element, payload) ?: 0
        if (result and NNDocument.HANDLED == 0) reply(callId, false, "\"no handler\"")
    }

    /** `__nn.webReply` (nn-core): the result of a function prop call, for the page. */
    fun reply(callId: Int, ok: Boolean, json: String) {
        main.post { view?.reply(callId, ok, json) }
    }

    /** The element left the document (nn-core): its page goes. */
    fun release() {
        if (isReleased) return
        isReleased = true
        if (metrics?.body != null) document.webIslandBody(null, null)
        main.post { view?.destroy(); view = null }
    }

    /** nn-core: what the automation tree shows (iOS's NNWebIslandView.automationInfo). */
    fun automationInfo(reason: String): Map<String, Any?> = mapOf("module" to module, "reason" to reason, "mounted" to mounted,
        "rendered" to rendered, "height" to contentHeight.toDouble(), "holdsScrolling" to holdsScrolling, "style" to (spec?.style ?: ""),
        "overlay" to overlay, "metrics" to metrics?.let { mapOf("width" to it.width.toDouble(), "fillsWidth" to it.fillsWidth, "maxWidth" to it.maxWidth, "fillsHeight" to it.fillsHeight, "grow" to it.grow, "minHeight" to it.minHeight, "empty" to it.empty, "margins" to listOf(it.marginTop, it.marginBottom)) },
        "theme" to mapOf("html" to (spec?.html ?: ""), "attrs" to (spec?.attrs ?: emptyMap<String, String>())))

    data class Metrics(val width: Float, val fillsWidth: Boolean, val fillsHeight: Double, val grow: Double, val empty: Boolean,
                       val marginTop: Double = 0.0, val marginBottom: Double = 0.0, val minHeight: Double = 0.0,
                       /** A whole-page island's page: its <body> margin [top, right, bottom, left] and background color, CSS
                        *  text (island.js `body`, `bodyBackground`). */
                       val body: List<Double>? = null, val bodyBackground: String? = null,
                       /** Where content that fills the width stops growing (island.js `maxWidth`), 0: never. */
                       val maxWidth: Double = 0.0)

    companion object {
        private val main by lazy { Handler(Looper.getMainLooper()) } // lazy: host-JVM checks (tests/host-dom) make islands
        private val ABSOLUTE = dev.nextnative.style.NNStyleValue.Keyword("absolute")
        /** What a web island's content does in its parent, per module's last (a revisit lays out as it was). */
        val lastMetrics = ConcurrentHashMap<String, Metrics>()
        /** Last content height per module: a web island reserves it while its page loads (no layout jump on revisits). */
        val heights = ConcurrentHashMap<String, Float>()

        /** The page's container: the text the element inherits, and its layout parent's flex context, in which the
         *  component's root elements would be flex items (blockified: a 16 px checkbox on no line box of its own); the
         *  same text as iOS's NNWebIslandView.containerCSS. */
        /** CSS's definite height, which a percentage resolves against (Sizing §4.1, Flexbox §9.8): a length; a percentage
         *  of a definite height (the root's: the viewport's); an absolutely positioned box with both insets; a flex item of
         *  a column container of definite height (its flexed size: a map in a `flex-1` area) or stretched in a single-line
         *  row container of definite height (a `flex h-screen` row). Yoga resolves the island's % against those sizes. */
        fun definiteHeight(e: NNElement): Boolean {
            val s = e.style ?: return false
            val parent = layoutParent(e)
            when (s[NNProp.height]) {
                is dev.nextnative.style.NNStyleValue.Num -> return true
                is dev.nextnative.style.NNStyleValue.Percent -> return parent?.let { definiteHeight(it) } ?: true
                else -> {}
            }
            if (s[NNProp.position].keyword == "absolute" || s[NNProp.position].keyword == "fixed")
                return s[NNProp.top].keyword == null && s[NNProp.bottom].keyword == null
            val p = parent?.style ?: return false
            if (p[NNProp.display].keyword?.endsWith("flex") != true || !definiteHeight(parent)) return false
            if (p[NNProp.flexDirection].keyword?.startsWith("column") == true) return true
            val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: p[NNProp.alignItems].keyword ?: "normal"
            return p[NNProp.flexWrap].keyword == "nowrap" && (align == "stretch" || align == "normal")
        }

        /** The element whose box lays it out (wrappers and `display: contents` see through). */
        private fun layoutParent(element: NNElement): NNElement? {
            var p = element.parent
            while (p != null && (p.style?.get(NNProp.display)?.keyword == "contents" || NNElement.WRAPPER_TAGS.contains(p.tag))) p = p.parent
            return p
        }

        /** The element's ancestors below <body>, outermost first: their tags and the attributes selectors read (class,
         *  id, dir, lang, role, data-*, aria-*), which the page nests its container in (island.js `ancestors`). The
         *  runtime's own wrappers (`nn-*`) are left out. */
        fun ancestors(element: NNElement): List<Map<String, Any>> {
            val out = ArrayList<Map<String, Any>>()
            var p = element.parent
            while (p != null && p.tag != "body" && p.tag != "html") {
                val e: NNElement = p
                p = e.parent
                if (e.isText || e.tag.startsWith("nn-")) continue
                out.add(mapOf("tag" to e.tag, "attrs" to selectorAttributes(e)))
            }
            out.reverse()
            return out
        }

        /** The attributes selectors read (class, id, dir, lang, role, data-*, aria-*, and [also]'s names). */
        private fun selectorAttributes(e: NNElement, also: List<String> = emptyList()): Map<String, String> {
            val attrs = HashMap<String, String>()
            for (key in e.props.keys) {
                val name = if (key == "className") "class" else key
                if (!(name == "class" || name == "id" || name == "dir" || name == "lang" || name == "role" ||
                        name.startsWith("data-") || name.startsWith("aria-") || name in also)) continue
                e.styleAttribute(name)?.let { attrs[name] = it }
            }
            return attrs
        }

        /** Elements of the app's document that the descendant :has() of `html:has(…)` relations find natively (Racketshop's
         *  `html:has([data-launch-sequence]) [data-site-nav] .text-cork-black` on its menu island's burger): the page's
         *  <html> holds only the island, so it mirrors them in its <head> (island.js `rootHas`). Empty (nothing walked)
         *  without such rules. Swift twin: NNWebIslandView.rootHas (lockstep). */
        fun rootHas(document: NNDocument): List<Map<String, Any>> {
            val compounds = document.styles.rootHasCompounds
            val root = document.root
            if (compounds.isEmpty() || root == null) return emptyList()
            val out = ArrayList<Map<String, Any>>()
            for (c in compounds) {
                if (!c.mayMatch(root)) continue
                for ((comb, negated, arg) in c.has) {
                    if (comb != " " || negated) continue
                    val hit = firstMatch(root, arg) ?: continue
                    val entry = mapOf("tag" to hit.tag, "attrs" to selectorAttributes(hit, arg.attributes.map { it.name }))
                    if (entry !in out) out.add(entry)
                }
            }
            return out
        }

        private fun firstMatch(root: NNElement, c: dev.nextnative.style.NNSelector.Compound): NNElement? {
            val stack = ArrayDeque(root.children.asReversed())
            while (stack.isNotEmpty()) {
                val e = stack.removeLast()
                if (e.isText) continue
                if (c.matches(e)) return e
                stack.addAll(e.children.asReversed())
            }
            return null
        }

        fun containerCSS(s: NNComputedStyle, element: NNElement): String {
            val ps = layoutParent(element)?.style ?: return inheritedCSS(s)
            val display = ps[NNProp.display].keyword
            if (display != "flex" && display != "inline-flex") return inheritedCSS(s)
            val column = (ps[NNProp.flexDirection].keyword ?: "row").startsWith("column")
            // aligned by the parent's align-items (iOS's containerCSS: a <canvas> in an `items-center` column is not stretched)
            val align = ps[NNProp.alignItems].keyword?.takeIf { it != "stretch" && it != "normal" }?.let { ";align-items:$it" } ?: ""
            return inheritedCSS(s) + ";display:flex;flex-direction:" + (if (column) "column" else "row") + align
        }

        /** Inherited text properties of the element, as CSS for the island's container: the same text as iOS's
         *  NNWebIslandView.inheritedCSS, so both pages get the same declarations. */
        fun inheritedCSS(s: NNComputedStyle): String {
            val css = ArrayList<String>(7)
            s[NNProp.color].color?.let { c ->
                css.add(if (c.displayP3) String.format(java.util.Locale.ROOT, "color:color(display-p3 %.4f %.4f %.4f / %.3f)", c.r, c.g, c.b, c.a)
                    else String.format(java.util.Locale.ROOT, "color:rgba(%.0f,%.0f,%.0f,%.3f)", c.r * 255, c.g * 255, c.b * 255, c.a))
            }
            s[NNProp.fontFamily].keyword?.let { family -> // the native family: system fonts by their CSS names
                css.add("font-family:" + family.split(',').joinToString(",") { SYSTEM_FAMILIES[it] ?: "\"$it\"" })
            }
            s[NNProp.fontSize].number?.let { css.add("font-size:${NNSwift.description(it)}px") }
            s[NNProp.fontWeight].number?.let { css.add("font-weight:${it.toInt()}") }
            s.lineHeightPx?.let { css.add("line-height:${NNSwift.description(it)}px") }
            if (s.letterSpacing != 0.0) css.add("letter-spacing:${NNSwift.description(s.letterSpacing)}px")
            s[NNProp.textAlign].keyword?.let { css.add("text-align:$it") }
            return css.joinToString(";")
        }

        private val SYSTEM_FAMILIES = mapOf("system" to "system-ui", "sans-serif" to "sans-serif", "system-mono" to "ui-monospace", "monospace" to "monospace", "serif" to "serif", "standard" to "serif", "system-serif" to "ui-serif",
            "system-rounded" to "ui-rounded")
    }
}

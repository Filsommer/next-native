// The view of an `nn-web` element (main thread), the twin of ios/Runtime/WebIslands/NNWebIslandView.swift: a
// transparent WebView filling the element's box (NNBoxView hosts it; its size comes from the mount transaction, laid
// out from what the page reports, NNWebIsland). Portals and fixed boxes on screen move the page to an overlay layer over
// the screen's viewport (NNWebOverlayHost) until they are gone. The page gets the module, the props as JSON, <html>'s theme, <body>'s
// classes and the element's inherited text style at mount, and each of them again when it changes (a theme toggle, the
// system appearance, new props). Function props the page calls go to nn-core (NNWebIsland.call); the results come back
// as `__nnWebIsland.reply`. The view belongs to its island, not to a box: it moves with the element when its box is
// rebuilt, and its page goes when the element leaves the document.

package dev.nextnative.web

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.graphics.drawable.BitmapDrawable
import android.util.Log
import android.view.Choreographer
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.ProgressBar
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.bench.NNBenchMarker
import dev.nextnative.js.NNIslands
import dev.nextnative.js.NNJSONWriter

class NNWebIslandView(context: Context, val island: NNWebIsland) : ViewGroup(context), NNPageParent {
    var webView: WebView? = null
        private set
    private var spec: NNWebSpec? = null
    /** Its new WebView is made after the next frame (`apply`). */
    private var attaching = false
    /** The page loaded (its `ready`), and the island was mounted in it. */
    private var ready = false
    private var mounted = false
    private var sentProps: String? = null
    private var sentStyle: String? = null
    /** The ancestors the page has (NNWebSpec.ancestors): sent at the mount, and again when one changed. */
    private var sentAncestors: List<Map<String, Any>>? = null
    /** What `html:has(…)` rules find in the app's document, as the page mirrors it (rootHas). */
    private var sentRootHas: List<Map<String, Any>> = emptyList()
    /** The style table's island queries the page answers (`queries`), as sent at the mount. */
    private var sentQueries: List<String> = emptyList()
    /** <html>'s theme as the page has it (JSON {html, attrs}). */
    private var sentTheme: String? = null
    private var sentViewport: List<Double>? = null
    private var rendered = false
    private var empty = false // retain through page recycling so a collapsed island can measure again
    /** The current page rendered the island once (a new page reports its empty container first). */
    private var pageRendered = false
    private var bootSpinner: ProgressBar? = null
    private var revealed = false
    private var contentHeight = 0f
    /** ms since process start of the last props update sent, until the page reports it rendered */
    private var updateSent = 0.0
    /** ms since process start: the view was created (the island's mount), for time-to-visible */
    private val created = NNBenchMarker.msSinceProcessStart()

    /** `--ez NNWebTimings true`: this island's milestones in nn-web.json as `i<n>.<name>` (ms since process start). */
    private val n = ++count
    private fun mark(name: String, at: Double = NNBenchMarker.msSinceProcessStart()) { if (NNWebTimings.enabled) NNWebTimings.set("i$n.$name", at) }

    private val debuggable = context.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0

    init {
        clipChildren = true
        NNWebTimings.sinceTap("tapToCreatedMs")
        NNWebTimings.append("createdAt", created) // per island, as iOS: made, its page loaded, its first render
        mark("created", created)
        live.add(this)
        if (debuggable) notice()
    }

    // Debug builds: the dev button counts and lists the island views in the window (the screen's; the dev layer sets
    // the hook, release builds never do)
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        dev.nextnative.app.NNDevHooks.webIslandsChanged?.invoke()
        if (width > 0) post { follow() } // (it may scroll with the page again)
        if (overlayAway) { overlayAway = false; overlay(emptyList(), true, false) } // (the page sends its rects again)
    }

    /** Out of sight (its screen covered by another one, its tab hidden): the page goes back to the pool once it has been
     *  away NNWebIslands.AWAY_MS, its renderer memory with it (a map's +158 MiB), and
     *  the island gets a page again when it is shown (rebalance), mounted with its props. iOS: releaseAway. */
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (!isVisible) { awaySince = android.os.SystemClock.uptimeMillis(); if (webView != null) NNWebIslands.awayLater(this) }
        else if (pooled) NNWebIslands.queueRebalance()
    }
    /** uptime ms it last went out of sight (a timer of an earlier leave does nothing). */
    private var awaySince = 0L
    fun releaseAway() {
        // (not while the app itself is away: Home or another app; a page there keeps its state)
        if (isShown || android.os.SystemClock.uptimeMillis() - awaySince < NNWebIslands.AWAY_MS - 100 || webView == null ||
            !NNWebIslands.appShown) return
        // only when its screen is away: covered by a push or its tab hidden (NNScreen.parked), or its segment parked by a
        // same-layout push (out of the document: a link push between pages of one layout). An island its own shown page
        // hides (visibility: hidden, display: none) keeps its page and state, as on the web (juno-map-memory-skeptic §2;
        // iOS screenAway).
        if (island.screen?.parked == true) return releaseToPool()
        val isl = island
        dev.nextnative.app.NNCore.post { if (!isl.inDocument()) NNWebIslands.onMain { if (!isShown && webView != null) releaseToPool() } }
    }

    /** Out of the window while its page was in the overlay layer (iOS: overlayAway): back in it once the island is. */
    private var overlayAway = false

    override fun onDetachedFromWindow() {
        // out of the window (its segment parked by a link between pages of one layout: the view lives on for Back) the
        // overlay layer, which is the screen's, not under the island, goes too: the page drew over the next page (Edge's
        // /login over /blog, edge-blockers-8-12); its popup stays open and is in the layer again when the island is back.
        // Hidden now, its views moved once this detach's dispatch is over: a screen removed whole (Back) walks its
        // children while they detach, and a child removed meanwhile crashed it (NullPointerException in
        // ViewGroup.dispatchDetachedFromWindow)
        overlayHost?.let { h ->
            h.visibility = View.INVISIBLE
            NNWebIslands.onMain {
                if (overlayHost !== h) return@onMain
                if (isAttachedToWindow) h.visibility = View.VISIBLE // (back before the move)
                else { leaveOverlay(h); h.visibility = View.VISIBLE; overlayAway = true }
            }
        }
        // away (a push): the page keeps its viewport and its scroll, as a browser's page nobody looks at (the mode off, its
        // document went to 0: a scroll event while away, back 2 px off); follow() listens again once it is back
        if (scrollingWith != null) pauseScrolling()
        super.onDetachedFromWindow()
        dev.nextnative.app.NNDevHooks.webIslandsChanged?.invoke()
    }

    companion object {
        /** A horizontal clip alone leaves the page in charge of vertical scrolling.
         *  Keep nested scroll views, including carousels, and vertical clips independent. */
        internal fun scrollPageOf(parent: android.view.ViewParent?): dev.nextnative.app.NNPageScrollView? {
            var p = parent
            while (p != null) {
                when (p) {
                    is dev.nextnative.app.NNPageScrollView -> return p
                    is android.widget.ScrollView, is android.widget.HorizontalScrollView -> return null
                    is dev.nextnative.render.NNClipView -> if (p.owner.paint.clipAxes != 1) return null
                }
                p = p.parent
            }
            return null
        }

        /** The island views made (main). */
        private var count = 0
        val live: MutableSet<NNWebIslandView> = java.util.Collections.newSetFromMap(java.util.WeakHashMap())

        fun deviceChanged() {
            for (view in live.toList()) {
                val page = view.webView ?: continue
                val spec = view.spec ?: continue
                if (!view.mounted) continue
                view.sentTheme = view.theme(spec)
                view.call(page, "__nnWebIsland.theme", view.sentTheme)
            }
        }

        /** The island under `root` (a page's view) whose page reported a close-requestable popup last, if any (Back). */
        fun closeable(root: android.view.View): NNWebIslandView? = live.filter { v ->
            v.closeableSince > 0L && v.isAttachedToWindow && generateSequence(v.parent) { it.parent }.any { it === root }
        }.maxByOrNull { it.closeableSince }

        /** Whether the island page may call native module `module`: one its code names (release manifest `web.native`,
         *  compiler webNativeModules; iOS NNWebIslandsManifest.allows), any without the list (dev, older bundles): a script
         *  that gets into a page whose islands never use SecureStore cannot read it (antigravity-security H4). */
        fun allowsModule(manifest: Map<String, Any?>?, module: String): Boolean =
            ((manifest?.get("web") as? Map<*, *>)?.get("native") as? List<*>)?.contains(module) ?: true
    }

    /** The element's spec from a transaction: the page mounts it once loaded and laid out, then follows its changes. */
    fun apply(s: NNWebSpec) {
        spec = s
        NNWebIslands.register(this)
        if (webView == null && !attaching && !pooled && NNWebIslands.available) {
            if (NNWebIslands.hasSpare) attachPage()
            else { // a new WebView (the first: Chromium's start, 35-50 ms of main on the emulator, 226-286 on a Redmi 15C):
                // after the frame that shows this transaction and the launch screen's islands commit, so neither that
                // commit nor a pushed screen's first frame waits for it; without a warm engine after the slide too
                attaching = true
                Choreographer.getInstance().postFrameCallback {
                    post {
                        NNWebShell.afterLaunch {
                            val attach = Runnable {
                                attaching = false
                                if (webView == null && !island.isReleased) { attachPage(); spec?.let { apply(it) } }
                            }
                            if (NNWebIslands.engineStarted) attach.run() else NNNavigator.afterSlide(attach)
                        }
                    }
                }
            }
        }
        mountIfReady()
        if (!mounted) return
        val w = webView ?: return
        // the text the island inherits changed (a theme toggle, the system appearance): the page's container follows
        if (s.style != sentStyle) { sentStyle = s.style; call(w, "__nnWebIsland.style", s.style) }
        // an ancestor's class or attribute changed (a wrapper dropped `invisible`, a `data-state` flipped): the page's
        // copies of the ancestors follow, or its rules through them (`.invisible`: visibility) keep the mount's
        if (s.ancestors != sentAncestors) { sentAncestors = s.ancestors; call(w, "__nnWebIsland.ancestors", s.ancestors) }
        // what `html:has(…)` rules find in the app's document changed (a page with the launch hero came or went)
        if (s.rootHas != sentRootHas) { sentRootHas = s.rootHas; call(w, "__nnWebIsland.rootHas", s.rootHas) }
        val theme = theme(s)
        if (theme != sentTheme) { sentTheme = theme; call(w, "__nnWebIsland.theme", theme) }
        // the screen's viewport changed (a rotation, a size-class change): the page's viewport media, matchMedia,
        // innerWidth and vw/vh follow, as a browser window's do (viewport.js)
        if (s.viewport != sentViewport) { sentViewport = s.viewport; call(w, "__nnWebIsland.viewport", NNJSONWriter.write(s.viewport)) }
        if (s.props != sentProps) {
            if (outdated.any { s.props.contains(it) }) return NNWebIslands.reloadPage(this) // mounts with them
            sentProps = s.props
            updateSent = NNBenchMarker.msSinceProcessStart()
            call(w, "__nnWebIsland.update", s.props)
        }
    }

    /** The island wants a page (it has a spec and is in the document). */
    val wantsPage: Boolean get() = spec != null && !island.isReleased
    val hasPage: Boolean get() = webView != null
    /** Its page is in the overlay layer (never handed back to the pool). */
    val inOverlay: Boolean get() = overlayHost != null
    /** uptime ms it first waited for the islands near the screen (NNWebIslands.holdFar); 0: never. */
    var farSince = 0L
    /** Its page was handed back to the pool (NNWebIslands.rebalance): it gets one again when it comes near the screen. */
    var pooled = false
        private set

    /** px between the island's box and the window's visible part (0: on screen); MAX_VALUE when not in a window. */
    fun distanceToScreen(): Int {
        if (!isAttachedToWindow || !isShown) return Int.MAX_VALUE
        val at = IntArray(2).also { getLocationInWindow(it) }
        val h = rootView.height
        val top = at[1]
        val bottom = top + maxOf(height, 1)
        return if (bottom < 0) -bottom else if (top > h) top - h else 0
    }

    /** Its page rendered the island (NNTestScript `islands`). */
    val showsContent: Boolean get() = webView != null && pageRendered
    /** Shown: rendered and visible at its content's height (or rendered nothing); islands farther away wait for it
     *  (NNWebIslands.holdFar). */
    val shown: Boolean get() = showsContent && (revealed || contentHeight <= 0f)

    /** In the window and not shown yet (no page, not rendered, or not revealed at its content's height): NNTestScript
     *  `islands` with `wait` answers once none is left (iOS: NNWebIslandView.loading). */
    val loading: Boolean get() = wantsPage && distanceToScreen() == 0 && !shown

    /** `done` once a frame showing the page as it is now was committed: Chromium's visual state callback ("the next
     *  draw shows it"), then the window's next committed frame (on a starved emulator that frame came > 1 s later: a shot
     *  right after the callback was blank). At once without a page. Main. */
    fun afterPageDrawn(done: () -> Unit) {
        val w = webView ?: return done()
        w.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (!w.isAttachedToWindow) return done()
                w.viewTreeObserver.registerFrameCommitCallback { done() }
                w.invalidate()
            }
        })
    }

    /** On screen, with a height (an island whose page has not reported one is not known to be). */
    fun onScreen(): Boolean = height > 1 && distanceToScreen() == 0

    /** NNWebIslands.rebalance: a page again (mounted with the current spec), or none. */
    fun attachFromPool() {
        if (webView != null || attaching || !wantsPage || !NNWebIslands.available) return
        pooled = false
        attachPage()
        spec?.let { apply(it) }
    }

    fun releaseToPool() {
        val w = webView ?: return
        if (overlayHost != null || overlayAway) return
        clearInFlowImage()
        if (scrollingWith != null) scroll(null) // (its listener off the page another island may get)
        webView = null
        pooled = true
        pageWillReload()
        NNWebIslands.forget(w)
    }

    private fun attachPage() {
        if (!NNWebIslands.mayAttach(this)) { pooled = true; NNWebIslands.queueRebalance(); return } // more pages than the pool: when it comes near the screen
        val (w, isReady) = NNWebIslands.webView(this) ?: return // no WebView on the device
        mark("page")
        webView = w
        ready = isReady
        preRastered = w.settings.offscreenPreRaster
        (w.parent as? ViewGroup)?.removeView(w)
        addView(w)
        if (width > 0) layoutTo(width, height)
    }

    /** The box's size (px), from its transaction. The page mounts once it has a width (it lays out at its real width
     *  from the start); the WebView keeps at least 1 px of height so Chromium renders it (the box is 0 px tall until
     *  the page reports its content). */
    fun layoutTo(w: Int, h: Int) {
        if (NNWebTimings.enabled) {
            if (w > 0 && !hadWidth) { hadWidth = true; mark("width") }
            if (h > 1 && contentHeight > 0f && !hadHeight) { hadHeight = true; mark("height") }
        }
        measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        layout(0, 0, w, h)
        follow()
        preRaster()
        mountIfReady()
        sendBox()
        revealIfRendered()
        overlayHost?.let { post { placeOverlay(it) } } // after the screen laid the box out
        if (pooled) NNWebIslands.queueRebalance() // it may be on screen now
    }

    /** A page on the screen or within a screen of it rasterizes whole (`offscreenPreRaster`, Chromium's advice: "only
     *  when the WebView is visible to the user, or about to be"); farther ones keep the default. By default an island's
     *  tiles and their memory budget follow the part of it Chromium last saw on screen, and a scroll of the native page
     *  around it does not keep up: a tall island stayed blank once scrolled (shadcn-admin's invoice form, ~1 600 px,
     *  islands-depth), and one that fits the window too, blank or cut with "tile memory limits exceeded" in the log
     *  (the CRM leads card, the analytics charts: android-island-tiles). Updated at each layout and, from
     *  NNWebIslands.rebalance, on every scroll of the native page. */
    private var preRastered = false
    fun preRaster(near: Boolean = distanceToScreen() <= rootView.height) {
        val w = webView ?: return
        if (near == preRastered) return
        preRastered = near
        w.settings.offscreenPreRaster = near
    }

    /** How far the page's in-flow content draws outside the box (island.js `outset`: a carousel's `-left-12` buttons),
     *  px [left, top, right, bottom]: the WebView is that much larger around it. (Touches there reach it through
     *  app/NNScreenView, which hands it their stream: the framework dispatches only within each parent's bounds.) */
    private var ink = IntArray(4)
    /** The box height (CSS px) the page last got (island.js `box`): a filled container (`h-full`) takes it, not the
     *  WebView's viewport, which follows the view's size a frame or more late (0: not sent to this page yet). */
    private var sentBox = 0f
    private var sentBoxWidth = 0f
    private fun sendBox() {
        val w = webView ?: return
        if (!mounted || overlayHost != null || height <= 0) return
        val d = resources.displayMetrics.density
        val css = height / d
        val cssWidth = width / d
        if (css == sentBox && cssWidth == sentBoxWidth) return
        sentBox = css
        sentBoxWidth = cssWidth
        call(w, "__nnWebIsland.box", css.toDouble(), cssWidth.toDouble())
    }
    private var hadWidth = false
    private var hadHeight = false

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        if (scrollingWith != null) webView?.measure(MeasureSpec.makeMeasureSpec(w + ink[0] + ink[2], MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(viewHeight, MeasureSpec.EXACTLY))
        else if (overlayHost == null) webView?.measure(MeasureSpec.makeMeasureSpec(w + ink[0] + ink[2], MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(maxOf(h, 1) + ink[1] + ink[3], MeasureSpec.EXACTLY))
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        if (scrollingWith != null) webView?.layout(-ink[0], viewTop, r - l + ink[2], viewTop + viewHeight)
        else if (overlayHost == null) webView?.layout(-ink[0], -ink[1], r - l + ink[2], maxOf(b - t, 1) + ink[3])
        bootSpinner?.let { centerSpinner(it) }
    }

    private fun centerSpinner(spinner: ProgressBar) {
        val size = spinner.measuredWidth
        val x = (width - size) / 2
        val y = (height - size) / 2
        spinner.layout(x, y, x + size, y + size)
    }

    // The local view overlay draws above the page without taking touches or changing its measured size.
    private fun setBootWaiting(waiting: Boolean) {
        if (waiting == (bootSpinner != null)) return
        if (waiting) {
            if (!mounted || pageRendered || island.isReleased) return
            val spinner = ProgressBar(context, null, android.R.attr.progressBarStyleSmall)
            val size = MeasureSpec.makeMeasureSpec((24 * resources.displayMetrics.density + 0.5f).toInt(), MeasureSpec.EXACTLY)
            spinner.measure(size, size)
            bootSpinner = spinner
            overlay.add(spinner)
            centerSpinner(spinner)
        } else {
            bootSpinner?.let { overlay.remove(it) }
            bootSpinner = null
        }
        NNCore.post { island.setBootWaiting(waiting) }
    }

    // MARK: scrolling with the native page

    /** An island taller than the screen's viewport in the page's scroll view (a whole-page island: a landing page under
     *  an analytics provider) scrolls its page with the native page: its WebView is the viewport's part of the box and
     *  its document is scrolled as far as the native page scrolled past the box's top, so what reads the page's scroll
     *  (scrollY, `scroll` events, IntersectionObserver, `position: sticky`, scroll timelines) behaves as in Chrome; the
     *  page's own scrolls (scrollTo, a hash link, focus) scroll the native page. Its portals and fixed boxes draw in that
     *  viewport (no overlay layer). [viewport's top in the box, its height] px, null: the WebView is the box. iOS twin:
     *  NNWebIslandView.scrollViewport. */
    private fun scrollViewport(): IntArray? {
        if (!isAttachedToWindow || height <= 0) return null
        val page = scrollPageOf(parent) ?: return null
        var s = page.parent
        while (s != null && s !is dev.nextnative.app.NNScreenView) s = s.parent
        val viewport = (s as? dev.nextnative.app.NNScreenView)?.fixed ?: return null // the viewport (the system bars' insets)
        if (viewport.height <= 0 || height <= viewport.height + 1) return null
        val a = IntArray(2).also { getLocationInWindow(it) }
        val b = IntArray(2).also { viewport.getLocationInWindow(it) }
        // only a box at the page's top: under native content its viewport-sized page would sit lower than the screen by
        // that content (dialogs low, scrollIntoView short) until the box reached the top
        val c = IntArray(2).also { (page.getChildAt(0) ?: return null).getLocationInWindow(it) }
        if (a[1] - c[1] > 1) return null
        scrollPageView = page
        return intArrayOf(b[1] - a[1], viewport.height)
    }
    private var scrollPageView: dev.nextnative.app.NNPageScrollView? = null
    /** The page's scroll view the island scrolls with (null: its WebView is the box), and the viewport's height (px). */
    private var scrollingWith: dev.nextnative.app.NNPageScrollView? = null
    private var viewHeight = 0
    /** The WebView's top in the box (px) while it scrolls with the page: its layout position, not a translation, so
     *  Android's own rect math (a focused element's requestRectangleOnScreen, ScrollView.requestChildFocus) sees where
     *  it is: with translationY a tap on a button scrolled the page to the element's place in the viewport. */
    private var viewTop = 0
    private var watchedPage: WebView? = null
    /** The document offset (px) the island set (-1: none); `settingOffset` while it sets it. */
    private var pinnedOffset = -1
    private var settingOffset = false
    /** The page's last overlay message: not acted on while it scrolls with the page, carried out after. */
    private var lastOverlay: Pair<List<FloatArray>, Boolean>? = null
    private val following: () -> Unit = { follow() }

    /** The box changed or the page scrolled (NNPageScrollView.followers: in the frame that scrolls, a fling's too). */
    private fun follow() {
        val w = webView ?: return
        if (!isAttachedToWindow && scrollingWith != null) return // (away: kept as it was, onDetachedFromWindow)
        val v = scrollViewport()
        if (v == null) { if (scrollingWith != null) scroll(null); return }
        val page = scrollPageView ?: return
        if (scrollingWith !== page || watchedPage !== w) scroll(page)
        if (v[1] != viewHeight || w.height != viewHeight) {
            viewHeight = v[1]
            w.measure(MeasureSpec.makeMeasureSpec(width + ink[0] + ink[2], MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(viewHeight, MeasureSpec.EXACTLY))
            w.layout(-ink[0], viewTop, width + ink[2], viewTop + viewHeight)
        }
        // the viewport's part of the box (at the box's ends: its first / last screen), the document scrolled as far
        val top = v[0].coerceIn(0, maxOf(0, height - viewHeight))
        pinnedOffset = top + ink[1]
        viewTop = top
        if (w.top != top) w.offsetTopAndBottom(top - w.top)
        scrollPage(top + ink[1])
    }

    private fun scroll(page: dev.nextnative.app.NNPageScrollView?) {
        pauseScrolling()
        scrollingWith = page
        val w = webView
        watchedPage = if (page == null) null else w
        if (page == null || w == null) {
            viewTop = 0
            if (w != null && w.top != -ink[1]) w.offsetTopAndBottom(-ink[1] - w.top)
            scrollPage(0)
            pinnedOffset = -1
            if (w != null && width > 0) post { if (scrollingWith == null && webView === w) layoutTo(width, height) }
            lastOverlay?.let { (rects, drawn) -> if (drawn && isAttachedToWindow) overlay(rects, true, false) }
            return
        }
        overlayHost?.let { leaveOverlay(it) } // (its fixed boxes draw in the viewport now)
        page.followers.add(following)
        w.setOnScrollChangeListener { _, _, y, _, _ -> if (!settingOffset) pageScrolled(y) }
    }

    /** Off the page's scroll (away from the window, or before another page): the viewport and the offset stay. */
    private fun pauseScrolling() {
        scrollingWith?.followers?.remove(following)
        watchedPage?.setOnScrollChangeListener(null)
        watchedPage = null
    }

    private fun scrollPage(y: Int) {
        val w = webView ?: return
        pinnedOffset = y
        if (w.scrollY == y && w.scrollX == 0) return
        settingOffset = true
        w.scrollTo(0, y)
        settingOffset = false
    }

    /** The page scrolled its document itself (scrollTo, a hash link, a focused field): the native page scrolls as far,
     *  which moves the island's viewport there (follow). Chromium's clamp of a document that got shorter is not one. */
    private fun pageScrolled(y: Int) {
        val w = webView ?: return
        val page = scrollingWith ?: return
        if (!pageRendered || pinnedOffset < 0) return
        val delta = y - pinnedOffset
        if (Math.abs(delta) <= 1) return
        if (delta < 0 && y >= (w.contentHeight * resources.displayMetrics.density).toInt() - w.height - 1) return
        val before = page.scrollY
        page.scrollBy(0, delta)
        if (page.scrollY == before) scrollPage(pinnedOffset) // (the native page is at its end)
    }

    private fun mountIfReady() {
        val s = spec ?: return
        val w = webView ?: return
        if (!ready || mounted || (width <= 0 && !(rendered && empty))) return
        mounted = true
        island.mounted = true
        mark("mountSent")
        sentProps = s.props
        sentStyle = s.style
        sentAncestors = s.ancestors
        sentRootHas = s.rootHas
        sentTheme = theme(s)
        sentViewport = s.viewport
        val mount = mutableMapOf<String, Any?>("module" to s.module, "export" to s.export, "props" to s.props, "body" to s.body, "style" to s.style,
            "html" to s.html, "attrs" to s.attrs, "device" to dev.nextnative.app.NNRuntime.device, "ancestors" to s.ancestors, "viewport" to s.viewport)
        // the table's :has() arguments and sibling relations: the page answers them (`queries`, island.js queries.js)
        sentQueries = s.queries
        if (s.queries.isNotEmpty()) mount["queries"] = s.queries
        if (s.rootHas.isNotEmpty()) mount["rootHas"] = s.rootHas
        call(w, "__nnWebIsland.mount", NNJSONWriter.write(mount))
        sentBox = 0f
        sendBox()
    }

    private fun theme(s: NNWebSpec) = NNJSONWriter.write(mapOf("html" to s.html, "attrs" to s.attrs, "device" to dev.nextnative.app.NNRuntime.device))

    // MARK: messages from the page (NNWebIslands)

    fun received(body: Map<String, Any?>) {
        when (body["type"]) {
            "ready" -> {
                ready = true
                clearCloseable() // a new page: nothing open in it yet
                NNWebTimings.set("firstReady", NNBenchMarker.msSinceProcessStart() - created)
                NNWebTimings.append("readyAt", NNBenchMarker.msSinceProcessStart())
                mark("ready")
                mountIfReady()
            }
            "size" -> {
                val h = (body["height"] as? Number)?.toFloat() ?: 0f
                // a page's empty container before its first render: the box keeps the height it has (the module's last,
                // a page from the pool's island)
                if (h == 0f && !pageRendered) return
                if (contentHeight <= 0f && h > 0f) mark("size")
                contentHeight = h
                NNCore.post { island.sized(h) }
                if (scrollingWith != null && pinnedOffset >= 0) postOnAnimation { if (scrollingWith != null && pinnedOffset >= 0) scrollPage(pinnedOffset) } // (the document grew)
                revealIfRendered() // the box may have its height already (the module's last height, reserved)
                NNWebIslands.queueRebalance() // islands waiting for a page may reserve this height
            }
            "metrics" -> {
                val m = NNWebIsland.Metrics((body["width"] as? Number)?.toFloat() ?: 0f, body["fillsWidth"] == true,
                    (body["fillsHeight"] as? Number)?.toDouble() ?: 0.0, (body["grow"] as? Number)?.toDouble() ?: 0.0, body["empty"] == true,
                    ((body["margins"] as? List<*>)?.getOrNull(0) as? Number)?.toDouble() ?: 0.0, ((body["margins"] as? List<*>)?.getOrNull(1) as? Number)?.toDouble() ?: 0.0,
                    (body["minHeight"] as? Number)?.toDouble() ?: 0.0,
                    (body["body"] as? List<*>)?.takeIf { it.size == 4 }?.map { (it as? Number)?.toDouble() ?: 0.0 },
                    body["bodyBackground"] as? String, (body["maxWidth"] as? Number)?.toDouble() ?: 0.0)
                empty = m.empty
                NNCore.post { island.measured(m) }
            }
            "queries" -> { // the page's answers to the island queries (island.js queries.js): :has() / siblings see its content
                val bits = body["answers"] as? List<*> ?: emptyList<Any?>()
                val answers = HashMap<String, Int>()
                for ((i, q) in sentQueries.withIndex()) { val b = (bits.getOrNull(i) as? Number)?.toInt() ?: 0; if (b != 0) answers[q] = b }
                NNCore.post { island.answered(answers) }
            }
            "inFlow" -> {
                val id = (body["id"] as? Number)?.toLong() ?: return
                if (id == returnId && overlayHost == null && promotionImage != null) {
                    webView?.postVisualStateCallback(id, object : WebView.VisualStateCallback() {
                        override fun onComplete(requestId: Long) = finishReturn(requestId)
                    })
                }
            }
            "overlay" -> {
                @Suppress("UNCHECKED_CAST")
                val rects = (body["rects"] as? List<Any?> ?: emptyList()).mapNotNull { r ->
                    val v = (r as? List<Any?>)?.map { (it as? Number)?.toFloat() ?: 0f } ?: return@mapNotNull null
                    if (v.size == 4) floatArrayOf(v[0], v[1], v[2], v[3]) else null
                }
                val drawn = body["drawn"] as? Boolean ?: rects.isNotEmpty()
                island.overlayDrawn = drawn
                fixedZ = (body["fixedZ"] as? Number)?.toInt()
                overlay(rects, drawn, body["promoted"] == true)
            }
            "outset" -> {
                val d = resources.displayMetrics.density
                val v = (body["ink"] as? List<*>)?.map { ((it as? Number)?.toFloat() ?: 0f) } ?: emptyList()
                val next = if (v.size == 4) IntArray(4) { kotlin.math.ceil(v[it] * d).toInt() } else IntArray(4)
                if (next.contentEquals(ink)) return
                ink = next
                clipChildren = next.all { it == 0 }
                // The card keeps its bounds, but the child needs new bounds for the outsets.
                forceLayout()
                webView?.let { w -> call(w, "__nnWebIsland.outset", NNJSONWriter.write(v.ifEmpty { listOf(0f, 0f, 0f, 0f) })) }
                if (width > 0) layoutTo(width, height)
            }
            "bootWait" -> setBootWaiting(true)
            "rendered" -> {
                setBootWaiting(false)
                if (!pageRendered && NNWebTimings.enabled) (body["marks"] as? Map<*, *>)?.let { m -> // the page's milestones (epoch ms)
                    val skew = NNBenchMarker.msSinceProcessStart() - System.currentTimeMillis()
                    for ((k, v) in m) (v as? Number)?.let { mark("page_$k", it.toDouble() + skew) }
                }
                if (!pageRendered) { pageRendered = true; NNWebTimings.append("renderedAt", NNBenchMarker.msSinceProcessStart()); mark("rendered"); NNWebIslands.devFirstRender(spec?.module ?: "", created, NNBenchMarker.msSinceProcessStart()); if ((body["height"] as? Number)?.toFloat() == 0f) received(mapOf("type" to "size", "height" to 0)) }
                rendered = true
                if (contentHeight <= 0f) NNWebIslands.queueRebalance() // nothing to show: islands farther away go on (holdFar)
                NNCore.post { island.didRender() }
                if (updateSent > 0) {
                    NNWebTimings.append("updateToRenderedMs", NNBenchMarker.msSinceProcessStart() - updateSent)
                    updateSent = 0.0
                }
                revealIfRendered()
            }
            "call" -> if (mounted) {
                val fn = body["fn"] as? String ?: ""
                val callId = (body["callId"] as? Number)?.toInt() ?: 0
                val sent = (body["t"] as? Number)?.toDouble() ?: 0.0 // the page's Date.now() with sub-ms
                val args = body["args"]
                NNCore.post {
                    island.call(fn, args, callId)
                    if (sent > 0) NNWebTimings.append("callToNativeMs", System.currentTimeMillis() - sent)
                }
                // the island's commit (if any) is applied by the frame after the next transaction
                if (sent > 0) NNCore.post { post { Choreographer.getInstance().postFrameCallback { NNWebTimings.append("callToFrameMs", System.currentTimeMillis() - sent) } } }
            }
            // the app's window event / localStorage write (src/runtime/webview/window-events.js): native JS gets it too
            "event" -> (body["event"] as? String)?.let { NNWebIslands.windowEvent(it, this) }
            // sessionStorage: the app's one area, every page's (NNWebBridge.pageWroteSession; edge-logged-in)
            "storage" -> { val page = webView; NNCore.post { dev.nextnative.js.NNIslands.web?.let { if (body["area"] == "session") it.pageWroteSession(body, page) else it.pageWroteStorage(body) } } }
            // a native module call (island.js `__nnModules`): answered as a function prop's call
            "module" -> if (mounted) { // from the admitted page (NNWebIslands.received) of a mounted island
                val callId = (body["callId"] as? Number)?.toInt() ?: 0
                val module = body["module"] as? String ?: ""
                // release: only the modules the page's code names (allowsModule)
                if (!allowsModule(NNWebIslands.bundle?.manifest, module)) reply(callId, false, """{"code":"E_NO_MODULE","message":"not a module the app's web islands use"}""")
                else {
                    val args = dev.nextnative.modules.NNModuleRegistry.jsonOrNull(body["args"] as? List<*> ?: emptyList<Any?>()) ?: "[]"
                    dev.nextnative.js.NNIslands.callModule(module, body["method"] as? String ?: "", args) { ok, json -> post { reply(callId, ok, json) } }
                }
            }
            "holds" -> webScrollPort = body["scrollPort"] == true
            "touch" -> holdScrolling(body["claimed"] == true || body["pending"] == true)
            // an open modal dialog, auto popover or CloseWatcher in the page (closers.js): Back closes it (NNNavigator.back)
            "closeable" -> {
                closeableSince = if (body["on"] == true) android.os.SystemClock.uptimeMillis() else 0L
                dev.nextnative.app.NNNavigator.islandCloseableChanged() // (at the root, Back is the app's only while one is open)
            }
            "log" -> {
                val level = (body["level"] as? Number)?.toInt() ?: 0
                val message = "[web island ${island.module.removePrefix("[project]/")}] ${body["message"] as? String ?: ""}"
                NNIslands.onLog?.invoke(level, message)
                // log / info / debug only when debuggable or log.tag.next-native-js is set, as a native island's (iOS: DEBUG only)
                if (level >= 2) Log.w("next-native", message) else if (NNIslands.verbose) Log.i("next-native", message)
            }
            "error" -> {
                if (body["kind"] == "render") setBootWaiting(false)
                reportError(body)
            }
            "field" -> {} // iOS reveals a focused field of the page (fields.js); Android's WebView asks its parents for it itself
            // the page has a focused element (focus.js): a tap on native content blurs it (NNWebIslands.nativeClick)
            "focused" -> {
                NNWebIslands.focused(this, body["on"] == true)
                if (body["on"] == true) { val el = island.element; val d = island.document; dev.nextnative.app.NNCore.post { dev.nextnative.dom.NNFocus.islandFocused(el, d) } }
            }
            // Tab focus (focus.js) or a field with an opening popup (overlays.js).
            "reveal" -> (body["rect"] as? List<*>)?.mapNotNull { (it as? Number)?.toFloat() }?.takeIf { it.size == 4 }?.let { r ->
                // The WebView is in the overlay. Ask from the original box so the page
                // counts its keyboard padding, like the inset scrollport on iOS.
                if (body["popup"] == true) {
                    val d = resources.displayMetrics.density
                    if (overlayHost != null) requestRectangleOnScreen(Rect((r[0] * d).toInt(), (r[1] * d).toInt(),
                        ((r[0] + r[2]) * d).toInt(), ((r[1] + r[3]) * d).toInt()), true)
                    return@let
                }
                val el = island.element; val d = island.document
                val part = r.toFloatArray().also { if (scrollingWith != null) it[1] += viewTop / resources.displayMetrics.density }
                dev.nextnative.app.NNCore.post { dev.nextnative.forms.NNFormsBridge.scrollIntoView(el, d, "nearest", smooth = false, part = part) }
            }
            // Tab past the page's last (first) tabbable element: what follows the island in the native order (NNFocus)
            "tabOut" -> tabOut(body["forward"] != false)
        }
    }

    /** A page's error (island.js `fail`: `render` in release builds too; without a dev client it is logged) as the
     *  line a native island's error gives (islands.js), so the dev overlay shows it the same way: a render error nothing
     *  in the page caught takes the error.tsx above the island (`[caught error.tsx]`, the segment swapped in as for a
     *  native island's), else global-error.js in place of the page (`[island <module>]`, Next's overlay in dev), as
     *  Next's root boundary in Chrome: a web page has none of native's own gaps (a module it lacks never throws:
     *  props.js shows its children). notFound() / forbidden() / unauthorized() take their fallback only, a redirect()
     *  (the page's router followed it) nothing (islands.js segmentError). The page's own boundary `[caught <Boundary>]`,
     *  a window error `[uncaught]`, a rejection `[unhandled rejection]`. The walk and the swap run on nn-core, as
     *  NNIslands' islandError. The twin of iOS's NNWebIslandView.reportError. */
    private fun reportError(body: Map<String, Any?>) {
        val kind = (body["kind"] as? String ?: "uncaught").let { if (it == "rejection") "unhandled rejection" else it }
        val text = body["text"] as? String ?: ""
        val message = body["message"] as? String ?: ""
        val digest = (body["digest"] as? String)?.ifEmpty { null }
        NNCore.post {
            val screen = island.screen
            val tag = if (kind != "render") kind else
                webIslandRenderError(island, message, digest, screen?.let { it::errorSegment }) { e, m, d -> screen?.showClientError(e, m, d, global = true) }
            val onLog = NNIslands.onLog
            if (onLog != null) onLog(3, "[$tag] $text") else Log.e("next-native", "web island [$tag] $text") // release: the island is empty, say why
        }
    }

    /** Time to visible: the frame after the page rendered and the box took its content height. */
    private fun revealIfRendered() {
        if (!rendered || revealed || contentHeight <= 0f || height <= 1) return
        revealed = true
        val created = created
        Choreographer.getInstance().postFrameCallback {
            val now = NNBenchMarker.msSinceProcessStart()
            NNWebTimings.append("visibleMs", now - created)
            NNWebTimings.append("visibleAt", now)
            mark("visible", now)
            NNWebTimings.sinceTap("tapToVisibleMs")
            NNWebIslands.queueRebalance() // islands farther away may have waited for this one (holdFar)
        }
    }

    /** A touch in the page that must not scroll the screen (CSS `touch-action`, a prevented touchstart or move), or
     *  that the page answers first (`pending`: a non-passive touch listener, island.js claimTouches): the scroll views
     *  around the island do not take the gesture over until it ends or the page releases it (then they take the stream
     *  over at its next move past their slop, as Chrome scrolls once such a listener did not prevent the touchmove). */
    private fun holdScrolling(hold: Boolean) {
        island.holdsScrolling = hold
        webView?.parent?.requestDisallowInterceptTouchEvent(hold)
    }

    // MARK: overlays

    /** The overlay layer the page is in while its portals or fixed boxes are on screen. */
    private var overlayHost: NNWebOverlayHost? = null
    // Keep the in-flow content in its original scroll and clip hierarchy while Chromium
    // resizes. Capture only the visible part, even for a document-sized island.
    private var promotionImage: BitmapDrawable? = null

    private fun keepInFlowImage(w: WebView, card: Rect? = null) {
        val box = Rect()
        if (!revealed || !w.getLocalVisibleRect(box) || box.isEmpty) return
        if (card != null && !box.intersect(card)) return
        val bitmap = try {
            Bitmap.createBitmap(box.width(), box.height(), Bitmap.Config.ARGB_8888)
        } catch (_: OutOfMemoryError) { return }
        val canvas = Canvas(bitmap)
        canvas.translate(-box.left.toFloat(), -box.top.toFloat())
        w.draw(canvas)
        if (card == null) box.offset(w.left, w.top) else box.offset(-card.left, -card.top)
        promotionImage = BitmapDrawable(resources, bitmap).also {
            it.bounds = box
            overlay.add(it)
        }
    }

    private fun clearInFlowImage() {
        promotionImage?.let { overlay.remove(it); webView?.alpha = 1f }
        promotionImage = null
    }
    private var fixedZ: Int? = null
    private var sentOverlayBox: android.graphics.Rect? = null
    /** While the page is in the overlay layer: a scroll of the native page moves the island's box there. */
    private var scrollObserver: android.view.ViewTreeObserver? = null
    private val scrolled = android.view.ViewTreeObserver.OnScrollChangedListener { overlayHost?.let { placeOverlay(it) } }

    private fun watchScrolls(on: Boolean) {
        scrollObserver?.takeIf { it.isAlive }?.removeOnScrollChangedListener(scrolled)
        scrollObserver = if (on) viewTreeObserver.also { it.addOnScrollChangedListener(scrolled) } else null
    }

    /** The page's portals and fixed boxes on screen (`drawn`; `rects`, CSS px in its viewport, what takes touches;
     *  measured in the overlay layer once `promoted`): the page moves to the overlay layer over the screen's viewport
     *  while they draw anything, and back. */
    /** A touch is down on the island's page; the move to the overlay layer asked meanwhile waits for its end (moving
     *  the WebView during it would cancel the press: overlays.js holds the layer from a popup trigger's pointerdown). */
    private var webScrollPort = false
    private var touching = false
    private var afterTouch: (() -> Unit)? = null

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            // NNInput already picked the topmost target. Native presses are observed
            // by the screen, so Android can still offer this same down to a WebView
            // behind the pressed box. Decline it here, leaving the page free to pan.
            var p = parent
            while (p != null && p !is dev.nextnative.app.NNScreenView) p = p.parent
            if ((p as? dev.nextnative.app.NNScreenView)?.input?.tracks == true) return false
            // a touch on the page is a press outside native's open inline overlay (a menu, a popover), as a tap anywhere
            // on the web's one document is (Base UI's outside press): it closes (NNDocument.click does this for native
            // content). The touch goes on to the page, as a non-modal popover's press does in Chrome. (iOS: point(inside:))
            val web = island
            dev.nextnative.app.NNCore.post { web.pressed() }
        }
        // The native scroll view is still the parent of the in-flow content.
        // Leave interception and cancellation to it even after the WebView moved.
        val host = overlayHost
        val handled = if (host?.port != null) host.dispatchInFlow(ev) else super.dispatchTouchEvent(ev)
        return pageDispatched(ev, handled)
    }

    /** Moving the live WebView between parents on pointerdown loses the rest of the
     *  touch. Both in-flow and already-promoted controls can open popups. */
    internal fun pageDispatched(ev: MotionEvent, handled: Boolean): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                touching = handled
                if (handled && webScrollPort) dev.nextnative.render.NNScrollLatch.webScrollPort()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                touching = false
                val pending = afterTouch
                if (pending != null) post {
                    if (afterTouch === pending && !touching) { afterTouch = null; pending() }
                }
            }
        }
        return handled
    }

    private fun overlay(rects: List<FloatArray>, drawn: Boolean, promoted: Boolean) {
        val w = webView ?: return
        lastOverlay = rects to drawn
        if (scrollingWith != null) return // (its viewport is the screen's: follow)
        afterTouch = null
        leaveOnScreen = false
        if (touching) { afterTouch = { overlay(rects, drawn, promoted) }; return }
        if (!drawn) {
            val host = overlayHost ?: return
            // out of the screen the page shows nothing either way: back in its box there, what it anchors to its content
            // is in its viewport (the island's box) and drawn again, and it came back to the layer, again and again
            // (base-ui's slider demos after a jump: a card at the screen's top); it leaves once the island is on screen
            val away = distanceToScreen()
            if (away > 0 && away < Int.MAX_VALUE) { host.rects = emptyList(); leaveOnScreen = true; return }
            return leaveOverlay(host)
        }
        overlayHost?.let { host ->
            host.rects = if (promoted) rects else null
            if (promoted && host.alpha == 0f) {
                w.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
                    override fun onComplete(requestId: Long) {
                        if (overlayHost !== host) return
                        host.alpha = 1f
                        clearInFlowImage()
                    }
                })
            }
            if (host.fixedZ == fixedZ) return
            if (host.fixedZ != null && fixedZ != null) {
                host.fixedZ = fixedZ
                (host.parent as? dev.nextnative.render.NNGroup)?.orderChanged()
                return
            }
        }
        var p = parent
        while (p != null && p !is dev.nextnative.app.NNScreenView) p = p.parent
        val screenView = p as? dev.nextnative.app.NNScreenView ?: return
        val previous = overlayHost
        if (previous == null) { clearInFlowImage(); keepInFlowImage(w) }
        val host = NNWebOverlayHost(context, this, screenView, fixedZ)
        host.rects = if (promoted) rects else null
        // Reordering an already promoted page need not produce another ready message.
        host.alpha = previous?.alpha ?: 0f
        sentOverlayBox = null
        overlayHost = host
        island.overlay = true
        screenView.addWebOverlay(host) // (in the window first: the page moves into it attached)
        movePage(w, host)
        if (previous != null) screenView.removeWebOverlay(previous)
        host.post { placeOverlay(host) }
        watchScrolls(true) // the native page scrolls under the layer: the island's in-flow content goes with it
    }

    /** The page reported nothing drawn while its island was out of the screen: it leaves the layer once the island is on
     *  screen (placeOverlay), unless it draws again first. */
    private var leaveOnScreen = false

    private var returnId = 0L
    private fun finishReturn(id: Long) {
        if (id == returnId && overlayHost == null) clearInFlowImage()
    }

    /** The page back in the island's box. */
    private fun leaveOverlay(host: NNWebOverlayHost) {
        val w = webView ?: return
        // Chromium can still draw the screen-sized page at its old offset.
        if (promotionImage == null && host.fixedZ == null && isAttachedToWindow) keepInFlowImage(w, boxIn(host))
        val id = ++returnId
        if (promotionImage != null) {
            w.alpha = 0f
            postDelayed({ finishReturn(id) }, 500) // older pages do not acknowledge the return
        }
        overlayHost = null
        sentOverlayBox = null
        leaveOnScreen = false
        watchScrolls(false)
        island.overlay = false
        call(w, "__nnWebIsland.overlay", "null", id)
        // laid out at its box once back (the focus hand-over reveals nothing: movePage)
        movePage(w, this) { if (width > 0) layoutTo(width, height) }
        host.screen.removeWebOverlay(host)
        requestLayout()
    }

    override fun adopt(v: View) { attachViewToParent(v, -1, v.layoutParams ?: generateDefaultLayoutParams()); requestLayout(); invalidate() }
    override fun release(v: View) { detachViewFromParent(v); requestLayout(); invalidate() }

    /** Bounds shared by independent scroll views between this island and the page. */
    private fun scrollPort(): android.graphics.Rect? {
        var port: android.graphics.Rect? = null
        var p = parent
        while (p is View && p !is dev.nextnative.app.NNPageScrollView) {
            if (p is dev.nextnative.render.NNVScroll || p is dev.nextnative.render.NNHScroll) {
                val at = IntArray(2)
                p.getLocationInWindow(at)
                val rect = android.graphics.Rect(at[0], at[1], at[0] + p.width, at[1] + p.height)
                if (port == null) port = rect else if (!port.intersect(rect)) port.setEmpty()
            }
            p = p.parent
        }
        return port
    }

    /** The page's in-flow content at the island's box (CSS px in the layer). */
    internal fun placeOverlay(host: NNWebOverlayHost) {
        val w = webView ?: return
        if (overlayHost !== host || !host.isLaidOut) return
        if (leaveOnScreen && distanceToScreen() == 0) return leaveOverlay(host)
        val at = IntArray(2).also { host.getLocationInWindow(it) }
        val origin = IntArray(2).also { getLocationInWindow(it) }
        val x = origin[0] - at[0]
        val y = origin[1] - at[1]
        val box = android.graphics.Rect(x, y, x + width, y + height)
        val port = scrollPort()?.apply { offset(-at[0], -at[1]) }
        if (box == sentOverlayBox && port == host.port && host.sentWidth == host.width && host.sentHeight == host.height) return
        host.sentWidth = host.width
        host.sentHeight = host.height
        sentOverlayBox = box
        host.port = port
        val d = resources.displayMetrics.density.toDouble()
        val position = mutableMapOf<String, Any>("x" to x / d, "y" to y / d, "width" to width / d, "height" to height / d)
        position["viewport"] = listOf(host.width / d, host.height / d)
        if (port != null) position["clip"] = listOf(port.left / d, port.top / d, port.width() / d, port.height() / d)
        call(w, "__nnWebIsland.overlay", NNJSONWriter.write(position))
    }

    /** The island's box in the overlay layer (px), for its touches. */
    fun boxIn(host: View): android.graphics.Rect {
        val a = IntArray(2).also { getLocationInWindow(it) }
        val b = IntArray(2).also { host.getLocationInWindow(it) }
        return android.graphics.Rect(a[0] - b[0], a[1] - b[1], a[0] - b[0] + width, a[1] - b[1] + height)
    }

    /** A touch outside the overlay's boxes went to the native page: the page's outside-press listeners close them. */
    fun pressedOutside() { webView?.let { call(it, "__nnWebIsland.outside") } }

    /** Hardware Tab (dom/NNFocus.move): entering focuses the page's first (last) tabbable element, Tab inside it the
     *  next one (focus.js); the page posts `tabOut` past its ends and native focuses what follows the island. Main. */
    fun focusEnter(forward: Boolean) {
        val w = webView ?: return tabOut(forward)
        w.requestFocus() // its keys (Enter, Space, arrows) go to the page; Tab stays the Activity's (NNNavigator.key)
        call(w, "__nnWebIsland.focusEnter", forward)
    }
    fun focusTab(forward: Boolean) { webView?.let { call(it, "__nnWebIsland.tab", forward) } ?: tabOut(forward) }
    private fun tabOut(forward: Boolean) {
        NNWebIslands.focused(this, false)
        val el = island.element; val d = island.document
        dev.nextnative.app.NNCore.post { dev.nextnative.dom.NNFocus.leftIsland(el, forward, d) }
    }

    /** A tap on native content: the page's focused element blurs, as a tap outside it does in a browser (focus.js). */
    fun blurPage() { webView?.let { call(it, "__nnWebIsland.blur") } }

    /** Since when (uptime ms; 0: not) the page has something a close request closes (island.js closers.js). */
    @JvmField var closeableSince = 0L

    /** Back as Chrome on Android sends it to a page: a close request to its newest modal dialog, auto popover or
     *  CloseWatcher (island.js `closeRequest`). The page answers false when it had none (an element removed while
     *  open, no page): the flag goes and the same Back goes on (NNNavigator.backDeclined). */
    fun closeRequest() {
        val w = webView?.takeIf { NNWebIslands.admits(it) } ?: run { clearCloseable(); dev.nextnative.app.NNNavigator.backDeclined(); return }
        NNWebIslands.send(w, "__nnWebIsland.closeRequest") { r ->
            if (r != true) { clearCloseable(); dev.nextnative.app.NNNavigator.backDeclined() }
        }
    }

    private fun clearCloseable() {
        if (closeableSince == 0L) return
        closeableSince = 0L
        dev.nextnative.app.NNNavigator.islandCloseableChanged()
    }

    /** `__nn.webReply`: the result of a function prop call. */
    fun reply(callId: Int, ok: Boolean, json: String) {
        webView?.let { call(it, "__nnWebIsland.reply", callId, ok, json) }
    }

    /** Automation `type` (debug builds): into the page's focused field, else its first one (island.js). */
    fun type(text: String) {
        webView?.let { call(it, "__nnWebIsland.type", text) }
    }

    /** Dev: modules the page changed in that this island's props did not name (NNWebIslands.reloadChanged): its
     *  page still runs their old code, so props that name one load the page again. */
    val outdated = HashSet<String>()

    /** Dev: the island is one of these modules or its props name one (module keys: web-proxy.js `$nnRef`, `$nnEl`,
     *  `$nnCtx.wrap`). */
    fun renders(modules: Set<String>): Boolean {
        val props = sentProps ?: spec?.props ?: ""
        return island.module in modules || modules.any { props.contains(it) }
    }

    /** Dev: the page loads again (NNWebIslands.reloadPages); its `ready` mounts the island again. */
    fun pageWillReload() {
        setBootWaiting(false)
        outdated.clear()
        clearCloseable() // (the renderer ended, the page went to the pool or loads again: what was open went with it)
        pageRendered = false
        ready = false
        mounted = false
        sentBox = 0f
        island.mounted = false
        island.holdsScrolling = false
        webScrollPort = false
    }

    /** The renderer ended and took the page with it (NNWebIslands): a new page, mounted again with the current props. */
    fun processGone() {
        clearInFlowImage()
        overlayHost?.let { h -> h.removeAllViews(); h.screen.removeWebOverlay(h) }
        overlayHost = null
        watchScrolls(false)
        sentOverlayBox = null
        island.overlay = false
        webView = null
        pageWillReload()
        // a new page from the pool, the nearest islands first (NNWebIslands.rebalance)
        if (spec != null && !island.isReleased) { pooled = true; NNWebIslands.queueRebalance() }
    }

    /** The element left the document (NNWebIsland.release): its page goes. */
    fun destroy() {
        clearInFlowImage()
        setBootWaiting(false)
        NNWebIslands.unregister(this)
        clearCloseable()
        overlayHost?.let { h -> h.screen.removeWebOverlay(h) }
        overlayHost = null
        watchScrolls(false)
        val w = webView ?: return
        webView = null
        island.mounted = false
        NNWebIslands.forget(w)
        (parent as? ViewGroup)?.removeView(this)
    }

    /** The screen is covered by another one (or shows again): a covered page stops rendering (its animations, rAF). */
    fun setParked(parked: Boolean) {
        val w = webView ?: return
        if (parked) w.onPause() else w.onResume()
    }

    /** Debug builds: a module the scan found (not `"use web"` or config) says why it is a WebView (the dev log has it). */
    private fun notice() {
        val why = (dev.nextnative.model.NNJSON.asObject(dev.nextnative.model.NNJSON.asObject(NNWebIslands.bundle?.manifest?.get("web"))
            ?.get("modules"))?.get(island.module) as? String) ?: return
        if (!why.startsWith("auto: ")) return
        Log.i("next-native", "Web island: ${island.module.removePrefix("[project]/")} needs a DOM (${why.removePrefix("auto: ")}), so it " +
            "renders in a WebView. Add \"use web\" to say so, or a .native.tsx variant to keep it native.")
    }

    /** Only into the island page's own document (NNWebIslands.send: over its port). */
    private fun call(w: WebView, function: String, vararg args: Any?) = NNWebIslands.send(w, function, args.toList())
}

/** The overlay layer of a web island whose portals or fixed boxes are on screen (NNScreenView lays it out over the
 *  viewport, above its fixed boxes; the twin of iOS's NNWebOverlayHost). Touches on what the page draws there (its rects)
 *  and on the island's own box go to the page; others go through to the native page, and are a press outside for the
 *  page (a menu closes, as a tap outside it does on the web). */
class NNWebOverlayHost(context: Context, private val island: NNWebIslandView,
    val screen: dev.nextnative.app.NNScreenView, var fixedZ: Int?) : dev.nextnative.render.NNFillGroup(context), NNPageParent {
    val sourceBox get() = ((island.parent as? View)?.tag as? dev.nextnative.dom.NNBox)
    var port: android.graphics.Rect? = null
    var sentWidth = 0
    var sentHeight = 0
    fun placed() = island.placeOverlay(this)
    override fun adopt(v: View) { attachViewToParent(v, -1, v.layoutParams ?: generateDefaultLayoutParams()); requestLayout(); invalidate() }
    override fun release(v: View) { detachViewFromParent(v); requestLayout(); invalidate() }

    /** What the page draws in the layer (CSS px in its viewport); null until measured there: every touch is the page's. */
    var rects: List<FloatArray>? = null

    /** A touch at (`x`, `y`) (px in the layer) is the page's: on what it draws there or on the island's own box. */
    fun takes(x: Float, y: Float): Boolean {
        val rects = rects ?: return true
        val d = resources.displayMetrics.density
        return rects.any { x / d >= it[0] && y / d >= it[1] && x / d < it[0] + it[2] && y / d < it[1] + it[3] }
            || (port == null && island.boxIn(this).contains(x.toInt(), y.toInt()))
    }

    /** The in-flow island received this stream through its normal scroll ancestors. */
    fun dispatchInFlow(ev: MotionEvent): Boolean {
        val box = island.boxIn(this)
        val local = MotionEvent.obtain(ev)
        local.offsetLocation(box.left.toFloat(), box.top.toFloat())
        return try { super.dispatchTouchEvent(local) } finally { local.recycle() }
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            if (!takes(ev.x, ev.y)) {
                if (port?.contains(ev.x.toInt(), ev.y.toInt()) != true || !island.boxIn(this).contains(ev.x.toInt(), ev.y.toInt()))
                    island.pressedOutside()
                return false
            }
            if (screen.input?.tracks == true) return false
        }
        return island.pageDispatched(ev, super.dispatchTouchEvent(ev))
    }
}

/** The island's view and its overlay layer: the parents its page moves between without leaving the window (movePage). */
interface NNPageParent { fun adopt(v: View); fun release(v: View) }

/** Moves an island's page between its island and the overlay layer (both in the window) as one attached view
 *  (detachViewFromParent / attachViewToParent: no detach from the window), its view focus handed over with it. A
 *  detach is what Chromium hears as the page leaving: its focused element blurred (Base UI's Navigation Menu closed when
 *  its trigger lost focus) and its IME state reset, so a field focused before the move lost its keyboard (a combobox's
 *  input on its trigger's tap) and one given the keyboard back never hid it again (web-island-focus-keyboard (a), (b)).
 *  The view focus goes with the view: attachViewToParent hands it over itself (requestChildFocus). That hand-over must
 *  not reveal the page (the screen's scroll view scrolling to the focused WebView): the page moving between its island
 *  and the layer is no focus change for the web page (Chrome scrolls nothing), and the WebView still has the layer's
 *  size until `placed` lays the island out at its box, so the scroll view put the island at its top (starter-blog's
 *  theme menu: the page 149 px up once an item was chosen; android-island-menu-page-move). A field that raises the
 *  keyboard is revealed by the keyboard's own path (NNScreenView.setKeyboardInset, Chromium's rectangle request). */
internal inline fun movePage(w: View, to: ViewGroup, placed: () -> Unit = {}) {
    val from = w.parent
    if (from !is NNPageParent || to !is NNPageParent || !w.isAttachedToWindow || !to.isAttachedToWindow) {
        (from as? ViewGroup)?.removeView(w); to.addView(w); placed(); return
    }
    val focused = if (w.hasFocus()) w.findFocus() ?: w else null
    if (focused != null) (from as ViewGroup).clearChildFocus(w)
    from.release(w)
    val reveal = focused?.revealOnFocusHint ?: true
    focused?.revealOnFocusHint = false
    try { to.adopt(w) } finally { focused?.revealOnFocusHint = reveal }
    placed()
}

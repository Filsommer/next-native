// One screen = one route, the twin of ios/Runtime/Render/NNScreenController.swift: a document rendered from a Flight
// payload on nn-core, and on main a scroll view hosting the page's box views with the `position: fixed` layer above
// it. The viewport is the window minus the system bars (as iOS uses the safe area): `w>=N` conditions and the root's
// percentages see it, the page scrolls under the translucent status bar, and fixed bottom bars extend their background
// under the navigation bar; with `viewport-fit=cover` in the route's viewport export it is the whole window and
// env(safe-area-inset-*) the bars (SPEC §10.5). Dark mode follows the configuration's night mode.
//
// The screen is its document's delegate: events go to the islands (js/NNIslands), link and form navigations to the
// navigator (NNNavigator), and touches on its view come back as presses and clicks (NNInput).

package dev.nextnative.app

import dev.nextnative.model.NNShareFiles
import dev.nextnative.nav.NNBasePath
import dev.nextnative.runtime.NNFileProvider
import dev.nextnative.render.resetForCorrection
import dev.nextnative.render.running
import dev.nextnative.dom.NNScrollMath
import android.content.Context
import android.graphics.drawable.ColorDrawable
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.ScrollView
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNDocumentDelegate
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNRenderResult
import dev.nextnative.dom.NNSuspense
import dev.nextnative.dom.NNTreeRenderer
import dev.nextnative.model.NNClientRef
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNColors
import dev.nextnative.render.NNGroup
import dev.nextnative.render.NNImages
import dev.nextnative.render.NNMountTransaction
import dev.nextnative.render.NNMounter
import dev.nextnative.style.NNStyleEnv
import kotlin.math.max
import kotlin.math.min

/** An href with a scheme (`https:`, `mailto:`): not an in-app link. */
private val EXTERNAL = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")

/** The id the islands runtime gives Next's default global error (src/runtime/global-error.js: "This page couldn’t load",
 *  Next 16.4's builtin/global-error.js). iOS: NNScreenController.defaultGlobalError. */
const val DEFAULT_GLOBAL_ERROR = "next-native/global-error"

/** The viewport a screen lays out against (px), and the system bars around it. */
data class NNViewport(val width: Int, val height: Int, val top: Int, val bottom: Int, val left: Int, val right: Int, val dark: Boolean)

class NNScreen(bundle: NNBundle, route: String) : NNDocumentDelegate {
    /** The bundle (dev: replaced when the companion's style table or islands change) and the route on screen (dev:
     *  changed by `navigate`). */
    @Volatile var bundle: NNBundle = bundle
    @Volatile var route: String = route
    /** Times an island remounted its server children (js/NNIslandScreen.fill: a key in a client component changed),
     *  and the count when the URL last changed in place (NNNavigator.showInPlace): nav/NNStreamSnapshots' `remounted`. */
    @Volatile var slotRemounts = 0
    @Volatile var slotRemountsAtRoute = 0
    /** The page's same-document history entries (NNNavigator.sameDocument): a fragment link, `location.hash`,
     *  `router.push('#x')` or `history.pushState` adds one without a new screen or a fetch. `urls`: the route with the
     *  fragment (pushState's URL); `index`: the one shown (any thread: replaced as a whole). `routes`: the route each
     *  entry renders: the page's when it was made (a pushState / fragment entry renders what showed), another URL of the
     *  page for an in-place entry (NNNavigator.pushInPlace / replaceInPlace); back and forward re-render only when it
     *  differs. `renders`: which entry's request answers each (the ids its requests carry, `lateAnswers`): its own when
     *  it renders a URL (a pushState / fragment entry shares the one it was made from; a replace keeps it, the URL
     *  telling an answer of the one before apart), so two entries of one URL each take their own answer. */
    class Documents(val urls: List<String>, val index: Int, val routes: List<String> = urls.map { it.substringBefore('#') },
                    val renders: List<Long> = urls.map { newRender() }) {
        val url: String get() = urls[index]
        val route: String get() = routes[index]
        val render: Long get() = renders[index]
        fun replacing(url: String, route: String = this.route) =
            Documents(urls.toMutableList().also { it[index] = url }, index, routes.toMutableList().also { it[index] = route }, renders)
        fun pushing(url: String, route: String = this.route) = Documents(urls.take(index + 1) + url, index + 1, routes.take(index + 1) + route,
            renders.take(index + 1) + if (route == this.route) render else newRender())
        fun at(i: Int) = Documents(urls, i, routes, renders)
        fun forwardDropped() = Documents(urls.take(index + 1), index, routes.take(index + 1), renders.take(index + 1))
        /** Whether the entry `render` is still in the history, rendering `route`. */
        fun has(render: Long, route: String) = renders.indices.any { renders[it] == render && routes[it].substringBefore('#') == route }
        /** A predictive Back preview has already mounted the previous segment while the URL still belongs to
         *  the entry above it. Keep that entry's answer for later instead of patching the preview. */
        fun acceptsAnswer(url: String, entry: Long, currentRoute: String, previewRoute: String?): Boolean =
            currentRoute == url && (previewRoute == null || previewRoute == url) && (render == entry || !has(entry, url))
        companion object {
            private val renderIds = java.util.concurrent.atomic.AtomicLong()
            fun newRender() = renderIds.incrementAndGet()
        }
    }
    @Volatile var documents = Documents(listOf(route), 0)
    /** A dev request can finish during a predictive swipe. Its current generation resumes after the
     *  preview settles and the document and URL describe the same entry again. nn-core. */
    internal var afterPreview: (() -> Unit)? = null
    internal fun acceptsAnswer(url: String, entry: Long): Boolean =
        documents.acceptsAnswer(url, entry, route, if (document.restoringPreview) shownRoute else null)
    /** Where the page was (px) when each same-document entry was left, by index (main). */
    val documentScrolls = HashMap<Int, Int>()
    /** The complete payloads of the routes of in-place entries the screen left (`documents.routes`), which back and
     *  forward render again without a request, as Next's router renders the one it holds (nn-core). `payloadRoute`:
     *  the route `payload` is the page of (null: a loading state or an error). */
    val heldPayloads = HashMap<String, NNRoutePayload>()
    /** Answers that came for an entry the screen had left meanwhile, by the entry (`Documents.renders`) with the URL
     *  asked, shown when it is gone back to (null: its request failed, or the launch's check said to ask: asked then).
     *  By entry, not URL: one URL in two entries (A, B, C, A again) has two answers. iOS's pages take theirs while
     *  covered. nn-core. */
    val lateAnswers = HashMap<Long, Pair<String, NNRoutePayload?>>()
    var payloadRoute: String? = null
    /** Modal routes (nav/NNIntercepts): the interception a soft navigation to `route` matched, and the payload of the page
     *  under it (`modalBase`), which this screen shows with the slot's content put in. */
    @Volatile var interception: dev.nextnative.nav.NNIntercepts.Interception? = null
    /** A slot entry shows (NNNavigator.pushSlot): the current same-document entry is this interception, its slot's
     *  content swapped in place in the page shown (iOS's model: the page and its islands stay, NNRouter.renderSlot); its
     *  requests ask for the interception route as a modal screen's do (`Next-Url`: `referringNextUrl`, else `nextUrl`). */
    @Volatile var slotEntry: dev.nextnative.nav.NNIntercepts.Interception? = null
    /** The interception whose route this screen's requests ask for (a modal screen's, a slot entry's). */
    val loadInterception: dev.nextnative.nav.NNIntercepts.Interception? get() = interception ?: slotEntry
    /** An interception outside a slot (NNIntercepts.intercept `inPlace`): this screen is the interception route's whole
     *  page for `route` (its requests send `referringNextUrl` as `Next-Url`); not a modal (next-conformance-2). */
    @Volatile var inPlaceInterception: dev.nextnative.nav.NNIntercepts.Interception? = null
    /** Opened by a hard navigation (a deep link, a reload): no prefetch or visit of the URL, its full page (iOS
     *  NNPage.isHard; next-conformance-2). */
    @Volatile var isHard = false
    /** Shows what Next's back/forward cache kept (NNNavigator.showKept): only a complete payload renders over it, or what
     *  a navigation cached (its static stage, holes pending) when `keptStateInBoundaries` is false. */
    @Volatile var restoredState = false
    /** A segment push whose route next/navigation learns when its first payload shows (NNNavigator.pushSegment / show). */
    @Volatile var announce: String? = null
    /** That push is forward()'s: a traversal for location.js (NNNavigator.forwarding). */
    @Volatile var announcesTraversal = false
    /** The kept content holds client state inside a `<Suspense>` boundary (NNNode.holdsStateInBoundaries): a payload with
     *  pending holes would drop it (Chrome keeps it), so the page waits for the complete one. iOS NNPage. */
    @Volatile var keptStateInBoundaries = true
    /** What a link to the entry below found at its route (NNNavigator.askAgain showed what a navigation cached instead):
     *  shown again when the request for its holes fails. iOS NNPage. */
    @Volatile var keptPayload: Pair<String, NNRoutePayload>? = null
    /** A kept page or segment (Next's back/forward cache) that a navigation to `route` with nothing to show yet opened
     *  again (NNNavigator.navigationWaits): it goes in with the answer, before that renders over it (nn-core,
     *  NNNavigator.show: `put(error)`; a failed request's error page renders as a held push's), as iOS mounts a held
     *  page's kept content with its first payload (NNRouter.mount); `drop`: the wait was left. */
    class KeptOnAnswer(val route: String, val put: (Boolean) -> Unit, val drop: () -> Unit = {})
    @Volatile var keptOnAnswer: KeptOnAnswer? = null
    @Volatile var modalBase: NNRoutePayload? = null
    /** A presented route's screen (SPEC §10.6a, NNNavigator.pushPresented): how it shows, and its route sheet's key (one
     *  key per presentation: a link inside it to a route of the same style and depth keeps the key: the same sheet). */
    @Volatile var presentation: dev.nextnative.nav.NNRoutePresentation? = null
    @Volatile var presentedKey: String? = null
    /** A modal screen's page under it (its route): next/navigation's `children` chain there (iOS NNRouter.navigationState),
     *  and what a refresh in the modal loads again with it (NNNavigator.refreshUnder). */
    @Volatile var modalUnder: String? = null
    /** What navigations from this screen send as `Next-Url` (intercepting routes match it, Next's computeChangedPath):
     *  the route's path, or for a modal screen its host layout's (`/gallery` for a photo opened over `/gallery/people`). */
    /*  (after the app's proxy rewrite, as Next's router derives it from the server's tree: NNRoutes.proxyPath) */
    @Volatile var nextUrl: String = route.substringBefore('?').substringBefore('#')
        get() = dev.nextnative.nav.NNRoutes.of(bundle.manifest).proxyPath(field)
    /** A modal screen: the `Next-Url` its navigation was made with (Next's `previousNextUrl`), which its requests,
     *  refreshes and Server Actions send. */
    @Volatile var referringNextUrl: String? = null

    /** A page opened from a modal screen (a link inside the modal to a route the slot has no page for): the slot keeps
     *  the modal (`keptSlot` of `keptFrom`, the modal screen's tree), as on the web, where its `__DEFAULT__` keeps it. */
    /** A soft navigation in an app with parallel slots (route table `slots`): what the screen it was opened from shows;
     *  its slots stay where this route has no page for them (`__DEFAULT__`, NNIntercepts.keepingDefaults), as on the web
     *  (iOS NNPage.keepsSlotsOf). */
    @Volatile var keepsSlotsOf: NNRoutePayload? = null
    @Volatile var keptSlot: dev.nextnative.nav.NNIntercepts.Interception? = null
    @Volatile var keptFrom: NNRoutePayload? = null

    /** `payload` (the route's, from the bundle or the server) as this screen shows it: for a modal screen, the page under
     *  it with the interception route's slot content (the full page when the payload does not show the intercepting
     *  route: the server no longer intercepts the URL from the page under it, its rules changed; iOS NNRouter.render);
     *  for a page opened from one, the page with the modal kept where its slot is the default. */
    fun shown(payload: NNRoutePayload): NNRoutePayload {
        // a slot entry: the page shown with the interception route's slot content (what the screen shows now, that slot
        // replaced: the entry's later answers change only the slot). nn-core
        val e = slotEntry
        if (e != null && interception == null) {
            val now = this.payload ?: return payload
            return dev.nextnative.nav.NNIntercepts.withSlot(now, payload, e.slot, e.depth) ?: payload
        }
        keepsSlotsOf?.let { old ->
            val tree = dev.nextnative.nav.NNIntercepts.keepingDefaults(payload.tree, old.tree)
            if (tree !== payload.tree) return payload.copy(tree = tree)
        }
        val i = interception
        val base = modalBase
        if (i != null && base != null) {
            if (!dev.nextnative.nav.NNIntercepts.showsInterception(payload.tree, i.slot, i.depth)) return payload
            return dev.nextnative.nav.NNIntercepts.withSlot(base, payload, i.slot, i.depth) ?: payload
        }
        val kept = keptSlot ?: return payload
        val from = keptFrom ?: return payload
        val own = dev.nextnative.nav.NNIntercepts.slotNode(payload.tree, kept.slot, kept.depth) as? dev.nextnative.model.NNNode.Element
        if (own?.props?.get("segment")?.string != "__DEFAULT__") return payload // a slot page (a catch-all): the modal closes
        return dev.nextnative.nav.NNIntercepts.withSlot(payload, from, kept.slot, kept.depth) ?: payload
    }

    /** The deployment whose server output the screen shows (SPEC §15): the embedded one for a bundled prerender, the
     *  running one for a stored initial shell or a server payload; a complete bundled page is revalidated against it. */
    @Volatile var renderedBy: String? = null
    /** The launch's own server answer of its route shows (NNLaunch): what that server renders now, so the first frame
     *  does not revalidate it (a second request that rendered the page anew under the user; iOS loads that route once).
     *  `renderedBy` stays the server's deployment: the page's layouts are the shell of an error / waiting page (`layouts`). */
    @Volatile var answeredLive = false
    /** What the screen shows (set on nn-core by NNNavigator.show, read on main): "none" yet, "loading" (its route's
     *  loading state, SPEC §4.1), "prefetch", "bundle", "server", "visited" (a page a navigation loaded, NNClientCache),
     *  "error", "stored" (the launch route's page an earlier session got, shown offline: NNLastLaunch). */
    /** A pushed screen's: nothing of its answer rendered yet, what it leaves still shows (NNNavigator.push, `follows`). */
    @Volatile var holdsOld = false
    @Volatile var source = "none"
    /** What the error page shown says (source "error"), and the loading state it shows in: its "Try again" and the
     *  network's return show it again while the page is asked anew (NNNavigator.retry). */
    @Volatile var errorShown: Pair<String, Pair<NNRoutePayload, Int>?>? = null
    /** The error page shown is G1's "Update to continue" (NNNavigator.showUpdateError): its button updates the app, and
     *  nothing retries it by itself. */
    @Volatile var updateError = false
    /** nn-core: a slow launch blocks automatic retries, but Try again can supersede its request.
     *  Once the button is busy, repeated taps and automatic retries both wait. */
    enum class Retry { IDLE, SLOW_LAUNCH, BUSY }
    var retryState = Retry.IDLE
    var navigationRequest: NNRouteRequest.Attempt? = null
    /** Called on main once content replaced the loading state the screen showed first (the launch's content-ready
     *  mark for a route shown with its loading state). */
    @Volatile var onContent: (() -> Unit)? = null

    // nn-core
    val document = NNDocument(bundle.styles, bundle.fonts, NNStyleEnv(dark = false, width = 0.0, height = 0.0, platform = "android", deviceKind = NNRuntime.device.getValue("kind")))
        .apply { inputModality = NNNavigator.inputModality }
    /** The route's viewport export has `viewportFit: 'cover'` (SPEC §10.5): the page is edge to edge, env(safe-area-inset-*)
     *  the system bars and cutout; otherwise the page is inset by them and env() is 0, as in Chrome. nn-core. */
    @Volatile var cover = false
        private set
    /** The route's `theme-color` for light and dark mode (opaque ARGB, 0: none; style/NNThemeColor): the strip behind
     *  the status bar (NNScreenView.theme, SPEC §10.5). */
    @Volatile var theme = IntArray(2)
        private set
    /** The keyboard's height (px) at the bottom of the window: `env(keyboard-inset-height)`. nn-core. */
    private var keyboardPx = 0
    var payload: NNRoutePayload? = null
        private set(value) { field = value; payloadVersion = NNNavigator.heldVersion }
    /** NNNavigator.heldVersion when `payload` was shown (a parked segment put back: its own); held only while it is the
     *  current one (Next's currentBfCacheVersion; iOS NNPage.payloadVersion). nn-core. */
    var payloadVersion = 0
        private set
    /** The page's head as Chrome's document has it (inert: never a view; `document.head` / `document.title`, SPEC §4.2):
     *  the payload's (each navigation renders a whole route here). iOS's NNScreenController.head. */
    @Volatile var head: List<dev.nextnative.model.NNHeadItem> = emptyList()
    /** A navigation opened this page (NNNavigator.newPage): its payloads are client renders, whose metadata React puts
     *  in the head (the app's first page keeps Next's placement). iOS's NNScreenController.navigated. */
    var navigated = false
    private fun headOf(payload: NNRoutePayload) = if (navigated) dev.nextnative.model.NNHeadItem.hoistingMetadata(payload.head) else payload.head
    @Volatile var rendered = NNRenderResult()
        private set

    // main
    /** Asynchronous messages: a transaction is applied as soon as main is free, not held behind the sync barrier of a
     *  pending traversal (at launch the held first frame schedules one every vsync until content arrives). */
    private val main = Handler.createAsync(Looper.getMainLooper())
    private var host: NNScreenView? = null
    /** Main: the view it shows in (null before `attach` and after `detach`). */
    val view: NNScreenView? get() = host
    private var mounter: NNMounter? = null
    /** Called on main after a transaction with content was applied (the launch marks content-ready on the first). */
    var onMounted: ((NNScreen) -> Unit)? = null
    /** Its islands whose first render waits outside every Suspense boundary (islands.js `islandHeld`: placeholder ids,
     *  set on nn-core): a navigation to it has not committed while one waits (NNNavigator.push). */
    val heldIslands: MutableSet<Int> = java.util.concurrent.ConcurrentHashMap.newKeySet()
    /** The CSS canvas color of the last transaction (the window background). */
    var canvasColor: Int = 0
        private set
    /** The page's own colour at its top edge, behind the status bar (dom/NNPageBands.topColor; 0: the canvas's). */
    var edgeColor: Int = 0
        private set
    /** Main: the screen shows only its route sheet (a modal screen; dom/NNSheets): transparent over the screen below. */
    @Volatile var sheetOnly = false
        private set
    /** Main: it showed only its route sheet and now shows its whole page (the URL's full page answered the modal). */
    var onSheetOnlyEnded: ((NNScreen) -> Unit)? = null
    /** A tab's first page made before it is shown (NNNavigator.prepareTab): JS's current route stays the shown page's. */
    @Volatile var ahead = false
    /** Main: it has shown content (a route sheet arriving later comes in by itself: NNSheetLayer). */
    var hasShown = false
        private set
    /** Main: the order of its topmost open inline overlay (back closes it before a sheet below it). */
    var inlineTopOrder = 0
        private set
    /** Main: the navigation rail it shows instead of its tab bar (dom/NNTabRail), null: none. */
    var rail: dev.nextnative.dom.NNRailSpec? = null
        private set
    /** Main: its tab bar for the app's own code (app/NNTabBarHost), null: none. */
    var tabBar: dev.nextnative.dom.NNTabsSpec? = null
        private set
    /** Main: how a tab switch to or from it moves and its bar's box (dom/NNTabRail.transition; app/NNTabSwitch). */
    var tabTransition: dev.nextnative.dom.NNTabTransition? = null
        private set
    private var ownBar = false
    private var room = 0 to 0

    /** Main: a bar of the app's own shows in place of the markup (hidden, nn-core), or no longer. */
    fun ownBar(own: Boolean) {
        if (own == ownBar) return
        ownBar = own
        NNCore.post { if (!isDetached) { document.rail.ownBar = own; document.flush() } }
    }

    /** Main: the height (px from the window's bottom) of the app's own bar, 0 for the markup's, and of its accessory above
     *  it: a persistent sheet rests above both. */
    fun barRoom(own: Int, accessory: Int) {
        if (own to accessory == room) return
        room = own to accessory
        val d = viewDensity
        val below = if (cover) 0 else hostView?.insetBottom ?: 0
        NNCore.post {
            if (isDetached) return@post
            document.rail.ownBarHeight = maxOf(0, own - below) / d
            document.rail.accessoryHeight = accessory / d
            if (document.sheets.persistent().isNotEmpty()) document.flush()
        }
    }

    /** Main: the tab bar that slides away on scroll (dom/NNTabRail.hide), whether it is away, the view it moved and the
     *  route it was moved on (a navigation brings it back). */
    private var barHide: dev.nextnative.dom.NNBarHide? = null
    private var barAway = false
    private var barView: View? = null
    private var barRoute: String? = null

    init {
        document.resolveAsset = { this.bundle.resolveAsset(it) }
        document.images = dev.nextnative.model.NNImageConfig.from(bundle.manifest["images"])
        document.schedule = { r -> NNCore.post(r) }
        document.scheduleAfter = { ms, r -> NNCore.postDelayed(r, ms) }
        // called on nn-core: its looper's Choreographer
        document.postFrame = { r -> android.view.Choreographer.getInstance().postFrameCallback { r() } }
        document.postDelayed = { ms, r -> NNCore.postDelayed(r, ms) }
        document.checkScrollIdle = ::checkScrollIdle
        document.loadImage = { box, source ->
            NNImages.header(source, this.bundle.fonts.density) { w, h, svg -> NNCore.post { document.imageLoaded(box, source, w, h, svg) } }
        }
        document.readImageHeader = { source, done ->
            NNImages.header(source, this.bundle.fonts.density) { w, h, svg ->
                // a raster's size, or an SVG file's (an XML document of another root, an error page: no picture)
                val picture = svg == null || svg.tag == "svg"
                NNCore.post { if (picture) done(w, h) else done(0f, 0f) }
            }
        }
        document.loadSVGImage = { source ->
            dev.nextnative.render.NNImages.software(source) { b -> NNCore.post { document.svgImageLoaded(source, b) } }
        }
        document.loadBackground = { source ->
            NNImages.header(source, this.bundle.fonts.density) { w, h, svg -> NNCore.post { document.backgroundLoaded(source, w, h, svg) } }
        }
        document.onTransaction = { t ->
            post(t)
            if (accessibilityActive) scheduleAccessibility()
            segmentScroll?.takeIf { it.armed }?.let { p -> // after this transaction (posted behind it)
                NNCore.post { if (segmentScroll === p && dev.nextnative.forms.NNFormsBridge.segmentScroll(document, p.depth, p.startY, p.keep)) segmentScroll = null }
            }
        }
        document.delegate = this
        // TalkBack follows focus (dom/NNFocus) and hears live regions (dom/NNLiveRegions)
        document.onFocus = { el -> if (accessibilityActive) { val id = el.id; main.post { host?.accessibility?.inputFocused(id) } } }
        document.onAnnounce = { text, assertive -> main.post { host?.accessibility?.announce(text, assertive) } }
        document.accessibilityOn = { accessibilityActive }
        document.overlays.onOpenCountChanged = {
            main.post {
                lockPage()
                NNNavigator.overlaysChanged(this)
            }
        }
        document.topLayer.onCloseableChanged = { main.post { lockPage(); NNNavigator.overlaysChanged(this) } } // back closes a dialog
        // next-native.config.json `presentation`: the app's default per overlay (sheet, inline…; SPEC §10.1)
        (bundle.manifest["presentation"] as? Map<*, *>)?.let { m ->
            dev.nextnative.dom.NNSheets.configured = m.entries.mapNotNull { (k, v) -> (k as? String)?.let { key -> (v as? String)?.let { key to it } } }.toMap()
        }
    }

    /** dev: a new bundle (the companion's style table or fonts changed): the document restyles in place. nn-core. */
    fun apply(bundle: NNBundle) {
        val restyle = bundle.styles !== this.bundle.styles
        this.bundle = bundle
        document.images = dev.nextnative.model.NNImageConfig.from(bundle.manifest["images"])
        if (restyle) document.setStyles(bundle.styles, bundle.fonts)
    }

    /** Called on main after each transaction is applied (dev: frame-stamped edit timings, automation settling). */
    @Volatile var onApplied: ((NNMountTransaction) -> Unit)? = null

    /** The root view on main once attached (automation: screenshots, scroll offsets). */
    val hostView: NNScreenView? get() = host

    /** Replaces the screen's tree (initial render, refetch, a Server Action's revalidated tree). Islands keep their
     *  state across it (NNIslands: park, then adopt). `viewport`: a page not laid out yet takes its environment first,
     *  so the islands it mounts here (a pushed page's mount in its first render) run their effects in a laid-out page:
     *  a mount effect's focus() found the field unstyled at width 0 and was refused (juno-android-gaps). nn-core. */
    fun render(payload: NNRoutePayload, patch: Boolean = true, viewport: NNViewport? = null) {
        // dev: a navigation's stylesheets the style table lacks or client modules the loaded islands lack (asked for
        // now): its swap waits, the page left shown, until they are in (retryHeldRender), never the new page's layouts
        // alone while the islands rebuild (iOS NNRouter.render `isMissingPartsOf`)
        if (pendingSwap != null && NNDevHooks.missingParts?.invoke(payload) == true) { heldRender = Triple(payload, patch, viewport); return }
        heldRender = null
        beforeError = null
        globalErrorLevel = 0
        segmentScroll?.armed = true // (what shows from here on is the navigation's)
        pendingFragment?.let { f -> // after this render's layout (posted after it)
            NNCore.post {
                // (found: it wins over a GET form's segment scroll still to come, NNNavigator.navigate `document`)
                val found = dev.nextnative.forms.NNFormsBridge.scrollToFragment(document, f, fragmentSetsTarget)
                if (found) segmentScroll = null
                if (found || source == "server") pendingFragment = null
            }
        }
        sheetsBefore = document.shownSheets // (what a swap below parks with the segment it replaces)
        document.loadSheets(payload)
        // a modal screen's slot content changed (a loading shell, then the server's): its islands' slot segment hooks
        // read it again (next/navigation useSelectedLayoutSegments(slot); iOS NNRouter.renderSlot)
        if (loadInterception != null) NNCore.post { dev.nextnative.js.NNIslands.slotsChanged(this) }
        swapped = false
        pendingSwap?.let { sw ->
            pendingSwap = null
            ranSwap = sw
            if (swapSegment(sw, payload)) return
            // (no segment to swap: the whole tree renders below; the navigation still commits once it is applied)
            sw.done?.let { d -> NNCore.post { main.post { d(0, null, null) } } }
        }
        shownRoute = route
        if (patch && renderPatch(payload)) return
        // the same page anew (a refresh the patch could not apply): the user's fields keep their values and focus
        val user = if (patch && rootRoute == route) document.root?.let { dev.nextnative.forms.NNForms.userState(it, document) } else null
        dev.nextnative.js.NNIslands.willUnmount(this)
        this.payload = payload
        head = headOf(payload)
        adoptViewport(payload)
        if (viewport != null && laidOutFor == null) applyViewport(viewport, flush = false)
        dev.nextnative.js.NNRootTheme.restore(bundle.key) // the process's first render
        rendered = NNTreeRenderer(document).render(payload.tree)
        // (here, not in didMount: the launch screen attaches behind its first layout)
        if (dev.nextnative.js.NNIslands.launches(this)) dev.nextnative.js.NNRootTheme.launchRuns(rendered.islands, head)
        val old = document.root
        val new = rendered.root
        if (old != null && new != null) dev.nextnative.render.NNOverride.reuse(listOf(old), listOf(new)) // overrides keep their views
        document.setRoot(rendered.root) // the flush runs after the islands adopted their JS content (no flash of server children)
        rootRoute = route
        if (user != null && new != null) dev.nextnative.forms.NNForms.carry(user, new, document)
        // the process's first render (the launch screen's): its islands' kept render, before the first layout (js/NNLaunchSnapshot)
        if (new != null) dev.nextnative.js.NNLaunchSnapshot.show(dev.nextnative.js.NNIslandScreen.islands(new), document, bundle, route)
        dev.nextnative.js.NNIslands.didMount(this, rendered.islands)
        rendered.redirect?.let { (url, push) -> NNNavigator.redirect(this, url, push) }
    }

    /** The route the document's tree was rendered for (`render`). nn-core. */
    private var rootRoute: String? = null

    /** The kept server boundaries (dom/NNSuspense) showing their fallback. nn-core. */
    private val fallbacksShown = ArrayList<NNElement>()

    /** `boundaries` show their fallback (an island under each waits), every other kept boundary its content. Returns
     *  whether the document changed (the caller flushes it). Islands of a fallback mount after the current call (this
     *  runs inside JS's islandHeld and mount calls), and unmount when it goes. iOS: NNScreenController.showFallbacks. nn-core. */
    fun showFallbacks(shown: List<NNElement>): Boolean {
        val boundaries = shown + keptHeld.filter { b -> shown.none { it === b } }
        var changed = false
        fallbacksShown.removeAll { b ->
            if (boundaries.any { it === b }) return@removeAll false
            val holder = b.suspense?.shown ?: return@removeAll true
            b.suspense?.shown = null
            if (document.element(b.id) !== b) return@removeAll true // freed with its tree
            dev.nextnative.js.NNIslands.freeIslands(this, dev.nextnative.js.NNIslandScreen.islands(holder))
            document.remove(holder)
            document.setHidden(b, false)
            changed = true
            true
        }
        for (b in boundaries) {
            val suspense = b.suspense ?: continue
            val parent = b.parent ?: continue
            if (suspense.shown != null || fallbacksShown.any { it === b }) continue
            val holder = document.createElement(NNSuspense.TAG)
            document.insert(holder, parent, after(b, parent))
            val built = NNTreeRenderer(document).buildFallback(suspense.fallback, holder)
            document.setHidden(b, true)
            suspense.shown = holder
            fallbacksShown.add(b)
            if (built.islands.isNotEmpty()) NNCore.post { dev.nextnative.js.NNIslands.addIslands(this, built.islands) }
            changed = true
        }
        return changed
    }

    /** Kept boundaries a page Next's back/forward cache kept holds while what a navigation cached leaves them pending
     *  (NNNavigator.show): their fallback shows and their content, client state inside, stays hidden until the complete
     *  payload renders over it (`releaseKept`), as React keeps it under the fallback. iOS: NNScreenController.holdKept. nn-core. */
    private var keptHeld: List<NNElement> = emptyList()

    /** The document's kept boundaries whose fallback is one of `fallbacks` (NNSuspense.pendingFallbacks of the cached
     *  payload) show it. Returns whether the document changed. nn-core. */
    fun holdKept(fallbacks: List<List<NNNode>>): Boolean {
        val old = keptHeld
        val held = ArrayList<NNElement>()
        fun walk(el: NNElement) {
            for (c in el.children) {
                if (c.isText) continue
                val s = c.suspense
                if (s != null && fallbacks.contains(s.fallback)) held.add(c) else walk(c)
            }
        }
        document.root?.let { walk(it) }
        keptHeld = held
        return showFallbacks(fallbacksShown.filter { b -> old.none { it === b } })
    }

    /** The boundaries `holdKept` held show their content again (the complete payload renders next). nn-core. */
    fun releaseKept(): Boolean {
        if (keptHeld.isEmpty()) return false
        val old = keptHeld
        keptHeld = emptyList()
        return showFallbacks(fallbacksShown.filter { b -> old.none { it === b } })
    }

    private fun after(b: NNElement, parent: NNElement): NNElement? {
        val i = parent.children.indexOfFirst { it === b } + 1
        return if (i in 1 until parent.children.size) parent.children[i] else null
    }

    /** The route segments of the screen the navigation that made this one came from (NNSuspense.chain; set on nn-core
     *  before its first render: NNNavigator.newPage, showInPlace), null for the first page: which kept boundaries are
     *  new (NNSuspense.isNew). nn-core. */
    var suspenseFrom: Map<Int, String>? = null

    /** Takes boundary `b`'s shown fallback out of the tree without freeing it (a re-render compares the boundary with
     *  its content while an island under it still waits): the fallback's islands keep running, its state and animations
     *  go on, and `adoptFallback` shows it again (React mounts a fallback once). iOS: takeFallback. nn-core. */
    fun takeFallback(b: NNElement): NNElement? {
        val holder = b.suspense?.shown ?: return null
        b.suspense?.shown = null
        fallbacksShown.removeAll { it === b }
        document.detachElement(holder)
        document.setHidden(b, false)
        return holder
    }

    /** A fallback `takeFallback` took shows for boundary `b` (freed when `b` cannot take it). nn-core. */
    fun adoptFallback(holder: NNElement, b: NNElement) {
        val suspense = b.suspense
        val parent = b.parent
        if (suspense == null || suspense.shown != null || parent == null) return freeFallback(holder)
        document.insert(holder, parent, after(b, parent))
        document.setHidden(b, true)
        suspense.shown = holder
        fallbacksShown.add(b)
    }

    /** A fallback `takeFallback` took that no boundary adopted: its islands unmount. nn-core. */
    fun freeFallback(holder: NNElement) {
        dev.nextnative.js.NNIslands.freeIslands(this, dev.nextnative.js.NNIslandScreen.islands(holder))
        document.remove(holder)
    }

    /** A hard reload can render the same bytes at the same URL. Read by NNTestScript on nn-core. */
    internal var reloadGeneration = 0
        private set

    /** `render` as a new document's (NNNavigator.reload): the islands shown are unmounted first, the tree's mount with
     *  their initial state; never a patch, so the same payload renders too (the global error it shows goes). nn-core. */
    fun renderFresh(payload: NNRoutePayload) {
        dev.nextnative.js.NNIslands.unmountAll(this)
        render(payload, patch = false)
        if (this.payload === payload) reloadGeneration++
    }

    /** A `redirect()` this page's render asked for while another page was on top: followed when it is shown again
     *  (NNNavigator.redirect). Main. */
    var pendingRedirect: Pair<String, Boolean>? = null

    /** A navigation's `#id`: scrolled to once a render shows that element (NNNavigator.navigate). nn-core. */
    @Volatile var pendingFragment: String? = null

    /** Next's scroll after the navigation that rendered this screen or its URL (NNNavigator.segmentScroll): the depth of
     *  the segment it rendered, the page offset to start from (CSS px: the page it left's; null: where it is) and
     *  `keep` for `scroll: false`. Armed by the next render (what shows until then is the URL left's), then tried after
     *  each transaction until that segment has a box (NNFormsBridge.segmentScroll). */
    class SegmentScroll(val depth: Int, val startY: Float?, val keep: Boolean = false) { @Volatile var armed = false }
    @Volatile var segmentScroll: SegmentScroll? = null
    /** The last segment swap's `--native-segment-transition` (NNSegmentSlide.motion of the content it took away: its
     *  layout's), set on nn-core before the swap's hooks run on main (NNNavigator.startSlide). */
    @Volatile var swapMotion = "slide"
    @Volatile var swapBackSwipe = true
    /** `pendingFragment` comes from a link (its element becomes `:target`), not from Next's router. */
    @Volatile var fragmentSetsTarget = true

    /** The payload `showClientError` replaced a segment of: error.tsx's reset() renders it again. nn-core. */
    var beforeError: NNRoutePayload? = null

    /** A client component threw while rendering (its island's error boundary caught it: islands.js): as Next's
     *  ErrorBoundary, the nearest segment above it with an error.tsx (`errorComponent`, FlightTreeBuilder) shows that
     *  component instead of its content, with `error` (the thrown message and digest) and `reset()`; the rest of the
     *  screen stays as it is (a patch). Without an error.tsx above it, Next's root boundary takes it: the app's
     *  global-error.js in place of the page (`showGlobalError`; `global`: islands.js, not for native's own gaps). notFound(),
     *  forbidden() and unauthorized() (digest `NEXT_HTTP_ERROR_FALLBACK;<status>`) skip error.tsx, as Next's
     *  HTTPAccessFallbackBoundary: the nearest segment whose layout has that fallback (`httpFallbacks`) shows it. The twin of iOS's
     *  NNScreenController.showClientError. nn-core. */
    fun showClientError(island: NNElement, message: String, digest: String?, global: Boolean = false) {
        val marker = errorSegment(island, digest) ?: return run { if (global && httpStatus(digest) == null) showGlobalError(message, digest) }
        val depth = marker.props["depth"]?.number?.toInt() ?: return
        val slot = marker.props["slot"]?.string ?: "children"
        val shown = payload ?: return
        val status = httpStatus(digest)
        val content: List<NNNode> = if (status != null) {
            (marker.props["httpFallbacks"]?.obj?.get(status) as? NNValue.Nodes)?.nodes ?: return
        } else {
            val ref = marker.props["errorComponent"]?.obj ?: return
            val id = ref["id"]?.string ?: return
            listOf(NNNode.Client(NNClientRef(id, ref["path"]?.string, ref["export"]?.string ?: "default", null), null,
                mapOf("error" to NNValue.Tagged("Error", digest ?: ""), "\$nnDepth" to NNValue.Number((depth - 1).toDouble())),
                listOf(NNNode.Error("", digest, message))))
        }
        val key = if (status != null) "httpFallbacks" else "errorComponent"
        var found = false
        fun swap(nodes: List<NNNode>): List<NNNode> = nodes.map { n ->
            when {
                found -> n
                n is NNNode.Element && n.tag == "nn-segment" && n.props["depth"]?.number?.toInt() == depth &&
                    (n.props["slot"]?.string ?: "children") == slot && n.props[key] != null -> { found = true; n.copy(children = content) }
                n is NNNode.Element -> n.copy(children = swap(n.children))
                n is NNNode.Client -> n.copy(children = swap(n.children))
                n is NNNode.Suspense -> NNNode.Suspense(n.fallback, swap(n.children))
                else -> n
            }
        }
        val tree = swap(shown.tree)
        if (!found) return
        val original = beforeError ?: shown
        render(shown.copy(tree = tree))
        if (status != null) head = head + dev.nextnative.model.NNHeadItem.robotsNoindex // (Next's boundary renders it with the fallback)
        beforeError = original
    }

    /** The nearest segment above island `island` with an error.tsx, or for `digest` notFound() / forbidden() /
     *  unauthorized() one with that fallback (`showClientError` renders it there), or null. nn-core (the islands' JS
     *  thread). */
    fun errorSegment(island: NNElement?, digest: String? = null): NNElement? {
        val status = httpStatus(digest)
        fun boundary(e: NNElement): Boolean = e.tag == "nn-segment" &&
            if (status != null) e.props["httpFallbacks"]?.obj?.get(status) != null else e.props["errorComponent"]?.obj?.get("id")?.string != null
        var el = island?.parent
        while (el != null && !boundary(el)) el = el.parent
        val marker = el ?: return null
        if (marker.props["depth"]?.number == null || payload == null) return null
        return marker
    }

    /** The segment whose RedirectBoundary (Next's, one around each segment; the root: the whole document) catches a redirect
     *  thrown at `el`, as it is in the document when asked (a re-render may have replaced its element): null when the
     *  document shows another segment there. Null for an element out of the document. iOS:
     *  NNScreenController.redirectBoundary. nn-core. */
    fun redirectBoundary(el: NNElement): (() -> NNElement?)? {
        var root = el
        while (true) root = root.parent ?: break
        if (root !== document.root) return null
        var marker = el.parent
        while (marker != null && !(marker.tag == "nn-segment" && marker.props["depth"]?.number != null)) marker = marker.parent
        val depth = marker?.props?.get("depth")?.number?.toInt() ?: return { document.root }
        val inSlot = marker.closest { it.tag == "nn-segment" && (it.props["slot"]?.string ?: "children") != "children" } != null
        fun chain(root: NNElement) = dev.nextnative.dom.NNSuspense.chain(root).filterKeys { it < depth || it == depth && !inSlot }
        val shown = chain(root)
        return {
            document.root?.takeIf { chain(it) == shown }?.let { now ->
                marker.takeIf { m -> m.closest { it === now } != null } ?: if (inSlot) null else dev.nextnative.forms.NNFormsBridge.segmentAt(now, depth)
            }
        }
    }

    /** What the segments between island `island` and `outer` (an island above it, inside which an app's own error
     *  boundary renders) take from it: "redirect" (any segment), "error" for an error.tsx, the statuses of their HTTP fallbacks ("404", …),
     *  comma-separated. islands.js passes the rest on to the app's boundary. nn-core. The twin of iOS's
     *  NNScreenController.boundariesBetween. */
    fun boundariesBetween(island: NNElement?, outer: NNElement?): String {
        val kinds = sortedSetOf<String>()
        var el = island?.parent
        while (el != null && el !== outer) {
            if (el.tag == "nn-segment" && el.parent != null && el.props["depth"]?.number != null) {
                kinds.add("redirect")
                if (el.props["errorComponent"]?.obj?.get("id")?.string != null) kinds.add("error")
                el.props["httpFallbacks"]?.obj?.let { kinds.addAll(it.keys) }
            }
            el = el.parent
        }
        return kinds.joinToString(",")
    }

    /** 1 while the app's global-error.js is shown, 2 while Next's default is (`showGlobalError`); 0 after any other render. */
    private var globalErrorLevel = 0

    /** An island's error no error.tsx caught: as Next's root error boundary (GlobalError), the app's global-error.js
     *  renders in place of the whole page with `error` (the value the island threw) and `reset()` (the page again);
     *  without one, or when global-error.js throws too, Next's default ("This page couldn’t load",
     *  src/runtime/global-error.js). A further error there leaves the screen as it is. The twin of iOS's
     *  NNScreenController.showGlobalError. nn-core. */
    fun showGlobalError(message: String, digest: String?) {
        val page = beforeError ?: payload ?: return
        if (globalErrorLevel >= 2) return
        val ref = (if (globalErrorLevel == 0) page.globalError else null) ?: NNClientRef(DEFAULT_GLOBAL_ERROR, null, "default", null)
        render(page.copy(tree = listOf(NNNode.Client(ref, null, mapOf("error" to NNValue.Tagged("Error", digest ?: ""), "\$nnThrown" to NNValue.Bool(true)), listOf(NNNode.Error("", digest, message))))), patch = false)
        beforeError = page // (reset() renders the page again)
        globalErrorLevel = if (ref.id == DEFAULT_GLOBAL_ERROR) 2 else 1
    }

    /** `404` for `NEXT_HTTP_ERROR_FALLBACK;404` (notFound(), forbidden(), unauthorized()), else null. */
    private fun httpStatus(digest: String?): String? =
        if (digest != null && digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;")) digest.substring("NEXT_HTTP_ERROR_FALLBACK;".length) else null

    /** A re-render of the tree on screen (the launch shell completed by the server, a refresh, a Server Action's
     *  revalidated tree, a dev edit) as a patch (dom/NNTreePatch): what is the same stays, with its boxes, views and
     *  pictures; islands keep running untouched, new ones mount. False when it cannot (nothing rendered yet, or a
     *  mounted island would change): the full render follows. nn-core. */
    private fun renderPatch(payload: NNRoutePayload): Boolean {
        val oldRoot = document.root ?: return false
        if (this.payload == null) return false
        val t0 = System.nanoTime()
        val fresh = NNTreeRenderer(document).render(payload.tree)
        val newRoot = fresh.root ?: return false
        // what the patch replaces (an island's server children: a page inside a client Providers) keeps the user's fields
        val user = dev.nextnative.forms.NNForms.userState(oldRoot, document)
        val p = dev.nextnative.dom.NNTreePatch(document) { dev.nextnative.js.NNIslands.parkIsland(this, it) }
        val islands = dev.nextnative.js.NNIslands.session(this)
        islands?.parkPortals() // portal content (`#modal-root`'s) is not the server's: out of the comparison, then back
        // a boundary showing its fallback is compared with its content (the new tree's); the fallback, out of the tree
        // meanwhile, shows again after (its islands keep running)
        val suspended = fallbacksShown.isNotEmpty() && dev.nextnative.js.NNIslands.stashFallbacks(this, oldRoot)
        val ok = p.patch(oldRoot, newRoot)
        // (new placeholders adopt the waiting islands in addIslands' mount pass below, which shows the fallbacks then)
        if (suspended && (!ok || p.addedIslands.none { dev.nextnative.js.NNIslandScreen.isTopLevel(it) })) dev.nextnative.js.NNIslands.syncSuspense(this)
        document.discard(newRoot) // what is left of the new tree (the elements that stayed are the mounted ones)
        if (!ok) { // (the full render's beginRender puts the portal content back)
            android.util.Log.i("next-native", "render $route: rendered whole (${p.refusal})")
            return false
        }
        islands?.rehomePortals()
        this.payload = payload
        head = headOf(payload)
        adoptViewport(payload)
        rendered = NNRenderResult().also { r ->
            r.root = oldRoot
            r.islands.addAll(dev.nextnative.js.NNIslandScreen.islands(oldRoot))
            r.redirect = fresh.redirect
            r.tabs = fresh.tabs
            r.tabNavigationStyle = fresh.tabNavigationStyle
        }
        android.util.Log.i("next-native", "render $route: patched (${p.replacedSubtrees} subtrees replaced, ${p.restyledElements} " +
            "elements with new props, ${p.keptElements} kept, ${p.addedIslands.size} new islands) in ${(System.nanoTime() - t0) / 100_000 / 10.0} ms")
        if (user != null) dev.nextnative.forms.NNForms.carry(user, oldRoot, document)
        dev.nextnative.js.NNIslands.addIslands(this, p.addedIslands)
        fresh.redirect?.let { (url, push) -> NNNavigator.redirect(this, url, push) }
        return true
    }

    // MARK: route segments (NNNavigator.pushSegment; SPEC §10.4: one document per stack, as iOS's NNScreenController
    // swapSegment / restoreSegment). A navigation to another page under the same layouts swaps only the first segment the
    // two routes do not share: the layouts above stay with their views and their islands' state, and what it replaced is
    // parked with its islands mounted (on the route they had) under the history entry that replaced it; going back puts
    // it in again. nn-core unless noted.

    /** A navigation's swap: the next render puts its payload's segment at `depth` (or the deepest one both the document and
     *  the payload have) in place of the document's, which is parked under entry `index` (`park`) or freed. `done`:
     *  (depth swapped, where the old content was, where the new one is: CSS px in the viewport) on main once the swap's
     *  transaction is applied, after Next's scroll for it. */
    class SegmentSwap(val depth: Int, val park: Boolean, val index: Int, val leaving: String,
                      val done: ((Int, FloatArray?, FloatArray?) -> Unit)?,
                      /** Main, right before the swap's transaction applies (where the old content is): the slide's picture. */
                      val beforeApply: ((FloatArray?) -> Unit)? = null,
                      /** The entry's own scroll offset (CSS px: back / forward to it), else Next's rule for the swap. */
                      val scrollY: Float? = null,
                      /** Main, right after the swap's transaction applied (where the old content was): the slide starts. */
                      val afterApply: ((FloatArray?) -> Unit)? = null,
                      /** Opened by a revalidating Server Action's redirect: its first answer (not a loading state) renders the
                       *  whole tree after the swap (NNNavigator.show; iOS NNPage.refreshesAll). */
                      val refreshesAll: Boolean = false,
                      /** A parallel slot's boundary at `depth` instead of the `children` one (a slot entry: NNNavigator.pushSlot,
                       *  an intercepting route swapped in place, iOS NNRouter.renderSlot): only that slot changes. */
                      val slot: String = "children")
    /** A segment a navigation took out of the document (`element`, detached) with what the screen showed then. */
    /** `root`: the <html> and <body> props its root layout rendered, when the segment carries one (`applyRootProps`). */
    class ParkedSegment(val depth: Int, val element: NNElement, val payload: NNRoutePayload?, val route: String,
                        val head: List<dev.nextnative.model.NNHeadItem>, val root: RootProps? = null, val slot: String = "children",
                        val version: Int = 0,
                        /** The document's route-scoped sheets it was shown with: going back shows them again (another root
                         *  layout's page, swapped in at the same depth, went over it; iOS NNPage.sheets). */
                        val sheets: NNDocument.ShownSheets? = null,
                        val siblings: List<ParkedSlot> = emptyList()) {
        fun elements() = listOf(element) + siblings.map { it.element }
    }
    class ParkedSlot(val name: String, val depth: Int, val element: NNElement)
    /** The document's sheets before the payload `render` loads (a swap parks them with the segment it replaces). nn-core. */
    private var sheetsBefore: NNDocument.ShownSheets? = null
    var pendingSwap: SegmentSwap? = null
        private set
    /** The last swap that ran: what it swapped in is rendered (NNNavigator.open: a call after it goes on from it). nn-core. */
    var ranSwap: SegmentSwap? = null
        private set
    /** Parked segments by the entry (`documents` index) they are parked under. */
    val parkedSegments = HashMap<Int, ParkedSegment>()
    /** The route whose content the document shows (it differs from `route` while a navigation waits for its answer). */
    @Volatile var shownRoute: String? = null
    /** Opened by router.experimental_gesturePush: its first load shows what the cache holds, with no request (NNNavigator
     *  load; iOS NNPage.isGesture). */
    @Volatile var gesture = false
    /** Main: runs once before the next transaction is applied (the segment slide's picture of what goes). */
    @Volatile var beforeApply: (() -> Unit)? = null
    /** The last render was a segment swap (`swapSegment`; nn-core): its layout needs no new viewport. */
    var swapped = false

    /** Main: runs once after the next transaction is applied (the segment slide starts). */
    @Volatile var afterApply: (() -> Unit)? = null

    /** The `children` segment boundary at `depth` in the document, or the deepest one above it there is. */
    private fun segmentAtOrAbove(root: NNElement, depth: Int, slot: String = "children"): NNElement? {
        if (slot != "children") return dev.nextnative.forms.NNFormsBridge.segmentAt(root, depth, slot)?.takeIf { it.parent != null }
        var d = depth
        while (d > 0) { dev.nextnative.forms.NNFormsBridge.segmentAt(root, d)?.takeIf { it.parent != null }?.let { return it }; d-- }
        return null
    }

    /** The next render is `sw`'s swap; the islands of what it will replace keep the route they had from now on. */
    fun prepareSwap(sw: SegmentSwap) {
        pendingSwap?.let { cancelSwap() }
        pendingSwap = sw
        document.root?.let { segmentAtOrAbove(it, sw.depth, sw.slot) }?.let { dev.nextnative.js.NNIslands.freezeSegment(this, it, sw.leaving) }
    }

    /** A back gesture's preview (`restoreSegment` without `follow`) ended in the back: the content shown follows the
     *  screen's route now, and what it replaced (parked under `index`) goes. */
    fun commitRestore(index: Int, depth: Int, kept: ((ParkedSegment) -> Unit)? = null, slot: String = "children") {
        parkedSegments.remove(index)?.let { p ->
            p.siblings.forEach { sibling ->
                document.root?.let { segmentAtOrAbove(it, sibling.depth, sibling.name) }?.let {
                    dev.nextnative.js.NNIslands.freezeSegment(this, it, null)
                }
            }
            if (kept != null) {
                p.elements().forEach { dev.nextnative.js.NNIslands.parkSegment(this, it) }
                kept(p)
            } else freeParked(p)
        }
        document.root?.let { segmentAtOrAbove(it, depth, slot) }?.let { dev.nextnative.js.NNIslands.freezeSegment(this, it, null) }
        // A predictive Back restored the tree without following its route. The slide is still settling.
        dev.nextnative.js.NNIslands.bootServerDocument(this, committedPreview = true)
        if (slot == "children") shownRoute?.let { markTab(it) }
    }

    /** The islands of the content at `depth` keep `route` from now on (it is about to go: back past its entry). */
    fun freezeShown(depth: Int, route: String, slot: String = "children") {
        document.root?.let { segmentAtOrAbove(it, depth, slot) }?.let { dev.nextnative.js.NNIslands.freezeSegment(this, it, route) }
    }

    /** Dev: a render of the waiting swap held until the islands have its client modules (`render`; nn-core). */
    private var heldRender: Triple<NNRoutePayload, Boolean, NNViewport?>? = null

    /** Dev: the style table or the islands changed: a render held on them runs now, or waits again (NNIslands.retryHeld,
     *  NNDevClient.didLoad). nn-core. */
    fun retryHeldRender() {
        val (payload, patch, viewport) = heldRender ?: return
        heldRender = null
        if (pendingSwap != null) render(payload, patch, viewport)
    }

    /** The waiting swap will not happen (back before its answer, a document answered it): what it froze follows again. */
    fun cancelSwap() {
        heldRender = null
        val sw = pendingSwap ?: return
        pendingSwap = null
        document.root?.let { segmentAtOrAbove(it, sw.depth, sw.slot) }?.let { dev.nextnative.js.NNIslands.freezeSegment(this, it, null) }
    }

    /** `sw`'s swap of `payload` (`render`); false when neither tree has a boundary there (the whole tree renders). */
    private fun swapSegment(sw: SegmentSwap, payload: NNRoutePayload): Boolean {
        val t0 = System.nanoTime()
        try { return swapSegmentNow(sw, payload) }
        finally { if (NNTapProbe.enabled) android.util.Log.i("NNSeg", "swap ${(System.nanoTime() - t0) / 100_000 / 10.0} ms") }
    }

    // A catch-all slot in a layout above the changed segment follows the new
    // path. Only exchange the boundaries, retaining the layout and its islands.
    private fun swapFollowing(root: NNElement, payload: NNRoutePayload, depth: Int, sw: SegmentSwap): List<ParkedSlot> {
        val slots = dev.nextnative.nav.NNRoutes.of(bundle.manifest).followingSlots(route, depth) ?: return emptyList()
        return slots.mapNotNull { (name, level) ->
            val current = segmentAtOrAbove(root, level, name) ?: return@mapNotNull null
            val parent = current.parent ?: return@mapNotNull null
            val node = dev.nextnative.nav.NNIntercepts.slotNode(payload.tree, name, level) as? NNNode.Element ?: return@mapNotNull null
            if (node.props["segment"]?.string == "__DEFAULT__") return@mapNotNull null
            val fresh = NNTreeRenderer(document).render(listOf(node)).root ?: return@mapNotNull null
            val incoming = segmentAtOrAbove(fresh, level, name)
            incoming?.let { document.detachElement(it) }
            document.discard(fresh)
            if (incoming == null) return@mapNotNull null
            if (sw.park) dev.nextnative.js.NNIslands.freezeSegment(this, current, sw.leaving)
            document.subtreeWillDisappear(current)
            dev.nextnative.js.NNIslands.segmentLeaving(this, current, sw.park)
            document.insert(incoming, parent, current)
            if (sw.park) document.detachElement(current) else document.remove(current)
            dev.nextnative.js.NNIslands.segmentEntered(this, parent, incoming)
            if (sw.park) ParkedSlot(name, level, current) else null
        }
    }

    private fun swapSegmentNow(sw: SegmentSwap, payload: NNRoutePayload): Boolean {
        val root = document.root ?: return false
        // the payload's boundary there (or the deepest one both have); only that subtree renders, unless it holds a root
        // layout's <html> (next-intl's [locale]: the whole tree renders, the boundary taken from it)
        // (a slot entry's: that slot's boundary at its depth only, never one above: a whole render keeps the page then)
        val slot = sw.slot
        var depth = sw.depth
        var current: NNElement? = null
        var node: NNNode? = null
        while (depth > 0) {
            current = dev.nextnative.forms.NNFormsBridge.segmentAt(root, depth, slot)
            node = dev.nextnative.nav.NNIntercepts.slotNode(payload.tree, slot, depth)
            if (current?.parent != null && node != null || slot != "children") break
            depth--
        }
        val whole = node == null || NNNode.hoistedRoot(listOf(node)) != null
        if (whole && slot != "children") { // (no such slot on either side: the whole tree renders, `render`)
            current?.let { dev.nextnative.js.NNIslands.freezeSegment(this, it, null) }
            android.util.Log.i("next-native", "render $route: no @$slot at depth ${sw.depth} to swap (whole tree)")
            return false
        }
        val fresh = NNTreeRenderer(document).render(if (whole) payload.tree else listOf(node!!))
        val newRoot = fresh.root ?: return false
        val incoming = if (depth > 0) dev.nextnative.forms.NNFormsBridge.segmentAt(newRoot, depth, slot)?.takeIf { it.parent != null } else null
        val parent = current?.parent
        if (depth == 0 || current == null || incoming == null || parent == null) {
            document.discard(newRoot)
            segmentAtOrAbove(root, sw.depth, slot)?.let { dev.nextnative.js.NNIslands.freezeSegment(this, it, null) }
            android.util.Log.i("next-native", "render $route: no segment at depth ${sw.depth} to swap (whole tree)")
            return false
        }
        val layout = if (sw.done != null && host != null) dev.nextnative.forms.NNFormsBridge.segmentLayout(document, current) else null
        val oldRect = layout?.rect
        swapMotion = NNSegmentSlide.motion(current, document.styles, layout, document.env.height.toFloat())
        swapBackSwipe = NNSegmentSlide.backSwipe(current, swapMotion, layout, document.env.height.toFloat())
        val siblings = if (slot == "children" && !whole) swapFollowing(root, payload, depth, sw) else emptyList()
        val leftRoot = if (whole) rootProps(root) else null
        if (whole) rootProps(newRoot)?.let { applyRootProps(root, it, without = current) } // the incoming root layout's <html> / <body>
        sw.beforeApply?.let { hook -> beforeApply = { hook(oldRect) } } // (before the swap's first transaction)
        sw.afterApply?.let { hook -> afterApply = { hook(oldRect) } }
        document.detachElement(incoming)
        document.discard(newRoot)
        document.subtreeWillDisappear(current) // its sheets and dialogs go with it (they stayed over the next page)
        dev.nextnative.js.NNIslands.segmentLeaving(this, current, sw.park)
        if (!sw.park) dev.nextnative.render.NNOverride.reuse(listOf(current), listOf(incoming)) // (a parked one keeps its views)
        document.insert(incoming, parent, current)
        if (sw.park) {
            document.detachElement(current)
            parkedSegments.remove(sw.index)?.let { freeParked(it) }
            parkedSegments[sw.index] = ParkedSegment(depth, current, this.payload, shownRoute ?: sw.leaving, head, leftRoot, slot, payloadVersion, sheetsBefore, siblings)
        } else document.remove(current)
        this.payload = payload
        // the shown layouts' head elements stay first (Chrome keeps them; React adds the new route's after them), whatever
        // order the answer lists them in (a whole route's answer: its metadata first). iOS NNScreenController.swapSegment.
        head = dev.nextnative.model.NNHeadItem.merge(head, headOf(payload), depth)
        adoptViewport(payload)
        rendered = NNRenderResult().also { r ->
            r.root = root
            r.islands.addAll(dev.nextnative.js.NNIslandScreen.islands(root))
            r.redirect = fresh.redirect
            r.tabs = if (whole) fresh.tabs else rendered.tabs // (the layouts' bar: kept)
            r.tabNavigationStyle = if (whole) fresh.tabNavigationStyle else rendered.tabNavigationStyle
        }
        rootRoute = route
        shownRoute = route
        if (slot == "children") markTab(route)
        swapped = true
        android.util.Log.i("next-native", "render $route: swapped the ${if (slot == "children") "segment" else "@$slot slot"} at depth $depth")
        dev.nextnative.js.NNIslands.segmentEntered(this, parent, incoming)
        sw.done?.let { reportSwap(incoming, depth, oldRect, sw.scrollY, it) }
        if (slot != "children" || siblings.isNotEmpty()) dev.nextnative.js.NNIslands.slotsChanged(this) // (its slot segment hooks ask again)
        fresh.redirect?.let { (url, push) -> NNNavigator.redirect(this, url, push) }
        return true
    }

    class RootProps(val html: Map<String, NNValue>, val body: Map<String, NNValue>)

    /** What the server rendered on `html`'s <html> and <body> (a script's changes aside: NNTreePatch's renderedProps), or
     *  null when `html` is not a document's <html>. */
    private fun rootProps(html: NNElement): RootProps? {
        if (html.tag != "html") return null
        val body = html.children.firstOrNull { it.tag == "body" } ?: return null
        return RootProps(html.renderedProps ?: html.props, body.renderedProps ?: body.props)
    }

    /** A root layout below the root segment (NNNode.hoistedRoot: next-intl's `[locale]`, `app/[t]/layout.tsx`) is the
     *  document's <html> and <body>, which stay through a swap or restore at its depth: they take the props the incoming
     *  layout rendered that differ from what the outgoing one rendered, as React's commit (a script's own stay; iOS:
     *  NNScreenController.swapRoot). */
    private fun applyRootProps(html: NNElement, to: RootProps) {
        val now = rootProps(html) ?: return
        val body = html.children.first { it.tag == "body" }
        for ((el, a, b) in listOf(Triple(html, now.html, to.html), Triple(body, now.body, to.body))) {
            val changes = HashMap<String, NNValue?>()
            for (k in a.keys + b.keys) if (a[k] != b[k] && k != "data-nn-platform" && k != "data-nn-device" && k != "data-nn-glass" && !k.startsWith("$")) changes[k] = b[k]
            if (changes.isNotEmpty()) document.setProps(el, changes)
            el.renderedProps = if (el.props == b) null else b
        }
    }

    /** `without`: the content leaving, out of the tree meanwhile: what the change of <html> / <body> restyles below them
     *  (a relation class on <body>: Edge's `dark-mode`) is not a page parked for going back, styled with the root it had
     *  (edge-logged-in-2 item 9; iOS NNScreenController.swapSegment / restoreSegment). It comes back to where it was. */
    private fun applyRootProps(html: NNElement, to: RootProps, without: NNElement) {
        val parent = without.parent ?: return applyRootProps(html, to)
        val after = parent.children.getOrNull(parent.children.indexOfFirst { it === without } + 1)
        document.detachElement(without)
        applyRootProps(html, to)
        document.reattach(without, parent, after)
    }

    /** Puts `p` (parked under the entry left) back in place of the content at its depth, which is freed, or parked under
     *  entry `keepAt` (forward again, an interrupted back). `scrollY`: the page's offset for it (CSS px). False when the
     *  document has no boundary there any more (the caller renders the entry instead; `p` is the caller's). */
    fun restoreSegment(p: ParkedSegment, keepAt: Int?, scrollY: Float?, done: ((Int, FloatArray?, FloatArray?) -> Unit)?,
                       follow: Boolean = true, kept: ((ParkedSegment) -> Unit)? = null): Boolean {
        val root = document.root ?: return false
        val current = dev.nextnative.forms.NNFormsBridge.segmentAt(root, p.depth, p.slot)?.takeIf { it.parent != null } ?: return false
        val parent = current.parent ?: return false
        pendingSwap?.let { cancelSwap() }
        val layout = if (done != null && host != null) dev.nextnative.forms.NNFormsBridge.segmentLayout(document, current) else null
        val oldRect = layout?.rect
        swapMotion = NNSegmentSlide.motion(current, document.styles, layout, document.env.height.toFloat())
        swapBackSwipe = NNSegmentSlide.backSwipe(current, swapMotion, layout, document.env.height.toFloat())
        val leaving = shownRoute ?: route
        // (its effects read the page left's scroll first, as Chrome's on back: the launch hero of racketshop-followups 5)
        val leftScroll = if (follow && scrollY != null) document.pageScrollTop() else null
        leftScroll?.let { dev.nextnative.js.NNIslands.leftScroll(it) }
        val parks = keepAt != null || kept != null // (`kept`: what goes is handed over, Next's back/forward cache may keep it)
        if (parks) dev.nextnative.js.NNIslands.freezeSegment(this, current, leaving)
        document.subtreeWillDisappear(current)
        dev.nextnative.js.NNIslands.segmentLeaving(this, current, parks, effects = parks && follow)
        val siblings = p.siblings.mapNotNull { sibling ->
            val now = segmentAtOrAbove(root, sibling.depth, sibling.name)
            val host = now?.parent
            if (now == null || host == null) {
                dev.nextnative.js.NNIslands.segmentFreed(this, sibling.element)
                document.discard(sibling.element)
                return@mapNotNull null
            }
            if (parks) dev.nextnative.js.NNIslands.freezeSegment(this, now, leaving)
            document.subtreeWillDisappear(now)
            dev.nextnative.js.NNIslands.segmentLeaving(this, now, parks, effects = parks && follow)
            document.reattach(sibling.element, host, now)
            if (parks) document.detachElement(now) else document.remove(now)
            dev.nextnative.js.NNIslands.segmentRestored(this, host, sibling.element, follow)
            if (parks) ParkedSlot(sibling.name, sibling.depth, now) else null
        }
        val leftRoot = p.root?.let { rootProps(root) }
        val leftSheets = document.shownSheets
        val leftPayload = payload
        val leftVersion = payloadVersion
        // the content leaving parked first, then the entry's sheets, root layout and environment (its color-scheme meta),
        // then its parked page: it keeps the styles it had under them (NNDocument.reattach; Edge's landing restyled whole
        // as each back swipe from /login began, edge-logged-in-2 item 9). iOS: NNScreenController.restoreSegment.
        val after = parent.children.getOrNull(parent.children.indexOfFirst { it === current } + 1)
        if (parks) document.detachElement(current)
        p.sheets?.let { document.showSheets(it) }
        p.root?.let { applyRootProps(root, it) }
        p.payload?.let { payload = it; payloadVersion = p.version; adoptViewport(it) }
        document.reattach(p.element, parent, if (parks) after else current)
        if (parks) {
            val gone = ParkedSegment(p.depth, current, leftPayload, leaving, head, leftRoot, p.slot, leftVersion, leftSheets, siblings)
            if (keepAt != null) {
                parkedSegments.remove(keepAt)?.let { freeParked(it) }
                parkedSegments[keepAt] = gone
            } else kept?.invoke(gone)
        } else document.remove(current)
        head = p.head
        rendered.root = root
        rendered.islands.clear()
        rendered.islands.addAll(dev.nextnative.js.NNIslandScreen.islands(root))
        rootRoute = p.route
        shownRoute = p.route
        if (follow && p.slot == "children") markTab(p.route)
        dev.nextnative.js.NNIslands.segmentRestored(this, parent, p.element, follow)
        if (leftScroll != null) dev.nextnative.js.NNIslands.leftScroll(null)
        if (p.slot != "children" || p.siblings.isNotEmpty()) dev.nextnative.js.NNIslands.slotsChanged(this)
        if (done != null) reportSwap(p.element, p.depth, oldRect, scrollY, done)
        else scrollY?.let { dev.nextnative.forms.NNFormsBridge.scrollPage(document, it) }
        document.flush()
        return true
    }

    /** The tab bar of the layouts that stayed marks `route`'s tab (NNTabRail.mark). With app tab mechanics the tab whose
     *  stack the screen is in stays the current one, whatever page it shows. */
    private fun markTab(route: String) { if (tabs == null || !NNNavigator.tabChosen) document.rail.mark(route) }

    /** A parked segment that will not show again goes (its islands unmount). */
    fun freeParked(p: ParkedSegment) {
        p.elements().forEach {
            dev.nextnative.js.NNIslands.segmentFreed(this, it)
            document.discard(it)
        }
    }

    /** Every parked segment goes (a new deployment, memory pressure): going back renders those entries again. */
    fun freeParkedSegments() {
        for (p in parkedSegments.values) freeParked(p)
        parkedSegments.clear()
    }

    /** After a swap's flush (posted from inside it): the entry's scroll (`scrollY`, else Next's rule for the swap), then
     *  where the new content is, to main after the swap's transaction. */
    private fun reportSwap(incoming: NNElement, depth: Int, oldRect: FloatArray?, scrollY: Float?, done: (Int, FloatArray?, FloatArray?) -> Unit) {
        NNCore.post {
            if (isDetached) return@post
            if (scrollY != null) dev.nextnative.forms.NNFormsBridge.scrollPage(document, scrollY)
            else segmentScroll?.takeIf { it.armed }?.let { s -> if (dev.nextnative.forms.NNFormsBridge.segmentScroll(document, s.depth, s.startY, s.keep)) segmentScroll = null }
            val newRect = if (incoming.parent != null) dev.nextnative.forms.NNFormsBridge.segmentRect(document, incoming) else null
            main.post { done(depth, oldRect, newRect) }
        }
    }

    // Accessibility (app/NNAccessibilityProvider): nothing is built until a service first asks for the tree; then nn-core
    // snapshots it after layouts (at most every 100 ms) while services stay on.
    @Volatile var accessibilityActive = false
    private var accessibilityScheduled = false // nn-core
    private val accessibilityBuilder = NNAXSnapshotBuilder() // nn-core

    /** Main: a service read the tree. */
    fun accessibilityWanted() {
        if (accessibilityActive) return
        accessibilityActive = true
        // live regions take what they say now as their baseline (dom/NNLiveRegions): the next change is announced
        NNCore.post { scheduleAccessibility(0); dev.nextnative.dom.NNLiveRegions.update(document, true) }
    }

    /** nn-core: a snapshot after the layouts of the next `delay` ms. */
    private fun scheduleAccessibility(delay: Long = 100) {
        if (accessibilityScheduled) return
        accessibilityScheduled = true
        NNCore.postDelayed({
            accessibilityScheduled = false
            if (isDetached || !accessibilityActive || document.root == null) return@postDelayed
            val snap = accessibilityBuilder.build(document)
            main.post { host?.accessibility?.update(snap) } // after the transactions posted so far: their views exist
        }, delay)
    }

    /** The screen left the stack (main): its views go, its JS root is unmounted (NNIslands). */
    @Volatile var isDetached = false
        private set

    fun detach() {
        isDetached = true
        NNToastLayer.current?.screenDetached(this)
        host?.let { h ->
            h.accessibility?.release()
            h.accessibility = null
            h.sheets.screen = null
            h.input = null
            h.onVisible = null
            h.page.onFling = null
            h.onLaidOut = null
            h.page.setOnScrollChangeListener(null)
            NNImages.release(h) // its pictures go now (the cache keeps the recent ones), not at the next GC
        }
        host = null
        mounter = null
        lastSticky = null // (its boxes' views: a detached launch screen, kept by NNLaunch, held the ended activity)
        synchronized(queue) { queue.clear() }
        NNCore.post { // after the JS root's unmount (NNIslands.screenRemoved posts first)
            for (p in parkedSegments.values) p.elements().forEach { document.discard(it) }
            parkedSegments.clear()
            document.dispose()
        }
    }

    /** The screen is covered by another one (main): its pictures are let go while it is hidden, and come back (from the
     *  decoded-image cache, else decoded again) when it shows again. */
    /** The screen this one's first islands take out of sight, and the first segment the two do not share
     *  (NNIslands.mountPending). */
    @Volatile var covers: Pair<NNScreen, Int>? = null

    /** Covered by another screen or in a hidden tab (setParked). Main. */
    var parked = false
        private set
    fun setParked(parked: Boolean) {
        this.parked = parked
        val h = host ?: return
        if (parked) NNImages.release(h) else NNImages.restore(h)
        dev.nextnative.web.NNWebShell.parked(this, parked) // its web islands' pages stop rendering meanwhile
    }

    // MARK: NNDocumentDelegate (nn-core)

    override fun cancelAnimationTimer(task: Runnable) = NNCore.removeCallbacks(task)

    override fun afterAnimationFrame(done: (Double) -> Unit) {
        main.post {
            android.view.Choreographer.getInstance().postFrameCallback { frame ->
                // After all frame callbacks (including NNAnimator) and traversal, recheck the run on nn-core.
                main.post { NNCore.post { done(frame / 1e9) } }
            }
        }
    }

    override fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int {
        val result = dev.nextnative.js.NNIslands.dispatch(this, event, element, payload)
        // No island listener on a server-rendered host element (NNScreenController).
        if (event == "click" && element.id < 0) {
            dev.nextnative.forms.NNServerReference.from(element.props["onClick"])?.clickRequest?.let {
                dev.nextnative.forms.NNServerActions.click(this, it)
                return result or NNDocument.HANDLED
            }
        }
        return result
    }

    /** Push or switch, from structure (SPEC §10.4): a link inside the page's own content pushes (slide), a link in a
     *  layout (a header, a section nav) switches in place; a tab of next-native/tab-bar selects its tab. */
    override fun navigate(document: NNDocument, path: String, link: NNElement) {
        val segment = link.closest { it.tag == "nn-segment" }
        val origin = when {
            link.props["data-nn-tab"] != null -> NNNavigator.Origin.TAB
            segment != null -> if (segment.props["segment"]?.string == "__PAGE__") NNNavigator.Origin.CONTENT else NNNavigator.Origin.LAYOUT
            // outside every segment: the root layout's own markup, when the payload has segment boundaries at all
            hasSegments(document.root) -> NNNavigator.Origin.LAYOUT
            else -> NNNavigator.Origin.CONTENT
        }
        // next/link's transitionTypes (render/NNViewTransition)
        dev.nextnative.render.NNViewTransition.pendingTypes =
            (link.closest { it.tag == "a" }?.props?.get("transitionTypes") as? NNValue.Arr)?.items?.mapNotNull { (it as? NNValue.Str)?.value }
        // a download link (`<a download>`, a server <Link download>): the file to the share sheet, as a client Link's
        // (shims/next-link.js; the browser downloads it and stays on the page)
        // (`download={false}` / `{null}`: React renders no attribute, the browser navigates)
        if (link.tag == "a" && link.props["download"].let { it != null && it != NNValue.Null && it != NNValue.Undefined && it != NNValue.Bool(false) }) {
            val origin = NNHttp.origin(bundle)
            if (origin == null) {
                val resolved = NNBasePath.inApp(path, NNBasePath.server(route), null) ?: return
                val doc = bundle.readPublicDocument(resolved) ?: return
                val suggested = (link.props["download"] as? NNValue.Str)?.value.orEmpty()
                val name = NNShareFiles.baseName(suggested.ifEmpty { doc.url.substringAfterLast('/') }) ?: "download"
                val type = doc.header("Content-Type")?.substringBefore(';') ?: "application/octet-stream"
                val context = NNNavigator.activity?.applicationContext ?: return
                val file = java.io.File(NNFileProvider.directory(context, "downloads"), name)
                try { file.writeBytes(doc.body) } catch (_: java.io.IOException) { return }
                NNNavigator.onMain {
                    val activity = NNNavigator.activity ?: return@onMain
                    try {
                        val uri = NNFileProvider.uriFor(activity, "downloads", name)
                        val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                            setType(type)
                            putExtra(android.content.Intent.EXTRA_STREAM, uri)
                            clipData = android.content.ClipData.newRawUri("", uri)
                            addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        activity.startActivity(android.content.Intent.createChooser(send, null))
                    } catch (_: android.content.ActivityNotFoundException) { }
                }
                return
            }
            val file = try { java.net.URI(origin).resolve(path).toString() } catch (e: Exception) { return }
            NNNavigator.onMain {
                val a = NNNavigator.activity ?: return@onMain
                try { a.startActivity(android.content.Intent.createChooser(android.content.Intent(android.content.Intent.ACTION_SEND)
                    .setType("text/plain").putExtra(android.content.Intent.EXTRA_TEXT, file), null)) } catch (e: Exception) {}
            }
            return
        }
        // next/link's and next/form's own element (a server <Link replace scroll={false}>, <Form replace>) says how it
        // navigates; a plain GET form (NNForms.submit) loads a new document; next/form's is a soft navigation
        val form = link.tag == "form"
        val own = if (form) link else link.closest { it.tag == "a" }
        // an error page's "Try again" (NNRoutes.errorPayload): the page asked anew in place
        // ("busy": its request is on its way; an error page of the dev client's: a replace, as any link with `replace`)
        own?.props?.get(dev.nextnative.nav.NNRoutes.RETRY_ATTRIBUTE)?.takeIf { errorShown != null && source == "error" }?.let {
            if (it.string != "busy") NNNavigator.retry(this)
            return
        }
        // glimm's <InterceptLinks> sweeps a link of the app (not `data-glimm-skip`, not one presented as a sheet:
        // data-native-presentation): it navigates from JS (render/NNGlimmBand)
        if (!form && own?.props?.get("data-glimm-skip") == null && own?.props?.get("data-native-presentation") == null &&
            dev.nextnative.js.NNIslands.glimmLink(
                dev.nextnative.js.NNJSONWriter.write(mapOf("href" to path, "replace" to (own?.props?.get("replace")?.bool == true),
                    "scroll" to (own?.props?.get("scroll")?.bool != false))))) return
        // useLinkStatus in the islands inside the link: pending until the navigation ends (NNIslands.linkNavigation)
        val nav = if (!form && link.isClientLink) dev.nextnative.js.NNIslands.linkNavigation(link, this) else 0 // (next/link's own `a`)
        // the link's data-native-presentation / data-native-detents (SPEC §10.6a), as its transition types
        if (!form) NNNavigator.pendingPresentation = dev.nextnative.nav.NNRoutePresentation.ofLink(own?.props).takeIf { it.first }
        NNNavigator.navigate(this, path, replace = own?.props?.get("replace")?.bool == true, origin = origin, server = true, // (an element's href: a server path)
            scroll = own?.props?.get("scroll")?.bool != false, // next/link / next/form `scroll={false}`
            document = form && !link.isClientLink, clientLink = !form && link.isClientLink, // (NNForms.submit: a plain GET form)
            plainLink = !form && !link.isClientLink && own?.props?.get("\$nnLink")?.bool != true) // (a plain `<a>`: NNNavigator.open)
        if (nav > 0) NNNavigator.navigationStarted(nav)
    }

    private fun hasSegments(el: NNElement?): Boolean {
        if (el == null) return false
        if (el.tag == "nn-segment") return true
        return el.children.any { !it.isText && hasSegments(it) }
    }

    /** The tabs of the screen's next-native/tab-bar with app navigation (a stack per tab), or null (none, or "web"). */
    val tabs: List<dev.nextnative.nav.NNTabMatch.Tab>?
        get() = rendered.let { r -> r.tabs?.takeIf { it.isNotEmpty() && r.tabNavigationStyle != "web" } }

    /** A link or GET form with a scheme: on the app's own origin a navigation in the app (as iOS NNRouter.screen(_:open:)),
     *  anything else outside it. */
    override fun open(document: NNDocument, url: String) {
        val origin = NNHttp.origin(bundle)
        if (origin != null && NNHttp.originOf(url).equals(NNHttp.originOf(origin), ignoreCase = true)) NNNavigator.navigate(this, url, replace = false, origin = NNNavigator.Origin.CONTENT)
        else NNNavigator.openExternal(url)
    }

    override fun route(document: NNDocument): String = route

    override fun report(document: NNDocument, message: String) { NNNavigator.report(message) }

    /** Islands scrolled the page or an overflow box (forms/NNFormsBridge): the views follow on main. */
    override fun scroll(document: NNDocument, box: NNBox?, x: Float?, y: Float?, smooth: Boolean, by: Boolean) {
        main.post {
            val d = viewDensity
            if (box == null) host?.page?.let { p -> y?.let { val to = p.snapped(Math.round(it * d), by); if (smooth) p.smoothScrollTo(p.scrollX, to) else p.scrollTo(p.scrollX, to) } }
            else {
                val px = x?.let { Math.round(it * d) }
                val py = y?.let { Math.round(it * d) }
                val v = box.view
                v?.scrollContentTo(px, py, smooth, by)
                // the box's view or its content's size is not on screen yet (an island set scrollTop in the layout
                // effect that mounted it: nn-core has laid it out, its transaction is still on the way): the offset is
                // applied again after the next transactions, as a browser's scrollTop is set against the new layout
                if (v == null || py != null && py > v.contentScrollY && py > v.contentScrollRange) pendingScrolls[box] = PendingScroll(px, py, by, 3)
                else pendingScrolls.remove(box)
            }
        }
    }

    override fun revealInSheet(document: NNDocument, key: String, top: Float, bottom: Float, block: String, smooth: Boolean) {
        main.post { host?.sheets?.reveal(key, top, bottom, block, smooth) }
    }

    private class PendingScroll(val x: Int?, val y: Int?, val by: Boolean, var tries: Int)
    /** Main: script scrolls of boxes whose view could not take them yet (NNScreen.scroll), retried after transactions. */
    private val pendingScrolls = LinkedHashMap<NNBox, PendingScroll>()

    private fun applyPendingScrolls() {
        val it = pendingScrolls.entries.iterator()
        while (it.hasNext()) {
            val (box, p) = it.next()
            val v = box.view
            if (v != null) v.scrollContentTo(p.x, p.y, by = p.by)
            if (v != null && (p.y == null || p.y <= v.contentScrollRange) || --p.tries <= 0) it.remove()
        }
    }

    override fun scrollCarousel(document: NNDocument, box: NNBox, to: Float, duration: Float) {
        main.post { box.view?.scrollCarousel(to, duration) }
    }

    /** A press on an in-app link: its page is prefetched first in the queue (next/link prefetches on touch start). */
    override fun prefetch(document: NNDocument, path: String, link: NNElement) {
        NNNavigator.prefetch(this, path, NNPrefetch.Kind.of(link.props["prefetch"]), urgent = true, server = true)
    }

    /** A route sheet presents once the islands at the top of its slot mounted (their markup decides its card). */
    override fun islandsMounted(document: NNDocument, el: NNElement): Boolean {
        val islands = dev.nextnative.js.NNIslandScreen.islands(el)
        if (islands.isEmpty()) return true
        val s = dev.nextnative.js.NNIslands.session(this) ?: return false
        return islands.all { s.isMounted(it) }
    }

    /** The viewport or dark mode changed (main → nn-core): restyle and lay out; main hears of it after the transaction
     *  is applied (NNResize). */
    fun setViewport(v: NNViewport) = NNCore.post {
        val t0 = System.nanoTime()
        applyViewport(v)
        val ms = (System.nanoTime() - t0) / 1e6
        main.post { NNResize.applied(this, v, ms) } // the same handler as the transaction: after it
    }

    /** The display's density changed while the app runs (NNNavigator.densityChanged, nn-core, NNFonts.display set): the
     *  document lays out again at it for the same viewport (px), what is at the top of the page kept in view as across a
     *  resize; main's views follow with that transaction (apply). Forms, scroll positions, open sheets and islands stay. */
    fun densityChanged() {
        val v = laidOutFor ?: return // not laid out yet: its first layout is at the new density
        document.anchorForResize()
        document.densityChanged()
        val t0 = System.nanoTime()
        applyViewport(v)
        val ms = (System.nanoTime() - t0) / 1e6
        main.post { NNResize.applied(this, v, ms) }
    }

    /** The viewport the document was last laid out for (nn-core). */
    @Volatile var laidOutFor: NNViewport? = null
        private set

    /** nn-core: the new environment, a flush (unless `flush` is false), and its transaction. */
    fun applyViewport(v: NNViewport, flush: Boolean = true) {
        val was = laidOutFor
        // a resize keeps what is at the top of the page in view (the document's scroll anchoring across it), and so
        // does a navigation rail that comes or goes with the posture (tabletop: the page is 80 dp wider)
        if (was != null && (was.width != v.width || was.height != v.height || railAllowed(v) != document.rail.allowed)) document.anchorForResize()
        laidOutFor = v
        document.fixedBleed = if (cover || resizesContent && keyboardPx > v.bottom) 0f else v.bottom / bundle.fonts.density
        document.insetTop = if (cover) 0f else v.top / bundle.fonts.density
        val envBefore = document.env
        document.env = envFor(v)
        if (!flush) return
        if (was != null && document.env == envBefore && !document.needsFlush()) return
        NNLaunch.mark("envSet")
        document.flush()
        NNLaunch.mark("laidOut")
        dev.nextnative.js.NNIslands.web?.environmentChanged() // matchMedia listeners
    }

    /** Whether `v`'s window allows a navigation rail (dom/NNTabRail.allows: Material's adaptive navigation from the
     *  window's size class and the posture). nn-core. */
    private fun railAllowed(v: NNViewport): Boolean {
        val d = bundle.fonts.density.toDouble()
        return dev.nextnative.dom.NNTabRail.allows(v.width / d, (v.height + v.top + v.bottom) / d, NNNavigator.tabletop)
    }

    /** The viewport is the window minus the system bars, or the whole window with `viewportFit: 'cover'`, where
     *  env(safe-area-inset-*) is the bars and cutout (WindowInsets systemBars + displayCutout, CSS px). nn-core. */
    private fun envFor(v: NNViewport): NNStyleEnv {
        val d = bundle.fonts.density.toDouble()
        val env = document.env.copy(deviceKind = NNRuntime.device.getValue("kind"))
        val window = (if (cover) v.width + v.left + v.right else v.width) / d
        // a navigation rail (native-tabbar from 600 dp, not on a compact height or in tabletop posture: dom/NNTabRail)
        // takes its width off the viewport
        document.rail.allowed = railAllowed(v)
        document.windowWidth = v.width / d
        document.rail.baseWidth = window
        env.width = window - (if (document.rail.shown && document.rail.allowed) dev.nextnative.dom.NNTabRail.WIDTH else 0.0)
        // what the keyboard covers of the viewport: taken off it with resizes-content, else env(keyboard-inset-height)
        val covered = maxOf(0, keyboardPx - (if (cover) 0 else v.bottom))
        env.height = ((if (cover) v.height + v.top + v.bottom else v.height) - (if (resizesContent) covered else 0)) / d
        // (with a rail the page starts right of it: no left inset)
        val railLeft = document.rail.shown && document.rail.allowed
        // (a presented route's sheet is below the status bar; iOS NNRouteSheets.safeArea)
        val inSheet = document.sheets.presented != null && document.sheets.presentation?.isSheet == true
        env.safeArea = if (cover) listOf(if (inSheet) 0.0 else v.top / d, v.right / d, v.bottom / d, if (railLeft) 0.0 else v.left / d) else listOf(0.0, 0.0, 0.0, 0.0)
        // a modal dialog's backdrop reaches the screen's edges under the system bars (the viewport's are the bars' unless cover)
        document.topLayer.bleed = if (cover) listOf(0.0, 0.0, 0.0, 0.0) else listOf(v.top / d, v.right / d, v.bottom / d, if (railLeft) 0.0 else v.left / d)
        env.covered = if (cover) minOf(covered, v.bottom) / d else 0.0
        env.keyboard = if (resizesContent) 0.0 else covered / d
        env.scale = d // border widths snap to device px (NNStyleResolver.snapWidth); a density change restyles
        env.dark = v.dark
        env.osDark = v.dark // (NNDocument.env: `dark` may follow <html>'s theme instead)
        env.reduceMotion = NNMotion.reduced
        env.contrastMore = NNMotion.contrast // (Chrome on Android: one setting for both)
        env.reduceTransparency = NNMotion.contrast
        return env
    }

    /** The route's viewport export, from a payload that has one (a prefetched part of a page has none). nn-core. */
    private fun adoptViewport(payload: NNRoutePayload) {
        val content = payload.metadata.viewport ?: return
        val (light, dark) = dev.nextnative.style.NNThemeColor.of(payload.metadata)
        val theme = intArrayOf(light?.let { dev.nextnative.render.NNColors.argb(it) } ?: 0, dark?.let { dev.nextnative.render.NNColors.argb(it) } ?: 0)
        if (!theme.contentEquals(this.theme)) {
            this.theme = theme
            main.post { host?.theme = theme }
        }
        // `<meta name="color-scheme">` (Next's `colorScheme`): the scheme of the page's `normal` elements
        // (NNStyleEnv.pageScheme): the canvas, the UA's colours, light-dark()
        val scheme = dev.nextnative.style.NNThemeColor.pageScheme(payload.metadata)
        if (scheme != document.env.pageScheme) document.env = document.env.copy(pageScheme = scheme)
        val items = content.split(',').map { it.replace(" ", "").lowercase() }
        val c = "viewport-fit=cover" in items
        val r = "interactive-widget=resizes-content" in items
        if (c == cover && r == resizesContent) return
        cover = c
        resizesContent = r
        laidOutFor?.let {
            document.fixedBleed = if (c || r && keyboardPx > it.bottom) 0f else it.bottom / bundle.fonts.density
            document.insetTop = if (c) 0f else it.top / bundle.fonts.density
            document.env = envFor(it)
        }
        main.post { host?.cover = c; host?.resizesContent = r }
    }

    /** `interactive-widget=resizes-content` (the route's viewport export, Next's `interactiveWidget`): the keyboard takes
     *  its height off the layout viewport (env.height, the fixed layer's bottom, `100dvh`), as Chrome for Android does
     *  with it and native chat apps do, instead of only covering it (`resizes-visual`, the default: the visual viewport
     *  pans). Main animates the new layout with the IME (NNKeyboardMotion). */
    @Volatile var resizesContent = false
        private set
    /** The keyboard height (px) of the last flush (nn-core): main waits for its transaction (NNNavigator). */
    @Volatile var keyboardLaidOut = 0
        private set

    /** main: an inline modal Dialog / Sheet (Base UI's scroll lock) or a modal <dialog> (showModal: the page stays still
     *  under it, as iOS; Chrome scrolls it, html:has(dialog:modal) { overflow: hidden } is the web's equivalent) is
     *  open: the page does not scroll. */
    private fun lockPage() { view?.page?.overlayLocked = document.overlays.locksPage || document.topLayer.modal }

    /** The keyboard covers `px` at the bottom of the window (main → nn-core). */
    fun setKeyboard(px: Int) = NNCore.post {
        if (px == keyboardPx) return@post
        keyboardPx = px
        val v = laidOutFor ?: return@post
        if (resizesContent) document.fixedBleed = if (cover || px > v.bottom) 0f else v.bottom / bundle.fonts.density
        document.env = envFor(v)
        document.flush()
        keyboardLaidOut = px
        dev.nextnative.js.NNIslands.web?.environmentChanged() // visualViewport's height, resize event
    }

    /** The visual viewport's pan (CSS px; NNScreenView.visualPan): islands' `visualViewport.offsetTop`. */
    @Volatile var visualPan = 0.0
        private set

    // MARK: main

    /** Shows the screen in `h` (main; before its first transaction is applied). */
    fun attach(h: NNScreenView) {
        host = h
        h.accessibility?.release()
        h.accessibility = NNAccessibilityProvider(h, this)
        h.sheets.screen = this
        h.cover = cover
        h.resizesContent = resizesContent
        h.theme = theme
        h.input = NNInput(this)
        h.onVisible = { v -> NNCore.post { document.layoutAnimations.hidden = !v } }
        mounter = NNMounter(h.context, bundle.fonts.density, { box, y, flingTo ->
            h.updateSticky(lastSticky) // sticky boxes inside the overflow box follow its scroll
            reportInnerScroll(box, y, flingTo)
            scanLinks(force = true) // an inner scroller moved: not in the page's scroll offset
        }, { box, x ->
            h.updateSticky(lastSticky) // `left` / `right` sticky boxes inside it follow its scroll (as iOS's contentDidScroll)
            val px = x / viewDensity
            NNCore.post { document.setScrollOffset(box, px, null); document.scrolled(box) } // element geometry in islands
            scanLinks(force = true)
        }, { box, source, w, h -> NNCore.post { document.imageNatural(box, source, w, h) } })
        h.page.setOnScrollChangeListener { _, _, _, _, _ ->
            h.updateSticky(lastSticky)
            if (accessibilityActive) h.accessibility?.let { it.contentChanged(); it.pageScrolled() } // the nodes' bounds moved
            reportVisible()
            scanLinks()
            if (NNDocument.pageScrollObserver != null) h.page.watchScrollEnd { NNCore.post { document.pageScrollEnded() } } // scrollend
        }
        h.page.onFling = { finalY -> reportVisible(finalY) }
        h.page.onUserScroll = { dy -> barHide?.let { b -> if ((if (b.upward) dy < 0 else dy > 0) != barAway) slideBar(!barAway) } }
        h.onLaidOut = { h.updateSticky(lastSticky); reportVisible() } // a first transaction can come before the screen has a size
        h.onVisualPan = { px ->
            visualPan = px / bundle.fonts.density.toDouble()
            NNCore.post { dev.nextnative.js.NNIslands.web?.environmentChanged() } // visualViewport's offsetTop, scroll event
        }
        drain()
        reportVisible()
    }

    /** Main: `--native-tabbar-minimize` on Android (Material's HideBottomViewOnScrollBehavior, M3 motion): a finger's
     *  or fling's scroll of the page down (`upward`: up) slides the bar below the screen's bottom (its distance to it:
     *  height + bottom gap), the other way brings it back; 400 ms out, 500 ms in, emphasized easing. Not with TalkBack's
     *  touch exploration (Material's default), nor while a persistent sheet rests on the bar (NNSheetLayer.restsOnBar). The
     *  page keeps its CSS room; scripts' scrolls do not move it. */
    private fun slideBar(away: Boolean, animated: Boolean = true) {
        val h = host ?: return
        if (away && (h.context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? android.view.accessibility.AccessibilityManager)?.isTouchExplorationEnabled == true) return
        if (away && h.sheets.restsOnBar) return // a persistent sheet rests on it (cut at its top): the bar stays
        barAway = away
        if (NNTabBarHost.inScreen(this)) NNTabBarHost.slide(away, animated, if (away) 400L else 500L, emphasized)
        val v = barHide?.box?.view ?: return
        if (barView !== v) { barView?.let { it.animate().cancel(); it.translationY = 0f }; barView = v }
        val to = if (away) {
            val at = IntArray(2); val hostAt = IntArray(2)
            v.getLocationInWindow(at); h.getLocationInWindow(hostAt)
            maxOf(0f, h.height - (at[1] - v.translationY - hostAt[1]))
        } else 0f
        v.animate().cancel()
        if (!animated) { v.translationY = to; return }
        v.animate().translationY(to).setDuration(if (away) 400L else 500L).setInterpolator(emphasized).start()
    }

    // Send the page offset, scroll sequence and fling hint together. Otherwise a touch that catches
    // a fling can race a pending report and leave the old landing screen mounted.
    internal class PageReports {
        class Visible(val top: Double, val bottom: Double, val seq: Int, val destination: Double)
        private var pending: Visible? = null

        /** Only the first report needs to post a task. A catch stays a catch if another scroll
         *  arrives before the task runs, even though the page is no longer at the touch-down offset. */
        @Synchronized fun offer(top: Double, bottom: Double, seq: Int, destination: Double?): Boolean {
            val old = pending
            val target = destination ?: when {
                old == null -> Double.NaN
                old.destination == old.top -> top
                else -> old.destination
            }
            pending = Visible(top, bottom, seq, target)
            return old == null
        }

        @Synchronized fun take(): Visible = checkNotNull(pending).also { pending = null }
    }

    private val pageReports = PageReports()
    /** Main: the `scrollSeq` of the last transaction whose anchoring scroll (`scrollBy`) main applied. */
    private var appliedScrollSeq = 0

    // A quiet nn-core can mean a busy main thread. As for scrollend, require three
    // stable frames without a touch or running fling before dropping a prediction.
    private fun checkScrollIdle(box: NNBox?, reply: (Boolean) -> Unit) {
        main.post {
            val view = if (box == null) host?.page else box.view?.scrollHost
            val start = view?.scrollY
            fun check(left: Int) {
                val still = view == null || !view.isAttachedToWindow ||
                    (view.scrollY == start && !(box?.touched ?: NNDocument.pageTouched) &&
                        (view as? dev.nextnative.render.NNFlinger)?.flinging != true)
                if (still && left > 0 && view?.isAttachedToWindow == true) {
                    view.postOnAnimation { check(left - 1) }
                } else NNCore.post { reply(still) }
            }
            check(3)
        }
    }

    /** Main: the page's visible part in document CSS px (the whole screen, under the bars too), to nn-core. */
    private fun reportVisible(flingToY: Int? = null) {
        val h = host ?: return
        if (h.height <= 0) return
        val d = viewDensity
        val top = (h.page.scrollY - h.insetTop) / d.toDouble()
        val destination = flingToY?.let { (it - h.insetTop) / d.toDouble() }
        if (!pageReports.offer(top, top + h.height / d.toDouble(), appliedScrollSeq, destination)) return
        NNCore.post {
            val v = pageReports.take()
            document.setVisibleRect(v.top, v.bottom, v.destination, v.seq)
        }
    }

    /** Overflow boxes' scroll offsets not read by nn-core yet (CSS px: y, a fling's destination or NaN), coalesced as the
     *  page's are: a busy nn-core builds the rows for the latest offset, not for each one it missed. */
    private val innerScrolls = java.util.IdentityHashMap<NNBox, FloatArray>()
    private var innerPosted = false

    /** Main: an overflow box's scroll view scrolled to `y` px (a fling that started comes to rest at `flingTo`). */
    private fun reportInnerScroll(box: NNBox, y: Int, flingTo: Int?) {
        val d = viewDensity
        synchronized(innerScrolls) {
            val fling = flingTo?.let { it / d } ?: innerScrolls[box]?.get(1) ?: Float.NaN // kept until nn-core read it
            innerScrolls[box] = floatArrayOf(y / d, fling)
            if (innerPosted) return
            innerPosted = true
        }
        NNCore.post {
            val batch = synchronized(innerScrolls) { innerPosted = false; java.util.IdentityHashMap(innerScrolls).also { innerScrolls.clear() } }
            for ((b, v) in batch) { document.setScrollOffset(b, null, v[0], v[1].takeIf { !it.isNaN() }); document.scrolled(b) }
        }
    }

    private var lastSticky: NNMountTransaction? = null
    /** A sheet's content scrolled: its sticky boxes, and those raised over its fixed ones. */
    internal fun placeSticky() { host?.updateSticky(lastSticky) }
    /** Main: device pixels per CSS px of the views on screen (the last transaction's: a density change reaches nn-core,
     *  NNFonts.display, before its layout reaches main). */
    private val viewDensity: Float get() = mounter?.density ?: bundle.fonts.density

    /** Transactions not applied yet, in order (ops are incremental: none is ever dropped). */
    private val queue = ArrayList<NNMountTransaction>()
    private val first = java.util.concurrent.CountDownLatch(1)

    private fun post(t: NNMountTransaction) {
        if (isDetached) return // the screen left the stack: nothing will apply it
        synchronized(queue) { queue.add(t) }
        if (t.root != null) first.countDown()
        main.post { drain() }
    }

    /** Runs `r` on main after the transactions posted so far are applied (the same handler, so in order). */
    fun afterApplied(r: Runnable) { main.post(r) }

    /** Waits (main, at launch) until the first transaction with content is queued; false on timeout. */
    fun awaitFirst(ms: Long): Boolean = first.await(ms, java.util.concurrent.TimeUnit.MILLISECONDS)

    /** Main, in a keyboard animation's first frame (resizes-content): waits up to `ms` for nn-core's layout for keyboard
     *  height `px`, then applies it, so the IME and the content move from the same frame on. */
    fun awaitKeyboardLayout(px: Int, ms: Long) {
        val end = System.nanoTime() + ms * 1_000_000
        while (keyboardLaidOut != px && System.nanoTime() < end) Thread.sleep(1)
        drain()
    }

    /** Main: the frames of the transactions applied from now on move with the keyboard (null: they are set). */
    fun setKeyboardMotion(m: dev.nextnative.render.NNKeyboardMotion?) { mounter?.motion = m }

    /** Applies the queued transactions (main; nothing before `attach`). */
    fun drain() {
        if (host == null) return
        val list = synchronized(queue) { ArrayList(queue).also { queue.clear() } }
        for (t in list) apply(t)
    }

    /** The user pulled the page down (NNPullRefresh, main): the owner's `onRefresh` (next-native/refresh's PullToRefresh
     *  ends the spinner when its promise settles: formOp "refreshed"), else the route's refresh, as router.refresh()
     *  (NNIslands "refresh"), until its answer is rendered. iOS NNScreenController.pulled. */
    private fun pulled() {
        NNCore.post {
            val owner = document.refreshOwner
            if (owner != null && document.dispatch("refresh", owner, bubbles = false) and NNDocument.HANDLED != 0) {
                document.pullOwner = java.lang.ref.WeakReference(owner)
                return@post
            }
            NNPrefetch.invalidate()
            NNNavigator.refresh(this) { endPull() }
            NNNavigator.refreshUnder(this)
        }
    }

    /** A box's pull (NNMountTransaction.pullBoxes): as [pulled], its owner's `onRefresh` or the route's refresh. */
    private fun boxPulled(v: dev.nextnative.render.NNVScroll) {
        val id = v.pull?.owner ?: return
        NNCore.post {
            val owner = document.element(id)
            if (owner != null && document.dispatch("refresh", owner, bubbles = false) and NNDocument.HANDLED != 0) return@post
            NNPrefetch.invalidate()
            NNNavigator.refresh(this) { main.post { v.pull?.end() } }
            NNNavigator.refreshUnder(this)
        }
    }
    /** Box scroll views given a pull (main; apply). */
    private val pullBoxes = ArrayList<dev.nextnative.render.NNVScroll>()

    /** The pull's refresh is done (any thread): the spinner goes; `owner` (formOp "refreshed": the element whose
     *  handler settled): the box pull it owns, else the page's. */
    fun endPull(owner: Int = 0) { main.post { (pullBoxes.firstOrNull { owner != 0 && it.pull?.owner == owner }?.pull ?: host?.page?.pull)?.end() } }

    private fun apply(t: NNMountTransaction) {
        val h = host ?: return
        val m = mounter ?: return
        beforeApply?.let { beforeApply = null; it() }
        NNLaunch.mark("mountStart")
        // laid out at another density (the display's changed: densityChanged): the page and the scrolled boxes keep their
        // offsets in CSS px (the transaction's scroll anchoring then applies as across a resize)
        val was = m.density
        val rescaled = if (t.density > 0f && t.density != was) t.ops.mapNotNull { op ->
            op.box.view?.scrollHost?.takeIf { it.scrollX != 0 || it.scrollY != 0 }?.let { Triple(it, it.scrollX, it.scrollY) }
        } else null
        // anchored overflow boxes: the offset each had before the mount (setFrame clamps it to a shrunk content's new
        // range; the anchoring shift is from where nn-core read it, not on top of that clamp); after a density change
        // the shift stays relative (the views' px are the old density's)
        val boxStarts = if (t.boxScrolls.isEmpty() || (t.density > 0f && t.density != was)) null else IntArray(t.boxScrolls.size) { t.boxScrolls[it].first.view?.contentScrollY ?: Int.MIN_VALUE }
        m.apply(t)
        h.fixedSourceOrder = t.fixedSourceOrder
        m.motion?.let { km -> // a keyboard animation: the frames it moved are drawn where the IME is now
            if (km.panned) h.panLaidOut()
            km.reapply()
            if (km.instant && keyboardLaidOut == km.target) { m.motion = null; h.keyboardMotion = null }
        }
        h.setTree(t.root?.let { m.viewFor(it) }, m.viewFor(t.fixedRoot), t.topRoot?.let { m.viewFor(it) }, t.contentWidth, t.contentHeight, t.bands, t.restsBelow)
        if (pendingScrolls.isNotEmpty()) applyPendingScrolls() // (script scrolls that came before their layout)
        if (rescaled != null) {
            val d = t.density
            h.page.scrollTo(0, NNScrollMath.rescaled(h.page.scrollY, was, d))
            for ((s, x, y) in rescaled) s.scrollTo(NNScrollMath.rescaled(x, was, d), NNScrollMath.rescaled(y, was, d))
            reportVisible()
        }
        if (t.sheets.isNotEmpty() || h.sheets.childCount > 0) h.sheets.apply(t.sheets, m)
        NNToastLayer.current?.apply(this, t.toasts) // the toaster's cards (their views exist now)
        inlineTopOrder = t.inlineTopOrder
        if (t.sheetOnly != sheetOnly) { sheetOnly = t.sheetOnly; if (!t.sheetOnly) onSheetOnlyEnded?.invoke(this) }
        val barChanged = t.tabBar !== tabBar
        tabBar = t.tabBar
        tabTransition = t.tabTransition
        if (t.rail !== rail) { rail = t.rail; NNNavigator.railChanged(this, t.rail) } // before a scroll: the page's new width
        if (t.barHide !== barHide) {
            if (t.barHide?.box !== barHide?.box && barAway) slideBar(false, animated = false) // another bar, or none
            barHide = t.barHide
        }
        val route = shownRoute
        if (route != barRoute) { barRoute = route; if (barAway) slideBar(false) } // another page or tab: the bar comes back
        else if (barAway && h.sheets.restsOnBar) slideBar(false) // a persistent sheet came up on the bar: it comes back
        else if (barAway && barHide?.box?.view.let { it != null && it !== barView }) slideBar(true, animated = false) // a new view
        t.boxScrolls.forEachIndexed { i, (b, dy) -> // scroll anchoring in overflow boxes (their new content is in)
            val v = b.view ?: return@forEachIndexed
            val start = boxStarts?.get(i) ?: Int.MIN_VALUE
            v.shiftContentBy(if (start == Int.MIN_VALUE) dy else start + dy - v.contentScrollY)
        }
        if (t.scrollBy != 0) { // scroll anchoring: rows above the screen changed height (reported even when clamped)
            appliedScrollSeq = t.scrollSeq
            h.page.shiftBy(t.scrollBy)
            reportVisible()
        }
        lastSticky = t
        h.rootColorScheme = t.rootColorScheme
        h.setScrollEdge(t.scrollEdge, t.canvas?.let { NNColors.argb(it) } ?: 0)
        h.updateSticky(t)
        t.canvas?.let { c ->
            val argb = NNColors.argb(c)
            val edge = t.bands?.topColor ?: 0
            if (argb != canvasColor || edge != edgeColor) {
                edgeColor = edge
                canvasColor = argb
                if (NNNavigator.topView === h) NNNavigator.applyBarAppearance() // the status bar's icons follow the canvas
            }
        }
        // the viewport's scrollbar follows the root element's scrollbar-width (CSS Scrollbars 1 §3), as Chrome's
        if (h.page.isVerticalScrollBarEnabled == t.hidesPageScrollbar) h.page.isVerticalScrollBarEnabled = !t.hidesPageScrollbar
        // the viewport's overflow (a stylesheet's scroll lock) and the root's overscroll-behavior (CSS Overflow 3 §3.3)
        h.page.styleLocked = t.pageLocked
        if (h.page.overscroll != t.pageOverscroll) h.page.overscroll = t.pageOverscroll
        // pull-to-refresh (SPEC §10.10): one spinning stays until its refresh ends (iOS updatePullRefresh)
        if (t.pullEnded) h.page.pull?.end() // its owner went while its onRefresh ran
        val pulls = t.pullRefresh && t.pageOverscroll and 64 == 0
        if (pulls && h.page.pull == null) h.page.pull = NNPullRefresh(h) { pulled() }
        else if (!pulls && h.page.pull?.refreshing == false) { h.page.pull?.detach(); h.page.pull = null }
        h.page.pull?.tint(t.pullTint)
        // a scroll box's own (iOS: its UIScrollView's control): one no longer listed goes, spinning too (its owner went)
        val boxes = HashSet<dev.nextnative.render.NNVScroll>()
        for (p in t.pullBoxes) {
            val v = p.box.view?.contentHost as? dev.nextnative.render.NNVScroll ?: continue
            boxes.add(v)
            val pull = v.pull ?: NNPullRefresh(h, v) { boxPulled(v) }.also { v.pull = it; pullBoxes.add(v) }
            pull.owner = p.owner
            pull.tint(p.tint)
        }
        pullBoxes.removeAll { v -> (v !in boxes).also { gone -> if (gone) { v.pull?.end(); v.pull?.detach(); v.pull = null } } }
        // a modal screen showing only its route sheet has content once that is in; a route sheet still waiting for its
        // islands (≤ 300 ms) holds what would show it (NNSheets)
        if ((t.root != null || t.sheetOnly && t.sheets.isNotEmpty()) && !t.sheetsPending) { hasShown = true; onMounted?.invoke(this) }
        if (barChanged) NNNavigator.tabBarChanged(this) // (a launch's first page counts as shown only now)
        h.laidOut() // (a focused field's layer moved: NNScreenView.revealFocused)
        onApplied?.invoke(t)
        afterApply?.let { afterApply = null; it() }
        linksChanged = true
        scanLinks()
    }

    // Links in view (main): next/link prefetches a link when it comes within 200 px of the viewport. The links (next/link
    // elements, server-rendered or an island's `$nnLink`, with their `prefetch` prop) are collected on nn-core after the
    // content changed; where each one is comes from its box's view (scroll offsets of inner scrollers included), at most
    // every 100 ms while the page's content changes or it scrolls, on the top screen only (iOS
    // NNScreenController.prefetchVisibleLinks). A page whose own content is still loading waits for it.

    private class Link(val href: String, val kind: NNPrefetch.Kind, val box: dev.nextnative.dom.NNBox)
    private var links: List<Link> = emptyList()
    private var linksChanged = true
    private var linkScanScheduled = false
    private var lastScan: IntArray? = null

    /** Main: reports the links in view to the navigator soon; `force` also when nothing moved (shown again, the
     *  prefetch cache was cleared). */
    fun scanLinks(force: Boolean = false) {
        if (force) lastScan = null
        if (linkScanScheduled || host == null || NNNavigator.top !== this || !NNPrefetch.linksOn(bundle)) return
        linkScanScheduled = true
        main.postDelayed({
            linkScanScheduled = false
            if (!linksChanged) return@postDelayed checkLinks()
            linksChanged = false
            NNCore.post {
                val found = collectLinks()
                main.post {
                    if (found == null) { linksChanged = true; return@post } // still loading: the next transaction scans
                    links = found
                    lastScan = null
                    checkLinks()
                }
            }
        }, 100)
    }

    /** Main: the scheduled scan, now: a viewport prefetch about to send its next request runs it first, so a link that
     *  left the viewport since cancels it (Next checks the task before each request; iOS scanLinksNow, which walks the
     *  live document): the links again from the document (nn-core) when the content changed since they were collected
     *  (a client component removed one), then where their views are. `done` (main) after it. */
    fun scanLinksNow(done: () -> Unit) {
        if (!linkScanScheduled) return done()
        if (!linksChanged) { lastScan = null; checkLinks(); return done() }
        linksChanged = false
        NNCore.post {
            val found = collectLinks()
            main.post {
                if (found == null) linksChanged = true else { links = found; lastScan = null; checkLinks() }
                done()
            }
        }
    }

    /** nn-core: the document's next/link links with a box (theirs, else the nearest ancestor's through inline / contents
     *  elements: inline links; not a link in a row a virtual list has not built, nor under display: none), or null while
     *  the page's own content is not complete or its client components have not mounted. iOS: NNDocument.linkFrames. */
    private fun collectLinks(): List<Link>? {
        if (isDetached || payload?.isComplete != true || dev.nextnative.js.NNIslands.mountsPending(this)) return null
        val out = ArrayList<Link>()
        document.eachLink { el, box -> // (next/form's form too: Next's Form prefetches its action's route)
            val href = if (el.tag == "a") el.href else el.props["action"]?.string
            val kind = NNPrefetch.Kind.of(el.props["prefetch"])
            if (href != null && box != null && kind != NNPrefetch.Kind.OFF && !EXTERNAL.containsMatchIn(href)) out.add(Link(href, kind, box))
        }
        return out
    }

    /** Main: the links whose views are within 200 px of the screen go to the navigator. */
    private fun checkLinks() {
        val h = host ?: return
        if (NNNavigator.top !== this || h.width <= 0) return
        val scan = intArrayOf(h.page.scrollY, links.size, h.width, h.height)
        if (lastScan?.contentEquals(scan) == true) return
        lastScan = scan
        val origin = IntArray(2)
        h.getLocationInWindow(origin)
        val at = IntArray(2)
        val margin = (200 * bundle.fonts.density).toInt()
        val inView = ArrayList<String>()
        for (l in links) {
            val v = l.box.view ?: continue
            if (!v.isAttachedToWindow || !v.isShown) continue
            v.getLocationInWindow(at)
            val x = at[0] - origin[0]
            val y = at[1] - origin[1]
            if (y + v.height < -margin || y > h.height + margin || x + v.width < -margin || x > h.width + margin) continue
            inView.add(l.href)
            NNNavigator.prefetch(this, l.href, l.kind, urgent = false, server = true, viewport = true)
        }
        NNNavigator.linksInView(this, inView)
    }

    /** Debug (`--ez NNDumpTree true`): writes nn-tree.json (every box: tag, classes, frame in CSS px in document
     *  coordinates, or viewport coordinates for fixed boxes, and its text; `screen`: where its view is in the window now,
     *  CSS px, when it is on screen; `toast`: a toast card's box) and nn-page.png (the page drawn whole) into the app's
     *  external files dir, for the frame and pixel comparisons with the web reference (android/tests) and for tools that
     *  touch what they read (`screen`: no guessing of the status bar, scroll offsets or `viewport-fit=cover`). */
    fun dump(context: android.content.Context, below: List<NNScreen> = emptyList()) {
        val dir = context.getExternalFilesDir(null) ?: context.filesDir
        val scrollPx = host?.page?.scrollY ?: 0 // main's (nn-core's copy lags a scroll anchoring's shift)
        NNCore.post {
            val out = org.json.JSONArray()
            val views = ArrayList<Pair<org.json.JSONObject, dev.nextnative.dom.NNBox>>()
            // the screens under a modal showing only its sheet (on screen under it), then this one's
            for (s in below) s.dumpBoxes(out, views)
            dumpBoxes(out, views)
            val json = org.json.JSONObject().put("contentHeight", document.contentHeight.toDouble()).put("boxes", out)
                .put("viewport", org.json.JSONArray().put(document.env.width).put(document.env.height)) // CSS px
                .put("scrollTop", scrollPx / bundle.fonts.density.toDouble()).put("rail", document.rail.shown)
                .put("insetTop", document.insetTop.toDouble()).put("density", bundle.fonts.density.toDouble())
                .put("safeArea", org.json.JSONArray(document.env.safeArea))
            main.post {
                // where each box's view is in the window (main owns the views), then the file
                val d = bundle.fonts.density
                val at = IntArray(2)
                val m = android.graphics.Matrix()
                val r = android.graphics.RectF()
                for ((j, box) in views) {
                    val v = box.view
                    if (v == null || !v.isAttachedToWindow || !v.isShown) continue
                    // the view's bounds through every transform up to the window (a toast behind the front one is
                    // scaled, a dialog's popup is moved by its CSS `translate(-50%, -50%)`)
                    toWindow(v, m)
                    r.set(0f, 0f, v.width.toFloat(), v.height.toFloat())
                    m.mapRect(r)
                    j.put("screen", org.json.JSONArray().put(r.left / d.toDouble()).put(r.top / d.toDouble())
                        .put(r.width() / d.toDouble()).put(r.height() / d.toDouble()))
                }
                host?.let { h -> h.document.getLocationInWindow(at); json.put("origin", org.json.JSONArray().put(at[0] / d.toDouble()).put(at[1] / d.toDouble())) }
                // where the toasts are: above every screen, or below a screen's sheets (NNToastLayer.restack)
                NNToastLayer.current?.let { json.put("toastLayer", if (it.parent is NNScreenView) "under-sheets" else "above") }
                val text = json.toString(1)
                Thread { java.io.File(dir, "nn-tree.json").writeText(text) }.start()
                val doc = (below.firstOrNull()?.host ?: host)?.document ?: return@post
                val w = doc.width
                val h = doc.height
                if (w <= 0 || h <= 0) return@post
                // a long page's whole document (the demo's /feed unfolded: 2076 × ~40 000 px) does not fit in memory: the
                // tree is written, the picture skipped (a debug hook must not end the app)
                val bmp = try { android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888) }
                    catch (e: OutOfMemoryError) { android.util.Log.i("next-native", "dump: nn-tree.json in $dir (page ${w}x$h too large for nn-page.png)"); return@post }
                val canvas = android.graphics.Canvas(bmp)
                canvas.drawColor(if (canvasColor != 0) canvasColor or (0xFF shl 24) else android.graphics.Color.WHITE)
                doc.draw(canvas)
                Thread {
                    java.io.File(dir, "nn-page.png").outputStream().use { bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
                    android.util.Log.i("next-native", "dump: nn-tree.json, nn-page.png (${w}x$h) in $dir")
                }.start()
            }
        }
    }

    /** `m` = where `v`'s coordinates are in its window: HWUI draws each view at translate(left − its parent's scroll,
     *  top − …) · animationMatrix · its transform properties (NNInput.hitChild inverts the same chain).
     *  View.transformMatrixToGlobal leaves out animationMatrix, which carries the boxes' CSS transforms. */
    internal fun toWindow(v: View, m: android.graphics.Matrix) {
        m.reset()
        var c: View = v
        while (true) {
            if (!c.matrix.isIdentity) m.postConcat(c.matrix)
            c.animationMatrix?.let { if (!it.isIdentity) m.postConcat(it) }
            val p = c.parent as? View
            m.postTranslate((c.left - (p?.scrollX ?: 0)).toFloat(), (c.top - (p?.scrollY ?: 0)).toFloat())
            c = p ?: break
        }
    }

    /** nn-core: every box of the document (page boxes in document order, fixed ones in viewport coordinates), then the
     *  sheets' content in presentation order, on screen where main shows them at rest (`sheet`: its key). */
    private fun dumpBoxes(out: org.json.JSONArray, views: ArrayList<Pair<org.json.JSONObject, dev.nextnative.dom.NNBox>>) {
        val roots = document.sheets.dumpRoots()
        val later = java.util.IdentityHashMap<dev.nextnative.dom.NNBox, ArrayList<org.json.JSONObject>>()
        for (r in roots) later[r.root] = ArrayList()
        val toasts = java.util.IdentityHashMap<dev.nextnative.dom.NNBox, String>()
        for ((id, root) in document.toasts.dumpCards()) toasts[root] = id
        fun put(box: dev.nextnative.dom.NNBox, tag: String, cls: String, depth: Int, text: String) {
            val (json, terminal) = boxJson(box, tag, cls, depth, text, roots)
            toasts[terminal]?.let { json.put("toast", it).put("fixed", true) }
            // what a touch acts on (links, buttons, form controls, click handlers): the tools' tap sweeps
            box.owner?.takeIf { !box.isAnonymous && pressable(it) }?.let { json.put("press", true) }
            views.add(json to box)
            later[terminal]?.add(json) ?: out.put(json)
        }
        fun walk(el: dev.nextnative.dom.NNElement, depth: Int) {
            val box = el.box
            if (box != null && !box.isReleased) put(box, el.tag, el.className, depth, el.textContent.trim().take(40))
            box?.items?.filter { it.isAnonymous }?.forEach { a -> put(a, "#anon", "", depth + 1, a.text?.string?.take(40) ?: "") }
            for (c in el.flowChildren) if (!c.isText) walk(c, depth + 1)
        }
        document.root?.let { walk(it, 0) }
        for (r in roots.sortedBy { it.order }) {
            // the sheet's content root where main shows it at rest (the panel's top: its handle is above the content)
            out.put(org.json.JSONObject().put("tag", "#sheet").put("cls", "").put("depth", 0).put("kind", "SHEET").put("x", r.x.toDouble())
                .put("y", r.y.toDouble()).put("w", r.root.layoutFrame[2].toDouble()).put("h", r.root.layoutFrame[3].toDouble())
                .put("fixed", true).put("text", "").put("opacity", 1.0).put("bg", "").put("sheet", r.key))
            for (j in later[r.root] ?: emptyList()) out.put(j)
        }
    }

    private fun pressable(e: NNElement): Boolean = (e.tag == "a" && e.href != null) || e.tag == "button" || e.tag == "summary" ||
        e.tag == "label" || e.tag == "input" || e.tag == "select" || e.tag == "textarea" || e.props["role"]?.string == "button" ||
        e.props["\$events"]?.array?.any { it.string == "onClick" } == true

    private fun boxJson(box: dev.nextnative.dom.NNBox, tag: String, cls: String, depth: Int, text: String,
                        sheets: List<dev.nextnative.dom.NNSheets.Placed>): Pair<org.json.JSONObject, dev.nextnative.dom.NNBox?> {
        var x = 0f
        var y = 0f
        var b: dev.nextnative.dom.NNBox? = box
        var fixed = false
        var terminal: dev.nextnative.dom.NNBox? = null
        var sheet: String? = null
        while (b != null) {
            x += b.layoutFrame[0]; y += b.layoutFrame[1]
            if (b === document.positioning.fixedRoot || b === document.positioning.topRoot) fixed = true
            if (b.stickyParent == null) {
                terminal = b
                sheets.firstOrNull { it.root === b }?.let { p -> x += p.x; y += p.y; fixed = true; sheet = p.key }
            }
            b = b.stickyParent
        }
        val json = org.json.JSONObject().put("tag", tag).put("cls", cls).put("depth", depth).put("kind", box.kind.name)
            .put("x", x.toDouble()).put("y", y.toDouble()).put("w", box.layoutFrame[2].toDouble()).put("h", box.layoutFrame[3].toDouble())
            .put("fixed", fixed).put("text", text).put("opacity", (box.style?.get(dev.nextnative.style.NNProp.opacity)?.number ?: 1.0) * box.inlineAlpha) // an atomic's with its inline ancestors' opacity
            .put("bg", box.style?.get(dev.nextnative.style.NNProp.backgroundColor)?.toString() ?: "")
        sheet?.let { json.put("sheet", it) }
        box.owner?.props?.get("data-slot")?.string?.let { json.put("slot", it) } // probes find elements by it
        box.text?.let { json.put("shown", it.string) } // a text box's laid-out string (`text` is the element's textContent: hidden spans too)
        return json to terminal
    }

    /** Window background = the CSS canvas color, so the bars' areas and the starting window match the page. */
    fun applyWindowBackground(window: android.view.Window) {
        if (canvasColor != 0) window.setBackgroundDrawable(ColorDrawable(canvasColor or (0xFF shl 24)))
    }
}

/** The screen's root view: the page's scroll view (its content is the document) with the fixed layer above it. */
/** The page scroll that centers a field drawn at [y0, y1] (px, as the page is scrolled to `scroll` now) between `top`
 *  and `bottom` (the status bar, the keyboard), within the page's scroll range [0, `range`] (Chrome's center-if-needed;
 *  NNScreenView.revealFocusedField decides the need). iOS: Forms/NNKeyboard.adjust (lockstep). */
fun centeredScroll(y0: Int, y1: Int, top: Int, bottom: Int, scroll: Int, range: Int): Int =
    (scroll + (y0 + y1) / 2 - (top + bottom) / 2).coerceIn(0, maxOf(0, range))

class NNScreenView(context: Context) : ViewGroup(context), dev.nextnative.render.NNBackdropParent, dev.nextnative.render.NNViewportParent {
    /** Turns the touches it sees into presses and clicks (set by NNScreen.attach). */
    var input: NNInput? = null
    /** The page's virtual accessibility tree (set by NNScreen.attach). */
    var accessibility: NNAccessibilityProvider? = null

    override fun getAccessibilityNodeProvider(): android.view.accessibility.AccessibilityNodeProvider? = accessibility ?: super.getAccessibilityNodeProvider()

    /** Real views over the page that read themselves (web islands' overlay pages; the toasts are virtual nodes). */
    internal fun accessibilityLayers(): List<View> = barSlot?.let { webOverlays + it } ?: webOverlays

    override fun drawChildForBackdrop(canvas: android.graphics.Canvas, child: View, drawingTime: Long) { drawChild(canvas, child, drawingTime) }

    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        // a new gesture: its scroller is picked once it moves (NNScrollLatch); NNInput gives it the touch's touch-action
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN) dev.nextnative.render.NNScrollLatch.reset()
        input?.observe(this, ev) // observes only: the scroll view, text fields… still get every event
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN) {
            inkDown?.recycle(); inkDown = null; inkClaimed = false
            inkTouch = inkTarget(ev)?.also { inkDown = android.view.MotionEvent.obtain(ev) }
        }
        // a down that NNInput took (a press, the document's touch) is this view's even when no view under it consumes it
        // (the page declines it while the user cannot pan it: a scroll lock, `body { overflow: hidden }`): Android sends a
        // view that returns false for ACTION_DOWN none of the gesture's other events, so the lift never came and no tap
        // clicked (Vela's menu, whose effect locks the page's scroll: vela-release-build)
        val ink = inkTouch ?: return super.dispatchTouchEvent(ev) ||
            ev.actionMasked == android.view.MotionEvent.ACTION_DOWN && input?.tracks == true
        val down = inkDown
        // past touch slop, a stream the WebView did not claim (requestDisallowInterceptTouchEvent: its own scroller, a
        // drag handler) is a pan of the page: the WebView gets a cancel and the scroll views the stream from its down,
        // as for a drag that starts inside an island (the page's ScrollView intercepts it there)
        if (ev.actionMasked == android.view.MotionEvent.ACTION_MOVE && down != null && !inkClaimed &&
            Math.hypot((ev.x - down.x).toDouble(), (ev.y - down.y).toDouble()) > touchSlop) {
            toInk(ink, ev, android.view.MotionEvent.ACTION_CANCEL)
            inkTouch = null; inkDown = null
            super.dispatchTouchEvent(down)
            down.recycle()
            return super.dispatchTouchEvent(ev)
        }
        val handled = toInk(ink, ev)
        if (ev.actionMasked == android.view.MotionEvent.ACTION_UP || ev.actionMasked == android.view.MotionEvent.ACTION_CANCEL) {
            inkTouch = null; inkDown?.recycle(); inkDown = null
        }
        return handled
    }

    private fun toInk(ink: Pair<View, FloatArray>, ev: android.view.MotionEvent, action: Int = ev.action): Boolean {
        val e = android.view.MotionEvent.obtain(ev)
        e.action = action
        e.offsetLocation(ink.second[0], ink.second[1])
        val handled = ink.first.dispatchTouchEvent(e)
        e.recycle()
        return handled
    }

    override fun requestDisallowInterceptTouchEvent(disallow: Boolean) {
        if (disallow && inkTouch != null) inkClaimed = true
        super.requestDisallowInterceptTouchEvent(disallow)
    }

    /** A touch stream that went down on a web island's ink outside its box (NNInput.hitTest: the island's WebView is
     *  larger than the box by it, a carousel's `-left-12` buttons): the WebView and the offset into its coordinates.
     *  The framework would not deliver it (it dispatches only within each parent's bounds, and the island's box is the
     *  WebView's parent), so it is handed to the WebView here, as iOS's hit test reaches it (SPEC corpus round 5);
     *  a pan the WebView does not claim goes back to the scroll views past touch slop (dispatchTouchEvent). */
    private var inkTouch: Pair<View, FloatArray>? = null
    private var inkDown: android.view.MotionEvent? = null // its down, replayed to the page when it becomes a pan
    private var inkClaimed = false

    private fun inkTarget(ev: android.view.MotionEvent): Pair<View, FloatArray>? {
        val hit = input?.hitTest(this, ev.x, ev.y) ?: return null
        val web = hit.view as? android.webkit.WebView ?: return null
        val island = web.parent as? View ?: return null
        val ix = hit.x + web.left // the point in the island view's coordinates: inside it, the framework delivers it
        val iy = hit.y + web.top
        if (ix >= 0 && iy >= 0 && ix < island.width && iy < island.height) return null
        return web to floatArrayOf(hit.x - ev.x, hit.y - ev.y)
    }

    /** A mouse's hover (NNInput.hover): `:hover` and pointer enter/leave, as Chrome with a mouse; a TalkBack user's
     *  finger exploring the page (NNAccessibilityProvider.hover). */
    override fun dispatchHoverEvent(ev: android.view.MotionEvent): Boolean {
        input?.hover(this, ev)
        if (barSlotTakes(ev.x, ev.y)) return super.dispatchHoverEvent(ev)
        if (accessibility?.hover(ev) == true) return true // explore by touch on a page's node
        return super.dispatchHoverEvent(ev)
    }

    // A vertical drag that starts on a scroller of the fixed layer scrolls the page when NNScrollLatch gives it the page:
    // a fixed horizontal scroller (a fixed tab strip), or a fixed vertical one at that edge with `overscroll-behavior:
    // auto` (Chrome chains a fixed box's scroller to the viewport), as on iOS (Render/NNPageScrollView). The fixed layer
    // is a sibling above the page, so the page's ScrollView never sees a stream a fixed scroller took (inside the page
    // its onInterceptTouchEvent takes such drags itself). Other fixed boxes already leave pans to the page: only scrollers
    // and controls take a touch stream there (presses are observed, NNInput). A strip keeps horizontal drags (once it
    // drags it asks its parents not to intercept); a fixed scroller that can scroll that way, or contains its overscroll,
    // keeps its drags; a sheet's content never hands the page a drag.
    private var handOff: android.view.MotionEvent? = null // the stream's down, replayed to the page when it hands a drag on
    private var handing = false
    private val touchSlop = android.view.ViewConfiguration.get(context).scaledTouchSlop

    override fun onInterceptTouchEvent(ev: android.view.MotionEvent): Boolean {
        when (ev.actionMasked) {
            android.view.MotionEvent.ACTION_DOWN -> {
                handOff?.recycle()
                handOff = android.view.MotionEvent.obtain(ev)
                handing = false
            }
            android.view.MotionEvent.ACTION_MOVE -> {
                val down = handOff ?: return false
                if (Math.abs(ev.y - down.y) <= Math.abs(ev.x - down.x) || !dev.nextnative.render.NNScrollLatch.innermostOutside(page)) return false
                if (dev.nextnative.render.NNScrollLatch.taker(true, ev) === page) {
                    handing = true
                    toPage(down)
                    dev.nextnative.render.NNScrollLatch.handTo(page) // the replayed down re-picked inside the page: the page's
                    toPage(ev)
                    return true // the fixed scroller gets a cancel; the rest of the stream comes to onTouchEvent
                }
            }
            android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> { handOff?.recycle(); handOff = null }
        }
        return false
    }

    override fun onTouchEvent(ev: android.view.MotionEvent): Boolean {
        if (!handing) return super.onTouchEvent(ev)
        toPage(ev)
        if (ev.actionMasked == android.view.MotionEvent.ACTION_UP || ev.actionMasked == android.view.MotionEvent.ACTION_CANCEL) {
            handing = false
            handOff?.recycle()
            handOff = null
        }
        return true
    }

    private fun toPage(ev: android.view.MotionEvent) {
        val e = android.view.MotionEvent.obtain(ev)
        e.offsetLocation(-page.left.toFloat(), -page.top.toFloat())
        page.dispatchTouchEvent(e)
        e.recycle()
    }

    /** The page: a framework ScrollView (OverScroller + EdgeEffect physics), padded by the system bars. */
    val page = NNPageScrollView(context).apply {
        isVerticalScrollBarEnabled = true
        clipToPadding = false
        isFillViewport = false
        overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS // a page that fits does not stretch (iOS updatePageBounce)
        // the document's root paints the canvas's background images past the content's end too (NNBox.geometry; CSS
        // Backgrounds 3 §2.11.2: a short page's body gradient covers the screen), as iOS's NNCanvasView
        clipChildren = false
    }
    /** The page's top padding (px): document y 0 is this far below the screen's top (the status bar; 0 with `cover`). */
    val insetTop: Int get() = inset[1]
    /** The page's left padding (px): document x 0 is this far right of the screen's left (a landscape cutout or nav bar). */
    val insetLeft: Int get() = inset[0]
    /** Called after a layout that changed the view's size (main): virtual lists learn the page's height. */
    var onLaidOut: (() -> Unit)? = null
    /** The document's content (sized to the laid-out content). */
    val document = NNGroup(context)
    /** `position: fixed` boxes, laid out against the viewport. */
    val fixed = NNGroup(context)
    /** The viewport's origin: the fixed layer's (fixed background layers: render/NNBoxView.drawFixedLayer). */
    override val viewport: View get() = fixed
    /** Native bottom sheets (dom/NNSheets, app/NNSheetLayer), over the whole window. */
    val sheets = NNSheetLayer(context)
    /** The toast layer while this screen's sheets stack above the toaster (app/NNToastLayer.restack): below them. */
    private val toasts: NNToastLayer? get() = (0 until childCount).firstNotNullOfOrNull { getChildAt(it) as? NNToastLayer }
    // A translated modal's visible scroller may lie entirely outside its layout
    // bounds. Use the same down point as NNInput, preserving raw coordinates for
    // the scroll latch. Keep screen interception and nested dispatch intact.
    private inner class OverlayLayer : NNGroup(this@NNScreenView.context) {
        private var moved: NNInput.Hit? = null
        override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
            val action = ev.actionMasked
            if (action == android.view.MotionEvent.ACTION_DOWN) {
                moved = input?.hit(this, ev.x, ev.y)?.takeIf { it.movedPort }
                moved?.let { it.portX -= ev.x; it.portY -= ev.y }
            }
            val hit = moved ?: return super.dispatchTouchEvent(ev)
            val port = hit.port ?: return super.dispatchTouchEvent(ev)
            if (action == android.view.MotionEvent.ACTION_UP || action == android.view.MotionEvent.ACTION_CANCEL) moved = null
            ev.offsetLocation(hit.portX, hit.portY)
            try { return port.dispatchTouchEvent(ev) }
            finally { ev.offsetLocation(-hit.portX, -hit.portY) }
        }
    }

    /** The top layer: fixed boxes inside sheets' content, above them (created when first needed). */
    var topFixed: NNGroup? = null
        private set
    /** The app's own code on the tab bar (app/NNTabBarSlot): its views while this screen shows the bar, over the page
     *  and under the fixed layer. */
    var barSlot: NNTabBarSlot? = null
        private set
    fun takeSlot(s: NNTabBarSlot?) {
        barSlot?.let { removeView(it) }
        barSlot = s
        if (s != null) { addView(s, indexOfChild(fixed)); (segmentSlide as? NNSegmentSlide)?.hold(s) }
    }
    /** A native view of the slot takes a touch at (`x`, `y`): nothing of the page under it is pressed (a fixed box over
     *  it, a dialog's backdrop, takes it first). */
    fun barSlotTakes(x: Float, y: Float): Boolean {
        if (barSlot?.takes(x, y) != true) return false
        var v: View? = input?.hitTest(this, x, y)?.view
        while (v != null && v !== this) { if (v === fixed || v === topFixed || v === sheets) return false; v = v.parent as? View }
        return true
    }
    /** The accessory's height (px): the page scrolls further by it, its end above the accessory. */
    private var accessoryRoom = 0
    fun setAccessoryRoom(px: Int) {
        if (px == accessoryRoom) return
        accessoryRoom = px
        applyPadding()
    }
    /** The bottom system bar (px). */
    val insetBottom: Int get() = insets[3]
    /** Portals draw above the screen. Ordinary ranked web controls share the native fixed root. */
    private val webOverlays = ArrayList<dev.nextnative.web.NNWebOverlayHost>()
    internal var fixedSourceOrder: Map<NNBox, Int>? = null
        set(value) {
            if (webOverlays.isNotEmpty() && field != value) (fixedBoxes as? dev.nextnative.render.NNGroup)?.orderChanged()
            field = value
        }
    /** A segment swap's slide (NNSegmentSlide) or a tab switch's (NNTabSwitch), right above the page (under the fixed
     *  layer) while it runs. */
    private var segmentSlide: View? = null
    fun showSegmentSlide(v: View) {
        segmentSlide?.let { removeView(it) }
        segmentSlide = v
        addView(v, indexOfChild(page) + 1)
    }
    fun hideSegmentSlide(v: View) {
        if (segmentSlide !== v) return
        segmentSlide = null
        removeView(v)
    }
    fun addWebOverlay(v: dev.nextnative.web.NNWebOverlayHost) {
        webOverlays.add(v)
        val root = if (v.fixedZ != null) fixedBoxes else null
        if (root == null) { v.translationY = -visualPan.toFloat(); addView(v) }
        else { root.addView(v); requestLayout() }
    }
    fun removeWebOverlay(v: dev.nextnative.web.NNWebOverlayHost) { webOverlays.remove(v); (v.parent as? ViewGroup)?.removeView(v); v.translationY = 0f }
    /** A finger at (`x`, `y`) (px in this view) would touch a web island's page in its overlay layer (the agent's
     *  `tap {x, y}` then taps through the window, as for an in-flow island). */
    fun webOverlayTakes(x: Float, y: Float): Boolean = webOverlays.any {
        val lx = x - it.left - it.translationX
        val ly = y - it.top - it.translationY
        it.parent === this && it.isShown && lx >= 0 && ly >= 0 && lx < it.width && ly < it.height && it.takes(lx, ly)
    }
    private var insets = IntArray(4) // left, top, right, bottom
    /** `viewportFit: 'cover'`: the page and its fixed layer fill the window; its CSS keeps clear of the bars with env(). */
    var cover = false
        set(value) {
            if (field == value) return
            field = value
            applyPadding()
            updateStrip()
            requestLayout()
        }
    /** The route's `theme-color` (light, dark; 0: none; NNScreen.theme): Chrome for Android's status bar in that color,
     *  drawn here as a strip behind the status bar, above the page, which scrolls under it (SPEC §10.5; as iOS's
     *  statusStrip). Not with `cover`: the page draws there itself. The status bar's icons follow the top screen's strip
     *  (NNNavigator.applyBarAppearance). */
    var theme = IntArray(2)
        set(value) {
            field = value
            updateStrip()
        }
    private val strip = View(context).apply { visibility = View.GONE; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
    /** `--native-scroll-edge` (app/NNScrollEdge; iOS's NNScreenController.updateScrollEdge): over the status bar once
     *  content scrolled under it, not while a sticky top bar extends its background there (the page's bar is the bar:
     *  `stickyBleeds`) nor under a `theme-color` strip (already opaque). */
    private val edge = NNScrollEdge(context)
    private var stickyBleeds = false
    /** The page's `--native-scroll-edge` and colour (opaque ARGB; 0: the scheme's white / black), from its transaction. */
    fun setScrollEdge(value: String?, color: Int) {
        val c = if (color != 0) color or (0xFF shl 24) else if (effectiveDark) android.graphics.Color.BLACK else android.graphics.Color.WHITE
        val h = edge.heightFor(insets[1])
        if (edge.set(value, c) && edge.heightFor(insets[1]) != h) requestLayout()
        updateScrollEdge()
    }
    /** Main, on scroll: the edge fades in over the status bar's height of content scrolled under it. */
    fun updateScrollEdge() {
        val on = edge.mode != 0 && insets[1] > 0 && strip.visibility == View.GONE && !stickyBleeds && page.scrollY > 0
        val a = if (on) minOf(1f, page.scrollY / insets[1].toFloat()) else 0f
        if (edge.alpha != a) edge.alpha = a
        val v = if (on) View.VISIBLE else View.GONE
        if (edge.visibility != v) { edge.visibility = v; requestLayout() }
    }
    /** `<html>`'s computed `color-scheme` (`dark`/`light` overrides the OS scheme for `theme-color` and system bars). */
    var rootColorScheme: String? = null
        set(value) {
            if (field == value) return
            field = value
            updateStrip()
        }
    /** The strip's color while it shows (opaque ARGB), else 0. */
    val stripColor: Int get() = if (strip.visibility == View.VISIBLE) theme[if (effectiveDark) 1 else 0] else 0
    val effectiveDark: Boolean get() = dev.nextnative.style.NNThemeColor.effectiveDark(rootColorScheme, dark)
    private val dark: Boolean get() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES

    private fun updateStrip() {
        val color = if (cover) 0 else theme[if (effectiveDark) 1 else 0]
        val shown = color != 0 && insets[1] > 0
        if (shown) strip.setBackgroundColor(color)
        val v = if (shown) View.VISIBLE else View.GONE
        if (strip.visibility != v) { strip.visibility = v; requestLayout() }
        updateScrollEdge()
        if (NNNavigator.topView === this) NNNavigator.applyBarAppearance()
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration?) {
        super.onConfigurationChanged(newConfig)
        updateStrip() // the scheme's theme color
    }

    /** The bars around the viewport: none with `cover`; none on the left beside a navigation rail (the view starts
     *  right of the rail, which is right of the left bar). */
    private val inset: IntArray get() = if (cover) noInsets else if (rail > 0) railInsets else insets
    private val noInsets = IntArray(4)
    private var railInsets = IntArray(4)
    /** The navigation rail's width (px) when this screen shows one (dom/NNTabRail): the view is laid out right of it
     *  and of the left bar, in its parent (a FrameLayout: its left margin). */
    var rail = 0
        private set

    fun setRail(px: Int) {
        if (px == rail) return
        rail = px
        applyRail()
    }

    private fun applyRail() {
        railInsets = intArrayOf(0, insets[1], insets[2], insets[3])
        (layoutParams as? MarginLayoutParams)?.let { lp ->
            val m = if (rail > 0) insets[0] + rail else 0
            if (lp.leftMargin != m) { lp.leftMargin = m; layoutParams = lp }
        }
        sheets.setInsets(if (rail > 0) 0 else insets[0], insets[1], insets[2], insets[3])
        applyPadding()
        requestLayout()
    }
    private var root: View? = null
    private var fixedRoot: View? = null
    /** The fixed root's view: its children are the fixed boxes (and the sticky boxes raised over them). */
    internal val fixedBoxes: android.view.ViewGroup? get() = fixedRoot as? android.view.ViewGroup

    init {
        // a focused field's cursor scrolls the page only with the keyboard up while a resize settles (scroll anchoring)
        page.isStuck = { inStuck(it) }
        page.allowsChildRectangle = { keyboard > 0 || !NNResize.settling }
        page.addView(document, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
        page.snapSource = { (0 until document.childCount).firstNotNullOfOrNull { i -> (document.getChildAt(i) as? dev.nextnative.render.NNBoxView)?.takeIf { it.paint.snap != null } } }
        addView(page)
        addView(strip)
        addView(edge)
        addView(fixed)
        addView(sheets)
        clipChildren = false
        // takes focus when a text field gives it up (the keyboard closes instead of focus jumping to another field)
        isFocusable = true
        isFocusableInTouchMode = true
        // no 12 % focus overlay over the whole page when it holds focus outside touch mode (a hardware Enter key)
        defaultFocusHighlightEnabled = false
    }

    fun setInsets(left: Int, top: Int, right: Int, bottom: Int) {
        if (insets[0] == left && insets[1] == top && insets[2] == right && insets[3] == bottom) return
        insets = intArrayOf(left, top, right, bottom)
        applyRail() // the bars, beside a rail or not
        updateStrip()
    }

    private fun applyPadding() {
        val i = inset
        val top = page.paddingTop
        if (padAtEnd) return // (a closing IME's pan: NNScreenView.panAnimationEnd takes the padding off)
        page.setPadding(i[0], i[1], i[2], maxOf(i[3] + accessoryRoom, keyboard))
        updateBands()
        // document y 0 moved on the screen (`cover` adopted by a screen already shown, the bars changed) without a
        // scroll or a resize: nn-core's visible rect is relative to it (NNScreen.reportVisible), else
        // getBoundingClientRect stays off by the status bar until the page scrolls
        if (top != i[1]) onLaidOut?.invoke()
    }

    private var keyboard = 0
    /** The running keyboard animation's motion (resizes-content; NNNavigator), else null. Its end (the resized layout
     *  in place) shows the focused field when the keyboard came up (revealAfterMotion). */
    var keyboardMotion: dev.nextnative.render.NNKeyboardMotion? = null
        set(v) {
            field = v
            if (v == null && revealAfterMotion) { revealAfterMotion = false; post { revealFocusedField() } }
        }
    private var revealAfterMotion = false

    /** `interactive-widget=resizes-content` (NNScreen.resizesContent): the keyboard ends the layout viewport, so nothing
     *  pans and the focused field is where the new layout puts it; the page keeps its end (NNKeyboardMotion). */
    var resizesContent = false

    /** The keyboard covers `px` at the bottom: the page can scroll its content above it; the focused field is shown. */
    fun setKeyboardInset(px: Int) {
        if (px == keyboard) return
        val motion = keyboardMotion
        val range0 = page.getChildAt(0)?.let { maxOf(0, it.height - (page.height - page.paddingTop - maxOf(inset[3], keyboard))) } ?: 0
        val atEnd = resizesContent && range0 > 0 && page.scrollY >= range0 - 1
        val from = page.scrollY
        val wasCovered = maxOf(0, keyboard - inset[3])
        keyboard = px
        sheets.setKeyboard(px)
        if (panAnimating && !resizesContent && px == 0) padAtEnd = true // (a closing IME's pan keeps the padding: panWithIme)
        applyPadding()
        if (resizesContent) {
            panVisual(0)
            if (atEnd) { // the page showed its end: it stays there, moving with the keyboard
                val to = page.getChildAt(0)?.let { maxOf(0, it.height - (page.height - page.paddingTop - page.paddingBottom)) } ?: from
                if (motion != null) motion.scroll(page, from, to) else page.scrollTo(0, to)
            }
            // a focused field the keyboard now covers is scrolled into view once the resized layout is in place (the
            // motion's end), as Chrome scrolls it after its resize; one in the page's end or the fixed layer stays put
            revealAfterMotion = px > 0 && motion != null
            if (px > 0 && motion == null) post { revealFocusedField() }
            return
        }
        if (panAnimating) { panWithIme(px, wasCovered); return }
        if (px > 0) post { revealFocusedField() } else panVisual(0)
    }

    /** What the keyboard takes off the layout viewport as drawn now (px): with resizes-content, moving with the IME. */
    private val keyboardCut: Int get() = if (!resizesContent) 0 else keyboardMotion?.cut?.takeIf { it >= 0 } ?: maxOf(0, keyboard - inset[3])

    /** `v` is in a box of the page stuck away from its place (`bottomOnly`: at the viewport's bottom, a sticky composer):
     *  it stays there however far the page scrolls, so scrolling to its place in the flow shows nothing. iOS:
     *  NNKeyboard.panningScreen. */
    internal fun inStuck(v: View, bottomOnly: Boolean = false): Boolean {
        var cur: View? = v
        while (cur != null && cur !== page) {
            val shift = ((cur as? dev.nextnative.render.NNBoxView)?.tag as? dev.nextnative.dom.NNBox)?.let { b -> b.stickyShift?.takeIf { b.style?.get(dev.nextnative.style.NNProp.position)?.keyword == "sticky" } }
            if (shift != null && (if (bottomOnly) shift[1] < 0 else shift[1] != 0f)) return true
            if (cur is ScrollView) return false // (stuck to an inner scroller)
            cur = cur.parent as? View
        }
        return false
    }

    /** The focused field into view: its scrollers scroll it above the keyboard (requestRectangleOnScreen), and one in the
     *  page that was not entirely between the status bar and the keyboard is centered there by the page's scroll, which
     *  the keyboard's padding lets go on up to what the keyboard covers (Chrome's ScrollFocusedEditableNodeIntoView,
     *  center if needed: a chat composer in an `h-svh` page shows whole above the keyboard, its model picker and send
     *  button included; the smallest scroll showed only the textarea, chatbot-template-compat); a field in the fixed or
     *  top layer pans the visual viewport (revealFocused). iOS: Forms/NNKeyboard.adjust (lockstep). */
    private fun revealFocusedField(immediate: Boolean = false) {
        val focused = findFocus() ?: return
        if (keyboard == 0) return
        val top = inset[1]
        val bottom = height - maxOf(inset[3], keyboard)
        val stuck = inStuck(focused, bottomOnly = true)
        val inPage = !stuck && generateSequence(focused.parent) { it.parent }.any { it === page }
        val needs = inPage && drawnSpan(focused).let { it != null && (it.first < top || it.second > bottom) }
        if (!stuck) focused.requestRectangleOnScreen(android.graphics.Rect(0, 0, focused.width, focused.height), immediate)
        if (needs) drawnSpan(focused)?.let { (y0, y1) ->
            val range = page.getChildAt(0)?.let { maxOf(0, it.height - (page.height - page.paddingTop - page.paddingBottom)) } ?: 0
            val to = centeredScroll(y0, y1, top, bottom, page.scrollY, range)
            if (to != page.scrollY) { if (immediate) page.scrollTo(0, to) else page.smoothScrollTo(0, to) }
        }
        revealFocused()
    }

    // MARK: pan mode with the IME's animation (no resizes-content, API 30+; NNNavigator.keyboardAnimation*)

    /** An IME animation runs over this page in pan mode: the reveal (the page's scroll, the visual pan) moves with its
     *  progress instead of at once at the insets (MAIN: a smooth scroll of its own, up to ~300 px ahead of an opening
     *  IME; the page back down at the start of a close, the composer behind the closing IME), as iOS scrolls and pans
     *  inside the keyboard's animation block (Forms/NNKeyboard). Chrome pans in one step after the IME. */
    var panAnimating = false
        private set
    /** The move with the IME: the unshifted scroll and pan (the keyboard down), the shift of each with the keyboard
     *  up, and what the keyboard covers up (px of the viewport). */
    private var panMove: IntArray? = null
    private var padAtEnd = false

    fun panAnimationBegin() { panAnimating = true }

    private fun panWithIme(px: Int, wasCovered: Int) {
        val scroll0 = page.scrollY
        val pan0 = visualPan
        if (px > 0) { // where the reveal puts the page and the pan, then back: the IME's progress takes them there
            revealFocusedField(immediate = true)
            panMove = intArrayOf(scroll0, pan0, page.scrollY - scroll0, visualPan - pan0, maxOf(0, px - inset[3]))
            page.scrollTo(0, scroll0)
            panVisual(pan0)
        } else { // back to where the scroll can be without the keyboard's padding, which stays until the end
            val range = page.getChildAt(0)?.let { maxOf(0, it.height - (page.height - page.paddingTop - inset[3])) } ?: 0
            val base = minOf(scroll0, range)
            panMove = intArrayOf(base, 0, scroll0 - base, pan0, wasCovered)
        }
    }

    /** A layout was mounted during the IME's move (its frames not yet back where the IME is): a field that moves above
     *  the keyboard with it (rides) needs none of the planned pan. */
    internal fun panLaidOut() {
        val m = panMove ?: return
        val f = findFocus() ?: return
        if (keyboard <= 0 || m[3] == 0 || !rides(f)) return
        val (y0, y1) = drawnSpan(f) ?: return
        if (y0 + visualPan < inset[1] || y1 + visualPan > height - maxOf(inset[3], keyboard)) return
        m[3] = -m[1]
        placed = placeInLayer(f)
    }

    /** A box around `v` reads what the keyboard changes (NNComputedStyle.readsKeyboard). iOS: NNKeyboard.rides. */
    private fun rides(v: View): Boolean =
        generateSequence(v) { it.parent as? View }.takeWhile { it !== this }.any { ((it as? dev.nextnative.render.NNBoxView)?.tag as? dev.nextnative.dom.NNBox)?.style?.readsKeyboard == true }

    /** The IME is at `f` (0…1) of its move: the page's scroll and pan follow it, each shifting only by what the IME
     *  covers beyond the room the field had below it (the field stays until the keyboard reaches it, then rides it). */
    fun panProgress(f: Float) {
        val m = panMove ?: return
        val g = f.coerceIn(0f, 1f)
        val covered = m[4] * (if (keyboard > 0) g else 1f - g) // (opening: 0 → up; closing: up → 0)
        fun shift(total: Int): Int = if (total <= 0) Math.round(total * (if (keyboard > 0) g else 1f - g)) else
            Math.round((covered - (m[4] - total)).coerceIn(0f, total.toFloat()))
        val y = m[0] + shift(m[2])
        if (y != page.scrollY) {
            page.scrollTo(0, y)
            // View.scrollTo redraws by postInvalidateOnAnimation: from the insets animation's callback (after the frame's
            // animation callbacks) that is the NEXT frame, so the page was drawn one frame behind the IME (the composer
            // under the keyboard's first frame, chat-keyboard-polish skeptic: 6 of 8 opens); this frame instead
            page.invalidate()
        }
        panVisual(m[1] + shift(m[3]))
    }

    fun panAnimationEnd() {
        if (!panAnimating) return
        panProgress(1f)
        panAnimating = false
        panMove = null
        if (padAtEnd) { padAtEnd = false; applyPadding() }
        laidOut() // (where the field's layer is now: the move's pan was planned at its start)
    }

    /** How far the visual viewport is panned down the layout viewport (px; CSS's `visualViewport.offsetTop`): with the
     *  keyboard up, a focused field in the fixed layer or the top layer (a CSS-drawn dialog, a drawer, a fixed composer:
     *  no scroller of the page moves it) is shown as Chrome shows it, by panning the visual viewport, so the page, its
     *  fixed boxes and the top layer move up together, at most until the layout viewport's bottom meets the keyboard
     *  (Chrome for Android, `interactive-widget=resizes-visual`: the layout viewport keeps its size). Element rects stay
     *  the layout viewport's (getBoundingClientRect), as on the web. 0 once the keyboard is gone. SPEC §10.5. */
    var visualPan = 0
        private set
    /** The pan changed (NNScreen: islands' visualViewport). */
    var onVisualPan: ((Int) -> Unit)? = null

    private fun panVisual(px: Int) {
        if (px == visualPan) return
        visualPan = px
        for (v in listOfNotNull(page, fixed, topFixed) + webOverlays.filter { it.parent === this }) v.translationY = -px.toFloat() // (web islands' overlay pages: their in-flow part is at its box in the page)
        onVisualPan?.invoke(px)
    }

    /** A transaction was mounted: a focused field in the fixed or top layer is shown again where its layer is now (a
     *  sheet focused on mount below the screen, then sliding up), as the browsers reveal it after their layout. */
    fun laidOut() {
        if (keyboard <= 0 || !visualPanField || panAnimating) return // (the IME's move: at its end)
        // only when its layer moved it: a scroll inside the layer (an onScroll render mounts too), as the browsers' inner
        // scrolls, leaves the visual viewport where it is. iOS: NNKeyboard.laidOut (lockstep)
        val f = findFocus() ?: return
        if (placeInLayer(f) != placed) revealFocused()
    }
    /** The last revealFocused was for a field in the fixed or top layer. */
    private var visualPanField = false
    /** Where that field sat in its layer then (placeInLayer). */
    private var placed: Int? = null
    /** `v`'s drawn top with every ancestor's scroll and the visual pan added back: only its layer's layout and transforms
     *  move it. */
    private fun placeInLayer(v: View): Int? {
        var y = (drawnSpan(v) ?: return null).first + visualPan
        var p = v.parent
        while (p is View && p !== this) { y += p.scrollY; p = p.parent }
        return y
    }

    /** Chrome's rule (ScrollFocusedEditableNodeIntoView: center if needed): a focused field outside the page's scroller
     *  that is not entirely in the visual viewport (between the top bar and the keyboard) is centered in it, the pan
     *  clamped to what the keyboard covers of the layout viewport; one already in it keeps the pan. Its span is where
     *  its layer is now (a running transition's end: the boxes' style transforms), checked again after a mount that
     *  moved it in its layer (laidOut), so a layer that moves after the focus leaves no pan it does not need; a field no
     *  pan can bring above the keyboard (below the screen) is no reason to pan. iOS: Forms/NNKeyboard.reveal (lockstep). */
    private fun revealFocused() {
        val max = maxOf(0, keyboard - inset[3])
        val f = findFocus()
        val layer = listOfNotNull(fixed, topFixed).firstOrNull { l -> f != null && f !== l && generateSequence(f.parent) { it.parent }.any { it === l } } ?: page.takeIf { f != null && inStuck(f, bottomOnly = true) }
        if (resizesContent) { panVisual(0); return } // (the layout viewport ends at the keyboard: iOS NNKeyboard.reveal)
        visualPanField = layer != null
        if (f == null || layer == null || max == 0) { if (visualPan > max) panVisual(max); return }
        placed = placeInLayer(f)
        // where it is drawn (its boxes' CSS transforms included: a dialog's translate(-50%, -50%)), before the pan
        val ys = drawnSpan(f) ?: return
        val y0 = ys.first + visualPan
        val y1 = ys.second + visualPan
        val top = inset[1]
        val bottom = height - maxOf(inset[3], keyboard)
        // a box that already moved for the keyboard (`bottom: env(keyboard-inset-height)`) sits where its CSS puts it
        if (y0 >= top && y1 <= bottom && rides(f)) { panVisual(0); return }
        if (y0 - visualPan >= top && y1 - visualPan <= bottom) { if (visualPan > max) panVisual(max); return }
        if (y0 - max >= bottom) return // (below the screen: a layer still to come in)
        panVisual(((y0 + y1) / 2 - (top + bottom) / 2).coerceIn(0, max))
    }

    /** The top and bottom of `v` as drawn in this view (px): each ancestor's offset, scroll and transforms, as HWUI draws
     *  a child (translate(left, top) · animationMatrix · its transform properties), a box's transform its style's (a
     *  running transition's end, as iOS's model layers); null when it is not inside this view. getLocationInWindow
     *  leaves the animation matrix (the boxes' CSS transforms) out. */
    private fun drawnSpan(v: View): Pair<Int, Int>? {
        val pts = floatArrayOf(0f, 0f, 0f, v.height.toFloat())
        var cur = v
        while (cur !== this) {
            if (!cur.matrix.isIdentity) cur.matrix.mapPoints(pts)
            (if (cur is dev.nextnative.render.NNBoxView) cur.baseMatrix else cur.animationMatrix)?.let { if (!it.isIdentity) it.mapPoints(pts) }
            val parent = cur.parent as? View ?: return null
            for (i in pts.indices step 2) { pts[i] += cur.left - parent.scrollX; pts[i + 1] += cur.top - parent.scrollY }
            cur = parent
        }
        return minOf(pts[1], pts[3]).toInt() to maxOf(pts[1], pts[3]).toInt()
    }

    private val focusWatch = android.view.ViewTreeObserver.OnGlobalFocusChangeListener { _, _ -> if (keyboard > 0) post { revealFocused() } }

    /** The page came in sight or went out of it (another tab, a push over it, the app left; set by NNScreen.attach). */
    var onVisible: ((Boolean) -> Unit)? = null

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        onVisible?.invoke(isVisible)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnGlobalFocusChangeListener(focusWatch)
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnGlobalFocusChangeListener(focusWatch)
        super.onDetachedFromWindow()
    }

    private var topRoot: View? = null

    private var bands: dev.nextnative.dom.NNPageBands? = null
    private var restsBelow = false
    private var pageHeight = 0

    /** The scroll range's content height: the viewport's when the page only goes on into the navigation bar's band with
     *  nothing to read or tap there (NNPageBands.restsBelow; iOS NNPageBand.fits). */
    private fun scrolledHeight(screen: Int): Int {
        val viewport = screen - insets[1] - insets[3]
        return if (restsBelow && !cover && screen > 0 && pageHeight > viewport && pageHeight - viewport <= insets[3]) viewport else pageHeight
    }

    /** The status bar's and the navigation bar's bands in the page's edge, on the root box's view (NNBandPainter). */
    private fun updateBands() {
        val r = root as? NNBoxView ?: return
        val b = bands?.takeIf { !cover && (insets[1] > 0 || insets[3] > 0) }
            ?.let { dev.nextnative.render.NNBandPainter(it, insets[1], insets[3], pageHeight) }
        if (b == null && r.bands == null || b != null && b.same(r.bands)) return
        r.bands = b
    }

    fun setTree(root: NNBoxView?, fixedRoot: NNBoxView, topRoot: NNBoxView?, contentWidth: Int, pageHeight: Int,
                bands: dev.nextnative.dom.NNPageBands? = null, restsBelow: Boolean = false) {
        this.pageHeight = pageHeight
        this.bands = bands
        this.restsBelow = restsBelow
        if (topRoot != null && this.topRoot !== topRoot) {
            val layer = topFixed ?: OverlayLayer().also { topFixed = it; it.translationY = -visualPan.toFloat(); addView(it) }
            this.topRoot?.let { layer.removeView(it) }
            (topRoot.parent as? ViewGroup)?.removeView(topRoot)
            layer.addView(topRoot)
            this.topRoot = topRoot
        }
        if (this.root !== root) {
            this.root?.let { document.removeView(it) }
            if (root != null) { (root.parent as? ViewGroup)?.removeView(root); document.addView(root) }
            this.root = root
        }
        if (this.fixedRoot !== fixedRoot) {
            this.fixedRoot?.let { fixed.removeView(it) }
            (fixedRoot.parent as? ViewGroup)?.removeView(fixedRoot)
            fixed.addView(fixedRoot)
            this.fixedRoot = fixedRoot
        }
        updateBands()
        resizeDocument(contentWidth, scrolledHeight(height))
        // A sibling changed size: the island can move without resizing or scrolling.
        for (i in webOverlays.lastIndex downTo 0) webOverlays[i].placed()
    }

    private fun resizeDocument(contentWidth: Int, contentHeight: Int) {
        if (document.extentW != contentWidth || document.extentH != contentHeight) {
            document.extentW = contentWidth
            document.extentH = contentHeight
            document.forceLayout() // NNGroup.requestLayout does nothing: the ScrollView must measure it again
            page.requestLayout()
            // the new height now, as the ScrollView will lay it out: a scroll in the same transaction (anchoring) is not
            // clamped to the old content height (measured too, or the ScrollView's next measure keeps the old size)
            if (document.isLaidOut) {
                document.measure(MeasureSpec.makeMeasureSpec(contentWidth, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
                document.layout(document.left, document.top, document.left + contentWidth, document.top + contentHeight)
            }
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        barSlot?.let { it.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY)); NNTabBarHost.measured() }
        if (restsBelow) scrolledHeight(h).let { if (document.extentH != it) { document.extentH = it; document.forceLayout() } } // (the bars' height changed)
        page.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        if (strip.visibility != View.GONE) strip.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(insets[1], MeasureSpec.EXACTLY))
        if (edge.visibility != View.GONE) edge.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(edge.heightFor(insets[1]), MeasureSpec.EXACTLY))
        val i = inset
        fixed.extentW = max(0, w - i[0] - i[2])
        fixed.extentH = max(0, h - i[1] - i[3])
        fixed.measure(MeasureSpec.makeMeasureSpec(fixed.extentW, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(fixed.extentH, MeasureSpec.EXACTLY))
        topFixed?.let { t ->
            t.extentW = fixed.extentW; t.extentH = fixed.extentH
            t.measure(MeasureSpec.makeMeasureSpec(t.extentW, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(t.extentH, MeasureSpec.EXACTLY))
        }
        sheets.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        segmentSlide?.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        toasts?.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        for (v in webOverlays) {
            val portal = v.parent === this
            v.measure(MeasureSpec.makeMeasureSpec(if (portal) w else fixed.extentW, MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(if (portal) h else fixed.extentH, MeasureSpec.EXACTLY))
        }
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        page.layout(0, 0, r - l, b - t)
        segmentSlide?.layout(0, 0, r - l, b - t)
        if (strip.visibility != View.GONE) strip.layout(0, 0, r - l, insets[1])
        if (edge.visibility != View.GONE) { edge.statusBar = insets[1]; edge.layout(0, 0, r - l, edge.heightFor(insets[1])) }
        val i = inset
        fixed.layout(i[0], i[1], r - l - i[2], b - t - i[3])
        clipFixedLayer()
        topFixed?.layout(i[0], i[1], r - l - i[2], b - t - i[3])
        sheets.layout(0, 0, r - l, b - t)
        toasts?.layout(0, 0, r - l, b - t)
        barSlot?.layout(0, 0, r - l, b - t)
        for (v in webOverlays) {
            if (v.parent === this) v.layout(0, 0, r - l, b - t)
            else v.layout(0, 0, fixed.width, fixed.height)
        }
        if (changed) onLaidOut?.invoke()
    }

    /** A sticky box raised into the fixed layer (dom/NNPositioning.raise): its background may extend into the status
     *  bar's band (stickyBleeds), so the layer does not clip its top. */
    private var fixedRaises = false

    /** The fixed layer clips at the viewport's top and sides, as a browser's viewport: a header hidden above it
     *  (Racketshop's `top: -120px` while its intro plays, a `translateY(-100%)` one) stays out of the status bar's band
     *  (racketshop-iphone-followups, C-199); below, at the screen's bottom (a bottom bar's bleed under the navigation
     *  bar). Not while a raised sticky box is in it. iOS: NNPositioning.clipFixedLayer. */
    private fun clipFixedLayer() {
        val want = if (fixedRaises || fixed.width == 0) null else android.graphics.Rect(0, 0, fixed.width, height - inset[1])
        if (want != fixed.clipBounds) fixed.clipBounds = want
    }

    /** Shifts sticky boxes for the visible part of the page (CSS px specs → px), keeping each inside its parent. */
    fun updateSticky(t: NNMountTransaction?) {
        dev.nextnative.render.NNFixedBackgrounds.shift() // fixed background layers stay with the viewport
        val specs = t?.sticky.orEmpty()
        val bleeds = stickyBleeds
        stickyBleeds = false
        val raises = specs.any { it.raised && it.sheetRoot == null }
        if (raises != fixedRaises) { fixedRaises = raises; clipFixedLayer() }
        if (specs.isNotEmpty()) placeSticky(specs)
        if (bleeds != stickyBleeds || edge.mode != 0) updateScrollEdge()
    }

    private fun placeSticky(specs: List<dev.nextnative.dom.NNStickySpec>) {
        val density = resources.displayMetrics.density
        val viewTop = page.scrollY.toFloat() // viewport top in document coordinates (the page's padding is the bars)
        val viewBottom = viewTop + (page.height - inset[1] - inset[3]) - keyboardCut // (resizes-content: the viewport ends at the keyboard)
        for (spec in specs) {
            val v = spec.box.view ?: continue
            if (spec.sheetRoot != null) { // raised out of a full-screen route: the route's view is the window's, this layer inset
                v.translationX = -inset[0].toFloat()
                v.translationY = -inset[1].toFloat() - ((spec.sheetRoot.view?.parent as? View)?.scrollY ?: 0)
                continue
            }
            // raised (dom/NNPositioning.raise): in the fixed layer, its frame offset by its parent's page origin
            val raised = spec.raised
            val container = if (raised) null else v.parent as? View ?: continue
            // the container's top in its scrollport's content: the nearest overflow box's scroll view (a table's sticky
            // header in an overflow-auto box) or `overflow: hidden` box's clip (a scroll container the user does not
            // scroll: CSS Position 3 §3.4, as iOS), else the page's document
            var x = if (raised) spec.parentX.toFloat() else 0f
            var y = if (raised) spec.parentY.toFloat() else 0f
            var c: View? = container
            var port: ViewGroup? = null
            var layer: View? = null // a fixed layer with no scroller between: the viewport (its bounds), as on the web
            while (c != null && c !== document) {
                x += c.left
                y += c.top
                val p = c.parent as? View
                if ((p is ScrollView && p !== page) || p is android.widget.HorizontalScrollView || (p is dev.nextnative.render.NNClipView && p.owner.paint.clipPort)) { port = p as ViewGroup; break }
                if (p === fixed || p != null && p === topFixed) { layer = p; break }
                c = p
            }
            if (!raised && port == null && layer == null && c !== document) continue
            // a box that scrolls both axes: its horizontal scroll view is in its vertical one, which scrolls y
            val portY = (port as? android.widget.HorizontalScrollView)?.parent as? ScrollView ?: port
            val portTop = portY?.scrollY?.toFloat() ?: if (layer != null) 0f else viewTop
            val portBottom = if (portY != null) portTop + portY.height else if (layer != null) viewBottom - viewTop else viewBottom
            val top = portTop - y
            val bottom = portBottom - y
            val portLeft = port?.scrollX?.toFloat() ?: 0f
            val left = portLeft - x
            val right = portLeft + (port?.width ?: (page.width - inset[0] - inset[2])) - x
            val frameTop = v.top.toFloat() - (if (raised) spec.parentY else 0)
            val frameBottom = v.bottom.toFloat() - (if (raised) spec.parentY else 0)
            val frameLeft = v.left.toFloat() - (if (raised) spec.parentX else 0)
            val frameRight = v.right.toFloat() - (if (raised) spec.parentX else 0)
            val containerHeight = container?.height ?: spec.parentHeight
            val containerWidth = container?.width ?: spec.parentWidth
            val limitBottom = containerHeight - spec.limitBottomInset * density
            val limitTop = spec.limitTop * density
            val ti = spec.top
            val dy = dev.nextnative.dom.NNPositioning.stickyShift(frameTop, frameBottom, top, bottom, ti?.times(density), spec.bottom?.times(density), limitTop, limitBottom)
            // in the fixed layer, whose top is the viewport's: minus the scroll offset
            val ty = if (raised) dy - viewTop else dy
            if (v.translationY != ty) v.translationY = ty
            // the inline axis, within the parent's content box
            val dx = dev.nextnative.dom.NNPositioning.stickyShift(frameLeft, frameRight, left, right, spec.left?.times(density), spec.right?.times(density),
                spec.limitLeft * density, containerWidth - spec.limitRightInset * density)
            if (v.translationX != dx) v.translationX = dx
            spec.box.stickyShift = if (dx == 0f && dy == 0f) null else floatArrayOf(dx / density, dy / density) // getBoundingClientRect
            // shifted out of its row: its rows and groups draw above the later in-flow ones (a positioned box's place)
            var lift = if (raised) null else container
            for (k in 0 until spec.tableDepth) { (lift as? dev.nextnative.render.NNBoxView)?.stickyLift = dx != 0f || dy != 0f; lift = lift?.parent as? View }
            // a `top: 0` bar stuck at the top of the page extends its background up under the status bar
            val stuckAtTop = ti == 0f && frameTop + dy <= top + 0.5f && (raised || container?.parent != null && isInPage(v))
            (v as? dev.nextnative.render.NNBoxView)?.bleedTop = if (stuckAtTop) inset[1].toFloat() else 0f
            if (stuckAtTop && inset[1] > 0) stickyBleeds = true
        }
    }

    /** Not inside an overflow box's scroll view (those are their own scrollport). */
    private fun isInPage(v: View): Boolean {
        var c = v.parent
        while (c != null && c !== document) {
            if (c is ScrollView || c is android.widget.HorizontalScrollView) return false
            c = c.parent
        }
        return c === document
    }
}

/** The page's ScrollView: reports where a fling will stop (the same OverScroller physics), so virtual lists build the
 *  destination's rows while the fling runs. */
/** Material 3's emphasized easing (m3_sys_motion_easing_emphasized_path_data): the tab bar's hide-on-scroll slide, a tab
 *  switch's fade-through (NNTabSwitch). */
internal val emphasized by lazy {
    android.view.animation.PathInterpolator(android.graphics.Path().apply {
        moveTo(0f, 0f)
        cubicTo(0.05f, 0f, 0.133333f, 0.06f, 0.166666f, 0.4f)
        cubicTo(0.208333f, 0.82f, 0.25f, 1f, 1f, 1f)
    })
}

class NNPageScrollView(context: Context) : ScrollView(context), dev.nextnative.render.NNBackdropParent, dev.nextnative.render.NNFlinger {
    override fun drawChildForBackdrop(canvas: android.graphics.Canvas, child: View, drawingTime: Long) { drawChild(canvas, child, drawingTime) }

    var onFling: ((Int) -> Unit)? = null
    /** The page moved by a finger or a fling (px, > 0: down the content), not by a script or scroll anchoring. */
    var onUserScroll: ((Int) -> Unit)? = null
    private var shifting = false
    /** A twin of the running fling (the ScrollView's own scroller is private): its destination and current velocity. */
    private val probe = android.widget.OverScroller(context)
    override val flinging: Boolean get() = snap.moving || probe.running()
    private var flingSign = 1
    /** The root element's box view (NNScreenView): its `scroll-snap-type` is the page's (CSS Scroll Snap 1: the viewport's). */
    var snapSource: (() -> dev.nextnative.render.NNBoxView?)? = null
    internal val snap = dev.nextnative.render.NNSnapScroller(this, vertical = true, page = true) { snapSource?.invoke() }
    /** Where a programmatic scroll to `y` px comes to rest (a snapping page: the nearest snap position). */
    fun snapped(y: Int, by: Boolean = false): Int = snap.snapped(y, by)

    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        dev.nextnative.render.NNScrollLatch.saw(this, ev)
        when (ev.actionMasked) {
            android.view.MotionEvent.ACTION_DOWN -> { touching = true; dev.nextnative.dom.NNDocument.pageTouched = true }
            android.view.MotionEvent.ACTION_UP, android.view.MotionEvent.ACTION_CANCEL -> { touching = false; dev.nextnative.dom.NNDocument.pageTouched = false }
        }
        return super.dispatchTouchEvent(ev).also { snap.touch(ev) }
    }
    override fun computeScroll() { if (!snap.step()) super.computeScroll() }
    // scroll-driven animations step in the frame that scrolls: a fling, a smooth scroll and a snap move the page inside
    // computeScroll, during the draw (ViewTreeObserver's scroll listener would run them at the next frame's)
    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
        super.onScrollChanged(l, t, oldl, oldt)
        if (t != oldt && (touching || flinging) && !shifting) onUserScroll?.invoke(t - oldt)
        dev.nextnative.render.NNAnimator.scrolled()
        if (followers.isNotEmpty()) for (f in followers.toTypedArray()) f()
    }
    /** Web islands scrolling with the page (web/NNWebIslandView.follow): moved in the frame that scrolls. */
    val followers = ArrayList<() -> Unit>()

    override fun fling(velocityY: Int) {
        if (snap.fling(velocityY)) return // a snapping page comes to rest on a snap position
        super.fling(velocityY)
        val child = getChildAt(0) ?: return
        val max = maxOf(0, child.height + paddingTop + paddingBottom - height)
        flingSign = if (velocityY < 0) -1 else 1
        probe.fling(scrollX, scrollY, 0, velocityY, 0, 0, 0, max)
        onFling?.invoke(probe.finalY)
    }

    /** Scroll anchoring (a virtual list's rows above the screen changed height): moves the content by `dy` px. A running
     *  fling would put its own position back on the next frame, so it continues from the new position at its current
     *  speed. */
    fun shiftBy(dy: Int) {
        val flinging = probe.running()
        val velocity = if (flinging) (probe.currVelocity * flingSign).toInt() else 0
        shifting = true
        scrollBy(0, dy)
        shifting = false
        probe.forceFinished(true)
        if (!flinging) return
        // A correction resumes the existing velocity. Both OverScrollers would add it a second time
        // through their flywheels. ScrollView's scroller is private, so clear its momentum with a zero fling.
        super.fling(0)
        if (Math.abs(velocity) > 50 && canScrollVertically(velocity)) {
            probe.resetForCorrection(this)
            fling(velocity)
        }
    }

    /** The page scrolled while a window scroll listener exists (web/window.js): `ended` runs once it came to rest — no
     *  finger on it, no fling or smooth scroll left: its offset unchanged for 3 frames (scrollend). Counted in frames
     *  (one check per Choreographer frame), not time, so a busy main thread does not end a scroll early. iOS:
     *  NNScreenController.watchScrollEnd (lockstep). */
    fun watchScrollEnd(ended: () -> Unit) {
        scrollEnded = ended
        endY = scrollY
        endStill = 0
        if (endPending) return
        endPending = true
        postOnAnimation(endCheck)
    }
    private var scrollEnded: (() -> Unit)? = null
    private var endY = 0
    private var endStill = 0
    private var endPending = false
    private var touching = false
    private val endCheck: Runnable = Runnable { checkScrollEnd() }
    private fun checkScrollEnd() {
        val flinging = probe.running() // a fling's slow tail can hold a pixel for frames
        if (touching || flinging || scrollY != endY) { endY = scrollY; endStill = 0 } else endStill++
        if (endStill < 3) { postOnAnimation(endCheck); return }
        endPending = false
        scrollEnded?.invoke()
    }

    /** An inline modal Dialog, Sheet or Drawer is open (dom/NNOverlays.locksPage): Base UI's scroll lock. */
    var overlayLocked = false
    /** The viewport's overflow-y is hidden or clip (NNMount.pageLocked: a stylesheet's, a class's, an inline style's). */
    var styleLocked = false
    /** The user cannot pan the page: an island's scroll lock (`document.body.style.overflow = "hidden"`), an overlay's,
     *  the viewport's overflow; scripts still scroll it. */
    val userLocked: Boolean get() = dev.nextnative.dom.NNDocument.scrollLocked || overlayLocked || styleLocked
    /** The page's `overscroll-behavior` (NNDocument.pageOverscroll; NNScrollLatch): `none` on y, no edge effect; else
     *  one only when the page scrolls, as a native screen's (Chrome stretches a page that fits too; iOS bounces the same
     *  way: NNScreenController.updatePageBounce). */
    var overscroll = 0
        set(v) { field = v; overScrollMode = if (v and 64 != 0) View.OVER_SCROLL_NEVER else View.OVER_SCROLL_IF_CONTENT_SCROLLS }

    override fun onTouchEvent(ev: android.view.MotionEvent): Boolean {
        if (userLocked) return false // a scroll lock: no drag
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN && probe.computeScrollOffset()) {
            probe.forceFinished(true)
            onFling?.invoke(scrollY) // a finger caught the fling, even without a drag (as in NNVScroll)
        }
        if (dev.nextnative.render.NNScrollLatch.holds(true, ev)) return true // its touch-action: no pan (NNTouchAction)
        // a touch that went down inside a fixed box covering the viewport (an app's modal sheet): not the page's
        if (dev.nextnative.render.NNScrollLatch.covered && ev.actionMasked == android.view.MotionEvent.ACTION_MOVE) return true
        if (pull?.track(ev, this) == true) return true // a pull-to-refresh from the top (NNPullRefresh)
        return super.onTouchEvent(ev)
    }

    // a drag a box inside can take (or contains at its edge) is the box's (NNScrollLatch); a pull from the top is the
    // page's pull-to-refresh, also where the page cannot scroll
    override fun onInterceptTouchEvent(ev: android.view.MotionEvent): Boolean =
        !userLocked && dev.nextnative.render.NNScrollLatch.mayIntercept(this, true, ev) && (pull?.track(ev, this) == true || super.onInterceptTouchEvent(ev))

    /** The page's pull-to-refresh while an element has `--native-refresh: auto` (NNScreen.apply), with the root's
     *  overscroll-behavior-y not none (as Chrome's pull-to-refresh). */
    internal var pull: NNPullRefresh? = null

    /** A resize (a rotation, a fold, a window resize) keeps the page where the document's scroll anchoring puts it:
     *  ScrollView's own onSizeChanged would scroll a focused text field into view instead (a field focused long ago,
     *  the keyboard closed). The keyboard's own resize keeps it: before API 35's edge-to-edge the keyboard shrinks the
     *  window (adjustResize; the height only, the keyboard showing), and ScrollView shows the focused field above it
     *  (from API 35 the window keeps its size and NNScreenView.setKeyboardInset shows the field). */
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        if (w == oldw && h < oldh && android.os.Build.VERSION.SDK_INT >= 30 &&
            rootWindowInsets?.isVisible(android.view.WindowInsets.Type.ime()) == true) super.onSizeChanged(w, h, oldw, oldh)
    }

    /** A resize stops a running fling: its pixels belong to the old layout (the anchoring puts the content back). The
     *  ScrollView's own scroller is replaced by a fling of 0 from here and run at once, so it ends now: left pending,
     *  the next drawn frame's computeScroll would move the page back to where it was when the fling stopped, undoing
     *  the anchoring's scroll (frames are held until the new layout, and a window that does not draw, folded behind the
     *  lock screen, runs it later still). The twin never learns that a fling ended (it is only read), so this runs for
     *  every resize. */
    fun stopFling() {
        probe.forceFinished(true)
        super.fling(0)
        computeScroll()
    }

    /** How far to scroll to show `rect` (content px): ScrollView measures "on screen" against its whole height, but the
     *  page's padding is covered (the system bars, and the keyboard from API 35, where it is padding:
     *  NNScreenView.setKeyboardInset), so a focused field low on the page stayed under the keyboard with only its first
     *  line in view, and so did a field's cursor while typing. The visible part is between the paddings, and the page
     *  may scroll into its bottom padding (the scroll range ScrollView's own scrolls use). */
    override fun computeScrollDeltaToGetChildRectOnScreen(rect: android.graphics.Rect): Int {
        val child = getChildAt(0) ?: return 0
        val top = scrollY + paddingTop
        val bottom = scrollY + height - paddingBottom
        val visible = bottom - top
        var delta = 0
        if (rect.bottom > bottom && rect.top > top) delta = if (rect.height() > visible) rect.top - top else rect.bottom - bottom
        else if (rect.top < top && rect.bottom < bottom) delta = if (rect.height() > visible) rect.bottom - bottom else rect.top - top
        val max = maxOf(0, child.height + paddingTop + paddingBottom - height)
        return (scrollY + delta).coerceIn(0, max) - scrollY
    }

    /** Whether a child may scroll itself into view now (NNScreenView: not while a resize settles with the keyboard
     *  closed, when a focused field laid out at its new width asks to show its cursor). */
    var allowsChildRectangle: () -> Boolean = { true }

    /** A field in a stuck box (NNScreenView.inStuck) took focus: ScrollView would scroll to its place in the flow (its
     *  math leaves the translation out): a sticky composer's page went to its end, a sticky search bar's to its top. */
    var isStuck: (View) -> Boolean = { false }

    override fun requestChildFocus(child: View, focused: View?) {
        if (focused == null || android.os.Build.VERSION.SDK_INT < 25 || !focused.revealOnFocusHint || !isStuck(focused)) return super.requestChildFocus(child, focused)
        focused.revealOnFocusHint = false
        super.requestChildFocus(child, focused)
        focused.revealOnFocusHint = true
    }

    override fun requestChildRectangleOnScreen(child: View, rectangle: android.graphics.Rect, immediate: Boolean): Boolean =
        if (allowsChildRectangle() && findFocus()?.let { it !== this && isStuck(it) } != true) super.requestChildRectangleOnScreen(child, rectangle, immediate) else false
}

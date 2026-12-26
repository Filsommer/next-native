// In-app navigation on Android (phase C): links, `router.push/replace/back/refresh`, `location`/`history`, Server Action
// redirects and GET forms push, switch or replace screens here, the twin of iOS's NNRouter semantics (SPEC §10.4,
// §10.0 item 5) on a stack of screens:
//   * push or switch, from structure: a link inside the page's own content (its `nn-segment` is the page) pushes with a
//     slide (the new page in from the right, the old one 30 % left), a link in a layout (a header, a section nav)
//     switches in place without animation; `router.push()` pushes. `router.replace()` and redirects: the same page (other
//     search params) in place, another page with the push's slide and no back step (`slidesReplace`). Back slides the page out; on API 34+ the system's
//     predictive back gesture drives it (OnBackAnimationCallback), as the edge pan does on iOS;
//   * next-native/tab-bar with app navigation keeps a stack per tab: a tab shows its last screen at once (no request),
//     a tab not opened yet opens its first page, the current tab pops to its first page (or scrolls to the top), and a
//     navigation to a tab's first page selects that tab. Back from another tab's first page selects the first tab.
//     The stacks of tabs not shown keep their screens (their pictures let go while hidden);
//   * modal routes (nav/NNIntercepts): a soft navigation an intercepting route catches into a slot of the page shown is
//     a same-document entry of that page whose slot swaps in place (`pushSlot`, iOS NNRouter+Slots): the page and its
//     islands stay as they are, the slot is a native bottom sheet over it (dom/NNSheets, app/NNSheetLayer) that slides
//     up, another of the slot's routes from inside it swaps the sheet's content, back restores the slot (the sheet
//     slides down), a drag or a tap on the scrim goes back past the slot's entries. Where the page cannot take it (a
//     presentation the config or the link names, a modal or presented screen) the modal is a screen of the page under
//     it with the slot's content put in, showing only the sheet, transparent over the screen below: it slides up; a
//     link inside it to another of the slot's routes cross-fades the sheet's content (the same sheet, as iOS); a page
//     the slot has no page for keeps the sheet over it (the web's `__DEFAULT__`); back slides the sheet down (or
//     cross-fades back), a drag or a tap on the scrim goes back past the modal's entries (iOS dismissModal). With
//     `--native-presentation: inline` the modal is the web's look in place (fading);
//   * presented routes (SPEC §10.6a, nav/NNRoutePresentation: next-native.config.json `routes`, a link's
//     data-native-presentation): a screen of the route showing only its segment where it leaves the page below, as its
//     route sheet (a formSheet with detents, a full-screen or a transparent panel), over that page, as a modal route's
//     sheet: back and a drag down (a formSheet's) go back, a link inside it to a route of the same style and depth
//     cross-fades the content (the same sheet), any other route opens above it;
//   * back closes the top screen's topmost open sheet or overlay first (Escape on the web; an AlertDialog's too), then
//     pops; on API 34+ the predictive back gesture scales a sheet as Material's sheets do, or slides the page;
//   * one document per stack (iOS's persistent layouts, `pushSegment`): another page under the same layouts is a
//     same-document entry of the screen shown whose first differing route segment swaps in place (the layouts keep
//     their views and islands' state; what it replaced is parked for back); a modal route's slot swaps the same way
//     (above); the cases it does not cover (parallel slots, view transitions, hard navigations, another root layout)
//     push a new screen as below.
// A page is one NNScreen (its own document on nn-core) in its own NNScreenView inside the activity's container; the new
// screen shows once its first transaction is applied, so a push never shows an empty page. What it shows first (SPEC
// §4.1, bake): a fresh link prefetch (NNPrefetch), the bundle's prerender, or its route's loading state (a bundled
// prerender of the same route cut below its loading.tsx: nav/NNRoutes), then the server's payload (`GET <route>?_rsc`,
// NNRouteRequest) unless what shows is complete; a request that fails leaves an error with a retry where the page goes.
// A popped page is freed (NNScreen.detach: its document, views and pictures).
//
// Updates by deployment (SPEC §15, app/NNDeployment.kt): a payload another deployment rendered is never shown (a
// navigation keeps its loading state, a refresh what shows; that deployment is adopted first), a complete bundled page
// is revalidated against the deployment that answers, and a switch in place (`adopt`) restyles the pages whose client
// files the new deployment kept and replaces the others (the top at once, the parked ones when shown again), a modal
// page whose interception the new deployment dropped becoming its URL's full page; Reload over a modal shows the URL's
// full page.
//
// The stacks live on main; nn-core reads the visible one through `screens` (a copy-on-write list).

package dev.nextnative.app

import dev.nextnative.nav.NNBasePath

import android.animation.ValueAnimator
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import dev.nextnative.flight.Flight
import dev.nextnative.flight.FlightTreeBuilder
import dev.nextnative.forms.NNServerActions
import dev.nextnative.forms.showDocument
import dev.nextnative.js.NNIslands
import dev.nextnative.model.NNNode
import dev.nextnative.model.NNRoutePayload
import dev.nextnative.model.NNServerHints
import dev.nextnative.nav.NNBackForwardCache
import dev.nextnative.nav.NNClientCache
import dev.nextnative.nav.NNIntercepts
import dev.nextnative.nav.NNRoutePresentation
import dev.nextnative.nav.NNPrefetchProtocol
import dev.nextnative.nav.NNRoutes
import dev.nextnative.nav.NNTabMatch
import dev.nextnative.nav.NNStreamSnapshots
import java.util.concurrent.CopyOnWriteArrayList

object NNNavigator {
    private const val TAG = "next-native"
    /** A route or URL for the log: without its query and fragment (tokens, invite codes; iOS NNRouteFetch.logged:
     *  antigravity-security M17). */
    private fun logged(s: String) = s.substringBefore('?').substringBefore('#')
    private const val SLIDE_MS = 280L
    /** How long a segment slide waits for the client components of what comes in (startSlide). */
    private const val ISLANDS_WAIT_MS = 1000L
    /** The cross-fade of a route sheet's content (iOS: NNOverlayController.unfreeze, 0.2 s). */
    private const val CROSSFADE_MS = 200L
    /** How far the page below moves left while one is pushed over it (iOS: 30 %). */
    private const val PARALLAX = 0.3f

    /** Where a navigation comes from: it decides push, switch or a tab (SPEC §10.4). */
    enum class Origin { CONTENT, LAYOUT, TAB, CODE }

    class Page(val screen: NNScreen, val view: NNScreenView) {
        /** Its entries' screen.orientation.lock() types (`shownOrientationLock`), applied while shown. Main. */
        val orientationLocks = HashMap<Long, String>()
        /** The JS `navigate` listeners added while it was on top (web/navigation.js tokens → the segment entry shown then,
         *  `segmentOf`): a traversal away from that entry asks them first (`guardTraversal`). Main. */
        val navigateListeners = HashMap<Int, Int>()
        /** Its navigation played a view transition (render/NNViewTransition): back goes with one too, no gesture preview. */
        var viewTransitioned = false
        /** A Server Action may have revalidated what it shows: it reloads when shown again. */
        @Volatile var stale = false
        /** A switch to another deployment changed the client files of what it shows (SPEC §15, Q20): its old content is
         *  gone, and shown again it is opened again from the page below (`reopen`). Main. */
        var rebuild = false
        /** A modal page whose interception the new deployment no longer has (its intercepting route removed or moved):
         *  shown again it is its URL's full page. Main. */
        var lostInterception = false
        /** A tab's first page made before its first visit (`prepareTab`): when (uptime ms), 0 once visited or for any
         *  other page; `prepared`: it is laid out, its client components rendered. Main. */
        var aheadSince = 0L
        var prepared = false
        /** How it was opened ("initial", "push", "switch": a layout's link, no slide, "modal", "tab"; test hooks'
         *  snapshots, as iOS's history entries; forward reopens it the same way). */
        var entry = "push"
        /** A modal route's page (nav/NNIntercepts): shown over the page below it, in place; back fades it out. */
        val isModal: Boolean get() = screen.interception != null
        /** Pushed (or replacing) by a navigation that has not committed: Next's navigation is a transition that commits
         *  when the destination renders; here when the page is shown: its first content mounted (it shows nothing before,
         *  the page below stays), no island of it waiting outside every Suspense boundary (`holding`: shown when that
         *  one commits). Until then next/navigation's pending transitions wait and a later navigation supersedes it, except
         *  a call from its own islands (its screen: `commit` first, as Next commits a page before its effects run) and an
         *  in-place one (`inPlaceWait`: never superseded). A modal page: until its first content shows. Main. */
        var awaitsCommit = false
        /** The navigation that pushed it while it awaits its commit ("<route> push|replace"; null when hard): the same
         *  navigation asked again meanwhile keeps it (`open`). */
        var pendingAs: String? = null
        var holding: (() -> Unit)? = null
        /** A segment slide waiting for an island of what comes in that waits outside every Suspense boundary
         *  (`startSlide`; `holdsChanged` starts it). Main. */
        var heldSlide: (() -> Unit)? = null
        var commit: (() -> Unit)? = null
        /** A push held with nothing to show (`watchPending`): when it began (uptime ms), 0 when none waits. Main. */
        var heldSince = 0L
        /** Its same-document entries a segment navigation opened (`pushSegment`; by `screen.documents` index): how each
         *  was opened ("push", "switch"); going back to the entry below swaps its content back. Main. */
        val segmentEntries = HashMap<Int, String>()
        /** Motion when the entry opened. A page that swapped in place also returns in place. Main. */
        class SegmentMotion(val animation: String, val backSwipe: Boolean)
        val segmentMotions = HashMap<Int, SegmentMotion>()
        /** The entry a replace takes the place of while it waits (its URL, route, how it was opened): it still shows, and
         *  is the entry again when another navigation supersedes the replace (`supersedeSegment`). Main. */
        var replacing: Triple<String, String, String?>? = null
        /** Its slot entries (`pushSlot`, by `screen.documents` index, also in `segmentEntries` as "modal"): the
         *  interception each shows in its slot. Main. */
        val slotEntries = HashMap<Int, SlotEntry>()
        /** The entry (index) a segment navigation opened that has not committed (its answer not shown yet, or shown
         *  with an island held outside every Suspense boundary: `segmentApplied`), else -1. Main. */
        var segmentPending = -1
        /** That entry's swap (the kept page's: none). Main. */
        var segmentSwap: NNScreen.SegmentSwap? = null
        /** The entry whose swap applied (its content is in the document), committed or not. Main. */
        var segmentApplied = -1
        /** A modal page showing only its route sheet (transparent over the page below): its slot (`modal@1`), or a
         *  presented route's sheet key. */
        val sheetKey: String? get() = if (!screen.sheetOnly) null else screen.interception?.let { "${it.slot}@${it.depth}" } ?: screen.presentedKey
        /** The slot whose modal this page shows: its own interception's, or the one it keeps from a modal below; a
         *  presented route's sheet key. */
        val slotKey: String? get() = (screen.interception ?: screen.keptSlot?.takeIf { view.sheets.route != null } ?: screen.slotEntry)?.let { "${it.slot}@${it.depth}" } ?: screen.presentedKey
        /** A presented route's page (SPEC §10.6a). */
        val isPresented: Boolean get() = screen.presentation != null
    }

    private val main = Handler(Looper.getMainLooper())
    /** The visible stack (the current tab's), bottom first. */
    private var pages = ArrayList<Page>() // main
    /** Navigations started (links, router calls, back / forward, history.go): a Server Action answered after the count
     *  moved was discarded by a navigation, as Next's action queue discards it (NNServerActions; iOS NNRouter's). */
    val navigationsStarted: Int get() = navigationsCount.get()
    /** (counted on nn-core by JS's navigations and on main by back / forward / traverse: atomic) */
    private val navigationsCount = java.util.concurrent.atomic.AtomicInteger()
    // Actual history changes only. A blocked link or a Back that closes a dialog leaves a submission live.
    @Volatile private var actionVersion = 0
    class Submission(private val screen: NNScreen) {
        private val version = actionVersion
        val route = screen.route
        // Main, in the same turn as navigation. An action never queues a page's pendingRedirect.
        val current: Boolean get() = version == actionVersion && top === screen && screen.route == route && !screen.isDetached

        fun navigate(url: String, replace: Boolean = false, document: Boolean = false, refreshesAll: Boolean = false, payload: NNRoutePayload? = null) {
            handedPayload = payload?.let { p -> NNNavigator.route(url, route)?.let { Triple(it, p, navigationsStarted + 1) } }
            NNNavigator.navigate(screen, url, replace, document = document, refreshesAll = refreshesAll, submission = true)
        }
    }
    /** The stacks of the tabs not shown, by tab href. */
    private val tabStacks = LinkedHashMap<String, ArrayList<Page>>() // main
    /** The tab whose stack is visible (its href), null without app-navigation tabs. */
    private var currentTab: String? = null
    /** A tab's stack shows: app tab mechanics (NNScreen.markTab, nn-core). */
    internal val tabChosen: Boolean get() = currentTab != null
    /** The pages below a tab section a navigation brought (the bar's layout entered from a page outside it: a launch on
     *  /completed, then a link to the Todos tab at `/`): every tab's stack starts with them, and back from a tab's first
     *  page leaves the section (iOS NNTabs.outer). */
    private var outer = 0
    /** The screens on the visible stack, bottom first (any thread). */
    val screens = CopyOnWriteArrayList<NNScreen>()
    /** Every screen alive (all tabs' stacks) (any thread). */
    private val alive = CopyOnWriteArrayList<NNScreen>()
    @Volatile var activity: Activity? = null
        private set
    private var container: FrameLayout? = null
    /** The viewport every screen lays out for (main). */
    var viewport: NNViewport? = null
    private var backCallback: Any? = null
    /** The visible stack's pages as "<route> <how it was opened>" (test hooks: testing/NNTestScript's snapshots). */
    internal val entriesForTests: List<String> get() = pages.flatMap { p ->
        val d = p.screen.documents
        if (p.segmentEntries.isEmpty()) listOf("${p.screen.route} ${p.entry}")
        else (0..d.index).mapNotNull { i -> if (i == 0) "${d.routes[0]} ${p.entry}" else p.segmentEntries[i]?.let { "${d.routes[i]} $it" } }
    }
    /** What is presented over the top page: "sheet" (a route sheet on screen or an overlay's sheet), "overlay" (an inline
     *  overlay), "AlertDialog" (alert()/confirm()/prompt()), "" (test hooks). */
    internal val presentedForTests: String get() {
        if (dev.nextnative.js.NNWebDialog.isOpen) return "AlertDialog"
        val top = pages.lastOrNull() ?: return ""
        if (top.view.sheets.overlayTop != null || visibleRun(pages).any { it.sheetKey != null || it.slotKey != null && it.view.sheets.route != null }) return "sheet"
        if (top.screen.document.overlays.openCount > 0) return "overlay"
        return ""
    }
    /** The tab whose stack is visible (test hooks: testing/NNTestScript's snapshots). */
    /** The tab whose stack shows (its href) with app tab mechanics, else null: next/navigation's route state `tab`
     *  (next-native/tab-bar highlights it, iOS NNRouter.currentTab). */
    internal val shownTab: String? get() = currentTab ?: outerPage()?.screen?.let { s -> s.tabs?.let { t -> NNTabMatch.current(s.route, t)?.let { t[it].href } } }
    /** `pages[outer]`, also read on nn-core (NNIslands.setRoute: the route state's tab before the bar showed) while
     *  main changes the list: a page that went meanwhile reads as none (the islands' mount sends the state again). */
    private fun outerPage(): Page? = try { pages.getOrNull(outer) } catch (_: IndexOutOfBoundsException) { null }
    /** The back callback registered now (test hooks: a held back gesture, testing/NNTestScript). */
    internal val backCallbackForTests: Any? get() = backCallback
    /** Called on main when the top screen changed (the activity's window background, the agent). */
    var onTopChanged: ((NNScreen) -> Unit)? = null
    /** A push or pop animation is running (main): new navigations wait for its end. */
    private var animating: ValueAnimator? = null
    /** The deployment the app runs (SPEC §15): new pages render with it; a switch in place replaces it (`adopt`). */
    @Volatile var bundle: NNBundle? = null
        private set
    /** "A new version is available — Reload" (NNDeployments), above the pages. Main. */
    private var prompt: NNReloadPrompt? = null
    private var keyboardPx = 0

    val top: NNScreen? get() = screens.lastOrNull()
    /** The screen of the top page shown (main): a push that has not committed (its view hidden until its first content)
     *  is skipped, as iOS's visibleScreen (test hooks: what the user sees while a navigation's answer is held). */
    val shownTop: NNScreen? get() = pages.lastOrNull { it.view.visibility == View.VISIBLE }?.screen ?: top
    /** The view of the screen on top (main). */
    val topView: NNScreenView? get() = pages.lastOrNull()?.view
    /** The page on top of the visible stack (main). */
    val topPage: Page? get() = pages.lastOrNull()
    /** The shown page's screen.orientation lock (app/NNOrientation): its segment entry's, as a segment navigation opens
     *  another page in the same Page (iOS: an NNPage of its own); keyed by the entry's render id, new for every entry.
     *  Main. */
    var shownOrientationLock: String?
        get() = topPage?.let { p -> p.orientationLocks[entryKey(p)] }
        set(v) { topPage?.let { p -> if (v == null) p.orientationLocks.remove(entryKey(p)) else p.orientationLocks[entryKey(p)] = v } }
    private fun entryKey(p: Page): Long = p.screen.documents.renders.getOrNull(segmentOf(p)) ?: 0L
    val depth: Int get() = screens.size

    fun contains(screen: NNScreen): Boolean = alive.contains(screen)

    /** A page alive holds the user's input (NNForms.holdsInput: any of them, not only the top: a switch that rebuilds
     *  every page would lose a draft one page below), its segments parked for back included (one document per stack: a
     *  page below under the same layouts is a parked segment of the same screen; iOS: the pages' `below`). Main. */
    fun holdsInput(): Boolean = alive.any { s ->
        val parked = try { s.parkedSegments.values.flatMap { it.elements() } } catch (e: RuntimeException) { return true } // (nn-core's map)
        dev.nextnative.forms.NNForms.holdsInput(s.document, parked)
    }

    private fun allPages(): List<Page> = (pages + tabStacks.values.flatten()).distinct() // the section's pages are in every stack

    /** The launch screen is on the stack (dev.nextnative.modules.NNAppLinks). */
    val started get() = pages.isNotEmpty()

    /** Main: the launch screen, already shown in `view` inside `container`. */
    fun start(activity: Activity, container: FrameLayout, screen: NNScreen, view: NNScreenView) {
        if (this.container != null && this.container !== container) forgetKept() // (another activity's: `detach`)
        this.activity = activity
        this.container = container
        keptPages(screen.bundle).shown(screen.route) // (the launch's page: Next's lists start with it, iOS NNRouter.init)
        keptSegments(screen.bundle).shown(screen.route)
        // an island's view transition (render/NNViewTransition) shows its overlay over the top page's viewport
        dev.nextnative.render.NNViewTransition.overlayParent = container
        dev.nextnative.render.NNViewTransition.overlayOrigin = {
            val page = pages.lastOrNull()
            val a = IntArray(2); val b = IntArray(2)
            page?.view?.page?.getLocationInWindow(a); container.getLocationInWindow(b)
            if (page == null) floatArrayOf(0f, 0f)
            else floatArrayOf((a[0] - b[0] + page.view.page.paddingLeft).toFloat(), (a[1] - b[1] + page.view.page.paddingTop).toFloat())
        }
        if (bundle == null || NNDevHooks.load != null) bundle = screen.bundle
        NNPrefetch.onInvalidate = { top?.scanLinks(force = true) } // visible links prefetch again
        NNPrefetch.beforeRequest = { done -> top?.scanLinksNow(done) ?: done() }
        val same = pages.indexOfFirst { it.view === view }
        if (same >= 0 && pages[same].screen !== screen) {
            // dev: the activity's view shows another screen now (the dev client's first one, when the launch had no bundle)
            val old = pages[same].screen
            pages[same] = Page(screen, view).also { it.entry = "initial" }
            screens[screens.indexOf(old)] = screen
            alive.remove(old); alive.add(screen)
            NNIslands.screenRemoved(old)
        } else if (pages.none { it.screen === screen }) {
            pages.add(Page(screen, view).also { it.entry = "initial" })
            screens.add(screen)
            alive.add(screen)
        }
        updateBack()
        dev.nextnative.web.NNWebShell.afterLaunch { prepareLater() }
        // a redirect() the launch page's render asked for before it was on the stack (async-component-preload)
        screen.pendingRedirect?.let { r -> screen.pendingRedirect = null; navigate(screen, r.first, !r.second) }
        NNAuthSheet.screenShown() // a sign-in's answer that came before the screen (a new process: NNSystemSignIn.restore)
        // a module's NNAppLinks.open after MainActivity took the launch route, before this screen was on the stack (iOS
        // NNAppShell.install)
        dev.nextnative.modules.NNAppLinks.takePending()?.let { r -> main.post { openDeepLink(r) } }
    }

    /** Main, from the activity's onDestroy when the system makes it again in this process (`isChangingConfigurations`:
     *  Color contrast or Bold text rebuilt the theme overlays, a change the manifest's configChanges does not keep): its
     *  pages go (their views were in its window, and a document already mounted is not mounted again into a new view:
     *  the new activity stayed black) and the new one opens the top page's route as a new document, as Chrome reloads
     *  its page on Color contrast. The route (null: no page). Also when it ends otherwise: `Don't keep activities` (the
     *  same route again), a finish (Back at the root: the next one opens the initial route, MainActivity.reopen). */
    fun closeForRelaunch(): String? {
        val route = pages.lastOrNull()?.screen?.route ?: return null
        for (p in allPages()) { p.screen.detach(); NNIslands.screenRemoved(p.screen) }
        pages.clear(); tabStacks.clear(); screens.clear(); alive.clear(); parkedAt = emptyMap()
        currentTab = null; outer = 0; prompt = null; askedAhead.clear()
        return route
    }

    fun detach(activity: Activity) {
        if (this.activity !== activity) return
        this.activity = null
        forgetKept() // (their views are in its container: a relaunch in this process is a new document, as a new tab's)
        // nothing keeps the ended activity's views (its screens closed first: MainActivity.onDestroy); the next one
        // registers its own back callback
        container = null
        backCallback = null
        if (dev.nextnative.render.NNViewTransition.overlayParent?.context === activity) {
            dev.nextnative.render.NNViewTransition.overlayParent = null
            dev.nextnative.render.NNViewTransition.overlayOrigin = { floatArrayOf(0f, 0f) } // (its lambda held the container)
        }
    }

    /** `url` resolved against `from`'s route: an in-app path (`/x?y#z`), or null for another origin. An absolute URL's
     *  path is a server path, and so is a root-relative `url` with `server` (an element's `href`, a `Location`): next.config
     *  basePath comes off, and a path outside it is not the app's (null: a new document on the web). Routes (next/link's
     *  and the router's calls, `redirect()`) have none (nav/NNBasePath; iOS NNRouter.destination). */
    fun route(url: String, from: String, server: Boolean = false): String? = NNBasePath.inApp(url, from, NNHttp.origin(top?.bundle), server)

    /** `link`'s href is where `url` (router.push's, from `from`) goes, both resolved against the URL shown as
     *  navigate resolves them (nav/NNRoutePresentation.leads; iOS NNRouter.leads). */
    fun leadsTo(link: dev.nextnative.dom.NNElement, url: String, from: NNScreen?): Boolean {
        val href = link.href ?: return false
        val screen = from ?: top
        val base = screen?.shownRoute?.takeIf { it != screen.route } ?: screen?.documents?.url?.substringBefore('#') ?: "/"
        val to = route(url, base) ?: return false
        return NNRoutePresentation.leads(route(href, base, server = true), to)
    }

    /** What a same-document navigation does besides its history entry: a fragment link's, `location.hash`'s (`LINK`: the
     *  scroll to the fragment, `:target`, popstate then hashchange, as Chrome), Next's router's (`NEXT`, `router.push('#x')`,
     *  next/link: its pushState and scroll, no events, `:target` stays), `history.pushState`'s (`STATE`: the URL only). */
    enum class SameDocument { LINK, NEXT, STATE }

    /** A link, `router.push`/`replace`, a GET form (any thread). Other origins open outside the app. `kind`: what a
     *  `#fragment` on the URL shown does (links and `location`: LINK; Next's router: NEXT). `document`: a GET form's
     *  submission (HTML: its URL always has a query, `/?` when nothing is submitted, NNTextValue.getURL drops an empty
     *  one): a same-document navigation only when the URL shown has that query (`/res?q=old` + `#results`), else a new
     *  document even with a `#fragment` of the page shown (Chrome loads `/?#x` on `/`: the page fetched and rendered
     *  again, Next's scroll rule, then the fragment's element when there is one). */
    fun navigate(from: NNScreen?, url: String, replace: Boolean, origin: Origin = Origin.CODE, kind: SameDocument = SameDocument.LINK, server: Boolean = false,
                 caller: NNScreen? = null, scroll: Boolean = true, document: Boolean = false, refreshesAll: Boolean = false, clientLink: Boolean = false,
                 gesture: Boolean = false, callerSwap: NNScreen.SegmentSwap? = null, plainLink: Boolean = false, answer: Boolean = false,
                 submission: Boolean = false) {
        // A submission was just checked on main. Do not let a queued Back or tab change run before open().
        fun post(block: () -> Unit) { if (submission) block() else main.post(block) }
        navigationsCount.incrementAndGet()
        // the link's or router.push's transition types (set right before this call): this navigation's only
        val types = dev.nextnative.render.NNViewTransition.pendingTypes ?: emptyList()
        dev.nextnative.render.NNViewTransition.pendingTypes = null
        // the link's data-native-presentation (set right before this call, NNScreen's link tap): this navigation's only
        val linkPresentation = pendingPresentation
        pendingPresentation = null
        // Server-rendered Links and Server Actions may bypass the JS router (iOS NNRouter.blockedNavigation).
        if (blockedNavigation(url)) return
        // (against the URL shown, as a browser's base URL: a pushState / replaceState may have moved it off the route;
        // the page shown while a navigation of its screen waits (a segment swap not shown yet): `?tab=2` of the page shown
        // is that page's, as iOS NNRouter.navigate; segment-cache-stage-3-prediction-skeptic §2.2)
        val screen = from ?: top
        val base = screen?.shownRoute?.takeIf { it != screen.route } ?: screen?.documents?.url?.substringBefore('#') ?: "/"
        val path = route(url, base, server)
        // (a server path outside next.config basePath: the origin's page, outside the app)
        if (path == null) { openExternal(if (url.startsWith("/")) NNHttp.origin(top?.bundle)?.let { NNHttp.resolve(it, url) } ?: url else url); return }
        // `#…`: on the URL shown, a same-document navigation (a history entry, the fragment's scroll, `:target`); another
        // page scrolls to it once a render shows the element
        fun handOff(target: String): Boolean {
            if (document || screen == null) return false
            val p = if (linkPresentation?.first == true) linkPresentation.second else NNRoutePresentation.configured(screen.bundle.manifest, target)
            val web = p?.browserURL(target, NNHttp.origin(screen.bundle)) ?: return false
            post { activity?.let { view(it, web) } }
            return true
        }
        val hash = path.indexOf('#')
        if (hash >= 0) {
            val raw = path.substring(hash + 1)
            val fragment = try { java.net.URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { raw }
            val target = redirected(from ?: top, path.substring(0, hash)).takeIf(::isRoute) ?: run { openExternal(redirected(from ?: top, path.substring(0, hash))); return }
            if (handOff("$target#$raw")) return
            post {
                val current = pages.lastOrNull()
                val shown = current?.screen?.documents?.url?.substringBefore('#')
                // (`/blog/x/` shown, `#a` resolved to `/blog/x`: the same page in a trailingSlash app)
                if (current != null && shown != null && NNBasePath.withoutTrailingSlash(shown) == NNBasePath.withoutTrailingSlash(target) && (!document || '?' in shown)) {
                    // (next/link or Next's router to the URL shown, its fragment too: Next refreshes the page; another fragment scrolls; iOS)
                    if (!document && !replace && (kind == SameDocument.NEXT || clientLink) && current.screen.documents.url == "$shown#$raw" && current.screen.route == shown)
                        return@post refresh(current.screen, pageOnly = true)
                    sameDocument(current, "$shown#$raw", kind, replace, notify = true, scroll = scroll)
                    return@post
                }
                if (!document && current != null && NNBasePath.withoutTrailingSlash(current.screen.route.substringBefore('#')) == NNBasePath.withoutTrailingSlash(target)) {
                    sameDocument(current, "$target#$raw", kind, replace, notify = true, scroll = scroll) // (the page's route, shown off it)
                    return@post
                }
                if (!replace) current?.screen?.let { dropForwardDocuments(it) }
                // (to the fragment: pendingFragment; a document's also Next's rule first, which the element's scroll cancels:
                // NNScreen.render)
                open(target, replace, origin, types = types, caller = caller, autoscroll = document, document = document, link = linkPresentation, callerSwap = callerSwap, answer = answer)
                pages.lastOrNull()?.screen?.let { s ->
                    // (the same screen: another URL of its page, in place (showInPlace): that entry carries the fragment)
                    val d = s.documents
                    s.documents = if (s !== current?.screen) NNScreen.Documents(listOf("$target#$raw"), 0, listOf(s.route), listOf(d.render))
                        else d.replacing("$target#$raw")
                    NNIslands.documentChanged(s, "replace", events = false) // (shown already: JS hears the fragment)
                    if (fragment.isNotEmpty()) { s.fragmentSetsTarget = kind == SameDocument.LINK; s.pendingFragment = fragment }
                }
            }
            return
        }
        val target = redirected(from ?: top, path)
        if (!isRoute(target)) { openExternal(target); return }
        post {
            // the launch screen's islands navigated before `start` put it on the stack (a dev launch without a bundle:
            // NNDevClient.show renders, then the activity shows it): followed there, as a redirect() is
            if (pages.isEmpty() && from != null) { from.pendingRedirect = target to !replace; return@post }
            val softLink = kind == SameDocument.NEXT || clientLink || origin != Origin.CODE && !plainLink
            val destination = if (softLink && !document && screen != null && screen === top) NNPrefetch.redirect(target, screen) ?: target else target
            if (handOff(destination)) return@post
            if (!replace) pages.lastOrNull()?.screen?.let { dropForwardDocuments(it) }
            opensRefreshingAll = refreshesAll
            opensGesture = gesture
            try { open(destination, replace, origin, types = types, caller = caller, scroll = scroll, document = document, link = linkPresentation, callerSwap = callerSwap, plainLink = plainLink, answer = answer) }
            finally { opensRefreshingAll = false; opensGesture = false }
        }
    }

    /** Main: a same-document navigation of `page` to `url` (its route with `#fragment`, or pushState's URL): a history
     *  entry carrying the scroll position it leaves (a link to the URL shown replaces it, as Chrome does), then what `kind`
     *  does. `notify`: JS hears it (location.js already changed its own history for the ones it made). */
    /** `scroll` false (next/link's `scroll={false}`): no scroll to the fragment (Next scrolls to a hash only when the
     *  navigation should scroll; iOS NNRouter.sameDocument). */
    private fun sameDocument(page: Page, url: String, kind: SameDocument, replace: Boolean, notify: Boolean, scroll: Boolean = true) {
        endTransitions()
        val s = page.screen
        val d = s.documents
        if (kind == SameDocument.STATE) actionVersion++
        val replaces = replace || (kind == SameDocument.LINK && url == d.url)
        s.documentScrolls[d.index] = page.view.page.scrollY
        s.documents = if (replaces) d.replacing(url) else d.pushing(url) // (the entry renders what shows)
        if (!replaces) { // (the entries ahead went: a slot entry's too, or a dismissal counts it in its run)
            forwardRoutes.clear()
            page.segmentEntries.keys.removeAll { it >= s.documents.index }
            page.segmentMotions.keys.removeAll { it >= s.documents.index }
            page.slotEntries.keys.removeAll { it >= s.documents.index }
        }
        val hash = url.indexOf('#')
        if (kind != SameDocument.STATE && scroll && hash >= 0) {
            val raw = url.substring(hash + 1)
            val fragment = try { java.net.URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { raw }
            NNCore.post { dev.nextnative.forms.NNFormsBridge.scrollToFragment(s.document, fragment, target = kind == SameDocument.LINK) }
        }
        if (notify) NNIslands.documentChanged(s, if (replaces) "replace" else "push", events = kind == SameDocument.LINK)
        updateBack()
    }

    /** location.js's same-document navigations (`kind` "link": location.hash; "state": pushState/replaceState), any thread. */
    fun sameDocumentFromJS(url: String, kind: String, replace: Boolean) = main.post {
        pages.lastOrNull()?.let { sameDocument(it, url, if (kind == "state") SameDocument.STATE else SameDocument.LINK, replace, notify = false) }
    }

    /** history.go(delta) (any thread): `delta` entries through the pages' same-document entries (a page left shows its
     *  last one), a page at a time; a delta out of the history's range does nothing (HTML). Forward: `forwardBy`. */
    fun traverseFromJS(delta: Int, checked: Boolean = false): Boolean = main.post {
        if (!checked && guardTraversal(delta, user = false) { traverseFromJS(delta, checked = true) }) return@post // (navigate listeners first)
        navigationsCount.incrementAndGet()
        val behind = behind()
        if (delta > 0) { forwardBy(delta); return@post }
        if (delta == 0 || -delta > behind || traverseDocument(delta)) return@post
        var left = delta
        while (true) {
            val page = pages.lastOrNull() ?: return@post
            left += page.screen.documents.index + 1
            passing = left != 0 // (a page on the way: Chrome fires one popstate, for the destination entry)
            try {
                if (!back(documents = false, system = false, checked = true)) return@post // (the listeners answered once, above)
                endTransitions() // (the page below is the top now)
            } finally { passing = false }
            if (pages.lastOrNull() === page || left == 0 || traverseDocument(left)) return@post
        }
    }

    /** Main: `traverseFromJS` pops (`forwardBy`: opens) a page or shows an entry on the way to its destination entry:
     *  shown without popstate (location.js keeps the URL the traversal left for the destination's popstate and
     *  hashchange; iOS NNRouter.passing). */
    var passing = false

    /** The entries behind the one shown: the pages' same-document entries (a push not committed: the page below's entry
     *  is the current one), and ahead of it: the top page's, then the pages a back left (iOS NNRouter.reaches). Main. */
    private fun behind(): Int = pages.dropLast(1).sumOf { it.screen.documents.urls.size } + (pages.lastOrNull()?.screen?.documents?.index ?: 0) -
        (if (heldPush() != null) 1 else 0)
    private fun ahead(): Int = pages.lastOrNull()?.screen?.documents?.let { it.urls.size - 1 - it.index + forwardRoutes.sumOf { entry -> entry.documents.urls.size } } ?: 0

    /** A navigation to a new URL drops the entries forward of the one shown (as a browser's history does). Main. */
    private fun dropForwardDocuments(s: NNScreen) {
        val d = s.documents
        if (d.index + 1 < d.urls.size) s.documents = d.forwardDropped()
        allPages().firstOrNull { it.screen === s }?.let { p ->
            p.segmentEntries.keys.removeAll { it > d.index }
            p.segmentMotions.keys.removeAll { it > d.index }
            p.slotEntries.keys.removeAll { it > d.index }
        }
    }

    // Forward history across pages (next-conformance-2; iOS NNRouter.forwardRoutes): a page going back leaves its route
    // ahead; history.forward() / router.forward() opens it again as a navigation (Next restores the entry the same way
    // from its cache or the server: an intercepted URL is intercepted again from the page shown, its `Next-Url`). Any
    // other navigation drops what is ahead, as a browser's history does.
    private class Ahead(val documents: NNScreen.Documents, val setsTarget: Boolean, val switched: Boolean, val document: Boolean, val presentation: NNRoutePresentation?)
    private var restoring: Ahead? = null
    private val forwardRoutes = ArrayList<Ahead>() // (a switch: no slide; a new document; the presentation it had, the link's too)
    /** Main: `forward()` opens the entry ahead: its page is shown as a traversal (NNIslands.routeChanged: popstate, Next's
     *  "traverse"; Chrome), not a push (iOS NNRouter.forwarding). */
    var forwarding = false
        private set

    /** Main: the next entry: the top page's next same-document entry, else the page a back left. False: nothing ahead. */
    fun forward(): Boolean {
        navigationsCount.incrementAndGet()
        if (traverseDocument(1)) return true
        val ahead = forwardRoutes.removeLastOrNull() ?: return false
        val (route, switched, document) = Triple(ahead.documents.route.substringBefore('#'), ahead.switched, ahead.document)
        forwarding = true // (opened as it was: a slide, a layout link's switch, a GET form's document pushed where it was
        // submitted, not its path's tab or an in-place entry; iOS NNRouter.forward's entry)
        // (in the presentation it had: `Pair(true, null)` a normal entry, even of a route the config presents; iOS remembered)
        restoring = ahead
        try {
            open(route, replace = false, if (switched) Origin.LAYOUT else Origin.CODE, document = document, autoscroll = false, link = Pair(true, ahead.presentation))
        }
        finally { restoring = null; forwarding = false }
        return true
    }

    /** Main: router.forward(): the page's navigate listeners first (`guardTraversal`). */
    fun forwardGuarded() { if (!guardTraversal(1, user = false) { forward() }) forward() }

    /** Main: history.go(delta > 0): same-document entries, then pages ahead, one at a time (the pages on the way shown
     *  without popstate: `passing`); out of range: nothing. */
    private fun forwardBy(delta: Int) {
        if (delta > ahead()) return
        var left = delta
        while (true) {
            val page = pages.lastOrNull() ?: return
            if (traverseDocument(left)) return
            val d = page.screen.documents
            left -= d.urls.size - d.index
            passing = true // (its entries on the way: its last one, then the page ahead)
            try {
                if (d.index < d.urls.size - 1) traverseDocument(d.urls.size - 1 - d.index, slides = false)
                passing = left != 0
                if (!forward()) return
                endTransitions()
            } finally { passing = false }
            val shown = pages.lastOrNull()
            if (shown === page || left == 0) return
            shown?.let { passOver(it) }
        }
    }

    /** Main: `page`, which `forwardBy` opened on the way to another, is an entry of the history now, although nothing of
     *  it shows yet: what opens next goes on top of it, not in its place (`open` supersedes a navigation that waits). Its
     *  content shows with its page (`shownBelow`), not before the destination's. */
    private fun passOver(page: Page) {
        if (!page.awaitsCommit || page.segmentPending >= 0) return
        page.awaitsCommit = false
        page.pendingAs = null
        page.heldSince = 0L // (the pending indicator is the destination's)
        if (page.holding == null) page.holding = {} // (not among the pages shown until its first content)
    }

    /** Main: a page below the top mounted its islands on its own route: JS sees the top's again. */
    private fun topRoute() { pages.lastOrNull()?.let { NNIslands.routeChanged(it.screen, pop = false, events = false, traverse = true) } }

    /** Main: `page`'s first content came (or the islands it waited for). True: below another page (`passOver`), it shows
     *  where that page leaves it in view (under a route sheet), when a back reaches it, and not before the page above. */
    private fun shownBelow(page: Page): Boolean {
        page.holding = null
        if (pages.lastOrNull() === page || page !in pages) return false
        page.view.sheets.route?.showAtRest()
        topRoute()
        if (heldPush() == null && animating == null) applyVisibility() // (else when it commits, the slide ends)
        return true
    }

    /** Main: back (-1) or forward (1) between the top page's same-document entries: that entry's URL and scroll
     *  position, the `:target` of its fragment, popstate + hashchange; no new screen, no fetch. False when `delta`
     *  leaves them. */
    fun traverseDocument(delta: Int, slides: Boolean = true): Boolean {
        val page = pages.lastOrNull() ?: return false
        val s = page.screen
        if (page.replacing != null && page.segmentPending == s.documents.index && page.segmentApplied != page.segmentPending)
            supersedeSegment(page) // (a replace that waits: the entry it was to replace still shows, left as that one)
        val d = s.documents
        val i = d.index + delta
        if (i < 0 || i >= d.urls.size) return false
        endTransitions()
        s.documentScrolls[d.index] = page.view.page.scrollY
        actionVersion++
        s.documents = d.at(i)
        // an entry that renders another URL of the page (`pushInPlace`): that URL's page, rendered in place (the payload
        // held for it); a pushState / fragment entry renders what shows (Chrome: no request, no render)
        val route = d.routes[i].substringBefore('#')
        // across a segment entry (another page of the same layouts, `pushSegment`): its content swaps, scrolled with it
        val crossed = minOf(i, d.index) + 1..maxOf(i, d.index)
        if (crossed.any { page.segmentEntries.containsKey(it) }) traverseSegments(page, d.index, i, route,
            slides && Math.abs(delta) == 1 && !page.slotEntries.containsKey(crossed.first) &&
                NNSegmentSlide.animatesTraversal(page.segmentMotions[crossed.first]?.animation)) // a modal's sheet comes and goes by itself
        else {
            if (route != s.route.substringBefore('#')) showInPlace(page, route, traverse = true)
            page.view.page.scrollTo(0, s.documentScrolls[i] ?: 0)
        }
        applyTarget(s)
        NNIslands.documentChanged(s, "traverse", events = !passing)
        updateBack()
        return true
    }

    /** `:target` of the fragment of the entry `s` shows. */
    private fun applyTarget(s: NNScreen) {
        val url = s.documents.url
        val hash = url.indexOf('#')
        val fragment = if (hash < 0) null else try { java.net.URLDecoder.decode(url.substring(hash + 1).replace("+", "%2B"), "UTF-8") } catch (e: Exception) { url.substring(hash + 1) }
        NNCore.post { s.document.setTarget(fragment?.let { dev.nextnative.forms.NNFormsBridge.fragmentElement(s.document, it) }) }
    }

    /** history.length but the top page's same-document entries (location.js counts those). Any thread. */
    val historyLength: Int get() = screens.dropLast(1).sumOf { it.documents.urls.size - 1 } + screens.size

    /** `path` after next.config's redirects (chains, as a browser follows them): a route, or the absolute URL a rule
     *  leaves the app for (another origin, a server path outside basePath; `isRoute` false: opened outside the app, iOS
     *  NNRouter.destination). */
    private fun redirected(screen: NNScreen?, path: String): String {
        val routes = screen?.bundle?.manifest?.let { NNRoutes.of(it) } ?: return path
        var p = path
        for (i in 0 until 10) {
            val target = routes.redirect(p) ?: return p
            p = route(target, p) ?: return NNHttp.resolve(NNHttp.origin(screen.bundle)?.let { NNHttp.resolve(it, p) } ?: "http://nn.invalid$p", target)
        }
        return p
    }

    private fun isRoute(target: String) = target.startsWith("/")

    /** A link in view or pressed, `router.prefetch()` (any thread): its route is prefetched (NNPrefetch) for a navigation
     *  from `screen`. `link`: a link's (a web island's next/link too), none when the app turned links off (NNPrefetch.linksOn). */
    fun prefetch(screen: NNScreen, url: String, kind: NNPrefetch.Kind, urgent: Boolean, server: Boolean = false, viewport: Boolean = false, link: Boolean = server) {
        val target = prefetchTarget(screen, url, server) ?: return
        dev.nextnative.web.NNWebShell.near(screen.bundle, target)
        // (a link's (`server`: an element's href): not the page shown, Next's cache holds it from the page's own render, a
        // tap on it refreshes the page; router.prefetch() of it is asked, as Next's prefetchRoute; iOS)
        if (server && target == screen.route) return
        val k = if (link && !NNPrefetch.linksOn(screen.bundle)) NNPrefetch.Kind.OFF else kind // (OFF still tells dev's prewarmer)
        main.post { if (!screen.isDetached) NNPrefetch.prefetch(screen, target, k, urgent, viewport) }
    }

    /** Main: the page shown as `target`'s runtime prefetch base (NNPrefetch.Base, Next's renderTreeAtTimeOfPrefetch): the
     *  top page of the `children` chain with its payload, no modal, interception or kept slot (those ask for the whole
     *  route, as navigations do), sharing at least the root layout with `target`, without holes in the layouts above
     *  the first segment it does not share (iOS NNPrefetcher.base(for:)). */
    fun prefetchBase(screen: NNScreen, target: String): NNPrefetch.Base? {
        val payload = screen.payload?.takeIf { !it.isFallback } ?: return null
        val match = NNRoutes.of(screen.bundle.manifest).match(target) ?: return null
        val depth = prefetchReach(screen, target).takeIf { it in 1..match.page.segments.size + 1 } ?: return null
        if ((screen.shownRoute ?: screen.route) == target) return null
        // (not below a template.tsx, nor at a root layout: a root param's other value answers another document, asked whole)
        val marker = NNIntercepts.slotNode(payload.tree, "children", depth)?.takeIf { !NNRoutes.hasTemplate(it) && NNRoutes.topDepth(listOf(it)) == depth } ?: return null
        if (NNStreamSnapshots.pendingCount(payload.tree) != NNStreamSnapshots.pendingCount(listOf(marker))) return null
        return NNPrefetch.Base(match, depth)
    }

    /** Main: [sharedDepth] of the page shown, 0 when another is (iOS NNPrefetcher.reach). */
    fun prefetchReach(screen: NNScreen, target: String): Int =
        if (pages.lastOrNull()?.let { it.screen === screen && !it.isModal && it.sheetKey == null } == true) sharedDepth(screen, target) else 0

    /** Main: the depth of the first segment of `target` the page `screen` does not share (0: none is shared): a prefetch that
     *  starts there or above serves the navigation from it. */
    private fun sharedDepth(screen: NNScreen, target: String): Int {
        if (screen.interception != null || screen.keptSlot != null || screen.inPlaceInterception != null || !screen.hasShown) return 0
        val routes = NNRoutes.of(screen.bundle.manifest)
        val shown = screen.shownRoute ?: screen.route
        return if (routes.match(shown) == null || routes.match(target) == null || routes.awaitsServer(target)) 0 else segmentDepth(screen.bundle, shown, target)
    }

    /** What prefetched entry `e` shows: its payload, or an answer from a segment down laid over the layouts `over` shows
     *  (null without a boundary for it). */
    private fun laid(e: NNPrefetch.Entry, over: NNRoutePayload?): NNRoutePayload? {
        val p = e.payload ?: return null
        if (e.depth == 0) return p
        return over?.let { NNRoutes.graft(p, it, e.depth, boundaries = !e.linked) }?.also { it.fromNavigationCache = p.fromNavigationCache; it.isFallback = p.isFallback }
    }

    private fun prefetchTarget(screen: NNScreen, url: String, server: Boolean): String? {
        val path = route(url, screen.route, server)?.substringBefore('#') ?: return null // (the fragment is not the server's)
        return redirected(screen, path).takeIf(::isRoute)
    }

    /** The links a scan of `screen` found in view (main): viewport prefetches of links that left are canceled (iOS
     *  NNRouter.screen(_:linksInView:)). */
    fun linksInView(screen: NNScreen, urls: List<String>) {
        val routes = urls.mapNotNullTo(HashSet()) { prefetchTarget(screen, it, true) }
        val apply = Runnable { if (!screen.isDetached && top === screen) NNPrefetch.linksInView(routes) }
        // (at once on main: a prefetch waiting on this scan reads its job right after it, NNPrefetch.isCanceled)
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) apply.run() else main.post(apply)
    }

    /** `redirect()` in a page: push or replace (any thread). The redirect is that page's
     *  (iOS's rule): while another page is on top (a deep link pushed above a tab's first page that redirects, or a
     *  page of another tab's stack) it never replaces what is shown; the page follows it when it is shown again. */
    /** `answer`: the redirect answered a request and nothing of it renders (`follows`): the target of a navigation that has
     *  not shown takes its place, opened as it was; of a page that shows, see `slidesReplace`. */
    fun redirect(from: NNScreen, url: String, push: Boolean, answer: Boolean = false) = main.post {
        val below = pages.lastOrNull()?.screen !== from && allPages().any { it.screen === from }
        // the launch's first render runs before `start` puts its screen on the stack: followed there
        if (below || pages.isEmpty()) from.pendingRedirect = url to push
        else if (!from.isDetached) { // (the top, or a screen not on a stack yet: the launch's)
            val page = pages.last()
            val waits = answer && page.awaitsCommit && page.pendingAs != null &&
                (from.holdsOld || page.segmentPending == from.documents.index && page.segmentApplied != page.segmentPending)
            if (waits) navigate(from, url, page.pendingAs!!.endsWith(" replace"), answer = true,
                origin = if ((if (from.holdsOld) page.entry else page.segmentEntries[page.segmentPending]) == "switch") Origin.LAYOUT else Origin.CODE)
            else navigate(from, url, !push, answer = answer)
        }
    }

    /** nn-core, before `payload` renders into `screen`: it redirects to another page of the app and something shows
     *  meanwhile (the page itself, its loading state, the page a push leaves): nothing of it renders, as Chrome keeps the
     *  old page until the target's comes; followed (iOS NNRouter.render). */
    private fun follows(screen: NNScreen, payload: NNRoutePayload): Boolean {
        if (!screen.hasShown && !screen.holdsOld || screen.loadInterception != null) return false
        val r = NNNode.redirect(payload.tree) ?: return false
        val to = redirected(screen, route(r.url, screen.route)?.substringBefore('#') ?: return false)
        if (!isRoute(to) || to == screen.route) return false
        redirect(screen, r.url, r.mode == "push", answer = true)
        return true
    }

    /** A Server Action's redirect answered with the target's payload (Next's createRedirectRenderResult streams an
     *  app-relative target's RSC in the action's response): the navigation to that route shows it without a request of
     *  its own, as server-action-reducer renders the redirect's flight data (one round trip). Taken by the next `load`.
     *  iOS: NNRouter.handedPayload (lockstep). */
    @Volatile private var handedPayload: Triple<String, NNRoutePayload, Int>? = null
    /** Main: set while `navigate` opens the target of a Server Action's redirect after the action revalidated or called
     *  refresh(): a segment swap it starts renders its first answer from the root (SegmentSwap.refreshesAll; Next's
     *  FreshnessPolicy.RefreshAll), so the layouts the target shares with the page left show what the action wrote.
     *  iOS: NNRouter.opensRefreshingAll (lockstep). */
    private var opensRefreshingAll = false
    /** Main: the navigation being opened is router.experimental_gesturePush's: its screen's first load shows what the
     *  cache holds and asks for nothing (NNScreen.gesture; iOS NNRouter.pendingGesture). */
    private var opensGesture = false

    private fun blockedNavigation(url: String): Boolean {
        if (!NNBasePath.isJavaScriptURL(url)) return false
        NNIslands.log(3, "Next.js has blocked a javascript: URL as a security precaution.")
        return true
    }

    /** Another origin (any thread): a sign-in flow that returns to the app opens in the auth panel (NNAuthSheet),
     *  anything else outside the app (Chrome, another app). */
    fun openExternal(url: String) = main.post {
        if (blockedNavigation(url)) return@post
        val a = activity ?: return@post
        if (NNAuthSheet.open(a, url, NNHttp.origin(top?.bundle))) return@post
        view(a, url)
    }

    /** `url` for the system (Chrome, another app): http(s), mailto, tel and sms at once, any other scheme after a
     *  confirm, as Safari asks "Open in …?" (a link of user content opens no app at a tap; security-fetch-and-links F6;
     *  iOS Navigation/NNOpenOutside). Main. */
    private fun view(a: Activity, url: String) {
        val uri = Uri.parse(url)
        fun go() { try { a.startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (e: Exception) { Log.w(TAG, "cannot open ${dev.nextnative.model.NNOrigin.redacted(url)}: ${e.javaClass.simpleName}") } }
        val scheme = uri.scheme?.lowercase()
        if (scheme in setOf("javascript", "data", "blob", "about", "file", "content", "intent")) return // no app's (MAIN: ActivityNotFound / FileUriExposed; content: our providers', intent: Chrome's syntax, no app's scheme)
        if (scheme == "https" && NNUniversalLinks.covers(url)) { NNUniversalLinks.openOutside(a, url); return } // (else App Links hand it back)
        if (scheme in setOf("http", "https", "mailto", "tel", "sms")) return go()
        val night = (a.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        android.app.AlertDialog.Builder(a, if (night) android.R.style.Theme_DeviceDefault_Dialog_Alert else android.R.style.Theme_DeviceDefault_Light_Dialog_Alert)
            .setTitle("Open in another app?").setMessage(url.take(200))
            .setNegativeButton(android.R.string.cancel, null).setPositiveButton("Open") { _, _ -> go() }.show()
    }

    /** Runs `r` on main (any thread). */
    fun onMain(r: () -> Unit) { main.post(r) }

    /** A toast with a constraint-validation message (Chrome shows a bubble under the field). */
    fun report(message: String) = main.post { activity?.let { Toast.makeText(it, message, Toast.LENGTH_SHORT).show() } }

    /** The route a link of the app's scheme opens (iOS NNDeepLink): `nn-<application id>://product/77?x#a` →
     *  `/product/77?x#a`, `nn-<application id>://` → `/`; an https link of the app's domains (NNUniversalLinks) the same
     *  way; null for other URLs (and a link of the app's domains it does not open). */
    fun deepLinkRoute(uri: android.net.Uri?, packageName: String): String? {
        val url = uri?.toString() ?: return null
        val path = NNRoutes.deepLinkPath(url, "nn-$packageName")
            ?: (NNUniversalLinks.match(url) as? dev.nextnative.nav.NNLinkRules.Match.Path)?.path ?: return null
        val hash = path.indexOf('#')
        return route(NNBasePath.routeIfBelow(if (hash < 0) path else path.substring(0, hash)), "/")?.let { if (hash < 0) it else it + path.substring(hash) }
    }

    /** The entry `s` shows is at `#raw` (a deep link's fragment): the URL carries it and the screen scrolls to its element
     *  after a render shows it (pendingFragment), `:target` as for a link (iOS NNPage.opens(at:)). */
    fun opensAt(s: NNScreen, raw: String, setsTarget: Boolean = true) {
        s.documents = s.documents.replacing("${s.documents.url.substringBefore('#')}#$raw")
        val fragment = try { java.net.URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { raw }
        if (fragment.isNotEmpty()) { s.fragmentSetsTarget = setsTarget; s.pendingFragment = fragment }
        NNIslands.documentChanged(s, "replace", events = false) // (JS hears the fragment)
    }

    /** A deep link while the app runs (MainActivity.onNewIntent; iOS NNRouter.openDeepLink). With app tab mechanics the
     *  route opens in the tab it belongs to (its href or `match`), as a cold launch opens it: a tab's first page shows
     *  that tab at its first screen; a page of another tab switches to that tab and is pushed on its stack (no slide: the
     *  switch shows it). Otherwise a push on the visible stack. Either way a new history entry of its URL's full page (a
     *  hard navigation: no modal route intercepts it, a link to the page below does not pop; a deep link to the URL a
     *  modal route shows opens that full page above it); the URL shown already loads again as a new document (`reload`).
     *  A `#fragment`: the screen opened scrolls to its element (opensAt). Main. */
    fun openDeepLink(route: String) {
        val hash = route.indexOf('#')
        if (hash < 0) return openDeepLinkRoute(route)
        openDeepLinkRoute(route.substring(0, hash))
        pages.lastOrNull()?.screen?.let { opensAt(it, route.substring(hash + 1)) }
    }

    private fun openDeepLinkRoute(route: String) {
        val top = pages.lastOrNull() ?: return
        val target = redirected(top.screen, route).takeIf(::isRoute) ?: run { openExternal(redirected(top.screen, route)); return }
        // a route presented `overInitial` (SPEC §10.6a): presented over the page shown, as a soft navigation
        if (NNRoutePresentation.configured(top.screen.bundle.manifest, target)?.overInitial == true) {
            endTransitions()
            return open(target, replace = false, Origin.CODE)
        }
        if (target == top.screen.route && !top.isModal && top.screen.slotEntry == null) return reload(top.screen)
        endTransitions()
        dropForwardDocuments(top.screen)
        val tabs = top.screen.tabs
        if (tabs != null) {
            val p = NNTabMatch.tabPath(target)
            val first = tabs.indexOfFirst { NNTabMatch.tabPath(it.href) == p }
            // (`link`: other search params than the tab's first page shows open it at the link's, as a link does: iOS
            // openDeepLink → showTab's popToRoot + replaceTabRoot; NAV-13 by a deep link)
            if (first >= 0) return selectTab(tabs, first, target, link = true)
            val owner = NNTabMatch.current(target, tabs)
            val current = currentTab ?: pages.getOrNull(outer)?.screen?.route?.let { r -> NNTabMatch.current(r, tabs)?.let { tabs[it].href } }
            if (owner != null && tabs[owner].href != current) {
                selectTab(tabs, owner, tabs[owner].href)
                if (pages.lastOrNull()?.screen?.route != target) push(target, replace = false, animated = false)
                return
            }
        }
        open(target, replace = false, Origin.CODE, hard = true)
    }

    /** Main: a tab's first page selects that tab; anything else pushes (with a slide from page content and code) or
     *  switches (a layout's link) on the visible stack. `hard`: a deep link (no interception, no pop to the page below).
     *  `types`: the navigation's view transition types (next/link's `transitionTypes`, render/NNViewTransition).
     *  `caller`: the screen whose island made next/navigation's call, `callerSwap` the segment swap that had run there.
     *  `answer`: a redirect's target (`follows`). */
    private fun open(path: String, replace: Boolean, origin: Origin, hard: Boolean = false, types: List<String> = emptyList(),
                     caller: NNScreen? = null, scroll: Boolean = true, autoscroll: Boolean = true, document: Boolean = false,
                     link: Pair<Boolean, NNRoutePresentation?>? = null, callerSwap: NNScreen.SegmentSwap? = null, plainLink: Boolean = false, answer: Boolean = false) {
        // (a redirect of a navigation that has not shown: the same navigation's end, none of a new one's ways back or aside)
        val opens = !replace && !(answer && pages.lastOrNull()?.let { it.awaitsCommit && it.pendingAs != null } == true)
        // Next's scroll after a soft navigation (not a deep link's new document, not forward: history keeps its offset)
        val rule = autoscroll && !hard && !forwarding
        endTransitions(keepTabSwitch = origin == Origin.TAB) // (a tap on another tab starts from what shows)
        pages.lastOrNull()?.takeIf { it.awaitsCommit }?.let {
            when {
                // a segment entry whose swap has not shown (one document, `pushSegment`): Next never committed it, so this
                // navigation supersedes it (push-then-replace: the replace is of the entry before it), as a pushed page
                // below; the same navigation asked again meanwhile keeps it (one request)
                it.segmentPending >= 0 && it.segmentPending == it.screen.documents.index -> {
                    if (!hard && it.pendingAs == "$path ${if (replace) "replace" else "push"}") return
                    // a call after its swap ran (its own island's while it renders, a client redirect(), an effect's): as
                    // a pushed page's own call below, it commits and this goes on from it (main applies the swap later)
                    if (callerSwap != null && callerSwap === it.segmentSwap) {
                        it.segmentPending = -1
                        it.pendingAs = null
                        it.holding = null
                        if (inPlaceWait?.first === it.screen) inPlaceWait = null
                        it.awaitsCommit = false
                    } else supersedeSegment(it)
                }
                // another URL of the page shown, not shown yet: the page itself, never superseded; its wait ends with
                // this navigation's
                inPlaceWait?.first === it.screen -> { inPlaceWait = null; it.awaitsCommit = false }
                // its own island's call (a guard's effect, a client redirect() while it renders, a push from an effect):
                // React rendered the page, which Next commits before its effects run: it commits, this goes on from it
                it.screen === caller -> it.commit?.invoke()
                // the same navigation again while it waits (a client redirect() runs on each of React's render attempts:
                // Chrome's router asks once; a navigation repeated during its wait): it stays, one request (Next's single
                // fetch), not superseded by a copy of itself
                !hard && it.pendingAs == "$path ${if (replace) "replace" else "push"}" -> return
                // pushed (or replacing) by a navigation that has not committed (nothing of it shown yet, or held for an
                // island): Next never wrote that entry's history, this navigation supersedes it (history.length as on
                // the web): Next's push-then-replace from the page below, native input
                !it.isModal && pages.size > 1 -> {
                    superseding = true // (the waiting navigations end with the one that takes its place)
                    try { remove(it) } finally { superseding = false }
                }
                else -> it.awaitsCommit = false // a modal not shown yet: left, its wait ends with this navigation's
            }
        }
        val current = pages.lastOrNull() ?: return
        // Reselecting the active tab at its root only scrolls. Let selectTab decide before a
        // same-path push would add a history entry and discard an in-flight action.
        if (opens && origin == Origin.TAB && path == shownTab) current.screen.tabs?.let { tabs ->
            val tab = tabs.indexOfFirst { it.href == path }
            if (tab >= 0) return selectTab(tabs, tab, path, animated = true)
        }
        actionVersion++
        // a GET form's submission (`document`): a new document, a pushed page rendered from scratch, also for the page's
        // own path or URL (a search form on its results page; SPEC's form row; iOS NNRouter.navigate `document`)
        if (document && !replace && !current.isModal) {
            if (!forwarding) forwardRoutes.clear()
            return push(path, replace = false, animated = true, hard = true, scroll = scroll, autoscroll = autoscroll)
        }
        // a plain `<a>` (not next/link's) to the URL shown: the browser loads it as a new document, HTML's same-URL
        // navigation replacing the entry (shadcn's chatbot template's `<a href="/">` New Chat starts an empty chat,
        // chatbot-template-compat): the page reloads, as iOS NNRouter.go `plainLink`
        if (plainLink && !hard && path == current.screen.route && origin != Origin.TAB && !current.isModal && current.screen.slotEntry == null)
            return reload(current.screen)
        // a link / router.push / replace / an action's redirect to the URL shown: Next renders it again in the same entry
        // (HistoryUpdater's replaceState), as iOS NNRouter.go; not the bar's tab shown (app tab mechanics below: at its
        // first page it scrolls to the top, as iOS's tab item takes selectTab first)
        if (!hard && path == current.screen.route && origin != Origin.TAB) return refresh(current.screen, pageOnly = true)
        NNPrefetch.linksInView(setOf(path)) // the page's links unmount: their viewport prefetches are canceled (Next), not this route's
        if (!forwarding) forwardRoutes.clear() // (a new navigation: nothing ahead any more)
        if (opens && !hard) { // modal routes: a soft navigation an intercepting route catches from the current page's nextUrl
            val base = current.screen.modalBase ?: current.screen.payload
            val i = NNIntercepts.intercept(current.screen.bundle.manifest, path, current.screen.nextUrl)
            if (i != null && base != null && NNIntercepts.slotNode(base.tree, i.slot, i.depth) != null) {
                // (Next's @modal keeps its page sheet unless the config or the link names the route: then that style)
                val presentation = presentationOf(current, path, link)
                // the page shown keeps its layouts and islands, the slot swapped in place (iOS's model): a slot entry
                if (presentation == null && slotEntryFits(current, i)) { pushSlot(current, path, i); return }
                pushModal(path, i, current, base, presentation)
                return
            }
            // a route the config (`routes`) or the link (data-native-presentation) presents (SPEC §10.6a)
            presentationOf(current, path, link)?.let { if (pushPresented(path, it, current)) return }
        }
        // an interception outside a slot: the interception route's page in place of the URL's (a normal page); also on
        // router.replace(), caught from the replaced page's nextUrl, the Next-Url its request sends (as Next's router)
        val inPlaceRule = if (!hard) NNIntercepts.intercept(current.screen.bundle.manifest, path, current.screen.nextUrl, inPlace = true) else null
        // a link to the route right below goes back (§10.4: a pop with its transition, as iOS), unless an overlay is open
        // or the app has parallel slots (the new entry keeps what they show now, the one below shows what they showed then);
        // a navigation, so its view transition plays with the link's types (Chrome's `← Gallery`), as iOS NNRouter.go;
        // not from a later same-document entry of the page (pushState, other search params, a fragment): the pop would
        // drop those entries, which the web's new entry keeps behind it (back returns to them)
        val routes = NNRoutes.of(current.screen.bundle.manifest)
        // (nor to a page the proxy served as another page: a signed-out landing at the URL of the signed-in page a login's
        // router.push("/") asks for is what that request got, not what this one gets: the page shown stays until the
        // answer, as on the web; iOS NNRouter.go)
        if (opens && !hard && inPlaceRule == null && pages.size >= 2 &&
            NNRoutePresentation.linkReturns(path, pages[pages.size - 2].screen.route, pages[pages.size - 2].screen.documents.url) &&
            pages[pages.size - 2].screen.payload?.proxyChoseAnotherPage != true && !routes.proxyChoseAnotherPage(path) && current.screen.documents.index == 0 && current.view.sheets.overlayTop == null &&
            current.screen.document.overlays.openCount == 0 && routes.slotHosts == null &&
            !linkBackWaits(pages[pages.size - 2].screen, path, current.screen.nextUrl)) {
            val below = pages[pages.size - 2].screen
            val depth = sharedDepth(current.screen, path)
            back(documents = false, types = types, system = false)
            NNIslands.renewBfcache(below) // (a fresh navigation in Next: new bfcacheIds)
            askAgain(below, path, current.screen.nextUrl, depth)
            return
        }
        // a link to the entry right below a segment entry of the page (one document): back to it, as to a page below
        val docs = current.screen.documents
        // (unless it waits, as a page below does: `linkBackWaits` at the depth the entries differ; a segment push then;
        // nor when the proxy served that URL as another page, as for a page below: Edge's login, a segment entry over the
        // landing at `/`, then router.push("/") once signed in)
        if (opens && !hard && inPlaceRule == null && docs.index > 0 && current.segmentEntries.containsKey(docs.index) &&
            NNRoutePresentation.linkReturns(path, docs.routes[docs.index - 1], docs.urls[docs.index - 1]) && !routes.proxyChoseAnotherPage(path) &&
            current.view.sheets.overlayTop == null && current.screen.document.overlays.openCount == 0 &&
            !linkBackWaits(current.screen, path, current.screen.nextUrl, segmentDepth(current.screen.bundle, current.screen.shownRoute ?: current.screen.route, path))) {
            val s = current.screen
            if (current.slotEntries.containsKey(docs.index)) { traverseDocument(-1); return } // (the modal closes, the page stays)
            val depth = segmentDepth(s.bundle, s.shownRoute ?: s.route, path)
            val from = s.nextUrl // (the entry left: its Next-Url)
            traverseDocument(-1)
            // a fresh navigation in Next (new bfcacheIds) that shows the entry below again: its islands' ids are new
            // (iOS NNRouter.go; posted after traverseSegments' restore)
            NNCore.post { if (!s.isDetached) s.document.root?.let { r -> dev.nextnative.forms.NNFormsBridge.segmentAt(r, depth) }?.let { NNIslands.renewSegment(s, it) } }
            askAgain(s, path, from, depth, segment = true)
            return
        }
        // next-native.config.json `bench`: the screen mark of a navigation to another URL (not back to the one below)
        if (path != current.screen.route && NNLaunch.bench) NNScreenMarks.start(current.screen.bundle, path, sharedDepth(current.screen, path))
        // another URL of the page shown (other search params: a search field, a filter, a sort, a page of results):
        // router.replace() replaces the entry, a push adds one, both in the same screen (iOS NNRouter.showInPlace)
        if (!hard && inPlaceRule == null && current.screen.interception == null && current.screen.inPlaceInterception == null &&
            current.screen.keptSlot == null && current.screen.slotEntry == null && NNTabMatch.pathOf(path) == NNTabMatch.pathOf(current.screen.route)) return if (replace) replaceInPlace(current, path, rule && scroll) else pushInPlace(current, path, rule && scroll)
        val tabs = current.screen.tabs
        if (tabs != null && opens) {
            val p = NNTabMatch.tabPath(path)
            // a tab's first page selects that tab (app tab mechanics: a modal stays with the tab it was opened in)
            val tab = tabs.indexOfFirst { NNTabMatch.tabPath(it.href) == p }
            val root = pages.getOrNull(outer)?.screen?.route
            // (a link to the shown tab's first page with other search params from a page above it: a new entry of that
            // URL, as iOS NNRouter.go and the web)
            if (tab >= 0 && !(origin != Origin.TAB && tabs[tab].href == shownTab && pages.size > outer + 1 && root != null &&
                    root != path && NNTabMatch.tabPath(root) == p)) { selectTab(tabs, tab, path, link = origin != Origin.TAB, animated = origin == Origin.TAB); return }
            if (currentTab == null) currentTab = NNTabMatch.current(current.screen.route, tabs)?.let { tabs[it].href }
        }
        if (opens && !hard) {
            // from a modal (or a page that kept one): the next page keeps it where its slot has no page (the web's
            // `__DEFAULT__`), in place; in a tab section too (another page of the same tab). Not a hard navigation (a
            // deep link): a new document, its URL's full page with the slot's default (iOS: the slot parked in slotSwaps)
            val kept = current.screen.interception ?: current.screen.keptSlot ?: current.screen.slotEntry
            val from = current.screen.payload
            if (kept != null && from != null && inPlaceRule == null) {
                push(path, replace = false, animated = false, keep = kept to from, types = types, scroll = scroll, autoscroll = rule)
                return
            }
        }
        // parallel slots (route table `slots`): the new page keeps what this one's slots show where it has no page for
        // them (`__DEFAULT__`); below a layout whose slots have pages of their own, in place (a slot changes, as on the web).
        // A hard navigation (a deep link: a new document) shows the slots' defaults (iOS NNRouter.open: `!hard`).
        val keepSlots = current.screen.payload.takeIf { !hard && routes.slotHosts != null && current.screen.interception == null }
        val inSlotHost = keepSlots != null && slotHost(routes, current.screen.route, path)
        val slides = (origin == Origin.CONTENT || origin == Origin.CODE) && (!replace || slidesReplace(current, path, answer))
        // another page under the same layouts: the first segment they do not share swaps in the same document (SPEC §10.4)
        if (!hard && inPlaceRule == null) segmentDepthFor(current, path, types)?.let { depth ->
            // Slots inside the exchanged subtree travel with it. A named page
            // above it can follow in place when both entries have that slot.
            if (keepSlots != null) {
                val slots = routes.followingSlots(path, depth) ?: return@let
                if (routes.followingSlots(current.screen.route, depth) != slots) return@let
            }
            pushSegment(current, path, replace, animated = slides, autoscroll = rule, scroll = scroll, depth = depth)
            return
        }
        push(path, replace, animated = !inSlotHost && slides, keepSlots = keepSlots, types = types,
            inPlaceRule = inPlaceRule, hard = hard, scroll = scroll, autoscroll = rule)
    }

    /** Whether `path` in the place of `current`'s entry is another page taking the place of one the user sees: it comes in
     *  as a push does (React Navigation's `replace`), leaving no back step. Not to a tab's first page (a tab switch never
     *  slides), from an error page, in a modal or presented page, nor as the `answer` of a navigation whose loading state
     *  or first rows show (it slid in already). iOS: NNRouter.slidesReplace. Main. */
    private fun slidesReplace(current: Page, path: String, answer: Boolean): Boolean {
        val s = current.screen
        val p = NNTabMatch.tabPath(path)
        return s.hasShown && s.source != "error" && !current.isModal && !current.isPresented && s.slotEntry == null && s.keptSlot == null &&
            s.tabs?.any { NNTabMatch.tabPath(it.href) == p } != true && (!answer || s.payload?.let { it.isComplete && it.isPartial != true } == true)
    }

    /** Whether the first segment `to` does not share with `from` is directly below a layout whose parallel slots have
     *  pages of their own (iOS NNRouter.slotHost): the navigation changes that layout's slots. */
    private fun slotHost(routes: NNRoutes, from: String, to: String): Boolean {
        val hosts = routes.slotHosts ?: return false
        val a = routes.match(to) ?: return false
        val b = routes.match(from) ?: return false
        fun chain(m: NNRoutes.Match) = m.page.segments.zip(m.segments.take(m.page.segments.size) + List(maxOf(0, m.page.segments.size - m.segments.size)) { "" })
            .map { "${it.first}=${it.second}" } + (if (m.page.slot == null) "__PAGE__" else "__DEFAULT__")
        val ca = chain(a)
        val cb = chain(b)
        var k = 0
        while (k < ca.size && k < cb.size && ca[k] == cb[k]) k++
        if (k >= ca.size) k = ca.size - 1 // the same chain (two pages of one slot's host, `@team/members` → `@stats/visitors`): its last segment
        return a.page.segments.take(k).joinToString("/") in hosts
    }

    /** Main: `path` (the page shown, other search params) replaces its URL in the same screen (the entry's place in the
     *  history: its earlier same-document entries stay). */
    private fun replaceInPlace(page: Page, path: String, scroll: Boolean) {
        if (scroll) page.screen.segmentScroll = NNScreen.SegmentScroll(segmentDepth(page.screen.bundle, page.screen.route, path), null)
        page.screen.documents = page.screen.documents.replacing(path, path)
        showInPlace(page, path)
    }

    /** Main: `path` (the page shown, other search params) as a new entry of the same screen: a same-document entry whose
     *  URL is another of the page's (back and forward re-render it in place: `traverseDocument`), scrolled by Next's rule
     *  once its answer renders (`scroll`; NNScreen.segmentScroll). */
    private fun pushInPlace(page: Page, path: String, scroll: Boolean) {
        val s = page.screen
        dropForwardDocuments(s)
        val d = s.documents
        s.documentScrolls[d.index] = page.view.page.scrollY
        if (scroll) s.segmentScroll = NNScreen.SegmentScroll(segmentDepth(s.bundle, s.route, path), null)
        s.documents = d.pushing(path, path)
        showInPlace(page, path)
        updateBack()
    }

    /** The depth of the first route segment `to` does not share with `from` (root layout 0, its child 1…; the page for
     *  other search params: iOS NNSegmentPath.divergence), 1 (the root layout's child) when either has no page. */
    private fun segmentDepth(bundle: NNBundle, from: String, to: String): Int {
        val routes = NNRoutes.of(bundle.manifest)
        fun chain(m: NNRoutes.Match) = m.page.segments.map { dir ->
            if (dir.startsWith("[")) "$dir=${m.params[dir.trim('[', ']').removePrefix("...")]}" else dir
        } + (if (m.page.slot == null) "__PAGE__" else "__DEFAULT__")
        // a URL the route table does not place (a proxy's rewrite, a page it lacks): the root layout's child, as iOS
        // (NNRouter.depth(to:from:)); the root layout and its islands stay (the swap renders the whole tree when the
        // answer's boundary there holds another root layout's <html>); one only the server places (NNRoutes.awaitsServer:
        // a locale switch through the proxy) too, until it answers
        if (routes.awaitsServer(to) || routes.awaitsServer(from)) return 1
        val a = chain(routes.match(to) ?: return 1)
        val b = chain(routes.match(from) ?: return 1)
        var k = 0
        while (k < a.size && k < b.size && a[k] == b[k]) k++
        return if (k < a.size || k < b.size) k + 1 else a.size
    }

    // ---- route segments (SPEC §10.4: one document per stack, as iOS's NNRouter) -----------------------------------------
    // A navigation to another page under the same layouts (a link in page content or a layout, router.push / replace, an
    // action's redirect) is a same-document entry of the screen shown, not a new screen: only the first route segment the
    // two routes do not share swaps (NNScreen.swapSegment), so the layouts above keep their views and their islands'
    // state, and what shows at once (a prefetch, the bundle's prerender, a loading state, a shared App Shell) shows in
    // place. What it replaced is parked with its islands mounted (on the route they had) under the new entry; back (the
    // button, the gesture, router.back(), a link to the entry below) puts it in again (NNScreen.restoreSegment), forward
    // renders the entry again from the payload held for it. A push slides the swapped segment only (NNSegmentSlide); a
    // layout's link switches without a slide. A new screen as before for: modal routes, independent parallel slots, view
    // transitions, hard navigations and GET forms, another deployment's page, a page Next's back/forward cache keeps.

    /** Off: a new screen per page (intent extra `NNSegmentNavigation` false, measurements). */
    @Volatile var segmentNavigation = true

    /** The depth `path` swaps at as a segment entry of `current`, null: a new screen. Main. */
    private fun segmentDepthFor(current: Page, path: String, types: List<String>): Int? {
        if (!segmentNavigation) return null
        val s = current.screen
        if (current.isModal || current.rebuild || current.lostInterception || current.sheetKey != null || s.interception != null ||
            s.keptSlot != null || s.inPlaceInterception != null || s.slotEntry != null || s.isDetached || !s.hasShown || s.payload == null) return null
        if (pageBundle(current) !== s.bundle) return null
        if (types.isNotEmpty() || dev.nextnative.render.NNViewTransition.enabled && dev.nextnative.flight.FlightTreeBuilder.viewTransitionsSeen) return null
        if (kept?.kept?.any { it.first == NNBackForwardCache.key(path) } == true) return null // (its kept page shows: showKept)
        return segmentDepth(s.bundle, s.shownRoute ?: s.route, path).takeIf { it >= 1 }
    }

    /** Main: `path` as a segment entry of `page` (a new entry, or in place of the current one: `replace`, or the entry of a
     *  segment navigation whose answer has not shown yet, which Next never committed), its content swapped at `depth`. */
    private fun pushSegment(page: Page, path: String, replace: Boolean, animated: Boolean, autoscroll: Boolean, scroll: Boolean, depth: Int) {
        val s = page.screen
        val refreshesAll = opensRefreshingAll
        s.gesture = opensGesture
        val supersedes = page.segmentPending >= 0 && page.segmentPending == s.documents.index
        page.heldSince = 0L // (an earlier entry's hold that never showed: watchPending below times this one)
        if (!replace && !supersedes) dropForwardDocuments(s)
        val d = s.documents
        page.replacing = if (replace && !supersedes) Triple(d.url, d.route, page.segmentEntries[d.index]) else null
        s.documentScrolls[d.index] = page.view.page.scrollY
        s.documents = if (replace || supersedes) d.replacing(path, path) else d.pushing(path, path)
        val index = s.documents.index
        page.segmentEntries.keys.removeAll { it > index } // (the entries ahead went)
        page.segmentMotions.keys.removeAll { it > index }
        page.slotEntries.keys.removeAll { it >= index }
        if (index > 0) page.segmentEntries[index] = if (animated) "push" else if (replace || supersedes) page.segmentEntries[index] ?: "push" else "switch"
        val leaving = s.shownRoute ?: s.route
        segmentRoute(s, path)
        page.awaitsCommit = true
        page.pendingAs = "$path ${if (replace) "replace" else "push"}"
        inPlaceWait = s to path
        page.segmentPending = index
        page.segmentApplied = -1
        page.segmentSwap = null
        s.segmentScroll = if (autoscroll) NNScreen.SegmentScroll(depth, null, keep = !scroll) else null
        val v = viewport
        val prefetched = NNPrefetch.ready(path, s.nextUrl, s.bundle, depth)
        val awaits = prefetched == null && awaitFull(s, path, s.nextUrl, v, depth)
        val slides = animated && page.view.width > 0 && !dev.nextnative.render.NNGlimmBand.covers // (not under glimm's curtain: the route swaps)
        var slide: NNSegmentSlide? = null
        var early: NNSegmentSlide? = null // (pictured below, after the swap is on its way: main draws while nn-core renders)
        // a page Next's back/forward cache kept (left by going back, swapped at the same depth): its segment again, with
        // its state, the navigation's complete payload rendered over it (iOS's kept content)
        // (a kept or lent segment shows at once only when the navigation has something to show: `navigationWaits`)
        val waits = navigationWaits(s.bundle, path, s.nextUrl, depth)
        // (a navigation that waits: its kept segment goes in with the answer, its state kept, `held` below; iOS NNRouter.mount)
        val held = if (waits && !replace) takeKeptSegment(s, path)?.let { k -> if (k.parked.depth == depth) k else { NNCore.post { s.freeParked(k.parked) }; null } } else null
        (if (waits) null else takeKeptSegment(s, path))?.let { k ->
            if (k.parked.depth == depth && !replace) {
                endSegmentSlide()
                val kslide = if (slides) NNSegmentSlide(page.view, forward = true, s.canvasColor).takeIf { it.captureOld() } else null
                segmentSlide = kslide
                val kdone = { _: Int, a: FloatArray?, b: FloatArray? -> NNTapFrames.pushShown(path, s.source); segmentShown(page, path, kslide, a, b, push = true) }
                NNCore.post {
                    if (s.isDetached || s.route != path) { s.freeParked(k.parked); return@post }
                    holdShown(s, leaving)
                    if (!showKeptSegment(s, k, index, 0f, kdone, v)) { s.prepareSwap(NNScreen.SegmentSwap(depth, park = true, index = index, leaving = leaving, done = kdone, refreshesAll = refreshesAll)); s.source = "none"; load(s, v, prefetched, awaitFull = awaits) }
                }
                NNIslands.routeChanged(s, pop = false)
                updateBack()
                return
            }
            NNCore.post { s.freeParked(k.parked) }
        }
        lateinit var swap: NNScreen.SegmentSwap
        swap = NNScreen.SegmentSwap(depth, park = !replace, index = index, leaving = leaving, refreshesAll = refreshesAll,
            done = { _, a, b ->
                // (no swap to show: the whole tree rendered, `beforeApply` never ran; the early picture goes)
                if (slide == null) early?.let { e -> early = null; if (segmentSlide === e) endSegmentSlide() }
                segmentShown(page, path, slide, a, b, push = true)
            },
            afterApply = { a ->
                if (page.segmentSwap === swap) {
                    page.segmentApplied = index
                    page.segmentMotions[index] = Page.SegmentMotion(s.swapMotion, s.swapBackSwipe)
                }
                heldShown(page, path, depth)
                // committed now, as Next commits when the destination renders (its own islands' calls go on from it),
                // unless an island of it waits outside every Suspense boundary: then when that one commits
                // (`holdsChanged`; the slide's picture of what goes stays up meanwhile, as Chrome keeps the old page)
                val commit = {
                    page.holding = null
                    if (page.segmentPending == index && s.route == path) { page.segmentPending = -1; page.pendingAs = null; inPlaceShown(s, path) }
                    slide?.let { startSlide(page, it, a, null) }
                    NNTapFrames.pushShown(path, s.source)
                    if (pages.lastOrNull() === page) topChanged(s)
                }
                if (s.heldIslands.isEmpty()) commit() else page.holding = commit
            },
            beforeApply = if (!slides) null else { _ ->
                val e = early
                early = null
                if (pages.lastOrNull() === page && s.route == path) {
                    if (e != null && segmentSlide === e) { e.show(); slide = e }
                    else {
                        endSegmentSlide()
                        slide = NNSegmentSlide(page.view, forward = true, s.canvasColor).takeIf { it.captureOld() }?.also { segmentSlide = it }
                    }
                } else if (e != null && segmentSlide === e) endSegmentSlide()
            })
        page.segmentSwap = swap
        val lends = !replace && held == null && keptSegments(s.bundle).let { it.entries > 1 && it.isKept(NNBackForwardCache.key(path)) }
        val traversal = forwarding
        NNCore.post {
            if (s.isDetached || s.route != path) { held?.let { s.freeParked(it.parked) }; return@post }
            s.suspenseFrom = dev.nextnative.dom.NNSuspense.chain(s.document.root) // (dom/NNSuspense.isNew)
            holdShown(s, leaving)
            dropKeptOnAnswer(s)
            val kdone = { _: Int, a: FloatArray?, b: FloatArray? -> NNTapFrames.pushShown(path, s.source); segmentShown(page, path, null, a, b, push = true) }
            // a page further down Next still keeps (a link from page 4 to page 2: one React state per page; iOS
            // NNRouter.takeKept `lending`): the segment parked for it under the entry above it, with its state (that entry
            // renders again when shown: the restore below finds nothing parked there); a navigation that waits shows it
            // with its answer (`keptOnAnswer`)
            val k = held ?: if (lends) lentSegment(s, path, depth, index) else null
            if (k != null && !waits && showKeptSegment(s, k, index, 0f, kdone, v)) {
                NNIslands.routeChanged(s, pop = false)
                return@post
            }
            if (k != null && waits) s.keptOnAnswer = NNScreen.KeptOnAnswer(path, put = { error ->
                if (error || !s.restoreSegment(k.parked, keepAt = index, scrollY = 0f, done = kdone)) { s.freeParked(k.parked); s.prepareSwap(swap) } else {
                    k.parked.elements().forEach { NNIslands.renewSegment(s, it) }
                    s.restoredState = true
                    s.keptStateInBoundaries = keptState(k.parked.payload, k.parked.depth)
                    s.heldPayloads.remove(path.substringBefore('#'))
                }
            }, drop = { s.freeParked(k.parked) }) else s.prepareSwap(swap)
            s.source = "none"
            // what next/navigation reports (the URL, its params, JS history) moves when the entry's first payload goes in
            // (`show`): a push with nothing to show at once keeps the page shown's until its answer, as Next commits a
            // navigation when its destination renders (iOS NNPage.heldMount: didShow then). Before, a blocked push to
            // another root param read the new URL, and a proxy-rewritten URL published params {} until its answer
            s.announce = path
            s.announcesTraversal = traversal
            load(s, v, prefetched, awaitFull = awaits)
        }
        if (prefetched == null || held != null) watchPending(page, path, depth) { page.segmentPending == index && page.segmentApplied != index && s.route == path }
        updateBack()
        if (slides) { // (the swap's transaction applies after this main task: the page still shows what goes)
            endSegmentSlide()
            early = NNSegmentSlide(page.view, forward = true, s.canvasColor).takeIf { it.captureOld(show = false) }?.also { segmentSlide = it }
        }
    }

    /** Main: `s` shows `route` as a segment entry: its route and the `Next-Url` its navigations send (intercepting
     *  routes match it: Next's computeChangedPath of the page shown), as a pushed screen's would be. */
    private fun segmentRoute(s: NNScreen, route: String) {
        s.route = route
        s.nextUrl = route.substringBefore('?').substringBefore('#')
    }

    /** Main: `page`'s segment entry whose swap has not shown goes (a later navigation supersedes it): the entry before
     *  it is the current one again (its content still shows), nothing ahead. */
    private fun supersedeSegment(page: Page) {
        val s = page.screen
        val d = s.documents
        val i = d.index
        page.segmentPending = -1
        page.awaitsCommit = false
        page.pendingAs = null
        page.holding = null
        if (inPlaceWait?.first === s) inPlaceWait = null
        NNCore.post { dropKeptOnAnswer(s) }
        page.replacing?.let { (url, route, entry) -> // (a replace: the entry it was to replace stays)
            page.replacing = null
            if (page.segmentApplied == i) return // (its content is in, what it replaced freed: it stays)
            s.documents = d.replacing(url, route)
            segmentRoute(s, route.substringBefore('#'))
            if (entry != null) page.segmentEntries[i] = entry
            endSegmentSlide()
            s.shownRoute = s.route
            NNCore.post { s.cancelSwap() }
            return
        }
        if (i < 1) return
        s.documents = d.at(i - 1).forwardDropped()
        segmentRoute(s, d.routes[i - 1].substringBefore('#'))
        page.segmentEntries.keys.removeAll { it >= i }
        page.segmentMotions.keys.removeAll { it >= i }
        page.slotEntries.keys.removeAll { it >= i }
        slotState(page, i - 1)
        endSegmentSlide()
        // the entry before shows (its content goes back in below if the swap came), before the next navigation's swap
        s.shownRoute = s.route
        NNCore.post {
            // swapped (nn-core ran it: main may not have applied it yet; or held for an island waiting outside every
            // Suspense boundary): the content it parked comes back; else the waiting swap goes
            val came = swapCame(s, i)
            s.cancelSwap()
            if (came) s.parkedSegments.remove(i)?.let { p -> if (!s.restoreSegment(p, keepAt = null, scrollY = null, done = null)) s.freeParked(p) }
        }
    }

    /** nn-core: the swap of the segment entry `index` ran (what showed is parked under it), whether or not main applied
     *  its transaction yet (`Page.segmentApplied` is main's view, a render behind nn-core's). */
    private fun swapCame(s: NNScreen, index: Int): Boolean = s.pendingSwap?.index != index && s.parkedSegments.containsKey(index)

    /** nn-core: what a waiting navigation would have put in with its answer (NNScreen.keptOnAnswer) goes: superseded, left. */
    private fun dropKeptOnAnswer(s: NNScreen) { s.keptOnAnswer?.let { s.keptOnAnswer = null; it.drop() } }

    /** nn-core: the complete payload `s` shows for `route` is held for going back or forward to its entry (`heldPayloads`). */
    private fun holdShown(s: NNScreen, route: String) {
        s.payload?.let { if (s.payloadRoute == route && s.payloadVersion == heldVersion && it.isComplete && it.isPartial != true) s.heldPayloads[route] = it }
        val routes = s.documents.routes.mapTo(HashSet()) { it.substringBefore('#') }
        s.heldPayloads.keys.retainAll(routes) // (entries dropped or replaced: nothing to go back to)
    }

    /** nn-core: whether the request of the entry `entry` (`NNScreen.Documents.renders`) for `url` answers an entry `s`
     *  does not show: the screen is at another URL, or at another entry of that URL still in the history (A, B, C, A
     *  again: the first A's answer is not the second's). An entry no longer there (a screen's history replaced whole):
     *  the URL decides. */
    private fun leftEntry(s: NNScreen, url: String, entry: Long): Boolean =
        !s.acceptsAnswer(url, entry)

    /** nn-core: `url`'s answer (null: none) for the entry `entry` came while `s` shows another entry: kept for going back
     *  to that entry (`showLate`). */
    private fun keepLate(s: NNScreen, asked: NNBundle, url: String, entry: Long, payload: NNRoutePayload?, requestedAt: Double) {
        val d = s.documents
        s.lateAnswers.entries.removeAll { (render, late) -> !d.has(render, late.first) }
        val p = payload?.takeIf { it.redirectedTo == null && NNRouteRequest.missingClientModules(asked, it).isEmpty() }
        if (p != null) visited(asked, url, p, requestedAt)
        if (d.has(entry, url)) s.lateAnswers[entry] = url to p
    }

    /** nn-core: what came late for the entry `s` shows, at `route` (taken; null: nothing, or its request failed). */
    private fun takeLate(s: NNScreen, route: String): NNRoutePayload? =
        s.lateAnswers[s.documents.render]?.takeIf { it.first == route }?.let { s.lateAnswers.remove(s.documents.render); it.second }

    /** nn-core: the entry `s` is back at takes what came for it meanwhile; its request failed: it is asked again (one
     *  still running answers it as usual). */
    private fun showLate(s: NNScreen) {
        val url = s.route
        if (s.lateAnswers[s.documents.render]?.first != url) return
        val late = takeLate(s, url)
        val shown = s.payload
        when {
            late != null -> if (late != shown) show(s, late, null, "server")
            shown != null && shown.isComplete && shown.isPartial != true -> refresh(s, rerenderOnFailure = false)
            else -> fetch(s, s.laidOutFor, null, false)
        }
    }

    /** What a parked entry's content put back is (`NNScreen.source`): its holes wait for an answer, as a prefetch's do. */
    private fun restoredSource(s: NNScreen) = if (s.payload?.let { !it.isComplete || it.isPartial == true } == true) "prefetch" else "visited"

    /** Main: `page`'s screen moves from entry `from` to entry `to` across segment entries (`traverseDocument`): back puts
     *  the parked contents in again, one entry at a time; forward, or an entry whose content is gone, renders `route` in
     *  place from the payload held for it (else its prefetch or the server), what shows parked under the entry above. */
    private fun traverseSegments(page: Page, from: Int, to: Int, route: String, slides: Boolean) {
        val s = page.screen
        val v = viewport
        // its swap had not applied on main (it may have run on nn-core already: decided there, `swapCame`)
        val pending = page.segmentPending == from && page.segmentApplied != from
        page.segmentPending = -1
        page.holding = null
        if (inPlaceWait?.first === s) { inPlaceWait = null; page.awaitsCommit = false; settleNavigations() }
        val leaving = s.route
        segmentRoute(s, route)
        slotState(page, to)
        val scrollY = (s.documentScrolls[to] ?: 0) / s.document.density
        endSegmentSlide()
        // (pictured after the swap is posted, below: main draws while nn-core restores; its transaction applies after
        // this main task; none from an entry that never showed: Chrome shows the entry before at once)
        val slide = if (slides && !pending && page.view.width > 0) NNSegmentSlide(page.view, forward = to > from, s.canvasColor) else null
        segmentSlide = slide
        val done = { _: Int, a: FloatArray?, b: FloatArray? -> segmentShown(page, route, slide, a, b, push = false) }
        val keep = if (shownSlot(page, from) != null) null else keepSegment(s) // (a modal's content is not a page Next keeps)
        val passed = passing // (forwardBy: on the way to a page ahead; that page's "route" event is the traversal's only one)
        // forward to a page Next's back/forward cache kept: its segment again
        val keptHere = if (to > from && shownSlot(page, to) == null) takeKeptSegment(s, route) else null
        val slotTo = shownSlot(page, to)?.interception
        // (the entries that park content: a pushState / fragment entry among them has none of its own)
        val parks = page.segmentEntries.keys.filterTo(HashSet()) { it in to + 1..from }
        NNCore.post {
            dropKeptOnAnswer(s)
            if (s.isDetached || s.route != route) return@post
            // the entry left never showed its content (its swap waits or never came): the entry before's still shows
            val waiting = pending && !swapCame(s, from)
            if (pending) s.cancelSwap()
            if (waiting && to == from - 1) { NNIslands.routeChanged(s, pop = false, events = true, traverse = false); showLate(s); return@post } // (nothing to swap)
            if (keptHere != null && showKeptSegment(s, keptHere, from + 1, scrollY, done, v)) return@post
            val shown = s.shownRoute ?: leaving
            holdShown(s, shown)
            if (!passed) NNIslands.routeChanged(s, pop = false, events = true, traverse = false) // (posted: after the swap below, which sends the route first)
            if (to < from) {
                var k = if (waiting) from - 1 else from
                while (k > to && k !in parks) k--
                s.parkedSegments[k]?.let { s.freezeShown(it.depth, shown, it.slot) } // (what goes keeps its route until it is freed)
                NNIslands.passing {
                    while (k > to) {
                        if (k !in parks) { k--; continue }
                        val p = s.parkedSegments.remove(k) ?: break
                        val last = parks.none { it in to + 1 until k }
                        if (!s.restoreSegment(p, keepAt = null, scrollY = if (last) scrollY else null, done = if (last) done else null, kept = keep)) { s.freeParked(p); break }
                        k--
                    }
                }
                if (k == to) {
                    s.payloadRoute = route.takeIf { s.payload?.isComplete == true }
                    s.source = restoredSource(s)
                    showLate(s)
                    return@post
                }
            }
            // render the entry in place: the content shown is parked under the entry above it (forward) or freed (back)
            // (a slot entry: its interception's slot only, from the route's whole answer)
            val depth = slotTo?.depth ?: segmentDepth(s.bundle, s.shownRoute ?: leaving, route)
            s.segmentScroll = null
            if (to < from) for (j in to + 1..from) s.parkedSegments.remove(j)?.let { s.freeParked(it) } // (content of entries above `to`)
            s.prepareSwap(NNScreen.SegmentSwap(depth, park = to > from, index = if (to > from) from + 1 else to, leaving = s.shownRoute ?: leaving,
                done = done, scrollY = scrollY, slot = slotTo?.slot ?: "children"))
            s.source = "none"
            val held = takeLate(s, route) ?: s.heldPayloads[route]
            if (held != null) show(s, held, v, "visited") else load(s, v, NNPrefetch.ready(route, s.nextUrl, s.bundle, if (slotTo != null) 0 else depth))
        }
        if (slide != null && !slide.captureOld()) { if (segmentSlide === slide) segmentSlide = null }
    }

    /** Main: the segment Next's back/forward cache kept for `route` in `s`'s document, taken out of the cache (one of
     *  another screen is freed). */
    private fun takeKeptSegment(s: NNScreen, route: String): KeptSegment? {
        val k = keptSegs?.take(route) ?: return null
        if (k.screen === s) return k
        NNCore.post { if (!k.screen.isDetached) k.screen.freeParked(k.parked) }
        return null
    }

    /** nn-core: the segment of `route` at `depth` an entry below the one shown parked (under the entry above it, `index`
     *  the new entry's), out of its place (iOS NNRouter.takeKept `lending`). */
    private fun lentSegment(s: NNScreen, route: String, depth: Int, index: Int): KeptSegment? {
        val key = NNBackForwardCache.key(route)
        val m = (index - 1 downTo 1).firstOrNull { i -> s.parkedSegments[i]?.let { it.depth == depth && NNBackForwardCache.key(it.route) == key } == true } ?: return null
        return KeptSegment(s, s.parkedSegments.remove(m) ?: return null)
    }

    /** nn-core: `k`'s segment in place of the content at its depth, which is parked under entry `index`; its islands get
     *  new bfcacheIds (a fresh navigation), and only the route's complete payload renders over it (`restoredState`), the
     *  islands adopted. False when the document has no place for it (freed; the caller renders the entry). */
    private fun showKeptSegment(s: NNScreen, k: KeptSegment, index: Int, scrollY: Float, done: (Int, FloatArray?, FloatArray?) -> Unit, v: NNViewport?): Boolean {
        if (!s.restoreSegment(k.parked, keepAt = index, scrollY = scrollY, done = done)) { s.freeParked(k.parked); return false }
        k.parked.elements().forEach { NNIslands.renewSegment(s, it) }
        s.restoredState = true
        val entry = NNPrefetch.ready(s.route, s.nextUrl, s.bundle, k.parked.depth)
        // Protect state only inside still-pending boundaries. A resolved
        // outer boundary may contain fresh holes in its children.
        s.keptStateInBoundaries = keptState(k.parked.payload, k.parked.depth, pendingIn(entry))
        s.heldPayloads.remove(s.route.substringBefore('#'))
        load(s, v, entry, keepShown = true)
        return true
    }

    /** Main: a segment entry's content is in (its swap's transaction applied): the navigation commits, its slide runs. */
    // ---- a push with nothing to show (V0 item 2: taps wait like the web, with a pending indicator) ------------------
    /** The pending indicator of the navigation that waits (main; one at a time): the framework's spinner centred over
     *  the page that stays, as iOS's NNScreenController.showLoading. */
    private var pendingSpinner: android.widget.ProgressBar? = null
    private var pendingPoll: Runnable? = null

    /** Main: `page`'s push to `route` (swapping at `depth`, 0: a new screen) may have nothing to show yet: while `waits`,
     *  the page left stays, as Chrome keeps it, and from 150 ms the spinner shows over it (iOS's delay), until the
     *  navigation shows its first content, is superseded or goes. None for a route whose loading.tsx the answer's first
     *  rows bring (iOS NNRouter.streamsLoadingState). */
    private fun watchPending(page: Page, route: String, depth: Int, waits: () -> Boolean) {
        val loading = NNRoutes.of(page.screen.bundle.manifest).match(route)?.page?.loading
        if (loading != null && (depth == 0 || loading >= depth - 1)) return
        page.heldSince = android.os.SystemClock.uptimeMillis()
        pendingPoll?.let { main.removeCallbacks(it) }
        val poll = object : Runnable {
            override fun run() {
                if (pendingPoll !== this) return
                if (!waits() || page.screen.isDetached) { pendingPoll = null; hidePending(); return }
                showPending()
                main.postDelayed(this, 50)
            }
        }
        pendingPoll = poll
        main.postDelayed(poll, 150)
    }

    /** Main: `page`'s navigation shows its first content: the spinner goes; a hold that waited goes to the dev layer. */
    private fun heldShown(page: Page, route: String, depth: Int) {
        val since = page.heldSince
        if (since == 0L) return
        page.heldSince = 0L
        pendingPoll?.let { main.removeCallbacks(it) }
        pendingPoll = null
        hidePending()
        val hook = NNDevHooks.heldTap ?: return
        val match = NNRoutes.of(page.screen.bundle.manifest).match(route) ?: return
        hook(route, match.page.page, match.page.segments, depth, android.os.SystemClock.uptimeMillis() - since)
    }

    private fun showPending() {
        val c = container ?: return
        if (NNDevHooks.quietPending?.invoke() == true) return hidePending()
        if (pendingSpinner?.parent === c) return
        val spinner = pendingSpinner ?: android.widget.ProgressBar(c.context).apply { isIndeterminate = true; importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO }
        pendingSpinner = spinner
        val size = (36 * c.resources.displayMetrics.density).toInt()
        c.addView(spinner, FrameLayout.LayoutParams(size, size, android.view.Gravity.CENTER))
    }

    private fun hidePending() { pendingSpinner?.let { (it.parent as? android.view.ViewGroup)?.removeView(it) } }

    private fun segmentShown(page: Page, route: String, slide: NNSegmentSlide?, oldRect: FloatArray?, newRect: FloatArray?, push: Boolean) {
        val s = page.screen
        if (s.isDetached) { slide?.finish(); return }
        if (page.holding != null) return // (its islands hold it: `holdsChanged` commits it)
        if (page.segmentPending >= 0 && s.route == route) { page.segmentPending = -1; page.pendingAs = null }
        if (push && s.route == route && page.segmentEntries.containsKey(s.documents.index))
            page.segmentMotions[s.documents.index] = Page.SegmentMotion(s.swapMotion, s.swapBackSwipe)
        if (slide != null && !slide.started) startSlide(page, slide, oldRect, newRect)
        inPlaceShown(s, route)
        if (pages.lastOrNull() === page) topChanged(s)
    }

    /** Main: `slide` runs, over the band of the old content (`a`) and the new one (`b`; null: down to the viewport's
     *  bottom, the swap's transaction just applied). */
    private fun startSlide(page: Page, slide: NNSegmentSlide, a: FloatArray?, b: FloatArray?, waited: Boolean = false) {
        if (segmentSlide !== slide || slide.started) return
        // what comes in moves with its client components, as React commits a navigation with them (Chrome shows the old
        // page until then): the slide starts once what nn-core does now (it mounts the swap's islands right after its
        // transaction: NNIslands.segmentEntered) is applied, at most ISLANDS_WAIT_MS later, and when an island of it
        // waits outside every Suspense boundary (NNScreen.heldIslands, reported by that mount) once it committed
        // (`holdsChanged`: its ops are applied by then, islands.js sends them before the layout effect that reports the
        // hold's end). The picture of what goes stays up meanwhile. Before, `afterApply` read heldIslands before
        // nn-core had mounted them, and Racketshop's English home slid in as its bare white body on the Redmi: its
        // [locale] layout's client root (next-intl's provider) waited 0.5 s (C-194). iOS NNRouter.entered
        if (!waited) {
            val start = object : Runnable {
                override fun run() { main.removeCallbacks(this); startSlide(page, slide, a, b, waited = true) }
            }
            val s = page.screen
            NNCore.post { s.afterApplied(start) }
            main.postDelayed(start, ISLANDS_WAIT_MS)
            return
        }
        if (page.screen.heldIslands.isNotEmpty()) { page.heldSlide = { startSlide(page, slide, a, b, waited = true) }; return }
        // the layout's `--native-segment-transition` (back: the same layout's, read from what leaves): none shows the swap
        // as it is, fade cross-fades in the same band
        val motion = page.screen.swapMotion
        if (motion == "none" || motion == "swap") { endSegmentSlide(); return }
        slide.fade = motion == "fade"
        val d = page.screen.document.density
        val band = b ?: a?.let { r -> floatArrayOf(r[0], r[1], r[2], page.view.height / d - r[1]) }
        if (!slide.captureNew(slideRect(page.view, d, a, band), slideColumn(page.view, d, a, b))) { endSegmentSlide(); return }
        val from = if (slide.forward) 0f else 1f
        animate(from, 1f - from, if (slide.fade) NNSegmentSlide.FADE_MS else SLIDE_MS) { f -> slide.progress = f }.withEnd { slide.finish(); if (segmentSlide === slide) segmentSlide = null }
    }

    /** The band a segment slide moves (px in `view`): both contents' boxes (CSS px in the viewport), full width (the
     *  layouts beside them stay), within the page's viewport; null: the whole page. */
    private fun slideRect(view: NNScreenView, density: Float, a: FloatArray?, b: FloatArray?): android.graphics.Rect? {
        val rects = listOfNotNull(a, b).filter { it[2] > 0 && it[3] > 0 }
        if (rects.isEmpty()) return null
        val p = view.page
        val x0 = rects.minOf { it[0] }; val x1 = rects.maxOf { it[0] + it[2] }
        val y0 = rects.minOf { it[1] }; val y1 = rects.maxOf { it[1] + it[3] }
        val y = NNSegmentSlide.edges(Math.round(y0 * density) + p.paddingTop, Math.round(y1 * density) + p.paddingTop, p.paddingTop, p.paddingBottom, view.height)
        val r = android.graphics.Rect(Math.round(x0 * density) + p.paddingLeft, y[0], Math.round(x1 * density) + p.paddingLeft, y[1])
        return if (r.intersect(0, 0, view.width, view.height)) r else null
    }

    /** The content column both pages are in beside a layout's sidebar (px in `view`: left, right; NNFormsBridge.segmentRect),
     *  null: the pages move across the screen. The new content (`b`, null: not laid out yet) must fit the old one's. */
    private fun slideColumn(view: NNScreenView, density: Float, a: FloatArray?, b: FloatArray?): IntArray? {
        val c = a?.takeIf { it.size == 6 } ?: return null
        if (b != null && b[2] > 0 && (b[0] < c[4] - 1 || b[0] + b[2] > c[5] + 1)) return null // (the new page is wider)
        val p = view.page
        return intArrayOf(Math.round(c[4] * density) + p.paddingLeft,
            if (c[5] >= view.width / density - 1) view.width else Math.round(c[5] * density) + p.paddingLeft)
    }

    /** The segment slide that runs or waits for its swap (main). */
    private var segmentSlide: NNSegmentSlide? = null

    private fun endSegmentSlide() {
        val slide = segmentSlide ?: return
        segmentSlide = null
        slide.finish()
    }

    /** Main: the screen shows `path`, another URL of its page. Next keeps the page's client components mounted (its
     *  segment's React key has no search params), and so does this: what shows stays until the server's page (or the
     *  URL's prefetch) renders in its place, the islands adopted with their state (a search field keeps what is typed and
     *  its focus, an action's pending promise resolves into the same component). An answer from another deployment is
     *  never rendered (it stays so, SPEC §15.1). The complete page left is held (`NNScreen.heldPayloads`): `traverse`
     *  (back / forward to an entry) renders the one held for `path` without a request, as Next's router does. */
    private fun showInPlace(page: Page, path: String, traverse: Boolean = false) {
        val s = page.screen
        val leaving = s.route
        s.route = path
        // a navigation's: it commits when the answer shows (`inPlaceShown`), as Next's transition keeps what shows and
        // isPending until the new search params render; back / forward to an entry render the payload held for it
        if (!traverse) { page.awaitsCommit = true; inPlaceWait = s to path }
        else if (inPlaceWait?.first === s) { inPlaceWait = null; page.awaitsCommit = false; settleNavigations() }
        val entry = NNPrefetch.ready(path, s.nextUrl, s.bundle, segmentDepth(s.bundle, leaving, path))
        val v = viewport
        s.slotRemountsAtRoute = s.slotRemounts
        NNIslands.routeChanged(s, pop = false)
        NNCore.post {
            if (s.isDetached) return@post
            s.suspenseFrom = dev.nextnative.dom.NNSuspense.chain(s.document.root) // (dom/NNSuspense.isNew)
            s.payload?.let { if (s.payloadRoute == leaving && s.payloadVersion == heldVersion && it.isComplete && it.isPartial != true) s.heldPayloads[leaving] = it }
            val routes = s.documents.routes.mapTo(HashSet()) { it.substringBefore('#') }
            s.heldPayloads.keys.retainAll(routes) // (entries dropped or replaced: nothing to go back to)
            val held = if (traverse) takeLate(s, path) ?: s.heldPayloads[path] else null
            if (held != null) show(s, held, v, "visited") else load(s, v, entry, keepShown = true)
        }
    }

    /** Main: shows `route` above the current screen (or instead of it). `keep`: a modal route's slot the page keeps
     *  (NNScreen.keptSlot). */
    fun push(route: String, replace: Boolean, animated: Boolean = false, keep: Pair<NNIntercepts.Interception, NNRoutePayload>? = null,
             keepSlots: NNRoutePayload? = null, types: List<String> = emptyList(), inPlaceRule: NNIntercepts.Interception? = null,
             hard: Boolean = false, scroll: Boolean = true, autoscroll: Boolean = false) {
        val current = pages.lastOrNull() ?: return
        if (!replace && !hard && keep == null && keepSlots == null && inPlaceRule == null)
            takeKept(route, current)?.let { return showKept(it, current, route, animated, types, waits = navigationWaits(current.screen.bundle, route, current.screen.nextUrl, 0)) }
        val page = newPage(pageBundle(current), route) ?: return
        // A new document must not reuse responses made with the old document's cookies.
        if (hard) NNPrefetch.invalidate(held = false, hardPush = true)
        page.screen.isHard = hard
        if (!animated && !replace) page.entry = "switch"
        keep?.let { (i, from) -> page.screen.keptSlot = i; page.screen.keptFrom = from }
        inPlaceRule?.let { // Next-Url after it: the host's path (computeChangedPath stops at the interception segment)
            page.screen.inPlaceInterception = it
            page.screen.referringNextUrl = current.screen.nextUrl
            page.screen.nextUrl = it.host
        }
        page.screen.keepsSlotsOf = keepSlots
        // Next's scroll (`autoscroll`): the new screen starts where the page it leaves is (the same document on the web),
        // then its segment's rule; `scroll: false` keeps that offset (NNScreen.segmentScroll)
        if (autoscroll) page.screen.segmentScroll = NNScreen.SegmentScroll(segmentDepth(current.screen.bundle, current.screen.route, route),
            current.view.page.scrollY / current.screen.document.density, keep = !scroll)
        if (current.sheetKey == null) covers(page, current)
        page.awaitsCommit = true
        page.screen.holdsOld = !hard
        page.pendingAs = if (hard) null else "$route ${if (replace) "replace" else "push"}"
        var shown = false
        var revealed = false
        page.commit = { if (!revealed) { revealed = true; reveal(page, current, route, replace, animated, types) } }
        page.screen.onMounted = {
            if (!shown && it.document.root != null) {
                shown = true
                if (it.heldIslands.isEmpty()) page.commit?.invoke() else {
                    page.holding = page.commit // (holdsChanged)
                    if (pages.lastOrNull() !== page && page in pages) topRoute()
                }
            }
        }
        pages.add(page)
        screens.add(page.screen)
        updateBack()
        NNIslands.attach(page.screen, frameShown = true)
        startLoad(page.screen, current.screen.nextUrl, over = current.screen)
        NNIslands.routeChanged(page.screen, pop = false)
        watchPending(page, route, 0) { page.awaitsCommit && page.holding == null && pages.contains(page) }
    }

    /** Main: a pushed (or replacing) page's first content shows, over or in place of `current`: the navigation commits. */
    private fun reveal(page: Page, current: Page, route: String, replace: Boolean, animated: Boolean, types: List<String>) {
        page.screen.holdsOld = false
        if (shownBelow(page)) return
        page.awaitsCommit = false
        heldShown(page, route, 0)
        if (page.screen.isDetached) return settleNavigations()
        NNTapFrames.pushShown(route, page.screen.source)
        // (what it goes over: not a page passed on the way whose content has not shown, `passOver`)
        val from = if (current.view.visibility == View.VISIBLE) current else pages.lastOrNull { it !== page && it.view.visibility == View.VISIBLE } ?: current
        if (replace && animated && from === current && pages.remove(current)) {
            // another page in its place (`slidesReplace`): out of the history at once, its view until the transition ends
            screens.remove(current.screen)
            updateBack()
            val gone = { remove(current) }
            val slide = {
                if (dev.nextnative.render.NNGlimmBand.covers || from.view.width == 0) { showPushed(page); gone() }
                else slideIn(page, from, gone)
            }
            if (from.view.width == 0 || !viewTransition(from, page, types, done = gone, otherwise = slide)) slide()
        } else if (replace) {
            page.view.visibility = View.VISIBLE
            if (pages.contains(current)) remove(current)
            applyVisibility()
        } else if (from.view.width > 0 && viewTransition(from, page, types) { if (animated && !dev.nextnative.render.NNGlimmBand.covers) slideIn(page, from) else showPushed(page) }) {
            // the <ViewTransition> boundaries it changes animate instead (render/NNViewTransition)
        } else if (animated && from.view.width > 0 && !dev.nextnative.render.NNGlimmBand.covers) { // (under glimm's curtain the route swaps: render/NNGlimmBand)
            slideIn(page, from)
        } else {
            page.view.visibility = View.VISIBLE
            page.view.sheets.route?.showAtRest() // a modal kept over the next page: its sheet stays where it was
            applyVisibility()
        }
        topChanged(page.screen)
        settleNavigations()
    }

    // ---- navigations as transitions -----------------------------------------------------------------------------------

    /** next/navigation's navigations started inside a transition (their ids) that have not ended (main). They end
     *  together once the page on top commits (`Page.awaitsCommit`), or as soon as a navigation leaves no such page on top
     *  (a pop, a same-document one, a tab, nothing to do): JS keeps the callers' transitions pending until then
     *  (isPending), as Next's router transition, which a later navigation supersedes (iOS NNRouter.navigationStarted). */
    private val waitingNavigations = ArrayList<Int>()
    private var superseding = false
    /** The screen and URL an in-place navigation (`showInPlace`) waits to show (main writes, nn-core reads in `show`). */
    @Volatile private var inPlaceWait: Pair<NNScreen, String>? = null

    /** Main: `screen` applied its render of `route`'s answer: the in-place navigation waiting for it commits. */
    private fun inPlaceShown(screen: NNScreen, route: String) {
        val w = inPlaceWait ?: return
        if (w.first !== screen || w.second != route) return
        if (allPages().firstOrNull { it.screen === screen }?.holding != null) return // (a segment entry its islands hold)
        inPlaceWait = null
        allPages().firstOrNull { it.screen === screen }?.awaitsCommit = false
        settleNavigations()
    }

    /** After the navigation JS asked for with `id` (any thread: posted behind the navigation's own main-thread step). */
    fun navigationStarted(id: Int) = main.post { waitingNavigations.add(id); settleNavigations() }

    /** `action` runs (on main) once the page on top committed (any thread: behind the navigations asked before). iOS:
     *  NNRouter.whenSettled. */
    fun whenSettled(action: () -> Unit) = main.post { onSettled.add(action); settleNavigations() }
    private val onSettled = ArrayList<() -> Unit>()

    private fun settleNavigations() {
        if (superseding || pages.lastOrNull()?.awaitsCommit == true) return
        if (onSettled.isNotEmpty()) { val settled = ArrayList(onSettled); onSettled.clear(); settled.forEach { it() } }
        val last = waitingNavigations.lastOrNull() ?: return
        waitingNavigations.clear()
        NNIslands.navigationDone(last)
    }

    /** Main: the page on top is `route`'s and shows nothing of its answer yet: a new page still hidden (a push, a tab's
     *  first page), a segment entry whose swap has not applied; what it leaves is on screen (the dev button's pill). */
    fun awaitsContent(route: String): Boolean {
        val p = pages.lastOrNull()?.takeIf { it.screen.route == route } ?: return false
        return p.view.visibility != View.VISIBLE || p.segmentPending >= 0 && p.segmentApplied != p.segmentPending
    }

    /** An island of `screen` began or ended its wait (NNScreen.heldIslands; any thread): a page held for it shows now. */
    fun holdsChanged(screen: NNScreen) = main.post {
        if (screen.heldIslands.isNotEmpty()) return@post
        val page = (pages + tabStacks.values.flatten()).firstOrNull { it.screen === screen } ?: return@post
        page.holding?.invoke()
        page.heldSlide?.let { page.heldSlide = null; it() }
    }

    // ---- slot entries (iOS NNRouter+Slots: an intercepting route swapped into its slot in place) ------------------------
    // A soft navigation an intercepting route catches into a slot of the page shown (its host layout on screen) is a
    // same-document entry of that page, not a new screen: only the slot's boundary swaps (NNScreen.SegmentSwap `slot`),
    // the page, its other slots and its islands stay as they are (their state, no second mount, no effect run again),
    // and what the slot showed is parked for going back. The slot showing an intercepting route is a route sheet over the
    // page (dom/NNSheets): it comes in by itself, goes when back restores the slot, and a drag or a tap on the scrim goes
    // back past the slot's run of entries (`routeSheetDismissed`). The entry's requests ask for the interception route as
    // a modal screen's (`NNScreen.slotEntry`: `Next-Url`, the route's prerender, no visit or loading state). A navigation
    // from a slot entry to a page the slot does not catch opens a screen that keeps the modal where its slot is the
    // default (`push` `keep`). Still a modal screen (`pushModal`): a presentation the config or the link names, a page
    // that is no plain page (a modal or presented screen, one keeping a slot, a deployment's page to rebuild).

    /** One slot entry: its interception, the `Next-Url` its navigation sent (Next's previousNextUrl, which its requests
     *  send until a traversal) and the path of the page under it (the `children` chain: its `Next-Url` when gone back or
     *  forward to, Next's restore-reducer). */
    class SlotEntry(val interception: NNIntercepts.Interception, val referring: String, val under: String)

    /** Whether `current` takes `i` as a slot entry. Main. */
    private fun slotEntryFits(current: Page, i: NNIntercepts.Interception): Boolean {
        val s = current.screen
        // (not in `next-native dev`: its client asks for the URL without `Next-Url`, the full page, NNDevClient.refresh)
        if (NNDevHooks.load != null) return false
        if (!segmentNavigation || current.isModal || current.isPresented || current.sheetKey != null || current.rebuild || current.lostInterception) return false
        if (s.interception != null || s.keptSlot != null || s.inPlaceInterception != null || s.isDetached || !s.hasShown || s.payload == null) return false
        // (a slot entry over another slot's run: one sheet per page, the other slot's modal stays where it is)
        val shown = shownSlot(current, s.documents.index)?.interception
        return pageBundle(current) === s.bundle && (shown == null || shown.slot == i.slot && shown.depth == i.depth)
    }

    /** Main: `path`, which `i` intercepts into a slot of `page`'s page, as a slot entry of it (see above). */
    private fun pushSlot(page: Page, path: String, i: NNIntercepts.Interception) {
        val s = page.screen
        page.heldSince = 0L
        dropForwardDocuments(s)
        val d = s.documents
        val before = shownSlot(page, d.index)
        s.documentScrolls[d.index] = page.view.page.scrollY
        s.documents = d.pushing(path, path)
        val index = s.documents.index
        page.segmentEntries[index] = "modal"
        val entry = SlotEntry(i, s.nextUrl, before?.under ?: s.route.substringBefore('?').substringBefore('#'))
        page.slotEntries[index] = entry
        val leaving = s.shownRoute ?: s.route
        s.route = path
        s.slotEntry = i
        s.referringNextUrl = entry.referring
        // Next's router after an interception (computeChangedPath): the host layout's path, or a deeper layout's whose
        // slot still shows a modal
        s.nextUrl = before?.interception?.takeIf { it.depth > i.depth }?.host ?: i.host
        page.awaitsCommit = true
        page.pendingAs = "$path push"
        inPlaceWait = s to path
        page.segmentPending = index
        page.segmentApplied = -1
        s.segmentScroll = null
        lateinit var swap: NNScreen.SegmentSwap
        swap = NNScreen.SegmentSwap(i.depth, park = true, index = index, leaving = leaving, slot = i.slot,
            done = { _, a, b -> segmentShown(page, path, null, a, b, push = true) },
            afterApply = { _ ->
                if (page.segmentSwap === swap) page.segmentApplied = index
                heldShown(page, path, 0)
                val commit = {
                    page.holding = null
                    if (page.segmentPending == index && s.route == path) { page.segmentPending = -1; page.pendingAs = null; inPlaceShown(s, path) }
                    NNTapFrames.pushShown(path, "modal")
                    if (pages.lastOrNull() === page) topChanged(s)
                }
                if (s.heldIslands.isEmpty()) commit() else page.holding = commit
            })
        page.segmentSwap = swap
        NNCore.post {
            if (s.isDetached || s.route != path) return@post
            holdShown(s, leaving)
            s.prepareSwap(swap)
            s.source = "none"
            s.announce = path // (next/navigation moves when its first content goes in, as a segment entry's)
            s.announcesTraversal = false
        }
        startLoad(s, entry.referring) // (behind the swap's preparation on nn-core)
        watchPending(page, path, 0) { page.segmentPending == index && page.segmentApplied != index && s.route == path }
        updateBack()
    }

    /** Main: what `page`'s screen asks with at entry `index`: a slot entry's interception and the page under it as its
     *  `Next-Url` (Next's restore-reducer drops previousNextUrl), or none. After `segmentRoute`. */
    private fun slotState(page: Page, index: Int) {
        val s = page.screen
        val e = shownSlot(page, index)
        if (e == null && s.slotEntry == null) return
        s.slotEntry = e?.interception
        s.referringNextUrl = null
        if (e != null) s.nextUrl = e.under
    }

    /** The slot entry `page`'s entry `index` shows: its own, or a pushState / fragment entry's above it. Main. */
    private fun shownSlot(page: Page, index: Int): SlotEntry? = page.slotEntries[NNIntercepts.contentEntry(index, page.segmentEntries.keys)]

    /** The entry before the run of entries showing the slot entry `page` shows now (where its sheet's dismissal goes;
     *  pushState / fragment entries in and above the run are of it), or null when the entry shown shows none. */
    private fun slotRunStart(page: Page): Int? =
        NNIntercepts.slotRunStart(page.screen.documents.index, page.segmentEntries.keys) { page.slotEntries[it]?.interception }

    /** Main: a modal route (step A1 of): a screen of the page under `current` with the slot's
     *  content put in, shown in place over it (fading in, at its scroll position): the modal as the web draws it. */
    private fun pushModal(route: String, i: NNIntercepts.Interception, current: Page, base: NNRoutePayload, presentation: NNRoutePresentation? = null) {
        val page = newPage(pageBundle(current), route) ?: return
        page.entry = "modal"
        page.screen.interception = i
        page.screen.document.sheets.modalSlot = "${i.slot}@${i.depth}" // its slot is a route sheet: the page is the one below
        page.screen.document.sheets.presentation = presentation
        page.screen.modalBase = base
        page.screen.modalUnder = current.screen.modalUnder ?: current.screen.route
        page.screen.referringNextUrl = current.screen.nextUrl
        // Next's router after an interception (computeChangedPath): the host layout's path, or a deeper layout's whose
        // slot still shows a modal (photo 1 opened from Ada's modal over People: /gallery/people)
        val deeper = listOfNotNull(current.screen.interception, current.screen.keptSlot).filter { it.depth > i.depth }.maxByOrNull { it.depth }
        page.screen.nextUrl = deeper?.host ?: i.host
        val scrollY = current.view.page.scrollY
        var shown = false
        page.awaitsCommit = true // (until its first content shows, as Next's transition: `isPending` meanwhile)
        page.commit = { page.awaitsCommit = false; settleNavigations() }
        page.screen.onMounted = onMounted@{
            if (!shown && it.document.root != null) {
                shown = true
                if (shownBelow(page)) return@onMounted
                NNTapFrames.pushShown(route, "modal")
                if (it.sheetOnly) presentRouteSheet(page, current)
                else { // `--native-presentation: inline`, or the URL's full page: the web's look in place, fading in
                    page.view.page.scrollTo(0, scrollY)
                    page.view.alpha = 0f
                    page.view.visibility = View.VISIBLE
                    page.view.bringToFront()
                    animate(0f, 1f) { f -> page.view.alpha = f }.withEnd { applyVisibility() }
                }
                page.awaitsCommit = false
                topChanged(it)
            }
        }
        pages.add(page)
        screens.add(page.screen)
        updateBack()
        NNIslands.attach(page.screen, frameShown = true)
        startLoad(page.screen, current.screen.nextUrl)
        NNIslands.routeChanged(page.screen, pop = false)
    }

    /** A deep link to `route` is presented over the page shown (config `overInitial`), with the bundle known now. */
    fun presentsOverInitial(route: String): Boolean =
        (bundle ?: NNLaunch.screen?.bundle)?.manifest?.let { NNRoutePresentation.configured(it, route)?.overInitial } == true

    /** The link's data-native-presentation (`Pair(true, null)`: push), set by NNScreen's link tap right before navigate
     *  (as NNViewTransition.pendingTypes). */
    @Volatile var pendingPresentation: Pair<Boolean, NNRoutePresentation?>? = null

    /** How a soft navigation from `current` shows `path` (SPEC §10.6a): the link's presentation, else the config's. */
    private fun presentationOf(current: Page, path: String, link: Pair<Boolean, NNRoutePresentation?>?): NNRoutePresentation? =
        (if (link?.first == true) link.second else NNRoutePresentation.configured(current.screen.bundle.manifest, path))
            ?.takeUnless { it.style == NNRoutePresentation.Style.BROWSER }

    /** Main: a presented route (SPEC §10.6a; iOS NNRouter.present): a screen of `route` whose segment where it leaves the
     *  page below (what a push would bring) is its route sheet, in `p`'s style, shown only (sheet-only) over that page,
     *  which stays on screen, as a modal route's (`presentRouteSheet`: slides up; over a presented page of the same style
     *  and depth, the same sheet cross-fades). False: not presentable (another root layout): a normal navigation. */
    private fun pushPresented(route: String, p: NNRoutePresentation, current: Page): Boolean {
        val under = pages.lastOrNull { !it.isModal && !it.isPresented } ?: current
        val bundle = pageBundle(current)
        val depth = segmentDepth(bundle, under.screen.shownRoute ?: under.screen.route, route)
        if (depth < 1) return false
        val page = newPage(bundle, route) ?: return false
        val same = current.isPresented && current.screen.presentation == p && current.screen.presentedKey?.endsWith("@$depth") == true
        val key = if (same) current.screen.presentedKey!! else "presented-${++presentedCount}@$depth"
        page.entry = "modal"
        page.screen.presentation = p
        page.screen.presentedKey = key
        page.screen.document.sheets.presented = key to depth
        page.screen.document.sheets.presentation = p
        page.screen.document.sheets.modalSlot = key // sheet-only once its sheet is ready: the page is the one below
        var shown = false
        page.awaitsCommit = true
        page.commit = { page.awaitsCommit = false; settleNavigations() }
        page.screen.onMounted = onMounted@{
            if (!shown && it.document.root != null) {
                shown = true
                if (shownBelow(page)) return@onMounted
                NNTapFrames.pushShown(route, "presented")
                if (it.sheetOnly) presentRouteSheet(page, current) else { page.view.visibility = View.VISIBLE; page.view.bringToFront(); applyVisibility() }
                page.awaitsCommit = false
                topChanged(it)
            }
        }
        pages.add(page)
        screens.add(page.screen)
        updateBack()
        NNIslands.attach(page.screen, frameShown = true)
        startLoad(page.screen, current.screen.nextUrl)
        NNIslands.routeChanged(page.screen, pop = false)
        return true
    }
    private var presentedCount = 0

    /** Main: a modal page showing only its route sheet, over the page below (which stays on screen): the sheet slides
     *  up; over a modal of the same slot (a link inside it to another photo), the sheet's content cross-fades, as iOS
     *  keeps one sheet per slot. */
    private fun presentRouteSheet(page: Page, current: Page) {
        page.view.alpha = 1f
        page.view.visibility = View.VISIBLE
        page.view.bringToFront()
        val sheet = page.view.sheets.route
        val belowSheet = if (current.sheetKey != null && current.sheetKey == page.sheetKey) current.view.sheets.route else null
        if (sheet == null) { applyVisibility(); return }
        if (belowSheet != null) {
            sheet.showAtRest()
            sheet.setScrimAlpha(0f) // the one below dims meanwhile
            sheet.setPanelAlpha(0f)
            animate(0f, 1f, CROSSFADE_MS) { f -> sheet.setPanelAlpha(f); belowSheet.setPanelAlpha(1 - f) }.withEnd {
                sheet.setScrimAlpha(1f)
                sheet.setPanelAlpha(1f)
                belowSheet.setPanelAlpha(1f)
                applyVisibility()
            }
            return
        }
        applyVisibility()
        sheetMoving = sheet
        sheet.enter(animated = true) { if (sheetMoving === sheet) sheetMoving = null }
    }

    /** The bundle a page opened from `from` renders with: the deployment the app runs (dev: the screen's). */
    private fun pageBundle(from: Page): NNBundle = if (NNDevHooks.load == null) bundle ?: from.screen.bundle else from.screen.bundle

    /** A new page for `route` (not shown until its first transaction is applied), in the container. */
    private fun newPage(bundle: NNBundle, route: String): Page? {
        val a = activity ?: return null
        val c = container ?: return null
        val screen = NNScreen(bundle, route)
        // Restore the entire page history before the first mount and popstate.
        restoring?.takeIf { it.documents.route.substringBefore('#') == route }?.let { ahead ->
            screen.documents = ahead.documents
            val raw = ahead.documents.url.substringAfter('#', "")
            if (raw.isNotEmpty()) {
                screen.fragmentSetsTarget = ahead.setsTarget
                screen.pendingFragment = try { java.net.URLDecoder.decode(raw.replace("+", "%2B"), "UTF-8") } catch (_: IllegalArgumentException) { raw }
            }
        }
        screen.gesture = opensGesture
        // the segments of the page navigated from (before the first render, nn-core): which kept Suspense boundaries
        // are new (dom/NNSuspense.isNew)
        pages.lastOrNull()?.screen?.let { from -> NNCore.post { screen.suspenseFrom = dev.nextnative.dom.NNSuspense.chain(from.document.root) } }
        screen.navigated = true // (every new page is a navigation's: the first page is made at launch, NNHeadItem.hoistingMetadata)
        screen.onSheetOnlyEnded = { sheetOnlyEnded(it) }
        val view = NNScreenView(a)
        viewport?.let { view.setInsets(it.left, it.top, it.right, it.bottom) }
        view.visibility = View.INVISIBLE
        c.addView(view)
        val page = Page(screen, view)
        alive.add(screen)
        screen.attach(view)
        // a service reads the screens (TalkBack): the new one builds its tree from its first layout, so its nodes (a
        // route sheet's, its pane title) are there when it shows, not after a service first asks this screen
        if (pages.lastOrNull()?.screen?.accessibilityActive == true) screen.accessibilityWanted()
        return page
    }

    /** The page below a new top one: hidden, its pictures let go. */
    private fun cover(page: Page) {
        endTabSwitch(page)
        page.view.visibility = View.INVISIBLE
        page.view.translationX = 0f
        page.screen.setParked(true)
    }

    /** The pages on screen, top first: a modal page showing only its route sheet is transparent, so the pages below
     *  it show too, down to the first that is not one (a modal page below of the same slot is replaced by it: one sheet
     *  per slot; one of another slot stays: its sheet under this one). */
    private fun visibleRun(stack: List<Page>): List<Page> {
        val out = ArrayList<Page>()
        val slots = HashSet<String>()
        for (i in stack.indices.reversed()) {
            val p = stack[i]
            if (p.holding != null) continue // (not shown until its island commits)
            val key = p.sheetKey
            if (key == null) { out.add(p); break }
            if (slots.add(key)) out.add(p)
        }
        return out
    }

    /** Main: shows the visible stack's pages on screen (visibleRun) and hides (parks) the others. A push not shown yet
     *  (`heldPush`, nothing of its answer) stays hidden: the page below stays what shows (a cancelled back gesture). */
    private fun applyVisibility(all: List<Page> = pages) {
        val held = heldPush()?.takeIf { it.view.visibility != View.VISIBLE }
        val stack = if (held != null) all.filter { it !== held } else all
        val run = visibleRun(stack)
        for (p in stack) {
            if (run.any { it === p }) {
                if (p.view.visibility != View.VISIBLE) { p.screen.setParked(false); p.view.visibility = View.VISIBLE }
                p.view.translationX = 0f
                p.view.alpha = 1f
                // under a route sheet's screen: out of TalkBack's reach while the sheet covers it (iOS: the presented
                // sheet's dimming view is modal); its focus goes back to the opener when it is on top again
                val covered = p !== run[0]
                if (covered != (p.view.importantForAccessibility == View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS)) {
                    if (covered) p.view.accessibility?.covered(true) // (first: hiding the view clears the reader's focus)
                    p.view.importantForAccessibility = if (covered) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
                    if (!covered) p.view.accessibility?.covered(false)
                }
            } else if (p.view.visibility == View.VISIBLE) cover(p)
        }
        updateRail() // above the page now on top (a cancelled back gesture puts it back over the page below)
        syncParked()
    }

    /** The screens out of sight: their islands' effects are parked from this depth (NNIslands.parkScreen). Main. */
    private var parkedAt: Map<NNScreen, Int> = emptyMap()

    /** Main: the effects of the pages out of sight (below the page shown, in other tabs, kept for forward) clean up, from
     *  the first segment they do not share with it, and run again when they are shown (islands.js FrozenRoute: Next's
     *  hidden <Activity>); a page seen under a route sheet keeps them. Parks first, as React's commit cleans up first. */
    private fun syncParked() {
        val held = heldPush()?.takeIf { it.view.visibility != View.VISIBLE }
        val run = visibleRun(if (held != null) pages.filter { it !== held } else pages).map { it.screen }
        val top = run.firstOrNull() ?: return
        val notYet = (pages + tabStacks.values.flatten()).filter { it.awaitsCommit || it.holding != null }.map { it.screen }
        val next = alive.filter { it !in run && it !in notYet }.associateWith { if (it.ahead) 0 else segmentDepth(it.bundle, it.shownRoute ?: it.route, top.shownRoute ?: top.route) }
        val changes = next.filter { parkedAt[it.key] != it.value }.toList() + (parkedAt.keys - next.keys).map { it to null }
        parkedAt = next
        if (changes.isNotEmpty()) NNCore.post { for ((s, depth) in changes) NNIslands.parkScreen(s, depth) }
    }

    /** Main: `page`'s first islands take `current`'s page out of sight (a push that shows in its place). */
    private fun covers(page: Page, current: Page) {
        val depth = segmentDepth(current.screen.bundle, current.screen.shownRoute ?: current.screen.route, page.screen.route)
        page.screen.covers = current.screen to depth
        parkedAt = parkedAt + (current.screen to depth) // (a push that goes before it shows: syncParked shows it again)
    }

    /** A route sheet entering or leaving (its own animation): a new navigation ends it first. */
    private var sheetMoving: NNSheetView? = null

    private fun endTransitions(keepTabSwitch: Boolean = false) {
        if (!keepTabSwitch) endTabSwitch()
        dev.nextnative.render.NNViewTransition.finishRunning()
        animating?.end()
        endSegmentSlide() // (one still waiting for its swap)
        sheetMoving?.let { sheetMoving = null; it.finishAnimation() }
    }

    /** Main: `screen` is the new top, shown. Back is decided again now that its tabs are known (a tab's first page
     *  mounts after the tab was selected: back then selects the first tab instead of leaving the app). */
    private fun topChanged(screen: NNScreen) {
        keptPages(screen.bundle).shown(screen.route)
        keptSegments(screen.bundle).shown(screen.route)
        syncParked()
        // a redirect the page asked for while it was below (redirect): followed now, unless a page went on top of it in
        // the same step (a tab switch followed by a deep link's push)
        screen.pendingRedirect?.let { r ->
            screen.pendingRedirect = null
            main.post { if (pages.lastOrNull()?.screen === screen) navigate(screen, r.first, !r.second) else screen.pendingRedirect = r }
        }
        updateBack()
        updateRail()
        placePrompt()
        armRetries()
        activity?.let { screen.applyWindowBackground(it.window) }
        applyBarAppearance()
        onTopChanged?.invoke(screen)
        NNToastLayer.current?.topChanged(screen) // its toaster shows the toasts
        settleNavigations()
        screen.scanLinks(force = true)
        val document = screen.document
        NNCore.post { document.sheetsShown() } // back on a page of another root layout: its sheets are the shown ones
    }

    /** Main: the system bars' icons. The status bar's contrast with what is under it on the top screen (SPEC §10.5):
     *  its `theme-color` strip as Chrome for Android's, else the page's top edge (dom/NNPageBands) or canvas (a page dark without a scheme change, as
     *  Safari tints from the page: MUI's in-page Dark, a next-themes class); light on a dark color
     *  (style/NNThemeColor.lightIcons). The navigation bar's follow the scheme. Again on navigation, on a scheme change,
     *  on a strip or canvas change (NNScreen.apply). */
    fun applyBarAppearance() {
        val a = activity ?: return
        if (NNSplash.applyBars(a)) return // (the splash covers the screen: icons readable on its colour)
        val dark = (a.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        val top = pages.lastOrNull()
        val effectiveDark = top?.view?.effectiveDark ?: dark
        val strip = top?.view?.stripColor ?: 0
        val canvas = top?.screen?.let { if (it.edgeColor != 0 && !top.view.cover) it.edgeColor else it.canvasColor } ?: 0
        val lightIcons = if (strip != 0) dev.nextnative.style.NNThemeColor.lightIcons(strip)
            else if (canvas != 0) dev.nextnative.style.NNThemeColor.lightIcons(canvas or (0xFF shl 24)) else effectiveDark
        NNSystemBars.icons(a.window, lightIcons, effectiveDark)
    }

    /** The push slide: `page` in from the right edge, `below` 30 % to the left under it. */
    /** A pushed page shown without the slide (a switch). */
    private fun showPushed(page: Page) {
        page.view.visibility = View.VISIBLE
        page.view.sheets.route?.showAtRest()
        applyVisibility()
    }

    /** Main: a navigation from `from` to `to` (both screens laid out) as a view transition, when the app uses
     *  <ViewTransition> (nn-core decides: true here means it may; `otherwise` runs when it finds nothing to animate).
     *  `to` shows once the overlay is up; `done` when it ends. */
    private fun viewTransition(from: Page, to: Page, types: List<String>, done: (() -> Unit)? = null, otherwise: () -> Unit): Boolean {
        val vt = dev.nextnative.render.NNViewTransition
        if (!vt.enabled || !dev.nextnative.flight.FlightTreeBuilder.viewTransitionsSeen) return false
        val c = container ?: return false
        vt.overlayParent = c
        vt.overlayOrigin = { // where the page's viewport starts in the container (the outgoing page is laid out)
            val a = IntArray(2); val b = IntArray(2)
            from.view.page.getLocationInWindow(a); c.getLocationInWindow(b)
            // (the page's padding is the safe area above and beside its viewport)
            floatArrayOf((a[0] - b[0] + from.view.page.paddingLeft).toFloat(), (a[1] - b[1] + from.view.page.paddingTop).toFloat())
        }
        val pushing = pages.lastOrNull() === to
        NNCore.post {
            val ok = vt.navigation(from.screen.document, to.screen.document, types, show = {
                // the outgoing page goes from the screen but stays unparked (its pictures stay loaded: the overlay draws
                // its named views) until the transition ends
                from.view.visibility = View.INVISIBLE
                if (pushing) {
                    to.viewTransitioned = true
                    to.view.visibility = View.VISIBLE
                    to.view.bringToFront()
                }
            }, done = {
                if (pushing && pages.lastOrNull() === to) { cover(from); applyVisibility() }
                done?.invoke()
            })
            if (!ok) main.post(otherwise)
        }
        return true
    }

    private fun slideIn(page: Page, below: Page, then: (() -> Unit)? = null) {
        val w = below.view.width.toFloat()
        page.view.translationX = w
        page.view.visibility = View.VISIBLE
        page.view.bringToFront()
        NNDevHooks.keyboardTrace?.invoke("push slides in", -1) // (test hooks: the keyboard's timing vs the push)
        animate(0f, 1f) { f ->
            page.view.translationX = w * (1 - f)
            below.view.translationX = -w * PARALLAX * f
        }.withEnd { below.view.translationX = 0f; applyVisibility(); then?.invoke() }
    }

    // MARK: tabs

    /** Main: shows tab `index` of the bar (`path`: its first page, as navigated). The current tab pops to its first page
     *  (or scrolls to the top there); another tab shows its stack's top, or opens its first page. */
    /** `link`: a link / router.push to the tab's first page, not the bar: that tab at its first page with `path`'s
     *  search params (a first page with others is replaced, as Chrome loads the URL; iOS NNRouter.showTab). */
    /** `animated`: a tap on the bar (its `--native-tabbar-transition`, NNTabSwitch); back, deep links and links switch
     *  at once. */
    private fun selectTab(tabs: List<NNTabMatch.Tab>, index: Int, path: String, link: Boolean = false, animated: Boolean = false) {
        val key = tabs[index].href
        // until another tab has a stack (the section's first tab switch): the pages before the first one that shows the
        // bar are below the section
        if (tabStacks.isEmpty()) outer = pages.indexOfFirst { it.screen.tabs != null }.coerceAtLeast(0)
        val current = currentTab ?: pages.getOrNull(outer)?.screen?.route?.let { r -> NNTabMatch.current(r, tabs)?.let { tabs[it].href } }
        if (key == current) {
            currentTab = key
            // a launch (or a deep link) into a page below the tab's first page left the tab without it: it opens now and
            // the pages above go, as the web goes to it (iOS has it below from the launch on: insertTabAnchor). Before,
            // the tab and the Shop's back link on a cold `/category/…` did nothing (android-shop-compat §2.3)
            val first = pages.getOrNull(outer)
            // its first page shows a later segment entry of its document: back to its first entry at once (pop to root)
            val firstRoute = first?.screen?.documents?.takeIf { first.segmentEntries.isNotEmpty() }?.routes?.get(0)
            if (first != null && firstRoute != null && first.screen.documents.index > 0 && !first.isModal &&
                (if (link) firstRoute == path else NNTabMatch.tabPath(firstRoute) == NNTabMatch.tabPath(path))) {
                if (pages.size > outer + 1) popTo(outer + 1)
                traverseDocument(-first.screen.documents.index, slides = false)
                return
            }
            if (first != null && !first.isModal && (if (link) first.screen.route != path else NNTabMatch.tabPath(first.screen.route) != NNTabMatch.tabPath(path))) {
                actionVersion++
                openFirst(path, pages, drop = true)
                return
            }
            if (pages.size > outer + 1) popTo(outer + 1) else pages.lastOrNull()?.view?.page?.smoothScrollTo(0, 0)
            return
        }
        actionVersion++
        val leaving = pages
        if (current != null) tabStacks[current] = leaving
        currentTab = key
        val ahead = tabStacks[key]?.lastOrNull()?.let { it.aheadSince > 0 } == true
        val stack = tabStacks.remove(key)?.takeIf { !ahead || takePrepared(it.last(), path) }
        if (stack != null && stack.isNotEmpty()) {
            val motion = if (animated && !link) leaveTab(leaving, tabs, current, key) else null
            pages = stack
            screens.clear(); screens.addAll(stack.map { it.screen })
            val shown = stack.last()
            for (p in leaving) if (p.view.visibility == View.VISIBLE) cover(p) // its modal's sheet goes with it
            applyVisibility(stack)
            enterTab(motion, shown)
            updateBack()
            topChanged(shown.screen)
            NNIslands.routeChanged(shown.screen, pop = !ahead) // (one made ahead: its first visit, a push as any)
            reloadIfStale(shown)
            // a link: then the tab's first page, at `path` (its pages above go: iOS showTab's popToRoot + replaceTabRoot)
            if (link) selectTab(tabs, index, path, link = true)
            return
        }
        openFirst(path, leaving, drop = false, motion = if (animated) { { leaveTab(leaving, tabs, current, key) } } else null)
    }

    /** The tab switch on screen (or the last one), main. */
    private var tabSwitch: NNTabSwitch? = null

    /** Main: the motion of a switch from the page `leaving` shows, from tab `from` to `to`, its picture taken now. */
    private fun leaveTab(leaving: List<Page>, tabs: List<NNTabMatch.Tab>, from: String?, to: String): NNTabSwitch? {
        val out = leaving.lastOrNull { it.view.visibility == View.VISIBLE }?.takeIf { it.sheetKey == null } ?: return null
        val d = if (tabs.indexOfFirst { it.href == to } > tabs.indexOfFirst { it.href == from }) 1 else -1
        return NNTabSwitch.leave(out.screen, out.view, tabSwitch, from, to, d)
    }

    /** Main: `s` runs on `page`, just shown (none on a modal's sheet). */
    private fun enterTab(s: NNTabSwitch?, page: Page) {
        endTabSwitch()
        if (s == null) return
        if (page.sheetKey != null || page.view.visibility != View.VISIBLE) return s.finish()
        tabSwitch = s
        s.enter(page.view, page.screen)
    }

    /** Main: the tab switch ends now (on `page`'s view only: that page leaves the screen). */
    private fun endTabSwitch(page: Page? = null) {
        val s = tabSwitch ?: return
        if (page != null && s.host !== page.view) return
        tabSwitch = null
        s.finish()
    }

    // Tabs made ahead: once the launch settled and the user is still, the first page
    // of each tab not visited yet is made hidden, one at a time, as that tab's stack: its first visit then shows it as a
    // revisit does. The whole page is asked when the app does not hold it (the shell's holes too): as a kept tab, it shows
    // what the server said then, so one that is stale, came more than the static stale time ago (`staleTimes.static`, 5 min:
    // what Next keeps a full prefetch), or was made before an invalidation (a revalidating action, router.refresh()) goes,
    // and the visit opens it as any other. Its client components render in React's hidden <Activity>: their effects run
    // on the visit. Not: tabs whose link sets its own `prefetch`, pages with web islands (a WebView each), in battery
    // saver or on a low-memory device, in dev, without a server or with prefetching off, a tab bar below other pages, and
    // not unless the app opts in (next-native.config.json `"prefetch": { "tabs": true }`, NNPrefetch.tabsAhead).
    private const val STILL_MS = 500L
    private const val PREPARE_TRIES = 30
    private val askedAhead = HashSet<String>()
    private var touchedAt = 0L
    private var touchDown = false
    val inputModality = dev.nextnative.dom.NNDocument.InputModality()

    /** A touch in the activity's window (MainActivity). Main. */
    fun touched(ev: android.view.MotionEvent) {
        if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN) inputModality.pointer = true
        touchedAt = android.os.SystemClock.uptimeMillis()
        touchDown = ev.actionMasked != android.view.MotionEvent.ACTION_UP && ev.actionMasked != android.view.MotionEvent.ACTION_CANCEL
    }

    private fun prepareLater(ms: Long = STILL_MS, tries: Int = PREPARE_TRIES) { if (tries > 0) main.postDelayed({ prepareTab(tries) }, ms) }

    private fun prepareTab(tries: Int) {
        val a = activity ?: return
        val from = pages.lastOrNull()?.screen ?: return
        val b = from.bundle
        if (!NNPrefetch.tabsAhead(b) || (a.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager).isLowRamDevice ||
            (a.getSystemService(android.content.Context.POWER_SERVICE) as android.os.PowerManager).isPowerSaveMode) return
        val tabs = from.tabs
        val now = android.os.SystemClock.uptimeMillis()
        // (the launch page's own content first: afterLaunch's 3 s fallback can run before a slow launch drew. Drawn, not
        // its `source`: a launch page from the bundle keeps "none", NNLaunch.show sets no source for it)
        if (tabs == null || touchDown || sliding || now - touchedAt < STILL_MS || !a.hasWindowFocus() || !from.hasShown || from.source == "loading" ||
            pages.any { it.awaitsCommit || it.segmentPending >= 0 })
            return prepareLater(tries = tries - 1)
        if (tabStacks.isEmpty()) outer = pages.indexOfFirst { it.screen.tabs != null }.coerceAtLeast(0)
        if (outer > 0) return
        val shown = shownTab
        val tab = tabs.firstOrNull { it.ahead && it.href != shown && it.href !in tabStacks && askedAhead.add(it.href) } ?: return
        val path = prefetchTarget(from, tab.href, server = true)
        if (path == null || path != route(tab.href, from.route, true) || NNRoutes.of(b.manifest).match(path) == null ||
            dev.nextnative.web.NNWebShell.has(b, path)) return prepareLater()
        val page = newPage(b, path) ?: return
        page.entry = "tab"
        page.aheadSince = now
        page.screen.ahead = true
        page.screen.setParked(true)
        tabStacks[tab.href] = arrayListOf(page)
        NNIslands.attach(page.screen, frameShown = true)
        syncParked() // (before its first render)
        startLoad(page.screen, from.nextUrl)
        settlePrepared(tab.href, page, -1, 20)
    }

    /** Main: `page` is prepared once its whole payload shows, its client components rendered and nothing was laid out
     *  since the last look; given up after a while, or when it failed. */
    private fun settlePrepared(key: String, page: Page, flushes: Int, tries: Int) {
        main.postDelayed({
            if (tabStacks[key]?.lastOrNull() !== page || page.aheadSince == 0L) return@postDelayed prepareLater()
            NNCore.post {
                val s = page.screen
                val whole = s.source != "none" && s.source != "loading" && s.source != "error" && s.payload?.let { it.isComplete && it.isPartial != true } == true && !NNIslands.mountsPending(s)
                val n = s.document.flushes
                main.post {
                    if (whole && page.screen.hasShown && n == flushes) page.prepared = true
                    else if (tries > 0 && s.source != "error") return@post settlePrepared(key, page, if (whole) n else -1, tries - 1)
                    else if (tabStacks[key]?.lastOrNull() === page) { tabStacks.remove(key); remove(page) }
                    prepareLater()
                }
            }
        }, 250)
    }

    /** Main: a tab made ahead is visited (at `path`): whether its page can be shown. One that is not ready, or too old, goes. */
    private fun takePrepared(page: Page, path: String): Boolean {
        val s = page.screen
        val age = android.os.SystemClock.uptimeMillis() - page.aheadSince
        if (!page.prepared || page.stale || page.rebuild || s.route != path || s.bundle !== pageBundle(pages.last()) || s.pendingRedirect != null ||
            age > NNClientCache.staticStaleTime(NNClientCache.configured(s.bundle.manifest, "static")) * 1000 && !NNPrefetch.bundled(s.bundle, s.route, s.nextUrl, full = true)) {
            remove(page)
            return false
        }
        page.aheadSince = 0
        s.ahead = false
        return true
    }

    /** Server Action revalidation, router.refresh(), an HMR refresh, a new deployment (NNPrefetch.invalidate): what the
     *  screens (every tab's) hold for going back or forward to an entry goes, as Next evicts its back/forward cache there
     *  (invalidateBfCache in refresh-reducer and server-action-reducer): those entries ask again (iOS
     *  NNRouter.invalidatePrefetches). `heldVersion` (Next's currentBfCacheVersion): what a screen showed before it is
     *  not held when left after it either (a refresh still on its way, NNScreen.payloadVersion). Any thread. */
    @Volatile var heldVersion = 0
        private set
    fun dropHeld() {
        val drop = { heldVersion++; for (s in alive) { s.heldPayloads.clear(); s.lateAnswers.clear() } }
        if (NNCore.isCurrent) drop() else NNCore.post(drop)
    }

    /** The tabs made ahead and not visited go (an invalidation, memory pressure). Any thread. */
    fun dropPrepared() {
        if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) { main.post { dropPrepared() }; return }
        val gone = tabStacks.filterValues { st -> st.lastOrNull()?.let { it.aheadSince > 0 } == true }
        for ((key, st) in gone) { tabStacks.remove(key); remove(st.last()) }
    }

    /** Main: a tab's first page, in place (the leaving stack's top stays until it is mounted); `drop`: the leaving
     *  pages go then (the same tab's pages above a first page it lacked), else the leaving tab keeps them. */
    private fun openFirst(path: String, leaving: ArrayList<Page>, drop: Boolean, motion: (() -> NNTabSwitch?)? = null) {
        val bundle = leaving.lastOrNull()?.let { pageBundle(it) } ?: return
        val page = newPage(bundle, path) ?: return
        page.entry = "tab"
        var shown = false
        page.screen.onMounted = {
            if (!shown && it.document.root != null) {
                shown = true
                NNTapFrames.pushShown(path, it.source)
                // (a bar's tap: the switch moves now, from what shows; not when another tab was chosen meanwhile)
                val s = if (pages.lastOrNull() === page) motion?.invoke() else null
                page.view.visibility = View.VISIBLE
                if (pages !== leaving) for (l in leaving) if (l.view.visibility == View.VISIBLE) cover(l)
                if (drop && pages !== leaving) for (l in leaving.drop(outer)) remove(l)
                enterTab(s, page)
                topChanged(it)
            }
        }
        leaving.lastOrNull()?.takeIf { it.sheetKey == null }?.let { covers(page, it) }
        pages = ArrayList(leaving.take(outer) + page)
        screens.clear(); screens.addAll(pages.map { it.screen })
        updateBack()
        NNIslands.attach(page.screen, frameShown = true)
        startLoad(page.screen, leaving.lastOrNull()?.screen?.nextUrl ?: "/")
        NNIslands.routeChanged(page.screen, pop = false)
    }

    /** Main: pops the visible stack to its first `keep` pages at once (a tap on the current tab). */
    private fun popTo(keep: Int) {
        if (pages.size <= keep) return
        actionVersion++
        val shown = restoreLent(pages[keep - 1])
        for (p in pages.subList(keep, pages.size).toList()) remove(p)
        restoreNextUrl(shown)
        applyVisibility()
        topChanged(shown.screen)
        NNIslands.routeChanged(shown.screen, pop = true)
        reloadIfStale(shown)
    }

    // MARK: loading

    /** Main: a new page's payload. A fresh prefetch from the page it is opened from (`from`: that page's `Next-Url`, a
     *  modal's the one its navigation sends) shows in its first frame; while one runs, its shell shows if it arrives
     *  before the server's payload. `over`: the page it opens from (a prefetch from a segment down shows over its layouts). */
    private fun startLoad(screen: NNScreen, from: String, inPlace: Boolean = false, over: NNScreen? = null) {
        val nextUrl = screen.referringNextUrl ?: from
        // (a hard navigation, a deep link: a new document on the web, no prefetch made with a `Next-Url`, no visit:
        // the URL's full page, as iOS's `keyed`)
        val depth = if (over == null || screen.isHard || over.bundle !== screen.bundle) 0 else sharedDepth(over, screen.route)
        val layouts = if (depth > 0) over?.payload else null
        val entry = if (screen.isHard) null else NNPrefetch.ready(screen.route, nextUrl, screen.bundle, depth)
        val v = viewport
        val awaits = entry == null && awaitFull(screen, screen.route, nextUrl, v, depth, layouts)
        NNCore.post { load(screen, v, entry, inPlace, awaitFull = awaits, over = layouts) }
        if (entry == null && !awaits && !screen.isHard) NNPrefetch.whenReady(screen.route, nextUrl, screen.bundle) { e ->
            NNCore.post {
                val p = if (e.depth <= depth) laid(e, layouts) else null
                if (p != null && !screen.isDetached && (screen.source == "none" || screen.source == "loading") && !notIntercepted(screen, p)) show(screen, screen.shown(p), v, "prefetch")
            }
        }
    }

    /** nn-core: what the route shows before the server answers, then the server's payload unless that is complete: the
     *  prefetch, the bundle's prerender (a modal route: the interception route's; a shell's holes come from the server),
     *  or the route's loading state. In dev the dev client loads it. `inPlace` (a page that replaces pages a switch or a
     *  hard navigation took off the stack, `openInPlace`): with none of these it shows its waiting state at once (the
     *  app's layouts, nothing in the page's place), so the page it replaces goes now, as on iOS (its islands are gone). */
    /** Main: a full prefetch of `screen`'s URL `route` whose response is not streaming yet (`<Link prefetch>`) is its answer,
     *  no request of its own (Next's navigation waits for the pending entry; iOS NNRouter.load): shown when it lands,
     *  completed by the page's request when it failed or has holes; once its response streams the page requests its own as
     *  for any URL (Next renders the prefetch's stream; a wait for the whole of it hid the loading state:
     *  app-router-conformance-18-fix). Not while a loading state shows at once (iOS waits only with nothing to show).
     *  True when [load] leaves the request to it (`awaitFull`). */
    private fun awaitFull(screen: NNScreen, route: String, nextUrl: String, v: NNViewport?, depth: Int, over: NNRoutePayload? = null): Boolean =
        !screen.isHard && screen.loadInterception == null && !showsLoadingState(screen, route)
            && NNPrefetch.whenReady(route, nextUrl, screen.bundle, full = true) { e ->
            val ready = !e.isLoading && e.depth <= depth // (still loading: its response started)
            NNCore.post {
                val p = if (ready) laid(e, screen.payload ?: over) else null
                if (screen.isDetached || screen.route != route || screen.source != "none" && screen.source != "loading") return@post
                if (p == null || !e.isComplete) fetch(screen, v, null, false)
                if (p != null && !notIntercepted(screen, p)) show(screen, screen.shown(p), v, "prefetch")
            }
        }

    /** Main: whether [load] shows a loading state for `route` at once ([loadingState]: the bundled one, else another
     *  query's a prefetch holds). */
    private fun showsLoadingState(screen: NNScreen, route: String): Boolean {
        val bundle = screen.bundle
        if (NNHttp.origin(bundle) == null) return false
        val page = NNRoutes.of(bundle.manifest).match(route)?.page ?: return false
        if (page.loadingFrom != null) return true
        val depth = page.loading ?: return false
        if (page.sharedLoading != null && NNPrefetch.visits.loadingState(page.page, bundle.key) != null) return true
        val other = NNPrefetch.samePath(route, screen.referringNextUrl ?: screen.nextUrl, bundle) ?: return false
        return NNRoutes.loadingState(other, depth) != null
    }

    private fun load(screen: NNScreen, v: NNViewport?, prefetched: NNPrefetch.Entry?, inPlace: Boolean = false, keepShown: Boolean = false,
                     awaitFull: Boolean = false, over: NNRoutePayload? = null) {
        val gesture = screen.gesture.also { screen.gesture = false }
        handedPayload?.let { (route, payload, navigation) ->
            handedPayload = null
            if (route == screen.route && navigation == navigationsStarted && screen.loadInterception == null) {
                screen.renderedBy = screen.bundle.key
                show(screen, screen.shown(payload), v, "live")
                return
            }
        }
        // a page a navigation loaded within its dynamic stale time (Next's BFCache, NNClientCache): no request, also in dev
        if (screen.loadInterception == null && screen.inPlaceInterception == null && !screen.isHard) NNPrefetch.visits.visit(screen.route, clock())?.let { visit ->
            if (NNDevHooks.load == null) screen.renderedBy = screen.bundle.key
            show(screen, screen.shown(visit.payload), v, "visited")
            return
        }
        val dev = NNDevHooks.load
        if (dev != null) {
            if (v != null) screen.applyViewport(v) // the dev client renders without a viewport of its own
            if (dev(screen)) return
        }
        // The request for what is missing goes out first, then what shows at once renders (as iOS's NNRouter.load): the
        // server's answer is on its way while nn-core renders the shell (the fetch's callbacks queue behind this task)
        // (`keepShown`, another URL of the page shown: only a complete prefetch; its partial one (the loading state a link
        // in view prefetched) would replace what shows, which Next's transition keeps: the page segment's React key has no
        // search params; iOS NNRouter.load); a kept page (`showKept`) shows what a navigation cached, as Next does (`show`)
        // (a navigation's answer from a segment down, NNPrefetch.ready `depth`: laid over the page shown, whose segments
        // above it this URL shares; iOS shows it at the swapped segment)
        // (complete also when what it holds at the segment a segment navigation swaps has no pending row, whatever the
        // layouts above it lack: those stay the page shown's; iOS NNRouter.load `isComplete(payload, depth:)`)
        val swap = screen.pendingSwap?.takeIf { it.slot == "children" }?.depth ?: 0
        fun complete(p: NNRoutePayload) = !p.needsHead && (prefetched!!.isComplete || swap > 0 && NNRoutes.isComplete(p, swap))
        // what shows at once for a segment navigation places the segment it swaps (racketshop C-194's white frame: the
        // bundle's App Shell of a `[locale]` whose layout is dynamic; iOS NNRouter.load)
        fun places(p: NNRoutePayload) = NNRoutes.placesSegment(p, swap)
        prefetched?.let { laid(it, screen.payload ?: over) }
            ?.takeIf { !keepShown || complete(it) || screen.restoredState && it.fromNavigationCache }?.let { p ->
            if (notIntercepted(screen, p)) return
            // its holes, the URL's data (only the segments it lacks); a gesture's screen asks for nothing (Next's
            // FreshnessPolicy.Gesture: the gesture's router.push of the URL does; iOS NNPage.isGesture)
            if (!complete(p) && !gesture) fetch(screen, v, null, false, base = p)
            // (a hole outside every Suspense boundary in the page: React commits nothing of such a tree, what shows stays
            // until the answer, a held push; iOS NNRouter.load)
            if (!complete(p) && !gesture && !keepShown && NNStreamSnapshots.hasPendingOutsideSuspense(
                    (if (prefetched.depth > 0) NNIntercepts.slotNode(p.tree, "children", prefetched.depth)?.let { listOf(it) } else null) ?: p.tree)) return
            show(screen, screen.shown(p), v, "prefetch")
            return
        }
        val modal = screen.loadInterception ?: screen.inPlaceInterception
        val bundle = screen.bundle
        // a deployment adopted over the air: its initial route's stored static shell (its own server output, SPEC §15.3)
        if (modal == null) NNDeployments.initialPayload(screen.route, bundle)?.let { data ->
            val payload = try { Flight.parse(data, bundle.moduleMap) } catch (e: Exception) { null }
            if (payload != null) {
                screen.renderedBy = bundle.key
                show(screen, screen.shown(payload), v, "bundle")
                completeLive(screen)
                return
            }
        }
        val match = if (modal == null) NNRoutes.of(bundle.manifest).match(screen.route) else null
        val bundled = bundle.payload(modal?.destination ?: match?.path ?: screen.route) // a modal route: the interception route's
        if (bundled != null) {
            // prerendered payloads have the Flight ids of the deployment that built them (SPEC §15)
            val payload = try { Flight.parse(bundled, bundle.payloadMap) } catch (e: Exception) { null }?.takeIf { places(it) }
            if (payload != null) {
                screen.renderedBy = bundle.embeddedKey
                val holes = NNHttp.origin(bundle) != null && !(payload.isComplete && payload.isPartial != true)
                // a shell's holes (completeLive's request), first: the whole route. The shell is the build's: its layouts
                // ('use cache' with a revalidate) are as old as the build, and only the whole route's answer refreshes
                // them (a request from the first segment the shell lacks kept them at their build-time values)
                if (holes) refresh(screen, rerenderOnFailure = false)
                show(screen, screen.shown(payload), v, "bundle")
                if (!holes) completeLive(screen)
                return
            }
        }
        if (awaitFull) { // (a full prefetch on its way answers: awaitFull)
            if (inPlace && modal == null) show(screen, waitingState(bundle, screen.route, null), v, "loading")
            return
        }
        // (`keepShown`: another URL of the page shown, `showInPlace`: what shows stays, as Next's transition keeps it)
        val loading = if (modal == null && NNHttp.origin(bundle) != null && !keepShown) loadingState(bundle, match, screen)?.takeIf { places(it.first) } else null
        // Cache Components: the route's fallback shell (its page pattern's App Shell, embedded by default: bake "shells"),
        // for params that were not prerendered, as a loading state the server's answer replaces (iOS instantPayload)
        val fallback = if (modal == null && NNHttp.origin(bundle) != null && !keepShown) match?.page?.page?.takeIf { it != match.path }
            ?.let { bundle.payload(it) }?.let { try { Flight.parse(it, bundle.payloadMap) } catch (e: Exception) { null } }?.takeIf { places(it) } else null
        // Deep links have no live segment to swap. Keep the static layout
        // above the first uncovered param in the bundled fallback, as iOS does.
        val fallbackDepth = if (screen.isHard && fallback != null && match != null &&
            bundle.manifest["cacheComponents"] == true && !NNRoutes.of(bundle.manifest).awaitsServer(screen.route))
            NNRoutes.fallbackDepth(fallback, match.page.segments) else null
        fetch(screen, v, loading, modal == null && match == null, samePage = keepShown,
            base = fallback?.takeIf { fallbackDepth != null }, fallbackDepth = fallbackDepth)
        if (fallback != null) show(screen, screen.shown(fallback), v, "loading")
        else if (loading != null) show(screen, loading.first, v, "loading")
        else if (inPlace && modal == null) show(screen, waitingState(bundle, screen.route, null), v, "loading")
    }

    /** nn-core: a page waiting for its payload: the app's layouts (its loading state's, else `layouts`) with nothing in
     *  the page's place, or nothing at all. */
    fun waitingState(bundle: NNBundle, route: String, loading: Pair<NNRoutePayload, Int>?): NNRoutePayload {
        val shell = loading ?: layouts(bundle, route)
        return NNRoutes.waitingPayload(route, shell?.first, shell?.second ?: 0)
    }

    /** nn-core: the app's layouts for a page of `route` and the depth of its first segment they do not share
     *  (NNRoutes.errorShell): from a page alive that shows `bundle`'s deployment's own whole output (its server's, or
     *  the embedded deployment's prerender: the layouts a navigation shares, which iOS keeps on screen), else from a
     *  prerender `bundle` renders as built; null when there is none (an adopted deployment that changed the root
     *  layout's client files, before any page of it arrived: nothing, never another deployment's layouts). */
    private fun layouts(bundle: NNBundle, route: String): Pair<NNRoutePayload, Int>? {
        val own = LinkedHashMap<String, NNRoutePayload>()
        for (s in alive) {
            val p = s.payload ?: continue
            // keyed by the route whose content shows (`shownRoute`), not the screen's: a segment entry moves the route
            // at once while the page it leaves still shows (Home's payload keyed `/taps` gave no layouts at depth 2 of
            // Home's tree: a white waiting page, android-update-waiting-page); never a loading state or an error page
            if (s.source == "loading" || s.source == "error") continue
            val r = s.shownRoute ?: s.route
            if (s.bundle === bundle && s.renderedBy == bundle.key && s.interception == null && p.isComplete && p.isPartial != true)
                own.putIfAbsent(r.substringBefore('?').substringBefore('#'), p)
        }
        val (from, depth) = NNRoutes.of(bundle.manifest).errorShell(route, own.keys + bundle.routes.keys) ?: return null
        own[from]?.let { return it to depth }
        return bundle.payload(from)?.let { try { Flight.parse(it, bundle.payloadMap) to depth } catch (e: Exception) { null } }
    }

    /** nn-core: a modal page's payload (the server's, a prefetch's) whose slot shows no intercepting route: the server no
     *  longer intercepts the URL from the page under it (its rules changed: a server of the app's own deployment id, or
     *  skew). The page becomes the URL's full page, a pushed entry in place of the modal entries (iOS NNRouter.render →
     *  showFullPage), never a modal entry that shows a full page (it would count as presented); a parked one when it is
     *  shown again (`lostInterception`). True when it did: the payload is not shown in the modal. */
    private fun notIntercepted(screen: NNScreen, payload: NNRoutePayload): Boolean {
        val i = screen.interception ?: return false
        if (screen.modalBase == null || NNIntercepts.showsInterception(payload.tree, i.slot, i.depth)) return false
        main.post {
            if (screen.isDetached) return@post
            val page = allPages().firstOrNull { it.screen === screen } ?: return@post
            if (pages.lastOrNull() !== page) { page.lostInterception = true; return@post }
            val leaving = ArrayList<Page>()
            while (pages.size > 1 && pages.last().isModal) leaving.add(0, pages.removeAt(pages.size - 1).also { screens.remove(it.screen) })
            for (p in leaving) NNIslands.screenRemoved(p.screen)
            openInPlace(screen.route, leaving, null)
            updateBack()
        }
        return true
    }

    /** `match`'s loading state and its depth: the bundled prerender of its route with every segment below the
     *  loading.tsx pending; else the loading state of another URL of the path (another query) a prefetch holds, its
     *  layouts this URL's (Next reuses a same-path entry's segments: search params aliasing; iOS NNRouter.load); else
     *  the one another URL of the route showed (`sharedLoading`, NNClientCache.keepLoadingState). */
    private fun loadingState(bundle: NNBundle, match: NNRoutes.Match?, screen: NNScreen): Pair<NNRoutePayload, Int>? {
        val page = match?.page ?: return null
        page.loadingFrom?.let { bundle.payload(it) }?.let { bytes ->
            return try { Flight.parseLoadingState(bytes, bundle.payloadMap, page.loadingDepth) to page.loadingDepth } catch (e: Exception) { null }
        }
        val depth = page.loading ?: return null
        if (screen.isHard || screen.loadInterception != null) return null
        NNPrefetch.samePath(screen.route, screen.referringNextUrl ?: screen.nextUrl, bundle)
            ?.let { other -> NNRoutes.loadingState(other, depth)?.let { return it to depth } }
        // nor that: the loading state another URL of the route showed (no layout down to its loading.tsx reads params:
        // `sharedLoading`), at once, as a link's prefetch shows it (iOS NNRouter.load)
        val shared = page.sharedLoading ?: return null
        return NNPrefetch.visits.loadingState(page.page, bundle.key)?.let { it to shared }
    }

    /** nn-core: the server's payload for a page that shows nothing yet, its loading state (`loading`: with its depth) or a
     *  prefetched shell. A failure leaves content as it is; a loading state or nothing becomes an error with a retry
     *  inside the app's layouts (`errorPage`), or the bundle's 404 page for a path no page matches (`unmatched`: the
     *  server answers those first, as the app's proxy may rewrite them). */
    private fun fetch(screen: NNScreen, v: NNViewport?, loading: Pair<NNRoutePayload, Int>?, unmatched: Boolean, samePage: Boolean = false,
                      held: NNLaunch.Held? = null, base: NNRoutePayload? = null, whole: Boolean = false, fallbackDepth: Int? = null) {
        val navigation = held?.navigation ?: NNRouteRequest.Attempt()
        screen.navigationRequest = navigation
        val modal = screen.loadInterception
        val intercepted = modal ?: screen.inPlaceInterception // (the interception route's tree: `Next-Url`, its prerender)
        val asked = screen.bundle
        val url = screen.route // a replace in place moves the screen to another URL: that one's request answers it
        val entry = screen.documents.render // (another entry of the URL since: this one's answer is kept for it, `leftEntry`)
        val sent = System.nanoTime()
        val requestedAt = clock()
        // (a modal route's snapshots once its slot's rows show the intercepting route, as iOS renders them; its whole
        // answer still decides whether it stays a modal: notIntercepted. `held`: the launch's request, still running
        // after its first-frame hold (NNLaunch): its answer, read whole)
        // `base` (what shows at once: a prefetch, the page shown): the request asks from the first segment it lacks and its
        // answer is laid over it, as Next's router asks only for what its cache lacks (iOS NNRouter.refresh); an answer
        // that does not start there (a proxy's rewrite to other segments) is asked again for the whole route
        val match = if (base != null && intercepted == null && held == null) NNRoutes.of(asked.manifest).match(url) else null
        val start = fallbackDepth ?: if (base != null && match != null) NNRoutes.refetchDepth(base, 1, match.page.segments.size + 1) else null
        // a page only a slot has: from that slot's segment, laid over the page left (Next's request tree has the slot's
        // keys; only where the host layout's one other slot is that one, the rest of the page left stays as it is; iOS)
        val left = screen.keepsSlotsOf?.takeIf { !whole && it.isComplete && intercepted == null && held == null && !screen.isHard }
        val slotMatch = left?.let { NNRoutes.of(asked.manifest).match(url) }
        val slotRequest = slotMatch?.let { NNPrefetchProtocol.slotRequest(it) }?.takeIf { NNRoutes.laysSlot(left, slotMatch, it.slot, it.depth) }
        val headOnly = base?.needsHead == true && match != null && slotRequest == null
        val lay = { p: NNRoutePayload -> if (headOnly && base != null) {
                when {
                    p.tree.isNotEmpty() -> p.takeIf { NNRoutes.topDepth(it.tree) == null }
                    p.routeTree == null -> null
                    else -> p.also { it.tree = base.tree; it.resources = base.resources; it.clientModules = base.clientModules }
                }
            } else if (slotRequest != null && left != null) NNRoutes.graft(p, left, slotRequest.depth, slot = slotRequest.slot)
            else if (base == null || start == null) p else NNRoutes.graft(p, base, start, replaceParam = fallbackDepth != null) }
        // (`held`: the launch request's own snapshots, after the first frame's: NNLaunch.Held.follow)
        val stream = if (screen.inPlaceInterception == null) snapshots(screen, url, asked, samePage, held?.stream,
            accept = { !navigation.superseded && (modal == null || NNIntercepts.showsInterception(it.tree, modal.slot, modal.depth)) }) { show(screen, screen.shown(it), v, "loading") } else null
        val partial = stream?.second?.let { shows -> { p: NNRoutePayload -> lay(p)?.let(shows); Unit } }
        if (held != null) partial?.let(held::follow)
        val request = { done: (NNRoutePayload?, String?, NNDeployments.Other?) -> Unit ->
            if (held != null) held.then(done)
            else NNRouteRequest.fetch(asked, url, intercepted?.let { screen.referringNextUrl ?: screen.nextUrl }, intercepted?.destination,
                                      stream?.first, partial, leave = { to, doc -> NNCore.post { stream?.first?.finished = true }; main.post { if (!navigation.superseded) leave(screen, to, doc) } },
                                      segmentTree = if (headOnly) NNPrefetchProtocol.metadataOnlyStateTree else slotRequest?.tree ?: if (match != null && start != null) NNPrefetchProtocol.routerStateTree(match, start) else null,
                                      segmentDepth = slotRequest?.depth ?: start ?: 0, navigation = navigation, done = done)
        }
        request { answer, error, other ->
            if (navigation.superseded) return@request
            val payload = answer?.let(lay)
            if (answer != null && payload == null) return@request NNCore.post {
                stream?.first?.finished = true
                if (!navigation.superseded && !screen.isDetached && screen.bundle === asked && screen.route == url) fetch(screen, v, loading, unmatched, samePage, whole = true)
            }
            NNTapFrames.requestAnswered(url, sent)
            payload?.let { NNRouteRequest.noteSkew(asked, url, it) }
            val failed = {
                NNCore.post {
                    stream?.first?.finished = true
                    if (navigation.superseded || screen.isDetached || screen.bundle !== asked) return@post
                    screen.retryState = NNScreen.Retry.IDLE
                    if (leftEntry(screen, url, entry)) { if (intercepted == null && screen.bundle === asked) keepLate(screen, asked, url, entry, null, requestedAt); return@post }
                    Log.w(TAG, "load ${logged(screen.route)}: $error")
                    // what shows stays; but a deployment that cannot be adopted never completes a prefetched shell with
                    // holes (a page's loading.tsx skeleton, the layouts around an empty page): an error that says why, as
                    // iOS (NNRouter's otherDeployment `failed`) and `refresh` here
                    val p = screen.payload
                    // (an error page shown: its retry failed, the error again; a prefetched shell with holes, a dynamic
                    // page's loading.tsx from a prefetch: the error in its place, never a loading state left for good)
                    val holes = screen.source == "prefetch" && p != null && (!p.isComplete || p.isPartial == true)
                    // (a link to the entry below, askAgain: the page as it was left)
                    val kept = screen.keptPayload
                    if (holes && other == null && kept != null && kept.first == url) { screen.keptPayload = null; show(screen, kept.second, v, "visited"); return@post }
                    // (a kept page a waiting navigation opened again, `showKept`: its old content is hidden, nothing shows
                    // until the answer, so the error page, as for a held push: `show` reveals it)
                    if (screen.source != "none" && screen.source != "loading" && screen.source != "error" && !holes &&
                        screen.keptOnAnswer?.route != url &&
                        (other == null || (p != null && p.isComplete && p.isPartial != true))) return@post
                    val b = screen.bundle
                    // the launch route offline: the page an earlier session got (NNLastLaunch), stale until the network is back
                    val stored = if (other == null && screen === NNLaunch.screen && screen.interception == null) NNLastLaunch.payload(b, screen.route) else null
                    if (stored != null) {
                        screen.renderedBy = b.key
                        show(screen, stored, v, "stored")
                        watchNetwork()
                        return@post
                    }
                    val notFound = if (unmatched && other == null) b.payload("/_not-found")?.let { try { Flight.parse(it, b.payloadMap) } catch (e: Exception) { null } } else null
                    val message = if (other != null) unadoptable(other.key, NNHttp.origin(b), b.key) else failure(b, error)
                    // a slot entry that showed nothing: the entry goes, the page under it stays as it is (an error page
                    // would replace it whole: the slot's error has no place of its own), the error in a toast
                    if (screen.slotEntry != null && screen.interception == null) {
                        main.post { if (abandonSegment(screen)) report(message) }
                        return@post
                    }
                    if (notFound != null) show(screen, notFound, v, "error") else showError(screen, message, loading, screen.laidOutFor ?: v)
                }
            }
            if (other != null) { // another deployment rendered it (SPEC §15.1): never shown; that deployment is adopted first
                Log.i(TAG, "${logged(screen.route)}: answered by deployment ${other.key ?: "(none named)"}, the app runs ${asked.key}: not rendered")
                main.post {
                    if (navigation.superseded || screen.isDetached || screen.bundle !== asked) return@post
                    val page = pages.lastOrNull()?.takeIf { it.screen === screen }
                    // a modal navigation with nothing of its own to show: its URL's full page (the web's hard navigation
                    // to it shows that page), a pushed entry with its loading state (below), in place of the modal
                    if (page != null && page.isModal && (screen.source == "none" || screen.source == "loading")) {
                        // the modal entries on top leave (a link inside a sheet: its page goes too), as iOS's showFullPage
                        val leaving = ArrayList<Page>()
                        while (pages.size > 1 && pages.last().isModal) leaving.add(0, pages.removeAt(pages.size - 1).also { screens.remove(it.screen) })
                        for (p in leaving) NNIslands.screenRemoved(p.screen)
                        openInPlace(screen.route, leaving, null)
                        NNDeployments.answered(other, screen.route) {}
                        return@post
                    }
                    // `next dev` (its payloads' build id): no deployment to adopt, a release build never renders it
                    if (other.key == DEV_BUILD_ID) failed() else NNDeployments.answered(other, screen.route) { failed() }
                }
                // a page with nothing to show yet: its loading state (the app's layouts, nothing in the page's place)
                // until that deployment is adopted (then it loads from it) or the user's Reload; never its payload
                if (modal == null) NNCore.post {
                    if (navigation.superseded || screen.isDetached || screen.bundle !== asked || screen.source != "none") return@post
                    show(screen, waitingState(asked, screen.route, loading), v, "loading")
                }
                return@request
            }
            fun take(belowChecked: Boolean) {
                NNCore.post {
                    stream?.first?.finished = true
                    if (navigation.superseded || screen.isDetached || screen.bundle !== asked) return@post // a switch to another deployment since: its own request
                    if (leftEntry(screen, url, entry)) { if (intercepted == null) keepLate(screen, asked, url, entry, payload, requestedAt); return@post }
                    screen.lateAnswers.remove(entry)
                    if (payload != null && notIntercepted(screen, payload)) return@post
                    if (payload != null) {
                        // redirected: whether it went back to the page below decides on main (the pages), then here again
                        val landed = payload.redirectedTo?.takeIf { intercepted == null && it != url }
                        if (landed != null && !belowChecked) { main.post { if (!navigation.superseded && !returnsBelow(screen, landed)) take(true) }; return@post }
                        if (intercepted == null) visited(asked, url, payload, requestedAt)
                        screen.renderedBy = asked.key
                        adoptRedirect(screen, payload)
                        return@post show(screen, screen.shown(payload), v, "server")
                    }
                    failed()
                }
            }
            take(false)
        }
    }

    /** A navigation answered by something that is no page of the app (`doc`: a document of the app's server; null: a
     *  redirect to another origin, `url`): Next's client loads it as a new document. The entry the navigation pushed,
     *  while it shows nothing of its own, goes (Back from that document returns to the page before); then another origin
     *  opens outside the app (the auth panel or the browser), text (HTML, JSON, plain text, XML) in the document dialog
     *  (NNServerActions.showDocument), anything else (a PDF, an attachment) in the system (ACTION_VIEW: the browser shows
     *  or downloads it). An entry that cannot go (the launch's, a tab's first page) shows where the document went
     *  (iOS NNRouter.leave). Main. */
    private fun leave(screen: NNScreen, url: String, doc: NNHttp.Response?) {
        if (screen.isDetached) return
        if ((screen.source == "none" || screen.source == "loading") && abandonSegment(screen)) {
            // (a segment entry that showed nothing: it goes, as a pushed page would)
        } else if (screen.source == "none" || screen.source == "loading") {
            val page = poppable(screen)
            if (page != null) pop(page)
            else NNCore.post { showError(screen, if (doc == null) "Opened $url in the browser." else "${screen.route} is a document, not a page.", null, null) }
        }
        val type = doc?.header("Content-Type")?.lowercase() ?: ""
        val attachment = doc?.header("Content-Disposition")?.lowercase()?.startsWith("attachment") == true
        when {
            doc == null -> openExternal(url)
            !attachment && (type.startsWith("text/") || type.contains("json") || type.contains("xml")) -> NNServerActions.showDocument(url, doc)
            else -> activity?.let { view(it, url) }
        }
    }

    /** `screen`'s page when it is the top entry a navigation pushed and can go (not the launch's, not a tab's first
     *  page), while it shows nothing of its own (`leave`, `returnsBelow`). Main. */
    private fun poppable(screen: NNScreen): Page? =
        pages.lastOrNull()?.takeIf { it.screen === screen && pages.size >= maxOf(2, outer + 2) && (screen.source == "none" || screen.source == "loading") }

    /** Main: `page` (the top entry) goes without a transition, the one below shows again. */
    private fun pop(page: Page) {
        endTransitions()
        val below = restoreLent(pages[pages.size - 2])
        showBelow(below, 0f)
        remove(page)
        restoreNextUrl(below)
        applyVisibility()
        topChanged(below.screen)
        NNIslands.routeChanged(below.screen, pop = true)
    }

    /** Main: a navigation's answer redirected to the route of the entry below (a proxy sending a signed-out user back to
     *  the page they came from): the fetch followed it to the URL shown, so Next's HistoryUpdater replaces that entry
     *  (NAV-1): the pushed entry, showing nothing yet, goes and the page below stays as it was (Chrome: the same render;
     *  iOS NNRouter.follow). False: not that case (the screen moves to where it landed, `adoptRedirect`). */
    /** Main: the top page's segment entry whose navigation showed nothing yet goes (back to the entry before it, its
     *  content still shown; nothing ahead of it). False: `screen` has none. */
    private fun abandonSegment(screen: NNScreen, to: String? = null): Boolean {
        val page = pages.lastOrNull()?.takeIf { it.screen === screen && it.segmentPending >= 0 && it.segmentPending == screen.documents.index } ?: return false
        if (to != null && screen.documents.routes.getOrNull(screen.documents.index - 1) != to) return false
        traverseDocument(-1, slides = false)
        dropForwardDocuments(screen)
        page.segmentEntries.keys.removeAll { it > screen.documents.index }
        return true
    }

    private fun returnsBelow(screen: NNScreen, to: String): Boolean {
        if (abandonSegment(screen, to)) return true
        val page = poppable(screen)?.takeIf { !it.isModal && pages[pages.size - 2].screen.route == to } ?: return false
        pop(page)
        // The redirect can follow a mutation. Revalidate the page it exposed.
        pages.lastOrNull()?.screen?.let { refresh(it, fresh = true) }
        return true
    }

    /** nn-core: the snapshots of `screen`'s answer for `url` while it streams and what takes them (`render`, once the
     *  frame of what shows is applied; coalesced), as iOS's NNRouter.refresh: only for a page that shows nothing, its
     *  loading state or a shell with holes (complete content is replaced by the whole answer), and each snapshot only
     *  under nav/NNStreamSnapshots' rule and `accept` (a modal route's: its slot shows the intercepting route).
     *  `samePage`: another URL of the page shown (`showInPlace`): its content stays unless a boundary is new (a key on
     *  the way to it changed, or an island remounted its server children since the URL changed:
     *  NNStreamSnapshots.commitsFallback). */
    private fun snapshots(screen: NNScreen, url: String, asked: NNBundle, samePage: Boolean = false, fed: NNStreamSnapshots? = null,
                          accept: (NNRoutePayload) -> Boolean = { true }, render: (NNRoutePayload) -> Unit):
        Pair<NNStreamSnapshots, (NNRoutePayload) -> Unit>? {
        // (a segment entry's swap still to come: what shows is the entry before's)
        val shownNow = { if (screen.pendingSwap != null) null else screen.payload }
        if (!NNStreamSnapshots.wanted(shownNow(), screen.source == "loading", samePage)) return null
        val stream = fed ?: NNStreamSnapshots(asked.moduleMap) // (`fed`: a request already running, NNLaunch.Held)
        val entry = screen.documents.render // (another entry of the URL: not this request's, `leftEntry`)
        var latest: NNRoutePayload? = null
        return stream to { p: NNRoutePayload ->
            val scheduled = latest != null
            latest = p
            if (!scheduled) screen.afterApplied(Runnable { NNCore.post {
                val snapshot = latest ?: return@post
                latest = null
                if (screen.isDetached || screen.bundle !== asked || leftEntry(screen, url, entry)) return@post
                if (!accept(snapshot) || !stream.shows(snapshot, shownNow(), screen.source == "loading", samePage,
                                                       remounted = screen.slotRemounts != screen.slotRemountsAtRoute,
                                                       depth = screen.pendingSwap?.depth ?: 0)) return@post
                stream.streamed = true
                render(snapshot)
            } })
        }
    }

    /** The server answered `screen`'s request through an HTTP redirect (next.config `redirects`, the app's proxy, a
     *  redirect answering `router.refresh()`): the screen moves to where it landed, its history entry replaced, as iOS's
     *  router opens the Location (NNRouter.follow) and a browser's URL follows. nn-core, before the payload renders. */
    fun adoptRedirect(screen: NNScreen, payload: NNRoutePayload) {
        val to = payload.redirectedTo ?: return
        if (screen.interception != null || to == screen.route) return
        landed(screen, to)
    }

    /** nn-core: `screen`'s request was redirected to `to` (an app route): its route, history entry and next/navigation
     *  follow (`adoptRedirect`; a dev session's NNDevClient.refresh, which follows the Location itself). */
    fun landed(screen: NNScreen, to: String) {
        Log.i(TAG, "${logged(screen.route)}: redirected to ${logged(to)}")
        val from = screen.route
        screen.route = to
        val d = screen.documents // (a segment entry's: that entry, the ones before it stay, and its Next-Url follows)
        screen.documents = if (d.index > 0) d.replacing(to, to) else NNScreen.Documents(listOf(to), 0)
        if (d.index > 0 && screen.inPlaceInterception == null) screen.nextUrl = to.substringBefore('?').substringBefore('#')
        // a segment push not announced yet (this answer is its first payload): it announces where it landed, right before
        // its islands mount (`announceRoute`, in `show`). Posted instead, it came after them: they mounted on the page
        // left's route, and Vela EAP's landing (its URL synced from `location` on mount) replaced `/privacy-policy` →
        // `/home` → `/` with `/privacy-policy?lang=en` (vela-eap-rerun; iOS sends the route before the mount)
        if (screen.announce == from) screen.announce = to else NNIslands.routeChanged(screen, pop = false)
    }

    /** A prerendered shell with dynamic holes (Suspense fallbacks the build could not fill: per-request data) is
     *  completed from the server when there is one: the live payload is patched into it (nn-core). */
    fun completeLive(screen: NNScreen, launch: Boolean = false) {
        val p = screen.payload ?: return
        if (NNHttp.origin(screen.bundle) == null) return
        if (p.isComplete && p.isPartial != true) return revalidate(screen, launch)
        // offline (or no server answering) the prerendered shell stays as it is
        refresh(screen, rerenderOnFailure = false)
    }

    /** SPEC §15.3: a complete bundled page (or an adopted deployment's whole initial shell) is the server's own bytes
     *  unless another deployment answers, so the deployment that answers this app's requests decides (the pinned one,
     *  else the latest check's): the deployment that rendered it, nothing; the one the app runs (the page is the
     *  embedded deployment's), the page loads from it; another, the page stays until the app adopts that deployment (its
     *  Flight ids are another build's); a server whose answer names none, the page loads. Release only (dev bundles
     *  reload themselves). Any thread. */
    private fun revalidate(screen: NNScreen, launch: Boolean) {
        val ours = screen.renderedBy ?: return
        if (NNDeployments.running(screen.bundle) == null) return
        val url = screen.route
        val entry = screen.documents.render
        // (a navigation left the page while the check ran: the page it opened made its own request; this one asks when it
        // is gone back to)
        val ask = { NNCore.post {
            if (screen.isDetached) return@post
            val left = leftEntry(screen, url, entry) && (screen.pendingSwap != null || screen.payloadRoute == screen.route || screen.parkedSegments.values.any { it.route == url })
            if (left) keepLate(screen, screen.bundle, url, entry, null, 0.0) else refresh(screen, rerenderOnFailure = false)
        } }
        main.post {
            if (screen.isDetached) return@post
            NNDeployments.answering(url) { check ->
                if (screen.isDetached) return@answering
                when {
                    // the same deployment can render it anew (ISR, revalidatePath, draft mode), or answers the URL per request (a
                    // proxy, also where a rewrite it once made names another page): the server's page, as a browser's document
                    // request would get it
                    check is NNDeployments.Check.Build && check.key == ours -> NNRoutes.of(screen.bundle.manifest).let { table ->
                        if (table.match(url)?.page?.revalidate == true ||
                            table.serverDecides(NNBasePath.server(url.substringBefore('?')), unknown = false) ||
                            (launch && screen.bundle.bypassesPrerender(url))) ask()
                    }
                    check === NNDeployments.Check.Unreachable -> {}
                    check is NNDeployments.Check.Build && check.key == screen.bundle.key -> {
                        Log.i(TAG, "${logged(url)}: the app runs deployment ${check.key} (the page shown is $ours's): loading the page")
                        ask()
                    }
                    check is NNDeployments.Check.Build -> Log.i(TAG, "${logged(url)}: the server runs deployment ${check.key}, the app ${screen.bundle.key}: kept until the app adopts it")
                    else -> ask()
                }
            }
        }
    }

    /** The launch screen's first frame is on screen: its prerendered shell's dynamic holes come from the server now, or
     *  the page of a route the launch showed with its loading state (NNLaunch). */
    fun firstFrameShown(screen: NNScreen) = NNCore.post {
        val live = screen.answeredLive.also { screen.answeredLive = false }
        if (live && screen.payload?.let { it.isComplete && it.isPartial != true } == true) return@post // (NNScreen.answeredLive)
        if (screen.source == "error" || screen.source == "stored") { watchNetwork(); return@post } // (offline: NNLaunch)
        if (screen.source != "loading") return@post completeLive(screen, launch = true)
        val match = NNRoutes.of(screen.bundle.manifest).match(screen.route)
        val held = NNLaunch.takeHeld(screen)
        // what shows is the shell its error page or waiting state is built in: the loading state or the waiting state,
        // never the launch request's first rows (the page itself: at depth 0 its error would replace the root layout,
        // a tab bar), whose error shows in the app's layouts (errorPage), as one within the hold and on iOS
        val shell = if (held?.firstRows != null) null else screen.payload?.let { it to (match?.page?.loadingDepth ?: 0) }
        fetch(screen, screen.laidOutFor, shell, match == null, held = held)
    }

    /** nn-core, right before a payload renders into `screen` (`show`; a dev session's NNDevClient.show): a segment push's
     *  route, announced then (its islands mount on it: pushSegment). */
    fun announceRoute(screen: NNScreen) {
        screen.announce?.let { r -> screen.announce = null; if (r == screen.route) NNIslands.routeChangedNow(screen, pop = false, screen.announcesTraversal) }
    }

    /** nn-core: renders `payload` (from `source`, NNScreen.source) and lays it out. What replaces the loading state or
     *  prefetched shell shown first is announced on main once applied: the tap probe's content line, and after a loading
     *  state the launch's content-ready mark. */
    private fun show(screen: NNScreen, payload: NNRoutePayload, v: NNViewport?, source: String) {
        if (screen.isDetached) return
        screen.keptOnAnswer?.let { k -> // (a kept page or segment a waiting navigation opened again: nothing shows before its answer)
            if (k.route != screen.route) dropKeptOnAnswer(screen)
            else if (source == "error" || payload.isComplete && payload.isPartial != true) { screen.keptOnAnswer = null; k.put(source == "error") }
            else return
        }
        if (screen.restoredState) { // (a kept page, `showKept`: incomplete payloads would drop islands still pending in them;
            // what a navigation cached shows, as Next shows it, and the page waits on for the complete one; when the kept
            // content holds client state in a boundary (`keptStateInBoundaries`), the boundaries it leaves pending show their
            // fallback over the kept content instead, which the complete payload renders over: iOS NNRouter.render)
            val complete = payload.isComplete && payload.isPartial != true
            if (!complete && payload.fromNavigationCache && screen.keptStateInBoundaries) {
                if (screen.holdKept(dev.nextnative.dom.NNSuspense.pendingFallbacks(payload.tree))) screen.document.flush()
                return
            }
            if (!complete && !payload.fromNavigationCache) return
            screen.restoredState = !complete
            if (complete) { screen.releaseKept(); screen.keptPayload = null }
        }
        if (source != "error" && follows(screen, payload)) return
        val before = screen.source
        screen.source = source
        screen.updateError = false
        screen.retryState = NNScreen.Retry.IDLE
        screen.payloadRoute = if (source == "loading" || source == "error") null else screen.route
        val vt = if (screen.hasShown) dev.nextnative.render.NNViewTransition.beginReplace(screen.document, screen.document.root, payload.tree) else null
        val fresh = v != null && screen.laidOutFor == null
        val flushes = screen.document.flushes
        val t0 = System.nanoTime()
        val refreshesAll = source != "loading" && source != "error" && screen.pendingSwap?.refreshesAll == true
        announceRoute(screen)
        screen.render(payload, viewport = v)
        // a revalidating action's redirect: the swap put the target's segment in; its answer is the whole route, which
        // the layouts it shares with the page left render too (Next's FreshnessPolicy.RefreshAll; iOS NNRouter.render)
        if (refreshesAll && screen.swapped) screen.render(payload, viewport = v)
        // (a new page whose islands mounted is laid out by their mount's flush, for its viewport: once is enough)
        if (fresh && screen.document.flushes != flushes && !screen.document.commitPending) Unit
        // (a segment swap in a document laid out for this viewport: its layout only)
        else if (v != null && !(screen.swapped && screen.laidOutFor == v)) screen.applyViewport(v) else screen.document.flush()
        if (NNTapProbe.enabled) Log.i("NNSeg", "show $source ${screen.route}: render + layout ${(System.nanoTime() - t0) / 100_000 / 10.0} ms")
        vt?.run(screen.document, screen.document.root)
        inPlaceWait?.let { (s, r) -> // (after the flushes the render scheduled)
            if (s === screen && r == screen.payloadRoute) NNCore.post { screen.afterApplied(Runnable { inPlaceShown(screen, r) }) }
        }
        if (source != "loading" && NNSplash.waitsForContent) NNCore.post { screen.afterApplied(Runnable { NNSplash.contentShown(screen) }) }
        if (NNSplash.holdsPaint && screen === top) NNSplash.painted(screen, payload) // a launch's splash, until its route paints
        if ((before == "loading" || before == "prefetch") && source != "loading") NNCore.post { // after the flushes the render scheduled
            screen.afterApplied(Runnable {
                NNTapFrames.contentShown(screen.route, source)
                if (before == "loading") screen.onContent?.let { screen.onContent = null; it() }
            })
        }
        NNScreenMarks.update(screen) // (bench launches: the navigation's screen mark)
    }

    /** The build id of `next dev`'s payloads. */
    const val DEV_BUILD_ID = NNServerHints.DEV_BUILD_ID

    /** The client cache's clock (seconds): a test script's fixed clock (NNClientCache.testNow) when set. */
    fun clock(): Double = NNClientCache.testNow ?: (android.os.SystemClock.uptimeMillis() / 1000.0)

    /** A page's complete response (a page's own, not a modal's), requested at `requestedAt`: later navigations to
     *  `route` show it within its dynamic stale time (NNClientCache). Any thread. */
    fun visited(bundle: NNBundle, route: String, payload: NNRoutePayload, requestedAt: Double) {
        NNPrefetch.visits.store(route, payload, requestedAt, clock(), NNClientCache.configured(bundle.manifest, "dynamic"))
        // its loading state (cut at the route's `sharedLoading`) is the one every other URL of the route shows at once
        // (loadingState; iOS NNRouter.keepLoadingState)
        val page = NNRoutes.of(bundle.manifest).match(route)?.page ?: return
        val depth = page.sharedLoading ?: return
        NNRoutes.loadingState(payload, depth)?.let { NNPrefetch.visits.keepLoadingState(page.page, it, bundle.key) }
    }

    /** Why a release build shows no payload from a server running deployment `key` it could not adopt (model/NNServerHints). */
    fun unadoptable(key: String?, origin: String?, app: String?): String = NNServerHints.unadoptable(key, origin, app, NNDeployments.refusal(key))

    /** nn-core: the error page of `route`: in its loading state's layouts (`loading`: with its depth), else in those it
     *  shares with a bundled page (NNRoutes.errorShell: at least the root layout, the 404 page's), so the app's chrome
     *  (a tab bar) and back stay; below the status bar of an edge-to-edge page (`v`: the viewport it lays out for). */
    fun errorPage(bundle: NNBundle, route: String, message: String, loading: Pair<NNRoutePayload, Int>? = null, v: NNViewport? = null,
                  retrying: Boolean = false, title: String? = null, button: String = "Try again", retry: Boolean = true,
                  card: dev.nextnative.nav.NNUpdatePageCard? = null): NNRoutePayload {
        val shell = loading ?: layouts(bundle, route)
        val top = if (shell != null && coversWindow(shell.first)) (v?.top ?: 0) / bundle.fonts.density.toDouble() else 0.0
        return NNRoutes.errorPayload(route, message, shell?.first, shell?.second ?: 0, top, retry = retry, retrying = retrying, title = title, button = button,
                                     colors = NNSplash.errorColors, card = card)
    }

    /** What an error page says for a request that failed with `error` (NNHttp's message): a dev server's cause, a fix
     *  for a server on the local network, the connection (NNServerHints.OFFLINE), else the message itself. */
    fun failure(bundle: NNBundle, error: String?): String =
        error?.let { NNDevHooks.describeError?.invoke(it) ?: NNServerHints.network(it, NNHttp.origin(bundle)) ?: NNServerHints.connectivity(it) } ?: error ?: "Load failed"

    /** nn-core: `screen` shows its error page (`errorPage`), which its "Try again" and the network's return retry. */
    private fun showError(screen: NNScreen, message: String, loading: Pair<NNRoutePayload, Int>?, v: NNViewport?) {
        screen.errorShown = message to loading
        screen.updateError = false
        show(screen, errorPage(screen.bundle, screen.route, message, loading, v), v, "error")
        watchNetwork()
        main.post { armRetries() }
    }

    /** nn-core: the launch route's server has not answered within the splash's deadline (NNSplash.PAINT_DEADLINE_MS):
     *  its error page, retried as any. iOS
     *  NNRouter.launchTimedOut. */
    fun launchTimedOut(screen: NNScreen) {
        if (screen.isDetached) return
        Log.w(TAG, "launch ${logged(screen.route)}: no answer in ${NNSplash.paintDeadlineMs / 1000} s: its error page")
        showError(screen, dev.nextnative.model.NNServerHints.SLOW, null, screen.laidOutFor)
        // Without a tap the original request can still finish, even after the first backoff tick.
        screen.retryState = NNScreen.Retry.SLOW_LAUNCH
    }

    /** G1 (NNDeployments.gone): the tapped page, which waits for a deployment the server no longer serves, says "Update
     *  to continue"; its button updates the app (the user's Reload), nothing retries it by itself. Main. */
    fun showUpdateError(screen: NNScreen, busy: Boolean = false, failed: Boolean = false) = NNCore.post {
        // Check after the busy render on nn-core. During show() updateError is briefly false.
        if (screen.isDetached || failed && !screen.updateError) return@post
        val message = "This screen needs the new version of the app."
        screen.errorShown = message to null
        val a = activity
        val dark = a != null && (a.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        val accent = NNAppAccent.pick(a?.let { NNAppAccent.app(it) }, dark)
        val card = dev.nextnative.nav.NNUpdatePageCard(dark, appIcon(), if (failed) "The update did not finish. Check your connection and try again." else null,
                                                       accent, NNAppAccent.on(accent))
        show(screen, errorPage(screen.bundle, screen.route, message, null, screen.laidOutFor, title = "Update to continue", button = "Update",
                               retrying = busy, card = card), screen.laidOutFor, "error")
        screen.updateError = true // (after show: show clears it)
    }

    /** The app's icon as a PNG data: URL (G1's card), made once. */
    @Volatile private var appIconUri: String? = null
    private fun appIcon(): String? = appIconUri ?: activity?.let { a ->
        try {
            val px = (64 * a.resources.displayMetrics.density).toInt()
            val bitmap = android.graphics.Bitmap.createBitmap(px, px, android.graphics.Bitmap.Config.ARGB_8888)
            a.applicationInfo.loadIcon(a.packageManager).apply { setBounds(0, 0, px, px) }.draw(android.graphics.Canvas(bitmap))
            val out = java.io.ByteArrayOutputStream()
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out)
            "data:image/png;base64," + android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP)
        } catch (e: Exception) { null }
    }?.also { appIconUri = it }

    /** E1's offline blocker (contract §1.3.6): a page showing an embedded shell whose holes the server never filled (its
     *  request failed) would wait with no word and never be asked again: its error page instead, as a page awaiting its
     *  payload shows (the launch route: the page an earlier session got, NNLastLaunch, when there is one). nn-core. */
    private fun blocked(screen: NNScreen, error: String?) {
        if (screen.isDetached) return
        val b = screen.bundle
        val stored = if (screen === NNLaunch.screen && screen.interception == null) NNLastLaunch.payload(b, screen.route) else null
        if (stored != null) {
            screen.renderedBy = b.key
            show(screen, stored, screen.laidOutFor, "stored")
            watchNetwork()
            return
        }
        showError(screen, failure(b, error), null, screen.laidOutFor)
    }

    /** "Try again" on `screen`'s error page (NNRoutes.RETRY_ATTRIBUTE; G1's page: its Update), and every error page and
     *  stored launch page once the device is online again (`watchNetwork`): the page asked anew in place, its error page
     *  dimmed meanwhile; a failure shows the error again (a stored page stays). Any thread. iOS NNRouter.retry. */
    fun retry(screen: NNScreen) {
        if (screen.updateError && screen.source == "error") { showUpdateError(screen, busy = true); main.post { NNDeployments.reload() }; return }
        NNCore.post { retryNow(screen, manual = true) }
    }

    /** A retry nobody tapped (the network's return, the activity's resume, the backoff): an error page with a retry, a
     *  stored launch page (the network only: `stored`), never G1's page. Any thread. */
    private fun retryByItself(screen: NNScreen, stored: Boolean) {
        if (screen.updateError || (screen.source == "stored" && !stored) || (screen.source == "error" && screen.errorShown == null)) return
        NNCore.post { retryNow(screen, manual = false) }
    }

    private fun retryNow(screen: NNScreen, manual: Boolean) {
        if (screen.isDetached || (screen.source != "error" && screen.source != "stored")) return
        when (screen.retryState) {
            NNScreen.Retry.BUSY -> return
            NNScreen.Retry.SLOW_LAUNCH -> {
                if (!manual) return
                screen.navigationRequest?.superseded = true
            }
            NNScreen.Retry.IDLE -> Unit
        }
        val v = screen.laidOutFor
        val (message, loading) = screen.errorShown ?: (null to null)
        if (screen.source == "error" && message != null) show(screen, errorPage(screen.bundle, screen.route, message, loading, v, retrying = true), v, "error")
        screen.retryState = NNScreen.Retry.BUSY // (after show: show clears it; the answer's show or failure clears it)
        val match = NNRoutes.of(screen.bundle.manifest).match(screen.route)
        fetch(screen, v, loading ?: loadingState(screen.bundle, match, screen), match == null)
    }

    // the backoff (contract §1.3.6 c): the top page's error page asked again 2 s, 5 s, 15 s, 30 s after it showed,
    // then every 60 s, while it is the top page and the activity is resumed (main)
    private val retryDelays = longArrayOf(2_000, 5_000, 15_000, 30_000, 60_000)
    private var backoffScreen: NNScreen? = null
    private var backoffStep = 0
    private var foreground = false
    private var backoffArmed = false
    private val backoffTick = Runnable {
        backoffArmed = false
        val s = backoffScreen
        if (s != null && foreground && pages.lastOrNull()?.screen === s && s.source == "error") { retryByItself(s, stored = false); backoffStep++ }
        armRetries()
    }

    /** Arms the backoff for the top page's error page (another page's starts again at 2 s; one armed for it stays);
     *  nothing when the top page shows none or the activity is not resumed. Main. */
    private fun armRetries() {
        val s = pages.lastOrNull()?.screen?.takeIf { foreground && it.source == "error" && it.errorShown != null && !it.updateError }
        if (s == null || s !== backoffScreen) { main.removeCallbacks(backoffTick); backoffArmed = false }
        if (s == null) { backoffScreen = null; return }
        if (s !== backoffScreen) { backoffScreen = s; backoffStep = 0 }
        if (backoffArmed) return
        backoffArmed = true
        main.postDelayed(backoffTick, retryDelays[minOf(backoffStep, retryDelays.size - 1)])
    }

    /** The activity resumed (MainActivity): every error page with a retry is asked again, and the backoff runs. Main. */
    fun resumed() {
        foreground = true
        for (p in allPages()) if (p.screen.source == "error") retryByItself(p.screen, stored = false)
        armRetries()
    }

    /** The activity paused: no backoff in the background. Main. */
    fun paused() {
        foreground = false
        main.removeCallbacks(backoffTick)
        backoffArmed = false
    }

    /** The default network's callback (main): registered with the first error page, it retries every error page and
     *  stored page when a network with internet comes (`retry`). */
    private var network: android.net.ConnectivityManager.NetworkCallback? = null

    private fun watchNetwork() { main.post { watchNetworkNow() } }

    private fun watchNetworkNow() {
        if (network != null) return
        val cm = activity?.getSystemService(android.net.ConnectivityManager::class.java) ?: return
        var up = cm.activeNetwork // (registering calls back for the network up now: no change, no retry)
        val callback = object : android.net.ConnectivityManager.NetworkCallback() {
            override fun onAvailable(n: android.net.Network) {
                main.post { if (n == up) up = null else { up = null; for (p in allPages()) retryByItself(p.screen, stored = true) } }
            }
        }
        try { cm.registerDefaultNetworkCallback(callback); network = callback } catch (e: Exception) {}
    }

    /** The viewport export of `payload` has `viewport-fit=cover` (SPEC §10.5: the page is edge to edge; NNScreen adopts it). */
    private fun coversWindow(payload: NNRoutePayload): Boolean =
        payload.metadata.viewport?.split(',')?.any { it.replace(" ", "").lowercase() == "viewport-fit=cover" } == true

    // MARK: back

    /** Back (main): closes the top screen's topmost sheet or overlay; else pops the top screen with a slide (a route
     *  sheet slides down, or cross-fades back to the same slot's previous modal); at another tab's first page, selects
     *  the first tab. False at the root (the system then finishes the activity). */
    /** A key down/up the page takes (MainActivity.dispatchKeyEvent; dom/NNFocus): Tab / Shift-Tab always (also out of
     *  a field), Enter, Space, the arrows, Home, End and the page keys while a focused element is not a field; with
     *  nothing focused Space, the arrows, Home, End and the page keys (they scroll). Its up goes with its down. Main. */
    private var keyTaken = -1
    /** The down time of the last Tab down seen. */
    private var tabDown = 0L

    fun key(e: android.view.KeyEvent): Boolean {
        if (e.action == android.view.KeyEvent.ACTION_DOWN && !e.isSystem &&
            e.flags and android.view.KeyEvent.FLAG_SOFT_KEYBOARD == 0) inputModality.pointer = false
        val code = e.keyCode
        if (e.action == android.view.KeyEvent.ACTION_UP) {
            if (code == keyTaken) { keyTaken = -1; return true }
            // the first Tab after touches: leaving touch mode on its down consumed it when that gave a view focus
            // (ViewRootImpl.checkForLeavingTouchModeAndConsume): only its up comes; Chrome moves focus on that Tab
            if (code != android.view.KeyEvent.KEYCODE_TAB || e.downTime == tabDown || e.isAltPressed || e.isCtrlPressed || e.isMetaPressed) return false
            val doc = pages.lastOrNull()?.screen?.document ?: return false
            val forward = !e.isShiftPressed
            NNCore.post { dev.nextnative.dom.NNFocus.move(doc, forward) }
            return true
        }
        if (e.action != android.view.KeyEvent.ACTION_DOWN || e.isAltPressed || e.isCtrlPressed || e.isMetaPressed) return false
        val doc = pages.lastOrNull()?.screen?.document ?: return false
        when (code) {
            android.view.KeyEvent.KEYCODE_TAB -> {
                tabDown = e.downTime
                val forward = !e.isShiftPressed
                NNCore.post { dev.nextnative.dom.NNFocus.move(doc, forward) }
            }
            android.view.KeyEvent.KEYCODE_ENTER, android.view.KeyEvent.KEYCODE_NUMPAD_ENTER, android.view.KeyEvent.KEYCODE_SPACE,
            in dev.nextnative.dom.NNFocus.STEP_KEYS.keys -> {
                val key = if (code == android.view.KeyEvent.KEYCODE_SPACE) " " else dev.nextnative.dom.NNFocus.STEP_KEYS[code] ?: "Enter"
                val shift = e.isShiftPressed
                val f = doc.focusedElement
                if (f == null) { // nothing focused: the page's scroll keys (Chrome's); a web island's focused page keeps its own
                    if (key == "Enter" || pages.lastOrNull()?.view?.findFocus().let { it is android.widget.EditText || it is android.webkit.WebView }) return false
                    NNCore.post { dev.nextnative.dom.NNFocus.pageKey(key, shift, doc) }
                } else {
                    if (dev.nextnative.forms.NNControl.kind(f).let { it == dev.nextnative.forms.NNControl.TEXT || it == dev.nextnative.forms.NNControl.AREA }) return false
                    NNCore.post { dev.nextnative.dom.NNFocus.key(key, shift, doc) }
                }
            }
            else -> return false
        }
        keyTaken = code
        return true
    }

    /** Escape (a hardware keyboard, MainActivity.dispatchKeyEvent): what back closes first, never the page; false when
     *  nothing is open (the key goes on). Main thread. */
    fun escape(): Boolean = closeTopOverlay()

    /** Back and Escape: the top page's topmost overlay closes (an overlay sheet, a modal <dialog> or auto popover, an
     *  inline overlay), as Escape closes any of them on the web (an AlertDialog's too: Base UI disables only pointer
     *  dismissal). False when none is open. */
    private fun closeTopOverlay(): Boolean {
        val topPage = pages.lastOrNull() ?: return false
        val topScreen = topPage.screen ?: return false
        // an open sheet (a Drawer, a Dialog presented as one) closes first, as Escape does on the web: down at once,
        // then JS hears `dismiss` (escape-key)
        val sheet = topPage.view.sheets.overlayTop
        if (sheet != null && sheet.spec.order > topScreen.inlineTopOrder) { sheet.dismissByUser("escape-key", 0f); return true }
        // a modal <dialog> or an auto popover (the top layer: a close request, as back is in Chrome on Android)
        if (topScreen.document.topLayer.closeable) {
            NNCore.post { topScreen.document.topLayer.closeRequest() }
            return true
        }
        // an inline overlay (a menu, a dialog drawn as on the web) likewise, through JS
        if (topScreen.document.overlays.openCount > 0) {
            NNCore.post { topScreen.document.overlays.dismissTop("escape-key") }
            return true
        }
        return false
    }

    /** `documents`: a same-document entry first (false: history.go past them pops the page). `types`: a navigation to the
     *  page below (a Link, router.push: open) with its transition types: its view transition plays, as in Chrome (a
     *  history back plays none: `--ez NNVTBack true`). `system`: the system's Back (a gesture, the button, the
     *  automation's); JS's history.back() / router.back() and a link to the page below are history traversals only: no
     *  overlay closes first and a tab's first page goes nowhere (web: history.back() never closes a dialog; iOS
     *  NNRouter.back). */
    fun back(documents: Boolean = true, types: List<String>? = null, system: Boolean = true, checked: Boolean = false): Boolean {
        navigationsCount.incrementAndGet()
        if (system && NNAuthSheet.cancelIfShown()) return true // (API 29–32: the panel registers no back callback there)
        NNDeployments.userInput()
        endTransitions()
        // a pushed (or replacing, or modal) page whose navigation has not committed (nothing of it shown, or held for an
        // island): Next never wrote its history entry, so back leaves the page shown, to the entry before it, and the
        // pending navigation never commits (Chrome: back during the wait shows that entry; forward, the page shown)
        heldPush()?.let { remove(it) }
        val topPage = pages.lastOrNull()
        val topScreen = topPage?.screen
        if (system && topPage != null && topScreen != null) {
            if (closeTopOverlay()) return true
            // a web island's open modal dialog, auto popover or CloseWatcher (UI SDK's popups): a close request to its
            // page, as Chrome on Android sends Back (web/NNWebIslandView closeable, island.js closers.js)
            dev.nextnative.web.NNWebIslandView.closeable(topPage.view)?.let { it.closeRequest(); return true }
        }
        // a traversal away from a page whose navigate listeners may cancel it: they answer first (as a link's, `types`, is a
        // navigation: not asked); the system's Back without a user activation goes on, the listeners told
        if (!checked && types == null && (pages.size >= 2 || (documents && (topScreen?.documents?.index ?: 0) > 0)) &&
            guardTraversal(-1, user = system) { back(documents, null, system, checked = true) }) return true
        // a same-document entry (a fragment's): one step back on the page, as Chrome on Android's back
        if (documents && traverseDocument(-1)) return true
        if (pages.size >= 2) {
            actionVersion++ // the page stays on top until the pop animation finishes
            val top = pages.last()
            val below = restoreLent(pages[pages.size - 2])
            if (top.sheetKey != null) { popRouteSheet(top, below); return true }
            if (top.isModal) { // a modal route drawn as on the web fades out over the page below it
                showBelow(below, 0f)
                animate(1f, 0f) { f -> top.view.alpha = f }.withEnd { finishPop(top, below) }
                return true
            }
            if (keepsBelowsModal(top, below)) { // a page that kept the modal of the one below: in place, the sheet stays
                showBelow(below, 0f)
                below.view.sheets.route?.showAtRest()
                animate(1f, 0f, CROSSFADE_MS) { f -> top.view.alpha = f }.withEnd { finishPop(top, below) }
                return true
            }
            if (top.view.width > 0 && !dev.nextnative.render.NNGlimmBand.covers) { // (under glimm's curtain the route swaps: render/NNGlimmBand)
                val w = top.view.width.toFloat()
                // going back is a navigation too (Next's popstate transition, without types): its boundaries animate
                // instead of the slide
                showBelow(below, 0f)
                if (!(types != null || dev.nextnative.render.NNViewTransition.animatesBack) ||
                    !viewTransition(top, below, types ?: emptyList(), done = { finishPop(top, below) }) {
                        showBelow(below, w)
                        animate(0f, 1f) { f -> slideOut(top, below, w, f) }.withEnd { finishPop(top, below) }
                    }) {
                    showBelow(below, w)
                    animate(0f, 1f) { f -> slideOut(top, below, w, f) }.withEnd { finishPop(top, below) }
                }
            } else {
                showBelow(below, 0f)
                finishPop(top, below)
            }
            return true
        }
        return system && backToFirstTab()
    }

    /** The top page when its push (replace, modal) has not committed: no history entry of its own yet (`back`). */
    private fun heldPush(): Page? = pages.lastOrNull()?.takeIf { it.awaitsCommit && pages.size > 1 && inPlaceWait?.first !== it.screen }

    /** `top` keeps (NNScreen.keptSlot) the modal `below` shows: the same sheet over both. */
    private fun keepsBelowsModal(top: Page, below: Page): Boolean =
        top.screen.keptSlot != null && top.slotKey == below.slotKey && top.view.sheets.route != null

    /** Main: back from a modal page showing only its route sheet: the sheet slides down (or, over a modal of the same
     *  slot, its content cross-fades back to that one's), then the page goes. */
    private fun popRouteSheet(top: Page, below: Page) {
        val sheet = top.view.sheets.route
        val belowSheet = if (below.sheetKey == top.sheetKey) below.view.sheets.route else null
        // the pages under it show again (they are on screen already unless the sheet replaced one of the same slot)
        for (p in visibleRun(pages.subList(0, pages.size - 1))) if (p.view.visibility != View.VISIBLE) { p.screen.setParked(false); p.view.visibility = View.VISIBLE }
        if (belowSheet != null && sheet != null) {
            belowSheet.showAtRest()
            belowSheet.setPanelAlpha(0f)
            sheet.setScrimAlpha(0f)
            animate(0f, 1f, CROSSFADE_MS) { f -> belowSheet.setPanelAlpha(f); sheet.setPanelAlpha(1 - f) }.withEnd {
                belowSheet.setPanelAlpha(1f)
                finishPop(top, below)
            }
            return
        }
        if (sheet == null || !sheet.covers) { finishPop(top, below); return }
        sheetMoving = sheet
        sheet.exit(0f) { if (sheetMoving === sheet) sheetMoving = null; finishPop(top, below) }
    }

    /** Main: the user took `screen`'s route sheet down (a drag, a tap on the scrim): back to the entry before the modal
     *  opened, past every page showing that slot's sheet (the next photo's, a page that kept it), as iOS's
     *  dismissModal. The sheet is gone already: the pages go at once. */
    fun routeSheetDismissed(screen: NNScreen) {
        endTransitions()
        // a slot entry's sheet: back to the page's entry before that slot's run of entries (the sheet is gone already)
        pages.lastOrNull()?.takeIf { it.screen === screen }?.let { top -> slotRunStart(top)?.let { k ->
            traverseDocument(k - screen.documents.index, slides = false)
            return
        } }
        val keep = routeSheetKeep(screen) ?: return
        if (keep < 0) { // nothing below the modal (a cold launch on it cannot be one): only the top goes
            if (pages.size >= 2) finishPop(pages.last(), pages[pages.size - 2])
            return
        }
        val shown = pages[keep]
        val held = heldPush() // (not committed: no entry of its own, nothing to go forward to, as back)
        for (p in pages.subList(keep + 1, pages.size).toList().asReversed()) { if (p !== held) leaveAhead(p); remove(p) }
        restoreNextUrl(shown)
        applyVisibility()
        topChanged(shown.screen)
        NNIslands.routeChanged(shown.screen, pop = true)
        reloadIfStale(shown)
        slotRunStart(shown)?.let { k -> traverseDocument(k - shown.screen.documents.index, slides = false) } // (its slot's modal too)
    }

    /** The page `routeSheetDismissed` goes back to (-1: only the top goes; null: nothing). */
    private fun routeSheetKeep(screen: NNScreen): Int? {
        val i = pages.indexOfFirst { it.screen === screen }
        if (i < 0) return null
        val key = pages[i].slotKey ?: return null
        var keep = i
        // (a page whose slot entry shows it stays: its run of slot entries goes, `routeSheetDismissed`)
        while (keep > 0 && pages[keep].slotKey == key && pages[keep].screen.slotEntry == null) keep--
        return if (pages[keep].slotKey == key && pages[keep].screen.slotEntry == null) -1 else keep
    }

    /** Main: the user is taking `screen`'s route sheet down (a drag, a tap on the scrim): a UI traversal back past its
     *  entries, which the top page's navigate listeners answer first, as the system Back's (iOS modalMayDismiss). True
     *  when it is held for them (`go` takes it down if they let it go). */
    fun routeSheetAsks(screen: NNScreen, go: () -> Unit): Boolean {
        pages.lastOrNull()?.takeIf { it.screen === screen }?.let { top -> slotRunStart(top)?.let { k ->
            val d = screen.documents
            return guardTraversal(k - d.index, user = true, url = d.urls[k], go = go)
        } }
        val keep = routeSheetKeep(screen) ?: return false
        val to = if (keep >= 0) keep else pages.size - 2
        val url = pages.getOrNull(to)?.screen?.documents?.let { it.urls[it.index] }
        return guardTraversal(to - (pages.size - 1), user = true, url = url, go = go)
    }

    /** Completes a running push/pop slide now (main): the automation's `back` replies with the screen it lands on. */
    fun endAnimations() {
        endTransitions()
    }

    private fun backToFirstTab(): Boolean {
        val tabs = pages.lastOrNull()?.screen?.tabs ?: return false
        val first = tabs.firstOrNull() ?: return false
        if (currentTab == null || currentTab == first.href) return false
        selectTab(tabs, 0, first.href)
        return true
    }

    private fun showBelow(below: Page, w: Float) {
        updateRail(below) // the page that shows when the top one is gone: its rail under the leaving page
        below.screen.setParked(false)
        below.view.translationX = -w * PARALLAX
        below.view.visibility = View.VISIBLE
        // a modal page below showing only its sheet: the pages under it show too
        if (below.sheetKey != null) for (p in visibleRun(pages.subList(0, pages.indexOf(below) + 1))) {
            if (p !== below && p.view.visibility != View.VISIBLE) { p.screen.setParked(false); p.view.visibility = View.VISIBLE }
            if (p !== below) p.view.translationX = -w * PARALLAX
        }
    }

    private fun slideOut(top: Page, below: Page, w: Float, f: Float) {
        top.view.translationX = w * f
        below.view.translationX = -w * PARALLAX * (1 - f)
        if (below.sheetKey != null) for (p in visibleRun(pages.subList(0, pages.indexOf(below) + 1))) if (p !== below) p.view.translationX = below.view.translationX
    }

    private fun finishPop(top: Page, below: Page) {
        below.view.translationX = 0f
        leaveAhead(top)
        if (keepable(top) && keptPages(top.screen.bundle).keep(top.screen.route, top)) park(top) else remove(top)
        if (outer > 0 && pages.size <= outer) leaveTabSection()
        restoreNextUrl(below)
        applyVisibility()
        topChanged(below.screen)
        NNIslands.routeChanged(below.screen, pop = true)
        reloadIfStale(below)
    }

    /** A back left `page`: forward opens it again, as it was opened. */
    private fun leaveAhead(page: Page) {
        forwardRoutes.add(Ahead(page.screen.documents.at(0), page.screen.fragmentSetsTarget, page.entry == "switch", page.entry == "push" && page.screen.isHard,
            page.screen.presentation ?: page.screen.document.sheets.presentation.takeIf { page.isModal }))
    }

    /** A modal page shown again by going back: Next's restored nextUrl (restore-reducer) is the page under the modal; the
     *  Next-Url its navigation was made with is dropped (the host layout's path is the opening navigation's only). */
    private fun restoreNextUrl(page: Page) {
        if (!page.isModal) return
        pages.lastOrNull { !it.isModal }?.let { page.screen.nextUrl = it.screen.route.substringBefore('?').substringBefore('#') }
        page.screen.referringNextUrl = null
    }

    /** Back from a tab's first page in a section a navigation brought: the section goes with every tab's pages (iOS
     *  NNRouter.leaveTabSection); the pages below it stay. */
    private fun leaveTabSection() {
        for (stack in tabStacks.values) for (p in stack.drop(outer)) remove(p)
        tabStacks.clear()
        currentTab = null
        outer = 0
    }

    // Next's back/forward cache (nav/NNBackForwardCache, SPEC §10.4): with `cacheComponents` a page going back left is kept
    // (its screen, islands and state) while Next keeps its React state; forward or a link to the same page shows it again
    // (iOS NNRouter.keptPages). Main.
    private var kept: NNBackForwardCache<Page>? = null

    private fun keptPages(bundle: NNBundle): NNBackForwardCache<Page> = kept
        ?: NNBackForwardCache<Page>(bundle.manifest["cacheComponents"] == true).also { c -> c.onEvict = { remove(it) }; kept = c }

    /** The same cache for segments of one document (segment entries left by going back, `traverseSegments`): parked
     *  segments of their screen, shown again in place by a push or forward to their path. Main. */
    private class KeptSegment(val screen: NNScreen, val parked: NNScreen.ParkedSegment)

    /** Whether the content a kept `payload` shows at `depth` (0: its whole tree) holds client state inside a boundary
     *  (NNNode.holdsStateInBoundaries; unknown: true): iOS NNRouter.mount. */
    private fun pendingIn(entry: NNPrefetch.Entry?) =
        entry?.payload?.takeIf { it.fromNavigationCache }?.let { dev.nextnative.dom.NNSuspense.pendingFallbacks(it.tree) }

    private fun keptState(payload: NNRoutePayload?, depth: Int, pending: List<List<dev.nextnative.model.NNNode>>? = null): Boolean {
        val tree = payload?.tree ?: return true
        val content = if (depth > 0) dev.nextnative.nav.NNIntercepts.slotNode(tree, "children", depth)?.let { listOf(it) } ?: tree else tree
        return dev.nextnative.model.NNNode.holdsStateInBoundaries(content, pending = pending)
    }
    private var keptSegs: NNBackForwardCache<KeptSegment>? = null

    private fun keptSegments(bundle: NNBundle): NNBackForwardCache<KeptSegment> = keptSegs
        ?: NNBackForwardCache<KeptSegment>(bundle.manifest["cacheComponents"] == true).also { c ->
            c.onEvict = { k -> NNCore.post { if (!k.screen.isDetached) k.screen.freeParked(k.parked) } }; keptSegs = c }

    /** A callback for a segment going back left (nn-core → main): kept while Next keeps it, else freed. Null without
     *  `cacheComponents` (nothing is kept: it is freed at once). */
    private fun keepSegment(s: NNScreen): ((NNScreen.ParkedSegment) -> Unit)? {
        if (keptSegments(s.bundle).entries <= 1) return null
        return { p -> main.post { if (s.isDetached || !keptSegments(s.bundle).keep(p.route, KeptSegment(s, p))) NNCore.post { s.freeParked(p) } } }
    }

    /** onTrimMemory (MainActivity), another deployment: what is kept goes. Main. */
    fun dropKeptPages() { kept?.clear(); keptSegs?.clear(); dropPrepared() }

    /** The activity went (finished; another one in this process starts a new document): what is kept goes, with Next's
     *  lists. Main. */
    private fun forgetKept() { kept?.clear(); kept = null; keptSegs?.clear(); keptSegs = null }

    /** A page whose state Next's back/forward cache can keep: a full page (not a modal route's, not one keeping a slot),
     *  current with the deployment. */
    private fun keepable(page: Page): Boolean = page.holding == null && !page.isModal && !page.isPresented && page.sheetKey == null && !page.rebuild && !page.lostInterception &&
        page.screen.interception == null && page.screen.inPlaceInterception == null && page.screen.keptSlot == null && page.screen.keepsSlotsOf == null

    /** `page` left by going back, kept: off the stack, hidden, its islands mounted. */
    private fun park(page: Page) {
        pages.remove(page)
        screens.remove(page.screen)
        cover(page)
        updateBack()
    }

    /** The page kept for `route`, out of the cache; else, while Next still keeps its state, the page of `route` in the
     *  stack below (a link from page 4 to page 2: one React state per page, wherever the history has it), whose place a
     *  stand-in takes: going back to it later takes the page from the cache (`restoreLent`), or opens it again
     *  (`rebuild`, as after a deployment switch) as iOS renders it again. */
    private fun takeKept(route: String, current: Page): Page? {
        val cache = keptPages(current.screen.bundle)
        cache.take(route)?.let { return it }
        val key = NNBackForwardCache.key(route)
        if (cache.entries <= 1 || !cache.isKept(key)) return null
        val j = (pages.size - 2 downTo maxOf(outer, 0)).firstOrNull { NNBackForwardCache.key(pages[it].screen.route) == key && keepable(pages[it]) } ?: return null
        val page = pages[j]
        val stand = newPage(page.screen.bundle, page.screen.route) ?: return null
        stand.entry = page.entry
        stand.rebuild = true
        container?.let { c -> c.removeView(stand.view); c.addView(stand.view, c.indexOfChild(page.view)) } // (its place in the drawing order)
        pages[j] = stand
        screens.indexOf(page.screen).takeIf { it >= 0 }?.let { screens[it] = stand.screen }
        return page
    }

    /** `below`, about to show again: a stand-in (`takeKept`) whose page the cache kept since gives its place back. */
    private fun restoreLent(below: Page): Page {
        if (!below.rebuild || below.screen.payload != null) return below
        val page = keptPages(below.screen.bundle).take(below.screen.route) ?: return below
        val c = container ?: return below
        c.removeView(page.view)
        c.addView(page.view, c.indexOfChild(below.view))
        page.entry = below.entry
        pages[pages.indexOf(below)] = page
        screens.indexOf(below.screen).takeIf { it >= 0 }?.let { screens[it] = page.screen }
        val s = page.screen
        val route = below.screen.route
        remove(below) // (off the stack already: its screen and view go)
        // the page was kept at a later entry's URL (a link from /page/1 to /page/1?param=true): this entry's own route,
        // rendered over the state it kept (only a complete payload, `show`), as `showKept`
        if (s.route != route) {
            s.route = route
            s.documents = below.screen.documents
            s.restoredState = true
            val entry = NNPrefetch.ready(route, s.nextUrl, s.bundle)
            s.keptStateInBoundaries = keptState(s.payload, 0, pendingIn(entry))
            val v = viewport
            NNCore.post { s.heldPayloads.clear(); s.lateAnswers.clear(); if (!s.isDetached) load(s, v, entry, keepShown = true) }
        }
        return page
    }

    /** Main: a kept page (`takeKept`) on top again at `route`, as a push: what it showed at once, then this navigation's
     *  payload in its place with the islands adopted (only a complete one: `show`), scrolled to the top. */
    /** A link to the page right below (`below`) whose data a navigation would ask again, where what a navigation cached of
     *  it (its static stage) leaves a hole outside every Suspense boundary: Next's navigation renders in a transition and a
     *  segment whose data is missing suspends (layout-router.js `use(rsc)`), so the page shown stays until the answer: a new
     *  page, as on the web, not the page as it was left below (iOS NNRouter.linkBackWaits). So does one with nothing
     *  cached at all (a `prefetch={false}` link, a static stage the server marked empty: `l` 0 after sync IO) unless the
     *  bundle has its complete prerender: Next reuses no dynamic data within staleTimes.dynamic 0 (`visits`), its
     *  navigation has nothing to show and the transition keeps the page shown (app-router-conformance-25). Only in a
     *  `cacheComponents` app whose links prefetch (not a dev session): elsewhere "nothing cached" is the usual case (a
     *  dynamic page without loading.tsx, every dev link) and the link pops as SPEC §10.4 (app-router-conformance-25 fix). */
    /** `depth` > 0: the entry below is a segment entry of `below`'s document (the one shown), swapped at that depth. */
    private fun linkBackWaits(below: NNScreen, path: String, from: String, depth: Int = 0): Boolean =
        (depth > 0 || below.route == path) && navigationWaits(below.bundle, path, from, depth, linkBack = true)

    /** Whether a navigation to `path` (from the page whose Next-Url is `from`, swapping at `depth`) has nothing to show
     *  until its answer: nothing cached of it and no complete prerender in the bundle, or a cached stage whose page is a
     *  hole outside every Suspense boundary. Next's transition then keeps the page shown, and a page its back/forward
     *  cache kept shows again only with the answer (`showKept`, a lent or kept segment: iOS mounts a held page's kept
     *  content when its payload is there, NNRouter.mount). */
    private fun navigationWaits(b: NNBundle, path: String, from: String, depth: Int, linkBack: Boolean = false): Boolean {
        if (NNHttp.origin(b) == null || NNPrefetch.visits.visit(path, clock()) != null) return false
        val e = NNPrefetch.ready(path, from, b, Int.MAX_VALUE) ?: return b.manifest["cacheComponents"] == true && NNPrefetch.isEnabled(b) &&
            b.payload(NNRoutes.of(b.manifest).match(path)?.path ?: path.substringBefore('?')).let { it == null || it.count == 0 || it.read(0, 1).firstOrNull() != '#'.code.toByte() }
        if (e.depth > depth) return false
        val p = e.payload ?: return false
        if (e.isComplete || !p.fromNavigationCache) return false
        // A partial navigation stage still needs a fresh visit. Keep the previous
        // page in history even if the cached stage can paint at once.
        if (linkBack && b.manifest["cacheComponents"] == true) return true
        return NNStreamSnapshots.hasPendingOutsideSuspense(
            (if (depth > 0) NNIntercepts.slotNode(p.tree, "children", depth)?.let { listOf(it) } else null) ?: p.tree)
    }

    /** A link to the entry right below (a page, or a segment entry of the page) went back to it: in Next a fresh navigation,
     *  so the page's data is asked again while what was kept shows, unless a navigation loaded it within its dynamic stale
     *  time, a complete entry holds it or the bundle has its complete prerender (as `load`; `from`: the left page's
     *  Next-Url; partial-prefetching-config, app-router-conformance-20; iOS NNRouter.go); the page segments only, as for
     *  a link to the URL shown: Next's navigation sends its state tree, the layouts it shares stay.
     *  `depth`: the first segment `path` and the page left do not share; `segment`: it swaps there in one document. */
    private fun askAgain(screen: NNScreen, path: String, from: String, depth: Int, segment: Boolean = false) {
        val b = screen.bundle
        val bundled = b.payload(NNRoutes.of(b.manifest).match(path)?.path ?: path.substringBefore('?'))
        if (NNHttp.origin(b) == null || NNPrefetch.visits.visit(screen.route, clock()) != null) return
        // a complete prefetch is what the navigation shows (Next reads its cache: a router.refresh() since then left the
        // prefetch newer than what was kept), no request; what a navigation cached of it (its static stage) shows with its
        // holes in their fallbacks while the request fills them, as for a kept page (`showKept`, with its client state); no
        // answer: the page as it was. A hole outside every Suspense boundary shows nothing (React keeps what shows): the
        // kept page (iOS)
        NNPrefetch.ready(path, from, b, depth)?.takeIf { e ->
            e.isComplete || (segment || e.depth == 0) && e.payload?.let { p -> p.fromNavigationCache && !NNStreamSnapshots.hasPendingOutsideSuspense(
                (if (segment) NNIntercepts.slotNode(p.tree, "children", depth)?.let { n -> listOf(n) } else null) ?: p.tree) } == true
        }?.let { e ->
            val v = viewport
            if (e.payload != null) NNCore.post {
                if (screen.isDetached || screen.route != path) return@post
                val kept = screen.payload
                if (!e.isComplete && kept != null) {
                    screen.restoredState = true
                    screen.keptStateInBoundaries = keptState(kept, if (segment) depth else 0, dev.nextnative.dom.NNSuspense.pendingFallbacks(e.payload!!.tree))
                    screen.keptPayload = path to kept
                }
                load(screen, v, e, keepShown = true)
            }
            return
        }
        if (!(bundled != null && bundled.count > 0 && bundled.read(0, 1).firstOrNull() == '#'.code.toByte())) refresh(screen, pageOnly = true)
    }

    /** `waits` (`navigationWaits`): it shows with the answer rendered over it, its state kept (a failed request: the error
     *  page); the page left stays until then, as a held push (iOS mounts a held page's kept content: NNRouter.mount). */
    private fun showKept(page: Page, current: Page, route: String, animated: Boolean, types: List<String>, waits: Boolean = false) {
        val s = page.screen
        val depth = sharedDepth(current.screen, route)
        s.route = route
        s.documents = NNScreen.Documents(listOf(route), 0)
        s.restoredState = true
        s.setParked(false)
        page.view.page.scrollTo(0, 0)
        pages.add(page)
        screens.add(s)
        updateBack()
        NNIslands.renewBfcache(s) // (a fresh navigation: new bfcacheIds)
        val show = { if (animated && current.view.width > 0 && !dev.nextnative.render.NNGlimmBand.covers) slideIn(page, current) else { page.view.bringToFront(); showPushed(page) } }
        val reveal = {
            // its <ViewTransition> boundaries animate as a new page's do (Chrome plays a revisit's morph; iOS NNRouter
            // passes the kept content as `entering`), else the slide
            if (current.view.width == 0 || !viewTransition(current, page, types, otherwise = show)) show()
            topChanged(s)
            NNIslands.routeChanged(s, pop = false)
        }
        if (waits) {
            page.awaitsCommit = true
            page.pendingAs = "$route push"
            page.commit = { if (page.awaitsCommit && page in pages) { page.awaitsCommit = false; page.pendingAs = null; reveal(); settleNavigations() } }
            watchPending(page, route, 0) { page.awaitsCommit && pages.contains(page) }
        } else reveal()
        val entry = NNPrefetch.ready(route, current.screen.nextUrl, s.bundle, depth)
        s.keptStateInBoundaries = keptState(s.payload, 0, pendingIn(entry))
        val v = viewport
        NNCore.post {
            s.heldPayloads.clear(); s.lateAnswers.clear()
            if (s.isDetached) return@post
            if (waits) s.keptOnAnswer = NNScreen.KeptOnAnswer(route, put = { main.post { page.commit?.invoke() } })
            load(s, v, entry, keepShown = true)
        }
    }

    private fun remove(page: Page) {
        if (sheetMoving?.let { m -> page.view.sheets.route === m } == true) sheetMoving = null
        endTabSwitch(page)
        pages.remove(page)
        screens.remove(page.screen)
        alive.remove(page.screen)
        container?.removeView(page.view)
        page.screen.detach()
        NNIslands.screenRemoved(page.screen)
        updateBack()
        settleNavigations()
    }

    /** Debugging (`--ez NNDumpTree true` while running): the screens on screen, the top one's last (NNScreen.dump). */
    fun dumpVisible(context: android.content.Context) {
        val run = visibleRun(pages)
        val top = run.firstOrNull()?.screen ?: return
        top.dump(context, run.drop(1).reversed().map { it.screen })
    }

    /** `router.refresh()`, `location.reload()`, after a Server Action form: refetch the screen's payload (bundled routes
     *  render again from the bundle). Any thread. `rerenderOnFailure`: a failed fetch renders the current payload again
     *  (an explicit refresh settles its UI); completing a prerendered shell at launch does not. A payload that needs
     *  client components this build lacks (another deployment's, SPEC §4.1) never replaces content whose client
     *  components this build has, as on iOS (NNRouter.refresh). */
    /** `location.reload()` and a deep link to the URL shown: the page as a new document, as a browser reloads it (Next's
     *  default global error's Reload, a reload after a soft navigation): the whole route fetched again and rendered from
     *  the root, its parallel slots showing what this URL matches (not what earlier soft navigations kept there), client
     *  components mounted afresh, the history as it is. Any thread. iOS NNRouter.reload. */
    fun reload(screen: NNScreen) {
        if (screen.loadInterception != null) return refresh(screen)
        screen.isHard = true
        screen.keepsSlotsOf = null
        screen.keptSlot = null
        screen.keptFrom = null
        NNPrefetch.invalidate() // a new document: none of the old one's prefetches (runtime ones read its cookies; iOS)
        refresh(screen, fresh = true)
    }

    /** Main: `router.refresh()` from `screen`'s islands. It runs after the navigations the same script started before it
     *  (also posted to main): `router.replace(href); router.refresh()` in one handler (Vela EAP's language pills)
     *  refreshes the URL the replace shows, as Next's refresh reads the router state the replace already changed; before,
     *  it refetched the URL left, whose answer could land last (refresh-after-replace). The page refreshed is the top of
     *  the caller's stack: the caller's own screen, or the page a navigation of it just put there (iOS: NNRouter.top). */
    fun routerRefresh(screen: NNScreen) {
        val stack = (listOf(pages) + tabStacks.values).firstOrNull { st -> st.any { it.screen === screen } } ?: return
        val top = stack.last().screen
        NNPrefetch.invalidate(keepRouteTrees = true) // router.refresh() clears the router's segment cache in Next too
        renewKept(top) // and its back/forward cache: the entries kept for back get new bfcacheIds
        refresh(top)
        refreshUnder(top) // in a modal page: the page under it too, at once
    }

    /** `done` (any thread): once the answer is rendered, or the request ended without one (a pull-to-refresh's spinner,
     *  SPEC §10.10; iOS NNRouter.refresh). */
    /** `pageOnly`: a link to the URL shown or to the page right below, which Next's router answers with the page segments
     *  only, the layouts stay: the request starts at the page and its answer is laid over what shows; laid over it, a
     *  redirect(), notFound() … or an error left unhandled (the LayoutRouter above the page handles them, the answer
     *  lacks it): the whole route (iOS NNRouter.pageOnlyBase / refresh). */
    fun refresh(screen: NNScreen, rerenderOnFailure: Boolean = true, fresh: Boolean = false, pageOnly: Boolean = false, done: (() -> Unit)? = null) {
        val modal = screen.loadInterception
        val asked = screen.bundle
        val url = screen.route
        val entry = screen.documents.render
        val sent = System.nanoTime()
        val requestedAt = clock()
        val ownPage = modal == null && screen.inPlaceInterception == null
        val base = screen.payload?.takeIf { pageOnly && ownPage && screen.source != "loading" }
        val match = base?.let { NNRoutes.of(asked.manifest).match(url) }
        val page = match?.let { it.page.segments.size + 1 }?.takeIf { base != null && NNRoutes.laysPage(base, it) } // (slots, a template.tsx: the whole route)
        // (a kept page or segment opened again takes the answer by `show`'s rules: a waiting one goes in with it, parking the
        // page left; rendered straight over that page, going back had nothing to put back)
        val opens = { screen.keptOnAnswer != null || screen.restoredState }
        val stream = if (modal == null) snapshots(screen, url, asked) { screen.shown(it).let { p ->
            if (opens()) show(screen, p, null, "loading") else if (!follows(screen, p)) screen.render(p) } } else null
        NNRouteRequest.fetch(asked, url, modal?.let { screen.referringNextUrl ?: screen.nextUrl }, modal?.destination,
                             stream?.first, stream?.second?.takeIf { page == null }, leave = { to, doc -> NNCore.post { stream?.first?.finished = true }; main.post { leave(screen, to, doc); done?.invoke() } },
                             segmentTree = if (match != null && page != null) NNPrefetchProtocol.routerStateTree(match, page) else null,
                             segmentDepth = page ?: 0) { answer, error, other ->
            val fetched = if (answer == null || base == null || page == null) answer else NNRoutes.graft(answer, base, page)
            if (answer != null && (fetched == null || fetched !== answer && FlightTreeBuilder.unhandledError(fetched.tree)))
                return@fetch refresh(screen, rerenderOnFailure, fresh, done = done) // (not the page's segment, or an error: the whole route)
            NNTapFrames.requestAnswered(url, sent)
            stream?.first?.let { s -> if (NNCore.isCurrent) s.finished = true else NNCore.post { s.finished = true } }
            if (other != null) { // another deployment rendered it (SPEC §15.1): what shows stays; that deployment is adopted first
                Log.i(TAG, "refresh ${logged(screen.route)}: answered by deployment ${other.key ?: "(none named)"}, the app runs ${asked.key}: kept")
                // a shell with holes (a Cache Components launch page) would wait forever: an error that says why
                val failed = {
                    NNCore.post {
                        val p = screen.payload
                        if (screen.isDetached || screen.bundle !== asked || screen.route != url ||
                            (screen.keptOnAnswer == null && p != null && p.isComplete && p.isPartial != true)) return@post
                        showError(screen, unadoptable(other.key, NNHttp.origin(asked), asked.key), null, screen.laidOutFor)
                    }
                }
                main.post {
                    if (screen.isDetached || screen.bundle !== asked) return@post
                    if (other.key == DEV_BUILD_ID) failed() else NNDeployments.answered(other, screen.route) { failed() }
                }
                done?.invoke()
                return@fetch
            }
            NNCore.post { try {
                if (screen.isDetached || screen.bundle !== asked) return@post // a switch to another deployment since: its own request
                if (leftEntry(screen, url, entry)) { if (ownPage) keepLate(screen, asked, url, entry, fetched, requestedAt); return@post } // another entry since
                screen.lateAnswers.remove(entry)
                if (fetched != null && notIntercepted(screen, fetched)) return@post
                // a modal screen's page under it as it is now (refreshUnder may have loaded it again meanwhile: nn-core)
                val payload = fetched?.let(screen::shown)
                val shown = screen.payload
                when {
                    payload != null && NNRouteRequest.missingClientModules(screen.bundle, payload).isNotEmpty() &&
                        shown != null && shown.kind != NNRoutePayload.Kind.UNKNOWN &&
                        NNRouteRequest.missingClientModules(screen.bundle, shown).isEmpty() ->
                        Log.w(TAG, "kept ${logged(screen.route)}: the server's payload needs client components this build lacks")
                    payload != null -> {
                        NNRouteRequest.noteSkew(screen.bundle, screen.route, payload)
                        if (modal == null) visited(asked, url, payload, requestedAt)
                        screen.renderedBy = asked.key
                        adoptRedirect(screen, fetched)
                        if (opens()) show(screen, payload, null, "server")
                        else if (follows(screen, payload)) return@post
                        // the payload shown, as it is (a baked page's revalidation the server answers with the same page):
                        // nothing renders (iOS: NNPage.isShowing)
                        else if (fresh) screen.renderFresh(payload) else if (payload != shown) screen.render(payload)
                        else Log.i(TAG, "refresh ${logged(screen.route)}: the payload shown")
                        // a bundled shell completed (the tap probe's content line, as after a loading state)
                        if (!rerenderOnFailure) NNCore.post { screen.afterApplied(Runnable { NNTapFrames.contentShown(screen.route, "server"); NNSplash.contentShown(screen) }) }
                        // (bench launches: a screen mark waiting for this answer, e.g. a baked shell's holes filled here, not by `show`)
                        NNScreenMarks.update(screen)
                    }
                    else -> {
                        Log.w(TAG, "refresh ${logged(screen.route)}: $error")
                        if (rerenderOnFailure) screen.payload?.let { screen.render(it) }
                        // an embedded shell's holes (completeLive's request): unless the server's whole page shows
                        // (nor with a kept page waiting for this answer)
                        else if (screen.keptOnAnswer?.route == url ||
                                 screen.source == "bundle" && shown != null && !(shown.isComplete && shown.isPartial != true)) blocked(screen, error)
                    }
                }
            } finally { done?.invoke() } }
        }
    }

    /** `router.refresh()` from `screen`: Next empties its back/forward cache (refresh-reducer's invalidateBfCache), so
     *  what its stack keeps for back shows with new bfcacheIds when gone back to (a keyed form empty, its other state
     *  kept): the segments parked in its screens, the screens below; what shows keeps its ids (iOS NNRouter.renewKept).
     *  Any thread. */
    fun renewKept(screen: NNScreen) = main.post {
        val stack = (listOf(pages) + tabStacks.values).firstOrNull { st -> st.any { it.screen === screen } } ?: return@post
        for (p in stack) {
            val s = p.screen
            if (s !== screen) NNIslands.renewBfcache(s)
            NNCore.post { if (!s.isDetached) s.parkedSegments.values.forEach { p -> p.elements().forEach { NNIslands.renewSegment(s, it) } } }
        }
    }

    /** `router.refresh()` or a Server Action that revalidated, run in a modal page (its screen's islands): the page under
     *  the modal pages loads again at once and shows the new data, under them and in each modal screen over it (their
     *  `modalBase`, the slot's content kept), as Next refetches the slot's inactive segments then (iOS
     *  NNRouter.refreshUnder). Any thread. */
    fun refreshUnder(screen: NNScreen) {
        if (screen.interception == null) return
        main.post {
            val stack = (listOf(pages) + tabStacks.values).firstOrNull { st -> st.any { it.screen === screen } } ?: return@post
            var j = stack.indexOfFirst { it.screen === screen }
            val modals = ArrayList<NNScreen>()
            while (j >= 0 && stack[j].isModal) { modals.add(stack[j].screen); j-- }
            val under = stack.getOrNull(j) ?: return@post
            val asked = under.screen.bundle
            val url = under.screen.route
            NNRouteRequest.fetch(asked, url, null, null) { fetched, error, other ->
                if (fetched == null || other != null) {
                    Log.i(TAG, "refresh under the modal ${logged(url)}: ${error ?: "another deployment answered"}")
                    return@fetch
                }
                NNCore.post {
                    val s = under.screen
                    if (s.isDetached || s.bundle !== asked || s.route != url) return@post
                    val payload = s.shown(fetched)
                    if (NNRouteRequest.missingClientModules(asked, payload).isNotEmpty()) return@post
                    s.render(payload)
                    under.stale = false
                    Log.i(TAG, "refreshed ${logged(url)} under the modal ${logged(screen.route)}")
                    for (m in modals) {
                        if (m.isDetached || m.bundle !== asked || m.modalBase == null) continue
                        m.modalBase = payload
                        m.payload?.let { m.render(m.shown(it)) }
                    }
                }
            }
        }
    }

    // MARK: updates by deployment (SPEC §15)

    /** Something is presented over the screen (NNDeployments' safe point): a sheet or an inline overlay open on the top
     *  page (a Drawer, a Dialog, a menu), or a modal route on screen (its route sheet, or inline; a page that kept one).
     *  Main. */
    fun isPresenting(): Boolean {
        val top = pages.lastOrNull() ?: return false
        if (top.view.sheets.overlayTop != null || top.screen.document.overlays.openCount > 0) return true
        return visibleRun(pages).any { it.isModal || it.slotKey != null }
    }

    /** What `page`'s screen shows (Q20 for modal routes, NNDeployments.switchNow): the path of its page (a modal page:
     *  the page under it) and the intercepting routes over it (their pages: `/gallery/(.)photos/[id]`). Main. */
    fun shownPages(page: Page): Pair<String, List<String>> {
        val stack = (listOf(pages) + tabStacks.values).firstOrNull { st -> st.any { it === page } } ?: pages
        val path = { r: String -> r.substringBefore('?').substringBefore('#') }
        if (page.isModal) {
            var j = stack.indexOf(page)
            val modals = ArrayList<String>()
            while (j >= 0 && stack[j].isModal) { stack[j].screen.interception?.let { modals.add(0, it.page) }; j-- }
            return path(stack.getOrNull(j)?.screen?.route ?: page.screen.nextUrl) to modals
        }
        val kept = page.screen.keptSlot?.takeIf { page.view.sheets.route != null }
        return path(page.screen.route) to listOfNotNull(kept?.page)
    }

    /** Main: another deployment at a safe point, or the user's Reload (`rebuild`; NNDeployments.switchNow): its style
     *  table and fonts, a new JS context with its islands; responses still on their way from the old deployment are
     *  dropped (each request checks the bundle it asked with). What the process keeps across screens and was made from
     *  the old deployment's files is reset here: the prefetches, the decoded pictures, the web islands' pages.
     *  `changed(page)`: the new deployment changed the client files of what the page shows (`shownPages`), so what the old
     *  one rendered never shows with the new code (Q20): the top page is replaced by what a navigation to its route shows
     *  on the new deployment (its stored shell, a prerender it renders as built, else the server's page; the old page
     *  stays until the new one has content), the parked ones lose their content now and open again when shown
     *  (`reopen`). Pages it kept restyle in place (the same table) and reload from the new deployment, the top at once
     *  (`initial`: the deployment's whole initial shell instead), the others when shown. A modal page whose interception
     *  the new deployment dropped opens again as its URL's full page. `rebuild` (Reload, the web's hard navigation to the
     *  URL shown): every page is replaced, and the modal pages on top leave for their URL's full page. */
    fun adopt(new: NNBundle, initial: NNRoutePayload?, changed: (Page) -> Boolean, rebuild: Boolean) {
        endTransitions()
        dropKeptPages() // (the old deployment's pages)
        val decisions = java.util.IdentityHashMap<Page, Boolean>()
        for (p in allPages()) decisions[p] = changed(p)
        NNPrefetch.invalidate() // on main, before openInPlace can take a prefetched entry (even on a same-key reload)
        for (p in allPages()) {
            val i = p.screen.interception ?: continue
            p.lostInterception = !dev.nextnative.ota.NNDeploymentPolicy.keepsInterception(i, p.screen.route, p.screen.referringNextUrl ?: p.screen.nextUrl, new.manifest)
        }
        bundle = new
        val first = pages.lastOrNull() ?: return
        val route = first.screen.route
        // Reload over a modal route: the modal pages on top leave, the URL's full page goes above the page under them;
        // a page that kept a modal's sheet is its URL's full page without it
        val leaving = ArrayList<Page>()
        if (rebuild) while (pages.size > 1 && pages.last().isModal) leaving.add(0, pages.removeAt(pages.size - 1).also { screens.remove(it.screen) })
        val top = pages.last()
        val replaceTop = leaving.isEmpty() && (rebuild || decisions[top] == true || top.lostInterception)
        if (replaceTop) { pages.removeAt(pages.size - 1); screens.remove(top.screen); leaving.add(top) }
        val parked = allPages()
        for (p in parked) { p.stale = true; p.rebuild = rebuild || decisions[p] == true || p.lostInterception }
        val kept = if (leaving.isEmpty()) top else null
        kept?.let { it.stale = false; it.rebuild = false }
        val blank = parked.filter { it.rebuild }.map { it.screen }
        val restyle = parked.filter { !it.rebuild }.map { it.screen }
        for (p in leaving) NNIslands.screenRemoved(p.screen) // their islands never run the new code (before the restart)
        dev.nextnative.render.NNImages.purge()
        val documents = allPages().map { it.screen } + leaving.map { it.screen }
        NNCore.post {
            // parked segments and held payloads are the old deployment's: going back renders those entries anew
            for (s in documents) { s.cancelSwap(); s.freeParkedSegments(); s.heldPayloads.clear(); s.lateAnswers.clear() }
            for (s in blank) { s.source = "loading"; s.render(NNRoutePayload(NNRoutePayload.Kind.UNKNOWN, null, s.route, emptyList(),
                dev.nextnative.model.NNRouteMetadata(), dev.nextnative.model.NNRouteResources(), emptyList(), false), patch = false); s.apply(new) }
            for (s in restyle) s.apply(new)
            NNIslands.adopt(new)
            kept?.screen?.let { screen ->
                // The old request cannot finish a pending navigation after the switch. Like NNRouter.adopt,
                // go through show: rendering alone leaves the launch splash and its deadline armed.
                if (initial != null) {
                    screen.renderedBy = new.key
                    show(screen, initial, null, "bundle")
                } else when (screen.source) {
                    "none", "loading", "error", "stored" -> {
                        val match = NNRoutes.of(new.manifest).match(screen.route)
                        screen.retryState = NNScreen.Retry.BUSY
                        fetch(screen, screen.laidOutFor, loading = null, unmatched = match == null, whole = true)
                    }
                    else -> refresh(screen)
                }
            }
        }
        if (dev.nextnative.web.NNWebShell.pages) dev.nextnative.web.NNWebIslands.reloadPages()
        if (leaving.isNotEmpty()) openInPlace(route, leaving, null, hard = rebuild)
        updateBack()
    }

    /** A page shown again (back, a tab, a sheet taken down): reloaded if the server's data or the deployment changed
     *  meanwhile (`stale`); after a switch that changed its client files (`rebuild`), or one that dropped its modal's
     *  interception (`lostInterception`), opened again instead (`reopen`). Main. */
    private fun reloadIfStale(page: Page) {
        if (page.rebuild || page.lostInterception) return reopen(page)
        if (page.stale) { page.stale = false; refresh(page.screen) }
    }

    /** Main: `old` (on top, shown again after a switch changed it) is replaced in place by what a navigation to its route
     *  from the page below shows now: a modal page the new deployment still intercepts is its modal over that page (when
     *  that page kept its content), anything else its route's full page (a modal page whose interception went: its URL's
     *  full page, never a blank page under an invisible modal). */
    private fun reopen(old: Page) {
        if (pages.lastOrNull() !== old) return
        val below = pages.getOrNull(pages.size - 2)
        pages.removeAt(pages.size - 1)
        screens.remove(old.screen)
        NNIslands.screenRemoved(old.screen)
        // the new deployment's interception from the page below (the same route into the same slot: `lostInterception`)
        val i = if (old.isModal && !old.lostInterception && below != null && !below.rebuild)
            NNIntercepts.intercept((bundle ?: old.screen.bundle).manifest, old.screen.route, below.screen.nextUrl) else null
        openInPlace(old.screen.route, listOf(old), i?.let { it to below!! })
    }

    /** Main: `route` opened above the visible stack without a transition, in place of `leaving` (pages already off the
     *  stack, their islands gone): a modal page over `modal`'s page (`modal`: the interception and the page under it;
     *  `leaving` stays until it has content), else the route's full page, which shows at once (its prerender, its loading
     *  state or its waiting state: `load`'s inPlace), never a page whose islands are gone. */
    private fun openInPlace(route: String, leaving: List<Page>, modal: Pair<NNIntercepts.Interception, Page>?, hard: Boolean = false) {
        val from = pages.lastOrNull()
        val b = bundle ?: leaving.firstOrNull()?.screen?.bundle ?: return
        val page = newPage(b, route) ?: return
        page.screen.isHard = hard
        // the history keeps its kinds: a page opened again in its own place stays what it was (a tab's first page, the
        // launch's); a modal's place is a pushed full page
        // and its same-document entries (a segment link from the launch page: one page, two entries): back still reaches
        // them, rendered anew from the new deployment (traverseSegments: no parked content); iOS keeps the entry in place
        // (NNRouter.adopt) (android-main-breakages: a switch dropped the history)
        leaving.singleOrNull()?.takeIf { !it.isModal && it.screen.route == route }?.let { old ->
            page.entry = old.entry
            page.screen.documents = old.screen.documents
            page.screen.documentScrolls.putAll(old.screen.documentScrolls)
            page.segmentEntries.putAll(old.segmentEntries)
            page.segmentMotions.putAll(old.segmentMotions)
        }
        val base = modal?.second?.let { it.screen.modalBase ?: it.screen.payload }
        val i = modal?.first?.takeIf { base != null && NNIntercepts.slotNode(base.tree, it.slot, it.depth) != null }
        if (i != null && base != null) {
            val under = modal.second
            page.entry = "modal"
            page.screen.interception = i
            page.screen.document.sheets.modalSlot = "${i.slot}@${i.depth}"
            page.screen.modalBase = base
            page.screen.modalUnder = under.screen.modalUnder ?: under.screen.route
            page.screen.referringNextUrl = under.screen.nextUrl
            page.screen.nextUrl = i.host
        }
        var shown = false
        page.screen.onMounted = {
            if (!shown && it.document.root != null) {
                shown = true
                NNTapFrames.pushShown(route, it.source)
                page.view.visibility = View.VISIBLE
                page.view.bringToFront()
                if (it.sheetOnly) page.view.sheets.route?.showAtRest()
                for (p in leaving) dispose(p)
                applyVisibility()
                topChanged(it)
            }
        }
        pages.add(page)
        screens.add(page.screen)
        updateBack()
        NNIslands.attach(page.screen, frameShown = true)
        startLoad(page.screen, page.screen.referringNextUrl ?: from?.screen?.nextUrl ?: "/", inPlace = true)
        NNIslands.routeChanged(page.screen, pop = false)
    }

    /** A page that left the stack (`openInPlace`) goes: its view, document and islands. Main. */
    private fun dispose(page: Page) {
        if (sheetMoving?.let { m -> page.view.sheets.route === m } == true) sheetMoving = null
        alive.remove(page.screen)
        container?.removeView(page.view)
        page.screen.detach()
        NNIslands.screenRemoved(page.screen)
    }

    /** "A new version is available — Reload" (NNDeployments): above the pages, the page's bottom bars and the keyboard.
     *  Main. */
    fun showPrompt(p: NNReloadPrompt): Boolean {
        val c = container ?: return false
        prompt?.let { c.removeView(it) }
        prompt = p
        val d = c.resources.displayMetrics.density
        c.addView(p, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
            android.view.Gravity.BOTTOM or android.view.Gravity.CENTER_HORIZONTAL).apply { leftMargin = (16 * d).toInt(); rightMargin = (16 * d).toInt() })
        placePrompt()
        p.post { placePrompt(); p.announce() } // after the bars' layout
        return true
    }

    fun hidePrompt(p: NNReloadPrompt) {
        container?.removeView(p)
        if (prompt === p) prompt = null
    }

    /** The prompt's place: above the top page's bottom bars (a fixed tab bar), the navigation bar and the keyboard; hidden
     *  under a native sheet (a route sheet, an overlay's: iOS's presented sheet covers its prompt; an inline modal or
     *  overlay is the page's, so the prompt stays above it and Reload over a modal can be tapped). Main. */
    private fun placePrompt() {
        val p = prompt ?: return
        val c = container ?: return
        val d = c.resources.displayMetrics.density
        val top = pages.lastOrNull()
        p.visibility = if (top != null && (top.view.sheets.overlayShown || top.view.sheets.route != null)) View.GONE else View.VISIBLE
        if (c.getChildAt(c.childCount - 1) !== p) p.bringToFront()
        val lp = p.layoutParams as? FrameLayout.LayoutParams ?: return
        val bottom = bottomOcclusion() + (12 * d).toInt()
        if (lp.bottomMargin != bottom) { lp.bottomMargin = bottom; p.layoutParams = lp }
    }

    /** px from the container's bottom that the top page's bottom bars, the navigation bar and the keyboard cover (main;
     *  also the dev button's, dev/NNDevOverlay, with `held`: a top page not shown yet counts the shown page's bars). */
    fun bottomOcclusion(held: Boolean = false): Int = container?.let { maxOf(keyboardPx, bottomBars(it, held), viewport?.bottom ?: 0) } ?: 0

    /** px from the container's bottom to the top of the top page's bottom bars (fixed boxes at the viewport's bottom).
     *  `held` (the dev button): a top page not shown yet (a push or a new tab held until its first payload: the page it
     *  left still shows) keeps the shown page's (`shownBars`), so the button (the compiling pill) stays above the bar the
     *  user sees instead of dropping over it. */
    private fun bottomBars(c: FrameLayout, held: Boolean = false): Int {
        val v = pages.lastOrNull()?.view ?: return 0
        if (held && v.visibility != View.VISIBLE) return shownBars
        return measureBottomBars(c, v).also { if (v.visibility == View.VISIBLE) shownBars = it }
    }
    private var shownBars = 0

    private fun measureBottomBars(c: FrameLayout, v: NNScreenView): Int {
        // the fixed layer holds the fixed root (the viewport's box), whose children are the page's fixed boxes
        val fixed = (if (v.fixed.childCount == 1) v.fixed.getChildAt(0) as? ViewGroup else null) ?: v.fixed
        val d = c.resources.displayMetrics.density
        var top = Int.MAX_VALUE
        for (i in 0 until fixed.childCount) {
            val ch = fixed.getChildAt(i)
            if (ch.visibility != View.VISIBLE || ch.height <= 0) continue
            if (ch.bottom >= fixed.height - 2 * d && ch.height < fixed.height / 3) top = minOf(top, ch.top)
        }
        if (top == Int.MAX_VALUE) return 0
        val at = IntArray(2)
        val cAt = IntArray(2)
        fixed.getLocationInWindow(at)
        c.getLocationInWindow(cAt)
        return maxOf(0, c.height - (at[1] - cAt[1] + top))
    }

    /** After an action that may have revalidated anything: the screens but `screen` (every tab's; all with null) reload
     *  when shown again, and no prefetched or visited page is reused. Any thread. */
    fun markOthersStale(screen: NNScreen?) {
        NNPrefetch.invalidate() // the visits at once: a navigation queued after this on nn-core must not show one
        main.post { for (p in allPages()) if (p.screen !== screen) p.stale = true }
    }

    /** A screen's open overlays changed (main): back closes them first. */
    fun overlaysChanged(screen: NNScreen) {
        if (pages.lastOrNull()?.screen === screen) { updateBack(); placePrompt() }
    }

    /** A screen's native sheets changed (one added or removed, up, leaving or gone; main): the prompt hides under the top
     *  page's (the document's open count changes before NNSheetLayer brings an overlay's sheet up). */
    fun sheetsChanged(screen: NNScreen) {
        if (pages.lastOrNull()?.screen === screen) placePrompt()
    }

    /** A modal page that showed only its route sheet shows its whole page now (the URL's full page answered it): the
     *  pages below it are covered. */
    fun sheetOnlyEnded(screen: NNScreen) {
        if (pages.any { it.screen === screen }) applyVisibility()
    }

    // The Navigation API's navigate event (web/navigation.js, NNNavigateGuard; iOS NNRouter, lockstep): the JS listeners
    // answer on nn-core (a confirm() there blocks it while main shows the dialog).
    val navigateGuard = NNNavigateGuard { args -> NNCore.post { NNIslands.callJS("__nnNavigate", *args) } }

    /** A JS `navigate` listener added (to `screen`, whose islands JS runs: a page a forward traversal passed mounts them
     *  below the page on top; else the page on top) or removed (any thread). */
    fun navigateListenFromJS(token: Int, on: Boolean, screen: NNScreen?) = main.post {
        if (on) (allPages().firstOrNull { it.screen === screen } ?: pages.lastOrNull())?.let { it.navigateListeners[token] = segmentOf(it) } else allPages().forEach { it.navigateListeners.remove(token) }
    }

    /** The segment entry `page` shows (`segmentEntries`: a push inside the page's layout is an entry of the same page here,
     *  a page of its own on iOS); a page's own same-document entries (pushState, fragments) keep its listeners, as in
     *  Chrome. */
    private fun segmentOf(page: Page): Int = page.segmentEntries.keys.filter { it <= page.screen.documents.index }.maxOrNull() ?: 0
    private fun navigateListenersOf(page: Page): Set<Int> = segmentOf(page).let { at -> page.navigateListeners.filterValues { it == at }.keys }

    /** The listeners' answer to the held traversal (any thread). */
    fun navigateDoneFromJS(go: Boolean) = main.post { navigateGuard.done(go) }

    /** A traversal by `delta` from the page on top (`user`: the system's Back, else script's): true when it is held for
     *  its navigate listeners' answer (`go` runs if they let it go), false when it goes on now. Main. */
    private fun guardTraversal(delta: Int, user: Boolean, url: String? = null, go: () -> Unit): Boolean {
        val top = pages.lastOrNull() ?: return false
        // nothing `delta` entries away (history.go(-9), router.back() / forward() at the history's end): HTML's traverse
        // does nothing and fires no navigate event (twin-parity-audit; iOS NNRouter.guardTraversal)
        if (delta == 0 || (if (delta < 0) -delta > behind() else delta > ahead())) return false
        return navigateGuard.traversal(navigateListenersOf(top), delta, user, url ?: urlAt(delta) ?: "", go)
    }

    /** The URL of the entry `delta` away, as `traverseFromJS` reaches it: the navigate event's destination (HTML; iOS
     *  NNRouter.url(at:)). Behind: a page below shows its current entry, then steps through its own; ahead: the top
     *  page's entries, then the pages a back left. Main. */
    private fun urlAt(delta: Int): String? {
        var i = pages.size - 1
        val top = pages.getOrNull(i)?.screen?.documents ?: return null
        var at = top.index + delta
        if (delta > 0) {
            if (at < top.urls.size) return top.urls[at]
            at -= top.urls.size
            for (entry in forwardRoutes.asReversed()) {
                val urls = entry.documents.urls
                if (at < urls.size) return urls[at]
                at -= urls.size
            }
            return null
        }
        while (at < 0) at += (pages.getOrNull(--i)?.screen?.documents ?: return null).index + 1
        return pages[i].screen.documents.urls[at]
    }

    /** The back callback is registered while back stays in the app (a screen to pop, another tab to leave); at the root
     *  the system's default (finishing the activity: Next Native Go's project activity, back to Go's list with the
     *  system's predictive animation) runs. API 34+: predictive back drives the pop's slide. */
    /** A web island's page gained or lost something Back closes (web/NNWebIslandView `closeable`): at the root too. */
    fun islandCloseableChanged() = updateBack()

    /** A web island's page had nothing to close after all (NNWebIslandView.closeRequest answered false): the same Back
     *  goes on, at the root as the system's (MainActivity.onBackPressed: back(), else finishing). */
    @Suppress("DEPRECATION")
    fun backDeclined() { activity?.onBackPressed() }

    private fun updateBack() {
        val a = activity ?: return
        if (Build.VERSION.SDK_INT < 33) return
        val dispatcher = a.onBackInvokedDispatcher
        val first = pages.lastOrNull()?.screen?.tabs?.firstOrNull()?.href
        val overlayOpen = (pages.lastOrNull()?.screen?.document?.overlays?.openCount ?: 0) > 0 ||
            (pages.lastOrNull()?.view?.sheets?.overlayTop != null) || pages.lastOrNull()?.screen?.document?.topLayer?.closeable == true ||
            pages.lastOrNull()?.view?.let { dev.nextnative.web.NNWebIslandView.closeable(it) } != null
        val wanted = pages.size > 1 || overlayOpen || (currentTab != null && first != null && currentTab != first) ||
            (pages.lastOrNull()?.screen?.documents?.index ?: 0) > 0
        val cb = backCallback as? OnBackInvokedCallback
        if (wanted && cb == null) {
            val c: OnBackInvokedCallback = if (Build.VERSION.SDK_INT >= 34) PredictiveBack() else OnBackInvokedCallback { back() }
            dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, c)
            backCallback = c
        } else if (!wanted && cb != null) {
            dispatcher.unregisterOnBackInvokedCallback(cb)
            backCallback = null
        }
    }

    /** The system back gesture's progress moves the top page (and the one below) with the finger, or scales the topmost
     *  sheet as Material's sheets do; release pops (or takes the sheet down), a cancel puts it back. A back without a
     *  gesture (the button, 3-button navigation) runs `back()`. */
    @android.annotation.TargetApi(34)
    private class PredictiveBack : android.window.OnBackAnimationCallback {
        private var dragging: Pair<Page, Page>? = null
        /** A sheet the gesture scales: an overlay's (back closes it) or the top modal page's route sheet. */
        private var sheet: NNSheetView? = null
        private var progress = 0f
        /** A push that had not committed when the gesture started (`heldPush`): the gesture moves the page shown, and
         *  the held page goes when it completes (as `back`), not when it is cancelled. */
        private var held: Page? = null
        /** A segment entry's back being previewed (`startSegmentPreview`). */
        private var segment: SegmentPreview? = null

        override fun onBackStarted(e: android.window.BackEvent) {
            NNDeployments.userInput()
            endTransitions()
            sheet = null
            dragging = null
            segment = null
            held = heldPush()
            val stack = if (held != null) pages.dropLast(1) else pages.toList()
            val topPage = stack.lastOrNull() ?: return
            val overlaySheet = topPage.view.sheets.overlayTop
            if (overlaySheet != null && overlaySheet.spec.order > topPage.screen.inlineTopOrder) { sheet = overlaySheet; return }
            if (topPage.screen.document.topLayer.closeable) return // Back asks the dialog or popover to close first
            if (topPage.screen.document.overlays.openCount > 0) return // an inline overlay closes instead
            if (dev.nextnative.web.NNWebIslandView.closeable(topPage.view) != null) return // a web island's popup closes instead
            if (navigateListenersOf(topPage).isNotEmpty() && navigateGuard.activation) return // its navigate listeners answer first (back())
            // a same-document entry: back steps on the page; a segment entry's content previews as a page's would
            if (topPage.screen.documents.index > 0) { segment = startSegmentPreview(topPage); progress = 0f; return }
            if (stack.size < 2) return
            val top = stack.last()
            val below = restoreLent(stack[stack.size - 2])
            if (top.view.width <= 0) return
            if (top.sheetKey != null) { sheet = top.view.sheets.route; dragging = top to below; return }
            if (keepsBelowsModal(top, below)) return // in place: no gesture preview
            if (top.viewTransitioned && dev.nextnative.render.NNViewTransition.animatesBack) return // back plays the reverse transition
            showBelow(below, if (top.isModal) 0f else top.view.width.toFloat())
            dragging = top to below
            progress = 0f
        }

        override fun onBackProgressed(e: android.window.BackEvent) {
            progress = e.progress
            segment?.let { if (!it.failed) it.slide.progress = 1f - progress * 0.9f; return }
            sheet?.let { it.backProgress(progress); return }
            val (top, below) = dragging ?: return
            if (top.isModal) top.view.alpha = 1 - progress * 0.6f else slideOut(top, below, top.view.width.toFloat(), progress * 0.9f)
        }

        override fun onBackInvoked() {
            // (the Back key sends started and invoked within ms: the preview's restore may not have answered yet; its
            // outcome decides when it does: a preview that could not restore (a page whose whole tree another render
            // replaced: no boundary at the entry's depth) is a plain back, never a commit that frees the entry's content)
            // a preview ran (no activation left): the page's navigate listeners are told (`cancelable` false), as by back()
            if ((dragging != null || segment != null) && guardTraversal(-1, user = true) { back(checked = true) }) { onBackCancelled(); return }
            segment?.let { p -> segment = null; p.whenSettled { if (p.failed) back(checked = true) else finishSegmentPreview(p, commit = true) }; return }
            val s = sheet
            val d = dragging
            val h = held
            sheet = null
            dragging = null
            held = null
            if (h != null) {
                // it committed (or went) while the finger was down: a back from what shows now
                if (pages.lastOrNull() !== h || !h.awaitsCommit) { applyVisibility(); back(); return }
                remove(h)
            }
            if (s != null && d == null) { s.dismissByUser("escape-key", 0f); return } // an overlay's sheet
            if (d != null) actionVersion++
            if (s != null && d != null) { popRouteSheet(d.first, d.second); return }
            if (d == null) { back(); return }
            val (top, below) = d
            if (top.isModal) {
                animate(top.view.alpha, 0f) { f -> top.view.alpha = f }.withEnd { finishPop(top, below) }
                return
            }
            val w = top.view.width.toFloat()
            val from = progress * 0.9f
            animate(from, 1f) { f -> slideOut(top, below, w, f) }.withEnd { finishPop(top, below) }
        }

        override fun onBackCancelled() {
            segment?.let { p -> segment = null; p.whenSettled { if (!p.failed) finishSegmentPreview(p, commit = false) }; return }
            held = null
            sheet?.let { it.backCancelled(); sheet = null; dragging = null; return }
            val (top, below) = dragging ?: return
            dragging = null
            if (top.isModal) {
                animate(top.view.alpha, 1f) { f -> top.view.alpha = f }.withEnd { applyVisibility() }
                return
            }
            val w = top.view.width.toFloat()
            animate(progress * 0.9f, 0f) { f -> slideOut(top, below, w, f) }.withEnd { top.view.translationX = 0f; applyVisibility() }
        }
    }

    /** A back gesture over a segment entry (`index`): the entry below's content is in the document already (restored
     *  without following the route: `NNScreen.restoreSegment` `follow` false) under the slide's picture of the top one,
     *  which the finger moves; release commits, a cancel swaps the top content back. */
    private class SegmentPreview(val page: Page, val index: Int, val slide: NNSegmentSlide, val route: String) {
        var depth = 0
        var failed = false
        /** The restore answered (in place: `depth`; or `failed`). Main. */
        private var settled = false
        private var then: (() -> Unit)? = null
        fun settle() { settled = true; then?.also { then = null }?.invoke() }
        /** `r` now if the restore answered, else once it does (main). */
        fun whenSettled(r: () -> Unit) { if (settled) r() else then = r }
    }

    /** Main: the preview of back from `page`'s segment entry, or null when it has none (back then steps without one). */
    private fun startSegmentPreview(page: Page): SegmentPreview? {
        val s = page.screen
        val i = s.documents.index
        if (i < 1 || !page.segmentEntries.containsKey(i) || page.slotEntries.containsKey(i) || page.segmentPending == i || page.view.width <= 0) return null
        if (page.segmentMotions[i]?.backSwipe != true) return null
        endSegmentSlide()
        val slide = NNSegmentSlide(page.view, forward = false, s.canvasColor).takeIf { it.captureOld() } ?: return null
        segmentSlide = slide
        val preview = SegmentPreview(page, i, slide, s.documents.routes[i - 1].substringBefore('#'))
        s.documentScrolls[i] = page.view.page.scrollY
        val scrollY = (s.documentScrolls[i - 1] ?: 0) / s.document.density
        // A slide can finish by a commit, a cancellation or a superseding navigation.
        slide.onFinish = { NNCore.post {
            s.document.restoringPreview = false
            s.afterPreview?.let { s.afterPreview = null; it() }
        } }
        NNCore.post {
            s.document.restoringPreview = true
            val p = s.parkedSegments.remove(i)
            val ok = p != null && s.restoreSegment(p, keepAt = i, scrollY = scrollY, follow = false, done = { d, a, b ->
                preview.depth = d
                if (segmentSlide === slide && !slide.captureNew(slideRect(page.view, s.document.density, a, b), slideColumn(page.view, s.document.density, a, b))) {
                    preview.failed = true
                    endSegmentSlide()
                }
                preview.settle()
            })
            if (!ok) { p?.let { s.parkedSegments[i] = it }; main.post { preview.failed = true; if (segmentSlide === slide) endSegmentSlide(); preview.settle() } }
        }
        return preview
    }

    /** Main: the gesture ended: back to the entry below (`commit`), or the top content swapped back in. */
    private fun finishSegmentPreview(p: SegmentPreview, commit: Boolean) {
        val s = p.page.screen
        if (commit) actionVersion++
        val slide = p.slide
        if (!commit) {
            animate(slide.progress, 1f) { f -> slide.progress = f }.withEnd {
                val scrollY = (s.documentScrolls[p.index] ?: 0) / s.document.density
                NNCore.post {
                    val top = s.parkedSegments.remove(p.index)
                    val restored = top != null && s.restoreSegment(top, keepAt = p.index, scrollY = scrollY,
                        done = { _, _, _ -> if (segmentSlide === slide) endSegmentSlide() })
                    if (restored) showLate(s) // its response may have arrived while the gesture showed the entry below
                    else main.post { if (segmentSlide === slide) endSegmentSlide() }
                }
            }
            return
        }
        val leaving = s.route
        s.documents = s.documents.at(p.index - 1)
        segmentRoute(s, p.route)
        slotState(p.page, p.index - 1)
        animate(slide.progress, 0f) { f -> slide.progress = f }.withEnd { if (segmentSlide === slide) endSegmentSlide() }
        NNIslands.routeChanged(s, pop = false)
        // the page shown runs its effects at the scroll of the page left (the preview restored its own already): Chrome's
        // order on back (NNIslands.leftScroll, racketshop-followups 5)
        val left = (s.documentScrolls[p.index] ?: 0) / s.document.density
        val target = (s.documentScrolls[p.index - 1] ?: 0) / s.document.density
        NNCore.post {
            s.parkedSegments[p.index]?.let { k -> k.payload?.let { if (k.version == heldVersion && it.isComplete && it.isPartial != true) s.heldPayloads[leaving] = it } }
            NNIslands.leftScroll(left)
            s.commitRestore(p.index, p.depth, keepSegment(s))
            NNIslands.leftScroll(null)
            s.document.restorePreviewScroll(target)
            s.payloadRoute = p.route.takeIf { s.payload?.isComplete == true }
            s.source = restoredSource(s)
            showLate(s)
        }
        applyTarget(s)
        NNIslands.documentChanged(s, "traverse", events = true)
        updateBack()
        topChanged(s)
    }

    /** A push or pop slide (or fade) runs. Main. */
    val sliding: Boolean get() = animating != null

    /** `r` after the running slide's last frame, at once without one (a web island's first WebView). Main. */
    fun afterSlide(r: Runnable) {
        val a = animating ?: return r.run()
        a.addListener(object : android.animation.AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: android.animation.Animator) { main.post(r) }
        })
    }

    /** A main-thread animation of `f` from `from` to `to` (the push/pop slide). */
    private fun animate(from: Float, to: Float, ms: Long = SLIDE_MS, step: (Float) -> Unit): ValueAnimator {
        val a = ValueAnimator.ofFloat(from, to)
        a.duration = (ms * Math.abs(to - from)).toLong().coerceAtLeast(80)
        a.interpolator = DecelerateInterpolator(1.8f)
        a.addUpdateListener { step(it.animatedValue as Float) }
        animating = a
        a.start()
        return a
    }

    private fun ValueAnimator.withEnd(r: () -> Unit): ValueAnimator {
        addListener(object : android.animation.AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: android.animation.Animator) {
                if (animating === animation) animating = null
                r()
            }
        })
        return this
    }

    /** The keyboard's height (px, 0 when hidden): every page can scroll its content above it, and the focused field
     *  scrolls into view (edge-to-edge windows are not resized for the IME). Main. */
    fun setKeyboardInset(px: Int) {
        if (px > 0) NNDeployments.userInput() // the keyboard shown: the user is typing
        val top = pages.lastOrNull()
        if (motion == null && top != null && top.screen.resizesContent && px != keyboardPx) {
            // no IME animation (before API 30, a hardware keyboard): the new layout at once, a scroller's end kept
            val m = dev.nextnative.render.NNKeyboardMotion()
            m.instant = true
            m.target = px
            m.progress(1f)
            top.view.keyboardMotion = m
            top.screen.setKeyboardMotion(m)
        }
        if (px != keyboardPx) { keyboardPx = px; placePrompt() }
        for (p in allPages()) {
            p.view.setKeyboardInset(px)
            p.screen.setKeyboard(px) // env(keyboard-inset-height)
        }
    }

    // MARK: the keyboard's animation (interactive-widget=resizes-content)

    private var motion: dev.nextnative.render.NNKeyboardMotion? = null
    private var motionPage: Page? = null
    private var motionFrom = 0
    private var motionTo = -1
    private var motionWaited = false
    /** The top page in pan mode while an IME animation runs over it (NNScreenView.panWithIme). */
    private var panPage: Page? = null

    /** Main (WindowInsetsAnimation.onPrepare, before the insets change): the top page, when it resizes its content for
     *  the keyboard, moves its new layout with the IME (render/NNKeyboardMotion). */
    fun keyboardAnimationPrepare() {
        keyboardAnimationEnd()
        val p = pages.lastOrNull() ?: return
        motionFrom = keyboardPx
        motionTo = -1
        val panned = !p.screen.resizesContent
        if (panned) { // pan mode: NNScreenView.panWithIme; the motion moves only what env(safe-area-inset-bottom) does
            panPage = p
            p.view.panAnimationBegin()
            if (!p.screen.cover) return
        }
        val m = dev.nextnative.render.NNKeyboardMotion()
        m.panned = panned
        m.cut = maxOf(0, keyboardPx - (if (p.screen.cover) 0 else viewport?.bottom ?: 0))
        motion = m
        motionPage = p
        motionWaited = false
        if (!panned) p.view.keyboardMotion = m
        p.screen.setKeyboardMotion(m)
    }

    /** Main (onStart, after the insets dispatch): the keyboard's height at the animation's end (px). */
    fun keyboardAnimationStart(to: Int) { motionTo = to }

    /** Main, each frame of the animation: the IME is `px` tall. The first frame waits (≤ 48 ms) for nn-core's layout for
     *  the end height, so the content and the IME move from the same frame on. */
    fun keyboardAnimationProgress(px: Int) {
        val to = if (motionTo >= 0) motionTo else keyboardPx
        // the layout moves by what the IME covers of the viewport: nothing while it rises behind the navigation bar
        // (its inset counts the bar: the composer moved ~70 px ahead of an opening IME and trailed a closing one)
        fun fraction(p: Page): Float {
            val bar = if (p.screen.cover) 0 else viewport?.bottom ?: 0 // (a cover page's layout viewport reaches under the bar)
            fun covered(h: Int) = maxOf(0, h - bar)
            val span = covered(to) - covered(motionFrom)
            return if (span == 0) 1f else (covered(px) - covered(motionFrom)).toFloat() / span
        }
        panPage?.let { it.view.panProgress(fraction(it)) }
        val m = motion ?: return
        val p = motionPage ?: return
        if (!motionWaited) { motionWaited = true; p.screen.awaitKeyboardLayout(to, 48) }
        val bar = if (p.screen.cover) viewport?.bottom ?: 0 else 0 // (what of it env(safe-area-inset-bottom) is: NNStyleEnv.covered)
        m.total = if (p.screen.cover) to - motionFrom else 0
        m.slack = Math.abs(minOf(to, bar) - minOf(motionFrom, bar))
        m.cut = maxOf(0, px - (if (p.screen.cover) 0 else viewport?.bottom ?: 0))
        m.progress(fraction(p))
        p.screen.placeSticky()
    }

    /** Main: the animation ended (or another begins): everything at its laid-out place. */
    fun keyboardAnimationEnd() {
        panPage?.view?.panAnimationEnd()
        panPage = null
        val m = motion ?: return
        motionPage?.let { it.screen.drain(); m.finish(); it.view.keyboardMotion = null; it.screen.setKeyboardMotion(null); it.screen.placeSticky() }
        motion = null
        motionPage = null
    }

    // MARK: navigation rail

    /** The rail (app/NNRailView) under the screens, created when a screen first shows one. Main. */
    private var railView: NNRailView? = null
    /** The rail on screen (a hook's NNTabBar.view). */
    val rail: NNRailView? get() = railView?.takeIf { it.visibility == android.view.View.VISIBLE }

    /** Main: `screen`'s tab bar for the app's own code changed (app/NNTabBarHost). */
    fun tabBarChanged(screen: NNScreen) {
        if (pages.lastOrNull { it.screen.hasShown }?.screen === screen) NNTabBarHost.show(screen)
    }

    /** `screen` shows a navigation rail instead of its tab bar, or no longer (`spec` null): its view is laid out right
     *  of the rail; the rail shows the top screen's. Main, from the screen's transaction. */
    fun railChanged(screen: NNScreen, spec: dev.nextnative.dom.NNRailSpec?) {
        val view = screen.hostView ?: return
        view.setRail(if (spec != null) Math.round(NNRailView.WIDTH * view.resources.displayMetrics.density) else 0)
        updateRail()
    }

    /** Main: the rail shows the items of `page` (the top page that has shown content; a tab or page not mounted yet
     *  keeps the rail as it is), hidden when it has none. It sits right above that page's view: pages pushed over it
     *  without a rail cover it, the page below it moving left (the push's parallax) goes under it. */
    private fun updateRail(page: Page? = pages.lastOrNull { it.screen.hasShown }) {
        val c = container ?: return
        page ?: return
        placeRail(c, page)
        NNTabBarHost.show(page.screen)
    }

    private fun placeRail(c: FrameLayout, page: Page) {
        val spec = page.screen.rail
        if (spec == null) { railView?.visibility = View.GONE; return }
        val r = railView ?: NNRailView(c.context).also { railView = it; c.addView(it, FrameLayout.LayoutParams(0, FrameLayout.LayoutParams.MATCH_PARENT)) }
        val v = viewport
        val lp = r.layoutParams as FrameLayout.LayoutParams
        val w = (v?.left ?: 0) + Math.round(NNRailView.WIDTH * r.resources.displayMetrics.density)
        if (lp.width != w) { lp.width = w; r.layoutParams = lp }
        r.setBars(v?.left ?: 0, v?.top ?: 0, v?.bottom ?: 0)
        r.show(spec, page.screen)
        r.visibility = View.VISIBLE
        val at = c.indexOfChild(page.view)
        if (at >= 0 && c.indexOfChild(r) != at + 1) {
            c.removeView(r)
            c.addView(r, minOf(c.indexOfChild(page.view) + 1, c.childCount))
        }
    }

    /** The window's folds and hinges (app/NNDisplayFeatures), window px. Set on main, read on nn-core. */
    @Volatile var folds: List<NNDisplayFeatures.Fold> = emptyList()
        private set

    /** Tabletop posture (Jetpack WindowManager's: a horizontal fold half opened): Material's adaptive navigation shows
     *  a navigation bar there, not a rail (dom/NNTabRail.allows). Read on nn-core. */
    val tabletop: Boolean get() = folds.any { it.halfOpened && !it.vertical }

    /** Main: the window's folds changed (a posture, a rotation, a fold): the islands' viewport segments and device
     *  posture follow (js/NNWebBridge's environment, as Chromium reports them); into or out of tabletop posture the
     *  screens lay out again (a navigation rail goes or comes; the posture changes no configuration). */
    fun setFolds(f: List<NNDisplayFeatures.Fold>) {
        if (f == folds) return
        val previousDevice = NNRuntime.device
        NNRuntime.reportFolds(f)
        val wasTabletop = tabletop
        folds = f
        Log.i(TAG, "display features: " + (if (f.isEmpty()) "none" else f.joinToString { "${if (it.hinge) "hinge" else "fold"} ${it.bounds.toShortString()} " +
            (if (it.halfOpened) "half-opened" else "flat") }))
        val v = viewport
        if (previousDevice != NNRuntime.device) dev.nextnative.web.NNWebIslandView.deviceChanged()
        if ((tabletop != wasTabletop || previousDevice["kind"] != NNRuntime.device["kind"]) && v != null) {
            for (p in pages.asReversed() + tabStacks.values.flatten()) p.screen.setViewport(v)
        }
        NNCore.post { NNIslands.web?.environmentChanged() }
    }

    /** The display's density changed while the app runs (MainActivity.onConfigurationChanged: Display size in Settings, a
     *  display of another density; the manifest's configChanges keeps the activity): every screen lays out again at it
     *  in place, the visible stack first (NNScreen.densityChanged), as at a launch at that density; the native rail is
     *  made again. Main. */
    /** The display density (dpi) the screens are laid out at (0: none yet). Main. */
    var densityDpi = 0
        private set

    /** The activity's configuration (onCreate, onConfigurationChanged): a density other than the screens' lays them out
     *  again ([densityChanged]); true then. Main. */
    fun checkDensity(dpi: Int, d: Float): Boolean {
        val was = densityDpi
        densityDpi = dpi
        if (was == 0 || was == dpi) return false
        Log.i(TAG, "display density $was -> $dpi dpi: the screens lay out again at $d")
        densityChanged(d)
        return true
    }

    private fun densityChanged(d: Float) {
        val screens = (pages.asReversed() + tabStacks.values.flatten()).map { it.screen } + alive
        NNCore.post { dev.nextnative.text.NNFonts.display = d; dev.nextnative.layout.NNYogaNative.setScale(d) }
        for (s in screens.distinct()) NNCore.post { s.densityChanged() }
        for (p in pages + tabStacks.values.flatten()) if (p.screen.rail != null) p.view.setRail(Math.round(NNRailView.WIDTH * d))
        textScaleChanged()
    }

    /** The OS font size or the display's density changed: the native rail (sized in sp/dp when made) is made again. Page
     *  text does not follow the font size, as in Chrome (SPEC §17 Text size). Main. */
    fun textScaleChanged() {
        NNTabBarHost.reset() // (its views are sized by the hook in its own dp / sp)
        if (railView == null) updateRail()
        railView?.let { r -> container?.removeView(r); railView = null; updateRail() }
    }

    /** Every screen lays out for a new viewport (rotation, a fold, a window resize, insets, dark mode), the visible
     *  stack from its top first (nn-core runs them in order: what shows is laid out before the screens below and the
     *  other tabs' stacks). Main. `keyboard`: the keyboard resized the window (before API 35): no fling stops (the
     *  page's ScrollView is scrolling the focused field above the keyboard). */
    fun updateViewport(v: NNViewport, keyboard: Boolean = false) {
        val resized = viewport?.let { it.width != v.width || it.height != v.height } == true && !keyboard
        viewport = v
        if (railView != null || NNTabBarHost.active) updateRail()
        placePrompt()
        // (the pages kept for forward too: shown again, they are as the others, a scheme change included)
        for (p in pages.asReversed() + tabStacks.values.flatten() + kept?.kept.orEmpty().map { it.second }) {
            if (resized) p.view.page.stopFling()
            p.view.setInsets(v.left, v.top, v.right, v.bottom)
            p.screen.setViewport(v)
        }
    }
}

// The native DOM of one screen, the port of ios/Runtime/DOM/NNDocument.swift: element ids, mutations (the operations
// of the islands op stream), and the flush pipeline: style resolution → layout boxes → Yoga →
// frames → one mount transaction for main (nn-core owns all of this; main only applies
// the transaction to its views).
//
// Events (phase B1): touches on main become presses and clicks here (NNScreenView → NNInput, on nn-core), bubbled
// through the delegate (the islands' handlers) with the default actions after them: form controls (forms/NNForms) and
// links. Form controls keep their live state in forms/NNControl and draw on main (render/NNControlView).
// Web islands (`nn-web`, SPEC §12) are measured leaves whose page main hosts (web/NNWebIsland, NNWebIslandView).

package dev.nextnative.dom

import dev.nextnative.forms.NNControl
import dev.nextnative.forms.NNForms
import dev.nextnative.forms.fieldsetDisabledChanged
import dev.nextnative.forms.flushStates
import dev.nextnative.forms.groupsMayChange
import dev.nextnative.forms.statesMayChange
import dev.nextnative.forms.valueEvent
import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNLayoutBench
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNBackgroundSource
import dev.nextnative.render.NNMountOp
import dev.nextnative.render.NNPaint
import dev.nextnative.render.NNMountTransaction
import dev.nextnative.render.NNPullBox
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNFontUnits
import dev.nextnative.style.NNContainers
import dev.nextnative.style.NNContainment
import dev.nextnative.style.NNCounter
import dev.nextnative.style.NNCounters
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNSelector
import dev.nextnative.style.NNEnvLength
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNNativeStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNAttributeIndex.Step
import dev.nextnative.style.Routes
import dev.nextnative.style.NNStyleEntry
import dev.nextnative.style.NNVarChain
import dev.nextnative.style.NNRuleSet
import dev.nextnative.style.NNSheetSet
import dev.nextnative.style.NNStyleDependency
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleNode
import dev.nextnative.style.NNSharedStyles
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import dev.nextnative.text.NNInlineContent
import dev.nextnative.text.NNTextLayout
import java.util.IdentityHashMap

interface NNDocumentDelegate {
    fun cancelAnimationTimer(task: Runnable) {}
    /** Confirm a main-thread frame, then deliver its time back on nn-core. */
    fun afterAnimationFrame(done: (Double) -> Unit) { done(NNLayoutAnimations.now()) }

    /** Called for the target and then each ancestor (bubbling); return a combination of NNDocument.HANDLED,
     *  STOP_PROPAGATION, PREVENT_DEFAULT. */
    fun dispatch(document: NNDocument, event: String, element: NNElement, payload: Map<String, Any?>): Int = 0
    /** Default action of an `a` with an in-app href. */
    fun navigate(document: NNDocument, path: String, link: NNElement) {}
    /** Default action of an `a` with an external href. */
    fun open(document: NNDocument, url: String) {}
    /** Islands scrolled the page (`box` null) or an overflow box to (`x`, `y`) CSS px (null: that axis stays): main's
     *  views follow (nn-core's offsets are already there). `by`: a scrollBy (NNSnapScroller.snapped). */
    fun scroll(document: NNDocument, box: NNBox?, x: Float?, y: Float?, smooth: Boolean = false, by: Boolean = false) {}
    /** scrollIntoView inside a native sheet (`key`): its scroll view shows the content's `top`…`bottom` (CSS px from the
     *  content's top) as `block` says (NNScrollMath.delta), as iOS scrolls every UIScrollView around the element. */
    fun revealInSheet(document: NNDocument, key: String, top: Float, bottom: Float, block: String, smooth: Boolean) {}
    /** Islands scrolled a carousel's viewport (render/NNCarousel) to `to` CSS px along its axis (logical), at once
     *  (`duration` 0) or with Embla's scroll body. */
    fun scrollCarousel(document: NNDocument, box: NNBox, to: Float, duration: Float) {}
    /** A layout pass finished (nn-core), before its transaction is posted. */
    fun didLayout(document: NNDocument) {}
    /** The route the document shows (`/path?query`), for forms that submit to it. */
    fun route(document: NNDocument): String = "/"
    /** A constraint-validation message for the user (Chrome's bubble; a toast here). */
    fun report(document: NNDocument, message: String) {}
    /** A press on an in-app link: its page can be prepared now (next/link prefetches on touch start too). */
    fun prefetch(document: NNDocument, path: String, link: NNElement) {}
    /** Whether the islands at the top of `el`'s subtree have mounted (a route sheet waits for them: NNSheets). */
    fun islandsMounted(document: NNDocument, el: NNElement): Boolean = true
}

class NNDocument(styles: NNStyleTable, fonts: NNFonts, env: NNStyleEnv) {
    var styles: NNStyleTable = styles
        private set(value) { field = value; usesCounters = usesCounters || value.usesCounters; applyTextScale() }
    /** The document evaluates CSS counters (style/NNCounters): its style table or an inline style uses them. */
    internal var usesCounters: Boolean = styles.usesCounters
    /** An element is an inline list item (`display: inline list-item`): text contexts draw inline markers. */
    internal var usesInlineListItems = false
    /** Generated content uses quotes: their depth is counted across the document (updateQuotes). */
    internal var usesQuotes = false
    /** Whether an element with `dir=auto` (or a <bdi>) was met: text changes then restyle the ones above them. */
    private var hasAutoDirection = false
    var fonts: NNFonts = fonts
        private set
    val density: Float get() = fonts.density
    /** Maps `src` values to loadable sources (`asset:nn/public/…`, http(s) on the server). */
    var resolveAsset: (String) -> String? = { it }
    /** next.config `images` (the bundle's manifest): next/image's srcset and optimizer URLs (model/NNImageSource). */
    var images: dev.nextnative.model.NNImageConfig? = null
    var delegate: NNDocumentDelegate? = null
    /** Runs a flush later on nn-core (the screen sets it to its handler). */
    var schedule: (Runnable) -> Unit = { it.run() }
    /** Runs something on nn-core after `ms` (NNOverlays waits for exit animations). */
    var scheduleAfter: (Long, Runnable) -> Unit = { _, r -> r.run() }
    /** Runs something on nn-core at its next frame (a Choreographer frame callback on nn-core's looper; the screen sets
     *  it): layout animations step per frame. Null in the JVM harness (it ticks them by hand). */
    var postFrame: ((() -> Unit) -> Unit)? = null
    /** Runs something on nn-core after `ms` without waking Choreographer (discrete stepped animations). Null in the JVM
     *  harness unless hooked. */
    var postDelayed: ((Long, Runnable) -> Unit)? = null
    /** Receives each flush's mount transaction (the screen posts it to main). */
    var onTransaction: ((NNMountTransaction) -> Unit)? = null
    /** Loads image headers and SVG files off nn-core; results come back through [imageLoaded]. */
    var loadImage: ((NNBox, String) -> Unit)? = null
    /** Reads a picture's natural size off nn-core (0 × 0: no picture), answering on nn-core: island `<img>`s' load and
     *  error (NNImageEvents). Null in the JVM harness. */
    var readImageHeader: ((String, (Float, Float) -> Unit) -> Unit)? = null
    /** Island `<img>`s whose load / error waits for their box to come near the screen (NNImageEvents). */
    internal val lazyImages = LinkedHashSet<NNElement>()
    private fun lazyImagesSoon() { if (lazyImages.isNotEmpty()) schedule(Runnable { lazyImagesCheck() }) }
    /** Space below the viewport (the navigation bar) that fixed bottom bars extend their background into (CSS px). */
    var fixedBleed = 0f
    var root: NNElement? = null
        private set
    /** Size of the laid-out content (the root box and everything overflowing it), CSS px. */
    var contentWidth = 0f
        private set
    var contentHeight = 0f
        private set
    /** Conditions (dark, viewport size…) styles are resolved against; changing it re-resolves what depends on it. */
    /** With dark mode themed on <html> (NNStyleTable.darkRoot) the scheme is <html>'s class or attribute, as a theme shim
     *  set it or the page's own <html> has it ([rootIsDark]), whatever the screen says. */
    var env: NNStyleEnv = env.copy().also { e -> styles.darkRoot?.let { e.dark = NNElement.rootHas(it) || (styles.darkSystem && e.osDark && styles.lightRoot?.let(NNElement::rootHas) != true) } } // no page yet
        // inside an element with the dark theme's class or attribute while styles resolve: the dark scheme (darkScope)
        get() = darkScope ?: field
        set(value) {
            val old = field
            field = value.copy()
            styles.darkRoot?.let { field.dark = rootIsDark(it) }
            if (field != old) invalidate(old)
        }

    private val elements = HashMap<Int, NNElement>()
    private var flushScheduled = false
    /** An islands commit applied but not laid out yet (a mount batch lays out once at its end: NNIslands). */
    var commitPending = false
    private var flushDepth = 0
    /** A forced layout inside a mount batch: laid out, not posted (the batch's flush posts one transaction). */
    private var holdEmit = false
    // Retain only after a completed layout and a batch of local edits. A
    // native invalidation, structure change or recursive pass takes the
    // ordinary sync. Re-evaluate the cascade even for a local edit.
    private var localEdits = false
    private var incrementalRead = false
    /** A geometry read laid out the commit, but main has not received its views yet. */
    private var mountHeld = false
    // A held mount still has to be delivered after a write. Only its layout is invalid.
    private var measuredFrame: NNBox? = null
    internal fun invalidateMeasuredFrame() { measuredFrame = null }
    private val restyled = IdentityHashMap<NNElement, Boolean>()
    /** Controls whose value-driven form states the next flush recomputes (forms/NNFormStates). */
    internal val formStatesDirty = ArrayList<NNElement>()
    /** Forms and fieldsets whose `:valid` / `:invalid` the next flush recomputes (forms/NNFormStates). */
    internal val formGroupsDirty = ArrayList<NNElement>()
    /** A box's element restyled outside the style pass (a top-layer element's backdrop: NNTopLayer). */
    internal fun markRestyled(el: NNElement) { markNeedsSync(el); restyled[el] = true }
    /** Inline-level boxes alone on a line in block flow (this flush): aligned on their line box after layout. */
    private val inlineBlocks = ArrayList<NNBox>()
    /** The floats synced so far and the formatting contexts holding them (dom/NNFloats). */
    internal val floats = NNFloats.Pass()
    /** Boxes painted in an ancestor's stacking context (dom/NNStacking). */
    internal val stacking = NNStacking()
    /** Container queries (the port of ios/Runtime/DOM/NNDocument+Containers.swift): the query containers of the last
     *  style pass and the extra passes a flush made for containers laid out at a new size. */
    private val queryContainers = ArrayList<NNElement>()
    private var containerPasses = 0
    /** Boxes synced in this flush with lengths mixing % and px, resolved against their containing blocks. */
    private val mixedLengthBoxes = ArrayList<NNBox>()
    /** Blocks synced in this flush whose min-height or max-height decides whether margins collapse through their bottom
     *  (NNIntrinsic.clampedCollapse), and the flush passes run again for them. */
    private val clampedCollapses = ArrayList<NNBox>()
    private var collapsePasses = 0

    /** After the layout: each such block's decision from its laid-out content; true when one changed. */
    private fun resolveClampedCollapses(): Boolean {
        var changed = false
        for (box in clampedCollapses) {
            val s = box.owner?.style ?: continue
            if (box.layoutFrame[2] < 0f) continue
            val collapse = NNIntrinsic.clampedCollapse(box, s)
            val used = box.clampedCollapse ?: NNIntrinsic.clampedGuess(s)
            box.clampedCollapse = collapse
            if (collapse == used) continue
            changed = true
        }
        clampedCollapses.clear()
        return changed
    }
    /** `nn-web` elements in the document (web islands' pages take <html>'s `style` theme attribute). */
    internal var webIslands = 0
    private var overlayPasses = 0
    val positioning = NNPositioning(this)
    /** CSS anchor positioning: anchored boxes placed after each layout (dom/NNAnchors). */
    internal val anchors = NNAnchors()
    private var anchorPasses = 0
    /** The Base UI shims' overlays, presented inline with the app's CSS (NNOverlays). */
    val overlays = NNOverlays(this)
    /** Base UI Slider controls: thumbs placed after layout, dragged by a finger (NNSliders). */
    val sliders = NNSliders(this)
    /** Modal dialogs and showing popovers (NNTopLayer), above everything else. */
    val topLayer = NNTopLayer(this)
    /** `toggle` events queued and the old state each reports (NNDetails `queueToggle`). */
    internal val pendingToggles = java.util.IdentityHashMap<NNElement, String>()
    /** Native sheets: overlays presented as `sheet` and modal routes' slots (NNSheets). */
    val sheets = NNSheets(this)

    /** A navigation is about to take `root` out of the tree (app/NNScreen parks a route segment for going back, or
     *  frees it): the overlays opened from it close, as they unmount with their page on the web. iOS: the
     *  NNScreenController's `dispose` (NNOverlays.subtreeWillDisappear). nn-core. */
    fun subtreeWillDisappear(root: NNElement) {
        sheets.subtreeWillDisappear(root)
        overlays.subtreeWillDisappear(root)
        setNeedsFlush()
    }

    /** Overlays a navigation took down with their page (subtreeWillDisappear) while JS still had them open: they are no
     *  sheet's or stack's any more, so `closed` comes from setProps when JS closes them. JS often does so later than
     *  the dismiss: a parked page's update commits after the swap, or only when the page is back. */
    private val closesWithPage: MutableSet<NNElement> = java.util.Collections.newSetFromMap(java.util.WeakHashMap())

    /** NNSheets / NNOverlays.subtreeWillDisappear: after the running flush, JS hears `dismiss {reason: none}` for an
     *  open overlay `el`, then `closed` once it is closed (now, or when JS commits it: setProps). */
    internal fun dismissWithPage(el: NNElement) {
        schedule(Runnable {
            if (element(el.id) !== el) return@Runnable // freed with its page
            if (el.props["open"]?.bool == true) {
                closesWithPage.add(el)
                dispatch("dismiss", el, mapOf("reason" to "none"), bubbles = false) // JS may close it inside: setProps sends `closed`
            } else if (overlayEvent(el, "closed")) dispatch("closed", el, emptyMap(), bubbles = false)
        })
    }

    /** setProps: `open` changed on an overlay that went with its page. */
    private fun closedWithPage(el: NNElement) {
        if (el.props["open"]?.bool == true || !closesWithPage.remove(el)) return
        schedule(Runnable { if (element(el.id) === el && overlayEvent(el, "closed")) dispatch("closed", el, emptyMap(), bubbles = false) })
    }

    /** NNSheets / NNOverlays present `el` again (its page came back with it open): its close is theirs again. */
    internal fun presentedAgain(el: NNElement) { if (closesWithPage.isNotEmpty()) closesWithPage.remove(el) }
    /** Overlays whose `opened` JS heard for their current opening (NNOverlays / NNSheets.send): a presentation flip (an
     *  open Dialog's bottom sheet becoming the centered dialog with the size class) shows it again without opening it
     *  again, as the web never re-opens it (Base UI's onOpenChangeComplete(true) once); `closed` ends the opening. */
    val openedOverlays: MutableSet<NNElement> = java.util.Collections.newSetFromMap(java.util.WeakHashMap())

    /** Whether `event` for overlay `el` reaches JS: a second `opened` before its `closed` does not. */
    fun overlayEvent(el: NNElement, event: String): Boolean = when (event) {
        "opened" -> openedOverlays.add(el)
        "closed" -> { openedOverlays.remove(el); true }
        else -> true
    }
    /** `native-tabbar` on a window from 600 dp: a navigation rail instead of the app's tab bar (NNTabRail). */
    val rail = NNTabRail(this)
    /** The toast shims' `nn-toaster` (NNToasts; main: app/NNToastLayer). */
    val toasts = NNToasts(this)
    /** Animations and transitions of layout properties (height, width, padding…), laid out per frame. */
    val layoutAnimations = NNLayoutAnimations(this)
    // No tracker, timer or per-element state until the first CSS end listener.
    internal var animationEnds: NNAnimationEnds? = null
    private fun endListeners(el: NNElement?, mask: Int) {
        if (animationEnds == null && mask != 0) animationEnds = NNAnimationEnds(this)
        animationEnds?.listen(el, mask)
    }

    /** Motion's layout animations: made by the first element with `$layout` (none: nothing runs). */
    var layoutProjection: NNLayoutProjection? = null
        private set
    val projection: NNLayoutProjection get() = layoutProjection ?: NNLayoutProjection(this).also { layoutProjection = it }
    /** The status bar's height, CSS px: the page's document starts this far below the screen's top. */
    var insetTop = 0f
    /** The window's width between the system bars (CSS px), before a navigation rail takes its part: the size class
     *  sheets decide on (0: the viewport's). */
    var windowWidth = 0.0
    /** Boxes whose mount state changed since the last transaction (NNBox.mark). */
    internal val pendingMount = LinkedHashSet<NNBox>()
    /** Boxes no longer in the tree: their Yoga nodes are freed after the transaction drops their views. */
    private val released = ArrayList<NNBox>()

    // Virtual lists (NNVirtualList; the twin of ios/Runtime/DOM/Virtual/NNDocument+Virtual.swift).
    /** Lists synced by the last flush. */
    internal var virtualLists: List<NNVirtualList> = emptyList()
        private set
    private var collectingLists = ArrayList<NNVirtualList>()
    /** The part of the document on screen (CSS px, document coordinates), as main last reported it; NaN until then. */
    private var visibleTop = Double.NaN
    private var visibleBottom = Double.NaN
    /** Last scroll direction: 1 down, -1 up (the window extends further that way). */
    private var scrollDirection = 1
    /** Rows are being built, freed or scrolled into place: those changes are part of the running update. */
    private var updatingLists = false
    private var fillScheduled = false
    /** Anchoring corrections not sent to main yet (CSS px; the next transaction scrolls the page by them). */
    private var pendingScroll = 0.0
    /** Transactions that carried an anchoring scroll so far (NNMountTransaction.scrollSeq, `setVisibleRect`). */
    private var scrollSeq = 0
    /** Scroll offsets of overflow boxes (CSS px), reported by main: lists inside them build what is scrolled into view. */
    private val scrollOffsets = IdentityHashMap<NNBox, Float>()
    /** Horizontal ones (overflow-x boxes), for element geometry in islands (forms/NNFormsBridge). */
    private val scrollOffsetsX = IdentityHashMap<NNBox, Float>()
    /** Overflow boxes' last vertical scroll direction (1 down, −1 up). */
    private val scrollDirections = IdentityHashMap<NNBox, Int>()
    /** Predicted landing positions in CSS px. The null key is the page. */
    private class Fling(val destination: Double)
    private val scrollFlings = IdentityHashMap<NNBox?, Fling>()
    private var lastRootBox: NNBox? = null

    /** A payload this document shows (NNScreen.render): the route-scoped sheets it links apply to its tree from now on
     *  ([NNStyleTable.loadSheets]; a whole route's payload, as Android renders every one); when the set changed, the
     *  documents showing it restyle in place, as a browser restyles the page when a navigation inserted a stylesheet.
     *  Another root layout's payload starts a new set: the screens below keep theirs. Nothing for tables without them.
     *  nn-core. */
    fun loadSheets(payload: dev.nextnative.model.NNRoutePayload) {
        sheetLinks = payload.resources.css to payload.resources.scripts // (a whole route's payload: all of its links)
        if (!styles.hasScopedSheets) return
        val own = styleSheets
        if (own != null) styles.sheets = own
        val changed = styles.loadSheets(payload.resources.css, wholeTree = true, scripts = payload.resources.scripts)
        val set = styles.sheets
        styleSheets = set
        if (!changed) return
        live.removeAll { it.get() == null }
        for (ref in live) {
            val document = ref.get() ?: continue
            if (document.styles !== styles || document.styleSheets !== set) continue
            document.setNeedsFlush() // (each element matches the set's new sheets as the style pass reaches it: rulesStamp)
        }
    }

    /** The route-scoped sheets this document's tree is styled with (null until a payload loaded them). */
    private var styleSheets: NNSheetSet? = null

    /** The stylesheets and scripts the payload shown last linked (`loadSheets`, also for a table without route-scoped
     *  sheets): another style table (dev's next one: a CSS edit, or a second root layout's sheets now scoped) builds the
     *  document's set again from them in `setStyles`, rather than dropping it. iOS: NNDocument.sheetLinks. */
    private var sheetLinks: Pair<List<String>, List<String>> = emptyList<String>() to emptyList()

    /** The document is the top screen's again (going back, NNNavigator): its sheets are the shown ones, which the next
     *  page pushed from it starts from. nn-core. */
    fun sheetsShown() { val own = styleSheets ?: return; styles.sheets = own }

    /** What a parked segment records of the document's sheets (NNScreen.ParkedSegment.sheets): the set and the links it
     *  was built from. iOS: NNDocument.ShownSheets (NNPage.sheets). */
    class ShownSheets(val set: NNSheetSet?, val links: Pair<List<String>, List<String>>)
    val shownSheets get() = ShownSheets(styleSheets, sheetLinks)

    /** A parked segment shown again (NNScreen.restoreSegment: back over another root layout's page swapped in at the same
     *  depth): the sheets it was shown with apply again, and the tree restyles. A set of another table (dev: a new style
     *  table came meanwhile) is built again from its links in this one. iOS: NNDocument.showSheets. nn-core. */
    fun showSheets(shown: ShownSheets) {
        var set = shown.set
        while (set != null && set.owner !== styles) set = set.successor ?: break
        if (set != null && set.owner === styles) {
            if (set === styleSheets) return // (the document's own set: its links since then stay)
            sheetLinks = shown.links
            styleSheets = set
            styles.sheets = set
        } else {
            if (!styles.hasScopedSheets || (shown.links == sheetLinks && styleSheets?.owner === styles)) return
            // A page that linked nothing (dev: its set was of another table, or it had none): its set again, empty, only
            // over another root layout's sheets; on its own root layout the document keeps what it inserted since (iOS's twin).
            if (shown.links.first.isEmpty() && styleSheets?.let { styles.holdsRootSheets(it) } != true) return
            sheetLinks = shown.links
            relink()
        }
        // Another set's rules are matched again as the style pass reaches each element (resolveStylesIn: `rulesStamp`):
        // the parked tree shown again keeps the rules of this set, which it was shown with, and restyles only what
        // differs (Edge's back swipe from /login to the landing restyled the whole landing, edge-logged-in-2 item 9)
        setNeedsFlush()
    }

    /** The document's set in this table, from its links (a new table: setStyles, showSheets). */
    private fun relink() {
        styles.sheets = NNSheetSet()
        styles.loadSheets(sheetLinks.first, wholeTree = true, scripts = sheetLinks.second)
        styleSheets = styles.sheets
    }

    /** Swaps in a new style table and fonts (dev: a CSS edit) and restyles the tree in place. */
    fun setStyles(styles: NNStyleTable, fonts: NNFonts) {
        this.styles = styles
        rootRem = styles.rem // the new table's until <html> computes again
        val old = styleSheets
        styleSheets = null // another table's: the same links in this one (Edge's /login kept its (landing) root sheets)
        if (styles.hasScopedSheets && sheetLinks.first.isNotEmpty()) { relink(); old?.successor = styleSheets }
        for (name in NNElement.rootVars.keys + NNElement.bodyVars.keys) styles.scriptVar(name) // what islands set on <html>
        this.fonts = fonts
        styles.fontUnits = { f, size, weight, italic, adjust -> fonts.units(f, size, weight, italic, adjust) }
        env = env // the scheme may come from <html>'s class now (or no longer)
        for (el in elements.values) {
            if (el.isText) continue
            el.rules = null
            updateInlineStyle(el)
            el.styleDirty = true
            el.box?.textDirty = true // laid-out text holds the old fonts
        }
        setNeedsFlush()
    }

    /** The display's density changed while the app runs (NNFonts.display: Display size in Settings, a display of another
     *  density; NNScreen.densityChanged): what is measured or emitted in device pixels is again, every box (text laid out
     *  in device px, Yoga's measured leaves, frames, paints, vectors, markers), and the screen's views take the new density
     *  with that transaction (NNMounter.apply). The tree, its state and its scroll offsets (CSS px) stay. The Swift twin
     *  has none: an iPhone's display scale does not change while an app runs. nn-core. */
    fun densityChanged() {
        NNGridCpp.clearCache() // its item measurements
        val seen = IdentityHashMap<NNBox, Boolean>()
        fun visit(b: NNBox) {
            if (b.isReleased || seen.put(b, true) != null) return
            b.textDirty = true
            NNYogaNative.markDirty(b.yoga) // measured leaves only (a no-op on others)
            b.mark(NNBox.MOUNT_PAINT or NNBox.MOUNT_FRAME or NNBox.MOUNT_GEOMETRY or NNBox.MOUNT_CONTENT or NNBox.MOUNT_MARKER)
            for (c in b.items) visit(c)
            for (c in b.rowBoxes) visit(c)
            for (c in b.guests) visit(c)
        }
        root?.box?.let { visit(it) }
        visit(positioning.fixedRoot)
        visit(positioning.topRoot)
        for (el in elements.values) el.box?.let { visit(it) }
        setNeedsFlush()
    }

    // MARK: ids and creation

    fun element(id: Int): NNElement? = elements[id]

    /** Next native-owned id (negative; JS owns the positive range). */
    fun allocateNativeId(): Int = nextNativeId.decrementAndGet()

    /** Set while an island's first commit replaces the launch's kept render (js/NNLaunchSnapshot): the elements created
     *  meanwhile start their CSS animations at this time (System.nanoTime); -1 otherwise. */
    var animationClock = -1L

    /** Elements with `data-nn-primitive="tab-bar"` (NNTabRail): O(1) skip when the document has no tab bar. */
    internal val tabBars = HashSet<NNElement>()

    fun createElement(tag: String, props: Map<String, NNValue> = emptyMap(), id: Int? = null): NNElement {
        val el = NNElement(id ?: allocateNativeId(), tag, props, null)
        if (animationClock >= 0) el.animationStart = animationClock
        updateInlineStyle(el)
        elements[el.id] = el
        props["\$events"]?.let { endListeners(el, NNAnimationEnds.mask(it)) }
        if (props["data-nn-primitive"]?.string == "tab-bar") tabBars.add(el)
        NNForms.statesMayChange(el, this) // a form control's :placeholder-shown, :valid… (forms/NNFormStates)
        if (tag == "form" || tag == "fieldset") NNForms.groupsMayChange(el, this) // its :valid (forms/NNFormStates)
        if (tag == "nn-toaster") toasts.created(el)
        if (tag == "nn-overlay" && NNFocus.isOpenOverlay(el)) NNFocus.overlayOpenChanged(el, this) // mounted open: NNFocus
        if (tag == "nn-web") { // a web island (its view makes the WebView after the frame that shows it: NNWebIslandView)
            el.web = dev.nextnative.web.NNWebIsland(el, this)
            webIslands++
        }
        if (tag == "details" && !isClosedDetails(el)) queueToggle(el, true) // created open: closed->open, as Chrome
        if (tag == "video" || tag == "audio") el.media = dev.nextnative.render.NNMedia(el, this)
        props["\$layout"]?.let { projection.update(el, it) } // a motion component with layout props (NNLayoutProjection)
        if (props["\$drag"] != null || props["\$mv"] != null) el.box?.mark(NNBox.MOUNT_DRAG) // Motion's drag (NNDrag)
        return el
    }

    fun createText(text: String, id: Int? = null): NNElement {
        val el = NNElement(id ?: allocateNativeId(), NNElement.TEXT_TAG, emptyMap(), text)
        elements[el.id] = el
        return el
    }

    /** Marks an element as a placeholder for a client component (set by the renderer). */
    fun setIsland(island: NNIslandRef?, el: NNElement) { el.island = island }
    internal fun setSuspense(suspense: NNSuspense?, el: NNElement) { el.suspense = suspense }
    fun setClientLink(on: Boolean, el: NNElement) { el.isClientLink = on }

    /** The next/link links and next/form forms (an island's carry `$nnLink`) in document order with the box that places
     *  each (theirs, else the nearest ancestor's through inline / contents elements: inline links; null: a link in a row
     *  a virtual list has not built), not under display: none, for the link scan (NNScreen.collectLinks, after every
     *  applied transaction). A virtual list is walked through its built rows only: a client list's rows are all
     *  elements (10,000 rich rows: ~100,000). iOS: NNDocument.eachLink. */
    fun eachLink(body: (NNElement, NNBox?) -> Unit) {
        fun walk(el: NNElement, owner: NNBox?) {
            if (el.isText) return
            if (el.isHidden || el.style?.display == "none") return // (a hidden subtree keeps its views: its links are nowhere; iOS)
            val box = el.box?.takeIf { !it.isReleased }
                ?: owner?.takeIf { el.parent?.virtual == null && el.style?.display.let { it == "inline" || it == "contents" } }
            if ((el.tag == "a" || el.tag == "form") && (el.isClientLink || el.props["\$nnLink"]?.bool == true)) body(el, box)
            for (c in el.virtual?.builtRows ?: el.children) walk(c, box)
        }
        root?.let { walk(it, null) }
    }

    // MARK: mutations (ops 3–8)

    /** Whether <html> has the dark theme (NNStyleTable.darkRoot): what a theme shim set (NNElement.rootClasses /
     *  rootAttributes), else the page's own <html> class or attribute (a static `<html className="dark">`, launch-ui): a
     *  shim that set the theme replaces the page's, as next-themes rewrites documentElement's. */
    internal fun rootIsDark(theme: Pair<String, String>): Boolean {
        // the theme or the system (NNStyleTable.darkSystem), unless <html> has a light theme that beats it (lightRoot)
        if (styles.darkSystem && env.osDark && styles.lightRoot?.let(::rootHas) != true) return true
        return rootHas(theme)
    }

    /** Whether <html> has this theme class or attribute value, as a theme shim set it, else the page's own <html>. */
    private fun rootHas(theme: Pair<String, String>): Boolean {
        val shim = if (theme.first == "class") NNElement.rootClasses.isNotEmpty() else NNElement.rootAttributes[theme.first] != null
        if (shim) return NNElement.rootHas(theme)
        val html = pageHtml() ?: return false
        return if (theme.first == "class") NNStyleTable.classNames(html.props["className"]?.string ?: "").contains(theme.second)
            else html.props[theme.first]?.string == theme.second
    }

    /** The page's own <html>: the root, or the payload's <html> inside the html/body the renderer wraps a tree in when
     *  its top level is not that one element, below the route's segments (NNTreeRenderer): the nearest one, breadth first. */
    private fun pageHtml(): NNElement? {
        val root = root ?: return null
        if (root.tag == "html" && (root.props.containsKey("className") || root.props.size > 1)) return root
        var level = root.children.toList()
        for (depth in 1..6) { // html > body > the route's segments (nn-segment, nn-slot)
            level.firstOrNull { it.tag == "html" }?.let { return it }
            level = level.filter { it.tag == "body" || it.tag.startsWith("nn-") }.flatMap { it.children }
        }
        return root.takeIf { it.tag == "html" }
    }

    /** Sets the tree to render; a replaced root's subtree is freed (ids, boxes). */
    fun setRoot(el: NNElement?) {
        val old = root
        if (old !== el) pendingTab = null
        if (old != null && old !== el) forget(old)
        root = el
        el?.styleDirty = true
        if (styles.darkRoot != null) env = env // the scheme of the page's own <html> (rootIsDark)
        svgIds = null // another tree: references between svgs resolve in it
        setNeedsFlush()
    }

    /** The screen went away (popped): every element, box and Yoga node is freed now, without a transaction (its views
     *  are gone with the screen). nn-core. */
    fun dispose() {
        pendingTab = null
        invalidateMeasuredFrame()
        root?.let { forget(it) }
        root = null
        // and what the document still holds outside its tree (NNIslandScreen's parking element: parked island holders and
        // JS children; kept route segments): their boxes left NNYogaNative's registry only here, each keeping its views
        // and, through its links, a left page
        for (el in ArrayList(elements.values)) if (el.parent == null) forget(el)
        svgIds = null
        flushScheduled = false
        mountHeld = false
        pendingMount.clear()
        structuralChanged.clear()
        for (b in released) b.release()
        released.clear()
        virtualLists = emptyList()
        collectingLists = ArrayList()
        scrollOffsets.clear()
        boxAnchors.clear()
        scrollOffsetsX.clear()
        scrollDirections.clear()
        scrollFlings.clear()
        lastRootBox = null
        positioning.fixedRoot.release()
        positioning.topRoot.release()
        positioning.dispose()
        sheets.dispose()
        toasts.dispose()
        tabBars.clear()
        onTransaction = null
    }

    /** Frees a detached subtree that never joined the tree (what a patch left of a re-rendered tree). */
    fun discard(el: NNElement) {
        if (el.parent != null || el === root) return
        forget(el)
    }

    fun append(child: NNElement, parent: NNElement) = insert(child, parent, null)

    /** Inserts (or moves) `child` before `before` (null = at the end). */
    fun insert(child: NNElement, parent: NNElement, before: NNElement?) {
        val oldStyleParent = if (child.parent == null) null else child.styleParentElement
        autoDirectionMayChange(child.parent)
        val old = child.parent
        if (child.box != null) markNeedsSync(child)
        if (old != null && !inTree(parent)) movedOut.add(child) // (its boxes go at the next flush)
        if (old != null) { NNForms.groupsMayChange(old, this); NNForms.groupsMayChange(parent, this) } // a move
        else if (styles.usedStates.contains(NNElementState.isDefault)) NNForms.groupsMayChange(parent, this) // a submit button joins: the form's :default
        detach(child)
        val index = before?.let { b -> parent.children.indexOfFirst { it === b }.takeIf { it >= 0 } } ?: parent.children.size
        parent.children.add(index, child)
        child.parent = parent
        // children rules depend on the parent's classes; a move within the same parent keeps them
        if (child.styleParentElement !== oldStyleParent) child.rules = null
        markSubtreeDirty(child)
        if (child.parkedEnv != null) {
            child.parkedEnv = null
            parked.remove(child)
            topLayer.restoreDialogs(child)
        }
        autoDirectionMayChange(parent)
        structureChanged(parent, child)
        // a move from another parent: the old siblings' structural pseudos (the old list's new last <li>) and :has()
        // of the old ancestors, as for a removal
        if (old != null && old !== parent) structureChanged(old, child)
        contentChanged(parent)
    }

    /** Subtrees `insert` moved into a detached parent (NNIslandScreen's parking element: a rescued slot holder, from the
     *  tree or from a route segment kept for going back and freed since; parked JS children, portal content). Those
     *  still out of the tree at the next flush drop their boxes (shown
     *  again, they get new ones): kept, each box's view stayed a child of the view it had in the tree, and an Android
     *  view keeps its parent (mParent), so a parked holder kept the page it had been on, released, with all its views:
     *  Shop views 438 -> ~4,800 in 104 navigations (iOS: a superview is not retained).
     *  Route segments and suspense fallbacks kept for going back leave by `detachElement` and keep theirs. */
    private val movedOut = ArrayList<NNElement>()

    private fun inTree(el: NNElement): Boolean {
        var e = el
        while (true) e = e.parent ?: return e === root
    }

    private fun dropMovedOut() {
        fun drop(e: NNElement) {
            if (e.virtual != null) return // (a list's pooled rows: NNVirtualList's own)
            dropBox(e)
            e.pseudoBefore?.let { dropBox(it) }
            e.pseudoAfter?.let { dropBox(it) }
            e.detailsContent?.let { dropBox(it) }
            for (c in e.children) drop(c)
        }
        for (el in movedOut) if (el.parent != null && !inTree(el)) drop(el)
        movedOut.clear()
    }

    /** Puts `child`, a segment [detachElement] took out (NNScreen.restoreSegment), back before `before` (null: at the
     *  end): it restyles, not its whole subtree as [insert] has it: its elements keep their styles, matched again where
     *  the sheets they were matched against or the style they inherited differ (resolveStylesIn: rulesStamp,
     *  styledParent; Edge's back swipe from /login restyled the whole landing, edge-logged-in-2 item 9). iOS: reattach. */
    fun reattach(child: NNElement, parent: NNElement, before: NNElement?) {
        val old = child.parent
        NNForms.groupsMayChange(old, this)
        if (old != null && old !== parent) structureChanged(old, child) // (as insert's move)
        detach(child)
        val index = before?.let { b -> parent.children.indexOfFirst { it === b }.takeIf { it >= 0 } } ?: parent.children.size
        parent.children.add(index, child)
        child.parent = parent
        child.rules = null // (matched again: entries its parent's classes give their children)
        child.styleDirty = true
        child.parkedEnv?.let { then -> // (an environment change while it was parked did not mark it: invalidate)
            child.parkedEnv = null
            parked.remove(child)
            if (then != env) invalidateSubtree(child, then)
            topLayer.restoreDialogs(child)
        }
        NNForms.groupsMayChange(parent, this)
        autoDirectionMayChange(parent)
        structureChanged(parent, child)
        contentChanged(parent)
    }

    /** Takes `child` out of the tree without freeing it (its ids and islands stay): [reattach] puts it back, `remove`
     *  frees it. iOS: detachElement. */
    fun detachElement(child: NNElement) {
        val parent = child.parent ?: return
        invalidateMeasuredFrame()
        detach(child)
        child.parkedEnv = env.copy() // (a data class with vars: what it is now)
        parked.add(child)
        NNForms.groupsMayChange(parent, this)
        autoDirectionMayChange(parent)
        structureChanged(parent, child)
    }

    /** Removes `child` and frees the ids of its whole subtree. */
    fun remove(child: NNElement) {
        val parent = child.parent
        layoutProjection?.let { if (!it.isEmpty) it.removed(child) } // measured where it was (a shared element's last box)
        detach(child)
        child.parkedEnv = null
        parked.remove(child)
        NNForms.groupsMayChange(parent, this) // a field left: its form may turn :valid (forms/NNFormStates)
        autoDirectionMayChange(parent)
        forget(child)
        if (parent != null) { structureChanged(parent, child); contentChanged(parent) }
    }

    private fun takesOverlayTouches(part: String?): Boolean = part == "backdrop" || part == "viewport"

    /** React echoing a controlled text control's own live value back via setProps([value]) needs no restyle, no Yoga
     *  layout, and no MOUNT_CONTROL transaction unless CSS reads the value via a selector or attr(), or a form pseudo-class flips.
     *  Returns true when applied cleanly with no flush needed. */
    internal fun applyControlledTextValueEcho(el: NNElement, changes: Map<String, NNValue?>): Boolean {
        if (changes.size != 1) return false
        val value = changes["value"] ?: return false
        val control = el.control?.takeIf { it.isText } ?: return false
        val sanitized = control.sanitizedText(value) ?: return false
        if (sanitized != control.value) return false
        if (el.declarationReadsValue || "value" in styles.usedAttributes || "value" in styles.hasProps) return false
        if (el.id < 0 && el.renderedProps == null) el.renderedProps = el.props
        val props = LinkedHashMap(el.props)
        props["value"] = value
        el.props = props
        control.noteSyncedProps()
        val wasScheduled = flushScheduled
        NNForms.statesMayChange(el, this, now = true)
        return !el.styleDirty && (wasScheduled || !flushScheduled)
    }

    // Keep dirty bits for the ordinary walk if any other work arrives. Repeated
    // writes to one element share one cascade at the end of the batch.
    private val attributeHosts = setOf("div", "section", "header", "main", "article", "aside", "nav", "footer", "p", "span", "strong", "small")
    private var attributeTargets: LinkedHashMap<NNElement, Boolean>? = null

    /** Pruning a parked route needs the same selector updates as closing it on screen,
     * without scheduling another flush. Local descendant selectors use the subtree walk. */
    internal fun markTopLayerDirty(el: NNElement, attribute: String) {
        el.rules = null
        markSubtreeDirty(el)
        styles.invalidation.related[attribute]?.let { markRelatedDirty(el, it) }
    }

    private fun invalidateRelated(el: NNElement, routes: Routes) {
        markRelatedDirty(el, routes)
        setNeedsFlush()
    }

    /** Follow the selector tree through transparent wrappers. Only candidates in
     * active sheets are dirty. The ordinary parent-first cascade propagates
     * inheritance, including custom properties. */
    private fun markRelatedDirty(el: NNElement, routes: Routes) {
        for ((path, entries) in routes) {
            var nodes = setOf(el)
            for (step in path) {
                val next = HashSet<NNElement>()
                fun descend(node: NNElement) {
                    for (child in node.styleChildElements) if (next.add(child)) descend(child)
                }
                for (node in nodes) {
                    when (step) {
                        Step.DESCENDANTS -> descend(node)
                        Step.CHILDREN -> next.addAll(node.styleChildElements)
                        Step.PARENT -> node.styleParentElement?.let { next.add(it) }
                        Step.ANCESTORS -> {
                            var p = node.styleParentElement
                            while (p != null) { next.add(p); p = p.styleParentElement }
                        }
                        else -> {
                            val siblings = node.styleParentElement?.styleChildElements ?: continue
                            val i = siblings.indexOf(node)
                            if (i < 0) continue
                            when (step) {
                                Step.PEERS -> next.addAll(siblings)
                                Step.NEXT -> if (i + 1 < siblings.size) next.add(siblings[i + 1])
                                Step.PREVIOUS -> if (i > 0) next.add(siblings[i - 1])
                                Step.FOLLOWING -> next.addAll(siblings.subList(i + 1, siblings.size))
                                Step.PRECEDING -> next.addAll(siblings.subList(0, i))
                                else -> Unit
                            }
                        }
                    }
                }
                nodes = next
                if (nodes.isEmpty()) break
            }
            for (node in nodes) if (!node.styleDirty && node.rules?.entries?.any { it in entries } == true) node.styleDirty = true
        }
    }

    // Keep style selectors, native overrides and the cascade's non-paint
    // inputs on the normal path. attributePaint validates the computed diff.
    private fun inlinePaint(el: NNElement, changes: Map<String, NNValue?>): Boolean {
        if (changes.size != 1 || "style" !in changes || "style" in styles.usedAttributes ||
            "style" in styles.hasProps || el.box == null || el.children.any { !it.isText }) return false
        val before = el.props["style"]?.obj.orEmpty()
        val after = changes["style"]?.obj.orEmpty()
        val paint = listOf("color", "backgroundColor", "opacity")
        return "\$keyframes" !in before && "\$keyframes" !in after &&
            before.all { (k, v) -> k in paint || after[k] == v } &&
            after.all { (k, v) -> k in paint || before[k] == v }
    }

    // Only the drawing reads these coordinates. A named shape or group can
    // also feed another SVG or an HTML filter. Keep those, definitions, and
    // selectors that read the attribute on the normal invalidation path.
    private var geometryDrawings: HashSet<NNElement>? = null

    private fun updateGeometry(el: NNElement, changes: Map<String, NNValue?>): Boolean {
        if (changes.size != 1) return false
        val key = when (el.tag) { "path" -> "d"; "polyline" -> "points"; else -> return false }
        if (key !in changes || key in styles.usedAttributes || key in styles.hasProps ||
            el.props["id"] != null) return false
        var svg = el.parent ?: return false
        while (svg.tag == "g" && svg.props["id"] == null) svg = svg.parent ?: return false
        if (svg.tag != "svg" || svg.props["id"] != null) return false
        // An unbuilt element row has no drawing to invalidate. Its first sync
        // consumes the latest props. Keep referenced SVGs and selectors on
        // the general path, including an inline SVG with no box of its own.
        val unbuilt = svg.box == null && !svgRefsActive && svg.closest {
            it.box == null && it.listParent?.virtual?.hasServerRows == false
        } != null
        if (!unbuilt && (el.style == null || svg.box?.svgSignature == null)) return false
        if (el.id < 0 && el.renderedProps == null) el.renderedProps = el.props
        val props = LinkedHashMap(el.props)
        val value = changes[key]
        if (value == null) props.remove(key) else props[key] = value
        el.props = props
        mutations++
        if (unbuilt) return true
        markNeedsSync(svg)
        if (attributeTargets != null || canSkipEmptyCommit()) {
            if (attributeTargets == null) attributeTargets = LinkedHashMap()
            (geometryDrawings ?: HashSet<NNElement>().also { geometryDrawings = it }).add(svg)
            scheduleFlush()
        } else setNeedsFlush()
        return true
    }

    private fun queueAttributes(el: NNElement, changes: Map<String, NNValue?>): Boolean {
        val inline = inlinePaint(el, changes)
        if (changes.isEmpty() || !inline && changes.keys.any { it != "className" && !it.startsWith("data-") } ||
            (attributeTargets == null && !canSkipEmptyCommit()) || el.style == null || el.parent == null ||
            (el.tag !in attributeHosts && !(el.tag == "svg" && el.box?.kind == NNBox.Kind.HOSTED && "className" !in changes)) ||
            el.virtual != null || el.platformLook != null || el.control != null || !(el.rules?.generates?.isEmpty ?: (attributeTargets?.containsKey(el) == true)) ||
            el.props["data-nn-primitive"] != null || changes.keys.any { it.startsWith("data-nn-") || it.startsWith("data-native-") ||
                it in listOf("data-state", "data-slot", "data-side", "data-disabled", "data-checked", "data-unchecked", "data-variant") }) return false
        val index = styles.invalidation
        val keys = changes.keys.toMutableSet()
        val classes = "className" in keys
        // Classes used only in selector tests have empty buckets. Their host keeps its candidate rules.
        var rematch = false
        if (classes) {
            val next = NNStyleTable.classNames(changes["className"]?.string ?: "")
            rematch = el.classList.filterNot(styles::isEmptyClass) != next.filterNot(styles::isEmptyClass)
            for (name in (el.classList - next.toSet()) + (next - el.classList.toSet())) keys.add(".$name")
        }
        val theme = styles.darkRoot
        if (theme != null && (if (theme.first == "class") ".${theme.second}" else theme.first) in keys) return false
        if (keys.any { it in index.broad }) return false
        val own = keys.flatMapTo(HashSet()) { index.own[it].orEmpty() }
        val below = keys.flatMapTo(HashSet()) { index.below[it].orEmpty() }
        val tests = ArrayList<Triple<NNElement, NNStyleEntry, Boolean>>()
        fun collect(e: NNElement, ids: Set<NNStyleEntry>) {
            val rules = e.rules ?: return
            for (entry in rules.entries) if (entry in ids && entry.selector != null) tests.add(Triple(e, entry, entry.selector.matches(e)))
        }
        fun walk(e: NNElement) {
            for (c in e.children) if (!c.isText) { collect(c, below); walk(c) }
        }
        if (!rematch && own.isNotEmpty()) collect(el, own)
        if (below.isNotEmpty()) walk(el)
        if (el.id < 0 && el.renderedProps == null) el.renderedProps = el.props
        val props = LinkedHashMap(el.props)
        for ((key, value) in changes) if (value == null) props.remove(key) else props[key] = value
        el.props = props
        val targets = attributeTargets ?: LinkedHashMap<NNElement, Boolean>().also { attributeTargets = it }
        fun dirty(e: NNElement, playOnly: Boolean) {
            targets[e] = playOnly && targets[e] != false
            e.styleDirty = true
        }
        if (inline) { updateInlineStyle(el); dirty(el, false) }
        if (rematch) { el.rules = null; dirty(el, false) }
        for ((e, entry, was) in tests) if (entry.selector?.matches(e) != was) {
            dirty(e, entry.condition.pseudo.isEmpty && entry.vars.isEmpty() && entry.native.isEmpty() &&
                entry.decls.all { it.prop == NNProp.animationPlayState })
        }
        mutations++
        scheduleFlush()
        return true
    }

    /** Resolve a universal pause rule even on unanimated descendants. Inline overrides
     * and CSS-wide values use the full cascade. */
    private fun playStyle(el: NNElement, rules: NNRuleSet, old: NNComputedStyle): NNComputedStyle? {
        val prop = NNProp.animationPlayState
        if (el.inlineDecls.any { it.prop == prop } || el.nativeDecls.any { it.prop == prop }) return null
        var value = NNProp.initial[prop.ordinal]
        var important = false
        for (e in rules.entries) if (e.condition.pseudo.isEmpty) {
            val decl = e.decls.lastOrNull { it.prop == prop } ?: continue
            if (!e.condition.matches(env, el.styleState, el.parent?.childContainers) || e.selector?.matches(el) == false) continue
            value = decl.value
            important = e.isImportant(styles.importantEntries)
        }
        val list = value.list ?: return null
        if (list.any { it.keyword != "paused" && it.keyword != "running" }) return null
        if (old[prop] == value && (prop in old.important) == important) return old
        return old.copy().also {
            it[prop] = value
            it.important = if (important) old.important + prop else old.important - prop
        }
    }

    private val localPaint = listOf(NNProp.opacity, NNProp.transform, NNProp.translate, NNProp.rotate, NNProp.scale,
        NNProp.filter, NNProp.colorFilter, NNProp.color, NNProp.backgroundColor) + NNComputedStyle.currentColorKeywordProps

    private class AttributePaint(val el: NNElement, val rules: NNRuleSet, val style: NNComputedStyle,
                                 val reads: Set<String>?, val playOnly: Boolean)

    private fun attributePaint(el: NNElement, playOnly: Boolean): AttributePaint? {
        val old = el.style ?: return null
        if (el.rulesStamp != styles.sheets.stamp) return null
        val parent = el.styledParent ?: return null
        // A class rematch can introduce inherit after the parent's dependency check.
        // Walk parent first if its paint is pending or changed since this child was styled.
        if (el.rules == null || inheritsPaint(el)) {
            val source = el.styleParentElement ?: return null
            if (source.styleDirty || source.cascadeStyle != parent) return null
        }
        val rules = el.rules ?: styles.rules(el.tag, el.className, el.styleParentElement?.className ?: "", el.ancestorClasses)
        val theme = styles.darkRoot
        if (theme != null && !env.dark && el.closest { node ->
            if (theme.first == "class") node.hasClass(theme.second) else node.styleAttribute(theme.first) == theme.second
        } != null) return null // scoped theme: use the walk's environment
        if (playOnly) {
            var reads = el.varReads
            val s = playStyle(el, rules, old) ?: run {
                // Removing a pause rule may expose an animation shorthand with var().
                // Keep the sampled style and clock, resolving just its list from the cascade.
                if (el.nativeDecls.isNotEmpty() || el.nativeVars.isNotEmpty() || el.autoRatioCascade != null) return null
                val base = NNStyleResolver.compute(rules, inline = el.inlineDecls, presentation = svgPresentation(el),
                    inlineNative = el.inlineNative, inlineVars = el.inlineVars, table = styles, env = env, state = el.styleState,
                    node = el, parent = parent, layoutParentDisplay = parent.display, containers = el.parent?.childContainers)
                styleComputes++
                reads = null // a newly exposed variable must invalidate the element
                val prop = NNProp.animationPlayState
                old.copy().also {
                    it[prop] = base[prop]
                    it.important = if (prop in base.important) old.important + prop else old.important - prop
                }
            }
            if (s == old) return AttributePaint(el, rules, old, reads, true)
            // Generated content inherits from this host but lives outside el.children.
            if (!rules.generates.isEmpty && rules.entries.any {
                    !it.condition.pseudo.isEmpty && it.decls.any(::inheritsPlay)
                }) return null
            if (el.children.any { child -> !child.isText && (child.inlineDecls.any(::inheritsPlay) ||
                    child.rules?.entries?.any { it.decls.any(::inheritsPlay) } == true) }) return null
            for (name in s[NNProp.animationName].list.orEmpty()) {
                val key = name.keyword ?: continue
                if (key != "none" && styles.keyframes[key]?.any { frame ->
                    frame.decls.any { it.prop in NNLayoutAnimations.props }
                } == true) return null
            }
            return AttributePaint(el, rules, s, reads, true)
        }
        val box = el.box ?: return null
        if (box.placement == null || (box.kind != NNBox.Kind.CONTAINER && box.kind != NNBox.Kind.TEXT) ||
            el.tag == "details" || el.props["\$nnPart"] != null || el.isHidden || box.blendsInside ||
            !rules.generates.isEmpty || rules.positionAncestors.isNotEmpty() || rules.dependency.contains(NNStyleDependency.container) ||
            el.nativeDecls.isNotEmpty() || el.nativeVars.isNotEmpty() || el.autoRatioCascade != null || old.listItem ||
            el.displayHold != null || layoutAnimations.animates(el) || el.platformLook != null || el.parent?.style?.display == "contents") return null
        NNVarChain.reads = HashSet()
        NNVarChain.readsAll = false
        val s = NNStyleResolver.compute(rules, inline = el.inlineDecls, presentation = svgPresentation(el),
            inlineNative = el.inlineNative, inlineVars = el.inlineVars, table = styles, env = env, state = el.styleState,
            node = el, parent = parent, layoutParentDisplay = parent.display, containers = el.parent?.childContainers)
        val reads = if (NNVarChain.readsAll) null else NNVarChain.reads
        NNVarChain.reads = null
        val check = s.copy()
        for (p in localPaint) check[p] = old[p]
        check.declaresFirstLine = old.declaresFirstLine
        check.currentColorKeywords = old.currentColorKeywords
        if (check != old) return null
        // The local pass rebuilds only the target's own text. Bare flex text
        // inherits its paint in an anonymous item built by the full pass.
        if (box.kind == NNBox.Kind.CONTAINER &&
            (old[NNProp.color] != s[NNProp.color] || old[NNProp.colorFilter] != s[NNProp.colorFilter]) &&
            box.items.any { it.isAnonymous && it.kind == NNBox.Kind.TEXT }) return null
        if (el.children.any { !it.isText } && (old[NNProp.color] != s[NNProp.color] || old[NNProp.filter] != s[NNProp.filter] ||
            NNStacking.transformsBlock(old) != NNStacking.transformsBlock(s) || el.styleChildElements.any(::inheritsPaint))) return null
        return AttributePaint(el, rules, s, reads, false)
    }

    private fun inheritsPlay(d: NNDecl) = d.prop == NNProp.animationPlayState &&
        (d.value.keyword == "inherit" || (d.value as? NNStyleValue.Template)?.let { NNCSSText.shorthandParts(it.text)?.first != "animation" } == true)

    private fun inheritsPaint(el: NNElement): Boolean {
        fun reads(d: NNDecl) = (d.prop in localPaint || d.prop == NNProp.animationPlayState) &&
            (d.value is NNStyleValue.Template || d.value.keyword == "inherit")
        return el.inlineDecls.any(::reads) || el.rules?.entries?.any { it.decls.any(::reads) } == true
    }

    /** Validate the entire batch before touching animation clocks or boxes. */
    private fun flushAttributes(): Boolean {
        val targets = attributeTargets ?: return false
        attributeTargets = null
        if (flushDepth != 0 || movedOut.isNotEmpty() || positionChanged.isNotEmpty() || layoutProjection?.isEmpty == false ||
            topLayer.entries.isNotEmpty() || !anchors.isEmpty) return false
        val saved = styles.sheets
        styleSheets?.let { styles.sheets = it }
        if (styles.remRuntime) styles.rem = rootRem
        try {
            val paints = targets.map { (el, play) ->
                attributePaint(el, play) ?: return false
            }
            flushScheduled = false
            commitPending = false
            flushes++
            flushDepth++
            try {
                restyled.clear()
                val svg = geometryDrawings ?: HashSet<NNElement>()
                geometryDrawings = null
                val now = NNLayoutAnimations.now()
                var painted = false
                for (change in paints) {
                    val el = change.el
                    val old = el.style ?: continue
                    el.rules = change.rules
                    el.styleDirty = false
                    el.varReads = change.reads
                    if (!change.playOnly) styleComputes++
                    val dep = change.rules.dependency
                    if (dep.contains(NNStyleDependency.siblings) || dep.contains(NNStyleDependency.relatives)) el.styleParentElement?.hasStructuralChildren = true
                    var s = change.style
                    if (s == old) continue
                    if (change.playOnly) el.autoRatioCascade?.let { (base, layout) ->
                        el.autoRatioCascade = base.copy().also {
                            it[NNProp.animationPlayState] = s[NNProp.animationPlayState]
                            it.important = s.important
                        } to layout
                    }
                    if (change.playOnly && s[NNProp.animationName].list.orEmpty().none { it.keyword != "none" }) {
                        el.style = s
                        continue
                    }
                    if (change.playOnly) layoutAnimations.state(el)?.let { state ->
                        for (p in state.paint.keys) state.base[p]?.let { s[p] = it }
                    }
                    layoutAnimations.restyle(el, old, s, styles, now)
                    s = layoutAnimations.paintStyle(el, s, el.styledParent, env)
                    el.style = s
                    restyled[el] = true
                    val box = el.box
                    if (NNSVGAnimation.isContent(el.tag, el.parent?.tag)) {
                        el.closest { it.tag == "svg" && !NNSVGAnimation.isContent(it.tag, it.parent?.tag) }?.let { svg.add(it) }
                    } else if (box?.placement != null) {
                        animatedStacking(box, s)
                        box.applyPaint(s)
                        stacking.note(box, s, box.placement?.flexOrGridItem == true)
                        syncSVGRefs(el, box, s)
                        if (box.kind == NNBox.Kind.TEXT && (old[NNProp.color] != s[NNProp.color] || old[NNProp.colorFilter] != s[NNProp.colorFilter])) {
                            box.textDirty = true
                            syncText(el, box, s)
                            box.layoutText()
                        }
                        painted = true
                    }
                }
                if (painted) stacking.update(density, positioning.raised)
                repaintSVG(svg)
                layoutObserver?.invoke(false)
                return true
            } finally { flushDepth-- }
        } finally { styles.sheets = saved }
    }

    /** `null` values remove props. */
    fun setProps(el: NNElement, changes: Map<String, NNValue?>) {
        if (applyControlledTextValueEcho(el, changes)) return
        if (updateGeometry(el, changes) || queueAttributes(el, changes)) return
        // A policy change can leave both the CSS and the number of rows unchanged.
        if ("data-native-virtual-list" in changes) el.listCheckedCount = -1
        val wasOpen = if (changes.containsKey("open") && (el.tag == "details" || el.tag == "dialog")) el.styleAttribute("open") != null else null
        val overlayWasOpen = if (el.tag == "nn-overlay" && changes.containsKey("open")) NNFocus.isOpenOverlay(el) else null
        if (el.id < 0 && el.renderedProps == null) el.renderedProps = el.props // (the server's, for a re-render: NNTreePatch)
        // a relation class removed: what `.dark .x` / `group-hover:` matched below or after it restyles too
        val previousClasses = if ("className" in changes) el.classList else null
        val hadRelation = changes.containsKey("className") && styles.relationClasses.isNotEmpty() && el.classList.any { styles.relationClasses.contains(it) }
        val readsOthers = { el.classList.any { styles.relationHasOthersClasses.contains(it) } } // (hasReadersChanged)
        val hadOthersClass = changes.containsKey("className") && readsOthers()
        val props = LinkedHashMap(el.props)
        for ((k, v) in changes) if (v == null) props.remove(k) else props[k] = v
        // A reused box can become or cease to be a backdrop without changing its CSS.
        // NNMount applies clickability only when a paint record is present.
        if (changes.containsKey("\$nnPart") &&
            takesOverlayTouches(el.props["\$nnPart"]?.string) != takesOverlayTouches(props["\$nnPart"]?.string)) {
            el.box?.mark(NNBox.MOUNT_PAINT)
        }
        el.props = props
        if (changes.containsKey("data-nn-primitive")) {
            if (props["data-nn-primitive"]?.string == "tab-bar") tabBars.add(el) else tabBars.remove(el)
        }
        if (wasOpen != null && wasOpen != (el.styleAttribute("open") != null)) { // NNDetails, NNTopLayer
            if (el.tag == "details") detailsOpenChanged(el) else if (wasOpen) topLayer.openRemoved(el)
        }
        if (changes.containsKey("\$events")) {
            layoutAnimations.eventsChanged(el)
            endListeners(el, NNAnimationEnds.mask(props["\$events"]))
        }
        NNForms.statesMayChange(el, this) // `required`, `placeholder`… of a form control (forms/NNFormStates)
        if (el.tag == "fieldset" && changes.containsKey("disabled")) NNForms.fieldsetDisabledChanged(el, this)
        if (el.tag == "option") el.parent?.closest { it.tag == "select" }?.let { NNForms.statesMayChange(it, this) } // its :default
        if ((el.tag == "button" || el.tag == "input") && (changes.containsKey("type") || changes.containsKey("form"))) { // a form's default button
            NNForms.groupsMayChange(el.parent, this)
            NNForms.groupsMayChange(NNForms.form(el, this), this)
        }
        if (changes.containsKey("\$layout")) projection.update(el, changes["\$layout"]) // before the commit's layout
        if (changes["\$layoutTick"] != null) layoutProjection?.groupTicked(el) // a Reorder group's items (before the layout too)
        if (changes.containsKey("\$drag") || changes.containsKey("\$mv")) el.box?.mark(NNBox.MOUNT_DRAG) // NNDrag
        if (overlayWasOpen != null && overlayWasOpen != NNFocus.isOpenOverlay(el)) NNFocus.overlayOpenChanged(el, this) // a shim's dialog: NNFocus
        if (overlayWasOpen != null && closesWithPage.isNotEmpty()) closedWithPage(el)
        if (changes.containsKey("\$nnCarousel")) el.box?.mark(NNBox.MOUNT_PAINT) // its paint record carries it (render/NNCarousel)
        if (changes.containsKey("className")) {
            el.rules = null
            for (c in el.styleChildElements) { c.rules = null; c.styleDirty = true }
        }
        updateInlineStyle(el)
        el.styleDirty = true
        if (changes.containsKey("dir")) autoDirectionMayChange(el) // a dir of its own takes it out of (or puts it in) an auto ancestor's text
        val theme = styles.darkRoot
        if (el.tag == "html" && theme != null && changes.containsKey(if (theme.first == "class") "className" else theme.first)) env = env // <html>'s own theme (rootIsDark)
        val related = styles.invalidation.related
        if (related.isNotEmpty()) {
            for (key in changes.keys) related[key]?.let { invalidateRelated(el, it) }
            if (previousClasses != null) {
                val next = el.classList
                for (name in (previousClasses - next.toSet()) + (next - previousClasses.toSet())) {
                    related[".$name"]?.let { invalidateRelated(el, it) }
                }
            }
        }
        if (changes.size == 1 && changes.keys.first() in styles.subtreeAttributes) {
            markSubtreeDirty(el)
        } else {
            relativesChanged(el, attributes = hadRelation || styles.relationAttributes.isNotEmpty() && changes.keys.any { styles.relationAttributes.contains(it) })
        }
        el.parent?.let { p ->
            if (styles.hasProps.isNotEmpty() && changes.keys.any { styles.hasProps.contains(it) })
                hasReadersChanged(p, readsOthers = hadOthersClass || changes.keys.any {
                    styles.relationHasOthersProps.contains(it) && (it != "className" || readsOthers())
                })
        }
        contentChanged(el, styleOnly = changes.size == 1 && "style" in changes)
        if (el.platformLook == dev.nextnative.style.NNNativeLook.Control.SWITCH) el.box?.mark(NNBox.MOUNT_PAINT) // aria-checked, disabled
        el.control?.let { c ->
            if (NNControl.kind(el) != c.kind) { el.control = null; el.box?.let { dropBox(el) } } else c.propsChanged()
        }
    }

    fun setText(el: NNElement, text: String) {
        val old = el.text
        if (old == text) return
        el.text = text
        autoDirectionMayChange(el.parent)
        contentChanged(el, old)
    }

    /** Op 8: hide/unhide (Suspense fallback, Activity) without removing. */
    fun setHidden(el: NNElement, hidden: Boolean) {
        if (el.isHidden == hidden) return
        el.isHidden = hidden
        el.styleDirty = true
        contentChanged(el)
    }

    /** Pressed state: `active` plus `hover` (touch devices have no hover; styles.md §3.6), on the element and its
     *  ancestors like CSS `:hover`/`:active`. Flushed at once, so the feedback reaches main in the next transaction. A
     *  press on an in-app link also lets the delegate prefetch its page. */
    fun setPressed(el: NNElement, pressed: Boolean) {
        tapPress?.let { held -> tapPress = null; if (pressed || held !== el) setPressed(held, false) } // a new press ends a tap's
        if (pressed) pressedAt = System.nanoTime()
        if (pressed) { // a touch: script focus is not :focus-visible now; a touch outside the focused element blurs it (NNFocus)
            pointerInput = true
            focusStart = el
            val f = focusedElement
            if (f != null && el.closest { it === f } == null && NNForms.control(f, this)?.isText != true) NNFocus.blur(this)
        }
        if (pressed) {
            val link = el.closest { it.tag == "a" && it.href != null }
            val href = link?.href
            if (link != null && href != null && !SCHEME.containsMatchIn(href)) delegate?.prefetch(this, href, link)
        }
        // A press often changes only opacity. Reuse the validated paint pass on a clean
        // document. Related selectors call setNeedsFlush, cancelling the local pass.
        // Never let an earlier attribute batch hide this press or a pending layout.
        attributeTargets = if (needsFlush()) null else LinkedHashMap()
        var e: NNElement? = el
        while (e != null) {
            val before = e.state
            e.state = if (pressed) e.state.union(PRESS) else NNElementState(e.state.rawValue and PRESS.rawValue.inv())
            if (e.state != before) {
                if (e.rules?.readsState(NNElementState(before.rawValue xor e.state.rawValue)) == true) {
                    e.styleDirty = true
                    if ((e.tag in attributeHosts || e.tag == "button" || e.tag == "a") &&
                        e.virtual == null && e.control == null && e.props["data-nn-primitive"] == null) {
                        attributeTargets?.put(e, false)
                    } else attributeTargets = null
                }
                stateChanged(e, before)
            }
            e = e.parent
        }
        flush()
    }

    /** A tap's press released at its lift (NNInput; iOS NNDocumentView): its look stays until [MINIMUM_ACTIVE_NS] after it
     *  showed (Blink's kMinimumActiveInterval: Chrome 158 keeps `:active` ~133 ms after a 60 ms tap's lift), so a tap
     *  quicker than the tap timeout NNInput waits before showing a press still shows it, as it did when every press
     *  showed at the down (edge-watchlist-latency fix). The next press ends it at once. iOS: NNDocument.swift (lockstep). */
    private var pressedAt = 0L
    /** The tap whose press stays ([releaseTap]). */
    private var tapPress: NNElement? = null

    fun releaseTap(el: NNElement) {
        val left = (pressedAt + MINIMUM_ACTIVE_NS - System.nanoTime()) / 1_000_000
        if (left <= 4) return setPressed(el, false)
        tapPress = el
        scheduleAfter(left, Runnable {
            if (tapPress !== el) return@Runnable
            tapPress = null
            setPressed(el, false)
        })
    }

    /** The element under a mouse (NNInput.hover), null when it left: it and its ancestors are `:hover`; the elements it
     *  left get `pointerLeave` (innermost first) and those it entered `pointerEnter` (outermost first), each its own
     *  target with `pointerType: "mouse"`, as Chrome sends a mouse's (Motion's whileHover; islands' React handlers get
     *  them directly, dom-element.js). iOS: NNDocument.swift setHovered (lockstep). */
    var hovered: NNElement? = null
        private set

    fun setHovered(el: NNElement?, payload: Map<String, Any?> = emptyMap()) {
        if (el === hovered) return
        val old = generateSequence(hovered) { it.parent }.toList()
        val new = generateSequence(el) { it.parent }.toList()
        hovered = el
        val left = old.filter { o -> new.none { it === o } }
        val entered = new.filter { n -> old.none { it === n } }.asReversed()
        // Entering another child of the same Link does not signal a new intent.
        entered.lastOrNull { it.tag == "a" && (it.isClientLink || it.props["\$nnLink"]?.bool == true) }?.let { link ->
            link.href?.takeUnless { SCHEME.containsMatchIn(it) }?.let { delegate?.prefetch(this, it, link) }
        }
        fun set(e: NNElement, on: Boolean) {
            val before = e.state
            e.state = if (on) e.state.union(NNElementState.hover) else NNElementState(e.state.rawValue and NNElementState.hover.rawValue.inv())
            if (e.state == before) return
            if (e.rules?.dependency?.contains(NNStyleDependency.state) == true) e.styleDirty = true
            stateChanged(e, before)
        }
        for (e in left) if (!e.state.contains(NNElementState.active)) set(e, false)
        for (e in new) set(e, true)
        flush()
        val mouse = HashMap(payload).apply { putIfAbsent("pointerType", "mouse") }
        for (e in left) dispatch("pointerLeave", e, mouse, bubbles = false)
        for (e in entered) dispatch("pointerEnter", e, mouse, bubbles = false)
    }

    /** Turns element states on or off and restyles what depends on them. */
    fun setState(state: NNElementState, on: Boolean, el: NNElement) {
        val before = el.state
        el.state = if (on) el.state.union(state) else NNElementState(el.state.rawValue and state.rawValue.inv())
        if (el.state == before) return
        if (el.rules?.dependency?.contains(NNStyleDependency.state) != false) el.styleDirty = true
        stateChanged(el, before) // `form:invalid .x`, `.peer:checked ~ .x`
        el.parent?.let { p -> if (styles.hasProps.contains("checked")) hasReadersChanged(p, readsOthers = styles.relationHasOthersProps.contains("checked")) } // has-[:checked]:
        setNeedsFlush()
    }

    /** Dispatches `event` at `el`, then (bubbling) at its ancestors until one stops propagation. The result's bits:
     *  HANDLED, STOP_PROPAGATION, PREVENT_DEFAULT. */
    fun dispatch(event: String, el: NNElement, payload: Map<String, Any?> = emptyMap(), bubbles: Boolean = true): Int {
        if (event == "input" || event == "change") NNForms.valueEvent(event, el, this) // forms/NNFormStates
        var result = 0
        val shared = HashMap(payload)
        shared["\$nnTarget"] = el.id.toDouble() // one event for the whole bubbling
        // islands run a bubbling event's whole path on its first call; one that does not bubble (toggle, close, scroll)
        // has no serial: it runs at its element alone
        if (bubbles) shared["\$nnEvent"] = eventSerial.incrementAndGet().toDouble()
        var e: NNElement? = el
        val d = delegate ?: return 0
        while (e != null) {
            val r = d.dispatch(this, event, e, shared)
            result = result or r
            if (r and STOP_PROPAGATION != 0 || !bubbles) break
            if (r and PREVENT_DEFAULT != 0) shared["\$nnPrevented"] = true
            e = e.parent
        }
        return result
    }

    // Only the presence of a previous tap is read on main (NNInput, below the page content).
    @Volatile private var tapMouseTarget: java.lang.ref.WeakReference<NNElement>? = null
    internal val hasTapMouseTarget: Boolean get() = tapMouseTarget?.get() != null

    /** Chrome moves the compatibility mouse after touchend, before mousedown. Over/out bubble in full,
     *  enter/leave stop at the common ancestor. JS uses the opposite path for relatedTarget and React's
     *  enter/leave handlers (derived from over/out, including across island boundaries). */
    private fun moveTapMouse(el: NNElement, payload: Map<String, Any?>) {
        val previous = tapMouseTarget?.get()?.takeIf { isConnected(it) }
        if (previous === el) return
        tapMouseTarget = java.lang.ref.WeakReference(el)
        val old = generateSequence(previous) { it.parent }.toList()
        val new = generateSequence(el) { it.parent }.toList()
        var shared = 0
        while (shared < minOf(old.size, new.size) && old[old.lastIndex - shared] === new[new.lastIndex - shared]) shared++
        var mouse = payload
        if (previous != null) {
            mouse = payload + ("\$nnRelatedPath" to new.map { it.id })
            dispatch("mouseOut", previous, mouse)
            for (i in 0 until old.size - shared) dispatch("mouseLeave", old[i], mouse, bubbles = false)
            mouse = payload + ("\$nnRelatedPath" to old.map { it.id })
        }
        dispatch("mouseOver", el, mouse)
        for (i in new.lastIndex - shared downTo 0) dispatch("mouseEnter", new[i], mouse, bubbles = false)
    }

    /** The pointer and touch events of a touch on `el` (islands' handlers and DOM listeners, dom-element.js), as Chrome
     *  on Android reports a finger: over/enter/down + touchstart when it lands, moves (touchmove too once past the slop:
     *  DRAG), up/out/leave + touchend when it lifts. When the page takes it for a scroll: cancel/out/leave (SCROLL), then
     *  uncancelable touchmoves (PAN_MOVE) and touchend at the lift (PAN_END), no touchcancel; touchcancel only for a
     *  touch that is really gone (CANCEL, PAN_CANCEL: a second finger, the system's gesture). A tap's end also sends the
     *  mouse compatibility events before the click (only boundary events when the pointerdown was prevented); TAP sends none
     *  and answers false (no click) when the touchstart or touchend was prevented. Enter and leave reach every element
     *  the finger entered or left, each its own target: outermost first for enter, innermost first for leave. iOS:
     *  Forms/NNForms.swift pointer (lockstep). nn-core. */
    fun pointer(phase: PointerPhase, el: NNElement, payload: Map<String, Any?>): Boolean {
        if (phase == PointerPhase.TAP) {
            if (touchPrevented) return false
            moveTapMouse(el, payload)
            if (pointerDownPrevented) return true
        }
        // a scroll's touchmoves and touchend: Chrome sends them uncancelable
        @Suppress("NAME_SHADOWING") val payload = if (phase == PointerPhase.PAN_MOVE || phase == PointerPhase.PAN_END) payload + ("cancelable" to false) else payload
        var moved = true // a prevented touchmove answers false (NNInput.ask)
        for (name in phase.events) {
            if (name.endsWith("Enter") || name.endsWith("Leave")) {
                val chain = generateSequence(el) { it.parent }.toList()
                for (cur in if (name.endsWith("Enter")) chain.asReversed() else chain) dispatch(name, cur, payload, bubbles = false)
            } else {
                val r = dispatch(name, el, payload)
                if (name == "pointerDown") { pointerDownPrevented = r and PREVENT_DEFAULT != 0; touchPrevented = false }
                if ((name == "touchStart" || name == "touchEnd") && r and PREVENT_DEFAULT != 0) touchPrevented = true
                // A real button press ends editing before click. Preventing
                // pointerdown or mousedown keeps focus (e.g. editor toolbars).
                if (name == "mouseDown" && r and PREVENT_DEFAULT == 0 && focusedControl != null) {
                    val button = el.closest { it.tag == "button" }
                    if (button != null && !NNForms.isDisabled(button)) NNForms.endEditing(this)
                }
                if (name == "touchMove" && r and PREVENT_DEFAULT != 0) moved = false
            }
        }
        return moved
    }

    /** The touch's pointerdown was prevented: its tap sends no mousemove/mousedown/mouseup (pointer). */
    private var pointerDownPrevented = false
    /** The touch's touchstart or touchend was prevented: its tap sends no mouse events and no click (pointer). */
    private var touchPrevented = false

    enum class PointerPhase(val events: List<String>) {
        DOWN(listOf("pointerOver", "pointerEnter", "pointerDown", "touchStart")),
        MOVE(listOf("pointerMove")), // within the slop: Chrome sends no touchmove there
        DRAG(listOf("pointerMove", "touchMove")),
        UP(listOf("pointerUp", "pointerOut", "pointerLeave", "touchEnd")), CANCEL(listOf("pointerCancel", "pointerOut", "pointerLeave", "touchCancel")),
        // the page took the touch for a scroll (Chrome: no touchcancel; the touch's events go on to the lift)
        SCROLL(listOf("pointerCancel", "pointerOut", "pointerLeave")),
        PAN_MOVE(listOf("touchMove")), PAN_END(listOf("touchEnd")), PAN_CANCEL(listOf("touchCancel")),
        TAP(listOf("mouseMove", "mouseDown", "mouseUp")), // before the click
    }

    /** An overflow box scrolled: its island element's onScroll / scroll listeners (the event does not bubble). nn-core. */
    fun scrolled(box: NNBox) {
        val el = box.owner ?: return
        if (el.id > 0 && el.props["\$events"]?.array?.any { it.string == "onScroll" } == true) dispatch("scroll", el, emptyMap(), bubbles = false)
    }

    /** Dispatches a click on `target` (bubbling through the delegate), then runs the default actions: form elements
     *  (NNForms.activate), then links. A disabled form control (`disabled`, or inside a disabled fieldset) and its
     *  contents get no click at all, as in browsers (React DOM also skips their `onClick`). `scripted`: JS's `el.click()`
     *  (forms/NNFormsBridge "click"), no tap: no light dismiss or outside press, haptic, or keyboard dismissal (NNForms.activate). */
    fun click(target0: NNElement, payload: Map<String, Any?> = emptyMap(), scripted: Boolean = false) {
        var target = target0
        if (!scripted) {
            dev.nextnative.web.NNWebIslands.nativeClick() // a web island's focused field blurs, as a tap outside it does (focus.js)
            // light dismiss and outside presses first: a tap on a disabled button still closes them (Chrome, iOS)
            if (topLayer.entries.isNotEmpty() && topLayer.click(target0)) return // light dismiss; inert content (NNTopLayer)
            target = if (target0.tag == "::backdrop") target0.parent ?: target0 else target0 // its dialog's (NNTopLayer)
            lastClicked = target
            if (overlays.outsidePress(target)) return // the backdrop, or outside a modal overlay's popup: it is dismissed
        }
        val control = target.closest { it.tag == "button" || it.tag == "input" || it.tag == "select" || it.tag == "textarea" }
        if (control != null && NNForms.isDisabled(control)) return
        // its haptic (app/NNHaptics): one per activation, a label's click on its control included
        if (clickDepth == 0) clickHaptic = scripted
        if (!clickHaptic) dev.nextnative.app.NNHaptics.activation(target)?.let { (h, reason) -> clickHaptic = true; dev.nextnative.app.NNHaptics.play(h, reason) }
        clickDepth++
        try { clickActivate(target, payload, scripted) } finally { clickDepth-- }
    }

    private var clickDepth = 0
    private var clickHaptic = false

    private fun clickActivate(target: NNElement, payload: Map<String, Any?>, scripted: Boolean) {
        val before = focusedControl
        val result = dispatch("click", target, payload)
        if (result and PREVENT_DEFAULT != 0) return
        if (activateSummary(target) || topLayer.invoke(target)) return // NNDetails, NNTopLayer
        if (NNForms.activate(target, this, scripted, before)) return
        val link = target.closest { it.tag == "a" && it.href != null } ?: return
        val href = link.href ?: return
        if (SCHEME.containsMatchIn(href)) delegate?.open(this, href) else delegate?.navigate(this, href, link)
    }

    /** The element a touch at (`x`, `y`) px in `box`'s view hits: for text, the innermost inline element under it. */
    fun elementAt(box: NNBox, x: Float, y: Float): NNElement? {
        if (box.isReleased) return null
        val laid = box.laid
        val text = box.text
        if (box.kind == NNBox.Kind.TEXT && laid != null && text != null) {
            val id = text.elementId(laid, x - box.insets[0] * density, y - box.textTop() * density)
            if (id != 0) elements[id]?.let { return it }
        }
        // a ::before / ::after box is its element's, as events target the originating element on the web
        val owner = box.owner
        // an inline svg: the shape painted under the point (its onClick, :hover, :active), else the svg
        if (box.kind == NNBox.Kind.HOSTED && owner?.tag == "svg") {
            NNInlineSVG.elementAt(this, box, x / density - box.insets[0], y / density - box.insets[1], density)?.let { return it }
        }
        // (a ::backdrop box until `click` has seen it: a tap on it may light-dismiss its dialog, NNTopLayer)
        return if ((owner?.isPseudo == true && owner.tag != "::backdrop") || owner?.tag == DETAILS_CONTENT_TAG) owner?.parent else owner
    }

    /** SVG elements by id (the first in document order) for references between svgs (NNInlineSVG), rebuilt after a
     *  mutation. nn-core. */
    private var svgIds: HashMap<String, NNElement>? = null
    private var svgIdsMutations = -1

    /** The SVG element with `id` (the first in document order), for references from another svg (NNInlineSVG). */
    internal fun svgElement(id: String): NNElement? {
        if (svgIdsMutations != mutations || svgIds == null) {
            val ids = HashMap<String, NNElement>()
            fun walk(e: NNElement) {
                val own = e.props["id"]?.string
                if (own != null && !ids.containsKey(own) && NNInlineStyle.isSVG(e.tag)) ids[own] = e
                for (c in e.children) if (!c.isText) walk(c)
            }
            root?.let(::walk)
            svgIds = ids
            svgIdsMutations = mutations
        }
        return svgIds?.get(id)
    }

    // MARK: form controls

    /** The control of a form element (created on first use, kept as long as the element), or null for other elements. */
    fun control(el: NNElement): NNControl? {
        el.control?.let { return it }
        val kind = NNControl.kind(el)
        if (kind == 0) return null
        val c = NNControl(el, this, kind)
        el.control = c
        return c
    }

    /** The focused element (dom/NNFocus): a text field with the keyboard, or an element Tab, `focus()` or a dialog
     *  focused; whether it is `:focus-visible`; whether the last input was a touch (script focus is not visible then). */
    @Volatile var focusedElement: NNElement? = null // read on main by the key routing (NNNavigator.key)
    /** The last focused radio of each group. Weak keys do not keep removed controls alive. */
    internal var visitedRadios: java.util.WeakHashMap<NNElement, String>? = null
    var focusVisible = false
    // Screens share the last input, including a tab built before the tap that reveals it.
    // The activity writes on main and focus reads on nn-core.
    class InputModality { @Volatile var pointer = false }
    var inputModality = InputModality()
    var pointerInput: Boolean
        get() = inputModality.pointer
        set(value) { inputModality.pointer = value }
    /** Main hears where focus went (app/NNScreen: TalkBack follows it). */
    var onFocus: ((NNElement) -> Unit)? = null
    /** Live regions (dom/NNLiveRegions): `aria-live` / status / alert elements and what they said last. */
    internal val liveRegions = HashMap<NNElement, String>()
    internal var liveMutations = -1
    /** A dialog that opened: focus moves into it once a flush laid it out (NNFocus.dialogOpened). */
    internal var pendingDialog: NNFocus.PendingDialog? = null
    /** A dialog returned focus while the provider still showed only the dialog. Consumed by the next AX snapshot. */
    internal var dialogReturnId: Int? = null
    /** Where focus goes back when a shim's dialog closes (NNFocus.overlayOpenChanged), per `nn-overlay`. */
    internal val focusReturns = java.util.IdentityHashMap<NNElement, NNElement?>()
    /** The element clicked last (a tap, TalkBack's activation, Enter): consumed when a dialog opens. */
    internal var lastClicked: NNElement? = null
    /** Chrome's sequential focus navigation starting point: the element pressed last or focused last (NNFocus.move:
     *  Tab with nothing focused goes on from there, not from the top). */
    internal var focusStart: NNElement? = null
    /** The first web island one Tab entered (NNFocus.move): coming back to it, every stop of the pass was an island
     *  without a stop of its own, and the Tab ends there. */
    internal var tabPassIsland: NNElement? = null
    /** Keyboard traversal that yielded to the next turn while inspecting deferred rows. */
    internal var pendingTab: NNFocus.PendingTab? = null
    /** Bumped by every flush; the open modal (dom/NNFocus.modal) as of one. */
    internal var flushes = 0
    internal var styleVisits = 0
        private set
    /** Elements whose style the cascade computed, over the document's life (tests count a press's restyles with it). */
    var styleComputes = 0
        private set
    internal var modalCache: Pair<Int, NNElement?> = Pair(-1, null)
    /** Main announces what a live region said (app/NNScreen: an accessibility announcement). */
    var onAnnounce: ((String, Boolean) -> Unit)? = null
    /** An accessibility service reads the screen (app/NNScreen): live regions are checked after flushes. */
    var accessibilityOn: () -> Boolean = { false }

    /** The focused text control (the one with the keyboard), if any. */
    var focusedControl: NNControl? = null
        private set

    fun controlFocused(c: NNControl, on: Boolean) {
        if (on) focusedControl = c else if (focusedControl === c) focusedControl = null
    }

    /** A control's state changed: its view gets a new spec in the next transaction. */
    fun controlChanged(el: NNElement) {
        el.box?.mark(NNBox.MOUNT_CONTENT)
        setNeedsFlush()
    }

    /** The element with this `id` attribute. */
    fun element(htmlId: String): NNElement? {
        fun find(el: NNElement): NNElement? {
            if (el.props["id"]?.string == htmlId) return el
            for (c in el.children) if (!c.isText) find(c)?.let { return it }
            return null
        }
        return root?.let { find(it) }
    }

    /** The element with this `id` attribute for a script (`getElementById`, `querySelector("#…")`): one in a server row of
     *  a virtual list that is not built is built (revealServerRow), as it is in a browser's DOM. iOS: scriptElement. */
    fun scriptElement(htmlId: String): NNElement? = element(htmlId) ?: revealServerRow(htmlId, parse = false)

    /** The rule set of an element (resolved at its last restyle). */
    fun rulesOf(el: NNElement): dev.nextnative.style.NNRuleSet? = el.rules

    // MARK: flush: styles → boxes → layout → mount transaction

    /** The element the URL's fragment names: `:target` (the converter's `[:target]`, an attribute no markup can have),
     *  set by the navigator's fragment navigations and traversals (NNNavigator.sameDocument), restyled with its
     *  relatives. nn-core. */
    var target: NNElement? = null
        private set

    fun setTarget(el: NNElement?) {
        if (el === target) return
        val old = target
        target = el
        for ((e, on) in listOf(old to false, el to true)) {
            if (e == null) continue
            if (on) e.overrideAttribute(":target", "") else e.attributeOverrides?.remove(":target")
            e.styleDirty = true
            e.rules = null
            relativesChanged(e, attributes = true)
            contentChanged(e)
        }
        setNeedsFlush()
    }

    /** A frame of local SVG transforms changes only the vector content of existing boxes. */
    internal fun repaintSVG(drawings: Set<NNElement>) {
        for (svg in drawings) NNInlineSVG.sync(this, svg, svg.box ?: continue, svg.style ?: continue)
        if (pendingMount.isNotEmpty()) emit(root?.box)
    }

    /** The layout can be current while its mount is still waiting for the end of the frame. */
    private fun layoutIsCurrent(): Boolean =
        flushes > 0 && !flushScheduled && !commitPending && !holdEmit && flushDepth == 0 &&
            !updatingLists && movedOut.isEmpty() && pendingStarts.isEmpty() && pendingDialog == null &&
            formStatesDirty.isEmpty() && formGroupsDirty.isEmpty() && structuralChanged.isEmpty() &&
            positionChanged.isEmpty() && lastRootBox != null && root?.box === lastRootBox &&
            virtualLists.none { it.firstRound == round }

    /** A direct listener update must not suppress a layout or mount that was already due. */
    internal fun canSkipEmptyCommit(): Boolean =
        !mountHeld && pendingMount.isEmpty() && released.isEmpty() &&
            pendingScroll == 0.0 && pendingBoxScrolls.isEmpty() && layoutIsCurrent()

    /** True when the document has pending dirty style/layout/mount work (used to guard redundant viewport flushes). */
    fun needsFlush(): Boolean =
        !canSkipEmptyCommit() || root?.styleDirty == true

    fun setNeedsFlush() {
        attributeTargets = null
        scheduleFlush()
    }

    private fun scheduleFlush(local: Boolean = false) {
        localEdits = local && (!flushScheduled || localEdits)
        if (flushScheduled || updatingLists) return // rows a virtual list builds are laid out by it
        flushScheduled = true
        schedule(Runnable { if (flushScheduled) flush() })
    }

    /** Restyles and redraws only the affected SVG content subtrees and their outer `<svg>` boxes without running a full
     *  document sync/layout/observer pass. Returns false when a full flush is needed instead. */
    internal fun flushSVG(elements: Collection<NNElement>): Boolean {
        val rootBox = lastRootBox
        if (flushDepth > 0 || flushScheduled || commitPending || movedOut.isNotEmpty() || structuralChanged.isNotEmpty() ||
            positionChanged.isNotEmpty() || pendingMount.isNotEmpty() || released.isNotEmpty() || holdEmit || mountHeld ||
            root == null || env.width <= 0 || rootBox == null || rootBox.isReleased || rootBox.releasing) return false
        val referenced = setOf("defs", "symbol", "linearGradient", "radialGradient", "pattern", "marker", "clipPath", "mask", "filter")
        val checkRefs = svgRefsActive
        val svgs = LinkedHashSet<NNElement>()
        val targets = ArrayList<NNElement>(elements.size)
        for (el in elements) {
            if (!el.styleDirty) continue
            var cur: NNElement? = el
            var outer: NNElement? = null
            while (cur != null) {
                if (cur.tag in referenced || (checkRefs && cur.props["id"] != null)) return false
                if (!NNSVGAnimation.isContent(cur.tag, cur.parent?.tag)) { outer = cur; break }
                cur = cur.parent
            }
            if (outer == null || outer.tag != "svg") return false
            val box = outer.box
            if (outer.style == null || box == null || box.kind != NNBox.Kind.HOSTED || box.isReleased || box.releasing) return false
            svgs.add(outer)
            targets.add(el)
        }
        if (targets.isEmpty()) return true
        val shownSheets = styles.sheets
        val own = styleSheets
        if (own != null) styles.sheets = own
        if (styles.remRuntime) styles.rem = rootRem
        flushDepth++
        try {
            restyled.clear()
            for (el in targets) {
                if (!el.styleDirty) continue
                val p = el.parent
                resolveStyles(el, p?.style, p?.style?.display, false, NNContainers())
            }
            for (svgEl in svgs) {
                val box = svgEl.box ?: return false
                val s = svgEl.style ?: return false
                NNInlineSVG.sync(this, svgEl, box, s)
                if (NNYogaNative.isDirty(box.yoga)) return false
            }
            if (pendingMount.isNotEmpty()) emit(rootBox)
            return true
        } finally {
            styles.sheets = shownSheets
            flushDepth--
        }
    }

    /** Brings styles, boxes, layout and frames up to date synchronously and posts the mount transaction (no-op until
     *  the viewport is known). */
    fun flush() = flushDocument(null)

    /** Only the end of a display frame can publish an earlier geometry read. Initial mounts,
     *  scheduled work and explicit flushes still run the full layout. */
    internal fun finishFrame(live: Boolean = false) {
        val box = measuredFrame
        // Every list schedules offscreen fill after layout. That queued work still runs.
        // First-round rows need a normal pass for starting styles. A row built by a
        // subsequent read in this frame invalidates the measurement in syncRow.
        val ready = box != null && box === lastRootBox && !box.releasing && !box.isReleased &&
            mountHeld && layoutIsCurrent() && (!styles.hasStarting || virtualLists.none { it.firstRound < 0 }) &&
            layoutAnimations.isEmpty && layoutProjection?.isEmpty != false && topLayer.entries.isEmpty() &&
            overlays.openCount == 0 && !sheets.pending && sheets.newest() == null && toasts.stack == null
        if (live && !ready) for (list in virtualLists) list.noteLiveFrame()
        flushDocument(if (ready) box else null)
    }

    private fun flushDocument(measured: NNBox?) {
        invalidateMeasuredFrame()
        if (flushAttributes()) return
        geometryDrawings = null // the full walk syncs every SVG
        if (dev.nextnative.app.NNDevHooks.log != null) NNVirtualList.logRoute = (delegate as? dev.nextnative.app.NNScreen)?.route // (the dev log's lines name it)
        incrementalRead = holdEmit && flushDepth == 0 && flushScheduled && localEdits &&
            root?.box === lastRootBox && lastRootBox != null && movedOut.isEmpty() && structuralChanged.isEmpty() &&
            positionChanged.isEmpty() && formStatesDirty.isEmpty() && formGroupsDirty.isEmpty() &&
            virtualLists.isEmpty() && positioning.fixed.isEmpty() && positioning.top.isEmpty() && positioning.sticky.isEmpty() &&
            layoutAnimations.isEmpty && anchors.isEmpty && topLayer.entries.isEmpty() && overlays.openCount == 0 &&
            sheets.newest() == null && !sheets.pending && toasts.stack == null && !usesCounters && !usesQuotes && !svgRefsActive && floats.isEmpty
        localEdits = false
        flushScheduled = false
        commitPending = false
        flushes++
        layoutObserver?.invoke(false) // heard after this flush (a post on nn-core)
        lazyImagesSoon()
        if (movedOut.isNotEmpty()) dropMovedOut()
        val root = root
        if (root == null || env.width <= 0) { contentWidth = 0f; contentHeight = 0f; return }
        val shownSheets = styles.sheets // this tree's route-scoped sheets (a screen below may show others)
        val own = styleSheets
        if (own != null) styles.sheets = own
        if (styles.remRuntime) styles.rem = rootRem // this tree's root size (another document's <html> may have another)
        flushDepth++
        if (flushDepth == 1) round++
        val t0 = if (dev.nextnative.app.NNDiagnostics.ON && flushTrace && flushDepth == 1) System.nanoTime() else 0L
        try {
            if (measured != null) emit(measured) else flushTree(root)
        } finally {
            styles.sheets = shownSheets; flushDepth--
            if (t0 != 0L) android.util.Log.i("NNFlush", "ms=${"%.2f".format((System.nanoTime() - t0) / 1e6)} restyled=${restyled.size} animating=${!layoutAnimations.isEmpty}")
        }
    }

    /** A geometry read from JS (forms/NNFormsBridge "rect", "style"…) sees the tree React committed, as a browser's
     *  forced layout: an islands commit not laid out yet (the mount batch's: every other commit is laid out when it
     *  arrives) is laid out now, without posting to main (the batch's own flush posts its one transaction). Anything
     *  else answers from the last layout: one flush until the next commit, and a flush native scheduled keeps its turn,
     *  so observers' checks never force one. `send`: a scroll (scrollTo, scrollIntoView, focus) posts its view scroll to
     *  main after the transaction, so the views it scrolls exist at their new size (iOS lays out on the spot).
     *  iOS: NNDocument.flushForRead (lockstep). */
    fun flushForRead(send: Boolean = false) {
        // A rect read can already have cleared commitPending. A later scroll or focus in
        // the same batch still needs the held views on main before the view operation.
        if (flushDepth > 0 || (!commitPending && !(send && mountHeld))) return
        val before = flushes
        holdEmit = !send
        try { flush() } finally { holdEmit = false }
        // A recursive pass (containers, anchors, overlays) may need another round.
        if (!send && mountHeld && flushes == before + 1) measuredFrame = lastRootBox
    }

    private fun flushTree(root: NNElement) {
        restyled.clear()
        inlineBlocks.clear()
        mixedLengthBoxes.clear()
        clampedCollapses.clear()
        percentMinimums.clear()
        ratioMinimums.clear()
        // a navigation may bring another <html> (another root layout's, in a segment): the scheme follows it (rootIsDark)
        styles.darkRoot?.let { if (rootIsDark(it) != env.dark) env = env }
        positioning.begin()
        topLayer.begin()
        queryContainers.clear()
        collectingLists = ArrayList()
        sharingStyles = true
        NNForms.flushStates(this) // :placeholder-shown, :invalid… of the controls whose values changed
        if (structuralChanged.isNotEmpty()) restyleStructuralChildren()
        if (positionChanged.isNotEmpty()) restylePositionDependents()
        resolveStyles(root, null, null, false, NNContainers())
        // overlays presented as sheets and route sheets restyle what they replace (their decisions read the styles)
        if (sheets.decide()) resolveStyles(root, null, null, false, NNContainers())
        // a navigation rail instead of the app's tab bar: the viewport is narrower by it (wider when it goes)
        if (rail.decide()) resolveStyles(root, null, null, false, NNContainers())
        sharingStyles = false
        updateCounters()
        updateQuotes()
        spliceGeneration++
        val rootStyle = root.style
        if (rootStyle == null || rootStyle.display == "none") {
            root.box?.let { dropBox(root) }
            contentWidth = 0f; contentHeight = 0f
            virtualLists = emptyList()
            emit(null)
            return
        }
        if (sheets.sheetOnly) { // a modal screen showing its route sheet: the page under it is the screen below
            root.box?.let { dropBox(root) }
            contentWidth = 0f; contentHeight = 0f
            virtualLists = emptyList()
            sheets.layout()
            positioning.layoutFixed(env.width.toFloat(), env.height.toFloat(), fixedBleed)
            if (resolveMixedLengths()) { sheets.layout(); positioning.layoutFixed(env.width.toFloat(), env.height.toFloat(), fixedBleed) }
            delegate?.didLayout(this)
            if ((overlays.update() or sliders.update()) && overlayPasses < 2) {
                overlayPasses++
                try { flush() } finally { overlayPasses-- }
                return
            }
            toasts.layout()
            emit(null)
            return
        }
        val box = ensureBox(root)
        restoreDeferredHeights()
        incrementalRead = incrementalRead && layoutAnimations.isEmpty && !flushScheduled
        try {
            sync(root, box, NNYoga.Placement(isRoot = true, viewportHeight = env.height, viewportWidth = env.width.toDouble()), true)
        } finally { incrementalRead = false }
        virtualLists = collectingLists
        sheets.layout() // separate Yoga roots; their fixed boxes join the top fixed layer laid out with the page's
        layoutPhase(box)
        // a block's min-height or max-height decided its last child's bottom margin otherwise than its last layout:
        // synced and laid out once more with the new decision (kept on the box: later flushes need no second pass)
        if (collapsePasses < 1 && resolveClampedCollapses()) {
            collapsePasses++
            try { flush() } finally { collapsePasses-- }
            return
        }
        // layout animations: keyword endpoints (`auto`) measured, the values for this frame set
        if (restyled.isNotEmpty()) layoutAnimations.contentChanged()
        if (layoutAnimations.afterLayout { layout(box) }) layout(box)
        if (layoutAnimations.resumeVisibleLoops()) return flush()
        // anchored boxes placed against their anchors: a used inset / size / margin changed, laid out once more (dom/NNAnchors)
        if (anchorPasses < 3 && anchors.update(this)) {
            anchorPasses++
            try { flush() } finally { anchorPasses-- }
            return
        }
        // query containers laid out at another size: their dependents restyle, then the document lays out once more
        if (containerPasses < 2 && updateQueryContainers()) {
            containerPasses++
            try { flush() } finally { containerPasses-- }
            return
        }
        // an inline overlay's Positioner placed against its trigger lays out once more with its position and CSS vars
        if ((overlays.update() or sliders.update()) && overlayPasses < 2) {
            overlayPasses++
            try { flush() } finally { overlayPasses-- }
            return
        }
        toasts.layout() // separate Yoga roots, after the page (nothing in the page depends on them)
        NNFocus.flushed(this) // a dialog that opened takes focus (NNFocus)
        NNLiveRegions.update(this, accessibilityOn()) // what changed in aria-live regions is announced (NNLiveRegions)
        layoutProjection?.didUpdate() // Motion's layout animations, after the last pass
        emit(box)
        scheduleVirtualFill() // the rows beyond the visible ones follow on the next turn, after this transaction
    }

    /** The containers `el`'s children see: `el` itself before `outer` when its container-type is not `normal`. */
    private fun childContainers(el: NNElement, s: NNComputedStyle, outer: NNContainers): NNContainers {
        val type = s[NNProp.containerType].keyword
        if (type == null || s.display == "contents") return outer
        // `anchored` (CSS Anchor Positioning 1 §6), alone or with a size type: its anchor pass's option (dom/NNAnchors)
        val words = type.split(' ')
        val anchored = "anchored" in words
        val sized = "inline-size" in words || "size" in words
        if (!anchored && !sized) return outer
        if (sized) queryContainers.add(el)
        val name = s[NNProp.containerName].keyword ?: "none"
        val names = if (name == "none") emptyList() else name.split(' ').filter { it.isNotEmpty() }
        val size = el.containerSize
        return NNContainers(listOf(NNContainers.Container(names, "size" in words, size?.get(0)?.toDouble(), size?.get(1)?.toDouble(),
            if (anchored) anchors.option(el) else null, sized)) + outer.list)
    }

    /** `el`'s rules read a query container (conditions or cq* units): the containers around it are measured after each
     *  layout. Found through the ancestors, not the style walk: rows of a virtual list resolve when the list builds
     *  them, outside it. Only elements under a container walk (`childContainers` is null above the first). */
    private fun markQueryContainers(el: NNElement) {
        var e = el.parent
        while (e != null && e.childContainers != null) {
            val type = e.style?.get(NNProp.containerType)?.keyword
            if (type == "inline-size" || type == "size") e.hasContainerDependents = true
            e = e.parent
        }
    }

    /** After a layout: containers with dependents that were laid out at another size restyle them; true when the
     *  document resolves and lays out again. */
    private fun updateQueryContainers(): Boolean {
        var changed = false
        for (el in queryContainers) {
            val box = el.box ?: continue
            if (!el.hasContainerDependents || box.layoutFrame[2] < 0) continue
            val w = maxOf(0f, box.layoutFrame[2] - box.insets[0] - box.insets[2])
            val h = maxOf(0f, box.layoutFrame[3] - box.insets[1] - box.insets[3])
            val old = el.containerSize
            if (old != null && kotlin.math.abs(old[0] - w) < 0.01f && kotlin.math.abs(old[1] - h) < 0.01f) continue
            el.containerSize = floatArrayOf(w, h)
            markContainerDependents(el)
            changed = true
        }
        return changed
    }

    /** The same query container in both styles (type and name; none in both): else `el` became one, stopped being one
     *  or was renamed, and the descendants that query containers see others (`markContainerDependents`, from restyle:
     *  the walk's force stops at a child whose style did not change, so a deep `@xs:w-12` kept its width). iOS's twin. */
    private fun sameQueryContainer(a: NNComputedStyle, b: NNComputedStyle): Boolean {
        fun type(s: NNComputedStyle): String? {
            val t = s[NNProp.containerType].keyword
            return if (t != null && t != "normal" && s.display != "contents") t else null
        }
        val t = type(a)
        return t == type(b) && (t == null || a[NNProp.containerName] == b[NNProp.containerName])
    }

    /** An element whose style attribute reads a container (a cq* length: `background: linear-gradient(green 5cqw, …)`),
     *  as a rule's `container` dependency (NNStyleTable). iOS's twin. */
    private fun inlineReadsContainers(el: NNElement): Boolean = el.inlineDecls.any { NNEnvLength.usesContainerUnits(it.value) }

    internal fun markContainerDependents(el: NNElement) {
        for (child in el.children) {
            if (child.isText) continue
            if (child.rules?.dependency?.contains(NNStyleDependency.container) == true || inlineReadsContainers(child)) child.styleDirty = true
            markContainerDependents(child)
        }
    }

    /** A scroll moved anchors under their anchored boxes: the ones a scroll can move placed again (dom/NNAnchors; iOS's
     *  anchorsScrolled). */
    private fun anchorsScrolled() {
        if (anchors.isEmpty || flushDepth > 0 || root == null) return
        if (anchors.update(this, scrolled = true)) flush()
    }

    /** Whether `el` is in this document's tree. */
    internal fun isConnected(el: NNElement): Boolean {
        var cur: NNElement? = el
        while (cur != null) { if (cur === root) return true; cur = cur.parent }
        return false
    }

    /** An overflow box's scroll offsets as main last reported them, CSS px (dom/NNAnchors). */
    internal fun innerScrollX(box: NNBox): Float = scrollOffsetsX[box] ?: 0f
    internal fun innerScrollY(box: NNBox): Float = scrollOffsets[box] ?: 0f

    /** Where the page is scrolled to, CSS px (0 until main reported it): fixed-layer y = document y − this. */
    internal fun pageScrollTop(): Float = if (visibleTop.isNaN()) 0f else (visibleTop + insetTop).toFloat()

    // MARK: virtual lists

    /** Main confirms the scrollport stopped, then replies on nn-core. The JVM harness has no views. */
    internal var checkScrollIdle: (NNBox?, (Boolean) -> Unit) -> Unit = { _, reply -> reply(true) }

    // A smooth scroll can replace a fling without a touch, reversal or arrival. Watch only
    // outstanding predictions. A new fling (even to the same target) invalidates an old reply.
    private fun predictFling(box: NNBox?, top: Double, destination: Double) {
        if (destination == top) {
            scrollFlings.remove(box)
            return
        }
        val fling = Fling(destination)
        scrollFlings[box] = fling
        val post = postDelayed ?: return
        fun offset() = if (box == null) visibleTop else scrollOffset(box).toDouble()
        fun watch(start: Double) {
            post(250, Runnable {
                if (scrollFlings[box] !== fling) return@Runnable
                if (offset() != start) return@Runnable watch(offset())
                checkScrollIdle(box) { still ->
                    if (scrollFlings[box] !== fling) return@checkScrollIdle
                    if (!still || offset() != start) return@checkScrollIdle watch(offset())
                    scrollFlings.remove(box)
                    scheduleVirtualFill() // keep directional prefetch, release only the extra fling rows
                }
            })
        }
        watch(top)
    }

    /** Where the page is scrolled to (main reports it: CSS px in document coordinates, the whole screen including the
     *  area under the bars). Virtual lists build the rows near it and free the ones far from it, and the next
     *  transaction carries the rows. `destination`: the target top of a new fling, the current top on cancellation, or NaN for no new hint.
     *  `seq`: main's report names the last anchoring scroll it applied (NNMountTransaction.scrollSeq); a report from
     *  before one this side already moved by is stale (main's next report, after it, follows) and is not taken: else
     *  an island's scrollTo, echoed before the transaction anchoring its fill lands, moves the lists back. */
    fun setVisibleRect(top: Double, bottom: Double, destination: Double = Double.NaN, seq: Int = Int.MAX_VALUE) {
        if (seq < scrollSeq) return
        if (top == visibleTop && bottom == visibleBottom && destination.isNaN()) return
        if (top != visibleTop) { layoutObserver?.invoke(true); lazyImagesSoon() }
        if (!visibleTop.isNaN() && top != visibleTop) { scrollDirection = if (top > visibleTop) 1 else -1; pageScrollObserver?.invoke(this, false) }
        if (top != visibleTop) overlays.reposition() // anchored popups follow their triggers (iOS visibleRect.didSet)
        val moved = top != visibleTop
        visibleTop = top
        visibleBottom = bottom
        if (moved) { anchorsScrolled(); layoutAnimations.viewportMoved() }
        if (!destination.isNaN()) {
            // Touch-down reports the current position. A fresh destination wins over coalesced movement.
            predictFling(null, top, destination)
            if (destination != top) scrollDirection = if (destination > top) 1 else -1
        } else scrollFlings[null]?.let { fling ->
            val distance = fling.destination - top
            if (Math.abs(distance) < 1 || (moved && distance * scrollDirection < 0)) scrollFlings.remove(null)
        }
        if (updatingLists || virtualLists.isEmpty()) return
        refreshVirtualLists()
    }

    /** An overflow box (an inner ScrollView) scrolled to `y` CSS px: lists inside it build the rows scrolled into view.
     *  `x`: a horizontal one's offset (null: unchanged). `flingTo`: a fling started that stops there (as the page's
     *  `destination`). */
    fun setScrollOffset(box: NNBox, x: Float?, y: Float?, flingTo: Float? = null) {
        if (x != null && scrollOffsetsX[box] != x) { scrollOffsetsX[box] = x; layoutObserver?.invoke(true); anchorsScrolled() }
        if (y == null) return
        val old = scrollOffsets[box]
        if (flingTo != null) {
            predictFling(box, y.toDouble(), flingTo.toDouble())
            if (flingTo != y) scrollDirections[box] = if (flingTo > y) 1 else -1
        } else scrollFlings[box]?.let { f -> if (Math.abs(f.destination - y) < 1) scrollFlings.remove(box) }
        if (old == y && flingTo == null) return
        if (old != null && old != y) {
            val dir = if (y > old) 1 else -1
            scrollDirections[box] = dir
            scrollFlings[box]?.let { f -> if ((f.destination - y) * dir < 0) scrollFlings.remove(box) } // stopped and dragged back
        }
        scrollOffsets[box] = y
        if (old != y) layoutAnimations.viewportMoved()
        anchorsScrolled()
        // scrolled between this transaction's reading of its anchor and the adjustment (main's report of a drag, a
        // script): a new anchor after this scroll, as Chrome (no adjustment now)
        if (anchorNoted && old != y) boxAnchors[box]?.anchor?.before = Float.NaN
        layoutObserver?.invoke(true)
        lazyImagesSoon()
        if (!updatingLists && virtualLists.isNotEmpty()) refreshVirtualLists()
    }

    internal fun scrollOffset(box: NNBox): Float = scrollOffsets[box] ?: 0f
    /** An overflow box's last vertical scroll direction (null: not scrolled yet). */
    internal fun scrollDirection(box: NNBox): Int? = scrollDirections[box]
    /** How far an overflow box's running fling still moves it (CSS px; NaN: none). */
    internal fun flingDistance(box: NNBox): Double = scrollFlings[box]?.let { it.destination - scrollOffset(box) } ?: Double.NaN
    /** The virtual list whose container is `el`, if any. */
    internal fun virtualList(el: NNElement): NNVirtualList? = virtualLists.firstOrNull { it.container === el }

    /** JS asks where `el` is (a geometry read, scrollIntoView, focus, a fragment) and it is in a virtual list's row: the
     *  list measures every row above it and builds it (NNVirtualList.reveal), so the answer is a browser's (all rows laid
     *  out, whatever their heights) while the rows on screen stay where they are. Lists in rows of other lists: the outer
     *  one first. Rows are never built here otherwise: plain scrolling and launch do not come here. iOS: buildRow(around:). */
    internal fun buildRowAround(el: NNElement, measurePrefix: Boolean = true) {
        val chain = ArrayList<Pair<NNVirtualList, NNElement>>()
        var e: NNElement? = el
        while (e != null) { e.listParent?.virtual?.let { chain.add(it to e!!) }; e = e.parent }
        if (chain.isEmpty()) return
        for ((list, row) in chain.asReversed()) {
            if (virtualLists.none { it === list }) continue
            applyReveal(list.reveal(list.indexOf(row) ?: continue, measurePrefix))
        }
        if (updateQueryContainers()) flush()
    }

    /** Materialize just a candidate row at its current estimated position. */
    internal fun tabRow(list: NNVirtualList, i: Int): NNElement? {
        if (!list.hasServerRows || virtualLists.none { it === list }) return null
        list.elementAt(i)?.let { return it }
        applyReveal(list.reveal(i, measurePrefix = false))
        if (updateQueryContainers()) flush()
        return list.elementAt(i)
    }

    /** A fragment navigation to `id` that no element has, or a script's getElementById (`scriptElement`): the server list
     *  row that has it (not built) is built, and its element returned (NNFormsBridge.scrollToFragment). `parse = false`:
     *  rows the parser left unparsed are not searched (a script's lookups that find nothing are common). */
    internal fun revealServerRow(id: String, parse: Boolean = true): NNElement? {
        for (list in virtualLists.toList()) {
            if (!list.hasServerRows) continue
            val i = list.serverRow(id, parse) ?: continue
            applyReveal(list.reveal(i))
            val stack = arrayListOf(list.elementAt(i) ?: return null)
            while (stack.isNotEmpty()) {
                val cur = stack.removeAt(stack.size - 1)
                if (cur.props["id"]?.string == id) return cur
                for (c in cur.children) if (!c.isText) stack.add(c)
            }
        }
        return null
    }

    /** JS scrolls `port` (null: the page) so that `bottom` (its content coordinates: the scrollport's far edge once there,
     *  CSS px) shows: the rows of the lists it scrolls are measured up to there, so what shows is what a browser shows. */
    internal fun revealRows(bottom: Double, port: NNBox?) {
        for (list in virtualLists.toList()) {
            if (list.scroller !== port) continue
            val top = list.rowsTop(port) ?: continue
            if (bottom > top) applyReveal(list.revealOffset(bottom - top))
        }
    }

    /** An IntersectionObserver whose root is the viewport reaches `top`..`bottom` (viewport CSS px, past the screen by its
     *  rootMargin): the page's lists' rows there are built (NNFormsBridge.rects). */
    internal fun revealRows(top: Double, bottom: Double) {
        for (list in virtualLists.toList()) {
            if (list.scroller != null) continue
            val at = (list.rowsTop(null) ?: continue) - pageScrollTop()
            applyReveal(list.revealBand(top - at, bottom - at))
        }
    }

    /** Lays the document out again after a list measured rows on demand (its height changed), the page scrolled by what
     *  rows above the screen turned out to differ from their estimate; the next turn's transaction carries both to main. */
    private fun applyReveal(update: NNVirtualList.Update) {
        val box = lastRootBox ?: return
        if (root?.box !== box || box.isReleased) return
        if (update.heightChanged) layout(box, update.shift) else applyVirtualShift(update.shift)
        scheduleVirtualFill()
    }
    internal fun scrollOffsetX(box: NNBox): Float = scrollOffsetsX[box] ?: 0f

    /** Main: the page came to rest after a scroll (NNPageScrollView.watchScrollEnd): scrollend. */
    fun pageScrollEnded() { pageScrollObserver?.invoke(this, true) }

    // The dividers visible in a predictive Back preview may be waiting for client content above them.
    // They cannot anchor the page while React restores that content, even while the finger is still down.
    internal var restoringPreview = false

    /** After activation, recover a saved position that the shorter preview may have clamped. */
    internal fun restorePreviewScroll(y: Float) {
        flushForRead(send = true)
        if (kotlin.math.abs(pageScrollTop() - y) * density >= 0.5f) dev.nextnative.forms.NNFormsBridge.scrollPage(this, y)
    }

    /** Islands scroll the page to `top` CSS px (forms/NNFormsBridge): the visible rect moves now, main scrolls next. */
    fun scrollPageTo(top: Float) {
        val height = if (visibleTop.isNaN()) env.height else visibleBottom - visibleTop
        // where main's scroll view takes it (whole device px, NNScreen.scroll), so that its report matches this one
        val d = density.toDouble()
        val t = if (d > 0) (Math.round(top * density) - Math.round(insetTop * density)) / d else top - insetTop.toDouble()
        setVisibleRect(t, t + height)
    }

    /** Lets every list build the rows near the visible rect. `shift` is an anchoring correction still to be applied (the
     *  lists see the visible rect where it will be after it). `deadline`: System.nanoTime() by which rows beyond the
     *  visible ones stop being built (0: the visible ones only). */
    private fun updateVirtualLists(shift: Double, deadline: Long): NNVirtualList.Update {
        val result = NNVirtualList.Update()
        if (virtualLists.isEmpty()) return result
        val top = (if (visibleTop.isNaN()) 0.0 else visibleTop) + shift
        val bottom = (if (visibleBottom.isNaN()) env.height + fixedBleed else visibleBottom) + shift
        val destination = scrollFlings[null]?.let { it.destination + shift } ?: Double.NaN
        updatingLists = true
        try {
            // a snapshot: a row a list builds can hold a virtual list of its own, whose sync adds it to `collectingLists`
            // (the same ArrayList: Edge's landing, ConcurrentModificationException at launch); it is updated next time.
            // iOS iterates a copy (a Swift array is a value).
            for (list in virtualLists.toList()) {
                val u = list.update(top + result.shift, bottom + result.shift, scrollDirection, deadline, WINDOW_AHEAD, WINDOW_BEHIND, destination)
                result.heightChanged = result.heightChanged || u.heightChanged
                result.shift += u.shift
                result.complete = result.complete && u.complete
                result.late += u.late
                if (u.shift != 0.0) anchorListShifts.add(list to u.shift) // (anchorAfterLayout)
            }
        } finally {
            updatingLists = false
        }
        return result
    }

    /** Scrolls by an anchoring correction: the next transaction carries it to main. */
    private fun applyVirtualShift(shift: Double) {
        if (shift == 0.0) return
        pendingScroll += shift
        if (!visibleTop.isNaN()) { visibleTop += shift; visibleBottom += shift }
    }

    // MARK: scroll anchoring across a resize

    /** The box chosen before a viewport resize and its document y then (CSS px): `anchorForResize`. */
    private var resizeAnchor: NNBox? = null
    private var resizeAnchorOwner: NNElement? = null
    private var resizeAnchorY = 0f

    /** Before the document lays out for a resized viewport (a rotation, a fold, a split-screen or freeform window):
     *  the box at the top of the page's visible part is chosen the way CSS Scroll Anchoring selects its anchor node
     *  (in document order the first box fully in view, descending through boxes partly in view; fixed and sticky
     *  boxes are not candidates, scroll containers are not descended into). The next transaction scrolls the page by
     *  how far its new layout moved it, so the content at the top stays at the top, as Chromium keeps it across a
     *  resize or a rotation. A page at its top is not anchored: it stays at its top. */
    fun anchorForResize() {
        resizeAnchor = null
        resizeAnchorOwner = null
        val rootBox = root?.box ?: return
        if (visibleTop.isNaN() || rootBox.isReleased) return
        val top = pageScrollTop()
        if (top <= 0.5f) return
        val (box, y) = anchorCandidate(rootBox, rootBox.layoutFrame[1], top, top + env.height.toFloat(), rows = true) ?: return
        resizeAnchor = box
        resizeAnchorOwner = box.owner
        resizeAnchorY = y
    }

    /** CSS Scroll Anchoring 1 §2.2's selection: in document order the first box entirely in view, descending into boxes
     *  partly in view; fixed and sticky boxes are not candidates, scroll containers are not descended into. `rows`: a
     *  virtual list's built rows are (a resize); else the list is one candidate (content changes: it anchors its own
     *  rows, NNVirtualList.update) and `overflow-anchor: none` boxes and what they hold are not candidates. */
    private fun anchorCandidate(scroller: NNBox, origin: Float, top: Float, bottom: Float, rows: Boolean): Pair<NNBox, Float>? {
        fun select(b: NNBox, oy: Float): Pair<NNBox, Float>? {
            for (c in if (rows && b.rowBoxes.isNotEmpty()) b.rowBoxes else b.items) {
                if (c.isReleased || c.layoutFrame[3] <= 0f) continue
                val s = c.owner?.style
                val position = s?.get(NNProp.position)?.keyword
                if (position == "fixed" || position == "sticky") continue
                if (!rows && s?.get(NNProp.overflowAnchor)?.keyword == "none") continue
                val y = oy + c.layoutFrame[1]
                val h = c.layoutFrame[3]
                if (y + h <= top || y >= bottom) continue
                if (y >= top && y + h <= bottom) return c to y
                if (!c.scrollsVertically && (rows || c.rowBoxes.isEmpty())) select(c, y)?.let { return it }
                return c to y
            }
            return null
        }
        return select(scroller, origin)
    }

    // MARK: scroll anchoring for content changes (CSS Scroll Anchoring 1, as Chrome; iOS: DOM/NNDocument+Anchoring.swift)

    /** One scroller's anchor (the page's or an overflow box's; iOS NNAnchor): the box, its element, the scroller's offset
     *  when it was chosen or last anchored (another: the scroller scrolled, a new walk) and its y in the scroller before
     *  this transaction's layout (NaN: nothing to anchor). */
    private class Anchor {
        var box: NNBox? = null
        var owner: NNElement? = null
        var top = -1f
        var before = Float.NaN
    }

    /** An overflow box scrolled away from its top and its anchor (iOS NNBoxAnchor); `offsetBefore`: its offset before
     *  this transaction's layout. */
    private class BoxAnchor { val anchor = Anchor(); var offsetBefore = 0f; var rangeBefore = 0f }

    /** The page's anchor (see `anchorBeforeLayout`), the viewport of the last layout (another: a resize, which
     *  `anchorForResize` anchors), whether the anchors were noted for this transaction, the overflow boxes' anchors. */
    private val pageAnchor = Anchor()
    private var anchorViewport = 0L
    private var anchorNoted = false
    private val boxAnchors = IdentityHashMap<NNBox, BoxAnchor>()
    /** Overflow boxes' anchoring scrolls for the next transaction (px; main scrolls them once their content is mounted). */
    private val pendingBoxScrolls = ArrayList<Pair<NNBox, Int>>()
    /** The page scrolls virtual lists did since the last anchoring (their own row anchoring, `updateVirtualLists`): a
     *  list's that is not the anchor moved the anchor with it already (it ends above it), so it is not anchored again. */
    private val anchorListShifts = ArrayList<Pair<NNVirtualList, Double>>()

    /** Before a layout: keeps the anchor while its scroller is still at `top` (only its y is read), else chooses one
     *  (§2.2) among the scroller's boxes in view between `top` and `bottom`; `origin`: the scroller's own y in the
     *  coordinates `top` is in (the page's root box: its layout y; an overflow box: 0, its content's). */
    private fun Anchor.take(scroller: NNBox, origin: Float, top: Float, bottom: Float) {
        val kept = box
        if (this.top == top && kept != null && !kept.isReleased && kept.owner === owner && kept.owner?.style?.get(NNProp.overflowAnchor)?.keyword != "none") {
            anchorY(kept, scroller, origin)?.let { before = it; return }
        }
        val (b, y) = anchorCandidate(scroller, origin, top, bottom, rows = false) ?: run { box = null; before = Float.NaN; return }
        box = b
        owner = b.owner
        this.top = top
        before = y
    }

    /** After the layout: how far the anchor moved in its scroller; null when nothing was noted or it left the scroller
     *  (into the fixed layer, a sheet, removed: dropped with no adjustment, as Chrome). A box replaced by a restyle is
     *  followed through its element. */
    private fun Anchor.moved(scroller: NNBox, origin: Float): Float? {
        val b0 = before
        if (b0.isNaN()) return null
        before = Float.NaN
        val chosen = box ?: return null
        val b = if (!chosen.isReleased && chosen.owner === owner) chosen else owner?.box?.takeIf { !it.isReleased } ?: run { box = null; return null }
        box = b
        val after = anchorY(b, scroller, origin) ?: run { box = null; return null }
        return after - b0
    }

    /** The box's y in its scroller: `origin` plus its layout offset in each box around it up to the scroller; null when
     *  it is no longer inside it. */
    private fun anchorY(box: NNBox, scroller: NNBox, origin: Float): Float? {
        var y = origin
        var b: NNBox? = box
        while (b != null && b !== scroller) { y += b.layoutFrame[1]; b = b.stickyParent }
        return if (b == null) null else y
    }

    /** Before a layout (`layout`), once per transaction: a scroller scrolled away from its top keeps what is in view in
     *  place when content above it changes size (pictures arriving without a size, a banner expanding, rows prepended).
     *  Every scroller has its own anchor: the page and each overflow box away from its top. */
    private fun anchorBeforeLayout(rootBox: NNBox) {
        if (anchorNoted) return
        anchorNoted = true
        val viewport = (env.width.toLong() shl 32) or env.height.toLong()
        val resized = viewport != anchorViewport
        anchorViewport = viewport
        if (scrollOffsets.isNotEmpty() || boxAnchors.isNotEmpty()) anchorBoxesBeforeLayout(resized)
        val top = pageScrollTop()
        // the page only (main reported where it is), scrolled, no finger on it, no resize, and `overflow-anchor: none` on
        // neither the root nor the body (§2.3: the viewport's scroller opts out)
        if (resized || restoringPreview || visibleTop.isNaN() || top <= 0.5f || pageTouched || resizeAnchor != null || !anchorsPage()) { pageAnchor.box = null; return }
        pageAnchor.take(rootBox, rootBox.layoutFrame[1], top, top + env.height.toFloat())
    }

    /** Overflow boxes away from their top (nn-core's copy of their offsets): each one's anchor, unless a finger is on the
     *  box (NNBox.touched; iOS: its scroll view isTracking), the viewport resized or the box opted out (§2.3). Not a carousel's (its offsets are its slides') nor a
     *  snap container's (it re-snaps itself: render/NNBoxView.setFrame). */
    private fun anchorBoxesBeforeLayout(resized: Boolean) {
        boxAnchors.keys.retainAll { s -> !s.isReleased && (scrollOffsets[s] ?: 0f) > 0.5f }
        for ((s, top) in scrollOffsets) {
            if (top <= 0.5f || s.isReleased || !anchorsBox(s)) continue
            val a = boxAnchors.getOrPut(s) { BoxAnchor() }
            a.offsetBefore = top
            a.rangeBefore = s.contentExtent[1] - s.layoutFrame[3]
            if (resized || s.touched || s.style?.get(NNProp.overflowAnchor)?.keyword == "none") { a.anchor.box = null; a.anchor.before = Float.NaN }
            else a.anchor.take(s, 0f, top, top + s.layoutFrame[3])
        }
    }

    private fun anchorsBox(s: NNBox): Boolean =
        (s.scrollsVertically || s.scriptAxes and 2 != 0) && s.owner?.props?.get("\$nnCarousel") == null &&
            (s.style?.get(NNProp.scrollSnapType)?.keyword ?: "none") == "none"

    /** Before a transaction (`emit`): each scroller scrolls by its anchor's move, which its scroll listeners hear. */
    private fun anchorAfterLayout(rootBox: NNBox?) {
        var listShift = 0.0
        for ((list, by) in anchorListShifts) if (list.container !== pageAnchor.owner) listShift += by
        anchorListShifts.clear()
        if (!anchorNoted) return
        anchorNoted = false
        if (boxAnchors.isNotEmpty()) anchorBoxesAfterLayout()
        if (pageAnchor.before.isNaN()) return
        if (rootBox == null) { pageAnchor.before = Float.NaN; pageAnchor.box = null; return }
        val moved = pageAnchor.moved(rootBox, rootBox.layoutFrame[1]) ?: return
        // less what the lists that are not the anchor scrolled the page by (a list above the anchor: its growth moved the
        // anchor, and the list scrolled the page by it); the anchor list's own correction stays (its top did not move)
        val shift = moved.toDouble() - listShift
        if (Math.abs(shift) >= 0.01) {
            applyVirtualShift(shift)
            pageScrollObserver?.invoke(this, false)
        }
        pageAnchor.top = pageScrollTop()
    }

    private fun anchorBoxesAfterLayout() {
        for ((s, a) in boxAnchors) {
            if (a.anchor.before.isNaN()) continue
            val moved = a.anchor.moved(s, 0f) ?: continue
            val now = scrollOffsets[s] ?: continue
            val to = NNScrollMath.anchoredOffset(a.offsetBefore.toDouble(), now.toDouble(), moved.toDouble(),
                a.anchor.box?.rowBoxes?.isNotEmpty() == true, (s.contentExtent[1] - s.layoutFrame[3]).toDouble(), a.rangeBefore.toDouble()).toFloat()
            val px = Math.round(to * density) - Math.round(now * density)
            if (px != 0) {
                // nn-core's copy now (scrollTop reads it), where main's view lands (whole px); main scrolls it after the mount
                scrollOffsets[s] = (Math.round(now * density) + px) / density
                pendingBoxScrolls.add(s to px)
            }
            a.anchor.top = scrollOffsets[s] ?: to
        }
    }

    /** A virtual list's row anchoring in the overflow box `s` around it (NNVirtualList.update): nn-core's offset now, main
     *  scrolls by the whole px after the mount, as an anchoring scroll. */
    internal fun shiftBoxScroll(s: NNBox, by: Double) {
        val now = scrollOffsets[s] ?: 0f
        val px = Math.round((now + by) * density).toInt() - Math.round(now * density)
        if (px == 0) return
        scrollOffsets[s] = (Math.round(now * density) + px) / density
        pendingBoxScrolls.add(s to px)
    }

    /** `overflow-anchor` of the root and the body: `none` turns the page's anchoring off. */
    private fun anchorsPage(): Boolean {
        val r = root ?: return false
        if (r.style?.get(NNProp.overflowAnchor)?.keyword == "none") return false
        return r.children.firstOrNull { it.tag == "body" }?.style?.get(NNProp.overflowAnchor)?.keyword != "none"
    }

    /** The document y of `box` (CSS px): its offset in each box around it up to the root's. */
    private fun documentY(box: NNBox): Float {
        var y = 0f
        var b: NNBox? = box
        while (b != null) { y += b.layoutFrame[1]; b = b.stickyParent }
        return y
    }

    /** After the layout for the resized viewport (in `emit`): the page scrolls by how far the anchor moved. */
    private fun applyResizeAnchor(rootBox: NNBox?) {
        val chosen = resizeAnchor ?: return
        resizeAnchor = null
        val owner = resizeAnchorOwner
        resizeAnchorOwner = null
        if (rootBox == null) return
        // the box may have been replaced (an element restyled into another kind of box): its element's box now
        val box = if (!chosen.isReleased) chosen else owner?.box?.takeIf { !it.isReleased } ?: return
        var b: NNBox? = box
        while (b != null && b !== rootBox) b = b.stickyParent
        if (b == null) return // no longer in the page (gone into the fixed layer, a sheet)
        val shift = (documentY(box) - resizeAnchorY).toDouble()
        android.util.Log.i("NNResize", "anchor <${box.owner?.tag}> \"${box.owner?.textContent?.trim()?.take(24) ?: ""}\" at ${"%.1f".format(resizeAnchorY)} -> " +
            "${"%.1f".format(documentY(box))} css: the page scrolls by ${"%.1f".format(shift)}")
        if (Math.abs(shift) >= 0.5) applyVirtualShift(shift)
    }

    /** After a flush: the rows beyond the visible ones are built on the next turn of nn-core, after the transaction. */
    private fun scheduleVirtualFill() {
        if (virtualLists.isEmpty() || fillScheduled) return
        fillScheduled = true
        schedule(Runnable {
            fillScheduled = false
            refreshVirtualLists()
        })
    }

    /** Builds rows for the current visible rect (the visible ones whatever it costs, the others for [FILL_BUDGET_NS]),
     *  lays the document out again if a list's height changed, and posts the transaction. */
    private fun refreshVirtualLists() {
        val box = lastRootBox ?: return
        if (root?.box !== box || box.isReleased) return
        val start = System.nanoTime()
        if (pageAnchor.before.isNaN()) anchorListShifts.clear() // (the layout below anchors them)
        val update = updateVirtualLists(0.0, start + FILL_BUDGET_NS)
        if (dev.nextnative.app.NNDiagnostics.ON && flushTrace && update.late > 0) android.util.Log.i("NNVirtual", "late=${update.late} ms=${"%.2f".format((System.nanoTime() - start) / 1e6)}")
        if (update.heightChanged) layout(box, update.shift) else applyVirtualShift(update.shift)
        // a row built here is a query container laid out for the first time: its dependents restyle (the flush emits)
        if (updateQueryContainers()) flush()
        else if (pendingMount.isNotEmpty() || pendingScroll != 0.0 || released.isNotEmpty() || pendingBoxScrolls.isNotEmpty()) emit(box)
        if (!update.complete) scheduleVirtualFill()
    }

    /** While styles resolve: an element becomes a virtual list when its children form one, and stops being one when it
     *  no longer lays them out as a single column of blocks. `restyled`: the container's style changed in this pass, so
     *  a list that did not fit (or was dissolved) may fit again. */
    private fun checkVirtual(el: NNElement, restyled: Boolean) {
        val s = el.style ?: return
        val list = el.virtual
        if (list?.scrollsItself == true) return // checked after child styles resolve
        if (list != null) {
            if (list.staysEnabled(el, styles, s.native[NNVirtualList.PROPERTY]?.lowercase()) && list.fits(s, styles, env)) {
                if (!list.logged) { list.logged = true; NNVirtualList.log(el, list.rowCount, made = list.reason) }
                return
            }
            if (!list.logged) NNVirtualList.unfit(el, list.rowCount, list.reason)
            list.dissolve()
            el.virtual = null
            el.listCheckedCount = el.listRows.size
            for (c in el.children) markSubtreeDirty(c)
            return
        }
        if (s[NNProp.overflowY].keyword.let { it == "auto" || it == "scroll" }) return
        val count = if (virtualization) el.listRows.size else 0
        if (!virtualization || (el.listCheckedCount == count && !restyled)) return
        el.listCheckedCount = count
        val reason = NNVirtualList.isList(el, s, styles, env) ?: return
        val candidate = NNVirtualList(el, this, NNVirtualList.Source.Elements)
        if (!candidate.fits(s, styles, env)) return NNVirtualList.unfit(el, count, reason)
        candidate.reason = reason
        candidate.logged = true
        NNVirtualList.log(el, count, made = reason)
        el.virtual = candidate
        // Rows laid out before (a short list that grew) keep no boxes: only the rows near the viewport get them back.
        fun dropBoxes(e: NNElement) {
            if (e.box != null) dropBox(e)
            for (c in e.children) dropBoxes(c)
        }
        for (c in el.children) dropBoxes(c)
    }

    private fun checkScrollBox(el: NNElement, s: NNComputedStyle) {
        val old = el.virtual
        if (old != null && !old.scrollsItself) return
        val count = el.children.size
        if (old == null && (count < NNVirtualList.SCROLL_THRESHOLD || el.box != null && el.listCheckedCount == count)) return
        el.listCheckedCount = count
        val list = old ?: NNVirtualList(el, this, NNVirtualList.Source.Elements, scrollsItself = true)
        val enabled = count >= NNVirtualList.SCROLL_THRESHOLD && list.fits(s, styles, env) &&
            NNVirtualList.policy(el, styles, s.native[NNVirtualList.PROPERTY]?.lowercase()) {
                NNVirtualList.declared(el.children.first(), styles, env)
            } !is NNVirtualList.Choice.Off && list.rowsDefinite()
        if (enabled == (old != null)) return
        markNeedsSync(el)
        if (enabled) {
            fun drop(e: NNElement) {
                if (e.box != null) dropBox(e)
                for (child in e.children) drop(child)
            }
            for (child in el.children) drop(child)
            el.virtual = list
        } else {
            list.dissolve()
            el.virtual = null
        }
    }

    /** Compute CSS for a potential keyboard stop without allocating layout boxes for hidden rows. */
    internal fun resolveRowStyles(row: NNElement, container: NNElement, force: Boolean) {
        val cs = container.style ?: return
        // a row built on a scroll before the flush that an insert queued: the inserted parents' structural siblings are
        // marked first (they are marked once per flush otherwise), so the row matches its current structure
        if (structuralChanged.isNotEmpty()) restyleStructuralChildren()
        // a row built in a later flush than the list's first rows takes no starting style (lateRows)
        val wereLate = lateRows
        container.virtual?.takeIf { styles.hasStarting }?.let { list ->
            if (list.firstRound < 0) list.firstRound = round
            lateRows = list.firstRound != round
        }
        try { resolveStyles(row, container.cascadeStyle, cs.display, force, container.childContainers ?: NNContainers()) } finally { lateRows = wereLate }
    }

    /** Styles, boxes and Yoga styles of one list row, as `syncItems` handles a block-level child of `container`. Returns
     *  the row's box (null: `display: none`). */
    internal fun syncRow(row: NNElement, container: NNElement, force: Boolean): NNBox? {
        invalidateMeasuredFrame()
        val cs = container.style ?: return null
        resolveRowStyles(row, container, force)
        val s = row.style ?: return null
        if (s.display == "none") return null
        val box = ensureBox(row)
        // a list item's marker counts among all the rows (numberListItems for lists that are not virtual)
        if (row.markerStyle != null) container.virtual?.ordinal(row)?.let { n ->
            if (n != row.listOrdinal) { row.listOrdinal = n; box.textDirty = true }
        }
        val (place, definite) = placement(s, cs, true)
        sync(row, box, place, definite)
        return box
    }

    /** Builds one row of a lazily rendered server list into `container`, before `before`. */
    internal fun buildRow(node: dev.nextnative.model.NNNode, container: NNElement, before: NNElement?): NNElement? =
        NNTreeRenderer(this).buildRow(node, container, before)

    /** `vertical-align` of an inline-block alone on its line (Blink's values, as iOS's NNLineBox.align): the box's
     *  baseline raised (baseline, sub, super, lengths, percentages), its middle at the parent's x-height, its top at the
     *  parent's ascent (text-top), its bottom at its descent (text-bottom), or at the line box's top or bottom. */
    private fun lineAlign(item: NNBox, st: NNComputedStyle, parent: NNComputedStyle) {
        val (kind, value) = dev.nextnative.text.NNInlineContent.verticalAlign(st, parent, fonts)
        item.lineAlign = kind
        item.lineAlignValue = value
    }

    /** A <body> whose background is the canvas's (CSS Backgrounds 3 §2.11.2: the root has none): CSS paints it on the
     *  canvas, below the root's negative z-index layer, and not on the body's own box (NNPaint: as the root). The root
     *  <html> is the document's, or the one a root layout under a dynamic segment renders (`app/[lang]/layout.tsx`):
     *  inside the screen's own html and body, through `display: contents` segments. */
    internal fun paintsCanvas(el: NNElement?): Boolean {
        if (el == null || el.tag != "body") return false
        val html = el.parent ?: return false
        if (html.tag != "html" || paintsBackground(html)) return false
        if (contained(el) || contained(html)) return false // CSS Contain 2 §3: any type stops the propagation (as overflow's)
        if (boxless(el)) return false // a body with no box (display: contents / none) has no background to give (the Swift twin's)
        var e = html.parent
        while (e != null) {
            if (!(e.style?.display == "contents" || (e.tag == "body" || e.tag == "html") && !paintsBackground(e))) return false
            e = e.parent
        }
        return true
    }
    private fun contained(el: NNElement): Boolean = el.style?.let { it.display != "none" && it.containment() != 0 } ?: false
    private fun boxless(el: NNElement): Boolean = el.style?.display.let { it == "contents" || it == "none" }
    private fun paintsBackground(el: NNElement): Boolean {
        val s = el.style ?: return false
        return (s[NNProp.backgroundColor].color?.a ?: 0.0) > 0.0 || !(s[NNProp.backgroundImage].list ?: emptyList()).isEmpty()
    }

    /** The page's `overscroll-behavior` bits (NNPaint.overscrollBits): the root's, its y axis the body's when the root's
     *  is `auto` (apps write Tailwind's `overscroll-none` on `<body>`; Chrome reads the root only). iOS
     *  NNScreenController.pageOverscrollY. */
    private fun pageOverscroll(): Int {
        val r = root ?: return 0
        val own = r.style?.let { NNPaint.overscrollBits(it) } ?: 0
        if (own and 96 != 0) return own
        val body = r.children.firstOrNull { it.tag == "body" }?.style ?: return own
        return own or (NNPaint.overscrollBits(body) and 96)
    }

    /** The element whose background images the canvas paints (CSS Backgrounds 3 §2.11.2): the root's, else a <body>'s
     *  whose background propagates (`paintsCanvas`); null when neither has an image (most apps: the canvas color only).
     *  The root box paints them over the whole canvas (NNBox.geometry), the element's own box none (iOS: NNCanvasView). */
    internal fun canvasBackground(): NNElement? {
        val root = root ?: return null
        val rs = root.style ?: return null
        if (dev.nextnative.render.NNBackgroundDraw.paints(rs)) return root
        val body = root.children.firstOrNull { it.tag == "body" } ?: return null
        val bs = body.style ?: return null
        return if (dev.nextnative.render.NNBackgroundDraw.paints(bs) && paintsCanvas(body)) body else null
    }

    /** The canvas where neither the root nor the body paints one: the root's used color scheme's `Canvas` (CSS Color
     *  Adjust 1 §2.2): white unless the page opts into dark (`color-scheme: dark` on the root, or `light dark` in dark
     *  mode), then Chrome's rgb(18, 18, 18); a page without color-scheme stays light in dark mode, as in Chrome. */
    val defaultCanvas: NNColor
        get() = if (root?.style?.let { NNStyleResolver.usesDark(it, env) } == true) NNColor(18 / 255.0, 18 / 255.0, 18 / 255.0) else NNColor.white

    /** The root's clip-path clips the canvas it paints too (the canvas background is the root's, Backgrounds 3 §2.11.2;
     *  as Chrome: WPT clip-path-document-element): the root box paints the canvas colour inside its clip (NNBox.geometry)
     *  and the window shows the UA's canvas around it (`canvasColor` null). (NNDocument.swift's rootClipsCanvas.) */
    val rootClipsCanvas: Boolean
        get() = (root?.style?.get(NNProp.clipPath) as? NNStyleValue.Keyword)?.value?.let { it != "none" && !it.startsWith("url(") } == true

    /** The canvas color (CSS background propagation: `html`, else `body`); null under a root clip-path. */
    val canvasColor: NNColor?
        get() = if (rootClipsCanvas) null else propagatedCanvasColor

    val propagatedCanvasColor: NNColor?
        get() {
            val root = root ?: return null
            root.style?.get(NNProp.backgroundColor)?.color?.let { if (it.a > 0) return it }
            if (contained(root)) return null
            val body = root.children.firstOrNull { it.tag == "body" } ?: return null
            return if (contained(body) || boxless(body)) null else body.style?.get(NNProp.backgroundColor)?.color
        }

    /** `shift`: rows above the visible ones already changed height by this much (see `updateVirtualLists`). */
    /** The C++ grid pilot's warm bench (NNGridCpp.afterLaunch): every grid dirty, then the page laid out again; the
     *  number of grids. nn-core. */
    internal fun relayoutGridsForBench(): Int {
        val rootBox = lastRootBox ?: return 0
        var n = 0
        fun mark(b: NNBox) { if (b.kind == NNBox.Kind.GRID) { NNYogaNative.markDirty(b.yoga); n++ }; b.items.forEach { mark(it) } }
        mark(rootBox)
        layout(rootBox)
        return n
    }

    /** The cache bench: one grid in the middle of the page and the grids around it dirty
     *  (as a sync of a change inside it marks them), then the page laid out again; returns the grids marked. */
    internal fun relayoutOneGridForBench(): Int {
        val rootBox = lastRootBox ?: return 0
        val grids = ArrayList<NNBox>()
        fun collect(b: NNBox) { if (b.kind == NNBox.Kind.GRID) grids.add(b); b.items.forEach { collect(it) } }
        collect(rootBox)
        if (grids.isEmpty()) return 0
        var n = 0
        var e: NNElement? = grids[grids.size / 2].owner
        while (e != null) { e.box?.let { if (it.kind == NNBox.Kind.GRID) { NNYogaNative.markDirty(it.yoga); n++ } }; e = e.parent }
        layout(rootBox)
        return n
    }

    /** The incremental bench: one card's text changes: the first text item of
     *  the grid in the middle of the page turns dirty (as new text would), then it and the grids around it, then the
     *  page is laid out again; returns the boxes marked (0: no such item). */
    internal fun relayoutOneTextForBench(): Int {
        val rootBox = lastRootBox ?: return 0
        val grids = ArrayList<NNBox>()
        fun collect(b: NNBox) { if (b.kind == NNBox.Kind.GRID) grids.add(b); b.items.forEach { collect(it) } }
        collect(rootBox)
        val grid = grids.getOrNull(grids.size / 2) ?: return 0
        val text = grid.items.firstOrNull { it.kind == NNBox.Kind.TEXT && it.items.isEmpty() } ?: return 0
        NNYogaNative.markDirty(text.yoga)
        var n = 1
        var e: NNElement? = grid.owner
        while (e != null) { e.box?.let { if (it.kind == NNBox.Kind.GRID) { NNYogaNative.markDirty(it.yoga); n++ } }; e = e.parent }
        layout(rootBox)
        return n
    }

    /** A flush's layout: the root's, then again while what Yoga cannot resolve in one layout settles. */
    private fun layoutPhase(box: NNBox) {
        val t0 = System.nanoTime()
        try {
            releaseFlexShares() // (resolveFlexShares gives them again after the layout)
            layout(box)
            // a fieldset's top padding met its rendered legend's height; a min-width from its legend (legendMinWidth) changes
            // the legend's lines, so its height: once more then
            for (pass in 0 until 2) if (resolveLegends()) layout(box) else break
            if (resolveFlexShares()) layout(box) // a content-sized row's flexible items share its width (NNFlexShares.kt)
            // a calc(% + px) length met its containing block's new size; a nested one (a `calc(80% - 3px)` top in an
            // `h-[calc(100%-16px)]` box, the chart library) meets its block's size only in the pass after the block's
            for (pass in 0 until 3) if (resolveMixedLengths()) { sheets.layout(); layout(box) } else break
            if (resolvePercentMinimums()) layout(box) // a percentage-width flex item's minimum met its container's width
            if (resolveTableMinimums()) layout(box) // a table's percentage min-width met its containing block's width
            if (resolveTableHeights()) layout(box) // a table box shorter than its rows (stretched in a short flex row)
            for (pass in 0 until 3) { if (!resolveLineClamps()) break; layout(box) } // a line-clamp over block children (a discarded box shown again: once more)
            if (resolveRatioMinimums()) layout(box) // an aspect-ratio box's minimum height from its laid-out width
            // a min-/max-height: min-content | max-content | fit-content from the content (again while one changed: nested limits)
            for (pass in 0 until 4) { val r = resolveIntrinsicHeights(); if (r == 0) break; layout(box); if (r == 1) break }
            // percentage heights against a stretched or flexed item's laid-out height (an inner level after the outer one)
            var deferred = false
            for (pass in 0 until 6) { if (!resolveDeferredHeights()) break; layout(box); deferred = true }
            // a stretch or calc(% + px) length whose containing block such a percentage height sized only now (WPT
            // stretch/cache-miss-002: `height: stretch` in an `inset: 0` box of an `h-full` child of a flexed column item)
            if (deferred && resolveMixedLengths()) { sheets.layout(); layout(box) }
            // atomic inlines' percentage heights met their block's height from layout (a stretched flex item's…)
            if (resolveAtomicBlockHeights(again = false)) {
                layout(box)
                if (resolveAtomicBlockHeights(again = true)) layout(box)
            }
            for (pass in 0 until 3) { if (!resolveRatioContents()) break; layout(box) } // an aspect-ratio box over percentage children as tall as its content
        } finally { if (dev.nextnative.app.NNDiagnostics.ON) { NNLayoutBench.phaseMs += (System.nanoTime() - t0) / 1e6; NNLayoutBench.phases++ } }
    }

    /** The layout bench (NNLayoutBench.afterLaunch): every measured box dirty (`all`), else one text box in the middle
     *  of the page, then a flush's layout phase without a sync; the boxes marked (0: none). nn-core. */
    internal fun relayoutForBench(all: Boolean): Int {
        val rootBox = lastRootBox ?: return 0
        val measured = ArrayList<NNBox>()
        fun collect(b: NNBox) { if (b.kind != NNBox.Kind.CONTAINER && b.kind != NNBox.Kind.TABLE_PART) measured.add(b); b.items.forEach { collect(it) } }
        collect(rootBox)
        val marked = if (all) measured else listOfNotNull(measured.filter { it.kind == NNBox.Kind.TEXT }.let { it.getOrNull(it.size / 2) })
        if (marked.isEmpty()) return 0
        for (b in marked) NNYogaNative.markDirty(b.yoga)
        restoreDeferredHeights()
        layoutPhase(rootBox)
        return marked.size
    }

    private fun layout(rootBox: NNBox, shift0: Double = 0.0) {
        lastRootBox = rootBox
        anchorBeforeLayout(rootBox)
        if (tableBoxes.isNotEmpty() || gridBoxes.isNotEmpty()) dirtyContainersOfDirtyParts() // (cells' / grid items' Yoga trees changed after the last layout)
        NNGridCpp.document = java.lang.ref.WeakReference(this)
        // absolute boxes with no containing block below the root: the initial containing block, the viewport's height
        // (CSS 2.1 §10.1; a static root only: Yoga's STEP 11), not the root's content height
        NNYogaNative.set(rootBox.yoga, 17, 0, if (env.height > 0) env.height.toFloat() else Float.NaN) // (unknown: the root's own)
        var shift = shift0
        for (pass in 0 until 4) { // virtual lists measure the rows each pass reveals; their heights settle within a few passes
            // Undefined owner height: the root grows with its content; its % heights were resolved against the viewport.
            // one pass: nothing changes between the layout and the application of its frames (NNGridCpp.pass)
            var bottom = NNGridCpp.pass { NNYogaNative.calculate(rootBox.yoga, env.width.toFloat(), Float.NaN); rootBox.applyLayout() }
            // inline-blocks alone on their line sit on the baseline of a line box that holds the container's strut:
            // their baselines are known once laid out, then their margins take up the line box around them and Yoga runs
            // again
            if (pass == 0 && inlineBlocks.isNotEmpty()) {
                val lines = NNIntrinsic.LineAlignment(inlineBlocks)
                while (lines.next()) {
                    bottom = NNGridCpp.pass { NNYogaNative.calculate(rootBox.yoga, env.width.toFloat(), Float.NaN); rootBox.applyLayout() }
                }
            }
            // floats placed, the flow making room for them: laid out again until nothing moves (a few passes; dom/NNFloats)
            if (pass == 0 && !floats.isEmpty) {
                for (round in 0 until 6) {
                    if (!floats.run()) break
                    bottom = NNGridCpp.pass { NNYogaNative.calculate(rootBox.yoga, env.width.toFloat(), Float.NaN); rootBox.applyLayout() }
                }
            }
            contentWidth = env.width.toFloat()
            contentHeight = maxOf(bottom, rootBox.layoutFrame[3])
            val update = updateVirtualLists(shift, 0)
            shift += update.shift
            if (!update.heightChanged) break
        }
        // aligned (or belonging to list rows, which align their own in NNVirtualList.ensure): none may outlive this pass,
        // a recycled row's boxes are freed
        inlineBlocks.clear()
        positioning.layoutFixed(env.width.toFloat(), env.height.toFloat(), fixedBleed)
        stacking.update(density, positioning.raised) // boxes painted in an ancestor's stacking context: mounted there
        delegate?.didLayout(this)
        applyVirtualShift(shift)
    }

    internal fun inlineBlockCount(): Int = inlineBlocks.size

    /** The inline-blocks collected from `mark` on (a virtual list row's, which aligns them once it is laid out): they
     *  leave the document's list, whose boxes are aligned after the page's layout. */
    internal fun takeInlineBlocks(mark: Int): List<NNBox> {
        if (inlineBlocks.size <= mark) return emptyList()
        val tail = inlineBlocks.subList(mark, inlineBlocks.size)
        val taken = ArrayList(tail)
        tail.clear()
        return taken
    }

    /** Runs `block` as part of a list update: rows it builds schedule no flush (a table sampling rows for its columns). */
    internal fun <T> duringListUpdate(block: () -> T): T {
        val was = updatingLists
        updatingLists = true
        try { return block() } finally { updatingLists = was }
    }

    /** The element whose timeline `name` refers to from `element`, as Chrome 158 looks it up: the element's own or an
     *  ancestor's, else, at the nearest ancestor whose `timeline-scope` names it (or `all`), the one element declaring it
     *  among that ancestor's descendants (a descendant scoping the name hides its subtree); none or several there, or no
     *  such ancestor: inactive (null). iOS twin: NNBoxAnimations.namedTimeline. */
    private fun namedTimeline(name: String, element: NNElement): NNElement? {
        fun declares(e: NNElement) = e.style?.get(NNProp.scrollTimelineName)?.keyword == name || e.style?.get(NNProp.viewTimelineName)?.keyword == name
        fun scopes(e: NNElement): Boolean {
            val v = e.style?.get(NNProp.timelineScope)
            return v?.keyword == "all" || (v as? NNStyleValue.Lst)?.items?.any { it.keyword == name } == true
        }
        var e: NNElement? = element
        while (e != null) {
            if (declares(e)) return e
            if (scopes(e)) {
                val found = ArrayList<NNElement>()
                fun visit(n: NNElement) { for (c in n.children) if (!scopes(c) && found.size < 2) { if (declares(c)) found.add(c); visit(c) } }
                visit(e)
                return found.singleOrNull()
            }
            e = e.parent
        }
        return null
    }

    /** A scroll-driven animation's scroller for `element` (`["scroll", scroller, axis]`, `["view", axis, insets…]` or a
     *  timeline name): the page's (`root`; `nearest` / `view()` without an overflow box around it, or from a fixed box:
     *  null), an overflow box's (`self`, the nearest ancestor's), or the named timeline's (namedTimeline): a
     *  `scroll-timeline`'s own box (<html>'s: the page), a `view-timeline` subject's nearest; a view timeline also
     *  carries its subject and insets (`auto`: the scroller's scroll-padding); null when inactive. iOS twin:
     *  NNBoxAnimations.progress(_:of:). */
    private fun scrollTimeline(timeline: NNStyleValue, element: NNElement, start: NNStyleValue?, end: NNStyleValue?): NNScrollTimeline? {
        fun scrolls(e: NNElement): Boolean = e.style?.let { s ->
            listOf(NNProp.overflowX, NNProp.overflowY).any { s[it].keyword == "auto" || s[it].keyword == "scroll" } } == true
        fun fixed(e: NNElement) = e.style?.get(NNProp.position)?.keyword == "fixed"
        fun nearest(from: NNElement): NNElement? {
            var e = if (fixed(from)) null else from.parent
            while (e != null && !scrolls(e) && !fixed(e)) e = e.parent
            return e?.takeIf { scrolls(it) }
        }
        // a view timeline: its scroller, the subject and its insets (`auto`: the scroller's or the root's scroll-padding)
        fun view(subject: NNElement, axis: String, insets: List<NNStyleValue>): NNScrollTimeline? {
            val sc = nearest(subject)
            val vertical = axis == "block" || axis == "y"
            var root = element
            while (true) root = root.parent ?: break
            val pad = (sc ?: root).style
            fun inset(k: Int): NNStyleValue {
                val v = insets.getOrNull(k) ?: NNStyleValue.Keyword("auto")
                if (v.keyword != "auto") return v
                val p = if (vertical) (if (k == 0) NNProp.scrollPaddingTop else NNProp.scrollPaddingBottom) else (if (k == 0) NNProp.scrollPaddingLeft else NNProp.scrollPaddingRight)
                return pad?.get(p)?.takeIf { it is NNStyleValue.Num || it is NNStyleValue.Percent } ?: NNStyleValue.Num(0.0)
            }
            return NNScrollTimeline(if (sc == null) null else sc.box ?: return null, vertical, start, end, subject, inset(0), inset(1))
        }
        val name = timeline.keyword
        if (name != null) { // a scroll timeline before a view timeline of the same name
            val found = namedTimeline(name, element) ?: return null
            val fs = found.style
            if (fs?.get(NNProp.scrollTimelineName)?.keyword != name)
                return view(found, fs?.get(NNProp.viewTimelineAxis)?.keyword ?: "block", (fs?.get(NNProp.viewTimelineInset) as? NNStyleValue.Lst)?.items ?: emptyList())
            val axis = fs?.get(NNProp.scrollTimelineAxis)?.keyword ?: "block"
            val box = if (found.parent == null) null else if (scrolls(found)) found.box ?: return null else return null
            return NNScrollTimeline(box, axis == "block" || axis == "y", start, end)
        }
        val l = (timeline as? NNStyleValue.Lst)?.items ?: return null
        if (l.size == 4 && l[0].keyword == "view") return view(element, l[1].keyword ?: "block", l.subList(2, 4))
        if (l.size != 3) return null
        val axis = l[2].keyword ?: "block"
        val box = when (l[1].keyword) {
            "root" -> null
            "self" -> if (scrolls(element)) element.box ?: return null else return null
            else -> nearest(element)?.box
        }
        return NNScrollTimeline(box, axis == "block" || axis == "y", start, end)
    }

    /** The boxes whose animations follow a timeline by name, and the elements the names resolved to (null: none). A
     *  flush that changes a box declaring or scoping timeline names (a subject replaced or removed, a name declared or
     *  dropped by a class change) looks them up again and animates the boxes whose lookups changed: their own styles did
     *  not change (iOS: NNBoxAnimations.timelineNamesChanged after such a flush). */
    private val namedFollowers = java.util.WeakHashMap<NNBox, List<NNElement?>>()

    /** The elements a style's named animation timelines resolve to from `e`, in order; null when it names none. */
    private fun namedSubjects(s: NNComputedStyle, e: NNElement): List<NNElement?>? {
        val names = s[NNProp.animationTimeline].list?.mapNotNull { v -> v.keyword?.takeIf { it != "auto" && it != "none" } }
        return if (names.isNullOrEmpty()) null else names.map { namedTimeline(it, e) }
    }

    /** Before a transaction: the named-timeline followers whose lookups a changed declaration moved get animated again. */
    private fun recheckNamedTimelines() {
        if (namedFollowers.isEmpty()) return
        fun declares(st: NNComputedStyle?) = st != null && listOf(NNProp.viewTimelineName, NNProp.scrollTimelineName, NNProp.timelineScope)
            .any { p -> st[p].let { it !is NNStyleValue.Keyword || it.value != "none" } }
        if (pendingMount.none { declares(it.style) || declares(it.mountedStyle) } && released.none { declares(it.mountedStyle) }) return
        for ((b, was) in namedFollowers.entries.toList()) {
            val e = b.owner ?: continue
            val st = b.style ?: continue
            if (b.isReleased) continue
            val now = namedSubjects(st, e)
            if (now == null || now.size != was.size || now.indices.any { now[it] !== was[it] }) b.mark(NNBox.MOUNT_GEOMETRY)
        }
    }

    /** The box's keyframe animations and the transitions this flush starts (dom/NNAnimations). */
    private fun animate(op: NNMountOp, box: NNBox, d: Float, now: Long) {
        val s = box.style ?: return
        val w = box.layoutFrame[2] * d
        val h = box.layoutFrame[3] * d
        val context = dev.nextnative.render.NNTransform.context(box) // the parent's perspective / 3D context
        val owner = box.owner
        val named = owner?.let { namedSubjects(s, it) }
        if (named != null) namedFollowers[box] = named else if (namedFollowers.isNotEmpty()) namedFollowers.remove(box)
        val set = NNAnimations.keyframes(s, styles, w, h, d, owner?.holdsAnimationEnd == true, context,
            owner?.let { e -> { tl, start, end -> scrollTimeline(tl, e, start, end) } })
        // an element an island committed over the launch's kept render: its first animations run on that render's clock
        // (js/NNLaunchSnapshot), so its entrance goes on where the kept elements' was
        if (owner != null && owner.animationStart >= 0) {
            if (set != null && box.animations == null) for (t in set.timelines) if (t.scroll == null) t.startNanos = owner.animationStart
            owner.animationStart = -1
        }
        box.animations = if (set != null && set.sameAs(box.animations)) box.animations else set
        op.animations = box.animations
        // a recycled row's box shows another element now: nothing to transition from, and what ran on its view stops
        val recycled = box.mountedStyle != null && box.mountedOwner !== box.owner
        if (recycled) { box.mountedStyle = null; box.transitions = null }
        var old = box.mountedStyle
        // first rendered (new, or shown again after `display: none`): its transitions run from its starting style
        // (CSS Transitions 2 §3.3; startingStyle), whatever the box showed before
        var fromStart = false
        box.owner?.let { el -> el.startingStyle?.let { old = it; el.startingStyle = null; fromStart = true } }
        if (recycled) op.transitions = arrayOfNulls<NNTrack>(NNTrack.KINDS).also { it.fill(NNTrack.CANCEL) }
        // a box never on screen has nothing to transition from (and nothing running)
        if (box.transitions != null || old != null && NNAnimations.transitions(s)) {
            val state = box.transitions ?: NNBoxTransitions().also { box.transitions = it }
            NNAnimations.transitions(state, old?.let { NNAnimations.Snapshot(it, w, h, d, context) }, NNAnimations.Snapshot(s, w, h, d, context),
                box.mountedW != w || box.mountedH != h, now, atFrame = fromStart, fresh = fromStart)?.let { t ->
                op.transitions = op.transitions?.let { c -> Array(NNTrack.KINDS) { t[it] ?: c[it] } } ?: t
            }
            if (state.idle(now)) box.transitions = null
        }
        box.mountedStyle = s
        box.mountedOwner = box.owner
        box.mountedW = w
        box.mountedH = h
    }

    /** Motion's drag: the box's element's spec (with its transform-origin) for main, when it has or had one. */
    private fun dragOp(box: NNBox, op: NNMountOp) {
        val el = box.owner
        val spec = if (el != null && (el.props["\$drag"] != null || el.props["\$mv"] != null)) NNDragSpec.of(el, this) else null
        if (spec == null && box.dragMounted == null) return
        val s = box.style
        val w = box.layoutFrame[2].toDouble()
        val h = box.layoutFrame[3].toDouble()
        val o = s?.get(NNProp.transformOrigin)?.list ?: emptyList()
        val ox = if (o.size >= 2) dev.nextnative.render.NNTransform.length(o[0], w) else w / 2
        val oy = if (o.size >= 2) dev.nextnative.render.NNTransform.length(o[1], h) else h / 2
        val around = if (s != null && (s[NNProp.rotate].number != null || s[NNProp.scale].list != null))
            dev.nextnative.render.NNTransform.matrix(s, w.toFloat(), h.toFloat(), 1f, emptyList())?.takeIf { kotlin.math.abs(it[0] * it[4] - it[1] * it[3]) > 1e-9f } else null
        val mounted = spec?.withOrigin(ox.toFloat(), oy.toFloat(), around)
        box.dragMounted = mounted
        op.drag = mounted
        op.dragSet = true
    }

    /** Turns the boxes that changed into one transaction for main. */
    private fun emit(rootBox: NNBox?) {
        mountHeld = holdEmit
        if (holdEmit) return // the boxes stay in pendingMount for the next flush's transaction
        applyResizeAnchor(rootBox)
        anchorAfterLayout(rootBox)
        recheckNamedTimelines()
        val d = density
        val now = System.nanoTime()
        val ops = ArrayList<NNMountOp>(pendingMount.size)
        for (box in pendingMount) {
            if (box.isReleased || box.releasing) { box.mountFlags = 0; continue }
            val f = box.mountFlags
            box.mountFlags = 0
            val op = NNMountOp(box)
            // A re-host can empty a clip or return its child without changing either style.
            if (f and NNBox.MOUNT_PAINT != 0 || f and NNBox.MOUNT_CHILDREN != 0 && box.style?.get(NNProp.overflowX)?.keyword == "clip") {
                op.paint = box.paint()
                // an overlay's backdrop or modal viewport takes the touches over the page (no scrolling under it)
                val part = box.owner?.props?.get("\$nnPart")?.string
                op.takesTouches = takesOverlayTouches(part) && op.paint?.pointerEventsNone != true
            }
            if (f and NNBox.MOUNT_FRAME != 0 || f and NNBox.MOUNT_PAINT != 0) {
                op.frame = box.pixelFrame(d)
                if (box.paintHost != null) op.frame?.let { f -> // re-hosted (dom/NNStacking): in its host's coordinates
                    f[0] += box.hostOffset[0]; f[2] += box.hostOffset[0]; f[1] += box.hostOffset[1]; f[3] += box.hostOffset[1]
                    op.hostShift = intArrayOf(box.hostOffset[0], box.hostOffset[1])
                }
                op.extent = intArrayOf(Math.round(box.contentExtent[0] * d), Math.round(box.contentExtent[1] * d), Math.round(box.contentLeft * d))
                // in a right-to-left scroll container's content, which starts its overflow's width left of the box: the
                // view's parent's (a re-hosted box's host's: an `absolute z-10` badge in a card of the strip)
                val sp = box.paintHost ?: box.parentBox
                if (sp != null && sp.contentLeft > 0f) op.frame?.let { f -> val s = Math.round(sp.contentLeft * d); f[0] += s; f[2] += s }
                op.legendCut = box.legendCut
            }
            if (f and (NNBox.MOUNT_GEOMETRY or NNBox.MOUNT_PAINT) != 0) {
                val (matrix, gradient) = box.geometry(d)
                op.geometry = true
                op.matrix = matrix
                op.hidesOwnPainting = dev.nextnative.render.NNTransform.hidesOwnPainting(box)
                op.gradient = gradient
                op.mask = box.maskGeometry(d)
                animate(op, box, d, now)
            }
            if (f and (NNBox.MOUNT_FRAME or NNBox.MOUNT_PAINT) != 0 && (box.svgRefs != null || box.svgRefsMounted != null)) {
                val key = box.svgRefs
                val size = floatArrayOf(box.layoutFrame[2], box.layoutFrame[3])
                val style = box.style
                op.svgEffects = if (key != null && style != null) dev.nextnative.render.NNSVGBoxEffects.build(this, key, style, size[0], size[1]) else null
                op.svgEffectsSet = true
                box.svgRefsMounted = if (key != null) size else null
            }
            if (f and NNBox.MOUNT_MARKER != 0) { op.marker = box.mountedMarker; op.markerSet = true }
            if (f and NNBox.MOUNT_LAYOUT_TRACK != 0) { op.layoutTrack = box.layoutTrack; op.layoutTrackSet = true }
            if (f and (NNBox.MOUNT_DRAG or NNBox.MOUNT_FRAME or NNBox.MOUNT_PAINT) != 0) dragOp(box, op) // NNDrag
            if (f and NNBox.MOUNT_CHILDREN != 0) {
                if (box.kind == NNBox.Kind.VIRTUAL) { op.children = box.rowBoxes.toTypedArray(); op.unordered = true }
                else if (box === positioning.fixedRoot) op.children = positioning.fixedChildren(NNStacking.mountChildren(box)) // with raised boxes
                else if (box === positioning.topRoot) op.children = positioning.topChildren(NNStacking.mountChildren(box))
                else op.children = NNStacking.mountChildren(box)
            }
            if (f and (NNBox.MOUNT_CONTENT or NNBox.MOUNT_FRAME or NNBox.MOUNT_PAINT) != 0) {
                when (box.kind) {
                    NNBox.Kind.TEXT -> {
                        op.content = true
                        op.text = box.laid
                        op.textLeft = box.insets[0] * d
                        op.textTop = box.textTop() * d
                    }
                    NNBox.Kind.HOSTED -> {
                        op.content = true
                        op.contentInsets = box.insets.map { it * d }.toFloatArray()
                        // an svg whose overflow shows on an axis is drawn live, unclipped there (NNBoxView), not rasterised at its size
                        val open = box.style?.let { !it.clipsContent || dev.nextnative.render.NNPaint.clipAxes(it) != 3 } == true
                        vectorOp(op, box, d, box.svgSignature, raster = !open) { w, h -> NNInlineSVG.drawing(this, box, w, h) }
                    }
                    NNBox.Kind.CONTROL -> {
                        op.content = true
                        op.control = box.owner?.control?.spec(box.style, fonts, box.insets)
                    }
                    NNBox.Kind.WEB -> {
                        op.content = true
                        op.web = box.owner?.web?.spec
                    }
                    NNBox.Kind.NATIVE -> {
                        op.content = true
                        op.override = box.owner?.override?.spec
                    }
                    NNBox.Kind.IMAGE -> {
                        op.content = true
                        op.media = box.owner?.media
                        op.image = box.imageSource
                        op.contentInsets = box.insets.map { it * d }.toFloatArray()
                        box.svg?.let { file ->
                            val colors = box.style?.colorMatrix ?: dev.nextnative.style.NNColorMatrix.identity
                            vectorOp(op, box, d, NNInlineSVG.ImageKey(box.imageSource, colors)) { w, h -> NNInlineSVG.image(this, box, file, colors, w, h) }
                        }
                    }
                    else -> {}
                }
            }
            ops.add(op)
        }
        pendingMount.clear()
        if (pendingStarts.isNotEmpty()) { // starting styles no box took (an inline box, none at all)
            for (el in pendingStarts) el.startingStyle = null
            pendingStarts.clear()
        }
        // boxes that left the tree: no longer any Yoga node's child (their parents re-synced their items)
        for (b in released) b.release()
        released.clear()
        val scrollBy = Math.round(pendingScroll * d).toInt()
        if (scrollBy != 0) scrollSeq++
        val pulls = refreshTargets
        val pageOwner = pulls.firstOrNull { it.second == null }?.first
        val t = NNMountTransaction(
            ops = ops,
            root = rootBox,
            fixedRoot = positioning.fixedRoot,
            fixedChildren = positioning.fixed.toTypedArray(),
            fixedSourceOrder = positioning.fixedSourceOrder(),
            contentWidth = Math.round(contentWidth * d),
            contentHeight = Math.round(contentHeight * d),
            sticky = positioning.stickySpecs(),
            canvas = canvasColor?.takeIf { it.a > 0 } ?: defaultCanvas,
            rootColorScheme = root?.style?.get(NNProp.colorScheme)?.keyword,
            hidesPageScrollbar = root?.style?.hidesScrollbars == true,
            scrollEdge = (root?.children?.firstOrNull { it.tag == "body" } ?: root)?.style?.native?.get("--native-scroll-edge")?.trim(),
            pageOverscroll = pageOverscroll(),
            pageLocked = pageLocked,
            pullRefresh = pageOwner != null,
            pullTint = refreshTint(pageOwner ?: pullOwner?.get()),
            pullBoxes = pulls.mapNotNull { (owner, box) ->
                box?.box?.takeIf { box.style?.get(NNProp.overscrollBehaviorY)?.keyword != "none" }?.let { NNPullBox(it, owner.id, refreshTint(owner)) }
            },
            pullEnded = pullOwner?.let { !refreshes(it.get(), detached = true) }?.also { if (it) pullOwner = null } == true,
            scrollBy = scrollBy,
            scrollSeq = scrollSeq,
            topRoot = if (positioning.topUsed) positioning.topRoot else null,
            sheets = sheets.specs(),
            sheetsPending = sheets.pending,
            sheetOnly = sheets.sheetOnly,
            inlineTopOrder = overlays.topOrder,
            rail = rail.spec(),
            tabBar = rail.tabBar(),
            barHide = rail.hide(),
            tabTransition = rail.transition(),
            toasts = toasts.stack,
            boxScrolls = if (pendingBoxScrolls.isEmpty()) emptyList() else ArrayList(pendingBoxScrolls).also { pendingBoxScrolls.clear() },
            density = d,
            bands = NNPageBands.of(this),
            restsBelow = NNPageBands.restsBelow(this),
        )
        pendingScroll = 0.0
        onTransaction?.invoke(t)
    }

    /** An svg's or SVG image's drawing for the box's content size: the rasterized bitmap (shared per drawing and size;
     *  a cached one skips building the drawing), else the drawing (large ones are drawn by the view). */
    private fun vectorOp(op: NNMountOp, box: NNBox, d: Float, key: Any?, raster: Boolean = true, build: (Float, Float) -> dev.nextnative.render.NNVector?) {
        val f = box.pixelFrame(d)
        val w = f[2] - f[0] - Math.round((box.insets[0] + box.insets[2]) * d)
        val h = f[3] - f[1] - Math.round((box.insets[1] + box.insets[3] + box.bleedBottom) * d)
        op.vector = null
        op.vectorBitmap = null
        if (w <= 0 || h <= 0) return
        if (raster && key != null) dev.nextnative.render.NNVectorRaster.cached(key, w, h)?.let { op.vectorBitmap = it; return }
        val v = build(w / d, h / d) ?: return
        op.vector = v
        // A cache hit above is still useful (e.g. toggling an icon). Keep one-off revisions out
        // of the shared bitmap LRU. Filters still need a software surface off the UI thread.
        if (raster && v.dashEnd == null && (!box.dynamicSVG || v.root.hasFilters ||
                key != null && dev.nextnative.render.NNVectorRaster.repeated(key, w, h))) {
            op.vectorBitmap = dev.nextnative.render.NNVectorRaster.raster(v, w, h, d)
        }
    }

    /** The style of an svg element under `parent` (the instance of a `<use>`; an element not styled yet): the document's
     *  rules, presentation attributes and inline style, resolved like resolveStyles does. */
    /** `instance`: the root of the `<use>` instance `e` is part of, whose tree selectors see (NNInstanceStyleNode). */
    internal fun svgStyle(e: NNElement, parent: NNComputedStyle?, instance: NNElement? = null): NNComputedStyle {
        val rules = if (e === instance) styles.rules(e.tag, e.className)
            else e.rules ?: styles.rules(e.tag, e.className, e.styleParentElement?.className ?: "", e.parent?.childAncestorClasses ?: emptyList())
        val node: NNStyleNode = if (instance != null) NNInstanceStyleNode(e, instance) else e
        return NNStyleResolver.compute(rules, inline = e.inlineDecls, presentation = svgPresentation(e), inlineNative = e.inlineNative,
            inlineVars = e.inlineVars, table = styles, env = env, state = e.styleState, node = node, parent = parent)
    }

    /** `inOverlay` is phase C. */
    /** While an element with the dark theme's class or attribute (NNStyleTable.darkRoot, here not on <html>) and its
     *  subtree resolve: the dark scheme. The theme's var block applies to any element that has it, as in CSS (this
     *  shadcn preset's menus, selects and context menus carry `dark` on their popup: dark popovers on a light page). */
    private var darkScope: NNStyleEnv? = null
    /** While the subtree of an element shown again after `display: none` resolves: its descendants were not rendered
     *  either, so they have no before-change style (CSS Transitions 2 §3.3): what changes now shows at once (Chrome), or
     *  from their starting styles. The subtree is resolved again for that only in tables with `@starting-style` entries
     *  (the others: `shownAgain`). Swift twin: NNDocument.appearing. */
    private var appearing = false
    /** While the subtree of an element whose `display` is held on its way to `none` resolves (`holdDisplay`): it is
     *  inert meanwhile (csswg-drafts#8389, WPT css-transitions/inert-while-transitioning-to-display-none; Chrome 157):
     *  neither it nor any descendant is hit, whatever their own `pointer-events` (a leaving dialog's
     *  `pointer-events-auto` buttons), nor focusable (NNFocus.isRendered). Swift twin: NNDocument.inertScope. */
    private var inertScope = false
    /** While the subtree of an element whose `display` hold starts or ends (or that is shown again mid-hold) resolves:
     *  every descendant is resolved again (its `pointer-events`, whether its own style changes or not: a
     *  `pointer-events-auto` button under a wrapper whose style stays the same). Swift twin: NNDocument.inertFlip. */
    private var inertFlip = false
    /** While a virtual list's row built in a later flush than its first rows resolves (syncRow): a row built when it is
     *  scrolled near is not a new element, the page had it all along (its entry transition ran, unseen, at the first
     *  render), so it takes no starting style. `round`: the top-level flushes so far. */
    private var lateRows = false
    private var round = 0
    /** The elements holding a starting style for their box's next transaction (NNElement.startingStyle). */
    internal val pendingStarts = ArrayList<NNElement>()

    /** The style an element (or a ::backdrop) with no before-change style transitions from: `s`, its style as adjusted,
     *  with the values its `@starting-style` declarations changed (`with`, the cascade with them, against `base`, the
     *  cascade without); null when they change nothing. */
    internal fun startingStyle(s: NNComputedStyle, base: NNComputedStyle, with: NNComputedStyle, parent: NNComputedStyle?): NNComputedStyle? {
        var m: NNComputedStyle? = null
        for (p in NNProp.coreCases) if (with[p] != base[p]) (m ?: s.copy().also { m = it })[p] = with[p]
        m?.let { NNStyleResolver.derivePaint(it, parent, env) }
        return m
    }

    /** `display` going to `none` while a transition of it runs (`transition-behavior: allow-discrete`; CSS Display 4
     *  §2.7: the element stays as it was for the transition's whole time, then goes): `s` keeps the value on screen
     *  until then, and the element restyles when the time is up. Shown again meanwhile, the hold ends (its other
     *  transitions reverse from where they are, as any interrupted transition). `fresh`: it was not rendered before. */
    private fun holdDisplay(el: NNElement, s: NNComputedStyle, fresh: Boolean) {
        if (s.display != "none") { el.displayHold = null; return }
        val now = System.nanoTime()
        val held = el.displayHold
        if (held != null) {
            if (now < el.displayHoldUntil - 4_000_000) s[NNProp.display] = held else el.displayHold = null
            return
        }
        val prev = el.style ?: return
        if (fresh) return
        val t = NNAnimations.discreteTransition("display", s) ?: return
        val ms = (t.first + t.second) * 1000
        el.displayHold = prev[NNProp.display]
        el.displayHoldUntil = now + (ms * 1e6).toLong()
        s[NNProp.display] = prev[NNProp.display]
        scheduleAfter(ms.toLong() + 1, Runnable {
            if (el.displayHold == null || System.nanoTime() < el.displayHoldUntil - 4_000_000) return@Runnable // (a synchronous scheduler: tests)
            el.styleDirty = true
            setNeedsFlush()
        })
    }

    /** `el` is `display: none` in the page because its content is presented outside it: a sheet's (NNSheets), a toaster's
     *  cards. */
    fun presentsContent(el: NNElement): Boolean = when (el.tag) {
        "nn-overlay" -> sheets.isSheet(el)
        "nn-toaster" -> true
        "nn-segment" -> !el.isHidden
        else -> false
    }

    /** `display: none` on `el` or an ancestor: no box, so getBoundingClientRect is all zeros and the observers report that
     *  (forms/NNFormsBridge; the kept box has its last frame). Not for content presented elsewhere, nor in a page a
     *  same-layout push parked (its `nn-segment` hidden: the web unmounts it, here it keeps what it measured), nor in a
     *  closed <details> (Chrome 158 answers the skipped content's size). iOS: NNDocument.hasNoBox (lockstep). */
    fun hasNoBox(el: NNElement): Boolean {
        var e = el
        var none = false
        while (true) {
            if (!none && e.style?.display == "none" && e.tag != "nn-segment" && !inClosedDetails(e) && !presentsContent(e)) none = true
            e = e.parent ?: return none && e === root
        }
    }

    private fun resolveStyles(el: NNElement, parent: NNComputedStyle?, layoutParentDisplay: String?, force: Boolean, containers: NNContainers,
                              parentOnly: Boolean = false) {
        val theme = styles.darkRoot
        if (theme == null || darkScope != null || el.isText || el.tag == "html" || env.dark ||
            !(if (theme.first == "class") el.classList.contains(theme.second) else el.props[theme.first]?.string == theme.second)) {
            return resolveStylesIn(el, parent, layoutParentDisplay, force, containers, parentOnly)
        }
        darkScope = env.copy(dark = true)
        try { resolveStylesIn(el, parent, layoutParentDisplay, force, containers, parentOnly) } finally { darkScope = null }
    }

    /** Equal computed styles of elements under the same custom properties are one object (NNSharedStyles), as Blink
     *  and WebKit share them. */
    private val sharedStyles = NNSharedStyles()
    /** In the document's style pass: a virtual list's rows styled as they scroll in (syncRow) are not looked up (their
     *  memory is bounded by the list's window; the lookup's hash cost +3 % of a scroll's instructions on iOS). */
    private var sharingStyles = false

    /** `s` with what `t` (computed with other animated vars) has other than `base` (the cascade `s` was adjusted from):
     *  the values that read the vars. */
    private fun patch(s: NNComputedStyle, base: NNComputedStyle, t: NNComputedStyle) {
        for (p in NNProp.allCases) if (t[p] != base[p]) s[p] = t[p]
        s.inheritedVars = t.inheritedVars
    }

    /** Its parent's style changed only in custom properties it did not read (a script's `style.setProperty("--x", …)`
     *  on an ancestor: Edge's watchlist sets four on its scroll box as it scrolls off its edges): its style stands with
     *  the parent's variables under its own, as computing it again would give (E-276: 1,254 elements computed again per
     *  edge). Not for what reads variables after the cascade (an animation's keyframes, whatever variables the element
     *  declares: they read the inherited ones; active var transitions and markers, which the full restyle
     *  computes from it; top-layer backdrops and their keyframes; ::placeholder and control parts reading a changed one) or the
     *  root. iOS: NNDocument.keepsStyleOverVars (lockstep). */
    private fun keepsStyleOverVars(el: NNElement, parent: NNComputedStyle?): Boolean {
        val old = el.styledParent ?: return false
        val st = el.style ?: return false
        val reads = el.varReads ?: return false
        val rules = el.rules ?: return false
        if (parent == null || el.autoRatioCascade != null || el.firstLetterStyle != null || el.firstLineStyle != null ||
            !(NNElementState.before + NNElementState.after).contains(rules.generates) || st.listItem ||
            (st[NNProp.animationName].list ?: emptyList()).any { it.keyword != "none" } ||
            ((st.transitionVars.isNotEmpty() || !rules.generates.isEmpty) && layoutAnimations.animates(el)) ||
            (topLayer.entries.isNotEmpty() && topLayer.inLayer(el)) ||
            el.tag == "details" || el.displayHold != null || layoutAnimations.animatedVars(el).isNotEmpty()) return false
        if (!old.matches(parent, ignoreInheritedVars = true)) return false
        val changed = dev.nextnative.style.NNVarChain.changed(old.inheritedVars, parent.inheritedVars) ?: return false
        if (reads.any { it in changed } || rules.readsPartVar(changed)) return false
        // An idle transition keeps its target if its name and the dependencies recorded in reads are unchanged.
        if (st.transitionVars.isNotEmpty() && st.transitionVars.keys.any { it in changed }) return false
        // what it adds over its parent's (NNStyleResolver.compute: the values it declares that differ from the parent's,
        // all of them read): the same over the new parent's
        val s = st.copy()
        // Most children share the exact parent map. The read checks above also cover
        // local declarations that happened to equal the old inherited value.
        s.inheritedVars = if (st.inheritedVars === old.inheritedVars) parent.inheritedVars else {
            val own = HashMap<String, String>()
            for (k in reads) { val v = st.inheritedVars[k]; if (v != null && v != old.inheritedVars[k]) own[k] = v }
            if (own.isEmpty()) parent.inheritedVars else dev.nextnative.style.NNVarChain.of(own, parent.inheritedVars)
        }
        el.style = s
        el.styledParent = parent
        return true
    }

    // Width, height and outer margins leave the text runs intact.
    // Yoga still measures wraps and atomic inlines at the new size (NNDocument.swift).
    private val blockLengths = arrayOf(NNProp.width, NNProp.height, NNProp.marginTop, NNProp.marginRight, NNProp.marginBottom, NNProp.marginLeft)

    private fun reuseBlockRuns(el: NNElement, next: NNComputedStyle): Boolean {
        val old = el.style ?: return false
        if (el.box?.kind != NNBox.Kind.TEXT || next.display != "block" || next.listItem || el.autoRatioCascade != null) return false
        if (blockLengths.none { old[it] != next[it] }) return false
        val check = next.copy()
        for (p in blockLengths) check[p] = old[p]
        if (check != old) return false

        // A clean child can keep its cascade unless it can inherit one of these
        // properties. Still visit dirty children, wrappers and container queries.
        if (blockLengths.none { styles.inherited[it.ordinal] }) {
            for (c in el.children) {
                if (c.isText || c.styleDirty || c.styledParent != old) continue
                val rules = c.rules ?: continue
                if (c.tag in NNElement.WRAPPER_TAGS || c.nativeDecls.isNotEmpty() || c.inlineDecls.any(::canInheritLength) ||
                    c.presentationDecls.any(::canInheritLength) || rules.entries.any { it.decls.any(::canInheritLength) }) continue
                c.styledParent = next
            }
        }
        return true
    }

    // Keyframes can supply declarations outside the matched rules.
    private fun canInheritLength(d: NNDecl) = d.value is NNStyleValue.Template || d.prop == NNProp.animationName || d.value.keyword == "inherit"

    // A section can pause every descendant. Preserve the computed value for reads,
    // inheritance and future animations, without invalidating text and grid measurements.
    private fun idlePlayStateChange(old: NNComputedStyle?, next: NNComputedStyle): Boolean {
        if (old == null || old[NNProp.animationPlayState] == next[NNProp.animationPlayState] ||
            next[NNProp.animationName].list?.all { it.keyword == "none" } != true) return false
        val copy = old.copy()
        copy[NNProp.animationPlayState] = next[NNProp.animationPlayState]
        copy.important = if (NNProp.animationPlayState in next.important) old.important + NNProp.animationPlayState
                         else old.important - NNProp.animationPlayState
        return copy == next
    }

    /** `parentOnly`: [force] is only its parent's change (no starting styles, inert or rem change): an element styled
     *  with an equal parent keeps its style (iOS's twin). */
    private fun resolveStylesIn(el: NNElement, parent: NNComputedStyle?, layoutParentDisplay: String?, force: Boolean, containers: NNContainers,
                                parentOnly: Boolean = false) {
        if (el.isText) return
        // Descendant selectors and sheet switches can invalidate rules without touching the element.
        if (!force && !el.styleDirty && !el.needsStyleWalk && el.rules != null && el.rulesStamp == styles.sheets.stamp &&
            el.ancestorClasses == (el.parent?.childAncestorClasses ?: emptyList<String>())) return
        el.needsStyleWalk = false
        styleVisits++
        var changed = false
        var computedNow = false
        var shown = false
        val held = el.displayHold != null
        // `.x *` entries (NNStyleTable.descendantClasses): an ancestor gaining or losing such a class restyles the element
        val ancestors = el.parent?.childAncestorClasses ?: emptyList()
        if (ancestors != el.ancestorClasses) { el.ancestorClasses = ancestors; el.rules = null; el.styleDirty = true }
        if (el.rules != null && el.rulesStamp != styles.sheets.stamp) { el.rules = null; el.styleDirty = true } // (loadSheets, showSheets)
        val needsStyle = el.styleDirty || force && !(parentOnly && el.rules != null && el.style != null && el.styledParent == parent)
        if (needsStyle && !el.styleDirty && parentOnly && keepsStyleOverVars(el, parent)) {
            changed = true
        } else if (needsStyle) {
            el.styleDirty = false
            el.styledParent = parent
            if (styles.descendantClasses.isNotEmpty()) el.childAncestorClasses = styles.ancestorClasses(ancestors, el.classList)
            if (el.rules == null) el.rulesStamp = styles.sheets.stamp
            val rules = el.rules ?: styles.rules(el.tag, el.className, el.styleParentElement?.className ?: "", ancestors)
            el.rules = rules
            if (rules.dependency.contains(NNStyleDependency.siblings) || rules.dependency.contains(NNStyleDependency.relatives)) {
                el.styleParentElement?.hasStructuralChildren = true
            }
            if (rules.positionAncestors.isNotEmpty()) markPositionAncestors(el, rules.positionAncestors)
            // an inline overlay's Positioner: out of the flow until it is anchored (NNOverlays)
            val nativeDecls = if (el.nativeDecls.isEmpty() && el.props["\$nnPart"]?.string == "positioner") NNOverlays.UNPLACED else el.nativeDecls
            // a script's color-scheme on <html> (NNElement.rootDecls) after its inline style
            val inline = (if (nativeDecls.isEmpty()) el.inlineDecls else el.inlineDecls + nativeDecls)
                .let { if (NNElement.rootDecls.isNotEmpty() && el.tag == "html") it + NNElement.rootDecls else it }
            // (registered custom properties a transition animates: NNLayoutAnimations var transitions)
            val animatedVars = layoutAnimations.animatedVars(el)
            fun computed(animated: Map<String, String>) = NNStyleResolver.compute(rules, inline = inline,
                presentation = svgPresentation(el),
                inlineNative = el.inlineNative, inlineVars = styleVars(el),
                table = styles, env = env, state = el.styleState, node = el, parent = parent, layoutParentDisplay = layoutParentDisplay,
                containers = containers, animatedVars = animated)
            dev.nextnative.style.NNVarChain.reads = HashSet()
            dev.nextnative.style.NNVarChain.readsAll = false
            var s = computed(animatedVars)
            val base = if (s.transitionVars.isNotEmpty() || animatedVars.isNotEmpty()) s.copy() else null
            // CSS Transitions 2 §3.3: an element with no before-change style (new, or it or an ancestor was
            // `display: none`) transitions from its starting style: the cascade with its `@starting-style` entries
            val fresh = appearing || el.style == null || el.style?.display == "none"
            var startBase: NNComputedStyle? = null
            var startWith: NNComputedStyle? = null
            if (fresh && rules.hasStarting && !lateRows) {
                startBase = s.copy()
                startWith = NNStyleResolver.compute(rules, inline = inline,
                    presentation = svgPresentation(el),
                    inlineNative = el.inlineNative, inlineVars = styleVars(el),
                    table = styles, env = env.copy(starting = true), state = el.styleState, node = el, parent = parent,
                    layoutParentDisplay = layoutParentDisplay, containers = containers)
            }
            if (dev.nextnative.app.NNDevHooks.log != null) el.warnLegacyOptions(s)
            el.varReads = if (dev.nextnative.style.NNVarChain.readsAll) null else dev.nextnative.style.NNVarChain.reads
            dev.nextnative.style.NNVarChain.reads = null
            if (rules.dependency.contains(NNStyleDependency.container) || inlineReadsContainers(el)) markQueryContainers(el)
            when (el.tag) { // UA rules for our own tags
                "nn-island", "nn-slot", "nn-vt", "nn-singleton", "nn-suspense" -> s[NNProp.display] = CONTENTS // (nn-singleton: an island's <html> / <body>, host-config.js)
                "nn-override" -> s[NNProp.display] = if (el.override != null) BLOCK else CONTENTS // its view's box (render/NNOverride)
                // a parallel slot showing an intercepting route is a route sheet's content (NNSheets)
                "nn-segment" -> s[NNProp.display] = sheets.segmentDisplay(el)
                "nn-web" -> { s[NNProp.display] = BLOCK; el.web?.adjust(s) } // a block standing in for the component's root
                // the app's look (inline): an open overlay's parts are its markup and CSS where the portal puts them; a
                // sheet's are laid out in the sheet (NNSheets)
                "nn-overlay" -> s[NNProp.display] = sheets.overlayDisplay(el) ?: run { overlays.saw(el); if (overlays.shows(el)) CONTENTS else NONE }
                // its viewport and cards are laid out by NNToasts and shown above the app (app/NNToastLayer)
                "nn-toaster" -> s[NNProp.display] = NONE
                "html", "body" -> {
                    propagateOverflow(el, s)
                    if (el.tag == "body") islandBodyMargin?.let { m -> // a whole-page web island's page decides it (webIslandBody)
                        s[NNProp.marginTop] = NNStyleValue.Num(m[0]); s[NNProp.marginRight] = NNStyleValue.Num(m[1])
                        s[NNProp.marginBottom] = NNStyleValue.Num(m[2]); s[NNProp.marginLeft] = NNStyleValue.Num(m[3])
                        islandBodyBackground?.let { c -> s[NNProp.backgroundColor] = NNStyleValue.Color(c) }
                    }
                }
            }
            // `--native-look: platform` (style/NNNativeLook): a switch or slider the platform's widget draws
            val look = dev.nextnative.style.NNNativeLook.control(el.tag, el.props, s).first
            if (look != el.platformLook) {
                el.platformLook = look
                el.box?.mark(NNBox.MOUNT_PAINT)
                for (c in el.children) if (!c.isText) c.styleDirty = true
            }
            if (look != null) {
                val L = dev.nextnative.style.NNNativeLook
                L.adjust(s, look, L.switchWidth, if (look == dev.nextnative.style.NNNativeLook.Control.SWITCH) L.switchHeight else L.sliderHeight,
                    autoWidth = el.tag == "input" && NNControl.inputType(el) == "checkbox")
            } else if (el.parent?.platformLook != null) dev.nextnative.style.NNNativeLook.adjustChild(s)
            if (el.tag == "html") { // the root font units' font, and rem's size
                styles.rootStyle = s
                val size = s[NNProp.fontSize].number
                if (size != null && size != rootRem) rootFontChanged(size)
            }
            sheets.adjust(el, s)
            if (el.props["\$nnToast"] != null) toasts.adjust(el, s)
            if (el.props["\$nnSlider"] != null) sliders.saw(el)
            if (topLayer.entries.isNotEmpty() && topLayer.inLayer(el)) topLayer.adjust(el, s, rules, containers)
            if (el.props["\$nnPart"]?.string == "backdrop" && overlays.inModal(el)) topLayer.bleedInsets(s) // NNOverlays.inModal
            if (s.display == "none" || el.displayHold != null) holdDisplay(el, s, fresh)
            if (inertScope || el.displayHold != null) s[NNProp.pointerEvents] = NONE // inert while it leaves
            if (el.isHidden || inClosedDetails(el)) s[NNProp.display] = NONE // a closed details' body: NNDetails
            // `aspect-ratio: auto <ratio>`: layout's resolved style; the cascade's is kept for children and transitions
            val cascade = el.autoRatioCascade?.first
            el.autoRatioCascade = NNAutoRatio.ratio(s[NNProp.aspectRatio])?.let { autoRatio(s, el, it, layoutParentDisplay) } ?: run { if (el.autoRatio) el.autoRatio = false; null }
            val cascadeChanged = cascade != el.autoRatioCascade?.first
            if (el.tag == "img") imageFallback(el, s)?.let { imageFallbackStyle(s, el, it.second, it.first.isNotEmpty()) } // a broken one
            if (sharingStyles) s = sharedStyles.share(s)
            // animated paint values (filter, backdrop-filter) over the cascade: NNLayoutAnimations.paintStyle
            val cascaded = s
            val authored = el.autoRatioCascade?.first ?: s
            if (!layoutAnimations.isEmpty) s = layoutAnimations.paintStyle(el, cascaded, parent, env)
            val start = if (s.display == "none" || startBase == null || startWith == null) null else startingStyle(authored, startBase, startWith, parent)
            shown = fresh && el.style != null && s.display != "none"
            if (!fresh && !cascadeChanged && idlePlayStateChange(el.style, s) && !layoutAnimations.animates(el)) {
                el.style = s
                changed = true
            } else if (s != el.style || start != null || cascadeChanged || (!layoutAnimations.isEmpty && layoutAnimations.paintTargetChanged(el, authored))) {
                // layout and paint properties' animations and transitions (from the style the box was laid out with, or
                // the starting style of an element first rendered)
                // (an SVG content element has no box: it is on screen once styled, NNSVGAnimation)
                layoutAnimations.restyle(el, if (fresh) start else (if (if (NNSVGAnimation.isContent(el.tag, el.parent?.tag)) NNLayoutAnimations.rendered(el, this) == true else el.box?.placement != null) cascade ?: el.style else null), authored, styles,
                    NNLayoutAnimations.now())
                s = if (layoutAnimations.isEmpty) cascaded else layoutAnimations.paintStyle(el, cascaded, parent, env)
                // a var transition that started (or turned) here: this frame shows its first value, not the end's
                val nowVars = layoutAnimations.animatedVars(el)
                if (base != null && nowVars != animatedVars) s = s.copy().also { patch(it, base, computed(nowVars)) }
                // the box's transitions too (animate); shown again without starting entries it has no before-change style
                // either: its own style, so nothing transitions from what the box showed before it was hidden (Chrome)
                if (start != null) { el.startingStyle = start; pendingStarts.add(el) } else if (shown) { el.startingStyle = s; pendingStarts.add(el) }
                decorationsChanged(el, el.style, s)
                if (s.native[NNNativeStyle.REFRESH] == "auto" && el.style?.native?.get(NNNativeStyle.REFRESH) != "auto") refreshers.add(java.lang.ref.WeakReference(el))
                if (s.display == "none" && el.style.let { it != null && it.display != "none" } && !layoutAnimations.isEmpty) layoutAnimations.hid(el)
                el.style?.let { old -> if (!sameQueryContainer(old, s)) markContainerDependents(el) }
                val reuseRuns = reuseBlockRuns(el, s)
                markNeedsSync(el)
                if (incrementalRead && !reuseRuns) incrementalRead = false
                el.style = s
                anchors.note(el, s) // (dom/NNAnchors)
                // `display: contents` generates no box: its children are the layout parent's items meanwhile, so a box
                // kept from before would be a box again with its items' Yoga nodes and views taken (its subtree lost;
                // iOS: a layout of NaN). It is a new box then, as in browsers.
                if (s.display == "contents") dropBox(el)
                changed = true
                restyled[el] = true
                el.box?.inlineHost?.textDirty = true // an atomic inline: its placeholder (vertical-align, or no longer one)
                if (!reuseRuns) textOwner(el)?.textDirty = true
            }
            // a list item in a non-list box of a list continues the list's count: the list-item counter numbers it
            // (NNCounters; the cheaper path counts the items of each box)
            if (!usesCounters && s.listItem && el.styleParentElement?.let { NNListMarker.isList(it) } == false && NNListMarker.owner(el) != null) {
                usesCounters = true
            }
            if (s.listItem && s.display == "inline") usesInlineListItems = true // NNInlineContent.inlineMarker
            if (s.listItem && s.display.startsWith("inline")) usesCounters = true // inline-level items: numbered by the counter pass
            if (resolveMarkerStyle(el, rules, s, containers)) { // a list item's ::marker
                el.box?.textDirty = true
            }
            computedNow = true
            styleComputes++
        }
        val display = if (el.style?.display == "contents") layoutParentDisplay else el.style?.display
        if (el.children.size >= 2 || el.virtual != null || el.children.firstOrNull()?.isMultiRowWrapper == true) checkVirtual(el, changed)
        val inner = el.style?.let { childContainers(el, it, containers) } ?: containers
        el.childContainers = if (inner.list.isEmpty()) null else inner
        // generated content: only for rule sets with a ::before/::after entry that sets `content` (rarely any)
        val rules = el.rules
        val st = el.cascadeStyle // (the cascade's: dom/NNAutoRatio)
        if (el.tag == "details" && st != null) syncDefaultSummary(el, st, inner, computedNow) // dom/NNDetails
        // a details' ::details-content box, when its rules style one (dom/NNDetails): its body inherits from it
        var bodyRestyled = false
        if (el.tag == "details" && computedNow && rules != null && st != null && (rules.generates.contains(NNElementState.detailsContent) || el.detailsContent != null)) {
            bodyRestyled = syncDetailsContent(el, rules, st, layoutParentDisplay, inner)
        }
        val content = el.detailsContent
        val summary = if (content == null) null else detailsSummary(el)
        // A variable-only update can reuse the host style. Its ::before and ::after still inherit
        // the new variables, including those read by generated content or its keyframes.
        if ((computedNow || changed) && rules != null && st != null && (!rules.generates.isEmpty || el.pseudoBefore != null || el.pseudoAfter != null || el.firstLetterStyle != null || el.firstLineStyle != null)) {
            resolvePseudos(el, rules, st, layoutParentDisplay, inner)
        }
        val list = el.virtual
        // next-native's own wrappers (an nn-segment or nn-slot between <body> and the page's top element, an nn-island)
        // have no counterpart in the web DOM: laid out as `display: contents`, they are transparent to inheritance too,
        // so a child's `inherit` of a non-inherited property (`outline-width`, `transform-origin`) takes the value of the
        // element above them, as in Chrome (inherited properties are the same: no rule matches a wrapper)
        // (a change of that element's restyles them through the wrapper, which itself did not change)
        val transparent = NNElement.WRAPPER_TAGS.contains(el.tag) && el.style?.display == "contents"
        val childParent = if (transparent) parent else el.cascadeStyle
        // shown again after `display: none`: its subtree was not rendered either (no before-change styles; resolved again
        // for its starting styles only in tables with such entries)
        if (shown) shownAgain(el)
        val wasAppearing = appearing
        val wasInert = inertScope
        val wasFlip = inertFlip
        appearing = (appearing || shown) && el.style?.display != "none"
        inertScope = inertScope || el.displayHold != null
        inertFlip = inertFlip || held != (el.displayHold != null)
        val other = (appearing && styles.hasStarting) || inertFlip || remForce
        val childForce = changed || (transparent && force) || other
        // (forced by its change only, or a transparent wrapper's parent's: a child styled with this parent keeps its style)
        val childParentOnly = !other && (!(transparent && force) || parentOnly)
        try {
            for (child in list?.styledRows ?: el.children) { // a virtual list styles its rows as they are built
                // a details' body in its ::details-content box
                if (content != null && !holdsSummary(child, summary)) resolveStyles(child, content.style, content.style?.display, childForce || bodyRestyled, inner,
                    childParentOnly && !bodyRestyled)
                else resolveStyles(child, childParent, display, childForce, inner, childParentOnly)
            }
        } finally { appearing = wasAppearing; inertScope = wasInert; inertFlip = wasFlip }
        if (virtualization && st != null && (el.virtual?.scrollsItself == true ||
                st[NNProp.overflowY].keyword.let { it == "auto" || it == "scroll" })) checkScrollBox(el, st)
        // These paths collect query containers or check virtual rows even on a clean pass.
        if (el.virtual != null || el.childContainers != null || el.tag == "details") el.requestStyleWalk()
        if (el.tag == "html") remForce = false
    }

    /** The whole tree restyles below <html>: its font size, which rem lengths are of, changed ([rootFontChanged]). */
    private var remForce = false

    /** <html> computed another font size than rem's (NNStyleTable.rem). A table with runtime rem (`remRuntime`: a
     *  viewport-relative or responsive root size, a theme class on <html>, a script, the text-scale opt-in) takes it: every
     *  element restyles below <html> in this pass, the inline styles whose text has rem (their composed values are
     *  written in px at the root size: NNInlineStyle.decls) parse again, SVG content draws again. A table that folded rem
     *  keeps its lengths: logged once (a script or a class the converter could not see set the size). Swift twin:
     *  NNDocument.rootFontChanged. */
    private fun rootFontChanged(size: Double) {
        if (!styles.remRuntime) {
            if (!reportedRootFont) {
                reportedRootFont = true
                android.util.Log.w("next-native", "<html>'s font size is ${NNSwift.description(size)}px at run time, but the style table folded rem to " +
                    "${NNSwift.description(styles.rem)}px at build time (a script or a class of <html> the converter does not see sets it): rem lengths stay at " +
                    "${NNSwift.description(styles.rem)}px. Set it in CSS (html { font-size: … }, a media query, a class rule on html) so rem follows it.")
            }
            return
        }
        rootRem = size
        styles.rem = size
        remForce = true
        for (e in elements.values) {
            if (e.isText || e.tag == "html") continue
            val style = e.props["style"]?.obj
            if (style != null && style.values.any { (json(it) as? String)?.contains("rem") == true }) {
                updateInlineStyle(e)
                e.styleDirty = true
            }
            if (e.tag == "svg") invalidatePlacement(e)
        }
    }

    /** An element shown again after `display: none` (`shown`): its descendants were not rendered either (CSS Transitions
     *  1 §3: a box no longer rendered cancels its transitions; 2 §3.3: no before-change style). A transition a
     *  descendant's box ran when it was hidden ends, and a style one took meanwhile (mounted by this flush) shows at once,
     *  not from what the box showed before (Chrome 157). Descendants restyled in this pass are `appearing`. Only boxes
     *  with one of those are touched, ::before/::after boxes too. Swift twin: NNDocument.shownAgain. */
    private fun shownAgain(el: NNElement) {
        val now = System.nanoTime()
        val pseudos = listOfNotNull(el.pseudoBefore, el.pseudoAfter)
        for (c in if (pseudos.isEmpty()) el.children else el.children + pseudos) {
            if (c.isText) continue
            val s = c.style ?: continue
            if (s.display == "none") continue
            animationEnds?.shown(c, s, now / 1e9)
            if (!layoutAnimations.isEmpty) layoutAnimations.shown(c)
            val box = c.box
            if (box != null) {
                val layout = layoutAnimations.transitions(c, NNLayoutAnimations.now())
                if (layout) layoutAnimations.restyle(c, null, s, styles, NNLayoutAnimations.now())
                if (layout || box.mountedStyle != s || box.transitions?.idle(now) == false) {
                    c.startingStyle = s // animate: no transition, the running ones cancelled
                    pendingStarts.add(c)
                    box.placement = null
                    markRestyled(c)
                }
            }
            shownAgain(c)
        }
    }

    /** The element's ::before and ::after after its style was computed (dom/NNGeneratedContent, the port of
     *  NNDocument.resolvePseudos in ios/Runtime/DOM/NNGeneratedContent.swift): created, restyled or removed; a change
     *  rebuilds the element's text (its line) or items. `containers`: the query containers its children see. */
    private fun resolvePseudos(el: NNElement, rules: NNRuleSet, s: NNComputedStyle, layoutParentDisplay: String?, containers: NNContainers) {
        var changed = false
        // replaced elements and form controls have no generated content (as in Chrome); virtual lists and tables lay out
        // their children themselves
        val can = s.display != "none" && el.tag != "img" && el.media == null && el.tag != "svg" && control(el) == null && el.virtual == null && !s.display.contains("table")
        for (pseudo in listOf(NNElementState.before, NNElementState.after)) {
            var ps: NNComputedStyle? = null
            if (can && rules.generates.contains(pseudo)) {
                val display = if (s.display == "contents") layoutParentDisplay else s.display
                val c = NNStyleResolver.compute(rules, table = styles, env = env, state = el.styleState, node = el, parent = s,
                    layoutParentDisplay = display, containers = containers, pseudo = pseudo)
                NNAutoRatio.ratio(c[NNProp.aspectRatio])?.let { NNAutoRatio.resolve(c, it, false) { null } } // dom/NNAutoRatio
                if (NNGeneratedContent.generates(c)) ps = c
            }
            if (ps != null && !usesQuotes && NNGeneratedContent.readsQuotes(ps[NNProp.content])) usesQuotes = true
            val current = if (pseudo == NNElementState.before) el.pseudoBefore else el.pseudoAfter
            if (ps == null) {
                if (current != null) {
                    dropBox(current)
                    if (pseudo == NNElementState.before) el.pseudoBefore = null else el.pseudoAfter = null
                    changed = true
                }
                continue
            }
            val p = current ?: NNElement(allocateNativeId(), if (pseudo == NNElementState.before) "::before" else "::after", emptyMap(), null)
            if (current == null) {
                p.parent = el
                if (pseudo == NNElementState.before) el.pseudoBefore = p else el.pseudoAfter = p
                changed = true
            }
            // counters: from the document's counter pass (updateCounters), after every element is styled
            val counted = usesCounters && NNCounters.reads(ps[NNProp.content])
            if (NNGeneratedContent.hasImages(ps[NNProp.content])) { // text runs and images
                if (!counted || p.children.isEmpty()) changed = setGeneratedChildren(p, NNGeneratedContent.segments(ps[NNProp.content], el, ps, depth = p.quoteDepth ?: 0), ps) || changed
            } else {
                val text = if (counted && p.children.none { it.tag == "img" }) p.children.firstOrNull()?.text ?: ""
                    else NNGeneratedContent.text(ps[NNProp.content], el, ps, depth = p.quoteDepth ?: 0)
                changed = setGeneratedChildren(p, if (text.isEmpty()) emptyList() else listOf(NNGeneratedContent.Segment.Text(text)), ps) || changed
            }
            // layout and paint properties' animations and transitions, as an element's (resolveStyles): the box is laid
            // out with the animated values each frame (NNLayoutAnimations), from the style it was laid out with
            val cascaded: NNComputedStyle = ps
            if (!layoutAnimations.isEmpty) ps = layoutAnimations.paintStyle(p, cascaded, s, env)
            if (p.style != ps || (!layoutAnimations.isEmpty && layoutAnimations.paintTargetChanged(p, cascaded))) {
                layoutAnimations.restyle(p, if (p.box?.placement != null) p.style else null, cascaded, styles, NNLayoutAnimations.now())
                ps = if (layoutAnimations.isEmpty) cascaded else layoutAnimations.paintStyle(p, cascaded, s, env)
                p.style = ps
                for (img in p.children) if (img.tag == "img") styleGeneratedImage(img, ps)
                // a ::before/::after list item has a marker: its own style, inherited (author selectors do not reach
                // ::before::marker, as in Chrome) with the UA's `::marker` rule (iOS's twin), numbered by the
                // list-item counter (countPseudo)
                p.markerStyle = if (ps.listItem) NNStyleResolver.compute(uaMarkerRules, table = styles,
                    env = env, node = p, parent = ps, pseudo = dev.nextnative.style.NNElementState.marker) else null
                if (ps.listItem) usesCounters = true
                restyled[p] = true
                p.box?.textDirty = true
                changed = true
            }
        }
        // ::first-letter: the first letter of the block's first formatted line (NNInlineContent.firstLetter), also in its
        // first in-flow block descendants (firstLetterStyle)
        var first: NNComputedStyle? = null
        if (rules.generates.contains(NNElementState.firstLetter) && isBlockContainer(s) && NNGeneratedContent.styles(rules, NNElementState.firstLetter, el, env, containers)) {
            first = NNStyleResolver.compute(rules, table = styles, env = env, state = el.styleState, node = el, parent = s,
                containers = containers, pseudo = NNElementState.firstLetter)
            val table = styles; val env0 = env; val state = el.styleState
            el.firstLetterRestyle = { parent -> NNStyleResolver.compute(rules, table = table, env = env0, state = state, node = el, parent = parent,
                containers = containers, pseudo = NNElementState.firstLetter) }
        } else el.firstLetterRestyle = null
        // ::first-line: the block's first formatted line (NNInlineContent.firstLine), found the same way
        var line: NNComputedStyle? = null
        if (rules.generates.contains(NNElementState.firstLine) && isBlockContainer(s) && NNGeneratedContent.styles(rules, NNElementState.firstLine, el, env, containers)) {
            line = NNStyleResolver.compute(rules, table = styles, env = env, state = el.styleState, node = el, parent = s,
                containers = containers, pseudo = NNElementState.firstLine)
        }
        if (first != el.firstLetterStyle || line != el.firstLineStyle) {
            el.firstLetterStyle = first
            el.firstLineStyle = line
            var e: NNElement? = el
            while (e != null) { // the boxes whose text may hold the first letter
                e.box?.textDirty = true
                e = e.styleChildElements.firstOrNull()
            }
            changed = true
        }
        if (changed) {
            el.box?.textDirty = true
            textOwner(el)?.textDirty = true
        }
    }

    /** ::first-letter applies to block containers (CSS Pseudo 4 §2.3). */
    private fun isBlockContainer(s: NNComputedStyle): Boolean =
        s.display in BLOCK_CONTAINERS || s.listItem

    /** The ::first-letter style for the inline content of `el`'s first line: its own, or that of the block it is the first
     *  in-flow child of (with nothing inline before it), and so on up (the first formatted line of a block is in its first
     *  in-flow block child). */
    private fun firstLetterStyle(el: NNElement): NNComputedStyle? = firstFormattedLine(el) { it.firstLetterStyle }

    /** The ::first-letter for `el`'s first line on its inline content: its style and how to resolve it against the
     *  element whose text holds the letter. */
    private fun setFirstLetter(content: NNInlineContent, el: NNElement) {
        content.firstLetter = firstLetterStyle(el)?.takeIf { !floats(it) } // a floated one is a box (placeFloatedLetter)
        content.firstLetterRestyle = if (content.firstLetter == null) null else firstFormattedLineOwner(el) { it.firstLetterStyle }?.firstLetterRestyle
    }

    private fun floats(s: NNComputedStyle): Boolean = (s[NNProp.float].keyword ?: "none") != "none"

    /** A floated ::first-letter (a drop cap: CSS Pseudo 4 §2.3, a float takes the letter out of its line, as Blink's
     *  first-letter box): an anonymous float `::first-letter` holding the letter, placed before the text node that holds
     *  the first letter of `el`'s first formatted line, which shows the rest of its text (`letterSkip`). Its style is the
     *  ::first-letter's against the letter's parent (`firstLetterRestyle`). Called before `el`'s box is made: its kind
     *  depends on the float (NNGeneratedContent.swift `placeFloatedLetter`). */
    private fun placeFloatedLetter(el: NNElement) {
        val style = el.firstLetterStyle?.takeIf { floats(it) }
        val found = if (style == null) null else firstLetterText(el)
        val oldHost = el.floatedLetterHost?.get()
        val old = oldHost?.floatedLetter
        if (oldHost != null && old != null && (found == null || found.first !== old.second || found.first.parent !== oldHost)) {
            old.second.letterSkip = 0
            oldHost.floatedLetter = null
            el.floatedLetterHost = null
            contentChanged(oldHost)
        }
        if (style == null || found == null) return
        val (text, range) = found
        val host = text.parent ?: return
        val hostStyle = host.style ?: return
        val letter = (text.text ?: "").substring(range.first, range.second)
        val f = host.floatedLetter?.first ?: NNElement(allocateNativeId(), "::first-letter", emptyMap(), null)
        f.parent = host
        if (f.children.firstOrNull()?.text != letter) {
            val t = NNElement(allocateNativeId(), NNElement.TEXT_TAG, emptyMap(), letter)
            t.parent = f
            f.children.clear(); f.children.add(t)
            f.box?.textDirty = true
        }
        var fs = el.firstLetterRestyle?.invoke(hostStyle) ?: style
        if (fs.display.startsWith("inline") || fs.display == "contents") fs = fs.copy().also { it[NNProp.display] = NNStyleValue.Keyword("block") } // a float is block-level
        if (f.style != fs) { f.style = fs; restyled[f] = true; f.box?.textDirty = true }
        val skip = range.second
        if (host.floatedLetter == null || text.letterSkip != skip) {
            text.letterSkip = skip
            host.floatedLetter = Pair(f, text)
            el.floatedLetterHost = java.lang.ref.WeakReference(host)
            contentChanged(host)
        }
    }

    /** The text node holding the first letter of `el`'s first formatted line and the letter's range in it: through inline
     *  elements and in-flow block children (not past an atomic inline or a text that does not start with a letter). */
    private fun firstLetterText(el: NNElement): Pair<NNElement, Pair<Int, Int>>? {
        val stop = Pair(el, Pair(-1, -1)) // a marker: no first letter
        fun walk(e: NNElement): Pair<NNElement, Pair<Int, Int>>? {
            for (c in e.flowChildren) {
                if (c.tag == "::first-letter") continue
                if (c.isText) {
                    val t = c.text ?: ""
                    var i = 0
                    while (i < t.length && (t[i] == ' ' || t[i] == '\t' || t[i] == '\n' || t[i] == '\r' || t[i] == '\u000C')) i++
                    if (i >= t.length) continue
                    return NNInlineContent.firstLetterRange(t, i)?.let { Pair(c, it) } ?: stop
                }
                val cs = c.style ?: continue
                if (cs.display == "none") continue
                val pos = cs[NNProp.position].keyword
                if (floats(cs) || pos == "absolute" || pos == "fixed") continue
                if (c.firstLetterStyle != null) return stop // a block with its own ::first-letter
                val block = cs.display == "block" || cs.display == "list-item"
                if (!(cs.display == "inline" || cs.display == "contents" || block)) return stop
                if (c.markerStyle != null && cs[NNProp.listStylePosition].keyword == "inside") return stop // an inside marker comes first
                val r = walk(c)
                if (r != null) return r
                if (block) return stop // an empty block line
            }
            return null
        }
        return walk(el)?.takeIf { it !== stop }
    }

    /** The ::first-line style for the inline content of `el`'s first line, found as [firstLetterStyle] finds its. */
    private fun firstLineStyle(el: NNElement): NNComputedStyle? = firstFormattedLine(el) { it.firstLineStyle }

    private inline fun firstFormattedLine(el: NNElement, style: (NNElement) -> NNComputedStyle?): NNComputedStyle? =
        firstFormattedLineOwner(el, style)?.let(style)

    /** The element whose ::first-letter / ::first-line styles `el`'s first line (itself or a block ancestor it starts). */
    private inline fun firstFormattedLineOwner(el: NNElement, style: (NNElement) -> NNComputedStyle?): NNElement? {
        var e = el
        while (true) {
            if (style(e) != null) return e
            // only an in-flow block-level box continues its parent's first line (an inline-block, a float or an
            // absolutely positioned box has a formatting context of its own)
            val es = e.style ?: return null
            val ep = es[NNProp.position].keyword
            if (es.display.startsWith("inline") || (es[NNProp.float].keyword ?: "none") != "none" || ep == "absolute" || ep == "fixed") return null
            val p = e.styleParentElement ?: return null
            val ps = p.style ?: return null
            if (!isBlockContainer(ps) || p.pseudoBefore != null) return null
            var found = false
            for (c in p.children) {
                if (c === e) { found = true; break }
                if (c.isText) { if ((c.text ?: "").any { !it.isWhitespace() }) return null; continue }
                val cs = c.style ?: continue
                if (cs.display == "none") continue
                // out-of-flow and floating boxes are not on the first formatted line (css-pseudo first-line-with-out-of-flow)
                val pos = cs[NNProp.position].keyword
                if (pos == "absolute" || pos == "fixed" || (cs[NNProp.float].keyword ?: "none") != "none") continue
                return null
            }
            if (!found) return null
            e = p
        }
    }

    // MARK: counters (the port of ios/Runtime/DOM/NNDocument+Counters.swift; style/NNCounters has the algorithm's steps)

    /** Counters for the whole document, after a style pass: the ::before/::after `content` that reads them. */
    /** The quote depth of every ::before/::after and `<q>` (NNDocument+Counters.swift updateQuotes: one depth across the
     *  document, in tree order), after a style pass in a document whose generated content uses quotes. */
    private fun updateQuotes() {
        if (!usesQuotes) return
        val root = root ?: return
        quoteWalk(root, intArrayOf(0))
    }

    private fun quoteWalk(el: NNElement, depth: IntArray) {
        val s = el.style
        if (el.isText || s == null || s.display == "none") return
        val q = el.tag == "q"
        if (q) el.quoteDepth = depth[0] // its marks' depth (NNInlineContent)
        val outer = depth[0]
        val b = el.pseudoBefore
        if (b != null) quotePseudo(b, depth) else if (q) depth[0]++ // the UA's q::before
        for (c in el.styleChildElements) quoteWalk(c, depth)
        val a = el.pseudoAfter
        if (a != null) quotePseudo(a, depth) else if (q) depth[0] = maxOf(0, depth[0] - 1)
        if (s.styleContained) depth[0] = outer // style containment: its quotes change no depth outside it (CSS Contain 2 §3.3)
    }

    private fun quotePseudo(p: NNElement, depth: IntArray) {
        val s = p.style ?: return
        val el = p.parent ?: return
        val content = s[NNProp.content]
        val before = depth[0]
        depth[0] = NNGeneratedContent.quoteDepth(content, before)
        if ((p.quoteDepth ?: 0) == before) return
        p.quoteDepth = before
        if (!NNGeneratedContent.readsQuotes(content)) return
        val counters = if (usesCounters && NNCounters.reads(content)) p.markerCounters else null
        if (setGeneratedChildren(p, NNGeneratedContent.segments(content, el, s, counters, before), s)) {
            el.box?.textDirty = true
            textOwner(el)?.textDirty = true
        }
    }

    private fun updateCounters() {
        if (!usesCounters) return
        val root = root ?: return
        val preceding = arrayOf<List<NNCounter>>(emptyList())
        countElement(root, null, emptyList(), null, preceding)
    }

    /** The element's counters set, null when it has no box (it is then not a sibling counters come from). `preceding`:
     *  the set of the element immediately before in tree order, updated as the walk goes. */
    private fun countElement(el: NNElement, parentId: Any?, parent: List<NNCounter>, sibling: List<NNCounter>?, preceding: Array<List<NNCounter>>): List<NNCounter>? {
        val s = el.style
        if (el.isText || s == null || s.display == "none") return null
        if (s.display == "contents") { // no box: its children count as its parent's (Blink walks the layout tree)
            var last = sibling
            el.pseudoBefore?.let { b -> countPseudo(b, parentId ?: el, parent, last, preceding)?.let { last = it } }
            for (c in el.styleChildElements) countElement(c, parentId, parent, last, preceding)?.let { last = it }
            el.pseudoAfter?.let { a -> countPseudo(a, parentId ?: el, parent, last, preceding)?.let { last = it } }
            return last
        }
        val set = NNCounters.inherit(parent, sibling, preceding[0])
        var listReset: Long? = null
        if (NNListMarker.isList(el)) { // counting down from the number of items it owns when reversed
            val reversed = NNListMarker.start(el, 0).second
            val (start, _) = NNListMarker.start(el, if (reversed) NNListMarker.ownedItems(el) else 0)
            listReset = if (reversed) start + 1L else start - 1L
        }
        var listIncrement: Long? = null
        var listSet: Long? = null
        if (s.listItem) { // by -1 when its list owner is a reversed ol
            listIncrement = if (NNListMarker.owner(el)?.let { NNListMarker.start(it, 0).second } == true) -1L else 1L
            listSet = NNListMarker.int(el.props["value"])
        }
        NNCounters.apply(s, listReset, listIncrement, listSet, el, parentId, set)
        if (s.listItem) set.lastOrNull { it.name == "list-item" }?.let { item ->
            val n = item.value.toInt()
            if (el.listOrdinal != n) { // its marker's text
                el.listOrdinal = n
                el.box?.textDirty = true
                if (el.box == null) textOwner(el)?.textDirty = true // an inline list item: its line
            }
        }
        // a ::marker content reading counters: the item's (the marker is its first child, before ::before)
        val mk = el.markerStyle
        if (s.listItem && mk != null && NNCounters.reads(mk[NNProp.content]) &&
            el.markerCounters?.map { "${it.name}=${it.value}" } != set.map { "${it.name}=${it.value}" }) {
            el.markerCounters = set.map { it.copy() }
            el.box?.textDirty = true
        }
        preceding[0] = set
        // style containment: the subtree reads the counters but changes new ones (NNCounter.sealed)
        val inner = if (s.styleContained) set.map { it.copy().also { c -> c.sealed = true } } else set
        var last: List<NNCounter>? = null
        el.pseudoBefore?.let { last = countPseudo(it, el, inner, null, preceding) }
        for (c in el.styleChildElements) countElement(c, el, inner, last, preceding)?.let { last = it }
        el.pseudoAfter?.let { countPseudo(it, el, inner, last, preceding) }
        return set
    }

    /** A pseudo-element's children for `segments` (NNGeneratedContent.swift setGeneratedChildren): text nodes and
     *  anonymous `<img>` elements (their `src` the content's `url()`, inheriting the pseudo-element's style); true when
     *  they changed. */
    internal fun setGeneratedChildren(p: NNElement, segments: List<NNGeneratedContent.Segment>, style: NNComputedStyle): Boolean {
        val current = p.children.map { if (it.tag == "img") NNGeneratedContent.Segment.Image((it.props["src"] as? NNValue.Str)?.value ?: "") else NNGeneratedContent.Segment.Text(it.text ?: "") }
        if (current == segments) return false
        for (c in p.children) if (c.tag == "img") dropBox(c)
        p.children.clear()
        for (seg in segments) {
            val node = when (seg) {
                is NNGeneratedContent.Segment.Text -> NNElement(allocateNativeId(), NNElement.TEXT_TAG, emptyMap(), seg.text)
                is NNGeneratedContent.Segment.Image -> NNElement(allocateNativeId(), "img", mapOf("src" to NNValue.Str(seg.url)), null).also { styleGeneratedImage(it, style) }
            }
            node.parent = p
            p.children.add(node)
        }
        p.box?.textDirty = true
        return true
    }

    /** The style of a content image: initial values, the pseudo-element's inherited ones (it has no rules of its own). */
    /** The UA's `::marker` rule (ua.ts) for a pseudo-element's marker: the converter files the sheet's copy under `li`,
     *  which author `li::marker` rules share, so it is parsed here once as the table parses it (iOS's uaMarkerRules). */
    private val uaMarkerRules: NNRuleSet by lazy {
        val json = """{"v": 1, "rem": 16, "inherited": [], "tags": {"*": [[0, "marker", {"unicodeBidi": "isolate", "fontVariantNumeric": "tabular-nums", "whiteSpace": "pre", "textTransform": "none"}]]}, "classes": {}}"""
        dev.nextnative.style.NNStyleTable(json.toByteArray()).rules("", "")
    }

    internal fun styleGeneratedImage(img: NNElement, parent: NNComputedStyle) {
        val s = NNStyleResolver.compute(NNRuleSet(emptyList(), NNStyleDependency.none, emptyList()), table = styles, env = env, node = img, parent = parent)
        s[NNProp.display] = NNStyleValue.Keyword("inline-block") // an atomic inline, as the UA's img
        sizeContentImage(s, img)
        if (img.style == s) return
        img.style = s
        restyled[img] = true
    }

    /** A content (or marker) image's size on its style (NNGeneratedContent.swift sizeContentImage): its natural size once
     *  read (the default object size, 300 × 150, for what it lacks), so its line has its width from the start; until
     *  then it is read as background images are, and backgroundLoaded styles it and lays its line out again. */
    internal fun sizeContentImage(s: NNComputedStyle, img: NNElement) {
        val src = (img.props["src"] as? NNValue.Str)?.value ?: return
        val source = if (src.startsWith("data:")) src else resolveAsset(src) ?: return
        val loaded = backgrounds[source]
        if (loaded == null) {
            if (backgroundFailed.contains(source)) return
            val waiting = contentImagesWaiting.getOrPut(source) { ArrayList() }
            if (waiting.none { it === img }) waiting.add(img)
            if (backgroundWaiting[source] == null) { backgroundWaiting[source] = arrayListOf(); loadBackground?.invoke(source) }
            return
        }
        val size = loaded.natural.concrete(null, null, 300f, 150f)
        s[NNProp.width] = NNStyleValue.Num(size[0].toDouble())
        s[NNProp.height] = NNStyleValue.Num(size[1].toDouble())
    }
    private val contentImagesWaiting = HashMap<String, ArrayList<NNElement>>()

    private fun countPseudo(p: NNElement, parentId: Any, parent: List<NNCounter>, sibling: List<NNCounter>?, preceding: Array<List<NNCounter>>): List<NNCounter>? {
        val s = p.style ?: return null
        val el = p.parent ?: return null
        val set = NNCounters.inherit(parent, sibling, preceding[0])
        // a ::before/::after list item: the list-item counter numbers its marker (by -1 in a reversed ol)
        val inc = if (s.listItem) (if (NNListMarker.owner(p)?.let { NNListMarker.start(it, 0).second } == true) -1L else 1L) else null
        NNCounters.apply(s, null, inc, null, p, parentId, set)
        if (s.listItem) set.lastOrNull { it.name == "list-item" }?.let { item ->
            val n = item.value.toInt()
            if (p.listOrdinal != n) { p.listOrdinal = n; p.box?.textDirty = true }
        }
        val content = s[NNProp.content]
        if (NNCounters.reads(content)) {
            // a counter() of a name the element does not have instantiates it at 0 (CSS Lists 3 §4.4.2)
            for (part in (content as NNStyleValue.Lst).items) {
                val f = (part as? NNStyleValue.Lst)?.items ?: continue
                if (f.size < 2 || (f[0].keyword != "counter" && f[0].keyword != "counters")) continue
                val name = f[1].keyword ?: continue
                if (set.none { it.name == name }) NNCounters.instantiate(name, 0L, p, parentId, set)
            }
            p.markerCounters = set // its counters (updateQuotes)
            val text = NNGeneratedContent.text(content, el, s, set, p.quoteDepth ?: 0)
            if (NNGeneratedContent.hasImages(content)) { // text runs and images
                if (setGeneratedChildren(p, NNGeneratedContent.segments(content, el, s, set, p.quoteDepth ?: 0), s)) {
                    el.box?.textDirty = true
                    textOwner(el)?.textDirty = true
                }
            } else if (p.children.firstOrNull()?.text != text) {
                p.children.clear()
                if (text.isNotEmpty()) {
                    val node = NNElement(allocateNativeId(), NNElement.TEXT_TAG, emptyMap(), text)
                    node.parent = p
                    p.children.add(node)
                }
                p.box?.textDirty = true
                el.box?.textDirty = true
                textOwner(el)?.textDirty = true
            }
        }
        preceding[0] = set
        return set
    }

    // MARK: boxes

    internal fun ensureBox(el: NNElement): NNBox {
        if (el.firstLetterStyle != null || el.floatedLetterHost != null) placeFloatedLetter(el) // a drop cap
        val kind = boxKind(el)
        el.box?.let { if (it.kind == kind) return it }
        val scroll = el.box?.takeIf { it.scrollsVertically && (it.kind == NNBox.Kind.VIRTUAL || kind == NNBox.Kind.VIRTUAL) }?.let { scrollOffset(it) }
        el.box?.let { dropBox(el) }
        val box = NNBox(kind, el, false, this)
        el.box = box
        if (scroll != null && scroll > 0f) shiftBoxScroll(box, scroll.toDouble())
        restyled[el] = true // a new box needs its style applied
        return box
    }

    /** Releases an element's box (its kind changed, or the element went away). */
    internal fun dropBox(el: NNElement) {
        val box = el.box ?: return
        el.box = null
        releaseLater(box)
    }

    private fun boxKind(el: NNElement): NNBox.Kind {
        if (el.virtual != null) return NNBox.Kind.VIRTUAL
        if (el.tag == "svg") return NNBox.Kind.HOSTED
        if (el.web != null) return NNBox.Kind.WEB
        if (el.override != null) return NNBox.Kind.NATIVE
        if (control(el) != null) return NNBox.Kind.CONTROL
        if (el.tag == "img" || el.media != null) return if (imageFallback(el) != null) NNBox.Kind.TEXT else NNBox.Kind.IMAGE // a broken <img>: its alt text
        val display = el.style?.display ?: "block"
        tableKind(el, display)?.let { return it }
        if (display == "grid" || display == "inline-grid") return NNBox.Kind.GRID
        if (display == "flex" || display == "inline-flex") return NNBox.Kind.CONTAINER
        // A text leaf paints directly on its box. A horizontal scrollport needs its
        // text in a separate anonymous child, inside the scrolling content view.
        if (el.style?.get(NNProp.overflowX)?.keyword.let { it == "auto" || it == "scroll" }) return NNBox.Kind.CONTAINER
        val kids = layoutChildren(el)
        sawRunFloat = false
        // an empty list item showing a marker: a line of its own for the marker (NNInlineContent.keepsMarkerLine)
        val inline = (kids.isNotEmpty() || el.markerStyle != null && el.style?.listItem == true) && kids.all { isInlineLevel(it) }
        // floats in its text are its items (dom/NNFloats): a container
        return if (inline && !sawRunFloat && (loneBlockAtomic(kids) == null || keepsFirstLine(el))) NNBox.Kind.TEXT else NNBox.Kind.CONTAINER
    }
    /** `isInlineLevel` met a float (`boxKind`). */
    private var sawRunFloat = false

    /** A float in a run of inline content: it does not end the run (its container places it on the line it is met on). */
    private fun isRunFloat(el: NNElement): Boolean {
        if (el.isText) return false
        val k = el.style?.get(NNProp.float)?.keyword ?: return false
        return k != "none"
    }

    /** An absolute box in a run of inline content (a `before:absolute` overlay of a link, an `absolute inset-0` span in
     *  a card's title: the stretched-link pattern): out of flow, it does not end the run; its container holds it at its
     *  static position on the line it is met on (NNBox.staticPoint). Not in flex and grid containers, whose absolute
     *  children Yoga places. One whose containing block is an inline element of the run (`relative` on a link with an
     *  `after:absolute after:bottom-0` underline) is placed against that inline's line fragments (`inlineContainingBlock`).
     *  iOS's twin. */
    private fun isRunAbsolute(el: NNElement): Boolean = !el.isText && el.style?.get(NNProp.position)?.keyword == "absolute"

    /** The inline element (of the run an absolute box is met in, inside `container`) that is the absolute box's
     *  containing block (CSS 2.1 §10.1: a positioned inline ancestor nearer than any block), null when it is a block's:
     *  the container itself, also when it is a positioned inline laid out as a block box (one wrapping blocks).
     *  (Transforms and containment do not apply to inline boxes: only `position` makes one.) iOS's twin. */
    private fun inlineContainingBlock(el: NNElement, container: NNElement): NNElement? {
        var p = el.parent
        while (p != null && p !== container) {
            val s = p.style ?: break
            if (s.display != "inline" && s.display != "contents") break
            if (s.display == "inline" && NNInlineContent.isPositioned(s)) return p
            p = p.parent
        }
        return null
    }

    /** Collapsible white space only (a text node of spaces, tabs and newlines outside `pre`). */
    private fun isCollapsibleSpace(node: NNElement): Boolean {
        if (!isWhiteSpaceText(node)) return false
        val ws = node.parent?.style?.get(NNProp.whiteSpace)?.keyword
        return !(ws != null && (ws.startsWith("pre") || ws == "break-spaces"))
    }

    /** A text node of document white space only (spaces, tabs, segment breaks), whatever its white-space. */
    private fun isWhiteSpaceText(node: NNElement): Boolean {
        if (!node.isText) return false
        val t = node.text ?: return false
        return t.all { it == ' ' || it == '\n' || it == '\t' || it == '\r' || it == '\u000C' }
    }

    /** Children taking part in `el`'s layout: `display: contents` replaced by its children, `none` dropped; so is an
     *  inline element wrapping blocks that paints nothing of its own (`paintsNothing`). */
    internal fun layoutChildren(el: NNElement): List<NNElement> {
        val out = ArrayList<NNElement>()
        val closedDetails = skipsContents(el) // its own text is in the hidden body too (NNDetails)
        for (c in el.flowChildren) {
            if (c.isText) { if (!closedDetails) out.add(c); continue }
            val s = c.style ?: continue
            if (s.display == "none") continue
            if (s.display == "contents") { out.addAll(layoutChildren(c)); continue }
            if (s.display == "inline" && c.flowChildren.any { !it.isText } && splices(c, s)) {
                dropBox(c) // a box kept from before holds its items' Yoga nodes (as display: contents)
                out.addAll(layoutChildren(c))
                continue
            }
            if (s.display == "inline" && c.flowChildren.any { !it.isText }) {
                val pieces = splitPieces(c, s)
                if (pieces != null) { dropBox(c); out.addAll(pieces); continue }
            }
            out.add(c)
        }
        return out
    }

    /** Block-in-inline (CSS 2.1 §9.2.1.1), the lean way (NNDocument.swift `paintsNothing`): an inline element wrapping
     *  block-level boxes that paints nothing of its own (no background, border, padding, side margins, text decoration,
     *  outline, shadow, offset or effect; no event handlers; not a link, button or label) is laid out as its children:
     *  its text joins the lines before and after, the blocks' margins collapse and are trimmed with their new siblings'. */
    /** Bumped once a flush's styles are resolved: block-in-inline decisions (`NNElement.spliced`) hold until the next. */
    private var spliceGeneration = 0
    private fun splices(el: NNElement, s: NNComputedStyle): Boolean {
        if (el.splicedGeneration == spliceGeneration) return el.spliced // decided once per flush (launch cost)
        val saw = sawRunFloat
        // one that paints only on its line fragments (a background, a shadow, an outline, borders of no width) with no
        // line content: nothing of it shows (its fragments are empty: CSS 2.1 §9.4.2), as Chrome
        // (most inline elements hold no block: asked first, the style tests only for those that do)
        var value = false
        val nothing = holdsBlock(el) && paintsNothing(el, s)
        if (nothing || holdsBlock(el) && paintsOnlyLines(el, s)) {
            val kids = layoutChildren(el)
            value = !kids.all { isInlineLevel(it) } &&
                (nothing || kids.none { isInlineLevel(it) && !isRunAbsolute(it) && !isRunFloat(it) && !isCollapsibleSpace(it) })
        }
        sawRunFloat = saw
        el.splicedGeneration = spliceGeneration
        el.spliced = value
        return value
    }

    /** Block-in-inline (CSS 2.1 §9.2.1.1) for an inline element wrapping blocks that paints a box of its own: split around
     *  its blocks when that differs from one block box (its lines are not empty: text or atomic inlines beside the
     *  blocks, padding, border or side margins, CSS 2.1 §9.4.2). Its pieces in its place among its parent's children: the element once per inline part (NNSplitInline.parts)
     *  and its blocks between them (moved by its relative offset, faded by its opacity: `splitCarry`). null: not split.
     *  Decided once per flush. iOS's twin (NNDocument.swift splitPieces). */
    private fun splitPieces(el: NNElement, s: NNComputedStyle): List<NNElement>? {
        el.split?.let { if (it.generation == spliceGeneration) return it.pieces }
        // most inline elements hold no block: not split, decided without allocating (every flush asks again)
        if (!holdsBlock(el) || el.tag in splitExcluded) { el.split = null; return null }
        val parts = arrayListOf(ArrayList<NNElement>())
        val nested = arrayListOf(ArrayList<Pair<NNElement, Int>>())
        val pieces = arrayListOf(el)
        val counts = HashMap<NNElement, Int>()
        var lines = false
        val saw = sawRunFloat
        for (k in layoutChildren(el)) {
            if (isSplit(k)) {
                val n = counts[k] ?: 0
                counts[k] = n + 1
                nested.last().add(k to n)
                parts.last().add(k)
                lines = true
            } else if (isInlineLevel(k)) {
                parts.last().add(k)
                if (!isRunAbsolute(k) && !isRunFloat(k) && !isCollapsibleSpace(k)) lines = true
            } else {
                pieces.add(k); pieces.add(el)
                parts.add(ArrayList()); nested.add(ArrayList())
            }
        }
        sawRunFloat = saw
        fun px(p: NNProp) = s[p].number ?: 0.0
        // (top / bottom padding and borders only: split, its parts make no line, NNInlineContent; one block box would
        // take them as its own)
        val spaced = listOf(NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft, NNProp.marginLeft, NNProp.marginRight).any { px(it) != 0.0 } ||
            NNProp.borderStyles.zip(listOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth))
                .any { (st, w) -> s[st].keyword != "none" && s[st].keyword != "hidden" && px(w) > 0.0 }
        val value = parts.size > 1 && (lines || spaced)
        el.split = dev.nextnative.text.NNSplitInline(spliceGeneration, if (value) pieces else null, if (value) parts else emptyList(), if (value) nested else emptyList())
        if (value) splitSeen = spliceGeneration
        return if (value) pieces else null
    }
    /** Elements Chrome never lays out as an inline box (a `display: inline` fieldset or button is an inline-block there),
     *  and replaced ones. iOS's twin. */
    private val splitExcluded = setOf("img", "video", "audio", "select", "textarea", "input", "ruby", "svg", "math",
        "fieldset", "legend", "button", "iframe", "canvas", "object", "embed", "meter", "progress")
    /** The last `spliceGeneration` an inline was split in: blocks look for split ancestors then only. */
    private var splitSeen = -1

    /** Whether an inline element may hold a block-level box (through inline and `display: contents` elements): the
     *  splice and split decisions' cheap first test, without the lists `layoutChildren` builds. iOS's twin. */
    private fun holdsBlock(el: NNElement): Boolean {
        for (c in el.flowChildren) {
            if (c.isText) continue
            val d = c.style?.display ?: continue
            if (d == "none" || c.tag == "br") continue
            if (d == "inline" || d == "contents") { if (holdsBlock(c)) return true; continue }
            if (d.startsWith("inline-") || isRunFloat(c) || isRunAbsolute(c)) continue
            return true
        }
        return false
    }

    /** An inline element split around its blocks in this flush (`splitPieces`). */
    internal fun isSplit(el: NNElement): Boolean {
        val d = el.split ?: return false
        return d.generation == spliceGeneration && d.pieces != null
    }

    /** The part of each split inline in a run (NNInlineContent.parts): the k-th occurrence of a split inline among the
     *  container's children is its part k, and the split inlines inside that part their parts in it. */
    private fun noteParts(el: NNElement, k: Int, into: HashMap<NNElement, NNInlineContent.Part>) {
        val d = el.split ?: return
        if (k >= d.parts.size) return
        into[el] = NNInlineContent.Part(d.parts[k], k == 0, k == d.parts.size - 1)
        for ((j, n) in d.nested[k]) noteParts(j, n, into)
    }

    /** The nearest positioned split inline around a block of it (between it and `container`): the containing block of
     *  the block's absolute descendants (CSS 2.1 §10.1; NNBox.foreignSplit). iOS's twin. */
    private fun positionedSplit(child: NNElement, container: NNElement): NNElement? {
        var p = child.parent
        while (p != null && p !== container) {
            val s = p.style
            if (isSplit(p) && s != null && NNInlineContent.isPositioned(s)) return p
            p = p.parent
        }
        return null
    }

    /** A split inline's blocks in this flush (splitPieces), with the x of its relative offset (getBoundingClientRect:
     *  each block a fragment as wide as the container's content box, NNFormsBridge.lineRects). iOS's twin (frames(of:)). */
    internal fun splitBlocks(el: NNElement): List<Pair<NNElement, Float>> {
        val d = el.split ?: return emptyList()
        val pieces = d.pieces ?: return emptyList() // (as of its last sync)
        val container = layoutParent(el)?.let(::boxOwner) ?: return emptyList() // (a details' body: its ::details-content box)
        return pieces.filter { it !== el && it.box != null }.map { it to splitCarry(it, container, lastSync = true)[0] }
    }

    /** What a block inside split inlines takes from them: their relative offsets (CSS 2.1 §9.2.1.1) and opacity
     *  (dx, dy, alpha). iOS's twin. */
    private fun splitCarry(child: NNElement, container: NNElement, lastSync: Boolean = false): FloatArray {
        var dx = 0f; var dy = 0f; var alpha = 1f
        var p = layoutParent(child)
        while (p != null && p !== container) {
            val s = p.style
            if ((if (lastSync) p.split?.pieces != null else isSplit(p)) && s != null) {
                alpha *= (s[NNProp.opacity].number ?: 1.0).toFloat()
                if (s[NNProp.position].keyword == "relative") {
                    fun px(q: NNProp) = (s[q].number ?: 0.0).toFloat()
                    dx += if (s[NNProp.left].keyword == "auto") -px(NNProp.right) else px(NNProp.left)
                    dy += if (s[NNProp.top].keyword == "auto") -px(NNProp.bottom) else px(NNProp.top)
                }
            }
            p = layoutParent(p)
        }
        return floatArrayOf(dx, dy, alpha)
    }

    /** An inline that paints nothing but on its line fragments (`splices`): a background, a shadow, an outline, borders of
     *  no width (Tailwind's preflight sets `border-style: solid` on every element), no padding or side margins. iOS's twin. */
    private fun paintsOnlyLines(el: NNElement, s: NNComputedStyle): Boolean {
        if (el.tag in spliceTags || el.tag in splitExcluded) return false
        for (p in spliceProps) if (s[p] != spliceInitial[p] && p !in lineProps) return false
        val widths = listOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth)
        if (!NNProp.borderStyles.zip(widths).all { (st, w) -> s[st].keyword == "none" || s[st].keyword == "hidden" || (s[w].number ?: 0.0) == 0.0 }) return false
        return el.props.keys.none { it.startsWith("on") }
    }
    private val lineProps = setOf(NNProp.backgroundColor, NNProp.backgroundImage, NNProp.boxShadow, NNProp.outlineStyle)

    private fun paintsNothing(el: NNElement, s: NNComputedStyle): Boolean {
        if (el.tag in spliceTags) return false
        for (p in spliceProps) if (s[p] != spliceInitial[p]) return false
        if (!NNProp.borderStyles.all { s[it].keyword == "none" || s[it].keyword == "hidden" }) return false
        return el.props.keys.none { it.startsWith("on") }
    }
    private val spliceInitial = NNComputedStyle.initial
    private val spliceTags = setOf("a", "button", "label", "summary", "img", "video", "audio", "select", "textarea", "input", "ruby", "svg")
    /** (Not `contain`: containment does not apply to a non-atomic inline box, Contain 2 §3; WPT
     *  contain-layout-independent-formatting-context-003's `contain: layout` span.) */
    private val spliceProps = listOf(NNProp.position, NNProp.paddingTop, NNProp.paddingRight, NNProp.paddingBottom, NNProp.paddingLeft,
        NNProp.marginLeft, NNProp.marginRight, NNProp.backgroundColor, NNProp.backgroundImage, NNProp.boxShadow, NNProp.outlineStyle,
        NNProp.textDecorationLine, NNProp.opacity, NNProp.filter, NNProp.transform, NNProp.translate, NNProp.rotate, NNProp.scale,
        NNProp.mixBlendMode, NNProp.clipPath, NNProp.maskImage, NNProp.float)

    /** Inline content: text, atomic inlines, and inline elements without block-level descendants (an inline element
     *  wrapping blocks is treated as a block box instead of being split as CSS would). */
    private fun isInlineLevel(el: NNElement): Boolean {
        if (el.isText || isAtomicInline(el)) return true
        if (el.tag == "br") return true // whatever its display (`isAtomicInline`)
        if (isRunFloat(el) || isRunAbsolute(el)) { sawRunFloat = true; return true }
        if (el.style?.display != "inline" || el.tag == "img" || el.media != null || el.tag == "svg" || el.override != null) return false
        return layoutChildren(el).all { isInlineLevel(it) }
    }

    /** Where a container's text-align puts an inline-level box alone on its line, as Yoga's cross-axis alignment in the
     *  container (whose start is its right in rtl). */
    /** A box as wide as its content (shrink-to-fit: CSS 2.1 §10.3.5, §10.3.7, §10.3.9): `w-fit` and the like, an
     *  inline-level box on its own line, a float, an absolutely positioned box without both horizontal insets, a flex
     *  item that is not stretched in a column or does not grow in a row. */
    internal fun contentSized(box: NNBox, s: NNComputedStyle): Boolean {
        val p = box.placement ?: return false
        val w = s[NNProp.width].keyword
        if (w != "auto" && w != "fit-content" && w != "max-content") return false
        if (p.inlineAlign != null || p.replacedAlign != null || p.atomic || p.floating || p.shrinkToFit) return true
        val position = s[NNProp.position].keyword
        if (position != "absolute" && position != "fixed") return false
        return s[NNProp.left] == AUTO || s[NNProp.right] == AUTO
    }

    private fun lineAlign(s: NNComputedStyle): Int = when (s.textAlignSide) {
        "center" -> NNYoga.ALIGN_CENTER
        "right" -> if (s.isRTL) NNYoga.ALIGN_FLEX_START else NNYoga.ALIGN_FLEX_END
        else -> if (s.isRTL) NNYoga.ALIGN_FLEX_END else NNYoga.ALIGN_FLEX_START
    }

    /** > 0 while the descendants of a box with layout or paint containment are synced: it is the containing block of
     *  their `position: fixed` boxes (CSS Containment 2 §3.2), which are placed in it as absolute ones. */
    internal var fixedContainers = 0
    /** Ancestors of the box being synced that are the containing block of absolute descendants (positioned,
     *  transformed, contained): none, and an absolute box's containing block is the initial one (NNYoga `initialBlock`). */
    internal var blockContainers = 0
    /** Those boxes, and per Yoga root being synced (a table cell, grid item, atomic inline, float) the count of them
     *  outside it and the root (NNBox.foreignBlock). */
    internal val blockContainerBoxes = ArrayList<NNBox>()
    internal val cellMarks = ArrayList<Pair<Int, NNBox>>()
    /** Blocks of positioned split inlines being synced (NNBox.foreignSplit): the count of `blockContainerBoxes` with
     *  its container's box pushed for it, and the inline's id. */
    private val splitBlocks = ArrayList<Pair<Int, Int>>()
    /** An absolute box's containing block when it is outside the Yoga root being synced (nothing between is one): for a
     *  table cell a positioned row, row group or table (never shorter than its grid: resolveTableHeights), or a box
     *  outside the table; for a grid item the grid or a box around it (CSS 2.1 §10.1: Yoga would take the item).
     *  With none outside it (and no fixed container), the initial containing block's: the root's box, laid out against
     *  as the viewport at the document's origin (NNBox.foreignPaddingBox; wpt-layout-flexgrid-9: `right: 0` in a float,
     *  `inset: 0; margin: auto` in a grid item are at the viewport's edge and centre, as in Chrome). */
    private fun foreignBlock(): NNBox? {
        val mark = cellMarks.lastOrNull() ?: return null
        if (blockContainerBoxes.size != mark.first) return null
        if (mark.first == 0) return if (blockContainers == 0 && fixedContainers == 0 && !updatingLists) root?.box else null
        val block = blockContainerBoxes.last()
        return if (block === mark.second) null else block
    }
    /** Per <html>: whether its <body>'s overflow is the viewport's (`propagateOverflow`). */
    private val bodyOverflowPropagates = java.util.WeakHashMap<NNElement, Boolean>()

    /** An atomic inline (CSS 2.1 §9.2.2): an inline-block, inline-flex, inline-grid or inline-table box, or a replaced
     *  element (an image, an inline svg, a form control) that is inline-level. It sits on a line of text as one box, laid
     *  out on its own (NNBox.layoutAtomics). Virtual lists are not. The twin of iOS's isAtomicInline. */
    /** A `<br>` is a forced line break whatever its display (Chrome's LayoutBR: WPT flexbox-baseline-multi-line-vert-001's
     *  reference sets `display: inline-block` on every child, its `<br>` included). iOS's twin. */
    internal fun isAtomicInline(el: NNElement): Boolean {
        if (el.isText || el.tag == "br") return false
        return when (el.style?.display) {
            // an inline-table too, on its first row's baseline (KaTeX's `vlist-t` stacks: NNDocument.swift isAtomicInline)
            "inline-block", "inline-flex", "inline-grid", "inline-table" -> el.virtual == null && el.web == null
            "inline" -> el.tag == "img" || el.media != null || el.tag == "svg" || control(el) != null || el.override != null // (a Lottie canvas: render/NNLottieHost)
            else -> false
        }
    }

    /** The atomic inline of a run that holds nothing else but collapsible white space, laid out as a block-level child
     *  instead of as text: an inline-block (inline-flex, inline-grid) on a line box of its own (lineStrut, aligned after
     *  the layout), a form control as before (its baseline is its text's). An image or svg alone on its line is not: it
     *  sits on the line's strut like any atomic inline (Chrome: 31 px for a 24 px icon). */
    private fun loneBlockAtomic(run: List<NNElement>): NNElement? {
        var lone: NNElement? = null
        for (node in run) {
            if (node.isText) {
                if (!isCollapsibleSpace(node)) return null
                continue
            }
            if (lone != null || !isAtomicInline(node) || node.tag == "img" || node.media != null || node.tag == "svg") return null
            lone = node
        }
        return lone
    }

    /** The atomic inlines of a text box (`els`, in text order): each synced as a Yoga root of its own (laid out by the
     *  text box's measure, NNBox.layoutAtomics) and taken as the text box's items (their views are its children). A text
     *  box whose atomics changed is measured again. The twin of iOS's syncAtomics. */
    private fun syncAtomics(host: NNBox, els: List<NNElement>, alphas: List<Float>? = null) {
        if (els.isEmpty() && host.items.isEmpty()) return
        val boxes = ArrayList<NNBox>(els.size)
        for ((i, el) in els.withIndex()) {
            val s = el.style ?: continue
            val b = ensureBox(el)
            val place = NNYoga.Placement(viewportHeight = env.height, viewportWidth = env.width.toDouble(), atomic = true)
            sync(el, b, place, s[NNProp.width] is NNStyleValue.Num)
            if (alphas != null && i < alphas.size) b.inlineAlpha = alphas[i] // a new text: its inline ancestors' opacity
            b.lineStrut = null // on a line of text, not alone on its own
            b.lineBaseline = null
            b.inlineHost = host
            NNYogaNative.detach(b.yoga) // a block-level child before
            boxes.add(b)
        }
        host.setItems(boxes)
        // their percentage heights' containing block: the block's explicit height, else its laid-out one where its
        // container fixes it (checked after each layout: resolveAtomicBlockHeights)
        val block = host.owner
        val explicit = if (boxes.isEmpty()) null else block?.let { definiteContentHeight(it) }
        host.atomicsHeightFromLayout = explicit == null && !host.atomicsHeightUnstable && boxes.any { hasPercentHeight(it) } &&
            block != null && isDefiniteHeight(block)
        host.atomicsBlockHeight = explicit ?: Float.NaN // (a height from the layout: after this flush's first one, resolveAtomicBlockHeights)
        if (host.atomicsHeightFromLayout && heightFromLayoutHosts.none { it === host }) heightFromLayoutHosts.add(host)
        if (boxes.any { NNYogaNative.isDirty(it.yoga) }) NNYogaNative.markDirty(host.yoga)
    }

    /** A height, min-height or max-height in percent (of the block's height: CSS 2.1 §10.5, §10.7). */
    private fun hasPercentHeight(box: NNBox): Boolean {
        val s = box.owner?.style ?: return false
        return listOf(NNProp.height, NNProp.minHeight, NNProp.maxHeight).any { s[it] is NNStyleValue.Percent || s[it] is NNStyleValue.Lst }
    }

    /** Text boxes whose atomic inlines' percentage heights resolve against their block's laid-out height
     *  (NNBox.atomicsHeightFromLayout). */
    private val heightFromLayoutHosts = ArrayList<NNBox>()

    /** After a layout: the text boxes of `heightFromLayoutHosts` take their block's new content height; true when the
     *  document lays out once more. A height that changes again (`again`: in the same flush) depends on the atomics
     *  themselves, a cycle Chrome breaks by sizing the block with their percentages as `auto`: they stay `auto`. iOS's
     *  twin. */
    private fun resolveAtomicBlockHeights(again: Boolean): Boolean {
        var changed = false
        heightFromLayoutHosts.removeAll { host ->
            if (host.isReleased || host.releasing || !host.atomicsHeightFromLayout) return@removeAll true
            val h = host.owner?.let { laidOutContentHeight(it) } ?: Float.NaN
            if (h == host.atomicsBlockHeight || h.isNaN() && host.atomicsBlockHeight.isNaN()) return@removeAll false
            changed = true
            if (again) {
                host.atomicsHeightUnstable = true
                host.atomicsHeightFromLayout = false
                host.atomicsBlockHeight = Float.NaN
                return@removeAll true
            }
            host.atomicsBlockHeight = h
            false
        }
        return changed
    }

    /** The content-box height of `el`'s box as last laid out (CSS px). */
    private fun laidOutContentHeight(el: NNElement): Float? {
        val b = el.box ?: return null
        if (b.layoutFrame[3] < 0) return null
        return maxOf(0f, b.layoutFrame[3] - b.insets[1] - b.insets[3])
    }

    /** Whether `el`'s height is definite (CSS Sizing 3 §2.1): a length, a percentage of a definite height, or fixed by its
     *  container though CSS gives it none: an absolutely positioned box with both vertical insets (CSS 2.1 §10.6.4), a
     *  stretched item of a row flex container or of a grid (CSS Flexbox §9.8, Grid §11.3), an item of a column flex
     *  container whose height is definite (its post-flexing size, Flexbox §9.8). iOS's twin. */
    private fun isDefiniteHeight(el: NNElement, depth: Int = 0): Boolean {
        val s = el.style ?: return false
        if (depth >= 32) return false
        var parent = el.parent
        while (parent != null && parent.style?.display == "contents") parent = parent.parent
        when (val h = s[NNProp.height]) {
            is NNStyleValue.Num -> return true
            is NNStyleValue.Percent -> {
                // an absolute or fixed box's: of its containing block's padding box, sized before it (CSS 2.1 §10.5)
                val position = s[NNProp.position].keyword
                if (position == "absolute" || position == "fixed") return true
                return parent?.let { isDefiniteHeight(it, depth + 1) } ?: true // the root: the viewport
            }
            else -> {
                if (h.keyword != "auto") return false
                // an aspect-ratio box: the height its ratio gives from its width (CSS Sizing 4 §5.1; its content may make
                // it taller: resolveRatioContents)
                if ((s[NNProp.aspectRatio].number ?: 0.0) > 0.0) return true
            }
        }
        fun inset(v: NNStyleValue?) = v is NNStyleValue.Num || v is NNStyleValue.Percent
        val position = s[NNProp.position].keyword
        if (position == "absolute" || position == "fixed") return inset(s[NNProp.top]) && inset(s[NNProp.bottom])
        val ps = parent?.style ?: return false
        val flex = ps.display == "flex" || ps.display == "inline-flex"
        if (!flex && ps.display != "grid" && ps.display != "inline-grid") return false
        if (flex && (ps[NNProp.flexDirection].keyword ?: "row").startsWith("column")) return isDefiniteHeight(parent, depth + 1)
        val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: ps[NNProp.alignItems].keyword ?: "normal"
        return (align == "stretch" || align == "normal") && s[NNProp.marginTop].keyword != "auto" && s[NNProp.marginBottom].keyword != "auto"
    }

    /** The content-box height of `el` when CSS gives it explicitly (CSS 2.1 §10.5: a length, or a percentage of such a
     *  height; the root's percentage of the viewport): what an atomic inline's percentage height resolves against
     *  (NNBox.atomicsBlockHeight; null: `auto`). iOS's twin. */
    private fun definiteContentHeight(el: NNElement): Float? {
        val s = el.style ?: return null
        fun px(p: NNProp) = (s[p].number ?: 0.0).toFloat()
        val outer: Float? = when (val h = s[NNProp.height]) {
            is NNStyleValue.Num -> h.value.toFloat()
            is NNStyleValue.Percent -> {
                val parent = el.parent
                val position = s[NNProp.position].keyword
                val block = if (position == "absolute") absoluteBlockHeight(el)
                    else if (position == "fixed") env.height.toFloat() // the viewport
                    else if (parent != null) definiteContentHeight(parent) else env.height.toFloat() // the root: the viewport
                block?.let { it * (h.value / 100).toFloat() }
            }
            // (an inline picture's `h-full` chain under `w-[200px] aspect-[2/1]`, WPT intrinsic-percent-replaced-016)
            else -> NNIntrinsic.ratioGivenHeight(el, s)?.toFloat()
        }
        if (s[NNProp.boxSizing].keyword == "content-box") return outer?.let { maxOf(0f, it) }
        val padding = verticalPadding(s) ?: return null // a percentage: from the layout
        return outer?.let { maxOf(0f, it - padding - px(NNProp.borderTopWidth) - px(NNProp.borderBottomWidth)) }
    }

    /** What an absolutely positioned box's percentage height resolves against: its containing block's padding box (CSS
     *  2.1 §10.5), the nearest positioned ancestor's when CSS gives it a height, else the initial containing block's (the
     *  viewport); null when that ancestor's height is `auto` or its padding a percentage (a `relative pt-[56%] h-0` ratio
     *  box): both known only after the layout, which then gives it (isDefiniteHeight, resolveAtomicBlockHeights). */
    private fun absoluteBlockHeight(el: NNElement): Float? {
        var p = el.parent
        while (p != null && (p.style?.get(NNProp.position)?.keyword ?: "static") == "static") p = p.parent
        val block = p ?: return env.height.toFloat()
        val bs = block.style ?: return env.height.toFloat()
        val padding = verticalPadding(bs) ?: return null
        return definiteContentHeight(block)?.let { it + padding }
    }

    /** A box's top plus bottom padding; null when one is a percentage (or a calc() list): of the width of the box's
     *  containing block (CSS 2.1 §8.4), a layout value. */
    private fun verticalPadding(s: NNComputedStyle): Float? {
        var sum = 0f
        for (p in arrayOf(NNProp.paddingTop, NNProp.paddingBottom)) {
            val v = s[p]
            if (v is NNStyleValue.Percent || v is NNStyleValue.Lst) return null
            sum += (v.number ?: 0.0).toFloat()
        }
        return sum
    }

    /** Elements of a text that kept a box from when they were not inline-level: the box goes (NNInlineContent). */
    private fun dropStale(content: NNInlineContent) {
        for (el in content.staleBoxes) dropBox(el)
    }

    // A fixed descendant is collected outside its parent's items. Never skip
    // the path that re-registers it, even through display:contents wrappers.
    private var fixedVisits = 0

    internal fun sync(el: NNElement, box: NNBox, place0: NNYoga.Placement, definiteWidth: Boolean) {
        box.reuseLocalLayout = false
        val computed = el.style ?: return
        val s = box.tablePart.adjust(computed) // borders and padding a table replaces
        // with the values of its running layout animations (NNLayoutAnimations)
        val ya = if (layoutAnimations.isEmpty) s else layoutAnimations.layoutStyle(el, s)
        val ys = if (anchors.isEmpty) ya else anchors.usedStyle(el, ya) // insets, sizes and margins an anchor placed (dom/NNAnchors)
        box.animatedStyle = if (layoutAnimations.state(el)?.current?.isNotEmpty() == true) ys else null
        var place = place0
        val nonReplaced = box.kind == NNBox.Kind.CONTAINER || box.kind == NNBox.Kind.TEXT || box.kind == NNBox.Kind.GRID
        if (place.nonReplaced != nonReplaced) place = place.copy(nonReplaced = nonReplaced)
        val centers = box.kind == NNBox.Kind.CONTAINER && el.tag == "button" && !s.display.endsWith("flex")
        if (place.centersContent != centers) place = place.copy(centersContent = centers)
        if (!place.isRoot && box.isSynced(place, definiteWidth) && !restyled.containsKey(el) &&
            layoutAnimations.isEmpty && anchors.isEmpty && !svgRefsActive && topLayer.entries.isEmpty() &&
            !usesCounters && !usesQuotes && deferredHeights.isEmpty() && !NNYogaNative.isDirty(box.yoga)) {
            box.reuseLocalLayout = true
            return
        }
        val fixedBefore = fixedVisits
        val mixed = NNYoga.hasMixedLengths(ys) || NNYoga.percentWidthLimits(ys)
        if (mixed) { // `max-w-[calc(100%-2rem)]`: resolved against the containing block (NNYoga)
            val block = containingBlock(ys, box, place)
            place = place.copy(blockWidth = block[0], blockHeight = block[1], staticX = block[2], staticY = block[3], contentSizedBlock = contentSizedBlock(ys, box))
            mixedLengthBoxes.add(box)
        }
        val ratio = NNYoga.ratioMinimum(ys, place)
        if (ratio) ratioMinimums.add(box)
        if (place.stretchedHeight) stretchedRatios.add(box)
        if (NNYoga.intrinsicHeightLimit(ys, place)) intrinsicHeights.add(box)
        if (restyled.containsKey(el) || box.placement != place) {
            box.placement = place
            animatedStacking(box, s)
            box.apply(s, place)
            // no before-change style (first rendered, shown again after `display: none`): mounted now even when the style
            // equals the one it last mounted (shown again as it was), so `animate` takes it (and ends what ran before)
            if (el.startingStyle != null) box.mark(NNBox.MOUNT_PAINT)
            box.ratioWidth = Float.NaN // its node's width and min-width are the style's again
            box.ratioExtra = 0f // and its height and padding
            if (ys !== s) NNYoga.apply(ys, box.yoga, place) // the box paints its own style
            // the min-height the style gave it (a px width's ratio height, else none): what resolveRatioMinimums compares
            if (ratio) { ratioMinimumSet[box] = ys[NNProp.width].number?.let { NNYoga.ratioHeight(ys, it.toFloat()) } ?: Float.NaN; ratioFixed.remove(box) }
        } else if ((box.table?.appliedMinHeight ?: 0f) != 0f) {
            // the style's min-height again, not its rows' (resolveTableHeights; NNTable's sync resets it: NNDocument.swift)
            NNYoga.apply(ys, box.yoga, place)
            box.ratioWidth = Float.NaN
        }
        if (el.tag == "body") box.paintsCanvas = paintsCanvas(el)
        syncSVGRefs(el, box, s) // filter / clip-path / mask url(#id) of an HTML box (render/NNSVGBoxEffects)
        NNIntrinsic.ownMargins(box, s) // block flow: the children it collapses with join them (syncItems)
        val containment = s.containment(box.kind == NNBox.Kind.IMAGE || box.kind == NNBox.Kind.HOSTED)
        // a transform makes the box the containing block of its fixed descendants too (Transforms 1 §2): they move and
        // scroll with it (WPT transform-abspos-003), as its absolute ones (NNStacking.isContainingBlock); so do a
        // filter, a backdrop filter, a perspective, preserve-3d and a will-change naming one (NNStacking.transformsBlock)
        val containsFixed = NNContainment.isContainer(containment) || NNStacking.transformsBlock(s, place.isRoot)
        // (a replaced image too: sized as if it had no natural size, CSS Contain 2 §3.1; WPT contain-size-041)
        if (box.kind == NNBox.Kind.CONTAINER || box.kind == NNBox.Kind.TEXT || box.kind == NNBox.Kind.GRID || box.kind == NNBox.Kind.IMAGE)
            box.sizeContainment = containment and (NNContainment.SIZE or NNContainment.INLINE_SIZE)
        // an inline svg under size containment: sized as if it had no natural size, `contain-intrinsic-size` standing in
        // (WPT nested-flexbox-image-percentage-max-height-computes-as-none: 60 × 60, not its 300-wide default)
        else if (box.kind == NNBox.Kind.HOSTED && box.owner?.tag == "svg") box.sizeContainment = containment and NNContainment.SIZE
        if (containsFixed) fixedContainers++
        // the containing block of absolute descendants (NNStacking.isContainingBlock): they are not in the initial one
        val blockContainer = containsFixed || s[NNProp.position].keyword != "static"
        if (blockContainer) { blockContainers++; blockContainerBoxes.add(box) }
        // a Yoga root (a table cell, a grid item, an atomic inline, a float): its absolute descendants whose containing
        // block is outside it are laid out against that block (NNBox.foreignBlock), not the root Yoga gives them
        val cut = s.display == "table-cell" || place.gridItem || place.atomic || place.floating
        if (cut) cellMarks.add(Pair(blockContainerBoxes.size, box))
        try { syncContent(el, box, s, definiteWidth) } finally {
            if (containsFixed) fixedContainers--
            if (blockContainer) { blockContainers--; blockContainerBoxes.removeAt(blockContainerBoxes.size - 1) }
            if (cut) cellMarks.removeAt(cellMarks.size - 1)
        }
        if (NNIntrinsic.hasSizingKeyword(ys)) NNIntrinsic.applySizingKeywords(box, ys) // its content is synced now
        NNIntrinsic.applyRatioMinWidth(box, ys, place) // (an aspect-ratio box's automatic minimum width, its content synced)
        syncMarker(el, box, s)
        box.needsSync = false
        box.syncedDefiniteWidth = definiteWidth
        // A clean child still participates in parent placement, min-content
        // sizing and Yoga. Only retain branches without per-pass collectors.
        box.keepsSyncing = fixedVisits != fixedBefore || mixed || ratio || place.stretchedHeight ||
            box.sizeContainment != 0 || box.ownRoot || box.isAnonymous || box.floatSide != null ||
            box.marker != null || box.atomicsHeightFromLayout || place.inlineAlign != null ||
            place.percentHeightAuto || place.percentBasisAuto || place.gridItem || place.floating ||
            s[NNProp.position].keyword != "static" || s.listItem || s.lineClamp > 0 ||
            hasPercentHeight(box) || NNYoga.intrinsicHeightLimit(ys, place) ||
            s[NNProp.width] is NNStyleValue.Percent || s[NNProp.width] is NNStyleValue.Lst ||
            s[NNProp.maxWidth] is NNStyleValue.Percent || clampedCollapses.lastOrNull() === box ||
            ys !== s || el.pseudoBefore != null || el.pseudoAfter != null ||
            when (box.kind) {
                NNBox.Kind.TEXT -> box.items.isNotEmpty()
                NNBox.Kind.CONTAINER -> (s.display != "block" && s.display != "flex") ||
                    el.tag == "fieldset" || el.tag == "details" || box.items.any { it.keepsSyncing }
                NNBox.Kind.HOSTED -> box.svgSignature?.local != true
                else -> true
            }
        // Keep independent block subtrees, including self-contained SVGs
        // inside text. Other Yoga roots and lists of work collected during
        // sync (mixed lengths, inline alignment, etc.) must be revisited.
        box.retainedFlow = !mixed && !ratio && box.sizeContainment == 0 && !place.stretchedHeight &&
            !box.isAnonymous && !box.ownRoot && box.floatSide == null && box.marker == null &&
            !box.atomicsHeightFromLayout && place.inlineAlign == null && !place.percentHeightAuto &&
            s[NNProp.position].keyword == "static" && !s.listItem && !hasPercentHeight(box) &&
            when (box.kind) {
                NNBox.Kind.TEXT -> s.display == "block" && box.items.all { it.retainedFlow }
                NNBox.Kind.CONTAINER -> s.display == "block" && el.tag != "fieldset" && el.tag != "details" &&
                    box.items.all { it.retainedFlow } && clampedCollapses.lastOrNull() !== box
                NNBox.Kind.HOSTED -> place.atomic && box.svgSignature?.local == true
                else -> false
            }
    }

    private var svgRefsActive = false

    /** The url() references of an HTML box's style: mounted again when they or what they name change. */
    private fun syncSVGRefs(el: NNElement, box: NNBox, s: NNComputedStyle) {
        if (NNInlineStyle.isSVG(el.tag)) return
        val key = dev.nextnative.render.NNSVGRefKey.of(s, svgFilesLoaded) { svgElement(it) }
        if (key != null) svgRefsActive = true
        if (key == box.svgRefs) return
        box.svgRefs = key
        box.mark(NNBox.MOUNT_PAINT)
    }

    /** Whether an animation or transition of opacity, a transform… keeps the box a stacking context (NNBox.animatesStacking),
     *  and when the last of them ends: its style applied again then, its own and its parent's stacking with it. */
    private fun animatedStacking(box: NNBox, s: NNComputedStyle) {
        val now = System.nanoTime()
        val until = listOfNotNull(NNAnimations.stackingUntil(s, styles, box.stackingClock, now, box.owner?.holdsAnimationEnd == true),
            // (from its starting style when it is first rendered: the before-change style its transitions take, `animate`)
            NNAnimations.transitionStackingUntil(box.transitions, box.owner?.startingStyle ?: box.mountedStyle, s, now)).maxOrNull()
        box.stackingUntil = until
        box.animatesStacking = until != null
        if (until == null || until == Long.MAX_VALUE) return
        scheduleAfter((until - now) / 1_000_000 + 2, Runnable {
            val end = box.stackingUntil ?: return@Runnable
            if (end > System.nanoTime() || box.isReleased || box.releasing) return@Runnable // (a synchronous scheduler: tests)
            box.placement = null // applied by the next sync
            box.owner?.let(::markNeedsSync)
            setNeedsFlush()
        })
    }

    /** A block of nothing but collapsible white space (`<p>\n</p>`) has no line box: its margins collapse through it
     *  as an empty block's (CSS 2.1 §8.3.1, §9.4.2; WPT counter-scoping-003). NNDocument.swift */
    private fun collapseThroughBlank(el: NNElement, box: NNBox, s: NNComputedStyle) {
        if (box.text != null || box.items.isNotEmpty()) return
        val c = NNIntrinsic.collapsing(box, el, s)
        NNIntrinsic.collapseMargins(emptyList(), box, c[0], c[1], c[2])
    }

    // Paint-only color changes need the same first formatted line as a full
    // sync, including ::first-letter and ::first-line supplied by ancestors.
    private fun syncText(el: NNElement, box: NNBox, s: NNComputedStyle) {
        box.restoreText()
        if (box.textDirty) {
            val content = NNInlineContent(s, fonts, ::isAtomicInline, element = el)
            content.editedLeaf = box.editedLeaf
            setInlineMarkers(content)
            setFirstLetter(content, el)
            content.firstLine = firstLineStyle(el)
            content.keepsMarkerLine = true
            addMarker(el, s, content)
            for (node in layoutChildren(el)) content.append(node)
            imageFallback(el)?.first?.takeIf { it.isNotEmpty() }?.let { content.appendText(it, s) } // a broken <img>'s
            box.text = content.finish()
            box.recordOffset(content.editOffset)
            box.text?.document = this // (url() filters on inline boxes)
            box.textDirty = false
            dropStale(content)
            syncAtomics(box, content.atomicElements, content.atomicAlphas)
        } else {
            syncAtomics(box, box.items.mapNotNull { it.owner })
        }
        collapseThroughBlank(el, box, s)
    }

    private fun syncContent(el: NNElement, box: NNBox, s: NNComputedStyle, definiteWidth: Boolean) {
        when (box.kind) {
            NNBox.Kind.IMAGE -> syncImage(el, box, s)
            NNBox.Kind.HOSTED -> NNInlineSVG.sync(this, el, box, s)
            NNBox.Kind.TEXT -> syncText(el, box, s)
            NNBox.Kind.CONTAINER -> syncItems(el, box, s, definiteWidth)
            NNBox.Kind.GRID -> {
                val styleChanged = box.gridStyle != s && !idlePlayStateChange(box.gridStyle, s)
                box.gridStyle = s
                val prevItems = ArrayList(box.items)
                syncItems(el, box, s, true)
                val itemsChanged = prevItems.size != box.items.size || prevItems.indices.any { prevItems[it] !== box.items[it] }
                val dirty = styleChanged || itemsChanged || restyled.containsKey(el) ||
                    box.items.any { item -> NNYogaNative.isDirty(item.yoga) || (item.kind == NNBox.Kind.GRID && item.gridLayoutDirty) || item.owner?.let { restyled.containsKey(it) } == true }
                gridBoxes.add(box)
                if (dirty) {
                    NNYogaNative.markDirty(box.yoga)
                    box.gridLayoutDirty = true
                }
            }
            NNBox.Kind.VIRTUAL -> el.virtual?.let { list ->
                list.syncRows()
                collectingLists.add(list)
            }
            NNBox.Kind.CONTROL -> el.control?.let { c ->
                c.syncOptions()
                val size = c.measure(s, fonts)
                val old = box.controlSize
                if (old == null || old[0] != size[0] || old[1] != size[1]) {
                    box.controlSize = size
                    NNYogaNative.markDirty(box.yoga)
                }
                if (restyled.containsKey(el)) box.mark(NNBox.MOUNT_CONTENT)
            }
            NNBox.Kind.TABLE -> syncTable(el, box, s, definiteWidth)
            NNBox.Kind.TABLE_PART -> syncTablePart(el, box)
            NNBox.Kind.WEB -> if (el.web?.sync(s) == true) box.mark(NNBox.MOUNT_CONTENT) // new props, style or theme for the page
            NNBox.Kind.NATIVE -> if (el.override?.sync() == true) box.mark(NNBox.MOUNT_CONTENT) // the view, or new props for it
        }
    }

    /** Yoga has no calc(): a `calc(% + px)` length resolves against the containing block (width, height; NaN: unknown,
     *  height -1: not definite), known before layout for a fixed box or the root (the viewport), else from the parent's
     *  last layout (its content box; the padding box for an absolutely positioned box), the port of
     *  NNYoga.containingBlock (iOS). A height-axis percentage needs a definite height, as in CSS. */
    /** Whether a box's containing block (its parent, the box not being absolutely positioned) is sized from its content
     *  (Placement.contentSizedBlock): a float, an atomic inline, an inline-level box alone on its line (`inline-block`,
     *  `inline-flex`, `inline-grid`) or a box of `width: fit-content | min-content | max-content`, its width not a length
     *  or percentage; or a box of auto width inside one, at any depth (`float > div > child`). An absolutely positioned
     *  ancestor ends the walk (its shrink-to-fit floor counts the content). iOS: NNYoga.contentSizedBlock. */
    private fun contentSizedBlock(s: NNComputedStyle, box: NNBox): Boolean {
        val position = s[NNProp.position].keyword
        if (position == "absolute" || position == "fixed") return false
        var parent = box.parentBox
        while (parent != null) {
            val ps = parent.owner?.style ?: return false
            val w = ps[NNProp.width]
            if (w is NNStyleValue.Num || w is NNStyleValue.Percent || w is NNStyleValue.Lst) return false
            val place = parent.placement
            if (NNYoga.intrinsicSize(w) || place?.floating == true || place?.atomic == true || ps.display.startsWith("inline-")) return true
            val pp = ps[NNProp.position].keyword
            if (pp == "absolute" || pp == "fixed") return false
            parent = parent.parentBox
        }
        return false
    }

    private fun containingBlock(s: NNComputedStyle, box: NNBox, place: NNYoga.Placement): DoubleArray {
        val position = s[NNProp.position].keyword
        if (position == "fixed" || place.isRoot) return if (env.width > 0) doubleArrayOf(env.width, env.height, 0.0, 0.0) else doubleArrayOf(Double.NaN, Double.NaN, 0.0, 0.0)
        val owner = box.parentBox
        val f = owner?.layoutFrame
        if (f == null || f[2] <= 0) return doubleArrayOf(Double.NaN, Double.NaN, 0.0, 0.0)
        val absolute = position == "absolute"
        // an absolutely positioned box: its containing block's padding box (CSS 2.1 §10.1: the nearest positioned,
        // transformed or contained ancestor's, else the root's), not its parent's (`absolute w-[calc(100%-1rem)]` under a
        // static wrapper of a `relative` card), and its static position in it (`stretch` with both insets auto: the
        // parent's content start, in block flow below the in-flow box before it); one whose containing block is an inline
        // of a line has its own root sized so (NNBox.inlineBlock)
        if (absolute && box.inlineBlock == null) {
            val r = owner.absoluteChildrenBlock()
            val stretch = listOf(NNProp.width, NNProp.height, NNProp.minWidth, NNProp.minHeight, NNProp.maxWidth, NNProp.maxHeight).any { NNYoga.isStretch(s[it]) }
            if (!stretch) return doubleArrayOf(r[2].toDouble(), r[3].toDouble(), 0.0, 0.0)
            var y = owner.insets[1]
            if (owner.kind == NNBox.Kind.CONTAINER && owner.owner?.style?.display?.endsWith("flex") != true) {
                val i = owner.items.indexOfFirst { it === box }
                val before = if (i > 0) owner.items.subList(0, i).lastOrNull { it.isInFlow } else null
                if (before != null && before.layoutFrame[2] >= 0f) y = before.flowBottom
            }
            return doubleArrayOf(r[2].toDouble(), r[3].toDouble(), (owner.insets[0] - r[0]).toDouble(), (y - r[1]).toDouble())
        }
        // a grid item: its grid area (CSS Grid §6.1)
        val area = box.gridArea
        if (!absolute && area != null && owner.kind == NNBox.Kind.GRID) return doubleArrayOf(area[0].toDouble(), area[1].toDouble(), 0.0, 0.0)
        val os = owner.style
        fun inset(i: Int, border: NNProp) = if (absolute) os?.get(border)?.number ?: 0.0 else owner.insets[i].toDouble()
        // (an absolutely positioned owner between a top and a bottom inset has a definite height: CSS 2.1 §10.6.4)
        val ownerPosition = os?.get(NNProp.position)?.keyword
        val insetOwner = (ownerPosition == "absolute" || ownerPosition == "fixed") && os?.get(NNProp.top) != AUTO && os?.get(NNProp.bottom) != AUTO
        val definiteHeight = absolute || insetOwner || os?.get(NNProp.height) is NNStyleValue.Num
        return doubleArrayOf(f[2] - inset(0, NNProp.borderLeftWidth) - inset(2, NNProp.borderRightWidth),
            if (definiteHeight) f[3] - inset(1, NNProp.borderTopWidth) - inset(3, NNProp.borderBottomWidth) else -1.0, 0.0, 0.0)
    }

    /** After a layout: boxes whose `calc(% + px)` lengths were resolved against a containing block that has another size
     *  now (or was not laid out yet) get their Yoga style again; true when the document lays out once more. */
    /** Flex items with a percentage width synced in this flush, their container and the automatic minimum they got
     *  (NNIntrinsic.autoMinWidth: the smaller of that width and their content's min-content). */
    private val percentMinimums = ArrayList<Triple<NNBox, NNBox, Float>>()

    /** After a layout: the percentage-width flex items' automatic minimums against their containers' widths now; true
     *  when one changed and the document lays out once more. */
    private fun resolvePercentMinimums(): Boolean {
        var changed = false
        for ((item, container, was) in percentMinimums) {
            if (item.isReleased || item.releasing) continue
            val minimum = NNIntrinsic.autoMinWidth(item, lastContentWidth(container))
            if (kotlin.math.abs(minimum - was) <= 0.01f) continue
            NNYogaNative.set(item.yoga, 1, 0, minimum)
            changed = true
        }
        percentMinimums.clear()
        return changed
    }

    /** Block containers whose `-webkit-line-clamp` reaches into block children, checked after every layout while they
     *  have one (resolveLineClamps). */
    private val lineClampBoxes = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())

    /** After a layout: a line-clamp over a container's block children (CSS Overflow 4 §4.2, `-webkit-line-clamp`): the
     *  lines of its block formatting context count in document order, through in-flow block children that do not
     *  establish one of their own (the lines of one that does are skipped, as Blink's); the block holding the last line
     *  is clamped there, with an ellipsis when content follows, and the in-flow boxes after it are discarded (not
     *  rendered: Yoga's display none, `continue: discard`), so the container ends with that line. A container whose
     *  clamp meets its own text only is clamped by the text (NNInlineContent). True when the document lays out again.
     *  The port of iOS's NNDocument.resolveLineClamps. */
    private fun resolveLineClamps(): Boolean {
        if (lineClampBoxes.isEmpty()) return false
        var changed = false
        val boxes = lineClampBoxes.iterator()
        while (boxes.hasNext()) {
            val box = boxes.next()
            if (box.isReleased || box.releasing || box.owner == null) { boxes.remove(); continue }
            val n = box.owner?.style?.lineClamp ?: 0
            val walk = ClampWalk(if (n > 0 && box.items.any { !it.isAnonymous }) n else -1)
            if (walk.left < 0) boxes.remove() // no longer one: every text its own clamp again, nothing discarded
            clampLines(box, walk)
            walk.last?.let { last -> if (last.text?.clamp(walk.lastLines, walk.discarded) == true) { walk.changed = true; reclamped(last) } }
            changed = changed || walk.changed
        }
        return changed
    }

    /** resolveLineClamps' walk: the lines left (-1: no clamp), the box whose text holds the last line, whether a box
     *  after it was discarded, whether anything changed. */
    private class ClampWalk(var left: Int) {
        var last: NNBox? = null
        var lastLines = 0
        var discarded = false
        var changed = false
        var shown = false
    }

    private fun clampLines(box: NNBox, w: ClampWalk) {
        for (item in box.items) {
            if (item.isOutOfFlow || item.floatSide != null || item === box.floatSpacer) continue
            val discard = w.left == 0
            if (discard) {
                w.discarded = true
                NNYogaNative.set(item.yoga, NNYogaNative.SET_DISPLAY, 0, 1f)
                // (hidden too at its mount, NNBoxView.applyPaint: a text overflowing its 0 × 0 box would still draw)
                if (!item.clampDiscarded || NNYogaNative.isDirty(item.yoga)) { item.clampDiscarded = true; item.mark(NNBox.MOUNT_PAINT); w.changed = true }
                continue
            }
            if (item.clampDiscarded) { // laid out at 0 × 0 so far: counted after the next layout
                NNYogaNative.set(item.yoga, NNYogaNative.SET_DISPLAY, 0, 0f)
                item.clampDiscarded = false
                item.mark(NNBox.MOUNT_PAINT)
                w.changed = true; w.shown = true
            }
            if (w.shown || NNFloats.isRoot(item)) continue
            val text = item.text
            if (item.kind == NNBox.Kind.TEXT && text != null) {
                var clamp = item.owner?.style?.lineClamp ?: 0 // (no clamp walking: its own)
                if (w.left > 0) {
                    val count = text.linesAt(item.layoutFrame[2] - item.insets[0] - item.insets[2])
                    if (count >= w.left) { w.last = item; w.lastLines = w.left; w.left = 0; continue }
                    w.left -= count; clamp = 0
                }
                if (text.clamp(clamp, false)) { w.changed = true; reclamped(item) }
            } else if (item.kind == NNBox.Kind.CONTAINER) {
                clampLines(item, w)
            }
        }
    }

    private fun reclamped(text: NNBox) {
        text.mark(NNBox.MOUNT_PAINT)
        NNYogaNative.markDirty(text.yoga)
    }

    /** Table boxes, checked after every layout (resolveTableHeights). */
    internal val tableBoxes = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())
    /** Grid boxes, checked before every layout so dirty items propagate to their enclosing grids. */
    internal val gridBoxes = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())

    /** Tables' cells/captions and grids' items are Yoga trees of their own: a box in one changed after a layout
     *  (resolveRatioMinimums, resolveMixedLengths, layoutAnimations…) leaves that item's Yoga root dirty but not the
     *  enclosing table/grid leaf. Before a layout, propagate dirty up to fixed point across nested tables and grids. */
    private fun dirtyContainersOfDirtyParts() {
        var changed = true
        while (changed) {
            changed = false
            for (box in tableBoxes) {
                val table = box.table ?: continue
                if (box.isReleased || box.releasing || NNYogaNative.isDirty(box.yoga)) continue
                val dirty = table.captions.any { NNYogaNative.isDirty(it.first.yoga) }
                    || table.sections.any { s -> s.rows.any { r -> r.tablePart.cells.any { NNYogaNative.isDirty(it.box.yoga) } } }
                if (dirty) { NNYogaNative.markDirty(box.yoga); changed = true }
            }
            for (box in gridBoxes) {
                if (box.kind != NNBox.Kind.GRID || box.isReleased || box.releasing || NNYogaNative.isDirty(box.yoga)) continue
                val dirty = box.items.any { NNYogaNative.isDirty(it.yoga) || (it.kind == NNBox.Kind.GRID && it.gridLayoutDirty) }
                if (dirty) { NNYogaNative.markDirty(box.yoga); box.gridLayoutDirty = true; changed = true }
            }
        }
    }

    /** After a layout: a table box is never shorter than its rows (CSS 2.1 §17.5.3, Tables 3 §3.10): one laid out
     *  shorter (`height: 50px`, or stretched in a 50 px flex row; WPT table-as-item-large-intrinsic-size) gets the grid's
     *  height as its minimum, with its own min-height, kept until its next sync (the style's again: `sync`) or until the grid's height changes. True
     *  when one changed and the document lays out once more. The port of iOS's NNDocument.resolveTableHeights. */
    private fun resolveTableHeights(): Boolean {
        var changed = false
        val it = tableBoxes.iterator()
        while (it.hasNext()) {
            val box = it.next()
            val table = box.table
            if (box.isReleased || box.releasing || box.owner == null || table == null) { it.remove(); continue }
            val s = box.owner?.style ?: continue
            if (s.display != "table" && s.display != "inline-table") continue
            val height = box.layoutFrame[3]
            if (!(height >= 0f) || !height.isFinite()) continue // not laid out
            val edges = box.insets[1] + box.insets[3]
            val need = table.naturalHeight + edges
            if (if (table.appliedMinHeight == 0f) height + 0.5f >= need else kotlin.math.abs(need - table.appliedMinHeight) <= 0.5f) continue
            val own = (s[NNProp.minHeight].number ?: 0.0).toFloat() // in its box-sizing box, as Yoga's minimum
            val contentBox = s[NNProp.boxSizing].keyword == "content-box"
            NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, maxOf(own, need - if (contentBox) edges else 0f))
            table.appliedMinHeight = need
            changed = true
        }
        return changed
    }

    /** Tables with a percentage min-width (applyTableMinWidth), kept while they have one. */
    private val percentMinTables = ArrayList<NNBox>()

    /** A table's percentage min-width (CSS 2.1 §10.4; Tables 3 §3.9.1): the larger of the percentage of its containing
     *  block (from the parent's last layout: containingBlock) and its columns' minimum with its edges, which Yoga's
     *  percentage alone would drop (`min-w-full` in a narrow flex row: the table no narrower than its columns). Checked
     *  again after each layout (resolveTableMinimums); true when the Yoga minimum changed. The port of iOS's
     *  NNDocument.applyTableMinWidth. */
    internal fun applyTableMinWidth(box: NNBox, force: Boolean = false): Boolean {
        val table = box.table ?: return false
        val p = table.minWidthPercent ?: return false
        val place = box.placement ?: return false
        val s = box.owner?.style ?: return false
        if (s.display != "table" && s.display != "inline-table") return false
        if (force && percentMinTables.none { it === box }) percentMinTables.add(box)
        val block = containingBlock(s, box, place)[0]
        val minimum = maxOf(table.minContentWidth + table.edges, if (block.isNaN()) 0f else (block * p / 100).toFloat())
        if (!force && kotlin.math.abs(minimum - table.appliedMinWidth) <= 0.01f) return false
        table.appliedMinWidth = minimum
        NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_WIDTH, 0, minimum)
        return true
    }

    /** After a layout: the percentage min-widths of tables against their containing blocks' widths now; true when one
     *  changed and the document lays out once more. */
    private fun resolveTableMinimums(): Boolean {
        if (percentMinTables.isEmpty()) return false
        percentMinTables.removeAll { it.isReleased || it.releasing || it.table?.minWidthPercent == null }
        var changed = false
        for (box in percentMinTables) if (applyTableMinWidth(box)) changed = true
        return changed
    }

    /** Boxes synced in this flush whose aspect-ratio gives a minimum height (NNYoga.ratioMinimum), and the min-height
     *  each has on its node (NaN: none). */
    private val ratioMinimums = ArrayList<NNBox>()
    /** Flex items stretched to a definite height whose aspect-ratio gives their width (Placement.stretchedHeight): checked
     *  after every layout, as their container's height changes without them syncing. */
    /** Content-sized flex rows with flexible items of a declared basis (NNFlexShares.kt), checked after every layout. */
    internal val flexShareRows = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())
    private val stretchedRatios = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())
    private val ratioMinimumSet = java.util.WeakHashMap<NNBox, Float>()
    /** Of those, the boxes whose ratio height is their height (an item of a percentage height). */
    private val ratioFixed = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())

    /** After a layout: aspect-ratio boxes' minimum heights from their laid-out widths (a width that is not a px length:
     *  auto, a percentage, insets); true when one changed and the document lays out once more. A box with an item of a
     *  percentage height keeps the ratio's height as its height: that height is definite, the percentage resolves
     *  against it (WPT percentage-resolution-004). A flex item stretched to a definite height gets the ratio's width from
     *  it: its width and flex basis with an auto width and basis, and its automatic minimum (Flexbox §4.5: its min-content
     *  width through the ratio; Chrome: two `aspect-square` items in a 30 px wide, 40 px tall row stay 40 × 40). */
    private fun resolveRatioMinimums(): Boolean {
        var changed = false
        val stale = stretchedRatios.iterator()
        while (stale.hasNext()) {
            val box = stale.next()
            val place = box.placement
            if (box.isReleased || box.releasing || box.owner == null || place == null || !place.stretchedHeight) { stale.remove(); continue }
            val s = box.animatedStyle ?: box.owner?.style ?: continue
            var height = box.layoutFrame[3] // in its box-sizing box, as the width it gives
            if (!(height >= 0f) || !height.isFinite()) continue // not laid out
            if (s[NNProp.boxSizing].keyword == "content-box") height -= box.insets[1] + box.insets[3]
            val width = (s[NNProp.aspectRatio].number ?: 1.0).toFloat() * maxOf(height, 0f)
            if (!box.ratioWidth.isNaN() && kotlin.math.abs(width - box.ratioWidth) <= 0.01f) continue
            box.ratioWidth = width
            if (s[NNProp.width] == AUTO && s[NNProp.flexBasis] == AUTO) NNYogaNative.set(box.yoga, 3, 0, width)
            // (a px width is its specified size suggestion: the ratio is unused, `flex h-[120px] > w-20 aspect-video` stays
            // 80 wide, as in Chrome; it took 213 from the stretched height)
            if (autoMinimumWidth(s, place) && s[NNProp.width] == AUTO) {
                NNYogaNative.set(box.yoga, 1, 0, maxOf(width, if (box.ratioContentMinimum.isNaN()) 0f else box.ratioContentMinimum))
            }
            changed = true
        }
        return resolveRatioHeights(0) || changed
    }

    // Sheets have separate Yoga roots. Consume only boxes synced in this root,
    // leaving the page's pending ratios for its own layout.
    internal val ratioCount get() = ratioMinimums.size
    internal fun resolveRatioHeights(from: Int): Boolean {
        var changed = false
        for (index in from until ratioMinimums.size) {
            val box = ratioMinimums[index]
            if (box.isReleased || box.releasing) continue
            val s = box.animatedStyle ?: box.owner?.style ?: continue
            val w = box.layoutFrame[2]
            if (!(w >= 0f) || !w.isFinite()) continue // not laid out
            val contentBox = s[NNProp.boxSizing].keyword == "content-box"
            val minimum = NNYoga.ratioHeight(s, maxOf(0f, if (contentBox) w - laidOutHorizontalEdges(box) else w))
            // (an in-flow one: an absolute child's percentage resolves against the box, CSS 2.1 §10.5)
            val percentChild = box.items.any { kid ->
                val k = if (kid.isAnonymous) null else kid.owner?.style
                k != null && k[NNProp.position].keyword != "absolute" && k[NNProp.position].keyword != "fixed" && k[NNProp.height] is NNStyleValue.Percent
            }
            val fixed = s.isScrollContainer || percentChild
            // (not a column flex item: Chrome 157 keeps it at the ratio's height, its content overflowing)
            if (fixed && !s.isScrollContainer && box.placement?.inFlexColumn != true) ratioContents.add(box) else dropRatioContent(box, contentBox)
            val was = ratioMinimumSet[box] ?: Float.NaN
            if (!was.isNaN() && kotlin.math.abs(minimum - was) <= 0.01f && fixed == (box in ratioFixed)) continue
            NNYogaNative.set(box.yoga, 7, 0, minimum)
            // a box as tall as its content over the ratio's height keeps that height (resolveRatioContents)
            NNYogaNative.set(box.yoga, 4, 0, if (fixed) minimum + (if (contentBox) 0f else box.ratioExtra) else Float.NaN)
            ratioMinimumSet[box] = minimum
            if (fixed) ratioFixed.add(box) else ratioFixed.remove(box)
            changed = true
        }
        if (from == 0) ratioMinimums.clear() else if (from < ratioCount) ratioMinimums.subList(from, ratioCount).clear()
        return changed
    }

    /** Aspect-ratio boxes laid out at their ratio's height for their in-flow percentage children (resolveRatioMinimums'
     *  `fixed`, not scroll containers): checked after every layout, as their content changes without them syncing. */
    private val ratioContents = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())
    private val ratioLayout = FloatArray(16)
    /** A box's laid-out horizontal padding + border: percentage ones too (`padding: 5%` under `aspect-ratio`, the content
     *  box's width; NNIntrinsic.horizontalEdges reads px only). iOS: NNYoga.horizontalEdges. */
    private fun laidOutHorizontalEdges(box: NNBox): Float {
        val l = FloatArray(16); NNYogaNative.layout(box.yoga, l)
        return l[8] + l[10] + l[12] + l[14]
    }

    /** After a layout: an aspect-ratio box laid out at its ratio's height for its in-flow percentage children is as tall
     *  as its content (CSS Sizing 4 §5.2's automatic minimum, Chrome 157: a 200 px `aspect-square` box over an `h-full`
     *  inline-block is 200 × 207, the strut below it; over `[h-full, 40 px]` 240) while those percentages still resolve
     *  against the ratio's height. The difference goes to its node's bottom padding and height (`ratioExtra`): its
     *  content box keeps the ratio's height, its border box (background, border, the next box's position, an absolute
     *  child's percentage) is the content's. True when one changed and the document lays out once more. iOS's twin. */
    private fun resolveRatioContents(): Boolean {
        if (ratioContents.isEmpty()) return false
        var changed = false
        val each = ratioContents.iterator()
        while (each.hasNext()) {
            val box = each.next()
            if (box.isReleased || box.releasing || box.owner == null) { each.remove(); continue }
            val s = box.animatedStyle ?: box.owner?.style ?: continue
            if (box.layoutFrame[2] < 0f || box !in ratioFixed) continue
            // an inline-block alone on its line aligned while its percentage height was still `auto` (another flush) keeps
            // that line box's margins: aligned again at its height now, measured after the next layout
            var realigned = false
            for (item in box.items) if (item.lineStrut != null && NNIntrinsic.align(item)) realigned = true
            if (realigned) { changed = true; continue }
            val l = ratioLayout
            val extra = box.ratioExtra
            val contentBox = s[NNProp.boxSizing].keyword == "content-box"
            // its width changed without it syncing (its container resized): the ratio's height at the width it has now and
            // its own percentage padding against its containing block's (its parent's content width), the pins again
            val pct = s[NNProp.paddingBottom] as? NNStyleValue.Percent
            val inner = box.parentBox?.takeIf { pct != null }?.let { p -> NNYogaNative.layout(p.yoga, l); l[2] - l[8] - l[10] - l[12] - l[14] }
            NNYogaNative.layout(box.yoga, l) // left, top, width, height, margin ×4, padding ×4, border ×4 (l, t, r, b)
            val height = l[3]
            val paddingBottom = if (pct != null && inner != null) (pct.value / 100).toFloat() * maxOf(inner, 0f) else l[11] - extra
            val borderBottom = l[15]
            val minimum = NNYoga.ratioHeight(s, maxOf(0f, if (contentBox) l[2] - l[8] - l[10] - l[12] - l[14] else l[2])) // (laid out: percentage edges too)
            if (kotlin.math.abs((ratioMinimumSet[box] ?: Float.NaN) - minimum) > 0.01f || kotlin.math.abs(l[11] - (paddingBottom + extra)) > 0.01f) {
                NNYogaNative.set(box.yoga, 7, 0, minimum)
                NNYogaNative.set(box.yoga, NNYogaNative.SET_HEIGHT, 0, minimum + (if (contentBox) 0f else extra))
                NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_BOTTOM, paddingBottom + extra)
                ratioMinimumSet[box] = minimum
                changed = true
                continue
            }
            var bottom: Float
            if (box.kind == NNBox.Kind.TEXT) { // its lines (its atomic inlines at their percentages of the ratio's height)
                val top = l[9] + l[13]
                val m = box.measureContent(maxOf(0f, l[2] - l[8] - l[10] - l[12] - l[14]), true, -1f)
                bottom = top + java.lang.Float.intBitsToFloat(m.toInt())
            } else {
                bottom = 0f
                for (item in box.items) {
                    if (item.isOutOfFlow || item.layoutFrame[2] < 0f) continue
                    NNYogaNative.layout(item.yoga, l)
                    bottom = maxOf(bottom, l[1] + l[3] + l[7])
                }
            }
            bottom += paddingBottom + borderBottom
            val want = maxOf(0f, bottom - (height - extra))
            if (kotlin.math.abs(want - extra) <= 0.01f) continue
            box.ratioExtra = want
            NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_BOTTOM, paddingBottom + want)
            if (!contentBox) NNYogaNative.set(box.yoga, NNYogaNative.SET_HEIGHT, 0, (ratioMinimumSet[box] ?: (height - extra)) + want)
            changed = true
        }
        return changed
    }

    /** A box that no longer takes its content's height over its ratio's (resolveRatioContents): its node's own again. */
    private fun dropRatioContent(box: NNBox, contentBox: Boolean) {
        if (!ratioContents.remove(box) || box.ratioExtra == 0f) return
        NNYogaNative.layout(box.yoga, ratioLayout)
        NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_BOTTOM, ratioLayout[11] - box.ratioExtra)
        if (!contentBox && box in ratioFixed) NNYogaNative.set(box.yoga, NNYogaNative.SET_HEIGHT, 0, ratioMinimumSet[box] ?: Float.NaN)
        box.ratioExtra = 0f
    }

    /** Boxes with intrinsic height limits or an automatic minimum under a definite percentage basis
     *  (NNYoga.intrinsicHeightLimit): measured after every layout, as their content changes without them syncing. */
    private val intrinsicHeights = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())

    /** After a layout: each such box's intrinsic min- or max-height as its content height at its laid-out width
     *  (NNContentHeight; in its box-sizing box), set on its node. 1 when one was measured: the measure lays the box out
     *  as a root, so the document lays out again, and the box that lays out its Yoga root (a grid item's grid…) measures
     *  it again (NNFloats.Pass.dirtyHost); 2 when a limit also took another value, so the measure repeats after that
     *  layout (an outer box's content holds an inner one's limit; the measure ignores the box's own); 0: none. WPT
     *  block-size-with-min-or-max-content-5: a grid of one 100 px row, `height: 200px; max-height: max-content`, is 100
     *  tall. Swift: NNDocument.resolveIntrinsicHeights. */
    private fun resolveIntrinsicHeights(): Int {
        var measured = false; var changed = false
        val each = intrinsicHeights.iterator()
        while (each.hasNext()) {
            val box = each.next()
            val place = box.placement
            val s = box.animatedStyle ?: box.owner?.style
            if (box.isReleased || box.releasing || box.owner == null || place == null || s == null || !NNYoga.intrinsicHeightLimit(s, place)) { each.remove(); continue }
            val width = box.layoutFrame[2]
            if (!(width >= 0f) || !width.isFinite()) continue // not laid out
            var height = NNGridCpp.pass { NNYogaNative.contentHeight(box.yoga, width) }
            if (s[NNProp.boxSizing].keyword == "content-box") height -= box.insets[1] + box.insets[3]
            val limit = maxOf(height, 0f)
            fun same(which: Int, value: Float) = kotlin.math.abs(NNYogaNative.styleWidth(box.yoga, which) - value) <= 0.01f
            if (place.percentBasisMinimum || NNYoga.intrinsicSize(s[NNProp.minHeight])) {
                var minimum = limit
                if (place.percentBasisMinimum) {
                    // Flexbox §4.5 caps the content minimum by the specified size and definite maximum.
                    val inner = box.parentBox?.let { maxOf(0f, it.layoutFrame[3] - it.insets[1] - it.insets[3]).toDouble() } ?: 0.0
                    NNEnvLength.resolve(s[NNProp.height], inner)?.let { minimum = minOf(minimum, it.toFloat()) }
                    NNEnvLength.resolve(s[NNProp.maxHeight], inner)?.let { minimum = minOf(minimum, it.toFloat()) }
                }
                minimum = maxOf(0f, minimum)
                changed = changed || !same(3, minimum)
                NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, minimum)
            }
            if (NNYoga.intrinsicSize(s[NNProp.maxHeight])) { changed = changed || !same(4, limit); NNYogaNative.set(box.yoga, NNYogaNative.SET_MAX_HEIGHT, 0, limit) }
            floats.dirtyHost(box)
            measured = true
        }
        return if (changed) 2 else if (measured) 1 else 0
    }

    /** A row flex item's `min-width: auto` is an automatic minimum (Flexbox §4.5) set on its node, whatever its basis and
     *  flex factors (the vendored Yoga grows an item from its flex base size, not from the basis the minimum clamped up,
     *  as CSS §9.7 does: `flex-1` items keep equal shares; wpt-flexgrid-6), with visible overflow and no size containment.
     *  The item loop sets its content's; a stretched aspect-ratio item's is at least its ratio's width
     *  (resolveRatioMinimums). */
    @Suppress("UNUSED_PARAMETER")
    internal fun autoMinimumWidth(s: NNComputedStyle, place: NNYoga.Placement): Boolean =
        s[NNProp.minWidth] == AUTO && !s.clips && s[NNProp.containerType].keyword == "normal"

    /**
     * An absolute box's shrink-to-fit width is at least its min-content (CSS 2.1 §10.3.7: min(max(min-content, available),
     * max-content)), in every parent and against the viewport (placeBlock's fixed branch): Yoga has no min-content, so it is the box's Yoga min-width (AbsoluteLayout lays the
     * box out in at least that), the larger of it and a px min-width, clamped by a px max-width (autoMinWidth). Null when
     * its width is not shrink-to-fit (a set width, left and right both set: no min-content, CSS 2.1 §10.3.7 rule 5), for
     * a replaced box (Yoga keeps its rule), or a percentage limit whose containing block is not laid out yet
     * (`blockWidth`: its width, NaN while unknown; NNYoga.percentWidthLimits).
     * When a preferred aspect ratio gives the width (a height, or top and bottom both set) it is not shrink-to-fit: its
     * only content floor is the automatic minimum (CSS Sizing 4 §5.1: `min-width: auto`, visible overflow), none for a
     * set min-width (abspos-017: `min-width: 0` keeps the ratio's 100 px over a 200 px child).
     */
    internal fun absoluteMinimumWidth(s: NNComputedStyle, box: NNBox, blockWidth: Double = Double.NaN): Float? {
        val known = blockWidth >= 0
        if (s[NNProp.width] != AUTO || !(box.kind == NNBox.Kind.CONTAINER || box.kind == NNBox.Kind.TEXT)) return null
        if (s[NNProp.left] != AUTO && s[NNProp.right] != AUTO) return null
        if ((s[NNProp.aspectRatio].number ?: 0.0) > 0 && (s[NNProp.height] != AUTO || (s[NNProp.top] != AUTO && s[NNProp.bottom] != AUTO)) &&
            (s[NNProp.minWidth] != AUTO || s.clips)) return null
        val mw = s[NNProp.maxWidth]
        if (mw is NNStyleValue.Percent && !known || mw is NNStyleValue.Lst && mw.items.any { it is NNStyleValue.Percent }) return null
        val specified = when (val m = s[NNProp.minWidth]) {
            AUTO -> 0f
            is NNStyleValue.Num -> m.value.toFloat()
            is NNStyleValue.Percent -> if (known) (m.value / 100 * blockWidth).toFloat() else return null
            else -> return null
        }
        return maxOf(specified, NNIntrinsic.autoMinWidth(box, if (known) blockWidth.toFloat() else null))
    }

    /** A box's content width from its last layout (null before one). */
    private fun lastContentWidth(box: NNBox): Float? {
        val w = box.layoutFrame[2]
        if (!(w > 0f) || !w.isFinite()) return null
        return maxOf(0f, w - box.insets[0] - box.insets[2])
    }

    /** A layout animation's values on the box's Yoga node (its `calc(% + px)` lengths against its containing block). */
    internal fun applyLayoutStyle(box: NNBox, m: NNComputedStyle) {
        var place = box.placement ?: return
        if (NNYoga.hasMixedLengths(m)) {
            val block = containingBlock(m, box, place)
            place = place.copy(blockWidth = block[0], blockHeight = block[1], staticX = block[2], staticY = block[3])
        }
        NNYoga.apply(m, box.yoga, place)
    }

    private fun resolveMixedLengths(): Boolean {
        var changed = false
        for (box in mixedLengthBoxes) {
            val place = box.placement ?: continue
            val computed = box.owner?.style ?: continue
            if (box.isReleased || box.releasing) continue
            val s = box.tablePart.adjust(computed)
            val ys = box.owner?.let { layoutAnimations.layoutStyle(it, s) } ?: s
            val block = containingBlock(ys, box, place)
            val sized = contentSizedBlock(ys, box)
            val resized = sized != place.contentSizedBlock
            if (!resized && block[0].equals(place.blockWidth) && block[1].equals(place.blockHeight) && block[2] == place.staticX && block[3] == place.staticY) continue
            // (only an axis its lengths read: NNYoga.mixedAxis)
            if (!resized && !place.blockWidth.isNaN() && !block[0].isNaN() && !((!block[0].equals(place.blockWidth) || block[2] != place.staticX) && NNYoga.mixedAxis(ys, place, true) ||
                    (!block[1].equals(place.blockHeight) || block[3] != place.staticY) && NNYoga.mixedAxis(ys, place, false))) continue
            val p = place.copy(blockWidth = block[0], blockHeight = block[1], staticX = block[2], staticY = block[3], contentSizedBlock = sized)
            box.placement = p
            // (px vertical margins keep what the block flow's collapsing pass gave them: applying the style puts back the declared ones)
            val top = NNYogaNative.styleMargin(box.yoga, NNYogaNative.EDGE_TOP)
            val bottom = NNYogaNative.styleMargin(box.yoga, NNYogaNative.EDGE_BOTTOM)
            box.apply(s, p)
            if (ys !== s) NNYoga.apply(ys, box.yoga, p)
            // (an absolute box's shrink-to-fit floor again: applying the style put back its declared min-width)
            if (ys[NNProp.position].keyword == "absolute") absoluteMinimumWidth(ys, box, block[0])?.let { NNYogaNative.set(box.yoga, 1, 0, it) }
            if (ys[NNProp.marginTop] is NNStyleValue.Num) NNYogaNative.set(box.yoga, NNYogaNative.SET_MARGIN, NNYogaNative.EDGE_TOP, top)
            if (ys[NNProp.marginBottom] is NNStyleValue.Num) NNYogaNative.set(box.yoga, NNYogaNative.SET_MARGIN, NNYogaNative.EDGE_BOTTOM, bottom)
            changed = true
        }
        return changed // (the boxes stay listed until the next flush's sync: layoutPhase checks them again)
    }

    /** The URL an `<img>` shows (model/NNImageSource): its `srcset`'s candidate for the media environment, else `src`; in a
     *  `<picture>`, the first `<source>` before it whose `media` matches and whose `type` ImageDecoder decodes gives the
     *  candidates (HTML §4.8.4.3.4). Every flush syncs the images, so an environment or source change picks again.
     *  iOS's twin: NNDocument.imageURL. */
    internal fun imageURL(el: NNElement): String? = imageCandidate(el)?.first

    /** The same with the candidate's density (an island's `naturalWidth`: NNImageEvents). */
    internal fun imageCandidate(el: NNElement): Pair<String, Double>? {
        val m = dev.nextnative.model.NNMediaEnv(env.width, env.height, density.toDouble(), env.osDark, env.canHover, env.reduceMotion,
            env.contrastMore, env.reduceTransparency)
        val picture = el.parent
        if (picture == null || picture.tag != "picture") return dev.nextnative.model.NNImageSource.candidate(el.props, m)
        val sources = picture.children.takeWhile { it !== el }.filter { it.tag == "source" }.map { it.props }
        return dev.nextnative.model.NNImageSource.candidate(dev.nextnative.model.NNImageSource.pictureSource(sources, m, ::decodes) ?: el.props, m)
    }

    /** ImageDecoder's formats (a `<picture>`'s `<source type>`): WebP, AVIF (Android 12+), HEIF, PNG, JPEG, GIF…; SVG files
     *  are the runtime's own (NNSVG). */
    private fun decodes(mime: String): Boolean = mime == "image/svg+xml" || android.graphics.ImageDecoder.isMimeTypeSupported(mime)

    private fun syncImage(el: NNElement, box: NNBox, s: NNComputedStyle) {
        el.media?.let { media -> // a video's picture is its poster (render/NNMedia)
            val poster = el.props["poster"]?.string?.takeIf { it.isNotEmpty() }?.let(resolveAsset)
            media.hasPoster = poster != null
            if (poster != box.imageSource) {
                box.imageSource = poster
                box.svg = null; box.vector = null
                media.posterSize = null
                box.mark(NNBox.MOUNT_CONTENT)
                if (poster != null) loadImage?.invoke(box, poster)
            }
            val before = box.naturalSize?.copyOf()
            media.sync(box, s[NNProp.objectFit]?.keyword, dev.nextnative.render.NNPaint.objectPosition(s))
            if (!box.naturalSize.contentEquals(before)) NNYogaNative.markDirty(box.yoga)
            box.mark(NNBox.MOUNT_CONTENT)
            return
        }
        val pick = imageCandidate(el)
        val source = pick?.first?.let(resolveAsset)
        if (el.id > 0) syncImageRequest(el, source, pick?.second ?: 1.0) // an island's: load / error (NNImageEvents)
        val density = (pick?.second ?: 1.0).toFloat().takeIf { it > 0f } ?: 1f
        if (source != box.imageSource) {
            box.imageSource = source
            box.svg = null
            box.vector = null
            box.rasterSize = null
            box.partialNatural = null
            box.imageDensity = density
            // the width/height attributes until the file's own size is known (layoutNatural); without them the file's
            // header, read off nn-core
            box.naturalSize = layoutNatural(el, box)
            NNYogaNative.markDirty(box.yoga)
            box.mark(NNBox.MOUNT_CONTENT)
            // (an `aspect-ratio: auto <ratio>` one too: its file's ratio replaces the given one, NNAutoRatio)
            if (source != null && (box.naturalSize == null || el.autoRatio || source.substringBefore('#').substringBefore('?').endsWith(".svg", true))) loadImage?.invoke(box, source)
        } else if (density != box.imageDensity || box.rasterSize == null && !layoutNatural(el, box).contentEquals(box.naturalSize)) {
            box.imageDensity = density // (another candidate density, or attributes changed before the file is read)
            box.naturalSize = layoutNatural(el, box)
            NNYogaNative.markDirty(box.yoga)
        }
    }

    /** The natural size layout uses (CSS 2.1 §10.3.2, HTML §15.4.3): the file's (`rasterSize`: a raster's pixels / its
     *  srcset candidate's density, an SVG's own size), else the `width` and `height` attributes when both are given (null
     *  without them). The attributes are `width` / `height` hints below every author rule (presentationDecls) and
     *  `aspect-ratio: auto w / h`, whose `auto` takes the file's ratio once known: an axis the hints and author CSS leave
     *  `auto` takes the file's size or ratio (`height: auto` the file's ratio at the width; `width: auto; height: auto` the
     *  file's size: Chrome 157). iOS: NNImageView.layoutSize. */
    private fun layoutNatural(el: NNElement, box: NNBox): FloatArray? {
        val r = box.rasterSize
        if (r != null && r[0] > 0f && r[1] > 0f) {
            val d = if (box.svg == null) box.imageDensity else 1f
            return if (d == 1f) r.copyOf() else floatArrayOf(r[0] / d, r[1] / d)
        }
        val w = number(el.props["width"]) ?: return null
        val h = number(el.props["height"]) ?: return null
        return floatArrayOf(w, h)
    }

    /** Reads a `url()` background image's header off nn-core (NNScreen: NNImages.header, then `backgroundLoaded`). */
    var loadBackground: ((String) -> Unit)? = null
    /** `url()` background images read (by source), the boxes waiting for one, and the ones that could not be read. nn-core. */
    private val backgrounds = HashMap<String, NNBackgroundSource>()
    private val backgroundWaiting = HashMap<String, ArrayList<NNBox>>()
    private val backgroundFailed = HashSet<String>()

    /** A box's `url()` background layer (NNBox.geometry): the image once its header is read, else null (reading it starts,
     *  and the box's geometry is emitted again when it arrives). Sources resolve like <img>'s `src`. nn-core. */
    internal fun backgroundImage(box: NNBox, url: String): NNBackgroundSource? {
        val source = if (url.startsWith("data:")) url else resolveAsset(url) ?: return null
        backgrounds[source]?.let { return it }
        if (backgroundFailed.contains(source)) return null
        val waiting = backgroundWaiting[source]
        if (waiting == null) {
            backgroundWaiting[source] = arrayListOf(box)
            loadBackground?.invoke(source)
        } else if (!waiting.contains(box)) waiting.add(box)
        return null
    }

    /** A background image's header (and SVG elements) arrived, or it could not be read (0 × 0). An SVG is styled here; its
     *  natural dimensions are what its root gives of a width, a height and a ratio (NNSVG.natural, CSS Images 3 §4.1). nn-core. */
    fun backgroundLoaded(source: String, width: Float, height: Float, svg: NNElement?) {
        val loaded = when {
            svg != null -> {
                NNBackgroundSource(source, NNSVG.natural(svg), NNSVGFile(svg, null, env, target = NNSVG.urlFragment(source)))
            }
            width > 0 && height > 0 -> NNBackgroundSource(source, dev.nextnative.render.NNNaturalSize(width, height), null)
            else -> null
        }
        if (loaded != null) backgrounds[source] = loaded else backgroundFailed.add(source)
        if (loaded != null) svgFilesLoaded++ // an SVG file, or a CSS mask layer's picture on SVG content (svgSource)
        for (img in contentImagesWaiting.remove(source) ?: emptyList()) { // content and marker images: sized now
            val p = img.parent ?: continue
            if (p.markerImage === img) { p.box?.textDirty = true; textOwner(p)?.textDirty = true; continue } // addMarker styles it again
            p.style?.let { styleGeneratedImage(img, it) }
            p.parent?.let { textOwner(it)?.textDirty = true }
            img.box?.inlineHost?.textChanged() // the pseudo-element's own line holds it: laid out again with its size (iOS)
        }
        for (b in backgroundWaiting.remove(source) ?: return) if (!b.isReleased && !b.releasing) {
            b.mark(NNBox.MOUNT_GEOMETRY)
            if (b.marker?.content?.image == true) b.textDirty = true // an outside image marker: its line's height (addMarker)
        }
        setNeedsFlush()
    }

    /** SVG files read for references from other documents (`<use href="sprites.svg#a">`): drawings that make such
     *  references put the count in their signatures (NNInlineSVG), so they are drawn again when one arrives. nn-core. */
    var svgFilesLoaded = 0
        private set

    /** Another SVG file (SVG 2 §5.6.3 external references), read like a `url()` background image: relative to the file
     *  that references it, else to the page; null until it is read. nn-core. */
    internal fun svgFile(url: String, from: NNSVGFile?): NNSVGFile? {
        val base = from?.source
        val source = when {
            url.startsWith("data:") -> url
            base != null -> try { java.net.URI(base).resolve(url).toString() } catch (_: Exception) { return null }
            else -> resolveAsset(url) ?: return null
        }
        backgrounds[source]?.let { b -> return b.svg?.also { it.source = source } }
        if (backgroundFailed.contains(source)) return null
        if (!backgroundWaiting.containsKey(source)) { backgroundWaiting[source] = ArrayList(); loadBackground?.invoke(source) }
        return null
    }

    /** A CSS image on SVG content (`mask-image: url(…)`, NNSVGBuilder.layerMask), read like a `url()` background image:
     *  relative to the file that references it, else to the page; null until it is read (svgFilesLoaded). nn-core. */
    internal fun svgSource(url: String, from: NNSVGFile?): dev.nextnative.render.NNBackgroundSource? {
        val base = from?.source
        val source = when {
            url.startsWith("data:") -> url
            base != null -> try { java.net.URI(base).resolve(url).toString() } catch (_: Exception) { return null }
            else -> resolveAsset(url) ?: return null
        }
        backgrounds[source]?.let { return it }
        if (backgroundFailed.contains(source)) return null
        if (!backgroundWaiting.containsKey(source)) { backgroundWaiting[source] = ArrayList(); loadBackground?.invoke(source) }
        return null
    }

    /** Pictures read for feImage (software bitmaps: the filter engine reads their pixels), by source. nn-core. */
    private val svgImages = HashMap<String, android.graphics.Bitmap?>()
    /** Reads pictures for svgImage off nn-core (NNScreen: NNImages.software, then `svgImageLoaded`). */
    var loadSVGImage: ((String) -> Unit)? = null

    /** A picture for feImage at `url` (relative to the file that references it, else to the page): null until it is
     *  read (then the drawings that reference other files are drawn again: svgFilesLoaded). nn-core. */
    internal fun svgImage(url: String, from: NNSVGFile?): android.graphics.Bitmap? {
        val base = from?.source
        val source = when {
            url.startsWith("data:") -> url
            base != null -> try { java.net.URI(base).resolve(url).toString() } catch (_: Exception) { return null }
            else -> resolveAsset(url) ?: return null
        }
        if (svgImages.containsKey(source)) return svgImages[source]
        if (svgImages.size > 64) svgImages.clear()
        svgImages[source] = null
        loadSVGImage?.invoke(source)
        return null
    }

    fun svgImageLoaded(source: String, bitmap: android.graphics.Bitmap?) {
        svgImages[source] = bitmap
        if (bitmap != null) { svgFilesLoaded++; setNeedsFlush() }
    }

    /** An SVG background image's tile of w × h px (nn-core): drawn by the SVG engine and rasterized once per size. */
    internal fun backgroundSvg(src: NNBackgroundSource, w: Int, h: Int, density: Float): android.graphics.Bitmap? {
        val file = src.svg ?: return null
        val key = NNInlineSVG.ImageKey(src.source, dev.nextnative.style.NNColorMatrix.identity)
        dev.nextnative.render.NNVectorRaster.cached(key, w, h)?.let { return it }
        val v = NNSVGBuilder(file.root, file.fonts(fonts), dev.nextnative.style.NNColorMatrix.identity, { file.style(it) }, { e, parent, _ -> file.restyle(e, parent) })
            .build(w / density, h / density, key, image = true)
        return dev.nextnative.render.NNVectorRaster.raster(v, w, h, density)
    }

    /** The coverage of the SVG <mask> `id` over a box of `w` × `h` CSS px, as a `pw` × `ph` px picture (white where the
     *  box shows): a mask layer's `url(#id)` (NNBox.maskGeometry). nn-core. */
    internal fun maskLayer(id: String, pw: Int, ph: Int, w: Float, h: Float): android.graphics.Bitmap? {
        if (pw <= 0 || ph <= 0 || w <= 0 || h <= 0 || pw.toLong() * ph > 16_000_000L) return null
        val el = svgElement(id) ?: return null
        val node = NNInlineSVG.builder(el, this, dev.nextnative.style.NNColorMatrix.identity).maskLayer(id, w, h) ?: return null
        val b = android.graphics.Bitmap.createBitmap(pw, ph, android.graphics.Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(b)
        c.scale(pw / w, ph / h)
        dev.nextnative.render.NNSVGRenderer(c).node(node)
        return b
    }

    /** A broken `<img>` (its file failed to load, or it has no source) not shown as a replaced box, HTML §15.4.3 as Chrome
     *  157 renders it: with alt text, or without definite sizes (a `width` and a `height`, or a `width` and the
     *  attributes' ratio), it is a non-replaced box of its display holding a 16 px icon (none for `alt=""`, which
     *  represents nothing, or without a source) and the alt text beside it, laid out as a text box (`imageFallbackStyle`);
     *  else it stays a replaced box of those sizes (the attributes' natural size). (alt text, icon) or null. iOS's twin. */
    internal fun imageFallback(el: NNElement, style: NNComputedStyle? = null): Pair<String, Boolean>? {
        // (an image that never failed and has a source is not picked again here: this runs at every sync of its parent)
        if (el.tag != "img" || (el.failedImage == null && (el.props["src"] != null || el.props["srcset"] != null))) return null
        val s = style ?: el.style ?: return null
        val url = imageURL(el)?.let(resolveAsset)
        if (url != null && url != el.failedImage) return null
        val alt = el.props["alt"]?.string ?: ""
        if (alt.isEmpty() && s[NNProp.width] != AUTO && (s[NNProp.height] != AUTO || attributeSize(el) != null)) return null
        return alt to (url != null && el.props["alt"]?.string != "")
    }

    /** The computed style of a broken `<img>` shown as its fallback (`imageFallback`; the style pass): an inline one drops
     *  its width and height (an inline non-replaced box; its content is an atomic inline's, Chrome's inline-block
     *  container); a block-level one keeps the attributes' ratio (`aspect-ratio: auto w / h`: 120 × 60 attributes under
     *  `width: auto; height: auto` are 300 × 150 in a 300 px block). The icon: the first line indented by 16 px, an auto
     *  width or height at least 16 px (a definite one stays: 10 × 10 attributes with alt text are 10 × 10). iOS's twin. */
    private fun imageFallbackStyle(s: NNComputedStyle, el: NNElement, icon: Boolean, text: Boolean) {
        // (the runtime's UA sheet makes an <img> `inline-block`, an atomic inline: HTML's is `inline`, which an author's
        // `display` alone changes: its matched entries past the UA's or its style attribute)
        val authorDisplay = el.inlineDecls.any { it.prop == NNProp.display } ||
            el.rules?.entries?.any { e -> !e.isUA(styles.uaEntries) && e.decls.any { it.prop == NNProp.display } } == true
        if (s.display == "inline" || (s.display == "inline-block" && !authorDisplay)) { s[NNProp.width] = AUTO; s[NNProp.height] = AUTO }
        else if (s[NNProp.aspectRatio].number == null) attributeSize(el)?.let { s[NNProp.aspectRatio] = NNStyleValue.Num((it[0] / it[1]).toDouble()) }
        if (!icon) return
        s[NNProp.textIndent] = NNStyleValue.Num(16.0)
        if (s[NNProp.width] == AUTO && s[NNProp.minWidth] == AUTO) s[NNProp.minWidth] = NNStyleValue.Num(16.0)
        // (under a ratio only without text: the text's lines are the ratio box's content minimum, NNYoga.ratioMinimum)
        if (s[NNProp.height] == AUTO && s[NNProp.minHeight] == AUTO && (s[NNProp.aspectRatio].number == null || !text)) s[NNProp.minHeight] = NNStyleValue.Num(16.0)
    }

    /** `aspect-ratio: auto <ratio>` as layout reads it (dom/NNAutoRatio): an `<img>`'s or `<video>`'s natural ratio once
     *  its box knows it (restyled when it arrives: `NNElement.autoRatio`), an outer `<svg>`'s from its attributes. */
    /** The cascade's style (a copy of `s` before) and how it resolved. */
    private fun autoRatio(s: NNComputedStyle, el: NNElement, r: Double, layoutParentDisplay: String?): Pair<NNComputedStyle, NNAutoRatio.Layout> {
        el.autoRatio = el.tag == "img" || el.tag == "video"
        val natural = if (el.autoRatio) el.box?.let { hasNaturalRatio(el, it) } == true else el.tag == "svg" && NNSVG.natural(el).ratioW != null
        val row = if (layoutParentDisplay?.endsWith("flex") != true) null else {
            var p = el.parent
            while (p != null && (p.style?.display == "contents" || NNElement.WRAPPER_TAGS.contains(p.tag))) p = p.parent
            p?.style?.get(NNProp.flexDirection)?.keyword?.startsWith("column") != true
        }
        val cascade = s.copy(); val layout = NNAutoRatio.Layout(r, natural, row)
        NNAutoRatio.resolve(s, layout)
        return cascade to layout
    }

    /** A picture's natural ratio is known: a file's (an SVG file's with one), a video's frames' or poster's; not the
     *  attributes' (a hint: `aspect-ratio: auto w / h`) nor a stand-in 300 × 150 (iOS: NNImageView.hasNaturalRatio). */
    private fun hasNaturalRatio(el: NNElement, box: NNBox): Boolean {
        el.media?.let { return it.isVideo && (it.videoSize != null || it.posterSize != null) }
        return box.rasterSize != null && (box.svg == null || box.partialNatural.let { it == null || it.ratioW != null && it.ratioH != null })
    }

    /** An `<img>`/`<video>` styled `aspect-ratio: auto <ratio>`: its natural ratio now known replaces the given one, or
     *  the given one is back (a video's new source): restyled when that changes (iOS: NNDocument's onNaturalSize). */
    internal fun naturalRatioArrived(el: NNElement?) {
        if (el?.autoRatio != true) return
        val box = el.box ?: return
        if (hasNaturalRatio(el, box) == (el.style?.get(NNProp.aspectRatio) == AUTO)) return
        el.styleDirty = true
        setNeedsFlush()
    }

    /** Both `width` and `height` attributes, positive. */
    private fun attributeSize(el: NNElement): FloatArray? {
        val w = number(el.props["width"]) ?: return null
        val h = number(el.props["height"]) ?: return null
        return if (w > 0f && h > 0f) floatArrayOf(w, h) else null
    }

    /** An `<img>`'s file failed to load: shown as its alt text (imageFallback) unless it keeps a replaced box of definite
     *  sizes. nn-core. */
    private fun imageBroken(box: NNBox, source: String) {
        val el = box.owner ?: return
        if (el.tag != "img" || el.failedImage == source) return
        el.failedImage = source
        if (imageFallback(el) == null) return
        contentChanged(el.parent ?: el)
        el.styleDirty = true
        setNeedsFlush()
    }

    /** An image's header or SVG arrived (nn-core): its natural size and drawing. */
    fun imageLoaded(box: NNBox, source: String, width: Float, height: Float, svg: NNElement?) {
        // a box that left the tree meanwhile (a recycled list row, a popped screen) has no Yoga node any more
        if (box.isReleased || box.releasing || box.imageSource != source) return
        if (svg == null && (width <= 0f || height <= 0f) && box.owner?.media == null) return imageBroken(box, source) // unreadable
        box.owner?.media?.let { media -> // a video's poster: its natural size until the video's (render/NNMedia)
            if (width > 0 && height > 0) media.posterSize = floatArrayOf(width, height)
            naturalRatioArrived(box.owner)
            media.natural(box)
            NNYogaNative.markDirty(box.yoga)
            box.mark(NNBox.MOUNT_CONTENT)
            setNeedsFlush()
            return
        }
        if (svg != null) { // its styles here (nn-core), its drawing at mount for the box's size
            box.svg = NNSVGFile(svg, styles, env, target = NNSVG.urlFragment(source))
            box.vector = null
            box.mark(NNBox.MOUNT_CONTENT)
        }
        val partial = svg?.let { NNSVG.natural(it) }?.takeIf { !it.isComplete }
        var changed = svg != null
        if (width > 0 && height > 0 && (svg != null || box.rasterSize == null)) { // the file's own size (layoutNatural)
            box.rasterSize = floatArrayOf(width, height)
            box.partialNatural = partial
            val el = box.owner
            val hadDirty = el?.styleDirty == true
            naturalRatioArrived(el)
            if (el != null && el.styleDirty && !hadDirty) changed = true
            val n = el?.let { layoutNatural(it, box) }
            if (n != null && (!n.contentEquals(box.naturalSize) || partial != null)) {
                box.naturalSize = n
                if (svg != null || partial != null || imageNaturalNeedsLayout(el, box)) {
                    NNYogaNative.markDirty(box.yoga)
                    // an atomic inline (or inside one) is a Yoga root of its own: its text box is measured again, the picture's
                    // size making room on its line (iOS's onNaturalSize re-syncs the box for it)
                    var e = el
                    while (e != null) { e.box?.inlineHost?.textChanged(); e = e.parent }
                    changed = true
                }
            }
        }
        if (changed) setNeedsFlush()
    }

    /** A raster's pixel size, learned when its view decoded it (render/NNBoxView.onNatural): an `<img>` with width/height
     *  attributes (not read before) takes the file's size and ratio (layoutNatural). */
    fun imageNatural(box: NNBox, source: String, width: Int, height: Int) {
        if (box.isReleased || box.releasing || box.imageSource != source || box.svg != null) return
        if (width <= 0 || height <= 0) return imageBroken(box, source) // its view's decode failed
        val el = box.owner ?: return
        if (el.media != null) return
        box.rasterSize = floatArrayOf(width.toFloat(), height.toFloat())
        val hadDirty = el.styleDirty
        naturalRatioArrived(el)
        var changed = el.styleDirty && !hadDirty
        val n = layoutNatural(el, box)
        if (n != null && !n.contentEquals(box.naturalSize)) {
            box.naturalSize = n
            if (imageNaturalNeedsLayout(el, box)) {
                NNYogaNative.markDirty(box.yoga)
                var e: NNElement? = el
                while (e != null) { e.box?.inlineHost?.textChanged(); e = e.parent }
                changed = true
            }
        }
        if (changed) setNeedsFlush()
    }

    /** Lockstep with iOS NNDocument.onNaturalSize (perf-drift-10) + explicit aspect-ratio: an image whose CSS already
     *  fixes its box size (both px width & height, or definite width + explicit non-auto aspect-ratio) does not need a
     *  full document flush when its raster header/bitmap arrives during scroll or search typing. */
    private fun imageNaturalNeedsLayout(el: NNElement?, box: NNBox): Boolean {
        if (el == null) return true
        val s = el.style ?: return true
        if (box.placement?.let { it.percentBasisAuto && it.inFlexColumn } == true) return true
        val definiteW = s[NNProp.width].number?.let { it > 0.0 } == true
        val definiteH = s[NNProp.height].number?.let { it > 0.0 } == true
        val explicitRatio = !el.autoRatio && s[NNProp.aspectRatio].number?.let { it > 0.0 } == true
        // A percentage height under an auto-height parent is indefinite. The intrinsic
        // width can still size both axes. Only trust a percentage width already laid out.
        val sizedW = definiteW || (s[NNProp.width] is NNStyleValue.Percent && box.layoutFrame[2] > 0f)
        val fixedSize = (definiteW && definiteH) || (explicitRatio && (sizedW || definiteH))
        if (!fixedSize) return true
        val flexItem = el.parent?.style?.display?.endsWith("flex") == true
        if (flexItem && s[NNProp.minWidth] == NNStyleValue.Keyword("auto") && (s[NNProp.flexShrink].number ?: 1.0) > 0.0) {
            return true
        }
        return false
    }

    private fun number(v: NNValue?): Float? = when (v) {
        is NNValue.Number -> v.value.toFloat()
        is NNValue.Str -> v.value.removeSuffix("px").trim().toFloatOrNull()
        else -> null
    }

    /** A percentage height, min-height or max-height (or one mixing % and px). */
    /** A box with an aspect-ratio and a percentage height in a grid item of no definite height (commerce's `aspect-square
     *  h-full` link in its tile): the item's height is its row's, known once the tracks are sized, and while they are
     *  sized the percentage is auto (CSS Sizing 3 §5.2.1, Grid §6.6): the ratio gives the box's height, which sizes the
     *  row. Then it resolves against the laid-out item (`HeightBasis.AFTER_LAYOUT`); Yoga, which drops the ratio when
     *  both sides are set (NNYoga.apply), would keep the box at its content's height. The twin of NNDocument.swift's. */
    private fun ratioAgainstGridItem(s: NNComputedStyle, parent: NNElement): Boolean {
        if (!((s[NNProp.aspectRatio].number ?: 0.0) > 0) || s[NNProp.height] !is NNStyleValue.Percent) return false
        var item = parent
        while (item.style?.display == "contents") item = item.parent ?: break
        val ist = item.style ?: return false
        // (a box that is itself the grid item, its parent the grid: its percentage is of its grid area, definite)
        if (ist[NNProp.height].number != null || ist.display.endsWith("grid")) return false
        var p = item.parent
        while (p != null && p.style?.display == "contents") p = p.parent
        return p?.style?.display?.endsWith("grid") == true
    }

    /** A `calc(% ± px)` height, min-height or max-height. iOS's twin. */
    internal fun hasMixedPercentHeight(s: NNComputedStyle): Boolean = listOf(s[NNProp.height], s[NNProp.minHeight], s[NNProp.maxHeight]).any {
        it is NNStyleValue.Lst && it.items.any { p -> p is NNStyleValue.Percent }
    }

    internal fun hasPercentHeight(s: NNComputedStyle): Boolean = listOf(s[NNProp.height], s[NNProp.minHeight], s[NNProp.maxHeight]).any {
        it is NNStyleValue.Percent || (it is NNStyleValue.Lst && it.items.any { p -> p is NNStyleValue.Percent })
    }

    /** What the height of `el`'s box is for its in-flow children's percentage heights (CSS Sizing 3 §2, CSS 2.1
     *  §10.5): DEFINITE for a length; a percentage of a definite height; an absolute or fixed box with both vertical
     *  insets; a grid item (its area); a flex item stretched in a row of definite height; the root (the viewport).
     *  AFTER_LAYOUT for a flex item stretched in a row of indefinite height (Flexbox §9.4 step 11) or flexed in a column
     *  (§9.8: its used size, after flexing), and a percentage of such a height: the percentages resolve against the
     *  laid-out size (`deferredHeights`). INDEFINITE for an auto-height block: `h-full` in it is auto, as in Chrome.
     *  Our own wrappers (`nn-*`) and presented overlay parts are sized natively: definite. Table parts: `tableBasis`. The
     *  twin of NNDocument.swift's. */
    internal enum class HeightBasis { DEFINITE, AFTER_LAYOUT, INDEFINITE }

    /** `heightBasis` of a table part (a cell's content, or content in an anonymous cell of `el`). As Chrome (Blink's
     *  ComputeCellBlockSize; CSS Tables 3 §3.10): percentages resolve against the cell when its height is a length, or
     *  when its table's height is not `auto` (and its rows grew: NNTable.place); a row's or a row group's height, a
     *  percentage cell height, a taller neighbour or a stretched table leave them auto (shadcn's `aspect-square h-full
     *  mt-2` calendar day in an auto row is as tall as it is wide, the row holds its margin too). iOS's twin. */
    private fun tableBasis(el: NNElement): HeightBasis {
        val d = el.style?.display
        if (d == "table-caption" || d == "table-cell" && el.style?.get(NNProp.height) is NNStyleValue.Num) return HeightBasis.DEFINITE
        var table: NNElement? = el
        while (table?.style?.display?.let { it.startsWith("table-") || it == "contents" } == true) table = table.parent
        val s = table?.style
        if (s == null || s.display != "table" && s.display != "inline-table") return HeightBasis.INDEFINITE // an anonymous table
        return if (s[NNProp.height] == AUTO) HeightBasis.INDEFINITE else HeightBasis.DEFINITE
    }

    private fun heightBasis(start: NNElement): HeightBasis {
        var el = start
        while (el.style?.display == "contents") el = el.parent ?: break
        val s = el.style ?: return HeightBasis.DEFINITE
        if (el.tag.startsWith("nn-") || el.props["\$nnPart"] != null) return HeightBasis.DEFINITE
        if (s.display.startsWith("table")) return tableBasis(el)
        var parent = el.parent
        while (parent != null && parent.style?.display == "contents") parent = parent.parent
        when (s[NNProp.height]) {
            is NNStyleValue.Num -> {
                // a column flex item whose percentage flex basis is content (the column's height is not definite) has no
                // definite height for its children: its main size is the flexed one (Flexbox §9.8; WPT percentage-heights-018)
                val ps = parent?.style
                val b = s[NNProp.flexBasis]
                if (parent != null && ps != null && ps.display.endsWith("flex") && (ps[NNProp.flexDirection].keyword ?: "row").startsWith("column") &&
                    (b is NNStyleValue.Percent || b is NNStyleValue.Lst && b.items.any { it is NNStyleValue.Percent }) &&
                    heightBasis(parent) == HeightBasis.INDEFINITE) return HeightBasis.INDEFINITE
                return HeightBasis.DEFINITE
            }
            is NNStyleValue.Percent -> {
                // a grid item's percentage is of its grid area (definite once the tracks are sized)
                val ps = parent?.style ?: return HeightBasis.DEFINITE
                if (ps.display.endsWith("grid") || parent.tag.startsWith("nn-")) return HeightBasis.DEFINITE
                return heightBasis(parent)
            }
            else -> {}
        }
        val position = s[NNProp.position].keyword
        if ((position == "absolute" || position == "fixed") && s[NNProp.top] != AUTO && s[NNProp.bottom] != AUTO) return HeightBasis.DEFINITE
        val ps = parent?.style ?: return HeightBasis.DEFINITE // the root: the initial containing block
        // an aspect-ratio with a definite width: the height follows from it (CSS Sizing 4 §5.1); an auto width is definite
        // in block flow, and as a stretched item of a column flex container (Flexbox §9.8: shadcn's AspectRatio in a
        // `flex flex-col`, whose `size-full` child fills it in Chrome)
        val width = s[NNProp.width]
        if ((s[NNProp.aspectRatio].number ?: 0.0) > 0 && (width is NNStyleValue.Num || width is NNStyleValue.Percent ||
                width == AUTO && position != "absolute" && position != "fixed" && !ps.display.endsWith("grid") &&
                (!ps.display.endsWith("flex") || stretchedInColumn(s, ps)))) {
            return HeightBasis.DEFINITE
        }
        // (an auto-height box in a table part is not: a cell's content, or a box misparented in a row or row group, which
        // sits in an anonymous cell: react-day-picker's `tr.flex` weeks, whose `aspect-square` days are not stretched to a
        // definite height but take it from their width, as in Chrome)
        if (ps.display.endsWith("grid") || parent.tag.startsWith("nn-")) return HeightBasis.DEFINITE
        if (!ps.display.endsWith("flex") || position == "absolute" || position == "fixed") return HeightBasis.INDEFINITE
        if ((ps[NNProp.flexDirection].keyword ?: "row").startsWith("column")) {
            // (or any item of a column whose height is definite: its post-flexing height is definite then, Flexbox §9.8
            // rule 1: WPT intrinsic-percent-replaced-017). iOS's twin.
            return if (s[NNProp.flexBasis] != AUTO || (s[NNProp.flexGrow].number ?: 0.0) > 0 || heightBasis(parent) != HeightBasis.INDEFINITE) HeightBasis.AFTER_LAYOUT else HeightBasis.INDEFINITE
        }
        val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: ps[NNProp.alignItems].keyword ?: "normal"
        if (align != "stretch" && align != "normal") return HeightBasis.INDEFINITE
        return if (heightBasis(parent) == HeightBasis.DEFINITE) HeightBasis.DEFINITE else HeightBasis.AFTER_LAYOUT
    }

    /** A flex item stretched across a column flex container (its width is the container's: definite). */
    /** A flex item with an auto height stretched across a row flex container's line (CSS Align 3 §6.1). iOS's twin. */
    private fun stretchedInRow(s: NNComputedStyle, ps: NNComputedStyle): Boolean {
        if (s[NNProp.height] != AUTO || s[NNProp.marginTop] == AUTO || s[NNProp.marginBottom] == AUTO) return false
        val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: ps[NNProp.alignItems].keyword ?: "normal"
        return align == "stretch" || align == "normal"
    }

    /** An auto-height column flex item with a content flex basis (not growing), definite only after flexing (Flexbox
     *  §9.8): its children's percentage flex bases are their content while it is sized, then percentages of its laid-out
     *  height (deferredHeights: two `flex-1` panes split it evenly, as in Chrome). iOS's twin. */
    private fun contentBasisColumnItem(start: NNElement): Boolean {
        var el = start
        while (el.style?.display == "contents") el = el.parent ?: break
        var parent = el.parent
        while (parent != null && parent.style?.display == "contents") parent = parent.parent
        val s = el.style ?: return false
        val ps = parent?.style ?: return false
        if (!ps.display.endsWith("flex") || !(ps[NNProp.flexDirection].keyword ?: "row").startsWith("column")) return false
        return s[NNProp.height] == AUTO && s[NNProp.flexBasis] == AUTO && (s[NNProp.flexGrow].number ?: 0.0) <= 0
    }

    /** What a percentage flex basis of the column [start]'s children resolves against (Flexbox §7.2.3, §9.8):
     *  INDEFINITE while its height comes from its content and stays so (the basis is `content`), AFTER_LAYOUT where it
     *  is sized from its content and then laid out at that height (stretched in an auto row or grid row, a content-basis
     *  column item, a flexed column inside one: the content first, the percentage of the laid-out height after,
     *  deferredHeights), DEFINITE: Yoga's. iOS's twin (flex-grown-input-height-fix). */
    private fun percentBasis(start: NNElement): HeightBasis {
        var el = start
        while (el.style?.display == "contents") el = el.parent ?: break
        var parent = el.parent
        while (parent != null && parent.style?.display == "contents") parent = parent.parent
        return when (heightBasis(el)) {
            HeightBasis.INDEFINITE -> HeightBasis.INDEFINITE
            HeightBasis.DEFINITE -> {
                val s = el.style ?: return HeightBasis.DEFINITE
                val ps = parent?.style ?: return HeightBasis.DEFINITE
                if (!ps.display.endsWith("grid") || s[NNProp.height] != AUTO || el.tag.startsWith("nn-") || el.props["\$nnPart"] != null) return HeightBasis.DEFINITE
                val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: ps[NNProp.alignItems].keyword ?: "normal"
                if (align != "stretch" && align != "normal") HeightBasis.INDEFINITE
                else if (heightBasis(parent) == HeightBasis.DEFINITE) HeightBasis.DEFINITE else HeightBasis.AFTER_LAYOUT
            }
            HeightBasis.AFTER_LAYOUT -> {
                val s = el.style ?: return HeightBasis.DEFINITE
                val ps = parent?.style ?: return HeightBasis.DEFINITE
                if (s[NNProp.height] is NNStyleValue.Percent) return percentBasis(parent)
                if (!ps.display.endsWith("flex") || s[NNProp.height] != AUTO) return HeightBasis.DEFINITE
                if ((ps[NNProp.flexDirection].keyword ?: "row").startsWith("column")) { if (contentBasisColumnItem(el)) HeightBasis.AFTER_LAYOUT else percentBasis(parent) }
                else if (stretchedInRow(s, ps) && percentBasis(parent) != HeightBasis.DEFINITE) HeightBasis.AFTER_LAYOUT else HeightBasis.DEFINITE
            }
        }
    }

    /** `stretchedInColumn` for the table sync (NNTable.syncTable). */
    internal fun stretchedInColumnItem(s: NNComputedStyle, ps: NNComputedStyle): Boolean = stretchedInColumn(s, ps)

    private fun stretchedInColumn(s: NNComputedStyle, ps: NNComputedStyle): Boolean {
        if (!(ps[NNProp.flexDirection].keyword ?: "row").startsWith("column")) return false
        val align = s[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: ps[NNProp.alignItems].keyword ?: "normal"
        return (align == "stretch" || align == "normal") && s[NNProp.marginLeft] != AUTO && s[NNProp.marginRight] != AUTO
    }

    /** Boxes whose percentage heights resolve against a height known after layout (HeightBasis.AFTER_LAYOUT). Every
     *  flush lays them out as auto first (restoreDeferredHeights, before the sync), then gives them the percentage of
     *  their container's content height from that layout, outer levels before inner ones (one layout each). The
     *  container keeps the height it was laid out at (`pinned`): the percentages do not size it (Flexbox §9.4 step 11:
     *  the stretched item's contents are laid out again in its used size, which they may overflow; §9.8 for a flexed
     *  column item; its max-height too, or the column's free space would grow it again). Kept across flushes; `set`: the
     *  heights set (NaN: none); `pinned`: 1 the height, 2 and max-height; `ratio`: the aspect-ratio taken off the child
     *  while its height is set (NaN: none); a percentage flex basis in a content-sized column item too (`set[3]`). The
     *  twin of NNDocument.swift's. */
    private class Deferred(val child: NNBox, val container: NNBox) {
        val set = floatArrayOf(Float.NaN, Float.NaN, Float.NaN, Float.NaN)
        var pinned = 0
        var done = false
        var ratio = Float.NaN
    }
    private val deferredHeights = HashMap<NNBox, Deferred>()

    private fun deferHeights(child: NNBox, container: NNBox, basis: HeightBasis?) {
        if (basis != HeightBasis.AFTER_LAYOUT) { deferredHeights.remove(child); return }
        if (deferredHeights[child]?.container !== container) deferredHeights[child] = Deferred(child, container)
    }

    /** Before a flush's sync: the deferred boxes back at their synced heights (auto: `percentHeightAuto`), their
     *  containers unpinned (an auto height: only those are pinned), so this flush's layout sizes them without the
     *  percentages (no feedback, and a row that got shorter lets them shrink). */
    private fun restoreDeferredHeights() {
        // the atomic inlines' line blocks too: laid out with the atomics' percentages as auto first, then given the
        // block's height from that layout (resolveAtomicBlockHeights; WPT intrinsic-percent-replaced-017). iOS's twin.
        for (host in heightFromLayoutHosts) if (host.atomicsHeightFromLayout && !host.atomicsBlockHeight.isNaN()) host.atomicsBlockHeight = Float.NaN
        for (d in deferredHeights.values) {
            if (!d.child.isReleased) {
                if (!d.set[0].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_HEIGHT, 0, Float.NaN)
                if (!d.set[1].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, Float.NaN)
                if (!d.set[2].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_MAX_HEIGHT, 0, Float.NaN)
                if (!d.set[3].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_FLEX_BASIS, 0, Float.NaN)
                if (!d.ratio.isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_ASPECT_RATIO, 0, d.ratio)
            }
            if (d.pinned > 0 && !d.container.isReleased) {
                NNYogaNative.set(d.container.yoga, NNYogaNative.SET_HEIGHT, 0, Float.NaN)
                if (d.pinned == 2) NNYogaNative.set(d.container.yoga, NNYogaNative.SET_MAX_HEIGHT, 0, Float.NaN)
            }
            d.set.fill(Float.NaN); d.pinned = 0; d.done = false; d.ratio = Float.NaN
        }
    }

    /** After a layout: the deferred percentage heights with no deferred box above them still waiting, against their
     *  containers' content heights now; true when some were resolved and the document lays out once more (the next
     *  level then resolves against the heights set here). */
    private fun resolveDeferredHeights(): Boolean {
        val waiting = HashSet<NNElement>()
        for (d in deferredHeights.values) if (!d.done) d.child.owner?.let { waiting.add(it) }
        if (waiting.isEmpty()) return false
        var resolved = false
        val it = deferredHeights.values.iterator()
        while (it.hasNext()) {
            val d = it.next()
            if (d.done) continue
            val s = d.child.owner?.style
            if (d.child.isReleased || d.child.releasing || d.container.isReleased || s == null || d.child.placement?.percentHeightAuto != true && d.child.placement?.percentBasisAuto != true) { it.remove(); continue }
            var above = d.child.owner?.parent
            while (above != null && above !in waiting) above = above.parent
            if (above != null) continue // an outer level first
            d.done = true; resolved = true
            if (!(d.container.layoutFrame[3] >= 0f)) continue
            val inner = maxOf(0f, d.container.layoutFrame[3] - d.container.insets[1] - d.container.insets[3])
            fun px(v: NNStyleValue): Float = when (v) {
                is NNStyleValue.Percent -> (v.value / 100).toFloat() * inner
                is NNStyleValue.Lst -> NNEnvLength.resolve(v, inner.toDouble())?.toFloat() ?: Float.NaN // calc(% + px), min(%, px)
                else -> Float.NaN
            }
            d.set[0] = px(s[NNProp.height]); d.set[1] = px(s[NNProp.minHeight]); d.set[2] = px(s[NNProp.maxHeight])
            d.set[3] = if (d.child.placement?.percentBasisAuto == true) px(s[NNProp.flexBasis]) else Float.NaN
            if (!d.set[3].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_FLEX_BASIS, 0, d.set[3])
            if (!d.set[0].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_HEIGHT, 0, d.set[0])
            // with a definite width too the ratio gives neither side (Sizing 4 §5.1; Yoga would size the width from it)
            val ratio = NNYogaNative.ratioWithWidth(d.child.yoga)
            if (!d.set[0].isNaN() && !ratio.isNaN()) { d.ratio = ratio; NNYogaNative.set(d.child.yoga, NNYogaNative.SET_ASPECT_RATIO, 0, Float.NaN) }
            if (!d.set[1].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, d.set[1])
            if (!d.set[2].isNaN()) NNYogaNative.set(d.child.yoga, NNYogaNative.SET_MAX_HEIGHT, 0, d.set[2])
            // with its percentage basis, a child's automatic minimum (Flexbox §4.5: `min-height: auto`, not a scroll
            // container) is its content height, which the content basis gave it before: its min-height now. iOS's twin.
            val width = d.child.layoutFrame[2]
            if (!d.set[3].isNaN() && d.set[1].isNaN() && s[NNProp.minHeight] == AUTO && !s.isScrollContainer && width >= 0f && width.isFinite()) {
                var floor = NNGridCpp.pass { NNYogaNative.contentHeight(d.child.yoga, width) }
                if (s[NNProp.boxSizing].keyword == "content-box") floor -= d.child.insets[1] + d.child.insets[3]
                // (or its `height` where that is smaller: the specified size suggestion, §4.5). iOS's twin.
                s[NNProp.height].number?.let { floor = minOf(floor, it.toFloat()) }
                d.set[1] = maxOf(floor, 0f); NNYogaNative.set(d.child.yoga, NNYogaNative.SET_MIN_HEIGHT, 0, d.set[1])
                floats.dirtyHost(d.child)
            }
            // the container stays as laid out (an auto height; not itself a deferred box, whose height is set; for a
            // deferred basis also one whose deferred limits leave its height auto). iOS's twin.
            val cs = d.container.owner?.style
            val own = deferredHeights[d.container]
            if (cs != null && cs[NNProp.height] is NNStyleValue.Keyword && (own == null || !d.set[3].isNaN() && own.set[0].isNaN()) &&
                deferredHeights.values.none { o -> o.pinned > 0 && o.container === d.container }) {
                val h = if (cs[NNProp.boxSizing].keyword == "content-box") inner else d.container.layoutFrame[3]
                NNYogaNative.set(d.container.yoga, NNYogaNative.SET_HEIGHT, 0, h)
                d.pinned = 1
                if (cs[NNProp.maxHeight] is NNStyleValue.Keyword) { NNYogaNative.set(d.container.yoga, NNYogaNative.SET_MAX_HEIGHT, 0, h); d.pinned = 2 }
            }
        }
        return resolved
    }

    /** HTML §15.3.13 (fieldset and legend): the rendered legend is a fieldset's first legend child, not floated or
     *  absolutely positioned. It is not in the fieldset's anonymous content box, which takes the fieldset's display (block
     *  flow, a flex row or column, a grid: shadcn's FieldSet `flex flex-col gap-4` puts no gap after it, a `grid` fieldset
     *  no grid area), but over the fieldset's block-start border (NNBox.layoutLegend), the padding below it
     *  (`legendPadding`). iOS: NNDocument.renderedLegend. */
    internal fun renderedLegend(fieldset: NNElement, legend: NNElement, cs: NNComputedStyle): Boolean {
        if (legend.tag != "legend" || fieldset.tag != "fieldset" || (cs[NNProp.float].keyword ?: "none") != "none") return false
        if (cs[NNProp.position].keyword.let { it == "absolute" || it == "fixed" }) return false
        return fieldset.styleChildElements.firstOrNull { it.tag == "legend" } === legend
    }

    /** A fieldset with a rendered legend: its Yoga top padding, so that the content starts below the space the legend
     *  takes from the border edge (its border box centred on the border when the border is the thicker, then its bottom
     *  margin; at least the border) plus the style's padding; from the legend's last layout (resolveLegends lays out
     *  again when it changed). A size-contained fieldset is as tall as if it had no content (CSS Containment 2 §3.2): its
     *  legend is left out of its height (the style's padding), its content still starts below the legend (NNBox's
     *  size-contained layout adds `legendInset`; Chrome 157). iOS's twin. */
    private fun legendPadding(box: NNBox, s: NNComputedStyle, legend: NNBox): Float {
        val padding = (s[NNProp.paddingTop].number ?: 0.0).toFloat()
        return if (box.sizeContainment and NNContainment.SIZE != 0) padding else legendInset(s, legend) + padding
    }

    /** The space a rendered legend takes below a fieldset's border edge (legendPadding without the style's padding). */
    internal fun legendInset(s: NNComputedStyle, legend: NNBox): Float =
        if (legend.layoutFrame[2] < 0f) 0f else legendInset(s, legend.layoutFrame[3], legend.readLayout()[7])

    /** legendInset for a legend `height` tall with that bottom margin. */
    internal fun legendInset(s: NNComputedStyle, height: Float, marginBottom: Float): Float {
        val border = (s[NNProp.borderTopWidth].number ?: 0.0).toFloat()
        val top = maxOf(0f, (border - height) / 2)
        return maxOf(0f, top + height + marginBottom - border)
    }

    /** Fieldsets with a rendered legend (legendPadding), checked after every layout while they have one. */
    private val legendBoxes = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNBox, Boolean>())

    /** After a layout: a fieldset's top padding from its rendered legend as laid out now; true when one changed and the
     *  document lays out again (once when a legend appears or its height changes). iOS's twin. */
    private fun resolveLegends(): Boolean {
        if (legendBoxes.isEmpty()) return false
        var changed = false
        val boxes = legendBoxes.iterator()
        while (boxes.hasNext()) {
            val box = boxes.next()
            val s = box.owner?.style
            val legend = box.items.firstOrNull { it.isLegend }
            if (box.isReleased || s == null || legend == null) { boxes.remove(); continue }
            val padding = legendPadding(box, s, legend)
            if (kotlin.math.abs(padding - NNYogaNative.stylePadding(box.yoga, NNYogaNative.EDGE_TOP)) > 0.01f) {
                NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_TOP, padding)
                changed = true
            }
            if (box.sizeContainment == 0) legendMinWidth(box, s, legend)?.let { NNYogaNative.set(box.yoga, NNYogaNative.SET_MIN_WIDTH, 0, it); changed = true }
        }
        return changed
    }

    /** A fieldset sized by its content (an auto width: an inline-block, a flex item, a float, an absolute box) is at least
     *  as wide as its rendered legend's max-content width (Blink's fieldset intrinsic sizes, HTML §15.3.13), up to the room
     *  its parent has: Yoga measured its content only. The min-width to lay out again with, or null. iOS's twin. */
    private fun legendMinWidth(box: NNBox, s: NNComputedStyle, legend: NNBox): Float? {
        val w = s[NNProp.width]
        // (size containment: sized as if empty in its width, CSS Containment 2 §3.2, the legend included: Chrome)
        if ((w != NNStyleValue.Keyword("auto") && w != NNStyleValue.Keyword("fit-content")) || box.sizeContainment != 0 || box.layoutFrame[2] < 0f) return null
        val edges = NNIntrinsic.horizontalEdges(s)
        val want = kotlin.math.ceil(NNIntrinsic.maxContentWidth(legend) + NNIntrinsic.horizontalMargins(legend) - 0.001f) + edges // (whole px: NNIntrinsic.legendWidth)
        if (box.layoutFrame[2] + 0.5f >= want) return null
        val p = box.parentBox
        val room = if (p == null || p.layoutFrame[2] < 0f) env.width.toFloat() else p.layoutFrame[2] - NNIntrinsic.horizontalEdges(p.owner?.style)
        val target = kotlin.math.min(want, room - NNIntrinsic.horizontalMargins(box))
        if (target <= box.layoutFrame[2] + 0.5f) return null
        return target - if (s[NNProp.boxSizing].keyword == "content-box") edges else 0f
    }

    /** How a block-level child with style `cs` sits in a container with style `s`: its Yoga placement, and whether its
     *  width is definite (does not depend on its content). `replaced`: an image or a native control. */
    internal fun placement(cs: NNComputedStyle, s: NNComputedStyle, definiteWidth: Boolean, replaced: Boolean = false,
                           intrinsic: Boolean = false, button: Boolean = false, control: Boolean = false): Pair<NNYoga.Placement, Boolean> {
        val isFlex = s.display == "flex" || s.display == "inline-flex"
        val isGrid = s.display == "grid" || s.display == "inline-grid"
        val columnLike = !isFlex || (s[NNProp.flexDirection].keyword ?: "row").startsWith("column")
        val align = cs[NNProp.alignSelf].keyword?.takeIf { it != "auto" } ?: if (isFlex) s[NNProp.alignItems].keyword ?: "normal" else "stretch"
        val stretched = align == "stretch" || align == "normal"
        val width = cs[NNProp.width]
        val definite = when (width) {
            is NNStyleValue.Num -> true
            is NNStyleValue.Percent -> definiteWidth
            // a growing item of a row flex container of definite width: its post-flexing width is definite (Flexbox
            // §9.8.1), so its children's percentages resolve against it (shadcn's `flex min-w-0 flex-1 flex-col` docs
            // column, whose `mx-auto w-full max-w-160` child took its content's width: an auto-margin item is not stretched)
            // (an item of a column flex container with an auto side margin is not stretched: as wide as its content)
            else -> if (columnLike) stretched && !(isFlex && (cs[NNProp.marginLeft] == AUTO || cs[NNProp.marginRight] == AUTO)) && definiteWidth
                else isFlex && definiteWidth && (cs[NNProp.flexGrow].number ?: 0.0) > 0.0
        }
        val place = NNYoga.Placement(inBlockFlow = !isFlex && !isGrid, inFlexColumn = isFlex && columnLike, flexOrGridItem = isFlex || isGrid,
            viewportHeight = env.height, viewportWidth = env.width.toDouble())
        place.gridItem = isGrid
        val h = cs[NNProp.height]
        if (isFlex && !columnLike && stretched && (h is NNStyleValue.Percent || h is NNStyleValue.Lst && h.items.any { it is NNStyleValue.Percent })) place.percentHeightNoStretch = true
        if (isFlex && (width == AUTO || width == FIT_CONTENT || width == MAX_CONTENT)) {
            place.shrinkToFit = if (columnLike) !stretched else (cs[NNProp.flexGrow].number ?: 0.0) == 0.0 && cs[NNProp.flexBasis] == AUTO
        }
        // (not an absolutely positioned box: it is never stretched, Yoga resolves its 100 % against its containing block's
        // padding box; Vela's hero `absolute size-full max-w-none` image: its height × the file's ratio as width; iOS's twin)
        val outOfFlow = cs[NNProp.position].keyword.let { it == "absolute" || it == "fixed" }
        place.stretchFullWidth = width == FULL && columnLike && !definiteWidth && !isGrid && !outOfFlow
        place.growFullWidth = width == FULL && isFlex && !columnLike && !definiteWidth && !outOfFlow
        // An svg or image with no CSS width (Tailwind's preflight makes every svg and img `display: block`) is as wide as
        // a replaced element's intrinsic size (NNSVG.intrinsicSize, the picture's natural size), not stretched like a
        // block (an image was: 427 px tall for a 6 px picture); an inline-block one on a line of its own sits where the
        // line's text-align puts it
        if (place.inBlockFlow && intrinsic && width == AUTO) {
            if (cs.display.startsWith("inline")) {
                place.inlineAlign = lineAlign(s)
            } else {
                place.replacedAlign = NNYoga.ALIGN_FLEX_START
            }
            return Pair(place, false)
        }
        // An inline-block (inline-flex, inline-grid) on a line of its own sits in a line box where the line's text-align
        // puts it, instead of being stretched like a block: as wide as its content, or as its width (`inline-block w-10`
        // was a block, its margins collapsing with its siblings' and the text-align ignored).
        if (place.inBlockFlow && !replaced && cs.display.startsWith("inline-")) {
            place.inlineAlign = lineAlign(s)
            return Pair(place, width.keyword == null && definite)
        }
        // a block-level form control (`display: block`) is as wide as its intrinsic width, not stretched: its auto width
        // is not a block's (HTML §15.5 widgets; Chrome 157: a block input 208 px in a 300 px div, a textarea 222). iOS's twin.
        if (place.inBlockFlow && control && width == AUTO) {
            place.replacedAlign = NNYoga.ALIGN_FLEX_START
            return Pair(place, false)
        }
        // `width: fit-content` (Tailwind's `w-fit`), or an auto width under `max-width: fit-content | max-content` (the
        // same used width), and the same for the height in a row flex container: shrink-to-fit instead of stretched, at
        // the start unless auto margins center it (Yoga's cross-axis auto margins), where the box would be stretched
        fun fits(size: NNProp, max: NNProp) =
            cs[size] == FIT_CONTENT || (cs[size] == AUTO && (cs[max] == FIT_CONTENT || cs[max] == MAX_CONTENT))
                || (size == NNProp.height && (cs[size] == MIN_CONTENT || cs[size] == MAX_CONTENT)) // a block's own content height
                // a caption outside a table in block flow: wrapped in an anonymous table (CSS 2.1 §17.2.1), whose auto width is
                // shrink-to-fit (WPT flexbox_stf-table-caption; a flex or grid item is blockified: stretched, Chrome)
                || (size == NNProp.width && cs.display == "table-caption" && cs[size] == AUTO && place.inBlockFlow
                    && s.display != "table" && s.display != "inline-table")
                // a block-level <button> (`display: block | flex | grid`): its auto width is fit-content (HTML §15.5.2's
                // button layout; Chrome: a `flex` / `grid` button is as wide as its content; WPT
                // grid-container-ignores-first-letter-002); a flex or grid item is stretched as any other
                || (size == NNProp.width && button && cs[size] == AUTO && place.inBlockFlow)
        if (stretched && !isGrid && (if (columnLike) fits(NNProp.width, NNProp.maxWidth) else fits(NNProp.height, NNProp.maxHeight))) {
            place.replacedAlign = NNYoga.ALIGN_FLEX_START
            if (columnLike) return Pair(place, false)
        }
        if (place.inBlockFlow && !replaced && width == AUTO) {
            val left = cs[NNProp.marginLeft]
            val right = cs[NNProp.marginRight]
            fun autoOrZero(m: NNStyleValue) = m == AUTO || m == ZERO
            if ((left == AUTO || right == AUTO) && autoOrZero(left) && autoOrZero(right)) {
                // CSS 2.1 §10.3.3: stretch the border box, then NNBox.autoMarginShift distributes any space left
                // by max-width. A synthetic 100% width adds the edges again for content-box, and in a content-sized
                // parent it can size the parent from max-content (tailnext's Steps: 896 in a 395 px column).
                if (cs[NNProp.boxSizing].keyword == "content-box") place.autoMarginsStretch = !outOfFlow
                else if (definiteWidth) place.autoMarginsFill = true
                else place.autoMarginsStretch = true
            }
        }
        return Pair(place, isGrid || definite)
    }

    /** Flex and grid items in order-modified document order (Flexbox §5.4, Grid §8.6): sorted by `order`, stable;
     *  anonymous and absolutely positioned children count as 0 (§5.4: their painting order). The Yoga children, the
     *  grid's placement and the child views (drawing and touch order) follow it; focus (NNForms) keeps document order. */
    internal fun orderModified(items: List<NNBox>): List<NNBox> {
        var keys: DoubleArray? = null
        for (i in items.indices) {
            val b = items[i]
            if (b.isAnonymous || b.isOutOfFlow) continue
            val n = b.owner?.style?.get(NNProp.order)?.number ?: continue
            if (n == 0.0) continue
            if (keys == null) keys = DoubleArray(items.size)
            keys[i] = n
        }
        val k = keys ?: return items // no item has a non-zero order: nothing to sort
        return items.indices.sortedWith { a, b -> if (k[a] != k[b]) k[a].compareTo(k[b]) else a.compareTo(b) }.map { items[it] }
    }

    /** Overflow propagation (CSS Overflow 3 §3.3): <html>'s `overflow` applies to the viewport, and <body>'s instead when
     *  <html>'s is visible, unless either has containment (CSS Contain 2: any type stops it); the box it comes from then
     *  has a used overflow of visible (it neither clips nor scrolls: the screen's scroll view is the viewport, its
     *  content size the document's extent). A viewport `overflow-y` of hidden or clip, from any rule, class, attribute or
     *  inline style, stops the user's pans of the page (`pageLocked`, NNPageScrollView); scripts still scroll it. (NNDocument.propagateOverflow in Swift.) */
    private fun propagateOverflow(el: NNElement, s: NNComputedStyle) {
        val contained = s.display != "none" && s.containment() != 0
        if (el.tag == "html") {
            bodyOverflowPropagates[el] = !s.clips && !contained
            viewportOverflow[0] = if (!s.clips && !contained) null else if (contained) "visible" else s[NNProp.overflowY].keyword
        } else {
            val html = el.parent
            if (html == null || html.tag != "html" || bodyOverflowPropagates[html] != true) return
            viewportOverflow[1] = if (contained) null else s[NNProp.overflowY].keyword
            if (contained) return
        }
        if (s.clips) { s[NNProp.overflowX] = VISIBLE; s[NNProp.overflowY] = VISIBLE }
    }

    /** The viewport's `overflow-y` from <html> (null: <html>'s is visible, <body>'s applies) and from <body> (CSS Overflow 3 §3.3). */
    private val viewportOverflow = arrayOfNulls<String>(2)
    /** The viewport's overflow is hidden or clip: the user cannot pan the page (NNMount.pageLocked). */
    internal val pageLocked: Boolean get() = (viewportOverflow[0] ?: viewportOverflow[1]).let { it == "hidden" || it == "clip" }

    /** Elements that got `--native-refresh: auto` (pull-to-refresh, SPEC §10.10), weakly: a page a segment navigation
     *  detached keeps its own for when it shows again. */
    private val refreshers = ArrayList<java.lang.ref.WeakReference<NNElement>>()
    /** The element that gives the page its pull-to-refresh: the first one in the document, displayed, and still
     *  `--native-refresh: auto`, that gives no scroll box one ([refreshBox]; a pull dispatches `refresh` to it; iOS
     *  NNDocument.refreshOwner). */
    internal val refreshOwner: NNElement? get() = refreshTargets.firstOrNull { it.second == null }?.first

    /** The displayed owners and the scroll box each one's pull belongs to (null: the page), in the order they got the
     *  value; a box once (its first owner's). iOS NNDocument.refreshTargets. */
    internal val refreshTargets: List<Pair<NNElement, NNElement?>> get() {
        refreshers.removeAll { it.get()?.style?.native?.get(NNNativeStyle.REFRESH) != "auto" }
        val out = ArrayList<Pair<NNElement, NNElement?>>()
        for (ref in refreshers) {
            val owner = ref.get()?.takeIf { refreshes(it) } ?: continue
            val box = refreshBox(owner)
            if (box == null || out.none { it.second === box }) out.add(owner to box)
        }
        return out
    }

    /** The scroll box an owner's pull belongs to (SPEC §10.10): the nearest that scrolls vertically (`overflow-y: auto |
     *  scroll`) of the owner itself, the element it wraps alone (through single-child wrappers) and its ancestors; null:
     *  the page (iOS NNDocument.refreshBox). */
    internal fun refreshBox(owner: NNElement): NNElement? {
        fun scrolls(e: NNElement) = e.style?.display != "none" && e.style?.get(NNProp.overflowY)?.keyword.let { it == "auto" || it == "scroll" }
        var e: NNElement? = owner
        while (e != null) { if (scrolls(e)) return e; e = if (e.children.size == 1) e.children[0] else null }
        e = owner.parent
        while (e != null) { if (scrolls(e)) return e; e = e.parent }
        return null
    }

    /** The owner's `--native-refresh-tint` (light-dark() by its color scheme) as ARGB; null: the system's. */
    private fun refreshTint(owner: NNElement?): Int? {
        val s = owner?.style ?: return null
        val text = s.native[NNNativeStyle.REFRESH_TINT] ?: return null
        return NNColor.fromCss(NNCSSText.lightDark(text, NNStyleResolver.usesDark(s, env)))?.let { dev.nextnative.render.NNColors.argb(it) }
    }

    /** `el` is in the document, displayed, with `--native-refresh: auto`. [detached]: or out of the tree but not
     *  removed (its id not freed): a route re-render parks an island's JS content until the new placeholder adopts it
     *  (NNIslandScreen.park; iOS NNDocument.refreshes). */
    internal fun refreshes(el: NNElement?, detached: Boolean = false): Boolean {
        if (el == null || el.style?.native?.get(NNNativeStyle.REFRESH) != "auto") return false
        var e: NNElement? = el
        var last: NNElement = el
        while (e != null) { if (e.style?.display == "none") return false; last = e; e = e.parent }
        return last === root || detached && element(el.id) === el
    }

    /** The owner whose `onRefresh` the spinning pull runs (NNScreen.pulled): one that stops refreshing (an unmounted
     *  PullToRefresh, a hidden one) ends the spinner, as React Native's RefreshControl goes with its list
     *  (NNMountTransaction.pullEnded; iOS NNDocument.pullOwner). */
    internal var pullOwner: java.lang.ref.WeakReference<NNElement>? = null

    /** `content`: an anonymous table cell's children of `el` (NNTable.kt), laid out in `box` instead of `el`'s children. */
    /** Whether `child`, a layout child of `el` (only `display: contents` elements between), is a part of an open
     *  `nn-overlay` there: its Base UI portal would put it at the end of <body> (syncItems' fixed layer). */
    private fun overlayPart(child: NNElement, el: NNElement): Boolean {
        var p = child.parent
        while (p != null && p !== el) { if (p.tag == "nn-overlay") return true; p = p.parent }
        return false
    }

    internal fun syncItems(el: NNElement, box: NNBox, s: NNComputedStyle, definiteWidth: Boolean, content: List<NNElement>? = null) {
        val isGrid = box.kind == NNBox.Kind.GRID
        val isFlex = s.display == "flex" || s.display == "inline-flex"
        val flexRow = isFlex && !(s[NNProp.flexDirection].keyword ?: "row").startsWith("column")
        val contentRow = flexRow && contentSized(box, s) // NNYoga.Placement.contentBasis
        val anonymousContent = content != null
        val anonymous = ArrayDeque(box.items.filter { it.isAnonymous && it !== box.floatSpacer && it.kind != NNBox.Kind.TABLE }) // the spacer is the float pass's
        val anonymousTables = ArrayDeque(box.items.filter { it.isAnonymous && it.kind == NNBox.Kind.TABLE }) // around misparented table parts
        val items = ArrayList<NNBox>()
        val pending = ArrayList<NNElement>()
        // the split inlines' parts in the run (NNInlineContent.parts), and the part of each one met so far
        val runParts = HashMap<NNElement, NNInlineContent.Part>()
        val partKeys = ArrayList<Int>()
        val occurrences = HashMap<NNElement, Int>()
        var floatsChanged = false // a child started or stopped floating (it leaves or joins the Yoga children)
        fun syncFloat(child: NNElement, cs: NNComputedStyle, side: NNFloats.Side): NNBox {
            val b = ensureBox(child)
            b.inlineHost = null
            b.lineStrut = null
            if (b.floatSide != side) { b.floatSide = side; floatsChanged = true }
            NNYogaNative.detach(b.yoga)
            b.floatBlockHeight = child.parent?.let { definiteContentHeight(it) } ?: Float.NaN
            sync(child, b, NNYoga.Placement(viewportHeight = env.height, viewportWidth = env.width.toDouble(), floating = true), cs[NNProp.width].number != null)
            floats.register(b)
            return b
        }

        /** A block-level child, or the inline-block alone on its line of a run. */
        /** `inlineBlock`: an absolute box of a run whose containing block is that inline element (NNBox.inlineBlock). */
        fun placeBlock(child: NNElement, inlineBlock: Int? = null) {
            val cs = child.style ?: return
            if (incrementalRead && !isFlex && !isGrid && inlineBlock == null && splitSeen != spliceGeneration) {
                val kept = child.box
                if (kept != null && kept.retainedFlow && kept.parentBox === box && kept.placement?.inBlockFlow == true &&
                    !kept.textDirty && !NNYogaNative.isDirty(kept.yoga)) {
                    kept.reuseLocalLayout = true
                    items.add(kept)
                    return
                }
            }
            val childBox = ensureBox(child)
            childBox.inlineHost = null
            // it leaves (joins) the container's Yoga children for a root of its own
            if (childBox.inlineBlock != inlineBlock) { childBox.inlineBlock = inlineBlock; floatsChanged = true }
            val foreign = if (inlineBlock == null && box.kind == NNBox.Kind.CONTAINER && cs[NNProp.position].keyword == "absolute") foreignBlock() else null
            if (childBox.foreignBlock !== foreign) { childBox.foreignBlock = foreign; floatsChanged = true }
            val inSplit = if (foreign == null) null else splitBlocks.lastOrNull()?.let { if (it.first == blockContainerBoxes.size) it.second else null }
            if (childBox.foreignSplit != inSplit) { childBox.foreignSplit = inSplit; floatsChanged = true }
            // inside split inlines: their offsets and opacity (splitCarry)
            val carry = if (splitSeen == spliceGeneration) splitCarry(child, el) else null
            childBox.inlineAlpha = carry?.get(2) ?: 1f
            val legend = renderedLegend(el, child, cs) // (leaves or joins the Yoga children too)
            if (childBox.isLegend != legend) { childBox.isLegend = legend; floatsChanged = true }
            if (!legend) childBox.legendCut = null
            val side = if (isFlex || isGrid) null else NNFloats.side(cs, s)
            if (side != null) { items.add(syncFloat(child, cs, side)); return }
            if (childBox.floatSide != null) { childBox.floatSide = null; floatsChanged = true }
            val position = cs[NNProp.position].keyword
            val top = topLayer.entries.isNotEmpty() && topLayer.inLayer(child) // in the top layer wherever it is (NNTopLayer)
            // a fixed part of an open Base UI overlay (its backdrop, a Dialog's popup): where its portal puts it, the end of
            // <body>, no box of the page is its containing block, so a `backdrop-blur` or `translate-*` header that hosts
            // the trigger does not hold it (shadcn-admin's search dialog in its blurred sticky header). iOS lays the open
            // overlay's parts out apart from the page (layoutPresented, overlayDepth)
            val portal = position == "fixed" && fixedContainers > 0 && overlayPart(child, el)
            val fixedLayer = position == "fixed" && (top || fixedContainers == 0 || portal)
            if (childBox.inFixedLayer != fixedLayer) { // it paints as an absolute box when it is placed in a container
                childBox.inFixedLayer = fixedLayer
                stacking.note(childBox, cs, childBox.placement?.flexOrGridItem == true)
            }
            if (fixedLayer) {
                fixedVisits++ // in a container: placed in it (absolute)
                // before its subtree: fixed boxes inside it (a Select's popup in a Sheet) come later, painted above it
                if (top) topLayer.collect(child, childBox) else if (overlays.inModal(child)) positioning.addTop(childBox) else positioning.addFixed(childBox)
                childBox.staticParent = box
                childBox.staticAfter = items.lastOrNull { it.isInFlow }
                val mark = inlineBlocks.size // its inline-blocks are aligned in the fixed layer's layout (NNPositioning)
                val outer = fixedContainers; if (portal) fixedContainers = 0 // (the page's containers are not its ancestors)
                try { sync(child, childBox, NNYoga.Placement(viewportHeight = env.height, viewportWidth = env.width.toDouble()), true) }
                finally { fixedContainers = outer }
                positioning.addInlineBlocks(takeInlineBlocks(mark))
                // its shrink-to-fit width is at least its min-content against the viewport too (absoluteMinimumWidth)
                absoluteMinimumWidth(anchors.usedStyle(child, cs), childBox, env.width.toDouble())?.let { NNYogaNative.set(childBox.yoga, 1, 0, it) }
                return
            }
            if (position == "sticky") positioning.addSticky(childBox)
            if (childBox.kind == NNBox.Kind.WEB) positioning.addWeb(childBox)
            val replaced = childBox.kind == NNBox.Kind.IMAGE || childBox.kind == NNBox.Kind.HOSTED || childBox.kind == NNBox.Kind.WEB || childBox.kind == NNBox.Kind.NATIVE
            val (place, childDefinite) = placement(cs, s, definiteWidth, replaced,
                intrinsic = childBox.kind == NNBox.Kind.IMAGE || child.tag == "svg" && childBox.kind == NNBox.Kind.HOSTED,
                button = child.tag == "button", control = childBox.kind == NNBox.Kind.CONTROL)
            place.contentBasis = contentRow && cs[NNProp.flexBasis] != AUTO
            place.splitDx = carry?.get(0) ?: 0f; place.splitDy = carry?.get(1) ?: 0f
            val fb = cs[NNProp.flexBasis]
            // a percentage flex basis in a column of indefinite height is the content's; in a content-sized column item it
            // is the content's while the item is sized, then the percentage of its laid-out height (deferredHeights)
            // (not for an absolute or fixed child: flex properties do not apply to it, Flexbox §4.1, its height is its own;
            // nor for a <canvas>, which has no natural size natively (LIMITS): its content would be 0 tall, Chrome's 150)
            var basisAfterLayout = false
            if (place.inFlexColumn && !childBox.isOutOfFlow && child.tag != "canvas" && (fb is NNStyleValue.Percent || fb is NNStyleValue.Lst && fb.items.any { it is NNStyleValue.Percent })) {
                val basis = percentBasis(el)
                basisAfterLayout = basis == HeightBasis.AFTER_LAYOUT
                place.percentBasisAuto = basis != HeightBasis.DEFINITE
                place.percentBasisMinimum = !place.percentBasisAuto && fb is NNStyleValue.Percent && fb.value > 0 &&
                    cs[NNProp.minHeight] == AUTO && !cs.isScrollContainer
            }
            if (cs.display.endsWith("flex") && cs[NNProp.rowGap] is NNStyleValue.Percent && heightBasis(child) == HeightBasis.INDEFINITE) place.percentRowGapZero = true
            if (place.inBlockFlow && NNYoga.hasBlockStretch(cs)) NNIntrinsic.stretchCollapsing(box, el, s, cs).let { place.stretchNoMarginTop = it[0]; place.stretchNoMarginBottom = it[1] }
            if (flexRow && !childBox.isOutOfFlow && NNYoga.stretchesToDefinite(cs, s) && heightBasis(el) == HeightBasis.DEFINITE) place.stretchedHeight = true
            if (flexRow && !childBox.isOutOfFlow && (childBox.kind == NNBox.Kind.IMAGE || childBox.kind == NNBox.Kind.HOSTED) && stretchedInRow(cs, s) &&
                heightBasis(el) != HeightBasis.DEFINITE) place.indefiniteStretch = true
            // (one whose containing block is a positioned inline of a line is not in the initial one: NNBox.layoutInInline)
            if (cs[NNProp.position].keyword == "absolute" && blockContainers == 0 && inlineBlock == null && !updatingLists) place.initialBlock = true
            // a grid's item: of its grid area, which the grid engine resolves (auto while the tracks are sized, the area at
            // placement), never the grid's own height after layout (tailnext's `h-full` cards in a grid alone in a
            // stretching row: each as tall as the whole grid); a `calc(% ± px)` one stays auto here and NNGridCpp.areaHeights
            // resolves it at placement (resolved here against the last layout's area, it sized its auto row 10 px smaller
            // at every layout). iOS's twin.
            var basis = if (!childBox.isOutOfFlow && hasPercentHeight(cs)) (if (isGrid) (if (hasMixedPercentHeight(cs)) HeightBasis.INDEFINITE else HeightBasis.DEFINITE) else heightBasis(el)) else null
            if (basis == HeightBasis.DEFINITE && ratioAgainstGridItem(cs, el)) basis = HeightBasis.AFTER_LAYOUT
            if (basis == HeightBasis.INDEFINITE || basis == HeightBasis.AFTER_LAYOUT) place.percentHeightAuto = true
            // a relative box's percentage top/bottom is auto when its containing block's height is not definite (a grid
            // area is; an inline parent, a block inside a <span>, is not the containing block: unknown here); a height
            // known after layout resolves it (Yoga: the laid-out height)
            if (cs[NNProp.position].keyword == "relative" && (cs[NNProp.top] is NNStyleValue.Percent || cs[NNProp.bottom] is NNStyleValue.Percent))
                place.autoHeightContainer = !isGrid && s.display != "inline" && heightBasis(el) == HeightBasis.INDEFINITE
            if (basis == HeightBasis.AFTER_LAYOUT || basisAfterLayout || deferredHeights.isNotEmpty())
                deferHeights(childBox, box, if (basisAfterLayout) HeightBasis.AFTER_LAYOUT else basis)
            // a block of a positioned split inline: the containing block of its absolute descendants (NNBox.foreignSplit)
            val splitBlock = if (carry != null) positionedSplit(child, el)?.id else null
            if (splitBlock != null) {
                blockContainers++; blockContainerBoxes.add(box); splitBlocks.add(blockContainerBoxes.size to splitBlock)
                cellMarks.add(blockContainerBoxes.size to childBox)
            }
            sync(child, childBox, place, childDefinite)
            if (splitBlock != null) { blockContainers--; blockContainerBoxes.removeAt(blockContainerBoxes.size - 1); splitBlocks.removeAt(splitBlocks.size - 1); cellMarks.removeAt(cellMarks.size - 1) }
            // min-width: auto keeps a flex item at least as wide as its min-content (autoMinimumWidth)
            // (a query container's content gives it no min-content: inline-size containment)
            val absolute = cs[NNProp.position].keyword == "absolute" || cs[NNProp.position].keyword == "fixed"
            val absoluteMinimum = if (absolute) absoluteMinimumWidth(anchors.usedStyle(child, cs), childBox, childBox.placement?.blockWidth ?: Double.NaN) else null
            if (absoluteMinimum != null) {
                NNYogaNative.set(childBox.yoga, 1, 0, absoluteMinimum)
            } else if (cs.display == "table-caption" && cs[NNProp.width] == AUTO && place.inBlockFlow && s.display != "table" && s.display != "inline-table") {
                // a caption outside a table: its anonymous table has no columns, so its width is CAPMIN, the caption's
                // min-content (CSS Tables 3 §3.9.1: max(CAPMIN, min(GRIDMAX = 0, available)); Chrome: two 40 px words on two lines)
                val edges = if (cs[NNProp.boxSizing].keyword == "content-box") NNIntrinsic.horizontalEdges(cs) else 0f
                NNYogaNative.set(childBox.yoga, NNYogaNative.SET_WIDTH, 0, maxOf(0f, NNIntrinsic.minContentWidth(childBox) - edges))
            } else if (flexRow && !absolute && autoMinimumWidth(cs, place)) {
                var minimum = NNIntrinsic.autoMinWidth(childBox, lastContentWidth(box))
                if (place.stretchedHeight && cs[NNProp.width] == AUTO) { // and its ratio's width (resolveRatioMinimums)
                    childBox.ratioContentMinimum = minimum
                    if (!childBox.ratioWidth.isNaN()) minimum = maxOf(minimum, childBox.ratioWidth)
                }
                NNYoga.unshrinkableBasis(cs, place)?.let { minimum = maxOf(minimum, it) }
                NNYogaNative.set(childBox.yoga, 1, 0, minimum)
                val w = cs[NNProp.width]
                if (w is NNStyleValue.Percent || w is NNStyleValue.Lst && w.items.any { it is NNStyleValue.Percent } || cs[NNProp.maxWidth] is NNStyleValue.Percent) { // (re-resolved against the laid-out container: a calc() width too)
                    percentMinimums.add(Triple(childBox, box, minimum))
                }
            } else if (flexRow && !absolute && (cs[NNProp.minWidth].number != null || cs[NNProp.minWidth] == AUTO)) {
                // (a px min-width below the basis: the basis, as above; so with no automatic minimum, a scroll container's)
                val floor = NNYoga.unshrinkableBasis(cs, place)
                if (floor != null && floor > (cs[NNProp.minWidth].number ?: 0.0).toFloat()) NNYogaNative.set(childBox.yoga, 1, 0, floor)
            }
            if (flexRow && !absolute) NNYoga.ungrowableBasis(cs, place)?.let { NNYogaNative.set(childBox.yoga, 9, 0, it) }
            items.add(childBox)
        }

        // an item whose first child is a block: its inside marker is a line of its own above it (the marker is the
        // item's first inline box, wrapped in an anonymous block before the block child: CSS 2.1 §9.2.1.1, Chrome;
        // `list-inside` over loose Markdown lists, `<li><p>…</p></li>`; WPT marker-line-height). iOS: the same flushRun.
        var markerLine = false
        fun flushRun() {
            val markerOnly = markerLine
            markerLine = false
            if (pending.isEmpty() && !markerOnly) return
            // absolute boxes with nothing but collapsible white space around them: block-level children, as before;
            // in a flex or grid container a run of white space only is not rendered, whatever its white-space
            // (Flexbox §4, Grid §6.1: shiki's "\n" between the lines of a `display: grid` <code>)
            val flexOrGrid = isFlex || isGrid
            if ((flexOrGrid || pending.any { isRunAbsolute(it) }) &&
                pending.all { isRunAbsolute(it) || if (flexOrGrid) isWhiteSpaceText(it) else isCollapsibleSpace(it) }) {
                val abs = pending.filter { isRunAbsolute(it) }
                pending.clear(); runParts.clear(); partKeys.clear()
                for (a in abs) { placeBlock(a); a.box?.staticText = null }
                return
            }
            val lone = if (markerOnly) null else loneBlockAtomic(pending)
            if (lone != null && !(items.isEmpty() && !anonymousContent && keepsFirstLine(el))) { pending.clear(); runParts.clear(); partKeys.clear(); placeBlock(lone); return }
            val anon = anonymous.removeFirstOrNull() ?: NNBox(NNBox.Kind.TEXT, el, true, this)
            anon.owner = el
            if (anon.textDirty || box.textDirty || anon.runNodes.size != pending.size || anon.runNodes.indices.any { anon.runNodes[it] !== pending[it] } || anon.runParts != partKeys) {
                val content = NNInlineContent(s, fonts, ::isAtomicInline, startsBlock = items.isEmpty(), element = el) // the block's first line: text-indent
                setInlineMarkers(content)
                if (!isFlex && !isGrid) content.isFloat = ::isRunFloat // (a flex or grid container has no line-clamp: NNComputedStyle.lineClamp)
                content.isAbsolute = ::isRunAbsolute
                content.parts = HashMap(runParts)
                if (items.isEmpty() && !anonymousContent) { // the block's first line
                    setFirstLetter(content, el)
                    content.firstLine = firstLineStyle(el)
                    addMarker(el, s, content)
                }
                for (node in pending) content.append(node)
                anon.text = content.finish()
                anon.text?.document = this // (url() filters on inline boxes)
                anon.runNodes = ArrayList(pending)
                anon.runParts = ArrayList(partKeys)
                anon.textDirty = false
                anon.applyPaint(ANONYMOUS_STYLE)
                dropStale(content)
                syncAtomics(anon, content.atomicElements, content.atomicAlphas)
                anon.runFloats = content.floatElements.withIndex().mapNotNull { (i, f) ->
                    val (fe, offset) = f
                    val cs = fe.style ?: return@mapNotNull null
                    val side = NNFloats.side(cs, s) ?: return@mapNotNull null
                    val b = syncFloat(fe, cs, side)
                    b.inlineAlpha = content.floatAlphas.getOrElse(i) { 1f } // its inline ancestors' opacity
                    b to offset
                }
                anon.runAbsolutes = ArrayList(content.absoluteElements)
            } else {
                syncAtomics(anon, anon.items.mapNotNull { it.owner })
                for ((f, _) in anon.runFloats) {
                    val fe = f.owner ?: continue
                    val cs = fe.style ?: continue
                    NNFloats.side(cs, s)?.let { syncFloat(fe, cs, it) }
                }
            }
            pending.clear(); runParts.clear(); partKeys.clear()
            val text = anon.text
            // the floats met in the run: the container's items (after the text, which places them on its lines)
            val runFloats = anon.runFloats.map { it.first }
            // the absolute boxes met in the run: the container's items, after the text (whose lines place them)
            val runAbsolutes = anon.runAbsolutes
            fun placeAbsolutes(host: NNBox?) {
                for ((e, offset) in runAbsolutes) { placeBlock(e, inlineContainingBlock(e, el)?.id); e.box?.let { it.staticText = host; it.staticOffset = offset } }
            }
            if (text == null) { releaseLater(anon); items.addAll(runFloats); placeAbsolutes(null); return } // collapsible whitespace only: block-level floats
            NNYogaNative.set(anon.yoga, 2, 0, if (isFlex) 1f else 0f)
            val scrollsX = !isFlex && !isGrid && s[NNProp.overflowX].keyword.let { it == "auto" || it == "scroll" }
            NNYogaNative.set(anon.yoga, 1, 0, if (flexRow || scrollsX) text.minContentWidth else Float.NaN)
            items.add(anon)
            items.addAll(runFloats)
            placeAbsolutes(anon)
        }

        // consecutive misparented table parts (white space between them dropped): an anonymous table (NNTable.kt)
        val parts = ArrayList<NNElement>()
        fun flushParts() {
            if (parts.isEmpty()) return
            val table = anonymousTables.removeFirstOrNull() ?: NNBox(NNBox.Kind.TABLE, el, true, this)
            table.owner = el
            val (place, childDefinite) = placement(NNTableSync.anonymousStyle(this, "table", s), s, definiteWidth)
            NNTableSync.syncAnonymousTable(this, el, table, ArrayList(parts), s, place, childDefinite)
            items.add(table)
            parts.clear()
        }
        val children = content ?: layoutChildren(el)
        if (!anonymousContent) numberListItems(el, children)
        for (child in children) {
            if (!isFlex && !isGrid && NNTableSync.misparentedTablePart(child)) { flushRun(); parts.add(child); continue }
            if (parts.isNotEmpty() && isCollapsibleSpace(child)) continue
            flushParts()
            // a flex or grid container's absolute and floated children are items of their own (float does not apply
            // to a flex or grid item: CSS Flexbox §3; iOS's twin)
            if (isSplit(child)) { // one of its inline parts (splitPieces)
                val n = occurrences[child] ?: 0
                occurrences[child] = n + 1
                noteParts(child, n, runParts)
                partKeys.add(n)
                pending.add(child)
                continue
            }
            if (isInlineLevel(child) && !((isFlex || isGrid) && (isRunAbsolute(child) || isRunFloat(child)))) { pending.add(child); continue }
            markerLine = pending.isEmpty() && items.isEmpty() && !anonymousContent && !isFlex && !isGrid && hasInsideMarker(el)
            flushRun()
            placeBlock(child)
        }
        flushParts()
        flushRun()
        for (a in anonymous) releaseLater(a)
        for (a in anonymousTables) releaseLater(a)
        // a box that is no longer an inline-block alone on its line (restyled to a block, or its parent to a flex
        // container) drops its line strut: an outer box's baseline and nesting level read it (NNIntrinsic.lineBaseline)
        for (item in items) if (item.lineStrut != null && (isFlex || isGrid || item.placement?.inlineAlign == null)) {
            item.lineStrut = null
            item.lineBaseline = null // as iOS's line box, which holds the last alignment
        }
        if (!isFlex && !isGrid) {
            val collapsing = NNIntrinsic.collapsing(box, el, s)
            val trim = (s[NNProp.marginTrim].keyword ?: "none").split(' ')
            val adjoins = NNIntrinsic.collapseMargins(items, box, collapsing[0], collapsing[1], collapsing[2], collapsing[3],
                "block" in trim || "block-start" in trim, "block" in trim || "block-end" in trim)
            if (collapsing[3] && adjoins) clampedCollapses.add(box) // decided after layout (no margin: nothing to decide)
            val inline = items.filter { it.placement?.inlineAlign != null }
            if (inline.isNotEmpty()) {
                val strut = NNInlineContent.strut(s, fonts)
                for (item in inline) { // its margins as lengths (auto is 0 on an inline-level box; a percentage: not aligned)
                    val st = item.style
                    val bottom = item.collapsedBottom?.value
                    val top = item.collapsedTop?.value
                    if (st == null || bottom == null || top == null) { item.lineStrut = null; continue }
                    item.lineStrut = strut
                    item.lineMarginTop = top
                    // the margins above the line, as collapseMargins set them
                    item.lineGap = NNYogaNative.styleMargin(item.yoga, NNYogaNative.EDGE_TOP).let { if (it.isNaN()) 0f else it } - top
                    item.lineMarginBottom = bottom
                    lineAlign(item, st, s)
                    item.lineBaseline?.let { last -> // as last aligned: no second layout pass unless its baseline moved
                        NNYogaNative.set(item.yoga, 0, NNYogaNative.EDGE_TOP, NNIntrinsic.lineTop(item, last[0], last[1]))
                        NNYogaNative.set(item.yoga, 0, NNYogaNative.EDGE_BOTTOM, NNIntrinsic.lineBottom(item, last[0], last[1]))
                    }
                    inlineBlocks.add(item)
                }
            }
        }
        box.textDirty = false
        // mix-blend-mode (Compositing 1 §3.2): a stacking context is an isolated group for the boxes that blend inside it
        // (not inside a nested one); the root's group is the canvas
        box.blendsInside = items.any { item ->
            val st = item.style ?: return@any false
            st[NNProp.mixBlendMode].keyword != "normal" ||
                item.blendsInside && !dev.nextnative.render.NNPaint.isStackingContext(st, item.placement?.flexOrGridItem == true, item.animatesStacking)
        }
        // The only child's z-index can change while the clip's own style stays the same.
        if (items.size == 1 && s[NNProp.overflowX].keyword == "clip") box.mark(NNBox.MOUNT_PAINT)
        box.isolatesBlending = box.blendsInside && box.placement?.isRoot != true &&
            dev.nextnative.render.NNPaint.isStackingContext(s, box.placement?.flexOrGridItem == true, box.animatesStacking)
        noteFlexShares(box, items, contentRow)
        // a <button>'s content is centred only when it fits (NNYoga.Placement.centersContent: space-evenly); a group
        // of items is centred as one (`center`, which overflows both ways)
        if (box.placement?.centersContent == true) {
            val lone = items.asSequence().filter { it.isInFlow }.take(2).count() < 2
            NNYogaNative.set(box.yoga, NNYogaNative.SET_JUSTIFY, 0, (if (lone) NNYoga.JUSTIFY_SPACE_EVENLY else NNYoga.JUSTIFY_CENTER).toFloat())
        }
        box.floatSpacer?.let { items.add(it) } // its floats' extent (dom/NNFloats)
        box.setItems(if (isFlex || isGrid) orderModified(items) else items, floatsChanged)
        // a rendered legend sits in the top border, the padding below it (legendPadding); without one, the style's again
        val legend = items.firstOrNull { it.isLegend }
        if (legend != null) {
            NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_TOP, legendPadding(box, s, legend))
            legendBoxes.add(box)
        } else if (legendBoxes.remove(box)) {
            box.legendCut = null
            val p = s[NNProp.paddingTop]
            NNYogaNative.set(box.yoga, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_TOP, (p.number ?: 0.0).toFloat())
            if (p is NNStyleValue.Percent) box.placement = null // (a percentage: the style applied again next time)
        }
        // a line-clamp that reaches into block children (resolveLineClamps)
        if (s.lineClamp > 0 && items.any { !it.isAnonymous }) lineClampBoxes.add(box)
    }

    // MARK: tables (NNTable.kt)

    internal fun tableKind(el: NNElement, display: String): NNBox.Kind? = NNTableSync.kind(this, el, display)
    private fun syncTable(el: NNElement, box: NNBox, s: NNComputedStyle, definiteWidth: Boolean) = NNTableSync.syncTable(this, el, box, s, definiteWidth)
    private fun syncTablePart(el: NNElement, box: NNBox) = NNTableSync.syncTablePart(this, el, box)
    internal fun releaseLater(box: NNBox) {
        if (box.releasing || box.isReleased) return
        box.releasing = true
        released.add(box)
        // its anonymous boxes (inline runs, float spacers, anonymous tables) are its alone and no element's: they go with
        // it. Left registered in NNYogaNative's table, each kept its freed parent (stickyParent) and so every page left:
        // the Shop's views grew ~115 per category visit (iOS frees them with their parent)
        for (item in box.items) if (item.isAnonymous) releaseLater(item)
        box.floatSpacer?.let { if (it.isAnonymous) releaseLater(it) }
        scrollOffsets.remove(box)
        scrollOffsetsX.remove(box)
        scrollDirections.remove(box)
        scrollFlings.remove(box)
    }

    // MARK: invalidation

    /** `<html data-nn-glass>` (NNTreeRenderer) follows `env.glassDrawn`: Reduce Transparency toggled while the app runs
     *  adds or removes it, as the `glass` atom changes (the Swift twin's; Android never draws Liquid Glass). */
    private fun syncGlassAttribute() {
        val html = root ?: return
        if (html.tag != "html" || (html.props["data-nn-glass"] != null) == env.glassDrawn) return
        setProps(html, mapOf("data-nn-glass" to if (env.glassDrawn) NNValue.Str("true") else null))
    }

    /** What an environment change from `old` restyles ([invalidate]). */
    private class EnvChange(val deps: NNStyleDependency, val viewport: Boolean, val keyboard: Boolean, val keyboardOnly: Boolean, val darkFlip: Boolean)

    private fun envChange(old: NNStyleEnv): EnvChange {
        var deps = NNStyleDependency.none
        if (env.dark != old.dark || env.osDark != old.osDark || env.pageScheme != old.pageScheme) deps = deps.union(NNStyleDependency.scheme)
        // (a new device scale: border widths snap to its pixels, NNStyleResolver.snapWidth)
        val viewport = env.deviceKind != old.deviceKind || env.width != old.width || env.height != old.height || env.safeArea != old.safeArea || env.scale != old.scale
        if (viewport) deps = deps.union(NNStyleDependency.viewport)
        if (env.canHover != old.canHover || env.reduceMotion != old.reduceMotion || env.contrastMore != old.contrastMore ||
            env.reduceTransparency != old.reduceTransparency || env.liquidGlass != old.liquidGlass) deps = deps.union(NNStyleDependency.accessibility)
        // env(keyboard-inset-height), env(safe-area-inset-bottom): only the elements that read them
        val keyboard = env.keyboard != old.keyboard || env.covered != old.covered
        val keyboardOnly = env.copy(keyboard = old.keyboard, covered = old.covered) == old // the keyboard alone moved: nothing else re-resolves
        return EnvChange(deps, viewport, keyboard, keyboardOnly, env.dark != old.dark)
    }

    private fun invalidate(old: NNStyleEnv) {
        val change = envChange(old)
        if (env.width != old.width) layoutProjection?.viewportResized() // Motion finishes its layout animations
        if (change.viewport) NNGridCpp.clearCache() // its item measurements
        if (env.deviceKind != old.deviceKind) root?.takeIf { it.tag == "html" }?.let {
            setProps(it, mapOf("data-nn-device" to NNValue.Str(env.deviceKind)))
        }
        if (env.glassDrawn != old.glassDrawn) syncGlassAttribute()
        // (not the trees detachElement parked: styled in the environment they left with, they restyle as they come back
        // if it differs then (reattach). Edge's landing has `color-scheme: dark`, its /login none: each back swipe
        // restyled the whole parked landing as it began, edge-logged-in-2 item 9)
        val skip = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<NNElement, Boolean>())
        for (p in parked) if (p.parent == null && p.parkedEnv != null) collect(p, skip)
        if (change.keyboardOnly) {
            for (el in elements.values) if (el.style?.readsKeyboard == true && el !in skip) el.styleDirty = true
            return setNeedsFlush()
        }
        for (el in elements.values) if (!el.isText && el !in skip) invalidate(el, change)
        setNeedsFlush()
    }

    /** A tree [detachElement] parked comes back in another environment than it left with ([reattach]): what [invalidate]
     *  would have marked in it then. */
    private fun invalidateSubtree(root: NNElement, old: NNStyleEnv) {
        val change = envChange(old)
        fun mark(el: NNElement) {
            if (el.isText) return
            if (change.keyboardOnly) { if (el.style?.readsKeyboard == true) el.styleDirty = true } else invalidate(el, change)
            for (c in el.children) mark(c)
        }
        mark(root)
    }

    private fun invalidate(el: NNElement, change: EnvChange) {
        // vh/vw/env() values can depend on the viewport without conditional entries: re-resolve everything then. So can
        // light-dark() templates (the UA's system colours) by an element's used scheme: a scheme change re-resolves them
        // (the device's appearance, the route's color-scheme meta)
        val schemed = (change.deps.rawValue and NNStyleDependency.scheme.rawValue) != 0 && styles.lightDark
        if (change.darkFlip && el.inlineUsesVars) { updateInlineStyle(el); el.styleDirty = true } // :root vars differ in dark mode
        val r = el.rules
        if (change.viewport || schemed || r == null || (r.dependency.rawValue and change.deps.rawValue) != 0 || (change.keyboard && el.style?.readsKeyboard == true)) el.styleDirty = true
    }

    /** Trees [detachElement] parked, each with the environment it left with (NNElement.parkedEnv). */
    private val parked = java.util.Collections.newSetFromMap(java.util.WeakHashMap<NNElement, Boolean>())

    private fun collect(el: NNElement, into: MutableSet<NNElement>) {
        into.add(el)
        for (c in el.children) collect(c, into)
    }

    /** Bumped by every change of the tree or of its content (the SVG id index is rebuilt after one). */
    internal var mutations = 0
    internal val mutationCount: Int get() = mutations

    /** Inline content of the nearest box changed (text, children, inline styles). */
    internal fun contentChanged(el: NNElement, oldText: String? = null, styleOnly: Boolean = false) {
        mutations++
        // Restyle decides whether the runs changed. Never clear dirt from an earlier edit.
        if (!styleOnly || el.box?.kind != NNBox.Kind.TEXT) {
            val owner = textOwner(el)
            if (oldText == null) owner?.textDirty = true else owner?.changeText(el, oldText)
            el.box?.textDirty = true
        }
        el.detailsContent?.box?.textDirty = true // its body's text (dom/NNDetails)
        el.virtual?.childrenChanged()
        if (NNElement.WRAPPER_TAGS.contains(el.tag)) el.listParent?.virtual?.childrenChanged() // rows inside a wrapper
        val local = if (styleOnly) el.box?.kind == NNBox.Kind.TEXT else oldText != null && textOwner(el)?.kind == NNBox.Kind.TEXT
        markNeedsSync(el)
        attributeTargets = null
        scheduleFlush(local)
    }

    // Clearing placement only invalidates the box itself. The sync walk
    // must also reach it through every reusable ancestor.
    internal fun invalidatePlacement(el: NNElement) {
        val box = el.box ?: return
        box.placement = null
        markNeedsSync(el)
    }

    internal fun markNeedsSync(el: NNElement) {
        var node: NNElement? = el
        while (node != null) {
            node.box?.let {
                it.retainedFlow = false
                it.needsSync = true
            }
            node = node.parent
        }
    }

    /** A decorating box's lines changed: the text of the boxes below it is laid out again (they draw them:
     *  NNInlineContent.propagated). The Swift twin: NNDocument.decorationsChanged.
     *  No line before or after (`none`): it decorates nothing, whatever its decoration colour (`currentcolor`, which follows
     *  `color`), style or thickness. Edge's <body> changes colour as a back swipe brings the landing back over /login:
     *  MAIN laid out all of the landing's text again (edge-backswipe-frame, ledger E-248). */
    internal fun decorationsChanged(el: NNElement, old: NNComputedStyle?, new: NNComputedStyle) { // (internal: host-dom UndecoratedColorChange.kt)
        if (old == null || listOf(NNProp.textDecorationLine, NNProp.textDecorationColor, NNProp.textDecorationStyle, NNProp.textDecorationThickness)
                .none { old[it] != new[it] }) return
        if ((old[NNProp.textDecorationLine].keyword ?: "none") == "none" && (new[NNProp.textDecorationLine].keyword ?: "none") == "none") return
        val below = ArrayList(el.styleChildElements)
        while (below.isNotEmpty()) {
            val d = below.removeAt(below.size - 1)
            d.box?.textDirty = true
            below.addAll(d.styleChildElements)
        }
    }

    /** The box whose inline content includes `el`: its own box, else the nearest ancestor's. */
    private fun textOwner(el: NNElement): NNBox? = boxOwner(el)?.box // (a details' body: its ::details-content box)

    private fun detach(child: NNElement) {
        val parent = child.parent ?: return
        val i = parent.children.indexOfFirst { it === child }
        if (i >= 0) parent.children.removeAt(i)
        child.parent = null
        contentChanged(parent)
    }

    private fun forget(el: NNElement) {
        animationEnds?.forget(el)
        visitedRadios?.remove(el)
        if (elements[el.id] === el) elements.remove(el.id)
        if (tabBars.isNotEmpty()) tabBars.remove(el)
        el.control?.let { if (focusedControl === it) focusedControl = null }
        el.web?.let { it.release(); el.web = null; webIslands-- } // its page goes (main)
        el.override?.let { dev.nextnative.render.NNLottieHost.removed(el); it.release(); el.override = null } // its view goes (main), a Lottie player with it
        el.media?.let { it.release(); el.media = null } // its player goes (main)
        el.virtual?.let { it.free(); el.virtual = null } // pooled rows' boxes
        dropBox(el)
        el.pseudoBefore?.let { dropBox(it) }
        el.pseudoAfter?.let { dropBox(it) }
        el.pseudoBefore = null
        el.pseudoAfter = null
        el.detailsContent?.let { dropBox(it) }
        el.detailsContent = null
        for (c in el.children) forget(c)
    }

    /** A whole-page web island's <body> margin as the app's CSS and its page's runtime CSS give it (island.js `body`,
     *  pageBodyMargin: the page's own margin override off; MUI's CssBaseline `margin: 0` is Emotion's runtime CSS, which
     *  this document never sees), or null. nn-core. */
    private var islandBodyMargin: List<Double>? = null
    /** Its <body> background color (MUI's palette: dark after its mode switch), when not transparent. */
    private var islandBodyBackground: NNColor? = null

    internal fun webIslandBody(margin: List<Double>?, background: String?) {
        val color = background?.let { NNColor.fromCss(it) }
        if (margin == islandBodyMargin && color == islandBodyBackground) return
        islandBodyMargin = margin
        islandBodyBackground = if (margin == null) null else color
        root?.children?.firstOrNull { it.tag == "body" }?.styleDirty = true
        setNeedsFlush()
    }

    /** A web island's page reported new metrics (NNWebIsland): its box restyles, and its siblings when it came or went
     *  for structural selectors. */
    internal fun webIslandChanged(el: NNElement, absent: Boolean) {
        el.styleDirty = true
        val parent = el.parent
        if (el.isAbsentWebIsland != absent && parent != null) {
            el.isAbsentWebIsland = absent
            structureChanged(parent)
        }
        setNeedsFlush()
    }

    /** A web island's page answered the island queries differently (NNWebIslandView `queries`): the :has() of its
     *  ancestors and siblings (shadcn's `has-data-[slot=tabs]:p-0` over a tabs island) and the relations of its later
     *  siblings (`.peer:checked ~ *`) may match differently, as when its content changes natively. */
    internal fun webIslandQueriesChanged(el: NNElement, answers: Map<String, Int>) {
        if (el.islandQueries == answers) return
        el.islandQueries = answers
        el.parent?.let { structureChanged(it) }
        setNeedsFlush()
    }

    /** Children were added or removed ([child], when known: the subtree that came or went): structural selectors of the
     *  siblings and :has() of the ancestors may change. */
    private fun structureChanged(parent: NNElement, child: NNElement? = null) {
        parent.requestStyleWalk()
        val styleParent = if (NNElement.WRAPPER_TAGS.contains(parent.tag)) parent.styleParentElement ?: parent else parent
        // Server lists build and free rows without moving any among all rows (NNVirtualList.buildsChildren); an element
        // list's rows get their styles when they are built, so only the built ones restyle.
        val list = styleParent.virtual
        if (styleParent.hasStructuralChildren && list?.buildsChildren != true) structuralChanged.add(styleParent)
        if (styleParent.hasPositionChildren && list?.buildsChildren != true) positionChanged.add(styleParent)
        hasReadersChanged(parent, child)
    }

    /** Parents whose children moved, came or went since the last flush, with structurally matched children
     *  (`hasStructuralChildren`): marked dirty once per flush instead of O(N) per insert/remove (a 200-card reorder is 199 moves). */
    private val structuralChanged = LinkedHashSet<NNElement>()

    private fun restyleStructuralChildren() {
        for (p in structuralChanged) {
            val list = p.virtual
            if (list?.buildsChildren == true) continue
            for (c in list?.styledRows ?: p.styleChildElements) {
                val d = c.rules?.dependency ?: continue
                if (d.contains(NNStyleDependency.siblings) || d.contains(NNStyleDependency.relatives)) c.styleDirty = true
            }
        }
        structuralChanged.clear()
    }

    /** Parents whose children moved, came or went since the last flush, with children whose descendants read their
     *  position (`hasPositionChildren`): restyled once per flush (a 5,000-row shuffle is 5,000 moves). */
    private val positionChanged = LinkedHashSet<NNElement>()

    /** `el` matched rules reading an ancestor's sibling position (`li:last-child .x`): the ancestors that may be that one
     *  (tag and classes) are flagged, so that their siblings changing restyles `el` (`restylePositionDependents`). */
    private fun markPositionAncestors(el: NNElement, compounds: List<NNSelector.Compound>) {
        var a = el.styleParentElement
        while (a != null) {
            val p: NNElement = a
            if (compounds.any { it.mayMatch(p) }) { // (again after a move: the new parent's flag)
                p.positionDependents = true
                p.styleParentElement?.hasPositionChildren = true
            }
            a = p.styleParentElement
        }
    }

    /** Selectors Level 4 §14 / Blink's sibling invalidation reduced to its scope: after a keyed move (React's
     *  insertBefore of a mounted row), an insert or a removal the old and new neighbours' structural pseudo-classes may
     *  match otherwise, and so the descendants whose rules read them through the row (the store-readiness Todos'
     *  `[li:last-child_&]:border-b-0`). Only the elements with such rules restyle. iOS: NNDocument.swift (lockstep). */
    private fun restylePositionDependents() {
        fun mark(e: NNElement) {
            for (c in e.children) {
                if (c.isText) continue
                if (c.rules?.positionAncestors?.isNotEmpty() == true) c.styleDirty = true
                mark(c)
            }
        }
        for (p in positionChanged) {
            for (c in p.virtual?.styledRows ?: p.styleChildElements) if (c.positionDependents) mark(c)
        }
        positionChanged.clear()
    }

    /** Something below `parent` changed (children, or a prop or state a :has() compound tests): `parent` and its
     *  ancestors with :has() restyle, and the subtrees of group-has-* elements. [subtree]: the one that came or went.
     *  [readsOthers]: the change may be one relationHasOthers' :has() test (a prop or state: one of relationHasOthersProps). */
    private fun hasReadersChanged(parent: NNElement, subtree: NNElement? = null, readsOthers: Boolean = true) {
        var e: NNElement? = parent
        var top: NNElement = parent
        val hasRelations = styles.relationHasClasses
        val others = if (readsOthers) styles.relationHasOthers else emptyList()
        val readers = ArrayList<NNElement>()
        while (e != null) {
            if (e.rules?.dependency?.contains(NNStyleDependency.descendants) == true) e.styleDirty = true
            // group-has-*: a styled element's subtree restyles (an element not styled yet is new, or restyles anyway); a
            // tree being built top-down (no element styled yet) skips the class test at every level of every insert
            if (hasRelations.isNotEmpty() && e.rules != null && e.classList.any { hasRelations.contains(it) }) markSubtreeDirty(e)
            val cur: NNElement = e
            if (others.isNotEmpty() && others.any { it.mayMatch(cur) }) readers.add(cur)
            top = cur
            e = cur.parent
        }
        // a related compound without a class (`html:has([data-launch-sequence]) [data-site-nav]`): its elements' subtrees
        // restyle once the tree holds what came or went and that held what its :has() looks for (a segment with the
        // launch hero parked or put back: Racketshop's navbar stayed `fixed` and its island's burger dark, C-160 / C-197)
        if (readers.isEmpty() || top !== root) return
        if (subtree != null && !holds(subtree, others.flatMap { c -> c.has.map { it.third } })) return
        readers.forEach { markSubtreeDirty(it) }
    }

    /** [el] or an element below it matches one of [compounds]. */
    private fun holds(el: NNElement, compounds: List<NNSelector.Compound>): Boolean {
        val stack = arrayListOf(el)
        while (stack.isNotEmpty()) {
            val e = stack.removeAt(stack.size - 1)
            if (e.isText) continue
            if (compounds.any { it.matches(e) }) return true
            stack.addAll(e.children)
        }
        return false
    }

    /** [el]'s states changed from [before]: the elements whose selectors relate to it through a compound testing a
     *  changed state restyle, in that relation's reach (NNSelector.stateRelations; Blink's and WebKit's invalidation
     *  sets reduced to scopes): `.group:hover .x` its subtree, `:active > .x` its children, `.peer:checked ~ .x` its
     *  later siblings. A class that relations test without a state (Tailwind's class-based `dark:`, `.dark .x`, on
     *  <html>) does not make every press restyle the document. iOS:
     *  NNDocument.swift stateChanged (lockstep). */
    internal fun stateChanged(el: NNElement, before: NNElementState) {
        val changed = before.rawValue xor el.state.rawValue
        for ((states, routes) in styles.invalidation.stateRoutes) {
            if (states.rawValue and changed != 0) invalidateRelated(el, routes)
        }
        if (changed and styles.relationStates.rawValue == 0) return
        var every = 0
        val classes = arrayOfNulls<HashSet<String>>(4)
        val tags = arrayOfNulls<HashSet<String>>(4)
        for ((r, reach) in styles.stateRelations) {
            if (r.states.rawValue and changed == 0 || (r.tag != null && r.tag != el.tag) || !r.classes.all { el.classList.contains(it) }) continue
            for (x in reach) {
                if (x.subjectClass != null) (classes[x.scope] ?: HashSet<String>().also { classes[x.scope] = it }).add(x.subjectClass)
                else if (x.subjectTag != null) (tags[x.scope] ?: HashSet<String>().also { tags[x.scope] = it }).add(x.subjectTag)
                else every = every or (1 shl x.scope)
            }
        }
        // the elements of a scope to restyle: every one, or those with a subject's class or tag
        fun test(scope: Int): ((NNElement) -> Boolean)? {
            if (every and (1 shl scope) != 0) return { true }
            val c = classes[scope]; val t = tags[scope]
            if (c == null && t == null) return null
            return { e -> t?.contains(e.tag) == true || (c != null && e.classList.any { c.contains(it) }) }
        }
        fun mark(e: NNElement, deep: Boolean, test: (NNElement) -> Boolean) {
            if (e.isText) return
            if (test(e)) e.styleDirty = true
            if (deep) for (c in e.children) mark(c, true, test)
        }
        val subtree = test(NNSelector.SCOPE_SUBTREE); val children = test(NNSelector.SCOPE_CHILDREN)
        val siblings = test(NNSelector.SCOPE_SIBLINGS); val siblingSubtrees = test(NNSelector.SCOPE_SIBLING_SUBTREES)
        if (subtree == null && children == null && siblings == null && siblingSubtrees == null) return
        if (subtree != null) for (c in el.children) mark(c, true, subtree)
        if (children != null) for (c in el.styleChildElements) mark(c, false, children)
        if (siblings != null || siblingSubtrees != null) {
            val all = el.styleParentElement?.styleChildElements
            val i = all?.indexOfFirst { it === el } ?: -1
            if (all != null && i >= 0) for (k in i + 1 until all.size) {
                if (siblings != null) mark(all[k], false, siblings)
                if (siblingSubtrees != null) mark(all[k], true, siblingSubtrees)
            }
        }
        setNeedsFlush()
    }

    /** The element's classes or attributes changed: elements whose selectors relate to it (group-*, peer-*) restyle;
     *  `attributes`: an attribute a relation without classes looks at changed (`details[open] > summary`). */
    internal fun relativesChanged(el: NNElement, attributes: Boolean = false) {
        if (!attributes) {
            if (styles.relationClasses.isEmpty()) return
            if (el.className.split(' ', '\t', '\n').none { styles.relationClasses.contains(it) }) return
        }
        markSubtreeDirty(el)
        val siblings = el.styleParentElement?.styleChildElements ?: return
        val i = siblings.indexOfFirst { it === el }
        if (i >= 0) for (k in i + 1 until siblings.size) markSubtreeDirty(siblings[k])
        setNeedsFlush()
    }

    /** A dir=auto (or <bdi>) element at or above [el] takes its direction from its text, which a text change or a child
     *  inserted or removed below it may change: restyle it and its subtree (which inherits it, `:dir()` included). */
    private fun autoDirectionMayChange(el: NNElement?) {
        if (!hasAutoDirection) return
        var p = el
        while (p != null) { if (p.autoDirection) markSubtreeDirty(p); p = p.parent }
    }

    internal fun markSubtreeDirty(el: NNElement) {
        el.styleDirty = true
        for (c in el.children) markSubtreeDirty(c)
    }

    /** The custom properties of an element's style: its inline ones, native's (a positioned popup's), and for <html> /
     *  <body> what islands set on their style (setRootTheme "var"). */
    private fun styleVars(el: NNElement): Map<String, String> {
        val vars = if (el.nativeVars.isEmpty()) el.inlineVars else el.inlineVars + el.nativeVars
        if (el.tag != "html" && el.tag != "body") return vars
        val script = if (el.tag == "html") NNElement.rootVars else NNElement.bodyVars
        return if (script.isEmpty()) vars else vars + script
    }

    /** <html>'s / <body>'s own custom properties as declared now (their rules, inline style and what islands set on it:
     *  setRootTheme "var"), <body>'s over <html>'s; null before the element was styled. (A switch cleared the elements'
     *  rule sets for the restyle it schedules: matched again here.) */
    private fun rootDeclaredVars(el: NNElement): Map<String, String>? {
        if (el.style == null) return null
        val rules = el.rules ?: styles.rules(el.tag, el.className, el.styleParentElement?.className ?: "", el.parent?.childAncestorClasses ?: emptyList())
        val inline = if (el.nativeDecls.isEmpty()) el.inlineDecls else el.inlineDecls + el.nativeDecls
        val own = NNStyleResolver.specified(rules, inline, styleVars(el), env, el.styleState, el, uaEntries = styles.uaEntries,
            importantEntries = styles.importantEntries).vars
        val html = el.styleParentElement
        if (el.tag != "body" || html == null || html.tag != "html") return own
        val up = rootDeclaredVars(html) ?: return own
        return up + own
    }

    /** `getComputedStyle(el).getPropertyValue(name)` (NNFormsBridge "customProperty"): NNStyleTable.customVar, but an
     *  element-local one (`@property … inherits: false`: Tailwind's `--tw-shadow`, `--tw-ring-color`) is the element's
     *  own declared value (its cascade run again for it: computed styles keep no element-local vars), var()s
     *  substituted, else its initial value. <html> / <body>: their own declarations as they are now, what islands set
     *  on their style included (a read right after `setProperty` / `removeProperty`, before the restyle it schedules:
     *  Chrome computes the new value; rootDeclaredVars). iOS: NNDocument.swift customProperty (lockstep). */
    fun customProperty(el: NNElement, name: String): String {
        if (el.tag == "html" || el.tag == "body") {
            val own = rootDeclaredVars(el)
            if (own != null) {
                // a root var computed on <html> from one a script set (`--color-primary: var(--primary)`) as its template
                val v = own[name] ?: (if (name in styles.rootTemplates) styles.rootVar(name, env.dark) else null)
                    ?: return styles.customVar(name, null, env.dark)
                val lookup = { n: String -> own[n] ?: styles.rootVar(n, env.dark) }
                val text = NNCSSText.substitute(v, { n -> if (n == name) null else lookup(n) }, styles.initialVars) ?: return ""
                return styles.registered(name, text.trim())
            }
        }
        val s = el.style
        val rules = el.rules
        if (name !in styles.localVars || s == null || rules == null) return styles.customVar(name, s?.inheritedVars, env.dark)
        val vars = if (el.nativeVars.isEmpty()) el.inlineVars else el.inlineVars + el.nativeVars
        val inline = if (el.nativeDecls.isEmpty()) el.inlineDecls else el.inlineDecls + el.nativeDecls
        val own = NNStyleResolver.specified(rules, inline, vars, env, el.styleState, el, uaEntries = styles.uaEntries,
            importantEntries = styles.importantEntries).vars
        val v = own[name] ?: return styles.customVar(name, s.inheritedVars, env.dark)
        val lookup = { n: String -> own[n] ?: s.inheritedVars[n] ?: styles.rootVar(n, env.dark) }
        val text = NNCSSText.substitute(v, { n -> if (n == name) null else lookup(n) }, styles.initialVars) ?: return ""
        return styles.registered(name, text.trim())
    }

    /** Custom properties set at run time (an inline style's, a script's on <html> / <body>): the table switches what reads
     *  them to templates the first time (NNStyleTable.scriptVar); then every document styling with it restyles, inline
     *  styles' var()s included (they had the build's values substituted). */
    internal fun scriptVarsSet(names: Iterable<String>): Boolean {
        var changed = false
        for (name in names) if (styles.scriptVar(name)) changed = true
        if (!changed) return false
        for (ref in live.toList()) {
            val document = ref.get() ?: continue
            if (document.styles !== styles) continue
            for (el in document.elements.values.toList()) {
                if (el.isText) continue
                if (el.inlineUsesVars) document.updateInlineStyle(el)
                el.rules = null
                el.styleDirty = true
            }
            document.setNeedsFlush()
        }
        return true
    }

    /** The `style` prop's declarations (applied after the class entries), `--native-*` and other custom properties,
     *  plus `hidden`. `var(--x)` in a value reads the `:root` custom property (`background: "var(--popover)"`), light
     *  or dark (as the iOS document does). */
    private fun updateInlineStyle(el: NNElement) {
        val decls = ArrayList<NNDecl>()
        el.inlineNative = emptyMap()
        el.inlineVars = emptyMap()
        el.inlineUsesVars = false
        val style = el.props["style"]?.obj
        if (style != null) {
            val raw = LinkedHashMap<String, Any?>()
            for ((k, v) in style) json(v)?.let { raw[k] = it }
            // runtime keyframes (the Motion shim's animations): defined before the element's animation reads them
            (raw.remove("\$keyframes") as? String)?.let { styles.defineKeyframes(it) }
            for ((k, v) in raw.entries.toList()) {
                if (v !is String || !v.contains("var(")) continue
                el.inlineUsesVars = true
                // a color or SVG property keeps all of them for the resolver, as a presentation attribute: it falls back to
                // :root's, so an ancestor's `--c` wins over :root's (`style={{ fill: "var(--c)" }}`)
                if (NNInlineStyle.keepsRootVars(k)) continue
                // a custom property or a composed value keeps its other vars for the resolver (the element's own and
                // inherited custom properties)
                // (keepsVars: one property's text, the background longhands' layer lists among them); so does a shorthand
                // (`border: "1px solid var(--c)"`, `borderColor: "var(--c)"` with `--c` set inline or by an ancestor:
                // css-small-leftovers (c)), expanded per element by the resolver (NNInlineStyle.decls)
                // (and one reading a custom property set at run time: NNStyleTable.scriptVar)
                val late = k.startsWith("--") || NNProp.byName[k]?.any { it.isComposed } == true || NNInlineStyle.keepsVars(k) ||
                    NNCSSText.shorthandTargets[k] != null || (NNProp.byName[k]?.size ?: 0) > 1 || styles.readsLiveVar(v)
                raw[k] = styles.substituteRootVars(v, env.dark, keepUnknown = late)
            }
            decls.addAll(NNInlineStyle.decls(raw, styles.fonts, rootRem))
            if (!usesCounters && decls.any { it.prop == NNProp.counterReset || it.prop == NNProp.counterIncrement || it.prop == NNProp.counterSet }) {
                usesCounters = true
            }
            el.inlineNative = NNInlineStyle.native(raw)
            el.inlineVars = NNInlineStyle.vars(raw)
        }
        // Keep inherited markup options distinct from the legacy CSS cascade.
        for ((key, value) in el.props) {
            when (key) {
                "data-native-haptic", "data-native-control", "data-native-picker-style" ->
                    value.string?.let { el.inlineNative = el.inlineNative + (key to it) }
                "data-nn-refresh" -> el.inlineNative = el.inlineNative + (NNNativeStyle.REFRESH to "auto")
            }
        }
        if (el.props["hidden"]?.bool == true) decls.add(NNDecl(NNProp.display, NONE))
        el.inlineDecls = decls
        if (!NNInlineStyle.isSVG(el.tag)) { // `dir="rtl|ltr"` maps to `direction` (HTML §15.3.6, a presentational hint); `auto` (and <bdi>) by its text
            val dir = el.props["dir"]?.string?.lowercase()
            el.presentationDecls = if (dir == "rtl" || dir == "ltr") listOf(NNDecl(NNProp.direction, NNStyleValue.Keyword(dir))) else emptyList()
            // the width and height attributes map to `width` / `height` below every author rule (HTML §15.4.3, Chrome's
            // dimension hints), an `<img>`'s and a `<video>`'s, and to `aspect-ratio: auto w / h`, whose `auto` takes the
            // picture's own ratio once read (layoutNatural): `width: 200px` on 120 × 60 attributes is 200 × 60,
            // `max-width: 100%` clamps the width and keeps the height, `height: auto` takes the file's ratio
            if (el.tag == "img" || el.tag == "video") {
                val hints = listOf("width" to NNProp.width, "height" to NNProp.height).mapNotNull { (k, p) -> number(el.props[k])?.let { NNDecl(p, NNStyleValue.Num(it.toDouble())) } }
                if (hints.isNotEmpty()) el.presentationDecls = el.presentationDecls + hints
            }
            if (el.tag in TABLE_PARTS) tableHints(el.props).let { if (it.isNotEmpty()) el.presentationDecls = el.presentationDecls + it }
            else if (el.tag == "table") tableBorder(el.props["border"])?.let { el.presentationDecls = el.presentationDecls + tableBorderHints(it) }
            if (el.tag == "font") NNInlineStyle.legacyFontSize(el.props["size"])?.let { el.presentationDecls = el.presentationDecls + NNDecl(NNProp.fontSize, NNStyleValue.Num(it)) }
            el.autoDirection = dev.nextnative.text.NNBidi.isAuto(el.tag, dir)
            if (el.autoDirection) hasAutoDirection = true
        }
        if (NNInlineStyle.isSVG(el.tag)) { // SVG presentation attributes (dom/NNSVG)
            val raw = HashMap<String, Any?>()
            for ((k, v) in el.props) {
                if (k == "style" || k == "className" || k == "children") continue
                val j = json(v)
                if (j !is String && j !is Number) continue
                raw[k] = j
                if (j is String && j.contains("var(")) el.inlineUsesVars = true // resolved with the element's custom properties (NNInlineStyle.presentation)
            }
            el.presentationDecls = if (raw.isEmpty() && el.tag == "svg") emptyList() else NNInlineStyle.presentation(raw, el.tag, styles.fonts) // an svg's: by its place (svgPresentation)
        }
        // after the element's own state is set; again for itself when it reads one it sets (not in `elements` yet)
        if (el.inlineVars.isNotEmpty() && scriptVarsSet(el.inlineVars.keys) && el.inlineUsesVars) updateInlineStyle(el)
    }

    /** An element's presentation declarations, with an svg's that depend on its place in the tree (known at the cascade,
     *  not when its props are read): a nested svg takes `transform-origin: 0 0` (the UA sheet's
     *  `*:not(foreignObject) > svg`), the outermost one its `transform` attribute as its box's `transform` (SVG 2 §8.5;
     *  inside a drawing the builder applies the attribute). */
    internal fun svgPresentation(el: NNElement): List<NNDecl> {
        // dir=auto: the direction of its text, found when it is styled (NNBidi.autoDirection)
        if (el.autoDirection) dev.nextnative.text.NNBidi.autoDirection(el)?.let { return listOf(NNDecl(NNProp.direction, NNStyleValue.Keyword(it))) }
        if (el.tag != "svg") return el.presentationDecls
        val p = el.parent
        if (p != null && NNInlineStyle.isSVG(p.tag) && p.tag != "foreignObject") return listOf(NNInlineStyle.svgOrigin) + el.presentationDecls
        val t = el.props["transform"]?.string ?: return el.presentationDecls
        val v = FloatArray(9).also { NNSVG.transform(t).getValues(it) }
        val m = listOf(v[android.graphics.Matrix.MSCALE_X], v[android.graphics.Matrix.MSKEW_Y], v[android.graphics.Matrix.MSKEW_X],
            v[android.graphics.Matrix.MSCALE_Y], v[android.graphics.Matrix.MTRANS_X], v[android.graphics.Matrix.MTRANS_Y]).map { NNStyleValue.Num(it.toDouble()) }
        return listOf(NNDecl(NNProp.transform, NNStyleValue.Lst(listOf(NNStyleValue.Lst(listOf<NNStyleValue>(NNStyleValue.Keyword("matrix")) + m))))) + el.presentationDecls
    }

    /** The font size of this tree's <html>, which its rem lengths are of: the table's `rem` while it flushes (the
     *  documents of one table can have different roots: a route's sheet or a script setting <html>'s size); the table's
     *  own until <html> computes another (a table with runtime rem) and always with a folded table. Swift twin:
     *  NNDocument.rootRem. */
    internal var rootRem: Double = styles.rem
        private set
    /** The initial font size this tree was last restyled at ([applyTextScale]; documents of one table each restyle). */
    private var styledMedium = 16.0

    init {
        live.add(java.lang.ref.WeakReference(this))
        if (documentEndMask != 0) endListeners(null, documentEndMask)
        styles.fontUnits = { f, size, weight, italic, adjust -> fonts.units(f, size, weight, italic, adjust) }
        applyTextScale()
    }

    /** The text-scale opt-in (`<meta name="text-scale" content="scale">`, NNStyleTable.textScale): the initial font size
     *  (`medium`: the root's, rem's when <html> sets none, em's above it) is round(16 × the OS font scale), as Chrome on
     *  Android makes it; px stays px. Without the opt-in the OS font
     *  size changes nothing in the page, as there. */
    private fun applyTextScale() {
        if (!styles.textScale) return
        val medium = Math.round(16 * fontScale).toDouble()
        styles.medium = medium
        if (styledMedium == medium) return // (the table is shared: another document may have set it already)
        styledMedium = medium
        for (el in elements.values) if (!el.isText) el.styleDirty = true
        setNeedsFlush()
    }

    companion object {
        /** [releaseTap]'s minimum pressed time (iOS: NNDocument.minimumActive). */
        const val MINIMUM_ACTIVE_NS = 150_000_000L
        /** The folded-rem warning was logged ([rootFontChanged]). */
        private var reportedRootFont = false
        /** Configuration.fontScale (MainActivity): the text-scale opt-in's initial font size ([applyTextScale]). */
        @Volatile private var fontScale = 1f

        /** The OS font size changed (MainActivity, posted to nn-core): documents of a table with the text-scale opt-in
         *  restyle at the new initial size, live, as a Chrome tab in the foreground does. */
        fun textScale(scale: Float) {
            if (scale == fontScale) return
            fontScale = scale
            live.removeAll { it.get() == null }
            for (ref in live) ref.get()?.applyTextScale()
        }
        /** One serial per dispatched bubbling event (`$nnEvent`), across documents as iOS's static counter: every page
         *  is a document of its own, and one JS runtime serves them all (islands run an event's whole path on its first
         *  call, so a per-document count made a new page's first event the previous page's last: its Link stayed
         *  prevented and did not navigate; router-details). */
        private val eventSerial = java.util.concurrent.atomic.AtomicInteger()
        // The JS runtime and NNIslands.lookup address nodes across all pages in a stack.
        private val nextNativeId = java.util.concurrent.atomic.AtomicInteger()

        /** Probe (`--ez NNFlushTrace true`): each top-level flush's duration on nn-core, logged as `NNFlush ms=…`. */
        @JvmField @Volatile var flushTrace = false
        private val live = ArrayList<java.lang.ref.WeakReference<NNDocument>>()
        private var documentEndMask = 0
        internal fun endListenersChanged(events: Set<String>) {
            val mask = (if ("onAnimationEnd" in events) 1 else 0) or (if ("onTransitionEnd" in events) 2 else 0)
            if (mask == documentEndMask) return
            documentEndMask = mask
            for (ref in live) ref.get()?.endListeners(null, mask)
        }

        /** Run-time stylesheets changed the entries of [styles] (NNStyleTable.setRuntimeSheets: a `<style>` an island's
         *  script inserted): every document styling with it restyles in place, as for a script's custom property. iOS:
         *  NNDocument.runtimeSheetsChanged. */
        fun runtimeSheetsChanged(styles: NNStyleTable) {
            for (ref in live.toList()) {
                val document = ref.get() ?: continue
                if (document.styles !== styles) continue
                for (el in document.elements.values.toList()) {
                    if (el.isText) continue
                    // inline var()s: a custom property the sheets declare may have switched to a template (scriptVar)
                    if (el.inlineUsesVars) document.updateInlineStyle(el)
                    el.rules = null
                    el.styleDirty = true
                }
                document.setNeedsFlush()
            }
        }
        /** Called at each layout pass (false) and scroll (true; nn-core) while islands observe geometry (NNWebBridge "layout"). */
        var layoutObserver: ((Boolean) -> Unit)? = null
        /** The page scrolled (`end` false) or came to rest (`end`): the window's scroll and scrollend events
         *  (js/NNWebBridge "scroll"). Set only while a page scroll listener exists (the last one removed clears it:
         *  NNWebBridge "unobserve"); main reads it to watch for the end.
         *  iOS: NNScreenController.pageScrolled. */
        @Volatile var pageScrollObserver: ((NNDocument, Boolean) -> Unit)? = null
        private val TABLE_PARTS = setOf("td", "th", "tr", "thead", "tbody", "tfoot")
        private val TABLE_ALIGN = mapOf("left" to "left", "right" to "right", "center" to "center", "middle" to "center", "justify" to "justify")

        /** HTML §15.3.8's table hints that GFM tables use (`| ---: |` in MDX: `<td align="right">`): `align` on cells, rows
         *  and row groups is `text-align`, `valign` is `vertical-align` (the other table attributes are not mapped:
         *). iOS: NNDocument.tableHints. */
        internal fun tableHints(props: Map<String, NNValue>): List<NNDecl> {
            val out = ArrayList<NNDecl>(2)
            TABLE_ALIGN[props["align"]?.string?.lowercase()]?.let { out.add(NNDecl(NNProp.textAlign, NNStyleValue.Keyword(it))) }
            (props["vAlign"] ?: props["valign"])?.string?.lowercase()?.takeIf { it in setOf("top", "middle", "bottom", "baseline") }
                ?.let { out.add(NNDecl(NNProp.verticalAlign, NNStyleValue.Keyword(it))) }
            return out
        }
        /** A `<table border>`'s width in px (HTML §15.3.8): the attribute parsed by the rules for non-negative integers
         *  (§2.3.4.2: leading whitespace, a `+`, the digits up to the first other character), 1 when that fails (`border`,
         *  `border="yes"`, `border={-1}`); null without the attribute. iOS: NNDocument.tableBorder. */
        internal fun tableBorder(v: NNValue?): Double? = when (v) {
            is NNValue.Number -> if (v.value >= 0 && v.value.isFinite()) kotlin.math.floor(v.value) else 1.0
            is NNValue.Bool -> if (v.value) 1.0 else null
            is NNValue.Str -> {
                var t = v.value.trimStart { it in " \t\n\r\u000C" }
                if (t.startsWith("+")) t = t.substring(1)
                val digits = t.takeWhile { it in '0'..'9' }
                if (digits.isEmpty()) 1.0 else digits.toDoubleOrNull() ?: 1.0
            }
            else -> null
        }
        /** The table's border hints: its four widths, and unless the width is 0 `border-style: outset` in the table's own
         *  `color` (Blink's hint: not the UA sheet's gray; Chrome 158 draws `<table border>` under a `color: green;
         *  border-color: orange` parent green, and a `color: blue` table under a red parent blue). Its cells' `1px inset` is
         *  the UA sheet's `table[border]:not([border="0"]) > tr > td` rule (compiler/styles/ua.ts), inheriting that colour. */
        internal fun tableBorderHints(px: Double): List<NNDecl> {
            val widths = listOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth).map { NNDecl(it, NNStyleValue.Num(px)) }
            if (px == 0.0) return widths
            return widths + NNProp.borderStyles.map { NNDecl(it, NNStyleValue.Keyword("outset")) } +
                listOf(NNProp.borderTopColor, NNProp.borderRightColor, NNProp.borderBottomColor, NNProp.borderLeftColor).map { NNDecl(it, NNStyleValue.Keyword("currentColor")) }
        }
        private val BLOCK_CONTAINERS = setOf("block", "inline-block", "list-item", "flow-root", "table-cell", "table-caption")

        /** An island holds a scroll lock on <body> or <html> (setRootTheme "scroll-lock"): the page takes no drags. */
        @Volatile var scrollLocked = false
        /** A finger is on the shown page (main: NNPageScrollView): its content changes are not anchored meanwhile. */
        @Volatile var pageTouched = false

        /** The theme on <html> (the next-themes shim, src/runtime/shims/next-themes.js; `document.documentElement` in
         *  islands, runtime/web/document.js): `attribute` "class" sets the class list (`.dark { --vars }`, `dark:` variants
         *  as `.dark *`), another attribute (`data-theme`, `data-mantine-color-scheme`) gets the value ("" removes it).
         *  App-wide, as the web's documentElement: every screen restyles. `style` (next-themes' `color-scheme: dark`) has
         *  no native effect (the property is not converted; on iOS web islands' pages take it). "scroll-lock": an island
         *  holds `overflow: hidden` on <body> or <html> (runtime/web/document.js lockStyle): the page takes no drags
         *  (NNPageScrollView) until it lets go or a navigation shows a page (NNIslands.routeChanged); no restyle. nn-core only. */
        fun setRootTheme(attribute: String, value: String) {
            if (attribute == "scroll-lock") { scrollLocked = value.isNotEmpty(); return }
            // "var <name>" / "body-var <name>": a custom property islands set on <html>'s or <body>'s style (document-lite's
            // `style.setProperty("--primary", v)`, removeProperty: ""), as an inline style's: the table's entries reading it
            // switch to templates the first time (scriptVarsSet), and the page restyles (Chrome restyles the root's
            // subtree for an inherited custom property)
            if (attribute.startsWith("var ") || attribute.startsWith("body-var ")) {
                val body = attribute.startsWith("body-")
                val name = attribute.substring(attribute.indexOf(' ') + 1)
                val new = value.ifEmpty { null }
                if ((if (body) NNElement.bodyVars[name] else NNElement.rootVars[name]) == new) return
                val set = if (body) NNElement.bodyVars else NNElement.rootVars
                val next = if (new == null) set - name else set + (name to new)
                if (body) NNElement.bodyVars = next else NNElement.rootVars = next
                live.removeAll { it.get() == null }
                for (ref in live.toList()) {
                    val document = ref.get() ?: continue
                    document.scriptVarsSet(listOf(name))
                    for (el in document.elements.values) if (el.tag == (if (body) "body" else "html")) document.markSubtreeDirty(el)
                    document.setNeedsFlush()
                }
                return
            }
            dev.nextnative.js.NNRootTheme.set(attribute, value) // the next launch's first frame
            val space = attribute.indexOf(' ')
            // "html <name>" / "body <name>": an attribute islands set on <html> or <body> (document-lite's setAttribute,
            // runtime/web/document.js attributeSync): "=" + its value ("=" alone: the empty value, which `[data-x]`
            // matches), "" removes it
            if (space > 0) {
                val name = attribute.substring(space + 1)
                val new = if (value.startsWith("=")) value.substring(1) else null
                if (attribute.startsWith("body ")) {
                    if (NNElement.bodyAttributes[name] == new) return
                    NNElement.bodyAttributes = if (new == null) NNElement.bodyAttributes - name else NNElement.bodyAttributes + (name to new)
                } else {
                    if (NNElement.rootAttributes[name] == new) return
                    NNElement.rootAttributes = if (new == null) NNElement.rootAttributes - name else NNElement.rootAttributes + (name to new)
                }
            // "body-class": the classes islands add to <body> (`document.body.classList`), restyled the same way
            } else if (attribute == "body-class") {
                val classes = NNStyleTable.classNames(value)
                if (classes == NNElement.bodyClasses) return
                NNElement.bodyClasses = classes
            } else if (attribute == "class") {
                val classes = NNStyleTable.classNames(value)
                if (classes == NNElement.rootClasses) return
                NNElement.rootClasses = classes
            } else {
                val new = value.ifEmpty { null }
                if (NNElement.rootAttributes[attribute] == new) return
                NNElement.rootAttributes = if (new == null) NNElement.rootAttributes - attribute else NNElement.rootAttributes + (attribute to new)
            }
            live.removeAll { it.get() == null }
            // "style": the style attribute a script wrote on <html> (next-themes' `color-scheme: dark`): its `color-scheme`
            // declares on <html> as its inline style's would (NNElement.rootDecls): the used scheme (the canvas,
            // CanvasText, light-dark(), form controls' system colours) follows it as for a stylesheet's; only <html>'s
            // subtree restyles. Web islands' pages take the whole attribute (NNWebIsland.sync)
            if (attribute == "style") {
                val decls = rootStyleDecls(value)
                val changed = decls != NNElement.rootDecls
                NNElement.rootDecls = decls
                for (ref in live) ref.get()?.let { document ->
                    if (changed) for (el in document.elements.values) if (el.tag == "html") document.markSubtreeDirty(el)
                    if (changed || document.webIslands > 0) document.setNeedsFlush()
                }
                return
            }
            for (ref in live) {
                val document = ref.get() ?: continue
                for (el in document.elements.values) if (el.tag == "html" || el.tag == "body") el.rules = null
                document.root?.let { document.markSubtreeDirty(it) }
                document.env = document.env // dark mode themed on <html>: the scheme follows it
                document.setNeedsFlush()
            }
        }

        /** The declarations of a style attribute a script set on <html> that native takes: its last `color-scheme`, and
         *  its last `font-size` (`documentElement.style.fontSize`: what rem is of, NNDocument.rootFontChanged). */
        internal fun rootStyleDecls(style: String): List<NNDecl> {
            fun last(name: String) = style.split(';').asReversed().firstNotNullOfOrNull { d ->
                val colon = d.indexOf(':')
                if (colon < 0 || NNSwift.trimWhitespaces(d.substring(0, colon)).lowercase() != name) null
                else NNSwift.trimWhitespaces(d.substring(colon + 1))
            }
            return (last("color-scheme")?.let { NNInlineStyle.decls("colorScheme", it, emptyMap()) } ?: emptyList()) +
                (last("font-size")?.let { NNInlineStyle.decls("fontSize", it, emptyMap()) } ?: emptyList())
        }

        const val HANDLED = 1
        const val STOP_PROPAGATION = 2
        const val PREVENT_DEFAULT = 4
        /** Virtual lists on (default) or off, e.g. as a measurement baseline (`--ez NNVirtualization false`). */
        @JvmField @Volatile var virtualization = true
        /** How far a virtual list builds rows beyond the visible ones, in screens: ahead in the scroll direction and
         *  behind it. Rows reach main a frame or two after the scroll that needs them, so this is more than iOS's 1 / 0.5. */
        const val WINDOW_AHEAD = 1.5
        const val WINDOW_BEHIND = 0.75
        /** nn-core time per turn for rows beyond the visible ones (visible rows are always built): a transaction follows
         *  each turn, so a long fill reaches main in slices. */
        const val FILL_BUDGET_NS = 6_000_000L
        private val PRESS = NNElementState.hover.union(NNElementState.active)
        private val SCHEME = Regex("^[a-zA-Z][a-zA-Z0-9+.-]*:")
        private val CONTENTS = NNStyleValue.Keyword("contents")
        private val VISIBLE = NNStyleValue.Keyword("visible")
        private val BLOCK = NNStyleValue.Keyword("block")
        private val NONE = NNStyleValue.Keyword("none")
        private val AUTO = NNStyleValue.Keyword("auto")
        private val ZERO = NNStyleValue.Num(0.0)
        private val FULL = NNStyleValue.Percent(100.0)
        private val FIT_CONTENT = NNStyleValue.Keyword("fit-content")
        private val MAX_CONTENT = NNStyleValue.Keyword("max-content")
        private val MIN_CONTENT = NNStyleValue.Keyword("min-content")
        /** Anonymous boxes paint nothing of their own. */
        private val ANONYMOUS_STYLE: NNComputedStyle = NNComputedStyle.initial.also { it[NNProp.display] = BLOCK }

        /** Plain JSON-like value (for parsers that take Foundation-style objects). */
        fun json(v: NNValue): Any? = when (v) {
            is NNValue.Null, is NNValue.Undefined, is NNValue.Nodes, is NNValue.Tagged -> null
            is NNValue.Bool -> v.value
            is NNValue.Number -> v.value
            is NNValue.Str -> v.value
            is NNValue.Arr -> v.items.mapNotNull { json(it) }
            is NNValue.Obj -> LinkedHashMap<String, Any?>().also { m -> for ((k, x) in v.members) json(x)?.let { m[k] = it } }
        }
    }
}

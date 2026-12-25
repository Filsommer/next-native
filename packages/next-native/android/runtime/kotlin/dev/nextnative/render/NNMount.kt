// Mount transactions: nn-core lays a document out and records, per box that changed,
// what main must do to its view: create it, set its paint, frame, transform and gradient, set its children, draw new
// text or a vector, show an image. Main applies one transaction in one frame. Everything a transaction carries is
// immutable (or never changed again by nn-core), so main reads it without locks.

package dev.nextnative.render

import android.content.Context
import android.view.View
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNStickySpec
import dev.nextnative.style.NNColor
import dev.nextnative.text.NNTextLayout

/** NNBoxView.setFrame's host shift of a box in its parent's view (not re-hosted). */
private val NOT_HOSTED = IntArray(2)

class NNMountOp(@JvmField val box: NNBox) {
    @JvmField var paint: NNPaint? = null
    /** With the paint: the view takes every touch (an overlay's backdrop: the page below does not scroll). */
    @JvmField var takesTouches = false
    /** left, top, right, bottom in px relative to the parent view's content. */
    @JvmField var frame: IntArray? = null
    /** With the frame of a re-hosted box (dom/NNStacking): its paint host's offset in it, px; no layout move (a drag). */
    @JvmField var hostShift: IntArray? = null
    /** Scrollable content size in px. */
    @JvmField var extent: IntArray? = null
    /** With the frame: a fieldset's legend cut (NNBox.legendCut). */
    @JvmField var legendCut: FloatArray? = null
    @JvmField var geometry = false
    @JvmField var matrix: FloatArray? = null
    /** A preserve-3d box hiding its back (NNTransform.hidesOwnPainting): its own painting is not drawn, its children are. */
    @JvmField var hidesOwnPainting = false
    @JvmField var gradient: NNBackgroundDraw? = null
    @JvmField var mask: NNBackgroundDraw? = null
    @JvmField var children: Array<NNBox>? = null
    /** The children are a virtual list's rows: their order among the views does not matter (no reordering). */
    @JvmField var unordered = false
    @JvmField var content = false
    @JvmField var text: NNTextLayout.Laid? = null
    @JvmField var textLeft = 0f
    @JvmField var textTop = 0f
    @JvmField var vector: NNVector? = null
    /** The vector rasterized at the content box's size (null: draw the paths). */
    @JvmField var vectorBitmap: android.graphics.Bitmap? = null
    @JvmField var image: String? = null
    /** A `<video>`/`<audio>`'s element state (render/NNMedia): its view shows the player's frames and controls. */
    @JvmField var media: NNMedia? = null
    /** Padding + border in px (left, top, right, bottom): where replaced content draws. */
    @JvmField var contentInsets: FloatArray? = null
    /** Form controls: what the widget shows (forms/NNControl). */
    @JvmField var control: dev.nextnative.forms.NNControlSpec? = null
    /** Web islands: what the page shows (web/NNWebIsland). */
    @JvmField var web: dev.nextnative.web.NNWebSpec? = null
    /** Overrides: the app's view and its props (render/NNOverride). */
    @JvmField var override: NNOverrideSpec? = null
    /** CSS keyframe animations of the box, sampled for main (render/NNAnimator); set with the geometry. */
    @JvmField var animations: dev.nextnative.dom.NNAnimationSet? = null
    /** A list item's outside marker (dom/NNListMarker), with `markerSet`: null removes it. */
    @JvmField internal var marker: dev.nextnative.dom.NNMarkerDraw? = null
    @JvmField var markerSet = false
    /** url() references of SVG resources built for the box's size (render/NNSVGBoxEffects), with `svgEffectsSet`. */
    @JvmField var svgEffects: NNSVGBoxEffects? = null
    @JvmField var svgEffectsSet = false
    /** Transitions started, resampled or cancelled by this flush, per kind (dom/NNAnimations.transitions); null: none. */
    @JvmField var transitions: Array<dev.nextnative.dom.NNTrack?>? = null
    /** Motion's layout animation over the box (dom/NNLayoutProjection), with `layoutTrackSet`: null ends it. */
    @JvmField var layoutTrack: dev.nextnative.dom.NNLayoutTrack? = null
    @JvmField var layoutTrackSet = false
    /** Motion's drag of the box's element (dom/NNDrag), with `dragSet`: null ends it. */
    @JvmField var drag: dev.nextnative.dom.NNDragSpec? = null
    @JvmField var dragSet = false
}

/** A scroll box's pull-to-refresh: the element id its pull dispatches `refresh` to, the spinner colour (ARGB; null: the
 *  system's). */
class NNPullBox(val box: NNBox, val owner: Int, val tint: Int?)

class NNMountTransaction(
    val ops: List<NNMountOp>,
    /** The page's root box (null: nothing to show). */
    val root: NNBox?,
    /** The viewport-sized root of `position: fixed` boxes and its children. */
    val fixedRoot: NNBox,
    val fixedChildren: Array<NNBox>,
    /** Page content size, px. */
    val contentWidth: Int,
    val contentHeight: Int,
    val sticky: List<NNStickySpec>,
    /** The CSS canvas color (window background). */
    val canvas: NNColor?,
    /** `<html>`'s computed `color-scheme` (`dark`, `light`, `light dark`, `normal`): overrides OS scheme for theme-color. */
    val rootColorScheme: String? = null,
    /** The root element's scrollbars hidden (NNComputedStyle.hidesScrollbars): the page's scrollbar hidden. */
    val hidesPageScrollbar: Boolean = false,
    /** `--native-scroll-edge` on <body> (else <html>; SPEC §10.5): `soft` / `hard` draw an edge under the status bar once
     *  content scrolls under it (app/NNScreenView.scrollEdge); null: unset. */
    val scrollEdge: String? = null,
    /** The root element's `overscroll-behavior` (NNPaint.overscrollBits): the page's glow off with `none` on y. */
    val pageOverscroll: Int = 0,
    /** The viewport's overflow-y is hidden or clip (a stylesheet's, a class's, an inline style's on <html> / <body>): the
     *  user cannot pan the page (NNPageScrollView). */
    val pageLocked: Boolean = false,
    /** An element of the page has `--native-refresh: auto` (NNDocument.refreshOwner): the page's pull-to-refresh. */
    val pullRefresh: Boolean = false,
    /** The owner a spinning pull ran `onRefresh` on left the document or stopped refreshing (NNDocument.pullOwner). */
    val pullEnded: Boolean = false,
    /** The page's spinner colour (`--native-refresh-tint`, ARGB; null: the system's). */
    val pullTint: Int? = null,
    /** The scroll boxes an owner gives a pull-to-refresh (NNDocument.refreshTargets): each one's own (NNVScroll.pull). */
    val pullBoxes: List<NNPullBox> = emptyList(),
    /** Scroll anchoring: rows of a virtual list above the visible ones changed height; the page scrolls by this (px). */
    val scrollBy: Int = 0,
    /** The count of transactions with a `scrollBy` so far: main's reports name the last one it applied, so nn-core
     *  does not take a position main had before an anchoring scroll it has not applied yet (NNDocument.setVisibleRect). */
    val scrollSeq: Int = 0,
    /** The top fixed layer (fixed boxes inside sheets: above them; dom/NNPositioning) and its children. */
    val topRoot: NNBox? = null,
    /** The sheets to show (dom/NNSheets; main: app/NNSheetLayer), and whether a route sheet still waits for its islands. */
    val sheets: List<dev.nextnative.dom.NNSheetSpec> = emptyList(),
    val sheetsPending: Boolean = false,
    /** A modal screen showing only its route sheet: the page under it is the screen below. */
    val sheetOnly: Boolean = false,
    /** The presentation order of the topmost open inline overlay (0: none): above a sheet, back closes it first. */
    val inlineTopOrder: Int = 0,
    /** The navigation rail that replaces the app's tab bar (dom/NNTabRail; main: app/NNRailView), null: none. The same
     *  object while what it shows is unchanged. */
    val rail: dev.nextnative.dom.NNRailSpec? = null,
    /** The tab bar for the app's own code (dom/NNTabRail.tabBar; main: app/NNTabBarHost), null: no such code, or no bar. */
    val tabBar: dev.nextnative.dom.NNTabsSpec? = null,
    /** The tab bar that slides away on scroll (dom/NNTabRail.hide; main: app/NNScreen.slideBar), null: none. */
    val barHide: dev.nextnative.dom.NNBarHide? = null,
    /** How a tab switch moves and the bar that stays still (dom/NNTabRail.transition; main: app/NNTabSwitch), null: no bar. */
    val tabTransition: dev.nextnative.dom.NNTabTransition? = null,
    /** The toaster's cards laid out (dom/NNToasts; main: app/NNToastLayer); null: the document has no toaster. */
    val toasts: dev.nextnative.dom.NNToastStack? = null,
    /** Scroll anchoring in overflow boxes (dom/NNDocument.anchorAfterLayout): each box's scroll view scrolls by this
     *  (px) once the transaction's content is mounted. */
    val boxScrolls: List<Pair<NNBox, Int>> = emptyList(),
    /** Device pixels per CSS px the transaction is laid out at (NNMounter.apply: the views follow a change; 0: unknown). */
    val density: Float = 0f,
    /** The page's edges for the bars' bands (dom/NNPageBands), and nothing to read or tap below the viewport. */
    val bands: dev.nextnative.dom.NNPageBands? = null,
    val restsBelow: Boolean = false,
    val fixedSourceOrder: Map<NNBox, Int>? = null,
)

/** Applies transactions to views (main thread). `onInnerScroll`: an overflow box's scroll view scrolled (its box, the
 *  offset in px, where a fling that starts comes to rest), for the virtual lists inside it; `onHorizontalScroll`: a horizontal one scrolled (its box, the offset
 *  in px: links in view, element geometry). */
class NNMounter(private val context: Context, density: Float, private val onInnerScroll: ((NNBox, Int, Int?) -> Unit)? = null,
                private val onHorizontalScroll: ((NNBox, Int) -> Unit)? = null,
                private val onImageNatural: ((NNBox, String, Int, Int) -> Unit)? = null) {
    /** Device pixels per CSS px of the views: a transaction laid out at another (the display's changed while the app
     *  runs: NNDocument.densityChanged) changes it as it applies. */
    var density: Float = density
        private set

    /** The view of a box, created on first use. */
    fun viewFor(box: NNBox): NNBoxView {
        box.view?.let { return it }
        val v = NNBoxView(context, box.kind == NNBox.Kind.TEXT, density)
        v.tag = box
        if (onInnerScroll != null) v.onInnerScroll = { y, flingTo -> onInnerScroll.invoke(box, y, flingTo) }
        if (onHorizontalScroll != null) v.onHorizontalScroll = { x -> onHorizontalScroll.invoke(box, x) }
        if (onImageNatural != null && box.kind == NNBox.Kind.IMAGE) v.onNatural = { s, w, h -> onImageNatural.invoke(box, s, w, h) }
        box.view = v
        return v
    }

    /** A keyboard animation (resizes-content) is running: frame changes move with the IME (NNKeyboardMotion). */
    var motion: NNKeyboardMotion? = null

    fun apply(t: NNMountTransaction) {
        if (t.density > 0f) density = t.density
        for (op in t.ops) {
            val v = viewFor(op.box)
            if (v.density != density) v.densityChanged(density)
            op.paint?.let {
                v.applyPaint(it)
                if (v.isClickable != op.takesTouches) v.isClickable = op.takesTouches
            }
            if (op.geometry) {
                v.applyGeometry(op.matrix, op.gradient, op.mask, op.hidesOwnPainting)
                v.setAnimations(op.animations)
            }
            op.transitions?.let { v.setTransitions(it) }
            if (op.layoutTrackSet) v.setLayoutTrack(op.layoutTrack)
            if (op.dragSet) v.setDragSpec(op.drag)
            if (op.svgEffectsSet) v.setSVGEffects(op.svgEffects)
            if (op.markerSet) v.setMarker(op.marker)
            if (op.content) {
                when (op.box.kind) {
                    NNBox.Kind.TEXT -> v.setText(op.text, op.textLeft, op.textTop)
                    NNBox.Kind.CONTROL -> op.control?.let { v.setControl(it) }
                    NNBox.Kind.WEB -> op.web?.let { v.setWeb(it) }
                    NNBox.Kind.NATIVE -> op.override?.let { v.setOverride(it) }
                    else -> { v.setReplaced(op.vector, op.vectorBitmap, op.image, op.contentInsets); v.setMedia(op.media) }
                }
            }
            op.children?.let { kids ->
                val views = Array<View>(kids.size) { viewFor(kids[it]) }
                if (op.unordered) v.setRowChildren(views) else v.setBoxChildren(views, t)
            }
            op.frame?.let { f ->
                v.legendCut = op.legendCut
                val m = motion
                // (a view placed before: `framed`, not isLaidOut, which the views of a page shown since launch lack until
                // their frame first changes: the first keyboard after launch put the composer at its end at once)
                val from = if (m != null && v.framed && v.parent != null) intArrayOf(v.left, v.top, v.right, v.bottom) else null
                val atEnd = from != null && v.contentScrollRange > 0 && v.contentScrollY >= v.contentScrollRange - 1
                val scrollFrom = v.contentScrollY
                v.setFrame(f[0], f[1], f[2], f[3], op.extent, op.hostShift ?: NOT_HOSTED)
                if (m != null && from != null && !from.contentEquals(f)) m.moved(v, from, f.copyOf(4), op.extent, atEnd, scrollFrom)
                if (dev.nextnative.app.NNDiagnostics.ON && NNAnimator.layoutTrace) NNAnimator.traceFrame(op.box, f) // the probe: layout animations' frames
            }
        }
    }
}

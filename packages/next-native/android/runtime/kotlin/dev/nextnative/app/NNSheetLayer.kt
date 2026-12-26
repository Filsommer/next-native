// Native bottom sheets on Android, the main-thread half of dom/NNSheets (SPEC §10.1, §10.6): framework Views only, a
// Material 3 modal bottom sheet in the app's look:
//   * a scrim (black, 32 %) over the whole window, a surface in the card's CSS background with 28 dp top corners and
//     a drag handle, at most 640 dp wide, edge to edge: it reaches the window's bottom under the navigation bar, its
//     content padded by the bar (unless the page is `viewport-fit=cover`: then the content's CSS keeps clear of it with
//     env(), as on iOS), and above the keyboard while one shows;
//   * its height is the content's (a scroll view inside when that is taller than the window allows), or a Base UI
//     Drawer's snap points (fractions of that height, px or rem: detents);
//   * mechanics: dragging (from the handle, or the content when nothing under the finger can scroll up) follows the
//     finger; release settles at the nearest detent from where the fling would carry it, or dismisses it past half of
//     the lowest one (or the scrim's tap); a non-dismissible one (an AlertDialog's) resists; system back closes the
//     topmost sheet first, and on Android 14+ the predictive back gesture scales it as Material's sheets do (the
//     navigator drives it: app/NNNavigator). Enter, exit and settling are RenderNode translation and alpha animations
//     (ViewPropertyAnimator: no layout, no re-recording, no JS per frame); the content is laid out once by nn-core.
// Route presentations (SPEC §10.6a, NNSheetSpec.style): a formSheet is this sheet with the route's detents (grabber and
// corner radius as configured); a full-screen route is an opaque panel over the whole window (in from the bottom, no
// drag, no scrim: back or the page's own control closes it); a transparent one is a clear panel over the whole window
// that fades in and out (the page's CSS draws its backdrop and card).
// Overlay sheets report to nn-core (NNSheets: opened, dismiss, closed, snapPointChange); a route sheet's dismissal
// goes back past its modal entries (NNNavigator.routeSheetDismissed), and its enter and exit are the navigator's (a
// slide for a new modal, a cross-fade between two of the same slot, none for a page that keeps it).

package dev.nextnative.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.ColorDrawable
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.animation.PathInterpolator
import android.widget.ScrollView
import dev.nextnative.dom.NNSheetSpec
import dev.nextnative.render.NNColors
import dev.nextnative.render.NNMounter
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/** The sheets of one screen, above its fixed layer and below its top layer (NNScreenView). */
class NNSheetLayer(context: Context) : dev.nextnative.render.NNFillGroup(context) {
    var screen: NNScreen? = null
    private val sheets = LinkedHashMap<String, NNSheetView>()
    /** The window's bars (px): left, top, right, bottom. */
    internal val bars = IntArray(4)
    internal var keyboard = 0
        private set
    internal val density: Float get() = resources.displayMetrics.density

    init {
        clipChildren = false
        isMotionEventSplittingEnabled = false
    }

    fun setInsets(left: Int, top: Int, right: Int, bottom: Int) {
        if (bars[0] == left && bars[1] == top && bars[2] == right && bars[3] == bottom) return
        bars[0] = left; bars[1] = top; bars[2] = right; bars[3] = bottom
        for (s in sheets.values) s.requestLayout()
    }

    fun setKeyboard(px: Int) {
        if (px == keyboard) return
        keyboard = px
        for (s in sheets.values) s.relayoutAnimated()
    }

    /** Applies a transaction's sheets (after its ops: the content roots' views exist). */
    fun apply(specs: List<NNSheetSpec>, mounter: NNMounter) {
        val keys = HashSet<String>()
        for (spec in specs) {
            keys.add(spec.key)
            val v = sheets[spec.key] ?: NNSheetView(context, this, spec).also { sheets[spec.key] = it; addView(it) }
            v.update(spec, mounter.viewFor(spec.root))
        }
        // gone from nn-core (JS removed the overlay, the slot reverted): out with what it showed (its boxes were
        // released, so no transaction touches their views any more)
        for ((key, v) in sheets.entries.toList()) if (key !in keys) v.vanish()
        // the newest on top
        val ordered = sheets.values.sortedBy { it.spec.order }
        for ((i, v) in ordered.withIndex()) if (indexOfChild(v) != i) { removeView(v); addView(v, i) }
        changed()
    }

    internal fun removeSheet(v: NNSheetView) {
        if (sheets[v.spec.key] === v) sheets.remove(v.spec.key)
        removeView(v)
        changed()
    }

    /** Which sheets there are, or one's state, changed: the navigator places the Reload prompt again (hidden under them). */
    internal fun changed() { screen?.let { NNNavigator.sheetsChanged(it) } }

    /** The topmost overlay sheet on screen (not going; route sheets are the navigator's), if any. */
    val overlayTop: NNSheetView? get() = sheets.values.filter { it.isUp && !it.spec.route && it.spec.modal }.maxByOrNull { it.spec.order }
    /** An overlay's sheet is on screen, coming, up or still going (the Reload prompt stays hidden until it is gone, as
     *  iOS's presented sheet covers its prompt until its dismissal ends). */
    val overlayShown: Boolean get() = sheets.values.any { !it.spec.route && it.spec.modal && (it.isUp || it.covers) }
    /** The route sheet, if this screen shows one. */
    val route: NNSheetView? get() = sheets.values.firstOrNull { it.spec.route }
    /** A persistent sheet is up resting on the app's tab bar (NNSheetSpec.barBottom: cut at the bar's layout top): the
     *  bar does not hide on scroll meanwhile (NNScreen.slideBar), as iOS's does not minimize under one. */
    val restsOnBar: Boolean get() = sheets.values.any { it.isUp && !it.spec.modal && it.spec.barBottom > 0 }
    /** A persistent sheet on screen by its key (app/NNAccessibilityProvider's nodes of it). */
    fun persistent(key: String): NNSheetView? = sheets[key]?.takeIf { it.onScreen && !it.spec.modal }
    /** The persistent sheet whose panel holds (`x`, `y`) (this layer's coordinates), the topmost first. */
    fun persistentAt(x: Float, y: Float): NNSheetView? = sheets.values.filter { it.holds(x - it.left, y - it.top) }.maxByOrNull { it.spec.order }
    /** Some sheet covers the screen (touches below it reach nothing). */
    val covers: Boolean get() = sheets.values.any { it.covers }

    /** A sheet on screen (coming in, up or going) stacks at or above `z` in the page (NNSheetSpec.z): the toasts go
     *  below the sheets (app/NNToastLayer.restack). */
    fun stacksAbove(z: Int): Boolean = sheets.values.any { it.onScreen && it.spec.z >= z }

    /** How dark the sheets' scrims make the screen now, 0…1 of Material's scrim (the navigation rail beside the screen
     *  dims with it: app/NNRailView). */
    val scrimLevel: Float get() {
        var l = 0f
        for (s in sheets.values) if (s.covers && s.visibility == View.VISIBLE) l = maxOf(l, s.scrim.alpha)
        return l
    }

    /** A tap outside the screen on its dimmed surroundings (the rail beside it): as a tap on the scrim, the topmost
     *  dismissible sheet goes. */
    fun outsidePress() {
        val top = sheets.values.filter { it.covers }.maxByOrNull { it.spec.order } ?: return
        if (top.isUp && top.spec.dismissible) top.dismissByUser("outside-press", 0f)
    }

    /** NNInput: the box under (`x`, `y`) in the topmost covering sheet's content; null (and `blocked`) when a sheet
     *  covers the point without content there (the scrim, the handle). */
    fun hitTest(input: NNInput, x: Float, y: Float): NNInput.Hit? {
        val top = sheets.values.filter { it.takes(x - it.left, y - it.top) }.maxByOrNull { it.spec.order } ?: return null
        return top.hitContent(input, x - top.left, y - top.top)
    }

    /** A sheet takes a touch at (`x`, `y`) in this layer's coordinates. */
    fun takes(x: Float, y: Float): Boolean = sheets.values.any { it.takes(x - it.left, y - it.top) }

    // a touch on the layer outside every sheet (none covers) goes to the views below
    override fun onTouchEvent(event: MotionEvent): Boolean = false

    /** Main: scrollIntoView inside the sheet `key` (NNFormsBridge.scrollIntoView; CSS px from its content's top). */
    fun reveal(key: String, top: Float, bottom: Float, block: String, smooth: Boolean) { sheets[key]?.reveal(top, bottom, block, smooth) }
}

/** The sheet and its dimmed rail receive outside touches directly, bypassing NNInput. */
internal class NNScrimTap(context: Context) {
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var x = 0f
    private var y = 0f
    private var tracking = false

    fun observe(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> { x = e.x; y = e.y; tracking = true }
            MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_CANCEL -> tracking = false
            MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP -> {
                if (hypot(e.x - x, e.y - y) > slop) tracking = false
                if (e.actionMasked == MotionEvent.ACTION_UP) return tracking && e.eventTime - e.downTime < longPressDelay()
            }
        }
        return false
    }
}

/** One sheet: the scrim and the panel (surface, handle, the content in a scroll view). */
class NNSheetView(context: Context, private val layer: NNSheetLayer, spec: NNSheetSpec) : ViewGroup(context) {
    var spec: NNSheetSpec = spec
        private set
    private val d: Float get() = layer.density // the display's now (a density change while the app runs)
    /** Takes every touch over the page; a tap (not a drag across it) dismisses a dismissible sheet. */
    val scrim = object : View(context) {
        private val tap = NNScrimTap(context)
        override fun onTouchEvent(e: MotionEvent): Boolean {
            if (tap.observe(e) && state == State.UP && spec.dismissible) dismissByUser("outside-press", 0f)
            return true
        }
    }.apply {
        background = ColorDrawable(SCRIM)
        alpha = 0f
    }
    private val panel = Panel(context)
    // the content's scroll view: which scroller takes a drag (it, a box inside) is NNScrollLatch's
    private val scroll = object : ScrollView(context) {
        override fun dispatchTouchEvent(ev: MotionEvent): Boolean { dev.nextnative.render.NNScrollLatch.saw(this, ev); return super.dispatchTouchEvent(ev) }
        override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = dev.nextnative.render.NNScrollLatch.mayIntercept(this, true, ev) && super.onInterceptTouchEvent(ev)
        override fun onTouchEvent(ev: MotionEvent): Boolean = dev.nextnative.render.NNScrollLatch.holds(true, ev) || super.onTouchEvent(ev)
    }.apply {
        isVerticalScrollBarEnabled = false
        isFillViewport = false
        clipToPadding = false
        overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    }
    private var content: View? = null

    enum class State { OFF, ENTERING, UP, LEAVING, GONE }
    var state = State.OFF
        private set(v) {
            val was = onScreen
            field = v
            updateVisibility()
            if (v == State.GONE && removeWhenGone) layer.removeSheet(this) else layer.changed()
            if (was != onScreen) NNToastLayer.current?.restack() // the toasts go below it or above again
        }
    /** nn-core dropped it while it was going: removed once gone. */
    private var removeWhenGone = false
    /** The running exit is `vanish`'s (nn-core dropped it), not the navigator's or the user's. */
    private var vanishing = false
    /** Up (entering or at rest), not going. */
    val isUp: Boolean get() = state == State.ENTERING || state == State.UP || state == State.OFF && entersByItself
    /** On screen: coming in, up or going. */
    val onScreen: Boolean get() = state != State.GONE && state != State.OFF
    /** The panel can finish leaving before nn-core removes it or re-presents it after a refusal. */
    val covers: Boolean get() = spec.modal && (onScreen ||
        state == State.GONE && dismissedByUser && !spec.route && spec.open && !removeWhenGone)

    // Keep the transparent scrim in Android's touch order until JS accepts the dismissal.
    private fun updateVisibility() {
        visibility = if (onScreen || covers) View.VISIBLE else View.INVISIBLE
    }

    /** A persistent sheet on screen takes a touch on its panel. */
    fun holds(x: Float, y: Float): Boolean = onScreen && !spec.modal && inPanel(x, y)
    /** A persistent sheet's room for the app's tab bar below it (px; the keyboard covers both). */
    private val barRoom: Int get() = if (spec.modal) 0 else spec.barBottom
    /** A route sheet waits for the navigator to bring it in (enter); an overlay's comes in by itself. */
    private val entersByItself: Boolean get() = !spec.route
    /** A user dismissal waits for gone before an open spec can present the sheet again. */
    private var dismissedByUser = false

    // geometry (px): the panel's height, its resting translation (a detent) and the detents
    private var panelHeight = 0
    private var rest = 0f
    private var detents = floatArrayOf(0f)
    private var detentIndex = 0
    /** The spec's `snapPoint` last applied to `detentIndex` (-1: none yet). */
    private var appliedSnap = -1
    private var bottomPad = 0

    init {
        clipChildren = false
        addView(scrim)
        addView(panel)
        panel.addView(scroll)
        panel.translationY = 10_000f // off screen until placed
        visibility = View.INVISIBLE // until it comes in (State)
        scroll.setOnScrollChangeListener { _, _, _, _, _ -> layer.screen?.placeSticky(); reportPlaced() }
    }

    // MARK: updates

    fun update(next: NNSheetSpec, root: View) {
        val old = spec
        spec = next
        if (content !== root) {
            (root.parent as? ViewGroup)?.removeView(root)
            scroll.removeAllViews()
            scroll.addView(root, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
            content = root
        }
        (root as? dev.nextnative.render.NNGroup)?.let { g ->
            if (g.extentW != next.width || g.extentH != next.contentHeight) { g.extentW = next.width; g.extentH = next.contentHeight; g.forceLayout(); scroll.requestLayout() }
        }
        panel.surface = if (next.style == 2) Color.TRANSPARENT else next.surface?.let { NNColors.argb(it) or (0xFF shl 24) } ?: if (next.dark) DEFAULT_DARK else DEFAULT_LIGHT
        panel.handleShown = next.grabber
        panel.corner = if (next.style != 0) 0f else next.cornerRadius ?: CORNER
        if (next.style != 0) scrim.background = null
        // persistent: no scrim, nothing over the page but the panel
        scrim.visibility = if (next.modal) View.VISIBLE else View.GONE
        panel.handleColor = if (next.dark) HANDLE_DARK else HANDLE_LIGHT
        val geometry = old === next || old.contentHeight != next.contentHeight || old.width != next.width || old.snapPoint != next.snapPoint ||
            old.snapPoints != next.snapPoints || old.clearsBottom != next.clearsBottom || old.barBottom != next.barBottom
        if (geometry) { if (state == State.UP && old !== next) relayoutAnimated() else requestLayout() }
        when {
            !next.open && (state == State.UP || state == State.ENTERING || state == State.OFF) -> dismiss(null, 0f)
            // opened again while going; a route sheet's exit is the navigator's (its pages pop when it ends) unless `vanish`
            // began it: its spec stays open, and a commit of the page it takes down must not bring it back
            next.open && state == State.LEAVING && !dismissedByUser && (!next.route || vanishing) -> enter(animated = true)
            // Until gone has been processed, queued commits can still say open for the presentation we just left.
            // Only a new presentation (including one JS kept open) has a new order.
            next.open && state == State.GONE && !next.route && next.order != old.order -> enter(animated = true)
            state == State.GONE -> updateVisibility() // a close can arrive after the animation
            next.open && state == State.OFF && entersByItself -> post { if (state == State.OFF) enter(animated = true) }
            // a route sheet the navigator did not bring in (a slot filled on a page already shown): in by itself
            next.open && state == State.OFF && next.route -> post { if (state == State.OFF && layer.screen?.hasShown == true && layer.isShown) enter(animated = true) }
        }
    }

    /** nn-core dropped it: out with what it showed (route sheets: the slot reverted). */
    fun vanish() {
        if (state == State.GONE || state == State.OFF) { layer.removeSheet(this); return }
        removeWhenGone = true
        if (state == State.LEAVING) return
        exit(0f) { state = State.GONE }
        vanishing = true
    }

    // MARK: layout

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        computeGeometry(w, h)
        scrim.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        val pw = if (spec.style != 0) w else min(spec.width, w)
        panel.measure(MeasureSpec.makeMeasureSpec(pw, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(panelHeight, MeasureSpec.EXACTLY))
        setMeasuredDimension(w, h)
    }

    private fun computeGeometry(w: Int, h: Int) {
        if (spec.style != 0) { // a full-screen or transparent route: the whole window, at rest at its top
            panelHeight = h
            detents = floatArrayOf(0f)
            detentIndex = 0
            rest = 0f
            bottomPad = 0
            if (scroll.paddingBottom != layer.keyboard) scroll.setPadding(0, 0, 0, layer.keyboard)
            return
        }
        val kb = layer.keyboard
        // above the app's tab bar (a persistent sheet's), which covers the navigation bar too
        val below = max(kb, barRoom)
        bottomPad = if (spec.clearsBottom || below > 0) 0 else layer.bars[3]
        val maxH = max(0, h - below - layer.bars[1] - (TOP_GAP * d).toInt())
        val contentH = spec.contentHeight + bottomPad
        val points = spec.snapPoints
        if (points == null) {
            panelHeight = min(contentH, maxH)
            detents = floatArrayOf(0f)
            detentIndex = 0
        } else {
            val heights = points.map { snapHeight(it, maxH.toFloat()) }
            panelHeight = max(1, heights.maxOrNull()?.toInt() ?: maxH)
            detents = heights.map { panelHeight - it }.toFloatArray()
            // a Drawer's detent is its spec's (its JS answers snapPointChange: a controlled one may refuse); a route sheet's
            // spec keeps its initial detent, so after the first the user's settles stay (a relayout took it back there)
            if (!dragging && (!spec.route || spec.snapPoint != appliedSnap || detentIndex >= detents.size)) {
                detentIndex = spec.snapPoint.coerceIn(0, detents.size - 1)
                appliedSnap = spec.snapPoint
            }
        }
        rest = detents[detentIndex]
        // the visible part ends at the window's bottom: the content can scroll fully into it
        val pad = bottomPad + rest.toInt()
        if (scroll.paddingBottom != pad) scroll.setPadding(0, 0, 0, pad)
    }

    /** Base UI snap points: fractions of the sheet's maximum height (0–1), pixels (numbers above 1, "px"), or "rem". */
    private fun snapHeight(s: String, max: Float): Float {
        val v = when {
            s.endsWith("px") -> s.dropLast(2).toFloatOrNull()?.let { it * d }
            s.endsWith("rem") -> s.dropLast(3).toFloatOrNull()?.let { it * spec.rem * d }
            else -> s.toFloatOrNull()?.let { if (it <= 1f) it * max else it * d }
        } ?: max
        return min(v, max)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val w = r - l
        val h = b - t
        scrim.layout(0, 0, w, h)
        val pw = panel.measuredWidth
        val left = (w - pw) / 2
        val below = max(layer.keyboard, barRoom)
        val top = h - below - panelHeight
        panel.layout(left, top, left + pw, top + panelHeight)
        // it comes in and goes from behind the tab bar
        val clip = if (barRoom > layer.keyboard) Rect(0, 0, w, h - barRoom) else null
        if (clip != clipBounds) clipBounds = clip
        scroll.layout(0, 0, pw, panelHeight)
        if (state == State.UP && !dragging && !settling) { panel.translationY = rest; scrim.alpha = scrimFor(rest) }
        if (state == State.OFF || state == State.GONE) panel.translationY = offScreen
        reportPlaced()
    }

    private val offScreen: Float get() = panelHeight.toFloat() + max(layer.keyboard, barRoom) + d * 8

    /** The panel moves to its new place (content height, keyboard, detent) from where it is now. */
    fun relayoutAnimated() {
        if (state != State.UP || dragging) { requestLayout(); return }
        val before = panel.top + panel.translationY
        forceLayout() // measured again with the same specs: the geometry is recomputed (computeGeometry)
        panel.forceLayout()
        measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
        layout(left, top, right, bottom)
        val after = panel.top + rest
        if (abs(before - after) < 1) return
        panel.translationY = before - panel.top
        settle(rest, SETTLE_MS)
    }

    /** The content's `top`…`bottom` (CSS px) scrolled into the visible part of the scroll view (above the window's bottom). */
    fun reveal(top: Float, bottom: Float, block: String, smooth: Boolean) {
        val y = scroll.scrollY.toDouble()
        val dy = dev.nextnative.dom.NNScrollMath.delta(top * d.toDouble(), bottom * d.toDouble(), y, y + scroll.height - scroll.paddingBottom, block)
        val range = maxOf(0, (scroll.getChildAt(0)?.height ?: 0) + scroll.paddingBottom - scroll.height)
        val to = (y + dy).toInt().coerceIn(0, range)
        if (to == scroll.scrollY) return
        if (smooth) scroll.smoothScrollTo(0, to) else scroll.scrollTo(0, to)
    }

    /** nn-core places anchored inline overlays inside the content against where it is at rest (CSS px, the fixed
     *  layer's coordinates) and its scroll. */
    private fun reportPlaced() {
        if (width == 0) return // not laid out yet: onLayout reports it
        val s = layer.screen ?: return
        val x = (panel.left - layer.bars[0]) / d
        val y = (panel.top + rest - layer.bars[1]) / d
        val sy = scroll.scrollY / d
        val key = spec.key
        NNCore.post { s.document.sheets.placed(key, x, y, sy) }
        if (!spec.modal) s.hostView?.accessibility?.sheetMoved(key)
    }

    // MARK: a persistent sheet for screen readers (app/NNAccessibilityProvider)

    /** The panel's part on screen (screen px): above the tab bar and the keyboard, as it is drawn now. */
    fun visiblePanel(): Rect {
        val loc = IntArray(2)
        getLocationOnScreen(loc)
        val top = panel.top + panel.translationY.toInt()
        val r = Rect(panel.left, top, panel.right, min(top + panel.height, height - max(layer.keyboard, barRoom)))
        r.offset(loc[0], loc[1])
        return if (onScreen && r.bottom > r.top) r else Rect()
    }

    /** The drag handle's touch area (screen px), empty without one. */
    fun handleRect(): Rect = visiblePanel().also { if (panel.handleShown) it.bottom = min(it.bottom, it.top + (HANDLE_ZONE * d).toInt()) else it.setEmpty() }

    /** The next detent up (`up`) or down from the one it rests at, -1 without one (the detents may be in any order). */
    private fun nextDetent(up: Boolean): Int =
        detents.indices.filter { if (up) detents[it] < rest - 0.5f else detents[it] > rest + 0.5f }.minByOrNull { abs(detents[it] - rest) } ?: -1

    fun canStep(up: Boolean): Boolean = state == State.UP && nextDetent(up) >= 0

    /** ACTION_EXPAND / ACTION_COLLAPSE: one detent, as Android's BottomSheetBehavior steps; `lowest`: down to it. */
    fun step(up: Boolean, lowest: Boolean = false): Boolean {
        if (!canStep(up)) return false
        snapTo(if (lowest) detents.indices.maxByOrNull { detents[it] }!! else nextDetent(up))
        settle(rest, SETTLE_MS)
        return true
    }

    /** The content can scroll that way inside the visible part; ACTION_SCROLL: four fifths of it (nn-core hears the place
     *  from its scroll listener). */
    fun canScroll(dir: Int): Boolean = if (dir < 0) scroll.scrollY > 0
        else scroll.scrollY < (scroll.getChildAt(0)?.height ?: 0) + scroll.paddingBottom - scroll.height
    fun scrollPage(dir: Int) = scroll.smoothScrollBy(0, dir * (scroll.height - scroll.paddingBottom) * 4 / 5)

    /** ACTION_DISMISS on a dismissible persistent sheet: asks JS, as a pull below the lowest detent does. */
    fun askDismiss(): Boolean {
        val s = layer.screen ?: return false
        val key = spec.key
        NNCore.post { s.document.sheets.dismissAsked(key, "swipe") }
        return true
    }

    // MARK: presentation

    /** In from below (or at rest at once: `animated` false), the scrim fading in. */
    fun enter(animated: Boolean, then: (() -> Unit)? = null) {
        removeWhenGone = false // Re-entry cancels any removal requested by the interrupted vanish.
        // the slide needs the geometry: once laid out (the transaction that creates a sheet adds its view)
        if (width == 0 && animated) { state = State.ENTERING; post { if (state == State.ENTERING) enter(animated, then) }; return }
        state = State.ENTERING
        dismissedByUser = false
        if (animated) NNDevHooks.keyboardTrace?.invoke("sheet enters", -1) // (test hooks: the keyboard's timing vs the sheet)
        panel.animate().cancel(); scrim.animate().cancel()
        if (!animated) {
            // at rest now, laid out or not: a sheet that is up is put at its detent by onLayout, before it first draws
            // (deferring it would draw a frame without it, or put its scrim back during a cross-fade)
            panel.translationY = rest
            scrim.alpha = scrimFor(rest)
            entered(then)
            return
        }
        if (spec.style == 2) { // a transparent route fades in where it rests
            panel.translationY = rest
            if (panel.alpha >= 1f) panel.alpha = 0f
            enterThen = then
            pendingEnd = { panel.alpha = 1f; entered(then) }
            panel.animate().alpha(1f).setDuration(FADE_MS).setInterpolator(null).withEndAction { if (state == State.ENTERING) runPendingEnd() }.start()
            return
        }
        if (panel.translationY > offScreen || panel.translationY < rest) panel.translationY = offScreen
        val distance = (panel.translationY - rest) / max(1f, offScreen - rest)
        enterThen = then
        pendingEnd = { panel.translationY = rest; scrim.alpha = scrimFor(rest); entered(then) }
        panel.animate().translationY(rest).setDuration((ENTER_MS * max(0.4f, distance)).toLong()).setInterpolator(EMPHASIZED_DECELERATE)
            .withEndAction { if (state == State.ENTERING) runPendingEnd() }.start()
        scrim.animate().alpha(scrimFor(rest)).setDuration(ENTER_MS / 2).setInterpolator(null).start()
    }

    /** What the running enter or exit does when it ends. */
    private var pendingEnd: (() -> Unit)? = null
    /** What follows the running enter (a drag that takes it over runs it: the sheet is up from there). */
    private var enterThen: (() -> Unit)? = null

    private fun runPendingEnd() {
        val r = pendingEnd ?: return
        pendingEnd = null
        r()
    }

    /** Ends a running enter or exit now (a new navigation): its end state and what follows it. */
    fun finishAnimation() {
        if (pendingEnd == null) return
        panel.animate().cancel(); scrim.animate().cancel()
        runPendingEnd()
    }

    private fun entered(then: (() -> Unit)?) {
        enterThen = null
        state = State.UP
        reportPlaced()
        val s = layer.screen
        if (!spec.route && s != null) { val key = spec.key; NNCore.post { s.document.sheets.shown(key) } }
        then?.invoke()
    }

    /** JS closed the sheet (`reason` null), or the user requested a close. */
    fun dismiss(reason: String?, velocity: Float) {
        if (state == State.LEAVING || state == State.GONE) return
        dismissedByUser = reason != null
        // Let JS close before the next tap can open another sheet. Keep the panel until the
        // animation ends: gone still delivers closed or re-presents a sheet JS kept open.
        if (reason != null) layer.screen?.let { s ->
            val key = spec.key
            NNCore.post { s.document.sheets.commitDismiss(key, reason) }
        }
        exit(velocity) { left() }
    }

    /** A drag, a tap on the scrim or back took it down. */
    fun dismissByUser(reason: String, velocity: Float, asked: Boolean = false) {
        if (spec.route) {
            // a route sheet's dismissal is a navigation: the modal page's navigate listeners answer first (the sheet goes
            // back to rest meanwhile, down if they let it go), then the navigator takes its entries down after it
            val s = layer.screen
            if (!asked && s != null && NNNavigator.routeSheetAsks(s) { if (state == State.UP) dismissByUser(reason, 0f, asked = true) }) {
                settle(rest, SETTLE_MS)
                return
            }
            dismissedByUser = true
            exit(velocity) { state = State.GONE; layer.screen?.let { NNNavigator.routeSheetDismissed(it) } }
            return
        }
        dismiss(reason, velocity)
    }

    private fun left() {
        state = State.GONE
        val s = layer.screen ?: return
        val key = spec.key
        NNCore.post { s.document.sheets.gone(key) }
    }

    /** Down off screen with the scrim fading out (`velocity`: a fling's, px/s, downwards). */
    fun exit(velocity: Float, then: () -> Unit) {
        state = State.LEAVING
        vanishing = false
        enterThen = null
        panel.animate().cancel(); scrim.animate().cancel()
        if (spec.style == 2) {
            pendingEnd = { panel.alpha = 0f; resetScale(); then() }
            panel.animate().alpha(0f).setDuration(FADE_MS).setInterpolator(null).withEndAction { runPendingEnd() }.start()
            return
        }
        val from = panel.translationY
        val to = offScreen
        val ms = if (velocity > 1) ((to - from) / velocity * 1000).toLong().coerceIn(120, EXIT_MS) else EXIT_MS
        pendingEnd = { panel.translationY = to; scrim.alpha = 0f; resetScale(); then() }
        panel.animate().translationY(to).setDuration(ms).setInterpolator(if (velocity > 1) DECELERATE else EMPHASIZED_ACCELERATE)
            .withEndAction { runPendingEnd() }.start()
        scrim.animate().alpha(0f).setDuration(ms).setInterpolator(null).start()
    }

    /** The navigator's cross-fade between two route sheets of one slot: the panel's alpha (the scrim stays). */
    fun setPanelAlpha(a: Float) { panel.alpha = a }
    fun setScrimAlpha(a: Float) { scrim.animate().cancel(); scrim.alpha = a }
    /** Shown at rest at once (a page that keeps its modal's sheet, a tab shown again). */
    fun showAtRest() { enter(animated = false) }

    // MARK: predictive back (Material's sheets: scaled toward their bottom edge, 48 dp narrower and 24 dp lower at most)

    fun backProgress(p: Float) {
        if (state != State.UP) return
        panel.animate().cancel()
        panel.pivotX = panel.width / 2f
        panel.pivotY = panel.height.toFloat()
        panel.scaleX = 1 - (BACK_SCALE_X * d / max(1, panel.width)) * p
        panel.scaleY = 1 - (BACK_SCALE_Y * d / max(1, panel.height)) * p
    }

    fun backCancelled() {
        panel.animate().scaleX(1f).scaleY(1f).setDuration(SETTLE_MS).setInterpolator(DECELERATE).start()
    }

    private fun resetScale() { panel.scaleX = 1f; panel.scaleY = 1f }

    // MARK: dragging

    private var dragging = false
    private var settling = false
    private var downX = 0f
    private var downY = 0f
    private var startTranslation = 0f
    private var onHandle = false
    private var tracker: VelocityTracker? = null
    private val slop = ViewConfiguration.get(context).scaledTouchSlop

    /** NNInput and Android must agree on the down. Only an accepted overlay close exposes
     *  the page during exit. The moving panel itself still absorbs the whole gesture. */
    fun takes(x: Float, y: Float): Boolean {
        if (state == State.GONE) return covers
        val closed = state == State.LEAVING && !spec.route && (!spec.open || removeWhenGone)
        return onScreen && (spec.modal && !closed || inPanel(x, y))
    }

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (state == State.GONE) return covers // absorb without starting a scrim tap during re-entry
        if (ev.actionMasked == MotionEvent.ACTION_DOWN && !takes(ev.x, ev.y)) return false
        return super.dispatchTouchEvent(ev)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean {
        if (state != State.UP && state != State.ENTERING) return state == State.LEAVING // a leaving sheet takes no touch
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                dragging = false
                downX = ev.x; downY = ev.y
                val inPanel = inPanel(ev.x, ev.y)
                onHandle = inPanel && ev.y - (panel.top + panel.translationY) < HANDLE_ZONE * d
                track(ev, reset = true)
                if (settling && inPanel) { stopSettling(); startDrag(ev); return true } // caught mid-settle
            }
            MotionEvent.ACTION_MOVE -> {
                track(ev)
                if (!dragging && wantsDrag(ev)) { startDrag(ev); return true }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> tracker?.clear()
        }
        return dragging
    }

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        if (state != State.UP && state != State.ENTERING) return state == State.LEAVING
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // only inside the panel (the scrim takes its own); nothing below the panel gets it
                if (!inPanel(ev.x, ev.y)) return false
                downX = ev.x; downY = ev.y
                onHandle = ev.y - (panel.top + panel.translationY) < HANDLE_ZONE * d
                track(ev, reset = true)
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                track(ev)
                if (!dragging) { if (wantsDrag(ev)) startDrag(ev) else return true }
                drag(ev.y)
            }
            MotionEvent.ACTION_UP -> {
                track(ev)
                if (dragging) {
                    drag(ev.y) // (the lift's own position: with few move events it is not where the last one was)
                    val v = tracker?.let { it.computeCurrentVelocity(1000); it.yVelocity } ?: 0f
                    release(v)
                }
                tracker?.recycle(); tracker = null
            }
            MotionEvent.ACTION_CANCEL -> { if (dragging) release(0f); tracker?.recycle(); tracker = null }
        }
        return true
    }

    private fun inPanel(x: Float, y: Float): Boolean {
        val top = panel.top + panel.translationY
        // (a persistent sheet's part behind the tab bar is clipped there: the bar takes those touches)
        val bottom = min(panel.bottom + panel.translationY, (if (barRoom > layer.keyboard) height - barRoom else height).toFloat())
        return x >= panel.left && x < panel.right && y >= top && y < bottom
    }

    private fun track(ev: MotionEvent, reset: Boolean = false) {
        val t = tracker ?: VelocityTracker.obtain().also { tracker = it }
        if (reset) t.clear()
        t.addMovement(ev)
    }

    /** A vertical move past the slop that is the sheet's: from the handle; down when nothing under the finger can
     *  scroll up; up toward a higher detent. */
    private fun wantsDrag(ev: MotionEvent): Boolean {
        if (spec.style != 0) return false // a full-screen or transparent route does not drag
        val dy = ev.y - downY
        val dx = ev.x - downX
        if (abs(dy) <= slop || abs(dy) < abs(dx)) return false
        if (!inPanel(downX, downY)) return false
        if (onHandle) return true
        if (dy > 0) return !scrollsUp(downX, downY)
        return detents.minOrNull()!! < panel.translationY - 0.5f // a higher detent first, as iOS expands before scrolling
    }

    /** Whether a scroller under the point (the content's own, an overflow box's) can scroll that way first. */
    private fun scrollsUp(x: Float, y: Float): Boolean {
        var v: View? = deepest(panel, x - panel.left, y - panel.top - panel.translationY)
        while (v != null && v !== panel) {
            if (v.canScrollVertically(-1)) return true
            v = v.parent as? View
        }
        return false
    }

    private fun deepest(group: ViewGroup, x: Float, y: Float): View? {
        for (i in group.childCount - 1 downTo 0) {
            val c = group.getChildAt(i)
            if (c.visibility != View.VISIBLE) continue
            val cx = x + group.scrollX - c.left - c.translationX
            val cy = y + group.scrollY - c.top - c.translationY
            if (cx < 0 || cy < 0 || cx >= c.width || cy >= c.height) continue
            if (c is ViewGroup) return deepest(c, cx, cy) ?: c
            return c
        }
        return null
    }

    private fun startDrag(ev: MotionEvent) {
        dragging = true
        panel.animate().cancel(); scrim.animate().cancel()
        // a drag that takes over the enter (its end action is cancelled with it): the sheet is up from here, so the
        // scrim's tap, `opened`, predictive back and relayouts work
        if (state == State.ENTERING) { pendingEnd = null; entered(enterThen) }
        resetScale()
        startTranslation = panel.translationY
        // the drag counts from where the finger went down (not from the move that crossed the slop: on coarse input,
        // a starved device's few events, that move can be most of the gesture), less the slop, so it does not jump
        downY = if (abs(ev.y - downY) <= slop) ev.y else downY + if (ev.y < downY) -slop.toFloat() else slop.toFloat() // (caught mid-settle at its down: ev.y)
        parent?.requestDisallowInterceptTouchEvent(true)
    }

    private fun stopSettling() {
        settling = false
        panel.animate().cancel()
    }

    private fun drag(y: Float) {
        var t = startTranslation + (y - downY)
        val top = detents.minOrNull() ?: 0f
        val lowest = detents.maxOrNull() ?: 0f
        if (t < top) t = top - rubber(top - t) // above the highest detent: resists
        if (t > lowest && (!spec.swipeDismissible || !spec.modal)) t = lowest + rubber(t - lowest) // not dismissible, persistent: resists
        panel.translationY = t
        scrim.alpha = scrimFor(t)
    }

    private fun rubber(over: Float): Float = over * 0.3f / (1 + over / (120 * d))

    private fun scrimFor(t: Float): Float {
        val lowest = detents.maxOrNull() ?: 0f
        val span = max(1f, panelHeight - lowest)
        val level = (1 - (t - lowest) / span).coerceIn(0f, 1f)
        // a vaul Drawer's fadeFromIndex: none at the detents below it, fading in from the one before it (vaul's overlay)
        val f = spec.fadeFrom
        if (f <= 0 || f >= detents.size || detents[f - 1] <= detents[f]) return level
        return min(level, ((detents[f - 1] - t) / (detents[f - 1] - detents[f])).coerceIn(0f, 1f))
    }

    /** Released at translation `t` with `velocity` (px/s, downwards positive): the nearest detent to where the fling
     *  would carry it, or dismissed past half of the lowest one. */
    private fun release(velocity: Float) {
        dragging = false
        val t = panel.translationY
        val projected = t + velocity * FLING_PROJECTION
        val lowest = detents.maxOrNull() ?: 0f
        // a persistent sheet pulled below its lowest detent springs back and asks JS (UIKit's didAttemptToDismiss)
        if (spec.swipeDismissible && !spec.modal && (t > lowest + ASK_PULL * d || velocity > DISMISS_VELOCITY * d && t > lowest)) {
            askDismiss()
        } else if (spec.swipeDismissible && spec.modal && (projected > lowest + (panelHeight - lowest) * 0.5f || velocity > DISMISS_VELOCITY * d && t > lowest)) {
            dismissByUser("swipe", max(velocity, 0f))
            return
        }
        var best = detentIndex
        for (i in detents.indices) if (abs(detents[i] - projected) < abs(detents[best] - projected)) best = i
        snapTo(best)
        settle(rest, SETTLE_MS)
    }

    /** Another detent is the one it rests at: JS hears it (snapPointChange). */
    private fun snapTo(best: Int) {
        if (best == detentIndex) return
        if (spec.haptics) NNHaptics.play(dev.nextnative.style.NNHaptic.SELECTION, "sheet detent") // iOS: NNOverlayController
        detentIndex = best
        rest = detents[best]
        scroll.setPadding(0, 0, 0, bottomPad + rest.toInt())
        val s = layer.screen
        if (s != null && !spec.route) { val key = spec.key; NNCore.post { s.document.sheets.snapped(key, best) } }
    }

    private fun settle(to: Float, ms: Long) {
        settling = true
        panel.animate().translationY(to).setDuration(ms).setInterpolator(DECELERATE).withEndAction { settling = false; reportPlaced() }.start()
        scrim.animate().alpha(scrimFor(to)).setDuration(ms).setInterpolator(DECELERATE).start()
    }

    // MARK: touches to the document (NNInput)

    /** The content's box under (`x`, `y`) (this view's coordinates), null when the point is on the scrim, the handle
     *  or the surface around the content. */
    fun hitContent(input: NNInput, x: Float, y: Float): NNInput.Hit? {
        if (state == State.LEAVING || state == State.GONE || !inPanel(x, y)) return null
        val c = content ?: return null
        // panel → scroll → content: their translations and scroll offsets
        val px = x - panel.left
        val py = y - panel.top - panel.translationY
        return input.hitIn(scroll, c, px - scroll.left, py - scroll.top)
    }

    /** The surface: its color with 28 dp top corners (the content clipped to them) and the drag handle. */
    private inner class Panel(context: Context) : ViewGroup(context) {
        var surface = Color.WHITE
            set(v) { if (field != v) { field = v; invalidate() } }
        var handleColor = HANDLE_LIGHT
            set(v) { if (field != v) { field = v; paint.color = v; invalidate() } }
        var handleShown = true
            set(v) { if (field != v) { field = v; invalidate() } }
        /** The top corners' radius (dp): Material's 28, a route's `cornerRadius`, 0 for a full-window panel. */
        var corner = CORNER
            set(v) { if (field != v) { field = v; invalidateOutline() } }
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = HANDLE_LIGHT }
        private val fill = Paint()
        private val rect = RectF()
        private var outlined = 0f // the radius the outline was made with: a density change makes it again

        init {
            setWillNotDraw(false)
            clipChildren = true
            // a round rect taller than the panel by its radius: only the top corners are rounded (any API level)
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outlined = corner * d
                    outline.setRoundRect(0, 0, view.width, view.height + outlined.toInt(), outlined)
                }
            }
            clipToOutline = true
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val w = MeasureSpec.getSize(widthMeasureSpec)
            val h = MeasureSpec.getSize(heightMeasureSpec)
            scroll.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
            setMeasuredDimension(w, h)
        }

        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            scroll.layout(0, 0, r - l, b - t)
            if (outlined != corner * d) invalidateOutline() // the display's density changed (the width may not)
        }

        override fun onDraw(canvas: Canvas) {
            fill.color = surface
            canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), fill)
        }

        override fun dispatchDraw(canvas: Canvas) {
            super.dispatchDraw(canvas)
            if (!handleShown) return
            val w = HANDLE_W * d
            val h = HANDLE_H * d
            val top = HANDLE_TOP * d - scroll.scrollY.coerceAtMost(0) // the content's overscroll moves it, not the handle
            rect.set((width - w) / 2, top, (width + w) / 2, top + h)
            canvas.drawRoundRect(rect, h / 2, h / 2, paint)
        }

        override fun hasOverlappingRendering(): Boolean = true
    }

    companion object {
        private const val SCRIM = 0x52000000 // Material's scrim: black at 32 %
        private val DEFAULT_LIGHT = Color.rgb(0xF7, 0xF2, 0xFA) // surface container low (light, dark)
        private val DEFAULT_DARK = Color.rgb(0x1D, 0x1B, 0x20)
        private const val HANDLE_LIGHT = 0x6649454F // on surface variant at 40 %
        private const val HANDLE_DARK = 0x66CAC4D0
        private const val CORNER = 28f
        private const val HANDLE_W = 32f
        private const val HANDLE_H = 4f
        private const val HANDLE_TOP = 12f
        /** A drag starting this far below the panel's top edge is the handle's (dp). */
        private const val HANDLE_ZONE = 28f
        /** The gap above a sheet at its full height (dp), below the status bar. */
        private const val TOP_GAP = 24f
        private const val ENTER_MS = 400L
        private const val EXIT_MS = 250L
        private const val FADE_MS = 200L
        private const val SETTLE_MS = 300L
        /** Seconds of the release velocity a settle counts (BottomSheetBehavior's hide friction). */
        private const val FLING_PROJECTION = 0.1f
        /** dp/s: a downward fling this fast dismisses below the lowest detent whatever its distance. */
        private const val DISMISS_VELOCITY = 1800f
        /** dp a persistent sheet is pulled (rubber-banded) below its lowest detent before it asks to go. */
        private const val ASK_PULL = 16f
        private const val BACK_SCALE_X = 48f
        private const val BACK_SCALE_Y = 24f
        private val EMPHASIZED_DECELERATE = PathInterpolator(0.05f, 0.7f, 0.1f, 1f)
        private val EMPHASIZED_ACCELERATE = PathInterpolator(0.3f, 0f, 0.8f, 0.15f)
        private val DECELERATE = PathInterpolator(0.2f, 0f, 0f, 1f)
    }
}

// Toasts on Android, the main-thread half of dom/NNToasts (the islands' `sonner` and Base UI `toast` shims), the twin of
// ios/Runtime/Presentation/NNToast.swift's NNToastLayer: framework Views only, the app's look (each card is its markup
// and CSS, laid out by its document on nn-core), native mechanics:
//   * one layer for the activity, above every screen and its sheets and above the Reload prompt (a higher Z in the
//     activity's container: the navigator's bringToFront never covers it; iOS's toast window is above its router's view
//     and the prompt in it), showing the toaster of the top screen; another screen's toaster shows the same toasts (one
//     store in JS) without sliding them in again. While the top screen shows a sheet that the page stacks at or above
//     the toaster (dom/NNToasts.level: a Drawer portaled after a toast viewport of the same z-index, shadcn's z-50 Base
//     UI toast; sonner's toaster is z-index 999999999), the layer is in that screen's view below its sheets instead:
//     under their scrim, and the touches there are the sheet's (restack);
//   * stacked as the library stacks them: collapsed, the newest in front and the older ones peeking `peek` px each,
//     scaled down by `scale` each (about the edge for Base UI, the center for sonner), clipped to the front card's
//     height; expanded (a tap on a toast), all of them `gap` apart; beyond `visible`, hidden; at the viewport element's
//     edge (bottom or top);
//   * sliding in from beyond the edge and out again with the card's CSS transition (duration and easing; none: at
//     once), RenderNode translation, scale, alpha and clip only (no layout, no JS per frame);
//   * swiped away with a drag: the allowed directions follow the finger, the others resist (as sonner dampens them); a
//     release past 45 dp or faster than 0.11 dp/ms dismisses, else it springs back;
//   * touches: a toast's buttons and links get their press and click (its document, as on the page); a tap elsewhere on
//     a toast expands the stack, a touch outside the toasts collapses it and goes on to the screen below; a finger on a
//     toast pauses the timers (toastInteract).
// Events go to nn-core (NNToasts.send): toastSwipe, toastClosed (an exit ended), toastInteract, toastTap.

package dev.nextnative.app

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.TimeInterpolator
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Matrix
import android.graphics.Rect
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import dev.nextnative.dom.NNElement
import dev.nextnative.dom.NNToastSpec
import dev.nextnative.dom.NNToastStack
import dev.nextnative.render.fadeBounds
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max

class NNToastLayer(context: Context) : ViewGroup(context) {
    companion object {
        /** The activity's layer (main). */
        @JvmStatic var current: NNToastLayer? = null
            private set
        /** sonner's SWIPE_THRESHOLD (px there, dp here) and its velocity threshold (px per ms there, dp per ms here). */
        private const val SWIPE_DISTANCE = 45f
        private const val SWIPE_SPEED = 0.11f
        private const val SWIPE_OUT_MS = 200L
        private const val SPRING_MS = 350L
        /** How long a card that left the toaster without an exit stays before it goes (a re-render's passing state). */
        private const val GRACE_MS = 150L
        private val EASE_OUT: TimeInterpolator = PathInterpolator(0f, 0f, 0.58f, 1f)
        private val EASE_IN_OUT: TimeInterpolator = PathInterpolator(0.42f, 0f, 0.58f, 1f)
        /** About a damped spring (damping 0.8) without its overshoot. */
        private val SPRING: TimeInterpolator = PathInterpolator(0.2f, 0.9f, 0.3f, 1f)
        // the animated state of a card
        private const val S_Y = 0 // the top of its visible frame, in the layer (px)
        private const val S_H = 1 // its visible height (px): a collapsed card shows the front card's height
        private const val S_PEEK = 2 // the collapsed stack's translation (px)
        private const val S_SCALE = 3
        private const val S_ALPHA = 4

        /** The activity went (main). */
        fun uninstall(activity: Context) { if (current?.context === activity) current = null }

        /** The activity's layer, in its container above the screens. */
        fun install(container: ViewGroup): NNToastLayer {
            val layer = NNToastLayer(container.context)
            container.addView(layer, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
            layer.home = container
            layer.homeZ = layer.translationZ
            current = layer
            return layer
        }
    }

    private val d: Float get() = resources.displayMetrics.density // the display's now (a density change while the app runs)
    /** The activity's container: the layer's place above the screens (restack), at its Z there. */
    private var home: ViewGroup? = null
    private var homeZ = 1f
    private val slop = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
    /** The screen whose toaster shows (the top screen's, or the last that had one), its last stack, the others'. */
    private var shown: NNScreen? = null
    private var stack: NNToastStack? = null
    private val stacks = java.util.WeakHashMap<NNScreen, NNToastStack>()
    private val slots = LinkedHashMap<String, Slot>()
    /** Toasts already shown (on any screen): another screen's toaster shows them without sliding them in again. */
    private val seen = HashSet<String>()
    /** Toasts whose exit ended and that JS has not removed yet (toastClosed is on its way): not shown again. */
    private val closed = HashSet<String>()
    private var expanded = false

    init {
        clipChildren = false
        isChildrenDrawingOrderEnabled = true
        outlineProvider = null // its Z puts it above the screens and the Reload prompt: no elevation shadow
        translationZ = (NNReloadPrompt.ELEVATION_DP + 1) * d
        visibility = View.GONE // until a toast shows
    }

    // MARK: which toaster

    /** A screen's transaction was applied (after its ops: the cards' views exist); `stack` null: it has no toaster. */
    fun apply(screen: NNScreen, stack: NNToastStack?) {
        if (stack == null) stacks.remove(screen) else stacks[screen] = stack
        if (screen !== shown) {
            // only the top screen's toaster shows (with no toaster of its own, the last one stays, as iOS keeps it)
            if (stack == null || NNNavigator.top.let { it != null && it !== screen }) return
            switchTo(screen)
        }
        this.stack = stack
        arrange()
    }

    /** The navigator's top changed: its toaster shows, if it has one. */
    fun topChanged(screen: NNScreen) {
        if (screen === shown) return
        val s = stacks[screen] ?: return
        switchTo(screen)
        stack = s
        arrange()
    }

    /** A screen left the stack: what it showed goes at once (its document is gone). */
    fun screenDetached(screen: NNScreen) {
        stacks.remove(screen)
        if (parent === screen.view) moveTo(home ?: return, homeZ) // never left in a view that goes
        if (screen !== shown) return
        clear()
        shown = null
        stack = null
        updateVisibility()
    }

    /** Above every screen, or in the top screen's view below its sheets while one of them stacks at or above the
     *  toaster in the page (NNSheetSpec.z ≥ NNToastStack.z): the web paints that sheet and its backdrop over the
     *  toasts, so a toast never sits over the sheet's controls or takes their taps. Main; after each arrange and each
     *  sheet's coming and going (NNSheetView.state). */
    fun restack() {
        val st = stack
        val host = shown?.view
        val under = st != null && host != null && shown === NNNavigator.top && slots.isNotEmpty() && host.sheets.stacksAbove(st.z)
        if (under) {
            val h = host!!
            if (parent !== h || h.indexOfChild(this) != h.indexOfChild(h.sheets) - 1) moveTo(h, 0f)
        } else if (parent !== home) moveTo(home ?: return, homeZ)
    }

    /** Into `p` (a screen's view: just below its sheets; the container: on top by its Z), the cards where they were. */
    private fun moveTo(p: ViewGroup, z: Float) {
        if (tracking != null) cancelTouch()
        val lp = layoutParams ?: LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
        (parent as? ViewGroup)?.removeView(this)
        if (p is NNScreenView) p.addView(this, p.indexOfChild(p.sheets), lp) else p.addView(this, lp)
        translationZ = z
        arrange()
    }

    /** Another screen's toaster: its cards are other views showing the same toasts. */
    private fun switchTo(screen: NNScreen) {
        clear()
        shown = screen
    }

    private fun clear() {
        tracking?.let { cancelTouch() }
        for (slot in slots.values) {
            val a = slot.animator
            slot.animator = null // its end does nothing now
            a?.cancel()
            removeView(slot)
        }
        slots.clear()
    }

    // MARK: layout

    /** Where every card goes: newest first, at the viewport element's edge (iOS NNToastLayer.arrange). */
    private fun arrange() {
        val st = stack
        val ids = st?.toasts?.mapTo(HashSet()) { it.id } ?: emptySet<String>()
        closed.retainAll(st?.toasts?.filter { it.ending != null }?.mapTo(HashSet()) { it.id } ?: emptySet<String>())
        // cards that went without an exit: a re-render's passing state (iOS saw the Shop's toaster without cards for one
        // flush after a Server Action's refresh()), or JS removed them, or the toaster went: a moment's grace, then out
        // as they were (their views stay as the last transaction left them)
        val now = android.os.SystemClock.uptimeMillis()
        for (slot in slots.values.toList()) if (slot.id !in ids && !slot.exiting) {
            if (slot.missingSince == 0L) { slot.missingSince = now; postDelayed({ arrange() }, GRACE_MS + 20) }
            else if (now - slot.missingSince >= GRACE_MS) exit(slot, null)
        }
        if (st == null) return updateVisibility()
        // the viewport's coordinates: the shown screen's fixed layer (the safe area, or the whole window with `cover`), in
        // the layer's parent (the container: plus the screen's place in it, right of a navigation rail)
        val fixed = shown?.view?.fixed
        var ox = fixed?.left ?: 0
        var oy = fixed?.top ?: 0
        (fixed?.parent as? View)?.takeIf { it !== parent }?.let { ox += it.left; oy += it.top }
        // The slide continues beyond the viewport, but must never paint or take touches over the tabs.
        barTop = st.barTop?.plus(oy)
        val ax = ox + st.anchor[0]
        val ay = oy + st.anchor[1]
        val aw = st.anchor[2]
        val ah = st.anchor[3]
        expanded = st.expanded
        val live = ArrayList<Slot>()
        for (spec in st.toasts) {
            if (spec.ending != null && spec.id in closed) continue // gone already
            val slot = slots[spec.id] ?: Slot(spec.id).also { slots[spec.id] = it; addView(it) }
            if (slot.exiting) continue // an id shown again while its old card leaves: the old one finishes first
            val root = spec.root.view ?: continue
            slot.missingSince = 0L
            slot.spec = spec
            slot.setContent(root)
            if (spec.ending != null) { exit(slot, spec.ending.ifEmpty { null }); continue }
            live.add(slot)
        }
        val bottom = st.bottom
        val front = live.firstOrNull()?.spec?.height ?: 0
        var offset = 0f
        for ((i, slot) in live.withIndex()) {
            val spec = slot.spec ?: continue
            val own = spec.height
            val collapsed = !expanded && i > 0
            val h = if (collapsed) front else own
            val s = if (collapsed) max(0f, 1 - st.scale * i) else 1f
            slot.bottom0 = bottom
            slot.edgeOrigin = st.edgeOrigin
            // the slot's own frame: the card at full height against the edge; its visible frame moves inside that
            val baseTop = if (bottom) ay + ah - own else ay
            slot.place(ax, baseTop, aw, own)
            val t = slot.target
            t[S_Y] = if (bottom) ay + ah - h - (if (collapsed) 0f else offset) else ay + (if (collapsed) 0f else offset)
            t[S_H] = h.toFloat()
            // collapsed cards share the front card's box and peek out above it (below it for a top stack)
            t[S_PEEK] = if (collapsed) (if (bottom) -1 else 1) * (st.peek * i + (if (st.edgeOrigin) (1 - s) * h else 0f)) else 0f
            t[S_SCALE] = s
            t[S_ALPHA] = if (i < st.visible) 1f else 0f
            slot.clips = collapsed
            slot.z = live.size - i
            offset += own + st.gap
            if (slot === tracking && dragging) continue // the finger has it
            if (!slot.placed) {
                slot.placed = true
                val again = !seen.add(slot.id)
                System.arraycopy(t, 0, slot.cur, 0, t.size)
                if (!again && spec.duration > 0) {
                    // in from beyond the edge, where the card's CSS starting style would bring it from
                    slot.cur[S_PEEK] += (if (bottom) 1 else -1) * st.enter * own
                    slot.cur[S_ALPHA] = 0f
                } else {
                    slot.apply()
                    continue
                }
            }
            slot.animateTo(spec.duration, interpolator(spec))
        }
        invalidate() // the drawing order
        updateVisibility()
        restack()
    }

    private fun interpolator(spec: NNToastSpec): TimeInterpolator {
        val f = spec.easing
        return TimeInterpolator { x -> f(x.toDouble()).toFloat() }
    }

    private fun updateVisibility() {
        val v = if (slots.isEmpty()) View.GONE else View.VISIBLE
        if (visibility != v) visibility = v
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        for (slot in slots.values) slot.relayout()
    }

    /** The front card on top (the order is computed once per draw). */
    private var order = IntArray(0)

    private var barTop: Int? = null
        set(value) { if (field != value) { field = value; invalidate() } }

    override fun dispatchDraw(canvas: android.graphics.Canvas) {
        val save = barTop?.let { bottom -> canvas.save().also { canvas.clipRect(0, 0, width, bottom) } }
        order = (0 until childCount).sortedBy { (getChildAt(it) as? Slot)?.z ?: 0 }.toIntArray()
        super.dispatchDraw(canvas)
        if (save != null) canvas.restoreToCount(save)
    }

    override fun getChildDrawingOrder(childCount: Int, drawingPosition: Int): Int =
        if (order.size == childCount) order[drawingPosition] else drawingPosition

    // MARK: exit

    private fun exit(slot: Slot, direction: String?) {
        if (slot.exiting) return
        slot.exiting = true
        if (!slot.placed) {
            // never on screen here (another screen's toaster showed it, or it ended before it came in): gone at once
            removeView(slot)
            if (slots[slot.id] === slot) slots.remove(slot.id)
            closed.add(slot.id)
            send("toastClosed", mapOf("id" to slot.id))
            return
        }
        if (tracking === slot) { releasePress(); tracking = null; dragging = false }
        val w = slot.width.toFloat()
        val h = slot.cur[S_H]
        var mx = 0f
        var my = (if (slot.bottom0) 1 else -1) * h
        when (direction) {
            "left" -> { mx = -w; my = 0f }
            "right" -> { mx = w; my = 0f }
            "up", "top" -> my = -h
            "down", "bottom" -> my = h
        }
        val spec = slot.spec
        val duration = spec?.duration ?: 0.4
        // a swipe continues from the finger quickly (sonner: 200 ms ease-out); a dismissal slides back out; a card
        // without a transition (reduced motion: the libraries turn their animations off) leaves at once
        val ms = if (duration <= 0) 0L else if (direction != null) SWIPE_OUT_MS else (duration * 1000).toLong()
        val fromX = slot.dragX
        val fromY = slot.dragY
        val fromAlpha = slot.cur[S_ALPHA]
        slot.animator?.cancel()
        val a = ValueAnimator.ofFloat(0f, 1f)
        a.duration = ms
        a.interpolator = if (direction != null) EASE_OUT else EASE_IN_OUT
        a.addUpdateListener {
            val f = it.animatedValue as Float
            slot.dragX = fromX + mx * f
            slot.dragY = fromY + my * f
            slot.cur[S_ALPHA] = fromAlpha * (1 - f)
            slot.apply()
        }
        a.addListener(object : AnimatorListenerAdapter() {
            override fun onAnimationEnd(animation: Animator) {
                if (slot.animator !== animation) return
                slot.animator = null
                removeView(slot)
                if (slots[slot.id] === slot) slots.remove(slot.id)
                closed.add(slot.id)
                send("toastClosed", mapOf("id" to slot.id))
                arrange() // a toast shown again under the same id while this one left comes in now
                updateVisibility()
            }
        })
        slot.animator = a
        a.start()
    }

    // MARK: touches

    private var tracking: Slot? = null
    private var dragging = false
    private var axis = 0.toChar()
    private var downX = 0f
    private var downY = 0f
    private var velocity: VelocityTracker? = null
    /** The element pressed on a toast (nn-core). */
    private var pressed: NNElement? = null
    private val point = FloatArray(2)
    private val inverse = Matrix()

    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val slot = if (ev.y >= (barTop ?: Int.MAX_VALUE)) null else slotAt(ev.x, ev.y)
                if (slot == null) {
                    // a touch outside every toast collapses an expanded stack and goes on to the screen below
                    if (expanded) { expanded = false; send("toastTap", mapOf("id" to null)) }
                    return false
                }
                begin(slot, ev)
                return true
            }
            else -> {
                if (tracking == null) return false
                track(ev)
                return true
            }
        }
    }

    private fun slotAt(x: Float, y: Float): Slot? =
        slots.values.filter { !it.exiting && it.cur[S_ALPHA] > 0.01f }.sortedByDescending { it.z }.firstOrNull { it.contains(x, y) }

    private fun begin(slot: Slot, ev: MotionEvent) {
        tracking = slot
        dragging = false
        axis = 0.toChar()
        downX = ev.x
        downY = ev.y
        velocity?.recycle()
        velocity = VelocityTracker.obtain().also { it.addMovement(ev) }
        send("toastInteract", mapOf("active" to true))
        // the box under the finger in the card (its buttons and links are pressed like the page's)
        val screen = shown ?: return
        val content = slot.content ?: return
        slot.local(ev.x, ev.y, point)
        val hit = screen.view?.input?.hitIn(slot, content, point[0], point[1]) ?: return
        val doc = screen.document
        NNCore.post {
            val el = doc.elementAt(hit.box, hit.x, hit.y) ?: return@post
            pressed = el
            doc.setPressed(el, true)
        }
    }

    private fun track(ev: MotionEvent) {
        val slot = tracking ?: return
        velocity?.addMovement(ev)
        val dx = ev.x - downX
        val dy = ev.y - downY
        when (ev.actionMasked) {
            MotionEvent.ACTION_MOVE -> {
                if (!dragging && hypot(dx, dy) > slop) {
                    releasePress()
                    val swipe = slot.spec?.swipe ?: emptyList()
                    if (swipe.isEmpty()) return // a loading toast: not swipeable
                    dragging = true
                    slot.animator?.cancel()
                    slot.animator = null
                    axis = if (abs(dx) > abs(dy)) 'x' else 'y'
                }
                if (!dragging) return
                val swipe = slot.spec?.swipe ?: emptyList()
                if (axis == 'x') { slot.dragX = follow(dx, swipe, "left", "right"); slot.dragY = 0f }
                else { slot.dragY = follow(dy, swipe, "up", "down"); slot.dragX = 0f }
                slot.apply()
            }
            MotionEvent.ACTION_UP -> {
                val wasDragging = dragging
                tracking = null
                dragging = false
                send("toastInteract", mapOf("active" to false))
                if (!wasDragging) {
                    if (hypot(dx, dy) <= slop) tap(slot) else releasePress()
                    return
                }
                val v = velocity
                v?.computeCurrentVelocity(1000)
                val amount = if (axis == 'x') slot.dragX else slot.dragY
                val speed = abs((if (axis == 'x') v?.xVelocity else v?.yVelocity) ?: 0f) / 1000f / d
                val direction = if (axis == 'x') (if (amount > 0) "right" else "left") else (if (amount > 0) "down" else "up")
                val aliases = listOf(direction, when (direction) { "down" -> "bottom"; "up" -> "top"; else -> direction })
                val allowed = aliases.any { (slot.spec?.swipe ?: emptyList()).contains(it) }
                if (allowed && (abs(amount) >= SWIPE_DISTANCE * d || speed > SWIPE_SPEED)) {
                    exit(slot, direction)
                    send("toastSwipe", mapOf("id" to slot.id, "direction" to direction))
                    arrange() // the cards behind move into its place
                } else springBack(slot)
            }
            MotionEvent.ACTION_CANCEL -> cancelTouch()
        }
    }

    private fun cancelTouch() {
        val slot = tracking ?: return
        tracking = null
        releasePress()
        send("toastInteract", mapOf("active" to false))
        if (dragging) { dragging = false; springBack(slot) }
    }

    private fun springBack(slot: Slot) {
        val fromX = slot.dragX
        val fromY = slot.dragY
        val a = ValueAnimator.ofFloat(0f, 1f)
        a.duration = SPRING_MS
        a.interpolator = SPRING
        a.addUpdateListener {
            val f = 1 - (it.animatedValue as Float)
            slot.dragX = fromX * f
            slot.dragY = fromY * f
            slot.apply()
        }
        a.addListener(object : AnimatorListenerAdapter() {
            // back in place: on to where the stack has it (a drag that interrupted its enter left it on the way)
            override fun onAnimationEnd(animation: Animator) { if (slot.animator === animation) { slot.animator = null; arrange() } }
        })
        slot.animator?.cancel()
        slot.animator = a
        a.start()
    }

    /** A tap on a toast: a button's or link's click (and its default action), else the stack expands. */
    private fun tap(slot: Slot) {
        val screen = shown ?: return
        val doc = screen.document
        val payload = mapOf("x" to (downX / d).toDouble(), "y" to (downY / d).toDouble())
        val id = slot.id
        NNCore.post {
            val el = pressed
            pressed = null
            if (el != null) {
                doc.setPressed(el, false)
                doc.click(el, payload)
            }
            doc.toasts.tapped(id, el)
        }
    }

    private fun releasePress() {
        val doc = shown?.document ?: return
        NNCore.post {
            val el = pressed ?: return@post
            pressed = null
            doc.setPressed(el, false)
        }
    }

    /** Movement toward an allowed direction follows the finger; the other way resists (as sonner dampens it). */
    private fun follow(delta: Float, allowed: List<String>, negative: String, positive: String): Float {
        val names = if (delta < 0) listOf(negative, if (negative == "up") "top" else negative)
            else listOf(positive, if (positive == "down") "bottom" else positive)
        if (names.any { allowed.contains(it) }) return delta
        val dp = delta / d
        return dp / (1.5f + abs(dp) / 20f) * d
    }

    private fun send(event: String, payload: Map<String, Any?>) {
        val doc = shown?.document ?: return
        NNCore.post { doc.toasts.send(event, payload) }
    }

    // MARK: a card

    private inner class Slot(val id: String) : ViewGroup(context) {
        var spec: NNToastSpec? = null
        var content: View? = null
            private set
        var exiting = false
        var placed = false
        /** When its card left the toaster without an exit (uptime ms; 0: it is there). */
        var missingSince = 0L
        var bottom0 = true
        var edgeOrigin = false
        var clips = false
        var z = 0
        /** Where it is (animating) and where it goes: S_Y, S_H, S_PEEK, S_SCALE, S_ALPHA. */
        val cur = floatArrayOf(0f, 0f, 0f, 1f, 1f)
        val target = floatArrayOf(0f, 0f, 0f, 1f, 1f)
        var dragX = 0f
        var dragY = 0f
        var animator: ValueAnimator? = null
        private val frame = IntArray(4)
        private val clip = Rect()

        init {
            clipChildren = false
            clipToPadding = false
        }

        // HWUI would flatten a translucent slot to its own bounds and crop the card's shadow.
        // Keep the child display list live and composite it once, with room for visible overflow.
        private val ink = android.graphics.RectF()
        override fun onSetAlpha(alpha: Int) = true

        override fun onDescendantInvalidated(child: View, target: View) {
            super.onDescendantInvalidated(child, target)
            if (alpha > 0f && alpha < 1f) invalidate()
        }

        override fun dispatchDraw(canvas: android.graphics.Canvas) {
            if (alpha <= 0f) return
            if (alpha >= 1f) return super.dispatchDraw(canvas)
            fadeBounds(ink, canvas.density)
            val save = canvas.saveLayerAlpha(ink.left, ink.top, ink.right, ink.bottom, Math.round(alpha * 255))
            super.dispatchDraw(canvas)
            canvas.restoreToCount(save)
        }

        override fun requestLayout() {} // the layer places it; its content's frames come from transactions

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) = setMeasuredDimension(frame[2], frame[3])

        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {}

        fun setContent(v: View) {
            if (content === v) return
            (v.parent as? ViewGroup)?.removeView(v)
            content?.let { removeView(it) }
            addView(v)
            content = v
        }

        fun place(x: Int, y: Int, w: Int, h: Int) {
            if (frame[0] == x && frame[1] == y && frame[2] == w && frame[3] == h && isLaidOut) return
            frame[0] = x; frame[1] = y; frame[2] = w; frame[3] = h
            relayout()
        }

        fun relayout() {
            measure(MeasureSpec.makeMeasureSpec(frame[2], MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(frame[3], MeasureSpec.EXACTLY))
            layout(frame[0], frame[1], frame[0] + frame[2], frame[1] + frame[3])
            apply()
        }

        /** Where the running animation goes (null: none runs). */
        private var heading: FloatArray? = null

        /** From where it is now to `target`, with the card's transition (0 s: at once, as the browser does). A running
         *  animation to the same place keeps running: every transaction of the screen arranges the stack again. */
        fun animateTo(duration: Double, easing: TimeInterpolator) {
            val running = heading
            if (animator != null && running != null && (0 until cur.size).all { abs(running[it] - target[it]) < 0.01f }) return
            animator?.cancel()
            animator = null
            heading = null
            if (duration <= 0) { System.arraycopy(target, 0, cur, 0, cur.size); apply(); return }
            if ((0 until cur.size).all { abs(cur[it] - target[it]) < 0.01f }) { System.arraycopy(target, 0, cur, 0, cur.size); apply(); return }
            val from = cur.copyOf()
            val to = target.copyOf()
            heading = to
            val a = ValueAnimator.ofFloat(0f, 1f)
            a.duration = (duration * 1000).toLong()
            a.interpolator = easing
            a.addUpdateListener {
                val f = it.animatedValue as Float
                for (k in cur.indices) cur[k] = from[k] + (to[k] - from[k]) * f
                apply()
            }
            a.addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: Animator) { if (animator === animation) { animator = null; heading = null } }
            })
            animator = a
            a.start()
        }

        /** The view's RenderNode properties from the state and the finger's drag. */
        fun apply() {
            val h = cur[S_H]
            translationX = dragX
            translationY = cur[S_Y] - frame[1] + cur[S_PEEK] + dragY
            pivotX = frame[2] / 2f
            pivotY = if (edgeOrigin) (if (bottom0) h else 0f) else h / 2f
            scaleX = cur[S_SCALE]
            scaleY = cur[S_SCALE]
            alpha = cur[S_ALPHA].coerceIn(0f, 1f)
            // collapsed cards show the front card's height (their top part, as sonner's do); others are never cut (their
            // frame's height animating to a new content height, as iOS's unclipped frame)
            if (clips) {
                clip.set(0, 0, frame[2], Math.round(h))
                clipBounds = clip
            } else if (clipBounds != null) clipBounds = null
        }

        /** Whether a point of the layer is on the card as it shows (its visible frame, transformed). */
        fun contains(x: Float, y: Float): Boolean {
            local(x, y, point)
            return point[0] >= 0 && point[1] >= 0 && point[0] < frame[2] && point[1] < cur[S_H]
        }

        /** A point of the layer in the slot's own coordinates (before its transform). */
        fun local(x: Float, y: Float, out: FloatArray) {
            out[0] = x - left
            out[1] = y - top
            if (!matrix.isIdentity && matrix.invert(inverse)) inverse.mapPoints(out)
        }
    }
}

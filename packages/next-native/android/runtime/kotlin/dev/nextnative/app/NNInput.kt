// Touches → presses and clicks, the twin of ios/Runtime/DOM/NNDocumentView.swift's touch handling (
//  §1.6: main hit-tests its views and posts the dispatch to nn-core, where the bubbling and the default
// actions run). The screen's root view hands every MotionEvent here before its children see it, so nothing is
// consumed: the page's ScrollView still scrolls and text fields still take their touches.
//   * finger down: the box view under it (painting order: the fixed layer first, then the page, topmost child first;
//     transforms, scroll offsets and clipping respected; `pointer-events: none` and `visibility: hidden` skipped) is
//     pressed on nn-core (`:hover`/`:active` on it and its ancestors), at the innermost inline element for text;
//   * moving past the touch slop, a second finger or a cancel (the scroll view took the gesture) releases it; but a touch
//     whose `touch-action` does not let that first move start a pan (render/NNScrollLatch's NNTouchAction: no scroller
//     takes it) is held: its pointer moves go on to the lift, which sends pointerup without a click, as in Chrome;
//   * finger up on a pressed element: release and click (`click` bubbles through the islands' handlers, then form and
//     link defaults; NNDocument.click). One press at a time.
//   * a finger held still for the long-press timeout on a context menu's or tooltip's trigger opens it (Chrome's
//     long-press `contextmenu`; dom/NNOverlays.longPress), and lifting it then clicks nothing;
//   * a mouse hovering (dispatchHoverEvent): `:hover` on the element under it and its ancestors, pointer enter/leave
//     with `pointerType: "mouse"` (Motion's whileHover), as on iPads (hover);
//   * a finger put down on a Base UI Slider's control moves its thumb until it lifts (dom/NNSliders), and the page
//     does not scroll meanwhile (the control's `touch-none` in Chrome).

package dev.nextnative.app

import android.graphics.Matrix
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNClipView
import kotlin.math.hypot

private const val ACTIVE_MOVE = "onTouchMoveActive"

// Chromium GestureDetector starts both timers at down. LONG_PRESS includes SHOW_PRESS
// as well as the system long-press timeout. A lift during that extra interval still clicks.
internal fun longPressDelay(showPressDelay: Long = ViewConfiguration.getTapTimeout().toLong()): Long =
    showPressDelay + ViewConfiguration.getLongPressTimeout()

class NNInput(private val screen: NNScreen) {
    // main
    private var tracking = false
    /** Main: NNInput took the touch that just went down (a press or the document's): its view must get the rest of the
     *  stream whether or not a view under it consumes the down (NNScreenView.dispatchTouchEvent). */
    val tracks: Boolean get() = tracking
    private var startX = 0f
    private var startY = 0f
    private var slop = -1f
    private val point = FloatArray(2)
    private val inverse = Matrix()

    /** The view under the finger that went down, and whether nn-core found a slider there. */
    private var downView: View? = null
    /** The touch moved past the slop as the page's (its touch-action let no pan start): pointer moves to the lift. */
    private var held = false
    /** The page took the touch for a scroll: its moves and its lift still send touchmove / touchend (panned, nn-core). */
    private var panning = false
    /** Chrome's slow path (ask): the touch's first touchmove went to a listener that may cancel it, no answer yet (no
     *  scroller takes the touch meanwhile: NNScrollLatch.waiting); then not prevented: the next move starts the scroll. */
    private var waiting = false
    private var scrollNext = false
    /** nn-core → main: a touchmove listener that may cancel it is on the pressed element's path (`onTouchMoveActive`). */
    @Volatile private var pathActive = false
    /** The view rippling under the finger (`native-ripple`: render/NNRipple). */
    private var rippling: View? = null
    private var fingerDown = false
    /** The pointer id of the finger that went down: a second finger's moves are not its moves, and its lift (first of
     *  the two: ACTION_POINTER_UP) ends the press there; pointer index 0 is the other finger after it. */
    private var pointerId = 0

    // nn-core
    private var pressed: NNElement? = null
    /** nn-core: `pressed` shows its press (:active / :hover): once no scroll took the touch within the tap timeout
     *  ([showPress]), at once on an element that needs its first move (a touchmove listener, a Motion drag), else at the
     *  lift of a tap. */
    private var pressShown = false
    private var sliding = false
    private var longPressed = false
    /** Main: the finger stayed down past the long-press timeout within the slop: its lift is no tap (no mouse events, no
     *  click), as Chrome sends none after a long press (wad-touch-events-native); also after a second finger landed. */
    private var longHeld = false
    /** nn-core: the element of a touch the page took for a scroll (its touchmoves and touchend go there, as Chrome's). */
    private var panned: NNElement? = null
    private val longPress = Runnable {
        if (!tracking) return@Runnable
        longHeld = true
        val payload = downPayload
        NNCore.postInput {
            val el = pressed ?: return@postInput
            if (screen.document.overlays.longPress(el, (payload["clientX"] as Double).toFloat(), (payload["clientY"] as Double).toFloat())) longPressed = true
        }
    }
    private var downPayload: Map<String, Any?> = emptyMap()
    /** Main: the tap timeout passed with the finger down and no scroll begun: the press shows (Chrome's show-press on
     *  Android; Android's own scrollers delay their children's pressed state the same way). A row a drag starts on never
     *  takes its :hover / :active look, nor the two style passes at the drag's start (E-277, edge-watchlist-latency); its
     *  pointer and touch events go at once. A tap lifted sooner shows it at the lift for Blink's minimum
     *  (NNDocument.releaseTap). iOS: the page's touch delay, an overflow box's press-look delay (NNDocumentView.showsPressLater). */
    private val showPress = Runnable {
        if (!tracking) return@Runnable
        NNCore.postInput { val el = pressed ?: return@postInput; if (!pressShown) { pressShown = true; screen.document.setPressed(el, true) } }
    }

    /** Main: one MotionEvent of the screen's root view, in its coordinates. */
    fun observe(host: NNScreenView, ev: MotionEvent) {
        if (slop < 0) slop = ViewConfiguration.get(host.context).scaledTouchSlop.toFloat()
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                release()
                fingerDown = false
                held = false
                longHeld = false
                panning = false
                waiting = false; scrollNext = false; pathActive = false
                // a touch the page of a web island's overlay layer takes (its popup over the native page) is the page's:
                // no press or click of the native element under it (a menu item's tap clicked what lay below it and,
                // since web-island-focus-keyboard, blurred the trigger the menu had just returned focus to)
                if (host.webOverlayTakes(ev.x, ev.y)) return
                if (host.barSlotTakes(ev.x, ev.y)) return // the app's own tab bar views (app/NNTabBarSlot)
                pointerId = ev.getPointerId(0)
                val hit = hitTest(host, ev.x, ev.y)
                // no box under the finger (the page below its content): the document's root while the document has
                // listeners (NNIslands.documentEvents) or a tap needs to exit its last target or dismiss an overlay (a UI SDK
                // popover over a short page), as Chrome targets <html> there; iOS: NNPageScrollView's touches
                if (hit == null && (host.sheets.takes(ev.x - host.sheets.left, ev.y - host.sheets.top) ||
                        (dev.nextnative.js.NNIslands.documentEvents.isEmpty() && screen.document.overlays.openCount == 0 &&
                            !screen.document.hasTapMouseTarget))) return
                // a web island's page takes its own touches (its WebView), as a WKWebView does on iOS; an override's view too
                if (hit != null && (hit.box.kind == NNBox.Kind.WEB || hit.box.kind == NNBox.Kind.NATIVE)) return
                tracking = true
                fingerDown = true
                downView = hit?.view
                screen.bundle.fonts.density.let { d -> dev.nextnative.dom.NNDragTouches.down(hit?.view, (ev.x / d).toDouble(), (ev.y / d).toDouble(), ev.eventTime.toDouble()) } // Motion's drag
                // a touch that stops a fling (or a snap settling) is no tap: Chrome suppresses it, iOS's decelerating
                // UIScrollView takes it; pointerdown / pointerup still go out (the long-press path)
                if (stopsFling(host, hit?.view)) longHeld = true
                dev.nextnative.render.NNScrollLatch.touchDown(dev.nextnative.render.NNTouchAction.pans(hit?.view), ev, slop.toInt())
                dev.nextnative.render.NNScrollLatch.covered = dev.nextnative.render.NNScrollLatch.inViewportCover(host, hit?.view)
                startX = ev.x
                startY = ev.y
                val box = hit?.box
                val x = hit?.x ?: 0f
                val y = hit?.y ?: 0f
                val payload = pointerPayload(host, ev.x, ev.y, 1)
                downPayload = payload
                host.removeCallbacks(longPress)
                val showDelay = ViewConfiguration.getTapTimeout().toLong()
                host.postDelayed(longPress, longPressDelay(showDelay))
                host.removeCallbacks(showPress)
                host.postDelayed(showPress, showDelay)
                NNCore.postInput {
                    sliding = false
                    longPressed = false
                    panned = null
                    val el = (if (box != null) screen.document.elementAt(box, x, y) else screen.document.root) ?: return@postInput
                    pressed = el
                    pressShown = activeMove(el) || generateSequence(el) { it.parent }.any { it.props["\$drag"] != null }
                    if (pressShown) screen.document.setPressed(el, true)
                    dev.nextnative.render.NNRipple.target(el, screen.bundle.fonts.density)?.let { t -> // an opt-in ripple
                        host.post {
                            if (!tracking || !t.view.isAttachedToWindow) return@post
                            val at = IntArray(2); val h = IntArray(2)
                            t.view.getLocationInWindow(at); host.getLocationInWindow(h)
                            rippling = t.view
                            dev.nextnative.render.NNRipple.press(t, startX + h[0] - at[0], startY + h[1] - at[1])
                        }
                    }
                    screen.document.pointer(NNDocument.PointerPhase.DOWN, el, payload)
                    pathActive = activeMove(el) // its touchstart may have added it (@dnd-kit's TouchSensor)
                    val slider = screen.document.sliders.controlOf(el) ?: return@postInput
                    sliding = true
                    screen.document.sliders.begin(slider, (payload["clientX"] as Double).toFloat(), (payload["clientY"] as Double).toFloat())
                    // the page does not scroll under a finger that moves a slider
                    host.post { if (fingerDown) downView?.parent?.requestDisallowInterceptTouchEvent(true) }
                }
            }
            MotionEvent.ACTION_MOVE -> if (fingerDown && ev.findPointerIndex(pointerId) >= 0) {
                val p = pointerPayload(host, x(ev), y(ev), 1)
                screen.bundle.fonts.density.let { d -> dev.nextnative.dom.NNDragTouches.move((x(ev) / d).toDouble(), (y(ev) / d).toDouble(), ev.eventTime.toDouble()) }
                NNCore.postInput { if (sliding) screen.document.sliders.move((p["clientX"] as Double).toFloat(), (p["clientY"] as Double).toFloat()) }
                if (tracking) moved(host, ev) else if (panning) pan(host, ev, NNDocument.PointerPhase.PAN_MOVE)
            }
            // the press's own finger lifting while another is still down (lifts first): its end, as ACTION_UP's (no
            // click: a second finger landed); the other finger's moves and lift are no part of it (Chrome 157 on
            // Android: `down down up tend up tend`, the first finger's pointerup at its lift)
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_UP -> {
                if (ev.actionMasked == MotionEvent.ACTION_POINTER_UP && ev.getPointerId(ev.actionIndex) != pointerId) return
                host.removeCallbacks(longPress)
                host.removeCallbacks(showPress)
                val lifted = ev.actionMasked != MotionEvent.ACTION_CANCEL // (Motion's pointercancel ends a drag as a lift)
                screen.bundle.fonts.density.let { d -> dev.nextnative.dom.NNDragTouches.up(if (lifted) (x(ev) / d).toDouble() else null, if (lifted) (y(ev) / d).toDouble() else null, ev.eventTime.toDouble(), lifted) }
                if (fingerDown) {
                    // Android may coalesce moves. The lift still has the final
                    // coordinates, sometimes well past the last delivered move.
                    val end = if (lifted) pointerPayload(host, x(ev), y(ev), 0) else null
                    NNCore.postInput {
                        if (sliding) {
                            sliding = false
                            if (end != null) screen.document.sliders.move((end["clientX"] as Double).toFloat(), (end["clientY"] as Double).toFloat())
                            screen.document.sliders.commit()
                        }
                    }
                }
                if (waiting || scrollNext) held = true // moved past the slop, no scroll began: no tap
                waiting = false; scrollNext = false; dev.nextnative.render.NNScrollLatch.waiting = false
                fingerDown = false
                downView = null
                dev.nextnative.render.NNRipple.release(rippling); rippling = null
                if (panning) pan(host, ev, if (ev.actionMasked == MotionEvent.ACTION_UP) NNDocument.PointerPhase.PAN_END else NNDocument.PointerPhase.PAN_CANCEL)
                else if (ev.actionMasked != MotionEvent.ACTION_CANCEL) up(host, ev) else release(host, cancel = true)
            }
            // a second finger takes the press's tap away: its lift sends pointerup and touchend, no click (Chrome 157:
            // `down down up tend up tend`; the second finger's own pointer events are not sent); iOS: NNDocumentView
            MotionEvent.ACTION_POINTER_DOWN -> { host.removeCallbacks(longPress); if (tracking) longHeld = true }
        }
    }

    private fun pastSlop(ev: MotionEvent) = hypot(x(ev) - startX, y(ev) - startY) > slop

    private fun moved(host: NNScreenView, ev: MotionEvent) {
        if (scrollNext) { scrollNext = false; scroll(host, ev); return }
        if (!held && !waiting && pastSlop(ev)) {
            host.removeCallbacks(longPress)
            dev.nextnative.render.NNRipple.release(rippling); rippling = null
            // its first move past the slop: a pan it may not start leaves the whole gesture to the page (NNScrollLatch)
            if (!dev.nextnative.render.NNScrollLatch.blocks(Math.abs(y(ev) - startY) >= Math.abs(x(ev) - startX), ev)) {
                if (pathActive || dev.nextnative.js.NNIslands.documentEvents.contains(ACTIVE_MOVE)) ask(host, ev) else scroll(host, ev)
                return
            }
            held = true
        }
        val payload = pointerPayload(host, x(ev), y(ev), 1)
        val phase = if (held || waiting) NNDocument.PointerPhase.DRAG else NNDocument.PointerPhase.MOVE
        NNCore.postInput { pressed?.let { screen.document.pointer(phase, it, payload); if (phase == NNDocument.PointerPhase.MOVE) pathActive = activeMove(it) } }
    }

    /** Chrome's slow path, the twin of iOS's NNDocumentView.keepsTouch: the first move past the slop of a touch whose
     *  element path or document has a touchmove listener that may cancel it (a reorderable list's long-press drag:
     *  @dnd-kit's TouchSensor, react-beautiful-dnd) goes to nn-core before any scroller takes the touch; prevented, the
     *  touch is the page's (held: its moves go on as pointermove + cancelable touchmove), else the next move scrolls (the
     *  scroller catches up from the down). Moves meanwhile go to the page as cancelable touchmoves (Chrome queues them).
     *  Pages without such a listener pay nothing. */
    private fun ask(host: NNScreenView, ev: MotionEvent) {
        waiting = true
        dev.nextnative.render.NNScrollLatch.waiting = true
        val payload = pointerPayload(host, x(ev), y(ev), 1)
        NNCore.postInput {
            val kept = pressed?.let { !screen.document.pointer(NNDocument.PointerPhase.DRAG, it, payload) } ?: false
            host.post {
                if (!waiting) return@post // lifted meanwhile
                waiting = false
                dev.nextnative.render.NNScrollLatch.waiting = false
                if (kept) { held = true; dev.nextnative.render.NNScrollLatch.keep() } else scrollNext = true
            }
        }
    }

    /** nn-core: whether `el` or an ancestor has a touchmove listener that may cancel it (dom-element.js nativeEvents). */
    private fun activeMove(el: NNElement): Boolean =
        generateSequence(el) { it.parent }.any { e -> (e.props["\$events"] as? dev.nextnative.model.NNValue.Arr)?.items?.any { it.string == ACTIVE_MOVE } == true }

    private fun up(host: NNScreenView, ev: MotionEvent) {
        if (!tracking) return
        tracking = false
        // UP can be the first event past the slop. End it like a drag the page kept
        // (pointerup, no click). A long press still needs longPressEnded below.
        if (held || (!longHeld && pastSlop(ev))) {
            val end = pointerPayload(host, x(ev), y(ev), 0)
            NNCore.postInput {
                val el = pressed ?: return@postInput
                pressed = null
                if (pressShown) screen.document.setPressed(el, false)
                screen.document.pointer(NNDocument.PointerPhase.UP, el, end)
            }
            return
        }
        val payload = pointerPayload(host, startX, startY, 0)
        val upTime = ev.eventTime
        val long = longHeld
        NNCore.postInput {
            val el = pressed ?: return@postInput
            pressed = null
            // a tap before its press showed shows it now; its look stays Blink's minimum (NNDocument.releaseTap: a 60 ms tap
            // showed it 12 ms; Chrome keeps :active ~133 ms after the lift)
            if (!pressShown) screen.document.setPressed(el, true)
            screen.document.releaseTap(el)
            // a long-press that opened a menu or tooltip: the finger lifting is no click (Chrome after `contextmenu`)
            if (longPressed) { longPressed = false; screen.document.overlays.longPressEnded(); screen.document.pointer(NNDocument.PointerPhase.UP, el, payload); return@postInput }
            if (long) { screen.document.pointer(NNDocument.PointerPhase.UP, el, payload); return@postInput } // a long press: no tap
            NNTapProbe.clickStart(upTime)
            screen.document.pointer(NNDocument.PointerPhase.UP, el, payload)
            if (screen.document.pointer(NNDocument.PointerPhase.TAP, el, payload)) screen.document.click(el, payload)
            NNTapProbe.clickDone(screen)
        }
    }

    /** The press's finger in `ev` (pointer index 0 is another finger once it lifted first). */
    private fun x(ev: MotionEvent) = ev.getX(ev.findPointerIndex(pointerId).coerceAtLeast(0))
    private fun y(ev: MotionEvent) = ev.getY(ev.findPointerIndex(pointerId).coerceAtLeast(0))

    // a mouse's hover (main): the box last hit, so that moves within it post nothing; a text box's runs (a link in a
    // paragraph) are elements of their own: moves over it are resolved again (setHovered skips an unchanged element)
    private var hoverBox: NNBox? = null

    /** Main: a hover event of a mouse (or a stylus held above the screen): the element under it is `:hover`, the
     *  elements it entered and left get pointer enter/leave (NNDocument.setHovered; iOS: DOM/NNPointer.swift). */
    fun hover(host: NNScreenView, ev: MotionEvent) {
        val exit = ev.actionMasked == MotionEvent.ACTION_HOVER_EXIT
        val hit = if (exit) null else hitTest(host, ev.x, ev.y)?.takeIf { it.box.kind != NNBox.Kind.WEB && it.box.kind != NNBox.Kind.NATIVE }
        if (hit?.box === hoverBox && hit != null && hit.box.kind != NNBox.Kind.TEXT) return
        hoverBox = hit?.box
        // a stylus held above the screen is a pen, as Chrome reports it (setHovered: else a mouse)
        val payload = pointerPayload(host, ev.x, ev.y, 0).let { if (ev.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS) it + ("pointerType" to "pen") else it }
        NNCore.postInput { screen.document.setHovered(hit?.let { screen.document.elementAt(it.box, it.x, it.y) }, payload) }
    }

    private fun stopsFling(host: NNScreenView, from: View?): Boolean {
        var v: android.view.ViewParent? = (from ?: host.page) as android.view.ViewParent
        while (v != null && v !== host) {
            if ((v as? dev.nextnative.render.NNFlinger)?.flinging == true) return true
            v = v.parent
        }
        return false
    }

    /** A touch point as islands' pointer events carry it: `x`/`y` in the root view, `clientX`/`clientY` in the page's
     *  viewport (getBoundingClientRect's origin: NNFormsBridge bounds), CSS px. */
    private fun pointerPayload(host: NNScreenView, x: Float, y: Float, buttons: Int): Map<String, Any?> {
        val density = screen.bundle.fonts.density
        return mapOf("x" to (x / density).toDouble(), "y" to (y / density).toDouble(), "clientX" to ((x - host.insetLeft) / density).toDouble(),
            "clientY" to ((y - host.insetTop) / density).toDouble(), "buttons" to buttons.toDouble())
    }

    /** The page took the touch for a scroll at `ev`, its first move past the slop: pointercancel/out/leave as Chrome sends
     *  when it starts scrolling, and this move's touchmove; the next moves and the lift send touchmove / touchend (pan),
     *  no touchcancel: code that pairs touchstart with touchend (react-use's useLongPress) learns the finger is gone. */
    private fun scroll(host: NNScreenView, ev: MotionEvent) {
        if (!tracking) return
        host.removeCallbacks(showPress)
        dev.nextnative.dom.NNDragTouches.up(null, null, ev.eventTime.toDouble(), false) // a scroll took the touch: pointercancel
        tracking = false
        panning = true
        val payload = pointerPayload(host, startX, startY, 0)
        val at = pointerPayload(host, x(ev), y(ev), 1)
        NNCore.postInput {
            val el = pressed ?: return@postInput
            pressed = null
            panned = el
            if (pressShown) screen.document.setPressed(el, false)
            screen.document.pointer(NNDocument.PointerPhase.SCROLL, el, payload)
            screen.document.pointer(NNDocument.PointerPhase.PAN_MOVE, el, at)
        }
    }

    /** A move (PAN_MOVE) or the end (PAN_END at the lift, PAN_CANCEL) of a touch the page took for a scroll. */
    private fun pan(host: NNScreenView, ev: MotionEvent, phase: NNDocument.PointerPhase) {
        val end = phase != NNDocument.PointerPhase.PAN_MOVE
        if (end) panning = false
        val payload = pointerPayload(host, x(ev), y(ev), if (end) 0 else 1)
        NNCore.postInput {
            val el = panned ?: return@postInput
            if (end) panned = null
            screen.document.pointer(phase, el, payload)
        }
    }

    /** `cancel`: the touch is gone (a second finger, the system took it): pointercancel and touchcancel. */
    private fun release(host: NNScreenView? = null, cancel: Boolean = false) {
        if (!tracking) return
        tracking = false
        val payload = if (cancel && host != null) pointerPayload(host, startX, startY, 0) else null
        NNCore.postInput {
            val el = pressed ?: return@postInput
            pressed = null
            if (pressShown) screen.document.setPressed(el, false)
            if (payload != null) screen.document.pointer(NNDocument.PointerPhase.CANCEL, el, payload)
        }
    }

    // MARK: hit testing (main)

    class Hit(val box: NNBox, val x: Float, val y: Float, val view: View? = null) {
        // Android dispatch ignores animationMatrix. Keep the outer scroll port's local
        // down point so a translated dialog can deliver the stream at its painted position.
        var port: View? = null
        var portX = 0f
        var portY = 0f
        var movedPort = false
    }

    /** The box under (`x`, `y`) in the root view's coordinates, with the point in its view's coordinates (px). */
    fun hitTest(host: NNScreenView, x: Float, y: Float): Hit? {
        // the top layer (fixed boxes of sheets' content: an inline Select's popup in a Sheet) is above the sheets
        host.topFixed?.let { top -> hitChild(host, top, x, y)?.let { return it } }
        // a sheet covers the screen: its content's boxes, or nothing (the scrim, the handle)
        if (host.sheets.takes(x - host.sheets.left, y - host.sheets.top)) return host.sheets.hitTest(this, x - host.sheets.left, y - host.sheets.top)
        // the fixed layer is above the page; only its boxes take touches
        hitChild(host, host.fixed, x, y)?.let { return it }
        return hitChild(host, host.page, x, y)
    }

    /** The box under (`x`, `y`) in `child`, a child of `parent` (the point in `parent`'s coordinates, before its scroll). */
    fun hitIn(parent: ViewGroup, child: View, x: Float, y: Float): Hit? = hitChild(parent, child, x, y)

    private fun hitChild(parent: ViewGroup, child: View, x: Float, y: Float): Hit? {
        point[0] = x + parent.scrollX - child.left
        point[1] = y + parent.scrollY - child.top
        // HWUI draws a child at translate(left, top) · animationMatrix · its transform properties
        val anim = child.animationMatrix
        if (anim != null && !anim.isIdentity && anim.invert(inverse)) inverse.mapPoints(point)
        if (!child.matrix.isIdentity && child.matrix.invert(inverse)) inverse.mapPoints(point)
        val localX = point[0]; val localY = point[1]
        val result = hit(child, localX, localY) ?: return null
        // The scroll view fills its owner. A gap between rows hits the owner itself.
        if (child is NNBoxView && child.scrollHost != null) {
            result.port = child.scrollHost
            result.portX = localX; result.portY = localY
            result.movedPort = false
        }
        if (result.port != null && anim != null && !anim.isIdentity) result.movedPort = true
        return result
    }

    internal fun hit(v: View, x: Float, y: Float): Hit? {
        if (v.visibility != View.VISIBLE) return null
        // a settled layoutId follower (dom/NNLayoutProjection): Motion draws it at opacity 0 in its lead's box, or
        // visibility: hidden; never takes a touch at its own place
        if (v is NNBoxView && v.layoutHidden) return null
        // a web island's page where its in-flow content draws outside the box (its WebView is larger by that ink,
        // web/NNWebIslandView's `outset`): the island's, as on iOS (NNWebIslandView.point(inside:)); NNScreenView hands
        // such a touch to the WebView itself (the framework dispatches only within each parent's bounds)
        if (v is dev.nextnative.web.NNWebOverlayHost) {
            if (x < 0 || y < 0 || x >= v.width || y >= v.height || !v.takes(x, y)) return null
            return Hit(v.sourceBox ?: return null, x, y, v)
        }
        if (v is android.webkit.WebView && v.parent is dev.nextnative.web.NNWebIslandView) {
            if (x < 0 || y < 0 || x >= v.width || y >= v.height) return null
            var p = v.parent
            while (p != null && p !is NNBoxView) p = p.parent
            val box = (p as? NNBoxView)?.tag as? NNBox ?: return null
            return Hit(box, x, y, v)
        }
        if (v is NNBoxView && !v.inClipPath(x, y)) return null // outside its clip-path: no hit, its children's neither
        val inside = x >= 0 && y >= 0 && x < v.width && y < v.height
        if (v is ViewGroup) {
            val clips = v is NNClipView || v is ScrollView || v is HorizontalScrollView
            if (!clips || inside) {
                val n = v.childCount
                for (i in n - 1 downTo 0) {
                    val index = if (v is dev.nextnative.render.NNGroup) v.getChildDrawingOrder(i) else i
                    val child = v.getChildAt(index) ?: continue
                    hitChild(v, child, x, y)?.let { return it }
                }
            }
        }
        if (v is NNBoxView && inside && !v.pointerEventsNone && (!v.ownHidden || v.hitsVisibleRun(x, y))) {
            val box = v.tag as? NNBox ?: return null
            // the fixed layer's root has no element: touches outside its boxes go to the page below
            if (box.owner == null) return null
            return Hit(box, x, y, v)
        }
        return null
    }
}

/** Tap → pixels (`--ez NNTapProbe true`, phase B acceptance 4): for every click, the touch-up time, when nn-core
 *  finished the click (JS, its commit and the flush), when main applied that transaction and the frame that drew it
 *  (FrameMetrics), logged as `NNTap {…}` lines. */
object NNTapProbe {
    @Volatile var enabled = false
        get() = NNDiagnostics.ON && field // NNDiagnostics: only
    /** The last click's touch-up (uptime ms). */
    @Volatile var upUptimeMs = 0L
        private set
    private var clickStartNs = 0L

    /** nn-core, before the click's dispatch. */
    fun clickStart(upTime: Long) {
        if (!enabled) return
        upUptimeMs = upTime
        clickStartNs = SystemClock.elapsedRealtimeNanos()
    }

    /** nn-core, after the click (and its flush): the transaction it posted is the next one main applies. */
    fun clickDone(screen: NNScreen) {
        if (!enabled) return
        NNTapFrames.expect(screen, upUptimeMs, clickStartNs, SystemClock.elapsedRealtimeNanos())
    }
}

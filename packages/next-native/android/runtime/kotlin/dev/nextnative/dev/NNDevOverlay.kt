// The dev button, the twin of ios/Runtime/Dev/NNDevOverlay.swift (debug builds only): next-native's mark in a small floating
// surface, which a drag moves to another corner of the screen (it snaps there and stays there, across launches), above
// the page's bottom bars (a fixed tab bar), the navigation bar and the keyboard. Its badge counts the screen's issues:
// dev errors (compile errors, failed refetches, JS runtime errors, Fast Refresh failures), hints and the web islands the
// DOM scan made (client modules that need a DOM, NNWebIslandView); it turns red while there are errors (not as the compiling pill: its badge is). A tap opens its
// menu: Highlight, Inspect, Reload, the issues (a tap on an error opens Next's overlay for it again, NNDevErrorWeb),
// notices ("Connecting…"). A new error or notice opens the menu (the last good tree stays on screen behind it); it closes
// again once what it opened for is gone. While the app waits on next dev compiling a route the button grows into a pill
// that says so, its mark drawing itself. Its frames and the menu its surface grows into: NNDevMenu. Framework views only;
// main thread.

package dev.nextnative.dev

import dev.nextnative.app.NNSystemBars
import android.app.Activity
import android.graphics.PointF
import android.graphics.RectF
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.TextUtils
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.TextView
import kotlin.math.hypot

class NNDevOverlay(val activity: Activity) {
    companion object { const val COMPILING = "Next.js compiling " }

    enum class Kind { BUILD, FETCH, ISLANDS, NOTICE }
    enum class Corner(val top: Boolean, val leading: Boolean) {
        TOP_LEADING(true, true), TOP_TRAILING(true, false), BOTTOM_LEADING(false, true), BOTTOM_TRAILING(false, false)
    }
    data class Island(val name: String, val why: String)
    class Entry(val kind: Kind, val title: String, val message: String)

    var entries: List<Entry> = emptyList()
        private set
    var islands: List<Island> = emptyList()
        private set
    /** Hints (a tap that waited on a route without a loading.tsx: compiler/tap-waits.ts): counted by the badge, listed in
     *  the menu, never red and never opening it; one per key (a newer one replaces it), until a reload (iOS `hints`). */
    var hints: List<Entry> = emptyList()
        private set
    private val hintKeys = HashMap<Entry, String>()
    var isOpen = false
        private set
    /** The menu opened for an error or notice by itself: it closes again when they are gone. */
    var openedForEntry = false
        private set
    var onTap: (() -> Unit)? = null
    var onReload: (() -> Unit)? = null
    var onInspect: (() -> Unit)? = null
    /** The Highlight tool (dev/NNHighlight): toggles it; `highlighted` says whether it is on (the button's state). */
    var onHighlight: (() -> Unit)? = null
    var highlighted: () -> Boolean = { false }
    /** Inspect mode is on (exclusive with Highlight). */
    var inspecting: () -> Boolean = { false }
    /** Next's error overlay is up (NNDevErrorWeb): the tools stay under it. */
    var covered: () -> Boolean = { false }
    /** The page's bottom bars and the keyboard, px from the window's bottom (NNNavigator.bottomOcclusion). */
    var bottomOcclusion: () -> Int = { 0 }
    val density = activity.resources.displayMetrics.density
    private fun dp(v: Float) = v * density
    val prefs = activity.getSharedPreferences("nn-dev", Activity.MODE_PRIVATE)
    var corner: Corner = Corner.values().firstOrNull { it.name == prefs.getString("corner", null) } ?: Corner.BOTTOM_LEADING
        set(value) { field = value; prefs.edit().putString("corner", value.name).apply(); layout() }
    /** The system bars, px: left, top, right, bottom. */
    var insets = IntArray(4)
        private set

    val stage = NNDevStage(activity).apply { tag = "nn-dev-stage"; clipChildren = false; elevation = 8 * density }
    val mark = NNDevMark(activity)
    val fps = NNDevFPS(activity)
    private var showsFPS = false
    val badge = NNDevBadge(activity)
    val label = TextView(activity).apply {
        tag = "nn-dev-compiling"
        textSize = 13f
        gravity = Gravity.CENTER_VERTICAL
        isSingleLine = true
        ellipsize = TextUtils.TruncateAt.MIDDLE
        alpha = 0f
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    /** The button's surface (it grows into the menu), and the mark's middle in it. */
    val button = NNDevSurface(activity)
    var markAt = PointF()
    lateinit var menu: NNDevMenu
        private set
    /** The open menu. */
    val panel: View get() = menu.panel
    /** What the tools draw and take touches in (the highlight keeps clear of them). */
    val surfaces: List<View> get() = listOf(button)

    /** The button is a pill now (until the grace after `compiling` ended). */
    val isPill: Boolean get() = expanded != null || shownProgress != null

    /** The issues the badge counts (errors and islands; notices are not issues). */
    val count: Int get() = entries.count { it.kind != Kind.NOTICE } + islands.size + hints.size
    val hasErrors: Boolean get() = entries.any { it.kind != Kind.NOTICE }

    /** What the menu lists, as text (automation reads it); null when there is nothing. */
    val text: String? get() = (entries.map { "${it.title}\n${it.message}" } + islands.map { "${it.name}: ${it.why}" } + hints.map { "${it.title}\n${it.message}" })
        .takeIf { it.isNotEmpty() }?.joinToString("\n")

    /** The menu's line about the screen. */
    val status: String get() {
        shownProgress?.let { return it }
        expanded?.let { return "Compiling $it" }
        val errors = entries.count { it.kind != Kind.NOTICE }
        if (errors > 0) return if (errors == 1) "1 error" else "$errors errors"
        entries.firstOrNull()?.let { return it.title }
        if (showsFPS && fps.maxGapMs > 0) return "Max UI ${fps.maxGapMs} ms" + (fps.maxDelayMs?.let { " · JS $it ms" } ?: "")
        return if (count == 0) "No issues" else if (count == 1) "1 issue" else "$count issues"
    }

    /** The agent tree's `dev` (automation/NNAutomation): the button's corner, frame (dp in the content view), badge and
     *  menu; iOS's names. */
    val info: Map<String, Any?> get() {
        fun box(v: View): List<Double> {
            var x = 0f; var y = 0f; var p: View? = v
            while (p != null && p !== stage) { x += p.left; y += p.top; p = p.parent as? View }
            return listOf(x, y, v.width.toFloat(), v.height.toFloat()).map { Math.round(it / density * 10) / 10.0 }
        }
        return mapOf(
            "corner" to corner.name.lowercase().split('_').let { it[0] + it[1].replaceFirstChar(Char::uppercase) },
            "count" to count, "errors" to entries.count { it.kind != Kind.NOTICE }, "hints" to hints.size, "open" to isOpen, "text" to (text ?: ""), "busy" to busy,
            "compiling" to (expanded?.let { "$COMPILING$it…" } ?: ""), "progress" to (shownProgress ?: ""),
            "frame" to box(button), "panel" to if (isOpen) box(panel) else emptyList(),
            "fpsEnabled" to showsFPS, "fps" to fps.value, "maxFrameGapMs" to fps.maxGapMs,
            "jsDelayMs" to fps.jsDelayMs, "maxJsDelayMs" to fps.maxDelayMs,
            "memoryMiB" to fps.readings?.memoryMiB, "nativeViews" to fps.readings?.nativeViews,
            "virtualRowsBuilt" to fps.readings?.rows?.built, "virtualRowsTotal" to fps.readings?.rows?.total)
    }

    /** Nothing on screen yet (a launch waiting for `next dev`): the mark draws itself, as next dev's indicator does while a
     *  route renders and the browser's progress bar, instead of a blank page that looks frozen. Main. */
    var busy = false
        set(value) { field = value; mark.drawing = value || isPill }

    // The menu reuses the button's surface and the inspector panel sits above it.
    val buttonVisible: Boolean get() = !isOpen && !inspecting() && !covered() && button.isShown && button.alpha > 0f

    /** A plain dev load leaves the button at its usual size. */
    private var ring: View? = null
    var loading: Boolean
        get() = ring != null
        set(value) {
            if (value == loading) return
            if (!value) { ring?.let { button.content.removeView(it) }; ring = null; return }
            val arc = object : View(activity) {
                val pen = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
                    style = android.graphics.Paint.Style.STROKE
                    strokeCap = android.graphics.Paint.Cap.ROUND
                    strokeWidth = dp(2f)
                }
                override fun onDraw(canvas: android.graphics.Canvas) {
                    pen.color = mark.color
                    val spin = android.animation.ValueAnimator.areAnimatorsEnabled()
                    val angle = if (spin) android.os.SystemClock.uptimeMillis() % 850 * 360f / 850 else 0f
                    canvas.drawArc(dp(1f), dp(1f), dp(37f), dp(37f), angle, 252f, false, pen)
                    if (spin) postInvalidateOnAnimation()
                }
            }
            button.content.addView(arc)
            arc.put(markAt.x - dp(19f), markAt.y - dp(19f), dp(38f), dp(38f))
            ring = arc
        }

    /** The app waits on next dev compiling the route `compiling` (NNDevClient): the button grows into a pill, its mark
     *  drawing itself and `Next.js compiling /todos…` beside it (next dev's indicator says `Compiling` beside its N in the
     *  browser), and shrinks back when the page arrives (null). A wait without a compile (a slow server) leaves it a
     *  circle. Main. iOS: NNDevOverlay.compiling. */
    var compiling: String? = null
        set(value) {
            if (value == field) return
            field = value
            stage.removeCallbacks(collapse)
            // (next dev's `built` and the page's answer come moments apart, and a compile can follow another: a short
            // grace keeps the pill from flickering shut between them)
            if (value != null) morph() else stage.postDelayed(collapse, 250)
        }
    private val collapse = Runnable { morph() }
    /** The route of the open pill. */
    var expanded: String? = null
        private set
    /** A big app's first build: the companion's progress while the dev bundle waits on it (NNDevClient.get), as the
     *  pill's text, `Building your app… 35 s · 1,204 modules`, before any compiling route (null: the bundle arrived).
     *  Main. iOS: NNDevOverlay.progress. */
    var progress: String? = null
        set(value) { if (value != field) { field = value; morph() } }
    /** The progress the open pill shows. */
    private var shownProgress: String? = null
    /** The pill's text shows (an open menu the button grew into says it itself). */
    val showsLabel: Boolean get() = isPill && !isOpen

    private fun morph() {
        val text = progress
        val route = if (text == null) compiling else null
        if (route == expanded && text == shownProgress) return
        val ticking = text != null && shownProgress != null // (the seconds and modules move on: the pill refits)
        expanded = route
        shownProgress = text
        if (text != null) label.text = text
        else if (route != null) label.text = SpannableString("$COMPILING$route…").apply { setSpan(StyleSpan(Typeface.BOLD), COMPILING.length, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
        mark.drawing = busy || isPill
        if (android.os.Build.VERSION.SDK_INT >= 30) button.stateDescription = text ?: route?.let { COMPILING + it }
        render()
        if (ticking) animate(250, 0f) else animate(if (isPill) 430 else 330, if (isPill) 0.22f else 0.05f)
    }

    /** Adds the tools above the activity's content (main). */
    fun install() {
        activity.addContentView(stage, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        for (v in listOf<View>(mark, label, fps)) button.content.addView(v)
        fps.onChange = { reading ->
            if (!isPill && android.os.Build.VERSION.SDK_INT >= 30) {
                button.stateDescription = reading
            }
        }
        button.addView(badge)
        button.over.add(badge)
        button.tag = "nn-dev-button"
        button.setOnTouchListener(Drag())
        button.setOnClickListener { toggle() }
        stage.addView(button)
        menu = NNDevMenu(this)
        button.content.addView(menu.panel)
        render()
        layout()
        stage.setOnApplyWindowInsetsListener { _, i ->
            val bars = NNSystemBars.insets(i)
            insets = intArrayOf(bars.left, bars.top, bars.right, bars.bottom)
            place()
            i
        }
        stage.onPlace = { place() }
        stage.onColors = { button.paint(); render(); layout() }
        stage.requestApplyInsets()
        // after every layout: the page's bottom bars come and go with its screens (the launch screen's lay out after this)
        activity.window.decorView.viewTreeObserver.addOnGlobalLayoutListener { place() }
        place()
    }

    /** Where the tools may be: the window less its bars and their margins, above the page's bottom bars. */
    var area = RectF()
        private set

    private fun measured() = RectF(insets[0] + dp(12f), insets[1] + dp(8f), stage.width - insets[2] - dp(12f), stage.height - maxOf(insets[3], bottomOcclusion()) - dp(8f))

    /** The tools where they belong (main; after every layout, they move only when their room changed). */
    fun place() {
        if (!::menu.isInitialized || stage.width == 0) return
        // a view added to the activity later (a sign-in sheet's panel) is over them
        // (after this layout: raised during it, the parent's loop over its children would skip the new view, left at 0 x 0)
        if (under()) stage.post { if (under()) raise() }
        if (measured() != area) layout()
    }

    private fun under() = (stage.parent as? ViewGroup)?.let { it.getChildAt(it.childCount - 1) !== stage } == true && !covered()

    /** Everything where the state puts it. */
    fun layout() {
        if (!::menu.isInitialized || stage.width == 0) return
        area = measured()
        stage.settle { menu.layout() }
    }

    /** [layout], moving there as one spring. */
    fun animate(ms: Long, bounce: Float, done: (() -> Unit)? = null) {
        if (!::menu.isInitialized || stage.width == 0) { done?.invoke(); return }
        area = measured()
        stage.animate(ms, bounce, done) { menu.layout() }
    }

    /** Over the app's views (a new page's view comes after them). */
    fun raise() = stage.bringToFront()

    // MARK: issues

    /** An error or notice (one per kind: a newer one replaces it); opens the menu unless `open` is false (an error the
     *  app's own boundary caught: the badge only, as Chrome's issues badge). */
    fun show(kind: Kind, title: String, message: String, open: Boolean = true) {
        entries = listOf(Entry(kind, title, message.trim())) + entries.filter { it.kind != kind }
        if (!isOpen && open) setOpen(true, forEntry = true) else changed()
        raise()
    }

    /** Fixed, or gone (only one of `kind`, when given). */
    fun hide(kind: Kind? = null) {
        val left = entries.filter { kind != null && it.kind != kind }
        if (left.size == entries.size) return
        entries = left
        if (left.isEmpty() && openedForEntry) setOpen(false) else changed()
    }

    /** A hint (`key`: a newer one replaces it); the badge only. */
    fun hint(key: String, title: String, message: String) {
        val e = Entry(Kind.NOTICE, title, message.trim())
        hints = listOf(e) + hints.filter { hintKeys[it] != key }
        hintKeys.keys.retainAll(hints.toSet())
        hintKeys[e] = key
        changed()
        raise()
    }

    fun clearHints() {
        if (hints.isEmpty()) return
        hints = emptyList()
        hintKeys.clear()
        changed()
    }

    /** The web islands on screen now. */
    fun update(islands: List<Island>) {
        place()
        raise()
        if (islands == this.islands) return
        this.islands = islands
        changed()
    }

    /** The issues or a tool's state changed: the open menu fits them. */
    fun changed() {
        if (!::menu.isInitialized) return
        render()
        if (isOpen) animate(300, 0f) else layout()
    }

    fun toggle() = setOpen(!isOpen)

    fun setOpen(on: Boolean) = setOpen(on, false)

    private fun setOpen(on: Boolean, forEntry: Boolean) {
        if (on == isOpen || !::menu.isInitialized) return
        openedForEntry = on && forEntry
        isOpen = on
        menu.willOpen(on)
        render()
        animate(if (on) 430 else 340, if (on) 0.2f else 0.06f, { if (isOpen == on) menu.didOpen(on) })
        menu.animateOpen(on)
    }

    /** The tools. */
    val tools: List<NNDevTool> get() = listOfNotNull(
        onHighlight?.let { NNDevTool("highlight", "Highlight", highlighted()) },
        onInspect?.let { NNDevTool("inspect", "Inspect", inspecting()) },
        onReload?.let { NNDevTool("reload", "Reload") },
        NNDevTool("fps", "FPS + JS", showsFPS),
        if (NNGo.enabled) NNDevTool("home", "Go home") else null) // Next Native Go: back to its projects

    fun run(id: String) {
        when (id) {
            "highlight" -> { setOpen(false); onHighlight?.invoke() }
            "inspect" -> { setOpen(false); onInspect?.invoke() }
            "reload" -> { setOpen(false); onReload?.invoke() }
            "fps" -> { showsFPS = !showsFPS; fps.clearPeak(); setOpen(false) }
            "home" -> { setOpen(false); android.os.Handler(android.os.Looper.getMainLooper()).post { NNGo.goHome() } }
        }
        render()
    }

    private fun render() {
        if (!::menu.isInitialized) return
        if (loading && !buttonVisible) loading = false
        button.error = hasErrors && !isOpen && !isPill // (compiling is normal work: the pill is neutral, the badge says the errors)
        mark.color = if (!button.error && (highlighted() || inspecting())) button.colors.accent else button.ink
        val visible = showsFPS && !isOpen && !isPill
        mark.visibility = if (visible) View.INVISIBLE else View.VISIBLE
        fps.ink = mark.color
        fps.visibility = if (visible) View.VISIBLE else View.INVISIBLE
        label.setTextColor(button.ink)
        val c = button.colors
        if (button.error) badge.set(count, android.graphics.Color.WHITE, NNDevColors.errorSurface) else badge.set(count, if (hasErrors) c.red else c.accent, c.onAccent)
        val errors = entries.count { it.kind != Kind.NOTICE }
        val islandsText = if (islands.size == 1) "1 web island" else "${islands.size} web islands"
        button.contentDescription = "next-native dev tools: ${if (errors == 1) "1 error" else "$errors errors"}, $islandsText" +
            if (hints.isEmpty()) "" else if (hints.size == 1) ", 1 hint" else ", ${hints.size} hints"
        menu.render()
    }

    // MARK: gestures

    /** How far a drag has moved the button from its corner. */
    var dragX = 0f
        private set
    var dragY = 0f
        private set
    var dragging = false
        private set

    /** A drag moves the button; on release it snaps to the nearest corner. A touch that does not move past the touch slop
     *  is a tap. On an open menu the button grew into, only the mark is the button. */
    private inner class Drag : View.OnTouchListener {
        private var x0 = 0f
        private var y0 = 0f
        private var live = false
        private var reopen = false
        private var forEntry = false
        private var velocity: VelocityTracker? = null
        private val slop = ViewConfiguration.get(activity).scaledTouchSlop

        private fun lift(on: Boolean) = button.press(if (on) 1.08f else 1f, if (on) 120 else 350, if (on) 0f else 0.35f)

        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    live = !isOpen || hypot(e.x - markAt.x, e.y - markAt.y) < dp(28f)
                    x0 = e.rawX; y0 = e.rawY; dragging = false
                    velocity?.recycle(); velocity = VelocityTracker.obtain().also { it.addMovement(e) }
                    if (!live) return true
                    if (!isOpen) button.press(0.94f, 90, 0f)
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!live) return true
                    velocity?.addMovement(MotionEvent.obtain(e).apply { setLocation(e.rawX, e.rawY) })
                    val dx = e.rawX - x0; val dy = e.rawY - y0
                    if (!dragging && hypot(dx, dy) > slop) {
                        dragging = true
                        reopen = isOpen
                        forEntry = openedForEntry
                        if (isOpen) { setOpen(false); openedForEntry = forEntry }
                        v.parent?.requestDisallowInterceptTouchEvent(true)
                        lift(true)
                    }
                    if (dragging) { dragX = dx; dragY = dy; layout() }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    velocity?.computeCurrentVelocity(1000)
                    val vx = velocity?.xVelocity ?: 0f
                    val vy = velocity?.yVelocity ?: 0f
                    velocity?.recycle(); velocity = null
                    if (!live) return true
                    if (dragging) {
                        val r = menu.rest
                        dragging = false
                        drop(r.centerX() + vx * 0.15f, r.centerY() + vy * 0.15f, if (reopen) ({ if (!isOpen) setOpen(true, forEntry) }) else null) // a flick goes where it was thrown
                        lift(false)
                    } else {
                        lift(false)
                        if (e.actionMasked == MotionEvent.ACTION_UP) v.performClick()
                    }
                    live = false
                }
            }
            return true
        }
    }

    /** The end of a drag at (`x`, `y`), px in the stage: the button snaps to the nearest corner, moving there from where the
     *  drag left it. */
    fun drop(x: Float, y: Float, done: (() -> Unit)? = null) {
        area = measured()
        stage.animate(420, 0.28f, done) {
            dragX = 0f
            dragY = 0f
            corner = Corner.values().first { it.leading == (x < stage.width / 2f) && it.top == (y < stage.height / 2f) }
        }
    }
}

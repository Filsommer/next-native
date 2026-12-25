// The in-app inspector panel (SPEC §13.4), the twin of ios/Runtime/Inspector/NNInspectorView.swift's panel: a dark sheet
// across the window's width with the element's tag, its parent, its JSX in the editor, a prompt about it for an AI agent
// on the computer's clipboard (the companion writes it: cli/dev/copy-element.ts) and close, over the record as text (dev/NNInspectorText: source links, element, rules with overridden declarations struck through and inactive
// ones dimmed with the reason, box model, native decisions, computed values). A short hint while nothing is picked;
// dragged by its header; moved off an element picked under it. automation/NNAutomation owns inspect mode (the picks, the
// highlight, the record) and drives it; `Touches` starts it. Debug builds only (dev/ is left out of release builds).
// Main thread.

package dev.nextnative.dev

import dev.nextnative.app.NNSystemBars
import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.text.SpannableStringBuilder
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.AbsoluteSizeSpan
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.StrikethroughSpan
import android.text.style.TypefaceSpan
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.Window
import android.view.WindowInsets
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.WeakHashMap

@SuppressLint("ViewConstructor", "SetTextI18n", "ClickableViewAccessibility")
class NNInspectorPanel private constructor(activity: Activity) : FrameLayout(activity) {
    companion object {
        private var current: NNInspectorPanel? = null
        /** The panel's buttons (NNAutomation): the parent, copy and close. */
        var onParent: (() -> Unit)? = null
        var onCopy: (() -> Unit)? = null
        var onClose: (() -> Unit)? = null

        /** Inspect mode started: the panel with its hint unless an element is shown. */
        fun start(activity: Activity) {
            val p = install(activity)
            p.title.text = "Tap an element to inspect it"
            if (p.source == null && p.generation == 0) p.showHint()
        }

        /** An element was picked (`title` its tag, `border` its border box in window CSS px or null): the panel moves
         *  off it and waits for its record; returns the generation `show` must carry. */
        fun selecting(activity: Activity, title: String, border: DoubleArray?): Int {
            val p = install(activity)
            p.generation++
            p.select(title, border)
            return p.generation
        }

        /** The record of the element `selecting` returned `generation` for (dropped if another was picked since). */
        fun show(generation: Int, record: Map<String, Any?>?, error: String? = null) {
            val p = current ?: return
            if (generation != p.generation) return
            p.source = NNInspectorSource.Location.from((record?.get("source") as? Map<*, *>)?.get("element"))
            p.text.text = if (record != null) p.spans(NNInspectorText.render(record)) else "Could not inspect it: $error"
            p.scroll.scrollTo(0, 0)
        }

        /** Scrolls the record by `dy` CSS px (agents: `inspector {scroll: dy}`). */
        fun scrollBy(dy: Double) {
            val p = current ?: return
            val max = maxOf(0, p.text.height - p.scroll.height + p.scroll.paddingBottom)
            p.scroll.scrollTo(0, (p.scroll.scrollY + dy * p.d).toInt().coerceIn(0, max))
        }

        /** </>: the shown element's JSX in the editor (agents: `inspector {open: true}`); false when it has none. */
        fun openSelected(): Boolean = current?.source?.let { open(it); true } ?: false

        /** Copy for AI: asked (`nodeId`); the companion's answer is `copied`. */
        fun copy(nodeId: Int) {
            current?.say("Copying…", 10_000) // (no companion left: no answer)
            NNDevClient.shared?.sendToCompanion(mapOf("type" to "copy-element", "nodeId" to nodeId))
        }

        /** The companion copied it, or why not: said in the header for a moment. */
        fun copied(error: String?) { current?.showCopied(error) }

        /** The panel, shown (a picture of the element leaves it out). */
        val shown: View? get() = current?.takeIf { it.isShown }

        fun close() {
            current?.let { (it.parent as? ViewGroup)?.removeView(it) }
            current = null
        }

        /** Visible, for touch routing: a touch at window px (`x`, `y`) on it is the panel's. */
        fun contains(x: Float, y: Float): Boolean = current?.let { p -> p.isShown && x >= p.left && x < p.right && y >= p.top && y < p.bottom } == true

        /** The companion opens the file in the developer's editor. */
        fun open(l: NNInspectorSource.Location) {
            NNDevClient.shared?.sendToCompanion(mapOf("type" to "open-editor", "file" to l.file, "line" to l.line, "column" to l.column))
        }

        private fun install(activity: Activity): NNInspectorPanel {
            val root = activity.window.decorView as ViewGroup
            current?.let { if (it.parent === root) { it.bringToFront(); return it } else close() }
            val p = NNInspectorPanel(activity)
            root.addView(p, LayoutParams(LayoutParams.MATCH_PARENT, 0, Gravity.TOP))
            p.elevation = 1e4f + 1 // above the box-model overlay
            p.visibility = INVISIBLE
            current = p
            return p
        }
    }

    private val d = resources.displayMetrics.density
    private fun dp(v: Float) = (v * d + 0.5f).toInt()
    private val title = TextView(activity)
    private val text = TextView(activity)
    private val scroll = ScrollView(activity)
    private var source: NNInspectorSource.Location? = null
    private var generation = 0
    private var name = ""
    private val copy = ImageView(activity)
    private val uncopied = Runnable { copy.setImageDrawable(icon("copy")); if (name.isNotEmpty()) title.text = name }
    private fun icon(name: String) = NNDevIcon(name, dp(20f), Color.WHITE)

    private fun showCopied(error: String?) {
        say(if (error == null) "Copied" else "Not copied: $error", if (error == null) 1800 else 4000)
        if (error == null) copy.setImageDrawable(icon("copied"))
        announceForAccessibility(title.text)
    }

    /** [text] in the header's title for a moment, then the element's again. */
    private fun say(text: String, ms: Long) {
        title.text = text
        removeCallbacks(uncopied)
        postDelayed(uncopied, ms)
    }

    init {
        background = GradientDrawable().apply { setColor(0xFA1C1C1E.toInt()); cornerRadius = 18 * d; setStroke(maxOf(1, dp(0.5f)), 0x33FFFFFF) } // the outline: apart from dark pages
        isClickable = true // touches on it never reach the page
        clipToOutline = true
        val grip = View(activity).apply { background = GradientDrawable().apply { setColor(0x59FFFFFF); cornerRadius = 2.5f * d } }
        addView(grip, LayoutParams(dp(36f), dp(5f), Gravity.CENTER_HORIZONTAL).apply { topMargin = dp(5f) })
        title.apply { setTextColor(Color.WHITE); textSize = 13f; typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD); maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END; gravity = Gravity.CENTER_VERTICAL }
        val header = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL; contentDescription = "nn-inspector-header" }
        header.addView(title, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1f))
        for ((icon, label, action) in listOf(Triple("parent", "Select the parent") { onParent?.invoke() }, Triple("source", "Open the JSX in the editor") { openSelected() },
            Triple("copy", "Copy for AI") { onCopy?.invoke() }, Triple("close", "Close the inspector") { onClose?.invoke() })) {
            header.addView((if (icon == "copy") copy else ImageView(activity)).apply {
                setImageDrawable(icon(icon)); scaleType = ImageView.ScaleType.CENTER; contentDescription = label
                setOnClickListener { action() }
            }, LinearLayout.LayoutParams(dp(40f), LinearLayout.LayoutParams.MATCH_PARENT))
        }
        header.setOnTouchListener(Drag())
        text.apply { setTextColor(Color.WHITE); textSize = 12f; movementMethod = LinkMovementMethod.getInstance(); highlightColor = 0x338CBFFF; setPadding(dp(0f), dp(4f), dp(10f), dp(16f)) }
        scroll.addView(text)
        scroll.isVerticalScrollBarEnabled = true
        val stack = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        stack.addView(header, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(36f)))
        stack.addView(scroll, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        addView(stack, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT).apply { topMargin = dp(10f); leftMargin = dp(14f); rightMargin = dp(8f) })
        setOnApplyWindowInsetsListener { _, i -> place(); i }
    }

    // MARK: place

    /** The window's system bars (px): left, top, right, bottom. */
    private fun bars(): IntArray {
        val i = (parent as? View)?.rootWindowInsets?.let { NNSystemBars.insets(it, keyboard = true) }
        return intArrayOf(i?.left ?: 0, i?.top ?: 0, i?.right ?: 0, i?.bottom ?: 0)
    }

    private var y = 0
    private var h = 0

    /** `height` px at `top` (window px), moved inside the system bars (4 dp in) and 8 dp in from the sides. */
    private fun move(top: Int, height: Int) {
        val root = parent as? View ?: return
        val b = bars()
        val minY = b[1] + dp(4f)
        val maxY = root.height - b[3] - dp(4f)
        h = minOf(height, maxOf(0, maxY - minY))
        y = top.coerceIn(minY, maxOf(minY, maxY - h))
        place()
    }

    private fun place() {
        val lp = layoutParams as? LayoutParams ?: return
        val b = bars()
        if (lp.topMargin == y && lp.height == h && lp.leftMargin == b[0] + dp(8f) && lp.rightMargin == b[2] + dp(8f)) return
        lp.topMargin = y; lp.height = h; lp.leftMargin = b[0] + dp(8f); lp.rightMargin = b[2] + dp(8f)
        layoutParams = lp
    }

    private fun select(name: String, border: DoubleArray?) {
        val root = parent as? View ?: return
        this.name = name
        title.text = name
        source = null
        text.text = ""
        val height = (root.height * 0.44).toInt()
        // where it was, unless that covers the element: then the half of the window the element is not in
        val top = border?.let { it[1] * d } ?: 0.0
        val bottom = border?.let { (it[1] + it[3]) * d } ?: 0.0
        val wasShown = visibility == VISIBLE
        move(y, height)
        if (border == null || !wasShown || (top < y + h && bottom > y)) move(if ((top + bottom) / 2 > root.height / 2) 0 else root.height, height)
        visibility = VISIBLE
    }

    private fun showHint() {
        val root = parent as? View ?: return
        // at the bottom, as short as its text (`root` may not be laid out yet on a first start: then a frame later)
        if (root.height == 0) { post { if (generation == 0) showHint() }; return }
        move(root.height, dp(130f))
        visibility = VISIBLE
        text.text = SpannableStringBuilder("Tap any element. Scroll as usual. The header's icons select its parent, open its JSX in your editor and copy a prompt about it for your AI agent.").apply {
            setSpan(ForegroundColorSpan(0xB3FFFFFF.toInt()), 0, length, 0)
            setSpan(AbsoluteSizeSpan(14, true), 0, length, 0)
        }
    }

    /** NNInspectorText's runs as spans; links open the editor. */
    private fun spans(runs: List<NNInspectorText.Run>): CharSequence {
        val s = SpannableStringBuilder()
        for (r in runs) {
            val start = s.length
            s.append(r.text)
            val end = s.length
            if (start == end) continue
            s.setSpan(ForegroundColorSpan(r.color), start, end, 0)
            val (size, mono, bold) = when (r.font) {
                NNInspectorText.Font.CODE -> Triple(12, true, false)
                NNInspectorText.Font.CODE_BOLD -> Triple(12, true, true)
                NNInspectorText.Font.SMALL -> Triple(11, false, false)
                NNInspectorText.Font.HEADING -> Triple(11, false, true)
            }
            s.setSpan(AbsoluteSizeSpan(size, true), start, end, 0)
            if (mono) s.setSpan(TypefaceSpan("monospace"), start, end, 0)
            if (bold) s.setSpan(android.text.style.StyleSpan(Typeface.BOLD), start, end, 0)
            if (r.struck) s.setSpan(StrikethroughSpan(), start, end, 0)
            r.link?.let { l ->
                s.setSpan(object : ClickableSpan() {
                    override fun onClick(widget: View) = open(l)
                    override fun updateDrawState(ds: TextPaint) { ds.color = r.color; ds.isUnderlineText = true }
                }, start, end, 0)
            }
        }
        return s
    }

    /** A drag on the header moves the panel up or down. */
    private inner class Drag : OnTouchListener {
        private var startRaw = 0f
        private var startY = 0
        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> { startRaw = e.rawY; startY = y }
                MotionEvent.ACTION_MOVE -> move(startY + (e.rawY - startRaw).toInt(), h)
            }
            return true
        }
    }

    /**
     * The activity window's touches before its views (a Window.Callback in front of the activity, installed by the dev
     * client: nothing in the runtime's touch path changes):
     *   * a three-finger long press (two fingers on the emulator, whose window can make no more: Ctrl-drag, as iOS's
     *     simulator) toggles inspect mode; the app gets a cancel and none of the gesture's touches after it;
     *   * in inspect mode a tap (down and up within the touch slop and the long-press timeout) off the panel and the
     *     dev button selects what a finger there would touch (`NNInspectorOverlay.tap`); the app gets a cancel, so
     *     drags still scroll the page.
     */
    class Touches private constructor(private val window: Window, private val inner: Window.Callback, private val toggle: () -> Unit) : Window.Callback by inner {
        companion object {
            private val installed = WeakHashMap<Window, Touches>()
            private val emulator = android.os.Build.HARDWARE.let { it == "ranchu" || it == "goldfish" }
            /** Fingers the long press takes. */
            val fingers = if (emulator) 2 else 3
            const val PRESS_MS = 600L

            fun install(activity: Activity, toggle: () -> Unit) {
                val w = activity.window
                installed[w]?.let { return }
                val t = Touches(w, w.callback, toggle)
                w.callback = t
                installed[w] = t
            }
        }

        private val main = Handler(Looper.getMainLooper())
        private val slop = ViewConfiguration.get(window.context).scaledTouchSlop.toFloat()
        private var pressAt: FloatArray? = null // the long press's fingers (x, y pairs) while armed
        private val pressed = Runnable { pressAt = null; swallow = true; cancelApp(); toggle() }
        private var swallow = false
        private var tapDown: FloatArray? = null // x, y
        private var tapTime = 0L

        private fun cancelApp() {
            val now = android.os.SystemClock.uptimeMillis()
            val cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
            inner.dispatchTouchEvent(cancel)
            cancel.recycle()
        }

        private fun disarm() { if (pressAt != null) { pressAt = null; main.removeCallbacks(pressed) } }

        override fun dispatchTouchEvent(e: MotionEvent): Boolean {
            val action = e.actionMasked
            if (swallow) { // the rest of the gesture that toggled inspect mode
                if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) swallow = false
                return true
            }
            when (action) {
                MotionEvent.ACTION_POINTER_DOWN -> {
                    tapDown = null // more than one finger: not a pick
                    disarm()
                    if (e.pointerCount == fingers) {
                        pressAt = FloatArray(fingers * 2) { i -> if (i % 2 == 0) e.getX(i / 2) else e.getY(i / 2) }
                        main.postDelayed(pressed, PRESS_MS)
                    }
                }
                MotionEvent.ACTION_MOVE -> pressAt?.let { at ->
                    if (e.pointerCount != fingers || (0 until fingers).any { i -> Math.hypot((e.getX(i) - at[i * 2]).toDouble(), (e.getY(i) - at[i * 2 + 1]).toDouble()) > slop }) disarm()
                }
                MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> disarm()
            }
            if (NNInspectorOverlay.picking) when (action) {
                MotionEvent.ACTION_DOWN -> {
                    val loc = IntArray(2)
                    val excluded = NNInspectorPanel.contains(e.x, e.y) || NNHighlight.exclude().any { v ->
                        v.isShown && v.getLocationInWindow(loc).let { e.x >= loc[0] && e.x < loc[0] + v.width && e.y >= loc[1] && e.y < loc[1] + v.height }
                    }
                    tapDown = if (excluded) null else floatArrayOf(e.x, e.y)
                    tapTime = e.eventTime
                }
                MotionEvent.ACTION_UP -> {
                    val t = tapDown
                    tapDown = null
                    if (t != null && Math.hypot((e.x - t[0]).toDouble(), (e.y - t[1]).toDouble()) < slop && e.eventTime - tapTime < ViewConfiguration.getLongPressTimeout()) {
                        val cancel = MotionEvent.obtain(e).apply { setAction(MotionEvent.ACTION_CANCEL) }
                        inner.dispatchTouchEvent(cancel)
                        cancel.recycle()
                        val density = window.context.resources.displayMetrics.density
                        NNInspectorOverlay.tap(e.x / density.toDouble(), e.y / density.toDouble())
                        return true
                    }
                }
            }
            return inner.dispatchTouchEvent(e)
        }
    }
}

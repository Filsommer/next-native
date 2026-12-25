// The dev button's Highlight tool, the twin of ios/Runtime/Dev/NNHighlight.swift (debug builds only): every element on
// screen outlined by how it is rendered, with a legend. Views of server-rendered markup (Flight), of a client component
// (the islands' React on Hermes), of a Base UI / Radix shim (runtime/dev/inspect.js `__nnHighlightShims`), web islands
// (a WebView, SPEC §12), virtualized list rows (dom/NNVirtualList), and overlays presented natively (a sheet:
// dom/NNSheets) or drawn by their CSS (dom/NNOverlays: inline, modal, popover, menu and callout are the app's markup on
// Android). Where an element's kind differs from its parent's, a small label names it. A tap explains the element under
// it (the web island's reason, as the CLI prints it; the native view's class) instead of reaching the app; the page
// still scrolls. nn-core classifies every 500 ms; main draws each frame from the boxes' views. Nothing runs while off.

package dev.nextnative.dev

import android.app.Activity
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.Window
import android.widget.FrameLayout
import android.widget.TextView
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNNavigator
import dev.nextnative.app.NNScreen
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNElement
import dev.nextnative.js.NNIslands
import dev.nextnative.model.NNJSON
import dev.nextnative.runtime.MainActivity
import org.json.JSONObject

object NNHighlight {
    enum class Kind(val title: String, val color: Int) {
        SERVER("server markup", Color.rgb(51, 140, 242)),
        CLIENT("client component", Color.rgb(33, 191, 89)),
        SHIM("Base UI / Radix shim", Color.rgb(158, 89, 242)),
        WEB("web island", Color.rgb(242, 64, 64)),
        ROW("list row", Color.rgb(242, 153, 26)),
        SYSTEM("system overlay", Color.rgb(26, 191, 204)),
        CSS("CSS overlay", Color.rgb(230, 77, 179));
        val key: String get() = name.lowercase()
    }

    /** One outlined element: its box (main reads the box's view), and a label where its kind differs from its parent's. */
    class Mark(val element: NNElement, val box: NNBox, val kind: Kind, val label: String?, val presented: Boolean = false)

    private val main = Handler(Looper.getMainLooper())
    @Volatile var isOn = false
        private set
    /** nn-core → main: the last classification. */
    @Volatile private var marks: List<Mark> = emptyList()
    private var shims: Map<Int, String> = emptyMap() // nn-core
    private var view: HighlightView? = null
    private var filter: TapFilter? = null
    /** What the card shows (main), and the frames main drew last (dp in the content view; agents read them). */
    @Volatile private var cardText: String? = null
    @Volatile private var drawn: List<Pair<Mark, RectF>> = emptyList()
    /** The dev button and its panel (dev/NNDevOverlay): their taps are theirs. */
    var exclude: () -> List<View> = { emptyList() }
    var raise: () -> Unit = {}
    var onChange: (() -> Unit)? = null

    /** The agent tree's `dev.highlight` (any thread): on, counts per kind, the labelled marks and the card's text. */
    val info: Map<String, Any?> get() {
        val d = drawn
        val counts = LinkedHashMap<String, Int>()
        for ((m, _) in d) counts[m.kind.key] = (counts[m.kind.key] ?: 0) + 1
        return mapOf("on" to isOn, "counts" to counts, "card" to (cardText ?: ""),
            "labels" to d.filter { it.first.label != null }.map { (m, r) ->
                mapOf("kind" to m.kind.key, "label" to m.label, "frame" to listOf(r.left, r.top, r.width(), r.height()).map { Math.round(it * 10) / 10.0 })
            })
    }

    /** main */
    fun toggle(activity: Activity) = set(activity, !isOn)

    /** main */
    fun set(activity: Activity, on: Boolean) {
        if (on == isOn) return
        if (on) dev.nextnative.automation.NNAutomation.stopInspector() // exclusive modes, as on iOS
        isOn = on
        if (on) start(activity) else stop()
        onChange?.invoke()
    }

    private fun start(activity: Activity) {
        val content = activity.findViewById<ViewGroup>(android.R.id.content)
        val v = HighlightView(activity)
        content.addView(v, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        view = v
        raise() // the dev button and its menu stay above the marks
        val f = TapFilter(activity.window, activity.window.callback)
        activity.window.callback = f
        filter = f
        NNCore.post { loop++; classify(loop, force = true) }
    }

    private fun stop() {
        view?.let { (it.parent as? ViewGroup)?.removeView(it) }
        view = null
        filter?.let { if (it.window.callback === it) it.window.callback = it.inner }
        filter = null
        marks = emptyList()
        drawn = emptyList()
        cardText = null
    }

    // ---- nn-core: classifying

    private var shimsAt = 0L
    /** nn-core: the running classify loop (a toggle off and on starts a new one; the old one ends). */
    private var loop = 0

    private fun screen(): NNScreen? = NNDevClient.shared?.screen ?: NNNavigator.top ?: MainActivity.current?.currentScreen

    /** nn-core: the marks of the screen's document; again in 500 ms while on. */
    fun classify(generation: Int = loop, force: Boolean = false) {
        if (!isOn || generation != loop) return
        val screen = screen()
        val doc = screen?.document
        val root = doc?.root
        if (doc != null && root != null) {
            val now = SystemClock.uptimeMillis()
            if (force || now - shimsAt > 500) { // one JS call for every element a shim drew
                shimsAt = now
                val json = NNIslands.callJS("__nnHighlightShims") as? String ?: "{}"
                shims = try { JSONObject(json).let { o -> o.keys().asSequence().mapNotNull { k -> k.toIntOrNull()?.let { it to o.getString(k) } }.toMap() } } catch (e: Exception) { emptyMap() }
            }
            val out = ArrayList<Mark>()
            var presented = false // in a sheet: drawn over the page, whose marks are clipped out of it
            fun add(el: NNElement, kind: Kind, label: String?): Boolean = el.box?.let { out.add(Mark(el, it, kind, label, presented)) } ?: false
            /** `carried`: the label of a boxless ancestor (an `nn-island` is `display: contents`), for the first boxes below. */
            fun walk(el: NNElement, parent: Kind, parentShim: String?, carried: String? = null) {
                if (el.isText || el.isHidden) return
                if (el.tag == "nn-overlay") {
                    val p = doc.sheets.highlight(el)
                    val open = doc.overlays.shows(el)
                    if (!open) return
                    val was = presented
                    presented = p?.first == true
                    if (p != null) part(el, "popup")?.let { add(it, if (p.first) Kind.SYSTEM else Kind.CSS, if (p.first) "system sheet" else "CSS overlay") }
                    for (c in el.flowChildren) walk(c, parent, parentShim, carried)
                    presented = was
                    return
                }
                el.listParent?.virtual?.let { list -> add(el, Kind.ROW, list.position(el)?.let { "row ${it.index + 1}/${it.count}" } ?: "row") }
                val shim = if (el.id > 0) shims[el.id] else null
                val kind: Kind
                val label: String?
                when {
                    el.web != null -> { kind = Kind.WEB; label = "web · " + short(el.web!!.module) }
                    el.tag == "nn-island" || el.tag == "nn-override" -> {
                        kind = Kind.CLIENT
                        label = (if (el.tag == "nn-override") "override · " else "") + short(el.island?.client?.modulePath ?: el.island?.client?.id ?: "")
                    }
                    shim != null -> { kind = Kind.SHIM; label = if (parent == Kind.SHIM && parentShim == shim) null else "shim · " + shim.substringAfterLast(" › ") }
                    el.tag.startsWith("::") -> { kind = parent; label = null } // generated content: its element's
                    else -> { kind = if (el.id > 0) Kind.CLIENT else Kind.SERVER; label = if (kind == parent) null else kind.title }
                }
                val shown = if (carried != null && (label == null || label == kind.title)) carried else label
                val boxed = add(el, kind, shown)
                if (kind == Kind.WEB) return // the WebView draws the rest
                for (c in el.flowChildren) walk(c, kind, shim, if (boxed) null else shown)
            }
            walk(root, Kind.SERVER, null)
            marks = out
            main.post { view?.invalidate() }
        }
        NNCore.postDelayed(Runnable { classify(generation) }, 500)
    }

    private fun part(el: NNElement, name: String): NNElement? {
        for (c in el.children) {
            if (c.isText || c.tag == "nn-overlay") continue
            if (c.props["\$nnPart"]?.string == name) return c
            part(c, name)?.let { return it }
        }
        return null
    }

    /** `[project]/components/ui/chart.tsx` → `chart.tsx` */
    fun short(module: String): String = module.substringAfterLast('/').removeSuffix(" [app-client] (ecmascript)")

    /** nn-core: the card's text for `m`. */
    private fun describe(m: Mark, screen: NNScreen?): String {
        val el = m.element
        val lines = ArrayList<String>()
        when (m.kind) {
            Kind.SERVER -> lines.add("Native view from server-rendered markup (the Flight payload)")
            Kind.CLIENT -> {
                lines.add("Native view from a client component (React in Hermes)")
                val island = el.island ?: el.closest { it.tag == "nn-island" }?.island
                (island?.client?.modulePath ?: island?.client?.id)?.let { lines.add("component: " + it.removePrefix("[project]/")) }
            }
            Kind.SHIM -> { lines.add("Native view drawn by a Base UI / Radix shim"); shims[el.id]?.let { lines.add("shim: runtime/shims/$it") } }
            Kind.WEB -> {
                val module = el.web?.module ?: ""
                lines.add("Web island (WebView): " + module.removePrefix("[project]/"))
                val reasons = NNJSON.asObject(NNJSON.asObject(screen?.bundle?.manifest?.get("web"))?.get("modules"))
                lines.add("why: " + ((reasons?.get(module) as? String)?.takeIf { it.isNotEmpty() } ?: "\"use web\""))
            }
            Kind.ROW -> lines.add("Virtualized list row" + (el.listParent?.virtual?.position(el)?.let { " ${it.index + 1} of ${it.count}" } ?: ""))
            Kind.SYSTEM, Kind.CSS -> {
                val o = el.closest { it.tag == "nn-overlay" }
                val p = o?.let { screen?.document?.sheets?.highlight(it) }
                lines.add((if (m.kind == Kind.SYSTEM) "System presentation: " else "CSS-drawn overlay: ") + (p?.second ?: ""))
            }
        }
        val v = m.box.view
        var kind = v?.javaClass?.simpleName ?: "no view"
        if (v is ViewGroup) (0 until v.childCount).map { v.getChildAt(it) }.firstOrNull { it !is dev.nextnative.render.NNBoxView }
            ?.let { kind += " hosting " + it.javaClass.simpleName }
        lines.add("view: $kind")
        val classes = el.className.split(Regex("\\s+")).filter { it.isNotEmpty() }.take(3).joinToString("") { ".$it" }
        return "<${el.tag}$classes>  ${m.kind.title}\n" + lines.joinToString("\n")
    }

    /** main: explains the innermost mark at (x, y) px in the content view. Agents: `outline {tap: [x, y]}` (dp). */
    fun explain(x: Float, y: Float) {
        val v = view ?: return
        val hit = v.frames.lastOrNull { it.second.contains(x, y) }?.first
        if (hit == null) { v.showCard(null, null); return }
        NNCore.post {
            val text = describe(hit, screen())
            main.post { v.showCard(hit, text) }
        }
    }

    /** main: the frames of the marks on screen, px in `host`'s coordinates (clipped by their ancestors). */
    private fun frames(host: View): List<Pair<Mark, RectF>> {
        val origin = IntArray(2).also { host.getLocationInWindow(it) }
        val r = Rect()
        val loc = IntArray(2)
        val out = ArrayList<Pair<Mark, RectF>>()
        for (m in marks) {
            val v = m.box.view ?: continue
            if (!v.isAttachedToWindow || !v.isShown || !v.getGlobalVisibleRect(r)) continue
            v.getLocationInWindow(loc)
            // getGlobalVisibleRect is in the root view's coordinates: the window's offset moves it to the host's
            val rootLoc = IntArray(2).also { v.rootView.getLocationInWindow(it) }
            out.add(m to RectF((r.left + rootLoc[0] - origin[0]).toFloat(), (r.top + rootLoc[1] - origin[1]).toFloat(),
                (r.right + rootLoc[0] - origin[0]).toFloat(), (r.bottom + rootLoc[1] - origin[1]).toFloat()))
        }
        return out
    }

    // ---- main: drawing

    private class HighlightView(context: Context) : FrameLayout(context) {
        private val density = resources.displayMetrics.density
        private val thin = Paint().apply { style = Paint.Style.STROKE; strokeWidth = density }
        private val thick = Paint().apply { style = Paint.Style.STROKE; strokeWidth = 2 * density }
        private val dashed = Paint().apply { style = Paint.Style.STROKE; strokeWidth = 2 * density; pathEffect = DashPathEffect(floatArrayOf(5 * density, 3 * density), 0f) }
        private val chipText = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 9 * density; color = Color.WHITE; isFakeBoldText = true }
        private val chip = Paint(Paint.ANTI_ALIAS_FLAG)
        // the tapped element: violet, filled, so it shows on light and dark pages (white vanished on white; the user)
        private val pickFill = Paint().apply { color = Color.argb(46, 140, 92, 245) }
        private val pickStroke = Paint().apply { style = Paint.Style.STROKE; strokeWidth = 2.5f * density; color = Color.rgb(140, 92, 245) }
        private val legend = TextView(context)
        private val card = TextView(context)
        var frames: List<Pair<Mark, RectF>> = emptyList()
        private var picked: Mark? = null

        init {
            setWillNotDraw(false)
            isClickable = false
            for (t in listOf(legend, card)) {
                t.setTextColor(Color.WHITE)
                t.textSize = 11f
                val p = (8 * density).toInt()
                t.setPadding(p, p / 2, p, p / 2)
                t.background = GradientDrawable().apply { cornerRadius = 10 * density; setColor(Color.argb(230, 20, 20, 20)) }
                addView(t, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { val m = (8 * density).toInt(); setMargins(m, m, m, m) })
            }
            legend.tag = "nn-highlight-legend"
            card.tag = "nn-highlight-card"
            card.visibility = GONE
            card.setOnClickListener { showCard(null, null) }
        }

        fun showCard(m: Mark?, text: String?) {
            if (m == null && picked == null && card.visibility == GONE) return
            picked = m
            cardText = text
            card.text = text
            card.visibility = if (text == null) GONE else VISIBLE
            requestLayout()
            invalidate()
        }

        // touches reach the app (the filter takes taps); the card and the legend keep theirs
        override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = false
        override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
            if (card.visibility == VISIBLE && ev.y >= card.top && ev.y <= card.bottom) return super.dispatchTouchEvent(ev)
            return false
        }

        /** The legend (at the top, or the bottom while the dev button is at the top) and the card (on the side its
         *  element is not on): each in the first gap between the system bars clear of the dev button and its open panel
         *  (they stay above the marks); hidden when no gap fits. */
        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            super.onLayout(changed, l, t, r, b)
            val m = (8 * density).toInt()
            val loc = IntArray(2).also { getLocationInWindow(it) }
            val blocks = exclude().filter { it.isShown }.map { v ->
                val o = IntArray(2).also { v.getLocationInWindow(it) }
                (o[1] - loc[1]) to (o[1] - loc[1] + v.height)
            }
            /** The free spans of the height between the system bars and `blocks` (each with a margin). */
            fun gaps(blocks: List<Pair<Int, Int>>): List<IntRange> {
                val lo = (rootWindowInsets?.systemWindowInsetTop ?: 0) + m / 2
                val hi = height - (rootWindowInsets?.systemWindowInsetBottom ?: 0) - m / 2
                val out = ArrayList<IntRange>()
                var y = lo
                for ((top, bottom) in blocks.map { (it.first - m) to (it.second + m) }.sortedBy { it.first }) {
                    if (top > y && minOf(top, hi) > y) out.add(y until minOf(top, hi))
                    y = maxOf(y, bottom)
                }
                if (hi > y) out.add(y until hi)
                return out
            }
            val buttonTop = exclude().firstOrNull()?.let { it.top + it.height / 2 < height / 2 } == true
            val lh = legend.measuredHeight
            val fits = gaps(blocks).filter { it.last - it.first + 1 >= lh }
            val g = if (buttonTop) fits.lastOrNull() else fits.firstOrNull()
            legend.visibility = if (g == null) INVISIBLE else VISIBLE
            val ly = g?.let { if (buttonTop) it.last + 1 - lh else it.first } ?: 0
            legend.layout(m, ly, width - m, ly + lh)
            if (card.visibility != VISIBLE) return
            // the side of the screen the picked element is not on (and off it, when there is room)
            val element = picked?.let { pm -> frames.firstOrNull { it.first.element === pm.element }?.second }
            val top = element == null || element.centerY() > height / 2f
            val others = blocks + (if (g != null) listOf(ly to ly + lh) else emptyList())
            val ch = card.measuredHeight
            val least = minOf(ch, (80 * density).toInt())
            val around = gaps(others + listOfNotNull(element?.let { it.top.toInt() to it.bottom.toInt() })).filter { it.last - it.first + 1 >= least }
            val room = around.ifEmpty { gaps(others).filter { it.last - it.first + 1 >= least } }
            val c = (if (top) room.firstOrNull() else room.lastOrNull()) ?: return
            val h = minOf(ch, c.last - c.first + 1)
            val cy = if (top) c.first else c.last + 1 - h
            card.layout(m, cy, width - m, cy + h)
        }

        private var tools: List<Int> = emptyList()

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            // the dev button moved or its panel opened, closed or was resized: the legend and the card make way
            val t = exclude().map { if (it.isShown) it.top * 31 + it.bottom else -1 }
            if (t != tools) { tools = t; requestLayout() }
            val f = frames(this)
            frames = f
            drawn = f.map { (m, r) -> m to RectF(r.left / density, r.top / density, r.right / density, r.bottom / density) }
            val counts = IntArray(Kind.values().size)
            // a sheet covers the page: the page's marks are clipped out of it, the sheet's are drawn after
            val covers = f.filter { it.first.presented && it.first.kind == Kind.SYSTEM }.map { it.second }
            val saved = canvas.save()
            var clipped = true
            for (c in covers) canvas.clipOutRect(c)
            for ((m, r) in f.sortedBy { it.first.presented }) {
                if (m.presented && clipped) { canvas.restoreToCount(saved); clipped = false }
                counts[m.kind.ordinal]++
                val p = if (m.kind == Kind.ROW) dashed else if (m.label == null) thin else thick
                p.color = if (m.label == null && m.kind != Kind.ROW) (m.kind.color and 0x00ffffff) or (140 shl 24) else m.kind.color
                canvas.drawRect(r.left + p.strokeWidth / 2, r.top + p.strokeWidth / 2, r.right - p.strokeWidth / 2, r.bottom - p.strokeWidth / 2, p)
            }
            if (clipped) canvas.restoreToCount(saved)
            // labels: at most 60, none over another
            val placed = ArrayList<RectF>()
            val fm = chipText.fontMetrics
            for ((m, r) in f) {
                val text = m.label ?: continue
                if (placed.size >= 60) break
                val w = chipText.measureText(text) + 6 * density
                val h = fm.descent - fm.ascent + 2 * density
                val x = minOf(r.left, width - w).coerceAtLeast(0f)
                val c = RectF(x, r.top, x + w, r.top + h)
                if (placed.any { RectF.intersects(it, c) } || !m.presented && covers.any { RectF.intersects(it, c) }) continue
                placed.add(c)
                chip.color = (m.kind.color and 0x00ffffff) or (230 shl 24)
                canvas.drawRoundRect(c, 3 * density, 3 * density, chip)
                canvas.drawText(text, c.left + 3 * density, c.top + density - fm.ascent, chipText)
            }
            picked?.let { pm -> f.firstOrNull { it.first.element === pm.element }?.let { canvas.drawRect(it.second, pickFill); canvas.drawRect(it.second, pickStroke) } ?: post { showCard(null, null) } } // scrolled away
            val legendText = SpannableStringBuilder()
            legendText.append("Highlight  ", StyleSpan(android.graphics.Typeface.BOLD), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            for (k in Kind.values()) {
                legendText.append("■ ", ForegroundColorSpan(k.color), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                legendText.append("${k.title} ${counts[k.ordinal]}   ")
            }
            if (legend.text.toString() != legendText.toString()) legend.text = legendText
            postInvalidateOnAnimation() // while on: the page scrolls and animates under the marks
        }
    }

    /** Taps go to the highlight (the app gets a cancel); drags and the dev button's touches go to the app. */
    private class TapFilter(val window: Window, val inner: Window.Callback) : Window.Callback by inner {
        private var down: MotionEvent? = null
        private val slop = ViewConfiguration.get(window.context).scaledTouchSlop

        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            val content = window.decorView.findViewById<View>(android.R.id.content)
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    down?.recycle()
                    val loc = IntArray(2)
                    val excluded = exclude().any { v ->
                        v.isShown && v.getLocationOnScreen(loc).let { event.rawX >= loc[0] && event.rawX < loc[0] + v.width && event.rawY >= loc[1] && event.rawY < loc[1] + v.height }
                    } || (view?.let { hv -> hv.findViewWithTag<View>("nn-highlight-card")?.let { c -> c.isShown && c.getLocationOnScreen(loc).let { event.rawY >= loc[1] && event.rawY < loc[1] + c.height } } } == true)
                    down = if (excluded) null else MotionEvent.obtain(event)
                }
                MotionEvent.ACTION_UP -> {
                    val d = down
                    down = null
                    if (d != null && Math.hypot((event.rawX - d.rawX).toDouble(), (event.rawY - d.rawY).toDouble()) < slop &&
                        event.eventTime - d.downTime < ViewConfiguration.getLongPressTimeout()) {
                        d.recycle()
                        val loc = IntArray(2).also { content.getLocationOnScreen(it) }
                        explain(event.rawX - loc[0], event.rawY - loc[1])
                        val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
                        inner.dispatchTouchEvent(cancel)
                        cancel.recycle()
                        return true
                    }
                    d?.recycle()
                }
            }
            return inner.dispatchTouchEvent(event)
        }
    }
}

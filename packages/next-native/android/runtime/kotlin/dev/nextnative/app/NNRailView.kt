// The navigation rail (dom/NNTabRail: `native-tabbar` on a window from 600 dp), main's half: framework Views in
// Material 3's geometry, the app's colors. The rail is 80 dp wide at the window's start, right of the left system
// bar, from the top of the window to its bottom (its surface goes under the status bar; the items start below it);
// destinations are top aligned, 12 dp apart: an active indicator (56 × 32 dp pill) behind the 24 dp icon, the label
// 4 dp under it (12 sp, medium), a badge at the icon's top end. A tap runs the item: nn-core clicks its element (the
// tab's link or the action's button), so tabs navigate and actions run as a tap on the app's markup would. One rail
// for the activity (NNNavigator), under the screens: a screen beside it is laid out right of it, a screen without
// one covers it (a push slides over it).

package dev.nextnative.app

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import dev.nextnative.dom.NNRailSpec

class NNRailView(context: Context) : ViewGroup(context) {
    private val d = resources.displayMetrics.density
    var spec: NNRailSpec? = null
        private set
    /** A bar of the app's own in the rail's place (modules/NNTabBarCustomizing.createBar): it fills the rail's bounds
     *  between the system bars. */
    var custom: View? = null
        set(v) {
            if (field === v) return
            field?.let { removeView(it) }
            field = v
            removeAllViews()
            if (v != null) { (v.parent as? ViewGroup)?.removeView(v); addView(v) }
            else spec?.let { s -> spec = null; screen?.let { show(s, it) } }
            requestLayout()
        }
    /** The screen whose rail this shows (its document gets the clicks). */
    var screen: NNScreen? = null
    private var barsLeft = 0
    private var barsTop = 0
    private var barsBottom = 0

    /** The top screen's sheets dim the rail with the page (Material's modal sheets dim the whole window): their scrim
     *  level, followed every frame while the rail shows (two float reads); a tap on the dimmed rail is a tap on the scrim. */
    private var dim = 0f
    private val dimPaint = Paint().apply { color = 0xFF000000.toInt() }
    private val follow = android.view.ViewTreeObserver.OnPreDrawListener {
        val l = screen?.hostView?.sheets?.scrimLevel ?: 0f
        if (l != dim) { dim = l; invalidate() }
        true
    }

    init {
        clipChildren = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        contentDescription = "Tabs"
        setWillNotDraw(false)
    }

    /** TalkBack: a list of tabs ("Home, tab, 1 of 3, selected"), as Material's navigation rail. */
    override fun onInitializeAccessibilityNodeInfo(info: android.view.accessibility.AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        @Suppress("DEPRECATION") info.collectionInfo = android.view.accessibility.AccessibilityNodeInfo.CollectionInfo.obtain(childCount, 1, false)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        viewTreeObserver.addOnPreDrawListener(follow)
    }

    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnPreDrawListener(follow)
        super.onDetachedFromWindow()
    }

    override fun dispatchDraw(canvas: Canvas) {
        super.dispatchDraw(canvas)
        if (dim > 0f) {
            dimPaint.alpha = Math.round(dim * SCRIM_ALPHA * 255)
            canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), dimPaint)
        }
    }

    /** While a sheet dims the rail its items take no taps: a tap dismisses the sheet as a tap on the scrim does. */
    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = dim > 0f

    private var scrimTap: NNScrimTap? = null
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (dim <= 0f) return false
        val tap = scrimTap ?: NNScrimTap(context).also { scrimTap = it }
        if (tap.observe(event)) screen?.hostView?.sheets?.outsidePress()
        return true
    }

    fun setBars(left: Int, top: Int, bottom: Int) {
        if (left == barsLeft && top == barsTop && bottom == barsBottom) return
        barsLeft = left; barsTop = top; barsBottom = bottom
        requestLayout()
    }

    /** Shows `s` (main): the items are rebuilt when their count changed, else updated in place. */
    fun show(s: NNRailSpec, of: NNScreen) {
        screen = of
        if (s === spec) return
        spec = s
        setBackgroundColor(s.surface)
        if (custom != null) return
        while (childCount > s.items.size) removeViewAt(childCount - 1)
        while (childCount < s.items.size) addView(Item(context))
        for ((i, item) in s.items.withIndex()) (getChildAt(i) as Item).bind(item, s)
        requestLayout()
        invalidate()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        val h = MeasureSpec.getSize(heightMeasureSpec)
        custom?.let {
            it.measure(MeasureSpec.makeMeasureSpec(maxOf(0, w - barsLeft), MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(maxOf(0, h - barsTop - barsBottom), MeasureSpec.EXACTLY))
            setMeasuredDimension(w, h)
            return
        }
        val iw = Math.round(WIDTH * d)
        val ih = Math.round(ITEM_H * d)
        for (i in 0 until childCount) getChildAt(i).measure(MeasureSpec.makeMeasureSpec(iw, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(ih, MeasureSpec.EXACTLY))
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        custom?.let { it.layout(barsLeft, barsTop, barsLeft + it.measuredWidth, barsTop + it.measuredHeight); return }
        var y = barsTop + Math.round(TOP * d)
        val gap = Math.round(GAP * d)
        for (i in 0 until childCount) {
            val c = getChildAt(i)
            c.layout(barsLeft, y, barsLeft + c.measuredWidth, y + c.measuredHeight)
            y += c.measuredHeight + gap
        }
    }

    /** One destination: indicator, icon, label, badge. */
    private inner class Item(context: Context) : View(context) {
        private var item: NNRailSpec.Item? = null
        private var indicatorColor = 0
        private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
        private val iconPaint = Paint(Paint.FILTER_BITMAP_FLAG)
        private val label = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 12f, resources.displayMetrics)
            typeface = Typeface.create(Typeface.DEFAULT, 500, false)
            textAlign = Paint.Align.CENTER
        }
        private val badgeText = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 11f, resources.displayMetrics)
            typeface = Typeface.create(Typeface.DEFAULT, 500, false)
            textAlign = Paint.Align.CENTER
        }
        private val pill = RectF()
        private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }

        init {
            isClickable = true
            isFocusable = true
            setOnClickListener {
                val el = item?.element ?: return@setOnClickListener
                val s = screen ?: return@setOnClickListener
                NNCore.post { if (!s.isDetached) s.document.click(el) }
            }
        }

        fun bind(i: NNRailSpec.Item, s: NNRailSpec) {
            val old = item
            item = i
            indicatorColor = s.indicator
            contentDescription = if (i.badge != null) "${i.label}, ${i.badge}" else i.label
            isSelected = i.current
            tag = i.testId
            nnButtonRole(this, "tab", intArrayOf(indexOfChild(this).coerceAtLeast(0)))
            // the keyboard's focus (dom/NNFocus.railItems): TalkBack follows it as it follows a focused view
            if (i.focused && old?.focused != true) sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_FOCUSED)
            invalidate()
        }

        override fun onInitializeAccessibilityNodeInfo(info: android.view.accessibility.AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(info)
            if (item?.focused == true) info.isFocused = true
        }

        /** The pressed state layer follows the press (also its delayed release after a tap). */
        override fun drawableStateChanged() {
            super.drawableStateChanged()
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            val i = item ?: return
            val cx = width / 2f
            val top = PAD_TOP * d
            pill.set(cx - INDICATOR_W * d / 2, top, cx + INDICATOR_W * d / 2, top + INDICATOR_H * d)
            val radius = INDICATOR_H * d / 2
            if (i.current) {
                fill.color = indicatorColor
                canvas.drawRoundRect(pill, radius, radius, fill)
            }
            if (i.focused) { // the keyboard's focus: a ring around the indicator (Material's focus indicator, 3 dp)
                ring.color = i.color
                ring.strokeWidth = 3 * d
                val o = 2 * d + ring.strokeWidth / 2
                canvas.drawRoundRect(pill.left - o, pill.top - o, pill.right + o, pill.bottom + o, radius + o, radius + o, ring)
            }
            if (isPressed) { // the state layer: the item's color at 10 %
                fill.color = (i.color and 0x00FFFFFF) or (0x1A shl 24)
                canvas.drawRoundRect(pill, radius, radius, fill)
            }
            i.icon?.let { b ->
                if (b.isRecycled) return@let
                val s = ICON * d
                canvas.drawBitmap(b, null, RectF(cx - s / 2, pill.centerY() - s / 2, cx + s / 2, pill.centerY() + s / 2), iconPaint)
            }
            label.color = i.color
            val text = TextUtils.ellipsize(i.label, label, width - 8 * d, TextUtils.TruncateAt.END)
            val baseline = pill.bottom + LABEL_GAP * d - label.fontMetrics.ascent
            canvas.drawText(text, 0, text.length, cx, baseline, label)
            val badge = i.badge ?: return
            val bh = BADGE_H * d
            val bw = maxOf(bh, badgeText.measureText(badge) + 8 * d)
            val bx = cx + 4 * d // its start a little right of the icon's center: over the icon's top end
            val by = pill.top + 2 * d
            fill.color = i.badgeBackground
            canvas.drawRoundRect(RectF(bx, by, bx + bw, by + bh), bh / 2, bh / 2, fill)
            badgeText.color = i.badgeColor
            val fm = badgeText.fontMetrics
            canvas.drawText(badge, bx + bw / 2, by + bh / 2 - (fm.ascent + fm.descent) / 2, badgeText)
        }
    }

    companion object {
        /** Material 3 navigation rail (dp, sp). */
        const val WIDTH = 80f
        private const val TOP = 24f
        private const val GAP = 12f
        private const val ITEM_H = 56f
        private const val PAD_TOP = 4f
        private const val INDICATOR_W = 56f
        private const val INDICATOR_H = 32f
        private const val ICON = 24f
        private const val LABEL_GAP = 4f
        private const val BADGE_H = 16f
        /** Material's scrim: black at 32 % (app/NNSheetLayer's). */
        private const val SCRIM_ALPHA = 0.32f
    }
}

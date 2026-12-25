// The app's own code on the tab bar (modules/NNTabBarCustomizing), main's half: the slot that holds the hook's views (an
// accessory above the bar, a bar of its own) in the screen that shows the tab bar, over the page and under its fixed
// layer (a dialog's backdrop covers them). One slot: the hook's views are the app's, not a screen's; it moves to the top
// screen with a tab bar (NNNavigator.updateRail), and stays with the screen a push covers, as its markup bar does. A bar
// of the app's own for the rail fills NNRailView instead.

package dev.nextnative.app

import android.content.Context
import android.view.View
import android.view.ViewGroup
import dev.nextnative.dom.NNTabsSpec
import dev.nextnative.modules.NNTabBar
import dev.nextnative.modules.NNTabBarHook

class NNTabBarSlot(context: Context) : ViewGroup(context) {
    var bar: View? = null
        set(v) { if (field === v) return; field?.let { removeView(it) }; field = v; v?.let { attach(it) } }
    var accessory: View? = null
        set(v) { if (field === v) return; field?.let { removeView(it) }; field = v; v?.let { attach(it) } }
    /** From the view's bottom to the app's bar's top (px), where the accessory ends; without a bar the bottom inset. */
    var barTop = 0
        set(v) { if (field != v) { field = v; requestLayout() } }

    /** A segment slide draws it with the content coming in (NNSegmentSlide.hold): its own place draws nothing meanwhile. */
    var heldBy: View? = null
        set(v) { if (field !== v) { field = v; invalidate() } }

    override fun dispatchDraw(canvas: android.graphics.Canvas) {
        if (heldBy == null || dev.nextnative.render.NNBoxView.drawingHeld) super.dispatchDraw(canvas)
    }

    private fun attach(v: View) {
        (v.parent as? ViewGroup)?.removeView(v)
        addView(v, v.layoutParams ?: MarginLayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
    }

    override fun generateDefaultLayoutParams(): LayoutParams = MarginLayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT)
    override fun generateLayoutParams(p: LayoutParams): LayoutParams = MarginLayoutParams(p)
    override fun checkLayoutParams(p: LayoutParams): Boolean = p is MarginLayoutParams

    /** The accessory's room above the bar (its margins too). */
    val accessoryHeight: Int get() = accessory?.takeIf { it.visibility != GONE }?.let { it.measuredHeight + (it.layoutParams as MarginLayoutParams).run { topMargin + bottomMargin } } ?: 0
    /** From the bottom to the top of the bar: the app's own bar's height, or the markup's. */
    val barHeight: Int get() = bar?.measuredHeight ?: barTop

    /** A child takes a touch at (`x`, `y`) (the slot fills its parent). */
    fun takes(x: Float, y: Float): Boolean = (0 until childCount).map(::getChildAt).any {
        val ly = y - it.top - it.translationY
        it.visibility == VISIBLE && x >= it.left && x < it.right && ly >= 0 && ly < it.height
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        for (i in 0 until childCount) measureChildWithMargins(getChildAt(i), widthMeasureSpec, 0, heightMeasureSpec, 0)
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val h = b - t
        bar?.let { it.layout(0, h - it.measuredHeight, r - l, h) }
        accessory?.let {
            val m = it.layoutParams as MarginLayoutParams
            val bottom = h - barHeight - m.bottomMargin
            val left = m.leftMargin + (r - l - m.leftMargin - m.rightMargin - it.measuredWidth) / 2
            it.layout(left, bottom - it.measuredHeight, left + it.measuredWidth, bottom)
        }
    }

    override fun shouldDelayChildPressedState(): Boolean = false
}

/** Main: the hook's bar (NNTabBar), the same object for the app's life. */
object NNTabBarHost : NNTabBar() {
    private val hook get() = NNTabBarHook.instance
    private var slot: NNTabBarSlot? = null
    private var screen: NNScreen? = null
    private var spec: NNTabsSpec? = null
    private var told: String? = null
    private var asked = HashMap<Placement, View?>()
    private var inset = 0

    override val context: Context get() = (slot ?: screen?.hostView)!!.context
    override var tabs: List<Tab> = emptyList()
        private set
    override val selected: Tab? get() = spec?.rail?.items?.indexOfFirst { it.current }?.let { tabs.getOrNull(it) }
    override var placement = Placement.BOTTOM
        private set
    override val dark: Boolean get() = spec?.rail?.dark == true
    override val bottomInset: Int get() = inset
    override val view: View? get() = asked[placement] ?: if (placement == Placement.RAIL) NNNavigator.rail else spec?.box?.view
    override var accessory: View?
        get() = slot?.accessory
        set(v) {
            val s = slot ?: return
            if (s.accessory === v) return
            v?.translationY = s.accessory?.translationY ?: 0f // (a bar that is away)
            s.accessory = v
            (s.parent as? View)?.requestLayout()
            s.requestLayout()
        }

    override fun select(index: Int) {
        val s = screen ?: return
        val el = spec?.rail?.items?.getOrNull(index)?.element ?: return
        NNCore.post { if (!s.isDetached) s.document.click(el) }
    }

    /** The top screen's tab bar (NNNavigator.updateRail, a transaction of it): null, no tab bar here, leaves the hook's
     *  views with the screen they are in. */
    fun show(s: NNScreen) {
        val hook = hook ?: return
        val h = s.hostView ?: return
        val next = s.tabBar
        if (next == null) { // no tab bar here: the views stay with the page a push covers, not over this screen's own next page
            if (h.barSlot != null) leave()
            return
        }
        val fresh = slot == null || slot!!.context !== h.context
        if (fresh) reset()
        val sl = slot ?: NNTabBarSlot(h.context).also { slot = it }
        if (h.barSlot !== sl) {
            leave()
            h.takeSlot(sl)
        }
        val was = spec
        screen = s
        spec = next
        val place = if (next.shownAsRail) Placement.RAIL else Placement.BOTTOM
        val placeChanged = place != placement
        placement = place
        val newInset = h.insetBottom
        val insetChanged = newInset != inset
        inset = newInset
        val same = !fresh && was != null && was.rail.items.size == next.rail.items.size &&
            was.rail.items.indices.all { i -> val a = was.rail.items[i]; val b = next.rail.items[i]; a.label == b.label && a.badge == b.badge && a.href == b.href }
        if (was?.rail !== next.rail || fresh) tabs = next.rail.items.mapIndexed { i, it -> Tab(it.href, it.label, it.badge, it.icon, it.color, i) }
        if (!asked.containsKey(place)) asked[place] = hook.createBar(h.context, this)
        val own = asked[place]
        sl.bar = if (place == Placement.BOTTOM) own else null
        NNNavigator.rail?.custom = if (place == Placement.RAIL) own else null
        s.ownBar(own != null) // (nn-core hides the markup; its view at once, so no frame shows both)
        if (own != null && place == Placement.BOTTOM) next.box?.view?.visibility = View.INVISIBLE
        sl.barTop = if (place == Placement.RAIL || next.barHeight == 0) inset else next.barHeight + (if (s.cover) 0 else inset)
        val reason = when {
            fresh -> Reason.SETUP
            placeChanged -> Reason.PLACEMENT
            !same -> Reason.TABS
            was!!.rail !== next.rail -> Reason.STYLE
            insetChanged -> Reason.INSETS
            else -> null
        }
        if (reason != null) hook.configure(this, reason)
        val now = selected
        if (now != null && now.href != told) { told = now.href; hook.didSelect(now, this) }
    }

    /** The views are made again (a new density or font size, NNNavigator.textScaleChanged). */
    fun reset() {
        leave()
        slot?.let { it.bar = null; it.accessory = null }
        NNNavigator.rail?.custom = null
        slot = null
        spec = null
        asked = HashMap()
    }

    val active: Boolean get() = slot != null
    fun inScreen(s: NNScreen): Boolean = screen === s

    private fun leave() {
        val h = slot?.parent as? NNScreenView ?: return
        h.takeSlot(null)
        h.setAccessoryRoom(0)
        screen?.barRoom(0, 0)
    }

    /** The slot was measured (NNScreenView.onMeasure, before the page): the page's room and the sheets' resting place follow the accessory and the app's own bar. */
    fun measured() {
        val sl = slot ?: return
        val h = sl.parent as? NNScreenView ?: return
        h.setAccessoryRoom(sl.accessoryHeight)
        screen?.barRoom(if (sl.bar != null) sl.barHeight else 0, sl.accessoryHeight)
    }

    /** The bar slides away on scroll by `to` px (NNScreen.slideBar): the accessory comes down to the bottom inset. */
    fun slide(away: Boolean, animated: Boolean, duration: Long, curve: android.animation.TimeInterpolator) {
        val sl = slot ?: return
        val v = sl.accessory ?: return
        val to = if (away) maxOf(0, sl.barHeight - inset).toFloat() else 0f
        v.animate().cancel()
        if (animated) v.animate().translationY(to).setDuration(duration).setInterpolator(curve).start() else v.translationY = to
    }
}

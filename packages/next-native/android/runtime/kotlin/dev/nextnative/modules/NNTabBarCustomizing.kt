// The app's own code on the tab bar (SPEC §4.9.4, README "The tab bar from native code"), the twin of
// ios/Runtime/Navigation/NNTabBarCustomizing.swift: a class in the app's native/android implementing NNTabBarCustomizing gets
// the bar of a `native-tabbar` TabBar.Root. Android has no platform tab bar view (Material's are Jetpack components, which
// the app may pin itself): the bar is the app's markup on a compact window and next-native's navigation rail from 600 dp
// (app/NNRailView). So the hook may put a bar of its own in their place (`createBar`: a Material BottomNavigationView, any
// View) and an accessory view above the bar (`bar.accessory`), and hears about the selection. The tabs, the selection and
// the stacks stay the navigator's: a bar of the app's own calls `bar.select(index)`, what a tap on the markup does.
// The build lists the class in NNGeneratedTabBar (src/compiler/native.ts), found by name; one per app. Main: app/NNTabBarSlot.

package dev.nextnative.modules

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import android.view.View

/** Constructed once, without arguments; every call on the main thread. */
interface NNTabBarCustomizing {
    /** A bar of the app's own for `bar.placement`, in place of the app's markup (BOTTOM) or next-native's rail (RAIL), or
     *  null (default: they stay). Asked once per placement, again when the views are made again (SETUP). */
    fun createBar(context: Context, bar: NNTabBar): View? = null
    /** After next-native applied the app's markup and CSS, and again on every [NNTabBar.Reason]: what it sets wins. */
    fun configure(bar: NNTabBar, reason: NNTabBar.Reason)
    /** The selected tab changed (a touch, a link, back, a deep link), and once after the first configure. */
    fun didSelect(tab: NNTabBar.Tab, bar: NNTabBar) {}
}

abstract class NNTabBar {
    enum class Placement { BOTTOM, RAIL }
    enum class Reason {
        /** The bar shows for the first time, or its views are made again (a new activity, density or font size). */
        SETUP,
        /** An item's label or badge changed, or the list of tabs. */
        TABS,
        /** What the items look like changed: their colors (dark mode, another current tab) or icons. */
        STYLE,
        /** A rail instead of a bottom bar, or back (an unfold, a rotation). */
        PLACEMENT,
        /** `bottomInset` changed. */
        INSETS,
    }

    class Tab(
        /** The tab's first page (`/search`), null for a TabBar.Action. */
        @JvmField val href: String?,
        @JvmField val label: String,
        @JvmField val badge: String?,
        /** The inline `<svg>` icon at 24 dp in its CSS colors. */
        @JvmField val icon: Bitmap?,
        /** The tab's CSS color (ARGB). */
        @JvmField val color: Int,
        @JvmField val index: Int,
    ) {
        val isAction: Boolean get() = href == null
    }

    abstract val context: Context
    abstract val tabs: List<Tab>
    /** The selected tab (the navigator's current one). */
    abstract val selected: Tab?
    abstract val placement: Placement
    abstract val dark: Boolean
    /** The navigation bar's height under a bottom bar (px): a bar of the app's own reaches the window's bottom edge. */
    abstract val bottomInset: Int
    /** The view on screen: the app's own bar, next-native's rail, or the app's markup (its box's view; null off screen). */
    abstract val view: View?
    /** A view above the bottom bar, over the page (its margins apply); beside a rail at the page's bottom. The page scrolls
     *  further by its height, persistent sheets rest above it, and it follows a bar that hides on scroll. Null: none. */
    abstract var accessory: View?
    /** What a tap on the item does (a tab's link, an action's button). */
    abstract fun select(index: Int)
}

object NNTabBarHook {
    /** The app's hook, made on first use; null without one. */
    val instance: NNTabBarCustomizing? by lazy {
        try {
            val c = Class.forName("dev.nextnative.generated.NNGeneratedTabBar")
            c.getMethod("create").invoke(c.getField("INSTANCE").get(null)) as? NNTabBarCustomizing
        } catch (e: ClassNotFoundException) {
            null
        } catch (e: Throwable) {
            Log.w("next-native", "NNGeneratedTabBar: ${(e as? java.lang.reflect.InvocationTargetException)?.targetException ?: e}")
            null
        }
    }

    /** Whether the app has one (any thread; no instance). */
    val exists: Boolean by lazy {
        try { Class.forName("dev.nextnative.generated.NNGeneratedTabBar"); true } catch (e: Throwable) { false }
    }
}

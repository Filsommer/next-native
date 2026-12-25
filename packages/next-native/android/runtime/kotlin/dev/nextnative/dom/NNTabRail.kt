// next-native/tab-bar's `native-tabbar` on expanded widths, nn-core's half (main: app/NNRailView.kt). Android has no
// platform tab bar view (Material's navigation bar and rail are Jetpack components), so on a compact window (narrower
// than 600 dp, Material's compact width class) the bar stays the app's markup, as it always was here. From 600 dp
// (Material's medium and expanded classes: an unfolded foldable, a tablet), unless the window's height is compact
// (< 480 dp: a phone in landscape, a top/bottom split) or the device is in tabletop posture, where Material's adaptive
// navigation keeps a navigation bar ([NNTabRail.allows]), a TabBar.Root that asks
// for the system tab bar (`native-tabbar`, `--native-tabbar: system`; SPEC §10.0 item 5) becomes a Material 3
// navigation rail at the window's start edge, drawn by main from framework Views: the app's tab bar markup is hidden
// (iOS hides it under its system bar the same way) and the page lays out in the window minus the rail (80 dp), as it
// does in the window minus the system bars. The rail's items are the bar's: label, the inline <svg> icon in its
// computed colors, the badge's text; a TabBar.Action is an item that is never selected (a tap clicks its element);
// a tap on a tab clicks the tab's link (the tab mechanics are the navigator's, as for a tap on the markup). Colors come
// from the app's CSS: the surface is the page's canvas, the indicator the current tab's background (else its color at
// 12 %), the label colors the tabs' own.
//
// Nothing of this runs on a compact window: `decide` returns at once while the rail is not allowed and not shown; but
// for an app with code of its own for the bar (modules/NNTabBarCustomizing): main gets the items there too ([tabBar]),
// and the markup is hidden while the app shows a bar of its own.

package dev.nextnative.dom

import android.graphics.Bitmap
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNTabMatch
import dev.nextnative.render.NNColors
import dev.nextnative.render.NNVectorRaster
import dev.nextnative.style.NNColorMatrix
import dev.nextnative.style.NNProp

/** What main shows in the rail (immutable). Colors are ARGB. */
class NNRailSpec(
    @JvmField val items: List<Item>,
    @JvmField val surface: Int,
    @JvmField val indicator: Int,
    @JvmField val dark: Boolean,
) {
    class Item(
        @JvmField val label: String,
        @JvmField val icon: Bitmap?,
        @JvmField val badge: String?,
        @JvmField val badgeBackground: Int,
        @JvmField val badgeColor: Int,
        @JvmField val color: Int,
        @JvmField val action: Boolean,
        @JvmField val current: Boolean,
        @JvmField val testId: String?,
        /** Has the keyboard focus (NNFocus.railItems): the rail draws the focus ring on it. */
        @JvmField val focused: Boolean,
        /** The tab's link or the action's button in the document: a tap clicks it (nn-core). */
        @JvmField val element: NNElement,
        @JvmField val href: String? = null,
    )
}

/** The tab bar for the app's own code (modules/NNTabBarCustomizing; main: app/NNTabBarHost): its items, whether the rail
 *  shows it, else its markup's box and how far its top is above the viewport's bottom (px). */
class NNTabsSpec(@JvmField val rail: NNRailSpec, @JvmField val shownAsRail: Boolean, @JvmField val box: NNBox?, @JvmField val barHeight: Int)

/** `--native-tabbar-minimize` on the bar Material shows at the bottom (a compact window): main slides [box]'s view away
 *  while the page scrolls down (`upward`: up) and back the other way (app/NNScreen.slideBar). The same object while
 *  unchanged. */
class NNBarHide(@JvmField val box: NNBox, @JvmField val upward: Boolean)

/** `--native-tabbar-transition` of the document's TabBar.Root (`none`, `fade`, `slide`; Android's default `fade`) and the
 *  bar's box, null while the rail shows it: how main animates a tab switch and which fixed box stays still meanwhile
 *  (app/NNTabSwitch). The same object while unchanged. */
class NNTabTransition(@JvmField val style: String, @JvmField val bar: NNBox?)

class NNTabRail(private val document: NNDocument) {
    companion object {
        /** Material 3: a navigation rail is 80 dp wide; windows from 600 dp wide are not compact. */
        const val WIDTH = 80.0
        const val MIN_WINDOW = 600.0
        /** Material 3: windows lower than 480 dp are of compact height. */
        const val MIN_WINDOW_HEIGHT = 480.0
        /** The icon's size in the rail (Material 3: 24 dp). */
        const val ICON = 24f

        /** Material 3's adaptive navigation (androidx NavigationSuiteScaffold `calculateFromAdaptiveInfo`, "Build
         *  adaptive navigation"): a navigation bar while the window's height is compact (< 480 dp: a phone in
         *  landscape, a top/bottom split) or the device is in tabletop posture (a horizontal fold half opened: the
         *  controls belong on the lower half), else a navigation rail from the medium width (600 dp). `width`: the
         *  viewport before a rail (the window between the side bars), `windowHeight` the window's (dp). */
        fun allows(width: Double, windowHeight: Double, tabletop: Boolean): Boolean =
            width >= MIN_WINDOW && windowHeight >= MIN_WINDOW_HEIGHT && !tabletop
    }

    /** The window allows a rail (NNScreen: [allows], from the viewport before the rail and the posture). */
    var allowed = false
    /** The viewport's width without a rail (CSS px; NNScreen). */
    var baseWidth = 0.0
    /** The rail shows: the document lays out in the window minus [WIDTH] (NNScreen.envFor reads it). */
    var shown = false
        private set
    private var root: NNElement? = null
    /** The tab bar markup the rail shows (hidden in the page), null while none shows: its items are Tab stops
     *  (NNFocus.railItems); a bar of the app's own has its own. */
    val bar: NNElement? get() = root?.takeIf { shown && !ownBar }
    /** The app has code of its own for the bar. */
    var customized = dev.nextnative.modules.NNTabBarHook.exists
    /** It shows a bar of its own in place of the markup (nn-core; main's, NNScreen.ownBar). */
    var ownBar = false
        set(v) { if (field != v) { field = v; root?.styleDirty = true } }
    /** That bar's height (CSS px from the viewport's bottom, 0: the markup's) and the accessory's above it: what
     *  persistent sheets rest above (NNSheets). */
    var ownBarHeight = 0f
    var accessoryHeight = 0f
    private var found = -1
    private var foundIn: NNElement? = null
    private var lastSignature: List<Any?>? = null
    private var specKey: Any? = null
    private var lastSpec: NNRailSpec? = null

    /** After the styles of a flush: whether something the styles depend on changed (the rail showing or not: the
     *  viewport is narrower or wider; the app's bar hidden or shown), so the document resolves its styles again. */
    fun decide(): Boolean {
        val looks = allowed || customized
        if (!looks && !shown) return false
        specKey = null // styles were resolved again: the next spec reads them (emits between flushes reuse it)
        // the tree is walked for the bar again only after it changed (a big screen's flushes stay cheap)
        val r = if (!looks) null else if (found == document.mutationCount && foundIn === document.root) root else find(document.root)
        // a search only counts when it ran: while the rail is not allowed the bar is not looked for, so the next allowed
        // flush searches again (tabletop -> flat changes no element; it found nothing before)
        found = if (looks) document.mutationCount else -1
        foundIn = document.root
        val system = r != null && isSystem(r)
        val want = system && allowed
        val hides = want || (system && ownBar)
        var restyle = false
        if (r !== root) {
            root?.let { if (it.isHidden) { it.isHidden = false; it.styleDirty = true; restyle = true } }
            root = r
        }
        root?.let { if (it.isHidden != hides) { it.isHidden = hides; it.styleDirty = true; restyle = true } }
        if (want != shown) {
            shown = want
            lastSignature = null
            specKey = null
            val env = document.env.copy()
            env.width = baseWidth - (if (want) WIDTH else 0.0)
            document.env = env
            restyle = true
        }
        return restyle
    }

    private var hideKey: Any? = null
    private var lastHide: NNBarHide? = null
    private var lastTransition: NNTabTransition? = null

    /** The bar that hides on scroll (`native-tabbar` + `--native-tabbar-minimize: on-scroll-down | on-scroll-up`, iOS
     *  NNTabBar.minimize; `automatic` is Material's default for a bottom bar: it stays), null while the rail shows
     *  or the bar has no box. */
    fun hide(): NNBarHide? { scan(); return lastHide }

    /** How a tab switch moves (NNTabTransition), null without a TabBar.Root. */
    fun transition(): NNTabTransition? { scan(); return lastTransition }

    /** [hide] and [transition], read again after the tree, the styles or the environment changed. */
    private fun scan() {
        val key = listOf(document.mutationCount, document.root, document.styles, document.env, ownBar, shown)
        if (key == hideKey) return
        hideKey = key
        val r = find(document.root)
        val classes = r?.className?.split(' ').orEmpty()
        val box = r?.box?.takeIf { !shown && !r.isHidden }
        val bar = box?.takeIf { (r.props["data-nn-tab-look"]?.string ?: r.style?.native?.get("--native-tabbar"))?.trim()?.let { it == "system" || it == "sidebar" }
            ?: ("native-tabbar" in classes || "native-tabbar-sidebar" in classes) }
        val minimize = r?.let { minimize(it.props["data-nn-tab-minimize"]?.string ?: it.style?.native?.get("--native-tabbar-minimize"), classes) } ?: "never"
        lastHide = if (bar == null || (minimize != "on-scroll-down" && minimize != "on-scroll-up")) null else {
            val upward = minimize == "on-scroll-up"
            lastHide?.takeIf { it.box === bar && it.upward == upward } ?: NNBarHide(bar, upward)
        }
        val style = r?.let { transition(it.style?.native?.get("--native-tabbar-transition"), classes) }
        lastTransition = if (style == null) null else lastTransition?.takeIf { it.style == style && it.bar === box } ?: NNTabTransition(style, box)
    }

    /** One item as the document has it. */
    private class Part(val el: NNElement, val href: String?, val label: String, val current: Boolean, val color: Int,
                       val icon: NNElement?, val iconSig: Any?, val badge: NNElement?, val badgeText: String?)

    /** The rail's spec for the transaction: the same object while nothing it shows changed (main keeps its views). */
    fun spec(): NNRailSpec? = if (shown) items() else null

    private var lastTabs: NNTabsSpec? = null

    /** The bar for the app's own code, the same object while unchanged; null without such code or a system tab bar. */
    fun tabBar(): NNTabsSpec? {
        val r = root?.takeIf { customized && (shown || isSystem(it)) } ?: return null
        val items = items() ?: return null
        val box = if (shown) null else r.box
        val height = if (shown) 0 else Math.round(document.sheets.markupBarHeight() * document.density)
        return lastTabs?.takeIf { it.rail === items && it.shownAsRail == shown && it.box === box && it.barHeight == height }
            ?: NNTabsSpec(items, shown, box, height).also { lastTabs = it }
    }

    private fun items(): NNRailSpec? {
        val r = root ?: return null
        // nothing it reads changed since this flush's styles (a scroll's row updates emit between flushes): the same spec
        val key = listOf(document.mutationCount, document.env, document.styles, document.focusedElement)
        if (key == specKey) return lastSpec
        specKey = key
        val parts = ArrayList<Part>()
        fun walk(e: NNElement) {
            for (c in e.children) {
                if (c.isText || c.tag == "nn-overlay") continue
                val href = c.props["data-nn-tab"]?.string
                if (href != null || c.props["data-nn-tab-action"] != null) parts.add(part(c, href)) else walk(c)
            }
        }
        walk(r)
        // a transparent canvas is none (the page's canvas rule, NNDocument's transaction): the UA's, not opaque black
        val surface = document.canvasColor?.takeIf { it.a > 0 }?.let { NNColors.argb(it) or (0xFF shl 24) } ?: if (document.env.dark) 0xFF000000.toInt() else -1
        val current = parts.firstOrNull { it.current }
        val tint = current?.color ?: 0xFF1A73E8.toInt()
        val indicator = current?.let { colorOf(it.el, NNProp.backgroundColor) }?.takeIf { (it ushr 24) != 0 }
            ?: ((tint and 0x00FFFFFF) or (0x1F shl 24))
        val sig = ArrayList<Any?>()
        for (p in parts) {
            sig.add(p.href); sig.add(p.label); sig.add(p.current); sig.add(p.color); sig.add(p.iconSig); sig.add(p.badgeText)
            sig.add(p.badge?.let { colorOf(it, NNProp.backgroundColor) }); sig.add(p.el.props["data-testid"]?.string); sig.add(p.el.id); sig.add(p.el === document.focusedElement)
        }
        sig.add(surface); sig.add(indicator); sig.add(document.env.dark)
        if (sig == lastSignature) return lastSpec
        lastSignature = sig
        val d = document.density
        val px = Math.round(ICON * d)
        val items = parts.map { p ->
            val bitmap = p.icon?.let { svg -> NNVectorRaster.raster(NNInlineSVG.builder(svg, document, NNColorMatrix.identity).build(ICON, ICON, p.iconSig), px, px, d) }
            NNRailSpec.Item(label = p.label, icon = bitmap, badge = p.badgeText,
                badgeBackground = p.badge?.let { colorOf(it, NNProp.backgroundColor) }?.takeIf { (it ushr 24) != 0 } ?: 0xFFB3261E.toInt(),
                badgeColor = p.badge?.let { colorOf(it, NNProp.color) }?.takeIf { (it ushr 24) != 0 } ?: -1,
                color = p.color, action = p.href == null, current = p.current, testId = p.el.props["data-testid"]?.string,
                focused = p.el === document.focusedElement, element = p.el, href = p.href)
        }
        return NNRailSpec(items, surface, indicator, document.env.dark).also { lastSpec = it }
    }

    /** A tab (`href`) or an action (null): its label (the text without the badge), icon, badge, state and color. */
    private fun part(el: NNElement, href: String?): Part {
        val label = StringBuilder()
        var icon: NNElement? = null
        var badge: NNElement? = null
        fun inner(e: NNElement) {
            for (c in e.children) {
                if (c.isText) { label.append(c.text ?: ""); continue }
                if (c.props["data-slot"]?.string == "tab-bar-badge") { if (badge == null) badge = c; continue }
                if (c.tag == "svg") { if (icon == null) icon = c; continue }
                inner(c)
            }
        }
        inner(el)
        var text = label.toString().split(' ', '\n', '\t').filter { it.isNotEmpty() }.joinToString(" ")
        if (text.isEmpty()) text = el.props["aria-label"]?.string ?: ""
        val svg = icon
        return Part(el, href, text, href != null && el.props["aria-current"]?.string == "page", colorOf(el, NNProp.color), svg,
            svg?.let { NNInlineSVG.signature(it, NNColorMatrix.identity) { id -> document.svgElement(id) } },
            badge, badge?.textContent?.trim()?.takeIf { it.isNotEmpty() })
    }

    /** The document's first TabBar.Root (`data-nn-primitive="tab-bar"`), outside overlays. */
    private fun find(el: NNElement?): NNElement? {
        if (el == null || el.isText || document.tabBars.isEmpty()) return null
        if (el.props["data-nn-primitive"]?.string == "tab-bar") return el
        if (el.tag == "nn-overlay") return null
        for (c in el.children) find(c)?.let { return it }
        return null
    }

    /** The document shows `route` now, the bar's layout kept (a segment swapped: NNScreen): that route's tab is the current
     *  one (`aria-current`, `data-active`) of the tabs native rendered, as iOS NNRouter.syncTabs; an island's follow
     *  next/navigation's hooks. A page no tab covers leaves the tab it was opened from current (`navigationStyle="web"`:
     *  none, as usePathname() does on the web). */
    fun mark(route: String) {
        val r = find(document.root) ?: return
        val tabs = ArrayList<Pair<NNElement, NNTabMatch.Tab>>()
        fun walk(e: NNElement) {
            for (c in e.children) {
                if (c.isText || c.tag == "nn-overlay") continue
                val href = c.props["data-nn-tab"]?.string
                if (href != null) tabs.add(c to NNTabMatch.Tab(href, c.props["data-nn-match"]?.string?.split(' '))) else walk(c)
            }
        }
        walk(r)
        val i = NNTabMatch.current(route, tabs.map { it.second })
        if (i == null && r.props["data-nn-navigation-style"]?.string != "web") return
        val current = i?.let { NNTabMatch.tabPath(tabs[it].second.href) }
        for ((el, tab) in tabs) {
            val on = NNTabMatch.tabPath(tab.href) == current
            if (el.id >= 0 || (el.props["aria-current"] != null) == on) continue
            document.setProps(el, mapOf("aria-current" to if (on) NNValue.Str("page") else null, "data-active" to if (on) NNValue.Str("") else null))
        }
    }

    /** `--native-tabbar: system`, else the `native-tabbar` class (iOS NNTabBar.scan). */
    private fun isSystem(el: NNElement): Boolean {
        val declared = (el.props["data-nn-tab-look"]?.string ?: el.style?.native?.get("--native-tabbar"))
        return declared?.let { it.trim() == "system" } ?: el.className.split(' ').contains("native-tabbar")
    }

    /** The declared `--native-tabbar-minimize`, else the utility class (iOS NNTabBar.minimize). */
    private fun minimize(declared: String?, classes: List<String>): String = declared?.trim() ?: when {
        "native-tabbar-minimize" in classes -> "on-scroll-down"
        "native-tabbar-minimize-up" in classes -> "on-scroll-up"
        "native-tabbar-minimize-auto" in classes -> "automatic"
        else -> "never"
    }

    /** The declared `--native-tabbar-transition`, else the utility class; else Material's fade-through (iOS: none). */
    private fun transition(declared: String?, classes: List<String>): String = declared?.trim()?.takeIf { it == "none" || it == "fade" || it == "slide" } ?: when {
        "native-tabbar-transition-none" in classes -> "none"
        "native-tabbar-transition-slide" in classes -> "slide"
        else -> "fade"
    }

    private fun colorOf(el: NNElement, prop: NNProp): Int {
        val s = el.style ?: return 0
        val c = s[prop].color ?: return 0
        return NNColors.argb(s.colorMatrix.apply(c))
    }
}

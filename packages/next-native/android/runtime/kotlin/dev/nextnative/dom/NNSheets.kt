// Native bottom sheets on Android (SPEC §10.1, §10.6), the nn-core half; main draws and drags them (app/NNSheetLayer).
// The twin of iOS's sheet presentations: NNOverlays.swift + NNOverlayController (Base UI overlays) and NNRouteSheet.swift
// (modal routes):
//   * A Base UI Dialog, AlertDialog, Drawer, shadcn Sheet (a Dialog with a side) or Popover whose popup resolves
//     `--native-presentation` to `sheet` (the default on compact width: SPEC §10.1's table, NNPresentation.decide; a
//     window narrower than 600 dp is compact, Material's compact width class) is presented as a sheet: its nn-overlay is
//     `display: none` in the page, its parts are laid out here as the Yoga root of the sheet's content at the sheet's
//     width (≤ 640 dp, Material's bottom sheet), with what the sheet replaces dropped as on iOS (the backdrop: the
//     sheet's scrim; the positioner and viewport: `display: contents`; the popup's position, transform, animations,
//     border, radius, shadow and size: the sheet's surface takes its background). Any other decision is the app's
//     markup in place (dom/NNOverlays: inline; `modal`, `popover`, `callout` are drawn as on the web too).
//   * A parallel slot's boundary (`@modal`) that shows an intercepting route is a route sheet: the boundary is
//     `display: none` in the page and its content is the sheet's (a Base UI Dialog/AlertDialog/Drawer at its top is
//     absorbed: its popup is the card; a hand-made full-viewport `position: fixed` root with one child is read as the
//     backdrop, its child as the card). `--native-presentation: inline` on the slot or its content root opts out. A slot
//     entry (app/NNNavigator.pushSlot: the slot swapped in the page shown) is such a sheet over its own page. A
//     modal screen (app/NNNavigator: the page under the modal with the slot's content put in) whose slot is a route
//     sheet lays out nothing else: the page under it is the screen below, on screen under the sheet (`sheetOnly`).
//     Its presentation waits for the islands at the top of the slot (≤ 300 ms, as iOS): their markup decides the card.
//   * A presented route's screen (app/NNNavigator.pushPresented, nav/NNRoutePresentation, SPEC §10.6a): its `children`
//     boundary at the depth where it leaves the page below (`presented`) is the route sheet, whatever it shows, in its
//     style: a formSheet (detents), a full-screen panel (opaque, no drag) or a transparent one (the page's CSS draws card
//     and backdrop); a modal route's slot takes the config's style too (`presentation`).
//   * `position: fixed` boxes inside a sheet's content (an inline Select's positioner in a Sheet) go to the top fixed
//     layer, above the sheets (NNPositioning).
// Events to JS on the nn-overlay (after main reports): opened, dismiss {reason: swipe | outside-press | escape-key},
// closed, snapPointChange {index, snapPoint}. A user dismissal asks JS as the exit starts. If kept open
// (preventDefault), the sheet is presented again after the exit.

package dev.nextnative.dom

import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNPresentation
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import java.util.IdentityHashMap
import kotlin.math.abs

/** One sheet as main presents it (immutable once in a transaction). Sizes in px. */
class NNSheetSpec(
    @JvmField val key: String,
    /** The content's root box (its view goes into the sheet's scroll view). */
    @JvmField val root: NNBox,
    @JvmField val route: Boolean,
    /** False: main takes it down (JS closed it), then reports `gone`. */
    @JvmField val open: Boolean,
    /** A tap on the scrim may take it down. Back always may (Escape on the web). */
    @JvmField val dismissible: Boolean,
    @JvmField val width: Int,
    @JvmField val contentHeight: Int,
    /** The sheet's surface: the card's CSS background, else the canvas (null: the platform's). */
    @JvmField val surface: NNColor?,
    @JvmField val dark: Boolean,
    /** Base UI Drawer snap points (fractions of the sheet's maximum height, px or rem), and the selected one. */
    @JvmField val snapPoints: List<String>?,
    @JvmField val snapPoint: Int,
    @JvmField val rem: Float,
    /** The page is edge to edge (`viewport-fit=cover`): the content's CSS keeps clear of the navigation bar (env()). */
    @JvmField val clearsBottom: Boolean,
    /** A drag settling on another detent plays a selection haptic (app/NNHaptics): not with `native-haptic-none`. */
    @JvmField val haptics: Boolean,
    /** Presentation order: higher is on top (back closes the topmost first). */
    @JvmField val order: Int,
    /** A route presentation's style (SPEC §10.6a): 0 a sheet, 1 a full-screen panel, 2 a transparent one. */
    @JvmField val style: Int,
    /** The drag handle shows (a formSheet's `grabber`); its top corners' radius in dp (null: Material's 28). */
    @JvmField val grabber: Boolean,
    @JvmField val cornerRadius: Float?,
    /** Its stack level in the page (its parts' highest, NNToasts.level): at or above the toaster's, it covers the
     *  toasts (app/NNToastLayer goes below the screen's sheets). */
    @JvmField val z: Int,
    /** What it presents, for logs and the dump: `drawer`, `dialog`, `@modal`… */
    @JvmField val label: String,
    /** False: a persistent sheet (a Drawer or Dialog with `modal={false}`, iOS NNOverlay.nonModal): no scrim, the page
     *  behind takes touches at every detent, a drag below the lowest detent springs back and asks JS (`dismiss`), back
     *  is the page's. */
    @JvmField val modal: Boolean = true,
    /** A persistent sheet rests above the app's bottom tab bar (TabBar.Root fixed at the bottom; iOS: the system tab
     *  bar): the bar's height from the window's bottom (px), 0 without one. */
    @JvmField val barBottom: Int = 0,
    /** A vaul Drawer's `fadeFromIndex` (0: none): no scrim at the detents below it, fading in on the way to it (iOS:
     *  largestUndimmedDetentIdentifier). */
    @JvmField val fadeFrom: Int = 0,
    @JvmField val swipeDismissible: Boolean = dismissible,
)

class NNSheet internal constructor(val key: String, val route: Boolean, document: NNDocument) {
    /** The nn-overlay element, or the slot's boundary (`nn-segment`). */
    var element: NNElement? = null
        internal set
    val root = NNBox(NNBox.Kind.CONTAINER, null, false, document)
    var order = 0
        internal set
    /** Route sheets: a hand-made modal's full-viewport backdrop and its card, an absorbed overlay. */
    internal var backdrop: NNElement? = null
    internal var card: NNElement? = null
    internal var absorbed: NNElement? = null
    /** JS closed it: main is taking it down. */
    internal var closing = false
    /** Laid out (CSS px). */
    var width = 0f
        internal set
    var contentHeight = 0f
        internal set
    /** Route sheets: when the wait for the slot's islands began (System.nanoTime), 0 when ready. */
    internal var waitingSince = 0L
    internal var ready = true
    /** Where main shows its content at rest (CSS px in the fixed layer's coordinates) and its scroll offset. */
    @Volatile internal var originX = 0f
    @Volatile internal var originY = 0f
    @Volatile internal var scrollY = 0f
}

class NNSheets internal constructor(private val document: NNDocument) {
    companion object {
        /** next-native.config.json `presentation` (the manifest's): the app's default per overlay. */
        @Volatile @JvmField var configured: Map<String, String> = emptyMap()
        /** Material 3: a bottom sheet is at most 640 dp wide; a window from 600 dp is not compact. */
        const val MAX_WIDTH = 640.0
        const val REGULAR_WIDTH = 600.0
        /** Content keeps off the sheet's edges (less what the app's CSS keeps clear: `insets`): 16 dp at the sides, 28 dp at
         *  the top (the drag handle above it), as iOS keeps 16/12 pt (NNDocument.sheetInsets). */
        const val SIDE_PADDING = 16f
        const val TOP_PADDING = 28f
        /** How long a route sheet waits for the islands at the top of its slot (iOS: NNRouteSheets.islandWait). */
        private const val ISLAND_WAIT_NS = 300_000_000L
        private val DIALOG_KINDS = setOf("dialog", "alert-dialog", "drawer")
        /** The content root: a block whose width includes the padding (its padding keeps the content off the edges). */
        private val BLOCK_STYLE: NNComputedStyle by lazy {
            NNComputedStyle.initial.also {
                it[NNProp.display] = NNStyleValue.Keyword("block"); it[NNProp.boxSizing] = NNStyleValue.Keyword("border-box")
                // no borders: the initial widths are `medium` (3 px), which count only with a border style (the
                // resolver zeroes them for `border-style: none`); this style is not resolved
                for (p in arrayOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth)) it[p] = NNStyleValue.Num(0.0)
            }
        }
        private val NONE = NNStyleValue.Keyword("none")
        private val CONTENTS = NNStyleValue.Keyword("contents")
        private val RELATIVE = NNStyleValue.Keyword("relative")
        private val ZERO = NNStyleValue.Num(0.0)
    }

    /** Every nn-overlay styled so far and its last decision. */
    private val decisions = IdentityHashMap<NNElement, NNPresentation.Decision>()
    /** Overlays presented as sheets. */
    private val overlaySheets = IdentityHashMap<NNElement, NNSheet>()
    /** Parallel slots' boundaries (nn-segment, slot ≠ children) styled so far. */
    private val slots = IdentityHashMap<NNElement, Boolean>()
    private val routeSheets = LinkedHashMap<String, NNSheet>()
    /** Elements a route sheet adjusts: `inline` (a slot laid out in the page), `backdrop`, `card`. */
    private val roles = IdentityHashMap<NNElement, String>()
    /** Overlays absorbed by a route sheet (their popup is its card). */
    private val absorbed = IdentityHashMap<NNElement, Boolean>()
    /** The stack level of each part a sheet adjusts (NNToasts.level), read before the adjustment drops its z-index. */
    private val levels = IdentityHashMap<NNElement, Int>()
    /** A modal screen's interception (`slot@depth`, app/NNScreen): when it is a route sheet, the page is not laid out. */
    @Volatile var modalSlot: String? = null
    /** A presented route's screen: its sheet's key and the depth of its `children` boundary shown as the route sheet. */
    @Volatile var presented: Pair<String, Int>? = null
    /** How the route sheet shows: a presented route's style, or the config's for a modal route (null: a page sheet). */
    @Volatile var presentation: dev.nextnative.nav.NNRoutePresentation? = null
    /** The modal screen shows only its route sheet (the page under it is the screen below). */
    var sheetOnly = false
        private set
    /** A route sheet waits for its islands: the screen shows nothing new until it is ready (NNScreen.onMounted). */
    var pending = false
        private set
    private var counter = 0

    fun nextOrder(): Int = ++counter

    // MARK: styles (NNDocument.resolveStyles)

    /** `display` of an nn-overlay: `none` when it is a sheet or `none` (its parts are laid out here, or not shown),
     *  null when it is presented inline (NNOverlays decides). */
    internal fun overlayDisplay(el: NNElement): NNStyleValue? {
        val d = decisions[el]
        if (d == null) { decisions[el] = INLINE_PENDING; return null }
        return when (d.presentation) {
            NNPresentation.SHEET, NNPresentation.NONE -> NONE
            else -> null
        }
    }

    /** `display` of a parallel slot's boundary: `none` while a route sheet shows its content (a presented route's
     *  `children` boundary too). */
    internal fun segmentDisplay(el: NNElement): NNStyleValue {
        val slot = el.props["slot"]?.string ?: "children"
        if (slot == "children") {
            val p = presented
            return if (p != null && el.props["depth"]?.number?.toInt() == p.second && presentedBoundary(p.second) === el) NONE else CONTENTS
        }
        if (!slots.containsKey(el)) slots[el] = true
        if (roles[el] == "inline" || !showsInterception(el)) return CONTENTS
        return NONE
    }

    /** What a sheet replaces in its parts' CSS (iOS NNOverlays.adjust and NNRouteSheets.adjust). */
    internal fun adjust(el: NNElement, s: NNComputedStyle) {
        if (roles.isEmpty() && overlaySheets.isEmpty() && absorbed.isEmpty()) return
        roles[el]?.let { role ->
            levels[el] = NNToasts.level(s)
            when (role) {
                "backdrop" -> s[NNProp.display] = CONTENTS
                "card" -> { unposition(s); unsurface(s) }
            }
            return
        }
        val part = el.props["\$nnPart"]?.string ?: return
        if (part == "trigger") return
        val overlay = el.closest { it.tag == "nn-overlay" } ?: return
        val sheet = overlaySheets.containsKey(overlay)
        if (!sheet && !absorbed.containsKey(overlay)) return
        levels[el] = NNToasts.level(s)
        when (part) {
            "backdrop", "arrow" -> s[NNProp.display] = NONE
            "positioner", "viewport" -> s[NNProp.display] = CONTENTS
            "popup" -> {
                // a vaul Drawer's content keeps its max-height (shadcn's `max-h-[80vh]`): its own list scrolls inside
                // it, as on the web (`keepsHeight`; iOS NNOverlays.adjust)
                val max = if (sheet && overlay.props["keepsHeight"]?.bool == true) s[NNProp.maxHeight] else null
                unposition(s); unsurface(s)
                if (max != null) s[NNProp.maxHeight] = max
            }
        }
    }

    /** In the sheet's flow, at rest (the sheet moves it); still the containing block of its absolute children, as
     *  its fixed position made it on the web (a Dialog's close button at its top right, not the sheet's). */
    private fun unposition(s: NNComputedStyle) {
        for (p in UNPOSITIONED) s[p] = NNProp.initial[p.ordinal]
        s[NNProp.position] = RELATIVE
        s[NNProp.transitionProperty] = NONE
    }

    private fun unsurface(s: NNComputedStyle) {
        for (p in UNSURFACED) s[p] = NNProp.initial[p.ordinal]
        for (p in BORDERS) s[p] = ZERO
    }

    // MARK: decisions (after the styles: true when one changed, and the document restyles)

    fun isSheet(overlay: NNElement): Boolean = overlaySheets.containsKey(overlay)
    /** The slot's boundary of the topmost route sheet on screen (nn-core): the sheet covers the page, so its content is
     *  all the page's accessibility tree reads (dom/NNAccessibility.tree; the page under it is the screen below). */
    fun routeSlot(): NNElement? = routeSheets.values.filter { it.ready && !it.closing }.maxByOrNull { it.order }?.element?.takeIf { attached(it) }
    /** An overlay's decided presentation (null before its first decision). */
    fun presentation(overlay: NNElement): NNPresentation? = decisions[overlay]?.presentation

    /** The agent tree's `overlay` of an nn-overlay (iOS NNOverlays.inspection): its presentation and why, open, kind. */
    fun inspection(overlay: NNElement): Map<String, Any?>? {
        val d = decisions[overlay]?.takeIf { it !== INLINE_PENDING } ?: return null
        return mapOf("presentation" to "${d.presentation.rawValue} (${d.reason})", "open" to NNFocus.isOpenOverlay(overlay),
            "kind" to (overlay.props["kind"]?.string ?: "dialog"))
    }
    fun isAbsorbed(overlay: NNElement): Boolean = absorbed.containsKey(overlay)
    /** The dev highlight (dev/NNHighlight): whether an nn-overlay is presented natively (a sheet; Android draws the
     *  other presentations with the app's CSS) and the decision, "sheet (auto: compact width)". */
    fun highlight(overlay: NNElement): Pair<Boolean, String>? =
        decisions[overlay]?.let { isSheet(overlay) to "${it.presentation.rawValue} (${it.reason})" }

    /** The presentation of every overlay and the route sheets of the slots; true when an element's style changes. */
    internal fun decide(): Boolean {
        var changed = false
        // elements that left the document
        decisions.keys.removeAll { document.element(it.id) !== it }
        slots.keys.removeAll { document.element(it.id) !== it }
        roles.keys.removeAll { document.element(it.id) !== it }
        absorbed.keys.removeAll { document.element(it.id) !== it }
        levels.keys.removeAll { document.element(it.id) !== it }
        // route sheets first: an overlay at the top of one is absorbed
        // (a presented route's screen: its route sheet, also in a tree without parallel slots: /login at the app's root)
        if (slots.isNotEmpty() || routeSheets.isNotEmpty() || presented != null) changed = decideRoutes()
        for ((el, old) in decisions.entries.toList()) {
            if (!attached(el)) continue
            val d = decision(el)
            val requested = el.props["open"]?.bool == true
            val suppress = requested && d.presentation == NNPresentation.NONE
            if (el.overlaySuppressed != suppress) {
                el.overlaySuppressed = suppress
                if (requested) NNFocus.overlayOpenChanged(el, document)
                if (suppress) document.schedule(Runnable {
                    if (document.element(el.id) === el && el.overlaySuppressed)
                        document.dispatch("dismiss", el, mapOf("reason" to "none"), bubbles = false)
                }) else if (!requested) send(el, "closed", emptyMap())
            }
            val wasSheet = old.presentation == NNPresentation.SHEET || old.presentation == NNPresentation.NONE
            val isSheetNow = d.presentation == NNPresentation.SHEET || d.presentation == NNPresentation.NONE
            decisions[el] = d
            if (d.presentation == NNPresentation.SHEET && el.props["open"]?.bool == true && !overlaySheets.containsKey(el)) {
                overlaySheets[el] = NNSheet("o${el.id}", false, document).also { it.element = el; it.order = nextOrder() }
                document.presentedAgain(el)
            }
            if (d.presentation != NNPresentation.SHEET) overlaySheets.remove(el)?.let { drop(it) }
            if (old.presentation != d.presentation || old === INLINE_PENDING && isSheetNow || old.reason != d.reason && (wasSheet || isSheetNow)) {
                document.markSubtreeDirty(el)
                changed = true
            }
            if (DEBUG && old.reason != d.reason) android.util.Log.d("next-native", "${el.props["kind"]?.string} presented as ${d.presentation.rawValue} (${d.reason})")
        }
        // overlay sheets whose element went
        for ((el, sheet) in overlaySheets.entries.toList()) if (document.element(el.id) !== el) { overlaySheets.remove(el); drop(sheet) }
        val m = modalSlot
        sheetOnly = m != null && routeSheets[m]?.let { it.ready || it.waitingSince != 0L } == true
        return changed
    }

    /** The presentation of an nn-overlay (iOS NNOverlays.decision). */
    private fun decision(el: NNElement): NNPresentation.Decision {
        val kind = el.props["kind"]?.string ?: "dialog"
        if (absorbed.containsKey(el)) return NNPresentation.Decision(NNPresentation.INLINE, "absorbed (a route sheet's card)")
        val popup = part(el, "popup")
        val option = popup?.props?.get("data-native-overlay")?.string ?: el.props["data-native-overlay"]?.string
        val declared = option ?: popup?.style?.native?.get(NNPresentation.property) ?: el.style?.native?.get(NNPresentation.property)
        val overlay = when (kind) {
            "dialog", "alert-dialog" -> if (popup?.props?.get("data-side") != null) NNPresentation.Overlay.SHEET else NNPresentation.Overlay.DIALOG // shadcn's Sheet: a side
            "drawer" -> NNPresentation.Overlay.DRAWER
            "popover" -> NNPresentation.Overlay.POPOVER
            "tooltip" -> NNPresentation.Overlay.TOOLTIP
            "select" -> NNPresentation.Overlay.SELECT
            else -> NNPresentation.Overlay.MENU
        }
        val regular = maxOf(document.env.width, document.windowWidth) >= REGULAR_WIDTH // the window's size class
        var d = NNPresentation.decide(declared, overlay, regular, configured[overlay.configKey])
        if (d.presentation == NNPresentation.AUTO || d.presentation == NNPresentation.SYSTEM) {
            d = NNPresentation.decide(null, overlay, regular)
        }
        if (option != null) d = d.copy(reason = d.reason.replace(NNPresentation.property, "data-native-overlay"))
        return d
    }

    private fun decideRoutes(): Boolean {
        var changed = false
        val live = HashSet<String>()
        presented?.let { (key, depth) ->
            val el = presentedBoundary(depth) ?: return@let
            if (el.style?.display?.let { it != "none" } == true) { el.styleDirty = true; changed = true }
            if (el.children.none { !it.isText }) return@let
            live.add(key)
            val sheet = routeSheets.getOrPut(key) { NNSheet(key, true, document).also { it.order = nextOrder() } }
            if (sheet.element !== el) { sheet.element = el; sheet.ready = false; sheet.waitingSince = 0L }
            if (presentation?.isSheet != false && findCard(sheet, contentRoot(el))) changed = true
            if (!sheet.ready) {
                val now = System.nanoTime()
                if (document.delegate?.islandsMounted(document, el) != false) sheet.ready = true
                else if (sheet.waitingSince == 0L) {
                    sheet.waitingSince = now
                    document.scheduleAfter(ISLAND_WAIT_NS / 1_000_000 + 20, Runnable { document.setNeedsFlush() })
                } else if (now - sheet.waitingSince >= ISLAND_WAIT_NS) sheet.ready = true
                if (sheet.ready) sheet.waitingSince = 0L
            }
        }
        for (el in slots.keys) {
            if (!attached(el)) continue
            val filled = showsInterception(el)
            val content = contentRoot(el)
            // a slot that renders no box once its islands mounted (Nextgram's <Modal>: a <dialog> portalled into the
            // layout's #modal-root) has nothing for a sheet: it stays in the page, as iOS presents no sheet for it
            val empty = filled && content == null && document.delegate?.islandsMounted(document, el) != false
            val wantsInline = filled && (empty || (content?.props?.get("data-native-overlay")?.string ?: el.props["data-native-overlay"]?.string ?: (content ?: el).style?.native?.get(NNPresentation.property)) == "inline")
            if (wantsInline != (roles[el] == "inline")) {
                if (wantsInline) roles[el] = "inline" else roles.remove(el)
                document.markSubtreeDirty(el)
                changed = true
            }
            // the boundary's own display follows (its content may change without it restyling: a patch, a refresh)
            val display = if (filled && !wantsInline) "none" else "contents"
            if (el.style?.display != display) { el.styleDirty = true; changed = true }
            if (!filled || wantsInline) continue
            val key = key(el) ?: continue
            live.add(key)
            val sheet = routeSheets.getOrPut(key) { NNSheet(key, true, document).also { it.order = nextOrder() } }
            if (sheet.element !== el) { sheet.element = el; sheet.ready = false; sheet.waitingSince = 0L }
            if (findCard(sheet, content)) changed = true
            // a Dialog, AlertDialog or Drawer at the top of the slot: its popup is the card
            val overlay = content?.takeIf { it.tag == "nn-overlay" && it.props["kind"]?.string in DIALOG_KINDS }
            if (overlay !== sheet.absorbed) {
                sheet.absorbed?.let { absorbed.remove(it); document.markSubtreeDirty(it) }
                sheet.absorbed = overlay
                overlay?.let { absorbed[it] = true; document.markSubtreeDirty(it); decisions[it] = NNPresentation.Decision(NNPresentation.INLINE, "absorbed") }
                changed = true
            }
            if (!sheet.ready) {
                val now = System.nanoTime()
                if (document.delegate?.islandsMounted(document, el) != false) sheet.ready = true
                else if (sheet.waitingSince == 0L) {
                    sheet.waitingSince = now
                    // their commit flushes the document again; at the latest, the wait's end does
                    document.scheduleAfter(ISLAND_WAIT_NS / 1_000_000 + 20, Runnable { document.setNeedsFlush() })
                } else if (now - sheet.waitingSince >= ISLAND_WAIT_NS) sheet.ready = true
                if (sheet.ready) sheet.waitingSince = 0L
            }
        }
        for ((key, sheet) in routeSheets.entries.toList()) if (key !in live) {
            routeSheets.remove(key)
            sheet.backdrop?.let { roles.remove(it); document.markSubtreeDirty(it) }
            sheet.card?.let { roles.remove(it); it.styleDirty = true }
            sheet.absorbed?.let { absorbed.remove(it); document.markSubtreeDirty(it) }
            drop(sheet)
            changed = true
        }
        return changed
    }

    /** A hand-made modal's card: a content root fixed over the whole viewport (`fixed inset-0`) with one element child.
     *  True when that changed (their styles change). */
    private fun findCard(sheet: NNSheet, content: NNElement?): Boolean {
        var backdrop: NNElement? = null
        var card: NNElement? = null
        val s = content?.style
        if (content != null && content.tag != "nn-overlay" && s != null && s[NNProp.position].keyword == "fixed" && coversViewport(s)) {
            val kids = content.children.filter { !it.isText }
            if (kids.size == 1) { backdrop = content; card = kids[0] }
        }
        if (backdrop === sheet.backdrop && card === sheet.card) return false
        sheet.backdrop?.let { roles.remove(it); it.styleDirty = true }
        sheet.card?.let { roles.remove(it); it.styleDirty = true }
        backdrop?.let { roles[it] = "backdrop"; document.markSubtreeDirty(it) }
        card?.let { roles[it] = "card"; it.styleDirty = true }
        sheet.backdrop = backdrop
        sheet.card = card
        return true
    }

    /** `inset: 0`, or a corner at 0 with the viewport's (or 100 %) width and height. */
    private fun coversViewport(s: NNComputedStyle): Boolean {
        fun zero(p: NNProp) = s[p].number == 0.0
        if (zero(NNProp.top) && zero(NNProp.left) && zero(NNProp.right) && zero(NNProp.bottom)) return true
        fun full(p: NNProp): Boolean = when (val v = s[p]) {
            is NNStyleValue.Percent -> v.value >= 100
            else -> {
                val k = v.keyword
                k != null && (k.endsWith("vw") || k.endsWith("vh") || k.endsWith("dvh") || k.endsWith("svh") || k.endsWith("lvh")) &&
                    (k.takeWhile { c -> c.isDigit() || c == '.' }.toDoubleOrNull() ?: 0.0) >= 100
            }
        }
        return (zero(NNProp.top) || zero(NNProp.bottom)) && (zero(NNProp.left) || zero(NNProp.right)) && full(NNProp.width) && full(NNProp.height)
    }

    private fun key(el: NNElement): String? {
        val slot = el.props["slot"]?.string ?: return null
        val depth = el.props["depth"]?.number?.toInt() ?: return null
        return "$slot@$depth"
    }

    /** A presented route's `children` boundary at `depth` (the route's own segment there). */
    private fun presentedBoundary(depth: Int): NNElement? {
        fun walk(el: NNElement): NNElement? {
            for (c in el.children) {
                if (c.isText) continue
                if (c.tag == "nn-segment") {
                    val d = c.props["depth"]?.number?.toInt() ?: continue
                    if ((c.props["slot"]?.string ?: "children") != "children") continue
                    if (d == depth) return c
                    if (d > depth) continue
                }
                walk(c)?.let { return it }
            }
            return null
        }
        return document.root?.let(::walk)
    }

    /** The content's root: the first element below the slot's boundaries, islands and slot holders. */
    private fun contentRoot(el: NNElement): NNElement? {
        for (c in el.children) {
            if (c.isText) continue
            if (c.tag == "nn-segment" || c.tag == "nn-island" || c.tag == "nn-slot") {
                contentRoot(c)?.let { return it }
                continue
            }
            return c
        }
        return null
    }

    /** Whether a slot's boundary shows an intercepting route: a boundary of its `children` chain is one (a page and a
     *  default end the chain; their content is not walked). iOS NNRouteSheets.showsInterception. */
    private fun showsInterception(el: NNElement): Boolean {
        fun ends(e: NNElement) = e.props["segment"]?.string.let { it == "__PAGE__" || it == "__DEFAULT__" }
        if (ends(el)) return false
        for (c in el.children) {
            if (c.isText) continue
            if (c.tag == "nn-segment") {
                if (dev.nextnative.nav.NNIntercepts.isInterceptionSegment(c.props)) return true
                if ((c.props["slot"]?.string ?: "children") != "children" || ends(c)) continue
            }
            if (showsInterception(c)) return true
        }
        return false
    }

    private fun attached(el: NNElement): Boolean {
        val root = document.root ?: return false
        return el.closest { it === root } != null
    }

    private fun part(el: NNElement, name: String): NNElement? {
        for (c in el.children) {
            if (c.isText || c.tag == "nn-overlay") continue
            if (c.props["\$nnPart"]?.string == name) return c
            part(c, name)?.let { return it }
        }
        return null
    }

    // MARK: layout (NNDocument.flush, after the page: separate Yoga roots)

    /** The sheets main shows now, laid out at the sheet's width (fixed boxes in them join the top fixed layer). */
    private val shown = ArrayList<NNSheet>()

    internal fun layout() {
        shown.clear()
        pending = false
        for (sheet in overlaySheets.values) {
            val el = sheet.element ?: continue
            // a persistent sheet is part of its page, which keeps its state while parked (another tab, a pushed
            // segment): off screen meanwhile, without events, and back with the page (iOS NNOverlays.subtreeWillDisappear)
            if (nonModal(el) && !attached(el)) continue
            val open = el.props["open"]?.bool == true
            if (!open && !sheet.closing) sheet.closing = true
            if (open && sheet.closing) sheet.closing = false // opened again while going: main shows it again
            shown.add(sheet)
        }
        for (sheet in routeSheets.values) {
            if (!sheet.ready) { pending = true; continue }
            shown.add(sheet)
        }
        if (shown.isEmpty()) return
        val width = minOf(document.env.width, MAX_WIDTH).toFloat()
        val vh = document.env.height
        document.positioning.beginSheets()
        document.positioning.intoTop = true
        try {
            for (sheet in shown) layout(sheet, if (styleOf(sheet) == 0) width else document.env.width.toFloat(), vh)
        } finally {
            document.positioning.intoTop = false
        }
    }

    private fun layout(sheet: NNSheet, width: Float, vh: Double) {
        val el = sheet.element ?: return
        val root = sheet.root
        val mark = document.inlineBlockCount()
        val ratios = document.ratioCount
        val items = ArrayList<NNBox>()
        for (child in document.layoutChildren(el)) {
            if (child.isText) continue
            val box = document.ensureBox(child)
            if (child.style?.get(NNProp.position)?.keyword == "fixed") { // the top layer, as inside the content
                document.positioning.addFixed(box)
                box.staticParent = root
                document.sync(child, box, NNYoga.Placement(viewportHeight = vh), true)
                continue
            }
            document.sync(child, box, NNYoga.Placement(inBlockFlow = true, viewportHeight = vh), true)
            items.add(box)
        }
        val blocks = document.takeInlineBlocks(mark)
        if (root.style == null) root.apply(BLOCK_STYLE, NNYoga.Placement(isRoot = true, viewportHeight = vh))
        root.floatScope = true
        root.setItems(items)
        val y = root.yoga
        val style = styleOf(sheet)
        val card = cardOf(sheet)
        val inset = if (style != 0) FloatArray(3) else insets(card)
        // a full-screen or transparent route: the screen is its viewport, as a page's (its CSS keeps clear of the bars
        // with env()); no sheet padding; a transparent one is the viewport's height (its backdrop fills it)
        NNYogaNative.set(y, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_LEFT, inset[0])
        NNYogaNative.set(y, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_RIGHT, inset[2])
        NNYogaNative.set(y, NNYogaNative.SET_PADDING, NNYogaNative.EDGE_TOP, inset[1])
        NNYogaNative.set(y, NNYogaNative.SET_MIN_HEIGHT, 0, if (style != 0) vh.toFloat() else 0f)
        NNYogaNative.set(y, NNYogaNative.SET_WIDTH, 0, width)
        NNYogaNative.calculate(y, width, Float.NaN)
        var bottom = root.applyLayout()
        // A stretched column item only knows its width after the first layout.
        // Recalculate this tree directly. Syncing it again resets the minimum.
        if (document.resolveRatioHeights(ratios)) {
            NNYogaNative.calculate(y, width, Float.NaN)
            bottom = root.applyLayout()
        }
        val lines = NNIntrinsic.LineAlignment(blocks)
        while (lines.next()) {
            NNYogaNative.calculate(y, width, Float.NaN)
            bottom = root.applyLayout()
        }
        // floats in the content, placed against this layout, laid out again until nothing moves (dom/NNFloats)
        if (!document.floats.isEmpty) {
            for (i in 0 until 6) {
                if (!document.floats.runLayer(items)) break
                NNYogaNative.calculate(y, width, Float.NaN)
                bottom = root.applyLayout()
            }
        }
        sheet.width = width
        // a Base UI popup is as high as its flow, as its fixed box on the web: what it draws below its edge (shadcn's drawer:
        // a 3rem bleed under the finger's pull, `after:absolute after:top-full`) is no content of its sheet
        sheet.contentHeight = if (card?.props?.get("\$nnPart") != null) root.layoutFrame[3] else maxOf(root.layoutFrame[3], bottom)
    }

    /** What a sheet adds around its card (left, top, right; iOS NNDocument.sheetInsets): a drawer and shadcn's Sheet are at
     *  the screen's edges on the web too, so nothing at the sides; nor for a card without padding, whose children have it
     *  (shadcn's DrawerHeader p-4: the two added up); a route's own content, which a layout outside the sheet may have
     *  padded, only when its children do (`padsItself`). The top counts the padding and margins above the first thing the
     *  content paints. */
    private fun insets(card: NNElement?): FloatArray {
        val s = card?.style ?: return floatArrayOf(SIDE_PADDING, TOP_PADDING, SIDE_PADDING)
        fun px(e: NNStyleValue) = (e.number ?: 0.0).toFloat()
        val overlay = if (card.props["\$nnPart"] == null) null else card.closest { it.tag == "nn-overlay" }
        val kind = overlay?.let { it.props["kind"]?.string ?: "dialog" }
        val edge = kind == "drawer" || kind?.endsWith("dialog") == true && card.props["data-side"] != null
        fun side(p: NNProp, m: NNProp): Float {
            val own = px(s[p])
            if (own > 0f) return if (edge) 0f else maxOf(0f, SIDE_PADDING - own)
            return if (overlay != null || roles[card] == "card" || padsItself(card, p, m)) 0f else SIDE_PADDING
        }
        var top = 0f
        var next: NNElement? = card
        while (top < TOP_PADDING) {
            val e = next ?: break
            val es = e.style ?: break
            if (e !== card) {
                top += px(es[NNProp.marginTop])
                if ((es[NNProp.backgroundColor].color?.a ?: 0.0) > 0.0 || px(es[NNProp.borderTopWidth]) > 0f) break
            }
            top += px(es[NNProp.paddingTop])
            val column = es.display == "block" || es.display == "flow-root" || es.display == "flex" && (es[NNProp.flexDirection].keyword ?: "row") == "column"
            next = if (column) document.layoutChildren(e).firstOrNull { !skipsInset(it) } else null
            if (next?.isText == true || next?.style?.display?.startsWith("inline") == true) break
        }
        return floatArrayOf(side(NNProp.paddingLeft, NNProp.marginLeft), maxOf(0f, TOP_PADDING - top), side(NNProp.paddingRight, NNProp.marginRight))
    }

    /** Every child of a route's content keeps off that side itself (Halo's card: a `px-5` header, an `mx-5` box). */
    private fun padsItself(el: NNElement, padding: NNProp, margin: NNProp): Boolean {
        val kids = document.layoutChildren(el).filter { !skipsInset(it) }
        return kids.isNotEmpty() && kids.all { k ->
            val s = k.style
            !k.isText && s != null && ((s[padding].number ?: 0.0) > 0.0 || (s[margin].number ?: 0.0) > 0.0 || padsItself(k, padding, margin))
        }
    }

    /** White space between elements, and boxes out of flow (a close button). */
    private fun skipsInset(e: NNElement): Boolean {
        if (e.isText) return e.text.orEmpty().all { it.isWhitespace() }
        val s = e.style ?: return true
        return s[NNProp.position].keyword == "absolute" || s[NNProp.position].keyword == "fixed"
    }

    /** A route sheet's style (NNSheetSpec.style): the presented route's or the config's for a modal route. */
    private fun styleOf(sheet: NNSheet): Int = if (!sheet.route) 0 else when (presentation?.style) {
        dev.nextnative.nav.NNRoutePresentation.Style.FULL_SCREEN_MODAL -> 1
        dev.nextnative.nav.NNRoutePresentation.Style.TRANSPARENT_MODAL -> 2
        else -> 0
    }

    /** The card: an absorbed popup, a hand-made modal's, a popup, else the content's root. */
    private fun cardOf(sheet: NNSheet): NNElement? {
        val el = sheet.element ?: return null
        if (!sheet.route) return part(el, "popup")
        return sheet.absorbed?.let { part(it, "popup") } ?: sheet.card ?: contentRoot(el)
    }

    /** The sheet the last `layout` laid out that main shows on top. */
    internal fun newest(): NNSheet? = shown.maxByOrNull { it.order }

    /** A full-screen or transparent route. */
    internal fun isFullScreen(sheet: NNSheet): Boolean = styleOf(sheet) != 0

    /** The specs of the sheets laid out by the last `layout`. */
    internal fun specs(): List<NNSheetSpec> {
        if (shown.isEmpty()) return emptyList()
        val d = document.density
        val clearsBottom = document.env.safeArea.getOrNull(2)?.let { it > 0 } == true
        return shown.map { sheet ->
            val style = styleOf(sheet)
            val p = if (sheet.route) presentation else null
            val el = sheet.element
            val card = cardOf(sheet)?.style
            val surface = card?.get(NNProp.backgroundColor)?.color?.let { card.colorMatrix.apply(it) }?.takeIf { it.a > 0 } ?: document.canvasColor
            val absorbedAlert = sheet.absorbed?.props?.get("kind")?.string == "alert-dialog"
            val dismissible = if (sheet.route) !absorbedAlert && style == 0 else el?.let { it.props["kind"]?.string != "alert-dialog" && it.props["dismissible"]?.bool != false } ?: true
            // a formSheet's detents (fractions of the largest height, the content's height, large: Base UI's snap forms)
            val routeSnaps = p?.detents?.takeIf { style == 0 && it.isNotEmpty() }?.map { d -> when (d) { "fit" -> "${sheet.contentHeight}px"; "large" -> "1"; else -> d } }
            val snaps = if (sheet.route) routeSnaps else (el?.props?.get("snapPoints") as? NNValue.Arr)?.items?.mapNotNull { it.string }?.takeIf { it.isNotEmpty() }
            val selected = snaps?.indexOf(el?.props?.get("snapPoint")?.string)?.coerceAtLeast(0) ?: 0
            val modal = sheet.route || !nonModal(el)
            NNSheetSpec(sheet.key, sheet.root, sheet.route, open = !sheet.closing, dismissible = dismissible,
                swipeDismissible = if (sheet.route) dismissible else el?.props?.get("swipeDismissible")?.bool ?: dismissible,
                width = Math.round(sheet.width * d), contentHeight = Math.round(sheet.contentHeight * d),
                surface = if (style == 2) NNColor(0.0, 0.0, 0.0, 0.0) else surface,
                dark = document.env.dark, snapPoints = snaps, snapPoint = selected, rem = document.rootRem.toFloat(),
                clearsBottom = clearsBottom, haptics = (card?.native?.get("data-native-haptic") ?: card?.native?.get(dev.nextnative.style.NNHaptic.property))?.trim() != "none",
                order = sheet.order, style = style, cornerRadius = p?.cornerRadius?.toFloat(),
                // (a vaul Drawer's handle is the app's own: `grabber={false}`)
                grabber = style == 0 && (if (sheet.route) p?.grabber != false else el?.props?.get("grabber")?.bool != false),
                fadeFrom = if (sheet.route) 0 else el?.props?.get("fadeFrom")?.number?.toInt()?.takeIf { snaps != null && it in 1 until snaps.size } ?: 0,
                z = level(sheet),
                label = if (sheet.route) "@${sheet.key}" else el?.props?.get("kind")?.string ?: "overlay",
                modal = modal, barBottom = if (modal) 0 else Math.round(tabBarHeight() * d))
        }
    }

    /** A Drawer or Dialog with `modal={false}`: a persistent sheet (NNSheetSpec.modal). */
    private fun nonModal(el: NNElement?): Boolean =
        el != null && el.props["modal"]?.bool == false && el.props["kind"]?.string.let { it == "drawer" || it == "dialog" }

    /** The app's tab bar (TabBar.Root). */
    internal fun tabBar(e: NNElement? = document.root): NNElement? {
        if (e == null || e.isText || e.tag == "nn-overlay") return null
        if (e.props["data-nn-primitive"]?.string == "tab-bar") return e
        for (c in e.children) tabBar(c)?.let { return it }
        return null
    }

    /** The app's tab bar fixed at the window's bottom (not shown as the rail), its height (CSS px from the viewport's
     *  bottom), 0 without one; with a bar or an accessory of the app's own (modules/NNTabBarCustomizing), theirs. */
    internal fun tabBarHeight(): Float = document.rail.run { (if (ownBar && !shown) ownBarHeight else markupBarHeight()) + accessoryHeight }

    internal fun markupBarHeight(): Float {
        val bar = tabBar()?.takeIf { !it.isHidden && it.style?.get(NNProp.position)?.keyword == "fixed" } ?: return 0f
        val f = bar.box?.layoutFrame ?: return 0f
        val vh = document.env.height.toFloat()
        if (f[3] <= 0f || abs(f[1] + f[3] - vh) > 1f) return 0f // not at the bottom
        return vh - f[1]
    }

    /** The persistent sheets (NNSheetSpec.modal false) main shows, in presentation order. */
    internal fun persistent(): List<NNSheet> = shown.filter { !it.route && !it.closing && nonModal(it.element) }.sortedBy { it.order }

    /** Where the sheet stacks in the page: its parts' highest level (a Drawer's backdrop, viewport and popup are
     *  `fixed z-50`; a route sheet's backdrop and card, or the parts of the overlay it absorbed), 0 without one. */
    private fun level(sheet: NNSheet): Int {
        val overlay = if (sheet.route) sheet.absorbed else sheet.element
        var z: Int? = null
        for ((el, l) in levels) {
            val part = (overlay != null && el.closest { it.tag == "nn-overlay" } === overlay) ||
                sheet.route && (el === sheet.backdrop || el === sheet.card)
            if (part && (z == null || l > z)) z = l
        }
        return z ?: 0
    }

    /** Whether a box is a sheet's content root: where it is on screen at rest, minus its scroll (CSS px, the fixed
     *  layer's coordinates); null for other boxes. Anchored inline overlays inside a sheet place against it. */
    internal fun keyOf(root: NNBox): String? = shown.firstOrNull { it.root === root }?.key

    internal fun origin(root: NNBox): FloatArray? {
        for (s in shown) if (s.root === root) return floatArrayOf(s.originX, s.originY - s.scrollY)
        return null
    }

    /** A shown sheet's content root, where main shows it (CSS px, the fixed layer's coordinates) and its order. */
    class Placed(val root: NNBox, val x: Float, val y: Float, val order: Int, val key: String)

    /** Debugging dump (NNScreen.dump): the shown sheets' roots with their origins. */
    fun dumpRoots(): List<Placed> = shown.map { Placed(it.root, it.originX, it.originY - it.scrollY, it.order, it.key) }

    // MARK: back, events from main (nn-core)

    /** The topmost open sheet (presentation order), if any; `route`: also route sheets. */
    fun topmost(route: Boolean = false): NNSheet? =
        (overlaySheets.values.filter { !it.closing && !nonModal(it.element) } + if (route) routeSheets.values.toList() else emptyList()).maxByOrNull { it.order }

    /** Open overlay sheets (back closes them before it pops). */
    val openCount: Int get() = overlaySheets.values.count { !it.closing && !nonModal(it.element) } // (a persistent sheet is the page's)

    /** Back on the topmost overlay sheet (main did not take it down: a back without a gesture): Escape, as on the web
     *  (Base UI closes even an AlertDialog on Escape). */
    internal fun dismissTop(reason: String): Boolean {
        val top = topmost() ?: return false
        val el = top.element ?: return false
        send(el, "dismiss", mapOf("reason" to reason))
        return true
    }

    /** A press on the page at `target`: open persistent sheets that may be dismissed hear an outside press (iOS
     *  NNOverlays.outsidePress). */
    internal fun outsidePress(target: NNElement) {
        for ((el, sheet) in overlaySheets) {
            if (sheet.closing || !nonModal(el) || !attached(el) || el.props["dismissible"]?.bool == false) continue
            if (target.closest { it === el } != null) continue
            if (target.closest { it.props["\$nnTrigger"]?.string == el.props["for"]?.string } != null) continue
            // an overlay opened from it is on top (a Dialog in the sheet): the press is that one's outside press only
            // (Base UI's floating tree: a parent with an open child ignores outside presses)
            if (openInside(el)) continue
            document.dispatch("dismiss", el, mapOf("reason" to "outside-press"), bubbles = false)
        }
    }

    /** An open overlay inside `el` (one opened from it). */
    private fun openInside(el: NNElement): Boolean =
        el.children.any { (it.tag == "nn-overlay" && it.props["open"]?.bool == true) || openInside(it) }

    /** A drag took a persistent sheet below its lowest detent (main put it back): JS decides (Base UI's swipe
     *  dismissal; an app keeping `open` true keeps it up). */
    fun dismissAsked(key: String, reason: String) {
        val sheet = overlaySheets.values.firstOrNull { it.key == key } ?: return
        sheet.element?.let { send(it, "dismiss", mapOf("reason" to reason)) }
    }

    /** Main showed the sheet (its enter animation ended): JS hears `opened`. */
    fun shown(key: String) {
        val sheet = overlaySheets.values.firstOrNull { it.key == key } ?: return
        sheet.element?.let { send(it, "opened", emptyMap()) }
    }

    /** A modal dismissal has committed. Dispatch before any input on the exposed page. */
    fun commitDismiss(key: String, reason: String) {
        val sheet = overlaySheets.values.firstOrNull { it.key == key && !it.closing } ?: return
        val el = sheet.element ?: return
        if (document.element(el.id) === el) document.dispatch("dismiss", el, mapOf("reason" to reason), bubbles = false)
    }

    /** Main finished the exit. Send closed once JS has closed the sheet, or present it again. */
    fun gone(key: String) {
        val (el, sheet) = overlaySheets.entries.firstOrNull { it.value.key == key }?.toPair() ?: return
        // A handler can unmount the overlay with its last open prop still true.
        if (document.element(el.id) !== el) { overlaySheets.remove(el); drop(sheet); return }
        if (el.props["open"]?.bool != true) {
            overlaySheets.remove(el)
            drop(sheet)
            document.dispatch("closed", el, emptyMap(), bubbles = false)
        } else {
            sheet.closing = false // kept open (preventDefault), or opened again: presented again
            sheet.order = nextOrder()
        }
        document.setNeedsFlush()
    }

    /** A navigation takes `root` out of the tree (NNDocument.subtreeWillDisappear): the modal sheets presented from it
     *  go now, with their page (their element stays in the document while the segment is parked for back, so nothing
     *  else would take them down: they stayed over the next page, with no nn-overlay of its own), and JS hears
     *  `dismiss {reason: none}` (iOS NNOverlays.subtreeWillDisappear), then `closed` once it closed them, often later
     *  (NNDocument.dismissWithPage). One JS keeps open comes back with its page (`decide` presents it again once its
     *  element is in the tree). A persistent sheet is part of its page: it only goes off screen meanwhile (`layout`). */
    internal fun subtreeWillDisappear(root: NNElement) {
        for ((el, sheet) in overlaySheets.entries.toList()) {
            if (nonModal(el) || el.closest { it === root } == null) continue
            overlaySheets.remove(el)
            drop(sheet)
            document.dismissWithPage(el)
        }
    }

    /** The user dragged a Drawer to another snap point. */
    fun snapped(key: String, index: Int) {
        val sheet = overlaySheets.values.firstOrNull { it.key == key } ?: return
        val el = sheet.element ?: return
        val points = (el.props["snapPoints"] as? NNValue.Arr)?.items?.mapNotNull { it.string } ?: return
        send(el, "snapPointChange", mapOf("index" to index.toDouble(), "snapPoint" to (points.getOrNull(index) ?: "")))
    }

    /** Main placed the sheet's content at rest (`x`, `y`: CSS px in the fixed layer's coordinates) or scrolled it. */
    fun placed(key: String, x: Float, y: Float, scroll: Float) {
        val sheet = overlaySheets.values.firstOrNull { it.key == key } ?: routeSheets[key] ?: return
        if (sheet.originX == x && sheet.originY == y && sheet.scrollY == scroll) return
        sheet.originX = x; sheet.originY = y; sheet.scrollY = scroll
        if (document.overlays.openCount > 0) document.setNeedsFlush() // anchored popups inside it follow
    }

    /** JS commits during the dispatch: events go after the running flush. */
    private fun send(el: NNElement, event: String, payload: Map<String, Any?>) {
        if (!document.overlayEvent(el, event)) return // shown again by a flip: not opened again
        document.schedule(Runnable { if (document.element(el.id) === el) document.dispatch(event, el, payload, bubbles = false) })
    }

    private fun drop(sheet: NNSheet) {
        sheet.root.setItems(emptyList())
        shown.remove(sheet)
        document.releaseLater(sheet.root)
    }

    fun dispose() {
        for (s in overlaySheets.values + routeSheets.values) s.root.release()
        overlaySheets.clear(); routeSheets.clear(); shown.clear()
    }

    private val INLINE_PENDING = NNPresentation.Decision(NNPresentation.INLINE, "")
    private val UNPOSITIONED = arrayOf(NNProp.position, NNProp.top, NNProp.right, NNProp.bottom, NNProp.left, NNProp.marginTop,
        NNProp.marginRight, NNProp.marginBottom, NNProp.marginLeft, NNProp.zIndex, NNProp.transform, NNProp.translate, NNProp.rotate,
        NNProp.scale, NNProp.animationName, NNProp.opacity, NNProp.transitionProperty)
    private val UNSURFACED = arrayOf(NNProp.borderTopLeftRadius, NNProp.borderTopRightRadius, NNProp.borderBottomRightRadius,
        NNProp.borderBottomLeftRadius, NNProp.boxShadow, NNProp.backdropFilter, NNProp.maxHeight, NNProp.overflowX, NNProp.overflowY,
        NNProp.filter, NNProp.width, NNProp.maxWidth, NNProp.minWidth, NNProp.height, NNProp.minHeight)
    private val BORDERS = arrayOf(NNProp.borderTopWidth, NNProp.borderRightWidth, NNProp.borderBottomWidth, NNProp.borderLeftWidth,
        NNProp.outlineWidth)

    /** Logs presentation decisions (logcat next-native, debug level). */
    @JvmField var DEBUG = false
}

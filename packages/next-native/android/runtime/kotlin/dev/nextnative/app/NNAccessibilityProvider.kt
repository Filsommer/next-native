// The Android half of accessibility (SPEC §17): the page as virtual nodes of the screen view, in document order, the
// way Chrome on Android exposes web content to TalkBack, Switch Access and UI Automator. The DOM lives on nn-core: while
// an accessibility service reads the screen, nn-core builds a snapshot of dom/NNAccessibility's tree after its layouts
// (coalesced) and main shows it; nothing is built before a service first asks. Box views stay unimportant for
// accessibility; real views inside the page (text fields, web islands' pages) are attached at their DOM position.

package dev.nextnative.app

import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.text.SpannableString
import android.text.Spanned
import android.text.style.URLSpan
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import dev.nextnative.dom.NNAXNode
import dev.nextnative.dom.NNAccessibility
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.render.NNBoxView

/** One node as main shows it (immutable, built on nn-core). `rects`: a text piece's line rects (left, top, right,
 *  bottom per line, px in its box view); null: the box view's bounds, or (no box) its children's. */
class NNAXSnapNode(
    @JvmField val id: Int, @JvmField val parent: Int, @JvmField val node: NNAXNode, @JvmField val elementId: Int,
    @JvmField val href: String?, @JvmField val box: NNBox?, @JvmField val rects: FloatArray?, @JvmField val children: IntArray,
    /** Shown by the real view inside its box (a text field, a web island's page) instead of a virtual node. */
    @JvmField val real: Boolean,
    /** Takes input focus (dom/NNFocus: a hardware keyboard's Tab, Switch Access); has it. */
    @JvmField val focusable: Boolean = false,
    @JvmField val focused: Boolean = false,
    /** In a toast card (dom/NNToasts): drawn by the toast layer, not the page. */
    @JvmField val toast: Boolean = false,
    /** In a persistent sheet (NNAXNode.sheet): its key. */
    @JvmField val sheet: String? = null,
)

class NNAXSnapshot(@JvmField val nodes: android.util.SparseArray<NNAXSnapNode>, @JvmField val roots: IntArray,
    /** A route sheet's tree (dom/NNSheets.routeSlot): the pane's title (its dialog's name, else its first heading's). */
    @JvmField val pane: String? = null,
    /** The roots drawn in the fixed layer or the top layer (a fixed tab bar, a header, an open dialog): outside the
     *  page's scrolling node (NNAccessibilityProvider.PAGE_ID). */
    @JvmField val fixedRoots: Set<Int> = emptySet(),
    /** The persistent sheets' panes (in no `roots`), read after the page. */
    @JvmField val sheets: IntArray = IntArray(0),
    /** The tab bar's (first) root, with a persistent sheet up; 0: none. */
    @JvmField val bar: Int = 0,
    /** Virtual node to focus when this snapshot exposes the dialog's opener again. */
    @JvmField val dialogReturn: Int? = null,
    /** Label hit boxes (including anonymous text runs) to the toggle's existing virtual id. */
    @JvmField val labelTargets: Map<NNBox, Int> = emptyMap())

/** nn-core: builds snapshots with virtual ids that stay the same for the same element (or text piece) across them, so
 *  TalkBack keeps its place when the page changes. */
class NNAXSnapshotBuilder {
    private var ids = HashMap<Any, Int>()
    private var next = 1

    fun build(document: NNDocument): NNAXSnapshot {
        val nodes = android.util.SparseArray<NNAXSnapNode>()
        val labelTargets = HashMap<NNBox, Int>()
        fun indexLabel(box: NNBox, id: Int) {
            labelTargets[box] = id
            for (child in box.items) indexLabel(child, id)
        }
        var dialogReturn: Int? = null
        val seen = HashMap<Any, Int>()
        val d = document.density
        fun id(n: NNAXNode): Int {
            val key: Any = if (n.isSheetPart) Pair(n.sheet, n.role) else n.element?.let { e -> if (n.start < 0 || n.box?.owner !== e) e.id else Pair(e.id, n.start) }
                ?: Triple(System.identityHashCode(n.box), n.start, n.end)
            val v = seen[key] ?: ids[key] ?: next++
            seen[key] = v
            return v
        }
        fun add(n: NNAXNode, parent: Int, inToast: Boolean = false, sheet: String? = n.sheet): Int {
            val id = id(n)
            for (label in n.toggleLabels) indexLabel(label, id)
            val toast = inToast || n.element?.props?.get("\$nnToast") != null
            val kids = n.children.map { add(it, id, toast, sheet) }.toIntArray()
            val box = n.box
            var rects: FloatArray? = null
            if (box != null && n.start >= 0) {
                val laid = box.laid
                val text = box.text
                if (laid != null && text != null) {
                    val left = box.insets[0] * d
                    val top = box.textTop() * d
                    val r = text.rects(laid, n.start, n.end)
                    rects = FloatArray(r.size * 4) { i -> r[i / 4][i % 4] + if (i % 2 == 0) left else top }
                }
            }
            val real = n.start < 0 && box != null && box.owner === n.element &&
                (box.kind == NNBox.Kind.WEB || box.kind == NNBox.Kind.NATIVE || box.kind == NNBox.Kind.CONTROL && n.role in setOf("textbox", "searchbox", "spinbutton"))
            val el = n.element?.takeIf { n.start < 0 || it.box == null }
            if (!real && el != null && el === document.focusedElement && el.id == document.dialogReturnId) dialogReturn = id
            nodes.put(id, NNAXSnapNode(id, parent, n, n.element?.id ?: 0, n.element?.closest { it.tag == "a" && it.href != null }?.href,
                box, rects, kids, real, el != null && dev.nextnative.dom.NNFocus.isFocusable(el), el != null && el === document.focusedElement, toast, sheet))
            return id
        }
        val (tree, sheetNodes) = NNAccessibility.tree(document).partition { it.sheet == null }
        // a persistent sheet: its pane (the detents' actions) holding its grabber and the scroll view of its content
        val sheets = sheetNodes.groupBy { it.sheet }.map { (key, nodes) ->
            fun own(role: String) = NNAXNode(role, null).also { it.sheet = key }
            val grabber = own("button").also { it.name = GRABBER; it.leaf = true }
            val scroll = own("scroll").also { it.children = ArrayList(nodes) }
            add(own("sheet").also { it.children = arrayListOf(grabber, scroll) }, AccessibilityNodeProvider.HOST_VIEW_ID)
        }.toIntArray()
        val roots = tree.map { add(it, AccessibilityNodeProvider.HOST_VIEW_ID) }.toIntArray()
        val layers = setOf(document.positioning.fixedRoot, document.positioning.topRoot)
        fun firstBox(n: NNAXNode): NNBox? = n.box ?: n.children.firstNotNullOfOrNull(::firstBox)
        fun fixed(n: NNAXNode): Boolean = generateSequence(firstBox(n)) { it.parentBox }.any { it in layers }
        val fixedRoots = tree.indices.filter { fixed(tree[it]) }.map { roots[it] }.toSet()
        ids = seen
        var pane: String? = null
        if (document.sheets.routeSlot() != null) {
            fun first(ns: List<NNAXNode>, roles: Set<String>): NNAXNode? { for (n in ns) { if (n.role in roles && n.name.isNotBlank()) return n; first(n.children, roles)?.let { return it } }; return null }
            pane = (first(tree, setOf("dialog", "alertdialog")) ?: first(tree, setOf("heading")))?.name ?: ""
        }
        val bar = if (sheets.isEmpty()) 0 else roots.getOrElse(NNAccessibility.barIndex(tree, document)) { 0 }
        document.dialogReturnId = null
        return NNAXSnapshot(nodes, roots, pane, fixedRoots, sheets, bar, dialogReturn, labelTargets)
    }

    companion object {
        /** A sheet's drag handle, its place and what a double tap does: VoiceOver's words for UIKit's (its accessibility
         *  bundle's sheet.grabber, sheet.card.size.small / medium / full). */
        const val GRABBER = "Sheet Grabber"
        fun detent(canExpand: Boolean, canCollapse: Boolean): String = if (!canExpand) "Expanded" else if (canCollapse) "Half screen" else "Collapsed"
    }
}

/** A framework view TalkBack reads as a button ("Cancel, button"): the native chrome's TextViews that act on a tap. */
internal fun nnButtonRole(v: View, roleDescription: String? = null, item: IntArray? = null) {
    v.accessibilityDelegate = object : View.AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(host, info)
            info.className = android.widget.Button::class.java.name
            roleDescription?.let { info.extras.putCharSequence("AccessibilityNodeInfo.roleDescription", it) }
            // a navigation item's place (Material's: TalkBack's "1 of 3"), selected
            @Suppress("DEPRECATION") item?.let { info.collectionItemInfo = AccessibilityNodeInfo.CollectionItemInfo.obtain(it[0], 1, 0, 1, false, host.isSelected) }
        }
    }
}

/** Main: the screen view's virtual tree. */
class NNAccessibilityProvider(private val host: NNScreenView, private val screen: NNScreen) : AccessibilityNodeProvider() {
    private var snapshot: NNAXSnapshot? = null
    private var focused = NO_ID
    private val manager = host.context.getSystemService(AccessibilityManager::class.java)
    private val stateListener = AccessibilityManager.AccessibilityStateChangeListener { on -> if (!on) screen.accessibilityActive = false }

    init { manager?.addAccessibilityStateChangeListener(stateListener) }

    fun release() { manager?.removeAccessibilityStateChangeListener(stateListener) }

    /** A new snapshot from nn-core: the tree under the host changed. */
    fun update(s: NNAXSnapshot) {
        val appeared = s.pane != null && snapshot?.pane == null
        // The click event precedes the DOM update. Notify TalkBack when the focused
        // control actually changes, skipping controlled inputs that reject a click.
        val before = snapshot?.nodes?.get(focused)?.node
        snapshot = s
        val after = s.nodes[focused]?.node
        if (Build.VERSION.SDK_INT >= 36 && before != null && after != null &&
            checkedChanged(before, after)) {
            send(focused, AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED, AccessibilityEvent.CONTENT_CHANGE_TYPE_CHECKED)
        }
        if (focused != NO_ID && s.nodes[focused] == null) focused = NO_ID
        val title = s.pane?.ifEmpty { " " } // (a pane needs a title)
        if (Build.VERSION.SDK_INT >= 28 && host.accessibilityPaneTitle?.toString() != title) host.accessibilityPaneTitle = title
        contentChanged()
        // inputFocused ran against the modal tree. Resolve the opener's new virtual id only once the
        // page is back. Input focus alone leaves the reader free to restart at the first heading.
        s.dialogReturn?.let { id ->
            if (manager?.isEnabled == true && host.isShown) {
                if (inputFocus != id) {
                    inputFocus = id
                    send(id, AccessibilityEvent.TYPE_VIEW_FOCUSED)
                }
                performAction(id, AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
            }
        }
        if (appeared) paneAppeared(s)
    }

    /** A route sheet came up over the page (this screen shows only it): TalkBack hears its title (a pane's window state
     *  change, as Chrome's dialog name) and its focus goes in, to the first node it stops on (unless input focus went
     *  in already: a Dialog's first control), as VoiceOver's moves into iOS's presented sheet. */
    private fun paneAppeared(s: NNAXSnapshot) {
        if (manager?.isEnabled != true) return
        @Suppress("DEPRECATION") val e = AccessibilityEvent.obtain(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)
        e.contentChangeTypes = AccessibilityEvent.CONTENT_CHANGE_TYPE_PANE_APPEARED
        e.packageName = host.context.packageName
        e.setSource(host)
        s.pane?.takeIf { it.isNotEmpty() }?.let { e.text.add(it) }
        host.parent?.requestSendAccessibilityEvent(host, e)
        if (inputFocus != NO_ID && s.nodes[inputFocus] != null) return
        fun first(ids: IntArray): Int { for (c in ids) { val n = s.nodes[c] ?: continue; if (!n.real && stop(n, s)) return c; first(n.children).let { if (it != NO_ID) return it } }; return NO_ID }
        first(s.roots).takeIf { it != NO_ID }?.let { id -> host.post { if (focused == NO_ID) performAction(id, AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null) } }
    }

    /** Node TalkBack was on when a route sheet covered this screen (or the one it double-tapped: the opener). */
    private var opener = NO_ID
    /** The node that had accessibility focus or was clicked last (kept when the focus is cleared: hiding a view clears it). */
    private var lastFocus = NO_ID

    /** NNNavigator: a route sheet's screen above covers this one (`covered`: its nodes leave TalkBack's reach, the view
     *  IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS), or it went: TalkBack's focus goes back to the opener, as
     *  Chrome's returns to the link a dialog was opened from. Main. */
    fun covered(on: Boolean) {
        if (on) { opener = lastFocus; return }
        val id = opener
        opener = NO_ID
        if (id == NO_ID || manager?.isEnabled != true || snapshot?.nodes?.get(id) == null) return
        // (this provider may still think it has it: the reader's focus went into the sheet's screen meanwhile)
        host.post { focused = NO_ID; performAction(id, AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null) }
    }

    private var changePosted = false

    /** The page scrolled or changed: bounds are read again (at most one event per 100 ms). */
    private var scrollPosted = false

    /** The page scrolled (main): TalkBack waits for the page node's scroll event after scrolling it (PAGE_ID). */
    fun pageScrolled() {
        if (scrollPosted || manager?.isEnabled != true) return
        scrollPosted = true
        host.postDelayed({
            scrollPosted = false
            if (manager?.isEnabled != true) return@postDelayed
            val e = AccessibilityEvent.obtain(AccessibilityEvent.TYPE_VIEW_SCROLLED)
            e.packageName = host.context.packageName
            e.className = "android.widget.ScrollView"
            e.setSource(host, PAGE_ID)
            e.scrollY = host.page.scrollY
            e.maxScrollY = maxOf(0, (host.page.getChildAt(0)?.height ?: 0) - host.page.height)
            host.parent?.requestSendAccessibilityEvent(host, e)
        }, 100)
    }

    fun contentChanged() {
        if (changePosted || manager?.isEnabled != true) return
        changePosted = true
        host.postDelayed({
            changePosted = false
            if (manager?.isEnabled != true) return@postDelayed // the service left meanwhile (the framework throws)
            val e = AccessibilityEvent.obtain(AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED)
            e.contentChangeTypes = AccessibilityEvent.CONTENT_CHANGE_TYPE_SUBTREE
            e.packageName = host.context.packageName
            e.setSource(host)
            host.parent?.requestSendAccessibilityEvent(host, e)
        }, 100)
    }

    override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo? {
        screen.accessibilityWanted()
        val snap = snapshot
        if (virtualViewId == HOST_VIEW_ID) {
            @Suppress("DEPRECATION") val info = AccessibilityNodeInfo.obtain(host)
            host.onInitializeAccessibilityNodeInfo(info)
            if (snap != null) for (c in hostChildren(snap)) {
                if (c == PAGE_ID) info.addChild(host, PAGE_ID) else addChildren(info, intArrayOf(c), snap)
            }
            for (v in host.accessibilityLayers()) info.addChild(v)
            return info
        }
        if (virtualViewId == PAGE_ID) {
            // the page's content as Android's scrolling views hold theirs: TalkBack scrolls this node by itself when its
            // next node lies outside it (a fixed tab bar) and nodes below the fold are still to come, as Chrome's page
            // and iOS's scroll view go on to them
            @Suppress("DEPRECATION") val info = AccessibilityNodeInfo.obtain(host, PAGE_ID)
            info.packageName = host.context.packageName
            info.setSource(host, PAGE_ID)
            info.setParent(host)
            info.className = "android.widget.ScrollView"
            if (snap != null) addChildren(info, snap.roots.filter { it !in snap.fixedRoots }.toIntArray(), snap)
            val loc = IntArray(2)
            host.page.getLocationOnScreen(loc)
            val r = Rect(loc[0], loc[1], loc[0] + host.page.width, loc[1] + host.page.height)
            @Suppress("DEPRECATION") info.setBoundsInParent(r)
            info.setBoundsInScreen(r)
            info.isVisibleToUser = host.page.isShown
            val fwd = host.page.canScrollVertically(1); val back = host.page.canScrollVertically(-1)
            if (fwd) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
            if (back) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
            info.isScrollable = fwd || back
            return info
        }
        val s = snap?.nodes?.get(virtualViewId) ?: return null
        val n = s.node
        @Suppress("DEPRECATION") val info = AccessibilityNodeInfo.obtain(host, virtualViewId)
        info.packageName = host.context.packageName
        info.setSource(host, virtualViewId)
        info.setParent(host, parentOf(s, snap))
        val scroller = scroller(s)
        // a persistent sheet's own nodes: its pane (BottomSheetBehavior's actions on the sheet's view), its grabber, its scroll view
        val sheet = if (n.isSheetPart) host.sheets.persistent(n.sheet!!) else null
        // TalkBack sorts siblings that overlap by their bounds (the page goes on under the sheet) and skipped it going past
        // the page's last node: after what is before it here (the page's node, a fixed page shell), whatever it covers
        if (sheet != null && n.role == "sheet") {
            val order = hostChildren(snap)
            val before = order.getOrElse(order.indexOf(s.id) - 1) { HOST_VIEW_ID }
            val real = snap.nodes[before]?.takeIf { it.real }?.let { (it.box?.view as? NNBoxView)?.accessibilityView }
            if (real != null) info.setTraversalAfter(real) else if (before != HOST_VIEW_ID) info.setTraversalAfter(host, before)
        }
        info.className = if (sheet != null && n.role == "scroll") "android.widget.ScrollView" else if (scroller != null && n.role == "generic") if (scroller is android.widget.HorizontalScrollView) "android.widget.HorizontalScrollView" else "android.widget.ScrollView"
            else if (n.pressed != null) "android.widget.ToggleButton" else className(n.role) // aria-pressed: Chrome's toggle button
        addChildren(info, s.children, snap)
        val bounds = bounds(s, snap)
        @Suppress("DEPRECATION") info.setBoundsInParent(bounds)
        info.setBoundsInScreen(bounds)
        info.isVisibleToUser = visible(bounds) && (s.box?.view?.isShown ?: true)
        info.isImportantForAccessibility = true
        info.isEnabled = !n.disabled
        info.isSelected = n.selected
        n.identifier?.let { info.viewIdResourceName = it }
        val name = n.name.takeIf { it.isNotBlank() }
        when (n.role) {
            "image" -> info.contentDescription = name
            "link" -> info.text = name?.let { t -> SpannableString(t).also { it.setSpan(URLSpan(s.href ?: ""), 0, t.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) } }
            "combobox", "slider", "spinbutton", "progressbar", "meter", "ColorWell" -> {
                info.text = n.value ?: name
                if (Build.VERSION.SDK_INT >= 26 && n.value != null) info.hintText = name
            }
            else -> if (n.leaf || n.role == "StaticText" || n.role == "heading") info.text = name // a heading holding a link: its whole text, as Chrome's
                // a card button with an author's name (or nothing but controls): its name, not its first text child's
                else if (n.element?.let { NNAccessibility.namedContainer(it, n.role) } == true) info.contentDescription = name
        }
        // a dialog's name (Chrome's pane title: TalkBack says it when its focus goes in)
        if (Build.VERSION.SDK_INT >= 28 && (n.role == "dialog" || n.role == "alertdialog") && name != null) info.paneTitle = name
        // Chrome's role descriptions (TalkBack says "tab", "main", "navigation"… instead of the class's word or nothing)
        roleDescription(n.role, n.element?.tag)?.let { info.extras.putCharSequence("AccessibilityNodeInfo.roleDescription", it) }
        (n.checked ?: n.pressed)?.let { info.isCheckable = true; info.isChecked = it == "true" }
        if (n.invalid) info.isContentInvalid = true
        if (Build.VERSION.SDK_INT >= 36) info.isFieldRequired = n.required
        // a tri-state checkbox's mixed (`aria-checked="mixed"`, `indeterminate`): "partially checked", VoiceOver's "mixed"
        if (Build.VERSION.SDK_INT >= 28) {
            info.isHeading = n.role == "heading" || headingStop(s, snap)
            info.isScreenReaderFocusable = stop(s, snap)
        }
        // a <select>'s collapsed state (Chrome: combobox, expanded false)
        val expanded = n.expanded ?: if (n.role == "combobox" && n.element?.tag == "select") false else null
        if (Build.VERSION.SDK_INT >= 30) listOfNotNull(if (n.checked == "mixed" || n.pressed == "mixed") "partially checked" else null, expanded?.let { if (it) "expanded" else "collapsed" })
            .takeIf { it.isNotEmpty() }?.let { info.stateDescription = it.joinToString(", ") }
        n.description?.let { if (Build.VERSION.SDK_INT >= 26 && info.hintText == null) info.hintText = it }
        // Chrome's collections: a table's DOM rows and columns, its cells' places (header cells as headings); a list's,
        // listbox's, menu's, tablist's or tree's items (one column; DOM places, not aria-posinset, as Chrome on Android:
        // TalkBack's "1 of 3", "row 2, column 1"; dom/NNAccessibility.setPositions)
        n.grid?.let { g -> @Suppress("DEPRECATION") info.collectionInfo = AccessibilityNodeInfo.CollectionInfo.obtain(g[0], g[1], false) }
        if (n.grid == null && n.role in NNAccessibility.setItems) {
            @Suppress("DEPRECATION") info.collectionInfo = AccessibilityNodeInfo.CollectionInfo.obtain(n.setSize, 1, n.role == "tree")
        }
        n.cell?.let { c ->
            @Suppress("DEPRECATION") info.collectionItemInfo = AccessibilityNodeInfo.CollectionItemInfo.obtain(c[0], c[1], c[2], c[3], n.role == "columnheader" || n.role == "rowheader")
        }
        if (n.cell == null && n.posInSet > 0) {
            @Suppress("DEPRECATION") info.collectionItemInfo = AccessibilityNodeInfo.CollectionItemInfo.obtain(n.posInSet - 1, 1, 0, 1, false, n.selected)
        }
        if (activates(n) && !n.disabled) {
            info.isClickable = true
            info.isFocusable = true
            info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
        }
        // a slider (a range, role=slider) or spin button: its range, and TalkBack's adjusting (volume keys, swipe up / down)
        // as scroll actions, as Chrome's nodes (dom/NNFocus.step)
        n.valueRange?.let { r ->
            @Suppress("DEPRECATION") info.rangeInfo = AccessibilityNodeInfo.RangeInfo.obtain(AccessibilityNodeInfo.RangeInfo.RANGE_TYPE_FLOAT, r[0].toFloat(), r[1].toFloat(), r[2].toFloat())
            if (!n.disabled) {
                if (r[2] < r[1]) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
                if (r[2] > r[0]) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
            }
        }
        // input focus (dom/NNFocus), as Chrome's virtual nodes: a keyboard's Tab and Switch Access move it
        if (s.focusable) {
            info.isFocusable = true
            info.isFocused = s.focused
            info.addAction(if (s.focused) AccessibilityNodeInfo.AccessibilityAction.ACTION_CLEAR_FOCUS else AccessibilityNodeInfo.AccessibilityAction.ACTION_FOCUS)
        }
        // an overflow: auto box (kept in the tree as Chrome keeps scroll containers): TalkBack's scroll actions scroll it
        if (scroller != null) {
            val fwd = scroller.canScrollVertically(1) || scroller.canScrollHorizontally(1)
            val back = scroller.canScrollVertically(-1) || scroller.canScrollHorizontally(-1)
            if (fwd) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
            if (back) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
            info.isScrollable = fwd || back
        }
        if (sheet != null) sheetActions(info, sheet, n)
        info.isAccessibilityFocused = focused == virtualViewId
        info.addAction(if (focused == virtualViewId) AccessibilityNodeInfo.AccessibilityAction.ACTION_CLEAR_ACCESSIBILITY_FOCUS
            else AccessibilityNodeInfo.AccessibilityAction.ACTION_ACCESSIBILITY_FOCUS)
        return info
    }

    /** A persistent sheet's detents as Android's BottomSheetBehavior exposes them (expand / collapse: a detent at a time;
     *  dismiss), on its pane and its grabber, which says its place and takes a double tap (up a detent, from the highest to
     *  the lowest, the only one: dismissed, as UIKit's). Its scroll view scrolls the content within what it shows: TalkBack
     *  goes on through it at any detent (an expand there would skip what it brings up). */
    private fun sheetActions(info: AccessibilityNodeInfo, sheet: NNSheetView, n: NNAXNode) {
        if (n.role == "scroll") {
            if (sheet.canScroll(1)) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_FORWARD)
            if (sheet.canScroll(-1)) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_BACKWARD)
            info.isScrollable = sheet.canScroll(1) || sheet.canScroll(-1)
            return
        }
        val up = sheet.canStep(true)
        val down = sheet.canStep(false)
        if (up) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_EXPAND)
        if (down) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_COLLAPSE)
        if (sheet.spec.dismissible) info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_DISMISS)
        if (n.role == "button") {
            if (Build.VERSION.SDK_INT >= 30) info.stateDescription = NNAXSnapshotBuilder.detent(up, down)
            val does = if (up) "expand" else if (down) "collapse" else if (sheet.spec.dismissible) "dismiss" else null
            info.isClickable = does != null
            if (does != null) info.addAction(AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, does))
            else info.removeAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
        }
    }

    /** An action on a persistent sheet's own node; null: not one of the sheet's (focus). */
    private fun sheetAction(s: NNAXSnapNode, action: Int): Boolean? {
        val sheet = host.sheets.persistent(s.node.sheet ?: return null) ?: return false
        return when (action) {
            AccessibilityNodeInfo.ACTION_EXPAND -> sheet.step(true)
            AccessibilityNodeInfo.ACTION_COLLAPSE -> sheet.step(false)
            AccessibilityNodeInfo.ACTION_DISMISS -> sheet.spec.dismissible && sheet.askDismiss()
            AccessibilityNodeInfo.ACTION_CLICK -> s.node.role == "button" &&
                (sheet.step(true) || sheet.step(false, lowest = true) || sheet.spec.dismissible && sheet.askDismiss()).also { if (it) send(s.id, AccessibilityEvent.TYPE_VIEW_CLICKED) }
            AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> sheet.canScroll(1).also { if (it) sheet.scrollPage(1) }
            AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> sheet.canScroll(-1).also { if (it) sheet.scrollPage(-1) }
            else -> null
        }
    }

    /** A persistent sheet settled at a detent or scrolled (main): its nodes' bounds are read again, and TalkBack hears the
     *  scroll it asked for (PAGE_ID's, for the sheet's scroll view). */
    fun sheetMoved(key: String) {
        if (manager?.isEnabled != true) return
        val snap = snapshot ?: return
        contentChanged()
        val id = snap.sheets.firstOrNull { snap.nodes[it]?.sheet == key }?.let { snap.nodes[it].children.last() } ?: return
        host.removeCallbacks(sheetScrolled[key])
        val r = Runnable { if (manager.isEnabled) send(id, AccessibilityEvent.TYPE_VIEW_SCROLLED) }
        sheetScrolled[key] = r
        host.postDelayed(r, 100)
    }

    private val sheetScrolled = HashMap<String, Runnable>()

    /** The virtual parent of a node: the page node for the page's roots. */
    private fun parentOf(s: NNAXSnapNode, snap: NNAXSnapshot): Int =
        if (s.parent == HOST_VIEW_ID && !s.node.isSheetPart && s.id !in snap.fixedRoots) PAGE_ID else s.parent

    /** Virtual children, or the real view of a text field / web island at its place. */
    private fun addChildren(info: AccessibilityNodeInfo, ids: IntArray, snap: NNAXSnapshot) {
        for (c in ids) {
            val child = snap.nodes[c] ?: continue
            if (child.real) {
                val v = (child.box?.view as? NNBoxView)?.accessibilityView
                if (v != null) {
                    (v as? dev.nextnative.render.NNEditText)?.let { e ->
                        e.accessibilityParent = host to parentOf(child, snap)
                        e.accessibilityLabel = child.node.name.takeIf { it.isNotBlank() }
                        e.accessibilityDescription = child.node.description // aria-describedby / -description / title, as iOS's hint
                        e.accessibilityId = child.node.identifier // data-testid / id: UI Automator's resource id
                        e.accessibilityInvalid = child.node.invalid
                        e.accessibilityRequired = child.node.required
                    }
                    info.addChild(v)
                    continue
                }
            }
            info.addChild(host, c)
        }
    }

    override fun performAction(virtualViewId: Int, action: Int, arguments: Bundle?): Boolean {
        if (virtualViewId == HOST_VIEW_ID || virtualViewId == PAGE_ID) {
            val page = host.page
            return when (action) {
                AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> page.canScrollVertically(1).also { if (it) page.smoothScrollBy(0, page.height * 4 / 5) }
                AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> page.canScrollVertically(-1).also { if (it) page.smoothScrollBy(0, -page.height * 4 / 5) }
                else -> virtualViewId == HOST_VIEW_ID && host.performAccessibilityAction(action, arguments)
            }
        }
        val s = snapshot?.nodes?.get(virtualViewId) ?: return false
        if (s.node.isSheetPart) sheetAction(s, action)?.let { return it }
        when (action) {
            AccessibilityNodeInfo.ACTION_SCROLL_FORWARD, AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> {
                if (s.node.valueRange != null) { // a slider: a step (dom/NNFocus.step)
                    if (s.node.disabled || s.elementId == 0) return false
                    val document = screen.document
                    val id = s.elementId
                    val up = action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                    NNCore.post { document.element(id)?.let { dev.nextnative.dom.NNFocus.step(it, up, document) } }
                    return true
                }
                val v = scroller(s) ?: return false
                val dir = if (action == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) 1 else -1
                val y = v.canScrollVertically(dir)
                if (!y && !v.canScrollHorizontally(dir)) return false
                if (y) (v as android.widget.ScrollView).smoothScrollBy(0, dir * v.height * 4 / 5)
                else (v as android.widget.HorizontalScrollView).smoothScrollBy(dir * v.width * 4 / 5, 0)
                return true
            }
            AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS -> {
                if (focused == virtualViewId) return false
                val old = focused
                focused = virtualViewId
                lastFocus = virtualViewId
                if (old != NO_ID) send(old, AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUS_CLEARED)
                scrollIntoView(s)
                host.invalidate()
                send(virtualViewId, AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED)
                return true
            }
            AccessibilityNodeInfo.ACTION_CLEAR_ACCESSIBILITY_FOCUS -> {
                if (focused != virtualViewId) return false
                focused = NO_ID
                host.invalidate()
                send(virtualViewId, AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUS_CLEARED)
                return true
            }
            AccessibilityNodeInfo.ACTION_FOCUS, AccessibilityNodeInfo.ACTION_CLEAR_FOCUS -> {
                if (!s.focusable || s.elementId == 0) return false
                val document = screen.document
                val id = s.elementId
                val on = action == AccessibilityNodeInfo.ACTION_FOCUS
                NNCore.post { document.element(id)?.let { if (on) dev.nextnative.dom.NNFocus.focus(it, document, visible = true) else dev.nextnative.dom.NNFocus.blur(document, it) } }
                return true
            }
            AccessibilityNodeInfo.ACTION_CLICK -> {
                if (!activates(s.node) || s.node.disabled || s.elementId == 0) return false
                val document = screen.document
                val id = s.elementId
                NNCore.post {
                    val element = document.element(id) ?: return@post
                    // TalkBack can click without ACTION_FOCUS. The handler may move focus itself.
                    document.pointerInput = false
                    document.click(element)
                }
                lastFocus = virtualViewId
                send(virtualViewId, AccessibilityEvent.TYPE_VIEW_CLICKED)
                return true
            }
        }
        return false
    }

    override fun findFocus(focus: Int): AccessibilityNodeInfo? {
        if (focus == AccessibilityNodeInfo.FOCUS_ACCESSIBILITY) return if (focused != NO_ID) createAccessibilityNodeInfo(focused) else null
        return if (inputFocus != NO_ID) createAccessibilityNodeInfo(inputFocus) else null
    }

    private var inputFocus = NO_ID

    /** A live region said something (dom/NNLiveRegions): an announcement event, as Chrome on Android sends for live
     *  regions (TalkBack speaks it; assertive and polite alike). */
    fun announce(text: String, @Suppress("UNUSED_PARAMETER") assertive: Boolean) {
        if (manager?.isEnabled != true) return
        @Suppress("DEPRECATION") val e = AccessibilityEvent.obtain(AccessibilityEvent.TYPE_ANNOUNCEMENT)
        e.packageName = host.context.packageName
        e.className = View::class.java.name // not the screen view's (minified) class
        e.setSource(host)
        e.text.add(text)
        host.parent?.requestSendAccessibilityEvent(host, e)
    }

    /** Input focus moved to an element (dom/NNFocus, main): its virtual node reports TYPE_VIEW_FOCUSED, which TalkBack
     *  follows (as it follows Chrome's focus); a field's own EditText reports its own. */
    fun inputFocused(elementId: Int) {
        val snap = snapshot ?: return
        for (i in 0 until snap.nodes.size()) {
            val s = snap.nodes.valueAt(i)
            if (s.elementId != elementId) continue
            if (s.real) return
            inputFocus = s.id
            send(s.id, AccessibilityEvent.TYPE_VIEW_FOCUSED)
            return
        }
    }

    /** Test hooks (testing/NNTestScript `axNodes`, `axAction`): the nodes as a service reads them, a text field's from its
     *  own EditText; an action on the first node whose name is `name` (and role `role`). */
    fun nodesForTests(): List<Map<String, Any?>> {
        val snap = snapshot ?: return emptyList()
        fun row(id: Int, name: String?, i: AccessibilityNodeInfo): Map<String, Any?> {
            val r = Rect().also { i.getBoundsInScreen(it) }
            return mapOf("id" to id, "name" to name, "class" to i.className?.toString(), "text" to i.text?.toString(), "desc" to i.contentDescription?.toString(),
                "hint" to (if (Build.VERSION.SDK_INT >= 26) i.hintText?.toString() else null),
                "state" to (if (Build.VERSION.SDK_INT >= 30) i.stateDescription?.toString() else null),
                "checkable" to i.isCheckable, "checked" to i.isChecked, "resId" to i.viewIdResourceName, "visible" to i.isVisibleToUser,
                "scrollable" to i.isScrollable, "actions" to i.actionList.map { it.id }, "bounds" to listOf(r.left, r.top, r.right, r.bottom),
                "invalid" to i.isContentInvalid, "range" to i.rangeInfo?.let { listOf(it.min.toDouble(), it.max.toDouble(), it.current.toDouble()) },
                "heading" to (if (Build.VERSION.SDK_INT >= 28) i.isHeading else null),
                "pane" to (if (Build.VERSION.SDK_INT >= 28) i.paneTitle?.toString() else null),
                "roleDesc" to i.extras?.getCharSequence("AccessibilityNodeInfo.roleDescription")?.toString(),
                "srf" to (if (Build.VERSION.SDK_INT >= 28) i.isScreenReaderFocusable else null),
                "collection" to i.collectionInfo?.let { listOf(it.rowCount, it.columnCount) },
                "item" to i.collectionItemInfo?.let { listOf(it.rowIndex, it.rowSpan, it.columnIndex, it.columnSpan, if (it.isHeading) 1 else 0) })
        }
        val out = arrayListOf(row(HOST_VIEW_ID, null, createAccessibilityNodeInfo(HOST_VIEW_ID)!!))
        for (k in 0 until snap.nodes.size()) {
            val s = snap.nodes.valueAt(k)
            val v = if (s.real) (s.box?.view as? NNBoxView)?.accessibilityView else null
            val info = (if (v != null) v.createAccessibilityNodeInfo() else createAccessibilityNodeInfo(s.id)) ?: continue
            out.add(row(s.id, s.node.name, info) + mapOf("toast" to s.toast))
        }
        return out
    }

    fun actionForTests(name: String, role: String?, action: Int): Boolean {
        val snap = snapshot ?: return false
        for (k in 0 until snap.nodes.size()) snap.nodes.valueAt(k).node.let { n ->
            if (n.name == name && (role == null || n.role == role)) return performAction(snap.nodes.keyAt(k), action, null)
        }
        return false
    }

    private var hovered = NO_ID

    /** Explore by touch (TalkBack): the node under a hovering finger gets the hover events, as ExploreByTouchHelper
     *  sends them, so the reader focuses it; elsewhere (a real view's place, an empty spot) the views take them. */
    fun hover(ev: android.view.MotionEvent): Boolean {
        if (manager?.isTouchExplorationEnabled != true) return false
        val snap = snapshot ?: return false
        val id = if (ev.actionMasked == android.view.MotionEvent.ACTION_HOVER_EXIT) NO_ID else nodeAt(snap, ev.rawX.toInt(), ev.rawY.toInt(), ev.x, ev.y)
        if (id != hovered) {
            val was = hovered
            hovered = id
            if (id != NO_ID) send(id, AccessibilityEvent.TYPE_VIEW_HOVER_ENTER)
            if (was != NO_ID) send(was, AccessibilityEvent.TYPE_VIEW_HOVER_EXIT)
        }
        return id != NO_ID
    }

    /** A node the reader stops on: an activatable one, or a leaf outside them. A leaf inside a link or button that holds
     *  other controls (an image, a text run in a card link with a button) is read with it, as Chrome folds it into the
     *  nearest activatable ancestor (not focusable): touching or double-tapping it acts on the link. */
    private fun stop(s: NNAXSnapNode, snap: NNAXSnapshot): Boolean {
        if (activates(s.node)) return true
        if (!s.node.leaf) return false
        var p = snap.nodes[s.parent]
        while (p != null) { if (activates(p.node)) return false; p = snap.nodes[p.parent] }
        return true
    }

    /** The first activatable node of a heading that holds one (h3 > button, a heading with a link): TalkBack's heading
     *  navigation lands there, as the heading itself is no stop here (it acts on nothing). The runtime's choice, not
     *  Chrome's tree: Chrome 157 marks only the container a heading (h2 > a: the heading node is clickable, it and its
     *  link read "heading link"; the link is no heading). */
    private fun headingStop(s: NNAXSnapNode, snap: NNAXSnapshot): Boolean {
        if (!activates(s.node)) return false
        var p = snap.nodes[s.parent]
        while (p != null && p.node.role != "heading") p = snap.nodes[p.parent]
        if (p == null) return false
        fun first(ids: IntArray): Int { for (c in ids) { val n = snap.nodes[c] ?: continue; if (activates(n.node)) return c; first(n.children).let { if (it != NO_ID) return it } }; return NO_ID }
        return first(p.children) == s.id
    }

    /** The node a reader stops on under a finger at screen point (`x`, `y`), (`hx`, `hy`) in the host view: what a tap
     *  there reaches (NNInput.hitTest: a fixed header over rows hits the header, not the row text under it), then the
     *  smallest stop holding the point among that box's text pieces, its element's ancestors (a link around an image)
     *  and descendants (a pointer-events: none child), as Chrome hit-tests its layout. Nothing hit (the fixed layer's
     *  empty places, a sheet's scrim): the smallest stop by bounds. A toast's stops come first while the toast layer
     *  is above the screens: the card is over the page there, as Chrome hit-tests sonner's fixed toaster first. */
    private fun nodeAt(snap: NNAXSnapshot, x: Int, y: Int, hx: Float, hy: Float): Int {
        val toastsOnTop = NNToastLayer.current?.parent !is NNScreenView
        if (toastsOnTop) smallestAt(snap, x, y) { it.toast }.let { if (it != NO_ID) return it }
        val hit = host.input?.hitTest(host, hx, hy)
        val owner = hit?.box?.owner
        val sheet = host.sheets.persistentAt(hx - host.sheets.left, hy - host.sheets.top)?.spec?.key?.takeIf { k -> hit == null && snap.sheets.any { snap.nodes[it]?.sheet == k } } // its grabber
        val direct = smallestAt(snap, x, y) { s -> !(toastsOnTop && s.toast) && (sheet == null || s.sheet == sheet) && (hit == null || s.box === hit.box || related(s.node.element ?: s.box?.owner, owner)) }
        // Preserve independent stops (e.g. a link inside the label). Only the box actually hit can
        // redirect focus, so an overlay or the gap between a label and its control stays independent.
        if (direct != NO_ID || hit == null) return direct
        return snap.labelTargets[hit.box] ?: NO_ID
    }

    private inline fun smallestAt(snap: NNAXSnapshot, x: Int, y: Int, take: (NNAXSnapNode) -> Boolean): Int {
        var best = NO_ID
        var area = Long.MAX_VALUE
        for (i in 0 until snap.nodes.size()) {
            val s = snap.nodes.valueAt(i)
            if (s.real || !take(s) || !stop(s, snap)) continue
            val r = bounds(s, snap)
            if (!r.contains(x, y) || r.width().toLong() * r.height() >= area || clippedAt(s, x, y)) continue
            area = r.width().toLong() * r.height()
            best = s.id
        }
        return best
    }

    /** `e` is `hit` or one of its ancestors or descendants. */
    private fun related(e: dev.nextnative.dom.NNElement?, hit: dev.nextnative.dom.NNElement?): Boolean {
        if (e == null || hit == null) return false
        var p: dev.nextnative.dom.NNElement? = hit
        while (p != null) { if (p === e) return true; p = p.parent }
        p = e.parent
        while (p != null) { if (p === hit) return true; p = p.parent }
        return false
    }

    /** An overflow box between the node and the page cuts the screen point off (its clip or scroll view; a text box,
     *  which clips its own text and inline-blocks as it draws): the node is not drawn there, so a finger there is not
     *  on it, as Chrome hit-tests what is painted (an overflow list's items hidden past its end, over the button below). */
    private fun clippedAt(s: NNAXSnapNode, x: Int, y: Int): Boolean {
        var v: View? = s.box?.view
        while (v != null && v !== host.page && v !== host) {
            if (v is dev.nextnative.render.NNClipView || v is android.widget.ScrollView || v is android.widget.HorizontalScrollView ||
                v is NNBoxView && v.clipsText) {
                if (!onScreen(v, 0f, 0f, v.width.toFloat(), v.height.toFloat()).contains(x, y)) return true
            }
            v = v.parent as? View
        }
        return false
    }

    /** Test hooks (testing/NNTestScript `axAt`): the node explore by touch focuses at screen point (`x`, `y`) px. */
    fun nodeAtForTests(x: Int, y: Int): Map<String, Any?>? {
        val snap = snapshot ?: return null
        val loc = IntArray(2)
        host.getLocationOnScreen(loc)
        val s = snap.nodes[nodeAt(snap, x, y, (x - loc[0]).toFloat(), (y - loc[1]).toFloat())] ?: return null
        val r = bounds(s, snap)
        return mapOf("name" to s.node.name, "role" to s.node.role, "bounds" to listOf(r.left, r.top, r.right, r.bottom), "toast" to s.toast,
            "toastLayer" to if (NNToastLayer.current?.parent is NNScreenView) "under-sheets" else "above")
    }

    private fun send(id: Int, type: Int, change: Int = 0) {
        if (manager?.isEnabled != true) return
        val e = AccessibilityEvent.obtain(type)
        if (change != 0) e.contentChangeTypes = change
        e.packageName = host.context.packageName
        e.setSource(host, id)
        snapshot?.nodes?.get(id)?.let { e.className = className(it.node.role); e.text.add(it.node.name) }
        host.parent?.requestSendAccessibilityEvent(host, e)
    }

    /** A node focused off screen (TalkBack's swipe to the next one): the page scrolls it into view. */
    private fun scrollIntoView(s: NNAXSnapNode) {
        val snap = snapshot ?: return
        var v: View? = s.box?.view ?: return
        var inner = false // in an overflow box (clipped by it, though on screen): the DOM's scrollIntoView (nearest)
        // reveals it in each box, then the page, as Chrome scrolls an accessibility-focused node into view
        while (v != null && v !== host.page) { v = v.parent as? View; if (v is NNBoxView && v.scrollHost != null) inner = true }
        if (inner || s.sheet != null) { // (in a sheet: its own scroll view, the part of it on screen)
            val document = screen.document
            val id = if (s.elementId != 0) s.elementId else s.box?.owner?.id ?: return
            NNCore.post { document.element(id)?.let { dev.nextnative.forms.NNFormsBridge.scrollIntoView(it, document, "nearest", smooth = false) } }
            return
        }
        val r = bounds(s, snap)
        if (r.isEmpty || visibleFully(r)) return
        if (v == null) return // in the fixed layer: always on screen
        val loc = IntArray(2)
        host.getLocationOnScreen(loc)
        val top = loc[1] + host.insetTop
        val bottom = loc[1] + host.height
        val dy = if (r.top < top) r.top - top else if (r.bottom > bottom) minOf(r.bottom - bottom, r.top - top) else 0
        if (dy != 0) host.page.scrollBy(0, dy)
    }

    /** The scroll view of a node's own overflow: auto box. */
    private fun scroller(s: NNAXSnapNode): View? = s.box?.takeIf { it.owner?.id == s.elementId && s.node.start < 0 }?.let { (it.view as? NNBoxView)?.scrollHost }

    private fun visibleFully(r: Rect): Boolean {
        val loc = IntArray(2)
        host.getLocationOnScreen(loc)
        return r.top >= loc[1] + host.insetTop && r.bottom <= loc[1] + host.height
    }

    private fun visible(r: Rect): Boolean {
        val loc = IntArray(2)
        host.getLocationOnScreen(loc)
        return !r.isEmpty && Rect.intersects(r, Rect(loc[0], loc[1], loc[0] + host.width, loc[1] + host.height))
    }

    /** Screen bounds: the text piece's lines, the box view's, or the children's union; in a persistent sheet only what
     *  its panel shows (at its lowest detent most of it is behind the tab bar or below the window). */
    private fun bounds(s: NNAXSnapNode, snap: NNAXSnapshot): Rect {
        val sheet = s.sheet?.let { host.sheets.persistent(it) ?: return Rect() } ?: return drawn(s, snap)
        if (s.node.isSheetPart) return if (s.node.role == "button") sheet.handleRect() else sheet.visiblePanel()
        return drawn(s, snap).also { if (!it.intersect(sheet.visiblePanel())) it.setEmpty() }
    }

    /** A rect of a view on the screen where it is drawn (px): through the boxes' CSS transforms (a Dialog centred by
     *  translate(-50%, -50%)), which getLocationOnScreen leaves out (NNScreen.toWindow). */
    private fun onScreen(v: View, l: Float, t: Float, r: Float, b: Float): Rect {
        val f = android.graphics.RectF(l, t, r, b)
        val m = android.graphics.Matrix()
        screen.toWindow(v, m)
        m.mapRect(f)
        val loc = IntArray(2); val at = IntArray(2) // the window's place on the screen
        host.getLocationOnScreen(loc); host.getLocationInWindow(at)
        f.offset((loc[0] - at[0]).toFloat(), (loc[1] - at[1]).toFloat())
        f.inset(0.01f, 0.01f) // (a float's noise is no pixel)
        return Rect().also { f.roundOut(it) }
    }

    private fun drawn(s: NNAXSnapNode, snap: NNAXSnapshot): Rect {
        val v = s.box?.view
        if (v != null && v.isAttachedToWindow) {
            val r = s.rects ?: return onScreen(v, 0f, 0f, v.width.toFloat(), v.height.toFloat())
            if (r.isEmpty()) return Rect()
            var l = Float.MAX_VALUE; var t = Float.MAX_VALUE; var rr = -Float.MAX_VALUE; var b = -Float.MAX_VALUE
            for (i in r.indices step 4) { l = minOf(l, r[i]); t = minOf(t, r[i + 1]); rr = maxOf(rr, r[i + 2]); b = maxOf(b, r[i + 3]) }
            return onScreen(v, l, t, rr, b)
        }
        val out = Rect()
        for (c in s.children) snap.nodes[c]?.let { out.union(bounds(it, snap)) }
        return out
    }

    companion object {
        private const val NO_ID = Int.MIN_VALUE
        /** The page's scrolling node (the snapshot's ids count up from 1). */
        const val PAGE_ID = Int.MAX_VALUE - 1

        /** The host's children: the fixed / top-layer roots before the first page root, the page node (PAGE_ID) holding
         *  every page root, then the fixed roots after it. With no page root (only an open modal dialog, or a page in one
         *  position: fixed shell) every root in order, with no page node (a11y-leftovers-android-fix). The persistent
         *  sheets come before the tab bar (`bar`, its root) that follows the page, page shell included, as VoiceOver reads
         *  iOS's; with no such bar after the page's node, else last. */
        fun hostChildren(roots: IntArray, fixedRoots: Set<Int>, sheets: IntArray = IntArray(0), bar: Int = 0): IntArray {
            val first = roots.indexOfFirst { it !in fixedRoots }
            val out = if (first < 0) roots.asList() else roots.take(first) + PAGE_ID + roots.drop(first).filter { it in fixedRoots }
            val page = out.indexOf(PAGE_ID)
            val at = out.indexOf(bar).takeIf { it > maxOf(page, 0) } ?: if (page < 0) out.size else page + 1
            return (out.take(at) + sheets.asList() + out.drop(at)).toIntArray()
        }

        private fun hostChildren(s: NNAXSnapshot): IntArray = hostChildren(s.roots, s.fixedRoots, s.sheets, s.bar)

        fun checkedChanged(before: NNAXNode, after: NNAXNode): Boolean =
            before.element === after.element && before.role == after.role &&
                before.checked != null && after.checked != null && before.checked != after.checked

        /** Interactive nodes a double tap clicks (a link, a button, a checkbox…). */
        fun activates(n: NNAXNode): Boolean = n.role in NNAccessibility.interactiveRoles

        /** Chrome 157's role descriptions on Android for the roles the class does not say (tabs, landmarks; measured
         *  on the emulator: none for a form, named or not; "footer" for a <footer>, Chromium's "content information"
         *  for a role=contentinfo element). */
        fun roleDescription(role: String, tag: String? = null): String? = when (role) {
            "tab", "link" -> role
            "main", "navigation", "region", "banner", "complementary", "search" -> role
            "contentinfo" -> if (tag == "footer") "footer" else "content information"
            else -> null
        }

        /** The framework widget class a role reads as (TalkBack says "button", "checkbox", "link"…). */
        fun className(role: String): String = when (role) {
            "button", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option" -> "android.widget.Button"
            "checkbox" -> "android.widget.CheckBox"
            "radio" -> "android.widget.RadioButton"
            "switch" -> "android.widget.Switch"
            "combobox", "ColorWell" -> "android.widget.Spinner" // ColorWell: Chromium's AXRoleToAndroidClassName
            "slider" -> "android.widget.SeekBar"
            "progressbar", "meter" -> "android.widget.ProgressBar"
            "textbox", "searchbox", "spinbutton" -> "android.widget.EditText"
            "StaticText", "heading", "link" -> "android.widget.TextView"
            "image" -> "android.widget.ImageView"
            "list", "listbox" -> "android.widget.ListView"
            "table", "grid", "treegrid" -> "android.widget.GridView"
            "tablist" -> "android.view.ViewGroup" // Chrome's (a TabWidget would make TalkBack drop the "1 of 3")
            "radiogroup" -> "android.widget.RadioGroup"
            else -> "android.view.View"
        }
    }
}

// Keyboard focus on the native DOM (SPEC §17.4): the document's focused element (a
// text field with the keyboard, or a button, link, checkbox… focused by Tab, `focus()` or a dialog), Chrome's sequential
// focus order (tabindex > 0 ascending, then tabindex 0 and the focusable elements in tree order; tabindex=-1 only
// programmatically; a modal dialog keeps Tab inside), Enter/Space activation as the web's, and `:focus`,
// `:focus-visible`, `:focus-within`. Taps do not focus: `:focus-visible` comes from the keyboard, and script focus is
// visible unless the last input was a touch (Chrome's rule). Focus moves TalkBack to the element (a TYPE_VIEW_FOCUSED
// of its virtual node: app/NNAccessibilityProvider). The twin of ios/Runtime/DOM/NNFocus.swift (lockstep). nn-core.

package dev.nextnative.dom

import dev.nextnative.forms.NNControl
import dev.nextnative.forms.NNForms
import dev.nextnative.forms.NNFormsBridge
import dev.nextnative.style.NNCounters
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp

object NNFocus {
    /** `tabindex` by HTML's rules for parsing integers (null: none, not an integer or out of the 32-bit range: Chrome's
     *  `tabIndex` of `tabindex="1e20"` is no attribute; `"5abc"` is 5). */
    fun tabIndex(el: NNElement): Int? = NNCounters.htmlInteger(el.props["tabIndex"])?.toInt()

    /** Focusable by default (HTML's focusable areas without tabindex). */
    private fun focusableByDefault(el: NNElement): Boolean = when (el.tag) {
        "a", "area" -> el.href != null
        "button", "select", "textarea" -> true
        "input" -> NNControl.inputType(el) != "hidden"
        "summary" -> el.parent?.tag == "details" && el.parent?.children?.firstOrNull { it.tag == "summary" } === el
        else -> el.props["contentEditable"]?.let { it.bool ?: (it.string != "false") } == true
    }

    /** `focus()` focuses it: focusable by default or any tabindex, not disabled, rendered. */
    fun isFocusable(el: NNElement, includingUnbuiltRows: Boolean = false): Boolean {
        if (el.isText || !(focusableByDefault(el) || tabIndex(el) != null)) return false
        if (el.tag in FORM_TAGS && NNForms.isDisabled(el)) return false
        return isRendered(el, includingUnbuiltRows)
    }

    /** Virtual rows retain their controls before they have styles. Resolve the candidate's actual
     *  visibility before taking focus. Include it here so its scroller does not become an extra stop. */
    fun isTabbable(el: NNElement): Boolean = isFocusable(el, includingUnbuiltRows = true) && (tabIndex(el) ?: 0) >= 0

    /** A recycled row keeps its last style. Refresh edits before they can hide a stop or suppress its scroller. */
    private fun refreshRecycledStyle(el: NNElement, document: NNDocument) {
        if (!el.styleDirty || el.style == null || el.box != null) return
        val row = el.closest { it.listParent?.virtual != null } ?: return
        document.resolveRowStyles(row, row.listParent ?: return, false)
    }

    private fun radioName(el: NNElement): String? {
        if (el.tag != "input" || NNControl.inputType(el) != "radio") return null
        return el.props["name"]?.string?.takeIf { it.isNotEmpty() }
    }

    private fun radioGroup(el: NNElement, name: String, document: NNDocument): String =
        "${NNForms.form(el, document)?.id ?: 0}/$name"

    /** A radio's group first enters at the next member in the direction of traversal.
     *  After that the last member focused is the group's stop, unless another is checked.
     *  Use the same rule for suppressing an implicit stop on the group's scroller. */
    private class TabStops(val document: NNDocument, val root: NNElement?, val excluding: Set<NNElement>) {
        private class Group {
            var checked: NNElement? = null
            var remembered: NNElement? = null
        }
        private var groups: Map<String, Group>? = null
        private var formIds: MutableMap<String, Int>? = null

        private fun groupKey(el: NNElement, name: String): String {
            val id = el.props["form"]?.string ?: return radioGroup(el, name, document)
            // An explicit form owner is looked up by walking the document. Share the result for this traversal.
            val ids = formIds ?: HashMap<String, Int>().also { formIds = it }
            val owner = ids.getOrPut(id) { NNForms.form(el, document)?.id ?: 0 }
            return "$owner/$name"
        }

        fun includes(el: NNElement): Boolean {
            if (!isTabbable(el)) return false
            val name = radioName(el) ?: return true
            val choices = groups ?: collect().also { groups = it }
            if (choices.isEmpty()) return true
            val group = choices[groupKey(el, name)] ?: return true
            val checked = group.checked
            // A hidden checked peer can displace an earlier stop before nextStop sees it.
            // Resolve its CSS only when it would actually displace a different member.
            if (checked != null && checked !== el && checked.box == null && (checked.style == null || checked.styleDirty)) {
                val row = checked.closest { it.listParent?.virtual != null }
                row?.listParent?.let { document.resolveRowStyles(row, it, false) }
                if (!isTabbable(checked)) group.checked = null
            }
            val chosen = group.checked ?: group.remembered
            return chosen == null || chosen === el
        }

        private fun collect(): Map<String, Group> {
            val root = this.root ?: scope(document) ?: document.root ?: return emptyMap()
            val choices = HashMap<String, Group>()
            fun visit(el: NNElement) {
                if (el.isText) return
                val name = radioName(el)
                if (name != null) {
                    val checked = el.control?.checked ?: el.props["checked"]?.bool ?: el.props["defaultChecked"]?.bool ?: false
                    if (checked) refreshRecycledStyle(el, document)
                    if (checked && el !in excluding && isTabbable(el)) {
                        choices.getOrPut(groupKey(el, name)) { Group() }.checked = el
                    }
                }
                for (child in el.children) visit(child)
            }
            visit(root)
            document.visitedRadios?.forEach { el, key ->
                val name = radioName(el)
                if (name != null && el.closest { it === root } != null && groupKey(el, name) == key) {
                    choices.getOrPut(key) { Group() }.remembered = el
                }
            }
            return choices
        }
    }

    /** Chrome's keyboard-focusable scrollers (Chrome 130+): an `overflow: auto | scroll` box without tabindex that has
     *  something to scroll and no keyboard-focusable element inside is a Tab stop (a chat list, a photo carousel), and the
     *  arrow and page keys then scroll it (NNFormsBridge.keyScroll). As Chrome 157 (a11y-android-presented-screens-skeptic
     *  §4): a `tabindex=-1` descendant does not count, an inner scroller that is a stop does (the outer one is none). */
    fun isScrollerStop(el: NNElement, document: NNDocument): Boolean =
        isScrollerStop(el, document, TabStops(document, null, emptySet()))

    private fun isScrollerStop(el: NNElement, document: NNDocument, stops: TabStops): Boolean {
        val s = el.style ?: return false
        val x = s[NNProp.overflowX].keyword; val y = s[NNProp.overflowY].keyword
        val sx = x == "auto" || x == "scroll"; val sy = y == "auto" || y == "scroll"
        if (!(sx || sy) || el.box == null || el.tag == "html" || el.tag == "body" || tabIndex(el) != null || !isRendered(el)) return false
        val g = NNFormsBridge.geometry(el, document)
        fun d(k: String) = (g[k] as? Double) ?: 0.0
        if (!(sx && d("scrollWidth") > d("clientWidth") + 0.5 || sy && d("scrollHeight") > d("clientHeight") + 0.5)) return false
        fun focusableIn(e: NNElement): Boolean = e.children.any { c ->
            refreshRecycledStyle(c, document)
            !c.isText && (stops.includes(c) || c.tag == "nn-web" || isScrollerStop(c, document, stops) || focusableIn(c))
        }
        return !focusableIn(el)
    }

    /** Rendered and not inert: no `display: none` / `hidden` / `inert` / `visibility: hidden` on it or an ancestor, not
     *  in a closed <details> (its summary excepted), no ancestor leaving with its `display` held. */
    fun isRendered(el: NNElement, includingUnbuiltRows: Boolean = false): Boolean {
        val v = el.style?.get(NNProp.visibility)?.keyword
        if (v == "hidden" || v == "collapse") return false
        var e: NNElement? = el
        while (e != null) {
            if (e.tag == "nn-overlay") return isOpenOverlay(e) // its parts are laid out in their own presentation
            if (e.style == null && !(includingUnbuiltRows && e.closest { it.listParent?.virtual != null } != null)) return false
            if (e.isHidden || (e.style?.display == "none" && !isRouteSheetSlot(e)) || e.props["inert"]?.let { it.bool != false } == true) return false
            if (e.displayHold != null) return false // leaving: inert while its `display` is held (NNDocument.inertScope)
            val p = e.parent
            if (p != null && isClosedDetails(p) && e.tag != "summary") return false
            e = p
        }
        return true
    }

    /** An overlay of the Base UI / Radix shims (NNOverlays) is open: its parts are shown, in the page or presented (a
     *  sheet's `nn-overlay` itself has `display: none` in the page). */
    fun isOpenOverlay(el: NNElement): Boolean = !el.overlaySuppressed && el.props["open"]?.bool == true

    /** Not walked for focus: text, hidden, `display: none` (an overlay: closed). */
    private fun skipped(el: NNElement): Boolean =
        el.isText || el.isHidden || if (el.tag == "nn-overlay") !isOpenOverlay(el) else el.style?.display == "none"

    /** An open modal Dialog, AlertDialog or Drawer of the Base UI / Radix shims (their `nn-overlay`). */
    fun isModalOverlay(el: NNElement): Boolean =
        el.tag == "nn-overlay" && isOpenOverlay(el) && el.props["kind"]?.string in MODAL_KINDS && el.props["modal"]?.bool != false

    /** What Tab moves within: the topmost modal <dialog>, else the last open modal of the shims or `aria-modal` dialog
     *  that holds the keyboard focus in tree order, else the page. (An `aria-modal` dialog is modal only while focus is
     *  in it, as WebKit's AXObjectCache::updateCurrentModalNode and Chrome with renderer accessibility on (a screen
     *  reader's: ignoredReason activeAriaModalDialog once focus is inside): a dialog an app opens without moving focus
     *  leaves the page readable, as in both browsers; juno-a11y-audit. Chrome keeps the page pruned after focus leaves
     *  to body; WebKit, as here, brings it back.) */
    fun scope(document: NNDocument): NNElement? {
        document.topLayer.entries.lastOrNull { it.kind == NNTopLayer.MODAL && !it.closed }?.let { return it.element }
        var found: NNElement? = null
        fun walk(el: NNElement) {
            if (skipped(el) && !isRouteSheetSlot(el)) return
            val role = el.props["role"]?.string ?: if (el.tag == "dialog") "dialog" else ""
            if (isModalOverlay(el) || (role == "dialog" || role == "alertdialog") && NNAccessibility.isTrue(el.props["aria-modal"])
                && document.focusedElement?.closest { it === el } != null) found = el // the last in tree order
            for (c in el.children) walk(c)
        }
        document.root?.let(::walk)
        return found
    }

    /** A parallel slot's boundary hidden in the page while a route sheet shows its content (NNSheets): a Dialog at its
     *  top is the sheet's card and is modal there (iOS NNFocus.isRouteSheetSlot). */
    fun isRouteSheetSlot(el: NNElement): Boolean =
        el.tag == "nn-segment" && (el.props["slot"]?.string ?: "children") != "children" && el.style?.display == "none"

    /** The open modal dialog, once per flush: the page behind it is out of the accessibility tree (as WebKit prunes it
     *  for a focused `aria-modal` dialog) and out of Tab's reach. */
    fun modal(document: NNDocument): NNElement? {
        if (document.modalCache.first != document.flushes) document.modalCache = Pair(document.flushes, scope(document))
        return document.modalCache.second
    }

    /** The sequential focus order of the scope (HTML §6.6.3, as Chrome orders it): tabindex > 0 ascending (ties in
     *  tree order), then tabindex 0 and the focusable elements in tree order. A fresh unchecked group can be
     *  entered from either direction. On focus it becomes a single stop. */
    fun order(document: NNDocument, scope: NNElement? = null, excluding: Set<NNElement> = emptySet()): List<NNElement> {
        val positive = ArrayList<Pair<Int, NNElement>>()
        val normal = ArrayList<NNElement>()
        val root = scope ?: scope(document) ?: document.root
        val stops = TabStops(document, root, excluding)
        fun add(el: NNElement) {
            if (el in excluding) return
            val t = tabIndex(el) ?: 0
            if (t > 0) positive.add(Pair(t, el)) else normal.add(el)
        }
        fun walk(el: NNElement) {
            refreshRecycledStyle(el, document)
            if (skipped(el) || el.props["inert"]?.let { it.bool != false } == true) {
                normal.addAll(railItems(el, document)) // the navigation rail's items at its markup's place
                return
            }
            if (el.tag == "nn-web" && el.web?.let { it.takesTab && (!el.isAbsentWebIsland || it.overlayDrawn) } == true) {
                normal.add(el) // a web island: its page's own order at its place (move); with nothing in flow, while its portals show
            } else if (stops.includes(el) || isScrollerStop(el, document, stops)) {
                add(el)
            }
            val p = el.parent
            if (p != null && isClosedDetails(p) && el.tag != "summary") return
            if (isClosedDetails(el)) { el.children.firstOrNull { it.tag == "summary" }?.let(::walk); return }
            for (c in el.children) walk(c)
        }
        root?.let(::walk)
        return positive.withIndex().sortedWith(compareBy({ it.value.first }, { it.index })).map { it.value.second } + normal
    }

    /** The navigation rail's items (dom/NNTabRail, app/NNRailView) when `el` is the tab bar markup the rail stands in
     *  for (hidden): Tab stops at the markup's place, as Chrome's links of that bar and iOS's system tab bar items
     *  (ios NNFocus.systemTabItems); the rail draws the focus on its item, Enter clicks it as a tap does. */
    fun railItems(el: NNElement, document: NNDocument): List<NNElement> {
        if (!el.isHidden || el !== document.rail.bar) return emptyList()
        val out = ArrayList<NNElement>()
        fun walk(e: NNElement) {
            for (c in e.children) if (!c.isText) { if (c.props["data-nn-tab"] != null || c.props["data-nn-tab-action"] != null) out.add(c) else walk(c) }
        }
        walk(el)
        return out
    }

    private fun isRailItem(el: NNElement, document: NNDocument): Boolean {
        if (el.props["data-nn-tab"] == null && el.props["data-nn-tab-action"] == null) return false
        val bar = document.rail.bar ?: return false
        return el.closest { it === bar } != null && el in railItems(bar, document)
    }

    // MARK: moving focus

    /** A hidden candidate can change the stop for its radio group or scroller. Resolve a run of
     *  candidates before rebuilding the order so a long run of hidden buttons costs one walk. */
    private fun nextStop(current: NNElement?, forward: Boolean, document: NNDocument): NNElement? {
        val rejected = HashSet<NNElement>()
        while (true) {
            val list = order(document, excluding = rejected)
            if (list.isEmpty()) return null
            val i = if (current == null) -1 else list.indexOfFirst { it === current }
            val after = if (i < 0 && current != null) list.indexOfFirst { follows(it, current) } else -1
            val start = when {
                i >= 0 -> (i + (if (forward) 1 else list.size - 1)) % list.size
                after >= 0 -> if (forward) after else (after + list.size - 1) % list.size
                else -> if (forward) 0 else list.size - 1
            }
            val count = rejected.size
            for (offset in list.indices) {
                val el = list[(start + (if (forward) offset else list.size - offset)) % list.size]
                if (el.style != null) break
                val row = el.closest { it.listParent?.virtual != null } ?: break
                document.resolveRowStyles(row, row.listParent ?: break, false)
                if (isFocusable(el)) break
                rejected.add(el)
            }
            if (rejected.size == count) return list[start]
        }
    }

    /** Resolve lazy server rows between the current control and the next known stop.
     *  Within an ordinary run, neither unrelated lists nor positive indices can intervene. */
    private fun searches(current: NNElement?, forward: Boolean, modal: NNElement?, document: NNDocument): List<NNVirtualList.TabSearch> {
        val stops = order(document, scope = modal)
        val index = stops.indexOfFirst { it === current }
        // An implicit scroller can disappear when a positive-only list reveals its first
        // stop. A neighboring list must still be searched up to a stable ordinary stop.
        val step = if (forward) 1 else -1
        var adjacent: NNElement? = null
        if (index >= 0) {
            var j = index + step
            while (j in stops.indices) {
                val el = stops[j]
                if (isTabbable(el) || document.virtualLists.none { it.hasServerRows && it.container.closest { p -> p === el } != null }) {
                    adjacent = el
                    break
                }
                j += step
            }
        }
        val priority = current?.let(::tabIndex) ?: 0
        val boundary = priority > 0 || adjacent == null || (tabIndex(adjacent) ?: 0) > 0
        // The last neighbor may be a tentative scroller. A newly discovered ordinary
        // stop there precedes wrap, so that list need not search all positive indices.
        val tentative = priority == 0 && adjacent == null && index >= 0 && index + step in stops.indices
        val work = ArrayList<NNVirtualList.TabSearch>()
        for (list in document.virtualLists) {
            val container = list.container
            if (!list.hasServerRows || !isRendered(container) || (modal != null && container.closest { it === modal } == null)) continue
            val row = current?.closest { it.listParent?.virtual === list }
            if (!boundary && current != null && adjacent != null) {
                if (row != null) {
                    if (adjacent.closest { it === row } != null) continue
                } else {
                    if (current !== container && follows(container, current) != forward) continue
                    if (adjacent.closest { it === container } == null && container.closest { it === adjacent } == null
                        && follows(adjacent, container) != forward) continue
                }
            }
            val after = current?.let { follows(container, it) } ?: forward
            val ordinaryFirst = tentative && row == null && after == forward
            work.add(list.TabSearch(row?.let { list.indexOf(it) }, forward, if (boundary && !ordinaryFirst) priority else null, after))
        }
        return work
    }

    /** Searching a sparse server list can span several turns. A route change, opened dialog
     *  or focus change invalidates the search. Repeated Tab keys retain their own directions. */
    internal class PendingTab(document: NNDocument, private val current: NNElement?, private val modal: NNElement?,
                              private val forward: Boolean, private val fromIsland: Boolean,
                              private val work: List<NNVirtualList.TabSearch>) {
        private val root = document.root
        private val focused = document.focusedElement
        private var index = 0
        val repeats = ArrayDeque<Boolean>()

        fun valid(document: NNDocument) = !document.pointerInput && document.root === root && document.focusedElement === focused &&
            current === startingPoint(document) && scope(document) === modal && work.all { it.attached() }

        fun advance(document: NNDocument): Boolean {
            val deadline = System.nanoTime() + NNDocument.FILL_BUDGET_NS / 2
            while (index < work.size) {
                if (work[index].advance(deadline)) index++
                if (index < work.size && System.nanoTime() >= deadline) {
                    document.schedule(Runnable {
                        if (document.pendingTab === this) {
                            if (valid(document)) advance(document) else document.pendingTab = null
                        }
                    })
                    return true
                }
            }
            document.pendingTab = null
            for (search in work) search.prepare()
            val moved = finishMove(current, forward, document, fromIsland)
            while (repeats.isNotEmpty() && document.root === root) move(document, repeats.removeFirst())
            return moved
        }
    }

    private fun startingPoint(document: NNDocument) = document.focusedElement
        ?: document.focusStart?.takeIf { s -> generateSequence(s) { it.parent }.last() === document.root }

    /** Tab / Shift-Tab: the next (previous) element of the order after the focused one, wrapping around (an app has no
     *  browser UI to move to); with nothing focused, after (before) the starting point: the element pressed or focused
     *  last (Chrome: a tap on text, then Tab, goes to the next focusable element after it). False when nothing in the
     *  scope can take focus. `fromIsland`: Tab went on past a web island's page (leftIsland), part of the same key's pass. */
    fun move(document: NNDocument, forward: Boolean, fromIsland: Boolean = false): Boolean {
        document.pendingTab?.let {
            if (it.valid(document)) { it.repeats.addLast(forward); return true }
            document.pendingTab = null
        }
        document.pointerInput = false
        if (!fromIsland) document.tabPassIsland = null
        val inIsland = dev.nextnative.web.NNWebIslands.focusedIn(document)
        val modal = if (inIsland != null) scope(document) else null // (an island behind an open modal: Tab stays in the modal, below)
        if (inIsland != null && (modal == null || generateSequence(inIsland.island.element) { it.parent }.any { it === modal })) { // focus is in a web island's page: its next stop or out
            mainHandler.post { inIsland.focusTab(forward) }
            return true
        }

        val current = startingPoint(document)
        if (document.virtualLists.any { it.hasServerRows }) {
            val scope = scope(document)
            val work = searches(current, forward, scope, document)
            if (work.isNotEmpty()) {
                val tab = PendingTab(document, current, scope, forward, fromIsland, work)
                document.pendingTab = tab
                return tab.advance(document)
            }
        }
        return finishMove(current, forward, document, fromIsland)
    }

    private fun finishMove(current: NNElement?, forward: Boolean, document: NNDocument, fromIsland: Boolean): Boolean {
        val next = nextStop(current, forward, document) ?: return false
        val island = next.web
        if (next.tag == "nn-web" && island != null) { // into the island's page
            // back at the island this Tab entered first: no stop in the scope takes focus (pages without a tabbable
            // element), and Tab ends as Chrome's does (else tabOut -> leftIsland -> move would go round forever)
            if (fromIsland && next === document.tabPassIsland) return false
            if (document.tabPassIsland == null) document.tabPassIsland = next
            val f = document.focusedElement
            if (f != null) { val c = NNForms.control(f, document); if (c != null && c.isText) c.blur() else set(null, false, document) }
            document.focusStart = next
            mainHandler.post { island.view?.focusEnter(forward) ?: dev.nextnative.app.NNCore.post { leftIsland(next, forward, document) } }
            return true
        }
        return focus(next, document, visible = true)
    }

    private val mainHandler by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }

    /** The island's page took focus (a tap in it, Tab into it): native focus leaves, Tab goes on from the island. nn-core. */
    fun islandFocused(el: NNElement, document: NNDocument) {
        val f = document.focusedElement
        if (f != null && NNForms.control(f, document)?.isText != true) set(null, false, document)
        document.focusStart = el
    }

    /** Tab went past the island page's last (first) stop: the next (previous) native stop after (before) the island. */
    fun leftIsland(el: NNElement, forward: Boolean, document: NNDocument) {
        document.focusStart = el
        if (document.focusedElement == null) move(document, forward, fromIsland = true)
    }

    /** Focuses `el`: a text field takes the keyboard (its EditText's focus path sets the states); anything else gets
     *  `:focus` (and `:focus-visible` when `visible`, by default as Chrome decides for script focus). */
    fun focus(el: NNElement, document: NNDocument, visible: Boolean? = null, scroll: Boolean = true): Boolean {
        val virtual = document.virtualLists.isNotEmpty() && el.closest { it.listParent?.virtual != null } != null
        if (virtual && el.box == null) document.buildRowAround(el, measurePrefix = false)
        if (!isFocusable(el) && !isScrollerStop(el, document) && !isRailItem(el, document)) return false
        val c = NNForms.control(el, document)
        if (c != null && c.isText) { // (false: a blur handler of the field that had the focus moved it elsewhere)
            val focused = c.focus()
            // The old field's blur handler can redirect focus. Reveal only the winning target.
            if (focused && document.focusedElement === el) {
                if (scroll && virtual) NNFormsBridge.scrollIntoView(el, document, "nearest", false, rowPrepared = true)
                document.onFocus?.invoke(el)
            }
            return focused
        }
        val show = visible ?: (!document.pointerInput || document.focusVisible)
        val old = document.focusedElement
        if (old !== el && old != null) NNForms.control(old, document)?.let { if (it.isText) it.blur() } // the field's own blur clears its states
        set(el, show, document)
        if (scroll && document.focusedElement === el) NNFormsBridge.scrollIntoView(el, document, "nearest", false, rowPrepared = virtual)
        document.onFocus?.invoke(el)
        return true
    }

    /** `blur()`, a tap elsewhere: the focused element (a text field: its EditText loses focus) loses focus. */
    fun blur(document: NNDocument, el: NNElement? = null) {
        val cur = document.focusedElement ?: return
        if (el != null && el !== cur) return
        val c = NNForms.control(cur, document)
        if (c != null && c.isText) { c.blur(); return }
        set(null, false, document)
    }

    /** A text field's own focus change (NNForms.focusChanged): it becomes the focused element, an element focused
     *  before it loses focus first. */
    fun fieldFocusChanged(el: NNElement, focused: Boolean, document: NNDocument) {
        if (focused) {
            val old = document.focusedElement
            if (old != null && old !== el && NNForms.control(old, document)?.isText != true) set(null, false, document)
            document.focusedElement = el
            document.focusStart = el
            document.focusVisible = true
        } else if (document.focusedElement === el) {
            document.focusedElement = null
            document.focusVisible = false
        }
    }

    /** The states and events of a non-field focus change: blur/focusout on the old element, focus/focusin on the new. */
    private fun set(el: NNElement?, visible: Boolean, document: NNDocument) {
        val old = document.focusedElement
        if (old === el) {
            if (el != null && document.focusVisible != visible) { document.focusVisible = visible; document.setState(NNElementState.focusVisible, visible, el) }
            return
        }
        if (old != null) { states(old, false, false, document); document.dispatch("blur", old) }
        document.focusedElement = el
        document.focusVisible = el != null && visible
        if (el != null) {
            document.focusStart = el
            radioName(el)?.let { name ->
                val key = radioGroup(el, name, document)
                val visited = document.visitedRadios
                    ?: java.util.WeakHashMap<NNElement, String>().also { document.visitedRadios = it }
                visited.values.remove(key)
                visited[el] = key
            }
            dev.nextnative.web.NNWebIslands.nativeClick() // one page: an island page's focused element blurs
            states(el, true, visible, document); document.dispatch("focus", el)
        }
    }

    private fun states(el: NNElement, on: Boolean, visible: Boolean, document: NNDocument) {
        document.setState(NNElementState.focus, on, el)
        document.setState(NNElementState.focusVisible, on && visible, el)
        var a = el.parent
        while (a != null) { document.setState(NNElementState.focusWithin, on, a); a = a.parent }
    }

    /** Whether `a` comes after `b` in tree order. */
    private fun follows(a: NNElement, b: NNElement): Boolean {
        fun path(e: NNElement): List<NNElement> = generateSequence(e) { it.parent }.toList().asReversed()
        val pa = path(a); val pb = path(b)
        var i = 0
        while (i < pa.size && i < pb.size && pa[i] === pb[i]) i++
        if (i == pb.size) return i < pa.size // a is inside b
        if (i == pa.size) return false // b is inside a
        val parent = pa[i].parent ?: return false
        return parent.children.indexOfFirst { it === pa[i] } > parent.children.indexOfFirst { it === pb[i] }
    }

    // MARK: keys

    /** A hardware key while a non-field element has focus (MainActivity.dispatchKeyEvent): keyDown at it (cancelable),
     *  then the web's default action: Enter clicks a link, a button or a summary; Space clicks a button, a checkbox, a
     *  radio or a summary (Chrome on keyup; here on the press); the arrow, Home, End and page keys move a radio group's
     *  check or step a range (`arrowDefault`), and reach the page's own widgets (tabs, menus, sliders with a roving
     *  focus) as keyDown. True when the key was used. */
    fun key(key: String, shift: Boolean, document: NNDocument): Boolean {
        document.pointerInput = false
        val el = document.focusedElement ?: return false
        if (NNForms.control(el, document)?.isText == true) return false
        val r = document.dispatch("keyDown", el, mapOf("key" to key, "code" to if (key == " ") "Space" else key, "shiftKey" to shift))
        if (r and NNDocument.PREVENT_DEFAULT != 0) return true
        val type = if (el.tag == "input") NNControl.inputType(el) else ""
        val button = el.tag == "button" || type in BUTTON_TYPES
        val activates = when (key) {
            "Enter" -> (el.tag == "a" && el.href != null) || button || el.tag == "summary"
            " " -> button || el.tag == "summary" || type == "checkbox" || type == "radio"
            else -> false
        }
        // unused: the scroll container around it scrolls (Chrome, when keydown is not prevented; Space on a link, a
        // tabindex box: a page)
        if (!activates && key == " ") return NNFormsBridge.keyScroll(if (shift) "PageUp" else "PageDown", el, document) || r and NNDocument.HANDLED != 0
        if (!activates && key != "Enter") return arrowDefault(el, key, document) || NNFormsBridge.keyScroll(key, el, document) || r and NNDocument.HANDLED != 0
        if (!activates) return r and NNDocument.HANDLED != 0
        document.click(el)
        return true
    }

    /** A key with nothing focused (NNNavigator.key; Chrome: the key goes to <body>): keyDown there (cancelable), then
     *  Space and the arrow, Home, End and page keys scroll the scroll container around the starting point (the element
     *  tapped or focused last), else the page, by the focused element's steps (NNFormsBridge.keyScroll). */
    fun pageKey(key: String, shift: Boolean, document: NNDocument): Boolean {
        document.pointerInput = false
        val root = document.root ?: return false
        val body = root.children.firstOrNull { it.tag == "body" } ?: root
        val r = document.dispatch("keyDown", body, mapOf("key" to key, "code" to if (key == " ") "Space" else key, "shiftKey" to shift))
        if (r and NNDocument.PREVENT_DEFAULT != 0) return true
        val from = document.focusStart?.takeIf { s -> generateSequence(s) { it.parent }.last() === root } ?: body
        return NNFormsBridge.keyScroll(if (key == " ") (if (shift) "PageUp" else "PageDown") else key, from, document) || r and NNDocument.HANDLED != 0
    }

    /** Keys besides Enter and Space that the focused element takes (NNNavigator.key): Android key code → the web's name. */
    val STEP_KEYS = mapOf(android.view.KeyEvent.KEYCODE_DPAD_UP to "ArrowUp", android.view.KeyEvent.KEYCODE_DPAD_DOWN to "ArrowDown",
        android.view.KeyEvent.KEYCODE_DPAD_LEFT to "ArrowLeft", android.view.KeyEvent.KEYCODE_DPAD_RIGHT to "ArrowRight",
        android.view.KeyEvent.KEYCODE_MOVE_HOME to "Home", android.view.KeyEvent.KEYCODE_MOVE_END to "End",
        android.view.KeyEvent.KEYCODE_PAGE_UP to "PageUp", android.view.KeyEvent.KEYCODE_PAGE_DOWN to "PageDown")

    /** The arrow, Home, End and page keys' default actions (Chrome): a select picks the next / previous option
     *  (NNControl.selectKey); a radio checks the next / previous enabled radio of its group, wrapping (focused, then
     *  clicked: `click`, `input`, `change`); a range steps (NNControl.stepKey). */
    private fun arrowDefault(el: NNElement, key: String, document: NNDocument): Boolean {
        if (el.tag == "select") return NNForms.control(el, document)?.selectKey(key) ?: false
        if (el.tag != "input") return false
        return when (NNControl.inputType(el)) {
            "range" -> NNForms.control(el, document)?.stepKey(key) ?: false
            "radio" -> {
                val forward = key == "ArrowDown" || key == "ArrowRight"
                val name = el.props["name"]?.string
                if (!(forward || key == "ArrowUp" || key == "ArrowLeft") || name.isNullOrEmpty()) return false
                val root = scope(document) ?: document.root ?: return false
                val form = NNForms.form(el, document)
                val group = ArrayList<NNElement>()
                fun walk(e: NNElement) {
                    if (skipped(e) || e.props["inert"]?.let { it.bool != false } == true) return
                    if (e === el || (e.tag == "input" && NNControl.inputType(e) == "radio" && e.props["name"]?.string == name &&
                            NNForms.form(e, document) === form && !NNForms.isDisabled(e))) group.add(e)
                    e.children.forEach(::walk)
                }
                walk(root)
                val i = group.indexOfFirst { it === el }
                if (group.size < 2 || i < 0) return false
                val next = group[(i + if (forward) 1 else group.size - 1) % group.size]
                focus(next, document)
                document.click(next)
                true
            }
            else -> false
        }
    }

    /** An assistive technology's increment / decrement (TalkBack's scroll actions, VoiceOver's swipe up / down) on a
     *  slider or spin button: a native range steps; an ARIA one gets an arrow key's keydown and keyup, as Chrome and
     *  WebKit send them (Right / Left; Up / Down for a vertical slider or a spin button). nn-core. */
    fun step(el: NNElement, up: Boolean, document: NNDocument): Boolean {
        if (el.tag == "input") return NNForms.control(el, document)?.stepKey(if (up) "ArrowUp" else "ArrowDown") ?: false
        val vertical = el.props["aria-orientation"]?.string == "vertical" || NNAccessibility.role(el) == "spinbutton"
        val key = if (vertical) (if (up) "ArrowUp" else "ArrowDown") else if (up) "ArrowRight" else "ArrowLeft"
        document.dispatch("keyDown", el, mapOf("key" to key, "code" to key))
        document.dispatch("keyUp", el, mapOf("key" to key, "code" to key))
        return true
    }

    // MARK: tests

    /** An element as the automation `focus` method names it: its test id or id, else its tag and text. */
    fun label(el: NNElement): String {
        (el.props["data-testid"]?.string ?: el.props["id"]?.string)?.let { return "#$it" }
        val text = NNAccessibility.collapse(el.textContent)
        return el.tag + if (text.isEmpty()) "" else " \"" + text.take(30) + "\""
    }

    /** The focused element, its states and the Tab order (automation `focus`; Swift prints the same). */
    fun describe(document: NNDocument): Map<String, Any?> {
        val out = linkedMapOf<String, Any?>("order" to order(document).map(::label), "assistive" to document.accessibilityOn(),
            "live" to document.liveRegions.map { (el, text) -> label(el) + ": " + text }.sorted())
        val el = document.focusedElement ?: return out
        out["active"] = label(el)
        out["focus"] = el.state.contains(NNElementState.focus)
        out["focusVisible"] = el.state.contains(NNElementState.focusVisible)
        out["within"] = generateSequence(el.parent) { it.parent }.count { it.state.contains(NNElementState.focusWithin) }.toDouble()
        return out
    }

    // MARK: dialogs

    /** A dialog opened (showModal, a Base UI / Radix Dialog / AlertDialog / Drawer): focus moves into it after the flush
     *  that lays it out. TalkBack can activate a different trigger without moving DOM focus. Only a click on
     *  this overlay's trigger takes precedence over existing focus. Consume it once, even on keyboard dismissal. */
    fun dialogOpened(dialog: NNElement, document: NNDocument, popupFirst: Boolean = false, trigger: NNElement? = null): NNElement? {
        document.pendingDialog = PendingDialog(dialog, popupFirst, 0)
        val clicked = document.lastClicked
        document.lastClicked = null
        val id = dialog.props["for"]?.string
        if (dialog.tag == "nn-overlay" && id != null) {
            clicked?.closest { it.props["\$nnTrigger"]?.string == id && isFocusable(it) }?.let { return it }
        }
        val f = document.focusedElement
        if (f != null && f.closest { it === dialog } == null) return f
        return trigger ?: clicked?.closest { isFocusable(it) }
    }

    /** End of a flush (NNDocument.flushTree): a dialog that opened takes focus — the popup itself when opened by a touch
     *  and focusable (Base UI's rule), else an `autofocus` element, else its first focusable one; none: the focus
     *  outside is dropped (and TalkBack moves to the dialog). */
    fun flushed(document: NNDocument) {
        val pending = document.pendingDialog ?: return
        document.pendingDialog = null
        val dialog = popupPart(pending.element)
        if (!isRendered(dialog)) { // not laid out yet (a sheet's content): a later flush
            if (pending.tries < 4) document.pendingDialog = PendingDialog(pending.element, pending.popup, pending.tries + 1)
            return
        }
        val initial = if (pending.popup) dialog.props["\$nnInitialFocus"]?.string else null
        val target = if (pending.popup && initial == null && document.pointerInput && isFocusable(dialog)) dialog else dialogTarget(dialog)
        // an overlay's (the shims' Dialog / Drawer): no scroll, as their focus managers focus with preventScroll (iOS
        // NNFocus.flushed); showModal's scrolls, as Chrome's
        if (target != null && focus(target, document, scroll = !pending.popup)) {
            // Base UI leaves the caret at the end. UI SDK selects the existing text.
            if (initial != null && target === document.focusedElement && target.tag == "input" && !NNAccessibility.isTrue(target.props["aria-expanded"]))
                NNForms.control(target, document)?.takeIf { it.isText && it.value.isNotEmpty() }?.let {
                    val end = it.value.length
                    it.setSelection(if (initial == "select") 0 else end, end)
                }
            return
        }
        val f = document.focusedElement
        if (f != null && f.closest { it === dialog } == null) blur(document)
        document.onFocus?.invoke(dialog)
    }

    /** A dialog closed: focus goes back to `previous` (when it can still take it), else leaves the dialog. */
    fun dialogClosed(dialog: NNElement, previous: NNElement?, document: NNDocument) {
        if (document.pendingDialog?.element === dialog) document.pendingDialog = null
        if (previous != null && document.element(previous.id) === previous && focus(previous, document, scroll = false)) {
            if (document.accessibilityOn() && document.focusedElement === previous) document.dialogReturnId = previous.id
            return
        }
        val f = document.focusedElement
        if (f != null && f.closest { it === dialog } != null) blur(document)
    }

    /** A Dialog, AlertDialog or Drawer of the Base UI / Radix shims opened or closed (its `nn-overlay`'s `open`): focus
     *  moves into its popup — the popup itself when a touch opened it, as Base UI on touch input — and back to where it
     *  was (or the trigger) on close, as their focus managers do. */
    fun overlayOpenChanged(overlay: NNElement, document: NNDocument) {
        if (overlay.props["kind"]?.string !in MODAL_KINDS) return
        if (isOpenOverlay(overlay)) document.focusReturns[overlay] = dialogOpened(overlay, document, popupFirst = true)
        else dialogClosed(overlay, document.focusReturns.remove(overlay), document)
    }

    /** The popup part of a shim's overlay (the dialog), else the element. */
    private fun popupPart(el: NNElement): NNElement {
        if (el.tag != "nn-overlay") return el
        val stack = ArrayList(el.children.asReversed())
        while (stack.isNotEmpty()) {
            val cur = stack.removeAt(stack.size - 1)
            if (cur.props["\$nnPart"]?.string == "popup") return cur
            for (i in cur.children.indices.reversed()) if (!cur.children[i].isText) stack.add(cur.children[i])
        }
        return el
    }

    class PendingDialog(val element: NNElement, val popup: Boolean, val tries: Int)

    /** The dialog focusing steps (HTML §6.6.4, as Chrome): an `autofocus` element inside, else the first focusable one
     *  in tree order (tabindex=-1 included), else the dialog itself when it is focusable; null leaves focus alone. */
    fun dialogTarget(dialog: NNElement): NNElement? {
        var first: NNElement? = null
        val stack = ArrayList(dialog.children.asReversed())
        while (stack.isNotEmpty()) {
            val cur = stack.removeAt(stack.size - 1)
            if (cur.isText) continue
            if (isFocusable(cur)) {
                if (cur.props["autoFocus"]?.bool == true || cur.props["autofocus"] != null) return cur
                if (first == null) first = cur
            }
            for (i in cur.children.indices.reversed()) stack.add(cur.children[i])
        }
        return first ?: if (isFocusable(dialog)) dialog else null
    }

    private val FORM_TAGS = setOf("button", "input", "select", "textarea")
    private val MODAL_KINDS = setOf("dialog", "alert-dialog", "drawer")
    private val BUTTON_TYPES = setOf("button", "submit", "reset", "image")
}

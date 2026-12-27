// The top layer (dialog, popover): the twin of ios/Runtime/DOM/NNTopLayer.swift (its header says what and why). A
// modal dialog and a showing popover are laid out against the viewport in the positioning's top root (above the fixed
// layer and the sheets: main's `topFixed`), in the order they were shown, each above its `::backdrop` box. While a
// modal dialog is open, clicks outside it are dropped (inert) and the accessibility tree has only the top layer, the
// page does not scroll (NNScreen: `modal` locks the page's ScrollView), and its backdrop covers the whole screen
// (`bleed`: under the status and navigation bars), the dialog staying in the viewport.
// Android's back is a close request (NNNavigator.back, before the page pops), as in Chrome on Android.

package dev.nextnative.dom

import dev.nextnative.forms.NNForms
import dev.nextnative.layout.NNYoga
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNContainers
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNRuleSet
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleValue

class NNTopLayer(private val document: NNDocument) {
    /** `modal`, or a popover's state (`auto`, `manual`, `hint`). */
    class Entry(val element: NNElement, val kind: String, val backdrop: NNElement, val invoker: NNElement?, val previousFocus: NNElement?) {
        val isPopover get() = kind != MODAL
        /** Closed or hidden (no longer `:modal` / `:popover-open`, the page no longer locked) but still in the layer: its
         *  `overlay` transitions (`transition: overlay .2s allow-discrete`, CSS Position 4 §3.2: the element and its
         *  ::backdrop stay in the top layer for the transition's time, so their exit shows there). `until`
         *  (System.nanoTime): when it leaves; -1 until its style after the close is resolved (`adjust`), which says
         *  whether `overlay` transitions at all. iOS: NNTopLayer.Entry.closed. */
        var closed = false
        var until = -1L
    }

    val entries = ArrayList<Entry>()
    /** Read on main (back): a close request would be taken. */
    @Volatile var closeable = false
        private set
    /** Read on main: a modal dialog is open (the page's scroll lock). */
    @Volatile var modal = false
        private set
    /** Called (nn-core) when `closeable` or `modal` changed: main registers its back callback (NNNavigator.updateBack)
     *  and locks the page. */
    var onCloseableChanged: (() -> Unit)? = null
    /** How far the screen reaches past the viewport (CSS px: top, right, bottom, left; the system bars, zero with
     *  `viewportFit: 'cover'`; set by NNScreen): a modal dialog's backdrop on a viewport edge (the UA's `inset: 0`)
     *  extends to the screen's edge there. iOS: NNTopLayer.bleed. */
    var bleed: List<Double> = listOf(0.0, 0.0, 0.0, 0.0)
        set(v) {
            if (v == field) return
            field = v
            for (e in entries) if (e.kind == MODAL) { e.element.styleDirty = true; document.contentChanged(e.element) }
            if (hasModal) document.setNeedsFlush()
        }
    private val returnValues = java.util.WeakHashMap<NNElement, String>()

    fun isOpen(el: NNElement) = entries.any { it.element === el && !it.closed }
    /** In the layer: open, or closed and leaving it (`Entry.closed`). */
    fun inLayer(el: NNElement) = entries.any { it.element === el }
    val hasModal get() = entries.any { it.kind == MODAL && !it.closed }
    fun entry(el: NNElement) = entries.firstOrNull { it.element === el && !it.closed }
    /** The element that showed `el` (a popover's invoker): its implicit anchor (dom/NNAnchors). */
    fun invoker(el: NNElement): NNElement? = entry(el)?.invoker
    fun returnValue(el: NNElement) = returnValues[el] ?: ""

    // dialogs

    /** HTML's show(): open without the top layer. null, or the DOMException name to throw. */
    fun show(dialog: NNElement): String? {
        if (dialog.styleAttribute("open") != null) return if (isOpen(dialog)) "InvalidStateError" else null
        if (beforeToggle(dialog, true) || dialog.styleAttribute("open") != null) return null // cancelled, or a listener opened it
        document.setProps(dialog, mapOf("open" to NNValue.Bool(true)))
        document.queueToggle(dialog, true)
        return null
    }

    /** A dialog's `beforetoggle` (HTML, Chrome 132+), synchronous: cancelable when opening (true: a listener cancelled). */
    private fun beforeToggle(dialog: NNElement, opening: Boolean): Boolean {
        val payload = if (opening) mapOf("oldState" to "closed", "newState" to "open", "cancelable" to true) else mapOf("oldState" to "open", "newState" to "closed")
        val r = document.dispatch("beforeToggle", dialog, payload, bubbles = false)
        return opening && r and NNDocument.PREVENT_DEFAULT != 0
    }

    fun showModal(dialog: NNElement): String? {
        if (dialog.styleAttribute("open") != null) return if (isOpen(dialog)) null else "InvalidStateError"
        if (!connected(dialog)) return "InvalidStateError"
        if (popoverState(dialog) != null && isOpen(dialog)) return "InvalidStateError"
        if (beforeToggle(dialog, true) || dialog.styleAttribute("open") != null) return null // cancelled, or a listener opened it
        if (!connected(dialog) || (popoverState(dialog) != null && isOpen(dialog))) return null
        // the open auto and hint popovers close first (HTML: hide all popovers until null)
        for (e in entries.reversed()) if (e.isPopover && e.kind != "manual") hidePopover(e.element, false)
        document.setProps(dialog, mapOf("open" to NNValue.Bool(true)))
        add(dialog, MODAL, null)
        document.queueToggle(dialog, true)
        return null
    }

    fun close(dialog: NNElement, returnValue: String?) {
        if (dialog.styleAttribute("open") == null) return
        beforeToggle(dialog, false)
        if (dialog.styleAttribute("open") == null) return // a listener closed it
        document.setProps(dialog, mapOf("open" to null)) // (setProps → openRemoved takes a <dialog> out of the top layer)
        if (isOpen(dialog)) remove(dialog)
        if (returnValue != null) returnValues[dialog] = returnValue
        document.queueToggle(dialog, false)
        document.schedule(Runnable { document.dispatch("close", dialog, bubbles = false) })
    }

    /** requestClose(result), a close request (back, Escape): `cancel` (cancelable), then close. */
    fun requestClose(dialog: NNElement, returnValue: String?) {
        if (dialog.styleAttribute("open") == null) return
        if (document.dispatch("cancel", dialog, bubbles = false) and NNDocument.PREVENT_DEFAULT != 0) return
        close(dialog, returnValue)
    }

    /** The `open` attribute went away (React, removeAttribute): out of the top layer without events. */
    fun openRemoved(dialog: NNElement) {
        if (isOpen(dialog)) return remove(dialog)
        // Closed while parked: no active entry to run remove/adjust on.
        if (dialog.attributeOverrides?.remove(":modal") != null) dialog.attributeOverrides?.remove(":in-top-layer")
    }

    /** `<form method=dialog>` submitted: its dialog closes with the submitter's value. */
    fun submitDialogForm(form: NNElement, submitter: NNElement?) {
        val dialog = form.closest { it.tag == "dialog" } ?: return
        val v = submitter?.props?.get("value")
        close(dialog, v?.string ?: v?.number?.let { dev.nextnative.model.NNSwift.description(it) })
    }

    // popovers

    fun showPopover(el: NNElement, invoker: NNElement? = null, strict: Boolean = true): String? {
        val state = popoverState(el) ?: return if (strict) "NotSupportedError" else null
        if (isOpen(el)) return null
        if (!connected(el) || (el.tag == "dialog" && el.styleAttribute("open") != null)) return if (strict) "InvalidStateError" else null
        val r = document.dispatch("beforeToggle", el, mapOf("oldState" to "closed", "newState" to "open", "cancelable" to true), bubbles = false)
        if (r and NNDocument.PREVENT_DEFAULT != 0) return null
        if (isOpen(el) || popoverState(el) != state) return null
        if (state == "auto" || state == "hint") {
            val ancestors = popoverAncestors(el, invoker)
            for (e in entries.reversed()) {
                if (!e.isPopover || ancestors.contains(e.element)) continue
                if (e.kind == "hint" || (state == "auto" && e.kind == "auto")) hidePopover(e.element)
            }
        }
        add(el, state, invoker)
        document.queueToggle(el, true)
        return null
    }

    fun hidePopover(el: NNElement, strict: Boolean = true): String? {
        if (popoverState(el) == null) return if (strict) "NotSupportedError" else null
        if (!isOpen(el)) return null
        for (e in entries.reversed()) if (e.element !== el && e.isPopover && popoverAncestors(e.element, e.invoker).contains(el)) hidePopover(e.element)
        document.dispatch("beforeToggle", el, mapOf("oldState" to "open", "newState" to "closed"), bubbles = false)
        if (!isOpen(el)) return null
        remove(el)
        document.queueToggle(el, false)
        return null
    }

    fun togglePopover(el: NNElement, force: Boolean?, invoker: NNElement? = null, strict: Boolean = true): String? =
        if (force ?: !isOpen(el)) showPopover(el, invoker, strict) else hidePopover(el, strict)

    /** The open popovers `el` is inside of or was shown from (an invoker inside one), transitively. */
    private fun popoverAncestors(el: NNElement, invoker: NNElement?): Set<NNElement> {
        val out = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<NNElement, Boolean>())
        val queue = ArrayList<NNElement>(listOfNotNull(el.parent, invoker))
        while (queue.isNotEmpty()) {
            var e: NNElement? = queue.removeAt(queue.size - 1)
            while (e != null) {
                val entry = entry(e)
                if (entry != null && entry.isPopover && out.add(e)) entry.invoker?.let { queue.add(it) }
                e = e.parent
            }
        }
        return out
    }

    // invokers, light dismiss, close requests

    /** The default action of a click on a button with `popovertarget` or `commandfor`: true when it ran. */
    fun invoke(target: NNElement): Boolean {
        val button = target.closest { it.tag == "button" || it.tag == "input" } ?: return false
        val p = button.props
        val type = (p["type"]?.string ?: if (button.tag == "input") "text" else "submit").lowercase()
        if ((type == "submit" || type == "reset" || type == "image") && NNForms.form(button, document) != null) return false
        val commandFor = (p["commandFor"] ?: p["commandfor"])?.string
        val command = p["command"]?.string?.lowercase()
        // an unknown commandfor id is no command target: the button falls through to popovertarget (HTML; iOS)
        val target = if (commandFor != null && command != null) document.element(commandFor) else null
        if (target != null && command != null) {
            val el = target
            val dialog = el.tag == "dialog"
            when {
                command == "show-modal" && dialog -> showModal(el)
                command == "close" && dialog -> close(el, p["value"]?.string)
                command == "request-close" && dialog -> requestClose(el, p["value"]?.string)
                command == "show-popover" -> showPopover(el, button, false)
                command == "hide-popover" -> hidePopover(el, false)
                command == "toggle-popover" -> togglePopover(el, null, button, false)
                else -> document.dispatch("command", el, mapOf("command" to command, "source" to button.id.toDouble()), bubbles = false)
            }
            return true
        }
        val id = (p["popoverTarget"] ?: p["popovertarget"])?.string ?: return false
        val el = document.element(id)?.takeIf { popoverState(it) != null } ?: return false
        when (((p["popoverTargetAction"] ?: p["popovertargetaction"])?.string ?: "toggle").lowercase()) {
            "show" -> showPopover(el, button, false)
            "hide" -> hidePopover(el, false)
            else -> togglePopover(el, null, button, false)
        }
        return true
    }

    /** A click before its dispatch: light dismiss of auto and hint popovers outside it (the click goes on), a
     *  `closedby=any` modal's backdrop; true when it lands on inert content (dropped). */
    fun click(target: NNElement): Boolean {
        if (entries.any { it.isPopover && it.kind != "manual" }) {
            val keep = HashSet<NNElement>(popoverAncestors(target, null))
            if (isOpen(target)) keep.add(target)
            // (React passes `popoverTarget` / `commandFor`; markup and lowercase JSX props pass `popovertarget` / `commandfor`)
            val targetId = { e: NNElement -> (e.props["popoverTarget"] ?: e.props["popovertarget"] ?: e.props["commandFor"] ?: e.props["commandfor"])?.string }
            target.closest { targetId(it) != null }?.let(targetId)?.let(document::element)?.let { keep.add(it) }
            for (e in entries.reversed()) if (e.isPopover && e.kind != "manual" && !keep.contains(e.element)) hidePopover(e.element, false)
        }
        val modal = entries.lastOrNull { it.kind == MODAL && !it.closed }?.element ?: return false
        if (target.tag == "::backdrop" && target.parent === modal) {
            if (modal.styleAttribute("closedby")?.lowercase() == "any") requestClose(modal, null)
            return false
        }
        val above = entries.subList(entries.indexOfLast { it.element === modal }, entries.size).map { it.element }
        return above.none { top -> target.closest { it === top || (it.parent === top && it.tag == "::backdrop") } != null }
    }

    /** Back, Escape: the topmost modal dialog gets a close request, or the topmost auto popover hides. */
    fun closeRequest(): Boolean {
        for (e in entries.reversed()) {
            if (e.closed) continue
            if (e.kind == MODAL) {
                if (e.element.styleAttribute("closedby")?.lowercase() == "none") return true
                requestClose(e.element, null)
                return true
            }
            if (e.kind != "manual") { hidePopover(e.element, false); return true }
        }
        return false
    }

    // scripts

    /** forms.js's `topLayer` op (the same contract as NNTopLayer.swift's `op`). */
    fun op(el: NNElement, args: Map<String, Any?>): Map<String, Any?> {
        var error: String? = null
        val rv = args["returnValue"] as? String
        val source = (args["source"] as? Double)?.toInt()?.takeIf { it != 0 }?.let(document::element)
        when (args["do"] as? String ?: "") {
            "show" -> error = show(el)
            "showModal" -> error = showModal(el)
            "close" -> close(el, rv)
            "requestClose" -> requestClose(el, rv)
            "showPopover" -> error = showPopover(el, source)
            "hidePopover" -> error = hidePopover(el)
            "togglePopover" -> error = togglePopover(el, args["force"] as? Boolean, source)
            "setReturnValue" -> returnValues[el] = rv ?: ""
            "setOpen" -> {
                val open = args["open"] as? Boolean ?: false
                if (open != (el.styleAttribute("open") != null)) document.setProps(el, mapOf("open" to if (open) NNValue.Bool(true) else null))
            }
        }
        val out = linkedMapOf<String, Any?>("open" to (el.styleAttribute("open") != null), "modal" to (entry(el)?.kind == MODAL),
            "popoverOpen" to (entry(el)?.isPopover == true), "returnValue" to returnValue(el))
        if (error != null) out["error"] = error
        return out
    }

    // the layer

    private fun add(el: NNElement, kind: String, invoker: NNElement?) {
        // shown again while it leaves the layer: on top again, with the backdrop it has (its transitions reverse)
        val leaving = entries.indexOfFirst { it.element === el }.takeIf { it >= 0 }?.let { entries.removeAt(it).backdrop }
        val backdrop = leaving ?: NNElement(document.allocateNativeId(), "::backdrop", emptyMap(), null)
        backdrop.parent = el
        val focused = document.focusedElement ?: document.focusedControl?.element
        // focusing steps (NNFocus): a modal dialog's — an autofocus element, else its first focusable one — once it is
        // laid out (focus goes back to the element focused before, else its opener); a popover's autofocus field, else
        // the focused field outside loses it
        val back = if (kind == MODAL) NNFocus.dialogOpened(el, document, trigger = invoker) else focused
        entries.add(Entry(el, kind, backdrop, invoker, back))
        el.overrideAttribute(if (kind == MODAL) ":modal" else ":popover-open", "")
        // the UA's `dialog:-internal-dialog-in-top-layer` (as Chrome's sheet): until the dialog is out of the layer, so it
        // keeps its place while it leaves (`:modal` goes at close)
        if (kind == MODAL) el.overrideAttribute(":in-top-layer", "")
        stateChanged(el, kind)
        if (kind == MODAL) return
        val auto = autofocusField(el)?.let { NNForms.control(it, document) }
        if (auto != null) auto.focus()
        else if (focused != null && focused.closest { it === el } == null) NNForms.endEditing(document)
    }

    private fun remove(el: NNElement) {
        val i = entries.indexOfFirst { it.element === el && !it.closed }
        if (i < 0) return
        // out of the layer once its style after this is resolved (`adjust`: at once, or when its `overlay` transition ends)
        val e = entries[i]
        e.closed = true
        el.attributeOverrides?.remove(":modal")
        el.attributeOverrides?.remove(":popover-open")
        stateChanged(el, e.kind)
        if (e.kind == MODAL) return NNFocus.dialogClosed(el, e.previousFocus, document) // NNFocus
        val back = e.previousFocus?.takeIf { connected(it) }?.let { NNForms.control(it, document) }
        if (back != null) back.focus()
        else if (document.focusedControl?.element?.closest { it === el } != null) NNForms.endEditing(document)
    }

    private fun stateChanged(el: NNElement, kind: String) {
        document.markTopLayerDirty(el, if (kind == MODAL) ":modal" else ":popover-open")
        document.contentChanged(el)
        document.setNeedsFlush()
        updateCloseable()
    }

    private fun updateCloseable() {
        val c = entries.any { !it.closed && ((it.kind == MODAL && it.element.styleAttribute("closedby")?.lowercase() != "none") || (it.isPopover && it.kind != "manual")) }
        val m = hasModal
        if (c != closeable || m != modal) { closeable = c; modal = m; onCloseableChanged?.invoke() }
    }

    private fun rootOf(el: NNElement): NNElement {
        var e = el
        while (true) e = e.parent ?: break
        return e
    }

    private fun connected(el: NNElement) = rootOf(el) === document.root

    /** A parked route keeps its open dialogs, but they must not lock or cover the next page. */
    fun prune() {
        val changed = entries.removeAll { e ->
            val root = rootOf(e.element)
            if (root === document.root) return@removeAll false
            centered.remove(e.element)
            // Popovers are not restored. Leaving :popover-open behind unhides a box that hidePopover cannot close.
            if (e.isPopover) {
                e.element.attributeOverrides?.remove(":popover-open")
                document.markTopLayerDirty(e.element, ":popover-open")
            }
            if (root.parkedEnv != null && e.kind == MODAL && !e.closed) {
                val dialogs = root.parkedDialogs ?: ArrayList<Entry>().also { root.parkedDialogs = it }
                dialogs.add(e)
            }
            true
        }
        if (changed) updateCloseable()
    }

    /** Restore before style resolution. Replaying showModal would refocus the field and fire events again. */
    fun restoreDialogs(root: NNElement) {
        val dialogs = root.parkedDialogs ?: return
        root.parkedDialogs = null
        for (e in dialogs) {
            val el = e.element
            if (el.styleAttribute(":modal") == null || el.closest { it === root } == null) continue
            entries.add(e)
            el.styleDirty = true // recompute centring and backdrop insets for the current viewport
            document.contentChanged(el)
        }
        updateCloseable()
    }

    /** This flush's top-layer boxes (keyed by element) and their backdrops' boxes. */
    private val collected = java.util.IdentityHashMap<NNElement, Pair<NNBox, NNBox?>>()
    private val centered = java.util.IdentityHashMap<NNElement, FloatArray>() // [h?, start, end, v?, start, end]

    fun begin() { collected.clear() }

    /** A top-layer element's box met while syncing (NNDocument.syncItems): its backdrop is synced with it. */
    fun collect(el: NNElement, box: NNBox) {
        val e = entries.firstOrNull { it.element === el }
        var backdrop: NNBox? = null
        if (e != null && e.backdrop.style?.display.let { it != null && it != "none" }) {
            val b = document.ensureBox(e.backdrop)
            document.sync(e.backdrop, b, NNYoga.Placement(viewportHeight = document.env.height), true)
            backdrop = b
        }
        collected[el] = box to backdrop
    }

    /** The top layer's boxes in the order they were shown, each after its backdrop (NNPositioning's top root). */
    fun boxes(): List<NNBox> {
        prune()
        val out = ArrayList<NNBox>()
        for (e in entries) {
            val c = collected[e.element] ?: continue
            c.second?.let { out.add(it) }
            out.add(c.first)
        }
        return out
    }

    /** Before the top root's layout: centred boxes from their start insets; after it (`again`): placed in the middle.
     *  True when they moved (lay out once more). */
    fun place(width: Float, height: Float, again: Boolean): Boolean {
        var moved = false
        for ((el, c) in centered) {
            val box = collected[el]?.first ?: continue
            val f = box.layoutFrame
            if (c[0] > 0) NNYogaNative.set(box.yoga, NNYogaNative.SET_POSITION, NNYogaNative.EDGE_LEFT,
                if (again) c[1] + maxOf(0f, (width - c[1] - c[2] - f[2]) / 2) else c[1])
            if (c[3] > 0) NNYogaNative.set(box.yoga, NNYogaNative.SET_POSITION, NNYogaNative.EDGE_TOP,
                if (again) c[4] + maxOf(0f, (height - c[4] - c[5] - f[3]) / 2) else c[4])
            moved = true
        }
        return moved
    }

    /** While styling a top-layer element: positioned against the viewport, a fit-content axis between two insets
     *  shrinks to its content at the start inset (centred when both margins are auto), its backdrop's style. */
    fun adjust(el: NNElement, s: NNComputedStyle, rules: NNRuleSet, containers: NNContainers) {
        val e = entries.firstOrNull { it.element === el } ?: return
        if (e.closed) { // leaving: for as long as `overlay` transitions in the style it has now
            val now = System.nanoTime()
            if (e.until < 0) {
                val t = NNAnimations.discreteTransition("overlay", s)
                val ms = if (t == null) 0.0 else (t.first + t.second) * 1000
                e.until = now + (ms * 1e6).toLong()
                if (t != null) document.scheduleAfter(ms.toLong() + 1, Runnable {
                    if (!e.closed || !entries.contains(e) || System.nanoTime() < e.until - 4_000_000) return@Runnable // (a synchronous scheduler: tests)
                    el.styleDirty = true
                    document.setNeedsFlush()
                })
            }
            if (now >= e.until - 4_000_000) {
                entries.remove(e)
                e.backdrop.box = null
                centered.remove(el)
                if (el.attributeOverrides?.remove(":in-top-layer") != null) { // styled without the UA's top-layer rule by the next flush
                    el.rules = null
                    el.styleDirty = true
                    document.setNeedsFlush()
                }
                return
            }
            // no target meanwhile, nor its backdrop: taps reach the page from close() on (Chrome hit-tests neither)
            s[NNProp.pointerEvents] = NNStyleValue.Keyword("none")
        }
        if (s[NNProp.position].keyword != "fixed") s[NNProp.position] = NNStyleValue.Keyword("fixed")
        val auto = NNStyleValue.Keyword("auto")
        val fit = NNStyleValue.Keyword("fit-content")
        val c = FloatArray(6)
        val l = s[NNProp.left].number; val r = s[NNProp.right].number
        if (s[NNProp.width] == fit && l != null && r != null) {
            s[NNProp.right] = auto
            if (s[NNProp.marginLeft] == auto && s[NNProp.marginRight] == auto) {
                c[0] = 1f; c[1] = l.toFloat(); c[2] = r.toFloat(); s[NNProp.marginLeft] = NNStyleValue.Num(0.0); s[NNProp.marginRight] = NNStyleValue.Num(0.0)
            }
        }
        val t = s[NNProp.top].number; val b = s[NNProp.bottom].number
        if (s[NNProp.height] == fit && t != null && b != null) {
            s[NNProp.bottom] = auto
            if (s[NNProp.marginTop] == auto && s[NNProp.marginBottom] == auto) {
                c[3] = 1f; c[4] = t.toFloat(); c[5] = b.toFloat(); s[NNProp.marginTop] = NNStyleValue.Num(0.0); s[NNProp.marginBottom] = NNStyleValue.Num(0.0)
            }
        }
        if (c[0] > 0 || c[3] > 0) centered[el] = c else centered.remove(el)
        val bs = NNStyleResolver.compute(rules, table = document.styles, env = document.env, state = el.styleState, node = el, parent = s,
            layoutParentDisplay = "block", containers = containers, pseudo = NNElementState.backdrop)
        // a backdrop first rendered: its `@starting-style` entries (`@starting-style { dialog[open]::backdrop {…} }`)
        var base: NNComputedStyle? = null
        var with: NNComputedStyle? = null
        if (e.backdrop.style == null && rules.hasStarting) {
            base = bs.copy()
            with = NNStyleResolver.compute(rules, table = document.styles, env = document.env.copy(starting = true), state = el.styleState, node = el,
                parent = s, layoutParentDisplay = "block", containers = containers, pseudo = NNElementState.backdrop)
        }
        if (bs[NNProp.position].keyword != "fixed") bs[NNProp.position] = NNStyleValue.Keyword("fixed")
        if (bs.display == "contents" || bs.display.startsWith("inline")) bs[NNProp.display] = NNStyleValue.Keyword("block")
        if (e.kind == MODAL) bleedInsets(bs)
        if (e.closed) bs[NNProp.pointerEvents] = NNStyleValue.Keyword("none")
        if (e.backdrop.style != bs) {
            if (base != null && with != null) document.startingStyle(bs, base, with, s)?.let { e.backdrop.startingStyle = it; document.pendingStarts.add(e.backdrop) }
            e.backdrop.style = bs
            document.markRestyled(e.backdrop)
            e.backdrop.box?.placement = null
        }
    }

    /** A modal's backdrop (a <dialog>'s ::backdrop, an inline Base UI Dialog's Backdrop): its zero insets reach the
     *  screen's edges (`bleed`). */
    fun bleedInsets(s: NNComputedStyle) {
        listOf(NNProp.top, NNProp.right, NNProp.bottom, NNProp.left).forEachIndexed { i, p ->
            if (bleed[i] > 0 && s[p].number == 0.0) s[p] = NNStyleValue.Num(-bleed[i])
        }
    }

    companion object {
        const val MODAL = "modal"

        /** The popover state (`auto`, `manual`, `hint`), null without the attribute (an invalid value is manual). */
        fun popoverState(el: NNElement): String? {
            val k = el.styleAttribute("popover")?.lowercase() ?: return null
            return if (k == "" || k == "auto") "auto" else if (k == "hint") "hint" else "manual"
        }

        private val FIELDS = setOf("input", "textarea", "select")

        private fun autofocusField(el: NNElement): NNElement? {
            val stack = arrayListOf(el)
            while (stack.isNotEmpty()) {
                val cur = stack.removeAt(stack.size - 1)
                if (cur !== el && (cur.props["autoFocus"]?.bool == true || cur.props["autofocus"] != null) && FIELDS.contains(cur.tag)) return cur
                for (c in cur.children.reversed()) if (!c.isText) stack.add(c)
            }
            return null
        }
    }
}

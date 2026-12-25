// Overlays of the @base-ui/react shims on Android (SPEC §10.1, §10.0: the app's look), the inline presentation of
// ios/Runtime/Presentation/NNOverlays.swift: an open `nn-overlay` is `display: contents`, so its parts are the app's
// markup and CSS where Base UI's portal would put them: fixed parts (backdrop, a Drawer or Sheet, a Dialog) in the
// screen's fixed layer, and a Positioner (Popover, Menu, Select, Tooltip) anchored to its trigger as Floating UI places
// it (side, align, offsets, flip, shift, and Base UI's CSS vars --anchor-width, --available-height,
// --transform-origin). A press on the backdrop or outside the popup dismisses it (a modal overlay takes the press), and
// so does back. Events go to JS on the nn-overlay element: dismiss {reason}, opened, closed. Overlays animate with their
// CSS (enter/exit keyframes, Base UI's data-starting-style and data-ending-style transitions: dom/NNAnimations): an
// overlay that closes stays on screen, its exit animations holding their last frame, until its popup's animations and
// transitions end; then it is hidden and `closed` lets JS unmount it, as Base UI waits for `getAnimations()` on the web
// (`opened` likewise follows the enter animations).
// Overlays presented as sheets (SPEC §10.1's `sheet`: Dialogs, Drawers and Popovers on compact width) are NNSheets':
// they never join this file's stack, but share its order for back and outside presses. Back closes the topmost open
// one of either, as Escape does on the web (an AlertDialog's too).

package dev.nextnative.dom

import dev.nextnative.model.NNValue
import dev.nextnative.render.NNTransform
import dev.nextnative.style.NNDecl
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import java.util.IdentityHashMap
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

class NNOverlays(private val document: NNDocument) {
    /** Overlay elements seen by the last flushes and whether they were open. */
    private val seen = IdentityHashMap<NNElement, Boolean>()
    /** Open overlays in the order they opened (the last one takes presses and back). */
    private val stack = ArrayList<NNElement>()
    /** Placed positioners: the placement they were laid out with. */
    private val placed = IdentityHashMap<NNElement, String>()
    /** Presentation order of the open ones (NNSheets.nextOrder: back and outside presses take the topmost of these and
     *  the sheets). */
    private val orders = IdentityHashMap<NNElement, Int>()
    /** Overlays closing: still shown until their popup's exit animations end. */
    private val closing = IdentityHashMap<NNElement, Boolean>()
    /** The latest wait for animations per overlay (a newer open or close supersedes it). */
    private val settles = IdentityHashMap<NNElement, Int>()
    /** Overlays open after the last flush (the screen reads it on main for back). */
    @Volatile var openCount = 0
        private set
    /** The topmost open modal Dialog, AlertDialog, Sheet or Drawer drawn inline (iOS NNOverlays.lockPage): as Base UI's
     *  scroll lock and inert outside, the page does not scroll (`locksPage`, read on main) and accessibility reads only
     *  it meanwhile (NNAccessibility.tree). Anchored popups opened by a touch lock nothing on the web. */
    val modalDialog: NNElement?
        get() = stack.lastOrNull { it.props["kind"]?.string in MODAL_DIALOGS && it.props["modal"]?.bool != false }
    @Volatile var locksPage = false
        private set

    /** Inside a modal Dialog, AlertDialog, Sheet or Drawer drawn inline: its fixed parts are laid out in the top root,
     *  above the page's fixed boxes (an in-page tab bar) as Base UI's portal at the end of <body> paints on the web,
     *  and its backdrop reaches the screen's edges under the system bars as a modal <dialog>'s does (NNTopLayer.bleed). */
    fun inModal(el: NNElement): Boolean = modalAncestor(el) != null

    // An anchored child's portal belongs to its enclosing modal, even when the child is non-modal.
    private fun modalAncestor(el: NNElement) =
        el.closest { it.tag == "nn-overlay" && it.props["kind"]?.string in MODAL_DIALOGS && it.props["modal"]?.bool != false }

    /** Fixed parts share one top root. A nested modal must paint above its parent's
     *  whole stacking context, even a z-50 Sheet around a Dialog with z-index auto. */
    fun modalDepth(el: NNElement): Int {
        var modal = modalAncestor(el) ?: return 0
        var depth = 0
        while (true) {
            modal = modalAncestor(modal.parent ?: break) ?: break
            depth++
        }
        return depth
    }

    /** Called (nn-core) when `openCount` or `locksPage` changed. */
    var onOpenCountChanged: (() -> Unit)? = null

    fun isOpen(el: NNElement): Boolean = NNFocus.isOpenOverlay(el)

    /** While styles resolve: an overlay element (display: contents while shown). One that was open and is not any more
     *  is closing from now on (its parts keep their boxes, so their exit transitions start from what is on screen). */
    fun saw(el: NNElement) {
        val was = seen[el]
        if (was == null) seen[el] = false else if (was && !isOpen(el)) closing[el] = true
    }

    /** Whether an overlay's parts are shown: open, or closing until its exit animations end. */
    fun shows(el: NNElement): Boolean = isOpen(el) || closing.containsKey(el)

    /** After a layout: open/close events, anchored placements. True when a positioner moved (lay out again). */
    fun update(): Boolean {
        // a closed overlay's next `opened` is a new opening's (closed without `closed`: unmounted while closing)
        if (document.openedOverlays.isNotEmpty()) document.openedOverlays.removeAll { !isOpen(it) }
        // overlays that left the document
        val gone = seen.keys.filter { document.element(it.id) !== it || document.sheets.isSheet(it) || it.overlaySuppressed } // a sheet's are NNSheets'
        for (g in gone) { seen.remove(g); stack.remove(g); closing.remove(g); settles.remove(g); orders.remove(g); points.remove(g); parked.remove(g) }
        for ((el, wasOpen) in seen.entries.toList()) {
            // out of the tree with its page (subtreeWillDisappear): back in the stack only once it is in the tree again
            if (parked.containsKey(el)) { if (!attached(el)) continue; parked.remove(el); if (isOpen(el)) document.presentedAgain(el) }
            val open = isOpen(el)
            if (open == wasOpen) continue
            seen[el] = open
            if (DEBUG) android.util.Log.d("next-native", "overlay ${el.props["kind"]?.string} ${el.props["for"]?.string} open=$open")
            stack.remove(el)
            // a route sheet's absorbed Dialog is its card: back and outside presses are the route sheet's
            if (open && !document.sheets.isAbsorbed(el)) { stack.add(el); orders[el] = document.sheets.nextOrder() }
            if (open) closing.remove(el) else closing[el] = true
            hold(el, !open)
            settle(el, open)
        }
        val count = stack.size + document.sheets.openCount
        val lock = modalDialog != null
        if (count != openCount || lock != locksPage) { openCount = count; locksPage = lock; onOpenCountChanged?.invoke() }
        var moved = false
        for (overlay in stack) {
            if (placeSnapPoint(overlay)) moved = true
            val positioner = part(overlay, "positioner") ?: continue
            if (place(overlay, positioner)) moved = true
        }
        return moved
    }

    /** Open overlays whose page a navigation took out of the tree (subtreeWillDisappear). */
    private val parked = IdentityHashMap<NNElement, Boolean>()

    /** A navigation takes `root` out of the tree (NNDocument.subtreeWillDisappear): the open overlays drawn inline from
     *  it leave the stack (their element stays in the document while the segment is parked for back: back and outside
     *  presses would still go to them, on the next page) and close, as they unmount with their page on the web: JS
     *  hears `dismiss {reason: none}`, then `closed` once it closed them (NNDocument.dismissWithPage). One JS keeps open
     *  joins the stack again with its page. */
    fun subtreeWillDisappear(root: NNElement) {
        for (el in stack.toList()) {
            if (el.closest { it === root } == null) continue
            stack.remove(el); orders.remove(el); closing.remove(el); settles.remove(el); points.remove(el)
            seen[el] = false
            parked[el] = true
            document.dismissWithPage(el)
        }
    }

    private fun attached(el: NNElement): Boolean = document.root?.let { root -> el.closest { it === root } != null } == true

    /** The page scrolled (NNDocument.setVisibleRect): anchored popups follow their triggers, as Floating UI's autoUpdate
     *  on scroll (iOS NNOverlays.reposition). */
    fun reposition() {
        if (stack.any { o -> part(o, "positioner")?.let { placed.containsKey(it) } == true }) document.setNeedsFlush()
    }

    /** An inline Drawer with snap points rests at its snap point, as Base UI places it (iOS placeSnapPoint):
     *  `--drawer-snap-point-offset` on the popup and, with two or more snap points, the backdrop's
     *  `--drawer-swipe-progress` (between the two highest snap points: 1 at the lower one). The viewport is the layout
     *  viewport (`100dvh`). True when a part restyles. */
    private fun placeSnapPoint(overlay: NNElement): Boolean {
        if (overlay.props["kind"]?.string != "drawer") return false
        val points = (overlay.props["snapPoints"] as? NNValue.Arr)?.items?.mapNotNull { it.string }?.takeIf { it.isNotEmpty() } ?: return false
        val popup = part(overlay, "popup") ?: return false
        val height = popup.box?.layoutFrame?.get(3) ?: return false
        val viewport = document.env.height.toFloat()
        if (viewport <= 0f || height <= 0f) return false
        val active = snapOffset(overlay.props["snapPoint"]?.string ?: points[0], viewport, height)
        var changed = false
        val value = "${fmt(Math.round(active * 10) / 10f)}px"
        if (popup.nativeVars["--drawer-snap-point-offset"] != value) {
            popup.nativeVars = popup.nativeVars + ("--drawer-snap-point-offset" to value)
            document.markSubtreeDirty(popup)
            changed = true
        }
        val offsets = points.map { snapOffset(it, viewport, height) }.sorted()
        val backdrop = part(overlay, "backdrop")
        if (offsets.size >= 2 && offsets[1] > offsets[0] && backdrop != null) {
            val progress = fmt(Math.round(min(max((active - offsets[0]) / (offsets[1] - offsets[0]), 0f), 1f) * 1000) / 1000f)
            if (backdrop.nativeVars["--drawer-swipe-progress"] != progress) {
                backdrop.nativeVars = backdrop.nativeVars + ("--drawer-swipe-progress" to progress)
                backdrop.styleDirty = true
                changed = true
            }
        }
        return changed
    }

    // MARK: waits for animations

    /** A closing overlay's finite animations keep their last frame until it is hidden (with `animation-fill-mode: none`
     *  the popup would flash back to its own look between its exit's end and JS unmounting it). */
    private fun hold(overlay: NNElement, on: Boolean) {
        for (name in HELD_PARTS) {
            val el = part(overlay, name) ?: continue
            if (el.holdsAnimationEnd == on) continue
            el.holdsAnimationEnd = on
            el.box?.mark(NNBox.MOUNT_GEOMETRY) // sampled again for this flush's transaction
        }
    }

    /** After this flush's transaction (main starts the animations' clocks with the frame that shows them): waits for the
     *  popup's animations and transitions, then reports `opened`, or hides the overlay and reports `closed`. */
    private fun settle(el: NNElement, opening: Boolean) {
        val token = (settles[el] ?: 0) + 1
        settles[el] = token
        document.scheduleAfter(0, Runnable { waitForAnimations(el, token, opening, 0) })
    }

    private fun waitForAnimations(el: NNElement, token: Int, opening: Boolean, polls: Int) {
        if (settles[el] != token || document.element(el.id) !== el) return
        val wait = part(el, "popup")?.box?.let { animationsWait(it, polls) }
        if (wait != null) { document.scheduleAfter(wait, Runnable { waitForAnimations(el, token, opening, polls + 1) }); return }
        if (opening) { send(el, "opened", emptyMap()); return }
        if (closing.remove(el) != null) {
            hold(el, false)
            el.styleDirty = true // hidden now (display: none) before JS unmounts it
            document.setNeedsFlush()
        }
        send(el, "closed", emptyMap())
    }

    /** How long (ms) until a box's finite animations and transitions end; null: ended. A keyframe animation main has
     *  not started yet (its first frame) is looked at again a frame later, for at most half a second. */
    private fun animationsWait(box: NNBox, polls: Int): Long? {
        val now = System.nanoTime()
        var end = box.transitions?.endNanos(now) ?: 0L
        for (tl in box.animations?.timelines ?: emptyList()) {
            if (tl.iterations.isInfinite() || tl.paused) continue
            if (tl.startNanos < 0) return if (polls < 30) 16L else null
            end = maxOf(end, tl.endNanos() ?: 0L)
        }
        val ms = (end - now) / 1_000_000.0
        return if (ms > 1) Math.ceil(ms).toLong() else null
    }

    /** JS hears it after the running flush (its handlers commit to the document). */
    private fun send(el: NNElement, event: String, payload: Map<String, Any?>) {
        // only to this overlay: an overlay nested in another one (a Select in a Sheet) is inside its element
        if (!document.overlayEvent(el, event)) return // shown again by a flip: not opened again
        document.schedule(Runnable { if (document.element(el.id) === el) document.dispatch(event, el, payload, bubbles = false) })
    }

    // MARK: long-press (app/NNInput)

    /** Context menus opened by a long-press: the point they open at (viewport CSS px), Base UI's anchor there. */
    private val points = IdentityHashMap<NNElement, FloatArray>()
    /** A tooltip a long-press showed: it hides a moment after the finger lifts (iOS NNLongPressAttachment's 1.5 s). */
    private var pressedTooltip: NNElement? = null

    /** A finger held on `target`: opens the context menu or tooltip whose trigger it is in (Chrome fires `contextmenu`
     *  on a long-press, which opens Base UI's ContextMenu at the finger; a tooltip shows as on iOS). True when one opened. */
    fun longPress(target: NNElement, x: Float, y: Float): Boolean {
        var t: NNElement? = target
        while (t != null) {
            val id = t.props["\$nnTrigger"]?.string
            val overlay = id?.let { i -> seen.keys.firstOrNull { it.props["for"]?.string == i && document.element(it.id) === it } }
            val kind = overlay?.props?.get("kind")?.string
            // a tooltip only as a callout (`system`): no touch opens one on the web, the default (SPEC §10.1)
            val callout = overlay != null && kind == "tooltip" && document.sheets.presentation(overlay) == dev.nextnative.style.NNPresentation.CALLOUT
            if (overlay != null && (kind == "context-menu" || callout)) {
                if (kind == "context-menu") points[overlay] = floatArrayOf(x, y, 0f, 0f) else pressedTooltip = overlay
                dev.nextnative.app.NNHaptics.automatic(dev.nextnative.style.NNHaptic.LONG_PRESS, target, if (kind == "context-menu") "context menu" else "callout")
                send(overlay, "openChange", mapOf("open" to true, "reason" to "trigger-press"))
                return true
            }
            t = t.parent
        }
        return false
    }

    /** The finger of a long-press lifted: a tooltip it showed hides 1.5 s later. */
    fun longPressEnded() {
        val tip = pressedTooltip ?: return
        pressedTooltip = null
        document.scheduleAfter(1500, Runnable { if (document.element(tip.id) === tip && isOpen(tip)) send(tip, "openChange", mapOf("open" to false, "reason" to "none")) })
    }

    /** The order of the topmost open inline overlay (0: none). */
    val topOrder: Int get() = stack.lastOrNull()?.let { orders[it] } ?: 0

    /** The topmost open overlay or overlay sheet is dismissed (back): true when there was one. Escape closes any of
     *  them on the web (Base UI's escapeKey, an AlertDialog's too: only pointer dismissal is disabled there), and back
     *  is Escape; other reasons respect `dismissible`. */
    fun dismissTop(reason: String): Boolean {
        val top = stack.lastOrNull()
        val sheet = document.sheets.topmost()
        if (sheet != null && (top == null || sheet.order > (orders[top] ?: 0))) return document.sheets.dismissTop(reason)
        if (top == null) return false
        if (reason == "escape-key" || top.props["dismissible"]?.bool != false) send(top, "dismiss", mapOf("reason" to reason))
        return true
    }

    /** A press at `target` before it is dispatched: outside the topmost open overlay's popup it dismisses that overlay.
     *  True when the press is taken (a modal overlay, or its backdrop): it reaches nothing else. */
    fun outsidePress(target: NNElement): Boolean {
        // a persistent sheet's page takes the press; a dismissible one hears it (Base UI's non-modal outside press)
        document.sheets.outsidePress(target)
        val top = stack.lastOrNull() ?: return false
        // a sheet opened after it is above it: a press in the sheet is not outside the overlay below
        document.sheets.topmost()?.let { if (it.order > (orders[top] ?: 0)) return false }
        val popup = part(top, "popup")
        if (popup != null && target.closest { it === popup } != null) return false
        // nested overlays opened from inside this one sit in its popup's content; their own parts are inside them (an
        // overlay this one is inside, a Dialog around its Menu, is not one: a press elsewhere in it is outside, iOS's)
        if (target.closest { it.tag == "nn-overlay" && it !== top && isOpen(it) && top.closest { a -> a === it } == null } != null) return false
        // the trigger toggles it itself (trigger-press), also one inside another open overlay: a Popover's in a Dialog, a
        // submenu's item (iOS's rule)
        if (target.closest { it.props["\$nnTrigger"]?.string == top.props["for"]?.string } != null) return false
        val inside = target.closest { it === top } != null
        if (DEBUG) android.util.Log.d("next-native", "overlay ${top.props["kind"]?.string} outside press on <${target.tag} ${target.className.take(40)}> inside=$inside")
        // dispatched now, before the press's click (the web's pointerdown comes first): a tap on another NavigationMenu
        // trigger closes the open item, then its click opens its own (queued, the close came after and won)
        val dismiss = { el: NNElement -> document.dispatch("dismiss", el, mapOf("reason" to "outside-press"), bubbles = false) }
        if (top.props["dismissible"]?.bool != false) dismiss(top)
        var modal = top.props["modal"]?.bool != false
        // a submenu's menus close too when the press is outside them all (Floating UI's tree, as Base UI's menus)
        var menu = top
        while (menu.props["kind"]?.string in MENUS) {
            val parent = menu.parent?.closest { it.tag == "nn-overlay" } ?: break
            val parentPopup = part(parent, "popup")
            if (!isOpen(parent) || parent.props["kind"]?.string !in MENUS || parentPopup == null || target.closest { it === parentPopup } != null) break
            dismiss(parent)
            modal = modal || parent.props["modal"]?.bool != false
            menu = parent
        }
        // a menubar's menu: a press elsewhere in its bar is not taken (Base UI's modal menubar leaves the bar uncovered):
        // a tap on another trigger closes this menu and opens that one, on the first tap
        val bar = top.closest { it.props["role"]?.string == "menubar" }
        if (bar != null && target.closest { it === bar } != null) modal = false
        return inside || modal
    }

    /** The overlay part named `name` (`$nnPart`), depth-first. */
    private fun part(el: NNElement, name: String): NNElement? {
        for (c in el.children) {
            if (c.isText) continue
            if (c.props["\$nnPart"]?.string == name) return c
            if (c.tag == "nn-overlay") continue
            part(c, name)?.let { return it }
        }
        return null
    }

    // MARK: anchored placement

    /** Places an inline Positioner next to its trigger (Floating UI's computePosition with Base UI's middleware), in the
     *  fixed layer's coordinates; true when its declarations changed. */
    private fun place(overlay: NNElement, positioner: NNElement): Boolean {
        val id = overlay.props["for"]?.string
        val trigger = id?.let { trig -> findTrigger(document.root, trig) }
        // a context menu opened by a long-press is anchored at the finger (Base UI's point anchor)
        val anchor = points[overlay] ?: trigger?.let { rectInViewport(it) }
        val popupBox = positioner.box
        val vw = document.env.width.toFloat()
        val vh = document.env.height.toFloat()
        val decls: List<NNDecl>
        val vars: Map<String, String>
        val key: String
        // the arrow part (Radix's Popover.Arrow, Base UI's Popover.Arrow…), when it is shown: Radix's Popper keeps the
        // popup its height further from the anchor (`offset(sideOffset + arrowHeight)`)
        val arrow = part(overlay, "arrow")
        val arrowSize = arrow?.box?.layoutFrame?.takeIf { it[2] >= 0 }
        val radix = positioner.props["data-radix-popper-content-wrapper"] != null
        var arrowDecls: List<NNDecl> = emptyList()
        var arrowChanged = false
        var side: String? = null
        if (anchor == null || popupBox == null || popupBox.layoutFrame[2] < 0) {
            decls = UNPLACED
            vars = emptyMap()
            key = "unplaced"
        } else {
            val fw = popupBox.layoutFrame[2]; val fh = popupBox.layoutFrame[3]
            val p = compute(anchor, fw, fh, vw, vh,
                positioner.props["side"]?.string ?: "bottom", positioner.props["align"]?.string ?: "center",
                (positioner.props["sideOffset"]?.number ?: 0.0).toFloat() + (if (radix) arrowSize?.get(3) ?: 0f else 0f),
                (positioner.props["alignOffset"]?.number ?: 0.0).toFloat(),
                (positioner.props["collisionPadding"]?.number ?: 5.0).toFloat())
            decls = listOf(NNDecl(NNProp.position, FIXED), NNDecl(NNProp.left, NNStyleValue.Num(p.x.toDouble())),
                NNDecl(NNProp.top, NNStyleValue.Num(p.y.toDouble())), NNDecl(NNProp.right, AUTO), NNDecl(NNProp.bottom, AUTO))
            vars = p.vars
            key = "${p.x},${p.y},${p.side},${p.vars}"
            side = p.side
            // the arrow at the popup's edge facing the anchor, pointing at its centre (Floating UI's arrow middleware)
            if (arrowSize != null) {
                val vertical = p.side == "top" || p.side == "bottom"
                val (offset, centered) = arrowOffset(anchor, p.x, p.y, fw, fh, p.side, if (vertical) arrowSize[2] else arrowSize[3],
                    (positioner.props["arrowPadding"]?.number ?: 0.0).toFloat())
                arrowDecls = NNInlineStyle.decls(arrowStyle(p.side, offset, centered, radix))
                if (arrow != null && !radix && (arrow.attributeOverrides?.get("data-uncentered") == null) != centered) {
                    if (centered) arrow.attributeOverrides?.remove("data-uncentered") else arrow.overrideAttribute("data-uncentered", "")
                    arrow.styleDirty = true
                    arrowChanged = true
                }
            }
        }
        if (arrow != null && arrow.nativeDecls != arrowDecls) {
            arrow.nativeDecls = arrowDecls
            arrow.styleDirty = true
            arrowChanged = true
        }
        if (placed[positioner] == key) return arrowChanged
        placed[positioner] = key
        positioner.nativeDecls = decls
        positioner.nativeVars = vars
        // a flipped side shows in `data-side`, which shadcn's slide-in-from-* variants read (iOS's twin)
        val requested = positioner.props["side"]?.string ?: "bottom"
        val physical = when (requested) { "inline-start" -> "left"; "inline-end" -> "right"; else -> requested }
        val flipped = if (side == null || side == physical) null
            else if (requested.startsWith("inline-")) (if (side == "left") "inline-start" else if (side == "right") "inline-end" else side) else side
        for (e in listOfNotNull(positioner, part(overlay, "popup"), arrow)) {
            if (e.attributeOverrides?.get("data-side") == flipped) continue
            if (flipped == null) e.attributeOverrides?.remove("data-side") else e.overrideAttribute("data-side", flipped)
            e.styleDirty = true
        }
        document.markSubtreeDirty(positioner) // its vars reach the popup
        return true
    }

    /** Floating UI's arrow middleware: the arrow's offset along the popup's edge (x on a top / bottom side, y on a left /
     *  right one), pointing at the anchor's centre and kept `padding` inside the popup (`length`: the arrow's unrotated
     *  width, or height on a left / right side); false when the popup's edge cannot reach the anchor's centre (Radix
     *  hides the arrow then, Base UI marks it `data-uncentered`). NNAnchoredPlacement.arrow on iOS. */
    private fun arrowOffset(a: FloatArray, x: Float, y: Float, fw: Float, fh: Float, side: String, length: Float, padding: Float): Pair<Float, Boolean> {
        val vertical = side == "top" || side == "bottom"
        val client = if (vertical) fw else fh
        val startDiff = if (vertical) x - a[0] else y - a[1]
        val endDiff = if (vertical) a[0] + a[2] - x - fw else a[1] + a[3] - y - fh
        val pad = min(max(padding, 0f), client / 2 - length / 2 - 1)
        val center = client / 2 - length / 2 + endDiff / 2 - startDiff / 2
        val offset = max(pad, min(center, client - length - pad))
        return Pair(offset, abs(center - offset) < 0.01f)
    }

    /** Radix's PopperArrow: the arrow at the popup's edge facing the anchor, rotated to point at it (its triangle points
     *  down), `offset` along that edge; hidden when it cannot point at the anchor's centre. Base UI's: `position:
     *  absolute` at the offset, the app's CSS (`data-[side=…]`) does the rest. NNAnchoredPlacement.arrowStyle on iOS. */
    private fun arrowStyle(side: String, offset: Float, centered: Boolean, radix: Boolean): Map<String, Any?> {
        val vertical = side == "top" || side == "bottom"
        val style = LinkedHashMap<String, Any?>()
        style["position"] = "absolute"
        style[if (vertical) "left" else "top"] = offset.toDouble()
        if (!radix) return style
        style[when (side) { "top" -> "bottom"; "left" -> "right"; "right" -> "left"; else -> "top" }] = 0.0
        when (side) {
            "top" -> style["transform"] = "translateY(100%)"
            "right" -> { style["transformOrigin"] = "0 0"; style["transform"] = "translateY(50%) rotate(90deg) translateX(-50%)" }
            "left" -> { style["transformOrigin"] = "100% 0"; style["transform"] = "translateY(50%) rotate(-90deg) translateX(50%)" }
            else -> { style["transformOrigin"] = "center 0"; style["transform"] = "rotate(180deg)" }
        }
        if (!centered) style["visibility"] = "hidden"
        return style
    }

    private fun findTrigger(el: NNElement?, id: String): NNElement? {
        if (el == null || el.isText) return null
        if (el.props["\$nnTrigger"]?.string == id && el.box != null) return el
        for (c in el.children) findTrigger(c, id)?.let { return it }
        return null
    }

    /** An element's border box in the fixed layer's coordinates (the viewport below the status bar), CSS px. */
    internal fun rectInViewport(el: NNElement): FloatArray? {
        val box = el.box ?: return null
        var x = 0f
        var y = 0f
        var b: NNBox? = box
        var fixed = false
        while (b != null) {
            if (b === document.positioning.fixedRoot || b === document.positioning.topRoot) { fixed = true; break }
            // a sheet's content (NNSheets): where main shows it at rest
            val origin = if (b.parentBox == null) document.sheets.origin(b) else null
            if (origin != null) { x += origin[0] + b.layoutFrame[0]; y += origin[1] + b.layoutFrame[1]; fixed = true; break }
            // The trigger travels with its popup (e.g. translate(-50%, -50%)
            // on a centered dialog). Its portalled menu does not inherit that offset.
            val style = b.style
            if (b !== box && b.hasTransform && style != null && b.owner?.props["\$nnPart"]?.string == "popup") {
                val m = NNTransform.matrix(style, b.layoutFrame[2], b.layoutFrame[3], 1f)
                if (m != null) {
                    val left = x
                    x = m[0] * left + m[1] * y + m[2]
                    y = m[3] * left + m[4] * y + m[5]
                }
            }
            x += b.layoutFrame[0]
            y += b.layoutFrame[1]
            if (b !== box && b.scrollsVertically) y -= document.scrollOffset(b)
            b = b.parentBox
        }
        if (!fixed) y -= document.pageScrollTop()
        return floatArrayOf(x, y, box.layoutFrame[2], box.layoutFrame[3])
    }

    private class Placement(val x: Float, val y: Float, val side: String, val vars: Map<String, String>)

    /** The port of NNAnchoredPlacement.compute (offset, shift, flip, the other alignment, size, transform origin). */
    private fun compute(a: FloatArray, fw: Float, fh: Float, vw: Float, vh: Float, requested: String, align: String,
                        sideOffset: Float, alignOffset: Float, collisionPadding: Float): Placement {
        // Base UI's default collision padding, 5 (Radix's Popper default is 0, its Select's 10: the Radix shim's positioner passes `collisionPadding`)
        val pad = maxOf(collisionPadding, 0f)
        val wanted = when (requested) { "inline-start" -> "left"; "inline-end" -> "right"; else -> requested }
        val vertical = wanted == "top" || wanted == "bottom"
        val ax = a[0]; val ay = a[1]; val aw = a[2]; val ah = a[3]
        fun coords(side: String, al: String): Triple<Float, Float, Float> {
            var x = ax + aw / 2 - fw / 2
            var y = ay + ah / 2 - fh / 2
            when (side) {
                "top" -> y = ay - fh - sideOffset
                "bottom" -> y = ay + ah + sideOffset
                "left" -> x = ax - fw - sideOffset
                else -> x = ax + aw + sideOffset
            }
            val cross = if (al == "end") -alignOffset else alignOffset
            return if (side == "top" || side == "bottom") {
                if (al == "start") x = ax else if (al == "end") x = ax + aw - fw
                x += cross
                val s = min(max(x, pad), max(pad, vw - pad - fw))
                Triple(s, y, s - x)
            } else {
                if (al == "start") y = ay else if (al == "end") y = ay + ah - fh
                y += cross
                val s = min(max(y, pad), max(pad, vh - pad - fh))
                Triple(x, s, s - y)
            }
        }
        fun overflow(side: String, x: Float, y: Float): Float = when (side) {
            "top" -> (pad + 1 + (if (wanted == "bottom") 1 else 0)) - y
            "bottom" -> y + fh - (vh - pad - 1 - (if (wanted == "top") 1 else 0))
            "left" -> (pad + 1 + (if (wanted == "right") 1 else 0)) - x
            else -> x + fw - (vw - pad - 1 - (if (wanted == "left") 1 else 0))
        }
        val opposite = mapOf("top" to "bottom", "bottom" to "top", "left" to "right", "right" to "left")[wanted] ?: "bottom"
        var side = wanted
        var (x, y, shift) = coords(side, align)
        val main = overflow(side, x, y)
        if (main > 0) {
            val (x2, y2, s2) = coords(opposite, align)
            val other = overflow(opposite, x2, y2)
            if (other <= 0 || other < main) { side = opposite; x = x2; y = y2; shift = s2 }
        }
        var alignment = align
        if (align != "center" && abs(shift) > 0.5f) {
            val flipped = if (align == "start") "end" else "start"
            val (x3, y3, s3) = coords(side, flipped)
            if (abs(s3) < abs(shift)) { alignment = flipped; x = x3; y = y3; shift = s3 }
        }
        val availableWidth: Float
        val availableHeight: Float
        if (vertical) {
            availableWidth = vw - 2 * pad
            availableHeight = if (side == "bottom") vh - pad - y else y + fh - pad
        } else {
            availableHeight = vh - 2 * pad
            availableWidth = if (side == "right") vw - pad - x else x + fw - pad
        }
        val sideVertical = side == "top" || side == "bottom"
        val crossOrigin = if (alignment != "center" && abs(shift) <= 1) (if (alignment == "start") "0%" else "100%") else {
            val c = if (sideVertical) min(max(ax + aw / 2 - x, 0f), fw) else min(max(ay + ah / 2 - y, 0f), fh)
            "${fmt(c)}px"
        }
        val sideOrigin = if (side == "top" || side == "left") "calc(100% + ${fmt(sideOffset)}px)" else "${fmt(-sideOffset)}px"
        val vars = mapOf(
            "--transform-origin" to if (sideVertical) "$crossOrigin $sideOrigin" else "$sideOrigin $crossOrigin",
            "--anchor-width" to "${fmt(aw)}px", "--anchor-height" to "${fmt(ah)}px",
            "--available-width" to "${fmt(max(availableWidth, 0f))}px", "--available-height" to "${fmt(max(availableHeight, 0f))}px",
        )
        return Placement(Math.round(x * 2) / 2f, Math.round(y * 2) / 2f, side, vars)
    }

    private fun fmt(v: Float): String {
        val r = Math.round(v * 1000) / 1000.0
        return if (r == Math.rint(r)) r.toLong().toString() else r.toString()
    }

    companion object {
        /** NNDrawerSnap (iOS): a snap point's height, a fraction (0–1) of the viewport, px (numbers above 1, "px") or
         *  "rem" (16), clamped to the popup's and the viewport's heights; the popup moves down by its height minus it. */
        internal fun snapOffset(point: String, viewport: Float, popupHeight: Float): Float {
            val t = point.trim()
            val h = when {
                t.endsWith("px") -> t.dropLast(2).toFloatOrNull()
                t.endsWith("rem") -> t.dropLast(3).toFloatOrNull()?.let { it * 16 }
                else -> t.toDoubleOrNull()?.takeIf { it.isFinite() }?.let { if (it <= 1) (min(max(it, 0.0), 1.0) * viewport).toFloat() else it.toFloat() }
            }
            return max(0f, popupHeight - min(max(h ?: 0f, 0f), min(popupHeight, viewport)))
        }
        /** Logs open/close and outside presses (logcat next-native, debug level). */
        @JvmField var DEBUG = false
        private val FIXED = NNStyleValue.Keyword("fixed")
        private val AUTO = NNStyleValue.Keyword("auto")
        private val HELD_PARTS = listOf("backdrop", "positioner", "popup", "viewport")
        private val MODAL_DIALOGS = setOf("dialog", "alert-dialog", "drawer")
        private val MENUS = setOf("menu", "context-menu")
        /** Before the first placement: out of the page's flow, at the viewport's corner (Floating UI starts there). */
        val UNPLACED = listOf(NNDecl(NNProp.position, FIXED), NNDecl(NNProp.top, NNStyleValue.Num(0.0)), NNDecl(NNProp.left, NNStyleValue.Num(0.0)))
    }
}

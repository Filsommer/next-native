// <details> / <summary> as Chrome: the twin of ios/Runtime/DOM/NNDetails.swift (a closed details shows its summary
// only, a summary click toggles `open`, every change of `open` queues one coalesced `toggle` event, a details opening
// with a `name` closes the others of that name).

package dev.nextnative.dom

import dev.nextnative.model.NNValue
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue

/** The tag of a details' `::details-content` box (NNElement.detailsContent). */
internal const val DETAILS_CONTENT_TAG = "::details-content"

/** Whether a child of a details is its summary, or a native wrapper holding it (laid out before the ::details-content
 *  box, not in it). */
internal fun holdsSummary(c: NNElement, s: NNElement?): Boolean {
    if (s == null || c.isText) return false
    return c === s || (NNElement.WRAPPER_TAGS.contains(c.tag) && c.styleChildElements.any { it === s })
}

/** The details' `::details-content` box (NNDetails.swift syncDetailsContent; CSS Pseudo-Elements 4 §3.4, Chrome's slot,
 *  `display: block`): its body is laid out in it and inherits from it. Only while an entry of its rules styles it
 *  (NNRuleSet.generates); `display` is the UA's block unless an entry sets another; its transitions run as an element's.
 *  True when it changed (its body restyles). */
internal fun NNDocument.syncDetailsContent(details: NNElement, rules: dev.nextnative.style.NNRuleSet, s: NNComputedStyle,
                                           layoutParentDisplay: String?, containers: dev.nextnative.style.NNContainers): Boolean {
    // an entry that matches: `generates` holds every pseudo of the tag's entries, matched or not (one tag-level
    // `.menu details::details-content` rule, daisyUI 5's, is in every details' rules)
    val dcState = details.styleState.union(dev.nextnative.style.NNElementState.detailsContent)
    if (s.display == "none" || !rules.generates.contains(dev.nextnative.style.NNElementState.detailsContent) ||
        rules.entries.none { it.condition.pseudo == dev.nextnative.style.NNElementState.detailsContent &&
            it.condition.matches(env, dcState, containers) && it.selector?.matches(details) != false }) {
        val old = details.detailsContent ?: return false
        dropBox(old)
        details.detailsContent = null
        details.box?.textDirty = true
        return true
    }
    val cascaded = dev.nextnative.style.NNStyleResolver.compute(rules, table = styles, env = env, state = details.styleState, node = details,
        parent = s, layoutParentDisplay = if (s.display == "contents") layoutParentDisplay else s.display, containers = containers,
        pseudo = dev.nextnative.style.NNElementState.detailsContent)
    if (cascaded[NNProp.display] !is NNStyleValue.Keyword || cascaded.display == "inline") cascaded[NNProp.display] = NNStyleValue.Keyword("block") // the UA's
    var created = false
    val p = details.detailsContent ?: NNElement(allocateNativeId(), DETAILS_CONTENT_TAG, emptyMap(), null).also {
        it.parent = details
        details.detailsContent = it
        created = true
    }
    var painted = cascaded
    if (!layoutAnimations.isEmpty) painted = layoutAnimations.paintStyle(p, cascaded, s, env)
    val changed = p.style != painted || (!layoutAnimations.isEmpty && layoutAnimations.paintTargetChanged(p, cascaded))
    if (!created && !changed) return false
    if (changed) {
        layoutAnimations.restyle(p, if (p.box?.placement != null) p.style else null, cascaded, styles, NNLayoutAnimations.now())
        painted = if (layoutAnimations.isEmpty) cascaded else layoutAnimations.paintStyle(p, cascaded, s, env)
        p.style = painted
        markRestyled(p)
        p.box?.textDirty = true
    }
    details.box?.textDirty = true
    return true
}

/** The element whose box lays `el` out: its DOM parent, except for the body of a details with a `::details-content`
 *  box (every child but its summary), laid out in that box. The walks for "the box `el`'s inline content is in"
 *  (textOwner, lineRects, the accessibility pieces) go through it. The Swift twin: NNDetails.swift layoutParent. */
internal fun layoutParent(el: NNElement): NNElement? {
    val p = el.parent ?: return null
    val content = p.detailsContent
    return if (content != null && content !== el && !holdsSummary(el, detailsSummary(p))) content else p // (the box's own: the details)
}

/** The nearest element at or above `el` (through layoutParent) that has a box: the box its inline content is laid out in. */
internal fun boxOwner(el: NNElement): NNElement? {
    var e: NNElement? = el
    while (e != null && e.box == null) e = layoutParent(e)
    return e
}

/** `details` without the `open` attribute. */
internal fun isClosedDetails(el: NNElement): Boolean = el.tag == "details" && el.styleAttribute("open") == null

/** The details' summary: its first `summary` child (through native wrappers, as the DOM sees them). */
internal fun detailsSummary(details: NNElement): NNElement? = details.styleChildElements.firstOrNull { it.tag == "summary" } ?: details.defaultSummary

/** A details without a summary child shows the UA's (NNDetails.swift syncDefaultSummary: an anonymous `<summary>` reading
 *  "Details", styled as a summary child of it, first in its layout); kept current as the details restyles. */
internal fun NNDocument.syncDefaultSummary(details: NNElement, s: NNComputedStyle, containers: dev.nextnative.style.NNContainers, restyled: Boolean) {
    val needed = s.display != "none" && details.styleChildElements.none { it.tag == "summary" }
    if (!needed) {
        if (details.defaultSummary != null) { details.defaultSummary = null; details.box?.textDirty = true }
        return
    }
    var summary = details.defaultSummary
    if (summary == null) {
        summary = NNElement(allocateNativeId(), "summary", emptyMap(), null)
        val label = NNElement(allocateNativeId(), NNElement.TEXT_TAG, emptyMap(), "Details")
        summary.parent = details
        label.parent = summary
        summary.children.add(label)
        details.defaultSummary = summary
        details.box?.textDirty = true
    } else if (!restyled && summary.style != null) return
    val rules = styles.rules("summary", "", details.className, details.childAncestorClasses)
    val st = dev.nextnative.style.NNStyleResolver.compute(rules, table = styles, env = env, state = summary.styleState, node = summary, parent = s, containers = containers)
    summary.rules = rules
    val marker = resolveMarkerStyle(summary, rules, st, containers)
    if (summary.style == st && !marker) return
    summary.style = st
    markRestyled(summary)
    summary.box?.textDirty = true
}

/** An element in a closed details' body: a child (as the DOM sees it) other than its summary; or a child of a
 *  `content-visibility: hidden` element (CSS Contain 2 §4: its contents are skipped). Displayed as none. (NNDetails.swift) */
internal fun inClosedDetails(el: NNElement): Boolean {
    if (NNElement.WRAPPER_TAGS.contains(el.tag)) return false
    val p = el.styleParentElement ?: return false
    if (p.style?.hidesContents == true) return true
    return isClosedDetails(p) && detailsSummary(p) !== el
}

/** Whether an element's own text is skipped too: a closed details, or `content-visibility: hidden`. */
internal fun skipsContents(el: NNElement): Boolean =
    isClosedDetails(el) || el.style?.hidesContents == true || (el.tag == DETAILS_CONTENT_TAG && el.parent?.let { isClosedDetails(it) } == true)

private val INTERACTIVE = setOf("summary", "button", "input", "select", "textarea", "label")

/** The default action of a click in a summary: the details toggles (not on interactive content inside the summary). */
internal fun NNDocument.activateSummary(target: NNElement): Boolean {
    val hit = target.closest { INTERACTIVE.contains(it.tag) || (it.tag == "a" && it.href != null) } ?: return false
    if (hit.tag != "summary") return false
    val details = hit.styleParentElement ?: return false
    if (details.tag != "details" || detailsSummary(details) !== hit) return false
    setProps(details, mapOf("open" to if (isClosedDetails(details)) NNValue.Bool(true) else null))
    return true
}

/** `open` changed on a details (setProps): its body restyles, a `toggle` task is queued, a named one closes the others. */
internal fun NNDocument.detailsOpenChanged(details: NNElement) {
    val open = !isClosedDetails(details)
    for (c in details.styleChildElements) c.styleDirty = true
    if (details.detailsContent != null) details.styleDirty = true // `[open]::details-content` entries
    queueToggle(details, open)
    val name = details.props["name"]?.string
    if (!open || name.isNullOrEmpty()) return
    val stack = ArrayList<NNElement>()
    root?.let { stack.add(it) }
    while (stack.isNotEmpty()) {
        val el = stack.removeAt(stack.size - 1)
        if (el.tag == "details" && el !== details && el.props["name"]?.string == name && !isClosedDetails(el)) setProps(el, mapOf("open" to null))
        for (c in el.children) if (!c.isText) stack.add(c)
    }
}

/** Fires `toggle` at `el` (not bubbling) as a task of its own: the old state of the first change since the last event,
 *  the state when it runs as the new one (HTML's toggle task tracker). */
internal fun NNDocument.queueToggle(el: NNElement, open: Boolean) {
    if (pendingToggles.containsKey(el)) return
    pendingToggles[el] = if (open) "closed" else "open"
    schedule(Runnable {
        val old = pendingToggles.remove(el) ?: return@Runnable
        val now = if (el.tag == "details") (if (isClosedDetails(el)) "closed" else "open") else if (topLayer.isOpen(el) || (el.tag == "dialog" && el.styleAttribute("open") != null)) "open" else "closed" // show(): open, not in the layer
        dispatch("toggle", el, mapOf("oldState" to old, "newState" to now), bubbles = false)
    })
}

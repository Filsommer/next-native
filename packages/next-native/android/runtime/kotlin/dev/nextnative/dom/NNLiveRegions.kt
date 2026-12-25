// Live regions (SPEC §17.5): `aria-live="polite|assertive"`, `role="status|log"`
// (polite), `role="alert"` (assertive) and <output> (status) announce their changes, as Chrome makes TalkBack say them
// (an accessibility announcement: app/NNAccessibilityProvider.announce). After a flush that followed a mutation, while an
// accessibility service reads the screen (or a test asks), the outermost regions' parts (each child's text, name from
// content) are compared with what each had last: the parts that are new are announced (aria-relevant's default
// "additions text": a status line's new text, a log's or a toaster's new item, wherever it was inserted, a repeated text
// too: parts are counted), an
// `aria-atomic` region's whole text when it changed. A region that appears says nothing, except an alert with text and
// the sonner shim's toaster (mounted with its first toast; sonner's own region is always there). While `aria-busy` is
// true on a region or around it, its changes wait: it keeps what it had before, and when the attribute clears what
// changed since is said at once (Chrome). The
// twin of ios/Runtime/DOM/NNLiveRegions.swift (lockstep). nn-core.

package dev.nextnative.dom

object NNLiveRegions {
    /** `polite`, `assertive`, or null (not a live region, or `aria-live="off"`). */
    fun politeness(el: NNElement): String? {
        el.props["aria-live"]?.string?.lowercase()?.let { return if (it == "polite" || it == "assertive") it else null }
        val role = el.props["role"]?.string?.split(' ')?.firstOrNull()?.lowercase() ?: if (el.tag == "output") "status" else ""
        return when (role) { "status", "log" -> "polite"; "alert" -> "assertive"; else -> null }
    }

    /** Tests turn announcements on without TalkBack (automation `focus`). */
    @Volatile @JvmStatic var forced = false
    /** What was announced (automation `focus` reads it). */
    @JvmStatic val log = java.util.concurrent.CopyOnWriteArrayList<String>()

    /** End of a flush: the regions' changes since the last check, announced. `active`: a service reads the screen. */
    fun update(document: NNDocument, active: Boolean) {
        if (document.mutations == document.liveMutations || !(active || forced)) return
        val root = document.root ?: return
        val first = document.liveMutations == -1
        document.liveMutations = document.mutations
        val seen = HashMap<NNElement, String>()
        fun walk(el: NNElement, around: Boolean) {
            if (el.isText) return
            val busy = around || NNAccessibility.isTrue(el.props["aria-busy"])
            val politeness = politeness(el)
            if (politeness != null) {
                val text = parts(el, document).joinToString("\n")
                val old = document.liveRegions[el]
                if (busy) { seen[el] = old ?: text; return } // held: compared with what it had before, once not busy
                seen[el] = text
                announcement(old, text, NNAccessibility.isTrue(el.props["aria-atomic"]), politeness == "assertive" && el.props["aria-live"] == null || el.tag == "nn-toaster", first)?.let {
                    announce(document, it, politeness == "assertive")
                }
                return // the outermost region speaks for what is inside it
            }
            for (c in el.children) walk(c, busy)
        }
        walk(root, false)
        document.liveRegions.clear()
        document.liveRegions.putAll(seen)
    }

    /** A region's parts: each rendered child's text (a text run, an element's name from content), in order. */
    fun parts(el: NNElement, document: NNDocument): List<String> {
        // a toaster's own box is `display: none` (its cards are laid out by NNToasts): its cards count
        if (el.tag != "nn-toaster" && NNAccessibility.isExcluded(el)) return emptyList()
        val toaster = el.tag == "nn-toaster" // its cards are laid out apart (no page styles): their text
        return el.flowChildren.mapNotNull { c ->
            if (toaster) return@mapNotNull NNAccessibility.collapse(c.textContent).ifEmpty { null }
            if (!c.isText && NNAccessibility.isExcluded(c)) return@mapNotNull null
            val t = NNAccessibility.collapse(if (c.isText) c.text ?: "" else NNAccessibility.textAlternative(c, document, false))
            t.ifEmpty { null }
        }
    }

    /** What a region's change says (parts joined by newlines): nothing when unchanged or empty; the new parts, or the
     *  whole text of an atomic region. */
    fun announcement(old: String?, new: String, atomic: Boolean, alert: Boolean, first: Boolean): String? {
        if (new.isEmpty() || old == new) return null
        val whole = new.replace('\n', ' ')
        if (old == null) return if (alert && !first) whole else null // a new region: only an alert speaks
        if (atomic) return whole
        // counted, not a set: a second "Copied" toast or a log's repeated line is an addition too (Chrome announces each node)
        val had = HashMap<String, Int>()
        for (p in old.split('\n')) had[p] = (had[p] ?: 0) + 1
        return new.split('\n').filter { p ->
            val n = had[p] ?: 0
            if (n > 0) had[p] = n - 1
            n == 0
        }.joinToString(" ").ifEmpty { null }
    }

    private fun announce(document: NNDocument, text: String, assertive: Boolean) {
        log.add((if (assertive) "assertive: " else "polite: ") + text)
        document.onAnnounce?.invoke(text, assertive)
    }
}

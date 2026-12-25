// A re-render of the same screen applied as a patch (phase C): the new payload is built into a detached element tree,
// then compared with the mounted one, children paired by key as React pairs them (a pending boundary's fallback never with
// its content). What is the same stays as it is (elements, styles, boxes, views, decoded
// pictures, a list's built rows, islands and their React state); an element whose server props changed gets those
// changes only (a prop the user or a script set and the server did not change stays: `renderedProps`, as React diffs
// its own props, not the DOM's);
// a subtree that differs is replaced. On the phone the launch screen's refresh (a prerendered shell completed by the
// server) rendered the whole 1,596-box Shop home again for one cart badge: +51 MiB, +2.9 s CPU.
//
// A mounted island with new data props updates in place. Changed server content needs a new placeholder:
// `parkIsland` parks the mounted one, which the new placeholder adopts (as in a full render). A
// refresh that would remove a mounted island, or replace a subtree holding one, is not patched (the full render parks
// and adopts them all). Islands in replaced subtrees (a dynamic hole filled with a client component) and the new
// placeholders are returned for mounting. An override (`nn-override`, render/NNOverride) of the same module stays with its
// view, which gets the new props; a replaced subtree's overrides hand their views to the new subtree's (NNOverride.reuse).

package dev.nextnative.dom

import dev.nextnative.model.NNNode
import dev.nextnative.model.NNValue

class NNTreePatch(private val document: NNDocument, private val parkIsland: (NNElement) -> Unit = {}) {
    /** Outermost placeholders to mount or update after the patch. */
    val addedIslands = ArrayList<NNElement>()
    var keptElements = 0
        private set
    var replacedSubtrees = 0
        private set
    var restyledElements = 0
        private set
    /** Why `patch` returned false (the log line of the full render it leaves to the caller). */
    var refusal: String? = null
        private set

    private sealed class Change {
        class Replace(val old: NNElement, val new: NNElement) : Change()
        /** The children between a common head and tail differ in number: those of `parent` become `new` (before
         *  `before`, the first child of the tail, or at the end). */
        class Range(val parent: NNElement, val old: List<NNElement>, val new: List<NNElement>, val before: NNElement?) : Change()
        class Props(val old: NNElement, val new: NNElement) : Change()
        /** The same client component with other props or server children. */
        class Island(val old: NNElement, val new: NNElement) : Change()
    }

    private val changes = ArrayList<Change>()

    /** Patches the tree under `old` (mounted) to `new` (built by NNTreeRenderer into the same document, detached).
     *  False when it cannot: then nothing changed, and the caller renders the new tree in full. Either way `new`'s
     *  leftover elements are the caller's to forget. */
    fun patch(old: NNElement, new: NNElement): Boolean {
        if (!sameKind(old, new)) { refusal = "another root"; return false }
        plan(old, new)
        for (c in changes) {
            // a mounted island would go away: the full render keeps its state (park/adopt)
            val removesIsland = when (c) {
                is Change.Replace -> containsIsland(c.old, includeSelf = true)
                is Change.Range -> c.old.any { containsIsland(it, includeSelf = true) }
                is Change.Props, is Change.Island -> false
            }
            if (removesIsland) {
                refusal = "a mounted client component would go: " + when (c) {
                    is Change.Replace -> "<${c.old.tag}> ${c.old.island?.client?.id ?: ""} -> <${c.new.tag}> ${c.new.island?.client?.id ?: ""}"
                    is Change.Range -> "${c.old.size} children of <${c.parent.tag}> -> ${c.new.size}"
                    else -> ""
                }
                return false
            }
        }
        for (c in changes) when (c) {
            is Change.Props -> {
                document.setProps(c.old, propChanges(rendered(c.old), c.new.props))
                c.old.renderedProps = if (c.old.props == c.new.props) null else c.new.props // what the user / a script set stays theirs
                restyledElements++
            }
            is Change.Island -> {
                val parent = c.old.parent ?: continue
                if (updatesInPlace(c.old, c.new)) {
                    document.setIsland(c.new.island, c.old)
                    addedIslands.add(c.old)
                    keptElements++
                    continue
                }
                parkIsland(c.old) // its JS content waits for the new placeholder (NNIslandScreen.adopt)
                document.insert(c.new, parent, c.old)
                document.remove(c.old)
                addedIslands.add(c.new)
                replacedSubtrees++
            }
            is Change.Replace -> {
                val parent = c.old.parent ?: continue
                dev.nextnative.render.NNOverride.reuse(listOf(c.old), listOf(c.new)) // overrides in it keep their views
                document.insert(c.new, parent, c.old)
                document.remove(c.old)
                collectIslands(c.new)
                replacedSubtrees++
            }
            is Change.Range -> {
                dev.nextnative.render.NNOverride.reuse(c.old, c.new)
                for (x in c.new) { document.insert(x, c.parent, c.before); collectIslands(x) }
                for (x in c.old) document.remove(x)
                replacedSubtrees++
            }
        }
        return true
    }

    private fun plan(old: NNElement, new: NNElement) {
        old.override?.let { o -> // the same override (sameKind): its view stays and gets the new props (iOS: update(props:))
            val ref = new.island ?: return
            document.setIsland(ref, old)
            o.update(dev.nextnative.modules.NNProps(ref.props))
            keptElements++
            return
        }
        // equal (sameKind): JS or the list owns the inside (a list of the container's own elements is patched as they are)
        if (old.island != null || old.virtual?.hasServerRows == true) { keptElements++; return }
        if (old.isText) { keptElements++; return }
        if (rendered(old) != new.props) changes.add(Change.Props(old, new)) else keptElements++
        val oc = ArrayList(old.children)
        val nc = ArrayList(new.children)
        if (oc.size == nc.size && oc.indices.all { oc[it].key == nc[it].key }) {
            for (i in oc.indices) pair(oc[i], nc[i])
            return
        }
        if (oc.any { it.key != null } || nc.any { it.key != null }) return planKeyed(old, oc, nc)
        // another number of children (a Suspense hole: a fallback of one element became content of three): the common head
        // and tail stay, the middle is replaced
        var head = 0
        while (head < oc.size && head < nc.size && sameKind(oc[head], nc[head])) head++
        var tail = 0
        while (tail < oc.size - head && tail < nc.size - head && sameKind(oc[oc.size - 1 - tail], nc[nc.size - 1 - tail])) tail++
        for (i in 0 until head) plan(oc[i], nc[i])
        for (k in 0 until tail) plan(oc[oc.size - 1 - k], nc[nc.size - 1 - k])
        changes.add(Change.Range(old, oc.subList(head, oc.size - tail).toList(), nc.subList(head, nc.size - tail).toList(),
            if (tail > 0) oc[oc.size - tail] else null))
    }

    private fun pair(o: NNElement, n: NNElement) = when {
        sameKind(o, n) -> plan(o, n)
        sameIslandModule(o, n) -> changes.add(Change.Island(o, n))
        else -> changes.add(Change.Replace(o, n))
    }

    /** Keyed children (React pairs them by key; a pending boundary's fallback is keyed apart from its content): each new
     *  child stays the old child of its key (an unkeyed one the next old unkeyed one) while they come in order; what lies
     *  between them is replaced. A new first, middle or last item is inserted, the others stay as they are; an item that
     *  moved before others is built anew (its state lost, not given to another item: docs/LIMITS.md). iOS: planKeyed. */
    private fun planKeyed(parent: NNElement, oc: List<NNElement>, nc: List<NNElement>) {
        val at = HashMap<String, Int>()
        for (i in oc.indices) oc[i].key?.let { at[it] = i }
        var o0 = 0
        var n0 = 0
        for (j in nc.indices) {
            val n = nc[j]
            val i = n.key?.let { at[it] } ?: (if (n.key == null && o0 < oc.size && oc[o0].key == null) o0 else null) ?: continue
            if (i < o0 || !(sameKind(oc[i], n) || sameIslandModule(oc[i], n))) continue
            if (o0 < i || n0 < j) changes.add(Change.Range(parent, oc.subList(o0, i).toList(), nc.subList(n0, j).toList(), oc[i]))
            pair(oc[i], n)
            o0 = i + 1
            n0 = j + 1
        }
        if (o0 < oc.size || n0 < nc.size) changes.add(Change.Range(parent, oc.subList(o0, oc.size).toList(), nc.subList(n0, nc.size).toList(), null))
    }

    private fun sameIslandModule(a: NNElement, b: NNElement): Boolean {
        val ia = a.island ?: return false
        val ib = b.island ?: return false
        return a.tag == b.tag && a.key == b.key && ia.client == ib.client
    }

    /** Keep JS children attached through layout and the JS update (Swift updatesInPlace). Server elements
     *  passed as children or props still need the slot handoff. */
    private fun updatesInPlace(old: NNElement, new: NNElement): Boolean {
        val a = old.island ?: return false
        val b = new.island ?: return false
        if (old.tag != "nn-island" || a.children.isNotEmpty() || b.children.isNotEmpty() ||
            (old.children.firstOrNull()?.id ?: 0) <= 0) return false
        fun hasNodes(value: NNValue): Boolean = when (value) {
            is NNValue.Nodes -> true
            is NNValue.Arr -> value.items.any { hasNodes(it) }
            is NNValue.Obj -> value.members.values.any { hasNodes(it) }
            else -> false
        }
        return a.props.values.none { hasNodes(it) } && b.props.values.none { hasNodes(it) }
    }

    /** Can `old` stay and become `new` by a props update (or as it is)? Keys must be equal, text and islands too, lists must
     *  hold the same rows. */
    private fun sameKind(a: NNElement, b: NNElement): Boolean {
        if (a.tag != b.tag || a.isText != b.isText || a.key != b.key) return false
        if (a.isText) return a.text == b.text
        if (a.isClientLink != b.isClientLink || a.isHidden != b.isHidden) return false
        val ia = a.island
        val ib = b.island
        if ((ia == null) != (ib == null)) return false
        if (ia != null && ib != null && (ia.client != ib.client || a.override == null && (ia.props != ib.props || ia.children != ib.children))) return false
        // (a list of elements is found by the mounted tree's flush, never in the new tree: its children compare as any)
        val va = a.virtual?.takeIf { it.hasServerRows }
        val vb = b.virtual?.takeIf { it.hasServerRows }
        if ((va == null) != (vb == null)) return false
        if (va != null && vb != null && (rendered(a) != b.props || !va.sameRows(vb))) return false
        return true
    }

    /** The props the server last rendered on `el`: what a patch compares (setProps keeps them once anything else changes
     *  the element: the user opening a <details>, a script's class; React diffs its own props, not the DOM's). */
    private fun rendered(el: NNElement): Map<String, dev.nextnative.model.NNValue> = el.renderedProps ?: el.props

    private fun propChanges(old: Map<String, dev.nextnative.model.NNValue>, new: Map<String, dev.nextnative.model.NNValue>): Map<String, dev.nextnative.model.NNValue?> {
        val out = LinkedHashMap<String, dev.nextnative.model.NNValue?>()
        for ((k, v) in new) if (old[k] != v) out[k] = v
        for (k in old.keys) if (!new.containsKey(k)) out[k] = null
        return out
    }

    private fun containsIsland(el: NNElement, includeSelf: Boolean): Boolean {
        if (el.override != null) return false // a native view, no JS state
        if (includeSelf && el.island != null) return true
        return el.children.any { containsIsland(it, true) }
    }

    private fun collectIslands(el: NNElement) {
        if (el.override != null) return
        if (el.island != null) { addedIslands.add(el); return }
        for (c in el.children) collectIslands(c)
    }

    companion object {
        /** The key of the elements a pending boundary's fallback rendered (NNTreeRenderer): never paired with its
         *  content's. iOS: fallbackKey. */
        const val FALLBACK_KEY = "\u0001fallback "
        /** Rows compared node by node at most (a longer list that changed is replaced whole). */
        const val MAX_COMPARED_ROWS = 2000
    }
}

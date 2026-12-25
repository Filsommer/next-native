package dev.nextnative.style

import java.lang.ref.ReferenceQueue
import java.lang.ref.WeakReference

/** One object for equal computed styles of elements under the same custom properties (inheritedVars built the same way,
 *  NNVarChain.same: comparing the contents of two theme-sized chains would copy them), as Blink and WebKit share styles: about a third of a
 *  page's styles are distinct (radix-themes /sink: 7 847 of 25 972) and each holds an ~850-byte value array
 *  (android-heap-per-box). A style is not changed once an element has it (adjustments and animated values write
 *  copies). Entries are weak: a style no element uses any more leaves the table. The twin of iOS's NNSharedStyles. */
internal class NNSharedStyles {
    private val queue = ReferenceQueue<NNComputedStyle>()
    private val table = HashMap<Any, Entry>()

    private class Entry(s: NNComputedStyle, queue: ReferenceQueue<NNComputedStyle>) : WeakReference<NNComputedStyle>(s, queue) {
        val hash = hash(s)
        override fun hashCode(): Int = hash // equals: identity (a cleared entry is removed by itself)
    }

    /** A lookup key (not a weak reference: one per lookup). */
    private class Probe(val s: NNComputedStyle) {
        val hash = hash(s)
        override fun hashCode(): Int = hash
        override fun equals(other: Any?): Boolean {
            val t = (other as? Entry)?.get() ?: return false
            return NNVarChain.same(t.inheritedVars, s.inheritedVars) && t == s
        }
    }

    fun share(s: NNComputedStyle): NNComputedStyle {
        while (true) table.remove(queue.poll() ?: break)
        table[Probe(s)]?.get()?.let { return it }
        val e = Entry(s, queue)
        table[e] = e
        return s
    }

    companion object {
        private fun hash(s: NNComputedStyle): Int = s.hashCode() * 31 + NNVarChain.shapeHash(s.inheritedVars)
    }
}

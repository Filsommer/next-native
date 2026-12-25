// Port of ios/Runtime/Style/NNCounters.swift (lockstep). CSS counters (CSS Lists 3 §4), the pure part (the document's
// pass: NNDocument.updateCounters): `counter-reset`, `counter-increment` and `counter-set`, inherited in tree order, and
// the implicit `list-item` counter (an `ol`/`ul`/`menu` resets it, `<ol start reversed>` included; a list item increments
// it, by -1 in a reversed `ol`; `<li value>` sets it). Evaluated after the styles are resolved, over the whole tree, in
// documents that use counters (NNStyleTable.usesCounters, or an inline counter property): the ::before/::after `content`
// (counter(), counters()) and the list items' markers (listOrdinal, dom/NNListMarker) take their values. Elements without a box (`display: none`)
// neither change nor carry counters; ::before is the element's first child and ::after its last. Style containment
// (CSS Contain 2 §3.3) seals the counters an element's subtree inherits: changing one there creates a new counter, which
// does not leave the subtree.

package dev.nextnative.style

import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow

/** `creator`: the element (or pseudo-element) that created it; `creatorParent`: that element's parent (a later
 *  sibling's reset replaces it). `sealed`: inherited into an element with style containment, read-only inside it (an
 *  increment or a set there creates a new counter, CSS Contain 2 §3.3). */
internal class NNCounter(val name: String, val creator: Any, val creatorParent: Any?, var value: Long, var sealed: Boolean = false) {
    fun copy() = NNCounter(name, creator, creatorParent, value, sealed)
}

internal object NNCounters {
    /** `name [integer]` pairs of a counter property's computed value (`none`: none); `byDefault` when the integer is omitted. */
    fun pairs(v: NNStyleValue?, byDefault: Long): List<Pair<String, Long>> {
        val text = (v as? NNStyleValue.Keyword)?.value ?: return emptyList()
        if (text == "none") return emptyList()
        val out = ArrayList<Pair<String, Long>>()
        for (w in NNSwift.split(text, ' ')) {
            val n = NNSwift.int(w)
            if (n != null && out.isNotEmpty()) out[out.size - 1] = out.last().first to clamp(n)
            else if (isName(w)) out.add(w to byDefault)
            else return emptyList() // not a <custom-ident> (`- -` from `var(--dash)-`): the declaration is invalid
        }
        return out
    }

    /** An identifier: a letter, `_` or non-ASCII first, or `-` then one of those or `-` (CSS Syntax 3 §4.3.9; NNCounters.swift). */
    private fun isName(w: String): Boolean {
        fun start(c: Char) = c.isLetter() || c == '_' || c.code > 127
        val f = w.firstOrNull() ?: return false
        if (f == '-') return w.getOrNull(1)?.let { start(it) || it == '-' } ?: false
        return start(f)
    }

    /** Counter values are 32-bit integers in browsers (Chrome clamps). */
    fun clamp(n: Long): Long = minOf(maxOf(n, Int.MIN_VALUE.toLong()), Int.MAX_VALUE.toLong())

    /** An `<ol start>` / `<li value>` attribute as HTML's rules for parsing integers read it (HTML §2.3.4.1, as Chrome:
     *  leading whitespace, a sign, the leading digits; null when none or out of the 32-bit range, which the list then
     *  ignores: `ol.start` stays 1). A number prop is the text React writes (`String(n)`: `2.5` → 2, `1e21` → "1e+21"). */
    fun htmlInteger(v: NNValue?): Long? {
        if (v is NNValue.Number) {
            val n = v.value
            if (!n.isFinite()) return null // "NaN", "Infinity"
            val m = kotlin.math.truncate(if (abs(n) >= 1e21) n / 10.0.pow(floor(log10(abs(n)))) else n)
            return if (abs(m) <= Int.MAX_VALUE.toDouble() || m == Int.MIN_VALUE.toDouble()) m.toLong() else null
        }
        val s = (v as? NNValue.Str)?.value ?: return null
        var i = 0
        while (i < s.length && s[i] in " \t\n\r\u000C") i++
        var sign = 1L
        if (i < s.length && (s[i] == '-' || s[i] == '+')) { if (s[i] == '-') sign = -1L; i++ }
        val start = i
        while (i < s.length && s[i] in '0'..'9') i++
        if (i == start) return null
        val digits = s.substring(start, i).trimStart('0')
        if (digits.length > 10) return null
        val n = (if (digits.isEmpty()) 0L else digits.toLong()) * sign
        return if (n == clamp(n)) n else null
    }

    /** Whether a `content` value reads counters. */
    fun reads(content: NNStyleValue?): Boolean {
        val parts = (content as? NNStyleValue.Lst)?.items ?: return false
        return parts.any { val k = (it as? NNStyleValue.Lst)?.items?.firstOrNull()?.keyword; k == "counter" || k == "counters" }
    }

    /** The element's counters set (CSS Lists 3 §4.4.1): its parent's, the counters of its preceding sibling it does not
     *  have yet (a counter of the name it has only sealed included: one its sibling created in the contained subtree),
     *  and the values of the element immediately preceding it in tree order. */
    fun inherit(parent: List<NNCounter>, sibling: List<NNCounter>?, preceding: List<NNCounter>): MutableList<NNCounter> {
        val set = parent.mapTo(ArrayList()) { it.copy() }
        for (c in sibling ?: emptyList()) if (!c.sealed && set.lastOrNull { it.name == c.name }?.sealed != false) set.add(c.copy())
        for (c in set) preceding.lastOrNull { it.name == c.name && it.creator === c.creator }?.let { c.value = it.value }
        return set
    }

    /** A new counter on the element (§4.4.2): it replaces the innermost one of that name when the element or a previous
     *  sibling created that one. */
    fun instantiate(name: String, value: Long, creator: Any, parent: Any?, set: MutableList<NNCounter>) {
        val i = set.indexOfLast { it.name == name }
        if (i >= 0 && (set[i].creator === creator || (parent != null && set[i].creatorParent === parent))) set.removeAt(i)
        set.add(NNCounter(name, creator, parent, value))
    }

    /** Reset, then increment, then set (a counter an increment or set names that the element does not have is
     *  instantiated at 0 first). `list*`: the implicit list-item changes of an HTML list element or list item. */
    fun apply(s: NNComputedStyle, listReset: Long?, listIncrement: Long?, listSet: Long?, creator: Any, parent: Any?, set: MutableList<NNCounter>) {
        val resets = pairs(s[NNProp.counterReset], 0L).toMutableList()
        val increments = pairs(s[NNProp.counterIncrement], 1L).toMutableList()
        val sets = pairs(s[NNProp.counterSet], 0L).toMutableList()
        if (listReset != null && resets.none { it.first == "list-item" }) resets.add("list-item" to listReset)
        if (listIncrement != null && increments.none { it.first == "list-item" }) increments.add("list-item" to listIncrement)
        if (listSet != null && sets.none { it.first == "list-item" }) sets.add("list-item" to listSet)
        for ((name, value) in resets) instantiate(name, value, creator, parent, set)
        for ((name, value) in increments) {
            if (set.lastOrNull { it.name == name }?.sealed != false) instantiate(name, 0L, creator, parent, set)
            val c = set.last { it.name == name }
            // an increment past the 32-bit range is not applied (Blink: the value stays at the last one in range)
            if (c.value + value == clamp(c.value + value)) c.value += value
        }
        for ((name, value) in sets) {
            if (set.lastOrNull { it.name == name }?.sealed != false) instantiate(name, 0L, creator, parent, set)
            set.last { it.name == name }.value = value
        }
    }
}

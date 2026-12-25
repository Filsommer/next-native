// Generated content (CSS Pseudo-Elements 4, CSS Generated Content 3), the port of ios/Runtime/DOM/NNGeneratedContent.swift:
// an element's `::before` and `::after` boxes. Their styles come from the element's entries with the `before` / `after`
// atom only (NNStyleResolver `pseudo`), with the element's style as the parent; a box exists while `content` is not
// none/normal. They are elements of their own (tag "::before"/"::after", parent = the originating element, never in its
// `children`), laid out as its first and last child like Blink (NNElement.flowChildren); NNDocument.resolvePseudos keeps
// them current when the element restyles. Only rule sets with such an entry setting `content` (NNRuleSet.generates) pay.

package dev.nextnative.dom

import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNCounter
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNQuotes

internal object NNGeneratedContent {
    /** Whether a ::before/::after with this computed style has a box: `content` is not none/normal (CSS: `normal`
     *  computes to `none` on these) and it is displayed. */
    fun generates(s: NNComputedStyle): Boolean {
        val k = (s[NNProp.content] as? NNStyleValue.Keyword)?.value
        if (k == "none" || k == "normal") return false
        return s.display != "none"
    }

    /** The text of `content` for the element `el`: strings, `attr(name)` (empty when absent), the open/close marks of
     *  `quotes` (outermost pair), counters from the pseudo-element's counters set (NNCounters; without one, 1). */
    fun text(content: NNStyleValue, el: NNElement, s: NNComputedStyle, counters: List<NNCounter>? = null, depth: Int = 0): String {
        val d = intArrayOf(depth)
        return when (content) {
            is NNStyleValue.Keyword -> unquote(content.value) ?: part(content, el, s, counters, d)
            is NNStyleValue.Lst -> content.items.joinToString("") { part(it, el, s, counters, d) }
            else -> ""
        }
    }

    /** The quote depth after `content` (CSS Generated Content 3 §2.2: open-quote and no-open-quote increment it after
     *  their mark, close-quote and no-close-quote decrement it before theirs; never below 0). */
    fun quoteDepth(content: NNStyleValue, from: Int): Int {
        var d = from
        for (p in (content as? NNStyleValue.Lst)?.items ?: listOf(content)) {
            val k = (p as? NNStyleValue.Keyword)?.value ?: continue
            if (k == "open-quote" || k == "no-open-quote") d++ else if (k == "close-quote" || k == "no-close-quote") d = maxOf(0, d - 1)
        }
        return d
    }

    /** Whether `content` has quote parts (the document then counts the quote depth: NNDocument.updateQuotes). */
    fun readsQuotes(content: NNStyleValue): Boolean =
        ((content as? NNStyleValue.Lst)?.items ?: listOf(content)).any { (it as? NNStyleValue.Keyword)?.value?.endsWith("-quote") == true }

    /** A piece of `content` (NNGeneratedContent.swift Segment): text, or an image (`url()`: an anonymous inline replaced
     *  element at its natural size). */
    sealed class Segment {
        data class Text(val text: String) : Segment()
        data class Image(val url: String) : Segment()
    }

    /** The `url()` of a content part (`["url", address]`), else null. */
    fun url(p: NNStyleValue): String? {
        val f = (p as? NNStyleValue.Lst)?.items ?: return null
        return if (f.size == 2 && f[0].keyword == "url") f[1].keyword else null
    }

    /** Whether `content` has an image part: its pseudo-element then gets image children (`segments`). */
    fun hasImages(content: NNStyleValue): Boolean = (content as? NNStyleValue.Lst)?.items?.any { url(it) != null } == true

    /** `content` as text runs and images, in order. */
    fun segments(content: NNStyleValue, el: NNElement, s: NNComputedStyle, counters: List<NNCounter>? = null, depth: Int = 0): List<Segment> {
        val out = ArrayList<Segment>()
        val d = intArrayOf(depth)
        for (p in (content as? NNStyleValue.Lst)?.items ?: listOf(content)) {
            val u = url(p)
            if (u != null) { out.add(Segment.Image(u)); continue }
            val t = part(p, el, s, counters, d)
            if (t.isEmpty()) continue
            val last = out.lastOrNull()
            if (last is Segment.Text) out[out.size - 1] = Segment.Text(last.text + t) else out.add(Segment.Text(t))
        }
        return out
    }

    private fun part(p: NNStyleValue, el: NNElement, s: NNComputedStyle, counters: List<NNCounter>?, depth: IntArray): String {
        if (url(p) != null) return "" // an image (`segments`)
        when (p) {
            is NNStyleValue.Keyword -> {
                unquote(p.value)?.let { return it }
                return when (p.value) {
                    "open-quote" -> (NNQuotes.marks(s, depth[0])?.first ?: "").also { depth[0]++ }
                    "no-open-quote" -> { depth[0]++; "" }
                    "close-quote", "no-close-quote" -> {
                        if (depth[0] == 0) return "" // a close-quote at depth 0 is not drawn (§2.2)
                        depth[0]--
                        if (p.value == "close-quote") NNQuotes.marks(s, depth[0])?.second ?: "" else ""
                    }
                    else -> ""
                }
            }
            is NNStyleValue.Lst -> {
                val f = p.items
                val name = f.firstOrNull()?.keyword ?: return ""
                val arg = f.getOrNull(1)?.keyword ?: return ""
                return when (name) {
                    // `attr(name, "fallback")`: the fallback when the attribute is absent (CSS Values 5 §7.7)
                    "attr" -> el.declarationAttribute(arg, forContent = true) ?: f.getOrNull(2)?.keyword?.let { unquote(it) } ?: ""
                    "counter", "counters" -> {
                        val style = f.last().keyword ?: "decimal"
                        if (counters == null) return counter(style, 1)
                        val values = counters.filter { it.name == arg }.map { it.value.toInt() }
                        val format = { n: Int -> if (style == "none") "" else counter(style, n) }
                        if (name == "counter") format(values.lastOrNull() ?: 0)
                        else values.joinToString(if (f.size >= 3) f[2].keyword?.let { unquote(it) } ?: "" else "") { format(it) }
                    }
                    else -> ""
                }
            }
            else -> return ""
        }
    }

    /** A string the converter kept JSON-quoted (`"\"→ \""`), else null. */
    private fun unquote(k: String): String? {
        if (!k.startsWith("\"")) return null
        return (NNCSSText.tokenize(k).firstOrNull()?.firstOrNull() as? NNCSSText.Token.Str)?.text
    }

    /** Whether an entry for `pseudo` applies to `el` (NNGeneratedContent.swift `styles`): only then has the element a
     *  ::first-line / ::first-letter of its own, which stops the search up its ancestors. */
    fun styles(rules: dev.nextnative.style.NNRuleSet, pseudo: dev.nextnative.style.NNElementState, el: NNElement,
               env: dev.nextnative.style.NNStyleEnv, containers: dev.nextnative.style.NNContainers): Boolean {
        val state = el.styleState.union(pseudo)
        return rules.entries.any { e -> e.condition.pseudo == pseudo && e.condition.matches(env, state, containers) && (e.selector?.matches(el) ?: true) }
    }

    /** A counter value in a predefined counter style (NNListMarker.counter). */
    fun counter(type: String, n: Int): String = NNListMarker.counter(type, n)
}

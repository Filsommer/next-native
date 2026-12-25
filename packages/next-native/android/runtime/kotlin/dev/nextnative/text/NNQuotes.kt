package dev.nextnative.text

import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp

/** The open and close marks of a quote at nesting depth `depth` (CSS Generated Content 3 §2.2): `quotes` pairs (the last
 *  pair repeats), English curly quotes for `auto` (Chrome's for `lang=en`: “ ” then ‘ ’ repeating), none for `none`.
 *  Pure Kotlin so the JVM harness checks it; the Swift twin is NNInlineContent.quotes(_:depth:). */
object NNQuotes {
    fun marks(s: NNComputedStyle, depth: Int): Pair<String, String>? {
        val q = s[NNProp.quotes]
        if (q.keyword == "none") return null
        val marks = q.list?.mapNotNull { it.keyword }
        if (marks != null && marks.size >= 2) {
            val pair = minOf(depth, marks.size / 2 - 1) * 2
            return Pair(marks[pair], marks[pair + 1])
        }
        return if (depth == 0) Pair("\u201C", "\u201D") else Pair("\u2018", "\u2019")
    }
}

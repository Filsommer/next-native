// Port of ios/Runtime/Style/NNSelector.swift (lockstep:).
// Structural conditions of style entries (the 4th entry field, styles.md §4; built by the converter's selectors.ts):
// attributes (ids are `[id=x]`), :first-child/:last-child/:only-child/:nth-child()/:nth-last-child(), the `-of-type`
// forms, `:nth-child(An+B of S)`, :empty, :root, :lang(), :not(S), a chain of relations to other elements
// (`.group:hover *`, `.peer[data-on] ~ *`, `.space-y-2 > *`, `.a > .b .c`) and :has() (several, on the subject or on a
// related element: `.group/alert:has(>svg) *`). Matched against any element exposing NNStyleNode.

package dev.nextnative.style

import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNSwift

/** An element's index among its parent's style children and their count. */
data class NNSiblingPosition(val index: Int, val count: Int)

/** What selector matching needs from an element (the DOM element in the app, test nodes in android/tests). */
interface NNStyleNode {
    val styleTag: String
    fun hasClass(name: String): Boolean
    /** Attribute value as the DOM would serialize it (`data-on={true}` → "true"), null when absent. */
    fun styleAttribute(name: String): String?
    val styleState: NNElementState
    /** Parent element for selectors: native wrappers (`nn-island`…) are transparent. */
    val styleParent: NNStyleNode?
    /** Element children for selectors (text nodes excluded, native wrappers flattened). */
    val styleChildren: List<NNStyleNode>
    /** Index among the parent's style children and their count, when the parent knows them without the children
     *  existing (rows of a virtual list: only those near the viewport are built); null to count `styleChildren`. */
    val styleSiblingPosition: NNSiblingPosition? get() = null
    /** `:empty`: no element children and no text. */
    val styleIsEmpty: Boolean get() = styleChildren.isEmpty()
    /** Which element this is (nodes standing for one element, a `<use>` instance's, are the same node). */
    val styleIdentity: Any get() = this
    /** `:dir()`: the element's own direction (`dir` ltr or rtl; dir=auto's and <bdi>'s from their text), null to take
     *  its parent's (without a document's text, dir=auto counts as ltr). */
    val styleDirection: String? get() = when (styleAttribute("dir")?.lowercase()) { "rtl" -> "rtl"; "ltr", "auto" -> "ltr"; else -> null }
    /** A web island's stand-in (`nn-web`): its page's answers to the table's island queries (`q`), by query: bits
     *  NNSelector.ISLAND_ANY / ROOT / FIRST / LAST; null for other elements, and for an island before its page answered
     *  (it then matches as the element it is natively). */
    val styleIslandQueries: Map<String, Int>? get() = null
}

internal class NNSelector(json: Map<String, Any?>) {
    class Compound(json: Map<String, Any?>) {
        /** `Nth`: An+B among the siblings (`fromEnd`: counted from the last; `ofType`: only those of the element's tag). */
        sealed class Pseudo {
            class Nth(val a: Long, val b: Long, val fromEnd: Boolean, val ofType: Boolean) : Pseudo()
            class Only(val ofType: Boolean) : Pseudo()
            object Empty : Pseudo()
            object Root : Pseudo()
            object Link : Pseudo()
            class Lang(val ranges: List<String>) : Pseudo()
            class Dir(val rtl: Boolean) : Pseudo()
        }

        /** `ci`: the value compares ASCII case-insensitively (`[type=a i]`; `value` is lowercased). */
        class Attribute(val name: String, val op: String?, val value: String?, val negated: Boolean, val ci: Boolean)
        class NthOf(val a: Long, val b: Long, val fromEnd: Boolean, val negated: Boolean, val of: List<Compound>)

        val classes: List<String> = NNJSON.asStringList(json["c"]) ?: emptyList()
        val tag: String? = json["t"] as? String
        val states: NNElementState = (NNJSON.asStringList(json["s"]) ?: emptyList())
            .fold(NNElementState.none) { acc, s -> acc.union(NNElementState.byName[s] ?: NNElementState.none) }
        /** States the element must not be in (`:not(:hover)`; the converter prefixes them with "!"). */
        val notStates: NNElementState = (NNJSON.asStringList(json["s"]) ?: emptyList())
            .fold(NNElementState.none) { acc, s -> if (s.startsWith("!")) acc.union(NNElementState.byName[s.substring(1)] ?: NNElementState.none) else acc }
        /** `negated`: `:not([…])` (the converter prefixes the name with "!"). */
        val attributes: List<Attribute> = (NNJSON.asStringListList(json["a"]) ?: emptyList()).mapNotNull { a ->
            val name = a.firstOrNull() ?: return@mapNotNull null
            val negated = name.startsWith("!")
            val ci = a.size > 3 && a[3] == "i"
            Attribute(if (negated) name.substring(1) else name, if (a.size > 2) a[1] else null, if (a.size > 2) (if (ci) a[2].lowercase() else a[2]) else null, negated, ci)
        }
        val pseudos: List<Pair<Pseudo, Boolean>> = (NNJSON.asStringList(json["p"]) ?: emptyList()).mapNotNull { raw ->
            val negated = raw.startsWith("!")
            pseudo(if (negated) raw.substring(1) else raw)?.let { it to negated }
        }
        /** :has() conditions, all of which must hold: a child (`>`) or descendant (` `) matching the compound; `negated`:
         *  none may (`:not(:has(…))`, Tailwind's `not-has-*`; the converter prefixes the combinator with "!"). `h`: one
         *  [combinator, compound] pair, or a list of them. */
        val has: List<Triple<String, Boolean, Compound>> = run {
            val h = NNJSON.asList(json["h"]) ?: emptyList()
            val pairs = if (h.firstOrNull() is String) listOf(h) else h.mapNotNull { NNJSON.asList(it) }
            pairs.mapNotNull { p ->
                val comb = p.getOrNull(0) as? String
                val c = NNJSON.asObject(p.getOrNull(1))
                if (p.size != 2 || comb == null || c == null) null
                else Triple(comb.removePrefix("!"), comb.startsWith("!"), Compound(c))
            }
        }
        /** `:not(S)`: compounds (with their relations) none of which may match. */
        val negations: List<Compound> = (NNJSON.asList(json["n"]) ?: emptyList()).mapNotNull { NNJSON.asObject(it)?.let(::Compound) }
        /** `:nth-child(An+B of S)` / `:nth-last-child(…)`: the position counts only the siblings matching one of `of`. */
        val nthOf: List<NthOf> = (NNJSON.asList(json["o"]) ?: emptyList()).mapNotNull { v ->
            val pair = NNJSON.asList(v) ?: return@mapNotNull null
            val raw = pair.getOrNull(0) as? String
            val alts = NNJSON.asList(pair.getOrNull(1))
            if (pair.size != 2 || raw == null || alts == null) return@mapNotNull null
            val negated = raw.startsWith("!")
            val p = pseudo(if (negated) raw.substring(1) else raw) as? Pseudo.Nth ?: return@mapNotNull null
            if (p.ofType) null else NthOf(p.a, p.b, p.fromEnd, negated, alts.mapNotNull { NNJSON.asObject(it)?.let(::Compound) })
        }
        /** The relations to other elements, all of which must hold: each element matches its compound, whose own
         *  relations continue the chain (`.a > .b .c`: `.c`'s relation is ` .b`, `.b`'s is `> .a`); several when an
         *  `:is()` argument brought one of its own (`[data-x] .y:is(.dark *)`: ` [data-x]` and ` .dark`). `r`: one
         *  [combinator, compound] pair, or a list of them. */
        /** The compound as CSS (`q`: a :has() argument's, a sibling relation's): a web island's page answers it. */
        val query: String? = json["q"] as? String
        val relations: List<Pair<String, Compound>> = run {
            val r = NNJSON.asList(json["r"]) ?: emptyList()
            val pairs = if (r.firstOrNull() is String) listOf(r) else r.mapNotNull { NNJSON.asList(it) }
            pairs.mapNotNull { p ->
                val comb = p.getOrNull(0) as? String
                val c = NNJSON.asObject(p.getOrNull(1))
                if (p.size != 2 || comb == null || c == null) null else comb to Compound(c)
            }
        }

        /** Its match reads the element's position among its siblings (structural pseudos, `+`/`~` relations, sibling :has()). */
        val testsPosition: Boolean
            get() = pseudos.any { it.first is Pseudo.Nth || it.first is Pseudo.Only } || nthOf.isNotEmpty() ||
                relations.any { it.first == "+" || it.first == "~" } || has.any { it.first == "+" || it.first == "~" }

        /** The element may match the compound: its tag and classes (an ancestor flagged for `positionAncestors`). */
        fun mayMatch(n: NNStyleNode): Boolean = (tag == null || tag == n.styleTag) && classes.all { n.hasClass(it) }

        fun matches(n: NNStyleNode, statesToo: Boolean = true): Boolean {
            if (tag != null && n.styleTag != tag) return false
            if (statesToo && (states.rawValue != 0 || notStates.rawValue != 0)) { // the state read once, only when tested
                val s = n.styleState
                if (!s.isSuperset(states) || s.rawValue and notStates.rawValue != 0) return false
            }
            for (c in classes) if (!n.hasClass(c)) return false
            for (a in attributes) if (matches(n.styleAttribute(a.name)?.let { if (a.ci) it.lowercase() else it }, a.op, a.value) == a.negated) return false
            for ((p, negated) in pseudos) if (matches(p, n) == negated) return false
            for (x in nthOf) {
                // the element itself must match S; it is counted among the siblings that do
                val hit = if (x.of.any { it.matches(n) }) {
                    val pos = position(n) { s -> x.of.any { it.matches(s) } }
                    nth(x.a, x.b, if (x.fromEnd) (pos.count - pos.index).toLong() else pos.index + 1L)
                } else false
                if (hit == x.negated) return false
            }
            for (c in negations) if (c.matches(n)) return false
            for ((comb, negated, c) in has) {
                when (comb) {
                    ">" -> if (n.styleChildren.any { c.matchesRelated(it, ISLAND_ROOT) } == negated) return false
                    " " -> if (anyDescendant(n, c) == negated) return false
                    "~", "+" -> if (laterSibling(n, comb, c) == negated) return false // shadcn's ButtonGroup: `:not(:has(~[data-slot]))`
                    else -> return false
                }
            }
            for ((comb, c) in relations) if (!related(n, comb, c)) return false
            return true
        }

        private fun anyDescendant(node: NNStyleNode, c: Compound): Boolean = node.styleChildren.any { c.matchesRelated(it, ISLAND_ANY) || anyDescendant(it, c) }

        /** `n` as a related element: a web island's stand-in by its page's answer for the compound (`bit`: which of its
         *  elements must match), any other element (or an island not answered yet) as itself. */
        fun matchesRelated(n: NNStyleNode, bit: Int): Boolean {
            val answers = if (query != null) n.styleIslandQueries else null
            return if (answers != null) (answers[query] ?: 0) and bit != 0 else matches(n)
        }

        /** `:has(~ c)` / `:has(+ c)`: whether a later sibling (`+`: the next one) of `node` matches `c`. */
        private fun laterSibling(node: NNStyleNode, comb: String, c: Compound): Boolean {
            val siblings = node.styleParent?.styleChildren ?: return false
            val i = siblings.indexOfFirst { it.styleIdentity === node.styleIdentity }
            if (i < 0) return false
            val end = if (comb == "+") minOf(siblings.size, i + 2) else siblings.size
            for (j in i + 1 until end) if (c.matchesRelated(siblings[j], if (comb == "+") ISLAND_FIRST else ISLAND_ROOT)) return true
            return false
        }

        private fun matches(p: Pseudo, n: NNStyleNode): Boolean = when (p) {
            is Pseudo.Nth -> {
                val tag = n.styleTag
                val pos = position(n, if (p.ofType) { s -> s.styleTag == tag } else null)
                nth(p.a, p.b, if (p.fromEnd) (pos.count - pos.index).toLong() else pos.index + 1L)
            }
            is Pseudo.Only -> {
                val tag = n.styleTag
                position(n, if (p.ofType) { s -> s.styleTag == tag } else null).count == 1
            }
            Pseudo.Empty -> n.styleIsEmpty
            Pseudo.Root -> n.styleParent == null
            Pseudo.Link -> (n.styleTag == "a" || n.styleTag == "area") && n.styleAttribute("href") != null
            is Pseudo.Lang -> {
                var e: NNStyleNode? = n
                var result = false
                while (e != null) {
                    val lang = e.styleAttribute("lang")
                    if (lang != null) { result = p.ranges.any { languageMatches(lang, it) }; break }
                    e = e.styleParent
                }
                result
            }
            is Pseudo.Dir -> { // `:dir()`: the nearest element with a direction of its own, else ltr
                var e: NNStyleNode? = n
                var d: String? = null
                while (e != null) { d = e.styleDirection; if (d != null) break; e = e.styleParent }
                (d == "rtl") == p.rtl
            }
        }

        private fun matches(value: String?, op: String?, expected: String?): Boolean {
            if (value == null) return false
            if (op == null || expected == null) return true
            return when (op) {
                "=" -> value == expected
                "~=" -> NNSwift.split(value, ' ').contains(expected)
                "|=" -> value == expected || value.startsWith("$expected-")
                "^=" -> expected.isNotEmpty() && value.startsWith(expected)
                "$=" -> expected.isNotEmpty() && value.endsWith(expected)
                "*=" -> expected.isNotEmpty() && value.contains(expected)
                else -> false
            }
        }

        companion object {
            /** "first", "last", "only", "nth:A:B", "nth-last:A:B", "nth-type:A:B", "nth-last-type:A:B", "only-type",
             *  "empty", "root", "link", "lang:<range>,<range>…", "dir:ltr", "dir:rtl" */
            private fun pseudo(p: String): Pseudo? = when (p) {
                "first" -> Pseudo.Nth(0L, 1L, fromEnd = false, ofType = false)
                "last" -> Pseudo.Nth(0L, 1L, fromEnd = true, ofType = false)
                "only" -> Pseudo.Only(false)
                "only-type" -> Pseudo.Only(true)
                "empty" -> Pseudo.Empty
                "root" -> Pseudo.Root
                "link" -> Pseudo.Link
                "dir:ltr" -> Pseudo.Dir(false)
                "dir:rtl" -> Pseudo.Dir(true)
                else -> if (p.startsWith("lang:")) Pseudo.Lang(p.substring(5).split(',')) else {
                    val parts = NNSwift.split(p, ':')
                    val a = if (parts.size == 3) NNSwift.int(parts[1]) else null
                    val b = if (parts.size == 3) NNSwift.int(parts[2]) else null
                    if (parts.size != 3 || a == null || b == null) null else when (parts[0]) {
                        "nth" -> Pseudo.Nth(a, b, fromEnd = false, ofType = false)
                        "nth-last" -> Pseudo.Nth(a, b, fromEnd = true, ofType = false)
                        "nth-type" -> Pseudo.Nth(a, b, fromEnd = false, ofType = true)
                        "nth-last-type" -> Pseudo.Nth(a, b, fromEnd = true, ofType = true)
                        else -> null
                    }
                }
            }

            /** Whether an element related to `node` by `comb` matches `c` (and `c`'s own relation chain: a descendant
             *  combinator tries every ancestor, a later-sibling one every earlier sibling). */
            private fun related(node: NNStyleNode, comb: String, c: Compound): Boolean = when (comb) {
                ">" -> node.styleParent?.let { c.matches(it) } ?: false
                " " -> {
                    var p = node.styleParent
                    var found = false
                    while (p != null) {
                        if (c.matches(p)) { found = true; break }
                        p = p.styleParent
                    }
                    found
                }
                "~", "+" -> {
                    val siblings = node.styleParent?.styleChildren ?: emptyList()
                    val i = siblings.indexOfFirst { it.styleIdentity === node.styleIdentity }
                    if (i < 0) false else {
                        val before = if (comb == "+") siblings.subList(maxOf(0, i - 1), i) else siblings.subList(0, i)
                        before.any { c.matchesRelated(it, if (comb == "+") ISLAND_LAST else ISLAND_ROOT) }
                    }
                }
                else -> false
            }

            /** The element's index among its parent's style children that pass `filter` (null: all of them), and their count. */
            private fun position(n: NNStyleNode, filter: ((NNStyleNode) -> Boolean)?): NNSiblingPosition {
                if (filter == null) n.styleSiblingPosition?.let { return it }
                val siblings = n.styleParent?.styleChildren?.let { all -> if (filter == null) all else all.filter(filter) } ?: listOf(n)
                val i = siblings.indexOfFirst { it.styleIdentity === n.styleIdentity }
                return NNSiblingPosition(if (i < 0) 0 else i, siblings.size)
            }

            /** An+B with n ≥ 0, 1-based positions. */
            private fun nth(a: Long, b: Long, pos: Long): Boolean =
                if (a == 0L) pos == b else (pos - b) % a == 0L && (pos - b) / a >= 0L

            /** RFC 4647 §3.3.2 extended filtering, ASCII case-insensitive (Selectors 4 `:lang()`): `*-CH` matches `de-CH`,
             *  `de` matches `de-Latn-DE`; `""` matches an empty language. */
            fun languageMatches(tag: String, range: String): Boolean {
                if (range.isEmpty()) return tag.isEmpty()
                val t = tag.lowercase().split('-')
                val r = range.lowercase().split('-')
                if (r[0] != "*" && r[0] != t[0]) return false
                var i = 1
                var j = 1
                while (i < r.size) {
                    if (r[i] == "*") { i++; continue }
                    if (j >= t.size) return false
                    if (r[i] == t[j]) { i++; j++; continue }
                    if (t[j].length == 1) return false
                    j++
                }
                return true
            }
        }
    }

    /** Conditions on the subject beyond the class or tag the entry is filed under (its states are in the condition), and
     *  its relation chain. */
    val subject = Compound(json)

    /** The compounds of the relation chains (`.a > .b .c`: `.b`, then `.a`; every relation's, depth first). */
    private val chain: List<Compound>
        get() {
            val out = ArrayList<Compound>()
            fun visit(c: Compound) { for ((_, r) in c.relations) { out.add(r); visit(r) } }
            visit(subject)
            return out
        }

    /** Which changes elsewhere in the tree can change the result (see NNStyleDependency). */
    val dependency: NNStyleDependency
        get() {
            fun of(c: Compound): NNStyleDependency {
                var d = NNStyleDependency.none
                if (c.pseudos.isNotEmpty() || c.nthOf.isNotEmpty()) d = d.union(NNStyleDependency.siblings)
                if (c.relations.isNotEmpty() || c.nthOf.isNotEmpty()) d = d.union(NNStyleDependency.relatives)
                if (c.has.isNotEmpty() || c.pseudos.any { it.first === Compound.Pseudo.Empty }) d = d.union(NNStyleDependency.descendants)
                if (c.has.any { it.first == "~" || it.first == "+" }) d = d.union(NNStyleDependency.siblings)
                // a negation reads what its compound does: the UA's `[popover]:not(dialog[open])`, of every element, reads
                // none but its own (each insert restyled all the siblings)
                for (n in c.negations) d = d.union(of(n))
                return d
            }
            return of(subject)
        }

    /** The compounds of other elements whose position among their siblings the result reads: a structural pseudo-class,
     *  a sibling relation or a sibling :has() on an ancestor (`li:last-child .x`, Tailwind's `[li:last-child_&]:`, `li + li
     *  .x`, `li:has(+ li) .x`). Moving, inserting or removing a sibling of such an ancestor restyles its dependents
     *  (NNDocument.positionChanged); the subject's own position is `dependency` `siblings`. */
    val positionAncestors: List<Compound>
        get() {
            val out = ArrayList<Compound>()
            fun visit(c: Compound, other: Boolean) {
                if (other && c.testsPosition) out.add(c)
                for ((_, r) in c.relations) visit(r, true)
                for (n in c.negations) visit(n, other) // `.x:not(li:last-child *)`: `li` is another element
            }
            visit(subject, false)
            return out
        }

    /** Classes of the elements a relation looks at (`group`, `peer`…): changes on those must restyle their relatives. */
    val relationClasses: List<String> get() = chain.flatMap { it.classes }

    /** Classes of related elements tested with :has() (`group-has-*`): children added or removed below one restyle its
     *  subtree. */
    val relationHasClasses: List<String> get() = chain.flatMap { if (it.has.isEmpty()) emptyList() else it.classes }

    /** Related compounds with a :has() and no class (`html:has([data-launch-sequence]) [data-site-nav]`): no class to
     *  find them by, so a subtree coming or going that holds what their :has() looks for restyles the subtrees of the
     *  ancestors they may match (NNDocument.hasReadersChanged; Racketshop C-160 / C-197). Swift twin: relationHasOthers. */
    val relationHasOthers: List<Compound> get() = chain.filter { it.has.isNotEmpty() && it.classes.isEmpty() }

    /** Compounds of its relation chain that may be <html>'s with a descendant :has() (`html:has([data-x]) .y`): a web
     *  island's page mirrors what natively matches their arguments (NNWebIsland.rootHas; Swift twin's rootHasCompounds). */
    val rootHasCompounds: List<Compound> get() = chain.filter { c -> (c.tag == null || c.tag == "html") && c.has.any { it.first == " " && !it.second } }

    /** What the compounds of its :has() conditions test, as element props (`className`, attribute names; `checked` and
     *  `disabled` for states): a change of one below an element restyles the elements whose :has() may read it. */
    val hasProps: List<String> get() = (listOf(subject) + chain).flatMap { hasProps(it) }

    /** A relation compound that tests element states (`.group:hover *`, `input:checked + label`, `:active > span`): the
     *  elements it can match (NNDocument.stateChanged). */
    data class StateRelation(val classes: List<String>, val tag: String?, val states: NNElementState)

    /** Which elements a change of a state relation's states on an element it matches restyles: in [scope] (one of the
     *  SCOPE_* constants), those with the subject's class or tag (the one its entry is filed under), every one for
     *  neither (`.group:hover *`). Blink's and WebKit's invalidation sets, reduced to these. */
    data class Reach(val scope: Int, val subjectClass: String?, val subjectTag: String?)

    /** Its relation compounds that test states (their negations' and :has() arguments' included: `.group:has(:active)
     *  .x` changes with the group's own press), each with what its match reaches: the
     *  combinator that links it to the compound below it (`+`/`~`: later siblings; ` `/`>`: descendants, only the
     *  children for the subject's own `>`). iOS: NNSelector.swift stateRelations (lockstep). */
    fun stateRelations(subjectClass: String?, subjectTag: String?, out: MutableMap<StateRelation, MutableSet<Reach>>) {
        fun tested(c: Compound): Int {
            fun deep(h: Compound): Int = h.relations.fold(tested(h)) { s, r -> s or deep(r.second) } // a :has() argument's, its relations' included
            return c.has.fold(c.negations.fold(c.states.rawValue or c.notStates.rawValue) { s, n -> s or tested(n) }) { s, h -> s or deep(h.third) }
        }
        fun walk(x: Compound, fromSubject: Boolean) {
            for ((comb, r) in x.relations) {
                val s = tested(r)
                if (s != 0) {
                    val sibling = comb == "+" || comb == "~"
                    val scope = if (sibling) (if (fromSubject) SCOPE_SIBLINGS else SCOPE_SIBLING_SUBTREES) else if (fromSubject && comb == ">") SCOPE_CHILDREN else SCOPE_SUBTREE
                    out.getOrPut(StateRelation(r.classes, r.tag, NNElementState(s))) { HashSet() }
                        .add(Reach(scope, subjectClass, if (subjectClass == null) subjectTag else null))
                }
                walk(r, false)
            }
            for (n in x.negations) walk(n, fromSubject) // `.x:not(.group:hover *)`: from the same element
        }
        walk(subject, true)
    }

    /** Every state its compounds test, negated ones included (NNStyleTable.usedStates). */
    val states: NNElementState get() {
        fun all(c: Compound): Int {
            var s = c.states.rawValue or c.notStates.rawValue
            for ((_, r) in c.relations) s = s or all(r)
            for (h in c.has) s = s or all(h.third)
            for (n in c.negations) s = s or all(n)
            for (o in c.nthOf) for (x in o.of) s = s or all(x)
            return s
        }
        return NNElementState(all(subject))
    }

    /** Attributes a relation without classes looks at (`details[open] > summary`, `[data-state=open] *`): a change of
     *  one of them on any element must restyle its relatives (a relation with classes is found by its classes). */
    val relationAttributes: List<String> get() = chain.flatMap { c -> if (c.classes.isEmpty()) c.attributes.map { it.name } else emptyList() }

    /** Every attribute name tested anywhere in this selector (subject, relations, negations, :has(), :nth-of). */
    fun usedAttributes(out: MutableSet<String>) {
        fun visit(c: Compound) {
            for (a in c.attributes) out.add(a.name)
            for ((_, r) in c.relations) visit(r)
            for (h in c.has) visit(h.third)
            for (n in c.negations) visit(n)
            for (o in c.nthOf) for (x in o.of) visit(x)
        }
        visit(subject)
    }

    /** The island queries of its compounds (`q`, Compound.query). */
    fun islandQueries(out: MutableSet<String>) { // into `out`: no list per selector (tens of thousands at decode)
        fun visit(c: Compound) {
            for ((_, r) in c.relations) { r.query?.let(out::add); visit(r) }
            for (h in c.has) { h.third.query?.let(out::add); visit(h.third) }
            for (n in c.negations) visit(n)
        }
        visit(subject)
    }

    fun matches(node: NNStyleNode): Boolean = subject.matches(node, statesToo = false)

    companion object {
        /** What a web island's page answers per query (island.js `islandQueries`): an element of it matches (any depth),
         *  a root matches, the first root does, the last root does. */
        const val ISLAND_ANY = 1
        const val ISLAND_ROOT = 2
        const val ISLAND_FIRST = 4
        const val ISLAND_LAST = 8
        /** The props element states follow (NNElement.styleState): a :has() testing a state reads them. */
        val STATE_PROPS = listOf("checked", "disabled", "readOnly", "type")
        /** The props [c]'s :has() conditions test (hasProps). Swift twin: NNSelector.hasProps(_:). */
        fun hasProps(c: Compound): List<String> = c.has.flatMap { h ->
            (if (h.third.classes.isEmpty()) emptyList() else listOf("className")) + h.third.attributes.map { it.name } +
                (if (h.third.states == NNElementState.none && h.third.notStates == NNElementState.none) emptyList() else STATE_PROPS)
        }
        /** StateRelation scopes: `:active > .x`, `.group:hover .x`, `.peer:checked ~ .x`, `.peer:checked ~ .a .x`. */
        const val SCOPE_CHILDREN = 0
        const val SCOPE_SUBTREE = 1
        const val SCOPE_SIBLINGS = 2
        const val SCOPE_SIBLING_SUBTREES = 3
    }
}

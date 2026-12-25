// press-restyle-scope through the Kotlin runtime's NNDocument on the host JVM: the twin of ios/Tests/DOM's block of that
// name. A press (:hover + :active on the element and its ancestors) restyles what
// those states can change, as browsers' invalidation sets do, not the whole document because <html> carries a class a
// relation tests without a state (Tailwind's class-based `dark:`: `.system .t`; MAIN restyled every element per press).
// `.group:hover .gh` restyles the group's .gh descendants, `.peer:active ~ .ps` the later .ps siblings, `:active > .ch`
// the .ch children; each still changes. Usage: java … PressRestyleScopeKt (yoga-fixtures/run.sh compiles and runs it)

import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNSelector
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(3f)
    val failures = ArrayList<String>()
    var checked = 0
    fun check(ok: Boolean, what: () -> String) { checked += 1; if (!ok) failures.add(what()) }
    val table = NNStyleTable("""
    {"v": 1, "rem": 16, "inherited": ["color"], "tags": {"html": [[1, "", {"display": "block"}]], "body": [[1, "", {"display": "block"}]],
      "div": [[1, "", {"display": "block"}]], "span": [[1, "", {"display": "block"}]]},
     "classes": {"card": [[2, "", {"paddingTop": 4}]], "row": [[3, "", {"height": 10}]],
       "t": [[4, "", {"color": "#111111"}], [5, "os-dark", {"color": "#eeeeee"}, {"r": [" ", {"c": ["system"]}]}]],
       "gh": [[6, "", {"backgroundColor": "#00ff00"}, {"r": [" ", {"c": ["group"], "s": ["hover"]}]}]],
       "ps": [[7, "", {"backgroundColor": "#0000ff"}, {"r": ["~", {"c": ["peer"], "s": ["active"], "q": ".peer:active"}]}]],
       "ch": [[8, "", {"backgroundColor": "#ff0000"}, {"r": [">", {"s": ["active"]}]}]], "ga": [[9, "", {"backgroundColor": "#ffff00"}, {"r": [" ", {"c": ["group"], "h": [" ", {"s": ["active"]}]}]}]], "system": [], "group": [], "peer": []}}
    """.toByteArray())
    val scopeNames = mapOf(NNSelector.SCOPE_CHILDREN to "children", NNSelector.SCOPE_SUBTREE to "subtree", NNSelector.SCOPE_SIBLINGS to "siblings",
        NNSelector.SCOPE_SIBLING_SUBTREES to "siblingSubtrees")
    val scopes = table.stateRelations.flatMap { (r, reach) -> reach.map { "${r.classes}:${r.states.rawValue}:${scopeNames[it.scope]}:${it.subjectClass ?: "-"}" } }.toSet()
    check(scopes == setOf("[group]:1:subtree:gh", "[group]:2:subtree:ga", "[peer]:2:siblings:ps", "[]:2:children:ch") &&
        table.relationStates == NNElementState.hover.union(NNElementState.active)) {
        "the table's state relations ${scopes.sorted()} (want group hover → .gh in the subtree, group :has(:active) → .ga there, peer active → later .ps siblings, :active → .ch children)"
    }
    val d = NNDocument(table, NNFonts(emptyMap(), null, "", 3f), NNStyleEnv(dark = false, width = 402.0, height = 874.0))
    d.schedule = { } // setPressed flushes itself
    fun e(tag: String, cls: String, kids: List<NNElement> = emptyList()): NNElement {
        val el = d.createElement(tag, if (cls.isEmpty()) emptyMap() else mapOf("className" to NNValue.Str(cls))); for (k in kids) d.append(k, el); return el
    }
    val spans = HashMap<Int, NNElement>()
    val gh = e("span", "gh"); val ga = e("span", "ga"); val ch = e("span", "ch")
    val button = e("div", "", listOf(ch, e("span", "")))
    val cards = (0 until 32).map { i ->
        val rows = (0 until 13).map { j ->
            val s = e("span", "t") // no text and block spans: the JVM has no android.graphics text (the iOS block has both)
            if (j == 2) spans[i] = s
            e("div", "row", listOf(e("div", "", listOf(s))))
        }
        e("div", listOf("card", if (i == 3) " group" else "", if (i == 5) " peer" else "", if (i == 6) " ps" else "").joinToString(""),
            rows + (if (i == 3) listOf(gh, ga) else if (i == 7) listOf(button) else emptyList()))
    }
    d.setRoot(e("html", "system", listOf(e("body", "", listOf(e("div", "", cards))))))
    d.flush()
    fun bg(el: NNElement): String = el.style?.get(NNProp.backgroundColor)?.color?.let { "${it.r},${it.g},${it.b},${it.a}" } ?: "none"
    fun press(el: NNElement, on: Boolean): Int { val n = d.styleComputes; d.setPressed(el, on); return d.styleComputes - n }
    // (1) the repro: a plain card's text under <html class="system">: only the pressed chain could restyle (nothing here
    // tests :hover / :active on it), MAIN restyled every element
    var best = Double.POSITIVE_INFINITY; var plain = 0
    for (i in 0 until 10) {
        val t0 = System.nanoTime()
        plain = maxOf(plain, press(spans[4]!!, i % 2 == 0))
        best = minOf(best, (System.nanoTime() - t0) / 1e6)
    }
    check(plain <= PLAIN_MAX && best < 25) { "(1) a press in a plain card restyles $plain elements (want ≤ $PLAIN_MAX; MAIN all ~1,250), fastest ${"%.2f".format(best)} ms (want < 25)" }
    // (2) group-hover: the group's .gh descendants restyle, the hovered child changes
    val ghIdle = bg(gh); val gaIdle = bg(ga); val n2 = press(spans[3]!!, true); val ghPressed = bg(gh); val gaPressed = bg(ga); val r2 = press(spans[3]!!, false)
    check(gaPressed != gaIdle && bg(ga) == gaIdle) { "(5) group-has-[:active] $gaIdle → $gaPressed → ${bg(ga)}" }
    check(ghPressed != ghIdle && bg(gh) == ghIdle && n2 <= SCOPED_MAX && r2 <= SCOPED_MAX) { "(2) group-hover $ghIdle → $ghPressed → ${bg(gh)}; restyled $n2 / $r2 (want ≤ $SCOPED_MAX)" }
    // (3) peer-active: the later .ps siblings restyle, the next card changes
    val psIdle = bg(cards[6]); val n3 = press(spans[5]!!, true); val psPressed = bg(cards[6]); val r3 = press(spans[5]!!, false)
    check(psPressed != psIdle && bg(cards[6]) == psIdle && n3 <= SCOPED_MAX && r3 <= SCOPED_MAX) { "(3) peer-active $psIdle → $psPressed → ${bg(cards[6])}; restyled $n3 / $r3 (want ≤ $SCOPED_MAX)" }
    // (4) `:active > .ch`: the pressed element's .ch children restyle
    val chIdle = bg(ch); val n4 = press(button, true); val chPressed = bg(ch); val r4 = press(button, false)
    check(chPressed != chIdle && bg(ch) == chIdle && n4 <= SCOPED_MAX && r4 <= SCOPED_MAX) { "(4) `:active > .ch` $chIdle → $chPressed → ${bg(ch)}; restyled $n4 / $r4 (want ≤ $SCOPED_MAX)" }
    println("press restyles: plain $plain (fastest ${"%.2f".format(best)} ms), group $n2/$r2, peer $n3/$r3, child $n4/$r4")
    if (failures.isEmpty()) println("press-restyle-scope: $checked checks passed")
    else { println("press-restyle-scope: ${failures.size} of $checked checks failed"); failures.forEach { println("  FAIL $it") }; exitProcess(1) }
}

private const val PLAIN_MAX = 8
private const val SCOPED_MAX = 16 // (3): the later .ps siblings, and the rows of the one that changed

// model/NNMediaCap.kt: which player the decoder cap takes (render/NNMedia.evictOne), the case of ios/Tests/DOM's
// reels-clone cap block: a feed with the on-screen clip (0 screens) and the next (1) holding players. MAIN took the
// least recently used one off the viewport, the next clip's, for a load two screens away (it started cold, 401 ms
// instead of 4 on the Redmi).
import dev.nextnative.model.NNMediaCap
import kotlin.system.exitProcess

data class P(val name: String, val screens: Int, val lastUse: Long)

fun main() {
    var failed = 0
    fun pick(evictable: List<P>, floor: Int) = NNMediaCap.pick(evictable, floor, { it.screens }, { it.lastUse })?.name
    fun pick(evictable: List<P>, screens: Int, suspended: Boolean = false) = pick(evictable, NNMediaCap.floor(screens, suspended))
    fun expect(what: String, got: String?, want: String?) {
        if (got != want) { println("FAIL media cap: $what -> $got, want $want"); failed++ }
    }
    val next = P("next", 1, 1); val shown = P("shown", 0, 2)
    expect("a load 2 screens away, players at 0 and 1", pick(listOf(next, shown), 2), null)
    expect("a load on screen, players at 0 and 1", pick(listOf(next, shown), 0), "next")
    expect("farthest first, then least recently used", pick(listOf(P("a", 3, 5), P("b", 3, 2), P("c", 1, 1)), 0), "b")
    expect("a suspended clip back within a screen takes one 2 away, not 1", pick(listOf(P("behind", 2, 9), P("ahead", 1, 1)), 1, suspended = true), "behind")
    expect("a suspended clip back within a screen, only others at 1", pick(listOf(P("ahead", 1, 1)), 1, suspended = true), null)
    expect("trimming to the cap: the farthest", pick(listOf(shown, P("far", 3, 9), next), NNMediaCap.trimFloor(listOf(0, 3, 1))), "far")
    // a far load past the cap still loading (paused at 2, not evictable yet): the on-screen and next keep theirs
    expect("trimming while a far one still loads", pick(listOf(shown, next), NNMediaCap.trimFloor(listOf(0, 1, 2))), null)
    // a suspended video back within a screen: a player again only when the page preloads it (a gallery of paused
    // videos keeps its stills; the first reels-clone fix made one for every video within a screen, past the cap)
    expect("regains: preload unset, on screen", NNMediaCap.regains(0, null).toString(), "false")
    expect("regains: preload none, on screen", NNMediaCap.regains(0, "none").toString(), "false")
    expect("regains: preload metadata, 1 screen away", NNMediaCap.regains(1, "metadata").toString(), "false")
    expect("regains: preload auto, 1 screen away", NNMediaCap.regains(1, "auto").toString(), "true")
    expect("regains: preload auto, 2 screens away", NNMediaCap.regains(2, "auto").toString(), "false")
    if (failed > 0) exitProcess(1)
    println("media cap: 12 choices by screens from the viewport, then least recently used, and when a player comes back")
}

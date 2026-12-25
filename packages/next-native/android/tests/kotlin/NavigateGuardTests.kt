// app/NNNavigateGuard (window.navigation's navigate event for traversals: navigation-api-back-guard) over Chrome 157's
// 13 cases of as web.js "Navigation API" replays them on the Swift
// twin: the page left or kept, what the probe's listener saw, the confirm() answers. "ui" = the system's Back, "script"
// = history.back(); a click (the Link's, the field's, Save's) is a user activation.
import dev.nextnative.app.NNNavigateGuard
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checked = 0
private fun check(ok: Boolean, message: () -> String) { checked++; if (!ok) failures.add(message()) }

private class NavCase(val name: String, val click: Boolean, val dirty: Boolean, val ask: Boolean?, val backs: List<String>, val path: String, val seen: List<String>)
private fun ev(c: Boolean, u: Boolean, p: Boolean) = "navigate traverse cancelable=$c userInitiated=$u prevented=$p"

/** The probe: /edit over /, its listener (dirty: prevents a cancelable traverse; ask: confirm() answered `ask`). The
 *  guard's events run as the tasks they are (a queue drained after each back), as nn-core runs them. */
private fun run(c: NavCase): Pair<String, List<String>> {
    var pages = 2
    val log = ArrayList<String>()
    val tasks = ArrayDeque<() -> Unit>()
    lateinit var guard: NNNavigateGuard
    guard = NNNavigateGuard { a ->
        tasks.add {
            val cancelable = a[3] as Boolean
            var keep = c.dirty && cancelable
            if (keep && c.ask != null) keep = !c.ask
            log.add(ev(cancelable, a[2] as Boolean, keep))
            if (cancelable) guard.done(!keep)
        }
    }
    if (c.click) guard.userActivated()
    for (b in c.backs) {
        if (pages < 2) break
        if (!guard.traversal(setOf(1), -1, b == "ui", "/") { pages-- }) pages--
        while (tasks.isNotEmpty()) tasks.removeFirst()()
    }
    return (if (pages > 1) "/edit" else "/") to log
}

fun main() {
    val cases = listOf(
        NavCase("browserBack, no activation on /edit", true, true, null, listOf("ui"), "/edit", listOf(ev(true, true, true))),
        NavCase("browserBack after a click in the field", true, true, null, listOf("ui"), "/edit", listOf(ev(true, true, true))),
        NavCase("history.back() after a click in the field", true, true, null, listOf("script"), "/edit", listOf(ev(true, false, true))),
        NavCase("browserBack after Save (not dirty)", true, false, null, listOf("ui"), "/", listOf(ev(true, true, false))),
        NavCase("browserBack twice after a click in the field", true, true, null, listOf("ui", "ui"), "/", listOf(ev(true, true, true), ev(false, true, false))),
        NavCase("ask: browserBack after a click, Cancel", true, true, false, listOf("ui"), "/edit", listOf(ev(true, true, true))),
        NavCase("ask: browserBack after a click, OK", true, true, true, listOf("ui"), "/", listOf(ev(true, true, false))),
        NavCase("ask: history.back(), no activation at all, Cancel", false, true, false, listOf("script"), "/edit", listOf(ev(true, false, true))),
        NavCase("no activation at all: browserBack", false, true, null, listOf("ui"), "/", listOf(ev(false, true, false))),
        NavCase("no activation at all: history.back()", false, true, null, listOf("script"), "/edit", listOf(ev(true, false, true))),
        NavCase("no activation at all: history.back() twice", false, true, null, listOf("script", "script"), "/edit", listOf(ev(true, false, true), ev(true, false, true))),
        NavCase("after a click: history.back() then browserBack", true, true, null, listOf("script", "ui"), "/", listOf(ev(true, false, true), ev(false, true, false))),
        NavCase("after a click: browserBack then history.back()", true, true, null, listOf("ui", "script"), "/edit", listOf(ev(true, true, true), ev(true, false, true))),
    )
    for (c in cases) {
        val (path, seen) = run(c)
        check(path == c.path) { "${c.name}: ends on $path, Chrome ${c.path}" }
        check(seen == c.seen) { "${c.name}: the listener saw $seen, Chrome ${c.seen}" }
    }
    // a page without a listener: nothing held, nothing sent
    var sent = 0
    val g = NNNavigateGuard { sent++ }
    check(!g.traversal(emptySet(), -1, true, "/") {} && sent == 0) { "no listener: goes on, nothing asked" }
    // one held traversal at a time: a second back while JS answers is dropped
    var gone = 0
    val h = NNNavigateGuard { }
    h.traversal(setOf(1), -1, false, "/") { gone++ }
    check(h.traversal(setOf(1), -1, false, "/") { gone += 10 }) { "a second traversal while one is held: held (dropped)" }
    h.done(true)
    check(gone == 1) { "the held traversal ran once: $gone" }
    println("navigate guard: $checked checks, ${failures.size} failures")
    for (f in failures) println("FAIL: $f")
    if (failures.isNotEmpty()) exitProcess(1)
}

import dev.nextnative.dev.NNDevWait
import dev.nextnative.dev.NNDevWait.Indicator.*
import dev.nextnative.nav.NNBasePath

fun main() {
    var wait = NNDevWait()
    val path = "/messages/1"
    val messages = "/messages/[id]"
    val posts = "/posts/[id]"
    fun choice(pending: String?, page: String = messages, button: Boolean = true, compiling: Boolean = false, first: Boolean = false, cache: Boolean = false) =
        wait.indicator(button, compiling, first, pending, page, cache)
    check(choice(path, first = true) == PILL)
    check(choice(path) == SPINNER)
    wait.observe(path, messages, true)
    wait.observe(path, messages, null)
    check(choice(path) == RING) { "repeat visit waiting for rows" }
    check(choice("/messages/2") == RING) { "new ID after a static sibling" }
    check(choice("/posts/1", posts) == SPINNER) { "another pattern has no answers" }
    wait.observe("/posts/1", posts, false)
    check(choice("/posts/2", posts) == SPINNER) { "new ID after a per-request sibling" }
    check(choice("/messages/2") == RING) { "per-request result stays in its own pattern" }
    wait.observe("/messages/2", messages, false)
    check(choice("/messages/2") == SPINNER) { "own answer corrects a static guess" }
    check(choice("$path?tab=1") == RING) { "known static ID after a per-request sibling" }
    wait.observe(path, messages, true)
    check(choice("/messages/2") == SPINNER) { "known per-request ID after a static sibling" }
    check(choice("/messages/3") == SPINNER) { "new ID with mixed siblings" }
    wait.observe("/messages/3", messages, true)
    check(choice("/messages/3") == RING) { "own answer corrects a per-request guess" }
    check(choice(path, compiling = true) == PILL)
    check(choice(path, button = false) == SPINNER)
    check(choice(path, button = false, first = true) == SPINNER)
    check(choice(null) == SPINNER)
    check(choice("/other", "/other", cache = true) == RING)
    wait.observe(path, messages, false)
    check(choice(path) == SPINNER)
    wait = NNDevWait()
    check(choice("/messages/3") == SPINNER) { "code changes clear the path" }
    wait.observe(path, messages, true)
    check(choice("/messages/2") == RING) { "code changes clear per-request history" }
    NNBasePath.path = "/docs"
    NNBasePath.trailingSlash = true
    val answers = mapOf("/docs/messages/1/" to true, "/docs/messages/2/" to false)
    wait.observe(answers) { messages }
    wait.observe(answers) { error("unchanged answers should not need route matching") }
    wait.observe(mapOf(path to true)) { messages }
    check(choice("/messages/2?x") == SPINNER && choice("/messages/3") == SPINNER) { "omitted per-request sibling" }
    wait.observe(mapOf("/docs/messages/2/" to true)) { messages }
    check(choice("/messages/2") == RING && choice("/messages/3") == SPINNER) { "changed exact answer keeps mixed history" }
}

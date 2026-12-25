// Route presentation styles on Android (nav/NNRoutePresentation.kt, SPEC §10.6a): the compiler's rules matched by path
// and links' data attributes, the vectors ios/Tests/Routing/main.swift runs (ios/Tests/Routing/route-presentations.json).
// Run by tests/run.sh.
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNRoutePresentation
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private fun check(ok: Boolean, message: () -> String) { if (!ok) failures.add(message()) }

private fun describe(p: NNRoutePresentation?): String? {
    if (p == null) return null
    val parts = arrayListOf(p.style.raw)
    if (p.detents.isNotEmpty()) parts.add(p.detents.joinToString(","))
    if (p.grabber == true) parts.add("grabber")
    p.cornerRadius?.let { parts.add("radius ${it.toInt()}") }
    if (p.overInitial) parts.add("overInitial")
    return parts.joinToString(" ")
}

fun main(args: Array<String>) {
    check(NNRoutePresentation.linkReturns("/a", "/a", "/a")) { "link to unchanged entry below" }
    for (url in listOf("/a#section", "/a?q=x", "/b")) {
        check(!NNRoutePresentation.linkReturns("/a", "/a", url)) { "link must not restore a different URL" }
        check(!NNRoutePresentation.linkReturns(url, "/a", url)) { "a shallow URL is not the rendered route" }
    }
    val v = NNJSON.asObject(NNJSON.parse(File(args[0]).readBytes()))!!
    val manifest = mapOf("routePresentations" to v["rules"])
    dev.nextnative.nav.NNBasePath.path = "/shop"
    for (pair in v["browser"] as List<*>) {
        val row = pair as List<*>
        val route = row[0] as String
        val p = NNRoutePresentation.configured(manifest, route)
        val actual = p?.browserURL(route, "https://example.test")
        check(actual == row[1] && p?.browserURL(route, null) == null) { "browser URL $route: $actual" }
    }
    dev.nextnative.nav.NNBasePath.path = ""
    for (pair in v["routes"] as List<*>) {
        val p = pair as List<*>
        val got = describe(NNRoutePresentation.configured(manifest, p[0] as String))
        check(got == p[1]) { "route presentation ${p[0]}: $got, want ${p[1]}" }
    }
    for (pair in v["links"] as List<*>) {
        val p = pair as List<*>
        val props = (p[0] as Map<*, *>).entries.associate { (k, x) -> k as String to (NNValue.Str(x as String) as NNValue) }
        val (found, presentation) = NNRoutePresentation.ofLink(props)
        val got = if (!found) null else describe(presentation) ?: "push"
        check(got == p[1]) { "link presentation $props: $got, want ${p[1]}" }
    }
    // a link's presentation is its own navigation's only (presentation-on-client-links): a router.push to another path
    // from a handler inside it is a bare push
    for (t in v["leads"] as? List<*> ?: emptyList<Any>()) {
        val p = t as List<*>
        val got = NNRoutePresentation.leads(p[0] as String?, p[1] as String)
        check(got == p[2]) { "link ${p[0]} leads to ${p[1]}: $got, want ${p[2]}" }
    }
    if (failures.isEmpty()) println("route presentations: all checks passed") else {
        println("route presentations: ${failures.size} FAILURES")
        for (f in failures) println("  - $f")
        exitProcess(1)
    }
}

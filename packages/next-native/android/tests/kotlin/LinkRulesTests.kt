// Universal links as Android matches them (nav/NNLinkRules.kt) over the cases every twin and src/links share
// (ios/Tests/Routing/universal-links.json; iOS Navigation/NNLinkRules.swift in Tests/Routing/main.swift). Run by tests/run.sh.
import dev.nextnative.model.NNJSON
import dev.nextnative.nav.NNLinkRules
import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    val v = NNJSON.asObject(NNJSON.parse(File(args[0]).readBytes()))!!
    val rules = NNLinkRules.parse(dev.nextnative.js.NNJSONWriter.write(v["links"])) ?: run { println("universal links: no rules"); exitProcess(1) }
    val failures = ArrayList<String>()
    var n = 0
    for (c in v["cases"] as List<*>) {
        val (url, want) = (c as List<*>).let { it[0] as String to it[1] as String? }
        val got = when (val m = rules.match(url)) { is NNLinkRules.Match.Path -> m.path; NNLinkRules.Match.Outside -> "outside"; null -> null }
        if (got != want) failures.add("link $url: $got, want $want")
        n++
    }
    if (n < 20) failures.add("universal-links cases read: $n")
    if (NNLinkRules.parse(null) != null || NNLinkRules.parse("""{"domains":[]}""") != null) failures.add("no domain: no rules")
    if (failures.isEmpty()) println("universal links: $n cases passed") else { println("universal links: ${failures.size} FAILURES"); failures.forEach { println("  - $it") }; exitProcess(1) }
}

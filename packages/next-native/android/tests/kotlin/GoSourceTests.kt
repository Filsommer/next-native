// Next Native Go's showcase "View source" links as Android reads them (dev/NNGoSource.kt) over the cases iOS shares
// (ios/Tests/Routing/go-showcase-sources.json; iOS Dev/NNGoSource.swift in Tests/Routing/main.swift). Run by tests/run.sh.
import dev.nextnative.dev.NNGoSource
import dev.nextnative.model.NNJSON
import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    val v = NNJSON.asObject(NNJSON.parse(File(args[0]).readBytes()))!!
    val server = v["server"] as String
    val failures = ArrayList<String>()
    var n = 0
    for (c in v["cases"] as List<*>) {
        val (source, want) = (c as List<*>).let { it[0] as String to it[1] as String? }
        val got = NNGoSource.url(source, server)
        if (got != want) failures.add("source '$source': $got, want $want")
        n++
    }
    if (n < 10) failures.add("go-showcase-sources cases read: $n")
    if (failures.isEmpty()) println("go showcase sources: $n cases passed") else { println("go showcase sources: ${failures.size} FAILURES"); failures.forEach { println("  - $it") }; exitProcess(1) }
}

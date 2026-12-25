// navigator.share's files (model/NNShareFiles.kt) over the vectors ios/Tests/Flight/main.swift reads too: each File.name's
// place below nn-share, the intent's type (Chrome on Android's SharedFileCollator.commonMimeType); then a real staging:
// linked, two of one name apart, the earlier share's files gone, a missing source fails the share.
import dev.nextnative.model.*
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { checks++; if (!ok) failures.add(message()) }

fun main(args: Array<String>) {
    @Suppress("UNCHECKED_CAST")
    val v = NNJSON.parse(File(args[0]).readBytes()) as Map<String, Any?>
    for (c in v["paths"] as List<*>) {
        c as Map<*, *>
        val got = (c["names"] as List<*>).mapIndexed { i, n -> NNShareFiles.path(i, n as String) }
        check(got == c["paths"]) { "share paths ${c["names"]}: $got" }
    }
    for (c in v["types"] as List<*>) {
        c as Map<*, *>
        val got = NNShareFiles.intentType((c["types"] as List<*>).map { it as String })
        check(got == c["type"]) { "intent type ${c["types"]}: $got" }
    }
    val dir = java.nio.file.Files.createTempDirectory("nn-share-test").toFile()
    try {
        val a = File(dir, "blob-a").apply { writeText("A") }
        val b = File(dir, "blob-b").apply { writeText("B") }
        val root = File(dir, "nn-share")
        NNShareFiles.stage(root, listOf(a to "old.txt"))
        val staged = NNShareFiles.stage(root, listOf(a to "x.png", b to "x.png")) ?: emptyList()
        check(staged.map { "${it.parentFile.name}/${it.name}=${it.readText()}" } == listOf("0/x.png=A", "1/x.png=B") && !File(root, "0/old.txt").exists()) { "share staging: $staged" }
        val links = java.nio.file.Files.getAttribute(a.toPath(), "unix:nlink") as Int
        check(links == 2) { "share staging links the object URL's file (no copy): $links links" }
        check(NNShareFiles.stage(root, listOf(File(dir, "missing") to "m.png")) == null) { "share staging: a missing file fails" }
    } finally { dir.deleteRecursively() }
    if (failures.isEmpty()) println("share files: $checks checks passed")
    else { failures.forEach { println("FAIL: $it") }; exitProcess(1) }
}

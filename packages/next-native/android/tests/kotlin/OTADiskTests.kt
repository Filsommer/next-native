// OTA by deployment on a full disk (ota/NNDeploymentStore.kt's prepare; the android-ota post-merge skeptic's disk-full
// must-fix): run by tests/run.sh under bash's `ulimit -f 128`, so a file write past 128 KB fails part way with "File too large"
// (the JVM ignores SIGXFSZ) and leaves the bytes it wrote, as ENOSPC does on the device. A deployment whose style table
// is 200 KB is prepared three times on that "disk": every attempt fails, and none may leave a partial file in tmp/ (on
// emulator-5580 three attempts left 32 + 98 + 115 KB there, more than the blob, until a later switch's eviction). Then a
// prepare that fails for another reason (a 503) with stale partials in tmp/ (an older runtime's) empties it, and a
// deployment whose files fit is prepared with nothing left in tmp/.
import dev.nextnative.ota.NNOTASigning
import dev.nextnative.ota.NNOTAStore
import dev.nextnative.ota.NNEmbeddedFiles
import java.io.File
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { checks++; if (!ok) failures.add(message()) }

private fun quote(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

fun main() {
    val root = File(System.getProperty("java.io.tmpdir"), "nn-ota-disk-${java.util.UUID.randomUUID()}")
    val dir = File(root, "ota")
    val none = object : NNEmbeddedFiles { override fun read(path: String): ByteArray? = null }
    val store = NNOTAStore(dir, "A", emptyMap(), none, NNOTASigning.Trust(emptyList(), unsigned = true))

    // deployment C: a 200 KB style table (more than one file may hold here), a small module map; S: small files only
    fun blob(text: String, ext: String) = text.toByteArray(Charsets.UTF_8).let { NNOTAStore.hashName(it) + "." + ext to it }
    val (bigName, big) = blob("{\"rules\":\"" + "x".repeat(200_000) + "\"}", "json")
    val (mapName, map) = blob("{\"modules\":{}}", "json")
    val (sName, sData) = blob("{\"rules\":\"" + "s".repeat(20_000) + "\"}", "json")
    fun manifest(key: String, files: Map<String, String>) = ("{\"v\":2,\"mode\":\"release\",\"deployment\":${quote(key)},\"pinnable\":true," +
        "\"platform\":\"android\",\"initialRoute\":\"/\",\"routes\":{},\"styles\":\"styles.json\",\"moduleMap\":\"modules.json\",\"actions\":{}," +
        "\"files\":{" + files.entries.joinToString(",") { quote(it.key) + ":" + quote(it.value) } + "}}").toByteArray(Charsets.UTF_8)
    val manifests = mapOf("C" to manifest("C", mapOf("styles.json" to bigName, "modules.json" to mapName)),
        "S" to manifest("S", mapOf("styles.json" to sName, "modules.json" to mapName)))
    val blobs = mapOf(bigName to big, mapName to map, sName to sData)
    var blobStatus = 200
    var preparing = ""
    store.http = NNOTAStore.Http { url, _ ->
        val path = java.net.URL(url).path
        val key = Regex("^/_next/static/nn/([^/]+)/android\\.json$").find(path)?.groupValues?.get(1)
        when {
            key != null -> manifests[key]?.let { NNOTAStore.Response(200, emptyMap(), it) } ?: NNOTAStore.Response(404, emptyMap(), ByteArray(0))
            path.startsWith("/_next/static/nn/b/") -> blobs[path.removePrefix("/_next/static/nn/b/")]
                ?.let { if (blobStatus == 200) NNOTAStore.Response(200, emptyMap(), it) else NNOTAStore.Response(blobStatus, emptyMap(), ByteArray(0)) }
                ?: NNOTAStore.Response(404, emptyMap(), ByteArray(0))
            // the initial route's shell: the deployment has none for "/" (a 404 from it): stored as "none"
            else -> NNOTAStore.Response(404, mapOf("x-nextjs-deployment-id" to preparing), ByteArray(0))
        }
    }
    fun tmpFiles() = File(dir, "tmp").listFiles()?.filter { it.isFile } ?: emptyList()
    fun tmpBytes() = tmpFiles().sumOf { it.length() }
    fun prepare(key: String): String {
        preparing = key
        return try { store.prepare(key, "http://127.0.0.1:9", pinnable = false); "prepared" } catch (e: Throwable) { e.message ?: e.toString() }
    }

    // is the limit in place? (run.sh: ulimit -f 128)
    val probe = File(root, "probe").also { root.mkdirs() }
    val limited = try { probe.writeBytes(ByteArray(150_000)); false } catch (e: java.io.IOException) { true }
    probe.delete()
    check(limited) { "the harness's file size limit is not in place (run it as tests/run.sh does: bash's ulimit -f 128, 128 KB)" }

    // three cold launches on the full disk: each prepare of C fails at its style table, and leaves nothing behind
    for (round in 1..3) {
        val outcome = prepare("C")
        check(outcome != "prepared" && !store.runs("C")) { "round $round: C prepared on a full disk ($outcome)" }
        check(tmpFiles().isEmpty()) { "round $round ($outcome): tmp/ keeps ${tmpFiles().size} partial file(s), ${tmpBytes()} bytes" }
        check(!File(dir, "b/$bigName").exists()) { "round $round: a partial style table stored under its name" }
    }
    check(File(dir, "b/$mapName").isFile && File(dir, "d/C.json").isFile) { "what fit stays for the next attempt (the module map, the manifest)" }

    // stale partials (an earlier runtime's), then a prepare that fails for another reason: tmp/ emptied all the same
    File(dir, "tmp").mkdirs()
    File(dir, "tmp/$bigName.stale-1").writeBytes(ByteArray(32_768))
    File(dir, "tmp/$bigName.stale-2").writeBytes(ByteArray(60_000))
    blobStatus = 503
    val outcome503 = prepare("C")
    check(outcome503.contains("503")) { "the blob answering 503 fails the prepare ($outcome503)" }
    check(tmpFiles().isEmpty()) { "a prepare after earlier failed ones: tmp/ still holds ${tmpFiles().size} file(s), ${tmpBytes()} bytes ($outcome503)" }
    blobStatus = 200

    // a deployment whose files fit: prepared, it runs, nothing left in tmp/
    val outcomeS = prepare("S")
    check(outcomeS == "prepared" && store.runs("S")) { "S prepared ($outcomeS)" }
    check(tmpFiles().isEmpty()) { "after a whole prepare tmp/ holds ${tmpFiles().size} file(s)" }

    // A bundled page cannot fit in the cache. The other page must still download in the same batch.
    val local = NNOTAStore.hashName(big) + ".txt"
    val (other, body) = blob("new page", "txt")
    val json = String(manifest("R", mapOf("styles.json" to sName, "modules.json" to mapName))).dropLast(1)
    File(dir, "d/R.json").writeText(json + ""","prerenders":{"/large":"$local","/new":"$other"}}""")
    val pages = NNOTAStore(dir, "A", emptyMap(), object : NNEmbeddedFiles {
        override fun read(path: String) = if (path == "large.rsc") big else null
    }, store.trust, embeddedRoutes = mapOf("/large" to "large.rsc"))
    val requests = java.util.concurrent.ConcurrentLinkedQueue<String>()
    pages.http = NNOTAStore.Http { url, _ -> requests.add(url); NNOTAStore.Response(200, emptyMap(), body) }
    val batch = runCatching { pages.preparePages("R", "http://h", false) }.getOrNull()
    check(batch?.failure != null && batch.stored == 1 && batch.bytes == body.size && requests.size == 1) {
        "a local write failure must not stop other pages"
    }
    check(tmpFiles().isEmpty() && pages.missingPages("R") == listOf(local) && pages.data(other)?.contentEquals(body) == true) {
        "only complete pages survive a disk error"
    }

    root.deleteRecursively()
    if (failures.isEmpty()) {
        println("OTA disk: $checks checks passed")
    } else {
        failures.forEach { println("FAIL $it") }
        println("OTA disk: ${failures.size} of $checks checks failed")
        exitProcess(1)
    }
}

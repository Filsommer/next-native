// launch-prefetch-fanout fix: which links' prefetches the bundle's prerenders stand for. A deployment adopted over the air whose
// client files are the binary's keeps its prerendered pages (NNBundle.deployment, Q20), but their content is the binary's
// deployment's: NNPrefetch asks the running deployment, as Chrome does (iOS NNPrefetcher.run: `bundle.key == bundle.embeddedKey`).
// Before, Halo's launch after such a deploy prefetched nothing and each tab opened with a whole-route request.
// Usage: java … AdoptedPrefetchKt (yoga-fixtures/run.sh compiles it with the runtime).

import android.content.res.AssetManager
import dev.nextnative.app.NNBundle
import dev.nextnative.ota.NNEmbeddedFiles
import dev.nextnative.ota.NNOTASigning
import dev.nextnative.ota.NNOTAStore
import java.io.File
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL AdoptedPrefetch: $what") } }
    val root = File(System.getProperty("java.io.tmpdir"), "nn-adopted-prefetch-${java.util.UUID.randomUUID()}").also { it.mkdirs() }
    val styles = """{"v": 1, "rem": 16, "inherited": [], "local": [], "tags": {}, "classes": {}}""".toByteArray()
    val files = mapOf("styles.json" to styles, "module-map.json" to """{"modules":{}}""".toByteArray())
    val blobs = files.mapValues { NNOTAStore.hashName(it.value) + ".json" }
    fun manifest(key: String, client: String) = """{"v":2,"mode":"release","deployment":"$key","initialRoute":"/","styles":"styles.json",
        "moduleMap":"module-map.json","serverUrl":"http://127.0.0.1:9","routes":{"/":"routes/index.rsc","/holdings":"routes/holdings.rsc"},
        "routing":{"pages":[{"page":"/","path":"/","segments":[]},{"page":"/holdings","path":"/holdings","segments":["holdings"]}]},
        "client":{"*":"$client","/":"$client","/holdings":"$client"},
        "files":{${blobs.entries.joinToString(",") { "\"${it.key}\":\"${it.value}\"" }}}}""".toByteArray()
    for ((path, bytes) in files) File(root, path).writeBytes(bytes)
    File(root, "manifest.json").writeBytes(manifest("A", "same"))
    val unsafe = Class.forName("sun.misc.Unsafe").let { c -> c.getDeclaredField("theUnsafe").also { it.isAccessible = true }.get(null) as sun.misc.Unsafe }
    val embedded = NNBundle(unsafe.allocateInstance(AssetManager::class.java) as AssetManager, 3f, dir = root) // (no asset is read: `dir`)
    val store = NNOTAStore(File(root, "ota"), "A", blobs, object : NNEmbeddedFiles { override fun read(path: String) = files[path] }, NNOTASigning.Trust(emptyList(), unsigned = true))
    fun adopted(client: String) = NNBundle.deployment(embedded, NNOTAStore.manifest(manifest("B", client), "B")!!, store)

    check(embedded.prefetched("/holdings") && embedded.prefetched("/"), "the app's own deployment: its baked routes are not prefetched")
    check(!embedded.prefetched("/chat"), "a route the bundle lacks is prefetched")
    val same = adopted("same")
    check(same.routes.keys == setOf("/holdings"), "another deployment with equal client files keeps the baked page (Q20): ${same.routes.keys}")
    check(!same.prefetched("/holdings"), "another deployment's links to a baked route are prefetched")
    val other = adopted("other")
    check(other.routes.isEmpty() && !other.prefetched("/holdings"), "a deployment with other client files has no baked page")
    // a deployment that published its pages (ota.ts publishPrerenders): they are its built-in pages once on the device
    val page = "~0:{}\n".toByteArray()
    val blob = NNOTAStore.hashName(page) + ".txt"
    val own = NNBundle.deployment(embedded, NNOTAStore.manifest(String(manifest("C", "other")).replace("\"v\":2", "\"v\":2,\"prerenders\":{\"/\":\"$blob\",\"/chat\":\"$blob\"}").toByteArray(), "C")!!, store)
    check(own.routes.keys == setOf("/chat") && own.embeddedKey == "C" && own.payloadMap === own.moduleMap, "its own pages, not its initial route's, read with its own module map: ${own.routes.keys}")
    check(own.payload("/chat") == null && !own.prefetched("/chat") && own.payload("/holdings") == null, "a page not on the device yet is no page, its links are prefetched")
    File(root, "ota/b").mkdirs()
    File(root, "ota/b/$blob").writeBytes(page)
    check(own.payload("/chat")?.count == page.size && own.prefetched("/chat"), "a page on the device is built in: shown, its links not prefetched")
    // tab-prepare-switch: next-native.config.json `prefetch` (links on and tabs off unless the app says so) is the binary's
    check(embedded.prefetchesLinks && !embedded.preparesTabs, "default: links prefetch, no tab is made ahead")
    for ((json, links, tabs) in listOf(Triple("{\"tabs\":true}", true, true), Triple("{\"links\":false}", false, false), Triple("{\"links\":false,\"tabs\":true}", false, true))) {
        File(root, "manifest.json").writeBytes(String(manifest("A", "same")).replace("\"v\":2", "\"v\":2,\"prefetch\":$json").toByteArray())
        val app = NNBundle(unsafe.allocateInstance(AssetManager::class.java) as AssetManager, 3f, dir = root)
        val later = NNBundle.deployment(app, NNOTAStore.manifest(manifest("B", "same"), "B")!!, store)
        check(app.prefetchesLinks == links && app.preparesTabs == tabs, "prefetch $json: links ${app.prefetchesLinks}, tabs ${app.preparesTabs}")
        check(later.prefetchesLinks == links && later.preparesTabs == tabs, "prefetch $json: an adopted deployment keeps the binary's (links ${later.prefetchesLinks}, tabs ${later.preparesTabs})")
    }
    root.deleteRecursively()
    if (failures > 0) exitProcess(1)
    println("AdoptedPrefetch: the bundle stands for a prefetch only on its own deployment; the app's prefetch setting is the binary's")
}

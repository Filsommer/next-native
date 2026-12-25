// Tests for in-app dark mode status bar color-scheme resolution (NNThemeColor.effectiveDark + NNMountTransaction.rootColorScheme)
// and offline bundled public/ document lookup + path-traversal rejection (companionSafePublicPath, mimeType).
// Swift twin: packages/next-native/ios/Tests/DOM/main.swift.
// Usage: java … OfflineDocsAndStatusBarKt (yoga-fixtures/run.sh compiles and runs it)

import android.content.res.AssetManager
import dev.nextnative.app.NNBundle
import dev.nextnative.app.companionSafePublicPath
import dev.nextnative.app.mimeType
import dev.nextnative.dom.NNDocument
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.nav.NNBasePath
import dev.nextnative.render.NNMountTransaction
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNThemeColor
import dev.nextnative.text.NNFonts
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL $what") } }

    // 1. Status bar effectiveDark resolution: explicit html color-scheme overrides OS scheme
    check(NNThemeColor.effectiveDark("dark", false), "color-scheme:dark overrides system light")
    check(!NNThemeColor.effectiveDark("light", true), "color-scheme:light overrides system dark")
    check(!NNThemeColor.effectiveDark("light dark", false), "color-scheme:light dark follows system light")
    check(NNThemeColor.effectiveDark("light dark", true), "color-scheme:light dark follows system dark")
    check(!NNThemeColor.effectiveDark("normal", false), "color-scheme:normal follows system light")
    check(NNThemeColor.effectiveDark("normal", true), "color-scheme:normal follows system dark")
    check(!NNThemeColor.effectiveDark(null, false), "null color-scheme follows system light")
    check(NNThemeColor.effectiveDark(null, true), "null color-scheme follows system dark")

    // Verify NNDocument emits html's computed color-scheme in NNMountTransaction when data-theme toggles
    val table = NNStyleTable("""{"v": 1, "rem": 16, "tags": {
        "html": [[0, "", {"display": "block", "colorScheme": "light"}],
                 [1, "", {"colorScheme": "dark"}, {"a": [["data-theme", "=", "dark"]]}]],
        "body": [[0, "", {"display": "block"}]]
    }}""".toByteArray())
    val doc = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(dark = false, width = 400.0, height = 800.0))
    doc.schedule = {}
    var lastTx: NNMountTransaction? = null
    doc.onTransaction = { lastTx = it }
    val html = doc.createElement("html", emptyMap())
    doc.append(doc.createElement("body", emptyMap()), html)
    doc.setRoot(html)
    doc.flush()
    check(lastTx?.rootColorScheme == "light", "initial rootColorScheme=${lastTx?.rootColorScheme} (want light)")
    doc.setProps(html, mapOf("data-theme" to NNValue.Str("dark")))
    doc.flush()
    check(lastTx?.rootColorScheme == "dark", "toggled dark rootColorScheme=${lastTx?.rootColorScheme} (want dark)")
    doc.setProps(html, mapOf("data-theme" to NNValue.Str("light")))
    doc.flush()
    check(lastTx?.rootColorScheme == "light", "toggled light rootColorScheme=${lastTx?.rootColorScheme} (want light)")

    // 2. Bundled public/ document path sanitization & MIME types (offline viewing + offline fetch)
    val oldBase = NNBasePath.path
    try {
        NNBasePath.path = ""
        check(companionSafePublicPath("/docs/skill/app-shell.md") == "/docs/skill/app-shell.md", "plain markdown path")
        check(companionSafePublicPath("/benchmarks/2026-12-16.csv?download=1#top") == "/benchmarks/2026-12-16.csv", "strips query and hash")
        check(companionSafePublicPath("/../secret.txt") == null, "rejects .. traversal")
        check(companionSafePublicPath("/%2e%2e/secret.txt") == null, "rejects percent-encoded .. traversal")
        check(companionSafePublicPath("/docs/../../etc/passwd") == null, "rejects nested .. traversal")
        check(companionSafePublicPath("/docs\\secret.md") == null, "rejects backslash")
        check(companionSafePublicPath("/") == null, "rejects bare root")
        NNBasePath.path = "/app"
        check(companionSafePublicPath("/app/docs/agents.md") == "/docs/agents.md", "strips basePath")
        check(companionSafePublicPath("/other/agents.md") == null, "rejects outside basePath")
    } finally {
        NNBasePath.path = oldBase
    }

    check(mimeType("/docs/agents.md") == "text/markdown; charset=utf-8", "md mime type")
    check(mimeType("/benchmarks/2026-12-16.csv") == "text/csv; charset=utf-8", "csv mime type")
    check(mimeType("/data.json") == "application/json; charset=utf-8", "json mime type")
    check(mimeType("/bin.dat") == "application/octet-stream", "unknown mime type")

    // Use the real directory-backed reader on the JVM. No Android AssetManager methods run.
    val root = java.nio.file.Files.createTempDirectory("nn-handler-").toFile()
    try {
        fun write(name: String, text: String) = root.resolve(name).apply { parentFile.mkdirs(); writeText(text) }
        write("manifest.json", """{"v":2,"mode":"release","initialRoute":"/","styles":"styles.json","moduleMap":"modules.json",
            "routes":{},"basePath":{"path":"/app","trailingSlash":false},
            "staticHandlers":{"/feed":"handlers/0/feed","/feed/latest":"handlers/1/latest","/bad":"handlers/../secret"}}""")
        write("styles.json", """{"v":1,"rem":16,"tags":{},"classes":{}}""")
        write("modules.json", "{}")
        write("handlers/0/feed", "parent")
        write("handlers/1/latest", "child")
        write("public/feed/icon.svg", "icon")
        write("secret", "private")
        val unsafe = sun.misc.Unsafe::class.java.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null) as sun.misc.Unsafe
        val bundle = NNBundle(unsafe.allocateInstance(AssetManager::class.java) as AssetManager, 2f, dir = root)
        fun body(url: String) = bundle.readPublicDocument(url)?.body?.decodeToString()
        check(body("/app/feed?x=1#top") == "parent", "static handler beside public directory")
        check(body("/app/feed/latest") == "child", "nested static handler")
        check(body("/app/feed/icon.svg") == "icon", "public descendant")
        check(bundle.resolveAsset("/app/feed/latest") == "asset:nn/handlers/1/latest", "asset lookup")
        check(body("/app/bad") == null && body("/app/handlers/0/feed") == null, "handler containment")
    } finally {
        NNBasePath.path = oldBase
        root.deleteRecursively()
    }

    println(if (failures == 0) "OfflineDocsAndStatusBar: all checks passed" else "OfflineDocsAndStatusBar: $failures failed")
    exitProcess(if (failures == 0) 0 else 1)
}

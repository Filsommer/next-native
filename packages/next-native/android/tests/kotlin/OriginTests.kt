// model/NNOrigin (security-fetch-and-links): app/NNNavigator.route's origin check (F2: scheme + host + port as iOS
// NNRouter.sameOrigin, MAIN compared string prefixes), its other schemes (F6: never a route) and js/NNFetch's file: rule (F7: inside the cache directory only,
// symlinks and `..` resolved, as iOS NNWebFetch.inCaches).
import dev.nextnative.model.NNOrigin
import java.io.File
import java.nio.file.Files
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    fun check(ok: Boolean, message: String) { if (!ok) { failures++; println("FAIL $message") } }
    val app = "https://app.example.com"
    fun on(url: String, origin: String = app) = NNOrigin.pathOn(url, origin)
    check(on("https://app.example.com/x?y#z") == "/x?y#z" && on("https://app.example.com") == "/", "the app's URLs: ${on("https://app.example.com/x?y#z")}")
    check(on("https://APP.example.com:443/x") == "/x" && on("http://app.example.com:80/x", "http://app.example.com") == "/x", "default ports, host case")
    // MAIN: ".evil.com/x", ":8443/x", "@evil.com/x" (a prefix match)
    for (other in listOf("https://app.example.com.evil.com/x", "https://app.example.com:8443/x", "https://app.example.com@evil.com/x",
            "http://app.example.com/x", "https://evil.com/https://app.example.com/x")) check(on(other) == null, "$other is another origin: ${on(other)}")
    check(on("https://app.example.com:8443/x", "https://app.example.com:8443") == "/x" && on("http://10.0.2.2:3000/a", "http://10.0.2.2:3000") == "/a", "explicit ports")
    // another scheme is never a route (MAIN: from /products, "tel:1" became the route "/productstel:1")
    for (u in listOf("tel:+1555", "nn-x://y", "itms-apps://apps.apple.com/app/id1", "FaceTime:a@b.c", "mailto:a@b.c", "sms:1"))
        check(NNOrigin.otherScheme(u), "$u is another scheme")
    for (u in listOf("/x", "x/y", "?q=a:b", "#a:b", "https://a/x", "HTTP://a/x", "//a/b:c", "./a:b")) check(!NNOrigin.otherScheme(u), "$u is no other scheme")

    val tmp = Files.createTempDirectory("nn-origin").toFile()
    val cache = File(tmp, "cache").apply { mkdirs() }
    val photo = File(cache, "nn-camera/p.jpg").apply { parentFile.mkdirs(); writeText("photo") }
    val outside = File(tmp, "files/nn-cookies.json").apply { parentFile.mkdirs(); writeText("{}") }
    Files.createSymbolicLink(File(cache, "link").toPath(), outside.toPath())
    val httpCache = File(cache, "http-cache/journal").apply { parentFile.mkdirs(); writeText("cached responses") }
    val picked = File(cache, "nn-files/abc/doc.pdf").apply { parentFile.mkdirs(); writeText("pdf") }
    fun file(url: String) = NNOrigin.cacheFile(url, cache)
    check(file(photo.toURI().toString())?.readText() == "photo" && file("file://" + photo.path) != null, "the camera's photo in the cache directory")
    check(file(picked.toURI().toString())?.readText() == "pdf", "a picked file's copy (nn-files)")
    for (url in listOf(httpCache.toURI().toString(), "file://${cache.path}/nn-files", "file://${cache.path}/nn-filesx/a", outside.toURI().toString(), "file:///etc/hosts", "file://${cache.path}/link", "file://${cache.path}/../files/nn-cookies.json",
            "file://${cache.path}/nn-camera/..%2F..%2Ffiles%2Fnn-cookies.json", "file://${cache.path}", "file://host${photo.path}", "file:relative"))
        check(file(url) == null, "$url stays out: ${file(url)}")
    check(NNOrigin.cacheFile(photo.toURI().toString(), null) == null, "no cache directory: nothing")
    tmp.deleteRecursively()

    // antigravity-security H6: a picker app's answer (ACTION_GET_CONTENT) is read only as another app's content:// URI
    // (MAIN read whatever it named with this app's rights: file:///data/data/<app>/no_backup/nn-cookies.json)
    val self = "dev.x.app"
    fun picked(uri: String, owner: String? = null) = java.net.URI(uri).let { NNOrigin.pickedDocument(it.scheme, it.authority, owner, self) }
    check(picked("content://com.android.providers.downloads.documents/document/12", "com.android.providers.downloads") &&
        picked("content://media/picker/0/com.android.providers.media.photopicker/media/1000", "com.android.providers.media.module") &&
        picked("CONTENT://com.other.app.files/x.pdf"), "other apps' documents are read")
    for ((uri, owner) in listOf("file:///data/data/$self/no_backup/nn-cookies.json" to null, "FILE:///data/data/$self/files/nn-local-storage.json" to null,
            "content://$self.nnfiles/camera/x.jpg" to null, "content://$self.push/x" to self, "content://com.other/x" to self, "content:///x" to null,
            "android.resource://$self/raw/x" to null, "/data/data/$self/files/x" to null))
        check(!picked(uri, owner), "$uri (provider of $owner) is never read")
    for ((name, file) in listOf(null to "file", "" to "file", "." to "file", ".." to "file", "a/../.." to "file", "  ..  " to "file", "x/y.pdf" to "y.pdf",
            "re\u0000port\n.pdf" to "report.pdf", "\u007F\u001B" to "file", "photo 1.jpg" to "photo 1.jpg"))
        check(NNOrigin.pickedFileName(name) == file, "picked name #${name?.length} → ${NNOrigin.pickedFileName(name)}, not $file")

    // M5: media sources by scheme in any case (MAIN: `FILE:///…` and a scheme-less path missed its `file:` check)
    check(NNOrigin.scheme("FILE:///data/x") == "file" && NNOrigin.scheme("HTTPS://a/b") == "https" && NNOrigin.scheme("data:audio/wav;base64,AA") == "data" &&
        NNOrigin.scheme("asset:nn/public/a.mp4") == "asset", "schemes lowercased")
    for (u in listOf("data/data/$self/files/x", "/data/x", "video.mp4", "a/b:c", "", ":x")) check(NNOrigin.scheme(u) == null, "$u has no scheme: ${NNOrigin.scheme(u)}")

    // M17: logged URLs keep no query or fragment (tokens, invite codes, signatures)
    val logged = NNOrigin.redacted("image https://cdn.example.com/a.png?X-Amz-Signature=abc&token=s3cr3t#frag: 404 https://cdn.example.com/a.png?token=s3cr3t")
    check(logged == "image https://cdn.example.com/a.png: 404 https://cdn.example.com/a.png", "redacted: $logged")
    check(NNOrigin.redacted("cannot open myapp://invite?code=s3cr3t: x") == "cannot open myapp://invite: x" &&
        NNOrigin.redacted("image data:image/png;base64,${"A".repeat(5000)}: bad") == "image data:image/png;base64,…: bad" &&
        NNOrigin.redacted("image /a.png: gone") == "image /a.png: gone", "redacted others")
    if (failures > 0) { println("OriginTests: $failures failed"); exitProcess(1) }
    println("OriginTests: ok")
}

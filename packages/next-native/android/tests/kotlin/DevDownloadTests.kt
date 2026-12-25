// The dev client's bundle download (dev/NNDevDownload.kt) in a heap smaller than the file: run.sh starts it with
// -Xmx64m and a 160 MB body from a loopback server (Edge's islands bundle: 71 MB against a 192 MB heap limit; the
// base's `inputStream.readBytes()` grew its buffer to 128 MB and died, edge-island-ref-props-skeptic §3 item 2). The
// control reads the same body the base's way and must fail, so the bound is real. Also: the tag is the companion's
// ETag (SHA-256's first 16 bytes in hex), a dropped body leaves the old file whole.
import dev.nextnative.dev.NNDevDownload
import java.io.File
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { checks++; if (!ok) failures.add(message()) }

private const val SIZE = 160L shl 20

/** A server answering every request with `size` bytes of a fixed pattern; `dropAt`: the connection closes there. */
private fun serve(size: Long, dropAt: Long? = null): Int {
    val server = ServerSocket(0, 4, java.net.InetAddress.getLoopbackAddress())
    thread(isDaemon = true) {
        while (true) {
            val c = server.accept()
            thread(isDaemon = true) {
                c.use {
                    val input = c.getInputStream().bufferedReader()
                    while (input.readLine()?.isNotEmpty() == true) { /* request headers */ }
                    val out = c.getOutputStream().buffered(1 shl 16)
                    out.write("HTTP/1.1 200 OK\r\nContent-Length: $size\r\nConnection: close\r\n\r\n".toByteArray())
                    val chunk = pattern()
                    var sent = 0L
                    try {
                        while (sent < size) {
                            val n = minOf(chunk.size.toLong(), size - sent, (dropAt ?: Long.MAX_VALUE) - sent).toInt()
                            if (n <= 0) break
                            out.write(chunk, 0, n)
                            sent += n
                        }
                        out.flush()
                    } catch (e: Exception) { /* the client gave up (the control's OOM) */ }
                }
            }
        }
    }
    return server.localPort
}

private fun pattern() = ByteArray(1 shl 16) { (it * 31 + 7).toByte() }

private fun expectedTag(size: Long): String {
    val md = MessageDigest.getInstance("SHA-256")
    val chunk = pattern()
    var left = size
    while (left > 0) { val n = minOf(chunk.size.toLong(), left).toInt(); md.update(chunk, 0, n); left -= n }
    return md.digest().take(16).joinToString("") { "%02x".format(it) }
}

private fun open(port: Int) = URL("http://127.0.0.1:$port/").openConnection() as HttpURLConnection

fun main() {
    val dir = File(System.getProperty("java.io.tmpdir"), "nn-dev-download-" + ProcessHandle.current().pid()).apply { mkdirs() }
    try {
        val max = Runtime.getRuntime().maxMemory()
        check(max < SIZE) { "run with a heap below the body (-Xmx64m): max heap ${max shr 20} MB" }

        // the companion's ETag: SHA-256 of "abc", first 16 bytes
        check(NNDevDownload.tag("abc".toByteArray()) == "ba7816bf8f01cfea414140de5dae2223") { "tag(abc) = ${NNDevDownload.tag("abc".toByteArray())}" }
        check(NNDevDownload.tag(File(dir, "missing")) == null) { "tag of a missing file is not null" }

        // 1. the big body streams into the file; its tag is the file's and the body's
        val port = serve(SIZE)
        val dest = File(dir, "islands.js")
        val c = open(port)
        val tag = try { c.inputStream.use { NNDevDownload.save(it, dest, c.contentLengthLong) } } catch (e: Throwable) { failures.add("save: $e"); null } finally { c.disconnect() }
        check(dest.length() == SIZE) { "file ${dest.length()} bytes, not $SIZE" }
        val want = expectedTag(SIZE)
        check(tag == want) { "save's tag $tag, the body's $want" }
        check(NNDevDownload.tag(dest) == want) { "tag(file) ${NNDevDownload.tag(dest)}, the body's $want" }
        check(dir.listFiles()!!.none { it.name.endsWith(".tmp") }) { "a temp file is left" }

        // 2. a body that drops midway: an error, the old file stays whole, no temp file
        val drop = serve(SIZE, dropAt = 8L shl 20)
        val d = open(drop)
        val err = try { d.inputStream.use { NNDevDownload.save(it, dest, d.contentLengthLong) }; null } catch (e: Exception) { e } finally { d.disconnect() }
        check(err != null) { "a dropped body saved without an error" }
        check(dest.length() == SIZE && NNDevDownload.tag(dest) == want) { "a dropped body changed the file: ${dest.length()} bytes" }
        check(dir.listFiles()!!.none { it.name.endsWith(".tmp") }) { "a dropped body left a temp file" }

        // 3. control: the same body read whole, as the base did (NNDevClient.request: readBytes), runs out of heap
        val k = open(port)
        val control = try { k.inputStream.use { it.readBytes().size.toString() } } catch (e: OutOfMemoryError) { "OutOfMemoryError" } finally { k.disconnect() }
        check(control == "OutOfMemoryError") { "control: readBytes of $SIZE bytes did not run out of a ${max shr 20} MB heap ($control)" }
        println("control (the base's readBytes): $control")
    } finally {
        dir.deleteRecursively()
    }
    if (failures.isEmpty()) println("dev download: $checks checks passed")
    else { failures.forEach { println("FAIL: $it") }; println("dev download: ${failures.size} of $checks checks failed"); exitProcess(1) }
}

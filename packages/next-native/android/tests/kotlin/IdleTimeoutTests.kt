// The requests a page waits on (fetch(), route payloads, Server Actions: model/NNIdleTimeout.kt's waitLikeChrome) over
// a loopback HTTP/1.1 server: a chunked body quiet for longer than MAIN's read timeouts (NNHttp 30 s, NNFetch 60 s)
// and a response whose headers come that late both arrive whole, as in Chrome 157 (fetch-idle-timeout); a body whose
// connection drops still fails at once, a refused connection too, and connecting is bounded by TCP only, as Chrome's
// sockets (no connect timeout of its own: android-nav-leftovers; images and web islands' assets use it too).
// NN_IDLE_PAUSE_MS: the quiet time (61 000 by default; run.sh starts this first, in the background).
import dev.nextnative.model.waitLikeChrome
import java.io.IOException
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import kotlin.concurrent.thread
import kotlin.system.exitProcess

private val failures = java.util.Collections.synchronizedList(ArrayList<String>())
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { synchronized(failures) { checks++ }; if (!ok) failures.add(message()) }

/** A one-request server: `respond(socket)` after the request's headers are read. */
private fun serve(respond: (Socket) -> Unit): Int {
    val server = ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())
    thread(isDaemon = true) {
        server.use { s ->
            s.accept().use { c ->
                val input = c.getInputStream().bufferedReader()
                while (input.readLine()?.isNotEmpty() == true) { /* request headers */ }
                respond(c)
            }
        }
    }
    return server.localPort
}

private fun get(port: Int): Pair<String?, String?> {
    val c = URL("http://127.0.0.1:$port/").openConnection() as HttpURLConnection
    c.waitLikeChrome()
    return try { c.inputStream.use { String(it.readBytes()) } to null } catch (e: IOException) { null to e.toString() } finally { c.disconnect() }
}

private const val HEAD = "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"

fun main() {
    val pause = System.getenv("NN_IDLE_PAUSE_MS")?.toLongOrNull() ?: 61_000L
    // the settings themselves: no read timeout, no connect timeout of its own (TCP's bound)
    val probe = URL("http://127.0.0.1:1/").openConnection() as HttpURLConnection
    probe.waitLikeChrome()
    check(probe.readTimeout == 0 && probe.connectTimeout == 0) { "waitLikeChrome: read ${probe.readTimeout}, connect ${probe.connectTimeout}" }

    // 1. a body quiet for `pause` between its chunks; 2. headers `pause` late (both at once: one wait)
    val quiet = serve { c -> val o = c.getOutputStream(); o.write((HEAD + "6\r\nfirst \r\n").toByteArray()); o.flush(); Thread.sleep(pause); o.write("6\r\nsecond\r\n0\r\n\r\n".toByteArray()); o.flush() }
    val late = serve { c -> Thread.sleep(pause); val o = c.getOutputStream(); o.write((HEAD + "4\r\nlate\r\n0\r\n\r\n").toByteArray()); o.flush() }
    val t0 = System.nanoTime()
    var quietResult: Pair<String?, String?> = null to null
    val a = thread { quietResult = get(quiet) }
    val lateResult = get(late)
    a.join()
    val seconds = (System.nanoTime() - t0) / 1e9
    check(quietResult.first == "first second") { "a body quiet for $pause ms: ${quietResult.first ?: quietResult.second} after %.1f s".format(java.util.Locale.ROOT, seconds) }
    check(lateResult.first == "late") { "headers $pause ms late: ${lateResult.first ?: lateResult.second} after %.1f s".format(java.util.Locale.ROOT, seconds) }

    // 3. the connection drops inside the body (no last chunk): the read fails at once, as on MAIN (flight-resilience)
    val dropped = serve { c -> val o = c.getOutputStream(); o.write((HEAD + "6\r\nfirst \r\n").toByteArray()); o.flush(); Thread.sleep(200) }
    val t1 = System.nanoTime()
    val droppedResult = get(dropped)
    check(droppedResult.first == null && (System.nanoTime() - t1) / 1e9 < 10) { "a dropped body: ${droppedResult.first ?: droppedResult.second}" }

    // 4. a refused connection fails at once
    val closed = ServerSocket(0).use { it.localPort }
    val t2 = System.nanoTime()
    val refused = get(closed)
    check(refused.first == null && (System.nanoTime() - t2) / 1e9 < 10) { "a refused connection: ${refused.first ?: refused.second}" }

    if (failures.isNotEmpty()) {
        for (f in failures) println("FAIL: $f")
        println("IdleTimeoutTests: ${failures.size} of $checks checks failed")
        exitProcess(1)
    }
    println("IdleTimeoutTests: $checks checks passed (quiet ${pause} ms, %.1f s)".format(java.util.Locale.ROOT, seconds))
}

// The Android WebSocket client (js/NNWebSocket.kt) on the JVM: RFC 6455's frame codec (masking, the three length
// forms, fragmentation with a control frame between, close codes and reasons, strict UTF-8), the client's checks of
// server frames and of the handshake response (§4.1, §5, §7.4; the close codes Chrome 157 accepts), the URL split
// (what WHATWG keeps and java.net.URI rejects), and loopback connections (the handshake's headers and cookies, an echo,
// a server-initiated close, a client close; send / close after the connection ended; an IPv6 literal, a raw query).
// Chrome's behaviour against a real server: (the same page on the emulator).
import dev.nextnative.js.NNWebSocket
import java.io.ByteArrayInputStream
import java.net.CookieHandler
import java.net.ServerSocket
import java.net.URI
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { checks++; if (!ok) failures.add(message()) }
private fun eq(actual: Any?, expected: Any?, what: String) = check(actual == expected) { "$what: expected <$expected>, got <$actual>" }
private fun hex(s: String) = s.replace(" ", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
private fun ByteArray.hex() = joinToString(" ") { "%02x".format(it) }

private fun read(bytes: ByteArray): List<String> {
    val r = NNWebSocket.Reader(ByteArrayInputStream(bytes))
    val out = ArrayList<String>()
    try {
        while (out.lastOrNull()?.startsWith("close") != true) out.add(when (val m = r.next()) { // a close frame ends the reading
            is NNWebSocket.Message.Text -> "text ${m.text}"
            is NNWebSocket.Message.Binary -> "binary ${m.bytes.size}"
            is NNWebSocket.Message.Ping -> "ping ${String(m.payload)}"
            is NNWebSocket.Message.Close -> "close ${m.code} ${m.reason}"
        })
    } catch (e: NNWebSocket.Failure) { out.add("fail ${e.code}") } catch (e: java.io.EOFException) { out.add("eof") }
    return out
}

fun main() {
    // 1. client frames: RFC 6455 §5.7's masked "Hello", and the 7-bit / 16-bit / 64-bit length forms
    val mask = hex("37fa213d")
    eq(NNWebSocket.encode(1, "Hello".toByteArray(), mask).hex(), "81 85 37 fa 21 3d 7f 9f 4d 51 58", "masked Hello (§5.7)")
    for ((n, head) in listOf(125 to "82 fd", 126 to "82 fe 00 7e", 65535 to "82 fe ff ff", 65536 to "82 ff 00 00 00 00 00 01 00 00")) {
        val f = NNWebSocket.encode(2, ByteArray(n), mask)
        eq(f.copyOfRange(0, head.split(" ").size).hex(), head, "length $n header")
        eq(f.size, head.split(" ").size + 4 + n, "length $n frame size")
    }
    eq(NNWebSocket.closePayload(4000, "done").hex(), "0f a0 64 6f 6e 65", "close payload 4000 done")
    eq(NNWebSocket.closePayload(-2, "").size, 0, "close() without a code: an empty close frame")

    // 2. server frames → messages
    eq(read(hex("81 05 48656c6c6f")), listOf("text Hello", "eof"), "an unmasked text frame")
    eq(read(hex("01 03 48656c 89 02 6869 80 02 6c6f")), listOf("ping hi", "text Hello", "eof"), "fragments with a ping between")
    eq(read(hex("8a 00 82 02 0102")), listOf("binary 2", "eof"), "a pong is dropped")
    eq(read(hex("82 7e 0100") + ByteArray(256)), listOf("binary 256", "eof"), "16-bit length")
    eq(read(hex("82 7f 0000000000010000") + ByteArray(65536)), listOf("binary 65536", "eof"), "64-bit length")
    eq(read(hex("01 01 c3 80 01 a9")), listOf("text é", "eof"), "a UTF-8 sequence split across fragments")
    eq(read(hex("81 03 68ff69")), listOf("fail 1007"), "invalid UTF-8 fails with 1007")
    eq(read(hex("81 03 eda080")), listOf("fail 1007"), "an encoded surrogate fails")
    eq(read(hex("81 02 c080")), listOf("fail 1007"), "an overlong form fails")
    eq(read(hex("81 04 f4908080")), listOf("fail 1007"), "past U+10FFFF fails")
    eq(read(hex("81 02 c3")), listOf("eof"), "a truncated frame is the stream's end")
    eq(read(hex("81 01 c3")), listOf("fail 1007"), "a truncated sequence fails")
    eq(read(hex("c1 01 61")), listOf("fail 1002"), "a reserved bit fails with 1002")
    eq(read(hex("81 81 00000000 61")), listOf("fail 1002"), "a masked server frame fails")
    eq(read(hex("80 01 61")), listOf("fail 1002"), "a continuation without a message fails")
    eq(read(hex("01 01 61 01 01 62")), listOf("fail 1002"), "a new message inside a fragmented one fails")
    eq(read(hex("09 00")), listOf("fail 1002"), "a fragmented control frame fails")
    eq(read(hex("89 7e 007e") + ByteArray(126)), listOf("fail 1002"), "a control frame over 125 bytes fails")
    eq(read(hex("83 00")), listOf("fail 1002"), "an unknown opcode fails")

    // 3. close frames: Chrome 157 fails only the codes no endpoint may send (1005, 1006, 1015); reasons as UTF-8
    eq(read(hex("88 00")), listOf("close 1005 "), "an empty close frame: 1005")
    eq(read(hex("88 05 0fa1 627965")), listOf("close 4001 bye"), "close 4001 bye")
    eq(read(hex("88 01 03")), listOf("fail 1002"), "a 1-byte close payload fails")
    for (code in listOf(1005, 1006, 1015)) eq(read(hex("88 02") + byteArrayOf((code shr 8).toByte(), code.toByte())), listOf("fail 1002"), "close code $code fails")
    for (code in listOf(0, 999, 1000, 1003, 1004, 1007, 1012, 1014, 1016, 2999, 3000, 4999, 5000, 65535))
        eq(read(hex("88 02") + byteArrayOf((code shr 8).toByte(), code.toByte())), listOf("close $code "), "close code $code (Chrome takes it)")
    eq(read(hex("88 03 03e8 ff")), listOf("fail 1007"), "a close reason that is not UTF-8 fails")

    // 4. the handshake response (RFC 6455 §1.3's key and accept)
    val key = "dGhlIHNhbXBsZSBub25jZQ=="
    val ok = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"
    eq(NNWebSocket.checkHandshake("$ok\r\n", key, ""), "" to emptyList<String>(), "a valid response")
    eq(NNWebSocket.checkHandshake("${ok}Sec-WebSocket-Protocol: chat\r\nSet-Cookie: a=1\r\nset-cookie: b=2\r\n\r\n", key, "chat, superchat"),
        "chat" to listOf("a=1", "b=2"), "the chosen subprotocol and the Set-Cookie values")
    eq(NNWebSocket.checkHandshake(ok.replace("Connection: Upgrade", "Connection: keep-alive, Upgrade") + "\r\n", key, "").first, "", "Connection with several tokens")
    fun fails(head: String, offered: String = "") = try { NNWebSocket.checkHandshake(head, key, offered); false } catch (e: NNWebSocket.Failure) { e.code == 0 }
    check(fails("HTTP/1.1 404 Not Found\r\n\r\n")) { "a 404 fails the handshake" }
    check(fails(ok.replace("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", "x") + "\r\n")) { "a wrong accept fails" }
    check(fails(ok.replace("Upgrade: websocket", "Upgrade: h2c") + "\r\n")) { "a wrong Upgrade fails" }
    check(fails("${ok}Sec-WebSocket-Protocol: other\r\n\r\n", "chat")) { "a subprotocol nobody offered fails" }
    check(fails("${ok}Sec-WebSocket-Protocol: chat\r\n\r\n")) { "a subprotocol when none was offered fails" }
    check(fails("${ok}Sec-WebSocket-Extensions: permessage-deflate\r\n\r\n")) { "an extension nobody asked for fails" }
    val rest = ByteArrayInputStream("$ok\r\n".toByteArray() + hex("81 01 61"))
    NNWebSocket.readHead(rest)
    eq(read(rest.readBytes()), listOf("text a", "eof"), "readHead leaves the first frame in the stream")

    // 5. the URL split: websocket.js hands over WHATWG's serialization, which java.net.URI rejects in places
    fun t(url: String) = NNWebSocket.target(url)?.let { "${it.secure} ${it.host} ${it.port} ${it.hostHeader} ${it.path}" }
    eq(t("ws://localhost:3000/echo?q={}|^`"), "false localhost 3000 localhost:3000 /echo?q={}|^`", "a query with { } | ^ and a backtick")
    eq(t("ws://localhost/a|b"), "false localhost 80 localhost /a|b", "| in the path, the default port")
    eq(t("ws://my_host:81/"), "false my_host 81 my_host:81 /", "a host with _")
    eq(t("wss://[::1]:8443/x"), "true ::1 8443 [::1]:8443 /x", "an IPv6 literal: Host keeps one pair of brackets")
    eq(t("wss://example.com?a"), "true example.com 443 example.com /?a", "no path: /")
    eq(t("ws://u:p@example.com:90/"), "false example.com 90 example.com:90 /", "credentials stay out of the handshake")
    eq(t("http://example.com/"), null, "not a ws(s): URL")
    eq(NNWebSocket.cookieURI(NNWebSocket.target("ws://localhost:3000/echo?q={}|^`")!!).toString().startsWith("http://localhost:3000/echo"), true,
        "the handshake's cookie URL for a query java.net.URI rejects")

    // 6. loopback connections
    loopback()
    afterTheEnd()
    rawTarget()
    // 7. review-2 (sec-runtime-native): a frame header's length is not allocated before its bytes arrive; no CR / LF
    // reaches the handshake from the URL, protocols, origin or user agent; ws: follows the cleartext policy
    hugeFrameHeader()
    noHeaderInjection()
    cleartextPolicy()

    println("WebSocketTests: $checks checks, ${failures.size} failed")
    failures.forEach { println("FAIL $it") }
    if (failures.isNotEmpty()) exitProcess(1)
}

private fun loopback() {
    CookieHandler.setDefault(object : CookieHandler() {
        val stored = ArrayList<String>()
        override fun get(uri: URI, h: MutableMap<String, MutableList<String>>) =
            if (uri.scheme == "http" && uri.path == "/socket") hashMapOf("Cookie" to mutableListOf("sid=1")) else HashMap()
        override fun put(uri: URI, h: MutableMap<String, MutableList<String>>) { stored += h["Set-Cookie"].orEmpty().map { "$uri $it" } }
        override fun toString() = stored.joinToString()
    })
    val server = ServerSocket(0)
    val request = LinkedBlockingQueue<String>()
    val clientClose = LinkedBlockingQueue<String>()
    Thread {
        server.accept().use { s ->
            val input = s.getInputStream()
            val head = NNWebSocket.readHead(input)
            request.add(head)
            val key = Regex("Sec-WebSocket-Key: (.*)\r\n").find(head)!!.groupValues[1]
            val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
            s.getOutputStream().write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n" +
                "Sec-WebSocket-Protocol: chat\r\nSet-Cookie: ws=2; Path=/\r\n\r\n").toByteArray())
            fun frame(): Pair<Int, ByteArray> {
                val b0 = input.read(); val n = input.read() and 0x7f; val m = ByteArray(4).also { input.read(it) }
                val p = ByteArray(n).also { var at = 0; while (at < n) at += input.read(it, at, n - at) }
                return (b0 and 0x0f) to ByteArray(n) { (p[it].toInt() xor m[it and 3].toInt()).toByte() }
            }
            val (op, text) = frame()
            s.getOutputStream().write(byteArrayOf(0x81.toByte(), text.size.toByte()) + text) // echo
            s.getOutputStream().write(hex("88 05 0fa1 627965")) // close 4001 bye
            val (closeOp, payload) = frame()
            clientClose.add("$op ${String(text)} / $closeOp ${payload.hex()}")
        }
    }.apply { isDaemon = true }.start()
    val events = LinkedBlockingQueue<String>()
    val ws = NNWebSocket("ws://127.0.0.1:${server.localPort}/socket?x=1", "chat, superchat", "http://localhost:3000", "test-agent", "de-DE,de;q=0.9",
        extraHeaders = listOf("X-Next-Native" to "android; app=1.2.0; build=42; os=16")) { kind, a, b, c -> // app-vs-web-entry: the app's server
        events.add(listOfNotNull(kind, a?.let { if (it is ByteArray) "${it.size}" else "$it" }, b?.toString(), c?.toString()).joinToString(" "))
    }
    ws.start()
    eq(events.poll(5, TimeUnit.SECONDS), "open chat ", "loopback: open with the chosen protocol")
    ws.send("héllo")
    // the writer's "sent" and the reader's echo come from two threads: either may be first
    val two = listOf(events.poll(5, TimeUnit.SECONDS), events.poll(5, TimeUnit.SECONDS))
    check("sent 6.0" in two) { "loopback: sent (UTF-8 bytes): $two" }
    check("text héllo" in two) { "loopback: the echo: $two" }
    eq(events.poll(5, TimeUnit.SECONDS), "close 4001.0 bye true", "loopback: the server's close, clean")
    eq(clientClose.poll(5, TimeUnit.SECONDS), "1 héllo / 8 0f a1", "loopback: a masked text frame, then the close code echoed")
    val head = request.poll(1, TimeUnit.SECONDS) ?: ""
    check(head.startsWith("GET /socket?x=1 HTTP/1.1\r\nHost: 127.0.0.1:${server.localPort}\r\n")) { "loopback: request line and Host: $head" }
    for (h in listOf("Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13", "Origin: http://localhost:3000", "Cookie: sid=1",
        "Sec-WebSocket-Protocol: chat, superchat", "User-Agent: test-agent", "Accept-Language: de-DE,de;q=0.9",
        "X-Next-Native: android; app=1.2.0; build=42; os=16")) check(head.contains("$h\r\n")) { "loopback: the handshake sends $h: $head" }
    check(CookieHandler.getDefault().toString().contains("http://127.0.0.1:${server.localPort}/socket?x=1 ws=2; Path=/")) { "loopback: Set-Cookie stored for http://: ${CookieHandler.getDefault()}" }
    server.close()
}

/** A server that answers the handshake, then runs `then(socket, request head)`. Returns its port. */
private fun server(address: java.net.InetAddress? = null, then: (java.net.Socket, String) -> Unit): Int {
    val server = ServerSocket(0, 1, address)
    Thread {
        server.use { ss -> ss.accept().use { s ->
            val head = NNWebSocket.readHead(s.getInputStream())
            val key = Regex("Sec-WebSocket-Key: (.*)\r\n").find(head)!!.groupValues[1]
            val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
            s.getOutputStream().write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
            then(s, head)
        } }
    }.apply { isDaemon = true }.start()
    return server.localPort
}

private fun connect(url: String): Pair<NNWebSocket, LinkedBlockingQueue<String>> {
    val events = LinkedBlockingQueue<String>()
    val ws = NNWebSocket(url, "", "", "test-agent") { kind, a, b, c -> events.add(listOfNotNull(kind, a?.toString(), b?.toString(), c?.toString()).joinToString(" ")) }
    ws.start()
    return ws to events
}

/** JS may send or close after the connection ended natively and before its close event arrives (a handler answering
 *  the server's last message): nothing happens, as in Chrome and on iOS (it threw RejectedExecutionException into JS). */
private fun afterTheEnd() {
    for (end in listOf("close", "drop")) {
        val port = server { s, _ ->
            s.getOutputStream().write(hex("81 04 6c617374") + (if (end == "close") hex("88 02 03e8") else ByteArray(0))) // "last" (+ close 1000)
            s.getOutputStream().flush()
            Thread.sleep(200)
        }
        val (ws, events) = connect("ws://127.0.0.1:$port/")
        eq(events.poll(5, TimeUnit.SECONDS), "open  ", "after the $end: open")
        eq(events.poll(5, TimeUnit.SECONDS), "text last", "after the $end: the last message")
        val closed = events.poll(5, TimeUnit.SECONDS)
        eq(closed, if (end == "close") "close 1000.0  true" else "close 1006.0  false", "after the $end: the close event")
        val thrown = try { ws.send("ack"); ws.send(ByteArray(3)); ws.close(1000, ""); ws.close(-2, ""); null } catch (e: Exception) { e.toString() }
        eq(thrown, null, "after the $end: send() and close() do nothing")
        eq(events.poll(300, TimeUnit.MILLISECONDS), null, "after the $end: no more events")
    }
}

/** The request line keeps WHATWG's path and query bytes; an IPv6 literal's Host has one pair of brackets. */
private fun rawTarget() {
    val heads = LinkedBlockingQueue<String>()
    var port = server { s, head -> heads.add(head); s.getOutputStream().write(hex("88 02 03e8")); Thread.sleep(200) }
    var (_, events) = connect("ws://127.0.0.1:$port/a|b?q={}|^`")
    eq(events.poll(5, TimeUnit.SECONDS), "open  ", "a raw query: open")
    eq(heads.poll(5, TimeUnit.SECONDS)?.substringBefore("\r\nConnection"), "GET /a|b?q={}|^` HTTP/1.1\r\nHost: 127.0.0.1:$port", "a raw query: request line")
    val v6 = try { java.net.InetAddress.getByName("::1") } catch (e: Exception) { null }
    port = try { server(v6) { s, head -> heads.add(head); s.getOutputStream().write(hex("88 02 03e8")); Thread.sleep(200) } } catch (e: Exception) { println("WebSocketTests: no IPv6 loopback ($e)"); return }
    events = connect("ws://[::1]:$port/").second
    eq(events.poll(5, TimeUnit.SECONDS), "open  ", "IPv6: open")
    eq(heads.poll(5, TimeUnit.SECONDS)?.substringBefore("\r\nConnection"), "GET / HTTP/1.1\r\nHost: [::1]:$port", "IPv6: Host header")
}

/** A 10-byte header that announces a 2 GB frame, then the stream ends: an end of stream, not a 2 GB array first (an
 *  OutOfMemoryError on the reader thread ended the app). A fragmented message past the cap fails with 1009. */
private fun hugeFrameHeader() {
    val outcome = try { read(hex("82 7f 00 00 00 00 7f ff ff f0 01 02 03")).joinToString() } catch (e: Throwable) { e.toString() }
    eq(outcome, "eof", "a 2 GB frame header with 3 bytes after it: the stream's end, no allocation")
    val big = try { read(hex("02 7f 00 00 00 00 40 00 00 00") + hex("80 7f 00 00 00 00 40 00 00 00")).joinToString() } catch (e: Throwable) { e.toString() }
    check(big == "fail 1009" || big == "eof") { "two fragments announcing 2 GB together: 1009 or the stream's end, no allocation: $big" }
}

/** CR / LF in what goes into the handshake fails the connection before anything is sent (the request smuggled
 *  headers: `chat\r\nX-Injected: 1`). websocket.js refuses such protocols itself; the native call is reachable from
 *  any JS of the app's context. */
private fun noHeaderInjection() {
    for ((what, args) in listOf(
        "protocols" to listOf("ws://127.0.0.1:PORT/", "chat\r\nX-Injected: 1", "", "test-agent"),
        "path" to listOf("ws://127.0.0.1:PORT/a\r\nX-Injected: 1", "", "", "test-agent"),
        "origin" to listOf("ws://127.0.0.1:PORT/", "", "http://a\r\nX-Injected: 1", "test-agent"),
        "user agent" to listOf("ws://127.0.0.1:PORT/", "", "", "agent\nX-Injected: 1"),
    )) {
        val heads = LinkedBlockingQueue<String>()
        val port = server { s, head -> heads.add(head); s.getOutputStream().write(hex("88 02 03e8")); Thread.sleep(200) }
        val events = LinkedBlockingQueue<String>()
        NNWebSocket(args[0].replace("PORT", "$port"), args[1], args[2], args[3]) { kind, a, b, c -> events.add(listOfNotNull(kind, a?.toString(), b?.toString(), c?.toString()).joinToString(" ")) }.start()
        eq(events.poll(5, TimeUnit.SECONDS), "close 1006.0  error", "CR/LF in the $what: the connection fails")
        val head = heads.poll(500, TimeUnit.MILLISECONDS)
        check(head == null || !head.contains("X-Injected")) { "CR/LF in the $what: no injected header reached the server: $head" }
    }
}

/** ws: to a host the network security config keeps from cleartext fails as fetch() does (Android: the app's
 *  cleartextHosts; NNWebBridge passes NetworkSecurityPolicy's answer); wss: is not asked. */
private fun cleartextPolicy() {
    val heads = LinkedBlockingQueue<String>()
    val port = server { s, head -> heads.add(head); s.getOutputStream().write(hex("88 02 03e8")); Thread.sleep(200) }
    val events = LinkedBlockingQueue<String>()
    val asked = LinkedBlockingQueue<String>()
    NNWebSocket("ws://127.0.0.1:$port/", "", "", "test-agent", cleartextAllowed = { host -> asked.add(host); false }) { kind, a, b, c ->
        events.add(listOfNotNull(kind, a?.toString(), b?.toString(), c?.toString()).joinToString(" "))
    }.start()
    eq(events.poll(5, TimeUnit.SECONDS), "close 1006.0  error", "ws: to a host without cleartext: the connection fails")
    eq(asked.poll(1, TimeUnit.SECONDS), "127.0.0.1", "ws: asks the policy for its host")
    eq(heads.poll(500, TimeUnit.MILLISECONDS), null, "ws: without cleartext: nothing reached the server")
}

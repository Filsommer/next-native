// WebSocket for the JS runtime (src/runtime/web/websocket.js), the twin of ios/Runtime/JS/Web/NNWebSockets.swift: a lean
// RFC 6455 client over java.net.Socket / javax.net.ssl (no OkHttp, no android.*: run.sh's JVM harness tests its codec,
// tests/kotlin/WebSocketTests.kt). One reader thread per socket and one writer; events go to `events` on those threads
// (NNWebBridge posts them to nn-core). The handshake sends the process's cookies for the URL (java.net.CookieHandler:
// app/NNHttp's jar, the one fetch uses), the page's origin and the user agent, and stores the response's Set-Cookie.
// Close codes, reasons, wasClean and the error event follow Chrome: a failed handshake or an invalid frame (bad UTF-8,
// a reserved bit, a masked frame, a bad close code…) fails the connection (close 1002 / 1007 sent, "error" + 1006 to
// JS); a TCP connection that ends without a close frame closes it (1006, no error event).
//   events: "open" (protocol, extensions), "text" (String), "binary" (ByteArray), "sent" (bytes written, Double),
//           "close" (code Double, reason, true | false | "error")

package dev.nextnative.js

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.CookieHandler
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

class NNWebSocket(
    private val url: String,
    private val protocols: String,
    private val origin: String,
    private val userAgent: String,
    private val acceptLanguage: String = "", // app/NNHttp.kt's (Chrome sends it on the handshake too)
    /** Whether ws: (cleartext) may go to a host: NNWebBridge asks the network security config, as fetch() is checked. */
    private val cleartextAllowed: (String) -> Boolean = { true },
    /** Headers for the handshake to the app's server (X-Next-Native: NNWebBridge, when the URL is on its origin). */
    private val extraHeaders: List<Pair<String, String>> = emptyList(),
    private val events: (String, Any?, Any?, Any?) -> Unit,
) {
    /** A frame or handshake the protocol forbids: the connection fails with `code` sent (0: none, e.g. the handshake). */
    class Failure(val code: Int, message: String) : IOException(message)

    @Volatile private var socket: Socket? = null
    @Volatile private var output: OutputStream? = null
    @Volatile private var finished = false
    @Volatile private var closeSent = false
    @Volatile private var opened = false
    private val writer = Executors.newSingleThreadExecutor { r -> Thread(r, "nn-ws-writer").apply { isDaemon = true } }

    fun start() { Thread({ run() }, "nn-ws").apply { isDaemon = true }.start() }

    fun send(data: Any?) {
        val (op, bytes) = if (data is String) 1 to data.toByteArray(Charsets.UTF_8) else 2 to (data as? ByteArray ?: ByteArray(0))
        post {
            if (closeSent || finished) return@post
            if (write(encode(op, bytes))) events("sent", bytes.size.toDouble(), null, null)
        }
    }

    /** close(): code -2 sends a close frame without a status code. The server's echo ends the connection. */
    fun close(code: Int, reason: String) {
        post {
            if (closeSent || finished) return@post
            closeSent = true
            write(encode(8, closePayload(code, reason)))
            // the server should answer and end the TCP connection; give up after 10 s (1006, not clean)
            Thread({ Thread.sleep(10_000); if (!finished) end(1006, "", false) }, "nn-ws-close").apply { isDaemon = true }.start()
        }
    }

    /** No event: the JS runtime is gone, or JS failed the connection itself (close() while CONNECTING). */
    fun abort() {
        finished = true
        try { socket?.close() } catch (e: IOException) {}
        writer.shutdownNow()
    }

    /** Runs `task` on the writer, or nothing once the connection ended natively (its close event is on its way to JS,
     *  which may still send or close until it arrives: Chrome and iOS return there too). */
    private fun post(task: () -> Unit) {
        if (finished) return
        try { writer.execute(task) } catch (e: RejectedExecutionException) {}
    }

    private fun run() {
        try {
            val t = target(url) ?: throw Failure(0, "not a ws: or wss: URL")
            val (secure, host, port) = Triple(t.secure, t.host, t.port)
            // CR / LF / NUL in anything that goes into the handshake would add headers of the caller's choosing
            // (websocket.js refuses such protocols, but the native call is any JS's): fail before connecting
            if (listOf(t.path, t.hostHeader, protocols, origin, userAgent, acceptLanguage).any { v -> v.any { it == '\r' || it == '\n' || it == '\u0000' } })
                throw Failure(0, "a line break in the handshake")
            if (!secure && !cleartextAllowed(host)) throw Failure(0, "cleartext ws: to $host is not permitted (network security config)")
            var s = Socket()
            socket = s
            s.connect(InetSocketAddress(host, port), 30_000)
            if (secure) {
                val tls = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(s, host, port, true) as SSLSocket
                tls.startHandshake()
                if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, tls.session)) throw Failure(0, "certificate does not match $host")
                s = tls
                socket = s
            }
            if (finished) return s.close()
            s.tcpNoDelay = true
            s.soTimeout = 30_000
            val input = BufferedInputStream(s.getInputStream())
            output = s.getOutputStream()
            val key = Base64.getEncoder().encodeToString(ByteArray(16).also { random.nextBytes(it) })
            val httpURI = cookieURI(t) // the cookies of ws(s):// are http(s)://'s
            output!!.write(handshake(t, key, CookieHandler.getDefault()?.get(httpURI, HashMap())?.get("Cookie")?.firstOrNull()).toByteArray(Charsets.UTF_8))
            output!!.flush()
            val head = readHead(input)
            val (protocol, cookies) = checkHandshake(head, key, protocols)
            if (cookies.isNotEmpty()) CookieHandler.getDefault()?.put(httpURI, hashMapOf("Set-Cookie" to cookies.toMutableList()))
            s.soTimeout = 0
            if (finished) return
            opened = true
            events("open", protocol, "", null)
            read(input)
        } catch (e: Failure) {
            fail(e.code)
        } catch (e: OutOfMemoryError) { // a message the heap cannot hold (it ended the app, an uncaught error)
            fail(1009)
        } catch (e: Exception) {
            if (!opened) fail(0) else end(1006, "", false) // dropped (EOF, reset): no error event, as Chrome
        }
    }

    private fun read(input: InputStream) {
        val reader = Reader(input)
        while (!finished) {
            when (val m = reader.next()) {
                is Message.Text -> events("text", m.text, null, null)
                is Message.Binary -> events("binary", m.bytes, null, null)
                is Message.Ping -> post { if (!finished) write(encode(10, m.payload)) }
                is Message.Close -> {
                    if (!closeSent) { // the server closes: echo its code (RFC 6455 §5.5.1), then end
                        closeSent = true
                        post { write(encode(8, if (m.code == 1005) ByteArray(0) else closePayload(m.code, ""))); end(m.code, m.reason, true) }
                    } else end(m.code, m.reason, true)
                    return
                }
            }
        }
    }

    private fun fail(code: Int) {
        if (code != 0 && !closeSent) { closeSent = true; write(encode(8, closePayload(code, ""))) }
        end(1006, "", "error")
    }

    @Synchronized private fun end(code: Int, reason: String, clean: Any) {
        if (finished) return
        finished = true
        try { socket?.close() } catch (e: IOException) {}
        writer.shutdown()
        events("close", code.toDouble(), reason, clean)
    }

    private fun write(frame: ByteArray): Boolean = try {
        val out = output ?: throw IOException("not connected")
        synchronized(out) { out.write(frame); out.flush() }
        true
    } catch (e: IOException) { false }

    private fun handshake(t: Target, key: String, cookie: String?): String {
        return buildString {
            append("GET ${t.path} HTTP/1.1\r\nHost: ${t.hostHeader}\r\nConnection: Upgrade\r\nPragma: no-cache\r\nCache-Control: no-cache\r\n")
            append("User-Agent: $userAgent\r\nUpgrade: websocket\r\n")
            if (acceptLanguage.isNotEmpty()) append("Accept-Language: $acceptLanguage\r\n")
            if (origin.isNotEmpty()) append("Origin: $origin\r\n")
            for ((k, v) in extraHeaders) append("$k: $v\r\n")
            append("Sec-WebSocket-Version: 13\r\n")
            if (cookie != null) append("Cookie: $cookie\r\n")
            append("Sec-WebSocket-Key: $key\r\n")
            if (protocols.isNotEmpty()) append("Sec-WebSocket-Protocol: $protocols\r\n")
            append("\r\n")
        }
    }

    sealed class Message {
        class Text(val text: String) : Message()
        class Binary(val bytes: ByteArray) : Message()
        class Ping(val payload: ByteArray) : Message()
        class Close(val code: Int, val reason: String) : Message()
    }

    /** Server frames → messages: fragments joined, pongs dropped, every rule a client checks (RFC 6455 §5, §7.4). */
    class Reader(private val input: InputStream) {
        private var fragments: ByteArrayOutputStream? = null
        private var fragmentOp = 0

        fun next(): Message {
            while (true) {
                val b0 = byte()
                val b1 = byte()
                val fin = b0 and 0x80 != 0
                val op = b0 and 0x0f
                if (b0 and 0x70 != 0) throw Failure(1002, "a reserved bit is set")
                if (b1 and 0x80 != 0) throw Failure(1002, "a server frame is masked")
                var length = (b1 and 0x7f).toLong()
                if (length == 126L) length = ((byte() shl 8) or byte()).toLong()
                else if (length == 127L) { length = 0; repeat(8) { length = (length shl 8) or byte().toLong() } }
                if (length < 0 || length + (fragments?.size() ?: 0) > MAX_MESSAGE) throw Failure(1009, "a message is too big")
                val payload = payload(length.toInt())
                if (op >= 8) {
                    if (!fin || payload.size > 125) throw Failure(1002, "a control frame is fragmented or too long")
                    when (op) {
                        8 -> return close(payload)
                        9 -> return Message.Ping(payload)
                        10 -> continue
                        else -> throw Failure(1002, "unknown opcode $op")
                    }
                }
                when (op) {
                    0 -> {
                        val f = fragments ?: throw Failure(1002, "a continuation frame without a message")
                        f.write(payload)
                        if (!fin) continue
                        fragments = null
                        return message(fragmentOp, f.toByteArray())
                    }
                    1, 2 -> {
                        if (fragments != null) throw Failure(1002, "a new message inside a fragmented one")
                        if (fin) return message(op, payload)
                        fragmentOp = op
                        fragments = ByteArrayOutputStream().apply { write(payload) }
                    }
                    else -> throw Failure(1002, "unknown opcode $op")
                }
            }
        }

        private fun byte(): Int { val b = input.read(); if (b < 0) throw EOFException(); return b }

        /** `length` bytes, the array growing as they arrive (a header can announce 2 GB and send 3 bytes). */
        private fun payload(length: Int): ByteArray {
            if (length <= 65536) return ByteArray(length).also { readFully(it, length) }
            val out = ByteArrayOutputStream(65536)
            val chunk = ByteArray(65536)
            var left = length
            while (left > 0) { val n = minOf(left, chunk.size); readFully(chunk, n); out.write(chunk, 0, n); left -= n }
            return out.toByteArray()
        }

        private fun readFully(into: ByteArray, n: Int) {
            var at = 0
            while (at < n) { val r = input.read(into, at, n - at); if (r < 0) throw EOFException(); at += r }
        }

        private fun message(op: Int, bytes: ByteArray): Message =
            if (op == 2) Message.Binary(bytes) else Message.Text(utf8(bytes) ?: throw Failure(1007, "a text message is not UTF-8"))

        private fun close(payload: ByteArray): Message {
            if (payload.isEmpty()) return Message.Close(1005, "")
            if (payload.size == 1) throw Failure(1002, "a close frame with a 1-byte payload")
            val code = ((payload[0].toInt() and 0xff) shl 8) or (payload[1].toInt() and 0xff)
            if (!validReceivedCloseCode(code)) throw Failure(1002, "close code $code")
            val reason = utf8(payload.copyOfRange(2, payload.size)) ?: throw Failure(1007, "a close reason is not UTF-8")
            return Message.Close(code, reason)
        }
    }

    companion object {
        private const val GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        /** The largest message (a frame, or a fragmented message joined): what a JVM array holds. */
        const val MAX_MESSAGE = Int.MAX_VALUE - 8L
        private val random = SecureRandom()

        /** A client frame: FIN, `op`, masked with a fresh key. */
        fun encode(op: Int, payload: ByteArray, mask: ByteArray = ByteArray(4).also { random.nextBytes(it) }): ByteArray {
            val n = payload.size
            val head = if (n < 126) 2 else if (n < 65536) 4 else 10
            val out = ByteArray(head + 4 + n)
            out[0] = (0x80 or op).toByte()
            when (head) {
                2 -> out[1] = (0x80 or n).toByte()
                4 -> { out[1] = (0x80 or 126).toByte(); out[2] = (n shr 8).toByte(); out[3] = n.toByte() }
                else -> { out[1] = (0x80 or 127).toByte(); for (i in 0 until 8) out[2 + i] = (n.toLong() shr (56 - 8 * i)).toByte() }
            }
            System.arraycopy(mask, 0, out, head, 4)
            for (i in 0 until n) out[head + 4 + i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
            return out
        }

        fun closePayload(code: Int, reason: String): ByteArray {
            if (code < 0) return ByteArray(0)
            val r = reason.toByteArray(Charsets.UTF_8)
            return byteArrayOf((code shr 8).toByte(), code.toByte()) + r
        }

        /** The close codes Chrome 157 takes from a server: all but the three that must never be sent (1005, 1006, 1015). */
        fun validReceivedCloseCode(code: Int) = code != 1005 && code != 1006 && code != 1015

        /** A ws(s): URL as websocket.js serialized it (WHATWG): split by hand, as java.net.URI rejects what WHATWG keeps
         *  (`{ } | ^` and a backtick in the query, `|` in the path, `_` in a host). */
        class Target(val secure: Boolean, val host: String, val port: Int, val hostHeader: String, val path: String)

        fun target(url: String): Target? {
            val m = Regex("^(wss?)://([^/?#]*)([^#]*)", RegexOption.IGNORE_CASE).find(url) ?: return null
            val secure = m.groupValues[1].equals("wss", true)
            val authority = m.groupValues[2].substringAfterLast('@') // no credentials in a handshake (Chrome's Host has none)
            val ipv6 = authority.startsWith("[")
            val end = if (ipv6) authority.indexOf(']').takeIf { it > 0 } ?: return null else -1
            val colon = authority.indexOf(':', end + 1)
            val hostHeader = if (colon < 0) authority else authority.substring(0, colon) + (authority.substring(colon + 1).let { if (it.isEmpty()) "" else ":$it" })
            val host = if (ipv6) authority.substring(1, end) else if (colon < 0) authority else authority.substring(0, colon)
            val port = if (colon < 0 || colon == authority.length - 1) (if (secure) 443 else 80) else authority.substring(colon + 1).toIntOrNull() ?: return null
            if (host.isEmpty()) return null
            return Target(secure, host, port, hostHeader, m.groupValues[3].let { if (it.startsWith("/")) it else "/$it" })
        }

        /** The http(s): URL whose cookies the handshake sends and keeps. */
        fun cookieURI(t: Target): URI {
            val scheme = if (t.secure) "https" else "http"
            return try { URI("$scheme://${t.hostHeader}${t.path}") } catch (e: Exception) {
                URI(scheme, null, t.host, t.port, t.path.substringBefore('?'), null, null) // quotes what URI(String) rejects
            }
        }

        /** Strict UTF-8 (no overlongs, surrogates or code points past U+10FFFF), or null. */
        fun utf8(b: ByteArray): String? {
            var i = 0
            while (i < b.size) {
                val c = b[i].toInt() and 0xff
                val need = when { c < 0x80 -> 0; c in 0xc2..0xdf -> 1; c in 0xe0..0xef -> 2; c in 0xf0..0xf4 -> 3; else -> return null }
                if (i + need >= b.size) return null
                for (k in 1..need) {
                    val d = b[i + k].toInt() and 0xff
                    val lo = if (k == 1) when (c) { 0xe0 -> 0xa0; 0xf0 -> 0x90; else -> 0x80 } else 0x80
                    val hi = if (k == 1) when (c) { 0xed -> 0x9f; 0xf4 -> 0x8f; else -> 0xbf } else 0xbf
                    if (d < lo || d > hi) return null
                }
                i += need + 1
            }
            return String(b, Charsets.UTF_8)
        }

        /** The handshake response's head (status line + headers), read byte by byte up to the blank line. */
        fun readHead(input: InputStream): String {
            val out = ByteArrayOutputStream()
            var last = 0
            while (true) {
                val b = input.read()
                if (b < 0) throw Failure(0, "the connection closed during the handshake")
                out.write(b)
                last = (last shl 8) or b
                if (last == 0x0d0a0d0a) return String(out.toByteArray(), Charsets.ISO_8859_1)
                if (out.size() > 65536) throw Failure(0, "the handshake response is too long")
            }
        }

        /** RFC 6455 §4.1's checks of the server's handshake → (the protocol it chose, its Set-Cookie values). */
        fun checkHandshake(head: String, key: String, offered: String): Pair<String, List<String>> {
            val lines = head.split("\r\n")
            val status = lines.first().split(" ")
            if (status.size < 2 || !status[0].startsWith("HTTP/1.1") || status[1] != "101") throw Failure(0, "unexpected response: ${lines.first()}")
            val headers = HashMap<String, MutableList<String>>()
            for (line in lines.drop(1)) {
                val colon = line.indexOf(':')
                if (colon <= 0) continue
                headers.getOrPut(line.substring(0, colon).trim().lowercase()) { ArrayList() }.add(line.substring(colon + 1).trim())
            }
            fun one(name: String) = headers[name]?.joinToString(", ")
            if (!one("upgrade").equals("websocket", true)) throw Failure(0, "Upgrade is not websocket")
            if (one("connection")?.split(',')?.none { it.trim().equals("upgrade", true) } != false) throw Failure(0, "Connection is not Upgrade")
            val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + GUID).toByteArray(Charsets.ISO_8859_1)))
            if (one("sec-websocket-accept") != accept) throw Failure(0, "wrong Sec-WebSocket-Accept")
            if (headers.containsKey("sec-websocket-extensions")) throw Failure(0, "an extension nobody asked for")
            val protocol = one("sec-websocket-protocol") ?: ""
            if (protocol.isNotEmpty() && offered.split(',').none { it.trim() == protocol }) throw Failure(0, "a subprotocol nobody asked for: $protocol")
            if (protocol.isEmpty() && headers.containsKey("sec-websocket-protocol")) throw Failure(0, "an empty Sec-WebSocket-Protocol")
            return protocol to (headers["set-cookie"] ?: emptyList())
        }
    }
}

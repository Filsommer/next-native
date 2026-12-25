// A JSON-over-WebSocket connection that reconnects with backoff (0.25 s doubling to 5 s) until stopped, the twin of
// ios/Runtime/Dev/NNSocket.swift. A small RFC 6455 client on java.net.Socket (no OkHttp, no AndroidX): text and binary
// messages with fragmentation, ping/pong, close; frames to the server are masked. One reader thread per socket; `send`
// from any thread. Through `adb reverse` the servers are `localhost` on the emulator and on a USB phone alike
//. Debug builds only.

package dev.nextnative.dev

import android.util.Base64
import android.util.Log
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.security.SecureRandom

/** `url` is asked at each connection (next dev's HMR socket is below next.config basePath, known once the bundle loads). */
class NNSocket(private val url: () -> String, private val name: String) {
    constructor(url: String, name: String) : this({ url }, name)

    /** A connection was established; true for a reconnection. On the socket's thread. */
    @Volatile var onOpen: ((Boolean) -> Unit)? = null
    /** A text message parsed as a JSON object. On the socket's thread. */
    @Volatile var onMessage: ((Map<String, Any?>) -> Unit)? = null
    /** Binary messages (next dev: React debug chunks; unused on Android so far). */
    @Volatile var onData: ((ByteArray) -> Unit)? = null

    @Volatile var isOpen = false
        private set
    @Volatile private var stopped = false
    @Volatile private var socket: Socket? = null
    private var out: OutputStream? = null
    private var opened = false
    private var delayMs = 250L
    private val wake = Object()
    private var thread: Thread? = null
    private val random = SecureRandom()
    /** Frames go out on a thread of their own: callers include main (no network there) and nn-core (never blocks). */
    private val writer = java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "nn-dev-$name-out").apply { isDaemon = true } }

    fun start() {
        thread = Thread({ loop() }, "nn-dev-$name").apply { isDaemon = true; start() }
    }

    fun stop() {
        stopped = true
        writer.shutdown() // its thread ends (one per socket was left for the process's life); frames queued still go
        try { socket?.close() } catch (e: IOException) {}
        retryNow()
    }

    /** Skips the rest of the current backoff wait. */
    fun retryNow() = synchronized(wake) { wake.notifyAll() }

    /** Drops the current connection (or attempt) and connects again at once: `url` changed (next dev never answers an
     *  HMR upgrade outside next.config basePath; the attempt would wait forever). */
    fun reconnect() {
        try { socket?.close() } catch (e: IOException) {}
        retryNow()
    }

    /** Sends a JSON message when connected (dropped otherwise, as on iOS). */
    fun send(message: Map<String, Any?>) {
        if (!isOpen) return
        sendFrame(0x1, NNJSONWriter.write(message).toByteArray(Charsets.UTF_8))
    }

    private fun loop() {
        while (!stopped) {
            try {
                connectOnce()
            } catch (e: Exception) {
                if (!stopped && opened) Log.d(NNDevLog.TAG, "$name: ${e.message}")
            }
            isOpen = false
            try { socket?.close() } catch (e: IOException) {}
            socket = null
            if (stopped) break
            synchronized(wake) { try { wake.wait(delayMs) } catch (e: InterruptedException) {} }
            delayMs = minOf(delayMs * 2, 5000)
        }
    }

    private fun connectOnce() {
        val u = URI(url())
        val port = if (u.port > 0) u.port else if (u.scheme == "wss") 443 else 80
        val s = Socket()
        socket = s
        s.tcpNoDelay = true
        s.connect(InetSocketAddress(u.host, port), 3000)
        val o = s.getOutputStream()
        val input = BufferedInputStream(s.getInputStream(), 64 * 1024)
        val key = Base64.encodeToString(ByteArray(16).also(random::nextBytes), Base64.NO_WRAP)
        val path = (u.rawPath?.takeIf { it.isNotEmpty() } ?: "/") + (u.rawQuery?.let { "?$it" } ?: "")
        o.write(("GET $path HTTP/1.1\r\nHost: ${u.host}:$port\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
            "Sec-WebSocket-Key: $key\r\nSec-WebSocket-Version: 13\r\nUser-Agent: next-native-android\r\n\r\n").toByteArray())
        o.flush()
        val status = readHeaders(input)
        if (!status.startsWith("HTTP/1.1 101")) throw IOException("handshake: $status")
        synchronized(this) { out = o }
        isOpen = true
        delayMs = 250
        val reconnected = opened
        opened = true
        onOpen?.invoke(reconnected)
        readFrames(input)
    }

    private fun readHeaders(input: InputStream): String {
        val sb = StringBuilder()
        while (!sb.endsWith("\r\n\r\n")) {
            val c = input.read()
            if (c < 0) throw IOException("closed during the handshake")
            sb.append(c.toChar())
            if (sb.length > 16 * 1024) throw IOException("handshake too long")
        }
        return sb.lineSequence().first()
    }

    private fun readFrames(input: InputStream) {
        val message = ByteArrayOutputStream()
        var messageOpcode = 0
        while (!stopped) {
            val b0 = input.read()
            if (b0 < 0) return
            val b1 = input.read()
            if (b1 < 0) return
            val fin = b0 and 0x80 != 0
            val opcode = b0 and 0x0f
            var len = (b1 and 0x7f).toLong()
            if (len == 126L) len = ((input.read() shl 8) or input.read()).toLong()
            else if (len == 127L) { len = 0; repeat(8) { len = (len shl 8) or input.read().toLong() } }
            if (len < 0 || len > (64L shl 20)) throw IOException("frame of $len bytes")
            val mask = if (b1 and 0x80 != 0) ByteArray(4).also { readFully(input, it) } else null
            val payload = ByteArray(len.toInt())
            readFully(input, payload)
            if (mask != null) for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
            when (opcode) {
                0x0, 0x1, 0x2 -> {
                    if (opcode != 0) { messageOpcode = opcode; message.reset() }
                    message.write(payload)
                    if (fin) {
                        val bytes = message.toByteArray()
                        message.reset()
                        if (messageOpcode == 0x1) deliver(bytes) else onData?.invoke(bytes)
                    }
                }
                0x8 -> { sendFrame(0x8, payload.copyOf(minOf(2, payload.size))); return }
                0x9 -> sendFrame(0xA, payload)
                else -> {}
            }
        }
    }

    private fun deliver(bytes: ByteArray) {
        val json = try { NNJSON.parse(bytes) } catch (e: Exception) { null }
        @Suppress("UNCHECKED_CAST")
        (json as? Map<String, Any?>)?.let { m ->
            try { onMessage?.invoke(m) } catch (e: Throwable) { Log.e(NNDevLog.TAG, "$name message ${m["type"]}: $e", e) }
        }
    }

    private fun readFully(input: InputStream, buf: ByteArray) {
        var off = 0
        while (off < buf.size) {
            val n = input.read(buf, off, buf.size - off)
            if (n < 0) throw IOException("closed mid-frame")
            off += n
        }
    }

    private fun sendFrame(opcode: Int, data: ByteArray) {
        if (!stopped) try { writer.execute { writeFrame(opcode, data) } } catch (e: java.util.concurrent.RejectedExecutionException) {} // (stopped meanwhile)
    }

    private fun writeFrame(opcode: Int, data: ByteArray) {
        val mask = ByteArray(4).also(random::nextBytes)
        val b = ByteArrayOutputStream(data.size + 14)
        b.write(0x80 or opcode)
        when {
            data.size < 126 -> b.write(0x80 or data.size)
            data.size < 65536 -> { b.write(0x80 or 126); b.write(data.size shr 8); b.write(data.size and 0xff) }
            else -> { b.write(0x80 or 127); for (i in 7 downTo 0) b.write(((data.size.toLong() shr (8 * i)) and 0xff).toInt()) }
        }
        b.write(mask)
        for (i in data.indices) b.write(data[i].toInt() xor mask[i and 3].toInt())
        try {
            synchronized(this) { out?.let { it.write(b.toByteArray()); it.flush() } }
        } catch (e: IOException) {
            try { socket?.close() } catch (x: IOException) {}
        }
    }
}

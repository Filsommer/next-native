// React's debug channel for the dev inspector (SPEC §13.3), the twin of ios/Runtime/Inspector/NNDebugChannel.swift.
// Next 16 renders dev payloads with a separate debug stream: the server components' ReactComponentInfo rows
// (`{name, env, owner, stack, props}`) and every element's creation stack (`[[function, file, line, column, enclosing
// line, enclosing column, async]]`) are not in the RSC response but go to the HMR socket of the document that made the
// request, as binary frames `[0][id length][request id][Flight rows]`. The dev client's HMR socket connects with
// `?id=<session>`, its route requests send that session and their own id (`x-nextjs-html-request-id`,
// `x-nextjs-request-id`: nav/NNRouteStream.debugIds), and dev payloads keep the row ids their elements point at
// (flight/FlightDebugSlots). Debug builds only (dev/ is left out of release builds); no android.* (the JVM tests run it).
// Any thread: frames arrive on the socket's reader, rows are read on nn-core.

package dev.nextnative.dev

import dev.nextnative.flight.FlightTokenizer
import dev.nextnative.model.NNJSON

class NNDebugChannel(
    /** The "document" this shell is to `next dev`. */
    val session: String = "nn-" + java.util.UUID.randomUUID().toString().take(8),
) {
    private var requests = 0
    /** Raw rows per request id, oldest first; the last `keep` requests are kept. */
    private val streams = ArrayList<Pair<String, java.io.ByteArrayOutputStream>>()
    private val parsed = HashMap<String, Map<Long, Any?>>()
    private val keep = 32

    @Synchronized fun nextRequestId(): String {
        requests += 1
        return "$session-$requests"
    }

    /** One binary frame of the HMR socket. */
    @Synchronized fun receive(frame: ByteArray) {
        if (frame.size < 2 || frame[0].toInt() != 0) return // 0: REACT_DEBUG_CHUNK
        val n = frame[1].toInt() and 0xff
        if (frame.size <= 2 + n) return
        val id = String(frame, 2, n, Charsets.UTF_8)
        if (!id.startsWith(session)) return
        val stream = streams.firstOrNull { it.first == id }?.second ?: java.io.ByteArrayOutputStream().also {
            streams.add(id to it)
            if (streams.size > keep) parsed.remove(streams.removeAt(0).first)
        }
        stream.write(frame, 2 + n, frame.size - 2 - n)
        parsed.remove(id)
    }

    /** A model row of `request`'s debug stream as JSON (`"$<hex>"` references left as strings), null if it never came. */
    fun row(hex: String, request: String): Any? = hex.toLongOrNull(16)?.let { rows(request)[it] }

    /** Resolves `"$<hex>"` against the request's rows; any other value is returned as is. */
    fun deref(value: Any?, request: String): Any? {
        val s = value as? String ?: return value
        if (!s.startsWith("$")) return value
        val id = s.substring(1).toLongOrNull(16) ?: return value
        return rows(request)[id]
    }

    @Synchronized private fun rows(request: String): Map<Long, Any?> {
        parsed[request]?.let { return it }
        val bytes = streams.firstOrNull { it.first == request }?.second?.toByteArray() ?: return emptyMap()
        val out = HashMap<Long, Any?>()
        FlightTokenizer().feed(bytes) { row -> // a row still arriving is left out
            if (row.tag != 0) return@feed
            try { out[row.id] = NNJSON.parse(row.body.toByteArray()) } catch (e: Exception) {}
        }
        parsed[request] = out
        return out
    }
}

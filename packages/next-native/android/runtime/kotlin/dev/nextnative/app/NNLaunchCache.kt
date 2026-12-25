// Public, unembedded launch pages only. Never read the old file, even if cleanup failed.
package dev.nextnative.app

import java.io.File
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

class NNLaunchCache(directory: File) {
    private val file = File(directory, "public-launch-v6.rsc")
    private val tmp = File(directory, "public-launch-v6.rsc.tmp")
    private var generation = 0

    init {
        // v1 lacked credential checks, v2 misread quoted directives, v3 had no expiry,
        // v4 could outlive Expires or s-maxage, v5 could contain an unchecked Vary variant.
        for (name in listOf("last-launch.rsc", "public-launch.rsc", "public-launch-v3.rsc", "public-launch-v4.rsc", "public-launch-v5.rsc")) {
            File(directory, name).delete()
            File(directory, "$name.tmp").delete()
        }
    }

    class Request internal constructor(internal val generation: Int, internal val sent: Long)
    class Permit internal constructor(internal val request: Request, internal val until: Long)

    /** Take before sending. A sign-out on any route fences off pending answers. */
    @Synchronized fun begin(now: Long = System.currentTimeMillis()) = Request(generation, now)

    @Synchronized fun invalidate() {
        generation++
        file.delete()
    }

    companion object {
        fun anonymous(url: java.net.URL, headers: List<Pair<String, String>>): Boolean =
            url.userInfo == null && headers.none { it.first.lowercase() in listOf("cookie", "authorization", "proxy-authorization") }

        // Commas inside quoted extension values are data. A backslash quotes the next
        // character inside a string. Reject an unterminated string even after public.
        private fun directives(value: String): List<String>? {
            val fields = mutableListOf<String>()
            var start = 0
            var quoted = false
            var escaped = false
            for ((i, c) in value.withIndex()) when {
                escaped -> escaped = false
                quoted && c == '\\' -> escaped = true
                c == '"' -> quoted = !quoted
                !quoted && c == ',' -> {
                    fields.add(value.substring(start, i))
                    start = i + 1
                }
            }
            if (quoted) return null
            fields.add(value.substring(start))
            return fields
        }

        // Bound the arithmetic even on a hostile header. Reject overflow instead of truncating Age.
        private fun seconds(value: String): Long? =
            if (value.all { it in '0'..'9' }) value.toLongOrNull()?.takeIf { it <= 2_147_483_648L } else null

        private fun httpDate(value: String): Long? {
            val format = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US)
            format.timeZone = TimeZone.getTimeZone("GMT")
            format.isLenient = false
            val date = format.parse(value, java.text.ParsePosition(0)) ?: return null
            return date.time.takeIf { format.format(date) == value }
        }

        /** A sharing signal and a bounded offline lifetime. Revalidation wins over stale-if-error. */
        fun permit(status: Int, headers: List<Pair<String, String>>, started: Request): Permit? =
            sharedUntil(status, headers, started.sent, prefetch = false)?.let { Permit(started, it) }

        /** The in-memory prefetch is decoded already, but its referring page (Next-Url) changes. */
        fun sharedUntil(status: Int, headers: List<Pair<String, String>>, sent: Long, prefetch: Boolean): Long? {
            if (status != 200) return null
            var shared = false
            var revalidate = false
            val limits = mutableMapOf<String, Long>()
            var age: Long? = null
            var date: Long? = null
            var expires = false
            for ((name, value) in headers) when (name.lowercase()) {
                "set-cookie" -> return null
                // NNRouteRequest launches with RSC 1, the constant whole-route tree and
                // no other router fields. System headers can change between launches.
                "vary" -> for (field in value.lowercase().split(',')) when (field.trim()) {
                    "", "rsc", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch" -> continue
                    "next-url" -> if (prefetch) return null
                    "accept-encoding" -> if (!prefetch) return null
                    else -> return null
                }
                "age" -> if (age != null) return null else age = seconds(value.trim()) ?: return null
                "date" -> if (date != null) return null else date = httpDate(value) ?: return null
                "expires" -> expires = true
                "cache-control" -> for (field in directives(value.lowercase()) ?: return null) when (val key = field.substringBefore('=').trim()) {
                    "private", "no-store", "no-cache" -> return null
                    "public" -> if ('=' !in field) shared = true
                    "must-revalidate", "proxy-revalidate" -> revalidate = true
                    "max-age", "s-maxage", "stale-if-error" -> {
                        if (key in limits) return null
                        limits[key] = seconds(field.substringAfter('=', "").trim()) ?: return null
                    }
                }
            }
            val sharedLimit = limits["s-maxage"]
            if (!shared && (sharedLimit ?: 0) <= 0) return null
            // Only max-age overrides Expires on this device. We don't interpret Expires dates.
            if (expires && "max-age" !in limits) return null
            val fresh = limits["max-age"] ?: sharedLimit ?: 0
            val grace = if (prefetch || revalidate) 0 else limits["stale-if-error"] ?: 0
            // Borrowing the shared lifetime also requires revalidation at its deadline (RFC 9111 §5.2.2.10).
            val lifetime = minOf(fresh + grace, sharedLimit ?: Long.MAX_VALUE)
            if (lifetime <= 0) return null
            // RFC 9111 §4.2.3: count transport and streaming time, including time before the write.
            val origin = minOf(sent - (age ?: 0) * 1000, date ?: sent)
            val until = origin + lifetime * 1000
            return if (until > sent) until else null
        }
    }

    private fun prefix(key: String, route: String) = "nn-last-launch 6\n$key\n$route\n".toByteArray()

    @Synchronized fun save(body: ByteArray, key: String, route: String, permit: Permit) {
        if (generation != permit.request.generation) return
        try {
            file.parentFile?.mkdirs()
            tmp.outputStream().use {
                it.write(prefix(key, route))
                it.write("${permit.request.sent} ${permit.until}\n".toByteArray())
                it.write(body)
            }
            if (!tmp.renameTo(file)) tmp.delete()
        } catch (_: Exception) { tmp.delete() }
    }

    @Synchronized fun read(key: String, route: String, now: Long? = null): ByteArray? {
        return try {
            if (!file.exists()) return null
            val data = file.readBytes()
            val prefix = prefix(key, route)
            if (data.size < prefix.size || prefix.indices.any { data[it] != prefix[it] }) return null
            val end = (prefix.size until minOf(data.size, prefix.size + 42)).firstOrNull { data[it] == 10.toByte() } ?: return null
            val times = String(data, prefix.size, end - prefix.size, Charsets.UTF_8).split(' ')
            if (times.size != 2) return null
            val sent = times[0].toLongOrNull() ?: return null
            val until = times[1].toLongOrNull() ?: return null
            val ms = now ?: System.currentTimeMillis()
            if (ms < sent || ms >= until) null else data.copyOfRange(end + 1, data.size)
        } catch (_: Exception) { null }
    }
}

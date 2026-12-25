// What the error page says when the app's server gives no page it can render, with the fix (device-run-friction).
// Pure, JVM-tested (tests/kotlin/ServerHintsTests.kt). Swift twin: Model/NNServerHints.swift (the same texts).
//   unadoptable(key, origin, app, refused)   a server running another deployment the app could not adopt (NNNavigator)
//   network(message, server)        a request that failed on the network (NNHttp's exception message), for a server on
//                                   the local network, or plain HTTP the build may not use
//   connectivity(message)           any other connection failure (offline, no route, DNS, refused, timed out): OFFLINE
package dev.nextnative.model

object NNServerHints {
    /** The build id of `next dev`'s payloads (NNNavigator.DEV_BUILD_ID). */
    const val DEV_BUILD_ID = "development"

    /** Why a release build shows no payload from the server at `origin` running deployment `key` (null: none named) it
     *  could not adopt, `app` the deployment the app runs. A server that runs another build of the same app (a
     *  `next start` started before the latest `next build`) is the case met first, so it comes first. */
    fun unadoptable(key: String?, origin: String?, app: String?, refused: String? = null): String = when {
        // why the app refused that deployment for integrity (NNOTASigning: not signed with its key, older than the one it
        // runs, a file changed on the way)
        key != null && refused != null -> "The server at $origin runs deployment $key, which this app refused: $refused."
        key == DEV_BUILD_ID -> "The server at $origin runs next dev: a release build renders only a production deployment (next build && next start, built with withNextNative). Run a dev build against next dev."
        key == null -> "The server at $origin names no deployment (built without withNextNative?)."
        app == null || app == key -> "The server at $origin runs deployment $key, which this app could not adopt (published without withNextNative, or for another native runtime)."
        else -> "The server at $origin runs deployment $key and this app $app: it could not adopt the server's. " +
            "Most often the server runs an older or newer build of this app (next start keeps serving the build it started with): restart next start after next build, or rebuild the app against the server's build. " +
            "Else $key was published without withNextNative, or for another native runtime."
    }

    /** What an error page says for a request that could not reach its server (iOS: the same text). */
    const val OFFLINE = "Could not connect to the server. The page loads again once the device is back online."

    /** What a cold launch's error page says when the server has not answered the launch route in time (NNSplash's
     *  deadline; iOS: the same text). The request goes on: its answer replaces the page, as a retry's does. */
    const val SLOW = "The server is taking too long to answer. The page loads as soon as it does."

    /** OFFLINE for a request that failed to connect (offline, no route, DNS, refused, timed out, dropped), from its
     *  exception's message, when `network` has no fix to name; null for anything else (an HTTP status, a payload). */
    fun connectivity(message: String?): String? {
        val m = message ?: return null
        val failures = listOf("failed to connect", "Unable to resolve host", "No address associated", "timeout", "timed out", "ENETUNREACH",
            "EHOSTUNREACH", "ECONNREFUSED", "Connection refused", "No route to host", "Network is unreachable", "Connection reset",
            "unexpected end of stream", "connection abort")
        return if (failures.any { m.contains(it, ignoreCase = true) }) OFFLINE else null
    }

    /** A failed request's fix, from its exception's message: plain HTTP the build's network security config refuses
     *  (any host), nothing listening or no route when the server is on the local network (a private-range address,
     *  .local, a bare name) or this device (adb reverse), else null. */
    fun network(message: String?, server: String?): String? {
        val m = message ?: return null
        val origin = server?.let { Regex("^[a-zA-Z][a-zA-Z0-9+.-]*://[^/?#]+").find(it)?.value } ?: return null
        val authority = origin.substringAfter("://")
        val host = if (authority.startsWith("[")) authority.substringBefore("]") + "]" else authority.substringBefore(":")
        val port = if (authority.startsWith("[")) authority.substringAfter("]").removePrefix(":") else authority.substringAfter(":", "")
        if (m.contains("Cleartext HTTP traffic", ignoreCase = true) || m.contains("CLEARTEXT communication", ignoreCase = true)) {
            val bare = host.trim('[', ']')
            return "This build may not use plain HTTP to $bare: add \"$bare\" to android.cleartextHosts in next-native.config.json and rebuild, or serve $origin over HTTPS."
        }
        val local = isLocalNetwork(host)
        val refused = listOf("ECONNREFUSED", "Connection refused").any { m.contains(it, ignoreCase = true) }
        if (refused && (local || isLoopback(host))) {
            return "Nothing answers at $origin: is the server running there (next start -H 0.0.0.0${if (port.isEmpty()) "" else " -p $port"} after next build)? Then try again."
        }
        val unreachable = listOf("failed to connect", "timeout", "timed out", "ENETUNREACH", "EHOSTUNREACH", "Unable to resolve host", "No route to host")
        if (local && unreachable.any { m.contains(it, ignoreCase = true) }) {
            return "This device cannot reach $origin: is it on the same Wi-Fi as the server, and is the server running (next start -H 0.0.0.0)? Then try again."
        }
        return null
    }

    /** A host on the local network: RFC 1918 / link-local / CGNAT IPv4, unique-local and link-local IPv6, mDNS
     *  `.local`, a bare name (no dot). Not loopback. */
    fun isLocalNetwork(host: String): Boolean {
        val h = host.lowercase().trim('[', ']')
        if (h.endsWith(".local")) return true
        val parts = h.split(".").map { it.toIntOrNull() }
        if (parts.size == 4 && parts.all { it != null && it in 0..255 }) {
            val a = parts[0]!!; val b = parts[1]!!
            return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254) || (a == 100 && b in 64..127)
        }
        if (h.contains(":")) return h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")
        return !h.contains(".") && h != "localhost"
    }

    fun isLoopback(host: String): Boolean {
        val h = host.lowercase().trim('[', ']')
        return h == "localhost" || h == "::1" || h.startsWith("127.")
    }
}

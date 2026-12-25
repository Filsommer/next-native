package dev.nextnative.dev

/** A Next Native Go showcase entry's "View source" link (NNGo.kt; iOS Dev/NNGoSource.swift): the entry's `source` read
 *  only as a path on the showcase's server (one leading `/`), so the list a server sends cannot start another scheme
 *  or host in the browser. null: Go shows "not reachable". Vectors: ios/Tests/Routing/go-showcase-sources.json. */
object NNGoSource {
    fun url(source: String, server: String): String? {
        if (!source.startsWith("/") || source.startsWith("//")) return null
        return try {
            val base = java.net.URI(server)
            val u = base.resolve(source)
            if (u.scheme?.lowercase() !in setOf("http", "https") || u.scheme != base.scheme || u.host != base.host || u.port != base.port) null
            else u.toString()
        } catch (_: Exception) { null }
    }
}

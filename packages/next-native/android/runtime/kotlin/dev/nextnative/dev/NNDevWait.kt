package dev.nextnative.dev

import dev.nextnative.nav.NNBasePath

/** Next omits a path from isrManifest while it renders. Keep its last answer.
 *  A per-request render rules out guessing static for new IDs until the next code change. */
class NNDevWait {
    enum class Indicator { PILL, RING, SPINNER }

    private val paths = HashMap<String, Boolean>()
    private val patterns = HashMap<String, Boolean>()

    /** Next sends the whole manifest, including renders that finished off screen. Match only changed answers. */
    fun observe(manifest: Map<*, *>, page: (String) -> String) {
        for ((key, value) in manifest) {
            if (key !is String || value !is Boolean) continue
            val path = NNBasePath.withoutTrailingSlash(NNBasePath.routeIfBelow(key))
            if (paths[path] != value) observe(path, page(path), value)
        }
    }

    fun observe(path: String, page: String, isStatic: Boolean?) {
        if (isStatic == null) return
        paths[path] = isStatic
        patterns[page] = isStatic && patterns[page] != false
    }

    fun indicator(button: Boolean, compiling: Boolean, first: Boolean, pending: String?, page: String?, staticShell: Boolean): Indicator {
        if (!button) return Indicator.SPINNER
        if (compiling || first) return Indicator.PILL
        if (pending == null) return Indicator.SPINNER
        val isStatic = paths[pending.substringBefore('?')] ?: patterns[page] ?: staticShell
        return if (isStatic) Indicator.RING else Indicator.SPINNER
    }
}

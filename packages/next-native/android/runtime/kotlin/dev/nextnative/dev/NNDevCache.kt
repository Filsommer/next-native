// The last dev session on disk (`<cache dir>/nn-dev`), the twin of ios/Runtime/Dev/NNDevCache.swift: the companion's
// bundle files (the layout of the embedded `nn/` bundle: manifest.json, styles.json, module-map.json, islands.js,
// fonts/), so a relaunch is styled before the servers answer (the Application launches from them: NNDev.boot). No
// route payloads: every launch and navigation streams its route from `next dev`, loading states included, as Chrome
// does. Debug builds only.

package dev.nextnative.dev

import android.content.Context
import java.io.File

object NNDevCache {
    @Volatile lateinit var root: File
        private set

    fun init(context: Context) {
        if (!::root.isInitialized) root = File(context.cacheDir, "nn-dev")
    }

    /** Whether a dev session downloaded a bundle here. */
    val hasBundle: Boolean get() = ::root.isInitialized && File(root, "manifest.json").isFile

    fun file(path: String): File = File(root, path)

    /** The app directory the cached bundle was built for (NN_DEV_APP, written with it), null before. */
    val app: String? get() = read("app")?.toString(Charsets.UTF_8)

    fun read(path: String): ByteArray? = try { File(root, path).takeIf { it.isFile }?.readBytes() } catch (e: Exception) { null }

    /** Writes atomically (a launch may read the cache while a session writes it). */
    fun write(path: String, data: ByteArray) {
        val f = File(root, path)
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, ".${f.name}.tmp")
        tmp.writeBytes(data)
        if (!tmp.renameTo(f)) { f.delete(); tmp.renameTo(f) }
    }
}

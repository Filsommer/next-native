package dev.nextnative.js

import android.content.Context
import java.io.File

/** Object URLs (`URL.createObjectURL`, web/file-reader.js): `blob:<origin>/<uuid>` → a file of its own in
 *  cache/nn-blobs, valid until revoked (Chrome): a hard link to a picked file's copy (forms/NNPickers', which the next
 *  pick or the control's removal deletes; a copy where linking fails), or the Blob's bytes. Not under nn-files, which
 *  the file input empties at its first pick. The folder is emptied of earlier processes' files at its first use (object
 *  URLs die with the process). The image loader reads them (render/NNImages `open`), the media elements play them
 *  (render/NNMedia `start`). The twin of
 *  ios/Runtime/JS/Web/NNBlobURLs.swift. Any thread. */
object NNBlobURLs {
    private val files = HashMap<String, File>()
    private var root: File? = null

    private fun root(context: Context): File = synchronized(files) {
        root ?: File(context.cacheDir, "nn-blobs").also { it.deleteRecursively(); it.mkdirs(); root = it }
    }

    private var recordings: File? = null

    /** cache/nn-rec: MediaRecorder's clips (js/NNRecorder), emptied of earlier processes' clips on first use. Not under
     *  nn-files, which the file input empties at its first pick (a kept clip would lose its bytes). */
    fun recordings(context: Context): File = synchronized(files) {
        recordings ?: File(context.cacheDir, "nn-rec").also { it.deleteRecursively(); it.mkdirs(); recordings = it }
    }

    /** A file the page may read (__nnWeb.readFile, an object URL): a picked file's copy (cache/nn-files) or a recorded
     *  clip (cache/nn-rec); null for any other path. */
    fun readable(context: Context, path: String): File? {
        if (path.contains('\u0000')) return null // (canonicalFile would throw: "Invalid file path")
        val f = File(path).canonicalFile
        return if (listOf("nn-files", "nn-rec").any { f.path.startsWith(File(context.cacheDir, it).canonicalPath + "/") }) f else null
    }

    /** `path`: a picked file or a recorded clip (`readable`); else `bytes` are written. */
    fun register(context: Context, url: String, path: String, bytes: ByteArray) {
        val file = File(root(context), "blob-" + java.util.UUID.randomUUID())
        try {
            if (path.isNotEmpty()) {
                val picked = readable(context, path) ?: return
                try { android.system.Os.link(picked.path, file.path) } catch (e: android.system.ErrnoException) { picked.copyTo(file) }
            } else file.writeBytes(bytes)
        } catch (e: java.io.IOException) { return }
        synchronized(files) { files[url] = file }
    }

    fun revoke(url: String) {
        synchronized(files) { files.remove(url) }?.delete()
    }

    fun file(url: String): File? = synchronized(files) { files[url] }
}

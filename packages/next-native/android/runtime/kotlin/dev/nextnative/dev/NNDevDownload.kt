// A dev bundle file streamed to disk, never held in the Java heap: a big app's islands bundle (Edge: 71 MB) read whole
// with readBytes grows a buffer to 128 MB and fails with OutOfMemoryError under the app's 192 MB heap limit
// (edge-island-ref-props-skeptic §3 item 2). Its identity is its tag (the companion's ETag: the SHA-256's first 16
// bytes in hex, cli/dev/companion.ts), hashed while it streams. Plain JVM (tests/kotlin/DevDownloadTests.kt).
// iOS keeps the bytes (NNDevClient.swift `islands: Data`): no per-process heap limit there.

package dev.nextnative.dev

import java.io.File
import java.io.InputStream
import java.security.MessageDigest

object NNDevDownload {
    /** The ETag of `bytes` (the companion's). */
    fun tag(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    /** The ETag of a file, read in chunks; null when it is missing or unreadable. */
    fun tag(file: File): String? = try { if (file.isFile) file.inputStream().use { copy(it, null) } else null } catch (e: Exception) { null }

    /** Streams `input` into `dest` (via a temp file beside it, renamed: a launch may read the cache meanwhile) and
     *  returns its tag. `length`: the response's Content-Length (-1: none); a shorter body is an error and leaves `dest`
     *  as it was (a connection that drops can end the JVM's stream without one). */
    fun save(input: InputStream, dest: File, length: Long = -1): String {
        dest.parentFile?.mkdirs()
        val tmp = File(dest.parentFile, ".${dest.name}.tmp")
        try {
            val tag = tmp.outputStream().use { copy(input, it) }
            if (length >= 0 && tmp.length() != length) throw java.io.IOException("$dest: ${tmp.length()} of $length bytes arrived")
            if (!tmp.renameTo(dest)) { dest.delete(); if (!tmp.renameTo(dest)) throw java.io.IOException("cannot write $dest") }
            return tag
        } finally {
            tmp.delete()
        }
    }

    private fun copy(input: InputStream, out: java.io.OutputStream?): String {
        val md = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(1 shl 16)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            md.update(buf, 0, n)
            out?.write(buf, 0, n)
        }
        return hex(md.digest())
    }

    private fun hex(digest: ByteArray) = digest.take(16).joinToString("") { "%02x".format(it) }
}

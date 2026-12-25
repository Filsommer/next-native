// The Origin Private File System's native half (src/runtime/web/opfs.js: the API's logic, names, locks and errors live
// there), the twin of ios/Runtime/JS/Web/NNWebFileSystem.swift: plain file operations on the paths opfs.js builds
// ("opfs/…" → filesDir/nn-opfs/…, "opfs-swap/…" → filesDir/nn-opfs-swap/…, next to nn-indexeddb.sqlite; nothing else is
// reachable). `__nnWeb.opfs(op, path, path2, number, bytes)`: "stat" → "" | "d" | "f <size> <mtime ms>"; "list" →
// JSON [[name, "f" | "d"], …] or "" when no directory; "mkdir", "touch", "remove" (number 1: recursive), "move"
// (rename(2): replaces a file atomically), "copy", "write" (bytes at offset number), "truncate" → "" or "NotFound" |
// "NotEmpty" | a message; "read" → bytes or null; "usage" → the bytes of the files under opfs/. java.io only; nn-core.
// Nothing is created until a script calls navigator.storage.getDirectory().

package dev.nextnative.js

import android.content.Context
import java.io.File
import java.io.RandomAccessFile

object NNFileSystem {
    fun call(context: Context?, args: Array<Any?>): Any? {
        val base = context?.filesDir?.let(dev.nextnative.app.NNDevHooks::scoped) ?: return "no app context"
        val op = args.getOrNull(0) as? String ?: ""
        val f = resolve(base, args.getOrNull(1) as? String ?: "") ?: return "bad path"
        val number = (args.getOrNull(3) as? Double) ?: 0.0
        return try {
            when (op) {
                "stat" -> when {
                    f.isDirectory -> "d"
                    f.isFile -> "f ${f.length()} ${f.lastModified()}"
                    else -> ""
                }
                "list" -> if (!f.isDirectory) "" else NNJSONWriter.write(f.listFiles().orEmpty().map { listOf(it.name, if (it.isDirectory) "d" else "f") })
                "read" -> if (f.isFile) f.readBytes() else null
                "usage" -> File(base, "nn-opfs").walkTopDown().filter { it.isFile }.sumOf { it.length() }.toString()
                "mkdir" -> when {
                    f.isDirectory -> ""
                    f.parentFile?.isDirectory != true -> "NotFound"
                    f.mkdir() -> ""
                    else -> "cannot create the directory"
                }
                "touch" -> when {
                    f.exists() -> ""
                    f.parentFile?.isDirectory != true -> "NotFound"
                    f.createNewFile() -> ""
                    else -> "cannot create the file"
                }
                "remove" -> when {
                    !f.exists() -> "NotFound"
                    f.isDirectory && number != 1.0 && f.list().orEmpty().isNotEmpty() -> "NotEmpty"
                    (if (f.isDirectory) f.deleteRecursively() else f.delete()) -> ""
                    else -> "cannot remove the entry"
                }
                "move", "copy" -> {
                    val to = resolve(base, args.getOrNull(2) as? String ?: "") ?: return "bad path"
                    when {
                        !f.exists() || to.parentFile?.isDirectory != true -> "NotFound"
                        op == "copy" -> { f.copyTo(to, overwrite = true); "" }
                        f.renameTo(to) -> "" // rename(2)
                        else -> "cannot move the entry"
                    }
                }
                "write" -> {
                    if (f.parentFile?.isDirectory != true) "NotFound"
                    else RandomAccessFile(f, "rw").use { r ->
                        r.seek(number.toLong())
                        r.write(args.getOrNull(4) as? ByteArray ?: ByteArray(0))
                        ""
                    }
                }
                "truncate" -> if (!f.isFile) "NotFound" else RandomAccessFile(f, "rw").use { it.setLength(number.toLong()); "" }
                else -> "unknown op $op"
            }
        } catch (e: Exception) {
            e.message ?: e.toString()
        }
    }

    /** "opfs[/…]" or "opfs-swap[/…]" without empty, "." or ".." components or a NUL (java.io.File refuses one; a C
     *  path ends there: iOS's twin), under filesDir as nn-opfs[-swap]. */
    private fun resolve(base: File, path: String): File? {
        val parts = path.split('/')
        if (path.contains('\u0000') || (parts[0] != "opfs" && parts[0] != "opfs-swap") || parts.any { it.isEmpty() || it == "." || it == ".." }) return null
        return File(base, "nn-" + path)
    }
}

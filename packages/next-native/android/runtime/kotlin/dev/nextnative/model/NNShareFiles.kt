package dev.nextnative.model

import java.io.File

/** navigator.share's files (web/share.js): each file's object URL (js/NNBlobURLs: a picked file or clip linked, a Blob's
 *  bytes written) linked, else copied, to `cacheDir/nn-share/<index>/<File.name>`, so the targets see the page's name
 *  (NNFileProvider's DISPLAY_NAME: a mail's attachment, a Files copy) and two files of one name stay apart. The earlier
 *  share's files are removed at the next one (web/share.js runs one share at a time). The intent's type is Chrome's
 *  (SharedFileCollator.commonMimeType). The twin of ios/Runtime/JS/Web/NNShareFiles.swift; both run
 *  src/compiler/test-fixtures/share-files.json. Any thread. */
object NNShareFiles {
    /** `files`: (source file, File.name) pairs → the files to share, in order; null when one cannot be linked or copied. */
    fun stage(root: File, files: List<Pair<File, String>>): List<File>? {
        root.deleteRecursively()
        return files.mapIndexed { i, (source, name) ->
            val file = File(root, path(i, name))
            file.parentFile?.mkdirs()
            try {
                try { java.nio.file.Files.createLink(file.toPath(), source.toPath()) } catch (e: Exception) { source.copyTo(file) }
            } catch (e: Exception) { return null }
            file
        }
    }

    /** The `index`th file's place below the root: "<index>/<name>" (`baseName`, "file" when nothing is left). */
    fun path(index: Int, name: String): String = "$index/${baseName(name) ?: "file"}"

    /** A page's file name as one name in a folder of ours: no separator, NUL or control character, no leading dot ("..",
     *  a hidden file); null when nothing is left. (web/share.js already refuses such names: Chrome's SafeBaseName.) */
    fun baseName(name: String): String? {
        val kept = name.map { if (it == '/' || it == '\\' || it == ':' || it.isISOControl()) '_' else it }.joinToString("")
        // (Swift's .whitespaces: the space separators and tab)
        val safe = kept.trim { it == '\t' || Character.getType(it) == Character.SPACE_SEPARATOR.toInt() }.trimStart('.')
        return if (safe.isEmpty()) null else safe.take(200)
    }

    // The intent's type for files of these types, as Chrome on Android: their one type, else their shared top type with
    // the subtype "*" ("image/" + "*"), else any type ("*" + "/" + "*").
    fun intentType(types: List<String>): String {
        if (types.isEmpty()) return "*/*"
        val common = types[0].split("/").toMutableList()
        if (common.size != 2) return "*/*"
        for (t in types.drop(1)) {
            val current = t.split("/")
            if (current.size != 2 || current[0] != common[0]) return "*/*"
            if (current[1] != common[1]) common[1] = "*"
        }
        return common[0] + "/" + common[1]
    }
}

// A minimal content provider for files the app hands to other apps (no AndroidX FileProvider): the camera app's output
// for `ACTION_IMAGE_CAPTURE` (next-native/camera), which must be a content:// URI another app may write, and download
// links' files shared from the islands (`<a download>`, js/NNWebBridge) and navigator.share's files (`share/<index>/<name>`).
// `content://<applicationId>.nnfiles/<dir>/<name>` maps to `cacheDir/nn-<dir>/<name>` (and `<dir>/<sub>/<name>` to
// `cacheDir/nn-<dir>/<sub>/<name>`); nothing else is reachable.
//
// The manifest declares it disabled, so it costs nothing at launch (enabled providers are created before
// Application.onCreate in every process start); `uriFor` enables it the first time a file is shared, and the system
// installs it in the running process when the other app opens the URI.

package dev.nextnative.runtime

import android.content.ComponentName
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

class NNFileProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    private fun file(uri: Uri): File {
        val segments = uri.pathSegments
        if (segments.size !in 2..3 || segments.any { it.contains("..") || it.contains('/') }) throw FileNotFoundException(uri.toString())
        val ctx = context ?: throw FileNotFoundException(uri.toString())
        return segments.drop(1).fold(File(ctx.cacheDir, "nn-" + segments[0])) { dir, s -> File(dir, s) }
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
        ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.parseMode(mode))

    override fun getType(uri: Uri): String =
        android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(uri.lastPathSegment?.substringAfterLast('.', "")?.lowercase()) ?: "application/octet-stream"

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val f = file(uri)
        val cols = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val c = MatrixCursor(cols)
        c.addRow(Array<Any?>(cols.size) { i -> when (cols[i]) { OpenableColumns.SIZE -> f.length(); OpenableColumns.DISPLAY_NAME -> f.name; else -> null } })
        return c
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

    companion object {
        /** The content:// URI of `cacheDir/nn-<dir>/<name>`, or of `cacheDir/nn-<dir>/<sub>/<name>` (navigator.share's
         *  files: a folder each, model/NNShareFiles) (the provider is enabled on first use). */
        fun uriFor(context: Context, dir: String, name: String, sub: String? = null): Uri {
            val component = ComponentName(context, NNFileProvider::class.java)
            val pm = context.packageManager
            if (pm.getComponentEnabledSetting(component) != PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
                pm.setComponentEnabledSetting(component, PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
            }
            return Uri.Builder().scheme("content").authority(context.packageName + ".nnfiles").appendPath(dir)
                .apply { if (sub != null) appendPath(sub) }.appendPath(name).build()
        }

        /** Whether a document a picker app answered (`ACTION_GET_CONTENT`: any app may answer it) is another app's
         *  content:// URI, the only kind read (model/NNOrigin.pickedDocument: not a file: URI or one of this app's own
         *  providers, which ContentResolver would open with this app's rights). */
        fun foreignDocument(context: Context, uri: Uri): Boolean {
            val owner = uri.authority?.let { a ->
                try { context.packageManager.resolveContentProvider(a, PackageManager.MATCH_DISABLED_COMPONENTS)?.packageName } catch (e: Exception) { null }
            }
            return dev.nextnative.model.NNOrigin.pickedDocument(uri.scheme, uri.authority, owner, context.packageName)
        }

        /** `cacheDir/nn-<dir>`, created. */
        fun directory(context: Context, dir: String): File = File(context.cacheDir, "nn-$dir").apply { mkdirs() }
    }
}

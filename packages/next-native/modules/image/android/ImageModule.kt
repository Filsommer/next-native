// `next-native/image` on Android (SPEC §4.9; the twin of ../ios/ImageModule.swift): resize(objectURL, {maxSide, maxWidth,
// maxHeight, type, quality}) decodes the Blob behind the object URL with ImageDecoder at its target size (the decoder
// subsamples first; EXIF orientation applied, info.size is the shown size), within every bound given (maxSide the
// longest side), and writes it with Bitmap.compress to
// cache/nn-files/nn-image as JPEG, WebP (lossy) or PNG. Nothing of the source's metadata is copied (Bitmap.compress
// writes none: no EXIF / GPS, no orientation tag); a non-sRGB picture keeps its color space's ICC profile.
// Resolves {path, type, width, height}; JS reads the bytes (__nnWeb.readFile) and calls delete(path).

package dev.nextnative.modules.image

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.os.Build
import android.os.Handler
import android.os.Looper
import dev.nextnative.js.NNBlobURLs
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNPromise
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

class ImageModule(private val context: NNModuleContext) : NNModule {
    companion object {
        const val moduleName = "Image"
        private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "nn-image").apply { isDaemon = true } }
    }

    private val directory get() = File(context.context.cacheDir, "nn-files/nn-image")

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        when (method) {
            "resize" -> {
                val source = (args.firstOrNull() as? String)?.let { NNBlobURLs.file(it) }
                    ?: return promise.reject("E_DECODE", "not an object URL of this page")
                @Suppress("UNCHECKED_CAST")
                val o = args.getOrNull(1) as? Map<String, Any?> ?: emptyMap()
                fun bound(key: String) = (o[key] as? Number)?.let { maxOf(1, it.toInt()) }
                val given = Bounds(bound("maxSide"), bound("maxWidth"), bound("maxHeight"))
                val bounds = if (given == Bounds(null, null, null)) Bounds(1600, null, null) else given
                val quality = ((o["quality"] as? Double ?: 0.85) * 100).toInt().coerceIn(0, 100)
                val type = o["type"] as? String ?: "image/jpeg"
                val dir = directory
                io.execute {
                    val result = try { resize(source, dir, bounds, type, quality) } catch (e: Throwable) { null } // OutOfMemoryError too
                    Handler(Looper.getMainLooper()).post {
                        if (result != null) promise.resolve(result) else promise.reject("E_DECODE", "the picture cannot be decoded")
                    }
                }
            }
            "delete" -> {
                val f = File(args.firstOrNull() as? String ?: "").canonicalFile
                if (f.path.startsWith(directory.canonicalPath + "/")) f.delete()
                promise.resolve(null)
            }
            else -> promise.reject("E_NO_METHOD", "Image.$method does not exist")
        }
    }

    data class Bounds(val maxSide: Int?, val maxWidth: Int?, val maxHeight: Int?)

    /** fitSize in ../types.ts: the largest size within every bound, never upscaled, the other side rounded, at least 1 px. */
    private fun fit(w: Int, h: Int, b: Bounds): Pair<Int, Int> {
        var k = 1.0
        b.maxSide?.let { k = minOf(k, it.toDouble() / maxOf(w, h)) }
        b.maxWidth?.let { k = minOf(k, it.toDouble() / w) }
        b.maxHeight?.let { k = minOf(k, it.toDouble() / h) }
        return maxOf(1, Math.round(w * k).toInt()) to maxOf(1, Math.round(h * k).toInt())
    }

    @Suppress("DEPRECATION") // CompressFormat.WEBP below API 30
    private fun resize(source: File, dir: File, bounds: Bounds, type: String, quality: Int): Map<String, Any?> {
        val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(source)) { d, info, _ ->
            d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val (w, h) = fit(info.size.width, info.size.height, bounds)
            if (w != info.size.width || h != info.size.height) d.setTargetSize(w, h)
        }
        val (format, ext, mime) = when (type) {
            "image/png" -> Triple(Bitmap.CompressFormat.PNG, "png", "image/png")
            "image/webp" -> Triple(if (Build.VERSION.SDK_INT >= 30) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP, "webp", "image/webp")
            else -> Triple(Bitmap.CompressFormat.JPEG, "jpg", "image/jpeg")
        }
        dir.mkdirs()
        val out = File(dir, "${UUID.randomUUID()}.$ext").canonicalFile
        out.outputStream().use { bitmap.compress(format, quality, it) }
        val size = bitmap.width.toDouble() to bitmap.height.toDouble()
        bitmap.recycle()
        return mapOf("path" to out.path, "type" to mime, "width" to size.first, "height" to size.second)
    }
}

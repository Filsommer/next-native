// `next-native/camera` on Android (SPEC §4.9; the twin of ../ios/CameraModule.swift): the camera app through
// `ACTION_IMAGE_CAPTURE` when the device has a camera (its full-size output written to a content:// URI of the runtime's
// NNFileProvider), else the system photo picker (`MediaStore.ACTION_PICK_IMAGES` on API 33+ and where the picker was
// backported, `ACTION_GET_CONTENT` below; out of process, no permission needed). The image is decoded off the main
// thread by ImageDecoder at `maxSize` px on its longest side (EXIF orientation applied) and written as a JPEG to
// cache/nn-camera. takePhoto resolves {uri: "file://…", width, height, source: "camera" | "library"}, or null when
// cancelled.

package dev.nextnative.modules.camera

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.ext.SdkExtensions
import android.provider.MediaStore
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNPromise
import dev.nextnative.runtime.NNFileProvider
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors

class CameraModule(private val context: NNModuleContext) : NNModule {
    companion object {
        const val moduleName = "Camera"
        private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "nn-camera").apply { isDaemon = true } }
    }

    private var pending: NNPromise? = null

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        when (method) {
            "isAvailable" -> promise.resolve(hasCamera())
            "takePhoto" -> {
                @Suppress("UNCHECKED_CAST")
                takePhoto(args.firstOrNull() as? Map<String, Any?> ?: emptyMap(), promise)
            }
            else -> promise.reject("E_NO_METHOD", "Camera.$method does not exist")
        }
    }

    private fun hasCamera(): Boolean = context.context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)

    private fun takePhoto(options: Map<String, Any?>, promise: NNPromise) {
        if (pending != null) return promise.reject("E_BUSY", "a photo is already being taken")
        if (context.activity == null) return promise.reject("E_NO_SCREEN", "nothing to present the camera from")
        val maxSize = (options["maxSize"] as? Double)?.toInt() ?: 1024
        val fallback = options["fallbackToLibrary"] as? Boolean ?: true
        if (hasCamera() && capture(maxSize, promise)) return
        if (!fallback) return promise.reject("E_NO_CAMERA", "this device has no camera")
        if (!pick(maxSize, promise)) promise.reject("E_NO_LIBRARY", "no photo picker on this device")
    }

    /** The camera app, writing its full-size photo to our provider. False when no app takes pictures. */
    private fun capture(maxSize: Int, promise: NNPromise): Boolean {
        val ctx = context.context
        val raw = File(NNFileProvider.directory(ctx, "camera"), "capture-${UUID.randomUUID()}.jpg")
        raw.createNewFile()
        val uri = NNFileProvider.uriFor(ctx, "camera", raw.name)
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
            putExtra(MediaStore.EXTRA_OUTPUT, uri)
            clipData = ClipData.newRawUri("", uri)
            addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        pending = promise
        val started = try {
            context.startForResult(intent) { code, _ ->
                if (code == Activity.RESULT_OK && raw.length() > 0) finish(ImageDecoder.createSource(raw), maxSize, "camera") { raw.delete() }
                else { raw.delete(); settle(null) }
            }
        } catch (e: ActivityNotFoundException) { false }
        if (!started) { pending = null; raw.delete() }
        return started
    }

    /** The system photo picker (or a document picker for images below it). */
    private fun pick(maxSize: Int, promise: NNPromise): Boolean {
        val photoPicker = Build.VERSION.SDK_INT >= 33 || (Build.VERSION.SDK_INT >= 30 && SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R) >= 2)
        val intent = if (photoPicker) Intent(MediaStore.ACTION_PICK_IMAGES).apply { type = "image/*" }
            else Intent(Intent.ACTION_GET_CONTENT).apply { type = "image/*"; addCategory(Intent.CATEGORY_OPENABLE) }
        pending = promise
        val started = context.startForResult(intent) { code, data ->
            val uri: Uri? = (data?.data ?: data?.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri)
                ?.takeIf { NNFileProvider.foreignDocument(context.context, it) } // (another app may answer GET_CONTENT: never a file: URI or ours)
            if (code != Activity.RESULT_OK || uri == null) settle(null)
            else finish(ImageDecoder.createSource(context.context.contentResolver, uri), maxSize, "library") {}
        }
        if (!started) pending = null
        return started
    }

    /** Decodes at `maxSize` px on the longest side, writes cache/nn-camera/<uuid>.jpg, resolves (off main). */
    private fun finish(source: ImageDecoder.Source, maxSize: Int, origin: String, cleanup: () -> Unit) {
        val dir = NNFileProvider.directory(context.context, "camera")
        io.execute {
            val result = try {
                val bitmap = ImageDecoder.decodeBitmap(source) { d, info, _ ->
                    d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    val w = info.size.width
                    val h = info.size.height
                    val longest = maxOf(w, h)
                    if (longest > maxSize && maxSize > 0) {
                        val k = maxSize.toDouble() / longest
                        d.setTargetSize(maxOf(1, Math.round(w * k).toInt()), maxOf(1, Math.round(h * k).toInt()))
                    }
                }
                val out = File(dir, "${UUID.randomUUID()}.jpg")
                out.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }
                mapOf("uri" to "file://" + out.absolutePath, "width" to bitmap.width.toDouble(), "height" to bitmap.height.toDouble(), "source" to origin)
            } catch (e: Exception) {
                null
            }
            cleanup()
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                if (result == null) { val p = pending; pending = null; p?.reject("E_IMAGE", "could not read the picked image") } else settle(result)
            }
        }
    }

    private fun settle(value: Any?) {
        val p = pending ?: return
        pending = null
        p.resolve(value)
    }
}

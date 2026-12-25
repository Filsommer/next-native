// BarcodeDetector's native half on Android, the twin of ios/Runtime/JS/Web/iOS/NNBarcodeDetector.swift (the API's
// checks live in src/runtime/web/barcode.js). The framework has no barcode decoder: android/barcode/NNBarcodeDetector.kt
// with ZXing's core is compiled into a debug shell and into a release whose islands bundle kept BarcodeDetector
// (src/cli/android/barcode.ts), found here by name; without it the formats are none and detect() rejects
// NotSupportedError, as Chrome without its detection service.
// `__nnWeb.barcode("formats")` → comma-separated; `__nnWeb.barcode("detect", json {url | path, formats, crop}, bytes,
// callback)`: the picture as an <img> reads it (NNImages: the APK's public/ files, the server, file:, data:, blob:), a
// picked file (NNBlobURLs.readable) or the Blob's bytes; read and decoded on a thread of its own.

package dev.nextnative.js

import android.content.Context
import android.util.Log
import dev.nextnative.app.NNBundle
import java.util.concurrent.Executors

/** The decoder (android/barcode/NNBarcodeDetector.kt). */
interface NNBarcodeEngine {
    /** the formats it decodes, comma-separated */
    val formats: String
    /** a picture's bytes → barcode.js' JSON; IllegalArgumentException when they are no picture */
    fun detect(bytes: ByteArray, formats: List<String>, crop: DoubleArray?): String
}

object NNBarcode {
    private val engine: NNBarcodeEngine? by lazy {
        try { Class.forName("dev.nextnative.barcode.NNBarcodeDetector").getConstructor().newInstance() as NNBarcodeEngine } catch (_: ClassNotFoundException) { null }
    }
    private val thread by lazy { Executors.newSingleThreadExecutor { r -> Thread(r, "nn-barcode").apply { isDaemon = true } } }

    fun formats(): String = engine?.formats ?: ""

    /** `done(error, value)` on the decoder's thread. */
    fun detect(context: Context?, bundle: NNBundle, json: String, bytes: ByteArray?, done: (String?, String) -> Unit) {
        val engine = engine ?: return done("NotSupportedError", "barcode")
        val o = try { org.json.JSONObject(json) } catch (e: org.json.JSONException) { org.json.JSONObject() }
        val formats = o.optJSONArray("formats")?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList()
        val crop = o.optJSONArray("crop")?.takeIf { it.length() == 4 }?.let { a -> DoubleArray(4) { a.optDouble(it) } }
        val run = { data: ByteArray? ->
            thread.execute {
                if (data == null || data.isEmpty()) return@execute done("InvalidStateError", "barcode")
                try { done(null, engine.detect(data, formats, crop)) } catch (e: Exception) {
                    if (e !is IllegalArgumentException) Log.w("next-native", "BarcodeDetector: $e")
                    done("InvalidStateError", "barcode")
                }
            }
        }
        when {
            o.has("url") -> bundle.resolveAsset(o.optString("url"))?.let { dev.nextnative.render.NNImages.read(it, run) } ?: run(null)
            o.has("path") -> thread.execute { run(context?.let { c -> NNBlobURLs.readable(c, o.optString("path")) }?.let { f -> try { f.readBytes() } catch (e: Exception) { null } }) }
            else -> run(bytes)
        }
    }
}

// BarcodeDetector's decoder in an Android shell (the runtime's js/NNBarcode.kt finds it by name; NNBarcodeZXing.kt
// decodes): compiled in, with ZXing's core jar, only into a debug shell or a release whose islands bundle kept
// BarcodeDetector (src/cli/android/barcode.ts). The picture is decoded as an <img> shows it (ImageDecoder: EXIF
// orientation applied), at most 3000 px on its longest side (the results scaled back to its pixels), cropped as asked.

package dev.nextnative.barcode

import android.graphics.ImageDecoder
import dev.nextnative.js.NNBarcodeEngine
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.min

class NNBarcodeDetector : NNBarcodeEngine {
    override val formats: String = NNBarcodeZXing.FORMATS.joinToString(",")

    override fun detect(bytes: ByteArray, formats: List<String>, crop: DoubleArray?): String {
        var full = 0
        val bitmap = try {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
                full = max(info.size.width, info.size.height)
                var sample = 1
                while (full / sample > LONGEST) sample *= 2
                decoder.setTargetSampleSize(sample)
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } catch (e: Exception) { throw IllegalArgumentException("no picture", e) }
        try {
            val scale = full.toDouble() / max(bitmap.width, bitmap.height) // (the picture's pixels per decoded pixel)
            var x = 0; var y = 0; var w = bitmap.width; var h = bitmap.height
            if (crop != null) { // the crop (the picture's pixels) in the decoded bitmap, clipped to it
                x = max(0, (crop[0] / scale).toInt()); y = max(0, (crop[1] / scale).toInt())
                w = min(bitmap.width, ((crop[0] + crop[2]) / scale).toInt()) - x; h = min(bitmap.height, ((crop[1] + crop[3]) / scale).toInt()) - y
                if (w < 1 || h < 1) return "[]"
            }
            val pixels = IntArray(w * h)
            bitmap.getPixels(pixels, 0, w, x, y, w, h)
            val found = NNBarcodeZXing.decode(pixels, w, h, formats.toSet())
            return NNBarcodeZXing.json(found, scale, x * scale - (crop?.get(0) ?: 0.0), y * scale - (crop?.get(1) ?: 0.0))
        } finally { bitmap.recycle() }
    }

    private companion object { const val LONGEST = 3000 }
}

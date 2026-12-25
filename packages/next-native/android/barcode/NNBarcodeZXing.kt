// BarcodeDetector's decoder on Android (NNBarcodeDetector.kt reads the picture; src/runtime/web/barcode.js is the API):
// ZXing's core (pure Java, pinned in src/cli/android/barcode.ts) over a picture's ARGB pixels, answering what Chrome on
// Android answers (Play services' scanner): its 13 formats, UPC-A as upc_a (12 digits), several codes per picture, and
// for each the four corners of the whole symbol clockwise from the code's own top left (ZXing's result points are
// finder-pattern centres for QR, module centres for Data Matrix, a scan line for 1D codes: made corners below).
// No Android API here: android/tests runs it on the host JVM over the report's test images.

package dev.nextnative.barcode

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.NotFoundException
import com.google.zxing.ReaderException
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.Result
import com.google.zxing.ResultMetadataType
import com.google.zxing.ResultPoint
import com.google.zxing.aztec.AztecReader
import com.google.zxing.common.BitMatrix
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.datamatrix.decoder.Decoder as DataMatrixDecoder
import com.google.zxing.datamatrix.detector.Detector as DataMatrixDetector
import com.google.zxing.multi.GenericMultipleBarcodeReader
import com.google.zxing.multi.qrcode.QRCodeMultiReader
import com.google.zxing.oned.CodaBarReader
import com.google.zxing.oned.Code128Reader
import com.google.zxing.oned.Code39Reader
import com.google.zxing.oned.Code93Reader
import com.google.zxing.oned.ITFReader
import com.google.zxing.oned.MultiFormatUPCEANReader
import com.google.zxing.oned.OneDReader
import com.google.zxing.pdf417.PDF417Reader
import com.google.zxing.qrcode.detector.FinderPattern
import java.util.EnumMap
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

object NNBarcodeZXing {
    /** Chrome on Android's getSupportedFormats(), in the BarcodeFormat enum's order. */
    val FORMATS = listOf("aztec", "code_128", "code_39", "code_93", "codabar", "data_matrix", "ean_13", "ean_8", "itf", "pdf417", "qr_code", "upc_a", "upc_e")
    private val ZX = mapOf(
        "aztec" to BarcodeFormat.AZTEC, "code_128" to BarcodeFormat.CODE_128, "code_39" to BarcodeFormat.CODE_39, "code_93" to BarcodeFormat.CODE_93,
        "codabar" to BarcodeFormat.CODABAR, "data_matrix" to BarcodeFormat.DATA_MATRIX, "ean_13" to BarcodeFormat.EAN_13, "ean_8" to BarcodeFormat.EAN_8,
        "itf" to BarcodeFormat.ITF, "pdf417" to BarcodeFormat.PDF_417, "qr_code" to BarcodeFormat.QR_CODE, "upc_a" to BarcodeFormat.UPC_A, "upc_e" to BarcodeFormat.UPC_E,
    )
    private val NAME = ZX.entries.associate { (k, v) -> v to k }
    private val ONE_D = setOf("code_128", "code_39", "code_93", "codabar", "ean_13", "ean_8", "itf", "upc_a", "upc_e")

    /** A code: its text, format and corners (x, y × 4: top left, top right, bottom right, bottom left of the code). */
    class Found(val text: String, val format: String, val corners: DoubleArray)

    /** The codes in `width` × `height` ARGB `pixels`, of `wanted` formats (empty: all). */
    fun decode(pixels: IntArray, width: Int, height: Int, wanted: Set<String>): List<Found> {
        val want = if (wanted.isEmpty()) FORMATS.toSet() else wanted.intersect(FORMATS.toSet())
        if (want.isEmpty()) return emptyList()
        val hints = EnumMap<DecodeHintType, Any>(DecodeHintType::class.java)
        hints[DecodeHintType.TRY_HARDER] = true
        hints[DecodeHintType.POSSIBLE_FORMATS] = want.map { ZX.getValue(it) }
        val source = RGBLuminanceSource(width, height, pixels)
        val black = try { HybridBinarizer(source).blackMatrix } catch (e: NotFoundException) { return emptyList() }
        val out = mutableListOf<Found>()
        fun add(f: Found) { if (out.none { it.text == f.text && it.format == f.format && near(it.corners, f.corners) }) out += f }

        if ("qr_code" in want) try {
            for (r in QRCodeMultiReader().decodeMultiple(BinaryBitmap(HybridBinarizer(source)), hints)) qrCorners(r)?.let { add(Found(r.text, "qr_code", it)) }
        } catch (e: ReaderException) {}
        // Data Matrix: ZXing's detector grows a white rectangle from the middle of what it is given, so a code away from
        // the picture's middle among other shapes is missed: then half-size windows over the picture (3 × 3, overlapping)
        if ("data_matrix" in want) {
            fun dm(bits: BitMatrix, dx: Int, dy: Int): Boolean = try {
                val d = DataMatrixDetector(bits).detect()
                val text = DataMatrixDecoder().decode(d.bits).text
                val c = moduleCentresToCorners(d.points, d.bits)
                for (i in c.indices) c[i] += if (i % 2 == 0) dx else dy
                add(Found(text, "data_matrix", c)); true
            } catch (e: ReaderException) { false }
            if (!dm(black, 0, 0)) run windows@{
                val w = width / 2; val h = height / 2
                for (j in 0..2) for (i in 0..2) {
                    val x = i * width / 4; val y = j * height / 4
                    val part = BitMatrix(w, h)
                    for (yy in 0 until h) for (xx in 0 until w) if (black.get(x + xx, y + yy)) part.set(xx, yy)
                    if (dm(part, x, y)) return@windows
                }
            }
        }
        val others = buildList {
            if ("aztec" in want) add(AztecReader())
            if ("pdf417" in want) add(PDF417Reader())
        }
        if (others.isNotEmpty()) multiple(OneOf(others), source, hints).forEach { r ->
            add(Found(r.text, NAME.getValue(r.barcodeFormat), if (r.barcodeFormat == BarcodeFormat.PDF_417) pdf417Corners(r.resultPoints) else clockwise(r.resultPoints)))
        }
        // (ZXing reads a 1D code standing up or upside down itself: TRY_HARDER turns the picture, the points turned back)
        val oneD = want.intersect(ONE_D)
        if (oneD.isNotEmpty()) multiple(OneOf(oneDReaders(oneD, hints)), source, hints).forEach { r ->
            add(Found(r.text, NAME.getValue(r.barcodeFormat), linearCorners(r, black)))
        }
        return out
    }

    private fun oneDReaders(want: Set<String>, hints: Map<DecodeHintType, Any>): List<OneDReader> = buildList {
        if (want.any { it in setOf("ean_13", "ean_8", "upc_a", "upc_e") }) add(MultiFormatUPCEANReader(hints))
        if ("code_128" in want) add(Code128Reader())
        if ("code_39" in want) add(Code39Reader())
        if ("code_93" in want) add(Code93Reader())
        if ("itf" in want) add(ITFReader())
        if ("codabar" in want) add(CodaBarReader())
    }

    /** Several codes of `reader`'s kinds (each found code's surroundings searched again); none: empty. */
    private fun multiple(reader: com.google.zxing.Reader, source: LuminanceSource, hints: Map<DecodeHintType, Any>): List<Result> = try {
        GenericMultipleBarcodeReader(reader).decodeMultiple(BinaryBitmap(HybridBinarizer(source)), hints).toList()
    } catch (e: ReaderException) { emptyList() }

    /** The first of `readers` that reads the picture (MultiFormatReader without the formats Chrome has not: RSS, MaxiCode). */
    private class OneOf(val readers: List<com.google.zxing.Reader>) : com.google.zxing.Reader {
        override fun decode(image: BinaryBitmap): Result = decode(image, null)
        override fun decode(image: BinaryBitmap, hints: Map<DecodeHintType, *>?): Result {
            for (r in readers) try { return r.decode(image, hints) } catch (e: ReaderException) {} finally { r.reset() }
            throw NotFoundException.getNotFoundInstance()
        }
        override fun reset() { readers.forEach { it.reset() } }
    }

    /** QR: the three finder centres (bottom left, top left, top right) moved out by 3.5 modules, the fourth corner
     *  completing the parallelogram. */
    private fun qrCorners(r: Result): DoubleArray? {
        val p = r.resultPoints ?: return null
        if (p.size < 3) return null
        val bl = p[0]; val tl = p[1]; val tr = p[2]
        val m = listOf(bl, tl, tr).map { (it as? FinderPattern)?.estimatedModuleSize?.toDouble() ?: 0.0 }.average()
        val (ux, uy) = unit(tr.x - tl.x, tr.y - tl.y)
        val (vx, vy) = unit(bl.x - tl.x, bl.y - tl.y)
        val d = 3.5 * m
        val tlx = tl.x - d * (ux + vx); val tly = tl.y - d * (uy + vy)
        val trx = tr.x + d * (ux - vx); val try_ = tr.y + d * (uy - vy)
        val blx = bl.x - d * (ux - vx); val bly = bl.y - d * (uy - vy)
        return doubleArrayOf(tlx, tly, trx, try_, trx + blx - tlx, try_ + bly - tly, blx, bly)
    }

    /** Data Matrix: ZXing's points (top left, bottom left, bottom right, top right) are the corner modules' centres: out
     *  by half a module along both edges. */
    private fun moduleCentresToCorners(p: Array<ResultPoint>, bits: BitMatrix): DoubleArray {
        val tl = p[0]; val bl = p[1]; val br = p[2]; val tr = p[3]
        val ax = (tr.x - tl.x) / max(1, bits.width - 1) / 2.0; val ay = (tr.y - tl.y) / max(1, bits.width - 1) / 2.0
        val bx = (bl.x - tl.x) / max(1, bits.height - 1) / 2.0; val by = (bl.y - tl.y) / max(1, bits.height - 1) / 2.0
        return doubleArrayOf(tl.x - ax - bx, tl.y - ay - by, tr.x + ax - bx, tr.y + ay - by, br.x + ax + bx, br.y + ay + by, bl.x - ax + bx, bl.y - ay + by)
    }

    /** PDF417: the start pattern's top / bottom left (0, 1) and the stop pattern's top / bottom right (2, 3). */
    private fun pdf417Corners(p: Array<ResultPoint?>): DoubleArray {
        val c = listOf(p.getOrNull(0), p.getOrNull(2), p.getOrNull(3), p.getOrNull(1))
        return if (c.all { it != null }) c.flatMap { listOf(it!!.x.toDouble(), it.y.toDouble()) }.toDoubleArray() else clockwise(p)
    }

    /** Any points: their bounding box's corners, or four points clockwise from the one nearest the top left. */
    private fun clockwise(points: Array<ResultPoint?>): DoubleArray {
        val p = points.filterNotNull()
        if (p.size == 4) {
            val cx = p.map { it.x }.average(); val cy = p.map { it.y }.average()
            val sorted = p.sortedBy { kotlin.math.atan2((it.y - cy).toDouble(), (it.x - cx).toDouble()) } // (y down: clockwise)
            val start = sorted.indices.minBy { sorted[it].x + sorted[it].y }
            return (0 until 4).flatMap { val q = sorted[(start + it) % 4]; listOf(q.x.toDouble(), q.y.toDouble()) }.toDoubleArray()
        }
        val x0 = p.minOf { it.x }.toDouble(); val x1 = p.maxOf { it.x }.toDouble()
        val y0 = p.minOf { it.y }.toDouble(); val y1 = p.maxOf { it.y }.toDouble()
        return doubleArrayOf(x0, y0, x1, y0, x1, y1, x0, y1)
    }

    /** A 1D code: ZXing gives the scan line, from the code's start to its end (its reading direction: a code turned or
     *  upside down too), between the centres of its guard patterns. The line is stretched to the outer bars (to the
     *  last dark pixel before a gap of 4 narrow bars), then followed towards the bars' tops and bottoms, line by line
     *  (each matched against the last within a pixel of shift along it, so a tilted code is followed too) while it
     *  still matches and still crosses bars. */
    private fun linearCorners(r: Result, black: BitMatrix): DoubleArray {
        val p = r.resultPoints.filterNotNull()
        if (p.size < 2) return clockwise(r.resultPoints)
        val a = p.first(); val b = p.last()
        val (dx, dy) = unit(b.x - a.x, b.y - a.y)
        val ux = dy; val uy = -dx // the code's "up" (y down)
        val length = hypot((b.x - a.x).toDouble(), (b.y - a.y).toDouble())
        fun dark(x: Double, y: Double): Boolean { val xi = Math.round(x).toInt(); val yi = Math.round(y).toInt(); return xi in 0 until black.width && yi in 0 until black.height && black.get(xi, yi) }
        // the narrow bar's width: a low percentile of the runs along the line
        val runs = mutableListOf<Int>()
        var run = 0; var last = dark(a.x.toDouble(), a.y.toDouble())
        for (t in 1..length.toInt()) { val d = dark(a.x + dx * t, a.y + dy * t); if (d == last) run++ else { runs += run + 1; run = 0; last = d } }
        val narrow = runs.sorted().getOrNull(runs.size / 10)?.coerceAtLeast(1) ?: 1
        fun stretch(sign: Int, from: Double): Double { // the outer bar's far edge beyond `from` (t along the line)
            var edge = from; var gap = 0; var t = from
            while (gap <= 4 * narrow && t in -length..2 * length) {
                t += sign
                if (dark(a.x + dx * t, a.y + dy * t)) { edge = t; gap = 0 } else gap++
            }
            return edge + if (sign > 0) 1 else 0
        }
        val t0 = stretch(-1, 0.0); val t1 = stretch(1, length)
        val n = (t1 - t0).toInt()
        fun line(k: Int, shift: Int) = BooleanArray(n) { dark(a.x + dx * (t0 + it + shift) + ux * k, a.y + dy * (t0 + it + shift) + uy * k) }
        fun crossings(l: BooleanArray) = (1 until l.size).count { l[it] != l[it - 1] }
        val reference = crossings(line(0, 0))
        fun follow(step: Int): Pair<Int, Int> { // (the last line's offset along "up", its shift along the line)
            var k = 0; var shift = 0; var prev = line(0, 0)
            while (true) {
                val (s, next) = (-1..1).map { d -> (shift + d) to line(k + step, shift + d) }
                    .maxBy { (_, l) -> l.indices.count { l[it] == prev[it] } }
                val same = next.indices.count { next[it] == prev[it] }.toDouble() / n
                if (same < 0.8 || crossings(next) < reference / 2 || kotlin.math.abs(k) > 4 * n) break
                k += step; shift = s; prev = next
            }
            return k to shift
        }
        val (top, ts) = follow(1)
        val (bottom, bs) = follow(-1)
        fun at(t: Double, k: Int) = listOf(a.x + dx * t + ux * (k + 0.5 * Integer.signum(k)), a.y + dy * t + uy * (k + 0.5 * Integer.signum(k)))
        return (at(t0 + ts, top) + at(t1 + ts, top) + at(t1 + bs, bottom) + at(t0 + bs, bottom)).toDoubleArray()
    }

    private fun unit(x: Float, y: Float): Pair<Double, Double> { val l = hypot(x, y).toDouble().takeIf { it > 0 } ?: 1.0; return x / l to y / l }
    private fun near(a: DoubleArray, b: DoubleArray): Boolean {
        val ax = (a[0] + a[4]) / 2; val ay = (a[1] + a[5]) / 2; val bx = (b[0] + b[4]) / 2; val by = (b[1] + b[5]) / 2
        return hypot(ax - bx, ay - by) < max(8.0, min(hypot(a[4] - a[0], a[5] - a[1]), hypot(b[4] - b[0], b[5] - b[1])) / 4)
    }

    /** The JSON barcode.js reads: [{v, f, b: [x, y, w, h], c: [8]}], `scale` / `dx`, `dy`: to the caller's pixels. */
    fun json(found: List<Found>, scale: Double = 1.0, dx: Double = 0.0, dy: Double = 0.0): String {
        val sb = StringBuilder("[")
        for ((i, f) in found.withIndex()) {
            val c = DoubleArray(8) { if (it % 2 == 0) f.corners[it] * scale + dx else f.corners[it] * scale + dy }
            val xs = (0 until 4).map { c[2 * it] }; val ys = (0 until 4).map { c[2 * it + 1] }
            if (i > 0) sb.append(',')
            sb.append("{\"v\":").append(quote(f.text)).append(",\"f\":\"").append(f.format).append("\",\"b\":[")
                .append(xs.min()).append(',').append(ys.min()).append(',').append(xs.max() - xs.min()).append(',').append(ys.max() - ys.min())
                .append("],\"c\":[").append(c.joinToString(",")).append("]}")
        }
        return sb.append(']').toString()
    }

    private fun quote(s: String): String {
        val sb = StringBuilder("\"")
        for (ch in s) when {
            ch == '"' -> sb.append("\\\""); ch == '\\' -> sb.append("\\\\")
            ch < ' ' || ch == ' ' || ch == ' ' -> sb.append(String.format("\\u%04x", ch.code))
            else -> sb.append(ch)
        }
        return sb.append('"').toString()
    }
}

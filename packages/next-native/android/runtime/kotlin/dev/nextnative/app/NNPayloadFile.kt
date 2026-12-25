// A compressed route payload of the app bundle (SPEC §4.1, compiler platform 'android'): `routes/<path>.rscz`, the
// `.rsc` bytes zlib-compressed in 64 KiB blocks, in the layout of iOS's LZFSE `.rscz` (ios/Runtime/App/NNPayloadFile.swift):
// "pbzz" and the block size as a big-endian UInt64, then per block its raw and stored sizes (big-endian UInt64) and the
// zlib bytes (stored as is when the sizes are equal). The asset is stored uncompressed in the APK and memory-mapped, so
// rows of a long list that stay unparsed (NNLazyRows) cost no memory until shown. A range is read by inflating the
// blocks it covers; the last partly read block stays decoded for the next rows. The web islands page's chunks use the
// same layout (`web/islands.pack`, NNWebIslands).

package dev.nextnative.app

import android.content.res.AssetManager
import dev.nextnative.flight.FlightPayloadBytes
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.util.zip.Inflater

class NNPayloadFile private constructor(private val file: ByteBuffer, private val blockSize: Int, private val blocks: IntArray, override val count: Int) : FlightPayloadBytes {
    /** Decoded blocks kept for the next reads (least recently used first out): 1 for a route payload (its rows read
     *  forward), more for web/islands.pack, whose pooled pages each read the same blocks (NNWebIslands). */
    var cacheBlocks = 1
    private val cached = LinkedHashMap<Int, ByteArray>(16, 0.75f, true)
    private val inflater = Inflater()

    /** The bytes `from ..< until`; fewer (those before the first block that does not decode whole: a damaged file) rather
     *  than invented ones, so a parse of them fails as on a payload cut short (iOS: NNPayloadFile.read). */
    @Synchronized
    override fun read(from: Int, until: Int): ByteArray {
        val out = ByteArray(until - from)
        var block = from / blockSize
        while (block * blockSize < until) {
            val start = block * blockSize
            val end = minOf(start + blockSize, count)
            val a = maxOf(from, start)
            val b = minOf(until, end)
            if (a == start && b == end) {
                if (!decode(block, out, start - from)) return out.copyOf(a - from)
            } else {
                val bytes = cached[block] ?: ByteArray(end - start).also {
                    if (!decode(block, it, 0)) return out.copyOf(a - from)
                    if (cached.size >= cacheBlocks) cached.remove(cached.keys.first())
                    cached[block] = it
                }
                System.arraycopy(bytes, a - start, out, a - from, b - a)
            }
            block++
        }
        return out
    }

    /** Block `i` (raw size per the header) into `dst` at `at`; false when it does not decode to its whole size (its
     *  zlib bytes cut short or damaged: an inflater's DataFormatException too). */
    private fun decode(i: Int, dst: ByteArray, at: Int): Boolean {
        val offset = blocks[i * 3]
        val stored = blocks[i * 3 + 1]
        val raw = blocks[i * 3 + 2]
        val src = ByteArray(stored)
        val dup = file.duplicate()
        dup.position(offset)
        dup.get(src)
        if (stored == raw) { System.arraycopy(src, 0, dst, at, raw); return true }
        inflater.reset()
        inflater.setInput(src)
        var n = 0
        try {
            while (n < raw) {
                val k = inflater.inflate(dst, at + n, raw - n)
                if (k == 0 && (inflater.finished() || inflater.needsInput() || inflater.needsDictionary())) break
                n += k
            }
        } catch (e: java.util.zip.DataFormatException) { return false }
        return n == raw
    }

    companion object {
        /** Maps (or reads) an uncompressed asset and indexes its blocks; null when it is not a valid payload. */
        fun open(assets: AssetManager, path: String): NNPayloadFile? {
            val buffer: ByteBuffer = try {
                assets.openFd(path).use { fd ->
                    FileInputStream(fd.fileDescriptor).channel.use { ch -> ch.map(FileChannel.MapMode.READ_ONLY, fd.startOffset, fd.length) }
                }
            } catch (e: Exception) {
                try { ByteBuffer.wrap(assets.open(path).use { it.readBytes() }) } catch (e2: Exception) { return null }
            }
            return parse(buffer)
        }

        /** Maps a file (an adopted deployment's blob, a dev bundle's file); null when it is not a valid payload. */
        fun open(file: java.io.File): NNPayloadFile? = try {
            java.io.RandomAccessFile(file, "r").channel.use { ch -> parse(ch.map(FileChannel.MapMode.READ_ONLY, 0, ch.size())) }
        } catch (e: java.io.IOException) { null }

        fun parse(file: ByteBuffer): NNPayloadFile? {
            val size = file.limit()
            if (size < 12) return null
            val magic = ByteArray(4)
            file.duplicate().get(magic)
            if (String(magic, Charsets.US_ASCII) != "pbzz") return null
            fun u64(at: Int): Long = file.getLong(at) // big-endian by default
            val blockSize = u64(4)
            if (blockSize < 1 || blockSize > (1L shl 24)) return null // 16 MiB max per block
            val maxTotal = 256L shl 20 // 256 MiB total decompressed cap (prevents 32-bit count wrap & zip bombs)
            val list = ArrayList<Int>()
            var at = 12
            var count = 0L
            while (at + 16 <= size) {
                val raw = u64(at)
                val stored = u64(at + 8)
                // every block but the last holds exactly blockSize bytes
                if (count % blockSize != 0L || raw < 0 || raw > blockSize || stored < 0 || stored > size - at - 16) return null
                if (raw > maxTotal - count) return null
                list.add(at + 16); list.add(stored.toInt()); list.add(raw.toInt())
                count += raw
                at += 16 + stored.toInt()
            }
            if (at != size || count > Int.MAX_VALUE) return null
            return NNPayloadFile(file, blockSize.toInt(), list.toIntArray(), count.toInt())
        }
    }
}

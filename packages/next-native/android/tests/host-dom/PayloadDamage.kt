// stability-native: a damaged `.rscz` block (zlib bytes cut short behind a header that still adds up, or replaced by
// junk) reads as a payload cut short: NNPayloadFile.read gives the bytes before that block and no more. Before: a block
// cut short came back full length with zeros for the lost bytes (a parse of invented bytes), junk threw the inflater's
// DataFormatException out of read (iOS twin: NNPayloadFile.swift, Tests/Flight). Usage: java … PayloadDamageKt
// (yoga-fixtures/run.sh).

import dev.nextnative.app.NNPayloadFile
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.zip.Deflater
import kotlin.system.exitProcess

private const val BLOCK = 65536

/** A pbzz file of `data` in BLOCK-sized zlib blocks; `damage` may rewrite each block's stored bytes. */
private fun pack(data: ByteArray, damage: (Int, ByteArray) -> ByteArray = { _, b -> b }): ByteBuffer {
    val out = ByteArrayOutputStream()
    fun u64(v: Long) { for (i in 7 downTo 0) out.write((v ushr (8 * i)).toInt() and 0xff) }
    out.write("pbzz".toByteArray()); u64(BLOCK.toLong())
    var at = 0; var i = 0
    while (at < data.size) {
        val raw = data.copyOfRange(at, minOf(at + BLOCK, data.size))
        val d = Deflater(); d.setInput(raw); d.finish()
        val buf = ByteArray(raw.size + 1024); val n = d.deflate(buf); d.end()
        val stored = damage(i, buf.copyOf(n))
        u64(raw.size.toLong()); u64(stored.size.toLong()); out.write(stored)
        at += raw.size; i++
    }
    return ByteBuffer.wrap(out.toByteArray())
}

fun main() {
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL PayloadDamage: $what") } }
    val data = ByteArray(3 * BLOCK - 100) { i -> ("row $i;".hashCode() % 7 + 'a'.code).toByte() }
    data[0] = '#'.code.toByte()
    fun read(f: NNPayloadFile, from: Int, until: Int): ByteArray? =
        try { f.read(from, until) } catch (e: Exception) { println("FAIL PayloadDamage: read($from, $until) threw $e"); failures++; null }

    val whole = NNPayloadFile.parse(pack(data))!!
    check(read(whole, 0, whole.count)?.contentEquals(data) == true, "an intact file reads back whole")

    for ((name, damage) in listOf<Pair<String, (Int, ByteArray) -> ByteArray>>(
        "cut short" to { i, b -> if (i == 1) b.copyOf(b.size / 2) else b },
        "junk" to { i, b -> if (i == 1) ByteArray(b.size) { 0x5a } else b },
    )) {
        val f = NNPayloadFile.parse(pack(data, damage))
        check(f != null && f.count == data.size, "$name: the header still adds up (count ${f?.count})")
        if (f == null) continue
        val all = read(f, 0, f.count)
        check(all != null && all.size == BLOCK && all.contentEquals(data.copyOf(BLOCK)),
            "$name: a whole read gives block 0 only (${all?.size} of ${data.size} bytes${if (all != null && all.size == data.size) ", invented ones" else ""})")
        val inside = read(f, BLOCK + 10, BLOCK + 20) // a range inside the damaged block (the cached path)
        check(inside != null && inside.isEmpty(), "$name: a range inside the damaged block gives nothing (${inside?.size} bytes)")
        val after = read(f, 2 * BLOCK, 2 * BLOCK + 10) // the block after it is intact
        check(after != null && after.contentEquals(data.copyOfRange(2 * BLOCK, 2 * BLOCK + 10)), "$name: the next block still reads")
        check(read(f, 0, 1)?.firstOrNull() == '#'.code.toByte(), "$name: the first byte")
    }
    // contrarian-review-merge sec (track 6): a header that adds up but asks for 1 GiB blocks, past Int.MAX_VALUE in all
    // (MAIN: count.toInt() wrapped to a negative size) or more than 256 MiB (the Swift twin: ios/Tests/Flight/main.swift)
    fun header(block: Long, blocks: Int): ByteBuffer {
        val b = ByteBuffer.allocate(12 + 16 * blocks)
        b.put("pbzz".toByteArray()).putLong(block)
        repeat(blocks) { b.putLong(block).putLong(0) }
        return b.also { it.flip() }
    }
    check(NNPayloadFile.parse(header(1L shl 30, 3)) == null, "three 1 GiB blocks (count past Int.MAX_VALUE) are refused (${NNPayloadFile.parse(header(1L shl 30, 3))?.count})")
    check(NNPayloadFile.parse(header(1L shl 24, 17)) == null, "17 blocks of 16 MiB (272 MiB) are refused")
    check(NNPayloadFile.parse(header(1L shl 24, 16))?.count == 256 shl 20, "16 blocks of 16 MiB (256 MiB) open")
    if (failures > 0) exitProcess(1)
    println("PayloadDamage: pass")
}

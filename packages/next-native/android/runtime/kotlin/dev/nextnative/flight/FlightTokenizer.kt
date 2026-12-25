// Port of ios/Runtime/Flight/FlightTokenizer.swift (lockstep:).

package dev.nextnative.flight

/** One Flight row, `<hexId>:<tag><body>`. `tag` is 0 for model (JSON) rows. */
internal class FlightRow(
    @JvmField val id: Long,
    @JvmField val tag: Int,
    @JvmField val body: ByteSlice,
    /** Where `body` starts in the whole stream. */
    @JvmField val offset: Int,
)

/** Incremental row splitter, a port of React's `processBinaryChunk` state machine.
 *
 *  Length-prefixed tags (`T` text and the typed arrays) carry `<hexByteLength>,` followed by exactly that many
 *  bytes and no newline; every other row runs to `\n`. Rows may span `feed` calls. Bodies stay bytes, so a
 *  chunk boundary inside a multi-byte UTF-8 sequence is harmless. */
internal class FlightTokenizer {
    private enum class State { ID, TAG, LENGTH, LINE, FIXED }

    private var state = State.ID
    private var id = 0L
    private var tag = 0
    private var remaining = 0L // `FIXED`: body bytes still expected
    private var carry = ByteArray(0) // start of a row that began in an earlier chunk
    private var carryCount = 0
    /** Bytes of the earlier chunks, and where the current row's body starts (stream offsets). */
    var consumed = 0
        private set
    private var bodyStart = 0
    /** A row's first byte (its id) was read and the row is not whole yet. */
    private var inRow = false
    /** Next 16.4: responses the router may cache start with a marker byte before the first row, `~` (partial: dynamic
     *  holes left) or `#` (complete). Null when the stream has none. */
    var isPartial: Boolean? = null
        private set

    fun feed(bytes: ByteArray, emit: (FlightRow) -> Unit) {
        val n = bytes.size
        var i = 0
        if (consumed == 0 && n > 0 && (bytes[0] == HASH || bytes[0] == TILDE)) {
            isPartial = bytes[0] == TILDE
            i = 1
        }
        while (i < n) {
            when (state) {
                State.ID -> {
                    val c = bytes[i].toInt() and 0xFF
                    i += 1
                    inRow = true
                    if (c == ':'.code) state = State.TAG else id = id * 16 + hexValue(c)
                }
                State.TAG -> {
                    val c = bytes[i].toInt() and 0xFF
                    if (isLengthPrefixed(c)) {
                        tag = c; state = State.LENGTH; i += 1
                    } else if (c in 'A'.code..'Z'.code || c == '#'.code || c == 'r'.code || c == 'x'.code) {
                        tag = c; state = State.LINE; i += 1
                    } else {
                        tag = 0; state = State.LINE // model row: the JSON starts at this byte
                    }
                    bodyStart = consumed + i
                }
                State.LENGTH -> {
                    val c = bytes[i].toInt() and 0xFF
                    i += 1
                    // a non-hex byte or a wrapped length must not make `FIXED` slice backwards (never crash)
                    if (c == ','.code) {
                        state = State.FIXED; bodyStart = consumed + i
                    } else {
                        remaining = maxOf(0L, remaining * 16 + hexValue(c))
                    }
                }
                State.LINE -> {
                    var end = i
                    while (end < n && bytes[end] != NEWLINE) end++
                    if (end < n) {
                        finishRow(ByteSlice(bytes, i, end), emit)
                        i = end + 1
                    } else {
                        appendCarry(bytes, i, n)
                        i = n
                    }
                }
                State.FIXED -> {
                    if (n - i >= remaining) {
                        val end = i + remaining.toInt()
                        finishRow(ByteSlice(bytes, i, end), emit)
                        i = end
                    } else {
                        appendCarry(bytes, i, n)
                        remaining -= (n - i).toLong()
                        i = n
                    }
                }
            }
        }
        consumed += n
    }

    /** The bytes fed so far stop inside a row. React ends every row (a newline; `T` and typed-array rows after their
     *  byte length), so at the end of a stream this means the response was cut short: a dropped connection the HTTP
     *  stack did not report, or an intermediary that ended the body early (flight-resilience). */
    val isCut: Boolean get() = inRow

    private fun appendCarry(bytes: ByteArray, from: Int, to: Int) {
        val add = to - from
        if (carryCount + add > carry.size) carry = carry.copyOf(maxOf(carry.size * 2, carryCount + add, 64))
        System.arraycopy(bytes, from, carry, carryCount, add)
        carryCount += add
    }

    private fun finishRow(tail: ByteSlice, emit: (FlightRow) -> Unit) {
        val body = if (carryCount == 0) tail else {
            val joined = ByteArray(carryCount + tail.count)
            System.arraycopy(carry, 0, joined, 0, carryCount)
            System.arraycopy(tail.array, tail.start, joined, carryCount, tail.count)
            ByteSlice.of(joined)
        }
        emit(FlightRow(id, tag, body, bodyStart))
        state = State.ID
        inRow = false
        id = 0
        tag = 0
        remaining = 0
        carryCount = 0
    }

    companion object {
        private const val HASH = '#'.code.toByte()
        private const val TILDE = '~'.code.toByte()
        private const val NEWLINE = 0x0A.toByte()

        /** Typed-array rows (`A O o U S s L l G g M m V b`): length-prefixed like `T`, but binary. */
        fun isBinary(tag: Int): Boolean = tag != 'T'.code && isLengthPrefixed(tag)

        private fun isLengthPrefixed(c: Int): Boolean = when (c.toChar()) {
            'T', 'A', 'O', 'o', 'b', 'U', 'S', 's', 'L', 'l', 'G', 'g', 'M', 'm', 'V' -> true
            else -> false
        }

        private fun hexValue(c: Int): Long = (c - (if (c > 96) 87 else if (c > 64) 55 else 48)).toLong()
    }
}

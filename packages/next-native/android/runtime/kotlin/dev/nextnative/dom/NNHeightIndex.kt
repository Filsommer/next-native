// Row offsets of a virtual list, the port of ios/Runtime/DOM/Virtual/NNHeightIndex.swift: two Fenwick trees (measured
// extents, count of rows not measured yet), so the top of any row, the row at any offset, and an update of one row's
// extent are O(log n), and a new estimate for the unmeasured rows is O(1).

package dev.nextnative.dom

class NNHeightIndex(count: Int = 0) {
    var count = 0
        private set
    /** Space between rows (flex `row-gap`). */
    var gap = 0.0
    /** Extent assumed for rows that were never measured. */
    var estimate = 44.0

    /** Per row: measured extent, or NaN. */
    private var extents = DoubleArray(0)
    private var measured = DoubleArray(1) // 1-based Fenwick tree of measured extents
    private var unknown = IntArray(1)     // 1-based Fenwick tree of unmeasured-row counts
    var measuredSum = 0.0
        private set
    var measuredCount = 0
        private set

    init { reset(DoubleArray(count) { Double.NaN }) }

    /** Replaces every row (in order) with `extents` (NaN = not measured) in O(n). */
    fun reset(values: DoubleArray) {
        extents = values
        count = values.size
        measured = DoubleArray(count + 1)
        unknown = IntArray(count + 1)
        measuredSum = 0.0
        measuredCount = 0
        for (i in values.indices) {
            val e = values[i]
            if (!e.isNaN()) { measured[i + 1] = e; measuredSum += e; measuredCount++ } else unknown[i + 1] = 1
        }
        var i = 1
        while (i <= count) { // linear-time Fenwick construction: push each node into its parent
            val parent = i + (i and -i)
            if (parent <= count) { measured[parent] += measured[i]; unknown[parent] += unknown[i] }
            i++
        }
    }

    /** Every row back to "not measured" (a new width). */
    fun clear() = reset(DoubleArray(count) { Double.NaN })

    fun isMeasured(i: Int): Boolean = !extents[i].isNaN()
    // Project lookups into the space assigned by the table. Measurements and gaps stay natural.
    var tableRowsHeight = 0.0
    val naturalRowsHeight: Double get() = measuredSum + (count - measuredCount) * estimate
    val naturalTotal: Double get() = naturalRowsHeight + maxOf(0, count - 1) * gap

    private fun fitted(sum: Double, rows: Int): Double {
        if (tableRowsHeight <= 0 || count == 0) return sum
        val natural = naturalRowsHeight
        if (tableRowsHeight <= natural) return sum
        return if (natural > 0) sum * (tableRowsHeight / natural) else rows * (tableRowsHeight / count)
    }

    fun extent(i: Int): Double = fitted(extents[i].let { if (it.isNaN()) estimate else it }, 1)

    fun set(i: Int, extent: Double) {
        val old = extents[i]
        if (old == extent) return
        extents[i] = extent
        val was = if (old.isNaN()) 0.0 else old
        measuredSum += extent - was
        if (old.isNaN()) measuredCount++
        var k = i + 1
        while (k <= count) {
            measured[k] += extent - was
            if (old.isNaN()) unknown[k] -= 1
            k += k and -k
        }
    }

    /** Top of row `i` (`i == count`: the end of the last row's gap). */
    fun offset(i: Int): Double {
        var sum = 0.0
        var n = 0
        var k = i
        while (k > 0) {
            sum += measured[k]
            n += unknown[k]
            k -= k and -k
        }
        return fitted(sum + n * estimate, i) + i * gap
    }

    val total: Double get() = if (count == 0) 0.0 else offset(count) - gap

    /** The row whose box or trailing gap contains `y` (clamped to the rows). */
    fun row(y: Double): Int {
        if (count == 0) return 0
        var pos = 0
        var rest = y
        var step = 1
        while (step * 2 <= count) step *= 2
        while (step > 0) {
            val next = pos + step
            if (next <= count) {
                val rows = next and -next
                val span = fitted(measured[next] + unknown[next] * estimate, rows) + rows * gap
                if (span <= rest) { pos = next; rest -= span }
            }
            step /= 2
        }
        return minOf(pos, count - 1)
    }

    /** An independent copy (a re-render of the same list starts from the extents measured so far). */
    fun copy(): NNHeightIndex = NNHeightIndex().also { it.reset(extents.copyOf()); it.gap = gap; it.estimate = estimate }
}

// Row offsets of a virtual list: two Fenwick trees (measured extents, count of rows not measured yet), so the top of
// any row, the row at any offset, and an update of one row's extent are O(log n), and a new estimate for the
// unmeasured rows is O(1). Foundation-only.

import Foundation

struct NNHeightIndex {
    private(set) var count = 0
    /// Space between rows (flex `row-gap`).
    var gap: Double = 0
    /// Extent assumed for rows that were never measured.
    var estimate: Double = 44

    /// Per row: measured extent, or nil.
    private var extents: [Double?] = []
    private var measured: [Double] = [] // 1-based Fenwick tree of measured extents
    private var unknown: [Int] = []     // 1-based Fenwick tree of unmeasured-row counts
    private(set) var measuredSum: Double = 0
    private(set) var measuredCount = 0

    init(count: Int = 0) { reset(Array(repeating: nil, count: count)) }

    /// Replaces every row (in order) with `extents` (nil = not measured) in O(n).
    mutating func reset(_ extents: [Double?]) {
        self.extents = extents
        count = extents.count
        measured = Array(repeating: 0, count: count + 1)
        unknown = Array(repeating: 0, count: count + 1)
        measuredSum = 0
        measuredCount = 0
        for (i, e) in extents.enumerated() {
            if let e { measured[i + 1] = e; measuredSum += e; measuredCount += 1 } else { unknown[i + 1] = 1 }
        }
        var i = 1
        while i <= count { // linear-time Fenwick construction: push each node into its parent
            let parent = i + (i & -i)
            if parent <= count { measured[parent] += measured[i]; unknown[parent] += unknown[i] }
            i += 1
        }
    }

    func isMeasured(_ i: Int) -> Bool { extents[i] != nil }
    // A table can assign its row group more space than the measured and estimated rows need.
    // Project every lookup into that space, never the stored measurements or border spacing.
    var tableRowsHeight = 0.0
    var naturalRowsHeight: Double { measuredSum + Double(count - measuredCount) * estimate }
    var naturalTotal: Double { naturalRowsHeight + Double(max(0, count - 1)) * gap }

    private func fitted(_ sum: Double, rows: Int) -> Double {
        guard tableRowsHeight > 0, count > 0 else { return sum }
        let natural = naturalRowsHeight
        guard tableRowsHeight > natural else { return sum }
        return natural > 0 ? sum * (tableRowsHeight / natural) : Double(rows) * (tableRowsHeight / Double(count))
    }

    func extent(_ i: Int) -> Double { fitted(extents[i] ?? estimate, rows: 1) }

    mutating func set(_ i: Int, _ extent: Double) {
        let old = extents[i]
        guard old != extent else { return }
        extents[i] = extent
        measuredSum += extent - (old ?? 0)
        if old == nil { measuredCount += 1 }
        var k = i + 1
        while k <= count {
            measured[k] += extent - (old ?? 0)
            if old == nil { unknown[k] -= 1 }
            k += k & -k
        }
    }

    /// Top of row `i` (`i == count`: the end of the last row's gap).
    func offset(_ i: Int) -> Double {
        var sum = 0.0, n = 0, k = i
        while k > 0 {
            sum += measured[k]
            n += unknown[k]
            k -= k & -k
        }
        return fitted(sum + Double(n) * estimate, rows: i) + Double(i) * gap
    }

    var total: Double { count == 0 ? 0 : offset(count) - gap }

    /// The row whose box or trailing gap contains `y` (clamped to the rows).
    func row(at y: Double) -> Int {
        guard count > 0 else { return 0 }
        var pos = 0, rest = y
        var step = 1
        while step * 2 <= count { step *= 2 }
        while step > 0 {
            let next = pos + step
            if next <= count {
                let rows = next & -next
                let span = fitted(measured[next] + Double(unknown[next]) * estimate, rows: rows) + Double(rows) * gap
                if span <= rest { pos = next; rest -= span }
            }
            step /= 2
        }
        return min(pos, count - 1)
    }
}

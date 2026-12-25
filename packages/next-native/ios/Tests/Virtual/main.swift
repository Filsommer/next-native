// NNHeightIndex (DOM/Virtual) against a plain array: random measurements, estimates, gaps and resets; every
// offset, the total and the row at many offsets must match.

import Foundation

var failures = 0
func check(_ ok: Bool, _ message: @autoclosure () -> String) {
    if !ok { failures += 1; if failures <= 20 { print("FAIL", message()) } }
}

struct Naive {
    var extents: [Double?]
    var estimate: Double
    var gap: Double
    func offset(_ i: Int) -> Double { (0..<i).reduce(0) { $0 + (extents[$1] ?? estimate) + gap } }
    var total: Double { extents.isEmpty ? 0 : offset(extents.count) - gap }
    func row(at y: Double) -> Int {
        var i = 0
        while i + 1 < extents.count, offset(i + 1) <= y { i += 1 }
        return i
    }
}

var rng = SystemRandomNumberGenerator()
var checks = 0
// Table surplus changes all three coordinate queries together. Estimating and then
// measuring rows must never incorporate the extra height into the stored measurements.
do {
    var index = NNHeightIndex()
    index.reset([10, nil, 30])
    index.gap = 3
    index.estimate = 20
    index.tableRowsHeight = 120
    check(index.total == 126 && index.naturalTotal == 66, "table spacing stays fixed")
    check(index.offset(1) == 23 && index.offset(2) == 66, "scaled row offsets")
    check(index.row(at: 22.5) == 0 && index.row(at: 23) == 1 && index.row(at: 66) == 2, "fitted inverse lookup")
    index.set(1, 40)
    check(index.extent(1) == 60 && index.offset(2) == 81 && index.total == 126, "replace estimate")
    index.tableRowsHeight = 0
    check(index.naturalTotal == 86 && index.total == 86 && index.extent(1) == 40, "restore natural extents")
    index.reset([0, 0, 0])
    index.tableRowsHeight = 90
    check(index.total == 96 && index.extent(1) == 30 && index.row(at: 66) == 2, "share among empty rows")
}
for count in [0, 1, 2, 3, 7, 64, 100, 1000] {
    var index = NNHeightIndex(count: count)
    var naive = Naive(extents: Array(repeating: nil, count: count), estimate: index.estimate, gap: 0)
    for step in 0..<300 {
        switch Int.random(in: 0..<10, using: &rng) {
        case 0: index.estimate = Double(Int.random(in: 20...140)); naive.estimate = index.estimate
        case 1: index.gap = Double(Int.random(in: 0...12)); naive.gap = index.gap
        case 2 where step % 50 == 0:
            let extents = (0..<count).map { _ in Bool.random() ? Double(Int.random(in: 0...200)) : nil }
            index.reset(extents); naive.extents = extents
        default:
            guard count > 0 else { continue }
            let i = Int.random(in: 0..<count), e = Double(Int.random(in: 0...200))
            index.set(i, e); naive.extents[i] = e
        }
        check(abs(index.total - naive.total) < 1e-6, "count \(count) step \(step): total \(index.total) vs \(naive.total)")
        for i in stride(from: 0, through: count, by: max(1, count / 17)) {
            check(abs(index.offset(i) - naive.offset(i)) < 1e-6, "count \(count): offset(\(i)) \(index.offset(i)) vs \(naive.offset(i))")
            checks += 1
        }
        for _ in 0..<8 where count > 0 {
            let y = Double.random(in: -10...(naive.total + 50), using: &rng)
            check(index.row(at: y) == naive.row(at: y), "count \(count): row(at: \(y)) \(index.row(at: y)) vs \(naive.row(at: y))")
            checks += 1
        }
        let measured = naive.extents.compactMap { $0 }
        check(index.measuredCount == measured.count && abs(index.measuredSum - measured.reduce(0, +)) < 1e-6, "count \(count): measured sums")
    }
}
print("height index: \(checks) checks, \(failures) failures")
exit(failures == 0 ? 0 : 1)

// CSS easing functions (cubic-bezier, the keywords, steps, linear()) evaluated in Swift: keyframe animations are
// sampled by the runtime, so per-keyframe easing and transform interpolation follow CSS exactly.

import Foundation

public enum NNTimingFunction: Equatable, Sendable {
    case cubic(Double, Double, Double, Double)
    /// `position`: jump-start (start), jump-end (end), jump-none, jump-both.
    case steps(Int, position: String)
    /// `linear(…)`: (output, input) pairs, every input given (the converter's canonical form).
    case linearPoints([Double])

    public static let linear = NNTimingFunction.cubic(0, 0, 1, 1)
    public static let ease = NNTimingFunction.cubic(0.25, 0.1, 0.25, 1)

    /// From the table: `[x1, y1, x2, y2]`, `["steps", n, position]`, `["linear", y0, x0, …]` or a keyword.
    public init(_ v: NNStyleValue?) {
        switch v {
        case .list(let l)? where l.count == 4 && l[0].keyword == nil:
            self = .cubic(l[0].number ?? 0, l[1].number ?? 0, l[2].number ?? 1, l[3].number ?? 1)
        case .list(let l)? where l.first?.keyword == "steps":
            let position = l.count > 2 ? l[2].keyword ?? "end" : "end"
            self = .steps(max(Int(l.count > 1 ? l[1].number ?? 1 : 1), 1), position: position)
        case .list(let l)? where l.first?.keyword == "linear" && l.count >= 5:
            self = .linearPoints(l.dropFirst().prefix((l.count - 1) - (l.count - 1) % 2).map { $0.number ?? 0 })
        case .keyword(let k)?:
            switch k {
            case "linear": self = .linear
            case "ease-in": self = .cubic(0.42, 0, 1, 1)
            case "ease-out": self = .cubic(0, 0, 0.58, 1)
            case "ease-in-out": self = .cubic(0.42, 0, 0.58, 1)
            case "step-start": self = .steps(1, position: "start")
            case "step-end": self = .steps(1, position: "end")
            default: self = .ease
            }
        default: self = .ease
        }
    }

    /// Output progress for input progress `x` in 0…1.
    public func callAsFunction(_ x: Double) -> Double {
        switch self {
        case .steps(let n, let position):
            // CSS Easing 1 §2.3.1 (the before flag aside)
            let both = position == "jump-both"
            let start = both || position == "start" || position == "jump-start"
            var jumps = position == "jump-none" ? n - 1 : both ? n + 1 : n
            if jumps <= 0 { jumps = n }
            var step = floor(x * Double(n)) + (start ? 1 : 0)
            if x >= 0, step < 0 { step = 0 }
            if x <= 1, step > Double(jumps) { step = Double(jumps) }
            return step / Double(jumps)
        case .linearPoints(let p):
            // CSS Easing 2 §2.1.2: between the last point at or before `x` and the next one (extrapolated past the ends)
            let n = p.count / 2
            if n == 0 { return x }
            if n == 1 { return p[0] }
            var a = 0
            for i in 0..<n where p[i * 2 + 1] <= x { a = i }
            if a == n - 1 { a -= 1 }
            let ax = p[a * 2 + 1], bx = p[a * 2 + 3]
            if ax == bx { return p[a * 2 + 2] }
            return p[a * 2] + (x - ax) / (bx - ax) * (p[a * 2 + 2] - p[a * 2])
        case .cubic(let x1, let y1, let x2, let y2):
            if x1 == y1 && x2 == y2 { return x } // linear
            // solve bezierX(t) = x (Newton, then bisection), return bezierY(t)
            func bx(_ t: Double) -> Double { ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t }
            func by(_ t: Double) -> Double { ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t }
            func dbx(_ t: Double) -> Double { 3 * (1 - 3 * x2 + 3 * x1) * t * t + 2 * (3 * x2 - 6 * x1) * t + 3 * x1 }
            var t = x
            for _ in 0..<8 {
                let err = bx(t) - x
                if abs(err) < 1e-7 { return by(t) }
                let d = dbx(t)
                if abs(d) < 1e-6 { break }
                t -= err / d
            }
            var lo = 0.0, hi = 1.0
            t = x
            for _ in 0..<40 {
                let v = bx(t)
                if abs(v - x) < 1e-7 { break }
                if v < x { lo = t } else { hi = t }
                t = (lo + hi) / 2
            }
            return by(t)
        }
    }

    /// Control points for Core Animation (steps and linear() are sampled instead).
    public var controlPoints: (Float, Float, Float, Float)? {
        if case .cubic(let a, let b, let c, let d) = self { return (Float(a), Float(b), Float(c), Float(d)) }
        return nil
    }
}

// Inherited custom properties (Runtime/Style/NNVarChain.swift), android-heap-per-box: lookups through a chain deeper than
// its bound, equality without copies (Android's StyleTests.varChains).

/// Returns (checks, failures).
func varChainChecks() -> (Int, [String]) {
    var checked = 0
    var failures: [String] = []
    func check(_ ok: Bool, _ what: @autoclosure () -> String) {
        checked += 1
        if !ok { failures.append("var chains: " + what()) }
    }
    var theme: [String: String] = [:]
    for i in 0..<300 { theme["--t\(i)"] = "\(i)" }
    var m = NNInheritedVars().adding(theme)
    for d in 1...20 { m = m.adding(["--d\(d)": "\(d)", "--t0": "x\(d)"]) }
    check(m["--t299"] == "299" && m["--t0"] == "x20" && m["--d1"] == "1" && m["--d20"] == "20" && m["--none"] == nil, "lookups")
    check(m.dictionary.count == 320, "entries: \(m.dictionary.count)")
    let a = m.adding(["--a": "1"]), b = m.adding(["--a": "1"]), c = m.adding(["--a": "2"])
    check(NNInheritedVars.same(a, b) && a == b && a.shapeHash == b.shapeHash, "equally built chains")
    check(!NNInheritedVars.same(a, c) && a != c, "chains of other values")

    // The local declaration can hide a difference below it. Removing it must reveal that difference again.
    let shared = NNInheritedVars().adding(theme)
    let first = shared.adding(["--edge": "4px", "--tone": "red"])
    let second = shared.adding(["--edge": "8px", "--tone": "red"])
    let masked = ["--edge": "0px"]
    let left = first.adding(masked), right = second.adding(masked)
    check(left == right && first != second, "local declarations mask only their own variable")
    let deeper = right.adding(["--tone": "red"])
    check(left == deeper && deeper == left, "equal effective values at different depths")
    let reader = deeper.adding(["--tone": "blue"])
    check(left != reader && reader != left, "an unmasked change survives a shared override")
    check(NNInheritedVars.changed(left, reader) == ["--tone"], "the complete change set excludes the masked name")
    let reordered = shared.adding(["--tone": "red"]).adding(["--edge": "0px"])
    check(reordered == left && left == reordered, "declaration order across levels")
    let absent = NNInheritedVars()
    check(absent != absent.adding(["--edge": ""]), "a missing property differs from an empty value")
    let wide = shared.adding(theme)
    check(wide == shared && wide != shared.adding(["--t299": "changed"]), "wide scopes compare effective values")
    NNInheritedVars.reads = []
    NNInheritedVars.readsAll = false
    let equal = wide == shared
    let readsAll = NNInheritedVars.readsAll
    NNInheritedVars.reads = nil
    NNInheritedVars.readsAll = false
    check(equal && readsAll, "a full-map comparison still records every dependency")

    // contrarian-review-merge sec (track 6): hostile or broken CSS is bounded, legit values are not (Kotlin twin:
    // StyleTests.varChains). A doubling chain: MAIN expanded 2^n bytes (n 24: 64 MB, 20 s), now invalid at once; a
    // 20 000-deep calc((…)) overflowed the stack (SIGSEGV)
    var laughs: [String: String] = ["--v0": "x x"]
    for k in 1...14 { laughs["--v\(k)"] = "var(--v\(k - 1)) var(--v\(k - 1))" }
    check(NNCSSText.substitute("var(--v14)", lookup: { laughs[$0] }, initial: [:]) == nil, "a 14-level var() doubling chain is invalid (step budget)")
    check(NNCSSText.substituteKnown("var(--v14)", vars: laughs).utf8.count < 65_536, "substituteKnown stops at the step budget too")
    check(NNCSSText.tokenize("calc(" + String(repeating: "(", count: 20_000) + "1px" + String(repeating: ")", count: 20_000) + ")").count == 1,
          "a 20 000-deep calc((…)) tokenizes without overflowing the stack")
    check(NNCSSText.tokenize(String(repeating: "min(", count: 20_000) + "1px" + String(repeating: ")", count: 20_000)).count == 1,
          "20 000 nested functions tokenize without overflowing the stack")
    // legit: a 100 KB data URL in a custom property substitutes (Blink: up to 2 MiB; track 6's 64 KB cap refused it),
    // 32 nested parentheses still parse, 40 references to a theme variable in one value substitute
    let big = "url(data:image/svg+xml;base64," + String(repeating: "A", count: 100_000) + ")"
    check(NNCSSText.substitute("var(--bg)", lookup: { $0 == "--bg" ? big : nil }, initial: [:])?.utf8.count == big.utf8.count, "a 100 KB custom property substitutes")
    if case .function(_, let args)? = NNCSSText.tokenize("calc(" + String(repeating: "(", count: 32) + "1px" + String(repeating: ")", count: 32) + ")").first?.first {
        check(!args.isEmpty, "32 nested parentheses keep their terms")
    } else { check(false, "32 nested parentheses: a calc() token") }
    let refs = Array(repeating: "var(--s)", count: 40).joined(separator: " ")
    check(NNCSSText.substitute(refs, lookup: { $0 == "--s" ? "1px" : nil }, initial: [:]) == Array(repeating: "1px", count: 40).joined(separator: " "), "40 references in one value")
    return (checked, failures)
}

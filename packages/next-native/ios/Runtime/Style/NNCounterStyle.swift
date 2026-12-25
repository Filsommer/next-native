// Counter styles (CSS Counter Styles 3): how a counter value is written, for list markers (`list-style-type`) and
// `counter()`/`counters()` in `content`. The predefined styles of §6 (numeric, alphabetic, additive, cyclic and fixed
// systems in their scripts) and the page's `@counter-style` rules (the converter's table `counterStyles`: system,
// symbols, additive-symbols, negative, prefix, suffix, range, pad, fallback; `extends`) run through one algorithm
// (§1.4 "generate a counter representation"): out of the style's range, or a value its system cannot write, the
// fallback style writes it (decimal last). The names the spec does not let a page redefine (decimal, disc, circle,
// square, disclosure-open/-closed) stay predefined. Kotlin twin: style/NNCounterStyle.kt (lockstep).

import Foundation

struct NNCounterStyle: Sendable {
    enum System: Sendable, Equatable { case cyclic, numeric, alphabetic, symbolic, additive, fixed(Int) }
    var system: System
    var symbols: [String] = []
    var additive: [(weight: Int, symbol: String)] = []
    var negative: (String, String) = ("-", "")
    var prefix = ""
    var suffix = ". "
    /// nil: `auto` (the system's range).
    var range: [(Int, Int)]?
    var pad: (Int, String) = (0, "")
    var fallback = "decimal"

    /// The page's `@counter-style` rules by name (NNStyleTable: every table read adds its own). Main reads them while an
    /// OTA prepare's dry run reads a table on the store's queue (NNDeployments.ready): every read and every insert is
    /// one step under `authorLock` (a get/set pair around an insert would drop a concurrent define's rules).
    nonisolated(unsafe) private static var authorRules: [String: NNCounterStyle] = [:]
    private static let authorLock = NSLock()
    private static func author(_ name: String) -> NNCounterStyle? { authorLock.withLock { authorRules[name] } }

    /// The counter style named `name` (a page's, else a predefined one, else nil).
    static func named(_ name: String) -> NNCounterStyle? {
        if !fixedNames.contains(name), let s = author(name) { return s }
        return predefined[name.lowercased()]
    }

    /// `value` in the style `name` (`counter()`'s text: no prefix or suffix); an unknown style is decimal.
    static func text(_ name: String, _ value: Int) -> String {
        represent(named(name) ?? decimal, value, depth: 0)
    }

    /// A list marker's text: the style's prefix, `value` in it, its suffix (an unknown style is decimal).
    static func marker(_ name: String, _ value: Int) -> String {
        let s = named(name) ?? decimal
        return s.prefix + represent(s, value, depth: 0) + s.suffix
    }

    private static func represent(_ s: NNCounterStyle, _ value: Int, depth: Int) -> String {
        let fall = { represent(depth < 8 ? named(s.fallback) ?? decimal : decimal, value, depth: depth + 1) }
        guard s.inRange(value) else { return fall() }
        let negative = value < 0 && s.usesNegative
        guard var out = s.initial(negative ? -value : value) else { return fall() }
        let count = out.count + (negative ? s.negative.0.count + s.negative.1.count : 0)
        if s.pad.0 > count { out = String(repeating: s.pad.1, count: s.pad.0 - count) + out }
        return negative ? s.negative.0 + out + s.negative.1 : out
    }

    private var usesNegative: Bool {
        switch system {
        case .symbolic, .alphabetic, .numeric, .additive: return true
        default: return false
        }
    }

    private func inRange(_ v: Int) -> Bool {
        if let range { return range.contains { $0.0 <= v && v <= $0.1 } }
        switch system {
        case .alphabetic, .symbolic: return v >= 1
        case .additive: return v >= 0
        default: return true
        }
    }

    /// The system's representation of `v` (§3.1), nil when it has none (then the fallback writes it).
    private func initial(_ v: Int) -> String? {
        let n = symbols.count
        switch system {
        case .cyclic:
            guard n > 0 else { return nil }
            return symbols[((v - 1) % n + n) % n]
        case .fixed(let first):
            guard v >= first, v - first < n else { return nil }
            return symbols[v - first]
        case .symbolic:
            guard n > 0, v >= 1, (v - 1) / n < 60 else { return nil } // a UA limit on the repetitions (Blink's)
            return String(repeating: symbols[(v - 1) % n], count: (v - 1) / n + 1)
        case .alphabetic:
            guard n >= 2, v >= 1 else { return nil }
            var k = v, out: [String] = []
            while k > 0 { k -= 1; out.append(symbols[k % n]); k /= n }
            return out.reversed().joined()
        case .numeric:
            guard n >= 2 else { return nil }
            if v == 0 { return symbols[0] }
            var k = v, out: [String] = []
            while k > 0 { out.append(symbols[k % n]); k /= n }
            return out.reversed().joined()
        case .additive:
            if v == 0 { return additive.first { $0.weight == 0 }?.symbol }
            var k = v, out = ""
            for (w, sym) in additive where w > 0 && w <= k {
                let times = k / w
                guard times <= 60 else { return nil }
                out += String(repeating: sym, count: times)
                k -= w * times
                if k == 0 { return out }
            }
            return nil
        }
    }

    /// Defines the page's `@counter-style` rules (§3, the converter's table `counterStyles`): a rule extending another
    /// of the page's waits until that one is defined, whatever their order; the members of an `extends` cycle, and a
    /// rule extending a name no style has, extend decimal.
    static func define(_ rules: [String: FlightObject]) {
        func base(_ o: FlightObject) -> String? {
            guard case .string(let s)? = o["system"] else { return nil }
            let words = s.split(separator: " ")
            return words.count == 2 && words[0] == "extends" ? String(words[1]) : nil
        }
        // a pending base that the page may define (a fixed name is always the predefined one)
        func waitsOn(_ name: String, _ pending: [String: FlightObject]) -> String? {
            guard let b = base(pending[name]!), b != name, !fixedNames.contains(b), pending[b] != nil else { return nil }
            return b
        }
        var pending = rules
        while !pending.isEmpty {
            var ready = pending.keys.filter { waitsOn($0, pending) == nil }
            var cycle = false
            if ready.isEmpty {
                // every rule waits on another: the members of a cycle extend decimal, those extending them wait on
                ready = pending.keys.filter { name in
                    var n = name
                    for _ in 0..<pending.count { n = waitsOn(n, pending)!; if n == name { return true } }
                    return false
                }
                cycle = true
            }
            for name in ready {
                if let s = NNCounterStyle(json: pending[name]!, named: name, extendsDecimal: cycle) { authorLock.withLock { authorRules[name] = s } }
            }
            for name in ready { pending[name] = nil }
        }
    }

    /// A `@counter-style` rule of the converter's table; `extends` takes the named style's descriptors first.
    init?(json: FlightObject, named name: String, extendsDecimal: Bool = false) {
        let words = (json["system"].flatMap { if case .string(let s) = $0 { return s }; return nil } ?? "symbolic").split(separator: " ").map(String.init)
        if words.first == "extends" {
            guard words.count == 2 else { return nil }
            self = extendsDecimal || words[1] == name ? Self.decimal : Self.named(words[1]) ?? Self.decimal
        } else {
            switch words.first {
            case "cyclic": system = .cyclic
            case "numeric": system = .numeric
            case "alphabetic": system = .alphabetic
            case "additive": system = .additive
            case "fixed": system = .fixed(words.count > 1 ? Int(words[1]) ?? 1 : 1)
            default: system = .symbolic
            }
        }
        let strings = { (v: FlightValue?) -> [String]? in v?.tableArray?.compactMap { if case .string(let s) = $0 { return s }; return nil } }
        if let s = strings(json["symbols"]) { symbols = s }
        if let a = json["additive"]?.tableArray {
            additive = a.compactMap { t in
                guard let p = t.tableArray, p.count == 2, let w = p[0].tableInt, case .string(let s) = p[1] else { return nil }
                return (w, s)
            }
        }
        if let n = strings(json["negative"]), !n.isEmpty { negative = (n[0], n.count > 1 ? n[1] : "") }
        if case .string(let p)? = json["prefix"] { prefix = p }
        if case .string(let p)? = json["suffix"] { suffix = p }
        if let r = json["range"]?.tableArray {
            range = r.compactMap { t in
                guard let p = t.tableArray, p.count == 2 else { return nil }
                return (p[0].tableInt ?? Int.min, p[1].tableInt ?? Int.max)
            }
        }
        if let p = json["pad"]?.tableArray, p.count == 2, let n = p[0].tableInt, case .string(let s) = p[1] { pad = (n, s) }
        if case .string(let f)? = json["fallback"] { fallback = f }
        // a system without the symbols it needs is invalid (§3): the rule does not define the style
        switch system {
        case .additive: if additive.isEmpty { return nil }
        case .alphabetic, .numeric: if symbols.count < 2 { return nil }
        default: if symbols.isEmpty { return nil }
        }
    }

    private init(_ system: System, _ symbols: String, suffix: String = ". ", range: [(Int, Int)]? = nil, pad: Int = 0,
                 fallback: String = "decimal") {
        self.system = system
        self.symbols = symbols.split(separator: " ").map(String.init)
        self.suffix = suffix
        self.range = range
        if pad > 0 { self.pad = (pad, self.symbols[0]) }
        self.fallback = fallback
    }

    private init(additive pairs: String, range: [(Int, Int)], lower: Bool = false) {
        system = .additive
        let parts = pairs.split(separator: " ")
        additive = stride(from: 0, to: parts.count - 1, by: 2).map { (Int(parts[$0])!, lower ? parts[$0 + 1].lowercased() : String(parts[$0 + 1])) }
        self.range = range
    }

    /// The names a page cannot redefine (§3: decimal, disc, square, circle, disclosure-open and -closed).
    private static let fixedNames: Set<String> = ["decimal", "disc", "square", "circle", "disclosure-open", "disclosure-closed"]
    private static let decimal = NNCounterStyle(.numeric, "0 1 2 3 4 5 6 7 8 9")
    private static let digits = { (s: String) in s.map(String.init).joined(separator: " ") }
    private static let armenian = "9000 Ք 8000 Փ 7000 Ւ 6000 Ց 5000 Ր 4000 Տ 3000 Վ 2000 Ս 1000 Ռ 900 Ջ 800 Պ 700 Չ 600 Ո 500 Շ 400 Ն 300 Յ 200 Մ 100 Ճ 90 Ղ 80 Ձ 70 Հ 60 Կ 50 Ծ 40 Խ 30 Լ 20 Ի 10 Ժ 9 Թ 8 Ը 7 Է 6 Զ 5 Ե 4 Դ 3 Գ 2 Բ 1 Ա"
    private static let roman = "1000 M 900 CM 500 D 400 CD 100 C 90 XC 50 L 40 XL 10 X 9 IX 5 V 4 IV 1 I"

    /// CSS Counter Styles 3 §6 (the simple predefined styles; the complex CJK and Ethiopic ones are decimal here).
    static let predefined: [String: NNCounterStyle] = {
        var m: [String: NNCounterStyle] = [:]
        m["decimal"] = decimal
        m["decimal-leading-zero"] = NNCounterStyle(.numeric, digits("0123456789"), pad: 2)
        for (name, d) in [("arabic-indic", "٠١٢٣٤٥٦٧٨٩"), ("bengali", "০১২৩৪৫৬৭৮৯"), ("cambodian", "០១២៣៤៥៦៧៨៩"), ("khmer", "០១២៣៤៥៦៧៨៩"),
                          ("devanagari", "०१२३४५६७८९"), ("gujarati", "૦૧૨૩૪૫૬૭૮૯"), ("gurmukhi", "੦੧੨੩੪੫੬੭੮੯"), ("kannada", "೦೧೨೩೪೫೬೭೮೯"),
                          ("lao", "໐໑໒໓໔໕໖໗໘໙"), ("malayalam", "൦൧൨൩൪൫൬൭൮൯"), ("mongolian", "᠐᠑᠒᠓᠔᠕᠖᠗᠘᠙"), ("myanmar", "၀၁၂၃၄၅၆၇၈၉"),
                          ("oriya", "୦୧୨୩୪୫୬୭୮୯"), ("persian", "۰۱۲۳۴۵۶۷۸۹"), ("tamil", "௦௧௨௩௪௫௬௭௮௯"), ("telugu", "౦౧౨౩౪౫౬౭౮౯"),
                          ("thai", "๐๑๒๓๔๕๖๗๘๙"), ("tibetan", "༠༡༢༣༤༥༦༧༨༩")] {
            m[name] = NNCounterStyle(.numeric, digits(d))
        }
        m["cjk-decimal"] = NNCounterStyle(.numeric, digits("〇一二三四五六七八九"), suffix: "、")
        m["lower-roman"] = NNCounterStyle(additive: roman, range: [(1, 3999)], lower: true)
        m["upper-roman"] = NNCounterStyle(additive: roman, range: [(1, 3999)])
        m["armenian"] = NNCounterStyle(additive: armenian, range: [(1, 9999)])
        m["upper-armenian"] = m["armenian"]
        m["lower-armenian"] = NNCounterStyle(additive: armenian, range: [(1, 9999)], lower: true)
        m["georgian"] = NNCounterStyle(additive: "10000 ჵ 9000 ჰ 8000 ჯ 7000 ჴ 6000 ხ 5000 ჭ 4000 წ 3000 ძ 2000 ც 1000 ჩ 900 შ 800 ყ 700 ღ 600 ქ 500 ფ 400 ჳ 300 ტ 200 ს 100 რ 90 ჟ 80 პ 70 ო 60 ჲ 50 ნ 40 მ 30 ლ 20 კ 10 ი 9 თ 8 ჱ 7 ზ 6 ვ 5 ე 4 დ 3 გ 2 ბ 1 ა",
                                       range: [(1, 19999)])
        m["hebrew"] = NNCounterStyle(additive: "10000 י׳ 9000 ט׳ 8000 ח׳ 7000 ז׳ 6000 ו׳ 5000 ה׳ 4000 ד׳ 3000 ג׳ 2000 ב׳ 1000 א׳ 400 ת 300 ש 200 ר 100 ק 90 צ 80 פ 70 ע 60 ס 50 נ 40 מ 30 ל 20 כ 19 יט 18 יח 17 יז 16 טז 15 טו 10 י 9 ט 8 ח 7 ז 6 ו 5 ה 4 ד 3 ג 2 ב 1 א",
                                     range: [(1, 10999)])
        let latin = "a b c d e f g h i j k l m n o p q r s t u v w x y z"
        m["lower-alpha"] = NNCounterStyle(.alphabetic, latin)
        m["lower-latin"] = m["lower-alpha"]
        m["upper-alpha"] = NNCounterStyle(.alphabetic, latin.uppercased())
        m["upper-latin"] = m["upper-alpha"]
        m["lower-greek"] = NNCounterStyle(.alphabetic, digits("αβγδεζηθικλμνξοπρστυφχψω"))
        m["hiragana"] = NNCounterStyle(.alphabetic, digits("あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわゐゑをん"), suffix: "、")
        m["hiragana-iroha"] = NNCounterStyle(.alphabetic, digits("いろはにほへとちりぬるをわかよたれそつねならむうゐのおくやまけふこえてあさきゆめみしゑひもせす"), suffix: "、")
        m["katakana"] = NNCounterStyle(.alphabetic, digits("アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヰヱヲン"), suffix: "、")
        m["katakana-iroha"] = NNCounterStyle(.alphabetic, digits("イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス"), suffix: "、")
        m["cjk-earthly-branch"] = NNCounterStyle(.fixed(1), digits("子丑寅卯辰巳午未申酉戌亥"), suffix: "、", fallback: "cjk-decimal")
        m["cjk-heavenly-stem"] = NNCounterStyle(.fixed(1), digits("甲乙丙丁戊己庚辛壬癸"), suffix: "、", fallback: "cjk-decimal")
        m["disc"] = NNCounterStyle(.cyclic, "•", suffix: " ")
        m["circle"] = NNCounterStyle(.cyclic, "◦", suffix: " ")
        m["square"] = NNCounterStyle(.cyclic, "▪", suffix: " ")
        m["disclosure-open"] = NNCounterStyle(.cyclic, "▾", suffix: " ")
        m["disclosure-closed"] = NNCounterStyle(.cyclic, "▸", suffix: " ")
        return m
    }()
}

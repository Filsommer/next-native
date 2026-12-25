// Generated content (CSS Pseudo-Elements 4, CSS Generated Content 3): an element's `::before` and `::after` boxes.
// Their styles come from the element's entries with the `before` / `after` atom only (NNStyleResolver `pseudo`), with the
// element's style as the parent; a box exists while `content` is not none/normal. They are elements of their own
// (tag "::before"/"::after", parent = the originating element, never in its `children`), laid out as its first and
// last child like Blink: inline text in its line (Tailwind's `after:content-['*']`), or a box of their own (an
// `absolute inset-0` overlay, a dot, an underline). They restyle with their element, so hover, focus, data-* states and
// class changes reach them, and transitions run on their own views. Only rule sets with such an entry setting
// `content` (NNRuleSet.generates) pay for any of this.

import Foundation
import QuartzCore

enum NNGeneratedContent {
    /// Whether a ::before/::after with this computed style has a box: `content` is not none/normal (CSS: `normal`
    /// computes to `none` on these) and it is displayed.
    static func generates(_ s: NNComputedStyle) -> Bool {
        if case .keyword(let k) = s[.content], k == "none" || k == "normal" { return false }
        return s.display != "none"
    }

    /// The text of `content` for the element `el`: strings, `attr(name)` (its fallback, else empty, when absent), the open/close marks of
    /// `quotes` at the quote depth (`depth` before it: NNDocument.updateQuotes), counters from the pseudo-element's
    /// counters set (NNCounters; without one, 1).
    static func text(_ content: NNStyleValue, element el: NNElement, style s: NNComputedStyle, counters: [NNCounter]? = nil, depth: Int = 0) -> String {
        var d = depth
        switch content {
        case .keyword(let k): return NNListMarker.unquote(k) ?? part(.keyword(k), el, s, counters, &d)
        case .list(let parts): return parts.map { part($0, el, s, counters, &d) }.joined()
        default: return ""
        }
    }

    /// The quote depth after `content` (CSS Generated Content 3 §2.2: open-quote and no-open-quote increment it after
    /// their mark, close-quote and no-close-quote decrement it before theirs; never below 0).
    static func quoteDepth(after content: NNStyleValue, from depth: Int) -> Int {
        var d = depth
        for case .keyword(let k) in content.list ?? [content] {
            if k == "open-quote" || k == "no-open-quote" { d += 1 } else if k == "close-quote" || k == "no-close-quote" { d = max(0, d - 1) }
        }
        return d
    }

    /// Whether `content` has quote parts (the document then counts the quote depth: NNDocument.updateQuotes).
    static func readsQuotes(_ content: NNStyleValue) -> Bool {
        (content.list ?? [content]).contains { $0.keyword?.hasSuffix("-quote") == true }
    }

    /// A piece of `content`: text, or an image (`url()`, CSS Generated Content 3 §2: an anonymous inline replaced
    /// element at its natural size, as Blink lays out a pseudo-element's content image).
    enum Segment: Equatable { case text(String), image(String) }

    /// The `url()` of a content part (`["url", address]`), else nil.
    static func url(_ p: NNStyleValue) -> String? {
        guard case .list(let f) = p, f.count == 2, f[0].keyword == "url" else { return nil }
        return f[1].keyword
    }

    /// Whether `content` has an image part: its pseudo-element then gets image children (`segments`).
    static func hasImages(_ content: NNStyleValue) -> Bool { content.list?.contains { url($0) != nil } == true }

    /// `content` as text runs and images, in order (`text` joins the runs between two images).
    static func segments(_ content: NNStyleValue, element el: NNElement, style s: NNComputedStyle, counters: [NNCounter]? = nil, depth: Int = 0) -> [Segment] {
        var out: [Segment] = [], d = depth
        for p in content.list ?? [content] {
            if let u = url(p) { out.append(.image(u)); continue }
            let t = part(p, el, s, counters, &d)
            guard !t.isEmpty else { continue }
            if case .text(let before)? = out.last { out[out.count - 1] = .text(before + t) } else { out.append(.text(t)) }
        }
        return out
    }

    private static func part(_ p: NNStyleValue, _ el: NNElement, _ s: NNComputedStyle, _ counters: [NNCounter]?, _ depth: inout Int) -> String {
        if url(p) != nil { return "" } // an image (`segments`)
        switch p {
        case .keyword(let k):
            if let text = NNListMarker.unquote(k) { return text }
            switch k {
            case "open-quote": defer { depth += 1 }; return NNInlineContent.quotes(s, depth: depth)?.open ?? ""
            case "no-open-quote": depth += 1; return ""
            case "close-quote", "no-close-quote":
                guard depth > 0 else { return "" } // a close-quote at depth 0 is not drawn (§2.2)
                depth -= 1
                return k == "close-quote" ? NNInlineContent.quotes(s, depth: depth)?.close ?? "" : ""
            default: return ""
            }
        case .list(let f):
            guard let name = f.first?.keyword, f.count >= 2, let arg = f[1].keyword else { return "" }
            switch name {
            case "attr": // `attr(name, "fallback")`: the fallback when the attribute is absent (CSS Values 5 §7.7)
                return el.declarationAttribute(arg, forContent: true) ?? (f.count > 2 ? f[2].keyword.flatMap(NNListMarker.unquote) ?? "" : "")
            case "counter", "counters":
                let style = f.last?.keyword ?? "decimal"
                guard let counters else { return NNListMarker.counter(style, 1) }
                let values = counters.filter { $0.name == arg }.map(\.value)
                let format = { (n: Int) in style == "none" ? "" : NNListMarker.counter(style, n) }
                if name == "counter" { return format(values.last ?? 0) }
                let separator = f.count >= 3 ? f[2].keyword.flatMap(NNListMarker.unquote) ?? "" : ""
                return values.map(format).joined(separator: separator)
            default: return ""
            }
        default: return ""
        }
    }
}

extension NNDocument {
    /// The element's ::before and ::after after its style was computed: created, restyled or removed. A change syncs the
    /// element's box again (its items or its line of text). `containers`: the query containers its children see.
    func resolvePseudos(_ el: NNElement, rules: NNRuleSet, style s: NNComputedStyle, layoutParentDisplay: String?, containers: NNContainers) {
        var changed = false
        // replaced elements and form controls have no generated content (as in Chrome); virtual lists and tables lay out
        // their children themselves
        let can = s.display != "none" && el.tag != "img" && media(for: el) == nil && hostedView(for: el) == nil && el.virtual == nil && !s.display.contains("table")
        for pseudo in [NNElementState.before, .after] {
            var style: NNComputedStyle?
            if can, rules.generates.contains(pseudo) {
                let display = s.display == "contents" ? layoutParentDisplay : s.display
                var c = NNStyleResolver.compute(rules, table: styles, env: env, state: el.styleState, node: el, parent: s,
                                                layoutParentDisplay: display, containers: containers, pseudo: pseudo)
                if let r = NNAutoRatio.ratio(c[.aspectRatio]) { NNAutoRatio.resolve(&c, ratio: r, natural: false) { nil } } // DOM/NNAutoRatio
                if NNGeneratedContent.generates(c) { style = c }
            }
            if let style, !usesQuotes, NNGeneratedContent.readsQuotes(style[.content]) { usesQuotes = true }
            let current = pseudo == .before ? el.pseudoBefore : el.pseudoAfter
            guard let style else {
                if let current {
                    current.box = nil
                    if pseudo == .before { el.pseudoBefore = nil } else { el.pseudoAfter = nil }
                    changed = true
                }
                continue
            }
            let p = current ?? NNElement(id: allocateNativeId(), tag: pseudo == .before ? "::before" : "::after", props: [:], text: nil)
            if current == nil {
                p.parent = el
                if pseudo == .before { el.pseudoBefore = p } else { el.pseudoAfter = p }
                changed = true
            }
            // counters: from the document's counter pass (NNCounters), after every element is styled
            let counted = usesCounters && NNCounters.reads(style[.content])
            if NNGeneratedContent.hasImages(style[.content]) { // text runs and images
                if !counted || p.children.isEmpty {
                    changed = setGeneratedChildren(p, NNGeneratedContent.segments(style[.content], element: el, style: style, depth: p.quoteDepth ?? 0), style: style) || changed
                }
            } else {
                let text = counted && !p.children.contains(where: { $0.tag == "img" }) ? p.children.first?.text ?? ""
                    : NNGeneratedContent.text(style[.content], element: el, style: style, depth: p.quoteDepth ?? 0)
                changed = setGeneratedChildren(p, text.isEmpty ? [] : [.text(text)], style: style) || changed
            }
            // layout and paint properties' animations and transitions, as an element's (resolveStyles): the box is laid
            // out with the animated values each frame (NNLayoutAnimations), from the style it was laid out with
            var painted = style
            if !layoutAnimations.isEmpty { painted = layoutAnimations.paintStyle(p, style, parent: s, env: env) }
            if p.style != painted || (!layoutAnimations.isEmpty && layoutAnimations.paintTargetChanged(p, style)) {
                layoutAnimations.restyle(p, old: p.box?.placement != nil ? p.style : nil, new: style, table: styles, now: NNLayoutAnimations.now())
                painted = layoutAnimations.isEmpty ? style : layoutAnimations.paintStyle(p, style, parent: s, env: env)
                p.style = painted
                for img in p.children where img.tag == "img" { styleGeneratedImage(img, parent: painted) }
                // a ::before/::after list item has a marker: its own style, inherited (author selectors do not reach
                // ::before::marker, as in Chrome) with the UA's `::marker` rule (tabular digits, an isolate, pre;
                // marker-font-variant-numeric-default), numbered by the list-item counter (countPseudo)
                p.markerStyle = style.listItem ? NNStyleResolver.compute(Self.uaMarkerRules, table: styles,
                                                                         env: env, node: p, parent: style, pseudo: .marker) : nil
                if style.listItem { usesCounters = true }
                restyled.insert(ObjectIdentifier(p))
                p.box?.placement = nil
                p.box?.textDirty = true
                p.box?.needsSync = true
                changed = true
            }
        }
        // ::first-letter: the first letter of the block's first formatted line (NNInlineContent.firstLetter), also in its
        // first in-flow block descendants (firstLetterStyle(for:))
        var first: NNComputedStyle?
        if rules.generates.contains(.firstLetter), Self.isBlockContainer(s), Self.styles(rules, .firstLetter, el, env: env, containers: containers) {
            first = NNStyleResolver.compute(rules, table: styles, env: env, state: el.styleState, node: el, parent: s, containers: containers,
                                            pseudo: .firstLetter)
            let (table, env, state) = (styles, env, el.styleState)
            el.firstLetterRestyle = { [weak el] parent in
                NNStyleResolver.compute(rules, table: table, env: env, state: state, node: el, parent: parent, containers: containers, pseudo: .firstLetter)
            }
        } else { el.firstLetterRestyle = nil }
        // ::first-line: the block's first formatted line (NNInlineContent.firstLine), found the same way
        var line: NNComputedStyle?
        if rules.generates.contains(.firstLine), Self.isBlockContainer(s), Self.styles(rules, .firstLine, el, env: env, containers: containers) {
            line = NNStyleResolver.compute(rules, table: styles, env: env, state: el.styleState, node: el, parent: s, containers: containers,
                                           pseudo: .firstLine)
        }
        if first != el.firstLetterStyle || line != el.firstLineStyle {
            el.firstLetterStyle = first
            el.firstLineStyle = line
            var e: NNElement? = el
            while let cur = e { // the boxes whose text may hold the first letter
                cur.box?.textDirty = true
                markNeedsSync(cur)
                e = cur.styleChildElements.first
            }
            changed = true
        }
        if changed {
            el.box?.textDirty = true
            textOwner(of: el)?.textDirty = true
            markNeedsSync(el)
        }
    }

    /// A pseudo-element's children for `segments`: text nodes and anonymous `<img>` elements (their `src` the content's
    /// `url()`, inheriting the pseudo-element's style); true when they changed.
    @discardableResult
    func setGeneratedChildren(_ p: NNElement, _ segments: [NNGeneratedContent.Segment], style: NNComputedStyle) -> Bool {
        let current: [NNGeneratedContent.Segment] = p.children.map { $0.tag == "img" ? .image($0.props["src"]?.string ?? "") : .text($0.text ?? "") }
        guard current != segments else { return false }
        p.children = segments.map { seg in
            let node: NNElement
            switch seg {
            case .text(let t): node = NNElement(id: allocateNativeId(), tag: NNElement.textTag, props: [:], text: t)
            case .image(let u):
                node = NNElement(id: allocateNativeId(), tag: "img", props: ["src": .string(u)], text: nil)
                styleGeneratedImage(node, parent: style)
            }
            node.parent = p
            return node
        }
        p.box?.textDirty = true
        return true
    }

    /// The UA's `::marker` rule (ua.ts: `::marker { unicode-bidi: isolate; font-variant-numeric: tabular-nums; white-space:
    /// pre; text-transform: none }`) for a pseudo-element's marker: the converter files the sheet's copy under `li`, which
    /// author `li::marker` rules share, so it is parsed here once as the table parses it.
    static let uaMarkerRules: NNRuleSet = {
        let json = #"{"v": 1, "rem": 16, "inherited": [], "tags": {"*": [[0, "marker", {"unicodeBidi": "isolate", "fontVariantNumeric": "tabular-nums", "whiteSpace": "pre", "textTransform": "none"}]]}, "classes": {}}"#
        guard let table = try? NNStyleTable(json: Data(json.utf8)) else { return NNRuleSet(entries: [], dependency: [], unknownClasses: []) }
        return table.rules(tag: "", className: "")
    }()

    /// The style of a content image: initial values, the pseudo-element's inherited ones (it has no rules of its own),
    /// an atomic inline as the UA's `img`.
    func styleGeneratedImage(_ img: NNElement, parent: NNComputedStyle) {
        var s = NNStyleResolver.compute(NNRuleSet(entries: [], dependency: [], unknownClasses: []), table: styles, env: env, node: img, parent: parent)
        s[.display] = .keyword("inline-block")
        sizeContentImage(&s, img) { [weak self, weak img] in
            guard let self, let img, let p = img.parent, let ps = p.style else { return }
            self.styleGeneratedImage(img, parent: ps)
            if let el = p.parent { self.textOwner(of: el)?.textDirty = true; self.markNeedsSync(el) }
            // the pseudo-element's own line holds the image: laid out again with its size (px now, so NNDocument's
            // onNaturalSize skips it; a definite-width ::before kept the 0 x 0 of before it arrived: marker-content-012)
            self.textOwner(of: p)?.textDirty = true
            self.markNeedsSync(img)
            self.setNeedsFlush()
        }
        guard img.style != s else { return }
        img.style = s
        restyled.insert(ObjectIdentifier(img))
        img.box?.needsSync = true
    }

    /// Whether an entry for `pseudo` applies to `el` (its condition and selector match): only then has the element a
    /// ::first-line / ::first-letter of its own, which stops the search up its ancestors (`firstFormattedLine`). A rule
    /// set has such entries whose selector rejects the element (`#block:first-line` in a class every element has).
    static func styles(_ rules: NNRuleSet, _ pseudo: NNElementState, _ el: NNElement, env: NNStyleEnv, containers: NNContainers) -> Bool {
        let state = el.styleState.union(pseudo)
        return rules.entries.contains { e in
            e.condition.pseudo == pseudo && e.condition.matches(env, state, containers) && (e.selector?.matches(el) ?? true)
        }
    }

    /// A content (or marker) image's size on its style: its natural size once read (the default object size, 300 × 150,
    /// for what it lacks: CSS Images 3 §5), so its line has its width from the start; until then it is read (as
    /// background images are) and `arrived` lays its line out again.
    func sizeContentImage(_ s: inout NNComputedStyle, _ img: NNElement, arrived: @escaping () -> Void) {
        guard let src = img.props["src"]?.string, let source = src.hasPrefix("data:") ? src : resolveAsset(src)?.absoluteString else { return }
        guard let picture = NNBackgroundImage.cached(source) else { NNBackgroundImage.load(source, then: arrived); return }
        let size = picture.natural.concrete(area: CGSize(width: 300, height: 150))
        s[.width] = .number(Double(size.width))
        s[.height] = .number(Double(size.height))
    }

    /// ::first-letter applies to block containers (CSS Pseudo 4 §2.3).
    static func isBlockContainer(_ s: NNComputedStyle) -> Bool {
        ["block", "inline-block", "list-item", "flow-root", "table-cell", "table-caption"].contains(s.display) || s.listItem
    }

    /// The ::first-letter style for the inline content of `el`'s first line: its own, or that of the block it is the first
    /// in-flow child of (with nothing inline before it), and so on up (the first formatted line of a block is in its first
    /// in-flow block child).
    func firstLetterStyle(for el: NNElement) -> NNComputedStyle? { firstFormattedLine(of: el, \.firstLetterStyle) }

    /// The ::first-letter for `el`'s first line on its inline content: its style and how to resolve it against the
    /// element whose text holds the letter.
    func setFirstLetter(_ content: inout NNInlineContent, for el: NNElement) {
        content.firstLetter = firstLetterStyle(for: el).flatMap { Self.floats($0) ? nil : $0 } // a floated one is a box (placeFloatedLetter)
        content.firstLetterRestyle = content.firstLetter == nil ? nil : firstFormattedLineOwner(of: el, \.firstLetterStyle)?.firstLetterRestyle
    }

    /// A text near a floated ::first-letter changed: the block that styles it places the letter again (its parent's sync
    /// makes its box: `ensureBox`).
    func floatedLetterTextChanged(_ text: NNElement) {
        var e = text.parent
        while let cur = e, cur.floatedLetterHost == nil { e = cur.parent }
        if let owner = e { markNeedsSync(owner.parent ?? owner); owner.box?.needsSync = true }
    }

    static func floats(_ s: NNComputedStyle) -> Bool { (s[.float].keyword ?? "none") != "none" }

    /// A floated ::first-letter (a drop cap: CSS Pseudo 4 §2.3, a float takes the letter out of its line, as Blink's
    /// first-letter box): an anonymous float `::first-letter` holding the letter, placed before the text node that holds
    /// the first letter of `el`'s first formatted line, which shows the rest of its text (`letterSkip`). Its style is the
    /// ::first-letter's against the letter's parent (`firstLetterRestyle`). Called before `el`'s box is made: its kind
    /// depends on the float.
    func placeFloatedLetter(_ el: NNElement) {
        let style = el.firstLetterStyle.flatMap { Self.floats($0) ? $0 : nil }
        let found = style == nil ? nil : firstLetterText(in: el)
        if let host = el.floatedLetterHost, let (_, before) = host.floatedLetter, found == nil || found?.text !== before || found?.text.parent !== host {
            before.letterSkip = 0
            host.floatedLetter = nil
            el.floatedLetterHost = nil
            contentChanged(host)
        }
        guard let style, let (text, range) = found, let host = text.parent, let hostStyle = host.style else { return }
        let letter = (text.text! as NSString).substring(with: range)
        let f = host.floatedLetter?.box ?? NNElement(id: allocateNativeId(), tag: "::first-letter", props: [:], text: nil)
        f.parent = host
        if f.children.first?.text != letter {
            let t = NNElement(id: allocateNativeId(), tag: NNElement.textTag, props: [:], text: letter)
            t.parent = f
            f.children = [t]
            f.box?.textDirty = true
        }
        var fs = el.firstLetterRestyle?(hostStyle) ?? style
        if fs.display.hasPrefix("inline") || fs.display == "contents" { fs[.display] = .keyword("block") } // a float is block-level
        if f.style != fs { f.style = fs; restyled.insert(ObjectIdentifier(f)); f.box?.needsSync = true; f.box?.textDirty = true }
        let skip = NSMaxRange(range)
        if host.floatedLetter == nil || text.letterSkip != skip {
            text.letterSkip = skip
            host.floatedLetter = (f, text)
            el.floatedLetterHost = host
            contentChanged(host)
        }
    }

    /// The text node holding the first letter of `el`'s first formatted line and the letter's range in it: through inline
    /// elements and in-flow block children (not past an atomic inline or a text that does not start with a letter).
    private func firstLetterText(in el: NNElement) -> (text: NNElement, range: NSRange)? {
        enum Walk { case found(NNElement, NSRange), stop, next }
        func walk(_ e: NNElement) -> Walk {
            for c in e.flowChildren where c.tag != "::first-letter" {
                if c.isText {
                    let t = (c.text ?? "") as NSString
                    var i = 0
                    while i < t.length, [0x20, 0x09, 0x0A, 0x0D, 0x0C].contains(t.character(at: i)) { i += 1 }
                    guard i < t.length else { continue }
                    return NNInlineContent.firstLetterRange(t, from: i).map { .found(c, $0) } ?? .stop
                }
                guard let cs = c.style, cs.display != "none" else { continue }
                if Self.floats(cs) || cs[.position].keyword == "absolute" || cs[.position].keyword == "fixed" { continue }
                if c.firstLetterStyle != nil { return .stop } // a block with its own ::first-letter
                guard cs.display == "inline" || cs.display == "contents" || ["block", "list-item"].contains(cs.display) else { return .stop }
                if c.markerStyle != nil, cs[.listStylePosition].keyword == "inside" { return .stop } // an inside marker comes first
                switch walk(c) {
                case .next: if cs.display == "block" || cs.display == "list-item" { return .stop } // an empty block line
                case let r: return r
                }
            }
            return .next
        }
        if case let .found(t, r) = walk(el) { return (t, r) }
        return nil
    }

    /// The ::first-line style for the inline content of `el`'s first line, found as `firstLetterStyle(for:)` finds its.
    func firstLineStyle(for el: NNElement) -> NNComputedStyle? { firstFormattedLine(of: el, \.firstLineStyle) }

    private func firstFormattedLine(of el: NNElement, _ style: KeyPath<NNElement, NNComputedStyle?>) -> NNComputedStyle? {
        firstFormattedLineOwner(of: el, style)?[keyPath: style]
    }

    /// The element whose ::first-letter / ::first-line styles `el`'s first line (itself or a block ancestor it starts).
    private func firstFormattedLineOwner(of el: NNElement, _ style: KeyPath<NNElement, NNComputedStyle?>) -> NNElement? {
        var e = el
        while true {
            if e[keyPath: style] != nil { return e }
            // only an in-flow block-level box continues its parent's first line (an inline-block, a float or an
            // absolutely positioned box has a formatting context of its own)
            guard let es = e.style, !es.display.hasPrefix("inline"), es[.float].keyword ?? "none" == "none",
                  es[.position].keyword != "absolute", es[.position].keyword != "fixed" else { return nil }
            guard let p = e.styleParentElement, let ps = p.style, Self.isBlockContainer(ps), p.pseudoBefore == nil else { return nil }
            for c in p.children {
                if c === e { break }
                if c.isText { if (c.text ?? "").contains(where: { !$0.isWhitespace }) { return nil }; continue }
                guard let cs = c.style, cs.display != "none" else { continue }
                // out-of-flow and floating boxes are not on the first formatted line (css-pseudo first-line-with-out-of-flow)
                if cs[.position].keyword == "absolute" || cs[.position].keyword == "fixed" || cs[.float].keyword ?? "none" != "none" { continue }
                return nil
            }
            guard p.children.contains(where: { $0 === e }) else { return nil }
            e = p
        }
    }
}

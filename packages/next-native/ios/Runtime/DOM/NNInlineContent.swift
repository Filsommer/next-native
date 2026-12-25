// Builds the attributed string of an inline formatting context: a run of text nodes and inline elements
// (span, a, code, strong, em…) flattened into ONE NSAttributedString (ios.md §2.3, styles.md §6 "Text runs").

import UIKit

/// An inline element split around the blocks it wraps (NNDocument.splitPieces), decided in a flush (`generation`):
/// `pieces` its place among its parent's children (nil: not split), `parts` the children of each inline part and
/// `nested` the split inlines in each part with their part there.
final class NNSplitInline {
    let generation: Int
    let pieces: [NNElement]?
    let parts: [[NNElement]]
    let nested: [[(NNElement, Int)]]
    init(generation: Int, pieces: [NNElement]?, parts: [[NNElement]], nested: [[(NNElement, Int)]]) {
        (self.generation, self.pieces, self.parts, self.nested) = (generation, pieces, parts, nested)
    }
}

struct NNInlineContent {
    /// One inline part of a split inline (NNSplitInline) in this text: its children here, and whether it is the
    /// element's first part (its start padding, border and margin) and its last (its end's).
    struct Part { var kids: [NNElement]; var first: Bool; var last: Bool }
    /// The split inlines' parts in this text (NNDocument.noteParts).
    var parts: [ObjectIdentifier: Part] = [:]
    // Record the actual flattened range, even if the same digits occur elsewhere.
    var editedLeaf: NNElement?
    var editOffset = -1
    private let fonts: NNFonts
    private var paragraph: NSParagraphStyle
    /// The first line's indent (text-indent where it applies) and whether lines wrap: a negative margin at the text's
    /// start adds to it (`hang`).
    private var indent: CGFloat = 0, wraps = true
    /// The indent of the other lines: text-indent's with `hanging` (CSS Text 3 §8.1), else 0.
    private var restIndent: CGFloat = 0
    private let preserveWhitespace: Bool
    /// text-overflow: ellipsis on lines that do not wrap, in a block whose overflow is not visible (Lines.ellipsis).
    private let ellipsizes: Bool
    /// The block's last space is removed (normal, nowrap, pre-line: collapsible spaces; finish).
    private let collapsesEnd: Bool
    /// The block's font and line height: the CSS strut every line box starts from.
    private let strut: NNTextLayout.Strut
    private var lines: NNTextLayout.Lines
    /// The block's own text decorations, which its inline content inherits.
    private let blockDecorations: Decorations
    private let out = NSMutableAttributedString()
    private var chips: [NNTextLayout.Chip] = []
    /// Whether the last emitted character is a collapsible space (or nothing was emitted yet: line start).
    private var atSpace = true
    /// `finish` removed a final forced break (NNTextLayout.endBreak)
    private var endBreak = false
    /// or kept it as a zero-width space (NNTextLayout.endKept)
    private var endKept = false
    /// That break's `clear` sides (NNTextLayout.endClear)
    private var endClear = 0
    /// A `<br>` of it clears floats (NNTextLayout.clears)
    private var clears = false
    /// Where a no-wrap text's last (collapsible) space is, a no-break space (appendText).
    private var noWrapSpaces: [Int] = []
    /// The outermost no-wrap inline element around (or at) an inline element, by their ids: `.nnNoWrap`'s value (0: the block).
    private var noWrapRoots: [Int: Int] = [:]
    /// Some text's own white-space wraps in a block whose does not (`wrapInside`).
    private var wrapsInside = false
    /// Nesting depth of `<q>` elements (which pair of `quotes` the next one uses).
    private var quoteDepth = 0
    /// The content language (HTML `lang`, the nearest element's): CoreText takes fallback fonts for it (a Japanese face
    /// for CJK text in `lang=ja`, as Chrome; CSS Fonts 4 §5.4 language-sensitive fallback). The Kotlin twin sets the
    /// run paint's text locale.
    private var lang: String?
    static let languageKey = NSAttributedString.Key(kCTLanguageAttributeName as String)
    /// The language of an element: its own `lang` or its nearest ancestor's (an empty value: unknown).
    static func language(of element: NNElement?) -> String? {
        var e = element
        while let cur = e { if let l = cur.styleAttribute("lang") { return l.isEmpty ? nil : l }; e = cur.parent }
        return nil
    }
    /// Which elements are atomic inlines (NNDocument.isAtomicInline): placeholders on the lines, laid out as boxes.
    private let isAtomic: (NNElement) -> Bool
    /// The atomic inlines met, in order (the text box's items) and their placeholders; the opacity of the inline elements
    /// around each (CSS: an inline box's opacity applies to all its content, NNBoxView.inlineAlpha).
    private(set) var atomicElements: [NNElement] = []
    private(set) var atomicAlphas: [CGFloat] = []
    /// Floats met in the text (NNDocument.isRunFloat) and where (the length of the text before each): they are not part of
    /// the text; the container places them on their lines (DOM/NNFloats).
    private(set) var floatElements: [(element: NNElement, offset: Int)] = []
    /// The opacity of the inline elements around each float (CSS Color 4 §15.1: an inline box's opacity reaches its
    /// floats too: WPT css-color/inline-opacity-float-child).
    private(set) var floatAlphas: [CGFloat] = []
    var isFloat: (NNElement) -> Bool = { _ in false }
    /// Absolute boxes met in the text (NNDocument.isRunAbsolute) and where: out of the text and its lines, the container's
    /// items, at their static positions on those lines (NNBox.staticPoint).
    private(set) var absoluteElements: [(element: NNElement, offset: Int)] = []
    var isAbsolute: (NNElement) -> Bool = { _ in false }
    /// The positioned inline elements that hold absolute boxes met in the text: their containing blocks
    /// (NNTextLayout.containingBlock).
    private var inlineBoxes: [NNTextLayout.InlineBox] = []
    /// The inline boxes painted as layers of their own (NNInlineEffects), outermost only.
    private var effects: [NNTextLayout.Effect] = []
    private var atomics: [NNTextLayout.Atomic] = []
    /// The ::first-letter style of the block's first line (NNDocument.firstLetterStyle), applied by `finish`.
    var firstLetter: NNComputedStyle?
    /// The ::first-letter style resolved against the style of the letter's run when that is not the block's (Blink makes
    /// the element whose text holds the letter its parent: `<li><span>C</span>` takes the span's font size).
    var firstLetterRestyle: ((NNComputedStyle) -> NNComputedStyle)?
    /// The ::first-line style of the block's first line (NNDocument.firstLineStyle): `finish` gives the layout the text
    /// as the first line styles it (NNTextLayout.FirstLine).
    var firstLine: NNComputedStyle?
    private let block: NNComputedStyle
    /// The text runs as appended (range, style, decorations, element), for the first line's restyle.
    private var styled: [(range: NSRange, style: NNComputedStyle, decorations: Decorations, element: Int?)] = []
    /// Where each text (a text node, generated content, a `<q>`'s mark) ends in `out`: the first letter stays in one.
    private var textEnds: [Int] = []
    /// Where the content starts after an inside list marker (which is not part of the first letter).
    private var textStart = 0

    /// `block` is the style of the box that establishes the context: alignment, line height, white-space, line
    /// breaking (word-break, overflow-wrap, hyphens, text-wrap). `firstLine`: the context starts the block's first
    /// formatted line (text-indent applies).
    init(block: NNComputedStyle, fonts: NNFonts, firstLine: Bool = true, atomic: @escaping (NNElement) -> Bool = { _ in false },
         of element: NNElement? = nil) {
        self.fonts = fonts
        self.block = block
        lang = Self.language(of: element)
        isAtomic = atomic
        let p = NSMutableParagraphStyle()
        switch block.textAlignSide {
        case "center": p.alignment = .center
        case "right": p.alignment = .right
        // justified by NNTextLayout (Lines.justifies: its gaps in visual order), the last lines at the start side
        case "justify": p.alignment = block.isRTL ? .right : .left
        default: p.alignment = .left
        }
        // the paragraph's base direction is the box's (CSS `direction`), not its first strong character's; `unicode-bidi:
        // plaintext` takes each paragraph's from its text (UAX #9 P2–P3)
        p.baseWritingDirection = block[.unicodeBidi].keyword == "plaintext" ? .natural : block.isRTL ? .rightToLeft : .leftToRight
        let whiteSpace = block[.whiteSpace].keyword ?? "normal"
        preserveWhitespace = whiteSpace.hasPrefix("pre") || whiteSpace == "break-spaces"
        collapsesEnd = !preserveWhitespace || whiteSpace == "pre-line"
        let wraps = whiteSpace != "nowrap" && whiteSpace != "pre" && block[.textWrapMode].keyword != "nowrap"
        let wordBreak = block[.wordBreak].keyword ?? "normal"
        // `truncate` (nowrap + text-overflow: ellipsis); line-clamp ends its last line with an ellipsis too.
        // `word-break: break-all` breaks between any two letters: TextKit's character wrapping, its breaks before closing
        // punctuation corrected (NNTextLayout.Lines.breakAll); TextKit's word wrapping also breaks a word that does not
        // fit on a line by itself, which overflows it unless overflow-wrap allows a break (NNTextLayout.fixOverlongWords).
        // `line-break: anywhere` (CSS Text 3 §5.3) breaks between any two typographic letter units, ignoring UAX #14's
        // prohibitions (no-break spaces, punctuation) and word-break: TextKit's character wrapping, uncorrected
        let anywhereBreaks = wraps && block[.lineBreak].keyword == "anywhere"
        p.lineBreakMode = !wraps ? .byClipping : wordBreak == "break-all" || anywhereBreaks ? .byCharWrapping : .byWordWrapping
        // a percentage of the containing block's width (`10%`, `calc(50% - 3px)`): resolved at the layout width
        // (NNTextLayout.Lines.indentPercent); its px part here
        // `hanging` (CSS Text 3 §8.1) indents every line but the block's first formatted line instead
        let given = Self.textIndent(block[.textIndent]), hanging = block[.textIndentLines].keyword == "hanging"
        let textIndent = firstLine != hanging ? given : (px: 0, percent: 0), rest = hanging ? given : (px: 0, percent: 0)
        // a negative indent: the other lines indented by it in a container as much wider (NNTextLayout.Lines.outdent)
        // (also of a line that does not wrap: text-indent applies whatever the white-space, CSS Text 3 §8.1)
        let outdent = min(0, textIndent.px, rest.px)
        if textIndent.px > outdent { p.firstLineHeadIndent = textIndent.px - outdent }
        (indent, restIndent, self.wraps) = (textIndent.px, rest.px, wraps)
        if rest.px > outdent { p.headIndent = rest.px - outdent }
        paragraph = p
        strut = NNTextLayout.Strut(font: fonts.font(for: block), lineHeight: block.lineHeightPx.map { CGFloat($0) })
        let anywhere = wordBreak == "break-all" || wordBreak == "break-word" || block[.overflowWrap].keyword == "anywhere" || anywhereBreaks
        let maxLines = block.lineClamp
        // text-overflow: ellipsis (CSS Overflow 3 §3.1): a block whose overflow is not visible ends each line that
        // overflows its end edge with an ellipsis in its own style (NNTextLayout.textOverflowEllipses), not TextKit's
        // truncation token (the truncated run's style)
        let ellipsis = block[.textOverflow].keyword == "ellipsis" && (block[.overflowX].keyword != "visible" || block[.overflowY].keyword != "visible")
        ellipsizes = !wraps && ellipsis
        // text-wrap: balance does not rebalance a line-clamped block (the clamp shows the greedy lines, as Chrome 157:
        // WPT text-wrap-balance-line-clamp-001)
        lines = NNTextLayout.Lines(wraps: wraps, maxLines: maxLines, balance: wraps && maxLines == 0 && block[.textWrapStyle].keyword == "balance",
                                   breaksAnywhere: anywhere, spills: !wraps && !ellipsizes && maxLines == 0)
        lines.ellipsis = ellipsizes
        lines.wrapEllipsis = wraps && ellipsis
        // the block's style for its ellipses (text-overflow and line-clamp's): -webkit-text-fill-color too
        lines.ellipsisStyle = Self.ellipsisStyle(block)
        (lines.alignLast, lines.justify) = Self.lastLine(block)
        lines.outdent = outdent
        (lines.indentPercent, lines.restPercent, lines.restBase) = (textIndent.percent, rest.percent, rest.px)
        // text-justify: none: no opportunities, a justified line is start-aligned (CSS Text 3 §6.4)
        lines.justifies = block.textAlignSide == "justify" && lines.justify != "none" && wraps
        lines.breakAll = wraps && wordBreak == "break-all" && !anywhereBreaks
        lines.keepAll = wordBreak == "keep-all"
        lines.breakMode = NNTextLayout.BreakMode.of(block)
        // (`hyphens: auto` is not one: a hyphenated line end stands, a word without a hyphenation point overflows as in
        // Blink; fixOverlongWords)
        lines.breaksWords = block[.overflowWrap].keyword == "break-word" || anywhereBreaks
        // text-wrap: pretty (NNTextLayout.applyPretty): not with auto hyphenation or justified lines (Blink's other penalties)
        lines.pretty = wraps && block[.textWrapStyle].keyword == "pretty" && block[.hyphens].keyword != "auto" && block[.textAlign].keyword != "justify"
            ? CGFloat(block.fontSize) : 0
        blockDecorations = Self.decorations(of: block, inheriting: Self.propagated(to: element))
    }

    /// text-indent as px and a percentage of the containing block's width (`.percent`, a `calc(% + px)` sum).
    static func textIndent(_ v: NNStyleValue) -> (px: CGFloat, percent: CGFloat) {
        switch v {
        case .number(let n): return (CGFloat(n), 0)
        case .percent(let p): return (0, CGFloat(p))
        case .list(let l) where l.count == 2:
            if case .percent(let p) = l[0], case .number(let n) = l[1] { return (CGFloat(n), CGFloat(p)) }
            return (0, 0)
        default: return (0, 0)
        }
    }

    /// text-align-last as a side, nil when TextKit's last line is already it (auto, or the paragraph's own alignment
    /// outside justify), and text-justify. The Kotlin twin: NNInlineContent.lastLine.
    static func lastLine(_ block: NNComputedStyle) -> (String?, String) {
        let justify = block[.textJustify].keyword ?? "auto"
        let k = block[.textAlignLast].keyword ?? "auto", rtl = block.isRTL
        let side: String? = switch k {
        case "left", "right", "center", "justify": k
        case "start": rtl ? "right" : "left"
        case "end": rtl ? "left" : "right"
        default: nil // auto, match-parent
        }
        let paragraph = block.textAlignSide
        if side == nil || side == paragraph && paragraph != "justify" || side == "justify" && justify == "none" { return (nil, justify) }
        return (side, justify)
    }

    /// What inline elements pass on to their content: text decorations (in the decorating element's color and
    /// style), the opacity of inline boxes inside another's layer, and how far their baseline is raised
    /// (`baselineShift`: vertical-align, which the line box makes room for; `visualShift`: `position: relative`
    /// offsets, painted only).
    struct Decorations {
        var underline: NNTextDecoration?
        var strike: NNTextDecoration?
        var overline: NNTextDecoration?
        var alpha: CGFloat = 1
        /// The opacity of the inline boxes around that paint as a layer of their own (NNInlineEffects: the group's
        /// opacity is the layer's, not in the text's colours); atomic inlines, views of their own, still take it.
        var layered: CGFloat = 1
        /// Inside an inline box that paints as a layer (an effect inside it is drawn in that layer without its own).
        var inEffect = false
        var baselineShift: CGFloat = 0
        var visualShift: CGFloat = 0
        /// Their horizontal `position: relative` offsets (right: positive): an inline box's containing block moves with
        /// them (addInlineBox).
        var relativeX: CGFloat = 0
        /// Their vertical ones (down: positive): what moves their atomic inlines (the text's is in `visualShift`).
        var relativeY: CGFloat = 0
        /// The ::first-line properties the inline elements around the text declare (NNComputedStyle.declaresFirstLine).
        var declaresFirstLine: UInt64 = 0
        /// The product of their font sizes relative to their parents' (nil: one is absolute): on the first line they are
        /// relative to the ::first-line's (onFirstLine).
        var fontScale: Double? = 1
    }

    /// The text decorations the block's ancestors propagate to it (CSS Text Decoration 3 §2.1: a decorating box's lines
    /// reach all its in-flow children, not out-of-flow or floating boxes, nor the content of atomic inline boxes),
    /// outermost first. The Kotlin twin: NNInlineContent.propagated.
    static func propagated(to element: NNElement?) -> Decorations {
        var chain: [NNComputedStyle] = [], e = element
        while let cur = e, let s = cur.style, s[.float].keyword ?? "none" == "none", !s.display.hasPrefix("inline-"),
              s[.position].keyword != "absolute", s[.position].keyword != "fixed", let p = cur.styleParentElement, let ps = p.style {
            // a display: contents ancestor generates no box: its own lines reach nothing (its ancestors' still do)
            if ps.display != "contents", ps[.textDecorationLine].keyword ?? "none" != "none" { chain.append(ps) }
            e = p
        }
        return chain.reversed().reduce(Decorations()) { decorations(of: $1, inheriting: $0) }
    }

    /// Decorations an element passes on: its own text-decoration lines added to the inherited ones; `from`: an inline
    /// box's first character (its wavy lines' phase, NNTextDecoration.from).
    private static func decorations(of s: NNComputedStyle, inheriting inherited: Decorations, from: Int? = nil) -> Decorations {
        var deco = inherited
        let line = s[.textDecorationLine].keyword ?? "none"
        if line != "none" {
            // a currentcolor decoration is drawn in the text's fill color (-webkit-text-fill-color), as Blink's
            // DecorationColorIncludingFallback
            // (the resolver computed currentcolor to `color`: currentColorValue tells)
            let fill = s[.textFillColor].color ?? s.color
            let lineColor = s.currentColorValue(.textDecorationColor) != nil ? fill : s[.textDecorationColor].color ?? fill
            let d = NNTextDecoration(color: s.colorMatrix.apply(lineColor).uiColor,
                                     style: s[.textDecorationStyle].keyword ?? "solid",
                                     thickness: s[.textDecorationThickness].number.map { CGFloat($0) },
                                     offset: s[.textUnderlineOffset].number.map { CGFloat($0) }, fontSize: CGFloat(s.fontSize), from: from,
                                     position: s[.textUnderlinePosition].keyword ?? "auto", fromFont: s[.textDecorationThickness].keyword == "from-font")
            if line.contains("underline") { deco.underline = d }
            if line.contains("line-through") { deco.strike = d }
            if line.contains("overline") { deco.overline = d }
        }
        return deco
    }

    mutating func append(_ node: NNElement, decorations inherited: Decorations? = nil, owner: Int? = nil) {
        guard let open = enter(node, decorations: inherited, owner: owner, in: nil) else { return }
        appendContent(of: node, open)
    }

    /// The walk down nested inline boxes. Its frame holds a reference to the open box only: at -Onone a frame keeps
    /// every local and temporary of its function for the whole call, and each nested inline element is a level of this
    /// recursion (`append` was one function, 51.5 KB a level: 17 nested spans overflowed the iPhone's 1 MB main-thread
    /// stack in a dev build; layout-animations-stack-overflow fix). The steps are functions of their own, never inlined.
    private mutating func appendContent(of node: NNElement, _ open: OpenInline) {
        if open.ruby { appendRuby(node, decorations: open.deco) }
        else { for child in open.kids { if let inner = enter(child, decorations: nil, owner: nil, in: open) { appendContent(of: child, inner) } } }
        closeInline(node, open)
    }

    /// An inline box between its start (openInline) and its end (closeInline), around its children; a display: contents
    /// element's (`style` nil: no box, its children in its place).
    private final class OpenInline {
        let deco: Decorations, kids: [NNElement], owner: Int, outerLang: String?
        var style: NNComputedStyle?, ruby = false, part: Part?
        var last = true, rtlPart = false, leftFirst = true, hasLeft = true, hasRight = true
        var chipLeft: CGFloat = 0, chipRight: CGFloat = 0, before: CGFloat = 0, after: CGFloat = 0
        var movedSpace: NSAttributedString?, start = 0, controls: (open: String, close: String)?, quotes: (open: String, close: String)?
        var absolutesBefore = 0, chipSlot = 0, glue = false
        init(deco: Decorations, kids: [NNElement], owner: Int, outerLang: String?) { (self.deco, self.kids, self.owner, self.outerLang) = (deco, kids, owner, outerLang) }
    }

    /// append's step for one node (`parent`: the inline box it is in, nil: the block's): appends it, or opens it (nil: a
    /// node with no children here, appended).
    @inline(never)
    private mutating func enter(_ node: NNElement, decorations inherited: Decorations?, owner: Int?, in parent: OpenInline?) -> OpenInline? {
        let decorations = parent?.deco ?? inherited ?? blockDecorations
        guard let s = appendNonBox(node, decorations: decorations, owner: parent?.owner ?? owner) else { return nil }
        if s.display != "contents" { return openInline(node, s, decorations: decorations) }
        // display: contents (CSS Display 3 §2.5): no box of its own, so no padding, border, margin, background, opacity,
        // decoration lines or shift; its children are the line's content (WPT display-contents-inline-001: a contents
        // `<div>` with a red border inside a span drew a chip); the Kotlin twin's append
        let open = OpenInline(deco: decorations, kids: parts[ObjectIdentifier(node)]?.kids ?? node.flowChildren, owner: node.id, outerLang: lang)
        if let l = node.styleAttribute("lang") { lang = l.isEmpty ? nil : l }
        return open
    }

    /// append of a node that is not an inline box (text, a float, an absolute or atomic inline, `<br>`, `<wbr>`, nothing
    /// shown): nil; an inline box's style (display: contents too) otherwise.
    @inline(never)
    private mutating func appendNonBox(_ node: NNElement, decorations: Decorations, owner: Int?) -> NNComputedStyle? {
        if node.isText {
            guard let s = node.parent?.style else { return nil }
            // the display: contents elements around it have no box (the walk skips them) but are its parents in the
            // cascade: what they declare is not left to ::first-line (CSS Display 3 §2.5, Pseudo 4 §2.2.1)
            var deco = decorations, p = node.parent
            while let e = p, let es = e.style, es.display == "contents" {
                deco.declaresFirstLine |= es.declaresFirstLine
                deco.fontScale = deco.fontScale.flatMap { f in es.fontScale.map { f * $0 } }
                p = e.parent
            }
            // a floated ::first-letter took the text's start (NNDocument.placeFloatedLetter)
            let text = node.letterSkip > 0 ? ((node.text ?? "") as NSString).substring(from: min(node.letterSkip, (node.text ?? "" as String).utf16.count)) : node.text ?? ""
            if node === editedLeaf, node.letterSkip == 0, firstLetter == nil, firstLine == nil,
               text.utf8.allSatisfy({ (48...57).contains($0) || ".,+-%".utf8.contains($0) }),
               fonts.segments("0123456789.,+-%", range: NSRange(location: 0, length: 15), style: s, lang: lang) == nil {
                editOffset = out.length
            }
            appendText(text, style: s, decorations: deco, element: owner)
            return nil
        }
        guard let s = node.style, s.display != "none", !node.isHidden else { return nil }
        if isFloat(node) { floatElements.append((node, out.length)); floatAlphas.append(decorations.alpha * decorations.layered); return nil }
        if isAbsolute(node) { absoluteElements.append((node, out.length)); return nil }
        if isAtomic(node) { appendAtomic(node, decorations: decorations, owner: owner); return nil }
        node.box = nil // a box kept from when it was not inline-level (its content is this text's now)
        if let root = owner.flatMap({ noWrapRoots[$0] }) ?? (noWrap(s) ? node.id : nil) { noWrapRoots[node.id] = root }
        // runs of their own, which the first line restyles too (a <br> ending it is part of its line box)
        if node.tag == "br" {
            appendBreak("\u{2028}", style: s, decorations: decorations, element: owner); atSpace = true
            // `clear` on a `<br>` (HTML's br[clear], `br { clear: both }`): the next line clears the floats (NNTextContainer.cleared;
            // the logical values by the block's direction)
            let rtl = block.isRTL
            let sides = switch s[.clear].keyword {
            case "left": 1; case "right": 2; case "both": 3
            case "inline-start": rtl ? 2 : 1; case "inline-end": rtl ? 1 : 2
            default: 0
            }
            if sides != 0 { out.addAttribute(.nnClear, value: sides, range: NSRange(location: out.length - 1, length: 1)); clears = true }
            return nil
        }
        // a line break opportunity (zero-width space), not collapsible white space
        // one inside a no-wrap inline too (Chrome breaks at a <wbr> there), while a literal U+200B there is none (`wrapping`)
        if node.tag == "wbr" { appendBreak("\u{200B}", style: Self.wrapping(s), decorations: decorations, element: owner); return nil }
        return s
    }

    /// An inline box's start: its decorations for its content, its start edge, bidi controls, opening quote, marker.
    @inline(never)
    private mutating func openInline(_ node: NNElement, _ s: NNComputedStyle, decorations: Decorations) -> OpenInline {
        var deco = Self.decorations(of: s, inheriting: decorations, from: out.length)
        // an inline box's opacity applies to its content as a group (CSS Color 4 §15.1): the box's own layer when it is
        // not inside another one's (NNInlineEffects), else its content's colours
        let opacity = CGFloat(s[.opacity].number ?? 1)
        if opacity < 1, !deco.inEffect { deco.layered *= opacity } else { deco.alpha *= opacity }
        if NNInlineEffects.applies(s) { deco.inEffect = true }
        deco.declaresFirstLine |= s.declaresFirstLine
        deco.fontScale = deco.fontScale.flatMap { f in s.fontScale.map { f * $0 } }
        if let parent = node.parent?.style {
            // top/bottom: Blink aligns the box with the line box, then its raised or lowered ancestors move it along
            // (they move all their content); the line box counts it at its edge, so that move is painted only
            if let k = s[.verticalAlign].keyword, k == "top" || k == "bottom" { deco.visualShift += deco.baselineShift }
            deco.baselineShift = baselineShift(s, parent: parent, inherited: deco.baselineShift)
            deco.visualShift += Self.relativeOffset(s)
            deco.relativeX += Self.relativeOffsetX(s)
            deco.relativeY -= Self.relativeOffset(s)
        }
        // the element's own lines sit at its baseline (NNTextDecoration.shift)
        if let line = s[.textDecorationLine].keyword, line != "none" {
            let raised = deco.baselineShift + deco.visualShift
            if line.contains("underline") { deco.underline?.shift = raised }
            if line.contains("line-through") { deco.strike?.shift = raised }
            if line.contains("overline") { deco.overline?.shift = raised }
        }

        let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        // a split inline's part (NNDocument.splitPieces): its start edge on its first part only, its end on its last
        let part = parts.isEmpty ? nil : parts[ObjectIdentifier(node)]
        let first = part?.first ?? true, last = part?.last ?? true
        // (rtl: its start is its right side, CSS 2.1 §8.6: the first part has the right padding, the last the left; their
        // space goes before or after the part's content by where bidi puts that: left of a Latin part's start)
        let rtlPart = part != nil && s.isRTL
        let leftFirst = !rtlPart || NNBidi.firstStrong(part?.kids.map { $0.isText ? $0.text ?? "" : $0.textContent }.joined() ?? "") == "ltr"
        let hasLeft = rtlPart ? last : first, hasRight = rtlPart ? first : last
        let chipLeft = hasLeft ? px(.paddingLeft) + px(.borderLeftWidth) : 0, chipRight = hasRight ? px(.paddingRight) + px(.borderRightWidth) : 0
        let left = chipLeft + (hasLeft ? px(.marginLeft) : 0), right = chipRight + (hasRight ? px(.marginRight) : 0)
        // a negative margin pulls what follows back (the starter blog's heading anchor, `-ml-6`: hung into the margin)
        let before = leftFirst ? left : right, after = leftFirst ? right : left
        // an empty box after collapsible white space stays on the line of the content before it, the space trimmed there
        // when the line breaks after the box (Chrome 157: `XXXX <span class="px-2"></span> XXXX` wraps as `XXXX▯` /
        // `XXXX`): its room goes before the space, its paint after it while the space is not at the line's end
        // (Chip.beforeSpace; the Kotlin twin's spaceRun)
        var movedSpace: NSAttributedString?
        if part == nil, node.flowChildren.isEmpty, node.tag != "q", !s.listItem, node.pseudoBefore == nil, node.pseudoAfter == nil,
           NNBidi.controls(s) == nil, before != 0 || after != 0, atSpace, out.length > 0, out.mutableString.character(at: out.length - 1) == 0x20 {
            let r = NSRange(location: out.length - 1, length: 1)
            movedSpace = out.attributedSubstring(from: r)
            out.deleteCharacters(in: r)
        }
        if before != 0 { addSpacing(before, style: s, element: node.id) }
        let start = out.length
        // `unicode-bidi` (dir, <bdi>, <bdo>): the content between the bidi controls it stands for (dropped when empty)
        let controls = NNBidi.controls(s)
        if let controls { out.append(NSAttributedString(string: controls.open, attributes: Self.unspaced(attributes(s, deco, node.id)))) }
        let quotes = node.tag == "q" ? Self.quotes(s, depth: node.quoteDepth ?? quoteDepth) : nil
        // the marks are the UA's q::before / q::after: generated content of the page's own replaces them
        if let quotes {
            if node.pseudoBefore == nil, first { appendGenerated(quotes.open, style: s, decorations: deco, element: node.id) }
            quoteDepth += 1
        }
        // an inline list item: its marker starts its content (inside, as outside is for an inline box: CSS Lists 3 §3.3)
        if s.listItem, first, let (marker, ms) = inlineMarker?(node), !marker.image { appendMarker(marker, style: ms, startsText: !hasText) }
        let outerLang = lang
        if let l = node.styleAttribute("lang") { lang = l.isEmpty ? nil : l }
        let absolutesBefore = absoluteElements.count
        // its chip goes before its descendants' (tree order: CSS 2.1 Appendix E paints a box's background before its content)
        let chipSlot = chips.count
        let kids = part?.kids ?? node.flowChildren
        let glue = kids.first.map { k in k.isText && k.text?.unicodeScalars.first.map { $0 == " " || $0 == "\n" || $0 == "\t" } == true } == true
            && ["normal", "nowrap"].contains(s[.whiteSpace].keyword ?? "normal")
        let open = OpenInline(deco: deco, kids: kids, owner: node.id, outerLang: outerLang)
        open.style = s; open.ruby = node.tag == "ruby"; open.part = part
        (open.last, open.rtlPart, open.leftFirst, open.hasLeft, open.hasRight) = (last, rtlPart, leftFirst, hasLeft, hasRight)
        (open.chipLeft, open.chipRight, open.before, open.after) = (chipLeft, chipRight, before, after)
        (open.movedSpace, open.start, open.controls, open.quotes) = (movedSpace, start, controls, quotes)
        (open.absolutesBefore, open.chipSlot, open.glue) = (absolutesBefore, chipSlot, glue)
        return open
    }

    /// An inline box's end, after its children: its end edge, closing quote and controls, chip, effect layer.
    @inline(never)
    private mutating func closeInline(_ node: NNElement, _ o: OpenInline) {
        guard let s = o.style else { lang = o.outerLang; return } // (display: contents)
        let (deco, part, last, rtlPart, leftFirst) = (o.deco, o.part, o.last, o.rtlPart, o.leftFirst)
        let (hasLeft, hasRight, chipLeft, chipRight, before, after) = (o.hasLeft, o.hasRight, o.chipLeft, o.chipRight, o.before, o.after)
        let (movedSpace, controls, quotes, outerLang, absolutesBefore, chipSlot, glue) = (o.movedSpace, o.controls, o.quotes, o.outerLang, o.absolutesBefore, o.chipSlot, o.glue)
        var start = o.start
        defer { if let movedSpace { out.append(movedSpace); atSpace = true } }
        let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        lang = outerLang
        // an inline box (or a split one's part) with nothing in it but its padding, border or margin on its side(s): they
        // take their room, its background and border are painted around its empty content area, and it holds a line box
        // (CSS 2.1 §9.4.2; Chrome 157: `a<span class="px-2 bg-red-500"></span>b`); top / bottom ones make none (Blink:
        // its fragments there are empty)
        if out.length == start, before != 0 || after != 0 {
            if before != 0 { start = out.length }
            out.append(NSAttributedString(string: "\u{2060}", attributes: Self.unspaced(attributes(s, deco, node.id))))
            if part != nil { atSpace = false } // (white space around an empty box still collapses across it, as in Blink)
        }
        // (a split inline's every part: its containing block spans them, NNBox.layoutInInline)
        if absoluteElements.count > absolutesBefore || part != nil, s.display == "inline", Self.isPositioned(s) {
            addInlineBox(node, s, start: start, padLeft: chipLeft, padRight: chipRight,
                         glue: glue, shift: CGPoint(x: deco.relativeX, y: -(deco.baselineShift + deco.visualShift)))
        }
        if let quotes {
            quoteDepth -= 1
            if node.pseudoAfter == nil, last { appendGenerated(quotes.close, style: s, decorations: deco, element: node.id) }
        }
        if let controls, out.length == start + (controls.open as NSString).length {
            out.deleteCharacters(in: NSRange(location: start, length: out.length - start))
        }
        let range = NSRange(location: start, length: out.length - start)
        guard range.length > 0 else { return }
        if after != 0 {
            // (an rtl part's start, after Latin content: before its trailing space, which the line's end collapses)
            var at = out.length - 1
            if rtlPart, leftFirst { let u = out.mutableString; while at > start, u.character(at: at) == 0x20 { at -= 1 } }
            addBoxSpace(after, at: at)
        }
        if let controls { out.append(NSAttributedString(string: controls.close, attributes: Self.unspaced(attributes(s, deco, node.id)))) }

        let matrix = s.colorMatrix
        var background = s[.backgroundColor].color.map(matrix.apply).flatMap { $0.a > 0 ? $0.uiColor : nil }
        // each side's width, style and color: one ring when alike and solid (`borderWidth`), else per side (Chip.sides)
        let styles = NNProp.borderStyles.map { s[$0].keyword ?? "none" }
        let widths = [NNProp.borderTopWidth, .borderRightWidth, .borderBottomWidth, .borderLeftWidth].enumerated().map { i, p in
            ["none", "hidden"].contains(styles[i]) ? 0 : px(p)
        }
        let colors = [s[.borderTopColor], s[.borderRightColor], s[.borderBottomColor], s[.borderLeftColor]].map(\.color)
        let ring = Set(widths).count == 1 && Set(styles).count == 1 && styles[0] == "solid" && Set(colors).count == 1
        // background-clip: text on an inline box (Backgrounds 4 §2.1): its color and gradient layers (all of them, bottom
        // first: a shimmer over a base) show through its own glyphs only (NNTextLayout.drawClippedBackground)
        let clipsText = s[.backgroundClip].list?.contains(.keyword("text")) == true
        let layers = clipsText ? (s[.backgroundImage].list ?? []).filter { if case .object(let o) = $0 { return o["type"]?.keyword != "url" }; return false } : []
        let gradient: NNStyleValue? = layers.isEmpty ? nil : .list(layers)
        let clipColor = clipsText ? background : nil
        if clipsText { background = nil }
        // an outline (CSS UI 4 §5): around the union of the inline box's line fragments
        let outline = s[.outlineStyle].keyword.map { $0 != "none" } == true ? NNBoxView.outlineWidth(s) : 0
        let outlineColor = outline > 0 ? s[.outlineColor].color.map(matrix.apply).flatMap { $0.a > 0 ? $0.uiColor : nil } : nil
        // outer box-shadows (inset ones are not drawn on inline boxes)
        let shadows = (s[.boxShadow].list ?? []).compactMap { v -> NNTextLayout.Shadow? in
            guard case .object(let o) = v, o["inset"] == nil, let c = o["color"]?.color.map(matrix.apply), c.a > 0 else { return nil }
            return NNTextLayout.Shadow(offset: CGSize(width: o["x"]?.number ?? 0, height: o["y"]?.number ?? 0), blur: CGFloat(o["blur"]?.number ?? 0),
                                       spread: CGFloat(o["spread"]?.number ?? 0), color: c.uiColor)
        }
        // a hidden inline box paints nothing of its own (CSS 2.1 §11.2; its glyphs are clear: `attributes`), also inside a
        // shown paragraph, and takes no hits; a visible one inside a hidden paragraph paints (NNBoxView.visibilityShowsRuns)
        let hidden = s[.visibility].keyword == "hidden" || s[.visibility].keyword == "collapse"
        if !hidden, background != nil || widths.contains(where: { $0 > 0 }) || gradient != nil || clipColor != nil || outlineColor != nil || !shadows.isEmpty {
            let font = fonts.font(for: s)
            var chip = NNTextLayout.Chip(
                range: range, color: background, borderColor: s[.borderTopColor].color.map(matrix.apply)?.uiColor, borderWidth: widths[0],
                radius: px(.borderTopLeftRadius), padLeft: chipLeft, padRight: chipRight, marginRight: hasRight ? px(.marginRight) : 0,
                padTop: px(.paddingTop) + widths[0], padBottom: px(.paddingBottom) + widths[2],
                ascent: font.cssAscentExact, descent: font.cssDescentExact, clipGradient: gradient, clipColor: clipColor, colorMatrix: matrix,
                outlineWidth: outlineColor == nil ? 0 : outline, outlineColor: outlineColor, outlineOffset: px(.outlineOffset))
            chip.shiftX = deco.relativeX
            chip.clone = s[.boxDecorationBreak].keyword == "clone"
            (chip.openLeft, chip.openRight) = (!hasLeft, !hasRight)
            if !ring, widths.contains(where: { $0 > 0 }) { chip.sides = (widths, styles, colors); chip.borderWidth = 0 }
            chip.outlineAuto = s[.outlineStyle].keyword == "auto"
            chip.shadows = shadows
            chip.beforeSpace = movedSpace != nil
            chips.insert(chip, at: chipSlot)
        }
        // clip-path, mask, a filter beyond colour functions, mix-blend-mode: a layer of its own over its fragments (an
        // effect inside it paints in its layer)
        if NNInlineEffects.applies(s) {
            let font = fonts.font(for: s)
            effects.removeAll { $0.chip.range.location >= range.location && NSMaxRange($0.chip.range) <= NSMaxRange(range) }
            effects.append(NNTextLayout.Effect(chip: NNTextLayout.Chip(
                range: range, color: nil, borderColor: nil, borderWidth: 0, radius: 0, padLeft: chipLeft, padRight: chipRight,
                marginRight: hasRight ? px(.marginRight) : 0, padTop: px(.paddingTop) + widths[0], padBottom: px(.paddingBottom) + widths[2],
                ascent: font.cssAscentExact, descent: font.cssDescentExact), element: node.id, style: s))
        }
    }

    /// An inline box that is the containing block of its absolute descendants (NNDocument.inlineContainingBlock).
    static func isPositioned(_ s: NNComputedStyle) -> Bool { (s[.position].keyword ?? "static") != "static" }

    /// A positioned inline box holding absolute boxes (CSS 2.1 §10.1): its range (empty: where it is), its padding and
    /// border, its font's ascent and descent (its content area) and how far it is moved (`shift`: its and its inline
    /// ancestors' `position: relative` offsets and vertical-align raise, y down; y is its text's `.baselineOffset`).
    private mutating func addInlineBox(_ node: NNElement, _ s: NNComputedStyle, start: Int, padLeft: CGFloat, padRight: CGFloat, glue: Bool, shift: CGPoint) {
        let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
        let font = fonts.font(for: s)
        let chip = NNTextLayout.Chip(
            range: NSRange(location: start, length: out.length - start), color: nil, borderColor: nil, borderWidth: 0, radius: 0,
            padLeft: padLeft, padRight: padRight, marginRight: px(.marginRight),
            padTop: px(.paddingTop) + px(.borderTopWidth), padBottom: px(.paddingBottom) + px(.borderBottomWidth),
            ascent: font.cssAscentExact, descent: font.cssDescentExact)
        inlineBoxes.append(NNTextLayout.InlineBox(element: node.id, chip: chip,
            border: UIEdgeInsets(top: px(.borderTopWidth), left: px(.borderLeftWidth), bottom: px(.borderBottomWidth), right: px(.borderRightWidth)),
            shift: shift, glue: glue))
    }

    /// A `<ruby>`'s content: each `<rt>` annotates the base text before it (back to the previous `<rt>`), `<rp>` is not
    /// shown (the UA's display: none).
    /// A base narrower than its annotation is spaced out as kerning on the character before it, so nothing comes between
    /// two bases (a character there would break the font's pair kerning across them, テス, and their line break
    /// opportunity) and nothing is inserted afterwards (the indices of what came before stay). With no character before it
    /// that can take the space (the context's start, after a zero-width space or a line break), the base starts with a
    /// word joiner (no break opportunity, no width) instead.
    private mutating func appendRuby(_ ruby: NNElement, decorations: Decorations) {
        guard let s = ruby.style else { return }
        func lead() -> Int {
            if out.length > 0, ![0x200B, 0x0A, 0x2028].contains(Int(out.mutableString.character(at: out.length - 1))) { return out.length - 1 }
            var a = attributes(s, decorations, ruby.id)
            a[.kern] = CGFloat(0)
            out.append(NSAttributedString(string: "\u{2060}", attributes: a))
            return out.length - 1
        }
        var before: Int? // the character before the current base (its kerning: the space before it)
        for child in ruby.flowChildren {
            if child.tag == "rt" {
                // an atomic inline first in the base put a zero-width space before the space `before` was (appendAtomic)
                if var b = before {
                    if out.mutableString.character(at: b) == 0x200B { b += 1 }
                    annotate(NSRange(location: b + 1, length: out.length - b - 1), with: child, before: b)
                }
                before = nil
            } else {
                if before == nil { before = lead() }
                append(child, decorations: decorations, owner: ruby.id)
            }
        }
    }

    /// A ruby annotation over `range` (NNTextMarks.Ruby, drawn centered above it): the `<rt>`'s text in its style (the
    /// UA's 50% font size), whitespace collapsed. A base narrower than its annotation is spaced out on both sides
    /// (ruby-align: space-around).
    private mutating func annotate(_ range: NSRange, with rt: NNElement, before: Int) {
        guard range.length > 0, let s = rt.style, s.display != "none", s[.visibility].keyword != "hidden" else { return }
        let words = rt.textContent.split(whereSeparator: { $0 == " " || $0 == "\n" || $0 == "\t" || $0 == "\r" })
        guard !words.isEmpty else { return }
        let color = s.colorMatrix.apply(s.color).uiColor
        let mark = NNTextMarks.Mark(NNTextMarks.text(transform(words.joined(separator: " "), s[.textTransform].keyword, previous: nil),
                                                     font: fonts.font(for: s), color: color))
        let base = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(out.attributedSubstring(from: range)), nil, nil, nil))
        if mark.width > base {
            let pad = (mark.width - base) / 2
            addKern(pad, at: before)
            addKern(pad, at: NSMaxRange(range) - 1)
        }
        let baseFont = out.attribute(.font, at: range.location, effectiveRange: nil) as? UIFont ?? fonts.font(for: s)
        out.addAttribute(.nnRuby, value: NNTextMarks.Ruby(mark, base: baseFont), range: range)
    }

    /// An atomic inline's placeholder: an object replacement character (U+FFFC, as Blink's: other neutral to the bidi
    /// algorithm, so it takes the paragraph's direction between runs of the other one; a word joiner, BN, joined the run
    /// beside it) kerned to its margin box's width (NNTextLayout.Atomic) between two zero-width spaces, a break
    /// opportunity on each side (UAX #14 LB8; TextKit breaks around it as around a word joiner). After a space the first one goes before that space ("ZW SP WJ": the break comes after the
    /// space, which hangs at the line's end; between the space and a zero-width space TextKit cannot break, and the line
    /// would end after a space that then counts). In the parent inline box's font (its line-height counts on the line,
    /// as an inline box with content does), without the text decorations it does not take part in and without
    /// letter-spacing (CSS adds it to text, not to atomic inlines). The box is aligned by its `vertical-align` against
    /// the parent's font, raised as far as the inline boxes around it are.
    private mutating func appendAtomic(_ node: NNElement, decorations: Decorations, owner: Int?) {
        guard let s = node.style, let parent = node.parent?.style else { return }
        let font = fonts.font(for: parent)
        var deco = Decorations()
        deco.alpha = decorations.alpha
        var a = attributes(parent, deco, owner)
        a[.kern] = nil
        let align = s[.verticalAlign] == .keyword("baseline") ? .raise(0) : NNLineBox.align(s, parent: parent, font: font, own: fonts.font(for: s))
        if out.length > 0, out.mutableString.character(at: out.length - 1) == 0x20 {
            let at = out.length - 1 // the space: the zero-width space goes before it, in its style, without its kern
            var space = out.attributes(at: at, effectiveRange: nil)
            space[.kern] = nil
            out.insert(NSAttributedString(string: "\u{200B}", attributes: space), at: at)
            for i in chips.indices where chips[i].range.location <= at && NSMaxRange(chips[i].range) > at { chips[i].range.length += 1 }
        } else if out.length > 0 {
            out.append(NSAttributedString(string: "\u{200B}", attributes: a))
        }
        let atomic = NNTextLayout.Atomic(index: out.length, align: align, shift: decorations.baselineShift)
        atomic.offset = CGPoint(x: decorations.relativeX, y: decorations.relativeY)
        var placeholder = a
        placeholder[.nnAtomic] = atomic
        placeholder[.kern] = CGFloat(0)
        out.append(NSAttributedString(string: "\u{FFFC}", attributes: placeholder))
        out.append(NSAttributedString(string: "\u{200B}", attributes: a))
        atomics.append(atomic)
        atomicElements.append(node)
        atomicAlphas.append(decorations.alpha * decorations.layered)
        atSpace = false
    }

    /// An `inside` list marker at the start of the context (DOM/NNListMarker): the marker's text in its own style
    /// (white space kept: `::marker` is `pre`), or its shape drawn as an inline box (a chip) followed by 1em, as Chrome
    /// paints symbols.
    /// An `outside` list marker with style `style` on this first line: the line is at least as tall above its
    /// baseline as the marker's font and line-height (NNTextLayout.Lines.markerAbove).
    /// The marker of an inline list item (NNDocument.markerContent), set by documents that have one.
    var inlineMarker: ((NNElement) -> (NNListMarker.Content, NNComputedStyle)?)?
    /// Whether something but white space was appended after the last marker (where the first letter is looked for).
    private var hasText: Bool {
        let s = out.string as NSString
        return s.rangeOfCharacter(from: CharacterSet.whitespacesAndNewlines.inverted, options: [], range: NSRange(location: textStart, length: s.length - textStart)).location != NSNotFound
    }

    mutating func reserveOutsideMarker(style: NNComputedStyle) {
        lines.markerAbove = NNTextLayout.metrics(fonts.font(for: style), style.lineHeightPx.map { CGFloat($0) }).above
        outsideMarker = style
    }
    /// An outside image marker `height` tall, its bottom on the baseline.
    mutating func reserveOutsideMarker(height: CGFloat) { lines.markerAbove = max(lines.markerAbove, height) }
    /// The outside marker's style (`reserveOutsideMarker`) and whether the context is the item's whole content: an item
    /// with no line of its own still gets one for its marker (Blink's list item without line boxes is as tall as its
    /// marker's line box).
    private var outsideMarker: NNComputedStyle?
    var keepsMarkerLine = false
    /// Where an inside shape marker's break opportunity (a zero-width space) is (`appendMarker`, `finish`).
    private var markerBreak: Int?

    /// `startsText`: nothing but white space before it (the first letter is after it).
    mutating func appendMarker(_ content: NNListMarker.Content, style: NNComputedStyle, startsText: Bool = true) {
        defer { if startsText { textStart = out.length } }
        guard let shape = content.shape else {
            // not read by assistive technologies (NNAccessibility.markerId)
            var text = NNListMarker.collapsed(content.text)
            if atSpace, text.first == " " { text.removeFirst() }
            if style[.hyphens].keyword == "none", text.contains("\u{00AD}") { text.removeAll { $0 == "\u{00AD}" } } // as appendText
            let start = out.length, a = attributes(style, blockDecorations, NNAccessibility.markerId)
            let breaks = Self.markerBreaks(text, style: style)
            let zw = breaks.isEmpty ? a : attributes(Self.wrapping(style), blockDecorations, NNAccessibility.markerId)
            if breaks.isEmpty { out.append(NSAttributedString(string: NNListMarker.isolated(text, style: style), attributes: a)) }
            else { // the ::marker's own word-break / line-break: a zero-width space at each opportunity of its text
                let c = NNBidi.controls(style), scalars = Array(text.unicodeScalars)
                if let c { out.append(NSAttributedString(string: c.open, attributes: a)) }
                var from = 0
                for b in breaks + [scalars.count] {
                    out.append(NSAttributedString(string: String(String.UnicodeScalarView(scalars[from..<b])), attributes: a))
                    if b < scalars.count { out.append(Self.zeroWidthSpace(zw)) }
                    from = b
                }
                if let c { out.append(NSAttributedString(string: c.close, attributes: a)) }
            }
            addWordSpacing(style, from: start) // the ::marker's word-spacing (its own or inherited from the item)
            // its bidi controls take no letter-spacing (TextKit spaces them as glyphs: marker-letter-spacing)
            if a[.kern] != nil {
                let all = out.mutableString
                for i in start..<out.length where (0x2066...0x2069).contains(all.character(at: i)) || (0x202A...0x202E).contains(all.character(at: i)) {
                    out.removeAttribute(.kern, range: NSRange(location: i, length: 1))
                }
            }
            atSpace = text.last == " " || text.isEmpty && atSpace
            return
        }
        let font = fonts.font(for: style), m = NNListMarker.symbolMetrics(shape, font)
        let em = CGFloat(style.fontSize)
        // after the shape: the marker box is the shape + 2 px (Blink WidthOfSymbol), then 1em, from -1 px; a disclosure
        // triangle's box is the triangle, then 0.4em (a LayoutUnit)
        let gap = shape.isDisclosure ? floor(0.4 * em * 64) / 64 : 2 + em - 1
        var a = attributes(style, blockDecorations, NNAccessibility.markerId)
        a[.kern] = m.side + gap
        out.append(NSAttributedString(string: "\u{2060}", attributes: a))
        let color = style.colorMatrix.apply(style[.textFillColor].color ?? style.color).uiColor // -webkit-text-fill-color too
        let above = font.cssAscent - m.top
        chips.append(NNTextLayout.Chip(range: NSRange(location: out.length - 1, length: 1), color: shape == .circle ? nil : color,
                                       borderColor: shape == .circle ? color : nil, borderWidth: shape == .circle ? 1 : 0,
                                       radius: shape == .square || shape.isDisclosure ? 0 : m.side / 2, padLeft: 0, padRight: 0,
                                       marginRight: gap, padTop: 0, padBottom: 0, ascent: above, descent: m.side - above,
                                       polygon: shape.polygon))
        // a break opportunity after it, as after Blink's inside marker text ("• "): the word joiner has none, so a
        // too-narrow item broke its next word per letter (`y`, `z`: the overlong-word pass stopped at the marker)
        out.append(Self.zeroWidthSpace(attributes(style, blockDecorations, NNAccessibility.markerId)))
        markerBreak = out.length - 1
        atSpace = true
    }

    /// The break opportunities a `::marker`'s own `word-break: break-all`, `line-break: anywhere` or `overflow-wrap:
    /// anywhere` adds inside its text (CSS Text 3 §5.2–5.3, §5.5; the properties apply to the marker box, not only
    /// through the item's paragraph, whose line breaking is per block): scalar offsets to break before; none for other
    /// values. `overflow-wrap` breaks only a marker that overflows its line alone, which is when the greedy lines take
    /// such an opportunity over the one after the marker. Twin: Kotlin's markerBreaks.
    static func markerBreaks(_ text: String, style: NNComputedStyle) -> [Int] {
        let anywhere = style[.lineBreak].keyword == "anywhere" || style[.overflowWrap].keyword == "anywhere", all = style[.wordBreak].keyword == "break-all"
        guard anywhere || all else { return [] }
        let u = Array(text.unicodeScalars)
        func space(_ c: Unicode.Scalar) -> Bool { c == " " || c == "\t" || c == "\n" }
        var out: [Int] = [], i = 0
        for (n, g) in text.enumerated() { // grapheme clusters: never inside one
            let end = i + g.unicodeScalars.count
            if n > 0, end <= u.count, !space(u[i - 1]), !space(u[i]),
               anywhere || breaksAllBetween(u[i - 1], u[i]) { out.append(i) }
            i = end
        }
        return out
    }

    /// A `<br>` (line separator) or `<wbr>` (zero-width space).
    private mutating func appendBreak(_ c: String, style: NNComputedStyle, decorations: Decorations, element: Int?) {
        styled.append((NSRange(location: out.length, length: 1), style, decorations, element))
        out.append(NSAttributedString(string: c, attributes: attributes(style, decorations, element)))
    }

    /// `s` with its white space wrapping (`nowrap` -> `normal`, `pre` -> `pre-wrap`), for the zero-width spaces put at a
    /// break opportunity (a `<wbr>`, a `::marker`'s own break-all / anywhere ones): not `.nnNoWrap`, so NNTextLayout.noWrapAt
    /// keeps the break after one inside a no-wrap inline (or the marker's UA `white-space: pre`), where a literal U+200B
    /// of the text is no opportunity (Chrome 158). The Kotlin twin's NNInlineContent.wrapping.
    static func wrapping(_ s: NNComputedStyle) -> NNComputedStyle {
        let ws = s[.whiteSpace].keyword
        guard ws == "pre" || ws == "nowrap" || s[.textWrapMode].keyword == "nowrap" else { return s }
        var w = s
        w[.whiteSpace] = .keyword(ws == "nowrap" ? "normal" : "pre-wrap")
        w[.textWrapMode] = .keyword("wrap")
        return w
    }

    /// Text CSS generates (the marks of `<q>`): not collapsible, in the element's style.
    private mutating func appendGenerated(_ text: String, style: NNComputedStyle, decorations: Decorations, element: Int) {
        guard !text.isEmpty else { return }
        out.append(NSAttributedString(string: text, attributes: attributes(style, decorations, element)))
        textEnds.append(out.length)
        atSpace = false
    }

    /// The open and close marks of a `<q>` at this nesting depth: `quotes` pairs (the last pair repeats), English
    /// curly quotes for `auto` (Chrome's for `lang=en`: “ ” then ‘ ’ at every deeper level), none for `none`.
    static func quotes(_ s: NNComputedStyle, depth: Int) -> (open: String, close: String)? {
        switch s[.quotes] {
        case .keyword("none"): return nil
        case .list(let items) where items.count >= 2:
            let marks = items.compactMap(\.keyword)
            let pair = min(depth, marks.count / 2 - 1) * 2
            return (marks[pair], marks[pair + 1])
        default: return depth == 0 ? ("\u{201C}", "\u{201D}") : ("\u{2018}", "\u{2019}")
        }
    }

    /// How far `vertical-align` raises an inline box's baseline above the line's (CSS px, up), as Blink computes it:
    /// `inherited` (the parent's shift) plus sub/super from the parent's font size, lengths, percentages of the box's
    /// line height, and the keywords that align its line-height box with the parent's font (text-top/bottom, middle).
    /// top/bottom align it with the line box instead (no `inherited`: the caller paints that), taken as the block's
    /// strut: a line that taller inline content makes higher still places them at the strut's edges.
    private func baselineShift(_ s: NNComputedStyle, parent: NNComputedStyle, inherited: CGFloat) -> CGFloat {
        switch s[.verticalAlign] {
        case .number(let n): return inherited + CGFloat(n)
        case .percent(let p): return inherited + CGFloat(p) / 100 * lineBox(s).height
        case .list(let l): // `calc(50% + 25px)`: its percentages of the line height (NNLineBox.align)
            return inherited + CGFloat(NNEnvLength.resolve(.list(l), basis: Double(lineBox(s).height)) ?? 0)
        case .keyword(let k):
            let pf = CGFloat(parent.fontSize)
            switch k {
            case "sub": return inherited - (pf / 5 + 1)
            case "super": return inherited + pf / 3 + 1
            case "text-top": return inherited + fonts.font(for: parent).cssAscent - lineBox(s).above
            case "text-bottom": return inherited + lineBox(s).below - fonts.font(for: parent).cssDescent
            case "middle":
                let box = lineBox(s)
                return inherited + fonts.font(for: parent).xHeight / 2 - (box.above - box.below) / 2
            case "top": return NNTextLayout.metrics(strut.font, strut.lineHeight).above - lineBox(s).above
            case "bottom": return lineBox(s).below - NNTextLayout.metrics(strut.font, strut.lineHeight).below
            default: return inherited
            }
        default: return inherited
        }
    }

    /// The space an inline box's line height takes above and below its baseline (CSS half-leading model).
    private func lineBox(_ s: NNComputedStyle) -> (above: CGFloat, below: CGFloat, height: CGFloat) {
        let m = NNTextLayout.metrics(fonts.font(for: s), s.lineHeightPx.map { CGFloat($0) })
        return (m.above, m.below, m.above + m.below)
    }

    /// `position: relative` with `top`/`bottom` moves an inline box's glyphs up or down without changing the line
    /// (Tailwind's preflight places sub/sup this way).
    private static func relativeOffsetX(_ s: NNComputedStyle) -> CGFloat {
        guard s[.position].keyword == "relative" else { return 0 }
        return s[.left].number.map { CGFloat($0) } ?? s[.right].number.map { CGFloat(-$0) } ?? 0
    }

    private static func relativeOffset(_ s: NNComputedStyle) -> CGFloat {
        guard s[.position].keyword == "relative" else { return 0 }
        if let top = s[.top].number { return CGFloat(-top) }
        if let bottom = s[.bottom].number { return CGFloat(bottom) }
        return 0
    }

    /// Attributes of a bidi control character: no letter-spacing (TextKit would space it as a glyph).
    static func unspaced(_ a: [NSAttributedString.Key: Any]) -> [NSAttributedString.Key: Any] {
        guard a[.kern] != nil else { return a }
        var b = a
        b[.kern] = nil
        return b
    }

    /// The index of a space that ends the text but for bidi closing controls (PDI, PDF) after it, else nil.
    static func spaceBeforeClosers(_ s: NSString) -> Int? {
        var i = s.length - 1
        while i >= 0, s.character(at: i) == 0x2069 || s.character(at: i) == 0x202C { i -= 1 }
        return i >= 0 && i < s.length - 1 && s.character(at: i) == 0x20 ? i : nil
    }

    /// Ends the context (a trailing collapsible space is removed, as at the end of a CSS line box).
    mutating func finish() -> NNTextLayout? {
        if wrapsInside { wrapInside() }
        // a shape marker's break opportunity with nothing after it (an empty item): gone (TextKit opened a line for it)
        if let i = markerBreak, i == out.length - 1 { out.deleteCharacters(in: NSRange(location: i, length: 1)) }
        // a no-wrap text's last space at the end or before a forced break: a space again (removed below, hung by TextKit)
        let chars = out.mutableString
        for i in noWrapSpaces where i < chars.length && chars.character(at: i) == 0xA0 && (i == chars.length - 1 || [0x0A, 0x2028].contains(chars.character(at: i + 1))) {
            out.replaceCharacters(in: NSRange(location: i, length: 1), with: " ")
        }
        if collapsesEnd, out.length > 0, out.string.hasSuffix(" ") {
            out.deleteCharacters(in: NSRange(location: out.length - 1, length: 1))
        } else if collapsesEnd, let i = Self.spaceBeforeClosers(out.mutableString) {
            // the line's last space inside an isolate (an inside marker's `1. ` in an empty item): zero width, not underlined,
            // no break before the isolate's end (a word joiner: a width: 0 item's `⁦1.⁩` is one line)
            out.replaceCharacters(in: NSRange(location: i, length: 1), with: "\u{2060}")
        }
        // a preserved newline ends its line and does not open another (CSS Text 3 §4.1.2; TextKit adds an empty line
        // fragment after a final one, without our line boxes: white-space: pre text ending in a newline was a line
        // taller). An empty line it ends (a lone newline, or one after another) is a zero-width space, laid out as lines are.
        // So does a final <br> (a forced break with nothing after it: no line box follows, CSS 2.1 §9.4.2; a <br> alone
        // between two blocks is one line of the strut's height, not two).
        if out.length > 0, case let c = out.mutableString.character(at: out.length - 1), preserveWhitespace && c == 0x0A || c == 0x2028 {
            let last = NSRange(location: out.length - 1, length: 1)
            endClear = out.attribute(.nnClear, at: last.location, effectiveRange: nil) as? Int ?? 0
            if out.length == 1 || [0x0A, 0x2028].contains(out.mutableString.character(at: out.length - 2)) { out.replaceCharacters(in: last, with: "\u{200B}"); endKept = true }
            else { out.deleteCharacters(in: last); endBreak = true }
        }
        if out.length == 0, keepsMarkerLine, let m = outsideMarker {
            out.append(NSAttributedString(string: "\u{200B}", attributes: attributes(m, blockDecorations, nil)))
        }
        guard out.length > 0 else { return nil }
        // an ellipsis line that keeps its spaces (`pre` + text-overflow: ellipsis): the spaces take room and can overflow
        // it (CSS Text 3 §4.1.3: only pre-wrap's hang); TextKit hangs trailing U+0020s and drops the ones before the
        // ellipsis, as it does not with no-break spaces (WPT text-overflow-010: 4 spaces, then the ellipsis, as Chrome)
        if preserveWhitespace, ellipsizes {
            let text = out.mutableString
            for i in 0..<text.length where text.character(at: i) == 0x20 { text.replaceCharacters(in: NSRange(location: i, length: 1), with: "\u{00A0}") }
        }
        // `unicode-bidi: plaintext`: each paragraph's base direction (and `start` alignment) from its first strong
        // character (TextKit resolves `.natural` by the locale, not the text)
        if block[.unicodeBidi].keyword == "plaintext", let base = out.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle {
            let out = self.out, text = out.string as NSString, start = (block[.textAlign].keyword ?? "start") == "start"
            text.enumerateSubstrings(in: NSRange(location: 0, length: text.length), options: .byParagraphs) { para, _, range, _ in
                guard let d = para.flatMap(NNBidi.firstStrong) else { return }
                let p = base.mutableCopy() as! NSMutableParagraphStyle
                p.baseWritingDirection = d == "rtl" ? .rightToLeft : .leftToRight
                if start { p.alignment = d == "rtl" ? .right : .left }
                out.addAttribute(.paragraphStyle, value: p, range: range)
            }
        }
        // `hyphens: auto` on any run (NSAttributedString.Key.nnHyphenate): TextKit asks the hyphenation delegate, which
        // allows its points only in those runs
        var hyphenates = false
        out.enumerateAttribute(.nnHyphenate, in: NSRange(location: 0, length: out.length)) { v, _, stop in if v != nil { hyphenates = true; stop.pointee = true } }
        if hyphenates {
            let out = self.out
            out.enumerateAttribute(.paragraphStyle, in: NSRange(location: 0, length: out.length)) { v, range, _ in
                guard let p = (v as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle else { return }
                p.hyphenationFactor = 1
                out.addAttribute(.paragraphStyle, value: p, range: range)
            }
        }
        // the paragraphs after a preserved newline start at the other lines' indent (headIndent; a negative text-indent
        // moves every line back by Lines.outdent): only the block's first line takes the first line's
        if paragraph.firstLineHeadIndent != paragraph.headIndent {
            let out = self.out, text = out.string as NSString, nl = text.range(of: "\n")
            if nl.location != NSNotFound, NSMaxRange(nl) < text.length {
                let rest = NSRange(location: NSMaxRange(nl), length: text.length - NSMaxRange(nl))
                out.enumerateAttribute(.paragraphStyle, in: rest) { v, range, _ in
                    guard let p = (v as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle else { return }
                    p.firstLineHeadIndent = p.headIndent
                    out.addAttribute(.paragraphStyle, value: p, range: range)
                }
            }
        }
        // an atomic inline (inline-block, image) before the letter: no first letter (CSS Pseudo 4 §2.3.1)
        if let fl = firstLetter, let r = Self.firstLetterRange(out.string as NSString, from: textStart, ends: textEnds),
           !atomics.contains(where: { $0.index < NSMaxRange(r) }) { applyFirstLetter(fl, r) }
        let length = out.length
        let chips = self.chips.compactMap { chip -> NNTextLayout.Chip? in
            var c = chip
            c.range = NSIntersectionRange(c.range, NSRange(location: 0, length: length))
            return c.range.length > 0 ? c : nil
        }
        // line-break: strict | normal | loose on some text (CSS Text 3 §5.3): TextKit's character wrapping, corrected to
        // ICU's tailored opportunities (NNTextLayout.tailoredBreaks); word wrapping's paragraphs switch to it
        // A run's own word-break: break-all / line-break: anywhere (`.nnWordBreak`): the same correction to its
        // opportunities (NNTextLayout.fixBreakAll; not in a block whose lines break anywhere, overflow-wrap: anywhere).
        // keep-all (the block's or a run's) only removes opportunities: word wrapping stays, its delegate vetoing them
        // (NNTextLayout.keepsAll)
        var lines = self.lines
        out.enumerateAttribute(.nnOverflowWrap, in: NSRange(location: 0, length: out.length)) { v, _, stop in if v != nil { lines.wrapRuns = true; stop.pointee = true } }
        if wraps, !lines.breaksAnywhere || lines.breakAll, out.length > 0 {
            var tailored = false
            out.enumerateAttribute(.nnWordBreak, in: NSRange(location: 0, length: out.length)) { v, _, _ in
                guard let m = (v as? Int).flatMap(NNTextLayout.BreakMode.init) else { return }
                lines.mixedBreaks = true
                // (a normal / keep-all run in a break-all block, character-wrapped already: its opportunities are the line
                // breaker's, `tailoredBreaks`' plain set)
                if m == .breakAll || m == .anywhere || lines.breakAll { tailored = true }
            }
            if !lines.breaksAnywhere, !tailored {
                out.enumerateAttribute(.nnLineBreak, in: NSRange(location: 0, length: out.length)) { v, _, stop in if v != nil { tailored = true; stop.pointee = true } }
            }
            if tailored {
                lines.tailored = true
                let out = self.out
                out.enumerateAttribute(.paragraphStyle, in: NSRange(location: 0, length: out.length)) { v, range, _ in
                    guard let p = (v as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle, p.lineBreakMode == .byWordWrapping else { return }
                    p.lineBreakMode = .byCharWrapping
                    out.addAttribute(.paragraphStyle, value: p, range: range)
                }
            }
        }
        if lines.indentPercent != 0 || lines.restPercent != 0 { lines.indentBase = indent } // the px part, with a negative margin's hang
        let layout = NNTextLayout(out, chips: chips, strut: strut, lines: lines, atomics: atomics, firstLine: firstLine.map(firstLineText))
        layout.endBreak = endBreak
        layout.endKept = endKept
        layout.endClear = endClear
        layout.clears = clears
        layout.effects = effects.filter { NSMaxRange($0.chip.range) <= length }.sorted { $0.chip.range.location < $1.chip.range.location }
        layout.inlineBoxes = inlineBoxes.map { b in
            var b = b // an empty one keeps its place (a trailing space removed above may have been its end)
            let r = b.chip.range, start = min(r.location, length)
            b.chip.range = NSRange(location: start, length: max(0, min(NSMaxRange(r), length) - start))
            return b
        }
        return layout
    }

    /// A run's style on the first line: the ::first-line pseudo-element is the parent of the line's inline content (CSS
    /// Pseudo 4 §2.2.1), so what the run inherited from the block is the first line's: the properties no inline element
    /// between the block and the run declares (`declared`: Decorations.declaresFirstLine, NNComputedStyle.declaresFirstLine).
    static func onFirstLine(_ s: NNComputedStyle, _ fl: NNComputedStyle, declared: UInt64, fontScale: Double? = nil) -> NNComputedStyle {
        var m = s
        for (i, p) in NNProp.firstLine.enumerated() where declared & (1 << UInt64(i)) == 0 && p != .textDecorationLine { m[p] = fl[p] }
        // an em or percentage size declared between the block and the run: of the ::first-line's size (its parent there)
        if let f = fontScale, f != 1, let i = NNProp.firstLine.firstIndex(of: .fontSize), declared & (1 << UInt64(i)) != 0,
           let size = fl[.fontSize].number { m[.fontSize] = .number(size * f) }
        return m
    }

    /// The text with every run styled as on the first line (its font, color, spacing, shadow; a decoration the
    /// ::first-line sets), the first letter kept, and the first line's strut (the block as ::first-line styles it).
    private func firstLineText(_ fl: NNComputedStyle) -> NNTextLayout.FirstLine {
        let text = NSMutableAttributedString(attributedString: out)
        let letter = firstLetter.flatMap { _ in Self.firstLetterRange(out.string as NSString, from: textStart, ends: textEnds) }
        let d = Self.decorations(of: fl, inheriting: Decorations())
        for run in styled where run.range.location < out.length {
            let range = NSIntersectionRange(run.range, NSRange(location: 0, length: out.length)) // the trailing space `finish` removes
            var decorations = run.decorations
            decorations.underline = decorations.underline ?? d.underline
            decorations.strike = decorations.strike ?? d.strike
            decorations.overline = decorations.overline ?? d.overline
            let style = Self.onFirstLine(run.style, fl, declared: run.decorations.declaresFirstLine, fontScale: run.decorations.fontScale)
            var a = attributes(style, decorations, run.element)
            a[.paragraphStyle] = nil
            // a character's kern is its letter-spacing plus the room of inline-box edges, word-spacing, tab stops, autospace
            // and ruby before it (addBoxSpace & co.): only the letter-spacing part changes (the Kotlin twin's pads are runs)
            let kern = a.removeValue(forKey: .kern), delta = CGFloat(style.letterSpacing - run.style.letterSpacing)
            for part in [range].flatMap({ r -> [NSRange] in
                guard let l = letter, NSIntersectionRange(l, r).length > 0 else { return [r] }
                return [NSRange(location: r.location, length: max(0, l.location - r.location)),
                        NSRange(location: NSMaxRange(l), length: max(0, NSMaxRange(r) - NSMaxRange(l)))]
            }) where part.length > 0 {
                text.removeAttribute(.nnLineFont, range: part); text.addAttributes(a, range: part); applyFamilies(text, part, style); linearEmoji(text, part)
                text.enumerateAttribute(.kern, in: part) { v, r, _ in
                    if let k = v as? CGFloat { text.addAttribute(.kern, value: k + delta, range: r) } else if let kern { text.addAttribute(.kern, value: kern, range: r) }
                }
                // (a text-autospace is of the first line's font: WPT text-autospace-first-line-001)
                text.enumerateAttribute(.nnAutospace, in: part) { v, r, _ in
                    if let w = v as? CGFloat { Self.add(.kern, autospace(style) - w, over: r, in: text) }
                }
            }
        }
        let s = Self.onFirstLine(block, fl, declared: 0)
        let background = fl[.backgroundColor].color.map(fl.colorMatrix.apply).flatMap { $0.a > 0 ? $0.uiColor : nil }
        return NNTextLayout.FirstLine(text: text, strut: NNTextLayout.Strut(font: fonts.font(for: s), lineHeight: s.lineHeightPx.map { CGFloat($0) }),
                                      background: background, ellipsisStyle: Self.ellipsisStyle(s))
    }

    /// An ellipsis' style but its font (NNTextLayout.Lines.ellipsisStyle): the block's colour, letter-spacing and
    /// text-shadows, as Chrome 157 draws a `truncate` / line-clamp "…" (the Kotlin twin's `runPaint(block, …)`).
    /// A hidden block's ellipsis takes its room but is not drawn (its visibility, as its colour: CSS Overflow 3 §3.1; WPT
    /// text-overflow-ellipsis-002: a visible run in a hidden block is cut, the ellipsis hidden; the Kotlin twin's runPaint).
    static func ellipsisStyle(_ block: NNComputedStyle) -> [NSAttributedString.Key: Any] {
        let hidden = block[.visibility].keyword == "hidden" || block[.visibility].keyword == "collapse"
        var a: [NSAttributedString.Key: Any] = [.foregroundColor: hidden ? UIColor.clear : block.colorMatrix.apply(block[.textFillColor].color ?? block.color).uiColor]
        if block.letterSpacing != 0 { a[.kern] = block.letterSpacing }
        if !hidden, let shadows = textShadows(block) { a[.nnShadows] = shadows }
        return a
    }

    /// The style's text-shadows as NSShadows (first on top), nil without any.
    static func textShadows(_ s: NNComputedStyle) -> [NSShadow]? {
        guard let list = s[.textShadow].list, !list.isEmpty else { return nil }
        let shadows = list.compactMap { v -> NSShadow? in
            guard case .object(let o) = v else { return nil }
            let shadow = NSShadow()
            shadow.shadowOffset = CGSize(width: o["x"]?.number ?? 0, height: o["y"]?.number ?? 0)
            shadow.shadowBlurRadius = CGFloat(o["blur"]?.number ?? 0)
            shadow.shadowColor = s.colorMatrix.apply(o["color"]?.color ?? s.color).uiColor
            return shadow
        }
        return shadows.isEmpty ? nil : shadows
    }

    /// The first letter (CSS Pseudo 4 §2.3, as Chrome): the punctuation (P*) before it, with typographic spaces (Zs but
    /// U+0020) after a punctuation mark, the first letter, number or symbol with its combining marks (a grapheme cluster), and
    /// the punctuation after it but opening and dash punctuation (Ps, Pd), each possibly after typographic spaces other
    /// than U+0020 and U+00A0; spacing characters before it are skipped. nil when the line starts with something else.
    ///
    /// `ends`: where the text's runs end (its text nodes and generated content): the first letter stays in the run it
    /// starts in, as Blink scans one text at a time (`“<b>abc</b>`, a `<q>`'s or a ::before's quote: the punctuation alone).
    static func firstLetterRange(_ s: NSString, from start: Int, ends: [Int] = []) -> NSRange? {
        func category(_ i: Int) -> Unicode.GeneralCategory? {
            let r = s.rangeOfComposedCharacterSequence(at: i)
            return (s.substring(with: r) as String).unicodeScalars.first?.properties.generalCategory
        }
        func punctuation(_ c: Unicode.GeneralCategory?) -> Bool {
            [.openPunctuation, .closePunctuation, .initialPunctuation, .finalPunctuation, .otherPunctuation, .connectorPunctuation,
             .dashPunctuation].contains { $0 == c }
        }
        func next(_ i: Int) -> Int { NSMaxRange(s.rangeOfComposedCharacterSequence(at: i)) }
        var i = start
        while i < s.length, [0x20, 0x2060, 0x200B, 0xA0].contains(Int(s.character(at: i))) { i += 1 }
        if i < s.length, s.character(at: i) == 0xFFFC { return nil } // an atomic inline first: no first letter (CSS Pseudo 4 §2.3.1)
        let begin = i
        let limit = min(s.length, ends.filter { $0 > begin }.min() ?? s.length)
        var marks = false
        while i < limit, punctuation(category(i)) || marks && category(i) == .spaceSeparator && s.character(at: i) != 0x20 { marks = true; i = next(i) }
        if i >= limit, marks { return NSRange(location: begin, length: i - begin) } // punctuation alone in its text
        guard i < s.length, let c = category(i) else { return nil }
        switch c {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber,
             .otherNumber, .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol:
            i = NSMaxRange(s.rangeOfComposedCharacterSequence(at: i))
        default: return nil
        }
        while i < limit {
            var j = i
            while j < limit, category(j) == .spaceSeparator, s.character(at: j) != 0x20, s.character(at: j) != 0xA0 { j = next(j) }
            guard j < limit, let c = category(j), punctuation(c), c != .openPunctuation, c != .dashPunctuation else { break }
            i = next(j)
        }
        return NSRange(location: begin, length: i - begin)
    }

    /// The ::first-letter style on its range: font, color (and opacity), letter spacing, decorations, a background.
    private mutating func applyFirstLetter(_ fl: NNComputedStyle, _ range: NSRange) {
        var fl = fl, inherited = blockDecorations
        if let restyle = firstLetterRestyle, let run = styled.first(where: { NSLocationInRange(range.location, $0.range) }), run.style != block {
            fl = restyle(run.style)
            inherited = run.decorations
        }
        var d = Self.decorations(of: fl, inheriting: inherited)
        d.alpha *= CGFloat(fl[.opacity].number ?? 1)
        let element = out.attribute(.nnElement, at: range.location, effectiveRange: nil) as? Int
        out.removeAttribute(.nnLineFont, range: range)
        out.addAttributes(attributes(fl, d, element), range: range)
        if let bg = fl[.backgroundColor].color.map(fl.colorMatrix.apply).flatMap({ $0.a > 0 ? $0.uiColor : nil }) {
            let font = fonts.font(for: fl)
            chips.append(NNTextLayout.Chip(range: range, color: bg, borderColor: nil, borderWidth: 0, radius: 0, padLeft: 0, padRight: 0,
                                           marginRight: 0, padTop: 0, padBottom: 0, ascent: font.cssAscentExact, descent: font.cssDescentExact))
        }
    }

    /// Text of the block itself (a broken `<img>`'s alt text: NNDocument.imageFallback).
    mutating func appendText(_ text: String, style s: NNComputedStyle) { appendText(text, style: s, decorations: blockDecorations, element: nil) }

    private mutating func appendText(_ raw: String, style s: NNComputedStyle, decorations: Decorations, element: Int?) {
        var text = Self.transform(raw, s[.textTransform].keyword, lang: s[.contentLanguage].keyword,
                             previous: out.length > 0 ? Self.scalar(before: out.length, in: out.mutableString) : nil)
        if s[.hyphens].keyword == "none", text.contains("\u{00AD}") { text.removeAll { $0 == "\u{00AD}" } } // no soft hyphens
        if let e = s[.fontVariantEmoji].keyword, e != "normal" { text = Self.presentation(text, mode: e) }
        // U+034F COMBINING GRAPHEME JOINER: default-ignorable, never drawn (CSS Text 3 §4.1, CSS Fonts 4 §5.4's cluster
        // matching skips it); CoreText took its cluster (`X͏`) into a fallback face that has it, drawing the X as a real
        // letter (WPT line-break-anywhere-overrides-uax-behavior-011). Only it: CoreText ignores the other
        // default-ignorables itself (joiners, bidi controls, variation selectors). The Kotlin twin's appendText.
        if text.unicodeScalars.contains("\u{034F}") { text = String(String.UnicodeScalarView(text.unicodeScalars.filter { $0 != "\u{034F}" })) }
        // U+180E MONGOLIAN VOWEL SEPARATOR likewise but after a Mongolian letter, which it shapes (a fallback face drew a
        // dashed box 18 px wide; WPT line-break-anywhere-overrides-uax-behavior-009); Android's Minikin draws nothing itself
        if text.unicodeScalars.contains("\u{180E}") { text = Self.withoutVowelSeparators(text) }
        // control characters other than tab, line feed, carriage return and form feed are drawn visibly (CSS Text 3 §4.1;
        // TextKit draws none): as U+FFFD (WPT control-chars-0xx; the Kotlin twin's)
        if text.unicodeScalars.contains(where: Self.visibleControl) {
            text = String(String.UnicodeScalarView(text.unicodeScalars.map { Self.visibleControl($0) ? "\u{FFFD}" : $0 }))
        }
        // white space collapses by the text's own `white-space` (CSS Text 3 §4: inherited, per inline; a `pre` span or
        // `display: contents` element in a normal block keeps its line feeds), the block's when they are the same
        let ws = s[.whiteSpace].keyword ?? "normal", preserve = ws.hasPrefix("pre") || ws == "break-spaces"
        if !wraps, !ellipsizes, ws != "nowrap", ws != "pre", s[.textWrapMode].keyword != "nowrap" { wrapsInside = true }
        if preserve {
            // pre-line (CSS Text 3 §4.1.1): line feeds kept; spaces and tabs collapse to one, none next to a line feed
            if ws == "pre-line" {
                var collapsed = ""
                collapsed.reserveCapacity(text.count)
                for ch in text {
                    if ch == " " || ch == "\t" {
                        if !atSpace { collapsed.append(" "); atSpace = true }
                    } else if ch == "\n" {
                        if collapsed.hasSuffix(" ") { collapsed.removeLast() }
                        collapsed.append("\n"); atSpace = true
                    } else {
                        collapsed.append(ch); atSpace = false
                    }
                }
                text = collapsed
            }
            if !preserveWhitespace { // its line feeds break lines as a <br> (one paragraph); its spaces do not collapse with the next
                if ws != "pre-line" { atSpace = text.hasSuffix("\n") }
                text = text.replacingOccurrences(of: "\n", with: "\u{2028}")
            }
        } else {
            var collapsed = ""
            collapsed.reserveCapacity(text.count)
            for ch in text {
                if ch == " " || ch == "\n" || ch == "\t" || ch == "\r" || ch == "\u{0C}" {
                    if !atSpace { collapsed.append(" "); atSpace = true }
                } else {
                    collapsed.append(ch); atSpace = false
                }
            }
            text = collapsed
        }
        guard !text.isEmpty else { return }
        // text that does not wrap in a block that does (a `whitespace-nowrap` span; CSS Text 3 §5.1: the box directly
        // containing a space controls the opportunity after it, so a last one too: `<span nowrap>b c </span>d` keeps
        // `c d`, as Chrome): its spaces are no-break spaces (the same advance, word-spacing and justification as spaces).
        // A collapsible last one is a space again where CSS removes it, at the block's end or before a forced break (finish).
        if wraps, ws == "nowrap" || ws == "pre" || s[.textWrapMode].keyword == "nowrap", text.contains(" ") {
            text = text.replacingOccurrences(of: " ", with: "\u{00A0}")
            if !preserve, text.hasSuffix("\u{00A0}") { noWrapSpaces.append(out.length + text.utf16.count - 1) }
        }
        // preserved tabs (pre, pre-wrap, break-spaces): spaces up to the next tab stop (appendTab)
        if preserve, text.contains("\t"), ws != "pre-line" {
            let pieces = text.split(separator: "\t", omittingEmptySubsequences: false)
            for (i, piece) in pieces.enumerated() {
                if !piece.isEmpty { appendRun(String(piece), s, decorations, element) }
                if i < pieces.count - 1 { appendTab(s, decorations, element) }
            }
            return
        }
        appendRun(text, s, decorations, element)
    }

    /// `font-variant-emoji: emoji | text | unicode` (CSS Fonts 4 §6.13): each emoji character without a variation
    /// selector of its own gets the one of that presentation (VS16 U+FE0F, VS15 U+FE0E; TextKit's font fallback honours both),
    /// as Chrome's font fallback picks the face: `emoji` for the emoji whose default presentation is text,
    /// `text` for every emoji character, `unicode` the default presentation of each (Emoji_Presentation: VS16, else VS15);
    /// keycap bases 0-9 # * only in a keycap sequence (before U+20E3). Not inside a sequence that a selector would break
    /// (before a skin-tone modifier or a zero-width joiner, after a joiner, regional indicator flags). `normal` leaves
    /// the text as written. The Kotlin twin's presentation.
    static func presentation(_ text: String, mode: String) -> String {
        let emoji = mode == "emoji"
        let scalars = Array(text.unicodeScalars)
        guard scalars.contains(where: { $0.properties.isEmoji }) else { return text }
        var out = String.UnicodeScalarView()
        for (i, c) in scalars.enumerated() {
            out.append(c)
            guard c.properties.isEmoji else { continue }
            let next = i + 1 < scalars.count ? scalars[i + 1].value : 0, prev = i > 0 ? scalars[i - 1].value : 0
            if next == 0xFE0E || next == 0xFE0F || next == 0x200D || (0x1F3FB...0x1F3FF).contains(next) || prev == 0x200D
                || (0x1F1E6...0x1F1FF).contains(c.value) || (0x1F3FB...0x1F3FF).contains(c.value) { continue }
            let keycapBase = c.value < 0x80 // 0-9 # *: emoji only as a keycap's base
            if keycapBase && next != 0x20E3 { continue }
            if mode == "unicode" { if !c.properties.isEmojiPresentation { out.append("\u{FE0E}") } }
            else if emoji { if !c.properties.isEmojiPresentation { out.append("\u{FE0F}") } }
            else { out.append("\u{FE0E}") }
        }
        return String(out)
    }

    static func withoutVowelSeparators(_ text: String) -> String {
        var out = String.UnicodeScalarView()
        for c in text.unicodeScalars where c != "\u{180E}" || out.last.map({ (0x1800...0x18AF).contains($0.value) }) == true { out.append(c) }
        return String(out)
    }

    /// A control character CSS Text 3 §4.1 makes visible: C0 but tab, line feed, carriage return and form feed; DEL; C1.
    static func visibleControl(_ c: Unicode.Scalar) -> Bool {
        c.value < 0x20 && c.value != 0x09 && c.value != 0x0A && c.value != 0x0D && c.value != 0x0C || (0x7F...0x9F).contains(c.value)
    }

    private mutating func appendRun(_ text: String, _ s: NNComputedStyle, _ decorations: Decorations, _ element: Int?) {
        if s[.textAutospace].keyword == "normal" { return appendAutospaced(text, s, decorations, element) }
        appendPlainRun(text, s, decorations, element)
    }

    // MARK: text-autospace

    /// A character's class for `text-autospace` (CSS Text 4 §6.4.1) as Chrome 157 draws it (UTR #59's East Asian
    /// spacing types, measured): 2 ideographs (Han, kana, bopomofo, Hangul letters and their iteration marks and
    /// numerals: 〇 々 ー), 1 other letters and decimal digits (Latin, Greek, Cyrillic, Hebrew, Arabic, Thai…, Arabic-Indic
    /// digits), 0 the rest (punctuation, symbols, spaces, format characters such as a zero-width space, other numerals
    /// such as Ⅳ ², fullwidth and halfwidth forms), -1 transparent (combining marks: they belong to the character before,
    /// as Blink skips them).
    /// The Kotlin twin: NNInlineContent.autospaceClass.
    static func autospaceClass(_ c: Unicode.Scalar) -> Int {
        let category = c.properties.generalCategory
        switch category {
        case .nonspacingMark, .spacingMark, .enclosingMark: return -1
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .letterNumber, .decimalNumber: break
        default: return 0
        }
        let v = c.value
        if (0xFF00...0xFFEF).contains(v) { return 0 }
        if Self.ideographic(v) { return category == .decimalNumber ? 1 : 2 }
        return category == .letterNumber ? 0 : 1
    }

    /// The blocks of the ideographic scripts (Hangul Jamo, CJK radicals, symbols' iteration marks and numerals, kana,
    /// bopomofo, Hangul, CJK ideographs and their extensions, Tangut, kana supplements).
    static func ideographic(_ v: UInt32) -> Bool {
        switch v {
        case 0x1100...0x11FF, 0x2E80...0x2FDF, 0x3005...0x3007, 0x3021...0x3029, 0x3031...0x3035, 0x3038...0x303C, 0x3040...0x31FF,
             0x3400...0x4DBF, 0x4E00...0x9FFF, 0xA960...0xA97F, 0xAC00...0xD7FF, 0xF900...0xFAFF, 0x16FE0...0x18D7F, 0x1AFF0...0x1B16F,
             0x20000...0x3FFFF: return true
        default: return false
        }
    }

    /// A strong right-to-left character (Hebrew, Arabic, Syriac, Thaana, N'Ko… and their presentation forms, Arabic-Indic
    /// digits): an autospace next to one is a character of its own (`appendAutospaced`).
    static func rightToLeft(_ v: UInt32) -> Bool {
        switch v {
        case 0x0590...0x08FF, 0xFB1D...0xFDFF, 0xFE70...0xFEFF, 0x10800...0x10FFF, 0x1E800...0x1EFFF: return true
        default: return false
        }
    }

    /// `text-autospace: normal` (Chrome 157's only autospacing value): 1/8 of the `ic` of the text's font (its 水, 1 em
    /// without one) between an ideograph and a letter or digit of another script (`autospaceClass`), in either order,
    /// across inline boxes (the run's style decides at its own boundaries, as Blink's per-item check), combining marks
    /// belonging to the character before them. The space is laid out after that character (kerning: Blink
    /// adds it to the earlier glyph's advance); next to right-to-left text it is a thin space of that width instead, so
    /// that bidi reordering puts it between the two (a kern stays with its glyph inside the reordered run). The break
    /// opportunity between the two characters stays where it was. The Kotlin twin inserts the same space as a run of
    /// its own.
    private mutating func appendAutospaced(_ text: String, _ s: NNComputedStyle, _ decorations: Decorations, _ element: Int?) {
        // the class of the last character before the run that is not transparent
        var last = 0, lastScalar: Unicode.Scalar?, i = out.length
        let ns = out.mutableString
        while i > 0, let c = Self.scalar(before: i, in: ns) {
            let k = Self.autospaceClass(c)
            if k >= 0 { last = k; lastScalar = c; break }
            i -= c.utf16.count
        }
        var cuts: [(at: Int, rtl: Bool)] = [], offset = 0
        for c in text.unicodeScalars {
            let k = Self.autospaceClass(c)
            if k >= 0 {
                if (last == 2 && k == 1) || (last == 1 && k == 2) {
                    cuts.append((offset, Self.rightToLeft(c.value) || lastScalar.map { Self.rightToLeft($0.value) } ?? false))
                }
                last = k; lastScalar = c
            }
            offset += c.utf16.count
        }
        guard !cuts.isEmpty else { return appendPlainRun(text, s, decorations, element) }
        let width = autospace(s)
        let utf16 = Array(text.utf16)
        var from = 0
        for cut in cuts {
            if cut.at > from { appendPlainRun(String(utf16CodeUnits: Array(utf16[from..<cut.at]), count: cut.at - from), s, decorations, element) }
            from = cut.at
            guard out.length > 0 else { continue }
            if cut.rtl {
                var a = out.attributes(at: out.length - 1, effectiveRange: nil)
                for key in [NSAttributedString.Key.nnBoxSpace, .nnBoxLead, .nnAtomic, .nnRuby, .nnEmphasis] { a[key] = nil }
                let font = a[.font] as? UIFont ?? fonts.font(for: s)
                a[.kern] = width - Self.advance(of: "\u{2009}", in: font)
                out.append(NSAttributedString(string: "\u{2009}", attributes: a))
            } else {
                addKern(width, at: out.length - 1)
                add(.nnAutospace, width, at: out.length - 1)
            }
        }
        appendPlainRun(String(utf16CodeUnits: Array(utf16[from...]), count: utf16.count - from), s, decorations, element)
    }

    /// The width of a text-autospace: 1/8 of the `ic` of the text's font.
    private func autospace(_ s: NNComputedStyle) -> CGFloat {
        CGFloat(fonts.units(family: s[.fontFamily].keyword ?? "system", size: s.fontSize, weight: s[.fontWeight].number ?? 400,
                            italic: s[.fontStyle].keyword == "italic" || s[.fontStyle].keyword == "oblique").ic / 8)
    }

    /// The advance of `c` as TextKit draws it in `font` (in the font CoreText falls back to when it has no glyph).
    private static func advance(of c: String, in font: UIFont) -> CGFloat {
        var chars = Array(c.utf16), glyphs = [CGGlyph](repeating: 0, count: chars.count)
        var f = font as CTFont
        if !CTFontGetGlyphsForCharacters(f, &chars, &glyphs, chars.count) {
            f = CTFontCreateForString(f, c as CFString, CFRange(location: 0, length: chars.count))
            guard CTFontGetGlyphsForCharacters(f, &chars, &glyphs, chars.count) else { return 0 }
        }
        return CGFloat(CTFontGetAdvancesForGlyphs(f, .horizontal, &glyphs, nil, glyphs.count))
    }

    private mutating func appendPlainRun(_ text: String, _ s: NNComputedStyle, _ decorations: Decorations, _ element: Int?) {
        let start = out.length
        out.append(NSAttributedString(string: text, attributes: attributes(s, decorations, element)))
        applyFamilies(out, NSRange(location: start, length: out.length - start), s)
        linearEmoji(out, NSRange(location: start, length: out.length - start))
        if s.letterSpacing != 0 { unspaceFormatControls(from: start) }
        addWordSpacing(s, from: start)
        if s[.whiteSpace].keyword == "break-spaces" { wrapSpaces(from: start) } // (the text's own: CSS Text 3 §3, inherited)
        styled.append((NSRange(location: start, length: out.length - start), s, decorations, element))
        textEnds.append(out.length)
    }

    /// A word-break: break-all opportunity between `a` and `b` (CSS Text 3 §5.2): letters, digits and UAX #14's
    /// alphabetic symbols break as ideographs, so between two of them, or one and other text unless UAX #14 keeps ID
    /// there: not after OP, QU, GL or PR (LB12, LB14, LB19, LB23a; Blink tailors `+` as a letter), not before CL, CP, EX,
    /// IS, SY, QU, GL, BA, NS, IN, PO or a mark (LB9, LB12a, LB13, LB19, LB21, LB22, LB23a); as Blink, before an ASCII
    /// hyphen or vertical line after a letter that is not an ideograph. Neither a letter: false (normal line breaking).
    /// The classes from general categories and short lists; checked against headless Chrome's pairs
    /// (ios/Tests/Style/fixtures/break-all-pairs.json). The Kotlin twin is NNBreakAll.between.
    static func breaksAllBetween(_ a: Unicode.Scalar, _ b: Unicode.Scalar) -> Bool {
        let ga = a.properties.generalCategory, gb = b.properties.generalCategory, x = a.value, y = b.value
        func space(_ g: Unicode.GeneralCategory) -> Bool { g == .spaceSeparator || g == .lineSeparator || g == .paragraphSeparator || g == .control }
        guard !space(ga), !space(gb), x != 0x200B, y != 0x200B, breakAllLetter(a, ga) || breakAllLetter(b, gb) else { return false }
        switch ga { // no break after OP, QU, GL, PR, a format character
        case .openPunctuation, .initialPunctuation, .finalPunctuation, .format: return false
        default: if [0x22, 0x27, 0xA1, 0xBF, 0x2011].contains(x) || breakAllPrefix(x, ga) { return false }
        }
        if y == 0x2D || y == 0x7C { return !isIdeograph(x) }
        switch gb { // no break before CL, QU, a mark, a format character, BA (dashes), PO, CP, EX, IS, SY, NS, IN
        case .closePunctuation, .initialPunctuation, .finalPunctuation, .nonspacingMark, .spacingMark, .enclosingMark, .format: return false
        case .dashPunctuation: return [0x2014, 0x2E3A, 0x2E3B, 0xFE63, 0xFF0D].contains(y) // B2, HY, ID dashes
        default: break
        }
        if y < 0x80 { return !"!\"'),./:;?]}%".unicodeScalars.contains(b) }
        return !Self.breakAllPostfix.contains(y) && !Self.breakAllNoBreakBefore.contains(y)
    }

    /// A break between `a` and `b` that `word-break: keep-all` suppresses (CSS Text 3 §5.2: between two typographic letter
    /// units or NU / AL / AI / ID characters: break-all's letters, ideographs included); punctuation keeps its
    /// opportunities (`字、字`). The Kotlin twin: NNBreakAll.keepsAll.
    static func keepsAllBetween(_ a: Unicode.Scalar, _ b: Unicode.Scalar) -> Bool {
        breakAllLetter(a, a.properties.generalCategory) && breakAllLetter(b, b.properties.generalCategory)
    }

    /// UAX #14 PO (postfix numeric) characters.
    private static let breakAllPostfix: Set<UInt32> = [0x25, 0xA2, 0xB0, 0x66A, 0x2030, 0x2031, 0x2032, 0x2033, 0x2034, 0x2035, 0x2036,
                                               0x2037, 0x2103, 0x2109, 0xFF05, 0xFFE0]
    /// Beyond ASCII: no break before these (IS, EX, CL, NS, IN, BA that are not Pd).
    private static let breakAllNoBreakBefore: Set<UInt32> = [0x37E, 0x589, 0x60C, 0x60D, 0x61B, 0x61F, 0x2025, 0x2026, 0x2027, 0x203C, 0x203D,
                                                     0x2044, 0x2047, 0x2048, 0x2049, 0x22EF, 0x3001, 0x3002, 0x3005, 0x303B, 0x309B,
                                                     0x309C, 0x309D, 0x309E, 0x30FB, 0x30FD, 0x30FE, 0xFF01, 0xFF0C, 0xFF0E, 0xFF1A,
                                                     0xFF1B, 0xFF1F]

    /// A letter for break-all: general category L or N, or UAX #14 AL: ASCII `#&*<=>@^_`~`, other symbols (not PR/PO)
    /// and `§¶·•`.
    static func breakAllLetter(_ c: Unicode.Scalar, _ g: Unicode.GeneralCategory) -> Bool {
        switch g {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber, .otherNumber:
            return true
        case .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol:
            if c.value < 0x80 { return "#&*<=>@^_`~".unicodeScalars.contains(c) }
            return !breakAllPrefix(c.value, g) && !breakAllPostfix.contains(c.value)
        default:
            return c.value < 0x80 ? "#&*<=>@^_`~".unicodeScalars.contains(c) : [0xA7, 0xB6, 0xB7, 0x2022].contains(c.value)
        }
    }

    /// UAX #14 PR (prefix numeric): currency symbols but the postfix ones, `\\ ± № − ∓` (not `+`: Blink's break-all tailoring).
    private static func breakAllPrefix(_ c: UInt32, _ g: Unicode.GeneralCategory) -> Bool {
        g == .currencySymbol ? ![0xA2, 0x20A7, 0xFFE0].contains(c) : [0x5C, 0xB1, 0x2116, 0x2212, 0x2213].contains(c)
    }

    /// CJK ideographs, kana, CJK symbols and emoji (UAX #14 ID): no break-all break before `-` or `|` after them.
    private static func isIdeograph(_ c: UInt32) -> Bool {
        c >= 0x1F000 || (0x2E80...0x2FDF).contains(c) || (0x3000...0x30FF).contains(c) || (0x3190...0x9FFF).contains(c)
            || (0xF900...0xFAFF).contains(c) || (0xFF00...0xFF60).contains(c)
    }

    /// white-space: break-spaces (CSS Text 3 §3): preserved spaces and other space separators take up room also at the
    /// end of a line, and a line may break after each of them. TextKit hangs white space at a line's end: each becomes a
    /// no-break space (which it does not hang) as wide as the separator with its spacing, followed by a zero-width space
    /// (the break opportunity, no spacing). Tabs still hang. The Kotlin twin's breaker keeps the spaces (NNTextLayout.hangs).
    private func wrapSpaces(from start: Int) {
        let text = out.mutableString
        var i = out.length - 1
        while i >= start {
            let c = text.character(at: i)
            if c == 0x20 || c == 0x1680 || (0x2000...0x200A).contains(c) && c != 0x2007 || c == 0x205F || c == 0x3000 {
                // as wide as the separator (a font's no-break space can be another width, or come from a fallback font)
                if let font = out.attribute(.font, at: i, effectiveRange: nil) as? UIFont {
                    let delta = Self.advance(of: c, in: font) - Self.advance(of: 0xA0, in: font)
                    if abs(delta) > 0.001 { addKern(delta, at: i) }
                }
                out.replaceCharacters(in: NSRange(location: i, length: 1), with: "\u{00A0}")
                out.insert(Self.zeroWidthSpace(out.attributes(at: i, effectiveRange: nil)), at: i + 1)
            }
            i -= 1
        }
    }

    /// A zero-width space (a break opportunity) in a run's attributes, without its spacing and kerned back by its advance:
    /// a font may draw U+200B with one (next/font's Geist subset does), which would push words onto the next line.
    private static func zeroWidthSpace(_ attributes: [NSAttributedString.Key: Any]) -> NSAttributedString {
        var a = attributes
        a[.kern] = nil
        var c: UniChar = 0x200B, g: CGGlyph = 0
        if let font = a[.font] as? UIFont, CTFontGetGlyphsForCharacters(font, &c, &g, 1) { // a fallback font's is zero-width
            let advance = CTFontGetAdvancesForGlyphs(font, .horizontal, &g, nil, 1)
            if advance > 0.001 { a[.kern] = -CGFloat(advance) }
        }
        return NSAttributedString(string: "\u{200B}", attributes: a)
    }

    /// A character's advance in the font that draws it (the font, or the system's fallback for it).
    private static func advance(of c: UniChar, in font: UIFont) -> CGFloat {
        var ch = c, g: CGGlyph = 0
        let s = String(utf16CodeUnits: &ch, count: 1) as CFString
        let used = CTFontCreateForString(font, s, CFRange(location: 0, length: 1))
        guard CTFontGetGlyphsForCharacters(used, &ch, &g, 1) else { return font.pointSize / 4 }
        return CGFloat(CTFontGetAdvancesForGlyphs(used, .horizontal, &g, nil, 1))
    }

    /// A tab (CSS Text 3 §4.2): a space as wide as the room to the next tab stop, every tab-size spaces of the block's
    /// font (its U+0020 with letter- and word-spacing) or tab-size px from the start of the line, the one after when that
    /// is less than half a space away. The line starts at the last forced break: exact for lines that do not wrap. The
    /// Kotlin twin is NNInlineContent.appendTab.
    private mutating func appendTab(_ s: NNComputedStyle, _ d: Decorations, _ element: Int?) {
        editOffset = -1 // the tab stop depends on the width of all preceding text
        let text = out.mutableString
        var lineStart = out.length
        while lineStart > 0, ![0x0A, 0x2028].contains(Int(text.character(at: lineStart - 1))) { lineStart -= 1 }
        let x = lineStart == out.length ? 0 : CGFloat(CTLineGetTypographicBounds(
            CTLineCreateWithAttributedString(out.attributedSubstring(from: NSRange(location: lineStart, length: out.length - lineStart))), nil, nil, nil))
        // the space as the block draws it (CSS Text 3 §4.2: tab-size counts the block's U+0020 advances): in the first family
        // of its list that has one (NNFonts.segments' fallback), not a face without a space glyph
        let spaceFamily = fonts.segments(" " as NSString, range: NSRange(location: 0, length: 1), style: block, lang: lang)?.first?.family
        let space = Self.spaceAdvance(spaceFamily.map { fonts.font(for: block, family: $0) } ?? fonts.font(for: block))
            + CGFloat(block.letterSpacing + (block[.wordSpacing].number ?? 0))
        let interval: CGFloat
        switch s[.tabSize] {
        case .multiplier(let n): interval = CGFloat(n) * space
        case .number(let px): interval = CGFloat(px)
        default: interval = 8 * space
        }
        var next = interval > 0 ? (floor(x / interval) + 1) * interval : x
        if interval > 0, next - x < space / 2 { next += interval }
        // a preserved tab is not decorated (Chrome 157 underlines `<u>X\tX</u>`'s X's only; the Kotlin twin's tab run has none)
        var d = d
        (d.underline, d.strike, d.overline) = (nil, nil, nil)
        var a = attributes(s, d, element)
        // the tab is a space in the run's family that has one (its advance is what the kern completes to the stop)
        if let family = fonts.segments(" " as NSString, range: NSRange(location: 0, length: 1), style: s, lang: lang)?.first?.family {
            a[.font] = fonts.font(for: s, family: family)
        }
        a[.kern] = next - x - Self.spaceAdvance(a[.font] as? UIFont ?? fonts.font(for: s))
        let start = out.length
        out.append(NSAttributedString(string: " ", attributes: a))
        styled.append((NSRange(location: start, length: 1), s, d, element))
    }

    /// The advance of a space in `font` (tab stops).
    static func spaceWidth(_ font: UIFont) -> CGFloat { spaceAdvance(font) }

    private static func spaceAdvance(_ font: UIFont) -> CGFloat {
        var c: UniChar = 0x20, g: CGGlyph = 0
        guard CTFontGetGlyphsForCharacters(font, &c, &g, 1) else { return font.pointSize / 4 }
        return CGFloat(CTFontGetAdvancesForGlyphs(font, .horizontal, &g, nil, 1))
    }

    /// A font-family list or a unicode-range: each part of a run in the family that draws it (NNFonts.segments).
    private func applyFamilies(_ text: NSMutableAttributedString, _ range: NSRange, _ s: NNComputedStyle) {
        guard range.length > 0, let parts = fonts.segments(text.mutableString, range: range, style: s,
                                                          lang: text.attribute(Self.languageKey, at: range.location, effectiveRange: nil) as? String) else { return }
        let first = fonts.font(for: s)
        for p in parts {
            let font = fonts.font(for: s, family: p.family)
            text.addAttribute(.font, value: font, range: p.range)
            if font != first || s.lineHeightPx != nil { text.addAttribute(.nnLineFont, value: first, range: p.range) }
            else { text.removeAttribute(.nnLineFont, range: p.range) }
            if let bold = fonts.syntheticBold(s, family: p.family) { text.addAttribute(.strokeWidth, value: bold, range: p.range) }
            else { text.removeAttribute(.strokeWidth, range: p.range) }
        }
    }

    private func noWrap(_ s: NNComputedStyle) -> Bool {
        s[.whiteSpace].keyword == "nowrap" || s[.whiteSpace].keyword == "pre" || s[.textWrapMode].keyword == "nowrap"
    }

    /// Text whose own white-space wraps in a block whose does not (a `white-space: normal` span in a `pre` block; CSS
    /// Text 3 §5.1: wrapping is per inline, Chrome breaks at the span's spaces): the lines wrap, and every text that does
    /// not wrap keeps its line whole as a no-wrap inline in a wrapping block does (`.nnNoWrap`, its spaces no-break
    /// spaces: appendText). The Kotlin twin sets its `wraps` in appendText.
    private mutating func wrapInside() {
        wraps = true
        lines.wraps = true
        lines.spills = false
        let out = self.out, text = out.mutableString, all = NSRange(location: 0, length: out.length)
        for run in styled where NSMaxRange(run.range) <= out.length {
            let ws = run.style[.whiteSpace].keyword
            guard ws == "nowrap" || ws == "pre" || run.style[.textWrapMode].keyword == "nowrap" else { continue }
            out.addAttribute(.nnNoWrap, value: 0, range: run.range)
            for i in run.range.location..<NSMaxRange(run.range) where text.character(at: i) == 0x20 {
                text.replaceCharacters(in: NSRange(location: i, length: 1), with: "\u{00A0}")
                if ws == "nowrap", i == NSMaxRange(run.range) - 1 { noWrapSpaces.append(i) }
            }
        }
        out.enumerateAttribute(.paragraphStyle, in: all) { v, range, _ in
            guard let p = (v as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle, p.lineBreakMode == .byClipping else { return }
            p.lineBreakMode = .byWordWrapping
            out.addAttribute(.paragraphStyle, value: p, range: range)
        }
        let p = paragraph.mutableCopy() as! NSMutableParagraphStyle
        p.lineBreakMode = .byWordWrapping
        paragraph = p
    }

    /// Emoji that Apple Color Emoji draws (a family of the list, or CoreText's fallback for them) in that face at the run's
    /// size without CoreText's small-size scaling (NNFonts.linearEmoji; CSS Fonts 4 §5: a fallback face at the computed
    /// font size, as in Blink: chips with `🏙️ City` at 13.3 px were 4.6 px wider than Chrome's). The Kotlin twin draws
    /// Noto Color Emoji at the run's size already.
    private func linearEmoji(_ text: NSMutableAttributedString, _ range: NSRange) {
        let str = text.mutableString, fonts = self.fonts
        var i = range.location
        while i < NSMaxRange(range), str.character(at: i) < 0x203C { i += 1 } // (most text: none)
        guard i < NSMaxRange(range) else { return }
        i = max(range.location, str.rangeOfComposedCharacterSequence(at: i).location) // (a keycap's `1` before its VS16)
        str.enumerateSubstrings(in: NSRange(location: i, length: NSMaxRange(range) - i), options: .byComposedCharacterSequences) { sub, r, _, _ in
            guard let sub, sub.unicodeScalars.contains(where: { $0.value == 0xFE0F || $0.value >= 0x203C && $0.properties.isEmoji }),
                  let font = text.attribute(.font, at: r.location, effectiveRange: nil) as? UIFont else { return }
            let used = CTFontCreateForString(font as CTFont, sub as CFString, CFRange(location: 0, length: r.length))
            // (the system font's cascade hands emoji to `.AppleColorEmojiUI`, a variant drawn larger still: 19 px at 13.3)
            guard (CTFontCopyFamilyName(used) as String).hasSuffix("Apple Color Emoji UI") || CTFontCopyPostScriptName(used) as String == "AppleColorEmoji" else { return }
            let face = fonts.linearEmojiFace(font.pointSize), had = text.attribute(.nnEmojiPad, at: r.location, effectiveRange: nil) as? CGFloat ?? 0
            text.addAttributes([.font: face.font, .nnRaise: face.raise, .nnEmojiPad: face.pad], range: r) // (always set: a first-line restyle re-runs this)
            // its fractional advance: a kern over the cluster on top of its other kerns, less the pad a first run added
            if abs(face.pad - had) > 1e-4 { Self.add(.kern, face.pad - had, over: r, in: text) }
        }
    }

    /// The emphasis marks of a style's text (`text-emphasis-style`, nil: none): the mark at half the size of the first
    /// available font (Blink takes the mark's glyph from the primary font, also over characters a fallback face draws),
    /// in `text-emphasis-color`. The Kotlin twin is addEmphasis.
    private static func emphasis(_ s: NNComputedStyle, font: UIFont, base: UIFont) -> NNTextMarks.Emphasis? {
        guard let mark = s[.textEmphasisStyle].keyword, mark != "none" else { return nil }
        let color = s.colorMatrix.apply(s[.textEmphasisColor].color ?? s.color).uiColor
        return NNTextMarks.Emphasis(NNTextMarks.Mark(NNTextMarks.text(mark, font: font.withSize(font.pointSize / 2), color: color)),
                                    under: s[.textEmphasisPosition].keyword == "under", base: base)
    }

    /// `word-spacing`: extra space after each word separator (U+0020, U+00A0: the ones Android's Minikin spaces too) of
    /// the text appended from `start`, as kerning on top of letter-spacing.
    private func addWordSpacing(_ s: NNComputedStyle, from start: Int) {
        guard let w = s[.wordSpacing].number, w != 0 else { return }
        let text = out.mutableString
        for i in start..<out.length where text.character(at: i) == 0x20 || text.character(at: i) == 0xA0 { addKern(CGFloat(w), at: i) }
    }

    /// No letter-spacing after zero-width format characters (CSS Text 3 §8.2; TextKit kerns their glyphs too; Android's
    /// Minikin does not). Not the joiners U+200C / U+200D: TextKit counts one kern for them and the letter before in most
    /// fonts, and an attribute of their own would split a conjunct's or an emoji sequence's shaping.
    private func unspaceFormatControls(from start: Int) {
        let text = out.mutableString
        for i in start..<out.length where Self.zeroWidthFormat(text.character(at: i)) {
            out.addAttribute(.kern, value: CGFloat(0), range: NSRange(location: i, length: 1))
        }
    }

    private static func zeroWidthFormat(_ c: unichar) -> Bool {
        c == 0xAD || c == 0x061C || c == 0x200B || c == 0x200E || c == 0x200F || (0x202A...0x202E).contains(c) || (0x2060...0x206F).contains(c) || c == 0xFEFF
    }

    private func attributes(_ s: NNComputedStyle, _ d: Decorations, _ element: Int?) -> [NSAttributedString.Key: Any] {
        let hidden = s[.visibility].keyword == "hidden" || s[.visibility].keyword == "collapse"
        // the glyphs' fill: -webkit-text-fill-color (Compatibility §5.1), `currentColor` (the initial) is `color`
        var color = hidden ? .clear : s.colorMatrix.apply(s[.textFillColor].color ?? s.color)
        color.a *= Double(d.alpha)
        var a: [NSAttributedString.Key: Any] = [.font: fonts.font(for: s), .foregroundColor: color.uiColor, .paragraphStyle: paragraph]
        if let lang { a[Self.languageKey] = lang }
        if let v = s[.lineBreak].keyword, v == "strict" || v == "normal" || v == "loose" { a[.nnLineBreak] = v }
        if wraps, case let m = NNTextLayout.BreakMode.of(s), m != lines.breakMode { a[.nnWordBreak] = m.rawValue }
        if wraps, noWrap(s) { a[.nnNoWrap] = element.flatMap { noWrapRoots[$0] } ?? 0 }
        if wraps, !lines.breaksWords, !lines.breaksAnywhere {
            if s[.overflowWrap].keyword == "anywhere" || s[.wordBreak].keyword == "break-word" { a[.nnOverflowWrap] = 2 }
            else if s[.overflowWrap].keyword == "break-word" { a[.nnOverflowWrap] = 1 }
        }
        if let ws = s[.whiteSpace].keyword, ws == "pre" || ws == "pre-wrap" || ws == "break-spaces" { a[.nnPreserved] = true }
        if let v = s[.textJustify].keyword, v != lines.justify { a[.nnJustify] = v }
        if wraps, s[.hyphens].keyword == "auto", !(s[.contentLanguage].keyword ?? "").isEmpty { a[.nnHyphenate] = true }
        // letter-spacing turns optional ligatures off (CSS Text 3 §8.2, as Blink: `tracking-wide` over "office" draws no
        // ffi; required ones stay). The Kotlin twin's Paint.letterSpacing does the same (Minikin drops liga / clig)
        if s.letterSpacing != 0 { a[.kern] = s.letterSpacing; a[.ligature] = 0 }
        // font-kerning: none (or font-feature-settings "kern" 0): TextKit's default kerning (Times' pairs) does not follow
        // the font's "kern" feature setting, an explicit 0 turns it off (WPT display-contents-pass-ref's "PA": 2 px)
        else if s[.fontKerning].keyword != "auto" || s[.fontFeatureSettings].keyword != "normal",
                NNFontFeatures.of(s).last(where: { $0.tag == "kern" })?.value == 0 { a[.kern] = CGFloat(0) }
        if let bold = fonts.syntheticBold(s) { a[.strokeWidth] = bold }
        // a set line height sizes the run's box around its first available font's metrics, also where TextKit draws
        // glyphs from a fallback font (an emoji, a symbol the face lacks; Blink: the used fonts count for `normal` only)
        if let lh = s.lineHeightPx { a[.nnLineHeight] = CGFloat(lh); a[.nnLineFont] = a[.font] }
        if d.baselineShift != 0 || d.visualShift != 0 { a[.baselineOffset] = d.baselineShift + d.visualShift }
        if d.baselineShift != 0 { a[.nnBaselineShift] = d.baselineShift }
        if d.relativeX != 0 { a[.nnShiftX] = d.relativeX }
        if let u = d.underline, !hidden { a[.underlineStyle] = NSUnderlineStyle.single.rawValue; a[.nnUnderline] = u }
        if let x = d.strike, !hidden { a[.strikethroughStyle] = NSUnderlineStyle.single.rawValue; a[.nnStrike] = x }
        if let o = d.overline, !hidden { a[.nnOverline] = o }
        if s[.textDecorationSkipInk].keyword == "none", d.underline != nil || d.overline != nil { a[.nnInkThrough] = true }
        // text-shadow: drawn by NNTextLayout.drawShadows, each shadow a pass of its own (the first on top), the shadows of
        // every run under all the glyphs and with the decoration lines (CSS Text Decoration 3 §4; TextKit's NSShadow
        // shadowed each run's glyphs as it drew them, over the text before it); the Kotlin twin's ShadowPaint passes
        if !hidden, let shadows = Self.textShadows(s) { a[.nnShadows] = shadows }
        if !hidden, let font = a[.font] as? UIFont, let e = Self.emphasis(s, font: font, base: font) { a[.nnEmphasis] = e }
        if let element { a[.nnElement] = element }
        return a
    }

    /// Horizontal space before an inline box: kerning on the previous character, or a word joiner (no break
    /// opportunity) when the box starts the context.
    private mutating func addSpacing(_ width: CGFloat, style: NNComputedStyle, element: Int) {
        if width < 0, out.length == 0, wraps { return hang(width) }
        if out.length > 0 {
            addBoxSpace(width, at: out.length - 1)
            // (the next box's: an inline box ending at that character ends before it, NNTextLayout.drawChip)
            add(.nnBoxLead, width, at: out.length - 1)
            return
        }
        var a = attributes(style, .init(), element)
        a[.kern] = width
        out.append(NSAttributedString(string: "\u{2060}", attributes: a))
    }

    /// A negative margin at the text's start: its first line starts that much before the box's start edge (the starter
    /// blog's heading anchor, `-ml-6`), as a negative text-indent does (Lines.outdent: CoreText does not take a kern
    /// below a glyph's advance).
    private mutating func hang(_ width: CGFloat) {
        indent += width
        let p = paragraph.mutableCopy() as! NSMutableParagraphStyle, outdent = min(0, indent, restIndent)
        p.firstLineHeadIndent = indent - outdent
        p.headIndent = restIndent - outdent
        paragraph = p
        lines.outdent = outdent
    }

    /// An inline box's margin, border and padding after a character: kerned, and recorded (`.nnBoxSpace`) so that the
    /// decoration lines over that character end before it, as Blink paints them per text fragment.
    private func addBoxSpace(_ width: CGFloat, at index: Int) {
        addKern(width, at: index)
        add(.nnBoxSpace, width, at: index)
    }

    /// Space after the character at `index`, kerned: over the whole character (a surrogate pair, a base and its marks), as
    /// TextKit takes one kern per glyph and a kern on a pair's low surrogate alone splits it into two broken glyphs (𠀀
    /// before a text-autospace; an emoji at an inline box's padded end).
    private func addKern(_ width: CGFloat, at index: Int) { add(.kern, width, at: index) }

    private func add(_ key: NSAttributedString.Key, _ width: CGFloat, at index: Int) {
        Self.add(key, width, over: out.mutableString.rangeOfComposedCharacterSequence(at: index), in: out)
    }

    private static func add(_ key: NSAttributedString.Key, _ width: CGFloat, over r: NSRange, in text: NSMutableAttributedString) {
        var parts: [(NSRange, CGFloat)] = []
        text.enumerateAttribute(key, in: r) { v, sub, _ in parts.append((sub, v as? CGFloat ?? 0)) }
        for (sub, current) in parts { text.addAttribute(key, value: current + width, range: sub) }
    }

    private func transform(_ s: String, _ mode: String?, previous: Unicode.Scalar?) -> String { Self.transform(s, mode, previous: previous) }

    /// `text-transform` of `s` (`previous`: the character before it, for capitalize). Case mapping is language-sensitive
    /// (CSS Text 3 §2.1): the content language's SpecialCasing rules where it has some (Turkish and Azeri dotted / dotless
    /// i, Lithuanian dots above, Greek uppercase without accents: ICU's `el` mapping, as Blink), the default mapping
    /// elsewhere. The Kotlin twin's transform.
    static func transform(_ s: String, _ mode: String?, lang: String? = nil, previous: Unicode.Scalar?) -> String {
        let locale = lang.map { String($0.prefix { $0 != "-" && $0 != "_" }) }.flatMap { ["tr", "az", "lt", "el"].contains($0) ? Locale(identifier: $0) : nil }
        switch mode {
        case "uppercase": return locale.map { s.uppercased(with: $0) } ?? s.uppercased()
        // (Foundation's: the Final_Sigma rule, `ΟΔΥΣΣΕΥΣ` -> `οδυσσευς`, which the standard library's lowercased() lacks)
        case "lowercase": return locale.map { s.lowercased(with: $0) } ?? (s as NSString).lowercased
        case "capitalize": return Self.capitalize(s, after: previous)
        default: return s
        }
    }

    /// `text-transform: capitalize` (CSS Text 3 §2.1): the first letter of each word in titlecase, the rest unchanged
    /// (Foundation's `capitalized` lowercases the rest: "iPhone" became "Iphone"). A word starts at a letter (a letter
    /// number and a circled letter too: `ⅰ`, `ⓐ`) where UAX #29 has a word boundary, as ICU's (Blink's): `continuesWord`;
    /// `previous` is the character before the text, as a word continues across inline elements. Combining marks and
    /// format characters belong to the character before them (WB4). The Kotlin twin: NNInlineContent.capitalize.
    static func capitalize(_ s: String, after previous: Unicode.Scalar?) -> String {
        var out = String.UnicodeScalarView()
        var prev = previous, beforePrev: Unicode.Scalar? = nil
        for c in s.unicodeScalars {
            if isMark(c) || c.properties.generalCategory == .format && c.value != 0x200B { out.append(c); continue }
            if c.properties.isAlphabetic, !continuesWord(prev, beforePrev) {
                out.append(contentsOf: c.properties.titlecaseMapping.unicodeScalars)
            } else {
                out.append(c)
            }
            beforePrev = prev
            prev = c
        }
        return String(out)
    }

    private static func isMark(_ c: Unicode.Scalar) -> Bool {
        [.nonspacingMark, .spacingMark, .enclosingMark].contains(c.properties.generalCategory)
    }

    /// No word boundary after `prev` before a letter (UAX #29): after a letter (WB5; not an ideograph, kana or Hangul, which
    /// Blink's boundaries separate from other letters), a digit (WB10), `_` and the other connectors (WB13b); after an
    /// apostrophe or a MidLetter (`·`…) between letters (WB6–7: `don't`, Catalan `l·l`; not `1·e`).
    private static func continuesWord(_ prev: Unicode.Scalar?, _ beforePrev: Unicode.Scalar?) -> Bool {
        func letter(_ c: Unicode.Scalar) -> Bool { (c.properties.isAlphabetic || isMark(c)) && !ideographic(c.value) }
        guard let p = prev else { return false }
        if letter(p) || [.decimalNumber, .connectorPunctuation].contains(p.properties.generalCategory) { return true }
        return midLetters.contains(p.value) && beforePrev.map(letter) == true
    }

    /// UAX #29 MidLetter, MidNumLet and Single_Quote, as Chrome 158 has them: not `.` `:` U+FE55 U+FF0E U+FF1A (`node.js` is `Node.Js`).
    private static let midLetters: Set<UInt32> = [0x27, 0xB7, 0x387, 0x55F, 0x5F4, 0x2018, 0x2019, 0x2024, 0x2027, 0xFE13, 0xFE52, 0xFF07]

    /// The scalar that ends at UTF-16 offset `end` (a surrogate pair read whole).
    private static func scalar(before end: Int, in s: NSString) -> Unicode.Scalar? {
        let low = s.character(at: end - 1)
        if UTF16.isTrailSurrogate(low), end >= 2 {
            let high = s.character(at: end - 2)
            if UTF16.isLeadSurrogate(high) { return Unicode.Scalar(UInt32(0x10000 + ((Int(high) - 0xD800) << 10) + (Int(low) - 0xDC00))) }
        }
        return Unicode.Scalar(low)
    }
}

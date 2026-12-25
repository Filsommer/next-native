// List item markers (`display: list-item`): the text of the marker (counter styles, string markers, `::marker`
// `content`), its ordinal (`<ol start reversed>`, `<li value>`), and the view of an `outside` marker, placed left of
// the item on its first line's baseline as Chrome places it: Blink adds the marker to the list item's fragment at a
// negative inline offset from its border box, so the item's own padding and border do not move it. Chrome (LayoutNG
// ListMarker, ListMarkerPainter) paints disc, circle and square as shapes, not glyphs: a square of
// `(ascent·2/3 + 1) / 2` px (integer math on the font's ascent), `3·(ascent − ascent·2/3) / 2` px below the top of the
// marker's ascent, whose box starts `ascent·2/3 + 8` px before the item's border box (outside) or 1 px before the
// content, 2 px wider than the shape and followed by 1em (inside); counters and strings end at the border box's start
// (outside) or are text with the content (inside, NNInlineContent.appendMarker). The disclosure triangles of
// `<summary>` (disclosure-closed/open) fill Chrome's canonical paths in a 0.66em square standing on the baseline,
// `0.66em + 8` px before the border box (outside) or at the content's start, followed by 0.4em (inside).

import UIKit

enum NNListMarker {
    /// What a list item shows: text, or a shape (disc, circle, square).
    struct Content: Equatable {
        enum Shape {
            case disc, circle, square, disclosureClosed, disclosureOpen
            var isDisclosure: Bool { self == .disclosureClosed || self == .disclosureOpen }
            /// Chrome's canonical disclosure triangles in a unit square (closed points right, open points down).
            var polygon: [CGPoint]? {
                switch self {
                case .disclosureClosed: return [CGPoint(x: 0, y: 0), CGPoint(x: 0.86, y: 0.5), CGPoint(x: 0, y: 1)]
                case .disclosureOpen: return [CGPoint(x: 0, y: 0.07), CGPoint(x: 0.5, y: 0.93), CGPoint(x: 1, y: 0.07)]
                default: return nil
                }
            }
        }
        var text: String
        var shape: Shape?
        /// `list-style-image` or a `content` image: the marker is the image (an outside marker's view draws it,
        /// NNMarkerView; an inside one is an inline image, NNDocument.markerImage). `url`: the content's image (nil: the
        /// list-style-image).
        var image = false
        var url: String? = nil
        var symbol: Bool { shape != nil }
    }

    /// Chrome's symbol geometry for a font: the shape's side, its top below the ascent line, and how far before the
    /// item's border box an outside marker's shape starts (its box starts 1 px earlier for disc/circle/square).
    static func symbolMetrics(_ shape: Content.Shape, _ font: UIFont) -> (side: CGFloat, top: CGFloat, start: CGFloat) {
        let ascent = Int(font.cssAscent)
        if shape.isDisclosure {
            let side = floor(font.pointSize * 0.66 * 64) / 64 // a LayoutUnit
            return (side, CGFloat(ascent) - side, side + 8)
        }
        let offset = ascent * 2 / 3
        return (CGFloat((offset + 1) / 2), CGFloat(3 * (ascent - offset) / 2), CGFloat(offset + 7))
    }

    /// A marker's text as laid out: an isolate in the `::marker`'s direction (the UA's `::marker { unicode-bidi:
    /// isolate }`), so a right-to-left counter (hebrew) keeps its suffix after it in a left-to-right item, and the
    /// item's text does not reorder it.
    static func isolated(_ text: String, rtl: Bool) -> String { (rtl ? "\u{2067}" : "\u{2066}") + text + "\u{2069}" }

    /// An outside marker's line: the marker is a box of its own in the `::marker`'s direction (Blink's outside marker is
    /// a block), so that direction is its paragraph's: an rtl marker's trailing space ends up left of `2.` (" .2", UAX
    /// #9 L1; marker-content-023). The Kotlin twin starts the text with a mark of that direction.
    /// (A paragraph style's base direction: the bidi algorithm still orders the text, where a forced embedding level
    /// would bypass it.)
    static func line(_ text: NSAttributedString, rtl: Bool) -> CTLine {
        var direction = rtl ? CTWritingDirection.rightToLeft : .leftToRight
        let style = withUnsafeBytes(of: &direction) { d -> CTParagraphStyle in
            var setting = CTParagraphStyleSetting(spec: .baseWritingDirection, valueSize: MemoryLayout<CTWritingDirection>.size, value: d.baseAddress!)
            return CTParagraphStyleCreate(&setting, 1)
        }
        let s = NSMutableAttributedString(attributedString: text)
        s.addAttribute(NSAttributedString.Key(kCTParagraphStyleAttributeName as String), value: style, range: NSRange(location: 0, length: s.length))
        return CTLineCreateWithAttributedString(s)
    }

    /// A marker's text between the bidi controls its `::marker`'s `unicode-bidi` stands for (the UA's `isolate`;
    /// `normal`: none, the marker's text takes part in the item's bidi paragraph).
    static func isolated(_ text: String, style: NNComputedStyle) -> String {
        guard let c = NNBidi.controls(style) else { return text }
        return c.open + text + c.close
    }

    /// An inside marker's text as Chrome lays it out: its white space collapses as the line's does (a run of spaces,
    /// tabs and line feeds is one space, none at the line's start); an outside marker keeps it (the UA's
    /// `::marker { white-space: pre }`).
    static func collapsed(_ text: String) -> String {
        guard text.contains(where: { $0 == " " || $0 == "\t" || $0 == "\n" || $0 == "\r" }) else { return text }
        var out = "", space = true // at the line's start
        for c in text {
            if c == " " || c == "\t" || c == "\n" || c == "\r" || c == "\u{C}" { if !space { out.append(" ") }; space = true }
            else { out.append(c); space = false }
        }
        return out
    }

    /// An outside marker's text: its font and color, `letter-spacing` after each character, a tab advancing to the next
    /// multiple of `tab-size` from the marker's start (CSS Text 3 §4.2).
    static func outsideText(_ text: String, font: UIFont, color: UIColor, style s: NNComputedStyle?) -> NSAttributedString {
        let spacing = CGFloat(s?.letterSpacing ?? 0), words = CGFloat(s?[.wordSpacing].number ?? 0)
        var a: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
        if spacing != 0 { a[.kern] = spacing }
        // word-spacing after each word separator (U+0020, U+00A0), as in a line (NNInlineContent.addWordSpacing)
        func spaced(_ piece: String) -> NSAttributedString {
            guard words != 0, piece.contains(where: { $0 == " " || $0 == "\u{A0}" }) else { return NSAttributedString(string: piece, attributes: a) }
            let out = NSMutableAttributedString(string: piece, attributes: a), all = out.mutableString
            for i in 0..<out.length where all.character(at: i) == 0x20 || all.character(at: i) == 0xA0 {
                out.addAttribute(.kern, value: spacing + words, range: NSRange(location: i, length: 1))
            }
            return out
        }
        guard let s, text.contains("\t") else { return spaced(text) }
        let space = NNInlineContent.spaceWidth(font) + spacing + words
        let interval: CGFloat
        switch s[.tabSize] {
        case .multiplier(let n): interval = CGFloat(n) * space
        case .number(let px): interval = CGFloat(px)
        default: interval = 8 * space
        }
        let out = NSMutableAttributedString()
        for (i, piece) in text.split(separator: "\t", omittingEmptySubsequences: false).enumerated() {
            if i > 0 {
                let x = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(out), nil, nil, nil))
                var next = interval > 0 ? (floor(x / interval) + 1) * interval : x
                if interval > 0, next - x < space / 2 { next += interval }
                var t = a
                t[.kern] = next - x - NNInlineContent.spaceWidth(font)
                out.append(NSAttributedString(string: " ", attributes: t))
            }
            out.append(spaced(String(piece)))
        }
        return out
    }

    /// The marker of a list item `el` with computed style `item`, ordinal `ordinal` and `::marker` style `marker`: its
    /// `content` (CSS Lists 3 §3.2: strings, counters from the item's counters `counters`, else the list-item counter at
    /// `ordinal`; `none`: no marker), or with `normal` the list-style-type's.
    static func content(item: NNComputedStyle, marker: NNComputedStyle, ordinal: Int, element el: NNElement, counters: [NNCounter]? = nil) -> Content? {
        switch marker[.content] {
        case .keyword("none"): return nil
        case .keyword("normal"): break
        case let c:
            let list = counters ?? [NNCounter(name: "list-item", creator: ObjectIdentifier(el), creatorParent: nil, value: ordinal)]
            // an image alone is the marker's image (with text around it, the text: one box per marker)
            if NNGeneratedContent.hasImages(c), case .image(let u)? = NNGeneratedContent.segments(c, element: el, style: marker, counters: list).first,
               NNGeneratedContent.segments(c, element: el, style: marker, counters: list).count == 1 {
                return Content(text: "", image: true, url: u)
            }
            let text = NNGeneratedContent.text(c, element: el, style: marker, counters: list)
            return text.isEmpty ? nil : Content(text: text)
        }
        // list-style-image (§3.3) instead of the counter style
        if case .list(let l) = marker[.listStyleImage], l.contains(where: { if case .object = $0 { return true }; return false }) {
            return Content(text: "", image: true)
        }
        guard case .keyword(let type) = item[.listStyleType], type != "none" else { return nil }
        if let text = unquote(type) { return Content(text: text) }
        switch type {
        case "disc": return Content(text: "\u{2022} ", shape: .disc)
        case "circle": return Content(text: "\u{25E6} ", shape: .circle)
        case "square": return Content(text: "\u{25AA} ", shape: .square)
        case "disclosure-closed": return Content(text: "\u{25B8} ", shape: .disclosureClosed)
        case "disclosure-open": return Content(text: "\u{25BE} ", shape: .disclosureOpen)
        default: return Content(text: NNCounterStyle.marker(type, ordinal)) // prefix, the counter, suffix
        }
    }

    /// A counter value in a counter style (Style/NNCounterStyle: predefined or the page's @counter-style; an unknown
    /// style is decimal).
    static func counter(_ type: String, _ n: Int) -> String { NNCounterStyle.text(type, n) }

    /// A string the converter kept JSON-quoted (`"\"→ \""`), else nil (a counter style name).
    static func unquote(_ k: String) -> String? {
        guard k.hasPrefix("\""), let data = k.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)) as? String
    }

    /// Ordinals of the list items among `items` (a list container's layout children): `<ol start>` (default 1, or the
    /// item count when `reversed`), counting down when `reversed`, `<li value>` restarting the count. nil for children
    /// that are not list items.
    static func ordinals(list: NNElement, items: [NNElement]) -> [Int?] {
        let isItem = { (e: NNElement) in !e.isText && e.style?.listItem == true }
        var numbers = ordinals(list: list, values: items.filter(isItem).map { $0.props["value"] }).makeIterator()
        return items.map { isItem($0) ? numbers.next() : nil }
    }

    static func isList(_ el: NNElement) -> Bool { el.tag == "ol" || el.tag == "ul" || el.tag == "menu" }

    /// A list item's list owner (HTML §4.4.8, as Blink numbers items): its nearest ancestor `ol`/`ul`/`menu`, none past
    /// an element with style containment (CSS Contain 2 §3.3).
    static func owner(of item: NNElement) -> NNElement? {
        var p = item.styleParentElement
        while let cur = p {
            if isList(cur) { return cur }
            if cur.style?.styleContained == true { return nil }
            p = cur.styleParentElement
        }
        return nil
    }

    /// The number of list items a list owns (a reversed list counts down from it).
    static func ownedItems(_ list: NNElement) -> Int {
        list.styleChildElements.reduce(0) { n, c in
            guard let cs = c.style, cs.display != "none" else { return n }
            return n + (cs.listItem ? 1 : 0) + (isList(c) || cs.styleContained ? 0 : ownedItems(c))
        }
    }

    /// The first ordinal of a list with `items` list items (`<ol start>`, else 1, or the item count when `reversed`) and
    /// whether it counts down.
    static func start(list: NNElement, items: Int) -> (start: Int, reversed: Bool) {
        let ol = list.tag == "ol"
        let r = list.props["reversed"]
        let reversed = ol && r != nil && r != .null && r != .undefined && r?.bool != false
        return ((ol ? Self.int(list.props["start"]) : nil) ?? (reversed ? items : 1), reversed)
    }

    /// Ordinals of list items whose `value` attributes are `values` (nil: none), in order.
    static func ordinals(list: NNElement, values: [NNValue?]) -> [Int] {
        var (next, reversed) = start(list: list, items: values.count)
        return values.map { value in
            if let v = Self.int(value) { next = v }
            defer { next += reversed ? -1 : 1 }
            return NNCounters.clamp(next) // 32-bit, as counters (Chrome saturates)
        }
    }

    static func int(_ v: NNValue?) -> Int? { NNCounters.htmlInteger(v) }
}

extension NNDocument {
    /// Resolves a list item's `::marker` style (the item's rules with the marker state) while it shows a marker;
    /// true when it changed.
    func resolveMarkerStyle(_ el: NNElement, rules: NNRuleSet, style s: NNComputedStyle, containers: NNContainers) -> Bool {
        var marker: NNComputedStyle?
        if s.listItem, s[.listStyleType] != .keyword("none") || s[.listStyleImage] != .keyword("none") || rules.generates.contains(.marker) {
            marker = NNStyleResolver.compute(rules, table: styles, env: env, state: el.styleState, node: el, parent: s,
                                             containers: containers, pseudo: .marker) // its entries only (as ::before's)
        }
        guard marker != el.markerStyle else { return false }
        el.markerStyle = marker
        return true
    }

    /// The ordinals of the list items among a container's layout children (`<ol start reversed>`, `<li value>`); an item
    /// whose ordinal changed is synced again (its marker text).
    func numberListItems(_ list: NNElement, _ children: [NNElement]) {
        // only lists that show markers (Tailwind's preflight makes most lists `list-style: none`); every item still counts.
        // A document that uses counters numbers them with the list-item counter (NNCounters)
        guard !usesCounters, children.contains(where: { $0.markerStyle != nil }) else { return }
        for (child, ordinal) in zip(children, NNListMarker.ordinals(list: list, items: children)) where ordinal != nil && child.listOrdinal != ordinal {
            child.listOrdinal = ordinal
            child.box?.needsSync = true
            child.box?.textDirty = true
        }
    }

    /// The marker of an inline list item for its line (NNInlineContent.inlineMarker), set on the contexts of documents
    /// that have one.
    func setInlineMarkers(_ content: inout NNInlineContent) {
        guard usesInlineListItems else { return }
        content.inlineMarker = { [unowned self] el in el.style.flatMap { self.markerContent(el, $0) } }
    }

    private func markerContent(_ el: NNElement, _ s: NNComputedStyle) -> (NNListMarker.Content, NNComputedStyle)? {
        guard s.listItem, let marker = el.markerStyle,
              var content = NNListMarker.content(item: s, marker: marker, ordinal: el.listOrdinal ?? 1, element: el, counters: el.markerCounters) else { return nil }
        if content.shape == nil, let mode = marker[.textTransform].keyword, mode != "none" { // the UA's ::marker has none
            content.text = NNInlineContent.transform(content.text, mode, previous: nil)
        }
        return (content, marker)
    }

    /// The item shows an `inside` marker (text or image): its first line is inline content even when that is one
    /// inline-block (not the lone-atomic block path: the marker sits beside it, `1. [X]`; marker-font-variant-numeric-default).
    func hasInsideMarker(_ el: NNElement) -> Bool {
        guard let s = el.style, s.listItem, s[.listStylePosition] == .keyword("inside") else { return false }
        return markerContent(el, s) != nil
    }

    /// The block's first line is inline content even when that is one inline-block: an `inside` marker sits beside it,
    /// or a text-indent moves it (CSS Text 3 §8.1: the lone-atomic block path has no indent; text-indent-percentage-003).
    func keepsFirstLine(_ el: NNElement) -> Bool {
        if let v = el.style?[.textIndent], v != .number(0), v != .percent(0) { return true }
        return hasInsideMarker(el)
    }

    /// An `inside` marker: at the start of the item's first line (a shape is followed by 1em, Chrome's UA margin).
    func insideMarker(_ el: NNElement, _ s: NNComputedStyle) -> (content: NNListMarker.Content, style: NNComputedStyle)? {
        guard s[.listStylePosition] == .keyword("inside"), let (content, marker) = markerContent(el, s), !content.image else { return nil }
        return (content, marker)
    }

    /// The image of a marker (`list-style-image`, a `content` image) as a layer source: the content's url, else the
    /// list-style-image's first layer.
    private func markerImageSource(_ content: NNListMarker.Content, _ marker: NNComputedStyle) -> String? {
        guard let u = content.url else { return NNBackgroundImages.sources(marker, .listStyleImage, resolve: resolveAsset)[0] }
        return u.hasPrefix("data:") ? u : resolveAsset(u)?.absoluteString
    }

    /// An inside image marker: an anonymous inline `<img>` of the item (Blink's LayoutListMarkerImage at its natural
    /// size), kept while the image stays the same.
    private func markerImage(_ el: NNElement, _ marker: NNComputedStyle, source: String, isContent: Bool) -> NNElement {
        let img = el.markerImage?.props["src"]?.string == source ? el.markerImage! : {
            let e = NNElement(id: allocateNativeId(), tag: "img", props: ["src": .string(source)], text: nil)
            e.parent = el
            el.markerImage = e
            return e
        }()
        var s = NNStyleResolver.compute(NNRuleSet(entries: [], dependency: [], unknownClasses: []), table: styles, env: env, node: img, parent: marker)
        s[.display] = .keyword("inline-block") // an atomic inline, as the UA's img
        sizeContentImage(&s, img) { [weak self, weak el] in
            guard let self, let el else { return }
            el.box?.textDirty = true
            self.textOwner(of: el)?.textDirty = true
            self.markNeedsSync(el)
            self.setNeedsFlush()
        }
        if !isContent { s[.marginRight] = .number(7) } // a list-style-image: kCMarkerPaddingPx after it (Blink InlineMarginsForInside)
        if img.style != s { img.style = s; restyled.insert(ObjectIdentifier(img)); img.box?.needsSync = true }
        return img
    }

    /// The item's first line (its own text or its first run of inline content): an inside marker starts it, an
    /// outside marker's font makes it at least as tall above the baseline (Blink pushes the content down for a taller
    /// marker; an image marker by its height). An item starting with a block child does neither.
    func addMarker(_ el: NNElement, _ s: NNComputedStyle, to content: inout NNInlineContent) {
        guard let (marker, style) = markerContent(el, s) else { el.markerImage = nil; return }
        if s[.listStylePosition] == .keyword("inside") {
            if marker.image {
                if let source = markerImageSource(marker, style) { content.append(markerImage(el, style, source: source, isContent: marker.url != nil)) }
            } else { content.appendMarker(marker, style: style) }
        } else {
            content.reserveOutsideMarker(style: style)
            // an image stands on the baseline: the line is at least as tall above it (once it is read: then laid out again)
            if marker.image, let source = markerImageSource(marker, style) {
                if let picture = NNBackgroundImage.cached(source) {
                    let d = CGFloat(Int(fonts.font(for: style).cssAscent) / 2)
                    content.reserveOutsideMarker(height: picture.natural.concrete(area: CGSize(width: d, height: d)).height)
                } else {
                    NNBackgroundImage.load(source) { [weak self, weak el] in
                        guard let self, let el else { return }
                        el.box?.textDirty = true
                        self.textOwner(of: el)?.textDirty = true
                        self.markNeedsSync(el)
                        self.setNeedsFlush()
                    }
                }
            }
        }
    }

    /// An `outside` marker: a view of the item's box, placed on its first line by NNBox.applyLayout.
    func syncMarker(_ el: NNElement, _ box: NNBox, _ s: NNComputedStyle) {
        guard s[.listStylePosition] != .keyword("inside"), let (content, marker) = markerContent(el, s), box.kind != .hosted, box.kind != .image else {
            box.marker = nil
            return
        }
        let font = fonts.font(for: marker)
        let hidden = marker[.visibility].keyword == "hidden"
        let color = hidden ? UIColor.clear : marker.colorMatrix.apply(marker[.textFillColor].color ?? marker.color).uiColor // -webkit-text-fill-color too
        var image: NNMarkerView.Image?
        if content.image {
            var m = marker // a content image is laid out as the list-style-image is
            if let u = content.url { m[.listStyleImage] = .list([.object(["type": .keyword("url"), "url": .keyword(u)])]) }
            image = (style: m, sources: markerImageSource(content, marker).map { [0: $0] } ?? [:])
        }
        // the item's direction places it (right of an rtl item's box); the ::marker's own orders its text (`isolated`)
        if let view = box.marker { view.update(content: content, font: font, color: color, image: image, rtl: s.isRTL, style: marker) }
        else { box.marker = NNMarkerView(content: content, font: font, color: color, image: image, rtl: s.isRTL, style: marker) }
    }
}

/// An `outside` marker: its text drawn left of the list item's border box (right of an rtl item's; NNBox.applyLayout).
final class NNMarkerView: UIView {
    private(set) var content: NNListMarker.Content
    private(set) var line: CTLine
    /// The lines after a preserved line feed in the marker's text, `lineHeight` apart.
    private var moreLines: [CTLine] = []
    /// Where each line's glyphs start: an rtl line's trailing white space hangs left of its origin (CoreText draws it at
    /// a negative x), so the line moves right by it and ends at the marker's end, as Blink's rtl marker box (" .2").
    private var lineShifts: [CGFloat] = []
    private var lineHeight: CGFloat = 0
    private var color: UIColor = .black
    /// Ascent and descent of the marker's font, and the text's (or shape's) width.
    private(set) var ascent: CGFloat = 0, descent: CGFloat = 0, width: CGFloat = 0
    /// Where the marker starts relative to the item's border box (negative: to its left).
    private(set) var inlineStart: CGFloat = 0
    /// Shapes: the square's side and its top below the ascent line.
    private var side: CGFloat = 0, shapeTop: CGFloat = 0
    /// Where the item's layout last put the baseline: new text keeps it (a virtual row that did not move is not laid out again).
    private var baseline: CGFloat?
    /// `list-style-image`: the marker's style and its `url()` source, and the layer the image is laid out in (as a
    /// background layer: NNBackgroundImages) at its natural size, else Blink's default (half the font's ascent, square),
    /// its bottom on the baseline and its end 7 px before the item's border box (kCMarkerPaddingPx).
    typealias Image = (style: NNComputedStyle, sources: [Int: String])
    private var image: Image?
    private var imageLayer: CALayer?
    private var font: UIFont?

    /// The item's direction: an rtl item's marker is right of its box (the text's order is the `::marker`'s: `isolated`).
    private var rtl = false
    private var style: NNComputedStyle?

    init(content: NNListMarker.Content, font: UIFont, color: UIColor, image: Image? = nil, rtl: Bool = false, style: NNComputedStyle? = nil) {
        self.content = content
        line = CTLineCreateWithAttributedString(NSAttributedString(string: content.text))
        super.init(frame: .zero)
        isOpaque = false
        isUserInteractionEnabled = false
        contentMode = .redraw
        update(content: content, font: font, color: color, image: image, rtl: rtl, style: style)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// `style`: the ::marker's (letter-spacing, tab-size of its text).
    func update(content: NNListMarker.Content, font: UIFont, color: UIColor, image: Image? = nil, rtl: Bool = false, style: NNComputedStyle? = nil) {
        self.content = content
        self.style = style
        self.rtl = rtl
        self.color = color
        self.font = font
        self.image = image
        if let image {
            let source = image.sources[0]
            let picture = source.flatMap(NNBackgroundImage.cached)
            if let source, picture == nil {
                NNBackgroundImage.load(source) { [weak self] in
                    guard let self, let font = self.font else { return }
                    self.update(content: self.content, font: font, color: self.color, image: self.image, rtl: self.rtl, style: self.style)
                }
            }
            let d = CGFloat(Int(font.cssAscent) / 2)
            let size = picture?.natural.concrete(area: CGSize(width: d, height: d)) ?? CGSize(width: d, height: d) // a 1em square default (CSS Lists 3 §3.1)
            if imageLayer == nil { let l = CALayer(); layer.addSublayer(l); imageLayer = l }
            ascent = size.height
            descent = 0
            side = size.height
            width = size.width
            inlineStart = -(size.width + (content.url == nil ? 7 : 0)) // a content image ends at the border box, as text does
            setNeedsLayout()
            if let baseline { place(baseline: baseline) }
            return
        }
        imageLayer?.removeFromSuperlayer()
        imageLayer = nil
        // a preserved line feed (the UA's `::marker { white-space: pre }`) starts another line below (`1\a 2`)
        let pieces = content.shape == nil ? content.text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init) : [content.text]
        let made = pieces.map { piece in
            NNListMarker.line(NNListMarker.outsideText(style.map { NNListMarker.isolated(piece, style: $0) } ?? NNListMarker.isolated(piece, rtl: rtl),
                                                       font: font, color: color, style: content.shape == nil ? style : nil), rtl: style?.isRTL ?? rtl)
        }
        line = made[0]
        moreLines = Array(made.dropFirst())
        lineShifts = made.map { content.shape == nil && (style?.isRTL ?? rtl) ? NNMarkerView.hang($0) : 0 }
        lineHeight = font.cssAscent + font.cssDescent + font.cssLineGap
        ascent = font.cssAscentExact
        descent = font.cssDescentExact
        if let shape = content.shape {
            let m = NNListMarker.symbolMetrics(shape, font)
            side = m.side
            shapeTop = m.top
            width = m.side
            inlineStart = -m.start
        } else {
            width = ([line] + moreLines).map { CGFloat(CTLineGetTypographicBounds($0, nil, nil, nil)) }.max() ?? 0
            inlineStart = -width // a counter or string ends where the content starts
        }
        setNeedsDisplay()
        if let baseline { place(baseline: baseline) }
    }

    /// How far left of its origin an rtl line draws: its trailing white space hangs there (UAX #9 L1). Read from the
    /// glyphs: CTLineGetTrailingWhitespaceWidth counts one space of `  b  ` between the isolate's controls, where both
    /// are drawn left of the origin (list-style-type-string-007's `"  XX Xp pp  "`).
    static func hang(_ line: CTLine) -> CGFloat {
        var minX: CGFloat = 0
        for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
            let n = CTRunGetGlyphCount(run)
            guard n > 0 else { continue }
            var pos = [CGPoint](repeating: .zero, count: n)
            CTRunGetPositions(run, CFRange(location: 0, length: 0), &pos)
            minX = min(minX, pos.map(\.x).min() ?? 0)
        }
        return -minX
    }

    /// Where a text marker's text starts in its pixel-aligned view (`place`).
    private var textOffset = CGPoint.zero

    /// The item's border box width (an rtl item's marker is right of it, `inlineStart` mirrored about the box).
    private var boxWidth: CGFloat = 0

    /// Places the marker with its baseline at `baseline` and its start at `inlineStart` (the item's box coordinates; an
    /// rtl item's, `boxWidth` wide: mirrored, right of its border box, as Chrome).
    func place(baseline: CGFloat, boxWidth: CGFloat? = nil) {
        self.baseline = baseline
        if let boxWidth { self.boxWidth = boxWidth }
        let x = rtl ? self.boxWidth - inlineStart - (content.shape != nil && image == nil ? side : width) : inlineStart
        var f = image != nil ? CGRect(x: x, y: baseline - side, width: width, height: side)
            : content.shape != nil
            ? CGRect(x: x, y: baseline - ascent.rounded() + shapeTop, width: side, height: side)
            : CGRect(x: x, y: baseline - ascent, width: ceil(width) + 1, height: ceil(ascent + descent + CGFloat(moreLines.count) * lineHeight))
        // a text marker's view on the device pixel grid, its text drawn at the remainder: a layer at a fractional
        // origin is resampled (blurred glyphs; a fractional ascender puts every counter there)
        var offset = CGPoint.zero
        if image == nil, content.shape == nil {
            let s = traitCollection.displayScale > 0 ? traitCollection.displayScale : CGFloat(NNYoga.scale)
            let o = CGPoint(x: floor(f.minX * s) / s, y: floor(f.minY * s) / s)
            offset = CGPoint(x: f.minX - o.x, y: f.minY - o.y)
            f.origin = o // (its frame already has a point to spare: `ceil(width) + 1`)
        }
        if offset != textOffset { textOffset = offset; setNeedsDisplay() }
        if frame != f { frame = f }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let imageLayer, let image else { return }
        imageLayer.frame = bounds
        NNBackgroundImages.layout(imageLayer, image.style, size: bounds.size, matrix: image.style.colorMatrix, sources: image.sources, view: self,
                                  props: .listStyleImage)
    }

    override func draw(_ rect: CGRect) {
        guard image == nil, let ctx = UIGraphicsGetCurrentContext() else { return }
        if let shape = content.shape { // Chrome's ListMarkerPainter: filled ellipse, 1 px stroked ellipse, filled square
            let r = bounds
            switch shape {
            case .disc: ctx.setFillColor(color.cgColor); ctx.fillEllipse(in: r)
            case .circle: ctx.setStrokeColor(color.cgColor); ctx.setLineWidth(1); ctx.strokeEllipse(in: r.insetBy(dx: 0.5, dy: 0.5))
            case .square: ctx.setFillColor(color.cgColor); ctx.fill(r)
            case .disclosureClosed, .disclosureOpen:
                ctx.setFillColor(color.cgColor)
                ctx.addLines(between: (shape.polygon ?? []).map { CGPoint(x: r.minX + $0.x * r.width, y: r.minY + $0.y * r.height) })
                ctx.closePath()
                ctx.fillPath()
            }
            return
        }
        ctx.saveGState()
        ctx.textMatrix = .identity
        ctx.translateBy(x: textOffset.x, y: textOffset.y + ascent)
        ctx.scaleBy(x: 1, y: -1)
        ctx.textPosition = CGPoint(x: lineShifts.first ?? 0, y: 0)
        CTLineDraw(line, ctx)
        for (i, more) in moreLines.enumerated() {
            ctx.textPosition = CGPoint(x: i + 1 < lineShifts.count ? lineShifts[i + 1] : 0, y: -CGFloat(i + 1) * lineHeight)
            CTLineDraw(more, ctx)
        }
        ctx.restoreGState()
    }
}

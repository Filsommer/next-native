// One inline formatting context laid out by TextKit 1: the same layout manager measures (Yoga), draws,
// paints inline-box backgrounds ("chips", e.g. `<code class="rounded bg-black/[.06] px-1.5">`) and hit-tests runs.
// Text decorations are drawn here too (style, thickness, offset), as TextKit only knows a few underline patterns.

import UIKit

extension NSAttributedString.Key {
    /// Id of the innermost inline element a character belongs to (hit testing; never `.link`, which paints blue).
    static let nnElement = NSAttributedString.Key("nnElement")
    /// CSS `line-height` in px of the run's element (absent = `normal`).
    static let nnLineHeight = NSAttributedString.Key("nnLineHeight")
    /// The first available font of a run with a set line height, or that another family of its font-family list draws
    /// (NNFonts.segments): its line box metrics (CSS Fonts 4 §5; the Kotlin twin's Run.above/below), whatever font
    /// TextKit substitutes for its glyphs.
    static let nnLineFont = NSAttributedString.Key("nnLineFont")
    /// NNTextDecoration of an underline / line-through (with `.underlineStyle` / `.strikethroughStyle` set so that
    /// TextKit asks the layout manager to draw it).
    static let nnUnderline = NSAttributedString.Key("nnUnderline")
    static let nnStrike = NSAttributedString.Key("nnStrike")
    /// NNTextDecoration of an overline (TextKit has none: NNTextLayout draws it per line fragment).
    static let nnOverline = NSAttributedString.Key("nnOverline")
    /// Set on runs with `text-decoration-skip-ink: none` (absent: `auto`, underlines and overlines skip the glyphs' ink).
    static let nnInkThrough = NSAttributedString.Key("nnInkThrough")
    /// [NSShadow] of a run's text-shadows (CSS order: the first on top), drawn by NNTextLayout.drawShadows.
    static let nnShadows = NSAttributedString.Key("nnShadows")
    /// How far `vertical-align` raised the run's baseline (CSS px, up): its line box makes room for it. The glyphs are
    /// moved by `.baselineOffset` (which also holds painted-only `position: relative` offsets).
    static let nnBaselineShift = NSAttributedString.Key("nnBaselineShift")
    /// The horizontal `position: relative` offsets of the inline boxes around a run (CSS 2 §9.4.3: right positive): its
    /// glyphs and decoration lines are painted that far over (NNLayoutManager), its line box keeps them where they were.
    static let nnShiftX = NSAttributedString.Key("nnShiftX")
    /// How far an emoji's glyphs are painted raised (CSS px, up; NNFonts.linearEmojiFace): its line box keeps them.
    static let nnRaise = NSAttributedString.Key("nnRaise")
    /// The kern an emoji's cluster carries for its fractional advance (CSS px; NNFonts.linearEmojiFace's pad).
    static let nnEmojiPad = NSAttributedString.Key("nnEmojiPad")
    /// The part of a character's kern that is an inline box's margin, border and padding (NNInlineContent.addBoxSpace):
    /// no decoration line is drawn over it.
    static let nnBoxSpace = NSAttributedString.Key("nnBoxSpace")
    /// The part of a character's `nnBoxSpace` that is the margin, border and padding before the next inline box(es)
    /// starting after it (not the box ending there: its background and border end before it).
    static let nnBoxLead = NSAttributedString.Key("nnBoxLead")
    /// NNTextMarks.Ruby over a ruby base's characters (the `<rt>` text drawn centered above them).
    static let nnRuby = NSAttributedString.Key("nnRuby")
    /// NNTextMarks.Emphasis of the characters a `text-emphasis-style` marks.
    static let nnEmphasis = NSAttributedString.Key("nnEmphasis")
    /// The placeholder of an atomic inline (NNTextLayout.Atomic): U+FFFC kerned to its margin box's width.
    static let nnAtomic = NSAttributedString.Key("nnAtomic")
    /// `line-break: strict | normal | loose` of a run (CSS Text 3 §5.3; absent: auto or anywhere): NNTextLayout takes its
    /// break opportunities from ICU's tailored rules (`tailoredBreaks`).
    static let nnLineBreak = NSAttributedString.Key("nnLineBreak")
    /// The sides a `<br>`'s `clear` clears (on its U+2028; 1 left, 2 right, 3 both): the line after it starts below the
    /// floats met before it on those sides (NNTextContainer.cleared).
    static let nnClear = NSAttributedString.Key("nnClear")
    /// A run's own line breaking where it differs from the block's (CSS Text 3 §5: `word-break` and `line-break` apply to
    /// the text of inline boxes too; NNTextLayout.BreakMode's raw value): `fixBreakAll` takes the opportunity after each
    /// of its characters by it (Lines.mixedBreaks).
    static let nnWordBreak = NSAttributedString.Key("nnWordBreak")
    /// Set on runs whose own `white-space` does not wrap (nowrap, pre, `text-wrap-mode: nowrap`) in a block that does
    /// (CSS Text 3 §5.1): no soft wrap opportunity between two of their characters (`noWrapAt`; their spaces are
    /// no-break spaces already, NNInlineContent.appendText). Its value is the outermost no-wrap inline element around the
    /// run (its id, 0: the block): between two of the same the text does not wrap.
    static let nnNoWrap = NSAttributedString.Key("nnNoWrap")
    /// Set on runs TextKit may hyphenate automatically: their own `hyphens` is `auto` (CSS Text 3 §6.1: it applies to
    /// the text of inline boxes too) and their content language is known (§5.4 / §6.1: hyphenation needs the language,
    /// Blink does not hyphenate text without `lang`). The paragraph's hyphenationFactor is 1 when any run has it.
    static let nnHyphenate = NSAttributedString.Key("nnHyphenate")
    /// A run's own `overflow-wrap` in a block whose own is normal (CSS Text 3 §5.5: it applies to the text of inline boxes
    /// too): 2 anywhere (and word-break: break-word; min-content breaks there), 1 break-word. A word too long for its line
    /// breaks after one of its characters (a grapheme boundary) where nothing else fits (Lines.wrapRuns,
    /// `fixOverlongWords`). The Kotlin twin's overflowWrapAt.
    static let nnOverflowWrap = NSAttributedString.Key("nnOverflowWrap")
    /// Set on runs whose own `white-space` preserves spaces (pre, pre-wrap, break-spaces): not collapsible, a forced break
    /// does not remove them at a line's end (CSS Text 3 §4.1.3; NNTextLayout.lastShown).
    static let nnPreserved = NSAttributedString.Key("nnPreserved")
    /// A run's own `text-justify` where it is not the block's (CSS Text 3 §6.4: inherited, it applies to the text of inline
    /// boxes too): `opportunity`. The Kotlin twin's justifyAt.
    static let nnJustify = NSAttributedString.Key("nnJustify")
    /// The text-autospace kerned after a character (its part of the kern, pt), for the first line's restyle.
    static let nnAutospace = NSAttributedString.Key("nnAutospace")
}

/// Text drawn over (or under) the glyphs, outside the line's text: ruby annotations and emphasis marks. Each is one
/// CoreText line, centered on its base, its baseline from the base's ascent (descent) edge: Blink places a ruby
/// annotation's box and an emphasis mark there, and the line box grows to hold them (NNTextLayout's line fragments).
enum NNTextMarks {
    final class Mark: NSObject {
        let line: CTLine
        let width: CGFloat, ascent: CGFloat, descent: CGFloat
        init(_ text: NSAttributedString) {
            line = CTLineCreateWithAttributedString(text)
            var a: CGFloat = 0, d: CGFloat = 0
            width = CGFloat(CTLineGetTypographicBounds(line, &a, &d, nil))
            ascent = a.rounded(); descent = d.rounded()
        }
        /// The line box height it adds above (or below) the base's ascent (descent).
        var height: CGFloat { ascent + descent }
        func draw(centerX: CGFloat, baseline: CGFloat, in ctx: CGContext) {
            ctx.saveGState()
            ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1) // UIKit's flipped context
            ctx.textPosition = CGPoint(x: centerX - width / 2, y: baseline)
            CTLineDraw(line, ctx)
            ctx.restoreGState()
        }
    }
    /// A ruby annotation (`<rt>`): its text, above the base. `ascent`, `descent`: the base element's font's (rounded;
    /// not a fallback font's that draws some of its characters, which TextKit sets on them).
    final class Ruby: NSObject {
        let mark: Mark, ascent: CGFloat
        init(_ m: Mark, base: UIFont) { mark = m; ascent = base.cssAscent }
    }
    /// An emphasis mark: the mark at half the text's font size, in its color, over (or under) each character.
    final class Emphasis: NSObject {
        let mark: Mark, under: Bool, ascent: CGFloat, descent: CGFloat
        init(_ m: Mark, under: Bool, base: UIFont) {
            mark = m; self.under = under; ascent = base.cssAscent; descent = base.cssDescent
        }
    }

    /// The mark's text: CoreText reads its own color key, not UIKit's.
    static func text(_ s: String, font: UIFont, color: UIColor) -> NSAttributedString {
        NSAttributedString(string: s, attributes: [.font: font, NSAttributedString.Key(kCTForegroundColorAttributeName as String): color.cgColor])
    }

    /// Whether a character takes an emphasis mark: not a separator, control, format character or punctuation (CSS Text
    /// Decoration 3 §3.1).
    static func takesMark(_ c: Unicode.Scalar) -> Bool {
        switch c.properties.generalCategory {
        case .spaceSeparator, .lineSeparator, .paragraphSeparator, .control, .format, .connectorPunctuation, .dashPunctuation,
             .openPunctuation, .closePunctuation, .initialPunctuation, .finalPunctuation, .otherPunctuation: return false
        default: return true
        }
    }
}

/// One CSS text decoration line: color, `text-decoration-style`, thickness and underline offset (nil = from font).
struct NNTextDecoration {
    var color: UIColor
    var style: String
    var thickness: CGFloat?
    var offset: CGFloat?
    /// How far the decorating box's baseline is raised (vertical-align, relative position): its line stays there under
    /// raised or lowered descendants (CSS Text Decoration 3 §2.1: `<sup>` inside an underlined box).
    var shift: CGFloat = 0
    /// The decorating box's font size: an `auto` thickness is a tenth of it on every run the line crosses, so one line
    /// stays uniform over smaller or larger descendants (CSS Text Decoration 4 §2.2: the decorating box's font).
    var fontSize: CGFloat? = nil
    /// The decorating inline box's first character (its own line, not a block's): a wavy line's waves start at that box's
    /// start on each line, a block's at its content box's start (nil), so the wave runs on unbroken across the runs and
    /// elements under it (CSS Text Decoration 4 §2.1, Blink's continuous phase).
    var from: Int? = nil
    /// `text-underline-position` (CSS Text Decoration 4 §3.2) of the decorating box: `auto`, `from-font` or `under`
    /// (`underlineTop`).
    var position = "auto"
    /// `text-decoration-thickness: from-font`: the font's underline thickness (`lineThickness`).
    var fromFont = false

    /// An underline's top edge from the alphabetic baseline in `font`, `t` thick, as Blink's ComputeUnderlineOffset (its
    /// offsets are from the text top: Chrome 157 measured on 7 faces at 16 and 40 px):
    /// - `auto`: a gap of max(1, ⌈t/2⌉), or a set text-underline-offset (CSS Text Decoration 4 §3.3) rounded
    /// - `from-font`: the font's underline position (its top edge; OpenType post.underlinePosition) plus the offset,
    ///   rounded (`auto` when the font has none)
    /// - `under`: the bottom of the content area (descent) plus the offset, floored, + 1 (Blink's "under" edge;
    ///   Chrome's em box makes Helvetica and Courier 1 or 2 px higher)
    func underlineTop(_ font: UIFont, _ t: CGFloat) -> CGFloat {
        switch position {
        case "from-font" where CTFontGetUnderlinePosition(font) != 0: return (-CTFontGetUnderlinePosition(font) + (offset ?? 0)).rounded()
        case "under": return floor(font.cssAscentExact + CTFontGetDescent(font) + (offset ?? 0)) - font.cssAscent + 1
        default: return offset.map { $0.rounded() } ?? max(1, ceil(t / 2))
        }
    }

    /// A wavy line `t` thick: Blink's waves (MakeWave): one cubic every `length` px, its control points `control` px off
    /// the axis (the first one down), the thickness at least 1.
    static func wave(_ t: CGFloat) -> (length: CGFloat, control: CGFloat) {
        let c = max(1, t)
        return (1 + 2 * (2 * c + 0.5).rounded(), 0.5 + (3 * c + 0.5).rounded())
    }

    /// The line's thickness in whole px over a run in `font`: an explicit length rounded, `auto` a tenth of the
    /// decorating box's font size (the run's when unknown) floored, `from-font` the font's underline thickness (OpenType
    /// post.underlineThickness) floored (`auto` without one), at least 1 px (Chrome 157 at DPR 1, 2 and 3: 1.5px is
    /// 2 px, 1.2px 1, auto at 16 px 1, at 20 px 2; from-font on 6 faces at 16, 40, 64 px).
    func lineThickness(_ font: UIFont) -> CGFloat {
        if fromFont, CTFontGetUnderlineThickness(font) > 0 { return max(1, floor(CTFontGetUnderlineThickness(font))) }
        return max(1, thickness.map { $0.rounded() } ?? floor((fontSize ?? font.pointSize) / 10))
    }

    /// The dots or dashes of a dotted or dashed line `length` long and `t` thick, drawn `scale` device px per CSS px, as
    /// Blink strokes them (StyledStrokeData, measured on Chrome 157's captures at DPR 1, 2 and 3): square dots t wide with a
    /// nominal gap t; dashes 3t with a nominal gap 2t below 3 device px of thickness, 2t with a gap t from 3 (Chrome
    /// paints in device px, zoom for DSF: a 1 px line at DPR 3 has 2t dashes); then fitted so the line starts and ends with
    /// a whole dot or dash (SelectBestDashGap). nil: a dashed line no longer than two dashes is solid. The Kotlin twin:
    /// text/NNDashes.kt (all in device px there).
    static func dashes(_ style: String, length: CGFloat, t: CGFloat, scale: CGFloat) -> (on: CGFloat, gap: CGFloat)? {
        let thick = t * scale >= 3
        let on = style == "dotted" ? t : t * (thick ? 2 : 3), nominal = style == "dotted" ? t : t * (thick ? 1 : 2)
        if style == "dashed", length <= 2 * on { return nil }
        if length < 2 * on { return (on, length) }
        let fewest = floor((length + nominal) / (on + nominal)), most = fewest + 1
        let wide = fewest > 1 ? (length - fewest * on) / (fewest - 1) : .infinity, narrow = (length - most * on) / (most - 1)
        return (on, narrow <= 0 || abs(wide - nominal) < abs(narrow - nominal) ? wide : narrow)
    }
}

final class NNTextLayout: NSObject, NSLayoutManagerDelegate {
    /// The block container's font and line height (nil = `normal`).
    struct Strut { let font: UIFont; let lineHeight: CGFloat? }

    /// ::first-line (CSS Pseudo 4 §2.2): the text with every run as the first line styles it, and the first line's strut.
    /// At each width the first line breaks as it would with that style throughout; its characters then take it.
    struct FirstLine { let text: NSMutableAttributedString; let strut: Strut; var background: UIColor? = nil
        /// the first line's ellipsis style: the block as ::first-line styles it (`Lines.ellipsisStyle`)
        var ellipsisStyle: [NSAttributedString.Key: Any]? = nil }
    /// The ::first-line's background color (DOM tests).
    var firstLineBackground: UIColor? { firstLine?.background }

    /// Line breaking of the block: `maxLines` (line-clamp, 0 = none) end with an ellipsis; `wraps` is false for nowrap;
    /// `balance` (text-wrap: balance) evens out the lines of a short text; `breaksAnywhere` (overflow-wrap: anywhere,
    /// word-break: break-all) lets min-content break between any two characters; `spills`: a line too long for the box
    /// runs past its end (nowrap without an ellipsis), start-aligned as CSS aligns an overflowing line. `markerAbove`:
    /// an outside list marker's ascent (with its half-leading); the first line's baseline is at least that far down, as
    /// Blink pushes a list item's content down for a taller marker (NGUnpositionedListMarker::AddToBox).
    /// `alignLast`: text-align-last as a side (`left`, `right`, `center`, `justify`; nil = auto: TextKit's, the paragraph's
    /// alignment, start for justify) for the last line and the lines before a forced break; `justify`: text-justify
    /// (`auto`, `inter-word`, `inter-character`) for a justified last line (`alignLastLines`).
    struct Lines { var wraps = true; var maxLines = 0; var balance = false; var breaksAnywhere = false; var spills = false; var markerAbove: CGFloat = 0
        var alignLast: String? = nil; var justify = "auto"
        /// A negative text-indent (CSS Text 3 §7.2): the first line starts that far before the box's start edge. TextKit
        /// has none: the container is that much wider, the later lines indented by it (headIndent), and every line moves
        /// back by it after layout (`alignLastLines`).
        var outdent: CGFloat = 0
        /// A percentage text-indent (of the containing block's width, the width the lines are laid out at) and the px
        /// it adds to (`applyPercentIndent`); 0: none.
        var indentPercent: CGFloat = 0, indentBase: CGFloat = 0
        /// The same for the other lines (`text-indent: … hanging`, CSS Text 3 §8.1).
        var restPercent: CGFloat = 0, restBase: CGFloat = 0
        var percentIndent: Bool { indentPercent != 0 || restPercent != 0 }
        /// text-align: justify: the lines but the last ones are justified by `alignLastLines` (TextKit's justification also
        /// spaces the letters of a line with few spaces apart; CSS spreads the justification opportunities only).
        var justifies = false
        /// A line-clamp's last line ends with an ellipsis though the text ends there: content of the clamp container
        /// follows (NNDocument.resolveLineClamps).
        var ellipsisAfter = false
        /// word-break: break-all: TextKit's character wrapping (its kerning), corrected by `fixBreakAll`.
        var breakAll = false
        /// word-break: keep-all (CSS Text 3 §5.2): no break between two letters (`NNInlineContent.keepsAllBetween`), in
        /// min-content and on the lines (TextKit's character wrapping corrected by `fixBreakAll`, as `tailored`).
        var keepAll = false
        /// The block's own line breaking (`BreakMode`) and whether some run's differs (`.nnWordBreak`): the opportunity
        /// after a character is by its run's (Blink sets its break iterator per item), `fixBreakAll` correcting TextKit's
        /// character wrapping to them.
        var breakMode = BreakMode.normal, mixedBreaks = false
        /// Runs under `line-break: strict | normal | loose` (`.nnLineBreak`): TextKit's character wrapping, corrected by
        /// `fixBreakAll` to the opportunities of `tailoredBreaks`.
        var tailored = false
        /// overflow-wrap: break-word (a word too long for its line breaks where it must): TextKit's breaks stand; else a
        /// word too long for its line overflows it (`fixOverlongWords`; a line TextKit hyphenated in a `.nnHyphenate`
        /// run stands).
        var breaksWords = false
        /// Some run sets its own overflow-wrap (`.nnOverflowWrap`) in a block whose lines do not break words.
        var wrapRuns = false
        /// text-wrap: pretty (`applyPretty`): the block's font size (CSS px), 0 when it does not apply.
        var pretty: CGFloat = 0
        /// text-overflow: ellipsis (CSS Overflow 3 §3.1) on lines that do not wrap: laid out unbroken as a spilling line,
        /// each line that overflows the box's end edge ends with an ellipsis (`textOverflowEllipses`).
        var ellipsis = false
        /// `text-overflow: ellipsis` on lines that wrap (CSS Overflow 3 §3.1: every line box that overflows, e.g. one
        /// unbreakable word wider than the box, WPT line-clamp-auto-010): only the drawing's cuts (textOverflowEllipses),
        /// the lines are broken and measured as any wrapping block's
        var wrapEllipsis = false
        /// The block container's colour, letter-spacing (`.kern`) and text-shadows (`.nnShadows`): its ellipses
        /// (text-overflow's and line-clamp's) are drawn in its style (its font is the strut's), not in the style of the
        /// run they cut (CSS Overflow 3 §3.1, 4 §4.1; Chrome 157). NNInlineContent.ellipsisStyle.
        var ellipsisStyle: [NSAttributedString.Key: Any] = [.foregroundColor: UIColor.black] }

    /// A text's line breaking by `word-break` / `line-break: anywhere` (CSS Text 3 §5.2–5.3), the Kotlin twin's modes.
    enum BreakMode: Int { case normal = 0, breakAll = 1, anywhere = 2, keepAll = 3
        static func of(_ s: NNComputedStyle) -> BreakMode {
            if s[.lineBreak].keyword == "anywhere" { return .anywhere }
            switch s[.wordBreak].keyword { case "break-all": return .breakAll; case "keep-all": return .keepAll; default: return .normal }
        }
    }

    /// An atomic inline on the lines (CSS 2.1 §9.2.2: an inline-block, inline-flex or inline-grid box, or a replaced
    /// element): one unbreakable box laid out on its own (NNBox.layoutAtomics) and placed where its placeholder lands,
    /// with a break opportunity before and after it as Chrome has (U+FFFC's: aaaa<b>…</b>cccc breaks on both sides).
    /// The placeholder is U+FFFC kerned to the margin box's width between two zero-width spaces. Its line box
    /// makes room for the margin box where `vertical-align` puts it: `align` (NNLineBox's values, the parent inline
    /// box's font) and `shift`, how far the inline boxes around it raise their baselines.
    final class Atomic {
        let index: Int
        let align: NNLineBox.Align
        let shift: CGFloat
        /// The `position: relative` offsets of the inline boxes around it: the box is painted that far from its place.
        var offset = CGPoint.zero
        /// The margin box's width and height, and its baseline from its top (set by `setAtomics`).
        fileprivate(set) var width: CGFloat = 0, height: CGFloat = 0, baseline: CGFloat = 0
        init(index: Int, align: NNLineBox.Align, shift: CGFloat) { self.index = index; self.align = align; self.shift = shift }

        /// How far the margin box reaches above and below the line's baseline (nil: `top`/`bottom`, aligned with the
        /// line box once the rest set it).
        var extent: (above: CGFloat, below: CGFloat)? {
            let above: CGFloat
            switch align {
            case .raise(let r): above = baseline + shift + r
            case .middle(let x): above = shift + x / 2 + height / 2
            case .textTop(let a): above = shift + a
            case .textBottom(let d): above = height + shift - d
            case .top, .bottom: return nil
            }
            return (above, height - above)
        }
    }

    /// Background of an inline element: drawn around the glyphs' content area, like a CSS inline box.
    struct Chip {
        var range: NSRange
        var color: UIColor?
        var borderColor: UIColor?
        var borderWidth: CGFloat
        var radius: CGFloat
        /// Horizontal padding+border (laid out as kerning around the run) and the right margin outside the chip.
        var padLeft: CGFloat, padRight: CGFloat, marginRight: CGFloat
        /// Vertical padding+border: paint-only, as in CSS.
        var padTop: CGFloat, padBottom: CGFloat
        var ascent: CGFloat, descent: CGFloat
        /// The box's horizontal `position: relative` offset (its own and its inline ancestors'): painted that far over.
        var shiftX: CGFloat = 0
        /// A polygon filled instead of the rectangle (unit-square points: a list marker's disclosure triangle).
        var polygon: [CGPoint]? = nil
        /// `background-clip: text`: the gradient layer and the color drawn through the range's glyphs only, over the
        /// chip's area (`drawClippedBackground`).
        var clipGradient: NNStyleValue? = nil
        var clipColor: UIColor? = nil
        var clipsText: Bool { clipGradient != nil || clipColor != nil }
        var colorMatrix: NNColorMatrix = .identity
        /// The inline box's outline (`drawOutline`): width, color, offset.
        var outlineWidth: CGFloat = 0
        var outlineColor: UIColor? = nil
        var outlineOffset: CGFloat = 0
        /// `outline-style: auto`: Chrome's focus ring (drawOutline).
        var outlineAuto = false
        /// `box-decoration-break: clone`: each fragment is drawn as a whole box (radii and border on every side); `slice`
        /// (false, the initial value): one box cut at the line breaks, open on the broken sides (CSS Fragmentation 3 §5.4).
        var clone = false
        /// Its outer box-shadows, first on top (`drawShadows(_ chip:)`).
        var shadows: [Shadow] = []
        /// An empty box laid out before the collapsible space that preceded it (NNInlineContent.append): painted after
        /// that space where the space is not at the line's end, as Chrome 157 places it (`spaceGap`).
        var beforeSpace = false
        /// Borders whose sides differ in width, color or style, or are not solid (top, right, bottom, left; colors before
        /// `colorMatrix`): drawn by the boxes' border painter (NNBorders) per fragment instead of `borderWidth`'s ring
        /// (CSS Backgrounds 3 §4; WPT text-underline-offset-001's `border-bottom: 1px dotted` span).
        var sides: (widths: [CGFloat], styles: [String], colors: [NNColor?])? = nil
        /// A split inline's part (NNInlineContent.Part) that does not hold the box's left (right) side: open there too.
        var openLeft = false, openRight = false
    }

    /// An outer box-shadow of an inline box (CSS Backgrounds 3 §7.1).
    struct Shadow {
        var offset: CGSize
        var blur: CGFloat
        var spread: CGFloat
        var color: UIColor
    }

    /// A positioned inline box that is the containing block of absolute boxes met in it (NNInlineContent.addInlineBox):
    /// its element, its geometry as a chip's (no paint), its border widths and its relative offset.
    struct InlineBox {
        var element: Int
        var chip: Chip
        var border: UIEdgeInsets
        var shift: CGPoint
        /// Its content starts with collapsible white space: its start stays on the line before when that space is a line
        /// break (`containingFragments`).
        var glue = false
    }
    var inlineBoxes: [InlineBox] = []

    /// An inline box with a `clip-path`, `mask`, `filter` (blur, drop-shadow, url()) or `mix-blend-mode`: a stacking
    /// context, painted after the line's other content (CSS 2.1 Appendix E step 8) as a layer of its own over its
    /// fragments' union (NNInlineEffectLayer). Its geometry as a chip's (no paint) and its element's style. The outermost
    /// only (an effect inside one paints in its layer, unfiltered: not modelled).
    struct Effect {
        var chip: Chip
        var element: Int
        var style: NNComputedStyle
    }
    var effects: [Effect] = []
    /// The document url() references resolve in (`filter: url(#f)` on an inline box: NNInlineEffectLayer).
    weak var document: NNDocument?

    private let storage = NSTextStorage()
    /// True if any run or chip uses a wide-gamut (Display P3) color; false lets NNTextView render 32-bit sRGB (.standard)
    /// backing stores (halving CG Raster Data on wide-color P3 displays without altering wide-gamut text).
    lazy var usesWideColor: Bool = {
        var wide = false
        let range = NSRange(location: 0, length: storage.length)
        if range.length > 0 {
            storage.enumerateAttribute(.foregroundColor, in: range) { v, _, stop in
                if let c = v as? UIColor, c.cgColor.colorSpace?.isWideGamutRGB == true { wide = true; stop.pointee = true }
            }
            if !wide {
                storage.enumerateAttribute(.backgroundColor, in: range) { v, _, stop in
                    if let c = v as? UIColor, c.cgColor.colorSpace?.isWideGamutRGB == true { wide = true; stop.pointee = true }
                }
            }
        }
        if !wide {
            wide = chips.contains { c in
                c.color?.cgColor.colorSpace?.isWideGamutRGB == true ||
                c.borderColor?.cgColor.colorSpace?.isWideGamutRGB == true ||
                c.clipColor?.cgColor.colorSpace?.isWideGamutRGB == true
            }
        }
        return wide
    }()
    // A replacement may be superseded before the next draw. Build TextKit's
    // graph on first use, still before any measurement, hit test or drawing.
    private lazy var manager: NNLayoutManager = {
        let manager = NNLayoutManager()
        manager.delegate = self
        storage.addLayoutManager(manager)
        return manager
    }()
    private lazy var container: NNTextContainer = {
        let container = NNTextContainer()
        container.lineFragmentPadding = 0
        if lines.maxLines > 0 { container.maximumNumberOfLines = lines.maxLines }
        return container
    }()
    private let chips: [Chip]
    /// The atomic inlines, in text order.
    let atomics: [Atomic]
    private var measured: (width: CGFloat, size: CGSize)?
    private let strut: Strut
    private var lines: Lines
    /// The block wraps its lines (white-space / text-wrap-mode): false, its min-content is its max-content.
    var wraps: Bool { lines.wraps }
    private let firstLine: FirstLine?
    /// With a first line: the text without its style, and the container width the storage was composed for.
    private var plain: NSMutableAttributedString?
    private var composedFor: CGFloat?

    init(_ text: NSAttributedString, chips: [Chip], strut: Strut, lines: Lines = Lines(), atomics: [Atomic] = [], firstLine: FirstLine? = nil, preparedPlaceholders: Bool = false) {
        self.strut = strut
        self.firstLine = firstLine
        var text = text
        if !atomics.isEmpty && !preparedPlaceholders {
            let t = NSMutableAttributedString(attributedString: text)
            Self.placeholderFaces(t, atomics)
            if let firstLine { Self.placeholderFaces(firstLine.text, atomics) }
            text = t
        }
        if firstLine != nil { plain = NSMutableAttributedString(attributedString: text) }
        // tree order (NNInlineContent puts an element's chip before its descendants'; a first letter's comes last): by
        // where each starts, an outer box before the inner ones that start with it
        self.chips = chips.enumerated().sorted { ($0.element.range.location, $0.offset) < ($1.element.range.location, $1.offset) }.map(\.element)
        self.atomics = atomics
        self.lines = lines
        super.init()
        // Text is laid out when measured, not when stored: on iOS, attaching a layout manager that has a container
        // typesets the first line at the default container size (a third of a short text's cost), which `measure`
        // throws away. Without a container there is nothing to lay out yet.
        storage.setAttributedString(text)
        // with atomic inlines, the container comes with the first layout: their widths arrive first (`setAtomics`),
        // and an edit with a container lays the text out at once, at whatever size it has (most of a page's cost)
        if atomics.isEmpty && !preparedPlaceholders { manager.addTextContainer(container) }
    }

    /// Compare actual TextKit lines, not rounded Yoga sizes. An inline replacement
    /// (e.g. an SVG after the price) must stay at the same origin too.
    func fitsPreviousLine(_ old: NNTextLayout, in rect: CGRect) -> Bool {
        guard rect.width > 0, rect.height > 0, firstLine == nil, old.firstLine == nil,
              lines.maxLines == 0, old.lines.maxLines == 0, exclusions.isEmpty, old.exclusions.isEmpty,
              inlineBoxes.isEmpty, old.inlineBoxes.isEmpty, effects.isEmpty, old.effects.isEmpty,
              let line = singleLine(rect.width), let prior = old.singleLine(rect.width) else { return false }
        guard line.height == prior.height, line.minY == prior.minY,
              line.width <= rect.width, prior.width <= rect.width, line.maxY <= rect.height,
              line == prior, lineBaseline(0) == old.lineBaseline(0)
        else { return false }
        return atomicOrigins(in: rect) == old.atomicOrigins(in: rect)
    }

    private func singleLine(_ width: CGFloat) -> CGRect? {
        layout(width: width)
        let glyphs = manager.glyphRange(for: container)
        guard glyphs.length > 0, manager.extraLineFragmentUsedRect.height == 0 else { return nil }
        var range = NSRange()
        let used = manager.lineFragmentUsedRect(forGlyphAt: 0, effectiveRange: &range)
        return range == glyphs ? used : nil
    }

    /// Keep the attributes of an edited numeric leaf, but let TextKit shape and
    /// break the new text. The new layout owns independent atomics.
    func replacingDigits(at: Int, old: String, next: String) -> NNTextLayout? {
        guard at >= 0, old.utf8.count == next.utf8.count, at + old.utf8.count <= storage.length,
              firstLine == nil, exclusions.isEmpty, lines.maxLines == 0, !lines.ellipsisAfter, !lines.percentIndent else { return nil }
        let string = storage.string as NSString
        for (i, pair) in zip(old.utf8, next.utf8).enumerated() {
            guard string.character(at: at + i) == UInt16(pair.0),
                  pair.0 == pair.1 || (48...57).contains(pair.0) && (48...57).contains(pair.1) else { return nil }
        }
        let range = NSRange(location: at, length: old.utf8.count)
        var effective = NSRange()
        let attributes = storage.attributes(at: at, longestEffectiveRange: &effective, in: range)
        // Ruby padding depends on the base's advance and can also kern the preceding character.
        guard effective == range, attributes[.nnRuby] == nil else { return nil }
        let updated = NSMutableAttributedString(attributedString: storage)
        updated.replaceCharacters(in: range, with: next)
        let copies = atomics.map { a in
            let copy = Atomic(index: a.index, align: a.align, shift: a.shift)
            // The equal-length edit leaves the placeholder font, kern and
            // character index intact. setAtomics still checks the new sizes.
            copy.offset = a.offset
            copy.width = a.width
            copy.height = a.height
            copy.baseline = a.baseline
            updated.addAttribute(.nnAtomic, value: copy, range: NSRange(location: a.index, length: 1))
            return copy
        }
        let layout = NNTextLayout(updated, chips: chips, strut: strut, lines: lines, atomics: copies, preparedPlaceholders: true)
        if !copies.isEmpty { layout.container.atomicWidths = container.atomicWidths }
        layout.atomicsSized = atomicsSized
        layout.inlineBoxes = inlineBoxes
        layout.effects = effects
        layout.document = document
        layout.endBreak = endBreak
        layout.endKept = endKept
        layout.endClear = endClear
        layout.clears = clears
        return layout
    }

    /// The atomics' placeholders in a face whose U+FFFC has no advance (the system font's), so that the kern alone
    /// (`setAtomics`) is the box's width in CoreText's measures (line widths, min-/max-content) as in TextKit's lines: a
    /// web font without U+FFFC fell back to a face that gives it one (Exo 2 → Menlo-Bold, +9.6 px per inline-block at
    /// 16 px: WPT marker-font-variant-numeric-default's floats no longer fit beside it). The line keeps the parent's font
    /// (`nnLineFont`, read by the line metrics). The Kotlin twin's placeholder is a replacement run of the width.
    static func placeholderFaces(_ t: NSMutableAttributedString, _ atomics: [Atomic]) {
        for a in atomics where a.index < t.length {
            guard let font = t.attribute(.font, at: a.index, effectiveRange: nil) as? UIFont else { continue }
            let r = NSRange(location: a.index, length: 1)
            if t.attribute(.nnLineFont, at: a.index, effectiveRange: nil) == nil { t.addAttribute(.nnLineFont, value: font, range: r) }
            t.addAttribute(.font, value: UIFont.systemFont(ofSize: font.pointSize), range: r)
        }
    }

    /// The container is attached (texts with atomics attach it at their first layout).
    private func attach() {
        if manager.textContainers.isEmpty { manager.addTextContainer(container) }
    }

    /// CSS line boxes instead of TextKit's: each run contributes its font's rounded ascent/descent plus half-leading
    /// of its line-height around a shared baseline, the strut included (Blink's model; vertical-align: baseline).
    func layoutManager(_ layoutManager: NSLayoutManager, shouldSetLineFragmentRect rect: UnsafeMutablePointer<CGRect>,
                       lineFragmentUsedRect used: UnsafeMutablePointer<CGRect>, baselineOffset: UnsafeMutablePointer<CGFloat>,
                       in textContainer: NSTextContainer, forGlyphRange glyphRange: NSRange) -> Bool {
        let (above, below) = lineBox(layoutManager.characterRange(forGlyphRange: glyphRange, actualGlyphRange: nil), first: glyphRange.location == 0)
        rect.pointee.size.height = above + below
        used.pointee.size.height = above + below
        baselineOffset.pointee = above
        return true
    }

    /// The CSS line box over characters `chars` (`first`: the first line's), above and below its baseline.
    private func lineBox(_ chars: NSRange, first: Bool) -> (above: CGFloat, below: CGFloat) {
        let lineStrut = first ? firstLine?.strut ?? strut : strut
        var (above, below) = Self.metrics(lineStrut.font, lineStrut.lineHeight)
        if first { above = max(above, lines.markerAbove) }
        var edges: [Atomic] = []
        storage.enumerateAttributes(in: chars) { attrs, _, _ in
            guard let font = attrs[.font] as? UIFont else { return }
            let m = Self.runMetrics(attrs, font)
            let shift = attrs[.nnBaselineShift] as? CGFloat ?? 0 // vertical-align: the shifted box counts where it is
            above = max(above, m.above + shift)
            below = max(below, m.below - shift)
            let marks = Self.markRoom(attrs, font)
            above = max(above, marks.above + shift)
            below = max(below, marks.below - shift)
            guard let atomic = attrs[.nnAtomic] as? Atomic else { return }
            if let e = atomic.extent { above = max(above, e.above); below = max(below, e.below) } else { edges.append(atomic) }
        }
        // top / bottom: a taller box grows the line box away from the edge it is aligned with (Blink)
        for a in edges where a.height > above + below {
            if case .top = a.align { below = a.height - above } else { above = a.height - below }
        }
        return (above, below)
    }

    /// No line break after a slash followed by a letter or digit: browsers (ICU's line breaking) keep `and/or` and the
    /// path segments of a URL together, where TextKit breaks after every slash.
    /// LRI, RLI, FSI, LRE, RLE, LRO, RLO / PDI, PDF.
    static func opensBidi(_ c: unichar) -> Bool { (0x2066...0x2068).contains(c) || c == 0x202A || c == 0x202B || c == 0x202D || c == 0x202E }
    static func closesBidi(_ c: unichar) -> Bool { c == 0x2069 || c == 0x202C }

    /// Hyphenation (CSS Text 3 §6.1): `hyphens: manual` breaks a word only after a soft hyphen (TextKit, once a word has
    /// one, also hyphenates it elsewhere: `expi­ali­do-cious`); `auto` (a run with `.nnHyphenate`) where TextKit's
    /// hyphenation finds a point too, but not in a word that has a soft hyphen (§6.1: its automatic opportunities are
    /// ignored in favour of the conditional ones; WPT hyphens-auto-control). `none` has no soft hyphens left
    /// (NNInlineContent.appendText).
    func layoutManager(_ layoutManager: NSLayoutManager, shouldBreakLineByHyphenatingBeforeCharacterAt charIndex: Int) -> Bool {
        guard charIndex > 0, charIndex <= storage.length else { return false }
        let text = storage.string as NSString
        if text.character(at: charIndex - 1) == 0xAD { return true }
        guard storage.attribute(.nnHyphenate, at: charIndex - 1, effectiveRange: nil) != nil else { return false }
        func inWord(_ c: unichar) -> Bool { !(c == 0x20 || c == 0x0A || c == 0x09 || c == 0x2028 || c == 0xA0 || c == 0x200B || c == 0x3000) }
        var a = charIndex - 1, b = charIndex
        while a >= 0, inWord(text.character(at: a)) { if text.character(at: a) == 0xAD { return false }; a -= 1 }
        while b < text.length, inWord(text.character(at: b)) { if text.character(at: b) == 0xAD { return false }; b += 1 }
        return true
    }

    /// Word wrapping's opportunities: none between two letters under `word-break: keep-all` (the block's or the run's
    /// before the break: `keepsAll`; TextKit then takes the line's previous opportunity, or breaks an overlong word, which
    /// `fixOverlongWords` lets overflow), none between a slash and a letter or digit.
    func layoutManager(_ layoutManager: NSLayoutManager, shouldBreakLineByWordBeforeCharacterAt charIndex: Int) -> Bool {
        guard charIndex > 0 else { return true }
        let text = storage.string as NSString
        if charIndex < text.length, keepsAll(text, charIndex) || Self.glues(text, charIndex) { return false }
        if noWrapAt(charIndex) { return false } // inside a no-wrap inline: a literal U+200B, a hyphen (CSS Text 3 §5.1)
        guard text.character(at: charIndex - 1) == 0x2F, let next = UnicodeScalar(text.character(at: charIndex)) else { return true }
        return !CharacterSet.alphanumerics.contains(next)
    }

    /// word-break: keep-all (CSS Text 3 §5.2) keeps the letters before and after character `i` together: the run of the
    /// character before decides (Lines.mixedBreaks). Its lines are word-wrapped with these opportunities vetoed
    /// (NNInlineContent: not TextKit's character wrapping corrected line by line).
    private func keepsAll(_ text: NSString, _ i: Int) -> Bool {
        guard lines.keepAll || lines.mixedBreaks else { return false }
        let mode = lines.mixedBreaks ? (storage.attribute(.nnWordBreak, at: i - 1, effectiveRange: nil) as? Int).flatMap(BreakMode.init) ?? lines.breakMode : lines.breakMode
        guard mode == .keepAll, let a = Unicode.Scalar(text.character(at: i - 1)), let b = Unicode.Scalar(text.character(at: i)) else { return false }
        return NNInlineContent.keepsAllBetween(a, b)
    }

    /// The room a run's ruby annotation or emphasis marks need above (below) its baseline: its ascent (descent) and the mark.
    private static func markRoom(_ attrs: [NSAttributedString.Key: Any], _ font: UIFont) -> (above: CGFloat, below: CGFloat) {
        var above: CGFloat = 0, below: CGFloat = 0
        if let r = attrs[.nnRuby] as? NNTextMarks.Ruby { above = r.ascent + r.mark.height }
        if let e = attrs[.nnEmphasis] as? NNTextMarks.Emphasis {
            if e.under { below = e.descent + e.mark.height } else { above = max(above, e.ascent + e.mark.height) }
        }
        return (above, below)
    }

    /// A run's part of its line box: its element's first available font's (`nnLineFont`) metrics at its line height,
    /// and under `line-height: normal` the metrics of the font it is drawn in where that is another (a later family of
    /// the list, by unicode-range or glyph coverage): the line grows by the used fonts' ascent, descent and line gap as
    /// Blink unites them (CSS Inline 3 §5.1; WPT css-fonts/font-face-unicode-range-2). The Kotlin twin: NNInlineContent.addRun.
    static func runMetrics(_ attrs: [NSAttributedString.Key: Any], _ font: UIFont) -> (above: CGFloat, below: CGFloat) {
        let lineFont = attrs[.nnLineFont] as? UIFont ?? font, lineHeight = attrs[.nnLineHeight] as? CGFloat
        let m = metrics(lineFont, lineHeight)
        guard lineHeight == nil, lineFont !== font, attrs[.nnAtomic] == nil else { return m }
        let used = metrics(font, nil)
        return (max(m.above, used.above), max(m.below, used.below))
    }

    static func metrics(_ font: UIFont, _ lineHeight: CGFloat?) -> (above: CGFloat, below: CGFloat) {
        let ascent = font.cssAscent, descent = font.cssDescent
        let height = lineHeight ?? ascent + descent + font.cssLineGap
        let above = floor((height - ascent - descent) / 2) + ascent
        return (above, height - above)
    }

    var string: String { storage.string }
    /// The attributes of the character at `index` (tests).
    func attributes(at index: Int) -> [NSAttributedString.Key: Any] { storage.attributes(at: index, effectiveRange: nil) }

    /// Space above and below the baseline of a one-line text (its line box: strut and runs).
    var singleLine: (above: CGFloat, below: CGFloat)? {
        guard !storage.string.contains("\n") else { return nil }
        var (above, below) = Self.metrics(strut.font, strut.lineHeight)
        above = max(above, lines.markerAbove)
        storage.enumerateAttributes(in: NSRange(location: 0, length: storage.length)) { attrs, _, _ in
            guard let font = attrs[.font] as? UIFont else { return }
            let m = Self.runMetrics(attrs, font)
            let shift = attrs[.nnBaselineShift] as? CGFloat ?? 0
            above = max(above, m.above + shift)
            below = max(below, m.below - shift)
            let marks = Self.markRoom(attrs, font)
            above = max(above, marks.above + shift)
            below = max(below, marks.below - shift)
        }
        return (above, below)
    }

    /// New margin boxes of the atomics (NNBox.layoutAtomics), in order: the placeholders take their widths and the line
    /// boxes their heights. Unchanged sizes keep the layout.
    /// How far the horizontal `position: relative` offsets of its inline boxes paint glyphs, lines and backgrounds past
    /// either side (leftward, rightward; at most the offsets: NNTextView's canvas outsets).
    private(set) lazy var relativeOutsets: (left: CGFloat, right: CGFloat) = {
        var lo: CGFloat = 0, hi: CGFloat = 0
        storage.enumerateAttribute(.nnShiftX, in: NSRange(location: 0, length: storage.length)) { v, _, _ in
            if let dx = v as? CGFloat { lo = min(lo, dx); hi = max(hi, dx) }
        }
        for c in chips { lo = min(lo, c.shiftX); hi = max(hi, c.shiftX) }
        return (-lo, hi)
    }()

    /// Its atomic inlines have been laid out once (`setAtomics`): their placeholders have their widths.
    private(set) var atomicsSized = false

    func setAtomics(_ sizes: [(width: CGFloat, height: CGFloat, baseline: CGFloat)]) {
        atomicsSized = true
        var widths = false, heights = false
        for (a, z) in zip(atomics, sizes) {
            if a.width != z.width { a.width = z.width; widths = true }
            if a.height != z.height || a.baseline != z.baseline { a.height = z.height; a.baseline = z.baseline; heights = true }
        }
        guard widths || heights else { return }
        cachedOrigins = nil
        if widths { // one edit for all of them
            storage.beginEditing()
            for a in atomics {
                let at = NSRange(location: a.index, length: 1)
                storage.addAttribute(.kern, value: a.width, range: at)
                plain?.addAttribute(.kern, value: a.width, range: at)
                firstLine?.text.addAttribute(.kern, value: a.width, range: at)
            }
            storage.endEditing()
            composedFor = nil
            let indent = (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.firstLineHeadIndent ?? 0
            let text = storage.string as NSString // a line may start at the zero-width space before it (after a line break)
            let simple = container.isSimpleRectangularTextContainer
            container.atomicWidths = Dictionary(atomics.flatMap { a -> [(Int, CGFloat)] in
                let w = a.width + (a.index == 0 ? indent : 0)
                return a.index > 0 && text.character(at: a.index - 1) == 0x200B ? [(a.index, w), (a.index - 1, a.index == 1 ? a.width + indent : w)] : [(a.index, w)]
            }, uniquingKeysWith: max)
            // TextKit keeps whether the container is a simple rectangle until its geometry changes: an atomic that grew
            // past the width (a picture's natural size arrived) would never get its widened line (an empty line after it)
            if container.isSimpleRectangularTextContainer != simple { manager.textContainerChangedGeometry(container) }
        } else if !manager.textContainers.isEmpty {
            manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil)
        }
        measured = nil
        knownMaxContent = nil
        lineWidthsCache = nil
        oneLineCache = nil
        cachedMinContent = nil
        balanced = [:]
        balanceChecked = []
    }

    // A sibling resize moves the block, but its local line positions are
    // unchanged. Keep one result for the current TextKit layout.
    private var cachedOrigins: (rect: CGRect, points: [CGPoint])?

    /// The margin-box origins of the atomics for text drawn in `rect` (as `draw(in:)` lays it out).
    func atomicOrigins(in rect: CGRect) -> [CGPoint] {
        guard !atomics.isEmpty else { return [] }
        if let cachedOrigins, cachedOrigins.rect == rect { return cachedOrigins.points }
        layout(width: drawnWidth(rect.width))
        let origin = drawOrigin(rect)
        let laidOut = blockEllipsis(width: drawnWidth(rect.width))?.shown ?? manager.glyphRange(for: container)
        let cuts = lines.ellipsis || lines.wrapEllipsis ? textOverflowEllipses(in: rect) : []
        let points = atomics.map { a in
            let glyph = manager.glyphIndexForCharacter(at: a.index)
            let below = CGPoint(x: origin.x, y: origin.y + manager.usedRect(for: container).maxY)
            // a clamped line: the box is left after the last line (its overflow is clipped)
            guard NSLocationInRange(glyph, laidOut) else { return below }
            let line = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
            let at = manager.location(forGlyphAt: glyph)
            let y: CGFloat
            if let e = a.extent { y = line.minY + at.y - e.above }
            else if case .top = a.align { y = line.minY } else { y = line.maxY - a.height }
            let x = origin.x + line.minX + at.x
            // so is one a `text-overflow` ellipsis hides, also in part: Chrome hides it whole (WPT text-overflow-010)
            let mid = origin.y + line.midY
            if cuts.contains(where: { mid >= $0.top && mid < $0.bottom && ($0.rtl ? x < $0.cut - 0.01 : x + a.width > $0.cut + 0.01) }) { return below }
            return CGPoint(x: x + a.offset.x, y: origin.y + y + a.offset.y)
        }
        cachedOrigins = (rect, points)
        return points
    }

    /// Where character `offset` is for text drawn in `rect` (as `draw(in:)` lays it out): its x, the start of its line,
    /// what the content before it takes on that line, and the line's top and bottom (an absolute box's static position;
    /// `end`: in a right-to-left paragraph the box's right edge goes at x, NNBox).
    func staticPoint(at offset: Int, in rect: CGRect) -> (x: CGFloat, lineStart: CGFloat, before: CGFloat, top: CGFloat, bottom: CGFloat, end: Bool)? {
        guard storage.length > 0 else { return nil }
        layout(width: drawnWidth(rect.width))
        guard manager.numberOfGlyphs > 0 else { return nil }
        let origin = drawOrigin(rect)
        let atEnd = offset >= storage.length
        let glyph = atEnd ? manager.numberOfGlyphs - 1 : manager.glyphIndexForCharacter(at: offset)
        guard NSLocationInRange(glyph, manager.glyphRange(for: container)) else { return nil }
        let line = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let used = manager.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil)
        // after the forced break that ended the text (`line(at:)`): the start of the next, empty line, at the break's line's
        // bottom (WPT text-indent-with-absolute-pos-child's `foobar<br><abs>`; Android: its line() keeps the break)
        if afterEndBreak(offset) { // (a later line's indent; aligned as an empty line)
            let p = storage.attribute(.paragraphStyle, at: storage.length - 1, effectiveRange: nil) as? NSParagraphStyle
            let head = p?.headIndent ?? 0, f: CGFloat = p?.alignment == .right ? 1 : p?.alignment == .center ? 0.5 : 0
            let x = origin.x + line.minX + head + (line.width - head) * f + lines.outdent
            return (x, x, 0, origin.y + endLineTop(line), origin.y + endLineTop(line), p?.baseWritingDirection == .rightToLeft)
        }
        let at = atEnd ? used.maxX - line.minX : manager.location(forGlyphAt: glyph).x
        let start = used.minX - line.minX
        if !atEnd, let b = bidiPoint(at: offset, glyph: glyph, line: line) {
            return (origin.x + b.x, origin.x + used.minX, b.rtl ? used.maxX - b.x : b.x - used.minX, origin.y + line.minY, origin.y + line.maxY, b.rtl)
        }
        // a right-to-left paragraph's line starts at its right end: the point is the content before it in from there (its
        // left end after all of it; the box's right edge goes there, NNBox.staticPoint), unless strong left-to-right
        // letters are on both sides of it on the line: inside a left-to-right run the box is one too (UAX #9 N1), its left
        // edge at the point (Chrome). Not reordered further (a box between runs of both directions: as an rtl one)
        if let p = storage.attribute(.paragraphStyle, at: min(offset, storage.length - 1), effectiveRange: nil) as? NSParagraphStyle,
           p.baseWritingDirection == .rightToLeft {
            var glyphs = NSRange()
            manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &glyphs)
            let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
            if !atEnd, Self.ltrAround(storage.string as NSString, offset, chars) {
                return (origin.x + line.minX + at, origin.x + used.minX, at - start, origin.y + line.minY, origin.y + line.maxY, false)
            }
            let end = atEnd ? NSMaxRange(glyphs) : glyph
            let taken = end > glyphs.location ? manager.boundingRect(forGlyphRange: NSRange(location: glyphs.location, length: end - glyphs.location), in: container).width : 0
            let x = atEnd ? used.minX : used.maxX - min(taken, used.width)
            return (origin.x + x, origin.x + used.minX, used.maxX - x, origin.y + line.minY, origin.y + line.maxY, true)
        }
        return (origin.x + line.minX + at, origin.x + used.minX, at - start, origin.y + line.minY, origin.y + line.maxY, false)
    }

    /// An absolute box's static point on a line of mixed directions (strong characters of both, or bidi controls), as
    /// Chrome places it: the box is a neutral (U+FFFC) resolved with the runs around it (UAX #9 N1/N2, an override's
    /// direction inside one), at its visual place; its right edge goes there when it resolves right-to-left (`rtl`).
    /// CoreText lays the line out with the neutral in; the point's x from the line's left glyph edge (TextKit's).
    /// Nil for a line of one direction (`staticPoint`'s rules), or with atomic inlines.
    private func bidiPoint(at offset: Int, glyph: Int, line: CGRect) -> (x: CGFloat, rtl: Bool)? {
        var glyphs = NSRange()
        manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &glyphs)
        let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
        let text = storage.string as NSString
        var end = NSMaxRange(chars)
        while end > chars.location, [0x20, 0x0A, 0x2028, 0x09, 0x200B].contains(text.character(at: end - 1)) { end -= 1 }
        guard offset > chars.location, offset < end else { return nil }
        var l = false, r = false, controls = false
        for i in chars.location..<end {
            let c = text.character(at: i)
            if (0x202A...0x202E).contains(c) || (0x2066...0x2069).contains(c) { controls = true; break }
            if let u = UnicodeScalar(c) { if NNBidi.isRTL(u.value) { r = true } else if CharacterSet.letters.contains(u) { l = true } }
        }
        guard controls || l && r else { return nil }
        let range = NSRange(location: chars.location, length: end - chars.location)
        var atomics = false
        storage.enumerateAttribute(.nnAtomic, in: range) { v, _, stop in if v != nil { atomics = true; stop.pointee = true } }
        guard !atomics else { return nil }
        let sub = NSMutableAttributedString(attributedString: storage.attributedSubstring(from: range))
        let k = offset - chars.location
        sub.insert(NSAttributedString(string: "\u{FFFC}", attributes: storage.attributes(at: offset - 1, effectiveRange: nil)), at: k)
        var mark: (x: CGFloat, w: CGFloat, rtl: Bool)?, xs: [CGFloat] = [], at: [Int: CGFloat] = [:]
        for run in CTLineGetGlyphRuns(CTLineCreateWithAttributedString(sub)) as? [CTRun] ?? [] {
            let n = CTRunGetGlyphCount(run)
            var positions = [CGPoint](repeating: .zero, count: n), indices = [CFIndex](repeating: 0, count: n), advances = [CGSize](repeating: .zero, count: n)
            CTRunGetPositions(run, CFRange(), &positions); CTRunGetStringIndices(run, CFRange(), &indices); CTRunGetAdvances(run, CFRange(), &advances)
            for i in 0..<n {
                if indices[i] == k { mark = (positions[i].x, advances[i].width, CTRunGetStatus(run).contains(.rightToLeft)) } else { xs.append(positions[i].x); at[indices[i]] = positions[i].x }
            }
        }
        guard let mark else { return nil }
        // the line's left glyph edge: TextKit's, and where CoreText has it without the neutral's advance
        var left = CGFloat.infinity
        for g in glyphs.location..<manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil).upperBound where !manager.notShownAttribute(forGlyphAt: g) {
            left = min(left, manager.location(forGlyphAt: g).x)
        }
        let ctLeft = xs.map { $0 > mark.x ? $0 - mark.w : $0 }.min() ?? mark.x
        guard left.isFinite else { return nil }
        // a justified line: the gaps alignLastLines opened at the opportunities shown left of the point (its rule)
        var gaps: CGFloat = 0
        if let add = justifyGaps[glyphs.location] {
            for i in chars.location..<(end - 1) where opportunity(text, i) {
                if let x = at[i - chars.location + (i >= offset ? 1 : 0)], x < mark.x - 0.001 { gaps += add }
            }
        }
        return (line.minX + left + mark.x - min(ctLeft, mark.x) + gaps, mark.rtl)
    }

    /// Whether the nearest strong characters before and after `offset` within `chars` (a line) are both left-to-right
    /// letters (an rtl one, or none on a side: false).
    static func ltrAround(_ s: NSString, _ offset: Int, _ chars: NSRange) -> Bool {
        func strong(_ from: Int, _ step: Int) -> Bool? {
            var i = from
            while i >= chars.location, i < NSMaxRange(chars) {
                if let u = UnicodeScalar(s.character(at: i)) {
                    if NNBidi.isRTL(u.value) { return false }
                    if CharacterSet.letters.contains(u) { return true }
                }
                i += step
            }
            return nil
        }
        return strong(offset - 1, -1) == true && strong(offset, 1) == true
    }

    /// The containing block that inline element `id` gives its absolute descendants, for text drawn in `rect` (CSS 2.1
    /// §10.1): from the top-left of the padding box of its first line fragment to the bottom-right of its last one's (rtl:
    /// the first one's right, the last one's left), no narrower than 0 (as Blink); an empty inline's at its place on its
    /// line. nil: not one of this text's.
    func containingBlock(of id: Int, in rect: CGRect) -> CGRect? {
        guard let (first, last, rtl, shift) = containingFragments(of: id, in: rect) else { return nil }
        let minX = rtl ? last.minX : first.minX, maxX = rtl ? first.maxX : last.maxX
        return CGRect(x: minX + shift.x, y: first.minY + shift.y, width: max(0, maxX - minX), height: max(0, last.maxY - first.minY))
    }

    /// The padding boxes of an inline box's first and last fragments here (its containing block's corners), whether the
    /// paragraph is rtl, and the inline's offset (`containingBlock`; a split inline's spans texts: NNBox.layoutInInline).
    func containingFragments(of id: Int, in rect: CGRect) -> (first: CGRect, last: CGRect, rtl: Bool, shift: CGPoint)? {
        guard let b = inlineBoxes.first(where: { $0.element == id }), storage.length > 0 else { return nil }
        layout(width: drawnWidth(rect.width))
        guard manager.numberOfGlyphs > 0 else { return nil }
        let origin = drawOrigin(rect), c = b.chip
        var frags = c.range.length > 0 ? fragments(c, origin: origin) : []
        // the fragments sit on the baseline of their first glyph, raised by its `.baselineOffset` (a nested raised run's,
        // or the next text's for an empty inline): back to the line's baseline, then raised by the inline's own (b.shift.y)
        var ref = min(c.range.location, storage.length - 1)
        if frags.isEmpty { // an empty inline: its padding and border around nothing, on the baseline where it is
            let atEnd = c.range.location >= storage.length
            let glyph = atEnd ? manager.numberOfGlyphs - 1 : manager.glyphIndexForCharacter(at: c.range.location)
            guard NSLocationInRange(glyph, manager.glyphRange(for: container)) else { return nil }
            let line = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
            let at = manager.location(forGlyphAt: glyph)
            let x = atEnd ? manager.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil).maxX : line.minX + at.x
            ref = manager.characterIndexForGlyph(at: glyph)
            frags = [CGRect(x: origin.x + x - c.padLeft, y: origin.y + line.minY + at.y - c.ascent - c.padTop,
                            width: c.padLeft + c.padRight, height: c.ascent + c.descent + c.padTop + c.padBottom)]
        }
        let lowered = storage.attribute(.baselineOffset, at: ref, effectiveRange: nil) as? CGFloat ?? 0
        var first = frags[0].inset(by: b.border).offsetBy(dx: 0, dy: lowered)
        let last = frags[frags.count - 1].inset(by: b.border).offsetBy(dx: 0, dy: lowered)
        let rtl = (storage.attribute(.paragraphStyle, at: min(c.range.location, storage.length - 1), effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
        // an inline whose content starts with collapsible white space and starts a wrapped line starts on the line
        // before, after its text (Blink takes the collapsed space, and the box's start before it, into the line it ends:
        // WPT position-absolute-in-inline-004; with no space inside, the box starts on the next line)
        if b.glue, !rtl, c.range.length > 0, c.padLeft == 0, c.range.location > 0, c.range.location < storage.length,
           (storage.string as NSString).character(at: c.range.location - 1) == 0x20 {
            let glyph = manager.glyphIndexForCharacter(at: c.range.location), space = manager.glyphIndexForCharacter(at: c.range.location - 1)
            var line = NSRange(), prev = NSRange()
            let at = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &line)
            if line.location == glyph, glyph > 0 {
                let before = manager.lineFragmentRect(forGlyphAt: space, effectiveRange: &prev)
                if prev.location != line.location {
                    first = CGRect(x: origin.x + before.minX + manager.location(forGlyphAt: space).x, y: first.minY - at.minY + before.minY,
                                   width: 0, height: first.height)
                }
            }
        }
        return (first, last, rtl, b.shift)
    }

    /// The baseline of the first line, from the top of the text, laid out at `width` (list markers align with it).
    func firstBaseline(width: CGFloat) -> CGFloat? {
        guard storage.length > 0 else { return nil }
        layout(width: width)
        guard manager.numberOfGlyphs > 0 else { return nil }
        return lineBaseline(0)
    }
    /// The baseline of the last line, from the top of the text, laid out at `width` (an inline-block's baseline).
    func lastBaseline(width: CGFloat) -> CGFloat? {
        guard storage.length > 0 else { return nil }
        layout(width: width)
        guard manager.numberOfGlyphs > 0 else { return nil }
        return lineBaseline(manager.numberOfGlyphs - 1)
    }
    /// The baseline of the line holding `glyph`, from the top of the text: the glyph's own less the baseline offset its
    /// `vertical-align` (or `position: relative`) moves it by (the line box's baseline, Kotlin's lineGeom: an inline-block
    /// whose last run is `vertical-align: top` sits on its line's baseline, not that run's; WPT
    /// flexbox-baseline-multi-item-horiz-001-ref).
    private func lineBaseline(_ glyph: Int) -> CGFloat {
        let line = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let raised = storage.attribute(.baselineOffset, at: manager.characterIndexForGlyph(at: glyph), effectiveRange: nil) as? CGFloat ?? 0
        return line.minY + manager.location(forGlyphAt: glyph).y + raised
    }

    /// The floats beside the text (DOM/NNFloats), in its content box's coordinates: from `top` to `bottom` the lines are
    /// shortened by `left` and `right`; a line whose next word does not fit beside them moves down past them (CSS 2.1
    /// §9.5). Intrinsic sizes ignore them. Empty for most texts. `at`: the character its float was met at in this text
    /// (-1: before the text), for a clearing `<br>`'s line (NNTextContainer.cleared); `side` its float's (1 left, 2 right).
    /// In a text that `clears`, a float met before it that does not reach into its box is one too, 0 wide (`isZero`):
    /// it shortens no line, a clearing `<br>` still clears it (CSS 2.1 §9.5.2: every earlier float of the formatting context).
    struct Exclusion: Equatable {
        var top: CGFloat, bottom: CGFloat, left: CGFloat, right: CGFloat, at = -1, side = 1
        var isZero: Bool { left <= 0 && right <= 0 }
    }
    /// The text ended in a forced break that NNInlineContent.finish removed (no line box follows it): a float or an
    /// absolute box met after it is on the next line (`line(at:)`).
    var endBreak = false
    /// The text ended in a forced break that ends an empty line, kept as a zero-width space (NNInlineContent.finish): a
    /// float or an absolute box met after it is on the next line too (Android's line(): its text keeps the break).
    var endKept = false
    /// The sides that break's `clear` clears (`nnClear`; 0: none): the next line starts below those floats (`endLineTop`).
    var endClear = 0
    /// A `<br>` of the text clears floats (`nnClear`): NNFloats.lines keeps the floats beside its box for it (`Exclusion.isZero`).
    var clears = false

    var exclusions: [Exclusion] {
        get { container.exclusions }
        set {
            guard newValue != container.exclusions else { return }
            // (the line's first word after its indent: the line fragment holds TextKit's head indent, CSS 2.1 §9.5 and
            // Text 3 §8.1: a text-indent takes room beside the floats, a negative one gives some)
            if container.wordWidth == nil { container.wordWidth = { [unowned self] in self.wordWidth(from: $0) + self.headIndent(at: $0) } }
            if container.lineHeight == nil { // (the line box as far as its first character shows: TextKit proposes the fonts' own height)
                container.lineHeight = { [unowned self] i in
                    guard i < self.storage.length else { return 0 }
                    let b = self.lineBox(NSRange(location: i, length: 1), first: i == 0); return b.above + b.below
                }
            }
            container.noWrap = !lines.wraps
            let (above, below) = Self.metrics(strut.font, strut.lineHeight)
            container.strutHeight = above + below
            cachedOrigins = nil
            container.exclusions = newValue
            // (and the lines balance chose before the floats were known: drawn at the same width they would ignore them)
            container.lines = [:]; container.linesFor = -1
            if !manager.textContainers.isEmpty { manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil) }
            measured = nil
            balanced = [:]
            balanceChecked = []
        }
    }

    /// The width of the unbreakable piece of text from `index` on (a line beside floats starts with it).
    private func wordWidth(from index: Int, upTo limit: Int = .max) -> CGFloat {
        let text = storage.string as NSString
        guard index < text.length else { return 0 }
        var end = index, hyphen: UIFont?
        if lines.breaksAnywhere { end = NSMaxRange(text.rangeOfComposedCharacterSequence(at: index)) } else {
            let words = southeastAsianWords // (Thai…: up to the dictionary's word end)
            // (a literal U+200B inside a no-wrap inline is no word end: noWrapAt)
            while end < min(text.length, limit), [0x20, 0x0A, 0x2028, 0x09].contains(text.character(at: end)) == false,
                  text.character(at: end) != 0x200B || noWrapAt(end + 1) {
                if end > index, words.contains(end), Self.isSoutheastAsian(text.character(at: end - 1)), Self.isSoutheastAsian(text.character(at: end)) { break }
                end += 1
                if text.character(at: end - 1) == 0x2D && !noWrapAt(end) || text.character(at: end - 1) == 0x1361 { break } // after a hyphen, an Ethiopic wordspace
                // after a soft hyphen (CSS Text 3 §6.1: hyphens manual or auto; none removed them), the line showing a
                // hyphen there (as the min-content width counts it): "foo­bar" in a width: 0 box is "foo-" / "bar"
                if text.character(at: end - 1) == 0xAD, end < text.length { hyphen = storage.attribute(.font, at: end - 1, effectiveRange: nil) as? UIFont; break }
            }
            // hyphens: auto (TextKit's hyphenation): up to the word's first hyphenation point, with the hyphen the line shows
            // there: beside a float the first line takes "hy‐" of "hyphenate!" (CSS 2.1 §9.5, CSS Text 3 §6.1; WPT
            // hyphens-vs-float-clearance-001), not the whole word below the float. (Not in a word with a soft hyphen.)
            if hyphen == nil, end - index > 3, storage.attribute(.nnHyphenate, at: index, effectiveRange: nil) != nil,
               text.range(of: "\u{00AD}", options: .literal, range: NSRange(location: index, length: end - index)).location == NSNotFound {
                let locale = (storage.attribute(NNInlineContent.languageKey, at: index, effectiveRange: nil) as? String).map { CFLocaleCreate(nil, CFLocaleIdentifier(rawValue: $0 as CFString)) } ?? CFLocaleCopyCurrent()
                if CFStringIsHyphenationAvailableForLocale(locale) {
                    for i in index + 2..<end {
                        let at = CFStringGetHyphenationLocationBeforeIndex(text, i, CFRange(location: index, length: end - index), 0, locale, nil)
                        if at != kCFNotFound, at > index { end = at; hyphen = storage.attribute(.font, at: at - 1, effectiveRange: nil) as? UIFont; break }
                    }
                }
            }
        }
        guard end > index else { return 0 }
        let line = CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: index, length: end - index)))
        let mark = hyphen.map { CTLineGetTypographicBounds(CTLineCreateWithAttributedString(NSAttributedString(string: "\u{2010}", attributes: [.font: $0])), nil, nil, nil) } ?? 0
        return CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil) + mark)
    }

    /// The line a float met at character `offset` would sit beside, laid out at `width`: its top and bottom, how much of
    /// it the content before the float takes, the line's CSS `text-indent` and its fragment's width (beside the floats as
    /// last laid out; the DOM suite reads it) (CSS 2.1 §9.5: the float goes on that line
    /// when the indent, that content and the float fit in the room the floats leave there, else below it). A float that
    /// starts its line (`before` 0) was met at the end of the line before it (`previous`, its `before` with its indent;
    /// infinite after a forced break; nil on the first line): it goes there when it fits after that line's content, else
    /// at that line's bottom, where its own line starts before the float moves it (Blink's line breaker meets the float
    /// before the next item wraps). The content is measured in logical order (an rtl line's from its right end; Kotlin:
    /// line()'s getWidth); the spaces right before the float do not count: they hang at a line's end (CSS Text 3 §4.1.3).
    /// nil without lines.
    func line(at offset: Int, width: CGFloat) -> (top: CGFloat, bottom: CGFloat, before: CGFloat, indent: CGFloat, width: CGFloat,
                                                  previous: (top: CGFloat, bottom: CGFloat, before: CGFloat)?)? {
        guard storage.length > 0 else { return nil }
        layout(width: width)
        guard manager.numberOfGlyphs > 0 else { return nil }
        let atEnd = offset >= storage.length
        let glyph = atEnd ? manager.numberOfGlyphs - 1 : manager.glyphIndexForCharacter(at: offset)
        var glyphs = NSRange()
        let rect = manager.lineFragmentRect(forGlyphAt: glyph, effectiveRange: &glyphs)
        // after the forced break that ended the text (`<br>` then a float or an absolute box; NNInlineContent.finish
        // removed the break, `endBreak`): the next line, empty, at the break's line's bottom (CSS 2.1 §9.5.1 rule 6; WPT
        // flexbox-baseline-multi-line-vert-001's reference). Android: line() (its text keeps the break)
        if afterEndBreak(offset) { let top = endLineTop(rect); return (top, top, 0, 0, rect.width, (rect.minY, top, .infinity)) }
        let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
        let text = storage.string as NSString
        func indent(_ start: Int) -> CGFloat { headIndent(at: start) + lines.outdent } // (the line's CSS text-indent)
        // what the content of a line (its characters) takes up to character `end`: the logical run's own width (an rtl
        // line's content before a point is not the span to its left; text-align and the bidi order do not count)
        func taken(_ chars: NSRange, _ end: Int) -> CGFloat {
            var e = min(end, NSMaxRange(chars))
            while lines.wraps, e > chars.location, text.character(at: e - 1) == 0x20 { e -= 1 }
            guard e > chars.location else { return 0 }
            let run = CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: chars.location, length: e - chars.location)))
            return CGFloat(CTLineGetTypographicBounds(run, nil, nil, nil))
        }
        let before = taken(chars, atEnd ? storage.length : offset)
        var previous: (top: CGFloat, bottom: CGFloat, before: CGFloat)?
        if before < 0.01, !atEnd, glyphs.location > 0 {
            var pg = NSRange()
            let pr = manager.lineFragmentRect(forGlyphAt: glyphs.location - 1, effectiveRange: &pg)
            let pc = manager.characterRange(forGlyphRange: pg, actualGlyphRange: nil)
            let end = NSMaxRange(pc)
            let broken = end == 0 || [0x0A, 0x2028, 0x2029].contains(text.character(at: end - 1)) // after a forced break: not on that line
            // (after a clearing `<br>`: its line starts below the cleared floats, and so does the float)
            previous = (pr.minY, max(pr.maxY, container.cleared(end) ?? 0), broken ? .infinity : indent(pc.location) + taken(pc, end))
        }
        return (rect.minY, rect.maxY, before, indent(chars.location), rect.width, previous)
    }

    /// The top of the empty line after the forced break that ended the text (`endBreak`), the break's line being `line`:
    /// its bottom, or below the floats a clearing break clears (`endClear`; NNTextContainer.cleared).
    private func afterEndBreak(_ offset: Int) -> Bool { endBreak ? offset > storage.length : endKept && offset >= storage.length }

    private func endLineTop(_ line: CGRect) -> CGFloat {
        max(line.maxY, endClear != 0 ? container.cleared(endClear, before: storage.length + (endBreak ? 1 : 0)) ?? 0 : 0) // (the floats before the break)
    }

    /// TextKit's head indent of a line starting at character `start`: its paragraph's first line's or the others' (the
    /// CSS text-indent less `Lines.outdent`, the negative indent every line is laid out by).
    private func headIndent(at start: Int) -> CGFloat {
        guard start < storage.length else { return 0 }
        let p = storage.attribute(.paragraphStyle, at: start, effectiveRange: nil) as? NSParagraphStyle
        let first = start == 0 || [0x0A, 0x2029].contains((storage.string as NSString).character(at: start - 1))
        return (first ? p?.firstLineHeadIndent : p?.headIndent) ?? 0
    }

    /// Size of the text for a maximum line width (CGFloat.greatestFiniteMagnitude = unconstrained). Like CSS
    /// fit-content, text that wraps takes the whole available width, not just its longest line.
    ///
    /// Text is laid out once, at the width it is measured (and later drawn) at: a layout that broke no line already
    /// has the max-content size, one that did shows the text is wider. Only an unconstrained measure lays out the
    /// max-content line on its own; with a ::first-line, whose style sizes the box (`maxContent`), it always does.
    func measure(maxWidth: CGFloat) -> CGSize {
        if let m = measured, m.width == maxWidth { return m.size }
        let size: CGSize
        if maxWidth >= .greatestFiniteMagnitude {
            size = maxContent
        } else if container.exclusions.isEmpty, !lines.percentIndent, let known = knownMaxContent ?? (firstLine != nil ? maxContent : nil), known.width <= maxWidth {
            size = known // unbroken lines are the same at any wider width (not beside floats)
        } else {
            layout(width: maxWidth)
            let used = usedRect
            // (beside floats the first line can start below them: the box reaches the last line's bottom from its top;
            // a final clearing `<br>` reaches below the floats it clears, as Chrome's block does)
            let laidOut = CGSize(width: Self.pixelCeil(max(0, used.width + lines.outdent + indentOutside(used))),
                                 height: Self.pixelCeil(container.exclusions.isEmpty ? used.height : endBreak || endKept ? endLineTop(CGRect(x: 0, y: 0, width: 0, height: used.maxY)) : used.maxY))
            // a piece TextKit cannot break wider than the width (one letter: a floated drop cap measured for its
            // min-content): its used width is the container's, neither the max-content width nor the floor
            let clamped = lines.wraps && laidOut.width >= maxWidth - 0.01 && !piecesFitLines(maxWidth) && maxWidth + 0.01 < minContentWidth
            if !breaksLines, !clamped, firstLine == nil, container.exclusions.isEmpty, !lines.percentIndent { knownMaxContent = laidOut }
            // a word wider than the line (overflow-wrap: normal) makes the box as wide as it, a line that does not wrap
            // (nowrap, pre; not one an ellipsis ends) as wide as that line: fit-content's min-content floor (the Kotlin
            // twin's measure; the Yoga callbacks keep a text wider than offered)
            let floor = clamped ? minContentWidth : overflowsWord ? laidOut.width : lines.spills && !lines.breaksAnywhere ? maxContentWidth : 0
            size = CGSize(width: max(min(knownMaxContent?.width ?? maxWidth, maxWidth), floor), height: laidOut.height)
        }
        measured = (maxWidth, size)
        return size
    }

    private var knownMaxContent: CGSize?

    /// Plain word wrapping put every line break right after a character that ends min-content's pieces (a space, a
    /// newline, a tab, a zero-width space, a hyphen, a soft hyphen: computeMinContent), so each piece lies on one line;
    /// a line holding two or more pieces fits the width (TextKit moves a word that does not fit to the next line), and
    /// a line holding one piece is measured (one letter or word wider than the width sits on a line of its own: "W" in
    /// 4 px, chat-keyboard-polish skeptic). Then min-content cannot exceed the width, and `measure` need not compute it
    /// (a CoreText line per word: 44 % of a streamed reply's measure, every token, chat-keyboard-polish). Anything else
    /// (atomics, a first line, keep-all / break-all / anywhere / line-break, ellipsis or a clamp, floats, a widened
    /// overlong word) keeps the exact path.
    private func piecesFitLines(_ width: CGFloat) -> Bool {
        guard atomics.isEmpty, firstLine == nil, !lines.breaksAnywhere, !lines.breakAll, !lines.mixedBreaks, !lines.keepAll, !lines.tailored,
              !lines.ellipsis, lines.maxLines == 0, container.exclusions.isEmpty, !overflowsWord else { return false }
        let text = storage.string as NSString
        func ends(_ c: unichar) -> Bool { c == 0x20 || c == 0x0A || c == 0x2028 || c == 0x09 || c == 0x200B || c == 0x2D || c == 0xAD }
        func space(_ c: unichar) -> Bool { c == 0x20 || c == 0x0A || c == 0x2028 || c == 0x09 || c == 0x200B }
        var fits = true
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [manager, storage] rect, _, _, glyphs, stop in
            let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
            if chars.location > 0, chars.location < text.length, !ends(text.character(at: chars.location - 1)) { fits = false; stop.pointee = true; return }
            var end = NSMaxRange(chars)
            while end > chars.location, space(text.character(at: end - 1)) { end -= 1 }
            guard end > chars.location else { return }
            // two pieces: a piece end with more of the line after it
            if (chars.location..<(end - 1)).contains(where: { ends(text.character(at: $0)) }) { return }
            let line = CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: chars.location, length: end - chars.location)))
            if CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)) + self.headIndent(at: chars.location) > min(rect.width, width) + 0.01 { fits = false; stop.pointee = true }
        }
        return fits
    }

    /// The lines' used rect: the union of the line fragments' used rects. TextKit's own (`usedRect(for:)`) can keep a
    /// union of the layouts before: with widened lines (NNTextContainer.wide, .overflowing: 72 px for two 18 px lines of an rtl word),
    /// and after glyphs moved by `alignLastLines` at other widths (starter-blog's headings, whose text starts with a
    /// `margin-left: -24px` anchor icon, an outdent, laid out at their min-content width in between: two lines of 32 px
    /// measured 397, one line 1050; corpus-height-diffs #7).
    private var usedRect: CGRect {
        var r = CGRect.null
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { line, used, _, glyphs, _ in
            // TextKit puts the used rect of a right-to-left line with nothing wide on it (an empty inline-block after a
            // <br>: a line box, CSS 2.1 §9.4.2; WPT inline-background-rtl-001) at the container's origin: its line's band
            var u = used.width == 0 && abs(used.minY - line.minY) > 0.01 ? CGRect(x: r.isNull ? used.minX : r.minX, y: line.minY, width: 0, height: used.height) : used
            u.size.width = max(0, u.width - self.spacesBeforeBreak(glyphs))
            r = r.union(u)
        }
        let extra = manager.extraLineFragmentUsedRect
        if !extra.isEmpty || extra.height > 0 { r = r.union(extra) }
        return r.isNull ? manager.usedRect(for: container) : r
    }

    /// The advance of the collapsible spaces that end a left-to-right line before a forced break (`<br>`), less the
    /// inline boxes' padding, border and margin kerned onto them (`nnBoxSpace`), which stay: CSS Text 3
    /// §4.1.2 removes them, TextKit's used rect keeps them (an inline-block "Line 1 <br>…" was a space wider than Chrome's,
    /// WPT webkit-line-clamp-024; the Kotlin twin's width(Para) leaves them out). 0 for other lines. (A negative end margin
    /// is not added: TextKit breaks the line at its glyphs, so a box narrower than them lost its last line.)
    private func spacesBeforeBreak(_ glyphs: NSRange) -> CGFloat {
        guard glyphs.length > 1 else { return 0 }
        let units = storage.string as NSString
        var g = NSMaxRange(glyphs) - 1, i = manager.characterIndexForGlyph(at: g)
        guard units.character(at: i) == 0x2028 || units.character(at: i) == 0x0A else { return 0 }
        let end = g
        var boxes: CGFloat = 0
        while g > glyphs.location {
            let j = manager.characterIndexForGlyph(at: g - 1)
            guard units.character(at: j) == 0x20, storage.attribute(.nnPreserved, at: j, effectiveRange: nil) == nil else { break }
            boxes += storage.attribute(.nnBoxSpace, at: j, effectiveRange: nil) as? CGFloat ?? 0
            g -= 1; i = j
        }
        guard g < end, (storage.attribute(.paragraphStyle, at: i, effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection != .rightToLeft else { return 0 }
        return max(0, manager.location(forGlyphAt: end).x - manager.location(forGlyphAt: g).x - max(0, boxes))
    }

    /// Every paragraph on one line. With a ::first-line, Blink measures the intrinsic widths in its style throughout
    /// (every paragraph, also after a `<br>`; `compose`) and lays the text out at that width for the height: lines in
    /// a smaller style may then wrap.
    private var maxContent: CGSize {
        if let knownMaxContent { return knownMaxContent }
        layout(width: .greatestFiniteMagnitude)
        var used = usedRect
        if firstLine != nil {
            layout(width: Self.pixelCeil(used.width))
            used.size.height = usedRect.height
        }
        let size = CGSize(width: Self.pixelCeil(max(0, used.width + lines.outdent + indentOutside(used))), height: Self.pixelCeil(used.height))
        knownMaxContent = size
        return size
    }

    /// The part of a positive `text-indent` the lines' used rect leaves out: all of it when the first line is the
    /// leftmost one (one line: an inline-block's own first line, css-inline il_indent), as it is part of the line's
    /// width (CSS Text 3 §8.1).
    private func indentOutside(_ used: CGRect) -> CGFloat {
        guard storage.length > 0, let indent = (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.firstLineHeadIndent,
              indent > 0, used.minX > 0.01 else { return 0 }
        return min(used.minX, indent)
    }

    private var maxContentWidth: CGFloat { maxContent.width }

    /// Rightward extent of an unwrapped line in CSS pixels, excluding ink (NNTextLayout.kt).
    var unwrappedRight: CGFloat { lines.spills && !isRTL ? maxContentWidth : 0 }
    /// The widest of its lines at max-content (a block that does not wrap: one per forced break) with each atomic inline's
    /// placeholder, as last laid out, replaced by `contribution(i)` (atomics[i]; NNIntrinsic: their min-content
    /// contributions). Atomics on different lines are not added up. The atomics are not laid out again (that would move
    /// their views off their lines); the text is, at the max-content width (as `maxContent`).
    func nowrapWidth(_ contribution: (Int) -> CGFloat) -> CGFloat {
        let scale = UIScreen.main.scale, total = maxContentWidth
        guard !atomics.isEmpty else { return total }
        layout(width: .greatestFiniteMagnitude)
        var lines: [(right: CGFloat, glyphs: NSRange)] = []
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { _, used, _, glyphs, _ in lines.append((used.maxX, glyphs)) }
        let widest = lines.map(\.right).max() ?? 0
        var line = Array(repeating: (atomics: CGFloat(0), contributions: CGFloat(0)), count: max(lines.count, 1))
        for (i, a) in atomics.enumerated() {
            let g = manager.glyphIndexForCharacter(at: a.index)
            let n = lines.firstIndex { NSLocationInRange(g, $0.glyphs) } ?? 0
            line[n].atomics += a.width
            line[n].contributions += contribution(i)
        }
        // each line as wide as `maxContent` makes the widest (its indent, its rounding), down to the pixel grid
        return line.indices.map { n in
            let right = n < lines.count ? lines[n].right : widest
            return max(0, floor((total - widest + right - line[n].atomics) * scale + 0.01) / scale) + line[n].contributions
        }.max() ?? 0
    }

    /// The current layout broke a line the text itself does not break (wrapped, clamped or truncated it): the text is
    /// wider than the layout width.
    private var breaksLines: Bool {
        let glyphs = manager.glyphRange(for: container)
        guard NSMaxRange(glyphs) == manager.numberOfGlyphs else { return true } // line-clamp left glyphs out
        // a nowrap line clipped at the layout width (its used width is the container's, not the text's)
        if !lines.wraps, manager.usedRect(for: container).width >= container.size.width - 0.1 { return true }
        let text = storage.string as NSString
        var broke = false
        manager.enumerateLineFragments(forGlyphRange: glyphs) { [manager] _, _, _, range, stop in
            let end = NSMaxRange(manager.characterRange(forGlyphRange: range, actualGlyphRange: nil))
            let hard = end == text.length || [0x0A, 0x0D, 0x2028, 0x2029].contains(text.character(at: end - 1))
            if !hard || manager.truncatedGlyphRange(inLineFragmentForGlyphAt: range.location).location != NSNotFound {
                broke = true
                stop.pointee = true
            }
        }
        return broke
    }

    /// Rounds up to the device pixel grid (not whole points: rows of text boxes would drift).
    private static func pixelCeil(_ v: CGFloat) -> CGFloat {
        let scale = UIScreen.main.scale
        return ceil(v * scale - 0.01) / scale
    }

    /// The widest unbreakable piece (break opportunities: spaces, and after hyphens); the whole text for nowrap.
    /// Pieces are measured as CoreText lines (with their kerning), independent of the paragraph's alignment.
    var minContentWidth: CGFloat {
        if let cachedMinContent { return cachedMinContent }
        let w = computeMinContent()
        cachedMinContent = w
        return w
    }
    private var cachedMinContent: CGFloat?

    /// Atomic inlines are left out: their placeholders break on both sides, and their boxes' min-content widths are
    /// their own (NNIntrinsic.minContentWidth).
    private func computeMinContent() -> CGFloat {
        guard lines.wraps else { return maxContentWidth }
        let placeholders = Set(atomics.map(\.index))
        let text = storage.string as NSString, styled: NSAttributedString = firstLine?.text ?? storage // `maxContent`
        var widest: CGFloat = 0, start = 0, lastWord: CGFloat?, lead: CGFloat = 0
        // (inline boxes' margins, borders and paddings are kerns, NNInlineContent.addSpacing / addBoxSpace: CoreText drops
        // a kern on a U+2060, the start edge of a box at the text's start, so those are added; at a space the line breaks
        // at, the edges kerned onto it part: the end edges of boxes closing after it stay with the word before, the start
        // edges of boxes opening there (`.nnBoxLead`) go with the word after, as Chrome's min-content (WPT
        // slice-intrinsic-size: `<span class="px-2">aaa</span> <span class="px-2">aaa</span>`))
        func word(_ end: Int, atSpace: Bool = false) {
            defer { start = end + 1 }
            lastWord = nil
            var w = lead
            lead = 0
            if atSpace, let edges = styled.attribute(.nnBoxSpace, at: end, effectiveRange: nil) as? CGFloat, edges != 0 {
                lead = styled.attribute(.nnBoxLead, at: end, effectiveRange: nil) as? CGFloat ?? 0
                w += edges - lead
            }
            guard end > start || w > 0 else { return }
            if end > start {
                let piece = styled.attributedSubstring(from: NSRange(location: start, length: end - start))
                w += CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(piece), nil, nil, nil))
                let chars = piece.string as NSString
                for i in 0..<chars.length where chars.character(at: i) == 0x2060 { w += piece.attribute(.kern, at: i, effectiveRange: nil) as? CGFloat ?? 0 }
            }
            lastWord = w
            widest = max(widest, w)
        }
        if lines.breaksAnywhere, !lines.mixedBreaks { // overflow-wrap: anywhere / break-all: any character may end a line
            // (not a space: a preserved space or tab hangs at a line's end, a collapsible one is removed there, CSS Text 3
            // §4.1.3: `\t\tXX` under pre-wrap + break-word is 1 ch wide, Chrome 157, WPT word-break-min-content-007;
            // break-spaces' spaces are no-break spaces and count)
            text.enumerateSubstrings(in: NSRange(location: 0, length: text.length), options: .byComposedCharacterSequences) { _, r, _, _ in
                start = r.location
                if !placeholders.contains(start), text.character(at: start) != 0x20 { word(NSMaxRange(r)) }
            }
            return Self.pixelCeil(widest)
        }
        let between = lines.keepAll && !lines.mixedBreaks ? [] : breaksBetweenLetters(text)
        // a run's own word-break / line-break: anywhere (Lines.mixedBreaks): its opportunities after its characters
        func mode(_ i: Int) -> BreakMode {
            (storage.attribute(.nnWordBreak, at: i, effectiveRange: nil) as? Int).flatMap(BreakMode.init) ?? lines.breakMode
        }
        for i in 0..<text.length {
            let c = text.character(at: i)
            if between.contains(i), i > start, !lines.mixedBreaks || mode(i - 1) != .keepAll { word(i); start = i } // 中文, ไทย: the line breaker's opportunities
            else if lines.mixedBreaks, i > start, let a = Unicode.Scalar(text.character(at: i - 1)), let b = Unicode.Scalar(c),
                    mode(i - 1) == .anywhere ? NSMaxRange(text.rangeOfComposedCharacterSequence(at: i - 1)) == i
                        : mode(i - 1) == .breakAll && NNInlineContent.breaksAllBetween(a, b) { word(i); start = i }
            else if lines.wrapRuns, i > start, storage.attribute(.nnOverflowWrap, at: i - 1, effectiveRange: nil) as? Int == 2,
                    NSMaxRange(text.rangeOfComposedCharacterSequence(at: i - 1)) == i { word(i); start = i } // a run's overflow-wrap: anywhere
            if c == 0x20 || c == 0x0A || c == 0x2028 || c == 0x09 || c == 0x200B && !noWrapAt(i + 1) { word(i, atSpace: true) } // spaces, <wbr>
            else if c == 0x2D, i > start, i + 1 < text.length, !noWrapAt(i + 1) { word(i + 1); start = i + 1 } // keep the hyphen
            else if c == 0xAD, i > start, i + 1 < text.length { // a soft hyphen: with the hyphen the line shows there
                let font = styled.attribute(.font, at: i, effectiveRange: nil) as? UIFont
                let h = font.map { CTLineGetTypographicBounds(CTLineCreateWithAttributedString(NSAttributedString(string: "\u{2010}", attributes: [.font: $0])), nil, nil, nil) } ?? 0
                word(i + 1); start = i + 1
                if h > 0, let last = lastWord { widest = max(widest, last + CGFloat(h)) }
            }
            else if c == 0xFFFC, placeholders.contains(i) { start = i + 1; lead = 0 }
        }
        word(text.length)
        return Self.pixelCeil(widest)
    }

    /// The line breaks min-content takes between two characters that are not spaces, in scripts written without spaces
    /// between words (CJK ideographs and kana, Hangul, Thai, Lao, Khmer, Myanmar: UAX #14 and its dictionaries): the
    /// line breaker's own opportunities (`tailoredBreaks`, `line-break` included), as Blink's min-content. Empty (no
    /// tokenizer) for other text: its words end at spaces and hyphens.
    /// A character of a script written without spaces between words (`breaksBetweenLetters`; keep-all's lines), or the
    /// Ethiopic wordspace.
    static func spaceless(_ c: unichar) -> Bool {
        (0x0E00...0x0EFF).contains(c) || (0x1000...0x109F).contains(c) || (0x1100...0x11FF).contains(c) || (0x1780...0x17FF).contains(c)
            || (0x2E80...0x9FFF).contains(c) || (0xA960...0xA97F).contains(c) || (0xAC00...0xD7FF).contains(c) || (0xF900...0xFAFF).contains(c)
            || (0xFE30...0xFE4F).contains(c) || (0xFF00...0xFFEF).contains(c) || UTF16.isLeadSurrogate(c) || UTF16.isTrailSurrogate(c) || c == 0x1361
    }

    /// The line breaker's opportunities between characters of scripts written without spaces (`breaksBetweenLetters`).
    private lazy var spacelessBreaks: Set<Int> = breaksBetweenLetters(storage.string as NSString)

    /// Thai, Lao, Myanmar, Khmer: scripts whose words UAX #14 finds by dictionary (line breaking class SA).
    static func isSoutheastAsian(_ c: unichar) -> Bool {
        (0x0E00...0x0EFF).contains(c) || (0x1000...0x109F).contains(c) || (0x1780...0x17FF).contains(c)
    }
    /// The word boundaries in Thai, Lao, Myanmar or Khmer text (`breaksBetweenLetters`); empty without such text.
    private lazy var southeastAsianWords: Set<Int> = {
        let text = storage.string as NSString
        for i in 0..<text.length where Self.isSoutheastAsian(text.character(at: i)) { return breaksBetweenLetters(text) }
        return []
    }()

    private func breaksBetweenLetters(_ text: NSString) -> Set<Int> {
        let spaceless = Self.spaceless
        var any = false
        for i in 0..<text.length where spaceless(text.character(at: i)) { any = true; break }
        guard any else { return [] }
        let (override, plain) = tailoredBreaks()
        var out = Set<Int>()
        for i in plain.union(override.keys) where i > 0 && i < text.length {
            let a = text.character(at: i - 1), b = text.character(at: i)
            guard override[i] ?? true, !noWrapAt(i), spaceless(a) || spaceless(b), ![a, b].contains(where: { [0x20, 0x09, 0x0A, 0x2028, 0x200B, 0x2060, 0xFFFC, 0xA0].contains($0) }) else { continue }
            if override[i] == nil, !plain.contains(i) { continue }
            out.insert(i)
        }
        return out
    }

    /// Whether the soft wrap opportunity before character `i` is not one (CSS Text 3 §5.1, white-space per inline): after
    /// a space the space's own run decides, between two other characters their nearest common ancestor: none inside one
    /// no-wrap inline; between two the line breaker's, as in plain text (Chrome breaks between `<span pre>口</span><span
    /// pre>口</span>`, not between `$` and `99`, where TextKit splits an overlong `$99`; the Kotlin twin's noWrapAt).
    /// Not beside an atomic inline's placeholder or its own zero-width spaces (NNInlineContent.appendAtomic): there the
    /// characters do not tell the boundary between two no-wrap inlines that each hold one, which their common ancestor
    /// decides (WPT line-breaking-030 / -032: two `white-space: pre` spans with an image each break between them).
    private func noWrapAt(_ i: Int) -> Bool {
        guard hasNoWrap, i > 0, i <= storage.length else { return false }
        let text = storage.string as NSString
        func atomic(_ k: Int) -> Bool { k >= 0 && k < text.length && text.character(at: k) == 0xFFFC }
        if atomic(i - 1) || atomic(i) || text.character(at: i - 1) == 0x200B && atomic(i - 2) || i < text.length && text.character(at: i) == 0x200B && atomic(i + 1) { return false }
        guard let before = storage.attribute(.nnNoWrap, at: i - 1, effectiveRange: nil) as? Int else { return false }
        let c = text.character(at: i - 1)
        if c == 0x20 || c == 0x09 || c == 0xA0 || i == storage.length { return true }
        guard let after = storage.attribute(.nnNoWrap, at: i, effectiveRange: nil) as? Int, after != before else {
            return storage.attribute(.nnNoWrap, at: i, effectiveRange: nil) != nil
        }
        if lines.breakAll || lines.tailored { return false } // fixBreakAll has its own opportunities
        // (Blink's ASCII table is not UAX #14's: after `-`, before a digit only in `a-1`, after `?`, before an opening bracket)
        let next = text.character(at: i)
        func alphanumeric(_ c: unichar) -> Bool { c < 0x80 && Unicode.Scalar(c).map { CharacterSet.alphanumerics.contains($0) } == true }
        if c == 0x2D, (0x30...0x39).contains(next) { return i < 2 || !alphanumeric(text.character(at: i - 2)) }
        if c == 0x2D, next < 0x80 { return Self.afterHyphen.contains(next) }
        if c < 0x80, next < 0x80, c != 0x3F, ![0x28, 0x3C, 0x5B, 0x7B].contains(next) { return true }
        return !tailoredBreaks().plain.contains(i)
    }
    private static let afterHyphen = Set("!),./:;?]|}".utf16) // no break before one
    private lazy var hasNoWrap: Bool = {
        var found = false
        storage.enumerateAttribute(.nnNoWrap, in: NSRange(location: 0, length: storage.length)) { v, _, stop in if v != nil { found = true; stop.pointee = true } }
        return found
    }()

    /// How far the ink of the glyphs that start and end the lines reaches past the text drawn in `rect` (CSS Overflow 3
    /// §2.2: ink overflow): a glyph whose outline starts before its origin or ends past its advance at the box's edge (an
    /// italic f, WPT rtl-glyph-extents' Arabic teh). Browsers paint it; the view's backing store would cut it. Only the
    /// first and last shown glyph of each line are measured; under a point it is not worth a canvas. Only the ink past the
    /// glyph's own origin and advance counts: the line itself running past the box (a nowrap line, a negative
    /// text-indent) is `overflow(width:)` and `startOverflow`'s, which the caller adds (and caps).
    func glyphOverhang(in rect: CGRect) -> UIEdgeInsets {
        guard storage.length > 0, rect.width > 0, rect.width < .greatestFiniteMagnitude else { return .zero }
        layout(width: drawnWidth(rect.width))
        let origin = drawOrigin(rect)
        var o = UIEdgeInsets.zero
        func ink(_ g: Int, _ line: CGRect, sides: Bool, top: Bool, bottom: Bool) {
            let glyph = manager.cgGlyph(at: g)
            guard glyph != 0, !manager.notShownAttribute(forGlyphAt: g),
                  let font = storage.attribute(.font, at: manager.characterIndexForGlyph(at: g), effectiveRange: nil) as? UIFont else { return }
            var gl = glyph
            let box = CTFontGetBoundingRectsForGlyphs(font, .default, &gl, nil, 1)
            guard !box.isNull, box.width > 0 else { return }
            let at = manager.location(forGlyphAt: g)
            if sides {
                let advance = CTFontGetAdvancesForGlyphs(font, .horizontal, &gl, nil, 1)
                let x = origin.x + line.minX + at.x
                // the part of the ink before the origin (after the advance) that also lies outside the box
                o.left = max(o.left, min(-box.minX, rect.minX - (x + box.minX)))
                o.right = max(o.right, min(box.maxX - advance, x + box.maxX - rect.maxX))
            }
            // a glyph taller than its line (a display font at `leading-none`: Racketshop's price) inks above the first line
            // and below the last: browsers paint that ink overflow (CSS Overflow 3 §2.2)
            let baseline = origin.y + line.minY + at.y
            if top { o.top = max(o.top, rect.minY - (baseline - box.maxY)) }
            if bottom { o.bottom = max(o.bottom, baseline - box.minY - rect.maxY) }
        }
        let all = manager.glyphRange(for: container)
        var first = true, last = NSRange(location: NSNotFound, length: 0), lastLine = CGRect.zero
        manager.enumerateLineFragments(forGlyphRange: all) { line, _, _, glyphs, _ in
            guard glyphs.length > 0 else { return }
            if first { for g in glyphs.location..<NSMaxRange(glyphs) { ink(g, line, sides: false, top: true, bottom: false) } }
            first = false
            ink(glyphs.location, line, sides: true, top: false, bottom: false)
            if glyphs.length > 1 { ink(NSMaxRange(glyphs) - 1, line, sides: true, top: false, bottom: false) }
            last = glyphs; lastLine = line
        }
        if last.location != NSNotFound { for g in last.location..<NSMaxRange(last) { ink(g, lastLine, sides: false, top: false, bottom: true) } }
        let r = { (v: CGFloat) in v >= 1 ? ceil(v) : 0 } // under a point: rounding, not worth a canvas
        return UIEdgeInsets(top: r(o.top), left: r(o.left), bottom: r(o.bottom), right: r(o.right))
    }

    /// How far a negative text-indent moves the first line before the box's start edge (CSS Text 3 §7.2): ink to paint
    /// there (a shrink-to-fit box as narrow as its text minus the indent is 0 wide, and a 0-wide view is never drawn).
    var startOverflow: CGFloat { -lines.outdent }

    /// How far the longest line runs past a box of `width` when it may (`Lines.spills`): browsers paint it there.
    /// Under a point (rounding of a label sized to its text) it is not worth a canvas.
    func overflow(width: CGFloat) -> CGFloat {
        let base = textOverflow(width: width)
        guard !overflowsLeft, hasHangingBackground, width >= 0, width < .greatestFiniteMagnitude else { return base }
        layout(width: width)
        let over = hangingReach() - width
        return max(base, over >= 1 ? over : 0)
    }

    /// Whether an inline box's background may cover white space that hangs past a line's end (`drawChip`): a chip and a
    /// preserved space or another space separator in the text.
    private lazy var hasHangingBackground: Bool = {
        guard !chips.isEmpty else { return false }
        let t = storage.string as NSString
        for i in 0..<t.length {
            let c = t.character(at: i)
            if Self.otherSpace(UInt32(c)) || c == 0x20 && storage.attribute(.nnPreserved, at: i, effectiveRange: nil) != nil { return true }
        }
        return false
    }()

    /// How far the backgrounds of hanging white space reach (`drawChip`'s rule): per line ending in preserved spaces or
    /// other space separators inside a chip, the line's start plus their advance.
    private func hangingReach() -> CGFloat {
        let units = storage.string as NSString
        var reach: CGFloat = 0
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [self] line, _, _, glyphs, _ in
            let shown = lastShown(glyphs, all: false, hanging: true)
            let chars = manager.characterRange(forGlyphRange: shown, actualGlyphRange: nil)
            guard chars.length > 0, case let i = NSMaxRange(chars) - 1, case let c = units.character(at: i),
                  Self.otherSpace(UInt32(c)) || (c == 0x20 || c == 0x09) && storage.attribute(.nnPreserved, at: i, effectiveRange: nil) != nil,
                  chips.contains(where: { NSLocationInRange(i, $0.range) }) else { return }
            reach = max(reach, line.minX + manager.location(forGlyphAt: glyphs.location).x + advance(chars))
        }
        return reach
    }

    private func textOverflow(width: CGFloat) -> CGFloat {
        if lines.ellipsis { return 0 } // its overflowing lines end with an ellipsis at the box's end edge
        if !lines.spills, lines.wraps, !lines.breaksAnywhere, !lines.breaksWords, width >= 0, width < .greatestFiniteMagnitude { layout(width: width) }
        // a width: 0 box draws all its lines outside it (TextKit's used rect stops at the fragment: an empty item's disc);
        // a lone character wider than the box (TextKit has no break inside it for fixOverlongWords to undo: an Ahem glyph
        // in a 25 px grid track, WPT grid-inline-z-axis-ordering-overlapped-items-001) overflows its line's end too
        guard lines.spills || overflowsWord || width < 1 else {
            // (one full line: TextKit's used rect stops at the box, the glyph does not; start-aligned, CSS Text 3 §7.1; its
            // max-content width is what the line holds, measured once per text, Yoga's measure has it already)
            guard width < .greatestFiniteMagnitude, manager.usedRect(for: container).width >= width - 0.5 else { return 0 }
            var count = 0
            manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { _, _, _, _, stop in count += 1; if count > 1 { stop.pointee = true } }
            guard count == 1 else { return 0 }
            let over = maxContentWidth - width
            return over >= 1 ? over : 0
        }
        let used = usedRect
        // a right-to-left word too long for its line overflows the left edge (NNTextContainer.wide), so does an unwrapped
        // line's first line past its text-indent (`overflowIndentRTL`)
        if overflowsWord, isRTL {
            let left = -used.minX >= 1 ? -used.minX : 0
            return lines.spills ? max(left, spill(width), besideFloats(width)) : left
        }
        if lines.spills { return max(spill(width), besideFloats(width)) }
        let over = (width < 1 ? max(used.maxX, minContentWidth, chipReach) : used.maxX) - width
        return over >= 1 ? over : 0
    }

    /// The widest inline box (chip) run, its trailing letter-spacing included: a marker's shape, which TextKit's used rect
    /// and the min-content width leave out at a line's end.
    private var chipReach: CGFloat {
        chips.map { NSMaxRange($0.range) <= storage.length ? advance($0.range) : 0 }.max() ?? 0
    }

    /// The advance of a range of the text: CoreText's, or the letter-spacing of a lone word joiner it drops (a marker
    /// shape's placeholder, NNInlineContent.appendMarker).
    private func advance(_ range: NSRange) -> CGFloat {
        guard range.length > 0 else { return 0 }
        let w = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: range)), nil, nil, nil))
        return w >= 0.01 ? w : (storage.attribute(.kern, at: NSMaxRange(range) - 1, effectiveRange: nil) as? CGFloat) ?? 0
    }

    /// The width text drawn in a box of `width` is laid out at: a spilling line (nowrap, pre) unbroken, as wide as it
    /// runs; otherwise the box's own, also when a word overflows its line (its line alone is wider, NNTextContainer.wide:
    /// the lines after it break and align at the box's width, as Chrome's) or a text-overflow line does (each line
    /// aligns in the box on its own: NNTextContainer.overflowing).
    private func drawnWidth(_ width: CGFloat) -> CGFloat { lines.spills ? width + spill(width) : width }

    /// A text-overflow text (`Lines.ellipsis`) of one line, left-aligned in a left-to-right box, without a text-indent,
    /// ::first-line or floats beside it (Tailwind's `truncate`): nothing aligns beside its line and it starts at the box's
    /// left edge at any width, so it is laid out at one width only, unbounded (`layout(width:)`): its measure, its
    /// max-content width and its drawing share one TextKit layout, without `widenOverflowingLines`' CoreText measure and
    /// relayout (perf-drift-9 §6.1: +1.2 % of the demo /feed scroll's instructions). Several lines, another alignment, a
    /// right-to-left box (its line starts at the right edge), an indent or floats keep that path: each line aligns in the
    /// box on its own, the indent inside it.
    private var oneLineEllipsis: Bool {
        guard lines.ellipsis, lines.maxLines == 0, firstLine == nil, lines.alignLast == nil, !lines.justifies, lines.outdent == 0, !lines.percentIndent,
              container.exclusions.isEmpty, storage.length > 0 else { return false }
        if let oneLineCache { return oneLineCache }
        let p = storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle
        let one = p?.baseWritingDirection == .leftToRight && p?.alignment == .left && (p?.firstLineHeadIndent ?? 0) == 0
            && storage.string.rangeOfCharacter(from: .newlines) == nil
        oneLineCache = one
        return one
    }

    private var oneLineCache: Bool?

    /// How far an unwrapped line beside floats runs past a box of `width` (NNTextContainer.noWrap: it starts after the
    /// floats and keeps its whole width, WPT pre-float-001): each line's run from its leftmost glyph, past the end (the
    /// start in a right-to-left paragraph).
    private func besideFloats(_ width: CGFloat) -> CGFloat {
        guard !container.exclusions.isEmpty, width >= 0, width < .greatestFiniteMagnitude else { return 0 }
        layout(width: drawnWidth(width))
        let rtl = isRTL
        var over: CGFloat = 0
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [self] line, _, _, glyphs, _ in
            let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
            guard glyphs.length > 0, chars.length > 0 else { return }
            var lo = CGFloat.greatestFiniteMagnitude
            for g in glyphs.location..<NSMaxRange(glyphs) where !manager.notShownAttribute(forGlyphAt: g) { lo = min(lo, manager.location(forGlyphAt: g).x) }
            guard lo < .greatestFiniteMagnitude else { return }
            let start = line.minX + lo
            over = max(over, rtl ? -start : start + advance(chars) - width)
        }
        return over >= 1 ? over : 0
    }

    /// How far a line that does not wrap (nowrap, pre: `Lines.spills` or `.ellipsis`) runs past a box of `width`.
    private func spill(_ width: CGFloat) -> CGFloat {
        let over = maxContentWidth - width
        return over >= 1 ? over : 0
    }

    /// How far the text's shadows reach past its glyphs (each text-shadow's offset and blur), and its underlines past
    /// the descent, nil without either: the view paints them outside its box, as browsers paint them as ink overflow.
    private(set) lazy var shadowOutsets: UIEdgeInsets? = inkOutsets(NSRange(location: 0, length: storage.length), chips: chips, more: false)

    /// How far the ink of the text in `all` reaches past its glyphs and line boxes: text-shadows, decoration lines past
    /// the descent or above the text, the outlines of `chips`; with `more` (an effect's layer, which cuts off what it
    /// does not cover) also their box-shadows and the emphasis marks and ruby annotations.
    private func inkOutsets(_ all: NSRange, chips: [Chip], more: Bool) -> UIEdgeInsets? {
        var o: UIEdgeInsets?
        func reach(_ s: NSShadow) {
            let b = s.shadowBlurRadius, x = s.shadowOffset.width, y = s.shadowOffset.height
            var r = o ?? .zero
            r.left = max(r.left, ceil(b - x)); r.right = max(r.right, ceil(b + x))
            r.top = max(r.top, ceil(b - y)); r.bottom = max(r.bottom, ceil(b + y))
            o = r
        }
        storage.enumerateAttribute(.shadow, in: all) { v, _, _ in (v as? NSShadow).map(reach) }
        storage.enumerateAttribute(.nnShadows, in: all) { v, _, _ in (v as? [NSShadow])?.forEach(reach) }
        let lineStrut = Self.metrics(strut.font, strut.lineHeight)
        // an underline drawn below its line box (text-underline-offset, a thick or double line: NNLayoutManager) is ink
        // overflow too (Android's views do not clip their drawing): against the line box's own bottom, where the descent is
        // rounded (13 px system-ui, line-height normal: 3 px; the whole line 3 px down was cut off)
        storage.enumerateAttributes(in: all) { a, _, _ in
            guard let d = a[.nnUnderline] as? NNTextDecoration, let font = a[.font] as? UIFont else { return }
            let t = d.lineThickness(font)
            let extra: CGFloat = d.style == "double" ? floor(t + 1) : d.style == "wavy" ? floor(t + 1) + NNTextDecoration.wave(t).control : 0
            // (past the descent: from the baseline, as a tight line height ends the box above the descent; a
            // relatively positioned run's line moves with it)
            let down = max(0, -Self.relativeShift(a))
            let reach = d.underlineTop(font, t) + t + extra + down
            let below = max(lineStrut.below, Self.runMetrics(a, font).below - (a[.nnBaselineShift] as? CGFloat ?? 0))
            if reach > below + 0.01 { var r = o ?? .zero; r.bottom = max(r.bottom, ceil(reach)); o = r }
        }
        // a relatively positioned inline box's text is painted where it moved (CSS Position 3 §3.4), past the line box
        storage.enumerateAttributes(in: all) { a, _, _ in
            let v = Self.relativeShift(a), font = a[.font] as? UIFont
            guard v != 0, let font else { return }
            var r = o ?? .zero
            if v > 0 { r.top = max(r.top, ceil(v)) } else { r.bottom = max(r.bottom, ceil(-v - font.descender)) }
            o = r
        }
        // glyphs taller than their line box (a line-height under the font's ascent + descent: `leading-none`, `font:
        // 45px/40px`): their tops and bottoms are ink overflow above the first and below the last line (CSS Inline 3
        // §5.1: negative half-leading); each run against a line of its own and the strut (a bound: a taller run on its
        // line only lowers the overflow)
        storage.enumerateAttributes(in: all) { a, _, _ in
            guard let font = a[.font] as? UIFont, a[.nnAtomic] == nil else { return }
            let m = Self.runMetrics(a, font)
            let shift = a[.nnBaselineShift] as? CGFloat ?? 0
            let up = CTFontGetAscent(font) + shift - max(lineStrut.above, m.above + shift)
            let down = CTFontGetDescent(font) - shift - max(lineStrut.below, m.below - shift)
            guard up >= 1 || down >= 1 else { return } // under a point: rounding, not worth a canvas
            var r = o ?? .zero; r.top = max(r.top, ceil(up)); r.bottom = max(r.bottom, ceil(down)); o = r
        }
        // inline boxes' backgrounds and borders paint their content area (the font's ascent and descent, NNFonts
        // cssAscentExact) and their vertical padding and borders whatever the line height (CSS 2.1 §10.8.1: a line box
        // shorter than them does not cut them; Chrome: a 16 px Courier span with line-height: 16px is 18 px tall, a CSS
        // px above and below its line), the ::first-line's background too: ink overflow above the first and below the
        // last line, each against its run's line and the strut. Any part of a px: a cut row of a background shows.
        var painted = chips.filter { $0.color != nil || $0.borderWidth > 0 || $0.sides != nil }.map { ($0.range, $0.ascent + $0.padTop, $0.descent + $0.padBottom, lineStrut) }
        if firstLine?.background != nil, storage.length > 0, let f = firstLine?.strut { // (its line: the ::first-line's strut)
            painted.append((NSRange(location: 0, length: 1), f.font.cssAscentExact, f.font.cssDescentExact, Self.metrics(f.font, f.lineHeight)))
        }
        for (range, ascent, descent, line) in painted where range.length > 0 && range.location < storage.length {
            let a = storage.attributes(at: range.location, effectiveRange: nil)
            let m = Self.runMetrics(a, a[.font] as? UIFont ?? strut.font)
            let shift = a[.nnBaselineShift] as? CGFloat ?? 0
            let up = ascent + shift - max(line.above, m.above + shift), down = descent - shift - max(line.below, m.below - shift)
            guard up > 0.01 || down > 0.01 else { continue }
            var r = o ?? .zero; r.top = max(r.top, ceil(up)); r.bottom = max(r.bottom, ceil(down)); o = r
        }
        // an overline grows up from the text top (drawOverline): above the box when the line has no half-leading
        storage.enumerateAttributes(in: all) { a, _, _ in
            guard let d = a[.nnOverline] as? NNTextDecoration, let font = a[.font] as? UIFont else { return }
            let t = d.lineThickness(font)
            let extra: CGFloat = d.style == "double" ? floor(t + 1) : d.style == "wavy" ? floor(t + 1) + NNTextDecoration.wave(t).control : 0
            var r = o ?? .zero; r.top = max(r.top, ceil(t + extra)); o = r
        }
        // inline boxes' outlines reach past their fragments (drawOutline)
        if let d = chips.map({ $0.outlineWidth > 0 ? $0.outlineWidth + max($0.outlineOffset, 0) + max($0.padLeft, $0.padTop) : 0 }).max(), d > 0 {
            var r = o ?? .zero
            r.left = max(r.left, ceil(d)); r.right = max(r.right, ceil(d)); r.top = max(r.top, ceil(d)); r.bottom = max(r.bottom, ceil(d))
            o = r
        }
        // inline boxes' box-shadows (CSS Backgrounds 3 §7.1: offset, blur radius, spread) are ink overflow: past the
        // paragraph's box they were cut at its edge (WPT slice-inline-fragmentation-003: a 10 px spread at the line start)
        for c in chips { for sh in c.shadows {
            let b = sh.blur + sh.spread, x = sh.offset.width, y = sh.offset.height
            var r = o ?? .zero
            r.left = max(r.left, ceil(b - x)); r.right = max(r.right, ceil(b + x)); r.top = max(r.top, ceil(b - y)); r.bottom = max(r.bottom, ceil(b + y))
            o = r
        } }
        guard more else { return o }
        storage.enumerateAttributes(in: all) { a, _, _ in // marks over (under) the text, ruby over it
            var r = o ?? .zero
            if let e = a[.nnEmphasis] as? NNTextMarks.Emphasis {
                if e.under { r.bottom = max(r.bottom, ceil(e.mark.ascent + e.mark.descent)) } else { r.top = max(r.top, ceil(e.mark.ascent + e.mark.descent)) }
            }
            if let m = a[.nnRuby] as? NNTextMarks.Ruby { r.top = max(r.top, ceil(m.mark.ascent + m.mark.descent)) }
            if r != .zero { o = r }
        }
        return o
    }

    /// The ink of the glyphs of `range` drawn at `origin`: their bounding boxes (CTFontGetBoundingRectsForGlyphs) where
    /// they are on their lines.
    private func glyphInk(_ range: NSRange, origin: CGPoint) -> CGRect {
        var ink = CGRect.null
        let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        for g in glyphs.location..<NSMaxRange(glyphs) {
            guard let font = storage.attribute(.font, at: manager.characterIndexForGlyph(at: g), effectiveRange: nil) as? UIFont else { continue }
            var glyph = manager.cgGlyph(at: g), box = CGRect.zero
            CTFontGetBoundingRectsForGlyphs(font as CTFont, .horizontal, &glyph, &box, 1)
            guard !box.isEmpty else { continue }
            let line = manager.lineFragmentRect(forGlyphAt: g, effectiveRange: nil), at = manager.location(forGlyphAt: g)
            ink = ink.union(CGRect(x: origin.x + line.minX + at.x + box.minX, y: origin.y + line.minY + at.y - box.maxY, width: box.width, height: box.height))
        }
        return ink
    }

    /// How far a run's `position: relative` offset raises it (negative: lowers; NNInlineContent's `visualShift`): its
    /// baseline offset less the vertical-align shift the line box made room for.
    private static func relativeShift(_ a: [NSAttributedString.Key: Any]) -> CGFloat {
        ((a[.baselineOffset] as? CGFloat) ?? 0) - ((a[.nnBaselineShift] as? CGFloat) ?? 0)
    }

    func draw(in rect: CGRect) { draw(in: rect, effect: nil) }

    /// `effect`: the content of `effects[effect]` only (its layer); nil: all the rest.
    func draw(in rect: CGRect, effect: Int?, band: Bool = false) {
        layout(width: drawnWidth(rect.width))
        let ellipsis = blockEllipsis(width: drawnWidth(rect.width)) // (the glyphs it cuts are cut in every layer)
        let all = ellipsis?.shown ?? manager.glyphRange(for: container)
        let origin = drawOrigin(rect)
        // text-overflow: what each ellipsis hides is clipped away in every layer (whole glyphs: the cuts are glyph edges)
        let cuts = lines.ellipsis || lines.wrapEllipsis ? textOverflowEllipses(in: rect) : []
        let clipped = !cuts.isEmpty ? UIGraphicsGetCurrentContext() : nil
        if let ctx = clipped { ctx.saveGState(); Self.clipOut(cuts, in: ctx) }
        let ranges = effects.map { manager.glyphRange(forCharacterRange: $0.chip.range, actualCharacterRange: nil) }
        var glyphs = effect.map { NSIntersectionRange(all, ranges[$0]) } ?? all
        // For long text blocks (e.g. clipped overflow:hidden <pre> previews or text band slices), restrict TextKit
        // drawing to glyphs intersecting the context's clip rect so off-clip lines are never rasterized.
        if effect == nil, band || glyphs.length > 256, !lines.ellipsis, !lines.wrapEllipsis, let ctx = UIGraphicsGetCurrentContext() {
            let clip = ctx.boundingBoxOfClipPath
            if !clip.isNull, !clip.isInfinite, clip.width > 0, clip.height > 0 {
                let pad: CGFloat = max(64, max(shadowOutsets?.top ?? 0, shadowOutsets?.bottom ?? 0) + 32)
                // TextKit also measures glyphs outside the bitmap when asked to draw them.
                // Keep one em plus the ink overflow around a band. Retain the wider
                // allowance for ruby and emphasis marks outside their line fragments.
                let dy = band && !hasMarks ? max(12, ceil(strut.font.pointSize))
                    + max(shadowOutsets?.top ?? 0, shadowOutsets?.bottom ?? 0) : pad
                let local = clip.offsetBy(dx: -origin.x, dy: -origin.y).insetBy(dx: -pad, dy: -dy)
                glyphs = NSIntersectionRange(glyphs, manager.glyphRange(forBoundingRect: local, in: container))
            }
        }
        let skip = effect == nil ? ranges : []
        let chips = effects.isEmpty ? self.chips : self.chips.filter { c in
            func within(_ e: Effect) -> Bool { c.range.location >= e.chip.range.location && NSMaxRange(c.range) <= NSMaxRange(e.chip.range) }
            return effect.map { within(effects[$0]) } ?? !effects.contains(where: within)
        }
        let shown = skip.isEmpty ? [glyphs] : Self.pieces(glyphs, minus: skip)
        if effect == nil, let ctx = UIGraphicsGetCurrentContext() {
            if let bg = firstLine?.background, manager.numberOfGlyphs > 0 { // ::first-line's background (the Kotlin twin's chip)
                var line = NSRange()
                manager.lineFragmentRect(forGlyphAt: 0, effectiveRange: &line)
                let font = firstLine!.strut.font
                var r = manager.characterRange(forGlyphRange: line, actualGlyphRange: nil)
                let text = storage.string as NSString // not its trailing spaces (the ::first-line box ends with the content)
                while r.length > 0, [0x20, 0x09, 0x0A, 0x2028].contains(Int(text.character(at: NSMaxRange(r) - 1))) { r.length -= 1 }
                drawChip(Chip(range: r, color: bg, borderColor: nil, borderWidth: 0, radius: 0,
                              padLeft: 0, padRight: 0, marginRight: 0, padTop: 0, padBottom: 0, ascent: font.cssAscentExact, descent: font.cssDescentExact),
                         origin: origin, in: ctx)
            }
        }
        if paintsChips || !effects.isEmpty, let ctx = UIGraphicsGetCurrentContext() {
            drawInTreeOrder(glyphs, skip: skip, chips: chips, origin: origin, rect: rect, in: ctx)
        } else {
            drawText(glyphs, origin: origin, rect: rect)
        }
        if let ctx = UIGraphicsGetCurrentContext() {
            for chip in chips where chip.outlineWidth > 0 { drawOutline(chip, origin: origin, in: ctx) }
        }
        if hasMarks, let ctx = UIGraphicsGetCurrentContext() { for r in shown { drawMarks(r, origin: origin, in: ctx) } }
        if hasOverline { for r in shown { drawOverlines(r, origin: origin) } }
        clipped?.restoreGState()
        if effect == nil, let e = ellipsis, let font = e.text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont {
            drawEllipsis(e.text, at: CGPoint(x: origin.x + e.x, y: origin.y + e.baseline - font.ascender))
        }
        if effect == nil {
            for c in cuts { let font = c.text.attribute(.font, at: 0, effectiveRange: nil) as! UIFont; drawEllipsis(c.text, at: CGPoint(x: c.x, y: c.baseline - font.ascender)) }
        }
    }

    /// "…" in the block container's font (its ::first-line's on the first line) and colour: an ellipsis is styled as the
    /// block, not as the run it cuts (CSS Overflow 3 §3.1; Chrome 157 draws a truncated `<b class=red>`'s in the block's
    /// colour and size, line-clamp's too).
    private func ellipsisText(firstLine first: Bool) -> NSAttributedString {
        var a = (first ? firstLine?.ellipsisStyle : nil) ?? lines.ellipsisStyle
        a[.font] = (first ? firstLine?.strut.font : nil) ?? strut.font
        return NSAttributedString(string: "\u{2026}", attributes: a)
    }

    /// An ellipsis at `p` (its top left) with the block's text-shadows beneath it, the last at the bottom: each a pass
    /// drawn `far` to the left whose shadow lands back in place, as `drawShadows` draws the runs' (only the shadow shows).
    private func drawEllipsis(_ e: NSAttributedString, at p: CGPoint) {
        if let list = e.attribute(.nnShadows, at: 0, effectiveRange: nil) as? [NSShadow] {
            let far: CGFloat = 1e5
            for shadow in list.reversed() {
                let pass = NSMutableAttributedString(attributedString: e), moved = NSShadow()
                moved.shadowOffset = CGSize(width: shadow.shadowOffset.width + far, height: shadow.shadowOffset.height)
                moved.shadowBlurRadius = shadow.shadowBlurRadius
                moved.shadowColor = shadow.shadowColor
                pass.addAttributes([.shadow: moved, .foregroundColor: UIColor.black], range: NSRange(location: 0, length: pass.length))
                pass.draw(at: CGPoint(x: p.x - far, y: p.y))
            }
        }
        e.draw(at: p)
    }

    /// A line's `text-overflow` ellipsis (`textOverflowEllipses`), in the drawing rect's coordinates: the line's band
    /// (`top`, `bottom`: unbounded above the first line and below the last), where what it shows ends (`cut`: what is
    /// past it, right of it or left of it in a right-to-left paragraph, is hidden), the ellipsis' left edge and the line's
    /// baseline.
    struct TextOverflow { let top: CGFloat, bottom: CGFloat, cut: CGFloat, x: CGFloat, baseline: CGFloat, rtl: Bool, text: NSAttributedString }

    /// text-overflow: ellipsis (CSS Overflow 3 §3.1) for text drawn in `rect` (laid out unbroken, `Lines.ellipsis`): each
    /// line overflowing the box's end edge (its right; its left in a right-to-left paragraph) hides what does not fit
    /// before an ellipsis there. Visually, after layout (bidi: WPT text-overflow-027 hides the visual end of an
    /// overridden run), whole glyphs and whole atomic inlines (one partly in the way too: text-overflow-010), then the
    /// collapsible spaces just before it; the ellipsis follows what is shown (Chrome 157). The Kotlin twin cuts each line
    /// in its text order, as a line of one direction is.
    private func textOverflowEllipses(in rect: CGRect) -> [TextOverflow] {
        func beside(_ line: CGRect) -> Bool { container.exclusions.contains { !$0.isZero && $0.top < line.maxY && $0.bottom > line.minY } }
        guard manager.numberOfGlyphs > 0 else { return [] }
        let origin = drawOrigin(rect), text = storage.string as NSString, all = manager.glyphRange(for: container)
        let atomicWidth = Dictionary(atomics.map { ($0.index, $0.width) }, uniquingKeysWith: max)
        var out: [TextOverflow] = []
        manager.enumerateLineFragments(forGlyphRange: all) { [self] line, used, _, glyphs, _ in
            let rtl = (storage.attribute(.paragraphStyle, at: manager.characterIndexForGlyph(at: glyphs.location), effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
            // (beside a float the line's text runs past its fragment and used rect: its glyphs' extent)
            let ink = beside(line) ? manager.boundingRect(forGlyphRange: glyphs, in: container) : used
            let left = origin.x + min(used.minX, ink.minX), right = origin.x + max(used.maxX, ink.maxX)
            // the line box's end edge (§3.1): floats beside the line shorten it (WPT text-overflow-006: "PASS…" before a
            // right float of 4 spaces in a 9.5ch box)
            let floats = container.exclusions.filter { $0.top < line.maxY && $0.bottom > line.minY }
            let startEdge = rect.minX + (floats.map(\.left).max() ?? 0), endEdge = rect.maxX - (floats.map(\.right).max() ?? 0)
            guard rtl ? left < startEdge - 0.5 : right > endEdge + 0.5 else { return }
            let e = ellipsisText(firstLine: glyphs.location == 0), w = e.size().width
            // each glyph's extent on the line: from where it is drawn to where the next one is (TextKit's rect of a
            // right-to-left glyph is wider than its advance); an atomic's placeholder (a glyph TextKit does not show, its
            // width a kern): its box where `atomicOrigins` puts it; and whether it is a space
            var pieces: [(minX: CGFloat, maxX: CGFloat, space: Bool)] = []
            var starts: [(x: CGFloat, atomic: CGFloat?, space: Bool)] = []
            for g in glyphs.location..<NSMaxRange(glyphs) {
                let c = manager.characterIndexForGlyph(at: g), w = atomicWidth[c]
                guard w != nil || !manager.notShownAttribute(forGlyphAt: g) else { continue }
                starts.append((origin.x + line.minX + manager.location(forGlyphAt: g).x, w, c < text.length && text.character(at: c) == 0x20))
            }
            starts.sort { $0.x < $1.x }
            for (k, p) in starts.enumerated() {
                let next = k + 1 < starts.count ? starts[k + 1].x : max(right, p.x)
                pieces.append((p.x, p.atomic.map { p.x + $0 } ?? next, p.space))
            }
            // the line's first character or atomic inline is clipped, not ellipsed (§3.2: WPT text-overflow-016's
            // 60 px inline-block stays, the ellipsis after it clipped by the box): the cut is never before its end (alone
            // on a wrapped line, an atomic wider than the box is all there is to cut)
            let first = rtl ? pieces.last(where: { $0.maxX > $0.minX }) : pieces.first(where: { $0.maxX > $0.minX })
            let rest = pieces.filter { $0.minX != first?.minX }
            var cut: CGFloat
            if rtl {
                let limit = startEdge + w
                cut = rest.filter { $0.minX < limit - 0.01 }.map(\.maxX).max() ?? startEdge
                while let s = rest.first(where: { $0.space && $0.maxX > $0.minX && abs($0.minX - cut) < 0.01 }) { cut = s.maxX }
                cut = min(cut, first?.minX ?? cut)
            } else {
                let limit = endEdge - w
                cut = rest.filter { $0.maxX > limit + 0.01 }.map(\.minX).min() ?? endEdge
                while let s = rest.first(where: { $0.space && $0.maxX > $0.minX && abs($0.maxX - cut) < 0.01 }) { cut = s.minX }
                cut = max(cut, first?.maxX ?? cut)
            }
            let top = glyphs.location == all.location, last = NSMaxRange(glyphs) >= NSMaxRange(all)
            out.append(TextOverflow(top: top ? -1e6 : origin.y + line.minY, bottom: last ? 1e6 : origin.y + line.maxY, cut: cut,
                                    x: rtl ? cut - w : cut, baseline: origin.y + lineBaseline(glyphs.location), rtl: rtl, text: e))
        }
        return out
    }

    /// A line-clamp's block ellipsis (CSS Overflow 4 §4.1): when content follows the last line (glyphs past the clamp, or
    /// the container's content after the text: `ellipsisAfter`), the line keeps its own content, laid out as any line,
    /// and ends with "…" in the block container's font and colour (`ellipsisText`); glyphs at its end make room when the ellipsis does
    /// not fit in `width` (the Kotlin breaker cuts the same way). The glyphs to draw and where the ellipsis goes (its
    /// left edge and the line's baseline, in the container's coordinates); nil: no ellipsis. TextKit's own truncation
    /// is not used: it lays the paragraph's rest out on the last line and cuts it mid-word ("lines t…"; Chrome: "lines…").
    /// A right-to-left line gets it on its left.
    private func blockEllipsis(width: CGFloat) -> (shown: NSRange, x: CGFloat, baseline: CGFloat, text: NSAttributedString)? {
        guard lines.maxLines > 0 else { return nil }
        let glyphs = manager.glyphRange(for: container)
        guard glyphs.length > 0, NSMaxRange(glyphs) < manager.numberOfGlyphs || lines.ellipsisAfter else { return nil }
        let last = NSMaxRange(glyphs) - 1
        var line = NSRange()
        manager.lineFragmentRect(forGlyphAt: last, effectiveRange: &line)
        let used = manager.lineFragmentUsedRect(forGlyphAt: last, effectiveRange: nil)
        let chars = manager.characterRange(forGlyphRange: line, actualGlyphRange: nil)
        let text = storage.string as NSString
        func trimmed(_ e: Int) -> Int { var e = e; while e > chars.location, [0x0A, 0x0D, 0x2028, 0x2029, 0x20].contains(Int(text.character(at: e - 1))) { e -= 1 }; return e }
        var end = trimmed(NSMaxRange(chars))
        let attrs = storage.attributes(at: max(chars.location, end - 1), effectiveRange: nil)
        let ellipsis = ellipsisText(firstLine: line.location == 0)
        let w = ellipsis.size().width, baseline = lineBaseline(line.location)
        // a right-to-left line ends on its left: the ellipsis goes left of what is shown, which loses characters off its
        // end while the ellipsis would cross the box's left edge (Chrome 157; the Kotlin twin's cut)
        let rtl = (attrs[.paragraphStyle] as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
        func endX(_ e: Int) -> CGFloat {
            guard e > chars.location else { return rtl ? used.maxX : used.minX }
            let r = manager.boundingRect(forGlyphRange: manager.glyphRange(forCharacterRange: NSRange(location: chars.location, length: e - chars.location), actualCharacterRange: nil), in: container)
            return rtl ? r.minX : r.maxX
        }
        var x = endX(end)
        let full = (end, x)
        // cut while what is shown and the ellipsis are wider than the line's room, as Chrome 157: a line that fits with it
        // is not cut, its ellipsis after it, clipped past an aligned line's end (`text-right`: "XX XXXXX" kept whole in
        // 200 px; the Kotlin twin's cut). The line starts where its first glyph is (its alignment), its room is the box's
        // less its indent.
        let room = width - headIndent(at: chars.location) - lines.outdent
        let lineStart: CGFloat = {
            let r = manager.boundingRect(forGlyphRange: manager.glyphRange(forCharacterRange: NSRange(location: chars.location, length: max(1, end - chars.location)), actualCharacterRange: nil), in: container)
            return rtl ? r.maxX : r.minX
        }()
        func overflows(_ x: CGFloat) -> Bool { (rtl ? lineStart - x : x - lineStart) + w > room + 0.5 }
        while overflows(x), end > chars.location { // room for it: whole characters off the end, then the spaces before
            end = trimmed(text.rangeOfComposedCharacterSequence(at: end - 1).location)
            // (left-to-right text ending a right-to-left line keeps its left edge as it loses characters: such a mixed
            // line stays uncut, its ellipsis left of it, as before; the Kotlin twin cuts it in text order: TEXT-16)
            if rtl, endX(end) <= x + 0.01 { (end, x) = full; break }
            x = endX(end)
        }
        let shown = end < NSMaxRange(chars) ? NSRange(location: glyphs.location, length: manager.glyphIndexForCharacter(at: end) - glyphs.location) : glyphs
        return (shown, rtl ? x - w : x, baseline, ellipsis)
    }

    /// The text's lines at a content width, unclamped (NNDocument.resolveLineClamps counts a clamp container's lines).
    func lineCount(width: CGFloat) -> Int {
        let clamp = container.maximumNumberOfLines
        if clamp != 0 { container.maximumNumberOfLines = 0 }
        layout(width: width)
        var n = 0
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { _, _, _, _, _ in n += 1 }
        if clamp != 0 { container.maximumNumberOfLines = clamp }
        return n
    }

    /// A clamp set after the text was built (NNDocument.resolveLineClamps: the line-clamp of a container reaching into
    /// this block, or none): `n` lines (0: none), an ellipsis on the last also when the text ends there. True if changed.
    func clamp(_ n: Int, ellipsisAfter: Bool) -> Bool {
        guard n != lines.maxLines || ellipsisAfter != lines.ellipsisAfter else { return false }
        cachedOrigins = nil
        (lines.maxLines, lines.ellipsisAfter) = (n, ellipsisAfter)
        container.maximumNumberOfLines = n
        let clips = storage.length > 0 && (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.lineBreakMode == .byClipping
        lines.spills = clips && n == 0 && !lines.ellipsis
        (measured, knownMaxContent) = (nil, nil)
        return true
    }

    /// `r` without the ranges `skip` (sorted or not), in order.
    private static func pieces(_ r: NSRange, minus skip: [NSRange]) -> [NSRange] {
        var out: [NSRange] = [], at = r.location
        for s in skip.sorted(by: { $0.location < $1.location }) where s.length > 0 && NSMaxRange(s) > at && s.location < NSMaxRange(r) {
            if s.location > at { out.append(NSRange(location: at, length: s.location - at)) }
            at = max(at, NSMaxRange(s))
        }
        if NSMaxRange(r) > at { out.append(NSRange(location: at, length: NSMaxRange(r) - at)) }
        return out
    }

    /// Effect `i`'s fragments' union (border boxes) and its first fragment in `rect`'s coordinates; nil when it is on
    /// no line.
    /// `ink`: what its layer draws (CSS Overflow 3 §2.2 ink overflow: its glyphs, their text-shadows, decorations and
    /// marks, its boxes' shadows and outlines), which the layer covers (NNInlineEffectLayer.place).
    func effectBox(_ i: Int, in rect: CGRect) -> (union: CGRect, first: CGRect, ink: CGRect)? {
        guard i < effects.count else { return nil }
        layout(width: drawnWidth(rect.width))
        let origin = drawOrigin(rect), range = effects[i].chip.range
        let frags = fragments(effects[i].chip, origin: origin)
        let u = frags.reduce(CGRect.null) { $0.union($1) }
        guard !u.isNull else { return nil }
        let inner = chips.filter { $0.range.location >= range.location && NSMaxRange($0.range) <= NSMaxRange(range) }
        let o = inkOutsets(range, chips: inner, more: true) ?? .zero
        return (u, frags[0], u.union(glyphInk(range, origin: origin)).inset(by: UIEdgeInsets(top: -o.top, left: -o.left, bottom: -o.bottom, right: -o.right)))
    }

    /// Some inline box paints a background, border or shadow (else the text is drawn in one pass).
    private lazy var paintsChips: Bool = chips.contains { $0.color != nil || $0.borderColor != nil && $0.borderWidth > 0 || $0.sides != nil || !$0.shadows.isEmpty || $0.clipsText }

    /// The glyphs of `shown` with their run backgrounds and text-shadows (beneath them).
    private func drawText(_ shown: NSRange, origin: CGPoint, rect: CGRect) {
        guard shown.length > 0 else { return }
        manager.drawBackground(forGlyphRange: shown, at: origin)
        if hasShadowList, let ctx = UIGraphicsGetCurrentContext() { drawShadows(shown, origin: origin, rect: rect, in: ctx) }
        manager.drawGlyphs(forGlyphRange: shown, at: origin)
    }

    /// The inline boxes and the text in tree order, line by line (CSS 2.1 Appendix E step 7, Blink's fragment order): on
    /// each line, each box's fragment (its shadows, then its background and border) before the content from where the
    /// box starts, so it covers the text of the boxes before it (`box-shadow-overlapping-001`) and an inner box's
    /// background is over its outer one's (a highlighted span inside a link with a background). The Kotlin twin's
    /// Laid.draw.
    /// `skip`: the effects' glyphs (painted in their own layers), `chips`: the boxes of this pass.
    /// A `background-clip: text` box's background is drawn with its other backgrounds, under its glyphs (Backgrounds 4
    /// §2.1: only clipped to them; a translucent text colour shows the fill through, WPT clip-text-inline), a line's
    /// fragments with that line (over an outer box's background there).
    private func drawInTreeOrder(_ shown: NSRange, skip: [NSRange], chips: [Chip], origin: CGPoint, rect: CGRect, in ctx: CGContext) {
        let painted = chips.filter { $0.color != nil || $0.borderColor != nil && $0.borderWidth > 0 || $0.sides != nil || !$0.shadows.isEmpty || $0.polygon != nil || $0.clipsText }
        let ranges = painted.map { manager.glyphRange(forCharacterRange: $0.range, actualCharacterRange: nil) }
        func text(_ r: NSRange) {
            if skip.isEmpty { drawText(r, origin: origin, rect: rect) } else { for p in Self.pieces(r, minus: skip) { drawText(p, origin: origin, rect: rect) } }
        }
        manager.enumerateLineFragments(forGlyphRange: shown) { _, _, _, lineGlyphs, _ in
            let line = NSIntersectionRange(lineGlyphs, shown)
            var at = line.location
            for (chip, glyphs) in zip(painted, ranges) where NSIntersectionRange(glyphs, lineGlyphs).length > 0 {
                let from = max(glyphs.location, line.location)
                if from > at { text(NSRange(location: at, length: from - at)); at = from }
                if !chip.shadows.isEmpty { self.drawShadows(chip, origin: origin, line: lineGlyphs, in: ctx) }
                self.drawChip(chip, origin: origin, line: lineGlyphs, in: ctx)
                if chip.clipsText { self.drawClippedBackground(chip, origin: origin, line: lineGlyphs, in: ctx) }
            }
            if NSMaxRange(line) > at { text(NSRange(location: at, length: NSMaxRange(line) - at)) }
        }
    }

    private lazy var hasShadowList: Bool = {
        var found = false
        storage.enumerateAttribute(.nnShadows, in: NSRange(location: 0, length: storage.length)) { v, _, stop in
            if v != nil { found = true; stop.pointee = true }
        }
        return found
    }()

    /// The text-shadows of the runs (CSS Text Decoration 3 §4: beneath all the text, the last at the bottom, each with
    /// the decorations): per shadow, the run's glyphs and decoration lines are drawn `far` to the left (outside the view)
    /// with a context shadow offset back to where the shadow goes, so only the shadow lands in the view. UIKit puts the
    /// scale and the flip in the context's base CTM, so shadow offsets and blur are in points, y down, as NSShadow's.
    /// The glyphs are drawn opaque for the passes (only their shadow lands in the view): the shadow is in its own color
    /// whatever the text's alpha, as Blink's (`color: transparent` text keeps its shadow; the Kotlin twin's ShadowPaint.pass).
    private func drawShadows(_ shown: NSRange, origin: CGPoint, rect: CGRect, in ctx: CGContext) {
        let far = (rect.width + 4096).rounded()
        // the glyphs' fill swapped at drawing (NNLayoutManager.ink): editing the storage's colors would invalidate the
        // layout and drop the glyph moves of alignLastLines (a justified line drawn unjustified)
        manager.ink = UIColor.black.cgColor
        defer { manager.ink = nil }
        storage.enumerateAttribute(.nnShadows, in: NSRange(location: 0, length: storage.length)) { v, range, _ in
            guard let list = v as? [NSShadow] else { return }
            let glyphs = NSIntersectionRange(manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil), shown)
            guard glyphs.length > 0 else { return }
            for shadow in list.reversed() {
                ctx.saveGState()
                ctx.setShadow(offset: CGSize(width: shadow.shadowOffset.width + far, height: shadow.shadowOffset.height),
                              blur: shadow.shadowBlurRadius, color: (shadow.shadowColor as? UIColor)?.cgColor)
                let at = CGPoint(x: origin.x - far, y: origin.y)
                manager.drawGlyphs(forGlyphRange: glyphs, at: at)
                if hasOverline { drawOverlines(glyphs, origin: at) }
                ctx.restoreGState()
            }
        }
    }

    /// The glyphs alone in opaque black, at the place `draw(in:)` puts them: the mask of `background-clip: text`
    /// (NNTextView): the glyphs' fill swapped at drawing (NNLayoutManager.ink).
    /// Its decoration lines too, whatever their colour (Backgrounds 4 §2.1: the text's painted shape; WPT
    /// clip-text-text-decorations: `color: transparent` decorations clip the background as Chrome).
    func drawGlyphMask(in rect: CGRect) {
        layout(width: drawnWidth(rect.width))
        // text-overflow: the glyphs as drawn (Backgrounds 4 §2.1; Chrome 158 clips to the "…" too): what an ellipsis
        // hides is out of the mask, the "…" in (WPT clip-text-ellipsis), as `draw(in:effect:)` paints them
        let ellipsis = blockEllipsis(width: drawnWidth(rect.width))
        let cuts = lines.ellipsis || lines.wrapEllipsis ? textOverflowEllipses(in: rect) : []
        let ctx = cuts.isEmpty ? nil : UIGraphicsGetCurrentContext()
        if let ctx { ctx.saveGState(); Self.clipOut(cuts, in: ctx) }
        manager.ink = UIColor.black.cgColor
        manager.decorationInk = true
        let glyphs = ellipsis?.shown ?? manager.glyphRange(for: container), origin = drawOrigin(rect)
        manager.drawGlyphs(forGlyphRange: glyphs, at: origin)
        if hasOverline { drawOverlines(glyphs, origin: origin) }
        manager.ink = nil
        manager.decorationInk = false
        ctx?.restoreGState()
        func ink(_ e: NSAttributedString, _ x: CGFloat, _ baseline: CGFloat) {
            guard let font = e.attribute(.font, at: 0, effectiveRange: nil) as? UIFont else { return }
            NSAttributedString(string: e.string, attributes: [.font: font, .foregroundColor: UIColor.black]).draw(at: CGPoint(x: x, y: baseline - font.ascender))
        }
        if let e = ellipsis { ink(e.text, origin.x + e.x, origin.y + e.baseline) }
        for c in cuts { ink(c.text, c.x, c.baseline) }
    }

    /// Clips away what each `text-overflow` ellipsis hides (whole glyphs: the cuts are glyph edges).
    private static func clipOut(_ cuts: [TextOverflow], in ctx: CGContext) {
        ctx.addRect(CGRect(x: -1e6, y: -1e6, width: 2e6, height: 2e6))
        for c in cuts { ctx.addRect(CGRect(x: c.rtl ? -1e6 : c.cut, y: c.top, width: c.rtl ? c.cut + 1e6 : 1e6, height: c.bottom - c.top)) }
        ctx.clip(using: .evenOdd)
    }

    private lazy var hasOverline: Bool = {
        var found = false
        storage.enumerateAttribute(.nnOverline, in: NSRange(location: 0, length: storage.length)) { v, _, stop in
            if v != nil { found = true; stop.pointee = true }
        }
        return found
    }()

    /// Overlines, per line fragment of each run that has one (TextKit draws underlines and line-throughs).
    private func drawOverlines(_ shown: NSRange, origin: CGPoint) {
        storage.enumerateAttribute(.nnOverline, in: NSRange(location: 0, length: storage.length)) { v, range, _ in
            guard v != nil else { return }
            let glyphs = NSIntersectionRange(manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil), shown)
            guard glyphs.length > 0 else { return }
            manager.enumerateLineFragments(forGlyphRange: glyphs) { [manager] line, _, _, lineGlyphs, _ in
                let part = NSIntersectionRange(glyphs, lineGlyphs)
                guard part.length > 0 else { return }
                manager.drawOverline(part, lineRect: line, origin: origin)
            }
        }
    }

    private lazy var hasMarks: Bool = {
        var found = false
        storage.enumerateAttributes(in: NSRange(location: 0, length: storage.length)) { a, _, stop in
            if a[.nnRuby] != nil || a[.nnEmphasis] != nil { found = true; stop.pointee = true }
        }
        return found
    }()

    /// Ruby annotations centered over their bases, emphasis marks over (under) each character that takes one.
    private func drawMarks(_ shown: NSRange, origin: CGPoint, in ctx: CGContext) {
        let all = NSRange(location: 0, length: storage.length)
        /// The baseline (container coordinates) and font of the line holding glyph `g`.
        func baseline(_ g: Int) -> CGFloat {
            manager.lineFragmentRect(forGlyphAt: g, effectiveRange: nil).minY + manager.location(forGlyphAt: g).y
        }
        storage.enumerateAttribute(.nnRuby, in: all) { v, range, _ in
            guard let r = v as? NNTextMarks.Ruby else { return }
            let g = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            guard g.length > 0, NSLocationInRange(g.location, shown) else { return }
            var line = NSRange()
            manager.lineFragmentRect(forGlyphAt: g.location, effectiveRange: &line)
            let box = manager.boundingRect(forGlyphRange: NSIntersectionRange(g, line), in: container) // its first line
            r.mark.draw(centerX: origin.x + box.midX, baseline: origin.y + baseline(g.location) - r.ascent - r.mark.descent, in: ctx)
        }
        let text = storage.string as NSString
        storage.enumerateAttribute(.nnEmphasis, in: all) { v, range, _ in
            guard let e = v as? NNTextMarks.Emphasis else { return }
            text.enumerateSubstrings(in: range, options: .byComposedCharacterSequences) { [manager, container] s, r, _, _ in
                guard let c = s?.unicodeScalars.first, NNTextMarks.takesMark(c) else { return }
                let g = manager.glyphRange(forCharacterRange: r, actualCharacterRange: nil)
                guard g.length > 0, NSLocationInRange(g.location, shown) else { return }
                let box = manager.boundingRect(forGlyphRange: g, in: container)
                let base = origin.y + baseline(g.location)
                let y = e.under ? base + e.descent + e.mark.ascent : base - e.ascent - e.mark.descent
                // over the glyph, not its advance: the kern after it (letter-spacing, an inline box's edge) is not under it
                // (Chrome 157: `letter-spacing: 20px` marks at 5..15 over an Ahem X at 0..20; the Kotlin twin's marks)
                let kern = self.storage.attribute(.kern, at: NSMaxRange(r) - 1, effectiveRange: nil) as? CGFloat ?? 0
                e.mark.draw(centerX: origin.x + box.midX - kern / 2, baseline: y, in: ctx)
            }
        }
    }

    /// Where the text laid out for `rect` is drawn: balanced lines were broken at a narrower width, and still align in
    /// the whole box (centered, right).
    /// A spilling line of a right-to-left box overflows its left edge: a line too long for its box is start-aligned and
    /// overflows the end edge (CSS Text 3 §7.1, whatever text-align says), so the wider layout (`drawnWidth`) starts that
    /// much before the box.
    var spillsLeft: Bool { lines.spills && isRTL }

    /// Whether the text's overflow (`overflow(width:)`) is past its left edge: a spilling line or an overlong word of a
    /// right-to-left box (start-aligned whatever text-align says: NNTextContainer.wide).
    var overflowsLeft: Bool { (lines.spills || overflowsWord) && isRTL }

    /// A right-to-left paragraph.
    private var isRTL: Bool {
        storage.length > 0 && (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
    }

    private func drawOrigin(_ rect: CGRect) -> CGPoint {
        var origin = rect.origin
        if spillsLeft { origin.x -= spill(rect.width) }
        if let narrower = balanced[rect.width], let alignment = (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.alignment {
            origin.x += alignment == .center ? (rect.width - narrower) / 2 : alignment == .right ? rect.width - narrower : 0
        }
        return origin
    }

    /// Innermost inline element under `point` (text-content coordinates).
    func elementId(at point: CGPoint) -> Int? {
        guard storage.length > 0 else { return nil }
        attach()
        var fraction: CGFloat = 0
        let index = manager.characterIndex(for: point, in: container, fractionOfDistanceBetweenInsertionPoints: &fraction)
        let glyph = manager.glyphIndexForCharacter(at: index)
        let hit = manager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container)
        guard hit.insetBy(dx: -4, dy: -4).contains(point) else { return nil } // past the end of a line
        return storage.attribute(.nnElement, at: index, effectiveRange: nil) as? Int
    }

    /// The text's runs by innermost inline element (nil: the block's own text), atomic inlines apart: the pieces the
    /// accessibility tree makes of it (NNAccessibility.pieces).
    func elementRuns() -> [(range: NSRange, element: Int?, atomic: Bool)] {
        var out: [(range: NSRange, element: Int?, atomic: Bool)] = []
        let all = NSRange(location: 0, length: storage.length)
        storage.enumerateAttribute(.nnElement, in: all) { value, range, _ in
            var start = range.location
            storage.enumerateAttribute(.nnAtomic, in: range) { atomic, r, _ in
                guard atomic != nil else { return }
                if r.location > start { out.append((NSRange(location: start, length: r.location - start), value as? Int, false)) }
                for i in 0..<r.length { out.append((NSRange(location: r.location + i, length: 1), value as? Int, true)) }
                start = NSMaxRange(r)
            }
            if NSMaxRange(range) > start { out.append((NSRange(location: start, length: NSMaxRange(range) - start), value as? Int, false)) }
        }
        return out
    }

    /// The characters of `range`.
    func string(_ range: NSRange) -> String { storage.attributedSubstring(from: range).string }

    /// The line pieces of the characters `range` (text-content coordinates).
    func rects(in range: NSRange) -> [CGRect] {
        attach()
        return glyphRects(manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil))
    }

    /// The rects of glyphs, a line each; on lines whose glyphs were moved after layout (alignLastLines) their x extent is
    /// the glyphs' locations' (iOS's enclosing rects keep TextKit's own).
    private func glyphRects(_ glyphs: NSRange) -> [CGRect] {
        var rects: [CGRect] = []
        guard manager.moved else {
            manager.enumerateEnclosingRects(forGlyphRange: glyphs, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
                                            in: container) { r, _ in rects.append(r) }
            return rects
        }
        manager.enumerateLineFragments(forGlyphRange: glyphs) { [manager, container] line, _, _, lineGlyphs, _ in
            let part = NSIntersectionRange(glyphs, lineGlyphs)
            guard part.length > 0 else { return }
            var r = manager.boundingRect(forGlyphRange: part, in: container)
            let x = line.minX + manager.location(forGlyphAt: part.location).x
            r = CGRect(x: x, y: r.minY, width: manager.endX(part, line: line) - x, height: r.height)
            rects.append(r)
        }
        return rects
    }

    /// Union of the glyph rects of the characters belonging to element `id` (text-content coordinates).
    /// `width`: the width the text is drawn at, laid out at first (its lines aligned as drawn: centred, right, text-align-last).
    func rects(forElement id: Int, width: CGFloat? = nil) -> [CGRect] {
        attach()
        if let width { layout(width: drawnWidth(width)) }
        var rects: [CGRect] = []
        storage.enumerateAttribute(.nnElement, in: NSRange(location: 0, length: storage.length)) { value, range, _ in
            guard value as? Int == id else { return }
            rects += glyphRects(manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil))
        }
        return rects
    }

    private func layout(width: CGFloat) {
        if oneLineEllipsis { setContainerWidth(.greatestFiniteMagnitude); return }
        if lines.percentIndent { applyPercentIndent(width) }
        if lines.balance, lines.maxLines == 0, lines.outdent == 0, width.isFinite, width < .greatestFiniteMagnitude { // not under a line-clamp
            let w = balancedWidth(width), from: CGFloat? = w < width ? width : nil
            // justified balanced lines fill the box's width (`balancedFrom`): aligned again when that changed
            if lines.justifies, from != balancedFrom { balancedFrom = from; manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil) }
            setContainerWidth(w)
        } else {
            if balancedFrom != nil { balancedFrom = nil; manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil) }
            setContainerWidth(width)
        }
    }

    /// A percentage text-indent at the layout width `width` (CSS Text 3 §8.1; an intrinsic size resolves it against 0,
    /// a cyclic percentage): `indentBase + indentPercent` of the width, written into the paragraph styles as
    /// NNInlineContent writes a px one (first line: firstLineHeadIndent; negative: headIndent and Lines.outdent, the
    /// paragraphs after a preserved newline at the later lines' indent).
    private func applyPercentIndent(_ width: CGFloat) {
        let w = width.isFinite && width < .greatestFiniteMagnitude ? width : 0
        let indent = lines.indentBase + lines.indentPercent * w / 100, rest = lines.restBase + lines.restPercent * w / 100
        guard indent != appliedIndent || rest != appliedRest else { return }
        (appliedIndent, appliedRest) = (indent, rest)
        lines.outdent = min(0, indent, rest)
        let head = rest - lines.outdent
        for text in [storage as NSMutableAttributedString?, plain, firstLine?.text].compactMap({ $0 }) {
            let all = text.string as NSString, nl = all.range(of: "\n")
            let firstEnd = nl.location == NSNotFound ? all.length : NSMaxRange(nl)
            text.beginEditing()
            for (range, first) in [(NSRange(location: 0, length: firstEnd), true), (NSRange(location: firstEnd, length: all.length - firstEnd), false)] where range.length > 0 {
                text.enumerateAttribute(.paragraphStyle, in: range) { v, r, _ in
                    guard let p = (v as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle else { return }
                    p.headIndent = head
                    p.firstLineHeadIndent = first ? indent - lines.outdent : head
                    text.addAttribute(.paragraphStyle, value: p, range: r)
                }
            }
            text.endEditing()
        }
        composedFor = nil
        lastLinesAligned = false
        justifyGaps = [:]
        prettyFor = -1
        lineWidthsCache = nil
        oneLineCache = nil
    }

    private var appliedIndent = CGFloat.nan, appliedRest = CGFloat.nan

    private func setContainerWidth(_ width: CGFloat) {
        // Widths come from pixelCeil, which may round a max-content width down by up to 0.01 px: without the slack
        // TextKit breaks the last word onto a line the measured height does not have ("Feed: 5,000 client rows →"
        // lost its arrow). Measuring and drawing both lay out through here, so their line breaks agree.
        let size = CGSize(width: width.isFinite && width < .greatestFiniteMagnitude ? width + 0.02 - lines.outdent : width, height: .greatestFiniteMagnitude)
        if container.size != size { cachedOrigins = nil; container.size = size }
        attach()
        if let firstLine, let plain, composedFor != size.width { compose(firstLine, plain, width: size.width) }
        if lines.ellipsis { widenOverflowingLines(size.width) }
        manager.ensureLayout(for: container)
        if lines.breakAll || lines.tailored, size.width < .greatestFiniteMagnitude { fixBreakAll() }
        else if lines.wraps, !lines.breaksAnywhere, !lines.breaksWords, !overlongChecked, size.width < .greatestFiniteMagnitude { fixOverlongWords(); overlongChecked = true }
        if lines.wraps, hasZeroWidthBreak, size.width < .greatestFiniteMagnitude { hangZeroWidthBreaks() }
        if isRTL, size.width < .greatestFiniteMagnitude { overflowIndentRTL() }
        if lines.pretty > 0, lines.wraps, !lines.balance, !lines.breakAll, !lines.tailored, lines.maxLines == 0, lines.outdent == 0,
           container.exclusions.isEmpty, size.width < .greatestFiniteMagnitude, prettyFor != size.width {
            prettyFor = size.width
            applyPretty()
        }
        if lines.alignLast != nil || lines.outdent < 0 || lines.justifies || isRTL && lines.wraps, !lastLinesAligned, size.width < .greatestFiniteMagnitude { alignLastLines() }
    }

    /// text-overflow: ellipsis (`Lines.ellipsis`): the lines do not wrap and are laid out at the box's width, each aligned
    /// in it as text-align says; one wider than the box gets a fragment as wide as it (NNTextContainer.overflowing),
    /// start-aligned: it overflows the end edge whatever text-align says (CSS Text 3 §7.1; Chrome 157 centres a short
    /// line beside it), where its ellipsis cuts it (`textOverflowEllipses`). Laying all of them out at the longest
    /// line's width aligned the short ones in that wider box.
    private func widenOverflowingLines(_ width: CGFloat) {
        let wider = width < .greatestFiniteMagnitude ? unbrokenLineWidths.filter { $0.value > width } : [:]
        // the new container size may already have been laid out (attach/compose) with the fragments of the old width
        // (lineFragmentRect ignores them there): invalidate when they apply anew, even if the same lines overflow
        // (WPT text-overflow-010: measured at 83.22, drawn at 83.52, its overflowing line laid out at the box's width)
        let stale = !wider.isEmpty && abs(container.overflowFor - width) >= 0.01
        container.overflowFor = width
        guard wider != container.overflowing || stale else { return }
        container.overflowing = wider
        manager.textContainerChangedGeometry(container) // (also whether it is a simple rectangle)
    }

    /// Each line of text that does not wrap (`Lines.ellipsis`: one per forced break) by the character it starts at: its
    /// width with its indent (the first line's, or the later lines' after a line separator), as its fragment holds it.
    private var unbrokenLineWidths: [Int: CGFloat] {
        if let lineWidthsCache, firstLine == nil { return lineWidthsCache }
        let text = storage.string as NSString
        var out: [Int: CGFloat] = [:], start = 0
        while start <= text.length {
            var end = start
            while end < text.length, ![0x0A, 0x0D, 0x2028, 0x2029].contains(text.character(at: end)) { end += 1 }
            if end > start {
                let p = storage.attribute(.paragraphStyle, at: start, effectiveRange: nil) as? NSParagraphStyle
                let indent = start > 0 && text.character(at: start - 1) == 0x2028 ? p?.headIndent ?? 0 : p?.firstLineHeadIndent ?? 0
                let line = CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: start, length: end - start)))
                out[start] = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)) + indent
            }
            start = end + 1
        }
        lineWidthsCache = out
        return out
    }

    private var lineWidthsCache: [Int: CGFloat]?

    /// The container width `applyPretty` last ran at.
    private var prettyFor: CGFloat = -1

    /// text-wrap: pretty (CSS Text 4 §6.2.3), as Blink's ScoreLineBreaker (the Kotlin twin's prettyLines): when TextKit's
    /// greedy lines of a paragraph end with a single word (no break opportunity in the last line) narrower than a third
    /// of the line, its last four lines (at most) break where the sum of the squared slack of all but the last line is
    /// the least, a last line starting before the paragraph's last opportunity paying Blink's orphan penalty (`prettyStarts`);
    /// the chosen lines get fragments as wide as their text (NNTextContainer.lines, placed as the paragraph aligns), kept
    /// when TextKit then breaks there. Not for a paragraph with right-to-left text or a soft hyphen, atomic inlines, or
    /// an overflowing word. Widths in CSS px (CTLine offsets, the opportunities of `tailoredBreaks`).
    private func applyPretty() {
        let text = storage.string as NSString
        guard atomics.isEmpty, text.length > 1, !overflowsWord, text.range(of: "\u{AD}").location == NSNotFound else { return }
        var starts: [Int] = []
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [manager] _, _, _, g, _ in
            starts.append(manager.characterIndexForGlyph(at: g.location))
        }
        guard starts.count >= 2 else { return }
        // most last lines hold a space (a break opportunity): nothing to do, before the break iterator and the CTLine
        guard starts.indices.contains(where: { k in
            let a = starts[k], b = k + 1 < starts.count ? starts[k + 1] : text.length
            return k > 0 && !(a..<b).dropLast().contains { text.character(at: $0) == 0x20 } && ((b == text.length) || [0x0A, 0x2028].contains(text.character(at: b - 1)))
        }) else { return }
        let ops = tailoredBreaks().plain.sorted()
        let line = CTLineCreateWithAttributedString(storage)
        let style = storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle
        let indent = Double(style?.firstLineHeadIndent ?? 0), alignment = style?.alignment ?? .left
        guard style?.baseWritingDirection != .rightToLeft else { return } // a right-to-left paragraph (the Kotlin twin's bidi)
        let full = container.size.width, width = Double(full - 0.02)
        func w(_ a: Int, _ b: Int) -> Double { // trailing spaces hang; the first line takes the indent
            var e = b
            while e > a, text.character(at: e - 1) == 0x20 { e -= 1 }
            return Double(CTLineGetOffsetForStringIndex(line, e, nil) - CTLineGetOffsetForStringIndex(line, a, nil)) + (a == 0 ? indent : 0)
        }
        var want = starts, set: [Int] = []
        var ps = 0
        while ps < text.length { // each paragraph (up to a forced break)
            var pe = ps
            while pe < text.length, text.character(at: pe) != 0x0A, text.character(at: pe) != 0x2028 { pe += 1 }
            let mine = starts.indices.filter { starts[$0] >= ps && starts[$0] < max(pe, ps + 1) }
            if mine.count >= 2, !(ps..<pe).contains(where: { NNBidi.isRTL(UInt32(text.character(at: $0))) }),
               let chosen = Self.prettyStarts(mine.map { starts[$0] }, end: pe, ops: ops, width: width, fontSize: Double(lines.pretty), w: w) {
                let top = mine[mine.count - chosen.count]
                for (k, a) in chosen.enumerated() {
                    want[top + k] = a
                    guard k + 1 < chosen.count else { break }
                    let lw = CGFloat(w(a, chosen[k + 1])) + 0.5, room = full - lw
                    if abs(container.linesFor - full) > 0.01 { container.lines = [:]; container.linesFor = full }
                    container.lines[a] = (alignment == .center ? max(0, room / 2) : alignment == .right ? max(0, room) : 0, lw)
                    set.append(a)
                }
            }
            ps = pe + 1
        }
        guard !set.isEmpty else { return }
        manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil)
        manager.ensureLayout(for: container)
        var laid: [Int] = []
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [manager] _, _, _, g, _ in
            laid.append(manager.characterIndexForGlyph(at: g.location))
        }
        guard laid != want else { return }
        for a in set { container.lines[a] = nil } // TextKit broke elsewhere: its greedy lines
        manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil)
        manager.ensureLayout(for: container)
    }

    /// Blink's ScoreLineBreaker for text-wrap: pretty over a paragraph's greedy line starts `starts` (ending at `end`,
    /// break opportunities `ops` ascending, `w(a, b)` a line's width in CSS px, `width` the line's): nil unless the last
    /// line is one word narrower than width / 3 and no line overflows; else the starts of its last four lines (at most)
    /// minimising Σ slack² over all but the last line + 10000 for a break before the last word (once as a break, 4× as
    /// the last line's start) + 4 × width × font size per line, as many lines as greedy (nil: the same lines or another
    /// count). The Kotlin twin: NNTextLayout.prettyLines.
    static func prettyStarts(_ starts: [Int], end: Int, ops: [Int], width: Double, fontSize: Double, w: (Int, Int) -> Double) -> [Int]? {
        let last = starts[starts.count - 1]
        for (k, a) in starts.enumerated() where w(a, k + 1 < starts.count ? starts[k + 1] : end) > width + 0.05 { return nil }
        if ops.contains(where: { $0 > last && $0 < end }) || w(last, end) >= width / 3 { return nil }
        let top = max(0, starts.count - 4)
        let cand = [starts[top]] + ops.filter { $0 > starts[top] && $0 < end } + [end]
        let m = cand.count
        guard m >= 5 else { return nil } // fewer than three opportunities
        var pen = [Double](repeating: 0, count: m)
        pen[m - 2] = 10000 // the orphan: a break before the last word
        let linePenalty = 4 * width * fontSize
        var score = [Double](repeating: .infinity, count: m), prev = [Int](repeating: -1, count: m)
        score[0] = 0
        for e in 1..<m {
            var best = Double.infinity
            for s in 0..<e where score[s] < .infinity {
                let delta = width - w(cand[s], cand[e])
                let sc = score[s] + (delta < 0 ? 1e12 : e == m - 1 ? 4 * pen[s] : delta * delta)
                if sc <= best { best = sc; prev[e] = s } // a tie: the later start
            }
            score[e] = best + pen[e] + linePenalty
        }
        var chosen: [Int] = [], e = m - 1
        while e > 0 { e = prev[e]; if e < 0 { return nil }; chosen.insert(cand[e], at: 0) }
        guard chosen.count == starts.count - top, chosen != Array(starts[top...]) else { return nil }
        return chosen
    }

    /// overflow-wrap: normal (CSS Text 3 §5.5): a word too long for its line overflows it, where TextKit's word wrapping
    /// breaks it between two letters ('Ja' / 'n' in a 19 px column; next-learn NL-4): such a line gets a fragment as
    /// wide as its word (NNTextContainer.wide), start-aligned. Only between two letters or digits of scripts that UAX #14
    /// does not break inside words (below U+0E00: Latin, Greek, Cyrillic, Hebrew, Arabic, Indic; Latin and Greek
    /// extended); in a right-to-left paragraph the fragment overflows the left edge. The Kotlin twin's breaker has no
    /// such breaks (NNTextLayout.nextBreak).
    private func fixOverlongWords() {
        guard storage.length > 1 else { return }
        let text = storage.string as NSString
        func letter(_ i: Int) -> Bool {
            let c = text.character(at: i)
            // (Ethiopic too: UAX #14 AL, its words end after the wordspace ፡ U+1361; WPT word-break-normal-ethiopic)
            guard c < 0x0E00 || (0x1E00...0x1FFF).contains(c) || (0x1200...0x139F).contains(c), let u = Unicode.Scalar(c) else { return false }
            return CharacterSet.alphanumerics.contains(u)
        }
        // Thai, Lao, Khmer, Myanmar: between two letters only at the dictionary's word boundaries (UAX #14 SA; Chrome's
        // `กรุงเทพ` / `คือ` / `สวยงาม` in a width: 0 box, WPT word-break-normal-003), where TextKit's word wrapping also
        // breaks a word longer than the line between its clusters
        let words = southeastAsianWords
        func insideWord(_ s: Int) -> Bool {
            !words.isEmpty && Self.isSoutheastAsian(text.character(at: s - 1)) && Self.isSoutheastAsian(text.character(at: s)) && !words.contains(s)
        }
        if abs(container.wideFor - container.size.width) > 0.01 { container.wide = [:]; container.wideFor = container.size.width }
        if lines.wrapRuns, abs(container.linesFor - container.size.width) > 0.01 { container.lines = [:]; container.linesFor = container.size.width }
        for _ in 0..<16 {
            var split: Int?, at = 0, previous = -1, previousGlyphs = NSRange()
            manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [manager] _, _, _, g, stop in
                let s = manager.characterIndexForGlyph(at: g.location)
                // (or inside a no-wrap inline: TextKit breaks after its literal U+200B, CSS Text 3 §5.1 has none there)
                if previous >= 0, s > 0, s < text.length, Self.joins(text, s, letter) || self.keepsAll(text, s) || insideWord(s) || self.noWrapAt(s), !self.overflowWraps(s),
                   !self.hyphenated(previousGlyphs, NSRange(location: previous, length: s - previous)) {
                    split = previous; at = s; stop.pointee = true
                }
                previous = s; previousGlyphs = g
            }
            guard let from = split else { return }
            let indent = from == 0 ? (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.firstLineHeadIndent ?? 0 : 0
            // a run's own overflow-wrap (Lines.wrapRuns): the line ends after the word's last character of such a run that
            // TextKit put on it, else the word overflows the line up to the next one
            if lines.wrapRuns, let p = stride(from: at - 1, to: from, by: -1).first(where: overflowWraps) {
                guard container.lines[from] == nil else { return }
                let w = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: from, length: p - from))), nil, nil, nil)) + indent + 0.5
                let room = container.size.width - w, alignment = (storage.attribute(.paragraphStyle, at: from, effectiveRange: nil) as? NSParagraphStyle)?.alignment
                container.lines[from] = (alignment == .center ? max(0, room / 2) : alignment == .right ? max(0, room) : 0, w)
            } else {
                guard container.wide[from] == nil else { return }
                // up to the word's next opportunity: a space, a run's overflow-wrap, the line breaker's between CJK
                // characters (`xx␣あ` / `あ␣あ` with U+2007 FIGURE SPACE)
                var next = at
                let between = spacelessBreaks
                while next < text.length, !overflowWraps(next), !between.contains(next),
                      ![0x20, 0x0A, 0x2028, 0x09].contains(text.character(at: next)), text.character(at: next) != 0x200B || noWrapAt(next + 1) { next += 1 }
                // the overflowing line keeps the white space after the word up to its first break-spaces space (Chrome breaks
                // at the first opportunity after them: `Hello <span break-spaces> world</span>` in 60 px is `Hello␣␣` /
                // `world`, not `Hello␣` / `␣` / `world`; limits-known-bugs)
                var end = next
                while end < text.length, text.character(at: end) == 0x20 { end += 1 }
                let kept = end + 1 < text.length && text.character(at: end) == 0xA0 && text.character(at: end + 1) == 0x200B
                    ? CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: from, length: end + 1 - from))), nil, nil, nil)) : 0
                container.wide[from] = max(wordWidth(from: from, upTo: next), kept) + indent + 0.5
            }
            manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil)
            manager.ensureLayout(for: container)
        }
    }

    /// A right-to-left first line whose `text-indent` leaves its first word (or, not wrapping, its text) no room: TextKit
    /// lays the glyphs out from the fragment's left edge, inside the box; CSS starts the line at its right end less the
    /// indent and the content overflows past the box's left edge (Text 3 §8.1, WPT text-indent-with-absolute-pos-child's
    /// "f"): the line gets a fragment as wide as indent + content (NNTextContainer.wide), from the box's right edge.
    /// (Lines of atomic inlines: NNTextContainer.atomicWidths; a word TextKit split: `fixOverlongWords`.)
    private func overflowIndentRTL() {
        guard let p = storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle, p.firstLineHeadIndent > 0,
              manager.numberOfGlyphs > 0 else { return }
        if abs(container.wideFor - container.size.width) > 0.01 { container.wide = [:]; container.wideFor = container.size.width }
        guard container.wide[0] == nil else { return }
        var glyphs = NSRange()
        let rect = manager.lineFragmentRect(forGlyphAt: 0, effectiveRange: &glyphs)
        let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
        let text = storage.string as NSString
        var end = NSMaxRange(chars)
        while end > chars.location, [0x20, 0x0A, 0x2028, 0x09, 0x200B].contains(text.character(at: end - 1)) { end -= 1 }
        guard end > chars.location else { return }
        let shown = NSRange(location: chars.location, length: end - chars.location)
        var atomics = false
        storage.enumerateAttribute(.nnAtomic, in: shown) { v, _, stop in if v != nil { atomics = true; stop.pointee = true } }
        guard !atomics else { return }
        let w = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: shown)), nil, nil, nil))
        guard p.firstLineHeadIndent + w > rect.width + 0.01 else { return }
        container.wide[0] = w + p.firstLineHeadIndent + 0.5
        manager.textContainerChangedGeometry(container)
        manager.ensureLayout(for: container)
    }

    private lazy var hasZeroWidthBreak: Bool = {
        let text = storage.string as NSString
        for i in 0..<text.length {
            let c = text.character(at: i)
            if c == 0x200B || c == 0x2060 || (0x2066...0x2069).contains(c) || (0x202A...0x202E).contains(c) { return true }
        }
        return false
    }()

    /// Content with no advance (a zero-width space: `<wbr>`, a ::marker's own breaks, an inside marker's, an atomic
    /// inline's edges; the bidi controls isolating a marker; a word joiner) fits on
    /// the line of the content beside it and never makes a line of its own (CSS Text 3 §5; Chrome: `ab<wbr>cd` in a
    /// width: 0 box with overflow-wrap: anywhere is 4 lines, a 0-wide item's isolated marker "2. " 2). TextKit broke around
    /// such content where the text beside it already overflowed (character wrapping, an overlong word), leaving it alone
    /// on a line: that line goes back onto the line before it (the first line: the line after it comes up onto it),
    /// whose fragment gets as wide as its text with it (NNTextContainer.wide). The Kotlin twin's breaker steps over such
    /// content (NNTextLayout.nextBreak).
    private func hangZeroWidthBreaks() {
        let text = storage.string as NSString
        if abs(container.wideFor - container.size.width) > 0.01 { container.wide = [:]; container.wideFor = container.size.width }
        // (not the zero-width spaces at an atomic inline's edges: NNTextContainer.atomicWidths places those lines; measured
        // only when made of such characters: an atomic's placeholder, U+FFFC, is not one)
        func atomic(_ i: Int) -> Bool { i >= 0 && i < storage.length && storage.attribute(.nnAtomic, at: i, effectiveRange: nil) != nil }
        func blank(_ r: NSRange) -> Bool {
            guard r.length > 0, !atomic(r.location - 1), !atomic(NSMaxRange(r)) else { return false }
            for i in r.location..<NSMaxRange(r) {
                let c = text.character(at: i)
                guard c == 0x200B || c == 0x2060 || c == 0x200E || c == 0x200F || (0x2066...0x2069).contains(c) || (0x202A...0x202E).contains(c) else { return false }
            }
            return CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: r)), nil, nil, nil) < 0.01
        }
        for _ in 0..<16 {
            var lines: [NSRange] = []
            manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [manager] _, _, _, g, _ in
                lines.append(manager.characterRange(forGlyphRange: g, actualGlyphRange: nil))
            }
            guard lines.count > 1, let k = lines.firstIndex(where: blank) else { return }
            // the line before it takes it; the first line takes the line after it
            let (from, end) = k > 0 ? (lines[k - 1].location, NSMaxRange(lines[k])) : (lines[0].location, NSMaxRange(lines[1]))
            let indent = from == 0 ? (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.firstLineHeadIndent ?? 0 : 0
            let w = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: from, length: end - from))), nil, nil, nil)) + indent + 0.5
            guard w > (container.wide[from] ?? 0) else { return }
            container.wide[from] = w
            manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil)
            manager.ensureLayout(for: container)
        }
    }

    /// Whether TextKit broke a line before character `s` where UAX #14 has no opportunity: between two letters or digits,
    /// before closing or infix punctuation after one (LB13: `2.`, `Jan.`). Bidi controls and word joiners are box edges,
    /// not characters, to line breaking (an isolated marker `⁦1. ⁩`): a break next to them is one only after white space.
    static func joins(_ text: NSString, _ s: Int, _ letter: (Int) -> Bool) -> Bool {
        if text.character(at: s) == 0x200B { return false } // a zero-width space starting a line (an inside shape marker's)
        if let edge = acrossControls(text, s) { return edge }
        if text.character(at: s - 1) == 0x200B { return false } // after a zero-width space (LB8): `wrapSpaces`' before the next no-break space
        if glues(text, s) { return true }
        // before a break-spaces space (`wrapSpaces`' no-break space and U+200B) after collapsible white space: Chrome breaks
        // there (`Hi <span break-spaces> world</span>` in 40 px: `Hi␣` / `␣` / `world`; limits-known-bugs)
        if text.character(at: s) == 0xA0, s + 1 < text.length, text.character(at: s + 1) == 0x200B, [0x20, 0x09].contains(text.character(at: s - 1)) { return false }
        // next to a no-break space (UAX #14 GL; a no-wrap inline's spaces, NNInlineContent.appendText): none either
        if text.character(at: s - 1) == 0xA0 || text.character(at: s) == 0xA0 { return true }
        // (nor before a hyphen-minus, LB21: an overlong `AB-CD` breaks after it, `AB-` / `CD`, not `AB` / `-CD`)
        return letter(s - 1) && (letter(s) || [0x2E, 0x2C, 0x3A, 0x3B, 0x21, 0x3F, 0x29, 0x5D, 0x7D, 0x2D].contains(text.character(at: s)))
    }

    /// UAX #14's no-break classes TextKit's word wrapping breaks at: none after a zero-width joiner (LB8a: `字‍자`), none
    /// on either side of U+2007 FIGURE SPACE or U+202F NARROW NO-BREAK SPACE (GL, LB12–12a; CSS Text 3 §5.1). The
    /// Kotlin twin's ICU breaker has these rules.
    static func glues(_ text: NSString, _ s: Int) -> Bool {
        let a = text.character(at: s - 1), b = text.character(at: s)
        return a == 0x200D || a == 0x2007 || a == 0x202F || b == 0x2007 || b == 0x202F
    }

    /// A break before character `s` next to bidi controls or a word joiner (U+2060): true (no opportunity) unless white
    /// space comes before them and content after them; nil when no such character is next to the break.
    static func acrossControls(_ text: NSString, _ s: Int) -> Bool? {
        func control(_ c: unichar) -> Bool { opensBidi(c) || closesBidi(c) || c == 0x2060 }
        guard control(text.character(at: s - 1)) || control(text.character(at: s)) else { return nil }
        guard !control(text.character(at: s - 1)) else { return true } // the opportunity is before the controls, once
        var j = s
        while j < text.length, control(text.character(at: j)) { j += 1 }
        guard j < text.length else { return true }
        return ![0x20, 0x09, 0x0A, 0x200B, 0x2028].contains(text.character(at: s - 1))
    }

    /// Whether a run's own overflow-wrap lets a line break before character `s` inside a word (Lines.wrapRuns): `s - 1`
    /// is such a run's and `s` a grapheme boundary (CSS Text 3 §5.5).
    private func overflowWraps(_ s: Int) -> Bool {
        guard lines.wrapRuns, s > 0, s < storage.length, storage.attribute(.nnOverflowWrap, at: s - 1, effectiveRange: nil) != nil else { return false }
        return NSMaxRange((storage.string as NSString).rangeOfComposedCharacterSequence(at: s - 1)) == s
    }

    /// Whether fixOverlongWords ran on the layout TextKit last completed (once per layout: it walks the lines).
    private var overlongChecked = false
    /// Whether a word overflows its line (fixOverlongWords) in the last layout.
    private var overflowsWord: Bool { !container.wide.isEmpty && abs(container.wideFor - container.size.width) < 0.01 }

    /// word-break: break-all (CSS Text 3 §5.2: letters, digits and AL symbols break as UAX #14 ideographs): TextKit's
    /// character wrapping also breaks before closing punctuation, slashes and quotes and after opening punctuation or a
    /// currency sign, where Chrome has no opportunity (NNInlineContent.breaksAllBetween): such a line's previous line
    /// ends at its last opportunity instead (its fragment as wide as its text there: NNTextContainer.lines). The Kotlin
    /// twin's breaker adds the same opportunities (NNBreakAll) to ICU's.
    private func fixBreakAll() {
        let text = storage.string as NSString
        if abs(container.linesFor - container.size.width) > 0.01 { container.lines = [:]; container.linesFor = container.size.width }
        func scalar(_ i: Int) -> Unicode.Scalar? { Unicode.Scalar(text.character(at: i)) }
        let tailored = lines.tailored ? tailoredBreaks() : nil
        func opportunity(_ i: Int) -> Bool { // a break before character i: after white space, else break-all's between letters
            guard i > 0, let a = scalar(i - 1), let b = scalar(i) else { return true }
            if let edge = Self.acrossControls(text, i) { return !edge } // an isolated marker's `⁦ab⁩`: not before its PDI
            // none between two characters of a no-wrap inline (`white-space: pre` in a break-all block; CSS Text 3 §5.1:
            // the nearest common ancestor's white-space decides; WPT break-boundary-2-chars-001), a literal U+200B's too (the
            // zero-width spaces of a `<wbr>` and of a `::marker`'s own opportunities are not no-wrap: NNInlineContent.wrapping)
            if noWrapAt(i) { return false }
            // the run of the character before decides (Lines.mixedBreaks); keep-all: none between two letters
            let mode = lines.mixedBreaks ? (storage.attribute(.nnWordBreak, at: i - 1, effectiveRange: nil) as? Int).flatMap(BreakMode.init) ?? lines.breakMode : lines.breakMode
            if mode == .keepAll, NNInlineContent.keepsAllBetween(a, b) { return false }
            if mode != .anywhere, Self.glues(text, i) { return false } // (line-break: anywhere ignores UAX #14's prohibitions)
            // line-break: loose breaks before ‐ U+2010 / – U+2013 after a letter break-all treats as an ideograph (CSS Text
            // 3 §5.3, any language; WPT line-break-loose-hyphens-002)
            if mode == .breakAll, b.value == 0x2010 || b.value == 0x2013, storage.attribute(.nnLineBreak, at: i - 1, effectiveRange: nil) as? String == "loose",
               NNInlineContent.breakAllLetter(a, a.properties.generalCategory) { return true }
            if let t = tailored?.override[i] { return t }
            if a.properties.isWhitespace || a.value == 0x200B || a.value == 0x2028 { return true }
            if mode == .anywhere { return NSMaxRange(text.rangeOfComposedCharacterSequence(at: i - 1)) == i } // graphemes kept
            if mode == .breakAll { return NNInlineContent.breaksAllBetween(a, b) || tailored?.plain.contains(i) == true }
            return tailored?.plain.contains(i) ?? true
        }
        let alignment = (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.alignment ?? .left
        var kept = Set<Int>() // TextKit's breaks inside a word that overflow-wrap: break-word breaks (no opportunity before)
        // line by line from the top: a line that ends where there is no opportunity is narrowed (or widened) and laid out
        // again from its start, the lines before it kept (contiguous layout: each line about once, whatever the length)
        var g = 0, changed = false, budget = 4 * text.length + 16
        while g < manager.numberOfGlyphs, budget > 0 {
            budget -= 1
            var line = NSRange()
            manager.lineFragmentRect(forGlyphAt: g, effectiveRange: &line)
            let next = NSMaxRange(line)
            guard line.length > 0, next < manager.numberOfGlyphs else { break }
            let from = manager.characterIndexForGlyph(at: line.location), at = manager.characterIndexForGlyph(at: next)
            guard from < at, !kept.contains(at), !opportunity(at) else { g = next; continue }
            func again() {
                manager.invalidateLayout(forCharacterRange: NSRange(location: from, length: storage.length - from), actualCharacterRange: nil)
                changed = true
            }
            var p = at - 1
            while p > from + 1, !opportunity(p) { p -= 1 }
            let indent = from == 0 ? (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.firstLineHeadIndent ?? 0 : 0
            guard p > from, opportunity(p) else {
                // none before: overflow-wrap: break-word breaks the word where it does not fit (TextKit's character break,
                // CSS Text 3 §5.5); else the piece overflows its line up to the next opportunity (`⁦a` in a width: 0 box),
                // as a word does without break-all (NNTextContainer.wide)
                if lines.breaksWords || overflowWraps(at) { kept.insert(at); g = next; continue }
                var q = at + 1
                while q < text.length, !opportunity(q) { q += 1 }
                if abs(container.wideFor - container.size.width) > 0.01 { container.wide = [:]; container.wideFor = container.size.width }
                guard container.wide[from] == nil else { kept.insert(at); g = next; continue } // widened already: it stands
                container.wide[from] = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: from, length: q - from))), nil, nil, nil)) + indent + 0.5
                again()
                continue
            }
            let w = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(storage.attributedSubstring(from: NSRange(location: from, length: p - from))), nil, nil, nil)) + indent + 0.5
            if let set = container.lines[from], abs(set.width - w) < 0.01 { kept.insert(at); g = next; continue } // narrowed already: it stands
            let room = container.size.width - w
            container.lines[from] = (alignment == .center ? max(0, room / 2) : alignment == .right ? max(0, room) : 0, w)
            again()
        }
        if changed { manager.ensureLayout(for: container) }
    }

    /// `line-break: strict | normal | loose` (CSS Text 3 §5.3), the Kotlin twin's tailorBreaks: before a character of a
    /// run that sets one, a break is ICU's under the `lb` keyword (CFStringTokenizer's line breaking over the root locale
    /// with `@lb=…`: the breaks before small kana and the prolonged sound mark for normal and loose, before iteration
    /// marks and between inseparable characters for loose), with the Chinese/Japanese tailorings (§5.2; ICU's
    /// `line_*_cj` rules, which CFStringTokenizer's ja/zh locales replace by word segmentation) in a `lang=ja|zh` run:
    /// before 〜 ゠ (normal, loose), before ‐ – after an ideograph, before centered punctuation, before postfixes and
    /// after prefixes (loose). `plain`: the opportunities elsewhere (the root locale's rules, as the character wrapping's
    /// correction needs every opportunity; slashes before letters excluded as TextKit's delegate does).
    private func tailoredBreaks() -> (override: [Int: Bool], plain: Set<Int>) {
        if let t = tailoredCache { return t }
        let text = storage.string as NSString
        func breaks(_ locale: String) -> Set<Int> {
            var out = Set<Int>()
            let t = CFStringTokenizerCreate(nil, text, CFRange(location: 0, length: text.length), kCFStringTokenizerUnitLineBreak,
                                            CFLocaleCreate(nil, CFLocaleIdentifier(rawValue: locale as CFString)))
            while CFStringTokenizerAdvanceToNextToken(t).rawValue != 0 { out.insert(CFStringTokenizerGetCurrentTokenRange(t).location) }
            return out
        }
        func slash(_ i: Int) -> Bool { text.character(at: i - 1) == 0x2F && UnicodeScalar(text.character(at: i)).map { CharacterSet.alphanumerics.contains($0) } ?? false }
        let plain = breaks("en").filter { $0 > 0 && !slash($0) }
        var override: [Int: Bool] = [:], rules: [String: Set<Int>] = [:]
        storage.enumerateAttribute(.nnLineBreak, in: NSRange(location: 0, length: storage.length)) { v, range, _ in
            guard let v = v as? String else { return }
            let lang = (storage.attribute(NNInlineContent.languageKey, at: range.location, effectiveRange: nil) as? String)?.lowercased() ?? ""
            let cj = lang.hasPrefix("ja") || lang.hasPrefix("zh")
            if rules[v] == nil { rules[v] = breaks("en@lb=" + v) }
            let ok = rules[v]!
            for i in max(1, range.location + 1)..<max(1, NSMaxRange(range)) where i < text.length {
                var allowed = ok.contains(i) && !slash(i)
                if cj, !allowed, let a = UnicodeScalar(text.character(at: i - 1)), let b = UnicodeScalar(text.character(at: i)) {
                    allowed = Self.cjBreak(a, b, loose: v == "loose", strict: v == "strict")
                }
                override[i] = allowed
            }
        }
        tailoredCache = (override, plain)
        return (override, plain)
    }
    private var tailoredCache: (override: [Int: Bool], plain: Set<Int>)?

    /// CSS Text 3 §5.2's Chinese/Japanese breaks the root rules lack, between `a` and `b` (ICU's line_normal_cj /
    /// line_loose_cj): before 〜 U+301C and ゠ U+30A0 (normal, loose); for loose before ‐ U+2010 and – U+2013 after an
    /// ideograph, before centered punctuation, before postfixes and after prefixes, unless `a` opens or `b` closes.
    static func cjBreak(_ a: Unicode.Scalar, _ b: Unicode.Scalar, loose: Bool, strict: Bool) -> Bool {
        if strict { return false }
        func opens(_ c: Unicode.Scalar) -> Bool { [.openPunctuation, .initialPunctuation].contains(c.properties.generalCategory) }
        func space(_ c: Unicode.Scalar) -> Bool { c.properties.isWhitespace || c.value == 0x2060 || c.value == 0xFEFF }
        guard !opens(a), !space(a), !space(b) else { return false }
        if b.value == 0x301C || b.value == 0x30A0 { return true }
        guard loose else { return false }
        let ideograph = (0x2E80...0x9FFF).contains(a.value) || (0xF900...0xFAFF).contains(a.value) || (0xFF66...0xFF9F).contains(a.value) || (0x20000...0x3FFFF).contains(a.value)
        if b.value == 0x2010 || b.value == 0x2013 { return ideograph }
        if [0x30FB, 0xFF1A, 0xFF1B, 0xFF65, 0x203C, 0x2047, 0x2048, 0x2049, 0xFF01, 0xFF1F].contains(b.value) { return true }
        return postfixes.contains(b.value) || prefixes.contains(a.value)
    }
    /// UAX #14's PO and PR characters that loose Chinese/Japanese breaking treats as ideographs (ICU's line_loose_cj:
    /// the East Asian wide and ambiguous ones; measured in Chrome 156: before ° ℃ ％, after ＄; not before %, after $ ¥).
    static let postfixes: Set<UInt32> = [0xB0, 0x2030, 0x2031, 0x2032, 0x2033, 0x2103, 0xFF05, 0xFFE0]
    static let prefixes: Set<UInt32> = [0x20AC, 0x2116, 0xFF04, 0xFFE1, 0xFFE5, 0xFFE6]

    /// Whether `alignLastLines` moved the glyphs of the layout TextKit last completed.
    private var lastLinesAligned = false
    /// Per justified line (its first glyph): the points each justification opportunity on it adds (`bidiPoint`).
    private var justifyGaps: [Int: CGFloat] = [:]

    func layoutManagerDidInvalidateLayout(_ sender: NSLayoutManager) { cachedOrigins = nil }

    func layoutManager(_ layoutManager: NSLayoutManager, didCompleteLayoutFor textContainer: NSTextContainer?, atEnd layoutFinished: Bool) {
        cachedOrigins = nil
        lastLinesAligned = false
        justifyGaps = [:]
        overlongChecked = false
        manager.moved = false
    }

    /// Where CoreText lays out a right-to-left line's shown characters `chars` (its trailing white space left out): each
    /// character's glyph x (its left edge, fragment-relative as TextKit's locations), the leftmost and the width. TextKit's
    /// run locations agree with it but for a line ending in a space it wrapped at, whose first left-to-right glyph gets a
    /// run of its own at the next run's x (`XXX XXX ` drawn as `XX XXX`). nil for a line with an atomic inline (its
    /// placeholders' kerns and margins: TextKit's, as `lineExtent`).
    private func visualX(_ chars: NSRange) -> (x: [Int: CGFloat], minX: CGFloat, width: CGFloat)? {
        var atomics = false
        storage.enumerateAttribute(.nnAtomic, in: chars) { v, _, stop in if v != nil { atomics = true; stop.pointee = true } }
        guard !atomics, chars.length > 0 else { return nil }
        let line = CTLineCreateWithAttributedString(storage.attributedSubstring(from: chars))
        var x: [Int: CGFloat] = [:], minX = CGFloat.infinity
        for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
            let n = CTRunGetGlyphCount(run)
            var positions = [CGPoint](repeating: .zero, count: n), indices = [CFIndex](repeating: 0, count: n)
            CTRunGetPositions(run, CFRange(), &positions); CTRunGetStringIndices(run, CFRange(), &indices)
            for i in 0..<n { x[chars.location + indices[i]] = min(x[chars.location + indices[i]] ?? .infinity, positions[i].x); minX = min(minX, positions[i].x) }
        }
        guard minX.isFinite else { return nil }
        return (x, minX, CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)))
    }

    /// text-align-last (CSS Text 3 §6.3): the last line of the text and each line before a forced break aligned to
    /// `lines.alignLast` (TextKit aligns every line of a paragraph alike): its glyphs moved by the room left (within the
    /// line fragment, after the first line's indent), or for `justify` spread over its justification opportunities
    /// (`opportunity`). A line wider than its box stays start-aligned (§6.1).
    private func alignLastLines() {
        lastLinesAligned = true
        guard manager.numberOfGlyphs > 0 else { return }
        let text = storage.string as NSString
        let paragraph = storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle
        let indent = paragraph?.firstLineHeadIndent ?? 0, head = paragraph?.headIndent ?? 0, o = -lines.outdent
        let alignment = paragraph?.alignment ?? .left
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [self] rect, _, _, glyphs, _ in
            let chars = manager.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
            var end = NSMaxRange(chars)
            let forced = end > chars.location && [0x0A, 0x2028].contains(text.character(at: end - 1))
            let last = forced || end >= text.length
            // a right-to-left line that ends in a space it wrapped at: CoreText hangs the space left of the line's origin
            // while TextKit aligned the line with it, so the glyphs sit a space too far left (a line of left-to-right words
            // under right / start alignment: WPT text-align-end-008, -start-007); placed again by their ink as CSS aligns
            // the line without its hanging space (CSS Text 3 §4.1.3, §6.1)
            // (under any alignment: TextKit also gives such a line's first left-to-right glyph a run of its own at the x
            // of the next one, overlapping them: the runs are placed by `visualX`)
            let hangsRTL = isRTL && !forced && end > chars.location && end < text.length && text.character(at: end - 1) == 0x20
            // a negative indent: every line moves back by it (Lines.outdent)
            guard last && lines.alignLast != nil || !last && lines.justifies || o > 0 || hangsRTL else { return }
            let side = last ? lines.alignLast ?? (alignment == .center ? "center" : alignment == .right ? "right" : "left")
                : lines.justifies ? "justify" : alignment == .center ? "center" : alignment == .right ? "right" : "left"
            while end > chars.location, [0x20, 0x0A, 0x2028, 0x09, 0x200B].contains(text.character(at: end - 1)) { end -= 1 }
            guard end > chars.location else { return }
            let shownChars = NSRange(location: chars.location, length: end - chars.location)
            let shown = manager.glyphRange(forCharacterRange: shownChars, actualCharacterRange: nil)
            // a right-to-left line: its runs where CoreText lays out its shown characters (TextKit's x can be wrong there)
            // (not a line TextKit ends with a hyphen glyph: `lineExtent` measures it)
            var visual = isRTL && !hyphenEnd(shown, shownChars) ? visualX(shownChars) : nil
            let lead = chars.location == 0 ? indent : head // where TextKit starts the line (the other lines: `hanging`'s indent too)
            if let v = visual, rect.width - lead - v.width < -0.01 { visual = nil } // a line wider than its box: TextKit's (start-aligned)
            let ink = visual.map { CGRect(x: rect.minX + $0.minX, y: rect.minY, width: $0.width, height: rect.height) } ?? lineExtent(shown, shownChars, rect)
            let room = (side == "justify" ? balancedFrom : nil).map { $0 - lead - ink.width } ?? rect.width - lead - ink.width
            guard room > 0.01 || o > 0 || visual != nil else { return }
            // (a line wider than its box stays start-aligned, §6.1: an overlong word's fragment is widened past the box
            // with its wrap space, NNTextContainer.wide, which is no room to move the line by)
            let alignedForHang = last && lines.alignLast != nil || !last && lines.justifies || o > 0
            if hangsRTL, !alignedForHang, ink.width > min(rect.width, container.size.width) - lead + 0.01 { return }
            var gaps: [Int] = [] // the characters after which a justified line opens a gap
            if side == "justify" { for i in chars.location..<(end - 1) where opportunity(text, i) { gaps.append(i + 1) } }
            // the line's text-indent is at its start: a right-to-left line box runs from the fragment's left edge to its
            // right edge less the indent (CSS Text 3 §8.1; the round's hang placement had put it on the left). A negative
            // indent (o > 0) widened the fragment by o and gave the other lines a head indent of o, so `rect.width - lead`
            // already ends the line box where CSS does: o past the box for the outdented line (MAIN moved rtl lines by o
            // as ltr ones and the outdented line ended 2 o short). A line `justify` cannot fill (no opportunity) is
            // start-aligned (CSS Text 3 §7.3): its right end in rtl.
            let fill = side == "right" || isRTL && side == "justify" && gaps.isEmpty ? room : side == "center" ? room / 2 : 0
            let left = rect.minX + (isRTL ? 0 : lead - o) + max(0, fill)
            let dx = left - ink.minX, add = gaps.isEmpty || room <= 0 ? 0 : room / CGFloat(gaps.count)
            if add > 0 { justifyGaps[glyphs.location] = add }
            // every nominally spaced run of the line moves, a gap's character starts one more
            var starts: [Int] = [], g = glyphs.location
            while g < NSMaxRange(glyphs) { starts.append(g); g = NSMaxRange(manager.range(ofNominallySpacedGlyphsContaining: g)) }
            for c in gaps { starts.append(manager.glyphIndexForCharacter(at: c)) }
            starts = Array(Set(starts)).sorted()
            // a run moves by the gaps that open left of it on the line: after the opportunities shown left of its start (in
            // visual order: a right-to-left line's first words are on its right, so they take the most; MAIN counted them
            // in text order and the line stopped short of both edges, text-align-center-last-justify), an opportunity at
            // the same x when it comes first in the text
            func x(_ g: Int, to next: Int) -> CGFloat { // a run's left edge, from its glyphs' characters on a right-to-left line
                guard let visual else { return manager.location(forGlyphAt: g).x }
                let cs = manager.characterRange(forGlyphRange: NSRange(location: g, length: next - g), actualGlyphRange: nil)
                return (cs.location..<NSMaxRange(cs)).compactMap { visual.x[$0] }.min() ?? manager.location(forGlyphAt: g).x
            }
            let opportunities = gaps.map { c in (c - 1, visual?.x[c - 1] ?? manager.location(forGlyphAt: manager.glyphIndexForCharacter(at: c - 1)).x) }
            var points: [CGPoint] = []
            for (j, s) in starts.enumerated() {
                let c = manager.characterIndexForGlyph(at: s)
                let p = CGPoint(x: x(s, to: j + 1 < starts.count ? starts[j + 1] : NSMaxRange(glyphs)), y: manager.location(forGlyphAt: s).y)
                let k = opportunities.reduce(0) { $0 + ($1.1 < p.x - 0.001 || abs($1.1 - p.x) <= 0.001 && $1.0 < c ? 1 : 0) }
                points.append(CGPoint(x: p.x + dx + CGFloat(k) * add, y: p.y))
            }
            for (j, s) in starts.enumerated() {
                let next = j + 1 < starts.count ? starts[j + 1] : NSMaxRange(glyphs)
                manager.setLocation(points[j], forStartOfGlyphRange: NSRange(location: s, length: next - s))
            }
            manager.moved = true
        }
    }

    /// Where a line's glyphs `shown` (its characters `chars`, trailing white space left out) sit in the container:
    /// TextKit's boundingRect(forGlyphRange:), except where it is wider than the characters' advances, as it is for a
    /// line with right-to-left glyphs or Thai ("אלא ממנה." 58 px wide measured 92 px from 9 px left of it, which put a
    /// right-to-left or mixed last line 9–30 px short of the edge text-align-last aligns it to): then from the leftmost
    /// glyph, as wide as the advances. (A line's trailing kern, an inline box's end spacing, stays out as TextKit has it.)
    /// The hyphen TextKit shows at a line broken at a hyphenation opportunity (a U+00AD, `hyphens: auto`) is not among
    /// the characters: the advances count it (`hyphenEnd`).
    private func lineExtent(_ shown: NSRange, _ chars: NSRange, _ line: CGRect) -> CGRect {
        let box = manager.boundingRect(forGlyphRange: shown, in: container)
        // (a line with an atomic inline keeps TextKit's: its placeholders' kerns and negative margins move glyphs as
        // TextKit has them laid out; in a right-to-left text beside floats TextKit's bounding rect is not where it laid
        // the glyphs out (a line beside a left float started at the fragment's right end), its used rect is)
        var atomics = false
        storage.enumerateAttribute(.nnAtomic, in: chars) { v, _, stop in if v != nil { atomics = true; stop.pointee = true } }
        guard !atomics else { return isRTL && !container.exclusions.isEmpty ? manager.lineFragmentUsedRect(forGlyphAt: shown.location, effectiveRange: nil) : box }
        let measured = NSMutableAttributedString(attributedString: storage.attributedSubstring(from: chars))
        if hyphenEnd(shown, chars) {
            let attributes = storage.attributes(at: NSMaxRange(chars) - 1, effectiveRange: nil)
            measured.append(NSAttributedString(string: "-", attributes: attributes))
        }
        let width = CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(measured), nil, nil, nil))
        guard box.width > width + 1 else { return box }
        var minX = CGFloat.infinity
        for g in shown.location..<NSMaxRange(shown) where !manager.notShownAttribute(forGlyphAt: g) {
            minX = min(minX, manager.location(forGlyphAt: g).x)
        }
        return minX.isFinite ? CGRect(x: line.minX + minX, y: line.minY, width: width, height: line.height) : box
    }

    /// Whether TextKit ends the line (its glyphs `shown`, characters `chars`) with a hyphen it shows for a break at a
    /// hyphenation opportunity: a soft hyphen as its last character (drawn as "-" there, zero-width in the advances), or
    /// with `hyphens: auto` a "-" glyph TextKit added after the last character (mapped to that character).
    /// A line (glyphs `shown`, characters `chars`) TextKit ended at a hyphenation point of a `hyphens: auto` run
    /// (`.nnHyphenate`, CSS Text 3 §6.1): a break that stands (fixOverlongWords).
    private func hyphenated(_ shown: NSRange, _ chars: NSRange) -> Bool {
        chars.length > 0 && storage.attribute(.nnHyphenate, at: NSMaxRange(chars) - 1, effectiveRange: nil) != nil && hyphenEnd(shown, chars)
    }

    private func hyphenEnd(_ shown: NSRange, _ chars: NSRange) -> Bool {
        let c = NSMaxRange(chars) - 1
        if (storage.string as NSString).character(at: c) == 0xAD { return true }
        let g = NSMaxRange(shown) - 1
        guard shown.length > 1, manager.characterIndexForGlyph(at: g) == manager.characterIndexForGlyph(at: g - 1),
              let font = storage.attribute(.font, at: c, effectiveRange: nil) as? UIFont else { return false }
        var hyphen: UniChar = 0x2D, glyph: CGGlyph = 0
        return CTFontGetGlyphsForCharacters(font as CTFont, &hyphen, &glyph, 1) && glyph == manager.cgGlyph(at: g)
    }

    /// A justification opportunity after character `i` (CSS Text 3 §6.4, as Blink): after a word separator (U+0020,
    /// U+00A0), and with text-justify auto between a CJK ideograph or kana and its neighbour (a space too); inter-character between
    /// any two typographic character units (grapheme clusters: a Khmer vowel sign stays with its letter). By the
    /// `text-justify` of the character's own run (`.nnJustify`).
    private func opportunity(_ text: NSString, _ i: Int) -> Bool {
        // bidi controls are not characters to justification (Blink skips them, crbug 331680200): no gap after one, and
        // the one before them is by the character after them (`東⁦京`: one gap, before the isolate)
        func control(_ u: unichar) -> Bool { Self.opensBidi(u) || Self.closesBidi(u) || u == 0x200E || u == 0x200F }
        // nor are an atomic inline's own zero-width spaces (NNInlineContent.appendAtomic); no gap between two atomic
        // inlines (Blink; WPT text-justify-inter-character-atomic-inline: X, 10 px, two touching images, 10 px, X)
        func skipped(_ k: Int) -> Bool {
            let u = text.character(at: k)
            return control(u) || u == 0x200B && (k > 0 && text.character(at: k - 1) == 0xFFFC || k + 1 < text.length && text.character(at: k + 1) == 0xFFFC)
        }
        let c = text.character(at: i)
        if skipped(i) { return false }
        var j = i + 1
        while j < text.length - 1, skipped(j) { j += 1 }
        let next = text.character(at: j)
        if c == 0xFFFC, next == 0xFFFC { return false }
        let justify = storage.attribute(.nnJustify, at: i, effectiveRange: nil) as? String ?? lines.justify
        if c == 0x20 || c == 0xA0 { return justify != "none" }
        if NSMaxRange(text.rangeOfComposedCharacterSequence(at: i)) > i + 1 { return false }
        switch justify {
        case "inter-character", "distribute": return true // (distribute: an inline style's; the legacy alias)
        case "auto": return Self.isCJK(c) || Self.isCJK(next)
        default: return false
        }
    }

    /// CJK ideographs, kana and CJK symbols (Blink's IsCJKIdeographOrSymbol, the BMP part).
    static func isCJK(_ c: UInt16) -> Bool {
        (0x2E80...0x2FDF).contains(c) || (0x3000...0x30FF).contains(c) || (0x3190...0x9FFF).contains(c) || (0xF900...0xFAFF).contains(c)
            || (0xFF00...0xFF60).contains(c) || UTF16.isLeadSurrogate(c) && (0xD840...0xD87F).contains(c)
    }

    /// ::first-line at the container's width: the text laid out with the first line's style throughout gives where its
    /// first line ends; the characters up to there take that style, the rest their own.
    /// Unconstrained (`maxContent`), the first line's style stays throughout.
    private func compose(_ firstLine: FirstLine, _ plain: NSAttributedString, width: CGFloat) {
        composedFor = width
        storage.setAttributedString(firstLine.text)
        manager.ensureLayout(for: container)
        guard storage.length > 0, width < .greatestFiniteMagnitude else { return }
        var line = NSRange()
        manager.lineFragmentRect(forGlyphAt: 0, effectiveRange: &line)
        let end = NSMaxRange(manager.characterRange(forGlyphRange: line, actualGlyphRange: nil))
        guard end < storage.length else { return } // all of it is the first line
        let text = NSMutableAttributedString(attributedString: plain)
        firstLine.text.enumerateAttributes(in: NSRange(location: 0, length: end)) { a, r, _ in text.setAttributes(a, range: r) }
        storage.setAttributedString(text)
    }

    /// `text-wrap: balance` widths by available width (only those narrower than it).
    private var balanced: [CGFloat: CGFloat] = [:]
    private var balanceChecked: Set<CGFloat> = []
    /// The box's width the lines were balanced in, under text-align: justify (nil: not narrowed): CSS justifies a
    /// balanced line to the line box's width, not the narrower width it was broken at (CSS Text 4 §6.2; Chrome 157:
    /// "123456789   123   567", WPT text-wrap-balance-align-001). The Kotlin twin aligns in the box's width already.
    private var balancedFrom: CGFloat?

    /// text-wrap: balance (2 to 6 lines, as Chromium balances): the width of the evenest breaking into as many lines
    /// as at `width` (`evenWidth`), else the narrowest width at which the text still takes that many lines, found by
    /// bisection to a pixel. The Kotlin twin: NNTextLayout.balancedWidth.
    private func balancedWidth(_ width: CGFloat) -> CGFloat {
        if let w = balanced[width] { return w }
        if balanceChecked.contains(width) { return width }
        balanceChecked.insert(width)
        setContainerWidth(width)
        let count = lineCount
        guard count >= 2, count <= 6 else { return width }
        var hi = width
        let step = 1 / UIScreen.main.scale
        if let even = evenWidth(width, count: count) { hi = even } else {
            var lo = width / CGFloat(count)
            for _ in 0..<12 { // ~width/4096: below a pixel for any phone or tablet width
                let mid = (lo + hi) / 2
                setContainerWidth(mid)
                if lineCount == count { hi = mid } else { lo = mid }
            }
        }
        hi = min(width, (hi / step).rounded(.up) * step)
        if hi < width - step { balanced[width] = hi }
        setContainerWidth(hi)
        return hi < width - step ? hi : width
    }

    /// Chromium's balancing (ScoreLineBreaker): of the breakings into `count` lines that fit `width`, the one whose
    /// lines are the most even (the least sum of their squared widths: the squared slack against the average), at the
    /// line break opportunities (UAX #14 as `tailoredBreaks` finds them: spaces, CJK, dashes; the Kotlin twin's ICU
    /// `breaks`); the width of its widest line, when TextKit breaks there at that width (nil: a forced break, atomic
    /// inlines, floats, or TextKit breaks elsewhere). Beside floats the bisection's narrowest width stands, each line
    /// less what the floats take of it (Blink; WPT text-wrap-balance-float-001): the chosen lines were placed without
    /// the floats (text under a float).
    private func evenWidth(_ width: CGFloat, count: Int) -> CGFloat? {
        let text = storage.string as NSString
        guard atomics.isEmpty, container.exclusions.isEmpty, text.length > 0 else { return nil }
        for i in 0..<text.length where [0x0A, 0x2028].contains(text.character(at: i)) { return nil }
        let (override, plain) = tailoredBreaks()
        var starts = [0] + plain.filter { override[$0] ?? true }.union(override.filter(\.value).keys).filter { $0 > 0 && $0 < text.length }.sorted()
        starts.append(text.length)
        let line = CTLineCreateWithAttributedString(storage)
        let x = starts.map { CTLineGetOffsetForStringIndex(line, $0, nil) }
        let indent = (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.firstLineHeadIndent ?? 0
        func lineWidth(_ a: Int, _ b: Int) -> CGFloat { // trailing spaces hang
            var e = starts[b]
            while e > starts[a], text.character(at: e - 1) == 0x20 { e -= 1 }
            return CTLineGetOffsetForStringIndex(line, e, nil) - x[a] + (a == 0 ? indent : 0)
        }
        let n = starts.count
        var cost = [[CGFloat]](repeating: [CGFloat](repeating: .infinity, count: n), count: count + 1)
        var from = [[Int]](repeating: [Int](repeating: -1, count: n), count: count + 1)
        cost[0][0] = 0
        for k in 1...count {
            for b in 1..<n {
                for a in stride(from: b - 1, through: 0, by: -1) where cost[k - 1][a] < .infinity {
                    let w = lineWidth(a, b)
                    if w > width { break } // longer still from further back
                    if cost[k - 1][a] + w * w < cost[k][b] { cost[k][b] = cost[k - 1][a] + w * w; from[k][b] = a }
                }
            }
        }
        guard cost[count][n - 1] < .infinity else { return nil }
        var chosen: [Int] = [], widest: CGFloat = 0, b = n - 1
        for k in stride(from: count, to: 0, by: -1) {
            let a = from[k][b]
            widest = max(widest, lineWidth(a, b))
            chosen.insert(starts[a], at: 0)
            b = a
        }
        // TextKit breaks there when each line's fragment is as wide as the line (and a pixel): placed in the balanced
        // width as the paragraph aligns lines
        let step = 1 / UIScreen.main.scale, at = min(width, (widest / step).rounded(.up) * step)
        let alignment = (storage.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle)?.alignment ?? .left
        var b2 = n - 1
        container.lines = [:]
        for k in stride(from: count, to: 0, by: -1) {
            let a = from[k][b2], w = lineWidth(a, b2) + 1
            container.lines[starts[a]] = (alignment == .center ? max(0, (at - w) / 2) : alignment == .right ? max(0, at - w) : 0, w)
            b2 = a
        }
        container.linesFor = at + 0.02 // setContainerWidth's slack
        manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil)
        setContainerWidth(at)
        var laid: [Int] = []
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { [manager] _, _, _, g, _ in
            laid.append(manager.characterIndexForGlyph(at: g.location))
        }
        if laid != chosen {
            container.lines = [:]; container.linesFor = -1
            manager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil)
            return nil
        }
        return widest
    }

    private var lineCount: Int {
        var n = 0
        manager.enumerateLineFragments(forGlyphRange: manager.glyphRange(for: container)) { _, _, _, _, _ in n += 1 }
        return n
    }

    /// A bidi line's pieces of a chip (an rtl paragraph, or right-to-left text in it): its glyphs' visual extents on the
    /// line (TextKit's enclosing rects, left to right), with the padding on the outer ends; nil for a left-to-right line,
    /// whose pieces run from the chip's first glyph to the glyph after it.
    private func bidiPieces(_ chip: Chip, _ part: NSRange) -> [(minX: CGFloat, maxX: CGFloat)]? {
        let style = storage.attribute(.paragraphStyle, at: chip.range.location, effectiveRange: nil) as? NSParagraphStyle
        if style?.baseWritingDirection != .rightToLeft {
            let chars = manager.characterRange(forGlyphRange: part, actualGlyphRange: nil), text = storage.string as NSString
            guard (chars.location..<NSMaxRange(chars)).contains(where: { NNBidi.isRTL(UInt32(text.character(at: $0))) }) else { return nil }
        }
        var rects: [CGRect] = []
        manager.enumerateEnclosingRects(forGlyphRange: part, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0), in: container) { r, _ in
            if r.width > 0 { rects.append(r) }
        }
        rects.sort { $0.minX < $1.minX }
        guard !rects.isEmpty else { return nil }
        var out = rects.map { (minX: $0.minX, maxX: $0.maxX) }
        out[0].minX -= chip.padLeft
        out[out.count - 1].maxX += chip.padRight
        // the margin after the chip (an inside marker's gap, in its kerning) is on its logical end: the left in an rtl line
        if chip.marginRight > 0, NSMaxRange(part) == NSMaxRange(manager.glyphRange(forCharacterRange: chip.range, actualCharacterRange: nil)) {
            if style?.baseWritingDirection == .rightToLeft { out[0].minX = min(out[0].maxX, out[0].minX + chip.marginRight) }
            else { out[out.count - 1].maxX = max(out[out.count - 1].minX, out[out.count - 1].maxX - chip.marginRight) }
        }
        return out
    }

    /// The chip's border-box rectangle on each line it is on.
    private func fragments(_ chip: Chip, origin: CGPoint) -> [CGRect] { fragmentLines(chip, origin: origin).map(\.rect) }

    /// A `beforeSpace` chip's offset on a line: the advance of the space after it while that space is not at the line's
    /// end (only white space and forced breaks after it there), else 0 (the Kotlin twin's spaceAfter).
    private func spaceGap(_ chip: Chip, _ lineGlyphs: NSRange) -> CGFloat {
        guard chip.beforeSpace, NSMaxRange(chip.range) < storage.length else { return 0 }
        let g = manager.glyphIndexForCharacter(at: NSMaxRange(chip.range))
        guard g >= lineGlyphs.location, g + 1 < NSMaxRange(lineGlyphs), !beforeForcedBreak(g, lineGlyphs) else { return 0 }
        return manager.location(forGlyphAt: g + 1).x - manager.location(forGlyphAt: g).x
    }

    /// Whether only collapsible white space and forced breaks follow glyph `next` on its line (CSS Text 3 §4.1.3 removes
    /// that white space at the line's end: a fragment ending before it ends at its last glyph).
    private func beforeForcedBreak(_ next: Int, _ lineGlyphs: NSRange) -> Bool {
        guard next < NSMaxRange(lineGlyphs) else { return false }
        let units = storage.string as NSString
        return (next..<NSMaxRange(lineGlyphs)).allSatisfy { g in
            let i = manager.characterIndexForGlyph(at: g), c = units.character(at: i)
            return c == 0x0A || c == 0x2028 || [0x20, 0x09, 0x200B].contains(c) && storage.attribute(.nnPreserved, at: i, effectiveRange: nil) == nil
        }
    }

    /// The box's end side (and its inner boxes') kerned onto the collapsible spaces of `part` after `shown` that a forced
    /// break's line loses: it follows the shown text (`<span class=padded>foo </span><br>`); 0 without one there.
    private func sidesAfter(_ shown: NSRange, _ chip: Chip, _ part: NSRange, _ lineGlyphs: NSRange) -> CGFloat {
        let last = NSMaxRange(chip.range) - 1
        guard NSMaxRange(part) < NSMaxRange(lineGlyphs), manager.characterIndexForGlyph(at: NSMaxRange(part) - 1) == last else { return 0 }
        let sides = (NSMaxRange(shown)..<NSMaxRange(part)).reduce(CGFloat(0)) {
            $0 + (storage.attribute(.nnBoxSpace, at: manager.characterIndexForGlyph(at: $1), effectiveRange: nil) as? CGFloat ?? 0)
        }
        guard sides > 0 else { return 0 }
        return max(0, sides - chip.marginRight - (storage.attribute(.nnBoxLead, at: last, effectiveRange: nil) as? CGFloat ?? 0))
    }

    /// `part` without its trailing white space at a line's end (not no-break spaces, which do not hang); `all: false`
    /// keeps preserved spaces (before a forced break: only collapsible ones are removed).
    /// `hanging: true` keeps what hangs painted: other space separators (U+3000) and, unless `all`, preserved spaces.
    private func lastShown(_ part: NSRange, all: Bool, hanging: Bool = false) -> NSRange {
        let units = storage.string as NSString
        var last = NSMaxRange(part) - 1
        while last > part.location, case let i = manager.characterIndexForGlyph(at: last), let c = UnicodeScalar(units.character(at: i)),
              c.value != 0xA0, CharacterSet.whitespacesAndNewlines.contains(c), !hanging || !Self.otherSpace(c.value),
              all || storage.attribute(.nnPreserved, at: i, effectiveRange: nil) == nil || c.value == 0x0A || c.value == 0x2028 { last -= 1 }
        // (a forced break is never shown, also under `pre`: the preserved space before a `<br>` ends the line's shown
        // text and keeps its inline background, WPT white-space-pre-wrap-trailing-spaces-015's reference)
        return NSRange(location: part.location, length: last - part.location + 1)
    }

    /// CSS Text 3 §4.1.3's other space separators (Zs but U+0020 and the no-break ones: U+3000 ideographic space, …): not
    /// collapsible; at a line's end they hang, painted (the Kotlin twin's otherSpace).
    static func otherSpace(_ c: UInt32) -> Bool { c == 0x3000 || c == 0x1680 || (0x2000...0x200A).contains(c) && c != 0x2007 || c == 0x205F }

    /// The chip's fragments with the glyph range of the line each is on.
    private func fragmentLines(_ chip: Chip, origin: CGPoint) -> [(rect: CGRect, line: NSRange)] {
        let glyphs = manager.glyphRange(forCharacterRange: chip.range, actualCharacterRange: nil)
        var out: [(rect: CGRect, line: NSRange)] = []
        manager.enumerateLineFragments(forGlyphRange: glyphs) { [manager] line, used, _, lineGlyphs, _ in
            let part = NSIntersectionRange(glyphs, lineGlyphs)
            guard part.length > 0 else { return }
            let first = manager.location(forGlyphAt: part.location)
            if let pieces = self.bidiPieces(chip, part) {
                let baseline = line.minY + first.y
                for p in pieces {
                    out.append((CGRect(x: origin.x + p.minX, y: origin.y + baseline - chip.ascent - chip.padTop,
                                       width: p.maxX - p.minX, height: chip.ascent + chip.descent + chip.padTop + chip.padBottom), lineGlyphs))
                }
                return
            }
            let gap = self.spaceGap(chip, lineGlyphs)
            let minX = line.minX + first.x - (part.location == glyphs.location ? chip.padLeft : 0) + gap
            let next = NSMaxRange(part)
            var maxX = gap + (next < NSMaxRange(lineGlyphs)
                ? line.minX + manager.location(forGlyphAt: next).x - (next == NSMaxRange(glyphs) ? chip.marginRight : 0)
                : manager.moved ? manager.endX(part, line: line) : used.maxX)
            // a fragment that ends the line ends at its last glyph: the space the line broke at is not in it (CSS Text 3 §4.1.3;
            // a no-break space does not hang: WPT slice-inline-fragmentation-001's `&nbsp;<br>`, the Kotlin twin's `hangs`);
            // so does one followed on its line by collapsible white space and a forced break only (`<span>a </span><br>`:
            // the space is removed at the line's end, the -ref's absolute boxes as wide as their spans' text; drawChip)
            let ends = next >= NSMaxRange(lineGlyphs) || next < NSMaxRange(glyphs)
            if ends || self.beforeForcedBreak(next, lineGlyphs) {
                let shown = self.lastShown(part, all: ends)
                if ends || shown.length < part.length {
                    maxX = min(maxX, (manager.moved ? manager.endX(shown, line: line) : manager.boundingRect(forGlyphRange: shown, in: self.container).maxX) + self.sidesAfter(shown, chip, part, lineGlyphs))
                }
            }
            // ending the line with the box's end: its right margin (kerning after the last glyph) is not in it (drawChip)
            if next == NSMaxRange(glyphs), next >= NSMaxRange(lineGlyphs), chip.marginRight > 0 {
                let chars = manager.characterRange(forGlyphRange: part, actualGlyphRange: nil)
                maxX = min(maxX, minX + self.advance(chars) - chip.marginRight + (part.location == glyphs.location ? chip.padLeft : 0))
            }
            let baseline = line.minY + first.y
            out.append((CGRect(x: origin.x + minX, y: origin.y + baseline - chip.ascent - chip.padTop,
                               width: maxX - minX, height: chip.ascent + chip.descent + chip.padTop + chip.padBottom), lineGlyphs))
        }
        return out
    }

    /// An inline box's outline (CSS UI 4 §5.1): the outer edge of the union of its fragments (outset by the offset),
    /// `outline-width` wide, as Chrome draws a wrapped inline's. A negative offset shrinks each fragment at most to its
    /// centre line, per axis: no shape's outside gets smaller than twice the width (§5.4, Blink's AdjustedOutlineOffset).
    private func drawOutline(_ chip: Chip, origin: CGPoint, in ctx: CGContext) {
        if chip.shiftX != 0 { ctx.saveGState(); ctx.translateBy(x: chip.shiftX, y: 0) }
        defer { if chip.shiftX != 0 { ctx.restoreGState() } }
        guard let color = chip.outlineColor else { return }
        let rects = fragments(chip, origin: origin)
        guard !rects.isEmpty else { return }
        func union(_ w: CGFloat) -> CGPath {
            let grown = rects.map { $0.insetBy(dx: -max(chip.outlineOffset, -$0.width / 2) - w, dy: -max(chip.outlineOffset, -$0.height / 2) - w) }
            return grown.dropFirst().reduce(CGPath(rect: grown[0], transform: nil)) { $0.union(CGPath(rect: $1, transform: nil)) }
        }
        // `auto`: Chrome's focus ring, as a box's (NNBoxView+Effects): 2 px centred on the offset edge, corners at least 3 px
        func rounded(_ d: CGFloat, _ r: CGFloat) -> CGPath {
            let paths = rects.map { UIBezierPath(roundedRect: $0.insetBy(dx: -d, dy: -d), cornerRadius: r).cgPath }
            return paths.dropFirst().reduce(paths[0]) { $0.union($1) }
        }
        let r = max(chip.radius + chip.outlineOffset, 3)
        let ring = chip.outlineAuto ? rounded(chip.outlineOffset + chip.outlineWidth / 2, r + chip.outlineWidth / 2)
            .subtracting(rounded(chip.outlineOffset - chip.outlineWidth / 2, max(r - chip.outlineWidth / 2, 0)))
            : union(chip.outlineWidth).subtracting(union(0))
        ctx.saveGState()
        ctx.setFillColor(color.cgColor)
        ctx.addPath(ring)
        ctx.fillPath()
        ctx.restoreGState()
    }

    /// An inline box's `background-clip: text` (Backgrounds 4 §2.1) on the line `only`: its color, then its gradient laid
    /// out over the box's line fragments end to end, in its fragments there, drawn through a mask of its own glyphs there
    /// (white on black, at the context's scale).
    private func drawClippedBackground(_ chip: Chip, origin: CGPoint, line only: NSRange, in ctx: CGContext) {
        if chip.shiftX != 0 { ctx.saveGState(); ctx.translateBy(x: chip.shiftX, y: 0) }
        defer { if chip.shiftX != 0 { ctx.restoreGState() } }
        let glyphs = NSIntersectionRange(manager.glyphRange(forCharacterRange: chip.range, actualCharacterRange: nil), only)
        let all = fragmentLines(chip, origin: origin)
        let union = all.reduce(CGRect.null) { $1.line == only ? $0.union($1.rect) : $0 }
        guard !union.isNull, union.width > 0, union.height > 0 else { return }
        let scale = max(ctx.userSpaceToDeviceSpaceTransform.a, 1)
        // on the pixel grid: the mask's pixels are the context's, so its glyphs land where drawText puts them (a mask
        // rounded up in size only was stretched over the fractional area: its glyphs drawn up to a pixel low, a hairline
        // of the text's own colour along their tops, WPT clip-text-inline)
        let x0 = (union.minX * scale).rounded(.down), y0 = (union.minY * scale).rounded(.down)
        let x1 = (union.maxX * scale).rounded(.up), y1 = (union.maxY * scale).rounded(.up)
        let area = CGRect(x: x0 / scale, y: y0 / scale, width: (x1 - x0) / scale, height: (y1 - y0) / scale)
        let w = Int(x1 - x0), h = Int(y1 - y0)
        guard w * h <= 4096 * 4096, let mask = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                                          space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
        mask.scaleBy(x: scale, y: -scale) // UIKit's y down
        mask.translateBy(x: -area.minX, y: -area.maxY)
        UIGraphicsPushContext(mask)
        manager.ink = UIColor.white.cgColor // (as drawGlyphMask: an edit of the storage's colors would drop moved glyphs)
        manager.drawGlyphs(forGlyphRange: glyphs, at: origin)
        manager.ink = nil
        UIGraphicsPopContext()
        guard let image = mask.makeImage() else { return }
        ctx.saveGState()
        // the mask is upright: clipped in an unflipped frame (an image drawn in UIKit's flipped context turns over)
        ctx.translateBy(x: 0, y: area.minY + area.maxY)
        ctx.scaleBy(x: 1, y: -1)
        ctx.clip(to: area, mask: image)
        ctx.scaleBy(x: 1, y: -1)
        ctx.translateBy(x: 0, y: -(area.minY + area.maxY))
        if let c = chip.clipColor { ctx.setFillColor(c.cgColor); ctx.fill(area) }
        if let layers = chip.clipGradient?.list { // bottom layer first
            // box-decoration-break: slice (Backgrounds 3 §5.4): the fragments laid end to end, the gradients over that strip
            let frags = all.filter { $0.rect.width > 0 }
            let strip = CGSize(width: frags.reduce(0) { $0 + $1.rect.width }, height: frags.map(\.rect.height).max() ?? 0)
            var x: CGFloat = 0
            for (f, line) in frags {
                defer { x += f.width }
                guard line == only else { continue }
                ctx.saveGState()
                ctx.clip(to: f)
                ctx.translateBy(x: f.minX - x, y: f.minY)
                for g in layers.reversed() {
                    let layer = CAGradientLayer()
                    layer.frame = CGRect(origin: .zero, size: strip)
                    NNGradient.configure(layer, g, size: strip, matrix: chip.colorMatrix)
                    NNGradient.draw(layer, in: ctx) // (render(in:) shifts its colours)
                }
                ctx.restoreGState()
            }
        }
        ctx.restoreGState()
    }

    /// The chip's fragments (on the line `only` when given).
    private func drawChip(_ chip: Chip, origin: CGPoint, line only: NSRange? = nil, in ctx: CGContext) {
        if chip.shiftX != 0 { ctx.saveGState(); ctx.translateBy(x: chip.shiftX, y: 0) }
        defer { if chip.shiftX != 0 { ctx.restoreGState() } }
        let glyphs = manager.glyphRange(forCharacterRange: chip.range, actualCharacterRange: nil)
        manager.enumerateLineFragments(forGlyphRange: only.map { NSIntersectionRange(glyphs, $0) } ?? glyphs) { [manager] line, used, _, lineGlyphs, _ in
            let part = NSIntersectionRange(glyphs, lineGlyphs)
            guard part.length > 0 else { return }
            let first = manager.location(forGlyphAt: part.location)
            let baseline = line.minY + first.y
            let open = self.openSides(chip, starts: part.location == glyphs.location, ends: NSMaxRange(part) >= NSMaxRange(glyphs))
            if let pieces = self.bidiPieces(chip, part) { // a bidi line: its visual pieces
                for p in pieces {
                    self.paintChip(chip, CGRect(x: origin.x + p.minX, y: origin.y + baseline - chip.ascent - chip.padTop,
                                                width: p.maxX - p.minX, height: chip.ascent + chip.descent + chip.padTop + chip.padBottom), open: open, in: ctx)
                }
                return
            }
            let gap = self.spaceGap(chip, lineGlyphs)
            let minX = line.minX + first.x - (part.location == glyphs.location ? chip.padLeft : 0) + gap
            // The run ends where the next glyph starts: that includes its letter-spacing and right padding.
            let next = NSMaxRange(part)
            // (less the next box's margin, border and padding kerned onto its last character: `<span>a</span><span>b</span>`)
            let lead = next == NSMaxRange(glyphs) && chip.range.length > 0
                ? self.storage.attribute(.nnBoxLead, at: NSMaxRange(chip.range) - 1, effectiveRange: nil) as? CGFloat ?? 0 : 0
            var maxX = gap + (next < NSMaxRange(lineGlyphs)
                ? line.minX + manager.location(forGlyphAt: next).x - (next == NSMaxRange(glyphs) ? chip.marginRight + lead : 0)
                : used.maxX)
            // a fragment the line breaks after ends at its last glyph: the space the line broke at is not in it (CSS Text 3
            // §4.1.3; `fragments`), as Blink paints a wrapped highlight; so does one before collapsible white space and a
            // forced break only (`<span>a </span><br>`: background and border where its outline and containing block end)
            if chip.polygon == nil, next < NSMaxRange(glyphs) || self.beforeForcedBreak(next, lineGlyphs) {
                let shown = self.lastShown(part, all: next < NSMaxRange(glyphs))
                if shown.length < part.length {
                    maxX = min(maxX, (manager.moved ? manager.endX(shown, line: line) : manager.boundingRect(forGlyphRange: shown, in: self.container).maxX) + self.sidesAfter(shown, chip, part, lineGlyphs))
                }
            }
            // white space that hangs at the line's end keeps its background past it (CSS Text 3 §4.1.3, as Blink paints it):
            // preserved spaces (pre-wrap) and other space separators (U+3000), not collapsible ones (WPT
            // trailing-ideographic-space-004, -011, -019; the Kotlin twin's `painted`)
            if chip.polygon == nil, next >= NSMaxRange(lineGlyphs) || self.beforeForcedBreak(next, lineGlyphs) {
                let shown = self.lastShown(part, all: false, hanging: true)
                let chars = manager.characterRange(forGlyphRange: shown, actualGlyphRange: nil), units = self.storage.string as NSString
                if chars.length > 0, case let c = units.character(at: NSMaxRange(chars) - 1),
                   Self.otherSpace(UInt32(c)) || (c == 0x20 || c == 0x09) && self.storage.attribute(.nnPreserved, at: NSMaxRange(chars) - 1, effectiveRange: nil) != nil {
                    maxX = max(maxX, minX + self.advance(chars) + (part.location == glyphs.location ? chip.padLeft : 0))
                }
            }
            if next == NSMaxRange(glyphs), next >= NSMaxRange(lineGlyphs), chip.marginRight > 0 || maxX - minX < 0.5 {
                // ending the line: at its advance less its margin (the used rect has the margin's letter-spacing, or ends
                // before a width: 0 item's disc)
                let chars = manager.characterRange(forGlyphRange: part, actualGlyphRange: nil)
                let end = minX + self.advance(chars) - chip.marginRight + (part.location == glyphs.location ? chip.padLeft : 0)
                maxX = maxX - minX < 0.5 ? end : min(maxX, end)
            }
            self.paintChip(chip, CGRect(x: origin.x + minX, y: origin.y + baseline - chip.ascent - chip.padTop,
                                        width: maxX - minX, height: chip.ascent + chip.descent + chip.padTop + chip.padBottom), open: open, in: ctx)
        }
    }

    /// The physical sides of a fragment that `box-decoration-break: slice` leaves open (no radii, no border): the start
    /// side unless it holds the box's start, the end side unless it holds its end (an rtl paragraph's start is its right).
    private func openSides(_ chip: Chip, starts: Bool, ends: Bool) -> (left: Bool, right: Bool) {
        guard !chip.clone else { return (false, false) }
        let rtl = (storage.attribute(.paragraphStyle, at: chip.range.location, effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
        let open = starts && ends ? (left: false, right: false) : rtl ? (left: !ends, right: !starts) : (left: !starts, right: !ends)
        return (open.left || chip.openLeft, open.right || chip.openRight)
    }

    /// An inline box's outer shadows (CSS Backgrounds 3 §7.1), not under its own fragments (§7.1.1: clipped by the border
    /// box). `slice`: the fragments are one box laid end to end (Fragmentation 3 §5.4): each shows that box's shadows
    /// within its own extent, cut at its broken sides (Blink's); `clone`: each fragment's own.
    /// On the line `only` (its fragments there) when given.
    private func drawShadows(_ chip: Chip, origin: CGPoint, line only: NSRange? = nil, in ctx: CGContext) {
        let all = fragmentLines(chip, origin: origin).filter { $0.rect.width > 0 }
        guard !all.isEmpty else { return }
        let frags = all.map(\.rect)
        let total = frags.reduce(0) { $0 + $1.width }
        let rtl = (storage.attribute(.paragraphStyle, at: chip.range.location, effectiveRange: nil) as? NSParagraphStyle)?.baseWritingDirection == .rightToLeft
        var before: CGFloat = 0
        for (i, f) in frags.enumerated() {
            if let only, all[i].line != only { before += f.width; continue }
            let open = openSides(chip, starts: i == 0, ends: i == frags.count - 1)
            // the whole box, placed so that this fragment is its part from `before` (rtl: from its right end)
            let box = open == (false, false) ? f
                : CGRect(x: rtl ? f.maxX + before - total : f.minX - before, y: f.minY, width: total, height: f.height)
            let far: CGFloat = 1e5
            let clip = CGRect(x: open.left ? f.minX : -far, y: -far, width: (open.right ? f.maxX : far) - (open.left ? f.minX : -far), height: 2 * far)
            let radius = min(chip.radius, f.height / 2, f.width / 2)
            ctx.saveGState()
            let path = CGMutablePath()
            path.addRect(clip)
            path.addPath(Self.chipPath(f, radius: radius, open: open))
            ctx.addPath(path)
            ctx.clip(using: .evenOdd)
            for sh in chip.shadows.reversed() { // the first on top
                let shape = Self.chipPath(box.insetBy(dx: -sh.spread, dy: -sh.spread), radius: radius > 0 ? radius + sh.spread : 0, open: (false, false))
                if sh.blur <= 0 {
                    ctx.translateBy(x: sh.offset.width, y: sh.offset.height)
                    ctx.addPath(shape)
                    ctx.setFillColor(sh.color.cgColor)
                    ctx.fillPath()
                    ctx.translateBy(x: -sh.offset.width, y: -sh.offset.height)
                } else { // the shape far away, its blurred shadow here (as the text shadows)
                    let away = (f.width + total + 4096).rounded()
                    ctx.saveGState()
                    ctx.setShadow(offset: CGSize(width: sh.offset.width + away, height: sh.offset.height), blur: sh.blur, color: sh.color.cgColor)
                    var t = CGAffineTransform(translationX: -away, y: 0)
                    ctx.addPath(shape.copy(using: &t) ?? shape)
                    ctx.setFillColor(UIColor.black.cgColor)
                    ctx.fillPath()
                    ctx.restoreGState()
                }
            }
            ctx.restoreGState()
            before += f.width
        }
    }

    /// A fragment's outline with its radii on the sides that are not open.
    private static func chipPath(_ r: CGRect, radius: CGFloat, open: (left: Bool, right: Bool)) -> CGPath {
        guard radius > 0 else { return CGPath(rect: r, transform: nil) }
        var corners: UIRectCorner = []
        if !open.left { corners.formUnion([.topLeft, .bottomLeft]) }
        if !open.right { corners.formUnion([.topRight, .bottomRight]) }
        return UIBezierPath(roundedRect: r, byRoundingCorners: corners, cornerRadii: CGSize(width: radius, height: radius)).cgPath
    }

    private func paintChip(_ chip: Chip, _ rect: CGRect, open: (left: Bool, right: Bool) = (false, false), in ctx: CGContext) {
        var r = rect
        if let sides = chip.sides { // the background, then the sides as a box's (the open ones without a border)
            // on the device pixel grid, as Blink paints a box's pixel-snapped border rect (a 2 px top border at a fractional
            // y was two half-covered rows, its position differing by the line's fraction: WPT webkit-line-clamp-031)
            let d = ctx.convertToDeviceSpace(r)
            r = ctx.convertToUserSpace(CGRect(x: d.minX.rounded(), y: d.minY.rounded(), width: d.maxX.rounded() - d.minX.rounded(), height: d.maxY.rounded() - d.minY.rounded()))
            if let c = chip.color {
                ctx.setFillColor(c.cgColor)
                ctx.addPath(Self.chipPath(r, radius: min(chip.radius, r.height / 2, r.width / 2), open: open))
                ctx.fillPath()
            }
            var w = sides.widths
            if open.left { w[3] = 0 }
            if open.right { w[1] = 0 }
            guard w.contains(where: { $0 > 0 }), r.width > 0, r.height > 0 else { return }
            let radius = open != (false, false) ? 0 : min(chip.radius, r.height / 2, r.width / 2), local = CGRect(origin: .zero, size: r.size)
            let layers = NNBorders.layers(widths: w, styles: sides.styles, colors: sides.colors, matrix: chip.colorMatrix)
            NNBorders.layout(layers, frame: local, rect: local, widths: w, radii: Array(repeating: CGSize(width: radius, height: radius), count: 4),
                             scale: ctx.userSpaceToDeviceSpaceTransform.a.magnitude > 0 ? ctx.userSpaceToDeviceSpaceTransform.a.magnitude : 1)
            ctx.saveGState()
            ctx.translateBy(x: r.minX, y: r.minY)
            for l in layers { l.render(in: ctx) }
            ctx.restoreGState()
            return
        }
        if let points = chip.polygon, let c = chip.color {
            ctx.setFillColor(c.cgColor)
            ctx.addLines(between: points.map { CGPoint(x: r.minX + $0.x * r.width, y: r.minY + $0.y * r.height) })
            ctx.closePath()
            ctx.fillPath()
            return
        }
        let radius = min(chip.radius, r.height / 2, r.width / 2)
        if open != (false, false) { // a slice of a box broken across lines: no radii and no border on the open sides
            if let c = chip.color {
                ctx.setFillColor(c.cgColor)
                ctx.addPath(Self.chipPath(r, radius: radius, open: open))
                ctx.fillPath()
            }
            if let b = chip.borderColor, chip.borderWidth > 0 {
                let w = chip.borderWidth
                let inner = CGRect(x: r.minX + (open.left ? 0 : w), y: r.minY + w,
                                   width: r.width - (open.left ? 0 : w) - (open.right ? 0 : w), height: r.height - 2 * w)
                let ring = CGMutablePath()
                ring.addPath(Self.chipPath(r, radius: radius, open: open))
                if inner.width > 0, inner.height > 0 { ring.addPath(Self.chipPath(inner, radius: max(0, radius - w), open: open)) }
                ctx.addPath(ring)
                ctx.setFillColor(b.cgColor)
                ctx.fillPath(using: .evenOdd)
            }
            return
        }
        if let c = chip.color {
            ctx.setFillColor(c.cgColor)
            ctx.addPath(UIBezierPath(roundedRect: r, cornerRadius: radius).cgPath)
            ctx.fillPath()
        }
        if let b = chip.borderColor, chip.borderWidth > 0 {
            let inset = r.insetBy(dx: chip.borderWidth / 2, dy: chip.borderWidth / 2)
            ctx.setStrokeColor(b.cgColor)
            ctx.setLineWidth(chip.borderWidth)
            ctx.addPath(UIBezierPath(roundedRect: inset, cornerRadius: max(0, radius - chip.borderWidth / 2)).cgPath)
            ctx.strokePath()
        }
    }
}

/// Draws CSS decoration lines (solid, double, dotted, dashed, wavy; thickness; underline offset) where Blink draws
/// them (measured on Chrome's captures): the thickness in whole px (an explicit length truncated, `auto` a tenth of
/// the font size, at least 1 px); an underline's top max(1, ⌈t/2⌉) px below the baseline (a set text-underline-offset instead),
/// an overline's bottom at the ascent, a line-through's top a third of the ascent (less half the thickness) above the
/// baseline. A double line's second line is ⌊t + 1⌋ px further out; dotted and dashed lines (`dashes`) are centred
/// on the top of the solid line.
private final class NNLayoutManager: NSLayoutManager {
    /// Glyphs were moved after layout (NNTextLayout.alignLastLines): iOS's boundingRect and enclosing rects keep
    /// TextKit's own positions, the glyphs' locations (which drawing follows) are where they are.
    var moved = false
    /// When set, the glyphs are filled with it instead of their runs' colors (the opaque passes of text-shadows, the mask
    /// of background-clip: text): attributes left alone, as an edit of the storage invalidates the layout.
    var ink: CGColor?
    /// The decoration lines in `ink` too (the mask of background-clip: text), not in their colour.
    var decorationInk = false

    override func showCGGlyphs(_ glyphs: UnsafePointer<CGGlyph>, positions: UnsafePointer<CGPoint>, count glyphCount: Int, font: UIFont,
                               textMatrix: CGAffineTransform, attributes: [NSAttributedString.Key: Any] = [:], in context: CGContext) {
        // a relatively positioned inline box's run, painted `dx` over; an emoji painted `nnRaise` up
        let dx = attributes[.nnShiftX] as? CGFloat ?? 0, up = attributes[.nnRaise] as? CGFloat ?? 0
        if dx != 0 || up != 0 {
            context.saveGState()
            context.translateBy(x: dx, y: -up)
            defer { context.restoreGState() }
            return showGlyphs(glyphs, positions: positions, count: glyphCount, font: font, textMatrix: textMatrix, attributes: attributes, in: context)
        }
        showGlyphs(glyphs, positions: positions, count: glyphCount, font: font, textMatrix: textMatrix, attributes: attributes, in: context)
    }

    private func showGlyphs(_ glyphs: UnsafePointer<CGGlyph>, positions: UnsafePointer<CGPoint>, count glyphCount: Int, font: UIFont,
                            textMatrix: CGAffineTransform, attributes: [NSAttributedString.Key: Any], in context: CGContext) {
        guard let ink else { return super.showCGGlyphs(glyphs, positions: positions, count: glyphCount, font: font, textMatrix: textMatrix, attributes: attributes, in: context) }
        context.saveGState()
        context.setFillColor(ink)
        super.showCGGlyphs(glyphs, positions: positions, count: glyphCount, font: font, textMatrix: textMatrix, attributes: attributes, in: context)
        context.restoreGState()
    }

    /// Where the glyphs of `range` (on the line `line`) end, from the last one's location and width.
    func endX(_ range: NSRange, line: CGRect) -> CGFloat {
        let last = NSMaxRange(range) - 1
        let width = textContainers.first.map { boundingRect(forGlyphRange: NSRange(location: last, length: 1), in: $0).width } ?? 0
        return line.minX + location(forGlyphAt: last).x + width
    }

    override func drawUnderline(forGlyphRange glyphRange: NSRange, underlineType: NSUnderlineStyle, baselineOffset: CGFloat,
                                lineFragmentRect lineRect: CGRect, lineFragmentGlyphRange lineGlyphRange: NSRange, containerOrigin: CGPoint) {
        // from the alphabetic baseline: text-underline-position and -offset (NNTextDecoration.underlineTop)
        draw(.nnUnderline, glyphRange, lineRect, containerOrigin) { font, d, t in d.underlineTop(font, t) }
            ?? super.drawUnderline(forGlyphRange: glyphRange, underlineType: underlineType, baselineOffset: baselineOffset,
                                   lineFragmentRect: lineRect, lineFragmentGlyphRange: lineGlyphRange, containerOrigin: containerOrigin)
    }

    override func drawStrikethrough(forGlyphRange glyphRange: NSRange, strikethroughType: NSUnderlineStyle, baselineOffset: CGFloat,
                                    lineFragmentRect lineRect: CGRect, lineFragmentGlyphRange lineGlyphRange: NSRange, containerOrigin: CGPoint) {
        draw(.nnStrike, glyphRange, lineRect, containerOrigin) { font, _, t in (-font.cssAscent / 3 - t / 2).rounded() }
            ?? super.drawStrikethrough(forGlyphRange: glyphRange, strikethroughType: strikethroughType, baselineOffset: baselineOffset,
                                       lineFragmentRect: lineRect, lineFragmentGlyphRange: lineGlyphRange, containerOrigin: containerOrigin)
    }

    func drawOverline(_ glyphRange: NSRange, lineRect: CGRect, origin: CGPoint) {
        // it grows up from the text top (Blink's TextDecorationOffset: offset − ⌊thickness⌋; Chrome's 1 px overlines end
        // at the ascent)
        draw(.nnOverline, glyphRange, lineRect, origin, outward: -1) { font, _, t in -font.cssAscent - t }
    }

    /// nil when the run has no NNTextDecoration (TextKit draws it). `top`: the line's top edge from the baseline, for a
    /// font, decoration and thickness; `outward`: the side a double line's second line goes (down for underlines).
    @discardableResult
    private func draw(_ key: NSAttributedString.Key, _ glyphRange: NSRange, _ lineRect: CGRect, _ origin: CGPoint, outward: CGFloat = 1,
                      top: (UIFont, NNTextDecoration, CGFloat) -> CGFloat) -> Void? {
        guard let storage = textStorage, let container = textContainers.first, let ctx = UIGraphicsGetCurrentContext() else { return nil }
        let index = characterIndexForGlyph(at: glyphRange.location)
        guard let d = storage.attribute(key, at: index, effectiveRange: nil) as? NNTextDecoration,
              let font = storage.attribute(.font, at: index, effectiveRange: nil) as? UIFont else { return nil }
        let t = d.lineThickness(font)
        let r = boundingRect(forGlyphRange: glyphRange, in: container)
        // the glyph location is the baseline in the line fragment (TextKit passes `baselineOffset` from the bottom), raised
        // with the run; the line is the decorating box's, raised as far as it is
        let raise = storage.attribute(.baselineOffset, at: index, effectiveRange: nil) as? CGFloat ?? 0
        let baseline = origin.y + lineRect.minY + location(forGlyphAt: glyphRange.location).y + raise - d.shift
        let y = baseline + top(font, d, t)
        let dx = storage.attribute(.nnShiftX, at: index, effectiveRange: nil) as? CGFloat ?? 0
        let x0 = origin.x + dx + (moved ? lineRect.minX + location(forGlyphAt: glyphRange.location).x : r.minX)
        // (not over an inline box's margin, border and padding after the run's last character: Blink paints the lines
        // per text fragment)
        let boxSpace = storage.attribute(.nnBoxSpace, at: characterIndexForGlyph(at: NSMaxRange(glyphRange) - 1), effectiveRange: nil) as? CGFloat ?? 0
        let x1 = origin.x + dx + (moved ? endX(glyphRange, line: lineRect) : r.maxX) - boxSpace
        guard x1 > x0 else { return () }
        ctx.saveGState()
        defer { ctx.restoreGState() }
        // text-decoration-skip-ink: auto (CSS Text Decoration 4 §2.6) for underlines and overlines: as Blink, the line has a
        // gap where a glyph's outline crosses the band its ink covers, inset by half a CSS px at the top and the bottom
        // (crossings of less than that are ignored: measured at DPR 2 and 3), widened by min(thickness, 13) px on each side
        if key != .nnStrike, storage.attribute(.nnInkThrough, at: index, effectiveRange: nil) == nil {
            // a wave's ink: the cubic's farthest point is c/(2√3) off its axis for control points c away
            let wave = NNTextDecoration.wave(t).control / (2 * sqrt(3)) + t / 2
            let ink: (CGFloat, CGFloat) = switch d.style {
            case "double": (min(y, y + outward * floor(t + 1)), max(y, y + outward * floor(t + 1)) + t)
            case "dotted", "dashed": (y - t / 2, y + t / 2)
            case "wavy": (y + outward * floor(t + 1) - wave, y + outward * floor(t + 1) + wave)
            default: (y, y + t)
            }
            let band = ink.1 - ink.0 > 1 ? (ink.0 + 0.5, ink.1 - 0.5) : ((ink.0 + ink.1) / 2 - 0.001, (ink.0 + ink.1) / 2 + 0.001)
            let gaps = inkGaps(glyphRange, lineRect, origin, band, dilation: min(t, 13))
            if !gaps.isEmpty {
                // the gaps' edges on device pixels: Blink clips them out without antialiasing, so lines of two thicknesses
                // over the same glyph have the same edges (WPT text-decoration-thickness-ink-skip-dilation); a partly
                // covered column let the line below show through
                func snap(_ x: CGFloat) -> CGFloat {
                    let d = ctx.convertToDeviceSpace(CGPoint(x: x, y: 0))
                    return ctx.convertToUserSpace(CGPoint(x: d.x.rounded(), y: d.y)).x
                }
                ctx.addRect(CGRect(x: x0 - 1, y: band.0 - 1, width: x1 - x0 + 2, height: band.1 - band.0 + 2))
                for g in gaps { let a = snap(g.0), b = snap(g.1); ctx.addRect(CGRect(x: a, y: band.0 - 1, width: b - a, height: band.1 - band.0 + 2)) }
                ctx.clip(using: .evenOdd)
            }
        }
        let color = decorationInk ? ink ?? d.color.cgColor : d.color.cgColor
        ctx.setFillColor(color)
        switch d.style {
        case "double":
            ctx.fill(CGRect(x: x0, y: y, width: x1 - x0, height: t))
            ctx.fill(CGRect(x: x0, y: y + outward * floor(t + 1), width: x1 - x0, height: t))
        case "dotted", "dashed":
            // (the context's scale: device px per CSS px on screen, where the backing store is the screen's scale)
            let m = ctx.userSpaceToDeviceSpaceTransform
            guard let (on, gap) = NNTextDecoration.dashes(d.style, length: x1 - x0, t: t, scale: hypot(m.a, m.b)) else {
                ctx.fill(CGRect(x: x0, y: y - t / 2, width: x1 - x0, height: t)); break
            }
            var x = x0
            while x < x1 - 0.01 {
                ctx.fill(CGRect(x: x, y: y - t / 2, width: min(on, x1 - x), height: t))
                x += on + gap
            }
        case "wavy": // Blink's cubic waves (NNTextDecoration.wave), the axis ⌊t + 1⌋ px out from the line's top (a
            // line-through's at ⌈−ascent/3⌉ − t/2 from the baseline: Blink's wavy offset 0 from its unrounded top, Chrome
            // 157 at t = 1…40), in phase from the decorating box's start (`from`; a block's: its content box)
            ctx.setStrokeColor(color)
            ctx.setLineWidth(t)
            let (period, control) = NNTextDecoration.wave(t)
            let axis = key == .nnStrike ? baseline + (-font.cssAscent / 3).rounded(.up) - t / 2 : y + outward * floor(t + 1)
            ctx.clip(to: CGRect(x: x0, y: axis - control, width: x1 - x0, height: 2 * control))
            var anchor = origin.x
            if let from = d.from { // the inline box's first glyph on this line
                var line = NSRange()
                _ = lineFragmentRect(forGlyphAt: glyphRange.location, effectiveRange: &line, withoutAdditionalLayout: true)
                anchor = origin.x + dx + lineRect.minX + location(forGlyphAt: max(glyphIndexForCharacter(at: min(from, max(0, (textStorage?.length ?? 1) - 1))), line.location)).x
            }
            var x = anchor - ((anchor - x0) / period).rounded(.up) * period
            ctx.move(to: CGPoint(x: x, y: axis))
            while x < x1 {
                ctx.addCurve(to: CGPoint(x: x + period, y: axis), control1: CGPoint(x: x + period / 2, y: axis + control),
                             control2: CGPoint(x: x + period / 2, y: axis - control))
                x += period
            }
            ctx.strokePath()
        default:
            ctx.fill(CGRect(x: x0, y: y, width: x1 - x0, height: t))
        }
        return ()
    }

    /// Where the glyphs' outlines cross the band [top, bottom] (view coordinates), each glyph's crossing widened by
    /// `dilation` on both sides and overlapping ones merged: Skia's glyph intercepts, as Blink clips decorations by them.
    private func inkGaps(_ glyphRange: NSRange, _ lineRect: CGRect, _ origin: CGPoint, _ band: (CGFloat, CGFloat),
                         dilation: CGFloat) -> [(CGFloat, CGFloat)] {
        guard let storage = textStorage, band.1 > band.0 else { return [] }
        let stripe = CGPath(rect: CGRect(x: -1e6, y: band.0, width: 2e6, height: band.1 - band.0), transform: nil)
        var hits: [(CGFloat, CGFloat)] = []
        for g in glyphRange.location..<NSMaxRange(glyphRange) {
            let glyph = cgGlyph(at: g)
            guard glyph != 0, !notShownAttribute(forGlyphAt: g),
                  let font = storage.attribute(.font, at: characterIndexForGlyph(at: g), effectiveRange: nil) as? UIFont else { continue }
            let at = location(forGlyphAt: g)
            var place = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: origin.x + lineRect.minX + at.x, ty: origin.y + lineRect.minY + at.y)
            guard let outline = CTFontCreatePathForGlyph(font, glyph, &place) else { continue }
            // Most letters don't reach the underline. Reject disjoint control bounds
            // before doing a curve intersection for each glyph of every link.
            let bounds = outline.boundingBox
            guard bounds.maxY >= band.0, bounds.minY <= band.1 else { continue }
            let box = outline.intersection(stripe).boundingBoxOfPath
            if !box.isNull, box.width > 0 { hits.append((box.minX - dilation, box.maxX + dilation)) }
        }
        hits.sort { $0.0 < $1.0 }
        var merged: [(CGFloat, CGFloat)] = []
        for h in hits {
            if let last = merged.last, h.0 <= last.1 { merged[merged.count - 1].1 = max(last.1, h.1) } else { merged.append(h) }
        }
        return merged
    }
}

/// A text's container (TextKit 1): rectangular, but beside floats (NNTextLayout.exclusions) a line fragment is shortened by
/// the floats it meets over the line's height (the strut's at least), or moved down past them while the next word does
/// not fit in what is left (CSS 2.1 §9.5). Without exclusions, or at an unconstrained width, TextKit's simple container.
private final class NNTextContainer: NSTextContainer {
    var exclusions: [NNTextLayout.Exclusion] = []
    var strutHeight: CGFloat = 0
    /// The CSS line box of a line starting at a character (NNTextLayout.lineBox), for the exclusions' test.
    var lineHeight: ((Int) -> CGFloat)?
    var wordWidth: ((Int) -> CGFloat)?
    /// The lines do not wrap (nowrap, pre): one stays beside the floats wherever they leave it room, overflowing (Chrome
    /// 157, WPT pre-float-001: no soft wrap opportunity to move down for).
    var noWrap = false

    /// text-wrap: balance's chosen lines (NNTextLayout.evenWidth): by the character a line starts at, its fragment's x and
    /// width, at the container width `linesFor` (the balanced width) only.
    var lines: [Int: (x: CGFloat, width: CGFloat)] = [:]
    var linesFor: CGFloat = -1
    /// A word too long for its line (overflow-wrap: normal, NNTextLayout.fixOverlongWords): by the character its line
    /// starts at, the line's width (the word's), at the container width `wideFor` only.
    var wide: [Int: CGFloat] = [:]
    var wideFor: CGFloat = -1
    /// A text-overflow line wider than the box (NNTextLayout.widenOverflowingLines): by the character it starts at, its
    /// width, at the container width `overflowFor` only.
    var overflowing: [Int: CGFloat] = [:]
    var overflowFor: CGFloat = -1

    /// An atomic inline wider than its line (CSS 2.1 §9.4.2: it overflows the line box): by the character of its
    /// placeholder (NNTextLayout.Atomic.index), its margin box's width (+ the first line's indent at 0). A line that
    /// starts with it is as wide as it, so the zero-width spaces and the space after it stay on its line (TextKit put
    /// each on a line of its own: two 40 px inline-blocks in a 22 px block were 4 lines, Chrome 2).
    var atomicWidths: [Int: CGFloat] = [:]

    override var isSimpleRectangularTextContainer: Bool {
        (exclusions.isEmpty || size.width >= 1e8) && lines.isEmpty && wide.isEmpty && overflowing.isEmpty && !atomicWidths.values.contains { $0 > size.width }
    }

    override func lineFragmentRect(forProposedRect proposedRect: CGRect, at characterIndex: Int, writingDirection baseWritingDirection: NSWritingDirection,
                                   remaining remainingRect: UnsafeMutablePointer<CGRect>?) -> CGRect {
        let r = super.lineFragmentRect(forProposedRect: proposedRect, at: characterIndex, writingDirection: baseWritingDirection, remaining: remainingRect)
        let widened = (abs(size.width - wideFor) < 0.01 ? wide[characterIndex] : nil) ?? (abs(size.width - overflowFor) < 0.01 ? overflowing[characterIndex] : nil)
        if let w = widened, r.height > 0, w > r.width { // a width: 0 box's lines too
            // past the end: start-aligned, overflowing (the left edge in a right-to-left paragraph)
            return CGRect(x: baseWritingDirection == .rightToLeft ? r.maxX - w : r.minX, y: r.minY, width: w, height: r.height)
        }
        if let w = atomicWidths[characterIndex], r.height > 0, w + 0.5 > r.width, exclusions.isEmpty {
            return CGRect(x: baseWritingDirection == .rightToLeft ? r.maxX - w - 0.5 : r.minX, y: r.minY, width: w + 0.5, height: r.height)
        }
        if let line = lines[characterIndex], abs(size.width - linesFor) < 0.01, !r.isEmpty {
            return CGRect(x: r.minX + line.x, y: r.minY, width: min(r.width - line.x, line.width), height: r.height)
        }
        guard !exclusions.isEmpty, size.width < 1e8, !r.isEmpty else { return r }
        var y = max(r.minY, cleared(characterIndex) ?? r.minY)
        let height = max(lineHeight?(characterIndex) ?? r.height, strutHeight)
        var word: CGFloat?
        for _ in 0...exclusions.count {
            let hits = exclusions.filter { !$0.isZero && $0.top < y + height && $0.bottom > y }
            guard let lowest = hits.map(\.bottom).min() else { break }
            let left = hits.map(\.left).max() ?? 0, right = hits.map(\.right).max() ?? 0
            let width = r.width - left - right
            if word == nil { word = wordWidth?(characterIndex) ?? 0 }
            if width > 0, noWrap || width >= word! - 0.01 { return CGRect(x: r.minX + left, y: y, width: width, height: r.height) }
            y = lowest
        }
        return CGRect(x: r.minX, y: y, width: r.width, height: r.height)
    }

    /// The top of a line starting at character `start` after a `<br>` whose `clear` clears floats (`nnClear`): below the
    /// bottom of the floats met before the break on those sides (CSS 2.1 §9.5.2 clearance, which Chrome and Firefox give a
    /// clearing `<br>`'s next line); nil for another line or none of those floats.
    func cleared(_ start: Int) -> CGFloat? {
        guard start > 0, !exclusions.isEmpty, let s = layoutManager?.textStorage, start <= s.length,
              let sides = s.attribute(.nnClear, at: start - 1, effectiveRange: nil) as? Int else { return nil }
        return cleared(sides, before: start)
    }

    /// The bottom of the floats on `sides` (1 left, 2 right) met before character `end` (nil: none).
    func cleared(_ sides: Int, before end: Int) -> CGFloat? {
        exclusions.filter { $0.at < end && $0.side & sides != 0 }.map(\.bottom).max()
    }
}

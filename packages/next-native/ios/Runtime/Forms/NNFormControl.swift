// Native controls of form elements (input, textarea, select), hosted in the element's layout box (`.hosted`): the
// box paints the CSS box (background, border, radius, shadow, outline), the control draws the content inside the
// padding box with the element's font and colors. A control is created with its element and lives as long as it,
// holding the field's live state (value, checked) even while the element has no box.

import UIKit
import yoga

class NNFormControl: UIView, NNHostedElementView {
    private(set) weak var element: NNElement?
    private(set) weak var document: NNDocument?
    /// Padding + border of the element's box: where the content goes.
    private(set) var insets: UIEdgeInsets = .zero
    private(set) var style: NNComputedStyle?
    /// The props the control's state and views follow: those it was made with (its init reads them), then each set
    /// applied (`syncProps`).
    private var configured: NNObject
    /// Its views were configured once (the first flush of its box).
    private var viewsConfigured = false

    init(element: NNElement, document: NNDocument) {
        self.element = element
        self.document = document
        configured = element.props
        super.init(frame: .zero)
        isOpaque = false
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// The control for a form element, or nil (no native control: hidden inputs, unsupported types, other tags).
    static func make(for el: NNElement, document: NNDocument) -> NNFormControl? {
        switch el.tag {
        case "textarea": return NNTextControl(element: el, document: document, multiline: true)
        case "select": return NNSelectControl(element: el, document: document)
        case "progress", "meter": return NNMeterControl(element: el, document: document) // Forms/NNDrawnControls
        case "input":
            switch inputType(el) {
            case "range": return NNRangeControl(element: el, document: document)
            case "file": return NNFileControl(element: el, document: document)
            case let t where NNDateValue.Kind(type: t) != nil: return NNDateControl(element: el, document: document, kind: NNDateValue.Kind(type: t)!)
            case "color": return NNColorControl(element: el, document: document) // Forms/NNColorControl (iOS only)
            case "hidden", "image": return nil
            case "checkbox", "radio": return NNCheckControl(element: el, document: document)
            case "submit", "reset", "button": return NNInputButton(element: el, document: document)
            default: return NNTextControl(element: el, document: document, multiline: false)
            }
        default: return nil
        }
    }

    static func inputType(_ el: NNElement) -> String { (el.props["type"]?.string ?? "text").lowercased() }

    /// The accessibility element of the field (NNBoxView+Accessibility): the control itself, named by its label; text
    /// fields and selects hand out their UIKit view.
    func accessibilityTarget(_ node: NNAXNode) -> NSObject {
        isAccessibilityElement = true
        accessibilityLabel = NNAccessibility.nonEmpty(node.name)
        accessibilityValue = NNAXElement.value(node)
        accessibilityHint = node.hint
        accessibilityTraits = NNAXElement.traits(node)
        accessibilityIdentifier = node.identifier
        if #available(iOS 18.0, *) { accessibilityExpandedStatus = NNAXElement.expandedStatus(node) } // a combobox
        return self
    }

    override func accessibilityActivate() -> Bool {
        guard let element, let document, !NNForms.isDisabled(element) else { return false }
        return NNAXElement.activate(element, in: document)
    }

    /// VoiceOver's swipe up / down on a range (adjustable: NNAXElement.traits): a step, as Safari's.
    override func accessibilityIncrement() { if let element, let document { NNFocus.step(element, up: true, in: document) } }
    override func accessibilityDecrement() { if let element, let document { NNFocus.step(element, up: false, in: document) } }

    // MARK: - State

    /// What the field submits: the text, the selected option, a checkbox's value.
    var value: String {
        get { "" }
        set {}
    }

    /// The field has an entry when its form submits: a select's selected option is not disabled (HTML's entry list).
    var submits: Bool { true }

    /// Several entries (a multiple select's picked options); nil: one, `value`.
    var entryValues: [String]? { nil }

    /// Checkboxes and radio buttons.
    var checked: Bool {
        get { false }
        set {}
    }

    /// A checkbox's `indeterminate` (a JS property, forms.js; a click clears it): `:indeterminate` (Forms/NNFormStates).
    var indeterminate = false {
        didSet { if indeterminate != oldValue, let element, let document { NNForms.statesMayChange(element, in: document) } }
    }
    /// The user edited the value (an input or change event), and its validity shows (`:user-valid` / `:user-invalid`:
    /// edited and left, or a submit attempt); a form reset clears both.
    var userEdited = false
    var userInteracted = false

    /// Text selection (UTF-16 offsets) of text fields.
    var selection: Range<Int>? { nil }

    /// The user's state of the field, given to its successor when the server's content renders anew (NNForms.userState).
    var userValue: Any { value }
    func restore(userValue: Any) { if let v = userValue as? String { value = v } }

    /// Back to the default value (form reset).
    func reset() {}

    /// Takes keyboard focus; false when the control cannot be focused.
    @discardableResult
    func focus() -> Bool { false }

    func select() {}

    /// HTML setSelectionRange (forms.js "setSelection"): text fields only; offsets in UTF-16 units, clamped to the text.
    func setSelection(_ start: Int, _ end: Int) {}

    /// Opens the control's picker (date and file inputs: a tap's default action, `showPicker()`); false when it has none.
    @discardableResult
    func showPicker() -> Bool { false }

    func blur() { endEditing(true) }

    /// A text field: UIKit's first responder carries its focus (NNFocus leaves its states to its own focus path).
    var isField: Bool { false }

    /// Controlled by React: the element was rendered by JS with a `value` (or `checked`) prop.
    var isControlled: Bool { (element?.id ?? 0) > 0 && element?.props[controlledProp] != nil }
    var controlledProp: String { "value" }

    // MARK: - Configuration

    /// The element's props changed (NNDocument.setProps): its value, checkedness and selection follow them now, with or
    /// without a box (a controlled field in a `hidden` step: input.value, the entry list, `:checked`), as the DOM's do.
    func syncProps() {
        guard let el = element, configured != el.props else { return }
        let old = configured
        configured = el.props
        propsChanged(el.props, old: old)
    }

    /// `disabled` of an ancestor fieldset changed: the views follow (`NNForms.isDisabled`).
    func disabledChanged() {
        syncProps()
        if viewsConfigured, let el = element { propsChanged(el.props, old: el.props) }
    }

    /// The element's props or style may have changed (called on every flush of its box).
    func update(style s: NNComputedStyle) {
        guard let el = element else { return }
        if style != s {
            style = s
            let px = { (p: NNProp) in CGFloat(s[p].number ?? 0) }
            insets = UIEdgeInsets(top: px(.paddingTop) + px(.borderTopWidth), left: px(.paddingLeft) + px(.borderLeftWidth),
                                  bottom: px(.paddingBottom) + px(.borderBottomWidth), right: px(.paddingRight) + px(.borderRightWidth))
            styleChanged(s)
        }
        if !viewsConfigured || configured != el.props {
            viewsConfigured = true
            let old = configured
            configured = el.props
            propsChanged(el.props, old: old)
        }
    }

    /// Records updated props without re-running propsChanged when live control state already matches.
    func noteSyncedProps() { if let el = element { configured = el.props } }

    func styleChanged(_ s: NNComputedStyle) {}
    /// Props applied: the state follows what changed from `old` (on the first configuration `old` is the props
    /// themselves: the init read them), the views follow the props.
    func propsChanged(_ props: NNObject, old: NNObject) {}

    /// Its intrinsic size changed (grown with its text, new options…): lay out again.
    func invalidateSize() {
        guard let el = element, let document else { return }
        if let box = el.box, YGNodeHasMeasureFunc(box.yoga) { YGNodeMarkDirty(box.yoga) }
        document.setNeedsFlush()
    }

    // MARK: - Style helpers

    var font: UIFont {
        guard let style, let document else { return .systemFont(ofSize: 13.3333) }
        return document.fonts.font(for: style)
    }

    func color(_ s: NNComputedStyle?, _ p: NNProp = .color) -> UIColor? {
        guard let s, let c = s[p].color else { return nil }
        return s.colorMatrix.apply(c).uiColor
    }

    /// CSS line height in points (`normal`: the font's CSS content area + line gap, each rounded at the device scale as
    /// Chrome does: Times 16 px is 18.33).
    var lineHeight: CGFloat { style?.lineHeightPx.map { CGFloat($0) } ?? Self.normalLineHeight(font) }

    static func normalLineHeight(_ f: UIFont) -> CGFloat {
        let s = CGFloat(NNYoga.scale)
        return (f.cssAscent(scale: s) + (-f.descender * s).rounded() + (f.leading * s).rounded()) / s
    }

    /// Families whose OS/2 average width Blink does not trust (layout_text_control.cc kFontFamiliesWithInvalidCharWidth),
    /// as named first in font-family: their average is the '0' advance.
    private static let untrustedAverage: Set<String> = [
        "American Typewriter", "Arial Hebrew", "Chalkboard", "Cochin", "Corsiva Hebrew", "Courier", "Euphemia UCAS", "Geneva",
        "Gill Sans", "Hei", "Helvetica", "Hoefler Text", "InaiMathi", "Kai", "Lucida Grande", "Marker Felt", "Monaco", "Mshtakan",
        "New Peninim MT", "Osaka", "Raanana", "STHeiti", "Symbol", "Times", "Apple Braille", "Apple LiGothic", "Apple LiSung",
        "Apple Symbols", "AppleGothic", "AppleMyungjo", "#GungSeo", "#HeadLineA", "#PCMyungjo", "#PilGi"]

    /// Blink's character widths for `size` / `cols` (layout_box.cc TextFieldIntrinsicInlineSize, TextAreaIntrinsicInlineSize)
    /// in device pixels, as Chrome lays out at the device scale: `avg` the average character width (GetAvgCharWidth: on
    /// Apple platforms SimpleFontData's average is the 'x' advance, rounded up from .5; the '0' advance for the families
    /// above or when 'x' is wider than 1.7 '0's), `max` a text field's extra (SimpleFontData max_char_width_ on Apple
    /// platforms: the ascent; 0 for the families above). The Kotlin twin reads the OS/2 and head tables as Chrome on
    /// Android does (NNControl.charWidths).
    var charWidths: (avg: CGFloat, max: CGFloat) {
        let f = font, s = CGFloat(NNYoga.scale)
        func advance(_ c: UniChar) -> CGFloat? {
            var ch = c, glyph: CGGlyph = 0
            guard CTFontGetGlyphsForCharacters(f, &ch, &glyph, 1), glyph != 0 else { return nil }
            return CTFontGetAdvancesForGlyphs(f, .horizontal, &glyph, nil, 1) * s
        }
        let zero = advance(0x30) ?? f.pointSize * s / 2
        let first = NNFonts.families(style?[.fontFamily].keyword ?? "system")[0]
        guard let x = advance(0x78), x <= zero * 1.7, !Self.untrustedAverage.contains(first) else { return (zero, 0) }
        return (max(x, x.rounded()), f.cssAscent(scale: s))
    }

    /// The `::placeholder` style: the element's entries with the `placeholder` state, inheriting from the element.
    var placeholderStyle: NNComputedStyle? {
        guard let el = element, let document, let style, let rules = el.rules else { return nil }
        let entries = rules.entries.filter { $0.condition.atoms.contains(.state(.placeholder)) }
        return NNStyleResolver.compute(NNRuleSet(entries: entries, dependency: [], unknownClasses: []), table: document.styles,
                                       env: document.env, state: el.styleState.union(.placeholder), node: el, parent: style)
    }

    var textAlignment: NSTextAlignment {
        switch style?[.textAlign].keyword {
        case "center": return .center
        case "right", "end": return .right
        default: return .left
        }
    }

    /// Font, color, letter spacing and alignment of the element's text.
    var textAttributes: [NSAttributedString.Key: Any] {
        let p = NSMutableParagraphStyle()
        p.alignment = textAlignment
        var a: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color(style) ?? .label, .paragraphStyle: p]
        if let spacing = style?.letterSpacing, spacing != 0 { a[.kern] = spacing }
        return a
    }

    func prop(_ name: String) -> NNValue? { element?.props[name] }
    func flag(_ name: String) -> Bool { prop(name)?.bool == true }
    /// Disabled itself or by an ancestor `<fieldset disabled>` (HTML "actually disabled").
    var disabled: Bool { element.map(NNForms.isDisabled) ?? true }
    func string(_ name: String) -> String? { Self.string(prop(name)) }
}

/// `<input type=submit|reset|button>`: the value as a centered label; taps reach the document (default action).
final class NNInputButton: NNFormControl {
    private let label = UILabel()

    override init(element: NNElement, document: NNDocument) {
        super.init(element: element, document: document)
        isUserInteractionEnabled = false
        label.textAlignment = .center
        addSubview(label)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var value: String {
        get { string("value") ?? "" }
        set {}
    }

    private var title: String {
        if let v = string("value") { return v }
        switch element.map(NNFormControl.inputType) {
        case "submit": return "Submit"
        case "reset": return "Reset"
        default: return ""
        }
    }

    override func styleChanged(_ s: NNComputedStyle) {
        label.font = font
        label.textColor = color(s)
        label.textAlignment = textAlignment == .left ? .center : textAlignment
    }

    override func propsChanged(_ props: NNObject, old: NNObject) {
        label.text = title
        invalidateSize()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        label.frame = bounds.inset(by: insets)
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        CGSize(width: (title as NSString).size(withAttributes: [.font: font]).width, height: lineHeight) // Chrome: the text's own width
    }
}

// `<input>` text types (UITextField) and `<textarea>` (UITextView). Typing dispatches keyDown (cancelable), then
// input and change, as React's onChange fires per keystroke; a field React controls (`value` prop) is put back to
// its prop after the handlers ran when they did not accept the edit (react-dom's restoreControlledState), keeping
// the cursor. Return moves to the next field or submits the form (NNForms.enter). A field whose `list` names a
// `<datalist>` offers its options over the keyboard as Safari does (html-elements-2: `NNSuggestionBar`).

import UIKit

final class NNTextControl: NNFormControl, UITextFieldDelegate, UITextViewDelegate {
    private let field: NNTextField?
    private let area: UITextView?
    private let placeholderLabel = UILabel()
    /// Edited by the user since the last reset (a changed `defaultValue` no longer applies, as in the DOM).
    private var dirty = false
    private var autoFocused = false
    private var appliedAttributes: NSDictionary?

    init(element: NNElement, document: NNDocument, multiline: Bool) {
        if multiline {
            let area = UITextView()
            area.backgroundColor = .clear
            area.textContainer.lineFragmentPadding = 0
            area.textContainerInset = .zero
            self.area = area
            field = nil
        } else {
            let field = NNTextField()
            field.borderStyle = .none
            // A resting field with a clipping paragraph can paint past its own bounds.
            field.clipsToBounds = true
            field.backgroundColor = .clear
            self.field = field
            area = nil
        }
        super.init(element: element, document: document)
        if let field {
            field.delegate = self
            field.addTarget(self, action: #selector(edited), for: .editingChanged)
            addSubview(field)
        }
        if let area {
            area.delegate = self
            addSubview(area)
            placeholderLabel.numberOfLines = 0
            placeholderLabel.isUserInteractionEnabled = false
            area.addSubview(placeholderLabel)
        }
        text = sanitized(string("value") ?? string("defaultValue") ?? "")
        addGestureRecognizer(NNTouchForwarder()) // its taps reach the document's listeners (DOM/NNDocumentView)
    }

    /// HTML's value sanitization of the single-line text types (HTML §4.10.5.1, as Chrome 156): text, search, tel and
    /// password strip line breaks (LF, CR); url also strips leading and trailing ASCII whitespace; email too, each
    /// comma-separated address of a `multiple` one; number keeps a valid floating-point number only (else ""). A textarea
    /// and the other types keep the value as given.
    static func sanitize(_ v: String, type: String, multiple: Bool) -> String {
        if type == "number" { return v.isEmpty || NNNumberValue.parse(v) != nil ? v : "" } // not a valid float: ""
        guard ["text", "search", "tel", "password", "url", "email"].contains(type) else { return v }
        var s = String(String.UnicodeScalarView(v.unicodeScalars.filter { $0 != "\n" && $0 != "\r" }))
        guard type == "url" || type == "email" else { return s }
        let ascii = CharacterSet(charactersIn: " \t\n\u{0C}\r")
        if type == "email" && multiple { s = s.split(separator: ",", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: ascii) }.joined(separator: ",") }
        return s.trimmingCharacters(in: ascii)
    }

    private func sanitized(_ v: String) -> String {
        field == nil ? v : Self.sanitize(v, type: (string("type") ?? "text").lowercased(), multiple: flag("multiple"))
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    private var input: UIView & UITextInput { field ?? area! }

    /// UIKit's field is the element (text field traits, editing, the value), named by the field's label; a field
    /// without a label keeps its placeholder, which UIKit reads.
    override func accessibilityTarget(_ node: NNAXNode) -> NSObject {
        let placeholder = NNAccessibility.nonEmpty(string("placeholder"))
        // (UIKit's text field reads its own placeholder; a text view has none: a textarea named only by it keeps the name)
        input.accessibilityLabel = node.name == placeholder && field != nil ? nil : NNAccessibility.nonEmpty(node.name)
        input.accessibilityHint = node.hint
        input.accessibilityIdentifier = node.identifier
        if #available(iOS 18.0, *) { input.accessibilityExpandedStatus = NNAXElement.expandedStatus(node) } // a combobox
        return input
    }

    /// Sanitizes a React `value` prop for this text control without mutating state (NNDocument.applyControlledTextValueEcho).
    func sanitizedText(_ v: NNValue) -> String? {
        let raw: String
        switch v {
        case .string(let s): raw = s
        case .number(let n): raw = n.truncatingRemainder(dividingBy: 1) == 0 && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        default: return nil
        }
        return sanitized(raw)
    }

    private var lastGrownWidth: CGFloat = 0
    private var lastGrownHeight: CGFloat = 0

    private func regrowIfNeeded() {
        guard growsWithContent else { return }
        if lastGrownWidth > 0, lastGrownHeight > 0 {
            let h = measuredGrowingHeight(available: lastGrownWidth)
            if abs(h - lastGrownHeight) < 0.01 { return }
        }
        invalidateSize()
    }

    private func measuredGrowingHeight(available: CGFloat) -> CGFloat {
        let shown = text.isEmpty ? (string("placeholder") ?? " ") : text + (text.hasSuffix("\n") ? " " : "")
        let rect = (shown as NSString).boundingRect(with: CGSize(width: available, height: .greatestFiniteMagnitude),
                                                    options: [.usesLineFragmentOrigin], attributes: areaAttributes, context: nil)
        return max(lineHeight, ceil(rect.height))
    }

    private var text: String {
        get { field?.text ?? area?.text ?? "" }
        set {
            if let field { field.text = newValue } else if let area { area.attributedText = NSAttributedString(string: newValue, attributes: areaAttributes) }
            placeholderLabel.isHidden = !newValue.isEmpty
            if let element, let document { NNForms.statesMayChange(element, in: document, now: true) } // a value set by script or reset
        }
    }

    // MARK: - NNFormControl

    override var value: String {
        get { text }
        set { setText(newValue) }
    }

    /// The selection while it edits, else the last one (HTML keeps a text field's selection when it loses focus; a
    /// value set by script puts it at the end, setSelectionRange() sets it unfocused too): Chrome's selectionStart.
    override var selection: Range<Int>? {
        guard let range = input.selectedTextRange, input.isFirstResponder else {
            let n = (text as NSString).length
            return min(kept.lowerBound, n)..<min(kept.upperBound, n)
        }
        let start = input.offset(from: input.beginningOfDocument, to: range.start)
        return start..<(start + input.offset(from: range.start, to: range.end))
    }
    private var kept = 0..<0

    override func reset() {
        dirty = false
        let serverRendered = (element?.id ?? 0) < 0 // its `value` is the default, as in HTML
        if !isControlled { setText(string("defaultValue") ?? (serverRendered ? string("value") : nil) ?? "") }
    }

    override var isField: Bool { true }

    @discardableResult
    override func focus() -> Bool {
        guard !disabled else { return false }
        return input.isFirstResponder || input.becomeFirstResponder()
    }

    // UIKit can restore the insertion point after focus, while the keyboard is coming up.
    // Keep UI SDK's initial selection until it finishes, unless the user or app intervenes.
    private var selectingOnOpen = false

    func selectOnDialogOpen() {
        setSelection(0, text.utf16.count)
        selectingOnOpen = true
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardShown), name: UIResponder.keyboardDidShowNotification, object: nil)
    }

    func cancelDialogSelection() {
        guard selectingOnOpen else { return }
        selectingOnOpen = false
        NotificationCenter.default.removeObserver(self, name: UIResponder.keyboardDidShowNotification, object: nil)
    }

    @objc private func keyboardShown() {
        cancelDialogSelection()
        let end = text.utf16.count
        if input.isFirstResponder, input.markedTextRange == nil, selection == end..<end { setSelection(0, end) }
    }

    override func select() {
        cancelDialogSelection()
        focus()
        input.selectedTextRange = input.textRange(from: input.beginningOfDocument, to: input.endOfDocument)
    }

    override func setSelection(_ start: Int, _ end: Int) {
        cancelDialogSelection()
        let length = input.offset(from: input.beginningOfDocument, to: input.endOfDocument)
        let lo = min(max(0, start), length), hi = min(max(lo, end), length)
        kept = lo..<hi
        guard let a = input.position(from: input.beginningOfDocument, offset: lo),
              let b = input.position(from: input.beginningOfDocument, offset: hi) else { return }
        input.selectedTextRange = input.textRange(from: a, to: b)
    }

    private var growsWithContent: Bool { area != nil && style?[.fieldSizing].keyword == "content" }

    override func styleChanged(_ s: NNComputedStyle) {
        let caret = color(s, .caretColor)
        // most restyles (focus rings, borders) leave the text alone: re-setting it would reset IME composition and undo
        let attributes = NSDictionary(dictionary: area != nil ? areaAttributes : fieldAttributes)
        let textChanged = attributes != appliedAttributes
        appliedAttributes = attributes
        if let field {
            // The field clips to its own width. Keep vertical padding in the text rect for the baseline.
            field.semanticContentAttribute = s.isRTL ? .forceRightToLeft : .unspecified
            field.insets = UIEdgeInsets(top: insets.top, left: 0, bottom: insets.bottom, right: 0)
            setNeedsLayout()
            if textChanged { field.defaultTextAttributes = fieldAttributes }
            field.tintColor = caret
        }
        if let area {
            area.textContainerInset = insets
            if textChanged {
                let selected = area.selectedRange
                area.typingAttributes = areaAttributes
                area.attributedText = NSAttributedString(string: area.text, attributes: areaAttributes)
                area.selectedRange = selected
            }
            area.tintColor = caret
            if !growsWithContent { area.isScrollEnabled = true } // (a growing one: layoutSubviews)
        }
        updatePlaceholder()
        invalidateSize()
    }

    override func propsChanged(_ props: NNObject, old: NNObject) {
        guard let el = element else { return }
        if let v = string("value"), props["value"] != old["value"] { setText(v) }
        else if !dirty, props["value"] == nil, props["defaultValue"] != old["defaultValue"] { setText(string("defaultValue") ?? "") }
        let disabled = disabled
        if disabled, input.isFirstResponder { input.resignFirstResponder() } // HTML's focus fixup: a disabled field loses focus
        field?.isEnabled = !disabled
        area?.isEditable = !disabled
        area?.isSelectable = !disabled
        var config = NNKeyboardConfig(el, multiline: area != nil)
        // readOnly: focusable and selectable, no keyboard (an empty input view), edits refused (shouldChange)
        if flag("readOnly") { config.hidesKeyboard = true }
        if let field { config.apply(to: field) } else if let area { config.apply(to: area) }
        updatePlaceholder()
        invalidateSize()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil, Self.held === self { // back in a window after a re-render handed its island over (holdFocus)
            let range = selection // (kept at the resign: UIKit's become puts the caret at the end)
            if let el = element, document?.focusedElement === el, !disabled, input.becomeFirstResponder() {
                if let range { setSelection(range.lowerBound, range.upperBound) }
                MainActor.assumeIsolated { NNKeyboard.shared.focused(self) } // (its view moved: kept visible again)
            } else if Self.held === self { Self.held = nil; focusChanged(false) } // focus moved on meanwhile: the blur it did not get
        }
        guard window != nil, !autoFocused, flag("autoFocus") else { return }
        Self.autoFocusCount += 1
        autoFocusOrder = Self.autoFocusCount
        Self.pendingAutoFocus = self
        NNEventLoop.afterEvent { [weak self] in self?.autoFocus() } // (this run-loop turn, before the frame is committed)
    }

    /// React's `autoFocus` and the `autofocus` attribute: the field takes the focus and the keyboard the first time its
    /// view is in a window, as `focus()` from a mount effect does (React Native's autoFocus,
    ///). A screen a document push or a sheet brings in focuses its field before the
    /// transition starts (`focusPending`), so the keyboard rises with it, as a UIKit app's becomeFirstResponder in
    /// viewWillAppear does (Messages' compose, Notes' new note).
    private static weak var pendingAutoFocus: NNTextControl?
    /// Fields mounted together: the last one keeps the focus (React focuses each in commit order), an earlier one's turn
    /// after a later one's focus does nothing.
    private static var autoFocusCount = 0, autoFocusedOrder = 0
    private var autoFocusOrder = 0

    /// The `autoFocus` field waiting in `view` (a screen about to be pushed or presented) takes the focus now.
    static func focusPending(in view: UIView) {
        if let c = pendingAutoFocus, c.isDescendant(of: view) { c.autoFocus() }
    }

    private func autoFocus() {
        if Self.pendingAutoFocus === self { Self.pendingAutoFocus = nil }
        // (out of the window again, a document push's screen in between view controllers: at its next didMoveToWindow)
        guard !autoFocused, window != nil, let el = element, let document else { return }
        guard autoFocusOrder > Self.autoFocusedOrder else { autoFocused = true; return }
        // its focus event a task (NNEventLoop.focusEvent), as UIKit's own focus; not focusable yet (hidden, inert): at
        // its next didMoveToWindow
        guard NNFocus.focus(el, in: document) else { return }
        autoFocused = true
        Self.autoFocusedOrder = autoFocusOrder
    }

    /// The focused field in content a re-render replaces (NNIslandsRuntime willReplace): an island's field is handed
    /// over to the new tree (its element kept: parked, then adopted, or a nested island's moved), and its view is out of
    /// the window in between; UIKit's resign then is no blur (React keeps the DOM node, and Chrome its focus). The field
    /// takes the first responder back once its view is in a window again (didMoveToWindow); a focus elsewhere first (a
    /// server field's successor, `NNForms.carry`), or an island no render adopted (`releaseHeld`), gives it the blur.
    private static weak var held: NNTextControl?

    static func holdFocus(_ el: NNElement, in document: NNDocument) {
        guard let c = NNForms.control(el, in: document) as? NNTextControl, c.input.isFirstResponder else { return }
        held = c
        // a view the re-render left in the window (it is still editing a frame later): no hold, its later blur is one
        NNFirstFrame.after { [weak c] in if let c, held === c, c.input.isFirstResponder { held = nil } }
    }

    /// The held field is under `roots` (parked islands that were unmounted): its blur.
    static func releaseHeld(under roots: [NNElement]) {
        guard let c = held, let el = c.element, roots.contains(where: { r in el.closest { $0 === r } != nil }) else { return }
        held = nil
        c.focusChanged(false)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if let field {
            field.frame = CGRect(x: insets.left, y: 0, width: max(0, bounds.width - insets.left - insets.right), height: bounds.height)
        }
        if let area {
            area.frame = bounds
            let content = bounds.inset(by: insets)
            placeholderLabel.frame = CGRect(x: insets.left, y: insets.top, width: content.width,
                                            height: placeholderLabel.sizeThatFits(CGSize(width: content.width, height: .greatestFiniteMagnitude)).height)
            area.contentSize.width = bounds.width
            // field-sizing: content grows the box with its text (no scrolling: the text view would scroll a line up
            // before the box grows); once a max-height caps it, the text scrolls inside, the caret's line in view
            // (Chrome, Safari)
            if growsWithContent {
                // (the same measure Yoga sized the box with, at its content width)
                let capped = sizeThatFits(CGSize(width: content.width, height: .greatestFiniteMagnitude)).height > content.height + 0.5
                if area.isScrollEnabled != capped {
                    area.isScrollEnabled = capped
                    if capped, area.isFirstResponder { area.scrollRangeToVisible(area.selectedRange) }
                    if !capped { area.contentOffset = .zero } // (shorter again: all of it shows)
                }
            }
        }
    }

    /// A text field's line, Blink's inner editor's (TextControlInnerEditorElement::CustomStyleForLayoutObject): `normal`
    /// when the line-height is not above the font size ("do not allow line-height to be smaller than our default"), or
    /// when the field's height is a percentage or a px length above the line-height (which then only centred the text).
    /// It sizes a field of auto height and a `flex-1` one in a column of auto height (its content is its flex basis):
    /// Chrome 157 at 24 px with `line-height: 32px` measures 32 (`h-[22px]`), 28 with `h-[40px]`, 28 with `leading-[22px]`.
    /// Android's twin: NNControl.measure.
    private var fieldLine: CGFloat {
        guard let s = style, let lh = s.lineHeightPx else { return lineHeight }
        let h = s[.height]
        if CGFloat(s.fontSize) >= CGFloat(lh) || NNDocument.isPercentLength(h) || h.number.map({ $0 > lh }) == true { return Self.normalLineHeight(font) }
        return CGFloat(lh)
    }

    /// Content size (Yoga adds padding and border): `size` characters wide (+ the field's extra), one line high; a
    /// textarea `cols` by `rows` (no scrollbar gutter: mobile scrollbars overlay), or as high as its text with
    /// `field-sizing: content`. Widths in device pixels rounded up, as Chrome's.
    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let number = { (name: String, fallback: Double) -> CGFloat in
            let n = self.prop(name)?.number ?? Double(self.string(name) ?? "") ?? fallback
            return CGFloat(n >= 1 ? n.rounded(.down) : fallback)
        }
        let (avg, extra) = charWidths, s = CGFloat(NNYoga.scale)
        guard area != nil else { return CGSize(width: ceil(number("size", 20) * avg + max(0, extra - avg)) / s, height: fieldLine) }
        let width = ceil(number("cols", 20) * avg) / s
        guard growsWithContent else { return CGSize(width: width, height: number("rows", 2) * lineHeight) }
        let available = size.width < .greatestFiniteMagnitude ? size.width : width
        let h = measuredGrowingHeight(available: available)
        lastGrownWidth = available
        lastGrownHeight = h
        return CGSize(width: width, height: h)
    }

    // MARK: - Editing

    /// Programmatic value: keeps the cursor where the edit happened (offset from the end of the old text).
    private func setText(_ value: String) {
        let new = sanitized(value)
        guard new != text else { return }
        cancelDialogSelection()
        let old = text
        let caret = input.isFirstResponder ? selection?.upperBound : nil
        text = new
        kept = (new as NSString).length..<(new as NSString).length // HTML: a new value puts the selection at its end
        if let caret, let pos = input.position(from: input.beginningOfDocument,
                                               offset: min(max(caret + new.utf16.count - old.utf16.count, 0), new.utf16.count)) {
            input.selectedTextRange = input.textRange(from: pos, to: pos)
        }
        if growsWithContent { regrowIfNeeded() }
    }

    @objc private func edited() {
        cancelDialogSelection()
        guard let el = element, let document else { return }
        updateSuggestions()
        dirty = true
        placeholderLabel.isHidden = !text.isEmpty
        if growsWithContent { regrowIfNeeded() }
        document.dispatch("input", at: el)
        document.dispatch("change", at: el)
        if isControlled, input.markedTextRange == nil, let v = string("value"), v != text { setText(v) }
    }

    /// keyDown (cancelable) for single keys, readOnly and maxLength.
    private func shouldChange(_ range: NSRange, _ replacement: String) -> Bool {
        guard let insert = allowed(range, replacement) else { return false }
        guard insert != replacement else { return true }
        guard let start = input.position(from: input.beginningOfDocument, offset: range.location),
              let end = input.position(from: start, offset: range.length), let r = input.textRange(from: start, to: end) else { return false }
        input.replace(r, withText: insert)
        if area != nil { edited() } // UITextField sends .editingChanged itself
        return false
    }

    /// What an edit of `range` may insert: `replacement`, the part of it maxLength leaves room for, nil when refused.
    private func allowed(_ range: NSRange, _ replacement: String) -> String? {
        guard let el = element, let document, !flag("readOnly"), !disabled else { return nil }
        if (replacement as NSString).length <= 2, replacement.count <= 1 {
            let key = replacement.isEmpty ? "Backspace" : replacement == "\n" ? "Enter" : replacement
            if document.dispatch("keyDown", at: el, payload: ["key": key]).contains(.preventDefault) { return nil }
        }
        return limited(range, replacement)
    }

    private func limited(_ range: NSRange, _ replacement: String) -> String? {
        guard let max = NNFormControl.integer(prop("maxLength")), max >= 0 else { return replacement }
        let room = max - ((text as NSString).length - range.length)
        let r = replacement as NSString
        guard r.length > room else { return replacement }
        guard room > 0 else { return nil }
        let last = r.rangeOfComposedCharacterSequence(at: room - 1) // never split an emoji or a combined character
        let cut = r.substring(to: last.location + last.length > room ? last.location : room)
        return cut.isEmpty ? nil : cut
    }

    #if DEBUG
    var acceptsFieldKey: Bool { !disabled && input.isFirstResponder }

    /// Page keyboard: insertText can bypass the delegate. Dispatch once, then use the
    /// selection and focus left by the handler for the default edit.
    func fieldKeyDown(_ key: String) {
        guard acceptsFieldKey, let el = element, let document else { return }
        if key == "Enter", let field { _ = textFieldShouldReturn(field); return }
        let event = document.dispatch("keyDown", at: el, payload: ["key": key])
        guard !event.contains(.preventDefault), document.focusedElement === el,
              acceptsFieldKey, !flag("readOnly"), let selection else { return }
        let range = NSRange(selection)
        if let insert = limited(range, key == "Enter" ? "\n" : key) { replaceSelection(range, with: insert) }
    }

    /// Automation: types `text` as keystrokes ("\n" is Return).
    func type(_ text: String) {
        guard !disabled else { return } // a disabled field (its own `disabled`, a `<fieldset disabled>`) takes no keystrokes
        focus()
        for ch in text {
            if ch == "\n", let field { _ = textFieldShouldReturn(field) } else { input.insertText(String(ch)) }
        }
    }
    #endif

    /// A single-line field's text and placeholder: clipped at its edge, as Chrome's (an input's one line never wraps).
    /// UIKit draws a resting UITextField's text with the paragraph style's line break mode: word wrapping cut UI SDK's
    /// popover's read-only `acme.app/d/q3-roadmap` to `acme.app/d/q3-` (ui-sdk-shim-visual-parity). Android's single-line
    /// EditText scrolls its one line already.
    private var fieldAttributes: [NSAttributedString.Key: Any] {
        var a = textAttributes
        let p = (a[.paragraphStyle] as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle ?? NSMutableParagraphStyle()
        if style?.isRTL == true {
            p.baseWritingDirection = .rightToLeft
            if style?[.textAlign].keyword == "start" { p.alignment = .right }
            if style?[.textAlign].keyword == "end" { p.alignment = .left }
        }
        p.lineBreakMode = .byClipping
        a[.paragraphStyle] = p
        return a
    }

    private var areaAttributes: [NSAttributedString.Key: Any] {
        var a = textAttributes
        let p = (a[.paragraphStyle] as? NSParagraphStyle)?.mutableCopy() as? NSMutableParagraphStyle ?? NSMutableParagraphStyle()
        p.minimumLineHeight = lineHeight
        p.maximumLineHeight = lineHeight
        a[.paragraphStyle] = p
        a[.baselineOffset] = (lineHeight - font.lineHeight) / 2 // CSS half-leading: the glyphs centered in the line
        return a
    }

    private func updatePlaceholder() {
        let placeholder = string("placeholder") ?? ""
        let s = placeholderStyle
        var attrs = fieldAttributes
        attrs[.foregroundColor] = color(s) ?? UIColor.placeholderText
        if let s, let document { attrs[.font] = document.fonts.font(for: s) }
        if let field { field.attributedPlaceholder = placeholder.isEmpty ? nil : NSAttributedString(string: placeholder, attributes: attrs) }
        if area != nil {
            attrs[.paragraphStyle] = areaAttributes[.paragraphStyle]
            attrs[.baselineOffset] = areaAttributes[.baselineOffset]
            placeholderLabel.attributedText = NSAttributedString(string: placeholder, attributes: attrs)
            placeholderLabel.isHidden = !text.isEmpty
            setNeedsLayout()
        }
    }

    // MARK: - <datalist>

    /// The options of the `<datalist>` the field's `list` names (its `<option>` descendants: the value, else the text;
    /// the label, else the text, under it), those whose value or label contains the typed text (case-insensitive, as
    /// Safari and Chrome filter), up to 20; none without a `list`, for a list that is no datalist, or when disabled.
    func suggestions() -> [NNSuggestionBar.Item] {
        guard field != nil, let id = string("list"), !flag("readOnly"), let document,
              let list = document.element(withId: id), list.tag == "datalist" else { return [] }
        let typed = text.lowercased()
        var out: [NNSuggestionBar.Item] = []
        func walk(_ e: NNElement) {
            for c in e.children where !c.isText && out.count < 20 {
                guard c.tag == "option" else { walk(c); continue }
                if c.props["disabled"]?.bool == true { continue }
                let content = c.textContent.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                let value = Self.string(c.props["value"]) ?? content
                let label = c.props["label"]?.string ?? (content == value ? nil : content.isEmpty ? nil : content)
                if value.isEmpty || value == text { continue }
                if typed.isEmpty || value.lowercased().contains(typed) || label?.lowercased().contains(typed) == true { out.append(.init(value: value, label: label)) }
            }
        }
        walk(list)
        return out
    }

    private var suggestionBar: NNSuggestionBar?

    /// The bar over the keyboard shows the suggestions for the text now (none: no bar).
    private func updateSuggestions() {
        guard let field, field.isFirstResponder || field.inputAccessoryView != nil else { return }
        let items = field.isFirstResponder ? suggestions() : []
        if items.isEmpty {
            guard field.inputAccessoryView != nil else { return }
            field.inputAccessoryView = nil
        } else {
            let bar = suggestionBar ?? NNSuggestionBar { [weak self] in self?.pick($0) }
            suggestionBar = bar
            bar.show(items)
            if field.inputAccessoryView === bar { return }
            field.inputAccessoryView = bar
        }
        field.reloadInputViews()
    }

    /// A suggestion picked: the field takes its value, as typed (input and change; the keyboard stays).
    func pick(_ value: String) {
        guard element != nil, !flag("readOnly") else { return }
        setText(value)
        edited()
    }

    // MARK: - UITextFieldDelegate / UITextViewDelegate

    func textFieldShouldBeginEditing(_ textField: UITextField) -> Bool { beginEditing() }
    func textViewShouldBeginEditing(_ textView: UITextView) -> Bool { beginEditing() }

    private func beginEditing() -> Bool {
        guard let el = element, let document, !disabled else { return false }
        if let field, string("enterKeyHint") == nil { field.returnKeyType = NNForms.returnKey(for: el, in: document) }
        return true
    }

    func textFieldDidBeginEditing(_ textField: UITextField) { focusChanged(true); updateSuggestions() }
    func textViewDidBeginEditing(_ textView: UITextView) { focusChanged(true) }
    func textFieldDidEndEditing(_ textField: UITextField) { cancelDialogSelection(); keepSelection(); focusChanged(false) }
    func textViewDidEndEditing(_ textView: UITextView) { keepSelection(); focusChanged(false) }

    /// The selection when editing ends, what selectionStart / End answer while unfocused.
    private func keepSelection() {
        guard let range = input.selectedTextRange else { return }
        let start = input.offset(from: input.beginningOfDocument, to: range.start)
        kept = start..<(start + input.offset(from: range.start, to: range.end))
    }

    private func focusChanged(_ focused: Bool) {
        guard let el = element, let document else { return }
        if Self.held === self { if focused { Self.held = nil }; return } // re-hosted (holdFocus): no blur, focused already
        if focused, let other = Self.held { Self.held = nil; other.focusChanged(false) } // (the held one loses it now)
        NNForms.focusChanged(el, focused, in: document, control: self)
    }

    func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
        // UIKit clears a password field at its first edit after editing begins or after a switch back to password
        // (iOS's convention: `ab`, blur, focus, `c` -> `c`; the eye's Show, `c`, Hide, `d` -> `d`); a web page keeps the
        // text (Chrome, Mobile Safari: `abc`, `abcd`). Its edits are applied here, which never clears (a Paste comes
        // here before UIKit's clear: NNTextField.paste; maxLength's cut too, not through UIKit's replace).
        guard textField.isSecureTextEntry, !text.isEmpty else { return shouldChange(range, string) }
        guard let insert = allowed(range, string) else { return false }
        replaceSelection(range, with: insert)
        return false
    }

    private func replaceSelection(_ range: NSRange, with insert: String) {
        let at = range.location + (insert as NSString).length
        text = (text as NSString).replacingCharacters(in: range, with: insert)
        setSelection(at, at)
        edited() // input + change, as UIKit's own edit sends them (editingChanged)
    }

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        shouldChange(range, text)
    }

    func textViewDidChange(_ textView: UITextView) { edited() }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        // after UIKit's keyboard callback (an onSubmit may open confirm(): NNEventLoop)
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = element, let document else { return }
            let event = document.dispatch("keyDown", at: el, payload: ["key": "Enter"])
            if event.contains(.preventDefault) { return }
            NNForms.enter(from: el, in: document, handled: event.contains(.handled))
        }
        return false
    }
}

/// A text field whose text sits in the CSS content box (the whole border box stays tappable).
extension NNTextControl {
    /// What a Paste inserts (the DOM checks: a named one, the general one is unreadable outside the system's paste UI).
    static var pasteboard = UIPasteboard.general
}

private final class NNTextField: UITextField {
    var insets: UIEdgeInsets = .zero { didSet { setNeedsLayout() } }
    // Padding still belongs to the field's touch target.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        guard let host = superview else { return super.point(inside: point, with: event) }
        return host.bounds.contains(convert(point, to: host))
    }

    override func textRect(forBounds bounds: CGRect) -> CGRect {
        let rect = bounds.inset(by: insets)
        // UIKit clips an overflowing resting value from the left even in RTL. Anchor the whole
        // line at the right edge. While editing, UIKit scrolls the caret in the content box.
        guard semanticContentAttribute == .forceRightToLeft, !isSecureTextEntry,
              let width = attributedText?.size().width, width > rect.width else { return rect }
        return CGRect(x: rect.maxX - ceil(width), y: rect.minY, width: ceil(width), height: rect.height)
    }

    override func editingRect(forBounds bounds: CGRect) -> CGRect { bounds.inset(by: insets) }
    override func placeholderRect(forBounds bounds: CGRect) -> CGRect { bounds.inset(by: insets) }

    /// A password field that holds text: UIKit's Paste clears it (when a typed key would: after a refocus or the eye's
    /// Hide) inside paste(_:), before it asks the delegate (`ab` + Paste XYZ -> XYZ; Chrome, Mobile Safari: abXYZ). The
    /// pasted text goes to the delegate first, which applies a password field's edits itself.
    override func paste(_ sender: Any?) {
        guard isSecureTextEntry, text?.isEmpty == false, let s = NNTextControl.pasteboard.string, !s.isEmpty, let r = selectedTextRange,
              let d = delegate else { return super.paste(sender) }
        let range = NSRange(location: offset(from: beginningOfDocument, to: r.start), length: offset(from: r.start, to: r.end))
        if d.textField?(self, shouldChangeCharactersIn: range, replacementString: s) ?? true { super.paste(sender) }
    }
}

/// A `<datalist>`'s suggestions over the keyboard (Safari's suggestion row): the values in a row that scrolls, each a
/// button (the label below it in a smaller grey font); a tap picks it.
final class NNSuggestionBar: UIInputView {
    struct Item: Equatable { let value: String; let label: String? }
    private let scroll = UIScrollView()
    private let row = UIStackView()
    private var items: [Item] = []
    private let picked: (String) -> Void

    init(picked: @escaping (String) -> Void) {
        self.picked = picked
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 48), inputViewStyle: .keyboard)
        allowsSelfSizing = true
        scroll.showsHorizontalScrollIndicator = false
        row.axis = .horizontal
        row.spacing = 8
        row.alignment = .center
        scroll.addSubview(row)
        addSubview(scroll)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: 48) }

    func show(_ new: [Item]) {
        guard new != items else { return }
        items = new
        row.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for item in new {
            var c = UIButton.Configuration.gray()
            c.title = item.value
            c.subtitle = item.label
            c.cornerStyle = .capsule
            c.titleLineBreakMode = .byTruncatingTail
            let b = UIButton(configuration: c, primaryAction: UIAction { [weak self] _ in self?.picked(item.value) })
            b.accessibilityLabel = item.label.map { "\(item.value), \($0)" } ?? item.value
            row.addArrangedSubview(b)
        }
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        scroll.frame = bounds
        let size = row.systemLayoutSizeFitting(CGSize(width: UIView.layoutFittingCompressedSize.width, height: bounds.height - 8))
        row.frame = CGRect(x: 8, y: 4, width: size.width, height: bounds.height - 8)
        scroll.contentSize = CGSize(width: size.width + 16, height: bounds.height)
    }
}

/// `<input type=number>`'s numbers as Chrome 157 reads them (number_input_type.cc, step_range.cc): HTML's valid
/// floating-point number (an optional "-", digits with an optional fraction or a fraction alone, an optional exponent; no
/// "+", no trailing ".", finite), the step range (min, max, step, the step base: min, else the value attribute, else 0)
/// and its step mismatch with the nearest valid values. Kotlin: forms/NNTextValue.kt `NNNumberValue` (lockstep).
enum NNNumberValue {
    static func parse(_ s: String) -> Double? {
        guard s.range(of: #"^-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$"#, options: .regularExpression) != nil,
              let n = Double(s), n.isFinite else { return nil }
        return n
    }

    static func number(_ v: NNValue?) -> Double? { NNFormControl.string(v).flatMap(parse) }

    struct Range {
        var min: Double?
        var max: Double?
        var step: Double?
        var base: Double
    }

    /// `step="any"` has no step; a missing, invalid or non-positive step is 1.
    static func range(_ el: NNElement) -> Range {
        let min = number(el.props["min"])
        let raw = NNFormControl.string(el.props["step"])
        let step: Double? = raw?.lowercased() == "any" ? nil : raw.flatMap(parse).flatMap { $0 > 0 ? $0 : nil } ?? 1
        let base = min ?? number(el.props["defaultValue"] ?? el.props["value"]) ?? 0 // React keeps the attribute in step with `value`
        return Range(min: min, max: number(el.props["max"]), step: step, base: base)
    }

    /// nil when `v` is on a step (Chrome's StepRange::StepMismatch, its float tolerance), else the nearest valid values
    /// (InputType::ValidationMessage's candidates: one when the other is past a limit).
    static func stepMismatch(_ v: Double, _ r: Range) -> [Double]? {
        guard let step = r.step else { return nil }
        let d = abs(v - r.base)
        guard d.isFinite, d / 9_007_199_254_740_992 <= step else { return nil }
        let rem = abs(d - step * (d / step).rounded()), err = step / 16_777_216
        guard err < rem, rem < step - err else { return nil }
        let lo = r.min ?? -.greatestFiniteMagnitude, hi = r.max ?? .greatestFiniteMagnitude
        let inRange = Swift.max(lo, Swift.min(v, hi))
        let rounded = tidy(r.base + ((inRange - r.base) / step).rounded() * step)
        var c1 = rounded > hi ? tidy(rounded - step) : rounded < lo ? tidy(rounded + step) : rounded
        if c1 < lo || c1 > hi { c1 = inRange }
        let c2 = tidy(c1 < v ? c1 + step : c1 - step)
        return !c2.isFinite || c2 < lo || c2 > hi ? [c1] : [Swift.min(c1, c2), Swift.max(c1, c2)]
    }

    /// Chrome steps in decimal arithmetic: 15 significant digits stand for it (0.1 × 3 is 0.3).
    static func tidy(_ x: Double) -> Double { Double(String(format: "%.15g", x)) ?? x }

    /// A number in a validation message: the device locale's decimal separator, exponents as they are (LocalizeValue).
    static func display(_ x: Double) -> String {
        let s = FlightJSON.numberString(x)
        return s.contains("e") ? s : s.replacingOccurrences(of: ".", with: Locale.current.decimalSeparator ?? ".")
    }

    /// Chrome's messages for a number field's value: bad input, range, step (with the ValidityState flag).
    static func error(_ value: String, _ el: NNElement) -> NNInvalid? {
        guard let n = parse(value) else { return ("badInput", "Please enter a number.") }
        let r = range(el)
        if let min = r.min, n < min { return ("rangeUnderflow", "Value must be greater than or equal to \(display(min)).") }
        if let max = r.max, n > max { return ("rangeOverflow", "Value must be less than or equal to \(display(max)).") }
        guard let near = stepMismatch(n, r) else { return nil }
        return ("stepMismatch", near.count == 1 ? "Please enter a valid value. The nearest valid value is \(display(near[0]))."
            : "Please enter a valid value. The two nearest valid values are \(display(near[0])) and \(display(near[1])).")
    }
}

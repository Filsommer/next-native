// `<select>`: the selected option's label and a chevron in the element's font and color; a tap opens the native
// menu of its `<option>`s (`<optgroup>`s as titled sections). Choosing an option dispatches input and change.
// `<select multiple>` (html-elements-2): Mobile Safari's control: "N Items" (the option's label when one is picked) and
// a menu that stays open, each tap toggling an option's checkmark, with input and change per toggle as Chrome's list box;
// the form submits every picked option (`entryValues`); `selected` (indices) for selectedOptions / option.selected.

import UIKit

final class NNSelectControl: NNFormControl {
    private struct Option: Equatable {
        let label: String
        let value: String
        let disabled: Bool
        let group: String?
    }

    private let label = UILabel()
    private let chevron = UIImageView(image: UIImage(systemName: "chevron.up.chevron.down"))
    private static let ellipsis = UIImage(systemName: "ellipsis")
    private let button = NNMenuSourceButton(type: .custom) // the menu morphs from / into the box (Presentation/NNMenus)
    private var options: [Option] = []
    private var selected = 0
    /// `multiple`: the picked options (indices into `options`).
    private var picked: Set<Int> = []
    private var multiple: Bool { flag("multiple") }

    override init(element: NNElement, document: NNDocument) {
        super.init(element: element, document: document)
        chevron.contentMode = .scaleAspectFit
        button.showsMenuAsPrimaryAction = true
        [label, chevron, button].forEach(addSubview)
        addGestureRecognizer(NNTouchForwarder()) // its taps reach the document's listeners (DOM/NNDocumentView)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func accessibilityTarget(_ node: NNAXNode) -> NSObject {
        button.accessibilityLabel = NNAccessibility.nonEmpty(node.name)
        button.accessibilityValue = node.value
        button.accessibilityHint = node.hint
        button.accessibilityIdentifier = node.identifier
        return button
    }

    override var submits: Bool { boxless(); return multiple || (options.indices.contains(selected) && !options[selected].disabled) }

    override var value: String {
        get { boxless(); return shownValue }
        set { boxless(); multiple ? pick(values: [newValue]) : select(value: newValue, none: true) } // script's select.value
    }

    private var shownValue: String {
        if multiple { return picked.min().map { options[$0].value } ?? "" }
        return options.indices.contains(selected) ? options[selected].value : ""
    }

    /// `multiple`: one entry per picked option that is not disabled, in order (HTML's entry list).
    override var entryValues: [String]? { boxless(); return multiple ? picked.sorted().filter { !options[$0].disabled }.map { options[$0].value } : nil }

    /// The selected options' indices (forms.js selectedOptions, option.selected, selectedIndex).
    var selectedIndices: [Int] { boxless(); return multiple ? picked.sorted() : options.indices.contains(selected) ? [selected] : [] }

    /// A select without a box (a `hidden` step) reads its options when asked: no flush reads them.
    private func boxless() { if element?.box == nil { syncOptions() } }

    override var userValue: Any { selectedIndices }
    override func restore(userValue: Any) { if let picked = userValue as? [Int] { setSelected(picked.filter(options.indices.contains)) } }

    /// `select.selectedIndex =`, `option.selected =` (forms.js): exactly these options (a single select: the first).
    func setSelected(_ indices: [Int]) {
        let valid = indices.filter(options.indices.contains)
        if multiple { picked = Set(valid); showPicked() } else if let i = valid.first { select(value: options[i].value) }
    }

    override func reset() {
        guard !isControlled else { return }
        if multiple { pick(values: defaultValues) } else { select(value: string("defaultValue") ?? defaultSelection) }
    }

    @discardableResult
    override func focus() -> Bool { false } // the menu opens on tap; there is no keyboard focus

    /// A label's click, `showPicker()`: the menu a tap opens (Mobile Safari opens the picker; Android: openPicker).
    @discardableResult
    override func showPicker() -> Bool {
        guard !disabled, window != nil, #available(iOS 17.4, *) else { return false }
        button.performPrimaryAction()
        return true
    }

    /// `--native-look: platform` (Style/NNNativeLook): iOS's pop-up button (the selection in the tint colour, ⌃⌄ after
    /// it; UIButton.Configuration.plain) instead of Safari's field; the same menu. A multiple select keeps the web look.
    private var platformLook: Bool { NNNativeLook.usesWidget(style) && !multiple }
    private static let popupChevron = UIImage(systemName: "chevron.up.chevron.down",
                                              withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold))

    private func showLabel(_ text: String) {
        label.text = text
        if button.configuration != nil { button.configuration?.title = text }
    }

    private func applyLook() {
        guard platformLook else {
            if button.configuration != nil { button.configuration = nil; label.isHidden = false; invalidateSize() }
            return
        }
        var c = button.configuration ?? UIButton.Configuration.plain()
        c.title = label.text ?? ""
        c.image = Self.popupChevron
        c.imagePlacement = .trailing
        c.imagePadding = 4
        c.titleLineBreakMode = .byTruncatingTail
        c.baseForegroundColor = color(style, .accentColor)
        let fresh = button.configuration == nil
        button.configuration = c
        button.contentHorizontalAlignment = .leading
        label.isHidden = true
        chevron.isHidden = true
        if fresh { invalidateSize() }
    }

    override func styleChanged(_ s: NNComputedStyle) {
        defer { applyLook() }
        label.font = font
        label.textColor = color(s)
        chevron.tintColor = color(s)?.withAlphaComponent(0.6)
        chevron.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: font.pointSize * 0.75, weight: .semibold)
        chevron.isHidden = s[.appearance].keyword == "none" // the CSS draws its own
        setNeedsLayout()
    }

    /// Option children can change at any flush (JS renders them after the select).
    override func update(style s: NNComputedStyle) {
        super.update(style: s)
        syncOptions()
    }

    private func syncOptions() {
        let now = readOptions()
        guard now != options else { return }
        if let element, let document { NNForms.statesMayChange(element, in: document) } // its options' :default
        let current = shownValue, currentPicked = picked.map { options[$0].value }
        let first = options.isEmpty
        options = now
        if multiple { pick(values: propValues ?? (first ? defaultValues : currentPicked)) }
        else { select(value: string("value") ?? (current.isEmpty ? string("defaultValue") ?? defaultSelection : current)) }
        invalidateSize()
    }

    /// React's `value` / `defaultValue` of a multiple select: an array of option values.
    private var propValues: [String]? { prop("value")?.array.map { $0.compactMap(Self.string) } ?? string("value").map { [$0] } }
    private var defaultValues: [String] {
        if let d = prop("defaultValue")?.array { return d.compactMap(Self.string) }
        guard let el = element else { return [] }
        return optionElements(el).enumerated().filter { $0.element.props["selected"]?.bool == true && options.indices.contains($0.offset) }.map { options[$0.offset].value }
    }

    override func propsChanged(_ props: NNObject, old: NNObject) {
        boxless() // (a select with a box reads them at its flush)
        if multiple, props["value"] != old["value"], let v = propValues { pick(values: v) }
        else if let v = string("value"), props["value"] != old["value"] { select(value: v) }
        button.isEnabled = !disabled
        alpha = disabled ? 0.5 : 1
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let content = bounds.inset(by: insets)
        let size = chevron.intrinsicContentSize
        chevron.frame = CGRect(x: content.maxX - size.width, y: content.midY - size.height / 2, width: size.width, height: size.height)
        let end = chevron.isHidden ? content.maxX : chevron.frame.minX - 4
        let start = content.minX + (chevron.isHidden ? 0 : 4) // the theme's start padding
        label.frame = CGRect(x: start, y: content.minY, width: max(0, end - start), height: content.height)
        button.frame = bounds
    }

    /// Blink's menu list (layout_box.cc MenuListIntrinsicInlineSize / BlockSize): the widest option rounded up at the
    /// device scale, and while the appearance is not none the theme's padding (Chrome on macOS: 4 before, 1 + an 11 px
    /// arrow after, 1 above and below) around a content area as high as the font's ascent + descent.
    override func sizeThatFits(_ size: CGSize) -> CGSize {
        if platformLook, var c = button.configuration { // the pop-up button with the widest option's title
            let body = UIFont.preferredFont(forTextStyle: .body)
            c.title = options.max { ($0.label as NSString).size(withAttributes: [.font: body]).width < ($1.label as NSString).size(withAttributes: [.font: body]).width }?.label ?? ""
            let probe = UIButton(configuration: c)
            let fit = probe.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude))
            return CGSize(width: ceil(fit.width), height: ceil(fit.height))
        }
        let f = font, s = CGFloat(NNYoga.scale)
        let widest = options.map { ($0.label as NSString).size(withAttributes: [.font: f]).width }.max() ?? 0
        guard style?[.appearance].keyword != "none" else { return CGSize(width: ceil(widest * s) / s, height: lineHeight) }
        return CGSize(width: ceil(widest * s) / s + 16, height: (f.cssAscent(scale: s) + (-f.descender * s).rounded()) / s + 2)
    }

    // MARK: - Options

    /// The option selected without a value: the first with `selected`, else the first enabled one.
    private var defaultSelection: String {
        guard let el = element else { return "" }
        let flagged = optionElements(el).firstIndex { $0.props["selected"]?.bool == true }
        return flagged.map { options.indices.contains($0) ? options[$0].value : "" } ?? options.first { !$0.disabled }?.value ?? ""
    }

    private func optionElements(_ el: NNElement) -> [NNElement] {
        el.children.flatMap { c -> [NNElement] in c.tag == "option" ? [c] : c.isText ? [] : optionElements(c) }
    }

    private func readOptions() -> [Option] {
        guard let el = element else { return [] }
        return optionElements(el).map { o in
            let text = o.textContent.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            let group = o.parent.flatMap { $0.tag == "optgroup" ? $0.props["label"]?.string ?? "" : nil }
            let groupDisabled = o.parent?.tag == "optgroup" && o.parent?.props["disabled"]?.bool == true
            return Option(label: o.props["label"]?.string ?? text, value: Self.optionValue(o, text: text), disabled: groupDisabled || o.props["disabled"]?.bool == true, group: group)
        }
    }

    private static func optionValue(_ o: NNElement, text: @autoclosure () -> String) -> String {
        switch o.props["value"] {
        case .string(let s)?: s
        case .number(let n)?: FlightJSON.numberString(n)
        default: text()
        }
    }

    /// Its options with their `:default` (Forms/NNFormStates): `selected` on the option, else a value of the select's
    /// `defaultValue` (React's defaultSelected) or, server-rendered, of its `value` (the `selected` attribute Next renders).
    func defaultOptions() -> [(NNElement, Bool)] {
        guard let el = element else { return [] }
        let given = prop("defaultValue") ?? (el.id < 0 ? prop("value") : nil)
        let values = given.map { $0.array?.compactMap(Self.string) ?? Self.string($0).map { [$0] } ?? [] } ?? []
        return optionElements(el).map { o in
            (o, o.props["selected"]?.bool == true || (!values.isEmpty && values.contains(Self.optionValue(o, text: o.textContent.split(whereSeparator: \.isWhitespace).joined(separator: " ")))))
        }
    }

    /// Selects the option with this value. None has it: script's `select.value =` (`none`) selects none (HTML's value
    /// setter: value "", selectedIndex -1); React's `value` prop (updateOptions) and an option list that lost the selected
    /// one select the first enabled option (HTML's selectedness setting). Android: NNControl.select.
    private func select(value: String, none: Bool = false) {
        let old = selected
        selected = options.firstIndex { $0.value == value } ?? (none ? -1 : options.firstIndex { !$0.disabled } ?? -1)
        showLabel(options.indices.contains(selected) ? options[selected].label : "")
        rebuildMenu()
        if selected != old, let element, let document { NNForms.statesMayChange(element, in: document) } // :valid / :invalid
    }

    /// `multiple`: picks the options with these values.
    private func pick(values: [String]) {
        picked = Set(options.indices.filter { values.contains(options[$0].value) })
        showPicked()
    }

    /// Mobile Safari's closed multiple select: the option's label when one is picked, else "N Items".
    private func showPicked() {
        if chevron.image != Self.ellipsis { chevron.image = Self.ellipsis } // Mobile Safari 27's multiple select: ⋯, not ⌃⌄
        showLabel(picked.count == 1 ? options[picked.first!].label : "\(picked.count) Item\(picked.count == 1 ? "" : "s")")
        rebuildMenu()
    }

    private func rebuildMenu() {
        let actions = options.enumerated().map { i, o in
            UIAction(title: o.label, attributes: (o.disabled ? UIMenuElement.Attributes.disabled : []).union(multiple ? .keepsMenuPresented : []),
                     state: (multiple ? picked.contains(i) : i == selected) ? .on : .off) { [weak self] _ in self?.choose(i) }
        }
        var children: [UIMenuElement] = []
        var i = 0
        while i < options.count { // consecutive options of one optgroup form an inline section
            let group = options[i].group
            var j = i
            while j < options.count, options[j].group == group { j += 1 }
            let items = Array(actions[i..<j])
            if let group { children.append(UIMenu(title: group, options: .displayInline, children: items)) } else { children += items }
            i = j
        }
        let menu = UIMenu(children: children)
        button.menu = menu
        button.contextMenuInteraction?.updateVisibleMenu { _ in menu } // a multiple select's open menu shows the new checkmarks
    }

    /// An arrow, Home, End or page key on a focused select (DOM/NNFocus.arrowDefault), as Chrome's closed menu list: the
    /// next / previous enabled option (Home, PageUp: the first; End, PageDown: the last) with input and change. True when
    /// the key is the select's (also at either end: the page does not scroll). Android: NNControl.selectKey.
    func stepKey(_ key: String) -> Bool {
        boxless()
        if multiple { return ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].contains(key) }
        let enabled = options.indices.filter { !options[$0].disabled }
        let target: Int?
        switch key {
        case "ArrowDown", "ArrowRight": target = enabled.first { $0 > selected }
        case "ArrowUp", "ArrowLeft": target = enabled.last { $0 < selected }
        case "Home", "PageUp": target = enabled.first
        case "End", "PageDown": target = enabled.last
        default: return false
        }
        if let target { choose(target) }
        return true
    }

    private func choose(_ index: Int) {
        if multiple, element != nil, document != nil { // a toggle; the menu stays open
            if picked.contains(index) { picked.remove(index) } else { picked.insert(index) }
            showPicked()
            NNEventLoop.afterEvent { [weak self] in
                guard let self, let el = element, let document else { return }
                document.dispatch("input", at: el)
                document.dispatch("change", at: el)
                if isControlled, let v = propValues, Set(v) != Set(picked.map { self.options[$0].value }) { pick(values: v) }
            }
            return
        }
        guard index != selected, element != nil, document != nil else { return }
        selected = index
        showLabel(options[index].label)
        rebuildMenu()
        // input and change after UIKit's menu callback: a handler may open confirm() (DOM/NNEventLoop.swift)
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = element, let document else { return }
            document.dispatch("input", at: el)
            document.dispatch("change", at: el)
            if isControlled, let v = string("value"), v != value { select(value: v) }
        }
    }

    #if DEBUG
    /// Automation: selects the option with this label or value.
    func choose(_ text: String) {
        if let i = options.firstIndex(where: { $0.label == text || $0.value == text }) { choose(i) }
    }
    #endif
}

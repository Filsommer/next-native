// HTML input attributes → iOS keyboard traits, as Safari maps them: `type`, `inputMode` (wins over type),
// `autoCapitalize`, `autoCorrect`, `spellCheck`, `autoComplete` (→ textContentType, so AutoFill and one-time codes
// work) and `enterKeyHint` (the Return key's label).

import UIKit

struct NNKeyboardConfig {
    var keyboard: UIKeyboardType = .default
    var capitalization: UITextAutocapitalizationType = .sentences
    var correction: UITextAutocorrectionType = .default
    var spellChecking: UITextSpellCheckingType = .default
    var contentType: UITextContentType?
    var returnKey: UIReturnKeyType?
    var secure = false
    /// `inputMode="none"` or `readOnly`: no on-screen keyboard.
    var hidesKeyboard = false

    init(_ el: NNElement, multiline: Bool) {
        let p = { (name: String) in el.props[name]?.string?.lowercased() }
        let type = multiline ? "textarea" : NNFormControl.inputType(el)
        switch type {
        case "email": keyboard = .emailAddress; capitalization = .none; correction = .no
        case "url": keyboard = .URL; capitalization = .none; correction = .no
        case "tel": keyboard = .phonePad
        case "number": keyboard = .numbersAndPunctuation
        case "search": returnKey = .search // Safari: the standard keyboard with a Search key (.webSearch's is Go)
        case "password": secure = true; capitalization = .none; correction = .no; contentType = .password
        default: break
        }
        switch p("inputMode") {
        case "none"?: hidesKeyboard = true
        case "numeric"?: keyboard = .numberPad
        case "decimal"?: keyboard = .decimalPad
        case "tel"?: keyboard = .phonePad
        case "email"?: keyboard = .emailAddress
        case "url"?: keyboard = .URL
        case "search"?: keyboard = .default; returnKey = returnKey ?? .search
        case "text"?: keyboard = .default
        default: break
        }
        switch p("autoCapitalize") {
        case "off"?, "none"?: capitalization = .none
        case "on"?, "sentences"?: capitalization = .sentences
        case "words"?: capitalization = .words
        case "characters"?: capitalization = .allCharacters
        default: break
        }
        switch el.props["autoCorrect"] {
        case .string(let s)?: correction = s.lowercased() == "off" ? .no : .yes
        case .bool(let b)?: correction = b ? .yes : .no
        default: break
        }
        if let spell = el.props["spellCheck"] { spellChecking = spell.bool == false || spell.string == "false" ? .no : .yes }
        // the field name is the last token ("shipping postal-code", "username webauthn"; HTML autofill detail tokens)
        if let auto = p("autoComplete")?.lowercased().split(whereSeparator: \.isWhitespace).last(where: { $0 != "webauthn" }) {
            contentType = auto == "off" ? nil : Self.contentTypes[String(auto)] ?? contentType
        }
        returnKey = p("enterKeyHint").flatMap { Self.returnKeys[$0] } ?? returnKey
    }

    func apply(to field: UITextField) {
        field.keyboardType = keyboard
        field.autocapitalizationType = capitalization
        field.autocorrectionType = correction
        field.spellCheckingType = spellChecking
        field.textContentType = contentType
        field.isSecureTextEntry = secure
        if let returnKey { field.returnKeyType = returnKey }
        Self.setHidesKeyboard(hidesKeyboard, field)
    }

    func apply(to area: UITextView) {
        area.keyboardType = keyboard
        area.autocapitalizationType = capitalization
        area.autocorrectionType = correction
        area.spellCheckingType = spellChecking
        area.textContentType = contentType
        if let returnKey { area.returnKeyType = returnKey }
        Self.setHidesKeyboard(hidesKeyboard, area)
    }

    /// An empty input view hides the keyboard; set only on a change, and reloaded when the field has the focus (a
    /// readOnly flip while focused).
    private static func setHidesKeyboard(_ hide: Bool, _ view: UIResponder & UITextInput) {
        let field = view as? UITextField, area = view as? UITextView
        let hidden = (field?.inputView ?? area?.inputView) != nil
        guard hidden != hide else { return }
        field?.inputView = hide ? UIView() : nil
        area?.inputView = hide ? UIView() : nil
        if view.isFirstResponder { view.reloadInputViews() }
    }

    private static let returnKeys: [String: UIReturnKeyType] = [
        "enter": .default, "done": .done, "go": .go, "next": .next, "previous": .default, "search": .search, "send": .send,
    ]

    private static let contentTypes: [String: UITextContentType] = [
        "name": .name, "given-name": .givenName, "additional-name": .middleName, "family-name": .familyName,
        "nickname": .nickname, "honorific-prefix": .namePrefix, "honorific-suffix": .nameSuffix,
        "email": .emailAddress, "username": .username, "current-password": .password, "new-password": .newPassword,
        "one-time-code": .oneTimeCode, "tel": .telephoneNumber, "url": .URL, "organization": .organizationName,
        "organization-title": .jobTitle, "street-address": .fullStreetAddress, "address-line1": .streetAddressLine1,
        "address-line2": .streetAddressLine2, "address-level1": .addressState, "address-level2": .addressCity,
        "postal-code": .postalCode, "country-name": .countryName, "cc-number": .creditCardNumber,
        "cc-exp": .creditCardExpiration, "cc-csc": .creditCardSecurityCode, "cc-name": .creditCardName, "bday": .birthdate,
    ]
}

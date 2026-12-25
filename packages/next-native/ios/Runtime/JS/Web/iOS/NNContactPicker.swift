// navigator.contacts' native half on iOS (src/runtime/web/contacts.js: the API's checks live there): the system's
// CNContactPickerViewController. It runs out of process: the app needs no Contacts permission and no usage text, and
// only the contacts the user taps come back. `__nnWeb.contacts(properties, multiple, callback)` resolves a JSON array
// of {name, email, tel} (each an array; only the requested keys), "[]" when the user cancels, InvalidStateError when
// there is nothing to present on.
//
// ContactsUI is not linked (an app that never picks a contact does not load it, as NNGeolocation does CoreLocation):
// the first call dlopens it; contacts are read by key-value coding. The delegate answers one of didSelectContact /
// didSelectContacts: the picker allows several when the second is there.

import Foundation
import JavaScriptCore
import ObjectiveC
import UIKit

class NNContactPicker: NSObject {
    fileprivate var done: ((String?, String) -> Void)?
    fileprivate var keys: [String] = []
    private static var current: NNContactPicker? // the delegate while the picker shows (the picker holds it weakly)
    private static let loaded: Bool = {
        let ok = dlopen("/System/Library/Frameworks/ContactsUI.framework/ContactsUI", RTLD_NOW) != nil
        if ok, let p = objc_getProtocol("CNContactPickerDelegate") {
            class_addProtocol(NNContactPicker.self, p)
        }
        return ok
    }()

    /// Adds `contacts` to the context's `__nnWeb` (NNWebPlatformIOS.install).
    static func install(host: NNWebHost, context: JSContext) {
        context.objectForKeyedSubscript("__nnWeb")?.setObject({ [weak host] (properties: String, multiple: Bool, callback: Int) in
            DispatchQueue.main.async {
                present(properties.split(separator: ",").map(String.init), multiple) { error, value in
                    host?.call("__nnWebResolve", [callback, error ?? NSNull(), value])
                }
            }
        } as @convention(block) (String, Bool, Int) -> Void, forKeyedSubscript: "contacts" as NSString)
    }

    private static func present(_ keys: [String], _ multiple: Bool, _ done: @escaping (String?, String) -> Void) {
        guard current == nil, loaded, let presenter = NNIslandsRuntime.shared.presentingViewController,
              let type = NSClassFromString("CNContactPickerViewController") as? UIViewController.Type
        else { return done("InvalidStateError", "Unable to open a contact selector") }
        let delegate: NNContactPicker = multiple ? Several() : One()
        delegate.keys = keys
        delegate.done = done
        current = delegate
        let picker = type.init()
        picker.setValue(delegate, forKey: "delegate")
        presenter.present(picker, animated: true)
    }

    fileprivate func finish(_ contacts: [NSObject]) {
        Self.current = nil
        let list = contacts.map { c -> [String: [String]] in
            var info: [String: [String]] = [:]
            for key in keys { info[key] = Self.values(c, key) }
            return info
        }
        done?(nil, NNWebHost.json(list))
        done = nil
    }

    private static func values(_ c: NSObject, _ key: String) -> [String] {
        // (a key the picker did not fetch would raise CNPropertyNotFetchedException)
        let sel = NSSelectorFromString("isKeyAvailable:")
        func available(_ k: String) -> Bool {
            guard c.responds(to: sel) else { return false }
            return unsafeBitCast(c.method(for: sel), to: (@convention(c) (NSObject, Selector, NSString) -> Bool).self)(c, sel, k as NSString)
        }
        var out: [String] = []
        func add(_ s: String?) { if let s, !s.isEmpty, !out.contains(s) { out.append(s) } }
        switch key {
        case "name": // as Contacts shows it (CNContactFormatter's full name), else the company
            let formatter = available("givenName") ? (NSClassFromString("CNContactFormatter") as? NSObject.Type)?.init() : nil
            add(formatter?.perform(NSSelectorFromString("stringFromContact:"), with: c)?.takeUnretainedValue() as? String)
            if out.isEmpty, available("organizationName") { add(c.value(forKey: "organizationName") as? String) }
        case "email":
            if available("emailAddresses") { for v in c.value(forKey: "emailAddresses") as? [NSObject] ?? [] { add(v.value(forKey: "value") as? String) } }
        case "tel":
            if available("phoneNumbers") { for v in c.value(forKey: "phoneNumbers") as? [NSObject] ?? [] { add((v.value(forKey: "value") as? NSObject)?.value(forKey: "stringValue") as? String) } }
        default: break
        }
        return out
    }

    // MARK: CNContactPickerDelegate

    @objc(contactPickerDidCancel:) func pickerDidCancel(_ picker: NSObject) { finish([]) }

    /// `multiple: false`: a tap on a contact picks it.
    private final class One: NNContactPicker {
        @objc(contactPicker:didSelectContact:) func picker(_ picker: NSObject, didSelect contact: NSObject) { finish([contact]) }
    }

    /// `multiple: true`: the picker shows its selection list and a Done button.
    private final class Several: NNContactPicker {
        @objc(contactPicker:didSelectContacts:) func picker(_ picker: NSObject, didSelectContacts contacts: [NSObject]) { finish(contacts) }
    }
}

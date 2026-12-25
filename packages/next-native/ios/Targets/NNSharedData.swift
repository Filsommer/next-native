// Compiled into every iOS extension target of an app (native/ios/targets/<name>/, src/cli/ios/extension-targets.ts):
// the values the app set with `next-native/shared-data` (modules/shared-data/ios/SharedDataModule.swift), read from the
// App Group's UserDefaults. Each value is the JSON text of what JS passed: `value` decodes it (String, NSNumber for numbers
// and booleans, [String: Any], [Any], NSNull), `decode` into a Decodable type. A target that writes (a share extension
// keeping what it got) uses `set`, which JS reads with `get`.

import Foundation

enum NNSharedData {
    /// The App Group (Info.plist NNAppGroup: `group.<app bundle id>` unless target.json names one); nil: none shared.
    static let group: String? = Bundle.main.object(forInfoDictionaryKey: "NNAppGroup") as? String
    static var defaults: UserDefaults? { group.flatMap { UserDefaults(suiteName: $0) } }

    /// The JSON value JS stored under `key`, nil when there is none.
    static func value(_ key: String) -> Any? {
        guard let text = defaults?.string(forKey: key) else { return nil }
        return try? JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed)
    }
    static func string(_ key: String) -> String? { value(key) as? String }
    static func number(_ key: String) -> Double? { (value(key) as? NSNumber)?.doubleValue }
    static func decode<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
        guard let text = defaults?.string(forKey: key) else { return nil }
        return try? JSONDecoder().decode(T.self, from: Data(text.utf8))
    }
    /// Stores a JSON value (String, NSNumber, Bool, [String: Any], [Any], NSNull) for the app; nil removes it.
    static func set(_ key: String, _ value: Any?) {
        guard let value, let data = try? JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed) else {
            defaults?.removeObject(forKey: key)
            return
        }
        defaults?.set(String(decoding: data, as: UTF8.self), forKey: key)
    }

    /// The app's URL for a route (`/share?x=1` → `nn-<app bundle id>://share?x=1`): its deep link (Info.plist NNAppScheme).
    static func appURL(_ route: String) -> URL? {
        guard let scheme = Bundle.main.object(forInfoDictionaryKey: "NNAppScheme") as? String else { return nil }
        return URL(string: "\(scheme)://\(route.hasPrefix("/") ? String(route.dropFirst()) : route)")
    }
}

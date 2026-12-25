// `next-native/shared-data` on iOS (the twin of ../android/SharedDataModule.kt; src/compiler/extension-targets.ts): values
// the app shares with its extension targets (a widget, a share extension) in the App Group's UserDefaults
// (`UserDefaults(suiteName: NNAppGroup)`, the group the build gives the app and its targets: Info.plist NNAppGroup), each
// a JSON text under its key (JS stringifies and parses; a target reads it with ios/Targets/NNSharedData.swift).
// `reloadWidgets` asks WidgetKit for new timelines. The built-in share extension's route (ios/Targets/
// NNShareViewController.swift keeps it under "nn.share.open": an extension cannot open its app) opens when the app
// starts or comes to the front, once, within an hour of the share. Compiled into an app only when it has targets in
// native/ios/targets (src/compiler/native.ts frameworkModules): WidgetKit is not linked into apps without them.

import Foundation
import UIKit
import WidgetKit

final class SharedDataModule: NNModule, NNAppHooks {
    static let moduleName = "SharedData"

    static func didFinishLaunching(options: [UIApplication.LaunchOptionsKey: Any]?) { openShared() }
    static func willEnterForeground() { openShared() }

    /// The share extension's route, once (NNAppLinks: the first screen at a cold start, else a deep link).
    private static func openShared() {
        guard let text = defaults.string(forKey: "nn.share.open") else { return }
        defaults.removeObject(forKey: "nn.share.open")
        guard let o = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any], let route = o["route"] as? String,
              let at = o["at"] as? Double, abs(Date().timeIntervalSince1970 - at) < 3600 else { return }
        NNAppLinks.open(route)
    }

    /// The App Group's defaults; a suite of the app's own when the build gave it no group (no target shares one), as
    /// Android's "nn-shared-data": not `.standard`, where JS would set the runtime's own keys (NNInitialRoute, NNBench…).
    static let defaults: UserDefaults = (Bundle.main.object(forInfoDictionaryKey: "NNAppGroup") as? String)
        .flatMap { UserDefaults(suiteName: $0) } ?? UserDefaults(suiteName: "nn-shared-data") ?? .standard

    init(context: NNModuleContext) {}

    func call(_ method: String, args: [Any], promise: NNPromise) throws {
        let key = args.first as? String
        switch method {
        case "get":
            guard let key else { throw NNModuleError(code: "E_ARGS", message: "SharedData.get: expected a string key") }
            promise.resolve(Self.defaults.string(forKey: key))
        case "set":
            guard let key, args.count > 1, let json = args[1] as? String else { throw NNModuleError(code: "E_ARGS", message: "SharedData.set: expected a key and a JSON text") }
            Self.defaults.set(json, forKey: key)
            promise.resolve(nil)
        case "remove":
            guard let key else { throw NNModuleError(code: "E_ARGS", message: "SharedData.remove: expected a string key") }
            Self.defaults.removeObject(forKey: key)
            promise.resolve(nil)
        case "reloadWidgets": // a widget kind (its Widget's `kind`), else every widget of the app
            if let kind = key { WidgetCenter.shared.reloadTimelines(ofKind: kind) } else { WidgetCenter.shared.reloadAllTimelines() }
            promise.resolve(nil)
        case "group":
            promise.resolve(Bundle.main.object(forInfoDictionaryKey: "NNAppGroup") as? String)
        default:
            throw NNModuleError(code: "E_NO_METHOD", message: "SharedData.\(method) does not exist")
        }
    }
}

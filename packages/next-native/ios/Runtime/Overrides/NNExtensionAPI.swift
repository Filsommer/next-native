// Extension API for native modules and component overrides (SPEC §4.9). The compiler generates
// NNGenerated.swift (`nnGeneratedModules`, `nnGeneratedOverrides`) against these types; hosting them
// (JS bridge, UIHostingController measurement) is phase 2 (ios-js).

import SwiftUI
import UIKit

/// A native module callable from JS as `__nnModules.call(moduleName, method, ...args)`.
public protocol NNModule: AnyObject {
    static var moduleName: String { get }
    init(context: NNModuleContext)
    /// Called on the main thread; the result goes through `promise`. A thrown error rejects it (an NNModuleError with
    /// its code, any other error as `E_MODULE` with its text, as Kotlin's); an implementation that does not throw fits.
    func call(_ method: String, args: [Any], promise: NNPromise) throws
    func callSync(_ method: String, args: [Any]) throws -> Any?
    /// The type itself when it also conforms to NNAppHooks (Modules/NNAppHooks.swift): the default implementations
    /// pick it at compile time, so launch finds the hooks without a dynamic cast. Not for modules to implement.
    static var nnAppHooks: NNAppHooks.Type? { get }
}

public struct NNModuleError: Error, CustomStringConvertible {
    public let code: String
    public let message: String
    public init(code: String, message: String) { self.code = code; self.message = message }
    public var description: String { "\(code): \(message)" }
}

public extension NNModule {
    static var nnAppHooks: NNAppHooks.Type? { nil }
    func callSync(_ method: String, args: [Any]) throws -> Any? {
        throw NNModuleError(code: "E_NO_SYNC", message: "\(Self.moduleName).\(method) has no synchronous variant")
    }
}

public protocol NNModuleContext: AnyObject {
    var presentingViewController: UIViewController? { get }
}

/// next-native.config.json values of the running deployment that a module may read.
public enum NNAppConfig {
    /// `updates.ios.appStoreId`: the app's App Store page (the update screen's; @next-native/core/app-store's storeUrl).
    @MainActor public static var appStoreId: String? { NNAppShell.router?.bundle?.manifest.updates?.ios?.appStoreId }
}

/// Settles a JS promise once; later calls are ignored.
public final class NNPromise {
    private typealias Callbacks = (resolve: (Any?) -> Void, reject: (String, String) -> Void)
    private let lock = NSLock()
    private var callbacks: Callbacks?

    public init(resolve: @escaping (Any?) -> Void, reject: @escaping (String, String) -> Void) {
        callbacks = (resolve, reject)
    }

    public func resolve(_ value: Any?) {
        takeCallbacks()?.resolve(value)
    }

    public func reject(_ code: String, _ message: String) {
        takeCallbacks()?.reject(code, message)
    }

    // Claim both callbacks before invoking either. The callback can call back into this promise.
    private func takeCallbacks() -> Callbacks? {
        lock.lock()
        defer { lock.unlock() }
        let pending = callbacks
        callbacks = nil
        return pending
    }
}

/// Props of an overridden client component (decoded from the Flight payload or the JS island).
public struct NNProps {
    public var raw: NNObject
    public init(_ raw: NNObject) { self.raw = raw.mapValues(\.materialized) } // long plain lists as values
    public subscript(_ key: String) -> NNValue? { raw[key] }
}

/// A SwiftUI view replacing a client component (`Foo.ios.swift` beside `Foo.tsx`).
public protocol NNSwiftUIComponent: View {
    init(props: NNProps)
}

/// A UIKit view replacing a client component.
public protocol NNUIKitComponent: UIView {
    init(props: NNProps)
    func update(props: NNProps)
}

public enum NNOverrideFactory {
    case swiftUI(any NNSwiftUIComponent.Type)
    case uikit(any NNUIKitComponent.Type)
}

// The few extension-API types SecureStoreModule.swift uses (Runtime/Overrides/NNExtensionAPI.swift needs UIKit and
// the runtime's model): enough to compile the module as it ships into a command-line tool.
import Foundation

protocol NNModuleContext: AnyObject {}
protocol NNModule: AnyObject {
    static var moduleName: String { get }
    init(context: NNModuleContext)
    func call(_ method: String, args: [Any], promise: NNPromise) throws
}
struct NNModuleError: Error {
    let code: String
    let message: String
}
final class NNPromise {
    private let onResolve: (Any?) -> Void
    private let onReject: (String, String) -> Void
    init(resolve: @escaping (Any?) -> Void, reject: @escaping (String, String) -> Void) { onResolve = resolve; onReject = reject }
    func resolve(_ value: Any?) { onResolve(value) }
    func reject(_ code: String, _ message: String) { onReject(code, message) }
}

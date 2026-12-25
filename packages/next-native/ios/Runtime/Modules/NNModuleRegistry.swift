// Native modules callable from JS (SPEC §4.4, §4.9): `__nnModules.call(module, method, ...args)` reaches
// `NNModule.call` on the main thread and settles through an NNPromise; `callSync` reaches `NNModule.callSync`.
// Arguments arrive as a JSON array, results leave as JSON (`null` for nil; object keys in UTF-16 code-unit order, as Kotlin's: a
// Swift dictionary has no order). Modules are created on first use.
//
// One rule for failures on both twins (Kotlin: modules/NNModule.kt): a thrown NNModuleError rejects with its code and
// message; any other error thrown from `call` / `callSync` rejects as `E_MODULE` with its text (a LocalizedError's
// description, Foundation's errors' localizedDescription, else the value as printed); a result that is not JSON rejects
// as `E_RESULT`.

import Foundation

final class NNModuleRegistry {
    private let types: [String: NNModule.Type]
    private var instances: [String: NNModule] = [:]
    private unowned let context: NNModuleContext

    init(_ types: [NNModule.Type], context: NNModuleContext) {
        self.types = Dictionary(types.map { ($0.moduleName, $0) }, uniquingKeysWith: { first, _ in first })
        self.context = context
    }

    /// Main thread. `done(ok, json)` runs once, on the main thread; a failure's json is `{"code", "message"}`.
    func call(_ module: String, _ method: String, argsJSON: String, done: @escaping (Bool, String) -> Void) {
        let settle = { (ok: Bool, json: String) in
            if Thread.isMainThread { done(ok, json) } else { DispatchQueue.main.async { done(ok, json) } }
        }
        guard let instance = instance(module) else {
            return settle(false, Self.error(NNModuleError(code: "E_NO_MODULE", message: "no native module \(module)")))
        }
        let promise = NNPromise(
            resolve: { value in
                guard let json = Self.json(value) else {
                    return settle(false, Self.error(NNModuleError(code: "E_RESULT", message: "\(module).\(method) resolved a value that is not JSON")))
                }
                settle(true, json)
            },
            reject: { code, message in settle(false, Self.error(NNModuleError(code: code, message: message))) })
        do {
            try instance.call(method, args: Self.args(argsJSON), promise: promise)
        } catch let error as NNModuleError {
            promise.reject(error.code, error.message)
        } catch {
            promise.reject("E_MODULE", Self.message(error))
        }
    }

    /// The result as JSON; throws NNModuleError.
    func callSync(_ module: String, _ method: String, argsJSON: String) throws -> String {
        guard let instance = instance(module) else { throw NNModuleError(code: "E_NO_MODULE", message: "no native module \(module)") }
        do {
            guard let json = Self.json(try instance.callSync(method, args: Self.args(argsJSON))) else {
                throw NNModuleError(code: "E_RESULT", message: "\(module).\(method) returned a value that is not JSON")
            }
            return json
        } catch let error as NNModuleError {
            throw error
        } catch {
            throw NNModuleError(code: "E_MODULE", message: Self.message(error))
        }
    }

    /// An error's text for E_MODULE (Kotlin: the exception's message).
    static func message(_ error: Error) -> String {
        if let text = (error as? LocalizedError)?.errorDescription { return text }
        if error is CustomNSError || type(of: error as Any) is NSError.Type { return (error as NSError).localizedDescription }
        return String(describing: error)
    }

    private func instance(_ name: String) -> NNModule? {
        if let module = instances[name] { return module }
        guard let type = types[name] else { return nil }
        let module = type.init(context: context)
        instances[name] = module
        return module
    }

    private static func args(_ json: String) -> [Any] {
        (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [Any] ?? []
    }

    static func json(_ value: Any?) -> String? {
        guard let value else { return "null" }
        guard JSONSerialization.isValidJSONObject([value]) else { return nil }
        var out = ""
        return write(value, &out) ? out : nil
    }

    /// Object keys in UTF-16 code-unit order, as Kotlin's String.compareTo (JSONSerialization's .sortedKeys ignores
    /// case and compares digit runs as numbers: "a2" before "a10", "b" before "B"); everything else as JSONSerialization.
    private static func write(_ value: Any, _ out: inout String) -> Bool {
        if let object = value as? [String: Any] {
            out += "{"
            for (i, key) in object.keys.sorted(by: { $0.utf16.lexicographicallyPrecedes($1.utf16) }).enumerated() {
                if i > 0 { out += "," }
                guard write(key, &out) else { return false }
                out += ":"
                guard write(object[key]!, &out) else { return false }
            }
            out += "}"
            return true
        }
        if let array = value as? [Any] {
            out += "["
            for (i, item) in array.enumerated() {
                if i > 0 { out += "," }
                guard write(item, &out) else { return false }
            }
            out += "]"
            return true
        }
        if scalar(value, &out) { return true }
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed) else { return false }
        out += String(decoding: data, as: UTF8.self)
        return true
    }

    /// Swift's own numbers, booleans and plain strings, without JSONSerialization (an NSData per number: geometry reads
    /// spent most of their time there). Boxed NSNumbers and strings to escape: false.
    private static func scalar(_ value: Any, _ out: inout String) -> Bool {
        let type = type(of: value)
        if type == CGFloat.self { number(Double(value as! CGFloat), &out) }
        else if type == Double.self { number(value as! Double, &out) }
        else if type == Int.self { out += String(value as! Int) }
        else if type == Bool.self { out += value as! Bool ? "true" : "false" }
        else if type == NSNull.self { out += "null" }
        else if type == String.self {
            let s = value as! String
            guard s.utf8.allSatisfy({ $0 >= 0x20 && $0 < 0x7f && $0 != 0x22 && $0 != 0x5c && $0 != 0x2f }) else { return false }
            out += "\""; out += s; out += "\""
        } else { return false }
        return true
    }

    /// A finite number, the shortest text that reads back as the same double.
    static func number(_ d: Double, _ out: inout String) {
        if d == d.rounded(), abs(d) < 1e15 { out += String(Int(d)) } else { out += d.description }
    }

    private static func error(_ e: NNModuleError) -> String {
        json(["code": e.code, "message": e.message]) ?? "{}"
    }
}

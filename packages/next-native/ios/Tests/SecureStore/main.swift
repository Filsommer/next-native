// One app's secure store from the command line: the module as it ships (SecureStoreModule.swift), called as JS calls
// it. Built per bundle id by run.sh; `ss getItem|setItem|removeItem <key> [value]`, `ss items` lists the generic
// passwords this identifier's access groups reach (service, account, group), `ss wipe` deletes them all.
import Foundation
import Security

final class Context: NNModuleContext {}
let args = Array(CommandLine.arguments.dropFirst())
switch args.first ?? "" {
case "items", "wipe":
    var q: [CFString: Any] = [kSecClass: kSecClassGenericPassword]
    if args[0] == "wipe" {
        let s = SecItemDelete(q as CFDictionary)
        print("wipe:", s == errSecSuccess || s == errSecItemNotFound ? "ok" : "\(s)")
    } else {
        q[kSecReturnAttributes] = true; q[kSecMatchLimit] = kSecMatchLimitAll
        var out: CFTypeRef?
        _ = SecItemCopyMatching(q as CFDictionary, &out)
        let rows = ((out as? [[String: Any]]) ?? []).map {
            "item service=\($0[kSecAttrService as String] ?? "") account=\($0[kSecAttrAccount as String] ?? "") group=\($0[kSecAttrAccessGroup as String] ?? "")"
        }
        print(rows.isEmpty ? "items: none" : rows.sorted().joined(separator: "\n"))
    }
default:
    let done = DispatchSemaphore(value: 0)
    let promise = NNPromise(resolve: { v in print("\(args[0]) \(args[1]): \(v.map { "\($0)" } ?? "null")"); done.signal() },
                            reject: { c, m in print("\(args[0]) \(args[1]): \(c) \(m)"); done.signal() })
    SecureStoreModule(context: Context()).call(args[0], args: Array(args.dropFirst()), promise: promise)
    done.wait()
}

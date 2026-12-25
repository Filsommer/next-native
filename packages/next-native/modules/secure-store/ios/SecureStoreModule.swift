// `next-native/secure-store` on iOS (SPEC §14.1; the twin of ../android/SecureStoreModule.kt): Keychain generic
// passwords, service "next-native.secure-store.<bundle id>", account = the key, accessibility
// kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly: readable while the phone is locked once it was unlocked after boot
// (background work keeps working), never in a backup nor on another device. Before the first unlock after a reboot a
// call rejects E_UNAVAILABLE.
//
// iOS keeps an app's Keychain items after it is deleted; Android deletes them. So that the store lives and dies with the
// install on both, the first call after an install removes the items an earlier install left (the marker file
// Application Support/next-native/secure-store.installed is deleted with the app). Calls run in order on one queue
// (SecItem talks to securityd), settled on main.
//
// The bundle id in the service keeps apps apart when they share a Keychain access group (a keychain-access-groups
// entitlement, Xcode's Keychain Sharing): new items then go to the first group listed and every query matches all of
// the app's groups, so a service common to all next-native apps let one read another's values and its first call
// after an install delete them.

import Foundation
import Security

final class SecureStoreModule: NNModule {
    static let moduleName = "SecureStore"
    private static let service = "next-native.secure-store." + (Bundle.main.bundleIdentifier ?? "")
    private static let queue = DispatchQueue(label: "next-native.secure-store", qos: .userInitiated)
    nonisolated(unsafe) private static var checkedInstall = false

    init(context: NNModuleContext) {}

    func call(_ method: String, args: [Any], promise: NNPromise) {
        let key = args.first as? String, value = args.count > 1 ? args[1] as? String : nil
        guard let key, method != "setItem" || value != nil else {
            return promise.reject("E_ARGS", "SecureStore.\(method): expected string arguments")
        }
        Self.queue.async {
            do {
                try Self.clearAfterReinstall()
                switch method {
                case "getItem": promise.resolve(try Self.get(key))
                case "setItem": try Self.set(key, value!); promise.resolve(nil)
                case "removeItem": try Self.remove(key); promise.resolve(nil)
                default: promise.reject("E_NO_METHOD", "SecureStore.\(method) does not exist")
                }
            } catch let e as NNModuleError {
                promise.reject(e.code, e.message)
            } catch {
                promise.reject("E_MODULE", "\(error)")
            }
        }
    }

    private static func query(_ key: String?) -> [CFString: Any] {
        var q: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service]
        if let key { q[kSecAttrAccount] = key }
        return q
    }

    private static func get(_ key: String) throws -> String? {
        var q = query(key)
        q[kSecReturnData] = true
        q[kSecMatchLimit] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return nil }
        try check(status)
        return (out as? Data).flatMap { String(data: $0, encoding: .utf8) }
    }

    private static func set(_ key: String, _ value: String) throws {
        let data = Data(value.utf8)
        let attributes: [CFString: Any] = [kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(query(key) as CFDictionary, attributes as CFDictionary)
        if status != errSecItemNotFound { return try check(status) }
        try check(SecItemAdd(query(key).merging(attributes) { $1 } as CFDictionary, nil))
    }

    private static func remove(_ key: String?) throws {
        let status = SecItemDelete(query(key) as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
    }

    private static func clearAfterReinstall() throws {
        guard !checkedInstall else { return }
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("next-native")
        let marker = dir.appendingPathComponent("secure-store.installed")
        if !FileManager.default.fileExists(atPath: marker.path) {
            try remove(nil) // every item of the service; locked before the first unlock: throws, the marker waits
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            // without the marker the next launch would wipe what this one stores (a full disk): nothing is stored until it is written
            guard FileManager.default.createFile(atPath: marker.path, contents: Data()) else {
                throw NNModuleError(code: "E_UNAVAILABLE", message: "the secure store's install marker cannot be written (is the disk full?)")
            }
        }
        checkedInstall = true
    }

    private static func check(_ status: OSStatus) throws {
        switch status {
        case errSecSuccess: return
        case errSecInteractionNotAllowed: throw NNModuleError(code: "E_UNAVAILABLE", message: "the Keychain is locked until the device is first unlocked after a restart")
        default: throw NNModuleError(code: "E_KEYCHAIN", message: (SecCopyErrorMessageString(status, nil) as String?) ?? "Keychain error \(status)")
        }
    }
}

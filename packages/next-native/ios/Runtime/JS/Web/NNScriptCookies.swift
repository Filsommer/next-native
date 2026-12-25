// document.cookie = … (NNWebHost's setCookie): a script's cookie stored as RFC 6265 §5.3 and 6265bis store one from a
// "non-HTTP" API. HTTPCookieStorage.setCookie keeps whatever cookie it is given (a native island's
// `document.cookie = "x=1; Domain=other.com"` became a cookie of other.com), so the checks the store makes on a
// response's Set-Cookie (cookie vectors B7, B8, C1) are made here: the Domain attribute domain-matches the page's host
// (never a parent of an IP address, never a single label but the host itself; a public suffix, as `co.uk` or
// `vercel.app`, the store itself never sends: CFNetwork has the whole Public Suffix List, the DOM suite's cookie block
// and Android's jar refuses its subset, NNCookies.isPublicSuffix), Secure only from a secure page (HTTPS,
// and http://localhost as in Chrome: `isSecure`), the
// `__Secure-`/`__Host-` prefixes, never HttpOnly. The store itself refuses a script's cookie that would replace or
// delete an HttpOnly one (vectors D2, D3). Foundation only: the cookie vectors compile it
//. The twin of Android's NNCookieJar.setFromScript.

import Foundation

enum NNScriptCookies {
    /// `document.cookie = value` for the page at `origin` (the app server's origin).
    static func set(_ value: String, origin: URL, storage: HTTPCookieStorage = .shared) {
        guard let host = origin.host?.lowercased(), !host.isEmpty else { return }
        let secure = isSecure(origin)
        // http://localhost: parsed without its Secure attribute (the store would neither keep nor send it over http)
        let http = secure && origin.scheme?.lowercased() != "https"
        let flagged = http && hasSecure(value)
        // one cookie per assignment, as in a browser (the header form splits `x=1, y=2` in two)
        guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": http ? withoutSecure(value) : value], for: origin).first,
              allowed(cookie, host: host, secure: secure, secureAttribute: http ? flagged : nil) else { return }
        storage.setCookie(cookie)
        persist(storage)
        changed()
    }

    /// What `document.cookie` reads for the page at `origin` (native islands: NNWebHost; web islands' copy:
    /// NNWebIslands.cookies): the store's cookies for it, HttpOnly ones never.
    static func visible(origin: URL, storage: HTTPCookieStorage = .shared) -> String {
        (storage.cookies(for: origin) ?? []).filter { !$0.isHTTPOnly }.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
    }

    /// Main: the store may have changed (the runtime's own writes and responses at once; the store's notification comes
    /// too, later on a loaded device). Web islands' pages hold a copy of `visible` (NNWebIslands.cookiesChanged).
    nonisolated(unsafe) static var onChange: (@MainActor () -> Void)?
    /// Also report HttpOnly changes synchronously, before a pending route can be saved.
    nonisolated(unsafe) static var onMutation: (@Sendable () -> Void)?
    private static func changed() {
        onMutation?()
        guard onChange != nil else { return }
        DispatchQueue.main.async { MainActor.assumeIsolated { onChange?() } }
    }

    /// A secure origin for cookies: HTTPS, and as in Chrome a potentially trustworthy http:// one: the host `localhost`
    /// or `*.localhost`, 127.0.0.0/8, `[::1]` (6265bis §5.8.1, Secure Contexts §3.1; the cookie vectors' L cases,
    /// checked against Chromium; Android NNCookies.isSecure). An emulator's 10.0.2.2 is not one, nor a LAN address.
    static func isSecure(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "https", "wss": return true
        case "http", "ws": break
        default: return false
        }
        guard var host = url.host?.lowercased() else { return false }
        if host.hasSuffix(".") { host.removeLast() }
        if host == "localhost" || host.hasSuffix(".localhost") || host == "::1" || host == "[::1]" { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 4 && parts[0] == "127" && parts.allSatisfy { UInt8($0) != nil }
    }

    /// A response the runtime got (route payloads, Server Actions, prefetches, islands' fetch()): from a trustworthy
    /// http:// origin (`isSecure`), its Secure cookies are stored again without the flag, so HTTPCookieStorage — which
    /// neither keeps nor sends a Secure cookie of http://localhost — sends them back over http as Chrome does (saas-starter
    /// G6: its session cookie is `secure: true`, the sign-in looped). Their host, path and the rest stay; real HTTPS hosts
    /// and other http:// hosts are untouched. Only the cookies that had Secure themselves (one header can carry several:
    /// HTTPURLResponse joins them): a `__Host-`/`__Secure-` one without it stays refused, as the store and Chrome refuse it.
    /// The runtime's own responses are also written through at once (the store's notification can come seconds later
    /// on a loaded device; a sign-out is such a response). Which cookies had Secure: those that parsing the header
    /// without the attribute adds or unflags, as iOS 26's parser drops a Secure cookie of an http:// URL (iOS 27's
    /// returns it flagged; the check that it is kept failed on iOS 26.4 only).
    static func received(_ response: URLResponse?, storage: HTTPCookieStorage = .shared) {
        guard let http = response as? HTTPURLResponse, let header = http.value(forHTTPHeaderField: "Set-Cookie") else { return }
        defer { persist(storage); changed() }
        guard let url = http.url, url.scheme?.lowercased() == "http", isSecure(url), hasSecure(header), let host = url.host?.lowercased() else { return }
        let key = { (c: HTTPCookie) in "\(c.name)\u{0}\(c.path)" }
        let plain = Set(HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url).filter { !$0.isSecure }.map(key))
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": withoutSecure(header)], for: url)
        where !plain.contains(key(cookie)) && allowed(cookie, host: host, secure: true, secureAttribute: true, script: false) {
            storage.setCookie(cookie)
        }
    }

    // MARK: - Write-through (next-learn NL-16)

    /// HTTPCookieStorage writes its changes to `Library/Cookies` some seconds later: an app killed meanwhile (a swipe
    /// away right after signing out) comes back with the old session cookie. Chrome and Android's jar
    /// (model/NNCookies.kt) write every change through, so the runtime keeps its own copy of the cookies with an expiry
    /// (session cookies end with the process, as there), written at every change of the store (its
    /// cookiesChanged notification: whichever session or call stored the cookie — a route payload, an island fetch()'s
    /// followed redirect, a web island's request, an image, `document.cookie`; the runtime's own responses and
    /// `document.cookie` at once too), and the store is made to match it at launch (`restore`, which starts the observing). Nil: no file (tests, a sandbox without one).
    nonisolated(unsafe) static var file: URL? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
        .appendingPathComponent("nn-cookies.plist")
    private static let writes = DispatchQueue(label: "next-native.cookies", qos: .utility)
    private static let lock = NSLock()
    nonisolated(unsafe) private static var pending = false, observed: Set<ObjectIdentifier> = []

    /// Writes the store's persistent cookies to `file` (after the store applied the response's headers).
    /// Changes that come together (a response's cookies, a launch's reconciliation) make one write.
    static func persist(_ storage: HTTPCookieStorage = .shared) {
        guard let file else { return }
        guard lock.withLock({ let was = pending; pending = true; return !was }) else { return }
        writes.async {
            lock.withLock { pending = false } // a change after this point writes again
            let now = Date()
            let cookies = (storage.cookies ?? []).compactMap { c -> [String: Any]? in
                guard let expires = c.expiresDate, expires > now, let p = c.properties else { return nil }
                return Dictionary(uniqueKeysWithValues: p.map { ($0.key.rawValue, $0.value) })
            }
            // a value a property list cannot hold: no file (a stale one would undo later changes at the next launch)
            guard let data = try? PropertyListSerialization.data(fromPropertyList: cookies, format: .binary, options: 0) else {
                try? FileManager.default.removeItem(at: file)
                return
            }
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: file, options: .atomic)
            excludeFromBackup(file) // an atomic write is a new file: again each time
        }
    }

    #if DEBUG
    /// Next Native Go switches projects (NNGo.switchStorage): the store's cookies are written to the current file, the
    /// store is emptied (session cookies too), and refilled from `newFile` (nil: none, Go's home).
    static func swap(to newFile: URL?, storage: HTTPCookieStorage = .shared) {
        writes.sync {} // a pending write of the current file first
        if let file, let cookies = storage.cookies {
            let now = Date()
            let list = cookies.compactMap { c -> [String: Any]? in
                guard let expires = c.expiresDate, expires > now, let p = c.properties else { return nil }
                return Dictionary(uniqueKeysWithValues: p.map { ($0.key.rawValue, $0.value) })
            }
            if let data = try? PropertyListSerialization.data(fromPropertyList: list, format: .binary, options: 0) {
                try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? data.write(to: file, options: .atomic)
            }
        }
        file = nil
        for c in storage.cookies ?? [] { storage.deleteCookie(c) }
        file = newFile
        if newFile != nil { restore(storage) }
    }
    #endif

    /// The session stays on this device: the cookie files are in no iCloud or
    /// computer backup (an unencrypted one held them in plain text), as Android's jar (noBackupFilesDir) and the
    /// secure store. Their data-protection class stays the default C: class A would lock them seconds after the phone
    /// locks, under a request finishing in the background.
    private static func excludeFromBackup(_ url: URL) {
        var url = url, values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }

    /// At launch, before any request: the store's persistent cookies become the file's (what the last change wrote),
    /// one the store kept after its deletion goes, one it lost comes back; then every change is written through. Nothing
    /// without a file; no file yet (the first launch): the store as it is.
    static func restore(_ storage: HTTPCookieStorage = .shared) {
        guard file != nil else { return }
        // HTTPCookieStorage.shared's own file (Library/Cookies/<bundle>.binarycookies): its folder, made now if need be
        if storage === HTTPCookieStorage.shared, let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first {
            let cookies = library.appendingPathComponent("Cookies", isDirectory: true)
            try? FileManager.default.createDirectory(at: cookies, withIntermediateDirectories: true)
            excludeFromBackup(cookies)
        }
        defer {
            if lock.withLock({ observed.insert(ObjectIdentifier(storage)).inserted }) {
                NotificationCenter.default.addObserver(forName: .NSHTTPCookieManagerCookiesChanged, object: storage, queue: nil) { _ in persist(storage) }
                persist(storage) // the file as the store is now (the first launch, one the file could not hold)
            }
        }
        guard let file, let data = try? Data(contentsOf: file),
              let list = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [[String: Any]] else { return }
        let now = Date()
        let kept = list.compactMap { p in HTTPCookie(properties: Dictionary(uniqueKeysWithValues: p.map { (HTTPCookiePropertyKey($0.key), $0.value) })) }
            .filter { ($0.expiresDate ?? now) > now }
        let key = { (c: HTTPCookie) in "\(c.name)\u{0}\(c.domain.lowercased())\u{0}\(c.path)" }
        var stored: [String: HTTPCookie] = [:]
        for c in storage.cookies ?? [] where c.expiresDate != nil { stored[key(c)] = c }
        // only what differs is touched (a store in step with the file, the usual launch, costs the file's read)
        for c in kept {
            let k = key(c), s = stored.removeValue(forKey: k)
            if let s, s.value == c.value, s.isSecure == c.isSecure, s.isHTTPOnly == c.isHTTPOnly,
               abs((s.expiresDate ?? now).timeIntervalSince(c.expiresDate ?? now)) < 1 { continue }
            storage.setCookie(c)
        }
        for c in stored.values { storage.deleteCookie(c) }
    }

    private static let secureAttribute = try! NSRegularExpression(pattern: #";[ \t]*secure[ \t]*(?=;|,|$)"#, options: [.caseInsensitive])

    private static func hasSecure(_ header: String) -> Bool {
        secureAttribute.firstMatch(in: header, range: NSRange(header.startIndex..., in: header)) != nil
    }

    private static func withoutSecure(_ header: String) -> String {
        secureAttribute.stringByReplacingMatches(in: header, range: NSRange(header.startIndex..., in: header), withTemplate: "")
    }

    /// `secureAttribute`: whether the cookie had Secure when it was parsed without it (http://localhost); `script`
    /// false: a response's cookie (HttpOnly allowed).
    static func allowed(_ c: HTTPCookie, host: String, secure: Bool, secureAttribute: Bool? = nil, script: Bool = true) -> Bool {
        let isSecure = secureAttribute ?? c.isSecure
        if (script && c.isHTTPOnly) || (isSecure && !secure) { return false }
        let domain = c.domain.lowercased() // ".example.com" when the cookie had a Domain attribute
        let bare = domain.hasPrefix(".") ? String(domain.dropFirst()) : domain
        if bare != host {
            let ip = host.contains(":") || host.allSatisfy { $0.isNumber || $0 == "." }
            guard !ip, bare.contains("."), host.hasSuffix("." + bare) else { return false }
        }
        let name = c.name.lowercased()
        if name.hasPrefix("__secure-") && !isSecure { return false }
        if name.hasPrefix("__host-") && (!isSecure || domain.hasPrefix(".") || c.path != "/") { return false }
        return true
    }
}

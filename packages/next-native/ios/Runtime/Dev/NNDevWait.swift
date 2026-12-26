#if DEBUG
/// Next omits a path from isrManifest while it renders. Keep its last answer.
/// A per-request render rules out guessing static for new IDs until the next code change.
struct NNDevWait {
    enum Indicator: Equatable { case pill(String), ring, spinner }

    private var paths: [String: Bool] = [:]
    private var patterns: [String: Bool] = [:]

    /// Next sends the whole manifest, including renders that finished off screen. Match only changed answers.
    mutating func observe(_ manifest: [String: Any], page: (String) -> String) {
        for (key, value) in manifest {
            guard let isStatic = value as? Bool else { continue }
            var path = NNBasePath.route(key) ?? key
            if path != "/", path.hasSuffix("/") { path.removeLast() }
            guard paths[path] != isStatic else { continue }
            observe(path, page: page(path), isStatic: isStatic)
        }
    }

    mutating func observe(_ path: String, page: String, isStatic: Bool?) {
        guard let isStatic else { return }
        paths[path] = isStatic
        patterns[page] = isStatic && patterns[page] != false
    }

    func indicator(button: Bool, compiling: String?, first: String?, pending: String?, page: String?, staticShell: Bool) -> Indicator {
        guard button else { return .spinner }
        if let route = compiling ?? first { return .pill(String(route.prefix { $0 != "?" })) }
        guard let pending else { return .spinner }
        let path = String(pending.prefix { $0 != "?" })
        let isStatic = paths[path] ?? page.flatMap { patterns[$0] } ?? staticShell
        return isStatic ? .ring : .spinner
    }
}
#endif

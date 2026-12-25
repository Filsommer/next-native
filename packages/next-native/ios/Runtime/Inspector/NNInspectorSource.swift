#if DEBUG
// Where an element comes from (SPEC §13): the JSX that created it and its owner components, from the server component
// that rendered the page down to the client component, each with file:line.
// * Server components: React's debug info for dev payloads (NNDebugChannel, FlightDebugSlots). Stack frames point into
//   next dev's compiled server chunks; next dev's own `/__nextjs_original-stack-frames` maps them to the source, the
//   way its error overlay does. Exact: the element's JSX, each component's function and where it was rendered.
// * Client components: the islands runtime's fibers (runtime/dev/inspect.js): the JSX location Oxc's development
//   transform passes to jsxDEV, and each owner's file. Exact without the React Compiler; with it the line is exact
//   (the compiler keeps lines in dev) and the column may be off.
// Paths are relative to the Next project (absolute outside it).

import Foundation

struct NNSourceLocation: Hashable {
    var file: String
    var line: Int
    var column: Int

    var json: [String: Any] { ["file": file, "line": line, "column": column] }
    var text: String { "\(file):\(line):\(column)" }

    init(file: String, line: Int, column: Int) {
        self.file = file; self.line = line; self.column = column
    }

    init?(json: Any?) {
        guard let o = json as? [String: Any], let file = o["file"] as? String, !file.isEmpty else { return nil }
        self.init(file: file, line: (o["line"] as? NSNumber)?.intValue ?? 1, column: (o["column"] as? NSNumber)?.intValue ?? 1)
    }
}

@MainActor
enum NNInspectorSource {
    struct Owner {
        var name: String
        /// `Server` / `Prerender` (React's environment name) or `Client`.
        var env: String
        /// The file the component is written in.
        var file: String?
        /// Server components: the function's location.
        var defined: NNSourceLocation?
        /// The JSX that rendered it, in its owner.
        var rendered: NNSourceLocation?
        /// Next.js internals and node_modules (ignore-listed by next dev).
        var library = false

        var json: [String: Any] {
            var o: [String: Any] = ["name": name, "env": env]
            if let file { o["file"] = file }
            if let defined { o["defined"] = defined.json }
            if let rendered { o["rendered"] = rendered.json }
            if library { o["library"] = true }
            return o
        }
    }

    struct Result {
        /// The JSX that created the element (or the nearest element with debug info, see `from`).
        var element: NNSourceLocation?
        var owners: [Owner] = []
        /// Set when the element had no debug info of its own and these are its ancestor's (`<p class=…>`).
        var from: String?
        var notes: [String] = []

        var json: [String: Any] {
            var o: [String: Any] = ["owners": owners.map(\.json)]
            if let element { o["element"] = element.json }
            if let from { o["from"] = from }
            if !notes.isEmpty { o["notes"] = notes }
            return o
        }
    }

    /// One frame of a React debug stack: `[function, file, line, column, enclosing line, enclosing column, async]`.
    private struct Frame {
        var name: String
        var file: String
        var line: Int, column: Int
        var enclosingLine: Int, enclosingColumn: Int

        init?(_ any: Any) {
            guard let a = any as? [Any], a.count >= 4, let file = a[1] as? String, !file.isEmpty else { return nil }
            let n = { (i: Int) in i < a.count ? (a[i] as? NSNumber)?.intValue ?? 0 : 0 }
            name = a[0] as? String ?? ""
            self.file = file
            line = n(2); column = n(3); enclosingLine = n(4); enclosingColumn = n(5)
        }
    }

    private struct Mapped { var location: NNSourceLocation; var ignored: Bool }
    private static var mapped: [String: Mapped?] = [:]

    /// The element's source and owners. `devServer`: next dev, which maps server frames to their source.
    static func resolve(_ el: NNElement, devServer: URL?) async -> Result {
        var result = Result()
        var server = el
        if el.id > 0 { // rendered by an island: JS knows its JSX and client owners
            client(el, into: &result)
            server = el.closest { $0.tag == "nn-island" || $0.tag == "nn-override" } ?? el
            if result.element == nil && result.owners.isEmpty { result.notes.append("no React debug info for this element") }
        }
        guard let (holder, debug) = debugInfo(server) else {
            if el.id < 0 { result.notes.append("no server debug info: the payload came from the cache or a release bundle") }
            return result
        }
        if holder !== server { result.from = describe(holder) }
        let channel = NNDebugChannel.shared
        let stack = frames(channel.deref("$" + (debug["s"] ?? ""), request: debug["r"] ?? ""))
        var chain: [(info: [String: Any], stack: [Frame])] = []
        var info = channel.deref("$" + (debug["o"] ?? ""), request: debug["r"] ?? "")
        while let o = info as? [String: Any], chain.count < 64 {
            chain.append((o, frames(channel.deref(o["stack"], request: debug["r"] ?? ""))))
            info = channel.deref(o["owner"], request: debug["r"] ?? "")
        }
        if chain.isEmpty && stack.isEmpty {
            result.notes.append("React's debug rows for this payload have not arrived (next dev sends them on its HMR socket)")
            return result
        }

        // map every frame we show in one request
        var wanted: [(file: String, line: Int, column: Int, name: String)] = []
        let want = { (f: Frame?, enclosing: Bool) in
            guard let f else { return }
            wanted.append((f.file, enclosing ? f.enclosingLine : f.line, enclosing ? f.enclosingColumn : f.column, f.name))
        }
        want(stack.first, false)
        want(stack.first, true)
        for c in chain { want(c.stack.first, false); want(c.stack.first, true) }
        if let devServer { await map(wanted, devServer: devServer) }
        let at = { (f: Frame?, enclosing: Bool) -> Mapped? in
            guard let f else { return nil }
            return mapped[key(f.file, enclosing ? f.enclosingLine : f.line, enclosing ? f.enclosingColumn : f.column)] ?? nil
        }

        let created = at(stack.first, false)
        let island = server !== el // the island's root component is the last client owner: rendered by this element
        if island, var root = result.owners.last {
            root.rendered = created.map(\.location) ?? root.rendered
            result.owners[result.owners.count - 1] = root
        } else {
            result.element = created?.location
        }
        var below = stack.first // the frame inside each owner's function that created the element below it
        for c in chain {
            let defined = at(below, true)
            let rendered = at(c.stack.first, false)
            // React drops ignore-listed frames (Next.js, node_modules): no frame inside it means a library component
            result.owners.append(Owner(name: c.info["name"] as? String ?? "Anonymous", env: c.info["env"] as? String ?? "Server",
                                       file: defined?.location.file, defined: defined?.location,
                                       rendered: rendered.map(\.location), library: defined?.ignored ?? (below == nil)))
            below = c.stack.first
        }
        // created inside a library component (next/link's server LinkComponent): its JSX is where the app rendered that
        if result.element == nil, !island, let user = result.owners.first(where: { $0.library && $0.rendered != nil }) {
            result.element = user.rendered
            result.notes.append("created inside \(user.name) (a library component): JSX is where the app renders it")
        }
        if devServer == nil { result.notes.append("no dev server to map server frames") }
        return result
    }

    /// Client owners from the islands runtime (`__nnInspectNode`).
    private static func client(_ el: NNElement, into result: inout Result) {
        guard let json = NNIslandsRuntime.shared.engine?.query("__nnInspectNode", [el.id], as: .string),
              let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else { return }
        result.element = NNSourceLocation(json: o["source"])
        for owner in o["owners"] as? [[String: Any]] ?? [] {
            result.owners.append(Owner(name: owner["name"] as? String ?? "Anonymous", env: "Client", file: owner["file"] as? String,
                                       rendered: NNSourceLocation(json: owner["rendered"])))
        }
    }

    /// The element's `$nnDebug` (or its nearest ancestor's): `{r, o, s}`.
    private static func debugInfo(_ el: NNElement) -> (NNElement, [String: String])? {
        var e: NNElement? = el
        while let cur = e {
            if let o = cur.props[FlightDebugSlots.key]?.object {
                return (cur, o.compactMapValues(\.string).dictionary)
            }
            e = cur.parent
        }
        return nil
    }

    private static func frames(_ any: Any?) -> [Frame] {
        (any as? [Any] ?? []).compactMap(Frame.init)
    }

    private static func key(_ file: String, _ line: Int, _ column: Int) -> String { "\(file):\(line):\(column)" }

    /// next dev's error-overlay endpoint: compiled server frames → original source (`file` relative to the project).
    private static func map(_ frames: [(file: String, line: Int, column: Int, name: String)], devServer: URL) async {
        let todo = Array(Set(frames.map { key($0.file, $0.line, $0.column) }).subtracting(mapped.keys))
        guard !todo.isEmpty else { return }
        let byKey = Dictionary(frames.map { (key($0.file, $0.line, $0.column), $0) }, uniquingKeysWith: { a, _ in a })
        let body: [String: Any] = [
            "frames": todo.map { k in ["file": byKey[k]!.file, "methodName": byKey[k]!.name, "line1": byKey[k]!.line,
                                       "column1": byKey[k]!.column, "arguments": [Any]()] as [String: Any] },
            "isServer": true, "isEdgeServer": false, "isAppDirectory": true,
        ]
        // (below next.config basePath, as next dev serves its overlay's endpoints; Android: NNInspect.withSource)
        var request = URLRequest(url: devServer.appendingPathComponent(NNBasePath.app.path + "/__nextjs_original-stack-frames"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        request.timeoutInterval = 10
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let results = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]], results.count == todo.count else { return }
        for (k, r) in zip(todo, results) {
            let frame = (r["value"] as? [String: Any])?["originalStackFrame"] as? [String: Any]
            guard r["status"] as? String == "fulfilled", let frame, let file = frame["file"] as? String else { mapped[k] = .some(nil); continue }
            mapped[k] = Mapped(location: NNSourceLocation(file: file, line: (frame["line1"] as? NSNumber)?.intValue ?? 1,
                                                          column: (frame["column1"] as? NSNumber)?.intValue ?? 1),
                               ignored: frame["ignored"] as? Bool ?? false)
        }
    }

    static func describe(_ el: NNElement) -> String {
        let classes = el.className.split(whereSeparator: \.isWhitespace).prefix(3).map { "." + $0 }.joined()
        return "<\(el.tag)\(classes)>"
    }
}
#endif

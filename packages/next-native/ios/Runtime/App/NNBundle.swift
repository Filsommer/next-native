// The `nn` bundle (SPEC §4.1): manifest, style table, module map, fonts and public assets. The embedded one is the
// binary's first deployment; a deployment adopted over the air (SPEC §15, App/NNDeploymentStore.swift) is the same
// bundle with that deployment's files, module map, routing, Server Actions and prerendered pages (`prerenders`, blobs of
// the store). One that published no pages (an older compiler) keeps the embedded deployment's payloads (parsed with its
// module map, `payloadMap`), and only those its client files render as built (`NNDeploymentPolicy.prerenders`: the same
// chunks, all they require, runtime and style table for the page). Never its initial route's: the deployment has its own
// static shell (NNDeployments.initialPayload).

import Foundation

public final class NNBundle {
    public let root: URL
    public let manifest: NNManifest
    public let styles: NNStyleTable
    /// The module map of the deployment's live payloads.
    public let moduleMap: NNModuleMap?
    /// The module map of `payload(route:)`'s prerendered payloads: of the deployment that built them (Flight ids are per build).
    public let payloadMap: NNModuleMap?
    public let fonts: NNFonts
    /// A deployment adopted over the air: its files are blobs of the store (or the app bundle's identical ones).
    let store: NNOTAStore?
    /// The deployment the prerendered payloads come from: the binary's, or an adopted one's own (`prerenders`).
    let embeddedKey: String?
    /// The deployment this bundle runs (nil: a dev bundle).
    var key: String? { manifest.deployment ?? (manifest.mode == "release" ? manifest.buildId : nil) }
    /// Requests can be pinned to it (`x-deployment-id`, `?dpl=`, `__vdpl`).
    var pinnable: Bool { manifest.pinnable == true }
    /// A deployment adopted over the air: the embedded prerendered pages its client files render as built, whether no
    /// client file changed, and the embedded routing that tells a prerender's page (Q20, SPEC §15.3).
    private let asBuilt: (pages: Set<String>, all: Bool, routing: NNRouting?)?
    private var embeddedTable: NNRouteTable?
    /// The app bundle's `public/` files are this deployment's (always for the embedded one).
    let usesEmbeddedPublic: Bool
    /// Server for live payloads (dynamic routes, OTA refresh) and for public assets missing from the bundle:
    /// `manifest.serverUrl`, replaced by the dev server in dev mode (or `-NNServerUrl` for testing).
    public var origin: URL?

    /// A dependency can call draftMode() outside the compiler's app source scan.
    /// Only the server can validate the bypass cookie for this deployment.
    func bypassesPrerender(_ route: String) -> Bool {
        guard let origin, let url = URL(string: NNBasePath.server(route), relativeTo: origin) else { return false }
        return HTTPCookieStorage.shared.cookies(for: url)?.contains { $0.name == "__prerender_bypass" } == true
    }

    /// Matches paths to the app's routes (nil for a bundle without a route table).
    public private(set) lazy var routeTable: NNRouteTable? = manifest.routing.map { NNRouteTable($0, proxy: .app) }

    /// `<App>.app/nn`, nil when the app was built without a bundle (dev shell).
    public static var embeddedRoot: URL? {
        let url = Bundle.main.bundleURL.appendingPathComponent("nn")
        return FileManager.default.fileExists(atPath: url.appendingPathComponent("manifest.json").path) ? url : nil
    }

    /// The manifest of the bundle at `root` alone: a launch that runs a deployment adopted over the air reads no more of
    /// the embedded bundle (NNDeployments.launchBundle).
    static func readManifest(_ root: URL) throws -> NNManifest {
        try JSONDecoder().decode(NNManifest.self, from: Data(contentsOf: root.appendingPathComponent("manifest.json")))
    }

    /// The module map of the bundle at `root` (nil: none, or it does not parse).
    static func readModuleMap(_ root: URL, _ manifest: NNManifest) -> NNModuleMap? {
        var map = try? NNModuleMap(json: Data(contentsOf: root.appendingPathComponent(manifest.moduleMap)))
        // NEXT-16.4-ONLY: the assignment
        map?.nextVersion = manifest.next ?? "16.4" // (its route trees' hint numbering; no `next`: an older compiler, Next 16.4)
        return map
    }

    /// `styles`: the table of `manifest.styles` when the caller already decoded it (the dev client, for its fonts);
    /// `manifest`: the bundle's manifest when the caller already read it (`readManifest`).
    public init(root: URL, manifest decoded: NNManifest? = nil, styles decodedStyles: NNStyleTable? = nil) throws {
        self.root = root
        manifest = try decoded ?? Self.readManifest(root)
        Self.registerApp(root: root, manifest: manifest)
        styles = try decodedStyles ?? NNStyleTable(json: Data(contentsOf: root.appendingPathComponent(manifest.styles)))
        styles.virtualList = manifest.virtualList
        moduleMap = Self.readModuleMap(root, manifest)
        payloadMap = moduleMap
        fonts = NNFonts(registry: NNFontRegistry(families: styles.fonts, bundleRoot: root))
        origin = manifest.serverUrl.flatMap(URL.init(string:))
        store = nil
        usesEmbeddedPublic = true
        embeddedKey = manifest.deployment ?? (manifest.mode == "release" ? manifest.buildId : nil)
        asBuilt = nil
    }

    /// What the app's own bundle sets for the process: next.config basePath (OTA deployments keep the app's) and its
    /// `public/` folder as a root the DOM's file loaders read.
    /// Written only when it changes (the embedded bundle built after the launch, on the store's queue, sets the same).
    static func registerApp(root: URL, manifest: NNManifest) {
        let app = manifest.basePath.map { ($0.path, $0.trailingSlash) } ?? ("", false)
        if NNBasePath.app != app { NNBasePath.app = app }
        NNWebFetch.registerPublicRoot(bundle: root)
        if manifest.staticHandlers != nil { NNWebFetch.registerFileRoot(root, below: "handlers/") }
    }

    /// The embedded bundle running deployment `d` (prepared: every file is in `store` or the app bundle). Its server URL
    /// and app config (bench, launchSnapshot, prefetch) stay the binary's, its prerendered payloads only when `d` published none.
    convenience init(embedded: NNBundle, deployment d: NNManifest, store: NNOTAStore) throws {
        try self.init(root: embedded.root, embedded: embedded.manifest, deployment: d, store: store, origin: embedded.origin, embeddedMap: embedded.moduleMap)
    }

    /// The same from the embedded bundle's folder and manifest alone (a launch: NNDeployments.launchBundle); the embedded
    /// module map is read only for a deployment that published no pages of its own (its prerenders are the embedded ones).
    init(root: URL, embedded e: NNManifest, deployment d: NNManifest, store: NNOTAStore, origin: URL?,
         embeddedMap: @autoclosure () -> NNModuleMap?) throws {
        self.root = root
        var m = d
        m.routes = d.prerenders ?? e.routes
        m.routes[NNManifest.path(d.initialRoute)] = nil
        m.serverUrl = e.serverUrl
        m.app = e.app
        m.bench = e.bench
        m.launchSnapshot = e.launchSnapshot
        m.prefetch = e.prefetch
        m.updates = d.updates ?? e.updates
        manifest = m
        self.store = store
        // the files the manifest names, read at a launch: one missing, damaged on disk (`data` deletes it) or that does
        // not parse makes the deployment unusable (the launch falls back, a prepare's dry run refuses it); islands.js too,
        // read when JS starts (its chunks are checked when they are read: `file`)
        let name = d.deployment ?? "?", blob = { (path: String) in d.files?[path] }
        guard let table = blob(d.styles).flatMap(store.data) else { throw NNOTAStore.Failure(message: "\(name): its style table is missing or damaged") }
        styles = try NNStyleTable(json: table)
        styles.virtualList = manifest.virtualList
        guard let map = blob(d.moduleMap).flatMap(store.data), var moduleMap = try? NNModuleMap(json: map) else {
            throw NNOTAStore.Failure(message: "\(name): its module map is missing, damaged or does not parse")
        }
        // NEXT-16.4-ONLY: the assignment
        moduleMap.nextVersion = d.next ?? "16.4" // (its route trees' hint numbering)
        self.moduleMap = moduleMap
        if let islands = d.islands, blob(islands).flatMap(store.verifiedBlob) == nil {
            throw NNOTAStore.Failure(message: "\(name): its islands.js is missing or damaged")
        }
        payloadMap = d.prerenders != nil ? moduleMap : embeddedMap()
        embeddedKey = d.prerenders != nil ? d.deployment : e.deployment ?? (e.mode == "release" ? e.buildId : nil)
        fonts = NNFonts(registry: NNFontRegistry(families: styles.fonts, resolve: { blob($0).flatMap(store.verifiedBlob) }))
        self.origin = origin
        usesEmbeddedPublic = d.publicHash != nil && d.publicHash == e.publicHash
        let p = NNDeploymentPolicy.prerenders(embedded: e, deployment: d)
        asBuilt = d.prerenders != nil ? nil : (p.pages, p.all, e.routing)
    }

    /// A file of the deployment (islands.js, a chunk, styles.json, a font, the web islands page), nil when it has none,
    /// or when a downloaded one is damaged on disk (deleted: the next launch falls back, the next prepare fetches it).
    /// The embedded bundle's: a path inside its folder only (`__nnHost.loadScript("../../Documents/x.js")` read and ran any
    /// file of the app's; a C path ends at a NUL).
    public func file(_ path: String) -> URL? {
        guard let store else { return path.split(separator: "/").contains("..") || path.utf8.contains(0) ? nil : root.appendingPathComponent(path) }
        return manifest.files?[path].flatMap(store.verifiedBlob)
    }

    /// The prerendered Flight payload of a path (a query does not matter; nil for dynamic routes: fetch them from
    /// `serverUrl`, and on an adopted deployment for a page whose client modules changed). A `.rscz` payload is read
    /// through NNPayloadFile (compressed, memory-mapped).
    public func payload(route: String) -> FlightPayloadBytes? {
        let path = String(route.prefix { $0 != "?" })
        // an adopted deployment's own page: a blob, nil until it is on the device (NNDeployments.fetchPages)
        if let store, manifest.prerenders != nil { return manifest.routes[path].flatMap(store.data).map(FlightDataBytes.init) }
        guard let file = manifest.routes[path].map(root.appendingPathComponent), rendersAsBuilt(path) else { return nil }
        if file.pathExtension == "rscz" { return NNPayloadFile(url: file) }
        // the app's own files never change: mapped, the bytes a page keeps are clean pages, not app memory
        let options: Data.ReadingOptions = root.path.hasPrefix(Bundle.main.bundlePath) ? .alwaysMapped : []
        return (try? Data(contentsOf: file, options: options)).map(FlightDataBytes.init)
    }

    /// Whether this deployment's client code renders the embedded prerender of `path` as built: the embedded deployment,
    /// or an adopted one whose client files for its page are the same (`NNDeploymentPolicy.sameClient`; a client
    /// component whose props changed would get the old server output: a blank button, Q20). Any thread.
    private func rendersAsBuilt(_ path: String) -> Bool {
        guard let asBuilt, !asBuilt.all else { return true }
        // an intercepting route's prerender (`/gallery/(.)photos/1`, a modal's) is no page of the route table (a root
        // catch-all would match it): shown only when every client file is the same
        if NNRouteTable.isInterceptionPath(path) { return false }
        assetLock.lock()
        defer { assetLock.unlock() }
        if embeddedTable == nil, let routing = asBuilt.routing { embeddedTable = NNRouteTable(routing) }
        return embeddedTable?.match(path).map { asBuilt.pages.contains($0.page.page) } ?? false
    }

    /// `src`/`href` → URL (SPEC §4.1): root-relative paths come from `public/` when bundled, else the server.
    /// Images resolve their `src` on every sync of their box (each flush, every row a virtual list builds), so a lookup
    /// must not touch the file system each time: `appendingPathComponent(_:)` stats the path to tell a directory and
    /// `fileExists` stats it again (~3 system calls per image per flush, the largest part of a flush while scrolling).
    /// Files found are remembered; a miss only when the root is the app's own (immutable) bundle, since the dev cache
    /// adds files to its root later.
    /// An image optimizer URL (`/_next/image?url=%2Fa.png&w=828&q=75`, next/image's) of a file the bundle has is that file:
    /// read without the network (decoded at the box's size, NNImageView), as before next/image asked the optimizer.
    public func resolveAsset(_ src: String) -> URL? {
        if src.hasPrefix("/"), !src.hasPrefix("//") {
            if usesEmbeddedPublic, let local = localAsset(NNImageSource.optimizedLocalPath(src, path: manifest.images?.path ?? "/_next/image", allowSVG: manifest.images?.dangerouslyAllowSVG == true) ?? src) { return local }
            return origin.flatMap { URL(string: src, relativeTo: $0)?.absoluteURL }
        }
        guard src.hasPrefix("data:") else { return URL(string: src) } // file://, http(s)://
        // a data: URI as written, else (`data:image/svg+xml;utf8,<svg …>`, which browsers read) its payload
        // percent-encoded here: URL(string:) would encode the escapes already there again
        if let url = URL(string: src, encodingInvalidCharacters: false) { return url }
        // (a `%` that starts no escape is a literal one, as WHATWG URL reads it: `width='100%'` -> `%25`, which keeps the
        // URL valid; kept as it was, `100%'` became the invalid `100%%27` and the picture was lost)
        guard let comma = src.firstIndex(of: ","),
              let payload = String(src[src.index(after: comma)...])
                .replacingOccurrences(of: "%(?![0-9A-Fa-f]{2})", with: "%25", options: .regularExpression)
                .addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~%")))
        else { return nil }
        return URL(string: String(src[...comma]) + payload, encodingInvalidCharacters: false)
    }

    private let assetLock = NSLock()
    private var localAssets: [String: URL?] = [:]
    private lazy var isImmutable = root.path.hasPrefix(Bundle.main.bundlePath)

    /// Only the embedded offline build has handler files. An adopted deployment cannot name local files.
    func staticHandler(_ path: String) -> URL? {
        guard store == nil, let file = manifest.staticHandlers?[path], file.hasPrefix("handlers/"),
              !file.split(separator: "/").contains(".."), !file.utf8.contains(0) else { return nil }
        return root.appendingPathComponent(file, isDirectory: false)
    }

    /// The bundled public asset or static response for a root-relative `src`.
    private func localAsset(_ src: String) -> URL? {
        assetLock.lock()
        defer { assetLock.unlock() }
        if let known = localAssets[src] { return known }
        // (`public/` is served below next.config `basePath`: `/docs/a.png` is public/a.png; other paths are not the app's)
        guard let below = NNBasePath.route(src) else { return nil }
        let path = String(below.split(separator: "?", maxSplits: 1)[0].split(separator: "#", maxSplits: 1)[0].dropFirst())
        let pub = root.appendingPathComponent("public", isDirectory: true)
        let local = pub.appendingPathComponent(path, isDirectory: false)
        // Guard against `..` path traversal escaping `public/` (e.g. `/../../etc/hosts`)
        let pubStd = pub.standardizedFileURL.path
        let localStd = local.standardizedFileURL.path
        let inside = localStd.hasPrefix(pubStd.hasSuffix("/") ? pubStd : pubStd + "/")
        var found = staticHandler("/" + path) ?? (inside && FileManager.default.fileExists(atPath: local.path) ? local : nil)
        // a fragment names a part of the file (`stack.svg#icon`: its :target, NNSVG.urlFragment): kept on the URL
        if let f = found, let hash = src.firstIndex(of: "#") { found = URL(string: f.absoluteString + src[hash...]) ?? f }
        if found != nil || isImmutable { localAssets[src] = .some(found) }
        return found
    }

    /// Reads public files and baked static GET responses for offline navigation and fetch.
    /// Android twin: NNBundle.readPublicDocument.
    public func publicDocument(_ route: String) -> (data: Data, contentType: String, url: URL)? {
        guard let file = publicDocumentURL(route), let data = try? Data(contentsOf: file) else { return nil }
        return (data, Self.mimeType(forPathExtension: file.pathExtension), file)
    }

    /// The instant route lookup only needs to know whether a document exists.
    func publicDocumentURL(_ route: String) -> URL? {
        guard usesEmbeddedPublic, route.hasPrefix("/"), !route.hasPrefix("//"),
              let asset = localAsset(route) else { return nil }
        let file = URL(fileURLWithPath: asset.path)
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir), !isDir.boolValue else { return nil }
        return file
    }

    /// Content-Type for a bundled `public/` document by file extension. Android twin: NNBundle.mimeType.
    static func mimeType(forPathExtension ext: String) -> String {
        switch ext.lowercased() {
        case "md", "markdown": return "text/markdown; charset=utf-8"
        case "csv": return "text/csv; charset=utf-8"
        case "txt": return "text/plain; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "xml": return "application/xml; charset=utf-8"
        case "html", "htm": return "text/html; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "pdf": return "application/pdf"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        default: return "application/octet-stream"
        }
    }
}

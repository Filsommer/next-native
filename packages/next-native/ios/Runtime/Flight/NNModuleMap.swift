import Foundation

/// Flight client-module id → module path and native handling, loaded from the compiler's `module-map.json`:
///
///     { "<flightId>": { "path": "[project]/app/x.tsx", "builtin": "next/image" | null, "internal": "layout-router" | null } }
///
/// `resolve` classifies Next's own modules from their path (same table as the reference parser), so `builtin`
/// and `internal` in the file only matter for paths that table does not know. `internal` values:
/// `layout-router`, `template-outlet`, `passthrough`, `drop`, `client-page`, `client-segment`.
/// Dev payloads use the module path as the id (`"[project]/app/x.tsx [app-client] (ecmascript)"`); such ids
/// resolve without a map entry.
public struct NNModuleMap: Sendable {
    private struct Entry: Decodable, Sendable {
        var path: String?
        var builtin: String?
        var `internal`: String?
        /// next/image of an app with its own images.loaderFile: an island (compiler/module-map.ts customImageLoader).
        var island: Bool?
    }

    private let entries: [String: Entry]
    /// The app's root `app/global-error.(js|jsx|ts|tsx|mjs)`: its Flight id, or nil. Next renders it for an error no
    /// error.tsx catches (a throwing root layout included); its module is in the islands bundle, but a route's payload
    /// never names it (only the HTML's initial payload, `G`). Android: NNModuleMap.globalError (lockstep).
    public let globalError: String?
    // NEXT-16.4-ONLY: nextVersion and hints164 (nothing else reads them)
    /// The Next version of the deployment the map belongs to (NNBundle: its manifest's `next`, "16.4" when the manifest
    /// has none: a compiler before 16.5 support only built 16.4 apps); nil for a map of no deployment (tests), read as
    /// 16.5. Next 16.5 renumbered `PrefetchHint` (FlightTreeBuilder.routeTree, NNPrefetchHint).
    public var nextVersion: String?
    /// The deployment's route trees number `PrefetchHint` as Next 16.4 did (IsClosedParam 65536, SubtreeHasClosedParams
    /// 131072, no ShouldAttemptStaticNavigation).
    var hints164: Bool { nextVersion.map(NNPrefetchHint.isBefore165) ?? false }

    public init(json: Data) throws {
        entries = try JSONDecoder().decode([String: Entry].self, from: json)
        globalError = Self.globalError(entries)
    }

    private static func globalError(_ entries: [String: Entry]) -> String? {
        entries.compactMap { id, e -> String? in
            guard let path = e.path, !path.contains("/node_modules/"),
                  path.range(of: #"/app/global-error\.(js|jsx|ts|tsx|mjs)$"#, options: .regularExpression) != nil else { return nil }
            return id
        }.min()
    }

    /// Flight id → registry key for the modules in `registry` (the id map a deployment's islands get, SPEC §15).
    public func idMap(for registry: [String: String]) -> [String: String] {
        entries.compactMapValues { $0.path.flatMap { registry[$0] != nil ? $0 : nil } }
    }

    /// Flight id → module path (e.g. inverted `clientModules` of the client-reference manifests).
    public init(paths: [String: String]) {
        entries = paths.mapValues { Entry(path: $0) }
        globalError = Self.globalError(entries)
    }

    static let empty = NNModuleMap(paths: [:])

    public func resolve(id: String) -> (path: String?, builtin: String?, internal: String?) {
        let devPath = Self.utf8Offset(of: " [app-client]", in: id).map { String(decoding: id.utf8.prefix($0), as: UTF8.self) }
        let entry = entries[id] ?? devPath.flatMap { entries[$0] }
        let path = entry?.path ?? devPath
        if let path, let next = Self.nextInternal(path: path) {
            // next/image with the app's own images.loaderFile: an island (module-map.ts customImageLoader)
            if entry?.island == true { return (path, nil, nil) }
            return (path, next.builtin, next.internal)
        }
        if let path, NNLucideIcon.isIconModule(path) { return (path, NNLucideIcon.builtin, nil) }
        if let path, Self.isTabBarModule(path) { return (path, Self.tabBarBuiltin, nil) }
        if let path, Self.isPackageParts(path, "splash") { return (path, Self.splashBuiltin, nil) }
        return (path, entry?.builtin, entry?.internal)
    }

    /// next-native/tab-bar's parts (`TabBar.Root`, `.Tab`, `.Action`) a server component renders: the native renderer
    /// draws them itself (Navigation/NNTabBar.swift, SPEC §10.0 item 5), never as islands.
    static let tabBarBuiltin = "next-native/tab-bar"

    /// next-native/splash's Splash.Root a server component renders: native lifts it over the first frame (App/NNSplash).
    static let splashBuiltin = "next-native/splash"

    /// `[project]/packages/next-native/src/tab-bar/parts.tsx` (a workspace), `…/node_modules/@next-native/core/src/…`, or
    /// `[@nextNative]/src/…` (an app that links the package from outside, Turbopack's additional root).
    static func isTabBarModule(_ path: String) -> Bool { isPackageParts(path, "tab-bar") }

    /// next-native's `src/<dir>/parts.tsx`, or the compiled `parts.js` an installed package ships (bin/pack.mjs);
    /// module-map.ts TAB_BAR_PARTS / SPLASH_PARTS (lockstep with NNModuleMap.kt).
    static func isPackageParts(_ path: String, _ dir: String) -> Bool {
        ["next-native/src/", "@next-native/core/src/", "[@nextNative]/src/"].contains { root in
            path.hasSuffix("\(root)\(dir)/parts.tsx") || path.hasSuffix("\(root)\(dir)/parts.js")
        }
    }

    /// Next's client modules, keyed by their path below `next/dist/` with `esm/` removed.
    private static let nextInternals: [String: (builtin: String?, internal: String?)] = [
        "client/components/layout-router.js": (nil, "layout-router"),
        "client/components/render-from-template-context.js": (nil, "template-outlet"),
        "client/components/http-access-fallback/error-boundary.js": (nil, "passthrough"),
        "client/components/error-boundary.js": (nil, "passthrough"),
        "client/components/redirect-boundary.js": (nil, "passthrough"),
        "client/components/dev-root-http-access-fallback-boundary.js": (nil, "passthrough"),
        "client/components/errors/graceful-degrade-boundary.js": (nil, "passthrough"),
        "client/components/errors/root-error-boundary.js": (nil, "passthrough"),
        "next-devtools/userspace/app/segment-explorer-node.js": (nil, "passthrough"), // dev SegmentViewNode
        "lib/framework/boundary-components.js": (nil, "drop"), // Outlet/Viewport/Metadata/RootLayoutBoundary
        "lib/metadata/generate/icon-mark.js": (nil, "drop"),
        "client/components/builtin/global-error.js": (nil, "drop"),
        "client/components/client-page.js": (nil, "client-page"),
        "client/components/client-segment.js": (nil, "client-segment"),
        "client/image-component.js": ("next/image", nil),
        "client/app-dir/link.js": ("next/link", nil),
        "client/app-dir/form.js": ("next/form", nil),
        "client/script.js": ("next/script", nil),
    ]

    private static func nextInternal(path: String) -> (builtin: String?, internal: String?)? {
        let dist = "next/dist/"
        guard let at = utf8Offset(of: dist, in: path) else { return nil }
        var rest = path.utf8.dropFirst(at + dist.utf8.count)
        if rest.starts(with: "esm/".utf8) { rest = rest.dropFirst(4) }
        return nextInternals[String(decoding: rest, as: UTF8.self)]
    }

    /// Byte search: `String.range(of:)` compares Characters, which dominated build time.
    private static func utf8Offset(of needle: String, in haystack: String) -> Int? {
        var haystack = haystack, needle = needle
        return haystack.withUTF8 { h in
            needle.withUTF8 { n in
                memmem(h.baseAddress, h.count, n.baseAddress, n.count).map { UnsafeRawPointer(h.baseAddress!).distance(to: $0) }
            }
        }
    }
}

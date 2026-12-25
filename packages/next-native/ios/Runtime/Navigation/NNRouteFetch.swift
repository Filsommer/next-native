// Live route payloads (SPEC §4.2): request failures and the deployment check every server payload passes before it
// renders (SPEC §15.1). The request itself is NNRouteStream.

import Foundation

enum NNRouteFetch {
    /// A route as the system log shows it (NSLog is public in release): its path, never its query or fragment (an
    /// invite code, a token, a signed URL's signature).
    static func logged(_ route: String) -> String { String(route.prefix { $0 != "?" && $0 != "#" }) }

    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// Server Actions (Forms/NNServerActions.swift) and prefetches (theirs keep a 15 s bound, as Android's). Route
    /// payloads are NNRouteStream's; both use the shared cookie store, which islands' fetch() uses too (JS/Web).
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpCookieStorage = .shared
        config.httpAdditionalHeaders = NNRuntime.serverHeaders.merging(["User-Agent": NNWebPlatformIOS.userAgent]) { $1 } // SPEC §15; = navigator.userAgent
        config.timeoutIntervalForRequest = NNWebFetch.noIdleTimeout
        config.protocolClasses = protocolClasses + (config.protocolClasses ?? [])
        return URLSession(configuration: config)
    }()

    /// Tests: URL protocols that answer this session's requests (set before its first use; ios/Tests/DOM).
    nonisolated(unsafe) static var protocolClasses: [AnyClass] = []

    /// `response`: a live response of the server (Flight.parseResponse: one cut between rows throws `.truncated`).
    static func parse(_ data: Data, moduleMap: NNModuleMap?, response: Bool = false) async throws -> NNRoutePayload {
        try await Task.detached(priority: .userInitiated) {
            try response ? Flight.parseResponse(data, moduleMap: moduleMap) : Flight.parse(data, moduleMap: moduleMap)
        }.value
    }

    /// The deployment the app runs, as payloads name it: its key, and whether its host has deployment ids (pinnable).
    /// Nil in dev, where the dev server's payloads are the deployment.
    typealias Running = (key: String, pinnable: Bool)

    /// SPEC §15.1, the one check every payload from the server passes before it renders (a navigation, a refresh, the
    /// holes of a shell, a 404 page, a prefetch, a Server Action's tree; a streamed response before its first rows): it
    /// names the deployment the app runs (`running`; nil: dev, no check). Another deployment's payload (a host without
    /// pinning, a pin past its max age), or one that names none, is never rendered with this deployment's client code
    /// and styles (Q20): the page keeps what it shows, and a deployment it names is adopted first (`NNDeployments.
    /// answered`), as Next makes a hard navigation when the build differs. Returns nil when it renders, else the
    /// deployment it names (nil inside: none).
    static func other(_ header: String?, _ payload: NNRoutePayload, running: Running?) -> String?? {
        guard let running else { return nil }
        let key = NNDeploymentPolicy.payloadDeployment(header: header, buildId: payload.buildId, deploymentId: payload.deploymentId, pinnable: running.pinnable)
        return key == running.key ? nil : .some(key)
    }

    /// Whether the bundle can render every client component of `payload`: each one is a built-in or is in the
    /// bundle's module map (and so in its islands.js). Behind the deployment check (`other`) a payload is always the
    /// running deployment's, so this fails only where that check cannot tell builds apart (version skew, SPEC §4.1).
    static func isCompatible(_ payload: NNRoutePayload) -> Bool {
        payload.clientModules.allSatisfy { $0.builtin != nil || $0.modulePath != nil }
    }

    @MainActor private static var skewed: Set<String> = []

    /// Release: a server payload about to show needs client components this build lacks (version skew, SPEC §4.1): it
    /// shows without them, which is said once per route (Android NNRouteRequest.noteSkew).
    @MainActor static func noteSkew(_ route: String, _ payload: NNRoutePayload) {
        let missing = payload.clientModules.filter { $0.builtin == nil && $0.modulePath == nil }.map(\.id)
        guard !missing.isEmpty, skewed.insert(route).inserted else { return }
        NSLog("next-native: %@ shows without client components this build lacks (%@): the server runs another deployment than this app was built from (version skew, SPEC §4.1)",
              logged(route), missing.joined(separator: ", "))
    }
}

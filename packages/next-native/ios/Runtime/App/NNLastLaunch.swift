// SPEC §4.1. The network stays authoritative. Only a public launch page can be shown
// stale while it is unreachable (NNRouter.retry). Android twin: app/NNLastLaunch.kt.
import Foundation

@MainActor
enum NNLastLaunch {
    nonisolated static let cache = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        .map { NNLaunchCache(directory: $0.appendingPathComponent("next-native")) }

    static func keeps(_ bundle: NNBundle, route: String) -> Bool {
        bundle.key != nil && route == bundle.manifest.initialRoute && bundle.payload(route: route) == nil
    }

    static func answered(_ bundle: NNBundle, route: String, data: Data, payload: NNRoutePayload, permit: NNLaunchCache.Permit?) {
        guard keeps(bundle, route: route), let key = bundle.key else { return }
        guard let permit, payload.isComplete, payload.isPartial != true, anonymous else { return invalidate() }
        cache?.save(data, key: key, route: route, permit: permit)
    }

    /// The deployment pin is the same deployment ID already checked by the file reader.
    nonisolated static var anonymous: Bool {
        let pin = NNDeployments.pinnedKey
        return (HTTPCookieStorage.shared.cookies ?? []).allSatisfy { $0.name == "__vdpl" && $0.value == pin }
    }

    nonisolated static func invalidate() { cache?.invalidate() }

    static func observeCookies() {
        _ = cache // discard the legacy file even if this launch uses a baked page
        NNScriptCookies.onMutation = { invalidate() }
        // Other writers (e.g. a followed redirect) also change Foundation's jar.
        // Installing the runtime's own deployment pin alone is not a session change.
        NotificationCenter.default.addObserver(forName: .NSHTTPCookieManagerCookiesChanged, object: HTTPCookieStorage.shared, queue: nil) { _ in
            if !anonymous { invalidate() }
        }
    }

    static func payload(_ bundle: NNBundle, route: String) -> (payload: NNRoutePayload, data: Data)? {
        guard keeps(bundle, route: route), let key = bundle.key else { return nil }
        guard anonymous else { invalidate(); return nil }
        guard let body = cache?.read(key: key, route: route),
              let payload = try? Flight.parse(FlightDataBytes(body), moduleMap: bundle.moduleMap), payload.isComplete,
              NNRouteFetch.isCompatible(payload) else { return nil }
        return (payload, body)
    }
}

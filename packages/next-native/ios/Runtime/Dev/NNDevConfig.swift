#if DEBUG
// Dev mode (SPEC §4.5): the shell is in dev mode when it knows a Next dev server, from the environment
// (`SIMCTL_CHILD_NN_*` on the simulator, devicectl's on a phone), launch arguments / UserDefaults (`-NNDevServer <url>
// -NNCompanion <url>`), or the last session's (remembered in UserDefaults). No deep link re-points it: a web page could
// (security-review F8; the `connect?url=` link is gone).

import Foundation

struct NNDevConfig {
    /// `next dev` origin: route payloads, `/_next/hmr`, public assets.
    let server: URL
    /// next-native companion origin: dev bundle, style/islands pushes, agent automation.
    let companion: URL?
    let initialRoute: String?
    /// `NN_DEV_APP`: the app directory's key (CLI devAppKey); the dev cache keeps it with the bundle (NNDevCache.app).
    let app: String?

    /// On a cache miss wait for the companion, just like a shell built before any release.
    /// The embedded screen and its routing (e.g. /index.txt) belong to the previous build.
    func launchBundleRoot(cached: URL?, embedded: @autoclosure () -> URL?) -> URL? {
        cached ?? (companion == nil ? embedded() : nil)
    }

    /// Read once at launch (the preload thread may read it); a deep link replaces it.
    static var current: NNDevConfig? = {
        let env = ProcessInfo.processInfo.environment, defaults = UserDefaults.standard
        // an empty NN_DEV_SERVER (`next-native run ios`, a debug build on its embedded bundle): not a dev launch, and the
        // last dev session's servers are forgotten (Android: `run android` deletes them, forgetDevSession)
        if env["NN_DEV_SERVER"] == "" { forget(); return nil }
        // Next Native Go starts on its home; a project opened there sets this (NNGo.open)
        if NNGo.enabled && env["NN_DEV_SERVER"] == nil { return nil }
        guard let server = (env["NN_DEV_SERVER"] ?? defaults.string(forKey: "NNDevServer")).flatMap(URL.init(string:)) else {
            return nil
        }
        let config = NNDevConfig(server: server,
                                 companion: (env["NN_COMPANION"] ?? defaults.string(forKey: "NNCompanion")).flatMap(URL.init(string:)),
                                 initialRoute: env["NN_INITIAL_ROUTE"] ?? defaults.string(forKey: "NNInitialRoute"),
                                 app: env["NN_DEV_APP"] ?? defaults.string(forKey: "NNDevApp"))
        // a shell relaunched without the CLI's environment (from the home screen, after "killed from app switcher", by the
        // OS) reconnects to the servers `next-native dev` launched it with, as Android does (dev-shell-reconnect): a
        // simulator too (it showed "no embedded bundle" while dev still ran), a phone (localhost there is the phone)
        if env["NN_DEV_SERVER"] != nil { config.persist() }
        return config
    }()

    /// `dev --device`: the session's token in NN_COMPANION's query; a phone sends it with every companion request (the
    /// socket's query, the `X-NN-Token` header), which the companion asks other machines for.
    var companionToken: String? {
        companion.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "token" }?.value }
    }

    init(server: URL, companion: URL?, initialRoute: String?, app: String? = nil) {
        self.server = server
        self.companion = companion
        self.initialRoute = initialRoute
        self.app = app
    }

    /// Keeps the servers for later launches without arguments.
    func persist() {
        UserDefaults.standard.set(server.absoluteString, forKey: "NNDevServer")
        UserDefaults.standard.set(companion?.absoluteString, forKey: "NNCompanion")
        UserDefaults.standard.set(app, forKey: "NNDevApp")
    }

    static func forget() {
        for key in ["NNDevServer", "NNCompanion", "NNDevApp"] { UserDefaults.standard.removeObject(forKey: key) }
    }
}
#endif

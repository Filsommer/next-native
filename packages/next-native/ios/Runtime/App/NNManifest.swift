// The `nn` manifest (SPEC §4.1, §15): the embedded bundle's `nn/manifest.json` and a deployment's published
// `/_next/static/nn/<key>/ios.json` have one shape (compiler/bundle.ts `Manifest`, compiler/ota.ts `PublishedManifest`),
// read by one decoder; a published one has no prerendered `routes` (its pages are blobs: `prerenders`), server URL, app name or bench config (those stay
// the binary's). Foundation only: the macOS OTA tests (ios/Tests/OTA) read it too.

import Foundation

public struct NNManifest: Decodable, Sendable {
    public struct App: Decodable, Sendable { public let name: String; public let bundleId: String }
    /// The content ABI a deployment was built for and the oldest native runtime it supports (compiler/ota.ts `NN_ABI`).
    public struct Runtime: Decodable, Sendable { public let abi: Int; public let minAbi: Int }
    /// next-native.config.json `updates` (§11.3, Q17/Q21). A member of another type than expected is dropped, never a
    /// manifest that fails to decode (the embedded one would fail the launch, a published one would never be adopted).
    public struct Updates: Decodable, Sendable {
        public var graceWeeks: Double?
        public var resumeMinutes: Double?
        /// A build number per platform (CFBundleVersion, versionCode): `50` or `"1.2.3"`.
        public var minimumBuild: [String: Version]?
        public struct IOS: Decodable, Sendable { public var appStoreId: String? }
        public var ios: IOS?
        /// An app running a deployment built before this (ms since 1970, the manifests' `builtAt`) must update
        /// (`NEXT_NATIVE_UPDATE_REQUIRED=1`, config `updates.requiredBefore`; NNDeploymentPolicy.required).
        public var requiredBefore: Double?
        /// false: no built-in "A new version is available" banner (the update waits for a launch, a resume window or
        /// the app's own UI); nil is true.
        public var prompt: Bool?
        /// First launch of a newly installed binary: "fallback" (default), "require-latest", or "embedded".
        public var firstLaunch: String?
        /// ms (default 1500): longest the first launch's splash waits for its check and download (0: never).
        public var firstLaunchTimeout: Double?

        public init(from decoder: Decoder) throws {
            enum K: String, CodingKey { case graceWeeks, resumeMinutes, minimumBuild, ios, requiredBefore, prompt, firstLaunch, firstLaunchTimeout }
            let c = try decoder.container(keyedBy: K.self)
            graceWeeks = try? c.decodeIfPresent(Double.self, forKey: .graceWeeks)
            resumeMinutes = try? c.decodeIfPresent(Double.self, forKey: .resumeMinutes)
            minimumBuild = try? c.decodeIfPresent([String: Version].self, forKey: .minimumBuild)
            ios = try? c.decodeIfPresent(IOS.self, forKey: .ios)
            requiredBefore = try? c.decodeIfPresent(Double.self, forKey: .requiredBefore)
            prompt = try? c.decodeIfPresent(Bool.self, forKey: .prompt)
            firstLaunch = try? c.decodeIfPresent(String.self, forKey: .firstLaunch)
            firstLaunchTimeout = try? c.decodeIfPresent(Double.self, forKey: .firstLaunchTimeout)
        }
    }
    /// A version or build number as a JSON number or string (`NNDeploymentPolicy.compare` reads it).
    public struct Version: Decodable, Sendable {
        public let text: String
        public init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let n = try? c.decode(Int.self) { text = String(n) } else { text = try c.decode(String.self) }
        }
    }
    /// A number member the synthesized decoder reads without failing the manifest: another type counts as missing (0).
    public struct Number: Decodable, Sendable {
        public let value: Double
        public init(from decoder: Decoder) throws { value = (try? decoder.singleValueContainer().decode(Double.self)) ?? 0 }
    }
    public let v: Int
    public let mode: String
    public var buildId: String?
    /// The app's Next version (compiler/bundle.ts; a published deployment's own): nil from a compiler before 16.5 support.
    public var next: String?
    /// The Next releases this binary reads (compiler/next-version.ts `binaryNext`): only the embedded manifest's counts; a
    /// deployment of another Next is not adopted, as one for another runtime (NNRuntime.readsNext). Nil: read any.
    public var nextSupported: [String]?
    public var initialRoute: String
    /// Prerendered payloads by path; `/_not-found` is the app's 404 page.
    public var routes: [String: String]
    /// Offline static GET responses by URL path below basePath, separate from public files and Flight.
    public var staticHandlers: [String: String]?
    public var routing: NNRouting?
    public var styles: String
    public var islands: String?
    /// A startup module runs when the first document has no client components.
    public var instrumentation: Bool?
    public var moduleMap: String
    public var serverUrl: String?
    public var app: App?
    /// Client components rendered in web islands (WebIslands/), nil when there are none.
    public var web: Web?
    /// next-native.config.json `presentation`: the app's `--native-presentation` default per overlay (SPEC §10.1).
    public var presentation: [String: String]?
    public var virtualList: String?
    /// next-native.config.json `routes` (SPEC §10.6a): how soft navigations present routes, most specific pattern first.
    var routePresentations: [NNRoutePresentation.Rule]?
    /// next.config `images` (compiler/next-config.ts imageConfig): next/image's srcset (NNImageSource), nil when unknown.
    public var images: NNImageConfig?
    /// next.config `output: 'export'` (compiler/next-config.ts staticExport): a page's payload is its `.txt` file on a
    /// static host (NNRouteStream.exportURL), nil otherwise.
    public var staticExport: StaticExport?
    public struct StaticExport: Decodable, Sendable { public var trailingSlash: Bool }
    /// next.config `experimental.staleTimes` (compiler/next-config.ts staleTimes): the routers' client cache
    /// (NNClientCache), nil for Next's defaults (dynamic 0 s, static 300 s).
    public var staleTimes: StaleTimes?
    /// next.config `cacheComponents` (compiler/next-config.ts): Next keeps the React state of the last 3 pages per layout
    /// level (NNBackForwardCache); nil / false: none.
    public var cacheComponents: Bool?
    /// next.config `basePath` (compiler/next-config.ts basePath): every server URL of the app starts with it
    /// (NNBasePath), nil without one.
    public var basePath: BasePath?
    public struct BasePath: Decodable, Sendable { public var path: String; public var trailingSlash: Bool }
    public struct StaleTimes: Decodable, Sendable { public var dynamic: Double; public var `static`: Double }
    /// next-native.config.json `bench`: per-screen bench marks (NNScreenMarks), nil when unset.
    public var bench: NNBenchConfig?
    /// next-native.config.json `launchSnapshot`: the launch screen's islands show their last render in the first frame
    /// (JS/NNLaunchSnapshot), nil / false: they show nothing until their JS mounts.
    public var launchSnapshot: Bool?
    /// next-native.config.json `prefetch` (nil: the defaults): `links: false` makes every link `prefetch={false}`
    /// (NNRouter.prefetchesLinks), `tabs: true` makes the tabs not visited yet ready after launch (NNRouter.prepareTab).
    public var prefetch: Prefetch?
    public struct Prefetch: Decodable, Sendable { public var links: Bool?; public var tabs: Bool? }
    /// Links prefetch unless the app says `"links": false`; tabs are made ahead only with `"tabs": true`.
    public var prefetchesLinks: Bool { prefetch?.links != false }
    public var preparesTabs: Bool { prefetch?.tabs == true }
    /// Release bundles (v2, compiler/ota.ts): the deployment's key (a deploymentId, else the build id), whether hosts
    /// can pin it, its files by content (path → blob name), its island registry and Server Action ids, the runtime
    /// ABI it was built for, the update policy, a hash of `public/` and its pages' client files.
    public var deployment: String?
    public var pinnable: Bool?
    public var files: [String: String]?
    public var registry: [String: String]?
    public var actions: [String: String]?
    public var runtime: Runtime?
    public var updates: Updates?
    /// When `next build` produced the deployment (ms since 1970; the embedded and the published manifest of one build
    /// agree): `built` reads it, 0 when it is missing (an older compiler: older than anything, `updates.requiredBefore`).
    public var builtAt: Number?
    public var built: Double { builtAt?.value ?? 0 }
    public var publicHash: String?
    /// Per page (route table pattern) and `*` (every client file), a hash of the client files its screen runs
    /// (compiler/ota.ts `clientHashes`): Q20's test of whether one deployment's server output runs on another's code.
    public var client: [String: String]?
    /// The deployment's pages a release build embeds, path → blob (compiler/ota.ts publishPrerenders): its built-in pages,
    /// kept beside its files (`NNOTAStore.missingPages`). Nil: a compiler that published none.
    public var prerenders: [String: String]?
    /// A published manifest's platform ("ios"): one signed for Android is never adopted here.
    public var platform: String?
    /// When the deployment was signed (ms since 1970; compiler/ota-signing.ts): the app never adopts one older than a
    /// deployment it took (`NNDeploymentState.seq`). `rollback`: signed again for a deliberate rollback.
    public var seq: Double?
    public var rollback: Bool?
    /// The embedded manifest's: whom this binary trusts to sign deployments (`updates.publicKeys`, base64), and whether it
    /// also adopts unsigned ones (a debug or preview build). A downloaded manifest's is never read.
    public var signing: Signing?
    public struct Signing: Decodable, Sendable { public var keys: [String]; public var unsigned: Bool }

    public typealias Web = NNWebIslandsManifest

    /// A route without its query and fragment.
    static func path(_ route: String) -> String { String(route.prefix { $0 != "?" && $0 != "#" }) }

    /// The files table the store finds the app bundle's own blobs in: its deployment files, and its pages stored as published.
    var embeddedFiles: [String: String] {
        (files ?? [:]).merging((prerenders ?? [:]).compactMap { path, blob in routes[path].flatMap { $0.hasSuffix(".rsc") ? ($0, blob) : nil } }) { a, _ in a }
    }
}

/// Client components rendered in web islands (WebIslands/), in a manifest.
public struct NNWebIslandsManifest: Decodable, Sendable {
    /// "idle": a page loads after launch; "lazy": with the first web island
    public let preload: String
    /// registry key → why it renders on the web ("use web", "config", "auto: <finding>")
    public let modules: [String: String]
    /// release: the route table's pages with a web island (compiler webManifest); nil: not known (dev, older bundles)
    public let pages: Set<String>?
    /// release: the native modules the page's code names (compiler webNativeModules); nil: any (dev, older bundles)
    public let native: Set<String>?

    /// Whether the island page may call `module` (NNWebIslandView's `module` message): one its code names, so a script
    /// that gets into a page whose islands never use SecureStore cannot read it (antigravity-security H4).
    public func allows(module: String) -> Bool { native?.contains(module) ?? true }
}

/// next-native.config.json `bench` (NNScreenMarks).
public struct NNBenchConfig: Decodable, Sendable {
    public struct Screen: Decodable, Sendable {
        public let key: String
        public let ready: Set<String>

        public init(from decoder: Decoder) throws {
            if let key = try? decoder.singleValueContainer().decode(String.self) {
                self.key = key
                ready = ["content"]
                return
            }
            enum K: String, CodingKey { case key, ready }
            let c = try decoder.container(keyedBy: K.self)
            key = try c.decode(String.self, forKey: .key)
            if let one = try? c.decode(String.self, forKey: .ready) { ready = [one] }
            else { ready = Set(try c.decodeIfPresent([String].self, forKey: .ready) ?? ["content"]) }
        }
    }
    public let screens: [String: Screen]?
    public let overlays: [String: String]?
}

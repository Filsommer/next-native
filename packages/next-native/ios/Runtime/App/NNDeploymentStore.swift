// OTA by deployment, the device's store and policy (SPEC §15–§6, §11). Foundation
// only: the macOS tests (ios/Tests/OTA) run it against the shared JSON vectors (src/compiler/test-fixtures/ota/).
//
// A deployment is one `next build` on the server, named by its key: the `x-nextjs-deployment-id` response header, else
// the payload's build id (`b`), Next's own rule. The app runs one deployment at a time (current): its islands, style
// table, module map, Server Action ids and routing. The binary's embedded bundle is the first one. A new deployment is
// prepared (manifest, missing blobs verified by their sha256 name, its initial route's static shell) and adopted only at
// a safe point (NNDeployments, App/NNDeployment.swift):
//
//   Application Support/next-native/ota/   (excluded from backups)
//     state.json          {current, pending, previous, binary, switchedAt, bad}
//     d/<key>.json        manifests (as published: /_next/static/nn/<key>/ios.json)
//     d/<key>.initial.rsc the static shell of the deployment's initial route (Next's `/_full` segment prefetch, the same
//                         bytes the embedded bundle has for its own): the first frame of a cold launch, offline too; its
//                         dynamic holes are filled from the server like the embedded shell's. Part of the deployment's
//                         files (a deployment without it is incomplete), stored only whole (`isShell`; a damaged one is
//                         deleted when read, so it is fetched again); empty when the deployment proved it has no static
//                         shell for the route
//     b/<sha>.<ext>       blobs (the whole sha256 in hex); a blob the app bundle has (embedded `files`) is never
//                         downloaded
//
// Integrity (NNOTASigning, compiler/ota-signing.ts): a release build adopts only a manifest signed (Ed25519) by a key
// its embedded manifest trusts, and never one signed earlier (`seq`) than a deployment it took; every blob is checked
// against the signed manifest's full sha256 of it.
//
// Preparing and eviction run on one serial queue (`queue`); a prepared key is pending (so kept) before the queue moves on.

import CryptoKit
import Foundation

/// The binary's side of the content contract (compiler/ota.ts `NN_ABI`, `NN_MIN_ABI`).
public enum NNRuntime {
    /// The op stream, `__nnHost`, the style table schema, builtins and module-map semantics this runtime implements.
    public static let abi = 1
    /// The oldest content ABI it still runs.
    public static let minContentAbi = 1
    /// CFBundleVersion: the binary's build number (update gate, `x-nn-runtime`), as written ("57", "1.2.3").
    public static let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
    /// CFBundleShortVersionString: the app's version (next-native.config.json `version`; next-native/platform `appVersion`).
    public static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
    /// The binary, for `state.binary`: CFBundleShortVersionString and CFBundleVersion (the App Store takes a build number
    /// again under a new version) and the embedded deployment's key (`launch` adds it): any other binary starts from its
    /// own embedded deployment.
    public static let binary = "\(version) (\(build))"
    /// `x-nn-runtime: ios/<abi>/<build>`, sent with every request to serverUrl (informational for the server).
    public static let header = "ios/\(abi)/\(build)"
    /// `X-Next-Native: ios; app=1.2.0; build=42; os=26.4`: the app on every request to its server (pages, Flight,
    /// prefetches, Server Actions, route handlers, images, OTA, web islands), read by `@next-native/core/platform/server`
    /// (`nativeRequestInfo`). The app's version and build and the OS's version, coarse device hints without an identifier
    /// (Android: NNRuntime.appHeader). docs/guides/web-and-app.md.
    private static let appIdentity: String = {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        let os = "\(v.majorVersion).\(v.minorVersion)" + (v.patchVersion > 0 ? ".\(v.patchVersion)" : "")
        return "ios; app=\(token(version)); build=\(token(build)); os=\(os)"
    }()
    // UIKit publishes a complete snapshot on main. Requests also read it on background queues.
    private static let deviceLock = NSLock()
    nonisolated(unsafe) private static var hints = ["kind": "unknown"]
    static var device: [String: String] {
        get { deviceLock.lock(); defer { deviceLock.unlock() }; return hints }
        set { deviceLock.lock(); hints = newValue; deviceLock.unlock() }
    }
    static let deviceChanged = Notification.Name("NNDeviceChanged")
    public static var appHeader: String {
        let d = device
        return appIdentity + ["kind", "model", "posture"].compactMap { key in
            d[key].map { "; \(key)=\($0)" }
        }.joined()
    }
    /// `<bundle id>/<version>`, the app in the User-Agent (NNWebPlatformIOS.userAgent) after `NextNative`.
    public static let userAgentToken = "\(token(Bundle.main.bundleIdentifier ?? "app"))/\(token(version))"
    /// A header-safe value: letters, digits and `.-_+` (Info.plist values are the CLI's, this keeps a hand-edited one
    /// from breaking the header's `;` / `=` grammar).
    static func token(_ s: String) -> String {
        String(s.unicodeScalars.filter { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || ".-_+".unicodeScalars.contains($0)) }.map(Character.init))
    }
    /// The headers every request to the app's server carries (SPEC §15, docs/guides/web-and-app.md).
    public static var serverHeaders: [String: String] { ["x-nn-runtime": header, "X-Next-Native": appHeader] }

    /// A deployment runs iff it supports this binary and this binary supports it.
    public static func runs(_ runtime: NNManifest.Runtime?) -> Bool {
        guard let runtime else { return true }
        return runtime.minAbi <= abi && minContentAbi <= runtime.abi
    }

    /// Whether a binary that reads `supported` (its embedded manifest's `nextSupported`) runs a deployment built with Next
    /// `version` (compiler/next-version.ts `readsNext`, Kotlin `NNABI.readsNext`): another minor's payloads and build
    /// output are formats it does not know. Not known on either side: yes; a prerelease only when listed exactly; a
    /// release when its minor ("16.5") is listed.
    public static func readsNext(_ version: String?, supported: [String]?) -> Bool {
        guard let supported, let version, !version.isEmpty else { return true }
        if supported.contains(version) { return true }
        if version.split(separator: "+", maxSplits: 1).first?.contains("-") == true { return false }
        let parts = version.split(whereSeparator: { $0 == "." || $0 == "-" || $0 == "+" })
        guard parts.count >= 2, let major = Int(parts[0]), let minor = Int(parts[1]) else { return true }
        return supported.contains("\(major).\(minor)")
    }
}

/// The persisted part of the policy (state.json).
public struct NNDeploymentState: Equatable, Sendable {
    /// The deployment the app runs; nil until the first launch (then the embedded one).
    public var current: String?
    /// Prepared, adopted at the next safe point.
    public var pending: String?
    /// What `current` replaced (kept for a crash revert and a quick rollback).
    public var previous: String?
    /// CFBundleVersion of the binary that wrote the state: a new binary starts from its own bundle.
    public var binary: String?
    /// Seconds since 1970 while armed, 0 between pending adoption and the first render.
    /// Only a crash record matching this arming's random attempt ID proves a failed start.
    public var attempt: String?
    public var switchedAt: Double? {
        didSet { if switchedAt == nil { attempt = nil } }
    }
    /// One entry per revert of a deployment (a strike): two strikes and it is not adopted again until the server's latest
    /// deployment moves on; a healthy cold launch on it clears its strikes (a switch in place that ran does not: a
    /// deployment that dies only in a cold launch's first render must still collect its second strike).
    public var bad: [String] = []
    /// Rollback protection: the newest `seq` (signing time) of a deployment this device took (prepared, or embedded by
    /// its binary); a manifest signed earlier is refused. Kept across binaries.
    public var seq: Double?
    /// True while a `"require-latest"` first launch has not yet completed a check (so killing the app on the retry
    /// screen still holds the next launch until a check completes). Omitted from JSON when false.
    public var firstLaunchPending: Bool = false

    public init(current: String? = nil, pending: String? = nil, previous: String? = nil, binary: String? = nil,
                switchedAt: Double? = nil, bad: [String] = [], seq: Double? = nil, firstLaunchPending: Bool = false) {
        self.current = current; self.pending = pending; self.previous = previous; self.binary = binary
        self.switchedAt = switchedAt; self.bad = bad; self.seq = seq; self.firstLaunchPending = firstLaunchPending
    }

    /// state.json's object (also the vectors' "state").
    public init(json o: [String: Any]) {
        self.init(current: o["current"] as? String, pending: o["pending"] as? String, previous: o["previous"] as? String,
                  binary: o["binary"] as? String, switchedAt: (o["switchedAt"] as? NSNumber)?.doubleValue, bad: o["bad"] as? [String] ?? [],
                  seq: (o["seq"] as? NSNumber)?.doubleValue, firstLaunchPending: (o["firstLaunchPending"] as? Bool) ?? false)
        attempt = o["attempt"] as? String
    }

    public var json: [String: Any] {
        var o: [String: Any] = ["bad": bad]
        o["current"] = current; o["pending"] = pending; o["previous"] = previous; o["binary"] = binary; o["switchedAt"] = switchedAt
        o["attempt"] = attempt
        o["seq"] = seq
        if firstLaunchPending { o["firstLaunchPending"] = true }
        return o
    }
}

/// The adoption rules (§5–§6), pure: the same steps run in the Swift and Kotlin tests from one set of JSON vectors.
public enum NNDeploymentPolicy {
    /// A cold launch, before anything is read from the store: "reset" (a new binary: its embedded deployment), "revert"
    /// (a recorded crash while armed: in a launch's first render or within 2 s of a first frame or a switch; back to the
    /// previous deployment, else the embedded one, and a strike), "pending" (a prepared deployment is applied, no network;
    /// armed when a foreground scene connects, so a launch without one, in the background, never counts), or "none".
    public static func launch(_ s: inout NNDeploymentState, binary: String, embedded: String, failedAttempt: String?) -> String {
        if s.binary != binary || s.current == nil {
            s = NNDeploymentState(current: embedded, binary: binary, seq: s.seq) // (rollback protection outlives the binary)
            return "reset"
        }
        if let at = s.switchedAt, at > 0, let current = s.current {
            let failed = failedAttempt != nil && failedAttempt == s.attempt
            s.switchedAt = nil
            if failed, let back = s.previous ?? (current != embedded ? embedded : nil) {
                s.bad.append(current)
                s.current = back
                s.previous = nil
                s.pending = nil
                return "revert"
            }
        }
        if let pending = s.pending {
            switchTo(&s, pending, now: 0, attempt: nil)
            return "pending"
        }
        return "none"
    }

    /// A completed static shell with no body content cannot paint. A client, a redirect,
    /// a stream or a styled element may have work to do even when it has no text.
    static func blankShell(_ page: NNRoutePayload) -> Bool {
        guard page.isComplete, page.isPartial != true, !page.isFallback, !page.awaitsReveal,
              page.needsRuntimeRequest != true else { return false }
        func empty(_ node: NNNode) -> Bool {
            switch node {
            case .text(let text): return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            case .element(let tag, _, _, let children) where tag == "html" || tag == "body" || tag == "nn-segment" || tag == "nn-vt":
                return children.allSatisfy(empty)
            case .element(let tag, _, _, _): return ["head", "title", "meta", "link", "style", "script"].contains(tag)
            case .suspense(_, let children): return children.allSatisfy(empty)
            default: return false
            }
        }
        return page.tree.allSatisfy(empty)
    }

    /// A foreground scene connects, before the first render: the crash guard is armed for a deployment adopted at this
    /// launch (`switchedAt` 0) and for every launch on one adopted over the air (the embedded deployment is the binary's
    /// own: nothing to go back to). Returns whether it armed.
    public static func arm(_ s: inout NNDeploymentState, embedded: String, now: Double, attempt: String) -> Bool {
        guard s.switchedAt == 0 || s.switchedAt == nil && s.current != nil && s.current != embedded else { return false }
        s.switchedAt = now
        s.attempt = attempt
        return true
    }

    /// After `launch`: the store lacks files of the current deployment (evicted, damaged). The last complete one runs
    /// instead: previous, else the embedded one (always complete). Returns whether it fell back.
    public static func fallback(_ s: inout NNDeploymentState, embedded: String, complete: (String) -> Bool) -> Bool {
        guard let current = s.current, current != embedded, !complete(current) else { return false }
        s.current = s.previous.flatMap { $0 == embedded || complete($0) ? $0 : nil } ?? embedded
        s.previous = nil
        s.pending = nil
        s.switchedAt = nil
        return true
    }

    /// What to do with the key the latest check answered: "same", "bad" (reverted twice), "incompatible" (this binary
    /// cannot run it: stay, the update gate decides), "prepared" (already pending), or "prepare". Strikes against other
    /// deployments are dropped: the server moved on. "same" drops a pending one too: the server withdrew it.
    public static func latest(_ s: inout NNDeploymentState, key: String, runs: Bool) -> String {
        s.bad.removeAll { $0 != key }
        if key == s.current { s.pending = nil; return "same" }
        if s.bad.count >= 2 { return "bad" }
        if !runs { return "incompatible" }
        if key == s.pending { return "prepared" }
        return "prepare"
    }

    /// A second prepare can finish on the store queue before this switch runs on main.
    /// Keep its pending key for the next launch, even offline.
    public static func switchTo(_ s: inout NNDeploymentState, _ key: String, now: Double, attempt: String?) {
        guard key != s.current else { s.pending = nil; return }
        s.previous = s.current
        s.current = key
        if s.pending == key { s.pending = nil }
        s.switchedAt = now
        s.attempt = attempt
    }

    /// The deployment ran 2 s after a first frame or a switch (or the app left the foreground): a later launch keeps it.
    /// `launch`: it was a cold launch on it (armed when its scene connected), which clears its strikes.
    public static func healthy(_ s: inout NNDeploymentState, launch: Bool) {
        s.switchedAt = nil
        if launch { s.bad.removeAll { $0 == s.current } }
    }

    /// The one safe point (Q17, design §6.1): whether the screen may change deployment in place by itself `now`. Every
    /// automatic switch in place asks it (`NNDeployments.switchNow`): the latest check, a payload another deployment
    /// rendered, a Server Action the server does not know, a resume. Only the launch or resume window: within
    /// `windowSeconds` of its start (nil: no first frame yet), before the user's first input and with nothing presented
    /// over the screen (`presenting`: a sheet, a menu, a dialog, a share sheet). After the first input nothing switches by
    /// itself: the deployment waits, pending, for the next cold launch (which adopts it before its first frame) or resume
    /// window, or for the user's Reload.
    public static func safePoint(now: Double, windowStart: Double?, firstInput: Double?, presenting: Bool, windowSeconds: Double = 2) -> Bool {
        firstInput == nil && !presenting && now - (windowStart ?? now) <= windowSeconds
    }

    /// A return from the background checks again after this long (`updates.resumeMinutes`, default 30). The caller
    /// measures the time with a clock that runs while the device sleeps.
    public static func checksOnResume(backgroundSeconds: Double, resumeMinutes: Double?) -> Bool {
        backgroundSeconds > (resumeMinutes ?? 30) * 60
    }

    /// Whether a cold launch holds the native splash for the first launch's check (docs/guides/updates.md "just
    /// installed"): the first launch of a new binary (`outcome` "reset": a fresh install or a store update) or a
    /// `"require-latest"` launch whose earlier attempt never got an answer (`firstLaunchPending`); with a server, not a
    /// bench launch, not `"embedded"`, and `updates.firstLaunchTimeout` not 0 (0: never wait).
    public static func holdsFirstLaunch(outcome: String, firstLaunch: String?, firstLaunchPending: Bool,
                                        hasServer: Bool, bench: Bool, timeoutMs: Double? = nil) -> Bool {
        guard hasServer, !bench, firstLaunch != "embedded", timeoutMs != 0 else { return false }
        return outcome == "reset" || (firstLaunch == "require-latest" && firstLaunchPending)
    }

    /// The hold's deadline in seconds from its start: `updates.firstLaunchTimeout` ms, default 1 500 (the check and
    /// the download together).
    public static func firstLaunchWait(timeoutMs: Double?) -> Double { max(timeoutMs ?? 1500, 0) / 1000 }

    /// What a first-launch splash hold does when it finishes (`reason`: "same" | "adopted" | "bad" | "incompatible" |
    /// "unreachable" | "unknown" | "failed" | "timeout" (the hold's deadline) | "cap" (the splash's 30 s cap); `working`:
    /// the launch check or a prepare still runs):
    ///   "reveal"  dismiss the splash and show the app (embedded or newly adopted)
    ///   "retry"   keep the embedded bundle hidden and show the "Connect to the internet" retry card
    ///   "wait"    require-latest, still working at the deadline or the cap: the splash (spinner) or the busy card stays
    ///             (a slow but working network never gets the card, and the cap never uncovers the embedded UI)
    public static func firstLaunchEnd(mode: String?, reason: String, working: Bool = false) -> String {
        if reason == "same" || reason == "adopted" || reason == "bad" || reason == "incompatible" { return "reveal" }
        guard mode == "require-latest" else { return "reveal" }
        return working && (reason == "timeout" || reason == "cap") ? "wait" : "retry"
    }

    /// An app running a deployment built at `builtAt` (ms, the manifest's `builtAt`; 0 without one) must update to a
    /// deployment whose `updates.requiredBefore` is later.
    public static func required(requiredBefore: Double?, builtAt: Double) -> Bool {
        requiredBefore.map { $0 > builtAt } ?? false
    }

    /// What a prepared deployment does when nothing forces the switch (skew-lab-decisions §1.3; the twins share it):
    ///   "switch"    the safe point (`safe`: `safePoint` with held input counted); a deferring screen holds it, a
    ///               required update not
    ///   "g2"        the session's deployment is gone (`waiting`: the page on top waits for a navigation's answer it
    ///               cannot render) and nothing holds the user's work (input, a presentation, a deferring screen): the
    ///               tapped page opens from the new deployment at once
    ///   "required"  the blocking "Update required" card
    ///   "g1"        gone with work held, or a Server Action's answer (input in flight): "Update to continue"
    ///   "pending"   it waits for a launch, a resume window or the user (main's banner where the server answered)
    public static func arrival(safe: Bool, deferred: Bool, required: Bool, waiting: Bool, action: Bool, holdsInput: Bool,
                               presenting: Bool) -> String {
        if safe && (!deferred || required) { return "switch" }
        if waiting && !action && !holdsInput && !presenting && !deferred { return "g2" }
        if required { return "required" }
        return waiting || action ? "g1" : "pending"
    }

    /// `Updates.state` (skew-lab-decisions §1.2): the strongest that holds, store > required > ready > downloading >
    /// none; `required` is the reason ("required", "gone") when one holds.
    public static func updateState(store: Bool, required: String?, pending: Bool, downloading: Bool) -> (state: String, reason: String?) {
        if store { return ("store", nil) }
        if let required { return ("required", required) }
        return (pending ? "ready" : downloading ? "downloading" : "none", nil)
    }

    /// The update gate (§11.3): blocks only when the store confirms a newer binary, and then when this build is below
    /// `minimumBuild`, the latest deployment cannot run on it, or this device has known about the newer binary for longer
    /// than `graceWeeks` (`seenDays`: since its first lookup that found it, as Play's `clientVersionStalenessDays`).
    public static func blocks(storeHasNewer: Bool, build: String, minimumBuild: String?, latestRuns: Bool, seenDays: Double?,
                              graceWeeks: Double?) -> Bool {
        guard storeHasNewer else { return false }
        if let minimumBuild, compare(build, minimumBuild) == .orderedAscending { return true }
        if !latestRuns { return true }
        if let seenDays, seenDays > (graceWeeks ?? 8) * 7 { return true }
        return false
    }

    /// The deployment a server payload names (SPEC §15.1), by Next's rule (its router's `fetchServerResponse`): the
    /// response's `x-nextjs-deployment-id`, else the payload's build id `b`. Where deployments have ids (`pinnable`: the
    /// running deployment's host), `b` is one build id every deployment shares, so a response without the header names
    /// none (Next omits it on Server Action responses and on the 404 of a path no route matches): nil. Next 16.4 writes
    /// no `b` with a deployment id but puts it on the payload's asset URLs (`deploymentId`, `?dpl=`): that names it where
    /// no header comes (a static export's host: every payload named none, none rendered; client-only-apps fix).
    public static func payloadDeployment(header: String?, buildId: String?, deploymentId: String?, pinnable: Bool) -> String? {
        header ?? deploymentId ?? (pinnable ? nil : buildId)
    }

    /// Keys whose files the store keeps (eviction drops the rest).
    public static func kept(_ s: NNDeploymentState) -> Set<String> {
        Set([s.current, s.pending, s.previous].compactMap { $0 })
    }

    /// Q20 on the adopted path: the embedded deployment's prerendered pages that deployment `d` renders as built: pages
    /// whose client files are the same in both (`sameClient`); `all`: every client file is (a prerender of no known
    /// page: the 404 page). The others are not shown: their route's loading state, then the server's page (SPEC §15.3).
    public static func prerenders(embedded e: NNManifest, deployment d: NNManifest) -> (pages: Set<String>, all: Bool) {
        (Set((e.routing?.pages ?? []).map(\.page).filter { sameClient($0, e, d) }), sameClient(nil, e, d))
    }

    /// The screen of `page` (a route table pattern; nil: no known page) that deployment `a` rendered runs as built on
    /// deployment `b`'s client files: both have the same hash for it (compiler/ota.ts `clientHashes`: the chunks of the
    /// client modules the page and its layouts render and all they require, the runtime, the style table, fonts). A
    /// manifest without hashes (another compiler) never does.
    public static func sameClient(_ page: String?, _ a: NNManifest, _ b: NNManifest) -> Bool {
        let key = page ?? "*"
        return a.client?[key] != nil && a.client?[key] == b.client?[key]
    }

    /// A history entry's screen runs as built on deployment `b`: the page at `path` in `a`'s route table (a modal route's
    /// entry: the page under it) and the intercepting routes shown over it (`modals`, their pages: `/gallery/(.)photos/[id]`;
    /// each has its own hash) are all the same client in both. A manifest without a modal's hash (a compiler before
    /// 2026-10-19) never matches it.
    public static func sameScreen(path: String, modals: [String], _ a: NNManifest, _ b: NNManifest, table: NNRouteTable?) -> Bool {
        sameClient(table?.match(path)?.page.page, a, b) && modals.allSatisfy { sameClient($0, a, b) }
    }

    /// A modal route's entry (`route`, intercepted by `interception` from the page whose path is `nextUrl`: the `Next-Url`
    /// it reloads with) is still one on the deployment whose route table is `table`: the same intercepting route catches
    /// it there, into the same slot. Else (the route removed, moved to another page or slot) it is shown again as its
    /// URL's full page, as the server answers it (NNRouter.showFullPage, SPEC §15.7).
    public static func keepsInterception(_ interception: NNRouteTable.Interception, route: String, nextUrl: String, table: NNRouteTable?) -> Bool {
        table?.intercept(route, nextUrl: nextUrl) == interception
    }

    /// The store's newer binary can be installed here: it runs on this OS version (the lookup's `minimumOsVersion`;
    /// unknown: yes). One that cannot is no newer binary for the update gate, which never blocks for it (§11.3).
    public static func installable(minimumOs: String?, os: String) -> Bool {
        guard let minimumOs else { return true }
        return compare(os, minimumOs) != .orderedAscending
    }

    /// Apple's order of version strings (CFBundleShortVersionString, CFBundleVersion, the store's `version` and
    /// `minimumOsVersion`, iOS versions): period-separated integers compared left to right, a missing one counting as zero
    /// ("0.1.0" is "0.1"; "1.10" is after "1.9"; "1.2.3" before "50"); a part's leading digits are its number. Every
    /// version the update gate compares goes through it (a "newer" store version that is the same one locks users out).
    public static func compare(_ a: String, _ b: String) -> ComparisonResult {
        let parts = { (s: String) in s.split(separator: ".", omittingEmptySubsequences: false).map { Int($0.prefix { $0.isASCII && $0.isNumber }) ?? 0 } }
        var x = parts(a), y = parts(b)
        while x.count < y.count { x.append(0) }
        while y.count < x.count { y.append(0) }
        return x == y ? .orderedSame : x.lexicographicallyPrecedes(y) ? .orderedAscending : .orderedDescending
    }
}

/// The files on disk. Thread-safe for reads; preparing and eviction run on `queue`.
/// OTA integrity (compiler/ota-signing.ts; Kotlin twin ota/NNOTASigning.kt, the same vectors): a published manifest
/// is its JSON payload with `,"signature":[{"key":<id>,"sig":<base64>},…]` spliced before the closing brace; each
/// signature is Ed25519 over `prefix + payload`, and the manifest is read from the payload that verified.
public enum NNOTASigning {
    static let prefix = Data("next-native ota manifest v1\n".utf8)
    static let splice = Data(",\"signature\":[".utf8)

    /// What a binary trusts: the embedded manifest's `signing` (keys by id), and whether it also adopts unsigned
    /// deployments (a debug or preview build). `none`: no key, signed deployments only (adopts nothing).
    public struct Trust: Sendable {
        public let keys: [String: Data]
        public let unsigned: Bool
        public init(keys: [String], unsigned: Bool) {
            var byId: [String: Data] = [:]
            for k in keys { if let raw = Data(base64Encoded: k), raw.count == 32 { byId[NNOTASigning.keyId(raw)] = raw } }
            self.keys = byId
            self.unsigned = unsigned
        }
        public init(_ signing: NNManifest.Signing?) { self.init(keys: signing?.keys ?? [], unsigned: signing?.unsigned ?? false) }
    }

    /// A public key's id: sha256(raw key)[0:8] in hex.
    static func keyId(_ raw: Data) -> String { SHA256.hash(data: raw).prefix(8).map { String(format: "%02x", $0) }.joined() }

    /// A manifest file's payload and signatures; no signatures: unsigned (the payload is the file).
    static func split(_ data: Data) -> (payload: Data, signatures: [(key: String, sig: Data)]) {
        guard data.count > splice.count + 2, data.suffix(2) == Data("]}".utf8),
              let at = data.range(of: splice, options: .backwards)?.lowerBound,
              let list = try? JSONSerialization.jsonObject(with: data[(at + splice.count - 1)..<(data.endIndex - 1)]) as? [[String: Any]]
        else { return (data, []) }
        let sigs = list.compactMap { o -> (String, Data)? in
            guard let key = o["key"] as? String, let sig = (o["sig"] as? String).flatMap({ Data(base64Encoded: $0) }) else { return nil }
            return (key, sig)
        }
        return (data[data.startIndex..<at] + Data("}".utf8), sigs)
    }

    /// Whether one of the trusted keys signed `payload`.
    static func verified(_ payload: Data, _ signatures: [(key: String, sig: Data)], trust: Trust) -> Bool {
        let message = prefix + payload
        return signatures.contains { s in
            guard let raw = trust.keys[s.key], let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw) else { return false }
            return key.isValidSignature(s.sig, for: message)
        }
    }

    /// A downloaded manifest file of deployment `key` for this platform: the manifest and "ok", or why it is refused:
    /// "unsigned" (no signature, and this build adopts signed deployments only), "signature" (no trusted key signed
    /// these bytes: tampered, or another key), "invalid" (it does not describe `key` on this platform), "older" (signed
    /// before the newest deployment this device took: `floor`, rollback protection). A build that adopts unsigned
    /// deployments checks neither signatures nor age.
    public static func check(_ data: Data, key: String, platform: String, trust: Trust, floor: Double?) -> (manifest: NNManifest?, outcome: String) {
        let (payload, signatures) = split(data)
        if !trust.unsigned {
            if signatures.isEmpty { return (nil, "unsigned") }
            if !verified(payload, signatures, trust: trust) { return (nil, "signature") }
        }
        guard let m = NNOTAStore.manifest(payload, key: key), m.platform == nil || m.platform == platform else { return (nil, "invalid") }
        if !trust.unsigned, let floor, (m.seq ?? 0) < floor { return (nil, "older") }
        return (m, "ok")
    }

    /// Why deployment `key` was refused (`check`'s outcome), for the log and the error page (NNServerHints).
    static func refusal(_ key: String, _ outcome: String) -> String {
        switch outcome {
        case "unsigned": return "\(key) is not signed, and this release build adopts only deployments signed with its key (set NN_OTA_SIGNING_KEY where the server builds)"
        case "signature": return "\(key) is not signed with a key this app trusts (its manifest was changed, or signed with another key)"
        case "older": return "\(key) is older than the deployment this app runs (rollback protection; a deliberate rollback is signed again: next-native ota sign --rollback)"
        default: return "manifest of \(key) does not describe it"
        }
    }
}

public final class NNOTAStore: @unchecked Sendable {
    public let dir: URL
    /// The embedded bundle's key and its files by blob name (a later deployment's blob the app bundle has).
    public let embeddedKey: String
    /// Serial: a prepare and an eviction never overlap.
    public let queue = DispatchQueue(label: "next-native.ota", qos: .utility)
    /// Whom this binary trusts to sign the deployments it adopts (NNOTASigning).
    public let trust: NNOTASigning.Trust
    /// The embedded deployment's `seq` (`build --server-deployment` embeds a signed one; a build of local code has none: 0).
    public let embeddedSeq: Double
    /// The Next releases this binary reads (the embedded manifest's `nextSupported`; nil: any).
    public let nextSupported: [String]?
    private let embeddedRoutes: [String: String]
    private let embeddedRoot: URL
    /// blob name → its path in the app bundle (URLs made on lookup: building 80 at launch costs file system calls)
    private let embeddedBlobs: [String: String]
    private let lock = NSLock()
    private var _state: NNDeploymentState
    private var embeddedForLaunch = false
    private var manifests: [String: NNManifest] = [:]
    /// Downloaded blobs whose content matched their name in this process (`data`).
    private var verified: Set<String> = []

    public init(dir: URL, embeddedRoot: URL, embeddedKey: String, embeddedFiles: [String: String], trust: NNOTASigning.Trust,
                embeddedSeq: Double? = nil, nextSupported: [String]? = nil, embeddedRoutes: [String: String] = [:]) {
        self.dir = dir
        self.trust = trust
        self.embeddedSeq = embeddedSeq ?? 0
        self.nextSupported = nextSupported
        self.embeddedKey = embeddedKey
        self.embeddedRoot = embeddedRoot
        self.embeddedRoutes = embeddedRoutes
        var blobs: [String: String] = [:]
        for (path, blob) in embeddedFiles { blobs[blob] = path }
        embeddedBlobs = blobs
        let saved = (try? Data(contentsOf: dir.appendingPathComponent("state.json"))).flatMap { try? JSONSerialization.jsonObject(with: $0) }
        _state = (saved as? [String: Any]).map(NNDeploymentState.init(json:)) ?? NNDeploymentState()
    }

    public var state: NNDeploymentState {
        get { lock.lock(); defer { lock.unlock() }; return _state }
        set { update { $0 = newValue } }
    }

    /// The guard failed. Keep the on-disk deployment and its files for a fresh attempt.
    /// Even a subsequent check or prepare must not save this process's temporary choice.
    func runEmbeddedForLaunch() {
        lock.withLock {
            embeddedForLaunch = true
            _state.current = embeddedKey
            _state.pending = nil
            _state.switchedAt = nil
        }
    }

    /// Changes the state and writes state.json, atomically with respect to other threads' changes (main and `queue`).
    /// `change` must not call the store. Returns whether state.json holds the result (false: it changed but could not
    /// be written, a full disk; the change holds in memory only).
    @discardableResult
    public func update(_ change: (inout NNDeploymentState) -> Void) -> Bool {
        lock.lock()
        let before = _state
        change(&_state)
        let saved = !embeddedForLaunch && (_state == before || save())
        lock.unlock()
        return saved
    }

    @inline(never) private func save() -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: _state.json, options: .sortedKeys) else { return false }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return (try? data.write(to: dir.appendingPathComponent("state.json"), options: .atomic)) != nil
    }

    // MARK: - Reading

    /// A deployment's manifest from the store (nil for the embedded key: the app bundle has its own).
    public func manifest(_ key: String) -> NNManifest? {
        lock.lock()
        if let hit = manifests[key] { lock.unlock(); return hit }
        lock.unlock()
        guard Self.isValidKey(key), let data = try? Data(contentsOf: dir.appendingPathComponent("d/\(key).json")),
              let m = Self.manifest(data, key: key) else { return nil }
        lock.lock(); manifests[key] = m; lock.unlock()
        return m
    }

    /// A published manifest (from the network or the store; its payload when signed) that describes deployment `key`: a
    /// release manifest whose file paths are relative, whose blob names are well formed, and whose style table, module
    /// map and islands.js are among its files. Not its signature: `NNOTASigning.check` (prepare) decides that.
    static func manifest(_ data: Data, key: String) -> NNManifest? {
        guard let m = try? JSONDecoder().decode(NNManifest.self, from: NNOTASigning.split(data).payload), m.mode == "release", m.deployment == key, isValidKey(key),
              let files = m.files, files.allSatisfy({ path, blob in !path.hasPrefix("/") && !path.split(separator: "/").contains("..") && isValidBlob(blob) }),
              files[m.styles] != nil, files[m.moduleMap] != nil, m.islands.map({ files[$0] != nil }) ?? true,
              m.prerenders?.values.allSatisfy(isValidBlob) ?? true
        else { return nil }
        return m
    }

    /// Keys come from the network: a deployment id or build id.
    public static func isValidKey(_ key: String) -> Bool {
        (1...64).contains(key.utf8.count) && key.utf8.allSatisfy { c in
            (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c == 45 || c == 95
        }
    }

    /// `<64 lower-case hex: the whole sha256>[.<alphanumerics>]`
    static func isValidBlob(_ name: String) -> Bool {
        let parts = name.split(separator: ".", maxSplits: 1)
        return parts.count >= 1 && parts[0].utf8.count == 64 && parts[0].utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
            && (parts.count == 1 || parts[1].utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) })
    }

    /// The file of a blob: downloaded, or the app bundle's own copy.
    public func blob(_ name: String) -> URL? {
        if let path = embeddedBlobs[name] { return embeddedRoot.appendingPathComponent(path, isDirectory: false) }
        let local = dir.appendingPathComponent("b/" + name, isDirectory: false)
        return FileManager.default.fileExists(atPath: local.path) ? local : nil
    }

    /// A downloaded blob's content, checked against its name once per process (the app bundle's copy as it is: signed).
    /// One damaged on disk is deleted, so its deployment is incomplete: a launch falls back to the last complete one,
    /// and the next prepare fetches it again. Nil then, and when it is missing or cannot be read (kept).
    public func data(_ name: String) -> Data? {
        guard let url = blob(name), let data = try? Data(contentsOf: url, options: .alwaysMapped) else { return nil }
        guard embeddedBlobs[name] == nil, !isVerified(name) else { return data }
        guard Self.matches(name, data) else { try? FileManager.default.removeItem(at: url); return nil }
        lock.lock(); verified.insert(name); lock.unlock()
        return data
    }

    /// The file of a blob read through its URL (islands.js and its chunks, fonts, the web islands page), checked as `data`.
    public func verifiedBlob(_ name: String) -> URL? {
        embeddedBlobs[name] != nil || isVerified(name) ? blob(name) : data(name).flatMap { _ in blob(name) }
    }

    private func isVerified(_ name: String) -> Bool { lock.lock(); defer { lock.unlock() }; return verified.contains(name) }

    /// Every file of the deployment is on the device.
    public func isComplete(_ m: NNManifest) -> Bool { m.files?.values.allSatisfy { blob($0) != nil } == true }

    /// Deletes the downloaded blobs whose content no longer matches their name (damaged on disk): deployment `m`'s, or
    /// every stored one (after a launch's first frame). Their deployments are incomplete, so a launch falls back and the
    /// next prepare fetches them again. Returns how many.
    @discardableResult
    public func discardDamaged(_ m: NNManifest? = nil) -> Int {
        let names = m.map { Set($0.files?.values.map { $0 } ?? []) }
            ?? Set((try? FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("b").path)) ?? [])
        var damaged = 0
        for name in names where embeddedBlobs[name] == nil {
            let url = dir.appendingPathComponent("b/" + name, isDirectory: false)
            guard let data = try? Data(contentsOf: url, options: .alwaysMapped), !Self.matches(name, data) else { continue }
            try? FileManager.default.removeItem(at: url)
            damaged += 1
        }
        return damaged
    }

    /// A blob's name without its extension: its sha256, 64 hex digits.
    static func hashName(_ data: Data) -> String {
        SHA256.hash(data: data).map { String($0 >> 4, radix: 16) + String($0 & 15, radix: 16) }.joined()
    }

    /// The blob named `name` has this content: its name is the content's whole sha256 (and an extension).
    static func matches(_ name: String, _ data: Data) -> Bool {
        let hash = hashName(data)
        return name == hash || name.hasPrefix(hash + ".")
    }

    /// The stored manifest of `key` is one this binary adopts now (`NNOTASigning.check` against the version floor): a
    /// deployment whose files are all here is taken again without a prepare only then (a rollback the device was not
    /// told of is refused, and one signed again is fetched again). The embedded deployment too, as a server's answer: the
    /// binary's own code, but a rollback like any other once the device took a newer one (its `embeddedSeq`, else a
    /// manifest of it signed again: `prepare`). A launch's crash-guard revert and fallback to it do not ask
    /// (NNDeploymentPolicy).
    public func admits(_ key: String) -> Bool {
        key == embeddedKey && (trust.unsigned || embeddedSeq >= state.seq ?? 0) || (try? Data(contentsOf: dir.appendingPathComponent("d/\(key).json"))).map {
            NNOTASigning.check($0, key: key, platform: "ios", trust: trust, floor: state.seq).outcome == "ok"
        } == true
    }

    /// `key` can run now: the embedded deployment, or a stored one this binary runs with every file on the device, its
    /// initial shell included.
    @inline(never) public func runs(_ key: String) -> Bool {
        key == embeddedKey || manifest(key).map { readable($0) && isComplete($0) && hasShell(key) } == true
    }

    /// This binary can run `m`'s content: its runtime ABI and its Next (one this binary does not read is never adopted).
    public func readable(_ m: NNManifest) -> Bool {
        NNRuntime.runs(m.runtime) && NNRuntime.readsNext(m.next, supported: nextSupported)
    }

    /// The static shell of `key`'s initial route; nil when it is not on the device or Next has none (an empty file).
    public func initialPayload(_ key: String) -> Data? {
        (try? Data(contentsOf: shell(key), options: .alwaysMapped)).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// `key`'s initial shell is on the device, empty or whole (its rows, not their JSON: µs at a launch). A damaged one
    /// is deleted: the deployment is incomplete (a launch falls back) until a prepare fetches it again.
    private func hasShell(_ key: String) -> Bool {
        guard let data = try? Data(contentsOf: shell(key), options: .alwaysMapped) else { return false }
        if data.isEmpty || Self.isShell(data, deep: false) { return true }
        discardShell(key)
        return false
    }

    /// Deletes `key`'s initial shell (damaged: a launch could not parse it): the deployment is incomplete until a prepare
    /// fetches it again. Returns whether there was one.
    @discardableResult
    public func discardShell(_ key: String) -> Bool {
        (try? FileManager.default.removeItem(at: shell(key))) != nil
    }

    private func shell(_ key: String) -> URL { dir.appendingPathComponent("d/\(key).initial.rsc") }

    /// A whole Flight payload with a route at row 0, as a stored initial shell must be: every row whole (the body ends
    /// on a row boundary: a response cut short, also one that ended cleanly, does not), row 0 a model row (`deep`: a
    /// JSON object, and every JSON row, `I` and `E` rows too, parses). Next's static shell has no end marker and its
    /// holes are rows it never sends, so a body cut exactly at a row boundary is not caught: it shows more holes, which
    /// the server fills online.
    static func isShell(_ data: Data, deep: Bool) -> Bool {
        let bytes = [UInt8](data)
        var tokenizer = FlightTokenizer()
        var end = bytes.first == UInt8(ascii: "#") || bytes.first == UInt8(ascii: "~") ? 1 : 0
        var root = false, valid = true
        tokenizer.feed(bytes) { row in
            let fixed = row.tag == UInt8(ascii: "T") || FlightTokenizer.isBinary(row.tag)
            end = row.offset + row.body.count + (fixed ? 0 : 1)
            guard valid, row.tag == 0 || row.tag == UInt8(ascii: "I") || row.tag == UInt8(ascii: "E") else { return }
            if row.id == 0, row.tag == 0 {
                guard deep else { root = !row.body.isEmpty; return }
                if case .object? = try? FlightJSONReader.parse(row.body, revive: false) { root = true } else { valid = false }
            } else if deep, !row.body.isEmpty, (try? FlightJSONReader.parse(row.body, revive: false)) == nil {
                valid = false
            }
        }
        return valid && root && end == bytes.count
    }

    // MARK: - Preparing

    public struct Prepared: Sendable {
        public let manifestBytes: Int
        public let blobs: Int
        public let blobBytes: Int
        public let initialBytes: Int
    }

    public struct Failure: LocalizedError {
        public let message: String
        /// Refused for integrity (NNOTASigning, a blob whose content is not its name): the error page names why.
        public var refused = false
        public var errorDescription: String? { message }
    }

    /// Next's `_rsc` value for a `/_full` segment prefetch (`computeCacheBustingSearchParam("1", "/_full")`: sha256 of
    /// "1,/_full,0,0", 12 bytes, base64url; the tests recompute it).
    static let fullSegmentRSC = "xhdorIanPcIpYSsE"

    /// Downloads what `key` needs from `origin` (its manifest, the blobs the device lacks, each checked against its
    /// name; its initial route's static shell, pinned) and returns once every file is on disk. Run it on `queue` (it
    /// blocks), and make `key` pending there before anything else runs on it (an eviction keeps only kept keys).
    /// Throws on anything else (offline, a 404 because the deployment is gone, a hash mismatch, a binary it does not run
    /// on, a shell request that failed or was not whole): nothing is adopted then, and files already downloaded stay for the next attempt,
    /// which fetches only what is missing. OTA requests go to `origin`
    /// only, on paths built here, never redirected (`session`'s delegate refuses redirects). A blob is written into `tmp/`
    /// and moved into place; a write that fails (a full disk) deletes its partial file, and `tmp/` is emptied first (a
    /// prepare runs alone on `queue`: nothing there is in use), so failed attempts never pile up partial files.
    public func prepare(_ key: String, origin: URL, pinnable: Bool, session: URLSession) throws -> Prepared {
        guard Self.isValidKey(key) else { throw Failure(message: "invalid deployment key") }
        let fm = FileManager.default
        try? fm.removeItem(at: dir.appendingPathComponent("tmp"))
        for sub in ["d", "b", "tmp"] { try fm.createDirectory(at: dir.appendingPathComponent(sub), withIntermediateDirectories: true) }
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        var root = dir
        try? root.setResourceValues(excluded)

        let dpl = pinnable ? "?dpl=\(key)" : ""
        var manifestBytes = 0
        // signed by a trusted key and not older than what this device took (NNOTASigning); a stored one that no longer
        // is (an older deployment, the floor moved) is asked again: it may have been signed again for a rollback (past
        // a cache in front of the host: a query of its own)
        if !admits(key) {
            let stored = manifest(key) != nil || key == embeddedKey // (the embedded one's original is cached as immutable)
            let query = stored ? (dpl.isEmpty ? "?" : dpl + "&") + "_nns=\(Int(Date().timeIntervalSince1970))" : dpl
            let (data, _) = try Self.get(Self.url(origin, Self.assetPath("/_next/static/nn/\(key)/ios.json") + query), session: session)
            let (checked, outcome) = NNOTASigning.check(data, key: key, platform: "ios", trust: trust, floor: state.seq)
            guard let checked else { throw Failure(message: NNOTASigning.refusal(key, outcome), refused: outcome != "invalid") }
            try data.write(to: dir.appendingPathComponent("d/\(key).json"), options: .atomic)
            lock.lock(); manifests[key] = checked; lock.unlock()
            manifestBytes = data.count
        }
        // the embedded deployment (signed again for a rollback): its files and pages are the app bundle's own
        if key == embeddedKey { return Prepared(manifestBytes: manifestBytes, blobs: 0, blobBytes: 0, initialBytes: 0) }
        guard let m = manifest(key) else { throw Failure(message: "manifest of \(key) unreadable") }
        guard NNRuntime.runs(m.runtime) else { throw Failure(message: "\(key) needs another native runtime") }
        // (the same rule as an ABI: the update gate may block, the app keeps its content)
        guard readable(m) else { throw Failure(message: "\(key) is built with Next \(m.next ?? "?"), which needs another native runtime") }

        let missing = Array(Set((m.files ?? [:]).values.filter { blob($0) == nil })).sorted()
        let (blobBytes, failure) = download(missing, origin: origin, dpl: dpl, session: session)
        if let failure { throw failure }

        // The first frame of a cold launch on this deployment, offline too: the initial route's static shell, as Next
        // serves it from the build's prerender (`x-nextjs-postponed: 2`; never a render of this request, which has no
        // cookies), stored only whole (`initialShell`).
        var initialBytes = 0
        if !hasShell(key) {
            let route = String(m.initialRoute.prefix { $0 != "?" && $0 != "#" })
            // a static export's host (next.config `output: 'export'`): the route's `.txt` file, the whole page (a static
            // host answers `?_rsc` with the HTML: no deployment of an export was ever adopted, client-only-apps). The
            // deployment's own manifest says so (compiler/ota.ts): an export app moved to a Next server is not one
            let export = m.staticExport, page = export == nil && Self.pageShell(m)
            var request = Self.request(try Self.url(origin, export.map { Self.exportShellPath(route, export: $0, key: key) }
                ?? NNBasePath.server(route) + (page ? Self.pageShellQuery(key) : Self.shellQuery(key))))
            if export == nil {
                for (name, value) in page ? ["RSC": "1"] : ["RSC": "1", "Next-Router-Prefetch": "1", "Next-Router-Segment-Prefetch": "/_full"] {
                    request.setValue(value, forHTTPHeaderField: name)
                }
            }
            if pinnable { request.setValue(key, forHTTPHeaderField: "x-deployment-id") }
            let (data, http) = try Self.send(request, session: session)
            let shellData = try Self.initialShell(key, data: data, status: http.statusCode, export: export != nil, page: page) { http.value(forHTTPHeaderField: $0) }
            try shellData.write(to: shell(key), options: .atomic)
            initialBytes = shellData.count
        }
        guard isComplete(m) else { throw Failure(message: "\(key): files missing after preparing") }
        return Prepared(manifestBytes: manifestBytes, blobs: missing.count, blobBytes: blobBytes, initialBytes: initialBytes)
    }

    /// Blobs the device lacks, several at a time (each request blocks its thread), each checked against its name. Returns
    /// their bytes and the first failure (every name is asked; the failed ones stay for the next attempt).
    private func download(_ names: [String], origin: URL, dpl: String, session: URLSession) -> (bytes: Int, failure: Error?) {
        let lock = NSLock()
        var bytes = 0, failure: Error?
        DispatchQueue.concurrentPerform(iterations: names.count) { i in
            do {
                let name = names[i]
                let (data, _) = try Self.get(Self.url(origin, Self.assetPath("/_next/static/nn/b/\(name)") + dpl), session: session)
                guard Self.matches(name, data) else { throw Failure(message: "blob \(name): content does not match its sha256 (changed on the way)", refused: true) }
                try storeBlob(name, data)
                lock.lock(); bytes += data.count; lock.unlock()
            } catch {
                lock.lock(); failure = failure ?? error; lock.unlock()
            }
        }
        return (bytes, failure)
    }

    private func storeBlob(_ name: String, _ data: Data) throws {
        let fm = FileManager.default
        let tmp = dir.appendingPathComponent("tmp/\(name).\(UUID().uuidString)"), dest = dir.appendingPathComponent("b/\(name)")
        do { try data.write(to: tmp) } catch { try? fm.removeItem(at: tmp); throw error } // ENOSPC leaves a partial file
        do { try fm.moveItem(at: tmp, to: dest) } catch {
            try? fm.removeItem(at: tmp)
            if !fm.fileExists(atPath: dest.path) { throw error }
        }
    }

    /// Missing blob → a route that might supply it. The deployment provides only the route, never a
    /// filesystem path. A shared blob needs one download even when several routes point to it.
    private func pageSources(_ key: String) -> [String: String] {
        guard key != embeddedKey, let m = manifest(key), let pages = m.prerenders else { return [:] }
        let initial = NNManifest.path(m.initialRoute)
        var sources: [String: String] = [:]
        for (route, name) in pages where route != initial && blob(name) == nil {
            if sources[name] == nil || embeddedRoutes[route] != nil { sources[name] = route }
        }
        return sources
    }

    func missingPages(_ key: String) -> [String] { pageSources(key).keys.sorted() }

    // Only a hint for reconstructing identical bytes. A new deployment ID in a font URL can rename the shared
    // CSS chunk on every page. Never drop a stylesheet or accept equivalence in lieu of checking the full hash.
    private static let cssHint = try! NSRegularExpression(pattern: #":HL\["(/_next/static/chunks/[a-zA-Z0-9._-]{1,128}\.css)(?:\?dpl=[a-zA-Z0-9_-]+)?","style""#)
    private static func sheet(_ bytes: Data) -> String? {
        let prefix = String(decoding: bytes.prefix(8192), as: UTF8.self)
        guard let match = cssHint.firstMatch(in: prefix, range: NSRange(prefix.startIndex..., in: prefix)),
              let range = Range(match.range(at: 1), in: prefix) else { return nil }
        return String(prefix[range])
    }

    /// The binary keeps Next's original payload. Publication removes build identifiers (deploymentNeutral).
    /// Try that transform on a bounded copy in the background. Any difference takes the ordinary download path.
    private func localPage(_ file: String, name: String, sheet: String?) -> Data? {
        let url = embeddedRoot.appendingPathComponent(file), limit = 1 << 20
        let bytes: Data
        if file.hasSuffix(".rscz") {
            guard let page = NNPayloadFile(url: url), page.count <= limit else { return nil }
            bytes = Data(page.read(0..<page.count))
        } else {
            guard file.hasSuffix(".rsc"), let raw = try? Data(contentsOf: url, options: .alwaysMapped), raw.count <= limit else { return nil }
            bytes = raw
        }
        if Self.matches(name, bytes) { return bytes }
        let text = String(decoding: bytes, as: UTF8.self)
            .replacingOccurrences(of: "\"b\":\"\(embeddedKey)\"", with: "\"b\":\"\"", options: .literal)
            .replacingOccurrences(of: "?dpl=\(embeddedKey)", with: "", options: .literal)
        let neutral = Data(text.utf8)
        if Self.matches(name, neutral) { return neutral }
        guard let sheet, let old = Self.sheet(bytes), old != sheet else { return nil }
        let candidate = Data(text.replacingOccurrences(of: old, with: sheet, options: .literal).utf8)
        return Self.matches(name, candidate) ? candidate : nil
    }

    /// One batch of pages. Bytes count network transfers only. `asked`: the names asked (none: the run is over); `stored`: how many of them are on the
    /// device now; `failure`: the first that failed.
    struct PageBatch { var asked: [String], stored: Int, bytes: Int, failure: Error? }

    /// Prepares a few of `key`'s missing pages, past `skip` (the names this run asked already). Run it on `queue`, again
    /// with the names it asked added to `skip` while it asks some (other work gets its turn). Nothing waits for a page: a
    /// blob that fails (a 404 for good, a damaged one) is a page that is not built in, the others still come; the next
    /// launch's check asks the failed ones again.
    func preparePages(_ key: String, origin: URL, pinnable: Bool, session: URLSession, skip: Set<String> = []) throws -> PageBatch {
        let sources = pageSources(key)
        let names = Array(sources.keys.filter { !skip.contains($0) }.sorted().prefix(8))
        if names.isEmpty { return PageBatch(asked: [], stored: 0, bytes: 0, failure: nil) }
        try FileManager.default.createDirectory(at: dir.appendingPathComponent("tmp"), withIntermediateDirectories: true)
        let sheet = pinnable ? initialPayload(key).flatMap(Self.sheet) : nil
        var remote: [String] = [], localFailure: Error?
        for name in names {
            guard let route = sources[name], let file = embeddedRoutes[route],
                  let data = localPage(file, name: name, sheet: sheet) else { remote.append(name); continue }
            do { try storeBlob(name, data) }
            catch { localFailure = localFailure ?? error }
        }
        let (bytes, failure) = download(remote, origin: origin, dpl: pinnable ? "?dpl=\(key)" : "", session: session)
        return PageBatch(asked: names, stored: names.filter { blob($0) != nil }.count, bytes: bytes, failure: localFailure ?? failure)
    }

    /// What the answer to the shell request means for deployment `key`: its static shell (a whole payload marked
    /// `x-nextjs-postponed: 2`), none (an empty file: the deployment answered with a whole dynamic render, a redirect or
    /// a 4xx: its initial route has no static shell), or an error that fails the prepare, so the next check asks again:
    /// a 5xx, a 408 or 429, a payload cut short, and any answer not proven to come from `key` (its
    /// `x-nextjs-deployment-id`, else on a build-id host the build id of a whole payload, else the `?dpl=` of its asset
    /// URLs: an export with a deployment id; a CDN, WAF or captive portal answers with none).
    /// `export`: from a static export's host, whose `.txt` page is a whole payload served as `text/plain` (Next's client
    /// takes it so in an export) and is all static: the shell is the page. `page` (`pageShell`): the route's whole
    /// payload, its shell when Next served it from the build's prerender (`x-nextjs-prerender`), none when it rendered it.
    static func initialShell(_ key: String, data: Data, status: Int, export: Bool = false, page: Bool = false, header: (String) -> String?) throws -> Data {
        // the JSON reader recurses once per nesting level: on Flight's 16 MB stack, as Flight.parse (a deep page)
        let type = header("Content-Type")
        let whole = (type?.hasPrefix("text/x-component") == true || export && type?.hasPrefix("text/plain") == true)
            && (try? FlightStack.run { isShell(data, deep: true) }) == true && (try? Flight.parse(data, moduleMap: nil)) != nil
        let fromKey = header("x-nextjs-deployment-id").map { $0 == key } ?? (whole && (buildId(data) ?? assetDeployment(data)) == key)
        if fromKey, status == 200, whole { return header("x-nextjs-postponed") == "2" || export || page && header("x-nextjs-prerender") != nil ? data : Data() }
        if fromKey, (300..<500).contains(status), status != 408, status != 429 { return Data() }
        throw Failure(message: "\(key): initial shell: HTTP \(status)" + (fromKey ? ", not a whole payload" : ", not from this deployment"))
    }

    /// A deployment's file below next.config basePath, where Next serves `/_next/static` (`/docs/_next/static/nn/…`):
    /// asked at the root, every manifest of a basePath app was a 404 and no deployment was ever adopted (hosting-matrix).
    static func assetPath(_ path: String) -> String { NNBasePath.app.path + path }

    static func url(_ origin: URL, _ path: String) throws -> URL {
        // (the effective port too: `https://host:8443/x` is another server: antigravity-security L9)
        let port = { (u: URL) in u.port ?? (u.scheme == "http" ? 80 : 443) }
        guard let url = URL(string: path, relativeTo: origin)?.absoluteURL, url.host == origin.host, url.scheme == origin.scheme, port(url) == port(origin) else {
            throw Failure(message: "invalid OTA path \(path)")
        }
        return url
    }

    static func sessionConfiguration(userAgent: String) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 15
        config.httpAdditionalHeaders = ["User-Agent": userAgent]
        return config
    }

    /// The OTA session outlives hinge changes. Read the identity for each request, without the running deployment's pin.
    static func request(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        for (name, value) in NNRuntime.serverHeaders { request.setValue(value, forHTTPHeaderField: name) }
        return request
    }

    /// One GET, blocking; anything but a 200 throws.
    static func get(_ url: URL, session: URLSession) throws -> (Data, HTTPURLResponse) {
        let (data, http) = try send(request(url), session: session)
        guard http.statusCode == 200 else { throw Failure(message: "GET \(url.path): HTTP \(http.statusCode)") }
        return (data, http)
    }

    /// One request, blocking: the response, whatever its status; throws when none came (offline). It blocks a thread of
    /// the store's queue, which runs a prepare alone (an eviction waits for it); never the session's delegate queue, where
    /// the response comes (a wait there never ends): that throws.
    static func send(_ request: URLRequest, session: URLSession) throws -> (Data, HTTPURLResponse) {
        guard OperationQueue.current !== session.delegateQueue else { throw Failure(message: "OTA request on its session's delegate queue") }
        var result: (Data?, URLResponse?, Error?)
        let done = DispatchSemaphore(value: 0)
        session.dataTask(with: request) { data, response, error in result = (data, response, error); done.signal() }.resume()
        done.wait()
        if let error = result.2 { throw error }
        guard let http = result.1 as? HTTPURLResponse else { throw Failure(message: "GET \(request.url?.path ?? ""): no response") }
        return (result.0 ?? Data(), http)
    }

    /// The build id (`"b"`) of a payload's first row, for servers without `x-nextjs-deployment-id`. Row 0 follows the
    /// module rows of a page payload (several KB), and its `b` follows its tree. Row 0's only: with a deployment id Next
    /// writes none, and a later row's `b` is the page's own data.
    static func buildId(_ data: Data) -> String? {
        let head = String(decoding: data.prefix(64 * 1024), as: UTF8.self)
        guard let start = head.hasPrefix("0:") ? head.startIndex : head.range(of: "\n0:")?.upperBound else { return nil }
        let row = head[start...].prefix { $0 != "\n" }
        guard let range = row.range(of: "\"b\":\"") else { return nil }
        let rest = row[range.upperBound...]
        return rest.firstIndex(of: "\"").map { String(rest[..<$0]) }
    }

    /// The deployment id on a payload's chunk URLs (`Flight.assetDeployment`), what names an app with a `deploymentId`
    /// where no `x-nextjs-deployment-id` comes (a static export's host): its module rows lead the payload.
    static func assetDeployment(_ data: Data) -> String? {
        Flight.assetDeployment(data.prefix(64 * 1024)).flatMap { isValidKey($0) ? $0 : nil }
    }

    /// The path the latest check asks (NNDeployment.askLatest; Android: NNOTAStore.latestCheckPath): the route without
    /// its query and fragment, below next.config basePath as every request for a route (next-conformance-11: it was
    /// asked outside it, a 404 there).
    static func latestCheckPath(_ route: String) -> String {
        NNBasePath.server(String(route.prefix { $0 != "?" && $0 != "#" }))
    }

    /// The latest check's path and query (NNDeployment.askLatest; Android: NNOTAStore.latestCheckUrlPath): Next's `_rsc`
    /// for the `/_tree` prefetch and `_nnc`, a value no earlier check sent, so a cache keyed by URL in front of the server
    /// (a CDN keeping what Next marks `s-maxage`: a static route's tree for a year) never answers it with what an older
    /// deployment rendered: that answer switched the app back to the old deployment at every launch (hosting-matrix).
    static func latestCheckURLPath(_ route: String, rsc: String, now: Double = Date().timeIntervalSince1970) -> String {
        latestCheckPath(route) + "?_rsc=" + rsc + "&_nnc=" + String(Int64(now * 1000))
    }

    /// The latest check on a static export's host (next.config `output: 'export'`): the route's `.txt` file, whose row 0
    /// names the build (`latestAnswer`), with `_nnc` past a cache keyed by URL (a static host serves files only: asked
    /// `?_rsc`, it answers the HTML, which names no build, so an installed app never saw a new export; client-only-apps).
    static func latestExportCheckURLPath(_ route: String, export: NNManifest.StaticExport, now: Double = Date().timeIntervalSince1970) -> String {
        NNBasePath.server(exportPath(String(route.prefix { $0 != "?" && $0 != "#" }), trailingSlash: export.trailingSlash))
            + "?_nnc=" + String(Int64(now * 1000))
    }

    /// The initial shell's path on a static export's host: the route's `.txt` file, `dpl=<key>` keeping one entry per
    /// deployment in a cache keyed by URL (as `shellQuery`).
    static func exportShellPath(_ route: String, export: NNManifest.StaticExport, key: String) -> String {
        NNBasePath.server(exportPath(route, trailingSlash: export.trailingSlash)) + "?dpl=" + key
    }

    /// A static export's payload file of `route` as Next's client requests it (fetch-server-response.js): `/b` →
    /// `/b.txt`, `/` and `/b/` → `index.txt` inside (`trailingSlash` adds the slash, as Next's links do); the query stays
    /// (NNRouteStream.exportPath; Android: NNOTAStore.exportPath).
    static func exportPath(_ route: String, trailingSlash: Bool) -> String {
        let (path, query) = NNRouteTable.split(String(route.prefix { $0 != "#" }))
        let file = path.hasSuffix("/") ? path + "index.txt" : trailingSlash ? path + "/index.txt" : path + ".txt"
        return file + (query.map { "?" + $0 } ?? "")
    }

    /// A route request answered by another deployment than the app runs, asked once more past a cache keyed by URL
    /// (NNRouteStream; Android: NNOTAStore.staleCopyRetry): its URL with a new `_nnc`, which a prerendered route ignores.
    /// A CDN not purged after a deploy keeps what Next marks `s-maxage` (an app without Cache Components: a static
    /// route's navigation payload for a year) and answered the launch route's refresh with the old deployment's payload,
    /// switching the app back at every launch, where the web shows the stale page (hosting-matrix-skeptic §1). Nil when
    /// no shared cache could have kept the answer (`private` / `no-store`: a dynamic route, a Server Action; the payload
    /// stays the answer, its URL unchanged) or the URL was asked past the cache already.
    static func staleCopyRetry(_ url: String, cacheControl: String?, now: Double = Date().timeIntervalSince1970) -> String? {
        let cc = cacheControl?.lowercased() ?? ""
        guard !cc.contains("no-store"), !cc.contains("private"), !url.contains("_nnc=") else { return nil }
        let (head, fragment) = url.firstIndex(of: "#").map { (String(url[..<$0]), String(url[$0...])) } ?? (url, "")
        return head + (head.contains("?") ? "&" : "?") + "_nnc=" + String(Int64(now * 1000)) + fragment
    }

    /// The query of a deployment's initial shell request (`/_full`): `dpl=<key>` (Vercel's pin, as the header) keeps one
    /// entry per deployment in a cache keyed by URL, which otherwise answers a prepare with the shell an older deployment
    /// rendered (refused: not from `key`, so the prepare failed until the cache was purged; hosting-matrix).
    static func shellQuery(_ key: String) -> String { "?_rsc=" + fullSegmentRSC + "&dpl=" + key }

    /// Next 16.5 writes no `/_full` segment for an app without Cache Components (collect-segment-data.js: a 404), whose
    /// prerendered pages are whole: the shell of such a deployment's initial route is its payload (`RSC: 1`; Android:
    /// NNOTAStore.pageShell). A 16.4 deployment (no `next` in its manifest, or 16.4.x) still has the segment.
    // NEXT-16.4-ONLY: the isBefore165 half (then: cacheComponents != true)
    static func pageShell(_ m: NNManifest) -> Bool { m.cacheComponents != true && !NNPrefetchHint.isBefore165(m.next ?? "16.4") }

    /// The query of a `pageShell` request: Next's `_rsc` for `RSC: 1` alone (no hash: the bare name), `dpl` as shellQuery.
    static func pageShellQuery(_ key: String) -> String { "?_rsc&dpl=" + key }

    /// The latest check's Cookie header (NNDeployment.askLatest; Android: NNOTAStore.latestCookieHeader): the app's
    /// cookies for its server as the Flight navigations send them (a signed-in user's session: the server answers the
    /// check as it answers that user), except the deployment pin `__vdpl` (it would pin the check to the deployment the
    /// app runs). Nil when none is left.
    static func latestCookieHeader(_ cookies: [HTTPCookie]) -> String? {
        let sent = cookies.filter { $0.name != "__vdpl" }
        return sent.isEmpty ? nil : sent.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
    }

    /// What the latest check's answer says (Android: NNOTAStore.latestAnswer): the deployment it names
    /// (`x-nextjs-deployment-id`, pinnable; else a 200 payload's build id, Next's own rule; else the deployment id on its
    /// asset URLs, pinnable: an export with a `deploymentId` on a static host, client-only-apps fix), and whether the server
    /// redirected the route for this user (a proxy or middleware that reads the cookies): then the route's bundled page
    /// is not what this user gets, and it loads from the server (NNRouter.revalidateBundled).
    static func latestAnswer(status: Int, body: Data?, header: (String) -> String?) -> (key: String?, pinnable: Bool, redirected: Bool) {
        let redirected = (300..<400).contains(status) && header("Location") != nil
        if let key = header("x-nextjs-deployment-id"), isValidKey(key) { return (key, true, redirected) }
        if status == 200, let id = body.flatMap(buildId), isValidKey(id) { return (id, false, false) }
        if status == 200, let id = body.flatMap(assetDeployment) { return (id, true, false) }
        return (nil, false, redirected)
    }

    // MARK: - Eviction

    /// Deletes the manifests, payloads and blobs no kept deployment needs (current, pending, previous). Run it on
    /// `queue`. Returns the bytes freed.
    @discardableResult
    public func evict() -> Int {
        if lock.withLock({ embeddedForLaunch }) { return 0 }
        let keep = NNDeploymentPolicy.kept(state)
        let needed = Set(keep.compactMap(manifest).flatMap { Array(($0.files ?? [:]).values) + Array(($0.prerenders ?? [:]).values) })
        let fm = FileManager.default
        var freed = 0
        let remove = { (url: URL) in
            freed += (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            try? fm.removeItem(at: url)
        }
        for url in (try? fm.contentsOfDirectory(at: dir.appendingPathComponent("b"), includingPropertiesForKeys: [.fileSizeKey])) ?? []
        where !needed.contains(url.lastPathComponent) { remove(url) }
        for url in (try? fm.contentsOfDirectory(at: dir.appendingPathComponent("d"), includingPropertiesForKeys: [.fileSizeKey])) ?? [] {
            let key = String(url.lastPathComponent.prefix { $0 != "." })
            if !keep.contains(key) { remove(url) }
        }
        try? fm.removeItem(at: dir.appendingPathComponent("tmp"))
        lock.lock(); manifests = manifests.filter { keep.contains($0.key) }; lock.unlock()
        return freed
    }
}

/// The OTA session's delegate: OTA requests are never redirected (§13).
final class NNNoRedirectsOTA: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    static let shared = NNNoRedirectsOTA()
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

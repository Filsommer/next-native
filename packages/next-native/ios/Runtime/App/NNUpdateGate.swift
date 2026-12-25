// The update gate (SPEC §15): an old binary that the store has replaced shows a
// blocking "Update required" card when its build is below `updates.minimumBuild.ios`, when the latest deployment no
// longer runs on it, or when this device has known about the newer binary for longer than `updates.graceWeeks` (8;
// counted from the first lookup that found it, persisted, as Play's clientVersionStalenessDays). It blocks only when the
// App Store confirms a newer version (the public lookup) that this device can install (its `minimumOsVersion`), so a
// misconfigured policy, a build still in review or a device the new version left behind never locks anyone out. iOS cannot update itself: the button opens the App Store app on this app's page (`itms-apps://`),
// and the card (NNUpdateCard) stays for when the user comes back. An app that draws this case itself (next-native/updates
// `handle: ["store"]`) gets the state `store` with `storeUrl` instead of the card (`reconcile`).
//
// Asked after the first frame, at most once a day while it does not block (every launch once it does, and at once when
// the latest deployment does not run; a store without this app counts as a lookup that did not block, a network failure
// does not count). `-NNStoreLookup <url>` replaces the lookup URL (tests, the bench's fake store)
// and asks on every launch; `-NNUpdateGateSeen "<version> <seconds since 1970>"` replaces when it was first seen.

import UIKit

@MainActor
final class NNUpdateGate {
    static let shared = NNUpdateGate()
    /// False once a check found that the latest deployment does not run on this binary (kept: a later answer decides
    /// with it).
    private var latestRuns = true
    private var updates: NNManifest.Updates?
    /// The store's answer this launch: its version, the app's id there and the OS version it needs.
    private var answer: (version: String, trackId: Int, minimumOs: String?)?
    private var running = false
    /// Non-zero once it blocks (this launch): the app's App Store id, -1 when none is known.
    private var trackId = 0
    /// The app draws the store case itself (`reconcile`).
    private var handled = false
    private weak var alert: UIViewController?

    /// It blocks this launch (next-native/updates' state `store`).
    var blocking: Bool { trackId != 0 }
    /// The app's store page while it blocks, when its id is known.
    var storeUrl: String? { trackId > 0 ? "https://apps.apple.com/app/id\(trackId)" : nil }

    /// Whether the app handles `store` (NNDeployments.reconcile): a handled block shows no alert (one showing goes), an
    /// unhandled one shows it again.
    func reconcile(handled: Bool) {
        self.handled = handled
        guard blocking else { return }
        if handled { alert?.dismiss(animated: true) } else { present() }
    }

    func check(bundle: NNBundle?, latestRuns runs: Bool) {
        guard let bundle, bundle.manifest.mode == "release", let bundleId = Bundle.main.bundleIdentifier else { return }
        updates = bundle.manifest.updates
        latestRuns = latestRuns && runs
        if answer != nil { return decide() }
        let defaults = UserDefaults.standard
        let override = NNAppShell.testArgument("NNStoreLookup").flatMap(URL.init(string:))
        guard !running, override != nil || !latestRuns || Date().timeIntervalSince1970 - defaults.double(forKey: "NNUpdateGateCheckedAt") > 86_400,
              let url = override ?? URL(string: "https://itunes.apple.com/lookup?bundleId=\(bundleId)&country=\(Locale.current.region?.identifier.lowercased() ?? "us")")
        else { return }
        running = true
        // its own session, ended after the answer: no connection to the store kept for the process's life, and not the
        // app's URL cache and cookie store (URLSession.shared) opened at a launch for it (ios-idle-memory)
        let session = URLSession(configuration: Self.lookupConfiguration)
        session.dataTask(with: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)) { data, response, _ in
            let json = (response as? HTTPURLResponse)?.statusCode == 200 ? data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] : nil
            let result = (json?["results"] as? [[String: Any]])?.first
            DispatchQueue.main.async { [self] in
                running = false
                guard let version = result?["version"] as? String else {
                    // the store answered without this app (not published, not in this storefront): it cannot block, so
                    // this counts as the day's lookup, as one that did not block (a network failure is asked again)
                    if json != nil { UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "NNUpdateGateCheckedAt") }
                    return
                }
                answer = (version, result?["trackId"] as? Int ?? 0, result?["minimumOsVersion"] as? String)
                decide()
            }
        }.resume()
        session.finishTasksAndInvalidate()
    }

    private static let lookupConfiguration: URLSessionConfiguration = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        return config
    }()

    /// Decides with the store's answer (again when a later check says the latest deployment does not run).
    private func decide() {
        guard let answer, trackId == 0 else { return }
        let defaults = UserDefaults.standard
        let mine = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        let now = Date().timeIntervalSince1970
        // a newer binary this device cannot install (it needs a newer iOS) is none: no block, no grace counted
        let installable = NNDeploymentPolicy.installable(minimumOs: answer.minimumOs, os: UIDevice.current.systemVersion)
        let newer = NNDeploymentPolicy.compare(answer.version, mine) == .orderedDescending && installable
        // when this binary first learned of a newer one ("<its version> <seconds>"; a new binary starts over)
        let seen = defaults.string(forKey: "NNUpdateGateSeen").flatMap { $0.hasPrefix(mine + " ") ? Double($0.dropFirst(mine.count + 1)) : nil }
        if !newer { defaults.removeObject(forKey: "NNUpdateGateSeen") } else if seen == nil { defaults.set("\(mine) \(now)", forKey: "NNUpdateGateSeen") }
        let seenDays = newer ? (now - (seen ?? now)) / 86_400 : nil
        let blocks = NNDeploymentPolicy.blocks(storeHasNewer: newer, build: NNRuntime.build, minimumBuild: updates?.minimumBuild?["ios"]?.text,
                                               latestRuns: latestRuns, seenDays: seenDays, graceWeeks: updates?.graceWeeks)
        NNDeployments.shared.log("update-gate", "\"store\":\(NNDeployments.quote(answer.version)),\"mine\":\(NNDeployments.quote(mine)),"
            + "\"installable\":\(installable),\"seenAt\":\(Int(seen ?? now)),\"seenDays\":\(Int(seenDays ?? -1)),\"latestRuns\":\(latestRuns),\"blocks\":\(blocks)")
        guard blocks else { return defaults.set(now, forKey: "NNUpdateGateCheckedAt") }
        let id = updates?.ios?.appStoreId.flatMap { Int($0) } ?? answer.trackId
        trackId = id > 0 ? id : -1 // non-zero: decided (a block stays for this launch)
        present()
        NNUpdatesModule.publish()
    }

    /// The blocking card (it ships in the binary, so it works whatever the content): its one button opens the App
    /// Store app on this app's page; the card stays.
    private func present() {
        guard !handled, alert == nil, let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
              var top = window.rootViewController else { return }
        while let presented = top.presentedViewController { top = presented }
        let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String
            ?? Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String ?? "This app"
        // the card stays while the App Store app opens: it is there when the user comes back
        let card = NNUpdateCard(title: "Update required", text: "A new version of \(name) is available; update to keep using it.",
                                button: "Update in the App Store", busyOnTap: false) { [weak self] in
            guard let id = self?.trackId, id > 0, let url = URL(string: "itms-apps://apps.apple.com/app/id\(id)") else { return }
            UIApplication.shared.open(url)
        }
        let alert = NNUpdateCard.Controller(card)
        top.present(alert, animated: true)
        self.alert = alert
    }
}

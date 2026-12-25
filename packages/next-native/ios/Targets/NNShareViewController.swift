// The built-in share extension (kind "share" without a "principalClass" of its own: src/compiler/extension-targets.ts):
// takes what the share sheet hands over (a URL, text, the item's title), keeps it in the App Group under "share"
// (NNSharedData) with the target's route and that as its query (Info.plist NNShareRoute: `/share?url=…&text=…&title=…`)
// under "nn.share.open", says so, then closes. iOS gives an extension no public API to open its app (only widgets and
// iMessage apps): the app opens the route itself the next time it comes to the front, within an hour
// (modules/shared-data/ios/SharedDataModule.swift). It used to call UIApplication.open through the responder chain, an
// API extensions are not given (review-2: App Store). Android's share target opens the same route at once
// (modules/shared-data/android/SharedDataModule.kt).

import UIKit
import UniformTypeIdentifiers

final class NNShareViewController: UIViewController {
    private var started = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task { @MainActor in await forward() }
    }

    @MainActor private func forward() async {
        var url: String?, text: String?, title: String?
        for item in extensionContext?.inputItems.compactMap({ $0 as? NSExtensionItem }) ?? [] {
            if title == nil, let t = item.attributedTitle?.string ?? item.attributedContentText?.string, !t.isEmpty { title = t }
            for provider in item.attachments ?? [] {
                if url == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   let u = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) {
                    url = (u as? URL)?.absoluteString ?? (u as? String)
                } else if text == nil, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                          let t = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) {
                    text = (t as? String) ?? (t as? Data).map { String(decoding: $0, as: UTF8.self) }
                }
            }
        }
        // a URL shared as text (Notes, Messages) counts as the URL
        if url == nil, let t = text?.trimmingCharacters(in: .whitespacesAndNewlines), let u = URL(string: t), u.scheme?.hasPrefix("http") == true { url = t; text = nil }
        let shared: [String: String] = ["url": url, "text": text, "title": title].compactMapValues { $0 }
        NNSharedData.set("share", shared)
        let route = Bundle.main.object(forInfoDictionaryKey: "NNShareRoute") as? String ?? "/"
        var c = URLComponents()
        c.queryItems = shared.keys.sorted().map { URLQueryItem(name: $0, value: shared[$0]) }
        let query = c.percentEncodedQuery.map { "?" + $0.replacingOccurrences(of: "+", with: "%2B") } ?? ""
        NNSharedData.set("nn.share.open", ["route": route + query, "at": Date().timeIntervalSince1970])
        await confirm()
        extensionContext?.completeRequest(returningItems: nil)
    }

    /// "Sent to <the target's name>": the app shows it when it is opened next.
    @MainActor private func confirm() async {
        let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "the app"
        let alert = UIAlertController(title: "Sent to \(name)", message: "Open the app to continue.", preferredStyle: .alert)
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume() })
            present(alert, animated: true)
        }
    }
}

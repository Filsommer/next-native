import UIKit

/// A URL for the system (Safari, another app): a link or form target of another scheme, a navigation to another origin.
/// http(s), mailto, tel and sms open at once (iOS asks for a call itself), any other scheme after a confirm, as Safari
/// asks "Open in …?": a link of user content opens no app at a tap (security-fetch-and-links F6; Android
/// NNNavigator.view).
enum NNOpenOutside {
    static func open(_ url: URL) {
        let scheme = url.scheme?.lowercased() ?? ""
        if ["javascript", "data", "blob", "about", "file"].contains(scheme) { return } // no app's (MAIN: nothing opened either)
        guard !["http", "https", "mailto", "tel", "sms"].contains(scheme) else { return UIApplication.shared.open(url) }
        guard let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
              var top = window.rootViewController else { return }
        while let presented = top.presentedViewController, !presented.isBeingDismissed { top = presented }
        let alert = UIAlertController(title: "Open in another app?", message: String(url.absoluteString.prefix(200)), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: Bundle(for: UIApplication.self).localizedString(forKey: "Cancel", value: "Cancel", table: nil), style: .cancel))
        alert.addAction(UIAlertAction(title: "Open", style: .default) { _ in UIApplication.shared.open(url) })
        alert.preferredAction = alert.actions.last
        top.present(alert, animated: true)
    }
}

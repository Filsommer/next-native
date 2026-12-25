// alert() / confirm() / prompt() for islands (src/runtime/web/window.js → __nnWeb.dialog): a UIAlertController, which
// is what browsers on iOS show (Safari on iOS 26: the message, no title, "Close"; confirm and prompt add "Cancel" and
// "OK"). Browsers block the page's JavaScript until the dialog is answered and return the answer synchronously; JS
// runs on the main thread here, so the dialog spins a nested run loop on it until the user answers:
//   * UIKit keeps running (the alert animates and takes touches, layout, network, display links, navigation);
//   * JS does not: the engine holds every native → JS call meanwhile (NNJSEngine.runModal) and runs them in order once
//     the JS that called alert() has returned. Timers, fetch callbacks, events and island mounts only wait.
//   * The alert is presented from the app's top view controller when it is free; while a presentation or dismissal
//     runs there (UIKit would refuse to stack one on it, and the nested loop would never end), and while toasts are on
//     screen (their window is at alert level − 1, above the app's), it is presented from a window of our own at alert
//     level: a browser's dialog covers the whole page, toasts included, and the page takes no touches meanwhile.
//   * A nested run loop cannot work inside UIKit's event delivery (no further touches arrive) or inside a block of the
//     main dispatch queue (UIKit's alert needs the main queue to close). Native code enters JS from run-loop blocks
//     (DOM/NNEventLoop.swift), so neither should happen; if it does anyway, the dialog is shown without blocking and
//     answers at once as dismissed (alert undefined, confirm false, prompt null), with a log line naming the reason,
//     as browsers answer a dialog they do not show. An app that hangs is worse than one answer missed.
// The open dialog is visible to agent automation (`current`, `answer`; Automation/NNAutomation.swift).
// `buttons` (next-native/alert, modules/alert): a titled alert with the app's buttons, React Native's Alert.alert: the
// message is JSON {title, message, buttons: [{label, style: default | cancel | destructive}]} (none: one "OK"), the
// answer the pressed button's index ("0", "1"…) or nil when it closed without one. It blocks as confirm() does.

import UIKit

extension NNWebPlatformIOS {
    func dialog(_ kind: String, message: String, defaultValue: String) -> String? {
        MainActor.assumeIsolated { NNWebDialog.run(kind, message: message, defaultValue: defaultValue) }
    }
}

@MainActor
enum NNWebDialog {
    struct Info {
        let kind: String
        let message: String
        let defaultValue: String
        /// `buttons`: the title and the buttons' labels and styles.
        var title = ""
        var buttons: [(label: String, style: String)] = []
        var json: [String: Any] {
            var json: [String: Any] = ["kind": kind, "message": message, "defaultValue": defaultValue]
            if kind == "buttons" { json["title"] = title; json["buttons"] = buttons.map { ["label": $0.label, "style": $0.style] } }
            return json
        }
        /// The answer to `buttons` without a tap: the index in `text` if it names one, else accept → the last button
        /// that is not cancel (cancel when it is the only one), dismiss → the cancel button (nil without one).
        func choice(accept: Bool, text: String?) -> String? {
            if let i = text.flatMap(Int.init), buttons.indices.contains(i) { return "\(i)" }
            let cancel = buttons.firstIndex { $0.style == "cancel" }
            if !accept { return cancel.map { "\($0)" } }
            return (buttons.lastIndex { $0.style != "cancel" } ?? cancel).map { "\($0)" }
        }
    }

    /// Posted when a blocking dialog is on screen (automation answers a pending `tap` with it).
    static let didOpen = Notification.Name("NNWebDialogDidOpen")

    /// Dialogs open now (alert() from a held call during another one nests), and blocking dialogs shown so far.
    private(set) static var depth = 0
    private(set) static var opened = 0
    /// The innermost open dialog and how to answer it without a tap (automation).
    private static var open: [(info: Info, answer: (Bool, String?) -> Void)] = []
    static var current: Info? { open.last?.info }

    /// Answers the innermost open dialog: `accept` is OK / Close (prompt: `text`, else the field's text), false is
    /// Cancel. False when none is open.
    @discardableResult
    static func answer(accept: Bool, text: String?) -> Bool {
        guard let top = open.last else { return false }
        top.answer(accept, text)
        return true
    }

    static func run(_ kind: String, message: String, defaultValue: String) -> String? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive }) ?? UIApplication.shared.connectedScenes.first as? UIWindowScene
        else { return nil }
        // Where a nested run loop would hang, show it without blocking and answer as dismissed (see the top).
        let unsafe = NNEventLoop.blockingUnsafeReason()
        if let unsafe {
            let note = "next-native: \(kind)() was called \(unsafe), where it cannot block; it was shown without waiting and answered as dismissed. Please report this with the event that called it."
            NSLog("%@", note)
            #if DEBUG
            NNDevLog.shared.add("error", note)
            #endif
        }

        let info: Info = {
            guard kind == "buttons" else { return Info(kind: kind, message: message, defaultValue: defaultValue) }
            let spec = (try? JSONSerialization.jsonObject(with: Data(message.utf8))) as? [String: Any] ?? [:]
            var info = Info(kind: kind, message: spec["message"] as? String ?? "", defaultValue: "")
            info.title = spec["title"] as? String ?? ""
            info.buttons = (spec["buttons"] as? [[String: Any]] ?? []).map { ($0["label"] as? String ?? "", $0["style"] as? String ?? "default") }
            if info.buttons.isEmpty { info.buttons = [(localized("OK"), "default")] }
            return info
        }()
        let alert = UIAlertController(title: info.title.isEmpty ? nil : info.title, message: info.message.isEmpty && kind == "buttons" ? nil : info.message,
                                      preferredStyle: .alert)
        var answer: String?? // nil while open
        var window: UIWindow?
        var previousKey: UIWindow?
        /// After the dismissal animation (UIKit runs the actions' handlers then).
        func finish(_ value: String?) {
            answer = .some(value)
            guard unsafe != nil, let w = window else { return } // blocking: cleaned up after the loop
            restore(w, previousKey)
        }
        switch kind {
        case "confirm":
            alert.addAction(UIAlertAction(title: localized("Cancel"), style: .cancel) { _ in finish(nil) })
            alert.addAction(UIAlertAction(title: localized("OK"), style: .default) { _ in finish("") })
        case "prompt":
            alert.addTextField { field in
                field.text = defaultValue
                field.clearButtonMode = .whileEditing
            }
            alert.addAction(UIAlertAction(title: localized("Cancel"), style: .cancel) { _ in finish(nil) })
            alert.addAction(UIAlertAction(title: localized("OK"), style: .default) { [weak alert] _ in
                finish(alert?.textFields?.first?.text ?? "")
            })
        case "buttons": // the app's order and styles; UIKit places a cancel button (left of two, else last), as for RN
            // UIKit throws (uncatchable) on a second .cancel action: only the first cancel button is the cancel action,
            // as Android's negative slot and the web's Escape answer
            let cancel = info.buttons.firstIndex { $0.style == "cancel" }
            for (i, b) in info.buttons.enumerated() {
                let style: UIAlertAction.Style = i == cancel ? .cancel : b.style == "destructive" ? .destructive : .default
                alert.addAction(UIAlertAction(title: b.label, style: style) { _ in finish("\(i)") })
            }
        default:
            alert.addAction(UIAlertAction(title: localized("Close"), style: .cancel) { _ in finish("") })
        }
        if kind != "buttons" { alert.preferredAction = alert.actions.last }

        // From the app's top view controller when it is free (its keyboard and windows behave as for any alert); from a
        // window of our own when a presentation or dismissal is running there, which UIKit would refuse to stack on, or
        // when toasts are showing: their window is above the app's, and the dialog (with its dimming) must cover them.
        let presenter: UIViewController
        if !NNToastLayer.shared.isShowing, let top = Self.topController(scene), top.transitionCoordinator == nil,
           !top.isBeingPresented, !top.isBeingDismissed {
            presenter = top
        } else {
            previousKey = scene.windows.first(where: \.isKeyWindow)
            let w = Self.window(scene, level: depth)
            w.makeKeyAndVisible()
            window = w
            presenter = w.rootViewController!
        }
        if unsafe != nil {
            presenter.present(alert, animated: true)
            return nil
        }
        depth += 1
        opened += 1
        open.append((info, { [weak alert] accept, text in
            guard answer == nil, let alert else { return }
            if let text, kind == "prompt" { alert.textFields?.first?.text = text }
            let value: String? = kind == "buttons" ? info.choice(accept: accept, text: text)
                : !accept ? nil : kind == "prompt" ? (alert.textFields?.first?.text ?? "") : ""
            if let presenting = alert.presentingViewController {
                presenting.dismiss(animated: true) { answer = .some(value) }
            } else {
                answer = .some(value)
            }
        }))
        presenter.present(alert, animated: true) {
            NotificationCenter.default.post(name: didOpen, object: nil, userInfo: info.json)
        }
        // the actions' handlers run once the dismissal animation ended. A pool per turn: what the nested turns
        // autorelease (main-queue blocks drained here get no pool of their own) would otherwise pile up in the pool of
        // the outer callout until the dialog closes
        while answer == nil {
            autoreleasepool { _ = RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.05)) }
        }
        open.removeLast()
        depth -= 1
        if let window { restore(window, previousKey) }
        return answer ?? nil
    }

    /// Hides a dialog window of ours and gives the key status back.
    private static func restore(_ window: UIWindow, _ previousKey: UIWindow?) {
        window.endEditing(true)
        if let previousKey, previousKey.windowScene != nil, !previousKey.isHidden { previousKey.makeKey() }
        window.isHidden = true
    }

    /// The top of the key window's presentation stack.
    private static func topController(_ scene: UIWindowScene) -> UIViewController? {
        guard let key = scene.windows.first(where: { $0.isKeyWindow && $0.windowLevel == .normal }) ?? scene.windows.first(where: { $0.windowLevel == .normal }),
              var vc = key.rootViewController else { return nil }
        while let next = vc.presentedViewController, !next.isBeingDismissed { vc = next }
        return vc.viewIfLoaded?.window == nil ? nil : vc
    }

    /// One window per nesting level, kept: a window torn down right after its keyboard left can leave UIKit's keyboard
    /// machinery spinning.
    private static var windows: [UIWindow] = []

    private static func window(_ scene: UIWindowScene, level: Int) -> UIWindow {
        if level < windows.count, windows[level].windowScene === scene { return windows[level] }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + CGFloat(level)
        window.backgroundColor = .clear
        let root = UIViewController()
        root.view.backgroundColor = .clear
        window.rootViewController = root
        if level < windows.count { windows[level] = window } else { windows.append(window) }
        return window
    }

    /// UIKit's own translations of the button titles (the app may not localize them).
    private static func localized(_ key: String) -> String {
        Bundle(for: UIApplication.self).localizedString(forKey: key, value: key, table: nil)
    }
}

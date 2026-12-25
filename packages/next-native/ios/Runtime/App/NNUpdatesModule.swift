// next-native/updates on iOS (Android NNUpdatesModule): the app's own update
// UI reads the state NNDeployments and NNUpdateGate hold, waits for it to change, says which cases it draws itself and
// whether a screen defers updates, and applies the update. The built-in update sheet (NNUpdateCard) is here too.

import UIKit

/// The `Updates` native module, registered with the runtime's own modules (NNIslandsRuntime). No event channel: `wait`
/// is a long poll that resolves once `version` moved past the one the caller saw.
final class NNUpdatesModule: NSObject, NNModule {
    static let moduleName = "Updates"
    init(context: NNModuleContext) {}

    /// Bumped on every change of the other fields (`publish`).
    @MainActor private static var version = 0
    @MainActor private static var last: NSDictionary?
    @MainActor private static var waiters: [NNPromise] = []

    @MainActor static func state() -> [String: Any] {
        var s = NNDeployments.shared.updateState()
        s["version"] = version
        return s
    }

    /// The state may have changed (NNDeployments.reconcile, every OTA event): a new `version` and the waiters resolved
    /// when it did.
    @MainActor static func publish() {
        let now = NNDeployments.shared.updateState() as NSDictionary
        guard now != last else { return }
        let first = last == nil
        last = now
        if first { return } // (the first look is no change)
        version += 1
        let ready = waiters
        waiters = []
        let s = state()
        ready.forEach { $0.resolve(s) }
    }

    func call(_ method: String, args: [Any], promise: NNPromise) {
        MainActor.assumeIsolated { // (NNModule methods run on the main thread)
            switch method {
            case "state": promise.resolve(Self.state())
            case "wait":
                Self.publish() // (a change no event announced yet)
                if (args.first as? NSNumber)?.intValue != Self.version { promise.resolve(Self.state()) } else { Self.waiters.append(promise) }
            case "apply":
                NNDeployments.shared.applyUpdate()
                promise.resolve(nil)
            case "configure":
                configure(args)
                promise.resolve(nil)
            default: promise.reject("E_NO_METHOD", "Updates.\(method) does not exist")
            }
        }
    }

    func callSync(_ method: String, args: [Any]) throws -> Any? {
        try MainActor.assumeIsolated {
            switch method {
            case "state": return Self.state()
            case "configure": configure(args); return nil
            default: throw NNModuleError(code: "E_NO_SYNC", message: "Updates.\(method) has no synchronous variant")
            }
        }
    }

    /// `configure({handle: string[], deferred: boolean})`.
    @MainActor private func configure(_ args: [Any]) {
        let options = args.first as? [String: Any] ?? [:]
        NNDeployments.shared.configure(handle: Set(options["handle"] as? [String] ?? []), deferred: options["deferred"] as? Bool ?? false)
    }
}

/// The built-in update UIs' accent (button fill, icon tint): the app's own colour,
/// its Web App Manifest's `theme_color` (Info.plist `NNAccentColor`, src/cli/splash.ts), else the system tint. In an
/// appearance where it would nearly vanish on the card (under 1.5:1: a white theme colour in light mode, a black one in
/// dark) the label colour instead. The button's text is white where white reaches 3:1 on it (WCAG's large-text bar: the
/// title is bold), else black. Text in the accent (`text`, "Not now") needs AA's 4.5:1 on the card. Android's twin:
/// NNAppAccent.kt (style/NNThemeColor.kt).
enum NNAppAccent {
    private static let app: UIColor? = {
        guard let hex = Bundle.main.object(forInfoDictionaryKey: "NNAccentColor") as? String, hex.count == 7,
              let v = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        return UIColor(red: CGFloat(v >> 16 & 0xFF) / 255, green: CGFloat(v >> 8 & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
    }()
    /// The solid card's colour (the glass card is tinted toward it).
    static let card = UIColor.secondarySystemGroupedBackground
    static let color = UIColor { t in
        guard let app else { return UIColor.systemBlue.resolvedColor(with: t) }
        return NNColor.contrast(nn(app), nn(card.resolvedColor(with: t))) < 1.5 ? UIColor.label.resolvedColor(with: t) : app
    }
    /// The accent as text on the card (a plain button's 17 pt title: body size): the app's colour where it reaches
    /// WCAG AA's 4.5:1 there, else the label colour (an orange, green or sky blue theme colour in light mode). Without
    /// one the system tint, as every UIKit plain button.
    static let text = UIColor { t in
        guard let app else { return UIColor.systemBlue.resolvedColor(with: t) }
        return NNColor.contrast(nn(app), nn(card.resolvedColor(with: t))) < 4.5 ? UIColor.label.resolvedColor(with: t) : app
    }
    static let onColor = UIColor { t in nn(color.resolvedColor(with: t)).luminance <= 0.3 ? .white : .black }

    private static func nn(_ color: UIColor) -> NNColor {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        return NNColor(r: r, g: g, b: b, a: a)
    }

    /// A button configuration in the accent: `prominentGlass` on iOS 26, `filled` before.
    static func button(_ title: String, size: UIButton.Configuration.Size) -> UIButton.Configuration {
        var config: UIButton.Configuration
        if #available(iOS 26, *) { config = .prominentGlass() } else { config = .filled() }
        config.title = title
        config.cornerStyle = .capsule
        config.buttonSize = size
        config.baseBackgroundColor = color
        config.baseForegroundColor = onColor
        return config
    }

    /// Liquid Glass on iOS 26 (tinted toward the appearance's background: its text stays readable over a page of the
    /// other appearance), unless Reduce Transparency is on: nil, the caller paints `card` solid.
    static func glass() -> UIVisualEffect? {
        guard #available(iOS 26, *), !UIAccessibility.isReduceTransparencyEnabled else { return nil }
        let glass = UIGlassEffect()
        glass.tintColor = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.08, alpha: 0.7) : UIColor(white: 1, alpha: 0.6) }
        return glass
    }
}

/// The built-in update sheet: a card over the dimmed page (`dim`) or over the
/// splash's colour (`canvas`: a first launch, nothing of the embedded UI shows) with the app's icon, a title, one
/// sentence and one prominent button in the app's colour (NNAppAccent); Liquid Glass on iOS 26, solid before and
/// under Reduce Transparency; an optional quiet second button ("Not now"). Hosted by the
/// window ("Update required", "Connect to the internet"), a page's status ("Update to continue": NNScreenController)
/// or a presented controller (G1's Server Action, the update gate: `NNUpdateCard.Controller`, so it counts as a
/// presentation as their alerts did). `busy` from the tap to the switch: a spinner in the button; busy ending without
/// the card going (the switch failed) shows `failureText` under the button, which tries again.
final class NNUpdateCard: UIView {
    enum Backdrop { case dim, canvas }

    private let go: UIButton
    private let buttonTitle: String
    private let failure = UILabel()
    /// The heading's text and the sentence (NNScreenController's status for tests).
    let message: String
    /// G1's page (NNDeployments.updateToContinue → NNScreenController.showError): the card in the page's status.
    static let continuePage = "Update to continue\nThis screen needs the new version of the app."

    /// The cards whose button starts a switch (`busyOnTap`): a Reload that could not switch ends their spinner.
    private static let switching = NSHashTable<NNUpdateCard>.weakObjects()

    /// NNDeployments.switchNow: the user's Reload did not switch (no pending deployment, the prepare failed).
    static func switchFailed() { for card in switching.allObjects where card.busy { card.busy = false } }

    var busy = false {
        didSet {
            guard busy != oldValue else { return }
            go.configuration?.showsActivityIndicator = busy
            go.configuration?.title = busy ? nil : buttonTitle
            go.accessibilityLabel = busy ? "\(buttonTitle), in progress" : nil
            go.isUserInteractionEnabled = !busy
            failure.isHidden = busy
            if !busy { UIAccessibility.post(notification: .announcement, argument: failure.text) }
        }
    }

    init(title: String, text: String, button: String = "Update", symbol: String = "arrow.down.app.fill",
         failureText: String = "The update did not finish. Check your connection and try again.", backdrop: Backdrop = .dim,
         busyOnTap: Bool = true, secondary: (title: String, action: () -> Void)? = nil, action: @escaping () -> Void) {
        buttonTitle = button
        message = "\(title)\n\(text)"
        var config = NNAppAccent.button(button, size: .large)
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
            var a = $0
            a.font = UIFont.preferredFont(forTextStyle: .headline)
            return a
        }
        weak var weakSelf: NNUpdateCard?
        go = UIButton(configuration: config, primaryAction: UIAction { _ in
            if busyOnTap { weakSelf?.busy = true }
            action()
        })
        super.init(frame: .zero)
        weakSelf = self
        if busyOnTap { Self.switching.add(self) }
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        backgroundColor = backdrop == .canvas ? NNSplash.canvas : UIColor.black.withAlphaComponent(0.4)
        accessibilityViewIsModal = true

        let card = UIVisualEffectView(effect: NNAppAccent.glass())
        if #available(iOS 26, *), card.effect != nil {
            card.cornerConfiguration = .corners(radius: 28)
        } else {
            card.backgroundColor = NNAppAccent.card // (white; dark: the elevated grey)
            card.layer.cornerRadius = 28
            card.layer.cornerCurve = .continuous
            card.layer.shadowColor = UIColor.black.cgColor
            card.layer.shadowOpacity = backdrop == .canvas ? 0.12 : 0.25
            card.layer.shadowRadius = 24
            card.layer.shadowOffset = CGSize(width: 0, height: 8)
        }

        let icon = UIImageView()
        icon.contentMode = .scaleAspectFit
        if let app = Self.appIcon {
            icon.image = app
            icon.layer.cornerRadius = 15 // (iOS's icon shape at 64 pt)
            icon.layer.cornerCurve = .continuous
            icon.clipsToBounds = true
        } else {
            icon.image = UIImage(systemName: symbol)
            icon.tintColor = NNAppAccent.color
            icon.preferredSymbolConfiguration = .init(pointSize: 44, weight: .regular)
        }
        icon.isAccessibilityElement = false
        let iconBox = UIView() // (the stack fills its width: the icon keeps its 64 pt square, centred, for its corners)
        icon.translatesAutoresizingMaskIntoConstraints = false
        iconBox.addSubview(icon)
        let heading = UILabel()
        heading.text = title
        heading.font = UIFont(descriptor: UIFontDescriptor.preferredFontDescriptor(withTextStyle: .title2).withSymbolicTraits(.traitBold)
                              ?? UIFontDescriptor.preferredFontDescriptor(withTextStyle: .title2), size: 0)
        heading.accessibilityTraits = .header
        let body = UILabel()
        body.text = text
        body.font = .preferredFont(forTextStyle: .body)
        body.textColor = .secondaryLabel
        failure.text = failureText
        failure.font = .preferredFont(forTextStyle: .footnote)
        failure.textColor = .systemRed
        failure.isHidden = true
        for label in [heading, body, failure] {
            label.numberOfLines = 0
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
        }
        go.accessibilityHint = button == "Update" ? "Opens the new version of the app" : nil
        var rows: [UIView] = [iconBox, heading, body, go, failure]
        if let secondary {
            var plain = UIButton.Configuration.plain()
            plain.title = secondary.title
            plain.baseForegroundColor = NNAppAccent.text
            plain.buttonSize = .large
            rows.append(UIButton(configuration: plain, primaryAction: UIAction { _ in secondary.action() }))
        }
        let stack = UIStackView(arrangedSubviews: rows)
        stack.axis = .vertical
        stack.alignment = .fill
        stack.spacing = 8
        stack.setCustomSpacing(16, after: iconBox)
        stack.setCustomSpacing(24, after: body)
        stack.setCustomSpacing(4, after: go)
        stack.setCustomSpacing(4, after: failure)
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.translatesAutoresizingMaskIntoConstraints = false
        card.contentView.addSubview(stack)
        addSubview(card)
        let narrow = card.widthAnchor.constraint(equalToConstant: 360)
        narrow.priority = .defaultHigh // (360 pt, less on a narrow screen)
        NSLayoutConstraint.activate([
            iconBox.heightAnchor.constraint(equalToConstant: 64),
            icon.widthAnchor.constraint(equalToConstant: 64), icon.heightAnchor.constraint(equalToConstant: 64),
            icon.centerXAnchor.constraint(equalTo: iconBox.centerXAnchor), icon.centerYAnchor.constraint(equalTo: iconBox.centerYAnchor),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 28),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: secondary == nil ? -24 : -12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -24),
            card.centerXAnchor.constraint(equalTo: centerXAnchor),
            card.centerYAnchor.constraint(equalTo: safeAreaLayoutGuide.centerYAnchor),
            card.leadingAnchor.constraint(greaterThanOrEqualTo: safeAreaLayoutGuide.leadingAnchor, constant: 20),
            card.topAnchor.constraint(greaterThanOrEqualTo: safeAreaLayoutGuide.topAnchor, constant: 12),
            narrow,
        ])
        heading.accessibilityLabel = title
        accessibilityElements = [heading, body, go, failure] + rows.dropFirst(5)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    /// Over the whole window (its keyboard goes; the page under it keeps its fields until the user taps).
    func show(in window: UIWindow) {
        window.endEditing(true)
        frame = window.bounds
        window.addSubview(self)
        alpha = 0
        UIView.animate(withDuration: 0.2) { self.alpha = 1 }
        UIAccessibility.post(notification: .screenChanged, argument: accessibilityElements?.first)
    }

    /// The app's icon from the bundle (its largest CFBundleIconFiles), nil without one: the symbol instead.
    private static let appIcon: UIImage? = {
        let icons = Bundle.main.object(forInfoDictionaryKey: "CFBundleIcons") as? [String: Any]
        let files = (icons?["CFBundlePrimaryIcon"] as? [String: Any])?["CFBundleIconFiles"] as? [String]
        return files?.reversed().lazy.compactMap { UIImage(named: $0) }.first
    }()

    /// A presented card (G1's Server Action, the update gate): presented over full screen without an animation of its
    /// own (the card fades in), so `presentedViewController` says something is presented, as their alerts did.
    final class Controller: UIViewController {
        let card: NNUpdateCard
        init(_ card: NNUpdateCard) {
            self.card = card
            super.init(nibName: nil, bundle: nil)
            modalPresentationStyle = .overFullScreen
            modalTransitionStyle = .crossDissolve
        }
        required init?(coder: NSCoder) { fatalError("not used") }
        override func loadView() { view = card }
        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            UIAccessibility.post(notification: .screenChanged, argument: card.accessibilityElements?.first)
        }
    }
}

#if DEBUG
// Next Native Go: one prebuilt dev shell that opens any next-native app from its
// `next-native go` session. A shell whose Info.plist has `NNGo` starts on Go's home (a URL field, a QR scanner, the
// recent projects) instead of a dev server; opening a project asks its companion for `/__nn/go` (the session's
// servers and what needs a dev build), gives the project its own storage (localStorage, IndexedDB, OPFS, cookies, the
// HTTP cache) and runs the dev client as a dev build does. "Go home" in the dev menu comes back here.

import AVFoundation
import SafariServices
import UIKit

@MainActor
enum NNGo {
    nonisolated static let enabled = Bundle.main.object(forInfoDictionaryKey: "NNGo") as? Bool == true

    /// The open project's storage folder (`go/<key>` under Application Support/next-native), nil on Go's home and in
    /// other shells. Read when an islands engine starts (NNWebPlatformIOS) and for the cookie file.
    nonisolated(unsafe) static var scope: String?

    /// What `GET /__nn/go` answers (src/cli/commands/go.ts).
    struct Info: Decodable {
        struct Limit: Decodable { let what: String; let detail: String }
        let name: String
        let app: String
        let initialRoute: String?
        let server: String
        let companions: [String: String]
        let needsDevBuild: [Limit]
    }

    /// `app`: the project's key (`/__nn/go`): a new session of it (another token or port, a renamed app) takes its row.
    struct Recent: Codable, Equatable { var url: String; var name: String; var opened: Date; var app: String? = nil }

    static var recents: [Recent] {
        get { (UserDefaults.standard.data(forKey: "NNGoRecents")).flatMap { try? JSONDecoder().decode([Recent].self, from: $0) } ?? [] }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(Array(newValue.prefix(12))), forKey: "NNGoRecents") }
    }

    private static weak var homeController: NNGoHome?
    /// The tab Go's home shows (Projects 0, Showcase 1): the one a project was opened from.
    static var tab: Int {
        get { UserDefaults.standard.integer(forKey: "NNGoTab") }
        set { UserDefaults.standard.set(newValue, forKey: "NNGoTab") }
    }

    static func home() -> UIViewController {
        let home = NNGoHome()
        homeController = home
        let projects = NNGoNavigation(rootViewController: home)
        projects.navigationBar.prefersLargeTitles = true
        projects.tabBarItem = UITabBarItem(title: "Projects", image: UIImage(systemName: "qrcode"), tag: 0)
        let showcase = NNGoNavigation(rootViewController: NNGoShowcase())
        showcase.navigationBar.prefersLargeTitles = true
        showcase.tabBarItem = UITabBarItem(title: "Showcase", image: UIImage(systemName: "sparkles.rectangle.stack"), tag: 1)
        let tabs = UITabBarController()
        tabs.viewControllers = [projects, showcase]
        // `-NNGoTab 1` (automation) or the tab of the last project
        tabs.selectedIndex = min(max(tab, 0), 1)
        return tabs
    }

    // MARK: Showcase

    /// The showcase's `next-native go` session: the one set in the tab, else the build's (NN_GO_SHOWCASE: Info.plist NNGoShowcase).
    static var showcaseAddress: String? {
        get { UserDefaults.standard.string(forKey: "NNGoShowcaseAddress") ?? (Bundle.main.object(forInfoDictionaryKey: "NNGoShowcase") as? String) }
        set { UserDefaults.standard.set(newValue, forKey: "NNGoShowcaseAddress") }
    }

    /// One row of the showcase's `/showcase.json` (go/showcase/app/showcase.json/route.ts).
    struct ShowcaseEntry: Codable { let id: String; let title: String; let summary: String; let route: String; let source: String }
    private struct ShowcaseList: Decodable { let entries: [ShowcaseEntry] }

    /// The last list read (shown at once, and while the session cannot be reached).
    static var showcaseEntries: [ShowcaseEntry] {
        get { UserDefaults.standard.data(forKey: "NNGoShowcaseEntries").flatMap { try? JSONDecoder().decode([ShowcaseEntry].self, from: $0) } ?? [] }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: "NNGoShowcaseEntries") }
    }
    /// The showcase's next server (its pages and `/source/<id>`), once the session answered.
    static var showcaseServer: URL?

    /// Asks the showcase's session for its servers, then its next server for the entries.
    static func loadShowcase() async throws -> [ShowcaseEntry] {
        guard let address = showcaseAddress, let url = normalized(address) else { throw NNGoError("No showcase server is set: tap Showcase server below and enter the address go/showcase/scripts/host.sh prints.") }
        let info = try await info(url)
        guard let server = URL(string: info.server) else { throw NNGoError("The showcase session gave no server.") }
        // a first request compiles the route in next dev: longer than a project's /__nn/go
        let (data, response) = try await URLSession.shared.data(for: URLRequest(url: server.appendingPathComponent("showcase.json"), timeoutInterval: 30))
        guard (response as? HTTPURLResponse)?.statusCode == 200, let list = try? JSONDecoder().decode(ShowcaseList.self, from: data) else {
            throw NNGoError("\(server.host ?? "The server") has no showcase (/showcase.json).")
        }
        showcaseServer = server
        showcaseEntries = list.entries
        return list.entries
    }

    /// A typed or scanned address: `192.0.2.20:3101/?token=…`, with or without `http://`.
    static func normalized(_ text: String) -> URL? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }
        if s.lowercased().hasPrefix(scheme + "://") { s = "http://" + s.dropFirst(scheme.count + 3) } // the QR code's
        if !s.contains("://") { s = "http://" + s }
        guard var c = URLComponents(string: s), c.host?.isEmpty == false, ["http", "https"].contains(c.scheme?.lowercased() ?? "") else { return nil }
        if c.path.isEmpty { c.path = "/" }
        return c.url
    }

    /// The session's `/__nn/go`.
    static func info(_ url: URL) async throws -> Info {
        var info = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        info.path = "/__nn/go"
        var request = URLRequest(url: info.url!, timeoutInterval: 8)
        request.setValue("progress", forHTTPHeaderField: "X-NN-Wait")
        let data: Data, response: URLResponse
        do { (data, response) = try await URLSession.shared.data(for: request) } catch {
            throw NNGoError("Could not reach \(url.host ?? "the computer"):\(url.port.map(String.init) ?? "").\n\nIs `npx next-native go` running, and is this phone on the same Wi-Fi? (iOS asks once for Local Network access: allow it in Settings › Privacy › Local Network.)\n\n\(error.localizedDescription)")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200, let decoded = try? JSONDecoder().decode(Info.self, from: data) else {
            if status == 403 { throw NNGoError("The session refused this address (\(String(data: data, encoding: .utf8) ?? "403")). Scan the QR code again: the token changes with every session.") }
            throw NNGoError("\(url.host ?? "") answered \(status) without a Go session: start it with `npx next-native go`.")
        }
        return decoded
    }

    /// Asks the session for its servers, then opens the project (after a confirmation listing what needs a dev build) at
    /// its initial route, or at `route` (a showcase entry, `title`: not one of the recents). It is pushed on the
    /// presenter's navigation stack (Go's list).
    static func open(_ text: String, from presenter: UIViewController, route: String? = nil, title: String? = nil) async throws {
        guard let url = normalized(text) else { throw NNGoError("That is not an address. Enter the one `npx next-native go` prints, e.g. 192.0.2.20:3101/?token=…") }
        let decoded = try await info(url)
        if !decoded.needsDevBuild.isEmpty {
            let lines = decoded.needsDevBuild.map { "• \($0.what): \($0.detail)" }.joined(separator: "\n")
            let go = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
                let alert = UIAlertController(title: "\(decoded.name) needs a dev build for some parts",
                                              message: "Go has only the framework's native code. Without a dev build these do not work:\n\n\(lines)\n\nFor them: npx next-native dev ios", preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: false) })
                alert.addAction(UIAlertAction(title: "Open anyway", style: .default) { _ in done.resume(returning: true) })
                presenter.present(alert, animated: true)
            }
            if !go { return }
        }
        if route == nil {
            var list = recents.filter { $0.url != url.absoluteString && $0.name != decoded.name && $0.app != decoded.app }
            list.insert(Recent(url: url.absoluteString, name: decoded.name, opened: Date(), app: decoded.app), at: 0)
            recents = list
        }
        tab = route == nil ? 0 : 1
        try start(decoded, route: route, title: title, address: url, from: presenter)
    }

    /// The project on screen: pushed over Go's list (NNGoProject), nil on Go's home.
    private static weak var project: NNGoProject?

    /// The project opens as a screen pushed on Go's navigation stack: UIKit's push, and its back swipes (the edge, iOS 26's
    /// full width) pop it back to the list with the finger, cancellable, once the app has nothing of its own to go back to
    /// (NNGoNavigation); the keyboard leaves with it. Go's loading screen covers it until its first content (Android's
    /// twin: NNGo.kt start, the project's own activity).
    private static func start(_ info: Info, route: String?, title: String?, address: URL, from presenter: UIViewController) throws {
        guard let server = URL(string: info.server), let companion = info.companions["ios"].flatMap(URL.init(string:)) else {
            throw NNGoError("This session serves no iPhone (started with --android?): run `npx next-native go` without it.")
        }
        guard let nav = presenter.navigationController else { return }
        if let shown = project { left(shown); nav.popToRootViewController(animated: false) } // (one project at a time)
        switchStorage(to: info.app)
        NNDevConfig.current = NNDevConfig(server: server, companion: companion, initialRoute: route ?? info.initialRoute, app: info.app)
        guard let root = NNAppShell.restartForGo() else { return }
        let loading = NNGoLoading(title: title ?? info.name, subtitle: title != nil ? info.name : "\(address.host ?? "")\(address.port.map { ":\($0)" } ?? "")")
        NNDevClient.goLaunchStep = { [weak loading] in loading?.step($0) }
        let screen = NNGoProject(app: root, loading: loading)
        project = screen
        nav.pushViewController(screen, animated: true)
    }

    /// The project left the screen (popped: a back swipe, "Go home", a link): its session stops (dev client, sockets,
    /// screens), its storage is put away. Once, and never for a newer project.
    static func left(_ screen: NNGoProject) {
        guard project === screen else { return }
        project = nil
        NNDevClient.goLaunchStep = nil
        NNDevClient.stopShared()
        NNAppShell.leaveForGo()
        NNDevConfig.current = nil
        switchStorage(to: nil)
    }

    /// The QR code's scheme (`next-native go` prints `nngo://<computer>:<port>/?token=…`): the Camera app opens Go with it.
    static let scheme = "nngo"
    static var pendingLink: String?

    /// An `nngo://` link (a launch's or while running: NNSceneDelegate, NNAppShell.open): the project opens as if typed,
    /// from Go's home (over a project: Go home first). True when it was one.
    static func link(_ url: URL) -> Bool {
        guard enabled, url.scheme?.lowercased() == scheme else { return false }
        pendingLink = url.absoluteString
        tab = 0 // (the Projects tab opens it)
        if let shown = project { left(shown); shown.navigationController?.popToRootViewController(animated: false) } // over a project: its list first
        if let h = homeController {
            h.navigationController?.tabBarController?.selectedIndex = 0
            if h.isViewLoaded { h.openPending() }
        }
        return true // (a launch: the home it shows opens it)
    }

    /// The dev menu's "Go home": the project pops off Go's list as a back swipe would (NNGoProject.viewDidDisappear).
    static func goHome() {
        guard let shown = project else { return }
        guard let nav = shown.navigationController else { return left(shown) }
        nav.popToRootViewController(animated: true)
    }

    /// Each project keeps its own storage: localStorage, IndexedDB and OPFS in `go/<key>` (read by the next islands
    /// engine), its cookies in `go/<key>/cookies.plist` (the store is emptied and refilled from it), and the HTTP cache
    /// starts empty (every project is served from the same computer's address).
    private static func switchStorage(to key: String?) {
        let safe = key.map { String($0.filter { $0.isLetter || $0.isNumber }.prefix(32)) }
        scope = safe.map { "go/\($0)" }
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        NNScriptCookies.swap(to: scope.map { support.appendingPathComponent("next-native/\($0)/cookies.plist") })
        URLCache.shared.removeAllCachedResponses()
    }

    /// Application Support/next-native, or the open project's folder in it.
    nonisolated static func storageDirectory(_ base: URL) -> URL {
        scope.map { base.appendingPathComponent($0, isDirectory: true) } ?? base
    }
}

struct NNGoError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// Go's home: open a project by address or QR code, or one of the recent ones.
final class NNGoHome: UITableViewController, UITextFieldDelegate {
    private let field = UITextField()
    private var busy = false { didSet { if isViewLoaded { tableView.reloadData() } } }

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        // the navigation bar's title only: `title` would also rename the Projects tab (UIKit gives a tab's root its title)
        navigationItem.title = "Next Native Go"
        field.placeholder = "192.0.2.20:3101/?token=…"
        field.keyboardType = .URL
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.returnKeyType = .go
        field.clearButtonMode = .whileEditing
        field.delegate = self
        field.accessibilityIdentifier = "go-url"
        field.text = NNGo.recents.first?.url
        // `-NNGoOpen <address>` (simctl / devicectl launch arguments): opens it as if typed, once per launch (automation)
        if let auto = UserDefaults.standard.string(forKey: "NNGoOpen"), !Self.autoOpened {
            Self.autoOpened = true
            DispatchQueue.main.async { [weak self] in self?.connect(auto) }
        }
        openPending()
    }
    private static var autoOpened = false

    /// A scanned `nngo://` link waiting for the home (NNGo.link).
    func openPending() {
        guard let link = NNGo.pendingLink else { return }
        NNGo.pendingLink = nil
        DispatchQueue.main.async { [weak self] in self?.connect(link) }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        tableView.reloadData()
    }

    override func numberOfSections(in tableView: UITableView) -> Int { NNGo.recents.isEmpty ? 1 : 2 }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        section == 0 ? 3 : NNGo.recents.count
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        section == 0 ? "Open a project" : "Recently opened"
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        section == 0 ? "In your app's folder run npx next-native go, then scan the QR code it prints. The phone and the computer must be on the same Wi-Fi." : nil
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: indexPath.section == 0 ? .default : .subtitle, reuseIdentifier: nil)
        var content = cell.defaultContentConfiguration()
        if indexPath.section == 1 {
            let r = NNGo.recents[indexPath.row]
            content.text = r.name
            content.secondaryText = r.url
            content.secondaryTextProperties.color = .secondaryLabel
            content.image = UIImage(systemName: "clock.arrow.circlepath")
            cell.accessoryType = .disclosureIndicator
            cell.contentConfiguration = content
            return cell
        }
        switch indexPath.row {
        case 0:
            field.translatesAutoresizingMaskIntoConstraints = false
            cell.contentView.addSubview(field)
            NSLayoutConstraint.activate([
                field.leadingAnchor.constraint(equalTo: cell.contentView.layoutMarginsGuide.leadingAnchor),
                field.trailingAnchor.constraint(equalTo: cell.contentView.layoutMarginsGuide.trailingAnchor),
                field.topAnchor.constraint(equalTo: cell.contentView.topAnchor),
                field.bottomAnchor.constraint(equalTo: cell.contentView.bottomAnchor),
                field.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            ])
            cell.selectionStyle = .none
            return cell
        case 1:
            content.text = busy ? "Connecting…" : "Connect"
            content.textProperties.color = .tintColor
            content.image = UIImage(systemName: "link")
            if busy { let spinner = UIActivityIndicatorView(style: .medium); spinner.startAnimating(); cell.accessoryView = spinner }
        default:
            content.text = "Scan QR code"
            content.textProperties.color = .tintColor
            content.image = UIImage(systemName: "qrcode.viewfinder")
        }
        cell.contentConfiguration = content
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        if indexPath.section == 1 { return connect(NNGo.recents[indexPath.row].url) }
        if indexPath.row == 1 { connect(field.text ?? "") }
        if indexPath.row == 2 { scan() }
    }

    override func tableView(_ tableView: UITableView, trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath) -> UISwipeActionsConfiguration? {
        guard indexPath.section == 1 else { return nil }
        return UISwipeActionsConfiguration(actions: [UIContextualAction(style: .destructive, title: "Remove") { [weak self] _, _, done in
            NNGo.recents.remove(at: indexPath.row)
            self?.tableView.reloadData()
            done(true)
        }])
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        connect(textField.text ?? "")
        return false
    }

    private func connect(_ text: String) {
        guard !busy else { return }
        field.resignFirstResponder()
        field.text = text
        busy = true
        Task {
            defer { busy = false }
            do { try await NNGo.open(text, from: self) } catch {
                let alert = UIAlertController(title: "Could not open the project", message: error.localizedDescription, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                present(alert, animated: true)
            }
        }
    }

    private func scan() {
        let scanner = NNGoScanner { [weak self] code in self?.connect(code) }
        present(UINavigationController(rootViewController: scanner), animated: true)
    }
}

/// Go's Showcase tab: the hosted showcase app's entries (title, one sentence); a tap opens the showcase at the entry's
/// page, its source button shows the entry's files in Safari. The list comes from the showcase's session
/// (`/showcase.json`); the last one read shows at once.
final class NNGoShowcase: UITableViewController {
    private var entries = NNGo.showcaseEntries
    private var status: String?
    private var loading = false
    private var opening: String?

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Showcase"
        refreshControl = UIRefreshControl(frame: .zero, primaryAction: UIAction { [weak self] _ in self?.load() })
        load() // (`-NNGoShowcaseOpen <id>`, automation: opens that entry once the list is read, once per launch)
    }
    private static var autoOpened = false

    private func load() {
        guard !loading else { return }
        loading = true
        Task {
            do {
                entries = try await NNGo.loadShowcase()
                status = nil
            } catch {
                status = error.localizedDescription
            }
            loading = false
            refreshControl?.endRefreshing()
            tableView.reloadData()
            if let id = UserDefaults.standard.string(forKey: "NNGoShowcaseOpen"), !Self.autoOpened, let e = entries.first(where: { $0.id == id }) {
                Self.autoOpened = true
                open(e)
            }
        }
    }

    override func numberOfSections(in tableView: UITableView) -> Int { 2 }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { section == 0 ? entries.count : 1 }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        section == 0 ? "Built with next-native, one Next.js app" : nil
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        if section == 0 { return status ?? (entries.isEmpty ? (loading ? "Loading…" : nil) : "Each one opens the showcase app at that page. To come back here, swipe back on its first page.") }
        return "The showcase is a next-native go session (go/showcase/scripts/host.sh)."
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        var content = cell.defaultContentConfiguration()
        if indexPath.section == 1 {
            content.text = "Showcase server"
            content.secondaryText = NNGo.showcaseAddress.flatMap(NNGo.normalized).map { "\($0.host ?? ""):\($0.port.map(String.init) ?? "")" } ?? "Not set"
            content.secondaryTextProperties.color = .secondaryLabel
            content.image = UIImage(systemName: "server.rack")
            cell.contentConfiguration = content
            cell.accessoryType = .disclosureIndicator
            return cell
        }
        let e = entries[indexPath.row]
        content.text = e.title
        content.textProperties.font = .preferredFont(forTextStyle: .headline)
        content.secondaryText = e.summary
        content.secondaryTextProperties.color = .secondaryLabel
        content.secondaryTextProperties.numberOfLines = 0
        content.textToSecondaryTextVerticalPadding = 3
        cell.contentConfiguration = content
        cell.accessibilityIdentifier = "showcase-\(e.id)"
        if opening == e.id {
            let spinner = UIActivityIndicatorView(style: .medium)
            spinner.startAnimating()
            cell.accessoryView = spinner
        } else {
            let source = UIButton(type: .system, primaryAction: UIAction(title: "Source", image: UIImage(systemName: "chevron.left.forwardslash.chevron.right")) { [weak self] _ in self?.showSource(e) })
            source.accessibilityLabel = "View source of \(e.title)"
            source.sizeToFit()
            cell.accessoryView = source
        }
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        if indexPath.section == 1 { return editServer() }
        open(entries[indexPath.row])
    }

    private func open(_ e: NNGo.ShowcaseEntry) {
        guard opening == nil, let address = NNGo.showcaseAddress else { return }
        opening = e.id
        tableView.reloadData()
        Task {
            defer { opening = nil; tableView.reloadData() }
            do { try await NNGo.open(address, from: self, route: e.route, title: e.title) } catch {
                let alert = UIAlertController(title: "Could not open \(e.title)", message: error.localizedDescription, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                present(alert, animated: true)
            }
        }
    }

    private func showSource(_ e: NNGo.ShowcaseEntry) {
        Task {
            if NNGo.showcaseServer == nil { _ = try? await NNGo.loadShowcase() }
            guard let server = NNGo.showcaseServer, let url = NNGoSource.url(e.source, server: server) else {
                let message = NNGo.showcaseServer == nil ? status : "Its source \"\(e.source)\" is not a page of the showcase server."
                let alert = UIAlertController(title: "The showcase server is not reachable", message: message, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                return present(alert, animated: true)
            }
            present(SFSafariViewController(url: url), animated: true)
        }
    }

    private func editServer() {
        let alert = UIAlertController(title: "Showcase server", message: "The address go/showcase/scripts/host.sh prints.", preferredStyle: .alert)
        alert.addTextField { f in
            f.text = NNGo.showcaseAddress
            f.keyboardType = .URL
            f.autocapitalizationType = .none
            f.autocorrectionType = .no
        }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        if UserDefaults.standard.string(forKey: "NNGoShowcaseAddress") != nil, Bundle.main.object(forInfoDictionaryKey: "NNGoShowcase") != nil {
            alert.addAction(UIAlertAction(title: "Use the app's", style: .default) { [weak self] _ in
                UserDefaults.standard.removeObject(forKey: "NNGoShowcaseAddress")
                self?.load()
            })
        }
        alert.addAction(UIAlertAction(title: "Save", style: .default) { [weak self, weak alert] _ in
            let text = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespaces) ?? ""
            NNGo.showcaseAddress = text.isEmpty ? nil : text
            self?.load()
        })
        present(alert, animated: true)
    }
}

/// The camera, until a QR code shows up (AVFoundation's metadata output).
final class NNGoScanner: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let session = AVCaptureSession()
    private let found: (String) -> Void
    private var done = false

    init(found: @escaping (String) -> Void) {
        self.found = found
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Scan the QR code"
        view.backgroundColor = .black
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async { [weak self] in granted ? self?.startCamera() : self?.say("Allow the camera in Settings › Next Native Go, or type the address.") }
        }
    }

    private func startCamera() {
        guard let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else {
            return say("No camera here (a simulator?): type the address instead.")
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return say("The camera cannot read codes.") }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        let session = self.session
        DispatchQueue.global(qos: .userInitiated).async { session.startRunning() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        view.layer.sublayers?.compactMap { $0 as? AVCaptureVideoPreviewLayer }.forEach { $0.frame = view.bounds }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let session = self.session
        DispatchQueue.global(qos: .userInitiated).async { session.stopRunning() }
    }

    nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        let code = objects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }.first
        MainActor.assumeIsolated {
            guard !done, let code else { return }
            done = true
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            dismiss(animated: true) { [found] in found(code) }
        }
    }

    private func say(_ text: String) {
        let label = UILabel()
        label.text = text
        label.textColor = .white
        label.numberOfLines = 0
        label.textAlignment = .center
        label.frame = view.bounds.insetBy(dx: 32, dy: 0)
        label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(label)
    }
}
/// A tab of Go's home: the projects pushed on it (NNGoProject) show without Go's bar, and UIKit's edge swipe pops one only
/// when the app has nothing of its own to go back to (NNRouter.atRoot): its pages, documents, sheets and overlays first.
/// iOS 26's full-width swipe never pops a project: at the app's root a drag is the page's (a lifted icon, a chart's
/// tooltip), as in the app built on its own, whose root has no back swipe.
final class NNGoNavigation: UINavigationController, UINavigationControllerDelegate, UIGestureRecognizerDelegate {
    override func viewDidLoad() {
        super.viewDidLoad()
        delegate = self
        interactivePopGestureRecognizer?.delegate = self // (also keeps the swipe with the bar hidden)
        if #available(iOS 26, *) { interactiveContentPopGestureRecognizer?.delegate = self }
    }

    func navigationController(_ nav: UINavigationController, willShow controller: UIViewController, animated: Bool) {
        nav.setNavigationBarHidden(controller is NNGoProject, animated: animated)
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard viewControllers.count > 1, transitionCoordinator == nil else { return false }
        guard let project = topViewController as? NNGoProject else { return true }
        if #available(iOS 26, *), gesture === interactiveContentPopGestureRecognizer { return false }
        return project.router?.atRoot ?? true
    }

    override var childForStatusBarStyle: UIViewController? { topViewController }
    override var childForStatusBarHidden: UIViewController? { topViewController }
    override var childForHomeIndicatorAutoHidden: UIViewController? { topViewController }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { topViewController?.supportedInterfaceOrientations ?? .all }
}

/// A project pushed over Go's list: the app's navigation stack (NNAppShell.restartForGo) inside, Go's loading screen over
/// it until its first content. Popped (a back swipe, "Go home"), its session ends (NNGo.left).
final class NNGoProject: UIViewController {
    let app: UIViewController
    private let loading: NNGoLoading
    var router: NNRouter? { app as? NNRouter }

    init(app: UIViewController, loading: NNGoLoading) {
        self.app = app
        self.loading = loading
        super.init(nibName: nil, bundle: nil)
        hidesBottomBarWhenPushed = true
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        addChild(app)
        app.view.frame = view.bounds
        app.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(app.view)
        app.didMove(toParent: self)
        loading.frame = view.bounds
        loading.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(loading)
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isMovingFromParent { NNGo.left(self) }
    }

    override var childForStatusBarStyle: UIViewController? { app }
    override var childForStatusBarHidden: UIViewController? { app }
    override var childForHomeIndicatorAutoHidden: UIViewController? { app }
    override var childForScreenEdgesDeferringSystemGestures: UIViewController? { app }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { app.supportedInterfaceOrientations }
}

/// Opening a project: its name, where it comes from, and the launch's steps (NNDevClient.goLaunchStep) until its first
/// content shows, then it fades out (Android's twin: NNGo.kt LoadingView).
final class NNGoLoading: UIView {
    private let bar = UIProgressView(progressViewStyle: .default)
    private let status = UILabel()

    init(title: String, subtitle: String) {
        super.init(frame: .zero)
        backgroundColor = .systemGroupedBackground
        accessibilityIdentifier = "go-loading"
        let name = UILabel()
        name.text = title
        name.font = .systemFont(ofSize: 26, weight: .bold)
        name.textAlignment = .center
        name.numberOfLines = 0
        name.accessibilityIdentifier = "go-loading-title"
        let from = UILabel()
        from.text = subtitle
        from.font = .systemFont(ofSize: 14)
        from.textColor = .secondaryLabel
        from.textAlignment = .center
        bar.progress = 0.08
        status.text = "Connecting…"
        status.font = .systemFont(ofSize: 14)
        status.textColor = .secondaryLabel
        status.textAlignment = .center
        let column = UIStackView(arrangedSubviews: [name, from, bar, status])
        column.axis = .vertical
        column.setCustomSpacing(4, after: name)
        column.setCustomSpacing(24, after: from)
        column.setCustomSpacing(12, after: bar)
        column.translatesAutoresizingMaskIntoConstraints = false
        addSubview(column)
        NSLayoutConstraint.activate([
            column.centerYAnchor.constraint(equalTo: centerYAnchor),
            column.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 40),
            column.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -40),
        ])
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    /// NNDevClient's launch milestones.
    func step(_ name: String) {
        switch name {
        case "client": set(0.15, "Downloading the app…")
        case "bundle": set(0.5, "Starting the app…")
        case "request": set(0.65, "Loading the page…")
        case "rows": set(0.85, "Showing the page…")
        case "content":
            set(1, "Ready")
            UIView.animate(withDuration: 0.15, animations: { self.alpha = 0 }) { _ in self.removeFromSuperview() }
        case "failed": removeFromSuperview() // (the dev overlay says why)
        default: break
        }
    }

    private func set(_ p: Float, _ text: String) {
        guard p >= bar.progress else { return }
        bar.setProgress(p, animated: true)
        status.text = text
    }
}
#endif

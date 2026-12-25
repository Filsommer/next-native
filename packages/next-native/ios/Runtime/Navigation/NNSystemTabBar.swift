// The system tab bar (`native-tabbar` on a next-native/tab-bar TabBar.Root, SPEC §10.0 item 5): UIKit's own UITabBar, so
// it looks and behaves as the platform's (Liquid Glass on iOS 26, the press bubble, dragging across tabs, Dynamic Type,
// accessibility). Its items are the TabBar's: the label, the SF Symbol of `symbol` (selected: `<symbol>.fill` when it
// exists) or the inline `<svg>` icon as a template image, the badge; a TabBar.Action is an item that is never selected (a
// tap runs it: the app's element gets the click). The tint is the current tab's CSS color.
//
// The bar is a standalone UITabBar at the bottom of the router's view, above its one screen: the content stays the
// router's document (one screen, layouts persist, SPEC §10.4), which the bar's glass shows through. It is the bar a
// UITabBarController shows (the same pixels), without a controller: no child view controllers, no container views joining
// the window, which cost ~5 ms more of the launch's first frame in the simulator.

import UIKit

@MainActor
final class NNSystemTabBar: NSObject, UITabBarDelegate {
    let tabBar = NNSystemTabBarView()
    private var items: [UITabBarItem] = []
    private var signature: [NNTabBar.Item.Signature] = []
    private var actions: [Bool] = []
    /// A tab item was tapped (the selected one too: a re-tap), by index among the items.
    var onSelect: ((Int) -> Void)?
    /// An action item was tapped.
    var onAction: ((Int) -> Void)?
    /// The bar laid out (the router updates the screen's insets).
    var onLayout: (() -> Void)? {
        get { tabBar.onLayout }
        set { tabBar.onLayout = newValue }
    }

    override init() {
        super.init()
        tabBar.delegate = self
        tabBar.shouldSelect = { [weak self] item in
            guard let self, let i = self.items.firstIndex(where: { $0 === item }), self.actions[i] else { return true }
            self.onAction?(i)
            return false
        }
    }

    /// Brings the items in line with the tab bar's: rebuilt when a label, symbol or icon changed, badges in place;
    /// `selected` is the current tab's index.
    func update(_ bar: NNTabBar, selected: Int?, tint: UIColor?) {
        let signature = bar.items.map(\.signature)
        if signature != self.signature {
            self.signature = signature
            actions = bar.items.map(\.isAction)
            items = bar.items.map(Self.tabBarItem)
            tabBar.setItems(items, animated: false)
        }
        for (tabItem, item) in zip(items, bar.items) {
            if tabItem.badgeValue != item.badge { tabItem.badgeValue = item.badge }
            if tabItem.accessibilityIdentifier != item.testId { tabItem.accessibilityIdentifier = item.testId }
        }
        if let selected, selected < items.count, tabBar.selectedItem !== items[selected] { tabBar.select(items[selected]) }
        if let tint, tabBar.tintColor != tint { tabBar.tintColor = tint }
    }

    /// NNTabBench: the item at `index` selected as a touch selects it (the delegate is told by the router).
    func select(index: Int) {
        guard index < items.count, !actions[index] else { return }
        tabBar.select(items[index])
    }

    /// Places the bar at the bottom of `container` (its height includes the bottom safe area once it is in the window).
    func layout(in container: UIView) {
        let bounds = container.bounds
        let height = tabBar.sizeThatFits(bounds.size).height
        var frame = CGRect(x: bounds.minX, y: bounds.maxY - height, width: bounds.width, height: height)
        // (in the window above a persistent sheet: NNRouter.placeSystemTabBar)
        if let parent = tabBar.superview, parent !== container { frame = container.convert(frame, to: parent) }
        if tabBar.frame != frame { tabBar.frame = frame }
        if tabBar.window != nil { Self.rememberSymbolTraits(tabBar.traitCollection) }
    }

    /// The item's image and selected image: the SF Symbol of `symbol` (selected: `<symbol>.fill` when it exists), else
    /// the inline `<svg>` icon as a template image (also NNTabBarHost's).
    static func images(for item: NNTabBar.Item) -> (UIImage?, UIImage?) {
        if let symbol = item.symbol, let regular = symbolImage(symbol) { return (regular, symbolImage(symbol + ".fill") ?? regular) }
        let image = item.icon.flatMap { NNInlineSVGView.image(of: $0, size: CGSize(width: 25, height: 25)) }
        return (image, image)
    }

    private static func tabBarItem(_ item: NNTabBar.Item) -> UITabBarItem {
        let (image, selected) = images(for: item)
        let tabItem = UITabBarItem(title: item.label, image: image, selectedImage: selected)
        tabItem.badgeValue = item.badge
        tabItem.accessibilityIdentifier = item.testId
        return tabItem
    }

    // MARK: Launch

    /// SF Symbol images by name, made off the main thread while the launch builds the first screen (`prewarm`): the
    /// first lookups load the symbol catalog, a few ms the first frame does not wait for then.
    nonisolated private static let symbolLock = NSLock()
    nonisolated(unsafe) private static var symbolImages: [String: UIImage?] = [:]

    /// The symbol configuration iOS 26's tab bar gives its items' image views (`preferredSymbolConfiguration`: 18 pt,
    /// medium, large scale): the prewarm draws each symbol with it, so the glyphs the bar draws in the first frame are in
    /// Core UI's caches (the first commit −2.9 ms in the simulator). Another
    /// iOS version's bar draws at its own size: the prewarm then only loads the symbols, as before.
    nonisolated private static let barSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 18, weight: .medium, scale: .large)
    /// The traits the bar drew its symbols with at the last launch (display scale, idiom, light or dark, Dynamic Type
    /// size), which the prewarm draws for; before a launch had a system tab bar, 3x and 2x phone, light, default size.
    nonisolated private static let symbolTraitsKey = "NNSystemTabBarSymbolTraits"
    private static var symbolTraitsRemembered = false

    private static func rememberSymbolTraits(_ traits: UITraitCollection) {
        guard !symbolTraitsRemembered, traits.displayScale > 0 else { return }
        symbolTraitsRemembered = true
        let value: [String: Any] = ["scale": Double(traits.displayScale), "idiom": traits.userInterfaceIdiom.rawValue,
                                    "style": traits.userInterfaceStyle.rawValue, "size": traits.preferredContentSizeCategory.rawValue]
        if (UserDefaults.standard.dictionary(forKey: symbolTraitsKey) as NSDictionary?) != (value as NSDictionary) {
            UserDefaults.standard.set(value, forKey: symbolTraitsKey)
        }
    }

    /// The launch parsed the first screen's payload (NNLaunch, background): the symbols of the next-native/tab-bar parts
    /// a server component renders in it (`symbol`, and `<symbol>.fill` for the selected look) are looked up and drawn the
    /// way the bar draws them on another thread (UIImage, UITraitCollection and UIGraphicsImageRenderer are thread-safe),
    /// so the system tab bar built in the first layout finds them.
    nonisolated static func prewarmSymbols(in tree: [NNNode]) {
        var names: [String] = []
        func walk(_ nodes: [NNNode]) {
            for node in nodes {
                switch node {
                case .element(_, _, let props, let children):
                    walkProps(props)
                    walk(children)
                case .client(let ref, _, let props, let children):
                    if ref.builtin == NNModuleMap.tabBarBuiltin, let symbol = props["symbol"]?.string { names += [symbol, symbol + ".fill"] }
                    walkProps(props)
                    walk(children)
                case .suspense(let fallback, let children):
                    walk(fallback)
                    walk(children)
                default:
                    break
                }
            }
        }
        func walkProps(_ props: NNObject) {
            for value in props.values { if case .nodes(let nodes) = value { walk(nodes) } } // `render={<TabBar.Action …/>}`
        }
        walk(tree)
        guard !names.isEmpty else { return }
        DispatchQueue.global(qos: .userInteractive).async {
            let last = UserDefaults.standard.dictionary(forKey: symbolTraitsKey)
            let scales: [Double] = (last?["scale"] as? Double).map { [$0] } ?? [3, 2]
            let idiom = (last?["idiom"] as? Int).flatMap(UIUserInterfaceIdiom.init(rawValue:)) ?? .phone
            let style = (last?["style"] as? Int).flatMap(UIUserInterfaceStyle.init(rawValue:)) ?? .light
            let size = (last?["size"] as? String).map(UIContentSizeCategory.init(rawValue:)) ?? .large
            let configured = scales.map { (scale: Double) -> (config: UIImage.SymbolConfiguration, format: UIGraphicsImageRendererFormat) in
                let traits = UITraitCollection { t in
                    t.displayScale = CGFloat(scale)
                    t.userInterfaceIdiom = idiom
                    t.userInterfaceStyle = style
                    t.preferredContentSizeCategory = size
                    t.displayGamut = .P3
                }
                return (config: barSymbolConfiguration.applying(UIImage.SymbolConfiguration(traitCollection: traits)),
                        format: UIGraphicsImageRendererFormat(for: traits))
            }
            for name in names {
                let image = UIImage(systemName: name)
                symbolLock.withLock { symbolImages[name] = image }
                for (config, format) in configured {
                    guard let drawn = UIImage(systemName: name, withConfiguration: config) else { continue }
                    _ = UIGraphicsImageRenderer(size: drawn.size, format: format).image { _ in drawn.draw(at: .zero) }
                }
            }
        }
    }

    private static func symbolImage(_ name: String) -> UIImage? {
        if let cached = symbolLock.withLock({ symbolImages[name] }) { return cached }
        return UIImage(systemName: name)
    }

    // MARK: UITabBarDelegate

    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        guard let i = items.firstIndex(where: { $0 === item }) else { return }
        onSelect?(i)
    }
}

/// The system tab bar's view: a UITabBar whose action items are never selected (a tap runs the action and the current
/// tab stays selected, as a UITabBarController's `shouldSelect` returning false does), and that reports its layouts.
final class NNSystemTabBarView: UITabBar {
    /// Whether a touch may select `item` (false for an action, which it runs).
    var shouldSelect: ((UITabBarItem) -> Bool)?
    var onLayout: (() -> Void)?

    /// UIKit selects the touched item through this setter.
    override var selectedItem: UITabBarItem? {
        get { super.selectedItem }
        set {
            if let item = newValue, item !== super.selectedItem, shouldSelect?(item) == false { return }
            super.selectedItem = newValue
        }
    }

    /// Selects `item` from code (the router's current tab), never asking `shouldSelect`.
    func select(_ item: UITabBarItem) {
        super.selectedItem = item
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        onLayout?()
    }
}

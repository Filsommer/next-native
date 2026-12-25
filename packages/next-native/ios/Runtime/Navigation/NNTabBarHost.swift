// The system tab bar where the platform's is not a bottom bar (SPEC §10.4 "Tabs"):
// on the iPad a UITabBarController shows its tabs in a floating bar at the top (a bottom bar in compact widths, a sidebar
// with `--native-tabbar: sidebar`), and on the iPhone Duo (iOS 27.1) in the vertical bar on the trailing edge, beside
// the status bar, folded and unfolded. A standalone UITabBar (NNSystemTabBar, what iPhones get: no controller, cheaper
// at launch) stays a bottom bar there, so these devices get the controller: the system decides where the bar goes, live,
// through every fold, rotation and window resize.
//
// The router's one screen (one document, layouts persist: SPEC §10.4) is shown in the selected tab: each UITab's view
// controller is an empty slot, and the screen moves into the selected one as UIKit shows it. The router still does
// the tab mechanics (per-tab stacks inside the document); the controller only shows the bar and gives the content its
// room as safe area (the top bar's height on the iPad, the vertical bar's width on the Duo).
//
// iPhones get it too when the tab bar asks to shrink on scroll (`--native-tabbar-minimize`, iOS 26+): the minimize
// behaviour is the controller's (`tabBarMinimizeBehavior`, following the selected tab's content scroll view: the
// screen's document scroll view), a standalone UITabBar has none. The controller's launch cost is then the app's choice.
// So do apps with code of their own for the bar (NNTabBarCustomizing, iOS 18+): the hook gets this controller.

import UIKit

@MainActor
final class NNTabBarHost: UITabBarController, UITabBarControllerDelegate {
    /// A tab item was tapped (a re-tap of the selected one too), by index among the items.
    var onSelect: ((Int) -> Void)?
    /// An action item was tapped (never selected).
    var onAction: ((Int) -> Void)?
    /// The bar's placement or size changed (the router updates the screen's insets).
    var onLayout: (() -> Void)?
    /// The router's screen, shown in the selected tab's slot.
    weak var content: UIViewController?
    private var signature: [NNTabBar.Item.Signature] = []
    private var actions: [Bool] = []
    private var sidebarMode = false
    /// The bar minimizes on scroll: the selected slot names the screen's scroll view as its content (`placeContent`).
    private var minimizes = false
    /// The behaviour the document asks for (`--native-tabbar-minimize`); `.never` while a persistent sheet rests on the
    /// bar (`keepBar`). Raw values of UITabBarController.MinimizeBehavior (iOS 26+).
    private var wantedMinimize: Int?
    /// The CSS's behaviour as last applied (a hook's own stays until the CSS changes).
    private var cssMinimize: Int?
    /// The app's own code for the bar (NNTabBarCustomizing), made with the controller; nil without one.
    private let hook = NNTabBarHook.current.map { $0.init() }
    /// What next-native last wrote to the bar: it writes again only when its own value changed, so the hook's stays.
    private var applied: (badges: [String?], tint: UIColor?) = ([], nil)
    private var context: NNTabBarContext?
    private var hookPlacement = ""
    private var updating = 0
    private var ownTabs: [AnyObject] = []
    private var ownSelected: Int?
    private var told: NNTabBarContext.Tab?
    /// The bar's views while a persistent sheet rests on the bar: moved into the window above the sheet's container, and
    /// where they came from.
    private var barHome: (view: UIView, superview: UIView, index: Int)?
    /// That sheet's container.
    private weak var barContainer: UIView?

    /// Whether this device shows a tab bar controller's bar elsewhere than at the bottom (decided once, at the first system
    /// tab bar): an iPad (iOS 18+: the floating top bar), or a display with iOS 27.1's vertical bar (the iPhone Duo). iOS 17
    /// iPads show a bottom bar, as the standalone bar does. `-NNTabBarHost YES|NO` forces it (measurements, tests).
    /// A bar that minimizes on scroll (`minimizes`) needs the controller on iOS 26+ (before: no such behaviour, the
    /// standalone bar), the app's own code for the bar (NNTabBarHook) on iOS 18+.
    static func wanted(_ traits: UITraitCollection, minimizes: Bool = false) -> Bool {
        if UserDefaults.standard.object(forKey: "NNTabBarHost") != nil { return UserDefaults.standard.bool(forKey: "NNTabBarHost") }
        guard #available(iOS 18, *) else { return false }
        if traits.userInterfaceIdiom == .pad { return true }
        if minimizes, #available(iOS 26, *) { return true }
        if NNTabBarHook.current != nil { return true }
        #if compiler(>=6.4)
        // A wide layout can request its first system bar mid-unfold, before the scene
        // has a verticalBarEdge. The router caches this choice, so use the stable device
        // kind too and let UIKit position the controller's bar as the display settles.
        if #available(iOS 27.1, *), traits.verticalBarEdge != .unspecified || NNRuntime.device["kind"] == "foldable" { return true }
        #endif
        return false
    }

    /// `-NNTabBarSidebar YES`: the sidebar mode whatever the CSS says (screenshots, tests).
    private static let forcesSidebar = UserDefaults.standard.bool(forKey: "NNTabBarSidebar")

    override func viewDidLoad() {
        super.viewDidLoad()
        delegate = self
        view.backgroundColor = nil
        guard hook != nil else { return }
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitHorizontalSizeClass.self, UITraitVerticalSizeClass.self,
                                 UITraitPreferredContentSizeCategory.self, UITraitAccessibilityContrast.self]) { (host: NNTabBarHost, _: UITraitCollection) in
            host.runHook(.traits)
        }
    }

    /// Brings the tabs in line with the bar's (rebuilt when a label, symbol or icon changed; badges in place) and selects
    /// `selected` (the router's current tab, by index among the items).
    func update(_ bar: NNTabBar, selected: Int?, tint: UIColor?, sidebar: Bool) {
        guard #available(iOS 18, *) else { return }
        updating += 1 // (setting the tabs lays the page out, which syncs again: the hook runs once, after the outer pass)
        defer { updating -= 1 }
        let signature = bar.items.map(\.signature)
        var rebuilt = false
        var wrote: NNTabBarContext.Reason?
        if signature != self.signature {
            wrote = .tabs
            self.signature = signature
            let kinds = bar.items.map(\.isAction)
            if kinds == actions, tabs.count == kinds.count {
                // the same tabs with another label or icon (an island's item rendered): updated in place, so the tabs
                // keep their view controllers (a new one did not get the iPad's top bar as safe area)
                for (tab, item) in zip(tabs, bar.items) {
                    let (image, selectedImage) = NNSystemTabBar.images(for: item)
                    if tab.title != item.label { tab.title = item.label }
                    tab.image = image
                    #if compiler(>=6.4) // UITab.selectedImage: the iOS 27 SDK (Xcode 26.4.1's has none)
                    if #available(iOS 26.1, *) { tab.selectedImage = selectedImage !== image ? selectedImage : nil }
                    #endif
                }
            } else {
                actions = kinds
                let tabs = bar.items.enumerated().map { i, item -> UITab in
                    let (image, selectedImage) = NNSystemTabBar.images(for: item)
                    let tab = UITab(title: item.label, image: image, identifier: item.testId ?? "nn-tab-\(i)") { [weak self] _ in
                        let slot = NNTabSlot()
                        slot.onSafeAreaChange = { [weak self] in self?.onLayout?() }
                        return slot
                    }
                    #if compiler(>=6.4)
                    if #available(iOS 26.1, *), selectedImage !== image { tab.selectedImage = selectedImage }
                    #endif
                    tab.userInfo = i
                    return tab
                }
                setTabs(tabs, animated: false)
                rebuilt = true
            }
        }
        let badges = bar.items.map(\.badge)
        for (i, (tab, item)) in zip(tabs, bar.items).enumerated() {
            if rebuilt || i >= applied.badges.count || applied.badges[i] != item.badge { tab.badgeValue = item.badge; wrote = .tabs }
            if tab.accessibilityIdentifier != item.testId { tab.accessibilityIdentifier = item.testId } // UI tests' handle
        }
        applied.badges = badges
        let sidebar = sidebar || Self.forcesSidebar
        if sidebar != sidebarMode {
            wrote = wrote ?? .style
            sidebarMode = sidebar
            mode = sidebar ? .tabSidebar : .automatic
        }
        if let selected, selected < tabs.count, selectedTab !== tabs[selected] { selectedTab = tabs[selected] }
        if rebuilt, !isTabBarHidden {
            // new tabs' view controllers do not get the iPad's floating bar as safe area until the bar shows again
            setTabBarHidden(true, animated: false)
            setTabBarHidden(false, animated: false)
        }
        if #available(iOS 26, *) {
            let behavior: UITabBarController.MinimizeBehavior = switch bar.minimize {
            case .never: .never
            case .onScrollDown: .onScrollDown
            case .onScrollUp: .onScrollUp
            case .automatic: .automatic
            }
            if behavior.rawValue != cssMinimize {
                wrote = wrote ?? .style
                cssMinimize = behavior.rawValue
                wantedMinimize = behavior.rawValue
                minimizes = behavior != .never
                applyMinimize()
            }
        }
        if let tint, applied.tint != tint {
            wrote = wrote ?? .style
            applied.tint = tint
            tabBar.tintColor = tint
            view.tintColor = tint // the iPad's floating bar and sidebar follow the controller's tint (the slots keep the default)
        }
        ownSelected = selected
        if hook != nil, updating == 1 {
            ownTabs = tabs
            let tabs = bar.items.enumerated().map { NNTabBarContext.Tab(href: $1.href, label: $1.label, badge: $1.badge, index: $0) }
            let first = context == nil
            context = NNTabBarContext(reason: .setup, tabs: tabs, selected: selected.flatMap { $0 < tabs.count ? tabs[$0] : nil }, tint: applied.tint, placement: hookPlacement)
            if let reason = first ? .setup : wrote { runHook(reason) } else { guardOwnership() }
            if let now = context?.selected, now.index != told?.index || now.href != told?.href {
                told = now
                callHook { hook?.didSelect(now, in: self) }
                guardOwnership()
            }
        }
        placeContent()
    }

    // MARK: The app's own code (NNTabBarCustomizing)

    /// The title the item at `index` shows (a hook may have changed it).
    func title(at index: Int) -> String? {
        guard #available(iOS 18, *), index < tabs.count else { return nil }
        return tabs[index].title
    }

    /// The hook runs after next-native's writes, so what it sets wins; what it must not change is put back.
    private func runHook(_ reason: NNTabBarContext.Reason) {
        guard let hook, let c = context else { return }
        hookPlacement = tabBar.window == nil && traitCollection.userInterfaceIdiom == .phone ? "bottom" : placement // (launch: no window yet)
        let context = NNTabBarContext(reason: reason, tabs: c.tabs, selected: c.selected, tint: c.tint, placement: hookPlacement)
        self.context = context
        // a persistent sheet holds the minimize behaviour at `.never` (keepBar): the hook sees and sets the one after it
        if #available(iOS 26, *), barHome != nil, let wanted = wantedMinimize { tabBarMinimizeBehavior = .init(rawValue: wanted) ?? .never }
        callHook { hook.configure(self, context: context) }
        if #available(iOS 26, *) {
            wantedMinimize = tabBarMinimizeBehavior.rawValue
            minimizes = tabBarMinimizeBehavior != .never
            applyMinimize()
        }
        guardOwnership()
        onLayout?() // (an accessory added or removed: the page's room)
    }

    /// The tabs, the selection and the delegate are the router's: a hook that replaced them gets them back (and a log line).
    private func guardOwnership() {
        guard #available(iOS 18, *), hook != nil else { return }
        if delegate !== self {
            NSLog("next-native: NNTabBarCustomizing: the tab bar controller's delegate is next-native's (put back); selections reach didSelect(_:in:)")
            delegate = self
        }
        if tabs.map(ObjectIdentifier.init) != ownTabs.map(ObjectIdentifier.init), let own = ownTabs as? [UITab] {
            NSLog("next-native: NNTabBarCustomizing: the tabs are the app's TabBar.Root's (put back)")
            setTabs(own, animated: false)
        }
        if let i = ownSelected, i < tabs.count, selectedTab !== tabs[i], touched == nil {
            NSLog("next-native: NNTabBarCustomizing: the selected tab is the router's (put back); open a tab with NNAppLinks.open(href)")
            selectedTab = tabs[i]
        }
    }

    /// The accessory belongs to the bar: while the bar is hidden (a page outside its layout) UIKit would leave it alone at
    /// the bottom (measured:), so it is kept here and comes back with the bar. The
    /// app's code finds and sets its accessory on the controller as ever, from `configure` or at any other time (a module).
    private var keptAccessory: AnyObject?

    @available(iOS 26, *)
    override var bottomAccessory: UITabAccessory? {
        get { keptAccessory as? UITabAccessory ?? super.bottomAccessory }
        set { setBottomAccessory(newValue, animated: false) }
    }

    @available(iOS 26, *)
    override func setBottomAccessory(_ accessory: UITabAccessory?, animated: Bool) {
        if hook != nil, isTabBarHidden { keptAccessory = accessory } else { super.setBottomAccessory(accessory, animated: animated) }
    }

    private func callHook(_ body: () -> Void) {
        body()
        if #available(iOS 18, *) { keepAccessory(isTabBarHidden) } // (it may have hidden the bar, or shown it)
    }

    /// The bar was hidden (`keep`) or shows again.
    private func keepAccessory(_ keep: Bool) {
        guard #available(iOS 26, *), hook != nil else { return }
        if keep {
            guard let accessory = super.bottomAccessory else { return }
            super.setBottomAccessory(nil, animated: false)
            keptAccessory = accessory
        } else if let accessory = keptAccessory as? UITabAccessory {
            keptAccessory = nil
            super.setBottomAccessory(accessory, animated: false)
        }
    }

    /// What is highest of the bottom bar: the hook's accessory above it (iOS 26's `bottomAccessory`), else the bar.
    var bottomView: UIView {
        guard let accessory = accessoryAbove else { return tabBar }
        return accessory
    }

    private var accessoryAbove: UIView? {
        guard #available(iOS 26, *), hook != nil, let content = super.bottomAccessory?.contentView, let window = content.window,
              content.convert(content.bounds, to: window).minY < tabBar.convert(tabBar.bounds, to: window).minY else { return nil }
        return content
    }

    /// The bottom bar's rectangle in the window, with the accessory above it.
    func barRect() -> CGRect {
        let bar = tabBar.convert(tabBar.bounds, to: nil)
        guard let accessory = accessoryAbove else { return bar }
        let top = accessory.convert(accessory.bounds, to: nil).minY
        return CGRect(x: bar.minX, y: top, width: bar.width, height: bar.maxY - top)
    }

    /// The room the accessory takes above the bar, which stays the page's safe area (0 without one). Kept while a minimized
    /// bar has the accessory beside it (inline): the page does not lay out again as the bar minimizes.
    var accessoryRoom: CGFloat {
        guard #available(iOS 26, *), hook != nil, super.bottomAccessory != nil else { return 0 }
        if let accessory = accessoryAbove { lastAccessoryRoom = tabBar.convert(tabBar.bounds, to: nil).minY - accessory.convert(accessory.bounds, to: nil).minY }
        return lastAccessoryRoom
    }
    private var lastAccessoryRoom: CGFloat = 0

    private func applyMinimize() {
        guard #available(iOS 26, *), let wanted = wantedMinimize else { return }
        let behavior = barHome != nil ? .never : UITabBarController.MinimizeBehavior(rawValue: wanted) ?? .never
        if tabBarMinimizeBehavior != behavior { tabBarMinimizeBehavior = behavior }
    }

    /// A persistent sheet rests on the bottom bar (NNRouter.placeSystemTabBar, the standalone bar's twin): UIKit presents
    /// the sheet over the whole window, so the bar's views (the highest of its ancestors without the page: UIKit's bar
    /// group) move into the window above the sheet's `container`, where they keep working, and back where they were with
    /// nil. The bar does not minimize meanwhile (a minimized bar's button is drawn below the sheet; a minimized bar grows
    /// back when the sheet comes, as Find My's bar stays whole under its sheet).
    func keepBar(above container: UIView?) {
        barContainer = container
        if let container, let window = view.window, container.superview === window {
            let group = barHome?.view ?? barGroup()
            if barHome == nil, let home = group.superview {
                barHome = (group, home, home.subviews.firstIndex(of: group) ?? home.subviews.count)
                applyMinimize() // (before the move: a minimized bar grows back in its own place)
            }
            if group.superview !== window || window.subviews.firstIndex(of: group)! < window.subviews.firstIndex(of: container)! {
                UIView.performWithoutAnimation { // (UIKit may be laying the controller out inside an animation of its own)
                    let frame = group.superview?.convert(group.frame, to: window) ?? group.frame
                    window.insertSubview(group, aboveSubview: container)
                    group.frame = frame
                }
            }
        } else if let home = barHome {
            barHome = nil
            let group = home.view
            if group.superview !== home.superview {
                let frame = group.superview?.convert(group.frame, to: home.superview) ?? group.frame
                home.superview.insertSubview(group, at: min(home.index, home.superview.subviews.count))
                group.frame = frame
            }
            applyMinimize()
        }
    }

    /// The bar's highest ancestor below the controller's view that does not hold the page (iOS 26: the bottom bar's group
    /// view beside the tabs' content), else the bar itself. With a hook the highest one smaller than the screen: on iOS 27
    /// UIKit leaves that one in place when an accessory comes or goes, and puts the full-size container back home.
    private func barGroup() -> UIView {
        var group: UIView = tabBar
        var up = tabBar.superview
        let page = content?.view
        while let v = up, v !== view, page.map({ !$0.isDescendant(of: v) }) ?? false {
            if hook == nil || v.bounds.height < view.bounds.height { group = v }
            up = v.superview
        }
        return group
    }

    /// The bar shows (the document has a system tab bar); hidden while a page outside the bar's layout shows.
    var isTabBarShown: Bool {
        guard #available(iOS 18, *) else { return false }
        return !isTabBarHidden
    }

    func showTabBar(_ shown: Bool) {
        guard #available(iOS 18, *), isTabBarHidden == shown else { return }
        setTabBarHidden(!shown, animated: false)
        keepAccessory(isTabBarHidden) // (its layout may have shown or hidden the bar again)
    }

    /// Where the system put the bar: `top` (the iPad's floating bar), `bottom` (compact widths), `side` (the vertical
    /// bar), `sidebar`, or `hidden` (agent tree, insets).
    var placement: String {
        guard #available(iOS 18, *), !isTabBarHidden else { return "hidden" }
        if mode == .tabSidebar, !sidebar.isHidden, traitCollection.horizontalSizeClass == .regular { return "sidebar" }
        guard tabBar.window != nil, !tabBar.isHidden else { return "top" } // the iPad's floating bar is another view
        let f = tabBar.convert(tabBar.bounds, to: view)
        if f.height > f.width { return "side" }
        return f.midY < view.bounds.midY ? "top" : "bottom"
    }

    /// NNTabBench: the item at `index` selected as a touch selects it.
    func select(index: Int) {
        guard #available(iOS 18, *), index < tabs.count, !actions[index] else { return }
        selectedTab = tabs[index]
        placeContent()
    }

    /// The content joins the selected tab's slot once that is on screen (or while nothing is: no frame without it).
    private func placeContent(in slot: UIViewController? = nil) {
        guard let content, let slot = slot ?? selectedViewController else { return }
        // the scroll view the controller follows to minimize the bar: the document's (only then: the iPad's bars keep
        // UIKit's own lookup), also when the content is the document stack's navigation controller (the screen in its top)
        if minimizes, let scroll = Self.screen(in: content)?.scrollView, slot.contentScrollView(for: .bottom) !== scroll {
            slot.setContentScrollView(scroll, for: .bottom)
        }
        guard content.parent !== slot else { return }
        // a touched tab's slot UIKit has not put on screen yet: the page stays in the slot it leaves until then (NNTabSwitch)
        if slot.viewIfLoaded?.window == nil, content.viewIfLoaded?.window != nil { return }
        if content.parent != nil {
            content.willMove(toParent: nil)
            content.view.removeFromSuperview()
            content.removeFromParent()
        }
        slot.addChild(content)
        content.view.frame = slot.view.bounds
        content.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        slot.view.addSubview(content.view)
        content.didMove(toParent: slot)
    }

    private static func screen(in controller: UIViewController) -> NNScreenController? {
        if let screen = controller as? NNScreenController { return screen }
        if let nav = controller as? UINavigationController { return nav.topViewController.flatMap { screen(in: $0) } }
        return controller.children.lazy.compactMap { $0 as? NNScreenController }.first
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // UIKit puts the bar's views back home when an accessory comes or goes (iOS 26.4: the group itself): above the sheet
        // again in the same layout, before a frame shows
        if let home = barHome, let container = barContainer, home.view.superview !== view.window, isTabBarShown { keepBar(above: container) }
        placeContent() // whatever selected the tab (a touch, the sidebar, a key command), the content follows
        onLayout?()
        if context != nil, updating == 0, tabBar.window != nil || traitCollection.userInterfaceIdiom != .phone, case let now = placement, now != "hidden", now != hookPlacement {
            runHook(.placement)
        }
    }

    override var childForStatusBarStyle: UIViewController? { selectedViewController }

    // MARK: UITabBarControllerDelegate

    @available(iOS 18, *)
    func tabBarController(_ tabBarController: UITabBarController, shouldSelectTab tab: UITab) -> Bool {
        guard let i = tab.userInfo as? Int, i < actions.count else { return false }
        if actions[i] {
            onAction?(i)
            return false
        }
        touched = tab
        return true
    }

    /// The tab a touch (or the sidebar) is selecting: UIKit asks `shouldSelectTab` first. Selections from code (the
    /// router's current tab, UIKit's own first selection when the tabs are set) are not taps.
    private weak var touched: AnyObject?

    @available(iOS 18, *)
    func tabBarController(_ tabBarController: UITabBarController, didSelectTab selectedTab: UITab, previousTab: UITab?) {
        placeContent()
        guard touched === selectedTab else { return }
        touched = nil
        if let i = selectedTab.userInfo as? Int { onSelect?(i) }
    }

    /// A touched tab shows at once, the screen moving into its slot in the same commit: UIKit (iOS 18-26) fades the new
    /// slot in over the one left a runloop turn after `shouldSelectTab`, and the screen is the only content of both: moved
    /// before, the page was blank for ~65 ms and then faded in (the page kept while its next one loads, too).
    func tabBarController(_ tabBarController: UITabBarController, animationControllerForTransitionFrom fromVC: UIViewController,
                          to toVC: UIViewController) -> (any UIViewControllerAnimatedTransitioning)? {
        NNTabSwitch { [weak self] in self?.placeContent(in: toVC) }
    }
}

private final class NNTabSwitch: NSObject, UIViewControllerAnimatedTransitioning {
    private let place: () -> Void
    init(_ place: @escaping () -> Void) { self.place = place }

    func transitionDuration(using transitionContext: (any UIViewControllerContextTransitioning)?) -> TimeInterval { 0 }

    func animateTransition(using context: any UIViewControllerContextTransitioning) {
        if let to = context.viewController(forKey: .to), let view = context.view(forKey: .to) {
            view.frame = context.finalFrame(for: to)
            context.containerView.addSubview(view)
        }
        place()
        context.completeTransition(true)
    }
}

/// A tab's view controller: an empty slot the router's screen moves into while the tab is selected.
final class NNTabSlot: UIViewController {
    /// Syncs the screen's compensating `additionalSafeAreaInsets` BEFORE the child screen lays out (prevents safe-area
    /// ping-pong and dozens of full document flushes during iOS 26+ `native-tabbar-minimize` scroll animations).
    var onSafeAreaChange: (() -> Void)?

    override func loadView() {
        view = UIView()
        view.backgroundColor = nil
        view.tintColor = .systemBlue // UIKit's default: the page's controls do not take the tab bar's tint
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        onSafeAreaChange?()
    }

    override func viewWillLayoutSubviews() {
        super.viewWillLayoutSubviews()
        onSafeAreaChange?()
    }

    override var childForStatusBarStyle: UIViewController? { children.first }
    override var childForHomeIndicatorAutoHidden: UIViewController? { children.first }
}

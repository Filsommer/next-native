// next-native/tab-bar natively (SPEC §10.0 item 5, §10.4). A TabBar.Root in the document (rendered by native from a
// server component, NNTreeRenderer.buildTabBarPart, or by an island's parts.native.tsx: the same markup) is a known
// primitive, never a guess from plain markup: `data-nn-primitive="tab-bar"` on the root, `data-nn-tab` (href),
// `data-nn-match`, `data-nn-symbol` on tabs, `data-nn-tab-action` on actions.
//
// `NNTabBar` is what the router reads from the document after a change: the root, its items in order (label, icon,
// symbol, badge), how tabs navigate (`navigationStyle`) and whether the system tab bar replaces the app's markup
// (`--native-tabbar: system`, the `native-tabbar` utility). `NNTabs` keeps the tab mechanics of `navigationStyle="app"`
// (the native default): the stacks of the tabs not shown (their history entries and their content, parked with its
// islands) and the current tab. The router does the navigating (NNRouter.selectTab).

import UIKit

@MainActor
struct NNTabBar {
    enum Style: String { case app, web }

    struct Item {
        let element: NNElement
        /// The tab's first page (a route: `/search`), nil for a TabBar.Action.
        let href: String?
        /// More path prefixes that belong to the tab (`data-nn-match`).
        let match: [String]?
        /// The text the item shows, without its badge.
        let label: String
        let symbol: String?
        /// The item's inline `<svg>` (lucide), drawn as a template image by the system tab bar.
        let icon: NNElement?
        /// The badge's text, nil without one.
        let badge: String?
        let testId: String?

        var isAction: Bool { href == nil }

        /// What the system tab bar's item is built from (a change rebuilds the items; the badge updates in place).
        struct Signature: Equatable {
            let href: String?
            let label: String
            let symbol: String?
            let icon: NNInlineSVGView.DrawingSignature?
        }

        var signature: Signature {
            Signature(href: href, label: label, symbol: symbol, icon: symbol == nil ? icon.map { NNInlineSVGView.signature($0) { _ in nil }.0 } : nil)
        }
    }

    let root: NNElement
    let items: [Item]
    let style: Style
    /// The system tab bar replaces the app's markup (`--native-tabbar: system`, or `sidebar`).
    let system: Bool
    /// `--native-tabbar: sidebar` (`native-tabbar-sidebar`): where the system has one (the iPad), the tab bar can become a
    /// sidebar (UITabBarController's `tabSidebar` mode); elsewhere the system tab bar.
    let sidebar: Bool
    /// `--native-tabbar-minimize` (`native-tabbar-minimize`, `-up`, `-auto`, `-none`): the system tab bar shrinks while the
    /// page scrolls (iOS 26+: UITabBarController's `tabBarMinimizeBehavior`; Android: the bottom bar hides, Material's
    /// hide-on-scroll). `never` without it.
    let minimize: Minimize
    enum Minimize: String { case never, onScrollDown = "on-scroll-down", onScrollUp = "on-scroll-up", automatic }
    /// `--native-tabbar-transition` (`native-tabbar-transition-none`, `-fade`, `-slide`): how a tab's content replaces
    /// another's when a tab is chosen (NNSegmentTransition: fade = Material 3's fade-through, slide = a pager's move by
    /// the tabs' order); `none`, UIKit's, without it. The system bar or the app's markup: the bar itself stays still.
    let transition: Transition
    enum Transition: String { case none, fade, slide }
    /// The depth of the route segment a tab's screens are in: the one below the layout that renders the bar (the root
    /// layout's child: 1).
    let contentDepth: Int
    /// No island in the bar waits for JS (one that shows its server children has no items yet): the system tab bar
    /// keeps its items until it is.
    let settled: Bool
    /// Every row of the bar has arrived: a payload streaming in can render the bar before the rows of its later tabs
    /// (the renderer marks it `data-nn-pending`), and that bar is not the app's.
    let complete: Bool

    var tabs: [Item] { items.filter { !$0.isAction } }

    /// The tab a route belongs to: the most specific one whose href or `match` covers it (NNTabMatch: on `/tabs/inbox`
    /// the tab `/tabs/inbox`, not the tab `/tabs`), the first of equals.
    func tab(for route: String) -> Item? {
        let tabs = self.tabs
        return NNTabMatch.current(route, among: tabs.map { ($0.href ?? "/", $0.match) }).map { tabs[$0] }
    }

    /// The tab or action `el` is inside of.
    func item(containing el: NNElement) -> Item? {
        items.first { item in el.closest { $0 === item.element } != nil }
    }

    func index(of href: String?) -> Int? {
        guard let href else { return nil }
        return items.firstIndex { $0.href == href }
    }

    /// `-NNTabNavigationStyle app|web` overrides the app's `navigationStyle` (measurements).
    private static let styleOverride = UserDefaults.standard.string(forKey: "NNTabNavigationStyle").flatMap(Style.init(rawValue:))

    /// The tab bar the document shows (a TabBar.Root in the tree), nil without one.
    static func scan(_ document: NNDocument) -> NNTabBar? {
        guard let docRoot = document.root,
              let root = document.tabBarRoots.first(where: { el in el.closest { $0.parent == nil } === docRoot }) else { return nil }
        var items: [Item] = []
        var settled = true
        func walk(_ el: NNElement) {
            for c in el.children where !c.isText && c.tag != "nn-overlay" {
                // an island that shows its server children until JS renders it (a re-rendered layout's cart trigger)
                if c.tag == "nn-island", !c.children.isEmpty, c.children.allSatisfy({ $0.id < 0 }) { settled = false }
                if let href = c.props["data-nn-tab"]?.string {
                    items.append(item(c, href: NNRouter.route(href, from: "/") ?? href))
                } else if c.props["data-nn-tab-action"] != nil {
                    items.append(item(c, href: nil))
                } else {
                    walk(c)
                }
            }
        }
        walk(root)
        var depth = 0
        var p = root.parent
        while let cur = p {
            if cur.tag == NNSegments.tag, NNSegments.isChildrenSlot(cur.props), let d = NNSegments.depth(cur.props) { depth = d; break }
            p = cur.parent
        }
        let declared = root.props["data-nn-tab-look"]?.string ?? root.style?.native["--native-tabbar"]
        let classes = root.className.split(separator: " ")
        let system = document.systemTabBars && (declared.map { $0 == "system" || $0 == "sidebar" } ?? (classes.contains("native-tabbar") || classes.contains("native-tabbar-sidebar")))
        let sidebar = system && (declared.map { $0 == "sidebar" } ?? classes.contains("native-tabbar-sidebar"))
        let minimize = system ? Self.minimize(declared: root.props["data-nn-tab-minimize"]?.string ?? root.style?.native["--native-tabbar-minimize"], classes: classes) : .never
        let transition = Self.transition(declared: root.style?.native["--native-tabbar-transition"], classes: classes)
        let style = styleOverride ?? (root.props["data-nn-navigation-style"]?.string == "web" ? .web : .app)
        return NNTabBar(root: root, items: items, style: style, system: system, sidebar: sidebar, minimize: minimize, transition: transition,
                        contentDepth: depth + 1, settled: settled,
                        complete: root.props["data-nn-pending"] == nil)
    }

    /// The declared `--native-tabbar-minimize`, else the utility class (an app without the Tailwind utilities).
    static func minimize(declared: String?, classes: [Substring]) -> Minimize {
        if let declared { return Minimize(rawValue: declared.trimmingCharacters(in: .whitespaces)) ?? .never }
        if classes.contains("native-tabbar-minimize") { return .onScrollDown }
        if classes.contains("native-tabbar-minimize-up") { return .onScrollUp }
        if classes.contains("native-tabbar-minimize-auto") { return .automatic }
        return .never
    }

    /// The declared `--native-tabbar-transition`, else the utility class; `-NNTabTransition none|fade|slide` overrides
    /// both (measurements).
    static func transition(declared: String?, classes: [Substring]) -> Transition {
        if let transitionOverride { return transitionOverride }
        if let declared { return Transition(rawValue: declared.trimmingCharacters(in: .whitespaces)) ?? .none }
        if classes.contains("native-tabbar-transition-fade") { return .fade }
        if classes.contains("native-tabbar-transition-slide") { return .slide }
        return .none
    }
    private static let transitionOverride = UserDefaults.standard.string(forKey: "NNTabTransition").flatMap(Transition.init(rawValue:))

    private static func item(_ el: NNElement, href: String?) -> Item {
        var label = ""
        var icon: NNElement?
        var badge: String?
        func walk(_ e: NNElement) {
            for c in e.children {
                if c.isText { label += c.text ?? ""; continue }
                if c.props["data-slot"]?.string == "tab-bar-badge" {
                    badge = c.textContent.trimmingCharacters(in: .whitespacesAndNewlines)
                    continue
                }
                if c.tag == "svg" { if icon == nil { icon = c }; continue }
                walk(c)
            }
        }
        walk(el)
        label = label.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if label.isEmpty { label = el.props["aria-label"]?.string ?? "" }
        let match = el.props["data-nn-match"]?.string.map { $0.split(separator: " ").map(String.init) }
        return Item(element: el, href: href, match: match, label: label, symbol: el.props["data-nn-symbol"]?.string,
                    icon: icon, badge: badge?.isEmpty == false ? badge : nil, testId: el.props["data-testid"]?.string)
    }
}

/// The tab mechanics of `navigationStyle="app"`: the tab whose stack is shown and the stacks of the others.
@MainActor
final class NNTabs {
    /// A tab's history while another tab is shown: its entries (the first one is the tab's first page), the entries
    /// forward() would reopen, and its content (the segment at the bar's content depth, parked with its islands); `slots`:
    /// the modal routes its entries opened in slots of the tab bar's layout (NNRouter+Slots `parkTabSlots`).
    /// An entry forward() reopens: its route and kind, and an in-place entry's complete payload (`NNPage.heldPayload`).
    struct Forward {
        let route: String
        var documents: [NNPage.DocumentEntry]
        let setsTarget: Bool
        let entry: NNPage.Entry
        var held: NNPage.Held?
        let presentation: NNRoutePresentation?

        @MainActor init(_ page: NNPage) {
            // The payload is keyed by route. Forward enters the first URL, then
            // steps through the rest, even if history.go skipped them on the way back.
            route = page.route
            documents = page.documentEntries
            documents[page.documentIndex].scroll = page.scrollOffset
            setsTarget = page.fragmentSetsTarget
            entry = page.entry
            held = page.heldPayload
            presentation = page.presentation
        }
    }
    struct Stack {
        var pages: [NNPage]
        var forward: [Forward]
        var content: NNElement?
        var slots: [(slot: String, depth: Int, content: NNElement)] = []
    }

    /// The last tab bar read from the document; nil while the document shows none (a page outside its layout).
    var bar: NNTabBar?
    /// The tab whose stack the router shows (app style), by href. Derived (`follow`) until a tab navigation chooses one.
    private(set) var active: String?
    /// No tab navigation chose `active` yet: it is the tab of the shown stack's first page (the launch's route, a tab
    /// section's first page, a tab's anchor), derived again whenever that route or the bar's tabs change (`follow`).
    private(set) var derived = true
    /// What `active` was last derived from: the stack's first route, the bar's tabs (href and `match`).
    private var derivation: (route: String, tabs: [String])?
    /// The stacks of the tabs not shown, by href.
    var stacks: [String: Stack] = [:]
    /// What the tab bar's elements and the system tab bar were last synced to (`restyles`: the system bar's tint is the
    /// current tab's color, which an appearance change restyles without a mutation).
    var synced: (mutations: Int, restyles: Int, active: String?, root: ObjectIdentifier?)?
    /// The depth of the tabs' content when the stacks were made (the bar's `contentDepth`).
    var depth: Int
    /// A tab bar in a layout a navigation brought (a pushed section): the entries below the section, the same in every
    /// tab's stack, and the section's first page (its `below` is the content the section replaced).
    var outer = 0
    weak var base: NNPage?
    /// Whether the launch's first page was checked for a tab anchor (NNRouter.insertTabAnchor).
    var anchorChecked = false
    /// Tabs not visited yet whose whole page the server sent ahead (NNRouter.prepareTab), by href, with when it was asked.
    var ahead: [String: (page: NNPage, at: Double)] = [:]
    /// The tabs `prepareTab` looked at (each once), and whether it runs.
    var askedAhead = Set<String>()
    var preparing = false

    init(bar: NNTabBar, active: String?) {
        self.bar = bar
        self.active = active
        depth = bar.contentDepth
    }

    var isApp: Bool { bar?.style != .web }

    /// The active tab after the document's bar was read (`bar`): while it is derived, the tab the shown stack's first
    /// page belongs to (`stack`: its route), else the bar's first tab, and derived again whenever that route or the bar's
    /// tabs (href, `match`) change: a bar that streams in after the page (a launch into /account renders the Home tab
    /// before the row of the Account tab arrives), or that a refresh or an island changes. A tab a navigation chose stays
    /// while the bar has it (else the tab of `top`, or the first). Returns whether it changed.
    @discardableResult
    func follow(_ bar: NNTabBar, stack: String?, top: String) -> Bool {
        let previous = active
        if derived, let stack {
            let tabs = bar.tabs.map { [$0.href ?? "", $0.match?.joined(separator: " ") ?? ""].joined(separator: "\u{1}") }
            guard derivation?.route != stack || derivation?.tabs != tabs || active == nil || bar.index(of: active) == nil else { return false }
            derivation = (stack, tabs)
            active = (bar.tab(for: stack) ?? bar.tabs.first)?.href
        } else if active == nil || bar.index(of: active) == nil { // chosen, or no stack to derive from (a swipe leaving the section)
            active = (bar.tab(for: top) ?? bar.tabs.first)?.href
        }
        return active != previous
    }

    /// A tab navigation shows the stack of `href`: chosen, no longer derived.
    func choose(_ href: String) {
        active = href
        derived = false
    }

    /// The current tab: app style, the one whose stack is shown; web style, the one the route belongs to.
    func current(route: String) -> String? {
        guard let bar else { return nil }
        return bar.style == .app ? active : bar.tab(for: route)?.href
    }
}

// A real UINavigationController for the pushes that open a document of their own (SPEC §10.4,
// real-nav-controller-wider.md): a pushed entry whose layouts above the swapped
// segment show nothing of their own around it (Halo's New chat, outside the tabs' layout; its holding detail and
// Settings' pages inside it, where the system tab bar stays as a tab's navigation controller keeps it). One document is one view controller there, so
// UIKit draws the whole push, pop and back swipe: its spring, corners, dim, shadow, parallax, its interactive pop (from
// the edge, and from anywhere in the content on iOS 26), and the system tab bar leaving with the page below as
// `hidesBottomBarWhenPushed` moves it.
//
// The router's history drives the stack: one view controller for the first entry, one more per entry that opened a
// document (NNPage.opensDocument); `sync` brings the stack in line after any change the router made without an animation
// (a replace, a tab switch, history.go(-n), forward, a deep link). The root layout stays one React tree across those view
// controllers (its islands and their state, as Chrome keeps the root layout mounted), so the app's one screen moves into
// the view controller on top, and what leaves (the outgoing page's own views, the transition's `outgoing`) sits in the
// other one while UIKit moves both. In-layout pushes (a layout with a header, a sidebar or a section nav around the page)
// stay NNSegmentTransition's slide inside the top view controller: that chrome stays still, which a view controller's
// view moving whole cannot do.

import UIKit

@MainActor
final class NNDocumentStack: NSObject, UINavigationControllerDelegate {
    let nav = NNDocumentNavigationController()
    /// The router's gesture delegate (the same rules as its own back swipe) and what a back swipe does: a UIKit swipe
    /// began (`began`: pop the entry, place the views), the router answers before UIKit shows the view controller below.
    weak var gestureDelegate: UIGestureRecognizerDelegate?
    var onSwipeBegan: (() -> Void)?
    /// After each transition (completed or cancelled): the router brings the stack in line with its history (`sync`):
    /// navigations made while UIKit animated, the screen back on top after a cancelled swipe.
    var onSettle: (() -> Void)?
    /// A transition the router asked for runs (UIKit's own swipe is not one).
    private(set) var running = false

    override init() {
        super.init()
        nav.setNavigationBarHidden(true, animated: false)
        nav.setToolbarHidden(true, animated: false)
        nav.delegate = self
        nav.setViewControllers([NNDocumentController()], animated: false)
    }

    /// Hooks UIKit's back swipes up to the router's rules (after the view loaded: the recognizers exist).
    func attachGestures() {
        nav.interactivePopGestureRecognizer?.delegate = gestureDelegate
        if #available(iOS 26, *) { nav.interactiveContentPopGestureRecognizer?.delegate = gestureDelegate }
    }

    /// UIKit's back swipes (the edge and, on iOS 26, the content's).
    func isSwipe(_ gesture: UIGestureRecognizer) -> Bool {
        if gesture === nav.interactivePopGestureRecognizer { return true }
        if #available(iOS 26, *), gesture === nav.interactiveContentPopGestureRecognizer { return true }
        return false
    }

    /// UIKit's full-width back swipe (iOS 26's content pop): a UIScreenEdgePanGestureRecognizer subclass as the edge one
    /// (_UIParallaxTransitionPanGestureRecognizer), but a swipe from anywhere in the content (NNRouter's failure rules).
    func isContentSwipe(_ gesture: UIGestureRecognizer) -> Bool {
        if #available(iOS 26, *) { return gesture === nav.interactiveContentPopGestureRecognizer }
        return false
    }

    var level: Int { nav.viewControllers.count - 1 }
    var top: NNDocumentController { nav.viewControllers.last as! NNDocumentController }

    /// The screen joins `controller` (UIKit's containment: its safe area, appearance, status bar).
    func host(_ screen: UIViewController, in controller: UIViewController? = nil) {
        let controller = controller ?? top
        guard screen.parent !== controller else { return }
        if screen.parent != nil {
            screen.willMove(toParent: nil)
            screen.removeFromParent()
        }
        // (moved, not removed first: inside the window a focused field keeps the first responder, no blur, no keyboard hide)
        controller.view.insertSubview(screen.view, at: 0)
        screen.view.frame = controller.view.bounds
        screen.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        controller.addChild(screen)
        screen.didMove(toParent: controller)
    }

    /// Without an animation: `level` + 1 view controllers, the screen in the top one.
    func sync(level: Int, screen: UIViewController?) {
        guard !running else { return }
        let level = max(level, 0)
        if level != self.level {
            var stack = Array(nav.viewControllers.prefix(level + 1))
            while stack.count < level + 1 { stack.append(NNDocumentController()) }
            // fewer: the ones under the top one go (they are alike), so the screen in it stays in the window (a field the
            // page of a router.replace() focused keeps the first responder once its push ended)
            if level < self.level { stack[level] = top }
            nav.setViewControllers(stack, animated: false)
        }
        if let screen { host(screen) }
    }

    /// Push (`level` above the current one) or pop (below it), animated by UIKit. `outgoing`: what leaves (the page shown
    /// until now, its views and pictures), in the view controller it leaves with; `carrier`: what comes with the
    /// incoming one (the system tab bar back to its tabs). `done(completed)` after UIKit's animation.
    func move(to level: Int, screen: UIViewController, outgoing: UIView, travelling: [UIViewController] = [], carrier: UIView,
              done: @escaping (Bool) -> Void) {
        let from = top
        var stack = Array(nav.viewControllers.prefix(max(level, 0) + 1))
        while stack.count < level + 1 { stack.append(NNDocumentController()) }
        let to = stack.last!
        _ = to.view // (loaded: the screen moves in before UIKit lays it out)
        Self.adopt(travelling, by: from) { place(outgoing, in: from) } // (a field of the page that leaves keeps its keyboard, which UIKit moves with `from`)
        NNTextControl.focusPending(in: screen.view) // the pushed page's `autoFocus` field: its keyboard rises with the push
        let focused = Self.firstResponder(in: screen.view)
        running = true
        let enter = { [self] in host(screen, in: to); place(carrier, in: to) }
        // the screen is in `to` before UIKit starts the transition: as `to` appears UIKit gives it back the first responder
        // it had when it left (a pop to the chat: its field, the keyboard sliding in with the page from the first frame).
        // Moved in after, UIKit gave it back ~0.1 s into the pop and started the transition again (the skeptic's return)
        if focused == nil { enter() }
        nav.setViewControllers(stack, animated: true)
        // A field the page focused (a mount effect's focus) keeps the first responder: UIKit's transition takes both
        // view controllers' views out of the window while it sets up (its wrappers), which resigns a field in them
        // (b7b3308b: blur, then focus from refocus, the keyboard hidden and shown), so the screen waits in the
        // navigation controller's view, behind the stack, and moves into `to` from the transition's animations.
        if focused != nil, let coordinator = nav.transitionCoordinator {
            screen.willMove(toParent: nil)
            screen.removeFromParent()
            nav.view.insertSubview(screen.view, at: 0)
            coordinator.animate(alongsideTransition: { _ in UIView.performWithoutAnimation(enter) }) { _ in if screen.parent !== to { enter() } }
        } else if focused != nil { enter() }
        refocus(focused)
        follow { [weak self] completed in
            self?.running = false
            done(completed)
            self?.onSettle?()
        }
    }

    /// UIKit's back swipe began: the views are placed as `move` places them for a pop, and `done` hears how it ended
    /// (false: cancelled, the entry is back on top).
    func adoptSwipe(screen: UIViewController, outgoing: UIView, travelling: [UIViewController] = [], carrier: UIView,
                    done: @escaping (Bool) -> Void) {
        guard let coordinator = nav.transitionCoordinator,
              let from = coordinator.viewController(forKey: .from), let to = coordinator.viewController(forKey: .to) else { return done(true) }
        Self.adopt(travelling, by: from) { place(outgoing, in: from) }
        let focused = Self.firstResponder(in: screen.view)
        host(screen, in: to)
        place(carrier, in: to)
        running = true
        refocus(focused)
        // On iOS 26 UIKit sometimes reverses a pop even with the finger still moving forward
        // at 81% (astra-iphone-smoke). Read the pan at lift, before UIKit resets the recognizer.
        var finishCover: UIView?
        if #available(iOS 26, *) {
            coordinator.notifyWhenInteractionChanges { [weak self] context in
                guard let self, context.isCancelled, !context.isInteractive,
                      let pan = [nav.interactivePopGestureRecognizer, nav.interactiveContentPopGestureRecognizer]
                        .compactMap({ $0 as? UIPanGestureRecognizer }).first(where: { $0.state == .ended }) else { return }
                let direction: CGFloat = nav.view.effectiveUserInterfaceLayoutDirection == .rightToLeft ? -1 : 1
                let velocity = direction * pan.velocity(in: nav.view).x
                guard context.percentComplete >= 0.75, velocity > 300 else { return }
                finishCover = finishSwipe(from: from.view, to: to.view, progress: context.percentComplete, direction: direction)
            }
        }
        coordinator.animate(alongsideTransition: nil) { [weak self] context in
            // cancelled: the screen is back in the view controller on top before the entry's content returns to it (a
            // field in that content moves inside the window: it keeps the first responder and its keyboard)
            if context.isCancelled { self?.host(screen, in: from) }
            self?.running = false
            done(!context.isCancelled || finishCover != nil)
            self?.onSettle?()
            finishCover?.removeFromSuperview()
        }
    }

    /// UIKit has already chosen its return animation. Finish the last part of the slide above it,
    /// then let onSettle sync the restored controller with the committed history. No extra captures
    /// for a normal pop, a short drag, a drag back toward the edge or a cancelled recognizer.
    private func finishSwipe(from: UIView, to: UIView, progress: CGFloat, direction: CGFloat) -> UIView? {
        guard let incoming = to.snapshotView(afterScreenUpdates: false),
              let leaving = from.snapshotView(afterScreenUpdates: false) else { return nil }
        let cover = UIView(frame: nav.view.bounds)
        cover.backgroundColor = nav.view.superview?.backgroundColor ?? .systemBackground
        let travel = direction * cover.bounds.width
        incoming.frame = cover.bounds.offsetBy(dx: -(1 - progress) * travel * NNSegmentTransition.parallax, dy: 0)
        leaving.frame = cover.bounds.offsetBy(dx: progress * travel, dy: 0)
        cover.addSubview(incoming)
        cover.addSubview(leaving)
        nav.view.addSubview(cover)
        UIView.animate(withDuration: 0.22, delay: 0, options: .curveEaseOut) {
            incoming.frame = cover.bounds
            leaving.frame = cover.bounds.offsetBy(dx: travel, dy: 0)
        }
        return cover
    }

    /// The screen's focused view (a field the pushed page focused from a mount effect, React Native's autoFocus): the
    /// move between view controllers takes the screen out of the window for a moment, which resigns it (UIKit).
    static func firstResponder(in view: UIView) -> UIView? {
        if view.isFirstResponder { return view }
        for v in view.subviews { if let r = firstResponder(in: v) { return r } }
        return nil
    }

    /// Focuses `view` again once UIKit's transition has the screen in the window (its first frame), the keyboard kept.
    private func refocus(_ view: UIView?) {
        guard let view, !view.isFirstResponder else { return }
        if view.window != nil { view.becomeFirstResponder(); return }
        nav.transitionCoordinator?.animate(alongsideTransition: { _ in if view.window != nil { view.becomeFirstResponder() } }) { _ in
            if !view.isFirstResponder, view.window != nil { view.becomeFirstResponder() }
        }
    }

    /// `children` become `parent`'s (UIKit's containment) as `placing` moves their views into its view: a child view
    /// controller whose view comes under another view controller than its parent aborts the app
    /// (UIViewControllerHierarchyInconsistency: a push from a page with a SwiftUI component, whose hosting controller is
    /// the screen's child, moved its view with the leaving page into the outgoing view controller; perf-drift-12). They
    /// leave their parent first and join the new one after their views moved: UIKit checks a new child's view against
    /// the view controller it is under (the leaving views wait in the screen's view until `place`).
    static func adopt(_ children: [UIViewController], by parent: UIViewController, placing: () -> Void = {}) {
        let moving = children.filter { $0.parent !== parent }
        for c in moving { c.willMove(toParent: nil); c.removeFromParent() }
        placing()
        for c in moving { parent.addChild(c); c.didMove(toParent: parent) }
    }

    private func place(_ v: UIView, in controller: UIViewController) {
        v.frame = controller.view.bounds
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        controller.view.addSubview(v)
    }

    private func follow(_ done: @escaping (Bool) -> Void) {
        guard let coordinator = nav.transitionCoordinator else { return done(true) }
        coordinator.animate(alongsideTransition: nil) { context in done(!context.isCancelled) }
    }

    // MARK: UINavigationControllerDelegate

    func navigationController(_ navigationController: UINavigationController, willShow viewController: UIViewController, animated: Bool) {
        // UIKit's own back swipe (the router's transitions set `running` first)
        guard !running, let coordinator = navigationController.transitionCoordinator, coordinator.isInteractive else { return }
        onSwipeBegan?()
    }
}

/// The navigation controller: its top document picks the status bar and the home indicator.
final class NNDocumentNavigationController: UINavigationController {
    override var childForStatusBarStyle: UIViewController? { topViewController }
    override var childForStatusBarHidden: UIViewController? { topViewController }
    override var childForHomeIndicatorAutoHidden: UIViewController? { topViewController }
    /// VoiceOver's escape goes on to the router (NNRouter.accessibilityPerformEscape: an open dialog first, then back
    /// through its history), never a pop of UIKit's own the history does not know.
    override func accessibilityPerformEscape() -> Bool { false }
}

/// One document's view controller: the screen while it is on top, what it showed while UIKit moves it.
final class NNDocumentController: UIViewController {
    /// The keyboard's inset and the visual pan the screen had when it left this view controller (NNScreenController.comeBack).
    var keyboard: (inset: CGFloat, pan: CGFloat)?
    /// The focused field then (the first responder UIKit gives this view controller back when it shows again).
    weak var field: UIView?

    override func loadView() {
        view = UIView()
        view.backgroundColor = nil
    }

    override var childForStatusBarStyle: UIViewController? { children.first }
    override var childForStatusBarHidden: UIViewController? { children.first }
    override var childForHomeIndicatorAutoHidden: UIViewController? { children.first }
}

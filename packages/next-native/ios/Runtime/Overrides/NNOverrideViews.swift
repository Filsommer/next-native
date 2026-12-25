// Native views for overridden client components (SPEC §4.9): SwiftUI types are hosted in a UIHostingController
// (child of the screen, transparent, no safe area) and measured by Yoga through `sizeThatFits`; UIKit types are
// created with `init(props:)`. A screen re-render (hot reload, refetch) reuses the views of the same types in order
// and passes the new props (`rootView` / `update(props:)`), so native state survives. The launch screen hosts its
// overrides after its first frame, like its islands: SwiftUI's first layout in a process costs ~13 ms (simulator).

import SwiftUI
import UIKit

extension NNIslandsRuntime: NNOverrideHost {
    func makeView(for factory: NNOverrideFactory, props: NNProps, in screen: NNScreenController) -> UIView {
        guard let s = session(for: screen) else { return NNOverrideView(factory, props: props, in: screen).view }
        return s.overrides.view(for: factory, props: props, in: screen, later: !s.frameShown)
    }
}

/// The override views of one screen.
final class NNOverridePool {
    private var live: [NNOverrideView] = []
    private var reusable: [NNOverrideView] = []
    /// Empty stand-ins for views hosted by `hostDeferred`.
    private var deferred: [(placeholder: UIView, factory: NNOverrideFactory, props: NNProps)] = []

    /// `later`: return an empty stand-in now and host the real view in `hostDeferred`.
    func view(for factory: NNOverrideFactory, props: NNProps, in screen: NNScreenController, later: Bool) -> UIView {
        if later {
            let placeholder = UIView()
            deferred.append((placeholder, factory, props))
            return placeholder
        }
        let view: NNOverrideView
        if let i = reusable.firstIndex(where: { $0.type == factory.type }) {
            view = reusable.remove(at: i)
            view.update(props)
        } else {
            view = NNOverrideView(factory, props: props, in: screen)
        }
        live.append(view)
        return view.view
    }

    /// Replaces the stand-ins (now laid out in their boxes) with the real views.
    func hostDeferred(in screen: NNScreenController) {
        for d in deferred {
            guard let el = (d.placeholder.superview as? NNBoxView)?.element else { continue }
            let view = NNOverrideView(d.factory, props: d.props, in: screen)
            live.append(view)
            screen.document.setHostedView(view.view, for: el)
        }
        deferred = []
    }

    /// Before a re-render: the current views become reusable (`only`: those it returns true for, the views of the subtree
    /// a re-render replaces; the rest stay live).
    func recycle(only: ((UIView) -> Bool)? = nil) {
        let taken = live.filter { only?($0.view) ?? true }
        reusable += taken
        live.removeAll { v in taken.contains { $0 === v } }
        deferred.removeAll { only?($0.placeholder) ?? true }
    }

    /// The views `only` returns true for are gone for good (a route segment left by going back).
    func discard(only: (UIView) -> Bool) {
        for v in live where only(v.view) { v.discard() }
        live.removeAll { only($0.view) }
        deferred.removeAll { only($0.placeholder) }
    }

    /// After a render: views the new tree did not take are discarded.
    func drain() {
        reusable.forEach { $0.discard() }
        reusable = []
    }
}

final class NNOverrideView {
    let type: ObjectIdentifier
    let view: UIView
    let update: (NNProps) -> Void
    private let controller: UIViewController?

    init(_ factory: NNOverrideFactory, props: NNProps, in screen: NNScreenController) {
        type = factory.type
        switch factory {
        case .swiftUI(let component):
            let hosted = Self.host(component, props: props, in: screen)
            controller = hosted.controller
            view = hosted.controller.view
            update = hosted.update
        case .uikit(let component):
            let v = component.init(props: props)
            controller = nil
            view = v
            update = { [weak v] in v?.update(props: $0) }
        }
    }

    func discard() {
        controller?.willMove(toParent: nil)
        view.removeFromSuperview()
        controller?.removeFromParent()
    }

    private static func host<T: NNSwiftUIComponent>(_: T.Type, props: NNProps, in screen: NNScreenController)
        -> (controller: UIViewController, update: (NNProps) -> Void) {
        let controller = NNHostingController(rootView: T(props: props))
        controller.sizingOptions = .preferredContentSize // reports content size changes (onResize)
        controller.safeAreaRegions = []
        controller.view.backgroundColor = .clear
        screen.addChild(controller)
        controller.didMove(toParent: screen)
        controller.onResize = { [weak controller, weak screen] in
            // Yoga caches the measurement: re-host the view so its box measures again.
            guard let view = controller?.view, let el = (view.superview as? NNBoxView)?.element else { return }
            screen?.document.setHostedView(view, for: el)
        }
        return (controller, { [weak controller] in controller?.rootView = T(props: $0) })
    }
}

/// Reports changes of the SwiftUI content's ideal size (not the first one: Yoga measures the view itself).
private final class NNHostingController<Content: View>: UIHostingController<Content> {
    var onResize: (() -> Void)?

    override var preferredContentSize: CGSize {
        didSet { if oldValue != .zero, preferredContentSize != oldValue { onResize?() } }
    }
}

private extension NNOverrideFactory {
    var type: ObjectIdentifier {
        switch self {
        case .swiftUI(let t): ObjectIdentifier(t)
        case .uikit(let t): ObjectIdentifier(t)
        }
    }
}

// iPad pointers (a trackpad or mouse): the element under the pointer and its
// ancestors get the `:hover` state, as in Safari (and the pointer enter/leave events of a mouse), and links, buttons and elements with a click handler (NNElement
// .isPressable) get the system's pointer effect (UIPointerInteraction's automatic highlight or lift, as iPad apps'
// buttons do). The `(hover: hover)` media feature stays false, as in Safari on an iPad (its primary input is touch):
// a standalone `@media (hover: hover)` rule does not apply, while Tailwind's `hover:` variants do (the converter folds
// their `(hover: hover)` gate into the `:hover` state). Installed on iPads only (iPhones have no pointer): no cost
// elsewhere.

import UIKit

@MainActor
final class NNPointer: NSObject, UIPointerInteractionDelegate {
    private weak var view: NNDocumentView?
    /// The pressable element of the current pointer region.
    private weak var target: NNElement?

    /// Pointers exist on iPads (and Macs running the iPad app).
    static let isAvailable = UIDevice.current.userInterfaceIdiom == .pad || ProcessInfo.processInfo.isiOSAppOnMac

    init(_ view: NNDocumentView) {
        self.view = view
        super.init()
        let hover = UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:)))
        view.addGestureRecognizer(hover)
        view.addInteraction(UIPointerInteraction(delegate: self))
    }

    @objc private func hovered(_ g: UIHoverGestureRecognizer) {
        guard let view, let document = view.document else { return }
        switch g.state {
        case .began, .changed:
            Self.move(to: g.location(in: view), in: view, document: document)
        default: document.setHovered(nil)
        }
    }

    static func move(to p: CGPoint, in view: NNDocumentView, document: NNDocument) {
        let w = view.convert(p, to: nil), inset = document.clientInset
        document.setHovered(document.element(at: p, in: view), payload: ["x": p.x, "y": p.y, "clientX": w.x - inset.left, "clientY": w.y - inset.top, "buttons": 0])
    }

    // MARK: UIPointerInteractionDelegate

    func pointerInteraction(_ interaction: UIPointerInteraction, regionFor request: UIPointerRegionRequest,
                            defaultRegion: UIPointerRegion) -> UIPointerRegion? {
        guard let view, let document = view.document, let el = document.element(at: request.location, in: view),
              let pressable = el.closest({ $0.isPressable }), !NNForms.isDisabled(pressable), // no effect when disabled, as on UIKit's buttons
              let box = pressable.boxView, box.window != nil else {
            target = nil
            return nil
        }
        target = pressable
        return UIPointerRegion(rect: box.convert(box.bounds, to: view), identifier: NSNumber(value: pressable.id))
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        guard let box = target?.boxView, box.window != nil else { return nil }
        let parameters = UIPreviewParameters()
        let radius = box.layer.cornerRadius > 0 ? box.layer.cornerRadius : min(12, box.bounds.height / 4)
        parameters.visiblePath = UIBezierPath(roundedRect: box.bounds, cornerRadius: radius)
        return UIPointerStyle(effect: .automatic(UITargetedPreview(view: box, parameters: parameters)))
    }
}

extension UIResponder {
    private nonisolated(unsafe) static weak var found: UIResponder?

    /// The app's first responder (a field being edited), nil when none: an action sent to nil reaches it first.
    @MainActor static var nnCurrentFirstResponder: UIResponder? {
        found = nil
        UIApplication.shared.sendAction(#selector(nnFindFirstResponder), to: nil, from: nil, for: nil)
        return found
    }

    @objc private func nnFindFirstResponder() { UIResponder.found = self }
}

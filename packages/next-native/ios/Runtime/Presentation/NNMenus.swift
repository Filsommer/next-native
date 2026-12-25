import UIKit

/// A transparent button over a box the app draws (a `<select>`) that opens a UIMenu. UIKit
/// morphs the menu out of its source and back into it (iOS 26+). Left to UIKit, the source is this empty button: the
/// closing glass settles over the trigger's drawn text and fades out there (~0.2-0.4 s of a lensed, doubled label;
///). So the preview is the trigger's live box, as UIKit's own pop-up button
/// previews its own content view: the menu folds back into a picture of the box, nothing of ours under the glass. The
/// platter is the box's painted color: the landing (~1.5 s on iOS 26) shows the box without its own layer background,
/// the platter in its place, and iOS 26 paints the platter only under a path it reads as a rounded rect
/// (`UIBezierPath(roundedRect:)`; the same outline drawn with curves leaves it clear: the trigger without its background
/// for ~1 s) and only in an opaque color (alpha 0.15-0.99 leaves it clear too). So a box whose corners are not one round
/// radius (`corner-shape`, elliptical or mixed radii) or whose painted color is translucent keeps iOS 26's fade in place:
/// no dismissal target, UIKit's opening.
class NNMenuSourceButton: UIButton {
    /// The box view the menu grows from and returns to: the nearest NNBoxView above the button.
    private var sourceBox: NNBoxView? { sequence(first: superview, next: { $0?.superview }).lazy.compactMap { $0 as? NNBoxView }.first }

    private func sourcePreview() -> UITargetedPreview? {
        guard #available(iOS 26, *), let box = sourceBox, box.window != nil, box.bounds.width > 0, box.bounds.height > 0 else { return nil }
        let b = box.bounds, radii = box.corners.isShaped ? [] : box.corners.fitted(to: b.size)
        let round = radii.first.flatMap { r in radii.allSatisfy { $0 == r } && r.width == r.height ? r.width : nil }
        let fill = box.paintedBackgroundColor, translucent = fill.map { $0.alpha > 0 && $0.alpha < 1 } ?? false
        if round == nil || translucent, #unavailable(iOS 27) { return nil }
        let p = UIPreviewParameters()
        p.visiblePath = round.map { UIBezierPath(roundedRect: b, cornerRadius: $0) } ?? UIBezierPath(cgPath: box.outline)
        p.backgroundColor = fill.map { UIColor(cgColor: $0) } ?? .clear
        return UITargetedPreview(view: box, parameters: p)
    }

    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                         previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
        if let p = sourcePreview() { return p }
        if #available(iOS 27, *) {} else if #available(iOS 26, *) { return nil } // fade in place (see above)
        return super.contextMenuInteraction(interaction, previewForDismissingMenuWithConfiguration: configuration)
    }

    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                         previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration) -> UITargetedPreview? {
        sourcePreview() ?? super.contextMenuInteraction(interaction, previewForHighlightingMenuWithConfiguration: configuration)
    }
}

/// Tooltip (a callout): shown while the trigger is long-pressed, and a moment after the finger lifts. An inline
/// ContextMenu (`atFinger`): a long-press opens the app's menu at the finger, as Chrome's long-press `contextmenu` opens
/// Base UI's (its anchor is the point; it stays open when the finger lifts, and that lift clicks nothing).
final class NNLongPressAttachment: NSObject {
    private weak var overlay: NNOverlay?
    private weak var overlays: NNOverlays?
    private(set) weak var view: UIView?
    private let recognizer = UILongPressGestureRecognizer()
    private var hideWork: DispatchWorkItem?
    private let atFinger: Bool

    init(_ o: NNOverlay, overlays: NNOverlays, view: UIView, atFinger: Bool = false) {
        self.overlay = o
        self.overlays = overlays
        self.view = view
        self.atFinger = atFinger
        super.init()
        recognizer.minimumPressDuration = atFinger ? 0.5 : 0.4 // Chrome's long-press, Base UI's touch delay
        recognizer.addTarget(self, action: #selector(pressed(_:)))
        view.addGestureRecognizer(recognizer)
        // an iPad's pointer resting on the trigger shows it too, as a pointer's hover does on the web (Base UI's
        // delay: 600 ms), and leaving hides it
        if !atFinger, MainActor.assumeIsolated({ NNPointer.isAvailable }) { // attachments are made on the main thread
            let hover = UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:)))
            view.addGestureRecognizer(hover)
            self.hover = hover
        }
    }

    private var hover: UIHoverGestureRecognizer?
    private var showWork: DispatchWorkItem?

    @objc private func hovered(_ g: UIHoverGestureRecognizer) {
        guard let overlay, let overlays, recognizer.isEnabled else { return }
        switch g.state {
        case .began:
            hideWork?.cancel()
            let work = DispatchWorkItem { [weak overlay, weak overlays] in
                if let overlay, let overlays { overlays.openChanged(overlay, open: true, reason: "trigger-hover") }
            }
            showWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: work)
        case .ended, .cancelled:
            showWork?.cancel()
            overlays.openChanged(overlay, open: false, reason: "trigger-hover")
        default: break
        }
    }

    var isAttached: Bool { recognizer.view != nil }
    func refresh() {
        recognizer.isEnabled = overlay?.decision?.presentation != NNPresentation.none
    }
    func detach() {
        recognizer.view?.removeGestureRecognizer(recognizer)
        if let hover { hover.view?.removeGestureRecognizer(hover) }
        showWork?.cancel()
    }

    /// Automation (`longpress`): a long-press that ends at once (at the trigger's centre).
    func simulate() {
        pressed(state: .began, at: view.map { CGPoint(x: $0.bounds.midX, y: $0.bounds.midY) })
        pressed(state: .ended)
    }

    @objc private func pressed(_ g: UILongPressGestureRecognizer) { pressed(state: g.state, at: g.location(in: g.view)) }

    /// The trigger the long-press is on (its box view's element).
    private var trigger: NNElement? { (view as? NNBoxView)?.box?.owner }

    private func pressed(state: UIGestureRecognizer.State, at point: CGPoint? = nil) {
        guard let overlay, let overlays else { return }
        if atFinger {
            guard state == .began, let point, let view else { return }
            NNHaptics.automatic(.longPress, on: trigger, "context menu") // DOM/NNHaptics
            overlay.anchorPoint = view.convert(point, to: overlays.document.fixedView)
            overlays.document.setNeedsFlush() // placed at the new point even when it is open already
            overlays.openChanged(overlay, open: true, reason: "trigger-press")
            return
        }
        switch state {
        case .began:
            hideWork?.cancel()
            NNHaptics.automatic(.longPress, on: trigger, "callout")
            overlays.openChanged(overlay, open: true, reason: "trigger-press")
        case .ended, .cancelled, .failed:
            let work = DispatchWorkItem { [weak overlay, weak overlays] in
                if let overlay, let overlays { overlays.openChanged(overlay, open: false, reason: "none") }
            }
            hideWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
        default: break
        }
    }
}

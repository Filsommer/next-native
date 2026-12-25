// Keeps the focused field above the keyboard (a web island's too: NNKeyboardField): the page's scroll view is inset by the keyboard's overlap and scrolls
// the field into view; a field in a fixed box, the top layer or a modal overlay is shown by panning the screen's visual
// viewport (reveal, NNScreenController.visualPan); dragging the page dismisses the keyboard interactively, a tap outside fields ends editing
// (NNForms.activate). Also a validation message bubble at a field.

import UIKit

/// A view whose focused field is part of it (a web island's page, NNWebIslandView): NNKeyboard shows that rect, and the
/// view holds the keyboard's focus while it has one (its first responder is deep inside, WebKit's content view).
@MainActor
protocol NNKeyboardField: UIView {
    var fieldRect: CGRect? { get }
}

@MainActor
final class NNKeyboard {
    static let shared = NNKeyboard()

    private weak var control: UIView?
    private weak var scrollView: UIScrollView?
    /// Keyboard frame in screen coordinates (`.null` while hidden).
    private(set) var keyboard: CGRect = .null
    /// The bottom inset added to `scrollView`.
    private var added: CGFloat = 0

    private init() {
        let center = NotificationCenter.default
        center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { note in
            let frame = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue ?? .null
            MainActor.assumeIsolated { NNKeyboard.shared.keyboardChanged(frame) }
        }
        center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { NNKeyboard.shared.keyboardChanged(.null) }
        }
        // a focused field's layer moved (a sheet sliding up with a transform, a drawer opened by its field's focus): shown
        // again where it is now, as the browsers reveal it after their layout (didLayout is also posted per scroll)
        center.addObserver(forName: NNDocument.didLayout, object: nil, queue: nil) { _ in
            MainActor.assumeIsolated { NNKeyboard.shared.laidOut() }
        }
    }

    /// The page's scroll view around `view` (the outermost one; text views are not pages).
    static func page(of view: UIView) -> UIScrollView? {
        var outermost: UIScrollView?
        var v = view.superview
        while let cur = v {
            if let s = cur as? UIScrollView, !(s is UITextView) { outermost = s }
            v = cur.superview
        }
        return outermost
    }

    /// The screen that shows `control` by panning its visual viewport: a field in its fixed layer or top layer, in a
    /// modal overlay's container (NNScreenController.visualPan), or in a box of the page stuck at the viewport's bottom
    /// (a sticky composer: it stays there however far the page scrolls). Nil for the page's fields, which its scroll view
    /// shows, and for sheets' and popovers' (their scroll views; UIKit keeps a sheet above the keyboard).
    static func panningScreen(of control: UIView) -> NNScreenController? {
        var v: UIView? = control
        var document: NNDocument?, stuck = false
        while let cur = v {
            if let b = cur as? NNBoxView, let box = b.box, let s = b.element?.style, s[.position].keyword == "sticky", s[.bottom].number != nil,
               b.center.y < box.layoutFrame.midY - 0.5 { stuck = true }
            if let c = cur.next as? NNOverlayController { return c.mode == .modal ? document?.delegate as? NNScreenController : nil }
            if let d = cur as? NNDocumentView, let doc = d.document {
                if d === doc.fixedView || d === doc.modalView { return doc.delegate as? NNScreenController }
                document = doc
            }
            if let s = cur as? UIScrollView {
                if let screen = s.delegate as? NNScreenController { return stuck ? screen : nil } // the page
                stuck = false // (stuck to an inner scroller)
            }
            v = cur.superview
        }
        return nil
    }

    private weak var panScreen: NNScreenController?

    /// Whether `control` has the keyboard's focus, and the rect of it to show (its bounds, or its field's).
    private static func focus(of control: UIView?) -> CGRect? {
        guard let control, control.window != nil else { return nil }
        if let field = control as? NNKeyboardField { return field.fieldRect }
        return control.isFirstResponder || control.subviews.contains(where: \.isFirstResponder) ? control.bounds : nil
    }

    /// A field got focus: it is kept visible while the keyboard is up.
    func focused(_ control: UIView) {
        self.control = control
        if let screen = Self.panningScreen(of: control) {
            restore()
            scrollView = nil
            panScreen = screen
            reveal(animated: true)
            return
        }
        panScreen = nil
        let outermost = Self.page(of: control)
        if scrollView !== outermost { restore() }
        scrollView = outermost
        outermost?.keyboardDismissMode = .interactive
        adjust(animated: true)
    }

    /// Where the focused field sits in its layer at the last reveal: its top in the window with every ancestor's bounds
    /// offset (the scrollers' offsets, the visual pan) added back, so only its layer's layout and transforms move it.
    private var placed: CGFloat?
    private static func place(of control: UIView, _ rect: CGRect) -> CGFloat? {
        guard let window = control.window else { return nil }
        var y = control.convert(rect, to: window).minY, v = control.superview
        while let cur = v { y += cur.bounds.origin.y; v = cur.superview }
        return y
    }

    /// A layout (or a scroll): the field is revealed again only when its layer moved it (a scroll inside the layer, as
    /// the browsers' inner scrolls, leaves the visual viewport where it is). Android: NNScreenView.laidOut (lockstep).
    private func laidOut() {
        guard panScreen != nil, let control, let rect = Self.focus(of: control), let y = Self.place(of: control, rect),
              abs(y - (placed ?? .infinity)) > 0.25 else { return }
        reveal(animated: true)
    }

    private func keyboardChanged(_ frame: CGRect) {
        // one that ends beside the screen (carried off sideways with its field's view controller) is gone, as
        // NNScreenController.keyboardWillChange reads it
        let bounds = (control?.window ?? scrollView?.window)?.screen.bounds
        keyboard = bounds.map { frame.maxX <= $0.minX || frame.minX >= $0.maxX } == true ? .null : frame
        settled()
    }

    /// The keyboard as it is now: the page's inset and the pan for it (also once a transition that held it ended).
    func settled() {
        adjust(animated: false) // inside the keyboard's animation block
        reveal(animated: false)
    }

    /// Mobile Safari's rule for a focused field the page's scroller does not hold (WebKit's WKWebView _zoomToFocusRect;
    /// Chrome's is the same without the margin): one not entirely between the viewport's top and 50 pt above the
    /// keyboard is centered between the viewport's top and the keyboard by panning the visual viewport, at most by what
    /// the keyboard covers of the layout viewport; one already in view keeps the pan. Its rect is where its layer is now
    /// (a running transition's end: the model layers), checked again after a layout that moved it in its layer (laidOut),
    /// so a layer that moves after the focus (a sheet focused on mount below the screen, sliding up) leaves no pan it does
    /// not need; a field no pan can bring above the keyboard (below the screen) is no reason to pan.
    private func reveal(animated: Bool) {
        // (a transition moves the screen, NNScreenController.keyboardHeld: its page keeps its pan until settled())
        guard let screen = panScreen, !screen.resizesContent, !screen.keyboardHeld, let window = screen.view.window else { return }
        let viewport = screen.layoutViewportInWindow
        let keyTop = keyboard.isNull ? .infinity : window.convert(keyboard, from: window.screen.coordinateSpace).minY
        let max = Swift.max(0, viewport.maxY - keyTop) // what the keyboard covers of the layout viewport (this notification's)
        guard max > 0, let control, control.window === window, let rect = Self.focus(of: control) else {
            if screen.visualPan > max { screen.setVisualPan(max) }
            return
        }
        placed = Self.place(of: control, rect)
        let top = viewport.minY, bottom = keyTop
        let drawn = control.convert(rect, to: window) // where it is now (panned)
        let pan = screen.visualPan
        // a box that already moved for the keyboard (`bottom: env(keyboard-inset-height)`): it sits where its CSS puts it,
        // right above the keyboard, without the margin
        if drawn.minY + pan >= top - 0.5, drawn.maxY + pan <= bottom + 0.5, Self.rides(control) {
            if pan > 0.25 { screen.setVisualPan(0) }
            return
        }
        if drawn.minY >= top - 0.5, drawn.maxY <= bottom - 50 + 0.5 { if pan > max { screen.setVisualPan(max) }; return }
        if drawn.minY + pan - max >= bottom { return } // (below the screen: a layer still to come in)
        let next = Swift.min(max, Swift.max(0, drawn.midY + pan - (top + bottom) / 2))
        guard abs(next - pan) > 0.25 else { return }
        if animated { UIView.animate(withDuration: 0.25, delay: 0, options: [.curveEaseInOut]) { screen.setVisualPan(next) } }
        else { screen.setVisualPan(next) }
    }

    /// A box around `control` reads what the keyboard changes (NNComputedStyle.readsKeyboard).
    private static func rides(_ control: UIView) -> Bool {
        var v: UIView? = control
        while let cur = v {
            if (cur as? NNBoxView)?.element?.style?.readsKeyboard == true { return true }
            v = cur.superview
        }
        return false
    }

    /// `interactive-widget=resizes-content`: the keyboard came up and `page` ends at it now (NNScreenController
    /// .setKeyboardInset; never from a finger's drag of the keyboard), or a field got focus while it is up (adjust). A
    /// focused field in view stays (a chat's composer moved with the cut); one the cut took out of the page is centered in
    /// it, as Chrome scrolls it after its resize. Android: NNScreenView.revealAfterMotion (lockstep).
    func resized(_ page: UIScrollView, animated: Bool = false) {
        guard page === scrollView, let control, let rect = Self.focus(of: control) else { return }
        let r = control.convert(rect, to: page), top = page.bounds.minY + page.adjustedContentInset.top, bottom = page.bounds.maxY - page.adjustedContentInset.bottom
        if r.minY < top - 0.5 || r.maxY > bottom + 0.5 { center(r, between: top, bottom, animated: animated) }
    }

    /// Scrolls the page so `r` (its coordinates) is centered between `top` and `bottom`, as far as the page's scroll goes.
    private func center(_ r: CGRect, between top: CGFloat, _ bottom: CGFloat, animated: Bool) {
        guard let scrollView else { return }
        let low = -scrollView.adjustedContentInset.top
        let high = Swift.max(low, scrollView.contentSize.height + scrollView.adjustedContentInset.bottom - scrollView.bounds.height)
        let next = Swift.min(high, Swift.max(low, scrollView.contentOffset.y + r.midY - (top + bottom) / 2))
        guard abs(next - scrollView.contentOffset.y) > 0.25 else { return }
        scrollView.setContentOffset(CGPoint(x: scrollView.contentOffset.x, y: next), animated: animated)
    }

    private func adjust(animated: Bool) {
        // (a transition moves the screen, NNScreenController.keyboardHeld: its page keeps its inset until settled())
        guard let scrollView, let window = scrollView.window, (scrollView.delegate as? NNScreenController)?.keyboardHeld != true else { return }
        // (`interactive-widget=resizes-content`: the screen ends the page at the keyboard, nothing to inset)
        let resized = (scrollView.delegate as? NNScreenController)?.resizesContent == true
        let overlap = keyboard.isNull || resized ? 0
            : max(0, scrollView.convert(scrollView.bounds, to: nil).maxY - window.convert(keyboard, from: window.screen.coordinateSpace).minY)
        // what the scroll view already keeps clear at the bottom: the safe area, or nothing (`viewportFit: 'cover'`)
        let inset = max(0, overlap - (scrollView.adjustedContentInset.bottom - scrollView.contentInset.bottom))
        scrollView.contentInset.bottom += inset - added
        scrollView.verticalScrollIndicatorInsets.bottom += inset - added
        added = inset
        if resized { // (a notification: the screen's, setKeyboardInset)
            if animated, !keyboard.isNull { self.resized(scrollView, animated: true) }
            return
        }
        guard inset > 0, let control, let rect = Self.focus(of: control) else { return }
        // Mobile Safari's rule (WebKit's _zoomToFocusRect, as `reveal`): a field not entirely between the viewport's top
        // and 50 pt above the keyboard is centered between them, as far as the page's scroll (the keyboard's inset
        // included) goes: a chat composer in an `h-svh` page shows whole above the keyboard, its model picker and send
        // button included (the smallest scroll showed only the textarea, chatbot-template-compat). Android:
        // NNScreenView.revealFocusedField (lockstep, Chrome's center-if-needed without the margin).
        let r = control.convert(rect, to: scrollView)
        let top = scrollView.bounds.minY + scrollView.adjustedContentInset.top
        let keyTop = scrollView.convert(window.convert(keyboard, from: window.screen.coordinateSpace), from: nil).minY
        if r.minY >= top - 0.5, r.maxY <= keyTop - 50 + 0.5 { return }
        center(r, between: top, keyTop, animated: animated)
    }

    private func restore() {
        guard let scrollView, added != 0 else { return }
        scrollView.contentInset.bottom -= added
        scrollView.verticalScrollIndicatorInsets.bottom -= added
        added = 0
    }
}

/// Chrome's validation popup, natively: a small callout above (or under) the field for a few seconds, as WebKit's. It
/// lives in the page's scroll view, so it moves with the field (which scrolls into view as it takes focus).
@MainActor
enum NNValidationBubble {
    private static weak var current: UIView?

    static func show(_ message: String, at view: UIView) {
        current?.removeFromSuperview()
        guard let window = view.window else { return }
        let host: UIView = NNKeyboard.page(of: view) ?? window
        let label = UILabel()
        label.text = message
        label.numberOfLines = 0
        label.font = .preferredFont(forTextStyle: .footnote)
        label.adjustsFontForContentSizeCategory = true // follows Dynamic Type changed while it shows
        label.textColor = .label
        let bubble = UIView()
        bubble.backgroundColor = .secondarySystemBackground
        bubble.layer.cornerRadius = 8
        bubble.layer.shadowOpacity = 0.2
        bubble.layer.shadowRadius = 6
        bubble.layer.shadowOffset = CGSize(width: 0, height: 2)
        bubble.addSubview(label)
        let anchor = view.convert(view.bounds, to: host)
        let visible = window.convert(window.bounds.inset(by: window.safeAreaInsets), to: host)
        let width = min(visible.width - 32, 320)
        let size = label.sizeThatFits(CGSize(width: width - 20, height: .greatestFiniteMagnitude))
        label.frame = CGRect(x: 10, y: 8, width: size.width, height: size.height)
        let frame = CGSize(width: size.width + 20, height: size.height + 16)
        let x = min(max(visible.minX + 16, anchor.minX), visible.maxX - 16 - frame.width)
        bubble.frame = CGRect(origin: CGPoint(x: x, y: y(frame.height, anchor: anchor, visible: visible, in: host)), size: frame)
        bubble.layer.zPosition = 1000
        host.addSubview(bubble)
        current = bubble
        UIView.animate(withDuration: 0.3, delay: 3, options: []) { bubble.alpha = 0 } completion: { _ in bubble.removeFromSuperview() }
    }

    /// WebKit's place, above the field (its arrow down to it), which keeps it clear of the keyboard the field brings up
    /// (the page keeps the field above it, NNKeyboard): below only when the top of the view leaves it less room than
    /// what is left between the field and the keyboard (or the safe area's bottom).
    static func y(_ height: CGFloat, anchor: CGRect, visible: CGRect, in host: UIView) -> CGFloat {
        var bottom = visible.maxY
        if let window = host.window, !NNKeyboard.shared.keyboard.isNull {
            bottom = min(bottom, host.convert(window.convert(NNKeyboard.shared.keyboard, from: window.screen.coordinateSpace), from: window).minY)
        }
        let above = anchor.minY - 6 - height
        return above >= visible.minY || anchor.minY - visible.minY >= bottom - anchor.maxY ? above : anchor.maxY + 6
    }
}

#if DEBUG
// Where the dev button is and what it grows into (dev builds only; Kotlin: dev/NNDevMenu.kt): the button in its corner,
// the compiling pill that grows from it, and its menu: the button's glass grows out of its corner into the menu and shrinks
// back; the mark stays under the finger.

import UIKit

@MainActor
final class NNDevMenu {
    unowned let o: NNDevOverlay
    /// The open menu's view.
    let panel = UIView()
    let issues = NNDevIssues()
    private let title = UILabel(), note = UILabel(), close = NNDevClose()
    private var tiles: [NNDevToolView] = []
    private static let size = NNDevOverlay.size

    init(_ o: NNDevOverlay) {
        self.o = o
        panel.accessibilityIdentifier = "nn-dev-panel"
        panel.alpha = 0
        panel.isHidden = true
        issues.onError = { [weak o] in o?.onTap?() }
        title.text = "Next Native"
        title.font = .systemFont(ofSize: 15, weight: .semibold)
        note.font = .systemFont(ofSize: 12)
        note.textColor = .secondaryLabel
        note.lineBreakMode = .byTruncatingMiddle
        close.addAction(UIAction { [weak o] _ in o?.setOpen(false) }, for: .touchUpInside)
        for v in [issues, title, note, close] as [UIView] { panel.addSubview(v) }
    }

    /// The issues, the tools' states or the status changed.
    func render() {
        note.text = o.status
        note.textColor = o.errors.isEmpty || o.isPill ? .secondaryLabel : .systemRed
        if tiles.map(\.tool.id) != o.tools.map(\.id) { // (kept while the tools stay the same ones)
            tiles.forEach { $0.removeFromSuperview() }
            tiles = o.tools.map { tool in
                let v = NNDevToolView(tool)
                v.onTap = { [weak o] in o?.run(tool.id) }
                panel.addSubview(v)
                return v
            }
        }
        for (v, t) in zip(tiles, o.tools) { v.update(t) }
        if o.isOpen { issues.show(o) }
    }

    func willOpen(_ on: Bool) {
        if on { panel.isHidden = false }
        o.button.layoutIfNeeded()
    }
    /// What fades or staggers beside the surface's spring: the tiles scale and fade in one after the other.
    func animateOpen(_ on: Bool) {
        UIView.animate(withDuration: on ? 0.22 : 0.14, delay: on ? 0.06 : 0, options: [.beginFromCurrentState, .allowUserInteraction]) { self.panel.alpha = on ? 1 : 0 }
        guard on, !UIAccessibility.isReduceMotionEnabled else { return }
        let lead = o.corner.leading, d = CGPoint(x: lead ? -18 : 18, y: o.corner.top ? -14 : 14)
        for (i, v) in (lead ? tiles : tiles.reversed()).enumerated() {
            v.alpha = 0
            v.transform = CGAffineTransform(translationX: d.x, y: d.y).scaledBy(x: 0.7, y: 0.7)
            NNDevOverlay.spring(0.42, 0.28, delay: 0.05 + 0.035 * Double(i)) {
                v.alpha = 1
                v.transform = .identity
            }
        }
    }
    func didOpen(_ on: Bool) {
        panel.alpha = on ? 1 : 0
        panel.isHidden = !on
    }

    // MARK: - Geometry

    /// The button, shut, where its corner (and a drag) puts it.
    var rest: CGRect {
        let a = o.area, s = Self.size
        return CGRect(x: (o.corner.leading ? a.minX : a.maxX - s) + o.drag.x, y: (o.corner.top ? a.minY : a.maxY - s) + o.drag.y, width: s, height: s)
    }

    /// The compiling pill: as wide as its text, within the area (a long route is cut in its middle); it grows towards the
    /// screen's middle.
    var pill: CGRect {
        var f = rest
        f.size.width = Self.size + labelWidth(o.area.width - Self.size - 17) + 17
        if !o.corner.leading { f.origin.x = rest.maxX - f.width }
        return f
    }

    private func labelWidth(_ room: CGFloat) -> CGFloat { min(ceil(o.label.intrinsicContentSize.width), max(room, 60)) }

    /// The mark (and its touch area) centred at `c` in the button.
    private func mark(at c: CGPoint, width: CGFloat = 25) {
        o.mark.bounds.size = CGSize(width: width, height: width * NNDevMark.aspect)
        o.mark.center = c
        o.grip.frame = CGRect(x: c.x - 22, y: c.y - 22, width: 44, height: 44)
    }

    func layout() {
        guard !o.isOpen else { return layoutOpen() }
        var f = o.isPill ? pill : rest
        if o.fps.enabled {
            f.size.width = min(o.area.width, NNDevFPS.preferredWidth)
            if !o.corner.leading { f.origin.x = rest.maxX - f.width }
        }
        o.button.place(f, radius: f.height / 2)
        // (the button's content, shut or a pill)
        let s = Self.size, lead = o.corner.leading
        mark(at: CGPoint(x: lead ? s / 2 : f.width - s / 2, y: f.height / 2))
        if o.fps.enabled {
            o.fps.frame = CGRect(origin: .zero, size: f.size)
            o.grip.frame = o.fps.frame
        }
        let w = labelWidth(o.area.width - s - 17)
        text(CGRect(x: lead ? s : f.width - s - w, y: 0, width: w, height: f.height))
        o.badge.center = CGPoint(x: f.width - 5, y: 5)
        o.badge.alpha = 1
        if !panel.isHidden { pin(panel.bounds.size) }
    }

    /// The pill's text: its size at once (it would be drawn stretched), its place animated.
    private func text(_ f: CGRect) {
        UIView.performWithoutAnimation { o.label.bounds.size = f.size }
        o.label.center = CGPoint(x: f.midX, y: f.midY)
    }

    /// The open menu: the mark's row at the button's corner, the tools next to it, the issues beyond.
    private func layoutOpen() {
        let a = o.area, w = min(a.width, 316), pad: CGFloat = 12, inner = w - pad * 2, head: CGFloat = 48, tile: CGFloat = 66
        let rows = o.count == 0 ? 0 : min(issues.height(inner), a.height * 0.5 - head - tile)
        let size = CGSize(width: w, height: head + 6 + tile + (rows > 0 ? rows + 10 : 0) + pad)
        let top = o.corner.top, lead = o.corner.leading
        o.button.place(CGRect(x: lead ? a.minX : a.maxX - w, y: top ? a.minY : a.maxY - size.height, width: w, height: size.height), radius: 30)
        pin(size)
        let y = top ? 2 : size.height - head - 2
        mark(at: CGPoint(x: lead ? 30 : w - 30, y: y + head / 2))
        // (the panel's parts at once while it does not show yet: only the surface moves then)
        let place = {
            self.title.frame = CGRect(x: lead ? 56 : 52, y: y + 6, width: w - 108, height: 19)
            self.note.frame = CGRect(x: self.title.frame.minX, y: y + 25, width: self.title.frame.width, height: 16)
            for l in [self.title, self.note] { l.textAlignment = lead ? .left : .right }
            self.close.frame = CGRect(x: lead ? w - 42 : 12, y: y + head / 2 - 15, width: 30, height: 30)
            let ty = top ? head + 6 : size.height - head - 6 - tile, gap: CGFloat = 8
            let each = (inner - gap * CGFloat(max(self.tiles.count - 1, 0))) / CGFloat(max(self.tiles.count, 1))
            for (i, t) in self.tiles.enumerated() {
                let at = t.transform
                t.transform = .identity
                t.frame = CGRect(x: pad + CGFloat(i) * (each + gap), y: ty, width: each, height: tile)
                t.transform = at
            }
            self.issues.isHidden = rows == 0
            self.issues.frame = CGRect(x: pad, y: top ? ty + tile + 10 : pad, width: inner, height: rows)
        }
        if panel.alpha < 0.01 { UIView.performWithoutAnimation { place(); panel.layoutIfNeeded() } } else { place() }
        text(CGRect(x: lead ? 40 : w - 40, y: y, width: 0, height: head))
        o.badge.alpha = 0
    }

    /// The open panel `size` big in the button's surface (also while it grows or shrinks): the corner the button is in.
    private func pin(_ size: CGSize) {
        let b = o.button.bounds.size
        panel.bounds.size = size
        panel.center = CGPoint(x: (o.corner.leading ? 0 : b.width - size.width) + size.width / 2, y: (o.corner.top ? 0 : b.height - size.height) + size.height / 2)
    }
}
#endif

// An island `<img>`'s `load` and `error` events (HTML §4.8.4.3.5, "update the image data"). Each `<img>` an island renders
// keeps its current request (`NNImageRequest`: the URL native shows, NNDocument.imageURL; its state; its natural size),
// read by the image loader as `new Image()` reads one (NNImageView.naturalSize: the memory cache, a raster's header, an
// SVG file). Once known, `load` (a picture) or `error` (no response, an error page, data that is no picture) is queued
// as a task at the element: it does not bubble (React's onLoad / onError, next/image's). A `loading=lazy` image fires
// once its box comes within a screen of the visible area (where its picture decodes: NNImageView.onScreen); one that
// is not rendered (`display: none`) never does, as in Chrome. A listener added after the event gets nothing.
// `complete` and `naturalWidth`/`naturalHeight` read the request (forms.js, op `image`). Server-rendered images (no
// JS) keep none. Android: dom/NNImageEvents.kt.

import UIKit

final class NNImageRequest {
    enum State { case loading, loaded, broken }
    let url: URL?
    var state: State = .loading
    /// Natural size: image pixels / the candidate's density (an SVG's: its CSS size), zero until loaded.
    var size: CGSize = .zero
    /// A lazy image's outcome waits for its box to come near the screen.
    var waiting = false
    init(url: URL?) { self.url = url }

    /// What `complete`, `naturalWidth` and `naturalHeight` read (forms.js).
    var json: [String: Any] { ["complete": state != .loading, "width": Double(size.width), "height": Double(size.height)] }
}

extension NNDocument {
    /// An island's `<img>` was synced showing `url`: a new URL starts a new request.
    /// `density`: the candidate's (`naturalWidth` = the picture's width / it, as in Chrome).
    func syncImageRequest(_ el: NNElement, url: URL?, density: Double = 1) {
        if let r = el.imageRequest, r.url == url { return }
        let r = NNImageRequest(url: url)
        el.imageRequest = r
        guard let url else { r.state = .broken; return } // no source: complete, broken, no event (React drops src="")
        NNImageView.naturalSize(of: url) { [weak self, weak el, weak r] size in
            guard let self, let el, let r, el.imageRequest === r else { return } // another source since
            r.state = size == nil ? .broken : .loaded
            r.size = size.map { CGSize(width: $0.width / density, height: $0.height / density) } ?? .zero
            if el.props["loading"]?.string?.lowercased() == "lazy", !self.nearScreen(el) {
                r.waiting = true
                lazyImages.add(el)
                if lazyImageObserver == nil {
                    lazyImageObserver = NotificationCenter.default.addObserver(forName: Self.didLayout, object: self, queue: nil) { [weak self] _ in
                        MainActor.assumeIsolated { self?.lazyImagesCheck() }
                    }
                }
            } else {
                queueImageEvent(el, r)
            }
        }
    }

    private func nearScreen(_ el: NNElement) -> Bool { (el.box?.view as? NNImageView)?.onScreen(margin: 1) == true }

    private func lazyImagesCheck() {
        for el in lazyImages.allObjects where nearScreen(el) {
            lazyImages.remove(el)
            if let r = el.imageRequest, r.waiting { r.waiting = false; queueImageEvent(el, r) }
        }
    }

    private func queueImageEvent(_ el: NNElement, _ r: NNImageRequest) {
        NNEventLoop.afterEvent { [weak self, weak el, weak r] in
            guard let self, let el, let r, el.imageRequest === r else { return }
            dispatchHere(r.state == .loaded ? "load" : "error", at: el)
        }
    }
}

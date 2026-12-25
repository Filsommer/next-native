// An island `<img>`'s `load` and `error` events (HTML §4.8.4.3.5, "update the image data"). Each `<img>` an island renders
// keeps its current request (`NNImageRequest`: the URL native shows, NNDocument.imageURL; its state; its natural size),
// read off nn-core by the image loader as `new Image()` reads one (render/NNImages.header: a raster's header, an SVG
// file; NNScreen sets `readImageHeader`). Once known, `load` (a picture) or `error` (no response, an HTTP error, data that
// is no picture) is queued as a task at the element: it does not bubble (React's onLoad / onError, next/image's). A
// `loading=lazy` image fires once its box comes within a screen of the viewport; one that is not rendered never does, as
// in Chrome. A listener added after the event gets nothing. `complete` and `naturalWidth`/`naturalHeight` read the
// request (forms.js, op `image`). Server-rendered images (no JS) keep none. iOS: DOM/NNImageEvents.swift.

package dev.nextnative.dom

class NNImageRequest(val url: String?) {
    enum class State { LOADING, LOADED, BROKEN }
    var state = State.LOADING
    /** Natural size: image pixels / the candidate's density (an SVG's: its CSS size), zero until loaded. */
    var width = 0f
    var height = 0f
    /** A lazy image's outcome waits for its box to come near the screen. */
    var waiting = false

    /** What `complete`, `naturalWidth` and `naturalHeight` read (forms.js). */
    fun json(): Map<String, Any?> = mapOf("complete" to (state != State.LOADING), "width" to width.toDouble(), "height" to height.toDouble())
}

/** An island's `<img>` was synced showing `url`: a new URL starts a new request. nn-core. */
internal fun NNDocument.syncImageRequest(el: NNElement, url: String?, density: Double = 1.0) {
    if (el.imageRequest?.let { it.url == url } == true) return
    val r = NNImageRequest(url)
    el.imageRequest = r
    if (url == null) { r.state = NNImageRequest.State.BROKEN; return } // no source: complete, broken, no event (React drops src="")
    val read = readImageHeader ?: return // the JVM harness: no loader
    read(url) { w, h ->
        if (el.imageRequest !== r) return@read // another source since
        val ok = w > 0f && h > 0f
        r.state = if (ok) NNImageRequest.State.LOADED else NNImageRequest.State.BROKEN
        if (ok) { r.width = (w / density).toFloat(); r.height = (h / density).toFloat() }
        if (el.props["loading"]?.string?.lowercase() == "lazy" && !nearScreen(el)) {
            r.waiting = true
            lazyImages.add(el)
        } else queueImageEvent(el, r)
    }
}

/** Within a screen of the viewport (as iOS's NNImageView.onScreen(margin: 1)). */
private fun NNDocument.nearScreen(el: NNElement): Boolean {
    if (el.box == null || hasNoBox(el)) return false
    val g = dev.nextnative.forms.NNFormsBridge.geometry(el, this)
    if (g["connected"] != true) return false
    val x = (g["x"] as Double); val y = (g["y"] as Double); val w = (g["width"] as Double); val h = (g["height"] as Double)
    val vw = env.width.toDouble(); val vh = env.height.toDouble()
    return x + w >= -vw && x <= 2 * vw && y + h >= -vh && y <= 2 * vh
}

/** After a flush or a scroll: lazy images that came near the screen fire. nn-core. */
internal fun NNDocument.lazyImagesCheck() {
    val it = lazyImages.iterator()
    while (it.hasNext()) {
        val el = it.next()
        val r = el.imageRequest
        if (r == null || !r.waiting || el.parent == null) { it.remove(); continue } // fired, replaced or removed
        if (!nearScreen(el)) continue
        it.remove()
        r.waiting = false
        queueImageEvent(el, r)
    }
}

private fun NNDocument.queueImageEvent(el: NNElement, r: NNImageRequest) {
    schedule(Runnable {
        if (el.imageRequest !== r) return@Runnable
        dispatch(if (r.state == NNImageRequest.State.LOADED) "load" else "error", el, emptyMap(), bubbles = false)
    })
}

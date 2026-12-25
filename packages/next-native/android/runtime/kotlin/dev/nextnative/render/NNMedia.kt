// `<video>` and `<audio>` (HTMLMediaElement) on the framework's android.media.MediaPlayer: the twin of
// ios/Runtime/DOM/NNMedia.swift. The element's box is an image box (CSS replaced sizing, object-fit, the poster through
// the image loader, drawn by NNBoxView); the frames are a TextureView above the poster, scaled by object-fit with its
// transform (and object-position, as images). Natural size: the video's once prepared, else the width/height
// attributes', else the poster's, else 300 × 150 without a ratio; `<audio controls>` is Chrome's 300 × 54 bar (UA),
// `<audio>` without controls has no box (UA `display: none !important`).
//
// Threads: `NNMedia` is nn-core's: the HTML state machine, the events in Chrome's order (the same rules and order as the
// Swift twin: loadstart, durationchange, loadedmetadata, loadeddata, canplay, canplaythrough; play, playing; timeupdate
// at 4 Hz; seeking → HAVE_METADATA → timeupdate, seeked, canplay, (playing), canplaythrough; timeupdate, pause, ended or a
// loop's seek to 0; volumechange, ratechange, error), the autoplay rule (sound needs a gesture of the last 5 s or an element
// the user started; muted needs nothing), the DOM shim's op (forms.js `media`) and the decoder cap. `NNMediaPlayer` is
// main's: it owns the MediaPlayer (made on first need, released with the element or by the cap) and reports back to
// nn-core; `NNMediaView` (main) shows its frames and android.widget.MediaController (tap to show) for `controls`.
// Lifecycle: a view no longer visible (a navigation, a tab switch, the app in the background: onVisibilityAggregated)
// pauses its element; a muted one so paused resumes when shown again. A muted `autoplay` video plays only while its box
// is in the viewport (Chrome's and Safari's rule): it waits there, pauses when scrolled out and resumes when back.
// Audio focus only for playback with sound.
// The decoder cap: at most `cap` MediaPlayers at once; more elements wait for one (in order). Only a paused player that
// has loaded and drawn its first frame gives its own up (off the viewport first, then the least recently used): its
// element keeps its state (readyState, metadata, position) and its frame; play() or a seek makes a player again.

package dev.nextnative.render

import dev.nextnative.app.NNSystemBars
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.SurfaceTexture
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaCodecList
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import android.widget.MediaController
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNBox
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import dev.nextnative.model.NNMediaCap
import dev.nextnative.model.NNValue
import kotlin.math.max
import kotlin.math.min

/** nn-core: one media element's HTML state (what forms.js reads) and its commands to main's player. */
class NNMedia(val element: NNElement, val document: NNDocument) {
    val isVideo = element.tag == "video"
    var paused = true; private set
    var ended = false; private set
    var seeking = false; private set
    var muted = flag("muted"); private set
    var volume = 1f; private set
    var rate = 1f; private set
    var readyState = 0; private set
    var networkState = 0; private set
    var errorCode = 0; private set
    var duration = Double.NaN; private set
    /** The video's size once prepared (layout's natural size), CSS px = video pixels, as Chrome's videoWidth. */
    var videoSize: FloatArray? = null; private set
    /** The poster's natural size (NNDocument.imageLoaded). */
    var posterSize: FloatArray? = null
    var source: String? = null; private set
    /** HTML's "show poster" flag; main hides the frames (and keeps the poster) while it holds with a poster. */
    @Volatile var showsPoster = true; private set
    var hasPoster = false
    @Volatile var fit = "contain"
    /** `object-position`: x %, x CSS px, y %, y CSS px (CSS Images 3 §5.5); null: centred. */
    @Volatile var objectPosition: FloatArray? = null
    @Volatile var controls = false; private set
    private var allowed = false
    private var awaitingPlaying = false
    private var resumeOnShow = false
    private var startPosition = 0.0
    /** Where a player the cap took stands (its still's time, main reads it to read the still again). */
    val stillPosition get() = startPosition
    private var position = 0.0
    private var positionAt = 0L
    private var lastTick = 0L
    private var mutedProp = muted
    private var lastUse = SystemClock.uptimeMillis()
    /** Main's player (only main touches it; nn-core keeps the reference to post commands with). */
    @Volatile var player: NNMediaPlayer? = null; private set
    /** The box intersects the viewport (main reports it, videos): muted autoplay waits for it; the cap prefers others. */
    @Volatile var inViewport = false
    /** How far the box is from the viewport in screens (main reports it, videos): 0 on it, n within n screens, 3 beyond. */
    @Volatile var screens = 3; private set
    /** The frames' view (main's; the latest one made for the box): a player made later binds to it. */
    @Volatile var view: NNMediaView? = null
    /** Playing (or waiting to) by muted autoplay: it pauses out of the viewport and starts again in it. */
    private var autoMuted = false
    private var waitsForViewport = false
    /** The cap took its player: its state and frame stay until a player is made again (and has prepared). */
    private var suspended = false
    /** preload=none held its load back (HTML's resource fetch waits): a preload raised later, or play()/load(), starts it. */
    private var deferredLoad = false
    /** The player drew its first frame (or cannot draw one): the cap may take it. */
    private var framed = false
    /** A frame of this source drew (the view keeps it when the cap takes the player). */
    private var drew = false

    init {
        if (element.props["src"]?.string?.isNotEmpty() == true) load(chosenSource())
    }

    private fun flag(name: String): Boolean {
        for (key in listOf(name, name.lowercase())) when (val v = element.props[key]) {
            is NNValue.Bool -> return v.value
            is NNValue.Str -> return true
            is NNValue.Number -> return v.value != 0.0
            else -> {}
        }
        return false
    }
    private val autoplay get() = flag("autoPlay")
    private val loops get() = flag("loop")
    private val preloadNone get() = element.props["preload"]?.string?.lowercase() == "none"

    /** HTML's resource selection: `src`, else the first `<source>` whose type this device decodes. */
    private fun chosenSource(): String? {
        element.props["src"]?.string?.let { return if (it.isEmpty()) null else document.resolveAsset(it) }
        for (c in element.children) {
            if (c.tag != "source") continue
            val src = c.props["src"]?.string ?: continue
            if (src.isEmpty()) continue
            val t = c.props["type"]?.string
            if (!t.isNullOrEmpty() && canPlayType(t).isEmpty()) continue
            return document.resolveAsset(src)
        }
        return null
    }

    /** At each sync of the element's image box (NNDocument.syncImage): props, the source, the natural size. */
    fun sync(box: NNBox, objectFit: String?, objectPosition: FloatArray? = null) {
        fit = objectFit ?: "contain"
        this.objectPosition = objectPosition
        controls = flag("controls")
        val m = flag("muted")
        if (m != mutedProp) { mutedProp = m; setMuted(m) } // React's `muted` prop changed (else JS's value stays)
        val url = chosenSource()
        if (url != source) load(url)
        // preload raised from none (a feed's next clip): the deferred load starts, as Chrome's StartDeferredLoad
        else if (deferredLoad && !preloadNone) makePlayer()
        natural(box)
        if (isVideo) {
            textTracks.sync(element, document)
            captionStyle = captionStyle()
            cuesChanged()
        }
    }

    // MARK: captions (render/NNCaptions)

    /** The `<track>` children's text tracks (videos). */
    val textTracks by lazy { NNTextTracks(this) }
    @Volatile var captionStyle = NNCaptionStyle(); private set
    /** In fullscreen (main's NNMediaView): `fullscreenchange` at the element when it enters or leaves. */
    var fullscreen = false; private set

    /** The video's `::cue` style (the UA's white on rgba(0,0,0,.8) in sans-serif, author rules over it); the font size is
     *  Chrome's 5 % of the video's smaller side unless a `::cue` rule sets one. */
    private fun captionStyle(): NNCaptionStyle {
        val rules = document.rulesOf(element) ?: return NNCaptionStyle()
        val parent = element.style ?: return NNCaptionStyle()
        val s = dev.nextnative.style.NNStyleResolver.compute(rules, table = document.styles, env = document.env,
            state = element.styleState.union(dev.nextnative.style.NNElementState.cue), node = element, parent = parent,
            pseudo = dev.nextnative.style.NNElementState.cue)
        val fonts = document.fonts
        val family = fonts.firstAvailable(s[dev.nextnative.style.NNProp.fontFamily].keyword ?: "sans-serif")
        val italic = s[dev.nextnative.style.NNProp.fontStyle].keyword.let { it == "italic" || it == "oblique" }
        val w = s.fontWeight
        val faces = arrayOf<android.graphics.Typeface?>(fonts.face(family, w, italic).typeface, fonts.face(family, max(700.0, w), italic).typeface,
            fonts.face(family, w, true).typeface, fonts.face(family, max(700.0, w), true).typeface)
        val shadow = (s[dev.nextnative.style.NNProp.textShadow].list?.firstOrNull() as? dev.nextnative.style.NNStyleValue.Obj)?.members
        val d = fonts.density
        var color = s[dev.nextnative.style.NNProp.color].color?.let { NNColors.argb(s.colorMatrix.apply(it)) } ?: 0xFFFFFFFF.toInt()
        var background = s[dev.nextnative.style.NNProp.backgroundColor].color?.let { NNColors.argb(s.colorMatrix.apply(it)) } ?: 0
        var scale = 1f
        // the user's caption preferences (Settings › Accessibility › Captions), as Chrome for Android applies them while
        // captions are on: over the UA's style, the cue background (the window's, else the background's) over the author's
        // too; the author's colour stays. The twin of NNSystemCaptions (iOS: MediaAccessibility's).
        val cm = NNMediaPlayer.context?.getSystemService(android.content.Context.CAPTIONING_SERVICE) as? android.view.accessibility.CaptioningManager
        if (cm != null && cm.isEnabled) {
            val u = cm.userStyle
            if (color == 0xFFFFFFFF.toInt() && u.hasForegroundColor()) color = u.foregroundColor
            background = if (u.hasWindowColor() && android.graphics.Color.alpha(u.windowColor) > 0) u.windowColor
                else if (u.hasBackgroundColor()) u.backgroundColor else 0
            scale = cm.fontScale
        }
        return NNCaptionStyle(
            color = color, background = background, scale = scale,
            faces = faces, sizePx = if (s.fontSize != parent.fontSize) (s.fontSize * d).toFloat() else null,
            shadow = shadow?.let { floatArrayOf(((it["x"]?.number ?: 0.0) * d).toFloat(), ((it["y"]?.number ?: 0.0) * d).toFloat(), ((it["blur"]?.number ?: 0.0) * d / 2).toFloat().coerceAtLeast(0.01f)) },
            shadowColor = shadow?.get("color")?.color?.let { NNColors.argb(s.colorMatrix.apply(it)) } ?: 0)
    }

    /** The media time moved since the source loaded (playback, a seek): Chrome works out active cues only from then on (a
     *  cue at 0 does not show on a paused video that never played or seeked). */
    private var timeMarched = false

    /** The time or the tracks changed: the active cues again (cuechange), drawn over the frames (main). */
    fun cuesChanged(timeEvent: Boolean = false) {
        if (!isVideo) return
        if (timeEvent) timeMarched = true
        if (!timeMarched) return
        val shown = textTracks.update(currentTime, !paused && readyState > 0, rate.toDouble())
        val style = captionStyle
        main.post { view?.showCaptions(shown, style) }
    }

    /** A text track's `load` / `error` (at its <track>) or `cuechange` (forms.js's TextTrack, through the video). */
    fun trackEvent(event: String, track: NNTextTracks.Track) {
        if (element.id <= 0) return
        val i = textTracks.index(track.element ?: return)
        if (i < 0) return
        val target = if (event == "nnCueChange") element else track.element ?: return
        document.schedule(Runnable { document.dispatch(event, target, if (event == "nnCueChange") mapOf("track" to i.toDouble()) else emptyMap(), bubbles = false) })
    }

    /** Main: the video entered or left fullscreen. */
    fun fullscreenChanged(on: Boolean) {
        if (on == fullscreen) return
        fullscreen = on
        if (element.id > 0) document.schedule(Runnable { document.dispatch("fullscreenchange", element) })
    }

    /** The box's natural size: the video's, the attributes', the poster's, else HTML's 300 × 150 without a ratio. */
    fun natural(box: NNBox) {
        if (!isVideo) { box.naturalSize = floatArrayOf(300f, 54f); box.partialNatural = NNNaturalSize(300f, 54f, null, null); return }
        val attrs = attrSize()
        val n = videoSize ?: attrs ?: posterSize
        box.partialNatural = if (n == null) NNNaturalSize(300f, 150f, null, null) else null
        box.naturalSize = n ?: floatArrayOf(300f, 150f)
    }
    private fun attrSize(): FloatArray? {
        fun px(v: NNValue?): Float? = when (v) {
            is NNValue.Number -> v.value.toFloat()
            is NNValue.Str -> v.value.removeSuffix("px").trim().toFloatOrNull()
            else -> null
        }
        val w = px(element.props["width"]) ?: return null
        val h = px(element.props["height"]) ?: return null
        return floatArrayOf(w, h)
    }

    // MARK: loading

    fun load(url: String?) {
        val wasPlaying = !paused
        releasePlayer()
        if (suspended) main.post { view?.sourceChanged() } // no player to release: the cap's still goes now (iOS drops it too)
        suspended = false; waitsForViewport = false; autoMuted = false; drew = false; deferredLoad = false
        source = url
        if (readyState > 0 || networkState != 0) queue("emptied")
        readyState = 0; duration = Double.NaN; videoSize = null; ended = false; errorCode = 0; startPosition = 0.0; position = 0.0
        showsPoster = true
        if (wasPlaying) { paused = true; queue("pause") }
        sizeChanged()
        if (url == null) { networkState = if (element.props["src"] != null) 3 else 0; return }
        networkState = 2
        queue("loadStart")
        if (preloadNone && !autoplay) { networkState = 1; deferredLoad = true; return }
        makePlayer()
    }

    /** A player for the source: at the cap it waits for one to be given up, unless playback needs it now (`force`). */
    private fun makePlayer(force: Boolean = false) {
        if (source == null || player != null) return
        deferredLoad = false
        // nothing far enough to take: one load at a time runs past the cap (metadata and a frame for every element, as
        // Chrome); once it has a frame the cap takes the farthest player back (rebalance)
        if (!force && held.size >= cap && !evictOne(this) && held.size > cap) { if (this !in waiting) waiting.add(this); return }
        waiting.remove(this)
        val url = source ?: return
        held.add(this)
        lastUse = SystemClock.uptimeMillis()
        framed = false
        val p = NNMediaPlayer(this, url, muted, volume)
        player = p
        val at = if (suspended) (startPosition * 1000).toLong() else -1L
        main.post { p.start(); if (at >= 0) p.seek(at, false); view?.bind() }
    }

    private fun releasePlayer(keepFrame: Boolean = false) {
        waiting.remove(this)
        val p = player ?: return
        player = null
        held.remove(this)
        main.post { p.release(keepFrame) }
    }

    /** The cap may take its player: paused, loaded, its frame drawn, not seeking. */
    private val evictable get() = player != null && paused && !suspended && readyState > 0 && framed && !seeking

    // main's reports (posted to nn-core)

    internal fun prepared(p: NNMediaPlayer, durationMs: Int, w: Int, h: Int) {
        if (p !== player) return
        if (suspended) { // made again after the cap: the state stayed; it started where it was (NNMediaPlayer's seek)
            suspended = false; framed = true
            positionAt = SystemClock.uptimeMillis()
            if (!paused) post { it.play(rate) }
            return rebalance()
        }
        if (readyState > 0) return
        duration = if (durationMs < 0) Double.POSITIVE_INFINITY else durationMs / 1000.0
        if (isVideo && w > 0 && h > 0) videoSize = floatArrayOf(w.toFloat(), h.toFloat())
        sizeChanged()
        readyState = 1
        queue("durationChange"); queue("loadedMetadata")
        if (startPosition > 0) seek(startPosition, events = false)
        readyState = 3
        queue("loadedData"); queue("canPlay")
        readyState = 4; networkState = 1
        queue("canPlayThrough")
        if (!isVideo) framed = true else frameFallback(p, 0)
        if (paused && autoplay && (muted || allowed)) {
            if (isVideo && muted && !allowed && !inViewport) waitsForViewport = true
            else { play(gesture = false, auto = true); autoMuted = muted && !allowed }
        } else if (!paused) post { it.play(rate) }
        rebalance()
    }

    /** A box off the viewport (or a parked page's) draws no frame: the cap may take its player after 2 s; one in the
     *  viewport after 10 s at most. */
    private fun frameFallback(p: NNMediaPlayer, tries: Int) {
        NNCore.postDelayed({
            if (player === p && !framed) {
                if (inViewport && tries < 4) frameFallback(p, tries + 1)
                else { framed = true; rebalance() }
            }
        }, 2000)
    }

    /** Main: its first frame drew. */
    internal fun frameShown(p: NNMediaPlayer) {
        if (p !== player) return
        drew = true
        if (!framed) { framed = true; rebalance() }
    }

    internal fun startedPlaying(p: NNMediaPlayer) {
        if (p !== player) return
        if (awaitingPlaying && readyState >= 3) { awaitingPlaying = false; queue("playing") }
    }

    internal fun positionReport(p: NNMediaPlayer, ms: Int) {
        if (p !== player) return
        position = ms / 1000.0
        positionAt = SystemClock.uptimeMillis()
        // Chrome's timeupdate: a 250 ms timer while playing
        if (!paused && !seeking && readyState > 0 && positionAt - lastTick >= 200) queue("timeUpdate")
    }

    internal fun seekDone(p: NNMediaPlayer, ms: Int, events: Boolean) {
        if (p !== player) return
        seeking = false
        position = ms / 1000.0; positionAt = SystemClock.uptimeMillis()
        if (!events) return
        readyState = 3
        queue("timeUpdate"); queue("seeked"); queue("canPlay")
        if (awaitingPlaying && !paused) { awaitingPlaying = false; queue("playing") }
        readyState = 4
        queue("canPlayThrough")
    }

    internal fun completed(p: NNMediaPlayer) {
        if (p !== player) return
        if (loops) { seek(0.0, events = true); post { it.play(rate) }; return }
        ended = true
        position = if (duration.isFinite()) duration else position; positionAt = SystemClock.uptimeMillis()
        if (!paused) { paused = true; queue("timeUpdate"); queue("pause") }
        queue("ended")
        focus()
    }

    /** HTML's (Chrome's) MediaError code: before the metadata any failure is MEDIA_ERR_SRC_NOT_SUPPORTED (4), after it
     *  a network one MEDIA_ERR_NETWORK (2), else MEDIA_ERR_DECODE (3); the iOS twin's NNMedia.errorCode. */
    internal fun failed(p: NNMediaPlayer, network: Boolean) {
        if (p !== player) return
        errorCode = if (readyState == 0) 4 else if (network) 2 else 3
        networkState = 3
        queue("error")
    }

    /** Main: the box became visible or not (a navigation, a tab, the app's background). */
    fun visibilityChanged(shown: Boolean) {
        if (!shown) { if (!paused) { val resume = muted; val auto = autoMuted; pause(); resumeOnShow = resume; autoMuted = auto } }
        else if (resumeOnShow) play(gesture = false, auto = true)
    }

    /** Main: the box's distance from the viewport in screens changed (then `regain`). */
    fun screensChanged(n: Int) {
        screens = n
        if (n <= 1) near.add(this) else near.remove(this)
        regain()
        if (waiting.isNotEmpty()) rebalance()
    }

    /** Main: the box entered or left the viewport (scrolling, layout). */
    fun viewportChanged(shown: Boolean) {
        inViewport = shown
        if (shown && suspended && !drew) makePlayer() // the cap took it before it drew (no surface off screen): its frame
        // waiting for a player while it would autoplay here: it plays (as Chrome loads and plays every one in view)
        if (shown && player == null && this in waiting && autoplay && (muted || allowed)) makePlayer(force = true)
        if (shown && waitsForViewport) {
            waitsForViewport = false
            if (paused && muted) { play(gesture = false, auto = true); autoMuted = true }
        } else if (!shown && autoMuted && !paused && muted) { pause(); autoMuted = true; waitsForViewport = true }
    }

    // MARK: methods (the DOM shim, the controls)

    /** play(): null when playback starts, else the promise's DOMException name (`auto`: autoplay, a resume). */
    fun play(gesture: Boolean, auto: Boolean = false): String? {
        if (gesture || (!muted && hasActivation)) allowed = true
        if (!muted && !allowed) return "NotAllowedError"
        if (source == null || errorCode != 0) return "NotSupportedError"
        resumeOnShow = false
        if (!auto) { autoMuted = false; waitsForViewport = false }
        lastUse = SystemClock.uptimeMillis()
        if (player == null) { if (!suspended) networkState = 2; makePlayer(force = true) }
        if (ended || (duration.isFinite() && currentTime >= duration)) seek(0.0, events = true)
        showsPoster = false
        post { it.showFrames() }
        if (paused) {
            paused = false; ended = false
            lastTick = SystemClock.uptimeMillis() // the first timeupdate 250 ms in
            positionAt = lastTick
            queue("play")
            awaitingPlaying = true
        }
        if (readyState > 0) post { it.play(rate) }
        focus()
        return null
    }

    fun pause() {
        resumeOnShow = false
        autoMuted = false; waitsForViewport = false
        if (paused) return
        position = currentTime; positionAt = SystemClock.uptimeMillis()
        paused = true
        awaitingPlaying = false
        lastUse = positionAt
        post { it.pause() }
        queue("timeUpdate"); queue("pause")
        focus()
        rebalance()
    }

    val currentTime: Double get() {
        if (player == null || readyState == 0) return startPosition
        val t = if (!paused && !seeking) position + (SystemClock.uptimeMillis() - positionAt) / 1000.0 * rate else position
        return if (duration.isFinite()) min(t, duration) else t
    }

    fun seek(to: Double, events: Boolean = true) {
        val t = max(0.0, if (duration.isFinite()) min(to, duration) else to)
        showsPoster = false
        post { it.showFrames() }
        ended = false
        if (suspended) { // the cap took its player: one is made again, starting at `t` (the seek's events when it lands)
            startPosition = t; position = t; positionAt = SystemClock.uptimeMillis()
            if (events) { seeking = true; readyState = 1; queue("seeking") }
            if (player == null) makePlayer(force = true)
            post { it.seek((t * 1000).toLong(), events) }
            return
        }
        if (player == null || readyState == 0) { startPosition = t; return }
        seeking = true
        position = t; positionAt = SystemClock.uptimeMillis()
        if (events) { readyState = 1; queue("seeking") }
        post { it.seek((t * 1000).toLong(), events) }
    }

    fun setMuted(m: Boolean) {
        if (m == muted) return
        muted = m
        val v = volume
        post { it.volume(if (m) 0f else v) }
        queue("volumeChange")
        if (!m) autoMuted = false
        if (!m && !paused && !allowed && !hasActivation) pause()
        if (!m && hasActivation) allowed = true
        focus()
    }

    fun setVolume(v: Float) {
        val x = v.coerceIn(0f, 1f)
        if (x == volume) return
        volume = x
        if (!muted) post { it.volume(x) }
        queue("volumeChange")
    }

    fun setRate(r: Float) {
        if (r == rate || !r.isFinite()) return
        position = currentTime; positionAt = SystemClock.uptimeMillis()
        rate = r
        if (!paused && readyState > 0) post { it.play(r) }
        queue("rateChange")
    }

    fun reload() { load(chosenSource()); if (player == null && source != null) makePlayer() }

    fun release() { pause(); releasePlayer(); near.remove(this); rebalance() }

    /** The cap takes its player: readyState, the metadata, the position and the frame stay. */
    private fun suspend() {
        startPosition = currentTime; position = startPosition
        suspended = true
        releasePlayer(keepFrame = true)
    }

    private fun post(cmd: (NNMediaPlayer) -> Unit) { val p = player ?: return; main.post { cmd(p) } }

    private fun sizeChanged() {
        val box = element.box ?: return
        if (box.isReleased) return
        natural(box)
        document.naturalRatioArrived(element) // `aspect-ratio: auto <ratio>` (dom/NNAutoRatio)
        dev.nextnative.layout.NNYogaNative.markDirty(box.yoga)
        var e: NNElement? = element // an atomic inline's text box is measured again (as an image's natural size)
        while (e != null) { e.box?.inlineHost?.textChanged(); e = e.parent }
        document.setNeedsFlush()
    }

    private fun queue(event: String) {
        if (event == "timeUpdate") lastTick = SystemClock.uptimeMillis()
        if (event == "emptied") { timeMarched = false; main.post { view?.showCaptions(emptyList(), captionStyle) } }
        if (event in CUE_TIMES) cuesChanged(timeEvent = true)
        if (element.id <= 0) return // server-rendered: no JS listens
        document.schedule(Runnable { document.dispatch(event, element, emptyMap(), bubbles = false) })
    }

    /** Audio focus while something plays with sound (Chrome's), none for muted playback (the user's music goes on). */
    private fun focus() {
        val loud = held.any { !it.paused && !it.muted } || (!paused && !muted)
        main.post { NNMediaPlayer.focus(loud) }
    }

    fun op(args: Map<String, Any?>): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        when (args["do"] as? String) {
            "play" -> { val e = play(gesture = false); if (e != null) out["rejected"] = e else if (!awaitingPlaying) out["playing"] = true }
            "pause" -> pause()
            "load" -> reload()
            "seek" -> (args["time"] as? Double)?.let { seek(it) }
            "muted" -> setMuted(args["value"] as? Boolean ?: false)
            "volume" -> setVolume(((args["value"] as? Double) ?: 1.0).toFloat())
            "rate" -> setRate(((args["value"] as? Double) ?: 1.0).toFloat())
            "canPlayType" -> return mapOf("result" to canPlayType(args["type"] as? String ?: ""))
            "tracks" -> return mapOf("tracks" to textTracks.tracks.map { it.json() }) // forms.js textTracks
            "cues" -> return mapOf("cues" to (textTracks.tracks.getOrNull(((args["track"] as? Double) ?: -1.0).toInt())?.cues?.map { it.json() } ?: emptyList()))
            "trackMode" -> { textTracks.setMode(((args["track"] as? Double) ?: -1.0).toInt(), args["mode"] as? String ?: ""); return mapOf("tracks" to textTracks.tracks.map { it.json() }) }
            "fullscreen" -> if (isVideo) main.post { view?.enterFullscreen() }
            "exitFullscreen" -> main.post { view?.exitFullscreen() }
        }
        out["fullscreen"] = fullscreen
        out["paused"] = paused; out["ended"] = ended; out["seeking"] = seeking; out["muted"] = muted
        out["volume"] = volume.toDouble(); out["playbackRate"] = rate.toDouble(); out["readyState"] = readyState.toDouble()
        out["networkState"] = networkState.toDouble(); out["currentTime"] = currentTime
        out["duration"] = if (duration.isNaN()) "NaN" else if (duration.isInfinite()) "Infinity" else duration
        out["videoWidth"] = (videoSize?.get(0) ?: 0f).toDouble(); out["videoHeight"] = (videoSize?.get(1) ?: 0f).toDouble()
        if (errorCode != 0) out["error"] = errorCode.toDouble()
        out["currentSrc"] = source ?: ""
        return out
    }

    companion object {
        val main = Handler(Looper.getMainLooper())
        /** The events after which the active cues are worked out again (NNCaptions). */
        private val CUE_TIMES = setOf("timeUpdate", "seeked", "play", "pause", "ended")
        /** A boolean attribute of any element (a <track>'s `default`). */
        fun flagOf(el: NNElement, name: String): Boolean {
            for (key in listOf(name, name.lowercase())) when (val v = el.props[key]) {
                is NNValue.Bool -> return v.value
                is NNValue.Str -> return true
                is NNValue.Number -> return v.value != 0.0
                else -> {}
            }
            return false
        }
        /** The last user gesture JS saw (a click, pointerup or keydown dispatched to an island). */
        @Volatile @JvmStatic var activationTime = 0L
        val hasActivation get() = SystemClock.uptimeMillis() - activationTime < 5000
        /** The most MediaPlayers holding a decoder at once: on the Redmi 15C each
         *  playing one costs ~35 MB in mediaserver + the codec service (and a hardware decoder), ~1 MB in the app. */
        var cap = 3
        private val held = ArrayList<NNMedia>()
        /** Elements waiting for a player (loading at the cap), in order. */
        private val waiting = ArrayList<NNMedia>()

        /** The app went to the background (MainActivity.onStop): every element with a player pauses, box-less ones (an
         *  `<audio>` without controls, a `display: none` video) too: no view of theirs reports it. iOS: didEnterBackground. */
        fun background() { for (m in held.toList()) m.visibilityChanged(false) }

        /** The evictable one farthest from the viewport, then the least recently used, gives its player up. A load for
         *  `m` takes only a player at least as far from the viewport as `m` (a suspended one made again: farther): a
         *  feed's preloaded next clip is not taken for the one after it (reels-clone: LRU took it, the next clip started
         *  cold, 401 ms instead of 4 on the Redmi). Such a load runs past the cap instead (makePlayer), one at a time.
         *  iOS's twin: NNMedia.evictOne. */
        private fun evictOne(m: NNMedia): Boolean = evictOne(NNMediaCap.floor(m.screens, m.suspended))
        private fun evictOne(floor: Int): Boolean {
            val e = NNMediaCap.pick(held.filter { it.evictable }, floor, { it.screens }, { it.lastUse }) ?: return false
            e.suspend()
            return true
        }

        /** Videos within a screen of the viewport. */
        private val near: MutableSet<NNMedia> = java.util.Collections.newSetFromMap(java.util.WeakHashMap())

        /** After a distance change, and whenever the cap may take a player (rebalance): a suspended video the page
         *  preloads within a screen (NNMediaCap.regains: a feed's clip behind or ahead) gets
         *  a player again, nearest first, ready before it shows: only a free one or a farther one's, never past the cap
         *  (its still shows the frame meanwhile). iOS's twin: NNMedia.regain. */
        private fun regain() {
            for (m in near.filter { it.suspended && it.player == null && NNMediaCap.regains(it.screens, it.element.props["preload"]?.string?.lowercase()) }.sortedBy { it.screens })
                if (held.size < cap || evictOne(m)) m.makePlayer(force = true)
        }

        /** Back to the cap (after playback or a load past it made more), then players for the waiting ones. */
        private fun rebalance() {
            // the farthest paused one goes, once it can (a far load past the cap goes when it has its frame, not a
            // nearer player that has one now)
            while (held.size > cap && evictOne(NNMediaCap.trimFloor(held.filter { it.paused }.map { it.screens }))) {}
            // the nearest waiting one first (a far one cannot take a nearer one's player and must not block it); with
            // nothing far enough to take, one runs past the cap (makePlayer)
            while (true) {
                val w = waiting.minByOrNull { it.screens } ?: break
                if (held.size >= cap && !evictOne(w) && held.size > cap) break
                waiting.remove(w); w.makePlayer(force = true)
            }
            regain() // a player made since the last distance change may be taken now (it has its frame)
        }

        private val decoders: Set<String> by lazy {
            MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.filter { !it.isEncoder }.flatMap { it.supportedTypes.map(String::lowercase) }.toSet()
        }
        private val containers = mapOf("video/mp4" to "video/avc", "audio/mp4" to "audio/mp4a-latm", "video/webm" to "video/x-vnd.on2.vp8",
            "audio/webm" to "audio/opus", "video/3gpp" to "video/3gpp", "audio/mpeg" to "audio/mpeg", "audio/mp3" to "audio/mpeg",
            "audio/ogg" to "audio/vorbis", "audio/wav" to "audio/raw", "audio/x-wav" to "audio/raw", "audio/aac" to "audio/mp4a-latm",
            "audio/flac" to "audio/flac", "application/vnd.apple.mpegurl" to "video/avc", "application/x-mpegurl" to "video/avc")
        private fun codecType(c: String): String? = when {
            c.startsWith("avc1") || c.startsWith("avc3") -> "video/avc"
            c.startsWith("hvc1") || c.startsWith("hev1") -> "video/hevc"
            c.startsWith("vp09") || c == "vp9" || c.startsWith("vp9.") -> "video/x-vnd.on2.vp9"
            c == "vp8" || c.startsWith("vp8.") -> "video/x-vnd.on2.vp8"
            c.startsWith("av01") -> "video/av01"
            c.startsWith("mp4a") -> "audio/mp4a-latm"
            c == "opus" -> "audio/opus"
            c == "vorbis" -> "audio/vorbis"
            c == "flac" -> "audio/flac"
            else -> null
        }

        /** `canPlayType`: "probably" when the container and every codec has a decoder here, "maybe" without codecs. */
        fun canPlayType(type: String): String {
            val parts = type.split(';')
            val mime = parts[0].trim().lowercase()
            val base = containers[mime] ?: return ""
            val codecs = parts.drop(1).map { it.trim() }.firstOrNull { it.lowercase().startsWith("codecs=") }
                ?.substringAfter('=')?.trim('"', '\'', ' ')?.split(',')?.map { it.trim().lowercase() }?.filter { it.isNotEmpty() }
            if (codecs.isNullOrEmpty()) return if (base in decoders) "maybe" else ""
            return if (codecs.all { c -> codecType(c)?.let { it in decoders } == true }) "probably" else ""
        }
    }
}

/** Main: one MediaPlayer for an element (prepared asynchronously; its callbacks on main's looper, reported to nn-core). */
class NNMediaPlayer(private val media: NNMedia, private val url: String, private val muted: Boolean, private val volume: Float) {
    private var mp: MediaPlayer? = null
    private var prepared = false
    private var surface: Surface? = null
    var view: NNMediaView? = null
    private val ticker = object : Runnable {
        override fun run() {
            val p = mp ?: return
            if (!p.isPlaying) return
            val ms = p.currentPosition
            NNCore.post { media.positionReport(this@NNMediaPlayer, ms) }
            NNMedia.main.postDelayed(this, 250)
        }
    }

    /** A URL's source with the app's User-Agent, and on the app's server its headers and the pin (SPEC §15), as
     *  pictures' (NNImages.http); MediaPlayer's own requests send `stagefright/…` and nothing else. */
    private fun http(p: MediaPlayer, u: String) {
        val context = NNMediaPlayer.context ?: dev.nextnative.app.NNRuntime.app
        // http(s) and data: only: setDataSource(String) opens a path without a scheme (`data/data/<app>/files/…`, a
        // relative src as written) in this process, and hands `FILE:`, `content:` to the media server, past the file:
        // allowlist (antigravity-security M5)
        val scheme = dev.nextnative.model.NNOrigin.scheme(u)
        if (scheme != "http" && scheme != "https" && scheme != "data") throw java.io.FileNotFoundException(dev.nextnative.model.NNOrigin.redacted(u))
        if (context == null || scheme == "data") return p.setDataSource(u)
        val headers = linkedMapOf("User-Agent" to dev.nextnative.app.NNHttp.userAgent)
        NNImages.origin?.let { o -> if (u.startsWith("$o/")) headers.putAll(dev.nextnative.app.NNRuntime.serverHeaders) }
        p.setDataSource(context, android.net.Uri.parse(u), headers)
    }

    fun start() {
        val p = MediaPlayer()
        mp = p
        p.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(
            if (media.isVideo) AudioAttributes.CONTENT_TYPE_MOVIE else AudioAttributes.CONTENT_TYPE_MUSIC).build())
        try {
            val scheme = dev.nextnative.model.NNOrigin.scheme(url)
            if (scheme == "asset") {
                val path = url.substring(6)
                val fd = try { NNImages.assets?.openFd(path) } catch (e: java.io.IOException) { null }
                if (fd != null) fd.use { p.setDataSource(it.fileDescriptor, it.startOffset, it.length) }
                else http(p, (NNImages.origin ?: "") + path.substringAfter("/public", "")) // not bundled: the server's
            } else if (scheme == "blob") { // an object URL (`<audio src={URL.createObjectURL(clip)}>`): its file
                p.setDataSource(dev.nextnative.js.NNBlobURLs.file(url)?.path ?: throw java.io.FileNotFoundException(url))
            } else if (scheme == "file") {
                val allowed = NNImages.allowedFile(url) ?: throw java.io.FileNotFoundException(url)
                p.setDataSource(allowed.path)
            } else http(p, url)
        } catch (e: Exception) { NNCore.post { media.failed(this, false) }; return }
        p.setVolume(if (muted) 0f else volume, if (muted) 0f else volume)
        surface?.let { p.setSurface(it) }
        p.setOnPreparedListener {
            prepared = true
            val d = it.duration; val w = it.videoWidth; val h = it.videoHeight
            view?.videoSizeChanged(w, h)
            // MediaPlayer draws nothing before it plays or seeks: a seek shows the first frame (Chrome's, without events),
            // or the frame where a player the cap took was (its seek's events if one is pending)
            if (media.isVideo || startMs > 0) { pendingSeekEvents = startEvents; quietSeek = !startEvents; seekBusy = true; it.seekTo(startMs, MediaPlayer.SEEK_CLOSEST) }
            NNCore.post { media.prepared(this, d, w, h) }
        }
        p.setOnVideoSizeChangedListener { _, w, h -> view?.videoSizeChanged(w, h) }
        p.setOnCompletionListener { NNCore.post { media.completed(this) } }
        p.setOnErrorListener { _, _, extra -> // MEDIA_ERROR_IO / _TIMED_OUT come in `extra` (what: UNKNOWN or SERVER_DIED)
            val network = extra == MediaPlayer.MEDIA_ERROR_IO || extra == MediaPlayer.MEDIA_ERROR_TIMED_OUT
            NNCore.post { media.failed(this, network) }
            true
        }
        p.setOnInfoListener { _, what, _ ->
            if (what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) view?.firstFrame()
            false
        }
        p.setOnSeekCompleteListener {
            seekBusy = false
            if (quietSeek) { quietSeek = false; return@setOnSeekCompleteListener }
            val ms = it.currentPosition
            val events = pendingSeekEvents
            NNCore.post { media.seekDone(this, ms, events) }
        }
        p.prepareAsync()
    }

    private var pendingSeekEvents = true
    private var quietSeek = false
    private var seekBusy = false
    /** Where the first seek goes once prepared (a seek before it). */
    private var startMs = 0L
    private var startEvents = false

    /** A surface after the prepare's seek gets no frame: a quiet seek where it is draws one (paused). The player owns
     *  `s` (the view makes one per texture it is given): the one it replaces is released (a Surface holds its
     *  SurfaceTexture's buffer queue until released; StrictMode's CloseGuard reported every one at finalization). */
    fun setSurface(s: Surface?) {
        val old = surface
        surface = s
        val p = mp
        p?.setSurface(s)
        if (old !== s) old?.release()
        if (p == null) return
        if (s != null && prepared && media.isVideo && !p.isPlaying && !seekBusy) {
            pendingSeekEvents = false; quietSeek = true; seekBusy = true; p.seekTo(p.currentPosition.toLong(), MediaPlayer.SEEK_CLOSEST)
        }
    }

    fun play(rate: Float) {
        val p = mp ?: return
        if (!prepared) return
        if (rate == 0f) { // playbackRate 0: not paused, the time stands still (setSpeed(0) would pause, start() resume the old speed)
            if (p.isPlaying) p.pause()
            NNMedia.main.removeCallbacks(ticker)
            NNCore.post { media.startedPlaying(this) }
            return
        }
        try { p.playbackParams = p.playbackParams.setSpeed(rate) } catch (e: Exception) {} // starts it, at the rate
        if (!p.isPlaying) p.start()
        NNMedia.main.removeCallbacks(ticker)
        NNMedia.main.postDelayed(ticker, 250)
        NNCore.post { media.startedPlaying(this) }
    }

    fun pause() { mp?.takeIf { prepared && it.isPlaying }?.pause(); NNMedia.main.removeCallbacks(ticker) }

    fun seek(ms: Long, events: Boolean) {
        val p = mp
        if (p == null || !prepared) { startMs = ms; startEvents = events; return }
        pendingSeekEvents = events
        quietSeek = false
        seekBusy = true
        p.seekTo(ms, MediaPlayer.SEEK_CLOSEST)
    }

    fun volume(v: Float) { mp?.setVolume(v, v) }

    fun showFrames() { view?.update() }

    /** `keepFrame`: the cap took it, its last frame stays in the view. */
    fun release(keepFrame: Boolean = false) {
        NNMedia.main.removeCallbacks(ticker)
        val v = view
        v?.playerReleasing(this, keepFrame)
        mp?.release()
        mp = null
        surface?.release()
        surface = null
        v?.playerReleased()
    }

    val isPlaying get() = mp?.let { prepared && it.isPlaying } == true
    val positionMs get() = mp?.takeIf { prepared }?.currentPosition ?: 0
    val durationMs get() = mp?.takeIf { prepared }?.duration ?: 0

    companion object {
        private var request: AudioFocusRequest? = null
        var context: Context? = null
        fun focus(loud: Boolean) {
            val am = context?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (loud && request == null) {
                request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN).setAudioAttributes(
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()).build().also { am.requestAudioFocus(it) }
            } else if (!loud) request?.let { am.abandonAudioFocusRequest(it); request = null }
        }
    }
}

/** Main: the media element's frames (a TextureView scaled by object-fit) and MediaController, inside its box's view. */
class NNMediaView(context: Context, val media: NNMedia) : FrameLayout(context), TextureView.SurfaceTextureListener {
    private val texture: TextureView? = if (media.isVideo) TextureView(context) else null
    private var controller: MediaController? = null
    private var bound: NNMediaPlayer? = null
    private var videoW = 0
    private var videoH = 0
    private var rendered = false
    /** The cap took the player: its last frame (read back before the release) until the next player draws. */
    private var still: android.widget.ImageView? = null
    private var inViewport = false
    /** Within a screen of the viewport. A still is the box's size in device px (15 MB for a full-screen box): farther
     *  away it goes, and it is read from the source again when the box comes back within a screen (reels-clone: a feed
     *  of 20 clips kept every one; iOS's twin, DOM/NNMedia.swift nearCheck). */
    private var near = false
    private var stillDropped = false
    private val loc = IntArray(2)
    private var screens = 3
    private val viewportRect = android.graphics.Rect()
    private val scrolled = ViewTreeObserver.OnScrollChangedListener { checkViewport() }
    private val laidOut = ViewTreeObserver.OnGlobalLayoutListener { checkViewport() }
    private val density: Float get() = context.resources.displayMetrics.density // the display's now
    private val bar = Paint(Paint.ANTI_ALIAS_FLAG)

    init {
        NNMediaPlayer.context = context.applicationContext
        texture?.let { it.surfaceTextureListener = this; it.isOpaque = false; it.alpha = 0f } // added with a player (bind)
        setWillNotDraw(media.isVideo)
        media.view = this
        bind()
    }

    /** Attaches to the element's current player (a new source, the cap's release). */
    fun bind() {
        val p = media.player
        // none: a release is on its way (posted after nn-core let it go), which unbinds and keeps the cap's frame
        if (p === bound || p == null) return update()
        bound?.let { if (it.view === this) it.view = null }
        bound = p
        rendered = false
        p?.view = this
        texture?.let { // its surface comes with its first draw (onSurfaceTextureAvailable); placed here: no layout up the tree
            if (it.parent == null) { addViewInLayout(it, -1, generateDefaultLayoutParams(), true); it.layout(0, 0, width, height); fitFrames(); invalidate() }
        }
        texture?.surfaceTexture?.let { p?.setSurface(Surface(it)) }
        update()
    }

    /** Main, before the player goes: the cap keeps its frame (`keepFrame`). */
    fun playerReleasing(p: NNMediaPlayer, keepFrame: Boolean) {
        if (bound !== p) return
        val t = texture
        if (keepFrame && rendered && t != null && t.alpha > 0f) {
            if (!near) { dropStill(); stillDropped = true } // already far: read from the source when it comes back
            else readBack()?.let { showStill(it) }
        }
        else dropStill()
        bound = null
        rendered = false
        update()
    }
    private fun dropStill() { still?.let { it.setImageDrawable(null); it.visibility = View.GONE }; stillDropped = false }

    /** Main, after its player went (the frames hidden: the still or the poster shows): the TextureView leaves the view
     *  (bind adds it back for the next player), which releases its SurfaceTexture and its layer. A SurfaceTexture keeps
     *  every buffer its decoder queued until it is released (50-70 MB of 1080×1920 frames per video on the Redmi) and a
     *  TextureView keeps a layer of its size: a feed kept both for every clip scrolled past, +72 MB a clip, and the phone
     *  killed it after ~20 swipes (reels-clone; MAIN too). */
    fun playerReleased() {
        val t = texture ?: return
        if (bound == null && t.parent === this) removeView(t)
    }

    /** Far from the viewport the cap's still goes; back within a screen it is read from the source again. */
    private fun nearChanged() {
        if (!near && bound == null && still?.visibility == View.VISIBLE) { dropStill(); stillDropped = true; update() }
        else if (near && stillDropped && bound == null) { stillDropped = false; readStill() }
    }

    /** The frame at the cap's position from the source (a thread: MediaMetadataRetriever), stretched to the bounds as a
     *  read-back is (fitFrames' matrix places both). http(s) and file sources; others keep their still (never dropped). */
    private fun readStill() {
        val src = media.source ?: return
        val w = width; val h = height; val us = (media.stillPosition * 1_000_000).toLong()
        if (w <= 0 || h <= 0) return
        Thread {
            val frame = try {
                val r = android.media.MediaMetadataRetriever()
                try {
                    if (src.startsWith("http:") || src.startsWith("https:")) {
                        val headers = hashMapOf("User-Agent" to dev.nextnative.app.NNHttp.userAgent)
                        NNImages.origin?.let { o -> if (src.startsWith("$o/")) headers.putAll(dev.nextnative.app.NNRuntime.serverHeaders) }
                        r.setDataSource(src, headers)
                    } else r.setDataSource(NNImages.allowedFile(src)?.path ?: return@Thread)
                    r.getScaledFrameAtTime(us, android.media.MediaMetadataRetriever.OPTION_CLOSEST, w, h)
                        ?.let { android.graphics.Bitmap.createScaledBitmap(it, w, h, true) }
                } finally { r.release() }
            } catch (e: Exception) { null }
            post {
                if (frame == null || bound != null) return@post
                if (!near) { stillDropped = true; return@post } // far again: read when it comes back
                showStill(frame)
            }
        }.start()
    }

    private fun showStill(b: android.graphics.Bitmap) {
        val v = still ?: android.widget.ImageView(context).also { still = it; it.scaleType = android.widget.ImageView.ScaleType.MATRIX; addView(it, 0) }
        v.setImageBitmap(b)
        v.layout(0, 0, width, height)
        v.visibility = View.VISIBLE
        fitFrames()
        update()
    }
    /** Main: a new source while the cap held no player: the old frame goes (the poster, if any, shows). */
    fun sourceChanged() { dropStill(); update() }

    override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) { bound?.setSurface(Surface(st)); fitFrames() }
    override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) { fitFrames() }
    override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean { bound?.setSurface(null); return true }
    override fun onSurfaceTextureUpdated(st: SurfaceTexture) { if (!rendered) firstFrame() }

    fun videoSizeChanged(w: Int, h: Int) { videoW = w; videoH = h; fitFrames() }
    fun firstFrame() {
        rendered = true; update()
        bound?.let { confirmFrame(it, 0) }
    }

    /** Reported once the frame reads back from the texture (after a committed frame; at a cold start the first commits
     *  can precede the layer's content): the cap's release keeps that read-back, an empty one would leave a blank box. */
    private fun confirmFrame(p: NNMediaPlayer, tries: Int) {
        post {
            viewTreeObserver.registerFrameCommitCallback {
                if (bound !== p) return@registerFrameCommitCallback
                if (readBack() != null) NNCore.post { media.frameShown(p) } else if (tries < 60) confirmFrame(p, tries + 1)
            }
            invalidate()
        }
    }
    /** The texture's frame (the buffer stretched to the bounds), null while it has none (a video frame is opaque). */
    private fun readBack(): android.graphics.Bitmap? {
        val t = texture?.takeIf { it.isAvailable && it.width > 0 } ?: return null
        return t.bitmap?.takeIf { Color.alpha(it.getPixel(it.width / 2, it.height / 2)) != 0 }
    }

    /** The frames show unless the poster stands for the video (HTML's show-poster flag with a poster). */
    fun update() {
        val t = texture ?: return invalidate()
        t.alpha = if ((media.showsPoster && media.hasPoster) || !rendered || bound == null) 0f else 1f
        if (t.alpha > 0f) dropStill() // the next player's frame is up
        (parent as? NNBoxView)?.setPosterHidden(t.alpha > 0f || still?.visibility == View.VISIBLE)
        fitFrames()
    }

    /** object-fit as the TextureView's transform (it stretches its frames to its bounds by default). */
    private fun fitFrames() {
        val t = texture ?: return
        val w = t.width.toFloat(); val h = t.height.toFloat()
        if (w <= 0 || h <= 0 || videoW <= 0 || videoH <= 0) return
        // device px per video px (a video px is a CSS px: `none` and `scale-down` draw it at the density)
        val sx = w / videoW; val sy = h / videoH
        val m = Matrix()
        if (media.fit != "fill") {
            val s = when (media.fit) { "cover" -> max(sx, sy); "none" -> density; "scale-down" -> min(density, min(sx, sy)); else -> min(sx, sy) }
            val dw = videoW * s; val dh = videoH * s
            m.setScale(dw / w, dh / h)
            val p = media.objectPosition // object-position (x %, x CSS px, y %, y CSS px), centred without it
            m.postTranslate(if (p == null) (w - dw) / 2 else (w - dw) * p[0] / 100 + p[1] * density,
                if (p == null) (h - dh) / 2 else (h - dh) * p[2] / 100 + p[3] * density)
        }
        t.setTransform(m)
        still?.imageMatrix = m // the read-back frame is the buffer stretched to the bounds, as the texture before its transform
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        texture?.layout(0, 0, r - l, b - t)
        still?.layout(0, 0, r - l, b - t)
        captions?.layout(0, 0, r - l, b - t)
        layoutFullButton()
        fitFrames()
    }
    // top right; also when it is first shown: nn-core lays its views out itself, so this box's requestLayout() never
    // comes back as an onLayout and the button stayed 0 x 0 (no tap could reach it)
    private fun layoutFullButton() { fullButton?.let { val s = (32 * density).toInt(); val m = (8 * density).toInt(); it.layout(width - s - m, m, width - m, m + s) } }

    // captions (render/NNCaptions): over the frames, under the controls; in fullscreen over its frames too
    private var captions: NNCaptionsView? = null
    private var fullCaptions: NNCaptionsView? = null

    fun showCaptions(cues: List<Pair<NNVTTCue, Int>>, style: NNCaptionStyle) {
        if (cues.isEmpty() && captions == null) return
        val c = captions ?: NNCaptionsView(context).also { captions = it; addView(it); it.layout(0, 0, width, height) }
        c.show(cues, style)
        fullCaptions?.show(cues, style)
    }

    // fullscreen (Chrome for Android's): the video alone on black over the whole screen, the system bars hidden, landscape
    // while a wider video is in it (the activity's orientation is put back after); back, or exitFullscreen(), leaves
    private var full: android.app.Dialog? = null
    private var fullTexture: TextureView? = null
    private var fullController: MediaController? = null
    private var fullButton: View? = null

    private fun activity(): android.app.Activity? {
        var c: Context? = context
        while (c is android.content.ContextWrapper) { if (c is android.app.Activity) return c; c = c.baseContext }
        return null
    }

    fun enterFullscreen() {
        if (full != null || !media.isVideo) return
        val activity = activity() ?: return
        val d = android.app.Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        val root = FrameLayout(activity)
        root.setBackgroundColor(Color.BLACK)
        val tv = TextureView(activity)
        tv.isOpaque = false
        tv.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) { bound?.setSurface(Surface(st)); fitFull() }
            override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) { fitFull() }
            override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean { texture?.surfaceTexture?.let { bound?.setSurface(Surface(it)) }; return true }
            override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
        }
        root.addView(tv, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        val caps = NNCaptionsView(activity)
        root.addView(caps, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        captions?.let { caps.show(it.cues, it.style) }
        root.setOnClickListener { (fullController ?: controller(root).also { fullController = it }).show() }
        d.setContentView(root)
        d.setOnDismissListener { fullscreenLeft() }
        // back leaves it, before a MediaController shown in it (or still up inline) takes back to hide itself
        controller?.hide()
        if (android.os.Build.VERSION.SDK_INT >= 33) d.onBackInvokedDispatcher.registerOnBackInvokedCallback(
            android.window.OnBackInvokedDispatcher.PRIORITY_OVERLAY) { d.dismiss() }
        d.setOnKeyListener { _, code, ev ->
            if (code == android.view.KeyEvent.KEYCODE_BACK) { if (ev.action == android.view.KeyEvent.ACTION_UP) d.dismiss(); true } else false
        }
        d.window?.let { w ->
            w.setLayout(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
            w.attributes = w.attributes.also { it.layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        }
        if (videoW > videoH) dev.nextnative.app.NNOrientation.video = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        full = d; fullTexture = tv; fullCaptions = caps
        d.show()
        d.window?.let { NNSystemBars.hide(it) }
        NNCore.post { media.fullscreenChanged(true) }
    }

    fun exitFullscreen() { full?.dismiss() }

    private fun fullscreenLeft() {
        fullController?.hide()
        full = null; fullTexture = null; fullCaptions = null; fullController = null
        dev.nextnative.app.NNOrientation.video = null // the page's lock, or the app's default, again
        texture?.surfaceTexture?.let { bound?.setSurface(Surface(it)) } // the frames back inline
        NNCore.post { media.fullscreenChanged(false) }
    }

    /** The fullscreen frames: the whole video in the screen (contain). */
    private fun fitFull() {
        val t = fullTexture ?: return
        val w = t.width.toFloat(); val h = t.height.toFloat()
        if (w <= 0 || h <= 0 || videoW <= 0 || videoH <= 0) return
        val s = min(w / videoW, h / videoH); val dw = videoW * s; val dh = videoH * s
        t.setTransform(Matrix().apply { setScale(dw / w, dh / h); postTranslate((w - dw) / 2, (h - dh) / 2) })
        fullCaptions?.let { c -> // the captions over the video's rect, as inline (its content box)
            c.layout(((w - dw) / 2).toInt(), ((h - dh) / 2).toInt(), ((w + dw) / 2).toInt(), ((h + dh) / 2).toInt())
        }
    }

    /** The controls' fullscreen button (MediaController has none): shown with them, top right. */
    private fun showFullButton() {
        if (!media.isVideo) return
        val b = fullButton ?: object : View(context) {
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; strokeWidth = 2 * density; style = Paint.Style.STROKE }
            val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x66000000 }
            override fun onDraw(canvas: Canvas) {
                val w = width.toFloat(); val r = w / 2
                canvas.drawCircle(r, r, r, bg)
                val a = w * 0.3f; val e = w * 0.12f; val z = w - a
                for ((x, y, dx, dy) in listOf(floatArrayOf(a, a, 1f, 1f), floatArrayOf(z, a, -1f, 1f), floatArrayOf(a, z, 1f, -1f), floatArrayOf(z, z, -1f, -1f))) {
                    canvas.drawLine(x, y, x + e * dx, y, p); canvas.drawLine(x, y, x, y + e * dy, p)
                }
            }
        }.also { v ->
            fullButton = v
            v.contentDescription = "Enter fullscreen"
            v.setOnClickListener { NNMedia.activationTime = SystemClock.uptimeMillis(); enterFullscreen(); v.visibility = View.GONE }
            addView(v)
        }
        layoutFullButton()
        b.visibility = View.VISIBLE
        b.bringToFront()
        removeCallbacks(hideFullButton)
        postDelayed(hideFullButton, 3000)
    }
    private val hideFullButton = Runnable { fullButton?.visibility = View.GONE }

    private operator fun FloatArray.component4() = this[3]

    // the viewport (videos): any part of the box on screen, after clipping by the scroll views around it
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (media.isVideo) { viewTreeObserver.addOnScrollChangedListener(scrolled); viewTreeObserver.addOnGlobalLayoutListener(laidOut) }
    }
    override fun onDetachedFromWindow() {
        viewTreeObserver.removeOnScrollChangedListener(scrolled); viewTreeObserver.removeOnGlobalLayoutListener(laidOut)
        checkViewport(detached = true)
        super.onDetachedFromWindow()
    }
    private fun checkViewport(detached: Boolean = false) {
        val shown = !detached && media.isVideo && isAttachedToWindow && isShown && width > 0 && height > 0 && getGlobalVisibleRect(viewportRect)
        // screens from the viewport: 0 on it, n when within n screens around it (the window's size), 3 beyond / not shown
        val n = if (shown) 0 else if (detached || !media.isVideo || !isAttachedToWindow || !isShown || width <= 0 || height <= 0) 3 else {
            getLocationInWindow(loc) // the window's size is the viewport (a 100dvh feed item is exactly one)
            val sw = rootView.width.coerceAtLeast(1); val sh = rootView.height.coerceAtLeast(1)
            (1..2).firstOrNull { k -> loc[1] + height > -k * sh && loc[1] < (k + 1) * sh && loc[0] + width > -k * sw && loc[0] < (k + 1) * sw } ?: 3
        }
        if (n != screens) {
            screens = n
            NNCore.post { media.screensChanged(n) }
            if ((n <= 1) != near) { near = n <= 1; nearChanged() }
        }
        if (shown == inViewport) return
        inViewport = shown
        NNCore.post { media.viewportChanged(shown) }
    }

    override fun onTouchEvent(e: MotionEvent): Boolean {
        if (!media.controls) return false
        if (e.action == MotionEvent.ACTION_DOWN) return true
        if (e.action != MotionEvent.ACTION_UP) return false
        NNMedia.activationTime = SystemClock.uptimeMillis() // a tap on the controls is a gesture
        val c = controller ?: controller(this).also { controller = it }
        c.show(3000)
        showFullButton()
        return true
    }

    /** android.widget.MediaController over `anchor` (the box, or the fullscreen view) driving the element. */
    private fun controller(anchor: View): MediaController =
        MediaController(context.takeIf { anchor === this } ?: anchor.context, false).also { mc ->
            mc.setMediaPlayer(object : MediaController.MediaPlayerControl {
                override fun start() { NNCore.post { media.play(gesture = true) }; postDelayed({ invalidate() }, 100) }
                override fun pause() { NNCore.post { media.pause() }; postDelayed({ invalidate() }, 100) }
                override fun getDuration() = bound?.durationMs ?: 0
                override fun getCurrentPosition() = bound?.positionMs ?: 0
                override fun seekTo(pos: Int) { NNCore.post { media.seek(pos / 1000.0) } }
                override fun isPlaying() = bound?.isPlaying == true
                override fun getBufferPercentage() = 100
                override fun canPause() = true
                override fun canSeekBackward() = true
                override fun canSeekForward() = true
                override fun getAudioSessionId() = 0
            })
            mc.setAnchorView(anchor)
        }

    /** `<audio controls>`: Chrome's light bar with a play/pause glyph and the time (a tap opens MediaController). */
    override fun onDraw(canvas: Canvas) {
        if (media.isVideo) return
        val w = width.toFloat(); val h = height.toFloat()
        bar.color = Color.rgb(241, 243, 244)
        canvas.drawRoundRect(0f, 0f, w, h, h / 2, h / 2, bar)
        bar.color = Color.rgb(32, 33, 36)
        val cx = h / 2 + 4 * density; val cy = h / 2; val r = 7 * density
        if (bound?.isPlaying == true) {
            canvas.drawRect(cx - r * 0.7f, cy - r, cx - r * 0.2f, cy + r, bar); canvas.drawRect(cx + r * 0.2f, cy - r, cx + r * 0.7f, cy + r, bar)
        } else {
            val path = android.graphics.Path().apply { moveTo(cx - r * 0.6f, cy - r); lineTo(cx + r * 0.9f, cy); lineTo(cx - r * 0.6f, cy + r); close() }
            canvas.drawPath(path, bar)
        }
        bar.textSize = 13 * density
        val t = media.currentTime; val d = media.duration
        fun clock(s: Double) = "${(s / 60).toInt()}:" + "%02d".format((s % 60).toInt())
        canvas.drawText("${clock(t)} / ${clock(if (d.isFinite()) d else 0.0)}", cx + r * 2, cy + bar.textSize / 3, bar)
        if (bound?.isPlaying == true) postInvalidateDelayed(250)
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        NNCore.post { media.visibilityChanged(isVisible) }
        checkViewport()
    }
}

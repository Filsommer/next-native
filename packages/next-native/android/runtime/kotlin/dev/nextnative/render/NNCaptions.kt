// `<track>` captions of a `<video>` (HTML §4.8.11, WebVTT, as Chrome 157 draws them): the twin of
// ios/Runtime/DOM/NNCaptions.swift (lockstep: the same parser, track selection, active cues, events and cue layout).
// The element's `<track>` children are its text tracks; the first `default` subtitles or captions track shows, a `default`
// chapters/metadata track is hidden, the others are disabled until JS sets `mode`. A track that is not disabled loads its
// WebVTT file (`load` / `error` at the <track>); at each time change (timeupdate, seeks, a timer to the next cue boundary
// while playing) its active cues are worked out on nn-core: a change queues `cuechange` (forms.js's TextTrack) and the
// showing tracks' cues are posted to main's NNCaptionsView, drawn as Chrome's default caption style (white sans-serif at
// 5 % of the smaller side of the video's content box on rgba(0,0,0,.8) behind each line, centred, placed by the cue
// settings with WebVTT §7.2's snap-to-lines steps), restyled by author `::cue` rules (the `cue` atom).
// Not done: vertical cues, regions, `::cue(<selector>)`, ruby (rt text is dropped), VTTCue / addTextTrack() from JS.

package dev.nextnative.render

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.os.SystemClock
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.ForegroundColorSpan
import android.text.style.MetricAffectingSpan
import android.text.style.UnderlineSpan
import android.view.View
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.dom.NNElement
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/** nn-core: a media element's text tracks (owned by NNMedia). */
class NNTextTracks(private val media: NNMedia) {
    class Track {
        var element: NNElement? = null
        var kind = "subtitles"; var label = ""; var language = ""; var id = ""
        var mode = "disabled"
        /** NONE, LOADING, LOADED, ERROR (HTMLTrackElement.readyState). */
        var readyState = 0
        var src: String? = null
        var cues: List<NNVTTCue> = emptyList()
        var active: List<Int> = emptyList()
        fun json(): Map<String, Any?> = mapOf("kind" to kind, "label" to label, "language" to language, "id" to id, "mode" to mode,
            "readyState" to readyState.toDouble(), "cues" to cues.size.toDouble(), "active" to active.map { it.toDouble() },
            "element" to (element?.id ?: 0).toDouble())
    }

    var tracks: List<Track> = emptyList(); private set
    private var timer: Runnable? = null

    /** The `<track>` children (at each sync of the element): new ones become tracks, gone ones leave, attributes follow. */
    fun sync(video: NNElement, document: NNDocument) {
        val before = tracks
        tracks = video.children.filter { it.tag == "track" }.map { el ->
            val t = before.firstOrNull { it.element === el } ?: Track()
            t.element = el
            val kind = (el.props["kind"]?.string ?: "subtitles").lowercase()
            t.kind = if (kind in KINDS) kind else if (el.props["kind"] == null) "subtitles" else "metadata"
            t.label = el.props["label"]?.string ?: ""
            t.language = el.props["srcLang"]?.string ?: el.props["srclang"]?.string ?: ""
            t.id = el.props["id"]?.string ?: ""
            val src = el.props["src"]?.string?.takeIf { it.isNotEmpty() }?.let { document.resolveAsset(it) }
            if (src != t.src) { t.src = src; t.readyState = 0; t.cues = emptyList(); t.active = emptyList() }
            t
        }
        if (tracks.size == before.size && tracks.indices.all { tracks[it] === before[it] }) return loadAll()
        // HTML's automatic text track selection (no caption preferences): the first default subtitles / captions track
        // shows; default chapters and metadata tracks are hidden
        val fresh = tracks.filter { t -> before.none { it === t } }
        if (tracks.none { it.mode == "showing" && (it.kind == "subtitles" || it.kind == "captions") })
            fresh.firstOrNull { (it.kind == "subtitles" || it.kind == "captions") && NNMedia.flagOf(it.element!!, "default") }?.mode = "showing"
        for (t in fresh) if ((t.kind == "chapters" || t.kind == "metadata") && NNMedia.flagOf(t.element!!, "default") && t.mode == "disabled") t.mode = "hidden"
        loadAll()
        media.cuesChanged()
    }

    /** JS set `mode` (TextTrack.mode). */
    fun setMode(index: Int, mode: String) {
        val t = tracks.getOrNull(index) ?: return
        if (mode !in setOf("disabled", "hidden", "showing") || t.mode == mode) return
        t.mode = mode
        if (mode == "disabled") t.active = emptyList()
        loadAll()
        media.cuesChanged()
    }

    private fun loadAll() {
        for (t in tracks) {
            if (t.mode == "disabled" || t.readyState != 0) continue
            val url = t.src
            if (url == null) { t.readyState = 3; media.trackEvent("error", t); continue }
            t.readyState = 1
            NNHttpText.get(url) { text ->
                val cues = text?.let { NNWebVTT.parse(it) }
                NNCore.post {
                    if (t.src != url || t.readyState != 1) return@post
                    t.readyState = if (cues == null) 3 else 2
                    t.cues = cues ?: emptyList()
                    media.trackEvent(if (cues == null) "error" else "load", t)
                    media.cuesChanged()
                }
            }
        }
    }

    /** The active cues at `time` (HTML's "time marches on"): a track whose set changed gets `cuechange`; returns the
     *  showing tracks' cues to draw, each with its track's place among them (WebVTT's computed line of `auto`). */
    fun update(time: Double, playing: Boolean, rate: Double): List<Pair<NNVTTCue, Int>> {
        timer?.let { NNCore.removeCallbacks(it) }; timer = null
        val shown = ArrayList<Pair<NNVTTCue, Int>>()
        var showing = 0
        var next = Double.POSITIVE_INFINITY
        for (t in tracks) {
            if (t.mode == "disabled") continue
            val now = t.cues.indices.filter { t.cues[it].start <= time && time < t.cues[it].end }
            if (now != t.active) { t.active = now; media.trackEvent("nnCueChange", t) }
            for (c in t.cues) {
                if (c.start > time) next = min(next, c.start)
                if (c.end > time) next = min(next, c.end)
            }
            if (t.mode == "showing") { for (i in now) shown.add(t.cues[i] to showing); showing++ }
        }
        if (playing && next.isFinite() && rate > 0) { // the next boundary, not the next 250 ms timeupdate
            val r = Runnable { timer = null; media.cuesChanged() }
            timer = r
            NNCore.postDelayed(r, max(10L, ((next - time) / rate * 1000).toLong()))
        }
        return shown
    }

    fun index(el: NNElement): Int = tracks.indexOfFirst { it.element === el }

    companion object { val KINDS = setOf("subtitles", "captions", "descriptions", "chapters", "metadata") }
}

/** A text file by URL on the network pool (`asset:` from the APK, else the server's; http(s) as is); null on failure. */
object NNHttpText {
    fun get(url: String, done: (String?) -> Unit) {
        dev.nextnative.app.NNHttp.pool.execute {
            val text = try {
                when {
                    url.startsWith("asset:") -> {
                        val path = url.substring(6)
                        (try { NNImages.assets?.open(path) } catch (e: java.io.IOException) { null })?.use { String(it.readBytes()) }
                            ?: NNImages.origin?.let { o -> path.substringAfter("/public", "").takeIf { it.isNotEmpty() }?.let { fetch("$o$it") } }
                    }
                    url.startsWith("file:") -> NNImages.allowedFile(url)?.readText()
                    else -> fetch(url)
                }
            } catch (e: Exception) { null }
            done(text)
        }
    }

    private fun fetch(url: String): String? {
        val c = dev.nextnative.app.NNHttp.open(url)
        NNImages.origin?.let { o -> if (url.startsWith("$o/")) for ((k, v) in dev.nextnative.app.NNRuntime.serverHeaders) c.setRequestProperty(k, v) }
        return try {
            c.connectTimeout = 15_000; c.readTimeout = 30_000
            if (c.responseCode !in 200..299) null else c.inputStream.use { String(it.readBytes()) }
        } finally { c.disconnect() }
    }
}

/** nn-core's snapshot of the `::cue` style for main's drawing: colors, the faces, the size (null: Chrome's 5 %). */
class NNCaptionStyle(
    @JvmField val color: Int = 0xFFFFFFFF.toInt(),
    /** Behind each line of the cue (the inline cue box's background, sliced across lines with `radius`, device px). */
    @JvmField val background: Int = 0xCC000000.toInt(), @JvmField val radius: Float = 0f,
    @JvmField val faces: Array<Typeface?> = arrayOfNulls(4), @JvmField val sizePx: Float? = null, @JvmField val scale: Float = 1f,
    @JvmField val shadow: FloatArray? = null, @JvmField val shadowColor: Int = 0,
) {
    /** regular, bold, italic, bold italic */
    fun face(bold: Boolean, italic: Boolean): Typeface? = faces[(if (bold) 1 else 0) + (if (italic) 2 else 0)] ?: faces[0]
}

/** Main: the showing cues over the video (Chrome's default caption style, restyled by `::cue`). */
class NNCaptionsView(context: Context) : View(context) {
    @Volatile var cues: List<Pair<NNVTTCue, Int>> = emptyList()
    var style = NNCaptionStyle()
    private val fill = Paint()

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    fun show(cues: List<Pair<NNVTTCue, Int>>, style: NNCaptionStyle) { this.cues = cues; this.style = style; invalidate() }

    override fun onDraw(canvas: Canvas) {
        val list = cues
        val w = width.toFloat(); val h = height.toFloat()
        if (list.isEmpty() || w <= 0 || h <= 0) return
        val size = style.sizePx ?: (min(w, h) * 0.05f * style.scale)
        val placed = ArrayList<RectF>()
        canvas.save()
        canvas.clipRect(0f, 0f, w, h)
        for ((cue, track) in list) {
            val lines = NNCaptionsLayout.lines(cue, style, size, w)
            val box = NNCaptionsLayout.place(cue, track, lines, h, placed) ?: continue
            placed.add(box)
            fill.color = style.background
            fill.isAntiAlias = true
            val layout = lines.layout
            val n = layout.lineCount
            for (i in 0 until n) {
                val left = box.left + layout.getLineLeft(i); val top = box.top + layout.getLineTop(i)
                val r = RectF(left, top, left + layout.getLineMax(i), box.top + layout.getLineBottom(i))
                // one inline box over the lines (box-decoration-break: slice): its start corners on the first line, its
                // end corners on the last; radii scaled down to fit (CSS Backgrounds 3 §5.5)
                val rad = min(style.radius, min(r.height() / 2, r.width() / 2))
                val s0 = if (i == 0) rad else 0f; val e0 = if (i == n - 1) rad else 0f
                if (rad <= 0f) canvas.drawRect(r, fill)
                else canvas.drawPath(android.graphics.Path().apply { addRoundRect(r, floatArrayOf(s0, s0, e0, e0, e0, e0, s0, s0), android.graphics.Path.Direction.CW) }, fill)
            }
            canvas.save()
            canvas.translate(box.left, box.top)
            layout.draw(canvas)
            canvas.restore()
        }
        canvas.restore()
    }
}

/** WebVTT's cue box layout (§7.2 "apply WebVTT cue settings"): the twin of NNCaptionsLayout.swift. */
object NNCaptionsLayout {
    class Lines(val layout: StaticLayout, val boxX: Float, val boxWidth: Float, val step: Float, val height: Float)

    private class FaceSpan(val face: Typeface) : MetricAffectingSpan() {
        override fun updateDrawState(p: TextPaint) { p.typeface = face }
        override fun updateMeasureState(p: TextPaint) { p.typeface = face }
    }

    /** The cue's box across (position, size, alignment) and its lines (wrapped in the box, aligned, each `step` high). */
    fun lines(cue: NNVTTCue, style: NNCaptionStyle, size: Float, w: Float): Lines {
        val align = cue.align
        val pos = cue.position ?: when (align) { "left", "start" -> 0.0; "right", "end" -> 100.0; else -> 50.0 }
        val pa = if (cue.positionAlign != "auto") cue.positionAlign else when (align) { "left", "start" -> "line-left"; "right", "end" -> "line-right"; else -> "center" }
        val maximum = when (pa) { "line-left" -> 100 - pos; "line-right" -> pos; else -> 2 * min(pos, 100 - pos) }
        val sz = min(cue.size, maximum)
        val boxX = (w * (pos - when (pa) { "line-left" -> 0.0; "line-right" -> sz; else -> sz / 2 }) / 100).toFloat()
        val boxW = (w * sz / 100).toFloat()
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
        paint.textSize = size
        paint.color = style.color
        style.face(false, false)?.let { paint.typeface = it }
        style.shadow?.let { paint.setShadowLayer(it[2], it[0], it[1], style.shadowColor) }
        val text = SpannableStringBuilder()
        for (r in cue.runs) {
            val at = text.length
            text.append(r.text)
            if (r.bold || r.italic) style.face(r.bold, r.italic)?.let { text.setSpan(FaceSpan(it), at, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
            if (r.underline) text.setSpan(UnderlineSpan(), at, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            text.setSpan(ForegroundColorSpan(style.color), at, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val alignment = when (align) { "left", "start" -> Layout.Alignment.ALIGN_NORMAL; "right", "end" -> Layout.Alignment.ALIGN_OPPOSITE; else -> Layout.Alignment.ALIGN_CENTER }
        val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, max(1, ceil(boxW).toInt()))
            .setAlignment(alignment).setIncludePad(false).setLineSpacing(0f, 1f).build()
        val step = if (layout.lineCount > 0) (layout.getLineBottom(0) - layout.getLineTop(0)).toFloat() else 0f
        return Lines(layout, boxX, boxW, step, layout.height.toFloat())
    }

    /** The box's place down the video, as NNCaptionsLayout.place (Swift). */
    fun place(cue: NNVTTCue, track: Int, lines: Lines, h: Float, placed: List<RectF>): RectF? {
        if (lines.layout.lineCount == 0) return null
        fun frame(top: Float) = RectF(lines.boxX, top, lines.boxX + lines.boxWidth, top + lines.height)
        val pct = cue.line
        if (!cue.snapToLines && pct != null) {
            var top = (h * pct / 100).toFloat()
            if (cue.lineAlign == "center") top -= lines.height / 2 else if (cue.lineAlign == "end") top -= lines.height
            return frame(min(max(0f, top), max(0f, h - lines.height)))
        }
        val line = cue.line ?: -(track + 1).toDouble()
        var step = lines.step
        var top = (line * step).toFloat()
        if (line < 0) { top += h; step = -step }
        val specified = top
        var switched = false
        for (n in 0 until 1000) {
            val r = frame(top)
            if (r.top >= 0 && r.bottom <= h && placed.none { RectF.intersects(it, r) }) break
            if ((step < 0 && r.top < 0) || (step > 0 && r.bottom > h)) {
                if (switched) break
                switched = true; top = specified; step = -step
            }
            top += step
        }
        return frame(top)
    }
}

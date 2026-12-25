// Images off the main thread (io pool): the natural size from a file's header and SVG
// files for layout (back to nn-core), and raster decoding at the pixel size the box shows them (ImageDecoder with a
// target size, as next/image serves the web a srcset size; the twin of iOS's ImageIO thumbnails): a 600×600 JPEG in a
// 96 dp box at 3× decodes to 288×288 instead of 600×600. Sources are `asset:<path in the APK's assets>` (the bundle's
// public/ files) or http(s) URLs (the server; `asset:` falls back to it when the file is not bundled).

package dev.nextnative.render

import android.content.res.AssetManager
import dev.nextnative.model.waitLikeChrome
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ThreadFactory
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

object NNImages {
    @Volatile var assets: AssetManager? = null
    /** App cache directory for enforcing `NNOrigin.cacheFile` allowlist on `file://` URLs across DOM/media loaders. */
    @Volatile var cacheDir: java.io.File? = null
    /** The server for root-relative sources missing from the bundle (manifest serverUrl), e.g. `https://app.example`. */
    @Volatile var origin: String? = null

    /** Resolves a `file://` URL only when it lies inside the JS-facing cache folders (`nn-files`, `nn-rec`, `nn-camera`). */
    fun allowedFile(url: String): java.io.File? = dev.nextnative.model.NNOrigin.cacheFile(url, cacheDir)
    /** Software bitmaps (debug page dumps draw the views into a software canvas, which rejects hardware bitmaps). */
    @Volatile var softwareBitmaps = false

    val io: ExecutorService = pool("nn-io", 2)
    /** Remote pictures' reads run on threads of their own, as a browser fetches in parallel: a bundled or local picture
     *  never waits behind them (portfolio's avatar, a bundled public/ file, waited 20-40 s behind its page's external
     *  pictures on the emulator; iOS reads each picture on its own: NNImageView.read). Six threads per host (Chrome's
     *  connections per host): a picture has no timeout (as Chrome's), so a server that never answers holds its own
     *  host's threads only (one shared pool of 4 drew no remote picture at all behind two stalled ones, each holding its
     *  size probe's and its decode's thread: tpcr-android-fetch-http-skeptic). */
    private val hosts = java.util.concurrent.ConcurrentHashMap<String, ExecutorService>()
    private fun factory(name: String) = object : ThreadFactory {
        private var n = 0
        override fun newThread(r: Runnable): Thread = Thread(r, "$name-${n++}").apply { isDaemon = true; priority = Thread.NORM_PRIORITY - 1 }
    }
    private fun pool(name: String, threads: Int): ExecutorService = Executors.newFixedThreadPool(threads, factory(name))
    private fun executor(source: String): ExecutorService {
        if (!source.startsWith("http://") && !source.startsWith("https://")) return io
        return hosts.computeIfAbsent(source.substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#')) { h ->
            java.util.concurrent.ThreadPoolExecutor(6, 6, 30, java.util.concurrent.TimeUnit.SECONDS, java.util.concurrent.LinkedBlockingQueue(), factory("nn-net-$h"))
                .apply { allowCoreThreadTimeOut(true) }
        }
    }
    /** Runs `task` (a read of `source`) on its pool. An `asset:` source the APK lacks downloads from the app's server
     *  (`open`): the io thread hands the task to that host's pool, so a server whose pictures stall holds its own
     *  threads, never the bundled pictures' (two paused route-handler pictures held a bundled one 75 s:
     *  android-nav-leftovers-skeptic). */
    private fun dispatch(source: String, task: () -> Unit) {
        val e = executor(source)
        if (e !== io || !source.startsWith("asset:")) return e.execute(task)
        io.execute {
            val path = source.substring(6).substringBefore('#')
            val bundled = try { assets?.open(path)?.close(); true } catch (x: java.io.IOException) { false }
            val public = path.substringAfter("/public", "")
            val o = origin
            if (bundled || o == null || public.isEmpty()) task() else executor("$o$public").execute(task)
        }
    }
    private val main by lazy { Handler(Looper.getMainLooper()) }
    /** Rasters' pixel sizes learned while decoding (`decode`, packed w << 32 | h): an `<img>` sized by its width/height
     *  attributes takes the file's ratio once known (NNBoxView.onNatural, dom/NNDocument.imageNatural). */
    private val naturals = java.util.concurrent.ConcurrentHashMap<String, Long>()
    fun naturalOf(source: String): Long? = naturals[source] // (lazy: dataUri is used where there is no main looper, the SVG harness)

    /** Natural size in CSS px of a raster (pixels / density, as Chrome shows a 1x image) or an SVG file's size and
     *  elements (dom/NNSVG: styled and drawn on nn-core). `done` runs on the io thread. */
    fun header(source: String, density: Float, done: (Float, Float, dev.nextnative.dom.NNElement?) -> Unit) {
        dispatch(source) {
            try {
                if (isSvg(source)) {
                    val text = bytes(source)?.toString(Charsets.UTF_8)
                    val svg = text?.let { dev.nextnative.dom.NNSVGXML.parse(it) }
                    val size = svg?.let { dev.nextnative.dom.NNSVG.intrinsicSize(it, Float.POSITIVE_INFINITY) }
                    done(size?.get(0) ?: 0f, size?.get(1) ?: 0f, svg)
                } else {
                    val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    // turned by its EXIF orientation as the decoded picture is (ImageDecoder; CSS image-orientation:
                    // from-image): a portrait camera JPEG stored landscape lays out portrait at once (iOS: pixelSize)
                    val turned = open(source)?.use {
                        // a JPEG's EXIF segment read first (headers only), then the bounds from the same bytes
                        val b = java.io.BufferedInputStream(it, 1 shl 16).apply { mark(1 shl 20) }
                        val jpeg = b.read() == 0xFF && b.read() == 0xD8
                        b.reset()
                        val t = jpeg && try {
                            android.media.ExifInterface(b).getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1) >= 5
                        } catch (e: Exception) { false }
                        if (try { b.reset(); true } catch (e: java.io.IOException) { false }) BitmapFactory.decodeStream(b, null, o)
                        else open(source)?.use { s -> BitmapFactory.decodeStream(s, null, o) } // (headers past 1 MB)
                        t
                    } == true
                    // not a picture: an XML document of another root (`<use href="x.xml#id">`'s resource)
                    val xml = if (o.outWidth > 0) null else bytes(source)?.toString(Charsets.UTF_8)?.let { dev.nextnative.dom.NNSVGXML.parse(it, anyRoot = true) }
                    // CSS px = image pixels (an <img> without a srcset shows one image pixel per CSS px)
                    if (turned) done(o.outHeight.toFloat(), o.outWidth.toFloat(), xml) else done(o.outWidth.toFloat(), o.outHeight.toFloat(), xml)
                }
            } catch (e: Throwable) {
                Log.w("next-native", dev.nextnative.model.NNOrigin.redacted("image $source: ${e.message}"))
                done(0f, 0f, null) // unreadable: nothing to wait for
            }
        }
    }

    /** A raster decoded into a software bitmap of at most 2048 px a side (feImage: the filter engine reads its pixels);
     *  `done` runs on the io thread, null when it cannot be read. */
    fun software(source: String, done: (Bitmap?) -> Unit) {
        dispatch(source) {
            val b = try {
                bytes(source)?.let { data ->
                    raster(source, data) { d, info ->
                        d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                        val m = max(info.size.width, info.size.height)
                        if (m > 2048) d.setTargetSize(max(1, info.size.width * 2048 / m), max(1, info.size.height * 2048 / m))
                    }
                }
            } catch (e: Throwable) { Log.w("next-native", dev.nextnative.model.NNOrigin.redacted("image $source: ${e.message}")); null }
            done(b)
        }
    }

    /** `data` decoded (ImageDecoder, `configure`d). An AVIF body the platform cannot decode (Android 37's decoder fails on
     *  large ones, "getPixels failed with error invalid input": pexels' 7113×4852 photos, juno-android-gaps) is asked for
     *  again without `image/avif` in `Accept`: a CDN that negotiates answers WebP or JPEG, as for a browser without AVIF. */
    private fun raster(source: String, data: ByteArray, configure: (ImageDecoder, ImageDecoder.ImageInfo) -> Unit): Bitmap {
        val decode = { b: ByteArray -> ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(b))) { d, info, _ -> configure(d, info) } }
        return try { decode(data) } catch (e: java.io.IOException) {
            val avif = data.size > 12 && String(data, 4, 8, Charsets.ISO_8859_1).let { it == "ftypavif" || it == "ftypavis" }
            val other = (if (avif) remote(source) else null)?.let { http(it, avif = false)?.use { s -> s.readBytes() } }
            if (other == null || other.contentEquals(data)) throw e
            decode(other)
        }
    }

    /** The URL `source` is downloaded from (`open`): itself over http(s), a public file the bundle does not carry its
     *  origin's; null for bytes at hand (the APK's assets, a file, data:, blob:). */
    private fun remote(source: String): String? {
        val s = source.substringBefore('#')
        if (s.startsWith("http://") || s.startsWith("https://")) return s
        if (!s.startsWith("asset:")) return null
        val path = s.substring(6)
        if (try { assets?.open(path)?.close(); true } catch (e: java.io.IOException) { false }) return null
        val public = path.substringAfter("/public", "")
        return origin?.takeIf { public.isNotEmpty() }?.let { "$it$public" }
    }

    /** An SVG file or `data:image/svg+xml` URI. */
    fun isSvg(source: String): Boolean =
        source.startsWith("data:image/svg", ignoreCase = true) || (!source.startsWith("data:") && source.substringBefore('#').substringBefore('?').endsWith(".svg", ignoreCase = true))

    /** The bytes of a `data:[<type>][;base64],<data>` URI (percent-decoded, then base64-decoded for `;base64`). */
    fun dataUri(s: String): ByteArray? {
        val comma = s.indexOf(',')
        if (comma < 0) return null
        val head = s.substring(5, comma)
        val body = percentDecoded(s.substring(comma + 1))
        if (head.endsWith(";base64")) return try { android.util.Base64.decode(body, android.util.Base64.DEFAULT) } catch (e: IllegalArgumentException) { null }
        return body
    }

    /** WHATWG URL's percent-decode: `%` and two hex digits is a byte, any other `%` stays (a browser draws
     *  `data:image/svg+xml,…width='100%'…`; URLDecoder threw on the whole string and the picture was lost). */
    fun percentDecoded(s: String): ByteArray {
        val b = s.toByteArray(Charsets.UTF_8)
        val out = java.io.ByteArrayOutputStream(b.size)
        fun hex(c: Byte): Int = when (c.toInt()) { in 48..57 -> c - 48; in 65..70 -> c - 55; in 97..102 -> c - 87; else -> -1 }
        var i = 0
        while (i < b.size) {
            val h = if (b[i].toInt() == 37 && i + 2 < b.size) hex(b[i + 1]) else -1
            val l = if (h >= 0) hex(b[i + 2]) else -1
            if (l >= 0) { out.write(h shl 4 or l); i += 3 } else { out.write(b[i].toInt()); i += 1 }
        }
        return out.toByteArray()
    }

    /** Decoded pictures by source and box size, bounded by bytes (the views on screen hold their own; this keeps recent
     *  ones for a screen shown again, a list row scrolled back, the same picture in two lists). Main only. */
    private val cache = object : android.util.LruCache<String, Bitmap>(CACHE_BYTES) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
    }
    /** Decodes running, with the callbacks waiting for them (one decode per picture and size). Main only. */
    private val inFlight = HashMap<String, ArrayList<(Bitmap) -> Unit>>()
    /** Who hears that a decode in flight failed (an `<img>`'s view: NNBoxView.requestDecode). Main thread. */
    private val failing = HashMap<String, ArrayList<() -> Unit>>()
    /** Bytes of decoded pictures the cache keeps at most (iOS keeps 64 MB; phones like the Redmi have 3.5 GB). */
    const val CACHE_BYTES = 24 shl 20

    private fun key(source: String, boxW: Int, boxH: Int) = "$boxW|$boxH|$source"

    /** A decoded picture for this source and box size, if the cache has it (main). */
    fun cached(source: String, boxW: Int, boxH: Int): Bitmap? = cache.get(key(source, boxW, boxH))

    /** Main: the decoded pictures go (a switch to another deployment, SPEC §15: a public file can change under its URL). */
    fun purge() = cache.evictAll()

    /** Decodes a raster for a box of `boxW`×`boxH` px (the larger axis scale: what object-fit: cover needs, never above
     *  the image's own size; 0 × 0: the whole picture, for image-rendering: pixelated); `done` runs on main (main calls this). */
    fun decode(source: String, boxW: Int, boxH: Int, failed: (() -> Unit)? = null, done: (Bitmap) -> Unit) {
        val k = key(source, boxW, boxH)
        if (failed != null) failing.getOrPut(k) { ArrayList() }.add(failed)
        inFlight[k]?.let { it.add(done); return }
        inFlight[k] = arrayListOf(done)
        dispatch(source) {
            var bitmap: Bitmap? = null
            try {
                val data = bytes(source)
                if (data != null) {
                    bitmap = raster(source, data) { d, info ->
                        if (softwareBitmaps) d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                        val w = info.size.width
                        val h = info.size.height
                        if (w > 0 && h > 0) naturals[source] = (w.toLong() shl 32) or h.toLong()
                        if (w > 0 && h > 0 && boxW > 0 && boxH > 0) {
                            val fit = min(1f, max(boxW.toFloat() / w, boxH.toFloat() / h))
                            if (fit < 1f) d.setTargetSize(max(1, ceil(w * fit).toInt()), max(1, ceil(h * fit).toInt()))
                        }
                    }
                }
            } catch (e: Throwable) {
                Log.w("next-native", dev.nextnative.model.NNOrigin.redacted("image $source: ${e.message}"))
            }
            main.post {
                val waiting = inFlight.remove(k) ?: return@post
                val fails = failing.remove(k)
                val b = bitmap ?: run { fails?.forEach { it() }; return@post } // no response, data that is no picture
                cache.put(k, b)
                for (w in waiting) w(b)
            }
        }
    }

    /** Main: the box views under `root` let their pictures go (a screen covered or popped). */
    fun release(root: android.view.View) = walk(root) { it.setImagesActive(false) }

    /** Main: they show them again (from the cache, else decoded again). */
    fun restore(root: android.view.View) = walk(root) { it.setImagesActive(true) }

    private fun walk(v: android.view.View, f: (NNBoxView) -> Unit) {
        if (v is NNBoxView) f(v)
        if (v is android.view.ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i), f)
    }

    private fun open(url: String): InputStream? {
        // a fragment names a part of the resource (`stack.svg#icon`: its :target), not another file
        val source = if (url.startsWith("data:")) url else url.substringBefore('#')
        if (source.startsWith("asset:")) {
            val path = source.substring(6)
            try { return assets?.open(path) } catch (e: java.io.IOException) {}
            val o = origin ?: return null
            val public = path.substringAfter("/public", "")
            return if (public.isEmpty()) null else download("$o$public")
        }
        if (source.startsWith("http://") || source.startsWith("https://")) return download(source)
        if (source.startsWith("file://")) return allowedFile(source)?.inputStream()
        if (source.startsWith("data:")) return dataUri(source)?.let { java.io.ByteArrayInputStream(it) }
        if (source.startsWith("blob:")) return dev.nextnative.js.NNBlobURLs.file(source)?.inputStream() // URL.createObjectURL
        return null
    }

    /** A remote picture's bytes, one request per URL at a time: the size probe and the decode ask together, and they
     *  share the download (two requests per picture before; two writers of one HTTP cache entry lost it). */
    private val downloads = java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.CompletableFuture<ByteArray?>>()

    private fun download(url: String): InputStream? {
        val mine = java.util.concurrent.CompletableFuture<ByteArray?>()
        val running = downloads.putIfAbsent(url, mine)
        val bytes = running?.get() ?: try {
            http(url)?.use { it.readBytes() }.also { mine.complete(it) }
        } catch (e: Exception) { mine.complete(null); throw e } finally { downloads.remove(url, mine) }
        return bytes?.let { java.io.ByteArrayInputStream(it) }
    }

    private fun http(url0: String, avif: Boolean = true): InputStream? {
        // the HTTP cache (Cache-Control, ETag), as Chrome's: a relaunch revalidates or reuses pictures, not downloads them
        // (installed before the connection opens: a connection takes the process's ResponseCache when it is created)
        dev.nextnative.app.NNHttp.httpCache
        var url = url0
        repeat(21) {
            val c = dev.nextnative.app.NNHttp.open(url)
            c.setRequestProperty("Accept", if (avif) dev.nextnative.app.NNHttp.imageAccept else dev.nextnative.app.NNHttp.imageAccept.removePrefix("image/avif,"))
            if (!avif) c.useCaches = false // (the cache's entry is the AVIF answer)
            c.waitLikeChrome() // an <img> has no timeout in Chrome: its bytes may pause (model/NNIdleTimeout.kt)
            // the app's server: the runtime header and the pin to the deployment the app runs (SPEC §15)
            origin?.let { o -> if (url.startsWith("$o/")) for ((k, v) in dev.nextnative.app.NNRuntime.serverHeaders) c.setRequestProperty(k, v) }
            val code = c.responseCode
            // the platform follows a redirect within one scheme only; Chrome also follows http <-> https (a route
            // handler sending the picture to an https CDN while the app's server is http, in dev)
            val location = if (code in REDIRECTS) c.getHeaderField("Location") else null
            // any status: a picture body is drawn (Chrome draws a 404's image; a body that does not decode is broken)
            if (location == null) return if (code >= 400) c.errorStream else c.inputStream
            c.disconnect()
            url = URL(URL(url), location).toString()
        }
        return null // 20 redirects: a network error, as Fetch's
    }
    private val REDIRECTS = setOf(301, 302, 303, 307, 308)

    private fun bytes(source: String): ByteArray? = open(source)?.use { it.readBytes() }

    /** The bytes of `source` (an <img>'s resolved src) as a picture's read takes them, on its pool (BarcodeDetector:
     *  js/NNBarcode.kt); null when they cannot be read. */
    fun read(source: String, done: (ByteArray?) -> Unit) = dispatch(source) { done(try { bytes(source) } catch (e: Exception) { null }) }
}

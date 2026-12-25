// Display-list and queue regressions under app_process (views.sh). No APK or surface.
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Build
import android.os.Looper
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNCore
import dev.nextnative.dom.NNDocument
import dev.nextnative.js.NNFetch
import dev.nextnative.js.NNIslands
import dev.nextnative.js.NNWebBridge
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.model.NNValue
import dev.nextnative.render.NNBackdrop
import dev.nextnative.render.NNBoxView
import dev.nextnative.render.NNGroup
import dev.nextnative.render.NNMountOp
import dev.nextnative.render.NNPaint
import dev.nextnative.render.NNVectorRaster
import dev.nextnative.style.NNColor
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import dev.nextnative.text.NNFonts
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

private val styles = """{"v":1,"rem":16,"tags":{"html":[[0,"",{"display":"block"}]],
    "svg":[[0,"",{"display":"block","overflowX":"hidden","overflowY":"hidden"}]]}}"""

private fun drawings() {
    NNYogaNative.load(2f)
    val d = NNDocument(NNStyleTable(styles.toByteArray()), NNFonts(emptyMap(), null, "", 2f),
        NNStyleEnv(dark = false, width = 360.0, height = 800.0))
    d.schedule = {}
    val html = d.createElement("html")
    val svg = d.createElement("svg", mapOf("width" to NNValue.Number(80.0), "height" to NNValue.Number(24.0)))
    fun path(y: Int) = mapOf("d" to NNValue.Str("M-5 $y H85"), "stroke" to NNValue.Str("red"), "fill" to NNValue.Str("none"))
    val line = d.createElement("path", path(5))
    d.append(line, svg)
    d.append(svg, html)
    var last: NNMountOp? = null
    d.onTransaction = { t -> t.ops.find { it.box.owner === svg && it.content }?.let { last = it } }
    d.setRoot(html)
    d.flush()
    val icon = checkNotNull(last?.vectorBitmap)
    val pixels = Bitmap.createBitmap(180, 48, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(pixels).apply { scale(2f, 2f) }
    val visits = d.styleVisits
    for (y in 6..20) {
        d.setProps(line, mapOf("d" to path(y)["d"]))
        d.flush()
        val op = checkNotNull(last)
        val drawing = checkNotNull(op.vector)
        check(op.vectorBitmap == null && NNVectorRaster.cached(drawing.key!!, 160, 48) == null)
        pixels.eraseColor(0)
        drawing.draw(canvas, 0f, 0f, 80f, 24f)
        check(pixels.getPixel(20, y * 2) != 0 && pixels.getPixel(161, y * 2) == 0)
    }
    check(d.styleVisits == visits)
    // Recurring drawings are worth caching, even on a changing box.
    d.setProps(line, path(6))
    d.flush()
    val loop = checkNotNull(last?.vectorBitmap)
    d.setProps(line, path(5))
    d.flush()
    check(last?.vectorBitmap === icon)
    d.setProps(line, path(6))
    d.flush()
    check(last?.vectorBitmap === loop)
}

private fun layers(context: Context) {
    val root = NNGroup(context)
    val row = NNBoxView(context, false, 2f)
    val header = NNBoxView(context, false, 2f)
    root.addView(row)
    root.addView(header)
    attachTestRoot(context, root)
    root.layout(0, 0, 720, 800)
    header.layout(0, 0, 720, 100)
    row.layout(0, 300, 720, 400)
    row.stickyLift = true
    check(root.childOrder().contentEquals(intArrayOf(1, 0)))
    row.stickyLift = false
    check(root.childOrder().contentEquals(intArrayOf(0, 1)))
    row.applyPaint(NNPaint.from(NNComputedStyle.initial.apply {
        // A resolved 'none' side has zero width. The raw initial value is medium.
        this[NNProp.borderTopWidth] = NNStyleValue.Num(0.0)
        this[NNProp.borderLeftWidth] = NNStyleValue.Num(0.0)
        this[NNProp.borderRightWidth] = NNStyleValue.Num(0.0)
        this[NNProp.borderBottomWidth] = NNStyleValue.Num(1.0)
        this[NNProp.borderBottomStyle] = NNStyleValue.Keyword("solid")
        this[NNProp.borderBottomColor] = NNStyleValue.Color(NNColor(1.0, 0.0, 0.0))
    }))
    val pixels = Bitmap.createBitmap(720, 100, Bitmap.Config.ARGB_8888)
    row.draw(Canvas(pixels))
    check(pixels.getPixel(0, 98) == android.graphics.Color.RED && pixels.getPixel(719, 97) == 0)
    if (Build.VERSION.SDK_INT < 31) return
    val backdrop = NNBackdrop(header)
    val dirty = NNBackdrop::class.java.getDeclaredField("dirty").apply { isAccessible = true }
    backdrop.attach()
    fun invalidates(target: android.view.View): Boolean {
        backdrop.onPreDraw()
        check(!dirty.getBoolean(backdrop))
        NNBackdrop.invalidated(target)
        return dirty.getBoolean(backdrop)
    }
    check(!invalidates(row))
    row.translationY = -250f
    check(invalidates(row)) // entering the recording even after a disjoint invalidation
    check(!invalidates(header))
    row.translationY = 0f
    check(!invalidates(row))
    backdrop.detach()
}

// Queue the same sources as fetch, picker/route completion, edits and a core flush.
// Hold the consumer until all messages are queued, so a backdated message can overtake.
private fun causalOrder() {
    val order = mutableListOf<String>()
    val queued = CountDownLatch(1)
    val resume = CountDownLatch(1)
    val done = CountDownLatch(1)
    val worker = Thread {
        check(queued.await(5, TimeUnit.SECONDS))
        for (name in listOf("focus", "picker", "route")) NNCore.post { order.add(name) }
    }
    worker.start()
    NNCore.post {
        android.os.SystemClock.sleep(20) // let any preference on the setup post expire
        NNCore.post { order.add("flush") }
        queued.countDown()
        check(resume.await(5, TimeUnit.SECONDS))
    }
    worker.join()
    NNCore.postStream { check(NNCore.inStream); order.add("first"); NNCore.postInput { order.add("interrupt") } }
    NNCore.postInput { order.add("tap") }
    NNCore.post { order.add("edit") }
    Thread { NNCore.postStream { order.add("delta") } }.apply { start(); join() }
    NNCore.postNetwork { check(!NNCore.inStream); order.add("fetch reply"); done.countDown() }
    resume.countDown()
    check(done.await(5, TimeUnit.SECONDS))
    println("nn-core order: $order")
    check(order == listOf("flush", "focus", "picker", "route", "first", "tap", "edit", "interrupt", "delta", "fetch reply")) { order }
}

// A due timer has already had its Handler turn when the next input runs.
// Use the bench drain to detect a timer still parked on the stream queue.
private fun timerOrder() {
    val done = CountDownLatch(1)
    var pending = -1
    val order = mutableListOf<String>()
    NNCore.post {
        NNCore.postStream { order.add("idle stream") }
        NNIslands.setTimer(10, 0.0)
        NNIslands.setTimer(11, 0.0)
        NNIslands.clearTimer(11)
        NNCore.postInput {
            order.add("submit")
            pending = NNIslands.runDueTimers()
            done.countDown()
        }
    }
    check(done.await(5, TimeUnit.SECONDS))
    check(pending == 0 && order.first() == "idle stream") { "$pending due timers overtaken by input, order $order" }
}

// The setImmediate used by a concurrent stream render runs outside the
// delivery. Ordinary and delayed timers must keep directional prefetch.
private fun timerFrames() {
    val done = CountDownLatch(1)
    NNCore.post {
        val table = NNStyleTable("""
          {"v":1,"rem":16,"inherited":[],"local":[],
           "tags":{"div":[[1,"",{"display":"block"}]]},
           "classes":{"port":[[10,"",{"overflowY":"scroll","height":200}]],
                      "row":[[10,"",{"display":"flex","height":50}]]}}
        """.toByteArray())
        val d = NNDocument(table, NNFonts(emptyMap(), null, "", 2f), NNStyleEnv(false, 360.0, 800.0))
        val queue = ArrayDeque<Runnable>()
        d.schedule = { queue.add(it) }
        fun drain() { while (queue.isNotEmpty()) queue.removeFirst().run() }
        fun node(cls: String) = d.createElement("div", mapOf("className" to NNValue.Str(cls)))
        val root = node("")
        val port = node("port")
        d.append(port, root)
        repeat(76) { d.append(node("row"), port) }
        d.setRoot(root)
        d.flush()
        drain()
        val list = checkNotNull(port.virtual)
        // Let the stationary prefetch grace period expire.
        android.os.Handler(Looper.myLooper()!!).postDelayed({
            fun commit(id: Int, live: Boolean) {
                check(!NNCore.inStream)
                d.finishFrame(live)
                drain()
                if (id == 3) {
                    check(list.builtCount == 6) { "stream prefetched ${list.builtCount} rows" }
                    done.countDown()
                } else {
                    check(list.builtCount > 6) { "timer $id compacted the list" }
                    if (id == 2) NNCore.postStream { NNIslands.scheduleTimer(3, 0.0, ::commit) }
                }
            }
            NNIslands.scheduleTimer(1, 0.0, ::commit)
            NNCore.postStream { NNIslands.scheduleTimer(2, 1.0, ::commit) }
        }, 300)
    }
    check(done.await(5, TimeUnit.SECONDS))
}

private fun frames(context: Context) {
    val dir = File("/data/local/tmp/live-drawing-" + android.os.Process.myPid())
    check(dir.mkdir())
    try {
        File(dir, "styles.json").writeText(styles)
        val bundle = NNBundle(context.assets, 1f, dir = dir, manifest = emptyMap())
        val done = CountDownLatch(1)
        val order = ArrayList<String>()
        val delivered = CountDownLatch(1)
        NNCore.post {
            val bridge = NNWebBridge(null, bundle) { name, args ->
                check(NNCore.isCurrent && name == "__nnWebFrame" && args[0] is Double)
                check(NNIslands.runDueTimers() == 0) { "frame overtook a due timer" }
                order.add("frame")
                done.countDown()
            }
            NNCore.postInput { order.add("down") }
            NNCore.postInput { order.add("up") }
            NNCore.postStream { order.add("head") }
            NNCore.postStream { order.add("end"); delivered.countDown() }
            NNIslands.setTimer(12, 0.0)
            repeat(2) { bridge.call("requestFrame", emptyArray()) }
        }
        check(done.await(3, TimeUnit.SECONDS)) // main never pumped its queue
        check(delivered.await(3, TimeUnit.SECONDS))
        // The second network task yields to the Looper. A frame may be
        // ready between the two deliveries.
        check(order.filter { it != "frame" } == listOf("down", "up", "head", "end")) { order }
        check(order.count { it == "frame" } == 1)
    } finally { dir.deleteRecursively() }
}

// Make the server wait for a read before sending the rest. A reader buffering to
// EOF would deadlock. Split UTF-8 bytes and event IDs across the remaining writes.
private fun stream() {
    val data = (1..4096).joinToString("") { "id: $it\ndata: €$it\n\n" }.toByteArray()
    val first = CountDownLatch(1)
    val done = CountDownLatch(1)
    val received = ByteArrayOutputStream()
    ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
        server.soTimeout = 5000
        NNCore.post {
            lateinit var fetch: NNFetch
            var head = false
            fetch = NNFetch({ name, args ->
                when (name) {
                    "__nnWebFetchHeadJSON" -> {
                        check(!head)
                        head = true
                        fetch.read(1, false)
                    }
                    "__nnWebFetchData" -> {
                        check(head && args[3] == null)
                        (args[1] as? ByteArray)?.let { received.write(it); first.countDown() }
                        if (args[2] == true) done.countDown() else fetch.read(1, false)
                    }
                    else -> error(name)
                }
            }, { null })
            fetch.start(1, "GET", "http://127.0.0.1:${server.localPort}/", "[]", null, "{}")
        }
        server.accept().use { socket ->
            socket.soTimeout = 5000
            val reader = socket.getInputStream().bufferedReader()
            while (!reader.readLine().isNullOrEmpty()) {}
            val out = socket.getOutputStream()
            out.write(("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\n" +
                "Content-Length: ${data.size}\r\nConnection: close\r\n\r\n").toByteArray())
            for (i in data.indices step 509) {
                out.write(data, i, minOf(509, data.size - i))
                if (i == 0) check(first.await(5, TimeUnit.SECONDS))
            }
        }
    }
    check(done.await(5, TimeUnit.SECONDS) && received.toByteArray().contentEquals(data))
}

fun main() {
    Looper.prepareMainLooper()
    val at = Class.forName("android.app.ActivityThread")
    val context = at.getMethod("getSystemContext").invoke(at.getMethod("systemMain").invoke(null)) as Context
    drawings()
    layers(context)
    timerOrder()
    timerFrames()
    causalOrder()
    frames(context)
    stream()
    println("LiveDrawing: SVG revisions, clipping, icon reuse, divider, stacking, backdrop, core frame and SSE passed")
    exitProcess(0)
}

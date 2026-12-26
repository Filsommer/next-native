// Dev waits with a real route table, dev button, menu and loopback HTTP redirect. No app or dev server.
import android.app.Activity
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewParent
import android.widget.FrameLayout
import android.window.OnBackInvokedDispatcher
import dev.nextnative.app.*
import dev.nextnative.dev.*
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.nav.NNRouteStream
import java.io.File
import java.lang.reflect.Proxy
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    Thread.setDefaultUncaughtExceptionHandler { _, error -> error.printStackTrace(System.out); exitProcess(1) }
    val context = testControlContext()
    NNYogaNative.load(1f)
    val main = Handler(Looper.getMainLooper())
    main.postDelayed({ error("Dev navigation timed out") }, 15_000)
    // app_process has no app preferences, back dispatcher or window.
    fun <T> stub(type: Class<T>): T = type.cast(Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, _ ->
        if (method.returnType == Boolean::class.javaPrimitiveType) false else null
    })!!
    val activity = object : Activity() {
        init { attachBaseContext(context) }
        override fun getOnBackInvokedDispatcher() = stub(OnBackInvokedDispatcher::class.java)
        override fun getSharedPreferences(name: String, mode: Int) = stub(SharedPreferences::class.java)
    }
    val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
    val config = NNDevConfig("http://127.0.0.1:${server.localPort}", null, null)
    // Skip start() so there is no HMR socket or bundle download.
    val type = NNDevClient::class.java
    val client = type.getDeclaredConstructor(NNDevConfig::class.java, Activity::class.java)
        .apply { isAccessible = true }.newInstance(config, activity)
    val overlay = client.overlay
    val root = FrameLayout(context)
    root.addView(overlay.stage)
    // Let View.isShown walk up to a non-View parent, as it would in a window.
    View::class.java.getDeclaredField("mParent").apply { isAccessible = true }.set(root, stub(ViewParent::class.java))
    overlay.stage.addView(overlay.button)
    NNDevOverlay::class.java.getDeclaredField("menu").apply { isAccessible = true }.set(overlay, NNDevMenu(overlay))
    overlay.button.content.addView(overlay.panel)
    check(overlay.buttonVisible)
    val wait = type.getDeclaredMethod("wait", String::class.java, Boolean::class.javaPrimitiveType).apply { isAccessible = true }
    NNRouteStream.devWait = { route, waiting -> main.post { wait.invoke(client, route, waiting) } }
    val hmr = type.getDeclaredMethod("hmrMessage", Map::class.java).apply { isAccessible = true }
    val view = NNScreenView(context)
    val dir = File(System.getenv("CLASSPATH")!!.substringBefore(':')).parentFile!!
    val styles = File.createTempFile("dev-wait", ".json", dir)
    styles.writeText("""{"v":1,"rem":16,"tags":{}}""")
    val routing = mapOf("pages" to listOf(mapOf("page" to "/items/[id]")))
    val failures = mutableListOf<String>()
    fun expect(ok: Boolean, label: String) {
        println("$label: ${if (ok) "PASS" else "FAIL"}")
        if (!ok) failures.add(label)
    }
    NNCore.post {
        val bundle = NNBundle(context.assets, 1f, dir = dir, manifest = mapOf("styles" to styles.name, "routing" to routing))
        val screen = NNScreen(bundle, "/items/first")
        main.post {
            NNNavigator.start(activity, FrameLayout(context), screen, view)
            fun observe(data: Map<String, Boolean>, then: () -> Unit) {
                hmr.invoke(client, mapOf("type" to "isrManifest", "data" to data))
                main.post(then)
            }
            fun repeatVisit(route: String, then: () -> Unit) {
                view.visibility = View.INVISIBLE
                screen.route = route
                wait.invoke(client, route, true)
                wait.invoke(client, route, false) // headers have arrived but there are no rows
                main.postDelayed(then, 230)
            }
            fun redirect() {
                overlay.setOpen(false)
                NNCore.post { client.refresh() }
                kotlin.concurrent.thread {
                    server.accept().use { socket ->
                        val reader = socket.getInputStream().bufferedReader()
                        while (!reader.readLine().isNullOrEmpty()) {}
                        val ready = CountDownLatch(1)
                        main.postDelayed({
                            check(overlay.loading) { "no ring before the redirect" }
                            ready.countDown()
                        }, 230)
                        ready.await()
                        socket.getOutputStream().write(("HTTP/1.1 307 Temporary Redirect\r\n" +
                            "Location: https://outside.invalid/\r\nContent-Length: 0\r\n\r\n").toByteArray())
                    }
                    server.close()
                    main.postDelayed({
                        check(overlay.entries.any { it.kind == NNDevOverlay.Kind.FETCH && it.title.contains("redirects") })
                        overlay.setOpen(false)
                        main.postDelayed({
                            println("After redirect: loading=${overlay.loading}, source=${client.source}")
                            expect(!overlay.loading && client.source == "error", "redirect ends wait before Back")
                            check(failures.isEmpty()) { failures.joinToString() }
                            exitProcess(0)
                        }, 150)
                    }, 500)
                }
            }
            fun tools() {
                repeatVisit("/items/a?tab=x") {
                    check(overlay.loading)
                    overlay.show(NNDevOverlay.Kind.NOTICE, "Issue", "Details")
                    expect(!overlay.loading && !overlay.buttonVisible, "menu clears ring and allows spinner")
                    overlay.setOpen(false)
                    repeatVisit("/items/a") {
                        check(overlay.loading)
                        var picking = true
                        overlay.inspecting = { picking }
                        overlay.changed()
                        expect(!overlay.loading && !overlay.buttonVisible, "Inspect clears ring and allows spinner")
                        picking = false
                        overlay.changed()
                        redirect()
                    }
                }
            }
            wait.invoke(client, screen.route, true)
            wait.invoke(client, screen.route, false)
            observe(mapOf(screen.route to true)) {
                repeatVisit("/items/a") {
                    expect(overlay.loading, "new ID after a static sibling shows the ring")
                    observe(mapOf("/items/a" to true, "/items/b" to false)) {
                        repeatVisit("/items/b?tab=2") {
                            expect(!overlay.loading && !overlay.isPill && overlay.buttonVisible, "non-top per-request ID allows spinner")
                            repeatVisit("/items/c") {
                                expect(!overlay.loading, "mixed siblings rule out ring for new ID")
                                repeatVisit("/items/a") {
                                    expect(overlay.loading, "per-request sibling does not erase ring")
                                    tools()
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Looper.loop()
}

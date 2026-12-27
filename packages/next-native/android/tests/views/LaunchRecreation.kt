// The first activity missed the preload. Its queued bind runs after Android recreated it and the
// replacement synchronously attached the same launch screen. Only the replacement may receive mounts.
import android.os.Handler
import android.os.Looper
import dev.nextnative.app.NNBundle
import dev.nextnative.app.NNCore
import dev.nextnative.app.NNLaunch
import dev.nextnative.app.NNScreen
import dev.nextnative.app.NNScreenView
import dev.nextnative.layout.NNYogaNative
import dev.nextnative.runtime.MainActivity
import java.io.File
import kotlin.system.exitProcess

fun main() {
    Looper.prepareMainLooper()
    Thread.setDefaultUncaughtExceptionHandler { _, error -> error.printStackTrace(System.out); exitProcess(1) }
    val context = testControlContext()
    NNYogaNative.load(1f)
    val main = Handler(Looper.getMainLooper())
    main.postDelayed({ error("Launch recreation timed out") }, 15_000)
    val old = object : MainActivity() {
        override fun isDestroyed() = true
        override fun getApplicationContext() = context
    }
    val type = MainActivity::class.java
    type.getDeclaredField("host").apply { isAccessible = true }.set(old, NNScreenView(context))
    val bind = type.getDeclaredMethod("bind", NNScreen::class.java).apply { isAccessible = true }
    val visible = NNScreenView(context)
    val dir = File(System.getenv("CLASSPATH")!!.substringBefore(':')).parentFile!!
    val styles = File.createTempFile("launch", ".json", dir)
    styles.writeText("""{"v":1,"rem":16,"tags":{}}""")
    NNCore.post {
        val screen = NNScreen(NNBundle(context.assets, 1f, dir = dir, manifest = mapOf("styles" to styles.name)), "/")
        main.post {
            screen.attach(visible)
            bind.invoke(old, screen)
            check(screen.hostView === visible) { "Destroyed activity took the replacement's screen" }

            // A mounted activity is recreated twice while nn-core is busy. The first replacement
            // queued a new document, but NNLaunch still points to the one the original detached.
            NNLaunch::class.java.getDeclaredField("screen").apply { isAccessible = true }.set(null, screen)
            check(NNLaunch.awaitScreen(0) === screen)
            screen.detach()
            check(NNLaunch.awaitScreen(0) == null) { "Second replacement would bind a detached document" }
            println("Launch recreation passed")
            exitProcess(0)
        }
    }
    Looper.loop()
}

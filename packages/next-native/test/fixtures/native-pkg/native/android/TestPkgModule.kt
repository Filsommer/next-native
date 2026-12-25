// The test package's module (Kotlin twin of native/ios/TestPkgModule.swift): the same JS calls and results, the app
// hooks recorded and sent to the page as DOM events.
package nn.testpkg

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import dev.nextnative.modules.NNAppHooks
import dev.nextnative.modules.NNAppLinks
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNModuleError
import dev.nextnative.modules.NNModuleEvents
import dev.nextnative.modules.NNPromise

class TestPkgModule(private val context: NNModuleContext) : NNModule {
    companion object : NNAppHooks {
        const val moduleName = "TestPkg"
        /** what the hooks saw, in order (main thread) */
        private val log = ArrayList<String>()

        override fun onLaunch(activity: Activity, intent: Intent?) {
            log.add("launch")
            // as a notification's tap would (FCM: the launcher intent with the message's data as extras): the first screen
            intent?.getStringExtra("nn.testpkg.open")?.let { log.add("open $it ${NNAppLinks.open(it)}") }
        }
        override fun onForeground(activity: Activity) = record("foreground")
        override fun onBackground(activity: Activity) = record("background")
        override fun onNewIntent(activity: Activity, intent: Intent): Boolean {
            intent.getStringExtra("nn.testpkg.open")?.let { record("open $it ${NNAppLinks.open(it)}"); return true } // the same tap, app running
            val uri = intent.data ?: return false
            if (uri.host != "nn-test-pkg") return false
            record("url ${uri.path}")
            return true
        }

        private fun record(event: String) {
            log.add(event)
            NNModuleEvents.emit("nn-test-pkg:lifecycle", mapOf("event" to event, "count" to log.size))
        }
    }

    private fun greeting(): String? {
        val c = context.context
        val meta = c.packageManager.getApplicationInfo(c.packageName, PackageManager.GET_META_DATA).metaData ?: return null
        val id = meta.getInt("nn.testpkg.greeting")
        return if (id != 0) c.getString(id) else null
    }

    override fun callSync(method: String, args: List<Any?>): Any? = when (method) {
        "greeting" -> greeting()
        else -> throw NNModuleError("E_NO_SYNC", "TestPkg.$method has no synchronous variant")
    }

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        when (method) {
            // the same on both platforms
            "info" -> promise.resolve(mapOf("greeting" to greeting(), "sum" to args.sumOf { (it as? Number)?.toDouble() ?: 0.0 }, "echo" to args))
            "hooks" -> promise.resolve(mapOf("log" to log.toList()))
            "ping" -> { NNModuleEvents.emit("nn-test-pkg:ping", args.firstOrNull()); promise.resolve(true) }
            "log" -> { android.util.Log.i("nph", "nph ${args.firstOrNull()}"); promise.resolve(true) } // a page row for scripts (release: no console in logcat)
            "open" -> android.os.Handler(android.os.Looper.getMainLooper()).post { promise.resolve(NNAppLinks.open(args.firstOrNull() as? String ?: "")) } // NNAppLinks.open while running
            "permission" -> context.requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS")) { r ->
                promise.resolve(mapOf("granted" to (r["android.permission.POST_NOTIFICATIONS"] == true)))
            }
            "openSelf" -> { // a URL of the app's own scheme: through MainActivity.onNewIntent to onNewIntent
                val c = context.context
                val uri = android.net.Uri.parse("nn-${c.packageName}://nn-test-pkg${args.firstOrNull() as? String ?: "/"}")
                c.startActivity(Intent(Intent.ACTION_VIEW, uri).setPackage(c.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                promise.resolve(true)
            }
            // per platform: what proves each part of the field reached the app
            "parts" -> {
                val c = context.context
                val meta = c.packageManager.getApplicationInfo(c.packageName, PackageManager.GET_META_DATA).metaData
                val provider = javax.inject.Provider { "javax.inject.Provider" } // the pinned Maven artifact
                val reflected = try { // kept by rules.pro only (a release build's R8 drops it otherwise)
                    val cls = Class.forName(listOf("nn", "testpkg", "Reflected").joinToString("."))
                    cls.getMethod("hello").invoke(cls.getDeclaredConstructor().newInstance()) as String
                } catch (e: Throwable) { "missing (${e.javaClass.simpleName})" }
                promise.resolve(mapOf("platform" to "android", "manifest" to (meta?.getString("nn.testpkg.app") ?: "missing"), "resource" to (greeting() ?: "missing"),
                    "artifact" to provider.get(), "r8" to reflected))
            }
            else -> promise.reject("E_NO_METHOD", "TestPkg.$method does not exist")
        }
    }
}

class Reflected {
    fun hello() = "kept"
}

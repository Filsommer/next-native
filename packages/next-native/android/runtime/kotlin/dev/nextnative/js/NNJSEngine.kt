// One JavaScript engine (libnnjs.so: runtime/js/nn_js_host.c on Hermes; NN_JS_ENGINE=none ships none), the twin of ios/Runtime/JS/NNJSEngine.swift. The natives of the islands bundle (`__nnHost`, `__nn`,
// `__nnWeb`) are installed by the C host; what needs the platform comes up to an [NNJSHost]. nn-core only: the engine
// is created, called and destroyed on that thread, and every upcall arrives on it.

package dev.nextnative.js

import android.content.res.AssetManager
import android.util.Log

/** A JavaScript error thrown into Kotlin (evaluation, a call): "Name: message" and the stack. */
class NNJSException(message: String) : RuntimeException(message)

/** Thrown by a native function to fail in JS with `error.code` (module calls, web APIs). */
class NNJSError(@JvmField val code: String?, message: String) : RuntimeException(message)

/** What JS reaches on the platform side (nn-core). */
interface NNJSHost {
    fun setTimer(id: Int, ms: Double)
    fun clearTimer(id: Int)
    /** 0 log, 1 info, 2 warn, 3 error, 4 debug. */
    fun log(level: Int, message: String)
    /** One React commit: the op stream as JSON (UTF-8), for the screen `root`. */
    fun commit(ops: ByteArray, root: Int)
    /** `__nn.navigate/openURL/back/refresh/forward/reset/prefetch/webReply/islandHeld`. */
    fun nn(name: String, args: Array<Any?>): Any?
    /** `__nnWeb.<name>` other than the encoding and random natives the C host answers itself. */
    fun web(name: String, args: Array<Any?>): Any?
    /** `__nnHost.callModule(module, method, argsJSON, callbackId)`. */
    fun callModule(args: Array<Any?>)
    /** `__nnHost.callModuleSync(module, method, argsJSON)`: the result JSON; throw [NNJSError] to fail in JS. */
    fun callModuleSync(args: Array<Any?>): Any?
    fun unhandledRejection(error: String)
}

class NNJSEngine private constructor(private val host: NNJSHost) {
    @Volatile private var handle = 0L
    /** The debugger's socket thread sends commands while nn-core may destroy the engine (NNIslands.restart). */
    private val inspectorLock = Any()

    companion object {
        private const val TAG = "next-native-js"
        @Volatile private var available: Boolean? = null

        /** Loads libnnjs.so (and, for Hermes, the libraries it needs); false when the shell has no engine. */
        @Synchronized
        fun load(): Boolean {
            available?.let { return it }
            val ok = try {
                initNativeLoader()
                System.loadLibrary("nnjs")
                true
            } catch (e: UnsatisfiedLinkError) {
                Log.i(TAG, "no JavaScript engine in this shell (${e.message})")
                false
            }
            available = ok
            return ok
        }

        /** Hermes builds: fbjni (behind Hermes's Intl) loads libfbjni through SoLoader's NativeLoader, which must be
         *  initialized; a plain System.loadLibrary delegate is what React Native's SoLoader amounts to here. By
         *  reflection, so engines without it need no such class. */
        private fun initNativeLoader() {
            try {
                val nl = Class.forName("com.facebook.soloader.nativeloader.NativeLoader")
                if (nl.getMethod("isInitialized").invoke(null) == true) return
                val delegate = Class.forName("com.facebook.soloader.nativeloader.SystemDelegate").getConstructor().newInstance()
                nl.getMethod("init", Class.forName("com.facebook.soloader.nativeloader.NativeLoaderDelegate")).invoke(null, delegate)
            } catch (e: ClassNotFoundException) {
            } catch (e: Exception) {
                Log.w(TAG, "NativeLoader: $e")
            }
        }

        /** "hermes 260318099.0.4"; null without an engine. */
        val engineName: String? get() = if (load()) nativeEngineName() else null

        /** A new engine whose `loadScript` reads `assets/<prefix>/…`; null without an engine or if it failed to start.
         *  `intl`: Hermes's own Intl (without it the runtime installs its bridge, NNIntl). */
        fun create(assets: AssetManager, prefix: String, host: NNJSHost, intl: Boolean = true, jit: Boolean = false): NNJSEngine? {
            if (!load()) return null
            val e = NNJSEngine(host)
            e.handle = e.nativeCreate(assets, prefix, intl, jit)
            return if (e.handle != 0L) e else null
        }

        @JvmStatic external fun nativeEngineName(): String
    }

    val isAlive: Boolean get() = handle != 0L

    /** Shell bytecode, or the same source when NN_JS_BYTECODE=0. */
    fun boot(intl: Boolean): String {
        NNThreads.expectCore("boot")
        return nativeBoot(handle, intl) ?: (call("eval", if (intl) NNIntl.BOOT else NNPolyfills.BOOT) as? String ?: "?")
    }

    /** Evaluates `assets/<prefix>/<path>` (its bytecode when the build compiled it). Throws [NNJSException]. */
    fun evalAsset(path: String) { NNThreads.expectCore("evalAsset"); nativeEvalAsset(handle, path) }

    /** Evaluates source (dev: Fast Refresh patches, the Intl facade). Throws [NNJSException]. */
    fun evalSource(source: String, url: String) { NNThreads.expectCore("evalSource"); nativeEvalSource(handle, source, url) }

    /** Evaluates a file's source (a deployment's verified blob, SPEC §15). Throws [NNJSException]. */
    fun evalFile(path: String, url: String) { NNThreads.expectCore("evalFile"); nativeEvalFile(handle, path, url) }

    /** Where `__nnHost.loadScript(path)` finds a chunk (a deployment adopted over the air, SPEC §15): `asset:<path>` (the
     *  APK's copy, its bytecode when the build compiled it) or `file:<path>` (a verified blob); null: none. Unset, chunks
     *  are the APK's assets under the engine's prefix. */
    var resolver: ((String) -> String?)? = null
        set(value) { field = value; if (handle != 0L) nativeSetResolver(handle, value != null) }

    /** `globalThis[fn](...args)`: Double/Int/Long/Boolean/String/ByteArray/null in, Double/Boolean/String/null out.
     *  Throws [NNJSException]; null when `fn` is not a function. */
    fun call(fn: String, vararg args: Any?): Any? {
        NNThreads.expectCore("a call into JS ($fn)")
        return nativeCall(handle, fn, arrayOf(*args))
    }

    /** `__nnFireTimer(id)`; errors are logged. */
    fun fireTimer(id: Int) { NNThreads.expectCore("a timer"); if (handle != 0L) nativeFireTimer(handle, id) }

    fun gc() { NNThreads.expectCore("gc"); nativeGc(handle) }

    /** Engine heap + host counters as JSON (`heapBytes`, `upcallMs`, `commits`…). */
    fun stats(): String { NNThreads.expectCore("stats"); return nativeStats(handle) }

    /** Nanoseconds spent in Kotlin upcalls so far (the bench subtracts them from a call's time). */
    val upcallNanos: Long get() = nativeUpcallNanos(handle)

    fun destroy() {
        NNThreads.expectCore("destroy")
        if (handle == 0L) return
        synchronized(inspectorLock) {
            nativeDestroy(handle)
            handle = 0L
        }
    }

    // ---- debugger (Hermes built with its debugger; NNInspector is the transport) ----

    /** Outbound CDP messages (any thread). */
    @Volatile var inspectorListener: ((String) -> Unit)? = null

    /** Starts the engine's Chrome DevTools Protocol agent; false when the engine has none (release Hermes). */
    fun inspectorStart(): Boolean = handle != 0L && nativeInspectorStart(handle)

    /** One inbound CDP message (any thread). */
    fun inspectorCommand(json: String) { synchronized(inspectorLock) { if (handle != 0L) nativeInspectorCommand(handle, json) } }

    fun onInspectorMessage(json: String) { inspectorListener?.invoke(json) }
    fun onInspectorWake() { dev.nextnative.app.NNCore.post { if (handle != 0L) nativeInspectorRun(handle) } }

    // ---- upcalls from nn_js_host.c (names and signatures are looked up in its JNI_OnLoad) ----

    fun onSetTimer(id: Int, ms: Double) = host.setTimer(id, ms)
    fun onClearTimer(id: Int) = host.clearTimer(id)
    fun onLog(level: Int, message: String) = host.log(level, message)
    fun onCommit(ops: ByteArray, root: Int) = host.commit(ops, root)
    fun onNN(name: String, args: Array<Any?>): Any? = host.nn(name, args)
    fun onWeb(name: String, args: Array<Any?>): Any? = host.web(name, args)
    fun onCallModule(args: Array<Any?>) = host.callModule(args)
    fun onCallModuleSync(args: Array<Any?>): Any? = host.callModuleSync(args)
    fun onUnhandledRejection(error: String) = host.unhandledRejection(error)
    fun onResolveScript(path: String): String? = resolver?.invoke(path)

    private external fun nativeCreate(assets: AssetManager, prefix: String, intl: Boolean, jit: Boolean): Long
    private external fun nativeDestroy(handle: Long)
    private external fun nativeBoot(handle: Long, intl: Boolean): String?
    private external fun nativeEvalAsset(handle: Long, path: String)
    private external fun nativeEvalSource(handle: Long, source: String, url: String)
    private external fun nativeEvalFile(handle: Long, path: String, url: String)
    private external fun nativeSetResolver(handle: Long, on: Boolean)
    private external fun nativeCall(handle: Long, fn: String, args: Array<Any?>): Any?
    private external fun nativeFireTimer(handle: Long, id: Int)
    private external fun nativeGc(handle: Long)
    private external fun nativeStats(handle: Long): String
    private external fun nativeUpcallNanos(handle: Long): Long
    private external fun nativeInspectorStart(handle: Long): Boolean
    private external fun nativeInspectorCommand(handle: Long, json: String)
    private external fun nativeInspectorRun(handle: Long)
    private external fun nativeInspectorStop(handle: Long)
}

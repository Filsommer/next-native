// Native modules callable from JS (SPEC §4.4, §4.9), the Kotlin side: the twin of ios/Runtime/Modules/
// NNModuleRegistry.swift and the NNModule protocol. `__nnModules.call(module, method, ...args)` reaches
// `NNModule.call` on the **main thread** and settles through an NNPromise (on any thread); `callSync` reaches
// `NNModule.callSync` on **nn-core**, the JS thread (main may be waiting for nn-core at launch, so a synchronous call
// never blocks on main: a sync method must be thread-safe or post to main itself and not wait). Arguments arrive as
// JSON values (Map / List / String / Double / Boolean / null), results leave as JSON (object keys sorted, as iOS's).
// Modules are created on first use.
//
// One rule for failures on both twins (iOS: NNModuleRegistry.swift): a thrown NNModuleError rejects with its code and
// message; any other exception thrown from `call` / `callSync` rejects as `E_MODULE` with its message (its class name
// when it has none); a result that is not JSON (another type, NaN / infinite numbers, non-string map keys) rejects as
// `E_RESULT` "<module>.<method> resolved (returned) a value that is not JSON" instead of becoming a string.
//
// Discovery (src/compiler/native.ts): framework modules in packages/next-native/modules/*/android/*.kt and the app's in
// <project>/native/android/**/*.kt, classes implementing NNModule with a `companion object { const val moduleName = … }`
// (or the class name minus "Module"), constructed with an NNModuleContext. The build generates NNGenerated.kt
// (`dev.nextnative.generated.NNGenerated.modules`), which the registry finds by name: a shell built without it
// (bench builds of build-direct.mjs) simply has no app modules.

package dev.nextnative.modules

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.util.Log
import dev.nextnative.js.NNJSONWriter
import dev.nextnative.model.NNJSON

interface NNModule {
    /** Main thread. Settle `promise` exactly once (any thread). */
    fun call(method: String, args: List<Any?>, promise: NNPromise)

    /** nn-core (the JS thread). Throw [NNModuleError] to fail in JS with its code. */
    fun callSync(method: String, args: List<Any?>): Any? = throw NNModuleError("E_NO_SYNC", "") // the registry names it
}

class NNModuleError(val code: String, message: String) : Exception(message)

/** What a module may use of the app around it (main thread). */
interface NNModuleContext {
    val context: Context
    /** The activity showing the islands, if any. */
    val activity: Activity?
    /** Starts `intent` for a result; `done(resultCode, data)` runs on main. False when there is no activity. */
    fun startForResult(intent: Intent, done: (Int, Intent?) -> Unit): Boolean
    /** Asks for runtime permissions (`android.permission.…`, declared in the manifest: a package's fragment);
     *  `done` gets each one's answer on main (empty when there was no activity or the prompt was interrupted). */
    fun requestPermissions(permissions: Array<String>, done: (Map<String, Boolean>) -> Unit)
}

class NNPromise internal constructor(private val label: String, private val settle: (Boolean, String) -> Unit) {
    @Volatile private var settled = false

    fun resolve(value: Any?) {
        if (!once()) return
        val json = NNModuleRegistry.jsonOrNull(value)
        if (json != null) settle(true, json)
        else settle(false, NNModuleRegistry.failure("E_RESULT", "$label resolved a value that is not JSON"))
    }

    fun reject(code: String, message: String) {
        if (once()) settle(false, NNModuleRegistry.failure(code, message))
    }

    private fun once(): Boolean = synchronized(this) { if (settled) false else { settled = true; true } }
}

typealias NNModuleFactory = (NNModuleContext) -> NNModule

class NNModuleRegistry(private val context: NNModuleContext, extra: Map<String, NNModuleFactory> = emptyMap()) {
    private val types: Map<String, NNModuleFactory> = generated() + extra
    private val instances = HashMap<String, NNModule>()
    private val lock = Any()

    val names: Set<String> get() = types.keys

    /** Main thread. `done(ok, json)` runs once, on any thread; a failure's json is `{"code", "message"}`. */
    fun call(module: String, method: String, argsJSON: String, done: (Boolean, String) -> Unit) {
        val promise = NNPromise("$module.$method", done)
        val instance = try { instance(module) } catch (e: Throwable) {
            return promise.reject("E_MODULE", "$module could not be created: $e")
        } ?: return promise.reject("E_NO_MODULE", "no native module $module")
        try {
            instance.call(method, args(argsJSON), promise)
        } catch (e: NNModuleError) {
            promise.reject(e.code, e.message ?: "")
        } catch (e: Throwable) {
            runCatching { Log.w(TAG, "$module.$method", e) } // its stack in logcat (a warning: the app gets the rejection; android.jar's stub throws in the JVM test)
            promise.reject("E_MODULE", message(e))
        }
    }

    /** nn-core. The result as JSON; throws [NNModuleError]. */
    fun callSync(module: String, method: String, argsJSON: String): String {
        // a constructor that throws: E_MODULE, as call() (and iOS's E_MODULE for any failure), not a bare exception
        val instance = try { instance(module) } catch (e: Throwable) {
            throw NNModuleError("E_MODULE", "$module could not be created: $e")
        } ?: throw NNModuleError("E_NO_MODULE", "no native module $module")
        val result = try {
            instance.callSync(method, args(argsJSON))
        } catch (e: NNModuleError) {
            // the default callSync: iOS's message (NNExtensionAPI.swift)
            if (e.code == "E_NO_SYNC" && e.message.isNullOrEmpty()) throw NNModuleError("E_NO_SYNC", "$module.$method has no synchronous variant")
            throw e
        } catch (e: Throwable) {
            throw NNModuleError("E_MODULE", message(e))
        }
        return jsonOrNull(result) ?: throw NNModuleError("E_RESULT", "$module.$method returned a value that is not JSON")
    }

    private fun instance(name: String): NNModule? = synchronized(lock) {
        instances[name]?.let { return it }
        val factory = types[name] ?: return null
        factory(context).also { instances[name] = it }
    }

    private fun args(json: String): List<Any?> = try { NNJSON.parse(json) as? List<Any?> ?: emptyList() } catch (e: Exception) { emptyList() }

    companion object {
        private const val TAG = "next-native"

        /** A value as JSON, object keys in UTF-16 code-unit order (String.compareTo; iOS writes the same order); what is
         *  not JSON is written as NNJSONWriter does (the runtime's own payloads). */
        fun json(value: Any?): String = jsonOrNull(value) ?: NNJSONWriter.write(value)

        /** A module's result as JSON, or null when it is not JSON (iOS: JSONSerialization.isValidJSONObject). */
        fun jsonOrNull(value: Any?): String? = try { NNJSONWriter.write(sorted(value)) } catch (e: NotJSON) { null }

        internal fun failure(code: String, message: String): String = NNJSONWriter.write(mapOf("code" to code, "message" to message))

        /** An exception's text for E_MODULE: its message, as iOS takes a Swift error's description. */
        private fun message(e: Throwable): String = e.message ?: e.javaClass.name

        private object NotJSON : RuntimeException(null, null, false, false)

        private fun sorted(v: Any?): Any? = when (v) {
            null, is String, is Boolean, is Int, is Long, is Short, is Byte -> v
            is Double -> if (v.isNaN() || v.isInfinite()) throw NotJSON else v
            is Float -> if (v.isNaN() || v.isInfinite()) throw NotJSON else v
            is Number -> v.toDouble().let { if (it.isNaN() || it.isInfinite()) throw NotJSON else it }
            is Map<*, *> -> v.entries.map { (it.key as? String ?: throw NotJSON) to it.value }.sortedBy { it.first }
                .associateTo(LinkedHashMap()) { it.first to sorted(it.second) }
            is List<*> -> v.map(::sorted)
            is Array<*> -> v.map(::sorted)
            else -> throw NotJSON
        }

        /** The app's modules from the generated NNGenerated.kt, when the build compiled one in. */
        @Suppress("UNCHECKED_CAST")
        fun generated(): Map<String, NNModuleFactory> = try {
            val c = Class.forName("dev.nextnative.generated.NNGenerated")
            val instance = c.getField("INSTANCE").get(null)
            (c.getMethod("getModules").invoke(instance) as? Map<String, NNModuleFactory>) ?: emptyMap()
        } catch (e: ClassNotFoundException) {
            emptyMap()
        } catch (e: Throwable) {
            Log.w(TAG, "NNGenerated: $e")
            emptyMap()
        }
    }
}

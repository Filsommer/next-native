package fixture.app

import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNModuleError
import dev.nextnative.modules.NNPromise

class EchoModule(
    private val context: NNModuleContext,
) : NNModule {
    companion object { const val moduleName = "Echo" }

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        when (method) {
            "echo" -> promise.resolve(mapOf("value" to args.firstOrNull(), "count" to args.size))
            "fail" -> promise.reject("E_ECHO", args.firstOrNull() as? String ?: "failed")
            "throw" -> throw NNModuleError("E_THROWN", "thrown in call")
            // one rule with iOS's (NNModuleRegistry.swift): other exceptions are E_MODULE with their message, a result
            // that is not JSON is E_RESULT
            "throws" -> throw IllegalStateException("disk full")
            "notJSON" -> promise.resolve(java.util.Date(0))
            "nan" -> promise.resolve(mapOf("x" to Double.NaN))
            else -> promise.reject("E_NO_METHOD", "Echo.$method does not exist")
        }
    }

    override fun callSync(method: String, args: List<Any?>): Any? = when (method) {
        "throws" -> throw IllegalStateException("disk full")
        "notJSON" -> java.util.Date(0)
        else -> mapOf(1 to "int key")
    }
}

/** No sync form: the registry's default error. */
class QuietModule(context: NNModuleContext) : NNModule {
    override fun call(method: String, args: List<Any?>, promise: NNPromise) = promise.resolve(null)
}

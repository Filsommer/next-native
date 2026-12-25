// The app's own Kotlin (SPEC §4.9): NNGenerated.kt as the compiler writes it for app-native/ (a module under
// native/android/, an override beside app/badge.tsx) registers the module with the runtime's registry and the override
// with NNOverrides; module calls settle as iOS's (NNModuleRegistry.swift) do: results as JSON, failures as {code, message}.
// Compiled against android.jar (run.sh); nothing here constructs an Android class.
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNModuleError
import dev.nextnative.modules.NNModuleRegistry
import dev.nextnative.modules.NNOverrides
import dev.nextnative.modules.NNProps
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(name: String, ok: Boolean, got: Any? = null) { checks++; if (!ok) failures.add("$name: $got") }

private object Context : NNModuleContext {
    override val context: android.content.Context get() = error("no context in the JVM test")
    override val activity: android.app.Activity? get() = null
    override fun startForResult(intent: android.content.Intent, done: (Int, android.content.Intent?) -> Unit) = false
    override fun requestPermissions(permissions: Array<String>, done: (Map<String, Boolean>) -> Unit) = done(emptyMap())
}

private fun call(r: NNModuleRegistry, module: String, method: String, args: String): Pair<Boolean, String> {
    var out: Pair<Boolean, String>? = null
    r.call(module, method, args) { ok, json -> out = ok to json }
    return out ?: (false to "not settled")
}

fun main() {
    val r = NNModuleRegistry(Context)
    check("module names", r.names == setOf("Echo", "Quiet"), r.names)
    call(r, "Echo", "echo", """[{"a":[1,2.5,"x",null,true]},2]""").let {
        check("echo (keys sorted)", it == (true to """{"count":2,"value":{"a":[1,2.5,"x",null,true]}}"""), it)
    }
    // object keys in UTF-16 code-unit order on both twins (iOS DOM suite has the same case; Foundation's .sortedKeys
    // ignores case and compares digit runs as numbers)
    NNModuleRegistry.json(mapOf("b" to 1, "B" to 2, "a10" to 3, "a2" to 4, "_x" to 5, "Z" to 6, "e" to 8, "é" to 7,
        "n" to mapOf("y" to 1, "X" to 2))).let { check("keys in code-unit order", it == """{"B":2,"Z":6,"_x":5,"a10":3,"a2":4,"b":1,"e":8,"n":{"X":2,"y":1},"é":7}""", it) }
    call(r, "Echo", "fail", """["nope"]""").let { check("reject", it == (false to """{"code":"E_ECHO","message":"nope"}"""), it) }
    call(r, "Echo", "throw", "[]").let { check("NNModuleError thrown in call", it == (false to """{"code":"E_THROWN","message":"thrown in call"}"""), it) }
    call(r, "Echo", "zap", "[]").let { check("unknown method", it == (false to """{"code":"E_NO_METHOD","message":"Echo.zap does not exist"}"""), it) }
    call(r, "Nope", "x", "[]").let { check("unknown module", it == (false to """{"code":"E_NO_MODULE","message":"no native module Nope"}"""), it) }
    // the failure rule shared with iOS (ios/Tests/DOM/main.swift has the same cases)
    call(r, "Echo", "throws", "[]").let { check("other exception in call: E_MODULE + its message", it == (false to """{"code":"E_MODULE","message":"disk full"}"""), it) }
    call(r, "Echo", "notJSON", "[]").let { check("non-JSON result: E_RESULT", it == (false to """{"code":"E_RESULT","message":"Echo.notJSON resolved a value that is not JSON"}"""), it) }
    call(r, "Echo", "nan", "[]").let { check("NaN result: E_RESULT", it == (false to """{"code":"E_RESULT","message":"Echo.nan resolved a value that is not JSON"}"""), it) }
    for ((method, want) in listOf("throws" to "E_MODULE disk full", "notJSON" to "E_RESULT Echo.notJSON returned a value that is not JSON",
        "intKeys" to "E_RESULT Echo.intKeys returned a value that is not JSON")) {
        val got = try { r.callSync("Echo", method, "[]") } catch (e: NNModuleError) { "${e.code} ${e.message}" }
        check("callSync $method", got == want, got)
    }
    try {
        r.callSync("Quiet", "read", "[]"); check("default callSync throws", false)
    } catch (e: NNModuleError) {
        check("default callSync: iOS's code and message", e.code == "E_NO_SYNC" && e.message == "Quiet.read has no synchronous variant", "${e.code} ${e.message}")
    }

    // a module whose constructor throws: E_MODULE on the sync path too, as the async one (twin-parity-code-read JS-15)
    val broken = NNModuleRegistry(Context, mapOf("Broken" to { _: NNModuleContext -> throw IllegalStateException("no camera") }))
    call(broken, "Broken", "x", "[]").let { check("constructor throws (call): E_MODULE", it.first == false && it.second.contains("\"code\":\"E_MODULE\""), it) }
    val sync = try { broken.callSync("Broken", "x", "[]") } catch (e: NNModuleError) { "${e.code} ${e.message}" } catch (e: Throwable) { "raw $e" }
    check("constructor throws (callSync): E_MODULE", sync == "E_MODULE Broken could not be created: java.lang.IllegalStateException: no camera", sync)

    // an override's long plain list (>= JSON_LIST_MINIMUM items: the tree keeps its JSON text) reads as values, as on iOS (JS-5)
    val long = dev.nextnative.model.NNValue.Tagged("JSON", (0 until 300).joinToString(",", "[", "]") { "{\"id\":$it}" })
    val items = NNProps(mapOf("items" to long)).json("items") as? List<*>
    check("long list prop as JSON values", items?.size == 300 && (items[299] as? Map<*, *>)?.get("id") == 299.0, items?.size)

    val overrides = NNOverrides.generated
    check("one override", overrides.size == 1, overrides.keys)
    check("keyed by the sibling's module path", overrides.keys.singleOrNull()?.let { it.startsWith("[project]/") && it.endsWith("/app-native/app/badge.tsx") } == true, overrides.keys)

    failures.forEach { println("FAIL: $it") }
    println("app modules and overrides: ${checks - failures.size}/$checks")
    exitProcess(if (failures.isEmpty()) 0 else 1)
}

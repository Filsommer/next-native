// The statements Android's idbExec runs (js/NNIdbStatements.kt) over src/compiler/test-fixtures/idb-statements.json:
// every shape src/runtime/web/idb/backend.js builds is allowed, the others (ATTACH, VACUUM INTO, PRAGMA, a second
// statement, triggers, views, other tables…) are refused; the JSC test runs the same file against iOS' rule + authorizer.
import dev.nextnative.js.NNIdbStatements
import dev.nextnative.model.NNJSON
import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    val fixture = NNJSON.parse(File(args[0]).readText()) as Map<*, *>
    val allowed = (fixture["allowed"] as List<*>).map { it as String }
    val refused = (fixture["refused"] as List<*>).map { it as String }
    val failures = allowed.filter { !NNIdbStatements.allowed(it) }.map { "refused a backend statement: $it" } +
        refused.filter { NNIdbStatements.allowed(it) }.map { "allowed: $it" }
    failures.forEach { println("FAIL $it") }
    println("idb statements: ${allowed.size} allowed, ${refused.size} refused, ${failures.size} failures")
    if (failures.isNotEmpty() || allowed.size < 100) exitProcess(1)
}

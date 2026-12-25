// The streaming op-stream reader (runtime/kotlin/dev/nextnative/js/NNOpReader.kt) against the generic JSON parse it
// replaces: for every commit file given (the node:vm reference writes them: NN_DUMP_COMMITS=<dir> node
//), the ops it reads equal those decoded from NNJSON.parse, value for value; plus
// hand-written cases (escapes, astral characters, nulls, numbers, nesting, removals).
//   kotlinc tests/kotlin/OpReaderTests.kt runtime/kotlin/dev/nextnative/js/NNOpReader.kt runtime/kotlin/dev/nextnative/model/*.kt
//     runtime/kotlin/dev/nextnative/flight/NNLazyRows… (model's dependencies) -d out.jar && java -cp out.jar:… OpReaderTestsKt <commit files…>

import dev.nextnative.js.NNOpReader
import dev.nextnative.model.NNJSON
import dev.nextnative.model.NNValue
import java.io.File

private fun value(v: Any?): NNValue = when (v) {
    null -> NNValue.Null
    is Boolean -> NNValue.Bool(v)
    is Double -> NNValue.Number(v)
    is String -> NNValue.Str(v)
    is List<*> -> NNValue.Arr(v.map { value(it) })
    is Map<*, *> -> NNValue.Obj(v.entries.associate { (k, x) -> k as String to value(x) })
    else -> NNValue.Null
}

private val ARITY = intArrayOf(0, 4, 3, 3, 4, 3, 3, 3, 3)

/** The ops as the generic parse decodes them: op code, then its arguments as NNValues (UPDATE_PROPS: null = removal). */
private fun viaJSON(json: ByteArray): List<List<Any?>> {
    val ops = NNJSON.parse(json) as List<*>
    val out = ArrayList<List<Any?>>()
    var i = 0
    while (i < ops.size) {
        val op = (ops[i] as Double).toInt()
        val n = ARITY[op]
        val args = ArrayList<Any?>()
        args.add(op)
        for (k in 1 until n) {
            val a = ops[i + k]
            args.add(when {
                op == 6 && k == 2 -> (a as Map<*, *>).entries.associate { (key, x) -> key as String to (if (x == null) null else value(x)) }
                op == 1 && k == 3 -> (a as? Map<*, *>)?.entries?.associate { (key, x) -> key as String to value(x) } ?: emptyMap<String, NNValue>()
                a is Double -> a.toInt()
                else -> a
            })
        }
        out.add(args)
        i += n
    }
    return out
}

private fun viaReader(json: ByteArray): List<List<Any?>> {
    val r = NNOpReader(json)
    val out = ArrayList<List<Any?>>()
    if (!r.open()) return out
    while (r.more()) {
        val op = r.int()
        out.add(when (op) {
            1 -> listOf(op, r.int(), r.string(), r.props())
            2 -> listOf(op, r.int(), r.string())
            3, 5 -> listOf(op, r.int(), r.int())
            4 -> listOf(op, r.int(), r.int(), r.int())
            6 -> listOf(op, r.int(), r.changes())
            7 -> listOf(op, r.int(), r.string())
            8 -> listOf(op, r.int(), r.int())
            else -> error("op $op")
        })
    }
    return out
}

fun main(args: Array<String>) {
    var failures = 0
    var ops = 0L
    val cases = ArrayList<Pair<String, ByteArray>>()
    cases.add("hand-written" to ("""[1,7,"div",{"className":"a \"b\" \\ c\né 😀","n":-1.5e3,"z":0,"x":null,""" +
        """"o":{"a":[1,true,false,null,{"b":" "}]},"e":{},"l":[]},2,8,"café → ok",3,7,8,4,7,8,9,""" +
        """6,7,{"className":null,"style":{"width":"100%"},"${'$'}events":["onClick"]},7,8,"",8,7,1,8,7,0,5,7,8]""").toByteArray())
    cases.add("utf-8" to "[2,1,\"✓ naïve 漢字 🎉\",7,1,\"€\"]".toByteArray(Charsets.UTF_8))
    cases.add("empty" to "[]".toByteArray())
    for (f in args) cases.add(File(f).name to File(f).readBytes())
    for ((name, json) in cases) {
        val a = viaJSON(json)
        val b = viaReader(json)
        ops += a.size
        if (a != b) {
            failures++
            val k = a.indices.firstOrNull { it >= b.size || a[it] != b[it] } ?: a.size
            println("FAIL $name: op $k: json ${a.getOrNull(k)} reader ${b.getOrNull(k)} (${a.size} vs ${b.size} ops)")
        }
    }
    println("op reader: ${cases.size} commits, $ops ops, $failures failures")
    if (failures > 0) System.exit(1)
}

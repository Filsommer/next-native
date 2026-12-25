// stability-native droid-a: runtime/jni's checks of what Kotlin hands it, on the real library (hostlib.sh) and a real JVM:
// a short or null array is an IllegalArgumentException for the caller, the node untouched, not a native crash (before:
// setChildren with a count past its array handed uninitialized stack words to Yoga as nodes, apply laid the stack's
// leftovers onto the node's style, a null array was a null dereference in the VM); a measure callback that throws lays
// the box out at 0 x 0 (as before). The fake-JNI cases (a detached thread, the grid's first-use race) are in
//. Usage: java … JniGuardsKt (yoga-fixtures/run.sh).

import dev.nextnative.dom.NNGridCpp
import dev.nextnative.layout.NNYogaNative
import kotlin.system.exitProcess

fun main() {
    NNYogaNative.load(2f)
    var failures = 0
    fun check(ok: Boolean, what: String) { if (!ok) { failures++; println("FAIL JniGuards: $what") } }
    fun throws(block: () -> Unit): Throwable? = try { block(); null } catch (e: Throwable) { (e as? java.lang.reflect.InvocationTargetException)?.targetException ?: e }

    val node = NNYogaNative.create(0, 0, 0)
    NNYogaNative.set(node, 3, 0, 42f) // width: 42
    val e1 = throws { NNYogaNative.apply(node, FloatArray(3)) }
    check(e1 is IllegalArgumentException, "apply, a short array: $e1")
    check(NNYogaNative.styleWidth(node, 0) == 42f, "apply, a short array: the style changed (width ${NNYogaNative.styleWidth(node, 0)})")
    val apply = NNYogaNative::class.java.getDeclaredMethod("apply", Long::class.javaPrimitiveType, FloatArray::class.java)
    check(throws { apply.invoke(null, node, null) } is IllegalArgumentException, "apply, a null array")

    val parent = NNYogaNative.create(0, 0, 0)
    val child = NNYogaNative.create(0, 0, 0)
    check(throws { NNYogaNative.setChildren(parent, longArrayOf(child), 3) } is IllegalArgumentException, "setChildren, a count past the array")
    check(throws { NNYogaNative.setChildren(parent, longArrayOf(child), -1) } is IllegalArgumentException, "setChildren, a negative count")
    val setChildren = NNYogaNative::class.java.getDeclaredMethod("setChildren", Long::class.javaPrimitiveType, LongArray::class.java, Int::class.javaPrimitiveType)
    check(throws { setChildren.invoke(null, parent, null, 1) } is IllegalArgumentException, "setChildren, a null array")
    NNYogaNative.setChildren(parent, longArrayOf(child), 1) // still works
    NNYogaNative.calculate(parent, 100f, 100f)
    val out = FloatArray(16)
    NNYogaNative.layout(child, out)
    check(out[3] == 100f, "setChildren after the refusals: the child laid out ${out[3]} tall (stretched in its parent's row)")
    check(throws { NNYogaNative.layout(child, FloatArray(4)) } is IllegalArgumentException, "layout, a short array")

    // a measured leaf whose measure throws: 0 x 0, the layout goes on
    val id = NNYogaNative.register(object : NNYogaNative.Measured {
        override fun measureContent(maxWidth: Float, exact: Boolean, height: Float): Long = throw IllegalStateException("measure")
    })
    val root = NNYogaNative.create(0, 0, 0)
    val leaf = NNYogaNative.create(id, 0, 1)
    NNYogaNative.setChildren(root, longArrayOf(leaf), 1)
    NNYogaNative.calculate(root, 100f, Float.NaN)
    NNYogaNative.layout(leaf, out)
    check(out[3] == 0f, "a throwing measure: the leaf is ${out[3]} tall")
    NNYogaNative.unregister(id)

    // the C++ grid: null arrays are malformed input (a negative result), not a null dereference
    val compute = NNGridCpp::class.java.getDeclaredMethod("compute", FloatArray::class.java, FloatArray::class.java, Int::class.javaPrimitiveType,
        LongArray::class.java, Int::class.javaPrimitiveType, Int::class.javaPrimitiveType, FloatArray::class.java, Long::class.javaPrimitiveType)
    val r1 = compute.invoke(null, null, null, 0, null, 1, 0, FloatArray(16), 0L) as Int
    val r2 = compute.invoke(null, FloatArray(28), null, 0, null, 1, 0, null, 0L) as Int
    check(r1 < 0 && r2 < 0, "NNGridCpp.compute, null arrays: $r1 $r2")
    // antigravity-security H10 (a count past INT32_MAX / 52 wrapped the jint bounds check) needs ~1.6 GB of arrays to
    // show, too much for every merge: is its probe.
    // the stats arrays: null or short is no write (MAIN: a null dereference, an ArrayIndexOutOfBoundsException)
    for (name in listOf("stats", "cacheStats", "onceStats")) {
        val m = NNGridCpp::class.java.getDeclaredMethod(name, LongArray::class.java)
        check(throws { m.invoke(null, null) } == null && throws { m.invoke(null, LongArray(1)) } == null, "NNGridCpp.$name, a null / short array")
    }

    for (n in listOf(leaf, root, child, parent, node)) NNYogaNative.free(n)
    println("JniGuards: ${if (failures == 0) "pass" else "FAIL ($failures)"}")
    exitProcess(if (failures == 0) 0 else 1)
}

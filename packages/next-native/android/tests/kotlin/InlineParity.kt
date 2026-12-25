// Port of ios/Tests/Style/InlineParity.swift (css-next-2): every declaration of the inline-parity corpus typed by the
// converter as a class (fixtures/inline-parity.json) and by the Kotlin core as a React inline style must compute the same
// values, up to the table's rounding and a gradient's defaults; declarations the converter warns about are skipped.
// wpt-style-attr-fix: the CSS-wide keyword cases again under a parent whose values are not the initial ones (generated:
// each property's first non-keyword class value of the corpus).

import dev.nextnative.model.NNJSON
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import java.io.File

internal fun inlineParityChecks(here: File): Pair<Int, List<String>> {
    val table = NNStyleTable(File(here, "inline-parity.json").readBytes())
    val cases = NNJSON.asObjectList(NNJSON.parse(File(here, "inline-parity-cases.json").readBytes()))!!
    val env = NNStyleEnv(false, 402.0, 874.0)
    var checked = 0
    val failures = ArrayList<String>()
    for (c in cases) {
        if (c["warned"] == true) continue
        val cls = c["cls"] as String
        val key = c["key"] as String
        val value = c["value"]
        val label = c["label"] as? String ?: "\"$value\""
        val byClass = NNStyleResolver.compute(table.rules("div", cls, ""), table = table, env = env, parent = NNComputedStyle.initial)
        val raw = mapOf<String, Any?>(key to value)
        val byInline = NNStyleResolver.compute(table.rules("div", "", ""), inline = NNInlineStyle.decls(raw), table = table, env = env,
            parent = NNComputedStyle.initial)
        checked += 1
        val differ = NNProp.values().filter { !parityClose(byClass[it], byInline[it]) }
        if (differ.isNotEmpty()) {
            failures.add("inline parity: $key: $label: " + differ.joinToString("; ") { "${it.name} class ${byClass[it]} inline ${byInline[it]}" })
        }
    }
    // the rich parent: display, position and direction stay initial (they change how the child computes)
    val wide = setOf("inherit", "initial", "unset")
    fun isWide(c: Map<String, Any?>) = (c["value"] as? String)?.let { it.trim().lowercase() in wide } ?: false
    val parent = NNComputedStyle.initial
    val set = HashSet<NNProp>()
    for (c in cases) {
        if (c["warned"] == true || isWide(c)) continue
        val s = NNStyleResolver.compute(table.rules("div", c["cls"] as String, ""), table = table, env = env, parent = NNComputedStyle.initial)
        for (p in NNProp.values()) {
            if (p in set || p == NNProp.display || p == NNProp.position || p == NNProp.direction || s[p] == NNProp.initial[p.ordinal]) continue
            parent[p] = s[p]; set.add(p)
        }
    }
    for (c in cases) {
        if (c["warned"] == true || !isWide(c)) continue
        val key = c["key"] as String
        val value = c["value"] as String
        val byClass = NNStyleResolver.compute(table.rules("div", c["cls"] as String, ""), table = table, env = env, parent = parent)
        val byInline = NNStyleResolver.compute(table.rules("div", "", ""), inline = NNInlineStyle.decls(mapOf<String, Any?>(key to value)),
            table = table, env = env, parent = parent)
        checked += 1
        val differ = NNProp.values().filter { !parityClose(byClass[it], byInline[it]) }
        if (differ.isNotEmpty()) {
            failures.add("inline parity (rich parent): $key: $value: " + differ.joinToString("; ") { "${it.name} class ${byClass[it]} inline ${byInline[it]} parent ${parent[it]}" })
        }
    }
    // every shorthand key a style object may hold: a CSS-wide keyword sets each of its longhands (none dropped, none parsed
    // as a value)
    for (key in (NNInlineStyle.shorthands + NNInlineStyle.keywordTargets.keys + NNCSSText.shorthandTargets.keys).sorted()) {
        for (k in listOf("inherit", "initial", "unset")) {
            val d = NNInlineStyle.decls(mapOf<String, Any?>(key to k))
            checked += 1
            // unset: the keyword, or what it means (inherit for an inherited property, initial for the others)
            val ok = { x: dev.nextnative.style.NNDecl -> x.value == NNStyleValue.Keyword(k) ||
                (k == "unset" && x.value == NNStyleValue.Keyword(if (table.inherited[x.prop.ordinal]) "inherit" else "initial")) }
            if (d.isEmpty() || !d.all(ok)) failures.add("inline keyword: $key: $k: ${d.map { "${it.prop.name} ${it.value}" }}")
        }
    }
    // invalid values set nothing (wpt-ext4-sizing: Flexbox §5.4, §7.2; those the converter warns about are not in the cases)
    for ((key, v) in listOf<Pair<String, Any>>("order" to "1.5", "order" to "1e1", "order" to "5px", "zIndex" to "2.5", "flexBasis" to "-50px", "flexBasis" to "-1em", "flexBasis" to "-10vw", "flexBasis" to "-5%", "flex" to "1 1 -10px", "flex" to "-5%", "flex" to "2 -1rem",
        "flexBasis" to -50.0, "order" to 1.5, "zIndex" to 2.5)) {
        checked += 1
        val d = NNInlineStyle.decls(mapOf<String, Any?>(key to v))
        if (d.isNotEmpty()) failures.add("inline invalid: $key: $v: ${d.map { "${it.prop.name} ${it.value}" }}")
    }
    return Pair(checked, failures)
}

/** Equal up to the table's rounding: colors to 8 bits per channel, numbers to 4 decimals; 0% = 0; a gradient's
 *  defaults written out or left to NNGradient. */
internal fun parityClose(a: NNStyleValue, b: NNStyleValue): Boolean {
    fun filled(o: Map<String, NNStyleValue>): Map<String, NNStyleValue> {
        val type = o["type"]?.keyword ?: return o
        val m = LinkedHashMap(o)
        if (type == "linear" && m["to"] == null && m["angle"] == null) m["to"] = NNStyleValue.Keyword("bottom")
        if (type == "radial" || type == "conic") m["at"] = m["at"] ?: NNStyleValue.Lst(listOf(NNStyleValue.Percent(50.0), NNStyleValue.Percent(50.0)))
        if (type == "radial" && m["size"] == null) m["extent"] = m["extent"] ?: NNStyleValue.Keyword("farthest-corner")
        if (type == "conic") m["angle"] = m["angle"] ?: NNStyleValue.Num(0.0)
        return m
    }
    fun near(x: Double, y: Double) = Math.abs(x - y) <= maxOf(1e-4, Math.abs(x) * 1e-4)
    val channel = 0.6 / 255 + 1e-4
    val zeroPct = NNStyleValue.Percent(0.0)
    return when {
        // lightningcss folds percentages that cancel (`calc(40px + 10% - 20% / 2)` → 40px); the runtime keeps the type,
        // `calc(0% + 40px)` (CSS Values 4 §10.9: `auto` against an indefinite height, as Chrome): the same length otherwise
        a is NNStyleValue.Lst && a.items.size == 2 && a.items[0] == zeroPct && a.items[1] == b -> true
        b is NNStyleValue.Lst && b.items.size == 2 && b.items[0] == zeroPct && b.items[1] == a -> true
        a is NNStyleValue.Percent && a.value == 0.0 && b is NNStyleValue.Num && b.value == 0.0 -> true
        a is NNStyleValue.Num && a.value == 0.0 && b is NNStyleValue.Percent && b.value == 0.0 -> true
        a is NNStyleValue.Num && b is NNStyleValue.Num -> near(a.value, b.value)
        a is NNStyleValue.Multiplier && b is NNStyleValue.Multiplier -> near(a.value, b.value)
        a is NNStyleValue.Percent && b is NNStyleValue.Percent -> near(a.value, b.value)
        a is NNStyleValue.Em && b is NNStyleValue.Em -> near(a.value, b.value)
        a is NNStyleValue.Color && b is NNStyleValue.Color -> {
            val x = a.value
            val y = b.value
            x.displayP3 == y.displayP3 && Math.abs(x.r - y.r) < channel && Math.abs(x.g - y.g) < channel && Math.abs(x.b - y.b) < channel &&
                Math.abs(x.a - y.a) < channel
        }
        a is NNStyleValue.Lst && b is NNStyleValue.Lst -> a.items.size == b.items.size && a.items.zip(b.items).all { (p, q) -> parityClose(p, q) }
        a is NNStyleValue.Obj && b is NNStyleValue.Obj -> {
            val x = filled(a.members)
            val y = filled(b.members)
            x.keys == y.keys && x.all { (k, v) -> parityClose(v, y.getValue(k)) }
        }
        else -> a == b
    }
}

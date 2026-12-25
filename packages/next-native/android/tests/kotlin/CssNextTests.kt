// Port of cssNextChecks in ios/Tests/Style/HTMLBatch.swift: the css-next fixture (src/compiler/test-fixtures/styles/
// css-next.css) on the Kotlin core: Tailwind 3 opacity modifiers, vars another rule sets, ::before/::after (generated
// only for rule sets whose pseudo entries set content), layered/repeating/conic backgrounds and shorthands expanded by the
// runtime, with inline styles.

import dev.nextnative.model.NNJSON
import dev.nextnative.style.NNCSSText
import dev.nextnative.style.NNComputedStyle
import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNInlineStyle
import dev.nextnative.style.NNProp
import dev.nextnative.style.NNStyleEnv
import dev.nextnative.style.NNStyleNode
import dev.nextnative.style.NNStyleResolver
import dev.nextnative.style.NNStyleTable
import dev.nextnative.style.NNStyleValue
import java.io.File

/** A css-next tree node (HTMLBatch.swift `BatchNode`). */
internal class NextNode(val json: Map<String, Any?>) : NNStyleNode {
    override val styleTag: String = json["tag"] as String
    val classes: List<String> = NNJSON.asStringList(json["cls"])!!
    val attrs: Map<String, String> = NNJSON.asStringMap(json["attrs"]) ?: emptyMap()
    var parent: NextNode? = null
    val children: List<NextNode> = NNJSON.asObjectList(json["children"])!!.map { NextNode(it) }
    val state: NNElementState = (if (json["state"] == "hover") NNElementState.hover else NNElementState.none)
        .union(if (attrs.containsKey("disabled")) NNElementState.disabled else NNElementState.none) // as NNElement.styleState reads the prop

    init { children.forEach { it.parent = this } }

    override fun hasClass(name: String) = classes.contains(name)
    override fun styleAttribute(name: String) = attrs[name]
    override val styleState: NNElementState get() = state
    override val styleParent: NNStyleNode? get() = parent
    override val styleChildren: List<NNStyleNode> get() = children
}

/** A computed value as the tree's `expect` writes it (HTMLBatch.swift `batchValue`); `a/0/b` reads into lists and objects. */
internal fun nextValue(c: NNComputedStyle, name: String): String {
    if (name == "hidesScrollbars") return c.hidesScrollbars.toString()
    val path = name.split('/')
    fun num(n: Double): String = if (n == Math.rint(n) && Math.abs(n) < 1e15) n.toLong().toString() else {
        val r = Math.rint(n * 1000) / 1000
        if (r == Math.rint(r)) r.toLong().toString() else r.toString()
    }
    fun text(v: NNStyleValue): String = when (v) {
        is NNStyleValue.Num -> num(v.value)
        is NNStyleValue.Multiplier -> num(v.value)
        is NNStyleValue.Percent -> num(v.value) + "%"
        is NNStyleValue.Keyword -> v.value
        is NNStyleValue.Color -> {
            val col = v.value
            "#" + listOf(col.r, col.g, col.b).joinToString("") { String.format("%02x", Math.round(it * 255).toInt()) } +
                (if (col.a < 1) String.format("%02x", Math.round(col.a * 255).toInt()) else "")
        }
        is NNStyleValue.Lst -> v.items.joinToString(",") { text(it) }
        else -> v.toString()
    }
    var v: NNStyleValue = c[NNProp.byName[path[0]]!![0]]
    for (step in path.drop(1)) {
        v = when (v) {
            is NNStyleValue.Lst -> step.toIntOrNull()?.let { v.items.getOrNull(it) } ?: return "missing"
            is NNStyleValue.Obj -> v.members[step] ?: return "missing"
            else -> return "missing"
        }
    }
    return text(v)
}

/** Returns (checks, failures). */
internal fun cssNextChecks(here: File): Pair<Int, List<String>> {
    var checked = 0
    val failures = ArrayList<String>()
    val table = NNStyleTable(File(here, "css-next.json").readBytes())
    val fixture = NNJSON.asObject(NNJSON.parse(File(here, "css-next-tree.json").readBytes()))!!
    val e = NNJSON.asObject(fixture["env"])!!
    val env = NNStyleEnv(false, NNJSON.asDouble(e["width"])!!, NNJSON.asDouble(e["height"])!!)
    fun compare(c: NNComputedStyle?, expect: Map<String, String>?, path: String) {
        if (expect == null) {
            checked += 1
            if (c != null) failures.add("css-next: $path generated, none expected")
            return
        }
        if (c == null) { checked += 1; failures.add("css-next: $path not generated"); return }
        for ((name, want) in expect.toSortedMap()) {
            checked += 1
            val ours = nextValue(c, name)
            if (ours != want) failures.add("css-next: $path $name: ours=$ours expected=$want")
        }
    }
    fun walk(n: NextNode, parent: NNComputedStyle?, path: String) {
        val rules = table.rules(n.styleTag, n.classes.joinToString(" "), n.parent?.classes?.joinToString(" ") ?: "")
        val raw = (NNJSON.asObject(n.json["style"]) ?: emptyMap()).mapValues { (_, v) -> if (v is String) table.substituteRootVars(v, false, true) else v }
        val c = NNStyleResolver.compute(rules, inline = NNInlineStyle.decls(raw), inlineVars = NNInlineStyle.vars(raw), table = table, env = env,
            state = n.state, node = n, parent = parent)
        compare(c, NNJSON.asStringMap(n.json["expect"]) ?: emptyMap(), path)
        for ((pseudo, key, label) in listOf(Triple(NNElementState.before, "beforeExpect", "::before"), Triple(NNElementState.after, "afterExpect", "::after"))) {
            var p: NNComputedStyle? = null
            if (rules.generates.contains(pseudo)) {
                val s = NNStyleResolver.compute(rules, table = table, env = env, state = n.state, node = n, parent = c,
                    layoutParentDisplay = c.display, pseudo = pseudo)
                val k = (s[NNProp.content] as? NNStyleValue.Keyword)?.value
                if (k != "none" && k != "normal") p = s
            }
            compare(p, NNJSON.asStringMap(n.json[key]), path + label)
        }
        for ((i, child) in n.children.withIndex()) walk(child, c, "$path>${child.styleTag}[$i]")
    }
    walk(NextNode(NNJSON.asObject(fixture["tree"])!!), null, "html")
    checked += 1
    if (!table.rules("div", "relative").generates.isEmpty) failures.add("css-next: a rule set without content entries generates")
    return checked to failures
}

/** starting-style-B (CSS Transitions 2): `@starting-style` entries (the `starting` atom) apply only while a starting
 *  style is resolved (`NNStyleEnv.starting`), in the cascade as written; `transition-behavior` from the table, the inline
 *  shorthand and template text. The Swift twin: HTMLBatch.swift startingStyleChecks. */
internal fun startingStyleChecks(here: File): Pair<Int, List<String>> {
    var checked = 0
    val failures = ArrayList<String>()
    fun check(ok: Boolean, what: () -> String) { checked++; if (!ok) failures.add("starting-style: " + what()) }
    val table = NNStyleTable(File(here, "starting-style.json").readBytes())
    val env = NNStyleEnv(dark = false, width = 402.0, height = 874.0)
    val starting = env.copy(starting = true)
    fun style(cls: String, e: NNStyleEnv) = NNStyleResolver.compute(table.rules("div", cls), table = table, env = e,
        node = NextNode(mapOf("tag" to "div", "cls" to cls.split(" "), "children" to emptyList<Any?>())), parent = null)
    fun opacity(cls: String, e: NNStyleEnv) = style(cls, e)[NNProp.opacity].number ?: -1.0
    check(table.hasStarting) { "the table has @starting-style entries" }
    check(table.rules("div", "b").hasStarting && !table.rules("div", "plain").hasStarting) { "rule sets know theirs" }
    check(opacity("b", env) == 1.0 && opacity("b", starting) == 0.0) { "top level: ${opacity("b", env)} / starting ${opacity("b", starting)}" }
    check(style("b", starting)[NNProp.scale] != style("b", env)[NNProp.scale]) { "its scale too: ${style("b", starting)[NNProp.scale]}" }
    check(opacity("n", env) == 1.0 && opacity("n", starting) == 0.2) { "nested: ${opacity("n", env)} / starting ${opacity("n", starting)}" }
    check(opacity("spec", env) == 1.0 && opacity("spec", starting) == 0.5) { "specificity decides among starting rules: ${opacity("spec", starting)}" }
    check(opacity("late late2", env) == 0.7 && opacity("late late2", starting) == 0.7) { "a later rule outside the at-rule wins: ${opacity("late late2", starting)}" }
    check(opacity("m", starting) == 1.0 && opacity("m", starting.copy(width = 700.0)) == 0.25) { "inside @media: ${opacity("m", starting)} / wide ${opacity("m", starting.copy(width = 700.0))}" }
    fun behavior(cls: String) = style(cls, env)[NNProp.transitionBehavior]
    val normal = NNStyleValue.Keyword("normal")
    val allow = NNStyleValue.Keyword("allow-discrete")
    check(behavior("plain") == normal && behavior("f") == normal) { "transition-behavior: normal by default and from the shorthand" }
    check(behavior("d") == allow && behavior("e") == allow) { "allow-discrete: the longhand ${behavior("d")}, the shorthand ${behavior("e")}" }
    check(behavior("c") == NNStyleValue.Lst(listOf(normal, allow, allow))) { "per transition: ${behavior("c")}" }
    check(behavior("d f") == normal && behavior("f d") == normal) { "a later shorthand resets it: ${behavior("d f")}" }
    // the inline shorthand and template text
    fun inline(text: String) = NNInlineStyle.decls(mapOf("transition" to text)).associate { it.prop to it.value }
    val one = inline("opacity .2s, display .2s allow-discrete")
    check(one[NNProp.transitionBehavior] == NNStyleValue.Lst(listOf(normal, allow)) &&
        one[NNProp.transitionProperty] == NNStyleValue.Lst(listOf(NNStyleValue.Keyword("opacity"), NNStyleValue.Keyword("display")))) {
        "inline shorthand with allow-discrete: ${one[NNProp.transitionBehavior]} ${one[NNProp.transitionProperty]}" }
    check(inline("all 1s allow-discrete")[NNProp.transitionBehavior] == allow && inline("opacity 1s")[NNProp.transitionBehavior] == null) { "inline shorthand: one keyword, none without" }
    check(NNCSSText.plain(NNProp.transitionBehavior, "normal, allow-discrete") == NNStyleValue.Lst(listOf(normal, allow)) &&
        NNCSSText.plain(NNProp.transitionBehavior, "allow-discrete") == allow && NNCSSText.plain(NNProp.transitionBehavior, "bogus") == null) {
        "template text: ${NNCSSText.plain(NNProp.transitionBehavior, "normal, allow-discrete")}" }
    check(NNCSSText.shorthandTargets["transition"]?.contains(NNProp.transitionBehavior) == true &&
        NNCSSText.shorthand("transition", "all 1s allow-discrete")?.get(NNProp.transitionBehavior) == allow) {
        "a shorthand template sets transition-behavior too (reset to its initial value without the keyword): ${NNCSSText.shorthand("transition", "all 1s allow-discrete")}" }
    // the transition `allow-discrete` lets run (dom/NNAnimations.discreteTransition): the last entry naming it or `all`
    fun discrete(cls: String, name: String) = dev.nextnative.dom.NNAnimations.discreteTransition(name, style(cls, env))
    check(discrete("c", "display") == (0.2 to 0.0) && discrete("c", "overlay") == (0.2 to 0.0)) { "display and overlay transition: ${discrete("c", "display")}" }
    check(discrete("d", "display") == (0.3 to 0.0) && discrete("d", "overlay") == null) { "transition-discrete with a property list: ${discrete("d", "display")} ${discrete("d", "overlay")}" }
    check(discrete("e", "display") == (0.3 to 0.0) && discrete("e", "overlay") == (0.3 to 0.0)) { "`all` covers them: ${discrete("e", "display")}" }
    check(discrete("f", "display") == null && discrete("plain", "display") == null) { "normal: display does not transition" }
    check(discrete("g", "display") == null) { "named without allow-discrete: ${discrete("g", "display")}" }
    check(discrete("h", "display") == null && discrete("h", "overlay") == (0.25 to 0.0)) { "lists by index: ${discrete("h", "display")} ${discrete("h", "overlay")}" }
    return checked to failures
}

/** Port of cascadeChecks in ios/Tests/Style/HTMLBatch.swift (corpus-cascade-themes): the cascade-themes fixture in its
 *  three documents; `name` "cascade-2" (wpt-cascade-2): nesting, layers, custom properties, attribute flags. Returns
 *  (checks, failures). */
/** script-custom-properties (its skeptic's mustFix 2): a table with every scriptVars name switched and nothing set computes
 *  every element of a fixture's documents as the built table does (templates a runtime could not finish once replaced
 *  working built values). Elements' own inline vars are left out (nothing set). The Swift twin: HTMLBatch.swift. */
internal fun scriptSwitchChecks(here: File, names: List<String>): Pair<Int, List<String>> {
    var checked = 0
    val failures = ArrayList<String>()
    for (name in names) {
        val data = File(here, "$name.json").readBytes()
        val vars = NNJSON.asStringList(NNJSON.asObject(NNJSON.asObject(NNJSON.parse(data))!!["scriptVars"])?.get("names")) ?: emptyList()
        if (vars.isEmpty()) { failures.add("switch $name: the table has no scriptVars names"); continue }
        val built = NNStyleTable(data)
        val switched = NNStyleTable(data)
        for (v in vars) switched.scriptVar(v)
        val fixture = NNJSON.asObject(NNJSON.parse(File(here, "$name-tree.json").readBytes()))!!
        for ((w, walk) in NNJSON.asObjectList(fixture["walks"])!!.withIndex()) {
            val e = NNJSON.asObject(walk["env"])!!
            val env = NNStyleEnv(e["dark"] == true, NNJSON.asDouble(e["width"])!!, NNJSON.asDouble(e["height"])!!)
            // (a template's arithmetic may differ in the last bits: 11.8 vs 11.799999999999999)
            fun same(a: NNStyleValue, b: NNStyleValue): Boolean = when {
                a is NNStyleValue.Num && b is NNStyleValue.Num -> Math.abs(a.value - b.value) < 1e-9
                a is NNStyleValue.Lst && b is NNStyleValue.Lst -> a.items.size == b.items.size && a.items.indices.all { same(a.items[it], b.items[it]) }
                else -> a == b
            }
            fun visit(n: NextNode, parents: Pair<NNComputedStyle?, NNComputedStyle?>, ancestors: List<String>, path: String) {
                val cs = listOf(built to parents.first, switched to parents.second).map { (table, parent) ->
                    NNStyleResolver.compute(table.rules(n.styleTag, n.classes.joinToString(" "), n.parent?.classes?.joinToString(" ") ?: "", ancestors),
                        inlineVars = emptyMap(), table = table, env = env, state = n.state, node = n, parent = parent)
                }
                checked += 1
                val props = NNProp.values().filter { !same(cs[0][it], cs[1][it]) }
                if (props.isNotEmpty()) failures.add("switch $name $w: $path: " + props.joinToString("; ") { "${it.name}: ${cs[0][it]} -> ${cs[1][it]}" })
                val inner = built.ancestorClasses(ancestors, n.classes)
                for ((i, child) in n.children.withIndex()) visit(child, cs[0] to cs[1], inner, "$path>${child.styleTag}[$i]")
            }
            visit(NextNode(NNJSON.asObject(walk["tree"])!!), null to null, emptyList(), "html")
        }
    }
    return checked to failures
}

internal fun cascadeChecks(here: File, name: String = "cascade-themes"): Pair<Int, List<String>> {
    var checked = 0
    val failures = ArrayList<String>()
    val table = NNStyleTable(File(here, "$name.json").readBytes())
    // run-time stylesheets' entries (runtime/web/sheets.js), when the fixture has them (runtime-sheets)
    File(here, "$name-runtime.json").takeIf { it.exists() }?.let { table.setRuntimeSheets(it.readText()) }
    val fixture = NNJSON.asObject(NNJSON.parse(File(here, "$name-tree.json").readBytes()))!!
    for ((w, walk) in NNJSON.asObjectList(fixture["walks"])!!.withIndex()) {
        val e = NNJSON.asObject(walk["env"])!!
        val env = NNStyleEnv(e["dark"] == true, NNJSON.asDouble(e["width"])!!, NNJSON.asDouble(e["height"])!!)
        val script = NNJSON.asStringMap(walk["script"]) ?: emptyMap()
        val tree = NextNode(NNJSON.asObject(walk["tree"])!!)
        fun vars(n: NextNode) = NNJSON.asStringMap(n.json["vars"]) ?: emptyMap()
        fun switchVars(n: NextNode) { for (k in vars(n).keys.sorted()) table.scriptVar(k); n.children.forEach { switchVars(it) } }
        for (k in script.keys.sorted()) table.scriptVar(k)
        switchVars(tree)
        fun visit(n: NextNode, parent: NNComputedStyle?, ancestors: List<String>, path: String) {
            val rules = table.rules(n.styleTag, n.classes.joinToString(" "), n.parent?.classes?.joinToString(" ") ?: "", ancestors)
            val c = NNStyleResolver.compute(rules, inlineVars = if (n.styleTag == "html") script + vars(n) else vars(n), table = table, env = env,
                state = n.state, node = n, parent = parent)
            for ((prop, want) in (NNJSON.asStringMap(n.json["expect"]) ?: emptyMap()).toSortedMap()) {
                checked += 1
                val ours = nextValue(c, prop)
                if (ours != want) failures.add("$name $w: $path $prop: ours=$ours expected=$want")
            }
            val inner = table.ancestorClasses(ancestors, n.classes)
            for ((i, child) in n.children.withIndex()) visit(child, c, inner, "$path>${child.styleTag}[$i]")
        }
        visit(tree, null, emptyList(), "html")
    }
    if (name == "script-vars") { // getPropertyValue of registered properties, as Chrome 157 serializes their computed values
        for ((n, text, want) in listOf(Triple("--brand", null, "rgb(231, 110, 80)"), Triple("--tint", null, "rgba(0, 0, 0, 0)"), Triple("--size", null, "4px"),
                Triple("--brand", "rgb(1 2 3)", "rgb(1, 2, 3)"), Triple("--brand", "#0000001a", "rgba(0, 0, 0, 0.1)"), Triple("--brand", "#ff000080", "rgba(255, 0, 0, 0.5)"),
                Triple("--size", "1rem", "16px"), Triple("--brand", "oklch(0.5 0.1 200)", "oklch(0.5 0.1 200)"), Triple("--primary", null, "#171717"))) {
            checked += 1
            val ours = if (text != null) table.registered(n, text) else table.customVar(n, null, false)
            if (ours != want) failures.add("script-vars: getPropertyValue($n) of ${text ?: "nothing set"}: ours=$ours expected=$want")
        }
    }
    return checked to failures
}

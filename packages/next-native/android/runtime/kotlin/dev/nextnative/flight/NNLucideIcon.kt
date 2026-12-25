// Port of ios/Runtime/Flight/NNLucideIcon.swift (lockstep:).

package dev.nextnative.flight

import dev.nextnative.model.NNNode
import dev.nextnative.model.NNSwift
import dev.nextnative.model.NNValue

/** lucide-react's `Icon` (`lucide-react/dist/esm/Icon.mjs`). Since lucide 1.x it is a `"use client"` module (it reads
 *  LucideProvider's context), so every icon a server component renders reaches native as a client reference: an
 *  island each (a shop's category page had 834), which would need JavaScript before the page is complete. Its output
 *  is static SVG from its props, so the tree builder builds it here, as lucide's `buildLucideIconNode` does: default
 *  attributes (24 × 24, `currentColor` stroke 2, round caps and joins), `color`, `size`/`width`/`height`,
 *  `strokeWidth` (`absoluteStrokeWidth` scaled to the size), the `lucide lucide-<name>` classes before `className`,
 *  `aria-hidden` unless an accessible prop is given, then the other props; the icon node's shapes, then `children`.
 *  A LucideProvider's defaults are not seen (server components cannot read client context either). Islands keep
 *  rendering lucide in JavaScript: their `<svg>` reaches the same inline SVG views. */
internal object NNLucideIcon {
    /** `NNClientRef.builtin` of the Icon module (`NNModuleMap`, the compiler's module map). */
    const val builtin = "lucide-react"

    fun isIconModule(path: String): Boolean = path.endsWith("/lucide-react/dist/esm/Icon.mjs")

    private val consumed = setOf("color", "size", "width", "height", "strokeWidth", "absoluteStrokeWidth",
        "nonScalingStroke", "className", "children", "iconNode", "icon", "ref", "key")

    /** The `<svg>` element the Icon renders for `props` (children: the server-rendered children of the reference). */
    fun svg(props: Map<String, NNValue>, children: List<NNNode>): NNNode {
        val icon = props["icon"]?.obj
        val iconNode = icon?.get("node")?.array ?: props["iconNode"]?.array ?: emptyList()
        val name = icon?.get("name")?.string
        val aliases = (icon?.get("aliases")?.array ?: emptyList()).mapNotNull { it.string }
            .filter { NNSwift.trimWhitespaces(it).isNotEmpty() }
        val viewBoxSize = icon?.get("size")?.number ?: 24.0
        val rest = props.filter { !consumed.contains(it.key) && !it.key.startsWith("\$nn") }

        val a = linkedMapOf<String, NNValue>(
            "xmlns" to NNValue.Str("http://www.w3.org/2000/svg"), "width" to NNValue.Number(24.0), "height" to NNValue.Number(24.0),
            "viewBox" to NNValue.Str("0 0 24 24"), "fill" to NNValue.Str("none"), "stroke" to NNValue.Str("currentColor"),
            "strokeWidth" to NNValue.Number(2.0), "strokeLinecap" to NNValue.Str("round"), "strokeLinejoin" to NNValue.Str("round"),
        )
        val color = props["color"]
        if (color != null && color.isPresent) a["stroke"] = color
        val size = props["size"]?.takeIf { it.isPresent }
        (props["width"]?.takeIf { it.isPresent } ?: size)?.let { a["width"] = it }
        (props["height"]?.takeIf { it.isPresent } ?: size)?.let { a["height"] = it }
        val stroke = props["strokeWidth"]?.takeIf { it.isPresent } ?: NNValue.Number(2.0)
        if (props["absoluteStrokeWidth"]?.bool == true) {
            val px = (size ?: a["width"])?.let { number(it) } ?: 24.0
            a["strokeWidth"] = NNValue.Number((number(stroke) ?: 2.0) * viewBoxSize / (if (px == 0.0) 24.0 else px))
        } else {
            a["strokeWidth"] = stroke
        }
        val classes = listOf("lucide") + (if (name != null) listOf("lucide-$name") else emptyList()) + aliases.map { "lucide-$it" } +
            NNSwift.split(props["className"]?.string ?: "", ' ')
        val seen = HashSet<String>()
        val className = classes.filter { it.isNotEmpty() && seen.add(it) }.joinToString(" ")
        if (className.isNotEmpty()) a["className"] = NNValue.Str(className)
        a["viewBox"] = NNValue.Str("0 0 ${format(viewBoxSize)} ${format(viewBoxSize)}")
        val accessible = children.isNotEmpty() || rest.keys.any { it.startsWith("aria-") || it == "role" || it == "title" }
        if (!accessible) a["aria-hidden"] = NNValue.Str("true")
        for ((k, v) in rest) a[k] = v
        props["\$nnDebug"]?.let { a["\$nnDebug"] = it } // dev inspector: the element's JSX

        val nonScaling = props["nonScalingStroke"]?.bool == true
        val shapes = iconNode.mapNotNull { shape(it, nonScaling) }
        return NNNode.Element("svg", null, a, shapes + children)
    }

    /** `[tag, attrs, children?]` of an icon node. */
    private fun shape(v: NNValue, nonScaling: Boolean): NNNode? {
        val entry = v.array ?: return null
        if (entry.size < 2) return null
        val tag = entry[0].string ?: return null
        val attrs = LinkedHashMap(entry[1].obj ?: return null)
        val key = attrs.remove("key")?.string
        if (nonScaling && attrs["vectorEffect"] == null) attrs["vectorEffect"] = NNValue.Str("non-scaling-stroke")
        val children = if (entry.size > 2) (entry[2].array ?: emptyList()).mapNotNull { shape(it, nonScaling) } else emptyList()
        return NNNode.Element(tag, key, attrs, children)
    }

    private fun number(v: NNValue): Double? = when (v) {
        is NNValue.Number -> v.value
        is NNValue.Str -> NNSwift.double(v.value)
        else -> null
    }

    private fun format(n: Double): String = if (kotlin.math.abs(n) < 1e15 && n == NNSwift.rounded(n)) n.toLong().toString() else NNSwift.description(n)

    /** JavaScript's `value !== null && value !== undefined` (lucide's `isDefined`; `color` also skips falsy values). */
    private val NNValue.isPresent: Boolean
        get() = when (this) {
            NNValue.Null, NNValue.Undefined -> false
            is NNValue.Str -> value.isNotEmpty()
            else -> true
        }
}
